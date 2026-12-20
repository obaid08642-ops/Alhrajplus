"""
location_path recompute (reparented-node catch-up pass).

When a locations batch reparents existing nodes (e.g. the SA batch
moved 132 districts to a different city, KW/Gulf batches follow),
listings written before the move keep their old snapshot:
`location_path_ids` / `location_path` / region/city/district ids and
names still point at the OLD ancestry, so the listing shows under
the old city filter and not the new one until its next edit. This
script is the explicit catch-up pass: for every listing carrying a
location id it recomputes the snapshot from the CURRENT locations
tree (the listing's deepest node id is kept; only its ancestry is
re-derived) and rewrites the snapshot fields that drifted.

Order matters: run AFTER the locations seed import (backend startup
upsert / `import_seed`) so the tree in Mongo already has the new
parents, and BEFORE `reindex_search_blob.py`, so the blob is built
from the recomputed city/district names, not the stale ones.

Safety contract (same shape as reindex_search_blob.py):
  - Dry-run by default: counts + sample diffs only, zero writes.
    `--apply` writes and additionally requires the explicit
    confirmation flag `--confirm` plus MONGO_URL and DB_NAME set
    explicitly in the environment — a write pass must never fall
    back to a default database (the runbook warns the migration
    scripts' defaults differ; guessing here would rewrite the
    wrong DB silently).
  - Idempotent: a listing whose stored snapshot already equals the
    recomputed one is not rewritten, so a second run reports
    would_update=0. Safe to re-run after a partial failure.
  - Batched bulk writes (`--batch-size`, default 500), scan ordered
    by `_id`; `--limit N` caps the scan for a canary pass;
    `--country CC` scopes the scan to one country's listings.
  - Never guesses: a listing whose node no longer exists, belongs
    to another country, is inactive, has an inactive/merged
    ancestor, or has a broken/cyclic parent chain is skipped and
    reported by reason. A node merged away as a duplicate
    (`merged_into`) is followed to its keeper, exactly as
    `resolve_location` does for new writes. Listings with no
    location id at all are legacy name-only rows owned by
    `migrate_locations.py`; they are counted and left alone.
  - Only the snapshot fields are written (region_id, city_id,
    district_id, location_id, location_path_ids, location_path,
    region, city, district — the same set `migrate_locations.py`
    writes), plus `location_path_legacy` holding the previous
    snapshot for audit/rollback. Nothing is deleted.
  - The locations tree is read, never written: this script does
    NOT import the seed. If a country's `locations` collection is
    empty, `load_index` falls back to the seed JSON and the report
    names the country in `seed_fallback_countries` — treat that as
    "seed import has not run yet" and stop before `--apply`.

Usage (from backend/):
  python recompute_location_path.py                    # dry-run report
  python recompute_location_path.py --country SA       # dry-run, one country
  MONGO_URL=... DB_NAME=... python recompute_location_path.py --apply --confirm
  MONGO_URL=... DB_NAME=... python recompute_location_path.py --apply --confirm --country SA --limit 100

Core (`plan_listing` + `recompute_listings`) is pure / takes any db
object with motor-shaped `listings` (+ `locations` via the index
loader), so it is unit-tested against fakes without Mongo.
"""
from __future__ import annotations

import argparse
import asyncio
import copy
import json
import os
import sys
from collections import Counter
from typing import Dict, List, Optional

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from locations_core import (
    SUPPORTED_COUNTRIES, LocationError, LocationIndex, load_index,
    resolve_location,
)

# The snapshot field set migrate_locations.py / resolve_location write.
SNAPSHOT_FIELDS = (
    "region_id", "city_id", "district_id", "location_id",
    "location_path_ids", "location_path", "region", "city", "district",
)
PROJECTION = {"_id": 1, "id": 1, "country_code": 1,
              **{field: 1 for field in SNAPSHOT_FIELDS}}
DEFAULT_BATCH_SIZE = 500
DEFAULT_SAMPLE_SIZE = 10


