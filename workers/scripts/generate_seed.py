#!/usr/bin/env python3
"""Per-country seed generator: legacy taxonomy + locations -> D1 packs.

Import format v1 (one JSON pack per country, validated by
validateSeedPack in src/discovery.mjs and by --check here):

  {schema_version: 1, country: "EG", generated_from: {...},
   categories: [{id, parent_id, slug, name_ar, name_en, icon,
                 sort_order, is_active, attrs_schema}],
   locations:  [{id, parent_id, level, slug, name_ar, name_en,
                 lat, lng, sort_order, is_active}],
   synonyms:   [{term, expansions: [...]}]}

Arabic category labels are resolved PER COUNTRY from the legacy
taxonomy overrides (AR_COUNTRY_OVERRIDES via ar_label): e.g.
bicycles = "سياكل" in every Gulf country, "دراجة (عجلة)" in EG;
motorcycles = "دبابات" SA / "سياكل" KW / "موتوسيكلات وسكوترات" EG.
Subcategories scoped to other countries (SUBCATEGORY_COUNTRIES:
plates/falcons Gulf-only, buffalo EG-only) are omitted from packs
where they are not visible.

Locations merge backend/locations_data seed parts + overlay
(add/update/deactivate) via locations_core loaders. Inactive and
deactivated nodes are kept with is_active=0 so parent FKs resolve.

Usage:
  generate_seed.py --backend <repo>/backend --out seeds/ [--country EG]
  generate_seed.py --backend <repo>/backend --out seeds/ --format sql
  generate_seed.py --check seeds/EG.json
SQL output is upsert statements for wrangler d1 execute; timestamps
are a fixed epoch argument (--now-ms) so output is reproducible.
"""
import argparse
import json
import os
import re
import sys
import unicodedata

SUPPORTED = ("SA", "AE", "KW", "QA", "BH", "OM", "EG")
LEVELS = {"adm1", "adm2", "adm3", "city", "district"}
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*$")


def normalize_arabic(text):
    """Mirror of src/logic.mjs normalizeArabic (synonym seed keys)."""
    s = unicodedata.normalize("NFKC", str(text or ""))
    s = re.sub(r"[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]", "", s)
    s = re.sub(r"[\u064b-\u065f\u0670\u0640]", "", s)
    s = "".join(str(ord(c) - 0x660) if "\u0660" <= c <= "\u0669"
                else str(ord(c) - 0x6F0) if "\u06F0" <= c <= "\u06F9" else c
                for c in s)
    for src, dst in (("أ", "ا"), ("إ", "ا"), ("آ", "ا"), ("ى", "ي"),
                     ("ة", "ه"), ("ؤ", "و"), ("ئ", "ي")):
        s = s.replace(src, dst)
    return s.lower()


def field_schema(field, country, taxonomy):
    out = {
        "key": field["key"], "type": field.get("type"),
        "required": bool(field.get("required")),
        "filterable": bool(field.get("filterable")),
        "label_ar": taxonomy.ar_label(field, country),
        "label_en": (field.get("labels") or {}).get("en"),
    }
    if field.get("options"):
        out["options"] = [{
            "key": o["key"],
            "label_ar": taxonomy.ar_label(o, country),
            "label_en": (o.get("labels") or {}).get("en"),
        } for o in field["options"]
            if taxonomy.node_visible_in_country(o, country)]
    if field.get("catalog"):
        out["catalog"] = field["catalog"]
    return out


