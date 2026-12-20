"""fill_coords_osm.py — fill missing location coordinates from
OpenStreetMap (ODbL; see docs/OSM-ATTRIBUTION-AR.md).

Source data: Geofabrik dated extracts (egypt-YYMMDD.osm.pbf,
gcc-states-YYMMDD.osm.pbf from https://download.geofabrik.de). The raw
extracts are not committed; the per-fill provenance
(backend/data/osm_coords_provenance.json) is. Overpass was tried first
(2026-12-10) and is unusable from the sandbox: overpass-api.de bans the
egress IP, kumi/private.coffee mirrors return a broken-backend error,
nchc/openstreetmap.fr return empty replies.

Two steps, so matching is testable without a PBF parser:
  1. --extract in.osm.pbf out.json   (needs pyosmium: pip install osmium)
     Keeps place=* settlement features and boundary=administrative
     features carrying a name tag. Coordinates are the node position or
     the polygon centroid of the largest outer ring. Boundary features
     with admin_level<=6 also carry their outer rings (governorate
     point-in-polygon checks).
  2. --country CC --features out.json [--apply]
     Exact-name matching only; ambiguity refused; no invented coords.
     --apply merges {lat, lng, confidence} into <CC>_overlay.json
     "update" and per-fill provenance, then regenerate with
     build_locations_data.py --country CC.

Matching rules (mirror fill_coords_geonames.py where OSM allows):
  * Names: node primary Arabic (name_short_ar/name_ar) and English
    (name_short_en/name_en), plus Arabic/English aliases, against the
    feature's name/name:ar/name:en/official_name* (primary) and
    alt_name*/short_name*/loc_name* (alternate; old_name* is refused —
    a historic name is not evidence for the current place). Arabic
    compared after normalize_arabic, English exact case-insensitive.
    A match through a node alias or a feature alternate name is an
    "alias match" and gets stricter guards below.
  * Eligible features: place in city/town/village/hamlet/suburb/
    neighbourhood/quarter/borough/district/locality/municipality/
    county/island/islet/archipelago, or boundary=administrative with
    admin_level 5..10. Place nodes are preferred over ways/relations,
    and place features over boundary centroids of the same name. A
    boundary/region centroid whose polygon is huge (>1500 km2) never
    supplies coordinates for a district/village node.
  * Tier A (same governorate): the hit lies inside the OSM boundary
    polygon (admin_level<=6) whose primary name exactly matches the
    node's adm1 ancestor — the OSM analogue of the GeoNames admin1
    filter. All same-governorate hits must form one cluster (<=4 km
    spread Egypt, <=7 km Gulf: a place node and its boundary centroid
    sit that far apart; distinct same-name places are wider). When the
    nearest coordinate-bearing ancestor is not the governorate itself,
    the hit must also lie within 50 km of it (دار السلام under طامية
    must not take the same-name place 56 km west in Fayoum once
    طامية itself is filled — the far-from-parent-markaz guard below
    only fires while the anchor is still the governorate).
  * Tier B (near parent): no same-governorate hit, but exactly one hit
    cluster within 30 km (Egypt) / 40 km (Gulf) of the nearest
    coordinate-bearing ancestor and no rival same-name hit within
    max(45 km, twice the near distance).
  * Tier C (unique in country, adm2 only): the node's only anchor is
    its governorate (Gulf cities, Egyptian markaz/new cities) and every
    exact primary-name hit in the country forms one cluster. Never for
    districts/villages: a same-name place OSM does not list cannot be
    ruled out at that granularity.
  * Alias matches additionally require a coordinate-bearing ancestor
    within 30 km, unless the hit is Tier A and the anchor is the
    governorate itself (bare-name aliases of adm2 cities, e.g. السلع).
  * Generic names (الشمالية/الكورنيش/وسط البلد/... — descriptors, not
    identities) additionally require a non-governorate anchor within
    20 km, primary match or not.
  * Hits outside a generous country bounding box are refused (the GCC
    extract also contains Saudi Arabia; bbox + governorate/parent
    checks keep countries isolated).
  * Reverse ambiguity: one OSM feature claimed by several nodes is
    accepted only when the claimants form one same-place group at
    several levels (ancestor/descendant or same parent + same name,
    connected through a namesake ancestor: markaz + its city section
    + its village copy are one town); a claim
    whose point sits within 0.5 km of an existing active node with the
    same primary name (a different node already owning that place)
    also rejects. Otherwise every claimant is rejected — with one
    narrow exception: when the claimant groups (same-place groups)
    each have a comparable non-governorate anchor and one group sits
    within 5 km of its anchor while every rival group is at least
    2 km and 40% farther from its own anchor, the near group wins and
    only the rivals reject (6th of October's numbered districts vs
    Sheikh Zayed's same-numbered districts: the OSM suburb nodes sit
    by the October centre, 7-12 km from the Zayed centre). A
    governorate-centroid anchor is never comparable for this.
  * Tier A cluster poisoning: a same-governorate hit matched only by
    generic descriptor names (e.g. English "First" hitting قسم أول
    polygons) does not create cluster ambiguity against a hit
    matched by the node's full name_ar/name_en; generic-only hits are
    dropped from the in-governorate set when a full-name hit is
    present there. A hit matched by a non-generic short name still
    counts as a rival (حي المحطة in Kom Ombo must not silently win
    over المحطة village for an Aswan-city node).
  Re-run until it accepts 0: filled nodes become anchors for a few
  further near-parent matches.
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
from locations_core import (load_overlay, load_seed_file_nodes,  # noqa: E402
                            render_overlay_parts, write_parts)
from search_engine import normalize_arabic  # noqa: E402

_HERE = os.path.dirname(__file__)
_AR = re.compile(r"[؀-ۿ]")
_EN_OK = re.compile(r"[A-Za-z0-9 .'\-]+")
_BBOX = {  # (lat_min, lat_max, lng_min, lng_max), as fill_coords_geonames
    "EG": (21.9, 31.8, 24.5, 37.0),
    # SA adm1 nodes are the owner's 5 macro regions (no coordinates, no
    # OSM boundary of that name), so Tier A rings never fire for SA:
    # districts fill by Tier B near-parent (their adm2 city anchor) and
    # adm2 cities by Tier C, exactly as in the GeoNames SA round.
    "SA": (16.0, 32.2, 34.5, 55.7),
    "AE": (22.5, 26.5, 51.0, 56.5),
    "KW": (28.5, 30.2, 46.5, 48.9),
    "QA": (24.4, 26.3, 50.7, 52.5),
    "BH": (25.5, 26.4, 50.3, 50.9),
    "OM": (16.5, 26.6, 52.0, 59.9),
}
_PLACE_OK = {
    "city", "town", "village", "hamlet", "suburb", "neighbourhood",
    "quarter", "borough", "district", "locality", "municipality",
    "county",
}
# Non-settlement place types are never identity evidence for a
# city/district node: bh-so-hajiyat (East Riffa district) took the
# coords of the uninhabited Al Hajiyat archipelago in Hawar, 52.6 km
# away, via exact-name match. Refuse even if boundary=administrative.
_PLACE_REFUSE = {"island", "islet", "archipelago", "sea", "ocean",
                 "bay", "strait", "peninsula", "cape", "mountain",
                 "peak", "volcano", "desert", "forest", "wetland"}
# Normalized generic descriptors: exact match is not identity evidence.
_GENERIC = {normalize_arabic(w) for w in (
    "الشمالية", "الجنوبية", "الشرقية", "الغربية", "الوسطى", "الجديدة",
    "القديمة", "الكورنيش", "وسط البلد", "المنطقة الشمالية",
    "المنطقة الجنوبية", "المنطقة الشرقية", "المنطقة الغربية",
    "المنطقة الصناعية", "الحي الجديد", "الحي القديم", "المدينة القديمة",
    "المدينة الجديدة", "شمال", "جنوب", "شرق", "غرب",
)} | {
    "industrial zone", "industrial area", "north", "south", "east",
    "west", "new city", "old city", "corniche", "downtown",
    "new district", "old district", "the industrial zone",
    "first", "second", "third", "fourth", "fifth", "sixth", "seventh",
    "eighth", "ninth", "tenth",
} | {normalize_arabic(w) for w in (
    "الأول", "الأولى", "الثاني", "الثانية", "الثالث", "الثالثة",
    "الرابع", "الرابعة", "الخامس", "الخامسة", "السادس", "السادسة",
    "السابع", "السابعة", "الثامن", "الثامنة", "التاسع", "التاسعة",
    "العاشر", "العاشرة", "الحي الأول", "الحي الثاني", "الحي الثالث",
)}
_PROVENANCE = os.path.join(_HERE, "data", "osm_coords_provenance.json")
_PRIMARY_TAGS = ("name", "name:ar", "name:en", "official_name",
                 "official_name:ar", "official_name:en")
_ALT_TAGS = ("alt_name", "alt_name:ar", "alt_name:en", "short_name",
             "short_name:ar", "short_name:en", "loc_name", "loc_name:ar")
# old_name* deliberately excluded: historic names are not current evidence.


def _finite_number(value):
    return (isinstance(value, (int, float))
            and not isinstance(value, bool) and math.isfinite(value))


def _clean_feature(feat):
    """One --features entry, or None when it is not usable evidence.

    The features JSON is an operator-supplied intermediate (own
    --extract output, possibly truncated or hand-filtered): a single
    malformed entry must be refused, not crash the whole match and
    lose every fill. Valid entries pass through unchanged; an entry
    whose area_km2 is present but unreadable is refused outright (it
    could otherwise bypass the huge-boundary-centroid guard), and
    unreadable rings are dropped (containment simply unavailable,
    the conservative direction)."""
    if not isinstance(feat, dict):
        return None
    if feat.get("type") not in ("node", "way", "relation"):
        return None
    if not isinstance(feat.get("id"), int) \
            or isinstance(feat.get("id"), bool):
        return None
    if not _finite_number(feat.get("lat")) \
            or not _finite_number(feat.get("lng")):
        return None
    if not isinstance(feat.get("tags"), dict):
        return None
    if "area_km2" in feat and not _finite_number(feat["area_km2"]):
        return None
    if "rings" in feat:
        rings = feat["rings"]
        if not isinstance(rings, list) or not all(
                isinstance(ring, list) and len(ring) >= 4 and all(
                    isinstance(pt, (list, tuple)) and len(pt) == 2
                    and _finite_number(pt[0]) and _finite_number(pt[1])
                    for pt in ring)
                for ring in rings):
            feat = {k: v for k, v in feat.items() if k != "rings"}
    return feat


def _clean_features(features):
    if not isinstance(features, (list, tuple)):
        return []
    return [clean for clean in (_clean_feature(f) for f in features)
            if clean is not None]


def haversine_km(lat1, lng1, lat2, lng2):
    p = math.pi / 180
    a = (math.sin((lat2 - lat1) * p / 2) ** 2
         + math.cos(lat1 * p) * math.cos(lat2 * p)
         * math.sin((lng2 - lng1) * p / 2) ** 2)
    return 12742 * math.asin(math.sqrt(a))


def _split_names(value):
    return [v.strip() for v in str(value).split(";") if v.strip()]


def _name_keys(values):
    """(arabic normalized set, english lower set) from raw name strings."""
    ar, en = set(), set()
    for value in values:
        clean = value.strip().strip("‎‏")
        if not clean:
            continue
        if _AR.search(clean) and not re.search(r"[A-Za-z]", clean):
            ar.add(normalize_arabic(clean))
        elif _EN_OK.fullmatch(clean):
            en.add(clean.lower())
    return ar - {""}, en - {""}


def feature_name_keys(tags):
    primary = [n for k in _PRIMARY_TAGS for n in _split_names(tags.get(k, ""))]
    alt = [n for k in _ALT_TAGS for n in _split_names(tags.get(k, ""))]
    return _name_keys(primary), _name_keys(alt)


def node_name_keys(node):
    primary_ar, primary_en = _name_keys(
        [node.get("name_short_ar") or "", node.get("name_ar") or "",
         node.get("name_short_en") or "", node.get("name_en") or ""])
    alias_ar, alias_en = _name_keys(node.get("aliases", []))
    return (primary_ar, primary_en), (alias_ar - primary_ar,
                                      alias_en - primary_en)


def eligible(tags):
    place = tags.get("place")
    if place in _PLACE_REFUSE:
        return False
    if place in _PLACE_OK:
        return True
    if tags.get("boundary") == "administrative":
        try:
            return 5 <= int(tags.get("admin_level", 0)) <= 10
        except (TypeError, ValueError):
            return False
    return False


def _feature_rank(feat):
    tags = feat["tags"]
    is_boundary = 0 if tags.get("place") in _PLACE_OK else 1
    type_rank = {"node": 0, "way": 1, "relation": 2}[feat["type"]]
    try:
        pop = -int(tags.get("population") or 0)
    except (TypeError, ValueError):
        pop = 0
    return (is_boundary, type_rank, pop, feat["id"])


def pick_feature(feats):
    return sorted(feats, key=_feature_rank)[0]


def cluster_ok(feats, max_spread_km):
    return all(haversine_km(a["lat"], a["lng"], b["lat"], b["lng"])
               <= max_spread_km for a in feats for b in feats)


def point_in_rings(lat, lng, rings):
    """Ray casting over outer rings ([[lng, lat], ...] each)."""
    for ring in rings:
        inside = False
        pts = ring
        for i in range(len(pts)):
            x1, y1 = pts[i]
            x2, y2 = pts[(i + 1) % len(pts)]
            if (y1 > lat) != (y2 > lat):
                x_cross = x1 + (lat - y1) * (x2 - x1) / (y2 - y1)
                if lng < x_cross:
                    inside = not inside
        if inside:
            return True
    return False


def governorate_rings(nodes, features):
    """adm1 node id -> outer rings of its exact-name OSM boundary.

    Smallest admin_level wins (the governorate/emirate itself, not a
    same-name wilayat/municipality inside it); duplicate relations at
    that level union their rings.
    """
    adm1 = [n for n in nodes if n["level"] == "adm1"]
    best = {}  # node id -> (admin_level, rings)
    for feat in _clean_features(features):
        tags = feat["tags"]
        if tags.get("boundary") != "administrative" or not feat.get("rings"):
            continue
        try:
            level = int(tags.get("admin_level", 99))
        except (TypeError, ValueError):
            continue
        if level > 6:
            continue
        (f_ar, f_en), _ = feature_name_keys(tags)
        for node in adm1:
            (n_ar, n_en), _ = node_name_keys(node)
            if not (n_ar & f_ar or n_en & f_en):
                continue
            cur = best.get(node["_id"])
            if cur is None or level < cur[0]:
                best[node["_id"]] = (level, list(feat["rings"]))
            elif level == cur[0]:
                cur[1].extend(feat["rings"])
    return {nid: rings for nid, (_lvl, rings) in best.items()}


def match_country(nodes, features, cc):
    """Return (claims, stats). claims: node_id -> claim dict."""
    gulf = cc != "EG"
    bbox = _BBOX[cc]
    features = _clean_features(features)
    by_id = {n["_id"]: n for n in nodes}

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

    def anchor_of(node):
        for anc in ancestors(node):
            if anc.get("lat") and anc.get("lng"):
                return anc["lat"], anc["lng"], anc["level"]
        return None

    # SA adm1 are macro regions, not provinces: the exact-name OSM
    # boundaries that match them are traps (المنطقة الشرقية = the whole
    # Eastern Province, 526,853 km2, whose same-name spread poisons
    # Tier A; المنطقة الوسطى = a 55 km2 admin_level=6 "Wista" district
    # somewhere unrelated). No rings for SA: Tier B near-parent (adm2
    # city anchor) and Tier C only, as in the GeoNames SA round.
    gov_rings = {} if cc == "SA" else governorate_rings(nodes, features)
    index_ar, index_en = collections.defaultdict(list), \
        collections.defaultdict(list)
    feat_keys = {}
    for feat in features:
        if not (bbox[0] <= feat["lat"] <= bbox[1]
                and bbox[2] <= feat["lng"] <= bbox[3]):
            continue
        if not eligible(feat["tags"]):
            continue
        (p_ar, p_en), (a_ar, a_en) = feature_name_keys(feat["tags"])
        feat_keys[(feat["type"], feat["id"])] = ((p_ar, p_en), (a_ar, a_en))
        for name in p_ar | a_ar:
            index_ar[name].append(feat)
        for name in p_en | a_en:
            index_en[name].append(feat)

    missing = [n for n in nodes if n.get("active", True)
               and not (n.get("lat") and n.get("lng"))]
    stats = collections.Counter()
    claims = {}
    cluster_km = 7.0 if gulf else 4.0

    for node in missing:
        if node["level"] == "adm1":
            stats["adm1_skipped"] += 1
            continue
        (n_p_ar, n_p_en), (n_a_ar, n_a_en) = node_name_keys(node)
        hits = {}       # (type, id) -> feature
        primary_ids = set()
        matched = {}    # (type, id) -> set of matched raw-ish keys
        for name in n_p_ar:
            for feat in index_ar.get(name, []):
                key = (feat["type"], feat["id"])
                hits[key] = feat
                matched.setdefault(key, set()).add(name)
                (f_p_ar, _), _ = feat_keys[key]
                if name in f_p_ar:
                    primary_ids.add(key)
        for name in n_a_ar:
            for feat in index_ar.get(name, []):
                key = (feat["type"], feat["id"])
                hits.setdefault(key, feat)
                matched.setdefault(key, set()).add(name)
        for name in n_p_en:
            for feat in index_en.get(name, []):
                key = (feat["type"], feat["id"])
                hits[key] = feat
                matched.setdefault(key, set()).add(name)
                (_, f_p_en), _ = feat_keys[key]
                if name in f_p_en:
                    primary_ids.add(key)
        for name in n_a_en:
            for feat in index_en.get(name, []):
                key = (feat["type"], feat["id"])
                hits.setdefault(key, feat)
                matched.setdefault(key, set()).add(name)
        hits = list(hits.values())
        # A huge boundary/region centroid is not a place point.
        hits = [f for f in hits
                if not (f.get("area_km2") and f["area_km2"] > 1500
                        and f["tags"].get("place") not in _PLACE_OK)]
        if not hits:
            stats["no_exact_name_hit"] += 1
            continue

        def refine(cands):
            primary = [f for f in cands
                       if (f["type"], f["id"]) in primary_ids]
            return primary or cands

        gov = governorate(node)
        rings = gov_rings.get(gov["_id"]) if gov else None
        anchor = anchor_of(node)
        city_anchor = anchor if anchor and anchor[2] != "adm1" else None
        candidate = None  # (feature, confidence, stat_key)
        in_gov = refine([f for f in hits
                         if rings and point_in_rings(f["lat"], f["lng"],
                                                     rings)])
        # Full-name hits outrank short/alias-only hits inside the
        # governorate: "First" (name_short_en of الحي الأول) also
        # matches قسم أول polygons, which must not poison the cluster
        # formed by the الحي الأول suburb node itself.
        strong_ar, strong_en = _name_keys(
            [node.get("name_ar") or "", node.get("name_en") or ""])
        strong = strong_ar | strong_en
        strong_hits = [f for f in in_gov
                       if matched.get((f["type"], f["id"]), set())
                       & strong]
        if strong_hits:
            in_gov = [f for f in in_gov
                      if f in strong_hits
                      or not matched.get((f["type"], f["id"]), set())
                      <= _GENERIC]
        if in_gov:
            if not cluster_ok(in_gov, cluster_km):
                stats["ambiguous_same_governorate_spread"] += 1
            elif city_anchor and min(
                    haversine_km(f["lat"], f["lng"],
                                 city_anchor[0], city_anchor[1])
                    for f in in_gov) > 50:
                stats["same_governorate_far_from_parent_rejected"] += 1
            else:
                candidate = (pick_feature(in_gov),
                             "osm-exact-name-gov-match",
                             "tier_a_same_governorate")
        elif node["level"] == "adm2" and city_anchor is None:
            country_hits = refine(hits)
            if cluster_ok(country_hits, cluster_km) and all(
                    (f["type"], f["id"]) in primary_ids
                    for f in country_hits):
                candidate = (pick_feature(country_hits),
                             "osm-exact-name-unique-country",
                             "tier_c_unique_country")
            else:
                stats["no_anchor_ambiguous_country"] += 1
        elif anchor is None:
            stats["no_anchor"] += 1
        else:
            near_km = 40 if gulf else 30
            near = refine([f for f in hits
                           if haversine_km(f["lat"], f["lng"],
                                           anchor[0], anchor[1]) <= near_km])
            near_ids = {(f["type"], f["id"]) for f in near}
            if near:
                near_dist = min(haversine_km(f["lat"], f["lng"],
                                             anchor[0], anchor[1])
                                for f in near)
                rival_km = max(45.0, 2 * near_dist)
            else:
                rival_km = 45.0
            rivals = [f for f in refine(hits)
                      if (f["type"], f["id"]) not in near_ids
                      and haversine_km(f["lat"], f["lng"],
                                       anchor[0], anchor[1]) <= rival_km]
            if near and not rivals and cluster_ok(near, cluster_km):
                candidate = (pick_feature(near),
                             "osm-exact-name-near-parent",
                             "tier_b_near_parent")
            else:
                stats["other_governorate_only_rejected"] += 1
        if candidate is None:
            continue
        feat, confidence, stat_key = candidate
        key = (feat["type"], feat["id"])
        is_primary = key in primary_ids
        anchor_dist = (haversine_km(feat["lat"], feat["lng"],
                                    anchor[0], anchor[1])
                       if anchor else None)
        if not is_primary:
            tier_a_gov_anchor = (stat_key == "tier_a_same_governorate"
                                 and anchor and anchor[2] == "adm1")
            if not tier_a_gov_anchor and (anchor_dist is None
                                          or anchor_dist > 30):
                stats["alias_only_far_from_parent_rejected"] += 1
                continue
            confidence += "-alias"
        if matched.get(key, set()) & _GENERIC:
            if not city_anchor or anchor_dist is None or anchor_dist > 20:
                stats["generic_name_rejected"] += 1
                continue
        # Village/district whose only anchor is the governorate
        # centroid: same-governorate uniqueness is not enough when the
        # parent markaz/city itself has an exact-name OSM feature in
        # the governorate far from the hit (دار السلام under طامية
        # must not take a same-name village 55 km west in Fayoum).
        if anchor and anchor[2] == "adm1" and \
                node["level"] in ("city", "adm3") and rings:
            adm2 = next((a for a in ancestors(node)
                         if a["level"] == "adm2"), None)
            # A same-name intermediate ancestor (وحدة محلية شرق
            # العوينات over قرية شرق العوينات) means the node is that
            # place's own village, however far the adm2 seat sits.
            def _bare(name):
                name = normalize_arabic(name)
                for prefix in ("وحده محليه قرويه ", "وحده محليه ",
                               "قري ", "مركز ومدينه ", "مركز ", "مدينه "):
                    if name.startswith(prefix):
                        return name[len(prefix):]
                return name
            same_name_ancestor = any(
                _bare(a["name_short_ar"])
                == normalize_arabic(node["name_short_ar"])
                for a in ancestors(node) if a["level"] != "adm1")
            if adm2 is not None and not same_name_ancestor:
                (p_ar, p_en), _ = node_name_keys(adm2)
                proxies = {}
                for name in p_ar:
                    for f in index_ar.get(name, []):
                        proxies[(f["type"], f["id"])] = f
                for name in p_en:
                    for f in index_en.get(name, []):
                        proxies[(f["type"], f["id"])] = f
                proxies = [f for f in proxies.values()
                           if point_in_rings(f["lat"], f["lng"], rings)]
                if proxies and min(
                        haversine_km(feat["lat"], feat["lng"],
                                     f["lat"], f["lng"])
                        for f in proxies) > 50:
                    stats["far_from_parent_markaz_rejected"] += 1
                    print("far-from-parent-markaz reject", node["_id"],
                          node["name_short_ar"], "parent",
                          adm2["name_short_ar"], "->",
                          feat["tags"].get("name"), feat["lat"],
                          feat["lng"])
                    continue
        # A hit OSM boundaries place in a different governorate is a
        # different same-name place, unless it sits right by the parent
        # anchor (border villages / tree parentage a governorate off,
        # e.g. Kuwaiti القيروان under العاصمة but inside الجهراء).
        # Tier C likewise may not land outside the node's own known
        # governorate ring far from its anchor (Omani Dibba must not
        # fill Ras Al Khaimah's Dibba part).
        if gov:
            containing = [gid for gid, r in gov_rings.items()
                          if point_in_rings(feat["lat"], feat["lng"], r)]
            far = anchor_dist is None or anchor_dist > 15
            # Tier C outside every ring: an exact Arabic primary match
            # unique in the country is identity enough (السلع — the
            # assembled Abu Dhabi ring does not cover Al Dhafra); an
            # English-only match is not (Omani "Dibba").
            arabic_matched = any(_AR.search(m)
                                 for m in matched.get(key, set()))
            if gov["_id"] not in containing and far and (
                    containing or (stat_key == "tier_c_unique_country"
                                   and rings and not arabic_matched)):
                stats["other_governorate_containment_rejected"] += 1
                print("other-governorate containment reject",
                      node["_id"], node["name_short_ar"], "->",
                      feat["tags"].get("name"), feat["lat"], feat["lng"],
                      "containing", containing,
                      "anchor_km", anchor_dist)
                continue
        claims[node["_id"]] = {
            "feature": feat, "confidence": confidence,
            "matched_names": sorted(matched.get(key, set())),
            "anchor_dist_km": (round(anchor_dist, 2)
                               if anchor_dist is not None else None),
            "anchor_level": anchor[2] if anchor else None,
        }
        stats[stat_key] += 1

    # Reverse ambiguity: one OSM feature, several claimant nodes; plus
    # an existing same-name node already owning that point.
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

    existing_by_name = collections.defaultdict(list)
    for node in nodes:
        if node.get("active", True) and node.get("lat") and node.get("lng"):
            (p_ar, p_en), _ = node_name_keys(node)
            for name in p_ar | p_en:
                existing_by_name[name].append(node)
    by_feature = collections.defaultdict(list)
    for node_id, claim in claims.items():
        feat = claim["feature"]
        by_feature[(feat["type"], feat["id"])].append(node_id)
    rejected = set()
    for (ftype, fid), node_ids in by_feature.items():
        claimants = [by_id[i] for i in node_ids]
        feat = claims[node_ids[0]]["feature"]
        # Group claimants into same-place groups (union-find).
        parent = {i: i for i in node_ids}

        def find(x):
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        for a in claimants:
            for b in claimants:
                if same_place(a, b):
                    parent[find(a["_id"])] = find(b["_id"])
        groups = collections.defaultdict(list)
        for i in node_ids:
            groups[find(i)].append(i)
        survivors = list(node_ids)
        if len(groups) > 1:
            # Anchor disambiguation (see module docstring): every
            # group needs a comparable non-governorate anchor; the
            # winner sits by its own anchor, rivals clearly farther
            # from theirs. Anything else rejects every claimant.
            group_dist = {}
            for root, ids in groups.items():
                dists = [claims[i]["anchor_dist_km"] for i in ids
                         if claims[i].get("anchor_level") not in
                         (None, "adm1")
                         and claims[i]["anchor_dist_km"] is not None]
                group_dist[root] = min(dists) if dists else None
            ranked = sorted(group_dist.items(),
                            key=lambda kv: (kv[1] is None, kv[1]))
            win_root, win_dist = ranked[0]
            if win_dist is not None and win_dist <= 5.0 and all(
                    d is not None and d >= win_dist + 2.0
                    and d >= 1.4 * win_dist
                    for _root, d in ranked[1:]):
                survivors = groups[win_root]
                losers = [i for i in node_ids if i not in survivors]
                rejected.update(losers)
                stats["reverse_anchor_disambiguated"] += len(survivors)
                stats["reverse_ambiguous_rejected"] += len(losers)
                print(f"reverse-anchor-winner {ftype}/{fid}",
                      survivors, f"{win_dist}km vs",
                      {r: d for r, d in ranked[1:]})
            else:
                survivors = []
        claimants = [by_id[i] for i in survivors]
        owners = []
        if survivors:
            names = set()
            for c in claimants:
                (p_ar, p_en), _ = node_name_keys(c)
                names |= p_ar | p_en
            for name in names:
                for owner in existing_by_name.get(name, []):
                    if owner["_id"] in node_ids:
                        continue
                    if haversine_km(owner["lat"], owner["lng"],
                                    feat["lat"], feat["lng"]) <= 0.5 and \
                            not all(same_place(owner, c)
                                    for c in claimants):
                        owners.append(owner["_id"])
            if owners:
                survivors = []
        if not survivors:
            stats["reverse_ambiguous_rejected"] += len(
                [i for i in node_ids if i not in rejected])
            rejected.update(node_ids)
            print(f"reverse-ambiguous {ftype}/{fid}",
                  [(c["_id"], c["name_short_ar"],
                    (governorate(c) or {}).get("name_short_ar"))
                   for c in [by_id[i] for i in node_ids]],
                  "owners", owners)
    for node_id in rejected:
        del claims[node_id]
    stats["missing_before"] = len(missing)
    stats["accepted"] = len(claims)
    return claims, stats


# ---------------------------------------------------------------- extract
def extract_pbf(src, dst):
    """Geofabrik PBF -> place/boundary feature JSON (needs pyosmium)."""
    try:
        import osmium
    except ImportError:
        raise SystemExit("extract needs pyosmium: pip install osmium")
    place_all = _PLACE_OK | {"state", "province", "region", "farm",
                             "isolated_dwelling", "allotments"}
    name_keys = list(_PRIMARY_TAGS) + list(_ALT_TAGS) + [
        "old_name", "old_name:ar", "old_name:en"]

    def wanted(tags):
        if not any(k in tags for k in ("name", "name:ar", "name:en")):
            return False
        if tags.get("place") in place_all:
            return True
        return tags.get("boundary") == "administrative" and \
            bool(tags.get("admin_level"))

    def _admin_level(tags):
        try:
            return int(tags.get("admin_level", 99))
        except (TypeError, ValueError):
            return 99

    def pick(tags):
        out = {k: tags[k] for k in name_keys if k in tags}
        for k in ("place", "boundary", "admin_level", "population",
                  "wikidata", "capital"):
            if k in tags:
                out[k] = tags[k]
        return out

    def centroid(pts):
        if len(pts) >= 4 and pts[0] == pts[-1]:
            a = cx = cy = 0.0
            for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
                cross = x1 * y2 - x2 * y1
                a += cross
                cx += (x1 + x2) * cross
                cy += (y1 + y2) * cross
            if abs(a) > 1e-12:
                return cy / (3 * a), cx / (3 * a)
        return (sum(p[1] for p in pts) / len(pts),
                sum(p[0] for p in pts) / len(pts))

    def ring_area_km2(pts, lat0):
        deg = 111.32
        a = abs(sum(x1 * y2 - x2 * y1
                    for (x1, y1), (x2, y2) in zip(pts, pts[1:]))) / 2
        return a * deg * deg * math.cos(math.radians(lat0))

    # FileProcessor + C++-side filters: a Python callback per OSM
    # object is far too slow on country extracts.
    import osmium.filter as osm_filter

    pending = []
    needed_ways = set()
    rel_fp = osmium.FileProcessor(
        src, osmium.osm.RELATION).with_filter(
            osm_filter.KeyFilter("place", "boundary"))
    for rel in rel_fp:
        tags = dict(rel.tags)
        if not wanted(tags):
            continue
        outer = [m.ref for m in rel.members
                 if m.type == "w" and m.role in ("outer", "")]
        needed_ways.update(outer)
        pending.append((rel.id, pick(tags), outer))
    print(f"wanted relations: {len(pending)} "
          f"member ways needed: {len(needed_ways)}", flush=True)

    features = []
    way_nodes = {}

    def add_way(w, tags):
        pts = [(nd.lon, nd.lat) for nd in w.nodes if nd.location.valid()]
        if w.id in needed_ways and len(pts) >= 2:
            way_nodes[w.id] = pts
        if tags is not None and pts:
            lat, lng = centroid(pts)
            feat = {"type": "way", "id": w.id, "lat": round(lat, 7),
                    "lng": round(lng, 7), "tags": pick(tags)}
            if len(pts) >= 4 and pts[0] == pts[-1]:
                feat["area_km2"] = round(ring_area_km2(pts, lat), 2)
                if tags.get("boundary") == "administrative" and \
                        _admin_level(tags) <= 6:
                    feat["rings"] = [[[round(x, 5), round(y, 5)]
                                       for x, y in pts]]
            features.append(feat)

    tagged_fp = osmium.FileProcessor(
        src, osmium.osm.NODE | osmium.osm.WAY).with_locations(
        ).with_filter(osm_filter.KeyFilter("place", "boundary"))
    for obj in tagged_fp:
        tags = dict(obj.tags)
        if not wanted(tags):
            continue
        if obj.type_str() == "n":
            if obj.location.valid():
                features.append({
                    "type": "node", "id": obj.id,
                    "lat": round(obj.location.lat, 7),
                    "lng": round(obj.location.lon, 7),
                    "tags": pick(tags)})
        else:
            add_way(obj, tags)
    print(f"node+way features: {len(features)} "
          f"member ways so far: {len(way_nodes)}", flush=True)

    missing_ways = needed_ways - set(way_nodes)
    if missing_ways:
        member_fp = osmium.FileProcessor(
            src, osmium.osm.NODE | osmium.osm.WAY).with_locations(
            ).with_filter(osm_filter.IdFilter(sorted(missing_ways)))
        for w in member_fp:
            if w.type_str() == "w":
                add_way(w, None)
    print(f"member ways kept: {len(way_nodes)}", flush=True)

    def assemble(way_ids, way_nodes):
        segs = [list(way_nodes[i]) for i in way_ids if i in way_nodes]
        rings = []
        while segs:
            ring = segs.pop()
            progressed = True
            while ring[0] != ring[-1] and progressed:
                progressed = False
                for i, seg in enumerate(segs):
                    if seg[0] == ring[-1]:
                        ring += seg[1:]
                    elif seg[-1] == ring[-1]:
                        ring += seg[-2::-1]
                    elif seg[-1] == ring[0]:
                        ring = seg[:-1] + ring
                    elif seg[0] == ring[0]:
                        ring = seg[:0:-1] + ring
                    else:
                        continue
                    segs.pop(i)
                    progressed = True
                    break
            if len(ring) >= 4:
                rings.append(ring)
        return rings

    ok = skip = 0
    for rid, tags, outer_ids in pending:
        rings = assemble(outer_ids, way_nodes)
        closed = [r for r in rings if r[0] == r[-1] and len(r) >= 4]
        if not closed:
            skip += 1
            continue
        largest = max(closed, key=lambda r: ring_area_km2(
            r, sum(p[1] for p in r) / len(r)))
        lat, lng = centroid(largest)
        feat = {"type": "relation", "id": rid, "lat": round(lat, 7),
                "lng": round(lng, 7), "tags": tags,
                "area_km2": round(sum(
                    ring_area_km2(r, lat) for r in closed), 2)}
        if tags.get("boundary") == "administrative" and \
                _admin_level(tags) <= 6:
            feat["rings"] = [[[round(x, 5), round(y, 5)] for x, y in r]
                             for r in closed]
        features.append(feat)
        ok += 1
    print(f"relations assembled: {ok} skipped(no closed outer): {skip}")
    with open(dst, "w", encoding="utf-8") as fh:
        json.dump(features, fh, ensure_ascii=False)
    print(f"wrote {len(features)} features to {dst}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--extract", nargs=2, metavar=("PBF", "JSON"))
    parser.add_argument("--country")
    parser.add_argument("--features", help="feature JSON from --extract")
    parser.add_argument("--extract-name",
                        help="provenance label, e.g. egypt-261209.osm.pbf")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if args.extract:
        return extract_pbf(args.extract[0], args.extract[1])
    if not args.country or not args.features:
        parser.error("--country and --features are required "
                     "(or use --extract)")
    cc = args.country.upper()
    if cc not in _BBOX:
        raise SystemExit(f"unsupported country {cc} "
                         f"(supported: {', '.join(sorted(_BBOX))})")
    nodes = load_seed_file_nodes(cc)
    by_id = {n["_id"]: n for n in nodes}
    features = json.load(open(args.features, encoding="utf-8"))
    claims, stats = match_country(nodes, features, cc)
    print(f"{cc} active nodes missing coordinates: "
          f"{stats['missing_before']}")
    for key in sorted(stats):
        if key not in ("missing_before", "accepted"):
            print(f"  {key}: {stats[key]}")
    print(f"accepted fills: {len(claims)}")
    for node_id in sorted(claims):
        claim = claims[node_id]
        feat = claim["feature"]
        node = by_id[node_id]
        print(f"  {node_id} {node['name_short_ar']} -> "
              f"osm {feat['type']}/{feat['id']} "
              f"{feat['tags'].get('name:ar') or feat['tags'].get('name')} "
              f"{feat['lat']},{feat['lng']} [{claim['confidence']}] "
              f"anchor {claim['anchor_dist_km']}km")
    if not args.apply:
        print(f"dry-run only; pass --apply to write {cc}_overlay.json")
        return 0
    overlay = load_overlay(cc) or {"add": [], "update": {}, "deactivate": []}
    update = overlay.setdefault("update", {})
    for node_id, claim in claims.items():
        entry = update.setdefault(node_id, {})
        if entry.get("lat") and entry.get("lng"):
            raise SystemExit(f"{node_id} already has overlay coordinates")
        entry["confidence"] = claim["confidence"]
        entry["lat"] = claim["feature"]["lat"]
        entry["lng"] = claim["feature"]["lng"]
    overlay["update"] = {k: update[k] for k in sorted(update)}
    write_parts(os.path.join(_HERE, "locations_data"), cc, "overlay",
                render_overlay_parts(cc, overlay))
    print(f"wrote {len(claims)} updates to {cc}_overlay.json; "
          f"now run build_locations_data.py --country {cc}")
    if claims:
        provenance = {}
        if os.path.exists(_PROVENANCE):
            provenance = json.load(open(_PROVENANCE, encoding="utf-8"))
        fills = provenance.setdefault(cc, {})
        for node_id, claim in claims.items():
            feat = claim["feature"]
            entry = {
                "osm_type": feat["type"], "osm_id": feat["id"],
                "osm_name": feat["tags"].get("name"),
                "osm_name_ar": feat["tags"].get("name:ar"),
                "place": feat["tags"].get("place"),
                "admin_level": feat["tags"].get("admin_level"),
                "lat": feat["lat"], "lng": feat["lng"],
                "confidence": claim["confidence"],
                "matched_names": claim["matched_names"],
            }
            if args.extract_name:
                entry["extract"] = args.extract_name
            fills[node_id] = {k: v for k, v in entry.items()
                              if v is not None}
        provenance[cc] = {k: fills[k] for k in sorted(fills)}
        with open(_PROVENANCE, "w", encoding="utf-8") as fh:
            fh.write(json.dumps(provenance, ensure_ascii=False, indent=1,
                                sort_keys=True) + "\n")
        print(f"merged {len(claims)} fills into "
              "data/osm_coords_provenance.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
