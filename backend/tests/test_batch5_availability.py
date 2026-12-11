"""Batch 5, feature 1: availability heartbeat.

The seller-facing confirm endpoint must stamp availability_confirmed_at
only for the owner (or an admin), only on active listings, and must 404
for unknown listings.
"""
import asyncio

import pytest
from fastapi import HTTPException

import server


class _Listings:
    def __init__(self, doc):
        self.doc = doc
        self.updates = []

    async def find_one(self, flt, proj=None):
        if self.doc and flt.get("id") == self.doc["id"]:
            return dict(self.doc)
        return None

    async def update_one(self, flt, upd):
        self.updates.append((flt, upd))
        self.doc.update(upd.get("$set") or {})
        for key in upd.get("$unset") or {}:
            self.doc.pop(key, None)

        class _Result:
            matched_count = 1
            modified_count = 1
        return _Result()


class _DB:
    def __init__(self, doc):
        self.listings = _Listings(doc)


def _run(doc, user):
    previous = server.db
    fake = _DB(doc)
    server.db = fake
    try:
        result = asyncio.run(server.confirm_listing_availability(doc["id"] if doc else "missing", user))
        return result, fake
    finally:
        server.db = previous


def test_owner_confirms_active_listing(monkeypatch):
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    doc = {"id": "l1", "user_id": "u1", "status": "active"}
    result, fake = _run(doc, {"id": "u1", "role": "user"})
    assert result["ok"] is True
    assert result["availability_confirmed_at"]
    assert fake.listings.doc["availability_confirmed_at"] == result["availability_confirmed_at"]


def test_non_owner_is_forbidden(monkeypatch):
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    doc = {"id": "l1", "user_id": "u1", "status": "active"}
    with pytest.raises(HTTPException) as exc:
        _run(doc, {"id": "u2", "role": "user"})
    assert exc.value.status_code == 403


def test_admin_may_confirm(monkeypatch):
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    doc = {"id": "l1", "user_id": "u1", "status": "active"}
    result, _fake = _run(doc, {"id": "root", "role": "admin"})
    assert result["ok"] is True


def test_inactive_listing_conflicts(monkeypatch):
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    doc = {"id": "l1", "user_id": "u1", "status": "sold"}
    with pytest.raises(HTTPException) as exc:
        _run(doc, {"id": "u1", "role": "user"})
    assert exc.value.status_code == 409


def test_missing_listing_404(monkeypatch):
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    previous = server.db
    server.db = _DB(None)
    try:
        with pytest.raises(HTTPException) as exc:
            asyncio.run(server.confirm_listing_availability("nope", {"id": "u1", "role": "user"}))
        assert exc.value.status_code == 404
    finally:
        server.db = previous
