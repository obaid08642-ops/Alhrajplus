"""Smoke round 16-A: Apple native/JWKS, OAuth channel+binder+error
routing, placeholder emails, MFA/session push hygiene, digest
lease/markers/eligibility, start full-config, VAPID/root/push edges.
"""
import asyncio
import json
import time
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import HTTPException
from fastapi.responses import Response
from pymongo.errors import DuplicateKeyError

import security_ops as ops
import server


def run(coro):
    return asyncio.run(coro)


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

    def aggregate(self, pipeline):
        seen, rows = set(), []
        for d in self.docs:
            if d.get("status") == "active" and d.get("user_id") not in seen:
                seen.add(d.get("user_id"))
                rows.append({"_id": d.get("user_id")})
        return _Cursor(rows)

    async def count_documents(self, query):
        return sum(1 for d in self.docs if _match(d, query))

    async def insert_one(self, doc):
        self.docs.append(dict(doc))
        return SimpleNamespace(inserted_id=doc.get("id"))

    async def insert_many(self, docs):
        self.docs.extend(dict(d) for d in docs)
        return SimpleNamespace(inserted_ids=[])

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
                return SimpleNamespace(modified_count=1, matched_count=1,
                                       upserted_id=None)
        if upsert:
            # Simulate the unique _key index on settings.
            key = query.get("_key")
            if key and any(d.get("_key") == key for d in self.docs):
                raise DuplicateKeyError("dup _key")
            doc = {k: v for k, v in query.items()
                   if not k.startswith("$") and not isinstance(v, dict)}
            self._apply(doc, update)
            self.docs.append(doc)
            return SimpleNamespace(modified_count=0, matched_count=0,
                                   upserted_id="new")
        return SimpleNamespace(modified_count=0, matched_count=0,
                               upserted_id=None)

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

    def __getitem__(self, name):
        return getattr(self, name)


class _Req:
    def __init__(self, headers=None, cookies=None, form=None):
        self.headers = headers or {}
        self.cookies = cookies or {}
        self.base_url = "https://backend.example/"
        self.client = None
        self._form = form or {}

    async def form(self):
        return self._form


@pytest.fixture
def fake(monkeypatch):
    db = _DB()
    monkeypatch.setattr(server, "db", db)
    return db


def _state(state="st-1", binder="binder-1", **extra):
    return {"state": state, "code_verifier": "v",
            "browser_binding_hash": server._oauth_binding_hash(binder),
            "expires_at": datetime.now(timezone.utc) + timedelta(minutes=10),
            **extra}


def _mobile_state(state="st-m"):
    return {"state": state, "code_verifier": "v",
            "mobile_redirect": "harajplus://auth/callback",
            "expires_at": datetime.now(timezone.utc) + timedelta(minutes=10)}


# ---------------------------------------------------------- placeholder email

def test_placeholder_email_helper():
    assert server._is_placeholder_email("x_1@x.local")
    assert server._is_placeholder_email("a@sub.snapchat.local")
    assert server._is_placeholder_email("a@local")
    assert not server._is_placeholder_email("a@example.com")
    assert not server._is_placeholder_email("a@local.example.com")
    assert not server._is_placeholder_email("")
    with pytest.raises(HTTPException) as exc:
        server._assert_not_placeholder_email("x@apple.local")
    assert exc.value.status_code == 422


def test_email_change_placeholder_clash_and_reset(fake):
    fake.users.docs.append({"id": "u1", "email": "u1@example.com",
                            "email_verified": True, "country_code": "SA",
                            "password_hash": server.hash_password(
                                "StrongPass@123")})
    fake.users.docs.append({"id": "u2", "email": "u2@example.com",
                            "country_code": "SA"})
    user = dict(fake.users.docs[0])
    # EmailStr rejects special-use .local at the model (422 at the
    # route); the handler guard is defense-in-depth behind it.
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        server.MeUpdateIn(email="x_9@x.local")
    with pytest.raises(HTTPException) as exc:
        run(server.update_me(
            server.MeUpdateIn(email="u2@example.com",
                              current_password="StrongPass@123"),
            _Req(), user))
    assert exc.value.status_code == 409
    # Round16-D: no step-up proof -> 403.
    with pytest.raises(HTTPException) as exc:
        run(server.update_me(
            server.MeUpdateIn(email="New@Example.com"), _Req(), user))
    assert exc.value.status_code == 403
    out = run(server.update_me(
        server.MeUpdateIn(email="New@Example.com",
                          current_password="StrongPass@123"),
        _Req(), user))
    assert out["email"] == "new@example.com"
    assert out["email_verified"] is False


