"""Slice C (competitor-gap batch 1): trust filters + individual/
trader visible split.

Locks: honest trader derivation (declared / declared licence /
account / configured storefront / >=10 active volume — never
verification), seller_type + basis on card payloads, and the five
search params (seller_type, verified_only, min_trust,
has_real_price, photo_only) on /listings (browse + q) and /search,
with exact totals, country isolation and 422 on bad enums.
"""
import asyncio
import json
from datetime import datetime, timedelta, timezone

import pytest
from mongomock_motor import AsyncMongoMockClient

import seller_filters as sf
import server


def run(coro):
    return asyncio.run(coro)


# ------------------------------------------------------------- unit
def test_classify_declared_signals():
    assert sf.classify_seller_type(
        {"custom_fields": {"seller_type": "dealer"}}, {}, 0) == {
        "seller_type": "trader", "seller_type_basis": ["declared"]}
    assert sf.classify_seller_type(
        {"custom_fields": {"seller_type": "معرض"}}, {}, 0
    )["seller_type"] == "trader"
    assert sf.classify_seller_type(
        {"custom_fields": {"listed_by": "agent"}}, {}, 0
    )["seller_type"] == "trader"
    assert sf.classify_seller_type(
        {"custom_fields": {"listed_by": "owner"}}, {}, 0
    )["seller_type"] == "individual"
    assert sf.classify_seller_type(
        {"custom_fields": {"employer_type": "company",
                           "company_name": "Co"}}, {}, 0
    )["seller_type_basis"] == ["declared"]
    assert sf.classify_seller_type(
        {"custom_fields": {"employer_type": "individual"}}, {}, 0
    )["seller_type"] == "individual"
    lic = sf.classify_seller_type(
        {"custom_fields": {"agent_license": "1234567"}}, {}, 0)
    assert lic == {"seller_type": "trader",
                   "seller_type_basis": ["declared_licence"]}


def test_classify_storefront_account_volume():
    # Bare store name (form-save default) is not a storefront.
    assert sf.classify_seller_type(
        {}, {"store_name": "Ahmed"}, 1)["seller_type"] == "individual"
    assert sf.classify_seller_type(
        {}, {"store_name": "Shop", "store_description": "cars"}, 1
    )["seller_type_basis"] == ["storefront"]
    assert sf.classify_seller_type(
        {}, {"store_name": "Shop", "business_hours": {"sat": "9-5"}}, 1
    )["seller_type"] == "trader"
    assert sf.classify_seller_type(
        {}, {"account_type": "dealer"}, 1
    )["seller_type_basis"] == ["account"]
    # Volume beats a declared "individual" (split must not be evadable).
    vol = sf.classify_seller_type(
        {"custom_fields": {"seller_type": "individual"}}, {},
        sf.TRADER_ACTIVE_LISTING_THRESHOLD)
    assert vol == {"seller_type": "trader",
                   "seller_type_basis": ["active_volume"]}
    assert sf.classify_seller_type(
        {}, {}, sf.TRADER_ACTIVE_LISTING_THRESHOLD - 1
    )["seller_type"] == "individual"
    # Verification/trust never classify.
    assert sf.classify_seller_type(
        {}, {"verified": True, "phone_verified": True}, 2
    )["seller_type"] == "individual"


def test_has_real_price_pure():
    assert sf.has_real_price({"price": 500, "custom_fields": {}})
    assert not sf.has_real_price({"price": 1, "custom_fields": {}})
    assert not sf.has_real_price({"price": 0, "custom_fields": {
        "price_mode": "free"}})
    assert not sf.has_real_price({"price": 500, "custom_fields": {
        "price_mode": "on_request"}})
    assert not sf.has_real_price({"price": None, "custom_fields": {}})
    assert sf.has_real_price({"category": "jobs", "price": 0,
                              "custom_fields": {"salary_min": 4000}})
    assert not sf.has_real_price({"category": "jobs", "price": 0,
                                  "custom_fields": {}})
    assert sf.has_real_price({"category": "services", "price": 0,
                              "custom_fields": {"rate": 150}})


def test_parse_seller_filters_validation():
    assert sf.parse_seller_filters() == {}
    assert sf.parse_seller_filters(
        seller_type="Trader", verified_only=True,
        min_trust="established", has_real_price_param=True,
        photo_only=False) == {
        "seller_type": "trader", "verified_only": True,
        "min_trust": "established", "has_real_price": True}
    with pytest.raises(ValueError):
        sf.parse_seller_filters(seller_type="dealer")
    with pytest.raises(ValueError):
        sf.parse_seller_filters(min_trust="gold")


