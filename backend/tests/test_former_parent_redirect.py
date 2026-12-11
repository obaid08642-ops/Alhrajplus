"""former_parent_id redirect: stale pre-reparenting chains resolve to
the canonical ancestry instead of location_parent_mismatch.

Synthetic tree (SA): region r1 > city-a (old) ; region r2 > city-b
(new) > district-d (former_parent_id=city-a) > village-v
(former_parent_id=district-x). city-a itself was reparented
r0 -> r1 (former_parent_id=r0), so a two-level stale chain
r0+city-a+district-d must also normalize.
"""
import pytest

from locations_core import (
    LocationError, LocationIndex, alias_keys_for, location_filter_clause,
    resolve_location,
)


def _node(nid, level, parent, name, country="SA", active=True, **extra):
    node = {
        "_id": nid, "id": nid, "country": country, "level": level,
        "kind": level, "parent_id": parent, "name_ar": name,
        "name_en": nid, "name_short_ar": name, "name_short_en": nid,
        "aliases": [], "alias_keys": alias_keys_for(name, nid),
        "active": active, "sort": 0,
    }
    node.update(extra)
    return node


def _index(extra=()):
    nodes = [
        _node("sa-r0", "adm1", None, "منطقة صفر"),
        _node("sa-r1", "adm1", None, "منطقة واحد"),
        _node("sa-r2", "adm1", None, "منطقة اثنين"),
        _node("sa-city-a", "adm2", "sa-r1", "مدينة ألف",
              former_parent_id="sa-r0"),
        _node("sa-city-b", "adm2", "sa-r2", "مدينة باء"),
        _node("sa-city-c", "adm2", "sa-r1", "مدينة جيم"),
        _node("sa-district-d", "adm3", "sa-city-b", "حي دال",
              former_parent_id="sa-city-a"),
        _node("sa-district-x", "adm3", "sa-city-b", "حي سين"),
        _node("sa-village-v", "city", "sa-district-d", "قرية عين",
              former_parent_id="sa-district-x"),
        _node("kw-city-k", "adm2", None, "مدينة كاف", country="KW"),
        _node("kw-district-k", "adm3", "kw-city-k", "حي كاف",
              country="KW"),
    ]
    nodes.extend(extra)
    return LocationIndex(nodes)


IDX = _index()


def test_stale_city_chain_accepted_and_normalized():
    snap = resolve_location(IDX, "SA", city_id="sa-city-a",
                            district_id="sa-district-d")
    assert snap["city_id"] == "sa-city-b"
    assert snap["region_id"] == "sa-r2"
    assert snap["district_id"] == "sa-district-d"
    assert snap["location_path_ids"] == ["sa-r2", "sa-city-b",
                                         "sa-district-d"]
    assert snap["city"] == "مدينة باء"


def test_canonical_chain_unchanged():
    snap = resolve_location(IDX, "SA", region_id="sa-r2",
                            city_id="sa-city-b",
                            district_id="sa-district-d")
    assert snap["location_path_ids"] == ["sa-r2", "sa-city-b",
                                         "sa-district-d"]


def test_two_level_stale_chain_accepted():
    # district-d's former city is city-a; city-a's former region is r0.
    snap = resolve_location(IDX, "SA", region_id="sa-r0",
                            city_id="sa-city-a",
                            district_id="sa-district-d")
    assert snap["region_id"] == "sa-r2"
    assert snap["city_id"] == "sa-city-b"


def test_stale_region_via_city_former_parent():
    snap = resolve_location(IDX, "SA", region_id="sa-r0",
                            city_id="sa-city-a")
    assert snap["region_id"] == "sa-r1"
    assert snap["city_id"] == "sa-city-a"


def test_wrong_city_still_rejected():
    with pytest.raises(LocationError, match="location_parent_mismatch"):
        resolve_location(IDX, "SA", city_id="sa-city-c",
                         district_id="sa-district-d")


def test_unrelated_former_parent_does_not_excuse():
    # village-v's former parent is district-x; that must not excuse a
    # chain naming district-x as district-d's sibling selection... the
    # supplied city-c has no former-parent witness on this chain.
    with pytest.raises(LocationError, match="location_parent_mismatch"):
        resolve_location(IDX, "SA", region_id="sa-r1",
                         city_id="sa-city-c",
                         district_id="sa-village-v")


