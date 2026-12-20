"""Malformed stored lifecycle admin config must fail closed, not crash
or silently misread (masked-number countries / bool lifetimes)."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from trust_lifecycle import lifecycle_config, lifetime_days  # noqa: E402


def test_countries_string_is_not_split_into_letters():
    cfg = lifecycle_config({"masked_numbers": {"enabled": True,
                                               "countries": "SA"}})
    assert cfg["masked_numbers"]["countries"] == []


def test_countries_non_iterable_does_not_crash():
    cfg = lifecycle_config({"masked_numbers": {"countries": 123}})
    assert cfg["masked_numbers"]["countries"] == []


def test_valid_countries_unchanged_and_junk_entries_dropped():
    cfg = lifecycle_config({"masked_numbers": {
        "countries": ["sa", " EG ", 123, None, ""]}})
    assert cfg["masked_numbers"]["countries"] == ["SA", "EG"]


def test_bool_lifetime_is_not_one_day():
    cfg = lifecycle_config({"lifetimes": {"cars": True},
                            "default_lifetime_days": True})
    assert cfg["lifetimes"]["cars"] == 60
    assert cfg["default_lifetime_days"] == 45
    assert lifetime_days("cars", {"lifetimes": {"cars": True},
                                  "default_lifetime_days": 45}) == 45
