from __future__ import annotations

import json
import math
import sys
from datetime import datetime, timezone
from urllib.parse import urlparse

if __package__:
    from .config import load_config
    from .evidence_logger import append_entry, locked_log, read_entries, verify_chain
else:
    from config import load_config
    from evidence_logger import append_entry, locked_log, read_entries, verify_chain


def _decision(status: str, reason: str, requires_approval: bool, action_id: str) -> dict:
    return {
        "allowed": status == "ALLOWED",
        "reason": reason,
        "requires_approval": requires_approval,
        "status": status,
        "action_id": action_id,
    }


def _spent_today(entries: list[dict]) -> float:
    today = datetime.now(timezone.utc).date().isoformat()
    completed = {
        entry.get("action_id")
        for entry in entries
        if entry.get("phase") in {"executed", "failed"}
    }
    spent = sum(
        float(entry.get("estimated_cost_eur", 0))
        for entry in entries
        if entry.get("phase") == "executed"
        and str(entry.get("timestamp_utc", "")).startswith(today)
    )
    reserved = sum(
        float(entry.get("estimated_cost_eur", 0))
        for entry in entries
        if entry.get("phase") == "check"
        and entry.get("status") == "ALLOWED"
        and entry.get("action_id") not in completed
        and str(entry.get("timestamp_utc", "")).startswith(today)
    )
    return spent + reserved


def _approval_state(entries: list[dict], action_id: str) -> tuple[dict | None, str | None]:
    request = None
    state = None
    for entry in entries:
        if entry.get("action_id") != action_id:
            continue
        if entry.get("phase") == "check" and entry.get("status") == "APPROVAL_REQUIRED" and entry.get("resumable"):
            request, state = entry, "PENDING"
        elif request and entry.get("phase") == "approval":
            state = entry.get("status")
        elif request and entry.get("phase") == "check" and entry.get("status") == "ALLOWED":
            state = "CONSUMED"
        elif request and state == "PENDING" and entry.get("phase") == "check" and entry.get("status") == "BLOCKED":
            state = "CANCELLED"
    return request, state


def list_pending() -> list[dict]:
    config = load_config()
    with locked_log(config.evidence_log_path) as log:
        entries = read_entries(log)
        if not verify_chain(entries):
            raise ValueError("Evidence log hash chain verification failed")
        action_ids = dict.fromkeys(
            entry["action_id"] for entry in entries
            if entry.get("phase") == "check" and entry.get("status") == "APPROVAL_REQUIRED"
            and entry.get("resumable") and isinstance(entry.get("action_id"), str)
        )
        pending = []
        for action_id in action_ids:
            request, state = _approval_state(entries, action_id)
            if state == "PENDING":
                pending.append({key: request[key] for key in (
                    "action_id", "agent_id", "action_type", "target_url",
                    "estimated_cost_eur", "reason", "timestamp_utc",
                )})
        return pending


def decide_approval(action_id: str, decision: str, actor: str) -> dict:
    if decision not in {"APPROVED", "REJECTED"}:
        raise ValueError("Invalid approval decision")
    config = load_config()
    with locked_log(config.evidence_log_path) as log:
        entries = read_entries(log)
        if not verify_chain(entries):
            raise ValueError("Evidence log hash chain verification failed")
        request, state = _approval_state(entries, action_id)
        if not request:
            raise ValueError("Approval request not found")
        if state != "PENDING":
            raise ValueError("Approval request is no longer pending")
        append_entry(log, {
            "action_id": action_id,
            "agent_id": request["agent_id"],
            "action_type": request["action_type"],
            "target_url": request["target_url"],
            "estimated_cost_eur": request["estimated_cost_eur"],
            "status": decision,
            "reason": "Owner approved the action." if decision == "APPROVED" else "Owner rejected the action.",
            "phase": "approval",
            "actor": actor,
        })
        return {"action_id": action_id, "status": decision}


