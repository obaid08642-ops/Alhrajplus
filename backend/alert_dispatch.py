"""Saved-search alerts + car-document expiry reminders (remaining-items A).

Two promised-but-never-sent notification flows, implemented as one
injected-dependency module (same pattern as car_files/job_applications:
``db`` and the ``notify`` callable are passed in, so fake-db tests need
no server import and no Mongo).

1. Saved-search alerts. ``saved_searches.alerts_enabled`` was stored and
   shown in the UI («تنبيهات مفعلة») but nothing ever dispatched. When a
   listing becomes public (status active + moderation approved/legacy),
   saved searches in the SAME country whose stored filters match
   (q / category / subcategory / location / price / custom_fields, the
   same semantics ``run_saved_search`` applies) notify their owner via
   the existing notification+push path (``_send_user_notification``).

   Wiring choice (documented): BOTH a publish hook and a sweep fallback.
   - Publish hook: create-listing (approved only, next to the existing
     category-watchers fan-out) and admin-approve dispatch immediately.
   - Sweep fallback: the smart-notifications worker periodically scans
     recently created public listings that carry no
     ``saved_search_alerts_dispatched_at`` stamp and dispatches+stamps
     them, so a missed/failed hook (process restart mid-fan-out, a
     transition path added later) still alerts, bounded to a recent
     window so first deploy never blasts alerts for old inventory.
   Idempotency is per (saved_search, listing): the notification
   ``dedupe_key`` ``saved_search:{saved_id}:{listing_id}`` rides the
   existing unique (user_id, dedupe_key) index, so hook+sweep+retry can
   never double-notify. The stamp is only a work-saver, never the
   correctness mechanism. Own listings never alert their owner,
   pending/rejected/demo/expired listings never alert anyone, and the
   fan-out is capped per listing.

2. Car-document expiry reminders. ``user_cars.documents`` holds
   استمارة/فحص/تأمين (registration/inspection/insurance) expiries and
   the car file rendered in-app reminders, but no scheduled sweep ever
   notified. The worker sweep notifies the owner at the 30-day and
   7-day thresholds and once shortly after expiry, once per
   (car, document, expiry date, threshold): dedupe_key plus a
   ``document_reminders_sent`` field on the car record. Renewing a
   document (new expiry date) naturally re-arms every threshold.
   Country isolation: a car file belongs to its creation country; the
   sweep only notifies while that is still the owner's account country
   (same rule as list/get car files), and banned owners are skipped.

Notification text lives in notification_i18n templates (6 languages);
this module passes template+params only, never raw strings.
"""
from __future__ import annotations

import logging
import math
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from search_engine import build_search_blob, normalize_arabic
from taxonomy_validation import (
    category_match_values,
    custom_field_match_values,
    equivalent_field_keys,
    subcategory_match_values,
)

logger = logging.getLogger(__name__)

# Fan-out bounds. Category watchers cap at 200/listing; saved-search
# alerts are explicit opt-ins, so the same cap is generous. The scan
# cap bounds one dispatch's candidate reads; candidates are narrowed in
# Mongo by country + category before the in-Python filter match.
MAX_ALERTS_PER_LISTING = 200
MAX_SAVED_SEARCH_SCAN = 5000
# Sweep fallback only looks at recently created listings: anything
# older was either dispatched by the hook or predates this feature and
# must not alert retroactively on first deploy.
SWEEP_WINDOW_HOURS = 48
SWEEP_LISTING_LIMIT = 200

STAMP_FIELD = "saved_search_alerts_dispatched_at"

DOCUMENT_KEYS = ("registration", "inspection", "insurance")
# (threshold label, max days_left) most-urgent last; a document first
# seen inside the 7-day window gets only the 7-day reminder (the
# 30-day one would be stale news), and an already-expired document
# gets one expired reminder if it expired recently enough to act on.
REMINDER_THRESHOLDS = (30, 7)
EXPIRED_REMINDER_GRACE_DAYS = 30
CAR_SWEEP_LIMIT = 1000


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _parse_dt(value) -> Optional[datetime]:
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if isinstance(value, str) and value.strip():
        try:
            parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    return None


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


