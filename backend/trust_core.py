"""Competitor-gap batch 4, slice A: backend trust core (pure logic).

Four surfaces share this module so create/edit, the risk-preview
endpoint, the detail payload and the tests can never disagree:

- Pre-publish risk score: computed ONLY from real, observable
  signals (price vs the comparable sample when the valuation honesty
  gate is met, duplicate/reused photos, a brand-new account in a
  high-value category, contact details inside the description,
  repeated near-identical own listings, a missing mandatory defect
  declaration, an identifier already declared by another seller).
  The API returns the score + stable reason CODES; the per-signal
  weights below are never exposed, so the response cannot be used
  as an evasion recipe. A high score routes the listing to the
  existing moderation queue — it never auto-bans and never silently
  rejects.
- Duplicate-photo fingerprints: dHash (perceptual, via Pillow —
  already a pinned runtime dependency) over fetched image bytes,
  plus a normalized-URL fingerprint that works even when bytes
  cannot be fetched. Fetching itself lives in server.py behind a
  strict host allowlist (SSRF law); this module only hashes bytes
  it is handed.
- Mandatory defect disclosure + identifier fields: which
  category/subcategory pairs must answer the defect question before
  publishing, the structured declaration shape, and IMEI/VIN
  validation + masking. Identifiers are seller-DECLARED, never
  platform-verified; only a masked form + a one-way hash are ever
  stored, so no surface (public, owner, admin) can leak the full
  number.
- Safe-meeting viewings: lifecycle state machine + safety-tips
  payload. No payments anywhere in this flow.

Country isolation, auth, blocks/mutes and rate limits live in the
endpoint layer; nothing here reads the DB.
"""
from __future__ import annotations

import hashlib
import io
import math
import re
from datetime import datetime, timedelta, timezone

# ------------------------------------------------------------ disclosure

# Categories where a buyer cannot judge the item without the seller
# answering the defect question. Vehicles = the vehicle subcategories
# of cars (parts/accessories/plates/rental/services are not a vehicle
# being sold); phones = the device subcategories; electronics = every
# subcategory (a used laptop/TV/appliance hides defects the same way).
VEHICLE_SUBCATEGORIES = {
    "cars_used", "cars_new", "motorcycles", "boats", "trucks",
    "tuk_tuk", "damaged_scrap", "classic_cars", "caravans_trailers",
}
PHONE_DEVICE_SUBCATEGORIES = {"smartphones", "tablets", "smart_watches"}
# The ONLY subcategories exempt inside cars/phones. A missing or
# unknown subcategory fails CLOSED (required): omitting the
# subcategory on a direct API create must not skip the mandatory
# question for what is still a vehicle/device listing.
VEHICLE_EXEMPT_SUBCATEGORIES = {
    "spare_parts", "accessories", "car_services", "plates",
    "car_rental", "tires_batteries",
}
PHONE_EXEMPT_SUBCATEGORIES = {"phone_accessories", "phone_numbers"}

DEFECT_CODES = (
    "accident_damage", "engine_issue", "gearbox_issue",
    "mechanical_issue", "electrical_issue", "body_damage",
    "screen_damage", "battery_issue", "water_damage",
    "repaired_before", "missing_parts", "not_working", "other",
)
MAX_DEFECT_ITEMS = 10
MAX_DEFECT_NOTE = 300

# High-value categories for the new-account risk signal. Category
# only, no price threshold: currencies differ per market (EGP vs
# KWD), so a single money threshold would be dishonest.
HIGH_VALUE_CATEGORIES = {
    "cars", "realestate", "phones", "electronics", "equipment",
    "business",
}
NEW_ACCOUNT_DAYS = 7


def disclosure_required(category, subcategory, post_type=None) -> bool:
    """True when publishing this listing must answer the defect
    question. A «wanted» request post is not selling an item, so it
    never owes a defect declaration."""
    if str(post_type or "").strip().lower() == "request":
        return False
    cat = str(category or "").strip().lower()
    sub = str(subcategory or "").strip().lower()
    if cat == "cars":
        return sub not in VEHICLE_EXEMPT_SUBCATEGORIES
    if cat == "phones":
        return sub not in PHONE_EXEMPT_SUBCATEGORIES
    if cat == "electronics":
        return True
    return False


