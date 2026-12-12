"""Load-4000/10000 layers (2026-12-12): priority load-shedding,
singleflight cache lease, site-control cache defaults, read-replica
default-off, parallel delete cascade."""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "haraj_test_load4000")

import server  # noqa: E402


def _shed_middleware(limit=8, reserve=2):
    async def app(scope, receive, send):
        await send({"type": "http.response.start", "status": 200,
                    "headers": []})
        await send({"type": "http.response.body", "body": b"ok"})

    mw = server._ConcurrencyLimitMiddleware(app)
    mw.limit = limit
    mw.write_reserve = reserve
    mw.inflight = 0
    return mw


def _call(mw, method):
    sent = []

    async def send(msg):
        sent.append(msg)

    async def receive():
        return {"type": "http.request", "body": b""}

    asyncio.run(mw({"type": "http", "method": method,
                    "path": "/api/listings"}, receive, send))
    return sent[0]["status"], dict(sent[0]["headers"])


def test_reads_shed_before_writes():
    mw = _shed_middleware(limit=8, reserve=2)
    mw.inflight = 6  # read cap = 8-2 = 6, write cap = 8
    status, headers = _call(mw, "GET")
    assert status == 503
    assert headers[b"retry-after"] in (b"1", b"2", b"3")
    status, _ = _call(mw, "POST")  # write uses the reserve
    assert status == 200
    status, _ = _call(mw, "DELETE")
    assert status == 200
    mw.inflight = 8  # everything sheds at the hard limit
    assert _call(mw, "POST")[0] == 503
    assert _call(mw, "GET")[0] == 503


def test_retry_after_jittered():
    mw = _shed_middleware(limit=1, reserve=0)
    mw.inflight = 1
    values = {_call(mw, "GET")[1][b"retry-after"] for _ in range(6)}
    assert len(values) > 1  # no synchronised retry wave


def test_singleflight_lease_one_filler():
    server._CACHE_FILL_LEASES.clear()
    assert server._cache_lease_acquire("k") is True
    assert server._cache_lease_acquire("k") is False  # herd waits
    # Fill releases the lease for the next invalidation cycle.
    server._cache_set("k", ({"a": 1}, "e"), ttl=30)
    assert "k" not in server._CACHE_FILL_LEASES
    assert server._cache_lease_acquire("k") is True
    server._CACHE_FILL_LEASES.clear()
    server._LISTINGS_CACHE.clear()


def test_singleflight_lease_expires():
    server._CACHE_FILL_LEASES.clear()
    assert server._cache_lease_acquire("k2") is True
    # Age the lease past expiry: a dead filler never blocks the key.
    server._CACHE_FILL_LEASES["k2"] -= server._CACHE_LEASE_S + 1
    assert server._cache_lease_acquire("k2") is True
    server._CACHE_FILL_LEASES.clear()


def test_site_control_cache_off_in_test_env():
    if not os.environ.get("SITE_CONTROL_CACHE_S"):
        assert server._SITE_CONTROL_CACHE_S == 0


def test_read_replica_defaults_to_primary():
    if not (os.environ.get("MONGO_READ_PREFERENCE")
            or os.environ.get("MONGO_READ_URL")):
        assert server.db_read is server.db


def test_delete_cascade_parallel_and_complete():
    """All 16 cascade targets run and report, even with failures."""
    calls = []

    class _Result:
        deleted_count = 3

    class _Coll:
        def __init__(self, name):
            self.name = name

        async def delete_many(self, query):
            calls.append(self.name)
            if self.name == "bids":
                raise RuntimeError("boom")
            return _Result()

    class _DB:
        def __getattr__(self, name):
            return _Coll(name)

    original = server.db
    server.db = _DB()
    try:
        deleted = asyncio.run(
            server._delete_listing_related_records("L1"))
    finally:
        server.db = original
    assert len(calls) == 16
    assert deleted["listing_offers"] == 3
    assert deleted["bids"] == 0
    assert deleted["cascade_errors"] == ["bids"]
