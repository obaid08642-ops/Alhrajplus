"""OSM coordinate fills (fill_coords_osm.py): matcher rules + data locks.

Matcher tests use synthetic nodes/features: exact name only, ambiguity
and reverse ambiguity refused, alias/generic guards, governorate
containment tier. Data tests lock the applied fills: provenance in
backend/data/osm_coords_provenance.json must match the committed node
coordinates, inside the country bbox, with per-country floors from the
2026-12-10 Geofabrik extracts (egypt-261209 / gcc-states-261209).
"""
import json
import os

import fill_coords_osm as osm

_HERE = os.path.dirname(__file__)
_DATA = os.path.join(_HERE, "..", "data")
_LOC = os.path.join(_HERE, "..", "locations_data")
COUNTRIES = ("EG", "SA", "AE", "KW", "QA", "BH", "OM")
# Measured 2026-12-10 (see docs/OSM-ATTRIBUTION-AR.md); SA added
# 2026-12-11 from the same gcc-states-261209 extract (255 near-parent
# fills, docs/SA-COORDS-OSM-2026-12-11.md). Floors, not exact, so a
# future extract round can only add.
FILL_FLOORS = {"EG": 252, "SA": 255, "AE": 53, "KW": 20, "QA": 22,
               "BH": 10, "OM": 6}


def _node(nid, level, name_ar, name_en, parent=None, lat=None, lng=None,
          aliases=None):
    return {"_id": nid, "level": level, "name_ar": name_ar,
            "name_short_ar": name_ar, "name_en": name_en,
            "name_short_en": name_en, "parent_id": parent,
            "lat": lat, "lng": lng, "active": True,
            "aliases": aliases or []}


def _feat(fid, lat, lng, name_ar=None, name_en=None, place="village",
          ftype="node", **tags):
    t = {"place": place}
    if name_ar:
        t["name"] = name_ar
        t["name:ar"] = name_ar
    if name_en:
        t["name:en"] = name_en
    t.update(tags)
    return {"type": ftype, "id": fid, "lat": lat, "lng": lng, "tags": t}


def _gov_ring():
    # Square ring around (30, 31): lng 30..32, lat 29..31.
    return [[[30.0, 29.0], [32.0, 29.0], [32.0, 31.0], [30.0, 31.0],
             [30.0, 29.0]]]


def _boundary(fid, name_ar, rings, admin_level="4"):
    return {"type": "relation", "id": fid, "lat": 30.0, "lng": 31.0,
            "rings": rings,
            "tags": {"boundary": "administrative",
                     "admin_level": admin_level, "name": name_ar,
                     "name:ar": name_ar}}


def _base_nodes():
    return [
        _node("eg-gov", "adm1", "الجيزة", "Giza", lat=30.0, lng=31.0),
        _node("eg-city", "adm2", "العياط", "Al Ayat", parent="eg-gov",
              lat=29.62, lng=31.25),
        _node("eg-v1", "city", "قرية النور", "Qaryat al-Nur",
              parent="eg-city"),
    ]


def test_tier_a_same_governorate_exact_name():
    nodes = _base_nodes()
    feats = [_boundary(1, "الجيزة", _gov_ring()),
             _feat(10, 29.65, 31.28, "قرية النور"),
             # Same name in another governorate: must not create ambiguity.
             _feat(11, 30.9, 30.1, "قرية النور")]
    # Move the rival outside the ring but still in Egypt bbox.
    feats[2]["lat"], feats[2]["lng"] = 28.0, 30.5
    claims, stats = osm.match_country(nodes, feats, "EG")
    assert claims["eg-v1"]["feature"]["id"] == 10
    assert claims["eg-v1"]["confidence"] == "osm-exact-name-gov-match"


def test_ambiguous_same_governorate_spread_refused():
    nodes = _base_nodes()
    feats = [_boundary(1, "الجيزة", _gov_ring()),
             _feat(10, 29.65, 31.28, "قرية النور"),
             _feat(11, 30.40, 31.28, "قرية النور")]  # ~83 km apart, in gov
    claims, stats = osm.match_country(nodes, feats, "EG")
    assert "eg-v1" not in claims
    assert stats["ambiguous_same_governorate_spread"] == 1


