"""Phase 2 slice 2B-EG: Egypt locations completion (EG_overlay.json).

Spec: phase2-egypt-data.md — additions (New Capital under Cairo per
decree 314/2022, Helwan/Maadi districts, Qalyubia markazes, 4th-gen
cities), wrong-parent corrections, city/markaz merges, noise removal,
GeoNames village completion for high-gap governorates.
"""
import collections

from locations_core import (load_seed_nodes, location_filter_clause,
                            resolve_location, seed_index)

NODES = load_seed_nodes("EG")
ACTIVE = [n for n in NODES if n.get("active", True)]
BY_ID = {n["_id"]: n for n in NODES}
INDEX = seed_index("EG")


def _path(node):
    names, cur = [], node
    while cur is not None:
        names.append(cur["name_short_ar"])
        cur = BY_ID.get(cur.get("parent_id"))
    return list(reversed(names))


def _find(name, level=None):
    return [n for n in ACTIVE if n["name_ar"] == name
            and (level is None or n["level"] == level)]


def test_egypt_seed_integrity():
    assert len([n for n in ACTIVE if n["level"] == "adm1"]) == 27
    ids = [n["_id"] for n in NODES]
    assert len(ids) == len(set(ids))
    order = {"adm1": 1, "adm2": 2, "adm3": 3, "city": 4}
    for n in ACTIVE:
        assert not n.get("needs_parent"), n["_id"]
        if n["level"] != "adm1":
            parent = BY_ID[n["parent_id"]]
            assert order[parent["level"]] == order[n["level"]] - 1, n["_id"]


def test_named_additions_with_right_parents():
    expected = {
        "العاصمة الإدارية": ["القاهرة", "العاصمة الإدارية"],
        "حدائق العاصمة": ["القاهرة", "حدائق العاصمة"],
        "قليوب": ["القليوبية", "قليوب"],
        "شبين القناطر": ["القليوبية", "شبين القناطر"],
        "الخانكة": ["القليوبية", "الخانكة"],
        "قها": ["القليوبية", "قها"],
        "العبور": ["القليوبية", "العبور"],
        "العبور الجديدة": ["القليوبية", "العبور الجديدة"],
        "الواحات البحرية": ["الجيزة", "الواحات البحرية"],
        "أبو النمرس": ["الجيزة", "أبو النمرس"],
        "كرداسة": ["الجيزة", "كرداسة"],
        "أكتوبر الجديدة": ["الجيزة", "أكتوبر الجديدة"],
        "حدائق أكتوبر": ["الجيزة", "حدائق أكتوبر"],
        "سفنكس الجديدة": ["الجيزة", "سفنكس الجديدة"],
        "بلطيم": ["كفر الشيخ", "بلطيم"],
        "العلمين الجديدة": ["مرسى مطروح", "العلمين الجديدة"],
        "رأس الحكمة": ["مرسى مطروح", "رأس الحكمة"],
        "المنصورة الجديدة": ["الدقهلية", "المنصورة الجديدة"],
        "محلة دمنة": ["الدقهلية", "محلة دمنة"],
        "الجلالة": ["السويس", "الجلالة"],
        "السويس الجديدة": ["السويس", "السويس الجديدة"],
        "الإسماعيلية الجديدة": ["الإسماعيلية", "الإسماعيلية الجديدة"],
        "سلام مصر": ["بورسعيد", "سلام مصر"],
        "رشيد الجديدة": ["البحيرة", "رشيد الجديدة"],
        "غرب قنا": ["قنا", "غرب قنا"],
        "أخميم الجديدة": ["سوهاج", "أخميم الجديدة"],
        "العسيرات": ["سوهاج", "العسيرات"],
        "ناصر الجديدة": ["أسيوط", "ناصر الجديدة"],
        "الفشن الجديدة": ["بني سويف", "الفشن الجديدة"],
        "الغردقة": ["البحر الأحمر", "الغردقة"],
        "القاهرة الجديدة": ["القاهرة", "القاهرة الجديدة"],
        "الشروق": ["القاهرة", "الشروق"],
        "مدينة بدر": ["القاهرة", "مدينة بدر"],
        "15 مايو": ["القاهرة", "15 مايو"],
        "برج العرب الجديدة": ["الإسكندرية", "برج العرب الجديدة"],
    }
    for name, path in expected.items():
        hits = [n for n in _find(name, "adm2") if _path(n) == path]
        assert hits, (name, [_path(n) for n in _find(name)])
        assert hits[0]["name_en"], name
    for district in ("حلوان", "المعادي", "طرة", "البساتين", "دار السلام",
                     "مصر القديمة", "المعصرة", "التبين", "النزهة", "الأميرية",
                     "الزاوية الحمراء", "الموسكي", "عابدين",
                     "أول السلام", "ثان السلام", "شرق مدينة نصر",
                     "غرب مدينة نصر"):
        hits = [n for n in _find(district, "adm3")
                if _path(n)[:2] == ["القاهرة", "القاهرة"]]
        assert hits, district
    for area in ("زهراء المعادي", "حدائق المعادي", "ثكنات المعادي"):
        hits = [n for n in _find(area, "city") if "المعادي" in _path(n)]
        assert hits, area


