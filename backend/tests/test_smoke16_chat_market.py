"""Smoke round 16-B: chat WS/presence/call, support/discovery admin,
buy-request masking, auction WS bounds, listing delete claim, jobs,
location-share, conversation watermark, autofill, view/recent."""
import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.responses import Response
from mongomock_motor import AsyncMongoMockClient

import job_applications as jobs
import server
from chat_hub import ChatHub


def run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def db(monkeypatch):
    database = AsyncMongoMockClient()["t16b"]
    monkeypatch.setattr(server, "db", database)
    return database


def user(uid, cc="SA", role="user", **kw):
    return {"id": uid, "country_code": cc, "role": role,
            "name": uid, **kw}


async def seed_users(db, *rows):
    await db.users.insert_many([
        {"id": r[0], "country_code": r[1] if len(r) > 1 else "SA",
         "banned": r[2] if len(r) > 2 else False, "name": r[0]}
        for r in rows])


# --- rate buckets / private routes (item 10) ---
def test_private_route_buckets():
    cases = {
        ("/api/chat/presence/u1", "GET"): "chat_read",
        ("/api/chat/conversations", "GET"): "chat_read",
        ("/api/chat/messages/c1", "GET"): "chat_read",
        ("/api/chat/send", "POST"): "chat_write",
        ("/api/buy-requests", "GET"): "private_read",
        ("/api/buy-requests/mine", "GET"): "private_read",
        ("/api/support/tickets", "GET"): "private_read",
        ("/api/support/tickets/t1", "GET"): "private_read",
        ("/api/listings/l1/discovery-profile", "GET"): "private_read",
        ("/api/chat/location-share", "GET"): "chat_read",
        ("/api/chat/location-share/s1", "GET"): "chat_read",
        ("/api/listings/recent", "GET"): "private_read",
        ("/api/users/me/resume", "GET"): "private_read",
        ("/api/users/me/job-applications", "GET"): "private_read",
        ("/api/listings/l1/applications", "GET"): "private_read",
        ("/api/chat/messages/m1", "DELETE"): "user_delete",
    }
    for (path, method), kind in cases.items():
        assert server._rl_kind(path, method) == kind, path


# --- presence hub targeting + caps + send timeout (2, 6) ---
def test_presence_broadcast_partners_only():
    async def scenario():
        hub = ChatHub()
        sent = []

        class WS:
            async def send_text(self, text):
                sent.append(text)
        partner, stranger = WS(), WS()
        hub._conns = {"partner": {partner}, "stranger": {stranger}}
        hub._activity = {partner: 1e18, stranger: 1e18}
        hub.presence_targets = lambda uid: _async(["partner"])
        await hub._broadcast_presence("me", True)
        return sent
    sent = run(scenario())
    assert len(sent) == 1 and "presence" in sent[0]


async def _async(v):
    return v


def test_presence_no_resolver_no_broadcast_and_caps():
    hub = ChatHub()
    hub._conns = {"u": {object() for _ in range(5)}}
    assert hub.at_capacity("u") is True
    run(hub._broadcast_presence("u", True))  # no resolver: silent


def test_presence_endpoint_coarsen_banned_partner(db):
    async def scenario():
        await seed_users(db, ("viewer",), ("stranger",),
                         ("partner",), ("banned1", "SA", True))
        await db.users.update_one(
            {"id": "stranger"},
            {"$set": {"last_seen": "2026-12-01T10:11:12+00:00"}})
        await db.users.update_one(
            {"id": "partner"},
            {"$set": {"last_seen": "2026-12-01T10:11:12+00:00"}})
        await db.conversations.insert_one(
            {"id": "partner_viewer",
             "participants": ["partner", "viewer"]})
        stranger = await server.get_presence("stranger", user("viewer"))
        partner = await server.get_presence("partner", user("viewer"))
        with pytest.raises(HTTPException) as exc:
            await server.get_presence("banned1", user("viewer"))
        return stranger, partner, exc.value.status_code
    stranger, partner, code = run(scenario())
    assert stranger["last_seen"] == "2026-12-01"
    assert partner["last_seen"] == "2026-12-01T10:11:12+00:00"
    assert code == 404