# ------------------------------------------------------- integration
@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["trust_filters_c"]
    monkeypatch.setattr(server, "db", mock)
    # Cacheable/anonymous reads go through db_read; without swapping
    # it they escape to real Mongo (ServerSelectionTimeout).
    monkeypatch.setattr(server, "db_read", mock)
    return mock


NOW = datetime.now(timezone.utc)
OLD = (NOW - timedelta(days=800)).isoformat()


def listing(lid, uid, *, price=5000, images=("https://img.example/x.jpg",),
            cf=None, cc="SA", title=None):
    return {
        "id": lid, "user_id": uid, "country_code": cc,
        "title": title or f"SliceC item {lid}",
        "description": "وصف", "price": price, "currency": "ر.س",
        "currency_code": "SAR", "category": "cars",
        "subcategory": "cars_used", "city": "الرياض",
        "images": list(images), "image_count": len(images),
        "status": "active", "moderation": "approved",
        "created_at": NOW.isoformat(),
        "expires_at": (NOW + timedelta(days=30)).isoformat(),
        "custom_fields": cf or {"seller_type": "individual"},
        "search_blob": f"slicec item {lid}",
    }


async def seed(db):
    if await db.users.count_documents({}):
        return
    await db.users.insert_many([
        # Plain individual, no verification.
        {"id": "ind", "country_code": "SA", "name": "Ind",
         "created_at": NOW.isoformat()},
        # Declared-dealer listing owner (otherwise plain).
        {"id": "decl", "country_code": "SA", "name": "Decl",
         "created_at": NOW.isoformat()},
        # Configured storefront + identity verified + phone verified
        # + old account -> established-or-better trust.
        {"id": "shop", "country_code": "SA", "name": "Shop",
         "store_name": "معرض النور", "store_description": "سيارات",
         "verified": True,
         "identity_expires_at": (NOW + timedelta(days=300)).isoformat(),
         "phone_verified": True, "email_verified": True,
         "created_at": OLD},
        # Identity verified but EXPIRED: verified_only must exclude.
        {"id": "expired", "country_code": "SA", "name": "Expired",
         "verified": True,
         "identity_expires_at": (NOW - timedelta(days=1)).isoformat(),
         "phone_verified": True, "created_at": OLD},
        # High-volume individual-declared seller (10 active SA).
        {"id": "vol", "country_code": "SA", "name": "Vol",
         "created_at": NOW.isoformat()},
        # Foreign trader (EG) — country isolation.
        {"id": "egshop", "country_code": "EG", "name": "EgShop",
         "store_name": "متجر", "store_description": "وصف",
         "created_at": NOW.isoformat()},
    ])
    rows = [
        listing("ind1", "ind"),
        listing("ind-nophoto", "ind", images=()),
        listing("ind-symbolic", "ind", price=1),
        listing("ind-onreq", "ind", cf={"price_mode": "on_request",
                                        "seller_type": "individual"}),
        listing("decl1", "decl", cf={"seller_type": "dealer"}),
        listing("shop1", "shop"),
        listing("exp1", "expired"),
        listing("eg1", "egshop", cc="EG"),
    ]
    rows += [listing(f"vol{i}", "vol") for i in range(10)]
    await db.listings.insert_many(rows)


def _Req(**params):
    # Query string must carry the filters: /listings caches by URL.
    from urllib.parse import urlencode
    from starlette.requests import Request
    return Request({
        "type": "http", "method": "GET", "path": "/api/listings",
        "query_string": urlencode(params).encode(), "headers": [],
        "server": ("test", 80), "scheme": "http",
        "client": ("127.0.0.1", 1234)})


def list_ids(db, **kw):
    async def scenario():
        await seed(db)
        resp = await server.list_listings(
            _Req(**kw), country_code="SA", limit=20, **kw)
        body = json.loads(resp.body) if hasattr(resp, "body") else resp
        return body
    return run(scenario())


def ids(body):
    return {i["id"] for i in body["items"]}


