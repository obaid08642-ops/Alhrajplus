"""Phase 5 slice 5A: «ملف سيارتي» (my car file) — differentiator.

Hatla2ee's beloved «صيانتي» pattern, rebuilt for our marketplace: the
owner keeps a living file per car (mileage log, service/repair records
with receipts, document expiries استمارة/فحص/تأمين with reminders,
honest accident history) and can sell from the file in one tap — the
listing draft arrives prefilled and carries an owner-reported service
summary as a trust block.

Honesty rules (binding):
- Everything here is OWNER-REPORTED. The platform never labels it
  verified/inspected; public surfaces carry that label explicitly.
- Plate and VIN are private: stored owner-only, stripped from every
  public/share payload, never copied into a listing.
- Receipt photos and record costs stay private too (public report
  shows kind/date/title/notes/mileage only).
- Share link is opt-in per car, token-gated, revocable; disabling
  sharing kills the link immediately.
- Country isolation: a car file belongs to the account country at
  creation; list/get only ever return the account's current country.
"""
from __future__ import annotations

import secrets
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Optional
from urllib.parse import urlparse

MAX_CARS_PER_USER_COUNTRY = 10
MAX_RECORDS_PER_CAR = 500
REMINDER_WINDOW_DAYS = 30
RECORD_KINDS = ("service", "repair", "accident", "mileage", "document", "other")
DOCUMENT_KEYS = ("registration", "inspection", "insurance")
TRANSMISSIONS = ("automatic", "manual")
FUEL_TYPES = ("petrol", "diesel", "hybrid", "electric", "phev")
ACCIDENT_SEVERITIES = ("minor", "major")

# Fields a client may write on the car itself. Anything else is dropped
# so a car file can never smuggle server-owned state.
CAR_FIELDS = (
    "brand", "model", "trim", "year", "color", "nickname", "photo_url",
    "plate", "vin", "mileage_km", "transmission", "fuel_type",
    "documents", "next_service_date", "next_service_mileage_km",
)
_STR_CAPS = {
    "brand": 80, "model": 80, "trim": 80, "color": 40, "nickname": 80,
    "photo_url": 2048, "plate": 32, "vin": 32,
    "transmission": 16, "fuel_type": 16,
}


class CarFileError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _today() -> date:
    return _now().date()


def _parse_date(value) -> Optional[date]:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str) and value.strip():
        try:
            return date.fromisoformat(value.strip()[:10])
        except ValueError:
            return None
    return None


def _clean_number(value, *, lo, hi, integer=False):
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        raise CarFileError(422, "قيمة رقمية غير صالحة")
    try:
        num = float(value)
    except (TypeError, ValueError):
        raise CarFileError(422, "قيمة رقمية غير صالحة")
    if num != num or num in (float("inf"), float("-inf")) or not (lo <= num <= hi):
        raise CarFileError(422, "قيمة رقمية خارج النطاق")
    return int(num) if integer else num


def _clean_url(value, *, cap: int = 2048):
    """Smoke15-B: photo/receipt URLs are rendered as <img>/links —
    only absolute http(s) without userinfo, or a same-origin path.
    javascript:/data:/blob: and whitespace smuggling are 422, and
    overlong URLs reject instead of silently truncating."""
    if value is None or value == "":
        return None
    text = str(value).strip()
    if len(text) > cap or "\\" in text or any(
            ord(c) <= 32 or ord(c) == 127 for c in text):
        raise CarFileError(422, "رابط غير صالح")
    if text.startswith("/") and not text.startswith("//"):
        return text
    try:
        parsed = urlparse(text)
        # .port/.hostname validate lazily: malformed bracketed hosts
        # raise in urlparse itself, bad ports only on .port access.
        # Unguarded, both escaped as ValueError — a 500 on write and,
        # via _url_ok catching only CarFileError, on every read of a
        # legacy row (public report / sell draft) instead of scrubbing.
        port = parsed.port
        hostname = parsed.hostname
        username, password = parsed.username, parsed.password
    except ValueError:
        raise CarFileError(422, "رابط غير صالح")
    if parsed.scheme not in ("https", "http") or not hostname \
            or username or password or port == 0:
        raise CarFileError(422, "رابط غير صالح")
    return text


