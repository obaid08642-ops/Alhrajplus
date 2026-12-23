"""Phase 3 slice 3C: full resumable listing drafts (server contract).

Replaces the alert-only snapshot in ``draft_listings`` (title/category/city/
price/images_count, one row per user, no resume) with complete drafts the
web/mobile posting journeys (3D/3E) autosave and resume across devices:

- up to ``MAX_CREATE_DRAFTS`` publish drafts per user **per country** plus
  one edit draft per (user, listing); an edit draft never touches the live
  listing until explicit publish;
- every autosave bumps ``version``; a client saving from a stale
  ``base_version`` gets a 409 carrying the server copy (device conflict is
  surfaced, never silently overwritten) unless it forces. A
  ``base_version`` from the future (> current) is also a 409 — it can
  only come from a different draft/incarnation. ``base_version=None``
  stays allowed for current clients (last-write-wins), documented here
  rather than breaking shipped autosave;
- publish is idempotent: the draft keeps a tombstone with the published
  listing id, so a network retry with the same key returns the same
  listing instead of creating a duplicate;
- drafts expire ``EXPIRY_DAYS`` after last update. Expiry is a sweep (not
  a Mongo TTL index) so orphaned uploaded media can be cleaned up through
  the same media-cleanup path listings use — media still referenced by a
  listing or another draft is never deleted.

Closure-audit hardening (D3-D9):
- publishing is a lease: claiming extends ``expires_at`` by
  ``PUBLISH_LEASE`` and stamps ``publishing_started_at``; the sweep
  never deletes a publishing draft younger than its lease, and a
  publishing draft older than the lease with no published listing is
  recovered back to active instead of deleted (crashed publish);
- deletes are conditional on the observed status/expires_at/version,
  so a concurrent autosave/claim is never deleted from under its owner;
- orphan-media reference checks read *all* referencing rows (no 100-row
  cap) and run at cleanup time, after the conditional delete;
- edit-draft uniqueness is backed by a partial unique index
  (user, kind, listing_id) in server startup; DuplicateKey on insert
  returns the existing draft idempotently, as does a client_draft_id
  collision; the max-5 cap is rechecked after insert with rollback of
  the excess newest draft (best-effort race guard);
- expired/published corpses never block a fresh draft: an expired edit
  draft or an expired/published client_draft_id is deleted and replaced;
- edit drafts snapshot the listing's ``updated_at`` at creation
  (``base_listing_updated_at``) so publish can 409 when the listing
  changed underneath the draft (server.py enforces, ``force`` overrides);
- sanitize rejects NaN/Inf, out-of-bounds lat/lng, parses show_phone
  strictly ("false" is False), drops ``$``/dotted custom-field keys,
  and aligns title/description caps with the listing limits.

Country isolation: the draft's country is derived server-side from the
account (same boundary as create_listing, except drafts reject a
foreign-country echo even for admins — D8, isolation stays simple);
list/get only ever return the account's current country, so switching
country hides — never leaks or moves — drafts from the other marketplace.

This module is storage/service logic only; HTTP routes and the actual
create/update calls live in server.py so publish reuses the exact listing
validation path.
"""
from __future__ import annotations

import json
import math
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable, Callable, Optional

MAX_CREATE_DRAFTS = 5
EXPIRY_DAYS = 30
TOMBSTONE_DAYS = 7
PUBLISH_LEASE = timedelta(hours=1)
MAX_IMAGES = 30
MAX_VIDEOS = 5
MAX_CUSTOM_FIELDS_BYTES = 64 * 1024
MAX_MEDIA_URL_LEN = 2048
POST_TYPE_VALUES = ("offer", "request", "seeker", "lost_item", "found_item")

