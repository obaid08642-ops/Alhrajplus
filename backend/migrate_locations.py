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

from locations_core import (
    SUPPORTED_COUNTRIES, LocationError, LocationIndex, load_index,
    resolve_location,
)

_SNAPSHOT_KEYS = (
    "region_id", "city_id", "district_id", "location_id",
    "location_path_ids", "location_path", "region", "city", "district",
)


def _clean_country(value) -> str | None:
    """Canonical country code, legacy default, or None if malformed.

    Missing/blank keeps the historical SA default; a non-string or
    unsupported stored value is malformed data to report — never
    stringified into a garbage country that makes load_index raise
    and kills the whole migration pass on one bad row.
    """
    if value is None or (isinstance(value, str) and not value.strip()):
        return "SA"
    if not isinstance(value, str):
        return None
    country = value.strip().upper()
    return country if country in SUPPORTED_COUNTRIES else None


def _clean_name(value):
    return value if isinstance(value, str) and value.strip() else None


def _clean_id(value):
    """A listing id safe to target a write at, else None.

    Writing with {"id": None} (or a bool/list) could match an
    unrelated stored row, so only a non-empty string or a real
    (non-bool) int id may be written to.
    """
    if isinstance(value, str) and value.strip():
        return value
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    return None


def transform_listing(listing: Dict, index: LocationIndex) -> Tuple[Dict, str]:
    """Pure transform. Returns (update_fields, status) where status is
    'already' | 'mapped' | 'unmapped:<code>'."""
    if not isinstance(listing, dict):
        return {}, "unmapped:malformed_listing"
    # Only a real stored slug id counts as migrated; a malformed
    # truthy location_id (True/1/list/dict) must be repaired from
    # the legacy names, not skipped as 'already' forever.
    location_id = listing.get("location_id")
    if isinstance(location_id, str) and location_id.strip():
        return {}, "already"
    country = _clean_country(listing.get("country_code"))
    if country is None:
        return {}, "unmapped:unsupported_country"
    try:
        snap = resolve_location(
            index, country,
            city=_clean_name(listing.get("city")),
            district=_clean_name(listing.get("district")))
    except LocationError as exc:
        return {}, f"unmapped:{exc}"
    except (TypeError, ValueError, KeyError):
        return {}, "unmapped:malformed_snapshot"
    if not isinstance(snap, dict) or any(
            key not in snap for key in _SNAPSHOT_KEYS):
        return {}, "unmapped:malformed_snapshot"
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
    # Only a real True writes; a truthy string like "false" from a
    # malformed caller/config must never turn a dry-run into writes.
    apply = apply is True
    indexes: Dict[str, LocationIndex] = {}
    counts: Counter = Counter()
    unmapped_samples: List[Dict] = []
    cursor = db.listings.find({}, {"_id": 0, "id": 1, "country_code": 1,
                                   "city": 1, "district": 1, "location_id": 1})
    async for listing in cursor:
        if not isinstance(listing, dict):
            counts["unmapped:malformed_listing"] += 1
            if len(unmapped_samples) < 20:
                unmapped_samples.append({
                    "id": None, "country_code": None, "city": None,
                    "district": None,
                    "reason": "unmapped:malformed_listing"})
            continue
        country = _clean_country(listing.get("country_code"))
        if country is None:
            # Report the bad row; never feed a garbage country to
            # load_index, whose unsupported-country raise would abort
            # the whole pass (possibly mid-apply).
            update, status = {}, "unmapped:unsupported_country"
        else:
            if country not in indexes:
                indexes[country] = await load_index(db, country)
            update, status = transform_listing(listing, indexes[country])
        counts[status] += 1
        if status.startswith("unmapped") and len(unmapped_samples) < 20:
            unmapped_samples.append({
                "id": _clean_id(listing.get("id")),
                "country_code": country,
                "city": _clean_name(listing.get("city")),
                "district": _clean_name(listing.get("district")),
                "reason": status})
        if apply and update:
            listing_id = _clean_id(listing.get("id"))
            if listing_id is None:
                # No safe write target (missing/None/bool/list id):
                # count it, never update_one({"id": None}) into
                # whichever unrelated row happens to match.
                counts["skipped_no_id"] += 1
                continue
            await db.listings.update_one(
                {"id": listing_id}, {"$set": update})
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
