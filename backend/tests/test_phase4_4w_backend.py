"""Phase 4 slice 4W-backend: previously-unwired feature endpoints.

Fake-db unit tests for price alerts, chat location-share, sessions, MFA
recovery codes, discovery/trending/recommended/recent/story feeds,
support tickets, coins ledger, feature flags, media cleanup, referral
leaderboard, voice history, block status, push unregister, storefront,
resend verification and AI assistant history.
"""
import asyncio
import json
import re
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

import server


# ---------------------------------------------------------------- fake db
def _get(doc, key):
    cur = doc
    for part in key.split("."):
        if not isinstance(cur, dict) or part not in cur:
            return None, False
        cur = cur[part]
    return cur, True


def _match(doc, query):
    for key, cond in (query or {}).items():
        if key == "$and":
            if not all(_match(doc, c) for c in cond):
                return False
            continue
        if key == "$or":
            if not any(_match(doc, c) for c in cond):
                return False
            continue
        val, exists = _get(doc, key)
        if isinstance(cond, dict) and any(k.startswith("$") for k in cond):
            for op, arg in cond.items():
                if op == "$gte" and not (exists and val is not None and val >= arg):
                    return False
                if op == "$gt" and not (exists and val is not None and val > arg):
                    return False
                if op == "$lte" and not (exists and val is not None and val <= arg):
                    return False
                if op == "$lt" and not (exists and val is not None and val < arg):
                    return False
                if op == "$ne" and val == arg:
                    return False
                if op == "$in" and val not in arg:
                    return False
                if op == "$nin" and val in arg:
                    return False
                if op == "$exists" and exists != bool(arg):
                    return False
                if op == "$not":
                    # arg may be a dict {"$regex": ...} or a bson Regex
                    rx = arg.get("$regex") if isinstance(arg, dict) \
                        else getattr(arg, "pattern", arg)
                    if rx and isinstance(val, str) and re.search(rx, val):
                        return False
                if op == "$regex" and not (isinstance(val, str) and re.search(arg, val, re.I if cond.get("$options") == "i" else 0)):
                    return False
            continue
        # Mongo equality against an array field matches containment.
        if isinstance(val, list):
            if cond not in val:
                return False
        elif val != cond:
            return False
    return True


def _project(doc, proj):
    if not proj:
        return dict(doc)
    if all(spec == 0 for spec in proj.values()):
        return {k: v for k, v in doc.items() if k not in proj}
    out = {}
    for key, spec in proj.items():
        if key == "_id" and spec == 0:
            continue
        val, exists = _get(doc, key)
        if not exists:
            continue
        if isinstance(spec, dict) and "$slice" in spec and isinstance(val, list):
            val = val[: spec["$slice"]]
        parts = key.split(".")
        cur = out
        for part in parts[:-1]:
            cur = cur.setdefault(part, {})
        cur[parts[-1]] = val
    if proj.get("_id") != 0 and "_id" in doc:
        out["_id"] = doc["_id"]
    return out


class _Result:
    def __init__(self, modified=0, matched=0, deleted=0, upserted=None):
        self.modified_count = modified
        self.matched_count = matched
        self.deleted_count = deleted
        self.upserted_id = upserted


class _Cursor:
    def __init__(self, docs):
        self.docs = docs
        self._skip = 0
        self._limit = None

    def sort(self, spec, direction=None):
        keys = [(spec, direction or 1)] if isinstance(spec, str) else list(spec)
        for key, dirn in reversed(keys):
            self.docs.sort(key=lambda d: (d.get(key) is None, d.get(key)),
                           reverse=dirn < 0)
        return self

    def skip(self, n):
        self._skip = n
        return self

    def limit(self, n):
        self._limit = n
        return self

    async def to_list(self, length=None):
        docs = self.docs[self._skip:]
        cap = self._limit if self._limit is not None else length
        return docs[:cap] if cap else docs

    def __aiter__(self):
        self._it = iter(self.docs)
        return self

    async def __anext__(self):
        try:
            return next(self._it)
        except StopIteration:
            raise StopAsyncIteration


