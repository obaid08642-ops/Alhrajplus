"""Phase 7 ops/security helpers: indexes, error tracking, worker gating,
and the daily-digest claim.

Pure and testable: this module never imports ``server`` and has no import-time
side effects beyond defining the registry. ``server.py`` wiring (separate
slice) is expected to call, during startup:

    from security_ops import (
        background_workers_enabled, capture_exception,
        daily_digest_scheduler, ensure_security_indexes,
        init_error_tracking,
    )
    init_error_tracking()
    await ensure_security_indexes(db, logger)
    enabled, reason = background_workers_enabled()
    if enabled:
        asyncio.create_task(daily_digest_scheduler(db, run_digest))
        # ... existing in-process workers ...

Optional dependency: Sentry is NOT in requirements.txt. To enable error
tracking, install it explicitly in the deployment image, e.g.
``pip install "sentry-sdk[fastapi]"`` and set ``SENTRY_DSN``. Without the SDK
(or without a DSN) tracking stays honestly disabled — never faked.
"""
from __future__ import annotations

import asyncio
import logging
import math
import secrets
import os
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable, Callable, Mapping, Optional

logger = logging.getLogger(__name__)


def _env_str(env, key):
    """Env/config value as str; non-str (stored-config wrong type) -> ''.

    A non-mapping ``env`` (stored config of the wrong shape entirely)
    also yields '' instead of AttributeError at startup.
    """
    if not isinstance(env, Mapping):
        return ""
    try:
        value = env.get(key)
    except Exception:
        return ""
    return value if isinstance(value, str) else ""


def _valid_day(day) -> bool:
    """True only for a real YYYY-MM-DD calendar day string.

    A dict/list day would land verbatim in the claim query/update:
    ``{"$ne": ...}`` turns the equality filter into an operator
    (matching/burning another holder's claim) and a garbage or
    unbounded string poisons the singleton claim document.
    """
    if not isinstance(day, str) or len(day) != 10:
        return False
    try:
        return datetime.strptime(day, "%Y-%m-%d").date().isoformat() == day
    except ValueError:
        return False


def _valid_token(token) -> bool:
    """Fencing token must be a bounded non-empty str.

    A dict token (``{"$ne": ""}``) in the complete/release filter is
    a Mongo operator, not an equality match -- it would complete or
    delete ANY running holder's claim, defeating the fencing.
    """
    return isinstance(token, str) and 0 < len(token) <= 128


def _bounded_int(value, default, lo, hi):
    """int(value) clamped to [lo, hi]; bool/non-finite/malformed -> default.

    Huge JSON ints (10**400), inf/nan and bool-as-int must fail closed to
    the caller's safe default instead of raising OverflowError/TypeError
    (uncaught 500 / dead scheduler) at int()/timedelta() call sites.
    """
    if isinstance(value, bool):
        return default
    try:
        number = int(value)
    except (TypeError, ValueError, OverflowError):
        return default
    return min(hi, max(lo, number))


def _bounded_float(value, default, lo, hi):
    """float(value) clamped to [lo, hi]; bool/non-finite/malformed -> default."""
    if isinstance(value, bool):
        return default
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return default
    if not math.isfinite(number):
        return default
    return min(hi, max(lo, number))

ASC = 1
DESC = -1


def _ix(collection, keys, **kwargs):
    """One registry entry: (collection, keys tuple, create_index kwargs).

    Every index gets an explicit, stable name so re-running startup is
    idempotent and index diffs in production are reviewable.
    """
    if "name" not in kwargs:
        parts = [collection]
        for field, direction in keys:
            parts.append(field.replace(".", "_"))
            parts.append("asc" if direction == ASC else "desc")
        if kwargs.get("unique"):
            parts.append("uniq")
        if kwargs.get("expireAfterSeconds") is not None:
            parts.append("ttl")
        kwargs["name"] = "_".join(parts)
    return (collection, tuple(keys), kwargs)


