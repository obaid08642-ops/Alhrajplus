"""Seller operations (competitor-gap batch 3, slice A): pure logic.

Four surfaces share this module so the endpoints, the lifecycle sweep
and the dashboard can never disagree:

- Pre-publish quality score: computed ONLY from what the seller has
  actually filled in (photos, title, description, a real price,
  category-field completeness, location, declared condition). It is
  coaching, not a ranking input and not a verification claim; every
  component returns points/max + a stable tip key so clients localize.
- Rejection reason codes: the closed enum an admin must pick from;
  the seller sees code + note and may appeal once per rejection.
- Closed report loop: public status timeline + SLA target by
  severity. Severity comes from the reporter's category when given,
  else a documented keyword scan of the free-text reason (legacy
  rows); the reporter never sees who was actioned or how.
- Still-available reconfirmation: a listing whose seller last
  confirmed availability >= RECONFIRM_AFTER_DAYS ago (or that expires
  within EXPIRING_SOON_DAYS) is due a prompt. Reconfirming stamps
  freshness only — it never touches created_at, so it cannot buy
  search rank. No response within the grace window after an actual
  prompt auto-expires the listing (ghost-listing policy), handled by
  the lifecycle sweep in server.py.

Country isolation, auth, blocks/bans and rate limits live in the
endpoint layer; nothing here reads the DB.
"""
from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone

# ------------------------------------------------------------ quality score

QUALITY_GRADES = (  # (min score, grade key), best first
    (85, "excellent"),
    (70, "good"),
    (50, "fair"),
    (0, "weak"),
)

# Component weights. A component that cannot apply to the category
# (e.g. no condition field in jobs) is excluded from the denominator
# instead of awarding free points, so scores stay comparable.
_W_PHOTOS = 20
_W_TITLE = 10
_W_DESCRIPTION = 15
_W_PRICE = 15
_W_FIELDS = 20
_W_LOCATION = 10
_W_CONDITION = 10

# Fields scored by their own component (or system/derived keys) are
# not double-counted in category-field completeness.
_FIELDS_EXCLUDE = {
    "condition", "price_mode", "negotiable", "post_type",
    "is_auction", "current_bid", "is_story",
}
# Declared-condition signals: any of these filled counts as declared.
_CONDITION_KEYS = ("condition", "health_status", "seal_status")
_SALARY_KEYS = ("salary_min", "expected_salary_min", "expected_salary",
                "salary_max", "expected_salary_max")


def _amount(value):
    """Finite number or None; booleans are never amounts."""
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        # Huge stored JSON int (legacy/imported rows): float() raises
        # OverflowError, not ValueError — no usable amount, not a crash.
        return None
    return number if math.isfinite(number) else None


def _filled(value) -> bool:
    if value is None or value is False:
        return False
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, (list, tuple, dict)):
        return len(value) > 0
    return True


def _stuffed(text: str) -> bool:
    """Keyword/character stuffing ("aaaa…", "بيع بيع بيع…") is not a
    title or description however long it is."""
    compact = [c for c in text if not c.isspace()]
    if len(compact) >= 10 and len(set(compact)) < 5:
        return True
    words = text.split()
    return len(words) >= 8 and len(set(words)) / len(words) < 0.2


def _option_values(field: dict) -> set:
    """Accepted values for a select/multi field: option keys plus
    every localized label (legacy rows store Arabic labels)."""
    values = set()
    for opt in field.get("options") or []:
        if not isinstance(opt, dict):
            continue
        if opt.get("key") is not None:
            values.add(str(opt["key"]).strip().lower())
        labels = opt.get("labels") or {}
        if isinstance(labels, dict):
            values.update(str(v).strip().lower()
                          for v in labels.values() if v)
        by_country = opt.get("label_ar_by_country") or {}
        if isinstance(by_country, dict):
            values.update(str(v).strip().lower()
                          for v in by_country.values() if v)
        for syn in opt.get("search_synonyms_ar") or []:
            values.add(str(syn).strip().lower())
    return values