def _url_ok(value) -> bool:
    try:
        return _clean_url(value) is not None
    except CarFileError:
        return False


def sanitize_car(payload: dict, *, partial: bool = False) -> dict:
    """Whitelist + validate client car fields. Raises CarFileError."""
    if not isinstance(payload, dict):
        raise CarFileError(422, "بيانات السيارة غير صالحة")
    out: dict = {}
    for key in CAR_FIELDS:
        if key not in payload:
            continue
        value = payload[key]
        if key == "photo_url":
            out[key] = _clean_url(value, cap=_STR_CAPS[key])
        elif key in _STR_CAPS:
            if value is None:
                out[key] = None
                continue
            text = str(value).strip()
            if len(text) > _STR_CAPS[key]:
                raise CarFileError(422, f"الحقل {key} طويل جدًا")
            out[key] = text or None
        elif key == "year":
            out[key] = _clean_number(value, lo=1920, hi=2027, integer=True)
        elif key == "mileage_km":
            out[key] = _clean_number(value, lo=0, hi=5_000_000, integer=True)
        elif key == "next_service_mileage_km":
            out[key] = _clean_number(value, lo=0, hi=5_000_000, integer=True)
        elif key == "next_service_date":
            parsed = _parse_date(value)
            if value and parsed is None:
                raise CarFileError(422, "تاريخ الصيانة القادمة غير صالح")
            out[key] = parsed.isoformat() if parsed else None
        elif key == "documents":
            out[key] = _sanitize_documents(value)
    if out.get("transmission") and out["transmission"] not in TRANSMISSIONS:
        raise CarFileError(422, "نوع القير غير صالح")
    if out.get("fuel_type") and out["fuel_type"] not in FUEL_TYPES:
        raise CarFileError(422, "نوع الوقود غير صالح")
    if not partial:
        for required in ("brand", "model", "year"):
            if not out.get(required):
                raise CarFileError(422, "الماركة والموديل وسنة الصنع مطلوبة")
    else:
        # Smoke16-C: a partial update may omit a required field but
        # never null/blank it — brand=null used to erase the identity
        # the sell-draft/title/summary are built from.
        for required in ("brand", "model", "year"):
            if required in payload and not out.get(required):
                raise CarFileError(422, "الماركة والموديل وسنة الصنع مطلوبة")
    return out


def _sanitize_documents(value) -> dict:
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise CarFileError(422, "بيانات المستندات غير صالحة")
    out = {}
    for key in DOCUMENT_KEYS:
        if key not in value:
            continue
        entry = value.get(key)
        if entry is None:
            # Explicit null clears this document only (merge keeps
            # the others) — previously it was silently skipped.
            out[key] = {"expiry": None}
            continue
        if isinstance(entry, str):
            entry = {"expiry": entry}
        if not isinstance(entry, dict):
            raise CarFileError(422, "بيانات المستندات غير صالحة")
        expiry = _parse_date(entry.get("expiry"))
        if entry.get("expiry") and expiry is None:
            raise CarFileError(422, "تاريخ انتهاء مستند غير صالح")
        out[key] = {"expiry": expiry.isoformat() if expiry else None}
    return out


