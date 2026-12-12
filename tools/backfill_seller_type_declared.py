#!/usr/bin/env python3
"""Backfill the materialized declared-trader flag on listings.

Dry-run by default: reports how many rows are missing the boolean
``seller_type_declared_trader`` flag or carry a drifted value.
``--apply`` writes the exact value from
``seller_filters.declared_trader_materialized`` in batches.

The seller_type filter is correct before this runs (unflagged rows
use the exact regex clause); the backfill only removes that regex
work. Connection comes from MONGO_URL / DB_NAME in the environment,
never from arguments, so no credential lands in shell history.
"""
from __future__ import annotations

import argparse
import asyncio
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from seller_filters import (  # noqa: E402
    MATERIALIZED_DECLARED_FIELD,
    declared_trader_materialized,
)

BATCH = 500


async def run(apply: bool) -> int:
    from motor.motor_asyncio import AsyncIOMotorClient
    from pymongo import UpdateOne

    url = os.environ.get("MONGO_URL")
    if not url:
        print("MONGO_URL is not set", file=sys.stderr)
        return 2
    db = AsyncIOMotorClient(url)[os.environ.get("DB_NAME", "alhrajplus")]
    scanned = missing = drifted = written = 0
    ops = []
    cursor = db.listings.find(
        {}, {"_id": 0, "id": 1, "custom_fields": 1,
             MATERIALIZED_DECLARED_FIELD: 1})
    async for row in cursor:
        scanned += 1
        want = declared_trader_materialized(row)
        have = row.get(MATERIALIZED_DECLARED_FIELD)
        if not isinstance(have, bool):
            missing += 1
        elif have is not want:
            drifted += 1
        else:
            continue
        if apply and row.get("id"):
            ops.append(UpdateOne(
                {"id": row["id"]},
                {"$set": {MATERIALIZED_DECLARED_FIELD: want}}))
            if len(ops) >= BATCH:
                result = await db.listings.bulk_write(ops, ordered=False)
                written += result.modified_count
                ops = []
    if apply and ops:
        result = await db.listings.bulk_write(ops, ordered=False)
        written += result.modified_count
    print(f"scanned={scanned} missing={missing} drifted={drifted} "
          f"{'written=' + str(written) if apply else 'dry-run (use --apply)'}")
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true",
                        help="write the flag (default: dry-run report)")
    raise SystemExit(asyncio.run(run(parser.parse_args().apply)))
