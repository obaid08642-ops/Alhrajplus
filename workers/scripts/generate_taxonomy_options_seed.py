#!/usr/bin/env python3
"""Generate migration 0080: DB-stored taxonomy picker options.

Owner directive (2027-01-01): most posting fields are scroll
dropdowns whose options live in the DATABASE, not only in frontend
code. This generator reads the project's existing reference data
(backend/taxonomy.py fields/options/catalogs and
backend/catalogs.py car/phone brand>model>trim/variants) and emits
workers/migrations/0080_taxonomy_options.sql:

  taxonomy_option_sets  one row per picker list (kind, parent field,
                        allow_other, category/field binding)
  taxonomy_options      one row per option value, with parent_value
                        for cascades (brand -> model -> trim/color),
                        subcategory scope, labels, sort order

Country isolation: universal rows carry country_code='*'; a
country-specific row (dialect label, or is_active=0 exclusion for
options not visible in that country) overrides the universal row
for that country only. The API queries country_code IN (?, '*')
and prefers the country row, so a request for EG can never receive
an SA-only label or an option excluded in EG.

No invented models/brands: every row comes from the data above.
Fields whose category has no option data yet (electronics model,
kids/sports brand, ...) seed a set whose only row is the explicit
'other' manual choice.

Usage: generate_taxonomy_options_seed.py [--check]
"""
import argparse
import json
import os
import sys
from collections import Counter

ROOT = os.path.join(os.path.dirname(__file__), "..", "..")
sys.path.insert(0, os.path.join(ROOT, "backend"))

import catalogs as catalog_data  # noqa: E402
import catalog_expansion as expansion  # noqa: E402
import taxonomy as tax  # noqa: E402

COUNTRIES = ("SA", "AE", "KW", "QA", "BH", "OM", "EG")
NOW_MS = 1798761600000  # 2027-01-01T00:00:00Z, fixed for reproducibility
OUT = os.path.join(ROOT, "workers", "migrations",
                   "0080_taxonomy_options.sql")

MANUAL_PICKER_KEYS = {
    "brand", "model", "trim", "compatible_brand", "compatible_model",
    "item_type", "part_type", "collectible_type", "plant_type",
    "falcon_type", "equipment_type", "color", "cpu", "gpu", "origin",
    "capacity", "size", "thobe_size", "seat_class",
}
YEAR_KEYS = {"year", "compatible_year_from", "compatible_year_to",
             "tire_production_year"}

sets = {}   # (country, set_key, subcategory) -> row tuple
options = {}  # id -> row tuple


def add_set(set_key, category, field, kind, parent_field="",
            allow_other=1, subcategory=""):
    key = ("*", set_key, subcategory)
    sets.setdefault(key, ("*", set_key, category, subcategory, field,
                          kind, parent_field, allow_other, 1))


def add_option(set_key, category, field, kind, value, label_ar,
               label_en=None, labels=None, parent="", subcategory="",
               sort_order=0, country="*", is_active=1):
    value = str(value)
    oid = f"{country}:{set_key}:{subcategory}:{parent}:{value}"
    options[oid] = (
        oid, country, set_key, category, subcategory, field, kind,
        parent, value, label_ar or value, label_en or value,
        json.dumps(labels or {}, ensure_ascii=False, separators=(",", ":")),
        sort_order, is_active, NOW_MS, NOW_MS,
    )


def add_other(set_key, category, field, kind, parent="",
              subcategory="", sort_order=9999):
    labels = {"ar": "أخرى", "en": "Other", "ur": "دیگر",
              "hi": "अन्य", "bn": "অন্যান্য", "fr": "Autre"}
    add_option(set_key, category, field, kind, "other", "أخرى",
               "Other", labels, parent, subcategory, sort_order)


def country_overrides(set_key, category, field, kind, node, value,
                      parent="", subcategory="", sort_order=0):
    """Dialect-label overrides + visibility exclusions per country."""
    generic_ar = (node.get("labels") or {}).get("ar") or str(value)
    labels = dict(node.get("labels") or {})
    for cc in COUNTRIES:
        visible = tax.node_visible_in_country(node, cc)
        if node.get("countries") and cc not in node["countries"]:
            visible = False
        local_ar = tax.ar_label(node, cc) if visible else generic_ar
        by_country = (node.get("label_ar_by_country") or {}).get(cc)
        if by_country:
            local_ar = by_country
        if not visible:
            add_option(set_key, category, field, kind, value, generic_ar,
                       labels.get("en"), labels, parent, subcategory,
                       sort_order, country=cc, is_active=0)
        elif local_ar and local_ar != generic_ar:
            add_option(set_key, category, field, kind, value, local_ar,
                       labels.get("en"), labels, parent, subcategory,
                       sort_order, country=cc)


