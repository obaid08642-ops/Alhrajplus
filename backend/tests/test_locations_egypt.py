"""Phase 2 slice 2B-EG: Egypt locations completion (EG_overlay.json).

Spec: phase2-egypt-data.md — additions (New Capital under Cairo per
decree 314/2022, Helwan/Maadi districts, Qalyubia markazes, 4th-gen
cities), wrong-parent corrections, city/markaz merges, noise removal,
GeoNames village completion for high-gap governorates.
"""
import collections

from locations_core import load_seed_nodes, resolve_location, seed_index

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
    # Reverse-ambiguous same-name villages stay unfilled (10 بنى هلال
    # nodes in Asyut claim one GeoNames row).
    bani_hilal = [n for n in ACTIVE if n["name_short_ar"] == "بنى هلال"
                  and _path(n)[0] == "أسيوط"]
    assert bani_hilal and all(n["lat"] is None for n in bani_hilal)
    # Spelling-variant duplicates of the same village stay deactivated.
    assert BY_ID["eg-gn359498"].get("active") is False  # الزمرنية/بنها
    assert BY_ID["eg-gn354680"].get("active") is False  # كفر الحادين
