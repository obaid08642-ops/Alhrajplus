"""Scale foundation: tiers, leader election, role split, stateless audit.

Companion to scale_layer.py (cache / rate-limit / queue / bus /
presence primitives). This module owns the *deployment shape* for
>=10k concurrent users with a 100k target, so the arithmetic that
used to live only in cloudbuild comments is executable and tested:

* ``TIERS`` -- launch / growth (10k) / large (100k) configurations:
  Cloud Run substitutions for the API service, the separate
  WebSocket-gateway service and the queue-worker service, plus the
  exact env each service runs with. ``validate_tier`` checks the
  cross-service arithmetic (in-flight slots, Mongo connections
  across ALL services, WS slots vs concurrency) that silently
  breaks fleets when one number is raised alone.
* ``LeaderElector`` -- Redis lease (SET NX PX + owner-checked
  renew/release) so global background workers (digest, smart
  notifications, call expiry, media cleanup) run on exactly one
  process fleet-wide. Before this, WEB_CONCURRENCY=2 switched them
  OFF everywhere and no leader service was deployed, so they never
  ran in the production shape at all. Memory fallback exists for
  single-process dev/tests ONLY: electing from per-process memory
  in a fleet would make every instance a leader, so callers must
  only use it when Redis is configured or the process is alone
  (``leader_election_safe`` encodes that rule).
* Service roles (``SERVICE_ROLE=api|ws|worker|all``) -- the WS
  gateway separation: same image, role-gated admission. A socket
  holds a Cloud Run concurrency slot for its whole life and makes
  the instance instance-billed, so at growth tier sockets move to
  their own service with high concurrency; the API service then
  rejects WS upgrades (``WS_SEPARATED=1``) instead of letting them
  crowd out HTTP.
* ``audit_stateless`` / ``STATELESS_INVENTORY`` -- every piece of
  process-local state found in the audit, where it lives now, and
  an env checker that flags fleet-unsafe combinations (multi-
  instance without Redis, queue off at growth, pool fleet over the
  Mongo connection cap, manual leader on an autoscaled service).
* ``HOT_INDEXES`` -- declarative index spec for the hot sort/count
  paths that had no matching compound index; ensured at startup
  alongside the existing inline index block.
* ``PriorityJobQueue`` -- priority lanes (critical / normal / bulk),
  per-tenant fairness cap and backpressure admission on top of
  scale_layer.JobQueue (POST90 audit 2أ-5: queue fairness /
  noisy neighbour). One lane = one Redis Stream (normal keeps the
  legacy stream name) or one bounded memory queue, so bulk work
  can neither occupy critical's reserved capacity nor its worker
  slots; admission sheds bulk first, then normal, never critical
  by policy.

Nothing here imports server.py. Redis is lazy/optional throughout.
"""
from __future__ import annotations

import asyncio
import logging
import math
import os
import time
import uuid
from collections.abc import Mapping as _ABCMapping
from dataclasses import dataclass, field
from typing import Mapping, Optional

logger = logging.getLogger("haraj_plus.scale_foundation")

# ------------------------------------------------- malformed-config guards
# Env mappings, tier env dicts, queue policy / lane-cap overrides and
# job payloads are operator- or producer-supplied: a non-string env
# value, an inf/nan/huge-int number or a container where a scalar
# belongs must fail closed to the documented default, never crash
# boot/admission or stringify into a key/tenant. Valid values pass
# through unchanged.
def _env_map(env) -> dict:
    return env if isinstance(env, _ABCMapping) else {}


def _env_str(env, key: str, default: str = "") -> str:
    value = _env_map(env).get(key)
    return value if isinstance(value, str) else default


def _safe_int(value, default: int, lo=None, hi=None) -> int:
    if isinstance(value, bool):
        return default
    try:
        if isinstance(value, float):
            if not math.isfinite(value):
                return default
            value = int(value)
        elif isinstance(value, str):
            value = int(value.strip())
        elif not isinstance(value, int):
            return default
    except (TypeError, ValueError, OverflowError):
        return default
    if lo is not None:
        value = max(lo, value)
    if hi is not None:
        value = min(hi, value)
    return value


def _safe_ratio(value, default: float) -> float:
    if isinstance(value, bool):
        return default
    try:
        value = float(value)
    except (TypeError, ValueError, OverflowError):
        return default
    return value if math.isfinite(value) and 0.0 < value <= 1.0 \
        else default


def _safe_seconds(value, default: float, hi: float,
                  allow_zero: bool = False) -> float:
    if isinstance(value, bool):
        return default
    try:
        value = float(value)
    except (TypeError, ValueError, OverflowError):
        return default
    floor_ok = value >= 0.0 if allow_zero else value > 0.0
    return value if math.isfinite(value) and floor_ok \
        and value <= hi else default


# ------------------------------------------------------------------ tiers
# Sizing basis (docs/SCALING-10K-100K-FOUNDATION-AR.md): Little's law,
# think=10s, response=0.2s, 63% cacheable x 60% CDN hit => origin is
# ~62% of offered rps; 60 rps per 1-vCPU instance (UNMEASURED planning
# figure from scale_layer.capacity_model -- re-measure on prod-shaped
# hardware before spending); WS sockets = 15% of concurrent users;
# autoscaler targets ~60% of concurrency. max_instances is a ceiling
# for same-second bursts, not the steady fleet: steady instances come
# from capacity_model, the ceiling must also absorb the burst while
# new instances cold-start (min_instances + CDN stale + load-shed
# cover that gap; no ceiling alone fixes a true same-second spike).


@dataclass(frozen=True)
class ServiceTier:
    """One Cloud Run service's shape inside a tier."""

    cpu: int
    memory: str
    min_instances: int
    max_instances: int
    concurrency: int
    workers: int            # uvicorn workers per instance
    mongo_pool: int         # per worker process
    mongo_read_pool: int    # per worker; 0 = read client off
    env: Mapping = field(default_factory=dict)


@dataclass(frozen=True)
class Tier:
    name: str
    concurrent_users: int
    mongo_conn_limit: int   # assumed Atlas/cluster connection cap
    mongo_class: str
    redis_class: str
    api: ServiceTier
    ws: Optional[ServiceTier]      # None = sockets share the API service
    worker: Optional[ServiceTier]  # None = no separate queue workers
    notes: str = ""


def _queue_env() -> dict:
    """Priority-lane admission defaults (PriorityJobQueue policy).
    Same values on producers (api) and consumers (worker) so the
    shed thresholds a producer enforces match the lane capacities
    the worker drains; see QueuePolicy.from_env."""
    return {
        "JOB_QUEUE_BULK_SHED_RATIO": "0.70",
        "JOB_QUEUE_NORMAL_SHED_RATIO": "0.90",
        "JOB_QUEUE_TENANT_SHARE_CAP": "0.25",
        "JOB_QUEUE_FAIRNESS_PRESSURE_RATIO": "0.50",
    }


def _api_env(**over) -> dict:
    env = {
        "SERVICE_ROLE": "api",
        "BACKGROUND_WORKER_MODE": "auto",
        "JOB_QUEUE_MODE": "redis",
        **_queue_env(),
        "WS_PRESENCE_DIRECTED": "1",
        "MIGRATION_MODE": "inline",
        "REDIS_MAX_CONNECTIONS": "20",
    }
    env.update(over)
    return env


