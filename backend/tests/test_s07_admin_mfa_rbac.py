"""S07 (Python): Admin MFA/RBAC gaps.

Locks: no startup promotion/unban of an existing ADMIN_EMAIL
account; every admin branch inside a user route (foreign resource,
cross-country bypass, exemption, admin author role, hidden Q&A
queue) passes the MFA gate or degrades to a normal user; MFA
enrollment re-proves the password when one is set; admin audit rows
carry actor + reason + country.
"""
import asyncio
import inspect
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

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
        if key == "$and":
            if not all(_match(doc, q) for q in val):
                return False
            continue
        actual = _get(doc, key)
        if isinstance(val, dict) and any(k.startswith("$") for k in val):
            for op, operand in val.items():
                if op == "$in" and actual not in operand:
                    return False
                if op == "$nin" and actual in operand:
                    return False
                if op == "$ne" and actual == operand:
                    return False
                if op == "$gt" and not (actual is not None
                                        and actual > operand):
                    return False
                if op == "$exists" and (key in doc) != operand:
                    return False
        elif actual != val:
            return False
    return True


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, *a, **k):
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
    def __init__(self, rows=None):
        self.rows = [dict(r) for r in (rows or [])]

    async def find_one(self, query=None, projection=None, **kw):
        for r in self.rows:
            if _match(r, query):
                return dict(r)
        return None

    def find(self, query=None, projection=None):
        return _Cursor([dict(r) for r in self.rows
                        if _match(r, query)])

    async def insert_one(self, doc):
        self.rows.append(dict(doc))
        return SimpleNamespace(inserted_id=doc.get("id"))

    async def update_one(self, query, update, upsert=False, **kw):
        for r in self.rows:
            if _match(r, query):
                for k, v in (update.get("$set") or {}).items():
                    r[k] = v
                for k in (update.get("$unset") or {}):
                    r.pop(k, None)
                return SimpleNamespace(matched_count=1,
                                       modified_count=1)
        if upsert:
            doc = {k: v for k, v in query.items()
                   if not isinstance(v, dict)}
            doc.update(update.get("$set") or {})
            self.rows.append(doc)
            return SimpleNamespace(matched_count=0, modified_count=0)
        return SimpleNamespace(matched_count=0, modified_count=0)

    async def update_many(self, query, update, **kw):
        n = 0
        for r in self.rows:
            if _match(r, query):
                r.update(update.get("$set") or {})
                n += 1
        return SimpleNamespace(matched_count=n, modified_count=n)

    async def delete_many(self, query):
        before = len(self.rows)
        self.rows = [r for r in self.rows if not _match(r, query)]
        return SimpleNamespace(deleted_count=before - len(self.rows))

    async def count_documents(self, query):
        return sum(1 for r in self.rows if _match(r, query))


ADMIN_NO_MFA = {"id": "adm1", "role": "admin", "country_code": "SA",
                "mfa_enabled": False, "mfa_session_verified": False}
ADMIN_MFA = {**ADMIN_NO_MFA, "mfa_enabled": True,
             "mfa_session_verified": True}
SELLER = {"id": "seller", "role": "user", "country_code": "SA"}

_COLLS = ["users", "listings", "listing_questions", "blocks",
          "admin_logs", "support_tickets", "login_attempts",
          "mfa_pending_enrollments", "security_events"]


@pytest.fixture()
def fake_db(monkeypatch):
    db = SimpleNamespace(**{c: _Coll() for c in _COLLS})
    monkeypatch.setattr(server, "db", db)
    monkeypatch.setattr(server, "ADMIN_MFA_REQUIRED", True)
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    server._REQUEST_COUNTRY.set("SA")
    return db


def raises(status, coro):
    with pytest.raises(HTTPException) as exc:
        run(coro)
    assert exc.value.status_code == status
    return exc.value


# ---------------------------------------------------------- startup
def test_startup_never_promotes_or_unbans_existing_admin_email():
    src = inspect.getsource(server.startup)
    # The old auto-promotion write is gone...
    assert '"banned": False, "admin_canonical": True' not in src
    assert '{"$set": {"role": "admin"' not in src
    # ...and the only admin creation left is the first-boot seed
    # guarded by "no such account exists".
    assert "existing is None" in src
    assert "$setOnInsert" in src


