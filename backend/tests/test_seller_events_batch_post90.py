"""POST90 2أ-3: seller_events batched writer (pure/mock, no Mongo).

Covers: coalesce+dedupe, size/time flush triggers, bounded
drop-oldest-bulk, failure requeue/attempt cap, partial
BulkWriteError (duplicate-key = already landed), insert_many
fallback, TTL/index specs, shutdown flush, stats, env config.
"""
import asyncio
import sys
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import seller_events_batch as seb  # noqa: E402


def run(coro):
    return asyncio.run(coro)


class FakeColl:
    def __init__(self, fail_times=0, bulk_error=None):
        self.bulk_calls = []
        self.index_calls = []
        self.fail_times = fail_times
        self.bulk_error = bulk_error

    async def bulk_write(self, ops, ordered=False):
        assert ordered is False
        docs = [op._doc for op in ops]
        self.bulk_calls.append(docs)
        if self.fail_times > 0:
            self.fail_times -= 1
            raise RuntimeError("mongo down")
        if self.bulk_error is not None:
            err, self.bulk_error = self.bulk_error, None
            raise err
        return SimpleNamespace(inserted_count=len(docs))

    async def create_index(self, keys, **kwargs):
        self.index_calls.append((keys, kwargs))
        return kwargs.get("name")


class InsertManyOnlyColl:
    def __init__(self):
        self.calls = []

    async def insert_many(self, docs, ordered=False):
        self.calls.append(docs)
        return SimpleNamespace(
            inserted_ids=[d["_id"] for d in docs])


def make(coll=None, **kw):
    coll = coll or FakeColl()
    kw.setdefault("flush_ms", 60000)  # timer never fires in tests
    return seb.SellerEventBatcher(
        SimpleNamespace(seller_events=coll), **kw), coll


def test_enqueue_flush_one_bulk_write_doc_schema():
    async def main():
        b, coll = make()
        assert b.enqueue("s1", "l1", "views", "eg") is True
        assert coll.bulk_calls == []  # nothing on request path
        out = await b.flush()
        assert out == {"ops": 1, "events": 1, "inserted": 1,
                       "dupes": 0, "dropped": 0, "error": False}
        assert len(coll.bulk_calls) == 1
        doc = coll.bulk_calls[0][0]
        assert doc["_id"] == doc["id"]
        assert doc["seller_id"] == "s1"
        assert doc["listing_id"] == "l1"
        assert doc["kind"] == "views"
        assert doc["country_code"] == "EG"
        assert doc["count"] == 1
        assert isinstance(doc["created_at"], str)
        assert isinstance(doc["created_at_dt"], datetime)
        assert doc["created_at_dt"].tzinfo is not None
        assert await b.flush() == {"ops": 0, "events": 0,
                                   "inserted": 0, "dupes": 0,
                                   "dropped": 0, "error": False}
        await b.stop()
    run(main())


def test_coalesce_identical_but_not_different():
    async def main():
        b, coll = make()
        for _ in range(3):
            assert b.enqueue("s1", "l1", "impressions", "EG",
                             created_at="2026-12-12T10:00:00+00:00")
        b.enqueue("s1", "l1", "views", "EG",
                  created_at="2026-12-12T10:00:00+00:00")
        b.enqueue("s1", "l2", "impressions", "EG",
                  created_at="2026-12-12T10:00:00+00:00")
        # Next UTC day must not merge into yesterday's bucket.
        b.enqueue("s1", "l1", "impressions", "EG",
                  created_at="2026-12-13T00:00:01+00:00")
        out = await b.flush()
        assert out["ops"] == 4 and out["events"] == 6
        counts = sorted(d["count"] for d in coll.bulk_calls[0])
        assert counts == [1, 1, 1, 3]
        assert b.stats()["coalesced"] == 2
        assert b.stats()["inserted_events"] == 6
        await b.stop()
    run(main())


def test_coalesce_disabled_one_row_per_event():
    async def main():
        b, coll = make(coalesce=False)
        for _ in range(3):
            b.enqueue("s1", "l1", "impressions", "EG")
        out = await b.flush()
        assert out["ops"] == 3 and out["events"] == 3
        assert all(d["count"] == 1 for d in coll.bulk_calls[0])
        await b.stop()
    run(main())


