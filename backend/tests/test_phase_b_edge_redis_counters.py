"""Phase B: CDN edge policy/purge, Redis cache completeness,
batched light-interaction counters + fleet dedupe.

No real Redis/Cloudflare: fakes cover the commands used, and the
purger transport is injected. Counter apply runs against
mongomock (real bulk_write + pipeline semantics)."""
import asyncio
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")

import counter_batch as cb  # noqa: E402
import edge_cache as edge  # noqa: E402
import scale_layer as sl  # noqa: E402


def run(coro):
    return asyncio.run(coro)


class FakeRedis:
    def __init__(self):
        self.kv = {}
        self.hashes = {}
        self.fail = False

    def _check(self):
        if self.fail:
            raise ConnectionError("redis down")

    async def get(self, k):
        self._check()
        return self.kv.get(k)

    async def setex(self, k, ttl, v):
        self._check()
        self.kv[k] = v

    async def set(self, k, v, nx=False, ex=None):
        self._check()
        if nx and k in self.kv:
            return None
        self.kv[k] = v
        return True

    async def delete(self, *keys):
        self._check()
        n = 0
        for k in keys:
            n += int(self.kv.pop(k, None) is not None)
            n += int(self.hashes.pop(k, None) is not None)
        return n

    async def incr(self, k):
        self._check()
        self.kv[k] = str(int(self.kv.get(k, 0)) + 1)
        return int(self.kv[k])

    async def eval(self, script, numkeys, key, *args):
        self._check()
        if "del" in script:  # lease release
            if self.kv.get(key) == args[0]:
                self.kv.pop(key, None)
                return 1
            return 0
        return 1

    async def hincrby(self, k, field, delta):
        self._check()
        h = self.hashes.setdefault(k, {})
        h[field] = str(int(h.get(field, 0)) + delta)
        return int(h[field])

    async def hgetall(self, k):
        self._check()
        return dict(self.hashes.get(k, {}))

    async def rename(self, src, dst):
        self._check()
        if src not in self.hashes and src not in self.kv:
            raise Exception("no such key")
        if src in self.hashes:
            self.hashes[dst] = self.hashes.pop(src)
        else:
            self.kv[dst] = self.kv.pop(src)
        return True

    async def scan_iter(self, match=None, count=None):
        self._check()
        prefix = (match or "").rstrip("*")
        for k in list(self.hashes) + list(self.kv):
            if k.startswith(prefix):
                yield k


def policy(**over):
    base = dict(method="GET", path="/api/listings",
                query_string="country_code=EG&lang=ar", status=200,
                request_headers={},
                response_headers={
                    "cache-control":
                    "public, s-maxage=120, "
                    "stale-while-revalidate=300"})
    base.update(over)
    return edge.edge_policy(**base)


# ---------------------------------------------------------- edge
def test_edge_anon_browse_split_and_country_tag():
    out = policy()
    assert "s-maxage=60" in out["Cache-Control"]  # edge mirror, kind cap
    assert "max-age=60" in out["CDN-Cache-Control"]  # kind cap
    assert "stale-if-error=3600" in out["CDN-Cache-Control"]
    assert "cc:EG" in out["Cache-Tag"]
    assert "cc:SA" not in out["Cache-Tag"]


def test_edge_country_isolation_tags_differ():
    eg = policy(query_string="country_code=EG&lang=en")
    sa = policy(query_string="country_code=SA&lang=en")
    assert eg["Cache-Tag"] != sa["Cache-Tag"]


def test_edge_authenticated_never_shared():
    for headers in ({"authorization": "Bearer x"},
                    {"cookie": "access_token=abc; other=1"}):
        out = policy(request_headers=headers)
        assert out["Cache-Control"] == "private, no-cache"
        assert out["CDN-Cache-Control"] is None


def test_edge_header_language_only_downgraded_query_lang_ok():
    out = policy(query_string="country_code=EG",
                 request_headers={"x-shaary-language": "en"})
    assert out["Cache-Control"] == "private, no-cache"
    out = policy(query_string="country_code=EG&lang=en",
                 request_headers={"x-shaary-language": "en"})
    assert "CDN-Cache-Control" in out
    # Default-language header cannot poison: variant == default.
    out = policy(query_string="country_code=EG",
                 request_headers={"x-shaary-language": "ar"})
    assert "CDN-Cache-Control" in out