# ----------------------------------------------------------------------
# Saved-search matching (mirrors run_saved_search semantics)
# ----------------------------------------------------------------------
def listing_is_public(listing: dict, now: Optional[datetime] = None) -> bool:
    """Same visibility policy as search_engine.public_listing_filter."""
    now = now or _now()
    if str(listing.get("status") or "").lower() != "active":
        return False
    if listing.get("moderation") not in (None, "approved"):
        return False  # pending/rejected never alert
    if listing.get("is_demo") is True:
        return False
    for field in ("expires_at", "auction_end_at"):
        when = _parse_dt(listing.get(field))
        if when is not None and when <= now:
            return False
    return True


def _location_matches(saved: dict, listing: dict) -> bool:
    listing_ids = {str(listing.get(k)) for k in
                   ("location_id", "district_id", "city_id", "region_id")
                   if listing.get(k)}
    listing_ids |= {str(v) for v in (listing.get("location_path_ids") or []) if v}
    # Most specific stored id wins; ancestors in the snapshot are
    # context, not extra constraints (the listing's path contains them).
    for key in ("location_id", "district_id", "city_id", "region_id"):
        if saved.get(key):
            return str(saved[key]) in listing_ids
    if saved.get("city"):
        return normalize_arabic(saved["city"]) == normalize_arabic(
            listing.get("city") or "")
    return True


def _custom_value_matches(field_key: str, wanted, listing_cf: dict) -> bool:
    """One saved custom-field filter vs the listing's stored values.

    Mirrors build_custom_field_filters shapes: {min,max} numeric range,
    list = any-of, scalar = exact across legacy keys/values
    (custom_field_match_values). Text substring semantics of the run
    path are deliberately NOT widened here: an alert must not fire for
    a listing the owner would not recognise as matching; exact/legacy
    equality is the safe side.
    """
    stored = [listing_cf[k] for k in equivalent_field_keys(field_key)
              if k in listing_cf and listing_cf[k] is not None]
    if not stored:
        return False
    if isinstance(wanted, dict):  # {min, max} range (numeric or date)
        lo, hi = wanted.get("min"), wanted.get("max")
        for value in stored:
            try:
                num = float(value)
                lo_num = float(lo) if lo is not None else None
                hi_num = float(hi) if hi is not None else None
            except (TypeError, ValueError):
                num = lo_num = hi_num = None
            if num is not None and not math.isnan(num) and not (
                    lo_num is not None and math.isnan(lo_num)) and not (
                    hi_num is not None and math.isnan(hi_num)):
                if lo_num is not None and num < lo_num:
                    continue
                if hi_num is not None and num > hi_num:
                    continue
                return True
            # Date fields (event_date, delivery_date, ...) save the
            # same {min, max} shape with ISO date bounds and the run
            # path matches them as date ranges (_date_range_clause);
            # mirror that here or such a saved search never alerts.
            # A malformed legacy bound simply does not match — it
            # must never crash the whole fan-out for every recipient.
            if isinstance(value, str) and _parse_date(value) is not None and (
                    lo is None or _parse_date(lo) is not None) and (
                    hi is None or _parse_date(hi) is not None):
                text = value.strip()
                if lo is not None and text < lo.strip():
                    continue
                if hi is not None:
                    hi_text = hi.strip()
                    if len(hi_text) == 10:  # inclusive end-of-day
                        hi_text += "T23:59:59"
                    if text > hi_text:
                        continue
                return True
        return False
    wanted_values = wanted if isinstance(wanted, (list, tuple)) else [wanted]
    for want in wanted_values:
        acceptable = custom_field_match_values(field_key, want)
        for value in stored:
            candidates = value if isinstance(value, (list, tuple)) else [value]
            for candidate in candidates:
                if candidate in acceptable:
                    return True
                # Normalized string equality covers Arabic spelling
                # variants the alias table does not enumerate.
                if normalize_arabic(str(candidate)) == normalize_arabic(str(want)):
                    return True
    return False