# ---------------------------------------------------------- start full config

@pytest.mark.parametrize("start,attrs", [
    ("x_oauth_start", {"X_CLIENT_ID": "cid", "X_CLIENT_SECRET": ""}),
    ("snap_oauth_start",
     {"SNAPCHAT_CLIENT_ID": "cid", "SNAPCHAT_CLIENT_SECRET": ""}),
    ("google_oauth_start",
     {"GOOGLE_CLIENT_ID": "cid", "GOOGLE_CLIENT_SECRET": "s",
      "GOOGLE_REDIRECT_URI": ""}),
    ("apple_oauth_start",
     {"APPLE_CLIENT_ID": "cid", "APPLE_TEAM_ID": "",
      "APPLE_KEY_ID": "", "APPLE_PRIVATE_KEY": "",
      "APPLE_REDIRECT_URI": ""}),
])
def test_start_partial_config_503(fake, monkeypatch, start, attrs):
    for k, v in attrs.items():
        monkeypatch.setattr(server, k, v)
    with pytest.raises(HTTPException) as exc:
        run(getattr(server, start)(_Req(), Response()))
    assert exc.value.status_code == 503


# ---------------------------------------------------------- channel + binder

def test_channel_mismatch_rejected_row_kept(fake):
    coll = _Coll([_state("web"), _mobile_state("mob")])
    rec, _exp, failed = run(server._verify_and_claim_oauth_state(
        coll, "x", "mob", _Req(), presented_binder="binder-1",
        expect_channel="web"))
    assert rec is None and failed and len(coll.docs) == 2
    rec, _exp, failed = run(server._verify_and_claim_oauth_state(
        coll, "x", "web", _Req(cookies={"oauth_state_x": "binder-1"}),
        expect_channel="mobile"))
    assert rec is None and failed and len(coll.docs) == 2


class _FakeResp:
    def __init__(self, payload):
        self.status_code = 200
        self._payload = payload
        self.text = ""

    def json(self):
        return self._payload


class _FakeHttpx:
    def __init__(self, *a, **kw):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def post(self, url, **kw):
        return _FakeResp({"access_token": "xtok"})

    async def get(self, url, **kw):
        return _FakeResp({"data": {"id": "x1", "username": "xu",
                                    "name": "X User"}})


def test_presented_binder_sets_no_auth_cookies(fake, monkeypatch):
    monkeypatch.setattr(server, "X_CLIENT_ID", "cid")
    monkeypatch.setattr(server, "X_CLIENT_SECRET", "sec")
    monkeypatch.setattr(server.httpx, "AsyncClient", _FakeHttpx)
    fake.x_oauth_states.docs.append(_state())
    resp = Response()
    out = run(server.x_oauth_callback(
        server.XCallbackIn(code="c", state="st-1",
                           browser_binder="binder-1"), _Req(), resp))
    assert out["access_token"]
    assert "access_token=" not in resp.headers.get("set-cookie", "")


def test_cookie_binder_sets_auth_cookies(fake, monkeypatch):
    monkeypatch.setattr(server, "X_CLIENT_ID", "cid")
    monkeypatch.setattr(server, "X_CLIENT_SECRET", "sec")
    monkeypatch.setattr(server.httpx, "AsyncClient", _FakeHttpx)
    fake.x_oauth_states.docs.append(_state())
    resp = Response()
    out = run(server.x_oauth_callback(
        server.XCallbackIn(code="c", state="st-1",
                           browser_binder="binder-1"),
        _Req(cookies={"oauth_state_x": "binder-1"}), resp))
    assert out["access_token"]
    _cookies = b" ".join(v for k, v in resp.raw_headers
                          if k == b"set-cookie").decode()
    assert "access_token=" in _cookies


def test_mobile_state_on_post_callback_rejected(fake, monkeypatch):
    monkeypatch.setattr(server, "X_CLIENT_ID", "cid")
    monkeypatch.setattr(server, "X_CLIENT_SECRET", "sec")
    fake.x_oauth_states.docs.append(_mobile_state())
    with pytest.raises(HTTPException) as exc:
        run(server.x_oauth_callback(
            server.XCallbackIn(code="c", state="st-m",
                               browser_binder="binder-1"),
            _Req(), Response()))
    assert exc.value.status_code == 400
    assert len(fake.x_oauth_states.docs) == 1