def seed_taxonomy_fields():
    dup = Counter((cat["key"], f["key"])
                  for cat in tax.TAXONOMY for f in cat.get("fields", []))
    for cat in tax.TAXONOMY:
        for field in cat.get("fields", []):
            ftype = field.get("type")
            key = field["key"]
            if ftype in ("select", "multi") and field.get("options"):
                set_key = f"{cat['key']}.{key}"
                scopes = [""]
                if dup[(cat["key"], key)] > 1 and field.get("subcategories"):
                    scopes = list(field["subcategories"])
                for scope in scopes:
                    add_set(set_key, cat["key"], key, ftype,
                            allow_other=1 if any(
                                o["key"] == "other"
                                for o in field["options"]) else 0,
                            subcategory=scope)
                    for i, opt in enumerate(field["options"]):
                        labels = dict(opt.get("labels") or {})
                        add_option(set_key, cat["key"], key, ftype,
                                   opt["key"], labels.get("ar"),
                                   labels.get("en"), labels,
                                   subcategory=scope, sort_order=i)
                        country_overrides(set_key, cat["key"], key, ftype,
                                          opt, opt["key"],
                                          subcategory=scope, sort_order=i)
            elif key in YEAR_KEYS and ftype == "number":
                set_key = f"{cat['key']}.{key}"
                add_set(set_key, cat["key"], key, "year", allow_other=0)
                lo = int(field.get("min") or 1980)
                hi = int(field.get("max") or 2027)
                for i, year in enumerate(range(hi, lo - 1, -1)):
                    add_option(set_key, cat["key"], key, "year", year,
                               str(year), str(year), {}, sort_order=i)
            elif ftype == "text" and key in MANUAL_PICKER_KEYS:
                # Classified field with no option data yet: the set
                # exists in DB with only the explicit manual row.
                set_key = f"{cat['key']}.{key}"
                if ("*", set_key, "") in sets:
                    continue
                add_set(set_key, cat["key"], key, "manual", allow_other=1)
                extra = expansion.MANUAL_OPTION_ADDITIONS.get(set_key)
                if isinstance(extra, dict):
                    # parent_value = brand (electronics model lines)
                    for parent, names in extra.items():
                        for i, name in enumerate(names):
                            add_option(set_key, cat["key"], key, "manual",
                                       name, name, name, {},
                                       parent=parent, sort_order=i)
                        add_other(set_key, cat["key"], key, "manual",
                                  parent=parent)
                elif isinstance(extra, list):
                    for i, name in enumerate(extra):
                        add_option(set_key, cat["key"], key, "manual",
                                   name, name, name, {}, sort_order=i)
                add_other(set_key, cat["key"], key, "manual")


def seed_catalogs():
    for name, cat in tax.CATALOGS.items():
        groups = cat.get("groups")
        if groups:
            for group, entries in groups.items():
                add_set(name, "", "", "catalog", subcategory=group)
                for i, entry in enumerate(entries):
                    labels = dict(entry.get("labels") or {})
                    add_option(name, "", "", "catalog", entry["key"],
                               labels.get("ar"), labels.get("en"), labels,
                               subcategory=group, sort_order=i)
                    country_overrides(name, "", "", "catalog", entry,
                                      entry["key"], subcategory=group,
                                      sort_order=i)
        else:
            add_set(name, "", "", "catalog")
            for i, entry in enumerate(cat.get("entries", [])):
                labels = dict(entry.get("labels") or {})
                add_option(name, "", "", "catalog", entry["key"],
                           labels.get("ar"), labels.get("en"), labels,
                           sort_order=i)
                country_overrides(name, "", "", "catalog", entry,
                                  entry["key"], sort_order=i)


