"""Smoke round 14 slice B: geo bbox audit.

Focus: cross-border bbox fallback for geo districts (round-13
remainder), country isolation when a bbox spans a border or the
center sits outside the country, coordinate validation
(range/NaN/inf/swapped/partial), limit clamping, private/no-cache on
viewer/IP/GPS-derived answers, exact-coordinate privacy rounding,
banned/blocked seller exclusion on map pins.
"""
import asyncio
import math
import re
import types

import pytest
from fastapi import HTTPException, Response

import locations
import server


def run(coro):
    return asyncio.run(coro)


def raises(code, coro):
    with pytest.raises(HTTPException) as exc:
        run(coro)
    assert exc.value.status_code == code


# ---------------------------------------------------------------- fake db
def _matches(doc, query):
    for key, val in (query or {}).items():
        if key == "$or":
            if not any(_matches(doc, sub) for sub in val):
                return False
            continue
        if key == "$and":
            if not all(_matches(doc, sub) for sub in val):
                return False
            continue
        actual = doc.get(key)
        if isinstance(val, dict):
            for op, target in val.items():
                if op == "$type":
                    types_ok = {"int": int, "long": int, "double": float,
                                "decimal": float, "number": (int, float)}
                    targets = target if isinstance(target, list) else [target]
                    if isinstance(actual, bool) or not any(
                            isinstance(actual, types_ok[t]) for t in targets):
                        return False
                elif op == "$ne" and actual == target:
                    return False
                elif op == "$nin" and actual in target:
                    return False
                elif op == "$in" and actual not in target:
                    return False
                elif op == "$exists" and (key in doc) != bool(target):
                    return False
                elif op == "$not":
                    if re.search(target.pattern, str(actual or ""),
                                 re.IGNORECASE):
                        return False
                elif op == "$regex":
                    if not re.search(target, str(actual or "")):
                        return False
                elif op in ("$gte", "$lte", "$gt", "$lt"):
                    if actual is None or isinstance(actual, bool) \
                            or not isinstance(actual, (int, float)):
                        return False
                    if op == "$gte" and not actual >= target:
                        return False
                    if op == "$lte" and not actual <= target:
                        return False
                    if op == "$gt" and not actual > target:
                        return False
                    if op == "$lt" and not actual < target:
                        return False
            continue
        if actual != val:
            return False
    return True


class _Cursor:
    def __init__(self, rows):
        self.rows = list(rows)

    def sort(self, key, direction=1):
        if isinstance(key, list):
            for k, d in reversed(key):
                self.rows.sort(key=lambda r: str(r.get(k) or ""),
                               reverse=(d == -1))
            return self
        return _Cursor(sorted(self.rows,
                              key=lambda r: str(r.get(key) or ""),
                              reverse=(direction == -1)))

    def limit(self, n):
        return _Cursor(self.rows[:n])

    def skip(self, n):
        return _Cursor(self.rows[n:])

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows[:length]]


class _Coll:
    def __init__(self, rows=()):
        self.rows = list(rows)

    def find(self, query=None, proj=None):
        return _Cursor([r for r in self.rows if _matches(r, query)])

    async def find_one(self, query=None, proj=None, **kw):
        rows = [r for r in self.rows if _matches(r, query)]
        return dict(rows[0]) if rows else None

    async def count_documents(self, query=None):
        return len([r for r in self.rows if _matches(r, query)])


def _listing(id_, cc="SA", lat=24.713612, lng=46.675328, **kw):
    row = {"id": id_, "title": f"listing {id_}", "status": "active",
           "moderation": "approved", "is_demo": False,
           "seller_banned": False, "country_code": cc,
           "lat": lat, "lng": lng, "user_id": f"seller-{id_}",
           "category": "phones", "price": 100, "currency": "ر.س",
           "created_at": "2026-12-01T00:00:00+00:00",
           "expires_at": None, "search_blob": "listing"}
    row.update(kw)
    return row


@pytest.fixture()
def map_db(monkeypatch):
    rows = [
        _listing("sa-riyadh"),
        # Inside a border-spanning bbox but another country.
        _listing("eg-cairo", cc="EG", lat=30.044420, lng=31.235712),
        _listing("sa-banned", seller_banned=True),
        _listing("sa-blocked"),
        _listing("sa-string-coord", lat="24.713612", lng="46.675328"),
        _listing("sa-bool-coord", lat=True, lng=46.6),
        _listing("sa-nan-coord", lat=float("nan"), lng=46.6),
        _listing("sa-far", lat=21.485811, lng=39.192505),
    ]
    fake = types.SimpleNamespace(listings=_Coll(rows))
    monkeypatch.setattr(server, "db", fake)

    async def _no_trust(items):
        return items
    monkeypatch.setattr(server, "_attach_seller_trust", _no_trust)
    return fake


