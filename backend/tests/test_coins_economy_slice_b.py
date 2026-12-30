"""Slice B coins economy: referral earning, levels, anti-farming.
Owner 2026-12-30 / Workers contract: qualified invites pay the
inviter 20 only (invitee 0, no milestones), cap 200/mo rollover,
the ONLY earn path; publish / welcome / share earning is retired
(asserted zero/410 below); levels 1-4 are a display signal (no
feature discounts); spend locked until verified + approved listing.
"""
import asyncio
import os
import sys
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")

from mongomock_motor import AsyncMongoMockClient  # noqa: E402

import coins_economy as eco  # noqa: E402
import server  # noqa: E402

NOW = datetime.now(timezone.utc)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["slice_b"]
    monkeypatch.setattr(server, "db", mock)
    return mock


def run(coro):
    return asyncio.run(coro)


async def _user(db, uid="seller", balance=0, **extra):
    doc = {"id": uid, "name": uid, "country_code": "SA",
           "coins_balance": balance, "coins_era_balance": balance,
           "email_verified": True,
           "created_at": (NOW - timedelta(days=30)).isoformat(),
           "referral_code": f"REF-{uid}".upper()}
    doc.update(extra)
    await db.users.insert_one(doc)
    return {"id": uid, "country_code": "SA", "role": "user"}


async def _listing(db, lid, uid="seller", **extra):
    doc = {"id": lid, "user_id": uid, "country_code": "SA",
           "status": "active", "moderation": "approved",
           "category": "cars", "subcategory": "sedan",
           "city": "Riyadh", "title": f"Car {lid}",
           "description": f"Unique description {lid}",
           "price": 50000, "images": [f"https://cdn.example/{lid}.jpg"],
           "is_boosted": False,
           "created_at": NOW.isoformat()}
    doc.update(extra)
    await db.listings.insert_one(doc)
    return doc


async def _balance(db, uid="seller"):
    return (await db.users.find_one({"id": uid}))["coins_balance"]


# ------------------------------------------------------------ publish
def test_publish_pending_48h_then_releases(db):
    async def go():
        await _user(db)
        doc = await _listing(db, "l1")
        out = await server._coins_on_listing_approved(doc, NOW)
        assert out == {"earned": 0, "reason": "feature_removed"}
        sweep = await server._process_coins_earn_sweep(
            NOW + timedelta(days=30))
        assert sweep == {"publish_released": 0, "publish_clawed": 0,
                         "rollover_released": 0,
                         "referrals_qualified": 0}
        assert await _balance(db) == 0
        assert await db.coins_publish_events.count_documents({}) == 0
        assert await db.coins_listing_fingerprints.count_documents(
            {}) == 0
    run(go())


def test_publish_daily_cap_30_and_milestone_once(db):
    async def go():
        await _user(db)
        for i in range(10):
            doc = await _listing(db, f"l{i}")
            out = await server._coins_on_listing_approved(doc, NOW)
            assert out["earned"] == 0
        assert await _balance(db) == 0
        assert await db.coins_ledger.count_documents({}) == 0
    run(go())


def test_no_milestones_in_contract():
    cfg = eco.normalize_economy_config(
        {"publish_milestones": {"5": 25},
         "referral_milestones": {"5": 50}}, 30)
    assert cfg["publish_milestones"] == {}
    assert cfg["referral_milestones"] == {}
    assert eco.milestones_due(cfg["referral_milestones"], 50) == []


def test_duplicate_fingerprint_no_reearn(db):
    async def go():
        await _user(db)
        doc = await _listing(db, "l1")
        for _ in range(2):
            out = await server._coins_on_listing_approved(doc, NOW)
            assert out["reason"] == "feature_removed"
        assert await _balance(db) == 0
    run(go())


