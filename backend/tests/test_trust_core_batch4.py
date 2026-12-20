"""Competitor-gap batch 4, slice A: backend trust core.

Locks: risk score from real signals only (reason codes, no
weights, high routes to moderation review — never auto-ban),
duplicate-photo detection across sellers (same seller allowed),
mandatory defect disclosure with legacy grandfathering, IMEI/VIN
validation + masking (full value never stored or exposed), price
percentile behind the 8-sample honesty gate, and the safe-meeting
viewing lifecycle with country isolation + block handling.
"""
import asyncio
import io
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException, Response
from mongomock_motor import AsyncMongoMockClient
from PIL import Image

import server
import trust_core as tc


def run(coro):
    return asyncio.run(coro)


NOW = datetime.now(timezone.utc)
SELLER = {"id": "seller1", "country_code": "SA", "role": "user",
          "created_at": "2020-01-01T00:00:00+00:00"}
BUYER = {"id": "buyer1", "country_code": "SA", "role": "user",
         "created_at": "2020-01-01T00:00:00+00:00"}
EG_BUYER = {"id": "buyer_eg", "country_code": "EG", "role": "user",
            "created_at": "2020-01-01T00:00:00+00:00"}


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["trust_core_batch4"]
    monkeypatch.setattr(server, "db", mock)
    sent = []

    async def fake_notify(user_id, **kwargs):
        sent.append({"user_id": user_id, **kwargs})
        return True

    monkeypatch.setattr(server, "_send_user_notification",
                        fake_notify)
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    monkeypatch.setattr(server, "_refresh_listing_discovery",
                        lambda *a, **k: None)
    mock.sent_notifications = sent
    return mock


def car_payload(**extra):
    body = {
        "title": "تويوتا كامري 2021 فل كامل",
        "description": "وصف تفصيلي كافٍ لحالة السيارة والصيانة",
        "price": 50000, "category": "cars",
        "subcategory": "cars_used", "city": "الرياض",
        "show_phone": False,
        "custom_fields": {"make": "تويوتا", "model": "كامري",
                          "year": 2021, "transmission": "automatic",
                          "fuel_type": "petrol",
                          "condition": "excellent",
                          "seller_type": "individual"},
        "defects_declaration": {"status": "none_declared",
                                "items": []},
    }
    body.update(extra)
    return body


def seed_listing(db, lid, uid="other1", **extra):
    row = {
        "id": lid, "user_id": uid, "country_code": "SA",
        "title": f"Item {lid}", "description": "وصف تفصيلي",
        "price": 100000, "currency": "ر.س", "currency_code": "SAR",
        "category": "cars", "subcategory": "cars_used",
        "city": "الرياض", "images": [], "status": "active",
        "moderation": "approved",
        "created_at": NOW.isoformat(),
        "expires_at": (NOW + timedelta(days=30)).isoformat(),
        "custom_fields": {},
    }
    row.update(extra)
    run(db.listings.insert_one(row))
    return row


# ------------------------------------------------------------ pure logic

def test_imei_validation_and_masking():
    assert tc.normalize_imei("490154203237518") == "490154203237518"
    assert tc.normalize_imei("4901 5420 3237 518") == "490154203237518"
    assert tc.normalize_imei("490154203237519") is None  # bad Luhn
    assert tc.normalize_imei("12345") is None
    assert tc.normalize_imei("") is None
    masked = tc.mask_imei("490154203237518")
    assert masked.startswith("49") and masked.endswith("18")
    assert "0154203237" not in masked
    rec = tc.identifier_record("imei", "490154203237518")
    assert rec["verified"] is False
    assert "490154203237518" not in str(rec)


def test_vin_validation_and_masking():
    assert tc.normalize_vin("1hgcm82633a004352") == "1HGCM82633A004352"
    assert tc.normalize_vin("1HGCM82633A00435I") is None  # I excluded
    assert tc.normalize_vin("SHORT") is None
    masked = tc.mask_vin("1HGCM82633A004352")
    assert masked.startswith("1HG") and masked.endswith("352")
    assert "CM82633A00" not in masked


def test_disclosure_required_matrix():
    assert tc.disclosure_required("cars", "cars_used")
    assert tc.disclosure_required("cars", "motorcycles")
    assert not tc.disclosure_required("cars", "spare_parts")
    assert not tc.disclosure_required("cars", "plates")
    assert tc.disclosure_required("phones", "smartphones")
    assert not tc.disclosure_required("phones", "phone_accessories")
    assert tc.disclosure_required("electronics", "laptops")
    assert not tc.disclosure_required("furniture", "sofas")
    assert not tc.disclosure_required("cars", "cars_used", "request")


def test_defects_declaration_validation():
    ok = tc.validate_defects_declaration(
        {"status": "has_defects",
         "items": [{"code": "screen_damage", "note": "كسر بسيط"}]})
    assert ok["items"][0]["code"] == "screen_damage"
    for bad in ({"status": "none_declared",
                 "items": [{"code": "other", "note": "x"}]},
                {"status": "has_defects", "items": []},
                {"status": "has_defects",
                 "items": [{"code": "bogus", "note": ""}]},
                {"status": "has_defects",
                 "items": [{"code": "other", "note": ""}]},
                {"status": "maybe", "items": []},
                "none"):
        with pytest.raises(ValueError):
            tc.validate_defects_declaration(bad)


