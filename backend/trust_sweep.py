"""Final sweep Phase B: trust-core remainder (pure logic).

Six surfaces share this module so endpoints, clients and tests can
never disagree:

1. Blind double rating — after a both-confirmed deal (Phase A) the
   parties exchange a one-time delivery PIN at handover; only then
   does the blind-rating window open. Each side submits hidden; both
   reveal together, or the submitted one reveals alone when the
   window ends. A hidden rating counts nowhere until reveal.
2. Seriousness / no-show record — an explained score derived only
   from recorded outcomes (viewings, offers, reservations, rentals,
   confirmed deals). Below a minimum outcome count the answer is an
   honest "insufficient data", never an invented score. Events the
   user successfully appeals are excluded (correction, not erasure:
   the appeal row keeps the audit trail).
3. Tiered verification levels — phone / email / identity / licence,
   each honestly labelled verified vs merely declared vs expired.
   A declared licence number is never presented as verified.
4. Live possession challenge — the seller photographs the item next
   to a one-time code. The platform cannot OCR-verify the code in
   the photo, so the badge says exactly what happened (a fresh
   photo submitted against a fresh code) and dies when stale.
5. Per-country trust transparency — real aggregates only; rates and
   averages below their honesty gate are null, never estimated.
6. Minimum-offer auto-reject + offer-to-interested — seller-set
   floor (public or hidden) and seller discount offers to users who
   already showed interest. No money moves (owner model).

Country isolation, auth, blocks and rate limits live in the endpoint
layer; nothing here reads the DB.
"""
from __future__ import annotations

import hashlib
import hmac
import math
import re
import secrets
from datetime import datetime, timedelta, timezone

# ------------------------------------------------------------------ utils

def parse_dt(value):
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(
            tzinfo=timezone.utc)
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        dt = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _finite_positive(value) -> bool:
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return False
    try:
        num = float(value)
    except OverflowError:
        # Huge stored/JSON int (10**400): not a usable amount, and
        # float() raises instead of returning inf — never crash.
        return False
    return math.isfinite(num) and num > 0


def _subdoc(value) -> dict:
    """Stored sub-document; a legacy/imported non-dict shape reads
    as absent instead of crashing the trust surface."""
    return value if isinstance(value, dict) else {}


def _id_set(value) -> set:
    """Stored id collection; only list/tuple/set shapes count — a
    bare string would otherwise iterate into character ids."""
    if not isinstance(value, (list, tuple, set)):
        return set()
    return {str(v) for v in value if v}


def _pin_attempts(delivery: dict) -> int:
    """Stored attempt count; a present-but-unreadable count fails
    closed (locked) instead of crashing or resetting the budget."""
    raw = delivery.get("attempts")
    if raw is None:
        return 0
    if isinstance(raw, bool):
        return DELIVERY_PIN_MAX_ATTEMPTS
    try:
        return int(raw)
    except (TypeError, ValueError, OverflowError):
        return DELIVERY_PIN_MAX_ATTEMPTS


# ------------------------------------------------- 1. delivery PIN + blind

DELIVERY_PIN_TTL_HOURS = 72
DELIVERY_PIN_MAX_ATTEMPTS = 5
DELIVERY_PIN_MINT_COOLDOWN_SECONDS = 60
BLIND_RATING_WINDOW_DAYS = 14


def new_delivery_pin() -> str:
    """6-digit handover PIN, shown once to its creator."""
    return f"{secrets.randbelow(1_000_000):06d}"


def hash_secret(secret_value: str, salt: str) -> str:
    return hashlib.sha256(
        f"{salt}:{secret_value}".encode("utf-8")).hexdigest()


def secret_matches(secret_value: str, salt: str, expected_hash) -> bool:
    if not expected_hash or not secret_value:
        return False
    return hmac.compare_digest(
        hash_secret(str(secret_value).strip(), salt), str(expected_hash))


def delivery_pin_state(deal: dict, now=None) -> str:
    """none | active | expired | delivered | locked"""
    now = now or datetime.now(timezone.utc)
    delivery = _subdoc(_subdoc(deal).get("delivery"))
    if delivery.get("delivered_at"):
        return "delivered"
    if not delivery.get("pin_hash"):
        return "none"
    if _pin_attempts(delivery) >= DELIVERY_PIN_MAX_ATTEMPTS:
        return "locked"
    expires = parse_dt(delivery.get("pin_expires_at"))
    if expires and expires <= now:
        return "expired"
    return "active"


