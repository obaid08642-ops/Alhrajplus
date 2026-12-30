"""Reaudit 2026-12-12 gaps: pure logic (no DB, no network).

Owner model is law here: no payments, no escrow/holding, free
unlimited posting, coins are earn-only, total country isolation, and
every derived number is honestly labelled (declared / illustrative /
sample-gated). Endpoint layers in server.py own auth + isolation.

Surfaces:
  bulk import rows (CSV/XML/JSON feed parsing + row validation)
  illustrative finance calculator (user-entered rate; no lender)
  price-trend monthly series (sample-gated medians)
  multi-location search parsing (one country only)
  preset bundle discount tiers
  share pack (WhatsApp/Telegram/Facebook/X + QR payload + poster)
  trade-in difference toward a dealer listing
  seller auto-reply (availability intent + approved template render)
  shared collections validation
  compound/developer entity slug + capsule gate
  Saudi FAL licence full-field validation (declared, never verified)
  showcase / scheduled-renew coin pricing
  seller analytics daily series shaping
"""
from __future__ import annotations

import csv
import io
import math
import re
import statistics
from datetime import datetime, timezone

from defusedxml import ElementTree as SafeET
from defusedxml.common import DefusedXmlException
from urllib.parse import quote

# ---------------------------------------------------------------- utils

def _num(value):
    if isinstance(value, bool):
        return None
    try:
        out = float(str(value).replace(",", "").strip())
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def _int(value, default=None):
    """Malformed stored/user int -> default, never a crash.

    bool is not an int here (True must not read as 1 month/day);
    non-finite floats (inf/nan) and junk strings read as default
    instead of raising OverflowError/ValueError past the callers'
    own validation. Real ints (incl. huge) pass through for the
    callers' range checks/clamps to judge."""
    if isinstance(value, bool) or value is None:
        return default
    if isinstance(value, float):
        return int(value) if math.isfinite(value) else default
    try:
        return int(value)
    except (TypeError, ValueError, OverflowError):
        return default


def _clean_text(value, limit):
    return re.sub(r"\s+", " ", str(value or "")).strip()[:limit]


def _dict_rows(value):
    """Stored row collections only count in list/tuple shape.

    A bare string/dict iterated row-by-row mints character/key
    rows, and one legacy non-dict row must not crash the whole
    aggregate surface."""
    if not isinstance(value, (list, tuple)):
        return []
    return [row for row in value if isinstance(row, dict)]


def _clean_ids(value, limit=80):
    """Id collections only count in list/tuple shape.

    A bare string must never mint single-character listing ids
    (validate_collection/showcase), nor a dict its keys; nested
    containers are not ids."""
    if not isinstance(value, (list, tuple)):
        return []
    ids = []
    for raw in value:
        if isinstance(raw, (dict, list, tuple, set)):
            continue
        cleaned = _clean_text(raw, limit)
        if cleaned and cleaned not in ids:
            ids.append(cleaned)
    return ids


def _seller_key(value):
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        return None
    return value or None


# ------------------------------------------------- finance calculator

def finance_calculator(*, price, down_payment=0, months=12,
                       annual_rate_pct=0, fees=0):
    """Illustrative only: every input is the user's own assumption.

    No lender, no offer, no eligibility claim — arithmetic on numbers
    the user typed, labelled as such in every response."""
    price, down = _num(price), _num(down_payment) or 0.0
    rate, fees = _num(annual_rate_pct), _num(fees) or 0.0
    months = _int(months, 0)
    if price is None or price <= 0:
        raise ValueError("price: يجب أن يكون السعر أكبر من صفر")
    if down < 0 or down >= price:
        raise ValueError("down_payment: المقدم يجب أن يكون أقل من السعر")
    if not (1 <= months <= 360):
        raise ValueError("months: المدة بين شهر و360 شهرًا")
    if rate is None or not (0 <= rate <= 100):
        raise ValueError("annual_rate_pct: النسبة السنوية بين 0 و100")
    if fees < 0 or fees > price:
        raise ValueError("fees: الرسوم غير صالحة")
    principal = price - down
    monthly_rate = rate / 100.0 / 12.0
    if monthly_rate == 0:
        monthly = principal / months
    else:
        monthly = principal * monthly_rate / (
            1 - (1 + monthly_rate) ** -months)
    total_paid = down + fees + monthly * months
    return {
        "illustrative": True,
        "label": "حساب توضيحي بأرقام أدخلتها بنفسك — ليس عرض تمويل "
                 "ولا موافقة من أي جهة",
        "price": round(price, 2),
        "down_payment": round(down, 2),
        "financed_amount": round(principal, 2),
        "months": months,
        "annual_rate_pct": rate,
        "fees": round(fees, 2),
        "monthly_payment": round(monthly, 2),
        "total_cost": round(total_paid, 2),
        "total_interest": round(monthly * months - principal, 2),
    }


