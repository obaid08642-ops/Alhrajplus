"""2026-12-23 security fix: reveal-contact + Egypt detail 404.

Discoveries fixed here:
1. Direct call/WhatsApp bypassed the guest reveal gate because the
   detail payload carried the seller phone to signed-in viewers (and
   legacy/live guest payloads). Now detail carries no number to any
   non-owner; POST /listings/{id}/reveal-contact is the only exit
   (auth + active-country isolation + blocks + 30/h per-viewer cap +
   audit row written before the number returns).
2. Egypt listing details returned 404 on the public API when no
   country_code was supplied (silent SA default). Direct-link detail
   now resolves the listing's own country; an explicit foreign
   country is still an indistinguishable 404 (total isolation), and
   an explicit unsupported country fails closed.
"""
from conftest import all_routes
import asyncio
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import server


def run(coro):
    return asyncio.run(coro)


NOW = datetime.now(timezone.utc)
FUTURE = (NOW + timedelta(days=30)).isoformat()
SECRET = "+201099988877"
ACCOUNT = "+201000000001"


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["reveal20261223"]
    monkeypatch.setattr(server, "db", mock)
    server._LISTING_EVENT_SEEN.clear()
    server._RL_BUCKETS.clear()
    return mock


def eg_listing(**over):
    base = {
        "id": "eg1", "slug": "eg-moto", "title": "موتوسيكل للبيع",
        "description": "وصف كافٍ للإعلان", "category": "vehicles",
        "subcategory": "motorcycles", "price": 50000, "currency": "ج.م",
        "currency_code": "EGP", "city": "القاهرة", "country_code": "EG",
        "status": "active", "moderation": "approved",
        "images": ["https://img.example/1.jpg"], "custom_fields": {},
        "created_at": "2026-12-01T00:00:00+00:00",
        "updated_at": "2026-12-09T00:00:00+00:00",
        "expires_at": FUTURE, "views": 0, "clicks": 0,
        "user_id": "seller-eg", "show_phone": True,
        "contact_phone": SECRET, "contact_phone_source": "custom",
    }
    base.update(over)
    return base


SELLER = {"id": "seller-eg", "name": "بائع مصري", "phone": "01000000001",
          "phone_full": ACCOUNT, "country_code": "EG"}
BUYER_EG = {"id": "buyer-eg", "role": "user", "country_code": "EG",
            "name": "Buyer"}
BUYER_SA = {"id": "buyer-sa", "role": "user", "country_code": "SA",
            "name": "Buyer SA"}


def req():
    return SimpleNamespace(
        headers={"user-agent": "Mozilla/5.0",
                 "x-forwarded-for": "1.2.3.4"},
        client=SimpleNamespace(host="1.2.3.4"), cookies={})


async def seed(db, **over):
    await db.users.insert_one(dict(SELLER))
    await db.listings.insert_one(eg_listing(**over))


def as_viewer(monkeypatch, viewer):
    async def fake(request):
        return viewer
    monkeypatch.setattr(server, "_get_user_from_cookie", fake)


# ---------------- Egypt detail country isolation ----------------

def test_eg_detail_without_country_resolves_own_country(db, monkeypatch):
    async def go():
        await seed(db)
        as_viewer(monkeypatch, None)
        # Public API / direct link, no country_code: was 404 (SA default).
        resp = await server.get_listing("eg1", req())
        body = json.loads(resp.body)
        assert body["id"] == "eg1" and body["country_code"] == "EG"
        resp = await server.get_listing_by_slug("eg-moto", req())
        assert json.loads(resp.body)["id"] == "eg1"
        # Explicit EG: 200. Explicit foreign SA: indistinguishable 404.
        resp = await server.get_listing("eg1", req(), country_code="EG")
        assert json.loads(resp.body)["id"] == "eg1"
        for cc in ("SA", "XX"):
            with pytest.raises(HTTPException) as exc:
                await server.get_listing("eg1", req(), country_code=cc)
            assert exc.value.status_code == 404
            with pytest.raises(HTTPException) as exc:
                await server.get_listing_by_slug(
                    "eg-moto", req(), country_code=cc)
            assert exc.value.status_code == 404
    run(go())


# ---------------- detail payload carries no phone ----------------

def test_detail_no_phone_guest_or_signed_in(db, monkeypatch):
    async def go():
        await seed(db)
        for viewer in (None, BUYER_EG):
            as_viewer(monkeypatch, viewer)
            resp = await server.get_listing(
                "eg1", req(), country_code="EG")
            text = resp.body.decode()
            assert SECRET not in text
            assert ACCOUNT not in text
            body = json.loads(text)
            assert body["seller"]["phone_full"] is None
            assert body["seller"]["phone"] is None
            assert body["seller"]["has_phone"] is True
            assert body["seller"]["phone_reveal_available"] is True
            assert body["seller"]["phone_reveal_requires_auth"] is (
                viewer is None)
    run(go())


