"""Expired-listing archive (POST90 audit 2أ-8).

Expired listings leave the hot `listings` collection after a grace
window (default 90 days past expiry/ended_at, env
LISTING_ARCHIVE_GRACE_DAYS) so indexes/scans on the hot set stay
small at scale. The full document moves to `listings_archive`;
nothing is deleted outright and renewing restores it
(restore_archived_listing, wired into POST /listings/{id}/renew and
the owner list in server.py).

Race safety (renew vs archive): the archive copy is written first,
then the hot row is deleted CONDITIONALLY on the exact
(status, expires_at, ended_at) snapshot that was archived. A renew
that lands in between flips status/expiry, the conditional delete
matches nothing, and the just-written archive copy is rolled back —
the listing stays hot and active. A renew after the delete goes
through restore. Re-running the job is idempotent: archived rows
are no longer in `listings`, and the archive upsert is by listing id.

Only status="expired" rows archive. Sold/paused/rejected rows stay
hot (sold feeds the SEO 410/gone surface and seller history; that
retention decision is separate). Demo rows archive like any other
expired row — they are already out of discovery.
"""
from __future__ import annotations

import os
from datetime import datetime, timedelta, timezone
from typing import Optional

ARCHIVE_COLLECTION = "listings_archive"
DEFAULT_GRACE_DAYS = 90
DEFAULT_BATCH = 500
_ARCHIVE_FIELDS = ("archived_at", "archive_reason")


def _bounded_int(value, default: int, lo: int, hi: int) -> int:
    """int() that degrades instead of crashing: a non-finite or
    huge stored/env/worker value (inf, nan, 10**400) raised an
    uncaught OverflowError (int(inf) / timedelta overflow) and
    killed the archive sweep / owner list instead of falling
    back to the bounded default."""
    # bool is an int subclass and fractional floats truncate: True/1.9
    # minted a 1-day grace window (archiving 89 days early) instead of
    # the 90-day default. Integer floats/numeric strings unchanged.
    if isinstance(value, bool):
        return default
    if isinstance(value, float) and not value.is_integer():
        return default
    try:
        return max(lo, min(int(value), hi))
    except (TypeError, ValueError, OverflowError):
        return default


def grace_days(env=None) -> int:
    source = env if env is not None else os.environ
    raw = source.get("LISTING_ARCHIVE_GRACE_DAYS", "") \
        if hasattr(source, "get") else ""
    return _bounded_int(raw, DEFAULT_GRACE_DAYS, 0, 3650)


def _cutoff(now: datetime, days: int) -> str:
    return (now - timedelta(days=days)).isoformat()


def archive_query(now: datetime, days: int) -> dict:
    """Expired rows whose expiry (or reconfirmation ended_at, which
    can precede a still-future expires_at) is past the grace cutoff."""
    cutoff = _cutoff(now, days)
    return {"status": "expired", "$or": [
        {"expires_at": {"$lte": cutoff}},
        {"ended_at": {"$lte": cutoff}},
    ]}


async def archive_expired_listings(db, now: Optional[datetime] = None,
                                   batch: int = DEFAULT_BATCH,
                                   days: Optional[int] = None,
                                   dry_run: bool = False) -> dict:
    """One bounded archive sweep. Returns counts; dry_run only counts
    what would move (no writes)."""
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    days = grace_days() if days is None else _bounded_int(
        days, DEFAULT_GRACE_DAYS, 0, 3650)
    batch = _bounded_int(batch or DEFAULT_BATCH, DEFAULT_BATCH,
                         1, 5000)
    query = archive_query(now, days)
    counts = {"scanned": 0, "archived": 0, "skipped_race": 0,
              "dry_run": bool(dry_run), "grace_days": days}
    rows = await db.listings.find(query, {"_id": 0}).sort(
        [("expires_at", 1), ("id", 1)]).limit(batch).to_list(
        length=batch)
    counts["scanned"] = len(rows)
    if dry_run:
        counts["archived"] = len(rows)
        return counts
    archive = getattr(db, ARCHIVE_COLLECTION)
    stamp = now.isoformat()
    for row in rows:
        listing_id = row.get("id")
        if not listing_id:
            counts["skipped_race"] += 1
            continue
        doc = {**row, "archived_at": stamp,
               "archive_reason": "expired_grace_elapsed"}
        await archive.replace_one({"id": listing_id}, doc, upsert=True)
        deleted = await db.listings.delete_one({
            "id": listing_id, "status": "expired",
            "expires_at": row.get("expires_at"),
            "ended_at": row.get("ended_at"),
        })
        if getattr(deleted, "deleted_count", 0):
            counts["archived"] += 1
        else:
            # Renewed/changed between copy and delete: roll the copy
            # back (only ours — matched on the stamp we wrote) and
            # leave the hot row exactly as the renew left it.
            counts["skipped_race"] += 1
            await archive.delete_one(
                {"id": listing_id, "archived_at": stamp})
    return counts


async def restore_archived_listing(db, listing_id: str,
                                   user_id: Optional[str] = None):
    """Move an archived listing back to the hot collection (status
    stays "expired"; the renew flow then reactivates it).

    Returns the hot document, or None when nothing is archived under
    this id. Raises PermissionError when user_id is given and the
    archived row belongs to someone else. If a hot row already
    exists (restored/renewed concurrently), the stale archive copy
    is dropped and the hot row returned."""
    archive = getattr(db, ARCHIVE_COLLECTION)
    doc = await archive.find_one({"id": listing_id}, {"_id": 0})
    if not doc:
        return None
    if user_id is not None and doc.get("user_id") != user_id:
        raise PermissionError("archived listing belongs to another user")
    hot = await db.listings.find_one({"id": listing_id}, {"_id": 0})
    if hot:
        await archive.delete_one(
            {"id": listing_id, "archived_at": doc.get("archived_at")})
        return hot
    restored = {k: v for k, v in doc.items()
                if k not in _ARCHIVE_FIELDS}
    restored["status"] = "expired"
    try:
        await db.listings.insert_one(restored)
    except Exception:
        # Unique-id race: another restore won; fall through to the
        # hot row instead of failing the renew.
        hot = await db.listings.find_one({"id": listing_id}, {"_id": 0})
        if not hot:
            raise
        await archive.delete_one(
            {"id": listing_id, "archived_at": doc.get("archived_at")})
        return hot
    await archive.delete_one(
        {"id": listing_id, "archived_at": doc.get("archived_at")})
    return restored


async def archived_listings_for_owner(db, user_id: str,
                                      country_code: Optional[str] = None,
                                      limit: int = 200) -> list:
    """Owner-visible archived rows (renew entry point in my-listings).
    Country-scoped like the hot owner list; legacy rows without a
    country stay visible to their owner only."""
    query = {"user_id": user_id}
    if country_code:
        query["$or"] = [
            {"country_code": country_code},
            {"country_code": {"$exists": False}},
            {"country_code": None}, {"country_code": ""}]
    limit = _bounded_int(limit or 200, 200, 1, 500)
    rows = await getattr(db, ARCHIVE_COLLECTION).find(
        query, {"_id": 0}).sort(
        [("created_at", -1), ("id", -1)]).limit(limit).to_list(
        length=limit)
    for row in rows:
        row["archived"] = True
    return rows