TIERS = {
    # Launch: today's cloudbuild defaults, made explicit. Sockets
    # share the API service (<= ~150 sockets at 1k concurrent);
    # queue workers separate as soon as REDIS_URL exists so fan-out
    # never competes with request CPU. Mongo 50x2x5=500 < 600 (M10).
    "launch": Tier(
        name="launch", concurrent_users=1_000, mongo_conn_limit=600,
        mongo_class="M10 replica set (3 members)",
        redis_class="managed Redis small, TLS, persistence off "
                    "(cache/presence rebuildable; streams need AOF "
                    "if queue durability matters)",
        api=ServiceTier(cpu=2, memory="2Gi", min_instances=1,
                        max_instances=50, concurrency=80, workers=2,
                        mongo_pool=5, mongo_read_pool=0,
                        env=_api_env(WS_SEPARATED="0",
                                     MAX_INFLIGHT_PER_WORKER="32",
                                     MAX_INFLIGHT_WRITE_RESERVE="8",
                                     WS_MAX_CONNS_GLOBAL="32")),
        ws=None,
        worker=ServiceTier(cpu=1, memory="1Gi", min_instances=1,
                           max_instances=5, concurrency=1, workers=1,
                           mongo_pool=5, mongo_read_pool=0,
                           env={"SERVICE_ROLE": "worker",
                                "JOB_QUEUE_MODE": "redis",
                                **_queue_env(),
                                "MIGRATION_MODE": "inline",
                                "REDIS_MAX_CONNECTIONS": "10",
                                "JOB_WORKER_CONCURRENCY": "8"}),
        notes="Hard in-flight cap 50x80=4,000 (autoscaler target "
              "~2,400). Redis secret is the gating owner step: "
              "without REDIS_URL readiness is 503 in production "
              "and every shared layer falls back to per-process "
              "memory (limits multiply by instance count).",
    ),
    # Growth = 10k concurrent. Origin ~610 rps => ~16 1-vCPU
    # instances steady, ceiling 200 for bursts. Sockets (~1,500)
    # split to the WS service: concurrency 250, 2 workers x 100
    # sockets = 200 admitted < 250 slots, timeout 3600, affinity.
    # Mongo: api 200x2x(3+2)=2,000... over an M20/M30 cap, so the
    # read pool is what must shrink first; see validate_tier --
    # growth therefore assumes M30+ (1,500) is NOT enough at the
    # ceiling and sets pools 2+1: 200x2x3=1,200 + ws 50x2x1=100 +
    # worker 10x5=50 = 1,350 < 1,500. Pool 2/worker with in-flight
    # 32 means Mongo wait-queueing under burst; that is the honest
    # trade for a 200-instance ceiling on M30 -- prefer raising
    # Mongo tier over raising pools.
    "growth": Tier(
        name="growth", concurrent_users=10_000, mongo_conn_limit=1500,
        mongo_class="M30 replica set, secondaryPreferred public reads",
        redis_class="managed Redis HA (1 primary + replica), "
                    ">=1GB, AOF for job streams",
        api=ServiceTier(cpu=2, memory="2Gi", min_instances=5,
                        max_instances=200, concurrency=80, workers=2,
                        mongo_pool=2, mongo_read_pool=1,
                        env=_api_env(WS_SEPARATED="1",
                                     MAX_INFLIGHT_PER_WORKER="32",
                                     MAX_INFLIGHT_WRITE_RESERVE="8",
                                     MIGRATION_MODE="job",
                                     REDIS_MAX_CONNECTIONS="10",
                                     REDIS_CHAT_MAX_CONNECTIONS="5",
                                     MONGO_READ_PREFERENCE=
                                     "secondaryPreferred")),
        ws=ServiceTier(cpu=2, memory="2Gi", min_instances=2,
                       max_instances=50, concurrency=250, workers=2,
                       mongo_pool=1, mongo_read_pool=0,
                       env={"SERVICE_ROLE": "ws",
                            "BACKGROUND_WORKER_MODE": "off",
                            "JOB_QUEUE_MODE": "off",
                            "WS_PRESENCE_DIRECTED": "1",
                            "WS_MAX_CONNS_GLOBAL": "100",
                            "MIGRATION_MODE": "job",
                            "REDIS_MAX_CONNECTIONS": "10",
                            "REDIS_CHAT_MAX_CONNECTIONS": "5",
                            "MAX_INFLIGHT_PER_WORKER": "0"}),
        worker=ServiceTier(cpu=1, memory="1Gi", min_instances=2,
                           max_instances=10, concurrency=1, workers=1,
                           mongo_pool=5, mongo_read_pool=0,
                           env={"SERVICE_ROLE": "worker",
                                "JOB_QUEUE_MODE": "redis",
                                **_queue_env(),
                                "MIGRATION_MODE": "job",
                                "REDIS_MAX_CONNECTIONS": "10",
                                "JOB_WORKER_CONCURRENCY": "8"}),
        notes="API hard cap 200x80=16,000 slots; WS cap 50x250="
              "12,500 sockets (need ~1,500 steady, headroom for "
              "reconnect storms). Clients must be pointed at the "
              "WS service origin (wss://ws.<domain>) before "
              "WS_SEPARATED=1, or chat breaks -- owner/client step.",
    ),
    # Large = 100k concurrent. Origin ~6,100 rps => ~157 1-vCPU /
    # ~80 2-vCPU instances steady; ceiling 500. Sockets ~15,000:
    # WS service concurrency 500, 2x200 admitted. Mongo pools
    # 1+1: api 500x2x2=2,000 + ws 100x2x1=200 + worker 20x5=100
    # = 2,300 < 3,000 (M40/M50 class). Pool 1/worker is a smell
    # that the fleet ceiling, not steady load, sizes connections:
    # at the steady ~80 instances the same pools use 320. If
    # wait-queue timeouts appear, raise Mongo tier / cut ceiling,
    # never raise pool alone.
    "large": Tier(
        name="large", concurrent_users=100_000, mongo_conn_limit=3000,
        mongo_class="M40-M50 replica set (shard only on proven "
                    "primary write saturation)",
        redis_class="Redis HA/cluster, >=4GB, AOF; bus sharding "
                    "WS_BUS_SHARDS=8 with presence-directed publish",
        api=ServiceTier(cpu=2, memory="4Gi", min_instances=20,
                        max_instances=500, concurrency=80, workers=2,
                        mongo_pool=1, mongo_read_pool=1,
                        env=_api_env(WS_SEPARATED="1",
                                     MAX_INFLIGHT_PER_WORKER="32",
                                     MAX_INFLIGHT_WRITE_RESERVE="8",
                                     MIGRATION_MODE="job",
                                     REDIS_MAX_CONNECTIONS="3",
                                     REDIS_CHAT_MAX_CONNECTIONS="3",
                                     MONGO_READ_PREFERENCE=
                                     "secondaryPreferred",
                                     WS_BUS_SHARDS="8")),
        ws=ServiceTier(cpu=2, memory="4Gi", min_instances=10,
                       max_instances=100, concurrency=500, workers=2,
                       mongo_pool=1, mongo_read_pool=0,
                       env={"SERVICE_ROLE": "ws",
                            "BACKGROUND_WORKER_MODE": "off",
                            "JOB_QUEUE_MODE": "off",
                            "WS_PRESENCE_DIRECTED": "1",
                            "WS_MAX_CONNS_GLOBAL": "200",
                            "WS_BUS_SHARDS": "8",
                            "MIGRATION_MODE": "job",
                            "REDIS_MAX_CONNECTIONS": "3",
                            "REDIS_CHAT_MAX_CONNECTIONS": "3",
                            "MAX_INFLIGHT_PER_WORKER": "0"}),
        worker=ServiceTier(cpu=2, memory="2Gi", min_instances=5,
                           max_instances=20, concurrency=1, workers=1,
                           mongo_pool=5, mongo_read_pool=0,
                           env={"SERVICE_ROLE": "worker",
                                "JOB_QUEUE_MODE": "redis",
                                **_queue_env(),
                                "MIGRATION_MODE": "job",
                                "REDIS_MAX_CONNECTIONS": "10",
                                "JOB_WORKER_CONCURRENCY": "16"}),
        notes="API hard cap 500x80=40,000 slots vs 100k concurrent "
              "users: correct ONLY because think-time means ~9,800 "
              "rps offered and CDN absorbs ~38%; a same-second "
              "100k burst sheds reads (503+Retry-After, CDN stale) "
              "by design. Search on Mongo text+regex is the next "
              "ceiling after this tier, not instance count.",
    ),
}


