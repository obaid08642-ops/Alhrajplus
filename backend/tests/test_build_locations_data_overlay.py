"""Malformed hand-authored overlay entries must fail with a clear
ValueError from apply_overlay, not TypeError/cryptic crashes or a
silently accepted non-string _id. load_overlay only proves the
add/update/deactivate containers and that add entries carry an _id
key; the entry shapes below pass it unchanged."""
import pytest

import build_locations_data as bld


def _apply(monkeypatch, overlay):
    monkeypatch.setattr(bld, "load_overlay", lambda cc, d: overlay)
    return bld.apply_overlay([{"_id": "eg-cairo", "level": "adm1"}], "EG")


def test_malformed_overlay_entries_raise_value_error(monkeypatch):
    bad = [
        {"add": [{"_id": ["x"]}]},          # unhashable id
        {"add": [{"_id": 5}]},              # numeric id
        {"add": [{"_id": ""}]},             # empty id
        {"update": {"eg-cairo": ["name"]}},  # fields not an object
        {"update": {"eg-cairo": "name"}},
        {"update": {"eg-cairo": 5}},
        {"update": {"eg-cairo": {"_id": "eg-other"}}},  # id rewrite
        {"deactivate": [["eg-cairo"]]},     # unhashable entry
        {"deactivate": [5]},
    ]
    for overlay in bad:
        with pytest.raises(ValueError):
            _apply(monkeypatch, overlay)


def test_valid_overlay_unchanged(monkeypatch):
    overlay = {"add": [{"_id": "eg-giza", "level": "adm1"}],
               "update": {"eg-cairo": {"name_en": "Cairo"}},
               "deactivate": ["eg-giza"]}
    out = _apply(monkeypatch, overlay)
    assert out == [{"_id": "eg-cairo", "level": "adm1",
                    "name_en": "Cairo"},
                   {"_id": "eg-giza", "level": "adm1", "active": False}]


def test_existing_duplicate_and_unknown_still_value_error(monkeypatch):
    for overlay in ({"add": [{"_id": "eg-cairo"}]},
                    {"update": {"eg-nope": {"name_en": "X"}}},
                    {"deactivate": ["eg-nope"]}):
        with pytest.raises(ValueError):
            _apply(monkeypatch, overlay)
