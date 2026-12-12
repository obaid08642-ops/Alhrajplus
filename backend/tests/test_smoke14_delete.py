"""Smoke14-A: user delete families (listing/buy-request/chat/
favorite/alert/watch/draft/comment/question/boost).

Locks: auction-with-bids delete guard, admin-via-user-route MFA +
audit, listing cascade completeness (job applications, buy-request
matches, shares, edit drafts, comment/question reports) with chat
messages preserved, concurrent/repeat delete 404, chat
delete-for-everyone reply/preview scrub + idempotency, conversation
resurrection on new message, zombie-country alert/watch cleanup,
draft 3D-model orphan cleanup, delete rate bucket.
"""
import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

import listing_drafts as drafts
import server


def run(coro):
    return asyncio.run(coro)


def _get(doc, key):
    cur = doc
    for part in key.split("."):
        if not isinstance(cur, dict):
            return None
        cur = cur.get(part)
    return cur


def _match(doc, query):
    for key, val in (query or {}).items():
        if key == "$or":
            if not any(_match(doc, q) for q in val):
                return False
            continue
        actual = _get(doc, key)
        if isinstance(val, dict) and any(k.startswith("$") for k in val):
            for op, operand in val.items():
                if op == "$in":
                    if isinstance(actual, list):
                        if not set(actual) & set(operand):
                            return False
                    elif actual not in operand:
                        return False
                elif op == "$ne" and actual == operand:
                    return False
                elif op == "$gt" and not (actual is not None
                                          and actual > operand):
                    return False
                elif op == "$exists" and (key in doc) != operand:
                    return False
        elif isinstance(actual, list):
            if val not in actual:
                return False
        elif actual != val:
            return False
    return True


def _set(doc, key, value):
    parts = key.split(".")
    cur = doc
    for part in parts[:-1]:
        cur = cur.setdefault(part, {})
    cur[parts[-1]] = value


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, *a, **k):
        return self

    def limit(self, n):
        self.rows = self.rows[:n]
        return self

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows[:length]]

    def __aiter__(self):
        async def gen():
            for r in self.rows:
                yield dict(r)
        return gen()


class _Coll:
    def __init__(self, rows=None):
        self.rows = [dict(r) for r in (rows or [])]

    async def find_one(self, query=None, projection=None, **kw):
        for r in self.rows:
            if _match(r, query):
                return dict(r)
        return None

    def find(self, query=None, projection=None):
        return _Cursor([dict(r) for r in self.rows if _match(r, query)])

    async def insert_one(self, doc):
        self.rows.append(dict(doc))
        return SimpleNamespace(inserted_id=doc.get("id"))

    def _apply(self, r, update):
        for k, v in (update.get("$set") or {}).items():
            _set(r, k, v)
        for k in (update.get("$unset") or {}):
            r.pop(k, None)
        for k, v in (update.get("$inc") or {}).items():
            r[k] = (r.get(k) or 0) + v
        for k, v in (update.get("$addToSet") or {}).items():
            lst = r.setdefault(k, [])
            if v not in lst:
                lst.append(v)
        for k, v in (update.get("$pull") or {}).items():
            vals = v.get("$in") if isinstance(v, dict) else [v]
            r[k] = [x for x in (r.get(k) or []) if x not in vals]

    async def update_one(self, query, update, upsert=False, **kw):
        for r in self.rows:
            if _match(r, query):
                self._apply(r, update)
                return SimpleNamespace(matched_count=1, modified_count=1)
        if upsert:
            doc = {k: v for k, v in query.items()
                   if not isinstance(v, dict)}
            self._apply(doc, update)
            self.rows.append(doc)
            return SimpleNamespace(matched_count=0, modified_count=0,
                                   upserted_id=1)
        return SimpleNamespace(matched_count=0, modified_count=0)

    async def update_many(self, query, update, **kw):
        n = 0
        for r in self.rows:
            if _match(r, query):
                self._apply(r, update)
                n += 1
        return SimpleNamespace(matched_count=n, modified_count=n)

    async def delete_one(self, query):
        for i, r in enumerate(self.rows):
            if _match(r, query):
                del self.rows[i]
                return SimpleNamespace(deleted_count=1)
        return SimpleNamespace(deleted_count=0)

    async def delete_many(self, query):
        before = len(self.rows)
        self.rows = [r for r in self.rows if not _match(r, query)]
        return SimpleNamespace(deleted_count=before - len(self.rows))

    async def count_documents(self, query):
        return sum(1 for r in self.rows if _match(r, query))


