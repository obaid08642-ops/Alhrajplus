"""Novel features completion (pure logic, no DB).

Round 1 remaining: triple swap chains, leaving/moving bundle,
trust circle, periodic possession renewal, smart season.
Round 2 top-10: chat guardian, no-fee jobs, pre-meetup agreement
summary, rare-item waitlist, dialect dictionary from empty search,
intent-classified inbox, car odometer timeline + relist history,
anonymised verified deal stories, one-unit-one-card (real estate),
quality missions for coins. Plus competitor partials: private
offer to followers and transparent "why we warn you" reasons.

Owner model throughout: NO payments, escrow, shipping or
guarantee partners. The platform warns and records seriousness;
inspection and payment happen between the parties in public.
Country isolation / auth / blocks live in server.py.
"""
from __future__ import annotations

import hashlib
import math
import re
from datetime import datetime, timedelta, timezone
from typing import Optional


def parse_dt(value) -> Optional[datetime]:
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


def _norm(text) -> str:
    t = str(text or "").lower()
    t = re.sub(r"[ً-ٰٟ]", "", t)
    t = t.replace("إ", "ا").replace("أ", "ا").replace("آ", "ا")
    t = t.replace("ة", "ه").replace("ى", "ي").replace("ؤ", "و")
    return re.sub(r"\s+", " ", t).strip()


def _finite_float(value):
    """float(value) or None: huge JSON ints (10**400) raise
    OverflowError, inf/nan are not usable numbers here."""
    try:
        f = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return f if math.isfinite(f) else None


def _safe_int(value, default=0):
    if isinstance(value, bool):
        return default
    if isinstance(value, int):
        return value
    f = _finite_float(value)
    return int(f) if f is not None else default


# ------------------------------------------------ triple swap chain
def find_swap_chains(listings, *, my_id, have_category,
                     want_category, limit=20):
    """A(me) -> B -> C -> A cycles over barter listings.

    Each listing: user_id, category (have), barter.want_category.
    B has what I want and wants X; C has X and wants what I have.
    Distinct owners, never myself twice. Direct 2-swaps are the
    existing /barter/matches surface and are excluded here.
    """
    rows = [r for r in listings
            if r.get("user_id") and r["user_id"] != my_id
            and (r.get("barter") or {}).get("want_category")]
    chains = []
    for b in rows:
        if b.get("category") != want_category:
            continue
        mid_want = (b.get("barter") or {})["want_category"]
        if mid_want == have_category:
            continue  # direct swap, already served elsewhere
        for c in rows:
            if c["user_id"] == b["user_id"]:
                continue
            if c.get("category") != mid_want:
                continue
            if (c.get("barter") or {})["want_category"] \
                    != have_category:
                continue
            chains.append({
                "legs": [
                    {"from": "me", "to_listing_id": b["id"],
                     "category": have_category},
                    {"from_listing_id": b["id"],
                     "to_listing_id": c["id"],
                     "category": mid_want},
                    {"from_listing_id": c["id"], "to": "me",
                     "category": want_category},
                ],
                "listing_ids": [b["id"], c["id"]],
                "same_city": bool(b.get("city")
                                  and b.get("city") == c.get("city")),
            })
            if len(chains) >= limit:
                return chains
    chains.sort(key=lambda x: not x["same_city"])
    return chains


# ------------------------------------------------ leaving / moving
MOVING_MAX_DAYS = 60
MOVING_MAX_DISCOUNT_PCT = 50


def validate_moving(deadline, max_discount_pct, now=None):
    now = now or datetime.now(timezone.utc)
    dl = parse_dt(deadline)
    if not dl or dl <= now or dl > now + timedelta(
            days=MOVING_MAX_DAYS):
        raise ValueError("moving_deadline_invalid")
    try:
        pct = float(max_discount_pct)
    except (TypeError, ValueError, OverflowError):
        raise ValueError("moving_discount_invalid")
    if not math.isfinite(pct) or pct < 5 \
            or pct > MOVING_MAX_DISCOUNT_PCT:
        raise ValueError("moving_discount_invalid")
    return {"deadline": dl.isoformat(),
            "max_discount_pct": round(pct, 1),
            "started_at": now.isoformat()}