def test_edge_private_handler_and_set_cookie_never_promoted():
    assert policy(response_headers={
        "cache-control": "private, no-cache"}) is None
    out = policy(response_headers={
        "cache-control": "public, s-maxage=60",
        "set-cookie": "x=1"})
    assert out["Cache-Control"] == "private, no-cache"


def test_edge_meta_max_age_promoted_unknown_route_left_alone():
    out = policy(path="/api/meta/categories",
                 query_string="lang=ar&country_code=SA",
                 response_headers={
                     "cache-control": "public, max-age=300"})
    assert "max-age=300" in out["CDN-Cache-Control"]
    assert policy(path="/api/users/me", response_headers={}) is None
    assert policy(method="POST") is None
    assert policy(status=404) is None


def test_edge_static_pages_keep_reference_ttl():
    out = policy(path="/api/static-pages/terms",
                 query_string="lang=en",
                 response_headers={
                     "cache-control": "public, max-age=3600"})
    assert "max-age=3600" in out["Cache-Control"]
    assert "max-age=3600" in out["CDN-Cache-Control"]
    # Retired legacy routes get no edge promotion.
    assert edge.public_route_kind("/api/search") is None
    assert edge.public_route_kind("/api/stories") is None
    assert edge.public_route_kind("/api/listings/stories") == "listings"


def test_edge_listing_subread_tag():
    out = policy(path="/api/listings/abc123/comments",
                 query_string="country_code=SA&lang=ar",
                 response_headers={})
    assert "listing:abc123" in out["Cache-Tag"]


# ---------------------------------------------------------- purge
def test_purger_coalesces_dedupes_and_chunks():
    async def go():
        calls = []

        async def transport(url, payload, headers):
            calls.append((url, payload, headers))
            return 200, {}, {"success": True}
        purger = edge.CloudflarePurger(
            zone_id="zone1", api_token="secret-token",
            site_url="https://example.com", coalesce_s=0,
            transport=transport, purge_tags_enabled=True)
        purger.schedule_urls(
            [f"https://example.com/api/listings?p={i}"
             for i in range(65)])
        purger.schedule_urls(["https://example.com/api/listings?p=0"])
        purger.schedule_tags(["cc:EG", "cc:EG"])
        out = await purger.flush()
        assert out["urls"] == 65 and out["calls"] == 4  # 30+30+5+tags
        assert all(len(c[1].get("files", [])) <= 30 for c in calls)
        assert calls[-1][1] == {"tags": ["cc:EG"]}
        # Token only in the auth header, never in payload/URL.
        assert all("secret-token" not in c[0] for c in calls)
        assert all("secret-token" not in json.dumps(c[1])
                   for c in calls)
        assert calls[0][2]["Authorization"] == "Bearer secret-token"
    run(go())


def test_purger_country_urls_and_unconfigured_noop():
    async def go():
        purger = edge.CloudflarePurger(
            site_url="https://example.com", coalesce_s=0)
        purger.schedule_country("EG")
        assert any("country_code=EG" in u for u in purger._urls)
        assert not any("country_code=SA" in u for u in purger._urls)
        out = await purger.flush()  # no zone/token: silent no-op
        assert out["unconfigured"] is True
        assert purger.stats["unconfigured"] == 1
    run(go())


def test_purger_retries_429_then_succeeds():
    async def go():
        attempts = {"n": 0}

        async def transport(url, payload, headers):
            attempts["n"] += 1
            if attempts["n"] == 1:
                return 429, {"retry-after": "0"}, {}
            return 200, {}, {"success": True}
        purger = edge.CloudflarePurger(
            zone_id="z", api_token="t", coalesce_s=0,
            transport=transport)
        purger.schedule_urls(["https://example.com/x"])
        await purger.flush()
        assert attempts["n"] == 2
        assert purger.stats["purged_urls"] == 1
    run(go())