def test_clawback_pending_and_released_within_7d(db):
    async def go():
        await _user(db, balance=5)
        await db.coins_publish_events.insert_one({
            "id": "ev1", "listing_id": "l1", "user_id": "seller",
            "status": "released", "amount": 5, "awarded_total": 5,
            "clawback_until": (NOW + timedelta(days=7)).isoformat()})
        out = await server._coins_clawback_listing("l1", "deleted", NOW)
        assert out == {"clawed": 0, "reason": "feature_removed"}
        # Frozen balance and frozen event row: nothing debited/deleted.
        assert await _balance(db) == 5
        event = await db.coins_publish_events.find_one({"id": "ev1"})
        assert event["status"] == "released"
    run(go())


def test_pending_not_released_while_moderation_pending(db):
    async def go():
        await _user(db)
        await db.coins_publish_events.insert_one({
            "id": "ev1", "listing_id": "l1", "user_id": "seller",
            "status": "pending", "amount": 5,
            "release_at": (NOW - timedelta(days=1)).isoformat()})
        sweep = await server._process_coins_earn_sweep(NOW)
        assert sweep["publish_released"] == 0
        event = await db.coins_publish_events.find_one({"id": "ev1"})
        assert event["status"] == "pending"  # frozen, not released
        assert await _balance(db) == 0
    run(go())


# ------------------------------------------------------------- invites
async def _invite(db, invitee="invitee", inviter="inviter",
                  age_days=10, verified=True, approved=True):
    await _user(db, inviter)
    await _user(db, invitee, email_verified=verified,
                created_at=(NOW - timedelta(days=age_days)).isoformat())
    await db.referral_events.insert_one({
        "id": f"ref-{invitee}", "inviter_code": f"REF-{inviter}".upper(),
        "invitee_id": invitee, "status": "pending",
        "country_code": "SA",
        "created_at": (NOW - timedelta(days=age_days)).isoformat()})
    if approved:
        doc = await _listing(db, f"ad-{invitee}", uid=invitee)
        await server._coins_on_listing_approved(doc, NOW)


def test_invite_qualification_triple_gate_inviter_only(db):
    async def go():
        # Email alone (old rule) no longer pays.
        await _invite(db, approved=False)
        out = await server._coins_referral_check_invitee("invitee", NOW)
        assert out["qualified"] is False
        assert await _balance(db, "inviter") == 0
        # Approved listing but account too young: still pending.
        await db.users.update_one(
            {"id": "invitee"},
            {"$set": {"created_at": NOW.isoformat()}})
        doc = await _listing(db, "ad-1", uid="invitee")
        await server._coins_on_listing_approved(doc, NOW)
        out = await server._coins_referral_check_invitee("invitee", NOW)
        assert out["qualified"] is False and out["age_ok"] is False
        # All three conditions: 20 inviter, 0 invitee, once.
        await db.users.update_one(
            {"id": "invitee"},
            {"$set": {"created_at":
                      (NOW - timedelta(days=8)).isoformat()}})
        out = await server._coins_referral_check_invitee("invitee", NOW)
        assert out["qualified"] is True
        assert out["inviter_awarded"] == 20
        assert out["invitee_awarded"] == 0
        assert await _balance(db, "inviter") == 20
        assert await _balance(db, "invitee") == 0
        out = await server._coins_referral_check_invitee("invitee", NOW)
        assert out["qualified"] is False
        assert await _balance(db, "inviter") == 20
    run(go())


def test_invite_monthly_cap_rollover_no_milestone(db):
    async def go():
        await _user(db, "inviter")
        # Pre-claim most of this month's referral cap.
        month, _s, _e = eco.month_window(NOW)
        await db.coins_cap_counters.insert_one({
            "id": "seed", "kind": "referral_month",
            "scope": "inviter", "period": month, "used": 190})
        for i in range(5):
            invitee = f"inv{i}"
            await _user(
                db, invitee,
                created_at=(NOW - timedelta(days=9)).isoformat())
            await db.referral_events.insert_one({
                "id": f"ref-{i}", "inviter_code": "REF-INVITER",
                "invitee_id": invitee, "status": "pending",
                "country_code": "SA",
                "created_at": (NOW - timedelta(days=9)).isoformat()})
            doc = await _listing(db, f"ad-{i}", uid=invitee)
            await server._coins_on_listing_approved(doc, NOW)
        # 5 qualified: 5x20 = 100 intended, no milestone; cap room
        # was 10, so 10 now and 90 rolls to next month.
        assert await _balance(db, "inviter") == 10
        pending = await db.coins_pending_awards.find(
            {"user_id": "inviter", "kind": "referral_rollover",
             "status": "pending"}).to_list(length=20)
        assert sum(p["amount"] for p in pending) == 90
        event = await db.referral_events.find_one({"id": "ref-4"})
        assert event["milestone_amount"] == 0
        assert event["invitee_reward_coins"] == 0
        # Next month sweep releases the rollover (cap resets).
        nxt = server._next_month_start(NOW) + timedelta(days=1)
        sweep = await server._process_coins_earn_sweep(nxt)
        assert sweep["rollover_released"] == 90
        assert await _balance(db, "inviter") == 100
    run(go())