# ---------------------------------------------------------- error routing

def test_google_mobile_error_deep_link_state_echo(fake):
    fake.google_oauth_states.docs.append(_mobile_state())
    resp = run(server.google_oauth_callback(
        _Req(), state="st-m", error="access_denied"))
    loc = resp.headers["location"]
    assert loc.startswith(
        "harajplus://auth/callback?error=access_denied")
    assert "state=st-m" in loc
    assert "no-store" in resp.headers["cache-control"]
    assert fake.google_oauth_states.docs == []


def test_google_web_error_unbound_not_consumed(fake):
    fake.google_oauth_states.docs.append(_state())
    resp = run(server.google_oauth_callback(
        _Req(), state="st-1", error="access_denied"))
    assert "error=invalid_state" in resp.headers["location"]
    assert len(fake.google_oauth_states.docs) == 1


def test_x_web_state_on_mobile_redirect_rejected(fake):
    fake.x_oauth_states.docs.append(_state())
    resp = run(server.x_oauth_callback_mobile(
        _Req(), code="c", state="st-1"))
    assert "error=invalid_state" in resp.headers["location"]
    assert "harajplus://" not in resp.headers["location"]
    assert len(fake.x_oauth_states.docs) == 1


def test_snap_web_state_on_mobile_alias_rejected(fake):
    fake.snap_oauth_states.docs.append(_state())
    resp = run(server.snap_oauth_callback_mobile(
        _Req(), code="c", state="st-1"))
    assert "error=invalid_state" in resp.headers["location"]
    assert len(fake.snap_oauth_states.docs) == 1


def test_apple_mobile_error_deep_link_state_echo(fake):
    fake.apple_oauth_states.docs.append(_mobile_state())
    resp = run(server.apple_oauth_callback(_Req(form={
        "error": "user_cancelled_authorize", "state": "st-m"})))
    loc = resp.headers["location"]
    assert loc.startswith("harajplus://auth/callback?error=")
    assert "state=st-m" in loc
    assert resp.status_code == 303
    assert fake.apple_oauth_states.docs == []


# ---------------------------------------------------------- Apple native/JWKS

@pytest.fixture
def apple_key(monkeypatch):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
    jwk["kid"] = "kid16"
    monkeypatch.setattr(server, "APPLE_CLIENT_ID", "app.example")
    monkeypatch.setattr(server, "_apple_jwks_cache", {
        "keys": {"keys": [jwk]}, "fetched_at": time.time(),
        "force_attempted_at": 0.0})
    return key


def _apple_token(key, sub="sub.1", email="a@example.com",
                 verified=True, nonce=None):
    claims = {"sub": sub, "aud": "app.example",
              "iss": "https://appleid.apple.com",
              "iat": int(time.time()), "exp": int(time.time()) + 600}
    if email:
        claims["email"] = email
        claims["email_verified"] = verified
    if nonce:
        claims["nonce"] = nonce
    return jwt.encode(claims, key, algorithm="RS256",
                      headers={"kid": "kid16"})


def test_apple_native_verify_nonce_replay(fake, apple_key):
    tok = _apple_token(apple_key, nonce="n1")
    out = run(server.apple_native_signin(
        server.AppleNativeIn(identity_token=tok, nonce="n1"), _Req()))
    assert out["access_token"]
    assert len(fake.apple_native_token_replays.docs) == 1
    # Replay of the same bearer token mints no second session.
    with pytest.raises(HTTPException) as exc:
        run(server.apple_native_signin(
            server.AppleNativeIn(identity_token=tok, nonce="n1"), _Req()))
    assert exc.value.status_code == 401
    # Nonce mismatch on a fresh token.
    tok2 = _apple_token(apple_key, sub="sub.2", email="b@example.com",
                        nonce="real")
    with pytest.raises(HTTPException) as exc:
        run(server.apple_native_signin(
            server.AppleNativeIn(identity_token=tok2, nonce="wrong"),
            _Req()))
    assert exc.value.status_code == 401


def test_apple_native_no_nonce_client_still_works(fake, apple_key):
    tok = _apple_token(apple_key, sub="sub.3", email="c@example.com")
    out = run(server.apple_native_signin(
        server.AppleNativeIn(identity_token=tok), _Req()))
    assert out["access_token"]


