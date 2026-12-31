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


def test_sa_exactly_five_macro_regions_owner_decision():
    # Owner decision 2026-12-31: five macro regions final, never the 13
    # official regions (docs/SA-FIVE-REGIONS-DECISION-AR.md).
    nodes = _active()
    regions = {n["_id"]: n["name_ar"] for n in nodes if n["level"] == "adm1"}
    assert regions == {
        "sa-central": "المنطقة الوسطى", "sa-western": "المنطقة الغربية",
        "sa-eastern": "المنطقة الشرقية", "sa-southern": "المنطقة الجنوبية",
        "sa-northern": "المنطقة الشمالية",
    }
    by_id = {n["_id"]: n for n in load_seed_nodes("SA")}
    for n in nodes:
        if n["level"] == "adm2":
            assert n["parent_id"] in regions, n["_id"]
        elif n["level"] == "adm3":
            assert by_id[n["parent_id"]]["level"] == "adm2", n["_id"]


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


def test_sa_wrong_city_reparenting_2026_12_11():
    """Wrong-city districts (OSM extract assigned neighbouring towns'
    districts to the nearest big city) reparented to their real towns
    on coords-cluster + district-name evidence (REGA/municipality
    lists); see docs/SA-WRONG-CITY-REPARENT-2026-12-11.md.
    198 flagged >40km -> 132 reparented, 31 resolved by fixing the
    الخرج node coords (السيح), 35 left flagged with reasons."""
    import math

    from locations_core import LocationError

    index = seed_index("SA")
    nodes = _active()
    by_id = {n["_id"]: n for n in load_seed_nodes("SA")}
    kids = collections.Counter(n["parent_id"] for n in nodes
                               if n["level"] == "adm3")
    # new town nodes + previously zero-district towns now populated
    assert kids["sa-hawtat-sudayr"] == 25   # ex-المجمعة
    assert kids["sa-tumair"] == 9           # ex-المجمعة, new node
    assert kids["sa-al-bijadiyah"] == 28    # ex-الدوادمي, new node
    assert kids["sa-ruwaydat-al-ard"] == 21  # ex-القويعية (all of them)
    assert kids["sa-dhahban"] == 16         # ex-جدة
    assert kids["sa-thuwal"] == 7           # ex-جدة
    assert kids["sa-al-fuwayliq"] == 8      # ex-البكيرية (all of them)
    assert kids["sa-al-fawarah"] == 4       # ex-بريدة, new node
    assert kids["sa-yabrin"] == 6           # ex-الأحساء, new node
    assert kids["sa-tabarjal"] == 5         # ex-القريات
    # 3 flagged + namesake حي السيل الكبير coherence move
    assert kids["sa-as-sayl-al-kabir"] == 4
    # القويعية had ONLY رويضة districts; البكيرية keeps حي الهلالية (at its coords)
    assert kids["sa-al-quwayiyah"] == 0 and kids["sa-al-bukayriyah"] == 1
    for town, region in [("تمير", "sa-central"), ("البجادية", "sa-central"),
                         ("رويضة العرض", "sa-central"),
                         ("الفويلق", "sa-central"), ("الفوارة", "sa-central"),
                         ("يبرين", "sa-eastern"),
                         ("السيل الكبير", "sa-western")]:
        snap = resolve_location(index, "SA", city=town)
        assert snap["region_id"] == region, town
    # reparented districts resolve/post under the correct town; the
    # district id itself is unchanged, so id-only references from
    # existing listings/clients keep resolving (path shows new city)
    for city, district, district_id in [
            ("حوطة سدير", "الربعة", "sa-al-majmaah-ar-rabah"),
            ("تمير", "الخالدية", "sa-al-majmaah-al-khalidiyah"),
            ("البجادية", "صقرة", "sa-al-dawadmi-saqrah"),
            ("رويضة العرض", "الواحة", "sa-al-quwayiyah-al-wahah"),
            ("ذهبان", "بلدة ذهبان", "sa-jed-dhahban-town"),
            ("ثول", "الشرائع", "sa-jed-asharai"),
            ("الفويلق", "الإمارة", "sa-al-bukayriyah-alimarah"),
            ("الفوارة", "الديرة", "sa-bur-addeerah-neighbourhood"),
            ("يبرين", "الدوائر الحكومية", "sa-ahs-government-departments"),
            ("طبرجل", "الجوهرة", "sa-qry-al-jawharah"),
            ("السيل الكبير", "القدس", "sa-mak-al-quds")]:
        snap = resolve_location(index, "SA", city=city, district=district)
        assert snap["district_id"] == district_id, (city, district)
        assert snap["location_path_ids"][-2] == snap["city_id"]
        by_id_snap = resolve_location(index, "SA", district_id=district_id)
        assert by_id_snap["city_id"] == snap["city_id"], district_id
        # new-town filter clause includes the district; old city no longer
        clause = location_filter_clause(index, "SA",
                                        city_id=snap["city_id"])
        assert district_id in clause["$or"][0]["location_path_ids"]["$in"]
    # stale full chain (cached picker: old city_id + district_id) now
    # normalizes via former_parent_id (backfilled for all 133 moved
    # nodes) and returns the canonical current ancestry
    stale = resolve_location(index, "SA", city_id="sa-al-majmaah",
                             district_id="sa-al-majmaah-ar-rabah")
    assert stale["district_id"] == "sa-al-majmaah-ar-rabah"
    assert stale["city_id"] != "sa-al-majmaah"
    assert "sa-al-majmaah" not in stale["location_path_ids"]
    # الخرج: parentage was right, node coords were wrong (23.83,47.54
    # desert SE); السيح city proper is 24.153,47.303
    kharj = by_id["sa-khj"]
    assert abs(kharj["lat"] - 24.1534515) < 1e-6
    assert abs(kharj["lng"] - 47.3034493) < 1e-6
    # honest remainder: 35 at this slice, down to 22 after the
    # village-centre slice (13 official مراكز إدارية got adm2 nodes;
    # see docs/SA-VILLAGE-CENTRE-NODES-2026-12-11.md). The 22 are
    # evidenced-correct parentage (REGA/municipality district lists):
    # Taif 10, Tabuk 6, Jeddah 5, Riyadh 1 -- city-size/outlying.
    def hav(a, b, c, e):
        p = math.radians
        x = (math.sin(p(c - a) / 2) ** 2
             + math.cos(p(a)) * math.cos(p(c)) * math.sin(p(e - b) / 2) ** 2)
        return 2 * 6371 * math.asin(math.sqrt(x))

    far = [n["_id"] for n in nodes if n["level"] == "adm3"
           and n.get("lat") and by_id[n["parent_id"]].get("lat")
           and hav(n["lat"], n["lng"], by_id[n["parent_id"]]["lat"],
                   by_id[n["parent_id"]]["lng"]) > 40]
    assert len(far) == 22, far
    assert collections.Counter(by_id[by_id[i]["parent_id"]]["name_ar"]
                               for i in far) == {"الطائف": 10, "تبوك": 6,
                                                 "جدة": 5, "الرياض": 1}


