"""Smoke15-A: MFA lockout/replay/recovery atomicity, X callback
NameError + mobile prechecks, push token atomic claim/caps,
canonical notification prefs, auth-GET cache + sessions current
precedence, OAuth provider-JSON guards + DuplicateKey re-fetch,
Apple JWKS cache/token cap."""
import asyncio
import inspect
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.responses import Response
from pydantic import ValidationError
from pymongo.errors import DuplicateKeyError

import push_service
import server


def run(coro):
    return asyncio.run(coro)


NOW = datetime.now(timezone.utc)


def _get(doc, key):
    cur = doc
    for part in key.split("."):
        if not isinstance(cur, dict) or part not in cur:
            return None, False
        cur = cur[part]
    return cur, True


def _match(doc, query):
    for key, cond in (query or {}).items():
        if key == "$or":
            if not any(_match(doc, q) for q in cond):
                return False
            continue
        if key == "$and":
            if not all(_match(doc, c) for c in cond):
                return False
            continue
        val, exists = _get(doc, key)
        if isinstance(cond, dict) and any(k.startswith("$") for k in cond):
            for op, arg in cond.items():
                if op == "$gt" and not (exists and val is not None and val > arg):
                    return False
                if op == "$gte" and not (exists and val is not None and val >= arg):
                    return False
                if op == "$lt" and not (exists and val is not None and val < arg):
                    return False
                if op == "$lte" and not (exists and val is not None and val <= arg):
                    return False
                if op == "$ne" and val == arg:
                    return False
                if op == "$in" and val not in arg and not (
                        isinstance(val, list) and set(val) & set(arg)):
                    return False
                if op == "$exists" and exists != bool(arg):
                    return False
            continue
        if isinstance(val, list):
            if cond not in val:
                return False
        elif val != cond:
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
    def __init__(self, docs=()):
        self.docs = [dict(d) for d in docs]

    async def find_one(self, query=None, projection=None, **kw):
        for d in self.docs:
            if _match(d, query or {}):
                return dict(d)
        return None

    def find(self, query=None, projection=None):
        return _Cursor([d for d in self.docs if _match(d, query or {})])

    async def count_documents(self, query):
        return sum(1 for d in self.docs if _match(d, query))

    async def insert_one(self, doc):
        self.docs.append(dict(doc))
        return SimpleNamespace(inserted_id=doc.get("id"))

    def _apply(self, doc, update):
        for k, v in (update.get("$set") or {}).items():
            _set(doc, k, v)
        for k, v in (update.get("$inc") or {}).items():
            doc[k] = (doc.get(k) or 0) + v
        for k, v in (update.get("$pull") or {}).items():
            doc[k] = [x for x in doc.get(k, []) if x != v]
        for k in (update.get("$unset") or {}):
            doc.pop(k, None)
        for k, v in (update.get("$setOnInsert") or {}).items():
            doc.setdefault(k, v)

    async def update_one(self, query, update, upsert=False):
        for d in self.docs:
            if _match(d, query):
                self._apply(d, update)
                return SimpleNamespace(modified_count=1, matched_count=1)
        if upsert:
            doc = {k: v for k, v in query.items()
                   if not k.startswith("$") and not isinstance(v, dict)}
            self._apply(doc, update)
            self.docs.append(doc)
            return SimpleNamespace(modified_count=0, matched_count=0,
                                   upserted_id="new")
        return SimpleNamespace(modified_count=0, matched_count=0)

    async def update_many(self, query, update):
        n = 0
        for d in self.docs:
            if _match(d, query):
                self._apply(d, update)
                n += 1
        return SimpleNamespace(modified_count=n, matched_count=n)

    async def delete_one(self, query):
        for i, d in enumerate(self.docs):
            if _match(d, query):
                del self.docs[i]
                return SimpleNamespace(deleted_count=1)
        return SimpleNamespace(deleted_count=0)

    async def delete_many(self, query):
        before = len(self.docs)
        self.docs = [d for d in self.docs if not _match(d, query)]
        return SimpleNamespace(deleted_count=before - len(self.docs))

    async def find_one_and_update(self, query, update, **kw):
        for d in self.docs:
            if _match(d, query):
                old = dict(d)
                self._apply(d, update)
                return old
        return None

    async def find_one_and_delete(self, query):
        for i, d in enumerate(self.docs):
            if _match(d, query):
                return self.docs.pop(i)
        return None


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
        self.base_url = "https://backend.example/"
        self.client = None


