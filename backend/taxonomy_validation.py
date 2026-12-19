"""
Server-side taxonomy validation + legacy normalization (Phase 1, slices 1C/1D).

Pure functions only — no DB, no HTTP. Consumers:
  - server.create_listing / update_listing (1D validation)
  - migrate_taxonomy.py (1C data rewrite; never rejects, reports instead)
  - dual-read query builders for search / price-suggest during transition

Policy (design docs/PHASE1-TAXONOMY-DESIGN-AR.md §3.1 rule 4, §4.2):
  - Option values are stored as stable English keys. Legacy Arabic values
    sent by current clients are accepted and normalized via
    LEGACY_VALUE_ALIASES — never rejected for being Arabic.
  - Legacy field *keys* sent by current clients (make, car_brand,
    rental_or_sale, ...) are renamed to the taxonomy key when that field
    exists in the listing's category.
  - Keys outside the taxonomy that current clients demonstrably send
    (harvested from the 8 Boxes/Cascades components) plus system keys the
    server itself writes are preserved verbatim during the transition.
    Truly unknown keys are rejected on write (422, listed) so new junk
    cannot accumulate; the migration keeps + reports them instead.
  - Required fields (design §3.3 `*`) are enforced on create, with
    legacy equivalents satisfying them. Auctions are exempt: auction
    submission shape is owned by _normalize_auction_submission and the
    current clients send bid_increment/end_time, not the taxonomy's
    min_increment/end_date. Phase 3 slice 3G made auction a format
    over a real category (listing_format.py owns its validation);
    the legacy auctions category stays exempt here.
  - On edit, only provided fields are validated and a legacy Arabic value
    whose alias target is not a valid option anymore is kept verbatim
    (it came from storage; blocking every edit of an old listing would
    trap sellers). Create rejects such values.
"""
from __future__ import annotations

import math
import re
from datetime import date, datetime
from urllib.parse import urlparse

import taxonomy as tx

# Keys the server itself writes into custom_fields, plus auction/story
# flags current clients set. Never taxonomy fields, never rejected.
SYSTEM_CUSTOM_FIELD_KEYS = {
    "model_3d_url", "end_time", "auction_end_at", "bid_increment",
    "current_bid", "is_auction", "is_story", "buy_now_price",
    "reserve_price",
    # Phase 3 slice 3G: auction format over a real category — these are
    # format fields (validated by listing_format), not taxonomy fields
    # of the host category, so they must not 422 as unknown keys there.
    "starting_bid", "min_increment", "auction_duration", "end_date",
    # Phase 3 slice 3B: unified price mode (design §5#8). Stored in
    # custom_fields; `negotiable` is derived from it (derive_from).
    "price_mode",
    # Phase 5 slice 5A: «ملف سيارتي» link — server-resolved trust block,
    # never a taxonomy field; plate/VIN never ride along.
    "car_file_id",
}

# experience range -> experience_level (design §5#16: one question;
# experience_level is derive_from=experience, never asked).
EXPERIENCE_LEVEL_BY_RANGE = {
    "exp_none": "entry", "1_2": "junior", "3_5": "mid",
    "6_10": "senior", "gt_10": "lead",
}

# Legacy field key -> taxonomy field key. Applied only when the target
# field exists in the listing's category; otherwise the key is kept and
# reported by the migration.
LEGACY_FIELD_KEY_ALIASES = {
    "make": "brand",
    "car_brand": "brand",
    "phone_brand": "brand",
    "car_model": "model",
    "phone_model": "model",
    "car_year": "year",
    "car_trim": "trim",
    "job_type": "employment_type",
    "education_level": "education",
    "field": "industry",
    "area": "area_m2",
    "rental_or_sale": "deal_type",
    "listing_type": "deal_type",
    "furnishing": "furnished",
    "air_conditioning": "ac_type",
    "experience_years": "experience",
    "power": "inverter",
    "phone_color": "color",
    "mileage": "kilometers",
    # Phase 4 slice 4J-1: duplicate nationality question merged.
    "nationality_required": "nationality_preference",
}

# Presence of the legacy key satisfies the required taxonomy field even
# though the value vocabularies differ (no value copy).
REQUIRED_SATISFIED_BY = {
    # experience_level no longer satisfies `experience`: it is derived
    # from experience only, never client-writable (closure audit D19).
    "end_date": ("end_time", "auction_end_at"),
    "min_increment": ("bid_increment",),
    # A disclosed salary ceiling alone satisfies salary disclosure.
    "salary_min": ("salary_max",),
}

# Keys current web/mobile clients send that are not taxonomy fields and
# have no rename target (harvested 2026-12-10 from CategoryCascades,
# JobsRealEstateBoxes, AuctionsServicesBoxes, AnimalsEquipmentBoxes and
# their mobile mirrors). Preserved verbatim during transition; the
# migration reports their counts so Phase 4/6 can retire them.
KNOWN_LEGACY_FIELD_KEYS = {
    "age", "animal_type", "building_age", "company_verified", "edu_level",
    "edu_subject", "game_type", "kind", "location", "ownership_document",
    "pet_type", "property_type", "salary_currency", "salary_range",
    "seal_status", "service_type", "usage_hours",
    # Legacy identifier sources: _identifier_updates validates and
    # masks cf.vin/cf.imei; rejecting them here as unknown broke
    # that documented path with a 422 before masking could run.
    "vin", "imei",
} | set(tx.LEGACY_VALUE_ALIASES)

_ARABIC_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789")


def category_fields(category_key):
    cat = tx.get_category(category_key)
    return list(cat["fields"]) if cat else []


