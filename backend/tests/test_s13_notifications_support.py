"""S13 Python parity: unified support contract, prefs, quiet hours,
support deep link, email opt-in honesty (unconfigured provider)."""
import asyncio
from datetime import datetime, timezone

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import notification_i18n
import push_service
import server

USER = {"id": "u1", "role": "user", "country_code": "EG",
        "name": "User", "email": "u1@test.invalid",
        "email_verified": True,
        "notification_prefs": {"channels": {"email": True}}}
ADMIN = {"id": "adm", "role": "admin", "country_code": "EG",
         "name": "Admin", "mfa_verified": True}


def run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["s13"]
    monkeypatch.setattr(server, "db", mock)

    async def fake_push(*a, **k):
        return {"expo": 0, "web": 0}

    monkeypatch.setattr(server, "_send_push", fake_push)
    monkeypatch.setattr(server, "RESEND_API_KEY", "")
    return mock


def test_support_contract_and_deep_link(db):
    async def scenario():
        await db.users.insert_many([dict(USER), dict(ADMIN)])
        with pytest.raises(HTTPException) as exc:
            await server.create_support_ticket(
                server.SupportTicketIn(
                    subject="pay", message="help please",
                    category="payment"), user=USER)
        assert exc.value.status_code == 422
        ticket = await server.create_support_ticket(
            server.SupportTicketIn(
                subject="cannot post", message="error on publish",
                category="technical", priority="urgent"), user=USER)
        assert ticket["priority"] == "high"
        assert ticket["status"] == "open"
        assert ticket["first_response_due_at"]
        assert ticket["resolution_due_at"]
        # admin in same country notified with admin deep link
        admin_notif = await db.notifications.find_one(
            {"user_id": "adm", "type": "support_ticket_new"})
        assert admin_notif is not None
        assert admin_notif["url"] == (
            f"/admin?tab=support&ticket={ticket['id']}")
        # admin reply -> waiting_user + support_reply deep-linked
        out = await server.reply_support_ticket(
            ticket["id"], server.SupportReplyIn(message="try now"),
            user=ADMIN)
        assert out["status"] == "waiting_user"
        reply_notif = await db.notifications.find_one(
            {"user_id": "u1", "type": "support_reply"})
        assert reply_notif["url"] == f"/support/{ticket['id']}"
        # email opt-in + verified + no provider key = unconfigured,
        # never claimed sent
        assert reply_notif.get("email_status") == "unconfigured"
        # owner reply -> waiting_support; close blocks reply; reopen
        out = await server.reply_support_ticket(
            ticket["id"], server.SupportReplyIn(message="still broken"),
            user=USER)
        assert out["status"] == "waiting_support"
        out = await server.close_support_ticket(ticket["id"], user=USER)
        assert out["status"] == "closed"
        with pytest.raises(HTTPException) as exc:
            await server.reply_support_ticket(
                ticket["id"], server.SupportReplyIn(message="hello"),
                user=USER)
        assert exc.value.status_code == 409
        out = await server.reopen_support_ticket(ticket["id"], user=USER)
        assert out["status"] == "waiting_support"

    run(scenario())


def test_prefs_global_quiet_email(db):
    async def scenario():
        await db.users.insert_one(dict(USER))
        update = await server._apply_notification_prefs(
            server.NotificationPrefsIn(
                notifications_enabled=False, quiet_start=23,
                quiet_end=7, channels={"email": False}), USER)
        assert update["notifications_enabled"] is False
        row = await db.users.find_one({"id": "u1"})
        payload = server._notification_prefs_payload(row)
        assert payload["notifications_enabled"] is False
        assert payload["quiet_start"] == 23
        assert payload["quiet_end"] == 7
        assert payload["email_notifications"] is False
        assert payload["email_configured"] is False
        with pytest.raises(HTTPException):
            await server._apply_notification_prefs(
                server.NotificationPrefsIn(quiet_start=24), USER)

    run(scenario())


def test_quiet_hour_wrap_and_country_tz():
    prefs = {"quiet_start": 23, "quiet_end": 7}
    # 22:30 UTC = 00:30 next day in Cairo (UTC+2) -> quiet
    moment = datetime(2026, 12, 30, 22, 30, tzinfo=timezone.utc)
    assert push_service.is_quiet_hour(prefs, "EG", moment) is True
    # 10:00 UTC = 12:00 Cairo -> not quiet
    moment = datetime(2026, 12, 30, 10, 0, tzinfo=timezone.utc)
    assert push_service.is_quiet_hour(prefs, "EG", moment) is False
    assert push_service.is_quiet_hour({}, "EG", moment) is False
    assert push_service.is_quiet_hour(
        {"quiet_start": 7, "quiet_end": 7}, "EG", moment) is False


def test_support_templates_all_locales():
    for kind in ("support_reply", "support_ticket_new",
                 "support_ticket_escalated", "support_ticket_assigned",
                 "support_user_reply", "account_ban_appeal_new",
                 "account_ban_appeal_decided", "account_banned"):
        for locale in ("ar", "en", "ur", "hi", "bn", "fr"):
            title, body = notification_i18n.render(
                kind, locale, subject="x", text="y", decision="d")
            assert title and body, (kind, locale)
