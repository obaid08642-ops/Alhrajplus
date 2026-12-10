"""Phase 4 slices 4J-2/4J-3 — apply wiring contract.

Locks: apply only to job offers in-country before deadline, duplicate
prevention, CV required/saved-resume reuse, screening answers,
status machine + applicant notification, my-applications/inbox,
seeker contact privacy, employer profile derivation. No seeker fee
exists anywhere in the flow.
"""
import asyncio

import pytest
from fastapi import HTTPException

import job_applications as jobs


def run(coro):
    return asyncio.run(coro)


def _match(doc, query):
    for key, val in (query or {}).items():
        if key == "$and":
            if not all(_match(doc, sub) for sub in val):
                return False
            continue
        if key == "$or":
            if not any(_match(doc, sub) for sub in val):
                return False
            continue
        actual = doc.get(key)
        if isinstance(val, dict):
            for op, operand in val.items():
                if op == "$in":
                    if actual not in operand:
                        return False
                elif op == "$ne":
                    if actual == operand:
                        return False
                elif op == "$exists":
                    if (key in doc) != operand:
                        return False
                elif op == "$not":
                    pass  # title regex guard; fixtures use real titles
                else:
                    raise AssertionError(f"unsupported op {op}")
        elif actual != val:
            return False
    return True


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, key, direction):
        self.rows.sort(key=lambda r: r.get(key) or "",
                       reverse=direction < 0)
        return self

    def limit(self, n):
        self.rows = self.rows[:n]
        return self

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows[:length]]


class _Result:
    matched_count = 1
    modified_count = 1


class _Coll:
    def __init__(self):
        self.rows = []

    async def find_one(self, query, projection=None):
        for row in self.rows:
            if _match(row, query):
                return dict(row)
        return None

    def find(self, query=None, projection=None):
        return _Cursor([dict(r) for r in self.rows if _match(r, query)])

    async def insert_one(self, doc):
        self.rows.append(dict(doc))

    async def update_one(self, query, update):
        for row in self.rows:
            if _match(row, query):
                row.update(update.get("$set") or {})
                return _Result()
        return _Result()


class FakeDB:
    def __init__(self):
        self.listings = _Coll()
        self.users = _Coll()
        self.job_applications = _Coll()


EMPLOYER = {"id": "emp1", "name": "شركة الأفق", "country_code": "SA"}
SEEKER = {"id": "seek1", "name": "أحمد", "country_code": "SA"}


def make_db(cf=None, **listing_kw):
    db = FakeDB()
    listing = {
        "id": "job1", "user_id": "emp1", "title": "محاسب",
        "category": "jobs", "subcategory": "accounting_finance",
        "country_code": "SA", "status": "active",
        "moderation": "approved", "city": "الرياض",
        "custom_fields": {"post_type": "offer",
                          "company_name": "شركة الأفق",
                          "employer_type": "company",
                          "company_size": "11-50", **(cf or {})},
        **listing_kw,
    }
    db.listings.rows.append(listing)
    db.users.rows.append({**EMPLOYER, "store_name": "الأفق",
                          "city": "الرياض", "verified": True})
    db.users.rows.append({**SEEKER, "city": "جدة"})
    return db


def test_apply_happy_and_duplicate_prevented():
    db = make_db()
    body = {"resume_url": "https://cdn.example/cv.pdf",
            "resume_file_name": "cv.pdf", "cover_note": "مهتم"}
    app = run(jobs.apply_to_job(db, "job1", body, SEEKER, "SA"))
    assert app["status"] == "submitted"
    assert app["screening_answers"] == []
    again = run(jobs.apply_to_job(db, "job1", body, SEEKER, "SA"))
    assert again["already_applied"] is True
    assert again["id"] == app["id"]
    assert len(db.job_applications.rows) == 1
    # uploaded CV saved as profile resume
    me = [u for u in db.users.rows if u["id"] == "seek1"][0]
    assert me["resume"]["url"].endswith("cv.pdf")


def test_apply_rejects_seeker_listing_own_and_cross_country():
    db = make_db(cf={"post_type": "seeker"})
    with pytest.raises(HTTPException) as e:
        run(jobs.apply_to_job(db, "job1",
                              {"resume_url": "https://x/cv.pdf"},
                              SEEKER, "SA"))
    assert e.value.status_code == 400
    db = make_db()
    with pytest.raises(HTTPException):
        run(jobs.apply_to_job(db, "job1",
                              {"resume_url": "https://x/cv.pdf"},
                              EMPLOYER, "SA"))
    with pytest.raises(HTTPException) as e:
        run(jobs.apply_to_job(db, "job1",
                              {"resume_url": "https://x/cv.pdf"},
                              SEEKER, "EG"))
    assert e.value.status_code == 404


def test_apply_cv_rules_and_deadline():
    db = make_db()
    with pytest.raises(HTTPException) as e:
        run(jobs.apply_to_job(db, "job1", {}, SEEKER, "SA"))
    assert "resume" in e.value.detail
    # saved resume reused
    db.users.rows[1]["resume"] = {"url": "https://x/saved.pdf",
                                  "file_name": "saved.pdf"}
    app = run(jobs.apply_to_job(db, "job1", {}, SEEKER, "SA"))
    assert app["resume_url"] == "https://x/saved.pdf"
    # cv not required -> apply without CV
    db = make_db(cf={"cv_required": False})
    app = run(jobs.apply_to_job(db, "job1", {}, SEEKER, "SA"))
    assert app["resume_url"] is None
    # deadline passed
    db = make_db(cf={"application_deadline": "2020-01-01"})
    with pytest.raises(HTTPException) as e:
        run(jobs.apply_to_job(db, "job1",
                              {"resume_url": "https://x/cv.pdf"},
                              SEEKER, "SA"))
    assert e.value.status_code == 400


