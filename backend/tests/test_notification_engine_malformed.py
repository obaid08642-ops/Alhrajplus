"""Malformed legacy notification rows must not crash the gate."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import notification_engine as ne


def test_malformed_prefs_fail_closed_not_crash():
    assert ne.opted_out({"notification_prefs": "all"}) is True
    assert ne.opted_out({"notification_prefs": ["broadcasts"]}) is True
    assert ne.opted_out("not-a-user") is True
    assert ne.opted_out(None) is True
    # Missing prefs keeps the old default; explicit values unchanged.
    assert ne.opted_out({}) is True  # empty user: old semantics
    assert ne.opted_out({"id": "u1", "notification_prefs": None}) is False
    assert ne.opted_out(
        {"id": "u1", "notification_prefs": {"broadcasts": False}}) is True
    assert ne.opted_out(
        {"id": "u1", "notification_prefs": {"broadcasts": True}}) is False


def test_malformed_collapse_data_returns_none():
    assert ne.collapse_key("new_message", "x") is None
    assert ne.collapse_key("new_message", [1]) is None
    assert ne.collapse_key("new_message", None) is None
    key = ne.collapse_key("new_message", {"conversation_id": "c1"})
    assert key and len(key) == 32
