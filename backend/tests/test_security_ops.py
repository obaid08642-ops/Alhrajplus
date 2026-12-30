"""Phase 7 ops module: index registry, sentry gating, worker matrix,
daily-digest claim/scheduler. Pure unit tests with fake db — no server
import, no network, no Mongo."""
import asyncio
import sys
import types
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

import security_ops as ops

EXPECTED_COLLECTIONS = {
    "ai_chats", "ai_config", "ai_provider_state",
    "apple_oauth_states", "banned_words", "buy_request_matches",
    "buy_requests", "contact_messages", "data_integrity_repairs",
    "listing_drafts", "economy_config", "email_verify_tokens",
    "job_applications", "media_cleanup_failed",
    "media_cleanup_log", "password_reset_tokens", "referral_config",
    "referral_events", "scheduled_broadcasts", "search_events",
    "settings", "support_tickets", "ai_usage_events",
    "chat_block_events", "chat_block_appeals", "chat_block_allowlist",
    # Fraud account-linkage: shared-signal lookups + review queue.
    "users", "auth_sessions", "listings", "fraud_link_reviews",
}


class FakeCollection:
    def __init__(self, name, fail_names=()):
        self.name = name
        self.created = []          # (keys, kwargs) in call order
        self.fail_names = set(fail_names)

    async def create_index(self, keys, **kwargs):
        if kwargs.get("name") in self.fail_names:
            raise RuntimeError("duplicate key build failure (fake)")
        self.created.append((list(keys), dict(kwargs)))
        return kwargs.get("name")


class FakeDB:
    """Attribute + item access, like Motor; collections created lazily."""

    def __init__(self, fail_names=()):
        self._cols = {}
        self._fail = fail_names

    def __getitem__(self, name):
        if name not in self._cols:
            self._cols[name] = FakeCollection(name, self._fail)
        return self._cols[name]

    __getattr__ = __getitem__


# ---------------------------------------------------------------- registry

def test_registry_covers_exactly_30_collections():
    cols = {c for c, _, _ in ops.INDEX_REGISTRY}
    assert cols == EXPECTED_COLLECTIONS
    assert len(cols) == 30  # 26 + fraud-linkage users/sessions/listings/reviews


def test_registry_index_names_unique_and_explicit():
    names = [kw["name"] for _, _, kw in ops.INDEX_REGISTRY]
    assert len(names) == len(set(names))
    assert all(names)


def test_registry_key_invariants():
    by_name = {kw["name"]: (c, keys, kw)
               for c, keys, kw in ops.INDEX_REGISTRY}
    # TTL on the three real-datetime expiry fields.
    for coll in ("apple_oauth_states", "email_verify_tokens",
                 "password_reset_tokens"):
        ttl = [kw for c, keys, kw in ops.INDEX_REGISTRY
               if c == coll and kw.get("expireAfterSeconds") == 0]
        assert len(ttl) == 1, coll
    # settings _key unique — the digest claim race depends on it.
    settings = [(keys, kw) for c, keys, kw in ops.INDEX_REGISTRY
                if c == "settings"]
    assert settings == [((("_key", 1),),
                         {"unique": True, "name": "settings__key_asc_uniq"})]
    # referral invitee unique but partial-string (legacy nulls excluded).
    invitee = [kw for c, keys, kw in ops.INDEX_REGISTRY
               if c == "referral_events" and keys == (("invitee_id", 1),)]
    assert invitee[0]["unique"] is True
    assert invitee[0]["partialFilterExpression"] == {
        "invitee_id": {"$type": "string"}}
    # job application duplicate guard is unique.
    dup = [kw for c, keys, kw in ops.INDEX_REGISTRY
           if c == "job_applications"
           and keys == (("listing_id", 1), ("applicant_id", 1))]
    assert dup[0]["unique"] is True
    assert by_name  # names resolvable


def test_ensure_indexes_idempotent_and_counted():
    db = FakeDB()
    first = asyncio.run(ops.ensure_security_indexes(db))
    second = asyncio.run(ops.ensure_security_indexes(db))
    total = len(ops.INDEX_REGISTRY)
    assert first["attempted"] == total and first["ok"] == total
    assert first["failed"] == 0 and first["collections"] == 30
    assert first["failures"] == [] and first["checked_at"]
    assert {k: v for k, v in second.items() if k != "checked_at"} == \
        {k: v for k, v in first.items() if k != "checked_at"}
    # Status is stored for readiness/metrics exposure.
    assert ops.last_index_status()["failed"] == 0
    # Same specs re-issued verbatim (Mongo treats that as a no-op).
    for col in db._cols.values():
        half = len(col.created) // 2
        assert col.created[:half] == col.created[half:]