def test_risk_scoring_signals_and_levels():
    clean = tc.compute_risk({})
    assert clean == {"score": 0, "level": "low", "reasons": [],
                     "routes_to_review": False}
    cheap = tc.compute_risk({"price_ratio": 0.4})
    assert cheap["level"] == "medium"
    assert [r["code"] for r in cheap["reasons"]] == [
        "price_far_below_market"]
    # No weights leak in the reason shape.
    assert set(cheap["reasons"][0]) == {"code"}
    high = tc.compute_risk({
        "price_ratio": 0.4, "duplicate_photo_other_seller": True})
    assert high["level"] == "high" and high["routes_to_review"]
    # Price signal only inside the observed ratio bands.
    assert tc.compute_risk({"price_ratio": 0.9})["score"] == 0
    assert tc.compute_risk({"repeated_identical_count": 1})[
        "score"] == 0
    assert tc.compute_risk({"repeated_identical_count": 2})[
        "reasons"][0]["code"] == "repeated_identical_listings"


def test_price_percentile_honesty_gate():
    assert tc.price_percentile_block(100, [1000] * 7,
                                     "city_subcategory") is None
    block = tc.price_percentile_block(40000, [100000] * 10,
                                      "city_subcategory")
    assert block["samples"] == 10
    assert block["below_median_pct"] == 60.0
    assert block["cheaper_than_pct"] == 100.0
    assert block["warning"] is True
    fair = tc.price_percentile_block(95000, [100000] * 10,
                                     "country_category")
    assert fair["warning"] is False


def _png_bytes(invert=False, size=(64, 64)):
    img = Image.new("L", size)
    pixels = []
    for y in range(size[1]):
        for x in range(size[0]):
            value = ((x * 37 + y * 91) % 256)
            pixels.append(255 - value if invert else value)
    img.putdata(pixels)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_dhash_near_duplicate():
    original = tc.dhash_bytes(_png_bytes())
    small = Image.open(io.BytesIO(_png_bytes())).resize((32, 32))
    buf = io.BytesIO()
    small.save(buf, format="PNG")
    resized = tc.dhash_bytes(buf.getvalue())
    different = tc.dhash_bytes(_png_bytes(invert=True))
    assert original and resized and different
    assert tc.hamming_hex(original, resized) <= \
        tc.NEAR_DUPLICATE_MAX_DISTANCE
    assert tc.hamming_hex(original, different) > \
        tc.NEAR_DUPLICATE_MAX_DISTANCE
    assert tc.dhash_bytes(b"not an image") is None
    # Banding guarantee: near hashes share a band.
    assert set(tc.hash_bands(original)) & set(tc.hash_bands(resized))


def test_viewing_transition_matrix():
    at = NOW + timedelta(hours=5)
    assert tc.viewing_transition(
        "proposed", "accept", is_proposer=False, now=NOW,
        proposed_at=at)[0] == "accepted"
    assert tc.viewing_transition(
        "proposed", "accept", is_proposer=True, now=NOW,
        proposed_at=at)[1] == "proposer_cannot_respond"
    assert tc.viewing_transition(
        "accepted", "cancel", is_proposer=True, now=NOW,
        proposed_at=at)[0] == "cancelled"
    assert tc.viewing_transition(
        "accepted", "report_no_show", is_proposer=False, now=NOW,
        proposed_at=at)[1] == "not_yet_due"
    assert tc.viewing_transition(
        "accepted", "report_no_show", is_proposer=False,
        now=at + timedelta(hours=1), proposed_at=at)[0] == \
        "no_show_reported"
    assert tc.viewing_transition(
        "accepted", "report_no_show", is_proposer=False,
        now=at + timedelta(days=8), proposed_at=at)[1] == \
        "report_window_closed"


# ------------------------------------------------------------ create/edit

def test_create_car_without_disclosure_blocked(db):
    payload = car_payload()
    del payload["defects_declaration"]
    with pytest.raises(HTTPException) as exc:
        run(server.create_listing(server.ListingIn(**payload),
                                  user=SELLER))
    assert exc.value.status_code == 422
    assert "defects_declaration" in str(exc.value.detail)


def test_create_car_with_defects_and_vin_masked(db):
    payload = car_payload(
        defects_declaration={
            "status": "has_defects",
            "items": [{"code": "body_damage",
                       "note": "خدش، للتواصل 0551234567"}]},
        custom_fields={**car_payload()["custom_fields"],
                       "vin": "1HGCM82633A004352"})
    doc = run(server.create_listing(server.ListingIn(**payload),
                                    user=SELLER))
    assert doc["moderation"] == "approved"
    assert doc["defects_declaration"]["items"][0]["code"] == \
        "body_damage"
    # Contact details masked out of the public defect note.
    assert "0551234567" not in str(doc["defects_declaration"])
    # Full VIN nowhere: not in custom_fields, identifiers, blob.
    assert doc["custom_fields"]["vin"].startswith("1HG")
    assert "CM82633A00" not in str(doc)
    assert doc["identifiers"]["vin"]["verified"] is False
    assert doc["disclosure_incomplete"] is False
    assert doc["risk_summary"]["level"] in ("low", "medium")


