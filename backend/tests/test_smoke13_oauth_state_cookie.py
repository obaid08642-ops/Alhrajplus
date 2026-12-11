"""Smoke round 13 slice A: OAuth state cookie login-CSRF binding.

Web OAuth states are bound to the initiating browser by an
httpOnly SameSite=None; Secure cookie whose binder hash is stored
on the state row; missing/mismatched binder fails closed without
consuming the row. Mobile deep-link flows are exempt from the
cookie (no browser jar spans app -> in-app browser -> callback)
and are bound app-side by the echoed state instead.
"""
import asyncio
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.responses import Response

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import server


def run(coro):
    return asyncio.run(coro)


class FakeCollection:
    def __init__(self, docs=None):
        self.docs = [dict(d) for d in (docs or [])]

    @staticmethod
    def _match(doc, query):
        return all(doc.get(k) == v for k, v in query.items())

    async def find_one(self, query, projection=None, sort=None):
        for doc in self.docs:
            if self._match(doc, query):
                return dict(doc)
        return None

    async def find_one_and_delete(self, query):
        for i, doc in enumerate(self.docs):
            if self._match(doc, query):
                return self.docs.pop(i)
        return None

    async def insert_one(self, doc):
        self.docs.append(dict(doc))
        return SimpleNamespace(inserted_id=doc.get("id"))


class FakeDB:
    def __init__(self):
        self._collections = {}

    def __getattr__(self, name):
        return self._collections.setdefault(name, FakeCollection())


@pytest.fixture
def fake_db(monkeypatch):
    db = FakeDB()
    monkeypatch.setattr(server, "db", db)
    return db


def req(headers=None, cookies=None, form=None):
    async def _form():
        return form or {}
    return SimpleNamespace(
        headers=headers or {}, cookies=cookies or {},
        base_url="https://backend.example/", client=None, form=_form)


def bound_state(state="st-1", binder="binder-1", **extra):
    return {"state": state, "code_verifier": "v",
            "browser_binding_hash": server._oauth_binding_hash(binder),
            "expires_at": datetime.now(timezone.utc) + timedelta(minutes=10),
            **extra}


def legacy_state(state="st-1", **extra):
    return {"state": state, "code_verifier": "v",
            "expires_at": datetime.now(timezone.utc) + timedelta(minutes=10),
            **extra}


# --- cookie attributes -------------------------------------------------------

def test_state_cookie_attributes():
    resp = Response()
    server._set_oauth_state_cookie(resp, "apple", "binder-1")
    header = resp.headers["set-cookie"]
    assert header.startswith("oauth_state_apple=binder-1")
    for attr in ("HttpOnly", "Secure", "SameSite=none",
                 "Max-Age=600", "Path=/api/auth/apple"):
        assert attr in header, header
    # Partitioned would key the cookie to the frontend top-level
    # site and withhold it at the backend callback: never set it.
    assert "Partitioned" not in header


# --- start: web binds, mobile exempt ----------------------------------------

def test_google_start_web_sets_cookie_and_hash(fake_db, monkeypatch):
    monkeypatch.setattr(server, "GOOGLE_CLIENT_ID", "gid")
    monkeypatch.setattr(server, "GOOGLE_CLIENT_SECRET", "gsecret")
    monkeypatch.setattr(server, "GOOGLE_REDIRECT_URI",
                        "https://backend.example/api/auth/google/callback")
    resp = Response()
    out = run(server.google_oauth_start(req(), resp))
    assert out["state"] in out["auth_url"]
    assert "browser_binder" not in out  # binder stays httpOnly-only
    header = resp.headers["set-cookie"]
    assert header.startswith("oauth_state_google=")
    binder = header.split(";", 1)[0].split("=", 1)[1]
    row = fake_db.google_oauth_states.docs[0]
    assert row["browser_binding_hash"] == server._oauth_binding_hash(binder)
    assert row["browser_binding_hash"] != binder


def test_google_start_mobile_no_cookie_no_binding(fake_db, monkeypatch):
    monkeypatch.setattr(server, "GOOGLE_CLIENT_ID", "gid")
    monkeypatch.setattr(server, "GOOGLE_CLIENT_SECRET", "gsecret")
    monkeypatch.setattr(server, "GOOGLE_REDIRECT_URI",
                        "https://backend.example/api/auth/google/callback")
    resp = Response()
    out = run(server.google_oauth_start(
        req(), resp, mobile_redirect="harajplus://auth/callback"))
    assert out["state"]
    assert "set-cookie" not in resp.headers
    assert "browser_binding_hash" not in fake_db.google_oauth_states.docs[0]


def test_x_start_returns_binder_for_session_storage(fake_db, monkeypatch):
    monkeypatch.setattr(server, "X_CLIENT_ID", "xid")
    monkeypatch.setattr(server, "X_CLIENT_SECRET", "xsecret")
    resp = Response()
    out = run(server.x_oauth_start(req(), resp))
    assert out["browser_binder"]
    row = fake_db.x_oauth_states.docs[0]
    assert row["browser_binding_hash"] == server._oauth_binding_hash(
        out["browser_binder"])
    assert resp.headers["set-cookie"].startswith("oauth_state_x=")