def build_categories(country, taxonomy):
    rows, synonyms = [], {}
    cc = country.lower()
    for cat in taxonomy.TAXONOMY:
        if not taxonomy.node_visible_in_country(cat, country):
            continue
        main_id = f"{cc}-cat-{cat['key']}"
        rows.append({
            "id": main_id, "parent_id": None, "slug": cat["key"],
            "name_ar": taxonomy.ar_label(cat, country),
            "name_en": (cat.get("labels") or {}).get("en"),
            "icon": cat.get("icon"), "sort_order": cat.get("order", 0),
            "is_active": 1,
            "attrs_schema": {"fields": [
                field_schema(f, country, taxonomy) for f in cat.get("fields", [])
                if taxonomy.node_visible_in_country(f, country)]},
        })
        collect_synonyms(synonyms, cat, country, taxonomy)
        for i, sub in enumerate(cat.get("subcategories", [])):
            if not taxonomy.node_visible_in_country(sub, country):
                continue
            fields = [f for f in cat.get("fields", [])
                      if taxonomy.node_visible_in_country(f, country)
                      and (not f.get("subcategories")
                           or sub["key"] in f["subcategories"])]
            rows.append({
                "id": f"{cc}-cat-{sub['key']}", "parent_id": main_id,
                "slug": sub["key"],
                "name_ar": taxonomy.ar_label(sub, country),
                "name_en": (sub.get("labels") or {}).get("en"),
                "icon": sub.get("icon"), "sort_order": i, "is_active": 1,
                "attrs_schema": {"fields": [
                    field_schema(f, country, taxonomy) for f in fields]},
            })
            collect_synonyms(synonyms, sub, country, taxonomy)
    return rows, [{"term": t, "expansions": sorted(e)}
                  for t, e in sorted(synonyms.items())]


def collect_synonyms(acc, node, country, taxonomy):
    """Dialect variants of one node expand to each other, per country:
    the EG pack carries دراجة/عجل, the Gulf packs carry سياكل."""
    variants = set()
    label = taxonomy.ar_label(node, country)
    if label:
        variants.add(label)
    for variant in (node.get("label_ar_by_country") or {}).values():
        variants.add(variant)
    generic = (node.get("labels") or {}).get("ar")
    if generic:
        variants.add(generic)
    for syn in node.get("search_synonyms_ar") or []:
        variants.add(syn)
    normed = {normalize_arabic(v) for v in variants if normalize_arabic(v)}
    for term in normed:
        acc.setdefault(term, set()).update(normed - {term})


def _read_parts(data_dir, stem):
    """Seed/overlay part payloads in manifest order (mirrors
    locations_core._read_parts without importing its heavy deps)."""
    base = os.path.join(data_dir, stem + ".json")
    if not os.path.exists(base):
        return []
    with open(base, encoding="utf-8") as fh:
        first = json.load(fh)
    parts = first.get("parts") or [stem + ".json"]
    payloads = []
    for name in parts:
        with open(os.path.join(data_dir, name), encoding="utf-8") as fh:
            payloads.append(json.load(fh))
    return payloads


def build_locations(country, backend_dir):
    data_dir = os.path.join(backend_dir, "locations_data")
    nodes = {}
    for payload in _read_parts(data_dir, country):
        if payload.get("country") != country or payload.get("schema") != 1:
            raise ValueError(f"{country} seed part country/schema mismatch")
        for node in payload.get("nodes") or []:
            if node["_id"] in nodes:
                raise ValueError(f"{country} seed duplicate node {node['_id']}")
            nodes[node["_id"]] = dict(node)
    overlay = {"add": [], "update": {}, "deactivate": []}
    for payload in _read_parts(data_dir, country + "_overlay"):
        overlay["add"].extend(payload.get("add") or [])
        for node_id, fields in (payload.get("update") or {}).items():
            if node_id in overlay["update"]:
                raise ValueError(f"{country} overlay update duplicated {node_id}")
            overlay["update"][node_id] = fields
        overlay["deactivate"].extend(payload.get("deactivate") or [])
    for node in overlay.get("add") or []:
        nodes[node["_id"]] = dict(node)
    for node_id, fields in (overlay.get("update") or {}).items():
        if node_id in nodes:
            nodes[node_id].update(fields)
    deactivated = set(overlay.get("deactivate") or [])
    rows = []
    for node in nodes.values():
        if node.get("country") not in (None, country):
            raise ValueError(f"location {node['_id']} country mismatch")
        level = node.get("level")
        if level not in LEVELS:
            raise ValueError(f"location {node['_id']} bad level {level!r}")
        rows.append({
            "id": node["_id"],
            "parent_id": node.get("parent_id") or None,
            "level": level,
            "slug": node.get("slug") or node["_id"],
            "name_ar": node.get("name_short_ar") or node.get("name_ar") or "",
            "name_en": node.get("name_short_en") or node.get("name_en"),
            "lat": node.get("lat"), "lng": node.get("lng"),
            "sort_order": node.get("sort") or 0,
            "is_active": 0 if (node["_id"] in deactivated
                               or node.get("active") is False) else 1,
        })
    rows.sort(key=lambda r: (r["parent_id"] or "", r["sort_order"], r["id"]))
    return rows


