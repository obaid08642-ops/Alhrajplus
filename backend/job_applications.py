"""Phase 4 slices 4J-2/4J-3 — job applications, screening, employer
profile, seeker contact privacy.

Pure-ish logic over a Motor-like ``db`` so fake-db tests can lock the
contract without a live Mongo:

- apply only to a public job *offer* in the applicant's country,
  before its deadline; duplicate apply returns the existing row
  (never a second application, never a fee for the seeker)
- CV required unless the employer set ``cv_required`` false; a saved
  profile resume is reused when the payload carries none
- at most 2 employer screening questions; answers must cover every
  question the employer set
- status machine submitted -> viewed -> shortlisted -> hired, with
  rejected reachable from any open state; legacy reviewing/accepted
  normalize to viewed/hired; every change notifies the applicant
  (no silent employer — the #1 competitor complaint)
- seeker listings hide phone/WhatsApp contact by default; employers
  reach seekers through in-app chat until the seeker shares contact
- employer public profile derived from the user row + their active
  job offers (no invented verification badge)
"""
from __future__ import annotations

import base64
import json
import uuid
from datetime import datetime, timezone
from typing import Optional

from urllib.parse import urlparse

from fastapi import HTTPException
from pymongo.errors import DuplicateKeyError

from public_replies import mask_contact_info
from search_engine import public_listing_filter_for_country
from trust_lifecycle import identity_verified_active

STATUSES = ("submitted", "viewed", "shortlisted", "rejected", "hired")
_LEGACY_STATUS = {"reviewing": "viewed", "accepted": "hired",
                  "interview": "shortlisted"}
_TRANSITIONS = {
    "submitted": {"viewed", "shortlisted", "rejected", "hired"},
    "viewed": {"shortlisted", "rejected", "hired"},
    "shortlisted": {"rejected", "hired"},
    "rejected": set(),
    "hired": set(),
}
STATUS_LABELS_AR = {
    "submitted": "تم إرسال طلبك",
    "viewed": "اطّلع صاحب العمل على طلبك",
    "shortlisted": "أنت في القائمة المختصرة",
    "rejected": "لم يتم اختيارك لهذه الوظيفة",
    "hired": "تم قبولك في الوظيفة",
}
MAX_SCREENING_QUESTIONS = 2

# Public employer card: only these job custom_fields may leave the
# server. Legacy/imported rows can carry contact keys (whatsapp,
# email, phone) in custom_fields; the raw dict must never be echoed
# on an anonymous surface.
_PUBLIC_JOB_CF = ("post_type", "company_name", "employer_type",
                  "company_size", "job_title", "industry",
                  "experience_level", "application_deadline",
                  "cv_required", "salary", "salary_min", "salary_max",
                  "work_type", "gender_preference",
                  "nationality_preference")


def validate_resume_url(url: str) -> str:
    """Resume links are rendered to employers; reject anything that is
    not a plain absolute http(s) URL (userinfo phishing shapes like
    https://trusted@evil, whitespace/control smuggling)."""
    url = (url or "").strip() if isinstance(url, str) else ""
    if not url or len(url) > 2000 or any(
            ord(c) <= 32 or ord(c) == 127 for c in url):
        raise HTTPException(400, "resume_url must be an absolute URL")
    try:
        parsed = urlparse(url)
        # Accessing .port is what validates it: urlparse alone accepts
        # :99999 / :abc, which then store and render as a dead link.
        # Malformed bracketed hosts (https://[::1) raise ValueError
        # from urlparse itself — that must be a 400, never a 500, and
        # safe_resume_url must scrub such legacy rows to None on read.
        port = parsed.port
        hostname = parsed.hostname
    except ValueError:
        raise HTTPException(400, "resume_url must be an absolute URL")
    if parsed.scheme not in ("https", "http") or not hostname \
            or parsed.username or parsed.password or port == 0:
        raise HTTPException(400, "resume_url must be an absolute URL")
    return url


