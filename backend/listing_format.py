"""Phase 3 slice 3G: listing format contract (standard | auction | story).

Format is a *posting format over a real category*, not a category of its
own (design §9.4): an auction car is category=cars +
listing_format=auction; a story is a real category + listing_format=story
+ a required video. Legacy listings keep working through dual-read:
category="auctions" or custom_fields.is_auction/is_story still resolve to
the format, and auction queries match all three shapes.

Closure-audit hardening (D1/D2/D10-D14):
- auction *terms* (starting/reserve/buy-now/min-increment/duration/end)
  freeze once any bid exists, and on ended/sold auctions; non-term edits
  (title/description/photos) stay allowed. ``auction_terms_changed`` +
  ``auction_terms_frozen`` are the pure checks server.py enforces (409)
  on every edit path, including price-only edits and edit-draft publish
  (which funnels through update_listing).
- an omitted/unchanged duration on edit preserves the stored end; only
  an explicit duration/end change re-derives it.
- money caps + NaN/Inf rejection; system auction keys are never
  client-writable on standard/story listings and are stripped there
  (including auction->standard conversion).
- category="auctions" with an explicit non-auction format is a
  contradiction (server rejects 422); discovery clauses never match an
  explicit-standard/story listing through the legacy shapes.

Pure functions only — server.py owns HTTP/DB. Validation returns Arabic
error strings ready for a 422 detail, mirroring taxonomy_validation.
"""
from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Optional

FORMATS = ("standard", "auction", "story")
AUCTION_DURATIONS = {"1_days": 1, "3_days": 3, "5_days": 5, "7_days": 7}
DEFAULT_AUCTION_DURATION = "7_days"  # existing product default, kept
MAX_AUCTION_DAYS = 7
# Money caps (D10): starting/reserve/buy-now share the listing price
# ceiling; min_increment may not exceed the starting bid (a single step
# larger than the whole opening price is never sane) nor 1e9.
MAX_AUCTION_MONEY = 1_000_000_000_000
MAX_MIN_INCREMENT = 1_000_000_000
# Auction-owned custom_fields keys. On standard/story listings every one
# is stripped (stale draft/conversion residue must not resurrect auction
# behaviour or fake a current_bid); ``current_bid`` is server-owned even
# on auctions (the bids collection is the source of truth).
AUCTION_CUSTOM_FIELD_KEYS = {
    "starting_bid", "reserve_price", "buy_now_price", "min_increment",
    "bid_increment", "auction_duration", "end_date", "end_time",
    "auction_end_at", "current_bid", "is_auction",
}
AUCTION_TERM_KEYS = (
    "starting_bid", "reserve_price", "buy_now_price", "min_increment",
    "auction_duration", "auction_end_at",
)
AUCTION_FREEZE_MESSAGE = (
    "لا يمكن تغيير شروط المزاد (سعر البداية/الاحتياطي/الشراء الفوري/"
    "أقل زيادة/المدة) بعد وجود مزايدات أو انتهاء المزاد")


def _cf_dict(value) -> dict:
    """custom_fields as a dict, whatever shape was stored."""
    return value if isinstance(value, dict) else {}


def resolve_format(listing_format=None, category=None,
                   custom_fields=None) -> str:
    """Explicit format wins; legacy flags/category dual-read after it."""
    fmt = str(listing_format or "").strip().lower()
    if fmt in FORMATS:
        return fmt
    cf = _cf_dict(custom_fields)
    if cf.get("is_story"):
        return "story"
    if cf.get("is_auction") or category == "auctions":
        return "auction"
    return "standard"


def is_auction_listing(listing: dict) -> bool:
    return resolve_format(listing.get("listing_format"),
                          listing.get("category"),
                          listing.get("custom_fields")) == "auction"


def format_category_contradiction(listing_format, category) -> bool:
    """D12: category=auctions is the legacy auction shape; pairing it
    with an explicit standard/story format is contradictory — the seller
    must pick a real host category to convert, or keep the auction."""
    fmt = str(listing_format or "").strip().lower()
    return category == "auctions" and fmt in ("standard", "story")


def auction_match_clause() -> dict:
    """Mongo clause matching every auction shape (new format + legacy).

    D12: an explicit standard/story format wins over the legacy shapes,
    so a converted listing never reappears in auction discovery through
    a stale category/flag."""
    not_explicit_other = {"listing_format": {"$nin": ["standard", "story"]}}
    return {"$or": [
        {"listing_format": "auction"},
        {"category": "auctions", **not_explicit_other},
        {"custom_fields.is_auction": True, **not_explicit_other},
    ]}


