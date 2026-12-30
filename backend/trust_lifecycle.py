"""Phase 5 slice 5B: honest seller trust tiers + listing expiry lifecycle
+ masked-number readiness (pure logic, no DB).

Trust honesty rules (competitor lesson: «توثيق لا يعني ضمانًا»):
- The score is computed ONLY from real signals. The legacy stored
  ``users.trust_score`` (a 50/60 signup default) is never read here.
- A phone number merely present on the account earns nothing; only
  ``phone_verified`` counts. Same for email.
- No paid trust: coins/boosts never enter the computation.
- Tiers are earned, and the badge renders only for earned tiers
  (``badge=True``). A brand-new account shows no badge at all.
- Every criterion is returned with earned/missing state so the seller
  sees exactly «كيف ترفع مستواك» and admin sees the same signals.
"""
from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Optional

# ---------------------------------------------------------------- trust

# tier key -> minimum score. "new" is the absence of a badge, not a badge.
TIER_THRESHOLDS = (
    ("trusted", 75),       # بائع موثوق
    ("established", 50),   # بائع راسخ
    ("contact_verified", 25),  # تواصل موثّق
    ("new", 0),            # جديد — no badge
)

# Points per criterion; total positive max = 100 before report penalty.
POINTS = {
    "phone_verified": 20,
    "email_verified": 10,
    "identity_verified": 20,
    "account_age": 10,       # scaled: 2/4/7/10 at 30/90/180/365 days
    # S09: scaled by BOTH-CONFIRMED deal count only. A seller marking
    # their own listing "sold" earns nothing here.
    "completed_listings": 15,
    # S09: revealed blind (deal-confirmed) ratings only; legacy
    # chat-only ratings never enter this average.
    "ratings": 25,
}
REPORT_PENALTY_EACH = 10
REPORT_PENALTY_CAP = 40


def _strict_int(value):
    """Int from a stored value, or None when malformed.

    Bool and fractional floats are malformed, never a real count/day:
    True must not mint 1 sold/rating/report, and 1.9 must not mint a
    1-day listing lifetime. Integer floats and numeric strings keep
    their existing meaning."""
    if isinstance(value, bool):
        return None
    if isinstance(value, float):
        if not math.isfinite(value) or not value.is_integer():
            return None
        return int(value)
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip():
        try:
            return int(value.strip())
        except ValueError:
            return None
    return None


def _safe_count(value) -> int:
    """Stored counts: huge/non-finite/malformed degrade to a capped
    non-negative int, never crash trust rendering (500)."""
    number = _strict_int(value)
    if number is None:
        return 0
    return max(0, min(number, 1_000_000_000))


def _safe_rating_avg(value) -> float:
    """Rating average is a 0..5 scale; huge/non-finite/malformed
    stored values earn no rating credit instead of crashing."""
    try:
        avg = float(value or 0)
    except (TypeError, ValueError, OverflowError):
        return 0.0
    if not math.isfinite(avg):
        return 0.0
    return max(0.0, min(avg, 5.0))


def _age_points(age_days: int) -> int:
    if age_days >= 365:
        return 10
    if age_days >= 180:
        return 7
    if age_days >= 90:
        return 4
    if age_days >= 30:
        return 2
    return 0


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


def account_age_days(created_at, now: Optional[datetime] = None) -> int:
    created = _parse_dt(created_at)
    if not created:
        return 0
    now = now or datetime.now(timezone.utc)
    return max(0, (now - created).days)


