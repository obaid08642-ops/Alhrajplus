"""Phase 1 slice 1D — server-side taxonomy validation on create/edit.

Accept: stable keys, legacy Arabic values/keys (normalized, never
rejected for being Arabic), system keys, known legacy keys.
Reject: unknown keys (listed), invalid option values, wrong types,
out-of-range numbers, missing required fields, subcategory that does
not exist under the category.
"""
import asyncio
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from taxonomy_validation import validate_custom_fields

CAR_OK = {"brand": "Toyota", "model": "Camry", "year": 2020,
          "transmission": "automatic", "fuel_type": "petrol",
          "condition": "used", "seller_type": "individual"}


def test_accept_stable_keys():
    out, errors = validate_custom_fields(
        "cars", "cars_used", dict(CAR_OK), enforce_required=True)
    assert errors == []
    assert out["transmission"] == "automatic"


def test_accept_and_normalize_legacy_arabic():
    out, errors = validate_custom_fields("cars", "cars_used", {
        "make": "تويوتا", "model": "Camry", "year": "٢٠٢٠",
        "transmission": "أوتوماتيك", "fuel_type": "بنزين",
        "condition": "ممتاز", "seller_type": "فرد",
    }, enforce_required=True)
    assert errors == [], errors
    assert out["brand"] == "Toyota" and "make" not in out
    assert out["year"] == 2020
    assert out["transmission"] == "automatic"
    assert out["condition"] == "excellent"


def test_reject_unknown_key_listed():
    out, errors = validate_custom_fields(
        "cars", "cars_used", {**CAR_OK, "haxx": 1, "zzz": 2},
        enforce_required=True)
    assert any("haxx" in e and "zzz" in e for e in errors)


def test_known_legacy_and_system_keys_preserved():
    out, errors = validate_custom_fields("cars", "cars_used", {
        **CAR_OK, "model_3d_url": "https://x/y.glb", "mileage": "قليل",
    }, enforce_required=True)
    assert errors == []
    assert out["model_3d_url"].endswith(".glb")
    assert out["mileage"] == "قليل"


def test_reject_invalid_option_and_types():
    _, errors = validate_custom_fields(
        "cars", "cars_used", {**CAR_OK, "transmission": "rocket"})
    assert any("transmission" in e for e in errors)
    _, errors = validate_custom_fields(
        "cars", "cars_used", {**CAR_OK, "year": "abc"})
    assert any("year" in e for e in errors)
    _, errors = validate_custom_fields(
        "cars", "cars_used", {**CAR_OK, "year": 1800})
    assert any("year" in e for e in errors)
    _, errors = validate_custom_fields(
        "realestate", "apartment",
        {"deal_type": "rent", "area_m2": 90, "elevator": "ربما"})
    assert any("elevator" in e for e in errors)


def test_boolean_and_multi_normalize():
    out, errors = validate_custom_fields("realestate", "apartment", {
        "deal_type": "للإيجار", "area_m2": "90", "elevator": "نعم",
        "amenities": ["مسبح", "gym"],
    }, enforce_required=True)
    assert errors == [], errors
    assert out["deal_type"] == "rent"
    assert out["area_m2"] == 90
    assert out["elevator"] is True


def test_boolean_unhashable_value_rejected_not_crash():
    # A dict/list boolean (hostile or buggy client) must be a 422-style
    # validation error, not a TypeError from the alias dict lookup.
    for bad in ({"x": 1}, [1]):
        _, errors = validate_custom_fields(
            "realestate", "apartment",
            {"deal_type": "rent", "area_m2": 90, "elevator": bad})
        assert any("elevator" in e for e in errors), (bad, errors)


def test_required_enforced_on_create_not_edit():
    _, errors = validate_custom_fields(
        "cars", "cars_used", {"brand": "Toyota"}, enforce_required=True)
    assert any("model" in e for e in errors)
    assert any("seller_type" in e for e in errors)
    _, errors_edit = validate_custom_fields(
        "cars", "cars_used", {"brand": "Toyota"}, edit=True)
    assert errors_edit == []