def test_ensure_indexes_failure_isolated():
    bad = ops.INDEX_REGISTRY[0][2]["name"]
    also_bad = ops.INDEX_REGISTRY[-1][2]["name"]
    db = FakeDB(fail_names={bad, also_bad})
    result = asyncio.run(ops.ensure_security_indexes(db))
    assert result["attempted"] == len(ops.INDEX_REGISTRY)
    assert result["failed"] == 2
    assert result["ok"] == result["attempted"] - 2
    assert {f["name"] for f in result["failures"]} == {bad, also_bad}


# ------------------------------------------------------------------- sentry

@pytest.fixture(autouse=True)
def _reset_sentry_state():
    ops._sentry_sdk, ops._sentry_enabled = None, False
    yield
    ops._sentry_sdk, ops._sentry_enabled = None, False


def test_sentry_no_dsn():
    assert ops.init_error_tracking({}) == {"enabled": False,
                                           "reason": "no_dsn"}
    assert ops.init_error_tracking({"SENTRY_DSN": "  "})["reason"] == "no_dsn"
    assert ops.capture_exception(RuntimeError("x")) is False


def test_sentry_dsn_but_sdk_missing(monkeypatch):
    monkeypatch.setitem(sys.modules, "sentry_sdk", None)  # import fails
    status = ops.init_error_tracking({"SENTRY_DSN": "https://x@example/1"})
    assert status == {"enabled": False, "reason": "sdk_missing"}
    assert ops.capture_exception(RuntimeError("x")) is False


def test_sentry_init_with_fake_sdk(monkeypatch):
    calls = {}
    fake = types.ModuleType("sentry_sdk")
    fake.init = lambda **kw: calls.update(kw)
    fake.capture_exception = lambda exc: calls.setdefault("captured", exc)
    monkeypatch.setitem(sys.modules, "sentry_sdk", fake)
    status = ops.init_error_tracking({
        "SENTRY_DSN": "https://x@example/1",
        "SENTRY_TRACES_SAMPLE_RATE": "2.5",   # clamped to 1
        "APP_ENV": "staging",
    })
    assert status["enabled"] is True
    assert status["traces_sample_rate"] == 1.0
    assert calls["send_default_pii"] is False
    assert calls["environment"] == "staging"
    assert calls["traces_sample_rate"] == 1.0
    err = RuntimeError("boom")
    assert ops.capture_exception(err) is True
    assert calls["captured"] is err


def test_sentry_rate_defaults_and_clamps(monkeypatch):
    fake = types.ModuleType("sentry_sdk")
    seen = []
    fake.init = lambda **kw: seen.append(kw["traces_sample_rate"])
    fake.capture_exception = lambda exc: None
    monkeypatch.setitem(sys.modules, "sentry_sdk", fake)
    for raw, expected in ((None, 0.0), ("-1", 0.0), ("0.25", 0.25),
                          ("junk", 0.0)):
        env = {"SENTRY_DSN": "https://x@example/1"}
        if raw is not None:
            env["SENTRY_TRACES_SAMPLE_RATE"] = raw
        assert ops.init_error_tracking(env)["traces_sample_rate"] == expected
    assert seen == [0.0, 0.0, 0.25, 0.0]


# ------------------------------------------------------------------ workers

@pytest.mark.parametrize("env,expected", [
    ({}, True),
    ({"WEB_CONCURRENCY": "1"}, True),
    ({"WEB_CONCURRENCY": "4"}, False),
    ({"UVICORN_WORKERS": "2"}, False),
    ({"UVICORN_WORKERS": "1"}, True),
    ({"WEB_CONCURRENCY": "1", "UVICORN_WORKERS": "8"}, True),   # WEB wins
    ({"WEB_CONCURRENCY": "junk"}, False),                       # fail closed
    ({"WEB_CONCURRENCY": "0"}, False),                          # fail closed
    ({"UVICORN_WORKERS": "-2"}, False),                         # fail closed
    ({"BACKGROUND_WORKER_MODE": "off"}, False),
    ({"BACKGROUND_WORKER_MODE": "off", "WEB_CONCURRENCY": "1"}, False),
    ({"BACKGROUND_WORKER_MODE": "leader", "WEB_CONCURRENCY": "4"}, True),
    ({"BACKGROUND_WORKER_MODE": " LEADER "}, True),
])
def test_background_workers_matrix(env, expected):
    enabled, reason = ops.background_workers_enabled(env)
    assert enabled is expected
    assert reason


# ------------------------------------------------------------------- digest

