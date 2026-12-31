"""Listing Q&A has its own notification pref (listing_questions),
split out of the shared "comments" key.

Backward-compat rule: until a user stores listing_questions explicitly,
it inherits their comments value — someone who turned comments off
(and with it, Q&A push) must not start receiving Q&A push merely
because the keys were separated. Once set, the two are independent.
"""
import asyncio
import inspect

import pytest

import push_service
import server
from push_service import resolve_notification_pref


# ---------- resolution ----------
@pytest.mark.parametrize("prefs,expected", [
    ({}, True),                                            # nothing set
    (None, True),
    ({"comments": True}, True),
    ({"comments": False}, False),                         # legacy opt-out inherited
    ({"comments": False, "listing_questions": True}, True),   # explicit wins
    ({"comments": True, "listing_questions": False}, False),  # explicit wins
    ({"listing_questions": False}, False),
    ({"listing_questions": True}, True),
    ({"comments": False, "listing_questions": None}, False),  # null = unset
])
def test_listing_questions_resolution(prefs, expected):
    assert resolve_notification_pref(prefs, "listing_questions") is expected


def test_other_prefs_unaffected_by_fallback():
    assert resolve_notification_pref({"listing_questions": False}, "comments") is True
    assert resolve_notification_pref({"comments": False}, "messages") is True
    assert resolve_notification_pref({"messages": False}, "messages") is False


# ---------- push opt-out filtering (the actual gate) ----------
class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    async def to_list(self, length=None):
        return self.rows[:length]


def _matches(doc, flt):
    for key, value in flt.items():
        if key == "$or":
            if not any(_matches(doc, sub) for sub in value):
                return False
        elif key == "id":
            if doc["id"] not in value["$in"]:
                return False
        else:
            cur = doc
            for part in key.split("."):
                cur = cur.get(part) if isinstance(cur, dict) else None
            if cur != value:  # {field: None} matches missing/null, as in Mongo
                return False
    return True


class _Users:
    def __init__(self, rows):
        self.rows = rows

    def find(self, flt, projection=None):
        return _Cursor([{"id": r["id"]} for r in self.rows if _matches(r, flt)])


class _Tokens:
    def find(self, flt, projection=None):
        return _Cursor([])


class _Db:
    def __init__(self, users):
        self.users = _Users(users)
        self.push_tokens = _Tokens()


USERS = [
    {"id": "fresh"},
    {"id": "comments-off", "notification_prefs": {"comments": False}},
    {"id": "qa-on-comments-off",
     "notification_prefs": {"comments": False, "listing_questions": True}},
    {"id": "qa-off", "notification_prefs": {"listing_questions": False}},
]


def _opted_out(pref_key):
    query = push_service._opted_out_query([u["id"] for u in USERS], pref_key)
    return {u["id"] for u in USERS if _matches(u, query)}


def test_opted_out_query_listing_questions():
    assert _opted_out("listing_questions") == {"comments-off", "qa-off"}


def test_opted_out_query_comments_unchanged():
    assert _opted_out("comments") == {"comments-off", "qa-on-comments-off"}


def test_send_push_skips_inherited_opt_out(monkeypatch):
    sent_to = []

    async def fake_expo(tokens, title, body, data, image=None, **kw):
        return 0, []

    async def fake_web(subs, payload, on_gone, **kw):
        return 0

    monkeypatch.setattr(push_service, "_send_expo", fake_expo)
    monkeypatch.setattr(push_service, "_send_web", fake_web)
    db = _Db(USERS)
    orig_find = db.push_tokens.find

    def spy_find(flt, projection=None):
        sent_to.extend(flt["user_id"]["$in"])
        return orig_find(flt, projection)

    db.push_tokens.find = spy_find
    asyncio.run(push_service.send_push_to_users(
        db, [u["id"] for u in USERS], title="t", body="b",
        pref_key="listing_questions"))
    assert set(sent_to) == {"fresh", "qa-on-comments-off"}


# ---------- endpoints ----------
class _UpdateUsers:
    def __init__(self):
        self.updates = []

    async def update_one(self, flt, update):
        self.updates.append((flt, update))


class _EndpointDb:
    def __init__(self):
        self.users = _UpdateUsers()


