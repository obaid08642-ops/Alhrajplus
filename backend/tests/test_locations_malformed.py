"""Malformed stored location rows must fail closed, never crash/stringify."""
import math
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import locations_core as loc  # noqa: E402


def test_name_helpers_reject_containers():
    assert loc.short_name_ar(["الرياض"], "adm2") == ""
    assert loc.strip_admin_prefix({"a": 1}) == ""
    assert loc.slugify(["Cairo"]) == "node"
    assert loc.make_node_id(5, ["x"], "", 123).startswith("-")
    assert loc.short_name_ar("مدينة نصر", "adm3") == "مدينة نصر"
    assert loc.strip_admin_prefix("حي الملقا") == "الملقا"


def test_convert_skips_and_sanitizes_malformed_records():
    nodes = loc.convert_legacy_records([
        "x",
        {"_id": ["a"], "country": "EG", "names": "القاهرة",
         "level": ["adm2"], "parent_id": ["x"]},
        {"_id": 1, "country": "EG", "names": {"ar": 123, "en": "Cairo"}},
    ])
    assert len(nodes) == 2
    assert nodes[0]["legacy_id"] is None and nodes[0]["level"] == "adm2"
    assert nodes[0]["parent_id"] is None and nodes[1]["name_ar"] == ""


def test_convert_drops_nonfinite_coords_and_population():
    (node,) = loc.convert_legacy_records([
        {"_id": 1, "country": "EG", "names": {"ar": "القاهرة"},
         "lat": math.inf, "lng": math.nan, "population": math.inf}])
    assert node["lat"] is None and node["lng"] is None
    assert node["population"] is None
    (ok,) = loc.convert_legacy_records([
        {"_id": 1, "country": "EG", "names": {"ar": "القاهرة"},
         "lat": 30.0, "lng": 31.2, "population": 1000}])
    assert (ok["lat"], ok["lng"], ok["population"]) == (30.0, 31.2, 1000)


def test_index_skips_malformed_nodes_and_aliases():
    idx = loc.LocationIndex([
        "x",
        {"_id": "a", "country": "EG", "parent_id": ["x"],
         "name_ar": "القاهرة", "alias_keys": [["x"]], "aliases": "abc"},
        {"_id": ["b"], "country": "EG", "name_ar": "الجيزة"},
    ])
    assert [n["_id"] for n in idx.nodes] == ["a"]
    assert list(idx.children) == [None]
    assert ("EG", "a") not in idx._alias  # string aliases not char-split


def test_merge_seed_countries_tolerates_malformed_rows():
    nodes = loc.merge_seed_countries(
        [{"_id": "a", "country": "EG", "parent_id": None,
          "name_ar": "x", "sort": math.inf}],
        ["x", {"code": "EG", "cities": ["y",
         {"name_ar": "الجيزة", "districts": [123, "الدقي"]}]}])
    names = [n["name_ar"] for n in nodes]
    assert "الجيزة" in names and "الدقي" in names
    assert all(math.isfinite(n["sort"]) for n in nodes[1:])


def test_geonames_malformed_rows_refused_not_crash_whole_load(tmp_path):
    # fill_coords_geonames loads an operator-supplied GeoNames dump
    # (downloaded, possibly truncated/hand-filtered): one malformed
    # row used to crash load_geonames and lose every fill; a
    # non-numeric geonameid crashed int() in the provenance write
    # after the overlay was already written. Refuse the row only.
    import fill_coords_geonames as fg

    def row(gid="360630", lat="30.06263", lng="31.24967",
            pop="9539673", cc="EG"):
        cols = [gid, "Cairo", "Cairo", "", lat, lng, "P", "PPLC", cc,
                "", "01", "", "", "", pop, "", "", "Africa/Cairo",
                "2024-01-01"]
        assert len(cols) == 19
        return "\t".join(cols)

    bad = [row(lat=""), row(lat="north"), row(lng="east"),
           row(pop="9.5"), row(pop="many"), row(pop="-5"),
           row(gid="abc"), row(lat="nan"), row(lat="inf"),
           row(lat="999"), row(lng="-999")]
    dump = tmp_path / "geonames_EG.txt"
    dump.write_text("\n".join([row()] + bad + [row(cc="SA")]) + "\n",
                    encoding="utf-8")
    rows = fg.load_geonames(str(dump), "EG")
    assert [(r["geonameid"], r["lat"], r["lng"], r["population"])
            for r in rows] == [("360630", 30.06263, 31.24967, 9539673)]
    # Empty population stays the valid GeoNames "unknown" -> 0.
    dump.write_text(row(pop="") + "\n", encoding="utf-8")
    assert fg.load_geonames(str(dump), "EG")[0]["population"] == 0