# Collections that previously had no (or incomplete) indexes. Field names verified
# against backend/server.py and backend/job_applications.py query patterns
# (Phase 7 audit). Notes on honest adjustments:
# - contact_messages: only an insert exists today (id/subject/message/
#   author_email/author_name/status/created_at); the admin-queue index is
#   (status, created_at desc) rather than created_at alone.
# - TTL indexes rely on expires_at being stored as a BSON datetime, which
#   is true for apple_oauth_states, email_verify_tokens and
#   password_reset_tokens (all insert datetime objects, not ISO strings).
# - referral_events.invitee_id is upserted by invitee, so unique is the
#   real invariant; partial-string keeps legacy null/missing rows out.
# - Unique indexes can fail to build if production already holds
#   duplicates; ensure_security_indexes isolates and logs that per index
#   instead of crashing startup — duplicates then need a data cleanup.
INDEX_REGISTRY = (
    # ai_usage_events: admin usage report scans/sorts by created_at.
    _ix("ai_usage_events", (("created_at", DESC),)),
    # ai_chats: history {session_id} sort created_at desc; owner binding
    # lookups by user_id (anonymous rows have user_id=None, non-unique).
    _ix("ai_chats", (("session_id", ASC), ("created_at", DESC))),
    _ix("ai_chats", (("user_id", ASC), ("created_at", DESC))),
    # Singleton config docs keyed by id ("default" / "cooldowns").
    _ix("ai_config", (("id", ASC),), unique=True),
    _ix("ai_provider_state", (("id", ASC),), unique=True),
    # apple_oauth_states: find_one_and_delete {state}; 10-minute expiry.
    _ix("apple_oauth_states", (("state", ASC),), unique=True),
    _ix("apple_oauth_states", (("expires_at", ASC),), expireAfterSeconds=0),
    # banned_words: upsert/delete {word}, list sort word.
    _ix("banned_words", (("word", ASC),), unique=True),
    # buy_request_matches: duplicate check {request_id, responder_id,
    # listing_id} (listing_id may be None); cleanup delete_many {request_id}.
    _ix("buy_request_matches",
        (("request_id", ASC), ("responder_id", ASC), ("listing_id", ASC))),
    _ix("buy_request_matches", (("request_id", ASC),)),
    # buy_requests: by id; mine {user_id} sort created_at desc; public
    # {country_code, status=open, expires_at>now} sort created_at desc.
    _ix("buy_requests", (("id", ASC),), unique=True),
    _ix("buy_requests", (("user_id", ASC), ("created_at", DESC))),
    _ix("buy_requests",
        (("country_code", ASC), ("status", ASC), ("created_at", DESC))),
    # Expiry sweep / public open-and-unexpired filter reads expires_at.
    _ix("buy_requests", (("expires_at", ASC),)),
    # contact_messages: public contact form + admin queue by status.
    _ix("contact_messages", (("id", ASC),), unique=True),
    _ix("contact_messages", (("status", ASC), ("created_at", DESC))),
    # data_integrity_repairs: find/update {id} (+kind).
    _ix("data_integrity_repairs", (("id", ASC),), unique=True),
    # listing_drafts: abandoned-draft nudge scan {status=active,
    # kind=create, abandoned_reminded_at=None, updated_at<cutoff}.
    # (The legacy draft_listings snapshot retired with its route;
    # its indexes are gone — nothing reads or writes that table.)
    _ix("listing_drafts", (("status", ASC), ("kind", ASC),
                           ("abandoned_reminded_at", ASC),
                           ("updated_at", ASC))),
    _ix("economy_config", (("id", ASC),), unique=True),
    # email_verify_tokens: lookup/delete {token}; resend throttle latest
    # {user_id} sort created_at desc + delete_many {user_id}; 24h expiry.
    _ix("email_verify_tokens", (("token", ASC),), unique=True),
    _ix("email_verify_tokens", (("user_id", ASC), ("created_at", DESC))),
    _ix("email_verify_tokens", (("expires_at", ASC),), expireAfterSeconds=0),
    # job_applications (job_applications.py): by id (+owner_id); duplicate
    # check {listing_id, applicant_id}; mine {applicant_id}, employer inbox
    # {owner_id}, listing applicants {listing_id} — all sort created_at desc.
    _ix("job_applications", (("id", ASC),), unique=True),
    _ix("job_applications",
        (("listing_id", ASC), ("applicant_id", ASC)), unique=True,
        partialFilterExpression={"listing_id": {"$type": "string"},
                                 "applicant_id": {"$type": "string"}}),
    _ix("job_applications", (("applicant_id", ASC), ("created_at", DESC))),
    _ix("job_applications", (("owner_id", ASC), ("created_at", DESC))),
    _ix("job_applications", (("listing_id", ASC), ("created_at", DESC))),
    # media_cleanup_failed: upsert/delete {public_id, resource_type};
    # retry sweep {next_retry_at<=now} (ISO-string timestamps).
    _ix("media_cleanup_failed",
        (("public_id", ASC), ("resource_type", ASC)), unique=True),
    _ix("media_cleanup_failed", (("next_retry_at", ASC),)),
    # media_cleanup_log: admin audit sort at desc; per-listing history.
    _ix("media_cleanup_log", (("at", DESC),)),
    _ix("media_cleanup_log", (("listing_id", ASC), ("at", DESC))),
    # password_reset_tokens: round 8 stores SHA-256 token_hash only
    # (raw token travels by email). Partial-unique so legacy plaintext
    # rows and new hashed rows coexist during the 1h transition.
    _ix("password_reset_tokens", (("token_hash", ASC),), unique=True,
        partialFilterExpression={"token_hash": {"$type": "string"}}),
    _ix("password_reset_tokens", (("token", ASC),), unique=True,
        partialFilterExpression={"token": {"$type": "string"}}),
    _ix("password_reset_tokens", (("expires_at", ASC),),
        expireAfterSeconds=0),
    _ix("referral_config", (("id", ASC),), unique=True),
    # referral_events: upsert {invitee_id}; counts {inviter_code[, status]};
    # list {inviter_code} sort created_at desc; qualify/reward by id.
    _ix("referral_events", (("invitee_id", ASC),), unique=True,
        partialFilterExpression={"invitee_id": {"$type": "string"}}),
    _ix("referral_events", (("inviter_code", ASC), ("status", ASC))),
    _ix("referral_events", (("inviter_code", ASC), ("created_at", DESC))),
    _ix("referral_events", (("id", ASC),), unique=True),
    # scheduled_broadcasts: due sweep {status=pending, send_at<=now} and
    # admin list {status} sort send_at; cancel by id.
    _ix("scheduled_broadcasts", (("status", ASC), ("send_at", ASC))),
    _ix("scheduled_broadcasts", (("id", ASC),), unique=True),
    # search_events: one row per user (upsert {user_id}); abandoned sweep
    # {reminded=False, updated_at<cutoff}.
    _ix("search_events", (("user_id", ASC),), unique=True,
        partialFilterExpression={"user_id": {"$type": "string"}}),
    _ix("search_events", (("reminded", ASC), ("updated_at", ASC))),
    # settings: _key/value docs (feature_flags, theme, seo, digest claim).
    # The unique index is also what makes claim_daily_digest's upsert race
    # resolve as DuplicateKey instead of a second claim document.
    _ix("settings", (("_key", ASC),), unique=True),
    # support_tickets: by id; mine {user_id} / admin {} sort updated_at
    # desc; status grouping for admin stats.
    _ix("support_tickets", (("id", ASC),), unique=True),
    _ix("support_tickets", (("user_id", ASC), ("updated_at", DESC))),
    _ix("support_tickets", (("status", ASC), ("updated_at", DESC))),
    # Task B chat block / fraud: events by sender+time (scoring,
    # trace), appeals queue {status} + per-user/day cap, allowlist
    # exact-text lookup with expiry.
    _ix("chat_block_events", (("sender_id", ASC), ("ts", DESC))),
    _ix("chat_block_events", (("ts", DESC),)),
    _ix("chat_block_appeals", (("id", ASC),), unique=True),
    _ix("chat_block_appeals", (("status", ASC), ("created_at", DESC))),
    _ix("chat_block_appeals", (("user_id", ASC), ("day", ASC))),
    _ix("chat_block_allowlist",
        (("user_id", ASC), ("text_hash", ASC)), unique=True),
    # Fraud account-linkage (fraud_linkage): shared-signal lookups by
    # signup network/device hash, phone suffix scans, session subnet
    # peers, media-hash candidate listings, and the human-review
    # queue (one case per account pair, open queue by score).
    _ix("users", (("coins_network_hash", ASC),)),
    _ix("users", (("coins_device_hash", ASC),)),
    _ix("users", (("phone_full", ASC),)),
    _ix("auth_sessions", (("ip", ASC), ("user_id", ASC))),
    _ix("listings", (("media_hashes.url_hash", ASC),)),
    _ix("fraud_link_reviews", (("id", ASC),), unique=True),
    _ix("fraud_link_reviews", (("pair_key", ASC),), unique=True),
    _ix("fraud_link_reviews",
        (("status", ASC), ("score", DESC), ("created_at", DESC))),
    _ix("fraud_link_reviews", (("user_id", ASC), ("status", ASC))),
    _ix("fraud_link_reviews",
        (("linked_user_id", ASC), ("status", ASC))),
)