def safe_resume_url(url) -> Optional[str]:
    """Smoke15-B: a stored resume URL is revalidated on every read/
    reuse — legacy rows can carry javascript:/userinfo shapes that
    predate validate_resume_url, and employers render the link."""
    if not url:
        return None
    try:
        return validate_resume_url(str(url))
    except HTTPException:
        return None


def _scrub_resume(row: dict) -> dict:
    if isinstance(row, dict) and "resume_url" in row:
        row["resume_url"] = safe_resume_url(row.get("resume_url"))
    return row


def _active_cc(user: dict) -> str:
    return str((user or {}).get("country_code") or "SA").upper().strip() or "SA"


def normalize_status(status) -> str:
    status = str(status or "submitted").strip().lower()
    return _LEGACY_STATUS.get(status, status if status in STATUSES
                              else "submitted")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _cf(listing) -> dict:
    cf = listing.get("custom_fields") if isinstance(listing, dict) else None
    return cf if isinstance(cf, dict) else {}


def is_job_offer(listing: dict) -> bool:
    if (listing or {}).get("category") != "jobs":
        return False
    cf = _cf(listing)
    # legacy rows: subcategory carried intent before 4J-1
    if listing.get("subcategory") == "job_seeker":
        return False
    return cf.get("post_type") != "seeker"


def is_job_seeker(listing: dict) -> bool:
    if (listing or {}).get("category") != "jobs":
        return False
    cf = _cf(listing)
    return (cf.get("post_type") == "seeker"
            or listing.get("subcategory") == "job_seeker")


def seeker_contact_hidden(listing: dict) -> bool:
    """Seeker phone/WhatsApp stay private unless the seeker explicitly
    opted to show them (``show_phone`` true AND ``contact_public``)."""
    if not is_job_seeker(listing):
        return False
    cf = _cf(listing)
    return not (listing.get("show_phone") and cf.get("contact_public"))


def screening_questions(listing: dict) -> list:
    raw = (listing or {}).get("screening_questions")
    if not isinstance(raw, list):
        return []  # legacy string/dict must not iterate chars/keys
    out = []
    for q in raw[:MAX_SCREENING_QUESTIONS]:
        if not isinstance(q, str):
            continue
        # Smoke16-B: screening questions are shown to every
        # applicant; contact patterns are masked on read too.
        text = mask_contact_info(q.strip())[0][:300]
        if text:
            out.append(text)
    return out


def clean_screening_questions(raw) -> list:
    if raw is None:
        return []
    if not isinstance(raw, list) or len(raw) > MAX_SCREENING_QUESTIONS:
        raise HTTPException(
            422, "screening_questions: at most 2 questions")
    out = []
    for q in raw:
        if not isinstance(q, str):
            raise HTTPException(
                422, "screening_questions: each question 1-300 chars")
        text = mask_contact_info(q.strip())[0]
        if not text or len(text) > 300:
            raise HTTPException(
                422, "screening_questions: each question 1-300 chars")
        out.append(text)
    return out


def _deadline_passed(listing: dict) -> bool:
    cf = _cf(listing)
    raw = cf.get("application_deadline")
    if not raw:
        return False
    try:
        day = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except ValueError:
        return False
    if day.tzinfo is None:
        day = day.replace(tzinfo=timezone.utc)
    # date-only deadlines stay open through that day
    return datetime.now(timezone.utc).date() > day.date()


