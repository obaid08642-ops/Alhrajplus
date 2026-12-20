"""reconcile() must survive poisoned stored counters.

A legacy/imported listing row with favorites=inf or
comment_count=nan/garbage used to crash int() (OverflowError /
ValueError) and abort the whole reconcile batch, so no counter
was ever repaired. Unreadable stored values must simply mismatch
the recomputed count and be patched to truth.
"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")

import counter_batch as cb  # noqa: E402


class _Cursor:
    def __init__(self, rows):
        self._rows = rows

    def limit(self, _n):
        return self

    async def to_list(self, length=None):
        return self._rows


class _Coll:
    def __init__(self, rows=None, counts=None):
        self._rows = rows or []
        self._counts = counts or {}
        self.updates = []

    def find(self, *_a):
        return _Cursor(self._rows)

    async def count_documents(self, query):
        return self._counts.get(query.get("listing_id"), 0)

    async def update_one(self, filt, doc):
        self.updates.append((filt, doc))


class _DB:
    pass


def test_reconcile_patches_unreadable_stored_counters_not_crash():
    async def go():
        db = _DB()
        db.listings = _Coll([
            {"id": "L1", "favorites": float("inf"),
             "comment_count": float("nan")},
            {"id": "L2", "favorites": "garbage",
             "comment_count": None},
            {"id": "L3", "favorites": 2, "comment_count": 1},
        ])
        db.favorites = _Coll(counts={"L1": 3, "L2": 0, "L3": 2})
        db.listing_comments = _Coll(
            counts={"L1": 1, "L2": 0, "L3": 1})
        out = await cb.reconcile(db)
        assert out == {"checked": 3, "favorites": 2,
                       "comment_count": 2}
        patches = {f["id"]: d["$set"]
                   for f, d in db.listings.updates}
        assert patches["L1"] == {"favorites": 3,
                                  "comment_count": 1}
        assert patches["L2"] == {"favorites": 0,
                                  "comment_count": 0}
        assert "L3" not in patches  # normal row untouched

    asyncio.run(go())


def test_from_env_malformed_counter_config_falls_back_not_crash(monkeypatch):
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("COUNTER_BATCH_MS", "abc")
    monkeypatch.setenv("COUNTER_BATCH_MAX_DISTINCT", "1.5")
    monkeypatch.setenv("COUNTER_BATCH_MAX_EVENTS", "")
    b = cb.CounterBatcher.from_env(None)
    assert (b.flush_ms, b.max_distinct, b.max_events) == (1000, 500, 5000)
    monkeypatch.setenv("COUNTER_BATCH_MS", "999999999999999999999")
    monkeypatch.setenv("COUNTER_BATCH_MAX_DISTINCT", "-5")
    monkeypatch.setenv("COUNTER_BATCH_MAX_EVENTS", "250")
    b = cb.CounterBatcher.from_env(None)
    assert (b.flush_ms, b.max_distinct, b.max_events) == (60_000, 10, 250)
