"""Task B: chat hard-block + safety copy + admin fraud + notifications.

Covers: block detection (links/phones/OTP, obfuscation, own-link
allowlist, benign prices/advice), REST send/edit enforcement with
appeal flow, fraud scoring/queue/trace privacy + reason/audit
fail-closed, marketing opt-out/caps, broadcast person target +
opt-out, publish prompt / periodic digest sweeps, safety legal copy.
"""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import chat_blocking
import fraud_detection
import notification_engine
import safety_copy
import server


def run(coro):
    return asyncio.run(coro)


# ---------------------------------------------------------- blocking
@pytest.mark.parametrize("text,codes", [
    ("شوف https://pay-x.com/checkout", ["external_link"]),
    ("رابطي bit.ly/abc123", ["external_link"]),
    ("pay . example . com ادفع", ["external_link"]),
    ("hxxps://delivery-track.xyz", ["external_link"]),
    ("wa.me/966551234567", ["external_link", "phone_number"]),
    ("ايميلي ahmed@gmail.com", ["external_link"]),
    ("كلمني 0551234567", ["phone_number"]),
    ("رقمي +966 55 123 4567", ["phone_number"]),
    ("٠٥٥١٢٣٤٥٦٧", ["phone_number"]),
    ("01012345678", ["phone_number"]),
    ("خمسه خمسه واحد اثنين ثلاثه اربعه خمسه سته سبعه",
     ["phone_number"]),
    ("الكود 123456", ["otp_code"]),
    ("ارسل لي رمز التحقق اللي وصلك", ["otp_code"]),
    ("send me the OTP code", ["otp_code"]),
    ("لا تشارك الرمز 123456 مع أحد", ["otp_code"]),
])
def test_blocks(text, codes):
    verdict = chat_blocking.check_chat_block(text)
    assert verdict["blocked"] is True
    assert verdict["codes"] == codes
    assert verdict["reasons"]["ar"] and verdict["reasons"]["en"]


@pytest.mark.parametrize("text", [
    "مرحبا، هل السيارة متاحة؟ السعر 5000 وقابل للتفاوض",
    "استفسار عن سيارة\nhttps://www.alhraj.online/listing/abc-123",
    "شوف إعلاني /listing/xyz",
    "لا تشارك رمز التحقق مع أحد أبداً",
    "never share your OTP with anyone",
    "نقابل 2026-12-12 الساعة 12:30",
    "موديل 2024 ماشي 85000 كم، الصورة photo.jpg",
    "حوّل لي موقعك أو الصور",
    "",
    None,
])
def test_benign_not_blocked(text):
    assert chat_blocking.check_chat_block(text)["blocked"] is False


def test_own_custom_host_allowlisted():
    verdict = chat_blocking.check_chat_block(
        "https://myshop.example/listing/1",
        allowed_hosts=["myshop.example"])
    assert verdict["blocked"] is False
    verdict = chat_blocking.check_chat_block(
        "https://evil-myshop.example/listing/1",
        allowed_hosts=["myshop.example"])
    assert verdict["blocked"] is True


def test_unicode_dot_external_links_blocked():
    # U+3002/U+FF61 are IDNA label separators: browsers resolve
    # these as real external hosts, so they must hard-block exactly
    # like their ASCII-dot forms.
    for text in ("ادفع هنا evil。com/pay", "pay｡example｡com",
                 "t。me/scam", "ايميلي ahmed@gmail。com"):
        verdict = chat_blocking.check_chat_block(text)
        assert verdict["blocked"] is True, text
        assert verdict["codes"] == ["external_link"], text
    # Own-platform host written with unicode dots still allowlists,
    # and the character as plain punctuation never blocks.
    assert chat_blocking.check_chat_block(
        "استفسار عن سيارة\nhttps://www。alhraj。online/listing/abc-123"
    )["blocked"] is False
    assert chat_blocking.check_chat_block(
        "تمام。شكرا لك")["blocked"] is False


