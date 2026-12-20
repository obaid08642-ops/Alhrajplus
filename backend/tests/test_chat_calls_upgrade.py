"""Axis-5 chat/calls upgrade: edit window, privacy, pin/archive/mute,
starred, in-conversation search, call-quality classification."""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import chat_upgrade as up
import server


def run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def db(monkeypatch):
    database = AsyncMongoMockClient()["taxis5"]
    monkeypatch.setattr(server, "db", database)
    return database


def user(uid, cc="SA", **kw):
    return {"id": uid, "country_code": cc, "role": "user", "name": uid, **kw}


# Real now: endpoint seeds must stay inside the edit window
# (a fixed date was a time bomb once the clock passed it).
NOW = datetime.now(timezone.utc)


# ------------------------------------------------------------- pure ---
def test_edit_window_rules():
    msg = {"sender_id": "a", "text": "hi",
           "ts": (NOW - timedelta(minutes=14)).isoformat()}
    assert up.edit_allowed(msg, "a", NOW) == (True, "")
    assert up.edit_allowed(msg, "b", NOW)[1] == "not_sender"
    old = {**msg, "ts": (NOW - timedelta(minutes=16)).isoformat()}
    assert up.edit_allowed(old, "a", NOW)[1] == "window_expired"
    assert up.edit_allowed({**msg, "deleted": True}, "a", NOW)[1] == "deleted"
    assert up.edit_allowed({**msg, "text": None}, "a", NOW)[1] == "no_text"


def test_privacy_normalize_never_widens():
    assert up.normalize_privacy(None) == up.DEFAULT_PRIVACY
    assert up.normalize_privacy({"last_seen": "bogus", "online": "yes"}) \
        == up.DEFAULT_PRIVACY
    p = up.normalize_privacy({"last_seen": "nobody", "read_receipts": False})
    assert p["last_seen"] == "nobody" and p["read_receipts"] is False
    assert p["online"] is True  # untouched keys keep defaults


def test_presence_view_matrix():
    d = up.DEFAULT_PRIVACY
    assert up.presence_view(d, is_self=False, is_partner=True) == \
        {"online": True, "last_seen": "exact"}
    assert up.presence_view(d, is_self=False, is_partner=False) == \
        {"online": False, "last_seen": "day"}
    nobody = {**d, "last_seen": "nobody"}
    assert up.presence_view(nobody, is_self=False, is_partner=True) == \
        {"online": False, "last_seen": "none"}
    everyone = {**d, "last_seen": "everyone"}
    assert up.presence_view(everyone, is_self=False,
                            is_partner=False)["last_seen"] == "exact"
    hidden_online = {**d, "online": False}
    assert up.presence_view(hidden_online, is_self=False,
                            is_partner=True)["online"] is False
    assert up.presence_view(nobody, is_self=True, is_partner=False) == \
        {"online": True, "last_seen": "exact"}
    assert up.presence_broadcast_allowed(d) is True
    assert up.presence_broadcast_allowed(hidden_online) is False
    assert up.presence_broadcast_allowed(nobody) is False


def test_receipts_reciprocal_and_typing():
    on, off = up.DEFAULT_PRIVACY, {**up.DEFAULT_PRIVACY,
                                   "read_receipts": False}
    assert up.receipts_visible(on, on) is True
    assert up.receipts_visible(off, on) is False
    assert up.receipts_visible(on, off) is False
    assert up.typing_visible({**on, "typing": False}) is False


def test_convo_state_pin_archive_mute_expiry():
    convo = {"pinned_for": [], "archived_for": [], "muted_for": [],
             "muted_until": {}}
    out = up.apply_convo_state(
        convo, "a", {"pinned": True, "muted": True, "mute_hours": 8}, NOW)
    convo.update(out)
    assert up.convo_state_for(convo, "a", NOW) == \
        {"pinned": True, "archived": False, "muted": True}
    assert up.is_muted(convo, "a", NOW + timedelta(hours=9)) is False
    assert up.convo_state_for(convo, "b", NOW)["muted"] is False
    out = up.apply_convo_state(convo, "a", {"muted": False}, NOW)
    convo.update(out)
    assert up.is_muted(convo, "a", NOW) is False
    assert convo["muted_until"] == {}
    assert up.apply_convo_state(convo, "a", {"bogus": True}, NOW) == {}
    ordered = up.sort_conversations(
        [{"id": "x", "last_ts": "2026-12-12T10:00", "pinned_for": []},
         {"id": "y", "last_ts": "2026-12-01T10:00", "pinned_for": ["a"]}],
        "a")
    assert [c["id"] for c in ordered] == ["y", "x"]


