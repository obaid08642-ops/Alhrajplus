"""S06 guard tests (2026-12-30): no payments/coins/wallet/boost/
showcase/stake/wager/affiliate/paid banners in the legacy Python
backend, mirroring workers/test/s06-no-payments-20261230.test.mjs.

Contract: every removed economy surface answers an explicit 410
feature_removed/no_payments_policy (guest or member, any method),
free surfaces are never swallowed, legacy balances/rows stay
frozen (no mint, debit, expiry or deletion), legacy meetup stakes
refund exactly once and never burn, ordering/badges ignore legacy
boost markers, and analytics refuses economy events/props.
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
    "/api/coins", "/api/coins/balance", "/api/coins/me",
    "/api/coins/ledger", "/api/coins/spend",
    "/api/coins/claim-welcome-bonus", "/api/wallet",
    "/api/wallet/me", "/api/wallet/topup", "/api/wallet/spend",
    "/api/wallet/transactions", "/api/economy/config",
    "/api/missions", "/api/missions/close_sold/claim",
    "/api/referral", "/api/referral/me", "/api/referral/open",
    "/api/referral/leaderboard", "/api/ads", "/api/ads/ad-1",
    "/api/ads/ad-1/impression", "/api/ads/ad-1/click",
    "/api/payments", "/api/payment/checkout", "/api/checkout",
    "/api/billing", "/api/subscription", "/api/subscriptions/upgrade",
    "/api/premium", "/api/affiliate", "/api/affiliate/click",
    "/api/wager", "/api/stakes", "/api/topup", "/api/top-up",
    "/api/listings/lst-1/boost", "/api/listings/lst-1/boost/quote",
    "/api/seller/showcase", "/api/seller/coins",
    "/api/users/me/wallet", "/api/viewings/stake-config",
    "/api/viewings/v-1/stake", "/api/viewings/v-1/stake/code",
    "/api/viewings/v-1/stake/dispute", "/api/admin/coins/grant",
    "/api/admin/ads", "/api/admin/ads/ad-1",
    "/api/admin/economy/config", "/api/admin/referrals",
    "/api/admin/referrals/config", "/api/admin/finance/summary",
    "/api/admin/controls/economy_config",
    "/api/admin/controls/referrals_config",
    "/api/coins/balance/",
]

FREE_PATHS = [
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
    res = CLIENT.get("/api/coins/me", headers={
        "Authorization": "Bearer whatever"})
    assert res.status_code == 410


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


def test_register_ignores_referral_code(db, monkeypatch):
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
    assert "referral_code" not in out["user"]
    assert "coins_balance" not in out["user"]
    # No affiliate attribution/event, inviter balance frozen.
    assert run(db.referral_events.count_documents({})) == 0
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


def test_coin_mutation_only_stake_refund_moves(db):
    async def go():
        await db.users.insert_one({
            "id": "u1", "country_code": "SA", "coins_balance": 10})
        for purpose in ("boost", "publish_reward", "coins_expired",
                        "meetup_stake_hold", "seller_showcase",
                        "admin_grant", "quality_mission:close_sold"):
            with pytest.raises(HTTPException) as exc:
                await server._coin_mutation(
                    "u1", 5, "earn", purpose, None, f"k-{purpose}")
            assert exc.value.status_code == 410, purpose
        tx, dup = await server._coin_mutation(
            "u1", 5, "refund", "meetup_stake_refund", "v1",
            "meetup_stake_refund:v1:u1")
        assert dup is False
        user = await db.users.find_one({"id": "u1"})
        assert user["coins_balance"] == 15
    run(go())


def test_boost_markers_never_rank_or_badge():
    item = {"id": "l1", "is_boosted": True,
            "boost_until": (NOW + timedelta(hours=5)).isoformat(),
            "showcase_until": (NOW + timedelta(days=2)).isoformat(),
            "created_at": NOW.isoformat()}
    # Cursors carry no boosted rank slot any more.
    decoded = server._decode_listing_cursor(
        server._encode_listing_cursor(item))
    assert decoded[0] is False
    search_decoded = search_engine.decode_search_cursor(
        search_engine.encode_search_cursor(item))
    assert search_decoded[0] is False
    # Public card scrub drops badge markers.
    card = dict(item)
    server._strip_auction_secrets(card)
    assert "is_boosted" not in card
    assert "showcase_until" not in card
    assert "boost_until" not in card
