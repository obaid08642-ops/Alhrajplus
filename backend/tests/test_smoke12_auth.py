"""Smoke round 12 slice A: OAuth/auth family root-cause regressions.

Covers: OAuth state expiry on GET callbacks (previously unchecked;
apple_oauth_states has no TTL index), atomic one-time state claim,
provider `error` reflection into redirect targets, logout revoking
sessions presented via expired access / refresh cookie / Bearer
shadowed by a stale cookie, Google `sub` binding (recycled email),
banned-account mutation on link, provider profile-field cleaning,
resend-verification to OAuth placeholder addresses, and the
account-deletion country stamp.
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
        for key, value in query.items():
            if key == "$or":
                if not any(FakeCollection._match(doc, q) for q in value):
                    return False
            elif doc.get(key) != value:
                return False
        return True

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

    async def update_one(self, query, update, upsert=False):
        for doc in self.docs:
            if self._match(doc, query):
                doc.update(update.get("$set", {}))
                return SimpleNamespace(modified_count=1)
        return SimpleNamespace(modified_count=0)

    async def delete_one(self, query):
        for i, doc in enumerate(self.docs):
            if self._match(doc, query):
                self.docs.pop(i)
                return SimpleNamespace(deleted_count=1)
        return SimpleNamespace(deleted_count=0)

    async def delete_many(self, query):
        before = len(self.docs)
        self.docs = [d for d in self.docs if not self._match(d, query)]
        return SimpleNamespace(deleted_count=before - len(self.docs))


class FakeDB:
    def __init__(self, **collections):
        self._collections = collections

    def __getattr__(self, name):
        return self._collections.setdefault(name, FakeCollection())


def req(headers=None, cookies=None):
    return SimpleNamespace(
        headers=headers or {}, cookies=cookies or {},
        base_url="https://backend.example/", client=None)


def expired_state(state="st-1", **extra):
    return {"state": state, "code_verifier": "v",
            "expires_at": datetime.now(timezone.utc) - timedelta(hours=2),
            **extra}


def fresh_state(state="st-1", **extra):
    return {"state": state, "code_verifier": "v",
            "expires_at": datetime.now(timezone.utc) + timedelta(minutes=10),
            **extra}


@pytest.fixture
def fake_db(monkeypatch):
    db = FakeDB()
    monkeypatch.setattr(server, "db", db)
    return db


# --- state expiry / atomic claim -------------------------------------------

def test_claim_oauth_state_expired_and_one_time(fake_db):
    coll = FakeCollection([expired_state("old"), fresh_state("new")])
    rec, expired = run(server._claim_oauth_state(coll, "old"))
    assert rec is None and expired is True
    rec, expired = run(server._claim_oauth_state(coll, "new"))
    assert rec["state"] == "new" and expired is False
    # second claim of the same state loses
    rec, _ = run(server._claim_oauth_state(coll, "new"))
    assert rec is None
    # missing expiry is treated as expired, never as valid
    coll2 = FakeCollection([{"state": "noexp"}])
    rec, expired = run(server._claim_oauth_state(coll2, "noexp"))
    assert rec is None and expired is True


def test_google_callback_expired_state_rejected(fake_db):
    fake_db.google_oauth_states.docs.append(expired_state())
    resp = run(server.google_oauth_callback(req(), code="c", state="st-1"))
    assert "error=invalid_state" in resp.headers["location"]
    assert fake_db.google_oauth_states.docs == []


def test_x_mobile_callback_expired_state_rejected(fake_db):
    fake_db.x_oauth_states.docs.append(
        expired_state(mobile_redirect="shaary://auth/callback"))
    resp = run(server.x_oauth_callback_mobile(req(), code="c", state="st-1"))
    assert resp.headers["location"].endswith("error=invalid_state")


def test_snap_callback_expired_state_rejected(fake_db):
    fake_db.snap_oauth_states.docs.append(
        expired_state(mobile_redirect="shaary://auth/callback"))
    resp = run(server.snap_oauth_callback_get(req(), code="c", state="st-1"))
    assert "error=invalid_state" in resp.headers["location"]
    assert "access_token" not in resp.headers["location"]


def test_x_post_callback_expired_state_400(fake_db, monkeypatch):
    monkeypatch.setattr(server, "X_CLIENT_ID", "id")
    monkeypatch.setattr(server, "X_CLIENT_SECRET", "secret")
    fake_db.x_oauth_states.docs.append(expired_state())
    with pytest.raises(HTTPException) as exc:
        run(server.x_oauth_callback(
            server.XCallbackIn(code="c", state="st-1"), req(), Response()))
    assert exc.value.status_code == 400


# --- error reflection -------------------------------------------------------

def test_safe_oauth_error_allowlist():
    assert server._safe_oauth_error("access_denied") == "access_denied"
    for evil in ("x#access_token=abc", "x&mfa_required=1", "../login",
                 "a b", "A", "", None, "x" * 100):
        assert server._safe_oauth_error(evil) == "oauth_error"


def test_google_error_injection_sanitized_and_state_consumed(fake_db):
    fake_db.google_oauth_states.docs.append(fresh_state())
    resp = run(server.google_oauth_callback(
        req(), code="", state="st-1", error="x#access_token=stolen"))
    loc = resp.headers["location"]
    # Smoke16-A: unbound state -> invalid_state, row not consumed,
    # nothing attacker-chosen reflected.
    assert "access_token" not in loc and "error=invalid_state" in loc
    assert len(fake_db.google_oauth_states.docs) == 1


def test_x_mobile_error_injection_sanitized(fake_db):
    fake_db.x_oauth_states.docs.append(fresh_state())
    resp = run(server.x_oauth_callback_mobile(
        req(), code="", state="st-1", error="x&access_token=stolen"))
    loc = resp.headers["location"]
    assert "access_token" not in loc and "error=invalid_state" in loc
    assert "shaary://" not in loc
    assert len(fake_db.x_oauth_states.docs) == 1


# --- logout revocation ------------------------------------------------------

def _session(sid, uid="u1"):
    return {"id": sid, "user_id": uid, "revoked_at": None}


def test_logout_revokes_expired_access_session(fake_db):
    fake_db.auth_sessions.docs.append(_session("sid-1"))
    token = server.jwt.encode(
        {"sub": "u1", "sid": "sid-1", "type": "access",
         "exp": datetime.now(timezone.utc) - timedelta(hours=1)},
        server.JWT_SECRET, algorithm=server.JWT_ALGORITHM)
    run(server.logout(req(cookies={"access_token": token}), Response()))
    assert fake_db.auth_sessions.docs[0]["revoked_at"] is not None


def test_logout_revokes_bearer_and_refresh_cookie_sessions(fake_db):
    fake_db.auth_sessions.docs.extend([_session("sid-a"), _session("sid-b")])
    access = server.create_access_token("u1", "a@b.c", "user", "sid-a")
    refresh, _jti = server.create_refresh_token("u1", "sid-b")
    run(server.logout(
        req(headers={"Authorization": f"Bearer {access}"},
            cookies={"refresh_token": refresh}), Response()))
    assert all(d["revoked_at"] is not None
               for d in fake_db.auth_sessions.docs)


def test_logout_forged_token_revokes_nothing(fake_db):
    fake_db.auth_sessions.docs.append(_session("sid-1"))
    forged = server.jwt.encode(
        {"sub": "u1", "sid": "sid-1", "type": "access",
         "exp": datetime.now(timezone.utc) + timedelta(hours=1)},
        "wrong-secret", algorithm=server.JWT_ALGORITHM)
    run(server.logout(req(cookies={"access_token": forged}), Response()))
    assert fake_db.auth_sessions.docs[0]["revoked_at"] is None


# --- Google sub binding / banned mutation -----------------------------------

def test_google_recycled_email_different_sub_refused(fake_db):
    fake_db.users.docs.append({
        "id": "u1", "email": "a@example.com", "email_verified": True,
        "google_linked": True, "google_sub": "sub-owner", "banned": False})
    with pytest.raises(HTTPException) as exc:
        run(server._upsert_google_user(
            "a@example.com", "New Owner", None,
            email_verified=True, google_sub="sub-recycled"))
    assert exc.value.status_code == 409


def test_google_same_sub_matches_even_if_email_changed(fake_db):
    fake_db.users.docs.append({
        "id": "u1", "email": "old@example.com", "email_verified": True,
        "google_linked": True, "google_sub": "sub-1", "banned": False})
    user = run(server._upsert_google_user(
        "new@example.com", "A", None,
        email_verified=True, google_sub="sub-1"))
    assert user["id"] == "u1"
    assert len(fake_db.users.docs) == 1


def test_google_banned_account_not_mutated_on_link(fake_db):
    fake_db.users.docs.append({
        "id": "u1", "email": "a@example.com", "email_verified": True,
        "google_linked": False, "banned": True})
    with pytest.raises(HTTPException) as exc:
        run(server._upsert_google_user(
            "a@example.com", "A", None,
            email_verified=True, google_sub="sub-1"))
    assert exc.value.status_code == 403
    assert not fake_db.users.docs[0].get("google_linked")
    assert not fake_db.users.docs[0].get("google_sub")


def test_apple_banned_account_not_mutated_on_link(fake_db):
    fake_db.users.docs.append({
        "id": "u1", "email": "a@example.com", "email_verified": True,
        "apple_linked": False, "banned": True})
    with pytest.raises(HTTPException) as exc:
        run(server._upsert_apple_user(
            "apple-sub", "a@example.com", "A", email_verified=True))
    assert exc.value.status_code == 403
    assert not fake_db.users.docs[0].get("apple_linked")


# --- provider profile cleaning ----------------------------------------------

def test_oauth_profile_cleaning():
    assert server._oauth_clean_name("  " + "x" * 200, "fb") == "x" * 80
    assert server._oauth_clean_name("", "fb") == "fb"
    assert server._oauth_clean_avatar("javascript:alert(1)") is None
    assert server._oauth_clean_avatar("http://x.example/a.png") is None
    assert server._oauth_clean_avatar(
        "https://x.example/a.png") == "https://x.example/a.png"


# --- resend-verification / deletion -----------------------------------------

def test_resend_verification_placeholder_email_not_mailed(fake_db):
    user = {"id": "u1", "email": "x_123@x.local", "email_verified": False}
    out = run(server.resend_verification(req(), user=user))
    assert out["sent"] is False and out["reason"] == "no_email"
    assert fake_db.email_verify_tokens.docs == []


def test_account_deletion_stamps_country(fake_db):
    user = {"id": "u1", "email": "a@example.com", "country_code": "EG"}
    fake_db.users.docs.append(
        {**user, "password_hash": server.hash_password("Passw0rd1"),
         "password_set": True})
    # S10 deletion re-auth: confirm + current password proof.
    body = server.DeleteAccountIn(confirm=True, current_password="Passw0rd1")
    out = run(server.request_account_deletion(body=body, user=user))
    assert out["success"] is True
    assert fake_db.account_deletion_requests.docs[0]["country_code"] == "EG"
    # duplicate stays a duplicate
    out2 = run(server.request_account_deletion(body=body, user=user))
    assert out2.get("duplicate") is True
    assert len(fake_db.account_deletion_requests.docs) == 1