# ---------------- reveal-contact ----------------

def test_reveal_auth_country_audit_and_custom_number(db):
    async def go():
        await seed(db)
        # Signed-in EG buyer, explicit EG: custom number + audit row.
        resp = await server.reveal_listing_contact(
            "eg1", req(), country_code="EG", user=dict(BUYER_EG))
        body = json.loads(resp.body)
        assert body == {"listing_id": "eg1", "country_code": "EG",
                        "phone": SECRET}
        assert resp.headers["cache-control"] == "private, no-store"
        rows = await db.listing_contact_reveals.find(
            {}, {"_id": 0}).to_list(length=10)
        assert len(rows) == 1
        assert rows[0]["viewer_id"] == "buyer-eg"
        assert rows[0]["seller_id"] == "seller-eg"
        assert rows[0]["country_code"] == "EG"
        # No explicit country: account active country (EG) applies.
        resp = await server.reveal_listing_contact(
            "eg-moto", req(), user=dict(BUYER_EG))
        assert json.loads(resp.body)["phone"] == SECRET
        assert await db.listing_contact_reveals.count_documents({}) == 2
    run(go())


def test_reveal_foreign_country_and_blocked_are_404(db):
    async def go():
        await seed(db)
        # SA-active buyer asking for EG: active-country gate rejects.
        with pytest.raises(HTTPException) as exc:
            await server.reveal_listing_contact(
                "eg1", req(), country_code="EG", user=dict(BUYER_SA))
        assert exc.value.status_code == 409
        # SA-active buyer, no country: EG listing does not exist in SA.
        with pytest.raises(HTTPException) as exc:
            await server.reveal_listing_contact(
                "eg1", req(), user=dict(BUYER_SA))
        assert exc.value.status_code == 404
        # Blocked pair (either direction): indistinguishable 404.
        await db.blocks.insert_one(
            {"blocker_id": "seller-eg", "blocked_id": "buyer-eg"})
        with pytest.raises(HTTPException) as exc:
            await server.reveal_listing_contact(
                "eg1", req(), country_code="EG", user=dict(BUYER_EG))
        assert exc.value.status_code == 404
        assert await db.listing_contact_reveals.count_documents({}) == 0
    run(go())


def test_reveal_hidden_sold_and_rate_limit(db):
    async def go():
        await seed(db, show_phone=False)
        with pytest.raises(HTTPException) as exc:
            await server.reveal_listing_contact(
                "eg1", req(), country_code="EG", user=dict(BUYER_EG))
        assert exc.value.status_code == 403
        await db.listings.update_one(
            {"id": "eg1"}, {"$set": {"show_phone": True,
                                    "status": "sold"}})
        with pytest.raises(HTTPException) as exc:
            await server.reveal_listing_contact(
                "eg1", req(), country_code="EG", user=dict(BUYER_EG))
        assert exc.value.status_code == 404
        await db.listings.update_one(
            {"id": "eg1"}, {"$set": {"status": "active"}})
        # 30 reveals in the last hour: next is 429, no number, no row.
        now = datetime.now(timezone.utc).isoformat()
        await db.listing_contact_reveals.insert_many([
            {"id": f"r{i}", "country_code": "EG", "listing_id": "eg1",
             "viewer_id": "buyer-eg", "seller_id": "seller-eg",
             "created_at": now}
            for i in range(server.REVEAL_CONTACT_LIMIT_PER_HOUR)])
        with pytest.raises(HTTPException) as exc:
            await server.reveal_listing_contact(
                "eg1", req(), country_code="EG", user=dict(BUYER_EG))
        assert exc.value.status_code == 429
        assert await db.listing_contact_reveals.count_documents({}) == 30
    run(go())


def test_reveal_owner_no_audit_no_rate(db):
    async def go():
        await seed(db, show_phone=False)
        owner = {"id": "seller-eg", "role": "user",
                 "country_code": "EG", "name": "Seller"}
        resp = await server.reveal_listing_contact(
            "eg1", req(), country_code="EG", user=owner)
        assert json.loads(resp.body)["phone"] == SECRET
        assert await db.listing_contact_reveals.count_documents({}) == 0
    run(go())


def test_reveal_route_requires_auth_and_rl_bucket():
    # Guest gate is the route dependency itself (401), not handler code.
    routes = [r for r in all_routes(server.app)
              if getattr(r, "path", "") ==
              "/api/listings/{listing_id}/reveal-contact"]
    assert len(routes) == 1
    deps = [d.call for d in routes[0].dependant.dependencies]
    assert server.get_current_user in deps
    assert server._rl_kind(
        "/api/listings/eg1/reveal-contact", "POST") == "reveal_contact"
    assert server._RL_LIMITS["reveal_contact"] == 30