OWNER = {"id": "own1", "name": "بائع", "country_code": "SA"}
OTHER = {"id": "oth1", "name": "آخر", "country_code": "SA"}
ADMIN_NO_MFA = {"id": "adm1", "role": "admin", "country_code": "SA",
                "mfa_enabled": False, "mfa_session_verified": False}
ADMIN_MFA = {**ADMIN_NO_MFA, "mfa_enabled": True,
             "mfa_session_verified": True}

_COLLS = ["listings", "bids", "listing_offers", "listing_comments",
          "listing_questions", "listing_likes", "favorites", "watches",
          "recently_viewed", "reports", "price_alerts",
          "job_applications", "buy_request_matches", "listing_shares",
          "listing_drafts", "messages", "conversations", "buy_requests",
          "wanted_listing_matches",
          "admin_logs", "blocks", "users", "notifications"]


@pytest.fixture()
def fake_db(monkeypatch):
    db = SimpleNamespace(**{c: _Coll() for c in _COLLS})
    monkeypatch.setattr(server, "db", db)
    monkeypatch.setattr(server, "ADMIN_MFA_REQUIRED", True)
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    monkeypatch.setattr(server, "_refresh_listing_discovery",
                        lambda *a, **k: None)

    async def _noop(*a, **k):
        return {}
    monkeypatch.setattr(server, "_cleanup_listing_media", _noop)
    monkeypatch.setattr(server, "_broadcast_auction_terminal", _noop)
    return db


def raises(status, coro):
    with pytest.raises(HTTPException) as exc:
        run(coro)
    assert exc.value.status_code == status


def test_auction_with_bids_delete_refused(fake_db):
    fake_db.listings.rows = [{
        "id": "a1", "user_id": "own1", "listing_format": "auction",
        "country_code": "SA", "images": [], "videos": []}]
    fake_db.bids.rows = [{"id": "b1", "listing_id": "a1", "amount": 5}]
    raises(409, server.delete_listing("a1", OWNER))
    assert len(fake_db.listings.rows) == 1
    assert len(fake_db.bids.rows) == 1
    # Foreign non-admin still 403; admin without MFA cannot use the
    # user route to bypass the admin gate.
    raises(403, server.delete_listing("a1", OTHER))
    raises(403, server.delete_listing("a1", ADMIN_NO_MFA))
    assert len(fake_db.listings.rows) == 1
    # Admin with MFA: moderation delete works and is audited.
    out = run(server.delete_listing("a1", ADMIN_MFA))
    assert out["success"] is True
    assert fake_db.listings.rows == [] and fake_db.bids.rows == []
    assert [r["action"] for r in fake_db.admin_logs.rows] == [
        "listing_delete"]


def test_listing_delete_cascade_and_repeat_404(fake_db):
    fake_db.listings.rows = [{
        "id": "l1", "user_id": "own1", "country_code": "SA",
        "images": [], "videos": [], "models": ["https://x/m.glb"],
        "custom_fields": {"model_3d_url": "https://x/m2.glb"}}]
    fake_db.job_applications.rows = [{"id": "j1", "listing_id": "l1"}]
    fake_db.buy_request_matches.rows = [
        {"id": "m1", "listing_id": "l1"},
        {"id": "m2", "listing_id": "other"}]
    fake_db.listing_shares.rows = [{"id": "s1", "listing_id": "l1"}]
    fake_db.listing_drafts.rows = [
        {"id": "d1", "kind": "edit", "listing_id": "l1",
         "status": "active"},
        {"id": "d2", "kind": "create", "listing_id": None,
         "status": "published", "published_listing_id": "l1"}]
    fake_db.reports.rows = [
        {"id": "r1", "target_type": "comment", "target_id": "c1",
         "listing_id": "l1"},
        {"id": "r2", "target_type": "user", "target_id": "own1"}]
    fake_db.messages.rows = [{"id": "msg1", "listing_id": "l1",
                              "text": "دليل"}]
    fake_db.favorites.rows = [{"user_id": "oth1", "listing_id": "l1"}]
    out = run(server.delete_listing("l1", OWNER))
    assert out["media_queued_by_type"]["models"] == 2
    assert fake_db.job_applications.rows == []
    assert [r["id"] for r in fake_db.buy_request_matches.rows] == ["m2"]
    assert fake_db.listing_shares.rows == []
    assert [r["id"] for r in fake_db.listing_drafts.rows] == ["d2"]
    assert [r["id"] for r in fake_db.reports.rows] == ["r2"]
    assert fake_db.favorites.rows == []
    # Chat evidence survives listing deletion.
    assert len(fake_db.messages.rows) == 1
    raises(404, server.delete_listing("l1", OWNER))


