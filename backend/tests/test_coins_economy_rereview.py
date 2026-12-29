"""Independent re-review regressions (coins economy).

Defects found assuming the slices were wrong: same-idempotency-key
race double-minting/charging through a silent ledger return, stuck
"releasing" rollovers, cap CAS retry exhaustion, partial expiry
deducts resurrecting coins, sold listings blocking the concurrent
limit, cap-slot leaks on no-mint paths, both-racers-lose feature
claims, and gross monthly-earned after clawback.
"""
import asyncio
import os
import sys
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from pymongo.errors import DuplicateKeyError

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")

from mongomock_motor import AsyncMongoMockClient  # noqa: E402

import server  # noqa: E402

NOW = datetime.now(timezone.utc)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["rereview"]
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
           "is_boosted": False, "created_at": NOW.isoformat()}
    doc.update(extra)
    await db.listings.insert_one(doc)
    return doc


async def _balance(db, uid="seller"):
    return (await db.users.find_one({"id": uid}))["coins_balance"]


def test_coins_log_same_key_raises_not_silent(db):
    async def go():
        await _user(db, balance=100)
        await server._coins_log("seller", "spend", -10, "x", None, "k1")
        with pytest.raises(DuplicateKeyError):
            await server._coins_log("seller", "spend", -10, "x", None, "k1")
    run(go())


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_concurrent_award_same_key_mints_once(db):
    async def go():
        await _user(db, balance=0)
        outs = [await server._coins_award(
            "seller", 50, "earn", "publish_reward", None, "same-key")
            for _ in range(3)]
        assert [o["awarded"] for o in outs] == [0, 0, 0]
        assert await _balance(db) == 0
        assert await db.coins_ledger.count_documents({}) == 0
    run(go())


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_concurrent_spend_same_key_charges_once(db):
    async def go():
        user = await _user(db, balance=100)
        for _ in range(2):
            with pytest.raises(HTTPException) as exc:
                await server.coins_spend(
                    server.CoinsSpendIn(
                        amount=10, purpose="boost",
                        idempotency_key="spend-same-1"), user)
            assert exc.value.status_code == 410
        assert await _balance(db) == 100
    run(go())


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_stuck_releasing_rollover_reclaimed(db):
    async def go():
        await _user(db, balance=0)
        await db.coins_pending_awards.insert_one({
            "id": "pend1", "user_id": "seller", "status": "releasing",
            "amount": 30, "kind": "welcome_rollover",
            "release_at": (NOW - timedelta(days=1)).isoformat(),
            "claimed_at": (NOW - timedelta(days=1)).isoformat()})
        sweep = await server._process_coins_earn_sweep(NOW)
        assert sweep["rollover_released"] == 0
        row = await db.coins_pending_awards.find_one({"id": "pend1"})
        assert row["status"] == "releasing"  # frozen, never released
        assert await _balance(db) == 0
    run(go())


def test_cap_claims_concurrent_exact(db):
    async def go():
        await db.coins_cap_counters.create_index(
            [("kind", 1), ("scope", 1), ("period", 1)], unique=True)
        claims = await asyncio.gather(*[
            server._claim_cap("publish_day", "seller", "2026-12-11",
                              5, 30) for _ in range(12)])
        assert sum(claims) == 30
    run(go())


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_expiry_full_lot_despite_low_balance(db):
    async def go():
        await _user(db, balance=5)
        await db.coins_ledger.insert_one({
            "id": "lot1", "user_id": "seller", "amount": 100,
            "purpose": "publish_reward",
            "created_at": (NOW - timedelta(days=200)).isoformat(),
            "metadata": {"expires_at":
                         (NOW - timedelta(days=1)).isoformat()}})
        out = await server._process_coins_expiry(NOW)
        assert out == {"warned": 0, "expired_coins": 0}
        assert await _balance(db) == 5  # frozen, never negative
    run(go())


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_sold_featured_does_not_block_concurrent(db):
    async def go():
        user = await _user(db, balance=100)
        await _listing(db, "sold1", status="sold", is_boosted=True,
                       boost_until=(NOW + timedelta(hours=5)
                                    ).isoformat())
        await _listing(db, "l2")
        # Legacy marker cleared; new boost refused for everyone.
        assert await server._process_boost_expiry(
            NOW.isoformat()) == 1
        with pytest.raises(HTTPException) as exc:
            await server.boost_listing("l2", user, {})
        assert exc.value.status_code == 410
    run(go())


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_unboost_refeature_same_hour_ledgers_each_charge(db):
    async def go():
        user = await _user(db, balance=100)
        await _listing(db, "l1", is_boosted=True,
                       boost_until=(NOW + timedelta(hours=1)
                                    ).isoformat())
        for coro in (server.unboost_listing("l1", user),
                     server.boost_listing("l1", user, {})):
            with pytest.raises(HTTPException) as exc:
                await coro
            assert exc.value.status_code == 410
        assert await _balance(db) == 100
        assert await db.coins_ledger.count_documents({}) == 0
    run(go())


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_monthly_earned_net_of_clawback_in_wallet(db):
    async def go():
        user = await _user(db, balance=42)
        with pytest.raises(HTTPException) as exc:
            await server.coins_me(user)
        assert exc.value.status_code == 410
        with pytest.raises(HTTPException) as exc:
            await server.coins_ledger(user=user)
        assert exc.value.status_code == 410
        assert await _balance(db) == 42  # frozen audit balance
    run(go())


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_share_monthly_cap_releases_daily_slot(db, monkeypatch):
    async def go():
        await _user(db, "sharer")
        await db.listing_shares.insert_one({
            "id": "sh1", "listing_id": "l1", "country_code": "SA",
            "sharer_id": "sharer", "status": "created"})
        monkeypatch.setattr(server, "_get_user_from_cookie",
                            lambda req: asyncio.sleep(0, result=None))
        out = await server.qualify_listing_share_open(
            "sh1", server.ShareOpenIn(visitor_id="visitor-1",
                                      session_id="session-1"),
            object())
        assert out["qualified"] is False
        assert out["reason"] == "feature_removed"
        assert await _balance(db, "sharer") == 0
        assert await db.share_reward_caps.count_documents({}) == 0
    run(go())