# ---------------------------------------------------------------- map pins
def test_map_bbox_spanning_border_stays_in_country(map_db):
    # Bbox covers both Riyadh and Cairo; country_code=SA pins only SA.
    items = run(server.listings_map(
        country_code="SA", min_lat=20.0, max_lat=32.0,
        min_lng=30.0, max_lng=48.0))
    ids = {i["id"] for i in items}
    assert "sa-riyadh" in ids and "eg-cairo" not in ids
    # Banned seller never appears; coords rounded to ~1km.
    assert "sa-banned" not in ids
    pin = next(i for i in items if i["id"] == "sa-riyadh")
    assert pin["lat"] == 24.71 and pin["lng"] == 46.68


def test_map_blocked_seller_and_corrupt_coords(map_db, monkeypatch):
    async def _blocked(request):
        return ["seller-sa-blocked"]
    monkeypatch.setattr(server, "_viewer_blocked_ids", _blocked)
    resp = Response()
    items = run(server.listings_map(country_code="SA", response=resp))
    ids = {i["id"] for i in items}
    assert "sa-blocked" not in ids
    assert "sa-bool-coord" not in ids
    assert "sa-nan-coord" not in ids
    # Stored string coordinate must not leak exact (rounded or absent).
    for i in items:
        assert i["lat"] != "24.713612"
        assert isinstance(i["lat"], float)
    # Viewer-dependent answer: never shared-cacheable.
    assert resp.headers["cache-control"] == "private, no-cache"


def test_map_bbox_validation_and_country_and_limit(map_db):
    # Half-supplied pair used to widen silently to the whole country.
    raises(422, server.listings_map(country_code="SA", min_lat=24.0))
    raises(422, server.listings_map(country_code="SA", max_lng=47.0))
    # Swapped bounds.
    raises(422, server.listings_map(
        country_code="SA", min_lat=25.0, max_lat=24.0))
    raises(422, server.listings_map(
        country_code="SA", min_lng=47.0, max_lng=46.0))
    # NaN / inf / out of range / bool.
    for bad in (float("nan"), float("inf"), 91.0, -91.0, True):
        raises(422, server.listings_map(
            country_code="SA", min_lat=bad, max_lat=25.0))
    raises(422, server.listings_map(
        country_code="SA", min_lng=46.0, max_lng=181.0))
    # Explicit unsupported country: 422, never SA fallback pins.
    raises(422, server.listings_map(country_code="JO"))
    raises(422, server.listings_map(country_code="XX"))
    # limit=0 clamps to 1 (used to mean 200); huge clamps to 200.
    assert len(run(server.listings_map(country_code="SA", limit=0))) == 1
    assert len(run(server.listings_map(
        country_code="SA", limit=100000))) <= 200
    raises(422, server.listings_map(country_code="SA", limit=True))


def test_public_coord_rounding_string_bool_nan():
    item = {"lat": "24.713612", "lng": 46.675328}
    server._round_public_coords(item)
    assert item == {"lat": 24.71, "lng": 46.68}
    item = {"lat": True, "lng": float("inf")}
    server._round_public_coords(item)
    assert item == {"lat": None, "lng": None}
    item = {"lat": 999.0}
    server._round_public_coords(item)
    assert item == {"lat": None}
    assert server._round_public_coords({"id": "x"}) == {"id": "x"}


# ---------------------------------------------------------------- nearest
def _request(query="smoke14-nearest"):
    return types.SimpleNamespace(
        headers={}, cookies={},
        url=types.SimpleNamespace(path="/api/listings", query=query),
        query_params=types.SimpleNamespace(multi_items=lambda: []))


def test_nearest_sort_validation_and_string_coords(map_db, monkeypatch):
    async def _no_trust(items):
        return items
    monkeypatch.setattr(server, "_attach_seller_trust", _no_trust)
    # Half-supplied / non-finite center: 422, not silent newest order.
    raises(422, server.list_listings(
        _request("n1"), country_code="SA", sort="nearest", lat=24.7))
    raises(422, server.list_listings(
        _request("n2"), country_code="SA", sort="nearest",
        lat=float("nan"), lng=46.6))
    raises(422, server.list_listings(
        _request("n3"), country_code="SA", sort="farthest",
        lat=24.7, lng=999.0))
    # Stored string/bool/NaN coords must not crash the distance sort.
    out = run(server.list_listings(
        _request("n4"), country_code="SA", sort="nearest",
        lat=24.7136, lng=46.6753, limit=20))
    assert out["items"]
    for i in out["items"]:
        assert i.get("lat") is None or isinstance(i["lat"], float)