def tier_env(service: ServiceTier) -> dict:
    """Full env for a service: shape-derived + tier-declared."""
    env = {
        "WEB_CONCURRENCY": str(service.workers),
        "MONGO_MAX_POOL_SIZE": str(service.mongo_pool),
        "MONGO_MIN_POOL_SIZE": str(min(2, service.mongo_pool)),
        "MONGO_WAIT_QUEUE_MS": "10000",
    }
    if service.mongo_read_pool:
        env["MONGO_READ_POOL_SIZE"] = str(service.mongo_read_pool)
    env.update(service.env)
    return env


def cloudbuild_substitutions(tier: Tier, service: str = "api") -> dict:
    """Substitutions for cloudbuild.yaml (api) / the ws+worker
    deploy configs. Values are strings, as Cloud Build requires."""
    svc = getattr(tier, service)
    if svc is None:
        raise ValueError(f"tier {tier.name} has no {service} service")
    return {
        "_CPU": str(svc.cpu),
        "_MEMORY": svc.memory,
        "_MIN_INSTANCES": str(svc.min_instances),
        "_MAX_INSTANCES": str(svc.max_instances),
        "_CONCURRENCY": str(svc.concurrency),
        "_SCALE_TIER": tier.name,
        "_SERVICE_ROLE": service if service != "api" else "api",
    }


def mongo_connections(tier: Tier) -> int:
    """Worst-case driver connections if every service hits its
    ceiling at once -- the number that must stay under the cluster
    cap, because autoscaling to the ceiling is exactly when the
    database can least afford connection failures."""
    total = 0
    for svc in (tier.api, tier.ws, tier.worker):
        if svc is None:
            continue
        total += (svc.max_instances * svc.workers
                  * (svc.mongo_pool + svc.mongo_read_pool))
    return total


def validate_tier(tier: Tier) -> dict:
    """Cross-service arithmetic checks. Returns errors (fleet would
    break), warnings (works, with a named trade-off), and the
    derived capacity numbers for the doc/runbook."""
    errors, warnings = [], []
    api = tier.api
    inflight = _safe_int(_env_map(api.env).get(
        "MAX_INFLIGHT_PER_WORKER", "0"), 0, lo=0)
    if inflight and inflight * api.workers > api.concurrency:
        errors.append(
            f"api admitted in-flight {inflight}x{api.workers}="
            f"{inflight * api.workers} exceeds Cloud Run concurrency "
            f"{api.concurrency}: load-shed would never fire before "
            "the platform queues/429s")
    if api.workers > api.cpu:
        warnings.append(
            f"api workers {api.workers} > cpu {api.cpu}: asyncio "
            "workers are single-threaded; extra workers only add "
            "pool connections and memory")
    conns = mongo_connections(tier)
    if conns > tier.mongo_conn_limit:
        errors.append(
            f"Mongo connections at ceiling {conns} > assumed cap "
            f"{tier.mongo_conn_limit} ({tier.mongo_class}): lower "
            "pools/ceilings or raise the Mongo tier")
    for name, svc in (("api", tier.api), ("ws", tier.ws),
                      ("worker", tier.worker)):
        if svc is not None and svc.mongo_pool < 2 and name == "api":
            warnings.append(
                f"{name} mongo_pool={svc.mongo_pool}/worker: burst "
                "requests queue on the driver wait queue; watch "
                "waitQueueTimeoutMS errors as the signal to raise "
                "the Mongo tier, not the pool alone")
    ws_svc = tier.ws or tier.api
    ws_cap = _safe_int(_env_map(ws_svc.env).get(
        "WS_MAX_CONNS_GLOBAL", "0"), 0, lo=0)
    if ws_cap and ws_cap * ws_svc.workers > ws_svc.concurrency:
        errors.append(
            f"WS admitted sockets {ws_cap}x{ws_svc.workers} exceed "
            f"concurrency {ws_svc.concurrency} on the socket-"
            "holding service")
    if tier.ws is not None and _env_str(tier.api.env, "WS_SEPARATED") != "1":
        errors.append("ws service exists but api WS_SEPARATED != 1: "
                      "sockets would still land on the API fleet")
    redis_conns = 0
    for svc_name, svc in (("api", tier.api), ("ws", tier.ws),
                          ("worker", tier.worker)):
        if svc is None:
            continue
        per_worker = _safe_int(_env_map(svc.env).get(
            "REDIS_MAX_CONNECTIONS", "20"), 20, lo=0)
        chat = _safe_int(_env_map(svc.env).get(
            "REDIS_CHAT_MAX_CONNECTIONS", "10"), 10, lo=0)
        # Extra pools per worker: leader lease (api, 2), chat hub
        # publish pool + pub/sub (socket services), bus pub/sub (2).
        overhead = 0
        if svc_name == "api":
            overhead = 2 + (chat + 2 if tier.ws is None else 0)
        elif svc_name == "ws":
            overhead = chat + 4
        redis_conns += svc.max_instances * svc.workers \
            * (per_worker + overhead)
    if redis_conns > 8000:
        warnings.append(
            f"Redis connections at ceiling ~{redis_conns} approach "
            "the default maxclients=10000: lower "
            "REDIS_MAX_CONNECTIONS per worker or raise maxclients "
            "on the managed Redis")
    if tier.name in ("growth", "large") and \
            _env_str(tier.api.env, "MIGRATION_MODE") != "job":
        errors.append(
            f"tier {tier.name} api MIGRATION_MODE != job: every "
            "instance would run index builds/backfills at boot")
    if tier.worker is not None and \
            _env_str(tier.api.env, "JOB_QUEUE_MODE") != "redis":
        errors.append("worker service exists but api JOB_QUEUE_MODE "
                      "!= redis: enqueued jobs would never be seen "
                      "by the workers")
    return {
        "tier": tier.name,
        "errors": errors,
        "warnings": warnings,
        "api_hard_inflight_cap": api.max_instances * api.concurrency,
        "api_autoscaler_target": int(
            api.max_instances * api.concurrency * 0.6),
        "ws_socket_cap": (ws_svc.max_instances * ws_svc.concurrency),
        "mongo_connections_at_ceiling": conns,
        "mongo_conn_limit_assumed": tier.mongo_conn_limit,
        "redis_connections_at_ceiling": redis_conns,
    }


