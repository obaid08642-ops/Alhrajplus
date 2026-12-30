"""U-005 unified store hours (legacy backend mirror of workers
groupa.mjs normalizeBusinessHours)."""
import asyncio

import pytest
from fastapi import HTTPException

import server
from test_phase4_4w_backend import _DB, USER, run


def test_normalize_strict_week_closed_overnight_note():
    ok, value = server._normalize_business_hours({
        "sat": {"open": "09:00", "close": "22:00"},
        "fri": {"closed": True, "open": "09:00", "close": "22:00"},
        "thu": {"open": "18:00", "close": "02:00"},
        "text": "  يوميًا  ",
    }, strict=True)
    assert ok
    assert value["sat"] == {"closed": False, "open": "09:00", "close": "22:00"}
    assert value["fri"] == {"closed": True}
    assert value["thu"]["close"] == "02:00"
    assert value["note"] == "يوميًا"


@pytest.mark.parametrize("bad", [
    {"holiday": {"open": "09:00", "close": "22:00"}},
    {"sat": {"open": "09:00"}},
    {"sat": {"open": "09:00", "close": "09:00"}},
    {"sat": {"open": "24:00", "close": "22:00"}},
    {"sat": {"open": "9:00", "close": "22:00"}},
    {"sat": {}},
    {"sat": {"open": "09:00", "close": "22:00", "phone": "0100"}},
    {"note": "call 01001234567"},
    {"sat": "9-5"},
    "always",
    42,
])
def test_normalize_strict_rejects(bad):
    assert server._normalize_business_hours(bad, strict=True)[0] is False


def test_normalize_lenient_salvages_and_masks():
    ok, value = server._normalize_business_hours({
        "text": "call 01001234567",
        "sat": {"open": "09:00", "close": "22:00"},
        "sun": {"open": "99:99", "close": "x"},
    })
    assert ok
    assert value["sat"] == {"closed": False, "open": "09:00", "close": "22:00"}
    assert "sun" not in value
    assert "01001234567" not in value["note"]
    assert server._normalize_business_hours(None) == (True, None)
    assert server._normalize_business_hours({}) == (True, None)


def test_update_storefront_hours_round_trip_and_422(monkeypatch):
    fake = _DB(users=[dict(USER)])
    monkeypatch.setattr(server, "db", fake)
    res = run(server.update_my_storefront(
        server.StorefrontUpdateIn(business_hours={
            "sat": {"open": "09:00", "close": "22:00"},
            "fri": {"closed": True},
        }), dict(USER)))
    assert res["business_hours"]["sat"]["open"] == "09:00"
    assert res["business_hours"]["fri"] == {"closed": True}
    with pytest.raises(HTTPException) as e:
        run(server.update_my_storefront(
            server.StorefrontUpdateIn(business_hours={
                "sat": {"open": "09:00"}}), dict(USER)))
    assert e.value.status_code == 422
    # Rejected write left stored hours untouched.
    assert fake.users.docs[0]["business_hours"]["sat"]["open"] == "09:00"