# ---------------------------------------------------------- redis cache
def cfg(**kw):
    base = dict(redis_url="")
    base.update(kw)
    return sl.ScaleConfig(**base)


def test_cache_envelope_roundtrip_and_legacy_decode():
    async def go():
        fake = FakeRedis()
        cache = sl.AsyncCache(cfg(redis_url="redis://x"),
                              redis_client=fake, gen_ttl=0)
        await cache.set("listings:EG", "p1", {"items": [1]})
        fresh = sl.AsyncCache(cfg(redis_url="redis://x"),
                              redis_client=fake, gen_ttl=0)
        assert await fresh.get("listings:EG", "p1") == {"items": [1]}
        # Legacy plain-JSON entry (pre-Phase-B) still decodes.
        fake.kv["hp:v2:c:listings:EG:0:old"] = json.dumps({"a": 2})
        assert await fresh.get("listings:EG", "old") == {"a": 2}
        await cache.delete("listings:EG", "p1")
        assert await cache.get("listings:EG", "p1") is None
        # Redis copy is gone; a brand-new instance misses too
        # (an already-promoted memory copy elsewhere lapses
        # within its <=30s promotion TTL -- documented).
        newest = sl.AsyncCache(cfg(redis_url="redis://x"),
                               redis_client=fake, gen_ttl=0)
        assert await newest.get("listings:EG", "p1") is None
    run(go())


def test_cache_large_payload_compressed_in_redis():
    async def go():
        fake = FakeRedis()
        cache = sl.AsyncCache(cfg(redis_url="redis://x"),
                              redis_client=fake, gen_ttl=0)
        big = {"blob": "x" * 100_000}
        await cache.set("meta", "taxonomy", big, ttl=300)
        stored = next(iter(fake.kv.values()))
        assert len(stored) < 5_000
        fresh = sl.AsyncCache(cfg(redis_url="redis://x"),
                              redis_client=fake, gen_ttl=0)
        assert await fresh.get("meta", "taxonomy") == big
    run(go())


def test_cache_negative_and_swr():
    async def go():
        cache = sl.AsyncCache(cfg(), gen_ttl=0)
        calls = 0

        async def missing():
            nonlocal calls
            calls += 1
            return None
        assert await cache.get_or_load(
            "s", "nope", missing, negative_ttl=60) is None
        assert await cache.get_or_load(
            "s", "nope", missing, negative_ttl=60) is None
        assert calls == 1 and cache.stats["negative_hits"] >= 1

        await cache.set("s", "hot", {"v": 1}, ttl=0, swr_s=60)
        # ttl=0 -> immediately stale; SWR serves stale + refreshes.
        async def loader():
            return {"v": 2}
        got = await cache.get_or_load("s", "hot", loader, ttl=60,
                                      swr_s=60)
        assert got == {"v": 1}
        await asyncio.sleep(0.05)
        assert await cache.get("s", "hot") == {"v": 2}
    run(go())


def test_cache_cross_instance_lease_single_load():
    async def go():
        fake = FakeRedis()
        a = sl.AsyncCache(cfg(redis_url="redis://x"),
                          redis_client=fake, gen_ttl=0)
        b = sl.AsyncCache(cfg(redis_url="redis://x"),
                          redis_client=fake, gen_ttl=0)
        calls = 0

        async def loader():
            nonlocal calls
            calls += 1
            await asyncio.sleep(0.1)
            return {"hot": True}
        results = await asyncio.gather(
            a.get_or_load("home", "k", loader),
            b.get_or_load("home", "k", loader))
        assert results == [{"hot": True}, {"hot": True}]
        assert calls == 1
    run(go())


def test_cache_long_key_hashed():
    async def go():
        fake = FakeRedis()
        cache = sl.AsyncCache(cfg(redis_url="redis://x"),
                              redis_client=fake, gen_ttl=0)
        key = "/api/listings?" + "q=" + "x" * 500
        await cache.set("listings:SA", key, {"ok": 1})
        assert all(len(k) < 220 for k in fake.kv)
        fresh = sl.AsyncCache(cfg(redis_url="redis://x"),
                              redis_client=fake, gen_ttl=0)
        assert await fresh.get("listings:SA", key) == {"ok": 1}
    run(go())