def test_chat_delete_scrubs_reply_and_preview_idempotent(fake_db):
    fake_db.messages.rows = [
        {"id": "m1", "convo_id": "oth1_own1", "sender_id": "own1",
         "receiver_id": "oth1", "text": "سر", "ts": "2026-01-01T00:00:00"},
        {"id": "m2", "convo_id": "oth1_own1", "sender_id": "oth1",
         "receiver_id": "own1", "text": "رد", "ts": "2026-01-01T00:01:00",
         "reply_to": {"id": "m1", "text": "سر", "image": "i",
                      "voice": "v", "location": {"lat": 1}}}]
    fake_db.conversations.rows = [{
        "id": "oth1_own1", "participants": ["oth1", "own1"],
        "last_message": "سر", "last_ts": "2026-01-01T00:00:00"}]
    raises(403, server.delete_chat_message("m1", OTHER))
    out = run(server.delete_chat_message("m1", OWNER))
    reply = fake_db.messages.rows[1]["reply_to"]
    assert reply["text"] is None and reply["image"] is None
    assert reply["location"] is None and reply["deleted"] is True
    assert fake_db.conversations.rows[0]["last_message"] == "[رسالة محذوفة]"
    again = run(server.delete_chat_message("m1", OWNER))
    assert again["already_deleted"] is True
    assert again["deleted_at"] == out["deleted_at"]


def test_chat_delete_for_me_underscore_ids_and_convo_unread(fake_db):
    # Legacy/seeded ids with "_" mis-split convo_id; sender/receiver
    # fields are authoritative.
    fake_db.messages.rows = [{
        "id": "m1", "convo_id": "user_a_user_b", "sender_id": "user_a",
        "receiver_id": "user_b", "text": "x"}]
    me = {"id": "user_b", "country_code": "SA"}
    out = run(server.delete_chat_message_for_me("m1", me))
    assert out["scope"] == "self"
    raises(403, server.delete_chat_message_for_me("m1", OTHER))
    fake_db.conversations.rows = [{
        "id": "c1", "participants": ["user_b", "x"],
        "unread_user_b": 3, "hidden_for": []}]
    run(server.delete_chat_conversation_for_me("c1", me))
    convo = fake_db.conversations.rows[0]
    assert convo["hidden_for"] == ["user_b"]
    assert convo["unread_user_b"] == 0
    # Repeat is idempotent; non-participant is 404.
    run(server.delete_chat_conversation_for_me("c1", me))
    raises(404, server.delete_chat_conversation_for_me("c1", OTHER))


def test_new_message_resurrects_deleted_conversation(fake_db, monkeypatch):
    fake_db.users.rows = [{"id": "oth1", "name": "آخر",
                           "country_code": "SA", "banned": False}]
    fake_db.conversations.rows = [{
        "id": "oth1_own1", "participants": ["oth1", "own1"],
        "hidden_for": ["oth1"], "unread_oth1": 0}]

    async def _send(uid, payload):
        return 1
    monkeypatch.setattr(server._chat_hub, "send_to_user", _send)
    body = server.ChatMessageIn(receiver_id="oth1", text="مرحبا")
    run(server.send_message(body, OWNER))
    convo = fake_db.conversations.rows[0]
    assert convo["hidden_for"] == []
    assert convo["unread_oth1"] == 1


