"""Slice A coins economy: Workers-contract packages.

Owner model (2026-12-30): free unlimited listings, renew/republish
24h free, no purchase/payment/wallet anywhere; coins earned ONLY
by qualified referral invites (inviter 20, invitee 0, no
milestones), spent only on the owner's own listings at the exact
Workers prices boost_24h 10/24h, feature_1h 15/1h, feature_24h
30/24h — no discount, scarcity markup or inventory cap — with a
flat concurrent limit of 3. Referral-era lots expire after 180d;
pre-epoch legacy balances are frozen (coins_era_balance).
"""
from conftest import all_routes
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
                               "coins_era_balance": balance,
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
    assert [(p["id"], p["kind"], p["cost"], p["duration_hours"],
             p["strength"]) for p in cfg["boost_products"]] == [
        ("boost_24h", "boost", 10, 24, 1),
        ("feature_1h", "feature", 15, 1, 1),
        ("feature_24h", "feature", 30, 24, 2)]
    assert eco.resolve_product(cfg, "boost_72h") is None
    assert eco.resolve_product(cfg, "boost_7d") is None
    assert eco.resolve_product(cfg, "feature_2h") is None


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
            "boost_24h", "feature_1h", "feature_24h"]
        assert [p["cost"] for p in cfg["boost_products"]] == [10, 15, 30]
        # Referral amount is owner-fixed: stored 31 cannot reprice it.
        assert cfg["referral_coins"] == 20
    run(go())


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
    # Nothing was written. Referral earn is owner-fixed on at the
    # fixed amount; share earning can never be re-enabled.
    assert run(db.economy_config.find_one({"id": "default"})) is None
    cfg = eco.normalize_economy_config(
        {"referral_enabled": False, "share_rewards_enabled": True,
         "referral_coins": 999}, 30)
    assert cfg["referral_enabled"] is True
    assert cfg["referral_coins"] == 20
    assert cfg["share_rewards_enabled"] is False


# ------------------------------------------------------------- feature
def test_feature_charges_new_prices_and_no_refeature(db):
    async def go():
        user = await _user(db)
        await _listing(db, "l1")
        out = await server.boost_listing(
            "l1", user=user,
            body={"product_id": "feature_1h", "idempotency_key": "k1"})
        assert out["charged_coins"] == 15
        assert out["quote"]["final_cost"] == 15
        doc = await db.users.find_one({"id": "seller"})
        assert doc["coins_balance"] == 985
        # No re-feature / extension before expiry (new key).
        with pytest.raises(HTTPException) as exc:
            await server.boost_listing(
                "l1", user=user,
                body={"product_id": "feature_24h",
                      "idempotency_key": "k2"})
        assert exc.value.status_code == 409
        assert _code(exc) == "already_featured"
        # Replay of the original key is a duplicate, never a recharge.
        replay = await server.boost_listing(
            "l1", user=user,
            body={"product_id": "feature_1h", "idempotency_key": "k1"})
        assert replay["duplicate"] is True
        assert replay["charged_coins"] == 0
        # Removed products do not resolve.
        await _listing(db, "l2")
        with pytest.raises(HTTPException) as exc:
            await server.boost_listing(
                "l2", user=user,
                body={"product_id": "boost_7d", "idempotency_key": "k3"})
        assert exc.value.status_code == 422
    run(go())


def test_concurrent_limit_flat_3(db):
    async def go():
        user = await _user(db)
        for i in range(4):
            await _listing(db, f"l{i}", city=f"City{i}")
        for i in range(3):
            out = await server.boost_listing(
                f"l{i}", user=user,
                body={"product_id": "boost_24h",
                      "idempotency_key": f"c{i}"})
            assert out["charged_coins"] == 10
            assert out["quote"]["concurrent_limit"] == 3
        with pytest.raises(HTTPException) as exc:  # 4th concurrent
            await server.boost_listing(
                "l3", user=user,
                body={"product_id": "boost_24h",
                      "idempotency_key": "c3"})
        assert _code(exc) == "concurrent_featured_limit"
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


def test_no_inventory_cap_or_scarcity_markup(db):
    async def go():
        user = await _user(db)
        await _pool(db, total=10, featured=9)  # 90% featured pool
        await _listing(db, "mine")
        quote = await server.boost_quote(
            "mine", product_id="feature_24h", user=user)
        q = quote["quote"]
        # Workers contract: exact package price, no markup/cap.
        assert q["scarcity_applied"] is False
        assert q["cap_reached"] is False
        assert q["base_cost"] == 30 and q["final_cost"] == 30
        out = await server.boost_listing(
            "mine", user=user,
            body={"product_id": "feature_24h",
                  "idempotency_key": "cap1"})
        assert out["charged_coins"] == 30
        doc = await db.users.find_one({"id": "seller"})
        assert doc["coins_era_balance"] == 970
    run(go())