class _Coll:
    def __init__(self, docs=()):
        self.docs = [dict(d) for d in docs]

    async def find_one(self, query, proj=None, sort=None):
        rows = [d for d in self.docs if _match(d, query)]
        if sort:
            rows = _Cursor(rows).sort(sort).docs
        return _project(rows[0], proj) if rows else None

    def find(self, query=None, proj=None):
        return _Cursor([_project(d, proj) for d in self.docs if _match(d, query or {})])

    async def count_documents(self, query):
        return sum(1 for d in self.docs if _match(d, query))

    async def insert_one(self, doc):
        self.docs.append(dict(doc))
        return _Result(modified=1)

    async def insert_many(self, docs):
        self.docs.extend(dict(d) for d in docs)
        return _Result(modified=len(docs))

    def _apply(self, doc, update):
        for key, val in (update.get("$set") or {}).items():
            parts = key.split(".")
            cur = doc
            for part in parts[:-1]:
                cur = cur.setdefault(part, {})
            cur[parts[-1]] = val
        for key, val in (update.get("$inc") or {}).items():
            doc[key] = (doc.get(key) or 0) + val
        for key, val in (update.get("$push") or {}).items():
            doc.setdefault(key, []).append(val)
        for key, val in (update.get("$pull") or {}).items():
            doc[key] = [x for x in doc.get(key, []) if x != val]
        for key in (update.get("$unset") or {}):
            doc.pop(key, None)
        for key, val in (update.get("$setOnInsert") or {}).items():
            doc.setdefault(key, val)

    async def update_one(self, query, update, upsert=False):
        for d in self.docs:
            if _match(d, query):
                self._apply(d, update)
                return _Result(modified=1, matched=1)
        if upsert:
            doc = {k: v for k, v in query.items()
                   if not k.startswith("$") and not isinstance(v, dict)}
            self._apply(doc, update)
            self.docs.append(doc)
            return _Result(modified=0, matched=0, upserted="new")
        return _Result()

    async def update_many(self, query, update):
        n = 0
        for d in self.docs:
            if _match(d, query):
                self._apply(d, update)
                n += 1
        return _Result(modified=n, matched=n)

    async def delete_one(self, query):
        for i, d in enumerate(self.docs):
            if _match(d, query):
                del self.docs[i]
                return _Result(deleted=1)
        return _Result()

    async def delete_many(self, query):
        before = len(self.docs)
        self.docs = [d for d in self.docs if not _match(d, query)]
        return _Result(deleted=before - len(self.docs))

    def aggregate(self, pipeline):
        rows = list(self.docs)
        for stage in pipeline:
            if "$match" in stage:
                rows = [d for d in rows if _match(d, stage["$match"])]
            elif "$group" in stage:
                field = stage["$group"]["_id"].lstrip("$")
                counts = {}
                for d in rows:
                    counts[d.get(field)] = counts.get(d.get(field), 0) + 1
                rows = [{"_id": k, "count": v} for k, v in counts.items()]
            elif "$sort" in stage:
                rows = _Cursor(rows).sort(list(stage["$sort"].items())).docs
            elif "$limit" in stage:
                rows = rows[: stage["$limit"]]
            elif "$project" in stage:
                rows = [_project(d, stage["$project"]) for d in rows]
        return _Cursor(rows)


class _DB:
    def __init__(self, **colls):
        self._colls = {k: _Coll(v) for k, v in colls.items()}

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        return self._colls.setdefault(name, _Coll())


class _Req:
    def __init__(self, headers=None, cookies=None):
        self.headers = headers or {}
        self.cookies = cookies or {}
        self.base_url = "https://example.test/"
        self.client = None


def run(coro):
    return asyncio.run(coro)


def body_of(resp):
    return json.loads(resp.body) if hasattr(resp, "body") else resp