def test_apple_unverified_email_squatting_rejected(fake, apple_key):
    tok = _apple_token(apple_key, sub="sub.4",
                       email="victim@example.com", verified=False)
    with pytest.raises(HTTPException) as exc:
        run(server.apple_native_signin(
            server.AppleNativeIn(identity_token=tok), _Req()))
    assert exc.value.status_code == 403
    assert fake.users.docs == []


def test_apple_no_email_placeholder_not_verified(fake, apple_key):
    tok = _apple_token(apple_key, sub="sub.5", email=None)
    out = run(server.apple_native_signin(
        server.AppleNativeIn(identity_token=tok), _Req()))
    assert out["user"]["email"].endswith("@apple.local")
    assert out["user"]["email_verified"] is False


def test_jwks_force_refresh_rate_limited(monkeypatch):
    monkeypatch.setattr(server, "_apple_jwks_cache", {
        "keys": {"keys": [{"kid": "k1"}]}, "fetched_at": time.time(),
        "force_attempted_at": 0.0})
    fetches = []

    class Boom:
        def __init__(self, *a, **kw):
            fetches.append(1)
            raise RuntimeError("must not fetch")

    monkeypatch.setattr(server.httpx, "AsyncClient", Boom)
    out = run(server._apple_get_jwks(force=True))
    assert out["keys"][0]["kid"] == "k1"
    assert fetches == []


def test_jwks_recheck_in_lock(monkeypatch):
    monkeypatch.setattr(server, "_apple_jwks_cache", {
        "keys": {"keys": [{"kid": "old"}]},
        "fetched_at": time.time() - 7200, "force_attempted_at": 0.0})
    fetches = []

    class Boom:
        def __init__(self, *a, **kw):
            fetches.append(1)
            raise RuntimeError("must not fetch")

    monkeypatch.setattr(server.httpx, "AsyncClient", Boom)

    async def scenario():
        await server._apple_jwks_lock.acquire()
        task = asyncio.create_task(server._apple_get_jwks(force=True))
        await asyncio.sleep(0.05)
        # Another coroutine refreshed while we waited on the lock.
        server._apple_jwks_cache.update({
            "keys": {"keys": [{"kid": "new"}]},
            "fetched_at": time.time()})
        server._apple_jwks_lock.release()
        return await task

    out = run(scenario())
    assert out["keys"][0]["kid"] == "new"
    assert fetches == []


# ---------------------------------------------------------- MFA/session/push

def test_mfa_disable_deletes_push_tokens(fake):
    fake.users.docs.append({
        "id": "u1", "email": "u1@example.com", "mfa_enabled": True,
        "mfa_secret": server._mfa_encrypt("JBSWY3DPEHPK3PXP"),
        "mfa_recovery_hashes": [
            server._recovery_code_hash("AAAA1111-BBBB2222")]})
    fake.push_tokens.docs.append({"user_id": "u1", "expo_token": "t"})
    fake.auth_sessions.docs.append(
        {"id": "s1", "user_id": "u1", "revoked_at": None})
    out = run(server.mfa_disable(
        server.MfaDisableIn(code="AAAA1111-BBBB2222"), _Req(),
        {"id": "u1"}, Response()))
    assert out["enabled"] is False
    assert fake.push_tokens.docs == []
    assert fake.auth_sessions.docs[0]["revoked_at"] is not None


def test_session_revoke_idempotent_and_current_push(fake):
    fake.auth_sessions.docs.append(
        {"id": "s1", "user_id": "u1", "revoked_at": None})
    fake.push_tokens.docs.append({"user_id": "u1", "expo_token": "t"})
    tok = server.create_access_token("u1", "u1@example.com", "user", "s1")
    req = _Req(headers={"Authorization": f"Bearer {tok}"})
    out = run(server.auth_session_revoke("s1", req, {"id": "u1"},
                                         Response()))
    assert out == {"success": True, "current": True,
                   "already_revoked": False}
    assert fake.push_tokens.docs == []
    out2 = run(server.auth_session_revoke("s1", req, {"id": "u1"},
                                          Response()))
    assert out2["already_revoked"] is True
    with pytest.raises(HTTPException) as exc:
        run(server.auth_session_revoke("nope", req, {"id": "u1"},
                                       Response()))
    assert exc.value.status_code == 404


