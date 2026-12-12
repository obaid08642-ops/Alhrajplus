"""Axis-2 notifications verify+complete.

Admin control (templates CRUD, edit pending schedule, recurrence,
audience preview, segment/person/country), country stamping,
global opt-out/banned push gate, cap-retry sweeps, digest country
scope, and web/mobile parity guards (prefs keys, SW, routes).
"""
import asyncio
import pathlib
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import notification_engine
import push_service
import server

ROOT = pathlib.Path(__file__).resolve().parents[2]
ADMIN = {"id": "adm", "role": "admin", "country_code": "SA",
         "name": "Admin"}


def run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["axis2"]
    monkeypatch.setattr(server, "db", mock)

    async def fake_push(*a, **k):
        return {"expo": 0, "web": 0}

    monkeypatch.setattr(server, "_send_push", fake_push)
    return mock


def test_templates_crud_and_builtin_guard(db):
    async def scenario():
        listed = await server.list_notification_templates()
        assert any(t["builtin"] for t in listed["templates"])
        doc = await server.create_notification_template(
            server.NotificationTemplateIn(
                name="عرض الجمعة", title="عرض اليوم",
                body="خصومات في بلدك", target="country",
                country_code="sa", url="/deals", recurrence="weekly"),
            user=ADMIN)
        assert doc["country_code"] == "SA"
        assert doc["recurrence"] == "weekly"
        updated = await server.update_notification_template(
            doc["id"],
            server.NotificationTemplateIn(
                name="عرض الجمعة", title="عرض جديد",
                body="خصومات أكبر", target="all", url="/"),
            user=ADMIN)
        assert updated["title"] == "عرض جديد"
        with pytest.raises(HTTPException) as exc:
            await server.update_notification_template(
                "builtin:deals",
                server.NotificationTemplateIn(
                    name="x y", title="ab", body="cd"), user=ADMIN)
        assert exc.value.status_code == 409
        with pytest.raises(HTTPException):
            await server.create_notification_template(
                server.NotificationTemplateIn(
                    name="bad tpl", title="ab", body="cd",
                    target="country"), user=ADMIN)  # no country: 422
        assert (await server.delete_notification_template(
            doc["id"], user=ADMIN))["ok"] is True
        with pytest.raises(HTTPException) as exc:
            await server.delete_notification_template(doc["id"],
                                                      user=ADMIN)
        assert exc.value.status_code == 404

    run(scenario())


def test_audience_preview_counts_optout_and_country(db):
    async def scenario():
        await db.users.insert_many([
            {"id": "a", "country_code": "SA"},
            {"id": "b", "country_code": "SA",
             "notification_prefs": {"broadcasts": False}},
            {"id": "c", "country_code": "EG"},
            {"id": "d", "country_code": "SA", "banned": True},
        ])
        await db.push_tokens.insert_one(
            {"user_id": "a", "kind": "expo", "expo_token": "x"})
        out = await server.admin_audience_preview(
            server.AudiencePreviewIn(target="country",
                                     country_code="SA"))
        assert out["audience"] == 2  # banned excluded by audience
        assert out["will_receive"] == 1
        assert out["skipped_optout"] == 1
        assert out["by_country"] == {"SA": 1}
        assert out["push_devices"] == 1
        one = await server.admin_audience_preview(
            server.AudiencePreviewIn(target="user", user_id="c",
                                     country_code="EG"))
        assert one["will_receive"] == 1

    run(scenario())


def test_broadcast_all_stamps_recipient_country(db):
    async def scenario():
        await db.users.insert_many([
            {"id": "sa1", "country_code": "SA"},
            {"id": "eg1", "country_code": "EG"},
        ])
        out = await server.broadcast_notification(
            server.BroadcastIn(title="Hello all", body="News for you",
                               target="all"),
            user=ADMIN)
        assert out["sent"] == 2
        rows = {r["user_id"]: r async for r in
                db.notifications.find({})}
        assert rows["sa1"]["country_code"] == "SA"
        assert rows["eg1"]["country_code"] == "EG"
        assert rows["eg1"]["data"]["country_code"] == "EG"

    run(scenario())


def test_edit_pending_schedule_only(db):
    async def scenario():
        future = (datetime.now(timezone.utc)
                  + timedelta(days=1)).isoformat()
        doc = await server.create_scheduled_broadcast(
            server.ScheduleBroadcastIn(
                title="Old title", body="Old body", send_at=future,
                target="all", recurrence="daily"),
            user=ADMIN)
        assert doc["recurrence"] == "daily"
        edited = await server.edit_scheduled_broadcast(
            doc["id"],
            server.SchedulePatchIn(title="New title", target="country",
                                  country_code="EG",
                                  recurrence="weekly"),
            user=ADMIN)
        assert edited["title"] == "New title"
        assert edited["country_code"] == "EG"
        assert edited["recurrence"] == "weekly"
        # Underspecified edit fails closed, row unchanged.
        with pytest.raises(HTTPException):
            await server.edit_scheduled_broadcast(
                doc["id"],
                server.SchedulePatchIn(target="category"),
                user=ADMIN)
        row = await db.scheduled_broadcasts.find_one({"id": doc["id"]})
        assert row["target"] == "country"
        # Sent rows are immutable.
        await db.scheduled_broadcasts.update_one(
            {"id": doc["id"]}, {"$set": {"status": "sent"}})
        with pytest.raises(HTTPException) as exc:
            await server.edit_scheduled_broadcast(
                doc["id"], server.SchedulePatchIn(title="Nope nope"),
                user=ADMIN)
        assert exc.value.status_code == 409

    run(scenario())