def compute_trust(signals: dict, now: Optional[datetime] = None) -> dict:
    """signals: phone_verified, email_verified, identity_verified (bool),
    created_at or age_days, confirmed_deals_count, active_count,
    rating_avg/rating_count (deal-confirmed blind ratings ONLY — the
    caller filters source=blind_deal), open_reports. Returns
    score/tier/badge/criteria/next_steps.

    S09: a raw ``sold_count`` signal is deliberately IGNORED. Only
    deals both parties confirmed (``confirmed_deals_count``) count;
    a self-declared "sold" listing must never inflate trust.
    """
    now = now or datetime.now(timezone.utc)
    age_days = signals.get("age_days")
    if age_days is None:
        age_days = account_age_days(signals.get("created_at"), now)
    age_days = _safe_count(age_days)
    sold = _safe_count(signals.get("confirmed_deals_count"))
    rating_count = _safe_count(signals.get("rating_count"))
    rating_avg = _safe_rating_avg(signals.get("rating_avg"))
    open_reports = _safe_count(signals.get("open_reports"))
    # Phase 7: identity verification expires. An expired identity earns
    # no points and no badge credit until renewed; legacy verified rows
    # without an expiry keep counting (expiry unknown, not expired).
    identity_expires = _parse_dt(signals.get("identity_expires_at"))
    identity_expired = bool(identity_expires and identity_expires <= now)
    identity_ok = bool(signals.get("identity_verified")) and not identity_expired

    completed_points = min(POINTS["completed_listings"],
                           round(sold / 10 * POINTS["completed_listings"]))
    if rating_count:
        ratings_points = min(
            POINTS["ratings"],
            round((rating_avg / 5) * 15 + min(rating_count, 20) / 20 * 10))
    else:
        ratings_points = 0

    criteria = [
        {"key": "phone_verified", "earned": bool(signals.get("phone_verified")),
         "points": POINTS["phone_verified"] if signals.get("phone_verified") else 0,
         "max_points": POINTS["phone_verified"]},
        {"key": "email_verified", "earned": bool(signals.get("email_verified")),
         "points": POINTS["email_verified"] if signals.get("email_verified") else 0,
         "max_points": POINTS["email_verified"]},
        {"key": "identity_verified", "earned": identity_ok,
         "points": POINTS["identity_verified"] if identity_ok else 0,
         "max_points": POINTS["identity_verified"]},
        {"key": "account_age", "earned": _age_points(age_days) > 0,
         "points": _age_points(age_days), "max_points": POINTS["account_age"],
         "value": age_days},
        {"key": "completed_listings", "earned": sold > 0,
         "points": completed_points, "max_points": POINTS["completed_listings"],
         "value": sold},
        {"key": "ratings", "earned": rating_count > 0,
         "points": ratings_points, "max_points": POINTS["ratings"],
         "value": rating_count, "rating_avg": round(rating_avg, 1)},
    ]
    penalty = min(REPORT_PENALTY_CAP, open_reports * REPORT_PENALTY_EACH)
    if open_reports:
        criteria.append({"key": "open_reports", "earned": False,
                         "points": -penalty, "max_points": 0,
                         "value": open_reports})
    score = max(0, min(100, sum(c["points"] for c in criteria)))

    # Tier gates beyond raw score: a badge must mean something specific.
    contact_ok = bool(signals.get("phone_verified"))
    if score >= 75 and contact_ok and rating_count >= 3 and open_reports == 0:
        tier = "trusted"
    elif score >= 50 and contact_ok:
        tier = "established"
    elif score >= 25 and contact_ok:
        tier = "contact_verified"
    else:
        tier = "new"

    next_steps = [c["key"] for c in criteria
                  if c["key"] != "open_reports" and c["points"] < c["max_points"]]
    return {
        "score": score,
        "tier": tier,
        "badge": tier != "new",
        "criteria": criteria,
        "next_steps": next_steps,
        "signals": {
            "phone_verified": bool(signals.get("phone_verified")),
            "email_verified": bool(signals.get("email_verified")),
            "identity_verified": identity_ok,
            "identity_expired": identity_expired,
            "identity_expires_at": (identity_expires.isoformat()
                                    if identity_expires else None),
            "age_days": age_days,
            # Compat key: now means both-confirmed deals, never
            # self-marked sold listings.
            "sold_count": sold,
            "confirmed_deals_count": sold,
            "active_count": _safe_count(signals.get("active_count")),
            "rating_avg": round(rating_avg, 1),
            "rating_count": rating_count,
            "open_reports": open_reports,
        },
    }


