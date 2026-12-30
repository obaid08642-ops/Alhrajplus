"""S06 amended guard tests (owner decision 2026-12-30).

No payments/wallet/purchase/top-up/subscription/stake/wager/
affiliate/paid banners in the legacy Python backend. The single
exception is earned-only referral coins: fixed qualified-invite
amount, balance/ledger, spent only featuring the owner's own
listings. Contract: every other economy surface answers an
explicit 410 feature_removed/no_payments_policy (guest or member,
any method), free + restored surfaces are never swallowed, no
welcome/publish/share/mission/admin mint exists, referral earn is
self/duplicate/country/limit guarded, boost spend is atomic and
never negative, legacy meetup stakes refund exactly once and
never burn, and analytics refuses economy events/props.
"""
import asyncio
import os
import sys
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")

import no_payments  # noqa: E402
import search_engine  # noqa: E402
import server  # noqa: E402

NOW = datetime.now(timezone.utc)
CLIENT = TestClient(server.app, raise_server_exceptions=False)

REMOVED_PATHS = [
    "/api/coins", "/api/coins/balance",
    "/api/coins/claim-welcome-bonus", "/api/coins/me/extra",
    "/api/wallet",
    "/api/wallet/me", "/api/wallet/topup", "/api/wallet/spend",
    "/api/wallet/transactions", "/api/economy",
    "/api/economy/config/extra",
    "/api/missions", "/api/missions/close_sold/claim",
    "/api/referral", "/api/referral/leaderboard",
    "/api/referral/me/extra", "/api/ads", "/api/ads/ad-1",
    "/api/ads/ad-1/impression", "/api/ads/ad-1/click",
    "/api/payments", "/api/payment/checkout", "/api/checkout",
    "/api/billing", "/api/subscription", "/api/subscriptions/upgrade",
    "/api/premium", "/api/affiliate", "/api/affiliate/click",
    "/api/topup", "/api/top-up",
    "/api/listings/lst-1/boost/extra",
    "/api/listings/lst-1/boost/quote/extra",
    "/api/seller/showcase", "/api/seller/coins",
    "/api/users/me/wallet", "/api/viewings/stake-config",
    "/api/viewings/v-1/stake", "/api/viewings/v-1/stake/code",
    "/api/viewings/v-1/stake/dispute", "/api/admin/coins/grant",
    "/api/admin/ads", "/api/admin/ads/ad-1",
    "/api/admin/economy/config",
    "/api/admin/referrals/config", "/api/admin/referrals/ref-1/extra",
    "/api/admin/finance/summary",
    "/api/admin/controls/economy_config",
    "/api/admin/controls/referrals_config",
    "/api/coins/balance/",
]

FREE_PATHS = [
    # Restored earned-only referral/coins/boost surfaces.
    "/api/referral/me", "/api/referral/open", "/api/coins/me",
    "/api/coins/ledger", "/api/coins/spend", "/api/economy/config",
    "/api/admin/referrals", "/api/admin/referrals/ref-1/review",
    "/api/listings/lst-1/boost", "/api/listings/lst-1/boost/quote",
    "/api/listings", "/api/listings/lst-1", "/api/listings/lst-1/renew",
    "/api/viewings/v-1/check-in", "/api/viewings/safety-tips",
    "/api/admin/meetup-stake-disputes",
    "/api/admin/meetup-stake-disputes/v-1",
    "/api/tools/finance-calculator", "/api/site/banner",
    "/api/analytics/events", "/api/seller/dashboard",
    "/api/search/multi-location", "/api/users/me", "/api/health",
    "/api/listings/lst-1/shares", "/api/shares/sh-1/open",
]


def run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["s06_no_payments"]
    monkeypatch.setattr(server, "db", mock)
    return mock


def test_every_economy_surface_is_explicit_410():
    for path in REMOVED_PATHS:
        for method in ("GET", "POST", "PUT", "DELETE"):
            res = CLIENT.request(method, path)
            assert res.status_code == 410, (method, path)
            body = res.json()
            assert body["code"] == "feature_removed", (method, path)
            assert body["reason"] == "no_payments_policy"
            assert body["free"] is True
            assert res.headers["cache-control"] == "no-store"