@pytest.fixture
def fake(monkeypatch):
    db = _DB()
    monkeypatch.setattr(server, "db", db)
    return db


SECRET = "JBSWY3DPEHPK3PXP"


def _mfa_user(**over):
    user = {"id": "u1", "email": "u1@x.test", "name": "U", "role": "user",
            "country_code": "SA", "mfa_enabled": True,
            "mfa_secret": server._mfa_encrypt(SECRET),
            "mfa_recovery_hashes": [server._recovery_code_hash("AAAA1111-BBBB2222")]}
    user.update(over)
    return user


def _challenge(cid, uid="u1"):
    return {"id": cid, "user_id": uid, "used_at": None,
            "expires_at": NOW + timedelta(minutes=5)}


def _wrong_code():
    valid = {server._totp_code(SECRET, int(__import__("time").time() // 30) + d)
             for d in (-1, 0, 1)}
    return next(c for c in ("000000", "111111", "222222") if c not in valid)


def _valid_code():
    import time
    return server._totp_code(SECRET, int(time.time() // 30))


# --------------------------------------------------------------- MFA
def test_mfa_lockout_is_per_user_across_challenges(fake):
    fake.users.docs.append(_mfa_user())
    fake.mfa_login_challenges.docs.extend(
        _challenge(f"challenge-{i:04d}-xxxx") for i in range(6))
    for i in range(5):  # each guess on a FRESH challenge
        with pytest.raises(HTTPException) as e:
            run(server.mfa_login_verify(
                server.MfaVerifyIn(challenge_id=f"challenge-{i:04d}-xxxx",
                                   code=_wrong_code()),
                _Req(), Response()))
        assert e.value.status_code == 401
    # Correct code on yet another challenge: locked per-user.
    with pytest.raises(HTTPException) as e:
        run(server.mfa_login_verify(
            server.MfaVerifyIn(challenge_id="challenge-0005-xxxx",
                               code=_valid_code()),
            _Req(), Response()))
    assert e.value.status_code == 429
    assert fake.mfa_failure_counters.docs[0]["count"] == 5


def test_mfa_disable_and_recovery_share_counter(fake):
    fake.users.docs.append(_mfa_user())
    user = {"id": "u1"}
    for _ in range(5):
        with pytest.raises(HTTPException) as e:
            run(server.mfa_disable(
                server.MfaDisableIn(code=_wrong_code()), _Req(), user))
        assert e.value.status_code == 401
    # Recovery rotation is locked by the same counter.
    with pytest.raises(HTTPException) as e:
        run(server.mfa_recovery_codes(
            server.MfaDisableIn(code=_valid_code()), _Req(), user))
    assert e.value.status_code == 429
    with pytest.raises(HTTPException) as e:
        run(server.mfa_disable(
            server.MfaDisableIn(code=_valid_code()), _Req(), user))
    assert e.value.status_code == 429
    assert fake.users.docs[0]["mfa_enabled"] is True


def test_mfa_recovery_code_consumed_atomically_once(fake):
    fake.users.docs.append(_mfa_user())
    fake.mfa_login_challenges.docs.extend(
        [_challenge("challenge-aaaa-xxxx"), _challenge("challenge-bbbb-xxxx")])
    res = run(server.mfa_login_verify(
        server.MfaVerifyIn(challenge_id="challenge-aaaa-xxxx",
                           code="AAAA1111-BBBB2222"), _Req(), Response()))
    assert res["mfa_verified"] is True
    assert res["recovery_codes_remaining"] == 0
    # Same recovery code through a second challenge: dead.
    with pytest.raises(HTTPException) as e:
        run(server.mfa_login_verify(
            server.MfaVerifyIn(challenge_id="challenge-bbbb-xxxx",
                               code="AAAA1111-BBBB2222"), _Req(), Response()))
    assert e.value.status_code == 401


def test_mfa_totp_replay_rejected(fake):
    fake.users.docs.append(_mfa_user())
    fake.mfa_login_challenges.docs.extend(
        [_challenge("challenge-aaaa-xxxx"), _challenge("challenge-bbbb-xxxx")])
    code = _valid_code()
    res = run(server.mfa_login_verify(
        server.MfaVerifyIn(challenge_id="challenge-aaaa-xxxx", code=code),
        _Req(), Response()))
    assert res["mfa_verified"] is True
    with pytest.raises(HTTPException) as e:
        run(server.mfa_login_verify(
            server.MfaVerifyIn(challenge_id="challenge-bbbb-xxxx", code=code),
            _Req(), Response()))
    assert e.value.status_code == 401  # replay inside window


# --------------------------------------------------------------- X OAuth
class _Resp:
    def __init__(self, payload, status=200):
        self._payload = payload
        self.status_code = status
        self.text = ""

    def json(self):
        if isinstance(self._payload, Exception):
            raise self._payload
        return self._payload


def _fake_httpx(monkeypatch, tok_payload, me_payload):
    class _Client:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def post(self, url, **kw):
            return _Resp(tok_payload)

        async def get(self, url, **kw):
            return _Resp(me_payload)

    monkeypatch.setattr(server.httpx, "AsyncClient", _Client)


def _x_state(fake, state="st-x", mobile=True):
    # Smoke16-A: POST callback is the WEB channel — a mobile state
    # there is rejected, so POST tests seed a bound web state.
    doc = {"state": state, "code_verifier": "v",
           "expires_at": NOW + timedelta(minutes=10)}
    if mobile:
        doc["mobile_redirect"] = "shaary://auth/callback"
    else:
        doc["browser_binding_hash"] = server._oauth_binding_hash("b-x")
    fake.x_oauth_states.docs.append(doc)


def test_x_callback_link_mismatch_409_not_nameerror(fake, monkeypatch):
    monkeypatch.setattr(server, "X_CLIENT_ID", "cid")
    monkeypatch.setattr(server, "X_CLIENT_SECRET", "sec")
    _x_state(fake, mobile=False)
    fake.users.docs.append({"id": "other", "email": "x_42@x.local",
                            "x_id": "99", "banned": False})
    _fake_httpx(monkeypatch, {"access_token": "t"},
                {"data": {"id": "42", "username": "bob"}})
    with pytest.raises(HTTPException) as e:
        run(server.x_oauth_callback(
            server.XCallbackIn(code="c", state="st-x", browser_binder="b-x"), _Req(), Response()))
    assert e.value.status_code == 409
    assert fake.users.docs[0]["x_id"] == "99"  # never re-pointed


def test_x_callback_banned_403_and_bad_provider_json(fake, monkeypatch):
    monkeypatch.setattr(server, "X_CLIENT_ID", "cid")
    monkeypatch.setattr(server, "X_CLIENT_SECRET", "sec")
    _x_state(fake, mobile=False)
    fake.users.docs.append({"id": "b1", "email": "x_42@x.local",
                            "x_id": "42", "banned": True})
    _fake_httpx(monkeypatch, {"access_token": "t"},
                {"data": {"id": 42, "username": "bob"}})
    with pytest.raises(HTTPException) as e:
        run(server.x_oauth_callback(
            server.XCallbackIn(code="c", state="st-x", browser_binder="b-x"), _Req(), Response()))
    assert e.value.status_code == 403
    # Non-JSON / non-object provider bodies fail cleanly, never 500.
    _x_state(fake, "st-y", mobile=False)
    _fake_httpx(monkeypatch, ValueError("no json"), ["list"])
    with pytest.raises(HTTPException) as e:
        run(server.x_oauth_callback(
            server.XCallbackIn(code="c", state="st-y", browser_binder="b-x"), _Req(), Response()))
    assert e.value.status_code == 401


def test_x_mobile_prechecks(fake, monkeypatch):
    # Not configured: state must NOT be burned.
    monkeypatch.setattr(server, "X_CLIENT_ID", "")
    monkeypatch.setattr(server, "X_CLIENT_SECRET", "")
    _x_state(fake)
    resp = run(server.x_oauth_callback_mobile(_Req(), code="c", state="st-x"))
    assert "error=not_configured" in resp.headers["location"]
    assert len(fake.x_oauth_states.docs) == 1
    # Banned / link-mismatch prechecks before mutation.
    monkeypatch.setattr(server, "X_CLIENT_ID", "cid")
    monkeypatch.setattr(server, "X_CLIENT_SECRET", "sec")
    fake.users.docs.append({"id": "b1", "email": "x_42@x.local",
                            "x_id": "99", "banned": False})
    _fake_httpx(monkeypatch, {"access_token": "t"},
                {"data": {"id": "42", "username": "bob"}})
    resp = run(server.x_oauth_callback_mobile(_Req(), code="c", state="st-x"))
    assert "error=account_link_required" in resp.headers["location"]
    assert fake.users.docs[0]["x_id"] == "99"


# --------------------------------------------------------------- push
TOK = "ExponentPushToken[abcdefghij123456]"


def test_push_token_atomic_claim_and_cap(fake):
    run(server.register_push_token(
        server.PushTokenIn(expo_token=TOK, platform="ios"), {"id": "u1"}))
    with pytest.raises(HTTPException) as e:
        run(server.register_push_token(
            server.PushTokenIn(expo_token=TOK, platform="android"),
            {"id": "u2"}))
    assert e.value.status_code == 409
    assert fake.push_tokens.docs[0]["user_id"] == "u1"
    # Re-register by owner is idempotent, not capped.
    run(server.register_push_token(
        server.PushTokenIn(expo_token=TOK, platform="ios"), {"id": "u1"}))
    assert len(fake.push_tokens.docs) == 1
    # Cap: 10 expo tokens max.
    for i in range(9):
        fake.push_tokens.docs.append(
            {"user_id": "u1", "kind": "expo",
             "expo_token": f"ExponentPushToken[cap{i:08d}xx]"})
    with pytest.raises(HTTPException) as e:
        run(server.register_push_token(
            server.PushTokenIn(
                expo_token="ExponentPushToken[newtoken12345]"),
            {"id": "u1"}))
    assert e.value.status_code == 409
    with pytest.raises(HTTPException) as e:
        run(server.register_push_token(
            server.PushTokenIn(expo_token=TOK, platform="windows"),
            {"id": "u1"}))
    assert e.value.status_code == 422
    with pytest.raises(ValidationError):
        server.PushTokenIn(expo_token="x" * 301)
    with pytest.raises(ValidationError):
        server.WebPushSubscriptionIn(
            endpoint="https://fcm.googleapis.com/" + "a" * 2100, keys={})


def test_web_push_claim_strips_extra_keys(fake):
    body = server.WebPushSubscriptionIn(
        endpoint="https://fcm.googleapis.com/fcm/send/abc",
        keys={"p256dh": "p" * 20, "auth": "a" * 20, "evil": "x" * 5000},
        user_agent="ua")
    run(server.web_push_subscribe(body, {"id": "u1"}))
    stored = fake.push_tokens.docs[0]["web_subscription"]
    assert set(stored["keys"]) == {"p256dh", "auth"}
    with pytest.raises(HTTPException) as e:
        run(server.web_push_subscribe(body, {"id": "u2"}))
    assert e.value.status_code == 409
    assert fake.push_tokens.docs[0]["user_id"] == "u1"


def test_logout_and_password_reset_delete_push_tokens(fake):
    fake.push_tokens.docs.extend([
        {"user_id": "u1", "kind": "expo", "expo_token": TOK},
        {"user_id": "u2", "kind": "expo", "expo_token": "other"}])
    fake.auth_sessions.docs.append(
        {"id": "sid1", "user_id": "u1", "revoked_at": None})
    token = server.create_access_token("u1", "u1@x.test", "user", "sid1")
    run(server.logout(_Req(headers={"Authorization": f"Bearer {token}"}),
                      Response()))
    assert [d["user_id"] for d in fake.push_tokens.docs] == ["u2"]
    # Password reset drops the recovered account's tokens too.
    fake.users.docs.append({"id": "u2", "email": "u2@x.test"})
    import hashlib
    fake.password_reset_tokens.docs.append({
        "token_hash": hashlib.sha256(b"reset-token-123").hexdigest(),
        "user_id": "u2", "used": False,
        "expires_at": NOW + timedelta(hours=1)})
    run(server.reset_password(server.ResetIn(
        token="reset-token-123", new_password="NewPass123!")))
    assert fake.push_tokens.docs == []


def test_push_write_rate_buckets():
    for method, path in [
            ("POST", "/api/push/register"),
            ("POST", "/api/push/web/subscribe"),
            ("POST", "/api/push/web/unsubscribe"),
            ("POST", "/api/push/unregister"),
            ("PUT", "/api/push/preferences"),
            ("PUT", "/api/users/me/notifications/settings")]:
        assert server._rl_kind(path, method) == "push_write", path


# --------------------------------------------------------------- prefs
def test_canonical_prefs_both_endpoints(fake):
    user = {"id": "u1", "notification_prefs": {"broadcasts": False,
                                                "comments": False}}
    a = run(server.get_notification_prefs(user=dict(user)))
    b = run(server.get_notif_settings(user=dict(user)))
    assert a == b
    # email_configured is read-only sender status, not a pref.
    assert isinstance(a.pop("email_configured"), bool)
    b.pop("email_configured", None)
    assert set(push_service.CANONICAL_NOTIFICATION_PREFS) <= set(a)
    assert set(a) - set(push_service.CANONICAL_NOTIFICATION_PREFS) == {
        "notifications_enabled", "email_notifications", "channels",
        "quiet_start", "quiet_end"}
    assert set(server.NotificationPrefsIn.model_fields) == set(a)
    assert set(server.NotifPrefsIn.model_fields) == set(a)
    # Legacy inheritance: deals/category rode broadcasts,
    # listing_questions rode comments; jobs/price default on.
    assert a["deals"] is False and a["category_alerts"] is False
    assert a["listing_questions"] is False
    assert a["jobs"] is True and a["price_alerts"] is True
    # Every canonical key round-trips through BOTH endpoints.
    for key in push_service.CANONICAL_NOTIFICATION_PREFS:
        fake.users.docs.clear()
        fake.users.docs.append({"id": "u1"})
        run(server.set_notification_prefs(
            server.NotificationPrefsIn(**{key: False}), {"id": "u1"}))
        assert fake.users.docs[0]["notification_prefs"][key] is False
        run(server.update_notif_settings(
            server.NotifPrefsIn(**{key: True}), {"id": "u1"}))
        assert fake.users.docs[0]["notification_prefs"][key] is True


def test_pref_sender_wiring():
    assert 'pref_key="category_alerts"' in inspect.getsource(
        server._notify_category_watchers)
    src = inspect.getsource(server)
    # U-007: every auction notice (bid/outbid/win/lose/close/buy-now)
    # flows through the one _auction_notify helper with the deals pref.
    assert src.count('pref_key="deals"') == 1
    assert 'async def _auction_notify(' in src
    for tpl in ("auction_new_bid", "auction_outbid", "auction_won",
                "auction_lost", "auction_buy_now_winner"):
        assert tpl in src, tpl
    assert 'pref_key="price_alerts"' in src
    assert 'pref_key="jobs"' in src


# --------------------------------------------------------------- cache/sessions
def test_auth_get_cache_headers_and_sessions_precedence(fake):
    fake.users.docs.append({"id": "u1", "mfa_enabled": False,
                            "mfa_recovery_hashes": []})
    resp = Response()
    run(server.mfa_status({"id": "u1"}, resp))
    assert resp.headers["cache-control"] == "private, no-store"
    for getter in (server.get_notification_prefs, server.get_notif_settings):
        resp = Response()
        run(getter({"id": "u1"}, resp))
        assert "no-store" in resp.headers["cache-control"]
    # Sessions: Bearer <redacted> sid wins over stale cookie sid.
    fake.auth_sessions.docs.extend([
        {"id": "sid-cookie", "user_id": "u1", "revoked_at": None,
         "expires_at": NOW + timedelta(days=1), "last_seen_at": NOW},
        {"id": "sid-bearer", "user_id": "u1", "revoked_at": None,
         "expires_at": NOW + timedelta(days=1), "last_seen_at": NOW}])
    cookie_tok = server.create_access_token(
        "u1", "u1@x.test", "user", "sid-cookie")
    bearer_tok = server.create_access_token(
        "u1", "u1@x.test", "user", "sid-bearer")
    resp = Response()
    out = run(server.auth_sessions(
        _Req(headers={"Authorization": f"Bearer {bearer_tok}"},
             cookies={"access_token": cookie_tok}),
        {"id": "u1"}, resp))
    current = {s["id"]: s["current"] for s in out["sessions"]}
    assert current == {"sid-cookie": False, "sid-bearer": True}
    assert "no-store" in resp.headers["cache-control"]


def test_oauth_starts_no_store(fake, monkeypatch):
    for _name in ("X_CLIENT_ID", "X_CLIENT_SECRET",
                  "SNAPCHAT_CLIENT_ID", "SNAPCHAT_CLIENT_SECRET",
                  "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET",
                  "APPLE_CLIENT_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID",
                  "APPLE_PRIVATE_KEY"):
        monkeypatch.setattr(server, _name, "cid")
    monkeypatch.setattr(server, "GOOGLE_REDIRECT_URI",
                        "https://backend.example/api/auth/google/callback")
    monkeypatch.setattr(server, "APPLE_REDIRECT_URI",
                        "https://backend.example/api/auth/apple/callback")
    for start in (server.x_oauth_start, server.snap_oauth_start,
                  server.google_oauth_start, server.apple_oauth_start):
        resp = Response()
        out = run(start(_Req(), resp))
        assert out["auth_url"] and out["state"]
        assert "no-store" in resp.headers["cache-control"], start.__name__


# --------------------------------------------------------------- OAuth dup/JWKS
class _DupColl(_Coll):
    """Insert loses the unique-email race once, winner appears."""
    def __init__(self, winner):
        super().__init__()
        self.winner = winner
        self.raced = False

    async def insert_one(self, doc):
        if not self.raced:
            self.raced = True
            self.docs.append(dict(self.winner))
            raise DuplicateKeyError("dup email")
        return await super().insert_one(doc)


def test_google_apple_duplicate_key_refetch(fake):
    fake.users = _DupColl({"id": "winner", "email": "g@x.test",
                           "google_sub": "sub1", "google_linked": True,
                           "email_verified": True, "banned": False})
    user = run(server._upsert_google_user(
        "g@x.test", "G", None, email_verified=True, google_sub="sub1"))
    assert user["id"] == "winner"
    fake.users = _DupColl({"id": "winner2", "email": "a@x.test",
                           "apple_id": "apple1", "apple_linked": True,
                           "email_verified": True, "banned": False})
    user = run(server._upsert_apple_user(
        "apple1", "a@x.test", "A", email_verified=True))
    assert user["id"] == "winner2"
    # Placeholder providers share the same re-fetch.
    fake.users = _DupColl({"id": "winner3", "email": "x_42@x.local",
                           "x_id": "42", "banned": False})
    user = run(server._oauth_placeholder_user(
        "x_id", "42", "x_42@x.local",
        {"id": "loser", "email": "x_42@x.local", "x_id": "42"},
        {"x_id": "42"}))
    assert user["id"] == "winner3"


def test_provider_json_guards():
    assert server._provider_json(_Resp({"a": 1})) == {"a": 1}
    assert server._provider_json(_Resp(["x"])) == {}
    assert server._provider_json(_Resp(ValueError("bad"))) == {}
    assert server._provider_dict("str") == {}
    assert server._provider_str({"x": 1}) == ""
    assert server._provider_str(42, 64) == "42"


def test_apple_jwks_cache_and_token_cap(monkeypatch):
    calls = {"n": 0}
    payload = {"keys": [{"kid": "k1", "kty": "RSA"}]}

    class _Client:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def get(self, url, **kw):
            calls["n"] += 1
            resp = _Resp(payload)
            resp.raise_for_status = lambda: None
            return resp

    monkeypatch.setattr(server.httpx, "AsyncClient", _Client)
    monkeypatch.setattr(server, "_apple_jwks_cache",
                        {"keys": None, "fetched_at": 0.0})
    assert run(server._apple_get_jwks()) == payload
    assert run(server._apple_get_jwks()) == payload
    assert calls["n"] == 1  # cached, not per-sign-in
    assert server._apple_jwks_key(payload, "k1")["kid"] == "k1"
    assert server._apple_jwks_key(payload, {"bad": 1}) is None
    with pytest.raises(ValidationError):
        server.AppleNativeIn(identity_token="x" * 8193)
