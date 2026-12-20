"""Final sweep Phase A: adjacent features pure-logic + contract tests."""
import pathlib
import sys
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import adjacent_features as adj  # noqa: E402

NOW = datetime(2026, 12, 11, tzinfo=timezone.utc)
SERVER = (pathlib.Path(__file__).resolve().parents[1]
          / "server.py").read_text(encoding="utf-8")


# --- bundle -----------------------------------------------------------

def test_bundle_totals_and_bounds():
    assert adj.bundle_totals([100, 50], 10) == (150.0, 15.0, 135.0)
    for prices, pct in [([100], 10), ([100, 1], 10),
                        ([100, 50], 0), ([100, 50], 91),
                        ([100, None], 10), ([100] * 11, 10)]:
        with pytest.raises(ValueError):
            adj.bundle_totals(prices, pct)


def test_bundle_transition_roles():
    assert adj.bundle_transition(
        "pending", "accept", is_buyer=False, is_seller=True)[0] \
        == "accepted"
    assert adj.bundle_transition(
        "pending", "accept", is_buyer=True, is_seller=False)[1] \
        == "forbidden_role"
    assert adj.bundle_transition(
        "countered", "accept", is_buyer=True, is_seller=False)[0] \
        == "accepted"
    assert adj.bundle_transition(
        "accepted", "cancel", is_buyer=True, is_seller=False)[1] \
        == "invalid_transition"
    assert adj.bundle_transition(
        "pending", "accept", is_buyer=False, is_seller=True,
        expired=True)[1] == "expired"


# --- reservation ------------------------------------------------------

def test_reservation_public_block_hides_buyer_and_expiry():
    listing = {"reservation": {
        "status": "reserved", "buyer_id": "secret-buyer",
        "expires_at": (NOW + timedelta(hours=5)).isoformat()}}
    block = adj.reservation_public_block(listing, NOW)
    assert block == {"status": "reserved",
                     "expires_at": listing["reservation"]["expires_at"]}
    assert "secret-buyer" not in str(block)
    assert adj.reservation_active_for(listing, "other", NOW)
    assert not adj.reservation_active_for(listing, "secret-buyer", NOW)
    listing["reservation"]["expires_at"] = (
        NOW - timedelta(hours=1)).isoformat()
    assert adj.reservation_public_block(listing, NOW) is None
    assert not adj.reservation_active_for(listing, "other", NOW)


def test_reservation_transition_roles():
    assert adj.reservation_transition(
        "requested", "accept", is_buyer=False, is_seller=True)[0] \
        == "reserved"
    assert adj.reservation_transition(
        "reserved", "release", is_buyer=True, is_seller=False)[1] \
        == "forbidden_role"
    with pytest.raises(ValueError):
        adj.validate_hold_hours(169)


# --- vacation ---------------------------------------------------------

def test_vacation_validation_and_notification_gate():
    ends = adj.validate_vacation(
        (NOW + timedelta(days=7)).isoformat(), NOW)
    assert ends > NOW
    for bad in [(NOW + timedelta(minutes=30)).isoformat(),
                (NOW + timedelta(days=91)).isoformat(), "junk"]:
        with pytest.raises(ValueError):
            adj.validate_vacation(bad, NOW)
    record = {"active": True,
              "ends_at": (NOW + timedelta(days=3)).isoformat(),
              "pause_notifications": True}
    assert adj.vacation_suppresses(record, "listing_offer", NOW)
    assert not adj.vacation_suppresses(record, "security_alert", NOW)
    assert not adj.vacation_suppresses(
        record, "listing_moderation_flagged", NOW)
    record["pause_notifications"] = False
    assert not adj.vacation_suppresses(record, "listing_offer", NOW)


# --- barter / rental / short video ------------------------------------

def test_barter_validation():
    out = adj.validate_barter(
        {"want_category": "phones", "want_text": "آيفون حديث",
         "cash_difference": "pay"},
        category="cars", title="سيارة")
    assert out["have_category"] == "cars"
    assert out["have_text"] == "سيارة"
    for raw in [None, {}, {"want_category": "phones"},
                {"want_category": "phones", "want_text": "x"},
                {"want_category": "phones", "want_text": "هاتف جيد",
                 "cash_difference": "maybe"}]:
        with pytest.raises(ValueError):
            adj.validate_barter(raw, category="cars", title="سيارة")


