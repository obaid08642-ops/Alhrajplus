"""Smoke round 12 slice C: public/internal families.

Country isolation (ads/discovery/meta/OG), secret/raw leaks
(debug/metrics path echo/theme whitelist/feed scrub), SSRF-adjacent
ICE validation, rate/abuse (ad click fraud, push test, rl kinds),
authz-adjacent cache poisoning (no-store on private/internal
responses), MCP schema enforcement, cron/indexnow abuse.
"""
import asyncio
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import server


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, *a, **k):
        return self

    def limit(self, n):
        self.rows = self.rows[:n]
        return self

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows]

    def __aiter__(self):
        async def gen():
            for r in self.rows:
                yield dict(r)
        return gen()


class _Coll:
    def __init__(self, rows=None):
        self.rows = rows or []
        self.queries = []
        self.updates = []

    def find(self, query=None, projection=None):
        self.queries.append(query)
        return _Cursor(self.rows)

    async def find_one(self, query=None, projection=None, **kw):
        self.queries.append(query)
        return dict(self.rows[0]) if self.rows else None

    async def update_one(self, query, update, **kw):
        self.updates.append((query, update))
        matched = 1 if any(
            all(r.get(k) == v for k, v in query.items())
            for r in self.rows) else 0
        return SimpleNamespace(matched_count=matched,
                               modified_count=matched,
                               deleted_count=matched)

    async def delete_one(self, query):
        self.updates.append((query, None))
        return SimpleNamespace(deleted_count=1)

    async def count_documents(self, query):
        return len(self.rows)

    async def distinct(self, field):
        return []


def _listing(**over):
    base = {
        "id": "l1", "slug": "listing-1", "title": "كامري",
        "description": "وصف", "category": "cars", "price": 50000,
        "currency": "ر.س", "currency_code": "SAR", "city": "الرياض",
        "country_code": "SA", "status": "active",
        "images": ["https://img.example/1.jpg",
                   "data:text/html;base64,PHNjcmlwdD4=",
                   "javascript:alert(1)"],
        "custom_fields": {"brand": "Toyota", "mobile": "0500000000",
                          "reserve_price": 40000,
                          "internal_note": "x"},
        "created_at": "2026-12-01T00:00:00+00:00",
        "updated_at": "2026-12-09T00:00:00+00:00",
        "contact_phone": "0500000000", "user_id": "u1",
    }
    base.update(over)
    return base


def _client(monkeypatch, **colls):
    monkeypatch.setattr(server, "db", SimpleNamespace(**colls))
    server._RL_BUCKETS.clear()
    server._AD_EVENT_SEEN.clear()
    server._PUSH_TEST_LAST.clear()
    return TestClient(server.app, raise_server_exceptions=False)


def _auth(monkeypatch, user=None):
    user = user or {"id": "u1", "role": "user", "country_code": "SA",
                    "notification_prefs": {"messages": False}}

    async def fake_user(request=None):
        return user

    async def fake_admin(u=None):
        return {**user, "role": "admin"}

    orig = server.get_current_user
    monkeypatch.setattr(server, "get_current_user", fake_user)
    monkeypatch.setattr(server, "require_admin", fake_admin)
    server.app.dependency_overrides[orig] = lambda: user
    return user


@pytest.fixture(autouse=True)
def _clear_overrides():
    yield
    server.app.dependency_overrides.clear()


# ---- rate-limit mapping -------------------------------------------------
def test_rl_kinds_cover_slice_c_families():
    assert server._rl_kind("/api/ads/x/click", "POST") == "ads_event"
    assert server._rl_kind("/api/ads/x/impression", "POST") == "ads_event"
    assert server._rl_kind("/api/ads") == "ads"
    assert server._rl_kind("/api/push/test", "POST") == "push_test"
    assert server._rl_kind("/api/push/preferences", "PUT") == "push_write"
    assert server._rl_kind("/api/push/unregister", "DELETE") == "push_write"
    assert server._rl_kind("/api/voice/ice-servers") == "voice"
    assert server._rl_kind("/api/og/listing/l1") == "og"
    assert server._rl_kind("/api/cron/monitoring", "POST") == "cron"
    assert server._rl_kind("/api/debug/db-check") == "internal"
    assert server._rl_kind("/api/_metrics") == "internal"
    assert server._rl_kind("/api/seo/indexnow/key") == "internal"
    assert server._rl_kind("/api/meta/categories") == "meta"
    assert server._rl_kind("/.well-known/api-catalog") == "meta"
    assert server._rl_kind("/openapi.json") == "meta"


