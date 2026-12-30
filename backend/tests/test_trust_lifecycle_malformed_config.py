"""Malformed stored lifecycle admin config must fail closed, not crash
or silently misread (masked-number countries / bool lifetimes)."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from trust_lifecycle import compute_trust, lifecycle_config, lifetime_days  # noqa: E402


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


def test_fractional_and_malformed_lifetime_config_fails_closed():
    # 1.9 must not truncate into a 1-day lifetime (cars default is 60,
    # default lifetime 45, reminder 3); malformed config must not crash.
    cfg = lifecycle_config({"lifetimes": {"cars": 1.9},
                            "default_lifetime_days": 1.9,
                            "reminder_days": 2.9})
    assert cfg["lifetimes"]["cars"] == 60
    assert cfg["default_lifetime_days"] == 45
    assert cfg["reminder_days"] == 3
    assert lifetime_days("cars", "junk") == 45
    assert lifetime_days("cars", {"lifetimes": "cars",
                                  "default_lifetime_days": 30}) == 30
    assert lifetime_days("unknown", {"lifetimes": {}}) == 45
    # Bool/fractional trust counts mint no sold/rating/report credit.
    trust = compute_trust({"confirmed_deals_count": True, "rating_count": 1.9,
                           "open_reports": True})
    assert trust["signals"]["sold_count"] == 0
    assert trust["signals"]["rating_count"] == 0
    assert trust["signals"]["open_reports"] == 0
    # Healthy integer / integer-float / numeric-string values unchanged.
    healthy = lifecycle_config({"lifetimes": {"cars": 90.0},
                                "default_lifetime_days": "30",
                                "reminder_days": 5})
    assert healthy["lifetimes"]["cars"] == 90
    assert healthy["default_lifetime_days"] == 30
    assert healthy["reminder_days"] == 5