def test_dedupe_event_id_and_rejects_garbage():
    async def main():
        b, coll = make()
        assert b.enqueue("s1", "l1", "views", "EG",
                         event_id="evt-1") is True
        assert b.enqueue("s1", "l1", "views", "EG",
                         event_id="evt-1") is False
        assert b.enqueue("", "l1", "views", "EG") is False
        assert b.enqueue("s1", None, "views", "EG") is False
        assert b.enqueue("s1", "l1", "", "EG") is False
        assert b.enqueue_row(None) is False
        assert b.enqueue_rows(None) == 0
        assert b.record_impressions(None, "EG") == 0
        assert b.record_impressions([None, {}, {"id": "x"}], "EG") == 0
        st = b.stats()
        assert st["deduped_ids"] == 1 and st["rejected"] == 4
        out = await b.flush()
        assert out["events"] == 1
        await b.stop()
    run(main())


def test_legacy_row_and_impressions_drop_ins():
    async def main():
        b, coll = make()
        assert b.enqueue_row({
            "id": "row-1", "seller_id": "s9", "listing_id": "l9",
            "kind": "contacts", "country_code": "SA",
            "created_at": datetime.now(timezone.utc).isoformat()})
        accepted = b.record_impressions(
            [{"id": "l1", "user_id": "s1"},
             {"id": "l2", "user_id": "s1"},
             {"id": "l3"}], "SA")
        assert accepted == 2
        out = await b.flush()
        assert out["ops"] == 3 and out["events"] == 3
        kinds = sorted(d["kind"] for d in coll.bulk_calls[0])
        assert kinds == ["contacts", "impressions", "impressions"]
        await b.stop()
    run(main())


def test_size_trigger_flushes_without_manual_call():
    async def main():
        b, coll = make(flush_size=3)
        for i in range(3):
            b.enqueue("s1", f"l{i}", "impressions", "EG")
        await asyncio.sleep(0.05)
        assert len(coll.bulk_calls) == 1
        assert len(coll.bulk_calls[0]) == 3
        assert b.stats()["buffered_events"] == 0
        await b.stop()
    run(main())


def test_time_trigger_flushes():
    async def main():
        b, coll = make(flush_ms=20)
        b.enqueue("s1", "l1", "views", "EG")
        await asyncio.sleep(0.15)
        assert len(coll.bulk_calls) == 1
        await b.stop()
    run(main())


def test_bounded_buffer_drop_oldest_bulk():
    async def main():
        b, coll = make(max_buffer=100)
        for i in range(101):
            assert b.enqueue("s1", f"l{i}", "impressions", "EG")
        st = b.stats()
        # Overflow evicts a bulk chunk (10% of capacity), not 1-by-1.
        assert st["buffered_entries"] == 91
        assert st["dropped_overflow"] == 10
        out = await b.flush()
        kept = {d["listing_id"] for d in coll.bulk_calls[0]}
        assert "l0" not in kept and "l9" not in kept
        assert "l10" in kept and "l100" in kept
        assert out["events"] == 91
        await b.stop()
    run(main())


def test_flush_failure_requeues_then_succeeds():
    async def main():
        b, coll = make(FakeColl(fail_times=1))
        b.enqueue("s1", "l1", "views", "EG")
        b.enqueue("s1", "l1", "views", "EG")
        out = await b.flush()
        assert out["error"] is True and out["inserted"] == 0
        assert b.stats()["buffered_events"] == 2  # not lost
        assert b.stats()["requeued"] == 2
        out = await b.flush()
        assert out["inserted"] == 1 and out["events"] == 2
        assert coll.bulk_calls[1][0]["count"] == 2
        assert b.stats()["flush_errors"] == 1
        await b.stop()
    run(main())


def test_flush_attempts_exhausted_drops_and_counts():
    async def main():
        b, _coll = make(FakeColl(fail_times=99),
                        max_flush_attempts=2)
        b.enqueue("s1", "l1", "views", "EG")
        out = await b.flush()
        assert out["error"] is True and out["dropped"] == 0
        out = await b.flush()
        assert out["error"] is True and out["dropped"] == 1
        st = b.stats()
        assert st["buffered_events"] == 0
        assert st["dropped_flush_failed"] == 1
        await b.stop()
    run(main())


