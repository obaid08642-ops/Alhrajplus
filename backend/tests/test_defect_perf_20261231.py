"""Perf/data defect hunt 2026-12-31: N+1, cache-key, race, reconcile.

Each test pins a measured defect:
1. GET /inbox/intents issued 1 + N messages queries (N<=100 convos).
2. GET /buy-requests/{id}/matches issued 2 + N listings queries.
3. The /listings cache key was the raw query string, so
   ``country_code=eg`` (lowercase) survived EG invalidation and junk
   params fragmented/polluted the 1000-entry cache.
4. Favorite toggle was check-then-act: a losing concurrent delete
   still decremented the counter, a losing concurrent insert 500ed
   on the unique index.
5. counter reconcile rechecked the same first ``limit`` listings on
   every cron run (no rotation) with 2 sequential counts per row.
"""
import asyncio

import pytest
from mongomock_motor import AsyncMongoMockClient
from pymongo.errors import DuplicateKeyError
from starlette.responses import Response

import counter_batch as cb
import server


def run(coro):
    return asyncio.run(coro)


ME = {"id": "me", "role": "user", "country_code": "SA", "name": "Me"}


class _CountingCursor:
    def __init__(self, cursor):
        self._cursor = cursor

    def sort(self, *a, **k):
        self._cursor = self._cursor.sort(*a, **k)
        return self

    def limit(self, *a, **k):
        self._cursor = self._cursor.limit(*a, **k)
        return self

    def skip(self, *a, **k):
        self._cursor = self._cursor.skip(*a, **k)
        return self

    async def to_list(self, length=None):
        return await self._cursor.to_list(length=length)

    def __aiter__(self):
        return self._cursor.__aiter__()


class _CountingColl:
    def __init__(self, coll, counts, name):
        self._coll = coll
        self._counts = counts
        self._name = name

    def _hit(self, op):
        self._counts.append((self._name, op))

    def find(self, *a, **k):
        self._hit("find")
        return _CountingCursor(self._coll.find(*a, **k))

    def aggregate(self, *a, **k):
        self._hit("aggregate")
        return _CountingCursor(self._coll.aggregate(*a, **k))

    async def find_one(self, *a, **k):
        self._hit("find_one")
        return await self._coll.find_one(*a, **k)

    async def count_documents(self, *a, **k):
        self._hit("count_documents")
        return await self._coll.count_documents(*a, **k)

    async def insert_one(self, *a, **k):
        self._hit("insert_one")
        return await self._coll.insert_one(*a, **k)

    async def delete_one(self, *a, **k):
        self._hit("delete_one")
        return await self._coll.delete_one(*a, **k)

    async def update_one(self, *a, **k):
        self._hit("update_one")
        return await self._coll.update_one(*a, **k)

    async def bulk_write(self, *a, **k):
        self._hit("bulk_write")
        return await self._coll.bulk_write(*a, **k)


class _CountingDB:
    def __init__(self, db):
        self._db = db
        self.counts = []

    def __getattr__(self, name):
        return _CountingColl(getattr(self._db, name), self.counts, name)


@pytest.fixture()
def raw_db(monkeypatch):
    mock = AsyncMongoMockClient()["defect_perf"]
    monkeypatch.setattr(server, "db", mock)
    monkeypatch.setattr(server, "db_read", mock)
    return mock