def test_create_phone_imei_validated_and_masked(db):
    payload = {
        "title": "ايفون 15 برو ماكس", "description": "وصف تفصيلي كافٍ",
        "price": 3000, "category": "phones",
        "subcategory": "smartphones", "city": "الرياض",
        "show_phone": False,
        "custom_fields": {"brand": "apple",
                          "model": "iphone_15_pro_max",
                          "condition": "used"},
        "defects_declaration": {"status": "none_declared",
                                "items": []},
        "imei": "490154203237519",  # bad check digit
    }
    with pytest.raises(HTTPException) as exc:
        run(server.create_listing(server.ListingIn(**payload),
                                  user=SELLER))
    assert exc.value.status_code == 422
    payload["imei"] = "490154203237518"
    doc = run(server.create_listing(server.ListingIn(**payload),
                                    user=SELLER))
    assert doc["identifiers"]["imei"]["masked"].endswith("18")
    assert "490154203237518" not in str(doc)


def test_high_risk_routes_to_moderation_review(db):
    # Comparable sample: 10 sellers at 100k in the same city/subcat.
    for i in range(10):
        seed_listing(db, f"comp{i}", uid=f"comp_seller{i}")
    # Another seller already uses this exact photo URL.
    photo = "https://res.cloudinary.com/demo/image/upload/x.jpg"
    seed_listing(
        db, "victim", uid="victim_seller", price=90000,
        media_hashes=[{"url_hash": tc.url_fingerprint(photo),
                       "dhash": None, "ahash": None,
                       "status": "url_only"}])
    payload = car_payload(
        title="كامري بسعر لا يصدق", price=40000, images=[photo],
        description="وصف تفصيلي، واتساب 0551234567 للتواصل السريع")
    doc = run(server.create_listing(server.ListingIn(**payload),
                                    user=SELLER))
    codes = [r["code"] for r in doc["risk_summary"]["reasons"]]
    assert "price_far_below_market" in codes
    assert "duplicate_photo_other_seller" in codes
    assert doc["risk_summary"]["level"] == "high"
    # Routed to review, not rejected/banned.
    assert doc["moderation"] == "pending"
    assert doc["status"] == "active"
    assert "risk_high" in doc["moderation_flags"]
    # duplicate ids are stored for admin, never returned to seller.
    assert "duplicate_photo_of" not in doc
    stored = run(db.listings.find_one({"id": doc["id"]}, {"_id": 0}))
    assert stored["duplicate_photo_of"] == ["victim"]
    # Percentile snapshot exists behind the sample gate.
    assert doc["price_percentile"]["samples"] >= 8
    assert doc["price_percentile"]["warning"] is True
    assert doc["price_percentile"]["scope"] == "city_subcategory"


def test_same_seller_photo_reuse_not_penalized(db):
    photo = "https://res.cloudinary.com/demo/image/upload/mine.jpg"
    seed_listing(
        db, "mine_old", uid="seller1",
        media_hashes=[{"url_hash": tc.url_fingerprint(photo),
                       "dhash": None, "ahash": None,
                       "status": "url_only"}])
    doc = run(server.create_listing(
        server.ListingIn(**car_payload(images=[photo])),
        user=SELLER))
    codes = [r["code"] for r in doc["risk_summary"]["reasons"]]
    assert "duplicate_photo_other_seller" not in codes
    assert doc["risk_summary"]["same_seller_photo_reuse"] is True
    assert doc["moderation"] == "approved"


def test_duplicate_identifier_other_seller_flagged(db):
    rec = tc.identifier_record("imei", "490154203237518")
    seed_listing(db, "clone", uid="clone_seller", category="phones",
                 subcategory="smartphones",
                 identifiers={"imei": rec})
    payload = {
        "title": "ايفون 15 برو", "description": "وصف تفصيلي كافٍ",
        "price": 3000, "category": "phones",
        "subcategory": "smartphones", "city": "الرياض",
        "show_phone": False,
        "custom_fields": {"brand": "apple",
                          "model": "iphone_15_pro_max",
                          "condition": "used"},
        "defects_declaration": {"status": "none_declared",
                                "items": []},
        "imei": "490154203237518",
    }
    doc = run(server.create_listing(server.ListingIn(**payload),
                                    user=SELLER))
    codes = [r["code"] for r in doc["risk_summary"]["reasons"]]
    assert "duplicate_identifier_other_seller" in codes


def test_legacy_listing_edit_grandfathered(db):
    seed_listing(db, "legacy1", uid="seller1")
    updated = run(server.update_listing(
        "legacy1",
        server.ListingUpdateIn(title="عنوان محدث للسيارة القديمة"),
        user=SELLER))
    assert updated["title"].startswith("عنوان محدث")
    assert updated["disclosure_incomplete"] is True
    # Answering later clears the flag.
    updated = run(server.update_listing(
        "legacy1",
        server.ListingUpdateIn(defects_declaration={
            "status": "has_defects",
            "items": [{"code": "engine_issue", "note": "صوت خفيف"}]}),
        user=SELLER))
    assert updated["disclosure_incomplete"] is False
    # Clearing an answered declaration is refused.
    with pytest.raises(HTTPException) as exc:
        run(server.update_listing(
            "legacy1",
            server.ListingUpdateIn(defects_declaration=None),
            user=SELLER))
    assert exc.value.status_code == 422