def test_gate_same_for_member_and_guest():
    # Removed surfaces 410 for member and guest alike; restored
    # earned-coins surfaces reach auth (401/403), never the gate.
    res = CLIENT.get("/api/wallet/me", headers={
        "Authorization": "Bearer x"})
    assert res.status_code == 410
    res = CLIENT.get("/api/coins/me")
    assert res.status_code != 410


def test_gate_never_swallows_free_surfaces():
    for path in FREE_PATHS:
        assert no_payments.is_removed_economy_path(path) is False, path
    # Duplicate/trailing slashes cannot smuggle a removed surface.
    assert no_payments.is_removed_economy_path(
        "//api//coins//balance") is True
    assert no_payments.is_removed_economy_path(
        "/api/coins/balance/") is True
    assert no_payments.is_removed_economy_path(None) is False
    assert no_payments.is_removed_economy_path("/api/" + "x" * 3000) \
        is False


def test_analytics_refuses_economy_events_and_props(db):
    res = CLIENT.post("/api/analytics/events", json={
        "event": "page_view", "visitor_id": "v-1",
        "referral_code": "REF123", "promotion_id": "promo-1"})
    assert res.status_code == 200
    doc = run(db.analytics_events.find_one({}, {"_id": 0}))
    assert doc["event"] == "page_view"
    assert doc["referral_code"] is None
    assert doc["promotion_id"] is None
    for event in ("coins_earned", "coins_spent", "boost_purchased",
                  "referral_registered", "share_qualified"):
        res = CLIENT.post("/api/analytics/events", json={
            "event": event, "visitor_id": "v-1"})
        assert res.json().get("dropped") is True, event
    assert run(db.analytics_events.count_documents({})) == 1


def test_register_attributes_referral_pending_only(db, monkeypatch):
    async def fake_session(user, request, mfa_verified=False):
        return "access", "refresh", None

    async def fake_email(*_a, **_k):
        return None

    monkeypatch.setattr(server, "_create_auth_session", fake_session)
    monkeypatch.setattr(server, "send_verification_email", fake_email)
    run(db.users.insert_one({
        "id": "inviter", "email": "inv@example.com",
        "phone_full": "+966500000001", "country_code": "SA",
        "referral_code": "INVITE123", "coins_balance": 50}))
    from fastapi import Response
    out = run(server.register(server.RegisterIn(
        name="New User", email="new@example.com",
        phone="500000002", password="secret-pass-1",
        country_code="SA", city="Riyadh",
        referral_code="INVITE123"), object(), Response()))
    assert "referred_by" not in out["user"]
    assert out["user"]["referral_code"]  # own invite code
    # Pending attribution only: no coins move on signup.
    events = run(db.referral_events.find({}, {"_id": 0}).to_list(10))
    assert len(events) == 1
    assert events[0]["status"] == "pending"
    assert events[0]["inviter_code"] == "INVITE123"
    assert events[0]["country_code"] == "SA"
    assert events[0]["reward_points"] == 20
    inviter = run(db.users.find_one({"id": "inviter"}))
    assert inviter["coins_balance"] == 50


def test_legacy_stake_refund_exactly_once_never_burn(db):
    async def go():
        await db.users.insert_one({
            "id": "buyer1", "country_code": "SA",
            "coins_balance": 90})
        row = {"id": "v1", "buyer_id": "buyer1",
               "seller_id": "seller1", "country_code": "SA",
               "stake": {"tier": 10, "status": "open",
                         "buyer": {"amount": 10, "status": "held"}}}
        await db.viewing_appointments.insert_one(dict(row))
        assert await server._stake_burn_party(row, "buyer", NOW)
        assert await server._stake_burn_party(row, "buyer", NOW)
        user = await db.users.find_one({"id": "buyer1"})
        assert user["coins_balance"] == 100  # refunded once
        assert await db.coins_community_pool_ledger.count_documents(
            {}) == 0
        assert await db.coins_ledger.count_documents(
            {"purpose": "meetup_stake_refund"}) == 1
    run(go())