def sanitize_record(payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise CarFileError(422, "بيانات السجل غير صالحة")
    kind = str(payload.get("kind") or "service").strip()
    if kind not in RECORD_KINDS:
        raise CarFileError(422, "نوع السجل غير صالح")
    when = _parse_date(payload.get("date")) or _today()
    if when > _today() + timedelta(days=1):
        raise CarFileError(422, "تاريخ السجل في المستقبل")
    title = str(payload.get("title") or "").strip()[:160]
    if kind != "mileage" and not title:
        raise CarFileError(422, "عنوان السجل مطلوب")
    severity = payload.get("severity")
    if kind == "accident" and severity not in ACCIDENT_SEVERITIES:
        severity = "minor"
    receipt = _clean_url(payload.get("receipt_url"))
    return {
        "id": uuid.uuid4().hex,
        "kind": kind,
        "date": when.isoformat(),
        "title": title,
        "notes": str(payload.get("notes") or "").strip()[:2000] or None,
        "mileage_km": _clean_number(payload.get("mileage_km"), lo=0,
                                     hi=5_000_000, integer=True),
        "cost": _clean_number(payload.get("cost"), lo=0, hi=100_000_000),
        "currency": (str(payload.get("currency") or "").strip()[:8] or None),
        "receipt_url": receipt,
        "severity": severity if kind == "accident" else None,
        "created_at": _now(),
    }


# ----------------------------------------------------------------------
# Derived views
# ----------------------------------------------------------------------
def document_status(car: dict, today: Optional[date] = None) -> dict:
    today = today or _today()
    out = {}
    docs = car.get("documents") if isinstance(car.get("documents"), dict) else {}
    for key in DOCUMENT_KEYS:
        entry = docs.get(key)
        expiry = _parse_date(entry.get("expiry")
                             if isinstance(entry, dict) else entry)
        if expiry is None:
            out[key] = {"expiry": None, "status": "unknown", "days_left": None}
        else:
            days = (expiry - today).days
            status = "expired" if days < 0 else (
                "expiring" if days <= REMINDER_WINDOW_DAYS else "valid")
            out[key] = {"expiry": expiry.isoformat(), "status": status,
                        "days_left": days}
    return out


def reminders(car: dict, today: Optional[date] = None) -> list:
    """Owner-facing reminders: documents expiring/expired + next service."""
    today = today or _today()
    out = []
    for key, meta in document_status(car, today).items():
        if meta["status"] in ("expired", "expiring"):
            out.append({"type": "document", "document": key,
                        "status": meta["status"], "expiry": meta["expiry"],
                        "days_left": meta["days_left"]})
    nxt = _parse_date(car.get("next_service_date"))
    if nxt and (nxt - today).days <= REMINDER_WINDOW_DAYS:
        out.append({"type": "service", "status": "expired" if nxt < today else "expiring",
                    "expiry": nxt.isoformat(), "days_left": (nxt - today).days})
    target_km = car.get("next_service_mileage_km")
    current_km = car.get("mileage_km")
    if target_km and current_km is not None and current_km >= target_km - 1000:
        out.append({"type": "service_mileage",
                    "status": "expired" if current_km >= target_km else "expiring",
                    "target_km": target_km, "mileage_km": current_km})
    return out


def _records(car: dict) -> list:
    rows = car.get("records") if isinstance(car, dict) else None
    return [r for r in rows if isinstance(r, dict)] \
        if isinstance(rows, list) else []


def summary(car: dict) -> dict:
    """Trust-block summary. Owner-reported, never 'verified'."""
    records = _records(car)
    services = [r for r in records if r.get("kind") in ("service", "repair")]
    accidents = [r for r in records if r.get("kind") == "accident"]
    last_service = max((r.get("date") for r in services if r.get("date")),
                       default=None)
    docs = document_status(car)
    return {
        "owner_reported": True,
        "records_count": len(records),
        "service_records_count": len(services),
        "accidents_count": len(accidents),
        "accident_history": ("major" if any(r.get("severity") == "major"
                                            for r in accidents)
                             else "minor" if accidents else "none"),
        "last_service_date": last_service,
        "documents": {k: {"status": v["status"], "expiry": v["expiry"]}
                      for k, v in docs.items()},
        "mileage_km": car.get("mileage_km"),
    }


def public_view(car: dict) -> dict:
    """Shareable history report. Plate/VIN/costs/receipts NEVER included."""
    records = sorted(_records(car),
                     key=lambda r: str(r.get("date") or ""), reverse=True)
    return {
        "brand": car.get("brand"), "model": car.get("model"),
        "trim": car.get("trim"), "year": car.get("year"),
        "color": car.get("color"), "mileage_km": car.get("mileage_km"),
        "transmission": car.get("transmission"),
        "fuel_type": car.get("fuel_type"),
        "country_code": car.get("country_code"),
        "summary": summary(car),
        "records": [{
            "kind": r.get("kind"), "date": r.get("date"),
            "title": r.get("title"), "notes": r.get("notes"),
            "mileage_km": r.get("mileage_km"),
            "severity": r.get("severity"),
        } for r in records],
        "owner_reported": True,
    }


def owner_view(car: dict) -> dict:
    out = {k: v for k, v in car.items() if k != "_id"}
    if not _url_ok(out.get("photo_url")):
        out["photo_url"] = None
    if not isinstance(out.get("documents"), dict):
        out["documents"] = {}
    out["documents_status"] = document_status(car)
    out["reminders"] = reminders(car)
    out["summary"] = summary(car)
    share = car.get("share") if isinstance(car.get("share"), dict) else {}
    out["share"] = {"enabled": bool(share.get("enabled")),
                    "token": share.get("token") if share.get("enabled") else None}
    out["records"] = sorted(
        [{**r, "receipt_url": r.get("receipt_url")
          if _url_ok(r.get("receipt_url")) else None}
         for r in _records(car)],
        key=lambda r: str(r.get("date") or ""), reverse=True)
    return out


def summary_view(car: dict) -> dict:
    """Smoke16-C list view: no records, plate, VIN or share token —
    the list endpoint used to ship every car's full private file
    (500 records + receipts + token) in one payload."""
    out = owner_view(car)
    for key in ("records", "plate", "vin"):
        out.pop(key, None)
    out["share"] = {"enabled": bool(out["share"].get("enabled"))}
    out["records_count"] = out["summary"]["records_count"]
    return out


def car_media(car: dict) -> dict:
    """Media URLs owned by the file (photo + record receipts)."""
    urls = []
    if _url_ok(car.get("photo_url")):
        urls.append(car["photo_url"])
    for r in _records(car):
        if _url_ok(r.get("receipt_url")):
            urls.append(r["receipt_url"])
    return {"images": list(dict.fromkeys(urls)), "videos": [],
            "models": []}


def sell_draft_payload(car: dict) -> dict:
    """One-tap sell: listing-draft payload prefilled from the car file.

    Plate/VIN are deliberately absent. The car_file_id link lets the
    listing detail render the owner-reported trust block.
    """
    s = summary(car)
    title_bits = [car.get("brand"), car.get("model"), car.get("trim"),
                  str(car.get("year") or "")]
    title = " ".join(b for b in title_bits if b).strip()[:120]
    lines = []
    if s["service_records_count"]:
        lines.append(f"سجل صيانة موثق من المالك: {s['service_records_count']} سجل"
                     + (f"، آخر صيانة {s['last_service_date']}"
                        if s["last_service_date"] else ""))
    lines.append("حوادث مسجلة من المالك: "
                 + ("لا يوجد" if s["accidents_count"] == 0
                    else str(s["accidents_count"])))
    custom = {
        "brand": car.get("brand"), "model": car.get("model"),
        "trim": car.get("trim"), "year": car.get("year"),
        "kilometers": car.get("mileage_km"),
        "transmission": car.get("transmission"),
        "fuel_type": car.get("fuel_type"),
        "color": car.get("color"),
        "service_history": "documented" if s["service_records_count"] >= 3
                           else "partial" if s["service_records_count"] else "none",
        "accident_history": s["accident_history"],
        "inspection_status": (
            "recent" if s["documents"]["inspection"]["status"] == "valid"
            else "expired" if s["documents"]["inspection"]["status"] == "expired"
            else None),
        "car_file_id": car.get("id"),
    }
    custom = {k: v for k, v in custom.items() if v is not None}
    return {
        "title": title,
        "description": "\n".join(lines),
        "category": "cars", "subcategory": "cars_used",
        "custom_fields": custom,
        "images": [car["photo_url"]] if _url_ok(car.get("photo_url")) else [],
        "post_type": "offer",
    }


# ----------------------------------------------------------------------
# Storage service (collection injected; fake-db friendly)
# ----------------------------------------------------------------------
async def _get_owned(coll, user_id: str, car_id: str, country: str) -> dict:
    car = await coll.find_one({"id": car_id, "user_id": user_id,
                               "country_code": country})
    if not car:
        raise CarFileError(404, "ملف السيارة غير موجود")
    return car


async def create_car(coll, user_id: str, country: str, payload: dict) -> dict:
    existing = await coll.find(
        {"user_id": user_id, "country_code": country}).to_list(50)
    if len(existing) >= MAX_CARS_PER_USER_COUNTRY:
        raise CarFileError(422, "وصلت للحد الأقصى لملفات السيارات")
    now = _now()
    car = {
        "id": uuid.uuid4().hex, "user_id": user_id, "country_code": country,
        **sanitize_car(payload),
        "records": [], "share": {"enabled": False, "token": None},
        "listing_id": None, "created_at": now, "updated_at": now,
    }
    await coll.insert_one(dict(car))
    return owner_view(car)


async def list_cars(coll, user_id: str, country: str) -> list:
    rows = await coll.find(
        {"user_id": user_id, "country_code": country}).to_list(50)
    def _sort_key(r):
        # Motor returns naive UTC; _now() is aware — normalize so a
        # missing updated_at never mixes naive/aware in the sort.
        ts = r.get("updated_at") or _now()
        return ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)
    rows.sort(key=_sort_key, reverse=True)
    return [summary_view(r) for r in rows]