def test_recurring_schedule_spawns_next_occurrence(db):
    async def scenario():
        await db.users.insert_one({"id": "sa1", "country_code": "SA"})
        past = (datetime.now(timezone.utc)
                - timedelta(hours=2)).isoformat()
        await db.scheduled_broadcasts.insert_one({
            "id": "sch1", "title": "Daily news", "body": "Deals",
            "send_at": past, "target": "country",
            "country_code": "SA", "category": None,
            "inactive_days": None, "user_id": None, "url": "/deals",
            "image": None, "status": "pending",
            "recurrence": "daily", "created_by": "adm"})
        sent = await server._process_due_schedules(
            datetime.now(timezone.utc).isoformat())
        assert sent == 1
        rows = await db.scheduled_broadcasts.find({}).to_list(10)
        by_status = {r["status"]: r for r in rows}
        assert by_status["sent"]["id"] == "sch1"
        nxt = by_status["pending"]
        assert nxt["parent_id"] == "sch1"
        assert nxt["recurrence"] == "daily"
        assert nxt["send_at"] > datetime.now(
            timezone.utc).isoformat()
        note = await db.notifications.find_one({"user_id": "sa1"})
        assert note["country_code"] == "SA"
        assert note["data"]["schedule_id"] == "sch1"

    run(scenario())


def test_push_global_optout_and_banned(db, monkeypatch):
    async def scenario():
        await db.users.insert_many([
            {"id": "off", "notifications_enabled": False},
            {"id": "ban", "banned": True},
            {"id": "on"},
        ])
        seen = {}

        async def fake_expo(tokens, title, body, data, image=None, **kw):
            seen["tokens"] = tokens
            return len(tokens), []

        monkeypatch.setattr(push_service, "_send_expo", fake_expo)
        for uid in ("off", "ban", "on"):
            await db.push_tokens.insert_one({
                "user_id": uid, "kind": "expo",
                "expo_token": f"tok-{uid}"})
        out = await push_service.send_push_to_users(
            db, ["off", "ban", "on"], title="t", body="b",
            pref_key="messages")
        assert out["expo"] == 1
        assert seen["tokens"] == ["tok-on"]
        # Explicit self-test (pref_key=None): global opt-out user may
        # still test, banned may not.
        out = await push_service.send_push_to_users(
            db, ["off", "ban"], title="t", body="b", pref_key=None)
        assert out["expo"] == 1
        assert seen["tokens"] == ["tok-off"]

    run(scenario())


def test_abandoned_search_cap_does_not_burn_reminder(db, monkeypatch):
    async def scenario():
        now = datetime.now(timezone.utc)
        await db.search_events.insert_one({
            "user_id": "u1", "query": "camry", "category": "",
            "country_code": "SA", "reminded": False,
            "updated_at": (now - timedelta(hours=2)).isoformat()})
        results = iter(["daily_cap", True])

        async def fake_send(*a, **k):
            return next(results)

        monkeypatch.setattr(server, "_send_user_notification",
                            fake_send)
        cutoff = (now - timedelta(minutes=30)).isoformat()
        assert await server._process_abandoned_searches(
            now.isoformat(), cutoff) == 0
        row = await db.search_events.find_one({"user_id": "u1"})
        assert row["reminded"] is False  # retries after cap lifts
        assert await server._process_abandoned_searches(
            now.isoformat(), cutoff) == 1
        row = await db.search_events.find_one({"user_id": "u1"})
        assert row["reminded"] is True

    run(scenario())


def test_digest_offers_country_scoped(db):
    sent = []

    async def fake_send(uid, **kw):
        sent.append((uid, kw))
        return True

    async def scenario():
        now = datetime.now(timezone.utc)
        await db.users.insert_one(
            {"id": "seller", "country_code": "SA"})
        await db.listings.insert_one({
            "id": "l1", "user_id": "seller", "status": "active",
            "country_code": "SA"})
        # Offer in another market must not trigger/count the digest.
        await db.listing_offers.insert_one({
            "id": "o1", "seller_id": "seller", "listing_id": "lx",
            "country_code": "EG", "created_at": now.isoformat()})
        n = await notification_engine.process_periodic_digest(
            db, fake_send, now=now)
        assert n == 0 and not sent
        await db.listing_offers.insert_one({
            "id": "o2", "seller_id": "seller", "listing_id": "l1",
            "country_code": "SA", "created_at": now.isoformat()})
        n = await notification_engine.process_periodic_digest(
            db, fake_send, now=now)
        assert n == 1
        assert sent[0][1]["params"]["offers"] == 1

    run(scenario())


def test_client_parity_guards():
    web_prefs = (ROOT / "frontend/src/components/"
                 "NotificationsPanel.js").read_text()
    mobile = (ROOT / "mobile/src/screens/MoreScreens.js").read_text()
    for key in push_service.CANONICAL_NOTIFICATION_PREFS:
        assert f'key: "{key}"' in web_prefs, key
        assert f'"{key}"' in mobile, key
    sw = (ROOT / "frontend/public/sw.js").read_text()
    assert "conversation_id" in sw and "language" in sw
    assert "/notif.mp3" not in sw  # file never existed
    routes = (ROOT / "mobile/src/notifications.js").read_text()
    for route in ("/my-listings", "/adjacent", "/trust", "/support"):
        assert route in routes
    panel = (ROOT / "frontend/src/components/admin/"
             "AdminNotificationsPanel.js").read_text()
    for marker in ("notifications/templates", "audience-preview",
                   "edit-scheduled-", "notif-recurrence"):
        assert marker in panel