# Payload fields a client may autosave. Anything else is dropped, so a
# draft can never smuggle server-owned fields (status, moderation, views)
# into the publish path.
DRAFT_FIELDS = (
    "title", "description", "price", "currency", "category", "subcategory",
    "custom_fields", "images", "videos", "region_id", "city_id",
    "district_id", "location_id", "city", "district", "region",
    "lat", "lng", "show_phone", "contact_phone", "contact_phone_source",
    "post_type", "listing_format", "step", "ai_state",
    # Batch4: the mandatory defect declaration autosaves with the
    # draft so publish can enforce it. IMEI/VIN deliberately do NOT
    # autosave (full identifiers are publish-time only, never
    # persisted in a draft) — see ListingDraftPublishIn.
    "defects_declaration",
    # Final sweep A: barter/rental mode blocks + short-video flag
    # autosave with the draft (publish revalidates them fully).
    "listing_mode", "barter", "rental_terms", "short_video",
    # Final sweep B: minimum-offer floor autosaves (publish
    # revalidates against the final price/mode).
    "min_offer_amount", "min_offer_visibility",
)

_STR_CAPS = {
    # title/description align with ListingIn limits (120/4000, D9) so a
    # draft can never autosave text publish would reject for length.
    "title": 120, "description": 4000, "currency": 16, "category": 80,
    "subcategory": 80, "region_id": 120, "city_id": 120,
    "district_id": 120, "location_id": 120, "city": 200, "district": 200,
    "region": 200, "contact_phone": 40, "contact_phone_source": 16,
    "post_type": 32, "listing_format": 16, "step": 64,
    "listing_mode": 16, "min_offer_visibility": 16,
}


class DraftError(Exception):
    """Service error carrying the HTTP status the route should return."""

    def __init__(self, status: int, detail: str, draft: Optional[dict] = None):
        super().__init__(detail)
        self.status = status
        self.detail = detail
        self.draft = draft


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value: Optional[datetime]) -> Optional[datetime]:
    """Mongo stores UTC but Motor (tz_aware=False, the server default)
    returns naive datetimes; comparing those with aware ``_now()``
    raised TypeError on every draft read after create. Treat naive
    values read back from storage as the UTC they are."""
    if isinstance(value, datetime) and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def _clean_keys(value):
    """Recursively drop dict keys Mongo would treat as operators/paths
    (``$``-prefixed or dotted) from client JSON (D9)."""
    if isinstance(value, dict):
        return {k: _clean_keys(v) for k, v in value.items()
                if isinstance(k, str) and "$" not in k and "." not in k}
    if isinstance(value, list):
        return [_clean_keys(v) for v in value]
    return value


def _contains_nonfinite(value) -> bool:
    if isinstance(value, float):
        return not math.isfinite(value)
    if isinstance(value, dict):
        return any(_contains_nonfinite(v) for v in value.values())
    if isinstance(value, list):
        return any(_contains_nonfinite(v) for v in value)
    return False


def _strict_bool(value, field: str) -> Optional[bool]:
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, str):
        low = value.strip().lower()
        if low in ("true", "1", "yes"):
            return True
        if low in ("false", "0", "no"):
            return False
    if isinstance(value, int) and value in (0, 1):
        return bool(value)
    raise DraftError(422, f"حقل {field} غير صالح")


