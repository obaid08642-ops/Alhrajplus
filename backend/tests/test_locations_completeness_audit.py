"""Owner audit 2026-12-31: are countries/cities/districts/villages
complete and correct? Exact active counts per country/level, official
adm1 structure, and integrity invariants across all seven countries.

Honest gaps locked as ceilings (not hidden): active nodes without
coordinates (map pin / locate cannot use them) and SA adm1 being the
5 macro-regions, not the 13 provinces. Shrinking a ceiling is good;
growing one fails here so data regressions cannot slip in silently.
"""
import collections

from locations_core import load_seed_nodes

# cc: (total, active, {level: active}, active_without_coords_ceiling)
EXPECTED = {
    "SA": (3023, 2974, {"adm1": 5, "adm2": 182, "adm3": 2787}, 331),
    "AE": (215, 212, {"adm1": 7, "adm2": 38, "adm3": 167}, 21),
    "KW": (154, 138, {"adm1": 6, "adm2": 124, "adm3": 8}, 17),
    "QA": (115, 104, {"adm1": 8, "adm2": 75, "adm3": 21}, 22),
    "BH": (80, 76, {"adm1": 4, "adm2": 59, "adm3": 13}, 5),
    "OM": (119, 115, {"adm1": 11, "adm2": 63, "adm3": 41}, 7),
    "EG": (7186, 6453,
           {"adm1": 27, "adm2": 266, "adm3": 679, "city": 5481}, 2566),
}

# Generous country bounding boxes: a coordinate outside its own
# country is a data error (BH Hawar islands sit just south of 25.7).
BBOX = {
    "SA": (16.0, 32.5, 34.5, 55.7), "AE": (22.0, 26.5, 51.0, 56.5),
    "KW": (28.5, 30.2, 46.5, 48.5), "QA": (24.4, 26.3, 50.7, 51.7),
    "BH": (25.5, 26.4, 50.3, 50.9), "OM": (16.5, 26.5, 52.0, 59.9),
    "EG": (22.0, 31.7, 24.7, 36.9),
}


def test_exact_counts_per_country_and_level():
    for cc, (total, active, levels, no_coord) in EXPECTED.items():
        nodes = load_seed_nodes(cc)
        act = [n for n in nodes if n.get("active", True)]
        assert len(nodes) == total, cc
        assert len(act) == active, cc
        assert dict(collections.Counter(n["level"] for n in act)) == levels, cc
        missing = sum(1 for n in act if n.get("lat") is None
                      or n.get("lng") is None)
        assert missing <= no_coord, (cc, missing)


def test_integrity_all_countries():
    for cc in EXPECTED:
        nodes = load_seed_nodes(cc)
        by_id = {}
        for n in nodes:
            assert n["id"] not in by_id, (cc, n["id"])
            by_id[n["id"]] = n
            assert (n.get("name_ar") or "").strip(), (cc, n["id"])
            assert (n.get("name_en") or "").strip(), (cc, n["id"])
        seen_names = set()
        lo_lat, hi_lat, lo_lng, hi_lng = BBOX[cc]
        for n in nodes:
            parent = n.get("parent_id")
            if parent:
                assert parent in by_id, (cc, n["id"], parent)
                if n.get("active", True):
                    assert by_id[parent].get("active", True), (cc, n["id"])
            if not n.get("active", True):
                continue
            key = (parent, (n.get("name_ar") or "").strip(), n["level"])
            assert key not in seen_names, (cc, key)
            seen_names.add(key)
            lat, lng = n.get("lat"), n.get("lng")
            if lat is not None and lng is not None:
                assert lo_lat <= lat <= hi_lat, (cc, n["id"], lat)
                assert lo_lng <= lng <= hi_lng, (cc, n["id"], lng)
                assert lat != 0 and lng != 0, (cc, n["id"])


def test_capitals_and_major_cities_present_active():
    must = {
        "SA": ["الرياض", "جدة", "مكة المكرمة", "المدينة المنورة", "الدمام"],
        "AE": ["دبي", "أبوظبي", "الشارقة"],
        "KW": ["مدينة الكويت"],
        "QA": ["الدوحة"],
        "BH": ["المنامة"],
        "OM": ["مسقط", "صلالة"],
        "EG": ["القاهرة", "الجيزة", "الإسكندرية"],
    }
    for cc, names in must.items():
        act_names = {(n.get("name_short_ar") or n.get("name_ar") or "").strip()
                     for n in load_seed_nodes(cc) if n.get("active", True)}
        act_names |= {(n.get("name_ar") or "").strip()
                      for n in load_seed_nodes(cc) if n.get("active", True)}
        for name in names:
            assert name in act_names, (cc, name)