def pin_mint_cooldown_remaining(deal: dict, now=None) -> int:
    """Seconds until an ACTIVE pin may be re-minted (0 = allowed).
    Re-minting kills the code the other party may hold and spams a
    notification; locked/expired pins re-mint instantly (recovery)."""
    now = now or datetime.now(timezone.utc)
    if delivery_pin_state(deal, now) != "active":
        return 0
    created = parse_dt(_subdoc(_subdoc(deal).get("delivery"))
                       .get("pin_created_at"))
    if not created:
        return 0
    elapsed = (now - created).total_seconds()
    return max(0, int(DELIVERY_PIN_MINT_COOLDOWN_SECONDS - elapsed)
               + (1 if elapsed < DELIVERY_PIN_MINT_COOLDOWN_SECONDS
                  else 0))


def blind_window(deal: dict):
    """(opens_at, closes_at) datetimes or (None, None). The window
    opens at delivery confirmation, never at deal confirmation: a
    rating must describe a handover that actually happened."""
    delivered = parse_dt(_subdoc(_subdoc(deal).get("delivery"))
                         .get("delivered_at"))
    if not delivered:
        return None, None
    return delivered, delivered + timedelta(
        days=BLIND_RATING_WINDOW_DAYS)


def blind_reveal_due(submitted_author_ids, party_ids, deal: dict,
                     now=None) -> bool:
    """Reveal when BOTH parties submitted, or when the window has
    closed and at least one submitted. Never reveal one side early:
    that is the whole point of blind."""
    now = now or datetime.now(timezone.utc)
    submitted = _id_set(submitted_author_ids)
    parties = _id_set(party_ids)
    if not submitted or not parties:
        return False
    if parties <= submitted:
        return True
    _opens, closes = blind_window(deal)
    return bool(closes and now >= closes)


def validate_blind_rating(stars, comment, would_deal_again):
    if isinstance(stars, bool) or not isinstance(stars, int) \
            or not (1 <= stars <= 5):
        raise ValueError("stars: اختر من نجمة إلى خمس نجوم")
    text = " ".join(str(comment or "").split()).strip()
    if len(text) > 500:
        raise ValueError("comment: نص طويل جدًا")
    if would_deal_again is not None \
            and not isinstance(would_deal_again, bool):
        raise ValueError("would_deal_again: قيمة غير صالحة")
    return {"stars": stars, "comment": text,
            "would_deal_again": would_deal_again}


# ------------------------------------------------------ 2. seriousness

# event kind -> (weight, is_positive). Weights are explained to the
# user verbatim (the endpoint returns them); no hidden formula.
SERIOUSNESS_WEIGHTS = {
    "deal_confirmed": 3,          # both-confirmed sold deal
    "viewing_completed": 2,       # showed up to a viewing
    "reservation_completed": 2,   # hold ended in a completed deal
    "rental_completed": 2,        # rental returned + confirmed
    "offer_accepted": 1,          # an accepted offer (commitment)
    "viewing_no_show": -4,        # other party reported no-show
    "reservation_expired_hold": -3,  # buyer let an accepted hold die
    "reservation_cancelled_after_accept": -2,
    "viewing_cancelled_late": -2,  # cancelled <2h before the meeting
    "rental_no_show": -4,         # accepted rental never handed over
}
SERIOUSNESS_MIN_EVENTS = 3
SERIOUSNESS_WINDOW_DAYS = 365
VIEWING_LATE_CANCEL_HOURS = 2


