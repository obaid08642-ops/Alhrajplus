"""POST90 2أ-3: batched seller-analytics events, off the request path.

Browse/detail/chat requests used to write ``seller_events`` rows
inside the request (one ``insert_many`` of ~20 impression rows per
browse page). ``server.py`` later grew an ad-hoc in-process buffer
(``_IMPRESSION_BUFFER``, flush at 500 rows / 2 s), but it is
unbounded, silently drops the batch on any Mongo error, has no
dedupe, no stats, no TTL and no shutdown flush. This module is the
bounded, observable replacement, following ``counter_batch.py``'s
pattern (coalesce in memory, one unordered ``bulk_write`` per flush,
background timer task that exits when idle, ``stop()`` flushes).

Semantics, stated plainly:

* ``enqueue*`` is synchronous and never blocks or raises into the
  request: it only touches an in-memory dict. Size/time flushes run
  as background tasks. Analytics lag is at most ``flush_ms``.
* Identical events (same seller/listing/kind/country/UTC day)
  coalesce into ONE document carrying ``count`` >= 1, so a hot
  listing seen by 300 browsers in one flush window is one insert,
  not 300. ``created_at`` stays the first event's timestamp, so
  day-bucketing is unchanged. READERS MUST SUM ``count`` (default
  1 for legacy rows) -- ``reaudit_gaps.daily_series`` currently
  adds 1 per row and the ``/seller/analytics`` projection does not
  fetch ``count``; both need the one-line change noted in the
  wiring report before this is switched on. ``coalesce=False``
  restores exact one-row-per-event writes if that change is not
  wanted.
* Exact duplicate ``event_id`` values still sitting in the buffer
  are deduped (retry-safe enqueue). Flushed docs use ``_id == id``
  (the uuid the old code already stored in ``id``), so re-flushing
  a partially-applied batch hits duplicate-key on the rows that
  landed instead of double-counting them; those are counted as
  ``dupes``, not errors.
* The buffer is bounded (``max_buffer`` distinct entries). Overflow
  drops the OLDEST entries in one bulk chunk (never blocks, never
  grows without limit under a Mongo outage) and counts them in
  ``stats()["dropped_overflow"]`` -- analytics loss under overload
  is explicit, never silent.
* A failed flush requeues its entries (front, order preserved) up
  to ``max_flush_attempts`` times, then drops and counts them.
  A hard crash loses at most one unflushed buffer; there is no
  Redis write-through here (unlike counters) because seller
  analytics are display-only and the source rows (listings/chats)
  are written immediately elsewhere.
* TTL: legacy rows store ``created_at`` as an ISO *string*, which
  Mongo TTL indexes ignore. New docs also carry ``created_at_dt``
  (a real datetime); ``ttl_index_spec()`` / ``ensure_indexes()``
  put the TTL on that field. Legacy rows without it never expire
  until backfilled -- the spec helper does not pretend otherwise.
"""
from __future__ import annotations

import asyncio
import logging
import os
import time
import uuid
from collections import OrderedDict
from datetime import datetime, timezone
from typing import Optional

logger = logging.getLogger("haraj_plus.seller_events")

DEFAULT_FLUSH_MS = 2000          # matches the ad-hoc buffer's 2 s
DEFAULT_FLUSH_SIZE = 500         # events, matches the ad-hoc 500
DEFAULT_MAX_BUFFER = 10000       # distinct coalesced entries
DEFAULT_RETENTION_DAYS = 180     # analytics reads at most 90 days
DEFAULT_MAX_FLUSH_ATTEMPTS = 3

# Hard caps for operator/env config: this writer's whole point is a
# BOUNDED buffer and a bounded flush cadence. A malformed or huge
# env value (e.g. a 400-digit SELLER_EVENTS_MAX_BUFFER) must not
# silently un-bound memory, park the timer for geological time, or
# mint a TTL Mongo will reject; non-finite/garbage must not crash
# startup construction either.
_MAX_FLUSH_MS = 60_000
_MAX_FLUSH_SIZE = 100_000
_MAX_BUFFER_CAP = 1_000_000
_MAX_RETENTION_DAYS = 3_650
_MAX_FLUSH_ATTEMPTS_CAP = 10


