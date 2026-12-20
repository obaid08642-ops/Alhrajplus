"""Malformed-input hardening for security_ops (watch 2026-12-20).

Proven on main (blob b6d7d07e) before the fix, importing the real module:
- background_workers_enabled({"WEB_CONCURRENCY": 4}) / bool mode raised
  AttributeError ('int'/'bool' object has no attribute 'strip') at startup.
- init_error_tracking({"SENTRY_DSN": 123}) raised AttributeError.
- digest_due(now, inf) raised OverflowError; nan raised a bare conversion
  ValueError; True was silently read as hour 1.
- claim_daily_digest(lease_seconds=inf/nan/10**400/"abc"/None/[1]) raised
  OverflowError/ValueError/TypeError before any claim; True read as 60s.
- daily_digest_scheduler(interval_s="abc"/None) raised TypeError outside
  the loop's try (scheduler dies); interval_s=inf/nan slept forever.

Fix: _env_str/_bounded_int/_bounded_float fail closed to safe defaults
(workers OFF on unparsable config, lease default 1800s clamped 60..86400,
interval default 60s clamped 0..3600, digest hour malformed -> ValueError).
Valid inputs are unchanged.
"""
import asyncio
from datetime import datetime, timezone

import pytest

import security_ops as ops


class _Result:
    upserted_id = 1
    matched_count = 0
    modified_count = 0


class _Coll:
    def __init__(self):
        self.calls = []

    async def update_one(self, *args, **kwargs):
        self.calls.append((args, kwargs))
        return _Result()


class _DB:
    def __init__(self):
        self.coll = _Coll()

    def __getitem__(self, name):
        return self.coll


def test_workers_non_str_env_fails_closed():
    assert ops.background_workers_enabled({"WEB_CONCURRENCY": 4})[0] is False
    assert ops.background_workers_enabled(
        {"BACKGROUND_WORKER_MODE": True})[0] is False
    # valid config unchanged
    assert ops.background_workers_enabled({})[0] is True
    assert ops.background_workers_enabled({"WEB_CONCURRENCY": "1"})[0] is True
    assert ops.background_workers_enabled({"WEB_CONCURRENCY": "4"})[0] is False


def test_init_error_tracking_non_str_dsn_disabled():
    assert ops.init_error_tracking({"SENTRY_DSN": 123}) == {
        "enabled": False, "reason": "no_dsn"}


def test_digest_due_malformed_hour_is_value_error():
    now = datetime(2026, 12, 20, 18, tzinfo=timezone.utc)
    for bad in (float("inf"), float("nan"), True, "abc", None, [17], 10 ** 400):
        with pytest.raises(ValueError):
            ops.digest_due(now, bad)
    assert ops.digest_due(now, 17) is True
    assert ops.digest_due(now, 19) is False


def test_claim_lease_malformed_uses_default_not_crash():
    for bad in (float("inf"), float("nan"), 10 ** 400, True, "abc", None, [1]):
        db = _DB()
        token = asyncio.run(
            ops.claim_daily_digest(db, "2026-12-20", lease_seconds=bad))
        assert isinstance(token, str) and token
    # valid lease unchanged: claim still wins and returns a token
    assert isinstance(asyncio.run(
        ops.claim_daily_digest(_DB(), "2026-12-20", lease_seconds=1800)), str)


def test_scheduler_malformed_interval_does_not_kill_loop():
    async def run_digest(day):
        return {}

    for bad in (float("inf"), float("nan"), "abc", None, True, -5):
        # max_iterations=1: sanitized interval is never slept on, but a
        # malformed interval must not raise TypeError / hang the loop.
        asyncio.run(asyncio.wait_for(
            ops.daily_digest_scheduler(
                _DB(), run_digest, hour_utc=23, interval_s=bad,
                max_iterations=1),
            timeout=5))
    # malformed max_iterations must not run unbounded
    asyncio.run(asyncio.wait_for(
        ops.daily_digest_scheduler(
            _DB(), run_digest, hour_utc=23, interval_s=0,
            max_iterations=True),
        timeout=5))
