#!/usr/bin/env python3
"""Migration-safe leftovers (smoke round 7). Dry-run by default.

1. Referral codes: find duplicate non-empty referral_code values that
   would block the partial unique index; keep the earliest account's
   code, regenerate the rest (referred_by pointers to a duplicated
   code stay with the keeper — they were ambiguous anyway).
2. Ratings country snapshot: stamp legacy ratings (no country_code)
   with the seller's current country so the snapshot filter becomes
   strict after backfill.

Usage: MONGO_URL=... DB_NAME=... python3 migration_leftovers.py [--apply --confirm]
"""
import argparse
import asyncio
import os
import secrets
import sys


def gen_code(name) -> str:
    # Stored names can be malformed (int/bytes/list); only a real string
    # contributes a prefix, anything else falls back to USER. Collect at
    # most 4 alphanumerics so a huge stored name is not joined whole.
    chars = []
    if isinstance(name, str):
        for c in name:
            if c.isalnum():
                chars.append(c)
                if len(chars) == 4:
                    break
    base = "".join(chars).upper() or "USER"
    return f"{base}{secrets.token_hex(5).upper()}"


def _valid_id(value) -> bool:
    """An id usable in an update/lookup filter. None/empty would match an
    id-less document; list/dict are unhashable for the seller cache."""
    if isinstance(value, bool):
        return False
    if isinstance(value, str):
        return bool(value)
    return isinstance(value, int)


def _country_code(value):
    """Canonical 2-letter country code or None (fail closed)."""
    if not isinstance(value, str):
        return None
    code = value.strip().upper()
    if len(code) == 2 and code.isalpha() and code.isascii():
        return code
    return None


async def main(apply: bool) -> int:
    from motor.motor_asyncio import AsyncIOMotorClient
    url = os.environ.get("MONGO_URL")
    name = os.environ.get("DB_NAME")
    if not url or not name:
        print("MONGO_URL and DB_NAME are required", file=sys.stderr)
        return 2
    db = AsyncIOMotorClient(url)[name]

    # 1. referral duplicates
    dupes = await db.users.aggregate([
        {"$match": {"referral_code": {"$type": "string", "$gt": ""}}},
        {"$group": {"_id": "$referral_code", "n": {"$sum": 1}}},
        {"$match": {"n": {"$gt": 1}}},
    ]).to_list(length=10000)
    regenerated = 0
    skipped = 0
    for row in dupes:
        if not isinstance(row, dict) or not row.get("_id"):
            skipped += 1
            continue
        holders = await db.users.find(
            {"referral_code": row["_id"]},
            {"_id": 0, "id": 1, "name": 1, "created_at": 1},
        ).sort("created_at", 1).to_list(length=1000)
        for loser in holders[1:]:
            if not isinstance(loser, dict) or not _valid_id(loser.get("id")):
                # No usable id: an update filtered on id=None/missing
                # would hit an unrelated id-less account. Skip it.
                skipped += 1
                continue
            regenerated += 1
            if apply:
                code = None
                for _ in range(10):
                    candidate = gen_code(loser.get("name") or "USER")
                    if not await db.users.find_one(
                            {"referral_code": candidate}, {"_id": 1}):
                        code = candidate
                        break
                if code is None:
                    # Every candidate collided; writing one anyway would
                    # keep the duplicate this migration exists to remove.
                    skipped += 1
                    regenerated -= 1
                    continue
                await db.users.update_one(
                    {"id": loser["id"]}, {"$set": {"referral_code": code}})
    print(f"referral duplicate codes: {len(dupes)}, "
          f"accounts to regenerate: {regenerated}"
          + (f", skipped malformed/colliding: {skipped}" if skipped else ""))

    # 2. ratings country backfill
    legacy = await db.ratings.find(
        {"$or": [{"country_code": {"$exists": False}},
                 {"country_code": None}]},
        {"_id": 0, "id": 1, "seller_id": 1}).to_list(length=100000)
    stamped = 0
    skipped_ratings = 0
    seller_cc = {}
    for rating in legacy:
        if not isinstance(rating, dict) or not _valid_id(rating.get("id")) \
                or not _valid_id(rating.get("seller_id")):
            # Missing/unhashable ids crashed (KeyError / unhashable cache
            # key) or, for seller_id=None, matched an id-less user and
            # stamped that stranger's country. Skip fail-closed.
            skipped_ratings += 1
            continue
        sid = rating.get("seller_id")
        if sid not in seller_cc:
            seller = await db.users.find_one(
                {"id": sid}, {"_id": 0, "country_code": 1}) or {}
            seller_cc[sid] = _country_code(
                seller.get("country_code") if isinstance(seller, dict)
                else None)
        if seller_cc[sid]:
            stamped += 1
            if apply:
                await db.ratings.update_one(
                    {"id": rating["id"]},
                    {"$set": {"country_code": seller_cc[sid]}})
    print(f"legacy ratings: {len(legacy)}, stampable: {stamped}"
          + (f", skipped malformed: {skipped_ratings}"
             if skipped_ratings else ""))
    print("APPLIED" if apply else "DRY-RUN (no writes)")
    return 0


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--confirm", action="store_true")
    args = ap.parse_args()
    if args.apply and not args.confirm:
        print("--apply requires --confirm", file=sys.stderr)
        sys.exit(2)
    sys.exit(asyncio.run(main(args.apply)))