# ---------------------------------------------------------- fixtures
@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["task_b"]
    monkeypatch.setattr(server, "db", mock)

    class Hub:
        def __init__(self):
            self.events = []

        async def send_to_user(self, user_id, event):
            self.events.append((user_id, event))
            return 1

    hub = Hub()
    monkeypatch.setattr(server, "_chat_hub", hub)
    return mock, hub


ME = {"id": "me", "role": "user", "country_code": "SA", "name": "Me"}
OTHER = {"id": "other", "role": "user", "country_code": "SA",
         "name": "Other"}
ADMIN = {"id": "adm", "role": "admin", "country_code": "SA",
         "name": "Admin"}


async def seed_users(mock):
    await mock.users.insert_many([
        {"id": "me", "country_code": "SA", "name": "Me"},
        {"id": "other", "country_code": "SA", "name": "Other"},
        {"id": "adm", "country_code": "SA", "name": "Admin",
         "role": "admin"},
    ])


def test_rest_send_blocks_and_records_metadata_only(db):
    mock, hub = db

    async def scenario():
        await seed_users(mock)
        with pytest.raises(HTTPException) as exc:
            await server.send_message(server.ChatMessageIn(
                receiver_id="me", text="كلمني 0551234567"), user=OTHER)
        assert exc.value.status_code == 422
        detail = exc.value.detail
        assert detail["code"] == "chat_message_blocked"
        assert detail["blocked_codes"] == ["phone_number"]
        assert detail["edit_and_resend"] is True
        assert detail["appeal_path"] == "/chat/safety/appeal"
        # Nothing persisted or fanned out.
        assert await mock.messages.count_documents({}) == 0
        assert hub.events == []
        events = await mock.chat_block_events.find({}).to_list(10)
        assert len(events) == 1
        assert events[0]["codes"] == ["phone_number"]
        assert "0551234567" not in str(events[0])  # hash only

    run(scenario())


def test_appeal_flow_admin_approve_allowlists_exact_text(db):
    mock, _hub = db

    async def scenario():
        await seed_users(mock)
        text = "شوف هذا الموقع example.com/listing/5"
        out = await server.chat_block_appeal(
            server.ChatBlockAppealIn(text=text, receiver_id="me"),
            user=OTHER)
        assert out["appeal_needed"] is True and out["status"] == "open"
        # Still blocked before decision.
        with pytest.raises(HTTPException):
            await server.send_message(server.ChatMessageIn(
                receiver_id="me", text=text), user=OTHER)
        decided = await server.admin_fraud_appeal_decide(
            out["appeal_id"],
            server.FraudAppealDecideIn(
                decision="approved",
                reason="false positive: own shop listing"),
            user=ADMIN)
        assert decided["status"] == "approved"
        msg = await server.send_message(server.ChatMessageIn(
            receiver_id="me", text=text), user=OTHER)
        assert msg["text"] == text
        # A different blocked text still blocks.
        with pytest.raises(HTTPException):
            await server.send_message(server.ChatMessageIn(
                receiver_id="me", text="example.com/other"), user=OTHER)
        # Appeal on benign text needs no appeal.
        benign = await server.chat_block_appeal(
            server.ChatBlockAppealIn(text="مرحبا"), user=OTHER)
        assert benign["appeal_needed"] is False

    run(scenario())


def test_edit_blocks(db):
    mock, _hub = db

    async def scenario():
        await seed_users(mock)
        msg = await server.send_message(server.ChatMessageIn(
            receiver_id="me", text="مرحبا"), user=OTHER)
        with pytest.raises(HTTPException) as exc:
            await server.edit_chat_message(
                msg["id"],
                server.ChatEditIn(text="رقمي 0551234567"), user=OTHER)
        assert exc.value.status_code == 422
        stored = await mock.messages.find_one({"id": msg["id"]})
        assert stored["text"] == "مرحبا"

    run(scenario())


# ---------------------------------------------------------- safety copy
def test_safety_copy_legal_position_all_languages():
    for lang in safety_copy.LANGUAGES:
        text = safety_copy.NOTICE[lang]
        assert text and len(text) > 80
    assert "وسيط" in safety_copy.NOTICE["ar"]
    assert "intermediary" in safety_copy.NOTICE["en"]
    assert "not responsible" in safety_copy.LEGAL["en"]
    assert "لا تتحمّل المنصة مسؤولية" in safety_copy.LEGAL["ar"]