def test_partial_bulk_error_dupes_vs_failed():
    from pymongo.errors import BulkWriteError

    async def main():
        err = BulkWriteError({"nInserted": 1, "writeErrors": [
            {"index": 1, "code": 11000, "errmsg": "dup"},
            {"index": 2, "code": 12345, "errmsg": "boom"}]})
        b, coll = make(FakeColl(bulk_error=err))
        for i in range(3):
            b.enqueue("s1", f"l{i}", "views", "EG")
        out = await b.flush()
        assert out["inserted"] == 1 and out["dupes"] == 1
        assert out["error"] is True
        # Only the genuinely failed doc is requeued.
        assert b.stats()["buffered_entries"] == 1
        out = await b.flush()
        assert out["inserted"] == 1
        assert coll.bulk_calls[1][0]["listing_id"] == "l2"
        await b.stop()
    run(main())


def test_insert_many_fallback_without_bulk_write():
    async def main():
        coll = InsertManyOnlyColl()
        b, _ = make(coll)
        b.enqueue("s1", "l1", "views", "EG")
        out = await b.flush()
        assert out["inserted"] == 1 and len(coll.calls) == 1
        await b.stop()
    run(main())


def test_ttl_and_index_specs_and_ensure():
    spec = seb.ttl_index_spec(180)
    assert spec["keys"] == [("created_at_dt", 1)]
    assert spec["expireAfterSeconds"] == 180 * 86400
    specs = seb.index_specs(90)
    assert specs[0]["name"] == "seller_events_seller_kind_created"
    assert specs[0]["keys"] == [("seller_id", 1), ("kind", 1),
                                ("created_at", -1)]
    assert specs[1]["expireAfterSeconds"] == 90 * 86400

    async def main():
        coll = FakeColl()
        db = SimpleNamespace(seller_events=coll)
        out = await seb.ensure_indexes(db, retention_days=90)
        assert out == {"seller_events_seller_kind_created": "ok",
                       "seller_events_ttl_created_at_dt": "ok"}
        ttl_call = coll.index_calls[1]
        assert ttl_call[1]["expireAfterSeconds"] == 90 * 86400

        class BadColl(FakeColl):
            async def create_index(self, keys, **kwargs):
                raise RuntimeError("nope")

        out = await seb.ensure_indexes(
            SimpleNamespace(seller_events=BadColl()))
        assert all(v.startswith("error:") for v in out.values())
    run(main())


def test_shutdown_hook_flushes_and_closes():
    async def main():
        b, coll = make()
        b.enqueue("s1", "l1", "contacts", "EG")
        out = await seb.make_shutdown_hook(b)()
        assert out["inserted"] == 1
        assert len(coll.bulk_calls) == 1
        assert b.enqueue("s1", "l2", "views", "EG") is False
        assert b.stats()["dropped_closed"] == 1
        out = await b.stop()  # idempotent
        assert out["ops"] == 0
    run(main())


def test_stats_shape_and_oldest_age():
    now = [1000.0]

    async def main():
        b, _coll = make(clock=lambda: now[0])
        b.enqueue("s1", "l1", "views", "EG")
        now[0] += 5.0
        st = b.stats()
        assert st["enqueued"] == 1
        assert st["buffered_entries"] == 1
        assert st["buffered_events"] == 1
        assert st["oldest_buffered_age_s"] == 5.0
        assert st["closed"] is False
        await b.stop()
        assert b.stats()["oldest_buffered_age_s"] is None
    run(main())


def test_enqueue_without_running_loop_buffers():
    b, coll = make()
    assert b.enqueue("s1", "l1", "views", "EG") is True
    assert b.stats()["no_loop"] == 1
    out = run(b.flush())
    assert out["inserted"] == 1
    run(b.stop())


def test_from_env(monkeypatch):
    monkeypatch.setenv("SELLER_EVENTS_BATCH_MS", "750")
    monkeypatch.setenv("SELLER_EVENTS_FLUSH_SIZE", "250")
    monkeypatch.setenv("SELLER_EVENTS_MAX_BUFFER", "4000")
    monkeypatch.setenv("SELLER_EVENTS_RETENTION_DAYS", "120")
    monkeypatch.setenv("SELLER_EVENTS_COALESCE", "0")
    b = seb.SellerEventBatcher.from_env(
        SimpleNamespace(seller_events=FakeColl()))
    assert (b.flush_ms, b.flush_size, b.max_buffer,
            b.retention_days, b.coalesce) == (750, 250, 4000,
                                              120, False)