def sanitize_payload(payload: dict) -> dict:
    """Keep only draft fields, with size caps. Drafts are partial by
    design: no required-field validation happens here (publish does it).
    Explicit nulls are preserved — on edit-draft publish they clear the
    field (price/subcategory/contact, D7)."""
    if not isinstance(payload, dict):
        raise DraftError(422, "حمولة المسودة غير صالحة")
    out: dict[str, Any] = {}
    if payload.get("listing_format") not in (None, "standard", "auction", "story"):
        raise DraftError(422, "صيغة نشر غير صالحة")
    if payload.get("post_type") not in (None, "") and \
            payload.get("post_type") not in POST_TYPE_VALUES:
        raise DraftError(422, "post_type: قيمة غير صالحة")
    if payload.get("listing_mode") not in (
            None, "standard", "barter", "rental"):
        raise DraftError(422, "وضع إعلان غير صالح")
    if payload.get("min_offer_visibility") not in (
            None, "public", "hidden"):
        raise DraftError(422, "ظهور الحد الأدنى غير صالح")
    for field in DRAFT_FIELDS:
        if field not in payload:
            continue
        value = payload[field]
        if field in _STR_CAPS:
            if value is None:
                out[field] = None
            elif isinstance(value, str):
                out[field] = value[: _STR_CAPS[field]]
            else:
                raise DraftError(422, f"حقل {field} غير صالح")
        elif field in ("price", "min_offer_amount"):
            if value is None:
                out[field] = None
            elif isinstance(value, (int, float)) and not isinstance(value, bool):
                # Bounds first: math.isfinite() raises OverflowError on a
                # huge JSON int (10**400) instead of returning False, so
                # the range check must reject it before isfinite runs.
                # NaN fails both comparisons and is caught by isfinite.
                if value < 0 or value > 1_000_000_000_000 \
                        or not math.isfinite(value):
                    raise DraftError(422, "السعر خارج النطاق المسموح")
                out[field] = float(value)
            else:
                raise DraftError(422, "السعر غير صالح")
        elif field in ("images", "videos"):
            cap = MAX_IMAGES if field == "images" else MAX_VIDEOS
            if not isinstance(value, list) or len(value) > cap:
                raise DraftError(422, f"عدد {field} يتجاوز الحد المسموح")
            urls = []
            for url in value:
                if not isinstance(url, str) or len(url) > MAX_MEDIA_URL_LEN:
                    raise DraftError(422, "رابط وسائط غير صالح")
                urls.append(url)
            out[field] = urls
        elif field in ("barter", "rental_terms", "short_video"):
            if value is None:
                out[field] = None
                continue
            if not isinstance(value, dict) \
                    or _contains_nonfinite(value):
                raise DraftError(422, f"حقل {field} غير صالح")
            cleaned = _clean_keys(value)
            if len(json.dumps(cleaned, ensure_ascii=False)
                   .encode()) > 8192:
                raise DraftError(422, f"حقل {field} كبير جدًا")
            out[field] = cleaned
        elif field == "defects_declaration":
            if value is None:
                out[field] = None
                continue
            if not isinstance(value, dict):
                raise DraftError(422, "إفصاح العيوب غير صالح")
            cleaned = _clean_keys(value)
            if len(json.dumps(cleaned, ensure_ascii=False)
                   .encode()) > MAX_CUSTOM_FIELDS_BYTES:
                raise DraftError(422, "إفصاح العيوب كبير جدًا")
            out[field] = cleaned
        elif field in ("custom_fields", "ai_state"):
            if value is None and field == "ai_state":
                out[field] = None
                continue
            if not isinstance(value, dict):
                raise DraftError(422, "الحقول المخصصة غير صالحة")
            if _contains_nonfinite(value):
                raise DraftError(422, "قيمة رقمية غير صالحة في الحقول المخصصة")
            cleaned = _clean_keys(value)
            if field == "custom_fields":
                # Identifiers are publish-time only: a full VIN/IMEI
                # typed into a taxonomy spec field must never
                # persist in an autosaved draft (contract §3).
                cleaned.pop("vin", None)
                cleaned.pop("imei", None)
            if len(json.dumps(cleaned, ensure_ascii=False).encode()) > MAX_CUSTOM_FIELDS_BYTES:
                raise DraftError(422, "الحقول المخصصة كبيرة جدًا")
            out[field] = cleaned
        elif field in ("lat", "lng"):
            if value is None:
                out[field] = None
            elif isinstance(value, (int, float)) and not isinstance(value, bool):
                bound = 90 if field == "lat" else 180
                # Bounds first, same OverflowError reason as price above.
                if not -bound <= value <= bound \
                        or not math.isfinite(value):
                    raise DraftError(422, f"حقل {field} خارج النطاق")
                out[field] = float(value)
            else:
                raise DraftError(422, f"حقل {field} غير صالح")
        elif field == "show_phone":
            out[field] = _strict_bool(value, field)
    return out