USER = {"id": "u1", "country_code": "SA", "name": "User One", "email": "u1@x.test"}
NOW = datetime.now(timezone.utc)


def listing(lid, **over):
    doc = {"id": lid, "slug": lid, "title": f"Listing {lid}", "price": 1000,
           "currency": "ر.س", "currency_code": "SAR", "category": "cars",
           "city": "الرياض", "country_code": "SA", "images": ["a.jpg"],
           "videos": [], "status": "active", "user_id": "seller1",
           "views": 5, "created_at": NOW.isoformat(), "custom_fields": {}}
    doc.update(over)
    return doc


# ------------------------------------------------------------- price alerts
def test_price_alert_create_validation_owner_and_triggered(monkeypatch):
    fake = _DB(listings=[listing("l1", price=900), listing("l2", price=500),
                         listing("mine", user_id="u1")])
    monkeypatch.setattr(server, "db", fake)
    for bad in ("abc", 0, -5, float("nan"), float("inf"), True, None):
        with pytest.raises(HTTPException) as e:
            run(server.create_price_alert("l1", {"target_price": bad}, None, dict(USER)))
        assert e.value.status_code == 422
    with pytest.raises(HTTPException) as e:
        run(server.create_price_alert("mine", {"target_price": 10}, None, dict(USER)))
    assert e.value.status_code == 400
    # Already at/under target: triggered immediately, nothing stored.
    res = run(server.create_price_alert("l2", {"target_price": 600}, None, dict(USER)))
    assert res["triggered"] is True and res["stored"] is False
    assert fake.price_alerts.docs == []
    res = run(server.create_price_alert("l1", {"target_price": 800}, None, dict(USER)))
    assert res["stored"] is True and res["alert"]["currency_code"] == "SAR"
    # Cross-country listing is invisible.
    fake.listings.docs.append(listing("eg1", country_code="EG"))
    with pytest.raises(HTTPException) as e:
        run(server.create_price_alert("eg1", {"target_price": 1}, None, dict(USER)))
    assert e.value.status_code == 404
    listed = run(server.list_price_alerts(None, dict(USER)))
    assert [a["listing_id"] for a in listed] == ["l1"]
    assert run(server.delete_price_alert("l1", None, dict(USER)))["deleted"] is True
    assert run(server.delete_price_alert("l1", None, dict(USER)))["deleted"] is False


def test_price_alert_trigger_only_on_drop_and_push_signature(monkeypatch):
    fake = _DB(price_alerts=[{"id": "a1", "user_id": "u1", "listing_id": "l1",
                              "target_price": 800, "title": "Car",
                              "country_code": "SA"}])
    monkeypatch.setattr(server, "db", fake)
    calls = []

    async def fake_push(db, user_ids, **kw):
        calls.append((user_ids, kw))
        return {"sent": 1}

    monkeypatch.setattr(server, "_send_push", fake_push)
    run(server._check_price_alerts("l1", 800, 800))   # same price: no fire
    run(server._check_price_alerts("l1", 850, 800))   # rise: no fire
    assert calls == [] and len(fake.price_alerts.docs) == 1
    run(server._check_price_alerts("l1", 750, 900))   # drop under target
    assert len(calls) == 1
    user_ids, kw = calls[0]
    assert user_ids == ["u1"] and kw["pref_key"] == "price_alerts"
    assert kw["data"]["type"] == "price_alert"
    assert fake.price_alerts.docs == []  # one-shot


