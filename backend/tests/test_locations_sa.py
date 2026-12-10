"""Phase 2 slice 2B-SA: Saudi locations completion integrity.

5 macro regions (owner scheme) > cities > districts. Cities cover the
13 official regions' governorates; districts expanded from the owner's
OSM extract cross-check. Locks: no orphans/needs_parent, Hail single
(northern), duplicate districts merged, alias resolution.
"""
import collections

from locations_core import load_seed_nodes, resolve_location, seed_index, short_name_ar
from search_engine import normalize_arabic


def _active():
    return [n for n in load_seed_nodes("SA") if n.get("active", True)]


def test_sa_counts_and_structure():
    nodes = _active()
    counts = collections.Counter(n["level"] for n in nodes)
    assert counts["adm1"] == 5
    assert counts["adm2"] >= 160
    assert counts["adm3"] >= 2800
    ids = [n["_id"] for n in load_seed_nodes("SA")]
    assert len(ids) == len(set(ids)), "duplicate slug ids"
    idset = set(ids)
    for n in nodes:
        assert not n.get("needs_parent"), n["_id"]
        if n["level"] != "adm1":
            assert n["parent_id"] in idset, n["_id"]
    # no duplicate district name under same parent
    seen = collections.Counter(
        (n["parent_id"], normalize_arabic(short_name_ar(n["name_ar"], "adm3")))
        for n in nodes if n["level"] == "adm3")
    assert all(v == 1 for v in seen.values())
    # cities with districts expanded well beyond the old 28-city set
    cities_with = {n["parent_id"] for n in nodes if n["level"] == "adm3"}
    assert len(cities_with) >= 50


def test_sa_named_cities_in_right_macro_region():
    index = seed_index("SA")
    expected = {
        "الدرعية": "sa-central", "الرس": "sa-central", "القويعية": "sa-central",
        "رابغ": "sa-western", "العلا": "sa-western", "بدر": "sa-western",
        "الخرمة": "sa-western", "تربة": "sa-western",
        "بيشة": "sa-southern", "صبيا": "sa-southern", "أبو عريش": "sa-southern",
        "محايل عسير": "sa-southern", "فرسان": "sa-southern",
        "طريف": "sa-northern", "دومة الجندل": "sa-northern",
        "طبرجل": "sa-northern", "الوجه": "sa-northern", "ضباء": "sa-northern",
        "أملج": "sa-northern", "تيماء": "sa-northern", "حائل": "sa-northern",
        "الخفجي": "sa-eastern", "بقيق": "sa-eastern", "رأس تنورة": "sa-eastern",
    }
    for city, region in expected.items():
        snap = resolve_location(index, "SA", city=city)
        assert snap["region_id"] == region, (city, snap["region_id"])


def test_sa_hail_single_and_aliases_resolve():
    nodes = _active()
    hail = [n for n in nodes if n["level"] == "adm2"
            and normalize_arabic(n["name_ar"]) == normalize_arabic("حائل")]
    assert len(hail) == 1 and hail[0]["parent_id"] == "sa-northern"
    index = seed_index("SA")
    # old spellings / skipped seed names still resolve
    assert resolve_location(index, "SA", city="تبرجل")["city"] == "طبرجل"
    assert resolve_location(index, "SA", city="املج")["city"] == "أملج"
    assert resolve_location(index, "SA", city="ليلى")["city"] == "الأفلاج"
    # district with and without حي prefix
    a = resolve_location(index, "SA", city="الرياض", district="الملقا")
    b = resolve_location(index, "SA", city="الرياض", district="حي الملقا")
    assert a["district_id"] == b["district_id"] == "sa-ruh-001"
    # expanded OSM district resolves under its city
    snap = resolve_location(index, "SA", city="جدة", district="الخمرة")
    assert snap["city_id"] == "sa-jed" and snap["district_id"]


def test_sa_english_names_and_coordinates():
    nodes = _active()
    cities = [n for n in nodes if n["level"] == "adm2"]
    assert all(n["name_en"] for n in cities)
    with_coords = [n for n in cities if n["lat"] is not None]
    assert len(with_coords) >= 150
    districts = [n for n in nodes if n["level"] == "adm3"]
    assert sum(1 for n in districts if n["lat"] is not None) >= 1900