async def apply_to_job(db, listing_id: str, body: dict, user: dict,
                       country_code: str) -> dict:
    listing = await db.listings.find_one(
        public_listing_filter_for_country(country_code,
                                          {"id": listing_id}),
        {"_id": 0})
    if not listing:
        raise HTTPException(404, "Listing not found in selected country")
    if not is_job_offer(listing):
        raise HTTPException(400, "التقديم متاح لعروض الوظائف فقط")
    if listing.get("user_id") == user["id"]:
        raise HTTPException(400, "Cannot apply to your own listing")
    existing = await db.job_applications.find_one(
        {"listing_id": listing_id, "applicant_id": user["id"]}, {"_id": 0})
    if existing:
        existing["status"] = normalize_status(existing.get("status"))
        return {**_scrub_resume(existing), "already_applied": True}
    if _deadline_passed(listing):
        raise HTTPException(400, "انتهى موعد التقديم على هذه الوظيفة")
    questions = screening_questions(listing)
    answers = body.get("screening_answers") or []
    if not isinstance(answers, list) or len(answers) != len(questions) \
            or any(not str(a or "").strip() for a in answers):
        raise HTTPException(
            422, "أجب عن أسئلة صاحب العمل قبل التقديم")
    answers = [mask_contact_info(str(a).strip())[0][:1000]
               for a in answers]
    cf = _cf(listing)
    resume_url = (str(body.get("resume_url") or "").strip() or None)
    resume_name = str(body.get("resume_file_name") or "").strip()[:180]
    if resume_url:
        resume_url = validate_resume_url(resume_url)
    if not resume_url:
        me = await db.users.find_one({"id": user["id"]},
                                     {"_id": 0, "resume": 1})
        saved = (me or {}).get("resume")
        if not isinstance(saved, dict):
            saved = {}  # Smoke16-B non-dict resume scrub
        # Revalidate the saved link; an invalid legacy URL counts as
        # no resume (CV-required gate below), never reaches employer.
        resume_url = safe_resume_url(saved.get("url"))
        resume_name = resume_name or str(saved.get("file_name") or "")
    if not resume_url and cf.get("cv_required") is not False:
        raise HTTPException(400, "Upload a resume before applying")
    now = _now()
    application = {
        "id": str(uuid.uuid4()), "listing_id": listing_id,
        "applicant_id": user["id"], "owner_id": listing["user_id"],
        "country_code": country_code, "resume_url": resume_url,
        "resume_file_name": resume_name,
        "cover_note": mask_contact_info(
            str(body.get("cover_note") or "").strip())[0][:5000],
        "screening_questions": questions,
        "screening_answers": answers,
        "status": "submitted",
        "status_history": [{"status": "submitted", "at": now}],
        "created_at": now, "updated_at": now,
    }
    try:
        await db.job_applications.insert_one(application)
    except DuplicateKeyError:
        # Concurrent duplicate apply lost the unique-index race:
        # idempotent replay of the winner, never a 500/second row.
        winner = await db.job_applications.find_one(
            {"listing_id": listing_id, "applicant_id": user["id"]},
            {"_id": 0})
        if winner:
            winner["status"] = normalize_status(winner.get("status"))
            return {**_scrub_resume(winner), "already_applied": True}
        raise
    # Smoke16-B screening race: questions changed between our read
    # and insert (employer rewrite raced the apply) — answers no
    # longer match questions; roll our row back and ask to retry.
    _fresh = await db.listings.find_one(
        {"id": listing_id}, {"_id": 0, "screening_questions": 1})
    if _fresh is not None and screening_questions(_fresh) != questions:
        await db.job_applications.delete_one({"id": application["id"]})
        raise HTTPException(
            409, "تغيّرت أسئلة صاحب العمل — راجعها وقدّم من جديد")
    # A freshly uploaded CV becomes the saved resume for next time.
    if resume_url and body.get("resume_url"):
        await db.users.update_one(
            {"id": user["id"]},
            {"$set": {"resume": {"url": resume_url,
                                 "file_name": resume_name or "resume",
                                 "mime_type": "application/pdf",
                                 "updated_at": now},
                      "updated_at": now}})
    return {k: v for k, v in application.items() if k != "_id"}


def _page(limit, offset, cap=500):
    try:
        limit = int(limit)
    except (TypeError, ValueError):
        limit = 100
    try:
        offset = int(offset)
    except (TypeError, ValueError):
        offset = 0
    return max(1, min(limit, cap)), max(0, min(offset, 10000))


