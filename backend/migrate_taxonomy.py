"""
Taxonomy data migration (Phase 1, slice 1C).

Rewrites stored listings / saved searches / category follows from the
legacy taxonomy to the Phase 1 taxonomy (docs/PHASE1-TAXONOMY-DESIGN-AR.md
§4): category/subcategory via SUBCATEGORY_MIGRATION (incl. deal_type
injection for apt_rent/villa_sale/...), custom_fields Arabic values ->
stable keys via LEGACY_VALUE_ALIASES, legacy field keys renamed.

Safety contract:
  - Idempotent: a second run changes nothing.
  - Originals preserved once in `custom_fields_legacy` (never overwritten).
  - Anything unmapped (unknown category/subcategory, alias target that
    left the option list, dropped/transformed legacy field) is KEPT
    verbatim and REPORTED with counts — never silently dropped.
  - Dry-run by default; `--apply` writes. Counts report either way.

Usage:
  python migrate_taxonomy.py            # dry-run report
  python migrate_taxonomy.py --apply    # rewrite in place

Mongo config from env, same names as server.py: MONGO_URL, DB_NAME.
Core transforms are pure functions (unit-tested without Mongo).
Note: `search_blob` is not rebuilt here (it still contains the legacy
Arabic text, which keeps text search working during transition; it is
regenerated on the listing's next edit).
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
from collections import Counter

import taxonomy as tx
from taxonomy_validation import (
    LEGACY_FIELD_KEY_ALIASES, SYSTEM_CUSTOM_FIELD_KEYS, _is_empty,
    field_definition, jobs_intent, normalize_jobs_legacy, normalize_value,
)


def _jobs_sector_from_industry(cf):
    """Stored industry (stable key or legacy Arabic) -> sector subcategory."""
    if not isinstance(cf, dict):
        return None
    raw = str(cf.get("industry") or "").strip()
    if not raw:
        return None
    key = tx.LEGACY_VALUE_ALIASES.get("industry", {}).get(raw, raw)
    return tx.INDUSTRY_TO_JOB_SECTOR.get(key)


def _resolve_listing_taxonomy(doc, report):
    """(new_category, new_subcategory, extra_fields) or (None, None, {})."""
    category = str(doc.get("category") or "").strip().lower()
    subcategory = str(doc.get("subcategory") or "").strip().lower() or None
    if not category:
        report["unmapped_category"]["<missing>"] += 1
        return None, None, {}
    resolved = tx.resolve_subcategory(category, subcategory)
    if resolved:
        new_cat, new_sub, extra = resolved
        # Design §4.1: realestate.commercial -> shop/office by the legacy
        # property_type value, shop when unknown.
        if (category, subcategory) == ("realestate", "commercial"):
            cf = doc.get("custom_fields")
            prop = cf.get("property_type") if isinstance(cf, dict) else None
            target = tx.LEGACY_VALUE_ALIASES.get("property_type", {}).get(prop)
            if target in ("shop", "office", "warehouse"):
                new_sub = target
        # Phase 4 slice 4J-1: legacy jobs intent-subcategories map to the
        # professional sector named by the stored industry field (general
        # sector when absent/unmapped); intent rides in extra post_type.
        if (category, subcategory) in (("jobs", "job_offer"),
                                       ("jobs", "job_seeker")):
            sector = _jobs_sector_from_industry(doc.get("custom_fields"))
            if sector:
                new_sub = sector
        return new_cat, new_sub, dict(extra)
    if tx.get_category(category):
        # Known main, unknown/absent subcategory: keep subcategory as-is
        # (reported), still migrate custom_fields against the category.
        if subcategory:
            report["unmapped_subcategory"][f"{category}.{subcategory}"] += 1
        return category, subcategory, {}
    if category in tx.CATEGORY_MIGRATION:
        if subcategory:
            report["unmapped_subcategory"][f"{category}.{subcategory}"] += 1
        return tx.CATEGORY_MIGRATION[category], subcategory, {}
    report["unmapped_category"][category] += 1
    return None, None, {}


def transform_custom_fields(category, subcategory, custom_fields, report):
    """Normalize one custom_fields dict; unmapped kept + reported."""
    if custom_fields is not None and not isinstance(custom_fields, dict):
        # Malformed stored shape (list/str/number): never crash the
        # whole migration; callers keep the original verbatim.
        report["dropped_or_transformed_field"]["custom_fields"] += 1
        return {}
    cf = dict(custom_fields or {})
    if category == "jobs":
        intent = jobs_intent(subcategory, cf)
        cf, transformed = normalize_jobs_legacy(cf, intent)
        for item in transformed:
            report["field_key_renamed"][item] += 1
        # industry derives from the sector (general keeps stored value).
        sector_industry = tx.JOB_SECTOR_TO_INDUSTRY.get(subcategory or "")
        if sector_industry and subcategory != "general_jobs":
            cf["industry"] = sector_industry

    for legacy_key, target_key in LEGACY_FIELD_KEY_ALIASES.items():
        if legacy_key not in cf or _is_empty(cf.get(legacy_key)):
            continue
        target_field = field_definition(category, subcategory, target_key)
        if target_field is None or (
                _is_empty(cf.get(target_key))
                and not normalize_value(target_field, cf[legacy_key])[0]):
            report["dropped_or_transformed_field"][legacy_key] += 1
            continue
        if _is_empty(cf.get(target_key)):
            cf[target_key] = cf.pop(legacy_key)
            report["field_key_renamed"][f"{legacy_key}->{target_key}"] += 1
        else:
            report["field_key_conflict"][f"{legacy_key}->{target_key}"] += 1

    out = {}
    for key, value in cf.items():
        if _is_empty(value):
            out[key] = value
            continue
        if key in SYSTEM_CUSTOM_FIELD_KEYS:
            out[key] = value
            continue
        field = field_definition(category, subcategory, key)
        if field is None:
            # Dropped/transformed legacy field (property_type, mileage
            # buckets, animal_type, ...): kept verbatim, reported.
            report["dropped_or_transformed_field"][key] += 1
            out[key] = value
            continue
        ok, normalized, _error = normalize_value(field, value)
        if ok:
            if normalized != value:
                report["value_normalized"][key] += 1
            out[key] = normalized
        else:
            report["unmapped_value"][f"{key}={value!r}"] += 1
            out[key] = value
    return out


def new_report():
    return {
        "scanned": 0, "changed": 0,
        "category_rewritten": Counter(), "subcategory_rewritten": Counter(),
        "extra_field_injected": Counter(), "field_key_renamed": Counter(),
        "field_key_conflict": Counter(), "value_normalized": Counter(),
        "unmapped_category": Counter(), "unmapped_subcategory": Counter(),
        "unmapped_value": Counter(),
        "dropped_or_transformed_field": Counter(),
    }


def transform_listing(doc, report=None):
    """Pure transform. Returns (new_doc, changed). Input not mutated."""
    report = report if report is not None else new_report()
    report["scanned"] += 1
    new_cat, new_sub, extra = _resolve_listing_taxonomy(doc, report)
    if new_cat is None:
        return dict(doc), False

    new_doc = dict(doc)
    if new_cat != doc.get("category"):
        report["category_rewritten"][f"{doc.get('category')}->{new_cat}"] += 1
        new_doc["category"] = new_cat
    if new_sub != doc.get("subcategory"):
        report["subcategory_rewritten"][
            f"{doc.get('category')}.{doc.get('subcategory')}->{new_cat}.{new_sub}"] += 1
        new_doc["subcategory"] = new_sub

    original_cf = doc.get("custom_fields") or {}
    if not isinstance(original_cf, dict):
        # Kept verbatim + reported (contract); category/subcategory
        # rewrite above still applies, cf transform/injection skipped.
        report["dropped_or_transformed_field"]["custom_fields"] += 1
        changed = new_doc != doc
        if changed:
            report["changed"] += 1
        return new_doc, changed
    cf_in = dict(original_cf)
    for key, value in extra.items():
        if _is_empty(cf_in.get(key)):
            cf_in[key] = value
    new_cf = transform_custom_fields(new_cat, new_sub, cf_in, report)
    for key, value in extra.items():
        if _is_empty(new_cf.get(key)):
            new_cf[key] = value
            report["extra_field_injected"][key] += 1
    if new_cf != original_cf:
        new_doc["custom_fields"] = new_cf
        if "custom_fields_legacy" not in new_doc:
            new_doc["custom_fields_legacy"] = dict(original_cf)

    changed = new_doc != doc
    if changed:
        report["changed"] += 1
    return new_doc, changed


def transform_saved_search(doc, report=None):
    """Saved searches store category (and possibly subcategory/cf)."""
    report = report if report is not None else new_report()
    report["scanned"] += 1
    new_doc = dict(doc)
    category = str(doc.get("category") or "").strip().lower()
    if category:
        resolved = tx.resolve_subcategory(category, doc.get("subcategory"))
        if resolved:
            new_doc["category"], new_sub, extra = resolved
            if (category, doc.get("subcategory")) in (
                    ("jobs", "job_offer"), ("jobs", "job_seeker")):
                sector = _jobs_sector_from_industry(doc.get("custom_fields"))
                if sector:
                    new_sub = sector
                if extra and isinstance(
                        new_doc.get("custom_fields") or {}, dict):
                    cf = dict(new_doc.get("custom_fields") or {})
                    for key, value in extra.items():
                        cf.setdefault(key, value)
                    new_doc["custom_fields"] = cf
                elif extra and new_doc.get("custom_fields"):
                    report["dropped_or_transformed_field"][
                        "custom_fields"] += 1
            if doc.get("subcategory"):
                new_doc["subcategory"] = new_sub
        else:
            new_doc["category"] = tx.resolve_category_key(category)
    if isinstance(new_doc.get("custom_fields"), dict) and \
            new_doc["custom_fields"]:
        new_doc["custom_fields"] = transform_custom_fields(
            new_doc.get("category"), new_doc.get("subcategory"),
            new_doc["custom_fields"], report)
    changed = new_doc != doc
    if changed:
        report["changed"] += 1
    return new_doc, changed


def transform_category_follow(doc, report=None):
    report = report if report is not None else new_report()
    report["scanned"] += 1
    new_doc = dict(doc)
    if isinstance(doc.get("category"), str) and doc["category"]:
        new_doc["category"] = tx.resolve_category_key(doc["category"])
    elif doc.get("category"):
        report["unmapped_category"][repr(doc["category"])[:80]] += 1
    changed = new_doc != doc
    if changed:
        report["changed"] += 1
    return new_doc, changed


def report_as_dict(report):
    return {k: (dict(v) if isinstance(v, Counter) else v)
            for k, v in report.items()}


async def _migrate_collection(db, name, transform, apply, batch=500):
    report = new_report()
    cursor = db[name].find({}, {"_id": 1, "id": 1, "category": 1,
                                 "subcategory": 1, "custom_fields": 1,
                                 "custom_fields_legacy": 1})
    async for doc in cursor:
        new_doc, changed = transform(doc, report)
        if apply and changed:
            update = {k: new_doc[k] for k in
                      ("category", "subcategory", "custom_fields",
                       "custom_fields_legacy") if k in new_doc}
            await db[name].update_one({"_id": doc["_id"]}, {"$set": update})
    return report


async def main_async(apply):
    from motor.motor_asyncio import AsyncIOMotorClient
    client = AsyncIOMotorClient(os.environ.get("MONGO_URL",
                                               "mongodb://localhost:27017"))
    db = client[os.environ.get("DB_NAME", "haraj_plus_db")]
    result = {}
    for name, transform in (("listings", transform_listing),
                            ("saved_searches", transform_saved_search),
                            ("category_follows", transform_category_follow)):
        report = await _migrate_collection(db, name, transform, apply)
        result[name] = report_as_dict(report)
    print(json.dumps({"apply": apply, "collections": result},
                     ensure_ascii=False, indent=2, default=str))
    client.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true",
                        help="write changes (default: dry-run report "
                             "only); requires MONGO_URL + DB_NAME "
                             "set explicitly")
    args = parser.parse_args()
    if args.apply and not ((os.environ.get("MONGO_URL") or "").strip()
                           and (os.environ.get("DB_NAME") or "").strip()):
        parser.error("--apply requires MONGO_URL and DB_NAME set "
                     "explicitly; refusing to write to a default "
                     "database")
    asyncio.run(main_async(args.apply))