def seriousness_score(events, excluded_keys=(), now=None) -> dict:
    """events: [{key, kind, at}] recorded outcomes for ONE user in
    ONE country. Returns an explained score or honest insufficient
    data. Score maps the weighted sum through a saturating curve so
    one old no-show cannot brand a user forever, and volume alone
    (many tiny positives) cannot max it out instantly."""
    now = now or datetime.now(timezone.utc)
    cutoff = now - timedelta(days=SERIOUSNESS_WINDOW_DAYS)
    excluded = _id_set(excluded_keys)
    counted, breakdown = [], {}
    rows = events if isinstance(events, (list, tuple)) else []
    for event in rows:
        if not isinstance(event, dict):
            continue
        kind = str(event.get("kind") or "")
        if kind not in SERIOUSNESS_WEIGHTS:
            continue
        if str(event.get("key") or "") in excluded:
            continue
        at = parse_dt(event.get("at"))
        if at and at < cutoff:
            continue
        counted.append(event)
        row = breakdown.setdefault(
            kind, {"kind": kind, "count": 0,
                   "weight_each": SERIOUSNESS_WEIGHTS[kind],
                   "points": 0})
        row["count"] += 1
        row["points"] += SERIOUSNESS_WEIGHTS[kind]
    positives = sum(1 for e in counted
                    if SERIOUSNESS_WEIGHTS[e["kind"]] > 0)
    negatives = len(counted) - positives
    base = {
        "events_counted": len(counted),
        "positive_events": positives,
        "negative_events": negatives,
        "breakdown": sorted(breakdown.values(),
                            key=lambda r: r["kind"]),
        "window_days": SERIOUSNESS_WINDOW_DAYS,
        "min_events": SERIOUSNESS_MIN_EVENTS,
        "basis": "recorded_outcomes_only",
    }
    if len(counted) < SERIOUSNESS_MIN_EVENTS:
        return {**base, "available": False, "score": None,
                "level": None, "reason": "insufficient_outcomes"}
    points = sum(SERIOUSNESS_WEIGHTS[e["kind"]] for e in counted)
    # Saturating map: 0 points -> 50, +10 -> ~83, -10 -> ~17.
    score = round(50 + 50 * math.tanh(points / 8.0))
    score = max(0, min(100, score))
    level = ("high" if score >= 75 else
             "good" if score >= 55 else
             "mixed" if score >= 40 else "low")
    return {**base, "available": True, "score": score,
            "level": level, "points": points, "reason": None}


# --------------------------------------------- 3. verification levels

LICENCE_TYPES = ("commercial", "real_estate", "dealer", "other")


def mask_licence_number(raw) -> str:
    text = re.sub(r"[^A-Za-z0-9]", "", str(raw or ""))
    if len(text) <= 3:
        return "***"
    return "***" + text[-3:]


def validate_licence_declaration(raw_type, raw_number, expires_at,
                                 now=None):
    now = now or datetime.now(timezone.utc)
    licence_type = str(raw_type or "").strip().lower()
    if licence_type not in LICENCE_TYPES:
        raise ValueError("licence_type: اختر نوع الترخيص")
    number = re.sub(r"[\s-]", "", str(raw_number or "").strip())
    if not re.fullmatch(r"[A-Za-z0-9]{4,40}", number):
        raise ValueError("licence_number: رقم ترخيص غير صالح")
    expires = parse_dt(expires_at) if expires_at else None
    if expires_at and not expires:
        raise ValueError("expires_at: تاريخ غير صالح")
    if expires and expires <= now:
        raise ValueError("expires_at: الترخيص منتهٍ بالفعل")
    return {
        "licence_type": licence_type,
        "number_masked": mask_licence_number(number),
        # One-way hash only: the full number is never stored, so a
        # leak cannot hand out licence numbers to impersonators.
        "number_hash": hashlib.sha256(
            number.upper().encode("utf-8")).hexdigest(),
        "declared_expires_at": expires.isoformat() if expires else None,
    }


def verification_levels(user: dict, now=None) -> dict:
    """Tiered levels with honest status per level.

    status: verified | declared | expired | missing. Only a real
    check earns "verified": phone/email by their verification flags,
    identity by the admin-recorded verification (expiry-aware),
    licence by an admin-recorded verification of the declared
    licence. A declaration alone is "declared" — labelled as such
    everywhere, never upgraded by display copy.
    """
    now = now or datetime.now(timezone.utc)
    user = _subdoc(user)

    def _level(key, status, verified_at=None, expires_at=None,
               basis=None, extra=None):
        row = {"key": key, "status": status,
               "verified_at": verified_at,
               "expires_at": expires_at, "basis": basis}
        if extra:
            row.update(extra)
        return row

    phone = _level(
        "phone",
        "verified" if user.get("phone_verified") else "missing",
        verified_at=user.get("phone_verified_at"),
        basis="otp" if user.get("phone_verified") else None)
    email = _level(
        "email",
        "verified" if user.get("email_verified") else "missing",
        verified_at=user.get("email_verified_at"),
        basis="email_link" if user.get("email_verified") else None)

    identity_expires = parse_dt(user.get("identity_expires_at"))
    identity_expired = bool(identity_expires
                            and identity_expires <= now)
    identity_ok = bool(user.get("verified")) and not identity_expired
    identity = _level(
        "identity",
        "verified" if identity_ok else
        ("expired" if user.get("verified") and identity_expired
         else "missing"),
        verified_at=user.get("identity_verified_at"),
        expires_at=(identity_expires.isoformat()
                    if identity_expires else None),
        basis=user.get("identity_method") if identity_ok else None)

    declared = _subdoc(user.get("licence_declared"))
    licence_expires = parse_dt(user.get("licence_expires_at")) \
        or parse_dt(declared.get("declared_expires_at"))
    licence_expired = bool(licence_expires
                           and licence_expires <= now)
    licence_verified = bool(user.get("licence_verified_at")) \
        and not licence_expired
    if licence_verified:
        licence_status = "verified"
    elif licence_expired and (declared or
                              user.get("licence_verified_at")):
        licence_status = "expired"
    elif declared:
        licence_status = "declared"
    else:
        licence_status = "missing"
    licence = _level(
        "licence", licence_status,
        verified_at=user.get("licence_verified_at"),
        expires_at=(licence_expires.isoformat()
                    if licence_expires else None),
        basis=("admin_review" if licence_verified else
               "seller_declared" if declared else None),
        extra={
            "licence_type": declared.get("licence_type"),
            "number_masked": declared.get("number_masked"),
            "country_code": declared.get("country_code"),
        })

    levels = [phone, email, identity, licence]
    # Tier is the highest earned rung (Phase 7 semantics kept: an
    # identity-verified seller without a verified phone still shows
    # the identity tier; the per-level rows show the phone gap).
    # Email is a signal, not a rung.
    if licence_verified:
        tier, tier_level = "licence", 3
    elif identity_ok:
        tier, tier_level = "identity", 2
    elif user.get("phone_verified"):
        tier, tier_level = "contact", 1
    else:
        tier, tier_level = "none", 0
    return {"tier": tier, "tier_level": tier_level, "levels": levels}


