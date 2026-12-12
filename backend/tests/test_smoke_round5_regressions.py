"""Regressions caught by smoke round 5 (tools/smoke_local.py).

1. Cross-country referral: an EG signup with an SA inviter's code
   earned the SA inviter 25 coins across the market wall.
2. Share-open minting: visitor_id is client-chosen and the endpoint
   is anonymous, so rotating it paid 2 coins per request forever.
3. Grant/spend idempotency keys replayed with a different amount
   silently reported success for the old operation.
4. Offers bypassed blocks: a blocked buyer could open/notify a
   negotiation, and blocking mid-negotiation froze nothing.
5. Chat send key reuse for a different message returned the
   original; the conversation list leaked the partner's phone_full.
6. Mobile message reports ({reason} only) always 422ed, and the
   endpoint had no self/empty/duplicate guard (trust inflation).
7. The story feed ignored blocks for signed-in viewers.
"""
import asyncio
import json
import os
import sys
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")

from mongomock_motor import AsyncMongoMockClient  # noqa: E402

import server  # noqa: E402


@pytest.fixture()
def mock_db(monkeypatch):
    db = AsyncMongoMockClient()["round5"]
    monkeypatch.setattr(server, "db", db)
    return db


def test_cross_country_referral_attributes_nobody(mock_db, monkeypatch):
    async def fake_session(user, request, mfa_verified=False):
        return "access", "refresh", "sid"

    async def fake_send(*_args, **_kwargs):
        return True

    monkeypatch.setattr(server, "_create_auth_session", fake_session)
    monkeypatch.setattr(server, "set_auth_cookies", lambda *a: None)
    monkeypatch.setattr(server, "send_verification_email", fake_send)

    async def run():
        await mock_db.users.insert_one({
            "id": "inviter", "name": "Inviter", "country_code": "SA",
            "referral_code": "REFSA123", "coins_balance": 0})
        request = SimpleNamespace(base_url="http://test/")
        eg = await server.register(server.RegisterIn(
            name="EG Invitee", email="eg@example.com",
            password="StrongPass@123", phone="1012345678",
            country_code="EG", referral_code="REFSA123"),
            request, SimpleNamespace())
        assert eg["user"]["referred_by"] is None
        assert await mock_db.referral_events.count_documents({}) == 0
        sa = await server.register(server.RegisterIn(
            name="SA Invitee", email="sa@example.com",
            password="StrongPass@123", phone="551234567",
            country_code="SA", referral_code="REFSA123"),
            request, SimpleNamespace())
        assert sa["user"]["referred_by"] == "REFSA123"
        assert await mock_db.referral_events.count_documents({}) == 1
    asyncio.run(run())


def test_share_open_visitor_rotation_hits_daily_cap(mock_db, monkeypatch):
    async def no_user(_request):
        return None
    monkeypatch.setattr(server, "_get_user_from_cookie", no_user)

    async def run():
        await mock_db.share_reward_caps.create_index(
            [("sharer_id", 1), ("day", 1)], unique=True)
        await mock_db.users.insert_one(
            {"id": "sharer", "country_code": "SA", "coins_balance": 0})
        await mock_db.listing_shares.insert_one({
            "id": "share-1", "listing_id": "l1", "sharer_id": "sharer",
            "country_code": "SA"})
        cap = server.SHARE_REWARD_DAILY_CAP
        results = []
        for i in range(cap + 5):
            results.append(await server.qualify_listing_share_open(
                "share-1",
                server.ShareOpenIn(visitor_id=f"visitor-{i:04d}",
                                   session_id=f"session-{i:04d}",
                                   platform="web"),
                object()))
        assert [r["qualified"] for r in results] == \
            [True] * cap + [False] * 5
        assert results[-1]["reason"] == "daily_cap"
        user = await mock_db.users.find_one({"id": "sharer"})
        assert user["coins_balance"] == cap * 1  # Slice B: 1 coin, cap 10/day
    asyncio.run(run())


