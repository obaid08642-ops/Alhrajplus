"""
search_blob reindex (Phase 1/2 scheduled item).

Recomputes every listing's stored `search_blob` with the current
`search_engine.build_search_blob` (which injects the taxonomy dialect
labels/synonyms via `taxonomy.search_synonym_terms`). Listings written
before a taxonomy/dialect change keep their old blob until their next
edit; this script is the explicit catch-up pass. Run it AFTER
`migrate_taxonomy.py --apply` / `migrate_locations.py --apply` so the
blob is built from the migrated category/subcategory/custom_fields
and location names, not the legacy ones.

Safety contract (same shape as migrate_taxonomy.py):
  - Dry-run by default: counts only, zero writes. `--apply` writes.
  - `--apply` requires MONGO_URL and DB_NAME set explicitly in the
    environment — a write pass must never fall back to a default
    database (the runbook warns the migration scripts' defaults
    differ; guessing here would reindex the wrong DB silently).
  - Idempotent: a listing whose stored blob already equals the
    recomputed blob is not rewritten, so a second run reports
    would_update=0. Safe to re-run after a partial failure: batches
    already written stay written and are skipped as unchanged.
  - Batched bulk writes (`--batch-size`, default 500), scan ordered
    by `_id`; `--limit N` caps the scan for a canary pass.
  - Only `search_blob` + `search_tokens` + `search_prefixes` (the
    token/prefix index) are written. Nothing is deleted; a listing with
    no searchable fields and no blob is left alone (counted
    unchanged), and a doc without `_id` is skipped and counted,
    never guessed at by another field.

Usage (from backend/):
  python reindex_search_blob.py                 # dry-run report
  MONGO_URL=... DB_NAME=... python reindex_search_blob.py --apply
  MONGO_URL=... DB_NAME=... python reindex_search_blob.py --apply --limit 100

Core (`reindex_listings`) takes any db object with a motor-shaped
`listings` collection, so it is unit-tested against a fake db.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os

from search_engine import build_search_blob, build_search_index

# Exactly the fields build_search_blob reads, plus the stored blob.
PROJECTION = {
    "_id": 1, "title": 1, "description": 1, "category": 1,
    "subcategory": 1, "city": 1, "district": 1, "region": 1,
    "location_path": 1, "custom_fields": 1, "search_blob": 1,
    "search_tokens": 1, "search_prefixes": 1, "listing_mode": 1,
    "barter": 1, "short_video": 1,
}
DEFAULT_BATCH_SIZE = 500


def _default_update_one(filter_doc, update_doc):
    from pymongo import UpdateOne
    return UpdateOne(filter_doc, update_doc)


def _safe_count(value):
    """Bulk-write result count: malformed/negative values count as 0,
    never crash the report after the write already landed."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return 0
    try:
        return max(0, int(value))
    except (OverflowError, ValueError):
        return 0