def story_match_clause() -> dict:
    """Mongo clause matching every story shape (new format + legacy).

    D13 dual-read: there is currently no story feed/discovery query in
    server.py (stories surface through normal listing discovery), so
    this helper is the scheduled wiring point — any future story feed
    MUST use it instead of matching ``is_story`` alone, so an explicit
    standard/auction conversion is never resurrected as a story."""
    return {"$or": [
        {"listing_format": "story"},
        {"custom_fields.is_story": True,
         "listing_format": {"$nin": ["standard", "auction"]}},
    ]}


def suggested_min_increment(starting_bid: float) -> float:
    """1% of the starting bid, at least 1 — the clients' long-standing
    hint, now also the server default when none is supplied."""
    start = _num(starting_bid)
    if start is None or start <= 0:
        return 1.0
    return max(1.0, round(start * 0.01))


def _num(value) -> Optional[float]:
    """Finite number or None. NaN/Inf (incl. "nan"/"inf" strings, which
    float() happily parses) are rejected everywhere numeric (D10)."""
    if isinstance(value, bool) or value is None or value == "":
        return None
    try:
        num = float(value)
    except (TypeError, ValueError, OverflowError):
        # OverflowError: a huge int from JSON (e.g. 10**400 in
        # custom_fields) is finite as an int but too large for float;
        # it must read as an invalid number (422), not crash (500).
        return None
    return num if math.isfinite(num) else None


def _parse_dt(raw) -> Optional[datetime]:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _canonical_duration(raw) -> str:
    duration = str(raw).strip().lower() if raw else ""
    # Legacy Arabic / spaced spellings from old clients.
    return {"3 أيام": "3_days", "5 أيام": "5_days", "7 أيام": "7_days",
            "3 days": "3_days", "5 days": "5_days",
            "7 days": "7_days"}.get(duration, duration)