def test_metric_path_collapses_secret_segments():
    key = "a" * 32
    assert server._metric_path(f"/{key}.txt") == "/{id}.txt"
    assert key not in server._metric_path(f"/api/x/{key}")
    assert server._metric_path("/api/meta/categories") == \
        "/api/meta/categories"


# ---- health -------------------------------------------------------------
def test_health_no_store_and_cached_ping(monkeypatch):
    calls = {"n": 0}

    class _Admin:
        async def command(self, *a):
            calls["n"] += 1
            return {"ok": 1}

    monkeypatch.setattr(server, "client", SimpleNamespace(admin=_Admin()))
    server._HEALTH_PING_CACHE.update({"at": 0.0, "ok": False})
    client = _client(monkeypatch)
    for _ in range(3):
        r = client.get("/api/health")
        assert r.status_code == 200
        assert r.headers["cache-control"] == "no-store"
        assert r.json()["db"] == "connected"
    assert calls["n"] == 1  # flood shares one ping per 5s window
    assert client.get("/health").headers["cache-control"] == "no-store"


# ---- ads ----------------------------------------------------------------
def _ads_coll():
    return _Coll([
        {"id": "ad-sa", "title": "SA", "placement": "home",
         "country_code": "SA", "active": True, "clicks": 99,
         "impressions": 100, "image_url": "https://x/y.png"},
        {"id": "ad-eg", "title": "EG", "placement": "home",
         "country_code": "EG", "active": True, "clicks": 1},
        {"id": "ad-global", "title": "G", "placement": "home",
         "country_code": None, "active": True},
        {"id": "ad-off", "title": "OFF", "placement": "home",
         "country_code": "SA", "active": False},
    ])


def test_ads_country_isolation_and_whitelist(monkeypatch):
    ads = _ads_coll()
    # Emulate Mongo matching for the country $or + active.
    orig_find = ads.find

    def find(query=None, projection=None):
        ads.queries.append(query)
        ccs = {c["country_code"] for c in query["$or"]}
        rows = [r for r in ads.rows if r["active"]
                and r.get("country_code") in ccs]
        return _Cursor(rows)
    ads.find = find
    client = _client(monkeypatch, ads=ads)
    r = client.get("/api/ads")  # absent -> default market, not all
    assert {a["id"] for a in r.json()} == {"ad-sa", "ad-global"}
    assert all("clicks" not in a and "impressions" not in a
               for a in r.json())
    r = client.get("/api/ads", params={"country_code": "eg"})
    assert {a["id"] for a in r.json()} == {"ad-eg", "ad-global"}
    r = client.get("/api/ads", params={"country_code": "XX"})
    assert r.status_code == 400


def test_ad_click_fraud_dedupe_and_active_only(monkeypatch):
    ads = _ads_coll()
    client = _client(monkeypatch, ads=ads)
    r1 = client.post("/api/ads/ad-sa/click")
    r2 = client.post("/api/ads/ad-sa/click")
    assert r1.json() == {"ok": True, "counted": True}
    assert r2.json() == {"ok": True, "counted": False}  # same IP window
    assert len(ads.updates) == 1
    assert ads.updates[0][0] == {"id": "ad-sa", "active": True}
    # Inactive / nonexistent: no count, no existence oracle.
    r3 = client.post("/api/ads/ad-off/click")
    r4 = client.post("/api/ads/nope/click")
    assert r3.json()["counted"] is False
    assert r4.json()["counted"] is False