# --------------------------------------------------- price trend series

TREND_MIN_PER_MONTH = 5
TREND_MIN_SELLERS = 3
TREND_MAX_MONTHS = 24


def price_trend_series(rows, *, months=12, now=None):
    """Monthly median asking-price series from priced public rows.

    A month publishes only past the honesty gate (>=5 priced listings
    from >=3 distinct sellers); thin months are returned as gated
    with their sample size, never as a median. Asking prices, not
    sold prices — labelled in the payload."""
    now = now or datetime.now(timezone.utc)
    months = max(1, min(_int(months, 12) if months else 12,
                        TREND_MAX_MONTHS))
    buckets: dict[str, dict] = {}
    for row in _dict_rows(rows):
        price = _num(row.get("price"))
        stamp = str(row.get("created_at") or "")[:7]
        if price is None or price <= 0 or not re.match(r"^\d{4}-\d{2}$", stamp):
            continue
        bucket = buckets.setdefault(stamp, {"prices": [], "sellers": set()})
        bucket["prices"].append(price)
        seller = _seller_key(row.get("user_id"))
        if seller is not None:
            bucket["sellers"].add(seller)
    series = []
    year, month = now.year, now.month
    keys = []
    for _ in range(months):
        keys.append(f"{year:04d}-{month:02d}")
        month -= 1
        if month == 0:
            year, month = year - 1, 12
    for key in reversed(keys):
        bucket = buckets.get(key) or {"prices": [], "sellers": set()}
        count, sellers = len(bucket["prices"]), len(bucket["sellers"])
        gated = count < TREND_MIN_PER_MONTH or sellers < TREND_MIN_SELLERS
        series.append({
            "month": key,
            "sample_size": count,
            "distinct_sellers": sellers,
            "median_price": (None if gated else
                             round(statistics.median(bucket["prices"]), 2)),
            "gated": gated,
        })
    published = [p for p in series if not p["gated"]]
    change = None
    if len(published) >= 2 and published[0]["median_price"]:
        change = round(
            (published[-1]["median_price"] - published[0]["median_price"])
            / published[0]["median_price"] * 100, 1)
    return {
        "basis": "asking_prices",
        "label": "وسيط أسعار الإعلانات المعلنة — ليست أسعار بيع مؤكدة",
        "gate": {"min_listings_per_month": TREND_MIN_PER_MONTH,
                 "min_distinct_sellers": TREND_MIN_SELLERS},
        "series": series,
        "change_pct_first_to_last_published": change,
    }


# ------------------------------------------------------- bulk import

BULK_MAX_ROWS = 200
BULK_FIELDS = ("external_id", "title", "description", "price",
               "category", "subcategory", "city", "district",
               "images", "action")
BULK_ACTIONS = ("upsert", "delete")