# ------------------------------------------------------- privilege
def test_admin_privilege_requires_verified_mfa_session(monkeypatch):
    monkeypatch.setattr(server, "ADMIN_MFA_REQUIRED", True)
    assert server._admin_privilege_active(ADMIN_MFA) is True
    assert server._admin_privilege_active(ADMIN_NO_MFA) is False
    assert server._admin_privilege_active(
        {**ADMIN_MFA, "mfa_session_verified": False}) is False
    assert server._admin_privilege_active(SELLER) is False
    assert server._admin_privilege_active(None) is False


def test_foreign_question_hide_unhide_mfa_gated_and_audited(fake_db):
    fake_db.listing_questions.rows = [{
        "id": "q1", "listing_id": "L1", "seller_id": "seller",
        "asker_id": "asker", "status": "approved",
        "country_code": "SA", "text": "سؤال", "answer": None}]
    raises(403, server.hide_listing_question("q1", ADMIN_NO_MFA))
    assert fake_db.listing_questions.rows[0]["status"] == "approved"
    out = run(server.hide_listing_question("q1", ADMIN_MFA))
    assert out["status"] == "hidden"
    raises(403, server.unhide_listing_question("q1", ADMIN_NO_MFA))
    out = run(server.unhide_listing_question("q1", ADMIN_MFA))
    assert out["status"] == "approved"
    logs = fake_db.admin_logs.rows
    assert [r["action"] for r in logs] == [
        "listing_question_hide", "listing_question_unhide"]
    for row in logs:
        assert row["actor_id"] == "adm1"
        assert row["reason"] == row["action"]
        assert row["country_code"] == "SA"


def test_foreign_confirm_and_update_listing_mfa_gated(fake_db):
    fake_db.listings.rows = [{
        "id": "L1", "user_id": "seller", "status": "active",
        "moderation": "approved", "country_code": "SA",
        "title": "عنوان الإعلان", "description": "وصف كافٍ هنا",
        "category": "cars", "price": 100}]
    raises(403, server.confirm_listing_availability(
        "L1", ADMIN_NO_MFA))
    out = run(server.confirm_listing_availability("L1", ADMIN_MFA))
    assert out["ok"] is True
    assert fake_db.admin_logs.rows[-1]["action"] == \
        "listing_confirm_availability"
    raises(403, server.update_listing(
        "L1", server.ListingUpdateIn(title="عنوان جديد كافٍ"),
        ADMIN_NO_MFA))


def test_foreign_boost_and_quote_mfa_gated(fake_db):
    fake_db.listings.rows = [{
        "id": "L1", "user_id": "seller", "status": "active",
        "moderation": "approved", "country_code": "SA",
        "is_boosted": False}]
    raises(403, server.boost_quote("L1", user=ADMIN_NO_MFA))
    raises(403, server.boost_listing("L1", ADMIN_NO_MFA, {}))


def test_unverified_admin_gets_public_qa_view(fake_db, monkeypatch):
    fake_db.listings.rows = [{
        "id": "L1", "user_id": "seller", "status": "active",
        "moderation": "approved", "country_code": "SA"}]
    fake_db.listing_questions.rows = [
        {"id": "q1", "listing_id": "L1", "seller_id": "seller",
         "asker_id": "asker", "status": "approved",
         "country_code": "SA", "text": "ظاهر", "answer": None,
         "created_at": "2026-01-01"},
        {"id": "q2", "listing_id": "L1", "seller_id": "seller",
         "asker_id": "asker", "status": "pending",
         "country_code": "SA", "text": "معلّق", "answer": None,
         "created_at": "2026-01-02"}]
    fake_db.users.rows = [
        {"id": "asker", "name": "سائل", "country_code": "SA"}]

    def viewer(user):
        async def fake(request):
            return user
        return fake

    monkeypatch.setattr(server, "get_current_user",
                        viewer(ADMIN_NO_MFA))
    out = run(server.list_listing_questions("L1", None, "SA"))
    assert [i["id"] for i in out["items"]] == ["q1"]
    monkeypatch.setattr(server, "get_current_user", viewer(ADMIN_MFA))
    out = run(server.list_listing_questions("L1", None, "SA"))
    assert {i["id"] for i in out["items"]} == {"q1", "q2"}
    assert fake_db.admin_logs.rows[-1]["action"] == \
        "listing_questions_admin_view"


