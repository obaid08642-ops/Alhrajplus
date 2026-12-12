"""Queue priority lanes / fairness / backpressure (POST90 2أ-5).

No live Redis: a minimal async fake covers XADD/SET/XLEN/
XINFO GROUPS, and every behaviour is also exercised in pure
memory mode (the Redis-absent fallback that must keep working).
"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")

import scale_foundation as sf  # noqa: E402
import scale_layer as sl  # noqa: E402


class FakeRedis:
    def __init__(self):
        self.kv = {}
        self.streams = {}
        self.lag = {}       # stream -> (lag, pending); absent = no group
        self.fail = False

    def _check(self):
        if self.fail:
            raise ConnectionError("redis down")

    async def set(self, k, v, nx=False, ex=None):
        self._check()
        if nx and k in self.kv:
            return None
        self.kv[k] = v
        return True

    async def xadd(self, stream, fields, maxlen=None, approximate=None):
        self._check()
        entries = self.streams.setdefault(stream, [])
        entry_id = f"{len(entries) + 1}-0"
        entries.append((entry_id, dict(fields)))
        return entry_id

    async def xlen(self, stream):
        self._check()
        return len(self.streams.get(stream, []))

    async def xinfo_groups(self, stream):
        self._check()
        if stream not in self.lag:
            return []
        lag, pending = self.lag[stream]
        return [{"name": "workers", "lag": lag, "pending": pending}]


def mem_queue(caps=None, policy=None, **cfg_kw):
    return sf.PriorityJobQueue(
        cfg=sl.ScaleConfig(redis_url="", **cfg_kw),
        policy=policy or sf.QueuePolicy(tenant_min_floor=4),
        lane_caps=caps or {"critical": 10, "normal": 10, "bulk": 10})


# ------------------------------------------------------------ classify
def test_classify_lane_and_tenant():
    assert sf.classify_lane("chat_message") == "critical"
    assert sf.classify_lane("notification_push") == "critical"
    assert sf.classify_lane("security_alert") == "critical"
    assert sf.classify_lane("otp_send") == "critical"
    assert sf.classify_lane("digest_daily") == "bulk"
    assert sf.classify_lane("report_export") == "bulk"
    assert sf.classify_lane("listing_fanout") == "normal"
    assert sf.classify_lane("saved_search_alert") == "normal"
    assert sf.classify_lane("digest_daily", "critical") == "critical"
    try:
        sf.classify_lane("x", "urgent")
        raise AssertionError("bad lane accepted")
    except ValueError:
        pass
    assert sf.tenant_of({"country_code": "EG"}) == "EG"
    assert sf.tenant_of({"country_code": "EG",
                         "tenant_id": "t1"}) == "t1"
    assert sf.tenant_of({"country_code": "EG"}, "SA") == "SA"
    assert sf.tenant_of({}) == "global"
    assert sf.tenant_of(None) == "global"


def test_lane_concurrency_partition():
    assert sf.lane_concurrency(8) == {"critical": 4, "normal": 3,
                                      "bulk": 1}
    assert sf.lane_concurrency(16) == {"critical": 7, "normal": 7,
                                       "bulk": 2}
    assert sf.lane_concurrency(4) == {"critical": 2, "normal": 1,
                                      "bulk": 1}
    for total in (3, 5, 8, 16, 32):
        part = sf.lane_concurrency(total)
        assert sum(part.values()) == total
        assert part["critical"] >= part["normal"] >= part["bulk"] >= 1
    # Tiny worker: no lane starves outright (oversubscribed).
    assert sf.lane_concurrency(1) == {"critical": 1, "normal": 1,
                                      "bulk": 1}


def test_policy_from_env(monkeypatch):
    monkeypatch.setenv("JOB_QUEUE_BULK_SHED_RATIO", "0.5")
    monkeypatch.setenv("JOB_QUEUE_TENANT_SHARE_CAP", "bogus")
    monkeypatch.setenv("JOB_QUEUE_NORMAL_SHED_RATIO", "7")
    policy = sf.QueuePolicy.from_env()
    assert policy.bulk_shed_ratio == 0.5
    assert policy.tenant_share_cap == 0.25   # invalid -> default
    assert policy.normal_shed_ratio == 0.90  # out of range -> default


def test_derived_lane_caps_split_existing_budget():
    queue = sf.PriorityJobQueue(
        cfg=sl.ScaleConfig(redis_url="", queue_memory_cap=10_000))
    assert queue.lane_caps == {"critical": 2500, "normal": 5000,
                               "bulk": 2500}
    assert sum(queue.lane_caps.values()) == 10_000
    assert queue.backend == "memory"
    assert queue.lane_streams["normal"] == "hp:v2:jobs"  # legacy
    assert queue.lane_streams["critical"] == "hp:v2:jobs:critical"
    assert queue.lane_streams["bulk"] == "hp:v2:jobs:bulk"


# ------------------------------------------------- backpressure (memory)
def test_shed_bulk_then_normal_never_critical_memory():
    async def run():
        queue = mem_queue()
        for i in range(7):
            assert await queue.enqueue("digest_daily", {"i": i})
        decision = await queue.enqueue_decision("digest_daily", {})
        assert not decision.admitted
        assert decision.reason == "shed_bulk_pressure"
        assert decision.retry_after_s == 60
        for i in range(9):
            assert await queue.enqueue("listing_fanout", {"i": i})
        decision = await queue.enqueue_decision("listing_fanout", {})
        assert not decision.admitted
        assert decision.reason == "shed_normal_pressure"
        # Bulk + normal full: critical still admitted to its own
        # reserved cap, policy never sheds it.
        for i in range(10):
            decision = await queue.enqueue_decision(
                "notification_push", {"i": i})
            assert decision.admitted, decision
        decision = await queue.enqueue_decision(
            "notification_push", {})
        assert not decision.admitted
        assert decision.reason == "lane_full_or_deduped"  # hard bound
        assert queue.stats["shed_bulk_pressure"] == 1
        assert queue.stats["shed_normal_pressure"] == 1
        assert queue.stats["admitted"] == 7 + 9 + 10
        pressure = await queue.pressure()
        assert pressure["level"] == "shed_normal"
        assert pressure["lanes"]["bulk"]["level"] == "shed_bulk"
        assert pressure["lanes"]["critical"]["depth"] == 10
    asyncio.run(run())


def test_bulk_sheds_on_higher_lane_pressure():
    async def run():
        queue = mem_queue(caps={"critical": 10, "normal": 100,
                                "bulk": 100})
        assert await queue.enqueue("digest_daily", {})
        for i in range(9):  # critical at 90%: system pressure
            assert await queue.enqueue("security_alert", {"i": i})
        decision = await queue.enqueue_decision("digest_daily", {})
        assert not decision.admitted
        assert decision.reason == "shed_bulk_pressure"
        # Normal work is not shed by critical pressure alone.
        assert await queue.enqueue("listing_fanout", {})
    asyncio.run(run())


# ------------------------------------------------------ fairness (memory)
def test_noisy_tenant_capped_other_tenant_flows():
    async def run():
        queue = mem_queue(caps={"critical": 10, "normal": 40,
                                "bulk": 10})
        assert await queue.enqueue(
            "listing_fanout", {"country_code": "SA"})
        admitted_eg = 0
        for _ in range(30):
            if await queue.enqueue("listing_fanout",
                                   {"country_code": "EG"}):
                admitted_eg += 1
        # EG flooded past the fairness pressure point and was
        # capped well before the lane's 90% shed ratio.
        assert admitted_eg == 19
        decision = await queue.enqueue_decision(
            "listing_fanout", {"country_code": "EG"})
        assert decision.reason == "tenant_fairness_cap"
        assert decision.retry_after_s == 10
        # The quiet tenant still gets in: no starvation.
        assert await queue.enqueue("listing_fanout",
                                   {"country_code": "SA"})
        assert queue.stats["tenant_fairness_cap"] >= 1
    asyncio.run(run())


def test_single_tenant_never_fairness_shed():
    async def run():
        queue = mem_queue(caps={"critical": 10, "normal": 40,
                                "bulk": 10})
        # Egypt-first launch shape: one tenant, 100% share, admitted
        # until the normal pressure ratio -- fairness needs a
        # competitor before it may shed anyone.
        for i in range(36):
            assert await queue.enqueue(
                "listing_fanout", {"country_code": "EG", "i": i})
        decision = await queue.enqueue_decision(
            "listing_fanout", {"country_code": "EG"})
        assert decision.reason == "shed_normal_pressure"
        assert queue.stats["tenant_fairness_cap"] == 0
    asyncio.run(run())


def test_critical_exempt_from_fairness():
    async def run():
        queue = mem_queue(caps={"critical": 40, "normal": 10,
                                "bulk": 10})
        assert await queue.enqueue("notification_push",
                                   {"country_code": "SA"})
        for i in range(35):
            assert await queue.enqueue(
                "notification_push", {"country_code": "EG", "i": i})
        assert queue.stats["tenant_fairness_cap"] == 0
    asyncio.run(run())


# ------------------------------------------------------------ redis mode
def test_redis_lanes_streams_dedupe_and_lag_depth():
    async def run():
        fake = FakeRedis()
        queue = sf.PriorityJobQueue(
            cfg=sl.ScaleConfig(redis_url="redis://x",
                               queue_maxlen=40),
            redis_client=fake,
            policy=sf.QueuePolicy(tenant_min_floor=4,
                                  depth_cache_s=0),
            lane_caps={"critical": 10, "normal": 10, "bulk": 10})
        assert queue.backend == "redis"
        assert await queue.enqueue("listing_fanout", {"id": 1},
                                   dedupe_key="fanout:1")
        assert not await queue.enqueue("listing_fanout", {"id": 1},
                                       dedupe_key="fanout:1")
        assert await queue.enqueue("notification_push", {"id": 2})
        assert await queue.enqueue("digest_daily", {"id": 3})
        assert len(fake.streams["hp:v2:jobs"]) == 1          # normal
        assert len(fake.streams["hp:v2:jobs:critical"]) == 1
        assert len(fake.streams["hp:v2:jobs:bulk"]) == 1
        # Depth is lag+pending, not XLEN: 50 acked entries still in
        # the stream must not shed bulk when the group is caught up.
        fake.streams["hp:v2:jobs:bulk"].extend(
            [(f"{i}-0", {}) for i in range(50)])
        fake.lag["hp:v2:jobs:bulk"] = (0, 0)
        assert await queue.enqueue("digest_daily", {"id": 4})
        # Real backlog (lag 6 + pending 1 = 7/10) sheds bulk...
        fake.lag["hp:v2:jobs:bulk"] = (6, 1)
        decision = await queue.enqueue_decision("digest_daily", {})
        assert decision.reason == "shed_bulk_pressure"
        assert decision.depth == 7
        # ...while critical admission is unaffected.
        fake.lag["hp:v2:jobs:critical"] = (10, 0)
        assert await queue.enqueue("security_alert", {"id": 5})
        pressure = await queue.pressure()
        assert pressure["lanes"]["bulk"]["level"] == "shed_bulk"
        assert pressure["lanes"]["critical"]["ratio"] == 1.0
    asyncio.run(run())


def test_redis_down_falls_back_to_memory_lanes():
    async def run():
        fake = FakeRedis()
        fake.fail = True
        queue = sf.PriorityJobQueue(
            cfg=sl.ScaleConfig(redis_url="redis://x"),
            redis_client=fake,
            policy=sf.QueuePolicy(tenant_min_floor=4,
                                  depth_cache_s=0),
            lane_caps={"critical": 10, "normal": 10, "bulk": 10})
        # Depth read fails open; enqueue falls back to the lane's
        # bounded memory queue (existing JobQueue behaviour).
        assert await queue.enqueue("notification_push", {"id": 1})
        assert await queue.enqueue("listing_fanout", {"id": 2})
        assert queue.depth() == 2
        assert queue.stats["admitted"] == 2
    asyncio.run(run())


# --------------------------------------------------------- worker (memory)
def test_worker_bulk_cannot_block_critical_or_normal():
    async def run():
        queue = mem_queue()
        done = []
        bulk_started = asyncio.Event()
        release_bulk = asyncio.Event()

        async def bulk(payload):
            bulk_started.set()
            await release_bulk.wait()
            done.append("bulk")

        async def fast(name):
            async def handler(payload):
                done.append(name)
            return handler
        handlers = {"digest_daily": bulk,
                    "notification_push": await fast("critical"),
                    "listing_fanout": await fast("normal")}
        assert await queue.enqueue("digest_daily", {})
        stop = asyncio.Event()
        task = asyncio.ensure_future(
            queue.run_worker(handlers, concurrency=3, stop=stop))
        await asyncio.wait_for(bulk_started.wait(), 5)
        # Bulk holds its (only) slot; critical + normal have their
        # own reserved slots and complete anyway.
        assert await queue.enqueue("notification_push", {})
        assert await queue.enqueue("listing_fanout", {})
        for _ in range(100):
            if {"critical", "normal"} <= set(done):
                break
            await asyncio.sleep(0.02)
        assert {"critical", "normal"} <= set(done)
        assert "bulk" not in done
        release_bulk.set()
        for _ in range(100):
            if "bulk" in done:
                break
            await asyncio.sleep(0.02)
        stop.set()
        await asyncio.wait_for(task, 5)
        stats = queue.lane_stats()
        assert stats["critical"]["done"] == 1
        assert stats["normal"]["done"] == 1
        assert stats["bulk"]["done"] == 1
    asyncio.run(run())


def test_worker_retry_dead_letter_per_lane():
    async def run():
        queue = mem_queue(queue_max_attempts=2)
        calls = {"n": 0}

        async def always_fails(payload):
            calls["n"] += 1
            raise RuntimeError("boom")

        async def ok(payload):
            calls["n"] += 100
        assert await queue.enqueue("digest_daily", {})
        assert await queue.enqueue("notification_push", {})
        stop = asyncio.Event()
        task = asyncio.ensure_future(queue.run_worker(
            {"digest_daily": always_fails,
             "notification_push": ok}, concurrency=3, stop=stop))
        for _ in range(200):
            if queue.lane_stats()["bulk"]["dead"] == 1:
                break
            await asyncio.sleep(0.02)
        stop.set()
        await asyncio.wait_for(task, 5)
        assert queue.lane_stats()["bulk"]["dead"] == 1
        assert queue.lane_stats()["critical"]["done"] == 1
    asyncio.run(run())


def test_get_priority_queue_singleton(monkeypatch):
    monkeypatch.delenv("REDIS_URL", raising=False)
    sf._priority_queue_singleton = None
    try:
        first = sf.get_priority_queue()
        assert first is sf.get_priority_queue()
        assert set(first.lanes) == set(sf.LANES)
    finally:
        sf._priority_queue_singleton = None
