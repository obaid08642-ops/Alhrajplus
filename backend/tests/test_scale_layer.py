"""Scale layer (2026-12-12): cache/pubsub/queue/rate-limit/capacity.

No real Redis: a minimal async fake covers the commands used, and
every primitive is also exercised in pure memory mode (the launch /
single-instance configuration)."""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")

import scale_layer as sl  # noqa: E402


class FakeRedis:
    def __init__(self):
        self.kv = {}
        self.streams = {}
        self.published = []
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

    async def delete(self, k):
        self._check()
        return int(self.kv.pop(k, None) is not None)

    async def exists(self, k):
        self._check()
        return int(k in self.kv)

    async def incr(self, k):
        self._check()
        self.kv[k] = str(int(self.kv.get(k, 0)) + 1)
        return int(self.kv[k])

    async def eval(self, script, numkeys, key, window_ms):
        self._check()
        n = int(self.kv.get(key, 0)) + 1
        self.kv[key] = str(n)
        return [n, int(window_ms)]

    async def xadd(self, stream, fields, maxlen=None, approximate=None):
        self._check()
        entries = self.streams.setdefault(stream, [])
        entry_id = f"{len(entries) + 1}-0"
        entries.append((entry_id, dict(fields)))
        return entry_id

    async def publish(self, channel, message):
        self._check()
        self.published.append((channel, message))
        return 1


def cfg(**kw):
    base = dict(redis_url="")
    base.update(kw)
    return sl.ScaleConfig(**base)


def test_cache_memory_roundtrip_and_scope_invalidation():
    async def run():
        cache = sl.AsyncCache(cfg(), gen_ttl=0)
        await cache.set("listings:SA", "p1", {"items": [1]})
        assert await cache.get("listings:SA", "p1") == {"items": [1]}
        await cache.invalidate_scope("listings:SA")
        assert await cache.get("listings:SA", "p1") is None
        # Other country scope untouched (country isolation).
        await cache.set("listings:EG", "p1", {"items": [2]})
        await cache.invalidate_scope("listings:SA")
        assert await cache.get("listings:EG", "p1") == {"items": [2]}
    asyncio.run(run())


def test_cache_redis_roundtrip_and_generation_bump():
    async def run():
        fake = FakeRedis()
        cache = sl.AsyncCache(cfg(redis_url="redis://x"),
                              redis_client=fake, gen_ttl=0)
        await cache.set("listings:SA", "p1", {"a": 1})
        assert any(":c:listings:SA:0:p1" in k for k in fake.kv)
        fresh = sl.AsyncCache(cfg(redis_url="redis://x"),
                              redis_client=fake, gen_ttl=0)
        assert await fresh.get("listings:SA", "p1") == {"a": 1}
        await cache.invalidate_scope("listings:SA")
        assert fake.kv["hp:v2:gen:listings:SA"] == "1"
        assert await fresh.get("listings:SA", "p1") is None
    asyncio.run(run())


def test_cache_singleflight_stampede():
    async def run():
        cache = sl.AsyncCache(cfg())
        calls = 0

        async def loader():
            nonlocal calls
            calls += 1
            await asyncio.sleep(0.05)
            return {"hot": True}
        results = await asyncio.gather(*[
            cache.get_or_load("home", "k", loader) for _ in range(50)])
        assert all(r == {"hot": True} for r in results)
        assert calls == 1
        assert cache.stats["flight_waits"] >= 40
    asyncio.run(run())


def test_cache_redis_failure_falls_back_to_memory():
    async def run():
        fake = FakeRedis()
        fake.fail = True
        cache = sl.AsyncCache(cfg(redis_url="redis://x",
                                  breaker_failures=2),
                              redis_client=fake, gen_ttl=0)
        await cache.set("s", "k", {"v": 1})
        assert await cache.get("s", "k") == {"v": 1}
        assert cache.stats["redis_errors"] >= 1
    asyncio.run(run())


def test_rate_limiter_memory_and_redis():
    async def run():
        rl = sl.RateLimiter(cfg())
        decisions = [await rl.check("auth", "1.2.3.4", 3)
                     for _ in range(4)]
        assert [d.allowed for d in decisions] == [True, True, True,
                                                  False]
        assert decisions[-1].backend == "memory"
        fake = FakeRedis()
        rl2 = sl.RateLimiter(cfg(redis_url="redis://x"),
                             redis_client=fake)
        d = [await rl2.check("auth", "5.6.7.8", 2) for _ in range(3)]
        assert [x.allowed for x in d] == [True, True, False]
        assert d[0].backend == "redis" and d[0].remaining == 1
    asyncio.run(run())


def test_queue_memory_worker_retry_and_dedupe():
    async def run():
        queue = sl.JobQueue(cfg(queue_max_attempts=3))
        seen = []
        attempts = {"n": 0}

        async def flaky(payload):
            attempts["n"] += 1
            if attempts["n"] < 2:
                raise RuntimeError("boom")
            seen.append(payload["id"])
        assert await queue.enqueue("notify", {"id": 1},
                                   dedupe_key="n:1")
        assert not await queue.enqueue("notify", {"id": 1},
                                       dedupe_key="n:1")
        stop = asyncio.Event()
        task = asyncio.ensure_future(
            queue.run_worker({"notify": flaky}, stop=stop))
        for _ in range(100):
            if seen:
                break
            await asyncio.sleep(0.05)
        stop.set()
        await asyncio.wait_for(task, 5)
        assert seen == [1]
        assert queue.stats["deduped"] == 1
        assert queue.stats["done"] == 1
    asyncio.run(run())