def test_wrong_parents_removed_and_aliases_resolve():
    # Dokki/Mohandessin live in Giza only, never under Cairo.
    for name in ("الدقي", "المهندسين"):
        paths = [_path(n) for n in _find(name)]
        assert paths and all(p[0] == "الجيزة" for p in paths), (name, paths)
    assert not [n for n in _find("القناطر الخيرية", "adm2")
                if _path(n)[0] == "القاهرة"]
    assert not [n for n in _find("كفر الزيات", "adm2") if _path(n)[0] == "الجيزة"]
    assert not [n for n in _find("بدر", "adm2") if _path(n)[0] == "كفر الشيخ"]
    # منشأة القناطر adm3 only under its own markaz, not Giza/Hawamdiya/Badrashin.
    for n in _find("منشأة القناطر", "adm3"):
        assert _path(n)[1] == "منشأة القناطر", _path(n)
    # Legacy names still resolve to the surviving node.
    snap = resolve_location(INDEX, "EG", city="الجيزة", district="الدقي")
    assert snap["district"] == "الدقي"
    snap = resolve_location(INDEX, "EG", city="القاهرة", district="مدينة نصر")
    assert snap["district"] == "شرق مدينة نصر"
    snap = resolve_location(INDEX, "EG", city="القاهرة", district="السلام")
    assert snap["district"] == "أول السلام"
    snap = resolve_location(INDEX, "EG", city="مطروح")
    assert snap["city"] == "مرسى مطروح"
    snap = resolve_location(INDEX, "EG", city="العاصمة الإدارية")
    assert snap["region"] == "القاهرة"


def test_noise_gone_and_no_city_markaz_doubles():
    noise = [n["name_ar"] for n in ACTIVE if n["level"] == "city" and
             n["name_ar"].startswith(("شارع", "شوارع", "ميدان", "منطقة شارع"))]
    assert not noise
    # محطة الرمل is the documented exception (real residential area name).
    per_gov = collections.defaultdict(list)
    for n in ACTIVE:
        if n["level"] == "adm2":
            per_gov[n["parent_id"]].append(n["name_short_ar"])
    for gov_id, names in per_gov.items():
        assert len(names) == len(set(names)), (gov_id, names)


def test_village_completion_counts():
    # adm4 rows per governorate vs official village counts (CAPMAS via
    # phase2-egypt-data.md §2). GeoNames-sourced additions; Fayoum/Qalyubia
    # remain below target (Arabic-name candidates exhausted) — floors lock
    # current measured progress, not the final goal.
    floors = {"المنيا": 300, "الدقهلية": 460, "البحيرة": 475,
              "الشرقية": 500, "الغربية": 315, "المنوفية": 310,
              "كفر الشيخ": 220, "الفيوم": 70, "القليوبية": 160}
    counts = collections.Counter()
    for n in ACTIVE:
        if n["level"] == "city":
            counts[_path(n)[0]] += 1
    for gov, floor in floors.items():
        assert counts[gov] >= floor, (gov, counts[gov])
    geonames = [n for n in ACTIVE if n.get("source") == "geonames"]
    assert len(geonames) >= 2000
    assert all(n.get("lat") and n.get("lng") for n in geonames)
    assert all(n.get("confidence") for n in geonames)


