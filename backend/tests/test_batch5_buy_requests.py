"""Batch 5 completion: buy-request respond flow (matches were never written)."""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

import server


class _Coll:
    def __init__(self, docs=None):
        self.docs = {d["id"]: dict(d) for d in (docs or [])}
        self.inserted = []

    async def find_one(self, flt, proj=None):
        for doc in self.docs.values():
            if all(doc.get(k) == v for k, v in flt.items()):
                return dict(doc)
        return None

    async def insert_one(self, doc):
        self.inserted.append(dict(doc))
        self.docs[doc["id"]] = dict(doc)


class _DB:
    def __init__(self, req=None, listings=None):
        self.buy_requests = _Coll([req] if req else [])
        self.buy_request_matches = _Coll()
        self.listings = _Coll(listings or [])
        self.blocks = _Coll()  # round 8: respond checks blocks


def _future():
    return (datetime.now(timezone.utc) + timedelta(days=5)).isoformat()


def _past():
    return (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()


REQ = {"id": "r1", "user_id": "buyer1", "title": "أبحث عن آيفون", "status": "open", "country_code": "SA", "expires_at": _future()}


def _call(db, rid, body, user, monkeypatch):
    notes = []

    async def fake_notify(*args, **kwargs):
        notes.append(args)

    monkeypatch.setattr(server, "_send_user_notification", fake_notify)
    previous = server.db
    server.db = db
    try:
        result = asyncio.run(server.respond_buy_request(rid, body, user))
        return result, notes
    finally:
        server.db = previous


def test_seller_responds_and_requester_is_notified(monkeypatch):
    db = _DB(REQ)
    body = server.BuyRequestRespondIn(message="عندي الجهاز بحالة ممتازة")
    result, notes = _call(db, "r1", body, {"id": "seller1", "role": "user"}, monkeypatch)
    assert result["request_id"] == "r1"
    assert result["responder_id"] == "seller1"
    assert len(db.buy_request_matches.inserted) == 1
    assert notes and notes[0][0] == "buyer1"


def test_own_request_rejected(monkeypatch):
    db = _DB(REQ)
    body = server.BuyRequestRespondIn(message="hi")
    with pytest.raises(HTTPException) as exc:
        _call(db, "r1", body, {"id": "buyer1", "role": "user"}, monkeypatch)
    assert exc.value.status_code == 400


def test_expired_request_conflicts(monkeypatch):
    db = _DB({**REQ, "expires_at": _past()})
    body = server.BuyRequestRespondIn(message="hi")
    with pytest.raises(HTTPException) as exc:
        _call(db, "r1", body, {"id": "seller1", "role": "user"}, monkeypatch)
    assert exc.value.status_code == 409


def test_offering_someone_elses_listing_forbidden(monkeypatch):
    db = _DB(REQ, listings=[{"id": "l9", "user_id": "other", "title": "x", "status": "active", "moderation": "approved", "country_code": "SA"}])
    body = server.BuyRequestRespondIn(message="hi", listing_id="l9")
    with pytest.raises(HTTPException) as exc:
        _call(db, "r1", body, {"id": "seller1", "role": "user"}, monkeypatch)
    assert exc.value.status_code == 403


def test_duplicate_response_conflicts(monkeypatch):
    db = _DB(REQ)
    db.buy_request_matches.docs["m1"] = {"id": "m1", "request_id": "r1", "responder_id": "seller1", "listing_id": None}
    body = server.BuyRequestRespondIn(message="again")
    with pytest.raises(HTTPException) as exc:
        _call(db, "r1", body, {"id": "seller1", "role": "user"}, monkeypatch)
    assert exc.value.status_code == 409