# POST90 audit 2أ-7: cursor (keyset) paging for application lists.
# Sort is (created_at desc, id desc) — id is the tiebreak the old
# created_at-only sort lacked, so equal timestamps cannot skip or
# repeat rows between pages. Opt-in wire shape: passing cursor
# ("" for the first page) returns {"items", "next_cursor"}; the
# legacy offset call still returns a bare list.
def encode_application_cursor(row: dict) -> str:
    raw = json.dumps([str(row.get("created_at") or ""),
                      str(row.get("id") or "")]).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_application_cursor(cursor) -> Optional[tuple]:
    if not cursor or not isinstance(cursor, str) or len(cursor) > 512:
        return None
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        val = json.loads(raw)
        if isinstance(val, list) and len(val) == 2:
            return str(val[0]), str(val[1])
    except Exception:
        pass
    return None


def _sort_applications(cursor_q):
    try:
        return cursor_q.sort([("created_at", -1), ("id", -1)])
    except TypeError:
        # Lightweight fakes with sort(key, direction) only.
        return cursor_q.sort("created_at", -1)


async def _find_page(coll, query, limit, offset, cursor=None):
    """(rows, next_cursor). cursor=None is the legacy offset path
    (next_cursor always None); a string cursor ("" = first page)
    pages by keyset with a limit+1 has-next probe, no skip/count."""
    if cursor is not None:
        decoded = decode_application_cursor(cursor) if cursor else None
        if cursor and decoded is None:
            raise HTTPException(422, "invalid cursor")
        if decoded is not None:
            created_at, app_id = decoded
            query = {**query, "$or": [
                {"created_at": {"$lt": created_at}},
                {"created_at": created_at, "id": {"$lt": app_id}},
            ]}
        rows = await _sort_applications(
            coll.find(query, {"_id": 0})).limit(limit + 1).to_list(
            length=limit + 1)
        has_next = len(rows) > limit
        rows = rows[:limit]
        return rows, (encode_application_cursor(rows[-1])
                      if has_next and rows else None)
    cursor_q = _sort_applications(coll.find(query, {"_id": 0}))
    if hasattr(cursor_q, "skip"):
        return await cursor_q.skip(offset).limit(limit).to_list(
            length=limit), None
    rows = await cursor_q.limit(offset + limit).to_list(
        length=offset + limit)
    return rows[offset:offset + limit], None


def _page_result(rows, next_cursor, cursor):
    if cursor is None:
        return rows
    return {"items": rows, "next_cursor": next_cursor}


async def _listing_summaries(db, listing_ids: list) -> dict:
    listing_ids = [i for i in listing_ids if isinstance(i, str) and i]
    if not listing_ids:
        return {}
    rows = await db.listings.find(
        {"id": {"$in": listing_ids}},
        {"_id": 0, "id": 1, "title": 1, "city": 1, "country_code": 1,
         "category": 1, "subcategory": 1, "custom_fields": 1,
         "status": 1}).to_list(length=len(listing_ids))
    return {r["id"]: r for r in rows
            if isinstance(r, dict) and r.get("id")}


async def my_applications(db, user: dict, limit=100, offset=0, cursor=None):
    limit, offset = _page(limit, offset, cap=200)
    rows, next_cursor = await _find_page(
        db.job_applications,
        {"applicant_id": user["id"], "country_code": _active_cc(user)},
        limit, offset, cursor=cursor)
    listings = await _listing_summaries(
        db, list({r.get("listing_id") for r in rows
                  if isinstance(r, dict)}))
    for row in rows:
        _scrub_resume(row)
        row["status"] = normalize_status(row.get("status"))
        if isinstance(row.get("screening_questions"), list):
            row["screening_questions"] = [
                mask_contact_info(str(q))[0]
                for q in row["screening_questions"]
                if isinstance(q, str)]
        listing = listings.get(row.get("listing_id")) or {}
        cf = _cf(listing)
        row["listing"] = {
            "id": row.get("listing_id"), "title": listing.get("title"),
            "city": listing.get("city"),
            "company_name": cf.get("company_name"),
            "status": listing.get("status"),
        }
    return _page_result(rows, next_cursor, cursor)