def parse_bulk_feed(*, csv_text=None, xml_text=None, rows=None):
    """Parse a dealer feed into row dicts. Exactly one source."""
    sources = [bool(csv_text), bool(xml_text), rows is not None]
    if sum(sources) != 1:
        raise ValueError("feed: أرسل مصدرًا واحدًا فقط (CSV أو XML أو صفوف)")
    if rows is not None:
        if not isinstance(rows, list):
            raise ValueError("rows: يجب أن تكون قائمة")
        parsed = [r if isinstance(r, dict) else {} for r in rows]
    elif csv_text:
        if len(csv_text) > 2_000_000:
            raise ValueError("csv: الملف أكبر من الحد المسموح")
        reader = csv.DictReader(io.StringIO(csv_text.lstrip("\ufeff")))
        if not reader.fieldnames:
            raise ValueError("csv: لا يوجد صف عناوين")
        parsed = [dict(r) for r in reader]
    else:
        if len(xml_text) > 2_000_000:
            raise ValueError("xml: الملف أكبر من الحد المسموح")
        # Defence in depth: reject DTD/entity declarations outright
        # (case-insensitive, incl. parameter entities), then parse
        # with defusedxml, which forbids entities/DTD/external refs
        # even if a declaration slips past the textual check.
        if re.search(r"<!\s*(?:DOCTYPE|ENTITY)\b", xml_text, re.IGNORECASE):
            raise ValueError("xml: تعريفات الكيانات غير مسموحة")
        try:
            root = SafeET.fromstring(xml_text)
        except (SafeET.ParseError, DefusedXmlException):
            raise ValueError("xml: صيغة غير صالحة")
        parsed = []
        for item in root.iter("listing"):
            row = {}
            for child in item:
                tag = child.tag.rsplit("}", 1)[-1].strip().lower()
                if tag == "images":
                    row["images"] = [u.text.strip() for u in child
                                     if u.text and u.text.strip()]
                elif tag == "custom_fields":
                    row["custom_fields"] = {
                        c.tag.rsplit("}", 1)[-1]: (c.text or "").strip()
                        for c in child}
                else:
                    row[tag] = (child.text or "").strip()
            parsed.append(row)
    if len(parsed) > BULK_MAX_ROWS:
        raise ValueError(
            f"feed: الحد الأقصى {BULK_MAX_ROWS} صفًا في الدفعة الواحدة")
    return parsed


def validate_bulk_row(row, *, index):
    """Shape validation for preview; full taxonomy/moderation gates
    still run per row at commit through the normal create path."""
    errors = []
    row = row if isinstance(row, dict) else {}
    action = str(row.get("action") or "upsert").strip().lower()
    if action not in BULK_ACTIONS:
        errors.append("action: upsert أو delete فقط")
    external_id = _clean_text(row.get("external_id"), 80)
    if not external_id:
        errors.append("external_id: مطلوب لربط الصف بإعلانك وتحديثه لاحقًا")
    title = _clean_text(row.get("title"), 120)
    description = _clean_text(row.get("description"), 4000)
    category = _clean_text(row.get("category"), 60).lower()
    price = _num(row.get("price"))
    if action == "upsert":
        if len(title) < 4:
            errors.append("title: العنوان قصير جدًا")
        if len(description) < 5:
            errors.append("description: الوصف قصير جدًا")
        if not category:
            errors.append("category: الفئة مطلوبة")
        if row.get("price") not in (None, "") and (price is None or price < 0):
            errors.append("price: سعر غير صالح")
    images = row.get("images") or []
    if isinstance(images, str):
        images = [u.strip() for u in re.split(r"[|,\s]+", images) if u.strip()]
    elif not isinstance(images, (list, tuple)):
        images = []
    images = [str(u).strip() for u in images
              if isinstance(u, str)
              and u.strip().startswith(("https://", "http://"))][:30]
    custom = row.get("custom_fields")
    if not isinstance(custom, dict):
        custom = {}
    # Dealer feeds flatten taxonomy fields as cf_<field> columns.
    for key, value in row.items():
        if str(key).startswith("cf_") and value not in (None, ""):
            custom.setdefault(str(key)[3:], value)
    return {
        "index": index,
        "external_id": external_id,
        "action": action,
        "title": title,
        "description": description,
        "price": price,
        "category": category,
        "subcategory": _clean_text(row.get("subcategory"), 60).lower() or None,
        "city": _clean_text(row.get("city"), 80) or None,
        "district": _clean_text(row.get("district"), 80) or None,
        "images": images,
        "custom_fields": custom,
        "errors": errors,
        "valid": not errors,
    }


def bulk_preview(rows):
    validated = [validate_bulk_row(r, index=i)
                 for i, r in enumerate(
                     rows if isinstance(rows, (list, tuple)) else [])]
    seen, duplicates = set(), []
    for row in validated:
        if row["external_id"] and row["external_id"] in seen:
            duplicates.append(row["external_id"])
            row["errors"].append("external_id: مكرر داخل نفس الدفعة")
            row["valid"] = False
        seen.add(row["external_id"])
    return {
        "rows": validated,
        "total": len(validated),
        "valid": sum(1 for r in validated if r["valid"]),
        "invalid": sum(1 for r in validated if not r["valid"]),
        "duplicate_external_ids": sorted(set(duplicates)),
    }


# ------------------------------------------------- multi-location search

MAX_SEARCH_LOCATIONS = 10