def moving_discount_pct(row, now=None):
    """Escalating discount: 0 at start -> max at deadline,
    linear in elapsed share. After deadline: expired (None)."""
    now = now or datetime.now(timezone.utc)
    start, dl = parse_dt(row.get("started_at")), \
        parse_dt(row.get("deadline"))
    if not start or not dl or dl <= start:
        return None
    if now >= dl:
        return None
    share = max(0.0, min(1.0, (now - start).total_seconds()
                         / (dl - start).total_seconds()))
    stored = _finite_float(row.get("max_discount_pct")) or 0.0
    return round(stored * share, 1)


def moving_public_label(row, price, now=None):
    pct = moving_discount_pct(row, now)
    if pct is None:
        return None
    label = {"mode": "leaving_moving", "deadline": row["deadline"],
             "current_discount_pct": pct,
             "max_discount_pct": row.get("max_discount_pct")}
    price_f = _finite_float(price)
    if price_f and price_f > 0:
        label["effective_price"] = round(
            price_f * (1 - pct / 100.0), 2)
    return label


# ------------------------------------------------ trust circle
def trust_circle_summary(my_vouches, seller_vouches,
                         seller_seriousness=None):
    """Mutual vouches only; no names/numbers ever leave here."""
    mutual = set(my_vouches or ()) & set(seller_vouches or ())
    return {"mutual_vouches": len(mutual),
            "in_your_circle": len(mutual) > 0,
            "seller_seriousness": seller_seriousness}


# ------------------------------------------------ possession renewal
POSSESSION_RENEWAL_WINDOW_DAYS = 7


def possession_renewal_state(listing, now=None):
    now = now or datetime.now(timezone.utc)
    poss = listing.get("possession") or {}
    expires = parse_dt(poss.get("badge_expires_at"))
    if not expires:
        return {"state": "none", "renewal_due": True,
                "badge_expires_at": None}
    if expires <= now:
        return {"state": "expired", "renewal_due": True,
                "badge_expires_at": expires.isoformat()}
    due = expires <= now + timedelta(
        days=POSSESSION_RENEWAL_WINDOW_DAYS)
    return {"state": "expiring" if due else "fresh",
            "renewal_due": due,
            "badge_expires_at": expires.isoformat(),
            "days_left": max(0, (expires - now).days)}


# ------------------------------------------------ smart season
# Fixed Gregorian windows only. Ramadan/Eid dates move yearly and
# are NEVER guessed here; an admin-configured window may be passed
# in as `extra` ({"key","starts","ends"}) from server config.
SEASON_TEMPLATES = {
    "back_to_school": {"categories": ["electronics", "furniture",
                                      "books", "vehicles"],
                       "label_ar": "عودة المدارس والجامعات"},
    "summer": {"categories": ["electronics", "vehicles",
                               "furniture"],
               "label_ar": "الصيف والمكيفات"},
    "winter": {"categories": ["furniture", "electronics"],
               "label_ar": "الشتاء والتدفئة"},
    "year_end": {"categories": ["electronics", "vehicles",
                                 "furniture"],
                 "label_ar": "نهاية العام وتجديد الأجهزة"},
    "ramadan_eid": {"categories": ["furniture", "electronics",
                                   "vehicles"],
                    "label_ar": "رمضان والعيد"},
}


def season_for_date(now=None, extra=None):
    now = now or datetime.now(timezone.utc)
    for win in extra or ():
        start, end = parse_dt(win.get("starts")), \
            parse_dt(win.get("ends"))
        if start and end and start <= now <= end \
                and win.get("key") in SEASON_TEMPLATES:
            return {"key": win["key"], "source": "configured",
                    **SEASON_TEMPLATES[win["key"]]}
    m, d = now.month, now.day
    if (m == 8 and d >= 10) or m == 9:
        key = "back_to_school"
    elif m in (6, 7) or (m == 8 and d < 10):
        key = "summer"
    elif m == 12:
        key = "year_end"
    elif m in (1, 2):
        key = "winter"
    else:
        return {"key": None, "source": "gregorian_fixed",
                "categories": [], "label_ar": None,
                "templates": sorted(SEASON_TEMPLATES)}
    return {"key": key, "source": "gregorian_fixed",
            **SEASON_TEMPLATES[key],
            "templates": sorted(SEASON_TEMPLATES)}


