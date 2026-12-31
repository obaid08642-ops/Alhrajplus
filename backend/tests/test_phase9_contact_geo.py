"""Phase 9 slice A: contact_messages admin queue + legacy geo retirement."""
from conftest import all_routes
import asyncio

import pytest
from fastapi import HTTPException

import server


class _Cursor:
    def __init__(self, rows):
        self.rows = list(rows)

    def sort(self, key, direction):
        return _Cursor(sorted(self.rows, key=lambda r: r.get(key) or "",
                              reverse=(direction == -1)))

    def skip(self, n):
        return _Cursor(self.rows[n:])

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows[:length]]


class _Collection:
    def __init__(self, rows=()):
        self.rows = [dict(r) for r in rows]

    def find(self, flt=None, proj=None):
        flt = flt or {}
        return _Cursor([r for r in self.rows
                        if all(r.get(k) == v for k, v in flt.items())])

    async def count_documents(self, flt):
        return len(self.find(flt).rows)

    async def update_one(self, flt, upd):
        for r in self.rows:
            if all(r.get(k) == v for k, v in flt.items()):
                r.update(upd.get("$set", {}))
                return type("R", (), {"matched_count": 1})()
        return type("R", (), {"matched_count": 0})()


class _DB:
    def __init__(self):
        self.contact_messages = _Collection([
            {"id": "m1", "subject": "a", "message": "x", "status": "open",
             "created_at": "2026-12-01T00:00:00"},
            {"id": "m2", "subject": "b", "message": "y", "status": "closed",
             "created_at": "2026-12-02T00:00:00"},
        ])


@pytest.fixture()
def fake_db(monkeypatch):
    db = _DB()
    monkeypatch.setattr(server, "db", db)
    return db


def test_contact_queue_lists_and_counts(fake_db):
    out = asyncio.run(server.admin_contact_messages())
    assert [r["id"] for r in out["items"]] == ["m2", "m1"]  # newest first
    assert out["counts"] == {"open": 1, "read": 0, "closed": 1}
    out = asyncio.run(server.admin_contact_messages(status="open"))
    assert [r["id"] for r in out["items"]] == ["m1"]


def test_contact_status_transition_and_errors(fake_db):
    out = asyncio.run(server.admin_contact_message_status(
        "m1", server.ContactStatusIn(status="read"),
        user={"id": "admin", "role": "admin"}))
    assert out == {"ok": True, "status": "read", "changed": True}
    assert fake_db.contact_messages.rows[0]["status"] == "read"
    with pytest.raises(HTTPException) as e:
        asyncio.run(server.admin_contact_message_status(
            "nope", server.ContactStatusIn(status="read"),
            user={"id": "admin", "role": "admin"}))
    assert e.value.status_code == 404
    with pytest.raises(HTTPException) as e:
        asyncio.run(server.admin_contact_message_status(
            "m1", server.ContactStatusIn(status="bogus"),
            user={"id": "admin", "role": "admin"}))
    assert e.value.status_code == 422


def test_contact_queue_pagination_and_invalid_filter(fake_db):
    out = asyncio.run(server.admin_contact_messages(limit=1, offset=1))
    assert [r["id"] for r in out["items"]] == ["m1"]
    assert out["total"] == 2 and out["limit"] == 1 and out["offset"] == 1
    # Bounds clamp instead of erroring or dumping the whole collection.
    out = asyncio.run(server.admin_contact_messages(limit=99999, offset=-5))
    assert out["limit"] == 500 and out["offset"] == 0
    assert len(out["items"]) == 2
    # Unknown filter must not silently widen to all rows.
    with pytest.raises(HTTPException) as e:
        asyncio.run(server.admin_contact_messages(status="bogus"))
    assert e.value.status_code == 422


def test_contact_queue_admin_only_over_http(fake_db):
    from fastapi.testclient import TestClient
    client = TestClient(server.app, raise_server_exceptions=False)
    assert client.get("/api/admin/contact-messages").status_code == 401
    assert client.patch("/api/admin/contact-messages/m1",
                        json={"status": "read"}).status_code == 401
    server.app.dependency_overrides[server.get_current_user] = \
        lambda: {"id": "u1", "role": "user"}
    try:
        assert client.get("/api/admin/contact-messages").status_code == 403
        assert client.patch("/api/admin/contact-messages/m1",
                            json={"status": "read"}).status_code == 403
    finally:
        server.app.dependency_overrides.pop(server.get_current_user, None)


def test_legacy_admin_geo_routes_gone():
    paths = {r.path for r in all_routes(server.app)}
    assert not any(p.startswith("/api/admin/geo") for p in paths)
    assert "/api/admin/contact-messages" in paths
