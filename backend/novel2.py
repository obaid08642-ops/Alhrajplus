"""Novel features, round 2 (pure logic, no DB).

1. QR deal receipt: one party issues a receipt (final price +
   condition) with a one-time code shown once and stored only as a
   hash; BOTH parties must confirm the SAME price and condition
   (the counterparty by presenting/scanning the code) before the
   deal counts. A confirmed receipt feeds the existing
   both-confirmed sold-price history. No money ever moves here —
   payment stays offline between the parties.
2. Joint inspection checklist: a per-category template both
   parties fill/sign at the meetup. Any edit creates a new version
   and resets the other party's signature, so nobody is bound to
   text they never saw. A "signature" is an in-app acknowledgement
   (hash of user + version + content), honestly NOT a legal
   e-signature.
3. Community price vote (عادل/غالٍ): one vote per user per
   listing, weighted by the voter's seriousness record with hard
   caps, published only above a distinct-voter honesty gate.
4. Neighborhood heat index: city x category demand from saved
   searches + wanted posts, published only above a minimum
   distinct-user sample, as a banded index — never exact small
   counts of private demand.
5. Structured haggle: the seller privately sets a maximum
   discount % or a floor price (never published); offers below
   the floor are auto-countered or politely declined by the
   system, with a per-buyer counter cap so the floor cannot be
   probed by binary search.

Country isolation, auth, blocks and rate limits live in server.py;
the pure helpers here also refuse cross-country inputs where they
receive them, so a wiring mistake cannot leak across markets.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import math
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

# ------------------------------------------------------ QR deal receipt
RECEIPT_TTL = timedelta(hours=24)
RECEIPT_MAX_CODE_ATTEMPTS = 5
RECEIPT_MAX_OPEN_PER_USER = 5
RECEIPT_CONDITIONS = ("new", "like_new", "excellent", "good",
                      "fair", "for_parts")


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


def _finite_positive(value) -> bool:
    if not isinstance(value, (int, float)) \
            or isinstance(value, bool):
        return False
    try:
        number = float(value)
    except OverflowError:
        return False  # huge JSON int (10**400): not a usable price
    return math.isfinite(number) and number > 0


def validate_receipt_terms(final_price, condition) -> dict:
    if not _finite_positive(final_price) \
            or float(final_price) > 1_000_000_000_000:
        raise ValueError("receipt_price_invalid")
    cond = str(condition or "").strip().lower()
    if cond not in RECEIPT_CONDITIONS:
        raise ValueError("receipt_condition_invalid")
    return {"final_price": round(float(final_price), 2),
            "condition": cond}


def new_receipt_code() -> str:
    """One-time meetup code; shown once to the issuer (as QR +
    text), stored only as a hash. 8 chars from an unambiguous
    alphabet so it can also be typed."""
    alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    return "".join(secrets.choice(alphabet) for _ in range(8))


def receipt_code_hash(receipt_id: str, code: str) -> str:
    blob = f"deal-receipt:{receipt_id}:{str(code or '').strip().upper()}"
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def receipt_code_matches(receipt_id: str, code, stored_hash) -> bool:
    if not code or not stored_hash:
        return False
    return hmac.compare_digest(
        receipt_code_hash(receipt_id, code), str(stored_hash))


def receipt_qr_payload(receipt_id: str, code: str) -> str:
    """What the QR encodes. The code inside is the secret; the
    payload alone (without an authenticated counterparty session
    confirming the same terms) confirms nothing."""
    return f"shaary://deal-receipt/{receipt_id}?code={code}"


def receipt_terms_match(row: dict, final_price, condition) -> bool:
    try:
        terms = validate_receipt_terms(final_price, condition)
    except ValueError:
        return False
    if not isinstance(row, dict):
        return False  # malformed stored receipt never matches
    stored = row.get("final_price")
    if not _finite_positive(stored):
        return False
    return (abs(terms["final_price"] - float(stored)) <= 0.01
            and terms["condition"] == row.get("condition"))


# ------------------------------------------------- inspection checklist
# Item labels: Arabic is the i18n key (translation tables carry
# en/ur/hi/bn/fr); label_en is the backend fallback. Templates are
# deliberately short — a meetup checklist nobody finishes is worse
# than a short one both parties actually sign.
INSPECTION_TEMPLATES = {
    "cars": [
        ("papers_match", "أوراق السيارة مطابقة للبائع ورقم الهيكل",
         "Papers match the seller and VIN"),
        ("engine_start", "تشغيل المحرك دون أصوات أو دخان غير طبيعي",
         "Engine starts without abnormal noise or smoke"),
        ("gearbox", "ناقل الحركة يعمل بسلاسة في كل الغيارات",
         "Gearbox shifts smoothly through all gears"),
        ("body_paint", "فحص الهيكل والدهان والحوادث الظاهرة",
         "Body, paint and visible accident damage checked"),
        ("tyres_brakes", "الإطارات والفرامل بحالة آمنة",
         "Tyres and brakes in safe condition"),
        ("ac_electrics", "المكيف والكهرباء والعدادات تعمل",
         "AC, electrics and gauges work"),
    ],
    "phones": [
        ("imei_match", "رقم IMEI مطابق للعلبة أو الفاتورة",
         "IMEI matches the box or invoice"),
        ("screen", "الشاشة سليمة دون كسور أو بقع",
         "Screen intact, no cracks or spots"),
        ("battery", "صحة البطارية مقبولة ومعروضة في الإعدادات",
         "Battery health acceptable and shown in settings"),
        ("cameras", "الكاميرات والسماعات والميكروفون تعمل",
         "Cameras, speakers and microphone work"),
        ("unlocked_reset", "الهاتف مفتوح وممسوح من حساب المالك",
         "Phone unlocked and removed from owner's account"),
    ],
    "electronics": [
        ("powers_on", "الجهاز يعمل ويقلع بشكل طبيعي",
         "Device powers on and boots normally"),
        ("screen_display", "الشاشة والعرض دون عيوب ظاهرة",
         "Screen/display has no visible defects"),
        ("ports_buttons", "المنافذ والأزرار كلها تعمل",
         "All ports and buttons work"),
        ("accessories", "الملحقات المتفق عليها موجودة",
         "Agreed accessories are present"),
        ("serial_match", "الرقم التسلسلي مطابق للفاتورة",
         "Serial number matches the invoice"),
    ],
    "realestate": [
        ("deed_match", "الصك أو العقد مطابق للعقار والمالك",
         "Deed/contract matches the property and owner"),
        ("rooms_area", "الغرف والمساحة مطابقة للإعلان",
         "Rooms and area match the listing"),
        ("water_electric", "الماء والكهرباء والصرف تعمل",
         "Water, electricity and drainage work"),
        ("leaks_cracks", "لا تسريبات أو تشققات ظاهرة",
         "No visible leaks or cracks"),
        ("boundaries", "الحدود والمواقف والمداخل واضحة",
         "Boundaries, parking and entrances are clear"),
    ],
    "furniture": [
        ("structure", "الهيكل ثابت دون كسور أو اهتزاز",
         "Frame solid, no breaks or wobble"),
        ("surface", "السطح والقماش دون بقع أو تمزق ظاهر",
         "Surface/fabric has no visible stains or tears"),
        ("parts_complete", "كل القطع والبراغي موجودة",
         "All parts and fittings present"),
        ("dimensions", "المقاسات مطابقة للإعلان",
         "Dimensions match the listing"),
    ],
    # S32b (U-083): every remaining category gets its own meetup
    # checklist instead of falling back to generic.
    "livestock": [
        ("health_visible", "الحيوان نشيط دون علامات مرض ظاهرة", "Animal active, no visible illness"),
        ("papers", "أوراق الملكية والتطعيم مطابقة", "Ownership/vaccination papers match"),
        ("age_breed", "العمر والسلالة كما هو معلن", "Age and breed as advertised"),
        ("transport", "وسيلة نقل آمنة متفق عليها", "Safe transport agreed"),
    ],
    "kids": [
        ("safety_parts", "لا قطع صغيرة أو حواف خطرة على الطفل", "No small parts or dangerous edges"),
        ("clean", "نظيف ومعقم وجاهز للاستخدام", "Clean and ready to use"),
        ("complete", "كل القطع والملحقات موجودة", "All parts/accessories present"),
        ("age_fit", "مناسب لعمر الطفل المعلن", "Fits the stated age range"),
    ],
    "sports": [
        ("frame_sound", "الهيكل سليم دون شرخ أو اعوجاج", "Frame sound, no cracks or bends"),
        ("moving_parts", "الأجزاء المتحركة تعمل بسلاسة", "Moving parts work smoothly"),
        ("size_fit", "المقاس مناسب ومطابق للإعلان", "Size fits and matches the listing"),
    ],
    "business": [
        ("powers_on", "المعدة تعمل تحت الحمل فعليًا", "Equipment works under real load"),
        ("serial_papers", "الرقم التسلسلي والأوراق مطابقة", "Serial number and papers match"),
        ("maintenance", "سجل الصيانة معروض كما هو معلن", "Maintenance record as advertised"),
        ("consumables", "المواد المستهلكة المتفق عليها موجودة", "Agreed consumables present"),
    ],
    "books": [
        ("edition", "الطبعة والعنوان مطابقان للإعلان", "Edition/title match the listing"),
        ("pages_complete", "الصفحات كاملة دون نقص أو تلف", "Pages complete, no damage"),
        ("no_marks", "لا كتابات أو تمييز يخالف الوصف", "No markings beyond the description"),
    ],
    "garden": [
        ("plant_health", "النبات حي دون ذبول أو آفات ظاهرة", "Plant alive, no wilt or pests"),
        ("size_match", "الحجم مطابق للصور والإعلان", "Size matches photos/listing"),
        ("tools_work", "الأدوات تعمل وحوافها سليمة", "Tools work, edges intact"),
    ],
    "beauty_health": [
        ("sealed_expiry", "مغلق وتاريخ الانتهاء صالح وواضح", "Sealed, expiry date valid and clear"),
        ("original", "المنتج أصلي والتغليف مطابق", "Genuine product, packaging matches"),
        ("no_open_use", "غير مفتوح ولم يُستخدم", "Unopened and unused"),
    ],
    "personal": [
        ("authentic", "الأصالة والعلامة كما هو معلن", "Authenticity/brand as advertised"),
        ("condition_match", "الحالة مطابقة للصور دون عيوب خفية", "Condition matches photos, no hidden flaws"),
        ("size_match", "المقاس مطابق للإعلان", "Size matches the listing"),
    ],
    "services": [
        ("identity_agree", "هوية مقدم الخدمة ونطاق العمل متفق عليهما كتابة", "Provider identity and scope agreed in writing"),
        ("price_clear", "السعر النهائي وما يشمله واضح قبل البدء", "Final price and inclusions clear before starting"),
        ("no_advance", "لا دفع مقدم كامل قبل إنجاز العمل", "No full advance payment before the work"),
        ("public_first_meet", "أول لقاء في مكان عام إن أمكن", "First meeting in a public place if possible"),
    ],
    "jobs": [
        ("company_real", "الشركة حقيقية ومقرها أو سجلها قابل للتحقق", "Company is real and verifiable"),
        ("no_fees", "لا رسوم توظيف أو تدريب تُطلب منك أبدًا", "No hiring/training fees are ever asked of you"),
        ("contract", "العقد والراتب وساعات العمل مكتوبة قبل البدء", "Contract, salary and hours in writing first"),
        ("interview_place", "المقابلة في مقر الشركة أو مكان عام", "Interview at company premises or a public place"),
    ],
    "tickets_events": [
        ("ticket_valid", "التذكرة صالحة للفعالية والتاريخ المعلنين", "Ticket valid for the stated event/date"),
        ("transfer_official", "النقل يتم عبر القناة الرسمية للفعالية", "Transfer via the event's official channel"),
        ("no_duplicate", "التذكرة غير مستخدمة ولا مكررة", "Ticket unused and not duplicated"),
    ],
    "food": [
        ("expiry_clear", "تاريخ الإنتاج والانتهاء واضح وصالح", "Production/expiry dates clear and valid"),
        ("storage", "التخزين والتبريد كانا سليمين", "Storage/refrigeration were proper"),
        ("sealed", "التغليف سليم ومغلق", "Packaging intact and sealed"),
    ],
    "generic": [
        ("as_described", "السلعة مطابقة لوصف الإعلان وصوره",
         "Item matches the listing description and photos"),
        ("works", "السلعة تعمل أو تؤدي غرضها كما هو معلن",
         "Item works / serves its stated purpose"),
        ("no_hidden_damage", "لا عيوب خفية ظاهرة عند الفحص",
         "No hidden defects visible on inspection"),
        ("accessories", "الملحقات المتفق عليها موجودة",
         "Agreed accessories are present"),
    ],
}
# Categories that share a template instead of the generic one.
_TEMPLATE_ALIASES = {
    "equipment": "electronics", "games": "electronics",
    "auctions": "generic", "all": "generic",
}
INSPECTION_ANSWERS = ("pass", "fail", "na")
INSPECTION_TTL = timedelta(days=14)
INSPECTION_MAX_OPEN_PER_USER = 10


def inspection_template(category) -> dict:
    cat = str(category or "").strip().lower()
    key = cat if cat in INSPECTION_TEMPLATES \
        else _TEMPLATE_ALIASES.get(cat, "generic")
    return {
        "category": cat or "generic",
        "template": key,
        "items": [{"key": k, "label_ar": ar, "label_en": en}
                  for k, ar, en in INSPECTION_TEMPLATES[key]],
        "answers": list(INSPECTION_ANSWERS),
    }


def validate_inspection_answers(category, answers) -> dict:
    """Every template item answered pass/fail/na; unknown keys are
    rejected so a client cannot smuggle extra signed text."""
    if not isinstance(answers, dict):
        raise ValueError("inspection_answers_invalid")
    template = inspection_template(category)
    allowed = {item["key"] for item in template["items"]}
    if set(answers.keys()) != allowed:
        raise ValueError("inspection_answers_incomplete")
    out = {}
    for key in sorted(allowed):
        value = str(answers.get(key) or "").strip().lower()
        if value not in INSPECTION_ANSWERS:
            raise ValueError("inspection_answer_invalid")
        out[key] = value
    return out


def inspection_content_hash(listing_id, category, answers,
                            notes) -> str:
    blob = json.dumps(
        {"listing_id": listing_id, "category": category,
         "answers": answers, "notes": notes or ""},
        ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def inspection_signature(user_id, version, content_hash,
                         signed_at_iso) -> str:
    blob = f"inspection:{user_id}:{version}:{content_hash}:" \
           f"{signed_at_iso}"
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


# ------------------------------------------------ community price vote
VOTE_VALUES = ("fair", "expensive")
VOTE_MIN_DISTINCT = 5          # honesty gate: distinct voters
VOTE_MAX_PER_USER_DAY = 20     # anti-manipulation caps
VOTE_MAX_PER_SELLER_DAY = 3    # per voter, per seller, per day
VOTE_WEIGHT_MIN, VOTE_WEIGHT_MAX = 0.5, 2.0
VOTE_PRICE_TOLERANCE = 0.10    # votes die when price moves >10%
VOTE_NEW_ACCOUNT_DAYS = 7


def vote_weight(seriousness_summary, account_created_at,
                now=None) -> float:
    """Weight from the seriousness record, hard-capped. No record
    yet = neutral 1.0 (not zero: new honest users still count);
    a brand-new account is capped at the floor weight so a fresh
    sockpuppet ring cannot outweigh established voters."""
    now = now or datetime.now(timezone.utc)
    summary = seriousness_summary \
        if isinstance(seriousness_summary, dict) else {}
    if summary.get("available") \
            and isinstance(summary.get("score"), (int, float)) \
            and not isinstance(summary.get("score"), bool):
        try:
            raw_score = float(summary["score"])
        except OverflowError:
            raw_score = 100.0 if summary["score"] > 0 else 0.0
        score = max(0.0, min(100.0, raw_score)) \
            if math.isfinite(raw_score) else 0.0
        weight = VOTE_WEIGHT_MIN + (
            (VOTE_WEIGHT_MAX - VOTE_WEIGHT_MIN) * score / 100.0)
    else:
        weight = 1.0
    created = parse_dt(account_created_at)
    if created and now - created < timedelta(
            days=VOTE_NEW_ACCOUNT_DAYS):
        weight = min(weight, VOTE_WEIGHT_MIN)
    return round(max(VOTE_WEIGHT_MIN,
                     min(VOTE_WEIGHT_MAX, weight)), 3)


def _cap_weight_shares(weights, max_share=0.25):
    """Iteratively cap any single voter's effective share of the
    total, so one heavy voter cannot dominate a small sample."""
    eff = [float(w) for w in weights]
    for _ in range(10):
        total = sum(eff)
        if total <= 0:
            break
        cap = total * max_share
        if all(w <= cap + 1e-9 for w in eff):
            break
        eff = [min(w, cap) for w in eff]
    return eff


def price_vote_aggregate(votes, current_price) -> dict:
    """votes: [{user_id, vote, weight, price_at_vote}]. Only votes
    cast near the current price count. Below the distinct-voter
    gate the answer is an honest unavailable with NO counts."""
    gate = {"min_distinct_voters": VOTE_MIN_DISTINCT,
            "basis": "community_votes_weighted_by_seriousness",
            "price_tolerance_pct": int(VOTE_PRICE_TOLERANCE * 100)}
    if not _finite_positive(current_price):
        return {"available": False, "reason": "no_price",
                "gate": gate}
    price = float(current_price)
    by_user = {}
    for row in votes if isinstance(votes, (list, tuple)) else []:
        if not isinstance(row, dict):
            continue
        uid = row.get("user_id")
        vote = str(row.get("vote") or "").lower()
        cast_price = row.get("price_at_vote")
        if not isinstance(uid, (str, int)) \
                or isinstance(uid, bool) or not uid \
                or vote not in VOTE_VALUES \
                or not _finite_positive(cast_price):
            continue
        if abs(float(cast_price) - price) / price \
                > VOTE_PRICE_TOLERANCE:
            continue  # stale: the price being judged has moved
        by_user[uid] = row  # one vote per user; latest row wins
    rows = list(by_user.values())
    if len(rows) < VOTE_MIN_DISTINCT:
        return {"available": False,
                "reason": "insufficient_votes", "gate": gate}
    weights = []
    for row in rows:
        try:
            w = float(row.get("weight") or 1.0)
        except (TypeError, ValueError, OverflowError):
            w = 1.0
        if not math.isfinite(w):
            w = 1.0
        weights.append(max(VOTE_WEIGHT_MIN,
                           min(VOTE_WEIGHT_MAX, w)))
    eff = _cap_weight_shares(weights)
    total = sum(eff)
    fair = sum(w for w, row in zip(eff, rows)
               if row.get("vote") == "fair")
    return {
        "available": True,
        "fair_pct": round(100.0 * fair / total) if total else None,
        "expensive_pct": round(100.0 * (total - fair) / total)
        if total else None,
        "distinct_voters": len(rows),
        "gate": gate,
    }


# ------------------------------------------------- neighborhood heat
HEAT_MIN_DISTINCT_USERS = 10   # honesty gate for private demand
HEAT_MIN_SOURCE_CELL = 5       # per-source breakdown suppression
HEAT_WINDOW_DAYS = 30
HEAT_WANTED_WEIGHT = 1.5       # a wanted post is stronger demand
HEAT_SAVED_WEIGHT = 1.0


def _sample_band(distinct_users: int) -> str:
    if distinct_users < 25:
        return "10-24"
    if distinct_users < 50:
        return "25-49"
    if distinct_users < 100:
        return "50-99"
    return "100+"


def heat_index(saved_user_ids, wanted_user_ids, active_supply) -> dict:
    """Demand vs supply for one city x category. Below the gate:
    honest unavailable, no counts, no index. Above it: a 0-100
    index (demand share of demand+supply), a level, and a sample
    BAND — exact demand counts of private saved searches are
    never published, and a source breakdown cell under
    HEAT_MIN_SOURCE_CELL is suppressed."""
    def _ids(values):
        # Only a real collection of scalar ids counts toward the
        # distinct-user privacy gate: a bare string "abcdefghij"
        # must not mint 10 distinct users by character iteration,
        # a dict must not mint its keys, and a non-iterable stored
        # value must not crash the endpoint.
        if not isinstance(values, (list, tuple, set, frozenset)):
            return set()
        return {str(u) for u in values
                if isinstance(u, (str, int))
                and not isinstance(u, bool) and u}
    saved = _ids(saved_user_ids)
    wanted = _ids(wanted_user_ids)
    distinct = saved | wanted
    gate = {"min_distinct_users": HEAT_MIN_DISTINCT_USERS,
            "window_days": HEAT_WINDOW_DAYS,
            "basis": "saved_searches_and_wanted_posts"}
    if len(distinct) < HEAT_MIN_DISTINCT_USERS:
        return {"available": False,
                "reason": "insufficient_demand_sample",
                "gate": gate}
    try:
        supply = max(0, int(active_supply or 0))
    except (TypeError, ValueError, OverflowError):
        supply = 0
    # A stored count beyond this is corrupt; clamping keeps the
    # demand/(demand+supply) arithmetic from overflowing float.
    supply = min(supply, 10 ** 12)
    demand = (HEAT_SAVED_WEIGHT * len(saved)
              + HEAT_WANTED_WEIGHT * len(wanted))
    index = round(100.0 * demand / (demand + supply)) \
        if (demand + supply) > 0 else 0
    if index >= 75:
        level = "very_hot"
    elif index >= 55:
        level = "hot"
    elif index >= 35:
        level = "warm"
    else:
        level = "cold"
    breakdown = {}
    for name, users in (("saved_searches", saved),
                        ("wanted_posts", wanted)):
        # Suppress small cells: publish a band only when the cell
        # itself clears the minimum, else say nothing about it.
        if len(users) >= HEAT_MIN_SOURCE_CELL:
            breakdown[name] = {"sample_band": _sample_band(
                max(len(users), HEAT_MIN_DISTINCT_USERS))}
    return {
        "available": True,
        "heat_index": index,
        "level": level,
        "sample_band": _sample_band(len(distinct)),
        "active_supply": supply,
        "breakdown": breakdown,
        "gate": gate,
    }


# --------------------------------------------------- structured haggle
HAGGLE_MAX_DISCOUNT_PCT = 90
HAGGLE_MAX_AUTO_COUNTERS = 3   # per buyer x listing x 7 days
HAGGLE_COUNTER_WINDOW_DAYS = 7


def validate_haggle_rule(max_discount_pct, floor_price,
                         asking_price) -> dict:
    """Exactly one of max_discount_pct / floor_price. The floor is
    seller-private: it is stored in its own collection, never on
    the listing document, and never returned to non-owners."""
    if not _finite_positive(asking_price):
        raise ValueError("haggle_no_price")
    asking = float(asking_price)
    if (max_discount_pct is None) == (floor_price is None):
        raise ValueError("haggle_rule_exactly_one")
    if max_discount_pct is not None:
        if isinstance(max_discount_pct, bool) \
                or not _finite_positive(max_discount_pct) \
                or float(max_discount_pct) > HAGGLE_MAX_DISCOUNT_PCT:
            raise ValueError("haggle_pct_range")
        pct = round(float(max_discount_pct), 2)
        return {"mode": "pct", "max_discount_pct": pct,
                "floor_price": round(asking * (100 - pct) / 100.0, 2)}
    if not _finite_positive(floor_price) \
            or float(floor_price) >= asking:
        raise ValueError("haggle_floor_range")
    floor = round(float(floor_price), 2)
    return {"mode": "floor", "floor_price": floor,
            "max_discount_pct": round(
                (1 - floor / asking) * 100, 2)}


def haggle_floor(rule: dict, asking_price) -> Optional[float]:
    """Effective floor at offer time. A pct rule tracks the
    current asking price; a floor rule is fixed but never above
    the current asking price."""
    if not isinstance(rule, dict) or not rule \
            or rule.get("active") is False:
        return None
    if not _finite_positive(asking_price):
        return None
    asking = float(asking_price)
    if rule.get("mode") == "pct" \
            and _finite_positive(rule.get("max_discount_pct")):
        return round(asking * (100 - float(
            rule["max_discount_pct"])) / 100.0, 2)
    if _finite_positive(rule.get("floor_price")):
        return min(round(float(rule["floor_price"]), 2), asking)
    return None


def haggle_decision(rule: dict, asking_price, offer_amount,
                    extra_floor=None) -> Optional[dict]:
    """None = haggle does not intervene (no rule, or the offer is
    at/above the floor and goes to the seller normally).
    Otherwise {outcome: counter|decline, counter_amount?}.
    The counter is the midpoint between offer and asking, raised
    to the floor when the midpoint would cross it — accepting the
    counter is always a price the seller pre-approved. The floor
    itself is never included in the returned dict."""
    floor = haggle_floor(rule, asking_price)
    if floor is None or not _finite_positive(offer_amount):
        return None
    if _finite_positive(extra_floor):
        # A public/hidden minimum-offer floor on the same listing
        # still binds: never counter below it either.
        floor = max(floor, round(float(extra_floor), 2))
    offer = float(offer_amount)
    asking = float(asking_price)
    if offer >= floor:
        return None
    if not rule.get("auto_counter", True):
        return {"outcome": "decline"}
    midpoint = round((offer + asking) / 2.0, 2)
    counter = max(floor, midpoint)
    if counter >= asking:  # degenerate tiny-price guard
        counter = asking
    return {"outcome": "counter", "counter_amount": counter}