def test_cross_country_supplied_id_rejected():
    with pytest.raises(LocationError, match="location_country_mismatch"):
        resolve_location(IDX, "SA", city_id="kw-city-k",
                         district_id="sa-district-d")


def test_cross_country_former_parent_in_data_ignored():
    idx = _index([_node("sa-district-e", "adm3", "sa-city-b", "حي هاء",
                        former_parent_id="kw-city-k")])
    assert idx.former_parent(idx.get("sa-district-e")) is None
    with pytest.raises(LocationError):
        resolve_location(idx, "SA", city_id="kw-city-k",
                         district_id="sa-district-e")


def test_dangling_and_wrong_level_former_parent_ignored():
    idx = _index([
        _node("sa-district-f", "adm3", "sa-city-b", "حي فاء",
              former_parent_id="sa-ghost"),
        _node("sa-district-g", "adm3", "sa-city-b", "حي غين",
              former_parent_id="sa-r1"),  # adm1, not one level up
        _node("sa-district-h", "adm3", "sa-city-b", "حي حاء",
              former_parent_id="sa-city-b"),  # == current parent: no-op
    ])
    for nid in ("sa-district-f", "sa-district-g", "sa-district-h"):
        assert idx.former_parent(idx.get(nid)) is None


def test_inactive_district_still_rejected():
    idx = _index([_node("sa-district-z", "adm3", "sa-city-b", "حي زاي",
                        active=False, former_parent_id="sa-city-a")])
    with pytest.raises(LocationError, match="location_inactive"):
        resolve_location(idx, "SA", city_id="sa-city-a",
                         district_id="sa-district-z")


def test_inactive_former_city_forgiven_but_not_inactive_wrong_city():
    nodes = [dict(n) for n in IDX.nodes]
    for n in nodes:
        if n["_id"] in ("sa-city-a", "sa-city-c"):
            n["active"] = False
    idx = LocationIndex(nodes)
    snap = resolve_location(idx, "SA", city_id="sa-city-a",
                            district_id="sa-district-d")
    assert snap["city_id"] == "sa-city-b"
    with pytest.raises(LocationError, match="location_inactive"):
        resolve_location(idx, "SA", city_id="sa-city-c",
                         district_id="sa-district-d")


def test_stale_leaf_chain_accepted():
    # EG-style village leaf under its former district.
    snap = resolve_location(IDX, "SA", city_id="sa-city-b",
                            district_id="sa-district-x",
                            location_id="sa-village-v")
    assert snap["district_id"] == "sa-village-v"
    assert snap["location_path_ids"][-2:] == ["sa-district-d",
                                              "sa-village-v"]


def test_stale_city_with_leaf_only_accepted():
    snap = resolve_location(IDX, "SA", city_id="sa-city-a",
                            location_id="sa-district-d")
    assert snap["city_id"] == "sa-city-b"
    assert snap["district_id"] == "sa-district-d"


def test_legacy_name_chain_under_old_city():
    snap = resolve_location(IDX, "SA", city="مدينة ألف",
                            district="حي دال")
    assert snap["city_id"] == "sa-city-b"
    assert snap["district_id"] == "sa-district-d"


def test_legacy_name_chain_wrong_city_rejected():
    with pytest.raises(LocationError, match="district_not_in_city"):
        resolve_location(IDX, "SA", city="مدينة جيم", district="حي دال")


def test_filter_on_old_city_includes_reparented_subtree():
    clause = location_filter_clause(IDX, "SA", city_id="sa-city-a")
    ids = clause["$or"][0]["location_path_ids"]["$in"]
    assert "sa-district-d" in ids
    assert "sa-village-v" in ids  # current descendants ride along
    # New city filter already contains the district id (unmigrated
    # listings carry it in their stored path).
    clause_b = location_filter_clause(IDX, "SA", city_id="sa-city-b")
    assert "sa-district-d" in \
        clause_b["$or"][0]["location_path_ids"]["$in"]
    # An unrelated city must not widen.
    clause_c = location_filter_clause(IDX, "SA", city_id="sa-city-c")
    assert "sa-district-d" not in \
        clause_c["$or"][0]["location_path_ids"]["$in"]