# ---------------------------------------------------------------- geo fakes
class _FakeResponse:
    def __init__(self, payload, status_code=200):
        self._payload = payload
        self.status_code = status_code

    def json(self):
        return self._payload

    def raise_for_status(self):
        return None


def _fake_httpx(monkeypatch, handler, calls):
    class _Client:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def get(self, url, params=None, headers=None):
            calls.append(("GET", url, params))
            return _FakeResponse(handler("GET", url, params, None))

        async def post(self, url, data=None, headers=None):
            calls.append(("POST", url, data))
            return _FakeResponse(handler("POST", url, None, data))
    monkeypatch.setattr(server.httpx, "AsyncClient", _Client)


@pytest.fixture(autouse=True)
def _clear_geo_cache():
    server._GEO_CACHE.clear()
    yield
    server._GEO_CACHE.clear()


def test_geo_reverse_missing_country_fails_closed_and_rounds(monkeypatch):
    calls = []

    def handler(method, url, params, data):
        return {"address": {"city": "Nowhere", "neighbourhood": "X"},
                "display_name": "Nowhere, Somewhere"}
    _fake_httpx(monkeypatch, handler, calls)
    resp = Response()
    out = run(server.geo_reverse(lat=24.7136123, lng=46.6753281,
                                 lang="ar", response=resp))
    assert out["out_of_area"] is True
    assert out["city"] is None and out["district"] is None
    # Only the ~11m-rounded point went upstream.
    assert calls[0][2]["lat"] == "24.7136"
    assert calls[0][2]["lon"] == "46.6753"
    assert resp.headers["cache-control"] == "private, no-cache"
    raises(422, server.geo_reverse(lat=float("nan"), lng=46.6, lang="ar"))
    raises(422, server.geo_reverse(lat=24.7, lng=float("inf"), lang="ar"))


def test_geo_search_bad_coords_and_names_dropped(monkeypatch):
    calls = []
    payload = [
        {"address": {"city": "Good", "state": "S", "country_code": "eg"},
         "lat": "30.0", "lon": "31.0", "display_name": "Good"},
        {"address": {"city": "Nan", "country_code": "eg"},
         "lat": "nan", "lon": "31.0"},
        {"address": {"city": "Inf", "country_code": "eg"},
         "lat": "30.0", "lon": "inf"},
        {"address": {"city": "Far", "country_code": "eg"},
         "lat": "999", "lon": "31.0"},
        {"address": {"city": {"nested": 1}, "country_code": "eg"},
         "lat": "30.0", "lon": "31.0"},
        "not-a-dict",
    ]
    _fake_httpx(monkeypatch, lambda *a: payload, calls)
    resp = Response()
    out = run(server.geo_search(q="Good", country="EG", response=resp))
    assert [r["name"] for r in out] == ["Good"]
    assert resp.headers["cache-control"] == "public, max-age=3600"


def test_geo_districts_bbox_intersects_country_area(monkeypatch):
    """Round-13 remainder: border-city bbox fallback must not pull the
    neighbouring country's districts."""
    calls = []
    overpass = {}

    def handler(method, url, params, data):
        if method == "POST":
            overpass["q"] = data["data"]
            return {"elements": [
                {"tags": {"name:ar": "حي أ", "name:en": "A",
                          "place": "neighbourhood"},
                 "lat": 31.28, "lon": 34.25},
                # Same name, different spot: both survive.
                {"tags": {"name:ar": "حي أ", "place": "suburb"},
                 "lat": 31.29, "lon": 34.26},
                # Corrupt center: no 0,0 pin.
                {"tags": {"name:ar": "حي ب"}, "center": {}},
                {"tags": "broken", "lat": 31.3, "lon": 34.3},
                "not-a-dict",
            ]}
        if params and params.get("country"):
            # Wrong-country relation first: post-filter must skip it.
            return [
                {"osm_type": "relation", "osm_id": 111,
                 "address": {"country_code": "ps"}},
                {"osm_type": "relation", "osm_id": 222,
                 "address": {"country_code": "eg"}},
            ]
        # City lookup: node (no relation) near the border.
        return [{"osm_type": "node", "osm_id": 333, "lat": "31.28",
                 "lon": "34.25", "address": {"country_code": "eg"}}]

    _fake_httpx(monkeypatch, handler, calls)
    out = run(server.geo_districts(city="Rafah", country="EG", lang="ar",
                                   limit=50))
    assert [r["name"] for r in out] == ["حي أ", "حي أ"]
    assert all(not (r["lat"] == 0 and r["lng"] == 0) for r in out)
    q = overpass["q"]
    # Bbox intersected with the EG country area (222 + 3600000000).
    assert "area(3600000222)->.countryArea" in q
    assert "(area.countryArea)" in q
    assert "31.03,34.0,31.53,34.5" in q