# ------------------------------------------------ chat guardian
_GUARDIAN = [
    ("external_payment_link",
     r"https?://|www\.|bit\.ly|t\.me/|wa\.me",
     "رابط خارجي في المحادثة هو النمط الأول لروابط التوصيل والدفع المزيفة"),
    ("otp_request",
     r"((رمز|كود|otp).{0,30}(ابعت|ارسل|send|share|قوله|قول)|(ابعت|ارسل|send|share).{0,30}(رمز|كود|otp))",
     "لا أحد حقيقي يطلب رمز التحقق أبدًا — مشاركته تسلّم حسابك"),
    ("bank_details",
     r"(رقم الحساب|الايبان|iban|بيانات البطاقه|بيانات البطاقة|cvv|رقم الكارت)",
     "طلب بيانات بنكية أو بطاقة داخل المحادثة نمط احتيال معروف"),
    ("advance_deposit",
     r"(عربون|حوّل|حول|تحويل|deposit|transfer).{0,40}(قبل|الان|الآن|now|مسافر|بره البلد|خارج)",
     "تحويل عربون قبل المعاينة — خصوصًا لشخص «مسافر» — هو احتيال العربون الكلاسيكي"),
    ("fake_delivery",
     r"(شركه الشحن|شركة الشحن|ارامكس|أرامكس|المندوب هيوصل|رابط التوصيل|delivery link)",
     "لا يوجد توصيل أو شحن عبر روابط في المحادثة عندنا — اللقاء مباشر فقط"),
]
GUARDIAN_HOLD_SECONDS = 10


def guardian_check(text):
    t = _norm(text)
    hits = [{"code": code, "warning_ar": warn}
            for code, pat, warn in _GUARDIAN
            if re.search(pat, t)]
    return {"risk": bool(hits), "patterns": hits,
            "hold_seconds": GUARDIAN_HOLD_SECONDS if hits else 0,
            "actions": ["report", "i_understand_continue"]
            if hits else []}


# ------------------------------------------------ no-fee jobs
_FEE_PAT = re.compile(
    r"(رسوم\s*(توظيف|تقديم|تسجيل|مقابله|مقابلة)|ادفع.{0,20}(للتقديم|للحصول على الوظيفه|للحصول على الوظيفة)"
    r"|application fee|registration fee|pay.{0,20}to apply"
    r"|حوّل.{0,20}(رسوم|مبلغ).{0,20}(توظيف|وظيفه|وظيفة))")


def job_fee_request(text):
    return bool(_FEE_PAT.search(_norm(text)))


def validate_no_fee_job(listing):
    """Hard product rule: a job must disclose salary range, place
    and work type, and must never ask the seeker for money."""
    cf = listing.get("custom_fields") or {}
    problems = []
    salary = cf.get("salary_min") or cf.get("expected_salary_min") \
        or cf.get("salary_max") or listing.get("price")
    if not salary:
        problems.append("salary_range_missing")
    if not (listing.get("city") or cf.get("work_location")
            or cf.get("location")):
        problems.append("work_place_missing")
    if not (cf.get("work_type") or cf.get("job_type")
            or cf.get("employment_type")):
        problems.append("work_type_missing")
    blob = f"{listing.get('title') or ''} " \
           f"{listing.get('description') or ''}"
    if job_fee_request(blob):
        problems.append("fee_request_forbidden")
    return {"ok": not problems, "problems": problems,
            "badge": "no_recruitment_fees_ever" if not problems
            else None}


# ------------------------------------------------ agreement summary
_PRICE_PAT = re.compile(
    r"(\d[\d,\.]{2,})\s*(ريال|جنيه|درهم|دينار|ر\.س|egp|sar|aed)?")