async def _applicant_cards(db, rows: list, owner_id=None) -> list:
    rows = [r for r in rows if isinstance(r, dict)]
    ids = list({r.get("applicant_id") for r in rows
                if isinstance(r.get("applicant_id"), str)})
    users = {}
    if ids:
        found = await db.users.find(
            {"id": {"$in": ids}},
            {"_id": 0, "id": 1, "name": 1, "avatar_url": 1, "city": 1,
             "verified": 1, "identity_expires_at": 1,
             "banned": 1}).to_list(length=len(ids))
        users = {}
        for u in found:
            if not isinstance(u, dict) or not u.get("id"):
                continue
            if u.get("banned"):
                # Banned applicant: no name/avatar/verified disclosure.
                users[u["id"]] = {"id": u["id"], "name": "مستخدم",
                                  "verified": False}
                continue
            u["verified"] = identity_verified_active(u)
            u.pop("identity_expires_at", None)
            u.pop("banned", None)
            users[u["id"]] = u
    # Smoke16-B block-resume: a block in either direction between
    # employer and applicant hides the resume link (and identity
    # card) — blocking must not leave the CV reachable.
    blocked_ids = set()
    _blocks = getattr(db, "blocks", None)
    if owner_id and ids and _blocks is not None:
        async for brow in _blocks.find(
                {"$or": [{"blocker_id": owner_id,
                          "blocked_id": {"$in": ids}},
                         {"blocked_id": owner_id,
                          "blocker_id": {"$in": ids}}]},
                {"_id": 0, "blocker_id": 1, "blocked_id": 1}):
            blocked_ids.add(brow.get("blocker_id"))
            blocked_ids.add(brow.get("blocked_id"))
        blocked_ids.discard(owner_id)
    for row in rows:
        _scrub_resume(row)
        row["status"] = normalize_status(row.get("status"))
        if isinstance(row.get("screening_questions"), list):
            row["screening_questions"] = [
                mask_contact_info(str(q))[0]
                for q in row["screening_questions"]
                if isinstance(q, str)]
        if row.get("applicant_id") in blocked_ids:
            row["resume_url"] = None
            row["applicant"] = {"id": row.get("applicant_id"),
                                "name": "مستخدم"}
            continue
        row["applicant"] = users.get(row.get("applicant_id")) or {
            "id": row.get("applicant_id"), "name": "مستخدم"}
    return rows


async def listing_applicants(db, listing_id: str, user: dict,
                             limit=100, offset=0, cursor=None):
    listing = await db.listings.find_one(
        {"id": listing_id},
        {"_id": 0, "user_id": 1, "country_code": 1})
    if not listing or listing.get("user_id") != user["id"] \
            or str(listing.get("country_code") or "SA").upper() != _active_cc(user):
        raise HTTPException(
            403, "Only the listing owner can view applications")
    limit, offset = _page(limit, offset)
    rows, next_cursor = await _find_page(
        db.job_applications,
        {"listing_id": listing_id, "country_code": _active_cc(user)},
        limit, offset, cursor=cursor)
    cards = await _applicant_cards(db, rows, owner_id=user["id"])
    return _page_result(cards, next_cursor, cursor)


async def employer_inbox(db, user: dict, limit=100, offset=0, cursor=None):
    limit, offset = _page(limit, offset)
    rows, next_cursor = await _find_page(
        db.job_applications,
        {"owner_id": user["id"], "country_code": _active_cc(user)},
        limit, offset, cursor=cursor)
    listings = await _listing_summaries(
        db, list({r.get("listing_id") for r in rows
                  if isinstance(r, dict)}))
    for row in rows:
        listing = listings.get(row.get("listing_id")) or {}
        row["listing"] = {"id": row.get("listing_id"),
                          "title": listing.get("title")}
    cards = await _applicant_cards(db, rows, owner_id=user["id"])
    return _page_result(cards, next_cursor, cursor)