def validate_defects_declaration(value):
    """Normalize a defects declaration or raise ValueError.

    Shape: {"status": "none_declared"|"has_defects",
            "items": [{"code": <DEFECT_CODES>, "note": str}]}
    ``none_declared`` must carry no items; ``has_defects`` must
    carry at least one. Notes are length-bounded here; contact-info
    masking is applied by the endpoint layer before storage (the
    stored note is what the detail page shows).
    """
    if not isinstance(value, dict):
        raise ValueError("defects_declaration must be an object")
    status = str(value.get("status") or "").strip().lower()
    if status not in ("none_declared", "has_defects"):
        raise ValueError(
            "defects_declaration.status must be none_declared or "
            "has_defects")
    raw_items = value.get("items") or []
    if not isinstance(raw_items, list) or \
            len(raw_items) > MAX_DEFECT_ITEMS:
        raise ValueError("defects_declaration.items is invalid")
    items = []
    seen = set()
    for entry in raw_items:
        if not isinstance(entry, dict):
            raise ValueError("defects_declaration.items is invalid")
        code = str(entry.get("code") or "").strip().lower()
        if code not in DEFECT_CODES:
            raise ValueError(f"unknown defect code: {code or '?'}")
        note = str(entry.get("note") or "").strip()
        if len(note) > MAX_DEFECT_NOTE:
            raise ValueError("defect note too long")
        if code == "other" and not note:
            raise ValueError("defect 'other' needs a note")
        if code in seen:
            continue
        seen.add(code)
        items.append({"code": code, "note": note})
    if status == "none_declared" and items:
        raise ValueError(
            "none_declared cannot carry defect items")
    if status == "has_defects" and not items:
        raise ValueError("has_defects needs at least one defect item")
    return {"status": status, "items": items}


def disclosure_block(listing: dict) -> dict:
    """Public detail block. Declared by the seller, never verified;
    a legacy listing that predates the requirement is labelled
    not_declared (grandfathered, flagged incomplete) instead of
    pretending it answered."""
    required = disclosure_required(
        listing.get("category"), listing.get("subcategory"),
        listing.get("post_type"))
    decl = listing.get("defects_declaration")
    if isinstance(decl, dict) and decl.get("status") in (
            "none_declared", "has_defects"):
        return {
            "required": required,
            "status": decl["status"],
            "items": [
                {"code": i.get("code"), "note": i.get("note") or ""}
                for i in (decl.get("items") or [])
                if isinstance(i, dict)],
            "declared_by_seller": True,
            "verified": False,
            "declared_at": listing.get("defects_declared_at"),
        }
    return {
        "required": required,
        "status": "not_declared" if required else "not_required",
        "items": [],
        "declared_by_seller": False,
        "verified": False,
        "declared_at": None,
    }


# ------------------------------------------------------------ identifiers

_ARABIC_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹",
                               "01234567890123456789")


def _digits_only(value) -> str:
    return re.sub(r"\D", "", str(value or "").translate(_ARABIC_DIGITS))


def _luhn_ok(digits: str) -> bool:
    total = 0
    for i, ch in enumerate(reversed(digits)):
        d = int(ch)
        if i % 2 == 1:
            d *= 2
            if d > 9:
                d -= 9
        total += d
    return total % 10 == 0


def normalize_imei(value):
    """15-digit IMEI with a valid Luhn check digit, or None.

    Format validation only — there is no registry lookup, so a
    valid-format IMEI is still seller-declared, never verified.
    """
    digits = _digits_only(value)
    if len(digits) != 15 or not _luhn_ok(digits):
        return None
    return digits


def mask_imei(digits: str) -> str:
    """First 2 (TAC head) + last 2 visible; the middle never leaves
    the server because it is never stored."""
    return f"{digits[:2]}•••••••••••{digits[-2:]}"


_VIN_RE = re.compile(r"^[A-HJ-NPR-Z0-9]{17}$")


def normalize_vin(value):
    """17-char VIN/chassis (I/O/Q excluded by the VIN alphabet), or
    None. The position-9 check digit is NOT enforced: it is only
    mandatory on North-American VINs, and rejecting Gulf/Egypt
    chassis numbers over it would block honest sellers."""
    text = re.sub(r"[\s\-]", "", str(value or "")).upper()
    text = text.translate(_ARABIC_DIGITS)
    return text if _VIN_RE.match(text) else None


def mask_vin(vin: str) -> str:
    return f"{vin[:3]}•••••••••••{vin[-3:]}"


def identifier_hash(kind: str, normalized: str) -> str:
    """One-way fingerprint for cross-seller duplicate detection.
    Domain-prefixed so the stored value is not a bare hash of the
    number; the full identifier itself is never persisted."""
    return hashlib.sha256(
        f"alhrajplus-{kind}-v1:{normalized}".encode()).hexdigest()


def identifier_record(kind: str, normalized: str) -> dict:
    mask = mask_imei(normalized) if kind == "imei" \
        else mask_vin(normalized)
    return {
        "masked": mask,
        "hash": identifier_hash(kind, normalized),
        "source": "seller_declared",
        "verified": False,
    }


