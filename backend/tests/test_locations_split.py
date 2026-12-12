"""Split seed/overlay files: every locations_data file under the upload
cap, parts merge back losslessly (EG 7186 nodes preserved)."""
import json
import os

import pytest

from locations_core import (LOCATIONS_FILE_MAX_BYTES, SUPPORTED_COUNTRIES,
                            load_overlay, load_seed_file_nodes,
                            render_overlay_parts, render_seed_parts,
                            write_parts)

_HERE = os.path.dirname(__file__)
_LOC = os.path.join(_HERE, "..", "locations_data")


def test_every_locations_file_under_cap():
    for entry in sorted(os.listdir(_LOC)):
        if entry.endswith(".json"):
            size = os.path.getsize(os.path.join(_LOC, entry))
            assert size <= LOCATIONS_FILE_MAX_BYTES, (entry, size)


def test_egypt_nodes_preserved_across_parts():
    nodes = load_seed_file_nodes("EG")
    assert len(nodes) == 7186
    assert len({n["_id"] for n in nodes}) == 7186
    assert all(n["country"] == "EG" for n in nodes)
    base = json.load(open(os.path.join(_LOC, "EG.json"), encoding="utf-8"))
    assert base["parts"][0] == "EG.json" and len(base["parts"]) > 1


def test_all_countries_load_and_overlay_merges():
    for cc in SUPPORTED_COUNTRIES:
        nodes = load_seed_file_nodes(cc)
        assert nodes and len({n["_id"] for n in nodes}) == len(nodes)
        overlay = load_overlay(cc)
        assert overlay is not None
        assert set(overlay) >= {"add", "update", "deactivate"}


def test_egypt_overlay_counts_preserved():
    overlay = load_overlay("EG")
    assert len(overlay["add"]) == 3594
    assert len(overlay["update"]) == 2588
    assert len(overlay["deactivate"]) == 728


def _big_node(i):
    return {"_id": f"eg-x-{i}", "id": f"eg-x-{i}", "country": "EG",
            "level": "city", "parent_id": None,
            "name_ar": "قرية " + "طويلة " * 40 + str(i),
            "name_en": "Village " + "long " * 40 + str(i)}


def test_synthetic_split_roundtrip(tmp_path):
    nodes = [_big_node(i) for i in range(4000)]
    rendered = render_seed_parts("EG", nodes)
    assert len(rendered) > 1
    assert all(len(t.encode()) <= LOCATIONS_FILE_MAX_BYTES
               for t in rendered.values())
    write_parts(str(tmp_path), "EG", "seed", rendered)
    assert load_seed_file_nodes("EG", str(tmp_path)) == nodes

    overlay = {"country": "EG", "add": nodes[:2000],
               "update": {f"eg-x-{i}": {"lat": 1.0} for i in range(2000)},
               "deactivate": [f"eg-x-{i}" for i in range(2000)]}
    rendered = render_overlay_parts("EG", overlay)
    assert len(rendered) > 1
    write_parts(str(tmp_path), "EG", "overlay", rendered)
    assert load_overlay("EG", str(tmp_path)) == overlay


def test_stale_part_refused(tmp_path):
    write_parts(str(tmp_path), "EG", "seed",
                render_seed_parts("EG", [_big_node(1)]))
    with open(os.path.join(str(tmp_path), "EG_part9.json"), "w") as fh:
        fh.write('{"country":"EG","schema":1,"nodes":[]}')
    with pytest.raises(ValueError, match="stale part"):
        load_seed_file_nodes("EG", str(tmp_path))


def test_manifest_traversal_refused(tmp_path):
    with open(os.path.join(str(tmp_path), "EG.json"), "w") as fh:
        json.dump({"country": "EG", "schema": 1, "nodes": [],
                   "parts": ["EG.json", "../SA.json"]}, fh)
    with pytest.raises(ValueError, match="manifest"):
        load_seed_file_nodes("EG", str(tmp_path))


def test_duplicate_overlay_update_across_parts_refused(tmp_path):
    base = {"parts": ["EG_overlay.json", "EG_overlay_part2.json"],
            "add": [], "update": {"eg-a": {"lat": 1}}, "deactivate": []}
    part2 = {"add": [], "update": {"eg-a": {"lat": 2}}, "deactivate": []}
    json.dump(base, open(os.path.join(str(tmp_path), "EG_overlay.json"), "w"))
    json.dump(part2,
              open(os.path.join(str(tmp_path), "EG_overlay_part2.json"), "w"))
    with pytest.raises(ValueError, match="duplicated"):
        load_overlay("EG", str(tmp_path))


def test_missing_base_with_parts_refused(tmp_path):
    with open(os.path.join(str(tmp_path), "EG_part2.json"), "w") as fh:
        fh.write('{"country":"EG","schema":1,"nodes":[]}')
    with pytest.raises(ValueError, match="base EG.json missing"):
        load_seed_file_nodes("EG", str(tmp_path))
    with open(os.path.join(str(tmp_path), "EG_overlay_part2.json"), "w") as fh:
        fh.write('{"add":[],"update":{},"deactivate":[]}')
    with pytest.raises(ValueError, match="base EG_overlay.json missing"):
        load_overlay("EG", str(tmp_path))


def test_write_parts_shrink_removes_stale_and_refuses_empty(tmp_path):
    nodes = [_big_node(i) for i in range(4000)]
    write_parts(str(tmp_path), "EG", "seed", render_seed_parts("EG", nodes))
    assert len(os.listdir(str(tmp_path))) > 1
    write_parts(str(tmp_path), "EG", "seed",
                render_seed_parts("EG", [_big_node(1)]))
    assert os.listdir(str(tmp_path)) == ["EG.json"]
    with pytest.raises(ValueError, match="refused"):
        write_parts(str(tmp_path), "EG", "seed", {})
    assert os.listdir(str(tmp_path)) == ["EG.json"]


def test_overlay_validation(tmp_path):
    json.dump({"country": "SA", "add": [], "update": {}, "deactivate": []},
              open(os.path.join(str(tmp_path), "EG_overlay.json"), "w"))
    with pytest.raises(ValueError, match="country/schema"):
        load_overlay("EG", str(tmp_path))
    json.dump({"add": [], "update": {}, "deactivate": "abc"},
              open(os.path.join(str(tmp_path), "EG_overlay.json"), "w"))
    with pytest.raises(ValueError, match="not a list"):
        load_overlay("EG", str(tmp_path))