def test_coin_mutation_only_referral_boost_refund_move(db):
    async def go():
        await db.users.insert_one({
            "id": "u1", "country_code": "SA", "coins_balance": 10})
        for purpose in ("boost", "publish_reward",
                        "qualified_referral_invitee",
                        "meetup_stake_hold", "seller_showcase",
                        "admin_grant", "welcome_coins",
                        "qualified_share_open",
                        "quality_mission:close_sold"):
            with pytest.raises(HTTPException) as exc:
                await server._coin_mutation(
                    "u1", 5, "earn", purpose, None, f"k-{purpose}")
            assert exc.value.status_code == 410, purpose
        # Wrong sign never moves either.
        with pytest.raises(HTTPException):
            await server._coin_mutation(
                "u1", -5, "earn", "qualified_referral", None, "k-neg")
        with pytest.raises(HTTPException):
            await server._coin_mutation(
                "u1", 5, "spend", "listing_boost", "l1", "k-pos")
        # Boost debit is era-guarded: legacy balance 10 with no era
        # balance is frozen and cannot fund any spend.
        with pytest.raises(HTTPException) as exc:
            await server._coin_mutation(
                "u1", -5, "spend", "listing_boost", "l1", "k-boost")
        assert exc.value.status_code == 402
        tx, dup = await server._coin_mutation(
            "u1", 5, "refund", "meetup_stake_refund", "v1",
            "meetup_stake_refund:v1:u1")
        assert dup is False
        user = await db.users.find_one({"id": "u1"})
        # Stake refund lands in the frozen legacy total only.
        assert user["coins_balance"] == 15
        assert await server._coins_balance("u1") == 0
        assert await server._coins_frozen_balance("u1") == 15
    run(go())


def test_featured_markers_rank_and_badge_showcase_never():
    item = {"id": "l1", "is_boosted": True,
            "boost_until": (NOW + timedelta(hours=5)).isoformat(),
            "showcase_until": (NOW + timedelta(days=2)).isoformat(),
            "created_at": NOW.isoformat()}
    # Earned feature ranks first; cursors carry the flag exactly.
    decoded = server._decode_listing_cursor(
        server._encode_listing_cursor(item))
    assert decoded[0] is True
    search_decoded = search_engine.decode_search_cursor(
        search_engine.encode_search_cursor(item))
    assert search_decoded[0] is True
    # Public card keeps the featured badge, drops showcase/internals.
    card = dict(item)
    server._strip_auction_secrets(card)
    assert card["is_boosted"] is True
    assert "showcase_until" not in card
    assert "boost_until" not in card


def _seed_qualified(db, *, inviter_cc="SA", invitee_cc="SA",
                    event_cc="SA", inviter_id="inviter",
                    invitee_id="invitee", code="INVITE123"):
    async def go():
        old = (NOW - timedelta(days=30)).isoformat()
        await db.users.insert_many([
            {"id": inviter_id, "name": "Inviter",
             "country_code": inviter_cc, "referral_code": code,
             "coins_balance": 0, "email_verified": True,
             "created_at": old},
            {"id": invitee_id, "name": "Invitee",
             "country_code": invitee_cc, "referral_code": "INVITEE1",
             "coins_balance": 0, "email_verified": True,
             "created_at": old},
        ])
        await db.listings.insert_one({
            "id": "lst-invitee", "user_id": invitee_id,
            "title": "Car", "description": "Good", "category": "cars",
            "price": 100, "images": [], "status": "active",
            "moderation": "approved", "country_code": invitee_cc,
            "city": "Riyadh", "created_at": old})
        await db.referral_events.insert_one({
            "id": "ref-1", "inviter_code": code,
            "invitee_id": invitee_id, "status": "pending",
            "reward_points": 20, "country_code": event_cc,
            "created_at": old})
    run(go())


