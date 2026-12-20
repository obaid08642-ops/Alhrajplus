"""Malformed env/config/payload values must fail closed in
scale_foundation.

Proven on main before the fix (real module imported): non-string env
values crashed leader_election_safe/service_role/audit_stateless
(AttributeError .strip), a 5000-digit WEB_CONCURRENCY crashed int()
conversion, " leader " slipped past the manual-leader audit warning,
LeaderElector lease_ms inf/nan/"abc" crashed and 10**400 was kept
verbatim, a container name stringified into the lease key and a
non-string redis_url selected the redis backend; classify_lane
crashed on non-string job_type; tenant_of crashed on non-dict payload
and stringified container/bool tenant values ("['EG']", "True");
lane_concurrency crashed on inf/nan/"abc" and returned ~10**11 slots
for a huge total; role_allows returned True (allow everything) for
any unknown/malformed role and crashed on a non-string path;
QueuePolicy kept nan/inf/negative ratios (nan silently disables
shedding); PriorityJobQueue lane_caps 0/-5 were kept as the lane hard
bound, inf/"abc"/list crashed, 10**400 was kept; validate_tier
crashed on a non-numeric tier env value.
"""
import math
import os
import sys
import types

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import scale_foundation as sf  # noqa: E402


def _stub_scale_layer():
    sl = types.ModuleType("scale_layer")

    class ScaleConfig:
        def __init__(self, redis_url="", queue_maxlen=1000,
                     queue_memory_cap=400,
                     queue_stream="hp:v2:jobs", queue_group="g"):
            self.redis_url = redis_url
            self.queue_maxlen = queue_maxlen
            self.queue_memory_cap = queue_memory_cap
            self.queue_stream = queue_stream
            self.queue_group = queue_group

        @classmethod
        def from_env(cls):
            return cls()

    class JobQueue:
        def __init__(self, cfg=None, holder=None):
            self.cfg = cfg
            self.stats = {}

        @property
        def backend(self):
            return "memory"

        def depth(self):
            return 0

    class Holder:
        def __init__(self, cfg=None, client=None):
            pass

        def client(self):
            return None

    sl.ScaleConfig = ScaleConfig
    sl.JobQueue = JobQueue
    sl._RedisHolder = Holder
    sl.shared_holder = lambda: Holder()  # noqa: E731
    return sl


def test_env_helpers_fail_closed_on_non_string_values():
    safe, _ = sf.leader_election_safe(
        {"BACKGROUND_WORKER_MODE": 123, "REDIS_URL": ["x"]})
    assert safe is True  # defaults: auto, single local process
    safe, _ = sf.leader_election_safe(
        {"WEB_CONCURRENCY": "9" * 5000})
    assert safe is False  # fleet shape, no Redis: fail closed
    assert sf.service_role({"SERVICE_ROLE": 123}) == "all"
    assert sf.service_role({"SERVICE_ROLE": "ws"}) == "ws"
    codes = [f["code"] for f in sf.audit_stateless({
        "SCALE_TIER": 123,
        "BACKGROUND_WORKER_MODE": " leader ",
        "K_SERVICE": "svc",
        "REDIS_URL": "redis://x",
    })]
    assert codes == ["manual-leader-on-autoscaled"]


def test_leader_elector_malformed_config():
    for bad in (math.inf, math.nan, "abc", True, ["x"]):
        assert sf.LeaderElector(lease_ms=bad).lease_ms == 30_000
    assert sf.LeaderElector(lease_ms=10 ** 400).lease_ms == 3_600_000
    assert sf.LeaderElector(lease_ms=1000).lease_ms == 5_000
    assert sf.LeaderElector(lease_ms=10_000).lease_ms == 10_000
    assert sf.LeaderElector(name=["x"]).key == \
        "hp:v2:leader:background-workers"
    assert sf.LeaderElector(name="digest").key == "hp:v2:leader:digest"
    # Non-string redis_url must not select the redis backend.
    assert sf.LeaderElector(redis_url=123).backend in (
        "memory", "redis")  # redis only if REDIS_URL env is set
    if not os.environ.get("REDIS_URL"):
        assert sf.LeaderElector(redis_url=123).backend == "memory"