async def get_car(coll, user_id: str, car_id: str, country: str) -> dict:
    return owner_view(await _get_owned(coll, user_id, car_id, country))


async def update_car(coll, user_id: str, car_id: str, country: str,
                     payload: dict) -> dict:
    car = await _get_owned(coll, user_id, car_id, country)
    changes = sanitize_car(payload, partial=True)
    # documents merge per-key so updating insurance keeps registration
    if "documents" in changes:
        existing_docs = car.get("documents")
        merged = dict(existing_docs) if isinstance(existing_docs, dict) else {}
        merged.update(changes["documents"])
        changes["documents"] = merged
    changes["updated_at"] = _now()
    claimed = await coll.update_one(
        {"id": car_id, "user_id": user_id, "country_code": country},
        {"$set": changes})
    if not getattr(claimed, "matched_count", 0):
        raise CarFileError(404, "ملف السيارة غير موجود")
    car.update(changes)
    return owner_view(car)


async def delete_car(coll, user_id: str, car_id: str, country: str) -> dict:
    car = await _get_owned(coll, user_id, car_id, country)
    deleted = await coll.delete_one(
        {"id": car_id, "user_id": user_id, "country_code": country})
    if not getattr(deleted, "deleted_count", 0):
        raise CarFileError(404, "ملف السيارة غير موجود")
    # Smoke16-C: hand the caller the media to clean up — photo and
    # receipt uploads used to orphan in storage on every delete.
    return {"ok": True, "media": car_media(car)}