def test_safety_centre_carries_legal_section():
    async def scenario():
        import json
        ar = json.loads((await server.get_static_page(
            "safety", lang="ar")).body)
        en = json.loads((await server.get_static_page(
            "safety", lang="en")).body)
        assert "دور المنصة وحدود مسؤوليتها" in ar["body"]
        assert "limits of its responsibility" in en["body"]
        tips = server._trust_core.safety_tips_payload("SA") \
            if hasattr(server, "_trust_core") else None
        return tips

    run(scenario())


# ---------------------------------------------------------- fraud
def test_fraud_scoring_explainable_and_capped():
    scored = fraud_detection.score_signals({
        "chat_block_attempts": 10, "reports_against": 2,
        "rejected_listings": 1})
    assert scored["score"] == 30 + 16 + 5
    assert scored["level"] == "high"
    assert {b["code"] for b in scored["breakdown"]} == {
        "chat_block_attempts", "reports_against", "rejected_listings"}
    assert fraud_detection.score_signals({})["score"] == 0


def test_fraud_queue_and_trace_privacy(db):
    mock, _hub = db

    async def scenario():
        await seed_users(mock)
        now = datetime.now(timezone.utc).isoformat()
        for i in range(3):
            await mock.chat_block_events.insert_one({
                "id": f"e{i}", "sender_id": "other",
                "receiver_id": "me", "country_code": "SA",
                "codes": ["external_link"], "text_hash": "x",
                "ts": now})
        await mock.messages.insert_one({
            "id": "m1", "convo_id": "me_other", "sender_id": "other",
            "receiver_id": "me", "text": "SECRET BODY",
            "country_code": "SA", "ts": now,
            "safety_warning_codes": ["advance_payment"]})
        await mock.listings.insert_one({
            "id": "l1", "user_id": "other", "title": "Car",
            "status": "active", "country_code": "SA",
            "created_at": now})
        queue = await server.admin_fraud_alerts(
            reason="weekly fraud review", user=ADMIN)
        assert queue["total"] == 1
        assert queue["items"][0]["user_id"] == "other"
        assert queue["items"][0]["score"] >= 25
        trace = await server.admin_fraud_trace(
            "other", reason="investigating report 42", user=ADMIN)
        assert "SECRET BODY" not in str(trace)
        assert trace["chat_metadata"][0]["safety_warning_codes"] == [
            "advance_payment"]
        assert trace["listings"][0]["title"] == "Car"
        logs = await mock.admin_logs.find({}).to_list(10)
        actions = {row["action"] for row in logs}
        assert {"fraud_alerts_view", "fraud_trace_view"} <= actions
        assert all(row["meta"].get("reason") for row in logs)

    run(scenario())


def test_fraud_reason_required_and_audit_fail_closed(db, monkeypatch):
    mock, _hub = db

    async def scenario():
        await seed_users(mock)
        with pytest.raises(HTTPException) as exc:
            await server.admin_fraud_trace(
                "other", reason="", user=ADMIN)
        assert exc.value.status_code == 422

        async def broken_log(*a, **k):
            return False

        monkeypatch.setattr(server, "_admin_log", broken_log)
        with pytest.raises(HTTPException) as exc:
            await server.admin_fraud_trace(
                "other", reason="valid reason here", user=ADMIN)
        assert exc.value.status_code == 503

    run(scenario())


# ---------------------------------------------------------- notifications
def test_marketing_gate_optout_and_caps(db):
    mock, _hub = db

    async def scenario():
        await mock.users.insert_many([
            {"id": "optout", "country_code": "SA",
             "notification_prefs": {"broadcasts": False}},
            {"id": "capped", "country_code": "SA"},
            {"id": "ok", "country_code": "SA"},
        ])
        now = datetime.now(timezone.utc)
        for i in range(2):
            await mock.notifications.insert_one({
                "id": f"n{i}", "user_id": "capped",
                "type": "reengage", "ts": now.isoformat()})
        assert await notification_engine.marketing_gate(
            mock, "optout", "reengage", now=now) == "opted_out"
        assert await notification_engine.marketing_gate(
            mock, "capped", "publish_prompt", now=now) == "daily_cap"
        assert await notification_engine.marketing_gate(
            mock, "ok", "publish_prompt", now=now) == ""
        # Event notices are never marketing-gated.
        assert await notification_engine.marketing_gate(
            mock, "optout", "new_message", now=now) == ""
        assert await notification_engine.marketing_gate(
            mock, "optout", "listing_approved", now=now) == ""

    run(scenario())


