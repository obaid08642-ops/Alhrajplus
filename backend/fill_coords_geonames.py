"""fill_coords_geonames.py — fill missing EG location coordinates from the
in-repo GeoNames dump (backend/data/geonames_EG.txt, CC BY 4.0).

Egypt is the only supported country with a GeoNames dump in this repo
(SA/AE/BH/KW/OM/QA have none), so only EG nodes can be filled this way;
no coordinate is ever invented or taken from outside the repo.

Matching rules (exact name + country EG, ambiguity rejected):
  * Candidate names are the node's own Arabic names (name_short_ar,
    name_ar, Arabic aliases; compared after normalize_arabic) and English
    names (name_short_en, name_en; exact, case-insensitive) against the
    GeoNames row's name/asciiname/alternatenames. Populated-place rows
    only (feature class P); governorates match ADM1 rows by exact Arabic
    name.
  * Tier A (same governorate): GeoNames admin1 code must map to the
    node's governorate, and all same-governorate hits must form a single
    cluster (<=1 km spread; duplicate GeoNames rows for one place).
    Same-name places in other governorates never supply coordinates
    (e.g. العامرية in Fayoum must not inherit Alexandria's).
  * Tier B (near parent): no same-governorate hit, but exactly one hit
    cluster within 15 km of the nearest coordinate-bearing ancestor and
    no rival hit within 45 km. This rescues GeoNames admin1 errors
    around Greater Cairo / split governorates (الزمالك coded Giza,
    أرمنت coded Qena) without accepting far-away same-name places.
  * Alias-only matches (the row matches an Arabic alias but none of the
    node's primary Arabic/English names) additionally require a
    coordinate-bearing ancestor within 30 km: aliases are often generic
    (زيتون under الضبعة must not inherit a Zaytun near Siwa, 330 km
    away, just because both are in Matrouh governorate).
  * Reverse ambiguity: one GeoNames row claimed by several nodes is
    accepted only when the claimants are the same place at several
    levels (ancestor/descendant, or same parent + same name); a row
    whose exact coordinates an existing node elsewhere already carries
    also rejects the claim. Otherwise every claimant is rejected.
    Re-run until it accepts 0: filled governorates become anchors for
    a few further near-parent matches.

Usage: python fill_coords_geonames.py [--apply]
  default  dry-run report only
  --apply  merge {lat, lng, confidence} into EG_overlay.json "update"
           (then run build_locations_data.py to regenerate EG.json)
"""
from __future__ import annotations

import collections
import json
import math
import os
import re
import sys

sys.path.insert(0, os.path.dirname(__file__))
from search_engine import normalize_arabic  # noqa: E402

_HERE = os.path.dirname(__file__)
_GEONAMES = os.path.join(_HERE, "data", "geonames_EG.txt")
_NODES = os.path.join(_HERE, "locations_data", "EG.json")
_OVERLAY = os.path.join(_HERE, "locations_data", "EG_overlay.json")
_AR = re.compile(r"[؀-ۿ]")
_FEATURE_RANK = {"PPLC": 0, "PPLA": 1, "PPLA2": 2, "PPLA3": 3,
                 "PPLA4": 4, "PPLX": 5, "PPL": 6}


def haversine_km(lat1, lng1, lat2, lng2):
    p = math.pi / 180
    a = (math.sin((lat2 - lat1) * p / 2) ** 2
         + math.cos(lat1 * p) * math.cos(lat2 * p)
         * math.sin((lng2 - lng1) * p / 2) ** 2)
    return 12742 * math.asin(math.sqrt(a))


def load_geonames():
    rows = []
    for line in open(_GEONAMES, encoding="utf-8"):
        cols = line.rstrip("\n").split("\t")
        if len(cols) >= 19 and cols[8] == "EG":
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
    """Deterministic representative of a <=1 km duplicate cluster."""
    return sorted(rows, key=lambda r: (_FEATURE_RANK.get(r["fcode"], 9),
                                       -r["population"], r["geonameid"]))[0]