def test_risk_preview_endpoint(db):
    for i in range(10):
        seed_listing(db, f"comp{i}", uid=f"comp_seller{i}")
    result = run(server.listing_risk_preview(
        server.RiskPreviewIn(
            title="كامري رخيصة", description="وصف تفصيلي كافٍ",
            price=40000, category="cars", subcategory="cars_used",
            city="الرياض"),
        Response(), user=SELLER))
    codes = [r["code"] for r in result["reasons"]]
    assert "price_far_below_market" in codes
    assert "missing_defect_disclosure" in codes
    assert result["disclosure"] == {
        "required": True, "answered": False, "status": None}
    assert result["price_percentile"]["warning"] is True
    # Country isolation: EG preview from an SA account is a 409.
    with pytest.raises(HTTPException) as exc:
        run(server.listing_risk_preview(
            server.RiskPreviewIn(category="cars", country_code="EG"),
            Response(), user=SELLER))
    assert exc.value.status_code == 409


def test_public_scrub_and_detail_blocks(db):
    rec = tc.identifier_record("vin", "1HGCM82633A004352")
    item = {
        "id": "x1", "category": "cars", "subcategory": "cars_used",
        "custom_fields": {"vin": "1HGCM82633A004352"},
        "defects_declaration": {"status": "none_declared",
                                "items": []},
        "identifiers": {"vin": rec},
        "risk_score": 80, "risk_level": "high",
        "risk_reasons": ["risk_high"], "media_hashes": [{}],
        "media_hash_bands": ["0:ab"], "duplicate_photo_of": ["y"],
        "price_percentile_snapshot": {"samples": 10,
                                      "warning": True},
    }
    snapshot = item["price_percentile_snapshot"]
    identifiers = item["identifiers"]
    server._public_feed_scrub(item)
    for key in ("risk_score", "risk_level", "media_hashes",
                "identifiers", "duplicate_photo_of",
                "price_percentile_snapshot"):
        assert key not in item
    item["price_percentile_snapshot"] = snapshot
    item["identifiers"] = identifiers
    server._attach_trust_blocks(item)
    assert item["disclosure"]["status"] == "none_declared"
    assert item["disclosure"]["verified"] is False
    assert item["identifiers"]["vin"]["masked"].endswith("352")
    assert "CM82633A00" not in str(item)
    assert item["price_percentile"]["samples"] == 10
    # Legacy unanswered listing is labelled, not hidden.
    legacy = {"category": "cars", "subcategory": "cars_used",
              "custom_fields": {}}
    server._attach_trust_blocks(legacy)
    assert legacy["disclosure"]["status"] == "not_declared"
    assert legacy["price_percentile"] is None


def test_admin_risk_filter(db):
    seed_listing(db, "risky1", risk_level="medium", risk_score=40)
    seed_listing(db, "clean1", risk_level="low", risk_score=0)
    result = run(server.admin_listings(flag_kind="risk"))
    ids = {i["id"] for i in result["items"]}
    assert "risky1" in ids and "clean1" not in ids
    risky = next(i for i in result["items"] if i["id"] == "risky1")
    assert risky["risk_score"] == 40  # admin-visible


# ------------------------------------------------------------ viewings

def _propose(db, buyer=BUYER, **extra):
    seed_listing(db, "view_listing", uid="seller1")
    body = {
        "listing_id": "view_listing",
        "proposed_at": (NOW + timedelta(days=1)).isoformat(),
        "place_name": "مواقف مول الرياض بارك",
    }
    body.update(extra)
    return run(server.propose_viewing(
        server.ViewingProposeIn(**body), Response(), user=buyer))


def test_viewing_lifecycle(db):
    view = _propose(db)
    assert view["status"] == "proposed"
    assert view["role"] == "buyer"
    assert view["safety"]["safety_url"] == "/safety"
    vid = view["id"]
    # Duplicate pending proposal refused.
    with pytest.raises(HTTPException) as exc:
        _propose(db)
    assert exc.value.status_code == 409
    # Proposer cannot accept their own proposal.
    with pytest.raises(HTTPException):
        run(server.respond_viewing(
            vid, server.ViewingRespondIn(action="accept"),
            Response(), user=BUYER))
    accepted = run(server.respond_viewing(
        vid, server.ViewingRespondIn(action="accept"),
        Response(), user=SELLER))
    assert accepted["status"] == "accepted"
    # No-show before the appointment time is refused.
    with pytest.raises(HTTPException) as exc:
        run(server.report_viewing_no_show(
            vid, server.ViewingNoShowIn(), Response(), user=BUYER))
    assert exc.value.status_code == 409
    # Move the appointment into the past, then both parties may
    # report once each; the report feeds the closed loop.
    run(db.viewing_appointments.update_one(
        {"id": vid},
        {"$set": {"proposed_at":
                  (NOW - timedelta(hours=1)).isoformat()}}))
    reported = run(server.report_viewing_no_show(
        vid, server.ViewingNoShowIn(note="انتظرت ساعة"),
        Response(), user=BUYER))
    assert reported["status"] == "no_show_reported"
    assert reported["report"]["status"] == "received"
    report_row = run(db.reports.find_one(
        {"viewing_id": vid}, {"_id": 0}))
    assert report_row["reported_user_id"] == "seller1"
    assert report_row["review_status"] == "received"
    with pytest.raises(HTTPException):
        run(server.report_viewing_no_show(
            vid, server.ViewingNoShowIn(), Response(), user=BUYER))
    other = run(server.report_viewing_no_show(
        vid, server.ViewingNoShowIn(), Response(), user=SELLER))
    assert other["status"] == "no_show_reported"
    # Notifications went to the seller on propose.
    assert any(n["user_id"] == "seller1"
               and n.get("template") == "viewing_proposed"
               for n in db.sent_notifications)