def test_push_preferences_get_resolves_inheritance():
    user = {"id": "u1", "notification_prefs": {"comments": False}}
    prefs = asyncio.run(server.get_notification_prefs(user=user))
    assert prefs["comments"] is False
    assert prefs["listing_questions"] is False  # inherited, shown honestly

    fresh = asyncio.run(server.get_notification_prefs(user={"id": "u2"}))
    assert fresh["listing_questions"] is True


def test_push_preferences_put_roundtrip(monkeypatch):
    db = _EndpointDb()
    monkeypatch.setattr(server, "db", db)
    body = server.NotificationPrefsIn(listing_questions=True)
    asyncio.run(server.set_notification_prefs(body=body, user={"id": "u1"}))
    assert db.users.updates == [
        ({"id": "u1"}, {"$set": {"notification_prefs.listing_questions": True}})]


def test_notif_settings_get_and_put(monkeypatch):
    user = {"id": "u1", "notification_prefs": {"comments": False}}
    prefs = asyncio.run(server.get_notif_settings(user=user))
    assert prefs["listing_questions"] is False

    db = _EndpointDb()
    monkeypatch.setattr(server, "db", db)
    body = server.NotifPrefsIn(listing_questions=False)
    asyncio.run(server.update_notif_settings(body=body, user={"id": "u1"}))
    assert db.users.updates == [
        ({"id": "u1"}, {"$set": {"notification_prefs.listing_questions": False}})]


def test_notif_settings_comments_toggle_roundtrip(monkeypatch):
    # The mobile settings screen's comments toggle drives this endpoint
    # (web drives /push/preferences); both write the same prefs doc.
    fresh = asyncio.run(server.get_notif_settings(user={"id": "u2"}))
    assert fresh["comments"] is True
    assert fresh["listing_questions"] is True

    db = _EndpointDb()
    monkeypatch.setattr(server, "db", db)
    body = server.NotifPrefsIn(comments=False)
    asyncio.run(server.update_notif_settings(body=body, user={"id": "u1"}))
    assert db.users.updates == [
        ({"id": "u1"}, {"$set": {"notification_prefs.comments": False}})]

    # Turning comments off leaves an explicit listing_questions choice
    # untouched (only the unset case inherits).
    user = {"id": "u1", "notification_prefs":
            {"comments": False, "listing_questions": True}}
    prefs = asyncio.run(server.get_notif_settings(user=user))
    assert prefs["comments"] is False
    assert prefs["listing_questions"] is True


# ---------- Q&A notify call sites use the new key ----------
def test_qa_notify_helpers_use_listing_questions_pref():
    for fn in (server._qa_notify_seller, server._qa_notify_asker):
        src = inspect.getsource(fn)
        assert 'pref_key="listing_questions"' in src
        assert 'pref_key="comments"' not in src


def test_notif_settings_every_returned_key_is_writable(monkeypatch):
    """Regression: NotifPrefsIn lacked messages/watchlist/broadcasts
    (and carried a dead ``chat`` key push never reads), so the mobile
    toggles for those rows PUT successfully but were silently dropped
    by pydantic and never persisted. Every key GET returns must
    round-trip through PUT."""
    fresh = asyncio.run(server.get_notif_settings(user={"id": "u2"}))
    # email_configured is read-only sender status, not a pref.
    assert isinstance(fresh.pop("email_configured"), bool)
    assert set(server.NotifPrefsIn.model_fields) == set(fresh), (
        set(fresh) ^ set(server.NotifPrefsIn.model_fields))

    for key in fresh:
        db = _EndpointDb()
        monkeypatch.setattr(server, "db", db)
        value = ({"email": False} if key == "channels"
                 else 22 if key in ("quiet_start", "quiet_end")
                 else False)
        body = server.NotifPrefsIn(**{key: value})
        result = asyncio.run(
            server.update_notif_settings(body=body, user={"id": "u1"}))
        if key == "channels":
            assert result["prefs"] == {"email_notifications": False}
            path, stored = "notification_prefs.channels.email", False
        elif key == "email_notifications":
            assert result["prefs"] == {key: False}, key
            path, stored = "notification_prefs.channels.email", False
        elif key == "notifications_enabled":
            assert result["prefs"] == {key: False}, key
            path, stored = "notifications_enabled", False
        else:
            assert result["prefs"] == {key: value}, key
            path, stored = f"notification_prefs.{key}", value
        assert db.users.updates == [
            ({"id": "u1"}, {"$set": {path: stored}})], key