def parse_multi_locations(raw):
    """Comma-separated location ids/names, one country (enforced by
    the endpoint's country filter), capped and de-duplicated."""
    if raw is None:
        return []
    if isinstance(raw, (list, tuple)):
        parts = raw
    elif isinstance(raw, (str, int)) and not isinstance(raw, bool):
        parts = str(raw).split(",")
    else:
        return []
    out = []
    for part in parts:
        if isinstance(part, (dict, list, tuple, set)):
            continue
        value = _clean_text(part, 120)
        if value and value not in out:
            out.append(value)
    if len(out) > MAX_SEARCH_LOCATIONS:
        raise ValueError(
            f"locations: الحد الأقصى {MAX_SEARCH_LOCATIONS} مواقع في البحث")
    return out


# ------------------------------------------------ preset bundle discount

BUNDLE_TIER_COUNTS = (2, 3, 5)


def validate_bundle_preset(tiers):
    """{2: pct, 3: pct, 5: pct} — non-decreasing, 1..90%."""
    if not isinstance(tiers, dict) or not tiers:
        raise ValueError("tiers: حدّد خصمًا واحدًا على الأقل")
    out = {}
    for key, value in tiers.items():
        count = _int(key)
        if count is None:
            raise ValueError("tiers: عدد القطع يجب أن يكون رقمًا")
        pct = _num(value)
        if count not in BUNDLE_TIER_COUNTS:
            raise ValueError("tiers: الشرائح المسموحة 2 أو 3 أو 5+ قطع")
        if pct is None or not (1 <= pct <= 90):
            raise ValueError("tiers: الخصم بين 1 و90 بالمئة")
        out[count] = pct
    ordered = [out[c] for c in sorted(out)]
    if ordered != sorted(ordered):
        raise ValueError("tiers: خصم الشريحة الأكبر لا يقل عن الأصغر")
    return {str(c): out[c] for c in sorted(out)}


def bundle_preset_discount(tiers, item_count):
    """Best applicable preset % for a bundle of item_count, or None."""
    # Stored tiers may be malformed (legacy/admin edits): junk
    # entries are skipped fail-closed, never crash the discount
    # read and never leak a non-finite/>90% discount.
    if not isinstance(tiers, dict):
        return None
    count = _int(item_count)
    if count is None:
        return None
    best = None
    for key, pct in tiers.items():
        threshold, value = _int(key), _num(pct)
        if threshold is None or value is None \
                or not (1 <= value <= 90):
            continue
        if count >= threshold:
            best = max(best or 0, value)
    return best


# ------------------------------------------------------------ share pack

def share_pack(*, url, title, price_text=""):
    url = url if isinstance(url, str) else ""
    text = _clean_text(f"{title} {price_text}".strip(), 200)
    encoded_url, encoded_text = quote(url, safe=""), quote(text, safe="")
    return {
        "url": url,
        "qr_payload": url,
        "poster": {"title": _clean_text(title, 120),
                   "price_text": _clean_text(price_text, 60), "url": url},
        "links": {
            "whatsapp": f"https://wa.me/?text={encoded_text}%20{encoded_url}",
            "telegram": ("https://t.me/share/url?url=" + encoded_url
                         + "&text=" + encoded_text),
            "facebook": ("https://www.facebook.com/sharer/sharer.php?u="
                         + encoded_url),
            "x": ("https://twitter.com/intent/tweet?text=" + encoded_text
                  + "&url=" + encoded_url),
        },
    }


# -------------------------------------------------------------- trade-in

def trade_in_difference(*, listing_price, trade_in_value):
    """Estimated cash difference; both numbers declared/asking, the
    platform holds nothing and guarantees neither value."""
    price, value = _num(listing_price), _num(trade_in_value)
    if price is None or price <= 0:
        raise ValueError("listing_price: سعر الإعلان غير متاح")
    if value is None or value < 0:
        raise ValueError("trade_in_value: قيمة الاستبدال غير صالحة")
    return {
        "listing_price": round(price, 2),
        "trade_in_value_declared": round(value, 2),
        "estimated_difference": round(price - value, 2),
        "label": "فرق تقديري: قيمة الاستبدال كما صرّحت بها، "
                 "والتقييم النهائي عند المعرض بعد المعاينة",
    }


# ------------------------------------------------------------ auto-reply