def test_inbox_intents_constant_query_count(raw_db, monkeypatch):
    async def scenario():
        n = 40
        await raw_db.conversations.insert_many([
            {"id": f"c{i}", "participants": ["me", f"s{i}"],
             "country_code": "SA", "listing_id": f"l{i}",
             "last_ts": f"2026-12-31T00:{i:02d}:00", "unread_me": i}
            for i in range(n)])
        msgs = []
        for i in range(n):
            # Older incoming must not win over the latest incoming;
            # a newer OUTgoing message must not classify either.
            msgs.append({"id": f"m{i}a", "convo_id": f"c{i}",
                         "sender_id": f"s{i}", "receiver_id": "me",
                         "country_code": "SA", "text": "old",
                         "ts": "2026-12-30T00:00:00"})
            msgs.append({"id": f"m{i}b", "convo_id": f"c{i}",
                         "sender_id": f"s{i}", "receiver_id": "me",
                         "country_code": "SA",
                         "text": "أقدر أقابلك اليوم وأشتري",
                         "ts": "2026-12-31T01:00:00"})
            msgs.append({"id": f"m{i}c", "convo_id": f"c{i}",
                         "sender_id": "me", "receiver_id": f"s{i}",
                         "country_code": "SA", "text": "outgoing",
                         "ts": "2026-12-31T02:00:00"})
        await raw_db.messages.insert_many(msgs)
        counting = _CountingDB(raw_db)
        monkeypatch.setattr(server, "db", counting)
        out = await server.inbox_intents(Response(), user=ME)
        assert len(out["items"]) == n
        assert {it["convo_id"] for it in out["items"]} == {
            f"c{i}" for i in range(n)}
        # 1 conversations find + 1 messages aggregate, independent of n.
        assert counting.counts == [
            ("conversations", "find"), ("messages", "aggregate")], \
            counting.counts
    run(scenario())


def test_wanted_matches_constant_query_count(raw_db, monkeypatch):
    async def scenario():
        n = 40
        await raw_db.buy_requests.insert_one(
            {"id": "r1", "user_id": "me", "country_code": "SA"})
        await raw_db.wanted_listing_matches.insert_many([
            {"id": f"w{i}", "request_id": "r1", "country_code": "SA",
             "listing_id": f"l{i}", "score": 100 - i,
             "created_at": "2026-12-31T00:00:00"} for i in range(n)])
        # Half the listings are no longer public (sold): dropped.
        await raw_db.listings.insert_many([
            {"id": f"l{i}", "title": f"T{i}", "price": i,
             "currency": "SAR", "city": "Riyadh", "images": [],
             "category": "cars", "subcategory": None,
             "country_code": "SA",
             "status": "active" if i % 2 == 0 else "sold",
             "moderation": "approved"} for i in range(n)])
        counting = _CountingDB(raw_db)
        monkeypatch.setattr(server, "db", counting)
        out = await server.wanted_matches("r1", Response(), limit=50, user=ME)
        assert [it["listing"]["id"] for it in out["items"]] == [
            f"l{i}" for i in range(0, n, 2)]  # score order preserved
        # buy_request + matches + ONE listings $in query.
        assert counting.counts == [
            ("buy_requests", "find_one"),
            ("wanted_listing_matches", "find"),
            ("listings", "find")], counting.counts
    run(scenario())


def _key(**over):
    base = dict(
        path="/api/listings", country_code="SA", category=None,
        subcategory=None, city=None, district=None, region_id=None,
        city_id=None, district_id=None, location_id=None, q=None,
        min_price=None, max_price=None, sort="newest", days=None,
        lat=None, lng=None, limit=20, skip=0, cursor=None,
        fields="slim", seller_type=None, listing_mode=None,
        verified_only=None, min_trust=None, has_real_price=None,
        photo_only=None, free_only=None, giveaway_kind=None,
        cf_pairs=(), lang="ar")
    base.update(over)
    return server._listings_cache_key(**base)


def test_listings_cache_key_canonical_and_country_scoped():
    # Country case / missing-vs-explicit default collapse to one key
    # that invalidation can always find.
    assert _key(country_code="eg") == _key(country_code="EG")
    assert "country_code=EG" in _key(country_code="eg")
    assert _key(country_code=None) == _key(country_code="SA")
    assert _key(country_code="XX") == _key(country_code="SA")
    # Effective pagination, not raw spelling.
    assert _key(limit=20, skip=0) == _key(limit=20, skip=0)
    assert _key(limit=20) != _key(limit=10)
    assert _key(skip=20) != _key(skip=0)
    # Language is part of identity; cf filters are part of identity.
    assert _key(lang="en") != _key(lang="ar")
    assert _key(cf_pairs=(("cf[year][min]", "2020"),)) != _key()
    assert _key(cf_pairs=(("cf[year][min]", "2020"),)) == _key(
        cf_pairs=(("cf[year][min]", "2020"),))
    # A q that merely contains the invalidation substring cannot
    # impersonate another country's key.
    sneaky = _key(country_code="EG", q="country_code=SA")
    assert "country_code=SA" not in sneaky
    assert server._cache_scope(sneaky) == "listings:EG"
    # Invalidation by country evicts the canonical key.
    server._LISTINGS_CACHE.clear()
    server._cache_set_memory(sneaky, ({"items": []}, "etag"))
    server._cache_invalidate_country("EG")
    assert server._cache_get(sneaky) is None