def test_queue_memory_load_shed_when_full():
    async def run():
        queue = sl.JobQueue(cfg(queue_memory_cap=2))
        assert await queue.enqueue("a", {})
        assert await queue.enqueue("a", {})
        assert not await queue.enqueue("a", {})
        assert queue.stats["shed"] == 1
    asyncio.run(run())


def test_queue_redis_enqueue_dedupe_and_maxlen():
    async def run():
        fake = FakeRedis()
        queue = sl.JobQueue(cfg(redis_url="redis://x"),
                            redis_client=fake)
        assert await queue.enqueue("fanout", {"listing": "L1"},
                                   dedupe_key="fanout:L1")
        assert not await queue.enqueue("fanout", {"listing": "L1"},
                                       dedupe_key="fanout:L1")
        entries = fake.streams["hp:v2:jobs"]
        assert len(entries) == 1
        assert entries[0][1]["type"] == "fanout"
    asyncio.run(run())


def test_event_bus_memory_delivery_and_shard_channel():
    async def run():
        bus = sl.EventBus(cfg(bus_shards=8))
        got = []

        async def handler(env):
            got.append(env)
        bus.on_message(handler)
        await bus.publish("user-42", {"target": "user-42",
                                      "payload": {"type": "message"}})
        assert got and got[0]["target"] == "user-42"
        assert bus.channel_for("user-42").startswith("hp:v2:bus:")
        assert bus.channel_for("user-42") == bus.channel_for("user-42")
    asyncio.run(run())


def test_presence_memory_and_unknown_when_redis_down():
    async def run():
        presence = sl.PresenceRegistry(cfg())
        assert await presence.is_online("u1") is False
        await presence.heartbeat("u1")
        assert await presence.is_online("u1") is True
        await presence.forget("u1")
        assert await presence.is_online("u1") is False
        fake = FakeRedis()
        fake.fail = True
        p2 = sl.PresenceRegistry(cfg(redis_url="redis://x"),
                                 redis_client=fake)
        # Unknown -> None: caller must publish, never drop.
        assert await p2.is_online("ghost") is None
    asyncio.run(run())


def test_cache_headers_cdn_contract():
    h = sl.cache_headers("listings")
    assert "s-maxage" not in h["Cache-Control"]  # kills SWR on CF
    assert "stale-while-revalidate" in h["CDN-Cache-Control"]
    assert sl.cache_headers("listings", authenticated=True) == \
        {"Cache-Control": "private, no-store"}
    assert "immutable" in sl.cache_headers(
        "static_immutable")["Cache-Control"]


def test_capacity_model_math():
    assert abs(sl.offered_rps(10_000, 10, 0.2) - 980.4) < 1
    assert abs(sl.offered_rps(100_000, 10, 0.2) - 9804) < 2
    m10 = sl.capacity_model(10_000)
    m100 = sl.capacity_model(100_000)
    assert m100["app_instances"] > m10["app_instances"] >= 1
    assert m100["origin_rps_after_cdn"] < m100["offered_rps"]
    # Pool must shrink as fleet grows (connection cap arithmetic).
    assert sl.mongo_pool_per_worker(10, 1) > \
        sl.mongo_pool_per_worker(100, 1) >= 2
    assert sl.mongo_pool_per_worker(100, 1, 1500) == 7


def test_cache_poisoned_redis_entry_is_miss_not_breaker_failure():
    """One corrupt Redis entry must not open the circuit breaker
    (3 reads previously tripped it, disabling the shared cache),
    and a non-finite/far-future exp must not pin stale data."""
    import json as _json
    import time as _time

    async def run():
        fake = FakeRedis()
        cache = sl.AsyncCache(cfg(redis_url="redis://x"),
                              redis_client=fake, gen_ttl=0)
        poisons = [
            "not json",
            _json.dumps({"__hp": 1, "v": 1, "exp": 10 ** 400}),
            _json.dumps({"__hp": 1, "v": 1, "exp": "abc"}),
            '{"__hp": 1, "v": "stale", "exp": Infinity}',
            _json.dumps({"__hp": 1, "v": "stale",
                         "exp": _time.time() + 10 ** 9}),
            _json.dumps({"__hp": 1, "z": "!!!",
                         "exp": _time.time() + 60}),
        ]
        for i, raw in enumerate(poisons):
            fake.kv[f"hp:v2:c:s:0:k{i}"] = raw
            for _ in range(3):
                assert await cache.get("s", f"k{i}") is None
        assert cache.stats["redis_errors"] == 0
        assert cache._redis.breaker.allow() is True
        # A healthy entry still round-trips after the poisoned ones.
        await cache.set("s", "good", {"v": 2})
        fresh = sl.AsyncCache(cfg(redis_url="redis://x"),
                              redis_client=fake, gen_ttl=0)
        assert await fresh.get("s", "good") == {"v": 2}
    asyncio.run(run())