def normalize_auction(custom_fields, price, *, now=None,
                      stored=None):
    """Validate + normalize an auction submission.

    Returns ``(custom_fields, price, auction_end_at_iso, errors)``.
    Duration is the single source: end_date/end_time/auction_end_at are
    derived from it (derive_from contract, 3B) unless the seller picked
    ``custom_date`` with an explicit end. On edit (``stored`` given) an
    omitted or unchanged duration never re-derives (D2) — editing a
    title must not extend a running auction; only an explicit
    duration/end change re-derives, and the D1 freeze then applies.
    """
    cf = dict(_cf_dict(custom_fields))
    errors: list[str] = []
    now = now or datetime.now(timezone.utc)
    stored_cf = _cf_dict((stored or {}).get("custom_fields"))

    # current_bid is server-owned: ignore any client value, carry the
    # stored one forward on edit so display state is not lost.
    cf.pop("current_bid", None)
    if stored_cf.get("current_bid") is not None:
        cf["current_bid"] = stored_cf["current_bid"]

    # Present-but-invalid (NaN/Inf/non-numeric) term values are errors,
    # never silently dropped (D10).
    for _key in ("starting_bid", "reserve_price", "buy_now_price",
                 "min_increment", "bid_increment"):
        if cf.get(_key) not in (None, "") and _num(cf.get(_key)) is None:
            errors.append(f"{_key}: قيمة رقمية غير صالحة")
    starting = _num(cf.get("starting_bid"))
    if starting is None:
        starting = _num(price)
    if starting is None or starting <= 0:
        errors.append("starting_bid: أدخل سعر بداية أكبر من صفر")
        starting = starting or 0
    elif starting > MAX_AUCTION_MONEY:
        errors.append("starting_bid: سعر البداية يتجاوز الحد الأقصى المسموح")
    cf["starting_bid"] = starting

    increment = _num(cf.get("min_increment"))
    if increment is None:
        increment = _num(cf.get("bid_increment"))
    if increment is None:
        increment = suggested_min_increment(starting)
    elif increment <= 0:
        errors.append("min_increment: أقل زيادة يجب أن تكون أكبر من صفر")
    elif increment > min(starting or MAX_MIN_INCREMENT, MAX_MIN_INCREMENT):
        errors.append(
            "min_increment: أقل زيادة لا تتجاوز سعر البداية أو الحد الأقصى")
    cf["min_increment"] = increment
    cf["bid_increment"] = increment

    reserve = _num(cf.get("reserve_price"))
    if reserve is not None:
        if reserve < starting:
            errors.append("reserve_price: السعر الاحتياطي لا يقل عن سعر البداية")
        if reserve > MAX_AUCTION_MONEY:
            errors.append("reserve_price: السعر الاحتياطي يتجاوز الحد الأقصى المسموح")
        cf["reserve_price"] = reserve
    else:
        cf.pop("reserve_price", None)
    buy_now = _num(cf.get("buy_now_price"))
    if buy_now is not None:
        if buy_now <= starting:
            errors.append("buy_now_price: سعر الشراء الفوري يجب أن يكون أعلى من سعر البداية")
        if buy_now > MAX_AUCTION_MONEY:
            errors.append("buy_now_price: سعر الشراء الفوري يتجاوز الحد الأقصى المسموح")
        cf["buy_now_price"] = buy_now
    else:
        cf.pop("buy_now_price", None)
    if reserve is not None and buy_now is not None and reserve > buy_now:
        errors.append(
            "reserve_price: السعر الاحتياطي لا يتجاوز سعر الشراء الفوري")

    # --- duration / end (one source, derived mirrors) ---
    stored_end = ((stored or {}).get("auction_end_at")
                  or stored_cf.get("end_time")
                  or stored_cf.get("auction_end_at"))
    raw_duration = cf.get("auction_duration")
    duration = _canonical_duration(raw_duration)
    stored_duration = _canonical_duration(stored_cf.get("auction_duration"))
    explicit_end = cf.get("end_date") or cf.get("end_time") \
        or cf.get("auction_end_at")

    end_dt: Optional[datetime] = None
    if stored is not None and stored_end and (
            not duration or duration == stored_duration) \
            and not _end_changed(explicit_end, stored_end):
        # D2: edit that omitted the duration or repeated the stored one
        # (and did not move the end) keeps the running schedule exactly.
        end_dt = _parse_dt(stored_end)
        if stored_duration:
            cf["auction_duration"] = stored_duration
        elif duration:
            cf["auction_duration"] = duration
        else:
            cf.pop("auction_duration", None)
    elif duration and duration != "custom_date":
        days = AUCTION_DURATIONS.get(duration)
        if days is None:
            # Tolerate a bare day count ("4", 4) within the cap.
            bare = _num(raw_duration)
            days = int(bare) if bare and float(bare).is_integer() else None
            if days is not None and 1 <= days <= MAX_AUCTION_DAYS:
                duration = f"{days}_days"
            else:
                days = None
        if days is None:
            errors.append(
                f"auction_duration: مدة المزاد يجب أن تكون بين يوم و{MAX_AUCTION_DAYS} أيام")
        else:
            cf["auction_duration"] = duration
            end_dt = now + timedelta(days=days)
    elif explicit_end:
        end_dt = _parse_dt(explicit_end)
        if end_dt is None:
            errors.append("end_date: وقت انتهاء المزاد غير صالح")
        elif end_dt <= now:
            errors.append("end_date: وقت انتهاء المزاد يجب أن يكون في المستقبل")
        elif end_dt > now + timedelta(days=MAX_AUCTION_DAYS):
            errors.append(
                f"end_date: لا يمكن أن تتجاوز مدة المزاد {MAX_AUCTION_DAYS} أيام")
        if duration == "custom_date":
            cf["auction_duration"] = "custom_date"
    else:
        cf["auction_duration"] = DEFAULT_AUCTION_DURATION
        end_dt = now + timedelta(days=AUCTION_DURATIONS[DEFAULT_AUCTION_DURATION])

    end_iso = end_dt.isoformat() if end_dt else None
    if end_iso:
        cf["end_date"] = end_iso
        cf["end_time"] = end_iso
        cf["auction_end_at"] = end_iso

    cf["is_auction"] = True
    cf.pop("is_story", None)
    # An auction price is the starting bid; negotiable/price-mode do not
    # apply (design §9.4: no negotiable on auctions).
    cf.pop("negotiable", None)
    cf.pop("price_mode", None)
    return cf, starting, end_iso, errors


def _end_changed(explicit_end, stored_end) -> bool:
    if not explicit_end:
        return False
    a, b = _parse_dt(explicit_end), _parse_dt(stored_end)
    if a is None or b is None:
        return str(explicit_end) != str(stored_end)
    return abs((a - b).total_seconds()) > 60


