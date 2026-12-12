"""Remaining-build slice: seller-type materialization, appeal rate
race, dashboard banned counterparts, admin pagination.

Locks: the materialized declared-trader flag is exactly equivalent
to the regex clause (flagged, unflagged and junk-flagged rows),
seller-level traders resolve set-wise with country isolation, the
appeal rate limit holds under concurrency across listings, banned
counterparts never inflate dashboard offer/chat counts, and admin
reports / seriousness appeals paginate with honest totals.
"""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from mongomock_motor import AsyncMongoMockClient
from starlette.responses import Response

import seller_filters as sf
import server


def run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["remaining_build"]
    monkeypatch.setattr(server, "db", mock)
    return mock


NOW = datetime.now(timezone.utc)


def listing(lid, uid, *, cf=None, cc="SA", mat="absent"):
    row = {
        "id": lid, "user_id": uid, "country_code": cc,
        "title": f"Item {lid}", "price": 5000, "category": "cars",
        "status": "active", "moderation": "approved",
        "created_at": NOW.isoformat(),
        "expires_at": (NOW + timedelta(days=30)).isoformat(),
        "custom_fields": cf or {"seller_type": "individual"},
        "images": ["https://img.example/x.jpg"],
    }
    if mat != "absent":
        row["seller_type_declared_trader"] = mat
    return row


# ------------------------------------------------- materialized flag
def test_materialized_clause_equivalence(db):
    async def scenario():
        rows = [
            listing("decl-flag", "a", cf={"seller_type": "dealer"},
                    mat=True),
            listing("decl-noflag", "a", cf={"seller_type": "dealer"}),
            listing("decl-junkflag", "a", cf={"seller_type": "معرض"},
                    mat="yes"),
            listing("lic-noflag", "a", cf={"agent_license": "123"}),
            listing("ind-flag", "b", mat=False),
            listing("ind-noflag", "b"),
            listing("seeker", "b", cf={"post_type": "seeker",
                                       "company_name": "Old Co"}),
        ]
        await db.listings.insert_many(rows)
        declared = {r["id"] async for r in db.listings.find(
            sf.declared_trader_match_clause(), {"_id": 0, "id": 1})}
        not_declared = {r["id"] async for r in db.listings.find(
            sf.not_declared_trader_clause(), {"_id": 0, "id": 1})}
        return declared, not_declared
    declared, not_declared = run(scenario())
    assert declared == {"decl-flag", "decl-noflag", "decl-junkflag",
                        "lic-noflag"}
    assert not_declared == {"ind-flag", "ind-noflag", "seeker"}
    assert not (declared & not_declared)


def test_seller_level_trader_ids_setwise(db):
    async def scenario():
        await db.users.insert_many([
            {"id": "shop", "country_code": "SA",
             "store_name": "معرض", "store_description": "سيارات"},
            {"id": "bare", "country_code": "SA", "store_name": "Ahmed"},
            {"id": "acct", "country_code": "SA",
             "account_type": " Dealer "},
            {"id": "vol", "country_code": "SA"},
            {"id": "egvol", "country_code": "EG"},
            {"id": "plain", "country_code": "SA"},
        ])
        rows = [listing(f"vol{i}", "vol") for i in range(10)]
        rows += [listing(f"eg{i}", "egvol", cc="EG") for i in range(10)]
        rows += [listing("plain1", "plain"), listing("bare1", "bare")]
        await db.listings.insert_many(rows)
        return await server._seller_level_trader_ids("SA")
    ids = run(scenario())
    # Volume is per-country: the EG volume seller is not an SA
    # trader. Bare store name never classifies.
    assert ids == {"shop", "acct", "vol"}


def test_apply_seller_type_filter_materialized(db):
    async def scenario():
        await db.users.insert_many([
            {"id": "shop", "country_code": "SA",
             "store_name": "معرض", "store_description": "سيارات"},
            {"id": "ind", "country_code": "SA"},
            {"id": "decl", "country_code": "SA"},
        ])
        await db.listings.insert_many([
            listing("shop1", "shop", mat=False),
            listing("ind1", "ind", mat=False),
            listing("decl1", "decl", cf={"seller_type": "dealer"},
                    mat=True),
            listing("decl2", "decl", cf={"seller_type": "dealer"}),
            listing("eg1", "shop", cc="EG", mat=False),
        ])
        out = {}
        for kind in ("trader", "individual"):
            q = await server._apply_seller_filters(
                {"country_code": "SA", "status": "active"}, "SA",
                {"seller_type": kind})
            out[kind] = {r["id"] async for r in db.listings.find(
                q, {"_id": 0, "id": 1})}
        return out
    out = run(scenario())
    assert out["trader"] == {"shop1", "decl1", "decl2"}
    assert out["individual"] == {"ind1"}