_AVAILABILITY_RE = re.compile(
    r"(متاح|موجود|لسه|لسا|هل.*متوفر|متوفر|available|still\s+there|"
    r"is\s+it\s+available|مباع|انباع)", re.IGNORECASE)


def is_availability_question(text):
    return bool(_AVAILABILITY_RE.search(str(text or "")[:500]))


AUTO_REPLY_MAX = 500


def render_auto_reply(template, listing):
    """Seller-approved template with listing facts; unknown tokens
    are stripped, never left as raw placeholders."""
    listing = listing if isinstance(listing, dict) else {}
    values = {
        "title": _clean_text(listing.get("title"), 120),
        "price": ("" if listing.get("price") is None
                  else str(listing["price"])),
        "city": _clean_text(listing.get("city"), 80),
    }
    out = str(template or "")[:AUTO_REPLY_MAX]
    for key, value in values.items():
        out = out.replace("{" + key + "}", value)
    out = re.sub(r"\{[a-z_]+\}", "", out)
    return re.sub(r"\s+", " ", out).strip()[:AUTO_REPLY_MAX]


def validate_auto_reply(*, enabled, template):
    template = str(template or "").strip()
    if enabled and not (5 <= len(template) <= AUTO_REPLY_MAX):
        raise ValueError("template: نص الرد الآلي بين 5 و500 حرف")
    if len(template) > AUTO_REPLY_MAX:
        raise ValueError("template: نص الرد الآلي أطول من 500 حرف")
    return {"enabled": bool(enabled), "template": template}


# ------------------------------------------------------ shared collections

COLLECTION_MAX_ITEMS = 100
COLLECTION_MAX_MEMBERS = 20


def validate_collection(*, title, listing_ids=None):
    title = _clean_text(title, 80)
    if len(title) < 2:
        raise ValueError("title: اسم المجموعة قصير جدًا")
    ids = _clean_ids(listing_ids)
    if len(ids) > COLLECTION_MAX_ITEMS:
        raise ValueError(
            f"listing_ids: الحد الأقصى {COLLECTION_MAX_ITEMS} إعلانًا")
    return {"title": title, "listing_ids": ids}


# --------------------------------------------- compound/developer entity

ENTITY_MIN_LISTINGS = 5
ENTITY_MIN_SELLERS = 2


def entity_slug(name):
    slug = re.sub(r"[^\w\u0600-\u06FF]+", "-", str(name or "").strip().lower())
    return slug.strip("-")[:80]


def entity_capsule(rows):
    """Price capsule for a compound/developer page, sample-gated like
    every other aggregate: thin entities show counts, not medians."""
    rows = _dict_rows(rows)
    prices = [p for p in (_num(r.get("price")) for r in rows)
              if p is not None and p > 0]
    sellers = {key for key in (_seller_key(r.get("user_id"))
                               for r in rows) if key is not None}
    gated = (len(rows) < ENTITY_MIN_LISTINGS
             or len(sellers) < ENTITY_MIN_SELLERS or len(prices) < 3)
    return {
        "listing_count": len(rows),
        "distinct_sellers": len(sellers),
        "priced_count": len(prices),
        "median_asking_price": (None if gated
                                else round(statistics.median(prices), 2)),
        "gated": gated,
        "label": "وسيط أسعار معلنة داخل الكيان — ليست أسعار بيع مؤكدة",
    }


# ------------------------------------------------ Saudi FAL licence full

FAL_TYPES = ("brokerage", "marketing", "property_management",
             "facilities_management", "auction")
_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789")


def _digits(value):
    return str(value or "").translate(_DIGITS).replace(" ", "").replace("-", "")