async def add_record(coll, user_id: str, car_id: str, country: str,
                     payload: dict) -> dict:
    car = await _get_owned(coll, user_id, car_id, country)
    if len(_records(car)) >= MAX_RECORDS_PER_CAR:
        raise CarFileError(422, "وصلت للحد الأقصى لسجلات هذه السيارة")
    record = sanitize_record(payload)
    # Smoke15-B atomic $push with the cap inside the filter
    # (records[MAX-1] must not exist): concurrent adds cannot lose
    # each other's records (read-modify-write $set did) or race
    # past the cap.
    claimed = await coll.update_one(
        {"id": car_id, "user_id": user_id, "country_code": country,
         f"records.{MAX_RECORDS_PER_CAR - 1}": {"$exists": False}},
        {"$push": {"records": record},
         "$set": {"updated_at": _now()}})
    if not getattr(claimed, "matched_count", 0):
        raise CarFileError(422, "وصلت للحد الأقصى لسجلات هذه السيارة")
    # A mileage-bearing record advances the car's odometer (never
    # back) — conditional max, not a stale-read overwrite.
    if record.get("mileage_km") is not None:
        await coll.update_one(
            {"id": car_id, "user_id": user_id, "country_code": country,
             "$or": [{"mileage_km": None},
                     {"mileage_km": {"$exists": False}},
                     {"mileage_km": {"$lt": record["mileage_km"]}}]},
            {"$set": {"mileage_km": record["mileage_km"]}})
    return owner_view(await _get_owned(coll, user_id, car_id, country))