def validate_pack(pack):
    """Mirror of validateSeedPack (src/discovery.mjs)."""
    errors = []
    if pack.get("schema_version") != 1:
        errors.append("schema_version_must_be_1")
    if pack.get("country") not in SUPPORTED:
        errors.append("country_unsupported")
    for kind in ("categories", "locations"):
        rows = pack.get(kind)
        if not isinstance(rows, list):
            errors.append(f"{kind}_must_be_array")
            continue
        ids, slugs = set(), set()
        for row in rows:
            if row["id"] in ids:
                errors.append(f"{kind}_duplicate_id:{row['id']}")
            ids.add(row["id"])
            if not SLUG_RE.match(row.get("slug") or ""):
                errors.append(f"{kind}_slug_invalid:{row['id']}")
            elif row["slug"] in slugs:
                errors.append(f"{kind}_duplicate_slug:{row['slug']}")
            slugs.add(row.get("slug"))
            if not (row.get("name_ar") or "").strip():
                errors.append(f"{kind}_name_ar_missing:{row['id']}")
        for row in rows:
            if row.get("parent_id") and row["parent_id"] not in ids:
                errors.append(f"{kind}_parent_missing:{row['id']}->{row['parent_id']}")
        parent = {r["id"]: r.get("parent_id") for r in rows}
        for row in rows:
            seen, cur = set(), row["id"]
            while cur:
                if cur in seen:
                    errors.append(f"{kind}_cycle:{row['id']}")
                    break
                seen.add(cur)
                cur = parent.get(cur)
    for loc in pack.get("locations") or []:
        if loc.get("level") not in LEVELS:
            errors.append(f"location_level_invalid:{loc['id']}")
        for key, bound in (("lat", 90), ("lng", 180)):
            v = loc.get(key)
            if v is not None and (not isinstance(v, (int, float))
                                  or isinstance(v, bool) or abs(v) > bound):
                errors.append(f"location_{key}_invalid:{loc['id']}")
    return errors


def sql_str(value):
    if value is None:
        return "NULL"
    if isinstance(value, (int, float)):
        return repr(value)
    return "'" + str(value).replace("'", "''") + "'"