def test_qualified_referral_pays_inviter_20_invitee_0_once(db):
    _seed_qualified(db)

    async def go():
        out = await server._coins_referral_check_invitee("invitee")
        assert out["qualified"] is True, out
        assert out["inviter_awarded"] == 20
        assert out["invitee_awarded"] == 0  # Workers: invitee earns 0
        assert out["milestone"] == 0
        # Duplicate qualification pays nothing again.
        out2 = await server._coins_referral_check_invitee("invitee")
        assert out2["qualified"] is False
        inviter = await db.users.find_one({"id": "inviter"})
        invitee = await db.users.find_one({"id": "invitee"})
        assert inviter["coins_balance"] == 20
        assert inviter["coins_era_balance"] == 20
        assert invitee["coins_balance"] == 0
        rows = [r async for r in db.coins_ledger.find({})]
        assert [r["purpose"] for r in rows] == ["qualified_referral"]
        # Era stamp + 180d lot expiry on the credit.
        assert rows[0]["metadata"]["referral_era"] is True
        assert rows[0]["metadata"]["expires_at"]
        # Balance/ledger surfaces read the same truth.
        me = await server.coins_me(user={"id": "inviter"})
        assert me["balance"] == 20
        assert me["referral_coins"] == 20
        rows = await server.coins_ledger(user={"id": "inviter"})
        assert len(rows) == 1 and rows[0]["amount"] == 20
        cfg = await server.economy_config()
        assert cfg["referral_coins"] == 20
        assert cfg["referral_invitee_coins"] == 0
        assert cfg["referral_milestones"] == {}
        assert cfg["referral_monthly_cap"] == 200
        assert [(p["id"], p["cost"], p["duration_hours"])
                for p in cfg["packages"]] == [
            ("boost_24h", 10, 24), ("feature_1h", 15, 1),
            ("feature_24h", 30, 24)]
        assert "welcome_coins" not in cfg
        assert "share_open_coins" not in cfg
    run(go())


def test_referral_country_mismatch_and_self_never_pay(db):
    _seed_qualified(db, inviter_cc="EG")

    async def go():
        out = await server._coins_referral_check_invitee("invitee")
        assert out == {"qualified": False,
                       "reason": "country_mismatch"}
        assert await db.coins_ledger.count_documents({}) == 0
    run(go())


def test_referral_self_event_never_pays(db):
    _seed_qualified(db, inviter_id="invitee", code="SELF1234")

    async def go():
        out = await server._coins_referral_check_invitee("invitee")
        assert out["qualified"] is False
        assert await db.coins_ledger.count_documents({}) == 0
    run(go())


def test_boost_spend_own_listing_atomic_never_negative(db):
    async def go():
        old = (NOW - timedelta(days=30)).isoformat()
        await db.users.insert_many([
            {"id": "owner", "name": "Owner", "country_code": "SA",
             "coins_balance": 20, "coins_era_balance": 20,
             "email_verified": True, "created_at": old},
            {"id": "other", "name": "Other", "country_code": "SA",
             "coins_balance": 500, "coins_era_balance": 500,
             "email_verified": True, "created_at": old},
        ])
        await db.listings.insert_one({
            "id": "lst-1", "user_id": "owner", "title": "Car",
            "description": "Good", "category": "cars", "price": 100,
            "images": [], "status": "active",
            "moderation": "approved", "country_code": "SA",
            "city": "Riyadh", "created_at": old,
            "is_boosted": False})
        owner = {"id": "owner", "country_code": "SA",
                 "role": "user"}
        # Another user (even admin) cannot feature/spend on it.
        with pytest.raises(HTTPException) as exc:
            await server.boost_listing(
                "lst-1", user={"id": "other", "country_code": "SA",
                               "role": "admin"},
                body={"product_id": "feature_1h"})
        assert exc.value.status_code == 403
        # feature_24h costs 30 > era balance 20: 402, no debit.
        with pytest.raises(HTTPException) as exc:
            await server.boost_listing(
                "lst-1", user=owner,
                body={"product_id": "feature_24h",
                      "idempotency_key": "boost-key-24h"})
        assert exc.value.status_code == 402
        row = await db.listings.find_one({"id": "lst-1"})
        assert row["is_boosted"] is False
        assert (await db.users.find_one(
            {"id": "owner"}))["coins_era_balance"] == 20
        # 1h package costs 15: atomic debit + ledger + featured.
        out = await server.boost_listing(
            "lst-1", user=owner,
            body={"product_id": "feature_1h",
                  "idempotency_key": "boost-key-1h"})
        assert out["charged_coins"] == 15
        assert out["balance"] == 5
        assert out["is_boosted"] is True
        # Idempotent replay charges nothing again.
        out2 = await server.boost_listing(
            "lst-1", user=owner,
            body={"product_id": "feature_1h",
                  "idempotency_key": "boost-key-1h"})
        assert out2["duplicate"] is True
        assert out2["balance"] == 5
        rows = [r async for r in db.coins_ledger.find({})]
        assert len(rows) == 1
        assert rows[0]["purpose"] == "listing_boost"
        assert rows[0]["amount"] == -15
        # Elapsed feature clears; a running one does not.
        assert await server._process_boost_expiry(
            NOW.isoformat()) == 0
        assert await server._process_boost_expiry(
            (NOW + timedelta(hours=2)).isoformat()) == 1
    run(go())


