"""Final sweep Phase A: adjacent features (pure logic).

Seven surfaces share this module so create/edit, the endpoints, the
clients and the tests can never disagree:

1. Bundle discount offers — a buyer proposes buying several of ONE
   seller's listings together at a % discount. No money moves on the
   platform (owner model: no payments/escrow/holding ever); accepting
   only records the agreed bundle price for the offline deal.
2. Reserve/hold — a buyer asks, the seller accepts, the listing is
   visibly held until an expiry; then it frees itself.
3. Vacation mode — pause my listings + non-essential notifications
   in one market until a date, then auto-resume exactly what was
   paused (never listings the seller paused by hand).
4. Barter «عندي/أريد بدلًا» — a listing mode declaring what the
   seller has (the listing itself) and what they want in exchange,
   with matching browse (want/have category swap).
5. Item rental per day — a listing type with daily price, min/max
   days and photo-verification terms (condition photos at handover
   and return, confirmed by both parties). Any deposit is declared
   text for the offline deal; the platform holds nothing.
6. Short-video listings + live auction room state — a short-video
   flag over the existing video/story pipeline, and room state
   (live session, pinned message, slow mode) over the existing
   auction WebSocket. Real streaming ingest/playback infrastructure
   is owed and documented; nothing here pretends to stream.
7. Sold-price history — a final price only counts when BOTH parties
   confirm the same number; aggregates display only past an honesty
   gate (enough deals, enough distinct sellers, recent window,
   outlier-trimmed), inside one country.

Country isolation, auth, blocks and rate limits live in the endpoint
layer; nothing here reads the DB.
"""
from __future__ import annotations

import math
import re
import statistics
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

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