def test_card_payload_seller_type_and_basis(db):
    body = list_ids(db)
    by_id = {i["id"]: i for i in body["items"]}
    assert by_id["ind1"]["seller_type"] == "individual"
    assert by_id["ind1"]["seller_type_basis"] == []
    assert by_id["decl1"]["seller_type"] == "trader"
    assert by_id["decl1"]["seller_type_basis"] == ["declared"]
    assert by_id["shop1"]["seller_type"] == "trader"
    assert "storefront" in by_id["shop1"]["seller_type_basis"]
    assert by_id["vol0"]["seller_type"] == "trader"
    assert by_id["vol0"]["seller_type_basis"] == ["active_volume"]
    # Licence numbers never ride the card payload.
    assert "agent_license" not in json.dumps(body)


def test_seller_type_filter_both_ways_exact_total(db):
    traders = list_ids(db, seller_type="trader")
    assert ids(traders) == {"decl1", "shop1"} | {
        f"vol{i}" for i in range(10)}
    assert traders["total"] == 12
    individuals = list_ids(db, seller_type="individual")
    assert ids(individuals) == {
        "ind1", "ind-nophoto", "ind-symbolic", "ind-onreq", "exp1"}
    assert individuals["total"] == 5


def test_verified_only_expiry_aware(db):
    body = list_ids(db, verified_only=True)
    assert ids(body) == {"shop1"}  # expired identity excluded


def test_min_trust_tier(db):
    # shop: phone+email+identity+age = established; expired drops
    # identity but keeps phone+email+age = contact_verified.
    est = list_ids(db, min_trust="established")
    assert ids(est) == {"shop1"}
    contact = list_ids(db, min_trust="contact_verified")
    assert ids(contact) == {"shop1", "exp1"}
    trusted = list_ids(db, min_trust="trusted")
    assert ids(trusted) == set() and trusted["total"] == 0


def test_has_real_price_and_photo_only(db):
    priced = list_ids(db, has_real_price=True, seller_type="individual")
    assert ids(priced) == {"ind1", "ind-nophoto", "exp1"}
    photos = list_ids(db, photo_only=True, seller_type="individual")
    assert ids(photos) == {"ind1", "ind-symbolic", "ind-onreq", "exp1"}
    both = list_ids(db, has_real_price=True, photo_only=True,
                    verified_only=True)
    assert ids(both) == {"shop1"}


def test_q_search_and_search_endpoint_honour_filters(db):
    async def scenario():
        await seed(db)
        resp = await server.list_listings(
            _Req(q="SliceC", seller_type="trader"),
            country_code="SA", q="SliceC",
            seller_type="trader", limit=20)
        body = json.loads(resp.body) if hasattr(resp, "body") else resp
        assert "ind1" not in ids(body)
        assert "decl1" in ids(body)
        # Standalone /search retired POST90; q-search on
        # list_listings is the live surface and honours filters.
        resp2 = await server.list_listings(
            _Req(q="SliceC", verified_only="true"), q="SliceC",
            country_code="SA", verified_only=True)
        body2 = json.loads(resp2.body) if hasattr(resp2, "body") else resp2
        assert ids(body2) == {"shop1"}
    run(scenario())


def test_bad_enum_422_and_country_isolation(db):
    async def scenario():
        await seed(db)
        with pytest.raises(server.HTTPException) as exc:
            await server.list_listings(
                _Req(), country_code="SA", seller_type="dealer")
        assert exc.value.status_code == 422
        with pytest.raises(server.HTTPException) as exc:
            await server.list_listings(
                _Req(q="x", min_trust="gold"), q="x",
                country_code="SA", min_trust="gold")
        assert exc.value.status_code == 422
        # EG trader never leaks into SA trader results (checked in
        # totals above: eg1 absent), and SA volume does not make an
        # EG listing trader in EG.
        resp = await server.list_listings(
            _Req(seller_type="trader", country_code="EG"),
            country_code="EG", seller_type="trader")
        body = json.loads(resp.body) if hasattr(resp, "body") else resp
        assert ids(body) == {"eg1"}
    run(scenario())


def test_huge_stored_price_is_not_a_real_price_not_a_crash():
    # Legacy/imported rows can carry a huge JSON integer price;
    # float(10**400) raises OverflowError, which must read as "no
    # usable amount" like other malformed amounts, not crash.
    assert sf.has_real_price({"category": "cars", "price": 10 ** 400}) is False
    assert sf.has_real_price({"category": "cars", "price": 5000}) is True