# ---------------------------------------------------------- counters
def mock_db():
    from mongomock_motor import AsyncMongoMockClient
    return AsyncMongoMockClient()["phase_b"]


def test_counter_coalesce_clamp_and_guard():
    async def go():
        db = mock_db()
        await db.listings.insert_one(
            {"id": "l1", "views": 10, "favorites": 2})
        await db.ads.insert_one(
            {"id": "ad1", "active": True, "clicks": 0})
        await db.ads.insert_one(
            {"id": "ad2", "active": False, "clicks": 0})
        batcher = cb.CounterBatcher(db, flush_ms=60_000)
        for _ in range(100):
            await batcher.add("listings", "l1", "views", 1)
        for _ in range(5):
            await batcher.add("listings", "l1", "favorites", -1)
        await batcher.add("ads", "ad1", "clicks", 1,
                          guard={"active": True})
        await batcher.add("ads", "ad2", "clicks", 1,
                          guard={"active": True})
        out = await batcher.flush()
        assert out["ops"] == 4  # 107 events -> 4 bulk ops
        doc = await db.listings.find_one({"id": "l1"})
        assert doc["views"] == 110
        assert doc["favorites"] == 0  # clamped, never negative
        assert (await db.ads.find_one({"id": "ad1"}))["clicks"] == 1
        assert (await db.ads.find_one({"id": "ad2"}))["clicks"] == 0
    run(go())


def test_counter_inline_matched_semantics():
    async def go():
        db = mock_db()
        await db.ads.insert_one(
            {"id": "ad1", "active": False, "clicks": 0})
        batcher = cb.CounterBatcher(db, flush_ms=0)
        out = await batcher.add("ads", "ad1", "clicks", 1,
                                guard={"active": True})
        assert out == {"queued": False, "matched": 0}
        out = await batcher.add("ads", "nope", "clicks", 1,
                                guard={"active": True})
        assert out["matched"] == 0
    run(go())


def test_counter_redis_write_through_and_recovery():
    async def go():
        db = mock_db()
        await db.listings.insert_one({"id": "l1", "views": 0})
        fake = FakeRedis()
        batcher = cb.CounterBatcher(db, redis_client=fake,
                                    flush_ms=60_000)
        for _ in range(7):
            await batcher.add("listings", "l1", "views", 1)
        # Acknowledged events are durable in Redis before flush.
        assert fake.hashes[cb._PENDING]
        # Simulate crash after claim: rename to a processing key,
        # process dies; a fresh batcher recovers it.
        await fake.rename(cb._PENDING,
                          cb._PROCESSING_PREFIX + "batch1")
        fresh = cb.CounterBatcher(db, redis_client=fake,
                                  flush_ms=60_000)
        out = await fresh.recover()
        assert out["replayed"] == 1
        assert (await db.listings.find_one(
            {"id": "l1"}))["views"] == 7
        # Done batch is dropped, never double-applied.
        fake.hashes[cb._PROCESSING_PREFIX + "batch1"] = {
            "listings|l1|views": "7"}
        out = await fresh.recover()
        assert out["dropped_done"] == 1
        assert (await db.listings.find_one(
            {"id": "l1"}))["views"] == 7
    run(go())


def test_counter_flush_failure_retains_deltas():
    async def go():
        db = mock_db()
        await db.listings.insert_one({"id": "l1", "views": 0})
        batcher = cb.CounterBatcher(db, flush_ms=60_000)
        await batcher.add("listings", "l1", "views", 3)
        real_apply = batcher._apply
        state = {"fail": True}

        async def flaky(deltas):
            if state["fail"]:
                raise ConnectionError("mongo down")
            return await real_apply(deltas)
        batcher._apply = flaky
        out = await batcher.flush()
        assert out.get("error") is True
        state["fail"] = False
        await batcher.flush()
        assert (await db.listings.find_one(
            {"id": "l1"}))["views"] == 3
    run(go())


