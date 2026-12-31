"""Regressions caught by smoke round 4 (tools/smoke_local.py).

1. POST /admin/coins/grant 404ed: it was decorated on admin_router
   after api.include_router(admin_router), so it never registered.
2. Boost charged before the idempotent ledger write; replaying a
   boost idempotency key deducted again with no ledger row.
3. POST /reports accepted anything (nonexistent/bogus/self/
   cross-country/empty) and unlimited duplicates, each inflating
   the seller's open-report trust penalty; listing reports had no
   trust effect at all (no reported_user_id, trust counted only
   target_type=user).
4. Blocks promised "hides their listings" but only messaging was
   enforced; authed search/detail showed the blocked seller.
"""
from conftest import all_routes
import asyncio
import os
import sys

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")

from mongomock_motor import AsyncMongoMockClient  # noqa: E402

import server  # noqa: E402


@pytest.fixture()
def mock_db(monkeypatch):
    db = AsyncMongoMockClient()["round4"]
    monkeypatch.setattr(server, "db", db)
    return db


def test_admin_coins_grant_route_registered():
    paths = {getattr(r, "path", "") for r in all_routes(server.app)}
    assert "/api/admin/coins/grant" in paths


def test_boost_replayed_idempotency_key_never_recharges(mock_db):
    async def run():
        await mock_db.users.insert_one(
            {"id": "seller", "country_code": "SA", "coins_balance": 300,
             "coins_era_balance": 300,
             "email_verified": True})  # Slice B spend gate
        await mock_db.listings.insert_one(
            {"id": "l1", "user_id": "seller", "country_code": "SA",
             "status": "active", "is_boosted": False})
        user = {"id": "seller", "country_code": "SA", "role": "user"}
        body = {"product_id": "boost_24h", "idempotency_key": "k-boost-1"}
        first = await server.boost_listing("l1", user=user, body=body)
        assert first["charged_coins"] == 10  # boost_24h Workers price
        await server.unboost_listing("l1", user=user)
        replay = await server.boost_listing("l1", user=user, body=body)
        assert replay["charged_coins"] == 0
        assert replay["duplicate"] is True
        doc = await mock_db.users.find_one({"id": "seller"})
        assert doc["coins_balance"] == 290
        assert doc["coins_era_balance"] == 290
        rows = await mock_db.coins_ledger.find(
            {"purpose": "listing_boost"}).to_list(length=10)
        assert len(rows) == 1
        # Same key aimed at another listing is a conflict, not a charge.
        await mock_db.listings.insert_one(
            {"id": "l2", "user_id": "seller", "country_code": "SA",
             "status": "active", "is_boosted": False})
        with pytest.raises(HTTPException) as exc:
            await server.boost_listing("l2", user=user, body=body)
        assert exc.value.status_code == 409
        doc = await mock_db.users.find_one({"id": "seller"})
        assert doc["coins_balance"] == 290
    asyncio.run(run())


def _report(ttype, tid, reason="محتوى مخالف"):
    return server.ReportIn(target_type=ttype, target_id=tid, reason=reason)


def test_submit_report_validation_dedupe_and_country(mock_db):
    async def run():
        await mock_db.users.insert_many([
            {"id": "seller", "country_code": "SA"},
            {"id": "reporter", "country_code": "SA"},
            {"id": "eg", "country_code": "EG"},
        ])
        await mock_db.listings.insert_one({
            "id": "l1", "user_id": "seller", "country_code": "SA",
            "title": "سيارة للفحص", "status": "active",
            "moderation": "approved"})
        reporter = {"id": "reporter", "country_code": "SA"}
        seller = {"id": "seller", "country_code": "SA"}
        eg = {"id": "eg", "country_code": "EG"}

        first = await server.submit_report(
            _report("listing", "l1"), user=reporter)
        dup = await server.submit_report(
            _report("listing", "l1"), user=reporter)
        # Duplicate response also carries the original stamp.
        assert dup["id"] == first["id"] and dup["success"] is True
        assert dup["duplicate"] is True
        row = await mock_db.reports.find_one({"id": first["id"]})
        assert row["country_code"] == "SA"
        assert row["reported_user_id"] == "seller"
        assert await mock_db.reports.count_documents({}) == 1

        for body, user, code in [
                (_report("user", "seller"), seller, 400),      # self
                (_report("listing", "l1"), seller, 400),       # own
                (_report("listing", "nope"), reporter, 404),
                (_report("user", "nope"), reporter, 404),
                (_report("banana", "l1"), reporter, 422),
                (_report("listing", "l1", reason=""), reporter, 422),
                (_report("listing", "l1"), eg, 404),           # x-country
                (_report("user", "seller"), eg, 404)]:
            with pytest.raises(HTTPException) as exc:
                await server.submit_report(body, user=user)
            assert exc.value.status_code == code, (body, code)
        assert await mock_db.reports.count_documents({}) == 1
    asyncio.run(run())


def test_listing_report_counts_in_seller_trust_once(mock_db):
    async def run():
        await mock_db.users.insert_one(
            {"id": "seller", "country_code": "SA"})
        await mock_db.reports.insert_many([
            {"id": "r1", "reporter_id": "a", "target_type": "listing",
             "target_id": "l1", "reported_user_id": "seller",
             "status": "open"},
            {"id": "r2", "reporter_id": "b", "target_type": "user",
             "target_id": "seller", "reported_user_id": "seller",
             "status": "open"},
            {"id": "r3", "reporter_id": "c", "target_type": "user",
             "target_id": "seller", "status": "closed"},
        ])
        tmap = await server._seller_trust_map(["seller"])
        assert tmap["seller"]["signals"]["open_reports"] == 2
    asyncio.run(run())


def test_blocked_user_ids_both_directions(mock_db):
    async def run():
        await mock_db.blocks.insert_many([
            {"blocker_id": "a", "blocked_id": "b"},
            {"blocker_id": "c", "blocked_id": "a"},
            {"blocker_id": "x", "blocked_id": "y"},
        ])
        assert await server._blocked_user_ids("a") == ["b", "c"]
        assert await server._blocked_user_ids("b") == ["a"]
        assert await server._blocked_user_ids("nobody") == []
    asyncio.run(run())


def test_admin_close_unknown_report_404(mock_db):
    async def run():
        with pytest.raises(HTTPException) as exc:
            await server.admin_close_report(
                "no-such-id", user={"id": "admin", "role": "admin"})
        assert exc.value.status_code == 404
    asyncio.run(run())