def test_malformed_or_huge_config_is_bounded_not_crash(monkeypatch):
    # Env/operator config is untrusted-shaped: non-finite or garbage
    # values crashed construction (OverflowError/ValueError), and a
    # huge digit-string env value silently un-bounded the buffer,
    # parked the flush timer and minted a TTL Mongo rejects.
    inf, nan = float("inf"), float("nan")
    b = seb.SellerEventBatcher(
        SimpleNamespace(seller_events=FakeColl()),
        flush_ms=inf, flush_size=nan, max_buffer="garbage",
        retention_days=[180], max_flush_attempts=True)
    assert (b.flush_ms, b.flush_size, b.max_buffer,
            b.retention_days, b.max_flush_attempts) == (
                seb.DEFAULT_FLUSH_MS, seb.DEFAULT_FLUSH_SIZE,
                seb.DEFAULT_MAX_BUFFER, seb.DEFAULT_RETENTION_DAYS,
                seb.DEFAULT_MAX_FLUSH_ATTEMPTS)
    huge = "9" * 400
    monkeypatch.setenv("SELLER_EVENTS_BATCH_MS", huge)
    monkeypatch.setenv("SELLER_EVENTS_FLUSH_SIZE", huge)
    monkeypatch.setenv("SELLER_EVENTS_MAX_BUFFER", huge)
    monkeypatch.setenv("SELLER_EVENTS_RETENTION_DAYS", huge)
    b = seb.SellerEventBatcher.from_env(
        SimpleNamespace(seller_events=FakeColl()))
    assert b.flush_ms == 60_000
    assert b.flush_size == 100_000
    assert b.max_buffer == 1_000_000
    assert b.retention_days == 3_650
    assert seb.ttl_index_spec(inf)["expireAfterSeconds"] == \
        seb.DEFAULT_RETENTION_DAYS * 86400
    assert seb.ttl_index_spec(10 ** 400)["expireAfterSeconds"] == \
        3_650 * 86400
    # Ordinary config unchanged.
    b = seb.SellerEventBatcher(
        SimpleNamespace(seller_events=FakeColl()), flush_ms=750,
        flush_size=250, max_buffer=4000, retention_days=120,
        max_flush_attempts=5)
    assert (b.flush_ms, b.flush_size, b.max_buffer,
            b.retention_days, b.max_flush_attempts) == (
                750, 250, 4000, 120, 5)


def test_enqueue_malformed_ids_never_crash_or_mint_fake_seller(
        monkeypatch):
    """enqueue promises never-raises on the request path: a huge
    int in seller/listing/kind/event_id/country_code/created_at
    crashed str() ValueError, bool/list ids were stringified into
    fake sellers/kinds ('True', "['view']"), and
    SELLER_EVENTS_COALESCE=False/' false ' still coalesced."""
    b = seb.SellerEventBatcher(
        SimpleNamespace(seller_events=FakeColl()))
    huge = 10 ** 5000
    assert b.enqueue(huge, "l1", "view", "SA") is False
    assert b.enqueue("s1", huge, "view", "SA") is False
    assert b.enqueue("s1", "l1", huge, "SA") is False
    assert b.enqueue(True, "l1", "view", "SA") is False
    assert b.enqueue("s1", "l1", ["view"], "SA") is False
    # Malformed event_id/created_at/country_code degrade, not crash.
    assert b.enqueue("s1", "l1", "view", huge,
                     created_at=huge, event_id=huge) is True
    entry = next(iter(b._buffer.values()))
    assert entry["country_code"] is None
    assert entry["seller_id"] == "s1" and entry["kind"] == "view"
    assert b.enqueue_rows("abc") == 0
    assert b.enqueue_rows({"seller_id": "s"}) == 0
    assert b.record_impressions({"id": "l", "user_id": "s"},
                                "SA") == 0
    for raw in ("False", " false ", "0", "off"):
        monkeypatch.setenv("SELLER_EVENTS_COALESCE", raw)
        assert seb.SellerEventBatcher.from_env(
            SimpleNamespace(seller_events=FakeColl())
        ).coalesce is False
    assert seb.SellerEventBatcher(
        SimpleNamespace(seller_events=FakeColl()),
        coalesce="false").coalesce is False
    # Healthy unchanged: int ids, dedupe, coalesce on.
    assert b.enqueue(42, 7, "view", "sa", event_id="e1") is True
    assert b.enqueue(42, 7, "view", "SA", event_id="e1") is False