def cluster_ok(rows, max_spread_km=1.0):
    return all(haversine_km(a["lat"], a["lng"], b["lat"], b["lng"])
               <= max_spread_km for a in rows for b in rows)


def main() -> int:
    apply_changes = "--apply" in sys.argv
    nodes = json.load(open(_NODES, encoding="utf-8"))["nodes"]
    by_id = {n["_id"]: n for n in nodes}
    rows = load_geonames()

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

    # GeoNames admin1 code -> governorate node, by exact Arabic name on
    # the ADM1 row. 26/27 map exactly; the leftover pair (code 22
    # محافظة مطروح vs node مرسى مطروح) is matched by elimination for
    # governorate filtering only — its own coordinates stay unfilled
    # because the name is not exact.
    adm1_nodes = [n for n in nodes if n["level"] == "adm1"]
    code_to_gov, adm1_row_for_gov = {}, {}
    for row in rows:
        if row["fcode"] != "ADM1":
            continue
        names = arabic_names(row)
        hits = [n for n in adm1_nodes
                if normalize_arabic(n["name_short_ar"]) in names
                or normalize_arabic(n["name_ar"]) in names]
        if len(hits) == 1:
            code_to_gov[row["admin1"]] = hits[0]["_id"]
            adm1_row_for_gov[hits[0]["_id"]] = row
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
        if row["fclass"] != "P":
            continue
        for name in arabic_names(row):
            index_ar[name].append(row)
        for name in english_names(row):
            index_en[name].append(row)

    missing = [n for n in nodes if n.get("active", True)
               and not (n.get("lat") and n.get("lng"))]
    stats = collections.Counter()
    claims = {}  # node_id -> (row, confidence)
    for node in missing:
        gov = governorate(node)
        if node["level"] == "adm1":
            row = adm1_row_for_gov.get(node["_id"])
            if row:
                claims[node["_id"]] = (row, "geonames-adm1-exact-name")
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
        anchor = next((a for a in ancestors(node)
                       if a.get("lat") and a.get("lng")), None)
        same_gov = [r for r in hits
                    if gov and code_to_gov.get(r["admin1"]) == gov["_id"]]
        candidate = None
        if same_gov:
            if cluster_ok(same_gov):
                candidate = (pick_row(same_gov),
                             "geonames-exact-name-gov-match",
                             "tier_a_same_governorate")
            else:
                stats["ambiguous_same_governorate_spread"] += 1
        elif anchor is None:
            stats["other_governorate_only_no_anchor"] += 1
        else:
            near = [r for r in hits
                    if haversine_km(r["lat"], r["lng"],
                                    anchor["lat"], anchor["lng"]) <= 15]
            rivals = [r for r in hits if r not in near
                      and haversine_km(r["lat"], r["lng"],
                                       anchor["lat"], anchor["lng"]) <= 45]
            if near and not rivals and cluster_ok(near):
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
                                anchor["lat"], anchor["lng"]) > 30):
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

    print(f"EG active nodes missing coordinates: {len(missing)}")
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

    if not apply_changes:
        print("dry-run only; pass --apply to write EG_overlay.json")
        return 0
    overlay = json.load(open(_OVERLAY, encoding="utf-8"))
    update = overlay.setdefault("update", {})
    for node_id, (row, conf) in claims.items():
        entry = update.setdefault(node_id, {})
        if entry.get("lat") and entry.get("lng"):
            raise SystemExit(f"{node_id} already has overlay coordinates")
        entry["confidence"] = conf
        entry["lat"] = row["lat"]
        entry["lng"] = row["lng"]
    overlay["update"] = {k: update[k] for k in sorted(update)}
    with open(_OVERLAY, "w", encoding="utf-8") as fh:
        fh.write(json.dumps(overlay, ensure_ascii=False, indent=1))
    print(f"wrote {len(claims)} updates to EG_overlay.json; "
          "now run build_locations_data.py")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