def test_no_exact_name_no_fill_and_old_name_refused():
    nodes = _base_nodes()
    feats = [_boundary(1, "الجيزة", _gov_ring()),
             _feat(10, 29.65, 31.28, "اسم آخر",
                   **{"old_name:ar": "قرية النور"})]
    claims, stats = osm.match_country(nodes, feats, "EG")
    assert claims == {}
    assert stats["no_exact_name_hit"] == 1


def test_reverse_ambiguity_refused():
    nodes = _base_nodes() + [
        _node("eg-city2", "adm2", "البدرشين", "Al Badrashin",
              parent="eg-gov", lat=29.85, lng=31.27),
        _node("eg-v2", "city", "قرية النور", "Qaryat al-Nur",
              parent="eg-city2"),
    ]
    feats = [_boundary(1, "الجيزة", _gov_ring()),
             _feat(10, 29.70, 31.27, "قرية النور")]
    claims, stats = osm.match_country(nodes, feats, "EG")
    assert claims == {}
    assert stats["reverse_ambiguous_rejected"] == 2


def test_reverse_anchor_disambiguation_near_group_wins():
    # 6th of October vs Sheikh Zayed numbered districts: one OSM
    # suburb node by the October centre, far from the Zayed centre.
    nodes = [
        _node("eg-gov", "adm1", "الجيزة", "Giza", lat=30.0, lng=31.0),
        _node("eg-oct", "adm2", "6 أكتوبر", "6th of October",
              parent="eg-gov", lat=29.95, lng=30.92),
        _node("eg-zayed", "adm2", "الشيخ زايد", "Sheikh Zayed",
              parent="eg-gov", lat=30.05, lng=31.00),
        _node("eg-oct-1", "adm3", "الحي الأول", "First District",
              parent="eg-oct"),
        _node("eg-zayed-1", "adm3", "الحي الأول", "First District",
              parent="eg-zayed"),
    ]
    feats = [_boundary(1, "الجيزة", _gov_ring()),
             _feat(10, 29.97, 30.95, "الحي الأول", place="suburb")]
    claims, stats = osm.match_country(nodes, feats, "EG")
    assert set(claims) == {"eg-oct-1"}
    assert stats["reverse_anchor_disambiguated"] == 1
    # A rival almost as near its own anchor refuses every claimant.
    nodes[2]["lat"], nodes[2]["lng"] = 29.99, 30.97
    claims, _ = osm.match_country(nodes, feats, "EG")
    assert claims == {}


def test_generic_only_rival_does_not_poison_full_name_cluster():
    # English short name "First" also matches قسم أول polygons; the
    # full-name الحي الأول suburb hit must not be cluster-poisoned.
    nodes = [
        _node("eg-gov", "adm1", "الجيزة", "Giza", lat=30.0, lng=31.0),
        _node("eg-oct", "adm2", "6 أكتوبر", "6th of October",
              parent="eg-gov", lat=29.95, lng=30.92),
        _node("eg-oct-1", "adm3", "الحي الأول", "First District",
              parent="eg-oct"),
    ]
    nodes[2]["name_short_en"] = "First"
    feats = [_boundary(1, "الجيزة", _gov_ring()),
             _feat(10, 29.97, 30.95, "الحي الأول", place="suburb"),
             _feat(11, 30.02, 31.21, "أولى", name_en="First",
                   place="neighbourhood")]
    claims, _ = osm.match_country(nodes, feats, "EG")
    assert claims["eg-oct-1"]["feature"]["id"] == 10
    # But a non-generic short-name rival still creates ambiguity:
    # حي المحطة (Kom Ombo) vs المحطة village for an Aswan node.
    nodes[2].update({"name_ar": "حي المحطة",
                     "name_short_ar": "المحطة",
                     "name_en": "Station District",
                     "name_short_en": "Station"})
    feats = [_boundary(1, "الجيزة", _gov_ring()),
             _feat(10, 29.65, 31.28, "حي المحطة", place="neighbourhood"),
             _feat(11, 30.40, 31.28, "المحطة")]
    claims, stats = osm.match_country(nodes, feats, "EG")
    assert claims == {}
    assert stats["ambiguous_same_governorate_spread"] == 1