def test_sa_village_centre_nodes_2026_12_11():
    """13 of the 35 left-flagged districts are official administrative
    centres (مراكز إدارية فئة أ/ب) in their own right, 43-136km from
    the governorate capital they sat under. Each got an adm2 centre
    node (sourced coords) and its namesake district reparented under
    it, id unchanged, former_parent_id set. See
    docs/SA-VILLAGE-CENTRE-NODES-2026-12-11.md."""
    index = seed_index("SA")
    nodes = _active()
    kids = collections.Counter(n["parent_id"] for n in nodes
                               if n["level"] == "adm3")
    centres = [  # (centre_id, city_ar, district_ar, district_id, former)
        ("sa-al-mundasa", "المندسة", "المندسة", "sa-med-al-mundasa", "sa-med"),
        ("sa-al-mulaylih", "المليليح", "المليليح", "sa-med-al-mulialih", "sa-med"),
        ("sa-al-furaysh", "الفريش", "الفريش", "sa-med-al-furaysh", "sa-med"),
        ("sa-abyar-al-mashi", "أبيار الماشي", "ابيار الماشي",
         "sa-med-abyar-al-mashi", "sa-med"),
        ("sa-as-suwaydirah", "الصويدرة", "الصويدرة", "sa-med-as-suwaydra", "sa-med"),
        ("sa-ad-damiriyah", "الضميرية", "الضميرية", "sa-med-al-dhamiria", "sa-med"),
        ("sa-daah", "ضعة", "ضعة", "sa-med-dhaea", "sa-med"),
        ("sa-ghurab", "غراب", "غراب", "sa-med-ghorab", "sa-med"),
        ("sa-al-masbaah", "المسبعة", "المسبعة", "sa-med-al-masbah", "sa-med"),
        ("sa-hazrat-al-janub", "حزرة الجنوب", "حزرة الجنوب",
         "sa-med-hazrat-al-janoub", "sa-med"),
        ("sa-al-mahani", "المحاني", "المحاني", "sa-tif-al-mahani", "sa-tif"),
        ("sa-samudah", "سامودة", "سامودة", "sa-al-midhnab-samudah",
         "sa-al-midhnab"),
        ("sa-al-muhammadiyah-dawadmi", "المحمدية", "المحمدية",
         "sa-al-dawadmi-al-muhammadiyah", "sa-al-dawadmi"),
    ]
    by_id = {n["_id"]: n for n in load_seed_nodes("SA")}
    for centre_id, city, district, district_id, former in centres:
        assert kids[centre_id] == 1, centre_id
        node = by_id[district_id]
        assert node["parent_id"] == centre_id, district_id
        assert node["former_parent_id"] == former, district_id
        snap = resolve_location(index, "SA", city=city, district=district)
        assert snap["district_id"] == district_id, (city, district)
        assert snap["city_id"] == centre_id, (city, district)
        # stale pre-reparenting chain normalizes via former_parent_id
        stale = resolve_location(index, "SA", city_id=former,
                                 district_id=district_id)
        assert stale["city_id"] == centre_id, district_id
        assert former not in stale["location_path_ids"], district_id