# --- call signal state machine (7) ---
def test_call_signal_conditional_transitions(db):
    async def scenario():
        await seed_users(db, ("a1",), ("b1",))
        invite = await server._authorize_call_signal(
            "a1", "b1", "a1_b1", "call1234", "call_invite")
        # answer before offer is allowed (ringing). Axis-5: offer
        # after connect from the CALLER is ICE-restart renegotiation
        # (status stays connected, accepted_at not rewound); from the
        # callee it is still refused.
        answer = await server._authorize_call_signal(
            "b1", "a1", "a1_b1", "call1234", "call_answer")
        late_offer = await server._authorize_call_signal(
            "a1", "b1", "a1_b1", "call1234", "call_offer")
        callee_offer = await server._authorize_call_signal(
            "b1", "a1", "a1_b1", "call1234", "call_offer")
        hangup = await server._authorize_call_signal(
            "a1", "b1", "a1_b1", "call1234", "call_hangup")
        revive = await server._authorize_call_signal(
            "a1", "b1", "a1_b1", "call1234", "call_invite")
        return invite, answer, late_offer, hangup, revive, callee_offer
    invite, answer, late_offer, hangup, revive, callee_offer = run(scenario())
    assert invite["status"] == "ringing"
    assert answer["status"] == "connected"
    assert late_offer["status"] == "connected"
    assert callee_offer is None
    assert hangup["status"] == "ended"
    assert revive is None


# --- support / discovery admin branch (3) + reply cap atomic ---
def test_support_admin_reply_audit_notification(db, monkeypatch):
    monkeypatch.setattr(server, "ADMIN_MFA_REQUIRED", False)

    async def scenario():
        await seed_users(db, ("owner1",), ("admin1",))
        await db.support_tickets.insert_one({
            "id": "t1", "user_id": "owner1", "country_code": "SA",
            "status": "open", "messages": [], "subject": "s"})
        admin = user("admin1", role="admin")
        rows = await server.list_support_tickets(None, 10, 0, admin)
        got = await server.get_support_ticket("t1", admin)
        reply = await server.reply_support_ticket(
            "t1", server.SupportReplyIn(message="done"), admin)
        logs = await db.admin_logs.find({}, {"_id": 0}).to_list(10)
        notifs = await db.notifications.find(
            {"user_id": "owner1"}, {"_id": 0}).to_list(10)
        return rows, got, reply, logs, notifs
    rows, got, reply, logs, notifs = run(scenario())
    assert len(rows) == 1 and got["id"] == "t1"
    assert reply["status"] == "pending_user"
    actions = {row["action"] for row in logs}
    assert {"support_tickets_list", "support_ticket_view",
            "support_ticket_reply"} <= actions
    assert notifs and notifs[0]["type"] == "support_reply"


def test_support_reply_cap_atomic(db):
    async def scenario():
        await db.support_tickets.insert_one({
            "id": "tfull", "user_id": "owner1", "status": "open",
            "messages": [{"id": str(i)} for i in range(200)]})
        with pytest.raises(HTTPException) as exc:
            await server.reply_support_ticket(
                "tfull", server.SupportReplyIn(message="x"),
                user("owner1"))
        return exc.value.status_code
    assert run(scenario()) == 422


def test_discovery_profile_admin_audit(db, monkeypatch):
    monkeypatch.setattr(server, "ADMIN_MFA_REQUIRED", False)

    async def scenario():
        await db.listings.insert_one({
            "id": "l1", "user_id": "seller1", "title": "Car",
            "category": "cars", "country_code": "SA",
            "status": "active"})
        with pytest.raises(HTTPException):
            await server.listing_discovery_profile("l1", user("other"))
        out = await server.listing_discovery_profile(
            "l1", user("admin1", role="admin"))
        logs = await db.admin_logs.find({}, {"_id": 0}).to_list(10)
        return out, logs
    out, logs = run(scenario())
    assert out["listing_id"] == "l1"
    assert logs[0]["action"] == "discovery_profile_view"


# --- buy-request masking + allowlist (5) ---
def test_buy_request_mask_and_allowlist(db):
    async def scenario():
        body = server.BuyRequestIn(
            title="Wanted car call 0551234567",
            category="cars",
            description="whatsapp 0551234567 please",
            country_code="SA")
        created = await server.create_buy_request(body, user("buyer1"))
        await db.buy_requests.insert_one({
            "id": "legacy", "user_id": "buyer2", "title": "x 0551234567",
            "category": "cars", "description": "mail a@b.com",
            "country_code": "SA", "status": "open",
            "expires_at": (datetime.now(timezone.utc)
                           + timedelta(days=1)).isoformat(),
            "created_at": "2026-12-01T00:00:00+00:00",
            "internal_note": "secret"})
        rows = await server.list_buy_requests(
            None, None, None, 50, 0, user("seller1"))
        return created, rows
    created, rows = run(scenario())
    assert "0551234567" not in created["title"]
    assert "0551234567" not in created["description"]
    legacy = [r for r in rows if r["id"] == "legacy"][0]
    assert "0551234567" not in legacy["title"]
    assert "internal_note" not in legacy


def test_screening_questions_masked():
    listing = {"screening_questions": ["call 0551234567?", 42, "ok?"]}
    assert jobs.screening_questions(listing)[0].find("0551234567") == -1
    assert jobs.clean_screening_questions(
        ["whatsapp 0551234567"])[0].find("0551234567") == -1
    assert jobs.screening_questions(
        {"screening_questions": "notalist"}) == []


