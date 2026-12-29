"""Novel features: coin-stake meetup commitment, smart price-drop
schedule, wanted-ads (مطلوب شراء) matching.

Locks the abuse law: a burned stake goes to the community pool and
NEVER to the counterparty (no baiting/farming profit), refunds
return exactly the staker's own held coins once, cross-country
wanted matches never alert, and the price-drop floor never leaks
into the public label."""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException, Response
from mongomock_motor import AsyncMongoMockClient

import novel_features as novel
import server

NOW = datetime.now(timezone.utc)
SELLER = {"id": "seller1", "country_code": "SA", "role": "user",
          "email_verified": True,
          "created_at": "2020-01-01T00:00:00+00:00"}
BUYER = {"id": "buyer1", "country_code": "SA", "role": "user",
         "email_verified": True,
         "created_at": "2020-01-01T00:00:00+00:00"}
ADMIN = {"id": "admin1", "country_code": "SA", "role": "admin"}


def run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["novel_features"]
    monkeypatch.setattr(server, "db", mock)
    sent = []

    async def fake_notify(user_id, **kwargs):
        sent.append({"user_id": user_id, **kwargs})
        return True

    monkeypatch.setattr(server, "_send_user_notification", fake_notify)
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    mock.sent_notifications = sent
    for user in (SELLER, BUYER):
        run(mock.users.insert_one(
            {**user, "coins_balance": 100, "banned": False}))
    return mock


def seed_listing(db, lid="lst1", uid="seller1", **extra):
    row = {
        "id": lid, "user_id": uid, "country_code": "SA",
        "title": "آيفون 15 برو", "description": "حالة ممتازة",
        "price": 1000, "currency": "ر.س", "currency_code": "SAR",
        "category": "phones", "subcategory": "smartphones",
        "city": "الرياض", "images": [], "status": "active",
        "moderation": "approved",
        "created_at": NOW.isoformat(),
        "expires_at": (NOW + timedelta(days=30)).isoformat(),
        "custom_fields": {},
    }
    row.update(extra)
    run(db.listings.insert_one(row))
    return row


def balance(db, uid):
    row = run(db.users.find_one({"id": uid}, {"_id": 0}))
    return row["coins_balance"]


# ------------------------------------------------------------ pure logic
def test_stake_tiers_fixed():
    assert novel.validate_stake_tier(10) == 10
    for bad in (0, 7, 100, "x", True, None):
        with pytest.raises(ValueError):
            novel.validate_stake_tier(bad)


def _stake(buyer_status=None, seller_status=None, **extra):
    stake = {"tier": 10, "status": "open", **extra}
    if buyer_status:
        stake["buyer"] = {"amount": 10, "status": buyer_status,
                          "checkin_at": NOW.isoformat()
                          if buyer_status == "checked_in" else None}
    if seller_status:
        stake["seller"] = {"amount": 10, "status": seller_status,
                           "checkin_at": NOW.isoformat()
                           if seller_status == "checked_in" else None}
    return stake


def test_stake_settlement_matrix():
    at = NOW
    after = NOW + novel.CHECKIN_GRACE + timedelta(minutes=1)
    # Grace still running: no decision.
    assert novel.stake_settlement(
        _stake("held", "held"), at, NOW) is None
    # Both checked in: refund both.
    d = novel.stake_settlement(
        _stake("checked_in", "checked_in"), at, after)
    assert d["refund"] == ["buyer", "seller"]
    assert d["pending_burn"] == []
    # One present, one absent: present refunds, absent pending burn.
    d = novel.stake_settlement(_stake("checked_in", "held"), at, after)
    assert d["refund"] == ["buyer"] and d["pending_burn"] == ["seller"]
    # Both staked, neither showed: both pending burn.
    d = novel.stake_settlement(_stake("held", "held"), at, after)
    assert d["pending_burn"] == ["buyer", "seller"]
    # Sole staker absent, counterparty never staked/showed: refund
    # (no victim, no evidence).
    d = novel.stake_settlement(_stake("held", None), at, after)
    assert d["refund"] == ["buyer"] and d["pending_burn"] == []
    # Sole staker absent but counterparty checked in: burn.
    d = novel.stake_settlement(
        _stake("held", None,
               seller_checked_in_at=NOW.isoformat()), at, after)
    assert d["pending_burn"] == ["buyer"]