# ----------------------------------------------------- welcome / share
def test_welcome_30_once_on_verification(db):
    async def go():
        await _user(db, "newbie", phone_verified=True)
        out = await server._coins_welcome_award("newbie", NOW)
        assert out["awarded"] == 0
        await server._coins_on_verified("newbie", NOW)
        assert await _balance(db, "newbie") == 0
        with pytest.raises(HTTPException) as exc:
            await server.coins_claim_welcome_bonus(
                {"id": "newbie", "country_code": "SA"})
        assert exc.value.status_code == 410
    run(go())


def test_share_open_1_cap_10_day(db, monkeypatch):
    async def no_user(_request):
        return None
    monkeypatch.setattr(server, "_get_user_from_cookie", no_user)

    async def go():
        await _user(db, "sharer")
        await db.listing_shares.insert_one({
            "id": "share-1", "listing_id": "l1",
            "sharer_id": "sharer", "country_code": "SA"})
        for i in range(3):
            out = await server.qualify_listing_share_open(
                "share-1",
                server.ShareOpenIn(visitor_id=f"visitor-{i:04d}",
                                   session_id=f"session-{i:04d}",
                                   platform="web"),
                object())
            # Sharing stays free/tracked, never rewarded.
            assert out["qualified"] is False
            assert out["reason"] == "feature_removed"
            assert out["reward"] == 0
        assert await _balance(db, "sharer") == 0
        assert await db.coins_ledger.count_documents({}) == 0
    run(go())


def test_share_network_group_cap(db, monkeypatch):
    async def no_user(_request):
        return None
    monkeypatch.setattr(server, "_get_user_from_cookie", no_user)

    async def go():
        await _user(db, "sharer")
        await db.listing_shares.insert_one({
            "id": "share-1", "listing_id": "l1",
            "sharer_id": "sharer", "country_code": "SA"})
        out = await server.qualify_listing_share_open(
            "share-1",
            server.ShareOpenIn(visitor_id="visitor-0001",
                               session_id="session-0001",
                               platform="web"),
            object())
        assert out["reward"] == 0
        assert await _balance(db, "sharer") == 0
        # No reward-cap state is written any more.
        assert await db.share_reward_caps.count_documents({}) == 0
    run(go())


# ------------------------------------------------------ levels/spend
def test_levels_computation_pure():
    base = dict(verified=True, approved_listings=0,
                qualified_invites=0)
    assert eco.compute_level(**base) == 1
    assert eco.compute_level(**{**base, "approved_listings": 10}) == 2
    assert eco.compute_level(**{**base, "qualified_invites": 5}) == 2
    assert eco.compute_level(**{
        **base, "approved_listings": 50, "rating_avg": 4.5,
        "rating_count": 3}) == 3
    # 50 listings without proven rating / with open reports: not L3.
    assert eco.compute_level(**{
        **base, "approved_listings": 50}) == 2
    assert eco.compute_level(**{
        **base, "approved_listings": 50, "rating_avg": 4.5,
        "rating_count": 3, "open_reports": 1}) == 2
    assert eco.compute_level(**{**base, "qualified_invites": 25}) == 4