def test_rental_terms_photo_verification():
    out = adj.validate_rental_terms(
        {"min_days": 2, "max_days": 10, "deposit_amount": 500},
        price=100, image_count=4)
    assert out["price_per_day"] == 100.0
    assert out["deposit_held_by_platform"] is False
    assert out["require_handover_photos"] is True
    with pytest.raises(ValueError):  # not enough condition photos
        adj.validate_rental_terms({}, price=100, image_count=2)
    with pytest.raises(ValueError):  # symbolic daily price
        adj.validate_rental_terms({}, price=1, image_count=5)
    with pytest.raises(ValueError):  # max < min
        adj.validate_rental_terms(
            {"min_days": 5, "max_days": 2}, price=100, image_count=5)


def test_rental_days_quote_overlap_photos():
    days, start, end = adj.rental_days("2026-12-20", "2026-12-22")
    assert days == 3
    terms = {"min_days": 2, "max_days": 5, "price_per_day": 100}
    assert adj.rental_quote(terms, days) == 300.0
    with pytest.raises(ValueError):
        adj.rental_quote(terms, 1)
    assert adj.dates_overlap(start, end, end, end)
    assert not adj.dates_overlap(
        start, end, end + timedelta(days=1), end + timedelta(days=2))
    assert adj.validate_photo_urls(["https://x/1.jpg"] * 2, 1) == \
        ["https://x/1.jpg"]
    with pytest.raises(ValueError):
        adj.validate_photo_urls(["javascript:alert(1)"], 1)


def test_mode_combination_and_short_video():
    adj.validate_mode_combination(
        "barter", listing_format="standard", post_type="offer",
        category="cars")
    for kwargs in [
            dict(listing_format="auction", post_type="offer",
                 category="cars"),
            dict(listing_format="standard", post_type="request",
                 category="cars"),
            dict(listing_format="standard", post_type="offer",
                 category="jobs")]:
        with pytest.raises(ValueError):
            adj.validate_mode_combination("rental", **kwargs)
    out = adj.validate_short_video(
        {"enabled": True, "duration_seconds": 45},
        videos=["https://x/v.mp4"])
    assert out["duration_declared"] is True
    with pytest.raises(ValueError):
        adj.validate_short_video(
            {"enabled": True, "duration_seconds": 91},
            videos=["https://x/v.mp4"])
    with pytest.raises(ValueError):
        adj.validate_short_video(
            {"enabled": True, "duration_seconds": 30}, videos=[])


def test_short_video_poster_url_rejects_smuggled_hosts():
    for poster in ["//evil.example/x.jpg", "/\\evil.example/x.jpg",
                   "https://[::1/x.jpg",
                   "https://user:pass@evil.example/x.jpg",
                   "https://evil.example:99999/x.jpg",
                   "https://evil.example:0/x.jpg", "https:///x.jpg"]:
        with pytest.raises(ValueError):
            adj.validate_short_video(
                {"enabled": True, "duration_seconds": 10,
                 "poster_url": poster}, videos=["https://x/v.mp4"])
    for poster in ["/uploads/x.jpg",
                   "https://res.cloudinary.com/demo/x.jpg",
                   "https://cdn.example.com:8443/x.jpg"]:
        out = adj.validate_short_video(
            {"enabled": True, "duration_seconds": 10,
             "poster_url": poster}, videos=["https://x/v.mp4"])
        assert out["poster_url"] == poster


# --- auction room -----------------------------------------------------

def test_room_block_is_honest_about_streaming():
    block = adj.room_public_block({}, presence_count=3)
    assert block["streaming"] == "not_configured"
    assert block["presence_count"] == 3
    with pytest.raises(ValueError):
        adj.validate_slow_mode(121)
    assert adj.validate_room_message("  مزايدة   جميلة ") == \
        "مزايدة جميلة"


# --- sold-price history -----------------------------------------------

def _deal(price, seller, buyer, days_ago=5, asking=None):
    return {"final_price": price, "seller_id": seller,
            "buyer_id": buyer, "asking_price": asking or price,
            "confirmed_at": (NOW - timedelta(days=days_ago))
            .isoformat()}


def test_sold_aggregate_honesty_gate():
    deals = [_deal(100 + i * 10, f"s{i % 3}", f"b{i}")
             for i in range(5)]
    agg = adj.sold_price_aggregate(deals, NOW)
    assert agg["samples"] == 5
    assert agg["distinct_sellers"] == 3
    assert agg["median"] == 120.0
    # Below every gate dimension -> unavailable, not a small sample.
    assert adj.sold_price_aggregate(deals[:4], NOW) is None
    one_seller = [_deal(100 + i, "s1", f"b{i}") for i in range(6)]
    assert adj.sold_price_aggregate(one_seller, NOW) is None
    stale = [_deal(100 + i * 10, f"s{i % 3}", f"b{i}", days_ago=200)
             for i in range(5)]
    assert adj.sold_price_aggregate(stale, NOW) is None