def test_price_drop_pure():
    terms = novel.validate_price_drop(10, 7, 500, 1000)
    assert terms == {"pct": 10, "interval_days": 7,
                     "floor_price": 500.0}
    for args in ((0, 7, 500, 1000), (31, 7, 500, 1000),
                 (10, 0, 500, 1000), (10, 7, 1000, 1000),
                 (10, 7, 0, 1000), (10, 7, 500, 0)):
        with pytest.raises(ValueError):
            novel.validate_price_drop(*args)
    assert novel.next_drop_price(1000, 10, 500) == 900
    assert novel.next_drop_price(520, 10, 500) == 500  # floor clamp
    assert novel.next_drop_price(500, 10, 500) is None  # complete
    label = novel.public_drop_label(
        {"status": "active", "pct": 10, "interval_days": 7,
         "floor_price": 500, "next_drop_at": "x", "drops": [{}]})
    assert label["pct"] == 10 and "floor_price" not in label
    assert novel.public_drop_label({"status": "paused"}) is None


def test_wanted_match_pure():
    wanted = {"user_id": "buyer1", "country_code": "SA",
              "category": "phones", "subcategory": "smartphones",
              "keywords": ["ايفون"], "budget_max": 2000,
              "condition": "any"}
    listing = {"user_id": "seller1", "country_code": "SA",
               "category": "phones", "subcategory": "smartphones",
               "title": "آيفون 15", "description": "", "price": 1500}
    match = novel.wanted_match(wanted, listing)
    assert match and match["keyword_hits"]
    # Cross-country never matches.
    assert novel.wanted_match(
        wanted, {**listing, "country_code": "EG"}) is None
    # Own listing never matches.
    assert novel.wanted_match(
        wanted, {**listing, "user_id": "buyer1"}) is None
    # Over budget / keyword miss / wrong subcategory.
    assert novel.wanted_match(
        wanted, {**listing, "price": 3000}) is None
    assert novel.wanted_match(
        wanted, {**listing, "title": "سامسونج"}) is None
    assert novel.wanted_match(
        wanted, {**listing, "subcategory": "tablets"}) is None
    assert novel.normalize_keywords([" آيفون ", "ايفون", ""]) == ["ايفون"]


def test_huge_or_nonfinite_numbers_never_crash_pure_helpers():
    huge = 10 ** 400  # valid JSON int, float() raises OverflowError
    for args in [(huge, 7, 500, 1000), (10, 7, huge, 1000),
                 (10, 7, 500, huge)]:
        with pytest.raises(ValueError):
            novel.validate_price_drop(*args)
    assert novel.next_drop_price(huge, 10, 500) is None
    assert novel.next_drop_price(1000, 10, huge) is None
    assert novel.next_drop_price(1000, huge, 500) is None
    wanted = {"country_code": "EG", "category": "cars"}
    listing = {"country_code": "EG", "category": "cars",
               "price": 1000, "title": "car"}
    assert novel.wanted_match(
        {**wanted, "budget_max": huge}, listing) is None
    assert novel.wanted_match(
        {**wanted, "budget_min": huge}, listing) is None
    assert novel.wanted_match(
        {**wanted, "budget_max": float("inf")}, listing) is None
    assert novel.wanted_match(
        wanted, {**listing, "price": huge}) is not None
    # normal paths unchanged
    assert novel.validate_price_drop(10, 7, 500, 1000) == {
        "pct": 10, "interval_days": 7, "floor_price": 500.0}
    assert novel.next_drop_price(1000, 10, 500) == 900.0
    assert novel.wanted_match(
        {**wanted, "budget_max": 2000}, listing) is not None


# ------------------------------------------------------------ stake flow
def _accepted_viewing(db, lid="lst1"):
    seed_listing(db, lid)
    view = run(server.propose_viewing(
        server.ViewingProposeIn(
            listing_id=lid,
            proposed_at=(NOW + timedelta(days=1)).isoformat(),
            place_name="مواقف مول الرياض بارك"),
        Response(), user=BUYER))
    run(server.respond_viewing(
        view["id"], server.ViewingRespondIn(action="accept"),
        Response(), user=SELLER))
    return view["id"]