def pack_to_sql(pack, now_ms):
    cc = pack["country"]
    lines = [f"-- seed pack {cc} schema v1 (generate_seed.py)"]
    # Parents before children: sort by depth via repeated passes.
    def depth_sorted(rows):
        by_id = {r["id"]: r for r in rows}
        def depth(r):
            d, cur = 0, r
            while cur.get("parent_id") and cur["parent_id"] in by_id:
                d += 1
                cur = by_id[cur["parent_id"]]
            return d
        return sorted(rows, key=lambda r: (depth(r), r["sort_order"], r["id"]))
    for r in depth_sorted(pack["categories"]):
        lines.append(
            "INSERT INTO categories (id, country_code, parent_id, slug, name_ar,"
            " name_en, icon, sort_order, is_active, attrs_schema_json,"
            " created_at, updated_at) VALUES ("
            + ", ".join(sql_str(v) for v in (
                r["id"], cc, r["parent_id"], r["slug"], r["name_ar"],
                r["name_en"], r["icon"], r["sort_order"], r["is_active"],
                json.dumps(r["attrs_schema"], ensure_ascii=False),
                now_ms, now_ms))
            + ") ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id,"
              " slug=excluded.slug, name_ar=excluded.name_ar,"
              " name_en=excluded.name_en, icon=excluded.icon,"
              " sort_order=excluded.sort_order, is_active=excluded.is_active,"
              " attrs_schema_json=excluded.attrs_schema_json,"
              " updated_at=excluded.updated_at;")
    for r in depth_sorted(pack["locations"]):
        lines.append(
            "INSERT INTO locations (id, country_code, parent_id, level, slug,"
            " name_ar, name_en, lat, lng, sort_order, is_active,"
            " created_at, updated_at) VALUES ("
            + ", ".join(sql_str(v) for v in (
                r["id"], cc, r["parent_id"], r["level"], r["slug"],
                r["name_ar"], r["name_en"], r["lat"], r["lng"],
                r["sort_order"], r["is_active"], now_ms, now_ms))
            + ") ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id,"
              " level=excluded.level, slug=excluded.slug,"
              " name_ar=excluded.name_ar, name_en=excluded.name_en,"
              " lat=excluded.lat, lng=excluded.lng,"
              " sort_order=excluded.sort_order, is_active=excluded.is_active,"
              " updated_at=excluded.updated_at;")
    for syn in pack.get("synonyms") or []:
        for expansion in syn["expansions"]:
            lines.append(
                "INSERT INTO search_synonyms (country_code, term_norm,"
                " expansion_norm, source) VALUES ("
                + ", ".join(sql_str(v) for v in
                            (cc, syn["term"], expansion, "taxonomy"))
                + ") ON CONFLICT DO NOTHING;")
    return "\n".join(lines) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--backend", help="legacy backend dir (taxonomy.py, locations_data/)")
    ap.add_argument("--out", help="output directory for packs")
    ap.add_argument("--country", action="append", choices=SUPPORTED)
    ap.add_argument("--format", choices=("json", "sql"), default="json")
    ap.add_argument("--now-ms", type=int, default=0,
                    help="epoch ms stamped in SQL output (reproducible)")
    ap.add_argument("--check", metavar="PACK.json",
                    help="validate one pack and exit")
    args = ap.parse_args(argv)

    if args.check:
        with open(args.check, encoding="utf-8") as fh:
            pack = json.load(fh)
        errors = validate_pack(pack)
        if errors:
            print("\n".join(errors))
            return 1
        print(f"OK {pack['country']}: {len(pack['categories'])} categories,"
              f" {len(pack['locations'])} locations,"
              f" {len(pack.get('synonyms') or [])} synonym terms")
        return 0

    if not args.backend or not args.out:
        ap.error("--backend and --out are required (or --check)")
    sys.path.insert(0, os.path.abspath(args.backend))
    import taxonomy  # noqa: E402  (legacy, read-only; stdlib-only)

    os.makedirs(args.out, exist_ok=True)
    for country in args.country or SUPPORTED:
        categories, synonyms = build_categories(country, taxonomy)
        pack = {
            "schema_version": 1, "country": country,
            "generated_from": {
                "taxonomy": "backend/taxonomy.py",
                "locations": f"backend/locations_data/{country}*.json",
            },
            "categories": categories,
            "locations": build_locations(country, os.path.abspath(args.backend)),
            "synonyms": synonyms,
        }
        errors = validate_pack(pack)
        if errors:
            print(f"{country}: INVALID\n" + "\n".join(errors[:50]))
            return 1
        ext = "sql" if args.format == "sql" else "json"
        path = os.path.join(args.out, f"{country}.{ext}")
        with open(path, "w", encoding="utf-8") as fh:
            if args.format == "sql":
                fh.write(pack_to_sql(pack, args.now_ms))
            else:
                json.dump(pack, fh, ensure_ascii=False, indent=1)
                fh.write("\n")
        print(f"{country}: {len(pack['categories'])} categories,"
              f" {len(pack['locations'])} locations,"
              f" {len(synonyms)} synonym terms -> {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
