"""Final sweep Phase B: trust-core remainder pure-logic + contracts."""
import pathlib
import sys
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import trust_sweep as ts  # noqa: E402

NOW = datetime(2026, 12, 11, tzinfo=timezone.utc)
SERVER = (pathlib.Path(__file__).resolve().parents[1]
          / "server.py").read_text(encoding="utf-8")


def _deal(delivered_days_ago=1):
    return {"seller_id": "s1", "buyer_id": "b1",
            "delivery": {"delivered_at": (
                NOW - timedelta(days=delivered_days_ago)).isoformat()}}


# --- 1. delivery PIN + blind rating -----------------------------------

def test_delivery_pin_states():
    assert ts.delivery_pin_state({}, NOW) == "none"
    deal = {"delivery": {"pin_hash": "x", "attempts": 0,
                         "pin_expires_at": (
                             NOW + timedelta(hours=1)).isoformat()}}
    assert ts.delivery_pin_state(deal, NOW) == "active"
    deal["delivery"]["attempts"] = ts.DELIVERY_PIN_MAX_ATTEMPTS
    assert ts.delivery_pin_state(deal, NOW) == "locked"
    deal["delivery"]["attempts"] = 0
    deal["delivery"]["pin_expires_at"] = (
        NOW - timedelta(hours=1)).isoformat()
    assert ts.delivery_pin_state(deal, NOW) == "expired"
    assert ts.delivery_pin_state(_deal(), NOW) == "delivered"
    pin = ts.new_delivery_pin()
    assert len(pin) == 6 and pin.isdigit()
    assert ts.secret_matches(pin, "salt", ts.hash_secret(pin, "salt"))
    assert not ts.secret_matches("000000", "salt",
                                 ts.hash_secret(pin, "salt"))


def test_blind_reveal_never_early():
    deal = _deal(delivered_days_ago=1)
    # One side submitted inside the window: stays hidden.
    assert not ts.blind_reveal_due(["s1"], ["s1", "b1"], deal, NOW)
    # Both submitted: reveal immediately.
    assert ts.blind_reveal_due(["s1", "b1"], ["s1", "b1"], deal, NOW)
    # Window closed with one submission: reveals alone.
    old = _deal(delivered_days_ago=ts.BLIND_RATING_WINDOW_DAYS + 1)
    assert ts.blind_reveal_due(["b1"], ["s1", "b1"], old, NOW)
    # Nobody submitted: nothing to reveal.
    assert not ts.blind_reveal_due([], ["s1", "b1"], old, NOW)
    # No delivery: window never opened.
    assert ts.blind_window({}) == (None, None)
    with pytest.raises(ValueError):
        ts.validate_blind_rating(6, "", None)
    with pytest.raises(ValueError):
        ts.validate_blind_rating(True, "", None)


# --- 2. seriousness ----------------------------------------------------

def _ev(key, kind, days_ago=1):
    return {"key": key, "kind": kind,
            "at": (NOW - timedelta(days=days_ago)).isoformat()}


def test_seriousness_insufficient_data_is_honest():
    out = ts.seriousness_score([_ev("a", "deal_confirmed")], now=NOW)
    assert out["available"] is False
    assert out["score"] is None
    assert out["reason"] == "insufficient_outcomes"


def test_seriousness_explained_and_appeal_excludes():
    events = [_ev("a", "deal_confirmed"), _ev("b", "viewing_completed"),
              _ev("c", "viewing_no_show"), _ev("d", "offer_accepted")]
    out = ts.seriousness_score(events, now=NOW)
    assert out["available"] and out["events_counted"] == 4
    assert out["positive_events"] == 3
    assert out["negative_events"] == 1
    kinds = {r["kind"]: r for r in out["breakdown"]}
    assert kinds["viewing_no_show"]["weight_each"] == -4
    # Accepted appeal excludes the event (correction).
    fixed = ts.seriousness_score(events, excluded_keys=["c"], now=NOW)
    assert fixed["score"] > out["score"]
    assert fixed["negative_events"] == 0
    # Old events fall out of the window.
    old = [_ev(str(i), "viewing_no_show", days_ago=400)
           for i in range(5)]
    assert ts.seriousness_score(old, now=NOW)["available"] is False


# --- 3. verification levels -------------------------------------------

