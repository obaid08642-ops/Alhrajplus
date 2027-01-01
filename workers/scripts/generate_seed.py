#!/usr/bin/env python3
"""Per-country seed generator: legacy taxonomy + locations -> D1 packs.

Import format v1 (one JSON pack per country, validated by
validateSeedPack in src/discovery.mjs and by --check here):

  {schema_version: 1, country: "EG", generated_from: {...},
   categories: [{id, parent_id, slug, name_ar, name_en, icon,
                 sort_order, is_active, attrs_schema}],
   locations:  [{id, parent_id, level, slug, name_ar, name_en,
                 name_short_ar, name_short_en, kind, aliases,
                 merged_into_id, former_parent_id,
                 former_grandparent_id, needs_parent, population,
                 source, lat, lng, sort_order, is_active}],
   synonyms:   [{term, expansions: [...]}]}

Arabic category labels are resolved PER COUNTRY from the legacy
taxonomy overrides (AR_COUNTRY_OVERRIDES via ar_label): e.g.
bicycles = "سياكل" in every Gulf country, "دراجة (عجلة)" in EG;
motorcycles = "دبابات" SA / "سياكل" KW / "موتوسيكلات وسكوترات" EG.
Subcategories scoped to other countries (SUBCATEGORY_COUNTRIES:
plates/falcons Gulf-only, buffalo EG-only) are omitted from packs
where they are not visible.

Locations read backend/locations_data seed parts ONLY. The seed is
final: build_locations_data.py already applied the overlay
(add/update/deactivate) when rendering it, so re-applying the overlay
here would overwrite final fields with raw add rows. The overlay is a
build input, never a runtime/generator input. Inactive nodes are kept
with is_active=0 so parent FKs resolve.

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
# Country rows (S05): mirror of backend/seed_data.py COUNTRIES and
# workers/seeds/countries.sql. A pack must be loadable into a clean D1
# on its own, so its country row travels with it (FK target first).
COUNTRY_ROWS = {
    "SA": ("السعودية", "Saudi Arabia", "SAR", "+966", 0),
    "AE": ("الإمارات", "UAE", "AED", "+971", 1),
    "KW": ("الكويت", "Kuwait", "KWD", "+965", 2),
    "QA": ("قطر", "Qatar", "QAR", "+974", 3),
    "BH": ("البحرين", "Bahrain", "BHD", "+973", 4),
    "OM": ("عُمان", "Oman", "OMR", "+968", 5),
    "EG": ("مصر", "Egypt", "EGP", "+20", 6),
}
LEVELS = {"adm1", "adm2", "adm3", "city", "district"}
# Real-seed exception (counted 2026-12-22, count-locations.py): 1174 EG
# nodes carry legacy governorate-head ids (lux-/shr-/mat-/...) instead
# of the eg- prefix; every other country is fully <cc>-prefixed and EG
# hierarchy/coords/links are otherwise clean. The exception is this
# explicit head list only -- a foreign country prefix (sa- in an EG
# pack) or any new head still fails validation. Renaming those ids is
# a data migration (bookmarks/FKs), not a generator decision.
LEGACY_EG_ID_HEADS = frozenset({
    "ba", "jsn", "lux", "luxor", "mat", "matrouh", "new", "north",
    "sharqiya", "shr", "sin", "south", "suez", "suz", "wad",
})
PARENT_LEVEL = {"adm1": None, "adm2": "adm1", "adm3": "adm2",
                "city": "adm3", "district": "adm2"}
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
    """Full client field contract (S05). The posting clients render from
    this verbatim: type/field_type, labels in every language,
    label/label_ar/label_en, options_detail stable keys + localized
    labels, options/options_ar Arabic strings index-aligned,
    subcategories scoping, visible_when, prominence/group/order,
    min/max, placeholder, catalog, variants. Dropping any of these
    silently breaks the form, so nothing is dropped."""
    labels = field.get("labels") or {}
    label_ar = taxonomy.ar_label(field, country)
    out = {
        "key": field["key"], "type": field.get("type"),
        "field_type": field.get("type"),
        "required": bool(field.get("required")),
        "filterable": bool(field.get("filterable")),
        "label": label_ar, "label_ar": label_ar,
        "label_en": labels.get("en"), "labels": dict(labels),
    }
    if field.get("options"):
        visible = [o for o in field["options"]
                   if taxonomy.node_visible_in_country(o, country)]
        out["options_detail"] = [{
            "key": o["key"],
            "label": taxonomy.ar_label(o, country),
            "label_ar": taxonomy.ar_label(o, country),
            "label_en": (o.get("labels") or {}).get("en"),
            "labels": dict(o.get("labels") or {}),
        } for o in visible]
        out["options"] = [taxonomy.ar_label(o, country) for o in visible]
        out["options_ar"] = list(out["options"])
    for key in ("catalog", "subcategories", "visible_when", "min", "max",
                "placeholder", "prominence", "group", "order",
                "derive_from", "suggest_from"):
        if field.get(key) is not None:
            out[key] = field[key]
    if field.get("variants"):
        out["variants"] = [field_schema(v, country, taxonomy)
                           for v in field["variants"]
                           if taxonomy.node_visible_in_country(v, country)]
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
                if taxonomy.node_visible_in_country(f, country)],
                "search_synonyms_ar": list(cat.get("search_synonyms_ar") or [])},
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
                    field_schema(f, country, taxonomy) for f in fields],
                    "search_synonyms_ar": list(
                        sub.get("search_synonyms_ar") or [])},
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


def _part_name(country, index):
    return f"{country}.json" if index == 0 else f"{country}_part{index + 1}.json"


def _read_parts(data_dir, country):
    """Seed part payloads, strict mirror of locations_core._read_parts.

    Manifest must be exactly the canonical sequence for this country,
    every listed part must exist, a part on disk outside the manifest
    is stale drift (error), a missing base with parts present is an
    error, and a missing seed altogether is an error -- never a silent
    zero-node country. Unknown payload keys are an error."""
    base_path = os.path.join(data_dir, _part_name(country, 0))
    if not os.path.isdir(data_dir):
        raise ValueError(f"{country} seed dir missing: {data_dir}")
    if not os.path.exists(base_path):
        orphans = [e for e in os.listdir(data_dir)
                   if re.fullmatch(re.escape(country) + r"_part\d+\.json", e)]
        if orphans:
            raise ValueError(
                f"{country} seed base {_part_name(country, 0)} missing but "
                f"parts present: {sorted(orphans)}")
        raise ValueError(f"{country} seed missing: {base_path}")
    with open(base_path, encoding="utf-8") as fh:
        base = json.load(fh)
    if not isinstance(base, dict):
        raise ValueError(f"{country} seed part is not a JSON object")
    manifest = base.get("parts")
    if manifest is None:
        names, payloads = [_part_name(country, 0)], [base]
    else:
        if not isinstance(manifest, list) or not manifest:
            raise ValueError(f"{country} seed parts manifest is empty/invalid")
        expected = [_part_name(country, i) for i in range(len(manifest))]
        if manifest != expected:
            raise ValueError(
                f"{country} seed parts manifest {manifest!r} != {expected!r}")
        names, payloads = list(manifest), [base]
        for name in names[1:]:
            path = os.path.join(data_dir, name)
            if not os.path.exists(path):
                raise ValueError(f"{country} seed part missing: {name}")
            with open(path, encoding="utf-8") as fh:
                payload = json.load(fh)
            if not isinstance(payload, dict):
                raise ValueError(f"{country} seed part is not a JSON object")
            payloads.append(payload)
    for entry in os.listdir(data_dir):
        if re.fullmatch(re.escape(country) + r"_part\d+\.json", entry) \
                and entry not in names:
            raise ValueError(f"{country} seed stale part not in manifest: {entry}")
    for payload in payloads:
        unknown = set(payload) - {"country", "schema", "nodes", "parts"}
        if unknown:
            raise ValueError(f"{country} seed part has unknown keys: {sorted(unknown)}")
        if payload.get("country") != country or payload.get("schema") != 1:
            raise ValueError(f"{country} seed part country/schema mismatch")
        if not isinstance(payload.get("nodes"), list):
            raise ValueError(f"{country} seed part nodes is not a list")
    return payloads


def build_locations(country, backend_dir):
    """Final seed rows for one country. NO overlay re-application: the
    seed already carries it (see module docstring)."""
    data_dir = os.path.join(backend_dir, "locations_data")
    nodes = {}
    for payload in _read_parts(data_dir, country):
        for node in payload["nodes"]:
            if not isinstance(node, dict) or not node.get("_id"):
                raise ValueError(f"{country} seed node without _id")
            if node["_id"] in nodes:
                raise ValueError(f"{country} seed duplicate node {node['_id']}")
            if node.get("country") not in (None, country):
                raise ValueError(f"location {node['_id']} country mismatch")
            nodes[node["_id"]] = node
    if not nodes:
        raise ValueError(f"{country} seed has zero nodes")
    rows = []
    for node in nodes.values():
        level = node.get("level")
        if level not in LEVELS:
            raise ValueError(f"location {node['_id']} bad level {level!r}")
        aliases = node.get("aliases") or []
        if not isinstance(aliases, list) or \
                any(not isinstance(a, str) for a in aliases):
            raise ValueError(f"location {node['_id']} aliases is not a string list")
        rows.append({
            "id": node["_id"],
            "parent_id": node.get("parent_id") or None,
            "level": level,
            "slug": node.get("slug") or node["_id"],
            # Full names preserved; short names ride alongside (the old
            # generator silently replaced name_ar with the short form).
            "name_ar": node.get("name_ar") or node.get("name_short_ar") or "",
            "name_en": node.get("name_en") or node.get("name_short_en"),
            "name_short_ar": node.get("name_short_ar"),
            "name_short_en": node.get("name_short_en"),
            "kind": node.get("kind"),
            "aliases": list(aliases),
            "merged_into_id": node.get("merged_into") or None,
            "former_parent_id": node.get("former_parent_id") or None,
            "former_grandparent_id": node.get("former_grandparent_id") or None,
            "needs_parent": 1 if node.get("needs_parent") else 0,
            "population": node.get("population"),
            "source": node.get("source"),
            "lat": node.get("lat"), "lng": node.get("lng"),
            "sort_order": node.get("sort") if node.get("sort") is not None else 0,
            "is_active": 0 if node.get("active") is False else 1,
        })
    rows.sort(key=lambda r: (r["parent_id"] or "", r["sort_order"]
                             if isinstance(r["sort_order"], int) else 0, r["id"]))
    return rows


def validate_pack(pack):
    """Mirror of validateSeedPack (src/discovery.mjs)."""
    errors = []
    if pack.get("schema_version") != 1:
        errors.append("schema_version_must_be_1")
    if pack.get("country") not in SUPPORTED:
        errors.append("country_unsupported")
    row = pack.get("country_row")
    if pack.get("country") in COUNTRY_ROWS:
        want = COUNTRY_ROWS[pack["country"]]
        if not isinstance(row, dict) or row.get("code") != pack["country"] \
                or row.get("currency_code") != want[2] \
                or row.get("phone_code") != want[3]:
            errors.append("country_row_mismatch")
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
    locations = pack.get("locations") or []
    by_id = {r["id"]: r for r in locations}
    cc = str(pack.get("country") or "").lower()
    for loc in locations:
        lid = loc["id"]
        if loc.get("level") not in LEVELS:
            errors.append(f"location_level_invalid:{lid}")
        if not lid.startswith(cc + "-") and not (
                cc == "eg" and lid.split("-", 1)[0] in LEGACY_EG_ID_HEADS):
            errors.append(f"location_id_country_prefix:{lid}")
        if loc.get("slug") != lid:
            errors.append(f"location_slug_id_mismatch:{lid}")
        if not str(loc.get("name_en") or "").strip():
            errors.append(f"location_name_en_missing:{lid}")
        if loc.get("is_active") not in (0, 1) or \
                isinstance(loc.get("is_active"), bool):
            errors.append(f"location_is_active_invalid:{lid}")
        if not isinstance(loc.get("sort_order"), int) or \
                isinstance(loc.get("sort_order"), bool):
            errors.append(f"location_sort_order_invalid:{lid}")
        if loc.get("needs_parent", 0) not in (0, 1) or \
                isinstance(loc.get("needs_parent"), bool):
            errors.append(f"location_needs_parent_invalid:{lid}")
        if "aliases" in loc and (not isinstance(loc["aliases"], list) or
                any(not isinstance(a, str) for a in loc["aliases"])):
            errors.append(f"location_aliases_invalid:{lid}")
        lat, lng = loc.get("lat"), loc.get("lng")
        if (lat is None) != (lng is None):
            errors.append(f"location_coords_pair:{lid}")
        elif lat == 0 and lng == 0:
            errors.append(f"location_coords_zero:{lid}")
        for key, bound in (("lat", 90), ("lng", 180)):
            v = loc.get(key)
            if v is not None and (not isinstance(v, (int, float))
                                  or isinstance(v, bool) or abs(v) > bound):
                errors.append(f"location_{key}_invalid:{lid}")
        # Hierarchy: adm1 root; adm2 under adm1 (or declared orphan);
        # adm3/district under adm2; EG village (city) under adm3.
        parent_id = loc.get("parent_id")
        parent = by_id.get(parent_id) if parent_id else None
        level = loc.get("level")
        if level in PARENT_LEVEL:
            want = PARENT_LEVEL[level]
            if want is None:
                if parent_id:
                    errors.append(f"location_parent_level:{lid}")
            elif parent_id is None:
                if not (level == "adm2" and loc.get("needs_parent") == 1):
                    errors.append(f"location_parent_level:{lid}")
            elif parent is not None and parent.get("level") != want:
                errors.append(f"location_parent_level:{lid}")
        if loc.get("is_active") == 1 and parent is not None and \
                parent.get("is_active") == 0:
            errors.append(f"location_parent_inactive:{lid}")
        merged = loc.get("merged_into_id")
        if merged:
            keeper = by_id.get(merged)
            if keeper is None or merged == lid or loc.get("is_active") != 0 \
                    or keeper.get("is_active") != 1 \
                    or keeper.get("merged_into_id"):
                errors.append(f"location_merged_target:{lid}")
        for field in ("former_parent_id", "former_grandparent_id"):
            target = loc.get(field)
            if target and (target not in by_id or target == lid):
                errors.append(f"location_former_target:{lid}")
                break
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
    name_ar, name_en, currency, phone, sort_order = COUNTRY_ROWS[cc]
    lines.append(
        "INSERT INTO countries (code, name_ar, name_en, currency_code,"
        " phone_code, is_active, sort_order, created_at, updated_at) VALUES ("
        + ", ".join(sql_str(v) for v in (
            cc, name_ar, name_en, currency, phone, 1, sort_order,
            now_ms, now_ms))
        + ") ON CONFLICT(code) DO UPDATE SET name_ar=excluded.name_ar,"
          " name_en=excluded.name_en, currency_code=excluded.currency_code,"
          " phone_code=excluded.phone_code, is_active=excluded.is_active,"
          " sort_order=excluded.sort_order;")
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
            # Country guard: an id owned by another country is never
            # overwritten by this pack (seed-hijack guard).
            + ") ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id,"
              " slug=excluded.slug, name_ar=excluded.name_ar,"
              " name_en=excluded.name_en, icon=excluded.icon,"
              " sort_order=excluded.sort_order, is_active=excluded.is_active,"
              " attrs_schema_json=excluded.attrs_schema_json,"
              " updated_at=excluded.updated_at"
              " WHERE categories.country_code = excluded.country_code;")
    for r in depth_sorted(pack["locations"]):
        # merged/former links are stamped in a second pass below: the
        # keeper/former row may sort after this row, and the FK would
        # abort the whole seed load.
        lines.append(
            "INSERT INTO locations (id, country_code, parent_id, level, slug,"
            " name_ar, name_en, name_short_ar, name_short_en, kind,"
            " aliases_json, merged_into_id, former_parent_id,"
            " former_grandparent_id, needs_parent, population, source,"
            " lat, lng, sort_order, is_active, created_at, updated_at) VALUES ("
            + ", ".join(sql_str(v) for v in (
                r["id"], cc, r["parent_id"], r["level"], r["slug"],
                r["name_ar"], r["name_en"], r.get("name_short_ar"),
                r.get("name_short_en"), r.get("kind"),
                json.dumps(r.get("aliases") or [], ensure_ascii=False),
                None, None, None, r.get("needs_parent") or 0,
                r.get("population"), r.get("source"),
                r["lat"], r["lng"], r["sort_order"], r["is_active"],
                now_ms, now_ms))
            + ") ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id,"
              " level=excluded.level, slug=excluded.slug,"
              " name_ar=excluded.name_ar, name_en=excluded.name_en,"
              " name_short_ar=excluded.name_short_ar,"
              " name_short_en=excluded.name_short_en, kind=excluded.kind,"
              " aliases_json=excluded.aliases_json,"
              " merged_into_id=NULL, former_parent_id=NULL,"
              " former_grandparent_id=NULL,"
              " needs_parent=excluded.needs_parent,"
              " population=excluded.population, source=excluded.source,"
              " lat=excluded.lat, lng=excluded.lng,"
              " sort_order=excluded.sort_order, is_active=excluded.is_active,"
              " updated_at=excluded.updated_at"
              " WHERE locations.country_code = excluded.country_code;")
    for r in pack["locations"]:
        if r.get("merged_into_id") or r.get("former_parent_id") or \
                r.get("former_grandparent_id"):
            lines.append(
                "UPDATE locations SET merged_into_id="
                + sql_str(r.get("merged_into_id"))
                + ", former_parent_id=" + sql_str(r.get("former_parent_id"))
                + ", former_grandparent_id="
                + sql_str(r.get("former_grandparent_id"))
                + " WHERE id=" + sql_str(r["id"])
                + " AND country_code=" + sql_str(cc) + ";")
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

    # Build and validate ALL seven packs (plus global id uniqueness)
    # before writing any file: a late failure must not leave partial
    # packs on disk, and a cross-country id collision must abort the
    # whole run, not hijack the earlier country's row at load time.
    packs = {}
    for country in SUPPORTED:
        categories, synonyms = build_categories(country, taxonomy)
        _n_ar, _n_en, _cur, _ph, _so = COUNTRY_ROWS[country]
        packs[country] = {
            "schema_version": 1, "country": country,
            "country_row": {"code": country, "name_ar": _n_ar,
                            "name_en": _n_en, "currency_code": _cur,
                            "phone_code": _ph, "sort_order": _so},
            "generated_from": {
                "taxonomy": "backend/taxonomy.py",
                "locations": f"backend/locations_data/{country}*.json (final seed; overlay already applied at build time)",
            },
            "categories": categories,
            "locations": build_locations(country, os.path.abspath(args.backend)),
            "synonyms": synonyms,
        }
    problems = []
    for country, pack in packs.items():
        errors = validate_pack(pack)
        if errors:
            problems.append(f"{country}: INVALID\n" + "\n".join(errors[:50]))
    for kind in ("locations", "categories"):
        seen = {}
        for country, pack in packs.items():
            for row in pack[kind]:
                if row["id"] in seen:
                    problems.append(
                        f"{kind} id {row['id']} in both {seen[row['id']]} and {country}")
                seen[row["id"]] = country
    if problems:
        print("\n".join(problems))
        return 1
    rendered = {}
    for country in args.country or SUPPORTED:
        pack = packs[country]
        ext = "sql" if args.format == "sql" else "json"
        rendered[country] = (
            pack_to_sql(pack, args.now_ms) if args.format == "sql"
            else json.dumps(pack, ensure_ascii=False, indent=1) + "\n")
    os.makedirs(args.out, exist_ok=True)
    for country, text in rendered.items():
        ext = "sql" if args.format == "sql" else "json"
        path = os.path.join(args.out, f"{country}.{ext}")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)
        pack = packs[country]
        print(f"{country}: {len(pack['categories'])} categories,"
              f" {len(pack['locations'])} locations,"
              f" {len(pack['synonyms'])} synonym terms -> {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
