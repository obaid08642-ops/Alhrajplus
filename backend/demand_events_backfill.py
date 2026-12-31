"""One-off backfill: legacy demand_events rows -> created_at Date.

Gap this closes (watch-2127-next declared partial): demand_events
rows written before the created_at Date twin carry only the float
epoch ``ts``. Mongo TTL indexes expire only Date fields, so those
rows never expire under the 14-day TTL index staged in 2127
(``expireAfterSeconds=14*86400`` on created_at). This module stamps
the missing Date so retention actually applies to legacy rows.

Derivation order per row (first sane source wins):
1. ``ts`` float epoch seconds -- the exact insert time the sweep
   already reads; preserves sub-second precision.
2. ``_id`` ObjectId timestamp (generation_time / 24-hex / 12-byte)
   -- second precision, the insert time Mongo itself recorded.
3. Fallback ``now - 13 days`` -- age unknown: outside the 7-day
   aggregation window already, and the 14-day TTL then removes the
   row within 24 hours of the backfill instead of granting it a
   fresh 14 days. Documented, never silent: counted as
   ``by_source["fallback"]`` in the report.

Safety contract:
- Bounded: keyset-paged batches (default 500 rows/batch, hard cap
  1000), default at most 20 batches = 10000 rows/run, hard cap
  50000 rows/run. No unbounded multi-row update anywhere; writes are
  per-row guarded updates (bulk_write ordered=False when pymongo
  is importable, else awaited update_one per row).
- Idempotent: the candidate filter (created_at missing / null /
  non-Date) is repeated inside every update filter together with
  ``_id`` and the row's own ``country_code``, so a row fixed by a
  concurrent writer is never overwritten and a second run is a
  no-op. Rows that already carry a Date created_at are untouched.
- Country isolation: optional ``country_code`` scopes the whole
  run to one market; without it every row is still written under
  its own country_code guard and reported per country. Nothing is
  ever moved or merged across countries.
- Dry-run first: ``dry_run=True`` (the CLI default) only counts.
  The report carries scanned/candidates/updated/would_update,
  by_source and by_country counts, batches and a ``truncated``
  flag when the bound stopped the run with rows remaining.

Direct classifieds only: retention hygiene for a demand signal.
No payment, escrow, shipping or guarantee surface.

Run (after the 2127 TTL index exists), dry-run then apply:
    python -m demand_events_backfill            # counts only
    python -m demand_events_backfill --apply    # writes
    python -m demand_events_backfill --apply --country EG
Env: MONGO_URL (required for CLI), DB_NAME (required,
same defaults as server.py). Repeat --apply until truncated=false
and candidates=0; each run is bounded and idempotent.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import re
import sys
from datetime import datetime, timedelta, timezone

TTL_DAYS = 14
FALLBACK_AGE_DAYS = 13
DEFAULT_BATCH_SIZE = 500
MAX_BATCH_SIZE = 1000
DEFAULT_MAX_BATCHES = 20
MAX_ROWS_PER_RUN = 50000
_FUTURE_SKEW_S = 300
_MIN_EPOCH_S = 1577836800  # 2020-01-01T00:00:00Z; older = corrupt
_COUNTRY_RE = re.compile(r"^[A-Z]{2}$")
_HEX24_RE = re.compile(r"^[0-9a-fA-F]{24}$")

# Candidate = TTL can never expire this row: created_at absent,
# null, or present but not a BSON Date (string/float twins included).
_CANDIDATE = {"$or": [
    {"created_at": {"$exists": False}},
    {"created_at": None},
    {"created_at": {"$not": {"$type": "date"}}},
]}


def _sane_epoch(value, now_epoch: float):
    """Finite epoch seconds inside [2020, now+skew], else None."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    epoch = float(value)
    if not math.isfinite(epoch):
        return None
    if epoch < _MIN_EPOCH_S or epoch > now_epoch + _FUTURE_SKEW_S:
        return None
    return epoch


def _object_id_epoch(raw_id, now_epoch: float):
    """Insert epoch from an ObjectId-like _id, else None.

    Duck-typed so this module needs no bson import: real ObjectId
    (generation_time), a 24-hex string, or 12 raw bytes all carry
    the epoch in their first 4 bytes, big-endian.
    """
    gen = getattr(raw_id, "generation_time", None)
    if isinstance(gen, datetime):
        if gen.tzinfo is None:
            gen = gen.replace(tzinfo=timezone.utc)
        return _sane_epoch(gen.timestamp(), now_epoch)
    if isinstance(raw_id, str) and _HEX24_RE.match(raw_id.strip()):
        return _sane_epoch(int(raw_id.strip()[:8], 16), now_epoch)
    if isinstance(raw_id, (bytes, bytearray)) and len(raw_id) == 12:
        return _sane_epoch(int.from_bytes(raw_id[:4], "big"), now_epoch)
    return None


def derive_created_at(row, now: datetime):
    """(created_at datetime UTC, source) for one candidate row."""
    now_epoch = now.timestamp()
    epoch = _sane_epoch((row or {}).get("ts"), now_epoch)
    if epoch is not None:
        return datetime.fromtimestamp(epoch, tz=timezone.utc), "ts"
    epoch = _object_id_epoch((row or {}).get("_id"), now_epoch)
    if epoch is not None:
        return datetime.fromtimestamp(epoch, tz=timezone.utc), "object_id"
    return now - timedelta(days=FALLBACK_AGE_DAYS), "fallback"