def public_trust(trust: dict) -> dict:
    """Buyer-facing subset: tier/badge/score + earned criteria keys only.
    Report counts and missing criteria stay seller/admin-side."""
    return {
        "tier": trust["tier"],
        "badge": trust["badge"],
        "score": trust["score"],
        "earned": [c["key"] for c in trust["criteria"]
                   if c["earned"] and c["points"] > 0],
        "rating_avg": trust["signals"]["rating_avg"],
        "rating_count": trust["signals"]["rating_count"],
        "sold_count": trust["signals"]["sold_count"],
        "confirmed_deals_count":
            trust["signals"].get("confirmed_deals_count", 0),
    }


def identity_verified_active(user: Optional[dict],
                               now: Optional[datetime] = None) -> bool:
    """Central identity-verification check honoring expiry (Phase 7 closure).

    Every surface (detail, cards, comments, chat, leaderboard, search /
    admin filters, broadcasts, phone lookup, welcome coins) must use
    this instead of the raw ``verified`` flag, so an expired identity
    stops counting everywhere at once. Legacy rows verified before
    expiry existed have no ``identity_expires_at`` and keep counting
    (expiry unknown, not expired) — documented legacy behaviour; every
    NEW verification written by the admin endpoints always carries an
    expiry, so the legacy population only shrinks.
    """
    if not user or not user.get("verified"):
        return False
    expires = _parse_dt(user.get("identity_expires_at"))
    if expires is None:
        return True  # legacy row without expiry: keep counting
    return expires > (now or datetime.now(timezone.utc))


def identity_verified_query(now: Optional[datetime] = None) -> dict:
    """Mongo filter matching exactly identity_verified_active() rows.

    ``identity_expires_at`` is stored as an ISO-8601 UTC string by the
    admin endpoints, so a lexical ``$gt`` against the ISO now-string is
    a correct chronological comparison; missing/null expiry is the
    legacy keep-counting case.
    """
    now_iso = (now or datetime.now(timezone.utc)).isoformat()
    return {"verified": True, "$or": [
        {"identity_expires_at": {"$exists": False}},
        {"identity_expires_at": None},
        {"identity_expires_at": {"$gt": now_iso}},
    ]}


def identity_unverified_query(now: Optional[datetime] = None) -> dict:
    """Mongo filter matching rows identity_verified_active() rejects:
    never verified, or verified but expired."""
    now_iso = (now or datetime.now(timezone.utc)).isoformat()
    return {"$or": [
        {"verified": {"$ne": True}},
        {"identity_expires_at": {"$lte": now_iso}},
    ]}


# ------------------------------------------------- admin grant guard (S09)

# An admin-recorded identity/licence verification may never run
# longer than one year, and never past the underlying document's own
# expiry — whichever is sooner. (Previously up to 3650 days, ignoring
# the document expiry entirely.)
ADMIN_GRANT_MAX_DAYS = 365
# A first reviewer's grant request waits this long for a DIFFERENT
# second reviewer to confirm it; after that it is stale and a fresh
# request (with fresh evidence check) is required.
ADMIN_GRANT_PENDING_DAYS = 7


def clean_evidence_reference(value) -> Optional[str]:
    """Reference to the off-platform proof an admin checked (ticket /
    provider result id / registry lookup reference). Never the
    document number itself. Returns None when absent/too thin."""
    text = str(value or "").strip()
    if not 6 <= len(text) <= 200:
        return None
    return text


def admin_grant_expiry(now: datetime, expires_days,
                       document_expires_at=None) -> datetime:
    """Effective expiry for an admin grant: min(now + requested days
    capped at one year, document expiry). Raises ValueError when the
    document expiry is unreadable or already past — fail closed."""
    days = _strict_int(expires_days)
    if days is None or days < 1:
        raise ValueError("expires_days: قيمة غير صالحة")
    expiry = now + timedelta(days=min(days, ADMIN_GRANT_MAX_DAYS))
    if document_expires_at:
        doc_expiry = _parse_dt(document_expires_at)
        if doc_expiry is None:
            raise ValueError("document_expires_at: تاريخ غير صالح")
        if doc_expiry <= now:
            raise ValueError("document_expires_at: المستند منتهٍ")
        expiry = min(expiry, doc_expiry)
    return expiry


