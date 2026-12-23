"""Phase 3 slice 3G: auction/story as format over a real category."""
import os
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from listing_format import (  # noqa: E402
    auction_match_clause, normalize_format, resolve_format,
    suggested_min_increment,
)

NOW = datetime(2026, 12, 10, tzinfo=timezone.utc)


def test_resolve_format_dual_read():
    assert resolve_format("auction", "cars", {}) == "auction"
    assert resolve_format(None, "auctions", {}) == "auction"
    assert resolve_format(None, "cars", {"is_auction": True}) == "auction"
    assert resolve_format(None, "cars", {"is_story": True}) == "story"
    assert resolve_format("standard", "cars", {"is_story": True}) == "standard"
    assert resolve_format(None, "cars", {}) == "standard"


def test_auction_over_real_category_derives_end_and_increment():
    fmt, cf, price, end_iso, errors = normalize_format(
        "auction", "cars",
        {"brand": "Toyota", "auction_duration": "3_days",
         "negotiable": True, "price_mode": "negotiable"},
        50000, [], now=NOW)
    assert fmt == "auction" and errors == []
    assert price == 50000 and cf["starting_bid"] == 50000
    assert cf["min_increment"] == 500  # suggested 1%
    assert cf["bid_increment"] == 500
    assert end_iso == (NOW + timedelta(days=3)).isoformat()
    assert cf["end_date"] == cf["end_time"] == cf["auction_end_at"] == end_iso
    assert cf["is_auction"] is True
    assert "negotiable" not in cf and "price_mode" not in cf


def test_auction_relations_validated():
    _, _, _, _, errors = normalize_format(
        "auction", "cars",
        {"starting_bid": 1000, "min_increment": 0,
         "reserve_price": 500, "buy_now_price": 1000},
        None, [], now=NOW)
    joined = " ".join(errors)
    assert "min_increment" in joined
    assert "reserve_price" in joined
    assert "buy_now_price" in joined


def test_auction_missing_start_and_bad_duration():
    _, _, _, _, errors = normalize_format(
        "auction", "cars", {"auction_duration": "30_days"}, None, [],
        now=NOW)
    joined = " ".join(errors)
    assert "starting_bid" in joined and "auction_duration" in joined


def test_auction_custom_date_within_cap():
    end = (NOW + timedelta(days=2)).isoformat()
    _, cf, _, end_iso, errors = normalize_format(
        "auction", "realestate",
        {"starting_bid": 10, "auction_duration": "custom_date",
         "end_date": end},
        None, [], now=NOW)
    assert errors == [] and end_iso == end and cf["auction_duration"] == "custom_date"


def test_auction_edit_unchanged_duration_keeps_end():
    stored_end = (NOW + timedelta(days=1)).isoformat()
    stored = {"auction_end_at": stored_end,
              "custom_fields": {"auction_duration": "3_days",
                                "end_time": stored_end}}
    _, _, _, end_iso, errors = normalize_format(
        "auction", "cars",
        {"starting_bid": 100, "auction_duration": "3_days",
         "end_time": stored_end},
        100, [], now=NOW + timedelta(days=2), stored=stored)
    assert errors == [] and end_iso == stored_end


def test_story_requires_real_category_and_video():
    _, cf, _, _, errors = normalize_format(
        "story", "cars", {}, 100, ["https://x/v.mp4"], now=NOW)
    assert errors == [] and cf["is_story"] is True
    _, _, _, _, errors = normalize_format(
        "story", "cars", {}, 100, [], now=NOW)
    assert any("videos" in e for e in errors)
    _, _, _, _, errors = normalize_format(
        "story", "auctions", {}, 100, ["https://x/v.mp4"], now=NOW)
    assert any("category" in e for e in errors)


def test_standard_strips_stale_flags():
    fmt, cf, _, end_iso, errors = normalize_format(
        "standard", "cars", {"is_auction": True, "is_story": True},
        100, [], now=NOW)
    assert fmt == "standard" and errors == [] and end_iso is None
    assert "is_auction" not in cf and "is_story" not in cf


def test_auction_match_clause_covers_legacy_shapes():
    clause = auction_match_clause()["$or"]
    assert {"listing_format": "auction"} in clause
    # Legacy shapes must not match an explicit standard/story (D12).
    assert {"category": "auctions",
            "listing_format": {"$nin": ["standard", "story"]}} in clause
    assert {"custom_fields.is_auction": True,
            "listing_format": {"$nin": ["standard", "story"]}} in clause
    assert suggested_min_increment(50) == 1.0


def test_auction_huge_int_term_is_validation_error_not_crash():
    # A JSON integer like 10**400 in custom_fields is a finite int, so
    # it passes upstream non-finite checks, but float() raises
    # OverflowError on it. It must surface as the existing numeric
    # validation error, never an uncaught crash (500).
    huge = 10 ** 400
    for cf in ({"starting_bid": huge},
               {"starting_bid": 100, "reserve_price": huge},
               {"starting_bid": 100, "auction_duration": huge}):
        _, _, _, _, errors = normalize_format(
            "auction", "cars", cf, 100, [], now=NOW)
        assert errors, cf.keys()
