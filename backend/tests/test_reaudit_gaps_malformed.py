"""Malformed/non-finite/bool numeric inputs to reaudit_gaps pure
logic must fail closed (ValueError/default/skip), never raise
OverflowError/AttributeError or leak an infinite discount."""
import os
import sys
from datetime import datetime, timezone

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from reaudit_gaps import (  # noqa: E402
    bundle_preset_discount,
    daily_series,
    finance_calculator,
    price_trend_series,
    validate_bundle_preset,
)

INF = float("inf")
NAN = float("nan")


def test_finance_months_nonfinite_or_bool_is_value_error():
    for bad in (INF, -INF, NAN, True, "abc", None, [12]):
        with pytest.raises(ValueError):
            finance_calculator(price=1000, months=bad)
    assert finance_calculator(price=1200, months=12)["months"] == 12
    assert finance_calculator(price=1200, months="12")["months"] == 12


def test_trend_and_daily_windows_default_on_malformed():
    assert len(price_trend_series([], months=INF)["series"]) == 12
    assert len(price_trend_series([], months="abc")["series"]) == 12
    assert len(price_trend_series([], months=True)["series"]) == 12
    assert len(price_trend_series([], months=10 ** 400)["series"]) == 24
    assert len(price_trend_series([], months=6)["series"]) == 6
    assert len(daily_series([], days=INF)) == 30
    assert len(daily_series([], days="abc")) == 30
    assert len(daily_series([], days=True)) == 30
    assert len(daily_series([], days=7)) == 7


def test_daily_event_count_nonfinite_weighs_one():
    rows = daily_series(
        [{"created_at": "2026-12-20", "kind": "views", "count": INF},
         {"created_at": "2026-12-20", "kind": "views", "count": "junk"},
         {"created_at": "2026-12-20", "kind": "views", "count": 3}],
        days=1, now=datetime(2026, 12, 20, tzinfo=timezone.utc))
    assert rows[0]["views"] == 5


def test_bundle_validate_nonfinite_key_is_value_error():
    for bad in ({INF: 10}, {NAN: 10}, {True: 10}, {"x": 10}):
        with pytest.raises(ValueError):
            validate_bundle_preset(bad)
    assert validate_bundle_preset({"2": 10, "3": 20}) == {
        "2": 10.0, "3": 20.0}


def test_bundle_discount_stored_junk_skipped_fail_closed():
    assert bundle_preset_discount([("2", 10)], 3) is None
    assert bundle_preset_discount({"x": 10}, 3) is None
    assert bundle_preset_discount({"2": INF}, 3) is None
    assert bundle_preset_discount({"2": NAN}, 3) is None
    assert bundle_preset_discount({"2": 500}, 3) is None
    assert bundle_preset_discount({"2": 10}, INF) is None
    assert bundle_preset_discount({"2": 10, "3": 20}, 3) == 20.0
    assert bundle_preset_discount({"2": 10}, 1) is None