async def update_application_status(db, application_id: str, status: str,
                                    user: dict, notify=None) -> dict:
    raw_status = (status or "").strip().lower()
    if raw_status not in STATUSES and raw_status not in _LEGACY_STATUS:
        # normalize_status maps unknown -> "submitted", which silently
        # turned garbage into a real transition/no-op success.
        raise HTTPException(400, "Unsupported application status")
    status = normalize_status(status)
    app = await db.job_applications.find_one(
        {"id": application_id, "owner_id": user["id"]}, {"_id": 0})
    if not app:
        raise HTTPException(404, "Application not found")
    # Smoke15-B: PATCH is country-scoped like every other jobs
    # surface — an employer who switched market cannot move an
    # application from the old market. Legacy rows derive country
    # from their listing.
    app_cc = str(app.get("country_code") or "").upper().strip()
    if not app_cc:
        _listing = await db.listings.find_one(
            {"id": app.get("listing_id")},
            {"_id": 0, "country_code": 1}) or {}
        app_cc = str(_listing.get("country_code") or "SA").upper()
    if app_cc != _active_cc(user):
        raise HTTPException(404, "Application not found")
    current = normalize_status(app.get("status"))
    if status == current:
        return {"success": True, "id": application_id, "status": status,
                "unchanged": True}
    if status not in _TRANSITIONS.get(current, set()):
        raise HTTPException(
            409, f"لا يمكن نقل الطلب من {current} إلى {status}")
    now = _now()
    # Atomic claim on the exact status we validated: a concurrent
    # transition wins once; the loser gets 409, no double notify and
    # no lost status_history entry ($push, not stale-list rewrite).
    claimed = await db.job_applications.update_one(
        {"id": application_id, "owner_id": user["id"],
         "country_code": app.get("country_code"),
         "status": app.get("status")},
        {"$set": {"status": status, "updated_at": now},
         "$push": {"status_history": {"status": status, "at": now}}})
    if not getattr(claimed, "matched_count", 0):
        raise HTTPException(409, "تغيّرت حالة الطلب — حدّث الصفحة")
    if notify is not None:
        listing = await db.listings.find_one(
            {"id": app["listing_id"]}, {"_id": 0, "title": 1})
        title = (listing or {}).get("title") or "وظيفة"
        await notify(
            app["applicant_id"],
            ntype="job_application_status",
            url="/my-applications",
            extra_data={"entity": "job_application",
                        "entity_id": application_id,
                        "listing_id": app["listing_id"], "status": status,
                        "country_code": app.get("country_code")},
            pref_key="jobs",
            template="job_application_status",
            params={"title": title, "status": status},
        )
    return {"success": True, "id": application_id, "status": status}


