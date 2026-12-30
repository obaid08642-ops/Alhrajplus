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


def test_blind_rating_aggregate_empty_or_none_avg_is_honest():
    # Real MongoDB: no row. mongomock / non-numeric stars:
    # one row whose avg is None (the float(None) 500).
    assert ts.blind_rating_aggregate([]) == (0, None)
    assert ts.blind_rating_aggregate(None) == (0, None)
    assert ts.blind_rating_aggregate(
        [{"_id": None, "avg": None, "count": 0}]) == (0, None)
    # Revealed rows exist but carry no numeric stars: the count
    # stays a fact, the average stays null even past the gate.
    count, avg = ts.blind_rating_aggregate(
        [{"_id": None, "avg": None, "count": 9}])
    assert (count, avg) == (9, None)
    metric = ts.gated_metric("blind_rating_avg", avg, count)
    assert metric["available"] is False
    assert metric["value"] is None and metric["sample"] is None
    # Malformed stored shapes fail closed, never crash or mint.
    for rows in ([{}], ["legacy"], [{"avg": "5", "count": "9"}],
                 [{"avg": True, "count": True}],
                 [{"avg": float("nan"), "count": 9}],
                 [{"avg": float("inf"), "count": -1}],
                 [{"avg": 10 ** 400, "count": 10 ** 400}]):
        count, avg = ts.blind_rating_aggregate(rows)
        assert avg is None
        assert ts.gated_metric(
            "blind_rating_avg", avg, count)["available"] is False
    # Healthy behaviour unchanged: count as-is, avg rounded to 2.
    assert ts.blind_rating_aggregate(
        [{"_id": None, "avg": 4.567, "count": 7}]) == (7, 4.57)
    assert ts.blind_rating_aggregate(
        [{"_id": None, "avg": 5, "count": 5}]) == (5, 5.0)


def test_transparency_handler_empty_market_returns_zeros(
        monkeypatch):
    # End-to-end on the exact empty mongomock shape that 500'd:
    # every count is an honest 0, every metric null/unavailable.
    import asyncio

    from mongomock_motor import AsyncMongoMockClient

    import server

    mock = AsyncMongoMockClient()["transparency_empty"]
    monkeypatch.setattr(server, "db", mock)
    out = asyncio.run(server.trust_transparency("SA"))
    assert out["country_code"] == "SA"
    assert out["counts"] and all(
        value == 0 for value in out["counts"].values())
    assert out["metrics"] and all(
        metric["available"] is False
        and metric["value"] is None
        and metric["sample"] is None
        for metric in out["metrics"])
    # Healthy seeded ratings still publish past the gate.
    now = datetime.now(timezone.utc).isoformat()

    async def seed():
        await mock.deal_ratings.insert_many([
            {"country_code": "SA", "status": "revealed",
             "revealed_at": now, "stars": stars}
            for stars in (5, 4, 4, 4, 4)])

    asyncio.run(seed())
    out = asyncio.run(server.trust_transparency("SA"))
    assert out["counts"]["revealed_blind_ratings"] == 5
    blind = {m["key"]: m for m in out["metrics"]}["blind_rating_avg"]
    assert blind["available"] is True
    assert blind["value"] == 4.2 and blind["sample"] == 5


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


# --- P12 U-021/U-097: author edit/delete + PIN abuse mirror ----------

def test_pin_mint_cooldown_only_while_active():
    deal = {"delivery": {"pin_hash": "x", "attempts": 0,
                         "pin_created_at": NOW.isoformat(),
                         "pin_expires_at": (
                             NOW + timedelta(hours=72)).isoformat()}}
    assert ts.pin_mint_cooldown_remaining(deal, NOW) > 0
    assert ts.pin_mint_cooldown_remaining(
        deal, NOW + timedelta(seconds=61)) == 0
    deal["delivery"]["attempts"] = ts.DELIVERY_PIN_MAX_ATTEMPTS
    assert ts.pin_mint_cooldown_remaining(deal, NOW) == 0  # locked: remint
    assert '"/deal-ratings/{rating_id}"' in SERVER
    assert '"delivery.attempts": {"$lt"' in SERVER  # atomic reservation


def test_author_edit_delete_blind_rating_syncs_published(monkeypatch):
    import asyncio

    from fastapi import HTTPException, Response
    from mongomock_motor import AsyncMongoMockClient

    import server

    mock = AsyncMongoMockClient()["p12_rating"]
    monkeypatch.setattr(server, "db", mock)
    now = datetime.now(timezone.utc).isoformat()
    author = {"id": "b1", "country_code": "EG"}
    other = {"id": "s1", "country_code": "EG"}

    async def seed():
        await mock.users.insert_one(
            {"id": "s1", "country_code": "EG", "banned": False})
        await mock.deal_ratings.insert_one({
            "id": "r1", "deal_id": "d1", "listing_id": "l1",
            "country_code": "EG", "author_id": "b1",
            "subject_id": "s1", "role": "buyer", "stars": 2,
            "comment": "تأخر", "would_deal_again": None,
            "status": "revealed", "revealed_at": now,
            "window_closes_at": now, "created_at": now,
            "updated_at": now})
        await mock.ratings.insert_one({
            "id": "r1", "author_id": "b1", "seller_id": "s1",
            "stars": 2, "comment": "تأخر", "source": "blind_deal",
            "country_code": "EG", "created_at": now})

    asyncio.run(seed())
    # Stranger/subject cannot edit or delete: same 404 as missing.
    for who in (other, {"id": "x", "country_code": "EG"},
                {"id": "b1", "country_code": "SA"}):
        with pytest.raises(HTTPException) as exc:
            asyncio.run(server.edit_blind_rating(
                "r1", server.BlindRatingIn(stars=5), Response(), who))
        assert exc.value.status_code == 404
    out = asyncio.run(server.edit_blind_rating(
        "r1", server.BlindRatingIn(stars=4, comment="أفضل"),
        Response(), author))
    assert out["stars"] == 4 and out["edited"] is True
    published = asyncio.run(mock.ratings.find_one({"id": "r1"}))
    assert published["stars"] == 4 and published["comment"] == "أفضل"
    summary = asyncio.run(server.get_seller_ratings_summary("s1"))
    assert summary["count"] == 1 and summary["average"] == 4
    assert summary["distribution"]["4"] == 1
    assert summary["items_total"] == 1
    with pytest.raises(HTTPException):
        asyncio.run(server.delete_blind_rating("r1", Response(), other))
    out = asyncio.run(server.delete_blind_rating(
        "r1", Response(), author))
    assert out["status"] == "deleted"
    assert asyncio.run(mock.deal_ratings.count_documents({})) == 0
    assert asyncio.run(mock.ratings.count_documents({})) == 0
    summary = asyncio.run(server.get_seller_ratings_summary("s1"))
    assert summary["count"] == 0 and summary["average"] is None