# --- former grandparent: two-slot move (EG village changing both its
# rural unit adm3 and its markaz adm2, e.g. قرى مركز المنشأة ->
# قرى مركز العسيرات). Stale chains naming the old markaz and/or the
# old unit must normalize; each slot is excused independently and a
# wrong slot still mismatches.

def _eg_index(extra=()):
    nodes = [
        _node("eg-gov", "adm1", None, "محافظة", country="EG"),
        _node("eg-old-markaz", "adm2", "eg-gov", "المركز القديم",
              country="EG"),
        _node("eg-new-markaz", "adm2", "eg-gov", "المركز الجديد",
              country="EG"),
        _node("eg-wrong-markaz", "adm2", "eg-gov", "مركز آخر",
              country="EG"),
        _node("eg-old-unit", "adm3", "eg-old-markaz",
              "قرى المركز القديم", country="EG"),
        _node("eg-new-unit", "adm3", "eg-new-markaz",
              "قرى المركز الجديد", country="EG"),
        _node("eg-wrong-unit", "adm3", "eg-wrong-markaz",
              "قرى مركز آخر", country="EG"),
        _node("eg-village", "city", "eg-new-unit", "قرية منقولة",
              country="EG", former_parent_id="eg-old-unit",
              former_grandparent_id="eg-old-markaz"),
        # Grandparent-only move: parent unit unchanged, markaz changed.
        _node("eg-village-gp", "city", "eg-new-unit", "قرية جد فقط",
              country="EG", former_grandparent_id="eg-old-markaz"),
        _node("kw-markaz", "adm2", None, "مركز كويتي", country="KW"),
    ]
    nodes.extend(extra)
    return LocationIndex(nodes)


EG = _eg_index()
EG_NEW_PATH = ["eg-gov", "eg-new-markaz", "eg-new-unit", "eg-village"]


def test_two_slot_stale_chain_accepted_and_normalized():
    snap = resolve_location(EG, "EG", region_id="eg-gov",
                            city_id="eg-old-markaz",
                            district_id="eg-old-unit",
                            location_id="eg-village")
    assert snap["location_path_ids"] == EG_NEW_PATH
    assert snap["city_id"] == "eg-new-markaz"
    assert snap["district_id"] == "eg-village"


def test_stale_markaz_only_with_village_district_accepted():
    # The exact pre-fix failure: adm2 slot stale, village in adm3 slot.
    snap = resolve_location(EG, "EG", city_id="eg-old-markaz",
                            district_id="eg-village")
    assert snap["location_path_ids"] == EG_NEW_PATH


def test_mixed_stale_and_new_slots_accepted():
    for city_id, district_id in (("eg-old-markaz", "eg-new-unit"),
                                 ("eg-new-markaz", "eg-old-unit")):
        snap = resolve_location(EG, "EG", city_id=city_id,
                                district_id=district_id,
                                location_id="eg-village")
        assert snap["location_path_ids"] == EG_NEW_PATH


def test_new_chain_unchanged_after_two_slot_move():
    snap = resolve_location(EG, "EG", region_id="eg-gov",
                            city_id="eg-new-markaz",
                            district_id="eg-new-unit",
                            location_id="eg-village")
    assert snap["location_path_ids"] == EG_NEW_PATH


def test_wrong_markaz_still_rejected_after_two_slot_move():
    with pytest.raises(LocationError, match="location_parent_mismatch"):
        resolve_location(EG, "EG", city_id="eg-wrong-markaz",
                         district_id="eg-village")
    with pytest.raises(LocationError, match="location_parent_mismatch"):
        resolve_location(EG, "EG", city_id="eg-wrong-markaz",
                         district_id="eg-old-unit",
                         location_id="eg-village")


def test_stale_grandparent_does_not_excuse_wrong_unit():
    # Each slot excused independently: old markaz is fine, but a unit
    # that was never the village's parent still mismatches.
    with pytest.raises(LocationError, match="location_parent_mismatch"):
        resolve_location(EG, "EG", city_id="eg-old-markaz",
                         district_id="eg-wrong-unit",
                         location_id="eg-village")