# ---- discovery / agent --------------------------------------------------
def test_discovery_strict_country_lang_category_cursor(monkeypatch):
    listings = _Coll([_listing()])
    client = _client(monkeypatch, listings=listings)
    assert client.get("/api/discovery/listings",
                      params={"country_code": "XX"}).status_code == 400
    assert client.get("/api/discovery/listings",
                      params={"lang": "xx"}).status_code == 400
    assert client.get("/api/discovery/listings",
                      params={"category": "nope-nope"}).status_code == 400
    assert client.get("/api/discovery/listings",
                      params={"cursor": "junk"}).status_code == 400
    r = client.get("/api/discovery/listings",
                   params={"country_code": "EG"})
    assert r.status_code == 200
    assert r.json()["country_code"] == "EG"
    item = r.json()["items"][0]
    assert item["images"] == ["https://img.example/1.jpg"]
    assert "mobile" not in item["custom_fields"]
    assert "reserve_price" not in item["custom_fields"]
    assert "internal_note" not in item["custom_fields"]
    assert "contact_phone" not in item and "user_id" not in item


def test_agent_search_scrubs_feed_and_caps_price(monkeypatch):
    listings = _Coll([_listing()])
    client = _client(monkeypatch, listings=listings)
    r = client.get("/api/agent/search", params={"country_code": "SA"})
    assert r.status_code == 200
    item = r.json()["items"][0]
    assert item["images"] == ["https://img.example/1.jpg"]
    assert "mobile" not in item["custom_fields"]
    assert client.get("/api/agent/search",
                      params={"min_price": "inf"}).status_code == 422


# ---- meta ---------------------------------------------------------------
def test_meta_strict_country_and_theme_whitelist(monkeypatch):
    settings = _Coll([{"_key": "theme", "value": {
        "primary_color": "#123456", "evil_key": "secret",
        "logo_text": {"nested": "x"}}}])
    client = _client(monkeypatch, settings=settings)
    assert client.get("/api/meta/categories",
                      params={"country_code": "XX"}).status_code == 400
    assert client.get("/api/meta/catalog/cars",
                      params={"country_code": "XX"}).status_code == 400
    assert client.get("/api/meta/lifecycle",
                      params={"country_code": "XX"}).status_code == 400
    r = client.get("/api/meta/theme")
    assert r.json()["primary_color"] == "#123456"
    assert "evil_key" not in r.json()
    assert isinstance(r.json()["logo_text"], str)
    assert client.get("/api/meta/car-models",
                      params={"brand": "x" * 81}).status_code == 422


# ---- push / voice -------------------------------------------------------
def test_push_test_cooldown_and_no_store(monkeypatch):
    _auth(monkeypatch)
    sent = {"n": 0}

    async def fake_send(*a, **kw):
        sent["n"] += 1
        return {"sent": 1}
    monkeypatch.setattr(server, "_send_push", fake_send)
    client = _client(monkeypatch, users=_Coll(), push_tokens=_Coll())
    r1 = client.post("/api/push/test")
    r2 = client.post("/api/push/test")
    assert r1.status_code == 200 and sent["n"] == 1
    assert r2.status_code == 429 and "retry-after" in r2.headers
    assert "no-store" in r1.headers["cache-control"]
    r = client.get("/api/push/preferences")
    assert r.headers["cache-control"] == "private, no-store"
    assert r.json()["messages"] is False


def test_voice_ice_validation_and_no_store(monkeypatch):
    _auth(monkeypatch)
    monkeypatch.setenv("TURN_ICE_SERVERS_JSON", """[
      {"urls": "turn:turn.example:3478", "username": "u",
       "credential": "c", "extra": "drop"},
      {"urls": "https://169.254.169.254/latest", "credential": "x"},
      {"urls": ["turns:t.example", "javascript:alert(1)"],
       "username": 42}]""")
    client = _client(monkeypatch, call_sessions=_Coll())
    r = client.get("/api/voice/ice-servers")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "private, no-store"
    servers = r.json()["ice_servers"]
    flat = str(servers)
    assert "169.254" not in flat and "javascript" not in flat
    assert "extra" not in flat
    assert r.json()["relay_configured"] is True
    r = client.get("/api/voice/calls/bad%20id!/signals")
    assert r.status_code == 404


