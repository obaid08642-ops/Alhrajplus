"""S32b free growth (U-082/U-083): pure logic, no I/O.

Four surfaces, all completely free (no payment, no subscription,
referral coins untouched):

1. Card decision stats — views / favorites / listing age / seller
   response time. Every number is a stored counter or a measured
   median; a missing counter is None (never an invented 0) and the
   response time only surfaces with >= 3 measured first replies
   (same honesty gate as decision_numbers.MIN_RESPONSE_SAMPLES),
   always carrying its sample size.
2. Free showroom/agency entities — validation + role rules for a
   member entity page. No plan/subscription fields exist by design.
3. Free / giveaway / reuse section — an intentional zero price is
   labelled (price_mode=free + giveaway block), never confused with
   the legacy symbolic price. Anti-abuse: giver no-resale pledge,
   claim pledge, caps, and a same-title relist block for recipients.
4. Expanded safe-meeting points — suggested public place TYPES with
   per-type tips. Nothing here is a verified location and nothing
   claims protection: the payload says so explicitly.
"""
from __future__ import annotations

import math
import re
from datetime import datetime, timezone

# ---------------------------------------------------------------- card stats
MIN_RESPONSE_SAMPLES = 3  # mirrors decision_numbers


def _count(value):
    """Stored counter -> int, or None when absent/malformed.

    A legacy row without the counter must render nothing, not a
    fabricated 0; a real stored 0 stays 0."""
    if isinstance(value, bool) or value is None:
        return None
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(n) or n < 0:
        return None
    return int(n)


def _parse_dt(raw):
    if isinstance(raw, datetime):
        dt = raw
    elif isinstance(raw, str) and raw.strip():
        try:
            dt = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def response_bucket(median_minutes):
    m = _count(median_minutes) if not isinstance(
        median_minutes, float) else median_minutes
    if m is None or (isinstance(m, float) and not math.isfinite(m)) or m < 0:
        return None
    return ("within_hour" if m <= 60 else
            "same_day" if m <= 12 * 60 else
            "within_day" if m <= 24 * 60 else "slower")