def saved_search_matches(saved: dict, listing: dict,
                         blob: Optional[str] = None) -> bool:
    """True when `listing` would appear in this saved search's results.

    Country and alerts_enabled are checked by the caller/query; this is
    the pure filter match so it can be unit-tested directly.
    """
    if saved.get("category"):
        if listing.get("category") not in category_match_values(saved["category"]):
            return False
    if saved.get("subcategory"):
        if listing.get("subcategory") not in subcategory_match_values(
                saved.get("category"), saved["subcategory"]):
            return False
    if not _location_matches(saved, listing):
        return False
    price = listing.get("price")
    if saved.get("min_price") is not None or saved.get("max_price") is not None:
        if price is None:
            return False
        try:
            price = float(price)
            min_price = (float(saved["min_price"])
                         if saved.get("min_price") is not None else None)
            max_price = (float(saved["max_price"])
                         if saved.get("max_price") is not None else None)
        except (TypeError, ValueError):
            # A malformed legacy bound must not crash the fan-out
            # for every other saved search; it just never matches.
            return False
        if math.isnan(price) or (
                min_price is not None and math.isnan(min_price)) or (
                max_price is not None and math.isnan(max_price)):
            return False
        if min_price is not None and price < min_price:
            return False
        if max_price is not None and price > max_price:
            return False
    custom = saved.get("custom_fields") or {}
    if isinstance(custom, dict) and custom:
        listing_cf = listing.get("custom_fields") or {}
        for key, wanted in custom.items():
            if wanted is None or wanted == "" or wanted == []:
                continue
            if not _custom_value_matches(key, wanted, listing_cf):
                return False
    q_norm = normalize_arabic(saved.get("q") or "")
    if q_norm:
        haystack = blob if blob is not None else (
            listing.get("search_blob") or build_search_blob(listing))
        if q_norm in haystack:
            return True
        # Dialect synonyms (competitor partial completion): a
        # saved «سياكل» alert must fire for a «دراجة» listing and
        # vice versa, token by token, like live search expansion.
        try:
            from search_engine import expand_query_token
            for token in q_norm.split():
                if not any(normalize_arabic(eq) in haystack
                           for eq in expand_query_token(token)):
                    return False
            return True
        except Exception:
            return False
    return True


async def _eligible_owners(db, user_ids: list, country: str) -> set:
    """Owners who may be notified for `country` right now.

    Total country isolation: the account's current country must equal
    the saved-search/car country (a user who switched country sees
    neither surface). Banned and missing accounts are skipped.
    """
    if not user_ids:
        return set()
    rows = await db.users.find(
        {"id": {"$in": user_ids}},
        {"_id": 0, "id": 1, "country_code": 1, "banned": 1},
    ).to_list(length=len(user_ids))
    return {r["id"] for r in rows
            if not r.get("banned")
            and str(r.get("country_code") or "").upper() == country}


async def dispatch_saved_search_alerts(db, listing: dict, notify, *,
                                       price_text: str = "",
                                       cap: int = MAX_ALERTS_PER_LISTING,
                                       now: Optional[datetime] = None) -> dict:
    """Notify owners of matching saved searches about one public listing.

    Returns counts {matched, sent, duplicates, skipped}. Never raises
    for a single recipient; a non-public listing is a no-op. Stamps the
    listing so the sweep fallback does not redo the fan-out (dedupe_key
    remains the correctness guarantee if the stamp write fails).
    """
    counts = {"matched": 0, "sent": 0, "duplicates": 0, "skipped": 0}
    if not listing or not listing.get("id"):
        return counts
    if not listing_is_public(listing, now):
        counts["skipped"] += 1
        return counts
    country = str(listing.get("country_code") or "").upper().strip()
    if not country:
        counts["skipped"] += 1
        return counts
    owner = listing.get("user_id")
    # Narrow in Mongo: same country, alerts on (legacy rows without the
    # field count as on — the save path has always written it, default
    # True), never the listing owner, category compatible or unset.
    category_values = category_match_values(listing.get("category")) \
        if listing.get("category") else []
    query = {
        "country_code": country,
        "alerts_enabled": {"$ne": False},
        "user_id": {"$ne": owner},
        "$or": [{"category": None}, {"category": {"$exists": False}}]
               + ([{"category": {"$in": category_values}}]
                  if category_values else []),
    }
    candidates = await db.saved_searches.find(query, {"_id": 0}) \
        .sort("created_at", 1).limit(MAX_SAVED_SEARCH_SCAN) \
        .to_list(length=MAX_SAVED_SEARCH_SCAN)
    blob = listing.get("search_blob") or build_search_blob(listing)
    matched = [s for s in candidates if saved_search_matches(s, listing, blob)]
    counts["matched"] = len(matched)
    matched = matched[:max(0, cap)]
    eligible = await _eligible_owners(
        db, sorted({s["user_id"] for s in matched if s.get("user_id")}), country)
    for saved in matched:
        uid = saved.get("user_id")
        if not uid or uid == owner or uid not in eligible:
            counts["skipped"] += 1
            continue
        try:
            result = await notify(
                uid, ntype="saved_search_match",
                url=f"/listing/{listing['id']}",
                extra_data={
                    "entity": "listing", "entity_id": listing["id"],
                    "listing_id": listing["id"],
                    "saved_search_id": saved.get("id"),
                    "country_code": country,
                    "dedupe_key": f"saved_search:{saved.get('id')}:{listing['id']}",
                },
                pref_key="watchlist", template="saved_search_match",
                params={"query": (saved.get("q") or "")[:80],
                        "title": (listing.get("title") or "")[:80],
                        "price": price_text})
        except Exception as exc:  # one bad recipient never blocks the rest
            logger.warning("[saved-search-alert] notify %s failed: %s", uid, exc)
            counts["skipped"] += 1
            continue
        # _send_user_notification returns False on dedupe-key
        # collision and "muted" when the owner muted this
        # listing/seller/saved search (Slice A).
        if result == "muted":
            counts["skipped"] += 1
        elif result is False:
            counts["duplicates"] += 1
        else:
            counts["sent"] += 1
    try:
        await db.listings.update_one(
            {"id": listing["id"]},
            {"$set": {STAMP_FIELD: (now or _now()).isoformat()}})
    except Exception as exc:
        logger.warning("[saved-search-alert] stamp failed: %s", exc)
    return counts