# ---------------------------------------------------------- location share
def test_location_share_guards_list_update_and_expiry(monkeypatch):
    fake = _DB(users=[{"id": "u2", "country_code": "SA"},
                      {"id": "u3", "country_code": "EG"}],
               blocks=[{"blocker_id": "u2", "blocked_id": "u1"}])
    monkeypatch.setattr(server, "db", fake)
    body = server.LocationShareIn(receiver_id="u2", lat=24.7, lng=46.6)
    with pytest.raises(HTTPException) as e:  # blocked either direction
        run(server.share_live_location(body, dict(USER)))
    assert e.value.status_code == 403
    fake.blocks.docs = []
    with pytest.raises(HTTPException) as e:  # cross-country
        run(server.share_live_location(
            server.LocationShareIn(receiver_id="u3", lat=1, lng=1), dict(USER)))
    assert e.value.status_code == 409
    with pytest.raises(Exception):  # lat/lng bounds are schema-enforced
        server.LocationShareIn(receiver_id="u2", lat=999, lng=1)
    doc = run(server.share_live_location(body, dict(USER)))
    assert doc["country_code"] == "SA" and doc["active"] is True
    assert fake.messages.docs[0]["location"]["live_share_id"] == doc["id"]
    mine = run(server.list_location_shares(dict(USER)))
    assert [r["id"] for r in mine] == [doc["id"]] and mine[0]["lat"] == 24.7
    upd = run(server.update_location_share(
        doc["id"], server.LocationShareUpdateIn(lat=25.0, lng=47.0), dict(USER)))
    assert upd["lat"] == 25.0
    with pytest.raises(HTTPException) as e:  # receiver cannot move it
        run(server.update_location_share(
            doc["id"], server.LocationShareUpdateIn(lat=1, lng=1),
            {"id": "u2", "country_code": "SA"}))
    assert e.value.status_code == 403
    run(server.stop_location_share(doc["id"], dict(USER)))
    view = run(server.get_location_share(doc["id"], {"id": "u2", "country_code": "SA"}))
    assert view["active"] is False and view["lat"] is None and view["lng"] is None


# ------------------------------------------------------- sessions and MFA
def test_sessions_list_hides_expired_and_revoke_is_owner_scoped(monkeypatch):
    fake = _DB(auth_sessions=[
        {"id": "s1", "user_id": "u1", "revoked_at": None,
         "expires_at": NOW + timedelta(days=1), "last_seen_at": NOW,
         "refresh_jti": "secret"},
        {"id": "s2", "user_id": "u1", "revoked_at": None,
         "expires_at": NOW - timedelta(days=1), "last_seen_at": NOW},
        {"id": "s3", "user_id": "other", "revoked_at": None,
         "expires_at": NOW + timedelta(days=1), "last_seen_at": NOW},
    ])
    monkeypatch.setattr(server, "db", fake)
    res = run(server.auth_sessions(_Req(), dict(USER)))
    assert [s["id"] for s in res["sessions"]] == ["s1"]
    assert "refresh_jti" not in res["sessions"][0]
    with pytest.raises(HTTPException) as e:
        run(server.auth_session_revoke("s3", _Req(), dict(USER)))
    assert e.value.status_code == 404
    assert run(server.auth_session_revoke("s1", _Req(), dict(USER)))["success"]


def test_mfa_recovery_status_and_rotate_with_recovery_code(monkeypatch):
    code = "AAAA1111-BBBB2222"
    fake = _DB(users=[{"id": "u1", "mfa_enabled": True, "mfa_secret": "x",
                       "mfa_recovery_hashes": [server._recovery_code_hash(code)]}])
    monkeypatch.setattr(server, "db", fake)
    monkeypatch.setattr(server, "_mfa_decrypt", lambda v: "JBSWY3DPEHPK3PXP")
    status = run(server.mfa_status(dict(USER)))
    assert status == {"enabled": True, "recovery_codes_remaining": 1}
    with pytest.raises(HTTPException) as e:
        run(server.mfa_recovery_codes(
            server.MfaDisableIn(code="000000"), _Req(), dict(USER)))
    assert e.value.status_code == 401
    res = run(server.mfa_recovery_codes(
        server.MfaDisableIn(code=code), _Req(), dict(USER)))
    assert len(res["recovery_codes"]) == 8
    stored = fake.users.docs[0]["mfa_recovery_hashes"]
    assert server._recovery_code_hash(code) not in stored  # old set dead
    assert all(server._recovery_code_hash(c) in stored for c in res["recovery_codes"])