def test_alias_only_far_from_parent_refused_near_accepted():
    nodes = _base_nodes()
    nodes[2]["aliases"] = ["النور"]
    feats = [_boundary(1, "الجيزة", _gov_ring()),
             _feat(10, 29.98, 31.28, "النور")]  # in gov, ~40 km from anchor
    claims, stats = osm.match_country(nodes, feats, "EG")
    assert "eg-v1" not in claims
    assert stats["alias_only_far_from_parent_rejected"] == 1
    feats[1]["lat"] = 29.70  # ~9 km from the anchor city
    claims, _ = osm.match_country(nodes, feats, "EG")
    assert claims["eg-v1"]["confidence"] == "osm-exact-name-gov-match-alias"


def test_generic_name_needs_near_city_anchor():
    nodes = _base_nodes()
    nodes[2]["name_ar"] = nodes[2]["name_short_ar"] = "الشمالية"
    feats = [_boundary(1, "الجيزة", _gov_ring()),
             _feat(10, 29.85, 31.28, "الشمالية", place="neighbourhood")]
    claims, stats = osm.match_country(nodes, feats, "EG")
    assert "eg-v1" not in claims
    assert stats["generic_name_rejected"] == 1


def test_tier_c_unique_country_adm2_only():
    nodes = [
        _node("ae-az", "adm1", "أبوظبي", "Abu Dhabi", lat=24.45, lng=54.4),
        _node("ae-sila", "adm2", "السلع", "Sila", parent="ae-az"),
        _node("ae-dist", "adm3", "السلع", "Sila", parent="ae-az"),
    ]
    feats = [_feat(10, 24.10, 51.75, "السلع", place="town")]
    claims, _ = osm.match_country(nodes, feats, "AE")
    assert claims["ae-sila"]["confidence"] == \
        "osm-exact-name-unique-country"
    assert "ae-dist" not in claims  # adm3 never tier C; reverse-ambiguous
    # ...and the adm2 claim is not poisoned by the adm3 non-claim.
    assert len(claims) == 1


def test_out_of_bbox_refused():
    nodes = _base_nodes()
    feats = [_feat(10, 33.0, 44.0, "قرية النور")]  # Iraq, not Egypt
    claims, stats = osm.match_country(nodes, feats, "EG")
    assert claims == {}
    assert stats["no_exact_name_hit"] == 1


def test_other_governorate_containment_refused_unless_border():
    # الروضة: Ajman district, exact-name hit inside Umm Al Quwain.
    nodes = [
        _node("ae-aj", "adm1", "عجمان", "Ajman", lat=25.4, lng=55.5),
        _node("ae-um", "adm1", "أم القيوين", "Umm Al Quwain",
              lat=25.55, lng=55.55),
        _node("ae-aj-city", "adm2", "عجمان", "Ajman City", parent="ae-aj",
              lat=25.405, lng=55.513),
        _node("ae-rawda", "adm3", "الروضة", "Al Rawda", parent="ae-aj-city"),
    ]
    aj_ring = [[[55.4, 25.3], [55.6, 25.3], [55.6, 25.45], [55.4, 25.45],
                [55.4, 25.3]]]
    um_ring = [[[55.4, 25.45], [55.7, 25.45], [55.7, 25.7], [55.4, 25.7],
                [55.4, 25.45]]]
    feats = [_boundary(1, "عجمان", aj_ring),
             _boundary(2, "أم القيوين", um_ring),
             _feat(10, 25.577, 55.564, "الروضة", place="suburb")]
    claims, stats = osm.match_country(nodes, feats, "AE")
    assert "ae-rawda" not in claims
    assert stats["other_governorate_containment_rejected"] == 1
    # Border rescue: same hit just across the line, by the anchor.
    feats[2]["lat"] = 25.46
    claims, _ = osm.match_country(nodes, feats, "AE")
    assert "ae-rawda" in claims