class _FakeBatcher:
    def __init__(self):
        self.adds = []

    async def add(self, *a):
        self.adds.append(a)


class _FavOverrideDB:
    """Delegate to the mock db, overriding favorites write methods
    to simulate losing a concurrent toggle race."""

    def __init__(self, db, **overrides):
        self._db = db
        self._overrides = overrides

    def __getattr__(self, name):
        coll = getattr(self._db, name)
        if name != "favorites":
            return coll
        overrides = self._overrides

        class _Fav:
            def __getattr__(self, method):
                if method in overrides:
                    return overrides[method]
                return getattr(coll, method)
        return _Fav()


def _toggle_env(monkeypatch, raw_db):
    batcher = _FakeBatcher()
    monkeypatch.setattr(server, "_counter_batcher", lambda: batcher)

    async def _noop(*a, **k):
        return None
    monkeypatch.setattr(server, "_analytics_event", _noop)
    return batcher


def test_favorite_toggle_losing_concurrent_delete_no_counter_drift(
        raw_db, monkeypatch):
    async def scenario():
        batcher = _toggle_env(monkeypatch, raw_db)
        await raw_db.listings.insert_one(
            {"id": "l1", "user_id": "seller", "country_code": "SA",
             "status": "active", "moderation": "approved"})
        await raw_db.favorites.insert_one(
            {"user_id": "me", "listing_id": "l1"})
        # Simulate the race: our find_one saw the row, but a twin
        # request deleted it first, so our delete matches nothing.
        real_delete = raw_db.favorites.delete_one

        async def losing_delete(*a, **k):
            await real_delete(*a, **k)  # twin's delete lands first

            class R:
                deleted_count = 0
            return R()
        monkeypatch.setattr(
            server, "db",
            _FavOverrideDB(raw_db, delete_one=losing_delete))
        out = await server.toggle_favorite("l1", user=ME)
        assert out == {"favorited": False}
        assert batcher.adds == []  # no -1 for a row we did not delete
    run(scenario())


def test_favorite_toggle_losing_concurrent_insert_not_500(
        raw_db, monkeypatch):
    async def scenario():
        batcher = _toggle_env(monkeypatch, raw_db)
        await raw_db.listings.insert_one(
            {"id": "l1", "user_id": "seller", "country_code": "SA",
             "status": "active", "moderation": "approved"})

        async def losing_insert(*a, **k):
            raise DuplicateKeyError("dup")
        monkeypatch.setattr(
            server, "db",
            _FavOverrideDB(raw_db, insert_one=losing_insert))
        out = await server.toggle_favorite("l1", user=ME)
        assert out == {"favorited": True}
        assert batcher.adds == []  # winner already counted +1
    run(scenario())


def test_reconcile_rotates_beyond_first_page_and_batches_counts():
    async def scenario():
        db = AsyncMongoMockClient()["reconcile"]
        n = 2500
        await db.listings.insert_many([
            {"id": f"L{i:05d}", "favorites": 99, "comment_count": 99}
            for i in range(n)])
        await db.favorites.insert_many([
            {"user_id": f"u{i}", "listing_id": f"L{i:05d}"}
            for i in range(0, n, 500)])
        counting = _CountingDB(db)
        checked = 0
        for _ in range(3):  # 3 cron runs x limit=1000 cover 2500
            out = await cb.reconcile(counting, limit=1000)
            checked += out["checked"]
        assert checked == n
        wrong = await db.listings.count_documents(
            {"favorites": {"$ne": 0}})
        # Only the 5 listings with a real favorite row keep 1.
        assert wrong == 5
        assert await db.listings.count_documents(
            {"comment_count": {"$ne": 0}}) == 0
        ops = [op for _name, op in counting.counts]
        assert "count_documents" not in ops  # grouped aggregates
        assert ops.count("aggregate") == 6  # 2 per run, any page size
    run(scenario())