# ------------------------------------------------------------------- feeds
def test_recommended_fills_limit_without_category(monkeypatch):
    docs = [listing(f"l{i}", views=100 - i) for i in range(25)]
    monkeypatch.setattr(server, "db", _DB(listings=docs))
    out = body_of(run(server.recommended_listings(_Req(), None, "SA", 20)))
    assert out["total"] == 20
    out = body_of(run(server.recommended_listings(_Req(), "cars", "SA", 20)))
    assert out["total"] == 20
    assert len({i["id"] for i in out["items"]}) == 20  # no dupes


def test_recent_uses_account_country(monkeypatch):
    fake = _DB(recently_viewed=[{"user_id": "u1", "listing_id": "eg1", "ts": "2"},
                                {"user_id": "u1", "listing_id": "sa1", "ts": "1"}],
               listings=[listing("eg1", country_code="EG"), listing("sa1")])
    monkeypatch.setattr(server, "db", fake)
    eg_user = {"id": "u1", "country_code": "EG"}
    out = run(server.recent_listings(_Req(), None, eg_user, 20))
    assert [i["id"] for i in out["items"]] == ["eg1"]
    assert out["country_code"] == "EG"
    with pytest.raises(HTTPException) as e:  # explicit other country refused
        run(server.recent_listings(_Req(), "SA", eg_user, 20))
    assert e.value.status_code == 409


def test_trending_and_story_feed_country_and_shapes(monkeypatch):
    docs = [listing("s1", listing_format="story", videos=["v.mp4"]),
            listing("s2", custom_fields={"is_story": True}),
            listing("s3", listing_format="standard",
                    custom_fields={"is_story": True}),
            listing("s4", listing_format="story", country_code="EG"),
            listing("plain")]
    monkeypatch.setattr(server, "db", _DB(listings=docs))
    out = body_of(run(server.story_feed(_Req(), "SA", None, 20)))
    assert {i["id"] for i in out["items"]} == {"s1", "s2"}  # s3 converted, s4 EG
    assert all(i["listing_format"] == "story" for i in out["items"])
    out = body_of(run(server.trending_listings(_Req(), 20, "SA", 9999)))
    assert out["country_code"] == "SA" and out["total"] >= 1
    assert all(i["country_code"] == "SA" for i in out["items"])


def test_discovery_strips_reserve_and_matches_category(monkeypatch):
    docs = [listing("a1", custom_fields={"is_auction": True, "reserve_price": 777}),
            listing("eg", country_code="EG")]
    monkeypatch.setattr(server, "db", _DB(listings=docs))
    out = body_of(run(server.discovery_listings(country_code="SA", category="cars", city=None, q=None, lang="ar", limit=20, cursor=None)))
    assert [i["id"] for i in out["items"]] == ["a1"]
    assert "reserve_price" not in out["items"][0]["custom_fields"]
    assert "user_id" not in out["items"][0]


# ----------------------------------------------------------------- support
def test_support_ticket_detail_replies_and_blank(monkeypatch):
    fake = _DB()
    monkeypatch.setattr(server, "db", fake)
    ticket = run(server.create_support_ticket(
        server.SupportTicketIn(subject="Help me", message="It broke"), dict(USER)))
    assert ticket["country_code"] == "SA" and ticket["status"] == "open"
    other = {"id": "u9", "country_code": "SA"}
    with pytest.raises(HTTPException) as e:
        run(server.get_support_ticket(ticket["id"], other))
    assert e.value.status_code == 404
    with pytest.raises(HTTPException) as e:
        run(server.reply_support_ticket(
            ticket["id"], server.SupportReplyIn(message="   "), dict(USER)))
    assert e.value.status_code == 422
    admin = {"id": "adm", "role": "admin", "country_code": "SA"}
    res = run(server.reply_support_ticket(
        ticket["id"], server.SupportReplyIn(message="Working on it"), admin))
    assert res["status"] == "pending_user"
    assert res["message"]["author_role"] == "admin"
    detail = run(server.get_support_ticket(ticket["id"], dict(USER)))
    assert len(detail["messages"]) == 2