def test_tier_c_english_only_outside_ring_refused_arabic_accepted():
    # Omani "Dibba" must not fill Ras Al Khaimah's Dibba part; Arabic
    # exact السلع fills despite the incomplete Abu Dhabi ring.
    nodes = [
        _node("ae-rk", "adm1", "رأس الخيمة", "Ras Al Khaimah",
              lat=25.8, lng=55.95),
        _node("ae-dibba", "adm2", "دبا الفجيرة", "Dibba", parent="ae-rk"),
        _node("ae-sila", "adm2", "السلع", "Sila", parent="ae-rk"),
    ]
    rk_ring = [[[55.7, 25.6], [56.1, 25.6], [56.1, 26.0], [55.7, 26.0],
                [55.7, 25.6]]]
    feats = [_boundary(1, "رأس الخيمة", rk_ring),
             _feat(10, 25.649, 56.256, "دبا", name_en="Dibba",
                   place="city"),
             _feat(11, 24.065, 51.762, "السلع", name_en="Sila",
                   place="town")]
    claims, _ = osm.match_country(nodes, feats, "AE")
    assert "ae-dibba" not in claims
    assert claims["ae-sila"]["confidence"] == \
        "osm-exact-name-unique-country"


def test_sa_macro_region_rings_disabled_near_parent_only():
    # SA adm1 are macro regions: the exact-name OSM boundary for
    # المنطقة الشرقية is the whole Eastern Province (same-name spread
    # inside it must not poison Tier A) and المنطقة الوسطى matches a
    # 55 km2 Wista district (containment there is not evidence).
    # SA fills by Tier B near-parent only.
    nodes = [
        _node("sa-eastern", "adm1", "المنطقة الشرقية", "Eastern Region"),
        _node("sa-dmm", "adm2", "الدمام", "Dammam", parent="sa-eastern",
              lat=26.437, lng=50.103),
        _node("sa-dmm-x", "adm3", "النور", "Al Noor", parent="sa-dmm"),
        _node("sa-central", "adm1", "المنطقة الوسطى", "Central Region"),
        _node("sa-ruh", "adm2", "الرياض", "Riyadh", parent="sa-central",
              lat=24.639, lng=46.716),
        _node("sa-ruh-x", "adm3", "السلام", "As Salam", parent="sa-ruh"),
    ]
    east_ring = [[[48.0, 22.0], [56.0, 22.0], [56.0, 28.5],
                  [48.0, 28.5], [48.0, 22.0]]]
    wista_ring = [[[44.0, 26.0], [44.1, 26.0], [44.1, 26.1],
                   [44.0, 26.1], [44.0, 26.0]]]
    feats = [
        _boundary(1, "المنطقة الشرقية", east_ring),
        _boundary(2, "المنطقة الوسطى", wista_ring, admin_level="6"),
        _feat(10, 26.46, 50.12, "النور", place="neighbourhood"),
        # Same name ~110 km south, still inside the province ring:
        # Tier A spread would refuse; Tier B rival radius does not.
        _feat(11, 25.45, 49.60, "النور", place="neighbourhood"),
        # Inside the Wista ring but ~280 km from Riyadh: no fill.
        _feat(12, 26.05, 44.05, "السلام", place="neighbourhood"),
    ]
    claims, _ = osm.match_country(nodes, feats, "SA")
    assert claims["sa-dmm-x"]["feature"]["id"] == 10
    assert claims["sa-dmm-x"]["confidence"] == \
        "osm-exact-name-near-parent"
    assert "sa-ruh-x" not in claims


def test_point_in_rings():
    rings = _gov_ring()
    assert osm.point_in_rings(30.0, 31.0, rings)
    assert not osm.point_in_rings(28.0, 31.0, rings)
    assert not osm.point_in_rings(30.0, 33.0, rings)