def _deepest_stored_id(listing: Dict) -> Optional[object]:
    """The listing's own node id: location_id wins, then the deepest
    of district/city/region id (partial snapshots from older writes)."""
    for field in ("location_id", "district_id", "city_id", "region_id"):
        if listing.get(field):
            return listing[field]
    return None


def _chain_problem(index: LocationIndex, node: Dict) -> Optional[str]:
    """Reason code if node's ancestry in the current tree is unusable.

    `resolve_location` only validates the deepest node; a recompute
    must not bake a path through an inactive or merged-away ancestor,
    a dangling parent_id, or a parent cycle — those are seed/tree
    defects to report, not ancestry to guess at.
    """
    seen = set()
    cur: Optional[Dict] = node
    while cur is not None:
        if cur["_id"] in seen:
            return "parent_cycle"
        seen.add(cur["_id"])
        if cur is not node:
            if cur.get("merged_into"):
                return "ancestor_merged"
            if not cur.get("active", True):
                return "ancestor_inactive"
        parent_id = cur.get("parent_id")
        if parent_id is None:
            return None
        if not isinstance(parent_id, str):
            # Malformed stored node (list/dict parent_id): report the
            # broken chain, never crash the whole pass on the
            # unhashable by_id lookup.
            return "broken_parent_chain"
        cur = index.by_id.get(parent_id)
        if cur is None:
            return "broken_parent_chain"
    return None


def plan_listing(listing: Dict, index: LocationIndex) -> Dict:
    """Pure planning for one listing against the current tree.

    Returns {status, update, changes, reason, merged_redirect}:
      status  'unchanged' | 'stale' | 'skipped_no_location' |
              'unresolvable'
      update  $set fields when stale (drifted snapshot fields only,
              plus location_path_legacy), else {}
      changes {field: {'from': old, 'to': new}} for the sample diff
      reason  stable code when unresolvable, else None
    """
    plan = {"status": "unchanged", "update": {}, "changes": {},
            "reason": None, "merged_redirect": False}
    node_id = _deepest_stored_id(listing)
    if node_id is None:
        plan["status"] = "skipped_no_location"
        return plan

    def unresolvable(reason: str) -> Dict:
        plan["status"] = "unresolvable"
        plan["reason"] = reason
        return plan

    node = index.get(node_id)
    if node is None:
        return unresolvable("location_not_found")
    country = str(listing.get("country_code") or "").upper()
    if country and country not in SUPPORTED_COUNTRIES:
        return unresolvable("unsupported_country")
    if country and node.get("country") != country:
        return unresolvable("location_country_mismatch")
    # No stored country_code: the node id itself is authoritative.
    country = country or str(node.get("country") or "").upper()

    target = index.merged_target(node)
    plan["merged_redirect"] = target is not None and target["_id"] != node["_id"]
    if target is None or not target.get("active", True):
        # Inactive node, or a merged loser whose keeper is missing /
        # inactive (merged_target stops at the last real node).
        return unresolvable("location_inactive")
    if target.get("country") != country:
        return unresolvable("location_country_mismatch")
    problem = _chain_problem(index, target)
    if problem:
        return unresolvable(problem)

    try:
        snap = resolve_location(index, country, location_id=target["_id"])
    except LocationError as exc:  # defensive: pre-checks cover these
        return unresolvable(str(exc))

    changes = {}
    for field in SNAPSHOT_FIELDS:
        old, new = listing.get(field), snap[field]
        if old != new:
            changes[field] = {"from": copy.deepcopy(old),
                              "to": copy.deepcopy(new)}
    if not changes:
        return plan
    plan["status"] = "stale"
    plan["changes"] = changes
    plan["update"] = {field: change["to"]
                      for field, change in changes.items()}
    plan["update"]["location_path_legacy"] = {
        field: copy.deepcopy(listing.get(field))
        for field in SNAPSHOT_FIELDS}
    return plan


def _default_update_one(filter_doc, update_doc):
    from pymongo import UpdateOne
    return UpdateOne(filter_doc, update_doc)


