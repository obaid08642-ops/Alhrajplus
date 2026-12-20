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


def test_admin_config_tunable_and_duration_locked(db, monkeypatch):
    async def no_log(*_a, **_k):
        return None
    monkeypatch.setattr(server, "_admin_log", no_log)
    body = server.EconomyConfigIn(
        boost_products=[{"id": "feature_1h", "cost": 20,
                         "duration_hours": 1, "strength": 1}],
        monthly_earn_cap=700, inventory_cap_pct=25,
        level_concurrent_limits={"1": 1, "2": 2})
    out = run(server.update_economy_config(
        body, {"id": "admin", "role": "admin"}))
    assert out["boost_products"][0]["cost"] == 20
    assert out["monthly_earn_cap"] == 700
    assert out["inventory_cap_pct"] == 25
    assert out["level_concurrent_limits"]["2"] == 2
    assert out["coins_expiry_days"] == 180  # untouched default kept
    with pytest.raises(HTTPException) as exc:
        run(server.update_economy_config(
            server.EconomyConfigIn(boost_products=[
                {"id": "boost_72h", "cost": 250, "duration_hours": 72}]),
            {"id": "admin", "role": "admin"}))
    assert exc.value.status_code == 422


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


def test_concurrent_limit_by_level(db):
    async def go():
        user = await _user(db)
        await _listing(db, "l1")
        await _listing(db, "l2", city="Jeddah")  # separate inventory pool
        await server.boost_listing(
            "l1", user=user,
            body={"product_id": "feature_2h", "idempotency_key": "c1"})
        with pytest.raises(HTTPException) as exc:  # level 1 -> max 1
            await server.boost_listing(
                "l2", user=user,
                body={"product_id": "feature_2h", "idempotency_key": "c2"})
        assert _code(exc) == "concurrent_featured_limit"
        assert exc.value.detail["quote"]["concurrent_limit"] == 1
        # Slice B maintains coins_level from signals: 10 approved
        # listings = level 2, which allows two at once.
        for i in range(8):
            await _listing(db, f"extra-{i}", city="Jeddah",
                           title=f"Extra {i}",
                           description=f"Extra listing {i}")
        state = await server._coins_recompute_level("seller")
        assert state["level"] == 2
        out = await server.boost_listing(
            "l2", user=user,
            body={"product_id": "feature_2h", "idempotency_key": "c2"})
        assert out["charged_coins"] == 25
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


def test_inventory_cap_blocks_at_20pct(db):
    async def go():
        user = await _user(db)
        await _pool(db, total=10, featured=2)  # 20% = cap (allowed 2)
        await _listing(db, "mine")
        with pytest.raises(HTTPException) as exc:
            await server.boost_listing(
                "mine", user=user,
                body={"product_id": "feature_1h",
                      "idempotency_key": "cap1", "expected_cost": 23})
        assert _code(exc) == "featured_inventory_cap"
        doc = await db.users.find_one({"id": "seller"})
        assert doc["coins_balance"] == 1000  # never charged
    run(go())