def _finite_number(value) -> bool:
    """True for a finite int/float (never bool). A huge JSON int
    (10**400) makes float() raise OverflowError, not ValueError, so
    an unguarded isfinite(float(value)) escapes the endpoints'
    ValueError -> 422 mapping as a 500; treat it as not finite."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    try:
        return math.isfinite(float(value))
    except OverflowError:
        return False


def _finite_positive(value) -> bool:
    return _finite_number(value) and float(value) > 0


def _clean_text(value, lo, hi, field):
    # A list/dict must never stringify into user-visible text
    # ("['hi']" as a room message); non-strings fail closed.
    text = " ".join(value.split()).strip() \
        if isinstance(value, str) else ""
    if len(text) < lo:
        raise ValueError(f"{field}: نص قصير جدًا")
    if len(text) > hi:
        raise ValueError(f"{field}: نص طويل جدًا")
    return text


# ------------------------------------------------------- listing modes

LISTING_MODES = ("standard", "barter", "rental")
CASH_DIFFERENCE = ("none", "pay", "receive", "either")


def normalize_listing_mode(value) -> str:
    mode = str(value or "standard").strip().lower()
    if mode not in LISTING_MODES:
        raise ValueError("listing_mode: قيمة غير صالحة")
    return mode


def validate_barter(raw, *, category, title=""):
    """Normalize the barter block or raise ValueError.

    ``have_*`` is the listing itself (category/title are the source
    of truth); ``want_*`` is what the seller accepts in exchange.
    Category existence is checked by the endpoint layer against the
    taxonomy; here only shape/bounds.
    """
    if not isinstance(raw, dict):
        raise ValueError("barter: يجب تحديد ما تريده بدلًا")
    want_category = str(raw.get("want_category") or "").strip().lower()
    if not re.fullmatch(r"[a-z0-9_]{2,60}", want_category):
        raise ValueError("barter.want_category: اختر فئة ما تريده")
    want_sub = str(raw.get("want_subcategory") or "").strip().lower() \
        or None
    if want_sub and not re.fullmatch(r"[a-z0-9_]{2,80}", want_sub):
        raise ValueError("barter.want_subcategory: قيمة غير صالحة")
    want_text = _clean_text(raw.get("want_text"), 3, 200,
                            "barter.want_text")
    cash = str(raw.get("cash_difference") or "either").strip().lower()
    if cash not in CASH_DIFFERENCE:
        raise ValueError("barter.cash_difference: قيمة غير صالحة")
    estimated = raw.get("estimated_value")
    if estimated is not None:
        if not _finite_positive(estimated) or float(estimated) > 1e12:
            raise ValueError("barter.estimated_value: قيمة غير صالحة")
        estimated = round(float(estimated), 2)
    return {
        "have_category": str(category or "").strip().lower(),
        "have_text": _clean_text(
            raw.get("have_text") or title, 1, 200, "barter.have_text"),
        "want_category": want_category,
        "want_subcategory": want_sub,
        "want_text": want_text,
        "cash_difference": cash,
        "estimated_value": estimated,
    }


def validate_rental_terms(raw, *, price, image_count):
    """Normalize rental terms or raise ValueError.

    The listing ``price`` IS the per-day price (one money field, so
    cards/search never show a second contradictory number). Photo
    verification is a term of the deal: condition photos at handover
    and at return, each confirmed by both parties in the rental
    request flow. ``deposit_amount`` is seller-declared for the
    offline deal only — the platform never holds it.
    """
    if not isinstance(raw, dict):
        raise ValueError("rental_terms: حدّد شروط الإيجار")
    if not _finite_positive(price) or float(price) <= 1 \
            or float(price) > 1e12:
        raise ValueError("price: سعر اليوم يجب أن يكون أكبر من ١")
    min_days = raw.get("min_days", 1)
    max_days = raw.get("max_days", 30)
    for field, val, hi in (("min_days", min_days, 30),
                           ("max_days", max_days, 90)):
        if isinstance(val, bool) or not isinstance(val, int) \
                or not (1 <= val <= hi):
            raise ValueError(f"rental_terms.{field}: قيمة غير صالحة")
    if max_days < min_days:
        raise ValueError("rental_terms.max_days: أقل من الحد الأدنى")
    deposit = raw.get("deposit_amount")
    if deposit is not None:
        if isinstance(deposit, bool) \
                or not isinstance(deposit, (int, float)) \
                or not _finite_number(deposit) \
                or not (0 <= float(deposit) <= 1e12):
            raise ValueError("rental_terms.deposit_amount: قيمة غير صالحة")
        deposit = round(float(deposit), 2)
    min_photos = raw.get("min_condition_photos", 3)
    if isinstance(min_photos, bool) or not isinstance(min_photos, int) \
            or not (1 <= min_photos <= 10):
        raise ValueError(
            "rental_terms.min_condition_photos: قيمة غير صالحة")
    if not isinstance(image_count, int) \
            or isinstance(image_count, bool) \
            or image_count < min_photos:
        raise ValueError(
            "images: إعلان الإيجار يحتاج صور حالة كافية للتحقق "
            f"({min_photos} على الأقل)")
    return {
        "price_per_day": round(float(price), 2),
        "min_days": min_days,
        "max_days": max_days,
        "deposit_amount": deposit,
        "deposit_held_by_platform": False,
        "require_handover_photos": bool(
            raw.get("require_handover_photos", True)),
        "require_return_photos": bool(
            raw.get("require_return_photos", True)),
        "min_condition_photos": min_photos,
        # Seller declares they will check ID in person at handover;
        # the platform never receives or stores identity documents.
        "id_check_at_handover_declared": bool(
            raw.get("id_check_at_handover_declared", False)),
    }


SHORT_VIDEO_MAX_SECONDS = 90


def _valid_poster_url(poster: str) -> bool:
    """Site-relative path or absolute http(s) URL only. A bare
    startswith("/") also admitted "//evil.example/x.jpg" (and the
    backslash form browsers normalise to it) — a protocol-relative
    off-site poster stored on the listing — plus malformed hosts,
    invalid ports and userinfo credentials in absolute URLs."""
    if len(poster) > 2048 or "\\" in poster \
            or any(ord(c) <= 0x20 for c in poster):
        return False
    if poster.startswith("/"):
        return not poster.startswith("//")
    if not poster.startswith(("https://", "http://")):
        return False
    try:
        parts = urlparse(poster)
        return bool(parts.hostname) and not parts.username \
            and not parts.password \
            and (parts.port is None or 1 <= parts.port <= 65535)
    except ValueError:
        return False


def validate_short_video(raw, *, videos):
    """Short-video flag over the existing video pipeline. Duration is
    client-declared (no transcoding probe exists locally); the bound
    is enforced on the declaration and labelled as declared."""
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ValueError("short_video: قيمة غير صالحة")
    if not raw.get("enabled"):
        return None
    if not [v for v in (videos or []) if isinstance(v, str) and v]:
        raise ValueError("short_video: ارفع فيديو قصيرًا أولًا")
    duration = raw.get("duration_seconds")
    if isinstance(duration, bool) \
            or not isinstance(duration, (int, float)) \
            or not _finite_number(duration) \
            or not (1 <= float(duration) <= SHORT_VIDEO_MAX_SECONDS):
        raise ValueError(
            "short_video.duration_seconds: الفيديو القصير حتى "
            f"{SHORT_VIDEO_MAX_SECONDS} ثانية")
    poster = str(raw.get("poster_url") or "").strip() or None
    if poster and not _valid_poster_url(poster):
        raise ValueError("short_video.poster_url: رابط غير صالح")
    return {"enabled": True,
            "duration_seconds": round(float(duration), 1),
            "duration_declared": True,
            "poster_url": poster}


def validate_mode_combination(mode, *, listing_format, post_type,
                              category):
    """Mode × format/post-type law. Barter/rental are offers of a real
    item: never an auction, never a story, never a wanted-request,
    never jobs/services (those have their own contracts)."""
    if mode == "standard":
        return
    if str(listing_format or "standard").strip().lower() != "standard":
        raise ValueError(
            "listing_mode: المقايضة/الإيجار لا يقترن بمزاد أو ستوري")
    if str(post_type or "").strip().lower() == "request":
        raise ValueError(
            "listing_mode: المقايضة/الإيجار عرضٌ لسلعة لا طلب شراء")
    if str(category or "").strip().lower() in ("jobs", "services",
                                               "auctions"):
        raise ValueError(
            "listing_mode: هذه الفئة لا تقبل المقايضة/الإيجار")


# ------------------------------------------------------------ bundle

BUNDLE_MIN_ITEMS = 2
BUNDLE_MAX_ITEMS = 10
BUNDLE_MIN_DISCOUNT = 1
BUNDLE_MAX_DISCOUNT = 90
BUNDLE_STATUSES = ("pending", "countered", "accepted", "rejected",
                   "cancelled", "expired")


def bundle_totals(prices, discount_percent):
    """(subtotal, discount_amount, total) rounded to 2dp. Every item
    must carry a real price — a bundle over unpriced listings would
    invent money."""
    if not isinstance(prices, (list, tuple)) \
            or not (BUNDLE_MIN_ITEMS <= len(prices)
                    <= BUNDLE_MAX_ITEMS):
        raise ValueError("listing_ids: اختر من إعلانين إلى عشرة")
    if any(not _finite_positive(p) or float(p) <= 1
            or float(p) > 1e12 for p in prices):
        raise ValueError(
            "listing_ids: كل إعلان في الحزمة يحتاج سعرًا حقيقيًا")
    pct = discount_percent
    if isinstance(pct, bool) or not isinstance(pct, (int, float)) \
            or not _finite_number(pct) \
            or not (BUNDLE_MIN_DISCOUNT <= float(pct)
                    <= BUNDLE_MAX_DISCOUNT):
        raise ValueError("discount_percent: نسبة غير صالحة (١–٩٠٪)")
    subtotal = round(sum(float(p) for p in prices), 2)
    total = round(subtotal * (100 - float(pct)) / 100, 2)
    return subtotal, round(subtotal - total, 2), total


def bundle_transition(status, action, *, is_buyer, is_seller,
                      expired=False):
    """(new_status, error_code). Buyer proposes/cancels; seller
    accepts/rejects/counters; buyer accepts/rejects a counter."""
    if not isinstance(status, str) or not isinstance(action, str):
        return None, "invalid_transition"
    if expired and status in ("pending", "countered"):
        return None, "expired"
    table = {
        ("pending", "accept"): ("accepted", is_seller),
        ("pending", "reject"): ("rejected", is_seller),
        ("pending", "counter"): ("countered", is_seller),
        ("pending", "cancel"): ("cancelled", is_buyer),
        ("countered", "accept"): ("accepted", is_buyer),
        ("countered", "reject"): ("rejected", is_buyer),
        ("countered", "cancel"): ("cancelled", is_buyer),
    }
    hit = table.get((status, action))
    if not hit:
        return None, "invalid_transition"
    new_status, allowed = hit
    if not allowed:
        return None, "forbidden_role"
    return new_status, None


# -------------------------------------------------------- reservation

RESERVE_MIN_HOURS = 1
RESERVE_MAX_HOURS = 168
RESERVATION_STATUSES = ("requested", "reserved", "rejected",
                        "cancelled", "released", "expired",
                        "completed")


def validate_hold_hours(value) -> int:
    if isinstance(value, bool) or not isinstance(value, int) \
            or not (RESERVE_MIN_HOURS <= value <= RESERVE_MAX_HOURS):
        raise ValueError(
            f"hold_hours: من {RESERVE_MIN_HOURS} إلى "
            f"{RESERVE_MAX_HOURS} ساعة")
    return value


def reservation_transition(status, action, *, is_buyer, is_seller):
    if not isinstance(status, str) or not isinstance(action, str):
        return None, "invalid_transition"
    table = {
        ("requested", "accept"): ("reserved", is_seller),
        ("requested", "reject"): ("rejected", is_seller),
        ("requested", "cancel"): ("cancelled", is_buyer),
        ("reserved", "release"): ("released", is_seller),
        ("reserved", "cancel"): ("cancelled", is_buyer),
        ("reserved", "complete"): ("completed", is_seller),
    }
    hit = table.get((status, action))
    if not hit:
        return None, "invalid_transition"
    new_status, allowed = hit
    if not allowed:
        return None, "forbidden_role"
    return new_status, None


def reservation_public_block(listing, now=None):
    """What everyone may see: that it is held and until when. Never
    who holds it."""
    now = now or datetime.now(timezone.utc)
    res = listing.get("reservation") \
        if isinstance(listing, dict) else None
    if not isinstance(res, dict) or res.get("status") != "reserved":
        return None
    expires = parse_dt(res.get("expires_at"))
    if expires and expires <= now:
        return None
    return {"status": "reserved",
            "expires_at": res.get("expires_at")}


def reservation_active_for(listing, user_id, now=None) -> bool:
    """True when someone ELSE holds an unexpired reservation."""
    now = now or datetime.now(timezone.utc)
    res = listing.get("reservation") \
        if isinstance(listing, dict) else None
    if not isinstance(res, dict) or res.get("status") != "reserved":
        return False
    expires = parse_dt(res.get("expires_at"))
    if expires and expires <= now:
        return False
    return res.get("buyer_id") != user_id


# ------------------------------------------------------------ vacation

VACATION_MAX_DAYS = 90
# Notification types that always pass vacation pause: account
# security and moderation outcomes the seller must not miss.
VACATION_ESSENTIAL_MARKERS = (
    "security", "mfa", "password", "moderation", "appeal",
    "admin", "account_", "verification_expired",
)


def validate_vacation(ends_at, now=None):
    now = now or datetime.now(timezone.utc)
    ends = parse_dt(ends_at)
    if not ends:
        raise ValueError("ends_at: تاريخ غير صحيح")
    if ends <= now + timedelta(hours=1):
        raise ValueError("ends_at: اختر موعد عودة بعد ساعة على الأقل")
    if ends > now + timedelta(days=VACATION_MAX_DAYS):
        raise ValueError(
            f"ends_at: وضع الإجازة {VACATION_MAX_DAYS} يومًا كحد أقصى")
    return ends


def vacation_active(record, now=None) -> bool:
    now = now or datetime.now(timezone.utc)
    if not isinstance(record, dict) or not record.get("active"):
        return False
    ends = parse_dt(record.get("ends_at"))
    return bool(ends and ends > now)


def vacation_suppresses(record, ntype, now=None) -> bool:
    if not vacation_active(record, now):
        return False
    if not record.get("pause_notifications", True):
        return False
    kind = str(ntype or "").lower()
    return not any(marker in kind
                   for marker in VACATION_ESSENTIAL_MARKERS)


# -------------------------------------------------------------- rental

RENTAL_STATUSES = ("requested", "accepted", "rejected", "cancelled",
                   "handover_pending", "active", "return_pending",
                   "completed", "expired")


def rental_days(start_date, end_date):
    """Inclusive day count from ISO dates/datetimes, or ValueError."""
    start, end = parse_dt(start_date), parse_dt(end_date)
    if not start or not end:
        raise ValueError("start_date/end_date: تاريخ غير صحيح")
    days = (end.date() - start.date()).days + 1
    if days < 1:
        raise ValueError("end_date: قبل تاريخ البدء")
    return days, start, end


def rental_quote(terms, days):
    # Stored terms can be malformed (legacy/manual rows): a non-dict
    # terms, junk min/max days or a huge/non-finite price_per_day
    # must be the ValueError 422, never TypeError/OverflowError 500.
    if not isinstance(terms, dict) \
            or isinstance(days, bool) or not isinstance(days, int) \
            or days < 1 \
            or isinstance(terms.get("min_days"), bool) \
            or not isinstance(terms.get("min_days"), int) \
            or isinstance(terms.get("max_days"), bool) \
            or not isinstance(terms.get("max_days"), int) \
            or not (1 <= terms["min_days"] <= 30) \
            or not (terms["min_days"] <= terms["max_days"] <= 90) \
            or not _finite_positive(terms.get("price_per_day")) \
            or float(terms["price_per_day"]) <= 1 \
            or float(terms["price_per_day"]) > 1e12:
        raise ValueError("rental_terms: شروط إيجار غير صالحة")
    if days < terms["min_days"]:
        raise ValueError(
            f"days: الحد الأدنى للإيجار {terms['min_days']} يوم")
    if days > terms["max_days"]:
        raise ValueError(
            f"days: الحد الأقصى للإيجار {terms['max_days']} يوم")
    return round(float(terms["price_per_day"]) * days, 2)


def dates_overlap(a_start, a_end, b_start, b_end) -> bool:
    return a_start.date() <= b_end.date() \
        and b_start.date() <= a_end.date()


def validate_photo_urls(urls, min_count, field="photo_urls"):
    # Same URL law as the short-video poster (_valid_poster_url):
    # a bare startswith("/") also admitted "//evil.example/x.jpg"
    # (and the backslash form browsers normalise to it) — a
    # protocol-relative off-site condition photo — plus absolute
    # URLs with userinfo credentials, invalid ports, malformed
    # hosts or embedded whitespace. A bare string is not a list
    # of URLs either; iterating it would validate single chars.
    if not isinstance(urls, (list, tuple)):
        urls = []
    cleaned = [u.strip() for u in urls
               if isinstance(u, str) and u.strip()]
    cleaned = list(dict.fromkeys(cleaned))
    if len(cleaned) < min_count:
        raise ValueError(
            f"{field}: أرفق {min_count} صور حالة على الأقل")
    if len(cleaned) > 10 or any(
            not _valid_poster_url(u) for u in cleaned):
        raise ValueError(f"{field}: روابط صور غير صالحة")
    return cleaned


# -------------------------------------------------------- auction room

ROOM_SLOW_MODE_MAX = 120
ROOM_MESSAGE_MAX = 300


def validate_room_message(text):
    return _clean_text(text, 1, ROOM_MESSAGE_MAX, "text")


def validate_slow_mode(value) -> int:
    if isinstance(value, bool) or not isinstance(value, int) \
            or not (0 <= value <= ROOM_SLOW_MODE_MAX):
        raise ValueError("slow_mode_seconds: قيمة غير صالحة")
    return value


def room_public_block(listing, presence_count=0):
    # Streaming label comes from the live-infra seam: flag off or
    # any required provider leg missing -> "not_configured",
    # fail-closed (backend/live_infra.py, docs/LIVE-CAMERA-INFRA-AR.md).
    import live_infra as _live
    streaming = _live.public_streaming_label()
    room = listing.get("live_room") \
        if isinstance(listing, dict) else None
    if not isinstance(room, dict):
        return {"status": "idle", "presence_count": presence_count,
                "slow_mode_seconds": 0, "pinned_message": None,
                "title": None, "started_at": None,
                "streaming": streaming}
    return {
        "status": room.get("status") or "idle",
        "title": room.get("title"),
        "started_at": room.get("started_at"),
        "ended_at": room.get("ended_at"),
        "pinned_message": room.get("pinned_message"),
        "slow_mode_seconds": room.get("slow_mode_seconds") or 0,
        "presence_count": presence_count,
        # Honest label: room state/chat/presence are live; camera
        # streaming follows the live-infra seam, never faked.
        "streaming": streaming,
    }


# --------------------------------------------------------- sold prices

SOLD_GATE_MIN_DEALS = 5
SOLD_GATE_MIN_SELLERS = 3
SOLD_GATE_MIN_PAIRS = 3
SOLD_WINDOW_DAYS = 180
# A confirmed price wildly off the asking price is either a data
# error or a wash trade seeding the history; it never enters the
# aggregate (the parties' own record still stands).
SOLD_RATIO_MIN = 0.2
SOLD_RATIO_MAX = 1.5


def deal_price_sane(final_price, asking_price) -> bool:
    if not _finite_positive(final_price) or float(final_price) <= 1 \
            or float(final_price) > 1e12:
        return False
    if _finite_positive(asking_price) and float(asking_price) > 1:
        ratio = float(final_price) / float(asking_price)
        return SOLD_RATIO_MIN <= ratio <= SOLD_RATIO_MAX
    return True


def sold_price_aggregate(deals, now=None):
    """Honesty-gated aggregate over BOTH-confirmed deals, or None.

    ``deals`` rows: final_price, seller_id, buyer_id, confirmed_at,
    asking_price. Gate: >=5 sane deals in 180 days, >=3 distinct
    sellers, >=3 distinct buyer/seller pairs (one pair re-confirming
    the same item shape cannot BE the market). Returns median +
    interquartile range + sample facts; never individual prices.
    """
    now = now or datetime.now(timezone.utc)
    cutoff = now - timedelta(days=SOLD_WINDOW_DAYS)
    sane = []
    for deal in deals if isinstance(deals, (list, tuple)) else []:
        if not isinstance(deal, dict):
            continue
        confirmed = parse_dt(deal.get("confirmed_at"))
        if not confirmed or confirmed < cutoff or confirmed > now:
            continue
        if not deal_price_sane(deal.get("final_price"),
                               deal.get("asking_price")):
            continue
        sane.append(deal)
    def _party(value):
        return value if isinstance(value, (str, int)) \
            and not isinstance(value, bool) and value else None
    sellers = {_party(d.get("seller_id")) for d in sane
               if _party(d.get("seller_id"))}
    pairs = {(_party(d.get("seller_id")), _party(d.get("buyer_id")))
             for d in sane
             if _party(d.get("seller_id"))
             and _party(d.get("buyer_id"))}
    if len(sane) < SOLD_GATE_MIN_DEALS \
            or len(sellers) < SOLD_GATE_MIN_SELLERS \
            or len(pairs) < SOLD_GATE_MIN_PAIRS:
        return None
    prices = sorted(float(d["final_price"]) for d in sane)
    quartiles = statistics.quantiles(prices, n=4, method="inclusive") \
        if len(prices) >= 4 else [prices[0], prices[-1], prices[-1]]
    return {
        "median": round(statistics.median(prices), 2),
        "p25": round(quartiles[0], 2),
        "p75": round(quartiles[2], 2),
        "samples": len(prices),
        "distinct_sellers": len(sellers),
        "window_days": SOLD_WINDOW_DAYS,
        "basis": "both_parties_confirmed",
    }
