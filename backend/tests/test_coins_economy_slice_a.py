"""Slice A coins economy: feature ladder, guardrails, expiry, cap.

Owner model: free unlimited listings, renew/republish 24h free, no
purchase/payment anywhere; Coins earned only, spent on featuring
1h=15 / 2h=25 / 24h=100 with concurrent-by-level limit, section x
city inventory cap 20%, disclosed scarcity +50% above 15%, 180-day
expiry with 14-day warning, monthly earn cap 600 infrastructure.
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
import trust_lifecycle as tl  # noqa: E402

NOW = datetime.now(timezone.utc)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["slice_a"]
    monkeypatch.setattr(server, "db", mock)
    return mock


def run(coro):
    return asyncio.run(coro)


async def _user(db, uid="seller", balance=1000, **extra):
    # Slice B spend gate: verified + approved listing (the boosted
    # listing itself) required before spending.
    await db.users.insert_one({"id": uid, "country_code": "SA",
                               "coins_balance": balance,
                               "email_verified": True, **extra})
    return {"id": uid, "country_code": "SA", "role": "user"}


async def _listing(db, lid, uid="seller", **extra):
    doc = {"id": lid, "user_id": uid, "country_code": "SA",
           "status": "active", "moderation": "approved",
           "category": "cars", "city": "Riyadh", "is_boosted": False,
           "title": f"Listing {lid}",
           "description": f"Description {lid}", "price": 1000,
           "images": [f"https://cdn.example/{lid}.jpg"]}
    doc.update(extra)
    await db.listings.insert_one(doc)
    return doc


def _code(exc):
    detail = exc.value.detail
    return detail.get("code") if isinstance(detail, dict) else detail


# ------------------------------------------------------------ products
def test_feature_ladder_replaces_boost_products(db):
    cfg = run(server._economy_config())
    assert [(p["id"], p["cost"], p["duration_hours"])
            for p in cfg["boost_products"]] == [
        ("feature_1h", 15, 1), ("feature_2h", 25, 2),
        ("feature_24h", 100, 24)]
    assert eco.resolve_product(cfg, "boost_72h") is None
    assert eco.resolve_product(cfg, "boost_7d") is None
    # Legacy 24h id aliases to the same price/duration for old clients.
    assert eco.resolve_product(cfg, "boost_24h")["id"] == "feature_24h"


def test_stored_legacy_ladder_cannot_resurrect(db):
    async def go():
        await db.economy_config.insert_one({
            "id": "default", "referral_coins": 31,
            "boost_products": [
                {"id": "boost_24h", "cost": 100, "duration_hours": 24},
                {"id": "boost_72h", "cost": 250, "duration_hours": 72},
                {"id": "boost_7d", "cost": 500, "duration_hours": 168}]})
        cfg = await server._economy_config()
        assert [p["id"] for p in cfg["boost_products"]] == [
            "feature_1h", "feature_2h", "feature_24h"]
        assert cfg["referral_coins"] == 31  # other settings survive
    run(go())


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_admin_config_tunable_and_duration_locked(db, monkeypatch):
    async def no_log(*_a, **_k):
        return None
    monkeypatch.setattr(server, "_admin_log", no_log)
    body = server.EconomyConfigIn(
        boost_products=[{"id": "feature_1h", "cost": 20,
                         "duration_hours": 1, "strength": 1}],
        monthly_earn_cap=700)
    with pytest.raises(HTTPException) as exc:
        run(server.update_economy_config(
            body, {"id": "admin", "role": "admin"}))
    assert exc.value.status_code == 410
    # Nothing was written; stored config cannot re-enable rewards.
    assert run(db.economy_config.find_one({"id": "default"})) is None
    cfg = eco.normalize_economy_config(
        {"referral_enabled": True, "share_rewards_enabled": True}, 30)
    assert cfg["referral_enabled"] is False
    assert cfg["share_rewards_enabled"] is False


# ------------------------------------------------------------- feature
# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_feature_charges_new_prices_and_no_refeature(db):
    async def go():
        user = await _user(db, balance=1000)
        await _listing(db, "l1")
        for coro in (server.boost_listing("l1", user, {}),
                     server.boost_quote("l1", user=user),
                     server.unboost_listing("l1", user)):
            with pytest.raises(HTTPException) as exc:
                await coro
            assert exc.value.status_code == 410
        doc = await db.users.find_one({"id": "seller"})
        assert doc["coins_balance"] == 1000  # frozen, never charged
        listing = await db.listings.find_one({"id": "l1"})
        assert not listing.get("is_boosted")
        assert await db.coins_ledger.count_documents({}) == 0
    run(go())


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_concurrent_limit_by_level(db):
    async def go():
        user = await _user(db, balance=1000)
        # Legacy boosted markers (any level/elapsed or not) are
        # cleared by the sweep and never rank/badge again.
        for i in range(3):
            await _listing(db, f"old{i}", is_boosted=True,
                           boost_until=(NOW + timedelta(hours=5)
                                        ).isoformat(),
                           showcase_until=(NOW + timedelta(days=2)
                                           ).isoformat())
        cleared = await server._process_boost_expiry(NOW.isoformat())
        assert cleared == 3
        rows = await db.listings.find({}).to_list(length=10)
        assert all(not r.get("is_boosted") for r in rows)
        assert all("boost_until" not in r for r in rows)
        assert all("showcase_until" not in r for r in rows)
        with pytest.raises(HTTPException) as exc:
            await server.boost_listing("old0", user, {})
        assert exc.value.status_code == 410
    run(go())


async def _pool(db, total, featured, uid_prefix="other"):
    """Section x city pool: `total` public listings, `featured` of
    them currently featured (owned by other sellers)."""
    for i in range(total):
        extra = {}
        if i < featured:
            extra = {"is_boosted": True,
                     "boost_until": (NOW + timedelta(hours=5)).isoformat()}
        await _listing(db, f"pool-{i}", uid=f"{uid_prefix}-{i}", **extra)


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_inventory_cap_blocks_at_20pct(db):
    async def go():
        user = await _user(db, balance=1000)
        await _listing(db, "l1")
        with pytest.raises(HTTPException) as exc:
            await server.boost_listing("l1", user, {})
        assert exc.value.status_code == 410
        assert (await db.users.find_one(
            {"id": "seller"}))["coins_balance"] == 1000
    run(go())


# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_scarcity_price_disclosed_before_charge(db):
    async def go():
        user = await _user(db, balance=1000)
        await _listing(db, "l1")
        # No quote, no charge: pricing surface is gone entirely.
        with pytest.raises(HTTPException) as exc:
            await server.boost_quote("l1", user=user)
        assert exc.value.status_code == 410
        with pytest.raises(HTTPException) as exc:
            await server.boost_listing(
                "l1", user, {"expected_cost": 1})
        assert exc.value.status_code == 410
        assert (await db.users.find_one(
            {"id": "seller"}))["coins_balance"] == 1000
    run(go())


def test_quote_pure_math():
    cfg = eco.normalize_economy_config(None, 0)
    assert eco.inventory_allowed(3, cfg) == 1      # tiny pool: 1 slot
    assert eco.inventory_allowed(10, cfg) == 2     # 20%
    assert eco.inventory_allowed(100, cfg) == 20
    q = eco.feature_quote(15, 100, 15, cfg)        # exactly 15%: no markup
    assert q["scarcity_applied"] is False and q["final_cost"] == 15
    q = eco.feature_quote(15, 100, 16, cfg)        # +50% ceil
    assert q["scarcity_applied"] is True and q["final_cost"] == 23
    assert eco.concurrent_limit(cfg, 1) == 1
    assert eco.concurrent_limit(cfg, 4) == 3
    assert eco.concurrent_limit(cfg, None) == 1


# ---------------------------------------------------- expiry + warning
# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_earned_lots_expire_180d_fifo_and_warn(db, monkeypatch):
    async def go():
        await _user(db, balance=50)
        await db.coins_ledger.insert_one({
            "id": "lot1", "user_id": "seller", "amount": 50,
            "purpose": "publish_reward",
            "created_at": (NOW - timedelta(days=200)).isoformat(),
            "metadata": {"expires_at":
                         (NOW - timedelta(days=1)).isoformat()}})
        out = await server._process_coins_expiry(NOW)
        assert out == {"warned": 0, "expired_coins": 0}
        # Frozen: no expiry debit, ledger row kept for audit.
        assert (await db.users.find_one(
            {"id": "seller"}))["coins_balance"] == 50
        assert await db.coins_ledger.count_documents({}) == 1
    run(go())


def test_grandfathered_lots_never_expire(db):
    async def go():
        await _user(db, balance=50)
        await db.coins_ledger.insert_one({
            "id": "old-1", "user_id": "seller", "type": "earn",
            "amount": 50, "purpose": "referral", "metadata": {},
            "created_at": (NOW - timedelta(days=400)).isoformat()})
        out = await server._process_coins_expiry(NOW)
        assert out == {"warned": 0, "expired_coins": 0}
        doc = await db.users.find_one({"id": "seller"})
        assert doc["coins_balance"] == 50
    run(go())


# ------------------------------------------------------ monthly cap
# S06 (2026-12-29): economy removed — assertions inverted to
# 410/frozen-balance contract; legacy data is never deleted.
def test_monthly_earn_cap_600_infrastructure(db):
    async def go():
        await _user(db, balance=10)
        out = await server._coins_award(
            "seller", 600, "earn", "publish_reward", None, "k1")
        assert out["awarded"] == 0
        assert out["feature_removed"] is True
        for amount, purpose in ((5, "publish_reward"),
                                (-5, "boost"), (-5, "coins_expired")):
            with pytest.raises(HTTPException) as exc:
                await server._coin_mutation(
                    "seller", amount, "earn", purpose, None,
                    f"k-{purpose}")
            assert exc.value.status_code == 410
        assert (await db.users.find_one(
            {"id": "seller"}))["coins_balance"] == 10
        assert await db.coins_ledger.count_documents({}) == 0
    run(go())


# ------------------------------------------------- renew / no purchase
def test_renew_always_free_even_with_legacy_config():
    cfg = tl.lifecycle_config({"renew_coins": 99999})
    assert cfg["renew_coins"] == 0


def test_no_purchase_surfaces(db):
    paths = {getattr(r, "path", "") for r in server.app.routes}
    for banned in ("/api/coins/purchase", "/api/coins/buy",
                   "/api/coins/topup", "/api/payments/checkout",
                   "/api/promotions/purchase"):
        assert banned not in paths
    # Cash wallet stays retired 410 (test_wallet_retired covers all).
    with pytest.raises(HTTPException) as exc:
        run(server.wallet_topup(
            server.WalletTopupIn(amount=100,
                                 idempotency_key="topup-123"),
            {"id": "admin", "role": "admin"}))
    assert exc.value.status_code == 410
    # S06: economy config surface itself is 410 now.
    with pytest.raises(HTTPException) as exc:
        run(server.economy_config())
    assert exc.value.status_code == 410


def test_nonfinite_economy_numbers_do_not_crash():
    # JSON 1e999 parses to float('inf'); int(inf) raises OverflowError,
    # which the int() guards must treat like any other invalid number
    # (admin economy save / stored config), never a 500.
    inf = float("inf")
    assert eco.normalize_products(
        [{"id": "feature_1h", "cost": inf, "duration_hours": 1}]) is None
    cfg = eco.normalize_economy_config(
        {"welcome_coins": inf, "economy_version": inf}, 30)
    assert cfg["welcome_coins"] == 30
    assert eco.concurrent_limit(cfg, inf) == 1
    assert eco.level_discount_pct(cfg, inf) == 0
    assert eco.milestones_due({"5": inf}, 10) == []
    assert eco.is_earn_entry({"amount": inf, "purpose": "publish_reward"}) is False
    assert eco.remaining_lots([{"amount": inf, "id": "x"}]) == []


def test_quote_and_inventory_nonfinite_or_huge_do_not_crash():
    # The quote/inventory path was the one economy surface the
    # non-finite guards above missed: int(inf)/int(nan) and float
    # math on huge stored counts raised OverflowError/ValueError
    # instead of reading malformed pool/cost data as 0.
    cfg = eco.normalize_economy_config(None, 0)
    inf, nan = float("inf"), float("nan")
    for bad in (inf, -inf, nan, "garbage", [10], {"n": 10}, True, None):
        assert eco.inventory_allowed(bad, cfg) == 0
        q = eco.feature_quote(bad, bad, bad, cfg)
        assert q["base_cost"] == q["final_cost"] == 0
        assert q["pool_total"] == q["pool_featured"] == 0
        assert q["featured_share_pct"] == 0.0
        assert q["cap_reached"] is False
    # Huge ints stay exact (integer math, no float overflow):
    # 10% featured share, no scarcity markup, 20% inventory cap.
    q = eco.feature_quote(15, 10 ** 400, 10 ** 399, cfg)
    assert q["featured_share_pct"] == 10.0
    assert q["scarcity_applied"] is False and q["final_cost"] == 15
    assert q["inventory_allowed"] == 2 * 10 ** 399
    assert eco.inventory_allowed(10 ** 400, cfg) == 2 * 10 ** 399
    # Huge base cost with scarcity + discount: exact integer ceil.
    q = eco.feature_quote(10 ** 400, 100, 50, cfg, discount_pct=10)
    assert q["discounted_cost"] == 9 * 10 ** 399
    assert q["final_cost"] == 135 * 10 ** 398
    # Malformed featured >> total cannot overflow the share either.
    q = eco.feature_quote(15, 1, 10 ** 400, cfg)
    assert q["featured_share_pct"] == 10000.0
    assert q["cap_reached"] is True
    # Ordinary values unchanged, incl. numeric strings and floats.
    assert eco.inventory_allowed("100", cfg) == 20
    assert eco.inventory_allowed(10.9, cfg) == 2
    q = eco.feature_quote(15, 100, 16, cfg)
    assert q["final_cost"] == 23 and q["featured_share_pct"] == 16.0


def test_bool_and_fractional_economy_config_do_not_mint_products():
    # bool is an int subclass: cost/duration/strength True read as a
    # real 1-coin/1h product, and 1.9 truncated to the same cheap
    # product. Malformed admin/stored shapes are unusable (None),
    # never a minted ladder; healthy products are unchanged.
    for bad in (True, 1.9):
        assert eco.normalize_products(
            [{"id": "x", "cost": bad, "duration_hours": 1}]) is None
        assert eco.normalize_products(
            [{"id": "x", "cost": 15, "duration_hours": bad}]) is None
        assert eco.normalize_products(
            [{"id": "x", "cost": 15, "duration_hours": 1,
              "strength": bad}]) is None
    assert eco.normalize_products(
        [{"id": "feature_1h", "cost": 15, "duration_hours": 1,
          "strength": 1}]) == [{"id": "feature_1h", "cost": 15,
                                "duration_hours": 1, "strength": 1}]
    # Same bool/fractional law for milestone coins, and malformed
    # stored config containers fail closed instead of crashing.
    assert eco.milestones_due({True: True}, True) == []
    assert eco.milestones_due({"5": 25.9}, 10) == []
    assert eco.milestones_due([("5", 25)], 10) == []
    assert eco.milestones_due({"5": 25}, 10) == [(5, 25)]
    assert eco.resolve_product({"boost_products": "abc"}, "x") is None
    assert eco.concurrent_limit(
        {"level_concurrent_limits": [1, 2]}, 5) == 1
    assert eco.level_discount_pct({"level_discounts": [1]}, 5) == 0
    assert eco.compute_level(verified=True, approved_listings=0,
                             qualified_invites=[25]) == 1
    assert eco.listing_fingerprint(["x"]) == eco.listing_fingerprint({})
    assert eco.listing_fingerprint(
        {"title": "a", "images": "abc"}) == eco.listing_fingerprint(
            {"title": "a", "images": []})