_PLACE_WORDS = ("مترو", "مول", "كوبري", "محطه", "محطة", "ميدان",
                "جامع", "مسجد", "كنيسه", "موقف", "station", "mall")
_DEFECT_WORDS = ("عيب", "خدش", "كسر", "مكسور", "مش شغال", "عطل",
                 "حادث", "رش", "defect", "scratch", "broken")
_TIME_PAT = re.compile(
    r"(بكره|بكرة|النهارده|النهاردة|اليوم|غدا|غدًا|الساعه|الساعة"
    r"|\d{1,2}\s*:\s*\d{2}|\d{1,2}\s*(ص|م|am|pm))")


def agreement_summary(messages):
    """Deterministic extract (no LLM claim): last agreed-looking
    price, place, time and disclosed defects from the thread.
    Both parties confirm the card; it records their words, it is
    not a contract and guarantees nothing."""
    prices, places, times, defects = [], [], [], []
    for msg in messages or ():
        text = str(msg.get("text") or "")
        n = _norm(text)
        for m in _PRICE_PAT.finditer(text):
            amount = _finite_float(
                m.group(1).replace(",", ""))
            if amount is not None:
                prices.append(amount)
        places += [w for w in _PLACE_WORDS if w in n]
        if _TIME_PAT.search(n):
            times.append(text[:120])
        if any(w in n for w in _DEFECT_WORDS):
            defects.append(text[:160])
    return {
        "last_price_mentioned": prices[-1] if prices else None,
        "prices_mentioned": prices[-5:],
        "place_hints": sorted(set(places)),
        "time_hints": times[-3:],
        "disclosed_defects": defects[-5:],
        "basis": "extracted_from_your_messages",
        "is_contract": False,
    }


# ------------------------------------------------ waitlist
WAITLIST_MAX_PER_USER = 20


def validate_waitlist(category, max_price, city=None,
                      keywords=None):
    cat = str(category or "").strip().lower()
    if not cat:
        raise ValueError("waitlist_category_invalid")
    try:
        cap = float(max_price)
    except (TypeError, ValueError, OverflowError):
        raise ValueError("waitlist_price_invalid")
    if not math.isfinite(cap) or cap <= 0:
        raise ValueError("waitlist_price_invalid")
    kws = [str(k).strip()[:60] for k in (keywords or [])[:8]
           if str(k).strip()]
    return {"category": cat, "max_price": round(cap, 2),
            "city": (str(city).strip()[:80] or None),
            "keywords": kws}


def demand_band(count):
    """Seller-facing demand: exact only once it cannot identify
    anyone (>=5); below that a band, never a small exact count."""
    n = _safe_int(count)
    if n < 5:
        return {"band": "0-4", "exact": None}
    return {"band": None, "exact": n}


# ------------------------------------------------ dialect dictionary
def dialect_candidate(term, country_code, result_count):
    t = _norm(term)
    if len(t) < 2 or len(t) > 60 or result_count:
        return None
    return {"term": t, "country_code": country_code,
            "status": "pending_review",
            "source": "empty_search"}


def dialect_suggestion(term, synonym_groups):
    t = _norm(term)
    for token, equivalents in (synonym_groups or {}).items():
        if t == _norm(token) or t in [_norm(e)
                                      for e in equivalents]:
            return sorted(set(equivalents) | {token})
    return []


# ------------------------------------------------ intent inbox
_INTENTS = [
    ("ready_to_meet", r"(هاجي|اجي|آجي|اقابلك|نقابل|النهارده|بكره|today|meet)"),
    ("negotiation", r"(اخر سعر|آخر سعر|ينفع|تخفيض|خصم|بكام الاخر|final price|discount)"),
    ("spec_question", r"(بطاريه|بطارية|عداد|موديل|سنه|سنة|حاله|حالة|ضمان|battery|model|warranty|\?)"),
    ("price_only", r"^\s*(بكام|بكم|السعر|price)\s*[؟?]?\s*$"),
]


def classify_intent(text):
    t = _norm(text)
    for name, pat in _INTENTS:
        if re.search(pat, t):
            return name
    return "general"


