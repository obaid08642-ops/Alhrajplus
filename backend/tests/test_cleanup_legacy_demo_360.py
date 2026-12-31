"""cleanup_legacy_demo_360 must exit cleanly after a successful run.

Motor's AsyncIOMotorClient.close() is synchronous (returns None);
the script used to ``await client.close()``, raising TypeError after
the demo deletions and 360-flag unsets had already succeeded, so a
completed one-shot cleanup reported failure. It also never closed
the client when an earlier step raised.
"""
import asyncio
import os
import sys
import types

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

# Stub motor before import so the test needs no driver/server; the
# fake mirrors real Motor: close() is a plain sync method.
_motor = types.ModuleType("motor")
_ma = types.ModuleType("motor.motor_asyncio")
_ma.AsyncIOMotorClient = object
_motor.motor_asyncio = _ma
sys.modules.setdefault("motor", _motor)
sys.modules.setdefault("motor.motor_asyncio", _ma)

import cleanup_legacy_demo_360 as cleanup


class _Result:
    def __init__(self, n):
        self.deleted_count = n
        self.modified_count = n


def _fake_client(*, ping_fails=False):
    state = {"closed": 0, "deleted": 0, "updated": 0}

    class _Listings:
        async def count_documents(self, query):
            assert query == {"is_demo": True}
            return 2

        async def delete_many(self, query):
            assert query == {"is_demo": True}
            state["deleted"] += 1
            return _Result(2)

        async def update_many(self, query, update):
            state["updated"] += 1
            return _Result(3)

    class _Admin:
        async def command(self, name):
            if ping_fails:
                raise RuntimeError("mongo down")
            return {"ok": 1}

    class _Db:
        listings = _Listings()

    class _Client:
        def __init__(self, *args, **kwargs):
            self.admin = _Admin()

        def __getitem__(self, name):
            return _Db()

        def close(self):  # sync, like real Motor
            state["closed"] += 1
            return None

    return _Client, state


def test_cleanup_completes_and_closes_sync_client(monkeypatch):
    client_cls, state = _fake_client()
    monkeypatch.setattr(cleanup, "AsyncIOMotorClient", client_cls)
    monkeypatch.setenv("MONGO_URL", "mongodb://example")
    monkeypatch.setenv("DB_NAME", "shaary_legacy")
    asyncio.run(cleanup.main())  # must not raise TypeError on close
    assert state == {"closed": 1, "deleted": 1, "updated": 1}


def test_cleanup_closes_client_when_ping_fails(monkeypatch):
    client_cls, state = _fake_client(ping_fails=True)
    monkeypatch.setattr(cleanup, "AsyncIOMotorClient", client_cls)
    monkeypatch.setenv("MONGO_URL", "mongodb://example")
    monkeypatch.setenv("DB_NAME", "shaary_legacy")
    with pytest.raises(RuntimeError):
        asyncio.run(cleanup.main())
    assert state["closed"] == 1
    assert state["deleted"] == 0
