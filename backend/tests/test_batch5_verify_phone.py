"""Batch 5, feature 4: public verify-by-phone returns coarse status only."""
import asyncio

import pytest
from fastapi import HTTPException

import server


class _Users:
    def __init__(self, user):
        self.user = user

    async def find_one(self, flt, proj=None):
        if not self.user:
            return None
        wanted = set((flt.get("phone_full") or {}).get("$in") or [])
        return dict(self.user) if self.user.get("phone_full") in wanted else None


class _Listings:
    async def count_documents(self, flt):
        return 3


class _DB:
    def __init__(self, user):
        self.users = _Users(user)
        self.listings = _Listings()


USER = {"id": "u1", "phone_full": "+966512345678", "phone_verified": True,
        "verified": False, "trust_score": 72, "created_at": "2023-05-01T10:00:00+00:00",
        "country_code": "SA", "email": "secret@example.com", "name": "Secret Name"}


def _call(db, phone, cc=None):
    previous = server.db
    server.db = db
    try:
        return asyncio.run(server.verify_seller_by_phone(phone, cc))
    finally:
        server.db = previous


def test_verified_seller_found_with_coarse_fields_only():
    result = _call(_DB(USER), "0512345678", "SA")
    assert result["found"] is True
    assert result["phone_verified"] is True
    assert result["member_since"] == "2023"
    assert result["active_listings"] == 3
    # privacy: nothing identifying leaks
    for leaked in ("email", "name", "id", "phone_full", "phone"):
        assert leaked not in result


def test_international_format_matches():
    result = _call(_DB(USER), "+966 512 345 678")
    assert result["found"] is True


def test_unknown_number_uniform_not_found():
    result = _call(_DB(USER), "+971500000000")
    assert result == {"found": False}


def test_no_user_at_all():
    result = _call(_DB(None), "0512345678", "SA")
    assert result == {"found": False}


def test_garbage_number_422():
    with pytest.raises(HTTPException) as exc:
        _call(_DB(USER), "123")
    assert exc.value.status_code == 422