def serialize(doc: dict) -> dict:
    out = {k: v for k, v in doc.items() if k != "_id"}
    for field in ("created_at", "updated_at", "expires_at",
                  "publishing_started_at", "abandoned_reminded_at"):
        value = out.get(field)
        if isinstance(value, datetime):
            # Naive storage values are UTC; emit the offset so clients
            # never parse them as local time.
            out[field] = _aware(value).isoformat()
    return out


def _lease_end(doc: dict) -> Optional[datetime]:
    # The lease runs from the claim stamp, not expires_at: a fresh
    # draft claimed today has expires_at ~30d out, and a crashed
    # publish must still recover after the lease, not after 30 days.
    started = doc.get("publishing_started_at")
    if isinstance(started, datetime):
        return _aware(started) + PUBLISH_LEASE
    expires = doc.get("expires_at")
    return _aware(expires) if isinstance(expires, datetime) else None


def _is_expired(doc: dict, now: datetime) -> bool:
    # A publishing draft inside its lease is never expired (D3), even
    # if a pre-lease claim left expires_at in the past.
    if doc.get("status") == "publishing":
        lease_end = _lease_end(doc)
        if lease_end is not None and now < lease_end:
            return False
    expires = doc.get("expires_at")
    return isinstance(expires, datetime) and _aware(expires) <= _aware(now)


def _is_corpse(doc: dict, now: datetime) -> bool:
    """Expired or already-published draft that must not block a fresh
    create with the same client/edit identity (D7). A publishing draft
    inside its lease is alive, never a corpse."""
    if doc.get("status") == "published":
        return True
    return _is_expired(doc, now)


async def _get_owned(coll, user_id: str, draft_id: str,
                     country: str) -> dict:
    doc = await coll.find_one({"id": draft_id, "user_id": user_id})
    if not doc or doc.get("country_code") != country:
        # Wrong country reads as not-found: isolation, no existence leak.
        raise DraftError(404, "المسودة غير موجودة")
    if _is_expired(doc, _now()):
        raise DraftError(410, "انتهت صلاحية المسودة")
    return doc


async def list_drafts(coll, user_id: str, country: str) -> list[dict]:
    now = _now()
    cursor = coll.find({
        "user_id": user_id, "country_code": country,
        "status": {"$in": ["active", "publishing"]},
    }).sort("updated_at", -1)
    rows = await cursor.to_list(length=50)
    return [serialize(r) for r in rows if not _is_expired(r, now)]


async def get_draft(coll, user_id: str, draft_id: str, country: str) -> dict:
    return serialize(await _get_owned(coll, user_id, draft_id, country))


def _is_duplicate_key(exc: Exception) -> bool:
    return type(exc).__name__ == "DuplicateKeyError" \
        or getattr(exc, "code", None) == 11000


async def _delete_corpse(coll, doc: dict) -> bool:
    """Conditional delete of an observed corpse (D4): only the exact
    status/expires_at/version we read may be removed."""
    result = await coll.delete_one({
        "id": doc["id"], "status": doc.get("status"),
        "expires_at": doc.get("expires_at"),
        "version": doc.get("version")})
    return bool(getattr(result, "deleted_count", 0)
                or getattr(result, "matched_count", 0))


async def _find_existing(coll, user_id, country, kind, listing_id,
                         client_draft_id):
    if client_draft_id:
        existing = await coll.find_one(
            {"user_id": user_id, "client_draft_id": client_draft_id})
        if existing:
            return existing
    if kind == "edit":
        return await coll.find_one({
            "user_id": user_id, "kind": "edit", "listing_id": listing_id,
            "status": {"$in": ["active", "publishing"]}})
    return None