def applicable_fields(category_key, subcategory_key, country=None,
                      post_type=None):
    """Fields applying to this subcategory (subcategory-less fields always).

    Country-scoped fields (dialect spec §2) apply only in their countries;
    country=None keeps the generic behaviour for migration/admin paths.
    `post_type` (Phase 4 slice 4J-1) filters intent variants: fields whose
    visible_when pins post_type apply only to that intent.
    """
    out = []
    for f in category_fields(category_key):
        subs = f.get("subcategories")
        if subs and not (subcategory_key and subcategory_key in subs):
            continue
        if country and not tx.node_visible_in_country(f, country):
            continue
        vw = f.get("visible_when") or {}
        if post_type and vw.get("field") == "post_type" and \
                post_type not in (vw.get("in") or []):
            continue
        out.append(f)
    return out


# ============================================================================
# Jobs legacy transforms + intent variants (Phase 4 slice 4J-1)
# ============================================================================
_REMOTE_ALLOWED_TO_WORKPLACE = {
    "yes": "remote", "hybrid_work": "hybrid", "no": "on_site",
    "نعم": "remote", "هجين": "hybrid", "لا": "on_site",
}
_VISA_STATUS_TO_IQAMA = {
    "provided": "new_visa", "transfer": "transferable",
    "not_required": "not_required",
    "تأشيرة متوفرة": "new_visa", "نقل كفالة": "transferable",
    "لا تتطلب": "not_required",
    # "unspecified" carries no information: dropped, reported by migration.
}
_SKILL_TAG_SPLIT = re.compile(r"[,،;؛|/\n]+")


def _skill_key_by_label():
    out = {}
    for key in tx._SKILL_KEYS:
        out[key] = key
        out[tx.OPTION_LABELS[key]["ar"]] = key
        out[tx.OPTION_LABELS[key]["en"].lower()] = key
    return out


def parse_skill_tags(value):
    """Free-text/list skills -> (catalog_keys, free_tags) normalized.

    Catalog matches by stable key or Arabic/English label; the rest are
    free tags, trimmed and de-duplicated case-insensitively.
    """
    if value is None:
        return [], []
    items = value if isinstance(value, list) else _SKILL_TAG_SPLIT.split(str(value))
    by_label = _skill_key_by_label()
    keys, free, seen = [], [], set()
    for item in items:
        if not isinstance(item, str):
            continue
        tag = item.strip()
        if not tag:
            continue
        hit = by_label.get(tag) or by_label.get(tag.lower())
        if hit:
            if hit not in keys:
                keys.append(hit)
        elif tag.lower() not in seen:
            seen.add(tag.lower())
            free.append(tag)
    return keys, free


def normalize_jobs_legacy(cf, intent=None):
    """Rewrite pre-4J-1 jobs custom_fields keys/values in place copy.

    Returns (cf, transformed) where transformed lists "old->new" / dropped
    keys for migration reporting. Never invents data: unmapped values are
    left for the caller to keep + report (migration) or reject (create).
    """
    cf = dict(cf or {})
    transformed = []
    if "remote_allowed" in cf and not _is_empty(cf.get("remote_allowed")):
        mapped = _REMOTE_ALLOWED_TO_WORKPLACE.get(
            str(cf["remote_allowed"]).strip())
        if mapped and _is_empty(cf.get("workplace_type")):
            cf["workplace_type"] = mapped
            transformed.append("remote_allowed->workplace_type")
        if mapped:
            cf.pop("remote_allowed")
    if "visa_status" in cf and not _is_empty(cf.get("visa_status")):
        mapped = _VISA_STATUS_TO_IQAMA.get(str(cf["visa_status"]).strip())
        if mapped and _is_empty(cf.get("transferable_iqama")):
            cf["transferable_iqama"] = mapped
            transformed.append("visa_status->transferable_iqama")
        elif str(cf["visa_status"]).strip() in ("unspecified", "غير محدد"):
            transformed.append("visa_status(dropped:unspecified)")
            cf.pop("visa_status")
        if mapped:
            cf.pop("visa_status", None)
    # employment_type=remote was a second remote question: it is workplace.
    if str(cf.get("employment_type") or "").strip() in ("remote", "عن بُعد"):
        if _is_empty(cf.get("workplace_type")):
            cf["workplace_type"] = "remote"
        cf.pop("employment_type")
        transformed.append("employment_type=remote->workplace_type")
    if intent == "seeker":
        # Legacy seekers stored expected pay in the offer salary fields.
        for old, new in (("salary_min", "expected_salary_min"),
                         ("salary_max", "expected_salary_max")):
            if not _is_empty(cf.get(old)) and _is_empty(cf.get(new)):
                cf[new] = cf.pop(old)
                transformed.append(f"{old}->{new}")
    if "negotiable" in cf:
        # Salary negotiability is salary_mode now; the price flag is
        # meaningless on jobs (originals preserved by migration).
        cf.pop("negotiable")
        transformed.append("negotiable(dropped:jobs)")
    # skills: free text / mixed list -> catalog keys + normalized free tags.
    if "skills" in cf and not _is_empty(cf.get("skills")):
        keys, free = parse_skill_tags(cf["skills"])
        existing_other = cf.get("skills_other")
        if existing_other:
            _k, more = parse_skill_tags(existing_other)
            for tag in more:
                if tag.lower() not in {t.lower() for t in free}:
                    free.append(tag)
            keys = list(dict.fromkeys(keys + _k))
        if keys:
            cf["skills"] = keys
        else:
            cf.pop("skills", None)
        if free:
            cf["skills_other"] = "، ".join(free)
        elif "skills_other" in cf:
            cf.pop("skills_other", None)
        transformed.append("skills->tags")
    elif "skills_other" in cf and not _is_empty(cf.get("skills_other")):
        keys, free = parse_skill_tags(cf["skills_other"])
        if keys:
            merged = list(dict.fromkeys(
                (cf.get("skills") or []) + keys)) \
                if isinstance(cf.get("skills"), list) else keys
            cf["skills"] = merged
        if free:
            cf["skills_other"] = "، ".join(free)
        else:
            cf.pop("skills_other", None)
    return cf, transformed