async def delete_record(coll, user_id: str, car_id: str, country: str,
                        record_id: str) -> dict:
    car = await _get_owned(coll, user_id, car_id, country)
    if not any(r.get("id") == record_id for r in _records(car)):
        raise CarFileError(404, "السجل غير موجود")
    # Smoke15-B atomic $pull: concurrent add/delete cannot
    # resurrect the deleted record via a stale records rewrite.
    claimed = await coll.update_one(
        {"id": car_id, "user_id": user_id, "country_code": country,
         "records.id": record_id},
        {"$pull": {"records": {"id": record_id}},
         "$set": {"updated_at": _now()}})
    if not getattr(claimed, "matched_count", 0):
        raise CarFileError(404, "السجل غير موجود")
    return owner_view(await _get_owned(coll, user_id, car_id, country))


async def set_share(coll, user_id: str, car_id: str, country: str,
                    enabled: bool) -> dict:
    car = await _get_owned(coll, user_id, car_id, country)
    share = dict(car.get("share") or {})
    if enabled:
        share = {"enabled": True,
                 "token": share.get("token") or secrets.token_urlsafe(24)}
    else:
        share = {"enabled": False, "token": None}
    claimed = await coll.update_one(
        {"id": car_id, "user_id": user_id, "country_code": country},
        {"$set": {"share": share, "updated_at": _now()}})
    if not getattr(claimed, "matched_count", 0):
        raise CarFileError(404, "ملف السيارة غير موجود")
    car["share"] = share
    return owner_view(car)


async def public_report(coll, car_id: str, token: str) -> dict:
    car = await coll.find_one({"id": car_id})
    share = (car or {}).get("share") or {}
    if not car or not share.get("enabled") or not token or \
            not secrets.compare_digest(str(share.get("token") or ""), str(token)):
        raise CarFileError(404, "تقرير السيارة غير متاح")
    return public_view(car)


async def trust_summary_for_listing(coll, listing: dict) -> Optional[dict]:
    """Trust block for a listing linked to a car file.

    Only when the listing owner owns the car file and the file is in
    the listing's country — a borrowed car_file_id shows nothing.
    """
    car_file_id = (listing.get("custom_fields") or {}).get("car_file_id")
    if not car_file_id:
        return None
    car = await coll.find_one({
        "id": car_file_id, "user_id": listing.get("user_id"),
        "country_code": listing.get("country_code")})
    if not car:
        return None
    out = summary(car)
    out["car"] = {"brand": car.get("brand"), "model": car.get("model"),
                  "trim": car.get("trim"), "year": car.get("year")}
    share = car.get("share") or {}
    out["share"] = ({"car_id": car["id"], "token": share.get("token")}
                    if share.get("enabled") else None)
    return out
