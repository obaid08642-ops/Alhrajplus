"""Fan-out worker: consumes the priority-lane job queue.

Run as its own process/service (stateless, scale horizontally):

    cd backend && JOB_QUEUE_MODE=redis REDIS_URL=rediss://... \
        python scale_worker.py

With JOB_QUEUE_MODE=memory the queue lives in the API process, so
this standalone worker cannot see it -- use
JOB_QUEUE_INLINE_WORKER=1 in the API instead (single instance only).

Lanes (scale_foundation.PriorityJobQueue, POST90 audit 2أ-5):
critical (chat/notification/security job types), normal (legacy
stream, e.g. listing_fanout), bulk (digest/report/...). Worker
concurrency is partitioned per lane so bulk jobs can never occupy
every slot ahead of critical work. Registering a handler under a
job type is enough -- its lane was decided at enqueue by
classify_lane (or the producer's explicit lane= override).

Handlers are idempotent by design (per-recipient dedupe keys in the
notification dispatchers), which at-least-once delivery requires.
"""
import asyncio
import logging
import math
import os
import signal

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("haraj_plus.scale_worker")


def _bounded_int(value, default, lo, hi):
    """Operator/env/payload numbers must never crash or un-bound the
    worker: malformed/bool/non-finite reads as ``default``, real
    values clamp to [lo, hi]. Ordinary config is unchanged."""
    if isinstance(value, bool):
        return default
    try:
        number = int(value)
    except (TypeError, ValueError, OverflowError):
        try:
            as_float = float(value)
        except (TypeError, ValueError, OverflowError):
            return default
        if not math.isfinite(as_float):
            return default
        number = int(as_float)
    return max(lo, min(number, hi))


def _env_int(name, default, lo, hi):
    raw = os.environ.get(name)
    return default if raw is None else _bounded_int(raw, default, lo, hi)


def build_handlers(server):
    async def listing_fanout(payload: dict) -> None:
        listing_id = payload.get("listing_id")
        if not listing_id:
            return
        listing = await server.db.listings.find_one(
            {"id": listing_id}, {"_id": 0})
        if not listing or listing.get("moderation") != "approved":
            return  # deleted / un-approved since enqueue: no fan-out
        await server._notify_category_watchers(listing)
        await server._dispatch_saved_search_alerts_bg(listing)
        await server._dispatch_wanted_matches_bg(listing)

    async def archive_expired_listings(payload: dict) -> None:
        # POST90 2أ-8: bulk lane (archive prefix). Idempotent and
        # renew-race-safe in listing_archive; payload may bound the
        # sweep (batch/grace_days) or dry_run it.
        import listing_archive
        counts = await listing_archive.archive_expired_listings(
            server.db,
            batch=_bounded_int(payload.get("batch") or 500, 500, 1, 5000),
            days=(_bounded_int(payload["grace_days"], 0, 0, 3650)
                  if payload.get("grace_days") is not None else None),
            dry_run=bool(payload.get("dry_run")))
        if counts["archived"] or counts["skipped_race"]:
            logger.info("[worker] listing archive %s", counts)

    # listing_fanout (normal) + archive_expired_listings (bulk) are
    # enqueued today. When producers start enqueueing critical types
    # (notification_*, chat_*, security_*), register their handlers
    # here -- no queue changes needed.
    return {"listing_fanout": listing_fanout,
            "archive_expired_listings": archive_expired_listings}


async def _pressure_logger(queue, stop: asyncio.Event) -> None:
    """Periodic backpressure signal in the worker log: lane depth /
    cap / level, so a filling bulk lane is visible before shedding
    starts. JOB_QUEUE_PRESSURE_LOG_S=0 disables."""
    interval = _env_int("JOB_QUEUE_PRESSURE_LOG_S", 60, 0, 86400)
    if interval <= 0:
        return
    while not stop.is_set():
        try:
            await asyncio.wait_for(stop.wait(), timeout=interval)
            return
        except asyncio.TimeoutError:
            pass
        try:
            pressure = await queue.pressure()
            logger.info("[worker] queue pressure level=%s lanes=%s",
                        pressure["level"], {
                            lane: f"{d['depth']}/{d['cap']}"
                            for lane, d in
                            pressure["lanes"].items()})
        except Exception:
            logger.debug("[worker] pressure read failed",
                         exc_info=True)


async def _archive_periodic(server, stop: asyncio.Event) -> None:
    """Periodic expired-listing archive sweep (POST90 2أ-8), so the
    job runs even when nobody enqueues it. Every worker may run it:
    the sweep is idempotent and conditional-delete race-safe, so
    duplicates only split the batch. LISTING_ARCHIVE_INTERVAL_S=0
    disables; default hourly, first sweep one interval after boot
    (deploy-time migration job owns the immediate pass)."""
    interval = _env_int("LISTING_ARCHIVE_INTERVAL_S", 3600, 0, 604800)
    if interval <= 0:
        return
    import listing_archive
    while not stop.is_set():
        try:
            await asyncio.wait_for(stop.wait(), timeout=interval)
            return
        except asyncio.TimeoutError:
            pass
        try:
            counts = await listing_archive.archive_expired_listings(
                server.db)
            if counts["archived"] or counts["skipped_race"]:
                logger.info("[worker] listing archive %s", counts)
        except Exception:
            logger.warning("[worker] listing archive failed",
                           exc_info=True)


async def main() -> None:
    import scale_foundation
    import server  # heavy import: full app wiring, DB handles

    queue = scale_foundation.get_priority_queue()
    concurrency = _env_int("JOB_WORKER_CONCURRENCY", 8, 1, 256)
    logger.info("[worker] backend=%s streams=%s partition=%s",
                queue.backend, queue.lane_streams,
                scale_foundation.lane_concurrency(concurrency))
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, stop.set)
        except NotImplementedError:
            pass
    pressure_task = asyncio.ensure_future(
        _pressure_logger(queue, stop))
    archive_task = asyncio.ensure_future(
        _archive_periodic(server, stop))
    try:
        await queue.run_worker(
            build_handlers(server),
            concurrency=concurrency,
            stop=stop)
    finally:
        stop.set()
        pressure_task.cancel()
        archive_task.cancel()
        await asyncio.gather(pressure_task, archive_task,
                             return_exceptions=True)
    logger.info("[worker] stopped admission=%s lanes=%s",
                queue.stats, queue.lane_stats())


if __name__ == "__main__":
    asyncio.run(main())