async def create_draft(coll, user_id: str, country: str, payload: dict,
                       kind: str = "create",
                       listing_id: Optional[str] = None,
                       client_draft_id: Optional[str] = None,
                       base_listing_updated_at: Optional[str] = None) -> dict:
    """Create a draft, or return the existing one for an idempotent retry
    (same client_draft_id) / the single edit draft for a listing.
    Expired/published corpses with the same identity are replaced (D7),
    never returned."""
    if kind not in ("create", "edit"):
        raise DraftError(422, "نوع مسودة غير صالح")
    if kind == "edit" and not listing_id:
        raise DraftError(422, "مسودة التعديل تحتاج معرّف الإعلان")
    fields = sanitize_payload(payload)
    now = _now()

    existing = await _find_existing(
        coll, user_id, country, kind, listing_id, client_draft_id)
    if existing:
        if existing.get("country_code") != country:
            raise DraftError(409, "هذه المسودة تخص دولة أخرى")
        if not _is_corpse(existing, now):
            return serialize(existing)
        await _delete_corpse(coll, existing)  # replace the corpse (D7)

    if kind == "create":
        count = await coll.count_documents({
            "user_id": user_id, "country_code": country, "kind": "create",
            "status": {"$in": ["active", "publishing"]},
            "expires_at": {"$gt": now},
        })
        if count >= MAX_CREATE_DRAFTS:
            raise DraftError(
                409, f"وصلت للحد الأقصى ({MAX_CREATE_DRAFTS} مسودات) — "
                     "احذف مسودة أو انشرها أولًا")

    doc = {
        "id": str(uuid.uuid4()),
        "user_id": user_id,
        "country_code": country,
        "kind": kind,
        "listing_id": listing_id if kind == "edit" else None,
        "client_draft_id": client_draft_id,
        "status": "active",
        "version": 1,
        "publish_key": None,
        "published_listing_id": None,
        "publishing_started_at": None,
        "base_listing_updated_at": base_listing_updated_at
        if kind == "edit" else None,
        "last_publish_error": None,
        # Abandoned-draft nudge (server._process_abandoned_drafts
        # reads THIS collection since the legacy draft_listings
        # snapshot retired): stamped when the one nudge for the
        # current idle spell fires, re-armed (None) by autosave /
        # failed publish so a later abandonment nudges again.
        "abandoned_reminded_at": None,
        **fields,
        "created_at": now,
        "updated_at": now,
        "expires_at": now + timedelta(days=EXPIRY_DAYS),
    }
    for attempt in range(2):
        try:
            await coll.insert_one(doc)
            break
        except Exception as exc:
            if not _is_duplicate_key(exc):
                raise
            # Unique index raced us (client_draft_id / edit-draft
            # partial index, D6): the winner is the idempotent result.
            winner = await _find_existing(
                coll, user_id, country, kind, listing_id, client_draft_id)
            if winner and winner.get("country_code") == country \
                    and not _is_corpse(winner, _now()):
                return serialize(winner)
            if winner and attempt == 0 and _is_corpse(winner, _now()):
                await _delete_corpse(coll, winner)
                continue  # retry the insert once past the corpse
            raise DraftError(409, "توجد مسودة مطابقة قيد الإنشاء")

    if kind == "create":
        # Max-5 race guard (D6): recount after insert; if concurrent
        # creates pushed us over, the excess *newest* drafts roll back
        # themselves. Older drafts (earlier created_at) always win.
        cursor = coll.find({
            "user_id": user_id, "country_code": country, "kind": "create",
            "status": {"$in": ["active", "publishing"]},
            "expires_at": {"$gt": _now()},
        }).sort("created_at", 1)
        rows = await cursor.to_list(length=None)
        if len(rows) > MAX_CREATE_DRAFTS:
            excess_ids = {r["id"] for r in rows[MAX_CREATE_DRAFTS:]}
            if doc["id"] in excess_ids:
                await coll.delete_one(
                    {"id": doc["id"], "status": "active", "version": 1})
                raise DraftError(
                    409, f"وصلت للحد الأقصى ({MAX_CREATE_DRAFTS} مسودات) — "
                         "احذف مسودة أو انشرها أولًا")
    return serialize(doc)


