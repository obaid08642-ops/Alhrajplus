"""Post-90 legacy route retirement (audit item 2أ-1).

Pre-launch there are no old clients, so routes with no web/mobile
caller and no internal caller were removed outright (404), not kept
as 410 stubs: legacy geo autocomplete (superseded by /api/locations),
meta brand lists (superseded by /api/meta/catalog/{name}), the
draft-listing snapshot (superseded by listing-drafts), legacy
GET /api/search (clients use /listings + suggest/trending), the
GET /api/stories alias (clients use /listings/stories), and the
duplicate POST /api/ai/price-suggest (posting UI uses
/listings/suggest-price).

Successor routes must stay registered, and the wiring allowlist must
not regain the retired entries.
"""
from conftest import all_routes
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import server

RETIRED = [
    ("GET", "/api/geo/cities"),
    ("GET", "/api/geo/districts"),
    ("GET", "/api/geo/search"),
    ("GET", "/api/meta/car-brands"),
    ("GET", "/api/meta/phone-brands"),
    ("GET", "/api/search"),
    ("GET", "/api/stories"),
    ("POST", "/api/ai/price-suggest"),
    ("POST", "/api/users/me/draft-listing"),
    ("DELETE", "/api/users/me/draft-listing"),
]

# The routes clients actually use instead — retirement must not
# break these (route registration; DB-backed behaviour is covered
# by their own suites).
SUCCESSORS = [
    ("GET", "/api/locations/children"),
    ("GET", "/api/locations/detect-country"),
    ("GET", "/api/geo/detect-country"),
    ("GET", "/api/geo/reverse"),
    ("GET", "/api/meta/catalog/{name}"),
    ("GET", "/api/meta/car-models"),
    ("GET", "/api/meta/phone-models"),
    ("GET", "/api/listings"),
    ("GET", "/api/listings/stories"),
    ("POST", "/api/listings/suggest-price"),
    ("GET", "/api/users/me/listing-drafts"),
    ("POST", "/api/users/me/listing-drafts"),
    ("GET", "/api/health"),
]


def _registered():
    routes = set()
    for route in all_routes(server.app):
        for method in getattr(route, "methods", None) or ():
            routes.add((method, route.path))
    return routes


@pytest.mark.parametrize("method,path", RETIRED)
def test_retired_route_not_registered(method, path):
    assert (method, path) not in _registered()


@pytest.mark.parametrize("method,path", SUCCESSORS)
def test_successor_route_still_registered(method, path):
    assert (method, path) in _registered()


@pytest.mark.parametrize("method,path", RETIRED)
def test_retired_route_answers_404(method, path):
    server._RL_BUCKETS.clear()
    client = TestClient(server.app, raise_server_exceptions=False)
    resp = client.request(method, path, json={})
    assert resp.status_code == 404, (method, path, resp.status_code)


def test_health_smoke_still_ok():
    server._RL_BUCKETS.clear()
    client = TestClient(server.app, raise_server_exceptions=False)
    assert client.get("/api/health").status_code == 200


def test_allowlist_has_no_retired_entries():
    allowlist = (Path(__file__).resolve().parents[2]
                 / "tools" / "wiring_allowlist.json")
    routes = json.loads(allowlist.read_text())["routes"]
    for method, path in RETIRED:
        assert f"{method} {path}" not in routes
    # Ratchet: 77 before retirement, 67 after. +3 deliberate,
    # justified pre-existing non-client surfaces allowlisted in
    # the same integration pass (legacy Cloudinary signature for
    # old app versions, media storage status diagnostics, cron
    # counters hook) = 70. Shrinking is fine; regrowing past 70
    # needs another deliberate, justified entry.
    assert len(routes) <= 70
