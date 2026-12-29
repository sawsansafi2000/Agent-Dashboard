import csv
import fcntl
import hashlib
import io
import json
import os
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator, TextIO

ZERO_HASH = "0" * 64


def _canonical_json(entry: dict) -> str:
    return json.dumps(entry, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


def _entry_hash(entry: dict) -> str:
    unhashed = {key: value for key, value in entry.items() if key != "hash"}
    return hashlib.sha256(_canonical_json(unhashed).encode("utf-8")).hexdigest()


@contextmanager
def locked_log(path: Path) -> Iterator[TextIO]:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor = os.open(path, os.O_CREAT | os.O_RDWR | os.O_APPEND, 0o600)
    with os.fdopen(descriptor, "a+", encoding="utf-8") as log:
        fcntl.flock(log.fileno(), fcntl.LOCK_EX)
        try:
            yield log
        finally:
            fcntl.flock(log.fileno(), fcntl.LOCK_UN)


def read_entries(log: TextIO) -> list[dict]:
    log.seek(0)
    entries = []
    for line_number, line in enumerate(log, start=1):
        if not line.strip():
            continue
        try:
            entry = json.loads(line)
        except json.JSONDecodeError as error:
            raise ValueError(f"Evidence log has invalid JSON on line {line_number}") from error
        if not isinstance(entry, dict):
            raise ValueError(f"Evidence log entry on line {line_number} is not an object")
        entries.append(entry)
    return entries


def verify_chain(entries: list[dict]) -> bool:
    previous_hash = ZERO_HASH
    for entry in entries:
        if entry.get("previous_hash") != previous_hash or entry.get("hash") != _entry_hash(entry):
            return False
        previous_hash = entry["hash"]
    return True


def append_entry(log: TextIO, entry: dict) -> dict:
    entries = read_entries(log)
    if not verify_chain(entries):
        raise ValueError("Evidence log hash chain verification failed; refusing to append")
    stored = {
        "timestamp_utc": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        **entry,
        "previous_hash": entries[-1]["hash"] if entries else ZERO_HASH,
    }
    stored["hash"] = _entry_hash(stored)
    log.seek(0, os.SEEK_END)
    log.write(_canonical_json(stored) + "\n")
    log.flush()
    os.fsync(log.fileno())
    return stored


def export_log(path: Path, format_name: str) -> str:
    with locked_log(path) as log:
        entries = read_entries(log)
        if not verify_chain(entries):
            raise ValueError("Evidence log hash chain verification failed")
    if format_name == "json":
        return json.dumps(entries, indent=2, ensure_ascii=False)
    if format_name == "csv":
        output = io.StringIO()
        fields = [
            "timestamp_utc", "agent_id", "action_type", "estimated_cost_eur",
            "status", "reason", "phase", "action_id", "target_url",
            "actor", "previous_hash", "hash",
        ]
        writer = csv.DictWriter(output, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(entries)
        return output.getvalue()
    raise ValueError("Export format must be 'json' or 'csv'")
