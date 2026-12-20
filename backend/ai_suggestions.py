"""Phase 3 slice 3F: AI listing suggestions, taxonomy-validated.

The model proposes; the taxonomy disposes. Every subcategory / field
suggestion that reaches a client has passed through
:func:`sanitize_suggestions`, which drops anything outside the taxonomy
(unknown field keys, unknown option/catalog values, wrong types,
out-of-range numbers, country-inapplicable fields/values) instead of
letting the client store unfilterable junk. Clients render the survivors
as tappable chips / a diff review and apply only on tap — nothing here
ever writes a listing.

Confidence is carried through only when the model supplied a number in
[0, 1]; otherwise it stays ``None`` (unknown, not invented).
"""
from __future__ import annotations

import json
import math
from typing import Optional

import catalogs
import taxonomy as tx
import taxonomy_validation as tv

MAX_SUGGESTIONS = 12
MAX_TEXT_LEN = 120
# Field types an image/title model can plausibly infer. Dates, URLs and
# datetimes are never suggested (they would be fabricated specifics).
_SUGGESTABLE_TYPES = {"select", "multi", "catalog", "number", "boolean",
                      "text"}
# Derived / system-ish fields are never asked, so never suggested.
_NEVER_SUGGEST = {"negotiable", "experience_level", "end_date"}


def _confidence(value) -> Optional[float]:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        try:
            num = float(value)
        except OverflowError:  # huge JSON int from the model
            return None
        if 1 < num <= 100:  # model answered in percent
            num /= 100.0
        return round(num, 3) if 0 <= num <= 1 else None
    if isinstance(value, str):
        try:
            num = float(value.strip().rstrip("%"))
        except ValueError:
            return None
        if 1 < num <= 100:  # model answered in percent
            num /= 100.0
        if 0 <= num <= 1:
            return round(num, 3)
    return None


def _catalog_valid_keys(field):
    """Known values for a catalog field. Cars/phones delegate to
    catalogs.py (brand/model/trim vocabularies), the rest to CATALOGS."""
    keys = tv.valid_option_keys(field)
    catalog = field.get("catalog")
    if catalog == "cars":
        if field["key"] == "brand":
            keys |= set(catalogs.car_brands())
        elif field["key"] == "model":
            keys |= {m for b in catalogs.car_brands()
                     for m in catalogs.car_models(b)}
        elif field["key"] == "trim":
            keys |= {t for b in catalogs.car_brands()
                     for m in catalogs.car_models(b)
                     for t in catalogs.car_trims(b, m)}
    elif catalog == "phones":
        if field["key"] == "brand":
            keys |= set(catalogs.phone_brands())
        elif field["key"] == "model":
            keys |= {m for b in catalogs.phone_brands()
                     for m in catalogs.phone_models(b)}
    return keys


def _strict_value(field, value, country):
    """(ok, normalized) — stricter than posting validation: catalog and
    select values must be known keys (or legacy aliases of known keys);
    the posting path's verbatim-catalog escape hatch does not apply to
    model output."""
    ftype = field["type"]
    if ftype in ("select", "catalog"):
        if not isinstance(value, str) or not value.strip():
            return False, None
        value = value.strip()
        valid = _catalog_valid_keys(field)
        if value in valid:
            normalized = value
        else:
            target = tx.LEGACY_VALUE_ALIASES.get(field["key"], {}).get(value)
            if target is None or target not in valid:
                return False, None
            normalized = target
    elif ftype == "multi":
        items = value if isinstance(value, list) else [value]
        valid = _catalog_valid_keys(field)
        normalized = []
        for item in items:
            if not isinstance(item, str) or not item.strip():
                return False, None
            item = item.strip()
            if item in valid:
                normalized.append(item)
                continue
            target = tx.LEGACY_VALUE_ALIASES.get(field["key"], {}).get(item)
            if target is None or target not in valid:
                return False, None
            normalized.append(target)
        # Dedupe preserving order (D15): a model repeating a feature
        # must not store it twice.
        normalized = list(dict.fromkeys(normalized))
        if not normalized:
            return False, None
    else:
        ok, normalized, _err = tv.normalize_value(field, value)
        if not ok:
            return False, None
        if ftype == "text":
            normalized = normalized[:MAX_TEXT_LEN].strip()
            if not normalized:
                return False, None
    if country and tv._country_inapplicable_values(field, normalized, country):
        return False, None
    return True, normalized