def auction_terms(stored: dict) -> dict:
    """Comparable term snapshot of a stored auction listing."""
    cf = _cf_dict((stored or {}).get("custom_fields"))
    starting = _num(cf.get("starting_bid"))
    if starting is None:
        starting = _num((stored or {}).get("price"))
    increment = _num(cf.get("min_increment"))
    if increment is None:
        increment = _num(cf.get("bid_increment"))
    end = ((stored or {}).get("auction_end_at") or cf.get("end_time")
           or cf.get("auction_end_at") or cf.get("end_date"))
    return {
        "starting_bid": starting,
        "reserve_price": _num(cf.get("reserve_price")),
        "buy_now_price": _num(cf.get("buy_now_price")),
        # A stored auction without an increment behaves as the suggested
        # default everywhere, so compare against that, not None.
        "min_increment": increment if increment is not None
        else suggested_min_increment(starting or 0),
        "auction_duration": _canonical_duration(
            cf.get("auction_duration")) or None,
        "auction_end_at": _parse_dt(end),
    }


def auction_terms_changed(stored: dict, candidate_cf, candidate_price,
                          candidate_end_iso=None) -> bool:
    """D1: did a (normalized) edit move any auction term vs stored?

    Candidate must already be normalized (normalize_auction), so an
    omitted duration/end arrives preserved and compares equal, while an
    explicit change — or a price-only edit moving the starting bid —
    compares different. Removing reserve/buy-now is a term change.
    """
    before = auction_terms(stored)
    cf = _cf_dict(candidate_cf)
    after = {
        "starting_bid": _num(cf.get("starting_bid"))
        if _num(cf.get("starting_bid")) is not None
        else _num(candidate_price),
        "reserve_price": _num(cf.get("reserve_price")),
        "buy_now_price": _num(cf.get("buy_now_price")),
        "min_increment": _num(cf.get("min_increment")),
        "auction_duration": _canonical_duration(
            cf.get("auction_duration")) or None,
        "auction_end_at": _parse_dt(
            candidate_end_iso or cf.get("auction_end_at")
            or cf.get("end_time") or cf.get("end_date")),
    }
    for key in AUCTION_TERM_KEYS:
        old, new = before[key], after[key]
        if key == "auction_end_at":
            if (old is None) != (new is None):
                return True
            if old is not None and abs((old - new).total_seconds()) > 60:
                return True
        elif key == "auction_duration":
            # Duration is only a term through the end it derives; a
            # stored legacy auction may lack the label while the end is
            # preserved — that is not a change. Both present + different
            # (with the end check above) is.
            if old and new and old != new:
                return True
        elif (old is None) != (new is None):
            return True
        elif old is not None and abs(float(old) - float(new)) > 1e-9:
            return True
    return False


def auction_terms_frozen(stored: dict, bid_count: int, *, now=None) -> bool:
    """D1 freeze condition: any bid, or the auction already ended/sold
    (by status or by its end time passing)."""
    if bid_count:
        return True
    if str((stored or {}).get("status") or "").lower() in ("ended", "sold"):
        return True
    end = auction_terms(stored)["auction_end_at"]
    return bool(end and end <= (now or datetime.now(timezone.utc)))


def strip_auction_keys(custom_fields) -> dict:
    """Standard/story normalization: no auction system key survives."""
    cf = dict(_cf_dict(custom_fields))
    for key in AUCTION_CUSTOM_FIELD_KEYS:
        cf.pop(key, None)
    return cf


def normalize_story(custom_fields, category, videos):
    """Story = real category + required video. Returns (cf, errors)."""
    cf = strip_auction_keys(custom_fields)
    errors: list[str] = []
    if category in ("auctions", "all", "general", "", None):
        errors.append("category: الستوري يحتاج فئة حقيقية")
    if not [v for v in (videos or []) if isinstance(v, str) and v.strip()]:
        errors.append("videos: الستوري يتطلب رفع فيديو")
    cf["is_story"] = True
    return cf, errors


def normalize_format(listing_format, category, custom_fields, price,
                     videos, *, now=None, stored=None):
    """Single entry for create/edit.

    Returns ``(format, custom_fields, price, auction_end_at, errors)``.
    """
    fmt = resolve_format(listing_format, category, custom_fields)
    cf = dict(_cf_dict(custom_fields))
    if fmt == "auction":
        cf, price, end_iso, errors = normalize_auction(
            cf, price, now=now, stored=stored)
        return fmt, cf, price, end_iso, errors
    if fmt == "story":
        cf, errors = normalize_story(cf, category, videos)
        return fmt, cf, price, None, errors
    # Standard: format/system keys are server-owned; stale auction keys
    # from a draft that switched format (or an auction->standard
    # conversion) must not resurrect auction behaviour (D10).
    cf = strip_auction_keys(cf)
    cf.pop("is_story", None)
    return fmt, cf, price, None, []