async def recompute_listings(db, apply=False, country=None,
                             batch_size=DEFAULT_BATCH_SIZE, limit=None,
                             sample_size=DEFAULT_SAMPLE_SIZE,
                             index_loader=load_index,
                             update_one=_default_update_one):
    """Scan listings, plan snapshot recomputes, optionally write.

    `would_update` counts stale listings in both modes;
    `updated`/`matched` are the bulk-write results and stay 0 in
    dry-run. Unresolvable listings are reported by reason with
    samples, never written.
    """
    if batch_size < 1:
        raise ValueError("batch_size must be >= 1")
    if limit is not None and limit < 1:
        raise ValueError("limit must be >= 1 when given")
    if sample_size < 0:
        raise ValueError("sample_size must be >= 0")
    country = str(country).upper() if country else None
    if country and country not in SUPPORTED_COUNTRIES:
        raise ValueError(
            f"unsupported country {country!r}; "
            f"expected one of {', '.join(SUPPORTED_COUNTRIES)}")
    report = {
        "apply": bool(apply), "country": country,
        "batch_size": batch_size, "limit": limit,
        "scanned": 0, "unchanged": 0, "would_update": 0,
        "updated": 0, "matched": 0, "batches": 0,
        "skipped_no_location": 0, "skipped_no_id": 0,
        "merged_redirects": 0, "unresolvable": 0,
        "unresolvable_by_reason": {},
        "seed_fallback_countries": [],
        "samples": [], "unresolvable_samples": [],
    }
    reasons: Counter = Counter()
    indexes: Dict[str, LocationIndex] = {}

    async def index_for(cc: str) -> LocationIndex:
        if cc not in indexes:
            indexes[cc] = await index_loader(db, cc)
            if getattr(indexes[cc], "seed_fallback", False):
                report["seed_fallback_countries"].append(cc)
        return indexes[cc]

    query = {"country_code": country} if country else {}
    cursor = db.listings.find(query, PROJECTION)
    # Deterministic scan order + server-side batching when the real
    # motor cursor is in use; fakes may omit either method.
    if hasattr(cursor, "sort"):
        cursor = cursor.sort("_id", 1)
    if hasattr(cursor, "batch_size"):
        cursor = cursor.batch_size(batch_size)

    pending: List = []

    async def flush():
        if not pending:
            return
        result = await db.listings.bulk_write(
            [update_one({"_id": doc_id}, {"$set": update})
             for doc_id, update in pending],
            ordered=False)
        report["batches"] += 1
        report["matched"] += int(getattr(result, "matched_count", 0) or 0)
        report["updated"] += int(getattr(result, "modified_count", 0) or 0)
        pending.clear()

    async for doc in cursor:
        if limit is not None and report["scanned"] >= limit:
            break
        report["scanned"] += 1
        cc = str(doc.get("country_code") or country or "").upper()
        if cc not in SUPPORTED_COUNTRIES:
            # No stored country_code (unscoped scan): canonical node
            # ids are country-prefixed slugs (sa-…, eg-…), so the
            # prefix names the tree to verify against — the node must
            # still resolve in it, nothing is guessed. Legacy integer
            # ids carry no prefix and stay unresolvable here.
            node_id = _deepest_stored_id(doc)
            prefix = str(node_id).split("-", 1)[0].upper() \
                if isinstance(node_id, str) else ""
            if prefix in SUPPORTED_COUNTRIES:
                cc = prefix
        if cc not in SUPPORTED_COUNTRIES:
            if _deepest_stored_id(doc) is None:
                report["skipped_no_location"] += 1
            else:
                report["unresolvable"] += 1
                reasons["unsupported_country"] += 1
                if len(report["unresolvable_samples"]) < sample_size:
                    report["unresolvable_samples"].append({
                        "id": doc.get("id") or str(doc.get("_id")),
                        "country_code": doc.get("country_code"),
                        "location_id": _deepest_stored_id(doc),
                        "reason": "unsupported_country"})
            continue
        plan = plan_listing(doc, await index_for(cc))
        if plan["status"] == "unchanged":
            report["unchanged"] += 1
        elif plan["status"] == "skipped_no_location":
            report["skipped_no_location"] += 1
        elif plan["status"] == "unresolvable":
            report["unresolvable"] += 1
            reasons[plan["reason"]] += 1
            if len(report["unresolvable_samples"]) < sample_size:
                report["unresolvable_samples"].append({
                    "id": doc.get("id") or str(doc.get("_id")),
                    "country_code": doc.get("country_code"),
                    "location_id": _deepest_stored_id(doc),
                    "reason": plan["reason"]})
        else:  # stale
            report["would_update"] += 1
            if plan["merged_redirect"]:
                report["merged_redirects"] += 1
            if len(report["samples"]) < sample_size:
                report["samples"].append({
                    "id": doc.get("id") or str(doc.get("_id")),
                    "country_code": doc.get("country_code"),
                    "changes": plan["changes"]})
            if not apply:
                continue
            if doc.get("_id") is None:
                report["skipped_no_id"] += 1
                continue
            pending.append((doc["_id"], plan["update"]))
            if len(pending) >= batch_size:
                await flush()
    await flush()
    report["unresolvable_by_reason"] = dict(sorted(reasons.items()))
    report["seed_fallback_countries"].sort()
    return report