# ------------------------------------------------------------- leader lease
_RENEW_LUA = """
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0
"""
_RELEASE_LUA = """
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
"""


class LeaderElector:
    """One fleet-wide runner for global background workers.

    Redis lease with owner token: acquire is SET NX PX, renew and
    release are owner-checked Lua (a paused ex-leader must not
    renew or delete the new leader's lease). Lease expiry is the
    failover mechanism: if the leader dies, another instance takes
    over within ``lease_ms``. Workers must still be idempotent --
    a leader paused longer than the lease (GC, CPU starvation)
    can briefly overlap its successor; the digest claim, call-
    expiry atomic claim and notification dedupe keys already
    provide that.

    ``redis_client`` is injectable for tests. Without Redis the
    elector is process-local memory: correct for one process,
    WRONG for a fleet (every instance would lead). Callers gate
    on ``leader_election_safe``.
    """

    def __init__(self, name: str = "background-workers",
                 redis_client=None, redis_url: str = "",
                 lease_ms: int = 30_000):
        if isinstance(name, str) and name:
            safe_name = name
        elif isinstance(name, int) and not isinstance(name, bool):
            safe_name = str(name)
        else:
            safe_name = "background-workers"
        self.key = f"hp:v2:leader:{safe_name}"
        self.owner = uuid.uuid4().hex
        self.lease_ms = _safe_int(lease_ms, 30_000,
                                  lo=5_000, hi=3_600_000)
        self._client = redis_client
        self._url = redis_url if isinstance(redis_url, str) \
            and redis_url else \
            os.environ.get("REDIS_URL", "").strip()
        self._mem_owner: Optional[str] = None
        self._mem_expires = 0.0
        self.is_leader = False

    @property
    def backend(self) -> str:
        return "redis" if (self._client is not None or self._url) \
            else "memory"

    def _redis(self):
        if self._client is None and self._url:
            import redis.asyncio as redis_async
            self._client = redis_async.Redis.from_url(
                self._url, decode_responses=True,
                socket_connect_timeout=1.0, socket_timeout=2.0,
                health_check_interval=30, max_connections=2)
        return self._client

    async def try_acquire(self) -> bool:
        client = self._redis()
        if client is None:
            now = time.monotonic()
            if self._mem_owner in (None, self.owner) or \
                    now >= self._mem_expires:
                self._mem_owner = self.owner
                self._mem_expires = now + self.lease_ms / 1000
                self.is_leader = True
            else:
                self.is_leader = False
            return self.is_leader
        try:
            got = await client.set(self.key, self.owner, nx=True,
                                   px=self.lease_ms)
            self.is_leader = bool(got)
        except Exception:
            # Redis down: do NOT self-elect. Duplicate digests are
            # worse than a delayed digest; the next poll retries.
            logger.warning("[leader] acquire failed; not leading",
                           exc_info=True)
            self.is_leader = False
        return self.is_leader

    async def renew(self) -> bool:
        if not self.is_leader:
            return False
        client = self._redis()
        if client is None:
            if self._mem_owner == self.owner:
                self._mem_expires = (time.monotonic()
                                     + self.lease_ms / 1000)
                return True
            self.is_leader = False
            return False
        try:
            ok = await client.eval(_RENEW_LUA, 1, self.key,
                                   self.owner, self.lease_ms)
            self.is_leader = bool(ok)
        except Exception:
            logger.warning("[leader] renew failed; stepping down",
                           exc_info=True)
            self.is_leader = False
        return self.is_leader

    async def release(self) -> None:
        client = self._redis()
        was = self.is_leader
        self.is_leader = False
        if client is None:
            if self._mem_owner == self.owner:
                self._mem_owner = None
            return
        if not was:
            return
        try:
            await client.eval(_RELEASE_LUA, 1, self.key, self.owner)
        except Exception:
            logger.debug("[leader] release failed; lease will "
                         "expire", exc_info=True)


def leader_election_safe(env: Optional[Mapping] = None) -> tuple:
    """(safe, reason): may this process run global workers under
    BACKGROUND_WORKER_MODE=auto? Only with Redis (fleet lease) or
    provably alone (single worker, no fleet signal)."""
    env = _env_map(os.environ if env is None else env)
    mode = (_env_str(env, "BACKGROUND_WORKER_MODE", "auto")
            or "auto").strip().lower()
    if mode in ("off", "false", "no", "0", "disabled"):
        return False, "BACKGROUND_WORKER_MODE=off"
    if mode in ("leader", "on", "true", "yes", "1"):
        return True, "manual leader assertion (operator-owned)"
    if _env_str(env, "REDIS_URL").strip():
        return True, "auto: Redis leader lease"
    workers = (_env_str(env, "WEB_CONCURRENCY", "1")
               or "1").strip()
    if workers.isdigit() and len(workers) <= 10 \
            and int(workers) <= 1 and \
            not _env_str(env, "K_SERVICE").strip():
        return True, "auto: single local process (memory lease)"
    return False, ("auto without REDIS_URL in a fleet shape: "
                   "memory election would make every instance a "
                   "leader; workers stay off (fail closed)")


# -------------------------------------------------------------- service role
WS_PATHS = ("/api/ws/chat", "/api/ws/auctions")
_HEALTH_PATHS = ("/health", "/api/health", "/api/health/ready", "/")


def service_role(env: Optional[Mapping] = None) -> str:
    env = _env_map(os.environ if env is None else env)
    role = (_env_str(env, "SERVICE_ROLE", "all")
            or "all").strip().lower()
    return role if role in ("api", "ws", "worker", "all") else "all"


def role_allows(role: str, scope_type: str, path: str,
                ws_separated: bool = False) -> bool:
    """Admission predicate for the role split (same image).

    * all    -- today's combined service; everything allowed.
    * api    -- HTTP only once ws_separated; WS upgrades rejected
                so sockets cannot crowd out request slots.
    * ws     -- sockets + health only; the gateway must not serve
                the REST surface (smaller blast radius, its
                concurrency/memory are sized for sockets).
    * worker -- health only (it is not an HTTP service at all;
                the predicate exists so a misrouted request fails
                loudly instead of doing API work on worker CPU).
    """
    path = path if isinstance(path, str) else ""
    is_ws = scope_type == "websocket" or path.startswith(WS_PATHS)
    if path in _HEALTH_PATHS:
        return True
    if role == "all":
        return True
    if role == "api":
        return not (is_ws and ws_separated)
    if role == "ws":
        return is_ws
    # worker, and any unknown/malformed role: fail closed (health
    # above still answers so the misroute is visible, not served).
    return False


