"""Phase 2 scale foundation: middleware cost, category slimming,
async listings cache, migration job gating, tier arithmetic.

No real Redis/Mongo: fake Redis + pure ASGI calls.
"""
import asyncio
import gzip
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")

import scale_foundation as sf  # noqa: E402
import scale_layer as sl  # noqa: E402
import server  # noqa: E402


# ------------------------------------------------------------ middleware
def _run_asgi(app, path="/api/listings", method="GET", headers=(),
              query=b""):
    sent = []

    async def receive():
        return {"type": "http.request", "body": b""}

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "method": method, "path": path,
             "query_string": query, "scheme": "https",
             "headers": list(headers), "client": ("1.2.3.4", 1234)}
    asyncio.run(app(scope, receive, send))
    start = next(m for m in sent
                 if m["type"] == "http.response.start")
    hdrs = {k.decode(): v.decode() for k, v in start["headers"]}
    return start["status"], hdrs


def _downstream(status=200, headers=()):
    async def app(scope, receive, send):
        await send({"type": "http.response.start", "status": status,
                    "headers": list(headers)})
        await send({"type": "http.response.body", "body": b"{}"})
    return app


def test_no_basehttpmiddleware_left():
    src = open(os.path.join(os.path.dirname(__file__), "..",
                            "server.py"), encoding="utf-8").read()
    assert '@app.middleware("http")' not in src
    # Mentions in comments/docstrings are fine; imports/uses are not.
    assert "import BaseHTTPMiddleware" not in src
    assert "(BaseHTTPMiddleware)" not in src


def test_header_policy_private_strips_cdn_and_adds_security():
    app = server._HeaderPolicyMiddleware(_downstream(headers=[
        (b"content-type", b"application/json"),
        (b"cache-control", b"public, s-maxage=120"),
        (b"cdn-cache-control", b"public, s-maxage=120"),
    ]))
    status, hdrs = _run_asgi(app, path="/api/notifications")
    assert status == 200
    assert hdrs["cache-control"] == "private, no-store"
    assert "cdn-cache-control" not in hdrs
    assert hdrs["content-type"] == "application/json; charset=utf-8"
    assert hdrs["x-content-type-options"] == "nosniff"
    assert "strict-transport-security" in hdrs


def test_header_policy_cdn_split_anonymous_only():
    downstream = _downstream(headers=[
        (b"content-type", b"application/json; charset=utf-8"),
        (b"cache-control",
         b"public, s-maxage=120, stale-while-revalidate=300"),
    ])
    app = server._HeaderPolicyMiddleware(downstream)
    _s, hdrs = _run_asgi(app, path="/api/listings")
    assert "cdn-cache-control" in hdrs
    assert "s-maxage=60" in hdrs["cache-control"]  # edge mirror, kind cap
    _s, hdrs = _run_asgi(
        app, path="/api/listings",
        headers=[(b"authorization", b"Bearer x")])
    assert "cdn-cache-control" not in hdrs


def test_header_policy_seo_301_and_sensitive_auth():
    app = server._HeaderPolicyMiddleware(_downstream())
    status, hdrs = _run_asgi(app, path="/category/cars/",
                             query=b"country_code=SA")
    assert status == 301
    assert hdrs["location"] == "/category/cars?country_code=SA"
    _s, hdrs = _run_asgi(app, path="/api/auth/login", method="POST")
    assert hdrs["cache-control"] == "private, no-store"


def test_csrf_asgi_cookie_origin():
    app = server._CsrfOriginMiddleware(_downstream())
    status, _h = _run_asgi(
        app, path="/api/listings", method="POST",
        headers=[(b"cookie", b"access_token=abc"),
                 (b"origin", b"https://evil.example"),
                 (b"host", b"www.shaary.net")])
    assert status == 403
    # Bearer-only (no cookie) unaffected; lookalike cookie name too.
    status, _h = _run_asgi(
        app, path="/api/listings", method="POST",
        headers=[(b"cookie", b"xaccess_token=abc"),
                 (b"origin", b"https://evil.example")])
    assert status == 200