async def sweep_saved_search_alerts(db, notify, *,
                                    price_text_for=None,
                                    now: Optional[datetime] = None) -> dict:
    """Fallback: dispatch for recent public listings the hook missed.

    Bounded to SWEEP_WINDOW_HOURS by created_at so enabling this never
    alerts retroactively for old inventory. Already-stamped listings
    are excluded in the query; dedupe_key covers any race with the
    publish hook.
    """
    now = now or _now()
    cutoff = (now - timedelta(hours=SWEEP_WINDOW_HOURS)).isoformat()
    rows = await db.listings.find(
        {"status": "active",
         "$or": [{"moderation": "approved"},
                 {"moderation": {"$exists": False}},
                 {"moderation": None}],
         "created_at": {"$gte": cutoff},
         STAMP_FIELD: {"$exists": False}},
        {"_id": 0}).sort("created_at", 1).limit(SWEEP_LISTING_LIMIT) \
        .to_list(length=SWEEP_LISTING_LIMIT)
    totals = {"listings": 0, "matched": 0, "sent": 0,
              "duplicates": 0, "skipped": 0}
    for listing in rows:
        totals["listings"] += 1
        price_text = ""
        if price_text_for is not None:
            try:
                price_text = price_text_for(listing) or ""
            except Exception:
                price_text = ""
        counts = await dispatch_saved_search_alerts(
            db, listing, notify, price_text=price_text, now=now)
        for key in ("matched", "sent", "duplicates", "skipped"):
            totals[key] += counts[key]
    return totals


# ----------------------------------------------------------------------
# Car-document expiry reminders
# ----------------------------------------------------------------------
def due_document_reminders(car: dict, today: date) -> list:
    """[(document_key, expiry_iso, threshold_label, days_left), ...]

    Thresholds: "30" when 8..30 days remain, "7" when 0..7 remain,
    "expired" when the document expired within the grace window.
    Already-sent (document, expiry, threshold) triples recorded in
    ``document_reminders_sent`` are excluded; a renewed expiry date is
    a new triple set and re-arms.
    """
    sent = car.get("document_reminders_sent") or {}
    out = []
    documents = car.get("documents") or {}
    for key in DOCUMENT_KEYS:
        entry = documents.get(key)
        expiry = _parse_date(entry.get("expiry")) if isinstance(entry, dict) \
            else _parse_date(entry)
        if expiry is None:
            continue
        days_left = (expiry - today).days
        if days_left < 0:
            threshold = "expired" if days_left >= -EXPIRED_REMINDER_GRACE_DAYS \
                else None
        elif days_left <= REMINDER_THRESHOLDS[1]:
            threshold = str(REMINDER_THRESHOLDS[1])
        elif days_left <= REMINDER_THRESHOLDS[0]:
            threshold = str(REMINDER_THRESHOLDS[0])
        else:
            threshold = None
        if threshold is None:
            continue
        record = sent.get(key) or {}
        if record.get("expiry") == expiry.isoformat() and \
                threshold in (record.get("thresholds") or []):
            continue
        out.append((key, expiry.isoformat(), threshold, days_left))
    return out