def sanitize_suggestions(category_key, subcategory_key, raw_fields,
                         *, country=None):
    """Validate raw model field suggestions against the taxonomy.

    ``raw_fields`` may be a dict ``{key: value}`` or a list of
    ``{"key", "value", "confidence"}`` entries. Returns
    ``(suggestions, dropped_keys)`` where each suggestion is
    ``{"key", "value", "confidence"}`` with a normalized stable value.
    """
    cat = tx.get_category(category_key) if category_key else None
    if not cat or not raw_fields:
        return [], []
    if isinstance(raw_fields, dict):
        entries = [{"key": k, "value": v} for k, v in raw_fields.items()]
    elif isinstance(raw_fields, list):
        entries = [e for e in raw_fields if isinstance(e, dict)]
    else:
        return [], []
    suggestions, dropped, seen = [], [], set()
    for entry in entries:
        key = entry.get("key") or entry.get("field")
        if not isinstance(key, str) or not key.strip():
            continue
        key = key.strip()
        if key in seen:
            continue
        seen.add(key)
        field = tv.field_definition(category_key, subcategory_key, key)
        # Subcategory applicability (D15): field_definition falls back
        # to a definition scoped to *other* subcategories; a suggestion
        # for a field that does not apply to the chosen subcategory is
        # dropped, not stored unfilterable.
        if field is not None and subcategory_key:
            subs = field.get("subcategories")
            if subs and subcategory_key not in subs:
                dropped.append(key)
                continue
        if (field is None or key in _NEVER_SUGGEST
                or field["type"] not in _SUGGESTABLE_TYPES
                or field.get("derive_from")
                or (country
                    and not tx.node_visible_in_country(field, country))):
            dropped.append(key)
            continue
        ok, normalized = _strict_value(field, entry.get("value"), country)
        if not ok:
            dropped.append(key)
            continue
        suggestions.append({
            "key": key,
            "value": normalized,
            "confidence": _confidence(entry.get("confidence")),
        })
        if len(suggestions) >= MAX_SUGGESTIONS:
            break
    suggestions, cascade_dropped = _cascade_consistent(
        category_key, subcategory_key, suggestions)
    return suggestions, dropped + cascade_dropped


def _cascade_consistent(category_key, subcategory_key, suggestions):
    """Brand -> model -> trim cascade consistency (D15).

    Each value was validated against the global vocabulary; here the
    *combination* is checked against catalogs.py: a model that does
    not belong to the suggested brand is dropped (with its trim), and
    a trim that does not belong to brand+model — or arrives without
    them — is dropped. A model without a brand is kept (unverifiable,
    not inconsistent)."""
    by_key = {s["key"]: s for s in suggestions}
    if "model" not in by_key and "trim" not in by_key:
        return suggestions, []
    brand_field = tv.field_definition(category_key, subcategory_key, "brand")
    catalog = (brand_field or {}).get("catalog")
    if catalog not in ("cars", "phones"):
        return suggestions, []
    brand = (by_key.get("brand") or {}).get("value")
    model = (by_key.get("model") or {}).get("value")
    dropped = []
    if brand and model:
        models = (catalogs.car_models(brand) if catalog == "cars"
                  else catalogs.phone_models(brand))
        if model not in models:
            dropped += [k for k in ("model", "trim") if k in by_key]
            model = None
    if "trim" in by_key and "trim" not in dropped:
        trim = by_key["trim"]["value"]
        if catalog != "cars" or not brand or not model \
                or trim not in catalogs.car_trims(brand, model):
            dropped.append("trim")
    if not dropped:
        return suggestions, []
    return [s for s in suggestions if s["key"] not in dropped], dropped