def jobs_intent(subcategory_key, cf):
    """offer/seeker from post_type, falling back to legacy subcategory."""
    value = str((cf or {}).get("post_type") or "").strip().lower()
    value = {"عرض وظيفة": "offer", "باحث عن عمل": "seeker"}.get(value, value)
    if value in ("offer", "seeker"):
        return value
    if subcategory_key == "job_seeker":
        return "seeker"
    if subcategory_key == "job_offer":
        return "offer"
    return None


def field_definition(category_key, subcategory_key, field_key):
    """Best definition for a field key in a category (applicable wins)."""
    fallback = None
    for f in category_fields(category_key):
        if f["key"] != field_key:
            continue
        subs = f.get("subcategories")
        if not subs or (subcategory_key and subcategory_key in subs):
            return f
        fallback = fallback or f
    return fallback


def valid_option_keys(field):
    keys = {o["key"] for o in field.get("options") or []}
    if field.get("catalog") in tx.CATALOGS:
        keys |= {e["key"] for e in tx._catalog_entries(field["catalog"])}
    return keys


def _coerce_number(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        # NaN/Inf are never valid field values (closure audit D10).
        # math.isfinite() raises OverflowError on a huge JSON int
        # (e.g. 10**400) instead of returning False — that must be a
        # validation error (422), not an uncaught crash (500).
        try:
            return value if math.isfinite(value) else None
        except OverflowError:
            return None
    if isinstance(value, str):
        text = value.strip().translate(_ARABIC_DIGITS).replace(",", "")
        if not text:
            return None
        try:
            return int(text)
        except ValueError:
            try:
                num = float(text)
            except ValueError:
                return None
            return num if math.isfinite(num) else None
    return None


def normalize_value(field, value):
    """(ok, normalized, error) for one value against its field definition.

    Legacy Arabic option values normalize to the stable key. Catalog
    values that are unknown are accepted verbatim (design rule 6: never
    block posting because a catalog lacks an item; `other` + `*_other`
    is the escape hatch, free text is the legacy reality).
    """
    ftype = field["type"]
    key = field["key"]
    if ftype in ("select", "catalog"):
        if not isinstance(value, str) or not value.strip():
            return False, value, f"{key}: قيمة غير صالحة"
        value = value.strip()
        valid = valid_option_keys(field)
        if value in valid:
            return True, value, None
        target = tx.LEGACY_VALUE_ALIASES.get(key, {}).get(value)
        if target is not None and target in valid:
            return True, target, None
        # Transition: legacy values whose stable key is real vocabulary
        # but outside this category's option subset (condition=مستعمل ->
        # used on cars, جديد -> new on phones) still normalize to the
        # stable key instead of rejecting current clients / stranding
        # stored listings. Display labels exist in OPTION_LABELS.
        if target is not None and target in tx.OPTION_LABELS:
            return True, target, None
        if value in tx.OPTION_LABELS:
            return True, value, None
        if ftype == "catalog":
            # cars/phones catalogs delegate to catalogs.py; brand/model
            # names are stored verbatim there. Arabic make names alias
            # to the catalog name above when known.
            if target is not None:
                return True, target, None
            return True, value, None
        return False, value, f"{key}: قيمة غير معروفة «{value}»"
    if ftype == "multi":
        items = value if isinstance(value, list) else [value]
        valid = valid_option_keys(field)
        out = []
        for item in items:
            if not isinstance(item, str) or not item.strip():
                return False, value, f"{key}: قيمة غير صالحة"
            item = item.strip()
            if item in valid:
                out.append(item)
                continue
            target = tx.LEGACY_VALUE_ALIASES.get(key, {}).get(item)
            if target is not None and target in valid:
                out.append(target)
                continue
            return False, value, f"{key}: قيمة غير معروفة «{item}»"
        return True, out, None
    if ftype == "boolean":
        if isinstance(value, bool):
            return True, value, None
        # Alias keys are strings; a dict/list value must fall through to
        # the 422 below, not crash the lookup as unhashable (500).
        target = tx.LEGACY_VALUE_ALIASES.get(key, {}).get(value) \
            if isinstance(value, str) else None
        if isinstance(target, bool):
            return True, target, None
        if isinstance(value, str) and value.strip().lower() in ("true", "false"):
            return True, value.strip().lower() == "true", None
        if value in (0, 1):
            return True, bool(value), None
        return False, value, f"{key}: يجب أن تكون نعم/لا"
    if ftype == "number":
        num = _coerce_number(value)
        if num is None:
            return False, value, f"{key}: يجب أن يكون رقمًا"
        if "min" in field and num < field["min"]:
            return False, value, f"{key}: أقل من الحد الأدنى {field['min']}"
        if "max" in field and num > field["max"]:
            return False, value, f"{key}: أكبر من الحد الأقصى {field['max']}"
        return True, num, None
    if ftype == "date":
        if not isinstance(value, str):
            return False, value, f"{key}: تاريخ غير صالح"
        try:
            date.fromisoformat(value.strip()[:10])
        except ValueError:
            return False, value, f"{key}: تاريخ غير صالح"
        return True, value.strip(), None
    if ftype == "datetime":
        if not isinstance(value, str):
            return False, value, f"{key}: تاريخ/وقت غير صالح"
        try:
            datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError:
            return False, value, f"{key}: تاريخ/وقت غير صالح"
        return True, value.strip(), None
    if ftype == "url":
        # URL fields (portfolio_url, virtual_tour_url,
        # inspection_report_url) are rendered to other users as
        # href/Linking targets, so a bare ^https?:// prefix is not
        # enough: it admits userinfo phishing shapes
        # (https://trusted@evil), hostless "https://", and
        # whitespace/control smuggling. Mirror
        # job_applications.validate_resume_url.
        if not isinstance(value, str):
            return False, value, f"{key}: رابط غير صالح"
        url = value.strip()
        if not url or len(url) > 2000 or any(
                ord(c) <= 32 or ord(c) == 127 for c in url):
            return False, value, f"{key}: رابط غير صالح"
        try:
            parsed = urlparse(url)
            # .port raises ValueError on an out-of-range port;
            # urlparse itself raises on a malformed IPv6 literal.
            _ = parsed.port
        except ValueError:
            return False, value, f"{key}: رابط غير صالح"
        if parsed.scheme not in ("https", "http") \
                or not parsed.hostname \
                or parsed.username or parsed.password:
            return False, value, f"{key}: رابط غير صالح"
        return True, url, None
    # text
    if not isinstance(value, str):
        return False, value, f"{key}: يجب أن يكون نصًا"
    return True, value.strip(), None


def _scoped_value_nodes(field):
    """Option/catalog-entry nodes of a field keyed by stable key."""
    nodes = {o["key"]: o for o in field.get("options") or []}
    if field.get("catalog") in tx.CATALOGS:
        for e in tx._catalog_entries(field["catalog"]):
            nodes.setdefault(e["key"], e)
    return nodes


def _country_inapplicable_values(field, normalized, country):
    nodes = _scoped_value_nodes(field)
    values = normalized if isinstance(normalized, list) else [normalized]
    return [str(v) for v in values
            if v in nodes and not tx.node_visible_in_country(nodes[v], country)]


def _strip_country_inapplicable(field, normalized, country):
    nodes = _scoped_value_nodes(field)
    if isinstance(normalized, list):
        return [v for v in normalized
                if v not in nodes or tx.node_visible_in_country(nodes[v], country)]
    return None


def _is_empty(value):
    return value is None or value == "" or value == []


# Auction-owned system keys (mirror listing_format.AUCTION_CUSTOM_FIELD_KEYS;
# duplicated to keep this module import-cycle free).
AUCTION_SYSTEM_KEYS = {
    "starting_bid", "reserve_price", "buy_now_price", "min_increment",
    "bid_increment", "auction_duration", "end_date", "end_time",
    "auction_end_at", "current_bid", "is_auction",
}


def _contains_nonfinite(value) -> bool:
    if isinstance(value, float):
        return not math.isfinite(value)
    if isinstance(value, (list, tuple)):
        return any(_contains_nonfinite(v) for v in value)
    if isinstance(value, dict):
        return any(_contains_nonfinite(v) for v in value.values())
    return False


def validate_custom_fields(category_key, subcategory_key, custom_fields,
                           *, enforce_required=False, edit=False, country=None,
                           listing_format=None):
    """Normalize + validate custom_fields for create/edit.

    Returns (normalized_dict, errors). Errors are Arabic, field-prefixed,
    ready for a 422 detail. Unknown keys (not taxonomy, not known-legacy,
    not system, not `<known>_other`) are collected into one error listing
    them. Empty values are dropped.

    Country policy (dialect spec §3.1): `country` is the listing's
    server-side account country, never a client parameter. A field (or
    option/catalog entry) scoped to other countries is rejected on create
    (422, listed) and stripped silently on edit, so pre-scoping stored
    listings stay editable. Required fields are only required where the
    field applies.

    `listing_format` (closure audit D10): when the caller knows the
    posting format, auction system keys are stripped on standard/story
    listings (never client-writable there) and `current_bid`/`is_story`
    are stripped on auctions. ``None`` keeps the legacy preserve-all
    behaviour for migration/admin paths. `experience_level` is always
    derived from `experience`, never accepted from the client (D19).
    """
    cf = dict(custom_fields or {})
    errors = []
    out = {}
    jobs_intent_value = None
    if category_key == "jobs":
        jobs_intent_value = jobs_intent(subcategory_key, cf)
        cf, _transformed = normalize_jobs_legacy(cf, jobs_intent_value)

    # 1) Rename legacy field keys when the target exists in this category.
    for legacy_key, target_key in LEGACY_FIELD_KEY_ALIASES.items():
        if legacy_key not in cf or _is_empty(cf.get(legacy_key)):
            continue
        target_field = field_definition(category_key, subcategory_key, target_key)
        if target_field is None:
            continue
        # Rename only when the value actually fits the target field
        # (mileage bucket strings do not fit kilometers:number; they stay
        # under the legacy key, preserved + reported by migration).
        if not normalize_value(target_field, cf[legacy_key])[0] and \
                _is_empty(cf.get(target_key)):
            continue
        if _is_empty(cf.get(target_key)):
            cf[target_key] = cf.pop(legacy_key)
        # Both present: taxonomy key wins; legacy duplicate is dropped
        # (migration preserves originals in custom_fields_legacy).
        else:
            cf.pop(legacy_key)

    known_keys = {f["key"] for f in category_fields(category_key)}
    unknown = []
    for key, value in cf.items():
        if _is_empty(value):
            continue
        if _contains_nonfinite(value):
            errors.append(f"{key}: قيمة رقمية غير صالحة")
            continue
        if key == "experience_level":
            # Derived only (D19): dropped here, recomputed below from
            # `experience` when present; without it, it does not exist.
            continue
        if key in SYSTEM_CUSTOM_FIELD_KEYS:
            if listing_format in ("standard", "story") and (
                    key in AUCTION_SYSTEM_KEYS
                    or (key == "is_story" and listing_format == "standard")):
                continue  # stale/system key: stripped, not stored
            if listing_format == "auction" and key in (
                    "current_bid", "is_story"):
                continue  # server-owned / wrong-format flag
            # Auction duration legacy Arabic spellings normalize to the
            # stable key even though the field is format-owned (3G).
            if key == "auction_duration" and isinstance(value, str):
                value = {"3 أيام": "3_days", "5 أيام": "5_days",
                         "7 أيام": "7_days"}.get(value.strip(), value)
            out[key] = value
            continue
        if key.endswith("_other") and key[:-6] in known_keys:
            if isinstance(value, str):
                out[key] = value.strip()
            else:
                errors.append(f"{key}: يجب أن يكون نصًا")
            continue
        field = field_definition(category_key, subcategory_key, key)
        if field is None:
            if key in KNOWN_LEGACY_FIELD_KEYS:
                out[key] = value
            else:
                unknown.append(key)
            continue
        if country and not tx.node_visible_in_country(field, country):
            if not edit:
                errors.append(f"{key}: حقل غير متاح في دولة الإعلان")
            # edit: strip silently (stored pre-scoping value)
            continue
        # Intent variants (4J-1): a seeker is never asked company/deadline/
        # CV-required; an employer is never asked expected salary/notice.
        # Create rejects the wrong-intent field, edit strips it (stored
        # pre-variant listings stay editable).
        vw = field.get("visible_when") or {}
        if jobs_intent_value and vw.get("field") == "post_type" and \
                jobs_intent_value not in (vw.get("in") or []):
            if not edit:
                errors.append(
                    f"{key}: حقل لا ينطبق على نوع الإعلان ({jobs_intent_value})")
            continue
        ok, normalized, error = normalize_value(field, value)
        if ok and country:
            bad = _country_inapplicable_values(field, normalized, country)
            if bad:
                if not edit:
                    errors.append(
                        f"{key}: قيمة غير متاحة في دولة الإعلان: {', '.join(bad)}")
                    continue
                normalized = _strip_country_inapplicable(field, normalized, country)
                if _is_empty(normalized):
                    continue
        if ok:
            out[key] = normalized
        elif edit and isinstance(value, str) and \
                value.strip() in tx.LEGACY_VALUE_ALIASES.get(key, {}):
            # Stored legacy value whose alias target left the option list
            # (e.g. storage=آخر). Keep verbatim so old listings stay
            # editable; migration reports these counts.
            out[key] = value
        else:
            errors.append(error)
    if unknown:
        errors.append("حقول غير معروفة: " + ", ".join(sorted(unknown)))

    # 1b) Derived fields (Phase 3 slice 3B, design §5): never asked,
    # computed here so filters keep working on one consistent value.
    if category_key == "jobs" and out.get("experience") in \
            EXPERIENCE_LEVEL_BY_RANGE:
        out["experience_level"] = \
            EXPERIENCE_LEVEL_BY_RANGE[out["experience"]]
    if category_key == "jobs":
        # industry derives from the sector subcategory (never asked twice);
        # legacy/general subcategories keep a provided industry verbatim.
        sector_industry = tx.JOB_SECTOR_TO_INDUSTRY.get(subcategory_key or "")
        if sector_industry and subcategory_key != "general_jobs":
            out["industry"] = sector_industry
        # No-fee job rule (axis 1/5): salary disclosure is
        # mandatory for offers, so disclosed numbers win over a
        # legacy "after interview" mode instead of being dropped.
        if out.get("salary_mode") == "after_interview" and (
                out.get("salary_min") or out.get("salary_max")):
            out["salary_mode"] = "disclosed"
        # Skills cap (competitor anti-bloat): catalog + free tags <= 8.
        skill_count = len(out.get("skills") or []) + len(
            parse_skill_tags(out.get("skills_other"))[1])
        if skill_count > 8:
            if edit:
                free = parse_skill_tags(out.get("skills_other"))[1]
                keep = max(0, 8 - len(out.get("skills") or []))
                if keep:
                    out["skills_other"] = "، ".join(free[:keep])
                else:
                    out.pop("skills_other", None)
                    out["skills"] = (out.get("skills") or [])[:8]
            else:
                errors.append("skills: حد أقصى 8 مهارات")
    price_mode = out.get("price_mode")
    if price_mode is not None:
        if price_mode not in tx.PRICE_MODES:
            errors.append(
                f"price_mode: قيمة غير صالحة ({', '.join(tx.PRICE_MODES)})")
            out.pop("price_mode", None)
        elif field_definition(category_key, subcategory_key,
                              "negotiable") is not None:
            out["negotiable"] = price_mode == "negotiable"

    # 2) Required fields (create only; auctions exempt, see module doc).
    if enforce_required and category_key != "auctions":
        for field in applicable_fields(category_key, subcategory_key, country,
                                       post_type=jobs_intent_value):
            if not field.get("required"):
                continue
            if not _is_empty(out.get(field["key"])):
                continue
            if any(not _is_empty(out.get(k))
                   for k in REQUIRED_SATISFIED_BY.get(field["key"], ())):
                continue
            errors.append(f"{field['key']}: حقل مطلوب")
    return out, errors


# ============================================================================
# Price-mode / post-type relations + category-change remap (closure D14/D19)
# ============================================================================
POST_TYPE_VALUES = ("offer", "request", "seeker", "lost_item", "found_item")


def normalize_price_mode_relation(custom_fields, price, *,
                                  require_price=False):
    """price_mode <-> price relation (D19). Returns (cf, price, errors).

    Documented choices: ``free`` forces price=0; ``on_request`` stores
    price=None (a number next to "price on request" is contradictory
    display data); ``fixed``/``negotiable`` require price>0 when
    ``require_price`` (create, or an edit that changes the mode/price —
    legacy edits that touch neither stay exempt). No price_mode at all
    keeps the legacy semantics (price optional). NaN/Inf price errors.
    """
    cf = dict(custom_fields or {})
    errors = []
    if isinstance(price, float) and not math.isfinite(price):
        return cf, price, ["price: قيمة رقمية غير صالحة"]
    mode = cf.get("price_mode")
    if mode is None:
        return cf, price, errors
    if mode not in tx.PRICE_MODES:
        return cf, price, [
            f"price_mode: قيمة غير صالحة ({', '.join(tx.PRICE_MODES)})"]
    if mode == "free":
        price = 0
    elif mode == "on_request":
        price = None
    elif require_price and not (isinstance(price, (int, float))
                                and not isinstance(price, bool)
                                and price > 0):
        errors.append("price: أدخل سعرًا أكبر من صفر لهذا النوع من التسعير")
    return cf, price, errors


def sync_post_type(category_key, subcategory_key, custom_fields, post_type):
    """Single source for post_type (D19). Returns (cf, post_type, errors).

    ``custom_fields.post_type`` wins when present (it is the taxonomy
    field for jobs/services/all and what filters read); the top-level
    column is then synced from it. When only the top level is sent and
    the category has the field, it is mirrored into custom_fields.
    Either way the value must be a known post type, and valid for the
    category's field when the category defines one.
    """
    cf = dict(custom_fields or {})
    errors = []
    field = field_definition(category_key, subcategory_key, "post_type")
    valid_for_field = ({o["key"] for o in field.get("options") or []}
                       if field else set())
    cf_value = cf.get("post_type")
    top_value = str(post_type).strip().lower() if post_type else None
    if isinstance(cf_value, str):
        cf_value = cf_value.strip().lower() or None
    elif cf_value is not None:
        errors.append("post_type: قيمة غير صالحة")
        cf_value = None
    chosen = cf_value or top_value
    if chosen is None:
        cf.pop("post_type", None)
        return cf, None, errors
    if chosen not in POST_TYPE_VALUES:
        errors.append(
            f"post_type: قيمة غير صالحة ({', '.join(POST_TYPE_VALUES)})")
        return cf, top_value, errors
    if valid_for_field and chosen not in valid_for_field:
        errors.append(
            f"post_type: قيمة غير متاحة لهذه الفئة "
            f"({', '.join(sorted(valid_for_field))})")
        return cf, top_value, errors
    if field is not None:
        cf["post_type"] = chosen
    elif cf_value is not None:
        # Category without the field: top level is the only store; do
        # not leave a duplicate custom_fields copy to drift.
        cf.pop("post_type", None)
    return cf, chosen, errors


def remap_custom_fields(new_category, new_subcategory, custom_fields, *,
                        country=None, listing_format=None):
    """Category-change remap (D14). Returns (kept, dropped_keys).

    Each stored/provided key is validated against the *new* category;
    legacy keys that rename to a field the new category knows are kept
    under the new key (make -> brand), keys the new category does not
    know (or whose value does not validate there) are dropped and
    reported by their original key. System keys follow the resulting
    format: auction keys survive only on auctions, ``current_bid`` and
    derived ``experience_level`` never carry over as client data.
    """
    kept: dict = {}
    dropped: list = []
    for key, value in dict(custom_fields or {}).items():
        if _is_empty(value) or key in ("current_bid", "experience_level"):
            continue
        if key in AUCTION_SYSTEM_KEYS and listing_format != "auction":
            dropped.append(key)
            continue
        # Known-legacy preservation must not smuggle another category's
        # fields across a category change (rooms into cars): the key (or
        # its rename target) must be a field/system key of the new
        # category, else it is dropped + reported.
        candidates = {key, LEGACY_FIELD_KEY_ALIASES.get(key)}
        if key not in SYSTEM_CUSTOM_FIELD_KEYS and not any(
                c and field_definition(new_category, new_subcategory, c)
                for c in candidates) and not (
                key.endswith("_other") and field_definition(
                    new_category, new_subcategory, key[:-6])):
            dropped.append(key)
            continue
        one, one_errors = validate_custom_fields(
            new_category, new_subcategory, {key: value}, edit=True,
            country=country, listing_format=listing_format)
        if one_errors or not one:
            dropped.append(key)
        else:
            kept.update(one)  # renamed key (make -> brand) lands here
    return kept, dropped


# ============================================================================
# Dual-read helpers (transition: stored data may hold legacy or new values)
# ============================================================================
def category_match_values(category_key):
    """Stored category values that mean `category_key` (new + legacy)."""
    resolved = tx.resolve_category_key(category_key)
    values = {resolved}
    for old, new in tx.CATEGORY_MIGRATION.items():
        if new == resolved:
            values.add(old)
    return sorted(values)


def subcategory_match_values(category_key, subcategory_key):
    """Stored subcategory values that mean the resolved subcategory."""
    resolved = tx.resolve_subcategory(category_key, subcategory_key)
    if not resolved:
        return [subcategory_key] if subcategory_key else []
    new_cat, new_sub, _ = resolved
    values = {new_sub}
    for (old_cat, old_sub), (cat, sub, _extra) in tx.SUBCATEGORY_MIGRATION.items():
        if cat == new_cat and sub == new_sub:
            values.add(old_sub)
    return sorted(values)


def equivalent_field_keys(field_key):
    """Taxonomy key + legacy keys that stored the same field."""
    keys = {field_key}
    for legacy, target in LEGACY_FIELD_KEY_ALIASES.items():
        if target == field_key:
            keys.add(legacy)
    if field_key in LEGACY_FIELD_KEY_ALIASES:
        keys.add(LEGACY_FIELD_KEY_ALIASES[field_key])
    return sorted(keys)


def custom_field_match_values(field_key, value):
    """Stored values meaning `value` for a field (stable + legacy Arabic).

    Accepts the value in either form: a stable key expands to its legacy
    aliases; a legacy Arabic value expands to itself + its stable key.
    Numbers match both numeric and string storage.
    """
    values = []
    def add(v):
        if v not in values:
            values.append(v)
    add(value)
    aliases = tx.LEGACY_VALUE_ALIASES.get(field_key, {})
    target = aliases.get(value)
    if target is not None:
        add(target)
        for legacy, stable in aliases.items():
            if stable == target:
                add(legacy)
    else:
        for legacy, stable in aliases.items():
            if stable == value:
                add(legacy)
    num = _coerce_number(value)
    if num is not None:
        add(num)
        add(str(num))
    return values


def custom_field_query(field_key, value):
    """Mongo clause matching a custom field across legacy keys/values."""
    values = custom_field_match_values(field_key, value)
    clauses = [{f"custom_fields.{k}": {"$in": values}}
               for k in equivalent_field_keys(field_key)]
    return clauses[0] if len(clauses) == 1 else {"$or": clauses}


# ============================================================================
# Generated search filters (Phase 1 slice 1G)
#
# Clients send taxonomy filters as bracketed query params on GET /listings:
#   cf[transmission]=automatic        select/multi/catalog (comma = any-of)
#   cf[negotiable]=true               boolean
#   cf[year][min]=2018&cf[year][max]=2022   number/date range
#   cf[brand]=Toyota&cf[model]=Camry  catalog cascade values
# Only fields marked `filterable` in the taxonomy definition are accepted
# (design §3.1 rule 3: filters = fields, whitelist from the definition).
# Unknown / non-filterable keys and unknown select values raise ValueError
# -> HTTP 422 in server.py, matching the write-side validation policy
# instead of silently ignoring a filter the user believes is applied.
# Stored legacy Arabic values dual-read via custom_field_query aliases.
# ============================================================================

_CF_PARAM_RE = re.compile(r"^cf\[([a-z0-9_]+)\](?:\[(min|max)\])?$")
MAX_CUSTOM_FIELD_FILTERS = 20


def parse_custom_field_params(pairs):
    """[(key, value), ...] query pairs -> {field: {"value"/"min"/"max": str}}.

    Non-cf params are ignored. Repeated cf[field] params accumulate as a
    comma-joined any-of list.
    """
    out = {}
    for key, value in pairs:
        m = _CF_PARAM_RE.match(str(key))
        if not m:
            continue
        field_key, bound = m.group(1), m.group(2) or "value"
        value = str(value).strip()
        if not value:
            continue
        slot = out.setdefault(field_key, {})
        if bound == "value" and slot.get("value"):
            slot["value"] = slot["value"] + "," + value
        else:
            slot[bound] = value
    return out


def _filter_field_defs(category_key, field_key):
    """All definitions of a field key (variants) in scope for filtering."""
    if category_key:
        cat = tx.get_category(tx.resolve_category_key(category_key))
        cats = [cat] if cat else []
    else:
        cats = list(tx.TAXONOMY)
    defs = []
    for cat in cats:
        if not cat:
            continue
        for f in cat["fields"]:
            if f["key"] == field_key and f.get("filterable"):
                defs.append(f)
    return defs


def _numeric_range_clause(field_key, lo, hi):
    """Range match tolerant of legacy numeric-string storage.

    $convert with onError/onNull -> None makes non-numeric/missing values
    simply not match instead of erroring the whole query. Equivalent
    legacy keys are coalesced with $ifNull.
    """
    expr = None
    keys = [field_key] + [k for k in equivalent_field_keys(field_key)
                          if k != field_key]
    for k in reversed(keys):
        ref = f"$custom_fields.{k}"
        expr = ref if expr is None else {"$ifNull": [ref, expr]}
    converted = {"$convert": {"input": expr, "to": "double",
                              "onError": None, "onNull": None}}
    conds = [{"$ne": [converted, None]}]
    if lo is not None:
        conds.append({"$gte": [converted, lo]})
    if hi is not None:
        conds.append({"$lte": [converted, hi]})
    return {"$expr": {"$and": conds}}


def _date_range_clause(field_key, lo, hi, exact):
    clauses = []
    for k in equivalent_field_keys(field_key):
        path = f"custom_fields.{k}"
        if exact:
            # Stored ISO date/datetime strings: prefix match on the day.
            clauses.append({path: {"$regex": "^" + re.escape(exact)}})
        else:
            rng = {}
            if lo:
                rng["$gte"] = lo
            if hi:
                # Inclusive end-of-day for datetime storage.
                rng["$lte"] = hi + "T23:59:59" if len(hi) == 10 else hi
            clauses.append({path: rng})
    return clauses[0] if len(clauses) == 1 else {"$or": clauses}


def build_custom_field_filters(category_key, subcategory_key, country, pairs):
    """Validated Mongo clauses for cf[...] params. Raises ValueError.

    Country-scoped fields are rejected outside their countries (the
    payload clients render filters from already hides them there, so a
    request carrying one is stale or hand-crafted). Subcategory scoping
    is deliberately not enforced: filtering brand within spare_parts is
    harmless and stored data may legitimately carry the field.
    """
    parsed = parse_custom_field_params(pairs)
    if len(parsed) > MAX_CUSTOM_FIELD_FILTERS:
        raise ValueError(f"عدد الفلاتر يتجاوز الحد الأقصى ({MAX_CUSTOM_FIELD_FILTERS})")
    country = str(country or "").upper().strip() or None
    clauses = []
    for field_key, slot in parsed.items():
        defs = _filter_field_defs(category_key, field_key)
        if not defs:
            raise ValueError(f"فلتر غير معروف: {field_key}")
        if country and all(f.get("countries") and country not in f["countries"]
                           for f in defs):
            raise ValueError(f"الفلتر {field_key} غير متاح في هذه الدولة")
        types = {f["type"] for f in defs}
        # A key can be catalog in one variant and text in another (cars
        # model); exact-match semantics satisfy both.
        ftype = ("select" if "select" in types else
                 "multi" if "multi" in types else
                 "boolean" if types == {"boolean"} else
                 "number" if types == {"number"} else
                 "date" if types == {"date"} else
                 "catalog" if "catalog" in types else "text")
        value = slot.get("value")
        lo_raw, hi_raw = slot.get("min"), slot.get("max")

        if ftype == "number":
            lo = _coerce_number(lo_raw) if lo_raw is not None else None
            hi = _coerce_number(hi_raw) if hi_raw is not None else None
            exact = _coerce_number(value) if value is not None else None
            if (lo_raw is not None and lo is None) or (hi_raw is not None and hi is None) \
                    or (value is not None and exact is None):
                raise ValueError(f"{field_key}: قيمة رقمية غير صالحة")
            if exact is not None:
                lo = hi = exact
            if lo is None and hi is None:
                continue
            if lo is not None and hi is not None and lo > hi:
                raise ValueError(f"{field_key}: الحد الأدنى أكبر من الحد الأقصى")
            clauses.append(_numeric_range_clause(field_key, lo, hi))
            continue

        if lo_raw is not None or hi_raw is not None:
            if ftype != "date":
                raise ValueError(f"{field_key}: النطاق متاح للحقول الرقمية والتاريخ فقط")
            clauses.append(_date_range_clause(field_key, lo_raw, hi_raw, None))
            continue
        if value is None:
            continue

        if ftype == "date":
            clauses.append(_date_range_clause(field_key, None, None, value))
        elif ftype == "boolean":
            low = value.strip().lower()
            if low in ("true", "1", "نعم"):
                wanted = True
            elif low in ("false", "0", "لا"):
                wanted = False
            else:
                raise ValueError(f"{field_key}: يجب أن تكون true/false")
            values = custom_field_match_values(field_key, wanted)
            for extra in (str(wanted).lower(), "نعم" if wanted else "لا"):
                if extra not in values:
                    values.append(extra)
            per_key = [{f"custom_fields.{k}": {"$in": values}}
                       for k in equivalent_field_keys(field_key)]
            clauses.append(per_key[0] if len(per_key) == 1 else {"$or": per_key})
        elif ftype in ("select", "multi"):
            valid = set()
            for f in defs:
                valid |= valid_option_keys(f)
            wanted = [v.strip() for v in value.split(",") if v.strip()]
            per_value = []
            for v in wanted:
                target = tx.LEGACY_VALUE_ALIASES.get(field_key, {}).get(v)
                if v not in valid and target not in valid \
                        and v not in tx.OPTION_LABELS and target not in tx.OPTION_LABELS:
                    raise ValueError(f"{field_key}: قيمة غير معروفة «{v}»")
                per_value.append(custom_field_query(field_key, v))
            clauses.append(per_value[0] if len(per_value) == 1
                           else {"$or": per_value})
        elif ftype == "catalog":
            wanted = [v.strip() for v in value.split(",") if v.strip()]
            per_value = [custom_field_query(field_key, v) for v in wanted]
            clauses.append(per_value[0] if len(per_value) == 1
                           else {"$or": per_value})
        else:  # text: substring, case-insensitive, across legacy keys
            per_key = [{f"custom_fields.{k}": {
                            "$regex": re.escape(value), "$options": "i"}}
                       for k in equivalent_field_keys(field_key)]
            clauses.append(per_key[0] if len(per_key) == 1 else {"$or": per_key})
    return clauses


def custom_field_pairs(custom_fields):
    """Saved-search custom_fields dict -> cf[...] pairs for the builder.

    Accepts {"transmission": "automatic", "condition": ["used", "new"],
    "year": {"min": 2018, "max": 2022}}.
    """
    pairs = []
    if not isinstance(custom_fields, dict):
        return pairs
    for key, value in custom_fields.items():
        if isinstance(value, dict):
            for bound in ("min", "max"):
                if value.get(bound) is not None:
                    pairs.append((f"cf[{key}][{bound}]", str(value[bound])))
        elif isinstance(value, (list, tuple)):
            joined = ",".join(str(v) for v in value if str(v).strip())
            if joined:
                pairs.append((f"cf[{key}]", joined))
        elif isinstance(value, bool):
            pairs.append((f"cf[{key}]", "true" if value else "false"))
        elif value is not None and str(value).strip():
            pairs.append((f"cf[{key}]", str(value)))
    return pairs
