"""Phase 2 slice 2B-SA: Saudi locations completion integrity.

5 macro regions (owner scheme) > cities > districts. Cities cover the
13 official regions' governorates; districts expanded from the owner's
OSM extract cross-check. Locks: no orphans/needs_parent, Hail single
(northern), duplicate districts merged, alias resolution.
"""
import collections

from locations_core import (load_seed_nodes, location_filter_clause,
                            resolve_location, seed_index, short_name_ar)
from search_engine import normalize_arabic


def _active():
    return [n for n in load_seed_nodes("SA") if n.get("active", True)]


def test_sa_counts_and_structure():
    nodes = _active()
    counts = collections.Counter(n["level"] for n in nodes)
    assert counts["adm1"] == 5
    assert counts["adm2"] >= 160
    # 2817 before the 2026-12-10 OSM name review deactivated 15 duplicate
    # spellings + 15 non-district facilities (airports/ports/parks/...).
    assert counts["adm3"] == 2787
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


def test_sa_osm_review_merged_duplicates_redirect():
    """2026-12-10 OSM name review: every deactivated duplicate carries
    merged_into, so loser ids and loser spellings resolve to the keeper
    and keeper district filters still match loser-stored listings."""
    index = seed_index("SA")
    losers = [n for n in index.nodes if n.get("merged_into")]
    assert len(losers) == 15
    for loser in losers:
        assert not loser.get("active", True), loser["_id"]
        keeper = index.get(loser["merged_into"])
        assert keeper is not None and keeper.get("active", True)
        assert keeper["parent_id"] == loser["parent_id"]
        # id reference (existing listing / old client) -> keeper
        snap = resolve_location(index, "SA", district_id=loser["_id"])
        assert snap["district_id"] == keeper["_id"], loser["_id"]
        snap = resolve_location(index, "SA", location_id=loser["_id"])
        assert snap["district_id"] == keeper["_id"], loser["_id"]
        # old spelling (alias on keeper) -> keeper
        city = index.get(loser["parent_id"])
        snap = resolve_location(index, "SA", city=city["name_short_ar"],
                                district=loser["name_short_ar"])
        assert snap["district_id"] == keeper["_id"], loser["_id"]
        # keeper filter clause includes the loser id + legacy name
        clause = location_filter_clause(index, "SA",
                                        district_id=keeper["_id"])
        assert loser["_id"] in clause["$or"][0]["location_path_ids"]["$in"]
        assert loser["name_short_ar"] in clause["$or"][1]["district"]["$in"]


def test_sa_osm_review_facilities_inactive_and_renames_keep_old_names():
    index = seed_index("SA")
    for nid in ("sa-jed-king-abdulaziz-international-airport",
                "sa-jed-jeddah-eslamic-seaport", "sa-dmm-083",
                "sa-tif-maidan-al-hijn", "sa-njr-king-fahd-park"):
        node = index.get(nid)
        assert node is not None and not node.get("active", True), nid
        assert not node.get("merged_into"), nid
    # pre-rename spellings still resolve (preserved as aliases)
    assert resolve_location(index, "SA", city="جدة",
                            district="المنتزة")["district_id"] \
        == "sa-jed-al-montazah"
    assert resolve_location(index, "SA", city="مكة المكرمة",
                            district="ريع ذاخر")["district_id"] \
        == "sa-mak-rie-adhakhir"
    assert resolve_location(index, "SA", city="حائل",
                            district="الوسيطا")["district_id"] == "sa-hil-003"
    # field-wise overlay merge kept prior coords/parent on shared ids
    assert index.get("sa-hil-003")["lat"] == 27.50263
    assert index.get("sa-jed-037")["lat"] == 21.47148
    assert index.get("sa-jed-037")["name_en"] == "Al Jamiah District"
    assert index.get("sa-has-07")["parent_id"] == "sa-hil"
    assert index.get("sa-has-07")["name_ar"] == "حي تركي"