async def sweep_car_document_reminders(db, notify, *,
                                       today: Optional[date] = None,
                                       limit: int = CAR_SWEEP_LIMIT) -> dict:
    """Notify owners about استمارة/فحص/تأمين expiries entering a window.

    Candidate cars are narrowed in Mongo by any document expiry inside
    [today-grace, today+30]; the per-document decision is pure Python
    (due_document_reminders). Each reminder is sent once per expiry
    date+threshold: notification dedupe_key
    ``car_doc:{car_id}:{document}:{expiry}:{threshold}`` plus the
    ``document_reminders_sent`` field stamped on the car. Country
    isolation via _eligible_owners against the car's country.
    """
    today = today or _now().date()
    lo = (today - timedelta(days=EXPIRED_REMINDER_GRACE_DAYS)).isoformat()
    hi = (today + timedelta(days=REMINDER_THRESHOLDS[0])).isoformat()
    query = {"$or": [{f"documents.{key}.expiry": {"$gte": lo, "$lte": hi}}
                     for key in DOCUMENT_KEYS]}
    cars = await db.user_cars.find(query, {"_id": 0}) \
        .limit(limit).to_list(length=limit)
    counts = {"cars": len(cars), "sent": 0, "duplicates": 0, "skipped": 0}
    # Eligibility is per (owner, car country); cache per country.
    eligible_cache: dict = {}
    for car in cars:
        due = due_document_reminders(car, today)
        if not due:
            continue
        uid = car.get("user_id")
        country = str(car.get("country_code") or "").upper().strip()
        if not uid or not country:
            counts["skipped"] += len(due)
            continue
        if country not in eligible_cache:
            owners = sorted({c.get("user_id") for c in cars
                             if str(c.get("country_code") or "").upper() == country
                             and c.get("user_id")})
            eligible_cache[country] = await _eligible_owners(db, owners, country)
        if uid not in eligible_cache[country]:
            counts["skipped"] += len(due)
            continue
        car_name = " ".join(str(car.get(k) or "") for k in
                            ("brand", "model", "year")).strip() or "سيارتك"
        sent_record = dict(car.get("document_reminders_sent") or {})
        changed = False
        for key, expiry_iso, threshold, days_left in due:
            template = "car_document_expired" if threshold == "expired" \
                else "car_document_expiring"
            try:
                result = await notify(
                    uid, ntype="car_document_expiry",
                    url="/my-cars",
                    extra_data={
                        "entity": "user_car", "entity_id": car.get("id"),
                        "car_id": car.get("id"), "document": key,
                        "expiry": expiry_iso, "threshold": threshold,
                        "country_code": country,
                        "dedupe_key": f"car_doc:{car.get('id')}:{key}:"
                                      f"{expiry_iso}:{threshold}",
                    },
                    # No pref_key: entering the expiry in your own car
                    # file is the opt-in; the in-app notification is
                    # always persisted by the notify path regardless.
                    pref_key=None, template=template,
                    params={"car": car_name[:80], "document": key,
                            "days": max(days_left, 0), "expiry": expiry_iso})
            except Exception as exc:
                logger.warning("[car-doc-reminder] notify %s failed: %s",
                               uid, exc)
                counts["skipped"] += 1
                continue
            if result is False:
                counts["duplicates"] += 1
            else:
                counts["sent"] += 1
            # Stamp even on duplicate: the notification exists, so this
            # threshold is done for this expiry date either way.
            record = dict(sent_record.get(key) or {})
            thresholds = list(record.get("thresholds") or []) \
                if record.get("expiry") == expiry_iso else []
            if threshold not in thresholds:
                thresholds.append(threshold)
            sent_record[key] = {"expiry": expiry_iso, "thresholds": thresholds}
            changed = True
        if changed:
            try:
                await db.user_cars.update_one(
                    {"id": car.get("id")},
                    {"$set": {"document_reminders_sent": sent_record}})
            except Exception as exc:
                # dedupe_key still prevents a re-send next sweep.
                logger.warning("[car-doc-reminder] stamp failed: %s", exc)
    return counts
