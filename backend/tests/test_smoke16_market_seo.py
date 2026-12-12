"""Smoke16-C regressions: cars summary/null/documents/media,
listing-draft media shape, IndexNow peek/$setOnInsert, rate buckets,
locations shape guard, banned targeted lookup helpers."""
import asyncio

import pytest

import car_files as cf
import listing_drafts as drafts
import seo_submitter as idx
from locations import _public_node


def run(coro):
    return asyncio.run(coro)


def test_car_partial_null_required_rejected():
    with pytest.raises(cf.CarFileError):
        cf.sanitize_car({"brand": None}, partial=True)
    with pytest.raises(cf.CarFileError):
        cf.sanitize_car({"year": ""}, partial=True)
    assert cf.sanitize_car({"color": "red"}, partial=True) == {
        "color": "red"}


def test_car_documents_clear_one_key_merge_shape():
    out = cf.sanitize_car(
        {"documents": {"insurance": None,
                       "registration": {"expiry": "2099-01-01"}}},
        partial=True)
    assert out["documents"]["insurance"] == {"expiry": None}
    assert out["documents"]["registration"]["expiry"] == "2099-01-01"
    with pytest.raises(cf.CarFileError):
        cf.sanitize_car({"documents": "x"}, partial=True)


def test_car_summary_view_strips_private_and_malformed():
    car = {"id": "c1", "brand": "Toyota", "model": "Camry",
           "year": 2022, "plate": "ABC", "vin": "VIN",
           "records": [{"id": "r1", "kind": "service",
                        "date": "2026-01-01",
                        "receipt_url": "https://e.com/r.jpg"},
                       "junk"],
           "documents": "malformed",
           "share": {"enabled": True, "token": "secret"}}
    view = cf.summary_view(car)
    assert "plate" not in view and "vin" not in view
    assert "records" not in view and view["records_count"] == 1
    assert view["share"] == {"enabled": True}
    assert cf.car_media(car)["images"] == ["https://e.com/r.jpg"]


def test_draft_media_shape_safe():
    media = drafts.draft_media({
        "images": "https://e.com/one.jpg",
        "videos": [123, None, "https://e.com/v.mp4"],
        "custom_fields": "malformed"})
    assert media == {"images": ["https://e.com/one.jpg"],
                     "videos": ["https://e.com/v.mp4"],
                     "models": []}
    assert drafts.draft_media(None) == {
        "images": [], "videos": [], "models": []}


class _SystemColl:
    def __init__(self):
        self.doc = None
        self.updates = []

    async def find_one(self, query):
        return dict(self.doc) if self.doc else None

    async def update_one(self, query, update, upsert=False):
        self.updates.append(update)
        if self.doc is None and upsert:
            self.doc = {"_id": "indexnow_key",
                        **update.get("$setOnInsert", {}),
                        **update.get("$set", {})}
        elif "$set" in update:
            self.doc.update(update["$set"])


class _Db:
    def __init__(self):
        self.system = _SystemColl()


def test_indexnow_peek_never_writes_and_set_on_insert():
    db = _Db()
    assert run(idx.peek_indexnow_key(db)) is None
    assert db.system.doc is None and db.system.updates == []
    key = run(idx.get_or_create_indexnow_key(db))
    assert key and db.system.doc["key"] == key
    assert "$setOnInsert" in db.system.updates[0]
    assert run(idx.get_or_create_indexnow_key(db)) == key


def test_locations_public_node_shape_guard():
    node = {"_id": "x", "country": "SA", "level": "city",
            "names": "malformed", "aliases": "abc",
            "path_ids": "x", "population": "many",
            "name_ar": "مدينة", "name_en": "City"}
    out = _public_node(node, "ar")
    assert out["aliases"] == [] and out["path_ids"] == []
    assert out["population"] == 0 and out["name"] == "مدينة"


def test_rate_buckets_cover_seo_public_private():
    import server
    assert server._rl_kind("/llms-full.txt", "GET") == "seo_page"
    assert server._rl_kind("/robots.txt", "GET") == "seo_page"
    assert server._rl_kind("/abcdef0123.txt", "GET") == "seo_page"
    assert server._rl_kind("/api/users/me/cars", "GET") == "private_read"
    assert server._rl_kind(
        "/api/users/me/search-event", "POST") == "private_write"
    assert server._rl_kind(
        "/api/users/me/listing-drafts", "POST") == "private_write"
    assert server._rl_kind("/api/search/suggest", "GET") == "public_read"
    assert server._rl_kind("/api/sellers/x/listings", "GET") == "public_read"
    assert server._rl_kind("/guides/car-inspection", "GET") == "seo_page"