def test_classify_and_tenant_malformed():
    assert sf.classify_lane("chat_msg") == "critical"
    assert sf.classify_lane("digest_daily") == "bulk"
    for bad in (123, ["chat_x"], b"chat_x", None, ""):
        assert sf.classify_lane(bad) == "normal"
    try:
        sf.classify_lane("x", ["bulk"])
    except ValueError:
        pass
    else:
        raise AssertionError("container explicit lane must raise")
    assert sf.tenant_of({"country_code": "EG"}) == "EG"
    assert sf.tenant_of({"seller_id": 42}) == "42"
    assert sf.tenant_of(["EG"]) == "global"
    assert sf.tenant_of("EG") == "global"
    assert sf.tenant_of(
        {"country_code": ["EG"], "seller_id": 7}) == "7"
    assert sf.tenant_of({"country_code": True}) == "global"
    assert sf.tenant_of({"country_code": "EG"},
                         explicit=["SA"]) == "EG"


def test_lane_concurrency_and_role_allows_fail_closed():
    assert sf.lane_concurrency(8) == {
        "critical": 4, "normal": 3, "bulk": 1}
    for bad in (math.inf, math.nan, "abc", None, ["8"]):
        assert sf.lane_concurrency(bad) == {
            "critical": 1, "normal": 1, "bulk": 1}
    huge = sf.lane_concurrency(10 ** 12)
    assert sum(huge.values()) == 4096
    # Unknown/malformed role: health answers, everything else denied.
    assert sf.role_allows("apis", "http", "/api/listings") is False
    assert sf.role_allows(None, "http", "/api/listings") is False
    assert sf.role_allows("bogus", "http", "/health") is True
    assert sf.role_allows("ws", "http", None) is False
    assert sf.role_allows("all", "http", "/api/listings") is True
    assert sf.role_allows("worker", "http", "/api/listings") is False


def test_queue_policy_and_lane_caps_malformed():
    policy = sf.QueuePolicy(
        bulk_shed_ratio=math.nan, normal_shed_ratio=math.inf,
        tenant_share_cap=-1, fairness_window_s=math.nan,
        depth_cache_s=-5, tenant_min_floor=-3)
    assert policy.bulk_shed_ratio == 0.70
    assert policy.normal_shed_ratio == 0.90
    assert policy.tenant_share_cap == 0.25
    assert policy.fairness_window_s == 60.0
    assert policy.depth_cache_s == 1.0
    assert policy.tenant_min_floor == 0
    assert sf.QueuePolicy() == sf.QueuePolicy(
        bulk_shed_ratio=0.70, normal_shed_ratio=0.90)
    assert sf.QueuePolicy(bulk_shed_ratio=0.5).bulk_shed_ratio == 0.5

    old = sys.modules.get("scale_layer")
    sys.modules["scale_layer"] = _stub_scale_layer()
    try:
        derived = {"critical": 100, "normal": 200, "bulk": 100}
        assert sf.PriorityJobQueue().lane_caps == derived
        for bad in ({"bulk": 0}, {"bulk": -5}, {"bulk": math.inf},
                    {"bulk": "abc"}, ["bulk"]):
            assert sf.PriorityJobQueue(
                lane_caps=bad).lane_caps == derived
        assert sf.PriorityJobQueue(
            lane_caps={"bulk": 10 ** 400}).lane_caps["bulk"] == \
            10_000_000
        assert sf.PriorityJobQueue(
            lane_caps={"bulk": 50}).lane_caps["bulk"] == 50
        assert isinstance(
            sf.PriorityJobQueue(policy=123).policy, sf.QueuePolicy)
    finally:
        if old is None:
            sys.modules.pop("scale_layer", None)
        else:
            sys.modules["scale_layer"] = old


def test_validate_tier_malformed_env():
    for tier in sf.TIERS.values():
        result = sf.validate_tier(tier)
        assert result["tier"] == tier.name
    launch = sf.TIERS["launch"]
    bad_api = sf.ServiceTier(**{
        **launch.api.__dict__,
        "env": {"MAX_INFLIGHT_PER_WORKER": "abc",
                "REDIS_MAX_CONNECTIONS": ["20"]},
    })
    bad_tier = sf.Tier(**{**launch.__dict__, "api": bad_api})
    result = sf.validate_tier(bad_tier)  # must not crash
    assert result["tier"] == "launch"
