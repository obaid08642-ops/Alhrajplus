"""Batch flag checks (card-grid N+1 fix).

GET /favorites/check-batch and /hidden-listings/check-batch must
mirror the single /check semantics exactly: own rows only,
favorites unscoped by country (rows carry none), hidden scoped
to the caller's active market, foreign country_code refused.
"""
import asyncio

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import server


def run(coro):
    return asyncio.run(coro)


ME = {"id": "me", "role": "user", "country_code": "SA", "name": "Me"}
OTHER = {"id": "other", "role": "user", "country_code": "SA",
         "name": "Other"}
EG_ME = {"id": "me", "role": "user", "country_code": "EG", "name": "Me"}


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["check_batch"]
    monkeypatch.setattr(server, "db", mock)
    monkeypatch.setattr(server, "db_read", mock)
    return mock


async def seed(db):
    await db.favorites.insert_many([
        {"user_id": "me", "listing_id": "l1"},
        {"user_id": "me", "listing_id": "l3"},
        {"user_id": "other", "listing_id": "l2"},
    ])
    await db.hidden_listings.insert_many([
        {"user_id": "me", "listing_id": "l1", "country_code": "SA"},
        {"user_id": "me", "listing_id": "l2", "country_code": "EG"},
        {"user_id": "other", "listing_id": "l3", "country_code": "SA"},
    ])


def test_favorites_batch_own_rows_only_in_request_order(db):
    async def scenario():
        await seed(db)
        out = await server.check_favorites_batch(
            ids="l3,l2,l1,l3, nope ", user=ME)
        assert out == {"favorited_ids": ["l3", "l1"]}
        out = await server.check_favorites_batch(ids="l1,l2", user=OTHER)
        assert out == {"favorited_ids": ["l2"]}
        # Favorites rows carry no country: same answer from EG,
        # exactly like the single check.
        out = await server.check_favorites_batch(ids="l1", user=EG_ME)
        assert out == {"favorited_ids": ["l1"]}
    run(scenario())


def test_hidden_batch_scoped_to_active_market(db):
    async def scenario():
        await seed(db)
        out = await server.check_hidden_listings_batch(
            ids="l1,l2,l3", user=ME)
        assert out == {"hidden_ids": ["l1"]}  # l2 is an EG row
        out = await server.check_hidden_listings_batch(
            ids="l1,l2", user=EG_ME)
        assert out == {"hidden_ids": ["l2"]}
    run(scenario())


def test_batch_empty_and_oversized_ids(db):
    async def scenario():
        await seed(db)
        assert await server.check_favorites_batch(
            ids=None, user=ME) == {"favorited_ids": []}
        assert await server.check_hidden_listings_batch(
            ids=" , ,", user=ME) == {"hidden_ids": []}
        too_many = ",".join(f"l{i}" for i in range(101))
        with pytest.raises(HTTPException) as e:
            await server.check_favorites_batch(ids=too_many, user=ME)
        assert e.value.status_code == 422
    run(scenario())


def test_batch_foreign_country_code_refused(db):
    async def scenario():
        await seed(db)
        for handler in (server.check_favorites_batch,
                        server.check_hidden_listings_batch):
            with pytest.raises(HTTPException) as e:
                await handler(ids="l1", country_code="EG", user=ME)
            assert e.value.status_code == 409
    run(scenario())