async def autosave_draft(coll, user_id: str, draft_id: str, country: str,
                         payload: dict, base_version: Optional[int] = None,
                         force: bool = False) -> dict:
    doc = await _get_owned(coll, user_id, draft_id, country)
    if doc.get("status") != "active":
        raise DraftError(409, "المسودة ليست قابلة للحفظ الآن",
                         draft=serialize(doc))
    if base_version is not None and not force:
        try:
            base = int(base_version)
        except (TypeError, ValueError):
            raise DraftError(422, "base_version غير صالح")
        current = int(doc.get("version") or 0)
        if base < current:
            raise DraftError(409, "تغيّرت المسودة من جهاز آخر",
                             draft=serialize(doc))
        if base > current:
            # From the future: a different incarnation of the draft —
            # never silently accept (D6).
            raise DraftError(409, "نسخة المسودة غير متطابقة",
                             draft=serialize(doc))
    fields = sanitize_payload(payload)
    now = _now()
    update = {**fields, "updated_at": now,
              "abandoned_reminded_at": None,  # re-arm the nudge
              "expires_at": now + timedelta(days=EXPIRY_DAYS)}
    result = await coll.update_one(
        {"id": draft_id, "user_id": user_id, "status": "active",
         "version": doc.get("version")},
        {"$set": update, "$inc": {"version": 1}})
    if not getattr(result, "matched_count", 0):
        fresh = await _get_owned(coll, user_id, draft_id, country)
        raise DraftError(409, "تغيّرت المسودة من جهاز آخر",
                         draft=serialize(fresh))
    return serialize({**doc, **update, "version": int(doc["version"]) + 1})


async def discard_draft(coll, user_id: str, draft_id: str,
                        country: str) -> dict:
    """Delete a draft; returns the deleted doc so the caller can clean up
    media that no listing/other draft references (rechecked by the
    caller after this delete, D5). The delete is conditional on the
    observed status/version (D4)."""
    doc = await _get_owned(coll, user_id, draft_id, country)
    if doc.get("status") == "publishing":
        raise DraftError(409, "المسودة قيد النشر الآن")
    result = await coll.delete_one({
        "id": draft_id, "user_id": user_id,
        "status": doc.get("status"), "version": doc.get("version")})
    deleted = getattr(result, "deleted_count", None)
    if deleted is None:
        deleted = getattr(result, "matched_count", 0)
    if not deleted:
        raise DraftError(409, "تغيّرت المسودة — أعد المحاولة")
    return doc


async def claim_for_publish(coll, user_id: str, draft_id: str, country: str,
                            publish_key: Optional[str]) -> tuple[dict, bool]:
    """Atomically claim a draft for publishing (lease, D3).

    Returns (doc, already_published). A retry with the same publish key
    after success returns the tombstone with already_published=True; a
    different key after success is a 409 carrying the listing id. The
    claim extends ``expires_at`` by the lease and stamps
    ``publishing_started_at`` so the sweep can neither delete nor
    recover a publish that is still legitimately running.
    """
    doc = await _get_owned(coll, user_id, draft_id, country)
    if doc.get("status") == "published":
        if publish_key and doc.get("publish_key") == publish_key:
            return doc, True
        raise DraftError(409, "نُشرت هذه المسودة بالفعل",
                         draft=serialize(doc))
    if doc.get("status") == "publishing":
        raise DraftError(409, "المسودة قيد النشر الآن — أعد المحاولة بعد لحظات",
                         draft=serialize(doc))
    now = _now()
    lease_expires = max(_aware(doc.get("expires_at")) or now,
                        now + PUBLISH_LEASE)
    result = await coll.update_one(
        {"id": draft_id, "user_id": user_id, "status": "active"},
        {"$set": {"status": "publishing", "publish_key": publish_key,
                  "publishing_started_at": now,
                  "expires_at": lease_expires, "updated_at": now}})
    if not getattr(result, "matched_count", 0):
        fresh = await _get_owned(coll, user_id, draft_id, country)
        if fresh.get("status") == "published" and publish_key \
                and fresh.get("publish_key") == publish_key:
            return fresh, True
        raise DraftError(409, "المسودة قيد النشر الآن", draft=serialize(fresh))
    return {**doc, "status": "publishing", "publish_key": publish_key,
            "publishing_started_at": now, "expires_at": lease_expires}, False