def verification_block(user: dict, now: Optional[datetime] = None) -> dict:
    """Phase 7 verification tiers (backend fields of record).

    Tiers: none -> contact (phone verified) -> identity (identity
    verified and unexpired). Email is a signal, not a tier. The block is
    derived from stored fields (verified / identity_verified_at /
    identity_expires_at / identity_method) so every surface renders the
    same tier and the same expiry — an expired identity drops the tier
    back to contact automatically, no cron needed.
    """
    now = now or datetime.now(timezone.utc)
    expires = _parse_dt(user.get("identity_expires_at"))
    expired = bool(expires and expires <= now)
    identity = identity_verified_active(user, now)
    contact = bool(user.get("phone_verified"))
    tier = "identity" if identity else ("contact" if contact else "none")
    # Final sweep B: tiered levels (phone/email/identity/licence,
    # declared vs verified honestly) ride the same block so every
    # surface renders identical statuses. The licence rung extends
    # the tier only on top of identity (contiguous ladder).
    import trust_sweep as _tsweep
    levels_block = _tsweep.verification_levels(user, now)
    return {
        "tier": levels_block["tier"],
        "tier_level": levels_block["tier_level"],
        "levels": levels_block["levels"],
        "phone_verified": contact,
        "email_verified": bool(user.get("email_verified")),
        "identity_verified": identity,
        "identity_expired": expired,
        "identity_verified_at": user.get("identity_verified_at"),
        "identity_expires_at": (expires.isoformat() if expires else None),
        "identity_method": user.get("identity_method"),
    }


# ------------------------------------------------------- expiry lifecycle

# Default listing lifetime per category (days). Strict expiry is the
# differentiator against the #1 competitor complaint (stale/fake ads),
# so lifetimes are finite everywhere; renew is one tap (free by default).
DEFAULT_LIFETIME_DAYS = 45
CATEGORY_LIFETIME_DAYS = {
    "food": 14,
    "tickets_events": 30,
    "jobs": 30,
    "services": 60,
    "cars": 60,
    "realestate": 90,
    "business": 90,
    "equipment": 60,
    "livestock": 30,
    "auctions": 30,
}
DEFAULT_REMINDER_DAYS = 3
DEFAULT_RENEW_COINS = 0
LEGACY_GRACE_DAYS = 7
STALE_PRICE_DAYS = 30


def lifecycle_config(stored: Optional[dict]) -> dict:
    """Merge admin site-control `lifecycle` over defaults, defensively."""
    stored = stored if isinstance(stored, dict) else {}
    lifetimes = dict(CATEGORY_LIFETIME_DAYS)
    raw_lifetimes = stored.get("lifetimes")
    if isinstance(raw_lifetimes, dict):
        for key, value in raw_lifetimes.items():
            days = _strict_int(value)
            if days is not None and 1 <= days <= 365:
                lifetimes[str(key)] = days
    def _int(name, default, lo, hi):
        number = _strict_int(stored.get(name))
        if number is None:
            return default
        return max(lo, min(hi, number))
    masked = stored.get("masked_numbers")
    masked = masked if isinstance(masked, dict) else {}
    return {
        "lifetimes": lifetimes,
        "default_lifetime_days": _int("default_lifetime_days",
                                      DEFAULT_LIFETIME_DAYS, 1, 365),
        "reminder_days": _int("reminder_days", DEFAULT_REMINDER_DAYS, 0, 30),
        # Owner model: renew/republish is free, always. A stored
        # renew_coins value (legacy admin config) is ignored so no
        # configuration can reintroduce a charge for renewing.
        "renew_coins": 0,
        "masked_numbers": {
            # OFF until the owner picks a telephony provider. Enabling the
            # flag alone never fakes a masked call (see masked_numbers.py).
            "enabled": bool(masked.get("enabled")),
            "provider": str(masked.get("provider") or "") or None,
            # Only a real list/tuple of country-code strings counts:
            # a stored string "SA" must not iterate into ['S', 'A']
            # (silently enabling masked numbers nowhere/everywhere
            # wrong), and a non-iterable stored value must not crash
            # config loading. Malformed -> no countries (fail closed).
            "countries": [c.strip().upper()
                          for c in (masked.get("countries")
                                    if isinstance(masked.get("countries"),
                                                  (list, tuple)) else [])
                          if isinstance(c, str) and c.strip()],
        },
    }