def test_quote_pure_math():
    # Pure math still supports the legacy guardrail parameters when
    # a cfg carries them; the normalized contract cfg pins them off.
    legacy = {"inventory_cap_pct": 20, "scarcity_threshold_pct": 15,
              "scarcity_markup_pct": 50}
    assert eco.inventory_allowed(3, legacy) == 1  # tiny pool: 1 slot
    assert eco.inventory_allowed(10, legacy) == 2     # 20%
    assert eco.inventory_allowed(100, legacy) == 20
    q = eco.feature_quote(15, 100, 15, legacy)  # exactly 15%: no markup
    assert q["scarcity_applied"] is False and q["final_cost"] == 15
    q = eco.feature_quote(15, 100, 16, legacy)        # +50% ceil
    assert q["scarcity_applied"] is True and q["final_cost"] == 23
    cfg = eco.normalize_economy_config(None, 0)
    assert cfg["inventory_cap_pct"] == 100
    assert cfg["scarcity_markup_pct"] == 0
    assert cfg["level_discounts"] == {}
    q = eco.feature_quote(30, 100, 99, cfg)
    assert q["final_cost"] == 30 and q["cap_reached"] is False
    assert eco.concurrent_limit(cfg, 1) == 3
    assert eco.concurrent_limit(cfg, 4) == 3
    assert eco.concurrent_limit(cfg, None) == 3


# ---------------------------------------------------- expiry + warning
def test_earned_lots_expire_180d_fifo_and_warn(db, monkeypatch):
    async def go():
        await _user(db, balance=50)
        await db.coins_ledger.insert_one({
            "id": "lot1", "user_id": "seller", "amount": 50,
            "purpose": "qualified_referral",
            "created_at": (NOW - timedelta(days=200)).isoformat(),
            "metadata": {"referral_era": True, "expires_at":
                         (NOW - timedelta(days=1)).isoformat()}})
        out = await server._process_coins_expiry(NOW)
        assert out["expired_coins"] == 50
        doc = await db.users.find_one({"id": "seller"})
        assert doc["coins_era_balance"] == 0
        assert doc["coins_balance"] == 0
        # Idempotent per lot.
        out = await server._process_coins_expiry(NOW)
        assert out["expired_coins"] == 0
    run(go())


def test_grandfathered_lots_never_expire(db):
    async def go():
        # Legacy balance (no era field) + legacy lot: frozen forever,
        # never expired, never spendable.
        await db.users.insert_one({
            "id": "seller", "country_code": "SA",
            "coins_balance": 50, "email_verified": True})
        await db.coins_ledger.insert_one({
            "id": "old-1", "user_id": "seller", "type": "earn",
            "amount": 50, "purpose": "referral", "metadata": {},
            "created_at": (NOW - timedelta(days=400)).isoformat()})
        out = await server._process_coins_expiry(NOW)
        assert out == {"warned": 0, "expired_coins": 0}
        doc = await db.users.find_one({"id": "seller"})
        assert doc["coins_balance"] == 50
        assert await server._coins_balance("seller") == 0
    run(go())


# ------------------------------------------------------ monthly cap
def test_monthly_earn_cap_600_infrastructure(db):
    async def go():
        await _user(db, balance=10)
        out = await server._coins_award(
            "seller", 600, "earn", "publish_reward", None, "k1")
        assert out["awarded"] == 0
        assert out["feature_removed"] is True
        for amount, purpose in ((5, "publish_reward"),
                                (-5, "boost"),
                                (5, "qualified_referral_invitee")):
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
    paths = {getattr(r, "path", "") for r in all_routes(server.app)}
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
    # Economy config exposes only fixed referral amounts/packages.
    cfg = run(server.economy_config())
    assert cfg["referral_coins"] == 20
    assert "welcome_coins" not in cfg
    assert "share_open_coins" not in cfg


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
    assert eco.concurrent_limit(cfg, inf) == 3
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
    # 10% featured share, no scarcity markup, 100% inventory cap.
    q = eco.feature_quote(15, 10 ** 400, 10 ** 399, cfg)
    assert q["featured_share_pct"] == 10.0
    assert q["scarcity_applied"] is False and q["final_cost"] == 15
    assert q["inventory_allowed"] == 10 ** 400
    assert eco.inventory_allowed(10 ** 400, cfg) == 10 ** 400
    # Huge base cost with discount: exact integer ceil, no markup.
    q = eco.feature_quote(10 ** 400, 100, 50, cfg, discount_pct=10)
    assert q["discounted_cost"] == 9 * 10 ** 399
    assert q["final_cost"] == 9 * 10 ** 399
    # Malformed featured >> total cannot overflow the share either.
    q = eco.feature_quote(15, 1, 10 ** 400, cfg)
    assert q["featured_share_pct"] == 10000.0
    assert q["cap_reached"] is True
    # Ordinary values unchanged, incl. numeric strings and floats.
    assert eco.inventory_allowed("100", cfg) == 100
    assert eco.inventory_allowed(10.9, cfg) == 10
    q = eco.feature_quote(15, 100, 16, cfg)
    assert q["final_cost"] == 15 and q["featured_share_pct"] == 16.0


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
          "strength": 1}]) == [{"id": "feature_1h", "kind": "feature",
                                "cost": 15, "duration_hours": 1,
                                "strength": 1}]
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