def test_phase9_village_parent_and_coordinate_corrections():
    # الشواشنة is a village in Yusuf al-Siddiq, not a Fayoum markaz.
    assert BY_ID["eg-fym-shawashna"].get("active") is False
    assert _path(BY_ID["eg-gn360012"]) == ["الفيوم", "يوسف الصديق",
                                           "قرى يوسف الصديق", "الشواشنة"]
    fayoum_cities = [n["name_short_ar"] for n in ACTIVE
                     if n.get("parent_id") == "eg-fym"]
    assert "الشواشنة" not in fayoum_cities
    # Al-Fashn villages are Beni Suef, not Minya (Maghagha/Adwa).
    for name in ("دلهانس", "الفنت", "صفط العرفا", "الحيبة", "الجمهود"):
        hits = [n for n in _find(name, "city")
                if _path(n)[:2] == ["بني سويف", "الفشن"]]
        assert hits, name
    assert BY_ID["eg-gn361329"].get("active") is False  # الفشن city dup
    # Legal-list villages must not carry name-matched coordinates from
    # same-name places in other governorates (e.g. العامرية = Alexandria).
    # fill_coords_geonames.py only accepts exact-name matches inside the
    # node's own governorate, so these three now carry their Fayoum /
    # Qalyubia GeoNames rows — never the Alexandria/Gharbia/Qena ones —
    # while دار السلام (no Fayoum GeoNames row) stays coordinate-free.
    assert (BY_ID["eg-p9-f6bb18d2ad"]["lat"],
            BY_ID["eg-p9-f6bb18d2ad"]["lng"]) == (29.32831, 30.89219)
    assert (BY_ID["eg-p9-5508770bb9"]["lat"],
            BY_ID["eg-p9-5508770bb9"]["lng"]) == (29.32866, 30.80868)
    assert (BY_ID["eg-p9-1f4db48542"]["lat"],
            BY_ID["eg-p9-1f4db48542"]["lng"]) == (30.33595, 31.27434)
    assert BY_ID["eg-p9-69f1237867"]["lat"] is None


def test_geonames_exact_name_coordinate_fills():
    # Deferred coordinates completion: exact-name + governorate matches
    # from the in-repo GeoNames EG dump only (fill_coords_geonames.py).
    filled = [n for n in ACTIVE if str(n.get("confidence") or "")
              .startswith(("geonames-exact-name", "geonames-adm1"))]
    assert len(filled) >= 193
    assert all(n["lat"] and n["lng"] for n in filled)
    # 27/27 governorates carry their ADM1 centroid; مرسى مطروح matched
    # by exact English alternate "Matrouh Governorate" (GeoNames Arabic
    # alternate is محافظة مطروح, not exact) in the alternate-name round.
    adm1 = [n for n in ACTIVE if n["level"] == "adm1"]
    assert sum(1 for n in adm1 if n["lat"]) == 27
    assert (BY_ID["matrouh"]["lat"], BY_ID["matrouh"]["lng"]) == (29.7, 27.5)
    assert BY_ID["matrouh"]["confidence"] == "geonames-adm1-exact-name-en"
    # بنى هلال in Asyut was reverse-ambiguous when 10 templated
    # copies claimed one GeoNames row; dedup/templated cleanup left
    # exactly one keeper (القوصية), and the coords-B round filled it
    # from the GeoNames English-alternate exact name + admin1 +
    # arwiki قرى القوصية category identity (docs/COORDS-B-2026-12-11.md).
    bani_hilal = [n for n in ACTIVE if n["name_short_ar"] == "بنى هلال"
                  and _path(n)[0] == "أسيوط"]
    assert len(bani_hilal) == 1 and bani_hilal[0]["lat"]
    # Spelling-variant duplicates of the same village stay deactivated.
    assert BY_ID["eg-gn359498"].get("active") is False  # الزمرنية/بنها
    assert BY_ID["eg-gn354680"].get("active") is False  # كفر الحادين