def test_apple_start_browser_redirect_bounces_to_callback_host(
        fake_db, monkeypatch):
    monkeypatch.setattr(server, "APPLE_CLIENT_ID", "aid")
    monkeypatch.setattr(server, "APPLE_TEAM_ID", "team")
    monkeypatch.setattr(server, "APPLE_KEY_ID", "key")
    monkeypatch.setattr(server, "APPLE_PRIVATE_KEY", "pem")
    monkeypatch.setattr(
        server, "APPLE_REDIRECT_URI",
        "https://backend.example/api/auth/apple/callback")
    # Start reached through the frontend same-origin proxy: bounce
    # to the callback host before minting state, so the cookie is
    # stored where the Apple form_post will actually send it.
    resp = run(server.apple_oauth_start(
        req(headers={"host": "www.frontend.example"}), Response(),
        browser_redirect=1))
    assert resp.headers["location"] == (
        "https://backend.example/api/auth/apple/start?browser_redirect=1")
    assert fake_db.apple_oauth_states.docs == []


def test_apple_start_browser_redirect_sets_cookie_on_redirect(
        fake_db, monkeypatch):
    monkeypatch.setattr(server, "APPLE_CLIENT_ID", "aid")
    monkeypatch.setattr(server, "APPLE_TEAM_ID", "team")
    monkeypatch.setattr(server, "APPLE_KEY_ID", "key")
    monkeypatch.setattr(server, "APPLE_PRIVATE_KEY", "pem")
    monkeypatch.setattr(
        server, "APPLE_REDIRECT_URI",
        "https://backend.example/api/auth/apple/callback")
    resp = run(server.apple_oauth_start(
        req(headers={"host": "backend.example"}), Response(),
        browser_redirect=1))
    assert resp.headers["location"].startswith(
        "https://appleid.apple.com/auth/authorize")
    header = resp.headers["set-cookie"]
    assert header.startswith("oauth_state_apple=")
    assert "SameSite=none" in header  # form_post is a cross-site POST


# --- callback: mismatch/missing fail closed, row not consumed ----------------

def test_google_callback_missing_cookie_rejected_row_kept(fake_db):
    fake_db.google_oauth_states.docs.append(bound_state())
    resp = run(server.google_oauth_callback(req(), code="c", state="st-1"))
    assert "error=invalid_state" in resp.headers["location"]
    assert len(fake_db.google_oauth_states.docs) == 1


def test_google_callback_wrong_cookie_rejected_row_kept(fake_db):
    fake_db.google_oauth_states.docs.append(bound_state())
    resp = run(server.google_oauth_callback(
        req(cookies={"oauth_state_google": "attacker-binder"}),
        code="c", state="st-1"))
    assert "error=invalid_state" in resp.headers["location"]
    assert len(fake_db.google_oauth_states.docs) == 1


def test_google_callback_correct_cookie_proceeds(fake_db, monkeypatch):
    # Secret unset: reaching server_misconfigured proves the binding
    # check passed. Smoke15-A: the config precheck peeks, so the
    # one-time state is NOT burned by a misconfigured server.
    monkeypatch.setattr(server, "GOOGLE_CLIENT_ID", "")
    monkeypatch.setattr(server, "GOOGLE_CLIENT_SECRET", "")
    fake_db.google_oauth_states.docs.append(bound_state())
    resp = run(server.google_oauth_callback(
        req(cookies={"oauth_state_google": "binder-1"}),
        code="c", state="st-1"))
    assert "error=server_misconfigured" in resp.headers["location"]
    assert len(fake_db.google_oauth_states.docs) == 1


def test_google_callback_legacy_unbound_web_row_fails_closed(fake_db):
    fake_db.google_oauth_states.docs.append(legacy_state())
    resp = run(server.google_oauth_callback(
        req(cookies={"oauth_state_google": "binder-1"}),
        code="c", state="st-1"))
    assert "error=invalid_state" in resp.headers["location"]
    assert len(fake_db.google_oauth_states.docs) == 1


def test_google_callback_mobile_row_exempt_from_cookie(
        fake_db, monkeypatch):
    monkeypatch.setattr(server, "GOOGLE_CLIENT_ID", "")
    monkeypatch.setattr(server, "GOOGLE_CLIENT_SECRET", "")
    fake_db.google_oauth_states.docs.append(
        legacy_state(mobile_redirect="harajplus://auth/callback"))
    resp = run(server.google_oauth_callback(req(), code="c", state="st-1"))
    # Smoke16-A: mobile errors route to the deep link + state echo.
    assert resp.headers["location"].startswith(
        "harajplus://auth/callback?error=server_misconfigured")
    assert "state=st-1" in resp.headers["location"]
    assert len(fake_db.google_oauth_states.docs) == 1


def test_apple_callback_missing_cookie_rejected_row_kept(fake_db):
    fake_db.apple_oauth_states.docs.append(bound_state())
    resp = run(server.apple_oauth_callback(
        req(form={"code": "c", "state": "st-1"})))
    assert resp.status_code == 303
    assert "error=invalid_state" in resp.headers["location"]
    assert len(fake_db.apple_oauth_states.docs) == 1