def test_verification_levels_declared_is_not_verified():
    user = {"phone_verified": True, "email_verified": False,
            "licence_declared": {"licence_type": "commercial",
                                 "number_masked": "***123",
                                 "country_code": "SA"}}
    out = ts.verification_levels(user, NOW)
    levels = {lv["key"]: lv["status"] for lv in out["levels"]}
    assert levels == {"phone": "verified", "email": "missing",
                      "identity": "missing", "licence": "declared"}
    assert out["tier"] == "contact"
    user["licence_verified_at"] = NOW.isoformat()
    user["licence_expires_at"] = (
        NOW + timedelta(days=30)).isoformat()
    out = ts.verification_levels(user, NOW)
    assert {lv["key"]: lv["status"]
            for lv in out["levels"]}["licence"] == "verified"
    assert out["tier"] == "licence"
    user["licence_expires_at"] = (
        NOW - timedelta(days=1)).isoformat()
    out = ts.verification_levels(user, NOW)
    assert {lv["key"]: lv["status"]
            for lv in out["levels"]}["licence"] == "expired"


def test_licence_declaration_masks_and_hashes():
    out = ts.validate_licence_declaration(
        "commercial", "7001234567", None, NOW)
    assert out["number_masked"] == "***567"
    assert "7001234567" not in str(out)
    with pytest.raises(ValueError):
        ts.validate_licence_declaration("bogus", "7001234567",
                                        None, NOW)
    with pytest.raises(ValueError):
        ts.validate_licence_declaration(
            "commercial", "7001234567",
            (NOW - timedelta(days=1)).isoformat(), NOW)


# --- 4. possession ------------------------------------------------------

def test_possession_badge_only_when_fresh():
    listing = {"possession": {
        "photo_url": "https://example.com/p.jpg",
        "completed_at": NOW.isoformat(),
        "badge_expires_at": (NOW + timedelta(days=3)).isoformat()}}
    block = ts.possession_public_block(listing, NOW)
    assert block["status"] == "fresh"
    assert block["platform_ocr_verified"] is False
    listing["possession"]["badge_expires_at"] = (
        NOW - timedelta(hours=1)).isoformat()
    assert ts.possession_public_block(listing, NOW) is None
    code = ts.new_possession_code()
    assert len(code) == 6
    assert not set(code) & set("0O1IL")


# --- 5. transparency gates ---------------------------------------------

def test_gated_metric_withholds_below_gate():
    small = ts.gated_metric("no_show_rate", 0.5, 2)
    assert small["available"] is False
    assert small["value"] is None and small["sample"] is None
    big = ts.gated_metric("no_show_rate", 0.1, 50)
    assert big["available"] and big["value"] == 0.1
    assert big["sample"] == 50


# --- 6. min offer + seller offer ---------------------------------------

def test_min_offer_validation_and_hidden_floor():
    assert ts.validate_min_offer(None, None, price=100) == (None,
                                                            "public")
    amount, vis = ts.validate_min_offer(80, "hidden", price=100)
    assert (amount, vis) == (80.0, "hidden")
    listing = {"min_offer_amount": 80,
               "min_offer_visibility": "hidden",
               "currency_code": "SAR"}
    assert ts.min_offer_public_block(listing) is None
    assert ts.offer_below_min(listing, 79.99)
    assert not ts.offer_below_min(listing, 80)
    listing["min_offer_visibility"] = "public"
    assert ts.min_offer_public_block(listing)["amount"] == 80.0
    for bad in [(120, "public"), (0, "public"), (50, "secret")]:
        with pytest.raises(ValueError):
            ts.validate_min_offer(bad[0], bad[1], price=100)
    with pytest.raises(ValueError):
        ts.validate_min_offer(50, "public", price=100,
                              listing_mode="barter")


def test_seller_offer_must_be_discount():
    assert ts.validate_seller_offer(None, 10, price=100) == (90.0,
                                                             10.0)
    assert ts.validate_seller_offer(75, None, price=100) == (75.0,
                                                             25.0)
    for amount, pct in [(100, None), (120, None), (None, 0),
                        (50, 10), (None, None)]:
        with pytest.raises(ValueError):
            ts.validate_seller_offer(amount, pct, price=100)


# --- server contracts ----------------------------------------------------