def test_grant_and_spend_key_mismatch_conflict(mock_db):
    async def run():
        await mock_db.users.insert_one(
            {"id": "u1", "country_code": "SA", "coins_balance": 0,
             "email_verified": True})  # Slice B spend gate
        await mock_db.listings.insert_one(
            {"id": "u1-ad", "user_id": "u1", "country_code": "SA",
             "status": "active", "moderation": "approved",
             "title": "U1 ad", "description": "approved listing",
             "category": "cars", "price": 10, "images": []})
        admin = {"id": "admin", "role": "admin", "country_code": "SA"}
        grant = server.CoinsGrantIn(user_id="u1", amount=50,
                                    purpose="grant5",
                                    idempotency_key="k-grant-1")
        first = await server.coins_grant(grant, user=admin)
        assert first["balance"] == 50
        dup = await server.coins_grant(grant, user=admin)
        assert dup["duplicate"] is True
        with pytest.raises(HTTPException) as exc:
            await server.coins_grant(
                server.CoinsGrantIn(user_id="u1", amount=5000,
                                    purpose="grant5",
                                    idempotency_key="k-grant-1"),
                user=admin)
        assert exc.value.status_code == 409

        user = {"id": "u1", "country_code": "SA"}
        spend = server.CoinsSpendIn(amount=10, purpose="spend5",
                                    idempotency_key="k-spend-1")
        assert (await server.coins_spend(spend, user=user))["balance"] == 40
        with pytest.raises(HTTPException) as exc:
            await server.coins_spend(
                server.CoinsSpendIn(amount=40, purpose="spend5",
                                    idempotency_key="k-spend-1"),
                user=user)
        assert exc.value.status_code == 409
        doc = await mock_db.users.find_one({"id": "u1"})
        assert doc["coins_balance"] == 40
    asyncio.run(run())


def test_offers_blocked_create_and_decide(mock_db):
    async def run():
        await mock_db.users.insert_many([
            {"id": "seller", "country_code": "SA"},
            {"id": "buyer", "country_code": "SA"}])
        await mock_db.listings.insert_one({
            "id": "l1", "user_id": "seller", "country_code": "SA",
            "title": "سيارة للفحص", "price": 60000, "currency": "ر.س",
            "status": "active", "moderation": "approved"})
        await mock_db.listing_offers.insert_one({
            "id": "o1", "listing_id": "l1", "seller_id": "seller",
            "buyer_id": "buyer", "amount": 50000, "status": "pending",
            "country_code": "SA",
            "expires_at": "2099-01-01T00:00:00+00:00",
            "action_history": []})
        await mock_db.blocks.insert_one(
            {"blocker_id": "seller", "blocked_id": "buyer"})
        buyer = {"id": "buyer", "country_code": "SA"}
        seller = {"id": "seller", "country_code": "SA"}
        with pytest.raises(HTTPException) as exc:
            await server.create_listing_offer(
                "l1", server.OfferIn(amount=51000), user=buyer)
        assert exc.value.status_code == 403
        with pytest.raises(HTTPException) as exc:
            await server.decide_listing_offer(
                "o1", server.OfferDecisionIn(action="accept"), user=seller)
        assert exc.value.status_code == 403
        await mock_db.blocks.delete_many({})
        decided = await server.decide_listing_offer(
            "o1", server.OfferDecisionIn(action="reject"), user=seller)
        assert decided["status"] == "rejected"
        await asyncio.sleep(0.1)  # let the notify task settle
    asyncio.run(run())