def seed_brand_catalogs():
    # Cars: brand -> model -> trim.
    add_set("cars.brand", "cars", "brand", "catalog")
    add_set("cars.model", "cars", "model", "catalog", parent_field="brand")
    add_set("cars.trim", "cars", "trim", "catalog", parent_field="model")
    for bi, (brand, models) in enumerate(catalog_data.CAR_CATALOG.items()):
        if brand.lower() == "other":
            add_other("cars.brand", "cars", "brand", "catalog",
                      sort_order=9999)
        else:
            add_option("cars.brand", "cars", "brand", "catalog", brand,
                       brand, brand, {}, sort_order=bi)
        for mi, (model, trims) in enumerate(models.items()):
            if model.lower() == "other":
                add_other("cars.model", "cars", "model", "catalog",
                          parent=brand)
            else:
                years = expansion.MODEL_YEARS.get(("cars", brand, model))
                labels = {"production_years": list(years)} if years else {}
                add_option("cars.model", "cars", "model", "catalog",
                           model, model, model, labels, parent=brand,
                           sort_order=mi)
            for ti, trim in enumerate(trims):
                parent = f"{brand}|{model}"
                if trim.lower() == "other":
                    add_other("cars.trim", "cars", "trim", "catalog",
                              parent=parent)
                else:
                    add_option("cars.trim", "cars", "trim", "catalog",
                               trim, trim, trim, {}, parent=parent,
                               sort_order=ti)
    # Phones: brand -> model -> storage/color variants.
    add_set("phones.brand", "phones", "brand", "catalog")
    add_set("phones.model", "phones", "model", "catalog",
            parent_field="brand")
    add_set("phones.storage", "phones", "storage", "catalog",
            parent_field="model")
    add_set("phones.color", "phones", "color", "catalog",
            parent_field="model")
    for bi, (brand, models) in enumerate(
            catalog_data.PHONE_CATALOG.items()):
        if brand.lower() == "other":
            add_other("phones.brand", "phones", "brand", "catalog")
        else:
            add_option("phones.brand", "phones", "brand", "catalog",
                       brand, brand, brand, {}, sort_order=bi)
        for mi, (model, variants) in enumerate(models.items()):
            if model.lower() == "other":
                add_other("phones.model", "phones", "model", "catalog",
                          parent=brand)
            else:
                years = expansion.MODEL_YEARS.get(
                    ("phones", brand, model))
                labels = {"production_years": list(years)} if years else {}
                add_option("phones.model", "phones", "model", "catalog",
                           model, model, model, labels, parent=brand,
                           sort_order=mi)
            parent = f"{brand}|{model}"
            for field in ("storage", "color"):
                for vi, value in enumerate(variants.get(field, [])):
                    add_option(f"phones.{field}", "phones", field,
                               "catalog", value, value, value, {},
                               parent=parent, sort_order=vi)
                add_other(f"phones.{field}", "phones", field, "catalog",
                          parent=parent)


SCHEMA = """-- Taxonomy picker options stored in D1 (owner directive 2027-01-01).
-- Generated by workers/scripts/generate_taxonomy_options_seed.py from
-- backend/taxonomy.py + backend/catalogs.py; regenerate, do not hand-edit
-- the seed rows. Next free migration after 0079 on main 9daee3a1.
--
-- Country isolation: universal rows carry country_code='*'. A
-- country-specific row (dialect label, or is_active=0 exclusion)
-- overrides the universal row for that country only; the API queries
-- country_code IN (?, '*') and prefers the country row, so one
-- country's labels/exclusions never leak into another country's lists.
-- Cascades: parent_value scopes child lists (brand -> model ->
-- trim/color). 'other' is the explicit manual-entry row.
-- Apply before deploying code that reads these tables; the API falls
-- back to the embedded catalogs (source='fallback') on a pre-0080 D1.

CREATE TABLE IF NOT EXISTS taxonomy_option_sets (
  country_code     TEXT NOT NULL CHECK (length(country_code) = 2 OR country_code = '*'),
  set_key          TEXT NOT NULL,
  category_key     TEXT NOT NULL DEFAULT '',
  subcategory_key  TEXT NOT NULL DEFAULT '',
  field_key        TEXT NOT NULL DEFAULT '',
  kind             TEXT NOT NULL CHECK (kind IN ('catalog', 'select', 'multi', 'year', 'manual')),
  parent_field_key TEXT NOT NULL DEFAULT '',
  allow_other      INTEGER NOT NULL DEFAULT 1 CHECK (allow_other IN (0, 1)),
  is_active        INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  PRIMARY KEY (country_code, set_key, subcategory_key)
);

CREATE TABLE IF NOT EXISTS taxonomy_options (
  id              TEXT PRIMARY KEY,
  country_code    TEXT NOT NULL CHECK (length(country_code) = 2 OR country_code = '*'),
  set_key         TEXT NOT NULL,
  category_key    TEXT NOT NULL DEFAULT '',
  subcategory_key TEXT NOT NULL DEFAULT '',
  field_key       TEXT NOT NULL DEFAULT '',
  kind            TEXT NOT NULL CHECK (kind IN ('catalog', 'select', 'multi', 'year', 'manual')),
  parent_value    TEXT NOT NULL DEFAULT '',
  value_key       TEXT NOT NULL,
  label_ar        TEXT NOT NULL,
  label_en        TEXT NOT NULL,
  labels_json     TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(labels_json)),
  sort_order      INTEGER NOT NULL DEFAULT 0,
  is_active       INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  UNIQUE (country_code, set_key, subcategory_key, parent_value, value_key)
);
CREATE INDEX IF NOT EXISTS idx_taxonomy_options_lookup
  ON taxonomy_options(country_code, set_key, subcategory_key, parent_value, sort_order);
CREATE INDEX IF NOT EXISTS idx_taxonomy_options_category
  ON taxonomy_options(country_code, category_key, field_key, sort_order);
"""


