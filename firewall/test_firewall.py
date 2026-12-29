import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from .evidence_logger import append_entry, locked_log, read_entries, verify_chain
from .policy_engine import evaluate_and_log


class FirewallTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.log_path = Path(self.temp_dir.name) / "evidence.jsonl"
        self.environment = patch.dict(os.environ, {
            "FIREWALL_ENABLED": "true",
            "KILL_SWITCH": "false",
            "MAX_DAILY_BUDGET_EUR": "5",
            "MAX_SINGLE_ACTION_EUR": "1",
            "FIREWALL_APPROVAL_THRESHOLD_EUR": "0.5",
            "FIREWALL_ALLOWED_ACTIONS": "openai.chat.completions",
            "FIREWALL_ALLOWED_URLS": "api.openai.com",
            "FIREWALL_EVIDENCE_LOG": str(self.log_path),
        }, clear=False)
        self.environment.start()
        self.action = {
            "action_id": "test-action",
            "agent_id": "unit-test-agent",
            "action_type": "openai.chat.completions",
            "estimated_cost_eur": 0.05,
            "target_url": "https://api.openai.com/v1",
        }

    def tearDown(self):
        self.environment.stop()
        self.temp_dir.cleanup()

    def test_allowed_action_is_logged(self):
        decision = evaluate_and_log(self.action)
        self.assertTrue(decision["allowed"])
        self.assertFalse(decision["requires_approval"])
        self.assertEqual(decision["status"], "ALLOWED")

    def test_action_over_single_limit_is_blocked(self):
        expensive = {**self.action, "action_id": "expensive", "estimated_cost_eur": 1.01}
        decision = evaluate_and_log(expensive)
        self.assertFalse(decision["allowed"])
        self.assertIn("per-action limit", decision["reason"])
        self.assertEqual(decision["status"], "BLOCKED")

    def test_action_above_approval_threshold_requires_approval(self):
        approval_action = {**self.action, "action_id": "approval", "estimated_cost_eur": 0.75}
        decision = evaluate_and_log(approval_action)
        self.assertFalse(decision["allowed"])
        self.assertTrue(decision["requires_approval"])
        self.assertEqual(decision["status"], "APPROVAL_REQUIRED")

    def test_global_kill_switch_blocks_action(self):
        with patch.dict(os.environ, {"KILL_SWITCH": "true"}):
            decision = evaluate_and_log(self.action)
        self.assertFalse(decision["allowed"])
        self.assertIn("kill switch", decision["reason"])

    def test_evidence_hash_chain_links_entries(self):
        with locked_log(self.log_path) as log:
            append_entry(log, {"status": "ALLOWED", "action_id": "one"})
            append_entry(log, {"status": "BLOCKED", "action_id": "two"})
            entries = read_entries(log)
        self.assertTrue(verify_chain(entries))
        self.assertEqual(entries[1]["previous_hash"], entries[0]["hash"])


if __name__ == "__main__":
    unittest.main()