def test_geo_districts_wrong_country_match_never_queries(monkeypatch):
    calls = []

    def handler(method, url, params, data):
        # Upstream ignores countrycodes and returns a foreign city.
        return [{"osm_type": "relation", "osm_id": 999,
                 "lat": "31.9", "lon": "35.9",
                 "address": {"country_code": "jo"}}]
    _fake_httpx(monkeypatch, handler, calls)
    out = run(server.geo_districts(city="Aqaba", country="SA", lang="ar"))
    assert out == []
    assert all(c[0] == "GET" for c in calls)  # no Overpass burn


def test_geo_districts_bbox_fails_closed_without_country_area(monkeypatch):
    calls = []

    def handler(method, url, params, data):
        if params and params.get("country"):
            return []  # country relation unresolvable
        return [{"osm_type": "node", "osm_id": 333, "lat": "31.28",
                 "lon": "34.25", "address": {"country_code": "eg"}}]
    _fake_httpx(monkeypatch, handler, calls)
    out = run(server.geo_districts(city="Rafah", country="EG", lang="ar"))
    assert out == []
    assert all(c[0] == "GET" for c in calls)


def test_geo_cities_country_postfilter_and_rows(monkeypatch):
    calls = []

    def handler(method, url, params, data):
        if method == "POST":
            assert "area(3600000222)" in data["data"]
            return {"elements": [
                {"tags": {"name:ar": "القاهرة", "place": "city"},
                 "center": {"lat": 30.04, "lon": 31.23}},
                {"tags": {"name:ar": "شبح"}, "center": {}},
            ]}
        return [
            {"osm_type": "relation", "osm_id": 111,
             "address": {"country_code": "ly"}},
            {"osm_type": "relation", "osm_id": 222,
             "address": {"country_code": "eg"}},
        ]
    _fake_httpx(monkeypatch, handler, calls)
    resp = Response()
    out = run(server.geo_cities(country="EG", lang="ar", limit=5,
                                response=resp))
    assert [r["name"] for r in out] == ["القاهرة"]
    assert resp.headers["cache-control"] == "public, max-age=3600"
    import inspect
    default = inspect.signature(server.geo_cities).parameters["limit"].default
    assert any(getattr(m, "ge", None) == 1 for m in default.metadata)


def test_geo_detect_country_private_header(monkeypatch):
    resp = Response()
    out = run(server.geo_detect_country(
        types.SimpleNamespace(headers={}, client=None), response=resp))
    assert out["country"] == "SA"
    assert resp.headers["cache-control"] == "private, no-store"


# ---------------------------------------------------------------- locate
def test_locate_validation_distance_cap_and_header(monkeypatch):
    node = {"_id": "sa-riyadh", "country": "SA", "level": "city",
            "kind": "city", "parent_id": None, "name_ar": "الرياض",
            "name_en": "Riyadh", "lat": 24.7136, "lng": 46.6753,
            "active": True}
    corrupt = {"_id": "sa-bad", "country": "SA", "level": "city",
               "kind": "city", "parent_id": None, "name_ar": "x",
               "name_en": "x", "lat": "oops", "lng": None, "active": True}
    foreign = dict(node, _id="eg-cairo", country="EG",
                   lat=30.0444, lng=31.2357)
    index = types.SimpleNamespace(
        nodes=[node, corrupt, foreign],
        ancestors=lambda n: [n])

    async def _load(db, cc):
        return index
    monkeypatch.setattr(locations, "_load_index", _load)
    router = locations.build_router(types.SimpleNamespace())
    locate = next(r.endpoint for r in router.routes
                  if r.path == "/api/locations/locate")

    resp = Response()
    out = run(locate(resp, lat=24.72, lng=46.68, country="SA", lang="ar"))
    assert out["matched_id"] == "sa-riyadh"
    assert resp.headers["cache-control"] == "private, no-store"
    # Across the border / far away: 404 so the client falls back,
    # never a silently wrong in-country city.
    raises(404, locate(Response(), lat=31.95, lng=35.93,
                       country="SA", lang="ar"))
    raises(404, locate(Response(), lat=0.0, lng=0.0,
                       country="SA", lang="ar"))
    # Explicit unsupported country and bad coordinates: 422.
    raises(422, locate(Response(), lat=24.72, lng=46.68,
                       country="JO", lang="ar"))
    raises(422, locate(Response(), lat=float("nan"), lng=46.68,
                       country="SA", lang="ar"))
    raises(422, locate(Response(), lat=999.0, lng=46.68,
                       country="SA", lang="ar"))


def test_haversine_antipode_no_crash():
    d = locations._haversine_km(0.0, 0.0, 0.0, 180.0)
    assert math.isfinite(d) and d > 19000