async def complete_publish(coll, draft_id: str, listing_id: str,
                           publish_key: Optional[str] = None) -> bool:
    """Tombstone a claimed draft. Conditional (D3): only the publishing
    claim — or the same publish_key recovered to active after lease
    expiry — may complete; a discarded/replaced draft is never
    resurrected. Returns whether the tombstone landed."""
    now = _now()
    query: dict = {"id": draft_id, "status": "publishing"}
    if publish_key:
        query = {"id": draft_id, "$or": [
            {"status": "publishing"},
            {"status": "active", "publish_key": publish_key}]}
    result = await coll.update_one(
        query,
        {"$set": {"status": "published",
                  "published_listing_id": listing_id,
                  "last_publish_error": None,
                  "publishing_started_at": None,
                  "updated_at": now,
                  "expires_at": now + timedelta(days=TOMBSTONE_DAYS)}})
    return bool(getattr(result, "matched_count", 0))


async def fail_publish(coll, draft_id: str, error: str) -> None:
    """Publish failed: the draft returns to active with the error kept,
    media and fields intact (design §6)."""
    await coll.update_one(
        {"id": draft_id, "status": "publishing"},
        {"$set": {"status": "active", "last_publish_error": error[:500],
                  "publishing_started_at": None,
                  "abandoned_reminded_at": None,  # re-arm the nudge
                  "updated_at": _now()}})


def _media_urls(value) -> list:
    # Smoke16-C shape-safe: a string `images` iterated characters
    # as URLs; non-string entries poisoned the reference query.
    if isinstance(value, str):
        return [value] if value.strip() else []
    if isinstance(value, (list, tuple)):
        return [v for v in value if isinstance(v, str) and v.strip()]
    return []


def draft_media(doc: dict) -> dict:
    # Smoke14-A: the 3D model URL was never part of draft media, so
    # discard/expiry orphaned it in storage forever (listing delete
    # already cleans models).
    doc = doc if isinstance(doc, dict) else {}
    cf = doc.get("custom_fields")
    model = cf.get("model_3d_url") if isinstance(cf, dict) else None
    return {"images": _media_urls(doc.get("images")),
            "videos": _media_urls(doc.get("videos")),
            "models": [model] if isinstance(model, str)
                      and model.strip() else []}


async def unreferenced_media(db, doc: dict) -> dict:
    """Media of a discarded/expired draft that no listing and no other
    live draft references — safe to delete from storage.

    Reads *all* referencing rows (``to_list(length=None)`` streams in
    driver batches): the old 100-row cap could miss the one listing
    still referencing a URL and false-orphan live media (D5). Callers
    invoke this at cleanup time, after the conditional delete, so the
    reference set is current."""
    media = draft_media(doc)
    urls = media["images"] + media["videos"] + media["models"]
    if not urls:
        return {"images": [], "videos": [], "models": []}
    referenced: set[str] = set()
    cursor = db.listings.find(
        {"$or": [{"images": {"$in": urls}}, {"videos": {"$in": urls}},
                 {"models": {"$in": urls}},
                 {"custom_fields.model_3d_url": {"$in": urls}}]},
        {"_id": 0, "images": 1, "videos": 1, "models": 1,
         "custom_fields": 1})
    for row in await cursor.to_list(length=None):
        if not isinstance(row, dict):
            continue
        referenced.update(_media_urls(row.get("images")))
        referenced.update(_media_urls(row.get("videos")))
        referenced.update(_media_urls(row.get("models")))
        _cf = row.get("custom_fields")
        _m = _cf.get("model_3d_url") if isinstance(_cf, dict) else None
        if isinstance(_m, str) and _m:
            referenced.add(_m)
    cursor = db.listing_drafts.find(
        {"id": {"$ne": doc.get("id")},
         "status": {"$in": ["active", "publishing"]},
         "$or": [{"images": {"$in": urls}}, {"videos": {"$in": urls}},
                 {"custom_fields.model_3d_url": {"$in": urls}}]},
        {"_id": 0, "images": 1, "videos": 1, "custom_fields": 1})
    for row in await cursor.to_list(length=None):
        if not isinstance(row, dict):
            continue
        referenced.update(_media_urls(row.get("images")))
        referenced.update(_media_urls(row.get("videos")))
        _cf = row.get("custom_fields")
        _m = _cf.get("model_3d_url") if isinstance(_cf, dict) else None
        if isinstance(_m, str) and _m:
            referenced.add(_m)
    return {
        "images": [u for u in media["images"] if u not in referenced],
        "videos": [u for u in media["videos"] if u not in referenced],
        "models": [u for u in media["models"] if u not in referenced],
    }