def public_identifiers(listing: dict) -> dict:
    """Detail-page identifier block: masked forms only, labelled
    seller-declared / not verified. Legacy rows may still carry a
    full VIN inside custom_fields — the endpoint layer masks that
    before this block is attached; here we only read the stored
    identifier records."""
    stored = listing.get("identifiers") or {}
    out = {}
    for kind in ("imei", "vin"):
        rec = stored.get(kind)
        if isinstance(rec, dict) and rec.get("masked"):
            out[kind] = {
                "masked": rec["masked"],
                "source": "seller_declared",
                "verified": False,
            }
    return out


# ------------------------------------------------------------ photo hashes

# A 3 MB compressed file can still declare gigantic dimensions
# (decompression bomb): refuse to decode beyond this pixel budget —
# a listing photo never needs more for a 9x8 fingerprint.
MAX_HASH_PIXELS = 25_000_000


def _gray_pixels(data: bytes, size):
    try:
        from PIL import Image
        with Image.open(io.BytesIO(data)) as img:
            width, height = img.size
            if width <= 0 or height <= 0 or \
                    width * height > MAX_HASH_PIXELS:
                return None
            # draft() lets JPEG/PNG decoders downscale while
            # decoding instead of materialising the full frame.
            img.draft("L", size)
            gray = img.convert("L").resize(size)
            return list(gray.tobytes())
    except Exception:
        return None


def _degenerate(bits: int) -> bool:
    """Near-uniform images (solid colour, blank/white product shot,
    monotonic gradient) hash to all-0/all-1 shapes that collide
    with EVERY other near-uniform photo at distance ~0. Such a
    fingerprint carries no identity, so it must never accuse a
    seller of reusing another seller's photo."""
    ones = bin(bits).count("1")
    return ones <= 3 or ones >= 61


def dhash_bytes(data: bytes):
    """64-bit difference hash (9x8 grayscale) as 16 hex chars, or
    None when the bytes are not a decodable image (or the image is
    near-uniform — see _degenerate). Pillow is a pinned runtime
    dependency (requirements.txt)."""
    pixels = _gray_pixels(data, (9, 8))
    if pixels is None or len(pixels) != 72:
        return None
    bits = 0
    for row in range(8):
        base = row * 9
        for col in range(8):
            bits = (bits << 1) | (
                1 if pixels[base + col] > pixels[base + col + 1]
                else 0)
    return None if _degenerate(bits) else f"{bits:016x}"


def ahash_bytes(data: bytes):
    """64-bit average hash (8x8) as 16 hex chars, or None."""
    pixels = _gray_pixels(data, (8, 8))
    if pixels is None or len(pixels) != 64:
        return None
    avg = sum(pixels) / len(pixels) if pixels else 0
    bits = 0
    for p in pixels:
        bits = (bits << 1) | (1 if p > avg else 0)
    return None if _degenerate(bits) else f"{bits:016x}"


def hamming_hex(a, b):
    """Bit distance between two equal-length hex hashes, or None."""
    if not a or not b or len(a) != len(b):
        return None
    try:
        return bin(int(a, 16) ^ int(b, 16)).count("1")
    except ValueError:
        return None


# Near-duplicate threshold: recompression/resize of the same photo
# lands within a few bits; unrelated photos sit near 32.
NEAR_DUPLICATE_MAX_DISTANCE = 6


def hash_bands(dhash: str) -> list:
    """LSH band keys for candidate lookup: 8 bands x 8 bits. Two
    hashes within distance <=7 always share at least one whole band
    (pigeonhole), so an indexed band query finds every near
    duplicate candidate without scanning the collection; exact
    Hamming distance then decides."""
    if not dhash or len(dhash) != 16:
        return []
    value = int(dhash, 16)
    return [f"{i}:{(value >> (8 * i)) & 0xFF:02x}" for i in range(8)]


def url_fingerprint(url) -> str:
    """Normalized-URL fingerprint: the same media URL reused by a
    different seller is a duplicate signal even when image bytes
    cannot be fetched (non-allowlisted host). Query string dropped
    (CDN transform params do not change which photo it is — the
    path identifies the asset)."""
    text = str(url or "").strip()
    text = text.split("?", 1)[0].split("#", 1)[0].rstrip("/")
    return hashlib.sha256(text.encode()).hexdigest()


# ------------------------------------------------------------ risk score