def card_decision_stats(listing, response=None, now=None) -> dict:
    """{views, favorites, age_days, response:{median_minutes,bucket,
    samples}|None} — each field independently honest/absent.

    ``response`` is (median_minutes, samples) from the measured
    first-reply scan, or a summary dict; below the sample gate the
    answer is None, never a guess."""
    row = listing if isinstance(listing, dict) else {}
    now = now or datetime.now(timezone.utc)
    created = _parse_dt(row.get("created_at"))
    age_days = None
    if created is not None and created <= now:
        age_days = int((now - created).total_seconds() // 86400)
    resp = None
    median = samples = None
    if isinstance(response, dict):
        median, samples = response.get("median_minutes"), response.get("samples")
    elif isinstance(response, (list, tuple)) and len(response) == 2:
        median, samples = response
    samples_i = _count(samples)
    bucket = response_bucket(median)
    if bucket and samples_i is not None and samples_i >= MIN_RESPONSE_SAMPLES:
        resp = {"median_minutes": round(float(median), 1),
                "bucket": bucket, "samples": samples_i}
    return {"views": _count(row.get("views")),
            "favorites": _count(row.get("favorites")),
            "age_days": age_days,
            "response": resp}


def has_card_stats(stats) -> bool:
    return bool(isinstance(stats, dict) and any(
        stats.get(k) is not None
        for k in ("views", "favorites", "age_days", "response")))


# ---------------------------------------------------------------- entities
ENTITY_KINDS = ("showroom", "agency", "store")
ENTITY_ROLES = ("owner", "manager", "member")
ENTITY_MAX_PER_USER = 3        # per country, anti-spam
ENTITY_MAX_MEMBERS = 50
ENTITY_CATEGORIES_MAX = 8
# Fields that must never appear on an entity: it is free, forever.
ENTITY_FORBIDDEN_FIELDS = ("plan", "subscription", "price", "fee",
                           "billing", "paid_until", "trial")


def validate_entity(raw, *, category_keys) -> dict:
    """Normalized entity fields or ValueError(code)."""
    if not isinstance(raw, dict):
        raise ValueError("entity_invalid")
    for field in ENTITY_FORBIDDEN_FIELDS:
        if raw.get(field) not in (None, "", False):
            raise ValueError("entity_free_only")
    kind = str(raw.get("kind") or "").strip().lower()
    if kind not in ENTITY_KINDS:
        raise ValueError("entity_kind_invalid")
    name = " ".join(str(raw.get("name") or "").split())[:100]
    if len(name) < 3:
        raise ValueError("entity_name_required")
    description = str(raw.get("description") or "").strip()[:1000]
    city = " ".join(str(raw.get("city") or "").split())[:80]
    cats = []
    for c in raw.get("categories") or []:
        key = str(c or "").strip().lower()
        if key and key not in cats:
            if category_keys and key not in category_keys:
                raise ValueError("entity_category_invalid")
            cats.append(key)
    if len(cats) > ENTITY_CATEGORIES_MAX:
        raise ValueError("entity_categories_too_many")
    return {"kind": kind, "name": name, "description": description,
            "city": city or None, "categories": cats}


def entity_can(role, action) -> bool:
    """Role matrix. Owner: everything. Manager: edit + invite/remove
    members + attach. Member: attach own listings + leave."""
    matrix = {
        "owner": {"edit", "invite", "remove_member", "set_role",
                  "attach", "audit", "delete"},
        "manager": {"edit", "invite", "remove_member", "attach", "audit"},
        "member": {"attach"},
    }
    return action in matrix.get(role or "", set())


def entity_public_view(row, *, member_count=0, listing_count=0) -> dict:
    row = row if isinstance(row, dict) else {}
    return {
        "id": row.get("id"), "slug": row.get("slug"),
        "kind": row.get("kind"), "name": row.get("name"),
        "description": row.get("description") or "",
        "city": row.get("city"), "categories": row.get("categories") or [],
        "country_code": row.get("country_code"),
        "owner_id": row.get("owner_id"),
        "status": row.get("status") or "active",
        "member_count": member_count, "listing_count": listing_count,
        "created_at": row.get("created_at"),
        # Explicit, machine-readable: no subscription/payment exists.
        "free": True, "subscription": None,
    }


# ---------------------------------------------------------------- giveaway
GIVEAWAY_KINDS = ("giveaway", "reuse", "donation")
GIVEAWAY_CONDITIONS = ("new", "like_new", "good", "used", "needs_repair")
# Categories where a zero-price giveaway is not a thing: jobs/services
# are work, real estate / cars carry transfer law, auctions bid.
GIVEAWAY_BLOCKED_CATEGORIES = ("jobs", "services", "realestate",
                               "cars", "auctions", "tickets_events",
                               "livestock", "food")
GIVEAWAY_MAX_ACTIVE_PER_USER = 10   # per country
GIVEAWAY_MAX_CLAIMS_PER_MONTH = 3   # accepted claims, anti-hoarding
GIVEAWAY_RELIST_BLOCK_DAYS = 90

# Money-demand phrasing inside a "free" listing = bait. Deliberately
# narrow (explicit demand), so honest descriptions pass.
_MONEY_DEMAND_RE = re.compile(
    r"(مقابل\s*(مبلغ|فلوس|مال|رسوم)|ادفع|حوّل\s*لي|حول\s*لي|"
    r"سعر\s*البيع|للبيع\s*بـ|pay\s+me|send\s+money|for\s+sale\s+for)",
    re.IGNORECASE)


def validate_giveaway(raw, *, category, title="", description="") -> dict:
    """Normalized giveaway block or ValueError(code).

    The giver must pledge no-resale terms for the recipient and the
    price is forced to an intentional, labelled zero by the caller
    (price_mode=free)."""
    if not isinstance(raw, dict):
        raise ValueError("giveaway_invalid")
    if str(category or "").strip().lower() in GIVEAWAY_BLOCKED_CATEGORIES:
        raise ValueError("giveaway_category_not_allowed")
    kind = str(raw.get("kind") or "giveaway").strip().lower()
    if kind not in GIVEAWAY_KINDS:
        raise ValueError("giveaway_kind_invalid")
    condition = str(raw.get("condition") or "").strip().lower()
    if condition not in GIVEAWAY_CONDITIONS:
        raise ValueError("giveaway_condition_required")
    if raw.get("no_resale_pledge") is not True:
        raise ValueError("giveaway_pledge_required")
    if _MONEY_DEMAND_RE.search(f"{title}\n{description}"):
        raise ValueError("giveaway_money_demand")
    return {"kind": kind, "condition": condition,
            "pickup_only": raw.get("pickup_only") is not False,
            "no_resale_pledge": True,
            "state": "available"}


def giveaway_public_block(listing):
    """Labelled intentional-zero block for cards/detail, or None.

    Only a stored giveaway block (or price_mode=free) earns the
    label; a legacy missing/symbolic price never does."""
    row = listing if isinstance(listing, dict) else {}
    block = row.get("giveaway")
    if isinstance(block, dict) and block.get("kind") in GIVEAWAY_KINDS:
        return {"kind": block["kind"],
                "condition": block.get("condition"),
                "pickup_only": block.get("pickup_only") is not False,
                "state": block.get("state") or "available",
                "intentional_zero_price": True}
    cf = row.get("custom_fields") if isinstance(
        row.get("custom_fields"), dict) else {}
    if str(cf.get("price_mode") or "").strip().lower() == "free":
        return {"kind": "giveaway", "condition": None,
                "pickup_only": True, "state": "available",
                "intentional_zero_price": True}
    return None


def normalize_title(text) -> str:
    s = re.sub(r"[ً-ٰٟـ]", "", str(text or ""))
    s = s.translate(str.maketrans("أإآٱىة", "اااايه"))
    s = re.sub(r"[^\w؀-ۿ]+", " ", s.lower())
    return " ".join(s.split())


def relist_blocked(new_title, claimed_titles) -> bool:
    """Recipient re-listing the claimed item (same normalized title)
    for money inside the block window is refused at create time."""
    target = normalize_title(new_title)
    if not target:
        return False
    return any(normalize_title(t) == target for t in claimed_titles or [])


# ---------------------------------------------------------------- meeting points
# Suggested public place TYPES only. We hold no verified directory of
# specific places and claim no protection/guarantee for any of them;
# the disclaimer rides every payload in both languages.
MEETING_POINT_TYPES = [
    ("mall_entrance", "مدخل مول أو مركز تجاري",
     "Mall / shopping-centre entrance",
     "مكان عام مضاء وبه حركة ناس — تحقق من مواعيد العمل بنفسك",
     "Public, lit, busy — check opening hours yourself"),
    ("metro_station", "محطة مترو أو قطار",
     "Metro / train station",
     "عند المدخل الرئيسي في وقت نشط، لا في موقف فارغ",
     "At the main entrance at a busy time, not an empty car park"),
    ("bank_branch_area", "أمام فرع بنك في وقت العمل",
     "In front of a bank branch during working hours",
     "منطقة عامة مراقبة عادة — لا تدخل ولا تشارك بياناتك البنكية",
     "Usually a watched public area — never share bank details"),
    ("university_gate", "بوابة جامعة أو مدرسة",
     "University / school gate",
     "عند البوابة الخارجية فقط وفي وقت الدوام",
     "Outside the gate only, during working hours"),
    ("hospital_entrance", "مدخل مستشفى",
     "Hospital entrance",
     "منطقة استقبال عامة تعمل غالبًا على مدار الساعة",
     "Public reception area, often open around the clock"),
    ("fuel_station", "محطة وقود على طريق رئيسي",
     "Fuel station on a main road",
     "مناسبة لمعاينة سيارة في مكان مضاء وبه عاملون",
     "Good for inspecting a car somewhere lit and staffed"),
    ("police_station_front", "أمام مركز شرطة",
     "In front of a police station",
     "مكان عام — وجوده لا يعني أن المنصة أو الشرطة تحمي الصفقة",
     "A public place — its presence does not mean the platform or "
     "the police protect the deal"),
    ("public_park_gate", "بوابة حديقة عامة نهارًا",
     "Public park gate in daytime",
     "نهارًا فقط وعند بوابة بها حركة، لا داخل مكان منعزل",
     "Daytime only, at a busy gate — never somewhere isolated"),
]

MEETING_DISCLAIMER_AR = (
    "هذه أنواع أماكن عامة مقترحة فقط، ليست أماكن موثقة من المنصة "
    "ولا تضمن المنصة حماية أو سلامة أي لقاء أو صفقة. تحقق بنفسك من "
    "المكان ومواعيده، وقابل في مكان عام مضاء واصطحب شخصًا معك.")
MEETING_DISCLAIMER_EN = (
    "These are suggested public place types only — not places "
    "verified by the platform, and the platform guarantees no "
    "protection or safety for any meeting or deal. Check the place "
    "and its hours yourself, meet somewhere public and lit, and "
    "bring someone with you.")


def meeting_points_payload(country_code) -> dict:
    return {
        "country_code": country_code,
        "points": [{"code": code, "label_ar": ar, "label_en": en,
                    "tip_ar": tip_ar, "tip_en": tip_en}
                   for code, ar, en, tip_ar, tip_en
                   in MEETING_POINT_TYPES],
        "verified_places": False,
        "protection_claim": False,
        "disclaimer_ar": MEETING_DISCLAIMER_AR,
        "disclaimer_en": MEETING_DISCLAIMER_EN,
        "safety_url": "/safety",
    }
