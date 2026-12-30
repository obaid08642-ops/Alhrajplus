"""Smoke13-B: user delete/follow/search-history + employers families.

Locks: account-deletion idempotency, follow list ban/block hiding +
concurrent-follow race, search-log country isolation + results-vote
dedupe, search-history country scope/strip/empty-query, employer
profile ban/expiry/contact-scrub/block gate, application invalid
status, atomic status claim, screening rewrite after applications,
country-scoped employer inbox, banned-applicant scrub, resume URL
validation, duplicate-apply race replay, rate buckets.
"""
import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from pymongo.errors import DuplicateKeyError

import job_applications as jobs
import server


def run(coro):
    return asyncio.run(coro)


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
        actual = doc.get(key)
        if isinstance(val, dict):
            for op, operand in val.items():
                if op == "$in" and actual not in operand:
                    return False
                if op == "$ne" and actual == operand:
                    return False
                if op == "$exists" and (key in doc) != operand:
                    return False
        elif actual != val:
            return False
    return True


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, key, direction=1):
        if isinstance(key, str):
            self.rows.sort(key=lambda r: str(r.get(key) or ""),
                           reverse=direction < 0)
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
    def __init__(self, rows=None, unique_keys=None):
        self.rows = [dict(r) for r in (rows or [])]
        self.unique_keys = unique_keys or []

    async def find_one(self, query=None, projection=None, **kw):
        for r in self.rows:
            if _match(r, query):
                return dict(r)
        return None

    def find(self, query=None, projection=None):
        return _Cursor([dict(r) for r in self.rows if _match(r, query)])

    async def insert_one(self, doc):
        for keys in self.unique_keys:
            if any(all(r.get(k) == doc.get(k) for k in keys)
                   for r in self.rows):
                raise DuplicateKeyError("dup")
        self.rows.append(dict(doc))
        return SimpleNamespace(inserted_id=doc.get("id"))

    async def update_one(self, query, update, upsert=False, **kw):
        for r in self.rows:
            if _match(r, query):
                for k, v in (update.get("$set") or {}).items():
                    r[k] = v
                for k, v in (update.get("$inc") or {}).items():
                    r[k] = (r.get(k) or 0) + v
                for k, v in (update.get("$push") or {}).items():
                    r.setdefault(k, []).append(v)
                return SimpleNamespace(matched_count=1, modified_count=1)
        if upsert:
            doc = {k: v for k, v in query.items()
                   if not isinstance(v, dict)}
            doc.update(update.get("$set") or {})
            for k, v in (update.get("$inc") or {}).items():
                doc[k] = (doc.get(k) or 0) + v
            self.rows.append(doc)
            return SimpleNamespace(matched_count=0, modified_count=0,
                                   upserted_id=1)
        return SimpleNamespace(matched_count=0, modified_count=0)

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


EMP = {"id": "emp1", "name": "شركة", "country_code": "SA"}
SEEK = {"id": "seek1", "name": "أحمد", "country_code": "SA"}


def jobs_db(**kw):
    db = SimpleNamespace(
        listings=_Coll([{
            "id": "job1", "user_id": "emp1", "title": "محاسب",
            "category": "jobs", "subcategory": "accounting_finance",
            "country_code": "SA", "status": "active",
            "moderation": "approved", "city": "الرياض",
            "custom_fields": {"post_type": "offer",
                              "company_name": "شركة",
                              "whatsapp": "0500", "email": "a@b.c",
                              "contact_phone": "0501"},
            **kw.get("listing", {})}]),
        users=_Coll([
            {**EMP, "verified": True,
             "identity_expires_at": "2020-01-01T00:00:00+00:00",
             **kw.get("employer", {})},
            {**SEEK, **kw.get("seeker", {})}]),
        job_applications=_Coll(
            kw.get("applications") or [],
            unique_keys=[("listing_id", "applicant_id")]),
    )
    return db


# ---------------- employers / applications ----------------

def test_employer_profile_banned_expired_and_cf_scrub():
    db = jobs_db()
    profile = run(jobs.employer_profile(db, "emp1", "SA"))
    assert profile["account_verified"] is False  # expired, not raw flag
    cf = profile["active_jobs"][0]["custom_fields"]
    assert cf == {"post_type": "offer", "company_name": "شركة"}
    db = jobs_db(employer={"banned": True})
    with pytest.raises(HTTPException) as e:
        run(jobs.employer_profile(db, "emp1", "SA"))
    assert e.value.status_code == 404


def test_employer_endpoint_blocked_viewer_404(monkeypatch):
    async def blocked(request):
        return ["emp1"]
    monkeypatch.setattr(server, "_viewer_blocked_ids", blocked)
    with pytest.raises(HTTPException) as e:
        run(server.get_employer_profile("emp1", request=object(),
                                        country_code="SA"))
    assert e.value.status_code == 404