def test_star_toggle_and_search_pattern():
    assert up.toggle_star([], "a") == (["a"], True)
    assert up.toggle_star(["a", "b"], "a") == (["b"], False)
    assert up.search_pattern("a") is None
    assert up.search_pattern("  سعر  ") == "سعر"
    assert up.search_pattern("a.b*") == r"a\.b\*"


def test_call_quality_thresholds():
    assert up.classify_call_quality(None, None, None) == "good"
    assert up.classify_call_quality(1, 10, 100) == "good"
    assert up.classify_call_quality(4, 10, 100) == "fair"
    assert up.classify_call_quality(1, 50, 100) == "fair"
    assert up.classify_call_quality(9, 10, 100) == "poor"
    assert up.classify_call_quality(1, 10, 700) == "poor"


def test_chat_upgrade_malformed_inputs_never_crash_or_widen():
    # Future-dated message must not stay editable past the window.
    future = {"sender_id": "a", "text": "hi",
              "ts": (NOW + timedelta(days=3650)).isoformat()}
    assert up.edit_allowed(future, "a", NOW)[1] == "window_expired"
    assert up.edit_allowed({**future, "text": 123,
                            "ts": NOW.isoformat()}, "a", NOW)[1] == "no_text"
    # Huge / NaN WebRTC counters classify instead of raising.
    assert up.classify_call_quality(10 ** 400, None, None) == "poor"
    assert up.classify_call_quality(float("nan"), None, None) == "good"
    # A stray string is not a member list (no substring mute/pin/star).
    assert up.is_muted({"muted_for": "a2", "muted_until": {}}, "a", NOW) \
        is False
    assert up.convo_state_for({"pinned_for": "a2"}, "a", NOW)["pinned"] \
        is False
    assert up.toggle_star("a2", "a") == (["a"], True)
    # Malformed muted_until / convo / last_ts / query never raise.
    assert up.is_muted({"muted_for": ["a"], "muted_until": ["x"]},
                       "a", NOW) is True
    out = up.apply_convo_state({"muted_until": "abc"}, "a",
                               {"muted": True}, NOW)
    assert out["muted_for"] == ["a"] and out["muted_until"] == {}
    assert up.apply_convo_state(None, "a", {"pinned": True}, NOW) == \
        {"pinned_for": ["a"]}
    ordered = up.sort_conversations(
        [{"id": "x", "last_ts": 123}, {"id": "y", "last_ts": "2026"}],
        "a")
    assert [c["id"] for c in ordered] == ["y", "x"]
    assert up.search_pattern(123) is None


# --------------------------------------------------------- endpoints ---
async def _seed(db):
    await db.users.insert_many([
        {"id": "a", "country_code": "SA", "name": "A"},
        {"id": "b", "country_code": "SA", "name": "B"}])
    await db.conversations.insert_one({
        "id": "a_b", "participants": ["a", "b"], "country_code": "SA",
        "last_message": "السعر نهائي", "last_ts": NOW.isoformat()})
    await db.messages.insert_many([
        {"id": "m1", "convo_id": "a_b", "sender_id": "a",
         "receiver_id": "b", "text": "السعر نهائي", "ts": NOW.isoformat(),
         "read": True, "read_at": NOW.isoformat()},
        {"id": "m2", "convo_id": "a_b", "sender_id": "b",
         "receiver_id": "a", "text": "تمام، شكرًا",
         "reply_to": {"id": "m1", "text": "السعر نهائي"},
         "ts": NOW.isoformat(), "read": False}])


def test_edit_endpoint_updates_snapshots_and_preview(db):
    async def scenario():
        await _seed(db)
        out = await server.edit_chat_message(
            "m1", server.ChatEditIn(text="السعر قابل للتفاوض"), user("a"))
        reply = await db.messages.find_one({"id": "m2"})
        convo = await db.conversations.find_one({"id": "a_b"})
        with pytest.raises(HTTPException) as exc:
            await server.edit_chat_message(
                "m1", server.ChatEditIn(text="x"), user("b"))
        return out, reply, convo, exc.value.status_code
    out, reply, convo, code = run(scenario())
    assert out["text"] == "السعر قابل للتفاوض" and out["edited_at"]
    assert out["edit_count"] == 1
    assert reply["reply_to"]["text"] == "السعر قابل للتفاوض"
    assert convo["last_message"] == "السعر قابل للتفاوض"
    assert code == 403