def _seed_spender(db, era=40, legacy=0):
    async def go():
        old = (NOW - timedelta(days=30)).isoformat()
        await db.users.insert_one({
            "id": "owner", "name": "Owner", "country_code": "SA",
            "coins_balance": era + legacy, "coins_era_balance": era,
            "email_verified": True, "created_at": old})
        await db.listings.insert_one({
            "id": "lst-1", "user_id": "owner", "title": "Car",
            "description": "Good", "category": "cars", "price": 100,
            "images": [], "status": "active",
            "moderation": "approved", "country_code": "SA",
            "city": "Riyadh", "created_at": old, "is_boosted": False})
    run(go())
    return {"id": "owner", "country_code": "SA", "role": "user"}


def test_coins_spend_workers_contract(db):
    owner = _seed_spender(db)

    async def go():
        # listing_id + purpose + idempotency required; amount must
        # match the server price exactly; unknown fields refused.
        for body, code in (
                ({"purpose": "boost",
                  "idempotency_key": "spend-key-1"},
                 "listing_id_invalid"),
                ({"listing_id": "lst-1",
                  "idempotency_key": "spend-key-1"},
                 "purpose_invalid"),
                ({"listing_id": "lst-1", "purpose": "boost"},
                 "idempotency_key_required"),
                ({"listing_id": "lst-1", "purpose": "boost",
                  "amount": 999, "idempotency_key": "spend-key-1"},
                 "amount_mismatch"),
                ({"listing_id": "lst-1", "purpose": "boost",
                  "wallet": 1, "idempotency_key": "spend-key-1"},
                 "unknown_fields")):
            with pytest.raises(HTTPException) as exc:
                await server.coins_spend(body, user=owner)
            assert exc.value.status_code == 422, body
            detail = exc.value.detail
            assert (detail.get("code") if isinstance(detail, dict)
                    else detail) == code, body
        # purpose=boost -> boost_24h 10/24h on the owner's listing.
        out = await server.coins_spend(
            {"listing_id": "lst-1", "purpose": "boost", "amount": 10,
             "idempotency_key": "spend-key-1"}, user=owner)
        assert out["ok"] is True and out["charged_coins"] == 10
        assert out["product_id"] == "boost_24h"
        assert out["balance"] == 30
        # Replay with the same key charges nothing again.
        out2 = await server.coins_spend(
            {"listing_id": "lst-1", "purpose": "boost",
             "idempotency_key": "spend-key-1"}, user=owner)
        assert out2["duplicate"] is True and out2["balance"] == 30
    run(go())


def test_frozen_legacy_balance_never_funds_spend(db):
    # 500 legacy coins, 0 era: spendable is 0 (pre-epoch frozen).
    owner = _seed_spender(db, era=0, legacy=500)

    async def go():
        assert await server._coins_balance("owner") == 0
        assert await server._coins_frozen_balance("owner") == 500
        with pytest.raises(HTTPException) as exc:
            await server.coins_spend(
                {"listing_id": "lst-1", "product_id": "boost_24h",
                 "idempotency_key": "spend-frozen-1"}, user=owner)
        assert exc.value.status_code == 402
        row = await db.listings.find_one({"id": "lst-1"})
        assert row["is_boosted"] is False
        me = await server.coins_me(user=owner)
        assert me["balance"] == 0 and me["frozen_balance"] == 500
        assert me["expiry_days"] == 180
    run(go())