# ------------------------------------------------------- coins and flags
def test_coins_ledger_pagination_and_points_only(monkeypatch):
    rows = [{"id": f"t{i}", "user_id": "u1", "type": "grant", "amount": 5,
             "created_at": f"2026-01-{i + 1:02d}"} for i in range(5)]
    rows.append({"id": "tx", "user_id": "other", "amount": 9,
                 "created_at": "2026-02-01"})
    monkeypatch.setattr(server, "db", _DB(coins_ledger=rows))
    page1 = run(server.coins_ledger(2, 0, dict(USER)))
    page2 = run(server.coins_ledger(2, 2, dict(USER)))
    assert [r["id"] for r in page1] == ["t4", "t3"]
    assert [r["id"] for r in page2] == ["t2", "t1"]
    with pytest.raises(HTTPException) as e:  # cash wallet stays retired
        run(server.wallet_me(dict(USER)))
    assert e.value.status_code == 410


def test_feature_flags_admin_write_and_env_override(monkeypatch):
    fake = _DB()
    monkeypatch.setattr(server, "db", fake)
    monkeypatch.setenv("FEATURE_FLAG_VOICE_SEARCH", "off")
    admin = {"id": "adm", "role": "admin"}
    res = run(server.update_admin_feature_flags(
        {"flags": {"voice_search": True, "image_search": False}}, admin))
    assert res["flags"]["image_search"] is False
    assert res["flags"]["voice_search"] is False  # env pin wins, and is named
    assert res["env_overrides"] == ["voice_search"]
    with pytest.raises(HTTPException) as e:
        run(server.update_admin_feature_flags({"flags": {"nope": True}}, admin))
    assert e.value.status_code == 422
    got = run(server.get_admin_feature_flags(admin))
    assert got["env_overrides"] == ["voice_search"]


# ------------------------------------------------------------ media cleanup
def test_media_cleanup_scan_folder_and_delete_in_use(monkeypatch):
    url = "https://res.cloudinary.com/demo/image/upload/v1/listings/keep.jpg"
    fake = _DB(listings=[listing("l1", images=[url])])
    monkeypatch.setattr(server, "db", fake)
    # Unknown folder is a 422; "avatars" is a valid folder since
    # POST90, so with Cloudinary unconfigured it must answer an
    # honest 503 (never a 500 leaking the SDK exception).
    with pytest.raises(HTTPException) as e:
        run(server.admin_media_cleanup_scan(folder="bogus"))
    assert e.value.status_code == 422
    for var in ("CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY",
                "CLOUDINARY_API_SECRET"):
        monkeypatch.delenv(var, raising=False)
    with pytest.raises(HTTPException) as e:
        run(server.admin_media_cleanup_scan(folder="avatars"))
    assert e.value.status_code == 503
    destroyed = []

    class _Uploader:
        @staticmethod
        def destroy(pid, resource_type=None, invalidate=None):
            destroyed.append(pid)
            return {"result": "ok"}

    monkeypatch.setattr(server.cloudinary, "uploader", _Uploader)
    res = run(server.admin_media_cleanup_delete(
        {"confirm": "DELETE_MEDIA", "items": [{"public_id": "listings/keep"},
                   {"public_id": "listings/orphan"},
                   {"public_id": "x", "resource_type": "bogus"},
                   "junk"]},
        {"id": "adm", "role": "admin"}))
    assert destroyed == ["listings/orphan"]  # in-use media never deleted
    assert res["deleted"] == 1 and res["failed"] == 3
    assert any(d.get("status") == "in_use" for d in res["details"])
    log = run(server.admin_media_cleanup_log(limit=-5))
    assert log["count"] == 0