def test_sa_coords_osm_geonames_2026_12_11():
    """595 -> 339 active nodes without coordinates: 255 OSM exact-name
    near-parent fills (gcc-states-261209, Tier B only -- SA adm1 are
    macro regions, so governorate rings are disabled; the exact-name
    المنطقة الشرقية boundary is the whole Eastern Province and
    المنطقة الوسطى a 55 km2 Wista district) + 1 GeoNames fill opened
    by the Al-Kharj coordinate fix. See docs/SA-COORDS-OSM-2026-12-11.md.
    Remainder is honest: 5 macro regions (intentional, no centroid),
    3 adm2 cities whose exact name is ambiguous country-wide
    (الدرعية/تربة/البدع each have same-name villages elsewhere), and
    districts with no exact-name hit or only far/rival hits.
    Coords-B round (2026-12-11, docs/COORDS-B-2026-12-11.md):
    Wikidata/arwiki exact-name evidence (never tried for SA before)
    filled 8 more -- the 3 ambiguous adm2 cities via arwiki article
    identity + located-in chain (الدرعية Q277505 in Riyadh Region,
    البدع (تبوك) Q22935639, تربة (السعودية) Q7856500 in Makkah
    Province, seat P625 corroborated by the OSM town node) and 5
    districts (البديعة/ولي العهد/قاعدة الملك عبد العزيز الجوية/
    اليرموك رفحاء/الكورنيش جدة). 339 -> 331: 5 macro regions +
    326 districts, no adm2 left coordinate-less. GeoNames non-P
    rows and non-place OSM features were scanned and yielded zero
    settlement-grade fills (streets/hospitals/POIs only)."""
    nodes = _active()
    missing = [n for n in nodes if n["lat"] is None]
    assert len(missing) <= 331
    by_level = collections.Counter(n["level"] for n in missing)
    assert by_level["adm1"] == 5  # macro regions stay coord-less
    assert not [n for n in missing if n["level"] == "adm2"]
    by_id = {n["_id"]: n for n in nodes}
    # Spot locks: NW Riyadh district polygon centroid, English-only
    # exact match (Janadriyah), GeoNames village south of Al-Kharj.
    assert by_id["sa-ruh-007"]["confidence"] == \
        "osm-exact-name-near-parent"
    assert abs(by_id["sa-ruh-007"]["lat"] - 24.8763491) < 1e-6
    assert by_id["sa-ruh-050"]["lng"] > 46.7  # الجنادرية NE of Riyadh
    assert by_id["sa-khj-16"]["confidence"] == \
        "geonames-exact-name-near-parent"
    # Coords-B spot locks + refusals: adm2 cities filled by arwiki
    # identity; حي الدرعية (Riyadh district claiming the Diriyah
    # city point) and حي الشميسي (bare-title point is the historic
    # Hudaybiyah site, the district has its own coord-less article)
    # stay coordinate-less.
    for nid in ("sa-diriyah", "sa-turbah", "sa-al-bad", "sa-ruh-068",
                "sa-mak-021", "sa-dhr-011", "sa-raf-004",
                "sa-jed-ca08ed40"):
        assert by_id[nid]["lat"] and by_id[nid]["lng"], nid
    assert by_id["sa-ruh-074"]["lat"] is None  # حي الدرعية
    assert by_id["sa-mak-020"]["lat"] is None  # حي الشميسي