def _collection(db: Any, name: str) -> Any:
    """Resolve a collection from a Motor db, a dict, or an attribute fake."""
    try:
        return db[name]
    except Exception:
        return getattr(db, name)


# Last ensure_security_indexes result, exposed via readiness/metrics so a
# failed index build is visible ops state, not silent degradation
# (Phase 7 closure). None until startup has run it once.
LAST_INDEX_STATUS: Optional[dict] = None


def last_index_status() -> Optional[dict]:
    return dict(LAST_INDEX_STATUS) if LAST_INDEX_STATUS else None


async def ensure_security_indexes(db: Any, logger: Optional[Any] = None) -> dict:
    """Create every registry index; idempotent and failure-isolated.

    A failing index (e.g. unique build over existing duplicates) is logged
    and counted, never raised — startup must not crash on index work.
    Returns counts: attempted / ok / failed / collections / failures.
    """
    log = logger if logger is not None and hasattr(logger, "warning") else globals()["logger"]
    failures = []
    ok = 0
    # Round 8 migration: the pre-existing non-partial unique index on
    # password_reset_tokens.token would reject every hashed row
    # (token missing -> null collides). Drop it; the registry above
    # recreates it partial-unique for legacy rows only.
    try:
        await _collection(db, "password_reset_tokens").drop_index(
            "password_reset_tokens_token_asc_uniq")
    except Exception:
        pass  # fresh DB / already migrated
    # Phase 2 scale: several registry indexes duplicate inline
    # startup indexes under Mongo's default names (ai_chats,
    # apple_oauth_states TTL, referral_events, ...). create_index
    # with a different name over the same keys/options raises
    # IndexOptionsConflict, which counted as a FAILED security
    # index forever -- readiness not-ready and the migration job
    # exit 1 on a healthy DB. An equivalent existing index (same
    # ordered keys, unique, TTL, partial filter) under ANY name
    # satisfies the registry entry; a weaker one (e.g. non-unique
    # where unique is required) does not and still surfaces.
    existing_cache: dict = {}

    async def _equivalent_exists(collection, keys, kwargs) -> bool:
        if collection not in existing_cache:
            try:
                cursor = _collection(db, collection).list_indexes()
                existing_cache[collection] = await cursor.to_list(
                    length=200)
            except Exception:
                existing_cache[collection] = []
        want_keys = [list(k) for k in keys]
        for ix in existing_cache[collection]:
            have_keys = [[f, d] for f, d in
                         (ix.get("key") or {}).items()]
            if have_keys != want_keys:
                continue
            if bool(ix.get("unique")) != bool(kwargs.get("unique")):
                continue
            if ix.get("expireAfterSeconds") != \
                    kwargs.get("expireAfterSeconds"):
                continue
            if ix.get("partialFilterExpression") != \
                    kwargs.get("partialFilterExpression"):
                continue
            return True
        return False

    for collection, keys, kwargs in INDEX_REGISTRY:
        try:
            if await _equivalent_exists(collection, keys, kwargs):
                ok += 1
                continue
            await _collection(db, collection).create_index(
                list(keys), **dict(kwargs))
            ok += 1
        except Exception as exc:  # isolate per index, keep going
            failures.append({
                "collection": collection,
                "name": kwargs.get("name"),
                "error": f"{type(exc).__name__}: {exc}",
            })
            log.warning("[security-ops] index %s on %s failed: %s",
                        kwargs.get("name"), collection, exc)
    global LAST_INDEX_STATUS
    result = {
        "attempted": len(INDEX_REGISTRY),
        "ok": ok,
        "failed": len(failures),
        "collections": len({c for c, _, _ in INDEX_REGISTRY}),
        "failures": failures,
        "checked_at": datetime.now(timezone.utc).isoformat(),
    }
    LAST_INDEX_STATUS = result
    if failures:
        log.error("[security-ops] %d/%d security indexes FAILED to build: %s",
                  len(failures), len(INDEX_REGISTRY),
                  [f["name"] for f in failures])
    return result