CONDITION_VALUES = {"new", "used", "like_new"}
MAX_SUGGESTED_PRICE = 1_000_000_000_000


def sanitize_condition_and_price(data, acceptable_currencies):
    """(condition|None, price_min, price_max, currency|None) — D16.

    Condition is never invented: absent/invalid model output yields
    None (the old code defaulted everything to "used"). The price
    range must be finite, positive, ordered and under the listing cap,
    and its currency must be the country currency (code or symbol in
    ``acceptable_currencies``); anything else drops the range to
    (0, 0) — the shape's existing "unknown" — instead of showing a
    fabricated or foreign-currency price."""
    # Model output is untrusted JSON: a non-dict payload (list/str)
    # crashed on .get instead of dropping to the unknown shape.
    if not isinstance(data, dict):
        data = {}
    cond = data.get("condition")
    # Model output is untrusted JSON: a dict/list condition is
    # unhashable and would crash the set lookup instead of dropping.
    cond = cond if isinstance(cond, str) and cond in CONDITION_VALUES else None
    currency = str(data.get("currency") or "").strip()
    if isinstance(acceptable_currencies, str):
        acceptable_currencies = [acceptable_currencies]
    elif not isinstance(acceptable_currencies, (list, tuple, set, frozenset)):
        acceptable_currencies = []
    acceptable = {str(c).strip().upper() for c in acceptable_currencies if c}
    acceptable |= {str(c).strip() for c in acceptable_currencies if c}
    # bool is an int subclass: float(True) == 1.0 minted a fabricated
    # 1-unit price range from a boolean model answer (confidence
    # already excludes bool for the same reason).
    raw_min = data.get("suggested_price_min")
    raw_max = data.get("suggested_price_max")
    try:
        pmin = 0.0 if isinstance(raw_min, bool) else float(raw_min or 0)
        pmax = 0.0 if isinstance(raw_max, bool) else float(raw_max or 0)
    except (TypeError, ValueError, OverflowError):
        pmin = pmax = 0.0
    if not (math.isfinite(pmin) and math.isfinite(pmax)
            and 0 < pmin <= pmax <= MAX_SUGGESTED_PRICE
            and currency and (currency in acceptable
                              or currency.upper() in acceptable)):
        return cond, 0, 0, None
    return cond, pmin, pmax, currency


def sanitize_subcategory(category_key, raw_subcategory, *, country=None):
    """Return the subcategory key only if it really belongs to the
    category (and is offered in the country); otherwise ``""``."""
    cat = tx.get_category(category_key) if category_key else None
    if not cat or not isinstance(raw_subcategory, str):
        return ""
    key = raw_subcategory.strip().lower()
    for sub in cat.get("subcategories") or []:
        if sub.get("key") == key:
            if country and not tx.node_visible_in_country(sub, country):
                return ""
            return key
    return ""


def field_spec_for_prompt(category_key, subcategory_key=None):
    """Compact JSON of suggestable fields for one category, for the
    second-pass prompt. Option keys are listed so the model answers in
    stable keys; catalog fields are named only (brand/model vocabularies
    are too large to inline — strict validation drops unknown values).
    """
    cat = tx.get_category(category_key) if category_key else None
    if not cat:
        return "{}"
    spec: dict = {}
    for field in tv.applicable_fields(category_key, subcategory_key):
        key = field["key"]
        if key in spec or key in _NEVER_SUGGEST or field.get("derive_from"):
            continue
        if field["type"] not in _SUGGESTABLE_TYPES:
            continue
        if field["type"] in ("select", "multi"):
            spec[key] = [o["key"] for o in field.get("options") or []]
        else:
            spec[key] = field["type"]
    return json.dumps(spec, ensure_ascii=False)


def subcategory_keys(category_key):
    cat = tx.get_category(category_key) if category_key else None
    if not cat:
        return []
    return [s["key"] for s in cat.get("subcategories") or []]
