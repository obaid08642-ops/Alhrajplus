"""Round16-D re-review regressions (slice D).

P1 email-change step-up/token binding/session revoke/DuplicateKey;
P2 cars detail-on-expand contract, presented-binder OAuth tokenStore
gate + state-cookie clear, bid/delete race + claim expiry, monitoring
source keys + future clamp; P3 OPTIONS/health-HEAD exemption, digest
fencing, seller-banned missing-id guard, live-location scrub gating,
coverage non-HEAD qualifier.
"""
import asyncio
import hashlib
import pathlib
import time
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import jwt
import pytest
from fastapi import HTTPException
from fastapi.responses import Response
from pymongo.errors import DuplicateKeyError

import security_ops as ops
import server

ROOT = pathlib.Path(__file__).resolve().parents[2]


def run(coro):
    return asyncio.run(coro)


# --- minimal fake mongo (match/update subset used below) ---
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
                if op == "$nin" and val in arg:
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


def _unset(doc, key):
    parts = key.split(".")
    cur = doc
    for part in parts[:-1]:
        cur = cur.get(part) or {}
    cur.pop(parts[-1], None)


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, spec, direction=None):
        if isinstance(spec, list) and spec:
            key = spec[0][0]
            rev = spec[0][1] < 0
        else:
            key, rev = spec, (direction or 1) < 0
        self.rows = sorted(
            self.rows, key=lambda r: str(r.get(key) or ""), reverse=rev)
        return self

    def skip(self, n):
        self.rows = self.rows[n:]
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
        rows = [d for d in self.docs if _match(d, query or {})]
        if kw.get("sort"):
            rows = _Cursor(rows).sort(kw["sort"]).rows
        return dict(rows[0]) if rows else None

    def find(self, query=None, projection=None):
        return _Cursor([d for d in self.docs if _match(d, query or {})])

    async def count_documents(self, query):
        return sum(1 for d in self.docs if _match(d, query))

    async def insert_one(self, doc):
        self.docs.append(dict(doc))
        return SimpleNamespace(inserted_id=doc.get("_id"))

    async def insert_many(self, docs):
        for d in docs:
            self.docs.append(dict(d))
        return SimpleNamespace(inserted_ids=[])

    def _apply(self, doc, update):
        for k, v in (update.get("$set") or {}).items():
            _set(doc, k, v)
        for k in (update.get("$unset") or {}):
            _unset(doc, k)
        for k, v in (update.get("$pull") or {}).items():
            cur, _ = _get(doc, k)
            if isinstance(cur, list):
                _set(doc, k, [x for x in cur if x != v])
        for k, v in (update.get("$inc") or {}).items():
            cur, _ = _get(doc, k)
            _set(doc, k, (cur or 0) + v)

    async def update_one(self, query, update, upsert=False):
        for d in self.docs:
            if _match(d, query):
                self._apply(d, update)
                return SimpleNamespace(matched_count=1, modified_count=1,
                                       upserted_id=None)
        if upsert:
            doc = {}
            for k, v in (query or {}).items():
                if not k.startswith("$") and not isinstance(v, dict):
                    _set(doc, k, v)
            for k, v in (update.get("$setOnInsert") or {}).items():
                _set(doc, k, v)
            self._apply(doc, update)
            self.docs.append(doc)
            return SimpleNamespace(matched_count=0, modified_count=0,
                                   upserted_id="new")
        return SimpleNamespace(matched_count=0, modified_count=0,
                               upserted_id=None)

    async def find_one_and_update(self, query, update, **kw):
        for d in self.docs:
            if _match(d, query):
                self._apply(d, update)
                return dict(d)
        return None

    async def update_many(self, query, update):
        n = 0
        for d in self.docs:
            if _match(d, query):
                self._apply(d, update)
                n += 1
        return SimpleNamespace(matched_count=n, modified_count=n)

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


class _DB:
    def __init__(self, **colls):
        self._colls = colls

    def __getattr__(self, name):
        if name not in self._colls:
            self._colls[name] = _Coll()
        return self._colls[name]


def _req(sid=""):
    headers = {}
    if sid:
        tok = jwt.encode(
            {"sub": "u1", "sid": sid, "type": "access",
             "exp": datetime.now(timezone.utc) + timedelta(hours=1)},
            server.JWT_SECRET, algorithm=server.JWT_ALGORITHM)
        headers["Authorization"] = f"Bearer {tok}"
    return SimpleNamespace(headers=headers, cookies={})