def test_counter_reconcile_from_rows():
    async def go():
        db = mock_db()
        await db.listings.insert_one(
            {"id": "l1", "favorites": 99, "comment_count": 99})
        await db.favorites.insert_many([
            {"user_id": "u1", "listing_id": "l1"},
            {"user_id": "u2", "listing_id": "l1"}])
        await db.listing_comments.insert_many([
            {"id": "c1", "listing_id": "l1", "deleted": False},
            {"id": "c2", "listing_id": "l1", "deleted": True}])
        out = await cb.reconcile(db)
        assert out["checked"] == 1
        doc = await db.listings.find_one({"id": "l1"})
        assert doc["favorites"] == 2
        assert doc["comment_count"] == 1
    run(go())


def test_dedupe_gate_redis_and_memory():
    async def go():
        fake = FakeRedis()
        a = cb.DedupeGate(redis_client=fake)
        b = cb.DedupeGate(redis_client=fake)
        assert await a.fresh("view", "l1", "u1", 300) is True
        # Fleet-wide: another instance sees the same window.
        assert await b.fresh("view", "l1", "u1", 300) is False
        assert await b.fresh("view", "l1", "u2", 300) is True
        mem = cb.DedupeGate()
        assert await mem.fresh("click", "l1", "1.2.3.4", 60) is True
        assert await mem.fresh("click", "l1", "1.2.3.4", 60) is False
    run(go())


def test_server_card_lang_query_wins():
    import server
    from types import SimpleNamespace
    req = SimpleNamespace(
        headers={"x-shaary-language": "en"},
        query_params={"lang": "ur"})
    assert server._card_lang(req) == "ur"
    req2 = SimpleNamespace(headers={"x-shaary-language": "en"},
                           query_params={})
    assert server._card_lang(req2) == "en"


def test_edge_route_boundaries_and_ttl_caps():
    # Sibling routes must not inherit shared caching.
    assert edge.public_route_kind(
        "/api/locations/countriesXYZ") is None
    assert edge.public_route_kind(
        "/api/agent/listings-admin") is None
    assert edge.public_route_kind("/api/agent/searchXYZ") is None
    assert edge.public_route_kind(
        "/api/locations/countries") == "categories"
    assert edge.public_route_kind(
        "/api/locations/cities/eg") == "categories"
    assert edge.public_route_kind("/api/agent/search") == "search"
    # Categories/sitemap handler TTLs are capped like every kind,
    # and stale-while-revalidate is clamped to the kind window.
    out = policy(path="/api/meta/categories",
                 response_headers={"cache-control":
                                   "public, max-age=999999999, "
                                   "stale-while-revalidate="
                                   "999999999"})
    assert "max-age=3600" in out["Cache-Control"]
    assert "max-age=3600" in out["CDN-Cache-Control"]
    assert "stale-while-revalidate=86400" in out["Cache-Control"]
    out = policy(path="/api/listings",
                 response_headers={"cache-control":
                                   "public, max-age=60, "
                                   "stale-while-revalidate=-5"})
    assert "stale-while-revalidate=0" in out["CDN-Cache-Control"]
    # Bare "public" on an authenticated reply is downgraded even
    # without max-age/s-maxage (no heuristic shared caching).
    out = policy(path="/api/users/me",
                 request_headers={"authorization": "Bearer x"},
                 response_headers={"cache-control": "public"})
    assert out["Cache-Control"] == "private, no-cache"
    # Malformed purge env/config never crashes or hangs the drain.
    old = os.environ.get("CF_PURGE_COALESCE_S")
    try:
        for bad in ("abc", "inf", "nan"):
            os.environ["CF_PURGE_COALESCE_S"] = bad
            assert edge.CloudflarePurger.from_env().coalesce_s == 2.0
    finally:
        if old is None:
            os.environ.pop("CF_PURGE_COALESCE_S", None)
        else:
            os.environ["CF_PURGE_COALESCE_S"] = old
    assert edge.CloudflarePurger(
        coalesce_s=float("inf")).coalesce_s == 2.0