# ---------------------------------------------------------------------------
# Error tracking (optional Sentry)
# ---------------------------------------------------------------------------

_sentry_sdk: Any = None
_sentry_enabled = False


def init_error_tracking(env: Optional[Mapping[str, str]] = None) -> dict:
    """Initialise Sentry only when a DSN is set AND the SDK is installed.

    Returns a status dict; ``enabled`` is only True after a real
    ``sentry_sdk.init``. ``send_default_pii`` is always False.
    """
    global _sentry_sdk, _sentry_enabled
    env = os.environ if env is None else env
    if not isinstance(env, Mapping):
        _sentry_sdk, _sentry_enabled = None, False
        return {"enabled": False, "reason": "invalid_env"}
    dsn = _env_str(env, "SENTRY_DSN").strip()[:2048]
    if not dsn:
        _sentry_sdk, _sentry_enabled = None, False
        return {"enabled": False, "reason": "no_dsn"}
    try:
        import sentry_sdk
    except ImportError:
        _sentry_sdk, _sentry_enabled = None, False
        logger.warning(
            "[security-ops] SENTRY_DSN is set but sentry_sdk is not "
            "installed; error tracking stays disabled. Install "
            "'sentry-sdk[fastapi]' in the deployment image to enable it.")
        return {"enabled": False, "reason": "sdk_missing"}
    rate = _bounded_float(env.get("SENTRY_TRACES_SAMPLE_RATE") or 0,
                          0.0, 0.0, 1.0)
    environment = _env_str(env, "APP_ENV").strip()[:64] or "production"
    sentry_sdk.init(
        dsn=dsn,
        traces_sample_rate=rate,
        environment=environment,
        send_default_pii=False,
    )
    _sentry_sdk, _sentry_enabled = sentry_sdk, True
    return {
        "enabled": True,
        "reason": "initialized",
        "environment": environment,
        "traces_sample_rate": rate,
    }