def test_eg_dedup_merged_losers_resolve():
    """2026-12-11 dedup slice: 26 redundant duplicates (seed-data
    districts under the capital city, cross-branch copies) carry
    merged_into, so loser ids, stale full chains, stale name chains
    and keeper filters all resolve to the keeper. See
    docs/EG-DEDUP-COORDS-2026-12-11.md."""
    losers = [n for n in NODES if n.get("merged_into")]
    assert len(losers) >= 26
    for loser in losers:
        assert not loser.get("active", True), loser["_id"]
        keeper = BY_ID[loser["merged_into"]]
        assert keeper.get("active", True), loser["_id"]
        assert keeper["level"] in ("adm3", "city"), loser["_id"]
        # no active children orphaned under a loser
        assert not [n for n in ACTIVE
                    if n.get("parent_id") == loser["_id"]], loser["_id"]
        for kw in ({"district_id": loser["_id"]},
                   {"location_id": loser["_id"]}):
            snap = resolve_location(INDEX, "EG", **kw)
            assert snap["district_id"] == keeper["_id"], (loser["_id"], kw)
        # stale full chain naming the loser's original ancestry
        chain, cur = [], loser
        while cur is not None:
            chain.append(cur)
            cur = BY_ID.get(cur.get("parent_id"))
        adm = {n["level"]: n["_id"] for n in chain}
        snap = resolve_location(INDEX, "EG", region_id=adm.get("adm1"),
                                city_id=adm.get("adm2"),
                                district_id=loser["_id"])
        assert snap["district_id"] == keeper["_id"], loser["_id"]
        # keeper filter still matches loser-stored listings
        clause = location_filter_clause(INDEX, "EG",
                                        district_id=keeper["_id"])
        assert loser["_id"] in \
            clause["$or"][0]["location_path_ids"]["$in"], loser["_id"]
    # stale name chain: seed duplicate under the capital city
    snap = resolve_location(INDEX, "EG", city="الجيزة",
                            district="البدرشين")
    assert snap["district_id"] == "eg-gz-05-01"
    assert snap["city"] == "البدرشين"
    snap = resolve_location(INDEX, "EG", city="القناطر الخيرية",
                            district="كفر شكر")
    assert snap["district_id"] == "eg-qly-006-001"
    # a wrong chain naming the keeper directly still mismatches
    try:
        resolve_location(INDEX, "EG", city_id="eg-gz-01",
                         district_id="eg-gz-05-01")
        raise AssertionError("keeper under wrong city must mismatch")
    except Exception as exc:  # LocationError with stable code
        assert getattr(exc, "code", str(exc)) == \
            "location_parent_mismatch"
    # coordinate completion lock (2603 -> 2503 in this slice; the
    # 2026-12-11 5-governorate village refill later raised the
    # honest total to 2652 by adding 895 real villages, 517 of
    # them without an exact-name coordinate source; the coords2
    # round then filled 82 of those villages + the العسيرات seat
    # from Wikidata/arwiki/GeoNames/OSM exact-name evidence and
    # added the coordinate-less أبو سمبل village, netting 2570.
    # The العسيرات reparenting then added the coordinate-less
    # قرى مركز العسيرات unit (like every قرى مركز unit), so 2571.
    # Coords-B round (2026-12-11) filled 3 more list villages
    # (فطيرة/تاسا/الإصلاح) from GeoNames English-alternate exact
    # name + same-governorate admin1 + arwiki markaz-category
    # identity, plus 2 convergence finds (بنى هلال القوصية,
    # عزبة البرج district), so 2566. See docs/COORDS-B-2026-12-11.md)
    missing = [n for n in ACTIVE if not (n.get("lat") and n.get("lng"))]
    assert len(missing) <= 2566
    for nid in ("eg-gz-05", "eg-fym-04", "eg-fym-07", "eg-gh-10",
                "eg-is-02", "eg-is-03", "eg-is-04", "eg-asw-kom",
                "eg-dam-ras", "lux-esn", "lux-qrn", "lux-tod",
                "wad-blt", "eg-qly-006", "eg-gz-02-01", "eg-gz-02-12"):
        assert BY_ID[nid]["lat"] and BY_ID[nid]["lng"], nid
    # Sheikh Zayed's numbered districts stay unfilled: the OSM
    # suburb nodes are 6th of October's, not Zayed's.
    assert BY_ID["eg-gz-03-01"]["lat"] is None
    assert BY_ID["eg-gz-03-12-01"]["lat"] is None