# S06 (2026-12-29): no new stakes; legacy stakes refund-only,
# never burned/pooled. Placement assertions inverted to 410.
def _legacy_stake(db, vid, tier=10, buyer_status="held",
                  seller_status="held", stake_status="open",
                  dispute=None):
    """Seed a pre-S06 held stake: balances already deducted,
    hold ledger rows present (refund idempotency source)."""
    stake = {"tier": tier, "status": stake_status}
    for role, status, uid in (("buyer", buyer_status, "buyer1"),
                              ("seller", seller_status, "seller1")):
        if status:
            stake[role] = {
                "amount": tier, "status": status,
                "checkin_at": None, "mutual_confirmed": False,
                "code_hash": novel.checkin_code_hash(
                    vid, uid, f"code-{role}")}
            run(db.users.update_one(
                {"id": uid}, {"$inc": {"coins_balance": -tier}}))
            run(db.coins_ledger.insert_one({
                "id": f"hold-{vid}-{uid}", "user_id": uid,
                "amount": -tier, "purpose": "meetup_stake_hold",
                "idempotency_key":
                    f"meetup_stake_hold:{vid}:{uid}"}))
    if dispute:
        stake["dispute"] = dispute
    run(db.viewing_appointments.update_one(
        {"id": vid}, {"$set": {"stake": stake}}))
    return stake


def test_stake_both_checkin_refunds(db):
    vid = _accepted_viewing(db)
    # New stake placement is removed for everyone.
    with pytest.raises(HTTPException) as exc:
        run(server.stake_on_viewing(
            vid, server.ViewingStakeIn(tier=10), Response(),
            user=BUYER))
    assert exc.value.status_code == 410
    assert balance(db, "buyer1") == 100
    # Legacy held stakes: mutual check-in refunds both exactly once.
    _legacy_stake(db, vid, tier=10)
    assert balance(db, "buyer1") == 90
    assert balance(db, "seller1") == 90
    run(db.viewing_appointments.update_one(
        {"id": vid}, {"$set": {"proposed_at": NOW.isoformat()}}))
    with pytest.raises(HTTPException) as exc:
        run(server.check_in_viewing(
            vid, server.ViewingCheckInIn(code="000000"),
            Response(), user=BUYER))
    assert exc.value.status_code == 422
    done = run(server.check_in_viewing(
        vid, server.ViewingCheckInIn(code="code-seller"),
        Response(), user=BUYER))
    assert done["stake"]["status"] == "settled"
    assert "tiers" not in done["stake"]
    assert "burn_destination" not in done["stake"]
    assert balance(db, "buyer1") == 100
    assert balance(db, "seller1") == 100
    pool = run(db.coins_community_pool.find_one(
        {"country_code": "SA"}, {"_id": 0}))
    assert not pool or not pool.get("burned_total")


# S06 (2026-12-29): no new stakes; legacy stakes refund-only,
# never burned/pooled. Placement assertions inverted to 410.
def test_stake_no_show_refunds_never_burns(db):
    vid = _accepted_viewing(db)
    _legacy_stake(db, vid, tier=10)
    run(db.viewing_appointments.update_one(
        {"id": vid},
        {"$set": {"proposed_at":
                  (NOW - timedelta(minutes=30)).isoformat()}}))
    run(server.check_in_viewing(
        vid, server.ViewingCheckInIn(), Response(), user=BUYER))
    run(server._process_stake_settlements(NOW + timedelta(minutes=31)))
    row = run(db.viewing_appointments.find_one(
        {"id": vid}, {"_id": 0}))
    # S06: no-show stake refunds immediately; nothing is burned
    # or pooled and the counterparty gains nothing.
    assert row["stake"]["seller"]["status"] == "refunded"
    assert row["stake"]["status"] == "settled"
    assert balance(db, "buyer1") == 100
    assert balance(db, "seller1") == 100
    pool = run(db.coins_community_pool.find_one(
        {"country_code": "SA"}, {"_id": 0}))
    assert not pool or not pool.get("burned_total")
    # Seriousness record still lands.
    assert "buyer1" in row["no_show_reported_by"]
    # Sweep again: no double refund.
    run(server._process_stake_settlements(
        NOW + timedelta(days=2)))
    assert balance(db, "buyer1") == 100
    assert balance(db, "seller1") == 100