def capture_exception(exc: BaseException) -> bool:
    """Report ``exc`` if tracking is enabled; safe no-op otherwise."""
    if not _sentry_enabled or _sentry_sdk is None:
        return False
    try:
        _sentry_sdk.capture_exception(exc)
        return True
    except Exception:
        logger.warning("[security-ops] capture_exception failed",
                       exc_info=True)
        return False


# ---------------------------------------------------------------------------
# Background-worker gating
# ---------------------------------------------------------------------------

def background_workers_enabled(
        env: Optional[Mapping[str, str]] = None) -> tuple:
    """Decide whether THIS process may run the in-process background workers.

    The workers (abandoned-draft/search nudges, scheduled broadcasts, media
    cleanup retry, daily digest) assume a single runner; with several
    uvicorn workers each would fire duplicates. Rules:
    - BACKGROUND_WORKER_MODE=off    -> never run here.
    - BACKGROUND_WORKER_MODE=leader -> run here (operator asserts this is
      the single designated instance; use when scaling web workers out).
    - unset/other: run only when the worker count is <= 1, where the count
      comes from WEB_CONCURRENCY, else UVICORN_WORKERS, else 1.
    Returns (enabled, human-readable reason).
    """
    env = os.environ if env is None else env
    if not isinstance(env, Mapping):
        return False, "invalid env (not a mapping): workers off (fail closed)"
    if env.get("BACKGROUND_WORKER_MODE") is not None and not isinstance(
            env.get("BACKGROUND_WORKER_MODE"), str):
        return False, "unparsable BACKGROUND_WORKER_MODE: workers off (fail closed)"
    mode = _env_str(env, "BACKGROUND_WORKER_MODE").strip().lower()
    if mode in ("off", "false", "no", "0", "disabled"):
        return False, "BACKGROUND_WORKER_MODE=off"
    if mode in ("leader", "on", "true", "yes", "1"):
        return True, f"BACKGROUND_WORKER_MODE={mode} (designated runner)"
    workers = None
    source = None
    for key in ("WEB_CONCURRENCY", "UVICORN_WORKERS"):
        if env.get(key) is not None and not isinstance(env.get(key), str):
            source, workers = key, None
            break
        raw = _env_str(env, key).strip()
        if raw:
            source = key
            try:
                workers = int(raw)
            except ValueError:
                workers = None
            break
    if source and (workers is None or workers < 1):
        # Fail CLOSED (Phase 7 closure): an unparsable/non-positive worker
        # count must not silently enable in-process workers in what may
        # be a multi-worker deployment (duplicate digests/notifications).
        logger.error(
            "[security-ops] %s=%r is unparsable; background workers OFF "
            "(fail closed). Fix the value or set "
            "BACKGROUND_WORKER_MODE=leader on one instance.",
            source, env.get(source))
        return False, (f"unparsable {source}={env.get(source)!r}: "
                       "workers off (fail closed)")
    if workers is None:
        return True, "single worker (no worker count configured, assuming 1)"
    if workers <= 1:
        return True, f"single worker ({source}={workers})"
    return False, (
        f"{source}={workers} > 1: in-process workers would duplicate; "
        "set BACKGROUND_WORKER_MODE=leader on one instance to run them")