def test_eg_templated_village_copies_removed():
    """2026-12-11 templated-villages slice: قرى مركز X children were
    two identical replicated 13-village lists across Asyut/Sohag/
    Aswan/Beni Suef/Damietta (443 copies). Each name was evidenced
    to its real markaz (governorate village lists, GeoNames, OSM);
    fabricated copies merged into the keeper, and the three names
    with no evidenced home anywhere (سحاري/أبو خرصاف/دير الجرجوس)
    deactivated outright. See
    docs/EG-TEMPLATED-VILLAGES-2026-12-11.md."""
    templated = {
        "الحجازية", "الحساينة", "الرحمانية", "الشيخ هارون", "الصياد",
        "العوامر", "الكوم الأحمر", "المنشأة", "الناصرية", "النوبارية",
        "بنى هلال", "ديروط", "سحاري", "أبو خرصاف", "الأحايوة شرق",
        "الأحايوة غرب", "الحواويش", "الشيخ عبادة", "العزايزة",
        "العيساوية", "الكوامل", "بنى مجد", "دير الجرجوس", "ساقلته",
    }
    five = {"أسيوط", "سوهاج", "أسوان", "بني سويف", "دمياط"}
    survivors = [n for n in ACTIVE if n["name_ar"] in templated
                 and BY_ID[n["parent_id"]]["name_ar"].startswith("قرى مركز")
                 and _path(n)[0] in five]
    # Exactly the evidenced keepers remain under قرى مركز parents.
    assert sorted((_path(n)[0], _path(n)[1], n["name_ar"])
                  for n in survivors) == sorted([
        ("سوهاج", "أخميم", "الحواويش"),
        ("سوهاج", "أخميم", "الأحايوة شرق"),
        ("سوهاج", "العسيرات", "الأحايوة غرب"),  # moved 2026-12-11, see below
        ("سوهاج", "المنشأة", "العيساوية"),
        ("سوهاج", "المنشأة", "الكوامل"),
        ("سوهاج", "المراغة", "بنى هلال"),
        ("أسوان", "أسوان", "الشيخ هارون"),
        ("أسيوط", "أبنوب", "العوامر"),
        ("أسيوط", "البداري", "الكوم الأحمر"),
        ("أسيوط", "الفتح", "الناصرية"),
        ("أسيوط", "الغنايم", "العزايزة"),
        ("أسيوط", "القوصية", "بنى هلال"),
        ("أسيوط", "منفلوط", "بنى مجد"),
        ("بني سويف", "بني سويف", "الكوم الأحمر"),
        ("بني سويف", "بني سويف", "الشيخ هارون"),
        ("دمياط", "فارسكور", "الناصرية"),
        # 2026-12-11 5-governorate refill: العوامر is also a real
        # village of كفر البطيخ (Damietta list, جمهوري section).
        ("دمياط", "كفر البطيخ", "العوامر"),
    ])
    # No-home names are gone from the active tree entirely.
    for name in ("سحاري", "أبو خرصاف", "دير الجرجوس"):
        assert not _find(name), name
    # Fabricated copies resolve to their keeper (listing safety).
    snap = resolve_location(INDEX, "EG", location_id="eg-dam-zar-002-012")
    assert snap["district_id"] == "eg-asy-drw-001"  # ديروط copy in Damietta
    snap = resolve_location(INDEX, "EG", location_id="eg-shg-tma-002-006")
    assert snap["district_id"] == "eg-asy-ghn-002-azayza"  # العزايزة طما copy
    assert BY_ID["eg-asy-ghn-002-azayza"]["lat"] == 26.9081
    # Coordinate completion lock: 2503 -> 2132 in the templated
    # slice, then the 5-governorate village refill added 895 real
    # villages (378 with exact-name GeoNames/OSM coordinates, 517
    # without) + 3 rural units, so the honest lock was 2652. The
    # coords2 round filled 82 more villages + the العسيرات seat
    # and added أبو سمبل village (no coordinate source), netting
    # 2570; +1 for the coordinate-less قرى مركز العسيرات unit
    # added by the العسيرات reparenting = 2571; coords-B round
    # filled فطيرة/تاسا/الإصلاح (GeoNames English-alternate exact
    # + admin1 + arwiki category identity) + 2 convergence finds
    # (بنى هلال القوصية, عزبة البرج) = 2566.
    # See docs/COORDS-B-2026-12-11.md.
    missing = [n for n in ACTIVE if not (n.get("lat") and n.get("lng"))]
    assert len(missing) <= 2566


