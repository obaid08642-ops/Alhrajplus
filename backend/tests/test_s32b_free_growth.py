"""S32b (U-082/U-083): card decision stats, free entities,
giveaway section, expanded meeting points + category checklists.

Quality score (seller_ops.quality_score) and seller dashboard
(/seller/dashboard) pre-exist and are NOT re-implemented here;
this file locks only the missing surfaces.
"""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException, Response
from mongomock_motor import AsyncMongoMockClient

import free_growth as fg
import novel2
import server

NOW = datetime.now(timezone.utc)
OWNER = {"id": "owner1", "country_code": "SA", "role": "user",
         "name": "المالك"}
MEMBER = {"id": "member1", "country_code": "SA", "role": "user",
          "name": "العضو"}
EG_USER = {"id": "eg1", "country_code": "EG", "role": "user"}


def run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["s32b"]
    monkeypatch.setattr(server, "db", mock)
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    server._RESPONSE_MEDIAN_CACHE.clear()
    return mock


def seed_user(db, user):
    run(db.users.insert_one({**user, "banned": False}))


def seed_listing(db, **extra):
    row = {"id": "l1", "user_id": "owner1", "country_code": "SA",
           "title": "كنبة ثلاثية بحالة جيدة", "category": "furniture",
           "status": "active", "moderation": "approved",
           "price": 0, "views": 42, "favorites": 7,
           "custom_fields": {"price_mode": "free"},
           "giveaway": {"kind": "reuse", "condition": "good",
                        "pickup_only": True,
                        "no_resale_pledge": True,
                        "state": "available"},
           "created_at": (NOW - timedelta(days=5)).isoformat(),
           "images": []}
    row.update(extra)
    run(db.listings.insert_one(row))
    return row


# ------------------------------------------------------------ card stats
def test_card_stats_honest_absence_and_sample_gate():
    stats = fg.card_decision_stats(
        {"views": 10, "created_at": (NOW - timedelta(days=3)).isoformat()},
        response=(30, 2), now=NOW)
    assert stats["views"] == 10 and stats["favorites"] is None
    assert stats["age_days"] == 3
    assert stats["response"] is None  # below 3 samples: nothing shown
    stats = fg.card_decision_stats({}, response=(30, 5), now=NOW)
    assert stats["views"] is None and stats["age_days"] is None
    assert stats["response"] == {"median_minutes": 30.0,
                                 "bucket": "within_hour", "samples": 5}
    assert fg.card_decision_stats(
        {"views": "x", "favorites": -1})["views"] is None
    assert fg.card_decision_stats({"views": 0})["views"] == 0


def test_giveaway_label_only_intentional_zero():
    assert fg.giveaway_public_block(
        {"price": None, "custom_fields": {}}) is None
    assert fg.giveaway_public_block(
        {"price": 1, "custom_fields": {}}) is None  # legacy symbolic
    block = fg.giveaway_public_block(
        {"price": 0, "custom_fields": {"price_mode": "free"}})
    assert block["intentional_zero_price"] is True


def test_validate_giveaway_rules():
    with pytest.raises(ValueError):
        fg.validate_giveaway({"kind": "reuse", "condition": "good"},
                             category="furniture")  # no pledge
    with pytest.raises(ValueError):
        fg.validate_giveaway(
            {"kind": "reuse", "condition": "good",
             "no_resale_pledge": True}, category="cars")
    with pytest.raises(ValueError):
        fg.validate_giveaway(
            {"kind": "reuse", "condition": "good",
             "no_resale_pledge": True}, category="furniture",
            description="مجاني لكن ادفع مقابل مبلغ بسيط")
    ok = fg.validate_giveaway(
        {"kind": "donation", "condition": "used",
         "no_resale_pledge": True}, category="books")
    assert ok["state"] == "available" and ok["pickup_only"] is True


def test_relist_block_normalized_title():
    assert fg.relist_blocked("كنبة ثلاثية!", ["كنبه ثلاثيه"])
    assert not fg.relist_blocked("طاولة خشب", ["كنبة ثلاثية"])


def test_entity_validation_free_only_and_roles():
    with pytest.raises(ValueError):
        fg.validate_entity({"kind": "showroom", "name": "معرض النور",
                            "subscription": "pro"},
                           category_keys={"cars"})
    ok = fg.validate_entity({"kind": "agency", "name": "وكالة النور",
                             "categories": ["cars"]},
                            category_keys={"cars"})
    assert ok["kind"] == "agency"
    assert fg.entity_can("owner", "delete")
    assert fg.entity_can("manager", "invite")
    assert not fg.entity_can("member", "invite")
    assert not fg.entity_can(None, "attach")
    view = fg.entity_public_view({"id": "e1"})
    assert view["free"] is True and view["subscription"] is None