# ---------------------------------------------------------------------------
# Daily digest: atomic once-per-day claim + scheduler loop
# ---------------------------------------------------------------------------

DIGEST_CLAIM_KEY = "daily_digest_claim"


def _is_duplicate_key(exc: BaseException) -> bool:
    return (type(exc).__name__ == "DuplicateKeyError"
            or getattr(exc, "code", None) == 11000)


DIGEST_LEASE_SECONDS = 1800


async def claim_daily_digest(db: Any, day: str,
                             lease_seconds: int = DIGEST_LEASE_SECONDS):
    """Atomically claim ``day`` (YYYY-MM-DD, UTC) for the daily digest.

    Smoke16-A lease: the claim is a RUNNING lease, not a permanent
    sent marker. A process that dies mid-run no longer burns the
    whole day — once ``lease_expires_at`` passes, another caller may
    reclaim the same day (per-user sent markers in the caller stop
    double-sends). A COMPLETED claim (complete_daily_digest) and a
    legacy claim with no lease/status are never reclaimed same-day.
    Exactly one concurrent caller wins: losers match nothing and
    their upsert insert collides with the unique _key index
    (DuplicateKey -> False). Requires the settings _key unique
    index from INDEX_REGISTRY. Other database errors propagate.

    Round16-D fencing: the winner gets a fencing TOKEN (str);
    losers get False. complete/release must present the token —
    a stale holder whose lease was reclaimed can no longer
    complete (burning the new holder's day) or release (deleting
    the new holder's claim) after the fact.
    """
    if not _valid_day(day):
        return False
    now = datetime.now(timezone.utc)
    now_iso = now.isoformat()
    lease_iso = (now + timedelta(seconds=_bounded_int(
        lease_seconds, DIGEST_LEASE_SECONDS, 60, 86400))).isoformat()
    fencing_token = secrets.token_urlsafe(24)
    try:
        result = await _collection(db, "settings").update_one(
            {"_key": DIGEST_CLAIM_KEY, "$or": [
                {"value.day": {"$ne": day}},
                {"value.day": day, "value.status": "running",
                 "value.lease_expires_at": {"$lte": now_iso}},
            ]},
            {"$set": {
                "_key": DIGEST_CLAIM_KEY,
                "value": {"day": day, "claimed_at": now_iso,
                          "status": "running",
                          "fencing_token": fencing_token,
                          "lease_expires_at": lease_iso},
                "updated_at": now_iso,
            }},
            upsert=True,
        )
    except Exception as exc:
        if _is_duplicate_key(exc):
            return False
        raise
    if getattr(result, "upserted_id", None) is not None:
        return fencing_token
    if getattr(result, "matched_count", 0) \
            or getattr(result, "modified_count", 0):
        return fencing_token
    return False


