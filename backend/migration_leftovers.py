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


def gen_code(name: str) -> str:
    base = "".join(c for c in (name or "") if c.isalnum())[:4].upper() or "USER"
    return f"{base}{secrets.token_hex(5).upper()}"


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
    for row in dupes:
        holders = await db.users.find(
            {"referral_code": row["_id"]},
            {"_id": 0, "id": 1, "name": 1, "created_at": 1},
        ).sort("created_at", 1).to_list(length=1000)
        for loser in holders[1:]:
            regenerated += 1
            if apply:
                for _ in range(10):
                    code = gen_code(loser.get("name") or "USER")
                    if not await db.users.find_one(
                            {"referral_code": code}, {"_id": 1}):
                        break
                await db.users.update_one(
                    {"id": loser["id"]}, {"$set": {"referral_code": code}})
    print(f"referral duplicate codes: {len(dupes)}, "
          f"accounts to regenerate: {regenerated}")

    # 2. ratings country backfill
    legacy = await db.ratings.find(
        {"$or": [{"country_code": {"$exists": False}},
                 {"country_code": None}]},
        {"_id": 0, "id": 1, "seller_id": 1}).to_list(length=100000)
    stamped = 0
    seller_cc = {}
    for rating in legacy:
        sid = rating.get("seller_id")
        if sid not in seller_cc:
            seller = await db.users.find_one(
                {"id": sid}, {"_id": 0, "country_code": 1}) or {}
            seller_cc[sid] = seller.get("country_code")
        if seller_cc[sid]:
            stamped += 1
            if apply:
                await db.ratings.update_one(
                    {"id": rating["id"]},
                    {"$set": {"country_code": seller_cc[sid]}})
    print(f"legacy ratings: {len(legacy)}, stampable: {stamped}")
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