def resolve_config(apply, environ=None):
    """(mongo_url, db_name). Apply refuses implicit defaults."""
    environ = os.environ if environ is None else environ
    mongo_url = (environ.get("MONGO_URL") or "").strip()
    db_name = (environ.get("DB_NAME") or "").strip()
    if apply and not (mongo_url and db_name):
        raise ValueError(
            "--apply requires MONGO_URL and DB_NAME set explicitly; "
            "refusing to write to a default database")
    return (mongo_url or "mongodb://localhost:27017",
            db_name or "haraj_plus_db")


async def main_async(apply, country=None, batch_size=DEFAULT_BATCH_SIZE,
                     limit=None):
    from motor.motor_asyncio import AsyncIOMotorClient
    mongo_url, db_name = resolve_config(apply)
    client = AsyncIOMotorClient(mongo_url)
    try:
        report = await recompute_listings(
            client[db_name], apply=apply, country=country,
            batch_size=batch_size, limit=limit)
    finally:
        client.close()
    print(json.dumps({"db_name": db_name, **report},
                     ensure_ascii=False, indent=2, default=str))
    return report


def _positive_int(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("must be >= 1")
    return number


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true",
                        help="write recomputed snapshots (default: "
                             "dry-run report only); requires --confirm "
                             "plus MONGO_URL + DB_NAME in the environment")
    parser.add_argument("--confirm", action="store_true",
                        help="explicit confirmation for --apply: you "
                             "reviewed the dry-run report (counts + "
                             "sample diffs) and the seed import has run")
    parser.add_argument("--country", default=None,
                        help="scope the scan to one country code "
                             f"({', '.join(SUPPORTED_COUNTRIES)})")
    parser.add_argument("--batch-size", type=_positive_int,
                        default=DEFAULT_BATCH_SIZE,
                        help="bulk-write batch size (default 500)")
    parser.add_argument("--limit", type=_positive_int, default=None,
                        help="scan at most N listings (canary pass)")
    args = parser.parse_args(argv)
    if args.apply and not args.confirm:
        parser.error("--apply requires --confirm (review the dry-run "
                     "report first); refusing to write unconfirmed")
    if args.country and args.country.upper() not in SUPPORTED_COUNTRIES:
        parser.error(f"unsupported --country {args.country!r}; expected "
                     f"one of {', '.join(SUPPORTED_COUNTRIES)}")
    try:
        # Fail before connecting if --apply lacks explicit config.
        resolve_config(args.apply)
    except ValueError as exc:
        parser.error(str(exc))
    asyncio.run(main_async(args.apply, country=args.country,
                           batch_size=args.batch_size, limit=args.limit))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
