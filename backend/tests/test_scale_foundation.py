"""Scale foundation: tiers arithmetic, leader lease, role split,
stateless audit, hot indexes. No server import (heavy); the wiring
in server.py is covered by compile + the existing suites."""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import scale_foundation as sf  # noqa: E402


def run(coro):
    return asyncio.new_event_loop().run_until_complete(coro)


# ------------------------------------------------------------------ tiers
def test_all_tiers_validate_without_errors():
    for tier in sf.TIERS.values():
        result = sf.validate_tier(tier)
        assert result["errors"] == [], (tier.name, result["errors"])
        assert result["mongo_connections_at_ceiling"] <= \
            tier.mongo_conn_limit


def test_tier_capacity_ceilings():
    launch = sf.validate_tier(sf.TIERS["launch"])
    assert launch["api_hard_inflight_cap"] == 50 * 80
    growth = sf.validate_tier(sf.TIERS["growth"])
    assert growth["api_hard_inflight_cap"] == 200 * 80
    assert growth["ws_socket_cap"] == 50 * 250
    large = sf.validate_tier(sf.TIERS["large"])
    assert large["api_hard_inflight_cap"] == 500 * 80
    assert large["ws_socket_cap"] == 100 * 500
    # 100k concurrent x 15% sockets must fit the WS ceiling.
    assert large["ws_socket_cap"] >= 15_000


def test_validate_tier_catches_pool_blowup():
    tier = sf.TIERS["growth"]
    bad_api = sf.ServiceTier(
        **{**tier.api.__dict__, "mongo_pool": 100})
    bad = sf.Tier(**{**tier.__dict__, "api": bad_api})
    errors = sf.validate_tier(bad)["errors"]
    assert any("Mongo connections" in e for e in errors)


def test_validate_tier_catches_inflight_over_concurrency():
    tier = sf.TIERS["launch"]
    env = dict(tier.api.env, MAX_INFLIGHT_PER_WORKER="100")
    bad_api = sf.ServiceTier(**{**tier.api.__dict__, "env": env})
    bad = sf.Tier(**{**tier.__dict__, "api": bad_api})
    assert any("load-shed" in e
               for e in sf.validate_tier(bad)["errors"])


def test_tier_env_and_substitutions():
    growth = sf.TIERS["growth"]
    env = sf.tier_env(growth.api)
    assert env["WEB_CONCURRENCY"] == "2"
    assert env["MONGO_MAX_POOL_SIZE"] == "2"
    assert env["MONGO_READ_POOL_SIZE"] == "1"
    assert env["WS_SEPARATED"] == "1"
    subs = sf.cloudbuild_substitutions(growth, "ws")
    assert subs["_CONCURRENCY"] == "250"
    assert subs["_SCALE_TIER"] == "growth"
    try:
        sf.cloudbuild_substitutions(sf.TIERS["launch"], "ws")
        raise AssertionError("launch has no ws service")
    except ValueError:
        pass


# ------------------------------------------------------------- leader lease
class FakeRedis:
    """Minimal async fake: SET NX PX + owner-checked Lua semantics
    emulated by inspecting the script's intent (renew vs release)."""

    def __init__(self):
        self.store = {}

    async def set(self, key, value, nx=False, px=None):
        if nx and key in self.store:
            return None
        self.store[key] = value
        return True

    async def eval(self, script, numkeys, key, owner, *args):
        if self.store.get(key) != owner:
            return 0
        if "DEL" in script:
            del self.store[key]
        return 1


def test_leader_election_single_winner_and_failover():
    async def scenario():
        redis = FakeRedis()
        a = sf.LeaderElector(redis_client=redis)
        b = sf.LeaderElector(redis_client=redis)
        assert await a.try_acquire() is True
        assert await b.try_acquire() is False
        assert await a.renew() is True
        # A stale ex-leader must not release the successor's lease.
        await a.release()
        assert await b.try_acquire() is True
        assert await a.renew() is False
        await a.release()  # not owner: no-op
        assert redis.store[b.key] == b.owner
        await b.release()
        assert b.key not in redis.store
    run(scenario())


def test_leader_redis_down_never_self_elects():
    class Down:
        async def set(self, *a, **k):
            raise ConnectionError("down")
    elector = sf.LeaderElector(redis_client=Down())
    assert run(elector.try_acquire()) is False
    assert elector.is_leader is False


def test_leader_memory_fallback_single_process():
    async def scenario():
        elector = sf.LeaderElector(redis_url="")
        elector._url = ""
        assert elector.backend == "memory"
        assert await elector.try_acquire() is True
        assert await elector.renew() is True
        await elector.release()
        assert await elector.try_acquire() is True
    run(scenario())


def test_leader_election_safe_rules():
    assert sf.leader_election_safe(
        {"BACKGROUND_WORKER_MODE": "auto",
         "REDIS_URL": "rediss://x", "WEB_CONCURRENCY": "2"})[0]
    # Fleet shape without Redis: fail closed.
    safe, _ = sf.leader_election_safe(
        {"BACKGROUND_WORKER_MODE": "auto", "WEB_CONCURRENCY": "2"})
    assert not safe
    safe, _ = sf.leader_election_safe(
        {"BACKGROUND_WORKER_MODE": "auto", "K_SERVICE": "api",
         "WEB_CONCURRENCY": "1"})
    assert not safe
    # Single local process: memory lease is correct.
    assert sf.leader_election_safe(
        {"BACKGROUND_WORKER_MODE": "auto",
         "WEB_CONCURRENCY": "1"})[0]
    assert not sf.leader_election_safe(
        {"BACKGROUND_WORKER_MODE": "off",
         "REDIS_URL": "rediss://x"})[0]