def _bounded_int(value, default, lo, hi) -> int:
    if isinstance(value, bool):
        return default
    try:
        return max(lo, min(hi, int(value)))
    except (TypeError, ValueError, OverflowError):
        return default


def _clean_id(value) -> str:
    """Real id/kind text only: str (stripped) or a sane non-bool
    int. Containers/bools/huge ints are malformed, never
    stringified into a fake seller/listing/kind ('True',
    "['view']") and never crash str() on the request path."""
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, int) and not isinstance(value, bool) \
            and abs(value) < 10 ** 18:
        return str(value)
    return ""


def _clean_coalesce(value) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() not in (
            "0", "false", "no", "off", "")
    if isinstance(value, int):
        return value != 0
    return bool(value)


def _as_utc(value) -> datetime:
    """Accept datetime / ISO string / None -> aware UTC datetime.
    Anything else is malformed and means now, never a str() crash
    (huge int) on the enqueue request path."""
    if value is None:
        return datetime.now(timezone.utc)
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(
            tzinfo=timezone.utc)
    if not isinstance(value, str):
        return datetime.now(timezone.utc)
    text = value.strip()
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return datetime.now(timezone.utc)
    return parsed if parsed.tzinfo else parsed.replace(
        tzinfo=timezone.utc)


def ttl_index_spec(retention_days: int = DEFAULT_RETENTION_DAYS) -> dict:
    """TTL index spec for seller_events (on the datetime field --
    a TTL on the legacy ISO-string ``created_at`` would be a no-op
    that looks like retention and is not)."""
    days = _bounded_int(retention_days, DEFAULT_RETENTION_DAYS,
                        1, _MAX_RETENTION_DAYS)
    return {
        "keys": [("created_at_dt", 1)],
        "name": "seller_events_ttl_created_at_dt",
        "expireAfterSeconds": days * 86400,
    }


def index_specs(retention_days: int = DEFAULT_RETENTION_DAYS) -> list:
    """All seller_events index specs: the existing dashboard
    compound index (kept identical so ensure_indexes is a no-op
    where startup already created it) plus the TTL."""
    return [
        {"keys": [("seller_id", 1), ("kind", 1),
                  ("created_at", -1)],
         "name": "seller_events_seller_kind_created"},
        ttl_index_spec(retention_days),
    ]


async def ensure_indexes(db, retention_days: int =
                         DEFAULT_RETENTION_DAYS) -> dict:
    """Create the seller_events indexes; per-index failures are
    reported, never raised (startup must not die on an index)."""
    results = {}
    coll = db.seller_events
    for spec in index_specs(retention_days):
        kwargs = {"name": spec["name"]}
        if "expireAfterSeconds" in spec:
            kwargs["expireAfterSeconds"] = spec["expireAfterSeconds"]
        try:
            await coll.create_index(spec["keys"], **kwargs)
            results[spec["name"]] = "ok"
        except Exception as exc:  # noqa: BLE001 - reported, not raised
            results[spec["name"]] = f"error: {exc}"
            logger.warning("[seller_events] index %s failed: %s",
                           spec["name"], exc)
    return results