def test_chat_key_mismatch_and_no_phone_in_conversations(mock_db):
    async def run():
        await mock_db.users.insert_many([
            {"id": "a", "name": "A", "country_code": "SA",
             "phone_full": "+966551111111"},
            {"id": "b", "name": "B", "country_code": "SA",
             "phone_full": "+966552222222"}])
        a = {"id": "a", "name": "A", "country_code": "SA"}
        body = server.ChatMessageIn(receiver_id="b", text="مرحبًا",
                                    client_message_id="k-msg-0001")
        first = await server.send_message(body, user=a)
        replay = await server.send_message(body, user=a)
        assert replay["id"] == first["id"]
        with pytest.raises(HTTPException) as exc:
            await server.send_message(server.ChatMessageIn(
                receiver_id="b", text="رسالة مختلفة",
                client_message_id="k-msg-0001"), user=a)
        assert exc.value.status_code == 409
        convos = await server.list_conversations(
            user={"id": "b", "country_code": "SA"})
        assert len(convos) == 1
        assert "phone_full" not in json.dumps(convos)
        assert "+966551111111" not in json.dumps(convos)
        await asyncio.sleep(0.1)
    asyncio.run(run())


def test_message_report_reason_only_dedupe_and_guards(mock_db):
    async def run():
        await mock_db.messages.insert_one({
            "id": "m1", "convo_id": "a_b", "sender_id": "b",
            "receiver_id": "a", "country_code": "SA", "text": "x"})
        a = {"id": "a", "country_code": "SA"}
        b = {"id": "b", "country_code": "SA"}
        # Mobile shape: {reason} only — must construct and succeed.
        first = await server.report_chat_message(
            "m1", server.ReportIn(reason="inappropriate_content"), user=a)
        dup = await server.report_chat_message(
            "m1", server.ReportIn(reason="inappropriate_content"), user=a)
        # Duplicate response also carries the original stamp.
        assert dup["id"] == first["id"] and dup["success"] is True
        assert dup["duplicate"] is True
        assert await mock_db.reports.count_documents({}) == 1
        row = await mock_db.reports.find_one({"id": first["id"]})
        assert row["country_code"] == "SA"
        assert row["reported_user_id"] == "b"
        for body, user, code in [
                (server.ReportIn(reason="بلاغ ذاتي"), b, 400),
                (server.ReportIn(reason=""), a, 422),
                (server.ReportIn(reason="غريب"),
                 {"id": "c", "country_code": "SA"}, 403)]:
            with pytest.raises(HTTPException) as exc:
                await server.report_chat_message("m1", body, user=user)
            assert exc.value.status_code == code
        assert await mock_db.reports.count_documents({}) == 1
    asyncio.run(run())


def test_story_feed_hides_blocked_seller_authed(mock_db):
    async def run():
        await mock_db.users.insert_many([
            {"id": "seller", "name": "S", "country_code": "SA"},
            {"id": "viewer", "name": "V", "country_code": "SA",
             "email": "v@example.com"}])
        await mock_db.listings.insert_one({
            "id": "story1", "user_id": "seller", "country_code": "SA",
            "title": "ستوري للفحص", "price": 100, "category": "cars",
            "listing_format": "story", "videos": ["https://x/v.mp4"],
            "status": "active", "moderation": "approved",
            "created_at": "2026-12-11T00:00:00+00:00", "images": []})
        await mock_db.blocks.insert_one(
            {"blocker_id": "viewer", "blocked_id": "seller"})
        # Round 8: viewer resolution requires a live session (sid).
        from datetime import datetime, timedelta, timezone
        await mock_db.auth_sessions.insert_one({
            "id": "sess-viewer", "user_id": "viewer",
            "revoked_at": None,
            "expires_at": datetime.now(timezone.utc) + timedelta(days=1)})
        token = server.create_access_token("viewer", "v@example.com",
                                           "user", "sess-viewer")
        authed = SimpleNamespace(
            headers={"Authorization": f"Bearer {token}"}, cookies={})
        resp = await server.story_feed(authed, country_code="SA")
        items = json.loads(resp.body)["items"]
        assert [i["id"] for i in items] == []
        assert resp.headers["cache-control"] == "private, no-cache"
        anon = SimpleNamespace(headers={}, cookies={})
        resp = await server.story_feed(anon, country_code="SA")
        items = json.loads(resp.body)["items"]
        assert [i["id"] for i in items] == ["story1"]
    asyncio.run(run())