def test_viewing_guards(db):
    seed_listing(db, "view_listing", uid="seller1")
    # Own listing.
    with pytest.raises(HTTPException) as exc:
        run(server.propose_viewing(server.ViewingProposeIn(
            listing_id="view_listing",
            proposed_at=(NOW + timedelta(days=1)).isoformat(),
            place_name="مكان عام"), Response(), user=SELLER))
    assert exc.value.status_code == 422
    # Too soon / contact details in place name.
    for body in (
            {"proposed_at": (NOW + timedelta(minutes=5)).isoformat(),
             "place_name": "مكان عام"},
            {"proposed_at": (NOW + timedelta(days=1)).isoformat(),
             "place_name": "اتصل 0551234567"}):
        with pytest.raises(HTTPException) as exc:
            run(server.propose_viewing(server.ViewingProposeIn(
                listing_id="view_listing", **body),
                Response(), user=BUYER))
        assert exc.value.status_code == 422
    # Country isolation: EG account cannot propose on an SA listing.
    with pytest.raises(HTTPException) as exc:
        run(server.propose_viewing(server.ViewingProposeIn(
            listing_id="view_listing",
            proposed_at=(NOW + timedelta(days=1)).isoformat(),
            place_name="مكان عام"), Response(), user=EG_BUYER))
    assert exc.value.status_code == 404
    # Block refuses outright.
    run(db.blocks.insert_one({"blocker_id": "seller1",
                              "blocked_id": "buyer1"}))
    with pytest.raises(HTTPException) as exc:
        run(server.propose_viewing(server.ViewingProposeIn(
            listing_id="view_listing",
            proposed_at=(NOW + timedelta(days=1)).isoformat(),
            place_name="مكان عام"), Response(), user=BUYER))
    assert exc.value.status_code == 403


def test_viewing_cancel_and_mine_isolation(db):
    view = _propose(db)
    mine = run(server.my_viewings(Response(), limit=50, user=BUYER))
    assert [i["id"] for i in mine["items"]] == [view["id"]]
    eg_mine = run(server.my_viewings(Response(), limit=50,
                                     user=EG_BUYER))
    assert eg_mine["items"] == []
    cancelled = run(server.cancel_viewing(
        view["id"], Response(), user=SELLER))
    assert cancelled["status"] == "cancelled"
    # A third party cannot read it.
    with pytest.raises(HTTPException) as exc:
        run(server.get_viewing(view["id"], Response(),
                               user={"id": "stranger",
                                     "country_code": "SA"}))
    assert exc.value.status_code == 404


def test_viewing_reminder_sweep(db):
    view = _propose(
        db, proposed_at=(NOW + timedelta(hours=1)).isoformat())
    run(server.respond_viewing(
        view["id"], server.ViewingRespondIn(action="accept"),
        Response(), user=SELLER))
    counts = run(server._process_viewing_reminders(NOW))
    assert counts["reminded"] == 1
    reminders = [n for n in db.sent_notifications
                 if n.get("template") == "viewing_reminder"]
    assert {n["user_id"] for n in reminders} == {"buyer1", "seller1"}
    # Second sweep does not resend.
    counts = run(server._process_viewing_reminders(NOW))
    assert counts["reminded"] == 0
    # Stale unanswered proposal expires.
    stale = _propose(
        db, buyer={"id": "buyer2", "country_code": "SA",
                   "role": "user",
                   "created_at": "2020-01-01T00:00:00+00:00"},
        proposed_at=(NOW + timedelta(hours=2)).isoformat())
    run(db.viewing_appointments.update_one(
        {"id": stale["id"]},
        {"$set": {"proposed_at":
                  (NOW - timedelta(hours=1)).isoformat()}}))
    counts = run(server._process_viewing_reminders(NOW))
    assert counts["expired"] == 1
    row = run(db.viewing_appointments.find_one(
        {"id": stale["id"]}, {"_id": 0, "status": 1}))
    assert row["status"] == "expired"


def test_safety_tips_payload(db):
    payload = run(server.viewing_safety_tips(Response(), user=BUYER))
    assert payload["safety_url"] == "/safety"
    codes = [t["code"] for t in payload["tips"]]
    assert "meet_public_place" in codes
    assert "no_advance_transfer" in codes


