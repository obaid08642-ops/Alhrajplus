"""Malformed scale env config must clamp, never crash or un-bound."""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import scale_layer as s  # noqa: E402


def _cfg(monkeypatch, **env):
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    return s.ScaleConfig.from_env()


def test_negative_and_zero_caps_clamp_to_positive(monkeypatch):
    cfg = _cfg(monkeypatch, SCALE_CACHE_MAX_ENTRIES="-5",
               SCALE_CACHE_TTL="-60", JOB_QUEUE_MAXLEN="-1",
               JOB_QUEUE_MEMORY_CAP="0", JOB_QUEUE_MAX_ATTEMPTS="0",
               WS_PRESENCE_TTL_S="-90")
    assert cfg.cache_max_entries >= 1
    assert cfg.cache_default_ttl >= 1
    assert cfg.queue_maxlen >= 1
    assert cfg.queue_memory_cap >= 1  # <=0 = unbounded asyncio.Queue
    assert cfg.queue_max_attempts >= 1
    assert cfg.presence_ttl_s >= 1


def test_nonfinite_cooldown_falls_back(monkeypatch):
    for raw in ("inf", "-inf", "nan", "garbage"):
        cfg = _cfg(monkeypatch, SCALE_REDIS_COOLDOWN_S=raw)
        assert cfg.breaker_cooldown_s == 30.0


def test_valid_env_unchanged(monkeypatch):
    cfg = _cfg(monkeypatch, SCALE_CACHE_MAX_ENTRIES="1234",
               SCALE_CACHE_TTL="45", SCALE_REDIS_COOLDOWN_S="7.5",
               JOB_QUEUE_MEMORY_CAP="500")
    assert cfg.cache_max_entries == 1234
    assert cfg.cache_default_ttl == 45
    assert cfg.breaker_cooldown_s == 7.5
    assert cfg.queue_memory_cap == 500


def test_breaker_sanitizes_direct_cooldown():
    for bad in (float("inf"), float("nan"), -5, "x", None):
        assert s.CircuitBreaker(1, bad).cooldown_s == 30.0
    assert s.CircuitBreaker(1, 2.5).cooldown_s == 2.5


def test_negative_cache_cap_set_does_not_crash():
    async def run():
        cache = s.AsyncCache(s.ScaleConfig(cache_max_entries=-5))
        await cache.set("sc", "k", {"a": 1})
        return await cache.get("sc", "k")

    assert asyncio.run(run()) == {"a": 1}