def _validate(country_code, batch_size, max_batches):
    if country_code is not None:
        country_code = str(country_code).strip().upper()
        if not _COUNTRY_RE.match(country_code):
            raise ValueError(f"invalid country_code: {country_code!r}")
    batch_size = int(batch_size)
    max_batches = int(max_batches)
    if not 1 <= batch_size <= MAX_BATCH_SIZE:
        raise ValueError(f"batch_size must be 1..{MAX_BATCH_SIZE}")
    if max_batches < 1 or batch_size * max_batches > MAX_ROWS_PER_RUN:
        raise ValueError(
            f"batch_size*max_batches must be <= {MAX_ROWS_PER_RUN} rows/run")
    return country_code, batch_size, max_batches


async def backfill_demand_events(collection, *, now=None, dry_run=True,
                                 country_code=None,
                                 batch_size=DEFAULT_BATCH_SIZE,
                                 max_batches=DEFAULT_MAX_BATCHES,
                                 update_one_factory=None) -> dict:
    """Bounded, idempotent created_at backfill over one collection.

    ``collection`` is a Motor collection (or any object with async
    find(...).sort().limit().to_list(), bulk_write and update_one).
    Returns the count report described in the module docstring.
    """
    country_code, batch_size, max_batches = _validate(
        country_code, batch_size, max_batches)
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)

    report = {
        "dry_run": bool(dry_run),
        "country_code": country_code,
        "scanned": 0,
        "candidates": 0,
        "updated": 0,
        "would_update": 0,
        "by_source": {"ts": 0, "object_id": 0, "fallback": 0},
        "by_country": {},
        "batches": 0,
        "truncated": False,
        "errors": 0,
    }
    factory = update_one_factory
    if factory is None and not dry_run:
        try:
            from pymongo import UpdateOne as factory
        except Exception:
            factory = None  # per-row update_one fallback below

    last_id = None
    for _ in range(max_batches):
        parts = [_CANDIDATE]
        if country_code:
            parts.append({"country_code": country_code})
        if last_id is not None:
            parts.append({"_id": {"$gt": last_id}})
        query = {"$and": parts}
        rows = await collection.find(
            query,
            {"_id": 1, "ts": 1, "country_code": 1, "created_at": 1},
        ).sort("_id", 1).limit(batch_size).to_list(length=batch_size)
        if not rows:
            break
        report["batches"] += 1
        report["scanned"] += len(rows)
        report["candidates"] += len(rows)
        last_id = rows[-1].get("_id")

        ops = []
        for row in rows:
            created_at, source = derive_created_at(row, now)
            report["by_source"][source] += 1
            cc = str(row.get("country_code") or "??")
            report["by_country"][cc] = report["by_country"].get(cc, 0) + 1
            # Guard repeats the candidate test + own country: a row
            # fixed concurrently (or in another market) never matches.
            guard = {"$and": [
                {"_id": row.get("_id")},
                {"country_code": row.get("country_code")},
                _CANDIDATE,
            ]}
            ops.append((guard, {"$set": {"created_at": created_at}}))
        if dry_run:
            report["would_update"] += len(ops)
        elif factory is not None:
            try:
                result = await collection.bulk_write(
                    [factory(g, u) for g, u in ops], ordered=False)
                report["updated"] += int(
                    getattr(result, "modified_count", 0) or 0)
            except Exception:
                report["errors"] += 1
                raise
        else:
            for guard, update in ops:
                try:
                    result = await collection.update_one(guard, update)
                    report["updated"] += int(
                        getattr(result, "modified_count", 0) or 0)
                except Exception:
                    report["errors"] += 1
        if len(rows) < batch_size:
            break
    else:
        # Bound reached: truncated only if another candidate exists.
        parts = [_CANDIDATE]
        if country_code:
            parts.append({"country_code": country_code})
        if last_id is not None:
            parts.append({"_id": {"$gt": last_id}})
        probe = {"$and": parts}
        rest = await collection.find(probe, {"_id": 1}).limit(1).to_list(
            length=1)
        report["truncated"] = bool(rest)
    return report


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description="Backfill legacy demand_events created_at (Date) "
                    "so the 14-day TTL index can expire them.")
    parser.add_argument("--apply", action="store_true",
                        help="write (default is dry-run counts only)")
    parser.add_argument("--country", default=None,
                        help="scope to one ISO country_code, e.g. EG")
    parser.add_argument("--batch-size", type=int,
                        default=DEFAULT_BATCH_SIZE)
    parser.add_argument("--max-batches", type=int,
                        default=DEFAULT_MAX_BATCHES)
    return parser.parse_args(argv)


async def _main_async(args) -> dict:
    from motor.motor_asyncio import AsyncIOMotorClient

    mongo_url = os.environ.get("MONGO_URL", "").strip()
    if not mongo_url:
        raise SystemExit("MONGO_URL env is required")
    db_name = os.environ.get("DB_NAME", "").strip()
    if not db_name:
        raise SystemExit("DB_NAME env is required")
    client = AsyncIOMotorClient(mongo_url, serverSelectionTimeoutMS=8000)
    try:
        return await backfill_demand_events(
            client[db_name].demand_events,
            dry_run=not args.apply,
            country_code=args.country,
            batch_size=args.batch_size,
            max_batches=args.max_batches,
        )
    finally:
        client.close()


def main(argv=None) -> int:
    args = parse_args(argv)
    report = asyncio.run(_main_async(args))
    print(json.dumps(report, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
