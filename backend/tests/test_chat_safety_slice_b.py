"""Slice B (competitor gap batch 1): chat scam warnings + safety
centre.

Locks: server-side detection of the five scam patterns on message
send (payment/delivery links, QR, OTP/code request, advance
transfer, early WhatsApp move) as warning flags on the message and
conversation payloads. Task B superseded warn-only for links /
phone numbers / OTP codes (hard block, see
test_task_b_safety_notifications_fraud.py); QR/advance/early
off-platform mentions still warn without blocking. Benign text
and late WhatsApp mentions stay unflagged, delete scrubs flags, and
the safety centre is served as a static page (ar+en) + sitemap URL.
"""
import asyncio

import pytest
from mongomock_motor import AsyncMongoMockClient

import chat_safety
import server


def run(coro):
    return asyncio.run(coro)


def codes(text, prior=0):
    return chat_safety.warning_codes(
        chat_safety.detect_chat_safety_warnings(
            text, prior_message_count=prior))


# ------------------------------------------------------------- unit
def test_detects_each_scam_pattern():
    assert codes("ادفع من رابط الدفع https://pay-example.com/checkout") \
        == ["payment_link"]
    assert codes("رابط التوصيل bit.ly/abc123 ادخل بياناتك") \
        == ["payment_link"]
    assert codes("امسح رمز QR هذا") == ["qr_code"]
    assert codes("ارسل لي رمز التحقق اللي وصلك") == ["otp_code"]
    assert codes("send me the OTP code") == ["otp_code"]
    assert codes("حوّل لي عربون 500 قبل الاستلام") == ["advance_payment"]
    assert codes("transfer the deposit first please") \
        == ["advance_payment"]
    assert codes("كلمني واتساب أحسن") == ["off_platform_early"]
    assert codes("wa.me/966500000000") == ["off_platform_early"]


def test_obfuscated_links_and_combined_flags():
    assert codes("pay . example . com ادفع هنا") == ["payment_link"]
    assert codes("hxxps://delivery-track.xyz تتبع الشحنة") \
        == ["payment_link"]
    both = codes("امسح رمز QR وارسل رمز التحقق")
    assert both == ["qr_code", "otp_code"]


def test_invisible_characters_do_not_evade_detection():
    # One zero-width / bidi / format character inside a keyword
    # renders identically to the reader; it must not evade the
    # warning (the hard OTP block delegates ask-detection here).
    for ch in ("\u200b", "\u200c", "\u200d", "\u200e", "\u202e",
               "\u2060", "\u00ad", "\u061c", "\ufeff"):
        assert codes(f"send me the o{ch}tp code") == ["otp_code"]
    assert codes("ارسل رم\u200bز التحق\u200bق") == ["otp_code"]
    assert codes("ادفع عرب\u200bون قبل الاستلام") \
        == ["advance_payment"]
    # Anti-scam advice and benign text stay unflagged.
    assert codes("لا تشارك رمز التحقق مع أحد") == []
    assert codes("السعر 5000 ريال، نقابل بكره؟") == []


def test_benign_text_not_flagged():
    assert codes("السعر 500 وقابل للتفاوض، نقابل بكره؟") == []
    assert codes("كم السعر النهائي مع التوصيل؟") == []
    # A bare non-payment link is not a payment-link warning.
    assert codes("شوف الإعلان https://example.com/listing/5") == []
    assert codes("") == []
    assert codes(None) == []


def test_whatsapp_only_flagged_early():
    assert codes("كلمني واتساب", prior=chat_safety.EARLY_MESSAGE_LIMIT) \
        == ["off_platform_early"]
    assert codes("كلمني واتساب",
                 prior=chat_safety.EARLY_MESSAGE_LIMIT + 1) == []


def test_severity_and_merge():
    warnings = chat_safety.detect_chat_safety_warnings(
        "ارسل رمز التحقق وامسح رمز QR")
    assert {w["code"]: w["severity"] for w in warnings} == {
        "qr_code": "medium", "otp_code": "high"}
    merged = chat_safety.merge_conversation_warnings(
        [{"code": "qr_code", "severity": "medium"},
         {"code": "bogus", "severity": "low"}], warnings)
    assert chat_safety.warning_codes(merged) == ["qr_code", "otp_code"]