def evaluate_and_log(action: dict) -> dict:
    config = load_config()
    action_id = str(action.get("action_id", ""))
    action_type = str(action.get("action_type", ""))
    agent_id = str(action.get("agent_id", "unknown"))
    target_url = str(action.get("target_url", ""))
    try:
        cost = float(action.get("estimated_cost_eur", 0))
        if not math.isfinite(cost) or cost < 0:
            raise ValueError
    except (TypeError, ValueError):
        cost = 0.0
        invalid_cost = True
    else:
        invalid_cost = False

    with locked_log(config.evidence_log_path) as log:
        entries = read_entries(log)
        request, approval_state = _approval_state(entries, action_id)
        status = "ALLOWED"
        reason = "Action passed firewall policy."
        requires_approval = False

        if not verify_chain(entries):
            status, reason = "BLOCKED", "Evidence log hash chain verification failed."
        elif not config.enabled:
            status, reason = "BLOCKED", "Firewall is disabled; fail-closed policy blocks agent actions."
        elif config.kill_switch:
            status, reason = "BLOCKED", "Global firewall kill switch is active."
        elif invalid_cost:
            status, reason = "BLOCKED", "Estimated action cost must be a finite non-negative number."
        elif action_type not in config.allowed_actions:
            status, reason = "BLOCKED", f"Action '{action_type}' is not in the firewall allowlist."
        elif request and any(request.get(key) != value for key, value in {
            "agent_id": agent_id, "action_type": action_type,
            "target_url": target_url, "estimated_cost_eur": cost,
        }.items()):
            status, reason = "BLOCKED", "Approval request does not match the action."
        elif approval_state in {"REJECTED", "CONSUMED"}:
            status, reason = "BLOCKED", "Approval was rejected or already used."
        else:
            parsed_url = urlparse(target_url)
            host = (parsed_url.hostname or "").lower()
            if parsed_url.scheme != "https" and host not in {"127.0.0.1", "localhost"}:
                status, reason = "BLOCKED", "Target URL must use HTTPS."
            elif host not in config.allowed_urls:
                status, reason = "BLOCKED", f"Target host '{host or 'invalid'}' is not in the firewall allowlist."
            elif cost > config.max_single_action_eur:
                status, reason = "BLOCKED", (
                    f"Estimated cost €{cost:.4f} exceeds the per-action limit "
                    f"€{config.max_single_action_eur:.4f}."
                )
            elif _spent_today(entries) + cost > config.max_daily_budget_eur:
                status, reason = "BLOCKED", (
                    f"Estimated cost would exceed today's budget of "
                    f"€{config.max_daily_budget_eur:.4f}."
                )
            elif approval_state == "PENDING" or (cost > config.approval_threshold_eur and approval_state != "APPROVED"):
                status = "APPROVAL_REQUIRED"
                reason = (
                    f"Estimated cost €{cost:.4f} exceeds the approval threshold "
                    f"€{config.approval_threshold_eur:.4f}."
                )
                requires_approval = True

        decision = _decision(status, reason, requires_approval, action_id)
        if status == "APPROVAL_REQUIRED" and approval_state == "PENDING":
            return decision
        append_entry(log, {
            "agent_id": agent_id,
            "action_type": action_type,
            "estimated_cost_eur": cost,
            "status": status,
            "reason": reason,
            "phase": "check",
            "action_id": action_id,
            "target_url": target_url,
            "resumable": bool(action.get("resumable", False)),
        })
        return decision


def log_completion(action: dict, phase: str) -> dict:
    if phase not in {"executed", "failed"}:
        raise ValueError("Completion phase must be 'executed' or 'failed'")
    config = load_config()
    with locked_log(config.evidence_log_path) as log:
        return append_entry(log, {
            "agent_id": str(action.get("agent_id", "unknown")),
            "action_type": str(action.get("action_type", "")),
            "estimated_cost_eur": float(action.get("estimated_cost_eur", 0)),
            "status": "ALLOWED" if phase == "executed" else "BLOCKED",
            "reason": str(action.get("reason", "Action executed." if phase == "executed" else "Action execution failed.")),
            "phase": phase,
            "action_id": str(action.get("action_id", "")),
            "target_url": str(action.get("target_url", "")),
        })


def main() -> None:
    command = sys.argv[1] if len(sys.argv) > 1 else ""
    if command == "export":
        if __package__:
            from .evidence_logger import export_log
        else:
            from evidence_logger import export_log

        print(export_log(load_config().evidence_log_path, sys.argv[2] if len(sys.argv) > 2 else "json"))
        return
    action = json.load(sys.stdin)
    if command == "list":
        result = {"approvals": list_pending()}
    elif command == "decide":
        result = decide_approval(str(action.get("action_id", "")), str(action.get("decision", "")), str(action.get("actor", "")))
    elif command == "check":
        result = evaluate_and_log(action)
    elif command in {"executed", "failed"}:
        result = log_completion(action, command)
    else:
        raise ValueError("Command must be check, executed, failed, or export")
    print(json.dumps(result, ensure_ascii=True))


if __name__ == "__main__":
    try:
        main()
    except ValueError as error:
        print(json.dumps({"error": str(error)}))
        sys.exit(2)