def test_card_attach_self_heals_flag(db):
    async def scenario():
        await db.users.insert_one({"id": "decl", "country_code": "SA"})
        await db.listings.insert_one(
            listing("decl1", "decl", cf={"seller_type": "dealer"}))
        item = listing("decl1", "decl", cf={"seller_type": "dealer"})
        await server._attach_seller_trust([item])
        # Heal is one fire-and-forget bulk_write after the loop;
        # yield so it lands before asserting the stored flag.
        for _ in range(5):
            await asyncio.sleep(0)
        stored = await db.listings.find_one({"id": "decl1"})
        return item, stored
    item, stored = run(scenario())
    assert item["seller_type"] == "trader"
    assert "seller_type_declared_trader" not in item
    assert stored["seller_type_declared_trader"] is True


# ------------------------------------------------------- appeal race
def test_appeal_rate_claim_concurrent(db):
    async def scenario():
        stamps = await asyncio.gather(*[
            server._claim_appeal_rate_slot(
                "u1", f"2026-12-12T00:00:{i:02d}+00:00")
            for i in range(10)])
        return [s for s in stamps if s]
    claimed = run(scenario())
    assert len(claimed) == 3  # APPEAL_RATE_LIMIT, never over-admitted


def test_appeal_rate_seeds_legacy_and_releases(db):
    async def scenario():
        recent = (NOW - timedelta(days=1)).isoformat()
        await db.listing_appeals.insert_many([
            {"id": f"a{i}", "user_id": "u2", "created_at": recent}
            for i in range(3)])
        blocked = await server._claim_appeal_rate_slot(
            "u2", NOW.isoformat())
        # Release path: claim on a fresh user, give it back, reclaim.
        stamp = await server._claim_appeal_rate_slot(
            "u3", NOW.isoformat())
        await server._release_appeal_rate_slot("u3", stamp)
        again = await server._claim_appeal_rate_slot(
            "u3", NOW.isoformat())
        return blocked, stamp, again
    blocked, stamp, again = run(scenario())
    assert blocked is None
    assert stamp and again


# ---------------------------------------------- dashboard banned side
def test_dashboard_excludes_banned_counterparts(db):
    async def scenario():
        await db.users.insert_many([
            {"id": "seller", "country_code": "SA"},
            {"id": "good", "country_code": "SA"},
            {"id": "bad", "country_code": "SA", "banned": True},
        ])
        await db.listing_offers.insert_many([
            {"id": "o1", "seller_id": "seller", "buyer_id": "good",
             "country_code": "SA", "status": "pending"},
            {"id": "o2", "seller_id": "seller", "buyer_id": "bad",
             "country_code": "SA", "status": "pending"},
        ])
        await db.conversations.insert_many([
            {"id": "c1", "participants": ["seller", "good"],
             "country_code": "SA", "unread_seller": 2},
            {"id": "c2", "participants": ["seller", "bad"],
             "country_code": "SA", "unread_seller": 5},
        ])
        return await server.seller_dashboard(
            Response(), country_code="SA",
            user={"id": "seller", "country_code": "SA"})
    out = run(scenario())
    assert out["offers"]["total"] == 1
    assert out["offers"]["pending"] == 1
    assert out["chats"] == {"conversations": 1, "unread": 2}


# -------------------------------------------------- admin pagination
def test_admin_reports_total_header(db):
    async def scenario():
        await db.reports.insert_many([
            {"id": f"r{i}", "status": "open", "country_code": "SA",
             "created_at": f"2026-12-{i + 1:02d}T00:00:00+00:00"}
            for i in range(7)])
        resp = Response()
        page1 = await server.admin_reports(
            resp, limit=3, skip=0, country_code="SA")
        page3 = await server.admin_reports(
            Response(), limit=3, skip=6, country_code="SA")
        return resp.headers.get("x-total-count"), page1, page3
    total, page1, page3 = run(scenario())
    assert total == "7"
    assert len(page1) == 3 and len(page3) == 1
    assert page1[0]["id"] == "r6"  # newest first


def test_seriousness_appeals_pagination_country(db):
    async def scenario():
        await db.seriousness_appeals.insert_many([
            {"id": f"s{i}", "status": "pending", "country_code": "SA",
             "created_at": f"2026-12-{i + 1:02d}T00:00:00+00:00"}
            for i in range(5)] + [
            {"id": "eg1", "status": "pending", "country_code": "EG",
             "created_at": "2026-12-09T00:00:00+00:00"}])
        admin = {"id": "admin", "role": "admin"}
        page = await server.admin_list_seriousness_appeals(
            status="pending", limit=2, offset=4, country_code="SA",
            user=admin)
        with pytest.raises(server.HTTPException):
            await server.admin_list_seriousness_appeals(
                status="pending", country_code="XX", user=admin)
        return page
    page = run(scenario())
    assert page["total"] == 5
    assert [r["id"] for r in page["items"]] == ["s0"]


def test_seller_level_hours_only_storefront(db):
    async def scenario():
        await db.users.insert_many([
            {"id": "hours", "country_code": "SA",
             "store_name": "معرض", "business_hours": {"sat": "9-5"}},
            {"id": "emptyhours", "country_code": "SA",
             "store_name": "معرض", "business_hours": {"sat": ""}},
        ])
        return await server._seller_level_trader_ids("SA")
    assert run(scenario()) == {"hours"}