def test_alert_watch_zombie_country_cleanup(fake_db):
    moved = {"id": "own1", "country_code": "EG"}
    fake_db.price_alerts.rows = [{"id": "pa1", "user_id": "own1",
                                  "listing_id": "l1",
                                  "country_code": "SA"}]
    fake_db.watches.rows = [{"id": "w1", "user_id": "own1",
                             "listing_id": "l1", "country_code": "SA"}]
    out = run(server.delete_price_alert("l1", user=moved))
    assert out["deleted"] is True and fake_db.price_alerts.rows == []
    run(server.remove_watch("l1", user=moved))
    assert fake_db.watches.rows == []
    # Foreign echo still refused.
    raises(409, server.delete_price_alert("l1", country_code="SA",
                                          user=moved))


def test_favorite_and_buy_request_delete_semantics(fake_db):
    fake_db.listings.rows = [{"id": "l1", "user_id": "oth1",
                              "favorites": 0}]
    fake_db.favorites.rows = [{"user_id": "own1", "listing_id": "l1"}]
    assert run(server.delete_favorite("l1", user=OWNER)) == {
        "favorited": False}
    # Idempotent repeat; counter never goes below zero.
    assert run(server.delete_favorite("l1", user=OWNER)) == {
        "favorited": False}
    assert fake_db.listings.rows[0]["favorites"] == 0

    fake_db.buy_requests.rows = [{"id": "br1", "user_id": "own1",
                                  "country_code": "SA"}]
    fake_db.buy_request_matches.rows = [{"id": "mm1",
                                         "request_id": "br1"}]
    raises(404, server.delete_buy_request("br1", OTHER))
    assert run(server.delete_buy_request("br1", OWNER))["success"]
    assert fake_db.buy_request_matches.rows == []
    raises(404, server.delete_buy_request("br1", OWNER))


def test_question_admin_delete_mfa_and_audit(fake_db):
    fake_db.listing_questions.rows = [{
        "id": "q1", "asker_id": "oth1", "seller_id": "own1",
        "country_code": "SA", "status": "approved",
        "answer": {"text": "جواب"}}]
    raises(403, server.delete_listing_question("q1", ADMIN_NO_MFA))
    run(server.delete_listing_question("q1", ADMIN_MFA))
    assert fake_db.listing_questions.rows[0]["status"] == "deleted"
    assert [r["action"] for r in fake_db.admin_logs.rows] == [
        "listing_question_delete"]
    # Repeat delete: deleted questions are gone (404).
    raises(404, server.delete_listing_question("q1", ADMIN_MFA))


def test_draft_model_orphan_media(fake_db):
    doc = {"id": "d1", "images": [], "videos": [],
           "custom_fields": {"model_3d_url": "https://x/model.glb"}}
    out = run(drafts.unreferenced_media(fake_db, doc))
    assert out["models"] == ["https://x/model.glb"]
    # Referenced by a live listing: never cleaned.
    fake_db.listings.rows = [{
        "id": "l1", "images": [], "videos": [],
        "custom_fields": {"model_3d_url": "https://x/model.glb"}}]
    out = run(drafts.unreferenced_media(fake_db, doc))
    assert out["models"] == []


def test_delete_rate_bucket():
    for path in ("/api/listings/l1", "/api/listings/l1/boost",
                 "/api/listing-comments/c1",
                 "/api/listing-questions/q1/answer",
                 "/api/favorites/l1", "/api/price-alerts/l1",
                 "/api/buy-requests/br1", "/api/chat/messages/m1",
                 "/api/chat/conversations/c1",
                 # POST90: /users/me/draft-listing retired (404);
                 # listing-drafts is the surviving draft surface.
                 "/api/users/me/listing-drafts/d1"):
        assert server._rl_kind(path, "DELETE") == "user_delete", path
    assert server._rl_kind(
        "/api/chat/messages/m1/delete-for-me", "POST") == "user_delete"
    # Reads and admin deletes keep their existing buckets.
    # (Smoke16-C fallback: remaining GETs are public_read, not None.)
    assert server._rl_kind("/api/listings/l1", "GET") == "public_read"
    assert server._rl_kind("/api/admin/listings/l1", "DELETE") == "admin"
    assert server._rl_kind("/api/watches/l1", "DELETE") == "watches"
