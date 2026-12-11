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


def test_concurrent_award_same_key_mints_once(db):
    async def go():
        await _user(db)
        await db.coins_ledger.create_index(
            [("user_id", 1), ("idempotency_key", 1)], unique=True)
        outs = await asyncio.gather(*[
            server._coins_award("seller", 30, "welcome_bonus",
                                "welcome_coins", None,
                                "welcome_coins_v1")
            for _ in range(4)])
        assert sum(o["awarded"] for o in outs) == 30
        assert await _balance(db) == 30
        rows = await db.coins_ledger.find({}).to_list(length=10)
        assert len(rows) == 1
    run(go())


def test_concurrent_spend_same_key_charges_once(db):
    async def go():
        user = await _user(db, balance=100)
        await _listing(db, "l1")
        await db.coins_ledger.create_index(
            [("user_id", 1), ("idempotency_key", 1)], unique=True)
        body = server.CoinsSpendIn(amount=40, purpose="listing_boost",
                                   idempotency_key="spend-1")
        outs = await asyncio.gather(*[
            server.coins_spend(body, user) for _ in range(3)])
        assert await _balance(db) == 60
        assert sum(1 for o in outs if o.get("duplicate")) == 2
    run(go())


def test_stuck_releasing_rollover_reclaimed(db):
    async def go():
        await _user(db)
        await db.coins_pending_awards.insert_one({
            "id": "p1", "user_id": "seller", "kind": "monthly_rollover",
            "amount": 20, "status": "releasing",
            "claimed_at": (NOW - timedelta(hours=2)).isoformat(),
            "release_at": (NOW - timedelta(days=1)).isoformat(),
            "award_key": "roll-1", "tx_type": "referral_reward",
            "purpose": "qualified_referral", "ref_id": None,
            "metadata": {}})
        out = await server._process_coins_earn_sweep(NOW)
        assert out["rollover_released"] == 20
        assert await _balance(db) == 20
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


def test_expiry_full_lot_despite_low_balance(db):
    async def go():
        await _user(db, balance=30)
        await db.coins_ledger.insert_one({
            "id": "lot1", "user_id": "seller", "type": "earn",
            "amount": 100, "purpose": "publish_reward",
            "created_at": (NOW - timedelta(days=200)).isoformat(),
            "metadata": {"expires_at":
                         (NOW - timedelta(days=1)).isoformat()}})
        out = await server._process_coins_expiry(NOW)
        assert out["expired_coins"] == 100
        assert await _balance(db) == -70
        out = await server._process_coins_expiry(NOW)
        assert out["expired_coins"] == 0
        assert await _balance(db) == -70
    run(go())


def test_sold_featured_does_not_block_concurrent(db):
    async def go():
        user = await _user(db, balance=1000)
        await _listing(db, "sold1", status="sold", is_boosted=True,
                       boost_until=(NOW + timedelta(hours=5)).isoformat())
        await _listing(db, "live1")
        assert await server._user_featured_count("seller", NOW) == 0
        out = await server.boost_listing(
            "live1", user, {"product_id": "feature_1h",
                            "expected_cost": 15})
        assert out["charged_coins"] == 15
    run(go())


def test_unboost_refeature_same_hour_ledgers_each_charge(db):
    async def go():
        user = await _user(db, balance=1000)
        await _listing(db, "l1")
        await db.coins_ledger.create_index(
            [("user_id", 1), ("idempotency_key", 1)], unique=True)
        out = await server.boost_listing(
            "l1", user, {"product_id": "feature_1h",
                         "expected_cost": 15})
        assert out["charged_coins"] == 15
        await server.unboost_listing("l1", user)
        out = await server.boost_listing(
            "l1", user, {"product_id": "feature_1h",
                         "expected_cost": 15})
        assert out["charged_coins"] == 15
        assert await _balance(db) == 970
        rows = await db.coins_ledger.find(
            {"purpose": "listing_boost"}).to_list(length=10)
        assert len(rows) == 2
        assert sum(r["amount"] for r in rows) == -30
    run(go())


def test_monthly_earned_net_of_clawback_in_wallet(db):
    async def go():
        await _user(db)
        doc = await _listing(db, "l1")
        await server._coins_on_listing_approved(doc, NOW)
        await server._process_coins_earn_sweep(NOW + timedelta(hours=49))
        me = await server.coins_me({"id": "seller"})
        # 5 publish + 30 welcome (coins_me opportunistic award).
        assert me["monthly_earned"] == 35
        await server._coins_clawback_listing(
            "l1", "deleted", NOW + timedelta(days=3))
        me = await server.coins_me({"id": "seller"})
        assert me["monthly_earned"] == 30
        assert me["monthly_earn_remaining"] == 570
        assert me["welcome_claimed"] is True
    run(go())


def test_share_monthly_cap_releases_daily_slot(db, monkeypatch):
    async def go():
        await _user(db, "sharer")
        await _listing(db, "l1", uid="sharer")
        # Exhaust the monthly earn cap first.
        await server._coins_award("sharer", 600, "earn",
                                  "publish_reward", None, "cap-fill")
        await db.listing_shares.insert_one({
            "id": "sh1", "listing_id": "l1", "country_code": "SA",
            "sharer_id": "sharer", "status": "created"})
        await db.share_opens.create_index(
            [("idempotency_key", 1)], unique=True)
        await db.share_reward_caps.create_index(
            [("sharer_id", 1), ("day", 1)], unique=True)

        class Req:
            headers = {"user-agent": "test"}
            client = type("C", (), {"host": "203.0.113.9"})()
        monkeypatch.setattr(server, "_get_user_from_cookie",
                            lambda req: asyncio.sleep(0, result=None))
        monkeypatch.setattr(server, "_client_ip",
                            lambda req: "203.0.113.9")
        out = await server.qualify_listing_share_open(
            "sh1", server.ShareOpenIn(visitor_id="visitor-1",
                                      session_id="session-1"), Req())
        assert out["qualified"] is False
        assert out["reason"] == "monthly_cap"
        cap = await db.share_reward_caps.find_one(
            {"sharer_id": "sharer"})
        assert (cap or {}).get("count", 0) == 0
    run(go())