# --------------------------------------------------------- stateless audit
# Every process-local state found auditing server.py / chat_hub.py /
# scale_layer.py, and its fleet verdict. "local-ok" = bounded cache
# whose loss/staleness is harmless; "shared" = moved to Redis/Mongo;
# "local-by-design" = socket registry (a socket lives on one
# instance; fan-out reaches it via Redis); "gap" = still local and
# named here so it is a decision, not an accident.
STATELESS_INVENTORY = (
    ("auth sessions", "JWT bearer + httpOnly cookie, no server "
     "session store", "stateless"),
    ("uploads/media", "Cloudinary direct; no local disk writes "
     "in request paths (tmp only for AI probe)", "stateless"),
    ("listings cache", "async Redis generation-scoped scopes "
     "(listings:<cc>) + 1000-entry pre-serialized memory tier, "
     "60s TTL, O(1) generation invalidation", "shared when "
     "REDIS_URL set (Phase 2: legacy sync client + SCAN thread "
     "removed)"),
    ("rate limits", "scale_layer RateLimiter, Redis Lua fixed "
     "window; memory fallback multiplies limit by instances",
     "shared when REDIS_URL set"),
    ("job queue", "Redis Streams consumer group + DLQ per "
     "priority lane (critical/normal/bulk, normal = legacy "
     "stream); per-tenant fairness cap + backpressure admission "
     "(shed bulk, then normal, never critical by policy); memory "
     "fallback bounded per lane with shed counters", "shared "
     "when JOB_QUEUE_MODE=redis + worker service deployed"),
    ("chat sockets", "ChatHub local registry + Redis Pub/Sub "
     "fan-out + TTL presence registry", "local-by-design"),
    ("auction sockets", "local registry; events now also "
     "published on the scale EventBus for cross-instance "
     "watchers (was local-only: bids invisible across instances)",
     "local-by-design + shared fan-out"),
    ("presence expiry", "per-instance sweep of LOCAL sockets; "
     "must run everywhere, never leader-gated", "local-by-design"),
    ("global bg workers", "digest/smart-notif/call-expiry/media "
     "cleanup under Redis leader lease (auto mode)", "shared"),
    ("impression buffer", "in-process batch flush; loss on "
     "instance death = lost view counts, never user-visible",
     "local-ok (analytics shed first)"),
    ("metrics counters", "per-process rolling window for admin "
     "_metrics; resets on restart, not fleet-aggregated",
     "local-ok (ops signal only)"),
    ("banned words / site controls / feature flags", "Mongo-"
     "backed with short in-process caches; convergence within "
     "cache TTL per instance", "local-ok"),
    ("startup indexes/backfills", "~200 create_index + backfills "
     "extracted to run_migrations(); MIGRATION_MODE=job at "
     "growth/large tiers skips them on services, one-shot job "
     "(scale_migrate.py / cloudbuild-migrate.yaml) runs them "
     "once per deploy and exits non-zero on failure",
     "shared (job) at growth+; inline only at launch"),
    ("auction seq", "per-process monotonic per listing; remote "
     "events carry origin seq, clients treat snapshot as truth "
     "on reconnect", "local-ok"),
)


def audit_stateless(env: Optional[Mapping] = None) -> list:
    """Fleet-unsafe env combinations, as findings with severity.
    Pure function of env so deploy tooling/tests can run it before
    a revision ships; readiness can surface the count."""
    env = _env_map(os.environ if env is None else env)
    findings = []

    def add(sev, code, msg):
        findings.append({"severity": sev, "code": code,
                         "message": msg})

    prod = (_env_str(env, "APP_ENV", "production")
            or "production").strip().lower() \
        not in ("test", "dev", "development", "local")
    fleet = bool(_env_str(env, "K_SERVICE").strip()) or \
        (_env_str(env, "WEB_CONCURRENCY", "1")
         or "1").strip() not in ("", "1")
    redis = bool(_env_str(env, "REDIS_URL").strip())
    tier = _env_str(env, "SCALE_TIER").strip().lower()
    if prod and fleet and not redis:
        add("critical", "no-redis-fleet",
            "multi-instance production without REDIS_URL: cache, "
            "rate limits, presence and chat fan-out are per-"
            "process; limits multiply by instance count and "
            "cross-instance chat/auction events are lost")
    if tier in ("growth", "large"):
        if (_env_str(env, "JOB_QUEUE_MODE", "off")
                or "off") != "redis":
            add("critical", "queue-off-at-tier",
                f"SCALE_TIER={tier} but JOB_QUEUE_MODE != redis: "
                "fan-out runs as fire-and-forget tasks on request "
                "instances and is lost on restart")
        if (_env_str(env, "WS_SEPARATED", "0") or "0") != "1" and \
                service_role(env) == "api":
            add("warning", "ws-not-separated",
                f"SCALE_TIER={tier} api service still accepts "
                "sockets: each holds a concurrency slot for its "
                "life and instance-bills the container")
        if (_env_str(env, "MIGRATION_MODE", "inline")
                or "inline") != "job":
            add("warning", "migrations-inline-at-tier",
                f"SCALE_TIER={tier} but MIGRATION_MODE != job: "
                "every instance runs ~200 index builds + "
                "backfills at boot; run cloudbuild-migrate.yaml "
                "once per deploy instead")
        if not _env_str(env, "MONGO_READ_PREFERENCE").strip() \
                and service_role(env) == "api":
            add("warning", "no-read-preference",
                "public browse/search reads still hit the primary; "
                "set MONGO_READ_PREFERENCE=secondaryPreferred "
                "(replica set required)")
    mode = (_env_str(env, "BACKGROUND_WORKER_MODE", "auto")
            or "auto").strip().lower()
    if mode == "leader" and _env_str(env, "K_SERVICE").strip():
        add("warning", "manual-leader-on-autoscaled",
            "BACKGROUND_WORKER_MODE=leader on an autoscaled Cloud "
            "Run service: every instance asserts leadership; use "
            "auto (Redis lease) instead")
    pool = _env_str(env, "MONGO_MAX_POOL_SIZE").strip()
    if prod and fleet and pool.isdigit() and len(pool) <= 10 \
            and int(pool) >= 50:
        add("warning", "mongo-pool-fleet",
            f"MONGO_MAX_POOL_SIZE={pool}/worker in a fleet: total "
            "connections = instances x workers x pool (plus read "
            "pool); size from the tier table, not the driver "
            "default of 100")
    safe, reason = leader_election_safe(env)
    if prod and not safe and mode == "auto":
        add("warning", "bg-workers-off", reason)
    return findings


# ---------------------------------------------------------------- indexes
# Hot paths without a matching compound index (audit 2026-12-12):
# browse sort=price_asc/desc/popular filters country+status
# (+category) then sorts is_boosted+price/views -- existing indexes
# cover boosted+created only, so price/popular sorts scanned the
# country feed and sorted in memory. Unread badges count
# messages/notifications by receiver/user + read flag. Names are
# explicit so index builds are identifiable in Atlas.
HOT_INDEXES = (
    ("listings",
     [("country_code", 1), ("status", 1), ("category", 1),
      ("is_boosted", -1), ("price", 1)],
     "discover_country_status_category_boosted_price"),
    ("listings",
     [("country_code", 1), ("status", 1),
      ("is_boosted", -1), ("price", 1)],
     "discover_country_status_boosted_price"),
    ("listings",
     [("country_code", 1), ("status", 1),
      ("is_boosted", -1), ("views", -1)],
     "discover_country_status_boosted_views"),
    ("messages",
     [("receiver_id", 1), ("read", 1), ("country_code", 1)],
     "messages_receiver_unread_country"),
    ("notifications",
     [("user_id", 1), ("read", 1), ("ts", -1)],
     "notifications_user_unread_ts"),
)