# Internal weights — never returned by the API (reason codes only).
_RISK_WEIGHTS = {
    "price_far_below_market": 35,
    "price_below_market": 20,
    "duplicate_photo_other_seller": 45,
    "duplicate_identifier_other_seller": 50,
    "new_account_high_value": 20,
    "contact_in_description": 15,
    "repeated_identical_listings": 20,
    "missing_defect_disclosure": 15,
    "reused_photo_within_listing": 10,
}
RISK_HIGH_THRESHOLD = 60
RISK_MEDIUM_THRESHOLD = 35
# Price vs comparable median: at/under 55% is the classic bait
# shape; 55-75% is suspicious-but-plausible (urgent sale).
PRICE_FAR_BELOW_RATIO = 0.55
PRICE_BELOW_RATIO = 0.75
# Detail-badge warning styling threshold (extreme discount).
PRICE_WARNING_RATIO = 0.60


def risk_level(score: int) -> str:
    if score >= RISK_HIGH_THRESHOLD:
        return "high"
    if score >= RISK_MEDIUM_THRESHOLD:
        return "medium"
    return "low"


def compute_risk(signals: dict) -> dict:
    """Score + reason codes from observed signals.

    ``signals`` keys (all optional, absent = not observed):
    price_ratio (price/median, only when the sample gate was met),
    duplicate_photo_other_seller (bool),
    duplicate_identifier_other_seller (bool),
    new_account_high_value (bool), contact_in_description (bool),
    repeated_identical_count (int, own near-identical listings),
    missing_defect_disclosure (bool),
    reused_photo_within_listing (bool).
    """
    reasons = []

    def add(code):
        reasons.append({"code": code})

    ratio = signals.get("price_ratio")
    try:
        ratio_ok = isinstance(ratio, (int, float)) \
            and not isinstance(ratio, bool) \
            and math.isfinite(ratio) and ratio > 0
    except OverflowError:
        # Huge stored JSON int (10**400): isfinite() itself raises
        # OverflowError converting int -> float. Treat as unobserved.
        ratio_ok = False
    if ratio_ok:
        if ratio <= PRICE_FAR_BELOW_RATIO:
            add("price_far_below_market")
        elif ratio <= PRICE_BELOW_RATIO:
            add("price_below_market")
    if signals.get("duplicate_photo_other_seller"):
        add("duplicate_photo_other_seller")
    if signals.get("duplicate_identifier_other_seller"):
        add("duplicate_identifier_other_seller")
    if signals.get("new_account_high_value"):
        add("new_account_high_value")
    if signals.get("contact_in_description"):
        add("contact_in_description")
    repeated = signals.get("repeated_identical_count") or 0
    if isinstance(repeated, (int, float)) \
            and not isinstance(repeated, bool) and repeated >= 2:
        add("repeated_identical_listings")
    if signals.get("missing_defect_disclosure"):
        add("missing_defect_disclosure")
    if signals.get("reused_photo_within_listing"):
        add("reused_photo_within_listing")
    score = min(100, sum(_RISK_WEIGHTS[r["code"]] for r in reasons))
    return {
        "score": score,
        "level": risk_level(score),
        "reasons": reasons,
        "routes_to_review": score >= RISK_HIGH_THRESHOLD,
    }


def price_percentile_block(price, comparable_prices, scope,
                           computed_at=None):
    """«أقل X% من مشابهات مدينتك» block, or None below the honesty
    gate (same 8-sample gate as valuation/price-position).

    cheaper_than_pct = share of comparables priced HIGHER than this
    listing; below_median_pct = how far under the comparable median
    the price sits (0 when at/above median). Both are computed from
    the real sample; samples + scope + computed_at ride along so
    the UI can label exactly what was compared, and ``warning``
    marks the extreme-discount shape for warning styling.
    """
    from price_position import compute_price_position
    try:
        price = float(price)
    except (TypeError, ValueError, OverflowError):
        # OverflowError: huge stored JSON int (10**400) price.
        return None
    if not math.isfinite(price) or price <= 0:
        return None
    position = compute_price_position(
        price, list(comparable_prices or []), scope)
    if position is None:
        return None
    median = position["median"]
    below_median = 0.0
    if median > 0 and price < median:
        below_median = round(100.0 * (median - price) / median, 1)
    return {
        "percentile": position["percentile"],
        "cheaper_than_pct": round(100.0 - position["percentile"], 1),
        "below_median_pct": below_median,
        "median": median,
        "samples": position["samples"],
        "scope": scope,
        "warning": bool(median > 0
                        and price / median <= PRICE_WARNING_RATIO),
        "computed_at": computed_at,
    }


# ------------------------------------------------------------ viewings