def test_star_search_state_privacy_endpoints(db):
    async def scenario():
        await _seed(db)
        star = await server.star_chat_message("m1", user("b"))
        starred = await server.list_starred_messages(user("b"))
        found = await server.search_chat_messages("a_b", "السعر", user("a"))
        state = await server.set_convo_state(
            "a_b", server.ConvoStateIn(pinned=True, archived=True), user("a"))
        main = await server.list_conversations(0, user("a"))
        archived = await server.list_conversations(1, user("a"))
        privacy = await server.set_chat_privacy(
            server.ChatPrivacyIn(last_seen="nobody", read_receipts=False),
            user("b"))
        presence = await server.get_presence("b", user("a"))
        history = await server.get_messages("a_b", user=user("a"))
        with pytest.raises(HTTPException):
            await server.search_chat_messages("a_b", "س", user("a"))
        with pytest.raises(HTTPException):
            await server.set_convo_state(
                "a_b", server.ConvoStateIn(pinned=True), user("zzz"))
        return star, starred, found, state, main, archived, privacy, \
            presence, history
    star, starred, found, state, main, archived, privacy, presence, \
        history = run(scenario())
    assert star["starred"] is True
    assert [m["id"] for m in starred] == ["m1"]
    assert starred[0]["starred_by"] == ["b"]
    assert found["count"] == 1
    assert state["pinned"] is True and state["archived"] is True
    assert main == [] and archived[0]["pinned"] is True
    assert "pinned_for" not in archived[0]
    assert privacy["last_seen"] == "nobody"
    assert presence == {"user_id": "b", "online": False, "last_seen": None}
    # b disabled receipts -> a no longer sees read state on own message
    own = next(m for m in history if m["id"] == "m1")
    assert own["read"] is False and own["read_at"] is None


def test_ice_restart_renegotiation_from_connected(db):
    async def scenario():
        await _seed(db)
        await db.call_sessions.insert_one({
            "id": "call_axis5test1", "convo_id": "a_b", "caller_id": "a",
            "callee_id": "b", "country_code": "SA", "status": "connected",
            "accepted_at": NOW.isoformat(), "pending_signals": []})
        offer = await server._authorize_call_signal(
            "a", "b", "a_b", "call_axis5test1", "call_offer")
        answer = await server._authorize_call_signal(
            "b", "a", "a_b", "call_axis5test1", "call_answer")
        wrong_way = await server._authorize_call_signal(
            "b", "a", "a_b", "call_axis5test1", "call_offer")
        row = await db.call_sessions.find_one({"id": "call_axis5test1"})
        return offer, answer, wrong_way, row
    offer, answer, wrong_way, row = run(scenario())
    assert offer and answer and wrong_way is None
    assert row["status"] == "connected"
    assert row["accepted_at"] == NOW.isoformat()  # not rewound


def test_forwarded_from_is_server_normalized_not_client_forged(db):
    """Phase 3: forwarded_from used to persist verbatim (forged origin
    name / arbitrary dict). Server now derives the name from the
    original sender and requires the forwarder to be a participant
    who can still see the source message."""
    async def scenario():
        for uid, name in (("a", "Alice"), ("b", "Bob"), ("c", "Carol")):
            await db.users.insert_one(
                {"id": uid, "name": name, "country_code": "SA"})
        await db.messages.insert_one({
            "id": "m-orig", "convo_id": "a_c", "sender_id": "c",
            "receiver_id": "a", "text": "hello", "deleted": False,
            "ts": NOW.isoformat()})
        await db.messages.insert_one({
            "id": "m-stranger", "convo_id": "b_c", "sender_id": "c",
            "receiver_id": "b", "text": "secret", "deleted": False,
            "ts": NOW.isoformat()})
        await db.messages.insert_one({
            "id": "m-hidden", "convo_id": "a_c", "sender_id": "c",
            "receiver_id": "a", "text": "gone", "deleted": False,
            "hidden_for": ["a"], "ts": NOW.isoformat()})
        sent = await server.send_message(server.ChatMessageIn(
            receiver_id="b", text="hello",
            forwarded_from={"name": "FORGED ADMIN", "message_id": "m-orig",
                            "junk": {"x": 1}}), user("a", name="Alice"))
        errors = []
        for mid in ("m-stranger", "m-hidden", "m-missing"):
            try:
                await server.send_message(server.ChatMessageIn(
                    receiver_id="b", text="hello",
                    forwarded_from={"message_id": mid}),
                    user("a", name="Alice"))
                errors.append(None)
            except HTTPException as exc:
                errors.append(exc.status_code)
        stored = await db.messages.find_one({"id": sent["id"]})
        return sent, stored, errors
    sent, stored, errors = run(scenario())
    assert sent["forwarded_from"] == {"name": "Carol",
                                      "message_id": "m-orig"}
    assert stored["forwarded_from"] == sent["forwarded_from"]
    assert errors == [404, 404, 404]