def test_scarcity_price_disclosed_before_charge(db):
    async def go():
        user = await _user(db)
        await _pool(db, total=100, featured=16)  # 16% > 15%, cap 20
        await _listing(db, "mine")
        quote = await server.boost_quote(
            "mine", product_id="feature_24h", user=user)
        q = quote["quote"]
        assert q["scarcity_applied"] is True
        assert q["base_cost"] == 100 and q["final_cost"] == 150
        assert q["featured_share_pct"] > 15
        # No confirmation -> 409 with the quote, no charge.
        with pytest.raises(HTTPException) as exc:
            await server.boost_listing(
                "mine", user=user,
                body={"product_id": "feature_24h",
                      "idempotency_key": "s1"})
        assert _code(exc) == "scarcity_price_confirmation_required"
        # Stale/wrong confirmation -> 409, no charge.
        with pytest.raises(HTTPException) as exc:
            await server.boost_listing(
                "mine", user=user,
                body={"product_id": "feature_24h",
                      "idempotency_key": "s1", "expected_cost": 100})
        assert _code(exc) == "feature_price_changed"
        doc = await db.users.find_one({"id": "seller"})
        assert doc["coins_balance"] == 1000
        # Confirmed final price charges exactly that.
        out = await server.boost_listing(
            "mine", user=user,
            body={"product_id": "feature_24h", "idempotency_key": "s1",
                  "expected_cost": 150})
        assert out["charged_coins"] == 150
        row = await db.coins_ledger.find_one(
            {"purpose": "listing_boost"})
        assert row["metadata"]["scarcity_applied"] is True
        assert row["metadata"]["base_cost"] == 100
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
def test_earned_lots_expire_180d_fifo_and_warn(db, monkeypatch):
    sent = []

    async def fake_notify(user_id, **kwargs):
        sent.append((user_id, kwargs))
    monkeypatch.setattr(server, "_send_user_notification", fake_notify)

    async def go():
        await _user(db, balance=0)
        # Earn 100 (lot A), spend 40 -> FIFO leaves 60 in lot A.
        await server._coin_mutation(
            "seller", 100, "earn", "publish_reward", "l1", "earn-a")
        row = await db.coins_ledger.find_one(
            {"idempotency_key": "earn-a"})
        expires = eco.parse_dt(row["metadata"]["expires_at"])
        assert 179 <= (expires - NOW).days <= 180
        await server._coin_mutation(
            "seller", -40, "spend", "listing_boost", "l1", "spend-a")
        # Backdate lot A expiry into the 14-day warning window.
        soon = (NOW + timedelta(days=10)).isoformat()
        await db.coins_ledger.update_one(
            {"idempotency_key": "earn-a"},
            {"$set": {"metadata.expires_at": soon}})
        out = await server._process_coins_expiry(NOW)
        assert out == {"warned": 1, "expired_coins": 0}
        assert sent and sent[0][1]["ntype"] == "coins_expiring"
        assert sent[0][1]["extra_data"]["amount"] == 60
        # Warning is once per lot.
        out = await server._process_coins_expiry(NOW)
        assert out["warned"] == 0
        # Past expiry: remaining 60 deducted once, ledgered.
        out = await server._process_coins_expiry(
            NOW + timedelta(days=11))
        assert out["expired_coins"] == 60
        doc = await db.users.find_one({"id": "seller"})
        assert doc["coins_balance"] == 0
        out = await server._process_coins_expiry(
            NOW + timedelta(days=12))
        assert out["expired_coins"] == 0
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
def test_monthly_earn_cap_600_infrastructure(db):
    async def go():
        await _user(db, balance=0)
        out = await server._coins_award(
            "seller", 500, "earn", "publish_reward", None, "cap-a")
        assert out["awarded"] == 500 and out["capped"] == 0
        out = await server._coins_award(
            "seller", 250, "earn", "referral_reward", None, "cap-b")
        assert out["awarded"] == 100 and out["capped"] == 150
        assert out["tx"]["metadata"]["capped_from"] == 250
        out = await server._coins_award(
            "seller", 10, "earn", "share_reward", None, "cap-c")
        assert out["awarded"] == 0 and out["tx"] is None
        # Replay never double-mints or double-claims the cap.
        out = await server._coins_award(
            "seller", 500, "earn", "publish_reward", None, "cap-a")
        assert out["duplicate"] is True and out["awarded"] == 0
        doc = await db.users.find_one({"id": "seller"})
        assert doc["coins_balance"] == 600
        # Admin grants are ops, not earning: cap does not block them
        # and they do not consume earn allowance.
        await server._coin_mutation(
            "seller", 1000, "grant", "admin_grant", None, "grant-1")
        assert await server._coins_month_earned("seller") == 600
        me = await server.coins_me({"id": "seller"})
        assert me["monthly_earned"] == 600
        assert me["monthly_earn_cap"] == 600
        assert me["monthly_earn_remaining"] == 0
        assert me["expiry_days"] == 180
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
    cfg = run(server.economy_config())
    assert not any(k in cfg for k in
                   ("currency", "packages", "prices", "payment_provider"))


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