def test_sold_aggregate_trims_wash_and_symbolic():
    deals = [_deal(100 + i * 10, f"s{i % 3}", f"b{i}")
             for i in range(5)]
    deals.append(_deal(100000, "s9", "b9", asking=100))  # wash
    deals.append(_deal(1, "s8", "b8", asking=100))       # symbolic
    agg = adj.sold_price_aggregate(deals, NOW)
    assert agg["samples"] == 5
    assert not adj.deal_price_sane(10, 1000)
    assert adj.deal_price_sane(900, 1000)


# --- endpoint contract (source-level, smoke covers behaviour) ---------

def test_adjacent_routes_exist_and_are_country_isolated():
    for route in ('@api.post("/bundle-offers")',
                  '@api.get("/bundle-offers/mine")',
                  '@api.post("/listings/{listing_id}/reserve-request")',
                  '@api.get("/reservations/mine")',
                  '@api.put("/users/me/vacation")',
                  '@api.delete("/users/me/vacation")',
                  '@api.get("/barter/listings")',
                  '@api.get("/barter/matches")',
                  '@api.post("/listings/{listing_id}/rental-requests")',
                  '@api.get("/rental-requests/mine")',
                  '@api.get("/listings/short-videos")',
                  '@api.get("/auctions/{listing_id}/room")',
                  '@api.post("/auctions/{listing_id}/room/messages")',
                  '@api.post("/auctions/{listing_id}/room/live")',
                  '@api.post("/listings/{listing_id}/deal-confirmation")',
                  '@api.get("/sold-prices/history")'):
        assert route in SERVER, route
    # No money movement vocabulary in the adjacent section.
    section = SERVER.split("Final sweep Phase A: adjacent features")[1] \
        .split("# --- safe-meeting viewings")[0]
    code = "\n".join(
        line for line in section.splitlines()
        if not line.strip().startswith("#"))
    for banned in ("escrow", "checkout", "payment_intent",
                   "wallet_debit", "charge_card"):
        assert banned not in code.lower(), banned
    assert '"payment": "offline_between_parties"' in section
    assert '"deposit_held_by_platform": False' in section


def test_rereview_contracts():
    """Independent re-review fixes stay fixed (source contracts)."""
    src = SERVER
    # Public adjacent reads use the public bucket, not private_read.
    assert '"/api/barter/listings", "/api/sold-prices/history"' in src
    # Bundle one-open is atomic via open_key partial unique index.
    assert '"open_key": hashlib.sha256' in src
    assert 'name="bundles_one_open", unique=True' in src
    # Rental accept serializes per listing (overlap race).
    assert "rental_accept_locks" in src
    # Vacation silence covers the price-drop direct insert path.
    assert "_adj.vacation_active(_vac)" in src
    # Rental condition photos obey signed-upload ownership.
    assert "_validate_listing_media_for_user(user, photos, [], None)" in src


def test_huge_json_int_is_value_error_not_overflow():
    """10**400 in a raw-dict field: float() raises OverflowError,
    which escapes the endpoints' ValueError -> 422 mapping as a
    500. Every numeric entry point must reject it as ValueError."""
    huge = 10 ** 400
    with pytest.raises(ValueError):
        adj.validate_barter(
            {"want_category": "cars", "want_text": "سيارة بديلة",
             "estimated_value": huge},
            category="phones", title="هاتف")
    with pytest.raises(ValueError):
        adj.validate_rental_terms({"deposit_amount": huge},
                                  price=100, image_count=3)
    with pytest.raises(ValueError):
        adj.validate_short_video(
            {"enabled": True, "duration_seconds": huge},
            videos=["https://x/v.mp4"])
    with pytest.raises(ValueError):
        adj.bundle_totals([100, 200], huge)


def test_photo_urls_reject_protocol_relative_and_credentialed():
    """Condition photos obey the same URL law as the short-video
    poster: protocol-relative/backslash off-site URLs, userinfo
    credentials, invalid ports and embedded whitespace are invalid;
    site-relative and clean absolute URLs still pass."""
    ok = ["/uploads/a.jpg", "https://cdn.example/a.jpg",
          "http://cdn.example:8080/b.jpg"]
    assert adj.validate_photo_urls(ok, 3) == ok
    for bad in ("//evil.example/x.jpg", "/\\evil.example/x.jpg",
                "https://user:pass@evil.example/x.jpg",
                "https://evil.example:99999/x.jpg",
                "https://evil.example/x y.jpg",
                "javascript:alert(1)"):
        with pytest.raises(ValueError):
            adj.validate_photo_urls([bad, "/ok.jpg", "/ok2.jpg"], 3)
    with pytest.raises(ValueError):
        adj.validate_photo_urls("//evil.example/x.jpg", 1)