# S06 (2026-12-29): no new stakes; legacy stakes refund-only,
# never burned/pooled. Placement assertions inverted to 410.
def test_stake_dispute_admin_refund_and_cancel_refund(db):
    vid = _accepted_viewing(db)
    # Legacy disputed stake awaiting admin settlement.
    _legacy_stake(
        db, vid, tier=5, buyer_status="refunded",
        seller_status="disputed", stake_status="disputed",
        dispute={"by": "seller1", "role": "seller",
                 "reason": "حضرت لكن تأخرت", "status": "pending",
                 "at": NOW.isoformat()})
    # Buyer leg was already refunded pre-seed in this fixture:
    # restore its balance so only the seller hold is outstanding.
    run(db.users.update_one(
        {"id": "buyer1"}, {"$inc": {"coins_balance": 5}}))
    listing = run(server.admin_list_stake_disputes(
        limit=50, offset=0, user=ADMIN))
    assert listing["total"] == 1
    # Burn decisions are refused; the queue is refund-only.
    with pytest.raises(HTTPException) as exc:
        run(server.admin_decide_stake_dispute(
            vid, server.StakeDisputeDecisionIn(decision="burn"),
            user=ADMIN))
    assert exc.value.status_code == 422
    run(server.admin_decide_stake_dispute(
        vid, server.StakeDisputeDecisionIn(decision="refund"),
        user=ADMIN))
    assert balance(db, "seller1") == 100
    # Disputing a burn is itself removed (nothing can burn).
    with pytest.raises(HTTPException) as exc:
        run(server.dispute_stake_burn(
            vid, server.ViewingStakeDisputeIn(reason="حضرت"),
            Response(), user=SELLER))
    assert exc.value.status_code == 410
    # Cancel before the appointment refunds legacy held stakes.
    vid2 = _accepted_viewing(db, lid="lst2")
    _legacy_stake(db, vid2, tier=20, seller_status=None)
    assert balance(db, "buyer1") == 80
    cancelled = run(server.cancel_viewing(vid2, Response(), user=BUYER))
    assert cancelled["stake"]["status"] == "settled"
    assert balance(db, "buyer1") == 100


# S06 (2026-12-29): no new stakes; legacy stakes refund-only,
# never burned/pooled. Placement assertions inverted to 410.
def test_stake_placement_removed_for_everyone(db):
    vid = _accepted_viewing(db)
    for user in (BUYER, {**BUYER, "email_verified": False}):
        with pytest.raises(HTTPException) as exc:
            run(server.stake_on_viewing(
                vid, server.ViewingStakeIn(tier=5), Response(),
                user=user))
        assert exc.value.status_code == 410
    assert balance(db, "buyer1") == 100  # never charged
    row = run(db.viewing_appointments.find_one(
        {"id": vid}, {"_id": 0}))
    assert not (row.get("stake") or {}).get("buyer")