# ---------------------------------------------- referral / voice / blocks
def test_referral_leaderboard_country_scoped(monkeypatch):
    users = [{"id": "inv_sa", "referral_code": "SA1", "name": "SA Inviter",
              "city": "الرياض", "verified": True, "country_code": "SA"},
             {"id": "inv_eg", "referral_code": "EG1", "name": "EG Inviter",
              "city": "القاهرة", "verified": False, "country_code": "EG"}]
    users += [{"id": f"a{i}", "referred_by": "SA1", "country_code": "SA"}
              for i in range(3)]
    users += [{"id": f"b{i}", "referred_by": "EG1", "country_code": "EG"}
              for i in range(5)]
    users.append({"id": "c0", "referred_by": "", "country_code": "SA"})
    # Slice B: board counts qualified invites only.
    events = [{"id": f"e{i}", "inviter_code": "SA1",
               "invitee_id": f"a{i}", "status": "rewarded",
               "country_code": "SA"} for i in range(3)]
    events += [{"id": f"f{i}", "inviter_code": "EG1",
                "invitee_id": f"b{i}", "status": "rewarded",
                "country_code": "EG"} for i in range(5)]
    events.append({"id": "pending1", "inviter_code": "SA1",
                   "invitee_id": "c0", "status": "pending",
                   "country_code": "SA"})
    monkeypatch.setattr(server, "db",
                        _DB(users=users, referral_events=events))
    board = run(server.referral_leaderboard(_Req(), "SA"))
    assert [(r["name"], r["invites"], r["rank"]) for r in board] == [
        ("SA Inviter", 3, 1)]
    board = run(server.referral_leaderboard(_Req(), "EG"))
    assert board[0]["invites"] == 5 and board[0]["country_code"] == "EG"


def test_voice_history_projection_direction_and_scope(monkeypatch):
    rows = [{"id": "c1", "convo_id": "u1_u2", "caller_id": "u1",
             "callee_id": "u2", "country_code": "SA", "status": "ended",
             "created_at": "2026-01-01T00:00:00+00:00",
             "accepted_at": "2026-01-01T00:00:10+00:00",
             "ended_at": "2026-01-01T00:01:10+00:00",
             "pending_signals": [{"sdp": "secret"}]},
            {"id": "c2", "caller_id": "u3", "callee_id": "u4",
             "country_code": "SA", "status": "ended",
             "created_at": "2026-01-02T00:00:00+00:00"}]
    monkeypatch.setattr(server, "db", _DB(call_sessions=rows))
    from fastapi import Response as _Resp
    out = run(server.voice_call_history(_Resp(), 50, dict(USER)))
    assert [r["id"] for r in out] == ["c1"]
    assert "pending_signals" not in out[0]
    assert out[0]["direction"] == "outgoing" and out[0]["peer_id"] == "u2"
    assert out[0]["duration_seconds"] == 60


def test_block_status_and_create_target_check(monkeypatch):
    fake = _DB(users=[{"id": "u2", "country_code": "SA"}])
    monkeypatch.setattr(server, "db", fake)
    with pytest.raises(HTTPException) as e:
        run(server.block_user("ghost", dict(USER)))
    assert e.value.status_code == 404
    run(server.block_user("u2", dict(USER)))
    status = run(server.block_status("u2", dict(USER)))
    assert status == {"blocked": True, "blocked_by_me": True, "target_id": "u2"}
    # The blocked party does not learn they were blocked.
    assert run(server.block_status("u1", {"id": "u2"}))["blocked"] is False


def test_push_unregister_deleted_flag_and_body_variant(monkeypatch):
    fake = _DB(push_tokens=[{"expo_token": "tok1", "user_id": "u1"},
                            {"expo_token": "tok2", "user_id": "other"}])
    monkeypatch.setattr(server, "db", fake)
    assert run(server.unregister_push_token("tok2", dict(USER)))["deleted"] is False
    res = run(server.unregister_push_token_body(
        server.PushUnregisterIn(expo_token="tok1"), dict(USER)))
    assert res["deleted"] is True and len(fake.push_tokens.docs) == 1