async def set_screening_questions(db, listing_id: str, raw, user: dict):
    questions = clean_screening_questions(raw)
    listing = await db.listings.find_one(
        {"id": listing_id}, {"_id": 0, "user_id": 1, "category": 1,
                             "subcategory": 1, "custom_fields": 1,
                             "country_code": 1, "screening_questions": 1})
    if not listing or listing.get("user_id") != user["id"] \
            or str(listing.get("country_code") or "SA").upper() != _active_cc(user):
        raise HTTPException(403, "Only the listing owner can set questions")
    if not is_job_offer(listing):
        raise HTTPException(400, "أسئلة الفرز لعروض الوظائف فقط")
    _old_questions = screening_questions(listing)
    if questions != _old_questions and await \
            db.job_applications.find_one(
                {"listing_id": listing_id}, {"_id": 0, "id": 1}):
        raise HTTPException(
            409, "لا يمكن تغيير أسئلة الفرز بعد وصول طلبات تقديم")
    # Smoke16-B conditional claim on the exact stored value: a
    # concurrent rewrite wins once; then re-check applications and
    # roll back if an apply landed during the rewrite (apply also
    # re-reads after insert — the pair closes the race).
    _stored = listing.get("screening_questions")
    _claim_q = {"id": listing_id, "user_id": user["id"]}
    if isinstance(_stored, list):
        _claim_q["screening_questions"] = _stored
    else:
        _claim_q["$or"] = [
            {"screening_questions": {"$exists": False}},
            {"screening_questions": None},
            {"screening_questions": _stored}]
    claimed = await db.listings.update_one(
        _claim_q,
        {"$set": {"screening_questions": questions,
                  "updated_at": _now()}})
    if not getattr(claimed, "matched_count", 0):
        raise HTTPException(409, "تغيّرت أسئلة الفرز — حدّث الصفحة")
    if questions != _old_questions and await \
            db.job_applications.find_one(
                {"listing_id": listing_id}, {"_id": 0, "id": 1}):
        await db.listings.update_one(
            {"id": listing_id, "screening_questions": questions},
            {"$set": {"screening_questions": _old_questions,
                      "updated_at": _now()}})
        raise HTTPException(
            409, "لا يمكن تغيير أسئلة الفرز بعد وصول طلبات تقديم")
    return {"success": True, "screening_questions": questions}


async def employer_profile(db, employer_id: str,
                           country_code: Optional[str]) -> dict:
    """Public company card derived from the user + their active job
    offers in ONE country. No verification claim beyond the account's
    own ``verified`` flag, labelled as account verification only."""
    user = await db.users.find_one(
        {"id": employer_id, "banned": {"$ne": True}},
        {"_id": 0, "id": 1, "name": 1, "avatar_url": 1, "bio": 1,
         "verified": 1, "identity_expires_at": 1, "city": 1,
         "country_code": 1, "created_at": 1,
         "store_name": 1, "store_description": 1, "store_logo": 1})
    if not user:
        raise HTTPException(404, "Employer not found")
    # Country isolation: an employer profile exists only in the account's
    # own market. A request scoped to another country is a plain 404 —
    # never a cross-country card with an empty job list.
    account_cc = str(user.get("country_code") or "SA").upper().strip()
    requested_cc = str(country_code or "").upper().strip()
    if requested_cc and requested_cc != account_cc:
        raise HTTPException(404, "Employer not found")
    cc = requested_cc or account_cc
    jobs = await db.listings.find(
        public_listing_filter_for_country(
            cc, {"user_id": employer_id, "category": "jobs"}),
        {"_id": 0, "id": 1, "title": 1, "city": 1, "district": 1,
         "country_code": 1, "category": 1, "subcategory": 1,
         "custom_fields": 1, "created_at": 1, "views": 1,
         "images": 1, "currency": 1, "price": 1},
    ).sort("created_at", -1).limit(50).to_list(length=50)
    offers = []
    for j in jobs:
        if not is_job_offer(j):
            continue
        cf = _cf(j)
        j["custom_fields"] = {k: cf[k] for k in _PUBLIC_JOB_CF
                              if k in cf}
        offers.append(j)
    latest_cf = _cf(offers[0]) if offers else {}
    return {
        "id": user["id"],
        "name": latest_cf.get("company_name") or user.get("store_name")
        or user.get("name"),
        "account_name": user.get("name"),
        "avatar_url": user.get("store_logo") or user.get("avatar_url"),
        "about": user.get("store_description") or user.get("bio"),
        "employer_type": latest_cf.get("employer_type"),
        "company_size": latest_cf.get("company_size"),
        "sector": offers[0].get("subcategory") if offers else None,
        "city": user.get("city"),
        "country_code": cc,
        "account_verified": identity_verified_active(user),
        "member_since": user.get("created_at"),
        "active_jobs": offers,
        "active_jobs_count": len(offers),
    }