def test_push_unregister_strips(fake):
    fake.push_tokens.docs.append(
        {"user_id": "u1", "expo_token": "ExponentPushToken[abc]"})
    out = run(server.unregister_push_token_body(
        server.PushUnregisterIn(
            expo_token="  ExponentPushToken[abc]  "), {"id": "u1"},
        Response()))
    assert out["deleted"] is True
    fake.push_tokens.docs.append(
        {"user_id": "u1", "expo_token": "ExponentPushToken[abc]"})
    out = run(server.unregister_push_token(
        " ExponentPushToken[abc] ", {"id": "u1"}, Response()))
    assert out["deleted"] is True


def test_vapid_empty_503_no_store(monkeypatch):
    monkeypatch.setattr(server, "VAPID_PUBLIC_KEY", "")
    resp = run(server.get_vapid_public_key(Response()))
    assert resp.status_code == 503
    assert "no-store" in resp.headers["cache-control"]
    assert server._rl_kind("/api/push/web/vapid-public-key") == "meta"
    assert server._rl_kind("/api/") == "meta"


def test_root_api_no_store():
    resp = Response()
    out = run(server.root(resp))
    assert out["status"] == "ok"
    assert "no-store" in resp.headers["cache-control"]


# ---------------------------------------------------------- digest

def test_digest_lease_reclaim_and_completed(fake):
    _t1 = run(ops.claim_daily_digest(fake, "2099-01-01"))
    assert isinstance(_t1, str) and _t1
    assert run(ops.claim_daily_digest(fake, "2099-01-01")) is False
    fake.settings.docs[0]["value"]["lease_expires_at"] = (
        "2000-01-01T00:00:00+00:00")
    _t2 = run(ops.claim_daily_digest(fake, "2099-01-01"))
    assert isinstance(_t2, str) and _t2 != _t1
    # Stale holder fenced out; current holder completes.
    assert run(ops.complete_daily_digest(fake, "2099-01-01", _t1)) is False
    assert run(ops.release_daily_digest(fake, "2099-01-01", _t1)) is False
    assert run(ops.complete_daily_digest(fake, "2099-01-01", _t2)) is True
    fake.settings.docs[0]["value"]["lease_expires_at"] = (
        "2000-01-01T00:00:00+00:00")
    assert run(ops.claim_daily_digest(fake, "2099-01-01")) is False


def _seed_digest(fake):
    rows = [("ok", "ok@example.com", True, False),
            ("unver", "unver@example.com", False, False),
            ("local", "x_1@x.local", True, False),
            ("banned", "ban@example.com", True, True)]
    for tag, email, ver, ban in rows:
        fake.users.docs.append({
            "id": f"u-{tag}", "name": "D", "email": email,
            "email_verified": ver, "banned": ban, "language": "ar"})
        fake.listings.docs.append({
            "id": f"l-{tag}", "user_id": f"u-{tag}",
            "status": "active", "title": "T", "views": 1})


def test_digest_run_skips_and_markers(fake, monkeypatch):
    _seed_digest(fake)
    sent_to = []

    async def fake_send(uid, **kw):
        sent_to.append(uid)
        return True

    monkeypatch.setattr(server, "send_daily_digest_to", fake_send)
    out = run(server._run_daily_digest("2099-02-01"))
    assert out["sent"] == 1 and out["skipped"] == 3
    assert out["failed"] == 0 and sent_to == ["u-ok"]
    out2 = run(server._run_daily_digest("2099-02-01"))
    assert out2["sent"] == 0 and out2["already_sent"] == 1
    assert sent_to == ["u-ok"]


def test_digest_cron_all_fail_releases_then_completes(
        fake, monkeypatch):
    _seed_digest(fake)
    monkeypatch.setenv("CRON_SECRET", "s3cret")
    req = SimpleNamespace(headers={"X-Cron-Secret": "s3cret"})

    async def fail_send(uid, **kw):
        return False

    monkeypatch.setattr(server, "send_daily_digest_to", fail_send)
    out = run(server.cron_daily_digest(req))
    assert out["failed"] == 1 and out["retryable"] is True
    assert fake.settings.docs == []  # lease released for retry

    async def ok_send(uid, **kw):
        return True

    monkeypatch.setattr(server, "send_daily_digest_to", ok_send)
    out = run(server.cron_daily_digest(req))
    assert out["sent"] == 1 and out["failed"] == 0
    out2 = run(server.cron_daily_digest(req))
    assert out2["already_sent_today"] is True
