"""fill_coords_geonames.py — fill missing location coordinates from a
GeoNames country dump (CC BY 4.0; see docs/GEONAMES-ATTRIBUTION-AR.md).

Egypt (default) uses the in-repo dump backend/data/geonames_EG.txt.
Gulf countries (SA/AE/BH/KW/OM/QA) use a dump supplied with
--geonames-dir (geonames_<CC>.txt or <CC>.txt, as extracted from
https://download.geonames.org/export/dump/<CC>.zip); the raw Gulf
dumps are not committed (9.2 MB of text), only the per-fill provenance
(backend/data/geonames_gulf_provenance.json) is. No coordinate is ever
invented: every fill is an exact-name GeoNames row, ambiguity refused.

Matching rules (exact name + country, ambiguity rejected):
  * Candidate names are the node's own Arabic names (name_short_ar,
    name_ar, Arabic aliases; compared after normalize_arabic) and English
    names (name_short_en, name_en; exact, case-insensitive) against the
    GeoNames row's name/asciiname/alternatenames. Egypt: populated-place
    rows only (feature class P); governorates match ADM1 rows by exact
    Arabic name. Gulf: P rows plus ADM2/ADM3/ISL rows (Kuwaiti areas and
    Omani wilayat are ADM2 in GeoNames, Emirati districts ADM3), with
    populated-place rows preferred over administrative centroids of the
    same name, and primary-name matches preferred over alias-only ones.
    Gulf ADM1 rows may also match by exact English name (أبوظبي vs
    GeoNames أبو ظبي; الخور والدخيرة vs الخور والذخيرة) — Egypt keeps
    the settled Arabic-only rule so its fills do not change.
  * Saudi adm1 nodes are the owner's five macro-regions (الوسطى/الغربية/
    الشرقية/الجنوبية/الشمالية), not GeoNames' 13 provinces: they are
    never filled from ADM1 rows (الشرقية would collide with Eastern
    Province) and no admin1-code filter is derived for SA. SA districts
    anchor on their parent city instead.
  * Tier A (same governorate): GeoNames admin1 code must map to the
    node's adm1 ancestor, and all same-governorate hits must form a
    single cluster (<=1 km spread Egypt, <=5 km Gulf — duplicate
    GeoNames rows for one district sit a few km apart; distinct
    same-name places in one emirate/governorate are far wider, e.g.
    الخالدية in Abu Dhabi city vs Al Ain, 139 km). Same-name places in
    other governorates never supply coordinates. Gulf: when the nearest
    coordinate-bearing ancestor is a city (not the governorate itself),
    the hit must also lie within 60 km of it (a same-emirate hit 128 km
    from the parent city is a different place, e.g. الغدير).
  * Tier B (near parent): no same-governorate hit, but exactly one hit
    cluster near the nearest coordinate-bearing ancestor and no rival
    hit a little farther out. Egypt: <=15 km, rival <=45 km (rescues
    GeoNames admin1 errors around Greater Cairo / split governorates).
    Gulf: <=40 km (Riyadh/Jeddah districts sit that far from the city
    point), rival within max(45 km, twice the near distance).
  * Tier C (unique in country, Gulf only): no city anchor (adm2 nodes
    whose only ancestor is the governorate, SA adm2 under a macro
    region) and every exact-name hit in the country forms one cluster.
    A same-name place GeoNames does not list cannot be ruled out, so
    this tier never applies when a city anchor exists to check against.
  * Alias-only matches (the row matches an Arabic alias but none of the
    node's primary Arabic/English names) additionally require a
    coordinate-bearing ancestor within 30 km: aliases are often generic
    (زيتون under الضبعة must not inherit a Zaytun near Siwa, 330 km
    away, just because both are in Matrouh governorate). Gulf adm1
    fills from this same run count as anchors for their children.
  * Gulf rows outside a generous country bounding box are refused
    outright (the dumps contain misfiled rows, e.g. BH "Magsha" at
    lng 40, an SA PPLX in Iraq).
  * Reverse ambiguity: one GeoNames row claimed by several nodes is
    accepted only when the claimants are the same place at several
    levels (ancestor/descendant, or same parent + same name); a row
    whose exact coordinates an existing node elsewhere already carries
    also rejects the claim. Otherwise every claimant is rejected.
    Re-run until it accepts 0: filled nodes become anchors for a few
    further near-parent matches.

Usage: python fill_coords_geonames.py [--country CC] [--geonames-dir DIR]
                                      [--apply]
  default  dry-run report only
  --apply  merge {lat, lng, confidence} into <CC>_overlay.json "update"
           (then run build_locations_data.py to regenerate <CC>.json);
           Gulf fills also merge into geonames_gulf_provenance.json
"""
from __future__ import annotations

