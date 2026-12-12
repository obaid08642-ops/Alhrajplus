"""Load-ladder capacity fixes (2026-12-12): cache bytes, search
caching primitives, impression coalescing, signals cache TTL."""
import asyncio
import gzip
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "haraj_test_capacity")

import server  # noqa: E402


def test_cache_set_stores_preserialized_gzip_bytes():
    server._LISTINGS_CACHE.clear()
    payload = {"total": 1, "items": [{"id": "x", "title": "كامري"}]}
    server._cache_set("k1", (payload, "etag1"), ttl=30)
    got = server._cache_get("k1")
    assert got[0] == payload and got[1] == "etag1"
    assert json.loads(got[2].decode()) == payload
    assert json.loads(gzip.decompress(got[3]).decode()) == payload


def test_cache_entry_ttl_expires():
    server._LISTINGS_CACHE.clear()
    server._cache_set("k2", ({"a": 1}, "e"), ttl=30)
    value, ts, ttl = server._LISTINGS_CACHE["k2"]
    server._LISTINGS_CACHE["k2"] = (value, ts - 31, ttl)
    assert server._cache_get("k2") is None


def test_cache_cap_fifo_eviction():
    server._LISTINGS_CACHE.clear()
    for i in range(1005):
        server._cache_set(f"k{i}", ({"i": i}, "e"))
    assert len(server._LISTINGS_CACHE) == 1000
    assert "k0" not in server._LISTINGS_CACHE
    assert "k1004" in server._LISTINGS_CACHE
    server._LISTINGS_CACHE.clear()


def _reset_seller_batcher():
    batcher = server._seller_event_batcher()
    batcher._buffer.clear()
    batcher._seen_ids.clear()
    batcher._buffered_events = 0
    return batcher


def test_impressions_coalesce_into_buffer():
    batcher = _reset_seller_batcher()
    items = [{"id": f"l{i}", "user_id": "s1"} for i in range(20)]
    # No running loop: rows must buffer, not raise or write inline.
    server._record_impressions(items, "SA")
    assert len(batcher._buffer) == 20
    assert all(r["kind"] == "impressions"
               for r in batcher._buffer.values())
    _reset_seller_batcher()


def test_seller_signals_cache_disabled_in_test_env():
    # Exact post-mutation state in tests; prod default is 30s.
    if not os.environ.get("SELLER_SIGNALS_TTL"):
        assert server._SELLER_SIGNALS_TTL == 0


def test_seller_signals_empty_ids():
    assert asyncio.run(server._seller_signals_map([])) == {}
    assert asyncio.run(server._seller_signals_map([None, ""])) == {}


def test_seller_event_buffers_like_impressions():
    # Load-beyond50: views/contacts coalesce instead of an awaited
    # insert_one on the detail/chat response path.
    batcher = _reset_seller_batcher()
    asyncio.run(server._seller_event("s1", "l1", "views", "SA"))
    assert len(batcher._buffer) == 1
    row = next(iter(batcher._buffer.values()))
    assert row["kind"] == "views" and row["seller_id"] == "s1"
    _reset_seller_batcher()


def test_cache_set_accepts_preserialized_raw():
    server._LISTINGS_CACHE.clear()
    payload = {"total": 0, "items": []}
    raw = json.dumps(payload, ensure_ascii=False,
                     separators=(",", ":")).encode()
    server._cache_set_memory("kraw", (payload, "e"), ttl=30, raw=raw)
    got = server._cache_get("kraw")
    assert got[2] == raw
    assert json.loads(gzip.decompress(got[3]).decode()) == payload
    server._LISTINGS_CACHE.clear()


def test_indexnow_enqueue_coalesces(monkeypatch):
    # Load-beyond50: N publishes in one window = one outbox row +
    # one delivery, urls merged/deduped, trigger kept separate.
    import seo_submitter
    calls = []

    async def fake_queue(db, urls, host, trigger):
        calls.append((list(urls), host, trigger))
        return "evt"

    monkeypatch.setattr(seo_submitter, "queue_urls", fake_queue)
    monkeypatch.setattr(seo_submitter, "_BATCH_S", 0.01)
    seo_submitter._pending.clear()

    async def go():
        seo_submitter.enqueue_in_background(
            None, ["https://h/listing/a"], "h", trigger="listing_updated")
        seo_submitter.enqueue_in_background(
            None, ["https://h/listing/b", "https://h/listing/a"],
            "h", trigger="listing_updated")
        seo_submitter.enqueue_in_background(
            None, ["https://h/listing/c"], "h", trigger="listing_removed")
        await asyncio.sleep(0.2)

    asyncio.run(go())
    assert sorted(calls) == [
        (["https://h/listing/a", "https://h/listing/b"], "h",
         "listing_updated"),
        (["https://h/listing/c"], "h", "listing_removed")]