# ------------------------------------------------------------ price drop
def test_price_drop_schedule_flow(db):
    seed_listing(db)
    run(db.users.insert_one(
        {"id": "fan1", "country_code": "SA", "banned": False}))
    run(db.favorites.insert_one(
        {"user_id": "fan1", "listing_id": "lst1",
         "created_at": NOW.isoformat()}))
    schedule = run(server.set_price_drop_schedule(
        "lst1", server.PriceDropScheduleIn(
            pct=10, interval_days=7, floor_price=850),
        Response(), user=SELLER))
    assert schedule["status"] == "active"
    assert schedule["floor_price"] == 850
    # Public view: honest label, floor hidden.
    public = run(server.get_price_drop_schedule(
        "lst1", Response(), user=BUYER))
    assert public["schedule"]["pct"] == 10
    assert "floor_price" not in public["schedule"]
    listing = run(db.listings.find_one({"id": "lst1"}, {"_id": 0}))
    assert listing["auto_price_drop"]["pct"] == 10
    assert "floor_price" not in listing["auto_price_drop"]
    # Non-owner cannot set a schedule.
    with pytest.raises(HTTPException):
        run(server.set_price_drop_schedule(
            "lst1", server.PriceDropScheduleIn(
                pct=10, interval_days=7, floor_price=500),
            Response(), user=BUYER))
    # Due drop: 1000 -> 900, favouriter + seller notified.
    run(db.price_drop_schedules.update_one(
        {"listing_id": "lst1"},
        {"$set": {"next_drop_at": NOW.isoformat()}}))
    counts = run(server._process_price_drop_schedules(NOW))
    assert counts["dropped"] == 1
    listing = run(db.listings.find_one({"id": "lst1"}, {"_id": 0}))
    assert listing["price"] == 900
    templates = {(n["user_id"], n.get("template"))
                 for n in db.sent_notifications}
    assert ("fan1", "price_drop") in templates
    assert ("seller1", "price_drop_schedule") in templates
    # Second sweep at the same instant does not double-drop.
    counts = run(server._process_price_drop_schedules(NOW))
    assert counts["dropped"] == 0
    # Reserved listing pauses instead of dropping.
    run(db.listings.update_one(
        {"id": "lst1"},
        {"$set": {"reservation": {
            "id": "r1", "status": "reserved",
            "expires_at": (NOW + timedelta(hours=5)).isoformat()}}}))
    run(db.price_drop_schedules.update_one(
        {"listing_id": "lst1"},
        {"$set": {"next_drop_at": NOW.isoformat()}}))
    counts = run(server._process_price_drop_schedules(NOW))
    assert counts["paused"] == 1
    assert run(db.listings.find_one(
        {"id": "lst1"}, {"_id": 0}))["price"] == 900
    # Resume (reservation cleared) then drop to the floor completes.
    run(db.listings.update_one(
        {"id": "lst1"}, {"$unset": {"reservation": ""}}))
    resumed = run(server.resume_price_drop_schedule(
        "lst1", Response(), user=SELLER))
    assert resumed["status"] == "active"
    run(db.price_drop_schedules.update_one(
        {"listing_id": "lst1"},
        {"$set": {"next_drop_at": NOW.isoformat()}}))
    counts = run(server._process_price_drop_schedules(NOW))
    assert counts["dropped"] == 1 and counts["completed"] == 1
    listing = run(db.listings.find_one({"id": "lst1"}, {"_id": 0}))
    assert listing["price"] == 850
    assert "auto_price_drop" not in listing
    mine = run(server.my_price_drop_schedules(Response(), limit=50, user=SELLER))
    assert mine["items"] == []  # completed schedules leave the list


# ------------------------------------------------------------ wanted ads
def test_wanted_matching_flow(db):
    seed_listing(db)  # existing inventory for silent backfill
    wanted = run(server.create_buy_request(
        server.BuyRequestIn(
            title="مطلوب آيفون", category="phones",
            subcategory="smartphones", keywords=["ايفون"],
            budget_max=2000, country_code="SA"),
        user=BUYER))
    assert wanted["keywords"] == ["ايفون"]
    assert wanted["alerts_enabled"] is True
    matches = run(server.wanted_matches(
        wanted["id"], Response(), limit=50, user=BUYER))
    assert [m["listing_id"] for m in matches["items"]] == ["lst1"]
    # Backfill is silent.
    assert not [n for n in db.sent_notifications
                if n.get("template") == "wanted_match"]
    # Owner-only matches.
    with pytest.raises(HTTPException):
        run(server.wanted_matches(wanted["id"], Response(), limit=50, user=SELLER))
    # New listing in same market matches + alerts once.
    new_listing = seed_listing(db, "lst2", title="آيفون 16 جديد",
                               price=1800)
    counts = run(server._dispatch_wanted_matches(new_listing))
    assert counts["matched"] == 1
    counts = run(server._dispatch_wanted_matches(new_listing))
    assert counts["matched"] == 0  # dedupe
    alerts = [n for n in db.sent_notifications
              if n.get("template") == "wanted_match"]
    assert len(alerts) == 1 and alerts[0]["user_id"] == "buyer1"
    # Cross-country listing never matches.
    eg_listing = seed_listing(db, "lst3", country_code="EG",
                              title="آيفون 16", price=1000)
    assert run(server._dispatch_wanted_matches(
        eg_listing))["matched"] == 0
    # Alerts off: match stored, no notification.
    run(server.set_wanted_alerts(
        wanted["id"], server.WantedAlertsIn(alerts_enabled=False),
        Response(), user=BUYER))
    another = seed_listing(db, "lst4", title="آيفون 14", price=900)
    assert run(server._dispatch_wanted_matches(
        another))["matched"] == 1
    alerts = [n for n in db.sent_notifications
              if n.get("template") == "wanted_match"]
    assert len(alerts) == 1
    # Closed wanted post matches nothing.
    run(server.close_wanted(wanted["id"], Response(), user=BUYER))
    last = seed_listing(db, "lst5", title="آيفون 13", price=800)
    assert run(server._dispatch_wanted_matches(last))["matched"] == 0