# ------------------------------------------- 4. possession challenge

POSSESSION_CODE_TTL_MINUTES = 30
POSSESSION_BADGE_DAYS = 7
POSSESSION_MAX_ATTEMPTS = 5
_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # no 0/O/1/I/L


def new_possession_code() -> str:
    return "".join(secrets.choice(_CODE_ALPHABET) for _ in range(6))


def possession_public_block(listing: dict, now=None):
    """Badge block ONLY while fresh. Expired possession renders as
    nothing — a stale badge would claim a freshness that is gone.
    The basis is stated plainly: a photo the seller submitted
    against a one-time code; the platform did not OCR-verify the
    code inside the photo."""
    now = now or datetime.now(timezone.utc)
    block = _subdoc(_subdoc(listing).get("possession"))
    completed = parse_dt(block.get("completed_at"))
    expires = parse_dt(block.get("badge_expires_at"))
    if not completed or not expires or expires <= now:
        return None
    if not block.get("photo_url"):
        return None
    # OCR hook outcome (backend/possession_ocr.py): verified ONLY
    # when a configured provider read the code and it matched
    # locally. Legacy/no-provider records stay honestly False.
    ocr = block.get("ocr") if isinstance(block.get("ocr"), dict) \
        else {}
    ocr_verified = ocr.get("status") == "matched" \
        and ocr.get("platform_ocr_verified") is True
    return {
        "status": "fresh",
        "photo_url": block["photo_url"],
        "completed_at": completed.isoformat(),
        "badge_expires_at": expires.isoformat(),
        "basis": ("seller_photo_ocr_code_matched" if ocr_verified
                  else "seller_photo_with_one_time_code"),
        "platform_ocr_verified": bool(ocr_verified),
        "ocr_status": ocr.get("status") or "unavailable",
    }


# ---------------------------------------------- 5. transparency gates

# Rates/averages need a real denominator; raw counts are shown as
# counts (they are facts, not estimates) except where a tiny count
# would identify a person — those ride the same gates.
TRANSPARENCY_GATES = {
    "blind_rating_avg": 5,        # revealed blind ratings
    "no_show_rate": 20,           # viewing outcomes
    "verified_seller_share": 20,  # active sellers
    "report_resolution": 10,      # closed reports in window
    "offer_acceptance_rate": 20,  # decided offers
}
TRANSPARENCY_WINDOW_DAYS = 90


def gated_metric(key, value, denominator):
    gate = TRANSPARENCY_GATES[key]
    def _finite_number(v):
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            return False
        try:
            return math.isfinite(float(v))
        except OverflowError:
            return False
    available = _finite_number(denominator) \
        and denominator >= gate and _finite_number(value)
    return {
        "key": key,
        "available": bool(available),
        "value": value if available else None,
        # The denominator itself is withheld below the gate for
        # rate metrics (a 1/2 no-show rate identifies people);
        # the gate size is public so the honesty rule is checkable.
        "sample": denominator if available else None,
        "gate_min_sample": gate,
        "window_days": TRANSPARENCY_WINDOW_DAYS,
    }