def _field_filled(field: dict, value) -> bool:
    """A category field counts only with a value of its own type:
    junk ("x" in every field) must not score as completeness.
    A declared boolean False is information and counts."""
    ftype = str(field.get("type") or "").strip().lower()
    if ftype == "boolean":
        return isinstance(value, bool) or str(value).strip().lower() \
            in ("true", "false", "1", "0", "yes", "no")
    if not _filled(value):
        return False
    if ftype == "number":
        return _amount(value) is not None
    if ftype in ("select", "multi"):
        accepted = _option_values(field)
        if not accepted:
            return True  # options live elsewhere (catalog-driven)
        values = value if isinstance(value, (list, tuple)) else [value]
        return any(str(v).strip().lower() in accepted for v in values)
    if ftype == "date":
        return parse_dt(value) is not None
    if ftype == "url":
        return str(value).strip().lower().startswith(("http://", "https://"))
    if isinstance(value, str):
        return len(value.strip()) >= 2
    return True


def _component(key, points, max_points, tip=None, **extra):
    row = {"key": key, "points": points, "max_points": max_points,
           "status": ("not_applicable" if max_points == 0 else
                      "good" if points >= max_points else
                      "partial" if points > 0 else "missing")}
    if tip and points < max_points:
        row["tip_key"] = tip
    row.update(extra)
    return row


