"""Phase 2 slice 2B-Gulf: AE/KW/QA/BH/OM locations data completion.

Locks: official adm1 structure (AE 7 emirates, KW 6 governorates,
QA 8 municipalities incl. Al Shahaniya, BH 4 governorates, OM 11
governorates / 63 wilayats), named district/area additions, no orphans
or duplicate active names under one parent, English names everywhere,
and name resolution for the new nodes.
"""
import locations_core as core
from locations_core import load_seed_nodes, resolve_location, seed_index

GULF = ("AE", "KW", "QA", "BH", "OM")
EXPECTED_ADM1 = {"AE": 7, "KW": 6, "QA": 8, "BH": 4, "OM": 11}
EXPECTED_MIN = {"AE": 200, "KW": 120, "QA": 80, "BH": 75, "OM": 110}


def _nodes(cc):
    return load_seed_nodes(cc)


def test_gulf_counts_and_official_adm1():
    for cc in GULF:
        nodes = _nodes(cc)
        assert len(nodes) >= EXPECTED_MIN[cc], cc
        adm1 = [n for n in nodes if n["level"] == "adm1" and n.get("active", True)]
        assert len(adm1) == EXPECTED_ADM1[cc], (cc, [n["_id"] for n in adm1])


def test_oman_63_wilayats():
    wilayats = [n for n in _nodes("OM")
                if n["level"] == "adm2" and n.get("active", True)]
    assert len(wilayats) == 63
    govs = {n["name_short_ar"] for n in _nodes("OM") if n["level"] == "adm1"}
    assert {"الظاهرة", "شمال الشرقية", "جنوب الشرقية", "الوسطى",
            "البريمي"} <= govs


def test_qatar_shahaniya_municipality():
    idx = seed_index("QA")
    node = idx.get("qa-shn")
    assert node and node["level"] == "adm1" and node.get("active", True)
    snap = resolve_location(idx, "QA", city="دخان")
    assert snap["region_id"] == "qa-shn"
    # Old Rayyan sub-area row is deactivated, not a second Shahaniya.
    assert idx.get("qa-ra-02").get("active") is False


def test_no_orphans_or_duplicate_active_names():
    for cc in GULF:
        nodes = _nodes(cc)
        ids = [n["_id"] for n in nodes]
        assert len(ids) == len(set(ids)), cc
        idset = set(ids)
        seen = {}
        for n in nodes:
            if n.get("parent_id"):
                assert n["parent_id"] in idset, (cc, n["_id"])
            if not n.get("active", True):
                continue
            key = (n.get("parent_id"), n["name_short_ar"])
            assert key not in seen, (cc, key, seen.get(key), n["_id"])
            seen[key] = n["_id"]


def test_english_names_everywhere_active():
    for cc in GULF:
        for n in _nodes(cc):
            if not n.get("active", True):
                continue
            assert n["name_en"] and not any(
                "؀" <= c <= "ۿ" for c in n["name_en"]), (cc, n["_id"])


def test_named_additions_resolve():
    cases = [
        ("AE", "دبي", "أبراج بحيرات الجميرا"), ("AE", "أبوظبي", "مدينة خليفة"),
        ("AE", "الشارقة", "مويلح"), ("KW", "السالمية", None),
        ("KW", "مشرف", None), ("KW", "المهبولة", None),
        ("QA", "الدوحة", None), ("BH", "المنامة", "الحورة"),
        ("BH", "جدحفص", None), ("OM", "عبري", None), ("OM", "صور", None),
        ("OM", "الدقم", None),
    ]
    for cc, city, district in cases:
        snap = resolve_location(seed_index(cc), cc, city=city,
                                district=district)
        assert snap["city_id"], (cc, city)
        if district:
            assert snap["district_id"], (cc, city, district)


def test_phase9_qatar_corrections():
    idx = seed_index("QA")
    # Al Kheesa is in Al Daayen municipality, not Doha.
    assert idx.get("qa-da-al-khiesa")["parent_id"] == "qa-za"
    snap = resolve_location(idx, "QA", location_id="qa-da-al-khiesa")
    assert snap["region_id"] == "qa-za"
    # No evidence of a Doha district called Al Jabiriya; stays inactive.
    assert idx.get("qa-da-al-jabiriya").get("active") is False


def test_muscat_districts_parentage():
    idx = seed_index("OM")
    ruwi = idx.get("om-ma-01-b861871d")
    assert ruwi["parent_id"] == "om-ma-02"  # Mutrah, not Muscat wilayat
    azaiba = idx.get("om-ma-01-71cd1ef2")
    assert azaiba["parent_id"] == "om-ma-04"  # Bausher
    snap = resolve_location(idx, "OM", city="بوشر", district="الخوير")
    assert snap["district_id"] == "om-ma-04-al-khuwair"