INTENT_PRIORITY = {"ready_to_meet": 0, "negotiation": 1,
                   "spec_question": 2, "general": 3,
                   "price_only": 4}


def inbox_sort_key(row):
    return (INTENT_PRIORITY.get(row.get("intent"), 3),
            -_safe_int(row.get("unread")),
            str(row.get("last_ts") or ""))


# ------------------------------------------------ car timeline/relist
def odometer_anomalies(entries):
    """Entries: [{date, odometer_km, kind}]. Warn, never accuse."""
    rows = sorted(
        [e for e in entries or ()
         if parse_dt(e.get("date"))
         and isinstance(e.get("odometer_km"), (int, float))
         and not isinstance(e.get("odometer_km"), bool)
         and _finite_float(e.get("odometer_km")) is not None],
        key=lambda e: parse_dt(e["date"]))
    warnings = []
    for prev, cur in zip(rows, rows[1:]):
        if cur["odometer_km"] < prev["odometer_km"]:
            warnings.append({
                "code": "odometer_decreased",
                "from_km": prev["odometer_km"],
                "to_km": cur["odometer_km"],
                "from_date": prev["date"], "to_date": cur["date"],
                "label": "warning_not_accusation"})
        days = (parse_dt(cur["date"])
                - parse_dt(prev["date"])).days
        if days > 0 and (cur["odometer_km"]
                         - prev["odometer_km"]) > 1500 * days:
            warnings.append({
                "code": "odometer_jump_implausible",
                "from_km": prev["odometer_km"],
                "to_km": cur["odometer_km"],
                "label": "warning_not_accusation"})
    return {"entries": rows, "warnings": warnings}


def car_fingerprint(listing):
    cf = listing.get("custom_fields") or {}
    vin = _norm(cf.get("vin_masked") or cf.get("vin") or "")
    core = "|".join([
        _norm(cf.get("make") or cf.get("brand") or ""),
        _norm(cf.get("model") or ""),
        str(cf.get("year") or ""), vin[-6:] if vin else "",
        _norm(listing.get("city") or "")])
    if not core.strip("|"):
        return None
    return hashlib.sha256(core.encode()).hexdigest()[:32]


def relist_history(listings, fingerprint):
    rows = [r for r in listings or ()
            if car_fingerprint(r) == fingerprint]
    rows.sort(key=lambda r: str(r.get("created_at") or ""))
    return [{"listing_id": r["id"],
             "created_at": r.get("created_at"),
             "price": r.get("price"),
             "odometer_km": (r.get("custom_fields") or {}).get(
                 "odometer_km") or (r.get("custom_fields")
                                    or {}).get("mileage"),
             "status": r.get("status")} for r in rows]


# ------------------------------------------------ deal stories
def deal_story(confirmation, listing, *, consent_both,
               note=""):
    """Anonymised story from a both-confirmed close. No user ids,
    no names, no exact address; price only with both consents."""
    if not consent_both:
        return None
    created = parse_dt(listing.get("created_at"))
    closed = parse_dt(confirmation.get("confirmed_at")
                      or confirmation.get("created_at"))
    days = None
    if created and closed and closed >= created:
        days = (closed - created).days
    return {
        "category": listing.get("category"),
        "city": listing.get("city"),
        "final_price": confirmation.get("final_price")
        or confirmation.get("price"),
        "asking_price": listing.get("price"),
        "days_to_sell": days,
        "note": re.sub(r"\d{7,}", "[محذوف]",
                       str(note or ""))[:280],
        "source": "both_parties_confirmed",
        "anonymised": True,
    }