def test_server_contracts():
    for needle in (
            '"/deal-confirmations/{deal_id}/delivery-pin"',
            '"/deal-confirmations/{deal_id}/delivery-confirm"',
            '"/deal-confirmations/{deal_id}/blind-rating"',
            '"/deal-ratings/mine"',
            '"/users/me/seriousness"',
            '"/sellers/{seller_id}/seriousness"',
            '"/users/me/seriousness/appeals"',
            '"/admin/seriousness-appeals/{appeal_id}"',
            '"/users/me/licence-declaration"',
            '"/admin/users/{target_id}/licence-verification"',
            '"/listings/{listing_id}/possession-challenge"',
            '"/trust/transparency"',
            '"/listings/{listing_id}/offer-to-interested"',
            '"/seller-offers/mine"',
            '"auto_rejected"',
            "db.favorites.find(",
            "_process_trust_sweep"):
        assert needle in SERVER, needle
    # No payments/escrow language in the new flows.
    assert "escrow" not in SERVER.split(
        "Final sweep Phase B: trust-core remainder")[1].split(
        "safe-meeting viewings")[0].replace(
        "NO payments/escrow/holding", "")


def test_huge_or_nonfinite_amounts_never_crash_offer_helpers():
    huge = 10 ** 400
    with pytest.raises(ValueError):
        ts.validate_min_offer(huge, "public")
    assert ts.validate_min_offer(500, "public", price=1000) == (
        500.0, "public")
    assert ts.min_offer_public_block(
        {"min_offer_amount": huge,
         "min_offer_visibility": "public"}) is None
    assert ts.offer_below_min({"min_offer_amount": huge}, 100) is False
    with pytest.raises(ValueError):
        ts.validate_seller_offer(90, None, price=huge)
    with pytest.raises(ValueError):
        ts.validate_seller_offer(huge, None, price=1000)
    for bad in (float("inf"), float("nan"), "junk"):
        deal = {"delivery": {"pin_hash": "x", "attempts": bad}}
        assert ts.delivery_pin_state(deal, NOW) == "locked"


def test_malformed_stored_subdocs_never_crash_or_mint_trust():
    # Legacy/imported non-dict sub-documents read as absent.
    for bad in ("legacy", ["x"], 7):
        assert ts.delivery_pin_state({"delivery": bad}, NOW) == "none"
        assert ts.blind_window({"delivery": bad}) == (None, None)
        assert ts.blind_reveal_due(
            ["u1"], ["u1", "u2"], {"delivery": bad}, NOW) is False
        assert ts.verification_levels(
            {"licence_declared": bad}, NOW)["tier"] == "none"
        assert ts.possession_public_block(
            {"possession": bad}, NOW) is None
    assert ts.delivery_pin_state("legacy", NOW) == "none"
    assert ts.verification_levels("legacy", NOW)["tier"] == "none"
    assert ts.possession_public_block("legacy", NOW) is None
    assert ts.min_offer_public_block("legacy") is None
    assert ts.offer_below_min("legacy", 5) is False
    # Bare-string id collections must not iterate into character ids
    # and reveal a blind rating early.
    assert ts.blind_reveal_due("ab", "ab", {}, NOW) is False
    assert ts.blind_reveal_due(["u1", "u2"], ["u1", "u2"], {}, NOW)
    # One poisoned outcome row must not crash the seriousness score;
    # a bare-string exclusion must not exclude single-character keys.
    events = [{"kind": "deal_confirmed", "key": str(i)}
              for i in range(3)] + ["legacy", None]
    assert ts.seriousness_score(events, now=NOW)["available"] is True
    assert ts.seriousness_score("abc", now=NOW)["available"] is False
    assert ts.seriousness_score(
        events[:3], excluded_keys="0", now=NOW)["events_counted"] == 3
    # Transparency gate: malformed denominator/value never publishes.
    for value, denom in [(4.5, "20"), (float("inf"), 20),
                         (float("nan"), 20), (4.5, 10 ** 400),
                         ("4.5", 20), (4.5, True)]:
        row = ts.gated_metric("blind_rating_avg", value, denom)
        assert row["available"] is False and row["value"] is None
    healthy = ts.gated_metric("blind_rating_avg", 4.5, 20)
    assert healthy["available"] is True and healthy["value"] == 4.5
