"""search_blob reindex script tests (fake db, no Mongo).

Covers the safety contract: dry-run writes nothing, --apply batches
bulk writes, a second run is a no-op (idempotent), missing vs stale
blobs are counted separately, and --apply refuses implicit DB config.
"""
import asyncio
import copy

import pytest

import reindex_search_blob as rx
from search_engine import apply_search_index, build_search_blob


class FakeCursor:
    def __init__(self, docs):
        self._docs = docs
        self.sort_args = None
        self.batch = None

    def sort(self, key, direction):
        self.sort_args = (key, direction)
        self._docs = sorted(self._docs, key=lambda d: str(d.get(key) if isinstance(d, dict) else d))
        return self

    def batch_size(self, size):
        self.batch = size
        return self

    def __aiter__(self):
        self._iter = iter(self._docs)
        return self

    async def __anext__(self):
        try:
            return next(self._iter)
        except StopIteration:
            raise StopAsyncIteration


class FakeResult:
    def __init__(self, matched, modified):
        self.matched_count = matched
        self.modified_count = modified


class FakeCollection:
    """Motor-shaped listings collection over plain dicts.

    bulk_write receives (filter, update) tuples via the injected
    update_one factory, so no pymongo internals are touched.
    """

    def __init__(self, docs):
        self.docs = docs
        self.bulk_calls = []
        self.last_projection = None
        self.last_cursor = None

    def find(self, filter_doc, projection=None):
        assert filter_doc == {}
        self.last_projection = projection
        self.last_cursor = FakeCursor(
            [copy.deepcopy(d) for d in self.docs])
        return self.last_cursor

    async def bulk_write(self, ops, ordered=True):
        self.bulk_calls.append(list(ops))
        matched = modified = 0
        for filter_doc, update_doc in ops:
            for doc in self.docs:
                if isinstance(doc, dict) and doc.get("_id") == filter_doc["_id"]:
                    matched += 1
                    fields = update_doc["$set"]
                    if any(doc.get(k) != v for k, v in fields.items()):
                        doc.update(copy.deepcopy(fields))
                        modified += 1
        return FakeResult(matched, modified)


class FakeDb:
    def __init__(self, docs):
        self.listings = FakeCollection(docs)


def fake_update_one(filter_doc, update_doc):
    return (filter_doc, update_doc)


def run(db, **kwargs):
    kwargs.setdefault("update_one", fake_update_one)
    return asyncio.run(rx.reindex_listings(db, **kwargs))


def sample_docs():
    fresh = {"_id": 1, "title": "كامري 2020", "category": "cars",
             "subcategory": "cars_used", "city": "الرياض"}
    apply_search_index(fresh)
    return [
        fresh,  # unchanged
        {"_id": 2, "title": "موتوسيكل للبيع", "category": "cars",
         "subcategory": "motorcycles"},  # missing blob
        {"_id": 3, "title": "شقة للإيجار", "category": "realestate",
         "subcategory": "apartment",
         "search_blob": "نص قديم قبل الترحيل"},  # stale blob
        {"_id": 4},  # nothing searchable, no blob: left alone
        {"title": "بلا معرف", "category": "cars",
         "subcategory": "cars_used"},  # no _id: skipped on apply
    ]


def test_dry_run_counts_and_writes_nothing():
    docs = sample_docs()
    before = copy.deepcopy(docs)
    db = FakeDb(docs)
    report = run(db)  # dry-run is the default
    assert report["apply"] is False
    assert report["scanned"] == 5
    assert report["unchanged"] == 2
    assert report["missing_blob"] == 2  # _id 2 + the no-_id doc
    assert report["stale_blob"] == 1
    assert report["would_update"] == 3
    assert report["updated"] == 0 and report["batches"] == 0
    assert db.listings.bulk_calls == []
    assert docs == before  # zero writes


def test_apply_batches_and_is_idempotent():
    docs = sample_docs()
    db = FakeDb(docs)
    report = run(db, apply=True, batch_size=1)
    assert report["would_update"] == 3
    assert report["skipped_no_id"] == 1
    assert report["updated"] == 2 and report["matched"] == 2
    assert report["batches"] == 2  # batch_size=1 -> one op per flush
    assert all(len(ops) == 1 for ops in db.listings.bulk_calls)
    # Recomputed with the real builder incl. taxonomy synonyms:
    # دباب (Gulf) must find the موتوسيكل listing after reindex.
    moto = next(d for d in docs if d["_id"] == 2)
    assert moto["search_blob"] == build_search_blob(moto)
    assert "دباب" in moto["search_blob"]
    assert "دباب" in moto["search_tokens"]
    assert "دب" in moto["search_prefixes"]
    stale = next(d for d in docs if d["_id"] == 3)
    assert "قديم" not in stale["search_blob"]
    # Second run: everything writable is now unchanged (no-op).
    again = run(db, apply=True, batch_size=1)
    assert again["unchanged"] == 4
    assert again["would_update"] == 1  # only the un-writable no-_id doc
    assert again["updated"] == 0 and again["batches"] == 0