# ------------------------------------------------------- integration
@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["chat_safety_b"]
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


async def seed(db):
    await db.users.insert_many([
        {"id": "me", "country_code": "SA", "name": "Me"},
        {"id": "other", "country_code": "SA", "name": "Other"},
    ])


def test_send_flags_message_and_conversation_never_blocks(db):
    # Task B: link/OTP in that text now hard-blocks (covered in the
    # Task B suite); warn-only patterns still deliver with flags.
    mock, hub = db

    async def scenario():
        await seed(mock)
        msg = await server.send_message(server.ChatMessageIn(
            receiver_id="me",
            text="حوّل لي عربون 500 قبل الاستلام وامسح رمز QR"), user=OTHER)
        # Message delivered intact, flags attached.
        assert msg["text"].startswith("حوّل لي عربون")
        assert msg["safety_warning_codes"] == [
            "qr_code", "advance_payment"]
        assert {w["code"] for w in msg["safety_warnings"]} == {
            "qr_code", "advance_payment"}
        stored = await mock.messages.find_one({"id": msg["id"]})
        assert stored["safety_warning_codes"] == \
            msg["safety_warning_codes"]
        # WS payload to the receiver carries the same flags.
        ws = [e for uid, e in hub.events
              if uid == "me" and e.get("type") == "message"]
        assert ws and ws[0]["data"]["safety_warning_codes"] == \
            msg["safety_warning_codes"]
        # Conversation payload aggregates the flags.
        convos = await server.list_conversations(user=ME)
        assert len(convos) == 1
        assert convos[0]["safety_warning_codes"] == [
            "qr_code", "advance_payment"]
        assert convos[0]["safety_warning_count"] == 2
        assert convos[0]["last_safety_warning_at"]
        # History read carries them too.
        history = await server.get_messages(msg["convo_id"], user=ME)
        assert history[0]["safety_warning_codes"] == \
            msg["safety_warning_codes"]
        return msg

    run(scenario())


def test_benign_and_late_whatsapp_unflagged(db):
    mock, _hub = db

    async def scenario():
        await seed(mock)
        msg = await server.send_message(server.ChatMessageIn(
            receiver_id="other", text="مرحبا، هل السيارة متاحة؟"),
            user=ME)
        assert msg["safety_warnings"] == []
        assert msg["safety_warning_codes"] == []
        convo = await mock.conversations.find_one({"id": msg["convo_id"]})
        assert "safety_warnings" not in convo
        # Fill the thread past the early limit, then WhatsApp is fine.
        for i in range(chat_safety.EARLY_MESSAGE_LIMIT + 1):
            await server.send_message(server.ChatMessageIn(
                receiver_id="me", text=f"تفاصيل إضافية {i}"), user=OTHER)
        late = await server.send_message(server.ChatMessageIn(
            receiver_id="me", text="كلمني واتساب للتنسيق"), user=OTHER)
        assert late["safety_warning_codes"] == []

    run(scenario())


def test_early_whatsapp_flagged_then_delete_scrubs(db):
    mock, _hub = db

    async def scenario():
        await seed(mock)
        msg = await server.send_message(server.ChatMessageIn(
            receiver_id="me", text="كلمني واتساب بسرعة"), user=OTHER)
        assert msg["safety_warning_codes"] == ["off_platform_early"]
        await server.delete_chat_message(msg["id"], user=OTHER)
        stored = await mock.messages.find_one({"id": msg["id"]})
        assert stored["deleted"] is True
        assert stored["safety_warnings"] == []
        assert stored["safety_warning_codes"] == []

    run(scenario())


def test_safety_centre_static_page_and_sitemap():
    async def scenario():
        ar = await server.get_static_page("safety", lang="ar")
        en = await server.get_static_page("safety", lang="en")
        import json
        ar_body = json.loads(ar.body)
        en_body = json.loads(en.body)
        assert ar_body["title"] == "مركز السلامة"
        assert "لا ترسل مالاً مقدماً" in ar_body["body"]
        assert "ملاحظات حسب الدولة" in ar_body["body"]
        assert "مصر" in ar_body["body"]
        assert en_body["title"] == "Safety Centre"
        assert "Never send money in advance" in en_body["body"]

    run(scenario())
    paths = [p for p, _prio, _freq in server._sitemap_static_pages()]
    assert "/safety" in paths