# --- expired live location in chat reads (4) + watermark (13) ---
def test_messages_scrub_expired_location_and_watermark(db):
    async def scenario():
        past = (datetime.now(timezone.utc)
                - timedelta(hours=1)).isoformat()
        await db.conversations.insert_one({
            "id": "a1_b1", "participants": ["a1", "b1"],
            "last_ts": "2026-12-01T00:00:02+00:00",
            "hidden_for": []})
        await db.location_shares.insert_one({
            "id": "share1", "sender_id": "a1", "receiver_id": "b1",
            "lat": 24.7, "lng": 46.7, "active": True,
            "expires_at": past})
        await db.messages.insert_many([
            {"id": "m1", "convo_id": "a1_b1", "sender_id": "a1",
             "receiver_id": "b1", "ts": "2026-12-01T00:00:01+00:00",
             "location": {"lat": 24.7, "lng": 46.7,
                          "live_share_id": "share1",
                          "expires_at": past},
             "read": True},
            {"id": "m2", "convo_id": "a1_b1", "sender_id": "b1",
             "receiver_id": "a1", "ts": "2026-12-01T00:00:02+00:00",
             "text": "hi", "read": True}])
        msgs = await server.get_messages("a1_b1", None, 50, user("b1"))
        share = await db.location_shares.find_one({"id": "share1"})
        deleted = await server.delete_chat_conversation_for_me(
            "a1_b1", user("b1"))
        again = await server.delete_chat_conversation_for_me(
            "a1_b1", user("b1"))
        after = await server.get_messages("a1_b1", None, 50, user("b1"))
        return msgs, share, deleted, again, after
    msgs, share, deleted, again, after = run(scenario())
    assert msgs[0]["location"]["lat"] is None
    assert share["lat"] is None and share["active"] is False
    assert deleted["success"] and again.get("already_deleted") is True
    assert after == []


# --- location-share view guards (11) ---
def test_location_share_view_type_guards(db):
    async def scenario():
        doc = {"id": "s1", "active": False, "lat": None, "lng": None,
               "expires_at": 12345}
        out = await server._location_share_view(dict(doc))
        doc2 = {"id": "s2", "active": True, "lat": "x", "lng": 46.7,
                "expires_at": datetime.now(timezone.utc)
                + timedelta(minutes=5)}
        out2 = await server._location_share_view(dict(doc2))
        return out, out2
    out, out2 = run(scenario())
    assert out["expires_at"] is None and out["lat"] is None
    assert out2["lat"] is None and out2["lng"] == 46.7


# --- listing delete claim + malformed + cascade errors (9) ---
def test_delete_listing_malformed_and_bid_rollback(db):
    async def scenario():
        await db.listings.insert_one({
            "id": "bad1", "user_id": "seller1", "status": "active",
            "images": "https://img.example/x.jpg",
            "custom_fields": "junk", "models": "m"})
        out = await server.delete_listing("bad1", user("seller1"))
        # Auction with a bid: claim rolls back, listing survives.
        await db.listings.insert_one({
            "id": "auc1", "user_id": "seller1", "status": "active",
            "category": "cars", "listing_format": "auction",
            "custom_fields": {}, "images": []})
        await db.bids.insert_one(
            {"id": "bid1", "listing_id": "auc1", "amount": 10})
        with pytest.raises(HTTPException) as exc:
            await server.delete_listing("auc1", user("seller1"))
        row = await db.listings.find_one({"id": "auc1"})
        return out, exc.value.status_code, row
    out, code, row = run(scenario())
    assert out["success"] is True
    assert code == 409 and row["status"] == "active"


def test_cascade_errors_surfaced(db, monkeypatch):
    class Boom:
        async def delete_many(self, q):
            raise RuntimeError("down")
    monkeypatch.setattr(db, "bids", Boom(), raising=False)

    async def scenario():
        return await server._delete_listing_related_records("l1")
    out = run(scenario())
    assert out["cascade_errors"] == ["bids"]


# --- auction bounds / public history (8) ---
def test_auction_seq_bound_and_public_history(monkeypatch):
    monkeypatch.setattr(server, "_AUCTION_SEQ_MAX", 3)
    server._AUCTION_SEQ.clear()
    for i in range(6):
        server._auction_seq_bump(f"l{i}")
    assert len(server._AUCTION_SEQ) <= 3
    assert server._auction_row_public_history(
        {"moderation": "approved", "title": "Car"}) is True
    assert server._auction_row_public_history(
        {"seller_banned": True, "title": "Car"}) is False
    assert server._auction_row_public_history(
        {"title": "TEST car"}) is False
    assert server._auction_row_public_history(None) is False