class SellerEventBatcher:
    """Coalescing seller-events writer. ``db`` is a Motor-like
    database (only ``db.seller_events.bulk_write`` is used, with an
    ``insert_many`` fallback for fakes without ``bulk_write``)."""

    def __init__(self, db, *, flush_ms: int = DEFAULT_FLUSH_MS,
                 flush_size: int = DEFAULT_FLUSH_SIZE,
                 max_buffer: int = DEFAULT_MAX_BUFFER,
                 retention_days: int = DEFAULT_RETENTION_DAYS,
                 max_flush_attempts: int =
                 DEFAULT_MAX_FLUSH_ATTEMPTS,
                 coalesce: bool = True, clock=None):
        self.db = db
        self.flush_ms = _bounded_int(flush_ms, DEFAULT_FLUSH_MS,
                                     0, _MAX_FLUSH_MS)
        self.flush_size = _bounded_int(flush_size,
                                       DEFAULT_FLUSH_SIZE,
                                       1, _MAX_FLUSH_SIZE)
        self.max_buffer = _bounded_int(max_buffer,
                                       DEFAULT_MAX_BUFFER,
                                       10, _MAX_BUFFER_CAP)
        self.retention_days = _bounded_int(
            retention_days, DEFAULT_RETENTION_DAYS,
            1, _MAX_RETENTION_DAYS)
        self.max_flush_attempts = _bounded_int(
            max_flush_attempts, DEFAULT_MAX_FLUSH_ATTEMPTS,
            1, _MAX_FLUSH_ATTEMPTS_CAP)
        self.coalesce = _clean_coalesce(coalesce)
        self._clock = clock or time.monotonic
        # key -> entry dict {doc fields..., count, attempts, queued_at}
        self._buffer: "OrderedDict[tuple, dict]" = OrderedDict()
        self._buffered_events = 0
        self._seen_ids: set = set()
        self._task: Optional[asyncio.Task] = None
        self._flush_task: Optional[asyncio.Task] = None
        self._flush_lock = None
        self._closed = False
        self._stats = {
            "enqueued": 0, "rejected": 0, "deduped_ids": 0,
            "coalesced": 0, "flushes": 0, "flush_errors": 0,
            "inserted_docs": 0, "inserted_events": 0, "dupes": 0,
            "dropped_overflow": 0, "dropped_flush_failed": 0,
            "dropped_closed": 0, "no_loop": 0, "requeued": 0,
        }

    @classmethod
    def from_env(cls, db) -> "SellerEventBatcher":
        def _int(name, default):
            try:
                return int(os.environ.get(name) or default)
            except ValueError:
                return default
        return cls(
            db,
            flush_ms=_int("SELLER_EVENTS_BATCH_MS",
                          DEFAULT_FLUSH_MS),
            flush_size=_int("SELLER_EVENTS_FLUSH_SIZE",
                            DEFAULT_FLUSH_SIZE),
            max_buffer=_int("SELLER_EVENTS_MAX_BUFFER",
                            DEFAULT_MAX_BUFFER),
            retention_days=_int("SELLER_EVENTS_RETENTION_DAYS",
                                DEFAULT_RETENTION_DAYS),
            coalesce=os.environ.get(
                "SELLER_EVENTS_COALESCE", "1"))

    # ---- enqueue (request path: sync, bounded, never raises) ----

    def enqueue(self, seller_id, listing_id, kind, country_code,
                *, created_at=None, event_id=None) -> bool:
        """Queue one event. Returns True if accepted (including
        coalesced into an existing entry), False if rejected,
        deduped, or the batcher is closed. Never blocks."""
        if self._closed:
            self._stats["dropped_closed"] += 1
            return False
        seller_id = _clean_id(seller_id)
        listing_id = _clean_id(listing_id)
        kind = _clean_id(kind)
        if not seller_id or not listing_id or not kind:
            self._stats["rejected"] += 1
            return False
        event_id = _clean_id(event_id) or str(uuid.uuid4())
        if event_id in self._seen_ids:
            self._stats["deduped_ids"] += 1
            return False
        when = _as_utc(created_at)
        cc = country_code.strip().upper() \
            if isinstance(country_code, str) \
            and country_code.strip() else None
        if self.coalesce:
            key = (seller_id, listing_id, kind, cc or "",
                   when.date().isoformat())
        else:
            key = (event_id,)
        entry = self._buffer.get(key)
        if entry is not None:
            entry["count"] += 1
            entry["ids"].add(event_id)
            self._stats["coalesced"] += 1
        else:
            self._buffer[key] = {
                "id": event_id, "seller_id": seller_id,
                "listing_id": listing_id, "kind": kind,
                "country_code": cc, "created_at": when.isoformat(),
                "created_at_dt": when, "count": 1, "attempts": 0,
                "ids": {event_id},
                "queued_at": self._clock(),
            }
            self._enforce_bound()
        self._seen_ids.add(event_id)
        self._buffered_events += 1
        self._stats["enqueued"] += 1
        self._maybe_schedule()
        return True

    def enqueue_row(self, row: dict) -> bool:
        """Drop-in for the old ``_enqueue_seller_event_rows`` row
        shape ({id, seller_id, listing_id, kind, country_code,
        created_at})."""
        if not isinstance(row, dict):
            self._stats["rejected"] += 1
            return False
        return self.enqueue(
            row.get("seller_id"), row.get("listing_id"),
            row.get("kind"), row.get("country_code"),
            created_at=row.get("created_at"),
            event_id=row.get("id"))

    def enqueue_rows(self, rows) -> int:
        if not isinstance(rows, (list, tuple)):
            return 0
        return sum(1 for row in rows if self.enqueue_row(row))

    def record_impressions(self, items, country_code) -> int:
        """Drop-in for ``_record_impressions``: one impressions
        event per browse item that has both id and user_id."""
        accepted = 0
        if not isinstance(items, (list, tuple)):
            return 0
        for item in items:
            if isinstance(item, dict) and item.get("id") \
                    and item.get("user_id"):
                if self.enqueue(item["user_id"], item["id"],
                                "impressions", country_code):
                    accepted += 1
        return accepted

    def _enforce_bound(self) -> None:
        """Drop-oldest-bulk: when over capacity, evict the oldest
        chunk (10% of capacity, at least the overflow) in one pass
        so a sustained flood does not pay per-event eviction."""
        overflow = len(self._buffer) - self.max_buffer
        if overflow <= 0:
            return
        drop_n = max(overflow, self.max_buffer // 10, 1)
        for _ in range(min(drop_n, len(self._buffer))):
            _key, entry = self._buffer.popitem(last=False)
            self._buffered_events -= entry["count"]
            self._stats["dropped_overflow"] += entry["count"]
            self._seen_ids.difference_update(entry["ids"])

    def _maybe_schedule(self, allow_immediate: bool = True) -> None:
        if self._closed or not self._buffer:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            # No loop (sync context): events stay buffered for the
            # next flush()/stop() from async code. Counted, not lost
            # silently.
            self._stats["no_loop"] += 1
            return
        if allow_immediate and (self.flush_ms == 0 or
                self._buffered_events >= self.flush_size):
            if self._flush_task is None or self._flush_task.done():
                self._flush_task = loop.create_task(self.flush())
        elif self._task is None or self._task.done():
            self._task = loop.create_task(self._flush_loop())

    async def _flush_loop(self) -> None:
        try:
            while True:
                await asyncio.sleep(self.flush_ms / 1000.0)
                if self._buffer:
                    await self.flush()
                if not self._buffer:
                    return  # idle: exit; next enqueue restarts
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - timer must not kill app
            logger.warning("[seller_events] flush loop failed",
                           exc_info=True)

    # ---- flush (background / shutdown / cron) ----

    async def flush(self) -> dict:
        """Write all buffered entries as ONE unordered bulk_write.
        Never raises. Returns {ops, events, inserted, dupes,
        dropped, error}."""
        if self._flush_lock is None:
            self._flush_lock = asyncio.Lock()
        async with self._flush_lock:
            return await self._flush_locked()

    async def _flush_locked(self) -> dict:
        if not self._buffer:
            return {"ops": 0, "events": 0, "inserted": 0,
                    "dupes": 0, "dropped": 0, "error": False}
        entries = list(self._buffer.values())
        self._buffer.clear()
        events = self._buffered_events
        self._buffered_events = 0
        self._seen_ids = {e["id"] for e in self._buffer.values()}
        docs = [self._doc(e) for e in entries]
        try:
            inserted, dupes, failed_idx = await self._write(docs)
        except Exception:  # noqa: BLE001 - requeue/drop below
            self._stats["flush_errors"] += 1
            logger.warning("[seller_events] flush failed; "
                           "entries requeued/dropped per attempts",
                           exc_info=True)
            dropped = self._requeue(entries)
            # Timer retry only: an immediate reschedule after a
            # Mongo failure would hot-loop until attempts run out.
            self._maybe_schedule(allow_immediate=False)
            return {"ops": len(docs), "events": events,
                    "inserted": 0, "dupes": 0, "dropped": dropped,
                    "error": True}
        self._stats["flushes"] += 1
        self._stats["inserted_docs"] += inserted
        self._stats["dupes"] += dupes
        failed = [entries[i] for i in failed_idx
                  if 0 <= i < len(entries)]
        dropped = self._requeue(failed) if failed else 0
        if failed:
            self._stats["flush_errors"] += 1
        self._maybe_schedule()
        ok_events = events - sum(e["count"] for e in failed)
        self._stats["inserted_events"] += max(0, ok_events)
        return {"ops": len(docs), "events": events,
                "inserted": inserted, "dupes": dupes,
                "dropped": dropped, "error": bool(failed)}

    @staticmethod
    def _doc(entry: dict) -> dict:
        # _id == id: retry of a partially-applied batch dedupes on
        # duplicate-key instead of double-counting. Legacy readers
        # project _id out; `count` is new (see module docstring).
        return {
            "_id": entry["id"], "id": entry["id"],
            "seller_id": entry["seller_id"],
            "listing_id": entry["listing_id"],
            "kind": entry["kind"],
            "country_code": entry["country_code"],
            "created_at": entry["created_at"],
            "created_at_dt": entry["created_at_dt"],
            "count": entry["count"],
        }

    async def _write(self, docs):
        """Returns (inserted, dupes, failed_indices). Raises only
        when nothing is known to have landed (whole-batch retry)."""
        coll = self.db.seller_events
        bulk = getattr(coll, "bulk_write", None)
        if bulk is None:
            result = await coll.insert_many(docs, ordered=False)
            inserted = len(getattr(result, "inserted_ids", docs)
                           or docs)
            return inserted, 0, []
        from pymongo import InsertOne
        try:
            result = await bulk([InsertOne(d) for d in docs],
                                ordered=False)
        except Exception as exc:  # BulkWriteError carries details
            details = getattr(exc, "details", None) or {}
            write_errors = details.get("writeErrors") or []
            if not write_errors and "nInserted" not in details:
                raise
            dupes, failed = 0, []
            for err in write_errors:
                if err.get("code") == 11000:
                    dupes += 1  # already landed on an earlier try
                elif isinstance(err.get("index"), int):
                    failed.append(err["index"])
            return int(details.get("nInserted") or 0), dupes, failed
        return int(getattr(result, "inserted_count", len(docs))
                   or 0), 0, []

    def _requeue(self, entries) -> int:
        """Put failed entries back at the front (order preserved),
        merging counts into same-key entries enqueued meanwhile.
        Entries past max_flush_attempts are dropped + counted.
        Returns events dropped."""
        dropped = 0
        survivors = []
        for entry in entries:
            entry["attempts"] += 1
            if entry["attempts"] >= self.max_flush_attempts:
                dropped += entry["count"]
                self._stats["dropped_flush_failed"] += entry["count"]
            else:
                survivors.append(entry)
        for entry in reversed(survivors):
            if self.coalesce:
                key = (entry["seller_id"], entry["listing_id"],
                       entry["kind"], entry["country_code"] or "",
                       entry["created_at"][:10])
            else:
                key = (entry["id"],)
            current = self._buffer.get(key)
            if current is not None and current is not entry:
                current["count"] += entry["count"]
            else:
                self._buffer[key] = entry
                self._buffer.move_to_end(key, last=False)
            self._buffered_events += entry["count"]
            self._seen_ids.update(entry["ids"])
            self._stats["requeued"] += entry["count"]
        if survivors:
            self._enforce_bound()
        return dropped

    # ---- shutdown / stats ----

    async def stop(self) -> dict:
        """Shutdown hook body: stop the timer, flush what is left,
        refuse further enqueues. Safe to call twice."""
        self._closed = True
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):
                pass
        if self._flush_task and not self._flush_task.done():
            try:
                await self._flush_task
            except (asyncio.CancelledError, Exception):
                pass
        return await self.flush()

    def stats(self) -> dict:
        oldest_age = None
        if self._buffer:
            oldest = next(iter(self._buffer.values()))
            oldest_age = max(0.0, self._clock()
                             - oldest["queued_at"])
        return {**self._stats,
                "buffered_entries": len(self._buffer),
                "buffered_events": self._buffered_events,
                "oldest_buffered_age_s": oldest_age,
                "closed": self._closed,
                "flush_ms": self.flush_ms,
                "flush_size": self.flush_size,
                "max_buffer": self.max_buffer}


def make_shutdown_hook(batcher: SellerEventBatcher):
    """Return an async zero-arg callable for the app shutdown
    event: ``await make_shutdown_hook(batcher)()`` flushes the
    buffer so a graceful deploy loses no analytics."""
    async def _shutdown() -> dict:
        return await batcher.stop()
    return _shutdown