def test_apple_callback_correct_cookie_proceeds(fake_db, monkeypatch):
    def _no_secret():
        raise HTTPException(503, "not configured")
    monkeypatch.setattr(server, "_apple_make_client_secret", _no_secret)
    fake_db.apple_oauth_states.docs.append(bound_state())
    resp = run(server.apple_oauth_callback(req(
        cookies={"oauth_state_apple": "binder-1"},
        form={"code": "c", "state": "st-1"})))
    assert "error=server_misconfigured" in resp.headers["location"]
    # Smoke16-A: config precheck peeks; state is not burned.
    assert len(fake_db.apple_oauth_states.docs) == 1


def test_snap_get_callback_missing_cookie_rejected_row_kept(fake_db):
    fake_db.snap_oauth_states.docs.append(bound_state())
    resp = run(server.snap_oauth_callback_get(req(), code="c", state="st-1"))
    assert "error=invalid_state" in resp.headers["location"]
    assert "access_token" not in resp.headers["location"]
    assert len(fake_db.snap_oauth_states.docs) == 1


def test_x_post_callback_requires_binder_or_cookie(fake_db, monkeypatch):
    monkeypatch.setattr(server, "X_CLIENT_ID", "xid")
    monkeypatch.setattr(server, "X_CLIENT_SECRET", "xsecret")
    fake_db.x_oauth_states.docs.append(bound_state())
    with pytest.raises(HTTPException) as exc:
        run(server.x_oauth_callback(
            server.XCallbackIn(code="c", state="st-1"), req(), Response()))
    assert exc.value.status_code == 400
    assert len(fake_db.x_oauth_states.docs) == 1  # not consumed


class _FakeHttpxResponse:
    def __init__(self, status_code, payload):
        self.status_code = status_code
        self._payload = payload
        self.text = ""

    def json(self):
        return self._payload


class _FakeHttpxClient:
    def __init__(self, *a, **kw):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def post(self, url, **kw):
        return _FakeHttpxResponse(401, {})

    async def get(self, url, **kw):
        return _FakeHttpxResponse(401, {})


def test_x_post_callback_presented_binder_proceeds(fake_db, monkeypatch):
    monkeypatch.setattr(server, "X_CLIENT_ID", "xid")
    monkeypatch.setattr(server, "X_CLIENT_SECRET", "xsecret")
    monkeypatch.setattr(server.httpx, "AsyncClient", _FakeHttpxClient)
    fake_db.x_oauth_states.docs.append(bound_state())
    # Token exchange 401 proves binding passed and state was claimed.
    with pytest.raises(HTTPException) as exc:
        run(server.x_oauth_callback(
            server.XCallbackIn(code="c", state="st-1",
                               browser_binder="binder-1"),
            req(), Response()))
    assert exc.value.status_code == 401
    assert fake_db.x_oauth_states.docs == []


def test_snap_post_callback_wrong_binder_rejected(fake_db, monkeypatch):
    monkeypatch.setattr(server, "SNAPCHAT_CLIENT_ID", "sid")
    monkeypatch.setattr(server, "SNAPCHAT_CLIENT_SECRET", "ssecret")
    fake_db.snap_oauth_states.docs.append(bound_state())
    with pytest.raises(HTTPException) as exc:
        run(server.snap_oauth_callback(
            server.SnapCallbackIn(code="c", state="st-1",
                                  browser_binder="wrong"),
            req(), Response()))
    assert exc.value.status_code == 400
    assert len(fake_db.snap_oauth_states.docs) == 1


def test_verify_helper_mobile_exempt_and_web_bound(fake_db):
    coll = FakeCollection([
        bound_state("web"), legacy_state(
            "mob", mobile_redirect="harajplus://auth/callback")])
    rec, expired, failed = run(server._verify_and_claim_oauth_state(
        coll, "google", "web", req()))
    assert rec is None and failed is True and len(coll.docs) == 2
    rec, expired, failed = run(server._verify_and_claim_oauth_state(
        coll, "google", "mob", req()))
    assert rec["state"] == "mob" and failed is False


# --- frontend/mobile coordination contract -----------------------------------

def test_frontend_mobile_pending_binding_wired():
    root = Path(__file__).resolve().parents[2]
    auth_js = (root / "frontend/src/pages/Auth.js").read_text()
    assert "browser_redirect=1" in auth_js
    assert "markOAuthPending" in auth_js
    callback = (root / "frontend/src/components/AuthCallback.js").read_text()
    assert "consumeOAuthPending" in callback
    x_callback = (root / "frontend/src/pages/XAuthCallback.js").read_text()
    assert "consumeOAuthBinder" in x_callback
    social = (root / "mobile/src/socialAuth.js").read_text()
    assert "markOAuthPending" in social and "consumeOAuthPending" in social
    mobile_ctx = (root / "mobile/src/AuthContext.js").read_text()
    assert "consumeOAuthPending" in mobile_ctx