# ---- debug / metrics / cron / indexnow ----------------------------------
def test_debug_redacts_secrets_and_no_store(monkeypatch):
    _auth(monkeypatch, {"id": "admin1", "role": "admin"})
    listings = _Coll([_listing(password_hash="hash",
                               search_blob="blob")])
    client = _client(monkeypatch, listings=listings)
    r = client.get("/api/debug/listings-raw")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "private, no-store"
    item = r.json()["items"][0]
    assert item["custom_fields"]["reserve_price"] == "[redacted]"
    assert item["password_hash"] == "[redacted]"
    assert item["search_blob"] == "[redacted]"


def test_cron_monitoring_secret_and_no_store(monkeypatch):
    monkeypatch.setenv("CRON_SECRET", "s3cret-value")

    async def fake_run():
        return {"status": "healthy"}

    async def fake_record(result, notify=True, source=None):
        return result
    monkeypatch.setattr(server, "_run_platform_monitoring", fake_run)
    monkeypatch.setattr(server, "_record_monitoring_result", fake_record)
    client = _client(monkeypatch)
    assert client.post("/api/cron/monitoring").status_code == 403
    # Non-ASCII secret must be 403, not a compare_digest 500.
    r = client.post("/api/cron/monitoring",
                    headers={"X-Cron-Secret": b"s\xe9cret"})
    assert r.status_code == 403
    r = client.post("/api/cron/monitoring",
                    headers={"X-Cron-Secret": "s3cret-value"})
    assert r.status_code == 200
    assert r.headers["cache-control"] == "private, no-store"


def test_indexnow_resubmit_cooldown(monkeypatch):
    _auth(monkeypatch, {"id": "admin1", "role": "admin"})
    outbox = _Coll([{"id": "ev1", "trigger": "admin_resubmit",
                     "created_at": "2999-01-01T00:00:00+00:00"}])
    client = _client(monkeypatch, indexnow_outbox=outbox,
                     listings=_Coll())
    r = client.post("/api/seo/indexnow/resubmit-all")
    assert r.status_code == 429
    assert r.headers["cache-control"] == "private, no-store"


# ---- MCP ----------------------------------------------------------------
def test_mcp_schema_enforcement_and_no_store(monkeypatch):
    listings = _Coll([_listing()])
    client = _client(monkeypatch, listings=listings)

    def call(args, name="search_public_listings", rid=1):
        return client.post("/api/mcp", json={
            "jsonrpc": "2.0", "id": rid, "method": "tools/call",
            "params": {"name": name, "arguments": args}})

    assert call({"query": "كامري", "bogus": 1}).status_code == 400
    assert call({"query": "كامري", "min_price": True}).status_code == 400
    assert call({"query": "كامري", "limit": "5"}).status_code == 400
    assert call({"query": "كامري", "city": "x" * 101}).status_code == 400
    assert call({"query": 42}).status_code == 400
    r = call({"query": "كامري", "country_code": "SA"})
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"
    # Echoed id must be a bounded scalar; jsonrpc marker required.
    assert call({"query": "كامري"}, rid={"x": 1}).status_code == 400
    r = client.post("/api/mcp", json={"id": 1, "method": "tools/list"})
    assert r.status_code == 400
    r = client.post("/api/mcp", json={
        "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}})
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"


def test_og_unsupported_country_is_miss(monkeypatch):
    async def fake_find(ref):
        return _listing()
    monkeypatch.setattr(server, "_find_active_listing_for_seo", fake_find)
    client = _client(monkeypatch)
    assert client.get("/api/og/listing/l1",
                      params={"country_code": "XX"}).status_code == 404
    assert client.get("/api/og/listing/l1",
                      params={"country_code": "EG"}).status_code == 404
    r = client.get("/api/og/listing/l1", params={"country_code": "SA"})
    assert r.status_code == 200
    assert client.get("/api/og/listing/" + "x" * 161).status_code == 404
