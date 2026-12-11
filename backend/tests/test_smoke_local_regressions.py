"""Regressions caught by tools/smoke_local.py (local live-smoke harness).

1. _exact_search overwrote base_filter["$and"] (country boundary +
   public policy) with token clauses -> text search leaked listings
   across countries.
2. import_nodes per-node find_one+replace_one -> batched bulk_write;
   admin_edited nodes still skipped.
"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")

from mongomock_motor import AsyncMongoMockClient  # noqa: E402

import locations_core  # noqa: E402
import search_engine  # noqa: E402


def _listing(id_, cc, title):
    return {
        "id": id_, "country_code": cc, "title": title,
        "status": "active", "moderation": "approved",
        "search_blob": search_engine.normalize_arabic(title),
        "created_at": "2026-12-10T00:00:00+00:00",
    }


def test_exact_search_keeps_country_boundary():
    async def run():
        db = AsyncMongoMockClient()["t"]
        await db.listings.insert_many([
            _listing("sa1", "SA", "تويوتا كامري"),
            _listing("eg1", "EG", "تويوتا كامري"),
            _listing("sa-test", "SA", "TEST كامري"),
        ])
        base = search_engine.public_listing_filter_for_country("EG")
        items, total, _ = await search_engine.search_listings(
            db, "كامري", base, [("created_at", -1)], limit=20, skip=0)
        assert [i["id"] for i in items] == ["eg1"], items
        assert total == 1
    asyncio.run(run())


def test_import_nodes_bulk_and_admin_edited_skip():
    async def run():
        db = AsyncMongoMockClient()["t"]
        nodes = [{"_id": f"n{i}", "name_ar": f"عقدة {i}"} for i in range(5)]
        counts = await locations_core.import_nodes(db, nodes)
        assert counts == {"inserted": 5, "updated": 0,
                          "skipped_admin_edited": 0}
        await db.locations.update_one(
            {"_id": "n0"}, {"$set": {"admin_edited": True, "name_ar": "معدّل"}})
        counts = await locations_core.import_nodes(db, nodes)
        assert counts["skipped_admin_edited"] == 1
        assert counts["updated"] == 4
        doc = await db.locations.find_one({"_id": "n0"})
        assert doc["name_ar"] == "معدّل"
    asyncio.run(run())


def test_search_blob_never_indexes_reserve_price():
    """Reserve secrecy: the blob is built from custom_fields values, so
    reserve_price must be excluded or q=<reserve> finds the auction
    and the stored blob leaks it in detail/active payloads."""
    blob = search_engine.build_search_blob({
        "title": "مزاد كامري", "description": "وصف", "category": "cars",
        "custom_fields": {"make": "تويوتا", "starting_bid": 1000,
                          "reserve_price": 54321, "buy_now_price": 98765},
    })
    assert "54321" not in blob
    assert "كامري" in blob