def test_era_lots_expire_180d_fifo_legacy_untouched(db):
    owner = _seed_spender(db, era=20, legacy=70)

    async def go():
        # Era lot earned 181d ago (expired) + legacy lot (frozen).
        await db.coins_ledger.insert_many([
            {"id": "lot-era", "user_id": "owner", "amount": 20,
             "purpose": "qualified_referral",
             "created_at": (NOW - timedelta(days=181)).isoformat(),
             "metadata": {"referral_era": True, "expires_at": (
                 NOW - timedelta(days=1)).isoformat()}},
            {"id": "lot-legacy", "user_id": "owner", "amount": 70,
             "purpose": "publish_reward",
             "created_at": (NOW - timedelta(days=400)).isoformat(),
             "metadata": {"expires_at": (
                 NOW - timedelta(days=200)).isoformat()}},
        ])
        out = await server._process_coins_expiry(NOW)
        assert out["expired_coins"] == 20
        user = await db.users.find_one({"id": "owner"})
        assert user["coins_era_balance"] == 0
        assert user["coins_balance"] == 70  # legacy frozen, untouched
        # Idempotent: a second sweep debits nothing more.
        out2 = await server._process_coins_expiry(NOW)
        assert out2["expired_coins"] == 0
        rows = [r async for r in db.coins_ledger.find(
            {"purpose": "coins_expiry"})]
        assert len(rows) == 1 and rows[0]["amount"] == -20
        assert rows[0]["idempotency_key"] == "expiry:lot-era"
    run(go())


def test_admin_referral_review_approve_reject_no_grant(db):
    _seed_qualified(db)
    admin = {"id": "admin1", "country_code": "SA", "role": "admin"}

    async def go():
        # Reason mandatory for both decisions; bad decision refused.
        for body in ({"decision": "reject"},
                     {"decision": "approve", "reason": "  "},
                     {"decision": "grant", "reason": "x"}):
            with pytest.raises(HTTPException) as exc:
                await server.admin_referral_review(
                    "ref-1", body, user=admin)
            assert exc.value.status_code == 422, body
        # Flagged events wait for review: qualification pays nothing.
        await db.referral_events.update_one(
            {"id": "ref-1"}, {"$set": {"review_status": "flagged"}})
        out = await server._coins_referral_check_invitee("invitee")
        assert out == {"qualified": False,
                       "reason": "flagged_for_review"}
        # Approve unblocks the gated path: inviter +20, invitee +0.
        out = await server.admin_referral_review(
            "ref-1", {"decision": "approve", "reason": "verified ok"},
            user=admin)
        assert out["review_status"] == "approved"
        assert out["credited_coins"] == 20
        inviter = await db.users.find_one({"id": "inviter"})
        invitee = await db.users.find_one({"id": "invitee"})
        assert inviter["coins_era_balance"] == 20
        assert invitee["coins_balance"] == 0
        # No longer pending: a second review conflicts.
        with pytest.raises(HTTPException) as exc:
            await server.admin_referral_review(
                "ref-1", {"decision": "reject", "reason": "late"},
                user=admin)
        assert exc.value.status_code == 409
        # Reject path: 0 coins, event rejected, account intact.
        await db.referral_events.insert_one({
            "id": "ref-2", "inviter_code": "INVITE123",
            "invitee_id": "invitee2", "status": "pending",
            "review_status": "flagged", "country_code": "SA",
            "created_at": NOW.isoformat()})
        out = await server.admin_referral_review(
            "ref-2", {"decision": "reject", "reason": "same device"},
            user=admin)
        assert out == {"ok": True, "id": "ref-2",
                       "status": "rejected",
                       "review_status": "rejected",
                       "credited_coins": 0}
        rows = await server.admin_referrals(review_status="rejected")
        assert [r["id"] for r in rows] == ["ref-2"]
        assert rows[0]["review_reason"] == "same device"
    run(go())