def test_edit_keeps_stored_legacy_value_with_dead_alias():
    # vaccinated=غير معروف was stored by legacy clients; its alias target
    # "unknown" cannot live in a boolean field. Edit must not trap the
    # seller; create rejects it.
    out, errors = validate_custom_fields(
        "livestock", "sheep_goats", {"vaccinated": "غير معروف"}, edit=True)
    assert errors == []
    assert out["vaccinated"] == "غير معروف"
    _, errors_create = validate_custom_fields(
        "livestock", "sheep_goats", {"vaccinated": "غير معروف"})
    assert any("vaccinated" in e for e in errors_create)


def test_auctions_required_exempt_but_values_validated():
    out, errors = validate_custom_fields(
        "auctions", "antiques",
        {"auction_duration": "7 أيام", "bid_increment": 50,
         "end_time": "2030-01-01T00:00:00+00:00"},
        enforce_required=True)
    assert errors == [], errors
    assert out["auction_duration"] == "7_days"


# --- server-level create/edit -------------------------------------------
class _InsertOnlyListings:
    def __init__(self):
        self.inserted = []

    async def insert_one(self, doc):
        self.inserted.append(dict(doc))


class _CreateDb:
    def __init__(self):
        self.listings = _InsertOnlyListings()


def _body(**overrides):
    from server import ListingIn
    data = {
        "title": "تويوتا كامري للبيع",
        "description": "سيارة نظيفة بحالة ممتازة وصيانة دورية.",
        "category": "cars", "subcategory": "cars_used",
        "city": "الرياض", "country_code": "SA", "currency": "SAR",
        "show_phone": False,
        # Batch4: vehicle offers must answer the defect question.
        "defects_declaration": {"status": "none_declared",
                                "items": []},
        "custom_fields": {
            "make": "تويوتا", "model": "Camry", "year": 2020,
            "transmission": "أوتوماتيك", "fuel_type": "بنزين",
            "condition": "ممتاز", "seller_type": "فرد"},
    }
    data.update(overrides)
    return ListingIn(**data)


@pytest.fixture()
def create_db(monkeypatch):
    import server
    fake = _CreateDb()
    monkeypatch.setattr(server, "db", fake)
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    monkeypatch.setattr(server.asyncio, "ensure_future",
                        lambda coro: coro.close())
    monkeypatch.setattr(server.asyncio, "create_task",
                        lambda coro: coro.close())
    return fake


def test_create_normalizes_legacy_arabic(create_db):
    import server
    created = asyncio.run(server.create_listing(
        _body(), {"id": "u1", "country_code": "SA", "role": "user"}))
    cf = created["custom_fields"]
    assert cf["brand"] == "Toyota" and "make" not in cf
    assert cf["transmission"] == "automatic"
    assert cf["condition"] == "excellent"


def test_create_rejects_bad_subcategory_and_unknown_field(create_db):
    import server
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as exc:
        asyncio.run(server.create_listing(
            _body(subcategory="cats"),
            {"id": "u1", "country_code": "SA", "role": "user"}))
    assert exc.value.status_code == 422
    with pytest.raises(HTTPException) as exc2:
        asyncio.run(server.create_listing(
            _body(custom_fields={**_body().custom_fields, "haxx": 1}),
            {"id": "u1", "country_code": "SA", "role": "user"}))
    assert exc2.value.status_code == 422
    assert "haxx" in str(exc2.value.detail)


def test_create_legacy_category_pair_still_works(create_db):
    import server
    created = asyncio.run(server.create_listing(_body(
        category="realestate", subcategory="apt_rent",
        custom_fields={"area_m2": 90, "rooms": 3}),
        {"id": "u1", "country_code": "SA", "role": "user"}))
    assert created["subcategory"] == "apartment"
    assert created["custom_fields"]["deal_type"] == "rent"


def test_huge_int_number_field_is_validation_error_not_crash():
    # math.isfinite(10**400) raises OverflowError; a huge JSON integer
    # in a number custom_field must surface as a 422 validation error,
    # never an uncaught crash (500).
    out, errors = validate_custom_fields(
        "cars", "cars_used", {"year": 10 ** 400})
    assert errors and "year" in errors[0]
    assert "year" not in out
    # Normal / non-finite behaviour unchanged.
    out, errors = validate_custom_fields(
        "cars", "cars_used", {"year": 2020})
    assert errors == [] and out["year"] == 2020
    _, errors = validate_custom_fields(
        "cars", "cars_used", {"year": float("inf")})
    assert errors