def test_level_maintained_no_discount_exact_price(db):
    async def go():
        user = await _user(db, balance=1000)
        for i in range(50):
            await _listing(db, f"l{i}")
        for i in range(3):
            # S09: level ratings are deal-confirmed (blind) only.
            await db.ratings.insert_one({
                "id": f"r{i}", "author_id": f"a{i}",
                "seller_id": "seller", "stars": 5,
                "source": "blind_deal", "country_code": "SA"})
        state = await server._coins_recompute_level("seller")
        assert state["level"] == 3
        doc = await db.users.find_one({"id": "seller"})
        assert doc["coins_level"] == 3
        quote = await server.boost_quote(
            "l0", product_id="feature_24h", user=user)
        q = quote["quote"]
        # Workers contract: no level discount, exact package price.
        assert q["level"] == 3 and q["discount_pct"] == 0
        assert q["base_cost"] == 30 and q["final_cost"] == 30
        assert q["concurrent_limit"] == 3
        out = await server.boost_listing(
            "l0", user=user,
            body={"product_id": "feature_24h",
                  "idempotency_key": "disc-1", "expected_cost": 30})
        assert out["charged_coins"] == 30
        # L4 ambassador: 25 qualified invites, still exact price.
        for i in range(25):
            await db.referral_events.insert_one({
                "id": f"ref-{i}", "inviter_code": "REF-SELLER",
                "invitee_id": f"inv{i}", "status": "rewarded"})
        state = await server._coins_recompute_level("seller")
        assert state["level"] == 4
        quote = await server.boost_quote(
            "l1", product_id="feature_1h", user=user)
        q = quote["quote"]
        assert q["discount_pct"] == 0 and q["final_cost"] == 15
    run(go())


def test_coins_spend_only_own_listing_upgrade(db):
    async def go():
        user = await _user(db, balance=100)
        await _listing(db, "l1")
        # Arbitrary debit (no listing/product) is refused 422.
        with pytest.raises(HTTPException) as exc:
            await server.coins_spend(
                {"amount": 5, "purpose": "boost",
                 "idempotency_key": "spend-0001"}, user)
        assert exc.value.status_code == 422
        assert await _balance(db) == 100
        # Own-listing upgrade via spend works at the exact price.
        out = await server.coins_spend(
            {"listing_id": "l1", "product_id": "feature_1h",
             "idempotency_key": "spend-0002"}, user)
        assert out["charged_coins"] == 15
        assert await _balance(db) == 85
    run(go())


def test_config_defaults_slice_b(db):
    cfg = run(server._economy_config())
    assert cfg["welcome_coins"] == 30
    assert cfg["referral_coins"] == 20
    assert cfg["referral_invitee_coins"] == 0
    assert cfg["share_open_coins"] == 1
    assert cfg["share_daily_cap"] == 10
    assert cfg["publish_coins"] == 5
    assert cfg["publish_daily_cap"] == 30
    assert cfg["publish_hold_hours"] == 48
    assert cfg["referral_monthly_cap"] == 200
    assert cfg["level_discounts"] == {}
    assert cfg["coins_expiry_days"] == 180


def test_poisoned_ledger_rows_do_not_crash_lot_replay():
    # One non-dict row / non-dict metadata / bool amount among healthy
    # rows must not crash the replay or invent a 1-coin lot.
    entries = [
        {"id": "a", "amount": 10, "created_at": "2026-01-01",
         "metadata": {"expires_at": "2027-06-01T00:00:00+00:00"}},
        "poison",
        {"id": "b", "amount": 5, "created_at": "2026-01-02",
         "metadata": "poison"},
        {"id": "c", "amount": True, "created_at": "2026-01-03"},
        {"id": "d", "amount": -3, "created_at": "2026-01-04"},
    ]
    lots = eco.remaining_lots(entries)
    assert [(lot["lot_id"], lot["remaining"]) for lot in lots] == [
        ("a", 7), ("b", 5)]
    assert eco.remaining_lots("poison") == []
    assert eco.is_earn_entry("poison") is False
    assert eco.is_earn_entry({"amount": True}) is False
    assert eco.is_earn_entry({"amount": 5, "purpose": "publish"}) is True
    summary = eco.expiring_summary(entries, "poison")
    assert summary["warning_days"] == 14
    assert summary["expiring_soon_amount"] == 0