def test_grandparent_only_move_excuses_markaz_slot():
    snap = resolve_location(EG, "EG", city_id="eg-old-markaz",
                            district_id="eg-village-gp")
    assert snap["city_id"] == "eg-new-markaz"
    assert snap["district_id"] == "eg-village-gp"
    with pytest.raises(LocationError, match="location_parent_mismatch"):
        resolve_location(EG, "EG", city_id="eg-wrong-markaz",
                         district_id="eg-village-gp")


def test_former_grandparent_validation_guards():
    idx = _eg_index([
        _node("eg-v-cross", "city", "eg-new-unit", "قرية عابرة",
              country="EG", former_grandparent_id="kw-markaz"),
        _node("eg-v-dangling", "city", "eg-new-unit", "قرية معلقة",
              country="EG", former_grandparent_id="eg-ghost"),
        _node("eg-v-wrong-level", "city", "eg-new-unit", "قرية مستوى",
              country="EG", former_grandparent_id="eg-gov"),
        _node("eg-v-current", "city", "eg-new-unit", "قرية حالية",
              country="EG", former_grandparent_id="eg-new-markaz"),
        _node("eg-v-parent-level", "city", "eg-new-unit", "قرية أب",
              country="EG", former_grandparent_id="eg-old-unit"),
    ])
    for nid in ("eg-v-cross", "eg-v-dangling", "eg-v-wrong-level",
                "eg-v-current", "eg-v-parent-level"):
        assert idx.former_grandparent(idx.get(nid)) is None, nid
    # Cross-country former grandparent in data never excuses, and the
    # supplied cross-country id itself is a country mismatch first.
    with pytest.raises(LocationError, match="location_country_mismatch"):
        resolve_location(idx, "EG", city_id="kw-markaz",
                         district_id="eg-v-cross")
    # Current-grandparent link is a no-op, not an excuse for the old.
    with pytest.raises(LocationError, match="location_parent_mismatch"):
        resolve_location(idx, "EG", city_id="eg-old-markaz",
                         district_id="eg-v-current")


def test_former_excuse_is_bounded_no_recursive_walk():
    # The village records only its former parent unit; that unit's own
    # former parent must NOT excuse a chain naming it as the markaz —
    # the excuse never walks other nodes' former links.
    nodes = [dict(n) for n in EG.nodes]
    for n in nodes:
        if n["_id"] == "eg-old-unit":
            n["former_parent_id"] = "eg-wrong-markaz"
        if n["_id"] == "eg-village":
            del n["former_grandparent_id"]
    idx = LocationIndex(nodes)
    with pytest.raises(LocationError, match="location_parent_mismatch"):
        resolve_location(idx, "EG", city_id="eg-wrong-markaz",
                         district_id="eg-village")
    # The recorded former parent slot still excuses on its own.
    snap = resolve_location(idx, "EG", city_id="eg-new-markaz",
                            district_id="eg-old-unit",
                            location_id="eg-village")
    assert snap["location_path_ids"] == EG_NEW_PATH


def test_legacy_name_chain_under_old_markaz_two_slot():
    snap = resolve_location(EG, "EG", city="المركز القديم",
                            district="قرية منقولة")
    assert snap["city_id"] == "eg-new-markaz"
    assert snap["district_id"] == "eg-village"
    with pytest.raises(LocationError, match="district_not_in_city"):
        resolve_location(EG, "EG", city="مركز آخر",
                         district="قرية منقولة")


def test_filter_old_markaz_and_old_unit_include_moved_village():
    for kwargs in ({"city_id": "eg-old-markaz"},
                   {"district_id": "eg-old-unit"},
                   {"city_id": "eg-new-markaz"},
                   {"district_id": "eg-new-unit"}):
        clause = location_filter_clause(EG, "EG", **kwargs)
        assert "eg-village" in \
            clause["$or"][0]["location_path_ids"]["$in"], kwargs
    clause = location_filter_clause(EG, "EG", city_id="eg-wrong-markaz")
    assert "eg-village" not in \
        clause["$or"][0]["location_path_ids"]["$in"]