VIEWING_STATUSES = (
    "proposed", "accepted", "declined", "cancelled", "expired",
    "completed", "no_show_reported",
)
# Anti-spam caps (per proposer, per market).
VIEWING_DAILY_PROPOSAL_CAP = 10
VIEWING_PENDING_PER_LISTING_CAP = 1
VIEWING_MIN_LEAD = timedelta(minutes=30)
VIEWING_MAX_LEAD = timedelta(days=30)
# Reminder thresholds before the appointment (hours), each sent at
# most once per party via dedupe keys + sent flags.
VIEWING_REMINDER_HOURS = (24, 2)
# No-show can be reported from the appointment time until this long
# after it (memory is fresh; ancient grievances are not evidence).
NO_SHOW_REPORT_WINDOW = timedelta(days=7)


def viewing_transition(status, action, *, is_proposer,
                       now, proposed_at):
    """Pure lifecycle guard. Returns (new_status, error_code).

    accept/decline: only the counterparty, only while proposed and
    before the proposed time. cancel: either party while proposed
    or accepted and before the time (after it, the honest paths are
    complete/no-show). complete: either party after the time, from
    accepted. report_no_show: either party after the time, from
    accepted, inside the report window.
    """
    if action in ("accept", "decline"):
        if is_proposer:
            return None, "proposer_cannot_respond"
        if status != "proposed":
            return None, "not_proposed"
        if now >= proposed_at:
            return None, "already_passed"
        return ("accepted" if action == "accept" else "declined"), None
    if action == "cancel":
        if status not in ("proposed", "accepted"):
            return None, "not_cancellable"
        if now >= proposed_at:
            return None, "already_passed"
        return "cancelled", None
    if action == "complete":
        if status != "accepted":
            return None, "not_accepted"
        if now < proposed_at:
            return None, "not_yet_due"
        return "completed", None
    if action == "report_no_show":
        # "completed" is unilateral (either party may mark it), so
        # the party who never showed could otherwise complete first
        # and permanently block the other's no-show report. The
        # report therefore stays open from completed too, inside
        # the same window; it flips the status to no_show_reported.
        if status not in ("accepted", "completed"):
            return None, "not_accepted"
        if now < proposed_at:
            return None, "not_yet_due"
        if now > proposed_at + NO_SHOW_REPORT_WINDOW:
            return None, "report_window_closed"
        return "no_show_reported", None
    return None, "unknown_action"


def safety_tips_payload(country_code: str) -> dict:
    """Safe-meeting tips referencing the existing /safety page.
    Stable tip codes so clients localize; Arabic source strings
    ship alongside for the current clients."""
    tips = [
        ("meet_public_place",
         "قابل الطرف الآخر في مكان عام ومضاء، ويفضل نهارًا"),
        ("bring_companion",
         "اصطحب شخصًا معك خاصة عند معاينة سيارة أو سلعة غالية"),
        ("inspect_before_paying",
         "عاين السلعة وجرّبها جيدًا قبل دفع أي مبلغ"),
        ("no_advance_transfer",
         "لا تحوّل عربونًا أو أي مبلغ لشخص لا تعرفه أبدًا، مهما كان السبب"),
        ("pay_at_public_meeting",
         "ادفع فقط عند المقابلة في مكان عام بعد معاينة السلعة"),
        ("platform_intermediary",
         "المنصة وسيط لربط الطرفين فقط وليست طرفًا في البيع ولا تستلم أموال الصفقات ولا تتحمّل مسؤولية الصفقات بين المستخدمين"),
        ("keep_chat_in_app",
         "أبقِ التواصل داخل المنصة حتى تتم المعاينة"),
        ("verify_documents",
         "تحقق من أوراق السلعة (استمارة/فاتورة) ومطابقتها للبائع"),
        ("share_meeting_details",
         "أخبر شخصًا تثق به بمكان وموعد المقابلة"),
        ("trust_your_instinct",
         "إذا شعرت بعدم الارتياح، ألغِ المقابلة وبلّغ من المنصة"),
    ]
    import safety_copy as _safety_copy
    return {
        "country_code": country_code,
        "safety_url": "/safety",
        "tips": [{"code": code, "text_ar": text}
                 for code, text in tips],
        # Task B: canonical intermediary / no-deposit / public-
        # meeting legal notice on every safety-tips surface.
        "notice": _safety_copy.notice_payload("ar"),
        "legal_ar": _safety_copy.LEGAL["ar"],
        "legal_en": _safety_copy.LEGAL["en"],
    }


def parse_dt(value):
    """ISO string/datetime -> aware UTC datetime or None."""
    if isinstance(value, datetime):
        dt = value
    elif isinstance(value, str) and value.strip():
        try:
            dt = datetime.fromisoformat(
                value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)