def quality_score(listing: dict, field_defs=None) -> dict:
    """Score a listing-shaped dict 0-100 with a per-component breakdown.

    ``field_defs`` is the applicable taxonomy field list for the
    listing's category/subcategory/country (taxonomy_validation.
    applicable_fields); pass None/[] when the category is unknown or
    not chosen yet — completeness then scores 0 with a choose-category
    tip instead of pretending the form is complete.
    """
    listing = listing if isinstance(listing, dict) else {}
    cf = listing.get("custom_fields")
    cf = cf if isinstance(cf, dict) else {}
    category = str(listing.get("category") or "").strip().lower()
    breakdown = []

    # Photos: 1 is a start, 5+ is a gallery buyers can judge from.
    images = listing.get("images")
    # Distinct photos only: the same shot pasted six times (query
    # string varied or not) is one photo, not a gallery.
    photo_count = (len({u.strip().split("?")[0].split("#")[0]
                        for u in images
                        if isinstance(u, str) and u.strip()})
                   if isinstance(images, list) else 0)
    photo_points = (0 if photo_count == 0 else 8 if photo_count == 1
                    else 12 if photo_count == 2 else 16 if photo_count == 3
                    else 18 if photo_count == 4 else _W_PHOTOS)
    breakdown.append(_component(
        "photos", photo_points, _W_PHOTOS,
        tip="add_first_photo" if photo_count == 0 else "add_more_photos",
        count=photo_count))

    title = str(listing.get("title") or "").strip()
    title_points = (0 if not title else 4 if len(title) < 10
                    else 7 if len(title) < 20 else _W_TITLE)
    if _stuffed(title):
        title_points = min(title_points, 4)
    breakdown.append(_component(
        "title", title_points, _W_TITLE, tip="lengthen_title",
        length=len(title)))

    description = str(listing.get("description") or "").strip()
    desc_points = (0 if not description else 4 if len(description) < 30
                   else 8 if len(description) < 80
                   else 12 if len(description) < 200 else _W_DESCRIPTION)
    if _stuffed(description):
        desc_points = min(desc_points, 4)
    breakdown.append(_component(
        "description", desc_points, _W_DESCRIPTION,
        tip="lengthen_description", length=len(description)))

    # Price: a real asking amount (mirrors seller_filters.has_real_price:
    # numeric > 1, jobs read salary fields, services may carry a rate).
    # Declared free/on-request is honest but weaker than a real price;
    # a symbolic 1 is the bait pattern buyers complain about.
    price_mode = str(cf.get("price_mode") or "").strip().lower()
    if category == "jobs":
        salary = max([_amount(cf.get(k)) or 0 for k in _SALARY_KEYS])
        price_points = _W_PRICE if salary > 1 else 0
        price_tip = "add_salary_range"
    elif price_mode == "free":
        price_points, price_tip = 10, None
    elif price_mode == "on_request":
        price_points, price_tip = 6, "set_real_price"
    else:
        price = _amount(listing.get("price"))
        if category == "services" and (price is None or price <= 1):
            price = _amount(cf.get("rate"))
        if price is not None and price > 1:
            price_points, price_tip = _W_PRICE, None
        elif price is not None and price > 0:
            price_points, price_tip = 3, "set_real_price"  # symbolic
        else:
            price_points, price_tip = 0, "set_real_price"
    breakdown.append(_component(
        "price", price_points, _W_PRICE, tip=price_tip,
        price_mode=price_mode or None))

    # Category-field completeness over the fields buyers actually
    # filter/compare on: primary-prominence + required taxonomy
    # fields. Scoring all ~40 optional car fields would make a good
    # listing look weak and coach sellers to fill noise (VIN, links).
    all_defs = [f for f in (field_defs or [])
                if isinstance(f, dict) and f.get("key")
                and f["key"] not in _FIELDS_EXCLUDE]
    defs = [f for f in all_defs
            if f.get("required") or f.get("prominence") == "primary"]
    if not defs:
        defs = all_defs
    if not category:
        breakdown.append(_component(
            "category_fields", 0, _W_FIELDS, tip="choose_category",
            filled=0, total=0, missing_required=[]))
    elif not defs:
        # A real category with no scored fields: nothing to complete.
        breakdown.append(_component(
            "category_fields", _W_FIELDS, _W_FIELDS,
            filled=0, total=0, missing_required=[]))
    else:
        filled = [f for f in defs if _field_filled(f, cf.get(f["key"]))]
        missing_required = [f["key"] for f in defs
                            if f.get("required")
                            and not _field_filled(f, cf.get(f["key"]))]
        points = round(_W_FIELDS * len(filled) / len(defs))
        if missing_required:
            # Missing a required field caps the component: the listing
            # is not actually complete however many optional fields
            # were filled.
            points = min(points, _W_FIELDS // 2)
        breakdown.append(_component(
            "category_fields", points, _W_FIELDS,
            tip="complete_category_fields",
            filled=len(filled), total=len(defs),
            missing_required=missing_required))

    has_city = _filled(listing.get("city")) or _filled(
        listing.get("city_id")) or _filled(listing.get("location_id"))
    has_district = _filled(listing.get("district")) or _filled(
        listing.get("district_id"))
    has_region = _filled(listing.get("region")) or _filled(
        listing.get("region_id"))
    if has_city and has_district:
        loc_points, loc_tip = _W_LOCATION, None
    elif has_city:
        loc_points, loc_tip = 8, "add_district"
    elif has_region:
        loc_points, loc_tip = 4, "add_city"
    else:
        loc_points, loc_tip = 0, "add_city"
    breakdown.append(_component(
        "location", loc_points, _W_LOCATION, tip=loc_tip))

    # Declared condition only applies where the taxonomy asks for it
    # (or the seller declared one anyway on a legacy row).
    condition_applies = (
        any(f.get("key") in _CONDITION_KEYS for f in (field_defs or [])
            if isinstance(f, dict))
        or any(_filled(cf.get(k)) for k in _CONDITION_KEYS))
    if condition_applies:
        cond_defs = {f.get("key"): f for f in (field_defs or [])
                     if isinstance(f, dict)
                     and f.get("key") in _CONDITION_KEYS}
        declared = any(
            _field_filled(cond_defs[k], cf.get(k)) if k in cond_defs
            else _filled(cf.get(k))
            for k in _CONDITION_KEYS)
        breakdown.append(_component(
            "condition", _W_CONDITION if declared else 0, _W_CONDITION,
            tip="declare_condition", declared=declared))
    else:
        breakdown.append(_component(
            "condition", 0, 0, declared=False))

    earned = sum(c["points"] for c in breakdown)
    possible = sum(c["max_points"] for c in breakdown)
    score = round(100 * earned / possible) if possible else 0
    grade = next(g for floor, g in QUALITY_GRADES if score >= floor)
    return {
        "score": score,
        "grade": grade,
        "breakdown": breakdown,
        "tips": [c["tip_key"] for c in breakdown if c.get("tip_key")],
    }


# ------------------------------------------------------- rejection + appeal

REJECTION_REASON_CODES = (
    "prohibited_content",
    "stolen_or_counterfeit",
    "fraud_suspected",
    "misleading_info",
    "duplicate_listing",
    "wrong_category",
    "missing_required_info",
    "contact_info_in_listing",
    "price_manipulation",
    "license_missing",
    "spam",
    "other",
)

APPEAL_DENY_REASON_CODES = (
    "rejection_upheld",
    "insufficient_evidence",
    "policy_violation_confirmed",
    "other",
)

# Anti-spam ceiling across listings; the once-per-rejection rule is
# the primary gate, this only stops appeal farming on many listings.
APPEAL_RATE_LIMIT = 3
APPEAL_RATE_WINDOW_DAYS = 30


def rejection_key(listing: dict) -> str:
    """Identity of one rejection event for the once-per-rejection rule.

    New rejections carry a uuid; legacy rejected rows (before reason
    codes existed) key on their rejection/update stamp so they still
    get exactly one appeal, not one per request.
    """
    listing = listing if isinstance(listing, dict) else {}
    if listing.get("rejection_id"):
        return str(listing["rejection_id"])
    stamp = (listing.get("rejected_at") or listing.get("updated_at")
             or listing.get("created_at") or "unknown")
    return f"legacy:{stamp}"


# ------------------------------------------------------------ report loop

REPORT_CATEGORIES = (
    "safety", "fraud", "prohibited", "misleading", "spam", "other",
)
_CATEGORY_SEVERITY = {
    "safety": "critical",
    "fraud": "high",
    "prohibited": "high",
    "misleading": "medium",
    "spam": "medium",
    "other": "low",
}
# Hours from receipt to a terminal outcome, by severity. These are
# targets the reporter can see, so they are deliberately achievable
# rather than aspirational.
SLA_TARGET_HOURS = {"critical": 12, "high": 24, "medium": 72, "low": 120}

# Keyword scan for legacy/category-less reports. Arabic + English,
# word-ish boundaries via substring on the normalized reason; a miss
# falls to medium, never low, so unclassified reports are not
# silently deprioritised.
_SEVERITY_KEYWORDS = (
    ("critical", ("تهديد", "ابتزاز", "خطر", "threat", "blackmail",
                  "extortion", "violence")),
    ("high", ("احتيال", "نصب", "سرقة", "مسروق", "مقلد", "تزوير",
              "مخدرات", "سلاح", "fraud", "scam", "stolen",
              "counterfeit", "drugs", "weapon")),
    ("medium", ("مضلل", "كاذب", "سبام", "إزعاج", "misleading",
                "fake", "spam")),
)

REPORT_PUBLIC_STATUSES = (
    "received", "under_review", "action_taken", "no_violation",
)
REPORT_TERMINAL_STATUSES = ("action_taken", "no_violation")
REPORT_OUTCOME_CODES = (
    "listing_removed", "seller_warned", "account_action",
    "content_removed", "no_violation_found", "insufficient_evidence",
    "duplicate",
)


def parse_dt(value):
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(
            tzinfo=timezone.utc)
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def report_severity(category=None, reason="") -> str:
    cat = str(category or "").strip().lower()
    if cat in _CATEGORY_SEVERITY:
        return _CATEGORY_SEVERITY[cat]
    text = str(reason or "").lower()
    for severity, words in _SEVERITY_KEYWORDS:
        if any(w in text for w in words):
            return severity
    return "medium"


def report_sla_due(created_at, severity):
    created = parse_dt(created_at)
    if not created:
        return None
    hours = SLA_TARGET_HOURS.get(severity, SLA_TARGET_HOURS["medium"])
    return created + timedelta(hours=hours)


def report_public_status(report: dict) -> str:
    """Reporter-facing status. Stored review_status wins; legacy rows
    derive honestly: open = received, closed without a recorded
    outcome = "closed" (outcome unknown — never invent one)."""
    report = report if isinstance(report, dict) else {}
    review = str(report.get("review_status") or "").strip().lower()
    if review in REPORT_TERMINAL_STATUSES:
        return review
    # A bare legacy close sets status=closed without a terminal
    # review_status; the reporter must see closed, not "received"
    # forever with an ever-growing overdue flag.
    if str(report.get("status") or "").strip().lower() == "closed" \
            or review == "closed":
        return "closed"
    if review in REPORT_PUBLIC_STATUSES:
        return review
    return "received"


def report_timeline(report: dict) -> list:
    """[{status, at}] oldest first; synthesized for legacy rows."""
    report = report if isinstance(report, dict) else {}
    stored = report.get("timeline")
    if isinstance(stored, list) and stored:
        out = [{"status": str(e.get("status") or ""),
                "at": e.get("at")}
               for e in stored if isinstance(e, dict) and e.get("status")]
        if out:
            status = report_public_status(report)
            if status == "closed" and out[-1]["status"] not in \
                    REPORT_TERMINAL_STATUSES + ("closed",):
                out.append({"status": "closed",
                            "at": report.get("closed_at")
                            or report.get("updated_at")
                            or report.get("created_at")})
            return out
    out = [{"status": "received", "at": report.get("created_at")}]
    status = report_public_status(report)
    if status != "received":
        out.append({"status": status,
                    "at": report.get("closed_at")
                    or report.get("updated_at")
                    or report.get("created_at")})
    return out


def report_view(report: dict, now=None) -> dict:
    """Reporter-safe projection: no reported-user identity, no admin
    identity/note, no target id except the public listing id."""
    report = report if isinstance(report, dict) else {}
    now = now or datetime.now(timezone.utc)
    severity = (str(report.get("severity") or "").strip().lower()
                or report_severity(report.get("category"),
                                   report.get("reason")))
    if severity not in SLA_TARGET_HOURS:
        severity = "medium"
    due = parse_dt(report.get("sla_due_at")) or report_sla_due(
        report.get("created_at"), severity)
    status = report_public_status(report)
    terminal = status in REPORT_TERMINAL_STATUSES or status == "closed"
    return {
        "id": report.get("id"),
        "target_type": report.get("target_type"),
        "listing_id": report.get("listing_id"),
        "reason": report.get("reason"),
        "category": report.get("category"),
        "severity": severity,
        "status": status,
        "timeline": report_timeline(report),
        "outcome_code": report.get("outcome_code"),
        "sla_target_hours": SLA_TARGET_HOURS[severity],
        "sla_due_at": due.isoformat() if due else None,
        "overdue": bool(due and not terminal and now > due),
        "created_at": report.get("created_at"),
        "updated_at": report.get("updated_at") or report.get("closed_at"),
    }


# ------------------------------------------------------- reconfirmation

RECONFIRM_AFTER_DAYS = 14
RECONFIRM_GRACE_DAYS = 7
EXPIRING_SOON_DAYS = 3


def last_confirmed_at(listing: dict):
    """When the seller last confirmed availability. Creation counts
    (posting is a confirmation); republish/renew stamp the field."""
    listing = listing if isinstance(listing, dict) else {}
    return (parse_dt(listing.get("availability_confirmed_at"))
            or parse_dt(listing.get("created_at")))


def confirmed_available_at(listing: dict, now=None):
    """Buyer-facing freshness stamp: the confirmation time while it is
    still fresh (<= RECONFIRM_AFTER_DAYS), else None. A stale stamp
    must not render as "confirmed available"."""
    now = now or datetime.now(timezone.utc)
    listing = listing or {}
    # A sold/paused/rejected/expired listing is not "confirmed
    # available" however fresh the stamp is.
    if str(listing.get("status") or "active").lower() != "active":
        return None
    if listing.get("moderation") not in (None, "approved"):
        return None
    if listing.get("seller_banned") or listing.get("is_demo"):
        return None
    expires = parse_dt(listing.get("expires_at"))
    if expires and expires <= now:
        return None
    confirmed = parse_dt(listing.get("availability_confirmed_at"))
    if not confirmed or confirmed > now:
        return None
    if now - confirmed > timedelta(days=RECONFIRM_AFTER_DAYS):
        return None
    return confirmed.isoformat()


def reconfirm_due(listing: dict, now=None):
    """(due: bool, reason_code|None, due_at|None) for a live listing.

    Due when the last confirmation is >= RECONFIRM_AFTER_DAYS old
    (stale_confirmation) or expiry is within EXPIRING_SOON_DAYS
    (expiring_soon). Only active+approved listings are ever due;
    paused/sold/rejected/expired/pending rows are the seller's or
    moderation's business, not a reconfirmation prompt.
    """
    now = now or datetime.now(timezone.utc)
    listing = listing if isinstance(listing, dict) else {}
    if str(listing.get("status") or "active").lower() != "active":
        return False, None, None
    if listing.get("moderation") not in (None, "approved"):
        return False, None, None
    if listing.get("seller_banned") or listing.get("is_demo"):
        return False, None, None
    expires = parse_dt(listing.get("expires_at"))
    if expires and expires <= now:
        return False, None, None  # normal expiry lifecycle owns it
    confirmed = last_confirmed_at(listing)
    stale_at = (confirmed + timedelta(days=RECONFIRM_AFTER_DAYS)
                if confirmed else None)
    if stale_at and now >= stale_at:
        return True, "stale_confirmation", stale_at
    if expires and expires - now <= timedelta(days=EXPIRING_SOON_DAYS):
        # Answering the prompt must stick: a seller who confirmed
        # within the expiring window is not re-prompted until expiry
        # (renewal is a separate, already-notified action).
        if confirmed and now - confirmed <= timedelta(
                days=EXPIRING_SOON_DAYS):
            return False, None, stale_at
        return True, "expiring_soon", expires
    return False, None, stale_at


def reconfirm_expire_due(listing: dict, now=None) -> bool:
    """True when a prompted seller never answered within the grace
    window. Requires an actual prompt stamp: deploy day must not
    mass-expire every legacy listing whose confirmation is old —
    they get prompted first, then the grace clock runs."""
    now = now or datetime.now(timezone.utc)
    listing = listing if isinstance(listing, dict) else {}
    prompted = parse_dt(listing.get("reconfirm_prompted_at"))
    if not prompted or now < prompted + timedelta(
            days=RECONFIRM_GRACE_DAYS):
        return False
    confirmed = last_confirmed_at(listing)
    if confirmed and confirmed > prompted:
        return False  # answered after the prompt
    due, reason, _ = reconfirm_due(listing, now)
    return bool(due and reason == "stale_confirmation")


# Dashboard status bucket for one listing row (mirrors the aggregate
# $cond buckets in server.py; keep the two in step).
def dashboard_bucket(listing: dict, now=None) -> str:
    now = now or datetime.now(timezone.utc)
    listing = listing if isinstance(listing, dict) else {}
    status = str(listing.get("status") or "active").lower()
    moderation = str(listing.get("moderation") or "").lower()
    if moderation == "rejected" or status == "rejected":
        return "rejected"
    if status == "sold":
        return "sold"
    expires = parse_dt(listing.get("expires_at"))
    if status == "expired" or (
            status == "active" and expires and expires <= now):
        return "expired"
    if moderation == "pending":
        return "pending"
    if status == "paused":
        return "paused"
    if status == "active":
        return "active"
    return "other"
