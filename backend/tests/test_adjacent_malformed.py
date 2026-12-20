"""Malformed stored/input shapes must fail closed in
adjacent_features, never crash with AttributeError/TypeError/
OverflowError past the endpoints' ValueError -> 422 mapping."""
import math
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import adjacent_features as adj


def test_non_dict_listing_reservation_blocks_fail_closed():
    assert adj.reservation_public_block("x") is None
    assert adj.reservation_public_block([1]) is None
    assert adj.reservation_active_for([1], "u") is False
    assert adj.reservation_active_for(123, "u") is False


def test_sold_aggregate_skips_malformed_deals_and_parties():
    assert adj.sold_price_aggregate(["x"]) is None
    assert adj.sold_price_aggregate({"a": 1}) is None
    deal = {"final_price": 100, "asking_price": 100,
            "seller_id": ["s"], "buyer_id": "b",
            "confirmed_at": "2026-12-20T00:00:00Z"}
    assert adj.sold_price_aggregate([deal] * 6) is None


def test_rental_quote_malformed_terms_are_value_error():
    with pytest.raises(ValueError):
        adj.rental_quote("x", 3)
    with pytest.raises(ValueError):
        adj.rental_quote({"min_days": 1, "max_days": 30,
                          "price_per_day": 10 ** 400}, 3)
    with pytest.raises(ValueError):
        adj.rental_quote({"min_days": 1, "max_days": 30,
                          "price_per_day": 100}, math.inf)
    assert adj.rental_quote({"min_days": 1, "max_days": 30,
                             "price_per_day": 100}, 3) == 300.0


def test_rental_terms_malformed_image_count_is_value_error():
    for bad in (math.inf, "abc", True, 3.9, None):
        with pytest.raises(ValueError):
            adj.validate_rental_terms({}, price=100, image_count=bad)
    ok = adj.validate_rental_terms({}, price=100, image_count=3)
    assert ok["price_per_day"] == 100.0


def test_bundle_and_transitions_malformed_shapes():
    with pytest.raises(ValueError):
        adj.bundle_totals(None, 10)
    with pytest.raises(ValueError):
        adj.bundle_totals({100: 1, 200: 2}, 10)
    assert adj.bundle_totals([100, 200], 10) == (300.0, 30.0, 270.0)
    assert adj.bundle_transition(["pending"], "accept",
                                 is_buyer=True,
                                 is_seller=False) == (
        None, "invalid_transition")
    assert adj.reservation_transition("requested", ["accept"],
                                      is_buyer=True,
                                      is_seller=False) == (
        None, "invalid_transition")


def test_clean_text_never_stringifies_containers():
    with pytest.raises(ValueError):
        adj.validate_room_message(["hi"])
    with pytest.raises(ValueError):
        adj.validate_room_message({"text": "hi"})
    assert adj.validate_room_message("  hi  ") == "hi"


def test_money_overflow_never_returns_inf_or_nan():
    # Proven on main: bundle_totals([1e308, 1e308], 50) returned
    # (inf, nan, inf) and rental_quote with stored price_per_day
    # 1e308 / max_days 10**9 returned inf — money fields must stay
    # within the 1e12 listing-price cap every other validator uses.
    with pytest.raises(ValueError):
        adj.bundle_totals([1e308, 1e308], 50)
    with pytest.raises(ValueError):
        adj.validate_rental_terms({}, price=1e308, image_count=3)
    with pytest.raises(ValueError):
        adj.rental_quote({"min_days": 1, "max_days": 10 ** 9,
                          "price_per_day": 1e308}, 10 ** 6)
    with pytest.raises(ValueError):
        adj.rental_quote({"min_days": 1, "max_days": 30,
                          "price_per_day": 1e308}, 3)
    assert adj.deal_price_sane(1e308, 1e308) is False
    # Valid money unchanged.
    assert adj.bundle_totals([100, 200], 10) == (300.0, 30.0, 270.0)
    assert adj.rental_quote({"min_days": 1, "max_days": 30,
                             "price_per_day": 100}, 3) == 300.0
    assert adj.deal_price_sane(100, 100) is True