async def ensure_hot_indexes(db) -> dict:
    """Create HOT_INDEXES best-effort; returns {created, failed}.
    Same contract as server.py's _safe_index: a failed build is
    logged and counted, never crashes startup."""
    created, failed = 0, []
    for coll_name, keys, name in HOT_INDEXES:
        try:
            await db[coll_name].create_index(keys, name=name)
            created += 1
        except Exception as exc:  # noqa: BLE001 - best-effort
            logger.warning("[scale] hot index %s failed: %s",
                           name, exc)
            failed.append(name)
    return {"created": created, "failed": failed}


async def run_leader_supervisor(elector: LeaderElector,
                                start_workers, stop_workers,
                                poll_s: float = 10.0,
                                stop: Optional[asyncio.Event] = None):
    """Drive global workers from the lease: start on acquire,
    renew at lease/3, stop on loss, retry acquire on poll.

    start_workers/stop_workers are async callables owning the
    actual tasks. Renewal failure stops workers BEFORE another
    instance can acquire (lease still held until expiry), which
    is what makes overlap a paused-process edge case rather than
    the normal failover path."""
    leading = False
    renew_every = max(2.0, elector.lease_ms / 3000)
    try:
        while stop is None or not stop.is_set():
            if not leading:
                if await elector.try_acquire():
                    leading = True
                    logger.info("[leader] acquired %s", elector.key)
                    await start_workers()
                else:
                    await _sleep_or_stop(poll_s, stop)
                    continue
            await _sleep_or_stop(renew_every, stop)
            if stop is not None and stop.is_set():
                break
            if not await elector.renew():
                logger.warning("[leader] lease lost; stopping "
                               "global workers")
                leading = False
                await stop_workers()
    finally:
        if leading:
            await stop_workers()
            await elector.release()


async def _sleep_or_stop(seconds: float,
                         stop: Optional[asyncio.Event]) -> None:
    if stop is None:
        await asyncio.sleep(seconds)
        return
    try:
        await asyncio.wait_for(stop.wait(), timeout=seconds)
    except asyncio.TimeoutError:
        pass


# ------------------------------------------------- priority queue lanes
# POST90 audit 2أ-5: the single-stream JobQueue had no fairness --
# a digest/report burst (or one country's publish burst) occupied
# the same stream and the same worker slots as chat/notification
# fan-out, and the only bound was the stream MAXLEN trim, which
# silently drops the OLDEST entries regardless of importance.
#
# Design (composition, scale_layer.JobQueue is untouched):
# * Three lanes, one JobQueue each. Redis: one Stream per lane --
#   normal KEEPS the legacy stream name (hp:v2:jobs) so jobs
#   enqueued before this change still drain; critical/bulk are
#   hp:v2:jobs:critical / :bulk, each with its own consumer group
#   state and :dlq. Memory: one bounded asyncio queue per lane.
# * Capacity is RESERVED per lane by splitting the existing budget
#   (queue_maxlen / queue_memory_cap) 25/50/25 critical/normal/
#   bulk: total Redis/memory footprint does not grow, and a full
#   bulk lane physically cannot consume critical's slots. The
#   trade-off is explicit: normal's hard ceiling drops from the
#   whole budget to its half -- that reservation is the point.
# * Admission (enqueue side) is the backpressure signal:
#   bulk sheds at >=70% of its cap (or when a higher lane is at
#   its shed ratio -- system pressure sheds bulk first), normal
#   at >=90%, critical is NEVER shed by policy (only the lane's
#   hard physical bound / dedupe can refuse it, exactly as
#   before). Decisions carry reason + retry_after_s so producers
#   (digest/report schedulers) can slow down instead of retrying
#   into the shed.
# * Per-tenant fairness: tenant = explicit arg, else payload
#   tenant_id/country_code/country/seller_id/user_id, else
#   "global". A tenant that took > tenant_share_cap (25%) of a
#   lane's admitted enqueues in the current window is shed from
#   normal/bulk -- but ONLY under contention: lane depth at/above
#   fairness_pressure_ratio AND another tenant present in the
#   window. A single-country launch (Egypt-first) must not shed
#   its only tenant at 25% of an otherwise empty lane; and when a
#   second tenant arrives after a flood, the flooder is capped
#   from then on, preserving the headroom above the shed ratios
#   for the newcomer. Critical is exempt from fairness shedding:
#   chat/security work is delayed by lane capacity, never dropped
#   to punish a noisy tenant.
# * Depth: memory = exact local qsize. Redis = consumer-group
#   lag+pending (XINFO GROUPS), NOT XLEN -- acked entries stay in
#   the stream until MAXLEN trim, so XLEN would report a drained
#   queue as permanently full and shed bulk forever. No group yet
#   => nothing consumed => XLEN is the true depth. Depth is
#   cached depth_cache_s per lane and incremented locally on
#   admit; under a fleet each producer's view is approximate
#   (overshoot bounded by producers x rate x cache TTL), which is
#   why shed ratios sit below the hard caps. Depth read failure
#   fails OPEN on last-known depth: the underlying bounded queue
#   / MAXLEN is the backstop, and a Redis blip must not shed
#   critical-adjacent work on stale numbers.
# * Consumption: worker concurrency is partitioned per lane
#   (lane_concurrency) instead of one shared pool -- a bulk job
#   holding a slot can never block a critical job from starting.
#   The partition is static (not work-conserving): an idle bulk
#   lane's slot stays idle. That waste is bounded (bulk gets
#   ~1/8) and buys a hard guarantee that critical always has
#   slots the moment it arrives; borrowing would reintroduce
#   head-of-line blocking by long bulk jobs, which cannot be
#   preempted.
LANES = ("critical", "normal", "bulk")

# Job-type prefix -> lane. Classification is by the work's
# user-visible urgency, not its producer: chat/notification/
# security delivery is felt in seconds, digests/reports in hours.
_CRITICAL_PREFIXES = ("chat", "notification", "notify", "security",
                      "auth", "otp", "call")
_BULK_PREFIXES = ("digest", "report", "export", "analytics",
                  "broadcast", "newsletter", "reindex", "backfill",
                  "seo_", "archive")
_TENANT_PAYLOAD_KEYS = ("tenant_id", "country_code", "country",
                        "seller_id", "user_id")
# Share of the existing queue budget reserved per lane.
_LANE_BUDGET_SHARE = {"critical": 0.25, "normal": 0.50, "bulk": 0.25}


def classify_lane(job_type: str, explicit: Optional[str] = None) -> str:
    """Lane for a job type; explicit lane wins (validated)."""
    if explicit:
        if not isinstance(explicit, str):
            raise ValueError(f"unknown queue lane {explicit!r}; "
                             f"expected one of {LANES}")
        lane = explicit.strip().lower()
        if lane not in LANES:
            raise ValueError(f"unknown queue lane {explicit!r}; "
                             f"expected one of {LANES}")
        return lane
    name = (job_type if isinstance(job_type, str) else "") \
        .strip().lower().replace("-", "_")
    if name.startswith(_CRITICAL_PREFIXES):
        return "critical"
    if name.startswith(_BULK_PREFIXES):
        return "bulk"
    return "normal"


