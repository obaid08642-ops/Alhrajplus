"""Slice B coins economy: earning, invites, welcome, share,
levels/discounts, anti-farming (COINS-ECONOMY-AR.md sections
4, 5, 7). Publish 5/approved cap 30/day + milestones, 48h hold,
7d clawback, duplicate fingerprint; qualified invites 20/20 +
milestones cap 200/mo rollover; welcome 30 once; share 1 cap
10/day; levels 1-4 with 10/15% feature discounts; spend locked
until verified + approved listing.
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
           "coins_balance": balance, "email_verified": True,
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
# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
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


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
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


def test_publish_milestones_ladder_pure():
    cfg = eco.normalize_economy_config(None, 30)
    assert eco.milestones_due(cfg["publish_milestones"], 250) == [
        (5, 25), (10, 50), (25, 100), (50, 200), (100, 400),
        (250, 800)]
    assert eco.milestones_due(cfg["referral_milestones"], 50) == [
        (5, 50), (10, 120), (25, 300), (50, 700)]


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_duplicate_fingerprint_no_reearn(db):
    async def go():
        await _user(db)
        doc = await _listing(db, "l1")
        for _ in range(2):
            out = await server._coins_on_listing_approved(doc, NOW)
            assert out["reason"] == "feature_removed"
        assert await _balance(db) == 0
    run(go())


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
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


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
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


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_invite_qualification_triple_gate_20_20(db):
    async def go():
        await _user(db, "inviter", balance=7)
        await _user(db, "invitee", balance=3)
        await db.referral_events.insert_one({
            "id": "ref1", "invitee_id": "invitee",
            "inviter_code": "REF-INVITER", "status": "pending",
            "created_at": (NOW - timedelta(days=30)).isoformat()})
        out = await server._coins_referral_check_invitee(
            "invitee", NOW)
        assert out["qualified"] is False
        assert await _balance(db, "inviter") == 7
        assert await _balance(db, "invitee") == 3
        row = await db.referral_events.find_one({"id": "ref1"})
        assert row["status"] == "pending"  # frozen audit row
    run(go())


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_invite_milestone_and_monthly_cap_rollover(db):
    async def go():
        await _user(db, "inviter", balance=0)
        out = await server._coins_referral_award_inviter(
            "inviter", 500, "ref1", {}, NOW)
        assert out["awarded"] == 0
        assert await _balance(db, "inviter") == 0
        assert await db.coins_pending_awards.count_documents({}) == 0
    run(go())


# ----------------------------------------------------- welcome / share
# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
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


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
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


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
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


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_level_maintained_and_discount_in_feature_pricing(db):
    async def go():
        user = await _user(db, balance=100)
        await _listing(db, "l1")
        with pytest.raises(HTTPException) as exc:
            await server.boost_quote("l1", user=user)
        assert exc.value.status_code == 410
        with pytest.raises(HTTPException) as exc:
            await server.boost_listing("l1", user, {})
        assert exc.value.status_code == 410
        assert await _balance(db) == 100
    run(go())


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_new_account_cannot_spend_until_verified_and_approved(db):
    async def go():
        user = await _user(db, balance=100)
        # Nobody can spend, verified or not: surface removed.
        with pytest.raises(HTTPException) as exc:
            await server.coins_spend(
                server.CoinsSpendIn(amount=5, purpose="boost",
                                    idempotency_key="spend-0001"),
                user)
        assert exc.value.status_code == 410
        assert await _balance(db) == 100
    run(go())


def test_config_defaults_slice_b(db):
    cfg = run(server._economy_config())
    assert cfg["welcome_coins"] == 30
    assert cfg["referral_coins"] == 20
    assert cfg["referral_invitee_coins"] == 20
    assert cfg["share_open_coins"] == 1
    assert cfg["share_daily_cap"] == 10
    assert cfg["publish_coins"] == 5
    assert cfg["publish_daily_cap"] == 30
    assert cfg["publish_hold_hours"] == 48
    assert cfg["referral_monthly_cap"] == 200
    assert cfg["level_discounts"] == {"3": 10, "4": 15}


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