def is_meaningful(doc: dict) -> bool:
    """Mirror of the clients' isMeaningfulDraft (web/mobile
    postingJourney): a draft the user actually started. The
    abandoned-draft nudge must never fire for an empty shell
    (e.g. a sell-from-car prefill never touched is meaningful
    via category/title; a bare create with no fields is not)."""
    if not isinstance(doc, dict):
        return False
    cf = doc.get("custom_fields")
    return bool(
        doc.get("category")
        or str(doc.get("title") or "").strip()
        or str(doc.get("description") or "").strip()
        or doc.get("price")
        or doc.get("city") or doc.get("city_id")
        or doc.get("images") or doc.get("videos")
        or (isinstance(cf, dict) and any(
            v not in ("", None, False) for v in cf.values())))


async def sweep_expired_drafts(
        db, cleanup: Callable[[str, dict], Awaitable[Any]],
        now: Optional[datetime] = None, limit: int = 100) -> int:
    """Delete expired drafts (incl. published tombstones) and clean their
    unreferenced media. Returns how many drafts were swept.

    Publishing drafts are lease-guarded (D3): younger than the lease
    they are never touched; older than the lease with no published
    listing they are *recovered* to active (crashed publish, fresh
    expiry) rather than deleted; with a published listing they are
    tombstoned. Deletes are conditional on the observed
    status/expires_at/version (D4), and orphan media is rechecked
    after the delete lands (D5)."""
    now = now or _now()
    cursor = db.listing_drafts.find({"$or": [
        {"expires_at": {"$lte": now}},
        # Crashed publishes whose draft expiry is still far out.
        {"status": "publishing",
         "publishing_started_at": {"$lte": now - PUBLISH_LEASE}},
    ]}).limit(limit)
    swept = 0
    for doc in await cursor.to_list(length=limit):
        if doc.get("status") == "publishing":
            lease_end = _lease_end(doc)
            if lease_end is not None and now < lease_end:
                continue  # publish still legitimately running
            if doc.get("published_listing_id"):
                await db.listing_drafts.update_one(
                    {"id": doc["id"], "status": "publishing",
                     "expires_at": doc.get("expires_at")},
                    {"$set": {"status": "published",
                              "publishing_started_at": None,
                              "updated_at": now,
                              "expires_at": now + timedelta(
                                  days=TOMBSTONE_DAYS)}})
            else:
                await db.listing_drafts.update_one(
                    {"id": doc["id"], "status": "publishing",
                     "expires_at": doc.get("expires_at")},
                    {"$set": {"status": "active",
                              "publishing_started_at": None,
                              "last_publish_error":
                                  "استُعيدت المسودة بعد انقطاع النشر",
                              "updated_at": now,
                              "expires_at": now + timedelta(
                                  days=EXPIRY_DAYS)}})
            continue
        result = await db.listing_drafts.delete_one({
            "id": doc["id"], "status": doc.get("status"),
            "expires_at": doc.get("expires_at"),
            "version": doc.get("version")})
        deleted = getattr(result, "deleted_count", None)
        if deleted is None:
            deleted = getattr(result, "matched_count", 0)
        if not deleted:
            continue  # changed under us; next sweep re-evaluates
        orphan = await unreferenced_media(db, doc)
        if orphan["images"] or orphan["videos"] or orphan.get("models"):
            await cleanup(doc["id"], orphan)
        swept += 1
    return swept