def test_eg_coords2_wikidata_round_and_disambiguation():
    """2026-12-11 coords2 round: 82 of the 519 coordinate-less
    5-governorate villages filled from NEW exact-name sources
    (Wikidata Arabic label/alias + P625, ar/arz Wikipedia article
    identity -> Wikidata P625, GeoNames non-P feature classes,
    OSM near-markaz points the coarse governorate polygon had
    refused). Ambiguity and owned points refused. See
    docs/EG-COORDS2-2026-12-11.md."""
    # Spot fills across sources/governorates.
    for nid in ("eg-asw-nsr-002-a7095171",   # دهميت نصر النوبة
                "eg-dam-zar-002-70ab587d",   # ميت الخولي عبد الله الزرقا
                "eg-dam-zar-002-2960c689"):  # السلام الزرقا (arwiki title)
        assert BY_ID[nid]["lat"] and BY_ID[nid]["lng"], nid
    # Refused candidates stay coordinate-less: وادي كركر (GeoNames
    # point is the wadi), شاترمة (uncorroborated, wrong admin1),
    # الرياض ديروط + الهجارسة (point already owned by another node),
    # أولاد علي المنشأة + نجع حمد طهطا + كلابشة (ambiguous clusters).
    for nid in ("eg-asw-asw-m-001-45f4a44d", "eg-asw-asw-m-001-3f832b79",
                "eg-asy-drw-002-e47b7f5d", "eg-shg-soh-villages-d877fa87",
                "eg-shg-mns-002-fee9e4c4", "eg-shg-tht-002-b0ef5b87",
                "eg-asw-nsr-002-ecfb2fc3"):
        assert BY_ID[nid]["lat"] is None, nid
    # أبو سمبل village (نصر النوبة) is a real village distinct from
    # the Abu Simbel city/markaz far south on Lake Nasser; it now
    # exists under قرى مركز نصر with a distinct id and English name,
    # coordinate-less (no exact-name source for the village point).
    village = BY_ID["eg-asw-nsr-002-abusimbel"]
    assert _path(village) == ["أسوان", "نصر", "قرى مركز نصر", "أبو سمبل"]
    assert village["name_en"] == "Abu Simbel Village"
    assert village["lat"] is None
    snap = resolve_location(INDEX, "EG", location_id=village["_id"])
    assert snap["city"] == "نصر" and snap["district"] == "أبو سمبل"
    # العسيرات markaz seat point filled from its seat village
    # أولاد حمزة. Its 10 evidenced villages were reparented into
    # قرى مركز العسيرات in the follow-up slice once locations_core
    # gained the former-grandparent excuse (see
    # test_eg_osayrat_reparenting below).
    assert BY_ID["eg-shg-el-osayrat"]["lat"] == 26.39209
    # Coords-B fills (GeoNames English-alternate exact + admin1 +
    # arwiki markaz-category identity; Arabic-name sources have no
    # row for these three villages at all).
    for nid in ("eg-asw-kom-002-28124ba0",   # فطيرة كوم أمبو
                "eg-asy-shl-002-ba1fa482",   # تاسا ساحل سليم
                "eg-shg-bal-002-d220e327",   # الإصلاح البلينا
                "eg-asy-qsy-002-011"):       # بنى هلال القوصية
        assert BY_ID[nid]["confidence"] == \
            "geonames-en-altname-exact-gov-match", nid
        assert BY_ID[nid]["lat"] and BY_ID[nid]["lng"], nid
    assert _path(BY_ID["eg-shg-mns-002-2f4b36b0"]) == \
        ["سوهاج", "العسيرات", "قرى مركز العسيرات", "أولاد حمزة"]