# ------------------------------------------------------------------- data
def _load(cc):
    from locations_core import load_seed_file_nodes
    return {n["_id"]: n for n in load_seed_file_nodes(cc)}


def test_osm_provenance_matches_committed_nodes():
    path = os.path.join(_DATA, "osm_coords_provenance.json")
    if not os.path.exists(path):
        assert all(v == 0 for v in FILL_FLOORS.values())
        return
    with open(path, encoding="utf-8") as fh:
        provenance = json.load(fh)
    for cc in COUNTRIES:
        fills = provenance.get(cc, {})
        assert len(fills) >= FILL_FLOORS[cc], cc
        nodes = _load(cc)
        lat_min, lat_max, lng_min, lng_max = osm._BBOX[cc]
        seen_features = {}
        for node_id, entry in fills.items():
            node = nodes[node_id]
            assert node.get("active", True), (cc, node_id)
            assert (node["lat"], node["lng"]) == \
                (entry["lat"], entry["lng"]), (cc, node_id)
            assert str(node.get("confidence") or "").startswith("osm-"), \
                (cc, node_id)
            assert entry["confidence"] == node["confidence"]
            assert lat_min <= entry["lat"] <= lat_max
            assert lng_min <= entry["lng"] <= lng_max
            key = (entry["osm_type"], entry["osm_id"])
            # One feature may serve same-place nodes at several levels
            # (فايد / مركز فايد, كوم أمبو / كوم أمبو الأول), never two
            # unrelated names: every name sharing a feature must
            # contain the shortest such name as a token sequence.
            names = seen_features.setdefault(key, [])
            names.append(node["name_short_ar"])
            shortest = min(names, key=len)
            for name in names:
                assert shortest in name, (cc, key, node_id, names)


def test_non_settlement_place_types_refused():
    # bh-so-hajiyat trap: East Riffa district vs Hawar archipelago.
    for place in ("archipelago", "island", "islet", "sea", "desert"):
        assert not osm.eligible({"place": place})
        assert not osm.eligible({"place": place,
                                 "boundary": "administrative",
                                 "admin_level": "8"})
    assert osm.eligible({"place": "suburb"})
    assert osm.eligible({"boundary": "administrative", "admin_level": "8"})


def test_malformed_features_refused_not_crash_whole_match():
    # The --features JSON is an operator-supplied intermediate: one
    # malformed entry must be refused, not crash the match and lose
    # every fill. The valid village still fills exactly as before.
    nodes = _base_nodes()
    good = _feat(10, 29.65, 31.28, "قرية النور")
    malformed = [
        "oops",
        {"type": "node", "id": 2, "lat": 29.65, "lng": 31.28},
        _feat(3, "29.65", 31.28, "قرية النور"),
        _feat(4, None, 31.28, "قرية النور"),
        _feat(5, float("nan"), 31.28, "قرية النور"),
        _feat([6], 29.65, 31.28, "قرية النور"),
        _feat(7, 29.65, 31.28, "قرية النور", ftype="area"),
        dict(_feat(8, 29.65, 31.28, "قرية النور"), tags=["place"]),
        dict(_feat(9, 29.65, 31.28, "قرية النور"), area_km2="big"),
        _boundary(11, "الجيزة", [[["x"]]]),
        _boundary(12, "الجيزة", _gov_ring(), admin_level=["4"]),
    ]
    claims, _stats = osm.match_country(
        nodes, malformed + [_boundary(1, "الجيزة", _gov_ring()), good],
        "EG")
    assert claims["eg-v1"]["feature"]["id"] == 10
    # A non-list features payload fills nothing instead of crashing.
    claims, stats = osm.match_country(nodes, "oops", "EG")
    assert claims == {}
    assert stats["missing_before"] == 1
    # Unreadable population/admin_level values rank/skip, never crash.
    ranked = _feat(13, 29.65, 31.28, "قرية النور", population=[100])
    assert osm._feature_rank(ranked)[2] == 0