def test_meeting_points_no_protection_claim():
    payload = fg.meeting_points_payload("SA")
    assert payload["verified_places"] is False
    assert payload["protection_claim"] is False
    assert len(payload["points"]) >= 8
    assert "لا تضمن" in payload["disclaimer_ar"]


def test_checklist_every_category_specific():
    for cat in ("cars", "phones", "livestock", "kids", "sports",
                "business", "books", "garden", "beauty_health",
                "personal", "services", "jobs", "tickets_events",
                "food", "furniture", "electronics", "realestate"):
        tpl = novel2.inspection_template(cat)
        assert tpl["template"] == cat, cat
        assert len(tpl["items"]) >= 3


# ------------------------------------------------------------ endpoints
def test_entity_lifecycle_members_audit_country(db):
    seed_user(db, OWNER); seed_user(db, MEMBER); seed_user(db, EG_USER)
    entity = run(server.create_seller_entity(
        server.EntityIn(kind="showroom", name="معرض النور للسيارات",
                        categories=["cars"], city="الرياض"),
        Response(), OWNER))
    assert entity["free"] is True and entity["member_count"] == 1
    eid = entity["id"]
    # Cross-country page is invisible.
    with pytest.raises(HTTPException) as exc:
        run(server.seller_entity_page(eid, country_code="EG"))
    assert exc.value.status_code == 404
    # Invite + accept, audited.
    run(server.invite_entity_member(
        eid, server.EntityMemberIn(user_id="member1", role="manager"),
        Response(), OWNER))
    out = run(server.respond_entity_invite(
        eid, {"action": "accept"}, Response(), MEMBER))
    assert out["status"] == "active"
    page = run(server.seller_entity_page(eid, country_code="SA"))
    assert page["member_count"] == 2
    assert {m["role"] for m in page["members"]} == {"owner", "manager"}
    audit = run(server.seller_entity_audit(eid, Response(), user=MEMBER))
    actions = [a["action"] for a in audit["items"]]
    assert "entity_created" in actions and "member_active" in actions
    # Member attaches own listing; page lists it with card stats.
    seed_listing(db, id="l9", user_id="member1", price=900,
                 custom_fields={"price_mode": "fixed"}, giveaway=None)
    run(server.attach_entity_listing(eid, "l9", Response(), user=MEMBER))
    page = run(server.seller_entity_page(eid, country_code="SA"))
    assert page["listing_count"] == 1
    assert page["listings"][0]["card_stats"]["views"] == 42
    # Removal detaches listings.
    run(server.remove_entity_member(eid, "member1", Response(),
                                    user=OWNER))
    page = run(server.seller_entity_page(eid, country_code="SA"))
    assert page["member_count"] == 1 and page["listing_count"] == 0


def test_free_section_and_claim_flow(db):
    seed_user(db, OWNER); seed_user(db, MEMBER)
    seed_listing(db)
    seed_listing(db, id="l2", title="إعلان مدفوع", price=500,
                 custom_fields={"price_mode": "fixed"}, giveaway=None)
    seed_listing(db, id="l3", title="عطاء مصري", country_code="EG")
    section = run(server.free_section(country_code="SA"))
    assert section["total"] == 1
    assert section["facets"]["reuse"] == 1
    assert section["items"][0]["giveaway_block"]["kind"] == "reuse"
    assert section["items"][0]["card_stats"]["favorites"] == 7
    # Pledge is mandatory; own claim refused.
    with pytest.raises(HTTPException):
        run(server.claim_giveaway(
            "l1", server.GiveawayClaimIn(pledge_no_resale=False),
            Response(), MEMBER))
    claim = run(server.claim_giveaway(
        "l1", server.GiveawayClaimIn(pledge_no_resale=True),
        Response(), MEMBER))
    decided = run(server.decide_giveaway_claim(
        claim["id"], {"action": "accept"}, Response(), OWNER))
    assert decided["status"] == "accepted"
    listing = run(db.listings.find_one({"id": "l1"}))
    assert listing["giveaway"]["state"] == "claimed"
    assert listing["status"] == "paused"
    section = run(server.free_section(country_code="SA"))
    assert section["total"] == 0


def test_meeting_points_and_checklist_endpoints(db):
    seed_user(db, OWNER)
    seed_listing(db, category="livestock", giveaway=None, price=100,
                 custom_fields={"price_mode": "fixed"})
    payload = run(server.viewing_meeting_points(Response(), user=OWNER))
    assert payload["protection_claim"] is False and payload["tips"]
    out = run(server.listing_meetup_checklist("l1", Response(),
                                              user=OWNER))
    assert out["checklist"]["template"] == "livestock"
    assert out["meeting_points"]["verified_places"] is False
    with pytest.raises(HTTPException):
        run(server.listing_meetup_checklist("l1", Response(),
                                            user=EG_USER))