# --- slice B: draft-publish identifier clear + price-guide hub ------
def test_draft_publish_explicit_null_clears_identifier(db):
    """Web/mobile edit forms clear a declared VIN by sending explicit
    null in the draft-publish body (identifiers never autosave);
    absent leaves it untouched."""
    doc = run(server.create_listing(
        server.ListingIn(**car_payload(vin="1HGCM82633A004352")),
        user=SELLER))
    assert doc["identifiers"]["vin"]["masked"].startswith("1HG")
    payload = {k: doc.get(k) for k in (
        "title", "description", "price", "category", "subcategory",
        "city", "custom_fields", "images", "defects_declaration")}
    draft = run(server.create_listing_draft(
        server.ListingDraftIn(kind="edit", listing_id=doc["id"],
                              payload=payload),
        user=SELLER))
    # Absent vin: untouched.
    run(server.publish_listing_draft(
        draft["id"],
        server.ListingDraftPublishIn(idempotency_key="clear-test-1"),
        user=SELLER))
    stored = run(db.listings.find_one({"id": doc["id"]}, {"_id": 0}))
    assert stored["identifiers"]["vin"]["masked"].startswith("1HG")
    # Explicit null: cleared everywhere, incl. masked cf.vin.
    draft2 = run(server.create_listing_draft(
        server.ListingDraftIn(kind="edit", listing_id=doc["id"],
                              payload=payload),
        user=SELLER))
    run(server.publish_listing_draft(
        draft2["id"],
        server.ListingDraftPublishIn(idempotency_key="clear-test-2",
                                     vin=None),
        user=SELLER))
    stored = run(db.listings.find_one({"id": doc["id"]}, {"_id": 0}))
    assert "vin" not in (stored.get("identifiers") or {})
    assert "vin" not in (stored.get("custom_fields") or {})


def test_price_guides_hub_gate_and_isolation(db, monkeypatch):
    """Hub links come from the gate-clearing sitemap rows only,
    filtered to the requested market; below-gate reports (absent
    from rows) never appear, and the gate facts travel along."""
    rows = [
        {"path": "/market/cars/toyota/camry?country_code=SA",
         "n": 42, "country": "SA", "city_id": None, "kind": "model",
         "category": "cars", "make": "Toyota", "model": "Camry",
         "lastmod": "2026-12-11"},
        {"path": "/market/cars/toyota/camry?country_code=EG",
         "n": 30, "country": "EG", "city_id": None, "kind": "model",
         "category": "cars", "make": "Toyota", "model": "Camry",
         "lastmod": "2026-12-11"},
        {"path": "/market/city/sa-ruh/cars", "n": 25, "country": "SA",
         "city_id": "sa-ruh", "kind": "city-category",
         "category": "cars", "make": None, "model": None,
         "lastmod": "2026-12-11"},
    ]

    async def fake_rows():
        return rows

    async def fake_index(_db, _cc):
        return {"sa-ruh": {"id": "sa-ruh", "level": "adm2",
                           "name_ar": "الرياض"}}

    monkeypatch.setattr(server, "_market_report_sitemap_rows",
                        fake_rows)
    monkeypatch.setattr(server, "_load_location_index", fake_index)
    import json as _json
    resp = run(server.seo_price_guides_data(country_code="SA"))
    body = _json.loads(resp.body)
    assert body["country_code"] == "SA"
    assert body["gate"] == {"min_priced": 20, "min_sellers": 5,
                            "window_days": 90}
    assert len(body["car_price_guides"]) == 1
    assert body["car_price_guides"][0]["priced_listings"] == 42
    assert "كامري" in body["car_price_guides"][0]["title_ar"] or \
        "Camry" in body["car_price_guides"][0]["title_ar"]
    assert len(body["area_guides"]) == 1
    assert "الرياض" in body["area_guides"][0]["title_ar"]
    # No EG leak into the SA hub.
    assert all(g["country_code"] == "SA"
               for g in body["car_price_guides"] + body["area_guides"])
    with pytest.raises(HTTPException) as exc:
        run(server.seo_price_guides_data(country_code="XX"))
    assert exc.value.status_code == 400


def test_guides_index_links_gate_clearing_price_reports():
    import seo_surfaces as seo
    links = [("تقرير أسعار سيارات Toyota Camry في السعودية",
              "https://www.alhraj.online/market/cars/toyota/camry"
              "?country_code=SA", 42)]
    html = seo.guides_index_html("https://www.alhraj.online", links)
    assert "أدلة أسعار حية" in html and "42" in html
    md = seo.guides_index_markdown("https://www.alhraj.online", links)
    assert "أدلة أسعار حية" in md and "42" in md
    # No links -> no section, no invented numbers.
    assert "أدلة أسعار حية" not in seo.guides_index_html(
        "https://www.alhraj.online")


# --- slice D: independent re-review regressions --------------------

