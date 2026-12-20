"""Malformed stored/user values in novel_features must fail closed
(422 / no match / no label), never crash with a 500 or silently
truncate into a different tier/schedule."""
import math
from datetime import datetime, timedelta, timezone

import pytest

import novel_features as novel


def test_stake_tier_malformed_is_value_error_not_crash():
    for bad in (math.inf, -math.inf, math.nan, 5.9, "abc", None, [5]):
        with pytest.raises(ValueError):
            novel.validate_stake_tier(bad)
    assert novel.validate_stake_tier(10) == 10
    assert novel.validate_stake_tier(5.0) == 5


def test_price_drop_bool_and_fractional_interval_rejected():
    for args in [(10, 7, True, 100), (10, 7, 50, True),
                 (10, 1.9, 50, 100)]:
        with pytest.raises(ValueError):
            novel.validate_price_drop(*args)
    assert novel.validate_price_drop(10, 7, 500, 1000) == {
        "pct": 10, "interval_days": 7, "floor_price": 500.0}


def test_public_drop_label_malformed_schedule():
    assert novel.public_drop_label([1]) is None
    assert novel.public_drop_label(
        {"status": "active", "drops": 5})["drops_done"] == 0
    assert novel.public_drop_label(
        {"status": "active", "drops": "abc"})["drops_done"] == 0
    assert novel.public_drop_label(
        {"status": "active", "drops": [1, 2]})["drops_done"] == 2


def test_wanted_match_malformed_rows_never_crash_or_alert():
    listing = {"country_code": "EG", "category": "cars",
               "title": "car", "price": 100}
    assert novel.wanted_match([1], listing) is None
    assert novel.wanted_match(
        {"country_code": "EG", "category": "cars",
         "keywords": {"a": 1}}, listing) is None
    # Malformed custom_fields: condition unknown, match still works.
    match = novel.wanted_match(
        {"country_code": "EG", "category": "cars",
         "condition": "new"},
        dict(listing, custom_fields="new"))
    assert match is not None


def test_stake_settlement_malformed_stake():
    proposed = datetime.now(timezone.utc) - timedelta(hours=3)
    now = datetime.now(timezone.utc)
    assert novel.stake_settlement([1], proposed, now) is None
    assert novel.stake_settlement(
        {"buyer": "held", "seller": 5}, proposed, now) is None