class FakeSettings:
    """Simulates the settings doc + unique _key index semantics."""

    def __init__(self, doc=None):
        self.doc = doc
        self.calls = []

    async def delete_one(self, filt):
        if self.doc and self.doc["value"]["day"] == filt.get("value.day") \
                and self.doc["value"].get("fencing_token") == filt.get("value.fencing_token") \
                and self.doc["value"].get("status", "running") == filt.get("value.status", "running"):
            self.doc = None
            return SimpleNamespace(deleted_count=1)
        return SimpleNamespace(deleted_count=0)

    async def update_one(self, filt, update, upsert=False):
        self.calls.append((filt, update, upsert))
        day = update["$set"]["value"]["day"]
        if self.doc is None:
            assert upsert
            self.doc = {"_key": filt["_key"],
                        "value": dict(update["$set"]["value"])}
            return SimpleNamespace(matched_count=0, modified_count=0,
                                   upserted_id="fake-id")
        if self.doc["value"]["day"] != day:
            self.doc["value"] = dict(update["$set"]["value"])
            return SimpleNamespace(matched_count=1, modified_count=1,
                                   upserted_id=None)
        # Same day: filter misses, upsert insert hits unique _key.
        err = RuntimeError("E11000 duplicate key")
        err.code = 11000  # pymongo DuplicateKeyError carries code 11000
        raise err


def _db_with_settings(settings):
    return SimpleNamespace(settings=settings)


def test_claim_first_day_wins_second_loses():
    settings = FakeSettings()
    db = _db_with_settings(settings)
    _tok = asyncio.run(ops.claim_daily_digest(db, "2026-12-10"))
    assert isinstance(_tok, str) and _tok  # fencing token
    assert asyncio.run(ops.claim_daily_digest(db, "2026-12-10")) is False
    assert isinstance(asyncio.run(
        ops.claim_daily_digest(db, "2026-12-11")), str)
    filt, _, upsert = settings.calls[0]
    # Smoke16-A lease claim: other-day OR expired running lease.
    assert filt["_key"] == "daily_digest_claim"
    assert filt["$or"][0] == {"value.day": {"$ne": "2026-12-10"}}
    assert filt["$or"][1]["value.status"] == "running"
    assert upsert is True
    assert settings.doc["value"]["status"] == "running"
    assert settings.doc["value"]["lease_expires_at"]


def test_claim_existing_other_day_matches_and_modifies():
    settings = FakeSettings(
        {"_key": "daily_digest_claim", "value": {"day": "2026-12-09"}})
    assert isinstance(asyncio.run(ops.claim_daily_digest(
        _db_with_settings(settings), "2026-12-10")), str)
    assert settings.doc["value"]["day"] == "2026-12-10"


def test_claim_duplicate_key_race_returns_false():
    class Racing(FakeSettings):
        async def update_one(self, filt, update, upsert=False):
            err = Exception("E11000")
            err.code = 11000
            raise err
    assert asyncio.run(ops.claim_daily_digest(
        _db_with_settings(Racing()), "2026-12-10")) is False


def test_claim_other_errors_propagate():
    class Broken(FakeSettings):
        async def update_one(self, filt, update, upsert=False):
            raise ConnectionError("mongo down")
    with pytest.raises(ConnectionError):
        asyncio.run(ops.claim_daily_digest(
            _db_with_settings(Broken()), "2026-12-10"))


def test_digest_due():
    at = lambda h, m=0: datetime(2026, 12, 10, h, m, tzinfo=timezone.utc)
    assert ops.digest_due(at(16, 59), 17) is False
    assert ops.digest_due(at(17), 17) is True
    assert ops.digest_due(at(23), 17) is True      # catch-up same day
    assert ops.digest_due(at(0), 0) is True
    # Naive treated as UTC; offset-aware converted.
    assert ops.digest_due(datetime(2026, 12, 10, 18), 17) is True
    plus3 = timezone(timedelta(hours=3))
    assert ops.digest_due(datetime(2026, 12, 10, 19, tzinfo=plus3), 17) \
        is False                                    # 16:00 UTC
    with pytest.raises(ValueError):
        ops.digest_due(at(17), 24)


def test_scheduler_claims_once_and_survives_run_failure():
    settings = FakeSettings()
    db = _db_with_settings(settings)
    runs = []

    async def run_digest(day):
        runs.append(day)
        raise RuntimeError("smtp down")

    now = datetime(2026, 12, 10, 18, tzinfo=timezone.utc)
    asyncio.run(ops.daily_digest_scheduler(
        db, run_digest, hour_utc=17, interval_s=0,
        now_fn=lambda: now, max_iterations=3))
    assert runs == ["2026-12-10"]   # no self-retry spam after failure
    # Claim released so the cron fallback can retry the same day.
    assert settings.doc is None
    assert isinstance(asyncio.run(
        ops.claim_daily_digest(db, "2026-12-10")), str)


def test_scheduler_not_due_never_claims():
    settings = FakeSettings()
    runs = []

    async def run_digest(day):
        runs.append(day)

    now = datetime(2026, 12, 10, 9, tzinfo=timezone.utc)
    asyncio.run(ops.daily_digest_scheduler(
        _db_with_settings(settings), run_digest, hour_utc=17,
        interval_s=0, now_fn=lambda: now, max_iterations=2))
    assert runs == [] and settings.calls == []