def test_invalid_application_status_rejected_not_submitted():
    db = jobs_db(applications=[{
        "id": "a1", "listing_id": "job1", "applicant_id": "seek1",
        "owner_id": "emp1", "country_code": "SA", "status": "submitted",
        "status_history": []}])
    with pytest.raises(HTTPException) as e:
        run(jobs.update_application_status(db, "a1", "garbage", EMP))
    assert e.value.status_code == 400
    assert db.job_applications.rows[0]["status"] == "submitted"


def test_status_claim_race_409_no_notify():
    db = jobs_db(applications=[{
        "id": "a1", "listing_id": "job1", "applicant_id": "seek1",
        "owner_id": "emp1", "country_code": "SA", "status": "submitted",
        "status_history": []}])
    orig = db.job_applications.update_one

    async def racing(query, update, **kw):
        db.job_applications.rows[0]["status"] = "rejected"
        return await orig(query, update, **kw)
    db.job_applications.update_one = racing
    notes = []

    async def notify(*a, **k):
        notes.append(a)
    with pytest.raises(HTTPException) as e:
        run(jobs.update_application_status(
            db, "a1", "viewed", EMP, notify=notify))
    assert e.value.status_code == 409 and notes == []


def test_screening_rewrite_after_applications_and_country():
    db = jobs_db(applications=[{
        "id": "a1", "listing_id": "job1", "applicant_id": "seek1",
        "owner_id": "emp1", "country_code": "SA", "status": "submitted"}])
    with pytest.raises(HTTPException) as e:
        run(jobs.set_screening_questions(db, "job1", ["سؤال؟"], EMP))
    assert e.value.status_code == 409
    with pytest.raises(HTTPException) as e:
        run(jobs.set_screening_questions(
            db, "job1", [], {**EMP, "country_code": "EG"}))
    assert e.value.status_code == 403


def test_employer_inbox_country_scoped_and_banned_applicant():
    db = jobs_db(
        seeker={"banned": True, "avatar_url": "https://x/a.png",
                "verified": True},
        applications=[{
            "id": "a1", "listing_id": "job1", "applicant_id": "seek1",
            "owner_id": "emp1", "country_code": "SA",
            "status": "submitted", "resume_url": "https://x/cv.pdf"}])
    inbox = run(jobs.employer_inbox(db, EMP))
    assert inbox[0]["applicant"] == {
        "id": "seek1", "name": "مستخدم", "verified": False}
    assert run(jobs.employer_inbox(
        db, {**EMP, "country_code": "EG"})) == []
    assert run(jobs.my_applications(
        db, {**SEEK, "country_code": "EG"})) == []
    with pytest.raises(HTTPException):
        run(jobs.listing_applicants(
            db, "job1", {**EMP, "country_code": "EG"}))


def test_resume_url_validation_and_duplicate_apply_race():
    for bad in ("https://trusted.example@evil.example/cv.pdf",
                "javascript:alert(1)", "https://x/cv pdf",
                "ftp://x/cv.pdf",
                # Malformed bracketed host: urlparse raises ValueError,
                # which must surface as 400 / scrub-to-None, not a 500.
                "https://[::1/cv.pdf", "https://[]/cv.pdf",
                # urlparse accepts these until .port is accessed; they
                # must not store/render as dead employer links.
                "https://x:99999/cv.pdf", "https://x:abc/cv.pdf",
                "https://x:0/cv.pdf"):
        with pytest.raises(HTTPException):
            jobs.validate_resume_url(bad)
    assert jobs.validate_resume_url(" https://x/cv.pdf ") == \
        "https://x/cv.pdf"
    db = jobs_db()
    app = run(jobs.apply_to_job(
        db, "job1", {"resume_url": "https://x/cv.pdf"}, SEEK, "SA"))
    # Simulate the race loser: pre-check misses, insert hits unique.
    orig_find = db.job_applications.find_one
    calls = {"n": 0}

    async def flaky(query, projection=None):
        calls["n"] += 1
        if calls["n"] == 1:
            return None
        return await orig_find(query, projection)
    db.job_applications.find_one = flaky
    again = run(jobs.apply_to_job(
        db, "job1", {"resume_url": "https://x/cv.pdf"}, SEEK, "SA"))
    assert again["already_applied"] is True and again["id"] == app["id"]
    assert len(db.job_applications.rows) == 1


# ---------------- follow / account deletion ----------------

def test_list_following_hides_banned_and_blocked(monkeypatch):
    db = SimpleNamespace(
        category_follows=_Coll([]),
        follows=_Coll([
            {"follower_id": "u1", "seller_id": "s_ok",
             "country_code": "SA", "ts": "2"},
            {"follower_id": "u1", "seller_id": "s_banned",
             "country_code": "SA", "ts": "3"},
            {"follower_id": "u1", "seller_id": "s_blocked",
             "country_code": "SA", "ts": "4"}]),
        users=_Coll([
            {"id": "s_ok", "name": "Ok", "country_code": "SA"},
            {"id": "s_banned", "name": "B", "country_code": "SA",
             "banned": True},
            {"id": "s_blocked", "name": "Bl", "country_code": "SA"}]),
        blocks=_Coll([{"blocker_id": "u1", "blocked_id": "s_blocked"}]),
    )
    monkeypatch.setattr(server, "db", db)
    out = run(server.list_following(
        user={"id": "u1", "country_code": "SA"}))
    assert [s["seller_id"] for s in out["sellers"]] == ["s_ok"]