import argparse
import collections
import json
import math
import os
import re
import sys

sys.path.insert(0, os.path.dirname(__file__))
from search_engine import normalize_arabic  # noqa: E402

_HERE = os.path.dirname(__file__)
_AR = re.compile(r"[؀-ۿ]")
_FEATURE_RANK = {"PPLC": 0, "PPLA": 1, "PPLA2": 2, "PPLA3": 3,
                 "PPLA4": 4, "PPLX": 5, "PPL": 6}
# Generous country bounding boxes (lat_min, lat_max, lng_min, lng_max),
# Gulf only; Egypt keeps its settled behaviour (no box).
_BBOX = {
    "SA": (16.0, 32.2, 34.5, 55.7),
    "AE": (22.5, 26.5, 51.0, 56.5),
    "KW": (28.5, 30.2, 46.5, 48.9),   # incl. Umm al Maradim / Qaruh is.
    "QA": (24.4, 26.3, 50.7, 52.5),   # incl. Halul island
    "BH": (25.5, 26.4, 50.3, 50.9),   # incl. Hawar islands
    "OM": (16.5, 26.6, 52.0, 59.9),   # incl. Musandam islands
}
_PROVENANCE = os.path.join(_HERE, "data", "geonames_gulf_provenance.json")


def haversine_km(lat1, lng1, lat2, lng2):
    p = math.pi / 180
    a = (math.sin((lat2 - lat1) * p / 2) ** 2
         + math.cos(lat1 * p) * math.cos(lat2 * p)
         * math.sin((lng2 - lng1) * p / 2) ** 2)
    return 12742 * math.asin(math.sqrt(a))


def load_geonames(path, cc):
    rows = []
    for line in open(path, encoding="utf-8"):
        cols = line.rstrip("\n").split("\t")
        if len(cols) >= 19 and cols[8] == cc:
            rows.append({
                "geonameid": cols[0], "name": cols[1], "ascii": cols[2],
                "alternates": cols[3].split(","),
                "lat": float(cols[4]), "lng": float(cols[5]),
                "fclass": cols[6], "fcode": cols[7], "admin1": cols[10],
                "population": int(cols[14]) if cols[14] else 0,
            })
    return rows


def arabic_names(row):
    names = set()
    for alt in row["alternates"]:
        alt = alt.strip().strip("‎‏")
        if alt and _AR.search(alt) and not re.search(r"[A-Za-z]", alt):
            names.add(normalize_arabic(alt))
    if _AR.search(row["name"]):
        names.add(normalize_arabic(row["name"]))
    return names


def english_names(row):
    names = {row["name"].lower(), row["ascii"].lower()}
    for alt in row["alternates"]:
        alt = alt.strip()
        if re.fullmatch(r"[A-Za-z0-9 .'\-]+", alt):
            names.add(alt.lower())
    return names


def pick_row(rows):
    """Deterministic representative of a duplicate cluster."""
    return sorted(rows, key=lambda r: (_FEATURE_RANK.get(r["fcode"], 9),
                                       -r["population"], r["geonameid"]))[0]


