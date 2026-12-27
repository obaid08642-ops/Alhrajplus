"""GET /api/locations/children explicit-country scope (Smoke15-C parity).

An explicit country is a scope, not a hint: ?country=EG with a Saudi
parent_id must not return Saudi children, and an unsupported explicit
country is a 422 instead of silently falling back to SA roots.
Omitting country still resolves a parent from any market.
"""
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import locations  # noqa: E402
from fastapi import HTTPException, Response  # noqa: E402


def _node(_id, country, parent_id=None):
    return {"_id": _id, "country": country, "level": "adm1",
            "parent_id": parent_id, "names": {}, "name_en": _id,
            "aliases": [], "active": True, "sort": 0}


class _Index:
    seed_fallback = False

    def __init__(self, nodes):
        self.nodes = nodes
        self._by_id = {n["_id"]: n for n in nodes}
        self.children = {}
        for n in nodes:
            if n["parent_id"]:
                self.children.setdefault(n["parent_id"], []).append(n)

    def get(self, _id):
        return self._by_id.get(_id)


_INDEXES = {
    "SA": _Index([_node("sa-riyadh", "SA"),
                  _node("sa-riyadh-city", "SA", "sa-riyadh")]),
    "EG": _Index([_node("eg-cairo", "EG"),
                  _node("eg-cairo-city", "EG", "eg-cairo")]),
}


async def _fake_load_index(db, cc):
    return _INDEXES.get(cc, _Index([]))


def _children(**kw):
    # Restore the real loader afterwards: leaving the fake installed
    # pollutes every later suite that builds the locations router.
    original = locations._load_index
    locations._load_index = _fake_load_index
    locations._cache_clear()
    try:
        router = locations.build_router(db=None)
        endpoint = next(r.endpoint for r in router.routes
                        if getattr(r, "path", "").endswith("/children"))
        defaults = dict(parent_id=None, country=None, level=None, q=None,
                        lang="en", limit=500, include_inactive=False)
        defaults.update(kw)
        return asyncio.run(endpoint(Response(), **defaults))
    finally:
        locations._load_index = original
        locations._cache_clear()


def test_explicit_country_foreign_parent_returns_empty():
    assert _children(country="EG", parent_id="sa-riyadh") == []


def test_unsupported_explicit_country_is_422():
    try:
        _children(country="XX")
    except HTTPException as exc:
        assert exc.status_code == 422
    else:
        raise AssertionError("expected HTTPException 422")


def test_omitted_country_resolves_parent_any_market():
    rows = _children(parent_id="sa-riyadh")
    assert [r["id"] for r in rows] == ["sa-riyadh-city"]


def test_matching_explicit_country_works():
    rows = _children(country="SA", parent_id="sa-riyadh")
    assert [r["id"] for r in rows] == ["sa-riyadh-city"]
    rows = _children(country="eg", parent_id="eg-cairo")
    assert [r["id"] for r in rows] == ["eg-cairo-city"]


def test_unknown_parent_still_empty():
    assert _children(country="EG", parent_id="nope") == []