# --- jobs pagination / block resume / legacy (12) ---
def test_jobs_pagination_block_resume(db):
    async def scenario():
        await seed_users(db, ("emp1",), ("app1",), ("app2",))
        await db.listings.insert_one({
            "id": "job1", "user_id": "emp1", "category": "jobs",
            "country_code": "SA", "custom_fields": {},
            "title": "Job"})
        for i, applicant in enumerate(["app1", "app2"]):
            await db.job_applications.insert_one({
                "id": f"ja{i}", "listing_id": "job1",
                "applicant_id": applicant, "owner_id": "emp1",
                "country_code": "SA", "status": "submitted",
                "resume_url": "https://example.com/cv.pdf",
                "created_at": f"2026-12-0{i + 1}T00:00:00+00:00"})
        await db.blocks.insert_one(
            {"blocker_id": "emp1", "blocked_id": "app1"})
        page = await jobs.employer_inbox(db, user("emp1"), 1, 0)
        page2 = await jobs.employer_inbox(db, user("emp1"), 1, 1)
        return page, page2
    page, page2 = run(scenario())
    assert len(page) == 1 and len(page2) == 1
    by_applicant = {r["applicant_id"]: r for r in page + page2}
    assert by_applicant["app1"]["resume_url"] is None
    assert by_applicant["app2"]["resume_url"]


def test_resume_non_dict_scrub(db):
    async def scenario():
        await db.users.insert_one({"id": "u1", "resume": "junk"})
        return await server.get_resume(user("u1"))
    assert run(scenario()) is None


# --- autofill cap (15) ---
def test_autofill_user_cap(monkeypatch):
    monkeypatch.setattr(server, "_AUTOFILL_USER_MAX", 2)
    server._AUTOFILL_USER_HITS.pop("capuser", None)
    assert server._autofill_user_cap_hit("capuser") is False
    assert server._autofill_user_cap_hit("capuser") is False
    assert server._autofill_user_cap_hit("capuser") is True
    assert server._autofill_user_cap_hit("other") is False


# --- meta catalog country scope (P3) + follow legacy delete ---
def test_meta_catalog_country_scope(db):
    async def scenario():
        return await server.meta_catalog(
            "electronics_brands", Response(), lang="ar", brand=None,
            model=None, country_code=None)
    out = run(scenario())
    assert out["country_code"] == "SA"


def test_follow_legacy_delete(db):
    async def scenario():
        await db.follows.insert_one(
            {"follower_id": "u1", "seller_id": "s1"})
        await db.category_follows.insert_one(
            {"user_id": "u1", "category": "cars"})
        await server.unfollow_seller("s1", None, user("u1"))
        await server.unfollow_category("cars", None, user("u1"))
        return (await db.follows.count_documents({}),
                await db.category_follows.count_documents({}))
    assert run(scenario()) == (0, 0)


# --- view active country + recent filter-then-limit (16) ---
def test_view_active_country_and_recent(db, monkeypatch):
    async def scenario():
        await db.listings.insert_many([
            {"id": "sa1", "user_id": "seller1", "status": "active",
             "moderation": "approved", "country_code": "SA",
             "category": "cars", "title": "SA car", "price": 1,
             "images": [], "created_at": "2026-12-01T00:00:00+00:00",
             "expires_at": (datetime.now(timezone.utc)
                            + timedelta(days=30)).isoformat()},
            {"id": "eg1", "user_id": "seller1", "status": "active",
             "moderation": "approved", "country_code": "EG",
             "category": "cars", "title": "EG car", "price": 1,
             "images": [], "created_at": "2026-12-01T00:00:00+00:00",
             "expires_at": (datetime.now(timezone.utc)
                            + timedelta(days=30)).isoformat()}])
        eg_user = user("viewer1", cc="EG")

        async def fake_cookie(request):
            return eg_user
        monkeypatch.setattr(
            server, "_get_user_from_cookie", fake_cookie)
        req = SimpleNamespace(headers={}, cookies={})
        cross = await server.track_view("sa1", req, "SA")
        own = await server.track_view("eg1", req, None)
        # Recent: newest row is deleted listing, older is eg1;
        # filter-then-limit must still return eg1 at limit=1.
        await db.recently_viewed.insert_one({
            "user_id": "viewer1", "listing_id": "gone",
            "country_code": "EG",
            "ts": (datetime.now(timezone.utc)
                   + timedelta(hours=1)).isoformat()})
        recent = await server.recent_listings(req, None, eg_user, 1)
        return cross, own, recent
    cross, own, recent = run(scenario())
    assert cross["tracked"] is False
    assert own["tracked"] is True
    assert [i["id"] for i in recent["items"]] == ["eg1"]
