"""migrate_locations.py — Phase 2 slice 2A listing location migration.

Maps existing listings' legacy city/district names to canonical location
IDs (region_id/city_id/district_id/location_id/location_path_ids +
snapshots). Idempotent: listings already carrying location_id are skipped
unless --force. Originals preserved in `location_legacy`. Unmapped
listings are reported with counts, never silently dropped or guessed.

Usage (from backend/):
    python migrate_locations.py            # dry-run report
    python migrate_locations.py --apply    # write
"""
from __future__ import annotations

import asyncio
import os
import sys
from collections import Counter
from typing import Dict, List, Tuple

sys.path.insert(0, os.path.dirname(__file__))

from locations_core import LocationError, LocationIndex, load_index, resolve_location


def transform_listing(listing: Dict, index: LocationIndex) -> Tuple[Dict, str]:
    """Pure transform. Returns (update_fields, status) where status is
    'already' | 'mapped' | 'unmapped:<code>'."""
    if listing.get("location_id"):
        return {}, "already"
    country = str(listing.get("country_code") or "SA").upper()
    try:
        snap = resolve_location(
            index, country,
            city=listing.get("city"), district=listing.get("district"))
    except LocationError as exc:
        return {}, f"unmapped:{exc}"
    update = {
        "region_id": snap["region_id"],
        "city_id": snap["city_id"],
        "district_id": snap["district_id"],
        "location_id": snap["location_id"],
        "location_path_ids": snap["location_path_ids"],
        "location_path": snap["location_path"],
        "region": snap["region"],
        "city": snap["city"],
        "district": snap["district"],
        "location_legacy": {
            "city": listing.get("city"),
            "district": listing.get("district"),
        },
    }
    return update, "mapped"


async def migrate(db, apply: bool = False) -> Dict:
    indexes: Dict[str, LocationIndex] = {}
    counts: Counter = Counter()
    unmapped_samples: List[Dict] = []
    cursor = db.listings.find({}, {"_id": 0, "id": 1, "country_code": 1,
                                   "city": 1, "district": 1, "location_id": 1})
    async for listing in cursor:
        country = str(listing.get("country_code") or "SA").upper()
        if country not in indexes:
            indexes[country] = await load_index(db, country)
        update, status = transform_listing(listing, indexes[country])
        counts[status] += 1
        if status.startswith("unmapped") and len(unmapped_samples) < 20:
            unmapped_samples.append({
                "id": listing.get("id"), "country_code": country,
                "city": listing.get("city"), "district": listing.get("district"),
                "reason": status})
        if apply and update:
            await db.listings.update_one({"id": listing["id"]}, {"$set": update})
    return {"counts": dict(counts), "unmapped_samples": unmapped_samples,
            "applied": apply}


async def _main(argv=None) -> int:
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true",
                        help="write changes (default: dry-run report "
                             "only, no writes at all); requires "
                             "MONGO_URL + DB_NAME set explicitly")
    args = parser.parse_args(argv)
    from dotenv import load_dotenv
    load_dotenv(os.path.join(os.path.dirname(__file__), ".env"))
    mongo_url = (os.environ.get("MONGO_URL") or "").strip()
    db_name = (os.environ.get("DB_NAME") or "").strip()
    if args.apply and not (mongo_url and db_name):
        parser.error("--apply requires MONGO_URL and DB_NAME set "
                     "explicitly; refusing to write to a default "
                     "database")
    if not mongo_url:
        parser.error("MONGO_URL is not set; set it (and DB_NAME) "
                     "explicitly — see docs/DEPLOY-RUNBOOK-AR.md")
    from motor.motor_asyncio import AsyncIOMotorClient
    mongo = AsyncIOMotorClient(mongo_url)
    db = mongo[db_name or "haraj_plus"]
    if args.apply:
        # Seed canonical nodes first so resolution uses DB data.
        # Dry-run must not write, so it resolves against the DB as-is
        # (load_index falls back to seed JSON when unseeded).
        from locations_core import import_seed
        print("seed import:", await import_seed(db))
    report = await migrate(db, apply=args.apply)
    print(report)
    mongo.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(_main()))