def validate_fal_full(custom_fields, *, today=None):
    """Full FAL field set (SA realestate): licence type, expiry, ad
    licence number, deed/plan numbers. Declared by the advertiser —
    no REGA lookup exists, so nothing here claims verification.
    Returns (cleaned_updates, warnings); raises ValueError on format."""
    cf = custom_fields if isinstance(custom_fields, dict) else {}
    updates, warnings = {}, []
    fal_type = str(cf.get("fal_license_type") or "").strip().lower()
    if fal_type:
        if fal_type not in FAL_TYPES:
            raise ValueError("fal_license_type: نوع ترخيص فال غير صالح")
        updates["fal_license_type"] = fal_type
    for key, label in (("ad_license_number", "رقم ترخيص الإعلان العقاري"),
                       ("deed_number", "رقم الصك"),
                       ("plan_number", "رقم المخطط")):
        raw = _digits(cf.get(key))
        if raw:
            if not raw.isdigit() or not (3 <= len(raw) <= 20):
                raise ValueError(f"{key}: {label} يجب أن يكون أرقامًا")
            updates[key] = raw
    expiry = str(cf.get("fal_expiry_date") or "").strip()
    if expiry:
        try:
            parsed = datetime.strptime(expiry, "%Y-%m-%d").date()
        except ValueError:
            raise ValueError("fal_expiry_date: التاريخ بصيغة YYYY-MM-DD")
        updates["fal_expiry_date"] = expiry
        today = today or datetime.now(timezone.utc).date()
        if parsed < today:
            warnings.append("fal_expired_declared")
    boundaries = _clean_text(cf.get("property_boundaries"), 300)
    if boundaries:
        updates["property_boundaries"] = boundaries
    developer = _clean_text(cf.get("developer_name"), 120)
    if developer:
        updates["developer_name"] = developer
    return updates, warnings


def fal_public_view(custom_fields):
    """What buyers may see: declared numbers, honestly labelled."""
    cf = custom_fields if isinstance(custom_fields, dict) else {}
    if not any(cf.get(k) for k in ("agent_license", "ad_license_number",
                                   "fal_license_type")):
        return None
    return {
        "fal_license_number": cf.get("agent_license"),
        "fal_license_type": cf.get("fal_license_type"),
        "fal_expiry_date": cf.get("fal_expiry_date"),
        "ad_license_number": cf.get("ad_license_number"),
        "deed_number": cf.get("deed_number"),
        "plan_number": cf.get("plan_number"),
        "verified": False,
        "label": "بيانات ترخيص مُصرّح بها من المعلن — لم يتم التحقق "
                 "منها لدى الهيئة العامة للعقار",
    }


# ------------------------------------------- showcase / scheduled renew

SHOWCASE_MAX_LISTINGS = 10
SHOWCASE_DAYS = 7
SHOWCASE_COIN_COST = 150
SCHEDULED_RENEW_COIN_COST = 20


def validate_showcase(listing_ids):
    ids = _clean_ids(listing_ids)
    if not ids:
        raise ValueError("listing_ids: اختر إعلانًا واحدًا على الأقل")
    if len(ids) > SHOWCASE_MAX_LISTINGS:
        raise ValueError(
            f"listing_ids: واجهة المتجر حتى {SHOWCASE_MAX_LISTINGS} إعلانات")
    return ids


def validate_schedule(run_at, *, now=None):
    now = now or datetime.now(timezone.utc)
    try:
        parsed = datetime.fromisoformat(
            str(run_at or "").replace("Z", "+00:00"))
    except ValueError:
        raise ValueError("run_at: وقت غير صالح")
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    if parsed <= now:
        raise ValueError("run_at: الجدولة يجب أن تكون في المستقبل")
    if (parsed - now).days > 90:
        raise ValueError("run_at: الجدولة حتى 90 يومًا كحد أقصى")
    return parsed


# ------------------------------------------------- seller analytics series

def daily_series(events, *, days=30, now=None):
    """Shape impression/view/contact events into a zero-filled daily
    series. Events before recording began simply do not exist — the
    series starts honest, it is never backfilled with estimates."""
    now = now or datetime.now(timezone.utc)
    days = max(1, min(_int(days, 30) if days else 30, 90))
    counts: dict[str, dict] = {}
    for event in _dict_rows(events):
        day = str(event.get("created_at") or event.get("ts") or "")[:10]
        kind = str(event.get("kind") or event.get("type") or "")
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", day):
            continue
        bucket = counts.setdefault(
            day, {"impressions": 0, "views": 0, "contacts": 0})
        if kind in bucket:
            # POST90 coalesced rows carry count>=1; legacy rows
            # have no count and weigh 1. A malformed count must
            # not zero/negate a real event.
            weight = _int(event.get("count"), 1)
            bucket[kind] += max(1, min(weight, 1_000_000))
    from datetime import timedelta
    series = []
    for offset in range(days - 1, -1, -1):
        day = (now - timedelta(days=offset)).date().isoformat()
        series.append({"date": day, **counts.get(
            day, {"impressions": 0, "views": 0, "contacts": 0})})
    return series
