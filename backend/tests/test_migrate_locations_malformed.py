"""Malformed-input guards for migrate_locations (legacy/hostile rows)."""
import asyncio
import os
import sys
import types

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

# Stub locations_core: these tests cover migrate_locations' own
# shape guards, not the canonical tree/resolver.
_core = types.ModuleType("locations_core")
_core.SUPPORTED_COUNTRIES = ("SA", "AE", "KW", "QA", "BH", "OM", "EG")
_core.LocationError = type("LocationError", (ValueError,), {})
_core.LocationIndex = object


async def _load_index(db, country):
    if country not in _core.SUPPORTED_COUNTRIES:
        raise ValueError("unsupported_country")
    return object()


def _resolve(index, country, city=None, district=None):
    if city == "Riyadh":
        return {
            "region_id": "sa-r", "city_id": "sa-riyadh",
            "district_id": None, "location_id": "sa-riyadh",
            "location_path_ids": ["sa-r", "sa-riyadh"],
            "location_path": "R", "region": "R", "city": "Riyadh",
            "district": None,
        }
    raise _core.LocationError("city_not_found")


_core.load_index = _load_index
_core.resolve_location = _resolve
# Deliberately NOT installed into sys.modules: a stub locations_core
# collected before the real module breaks every later import of it.
# The autouse fixture below pins the fakes on migrate_locations only.

import migrate_locations as m  # noqa: E402

# Pin the fakes on the module itself so the tests hold whether or not
# the real locations_core was already imported by another test file.
# Via monkeypatch, NOT at import time: pinning at collection leaked
# the fake resolver into every later suite (locations_core's real
# migration transform then failed city_not_found in full runs).
@pytest.fixture(autouse=True)
def _pin_fakes(monkeypatch):
    monkeypatch.setattr(m, "resolve_location", _resolve)
    monkeypatch.setattr(m, "load_index", _load_index)
    monkeypatch.setattr(m, "LocationError", _core.LocationError)


def test_transform_malformed_rows():
    assert m.transform_listing("x", None) == (
        {}, "unmapped:malformed_listing")
    assert m.transform_listing(None, None)[1] == (
        "unmapped:malformed_listing")
    # Malformed truthy location_id is repaired, not 'already' forever.
    for bad in (True, 1, ["sa-x"], {"a": 1}, "   "):
        update, status = m.transform_listing(
            {"location_id": bad, "city": "Riyadh"}, None)
        assert status == "mapped", bad
        assert update["location_id"] == "sa-riyadh"
    # A real stored slug still counts as migrated.
    assert m.transform_listing(
        {"location_id": "sa-riyadh", "city": "Riyadh"}, None) == (
        {}, "already")
    # Malformed country is reported, never stringified into a lookup.
    for bad in (["EG"], 123, True, "XX", {"c": "EG"}):
        assert m.transform_listing(
            {"country_code": bad, "city": "Riyadh"}, None) == (
            {}, "unmapped:unsupported_country"), bad
    # Non-string city/district cannot resolve; reported, not crashed.
    assert m.transform_listing({"city": ["Riyadh"]}, None)[1] == (
        "unmapped:city_not_found")
    # Healthy + legacy default country unchanged.
    update, status = m.transform_listing({"city": "Riyadh"}, None)
    assert status == "mapped" and update["city"] == "Riyadh"
    assert m.transform_listing(
        {"country_code": " sa ", "city": "Riyadh"}, None)[1] == "mapped"


class _Cursor:
    def __init__(self, rows):
        self._rows = iter(rows)

    def __aiter__(self):
        return self

    async def __anext__(self):
        try:
            return next(self._rows)
        except StopIteration:
            raise StopAsyncIteration


class _Coll:
    def __init__(self, rows):
        self.rows = rows
        self.writes = []

    def find(self, query, projection=None):
        return _Cursor(self.rows)

    async def update_one(self, filter_doc, update_doc):
        self.writes.append((filter_doc, update_doc))


class _DB:
    def __init__(self, rows):
        self.listings = _Coll(rows)


def test_migrate_survives_bad_rows_and_never_writes_unsafe_id():
    rows = [
        "x",
        {"id": "1", "country_code": ["EG"], "city": "Riyadh"},
        {"city": "Riyadh"},                      # missing id
        {"id": None, "city": "Riyadh"},          # None id
        {"id": True, "city": "Riyadh"},          # bool id
        {"id": "2", "city": "Riyadh"},           # healthy
        {"id": "3", "location_id": "sa-riyadh", "city": "Riyadh"},
    ]
    db = _DB(rows)
    report = asyncio.run(m.migrate(db, apply=True))
    assert report["applied"] is True
    assert report["counts"]["unmapped:malformed_listing"] == 1
    assert report["counts"]["unmapped:unsupported_country"] == 1
    assert report["counts"]["mapped"] == 4
    assert report["counts"]["already"] == 1
    assert report["counts"]["skipped_no_id"] == 3
    # Only the healthy id was written; never {"id": None}.
    assert [w[0] for w in db.listings.writes] == [{"id": "2"}]


def test_migrate_truthy_string_apply_is_dry_run():
    db = _DB([{"id": "1", "city": "Riyadh"}])
    report = asyncio.run(m.migrate(db, apply="false"))
    assert report["applied"] is False
    assert report["counts"] == {"mapped": 1}
    assert db.listings.writes == []