# ------------------------------------------------ one unit one card
def unit_key(listing):
    """Real-estate dedupe key: city + district + rooms + area
    band + normalised title core. Conservative: missing rooms or
    area -> no grouping (never merge distinct units by title)."""
    cf = listing.get("custom_fields") or {}
    rooms = cf.get("rooms") or cf.get("bedrooms")
    area = cf.get("area") or cf.get("area_sqm") or cf.get("size")
    if not rooms or not area:
        return None
    area_f = _finite_float(area)
    if area_f is None:
        return None
    area_band = int(area_f // 10) * 10
    title_core = re.sub(r"\d+", "", _norm(listing.get("title")))
    title_core = " ".join(title_core.split()[:6])
    core = "|".join([_norm(listing.get("city") or ""),
                     _norm(listing.get("district") or ""),
                     str(rooms), str(area_band), title_core])
    return hashlib.sha256(core.encode()).hexdigest()[:32]


def group_units(listings):
    groups = {}
    for row in listings or ():
        key = unit_key(row)
        if not key:
            continue
        groups.setdefault(key, []).append(row)
    return [{"unit_key": k, "listing_ids": [r["id"] for r in v],
             "brokers": [{"seller_id": r.get("user_id"),
                          "price": r.get("price"),
                          "commission_pct": (r.get("custom_fields")
                                             or {}).get(
                              "commission_pct")}
                         for r in v],
             "count": len(v)}
            for k, v in groups.items() if len(v) > 1]


# ------------------------------------------------ quality missions
MISSIONS = [
    {"key": "disclose_defect", "coins": 5, "weekly_cap": 2,
     "label_ar": "افصح عن عيب في إعلانك"},
    {"key": "fast_reply", "coins": 3, "weekly_cap": 5,
     "label_ar": "رد على مشترٍ خلال ساعة"},
    {"key": "close_sold", "coins": 5, "weekly_cap": 3,
     "label_ar": "أغلق إعلانًا مباعًا بصدق"},
    {"key": "refresh_stale_price", "coins": 3, "weekly_cap": 3,
     "label_ar": "حدّث سعر إعلان خامل"},
    {"key": "answer_expert_question", "coins": 4, "weekly_cap": 3,
     "label_ar": "أجب سؤال مشترٍ في فئتك"},
]
MISSION_BY_KEY = {m["key"]: m for m in MISSIONS}


def mission_award(key, done_this_week):
    m = MISSION_BY_KEY.get(key)
    if not m or _safe_int(done_this_week, 10 ** 9) \
            >= m["weekly_cap"]:
        return 0
    return m["coins"]


# ------------------------------------------------ follower private offer
def validate_follower_offer(discount_pct, hours):
    try:
        pct, hrs = float(discount_pct), int(hours)
    except (TypeError, ValueError, OverflowError):
        raise ValueError("follower_offer_invalid")
    if not (1 <= pct <= 50) or not (1 <= hrs <= 168):
        raise ValueError("follower_offer_invalid")
    return {"discount_pct": round(pct, 1), "hours": hrs}


# ------------------------------------------------ why we warn you
def why_we_warn(listing, seller, median_price=None, now=None):
    now = now or datetime.now(timezone.utc)
    reasons = []
    created = parse_dt((seller or {}).get("created_at"))
    if created and (now - created).days < 7:
        reasons.append({"code": "new_account",
                        "label_ar": "حساب البائع جديد (أقل من أسبوع)",
                        "action_ar": "قابل في مكان عام وافحص قبل أي دفع"})
    price_f = _finite_float(listing.get("price"))
    median_f = _finite_float(median_price)
    if price_f and median_f and median_f > 0 \
            and price_f < 0.6 * median_f:
        pct = round(100 * (1 - price_f / median_f))
        reasons.append({
            "code": "price_far_below_median",
            "label_ar": f"السعر أقل بنحو {pct}% من وسيط فئته في مدينته",
            "action_ar": "السعر الأجمل من أن يُصدَّق علامة احتيال كلاسيكية"})
    if not (listing.get("images") or []):
        reasons.append({"code": "no_photos",
                        "label_ar": "لا صور حقيقية في الإعلان",
                        "action_ar": "اطلب صورًا حديثة وتحدي حيازة"})
    if not (seller or {}).get("phone_verified") \
            and not (seller or {}).get("email_verified"):
        reasons.append({"code": "unverified_seller",
                        "label_ar": "البائع غير موثّق بعد",
                        "action_ar": "فضّل بائعًا موثّقًا بسجل جدية"})
    return {"reasons": reasons,
            "note": "تحذير وتوثيق فقط — لا اتهام لشخص ولا ضمان لأحد"}