def blind_rating_aggregate(rows):
    """(count, avg_or_None) from the transparency $group row.

    An empty market is not one shape: real MongoDB returns no row,
    mongomock returns one row with avg=None/count=0, and revealed
    ratings whose stars are missing/non-numeric group to avg=None
    with a real count. All of those are honest zero/null answers,
    never a float(None) crash and never an invented average; a
    malformed count/avg likewise fails closed to 0/None. A healthy
    numeric average is rounded exactly as before."""
    if not isinstance(rows, (list, tuple)) or not rows \
            or not isinstance(rows[0], dict):
        return 0, None
    raw_count = rows[0].get("count")
    if isinstance(raw_count, bool) \
            or not isinstance(raw_count, (int, float)):
        count = 0
    else:
        try:
            count = int(raw_count) \
                if math.isfinite(float(raw_count)) \
                and raw_count > 0 else 0
        except OverflowError:
            count = 0
    raw_avg = rows[0].get("avg")
    if isinstance(raw_avg, bool) \
            or not isinstance(raw_avg, (int, float)):
        return count, None
    try:
        avg = float(raw_avg)
    except OverflowError:
        return count, None
    return count, round(avg, 2) if math.isfinite(avg) else None


# --------------------------------- 6. minimum offer / seller offers

MIN_OFFER_VISIBILITY = ("public", "hidden")


def validate_min_offer(amount, visibility, *, price=None,
                       listing_mode="standard"):
    """Normalize the seller floor or raise ValueError. Returns
    (amount_or_None, visibility). A floor only makes sense on a
    standard priced listing; barter/rental have their own flows."""
    vis = str(visibility or "public").strip().lower()
    if vis not in MIN_OFFER_VISIBILITY:
        raise ValueError("min_offer_visibility: قيمة غير صالحة")
    if amount is None:
        return None, vis
    if not _finite_positive(amount) or float(amount) > 1e12:
        raise ValueError("min_offer_amount: مبلغ غير صالح")
    amount = round(float(amount), 2)
    if str(listing_mode or "standard") != "standard":
        raise ValueError(
            "min_offer_amount: الحد الأدنى للإعلانات العادية فقط")
    if _finite_positive(price) and amount > float(price):
        raise ValueError(
            "min_offer_amount: الحد الأدنى أعلى من سعر الإعلان")
    return amount, vis


def min_offer_public_block(listing: dict):
    """What buyers may see. A hidden floor reveals nothing — not
    even that one exists — until their offer is auto-rejected."""
    listing = _subdoc(listing)
    amount = listing.get("min_offer_amount")
    if not _finite_positive(amount):
        return None
    if str(listing.get("min_offer_visibility") or "public") != "public":
        return None
    return {"amount": round(float(amount), 2),
            "currency_code": listing.get("currency_code")}


def offer_below_min(listing: dict, amount) -> bool:
    floor = _subdoc(listing).get("min_offer_amount")
    return bool(_finite_positive(floor)
                and _finite_positive(amount)
                and float(amount) < float(floor))


SELLER_OFFER_MAX_RECIPIENTS = 200
SELLER_OFFER_COOLDOWN_DAYS = 7


def validate_seller_offer(amount, discount_percent, *, price):
    """Seller discount offer to interested users: exactly one of a
    final amount / a discount percent, always below the asking
    price (an 'offer' at or above ask is spam dressed as a deal)."""
    if not _finite_positive(price):
        raise ValueError("price: الإعلان بلا سعر معلن")
    price = float(price)
    if (amount is None) == (discount_percent is None):
        raise ValueError(
            "amount: حدّد مبلغ العرض أو نسبة الخصم — واحدًا فقط")
    if discount_percent is not None:
        if not _finite_positive(discount_percent) \
                or float(discount_percent) > 90:
            raise ValueError("discount_percent: نسبة غير صالحة")
        final = round(price * (1 - float(discount_percent) / 100.0), 2)
        pct = round(float(discount_percent), 2)
    else:
        if not _finite_positive(amount) or float(amount) > 1e12:
            raise ValueError("amount: مبلغ غير صالح")
        final = round(float(amount), 2)
        pct = round((1 - final / price) * 100, 2)
    if final <= 0 or final >= price:
        raise ValueError("amount: عرض البائع يجب أن يكون أقل من "
                         "سعر الإعلان")
    return final, pct