def test_eg_osayrat_reparenting():
    """2026-12-11 follow-up: the 10 evidenced العسيرات villages
    (Al-Ahram list: 8 formerly المنشأة + المساعيد/أولاد بهيج from
    جرجا; النويرات per the first report and its arwiki article —
    الدويرات is a distinct المنشأة village and stays) moved into a
    new قرى مركز العسيرات unit under the العسيرات markaz, ids and
    aliases unchanged, former_parent_id/former_grandparent_id
    recording the two changed chain slots. Stale المنشأة/جرجا
    chains normalize via the former-grandparent excuse in
    locations_core. Independence is still incomplete in reality
    (final prime-ministerial approval pending, services split
    between المنشأة and جرجا — see docs/EG-COORDS2-2026-12-11.md),
    which is exactly why the stale chains and old-markaz filters
    must keep working."""
    unit = BY_ID["eg-shg-el-osayrat-villages"]
    assert _path(unit) == ["سوهاج", "العسيرات", "قرى مركز العسيرات"]
    moved = {  # id: (name, former unit, former markaz)
        "eg-shg-mns-002-003": ("الأحايوة غرب", "eg-shg-mns-002",
                               "eg-shg-mns"),
        "eg-shg-mns-002-a54fd7b2": ("أولاد جبارة", "eg-shg-mns-002",
                                    "eg-shg-mns"),
        "eg-shg-mns-002-2f4b36b0": ("أولاد حمزة", "eg-shg-mns-002",
                                    "eg-shg-mns"),
        "eg-shg-mns-002-1f4c1b17": ("الرشايدة", "eg-shg-mns-002",
                                    "eg-shg-mns"),
        "eg-shg-mns-002-e1eb6161": ("الشهداء", "eg-shg-mns-002",
                                    "eg-shg-mns"),
        "eg-shg-mns-002-dc764095": ("النويرات", "eg-shg-mns-002",
                                    "eg-shg-mns"),
        "eg-shg-mns-002-d616db99": ("جزيرة أولاد حمزة",
                                    "eg-shg-mns-002", "eg-shg-mns"),
        "eg-shg-mns-002-af9354f0": ("عوامر العسيرات",
                                    "eg-shg-mns-002", "eg-shg-mns"),
        "eg-shg-ghw-002-3f3ea504": ("أولاد بهيج", "eg-shg-ghw-002",
                                    "eg-shg-ghw"),
        "eg-shg-ghw-002-5eb29308": ("المساعيد", "eg-shg-ghw-002",
                                    "eg-shg-ghw"),
    }
    children = [n for n in ACTIVE
                if n["parent_id"] == "eg-shg-el-osayrat-villages"]
    assert sorted(n["_id"] for n in children) == sorted(moved)
    for nid, (name, former_unit, former_markaz) in moved.items():
        node = BY_ID[nid]
        assert node["name_ar"] == name and node["active"], nid
        assert _path(node) == ["سوهاج", "العسيرات",
                               "قرى مركز العسيرات", name], nid
        assert node["former_parent_id"] == former_unit, nid
        assert node["former_grandparent_id"] == former_markaz, nid
    # Aliases preserved through the move (الأحايوة غرب's short form).
    assert BY_ID["eg-shg-mns-002-003"]["aliases"] == ["أحايوة غرب"]
    # الدويرات was NOT moved: distinct المنشأة village.
    assert _path(BY_ID["eg-shg-mns-002-27dbb87d"])[:2] == \
        ["سوهاج", "المنشأة"]
    assert "former_parent_id" not in BY_ID["eg-shg-mns-002-27dbb87d"]

    hamza = "eg-shg-mns-002-2f4b36b0"
    new_path = ["eg-shg", "eg-shg-el-osayrat",
                "eg-shg-el-osayrat-villages", hamza]
    # New canonical chain, full stale chain, and both mixed chains
    # all normalize to the العسيرات ancestry.
    for kwargs in (
            {"region_id": "eg-shg", "city_id": "eg-shg-el-osayrat",
             "district_id": "eg-shg-el-osayrat-villages",
             "location_id": hamza},
            {"region_id": "eg-shg", "city_id": "eg-shg-mns",
             "district_id": "eg-shg-mns-002", "location_id": hamza},
            {"city_id": "eg-shg-mns", "district_id": hamza},
            {"city_id": "eg-shg-mns",
             "district_id": "eg-shg-el-osayrat-villages",
             "location_id": hamza},
            {"city_id": "eg-shg-el-osayrat",
             "district_id": "eg-shg-mns-002", "location_id": hamza}):
        snap = resolve_location(INDEX, "EG", **kwargs)
        assert snap["location_path_ids"] == new_path, kwargs
        assert snap["city"] == "العسيرات"
    # جرجا stale chain for its two villages.
    for nid in ("eg-shg-ghw-002-3f3ea504", "eg-shg-ghw-002-5eb29308"):
        snap = resolve_location(INDEX, "EG", city_id="eg-shg-ghw",
                                district_id="eg-shg-ghw-002",
                                location_id=nid)
        assert snap["city_id"] == "eg-shg-el-osayrat", nid
        snap = resolve_location(INDEX, "EG", city_id="eg-shg-ghw",
                                district_id=nid)
        assert snap["city_id"] == "eg-shg-el-osayrat", nid
    # Wrong markaz chains still mismatch: a المنشأة village under
    # جرجا, a جرجا village under المنشأة, and a wrong rural unit
    # even with the stale markaz excused.
    for kwargs in (
            {"city_id": "eg-shg-ghw", "district_id": hamza},
            {"city_id": "eg-shg-mns",
             "district_id": "eg-shg-ghw-002-5eb29308"},
            {"city_id": "eg-shg-mns", "district_id": "eg-shg-ghw-002",
             "location_id": hamza}):
        try:
            resolve_location(INDEX, "EG", **kwargs)
            raise AssertionError(f"wrong chain must mismatch: {kwargs}")
        except Exception as exc:
            assert getattr(exc, "code", str(exc)) == \
                "location_parent_mismatch", kwargs
    # Legacy name chains: old markaz + village name resolves to the
    # new ancestry; the other old markaz does not leak.
    snap = resolve_location(INDEX, "EG", city="المنشأة",
                            district="أولاد حمزة")
    assert snap["city"] == "العسيرات"
    assert snap["district_id"] == hamza
    snap = resolve_location(INDEX, "EG", city="جرجا",
                            district="المساعيد")
    assert snap["city"] == "العسيرات"
    snap = resolve_location(INDEX, "EG", city="العسيرات",
                            district="أولاد بهيج")
    assert snap["district_id"] == "eg-shg-ghw-002-3f3ea504"
    # Filters: new markaz/unit include all 10; stale المنشأة filter
    # keeps its 8 and جرجا its 2 (services still split there), and
    # neither old markaz leaks the other's villages.
    def _filter_ids(**kwargs):
        clause = location_filter_clause(INDEX, "EG", **kwargs)
        return set(clause["$or"][0]["location_path_ids"]["$in"])
    assert set(moved) <= _filter_ids(city_id="eg-shg-el-osayrat")
    assert set(moved) <= _filter_ids(
        district_id="eg-shg-el-osayrat-villages")
    mns_moved = {i for i, v in moved.items() if v[2] == "eg-shg-mns"}
    ghw_moved = set(moved) - mns_moved
    assert mns_moved <= _filter_ids(city_id="eg-shg-mns")
    assert not ghw_moved & _filter_ids(city_id="eg-shg-mns")
    assert ghw_moved <= _filter_ids(city_id="eg-shg-ghw")
    assert not mns_moved & _filter_ids(city_id="eg-shg-ghw")
    assert mns_moved <= _filter_ids(district_id="eg-shg-mns-002")
    # Counts: +1 unit over the coords2 totals, nothing else moved.
    assert len(NODES) == 7186
    assert len(ACTIVE) == 6453
