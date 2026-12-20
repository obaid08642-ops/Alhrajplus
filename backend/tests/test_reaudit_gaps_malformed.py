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
    entity_capsule,
    fal_public_view,
    finance_calculator,
    parse_multi_locations,
    price_trend_series,
    render_auto_reply,
    share_pack,
    validate_bulk_row,
    validate_bundle_preset,
    validate_collection,
    validate_fal_full,
    validate_showcase,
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


def test_string_or_dict_ids_never_mint_listing_ids():
    # A bare string iterated char-by-char minted ids a/b/c; a dict
    # minted its keys. Neither is the stored list shape.
    assert validate_collection(
        title="my list", listing_ids="abc")["listing_ids"] == []
    assert validate_collection(
        title="my list", listing_ids={"a": 1})["listing_ids"] == []
    with pytest.raises(ValueError):
        validate_showcase("abc")
    with pytest.raises(ValueError):
        validate_showcase({"a": 1})
    assert validate_showcase(["x1", "x1", ["nested"]]) == ["x1"]
    assert validate_collection(
        title="my list", listing_ids=["x1", "x2"])["listing_ids"] == [
            "x1", "x2"]


def test_non_dict_rows_never_crash_aggregates():
    assert price_trend_series(["junk", None])["series"]
    assert price_trend_series("abc")["series"]
    trend = price_trend_series(
        [{"price": 100, "created_at": "2026-12-01",
          "user_id": ["unhashable"]}])
    assert trend["series"][-1]["distinct_sellers"] == 0
    assert entity_capsule(["junk"])["listing_count"] == 0
    assert entity_capsule("abcde")["listing_count"] == 0
    capsule = entity_capsule(
        [{"price": 100, "user_id": "s1"}, {"price": 200, "user_id": "s2"},
         {"price": 300, "user_id": "s1"}, {"price": 400, "user_id": "s2"},
         {"price": 500, "user_id": "s1"}])
    assert capsule["gated"] is False
    assert capsule["median_asking_price"] == 300.0
    rows = daily_series(
        ["junk", {"created_at": "2026-12-20", "kind": "views"}],
        days=1, now=datetime(2026, 12, 20, tzinfo=timezone.utc))
    assert rows[0]["views"] == 1


def test_malformed_subdocs_and_images_fail_closed():
    assert render_auto_reply("hi {title}", "junk") == "hi"
    assert validate_fal_full("junk") == ({}, [])
    assert fal_public_view("junk") is None
    assert share_pack(url=123, title="t")["url"] == ""
    assert validate_bulk_row({"images": 123}, index=0)["images"] == []
    assert validate_bulk_row(
        {"images": {"https://a.example/x.jpg": 1}},
        index=0)["images"] == []
    assert validate_bulk_row(
        {"images": ["https://a.example/x.jpg"]},
        index=0)["images"] == ["https://a.example/x.jpg"]
    assert parse_multi_locations({"a": 1}) == []
    assert parse_multi_locations("cairo,giza") == ["cairo", "giza"]
