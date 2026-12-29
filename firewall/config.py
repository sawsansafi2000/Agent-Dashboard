import os
import math
from dataclasses import dataclass
from pathlib import Path


def _positive_float(name: str, default: float) -> float:
    value = float(os.getenv(name, str(default)))
    if not math.isfinite(value) or value < 0:
        raise ValueError(f"{name} must be a non-negative number")
    return value


def _csv_values(name: str, defaults: tuple[str, ...]) -> frozenset[str]:
    raw = os.getenv(name)
    values = raw.split(",") if raw is not None else defaults
    return frozenset(value.strip().lower() for value in values if value.strip())


@dataclass(frozen=True)
class FirewallConfig:
    enabled: bool
    kill_switch: bool
    max_daily_budget_eur: float
    max_single_action_eur: float
    approval_threshold_eur: float
    allowed_actions: frozenset[str]
    allowed_urls: frozenset[str]
    evidence_log_path: Path


def load_config() -> FirewallConfig:
    return FirewallConfig(
        enabled=os.getenv("FIREWALL_ENABLED", "true").strip().lower() not in {"0", "false", "no", "off"},
        kill_switch=os.getenv("KILL_SWITCH", "false").strip().lower() in {"1", "true", "yes", "on"},
        max_daily_budget_eur=_positive_float("MAX_DAILY_BUDGET_EUR", 5.0),
        max_single_action_eur=_positive_float("MAX_SINGLE_ACTION_EUR", 1.0),
        approval_threshold_eur=_positive_float("FIREWALL_APPROVAL_THRESHOLD_EUR", 0.50),
        allowed_actions=_csv_values(
            "FIREWALL_ALLOWED_ACTIONS",
            ("openai.chat.completions", "openai.models.list"),
        ),
        allowed_urls=_csv_values("FIREWALL_ALLOWED_URLS", ("api.openai.com",)),
        evidence_log_path=Path(
            os.getenv("FIREWALL_EVIDENCE_LOG", "data/firewall/evidence_log.jsonl")
        ).expanduser(),
    )