def cluster_ok(rows, max_spread_km=1.0):
    return all(haversine_km(a["lat"], a["lng"], b["lat"], b["lng"])
               <= max_spread_km for a in rows for b in rows)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--country", default="EG")
    parser.add_argument("--geonames-dir", default=os.path.join(_HERE, "data"))
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    cc = args.country.upper()
    gulf = cc != "EG"
    dump = next((p for p in (os.path.join(args.geonames_dir,
                                          f"geonames_{cc}.txt"),
                             os.path.join(args.geonames_dir, f"{cc}.txt"))
                 if os.path.exists(p)), None)
    if dump is None:
        raise SystemExit(f"no GeoNames dump for {cc} in {args.geonames_dir} "
                         f"(expected geonames_{cc}.txt or {cc}.txt; "
                         f"download https://download.geonames.org/export/"
                         f"dump/{cc}.zip)")
    nodes_path = os.path.join(_HERE, "locations_data", f"{cc}.json")
    overlay_path = os.path.join(_HERE, "locations_data", f"{cc}_overlay.json")
    nodes = json.load(open(nodes_path, encoding="utf-8"))["nodes"]
    by_id = {n["_id"]: n for n in nodes}
    rows = load_geonames(dump, cc)
    bbox = _BBOX.get(cc)

    def in_bbox(row):
        return bbox is None or (bbox[0] <= row["lat"] <= bbox[1]
                                and bbox[2] <= row["lng"] <= bbox[3])

    def ancestors(node):
        out, seen = [], set()
        cur = by_id.get(node.get("parent_id"))
        while cur and cur["_id"] not in seen:
            seen.add(cur["_id"])
            out.append(cur)
            cur = by_id.get(cur.get("parent_id"))
        return out

    def governorate(node):
        if node["level"] == "adm1":
            return node
        return next((a for a in ancestors(node) if a["level"] == "adm1"),
                    None)

    # GeoNames admin1 code -> adm1 node, by exact name on the ADM1 row.
    # Egypt: Arabic only; 26/27 map exactly and the leftover pair (code
    # 22 محافظة مطروح vs node مرسى مطروح) is matched by elimination for
    # governorate filtering only — its own coordinates stay unfilled
    # because the name is not exact. Gulf: Arabic or English exact
    # (see module docstring); Qatar's الشحانية (GeoNames "Al-Shahaniya",
    # no Arabic alternate) is the elimination pair there. SA macro
    # regions never map.
    adm1_nodes = [n for n in nodes if n["level"] == "adm1"]
    code_to_gov, adm1_row_for_gov, adm1_match_lang = {}, {}, {}
    if cc != "SA":
        for row in rows:
            if row["fcode"] != "ADM1" or not in_bbox(row):
                continue
            ar_names, en_names = arabic_names(row), english_names(row)
            hits = []
            for n in adm1_nodes:
                if (normalize_arabic(n["name_short_ar"]) in ar_names
                        or normalize_arabic(n["name_ar"]) in ar_names):
                    hits.append((n, "ar"))
                elif gulf and ((n.get("name_short_en") or "").lower()
                               in en_names
                               or (n.get("name_en") or "").lower()
                               in en_names):
                    hits.append((n, "en"))
            if len(hits) == 1:
                node, lang = hits[0]
                code_to_gov[row["admin1"]] = node["_id"]
                adm1_row_for_gov[node["_id"]] = row
                adm1_match_lang[node["_id"]] = lang
        unmapped_codes = {r["admin1"] for r in rows if r["fcode"] == "ADM1"} \
            - set(code_to_gov)
        unmapped_govs = [n for n in adm1_nodes
                         if n["_id"] not in code_to_gov.values()]
        if len(unmapped_codes) == len(unmapped_govs) == 1:
            code_to_gov[unmapped_codes.pop()] = unmapped_govs[0]["_id"]
            print(f"admin1 elimination mapping: {unmapped_govs[0]['_id']} "
                  "(name not exact; governorate filter only)")

    index_ar, index_en = collections.defaultdict(list), \
        collections.defaultdict(list)
    for row in rows:
        if gulf:
            if not (row["fclass"] == "P"
                    or row["fcode"] in ("ADM2", "ADM3", "ISL")):
                continue
        elif row["fclass"] != "P":
            continue
        if not in_bbox(row):
            continue
        for name in arabic_names(row):
            index_ar[name].append(row)
        for name in english_names(row):
            index_en[name].append(row)

    missing = [n for n in nodes if n.get("active", True)
               and not (n.get("lat") and n.get("lng"))]
    stats = collections.Counter()
    claims = {}  # node_id -> (row, confidence)
    # Gulf adm1 fills double as anchors for their children in this run.
    virtual_anchor = {}
    if gulf:
        for node in missing:
            if node["level"] == "adm1" and node["_id"] in adm1_row_for_gov:
                row = adm1_row_for_gov[node["_id"]]
                virtual_anchor[node["_id"]] = (row["lat"], row["lng"])

    def anchor_of(node):
        """(lat, lng, level) of nearest coordinate-bearing ancestor."""
        for anc in ancestors(node):
            if anc.get("lat") and anc.get("lng"):
                return anc["lat"], anc["lng"], anc["level"]
            if anc["_id"] in virtual_anchor:
                lat, lng = virtual_anchor[anc["_id"]]
                return lat, lng, anc["level"]
        return None

    def refine(hits, primary_ids):
        """Gulf: prefer primary-name matches, then populated places."""
        if not gulf:
            return hits
        primary = [r for r in hits if r["geonameid"] in primary_ids]
        if primary:
            hits = primary
        populated = [r for r in hits if r["fclass"] == "P"]
        return populated or hits

    cluster_km = 5.0 if gulf else 1.0
    for node in missing:
        gov = governorate(node)
        if node["level"] == "adm1":
            if cc == "SA":
                stats["adm1_macro_region_skipped"] += 1
                continue
            row = adm1_row_for_gov.get(node["_id"])
            if row:
                conf = ("geonames-adm1-exact-name"
                        if adm1_match_lang[node["_id"]] == "ar"
                        else "geonames-adm1-exact-name-en")
                claims[node["_id"]] = (row, conf)
                stats["adm1_exact"] += 1
            else:
                stats["adm1_no_exact_name"] += 1
            continue
        hits, primary_ids = {}, set()
        ar_primary = {normalize_arabic(node.get("name_short_ar") or ""),
                      normalize_arabic(node.get("name_ar") or "")}
        ar_aliases = {normalize_arabic(a)
                      for a in node.get("aliases", []) if _AR.search(a)}
        for name in ar_primary - {""}:
            for row in index_ar.get(name, []):
                hits[row["geonameid"]] = row
                primary_ids.add(row["geonameid"])
        for name in ar_aliases - ar_primary - {""}:
            for row in index_ar.get(name, []):
                hits.setdefault(row["geonameid"], row)
        for name in {(node.get("name_short_en") or "").lower(),
                     (node.get("name_en") or "").lower()} - {""}:
            for row in index_en.get(name, []):
                hits[row["geonameid"]] = row
                primary_ids.add(row["geonameid"])
        hits = list(hits.values())
        if not hits:
            stats["no_exact_name_hit"] += 1
            continue
        anchor = anchor_of(node)
        city_anchor = anchor if anchor and anchor[2] != "adm1" else None
        same_gov = refine([r for r in hits
                           if gov and code_to_gov.get(r["admin1"])
                           == gov["_id"]], primary_ids)
        candidate = None
        if same_gov:
            if not cluster_ok(same_gov, cluster_km):
                stats["ambiguous_same_governorate_spread"] += 1
            elif gulf and city_anchor and min(
                    haversine_km(r["lat"], r["lng"],
                                 city_anchor[0], city_anchor[1])
                    for r in same_gov) > 60:
                stats["same_governorate_far_from_parent_rejected"] += 1
                print("same-governorate far reject", node["_id"],
                      node["name_short_ar"], "->",
                      [(r["name"], r["lat"], r["lng"]) for r in same_gov])
            else:
                candidate = (pick_row(same_gov),
                             "geonames-exact-name-gov-match",
                             "tier_a_same_governorate")
        elif gulf and city_anchor is None:
            country_hits = refine(hits, primary_ids)
            if cluster_ok(country_hits, cluster_km):
                candidate = (pick_row(country_hits),
                             "geonames-exact-name-unique-country",
                             "tier_c_unique_country")
            else:
                stats["no_anchor_ambiguous_country"] += 1
        elif anchor is None:
            stats["other_governorate_only_no_anchor"] += 1
        else:
            near_km = 40 if gulf else 15
            near = refine([r for r in hits
                           if haversine_km(r["lat"], r["lng"],
                                           anchor[0], anchor[1]) <= near_km],
                          primary_ids)
            near_ids = {r["geonameid"] for r in near}
            if gulf and near:
                near_dist = min(haversine_km(r["lat"], r["lng"],
                                             anchor[0], anchor[1])
                                for r in near)
                rival_km = max(45.0, 2 * near_dist)
            else:
                rival_km = 45.0
            rivals = [r for r in refine(hits, primary_ids)
                      if r["geonameid"] not in near_ids
                      and haversine_km(r["lat"], r["lng"],
                                       anchor[0], anchor[1]) <= rival_km]
            if near and not rivals and cluster_ok(near, cluster_km):
                candidate = (pick_row(near),
                             "geonames-exact-name-near-parent",
                             "tier_b_near_parent")
            else:
                stats["other_governorate_only_rejected"] += 1
        if candidate is None:
            continue
        row, confidence, stat_key = candidate
        if row["geonameid"] not in primary_ids and (
                anchor is None
                or haversine_km(row["lat"], row["lng"],
                                anchor[0], anchor[1]) > 30):
            stats["alias_only_far_from_parent_rejected"] += 1
            print("alias-only far reject", node["_id"],
                  node["name_short_ar"], "->", row["name"],
                  row["lat"], row["lng"])
            continue
        claims[node["_id"]] = (row, confidence)
        stats[stat_key] += 1

    # Reverse ambiguity: one GeoNames row, several claimant nodes.
    def same_place(a, b):
        if a["_id"] == b["_id"]:
            return True
        if a["_id"] in {x["_id"] for x in ancestors(b)}:
            return True
        if b["_id"] in {x["_id"] for x in ancestors(a)}:
            return True
        return (a.get("parent_id") and a["parent_id"] == b.get("parent_id")
                and normalize_arabic(a["name_short_ar"])
                == normalize_arabic(b["name_short_ar"]))

    # A row is also already owned when an existing node carries its exact
    # coordinates (eg-gn<geonameid> imports and earlier overlay fills),
    # so re-running after new anchors appear cannot assign one row to a
    # second, distinct same-name place.
    coord_owners = collections.defaultdict(list)
    for node in nodes:
        if node.get("active", True) and node.get("lat") and node.get("lng"):
            coord_owners[(node["lat"], node["lng"])].append(node)
    by_row = collections.defaultdict(list)
    for node_id, (row, _conf) in claims.items():
        by_row[row["geonameid"]].append(node_id)
    rejected = set()
    for geonameid, node_ids in by_row.items():
        claimants = [by_id[i] for i in node_ids]
        row = claims[node_ids[0]][0]
        owners = [o for o in coord_owners.get((row["lat"], row["lng"]), [])
                  if o["_id"] not in node_ids]
        ok = all(same_place(a, b) for a in claimants for b in claimants)
        if ok:
            ok = all(same_place(owner, c)
                     for owner in owners for c in claimants)
        if not ok:
            rejected.update(node_ids)
            stats["reverse_ambiguous_rejected"] += len(node_ids)
            print("reverse-ambiguous row", geonameid,
                  [(c["_id"], c["name_short_ar"],
                    (governorate(c) or {}).get("name_short_ar"))
                   for c in claimants],
                  "owners", [o["_id"] for o in owners])
    for node_id in rejected:
        del claims[node_id]

    print(f"{cc} active nodes missing coordinates: {len(missing)}")
    for key in sorted(stats):
        print(f"  {key}: {stats[key]}")
    print(f"accepted fills: {len(claims)}")
    for node_id in sorted(claims):
        row, conf = claims[node_id]
        node = by_id[node_id]
        print(f"  {node_id} {node['name_short_ar']} "
              f"({(governorate(node) or {}).get('name_short_ar')}) "
              f"-> geonames {row['geonameid']} {row['name']} "
              f"{row['lat']},{row['lng']} [{conf}]")

    if not args.apply:
        print(f"dry-run only; pass --apply to write {cc}_overlay.json")
        return 0
    overlay = json.load(open(overlay_path, encoding="utf-8"))
    update = overlay.setdefault("update", {})
    for node_id, (row, conf) in claims.items():
        entry = update.setdefault(node_id, {})
        if entry.get("lat") and entry.get("lng"):
            raise SystemExit(f"{node_id} already has overlay coordinates")
        entry["confidence"] = conf
        entry["lat"] = row["lat"]
        entry["lng"] = row["lng"]
    overlay["update"] = {k: update[k] for k in sorted(update)}
    with open(overlay_path, "w", encoding="utf-8") as fh:
        fh.write(json.dumps(overlay, ensure_ascii=False, indent=1,
                            sort_keys=True) + "\n")
    print(f"wrote {len(claims)} updates to {cc}_overlay.json; "
          "now run build_locations_data.py")
    if gulf and claims:
        provenance = {}
        if os.path.exists(_PROVENANCE):
            provenance = json.load(open(_PROVENANCE, encoding="utf-8"))
        fills = provenance.setdefault(cc, {})
        for node_id, (row, conf) in claims.items():
            fills[node_id] = {
                "geonameid": int(row["geonameid"]),
                "geonames_name": row["name"],
                "feature_code": row["fcode"],
                "lat": row["lat"], "lng": row["lng"],
                "confidence": conf,
            }
        provenance[cc] = {k: fills[k] for k in sorted(fills)}
        with open(_PROVENANCE, "w", encoding="utf-8") as fh:
            fh.write(json.dumps(provenance, ensure_ascii=False, indent=1,
                                sort_keys=True) + "\n")
        print(f"merged {len(claims)} fills into "
              "data/geonames_gulf_provenance.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