# ------------------------------------------- storefront / resend / AI hist
def test_storefront_partial_update_and_slug_clash(monkeypatch):
    fake = _DB(users=[dict(USER, store_name="Old", store_slug="old",
                           store_description="keep me",
                           store_logo="https://cdn.test/logo.png"),
                      {"id": "u2", "store_slug": "new-name"}])
    monkeypatch.setattr(server, "db", fake)
    res = run(server.update_my_storefront(
        server.StorefrontUpdateIn(store_name="New Name"), dict(USER)))
    assert res["store_description"] == "keep me"  # omitted fields survive
    assert res["store_logo"] == "https://cdn.test/logo.png"
    assert res["store_slug"] == "new-name-u1"  # clash gets a suffix
    with pytest.raises(HTTPException) as e:
        run(server.update_my_storefront(
            server.StorefrontUpdateIn(store_logo="javascript:alert(1)"), dict(USER)))
    assert e.value.status_code == 422
    res = run(server.update_my_storefront(
        server.StorefrontUpdateIn(store_logo=""), dict(USER)))
    assert res["store_logo"] is None  # explicit empty clears


def test_resend_verification_cooldown_and_token_rotation(monkeypatch):
    fake = _DB(email_verify_tokens=[
        {"token": "old", "user_id": "u1", "created_at": NOW - timedelta(hours=2)}])
    monkeypatch.setattr(server, "db", fake)
    sent = []

    async def fake_send(email, url, name="", *args, **kwargs):
        sent.append(url)
        return True

    monkeypatch.setattr(server, "send_verification_email", fake_send)
    res = run(server.resend_verification(_Req(), dict(USER)))
    assert res["sent"] is True and len(sent) == 1
    tokens = fake.email_verify_tokens.docs
    assert len(tokens) == 1 and tokens[0]["token"] != "old"  # old link dead
    with pytest.raises(HTTPException) as e:  # immediate resend: cooldown
        run(server.resend_verification(_Req(), dict(USER)))
    assert e.value.status_code == 429
    verified = dict(USER, email_verified=True)
    assert run(server.resend_verification(_Req(), verified))["already_verified"]


def test_ai_history_ownership_latest_and_delete(monkeypatch):
    rows = [{"id": f"m{i}", "session_id": "s1", "user_id": "u1",
             "role": "user", "text": f"msg{i}",
             "created_at": f"2026-01-01T00:{i:02d}:00"} for i in range(5)]
    rows.append({"id": "anon1", "session_id": "anon-x", "user_id": None,
                 "role": "user", "text": "hi", "created_at": "2026-01-01"})
    fake = _DB(ai_chats=rows)
    monkeypatch.setattr(server, "db", fake)

    async def fake_current_user(request):
        uid = request.headers.get("x-uid")
        if not uid:
            raise HTTPException(401, "no")
        return {"id": uid}

    monkeypatch.setattr(server, "get_current_user", fake_current_user)
    with pytest.raises(HTTPException) as e:  # bound history needs its owner
        run(server.ai_assistant_history(_Req(), "s1", 30))
    assert e.value.status_code == 403
    mine = run(server.ai_assistant_history(_Req({"x-uid": "u1"}), "s1", 2))
    assert [m["text"] for m in mine] == ["msg3", "msg4"]  # latest, in order
    anon = run(server.ai_assistant_history(_Req(), "anon-x", 30))
    assert [m["text"] for m in anon] == ["hi"]
    with pytest.raises(HTTPException):
        run(server.ai_assistant_history_delete(_Req({"x-uid": "u2"}), "s1"))
    res = run(server.ai_assistant_history_delete(_Req({"x-uid": "u1"}), "s1"))
    assert res["deleted"] == 5
    assert run(server.ai_assistant_history(_Req({"x-uid": "u1"}), "s1", 30)) == []
