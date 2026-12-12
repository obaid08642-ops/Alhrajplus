"""Phase1 feature audit: per-listing offers owner surface.

Expired/paused/sold listings are not public, but their offers are
still the owner's to review. Foreign-country / non-owner stays 403.
"""
import asyncio

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import server

SELLER = {"id": "seller1", "country_code": "SA", "role": "user"}
OTHER = {"id": "other1", "country_code": "SA", "role": "user"}
EGYPTIAN = {"id": "eg1", "country_code": "EG", "role": "user"}


def run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["phase1_audit"]
    monkeypatch.setattr(server, "db", mock)
    return mock


@pytest.mark.parametrize("status", ["active", "expired", "paused", "sold"])
def test_owner_offers_any_listing_status(db, status):
    run(db.listings.insert_one({
        "id": "lst1", "user_id": "seller1", "country_code": "SA",
        "status": status, "moderation": "approved"}))
    run(db.listing_offers.insert_one({
        "id": "off1", "listing_id": "lst1", "seller_id": "seller1",
        "buyer_id": "buyer1", "amount": 900, "status": "pending",
        "updated_at": "2026-12-12T00:00:00+00:00"}))
    rows = run(server.list_listing_offers("lst1", user=dict(SELLER)))
    assert [r["id"] for r in rows] == ["off1"]


def test_offers_non_owner_and_foreign_country_refused(db):
    run(db.listings.insert_one({
        "id": "lst1", "user_id": "seller1", "country_code": "SA",
        "status": "expired", "moderation": "approved"}))
    for user in (OTHER, EGYPTIAN):
        with pytest.raises(HTTPException) as exc:
            run(server.list_listing_offers("lst1", user=dict(user)))
        assert exc.value.status_code in (403, 409)