async def complete_daily_digest(db: Any, day: str,
                                fencing_token: str = "") -> bool:
    """Mark ``day``'s claim completed (Smoke16-A): only a run with
    no failed recipients may complete; a completed day is never
    reclaimed, however old its lease is. Round16-D: guarded by
    the fencing token — a stale holder (lease reclaimed) or a
    caller without the token cannot complete another run's day."""
    if not _valid_day(day) or not _valid_token(fencing_token):
        return False
    now_iso = datetime.now(timezone.utc).isoformat()
    result = await _collection(db, "settings").update_one(
        {"_key": DIGEST_CLAIM_KEY, "value.day": day,
         "value.fencing_token": fencing_token,
         "value.status": "running"},
        {"$set": {"value.status": "completed",
                  "value.completed_at": now_iso,
                  "value.lease_expires_at": None,
                  "updated_at": now_iso}})
    return bool(getattr(result, "matched_count", 0)
                or getattr(result, "modified_count", 0))


async def release_daily_digest(db: Any, day: str,
                               fencing_token: str = "") -> bool:
    """Release ``day``'s claim after a failed run (Phase 7 closure).

    Only the claim for that exact day is removed, so the external cron
    fallback (or a later scheduler tick in another process) can retry
    the same day instead of the day being marked sent forever. Returns
    True when a claim was actually removed. Round16-D: guarded by
    the fencing token — a stale holder must not delete the claim
    of the run that reclaimed its expired lease.
    """
    if not _valid_day(day) or not _valid_token(fencing_token):
        return False
    result = await _collection(db, "settings").delete_one(
        {"_key": DIGEST_CLAIM_KEY, "value.day": day,
         "value.fencing_token": fencing_token,
         "value.status": "running"})
    return bool(getattr(result, "deleted_count", 0))


