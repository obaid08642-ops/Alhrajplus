"""Malformed hand-compiled entries must not crash the whole Egypt parse
or emit phantom ".../None" location rows (fail-closed)."""
import json
import os
import sys
import tempfile

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from master_egypt_parser import parse_master_file  # noqa: E402


def _parse(obj):
    fd, path = tempfile.mkstemp(suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False)
        return parse_master_file(path)
    finally:
        os.unlink(path)


def _gov(cities):
    return {"governorates": [{"id": "cairo", "name_ar": "القاهرة",
                               "name_en": "Cairo", "cities_centers": cities}]}


def test_bare_and_null_entries_skipped_not_crash():
    records, stats = _parse(_gov(["bare", None, 42,
                                  {"id": "nasr", "name_ar": "مدينة نصر",
                                   "name_en": "Nasr City"}]))
    assert stats == {"governorates": 1, "cities": 1, "districts": 0,
                     "villages": 0, "total": 2}
    assert records[1]["name"] == "Nasr City"


def test_non_list_containers_and_numeric_names_do_not_crash():
    records, stats = _parse({"governorates": [
        "bare",
        {"id": "g", "name_ar": 123, "name_en": "Giza",
         "cities_centers": "nope"},
        {"id": "cairo", "name_ar": "القاهرة", "name_en": "Cairo",
         "cities_centers": [{"id": "x", "name_ar": "س", "name_en": "X",
                             "districts_sections": "nope"}]},
    ]})
    assert stats["governorates"] == 1 and stats["cities"] == 1
    assert all(isinstance(r["name"], str) for r in records)


def test_nameless_entries_emit_no_phantom_rows():
    records, stats = _parse(_gov([{}, {"id": "y", "name_ar": "ص",
                                       "name_en": "Y",
                                       "districts_sections": [
                                           42, {"id": "d", "name_ar": "حي",
                                                "name_en": "D",
                                                "areas_villages": [None, {}]}]}]))
    assert stats == {"governorates": 1, "cities": 1, "districts": 1,
                     "villages": 0, "total": 3}
    assert all("None" not in str(r["admin2"]) for r in records)