def tenant_of(payload: Optional[dict], explicit: str = "") -> str:
    """Fairness tenant: explicit arg, else the first tenant-ish
    payload field (country is the platform's isolation unit),
    else the shared "global" bucket."""
    if isinstance(explicit, str) and explicit:
        return explicit[:64]
    if isinstance(explicit, int) \
            and not isinstance(explicit, bool) and explicit:
        return str(explicit)[:64]
    for key in _TENANT_PAYLOAD_KEYS:
        value = _env_map(payload).get(key)
        if isinstance(value, str) and value:
            return value[:64]
        if isinstance(value, int) \
                and not isinstance(value, bool) and value:
            return str(value)[:64]
    return "global"


def lane_concurrency(total: int) -> dict:
    """Partition worker slots per lane: bulk ~1/8 (progress, never
    dominance), the rest split critical-first. total>=3 sums to
    total; total<3 gives every lane 1 (oversubscribed, but no lane
    starves outright on a tiny worker)."""
    total = _safe_int(total, 0, hi=4096)
    if total < 3:
        return {lane: 1 for lane in LANES}
    bulk = max(1, total // 8)
    rest = total - bulk
    critical = -(-rest // 2)  # ceil: critical wins the odd slot
    return {"critical": critical, "normal": rest - critical,
            "bulk": bulk}


def _env_ratio(name: str, default: float) -> float:
    try:
        value = float(os.environ.get(name, "") or default)
    except (TypeError, ValueError):
        return default
    return value if 0.0 < value <= 1.0 else default


@dataclass(frozen=True)
class QueuePolicy:
    bulk_shed_ratio: float = 0.70
    normal_shed_ratio: float = 0.90
    warn_ratio: float = 0.50
    tenant_share_cap: float = 0.25
    tenant_min_floor: int = 20      # window admits before cap bites
    fairness_window_s: float = 60.0
    fairness_pressure_ratio: float = 0.50
    depth_cache_s: float = 1.0

    def __post_init__(self):
        # Direct construction is operator config too: a nan/inf or
        # out-of-range ratio would silently disable shedding
        # (ratio >= nan is False) or shed everything (ratio <= 0).
        for field_name, default in (
                ("bulk_shed_ratio", 0.70),
                ("normal_shed_ratio", 0.90),
                ("warn_ratio", 0.50),
                ("tenant_share_cap", 0.25),
                ("fairness_pressure_ratio", 0.50)):
            object.__setattr__(
                self, field_name,
                _safe_ratio(getattr(self, field_name), default))
        object.__setattr__(self, "tenant_min_floor", _safe_int(
            self.tenant_min_floor, 20, lo=0, hi=1_000_000))
        object.__setattr__(self, "fairness_window_s", _safe_seconds(
            self.fairness_window_s, 60.0, hi=86_400.0))
        object.__setattr__(self, "depth_cache_s", _safe_seconds(
            self.depth_cache_s, 1.0, hi=3_600.0, allow_zero=True))

    @classmethod
    def from_env(cls) -> "QueuePolicy":
        return cls(
            bulk_shed_ratio=_env_ratio(
                "JOB_QUEUE_BULK_SHED_RATIO", 0.70),
            normal_shed_ratio=_env_ratio(
                "JOB_QUEUE_NORMAL_SHED_RATIO", 0.90),
            tenant_share_cap=_env_ratio(
                "JOB_QUEUE_TENANT_SHARE_CAP", 0.25),
            fairness_pressure_ratio=_env_ratio(
                "JOB_QUEUE_FAIRNESS_PRESSURE_RATIO", 0.50),
        )

    def shed_ratio(self, lane: str) -> float:
        return {"bulk": self.bulk_shed_ratio,
                "normal": self.normal_shed_ratio}.get(lane, 1.0)


@dataclass(frozen=True)
class AdmissionDecision:
    admitted: bool
    lane: str
    tenant: str
    reason: str        # ok | shed_bulk_pressure | shed_normal_
                       # pressure | tenant_fairness_cap |
                       # lane_full_or_deduped
    depth: int
    cap: int
    ratio: float
    retry_after_s: int = 0


class PriorityJobQueue:
    """Priority lanes + fairness + backpressure over JobQueue.

    Drop-in shape for scale_layer.JobQueue: enqueue() -> bool,
    run_worker(handlers, concurrency, stop), .backend, .stats,
    .depth(). enqueue_decision() additionally returns the
    AdmissionDecision (the backpressure signal). ``cfg`` is a
    scale_layer.ScaleConfig; ``lane_caps`` optionally overrides
    the derived per-lane caps (tests / operator tuning), keyed by
    lane, applying to whichever backend is active.
    """

    def __init__(self, cfg=None, redis_client=None, holder=None,
                 policy: Optional[QueuePolicy] = None,
                 lane_caps: Optional[Mapping] = None):
        import scale_layer as sl
        self._sl = sl
        self.cfg = cfg or sl.ScaleConfig.from_env()
        self.policy = policy if isinstance(policy, QueuePolicy) \
            else QueuePolicy.from_env()
        if holder is None and (redis_client is not None
                               or self.cfg.redis_url):
            holder = sl._RedisHolder(self.cfg, redis_client)
        self._holder = holder or sl.shared_holder()
        redis_mode = bool(self.cfg.redis_url) or \
            redis_client is not None
        budget = _safe_int(
            self.cfg.queue_maxlen if redis_mode
            else self.cfg.queue_memory_cap,
            400, lo=1, hi=10_000_000)
        caps_override = _env_map(lane_caps)
        self.lane_caps = {}
        self.lanes = {}
        for lane in LANES:
            derived = max(1, int(budget
                                 * _LANE_BUDGET_SHARE[lane]))
            raw_cap = caps_override.get(lane)
            if raw_cap is None:
                cap = derived
            else:
                cap = _safe_int(raw_cap, derived)
                # cap <= 0 would hand the lane an unbounded/zero
                # hard bound; fall back to the reserved share.
                cap = derived if cap < 1 else min(cap, 10_000_000)
            self.lane_caps[lane] = cap
            lane_cfg = sl.ScaleConfig(
                **{**self.cfg.__dict__,
                   "queue_stream": self.cfg.queue_stream
                   if lane == "normal"
                   else f"{self.cfg.queue_stream}:{lane}",
                   "queue_maxlen": cap,
                   "queue_memory_cap": cap})
            self.lanes[lane] = sl.JobQueue(cfg=lane_cfg,
                                           holder=self._holder)
        self.stats = {"admitted": 0, "shed_bulk_pressure": 0,
                      "shed_normal_pressure": 0,
                      "tenant_fairness_cap": 0,
                      "lane_full_or_deduped": 0}
        self._depth_cache = {}   # lane -> (monotonic_ts, depth)
        # Fairness window: lane -> [window_start, total, {tenant: n}]
        self._window = {lane: [0.0, 0, {}] for lane in LANES}

    @property
    def backend(self) -> str:
        return self.lanes["normal"].backend

    @property
    def lane_streams(self) -> dict:
        return {lane: q.cfg.queue_stream
                for lane, q in self.lanes.items()}

    def depth(self) -> int:
        """Local memory depth across lanes (exact in memory mode;
        in Redis mode only jobs that fell back to this process)."""
        return sum(q.depth() for q in self.lanes.values())

    # ------------------------------------------------------ depth
    async def _lane_depth(self, lane: str) -> int:
        queue = self.lanes[lane]
        client = self._holder.client()
        if client is None:
            return queue.depth()
        now = time.monotonic()
        cached = self._depth_cache.get(lane)
        if cached and now - cached[0] < self.policy.depth_cache_s:
            return cached[1]
        depth = cached[1] if cached else 0
        try:
            groups = await client.xinfo_groups(queue.cfg.queue_stream)
            group = next(
                (g for g in groups or []
                 if g.get("name") == queue.cfg.queue_group), None)
            if group is not None and group.get("lag") is not None:
                depth = int(group["lag"]) + int(
                    group.get("pending") or 0)
            else:
                # No consumer group yet (nothing consumed) or lag
                # unknown after trim: stream length is the depth.
                depth = int(await client.xlen(
                    queue.cfg.queue_stream))
            depth += queue.depth()  # this process's memory fallback
        except Exception:
            logger.debug("[queue] depth read failed lane=%s; "
                         "using last known %d", lane, depth,
                         exc_info=True)
        self._depth_cache[lane] = (now, depth)
        return depth

    async def pressure(self) -> dict:
        """Backpressure signal for producers / health / ops logs:
        per-lane depth, cap, ratio, level, plus the overall level
        (ok < warn < shed_bulk < shed_normal; critical has no shed
        level by policy)."""
        lanes, level = {}, "ok"
        order = ("ok", "warn", "shed_bulk", "shed_normal")
        for lane in LANES:
            depth = await self._lane_depth(lane)
            cap = self.lane_caps[lane]
            ratio = depth / cap if cap else 0.0
            if lane != "critical" and \
                    ratio >= self.policy.shed_ratio(lane):
                lane_level = f"shed_{lane}"
            elif ratio >= self.policy.warn_ratio:
                lane_level = "warn"
            else:
                lane_level = "ok"
            lanes[lane] = {"depth": depth, "cap": cap,
                           "ratio": round(ratio, 4),
                           "level": lane_level,
                           "stream": self.lane_streams[lane]}
            if order.index(lane_level) > order.index(level):
                level = lane_level
        return {"backend": self.backend, "level": level,
                "lanes": lanes, "stats": dict(self.stats)}

    # --------------------------------------------------- fairness
    def _window_state(self, lane: str, now: float):
        state = self._window[lane]
        if now - state[0] >= self.policy.fairness_window_s:
            state[0], state[1], state[2] = now, 0, {}
        return state

    def _fairness_shed(self, lane: str, tenant: str,
                       ratio: float, now: float) -> bool:
        if lane == "critical" or \
                ratio < self.policy.fairness_pressure_ratio:
            return False
        _start, total, counts = self._window_state(lane, now)
        mine = counts.get(tenant, 0)
        if total < self.policy.tenant_min_floor or \
                len(counts) < 2:
            return False  # no contention yet: never cap a lone tenant
        cap = max(self.policy.tenant_min_floor,
                  self.policy.tenant_share_cap * total)
        return mine >= cap

    # ---------------------------------------------------- enqueue
    async def enqueue_decision(self, job_type: str, payload: dict,
                               dedupe_key: str = "",
                               tenant: str = "",
                               lane: Optional[str] = None
                               ) -> AdmissionDecision:
        lane = classify_lane(job_type, lane)
        tenant = tenant_of(payload, tenant)
        cap = self.lane_caps[lane]
        depth = await self._lane_depth(lane)
        ratio = depth / cap if cap else 0.0
        now = time.monotonic()

        def shed(reason: str, retry: int) -> AdmissionDecision:
            self.stats[reason] += 1
            logger.warning(
                "[queue] shedding %s lane=%s tenant=%s reason=%s "
                "depth=%d/%d retry_after=%ds", job_type, lane,
                tenant, reason, depth, cap, retry)
            return AdmissionDecision(False, lane, tenant, reason,
                                     depth, cap, ratio, retry)

        if lane == "bulk":
            # Shed bulk first: its own pressure, or any higher
            # lane at its shed ratio (shared Redis/CPU pressure).
            higher = False
            for other in ("critical", "normal"):
                o_depth = await self._lane_depth(other)
                o_cap = self.lane_caps[other]
                o_ratio = o_depth / o_cap if o_cap else 0.0
                threshold = self.policy.normal_shed_ratio \
                    if other == "critical" \
                    else self.policy.shed_ratio(other)
                higher = higher or o_ratio >= threshold
            if ratio >= self.policy.bulk_shed_ratio or higher:
                return shed("shed_bulk_pressure", 60)
        elif lane == "normal" and \
                ratio >= self.policy.normal_shed_ratio:
            return shed("shed_normal_pressure", 15)
        if self._fairness_shed(lane, tenant, ratio, now):
            return shed("tenant_fairness_cap", 10)

        admitted = await self.lanes[lane].enqueue(
            job_type, payload, dedupe_key=dedupe_key)
        if not admitted:
            # Dedupe hit or the lane's hard bound (memory full).
            # For critical this is the ONLY refusal path.
            return shed("lane_full_or_deduped", 5)
        self.stats["admitted"] += 1
        state = self._window_state(lane, now)
        state[1] += 1
        state[2][tenant] = state[2].get(tenant, 0) + 1
        cached = self._depth_cache.get(lane)
        if cached:
            self._depth_cache[lane] = (cached[0], cached[1] + 1)
        return AdmissionDecision(True, lane, tenant, "ok",
                                 depth, cap, ratio, 0)

    async def enqueue(self, job_type: str, payload: dict,
                      dedupe_key: str = "", tenant: str = "",
                      lane: Optional[str] = None) -> bool:
        """JobQueue-compatible bool form."""
        decision = await self.enqueue_decision(
            job_type, payload, dedupe_key=dedupe_key,
            tenant=tenant, lane=lane)
        return decision.admitted

    # ----------------------------------------------------- worker
    async def run_worker(self, handlers: dict, concurrency: int = 8,
                         stop: Optional[asyncio.Event] = None,
                         consumer: str = "") -> None:
        """Drain all lanes with partitioned concurrency. Same
        handlers dict for every lane (job type decided its lane at
        enqueue); at-least-once + DLQ semantics are the underlying
        JobQueue's, per lane. A lane worker dying fails the whole
        worker loudly so the supervisor restarts it -- silently
        draining 2 of 3 lanes would starve the third forever."""
        stop = stop or asyncio.Event()
        partition = lane_concurrency(concurrency)
        logger.info("[queue] lanes=%s partition=%s backend=%s",
                    self.lane_streams, partition, self.backend)
        tasks = [asyncio.ensure_future(self.lanes[lane].run_worker(
            handlers, concurrency=partition[lane], stop=stop,
            consumer=consumer)) for lane in LANES]
        try:
            await asyncio.gather(*tasks)
        except BaseException:
            stop.set()
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise

    def lane_stats(self) -> dict:
        return {lane: dict(q.stats)
                for lane, q in self.lanes.items()}


_priority_queue_singleton: Optional[PriorityJobQueue] = None


def get_priority_queue() -> PriorityJobQueue:
    """Process-wide PriorityJobQueue sharing scale_layer's Redis
    holder (one pool/breaker per process, as with get_queue()).
    Producers and the inline worker in one process MUST share this
    instance in memory mode, or enqueued jobs sit in a queue no
    worker drains."""
    global _priority_queue_singleton
    if _priority_queue_singleton is None:
        import scale_layer as sl
        _priority_queue_singleton = PriorityJobQueue(
            holder=sl.shared_holder())
    return _priority_queue_singleton
