#!/usr/bin/env python3
"""Backfill batch4 duplicate-photo fingerprints for existing listings.

Dry-run by default: reports how many listings lack media_hashes and
what would be fetched, writing nothing. With --apply, computes
fingerprints through the exact server path (Cloudinary-host-only
fetch, dHash via Pillow, URL fingerprint otherwise) and stamps
media_hashes + media_hash_bands. Idempotent: listings that already
carry fingerprints are skipped unless --force.

Usage:
  MONGO_URL=... DB_NAME=... python tools/backfill_media_hashes.py
  MONGO_URL=... DB_NAME=... python tools/backfill_media_hashes.py --apply
  ... --apply --limit 500 --country SA
"""
import argparse
import asyncio
import os
import sys

BACKEND = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                       "..", "backend")
sys.path.insert(0, os.path.abspath(BACKEND))
os.environ.setdefault("APP_ENV", "test")


async def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true",
                        help="write fingerprints (default: dry-run)")
    parser.add_argument("--force", action="store_true",
                        help="recompute even when fingerprints exist")
    parser.add_argument("--limit", type=int, default=1000)
    parser.add_argument("--country", default=None,
                        help="restrict to one market (SA/AE/KW/QA/"
                             "BH/OM/EG)")
    args = parser.parse_args()

    import server
    import trust_core

    query = {"images": {"$exists": True, "$ne": []}}
    if args.country:
        query["country_code"] = args.country.strip().upper()
    if not args.force:
        query["$or"] = [{"media_hashes": {"$exists": False}},
                        {"media_hashes": None},
                        {"media_hashes": []}]
    rows = await server.db.listings.find(
        query, {"_id": 0, "id": 1, "images": 1,
                "country_code": 1}).sort(
        [("created_at", -1)]).limit(args.limit).to_list(
        length=args.limit)
    print(f"{'APPLY' if args.apply else 'DRY-RUN'}: "
          f"{len(rows)} listing(s) to fingerprint "
          f"(limit {args.limit})")
    hashed = url_only = written = 0
    for row in rows:
        fingerprints = await server._media_fingerprints(
            row.get("images") or [])
        hashed += sum(1 for f in fingerprints
                      if f["status"] == "hashed")
        url_only += sum(1 for f in fingerprints
                        if f["status"] == "url_only")
        if args.apply:
            bands = sorted({
                band for f in fingerprints if f.get("dhash")
                for band in trust_core.hash_bands(f["dhash"])})
            await server.db.listings.update_one(
                {"id": row["id"]},
                {"$set": {"media_hashes": fingerprints,
                          "media_hash_bands": bands}})
            written += 1
    print(f"photos hashed={hashed} url_only={url_only} "
          f"listings_written={written}")
    if not args.apply:
        print("dry-run only — re-run with --apply to write")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
