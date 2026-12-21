"""Malformed-input hardening for security_ops (digest fencing / env).

Proven on main before the fix: a dict fencing token ({"$ne": ""})
landed verbatim in the complete/release Mongo filter, turning the
equality match into an operator that completes/deletes ANY running
holder's claim; a dict/garbage/unbounded day poisoned the singleton
claim; a non-mapping env crashed init_error_tracking and
background_workers_enabled with AttributeError; digest_due crashed
on a non-datetime and silently truncated a fractional hour.
"""
import asyncio
import os
import sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import security_ops as s  # noqa: E402


class _Res:
    matched_count = 1
    modified_count = 1
    deleted_count = 1
    upserted_id = None


class _Coll:
    def __init__(self):
        self.queries = []

    async def update_one(self, filt, update, upsert=False):
        self.queries.append(("update", filt, update))
        return _Res()

    async def delete_one(self, filt):
        self.queries.append(("delete", filt))
        return _Res()


class _DB:
    def __init__(self):
        self.coll = _Coll()

    def __getitem__(self, name):
        return self.coll


def test_dict_token_cannot_complete_or_release():
    async def run():
        db = _DB()
        assert await s.complete_daily_digest(db, "2026-12-21", {"$ne": ""}) is False
        assert await s.release_daily_digest(db, "2026-12-21", {"$ne": ""}) is False
        assert await s.complete_daily_digest(db, "2026-12-21", ["x"]) is False
        assert await s.release_daily_digest(db, "2026-12-21", "x" * 129) is False
        assert db.coll.queries == []  # no query ever issued
    asyncio.run(run())


def test_malformed_day_never_claims_or_touches():
    async def run():
        db = _DB()
        for bad in ({"$ne": "x"}, ["2026-12-21"], "not-a-date", "2026-02-30",
                    "2026-2-3", "x" * 100000, None, 20261221):
            assert await s.claim_daily_digest(db, bad) is False
            assert await s.complete_daily_digest(db, bad, "tok") is False
            assert await s.release_daily_digest(db, bad, "tok") is False
        assert db.coll.queries == []
    asyncio.run(run())


def test_healthy_claim_complete_release_unchanged():
    async def run():
        db = _DB()
        token = await s.claim_daily_digest(db, "2026-12-21")
        assert isinstance(token, str) and token
        assert await s.complete_daily_digest(db, "2026-12-21", token) is True
        assert await s.release_daily_digest(db, "2026-12-21", token) is True
        filt = db.coll.queries[1][1]
        assert filt["value.fencing_token"] == token
        assert filt["value.day"] == "2026-12-21"
    asyncio.run(run())


def test_non_mapping_env_fails_closed_not_crash():
    for bad in ("abc", 123, ["SENTRY_DSN"], object()):
        assert s.init_error_tracking(bad) == {"enabled": False,
                                              "reason": "invalid_env"}
        enabled, _reason = s.background_workers_enabled(bad)
        assert enabled is False
    # Healthy envs unchanged.
    assert s.init_error_tracking({}) == {"enabled": False, "reason": "no_dsn"}
    assert s.background_workers_enabled({})[0] is True
    assert s.background_workers_enabled({"WEB_CONCURRENCY": "4"})[0] is False


def test_digest_due_rejects_malformed_now_and_hour():
    now = datetime(2026, 12, 21, 18, 0, tzinfo=timezone.utc)
    assert s.digest_due(now, 17) is True
    assert s.digest_due(now, 17.0) is True
    for bad_now in ("2026-12-21", None, 123, ["x"]):
        try:
            s.digest_due(bad_now, 17)
        except ValueError:
            pass
        else:
            raise AssertionError(f"digest_due({bad_now!r}) did not raise")
    for bad_hour in (17.9, -1, 24, True, "abc", None):
        try:
            s.digest_due(now, bad_hour)
        except ValueError:
            pass
        else:
            raise AssertionError(f"digest_due(hour={bad_hour!r}) did not raise")