def test_follow_seller_concurrent_duplicate_not_500(monkeypatch):
    db = SimpleNamespace(
        follows=_Coll([], unique_keys=[
            ("follower_id", "seller_id", "country_code")]),
        users=_Coll([{"id": "s1", "country_code": "SA"}]),
        blocks=_Coll([]),
    )
    # Winner row exists but the pre-check raced past it.
    db.follows.rows.append({"follower_id": "u1", "seller_id": "s1",
                            "country_code": "SA"})
    orig_find = db.follows.find_one
    db.follows.find_one = lambda q, p=None: _none()
    monkeypatch.setattr(server, "db", db)
    out = run(server.follow_seller(
        "s1", user={"id": "u1", "country_code": "SA"}))
    assert out["following"] is True
    assert len(db.follows.rows) == 1


async def _none():
    return None


def test_account_deletion_duplicate_idempotent(monkeypatch):
    db = SimpleNamespace(
        account_deletion_requests=_Coll([
            {"id": "d1", "user_id": "u1", "status": "pending"}]),
        users=_Coll([{"id": "u1", "email": "a@b.c",
                      "password_hash": server.hash_password("Passw0rd1"),
                      "password_set": True}]))
    monkeypatch.setattr(server, "db", db)
    out = run(server.request_account_deletion(
        server.DeleteAccountIn(confirm=True, current_password="Passw0rd1"),
        user={"id": "u1", "country_code": "SA", "email": "a@b.c"}))
    assert out["duplicate"] is True
    assert len(db.account_deletion_requests.rows) == 1


# ---------------- search history / log ----------------

def _search_db():
    return SimpleNamespace(
        search_term_votes=_Coll([], unique_keys=[
            ("identity", "country_code", "q_lower", "day")]),
        search_terms=_Coll([]),
        search_history=_Coll([
            {"user_id": "u1", "country_code": "SA", "q": "كامري",
             "q_lower": "كامري", "ts": "2026-01-01"}]),
    )


def test_search_log_foreign_country_noop_and_results_dedupe(monkeypatch):
    db = _search_db()
    monkeypatch.setattr(server, "db", db)

    async def me(request):
        return {"id": "u1", "country_code": "SA"}
    monkeypatch.setattr(server, "_get_user_from_cookie", me)
    req = SimpleNamespace(headers={}, client=SimpleNamespace(
        host="1.2.3.4"))
    out = run(server.log_search(
        server.SearchLogIn(query="سيارة", country_code="EG"), req))
    assert out == {"ok": True}
    assert db.search_terms.rows == [] and len(db.search_history.rows) == 1
    # Results-aware increments: once per identity/term/day, not unlimited.
    for _ in range(3):
        run(server.log_search(
            server.SearchLogIn(query="كامري", country_code="SA",
                               results=0), req))
    assert db.search_terms.rows[0]["zero_count"] == 1


def test_search_history_country_scope_strip_and_empty(monkeypatch):
    db = _search_db()
    monkeypatch.setattr(server, "db", db)
    user = {"id": "u1", "country_code": "SA"}

    async def me(request):
        return user
    monkeypatch.setattr(server, "_get_user_from_cookie", me)
    with pytest.raises(HTTPException) as e:
        run(server.search_history(request=object(), country_code="EG"))
    assert e.value.status_code == 409
    with pytest.raises(HTTPException) as e:
        run(server.delete_search_history(
            server.SearchHistoryDeleteIn(query="كامري"),
            country_code="EG", user=user))
    assert e.value.status_code == 409
    with pytest.raises(HTTPException) as e:
        run(server.delete_search_history(
            server.SearchHistoryDeleteIn(query="   "), user=user))
    assert e.value.status_code == 422
    out = run(server.delete_search_history(
        server.SearchHistoryDeleteIn(query="  كامري "), user=user))
    assert out["deleted"] == 1 and db.search_history.rows == []
    out = run(server.delete_search_history(
        server.SearchHistoryDeleteIn(query="كامري"), user=user))
    assert out["deleted"] == 0  # idempotent repeat


def test_rate_buckets_for_slice_families():
    assert server._rl_kind("/api/follow/category/cars", "POST") == "follow"
    assert server._rl_kind("/api/sellers/s1/follow", "POST") == "follow"
    assert server._rl_kind("/api/search/log", "POST") == "search_log"
    assert server._rl_kind("/api/search/history", "DELETE") == "search_log"
    assert server._rl_kind("/api/employers/e1", "GET") == "employers"
    assert server._rl_kind("/api/job-applications/a1", "PATCH") == "jobs"
    assert server._rl_kind("/api/users/me/resume", "PUT") == "jobs"
    assert server._rl_kind(
        "/api/listings/l1/applications", "POST") == "jobs"