def digest_due(now_utc: datetime, hour_utc: int) -> bool:
    """True once ``hour_utc`` has been reached today (UTC).

    Catch-up semantics: a process that starts after the hour still runs
    today's digest; claim_daily_digest prevents a second run the same day.
    Naive datetimes are treated as UTC.
    """
    if not isinstance(now_utc, datetime):
        raise ValueError(f"now_utc must be datetime: {type(now_utc).__name__}")
    hour = _bounded_int(hour_utc, -1, 0, 23)
    if hour < 0 or (isinstance(hour_utc, (int, float))
                    and not isinstance(hour_utc, bool)
                    and (not 0 <= hour_utc <= 23
                         or (isinstance(hour_utc, float)
                             and not hour_utc.is_integer()))):
        raise ValueError(f"hour_utc out of range: {hour_utc!r:.60}")
    if now_utc.tzinfo is None:
        now_utc = now_utc.replace(tzinfo=timezone.utc)
    return now_utc.astimezone(timezone.utc).hour >= hour


async def daily_digest_scheduler(
        db: Any,
        run_digest: Callable[[str], Awaitable[Any]],
        *,
        hour_utc: int = 17,
        interval_s: float = 60,
        logger: Optional[Any] = None,
        now_fn: Optional[Callable[[], datetime]] = None,
        max_iterations: Optional[int] = None) -> None:
    """Loop: when due, claim today, then ``await run_digest(day)``.

    The caller decides whether this process runs workers at all (see
    background_workers_enabled). A failed run RELEASES the claim so the
    external cron fallback can retry the same day (Phase 7 closure:
    already-sent must only follow success); this process remembers the
    failed day and does not itself re-claim it, so a persistently broken
    digest cannot spam partial retries every tick. CancelledError
    propagates for shutdown. ``max_iterations`` exists for tests.
    """
    log = logger if logger is not None and hasattr(logger, "warning") else globals()["logger"]
    interval_s = _bounded_float(interval_s, 60.0, 0.0, 3600.0)
    if max_iterations is not None:
        max_iterations = _bounded_int(max_iterations, 0, 0, 10 ** 9)
    now_fn = now_fn or (lambda: datetime.now(timezone.utc))
    iterations = 0
    failed_days = set()
    while max_iterations is None or iterations < max_iterations:
        iterations += 1
        claimed_day = None
        claimed_token = ""
        try:
            now = now_fn()
            if now.tzinfo is None:
                now = now.replace(tzinfo=timezone.utc)
            now = now.astimezone(timezone.utc)
            if digest_due(now, hour_utc):
                day = now.date().isoformat()
                _token = (await claim_daily_digest(db, day)
                          if day not in failed_days else False)
                if _token:
                    claimed_day = day
                    claimed_token = _token
                    log.info("[security-ops] daily digest claimed for %s",
                             day)
                    result = await run_digest(day)
                    # Smoke16-A: all-fail / partial-fail runs release
                    # the lease so the cron fallback can retry the
                    # failed recipients (sent markers skip the rest);
                    # this process still will not self-retry today.
                    if isinstance(result, dict) and result.get("failed"):
                        failed_days.add(claimed_day)
                        await release_daily_digest(
                            db, claimed_day, claimed_token)
                    else:
                        await complete_daily_digest(
                            db, claimed_day, claimed_token)
                    claimed_day = None
                    claimed_token = ""
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.warning("[security-ops] daily digest loop error: %s", exc)
            capture_exception(exc)
            if claimed_day:
                # Release so the cron fallback can retry today; this
                # process will not re-claim the failed day itself.
                failed_days.add(claimed_day)
                try:
                    await release_daily_digest(
                        db, claimed_day, claimed_token)
                except Exception as rel_exc:
                    log.warning("[security-ops] digest claim release "
                                "failed: %s", rel_exc)
        if max_iterations is not None and iterations >= max_iterations:
            break
        await asyncio.sleep(interval_s)