# --- P3 rate limit ---
def test_rl_options_and_health_head_exempt():
    assert server._rl_kind("/api/auth/me", "OPTIONS") is None
    assert server._rl_kind("/api/listings", "OPTIONS") is None
    assert server._rl_kind("/health", "HEAD") is None
    assert server._rl_kind("/api/health", "HEAD") is None
    assert server._rl_kind("/api/health/ready", "HEAD") is None
    # Non-health HEAD / health GET stay bucketed.
    assert server._rl_kind("/api/listings", "HEAD") is not None
    assert server._rl_kind("/health", "GET") is not None


# --- P1 email change ---
def _email_db(**user_kw):
    user = {"id": "u1", "name": "U", "email": "old@example.com",
            "email_verified": True, "country_code": "SA",
            "password_hash": server.hash_password("StrongPass@123"),
            **user_kw}
    db = _DB(
        users=_Coll([user]),
        email_verify_tokens=_Coll([
            {"token": "t-old", "user_id": "u1",
             "email": "old@example.com"}]),
        auth_sessions=_Coll([
            {"id": "sid-cur", "user_id": "u1", "revoked_at": None},
            {"id": "sid-other", "user_id": "u1", "revoked_at": None}]),
    )
    return db, user


def test_email_change_requires_step_up(monkeypatch):
    db, user = _email_db()
    monkeypatch.setattr(server, "db", db)
    for body in (server.MeUpdateIn(email="new@example.com"),
                 server.MeUpdateIn(email="new@example.com",
                                   current_password="WrongPass@123")):
        with pytest.raises(HTTPException) as exc:
            run(server.update_me(body, _req("sid-cur"), dict(user)))
        assert exc.value.status_code == 403
    assert db.users.docs[0]["email"] == "old@example.com"


def test_email_change_password_step_up_revokes_others(monkeypatch):
    db, user = _email_db()
    monkeypatch.setattr(server, "db", db)
    out = run(server.update_me(
        server.MeUpdateIn(email="New@Example.com",
                          current_password="StrongPass@123"),
        _req("sid-cur"), dict(user)))
    assert out["email"] == "new@example.com"
    assert out["email_verified"] is False
    # A fresh verification token is issued for the new address,
    # stored only as a hash bound to that address.
    assert len(db.email_verify_tokens.docs) == 1
    _tok = db.email_verify_tokens.docs[0]
    assert "token" not in _tok and _tok["token_hash"]
    assert _tok["email"] == "new@example.com"
    sessions = {s["id"]: s for s in db.auth_sessions.docs}
    assert sessions["sid-cur"]["revoked_at"] is None
    assert sessions["sid-other"]["revoked_at"] is not None
    assert sessions["sid-other"]["revoked_reason"] == "email_changed"