def lifetime_days(category: Optional[str], config: Optional[dict] = None) -> int:
    # Malformed stored config (non-dict config/lifetimes, missing or
    # fractional default) fails closed to the defaults, never crashes
    # expiry computation and never mints a truncated 1-day lifetime.
    cfg = config if isinstance(config, dict) else {}
    if not cfg and config is None:
        cfg = lifecycle_config(None)
    fallback = _strict_int(cfg.get("default_lifetime_days"))
    fallback = (max(1, min(fallback, 365)) if fallback is not None
                else DEFAULT_LIFETIME_DAYS)
    lifetimes = cfg.get("lifetimes")
    if not isinstance(lifetimes, dict):
        return fallback
    days = _strict_int(lifetimes.get(str(category or "")))
    if days is None:
        return fallback
    return max(1, min(days, 365))


def expiry_for(category: Optional[str], start: datetime,
               config: Optional[dict] = None) -> datetime:
    return start + timedelta(days=lifetime_days(category, config))


def legacy_expiry(listing: dict, now: datetime,
                  config: Optional[dict] = None) -> datetime:
    """Backfill for pre-5B listings without expires_at: created+lifetime,
    but never sooner than the grace window so deploy day is not a mass
    expiry. The seller gets the reminder + one-tap renew either way."""
    created = _parse_dt(listing.get("created_at")) or now
    natural = expiry_for(listing.get("category"), created, config)
    return max(natural, now + timedelta(days=LEGACY_GRACE_DAYS))


def is_expired(listing: dict, now: Optional[datetime] = None) -> bool:
    if str(listing.get("status") or "").lower() == "expired":
        return True
    expires = _parse_dt(listing.get("expires_at"))
    if not expires:
        return False
    return expires <= (now or datetime.now(timezone.utc))


def days_left(listing: dict, now: Optional[datetime] = None) -> Optional[int]:
    expires = _parse_dt(listing.get("expires_at"))
    if not expires:
        return None
    delta = expires - (now or datetime.now(timezone.utc))
    return max(0, delta.days + (1 if delta.seconds else 0))


def needs_expiry_reminder(listing: dict, now: datetime,
                          config: Optional[dict] = None) -> bool:
    cfg = config if isinstance(config, dict) else {}
    reminder_days = _strict_int(cfg.get("reminder_days"))
    reminder_days = (max(0, min(reminder_days, 30))
                     if reminder_days is not None
                     else DEFAULT_REMINDER_DAYS)
    if str(listing.get("status") or "active").lower() != "active":
        return False
    expires = _parse_dt(listing.get("expires_at"))
    if not expires or expires <= now:
        return False
    if expires - now > timedelta(days=reminder_days):
        return False
    # One reminder per expiry value; renew resets it.
    return listing.get("expiry_reminded_for") != listing.get("expires_at")


def needs_stale_price_nudge(listing: dict, now: datetime) -> bool:
    """Price untouched for STALE_PRICE_DAYS on a live listing: nudge the
    seller to confirm/adjust. Once per STALE_PRICE_DAYS window."""
    if str(listing.get("status") or "active").lower() != "active":
        return False
    if listing.get("price") in (None, 0, ""):
        return False
    price_since = (_parse_dt(listing.get("price_updated_at"))
                   or _parse_dt(listing.get("created_at")))
    if not price_since or now - price_since < timedelta(days=STALE_PRICE_DAYS):
        return False
    last_nudge = _parse_dt(listing.get("stale_price_nudged_at"))
    return not last_nudge or now - last_nudge >= timedelta(days=STALE_PRICE_DAYS)