def test_leader_supervisor_starts_and_stops_workers():
    async def scenario():
        redis = FakeRedis()
        elector = sf.LeaderElector(redis_client=redis,
                                   lease_ms=5_000)
        events = []

        async def start():
            events.append("start")

        async def stop_workers():
            events.append("stop")

        stop = asyncio.Event()
        task = asyncio.ensure_future(sf.run_leader_supervisor(
            elector, start, stop_workers, poll_s=0.05, stop=stop))
        await asyncio.sleep(0.2)
        assert events == ["start"]
        stop.set()
        await asyncio.wait_for(task, timeout=2)
        assert events == ["start", "stop"]
        assert elector.key not in redis.store  # lease released
    run(scenario())


# ------------------------------------------------------------------- roles
def test_role_allows_matrix():
    assert sf.role_allows("all", "websocket", "/api/ws/chat")
    assert sf.role_allows("api", "http", "/api/listings", True)
    assert not sf.role_allows("api", "websocket", "/api/ws/chat",
                              ws_separated=True)
    assert sf.role_allows("api", "websocket", "/api/ws/chat",
                          ws_separated=False)
    assert sf.role_allows("ws", "websocket", "/api/ws/auctions/1")
    assert not sf.role_allows("ws", "http", "/api/listings")
    assert sf.role_allows("ws", "http", "/health")
    assert sf.role_allows("worker", "http", "/api/health/ready")
    assert not sf.role_allows("worker", "http", "/api/listings")
    assert sf.service_role({"SERVICE_ROLE": "bogus"}) == "all"
    assert sf.service_role({"SERVICE_ROLE": "ws"}) == "ws"


# ----------------------------------------------------------- stateless audit
def test_audit_flags_fleet_without_redis():
    findings = sf.audit_stateless(
        {"APP_ENV": "production", "K_SERVICE": "api",
         "WEB_CONCURRENCY": "2"})
    codes = {f["code"] for f in findings}
    assert "no-redis-fleet" in codes
    assert any(f["severity"] == "critical" for f in findings)


def test_audit_growth_tier_requirements():
    findings = sf.audit_stateless(
        {"APP_ENV": "production", "K_SERVICE": "api",
         "WEB_CONCURRENCY": "2", "REDIS_URL": "rediss://x",
         "SCALE_TIER": "growth", "SERVICE_ROLE": "api",
         "JOB_QUEUE_MODE": "off"})
    codes = {f["code"] for f in findings}
    assert "queue-off-at-tier" in codes
    assert "ws-not-separated" in codes
    assert "no-read-preference" in codes
    assert "migrations-inline-at-tier" in codes
    clean = sf.audit_stateless(
        {"APP_ENV": "production", "K_SERVICE": "api",
         "WEB_CONCURRENCY": "2", "REDIS_URL": "rediss://x",
         "SCALE_TIER": "growth", "SERVICE_ROLE": "api",
         "JOB_QUEUE_MODE": "redis", "WS_SEPARATED": "1",
         "MONGO_READ_PREFERENCE": "secondaryPreferred",
         "MIGRATION_MODE": "job",
         "MONGO_MAX_POOL_SIZE": "2"})
    assert clean == []


def test_audit_manual_leader_and_pool_warnings():
    findings = sf.audit_stateless(
        {"APP_ENV": "production", "K_SERVICE": "api",
         "WEB_CONCURRENCY": "2", "REDIS_URL": "rediss://x",
         "BACKGROUND_WORKER_MODE": "leader",
         "MONGO_MAX_POOL_SIZE": "100"})
    codes = {f["code"] for f in findings}
    assert "manual-leader-on-autoscaled" in codes
    assert "mongo-pool-fleet" in codes


def test_stateless_inventory_covers_known_state():
    names = {row[0] for row in sf.STATELESS_INVENTORY}
    for expected in ("auth sessions", "uploads/media",
                     "chat sockets", "auction sockets",
                     "global bg workers", "presence expiry"):
        assert expected in names


# ------------------------------------------------------------------ indexes
def test_hot_indexes_ensure_best_effort():
    calls = []

    class Coll:
        def __init__(self, name):
            self.name = name

        async def create_index(self, keys, name=None):
            calls.append((self.name, keys, name))
            if name.endswith("views"):
                raise RuntimeError("boom")
            return name

    class DB:
        def __getitem__(self, name):
            return Coll(name)

    result = run(sf.ensure_hot_indexes(DB()))
    assert result["created"] == len(sf.HOT_INDEXES) - 1
    assert result["failed"] == [
        "discover_country_status_boosted_views"]
    # Every hot index is country/user-scoped first (isolation +
    # selectivity), never a bare sort field.
    for _coll, keys, _name in calls:
        assert keys[0][0] in ("country_code", "receiver_id",
                              "user_id")
