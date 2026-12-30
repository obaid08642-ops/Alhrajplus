"""KYC verified-badge feature (Task D) — gated OFF by default.

Legal posture (see docs/KYC-VERIFIED-BADGE-LEGAL-AR.md for sources):
identity-document images + document numbers are personal data (and the
photo on the document can reveal sensitive traits), so this module is
built on minimisation, not collection:

* Feature flag ``kyc_identity_verification`` defaults OFF; submission
  and decision endpoints refuse while off. Enabling is an owner/legal
  decision (privacy notice, DPO/registration, processor terms, breach
  runbook) — code alone does not make it lawful to switch on.
* Explicit, versioned consent is required before any document is
  accepted; withdrawing consent (DELETE /users/me/kyc) purges the
  documents and revokes the badge.
* No selfie / biometric template is collected (sensitive data in
  EG/SA/UAE law; a marketplace badge does not justify it). The badge
  therefore claims ONLY: "an identity document was reviewed by the
  platform and matched the account name at review time" — never that
  the seller is trustworthy, licensed, or guaranteed.
* Document images are Fernet-encrypted at rest with a dedicated key
  (``KYC_DOC_ENCRYPTION_KEY``); without the key the feature fails
  closed (503) rather than storing plaintext. Images are never put on
  a public URL/CDN and are served only to admins, one view at a time,
  with ``Cache-Control: no-store`` and an audit row per view.
* The full document number is never stored: only an HMAC hash (for
  duplicate-account detection) and a masked tail (last 2 chars).
* Retention: document images are purged 30 days after a decision
  (appeal window), pending submissions expire after 90 days, and the
  badge itself expires at min(document expiry, 365 days). After purge
  only the decision record (who/when/outcome/masked tail) remains.
* Every state change writes an audit row (``kyc_audit``) and, for
  admin actions, the shared admin log.

Persistence/auth/notifications are injected by server.py so this file
stays importable and unit-testable without Mongo.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field

CONSENT_VERSION = "kyc-consent-v1"
FEATURE_FLAG = "kyc_identity_verification"
METHOD = "kyc_document_review"

# Document types accepted per account country. Passport is the fallback
# everywhere (residents/expats); national documents are preferred.
DOCUMENT_TYPES = {
    "EG": ("national_id", "passport"),
    "SA": ("national_id", "iqama", "passport"),
    "AE": ("emirates_id", "passport"),
    "KW": ("civil_id", "passport"),
    "QA": ("qid", "passport"),
    "BH": ("cpr", "passport"),
    "OM": ("civil_id", "passport"),
}
DEFAULT_DOCUMENT_TYPES = ("national_id", "passport")

MAX_IMAGE_BYTES = 5_000_000
MIN_IMAGE_BYTES = 1_000
BADGE_MAX_DAYS = 365
DOC_RETENTION_AFTER_DECISION_DAYS = 30
PENDING_EXPIRY_DAYS = 90
MAX_SUBMISSIONS_30D = 3

REJECT_REASONS = (
    "unreadable", "expired_document", "name_mismatch",
    "document_mismatch", "suspected_forgery", "duplicate_account",
    "other",
)

_IMAGE_MAGIC = (
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"\x89PNG\r\n\x1a\n", "image/png"),
)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _parse_dt(value) -> Optional[datetime]:
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


# ------------------------------------------------------------ pure logic

def document_types_for(country_code: Optional[str]) -> tuple:
    return DOCUMENT_TYPES.get(str(country_code or "").upper(),
                              DEFAULT_DOCUMENT_TYPES)


def validate_document_image(value: str) -> tuple[bytes, str]:
    """Strict base64 image (JPEG/PNG/WebP), size-capped, magic-checked.
    Returns (bytes, mime). Raises ValueError with a stable code."""
    raw = str(value or "").strip()
    declared = None
    if raw.startswith("data:"):
        head, sep, raw = raw.partition(",")
        if not sep or not head.lower().endswith(";base64"):
            raise ValueError("invalid_image")
        declared = head[5:-7].strip().lower()
    if not raw or len(raw) > (MAX_IMAGE_BYTES * 4 // 3 + 1024):
        raise ValueError("invalid_image")
    try:
        decoded = base64.b64decode(raw, validate=True)
    except Exception:
        raise ValueError("invalid_image")
    if not MIN_IMAGE_BYTES <= len(decoded) <= MAX_IMAGE_BYTES:
        raise ValueError("invalid_image_size")
    mime = None
    for magic, candidate in _IMAGE_MAGIC:
        if decoded.startswith(magic):
            mime = candidate
            break
    if mime is None and decoded[:4] == b"RIFF" and decoded[8:12] == b"WEBP":
        mime = "image/webp"
    if mime is None or (declared and declared != mime):
        raise ValueError("invalid_image")
    return decoded, mime


def normalize_document_number(value: str) -> str:
    """Strip separators/spaces, upper-case. Length-bounded; the caller
    stores only the HMAC + masked tail, never this value."""
    number = re.sub(r"[\s\-]", "", str(value or "")).upper()
    if not 5 <= len(number) <= 32 or not re.fullmatch(r"[A-Z0-9]+", number):
        raise ValueError("invalid_document_number")
    return number


def mask_document_number(number: str) -> str:
    tail = number[-2:] if len(number) >= 2 else ""
    return f"•••{tail}"


def document_number_hash(number: str, country_code: str, key: bytes) -> str:
    """Keyed HMAC so the stored hash cannot be brute-forced offline
    against structured national-ID number spaces."""
    msg = f"{str(country_code or '').upper()}:{number}".encode()
    return hmac.new(key, msg, hashlib.sha256).hexdigest()


def badge_expiry(doc_expires_on: Optional[str],
                 now: Optional[datetime] = None) -> datetime:
    """Badge never outlives the document, and never exceeds a year."""
    now = now or _now()
    cap = now + timedelta(days=BADGE_MAX_DAYS)
    doc_exp = _parse_dt(doc_expires_on)
    if doc_exp is None:
        return cap
    return min(cap, doc_exp)


def purge_due(row: dict, now: Optional[datetime] = None) -> bool:
    now = now or _now()
    if row.get("docs_purged_at"):
        return False
    purge_after = _parse_dt(row.get("purge_after"))
    return bool(purge_after and purge_after <= now)


def public_status(row: Optional[dict], user: dict, enabled: bool,
                  now: Optional[datetime] = None) -> dict:
    """Owner-facing status: no document number beyond the masked tail,
    no image references, honest claim wording key for clients."""
    now = now or _now()
    expires = _parse_dt(user.get("identity_expires_at"))
    badge_active = bool(user.get("verified")) and (
        expires is None or expires > now)
    out = {
        "enabled": bool(enabled),
        "consent_version": CONSENT_VERSION,
        "document_types": list(document_types_for(user.get("country_code"))),
        "badge_active": badge_active,
        "badge_expires_at": expires.isoformat() if expires else None,
        "claim": "identity_document_reviewed_not_guarantee",
        "retention_days_after_decision": DOC_RETENTION_AFTER_DECISION_DAYS,
        "status": "none",
    }
    if row:
        out.update({
            "submission_id": row.get("id"),
            "status": row.get("status") or "none",
            "document_type": row.get("document_type"),
            "document_number_masked": row.get("document_number_masked"),
            "submitted_at": row.get("created_at"),
            "decided_at": row.get("decided_at"),
            "reject_reason": row.get("reject_reason"),
            "docs_purged": bool(row.get("docs_purged_at")),
        })
    return out


def admin_view(row: dict) -> dict:
    """Admin queue/detail view: masked, no ciphertext, no full number."""
    return {
        "id": row.get("id"),
        "user_id": row.get("user_id"),
        "user_name": row.get("user_name"),
        "country_code": row.get("country_code"),
        "status": row.get("status"),
        "document_type": row.get("document_type"),
        "document_number_masked": row.get("document_number_masked"),
        "doc_expires_on": row.get("doc_expires_on"),
        "has_back": bool(row.get("back_cipher")),
        "duplicate_suspect": bool(row.get("duplicate_suspect")),
        "consent_version": row.get("consent_version"),
        "consent_at": row.get("consent_at"),
        "created_at": row.get("created_at"),
        "decided_at": row.get("decided_at"),
        "decided_by": row.get("decided_by"),
        "first_review_by": row.get("first_review_by"),
        "first_review_at": row.get("first_review_at"),
        "reject_reason": row.get("reject_reason"),
        "docs_purged": bool(row.get("docs_purged_at")),
        "purge_after": row.get("purge_after"),
    }


# ------------------------------------------------------------- encryption

def _fernet():
    """Dedicated key only — never derive from JWT/MFA secrets, so a
    KYC key rotation/compromise stays scoped to KYC documents."""
    key = os.environ.get("KYC_DOC_ENCRYPTION_KEY", "").strip()
    if not key:
        return None
    try:
        from cryptography.fernet import Fernet
        return Fernet(key.encode())
    except Exception:
        return None


def _hmac_key() -> Optional[bytes]:
    key = os.environ.get("KYC_DOC_ENCRYPTION_KEY", "").strip()
    return hashlib.sha256(key.encode()).digest() if key else None


# ---------------------------------------------------------------- router

class KycSubmitIn(BaseModel):
    document_type: str = Field(min_length=2, max_length=40)
    document_number: str = Field(min_length=5, max_length=40)
    doc_expires_on: Optional[str] = Field(default=None, max_length=40)
    front_image_base64: str = Field(min_length=100, max_length=7_000_000)
    back_image_base64: Optional[str] = Field(default=None, max_length=7_000_000)
    consent: bool = False
    consent_version: str = Field(default="", max_length=40)


class KycDecisionIn(BaseModel):
    decision: str = Field(pattern="^(approve|reject)$")
    reason_code: Optional[str] = Field(default=None, max_length=40)


def build_kyc_router(*, db, get_current_user, require_admin, admin_log,
                     notify, flag_enabled) -> APIRouter:
    """flag_enabled: async () -> bool. notify/admin_log are the
    server's existing helpers (late-bound lambdas are fine).
    S09: approving KYC grants NO coins of any kind (earned referral
    coins are a separate path and are not touched here)."""
    kyc_router = APIRouter(tags=["kyc"])

    async def _require_enabled():
        if not await flag_enabled():
            raise HTTPException(403, "kyc_feature_disabled")

    async def _audit(action, actor_id, submission_id, user_id, meta=None):
        try:
            await db.kyc_audit.insert_one({
                "id": str(uuid.uuid4()), "action": action,
                "actor_id": actor_id, "submission_id": submission_id,
                "user_id": user_id, "meta": meta or {},
                "ts": _now().isoformat(),
            })
        except Exception:
            pass  # audit must never break the user action; admin_log mirrors

    async def _purge_docs(row, actor_id, reason):
        now = _now()
        await db.kyc_submissions.update_one(
            {"id": row["id"]},
            {"$set": {"front_cipher": None, "back_cipher": None,
                      "docs_purged_at": now.isoformat(),
                      "purge_reason": reason}})
        await _audit("docs_purged", actor_id, row["id"], row.get("user_id"),
                     {"reason": reason})

    async def _lazy_purge(rows, actor_id="system"):
        for row in rows or []:
            if purge_due(row):
                await _purge_docs(row, actor_id, "retention_expired")
                row["front_cipher"] = row["back_cipher"] = None
                row["docs_purged_at"] = _now().isoformat()

    async def _latest(user_id):
        rows = await db.kyc_submissions.find(
            {"user_id": user_id}).sort("created_at", -1).limit(1).to_list(1)
        return rows[0] if rows else None

    @kyc_router.get("/users/me/kyc")
    async def my_kyc(user: dict = Depends(get_current_user)):
        row = await _latest(user["id"])
        if row:
            await _lazy_purge([row])
        return public_status(row, user, await flag_enabled())

    @kyc_router.post("/users/me/kyc", status_code=201)
    async def submit_kyc(body: KycSubmitIn,
                         user: dict = Depends(get_current_user)):
        await _require_enabled()
        if body.consent is not True or body.consent_version != CONSENT_VERSION:
            raise HTTPException(422, "kyc_consent_required")
        country = str(user.get("country_code") or "").upper()
        if body.document_type not in document_types_for(country):
            raise HTTPException(422, "kyc_document_type_not_accepted")
        fernet, hkey = _fernet(), _hmac_key()
        if fernet is None or hkey is None:
            # Fail closed: no key, no document collection. Ever.
            raise HTTPException(503, "kyc_storage_not_configured")
        now = _now()
        expires = _parse_dt(user.get("identity_expires_at"))
        if user.get("verified") and (expires is None or expires > now):
            raise HTTPException(409, "kyc_already_verified")
        pending = await db.kyc_submissions.find_one(
            {"user_id": user["id"],
             "status": {"$in": ["pending", "pending_second_review"]}},
            {"_id": 0, "id": 1})
        if pending:
            raise HTTPException(409, "kyc_already_pending")
        cutoff = (now - timedelta(days=30)).isoformat()
        recent = await db.kyc_submissions.count_documents(
            {"user_id": user["id"], "created_at": {"$gte": cutoff}})
        if recent >= MAX_SUBMISSIONS_30D:
            raise HTTPException(429, "kyc_too_many_submissions")
        try:
            number = normalize_document_number(body.document_number)
            front, front_mime = validate_document_image(body.front_image_base64)
            back, back_mime = (validate_document_image(body.back_image_base64)
                               if body.back_image_base64 else (None, None))
        except ValueError as exc:
            raise HTTPException(422, str(exc))
        doc_exp = _parse_dt(body.doc_expires_on)
        if body.doc_expires_on and (doc_exp is None or doc_exp <= now):
            raise HTTPException(422, "kyc_document_expired")
        number_hash = document_number_hash(number, country, hkey)
        duplicate = await db.kyc_submissions.find_one(
            {"document_number_hash": number_hash,
             "user_id": {"$ne": user["id"]},
             "status": {"$in": ["pending", "pending_second_review",
                                "approved"]}},
            {"_id": 0, "id": 1})
        row = {
            "id": str(uuid.uuid4()), "user_id": user["id"],
            "user_name": (user.get("name") or "")[:120],
            "country_code": country, "status": "pending",
            "document_type": body.document_type,
            "document_number_hash": number_hash,
            "document_number_masked": mask_document_number(number),
            "doc_expires_on": body.doc_expires_on,
            "front_cipher": fernet.encrypt(front).decode(),
            "front_mime": front_mime,
            "back_cipher": fernet.encrypt(back).decode() if back else None,
            "back_mime": back_mime,
            "duplicate_suspect": bool(duplicate),
            "consent_version": CONSENT_VERSION,
            "consent_at": now.isoformat(),
            "created_at": now.isoformat(),
            "purge_after": (now + timedelta(days=PENDING_EXPIRY_DAYS)).isoformat(),
            "docs_purged_at": None,
        }
        await db.kyc_submissions.insert_one(dict(row))
        await _audit("submitted", user["id"], row["id"], user["id"],
                     {"document_type": body.document_type,
                      "duplicate_suspect": bool(duplicate)})
        return public_status(row, user, True, now)

    @kyc_router.delete("/users/me/kyc")
    async def withdraw_kyc(user: dict = Depends(get_current_user)):
        """Consent withdrawal / erasure: purge documents now; an active
        badge that rested on this consent is revoked with it."""
        # Erasure covers EVERY submission of this user, not only the
        # latest: an older rejected/approved row still holds document
        # images until its retention date, and consent withdrawal must
        # purge those now too.
        rows = await db.kyc_submissions.find(
            {"user_id": user["id"]}).sort("created_at", -1).limit(200).to_list(200)
        row = rows[0] if rows else None
        for item in rows:
            if not item.get("docs_purged_at"):
                await _purge_docs(item, user["id"], "consent_withdrawn")
                item["front_cipher"] = item["back_cipher"] = None
                item["docs_purged_at"] = _now().isoformat()
            if item.get("status") in ("pending",
                                      "pending_second_review"):
                await db.kyc_submissions.update_one(
                    {"id": item["id"]}, {"$set": {"status": "withdrawn"}})
                item["status"] = "withdrawn"
        revoked = False
        if user.get("verified") and user.get("identity_method") == METHOD:
            await db.users.update_one(
                {"id": user["id"]},
                {"$set": {"verified": False, "identity_expires_at": None,
                          "identity_method": None,
                          "identity_verified_by": None}})
            revoked = True
            user = {**user, "verified": False, "identity_expires_at": None}
        await _audit("consent_withdrawn", user["id"],
                     (row or {}).get("id"), user["id"],
                     {"badge_revoked": revoked})
        return {**public_status(row, user, await flag_enabled()),
                "badge_revoked": revoked}

    @kyc_router.get("/admin/kyc/queue")
    async def kyc_queue(status: str = Query(default="pending", max_length=20),
                        country_code: Optional[str] = Query(default=None, max_length=8),
                        limit: int = Query(default=50, ge=1, le=100),
                        admin: dict = Depends(require_admin)):
        query = {"status": status}
        if country_code and country_code.upper() != "ALL":
            query["country_code"] = country_code.upper()
        rows = await db.kyc_submissions.find(query).sort(
            "created_at", 1).limit(limit).to_list(limit)
        await _lazy_purge(rows, admin["id"])
        return {"items": [admin_view(r) for r in rows],
                "enabled": await flag_enabled()}

    @kyc_router.get("/admin/kyc/{submission_id}")
    async def kyc_detail(submission_id: str,
                         admin: dict = Depends(require_admin)):
        row = await db.kyc_submissions.find_one({"id": submission_id})
        if not row:
            raise HTTPException(404, "kyc_submission_not_found")
        await _lazy_purge([row], admin["id"])
        return admin_view(row)

    @kyc_router.get("/admin/kyc/{submission_id}/document/{side}")
    async def kyc_document(submission_id: str, side: str,
                           admin: dict = Depends(require_admin)):
        if side not in ("front", "back"):
            raise HTTPException(404, "kyc_document_not_found")
        row = await db.kyc_submissions.find_one({"id": submission_id})
        if row and purge_due(row):
            # Retention is enforced at the point of access, not only by
            # the purge sweep: a document past purge_after must never be
            # served again even if the sweep has not run yet.
            await _lazy_purge([row], admin["id"])
        cipher = (row or {}).get(f"{side}_cipher")
        if not row or not cipher:
            raise HTTPException(404, "kyc_document_not_found")
        fernet = _fernet()
        if fernet is None:
            raise HTTPException(503, "kyc_storage_not_configured")
        try:
            data = fernet.decrypt(cipher.encode())
        except Exception:
            raise HTTPException(503, "kyc_document_unreadable")
        await _audit("document_viewed", admin["id"], submission_id,
                     row.get("user_id"), {"side": side})
        await admin_log(admin["id"], "kyc_document_viewed", submission_id,
                        {"side": side})
        return Response(content=data,
                        media_type=row.get(f"{side}_mime") or "image/jpeg",
                        headers={"Cache-Control": "no-store, private",
                                 "X-Content-Type-Options": "nosniff",
                                 "Content-Disposition": "inline"})

    @kyc_router.post("/admin/kyc/{submission_id}/decision")
    async def kyc_decision(submission_id: str, body: KycDecisionIn,
                           admin: dict = Depends(require_admin)):
        """S09 two-person rule: the first admin approval only moves
        the submission to pending_second_review (no badge); a
        DIFFERENT second admin must approve the same submission
        (the evidence reference is the submission itself) before the
        badge is granted. Rejection is immediate. No coins are
        granted on approval."""
        await _require_enabled()
        if body.decision == "reject" and body.reason_code not in REJECT_REASONS:
            raise HTTPException(422, "kyc_reject_reason_required")
        now = _now()
        existing = await db.kyc_submissions.find_one({"id": submission_id})
        if not existing:
            raise HTTPException(409, "kyc_not_pending")
        if body.decision == "approve" \
                and existing.get("user_id") == admin["id"]:
            raise HTTPException(403, "admin_grant_self_forbidden")
        purge_after = _parse_dt(existing.get("purge_after"))
        if existing.get("status") in ("pending",
                                      "pending_second_review") \
                and purge_after is not None and purge_after <= now:
            # (Not purge_due(): a prior document view may already have
            # purged the images, which must not resurrect decidability.)
            # Pending submissions expire after 90 days: past purge_after
            # the documents are purged and no badge may be granted on
            # them, sweep or no sweep.
            await db.kyc_submissions.update_one(
                {"id": submission_id, "status": existing["status"]},
                {"$set": {"status": "expired"}})
            await _lazy_purge([existing], admin["id"])
            raise HTTPException(409, "kyc_submission_expired")
        if body.decision == "approve" and existing.get("doc_expires_on"):
            doc_exp = _parse_dt(existing.get("doc_expires_on"))
            if doc_exp is None or doc_exp <= now:
                # The document expired while pending (or its stored
                # expiry is unreadable): approving would grant a badge
                # already past expiry. Fail closed; the row stays
                # pending so it can be rejected properly.
                raise HTTPException(422, "kyc_document_expired")
        if body.decision == "approve" \
                and existing.get("status") == "pending":
            # First review: record it, grant nothing yet.
            result = await db.kyc_submissions.update_one(
                {"id": submission_id, "status": "pending"},
                {"$set": {"status": "pending_second_review",
                          "first_review_by": admin["id"],
                          "first_review_at": now.isoformat()}})
            if not getattr(result, "modified_count", 0):
                raise HTTPException(409, "kyc_not_pending")
            row = await db.kyc_submissions.find_one({"id": submission_id})
            await _audit("decision_pending_second_review", admin["id"],
                         submission_id, row["user_id"], {})
            await admin_log(admin["id"],
                            "kyc_pending_second_review", submission_id,
                            {"user_id": row["user_id"]})
            return admin_view(row)
        if body.decision == "approve" \
                and existing.get("status") == "pending_second_review" \
                and existing.get("first_review_by") == admin["id"]:
            raise HTTPException(409, "second_reviewer_must_differ")
        new_status = "approved" if body.decision == "approve" else "rejected"
        # Atomic claim: only a still-pending row can be decided, so two
        # admins (or a double tap) cannot decide twice. Approval is
        # claimable only from pending_second_review (second reviewer).
        claim_status = ("pending_second_review"
                        if body.decision == "approve"
                        else existing.get("status"))
        if claim_status not in ("pending", "pending_second_review"):
            raise HTTPException(409, "kyc_not_pending")
        result = await db.kyc_submissions.update_one(
            {"id": submission_id, "status": claim_status},
            {"$set": {"status": new_status, "decided_at": now.isoformat(),
                      "decided_by": admin["id"],
                      "reject_reason": body.reason_code
                      if body.decision == "reject" else None,
                      "purge_after": (now + timedelta(
                          days=DOC_RETENTION_AFTER_DECISION_DAYS)).isoformat()}})
        if not getattr(result, "modified_count", 0):
            raise HTTPException(409, "kyc_not_pending")
        row = await db.kyc_submissions.find_one({"id": submission_id})
        if body.decision == "approve":
            expiry = badge_expiry(row.get("doc_expires_on"), now)
            await db.users.update_one(
                {"id": row["user_id"]},
                {"$set": {"verified": True,
                          "identity_verified_at": now.isoformat(),
                          "identity_expires_at": expiry.isoformat(),
                          "identity_method": METHOD,
                          "identity_verified_by": admin["id"],
                          "identity_evidence_reference":
                              f"kyc_submission:{submission_id}",
                          "identity_review_requested_by":
                              row.get("first_review_by"),
                          "identity_second_reviewer_id": admin["id"]}})
            # S09: no coins on KYC approval.
            await notify(row["user_id"], ntype="kyc_approved", url="/profile",
                         template="kyc_approved", params={})
        else:
            await notify(row["user_id"], ntype="kyc_rejected", url="/profile",
                         template="kyc_rejected",
                         params={"reason": body.reason_code})
        await _audit(f"decision_{new_status}", admin["id"], submission_id,
                     row["user_id"], {"reason": body.reason_code,
                                      "first_review_by":
                                          row.get("first_review_by")})
        await admin_log(admin["id"], f"kyc_{new_status}", submission_id,
                        {"user_id": row["user_id"],
                         "reason": body.reason_code,
                         "first_review_by": row.get("first_review_by")})
        return admin_view(row)

    @kyc_router.post("/admin/kyc/users/{target_id}/revoke")
    async def kyc_revoke(target_id: str,
                         admin: dict = Depends(require_admin)):
        """Revoke a KYC badge (fraud report, document invalidated).
        Works even while the feature flag is off — revocation is a
        safety action, never gated by the rollout flag."""
        target = await db.users.find_one(
            {"id": target_id}, {"_id": 0, "id": 1, "verified": 1,
                                "identity_method": 1})
        if not target:
            raise HTTPException(404, "user_not_found")
        await db.users.update_one(
            {"id": target_id},
            {"$set": {"verified": False, "identity_expires_at": None,
                      "identity_method": None, "identity_verified_by": None}})
        row = await _latest(target_id)
        if row and row.get("status") == "approved":
            await db.kyc_submissions.update_one(
                {"id": row["id"]},
                {"$set": {"status": "revoked",
                          "purge_after": _now().isoformat()}})
            if not row.get("docs_purged_at"):
                await _purge_docs(row, admin["id"], "badge_revoked")
        await notify(target_id, ntype="kyc_revoked", url="/profile",
                     template="kyc_revoked", params={})
        await _audit("badge_revoked", admin["id"], (row or {}).get("id"),
                     target_id, {})
        await admin_log(admin["id"], "kyc_badge_revoked", target_id, {})
        return {"user_id": target_id, "badge_active": False}

    @kyc_router.post("/admin/kyc/purge-expired")
    async def kyc_purge_expired(admin: dict = Depends(require_admin)):
        """Retention sweep (also lazy on reads). Owner should schedule
        this; it is idempotent and bounded per call."""
        now_iso = _now().isoformat()
        rows = await db.kyc_submissions.find(
            {"purge_after": {"$lte": now_iso},
             "docs_purged_at": None}).limit(200).to_list(200)
        purged = 0
        for row in rows:
            if row.get("status") in ("pending",
                                     "pending_second_review"):
                await db.kyc_submissions.update_one(
                    {"id": row["id"]}, {"$set": {"status": "expired"}})
            await _purge_docs(row, admin["id"], "retention_expired")
            purged += 1
        # S07: purge is an admin mutation — audited with actor/reason.
        await admin_log(admin["id"], "kyc_purge_expired", "kyc",
                        {"reason": "retention_expired",
                         "purged": purged})
        return {"purged": purged}

    return kyc_router