def test_disclosure_missing_subcategory_fails_closed(db):
    # Pure matrix: only known exempt subcategories skip the question.
    assert tc.disclosure_required("cars", None)
    assert tc.disclosure_required("cars", "unknown_sub")
    assert tc.disclosure_required("phones", None)
    assert not tc.disclosure_required("cars", "tires_batteries")
    assert not tc.disclosure_required("phones", "phone_numbers")
    # Direct API create omitting subcategory cannot bypass.
    payload = car_payload()
    del payload["defects_declaration"]
    payload["subcategory"] = None
    with pytest.raises(HTTPException) as exc:
        run(server.create_listing(server.ListingIn(**payload),
                                  user=SELLER))
    assert exc.value.status_code == 422


def test_disclosure_post_type_flip_must_answer(db):
    seed_listing(db, "want1", uid="seller1", post_type="request")
    with pytest.raises(HTTPException) as exc:
        run(server.update_listing(
            "want1", server.ListingUpdateIn(post_type="offer"),
            user=SELLER))
    assert exc.value.status_code == 422
    updated = run(server.update_listing(
        "want1",
        server.ListingUpdateIn(
            post_type="offer",
            defects_declaration={"status": "none_declared",
                                 "items": []}),
        user=SELLER))
    assert updated["disclosure_incomplete"] is False


def test_owner_and_admin_responses_never_carry_hashes(db):
    doc = run(server.create_listing(
        server.ListingIn(**car_payload(vin="1HGCM82633A004352")),
        user=SELLER))
    for key in ("media_hashes", "media_hash_bands",
                "duplicate_photo_of", "search_blob"):
        assert key not in doc
    assert "hash" not in str(doc["identifiers"])
    updated = run(server.update_listing(
        doc["id"],
        server.ListingUpdateIn(title="عنوان محدث آخر للسيارة"),
        user=SELLER))
    assert "media_hashes" not in updated
    assert "hash" not in str(updated["identifiers"])
    # Admin view: risk visible, fingerprints/hashes not; legacy
    # full cf.vin masked.
    seed_listing(
        db, "legacy_vin", risk_level="medium",
        custom_fields={"vin": "1HGCM82633A004352"},
        identifiers={"vin": tc.identifier_record(
            "vin", "1HGCM82633A004352")},
        media_hashes=[{"url_hash": "x"}], media_hash_bands=["0:ab"])
    result = run(server.admin_listings(flag_kind="risk"))
    row = next(i for i in result["items"]
               if i["id"] == "legacy_vin")
    assert "media_hashes" not in row and "media_hash_bands" not in row
    assert "hash" not in str(row["identifiers"])
    assert "CM82633A00" not in str(row)


def test_vin_never_in_seo_schema_specs_or_blob(db):
    import seo_surfaces as seo
    import taxonomy as tx
    from search_engine import build_search_blob
    listing = {
        "id": "v1", "category": "cars", "subcategory": "cars_used",
        "country_code": "SA", "title": "كامري", "price": 50000,
        "currency_code": "SAR",
        "custom_fields": {"vin": "1HGCM82633A004352",
                          "make": "تويوتا", "model": "كامري"},
    }
    schema = seo.vehicle_schema(listing, "https://x/listing/v1",
                                "كامري", "وصف")
    assert "vehicleIdentificationNumber" not in schema
    assert "1HGCM82633A004352" not in str(schema)
    rows = tx.listing_spec_rows(listing)
    assert all(r["key"] != "vin" for r in rows)
    assert "1HGCM82633A004352" not in str(rows)
    assert "1hgcm82633a004352" not in build_search_blob(listing)


def test_draft_never_persists_full_identifier(db):
    import listing_drafts as drafts
    cleaned = drafts.sanitize_payload({
        "title": "كامري", "category": "cars",
        "custom_fields": {"vin": "1HGCM82633A004352",
                          "imei": "490154203237518",
                          "make": "تويوتا"}})
    assert "vin" not in cleaned["custom_fields"]
    assert "imei" not in cleaned["custom_fields"]
    assert cleaned["custom_fields"]["make"] == "تويوتا"


def test_duplicate_signals_first_come_and_dead_rows(db):
    photo = "https://res.cloudinary.com/demo/image/upload/orig.jpg"
    fp = [{"url_hash": tc.url_fingerprint(photo), "dhash": None,
           "ahash": None, "status": "url_only"}]
    # Original seller (earlier) edits after a copier appears: the
    # later copier must not penalise the original.
    seed_listing(db, "copier", uid="copier_seller",
                 media_hashes=fp,
                 created_at=(NOW + timedelta(days=1)).isoformat())
    seed_listing(db, "dead", uid="dead_seller", media_hashes=fp,
                 status="deleted",
                 created_at=(NOW - timedelta(days=2)).isoformat())
    seed_listing(db, "rejected", uid="rej_seller", media_hashes=fp,
                 moderation="rejected",
                 created_at=(NOW - timedelta(days=2)).isoformat())
    other, _same = run(server._duplicate_photo_signal(
        fp, country_code="SA", seller_id="seller1",
        subject_created_at=NOW))
    assert other == []
    # A brand-new listing still sees the live copier row.
    other, _same = run(server._duplicate_photo_signal(
        fp, country_code="SA", seller_id="new_seller"))
    assert other == ["copier"]
    # Identifier: same first-come law.
    rec = tc.identifier_record("imei", "490154203237518")
    seed_listing(db, "clone_late", uid="clone_seller",
                 category="phones", subcategory="smartphones",
                 identifiers={"imei": rec},
                 created_at=(NOW + timedelta(days=1)).isoformat())
    assert run(server._duplicate_identifier_signal(
        {"imei": rec}, country_code="SA", seller_id="seller1",
        subject_created_at=NOW)) is False
    assert run(server._duplicate_identifier_signal(
        {"imei": rec}, country_code="SA",
        seller_id="new_seller")) is True