def test_limit_caps_scan_and_projection_is_minimal():
    db = FakeDb(sample_docs())
    report = run(db, apply=True, limit=2)
    assert report["scanned"] == 2
    assert report["updated"] == 1  # only _id 2 within the canary
    assert db.listings.last_cursor.sort_args == ("_id", 1)
    assert set(db.listings.last_projection) == {
        "_id", "title", "description", "category", "subcategory",
        "city", "district", "region", "location_path",
        "custom_fields", "search_blob", "search_tokens",
        "search_prefixes", "listing_mode", "barter", "short_video"}


def test_invalid_batch_or_limit_rejected():
    db = FakeDb([])
    with pytest.raises(ValueError):
        run(db, batch_size=0)
    with pytest.raises(ValueError):
        run(db, limit=0)


def test_apply_requires_explicit_db_config(monkeypatch):
    with pytest.raises(ValueError):
        rx.resolve_config(True, {})
    with pytest.raises(ValueError):
        rx.resolve_config(True, {"MONGO_URL": "mongodb://x"})
    assert rx.resolve_config(
        True, {"MONGO_URL": "mongodb://x", "DB_NAME": "prod"}) == (
            "mongodb://x", "prod")
    # Dry-run may use the migrate_taxonomy defaults (counts only).
    assert rx.resolve_config(False, {}) == (
        "mongodb://localhost:27017", "haraj_plus_db")
    # CLI refuses --apply without env config before connecting.
    monkeypatch.delenv("MONGO_URL", raising=False)
    monkeypatch.delenv("DB_NAME", raising=False)
    with pytest.raises(SystemExit) as excinfo:
        rx.main(["--apply"])
    assert excinfo.value.code == 2


def test_default_update_one_is_pymongo():
    from pymongo import UpdateOne
    op = rx._default_update_one({"_id": 1},
                                {"$set": {"search_blob": "x"}})
    assert isinstance(op, UpdateOne)


def test_malformed_rows_are_skipped_not_fatal(monkeypatch):
    # A corrupt stored row (non-dict) and a row the blob builder
    # rejects are counted and skipped; later listings still reindex.
    docs = [{"_id": 1, "title": "كامري", "category": "cars",
             "subcategory": "cars_used"},
            "corrupt-row",
            {"_id": 2, "title": "شقة", "category": "realestate",
             "subcategory": "apartment"}]
    real_builder = rx.build_search_blob

    def flaky_builder(doc):
        if doc.get("_id") == 2:
            raise ValueError("malformed stored fields")
        return real_builder(doc)

    db = FakeDb(docs)
    report = run(db, apply=True, blob_builder=flaky_builder)
    assert report["scanned"] == 3
    assert report["skipped_malformed"] == 2
    assert report["updated"] == 1 and report["matched"] == 1
    assert docs[0]["search_blob"] == real_builder(docs[0])


def test_malformed_batch_limit_and_config_are_value_errors():
    db = FakeDb([])
    for kwargs in ({"batch_size": "500"}, {"batch_size": None},
                   {"batch_size": True}, {"limit": "2"},
                   {"limit": 1.5}):
        with pytest.raises(ValueError):
            run(db, **kwargs)
    # Non-string env values are unset: --apply refuses, never crashes
    # and never falls back to a default database.
    with pytest.raises(ValueError):
        rx.resolve_config(True, {"MONGO_URL": 123, "DB_NAME": "prod"})
    with pytest.raises(ValueError):
        rx.resolve_config(True, {"MONGO_URL": ["mongodb://x"],
                                 "DB_NAME": "prod"})
    with pytest.raises(ValueError):
        rx.resolve_config(True, [])
    assert rx.resolve_config(False, {"MONGO_URL": 123}) == (
        "mongodb://localhost:27017", "haraj_plus_db")


def test_malformed_bulk_counts_do_not_crash_report(monkeypatch):
    docs = [{"_id": 1, "title": "كامري", "category": "cars",
             "subcategory": "cars_used"}]
    db = FakeDb(docs)
    monkeypatch.setattr(
        db.listings, "bulk_write",
        lambda ops, ordered=True: _malformed_result())
    report = run(db, apply=True)
    assert report["batches"] == 1
    assert report["matched"] == 0 and report["updated"] == 0


async def _malformed_result():
    return FakeResult("x", None)
