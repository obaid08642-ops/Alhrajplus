"""Phase B: batched light-interaction counters + shared dedupe.

Views, clicks, favorites (the like), comment counts and ad
impressions/clicks were one Mongo ``$inc`` per event -- at browse
scale the counter write rivals the read that produced it. This
module coalesces increments per (collection, id, field) and
flushes them as ONE unordered ``bulk_write`` of pipeline updates
(``max(0, field + delta)`` so a coalesced favorites decrement can
never drive the counter negative).

Not losing data, in order of strength:

1. Redis configured (production): every event is written through
   to a Redis hash (``HINCRBY``) before ``add()`` returns, so a
   process crash loses nothing already acknowledged. Flush claims
   the hash by ``RENAME`` to a batch key, records the batch in
   Mongo ``counter_flushes``, bulk-applies, marks it done and
   deletes the batch key. Recovery replays orphaned batch keys:
   done batches are dropped, others re-applied. That is
   at-least-once: a crash between bulk-apply and mark-done can
   double-count one batch. Counters are display/analytics numbers
   (the favorite/comment ROWS are the source of truth and are
   written immediately); ``reconcile()`` recomputes them from the
   rows, which bounds any drift to one reconcile interval.
2. No Redis (single instance / tests): in-memory coalescing,
   flushed on interval, on size, and on shutdown. A hard crash
   loses at most one flush interval of counter increments --
   stated plainly, never silent. ``COUNTER_BATCH_MS=0`` (the test
   default) flushes inline per event, preserving the old
   immediate semantics where suites assert them.

``DedupeGate`` is the fleet-wide version of the per-process
view/click/ad dedupe dicts: Redis ``SET NX EX`` when available
(one count per viewer per window across ALL instances), memory
fallback with the same semantics per instance.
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

logger = logging.getLogger("shaary.counters")

NS = "hp:v2"
_PENDING = f"{NS}:counters:pending"
_PROCESSING_PREFIX = f"{NS}:counters:processing:"


def _field_key(collection: str, doc_id: str, field: str,
               guard: Optional[dict] = None) -> str:
    # Guard (e.g. ads active=True) rides in the key so a guarded
    # and unguarded increment for the same doc never merge into a
    # write with the wrong filter. Only flat equality guards.
    g = ""
    if guard:
        g = "|" + ",".join(f"{k}={guard[k]!r}"
                           for k in sorted(guard))
    return f"{collection}|{doc_id}|{field}{g}"


def _parse_field_key(key: str):
    parts = key.split("|")
    if len(parts) < 3:
        return None
    collection, doc_id, field = parts[0], parts[1], parts[2]
    guard = {}
    if len(parts) > 3 and parts[3]:
        for pair in parts[3].split(","):
            if "=" in pair:
                k, v = pair.split("=", 1)
                guard[k] = True if v == "True" else \
                    False if v == "False" else v.strip("'\"")
    return collection, doc_id, field, guard


def _env_int(name: str, default: int, cap: int) -> int:
    """Bounded int from env; malformed/empty falls back to default.

    Bare int() on a typo'd COUNTER_BATCH_* value crashed from_env
    (boot) with ValueError, and a huge flush_ms parked the flush
    loop in asyncio.sleep effectively forever, so counters only
    moved on size/shutdown. Clamp to [0, cap] instead.
    """
    raw = os.environ.get(name)
    if raw is None or not str(raw).strip():
        return default
    try:
        return max(0, min(int(str(raw).strip()), cap))
    except (TypeError, ValueError, OverflowError):
        return default


class CounterBatcher:
    """Coalescing counter writer. ``db`` is a Motor-like database;
    ``redis_client`` an async redis client or None. ``holder`` may
    be scale_layer's shared holder (client()/breaker) so counters
    share the one pool/breaker instead of opening another."""

    def __init__(self, db, *, redis_client=None, holder=None,
                 flush_ms: int = 1000, max_distinct: int = 500,
                 max_events: int = 5000):
        self.db = db
        self._redis_client = redis_client
        self._holder = holder
        self.flush_ms = max(0, int(flush_ms))
        self.max_distinct = max(10, int(max_distinct))
        self.max_events = max(10, int(max_events))
        self._mem: dict = {}          # field_key -> delta
        self._events_since_flush = 0
        self._task: Optional[asyncio.Task] = None
        self._flush_lock = None
        self.stats = {"added": 0, "flushes": 0, "applied_ops": 0,
                      "applied_events": 0, "redis_errors": 0,
                      "flush_errors": 0, "replayed_batches": 0}

    @classmethod
    def from_env(cls, db, holder=None) -> "CounterBatcher":
        default_ms = 0 if os.environ.get("APP_ENV") == "test" else 1000
        return cls(
            db, holder=holder,
            flush_ms=_env_int("COUNTER_BATCH_MS", default_ms, 60_000),
            max_distinct=_env_int(
                "COUNTER_BATCH_MAX_DISTINCT", 500, 100_000),
            max_events=_env_int(
                "COUNTER_BATCH_MAX_EVENTS", 5000, 1_000_000))

    def _redis(self):
        if self._holder is not None:
            client = self._holder.client()
            if client is not None and self._holder.breaker.allow():
                return client
            return None
        return self._redis_client

    async def add(self, collection: str, doc_id: str, field: str,
                  delta: int = 1,
                  guard: Optional[dict] = None) -> dict:
        """Record one increment. Returns {"queued": True} or, in
        inline mode, {"queued": False, "matched": n} so callers
        that reported matched_count (ads) keep exact semantics."""
        if not doc_id or not field or not delta:
            return {"queued": False, "matched": 0}
        key = _field_key(collection, str(doc_id), field, guard)
        self.stats["added"] += 1
        client = self._redis()
        if client is not None:
            try:
                await client.hincrby(_PENDING, key, int(delta))
                if self._holder is not None:
                    self._holder.breaker.ok()
            except Exception:
                self.stats["redis_errors"] += 1
                if self._holder is not None:
                    self._holder.breaker.fail()
                self._mem[key] = self._mem.get(key, 0) + int(delta)
        else:
            self._mem[key] = self._mem.get(key, 0) + int(delta)
        self._events_since_flush += 1
        if self.flush_ms == 0:
            result = await self.flush()
            return {"queued": False,
                    "matched": result.get("matched", 0)}
        if (len(self._mem) >= self.max_distinct
                or self._events_since_flush >= self.max_events):
            await self.flush()
        else:
            self._ensure_task()
        return {"queued": True}

    def _ensure_task(self) -> None:
        if self._task is None or self._task.done():
            try:
                self._task = asyncio.get_running_loop().create_task(
                    self._flush_loop())
            except RuntimeError:
                pass

    async def _flush_loop(self) -> None:
        try:
            while True:
                await asyncio.sleep(self.flush_ms / 1000.0)
                if self._mem or self._events_since_flush:
                    await self.flush()
                if not self._mem and not self._events_since_flush:
                    # Idle: exit; next add() restarts. Redis-side
                    # pending from other instances is flushed by
                    # whichever instance next adds or by reconcile.
                    return
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.warning("[counters] flush loop failed",
                           exc_info=True)

    async def flush(self) -> dict:
        """Apply all pending deltas (memory + Redis) in bulk.

        Never raises: on Mongo failure the deltas are put back
        (memory) / left in the processing key (Redis) for the
        next flush or recovery, so a transient outage delays
        counters instead of dropping them."""
        if self._flush_lock is None:
            self._flush_lock = asyncio.Lock()
        async with self._flush_lock:
            return await self._flush_locked()

    async def _flush_locked(self) -> dict:
        deltas: dict = {}
        batch_id = None
        client = self._redis()
        if client is not None:
            try:
                batch_id = uuid.uuid4().hex
                processing = _PROCESSING_PREFIX + batch_id
                try:
                    await client.rename(_PENDING, processing)
                except Exception:
                    batch_id = None  # no pending hash: nothing to do
                if batch_id:
                    raw = await client.hgetall(processing)
                    for k, v in (raw or {}).items():
                        try:
                            deltas[k] = deltas.get(k, 0) + int(v)
                        except (TypeError, ValueError):
                            continue
            except Exception:
                self.stats["redis_errors"] += 1
                if self._holder is not None:
                    self._holder.breaker.fail()
                batch_id = None
        for k, v in self._mem.items():
            deltas[k] = deltas.get(k, 0) + v
        self._mem = {}
        events = self._events_since_flush
        self._events_since_flush = 0
        deltas = {k: v for k, v in deltas.items() if v}
        if not deltas:
            if batch_id and client is not None:
                try:
                    await client.delete(
                        _PROCESSING_PREFIX + batch_id)
                except Exception:
                    pass
            return {"ops": 0, "matched": 0}
        try:
            if batch_id:
                await self._record_batch(batch_id, "applying",
                                         len(deltas))
            matched = await self._apply(deltas)
        except Exception:
            self.stats["flush_errors"] += 1
            logger.warning("[counters] flush apply failed; "
                           "deltas retained", exc_info=True)
            if not batch_id:
                # Memory-only deltas go back for the next flush.
                for k, v in deltas.items():
                    self._mem[k] = self._mem.get(k, 0) + v
                self._events_since_flush += events
            # With a batch_id the Redis processing key still holds
            # the deltas; recover() replays it.
            return {"ops": 0, "matched": 0, "error": True}
        self.stats["flushes"] += 1
        self.stats["applied_ops"] += len(deltas)
        self.stats["applied_events"] += events
        if batch_id and client is not None:
            try:
                await self._record_batch(batch_id, "done",
                                         len(deltas))
                await client.delete(_PROCESSING_PREFIX + batch_id)
            except Exception:
                # Done-record or cleanup failed: recovery sees an
                # applying batch and may re-apply (at-least-once,
                # documented). Reconcile bounds the drift.
                logger.warning("[counters] batch cleanup failed",
                               exc_info=True)
        return {"ops": len(deltas), "matched": matched}

    async def _record_batch(self, batch_id: str, state: str,
                            ops: int) -> None:
        try:
            await self.db.counter_flushes.update_one(
                {"id": batch_id},
                {"$set": {"id": batch_id, "state": state,
                          "ops": ops,
                          "updated_at": datetime.now(
                              timezone.utc).isoformat()}},
                upsert=True)
        except Exception:
            # A fake/minimal db without the collection must not
            # block counter application.
            logger.debug("[counters] batch record skipped",
                         exc_info=True)

    async def _apply(self, deltas: dict) -> int:
        """One bulk_write per collection; pipeline update clamps
        at zero. Falls back to per-op update_one for collections
        without bulk_write (test fakes). Returns matched docs."""
        from pymongo import UpdateOne
        by_collection: dict = {}
        for key, delta in deltas.items():
            parsed = _parse_field_key(key)
            if not parsed:
                continue
            collection, doc_id, field, guard = parsed
            by_collection.setdefault(collection, []).append(
                (doc_id, field, delta, guard))
        matched = 0
        for collection, rows in by_collection.items():
            coll = getattr(self.db, collection)
            ops = []
            for doc_id, field, delta, guard in rows:
                query = {"id": doc_id, **guard}
                update = [{"$set": {field: {"$max": [0, {
                    "$add": [{"$ifNull": [f"${field}", 0]},
                             int(delta)]}]}}}]
                ops.append((query, update))
            bulk = getattr(coll, "bulk_write", None)
            if bulk is not None:
                result = await bulk(
                    [UpdateOne(q, u) for q, u in ops],
                    ordered=False)
                matched += int(getattr(result, "matched_count", 0)
                               or 0)
            else:
                for query, update in ops:
                    result = await coll.update_one(query, update)
                    matched += int(
                        getattr(result, "matched_count", 0) or 0)
        return matched

    async def recover(self) -> dict:
        """Replay orphaned Redis processing batches (crash between
        claim and cleanup). Safe to call at startup and from the
        reconcile cron; done batches are dropped, not re-applied."""
        client = self._redis()
        if client is None:
            return {"replayed": 0, "dropped_done": 0}
        replayed = dropped = 0
        try:
            keys = []
            async for key in client.scan_iter(
                    match=_PROCESSING_PREFIX + "*", count=100):
                keys.append(key)
        except Exception:
            self.stats["redis_errors"] += 1
            return {"replayed": 0, "dropped_done": 0, "error": True}
        for key in keys:
            batch_id = str(key)[len(_PROCESSING_PREFIX):]
            try:
                record = await self.db.counter_flushes.find_one(
                    {"id": batch_id}, {"_id": 0, "state": 1})
            except Exception:
                record = None
            if record and record.get("state") == "done":
                await client.delete(key)
                dropped += 1
                continue
            raw = await client.hgetall(key)
            deltas = {}
            for k, v in (raw or {}).items():
                try:
                    if int(v):
                        deltas[k] = int(v)
                except (TypeError, ValueError):
                    continue
            if deltas:
                await self._apply(deltas)
                replayed += 1
                self.stats["replayed_batches"] += 1
            await self._record_batch(batch_id, "done", len(deltas))
            await client.delete(key)
        return {"replayed": replayed, "dropped_done": dropped}

    async def stop(self) -> None:
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):
                pass
        await self.flush()


def _stored_count(value):
    """Stored counter as int, or None when unreadable.

    Legacy/imported rows can hold inf/nan/garbage in favorites or
    comment_count; bare int() raised OverflowError/ValueError and
    one poisoned row aborted the whole reconcile batch. None never
    equals the recomputed count, so the row is patched to truth.
    Missing/falsy keeps the old semantics (treated as 0)."""
    if not value:
        return 0
    try:
        return int(value)
    except (TypeError, ValueError, OverflowError):
        return None

async def reconcile(db, *, limit: int = 1000) -> dict:
    """Recompute stored counters from their source rows.

    favorites <- favorites rows, comment_count <- live comment
    rows. Views/clicks have no source rows (events are deduped,
    not stored) and are not reconciled. Bounded per call. This is
    the backstop that makes at-least-once counter delivery safe.

    Rotation: a persisted id cursor (counter_reconcile_state)
    advances one page per call and wraps at the end, so cron runs
    cover the whole collection. The previous unordered
    ``find({}).limit(limit)`` rechecked the same first page on
    every run -- listings past it were never reconciled -- and
    paid 2 sequential count_documents per row (2,000 round trips
    per 1,000-row page, favorites by listing_id unindexed). Counts
    now come from two $group aggregates per page."""
    from pymongo import UpdateOne
    limit = max(1, min(int(limit or 1000), 5000))
    fixed = {"favorites": 0, "comment_count": 0}
    state = getattr(db, "counter_reconcile_state", None)
    after_id = None
    if state is not None:
        try:
            doc = await state.find_one({"_id": "listings"})
            after_id = (doc or {}).get("after_id") or None
        except Exception:
            after_id = None

    async def _page(after):
        query = {"id": {"$gt": after}} if after else {}
        cursor = db.listings.find(
            query, {"_id": 0, "id": 1, "favorites": 1,
                    "comment_count": 1})
        if hasattr(cursor, "sort"):
            cursor = cursor.sort("id", 1)
        return await cursor.limit(limit).to_list(length=limit)

    listings = await _page(after_id)
    if not listings and after_id:
        listings = await _page(None)  # wrapped past the end
    ids = [row["id"] for row in listings if row.get("id")]

    async def _counts(coll, extra):
        agg = getattr(coll, "aggregate", None)
        if agg is None:  # minimal fakes in unit tests
            out = {}
            for lid in ids:
                out[lid] = await coll.count_documents(
                    {"listing_id": lid, **extra})
            return out
        out = {}
        if ids:
            async for row in agg([
                    {"$match": {"listing_id": {"$in": ids}, **extra}},
                    {"$group": {"_id": "$listing_id",
                                "count": {"$sum": 1}}}]):
                out[row["_id"]] = row["count"]
        return out

    fav_counts = await _counts(db.favorites, {})
    comment_counts = await _counts(
        db.listing_comments, {"deleted": {"$ne": True}})
    ops = []
    for row in listings:
        lid = row.get("id")
        if not lid:
            continue
        fav = fav_counts.get(lid, 0)
        comments = comment_counts.get(lid, 0)
        patch = {}
        if _stored_count(row.get("favorites")) != fav:
            patch["favorites"] = fav
            fixed["favorites"] += 1
        if row.get("comment_count") is None \
                or _stored_count(row.get("comment_count")) != comments:
            patch["comment_count"] = comments
            fixed["comment_count"] += 1
        if patch:
            ops.append(UpdateOne({"id": lid}, {"$set": patch}))
    if ops:
        bulk = getattr(db.listings, "bulk_write", None)
        if bulk is not None:
            await bulk(ops, ordered=False)
        else:
            for op in ops:
                await db.listings.update_one(op._filter, op._doc)
    if state is not None:
        # Full page: advance; short/empty page: wrap to the start.
        next_after = ids[-1] if len(listings) >= limit and ids \
            else None
        try:
            await state.update_one(
                {"_id": "listings"},
                {"$set": {"after_id": next_after}}, upsert=True)
        except Exception:
            pass  # next run rechecks this page; never crash cron
    return {"checked": len(listings), **fixed}


class DedupeGate:
    """One-count-per-(kind, subject, viewer) window, fleet-wide.

    Redis SET NX EX when available; otherwise the previous
    per-process dict semantics. Redis failure falls back to memory
    (a duplicate count beats dropping the interaction)."""

    def __init__(self, *, redis_client=None, holder=None,
                 max_local: int = 20000):
        self._redis_client = redis_client
        self._holder = holder
        self._local: "OrderedDict[str, float]" = OrderedDict()
        self.max_local = max_local
        self.stats = {"fresh": 0, "dupes": 0, "redis_errors": 0}

    def _redis(self):
        if self._holder is not None:
            client = self._holder.client()
            if client is not None and self._holder.breaker.allow():
                return client
            return None
        return self._redis_client

    async def fresh(self, kind: str, subject: str, who: str,
                    window_s: int) -> bool:
        key = f"{NS}:dedupe:{kind}:{subject}:{who}"
        client = self._redis()
        if client is not None:
            try:
                got = await client.set(key, "1", nx=True,
                                       ex=max(1, int(window_s)))
                if self._holder is not None:
                    self._holder.breaker.ok()
                ok = bool(got)
                self.stats["fresh" if ok else "dupes"] += 1
                return ok
            except Exception:
                self.stats["redis_errors"] += 1
                if self._holder is not None:
                    self._holder.breaker.fail()
        now = time.time()
        if now - self._local.get(key, 0.0) < window_s:
            self.stats["dupes"] += 1
            return False
        self._local[key] = now
        while len(self._local) > self.max_local:
            self._local.popitem(last=False)
        self.stats["fresh"] += 1
        return True

    def clear_local(self) -> None:
        self._local.clear()