def test_broadcast_person_target_and_optout(db, monkeypatch):
    mock, _hub = db

    async def scenario():
        await mock.users.insert_many([
            {"id": "p1", "country_code": "SA"},
            {"id": "p2", "country_code": "SA",
             "notification_prefs": {"broadcasts": False}},
            {"id": "eg1", "country_code": "EG"},
        ])

        async def fake_push(*a, **k):
            return {"expo": 0, "web": 0}

        monkeypatch.setattr(server, "_send_push", fake_push)
        out = await server.broadcast_notification(
            server.BroadcastIn(title="Hi there", body="Hello person",
                               target="user", user_id="p1"),
            user=ADMIN)
        assert out["sent"] == 1
        rows = await mock.notifications.find({}).to_list(10)
        assert [r["user_id"] for r in rows] == ["p1"]
        # Opted-out person: nothing inserted, counted as skipped.
        out = await server.broadcast_notification(
            server.BroadcastIn(title="Hi there", body="Hello person",
                               target="user", user_id="p2"),
            user=ADMIN)
        assert out["sent"] == 0 and out["skipped_optout"] == 1
        # Country isolation on person target.
        out = await server.broadcast_notification(
            server.BroadcastIn(title="Hi there", body="Hello person",
                               target="user", user_id="eg1",
                               country_code="SA"),
            user=ADMIN)
        assert out["sent"] == 0
        # Underspecified person target fails closed.
        with pytest.raises(HTTPException):
            await server.broadcast_notification(
                server.BroadcastIn(title="Hi there",
                                   body="Hello person", target="user"),
                user=ADMIN)

    run(scenario())


def test_publish_prompt_and_digest_sweeps(db):
    mock, _hub = db
    sent = []

    async def fake_send(uid, **kw):
        sent.append((uid, kw))
        return True

    async def scenario():
        now = datetime.now(timezone.utc)
        old = (now - timedelta(days=30)).isoformat()
        await mock.users.insert_many([
            {"id": "never", "country_code": "SA", "created_at": old},
            {"id": "seller", "country_code": "SA", "created_at": old},
            {"id": "egseller", "country_code": "EG",
             "created_at": old},
        ])
        await mock.listings.insert_many([
            {"id": "l1", "user_id": "seller", "status": "active",
             "country_code": "SA", "created_at": old},
            {"id": "l2", "user_id": "egseller", "status": "active",
             "country_code": "EG", "created_at": old},
        ])
        await mock.favorites.insert_one({
            "user_id": "never", "listing_id": "l1",
            "created_at": now.isoformat()})
        n = await notification_engine.process_publish_prompts(
            mock, fake_send, now=now)
        assert n == 1 and sent[-1][0] == "never"
        assert sent[-1][1]["extra_data"]["country_code"] == "SA"
        sent.clear()
        n = await notification_engine.process_periodic_digest(
            mock, fake_send, now=now)
        # Only the SA seller had own-market activity; EG seller none.
        assert n == 1 and sent[0][0] == "seller"
        assert sent[0][1]["params"]["favorites"] == 1

    run(scenario())


def test_notification_templates_exist_all_languages():
    import notification_i18n
    for template in ("publish_prompt", "periodic_digest",
                     "viewed_bought_found", "reengage",
                     "abandoned_search_query", "new_message",
                     "incoming_call", "comment_new",
                     "listing_approved"):
        for lang in notification_i18n.LANGUAGES:
            title, body = notification_i18n.render(
                template, lang, title="X", favorites=1, offers=2,
                messages=3, query="q", name="n", text="t")
            assert title and body, (template, lang)