def test_email_change_mfa_code_step_up(monkeypatch):
    secret = server._totp_secret()
    db, user = _email_db(mfa_enabled=True,
                         mfa_secret=server._mfa_encrypt(secret),
                         mfa_recovery_hashes=[])
    monkeypatch.setattr(server, "db", db)
    code = server._totp_code(secret, int(time.time() // 30))
    out = run(server.update_me(
        server.MeUpdateIn(email="new@example.com", mfa_code=code),
        _req("sid-cur"), dict(user)))
    assert out["email"] == "new@example.com"
    # Replay of the same code is refused (counter claimed).
    with pytest.raises(HTTPException) as exc:
        run(server.update_me(
            server.MeUpdateIn(email="third@example.com", mfa_code=code),
            _req("sid-cur"),
            {**user, "email": "new@example.com"}))
    assert exc.value.status_code == 403


def test_email_change_duplicate_key_is_409(monkeypatch):
    db, user = _email_db()

    class _DupUsers(_Coll):
        async def update_one(self, query, update, upsert=False):
            if (update.get("$set") or {}).get("email"):
                raise DuplicateKeyError("E11000 email")
            return await super().update_one(query, update, upsert)

    db._colls["users"] = _DupUsers(db.users.docs)
    monkeypatch.setattr(server, "db", db)
    with pytest.raises(HTTPException) as exc:
        run(server.update_me(
            server.MeUpdateIn(email="new@example.com",
                              current_password="StrongPass@123"),
            _req("sid-cur"), dict(user)))
    assert exc.value.status_code == 409


def test_verify_token_binds_email(monkeypatch):
    now = datetime.now(timezone.utc)
    db = _DB(
        users=_Coll([{"id": "u1", "email": "new@example.com",
                      "email_verified": False}]),
        email_verify_tokens=_Coll([
            {"token_hash": hashlib.sha256(b"old").hexdigest(),
             "user_id": "u1", "email": "old@example.com",
             "expires_at": now + timedelta(hours=1)},
            {"token_hash": hashlib.sha256(b"unbound").hexdigest(),
             "user_id": "u1",
             "expires_at": now + timedelta(hours=1)},
            {"token_hash": hashlib.sha256(b"bound").hexdigest(),
             "user_id": "u1", "email": "new@example.com",
             "expires_at": now + timedelta(hours=1)}]),
        referral_events=_Coll(),
    )
    monkeypatch.setattr(server, "db", db)
    for tok in ("old", "unbound"):
        with pytest.raises(HTTPException) as exc:
            run(server.verify_email(server.VerifyEmailIn(token=tok)))
        assert exc.value.status_code == 400
    assert db.users.docs[0]["email_verified"] is False
    out = run(server.verify_email(server.VerifyEmailIn(token="bound")))
    assert out["success"] is True
    assert db.users.docs[0]["email_verified"] is True


# --- P2 monitoring ---
def test_monitoring_source_keys_and_future_clamp(monkeypatch):
    now = datetime.now(timezone.utc)
    db = _DB(monitoring_runs=_Coll([
        {"id": "m1", "source": "manual",
         "checked_at": now.isoformat()},
    ]))
    monkeypatch.setattr(server, "db", db)
    age, _ = run(server._monitoring_last_run_age_seconds("manual"))
    assert age is not None and age < 60
    age, latest = run(server._monitoring_last_run_age_seconds("cron"))
    assert age is None and latest is None  # manual does not dedupe cron
    db.monitoring_runs.docs.append(
        {"id": "c1", "source": "cron",
         "checked_at": (now + timedelta(seconds=30)).isoformat()})
    age, _ = run(server._monitoring_last_run_age_seconds("cron"))
    assert age == 0  # future clamped, not negative-bypass
    db.monitoring_runs.docs = [
        {"id": "c2", "source": "cron",
         "checked_at": (now + timedelta(days=30)).isoformat()}]
    age, _ = run(server._monitoring_last_run_age_seconds("cron"))
    assert age is None  # corrupt far-future ignored


# --- P3 digest fencing ---
def test_digest_fencing_token_guards():
    db = _DB(settings=_Coll())
    tok = run(ops.claim_daily_digest(db, "2099-01-01"))
    assert isinstance(tok, str) and tok
    assert run(ops.complete_daily_digest(db, "2099-01-01")) is False
    assert run(ops.complete_daily_digest(
        db, "2099-01-01", "wrong")) is False
    assert run(ops.release_daily_digest(
        db, "2099-01-01", "wrong")) is False
    assert run(ops.release_daily_digest(db, "2099-01-01", tok)) is True
    assert db.settings.docs == []


def test_digest_marker_claim_fencing(monkeypatch):
    db = _DB(daily_digest_sends=_Coll())
    monkeypatch.setattr(server, "db", db)
    tok = run(server._digest_marker_claim("2099-01-01", "u1"))
    assert isinstance(tok, str) and tok
    assert run(server._digest_marker_claim("2099-01-01", "u1")) is False
    # Stale reclaim mints a new token.
    db.daily_digest_sends.docs[0]["claimed_at"] = (
        datetime.now(timezone.utc) - timedelta(minutes=31))
    tok2 = run(server._digest_marker_claim("2099-01-01", "u1"))
    assert isinstance(tok2, str) and tok2 != tok


# --- P3 seller banned / live scrub ---
def test_seller_banned_missing_id_terminates(monkeypatch):
    db = _DB(listings=_Coll([
        {"_id": "oid1", "user_id": "seller", "seller_banned": False},
        {"_id": "oid2", "user_id": "seller", "seller_banned": False,
         "id": "l2", "slug": "l2"},
    ]))
    monkeypatch.setattr(server, "db", db)
    monkeypatch.setattr(server, "_refresh_listings_discovery",
                        lambda *a, **k: None)
    modified = run(server._sync_seller_banned("seller", True))
    assert modified == 2
    assert all(r["seller_banned"] for r in db.listings.docs)


def test_live_location_scrub_only_when_not_live(monkeypatch):
    now = datetime.now(timezone.utc)
    db = _DB(
        location_shares=_Coll([
            {"id": "live", "active": True,
             "expires_at": now + timedelta(minutes=10),
             "lat": 1.0, "lng": 2.0},
            {"id": "dead", "active": False,
             "expires_at": now + timedelta(minutes=10),
             "lat": 3.0, "lng": 4.0}]),
        messages=_Coll(),
    )
    monkeypatch.setattr(server, "db", db)
    msgs = [
        {"location": {"lat": 1.0, "lng": 2.0, "live_share_id": "live",
                      "expires_at": (now - timedelta(minutes=1)).isoformat()}},
        {"location": {"lat": 3.0, "lng": 4.0, "live_share_id": "dead",
                      "expires_at": (now + timedelta(minutes=10)).isoformat()}},
    ]
    run(server._scrub_expired_live_locations(msgs))
    assert msgs[0]["location"]["lat"] == 1.0  # live share kept
    assert msgs[1]["location"]["lat"] is None  # stopped share scrubbed


# --- P2 bid/delete race ---
def test_bid_insert_conditional_on_listing_live(monkeypatch):
    db = _DB(
        listings=_Coll([{"id": "l-del", "status": "deleting"},
                        {"id": "l-live", "status": "active"}]),
        bids=_Coll(),
    )
    monkeypatch.setattr(server, "db", db)
    assert run(server._insert_bid_if_listing_live(
        {"id": "b1", "listing_id": "l-del"}, expect_status="active")) is False
    assert db.bids.docs == []  # withdrawn, no orphan
    assert run(server._insert_bid_if_listing_live(
        {"id": "b2", "listing_id": "l-live"}, expect_status="active")) is True
    assert [b["id"] for b in db.bids.docs] == ["b2"]


def test_delete_stale_claim_reclaimable_fresh_409(monkeypatch):
    now = datetime.now(timezone.utc)
    db = _DB(
        listings=_Coll([
            {"id": "stale", "user_id": "u1", "status": "deleting",
             "title": "x", "images": [], "delete_claim": "old",
             "delete_prev_status": "active",
             "delete_claim_at": now - timedelta(minutes=30)},
            {"id": "fresh", "user_id": "u1", "status": "deleting",
             "title": "y", "images": [], "delete_claim": "new",
             "delete_prev_status": "active", "delete_claim_at": now}]),
        bids=_Coll(),
    )
    monkeypatch.setattr(server, "db", db)

    async def _no_admin(user, owner):
        return False

    async def _related(listing_id):
        return {}

    monkeypatch.setattr(server, "_require_admin_for_foreign_delete",
                        _no_admin)
    monkeypatch.setattr(server, "_delete_listing_related_records",
                        _related)
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    monkeypatch.setattr(server, "_refresh_listing_discovery",
                        lambda *a, **k: None)
    user = {"id": "u1", "role": "user"}
    out = run(server.delete_listing("stale", user))
    assert out["success"] is True
    with pytest.raises(HTTPException) as exc:
        run(server.delete_listing("fresh", user))
    assert exc.value.status_code == 409


# --- P2/P3 client + doc contracts ---
def test_cars_clients_fetch_detail_on_expand():
    web = (ROOT / "frontend/src/pages/MyCarsPage.js").read_text()
    mobile = (ROOT / "mobile/src/screens/MyCarsScreen.js").read_text()
    assert "api.get(`/users/me/cars/${cid}`)" in web
    assert "toggleOpen" in web and "detail || summaryCar" in web
    assert "api.get(`/users/me/cars/${id}`)" in mobile
    assert "toggleExpand" in mobile and "details[String(summaryCar.id)]" in mobile


def test_oauth_presented_binder_tokenstore_gate_and_cookie_clear():
    for name in ("XAuthCallback.js", "SnapAuthCallback.js"):
        src = (ROOT / f"frontend/src/pages/{name}").read_text()
        assert "consumeOAuthBinder" in src
        assert "if (!browser_binder)" in src
        assert "tokenStore.save" in src
        # Gate precedes the token save.
        assert src.index("consumeOAuthBinder") < src.index("tokenStore.save")
    resp = Response()
    server._clear_oauth_state_cookie(resp, "x")
    header = resp.headers.get("set-cookie", "")
    assert "oauth_state_x=" in header
    assert "Path=/api/auth/x" in header
    server_src = (ROOT / "backend/server.py").read_text()
    # Cleared on every success, not only cookie-binder success.
    assert server_src.count('_clear_oauth_state_cookie(response, "x")') == 1
    assert server_src.count(
        '_clear_oauth_state_cookie(response, "snapchat")') == 1


def test_coverage_doc_non_head_qualifier():
    src = (ROOT / "tools/route_coverage.py").read_text()
    assert "NON-HEAD" in src
    assert "non-HEAD routes" in src