async def reindex_listings(db, apply=False, batch_size=DEFAULT_BATCH_SIZE,
                           limit=None, blob_builder=build_search_blob,
                           update_one=_default_update_one):
    """Scan listings, recompute blobs, optionally write the diffs.

    Returns the counts report. `would_update` is missing+stale in
    both modes; `updated`/`matched` are the bulk-write results and
    stay 0 in dry-run.
    """
    # Malformed sizes are a caller error (ValueError), never a
    # TypeError from comparing str/None with int; bool is not a size.
    if isinstance(batch_size, bool) or not isinstance(batch_size, int) \
            or batch_size < 1:
        raise ValueError("batch_size must be >= 1")
    if limit is not None and (isinstance(limit, bool)
                              or not isinstance(limit, int) or limit < 1):
        raise ValueError("limit must be >= 1 when given")
    report = {
        "apply": bool(apply), "batch_size": batch_size, "limit": limit,
        "scanned": 0, "unchanged": 0, "missing_blob": 0,
        "stale_blob": 0, "would_update": 0, "updated": 0,
        "matched": 0, "batches": 0, "skipped_no_id": 0,
        "skipped_malformed": 0,
    }
    cursor = db.listings.find({}, PROJECTION)
    # Deterministic scan order + server-side batching when the real
    # motor cursor is in use; fakes may omit either method.
    if hasattr(cursor, "sort"):
        cursor = cursor.sort("_id", 1) or cursor
    if hasattr(cursor, "batch_size"):
        cursor = cursor.batch_size(batch_size) or cursor

    pending = []

    async def flush():
        if not pending:
            return
        result = await db.listings.bulk_write(
            [update_one({"_id": doc_id}, {"$set": index_fields})
             for doc_id, index_fields in pending],
            ordered=False)
        report["batches"] += 1
        report["matched"] += _safe_count(
            getattr(result, "matched_count", 0))
        report["updated"] += _safe_count(
            getattr(result, "modified_count", 0))
        pending.clear()

    async for doc in cursor:
        if limit is not None and report["scanned"] >= limit:
            break
        report["scanned"] += 1
        # One corrupt stored row (non-dict, or fields the blob/index
        # builders reject) is counted and skipped — it must never
        # abort the whole catch-up pass and lose every later listing.
        if not isinstance(doc, dict):
            report["skipped_malformed"] += 1
            continue
        try:
            new_blob = blob_builder(doc)
            new_index = build_search_index(doc, blob=new_blob)
        except Exception:
            report["skipped_malformed"] += 1
            continue
        if not isinstance(new_index, dict) \
                or not isinstance(new_index.get("search_tokens"), list) \
                or not isinstance(new_index.get("search_prefixes"), list):
            report["skipped_malformed"] += 1
            continue
        old_blob = doc.get("search_blob")
        index_current = (
            (doc.get("search_tokens") or []) == new_index["search_tokens"]
            and (doc.get("search_prefixes") or [])
            == new_index["search_prefixes"]
            # A doc with a blob but no token index is NOT current:
            and bool(doc.get("search_tokens")) == bool(new_index["search_tokens"]))
        if (old_blob == new_blob or (not old_blob and not new_blob)) \
                and index_current:
            report["unchanged"] += 1
            continue
        if not old_blob:
            report["missing_blob"] += 1
        else:
            report["stale_blob"] += 1
        report["would_update"] += 1
        if not apply:
            continue
        if doc.get("_id") is None:
            report["skipped_no_id"] += 1
            continue
        pending.append((doc["_id"], new_index))
        if len(pending) >= batch_size:
            await flush()
    await flush()
    return report


def resolve_config(apply, environ=None):
    """(mongo_url, db_name). Apply refuses implicit defaults."""
    environ = os.environ if environ is None else environ
    get = getattr(environ, "get", None)
    # Non-string config values are treated as unset: --apply then
    # refuses (fail-closed) instead of crashing or guessing a DB.
    raw_url = get("MONGO_URL") if callable(get) else None
    raw_name = get("DB_NAME") if callable(get) else None
    mongo_url = raw_url.strip() if isinstance(raw_url, str) else ""
    db_name = raw_name.strip() if isinstance(raw_name, str) else ""
    if apply and not (mongo_url and db_name):
        raise ValueError(
            "--apply requires MONGO_URL and DB_NAME set explicitly; "
            "refusing to write to a default database")
    return (mongo_url or "mongodb://localhost:27017",
            db_name or "haraj_plus_db")


async def main_async(apply, batch_size=DEFAULT_BATCH_SIZE, limit=None):
    from motor.motor_asyncio import AsyncIOMotorClient
    mongo_url, db_name = resolve_config(apply)
    client = AsyncIOMotorClient(mongo_url)
    try:
        report = await reindex_listings(
            client[db_name], apply=apply, batch_size=batch_size,
            limit=limit)
    finally:
        client.close()
    print(json.dumps({"db_name": db_name, **report},
                     ensure_ascii=False, indent=2))
    return report


def _positive_int(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("must be >= 1")
    return number


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true",
                        help="write recomputed blobs (default: dry-run "
                             "report only); requires MONGO_URL + "
                             "DB_NAME in the environment")
    parser.add_argument("--batch-size", type=_positive_int,
                        default=DEFAULT_BATCH_SIZE,
                        help="bulk-write batch size (default 500)")
    parser.add_argument("--limit", type=_positive_int, default=None,
                        help="scan at most N listings (canary pass)")
    args = parser.parse_args(argv)
    try:
        # Fail before connecting if --apply lacks explicit config.
        resolve_config(args.apply)
    except ValueError as exc:
        parser.error(str(exc))
    asyncio.run(main_async(args.apply, batch_size=args.batch_size,
                           limit=args.limit))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
