"""Scale layer for tens/hundreds of thousands of concurrent users.

One module, four primitives, all Redis-optional with an in-memory
fallback so a single instance (dev, tests, launch day) keeps working
and horizontal scale is a configuration flip, not a rewrite:

* ``AsyncCache``   -- async Redis cache (never blocks the event loop,
  unlike the legacy sync client in server.py), LRU+TTL memory
  fallback, singleflight stampede protection, O(1) scope
  invalidation via generation counters (no SCAN+DEL storms), and a
  circuit breaker so a dead Redis costs one failure per cooldown
  window instead of a 0.5s stall on every request.
* ``RateLimiter``  -- shared fixed-window limiter (atomic Lua
  INCR+PEXPIRE) so the limit is per-IP across the fleet, not
  per-IP-per-instance. Falls back to the same semantics in memory.
* ``JobQueue``     -- durable fan-out queue on Redis Streams with
  consumer groups, ack, pending-entry reclaim, bounded retries and
  a dead-letter stream. Pub/Sub is fire-and-forget (offline
  subscribers lose messages); Streams retain entries until acked,
  which is what notification/alert fan-out needs. Memory fallback
  is a bounded asyncio queue with explicit load-shedding counters.
* ``EventBus`` + ``PresenceRegistry`` -- cross-instance pub/sub with
  a reconnect loop (the old ChatHub subscriber died silently on the
  first Redis hiccup and never re-subscribed) and TTL presence so
  publishers can skip fan-out for users who are offline everywhere.

Plus pure helpers: CDN cache headers, Mongo pool sizing, and the
Little's-law capacity model used in docs/SCALING-100K-AR.md.

Nothing here imports server.py; server.py wires what it needs.
Redis is imported lazily and every Redis path degrades to memory.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import os
import re
import time
import uuid
import zlib
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Optional

logger = logging.getLogger("haraj_plus.scale")

NS = "hp:v2"


def _env_int(name: str, default: int, lo: int = 1,
             hi: int = 10_000_000) -> int:
    # Clamp, never trust the raw value: a negative cache cap made
    # _mem_set pop from an empty dict (KeyError on every set), and
    # queue_memory_cap <= 0 silently un-bounds asyncio.Queue
    # (maxsize <= 0 means unbounded), defeating load-shedding.
    try:
        value = int(os.environ.get(name, "") or default)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, value))


def _env_float(name: str, default: float, lo: float = 0.0,
               hi: float = 3600.0) -> float:
    # inf/nan cooldown wedged the circuit breaker shut forever
    # (monotonic() >= inf/nan is always False -> Redis never retried).
    try:
        value = float(os.environ.get(name, "") or default)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(value):
        return default
    return max(lo, min(hi, value))


@dataclass
class ScaleConfig:
    redis_url: str = ""
    cache_max_entries: int = 5000
    cache_default_ttl: int = 60
    breaker_cooldown_s: float = 30.0
    breaker_failures: int = 3
    queue_stream: str = f"{NS}:jobs"
    queue_group: str = "workers"
    queue_maxlen: int = 200_000
    queue_memory_cap: int = 10_000
    queue_max_attempts: int = 5
    bus_shards: int = 1
    presence_ttl_s: int = 90

    @classmethod
    def from_env(cls) -> "ScaleConfig":
        return cls(
            redis_url=os.environ.get("REDIS_URL", "").strip(),
            cache_max_entries=_env_int("SCALE_CACHE_MAX_ENTRIES", 5000,
                                       hi=1_000_000),
            cache_default_ttl=_env_int("SCALE_CACHE_TTL", 60,
                                       hi=86_400),
            breaker_cooldown_s=_env_float("SCALE_REDIS_COOLDOWN_S", 30.0),
            queue_maxlen=_env_int("JOB_QUEUE_MAXLEN", 200_000),
            queue_memory_cap=_env_int("JOB_QUEUE_MEMORY_CAP", 10_000,
                                      hi=1_000_000),
            queue_max_attempts=_env_int("JOB_QUEUE_MAX_ATTEMPTS", 5,
                                        hi=100),
            bus_shards=_env_int("WS_BUS_SHARDS", 1, hi=1024),
            presence_ttl_s=_env_int("WS_PRESENCE_TTL_S", 90,
                                    hi=86_400),
        )


class CircuitBreaker:
    """After N consecutive Redis failures, skip Redis for a cooldown.

    Without this, every request pays the socket timeout while Redis
    is down -- the failure mode that turns a cache outage into a
    site outage."""

    def __init__(self, failures: int = 3, cooldown_s: float = 30.0):
        self.failures = max(1, failures)
        # inf/nan would wedge the breaker shut forever; a negative
        # cooldown would never open it. Fall back to the default.
        try:
            cooldown = float(cooldown_s)
        except (TypeError, ValueError):
            cooldown = 30.0
        self.cooldown_s = (cooldown if math.isfinite(cooldown)
                           and cooldown >= 0 else 30.0)
        self._streak = 0
        self._open_until = 0.0

    def allow(self) -> bool:
        return time.monotonic() >= self._open_until

    def ok(self) -> None:
        self._streak = 0

    def fail(self) -> None:
        self._streak += 1
        if self._streak >= self.failures:
            self._open_until = time.monotonic() + self.cooldown_s
            self._streak = 0
            logger.warning("[scale] Redis circuit open for %.0fs",
                           self.cooldown_s)


class _RedisHolder:
    """Lazy async Redis client shared by the primitives.

    ``client_override`` lets tests inject a fake; production builds
    from REDIS_URL on first use. A separate no-socket-timeout client
    is used for pub/sub listen (a 1s socket_timeout kills listen()
    between messages -- a real bug in the previous ChatHub)."""

    def __init__(self, cfg: ScaleConfig, client_override=None):
        self.cfg = cfg
        self._client = client_override
        self._pubsub_client = None
        self._blocking_client = None
        self._tried = client_override is not None
        self.breaker = CircuitBreaker(cfg.breaker_failures,
                                      cfg.breaker_cooldown_s)
        self.last_ok = None       # tri-state: unknown/True/False
        self._ping_at = 0.0
        self._ping_lock = None

    @property
    def configured(self) -> bool:
        return bool(self.cfg.redis_url) or self._client is not None

    def client(self):
        if self._client is not None:
            return self._client
        if self._tried or not self.cfg.redis_url:
            return None
        self._tried = True
        try:
            import redis.asyncio as redis_async
            self._client = redis_async.Redis.from_url(
                self.cfg.redis_url, decode_responses=True,
                socket_connect_timeout=1.0, socket_timeout=2.0,
                health_check_interval=30,
                # Pool per worker process: fleet total is
                # instances x workers x this -- tier env sizes it
                # down as the fleet grows (scale_foundation TIERS).
                max_connections=_env_int("REDIS_MAX_CONNECTIONS", 20))
        except Exception as exc:  # redis-py missing / bad URL
            logger.warning("[scale] Redis client unavailable: %s", exc)
            self._client = None
        return self._client

    def pubsub_client(self):
        if self._pubsub_client is not None:
            return self._pubsub_client
        if self._client is not None and not self.cfg.redis_url:
            return self._client  # injected fake
        if not self.cfg.redis_url:
            return None
        try:
            import redis.asyncio as redis_async
            self._pubsub_client = redis_async.Redis.from_url(
                self.cfg.redis_url, decode_responses=True,
                socket_connect_timeout=2.0, socket_timeout=None,
                health_check_interval=30, max_connections=2)
        except Exception as exc:
            logger.warning("[scale] Redis pubsub unavailable: %s", exc)
            return None
        return self._pubsub_client

    def blocking_client(self):
        """Client for blocking reads (XREADGROUP BLOCK): the main
        client's 2s socket_timeout raced block=2000, so an idle
        queue raised TimeoutError every cycle, logged a warning
        traceback, and slept 2s -- jobs waited up to ~4s and the
        worker log was pure spam. No socket timeout here, pool 2
        (one blocking read + reclaim)."""
        if self._blocking_client is not None:
            return self._blocking_client
        if self._client is not None and not self.cfg.redis_url:
            return self._client  # injected fake
        if not self.cfg.redis_url:
            return None
        try:
            import redis.asyncio as redis_async
            self._blocking_client = redis_async.Redis.from_url(
                self.cfg.redis_url, decode_responses=True,
                socket_connect_timeout=2.0, socket_timeout=None,
                health_check_interval=30, max_connections=2)
        except Exception as exc:
            logger.warning("[scale] Redis blocking client "
                           "unavailable: %s", exc)
            return None
        return self._blocking_client

    def status(self) -> str:
        """Last-known Redis health WITHOUT a ping (sync-safe for
        metrics): missing | on | fallback. The old server.py sync
        client pinged on the event loop for readiness/metrics."""
        if not self.configured:
            return "missing"
        if self.last_ok is False or not self.breaker.allow():
            return "fallback"
        return "on"

    async def ping(self, ttl_s: float = 2.0) -> bool:
        """Cached async ping for readiness: at most one real ping
        per ttl_s per process, shared by concurrent callers."""
        if not self.configured:
            self.last_ok = False
            return False
        now = time.monotonic()
        if self.last_ok is not None and now - self._ping_at < ttl_s:
            return bool(self.last_ok)
        if self._ping_lock is None:
            self._ping_lock = asyncio.Lock()
        async with self._ping_lock:
            now = time.monotonic()
            if (self.last_ok is not None
                    and now - self._ping_at < ttl_s):
                return bool(self.last_ok)
            client = self.client()
            ok = False
            if client is not None:
                try:
                    ok = bool(await asyncio.wait_for(
                        client.ping(), timeout=2.0))
                except Exception:
                    ok = False
            self.last_ok = ok
            self._ping_at = time.monotonic()
            if ok:
                self.breaker.ok()
            else:
                self.breaker.fail()
            return ok


# ---------------------------------------------------------------- cache
class AsyncCache:
    """JSON cache. Keys are scoped: ``hp:v2:c:{scope}:{gen}:{key}``.

    ``invalidate_scope`` bumps the generation counter: O(1), no
    SCAN, and every instance converges within ``gen_ttl`` seconds
    (its local generation cache). Old-generation keys expire by TTL.

    Phase B completeness on top of the original get/set:

    * Envelope storage (``{"__hp":1,...}``) carrying the freshness
      deadline, so a Redis hit promoted to memory expires when the
      entry actually expires (not a flat +30s), stale-while-
      revalidate can tell fresh from stale, and large payloads
      (the ~655KB taxonomy) are zlib-compressed in Redis. Legacy
      plain-JSON entries still decode.
    * Negative caching (opt-in): a loader returning None can be
      cached briefly so a hot missing key does not hammer Mongo.
    * Cross-instance singleflight: a Redis lease (SET NX EX) makes
      one instance the filler for a hot key; others poll the cache
      briefly, then load anyway (bounded duplicate work, no hang).
    * ``delete`` for single-key invalidation, long-key hashing,
      and ``stats()`` for the admin metrics payload.
    """

    _COMPRESS_OVER = 16_384

    def __init__(self, cfg: Optional[ScaleConfig] = None,
                 redis_client=None, gen_ttl: float = 2.0,
                 holder=None):
        self.cfg = cfg or ScaleConfig.from_env()
        self._redis = holder or _RedisHolder(self.cfg, redis_client)
        self._mem: "OrderedDict[str, tuple]" = OrderedDict()
        self._gen_local: dict = {}
        self._gen_ttl = gen_ttl
        self._flights: dict = {}
        self.stats = {"hits": 0, "misses": 0, "redis_errors": 0,
                      "loads": 0, "flight_waits": 0,
                      "stale_hits": 0, "negative_hits": 0,
                      "lease_waits": 0, "compressed": 0}

    @staticmethod
    def _safe_scope(scope: str) -> str:
        return re.sub(r"[^A-Za-z0-9:_.\-]", "-", str(scope))[:120]

    async def _generation(self, scope: str) -> int:
        scope = self._safe_scope(scope)
        now = time.monotonic()
        cached = self._gen_local.get(scope)
        if cached and now - cached[1] < self._gen_ttl:
            return cached[0]
        gen = cached[0] if cached else 0
        client = self._redis.client()
        if client is not None and self._redis.breaker.allow():
            try:
                raw = await client.get(f"{NS}:gen:{scope}")
                gen = int(raw) if raw else 0
                self._redis.breaker.ok()
            except Exception:
                self.stats["redis_errors"] += 1
                self._redis.breaker.fail()
        self._gen_local[scope] = (gen, now)
        return gen

    async def _full_key(self, scope: str, key: str) -> str:
        scope = self._safe_scope(scope)
        key = str(key)
        if len(key) > 180:
            # Browse keys carry the whole query string; hashing
            # bounds Redis key size/memory. Prefix keeps keys
            # greppable by route.
            digest = hashlib.sha256(key.encode()).hexdigest()[:40]
            key = f"{key[:60]}~{digest}"
        return f"{NS}:c:{scope}:{await self._generation(scope)}:{key}"

    # -- envelope --------------------------------------------------
    def _encode(self, value, ttl: int, negative: bool = False) -> str:
        envelope = {"__hp": 1, "exp": time.time() + ttl,
                    "neg": bool(negative)}
        raw = json.dumps(value, ensure_ascii=False, default=str)
        if len(raw.encode()) > self._COMPRESS_OVER:
            import base64
            envelope["z"] = base64.b85encode(
                zlib.compress(raw.encode(), 6)).decode()
            self.stats["compressed"] += 1
        else:
            envelope["v"] = value
        return json.dumps(envelope, ensure_ascii=False, default=str)

    @staticmethod
    def _decode(raw):
        """-> (value, fresh_until_epoch, negative). Legacy plain
        JSON decodes as fresh for the default promotion window.

        A malformed/poisoned Redis entry decodes as already-expired
        (a plain miss), never raises: the caller counts any raise as
        a Redis failure, so 3 reads of one corrupt entry opened the
        circuit breaker and disabled the shared cache fleet-wide
        for the cooldown. A non-finite or far-future exp likewise
        pinned a stale value as fresh forever."""
        try:
            value = json.loads(raw)
        except Exception:
            return None, 0.0, False
        if isinstance(value, dict) and value.get("__hp") == 1:
            exp_raw = value.get("exp")
            if exp_raw is None:
                exp = 0.0
            elif isinstance(exp_raw, bool) or not isinstance(
                    exp_raw, (int, float)):
                return None, 0.0, False
            else:
                try:
                    exp = float(exp_raw)
                except OverflowError:
                    return None, 0.0, False
                if not math.isfinite(exp) or exp > \
                        time.time() + 366 * 86400:
                    return None, 0.0, False
            if "z" in value:
                if not isinstance(value["z"], str):
                    return None, 0.0, False
                import base64
                try:
                    inner = zlib.decompress(
                        base64.b85decode(value["z"].encode()))
                    return json.loads(inner), exp, bool(value.get("neg"))
                except Exception:
                    return None, 0.0, False
            return value.get("v"), exp, bool(value.get("neg"))
        return value, time.time() + 30, False

    def _mem_get_entry(self, full: str):
        """-> (value, fresh_until_monotonic, negative) or None.
        Entries survive past freshness until their stale deadline
        (stored separately) so SWR can serve them."""
        item = self._mem.get(full)
        if not item:
            return None
        value, fresh_until, stale_until, negative = item
        if time.monotonic() >= stale_until:
            self._mem.pop(full, None)
            return None
        self._mem.move_to_end(full)
        return value, fresh_until, negative

    def _mem_set(self, full: str, value, ttl: float,
                 swr_s: float = 0, negative: bool = False) -> None:
        now = time.monotonic()
        self._mem[full] = (value, now + ttl, now + ttl + swr_s,
                           negative)
        self._mem.move_to_end(full)
        while self._mem and len(self._mem) > max(
                1, self.cfg.cache_max_entries):
            self._mem.popitem(last=False)

    async def _get_entry(self, scope: str, key: str,
                         allow_stale: bool = False):
        """-> (value, state) state in fresh|stale|negative|miss."""
        full = await self._full_key(scope, key)
        now_m = time.monotonic()
        entry = self._mem_get_entry(full)
        if entry is not None:
            value, fresh_until, negative = entry
            if negative:
                if now_m < fresh_until:
                    self.stats["negative_hits"] += 1
                    return None, "negative"
            elif now_m < fresh_until:
                self.stats["hits"] += 1
                return value, "fresh"
            elif allow_stale:
                self.stats["stale_hits"] += 1
                return value, "stale"
        client = self._redis.client()
        if client is not None and self._redis.breaker.allow():
            try:
                raw = await client.get(full)
                self._redis.breaker.ok()
                if raw is not None:
                    value, exp, negative = self._decode(raw)
                    remaining = exp - time.time()
                    if negative:
                        if remaining > 0:
                            self._mem_set(full, None, remaining,
                                          negative=True)
                            self.stats["negative_hits"] += 1
                            return None, "negative"
                    elif remaining > 0:
                        self._mem_set(
                            full, value,
                            min(remaining,
                                self.cfg.cache_default_ttl, 30)
                            if remaining > 30 else remaining)
                        self.stats["hits"] += 1
                        return value, "fresh"
                    elif allow_stale:
                        self.stats["stale_hits"] += 1
                        return value, "stale"
            except Exception:
                self.stats["redis_errors"] += 1
                self._redis.breaker.fail()
        self.stats["misses"] += 1
        return None, "miss"

    async def get(self, scope: str, key: str):
        value, _state = await self._get_entry(scope, key)
        return value

    async def set(self, scope: str, key: str, value,
                  ttl: Optional[int] = None,
                  swr_s: int = 0, negative: bool = False) -> None:
        ttl = int(self.cfg.cache_default_ttl if ttl is None
                  else ttl)
        full = await self._full_key(scope, key)
        self._mem_set(full, value, ttl, swr_s=swr_s,
                      negative=negative)
        client = self._redis.client()
        if client is not None and self._redis.breaker.allow():
            try:
                await client.setex(
                    full, ttl + int(swr_s),
                    self._encode(value, ttl, negative))
                self._redis.breaker.ok()
            except Exception:
                self.stats["redis_errors"] += 1
                self._redis.breaker.fail()

    async def delete(self, scope: str, key: str) -> None:
        """Single-key invalidation. Other instances may serve
        their promoted memory copy until its short promotion TTL
        (<=30s) lapses; use invalidate_scope when fleet-wide
        immediacy matters."""
        full = await self._full_key(scope, key)
        self._mem.pop(full, None)
        client = self._redis.client()
        if client is not None and self._redis.breaker.allow():
            try:
                await client.delete(full)
                self._redis.breaker.ok()
            except Exception:
                self.stats["redis_errors"] += 1
                self._redis.breaker.fail()

    async def invalidate_scope(self, scope: str) -> int:
        """O(1) invalidation. Returns the new generation."""
        scope = self._safe_scope(scope)
        gen = (await self._generation(scope)) + 1
        self._gen_local[scope] = (gen, time.monotonic())
        client = self._redis.client()
        if client is not None and self._redis.breaker.allow():
            try:
                gen = int(await client.incr(f"{NS}:gen:{scope}"))
                self._gen_local[scope] = (gen, time.monotonic())
                self._redis.breaker.ok()
            except Exception:
                self.stats["redis_errors"] += 1
                self._redis.breaker.fail()
        return gen

    def invalidate_scope_local(self, scope: str) -> int:
        """Sync local generation bump for sync invalidation call
        sites (listing write handlers): this process stops reading
        the old generation immediately, before the async Redis
        INCR lands. Pair with invalidate_scope() scheduled as a
        task; if the INCR returns a different generation (another
        instance bumped too) the async path re-aligns local state.
        A local bump ahead of Redis only causes cache misses."""
        scope = self._safe_scope(scope)
        gen = (self._gen_local.get(scope, (0, 0.0))[0]) + 1
        self._gen_local[scope] = (gen, time.monotonic())
        return gen

    def redis_status(self) -> str:
        return self._redis.status()

    async def redis_ping(self, ttl_s: float = 2.0) -> bool:
        return await self._redis.ping(ttl_s)

    def stats_snapshot(self) -> dict:
        return {**self.stats, "mem_entries": len(self._mem),
                "redis": self.redis_status()}

    async def get_or_load(self, scope: str, key: str,
                          loader: Callable[[], Awaitable[Any]],
                          ttl: Optional[int] = None,
                          swr_s: int = 0, negative_ttl: int = 0,
                          lease_wait_s: float = 3.0):
        """Singleflight: N concurrent misses run the loader once.

        This is the stampede guard for hot keys (home browse, a
        viral listing) expiring under load. With Redis, the flight
        is fleet-wide via a lease; with ``swr_s`` a stale value is
        served immediately while one background refresh runs."""
        value, state = await self._get_entry(
            scope, key, allow_stale=bool(swr_s))
        if state in ("fresh", "negative"):
            return value
        flight_key = f"{scope}:{key}"
        flight = self._flights.get(flight_key)
        if flight is not None:
            if state == "stale":
                return value
            self.stats["flight_waits"] += 1
            return await flight

        async def _load():
            self.stats["loads"] += 1
            loaded = await loader()
            if loaded is not None:
                await self.set(scope, key, loaded, ttl=ttl,
                               swr_s=swr_s)
            elif negative_ttl:
                await self.set(scope, key, None, ttl=negative_ttl,
                               negative=True)
            return loaded

        async def _load_with_lease():
            client = self._redis.client()
            if client is None or not self._redis.breaker.allow():
                return await _load()
            lease_key = (await self._full_key(scope, key)) + ":lease"
            token = uuid.uuid4().hex
            try:
                acquired = await client.set(
                    lease_key, token, nx=True, ex=10)
            except Exception:
                self.stats["redis_errors"] += 1
                self._redis.breaker.fail()
                return await _load()
            if not acquired:
                # Another instance is filling: poll briefly for
                # its result instead of duplicating the load.
                self.stats["lease_waits"] += 1
                deadline = time.monotonic() + lease_wait_s
                delay = 0.05
                while time.monotonic() < deadline:
                    await asyncio.sleep(delay)
                    delay = min(delay * 2, 0.4)
                    got, got_state = await self._get_entry(
                        scope, key)
                    if got_state in ("fresh", "negative"):
                        return got
                return await _load()  # filler died: bounded dup
            try:
                return await _load()
            finally:
                try:
                    await client.eval(
                        "if redis.call('get',KEYS[1])==ARGV[1] "
                        "then return redis.call('del',KEYS[1]) "
                        "else return 0 end",
                        1, lease_key, token)
                except Exception:
                    pass  # lease expires by TTL regardless

        flight = asyncio.ensure_future(_load_with_lease())
        self._flights[flight_key] = flight
        flight.add_done_callback(
            lambda _f: self._flights.pop(flight_key, None))
        if state == "stale":
            return value  # refresh continues in background
        return await flight


# ----------------------------------------------------------- rate limit
_RL_LUA = """
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return {n, redis.call('PTTL', KEYS[1])}
"""


@dataclass
class RateDecision:
    allowed: bool
    remaining: int
    retry_after_s: int
    backend: str


class RateLimiter:
    """Fixed-window limiter shared across instances via Redis.

    The in-process limiter it replaces multiplies every limit by
    (instances x workers): at 50 instances a 30/min auth limit is
    really 1500/min. On Redis failure it degrades to local buckets
    (still a limit, just per-instance) rather than failing open."""

    def __init__(self, cfg: Optional[ScaleConfig] = None,
                 redis_client=None, holder=None):
        self.cfg = cfg or ScaleConfig.from_env()
        self._redis = holder or _RedisHolder(self.cfg, redis_client)
        self._local: dict = {}

    async def check(self, kind: str, identity: str, limit: int,
                    window_s: int = 60) -> RateDecision:
        if limit <= 0:
            return RateDecision(True, 0, 0, "off")
        client = self._redis.client()
        if client is not None and self._redis.breaker.allow():
            try:
                n, pttl = await client.eval(
                    _RL_LUA, 1, f"{NS}:rl:{kind}:{identity}",
                    window_s * 1000)
                self._redis.breaker.ok()
                n = int(n)
                retry = max(1, math.ceil(int(pttl) / 1000)) \
                    if int(pttl) > 0 else window_s
                return RateDecision(n <= limit, max(0, limit - n),
                                    retry, "redis")
            except Exception:
                self._redis.breaker.fail()
        now = time.time()
        key = f"{kind}:{identity}"
        ws, cnt = self._local.get(key, (now, 0))
        if now - ws >= window_s:
            ws, cnt = now, 0
        cnt += 1
        self._local[key] = (ws, cnt)
        if len(self._local) > 100_000:  # bound memory under IP churn
            cutoff = now - window_s
            self._local = {k: v for k, v in self._local.items()
                           if v[0] >= cutoff}
        return RateDecision(cnt <= limit, max(0, limit - cnt),
                            max(1, int(window_s - (now - ws))), "memory")


# ---------------------------------------------------------------- queue
@dataclass
class Job:
    type: str
    payload: dict
    id: str = field(default_factory=lambda: uuid.uuid4().hex)
    attempts: int = 0
    dedupe_key: str = ""


class JobQueue:
    """Durable fan-out queue (Redis Streams) + bounded memory mode.

    Enqueue returns False when shedding (memory queue full, or a
    dedupe_key already seen) -- callers must treat fan-out as
    best-effort-with-dedupe, which the existing notification
    dispatchers already are (dedupe_key per recipient)."""

    def __init__(self, cfg: Optional[ScaleConfig] = None,
                 redis_client=None, holder=None):
        self.cfg = cfg or ScaleConfig.from_env()
        self._redis = holder or _RedisHolder(self.cfg, redis_client)
        self._mem: "asyncio.Queue[Job]" = asyncio.Queue(
            maxsize=self.cfg.queue_memory_cap)
        self._seen_local: "OrderedDict[str, float]" = OrderedDict()
        self.stats = {"enqueued": 0, "shed": 0, "deduped": 0,
                      "done": 0, "failed": 0, "dead": 0}

    @property
    def backend(self) -> str:
        return "redis" if self._redis.client() is not None else "memory"

    async def enqueue(self, job_type: str, payload: dict,
                      dedupe_key: str = "") -> bool:
        job = Job(type=job_type, payload=payload, dedupe_key=dedupe_key)
        client = self._redis.client()
        if client is not None and self._redis.breaker.allow():
            try:
                if dedupe_key:
                    fresh = await client.set(
                        f"{NS}:jobseen:{dedupe_key}", "1",
                        nx=True, ex=86400)
                    if not fresh:
                        self.stats["deduped"] += 1
                        return False
                await client.xadd(
                    self.cfg.queue_stream,
                    {"type": job.type, "id": job.id,
                     "payload": json.dumps(payload, ensure_ascii=False,
                                           default=str),
                     "attempts": "0", "dedupe": dedupe_key},
                    maxlen=self.cfg.queue_maxlen, approximate=True)
                self._redis.breaker.ok()
                self.stats["enqueued"] += 1
                return True
            except Exception:
                self._redis.breaker.fail()
                logger.warning("[scale] queue enqueue fell back to "
                               "memory", exc_info=True)
        if dedupe_key:
            if dedupe_key in self._seen_local:
                self.stats["deduped"] += 1
                return False
            self._seen_local[dedupe_key] = time.monotonic()
            while len(self._seen_local) > 50_000:
                self._seen_local.popitem(last=False)
        try:
            self._mem.put_nowait(job)
            self.stats["enqueued"] += 1
            return True
        except asyncio.QueueFull:
            self.stats["shed"] += 1
            logger.warning("[scale] job queue full, shedding %s",
                           job_type)
            return False

    def depth(self) -> int:
        return self._mem.qsize()

    async def run_worker(self, handlers: dict, concurrency: int = 8,
                         stop: Optional[asyncio.Event] = None,
                         consumer: str = "") -> None:
        """Consume until ``stop`` is set. Handler: async (payload)->None.

        At-least-once: handlers must be idempotent (notification
        dispatch already dedupes per recipient)."""
        stop = stop or asyncio.Event()
        client = self._redis.blocking_client() \
            or self._redis.client()
        if client is not None:
            await self._run_redis(client, handlers, concurrency,
                                  stop, consumer)
        else:
            await self._run_memory(handlers, concurrency, stop)

    async def _dispatch(self, handlers, job: Job) -> bool:
        handler = handlers.get(job.type)
        if handler is None:
            logger.warning("[scale] no handler for job %s", job.type)
            self.stats["dead"] += 1
            return True  # ack: retrying cannot fix a missing handler
        try:
            await handler(job.payload)
            self.stats["done"] += 1
            return True
        except Exception:
            self.stats["failed"] += 1
            logger.warning("[scale] job %s attempt %d failed",
                           job.type, job.attempts, exc_info=True)
            return False

    async def _run_memory(self, handlers, concurrency, stop):
        sem = asyncio.Semaphore(concurrency)
        pending = set()

        async def _one(job: Job):
            async with sem:
                ok = await self._dispatch(handlers, job)
                if not ok and job.attempts + 1 < \
                        self.cfg.queue_max_attempts:
                    job.attempts += 1
                    await asyncio.sleep(min(30, 2 ** job.attempts))
                    try:
                        self._mem.put_nowait(job)
                    except asyncio.QueueFull:
                        self.stats["dead"] += 1
                elif not ok:
                    self.stats["dead"] += 1
                self._mem.task_done()
        while not stop.is_set():
            try:
                job = await asyncio.wait_for(self._mem.get(), 0.5)
            except asyncio.TimeoutError:
                continue
            task = asyncio.ensure_future(_one(job))
            pending.add(task)
            task.add_done_callback(pending.discard)
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)

    async def _run_redis(self, client, handlers, concurrency, stop,
                         consumer):
        consumer = consumer or f"{os.uname().nodename}-{os.getpid()}" \
            f"-{uuid.uuid4().hex[:6]}"
        stream, group = self.cfg.queue_stream, self.cfg.queue_group
        try:
            await client.xgroup_create(stream, group, id="0",
                                       mkstream=True)
        except Exception:
            pass  # BUSYGROUP: group already exists
        sem = asyncio.Semaphore(concurrency)
        pending = set()

        async def _one(entry_id, fields):
            async with sem:
                job = Job(type=fields.get("type", ""),
                          payload=json.loads(fields.get("payload")
                                             or "{}"),
                          id=fields.get("id", entry_id),
                          attempts=int(fields.get("attempts") or 0),
                          dedupe_key=fields.get("dedupe", ""))
                ok = await self._dispatch(handlers, job)
                if ok:
                    await client.xack(stream, group, entry_id)
                elif job.attempts + 1 >= self.cfg.queue_max_attempts:
                    await client.xadd(f"{stream}:dlq", fields,
                                      maxlen=10_000, approximate=True)
                    await client.xack(stream, group, entry_id)
                    self.stats["dead"] += 1
                else:
                    # Re-enqueue with attempts+1 and ack the original:
                    # simpler than PEL bookkeeping and keeps ordering
                    # loose, which fan-out tolerates.
                    fields = dict(fields,
                                  attempts=str(job.attempts + 1))
                    await asyncio.sleep(min(30, 2 ** job.attempts))
                    await client.xadd(stream, fields,
                                      maxlen=self.cfg.queue_maxlen,
                                      approximate=True)
                    await client.xack(stream, group, entry_id)

        last_reclaim = 0.0
        while not stop.is_set():
            try:
                # Reclaim entries a crashed consumer left pending.
                if time.monotonic() - last_reclaim > 60:
                    last_reclaim = time.monotonic()
                    try:
                        claimed = await client.xautoclaim(
                            stream, group, consumer, 120_000, "0-0",
                            count=50)
                        entries = claimed[1] if claimed else []
                        for entry_id, fields in entries or []:
                            if fields:
                                t = asyncio.ensure_future(
                                    _one(entry_id, fields))
                                pending.add(t)
                                t.add_done_callback(pending.discard)
                    except Exception:
                        logger.debug("[scale] xautoclaim skipped",
                                     exc_info=True)
                batches = await client.xreadgroup(
                    group, consumer, {stream: ">"}, count=concurrency,
                    block=2000)
            except Exception:
                logger.warning("[scale] queue read failed, retrying",
                               exc_info=True)
                await asyncio.sleep(2)
                continue
            for _stream, entries in batches or []:
                for entry_id, fields in entries:
                    t = asyncio.ensure_future(_one(entry_id, fields))
                    pending.add(t)
                    t.add_done_callback(pending.discard)
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)


# ------------------------------------------------------------- event bus
class EventBus:
    """Cross-instance pub/sub with reconnect + optional sharding.

    Sharding note: every instance still subscribes to every shard
    (a user's sockets can land anywhere), so sharding alone does
    not cut per-instance deserialize cost. The real cut is
    presence-directed publish (skip when the target is offline
    everywhere) plus, at very large instance counts, a dedicated
    WS tier. Shards exist so a future tier can subscribe to a
    subset by user-hash without a protocol change."""

    def __init__(self, cfg: Optional[ScaleConfig] = None,
                 redis_client=None, origin: str = "", holder=None):
        self.cfg = cfg or ScaleConfig.from_env()
        self._redis = holder or _RedisHolder(self.cfg, redis_client)
        self.origin = origin or uuid.uuid4().hex
        self._handlers: list = []
        self._task: Optional[asyncio.Task] = None
        self.stats = {"published": 0, "received": 0, "reconnects": 0}

    def channel_for(self, shard_key: str) -> str:
        shard = zlib.crc32(shard_key.encode()) % self.cfg.bus_shards
        return f"{NS}:bus:{shard}"

    def on_message(self, handler) -> None:
        self._handlers.append(handler)

    async def publish(self, shard_key: str, envelope: dict) -> bool:
        envelope = dict(envelope, origin=self.origin)
        client = self._redis.client()
        if client is None or not self._redis.breaker.allow():
            await self._deliver(envelope)
            return False
        try:
            await client.publish(self.channel_for(shard_key),
                                 json.dumps(envelope,
                                            ensure_ascii=False,
                                            default=str))
            self._redis.breaker.ok()
            self.stats["published"] += 1
            return True
        except Exception:
            self._redis.breaker.fail()
            await self._deliver(envelope)  # local delivery survives
            return False

    async def _deliver(self, envelope: dict) -> None:
        if envelope.get("origin") == self.origin and \
                envelope.get("_local"):
            return
        for handler in self._handlers:
            try:
                await handler(envelope)
            except Exception:
                logger.debug("[scale] bus handler failed",
                             exc_info=True)

    async def start(self) -> None:
        if self._task is None and self._redis.configured:
            self._task = asyncio.ensure_future(self._listen_loop())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            self._task = None

    async def _listen_loop(self) -> None:
        backoff = 1.0
        while True:
            try:
                client = self._redis.pubsub_client()
                if client is None:
                    return
                pubsub = client.pubsub(ignore_subscribe_messages=True)
                channels = [f"{NS}:bus:{i}"
                            for i in range(self.cfg.bus_shards)]
                await pubsub.subscribe(*channels)
                backoff = 1.0
                async for message in pubsub.listen():
                    if not message or message.get("type") != "message":
                        continue
                    try:
                        envelope = json.loads(message.get("data")
                                              or "{}")
                    except Exception:
                        continue
                    if envelope.get("origin") == self.origin:
                        continue
                    self.stats["received"] += 1
                    await self._deliver(envelope)
            except asyncio.CancelledError:
                raise
            except Exception:
                # The previous hub died here permanently. Reconnect
                # with backoff instead; local sockets keep working.
                self.stats["reconnects"] += 1
                logger.warning("[scale] bus listener reconnecting "
                               "in %.0fs", backoff, exc_info=True)
                await asyncio.sleep(backoff)
                backoff = min(30.0, backoff * 2)


class PresenceRegistry:
    """Who is online, fleet-wide, with TTL heartbeat.

    Lets a publisher skip Redis fan-out entirely when the target
    has no socket on any instance (the common case for chat to an
    offline user -- push notification is the delivery path then)."""

    def __init__(self, cfg: Optional[ScaleConfig] = None,
                 redis_client=None, holder=None):
        self.cfg = cfg or ScaleConfig.from_env()
        self._redis = holder or _RedisHolder(self.cfg, redis_client)
        self._local: dict = {}

    async def heartbeat(self, user_id: str) -> None:
        self._local[user_id] = time.monotonic() + self.cfg.presence_ttl_s
        client = self._redis.client()
        if client is not None and self._redis.breaker.allow():
            try:
                await client.setex(f"{NS}:presence:{user_id}",
                                   self.cfg.presence_ttl_s, "1")
                self._redis.breaker.ok()
            except Exception:
                self._redis.breaker.fail()

    async def forget(self, user_id: str) -> None:
        self._local.pop(user_id, None)
        client = self._redis.client()
        if client is not None and self._redis.breaker.allow():
            try:
                await client.delete(f"{NS}:presence:{user_id}")
            except Exception:
                self._redis.breaker.fail()

    async def is_online(self, user_id: str) -> Optional[bool]:
        """True/False when known; None when Redis is unavailable
        and the user is not local (caller must assume online and
        publish -- never drop a message on uncertainty)."""
        if self._local.get(user_id, 0) > time.monotonic():
            return True
        client = self._redis.client()
        if client is None or not self._redis.breaker.allow():
            return None if self._redis.configured else False
        try:
            found = await client.exists(f"{NS}:presence:{user_id}")
            self._redis.breaker.ok()
            return bool(found)
        except Exception:
            self._redis.breaker.fail()
            return None


# ------------------------------------------------------------ CDN headers
def cache_headers(kind: str, *, authenticated: bool = False) -> dict:
    """Cache-Control done right for a CDN in front (Cloudflare etc).

    Two traps this avoids:
    * ``s-maxage`` implies proxy-revalidate, which disables
      stale-while-revalidate on Cloudflare. So the browser header
      carries max-age+SWR and ``CDN-Cache-Control`` carries the
      edge TTL+SWR+stale-if-error separately.
    * Authenticated/personalised responses must never be shared-
      cached, whatever the route is. ``authenticated=True`` forces
      private no-store. (Country isolation: country is in the URL
      query, which CDNs include in the cache key by default; do
      NOT enable "ignore query string" on these routes.)"""
    if authenticated or kind == "private":
        return {"Cache-Control": "private, no-store"}
    table = {
        # kind: (browser max-age, edge s-maxage, swr, stale-if-error)
        "listings": (0, 60, 300, 3600),
        "search": (0, 30, 120, 1800),
        "detail": (0, 120, 300, 3600),
        "categories": (300, 3600, 86400, 86400),
        "seo_page": (0, 300, 3600, 86400),
        "sitemap": (0, 3600, 86400, 86400),
        "static_immutable": (31536000, 31536000, 0, 0),
    }
    browser, edge, swr, sie = table.get(kind, (0, 60, 300, 3600))
    if kind == "static_immutable":
        return {"Cache-Control": "public, max-age=31536000, immutable",
                "CDN-Cache-Control": "public, max-age=31536000, immutable"}
    return {
        "Cache-Control": f"public, max-age={browser}, "
                         f"stale-while-revalidate={swr}",
        "CDN-Cache-Control": f"public, max-age={edge}, "
                             f"stale-while-revalidate={swr}, "
                             f"stale-if-error={sie}",
    }


def etag_for(payload: bytes) -> str:
    return '"' + hashlib.sha256(payload).hexdigest()[:32] + '"'


# ------------------------------------------------------- capacity model
def offered_rps(concurrent_users: float, think_s: float,
                response_s: float = 0.2) -> float:
    """Little's law: each user cycles think+response per request."""
    return concurrent_users / (think_s + response_s)


def instances_needed(rps: float, per_instance_rps: float,
                     headroom: float = 0.65) -> int:
    """Size for peak at <=65% utilisation; queueing delay explodes
    past ~80% (M/M/1 wait multiplier 1/(1-rho))."""
    if per_instance_rps <= 0:
        raise ValueError("per_instance_rps must be positive")
    return max(1, math.ceil(rps / (per_instance_rps * headroom)))


def mongo_pool_per_worker(instances: int, workers_per_instance: int,
                          mongo_max_connections: int = 1500,
                          reserve_fraction: float = 0.5) -> int:
    """Total driver connections = instances x workers x pool, and
    must stay well under the cluster limit (Atlas tiers cap
    connections; exceeding it fails new instances at boot).
    Example: 100 instances x 1 worker, 1500 cap, 50% reserve
    -> pool 7, NOT the current default 100 (which would demand
    10,000 connections)."""
    procs = max(1, instances * workers_per_instance)
    usable = mongo_max_connections * (1 - reserve_fraction)
    return max(2, min(100, int(usable // procs)))


def ws_instances_needed(concurrent_sockets: int,
                        per_instance_sockets: int,
                        headroom: float = 0.7) -> int:
    return max(1, math.ceil(concurrent_sockets /
                            (per_instance_sockets * headroom)))


def capacity_model(concurrent_users: int, think_s: float = 10.0,
                   response_s: float = 0.2,
                   cdn_hit_ratio: float = 0.6,
                   cacheable_fraction: float = 0.63,
                   per_instance_rps: float = 60.0,
                   mongo_ops_per_origin_req: float = 4.0,
                   ws_fraction: float = 0.15,
                   per_instance_sockets: int = 800) -> dict:
    """Extrapolated sizing. Every input is an assumption, stated in
    docs/SCALING-100K-AR.md; per_instance_rps must be re-measured
    on production-shaped hardware before money is spent on it."""
    rps = offered_rps(concurrent_users, think_s, response_s)
    origin_rps = rps * (1 - cacheable_fraction * cdn_hit_ratio)
    return {
        "concurrent_users": concurrent_users,
        "offered_rps": round(rps),
        "origin_rps_after_cdn": round(origin_rps),
        "app_instances": instances_needed(origin_rps,
                                          per_instance_rps),
        "mongo_ops_per_s": round(origin_rps
                                 * mongo_ops_per_origin_req),
        "ws_sockets": round(concurrent_users * ws_fraction),
        "ws_instances": ws_instances_needed(
            int(concurrent_users * ws_fraction), per_instance_sockets),
        "mongo_pool_per_worker_at_this_scale": mongo_pool_per_worker(
            instances_needed(origin_rps, per_instance_rps), 1),
    }


def split_cdn_headers(cache_control: str) -> Optional[dict]:
    """Rewrite a legacy ``public, s-maxage=N[, stale-while-revalidate=M]``
    header into the browser/edge split (see cache_headers).

    Returns None when the header is not a shared-cacheable public one
    (private/no-store/missing s-maxage) so callers leave it untouched.
    This lets every existing route that sets s-maxage gain working
    stale-while-revalidate + stale-if-error on Cloudflare without
    editing each handler: s-maxage implies proxy-revalidate there,
    which silently disables stale serving."""
    if not cache_control or "public" not in cache_control:
        return None
    if "private" in cache_control or "no-store" in cache_control:
        return None
    directives = {}
    for part in cache_control.split(","):
        part = part.strip()
        if "=" in part:
            k, v = part.split("=", 1)
            directives[k.strip()] = v.strip()
        elif part:
            directives[part] = None
    try:
        edge = int(directives["s-maxage"])
    except (KeyError, TypeError, ValueError):
        return None
    try:
        swr = int(directives.get("stale-while-revalidate") or 300)
    except ValueError:
        swr = 300
    try:
        browser = int(directives.get("max-age") or 0)
    except ValueError:
        browser = 0
    # Immutable static assets keep their long browser TTL; dynamic
    # public API/SEO responses revalidate in the browser (max-age=0)
    # while the edge serves fresh-then-stale.
    if "immutable" in directives:
        return {"Cache-Control": cache_control,
                "CDN-Cache-Control": cache_control}
    return {
        "Cache-Control": (f"public, max-age={browser}, "
                          f"stale-while-revalidate={swr}"),
        "CDN-Cache-Control": (f"public, max-age={edge}, "
                              f"stale-while-revalidate={swr}, "
                              f"stale-if-error={max(edge * 10, 3600)}"),
    }


def deploy_cap(max_instances: int, concurrency: int) -> dict:
    """The hard in-flight ceiling a Cloud Run config imposes.

    10 x 80 = 800 was the old cap: at most 800 requests (HTTP +
    WebSockets, each socket holds a slot for its whole life) could
    be in flight across the ENTIRE fleet, whatever the code did;
    beyond it Cloud Run queues briefly then returns 429. The
    autoscaler also targets ~60% of concurrency, so it starts new
    instances around 48 in-flight per instance at concurrency 80 --
    max_instances, not concurrency, is the binding ceiling."""
    return {
        "max_instances": max_instances,
        "concurrency_per_instance": concurrency,
        "hard_inflight_cap": max_instances * concurrency,
        "autoscaler_target_inflight": int(
            max_instances * concurrency * 0.6),
    }


# Cloud Run Tier-1 list prices (instance-based billing), read from
# https://cloud.google.com/run/pricing on 2026-12-12. Estimates only:
# region tier, egress, CDN, Mongo and Redis are excluded.
_CR_VCPU_S = 0.000018
_CR_GIB_S = 0.000002
_MONTH_S = 730 * 3600


def capacity_table(concurrent_levels=(10_000, 100_000, 1_000_000),
                   *, duty_factor: float = 0.3, **model_kw) -> list:
    """capacity_model() rows + infra/cost class per level.

    duty_factor: average fleet size as a fraction of the peak-sized
    fleet (traffic is not peak 24/7); 0.3 is a planning assumption,
    not a measurement. Cost = app compute only, 1 vCPU/1 GiB
    instances at Tier-1 instance-based list prices."""
    rows = []
    for users in concurrent_levels:
        row = capacity_model(users, **model_kw)
        inst = row["app_instances"]
        peak_month = inst * (_CR_VCPU_S + _CR_GIB_S) * _MONTH_S
        row["app_compute_usd_month_at_duty"] = round(
            peak_month * duty_factor)
        row["app_compute_usd_month_peak_24x7"] = round(peak_month)
        # ~3 Redis ops per origin request (cache get, rate limit,
        # presence/bus amortised) -- planning factor, stated in doc.
        row["redis_ops_per_s_est"] = round(row["origin_rps_after_cdn"] * 3)
        row["mongo_connections_at_pool_floor"] = (
            inst * row["mongo_pool_per_worker_at_this_scale"])
        if users <= 10_000:
            row["infra_class"] = (
                "Cloud Run <=50 inst + managed Redis small + CDN + "
                "Mongo replica set M20-M30")
            row["cost_class"] = "tens-to-hundreds USD/mo compute"
        elif users <= 100_000:
            row["infra_class"] = (
                "Cloud Run ~160 inst (or ~80x 2vCPU) + Redis HA + "
                "CDN + Mongo M40-M50, secondary reads for public")
            row["cost_class"] = "low-thousands USD/mo compute"
        else:
            row["infra_class"] = (
                "Cloud Run ~1600 inst / multi-region + Redis "
                "Cluster + CDN tiered cache + Mongo sharded "
                "(writes) + separate WS gateway tier")
            row["cost_class"] = "tens-of-thousands USD/mo compute"
        rows.append(row)
    return rows


# Graceful-degradation contract: what sheds first, what never does.
# Order matters -- shed cheap/optional work before core journeys
# (browse, chat send, publish) ever see an error.
DEGRADATION_LADDER = (
    ("analytics_impressions", "buffer/drop; never block browse"),
    ("ai_features", "503 fast; core marketplace unaffected"),
    ("recommendations_personalisation", "serve generic/cached"),
    ("search_freshness", "CDN stale-while-revalidate / stale-if-error"),
    ("fanout_notifications", "queue (Streams) absorbs; delay, not loss"),
    ("browse_detail_reads", "CDN + Redis cache; stale over error"),
    ("chat_publish_auth", "last to shed: 503+Retry-After only at "
     "in-flight cap, never silent queueing"),
)


# Process-wide singletons (created lazily; env read once). All
# primitives share ONE Redis holder: one connection pool and one
# circuit breaker per worker process, instead of five pools whose
# sizes multiply silently across the fleet.
_singletons: dict = {}


def _shared_holder() -> _RedisHolder:
    return _singletons.setdefault(
        "holder", _RedisHolder(ScaleConfig.from_env()))


def shared_holder() -> _RedisHolder:
    """The one Redis pool/breaker, for primitives that live in
    their own modules (counter_batch) but must not open a second
    pool per worker."""
    return _shared_holder()


def get_cache() -> AsyncCache:
    return _singletons.setdefault(
        "cache", AsyncCache(holder=_shared_holder()))


def get_rate_limiter() -> RateLimiter:
    return _singletons.setdefault(
        "rl", RateLimiter(holder=_shared_holder()))


def get_queue() -> JobQueue:
    return _singletons.setdefault(
        "queue", JobQueue(holder=_shared_holder()))


def get_bus() -> EventBus:
    return _singletons.setdefault(
        "bus", EventBus(holder=_shared_holder()))


def get_presence() -> PresenceRegistry:
    return _singletons.setdefault(
        "presence", PresenceRegistry(holder=_shared_holder()))


def redis_status() -> str:
    return _shared_holder().status()


async def redis_ping(ttl_s: float = 2.0) -> bool:
    return await _shared_holder().ping(ttl_s)