def test_screening_questions_cap_and_answers_required():
    db = make_db()
    with pytest.raises(HTTPException):
        run(jobs.set_screening_questions(
            db, "job1", ["أ", "ب", "ج"], EMPLOYER))
    with pytest.raises(HTTPException):
        run(jobs.set_screening_questions(db, "job1", ["أ"], SEEKER))
    out = run(jobs.set_screening_questions(
        db, "job1", ["سنوات خبرتك؟", "متاح فورًا؟"], EMPLOYER))
    assert len(out["screening_questions"]) == 2
    with pytest.raises(HTTPException) as e:
        run(jobs.apply_to_job(
            db, "job1",
            {"resume_url": "https://x/cv.pdf",
             "screening_answers": ["٥ سنوات"]}, SEEKER, "SA"))
    assert e.value.status_code == 422
    app = run(jobs.apply_to_job(
        db, "job1",
        {"resume_url": "https://x/cv.pdf",
         "screening_answers": ["٥ سنوات", "نعم"]}, SEEKER, "SA"))
    assert app["screening_answers"] == ["٥ سنوات", "نعم"]


def test_status_machine_and_notification():
    db = make_db()
    app = run(jobs.apply_to_job(
        db, "job1", {"resume_url": "https://x/cv.pdf"}, SEEKER, "SA"))
    notes = []

    async def notify(*args, **kwargs):
        notes.append((args, kwargs))

    out = run(jobs.update_application_status(
        db, app["id"], "viewed", EMPLOYER, notify=notify))
    assert out["status"] == "viewed" and len(notes) == 1
    assert notes[0][0][0] == "seek1"
    # Phase 4 (4S): localized template; status label renders per language
    assert notes[0][1]["template"] == "job_application_status"
    assert notes[0][1]["params"]["status"] == "viewed"
    # backwards transition rejected, no notification
    with pytest.raises(HTTPException) as e:
        run(jobs.update_application_status(
            db, app["id"], "submitted", EMPLOYER, notify=notify))
    assert e.value.status_code == 409 and len(notes) == 1
    run(jobs.update_application_status(
        db, app["id"], "shortlisted", EMPLOYER, notify=notify))
    run(jobs.update_application_status(
        db, app["id"], "hired", EMPLOYER, notify=notify))
    with pytest.raises(HTTPException):
        run(jobs.update_application_status(
            db, app["id"], "rejected", EMPLOYER, notify=notify))
    # non-owner cannot change status; legacy statuses normalize
    assert jobs.normalize_status("reviewing") == "viewed"
    assert jobs.normalize_status("accepted") == "hired"
    with pytest.raises(HTTPException):
        run(jobs.update_application_status(
            db, app["id"], "rejected", SEEKER, notify=notify))


def test_my_applications_and_employer_inbox():
    db = make_db()
    run(jobs.apply_to_job(db, "job1",
                          {"resume_url": "https://x/cv.pdf"},
                          SEEKER, "SA"))
    mine = run(jobs.my_applications(db, SEEKER))
    assert len(mine) == 1
    assert mine[0]["listing"]["title"] == "محاسب"
    assert mine[0]["listing"]["company_name"] == "شركة الأفق"
    inbox = run(jobs.employer_inbox(db, EMPLOYER))
    assert len(inbox) == 1
    assert inbox[0]["applicant"]["name"] == "أحمد"
    assert inbox[0]["listing"]["title"] == "محاسب"
    applicants = run(jobs.listing_applicants(db, "job1", EMPLOYER))
    assert len(applicants) == 1
    with pytest.raises(HTTPException):
        run(jobs.listing_applicants(db, "job1", SEEKER))


def test_seeker_contact_privacy():
    seeker = {"category": "jobs", "subcategory": "drivers_logistics",
              "custom_fields": {"post_type": "seeker"},
              "show_phone": True}
    assert jobs.seeker_contact_hidden(seeker) is True
    seeker["custom_fields"]["contact_public"] = True
    assert jobs.seeker_contact_hidden(seeker) is False
    offer = {"category": "jobs",
             "custom_fields": {"post_type": "offer"}, "show_phone": True}
    assert jobs.seeker_contact_hidden(offer) is False
    legacy = {"category": "jobs", "subcategory": "job_seeker",
              "custom_fields": {}}
    assert jobs.seeker_contact_hidden(legacy) is True


def test_employer_profile_derived_no_fake_badge():
    db = make_db()
    profile = run(jobs.employer_profile(db, "emp1", "SA"))
    assert profile["name"] == "شركة الأفق"
    assert profile["employer_type"] == "company"
    assert profile["company_size"] == "11-50"
    assert profile["sector"] == "accounting_finance"
    assert profile["active_jobs_count"] == 1
    assert profile["account_verified"] is True
    # country isolation: the profile itself does not exist in another
    # country (Phase 4 closure D8) — 404, not an empty cross-country card
    with pytest.raises(HTTPException) as cross_country:
        run(jobs.employer_profile(db, "emp1", "EG"))
    assert cross_country.value.status_code == 404
    with pytest.raises(HTTPException):
        run(jobs.employer_profile(db, "nope", "SA"))