def test_rate_limit_asgi_headers_and_413():
    server._RL_BUCKETS.clear()
    app = server._RateLimitMiddleware(_downstream())
    status, hdrs = _run_asgi(app, path="/api/listings")
    assert status == 200
    assert "x-ratelimit-limit" in hdrs
    status, _h = _run_asgi(
        app, path="/api/listings", method="POST",
        headers=[(b"content-length", b"20000000")])
    assert status == 413


# ------------------------------------------------------------ categories
def test_category_summary_slimming():
    from i18n_data import localize_categories
    from seed_data import CATEGORIES
    loc = localize_categories(CATEGORIES, "ar", "SA")
    summary = server._slim_categories(loc, "summary")
    assert len(summary) == len(loc)
    for cat in summary:
        assert "fields" not in cat and "labels" not in cat
        assert cat["key"] and cat["name"]
        for sub in cat["subcategories"]:
            assert "labels" not in sub
    full_raw = json.dumps(loc, ensure_ascii=False).encode()
    slim_raw = json.dumps(summary, ensure_ascii=False).encode()
    # Measured 747KB -> 32KB raw; assert an order of magnitude so
    # taxonomy growth cannot silently re-bloat the home payload.
    assert len(slim_raw) < len(full_raw) / 10
    assert len(gzip.compress(slim_raw, 6)) < \
        len(gzip.compress(full_raw, 6)) / 10
    one = server._slim_categories(loc, "full", "cars")
    assert len(one) == 1 and one[0]["fields"]
    assert server._slim_categories(loc, "full", "nope") is None


# ------------------------------------------------------------ cache
def test_cache_scope_country_isolation():
    assert server._cache_scope(
        "/api/listings?country_code=EG") == "listings:EG"
    assert server._cache_scope("/api/listings") == "listings:SA"
    assert server._cache_scope(
        "/api/listings?country_code=sa") == "listings:SA"


def test_async_cache_local_generation_bump():
    cache = sl.AsyncCache(sl.ScaleConfig(redis_url=""))

    async def run():
        await cache.set("listings:SA", "k", {"v": 1})
        assert await cache.get("listings:SA", "k") == {"v": 1}
        cache.invalidate_scope_local("listings:SA")
        # Old generation unreachable immediately, synchronously.
        assert await cache.get("listings:SA", "k") is None
        await cache.set("listings:EG", "k", {"v": 2})
        cache.invalidate_scope_local("listings:SA")
        assert await cache.get("listings:EG", "k") == {"v": 2}
    asyncio.run(run())


def test_shared_redis_holder_single_pool():
    assert sl.get_cache()._redis is sl.get_rate_limiter()._redis
    assert sl.get_cache()._redis is sl.get_queue()._redis
    assert sl.redis_status() in ("missing", "on", "fallback")


# ------------------------------------------------------------ migration
def test_migration_mode_and_tier_gating(monkeypatch):
    monkeypatch.setenv("MIGRATION_MODE", "job")
    assert server._migration_mode() == "job"
    monkeypatch.setenv("MIGRATION_MODE", "bogus")
    assert server._migration_mode() == "inline"
    for name in ("growth", "large"):
        tier = sf.TIERS[name]
        assert tier.api.env["MIGRATION_MODE"] == "job"
        assert tier.ws.env["MIGRATION_MODE"] == "job"
        assert tier.worker.env["MIGRATION_MODE"] == "job"
        result = sf.validate_tier(tier)
        assert result["errors"] == []
        assert result["redis_connections_at_ceiling"] < 8000
    findings = sf.audit_stateless({
        "APP_ENV": "production", "K_SERVICE": "api",
        "REDIS_URL": "rediss://example", "SCALE_TIER": "growth",
        "JOB_QUEUE_MODE": "redis", "WS_SEPARATED": "1",
        "MONGO_READ_PREFERENCE": "secondaryPreferred",
        "SERVICE_ROLE": "api"})
    assert "migrations-inline-at-tier" in {
        f["code"] for f in findings}