def sql_text(value):
    return "'" + str(value).replace("'", "''") + "'"


def insert_batches(table, columns, rows, conflict):
    lines = []
    for i in range(0, len(rows), 80):
        batch = rows[i:i + 80]
        values = ",\n  ".join(
            "(" + ", ".join(
                str(v) if isinstance(v, int) else sql_text(v)
                for v in row) + ")"
            for row in batch)
        lines.append(
            f"INSERT INTO {table} ({', '.join(columns)}) VALUES\n  "
            f"{values}\n{conflict};")
    return lines


def render():
    seed_taxonomy_fields()
    seed_catalogs()
    seed_brand_catalogs()
    set_rows = sorted(sets.values())
    option_rows = sorted(options.values(),
                         key=lambda r: (r[2], r[4], r[7], r[12], r[8], r[1]))
    parts = [SCHEMA]
    parts.append(
        f"-- Seed: {len(set_rows)} option sets, "
        f"{len(option_rows)} option rows "
        f"({sum(1 for r in option_rows if r[1] == '*')} universal, "
        f"{sum(1 for r in option_rows if r[1] != '*')} country overrides).")
    parts.extend(insert_batches(
        "taxonomy_option_sets",
        ["country_code", "set_key", "category_key", "subcategory_key",
         "field_key", "kind", "parent_field_key", "allow_other",
         "is_active"],
        set_rows,
        "ON CONFLICT(country_code, set_key, subcategory_key) DO UPDATE SET "
        "category_key = excluded.category_key, "
        "field_key = excluded.field_key, kind = excluded.kind, "
        "parent_field_key = excluded.parent_field_key, "
        "allow_other = excluded.allow_other, "
        "is_active = excluded.is_active"))
    parts.extend(insert_batches(
        "taxonomy_options",
        ["id", "country_code", "set_key", "category_key",
         "subcategory_key", "field_key", "kind", "parent_value",
         "value_key", "label_ar", "label_en", "labels_json",
         "sort_order", "is_active", "created_at", "updated_at"],
        option_rows,
        "ON CONFLICT(id) DO UPDATE SET "
        "label_ar = excluded.label_ar, label_en = excluded.label_en, "
        "labels_json = excluded.labels_json, "
        "sort_order = excluded.sort_order, "
        "is_active = excluded.is_active, "
        "updated_at = excluded.updated_at"))
    return "\n\n".join(parts) + "\n", len(set_rows), len(option_rows)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true",
                        help="fail if the migration is stale")
    args = parser.parse_args()
    text, n_sets, n_options = render()
    if args.check:
        current = ""
        if os.path.exists(OUT):
            with open(OUT, encoding="utf-8") as fh:
                current = fh.read()
        if current != text:
            print("0080_taxonomy_options.sql is stale; regenerate it")
            return 1
        print(f"0080 up to date: {n_sets} sets, {n_options} options")
        return 0
    with open(OUT, "w", encoding="utf-8") as fh:
        fh.write(text)
    print(f"wrote {OUT}: {n_sets} sets, {n_options} options, "
          f"{len(text)} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