def test_support_ticket_admin_role_needs_mfa(fake_db):
    body = server.SupportTicketIn(subject="موضوع", message="رسالة")
    out = run(server.create_support_ticket(body, ADMIN_NO_MFA))
    assert out["messages"][0]["author_role"] == "user"
    out = run(server.create_support_ticket(body, ADMIN_MFA))
    assert out["messages"][0]["author_role"] == "admin"
    assert fake_db.admin_logs.rows[-1]["action"] == \
        "support_ticket_create_admin"


# ------------------------------------------------------ MFA enroll
class _Req:
    headers = {}
    cookies = {}

    class client:
        host = "127.0.0.1"


def _enroll_user(fake_db, **over):
    row = {"id": "u1", "email": "u@x.io", "mfa_enabled": False,
           "password_hash": server.hash_password("CorrectHorse1!"),
           "password_set": True}
    row.update(over)
    fake_db.users.rows = [row]
    return {"id": "u1", "email": "u@x.io", "role": "admin",
            "country_code": "SA"}


def test_mfa_enroll_requires_password_when_set(fake_db):
    user = _enroll_user(fake_db)
    raises(403, server.mfa_enroll(_Req(), None, user))
    raises(403, server.mfa_enroll(
        _Req(), server.MfaEnrollIn(current_password="wrong"), user))
    assert fake_db.mfa_pending_enrollments.rows == []
    out = run(server.mfa_enroll(
        _Req(),
        server.MfaEnrollIn(current_password="CorrectHorse1!"), user))
    assert out["secret"] and out["otpauth_uri"]
    assert len(fake_db.mfa_pending_enrollments.rows) == 1


def test_mfa_enroll_passwordless_oauth_account(fake_db):
    user = _enroll_user(fake_db, password_set=False, x_id="x9")
    out = run(server.mfa_enroll(_Req(), None, user))
    assert out["secret"]


def test_account_has_password_legacy_rules():
    h = {"password_hash": "x"}
    assert server._account_has_password(h) is True
    assert server._account_has_password(
        {**h, "google_sub": "g"}) is False
    assert server._account_has_password(
        {**h, "google_sub": "g", "password_set": True}) is True
    assert server._account_has_password({}) is False


# ------------------------------------------------------------ audit
def test_admin_log_carries_actor_reason_country(fake_db):
    run(server._admin_log("adm1", "user_ban", "u9",
                          {"country_code": "EG",
                           "reason": "spam reports"}))
    row = fake_db.admin_logs.rows[-1]
    assert row["actor_id"] == "adm1" == row["admin_id"]
    assert row["reason"] == "spam reports"
    assert row["country_code"] == "EG"
    assert row["actor_country_code"] == "SA"
    # No explicit reason/country: action code + actor country, and
    # secrets in meta never land in the row.
    run(server._admin_log("adm1", "theme_update", "theme",
                          {"password": "nope"}))
    row = fake_db.admin_logs.rows[-1]
    assert row["reason"] == "theme_update"
    assert row["country_code"] == "SA"
    assert "password" not in row["meta"]


def test_role_grant_reason_and_country_audited(fake_db):
    fake_db.users.rows = [{
        "id": "u2", "role": "user", "email": "t@x.io",
        "banned": False, "country_code": "EG"}]
    out = run(server.admin_set_role(
        "u2", server.TeamRoleIn(role="admin",
                                reason="ops onboarding"),
        ADMIN_MFA))
    assert out["changed"] is True
    row = fake_db.admin_logs.rows[-1]
    assert row["action"] == "role_grant"
    assert row["actor_id"] == "adm1"
    assert row["reason"] == "ops onboarding"
    assert row["country_code"] == "EG"