def test_degenerate_and_bomb_images_have_no_fingerprint():
    solid = Image.new("L", (64, 64), 255)
    buf = io.BytesIO()
    solid.save(buf, format="PNG")
    assert tc.dhash_bytes(buf.getvalue()) is None
    assert tc.ahash_bytes(buf.getvalue()) is None
    # Declared dimensions beyond the pixel budget are refused
    # before decode (header-only PNG with huge IHDR is enough for
    # Pillow to report size; content need not decode).
    bomb = Image.new("L", (6000, 6000), 128)
    buf = io.BytesIO()
    bomb.save(buf, format="PNG")
    assert tc.dhash_bytes(buf.getvalue()) is None


def test_symbolic_price_never_a_comparable(db):
    import seo_surfaces as seo
    assert seo.priced_value_in_market(
        {"price": 1, "currency_code": "SAR",
         "custom_fields": {"price_mode": "negotiable"}}, "SA") is None
    assert not server._subject_price_comparable(
        {"price": 1, "currency_code": "SAR", "currency": "ر.س",
         "custom_fields": {}}, "SA")
    # 10 symbolic listings must not form a "market" for the risk
    # ratio / percentile: below the real sample gate -> no block.
    for i in range(10):
        seed_listing(db, f"sym{i}", uid=f"sym_seller{i}", price=1)
    result = run(server.listing_risk_preview(
        server.RiskPreviewIn(
            title="كامري", description="وصف تفصيلي كافٍ",
            price=40000, category="cars", subcategory="cars_used",
            city="الرياض",
            defects_declaration={"status": "none_declared",
                                 "items": []}),
        Response(), user=SELLER))
    assert result["price_percentile"] is None
    assert "price_far_below_market" not in [
        r["code"] for r in result["reasons"]]


def test_viewing_complete_does_not_block_no_show(db):
    view = _propose(db)
    run(server.respond_viewing(
        view["id"], server.ViewingRespondIn(action="accept"),
        Response(), user=SELLER))
    run(db.viewing_appointments.update_one(
        {"id": view["id"]},
        {"$set": {"proposed_at":
                  (NOW - timedelta(hours=1)).isoformat()}}))
    # The no-show party marks it completed first...
    done = run(server.complete_viewing(
        view["id"], Response(), user=SELLER))
    assert done["status"] == "completed"
    # ...the other party can still report the no-show.
    reported = run(server.report_viewing_no_show(
        view["id"], server.ViewingNoShowIn(), Response(), user=BUYER))
    assert reported["status"] == "no_show_reported"
    assert reported["report"]["status"] == "received"


def test_viewing_block_still_allows_cancel_and_silences_reminders(db):
    view = _propose(
        db, proposed_at=(NOW + timedelta(hours=1)).isoformat())
    run(server.respond_viewing(
        view["id"], server.ViewingRespondIn(action="accept"),
        Response(), user=SELLER))
    run(db.blocks.insert_one({"blocker_id": "buyer1",
                              "blocked_id": "seller1"}))
    # Hidden from detail...
    with pytest.raises(HTTPException) as exc:
        run(server.get_viewing(view["id"], Response(), user=BUYER))
    assert exc.value.status_code == 404
    # ...reminders silenced for the blocked pair...
    counts = run(server._process_viewing_reminders(NOW))
    assert counts["reminded"] == 0
    assert not [n for n in db.sent_notifications
                if n.get("template") == "viewing_reminder"]
    # ...but the blocker can still cancel the appointment.
    cancelled = run(server.cancel_viewing(
        view["id"], Response(), user=BUYER))
    assert cancelled["status"] == "cancelled"


def test_viewing_notification_carries_actor_for_mute_gate(db):
    _propose(db)
    note = next(n for n in db.sent_notifications
                if n.get("template") == "viewing_proposed")
    assert note["extra_data"]["sender_id"] == "buyer1"


def test_huge_stored_int_ratio_and_price_never_crash():
    # Huge JSON int (10**400) stored in price_ratio / price:
    # math.isfinite() and float() raise OverflowError on it, which
    # used to crash compute_risk / price_percentile_block (500)
    # instead of treating the signal as unobserved / no block.
    huge = 10 ** 400
    risk = tc.compute_risk({"price_ratio": huge})
    assert risk["score"] == 0 and risk["reasons"] == []
    assert tc.price_percentile_block(
        huge, [1000] * 10, "city") is None
    # Normal paths unchanged.
    assert tc.compute_risk({"price_ratio": 0.4})["score"] > 0
    block = tc.price_percentile_block(
        500, [1000, 1100, 1200, 1300, 1400,
              1500, 1600, 1700, 1800, 1900], "city")
    assert block["median"] == 1400.0 and block["warning"] is True
