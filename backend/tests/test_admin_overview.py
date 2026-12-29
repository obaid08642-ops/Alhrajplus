"""Admin overview + team/permissions: payload shape and role guards."""
import asyncio

import pytest
from fastapi import HTTPException

import server

ADMIN = {"id": "admin-1", "role": "admin"}


class _Cursor:
    def __init__(self, rows):
        self.rows = list(rows)

    def sort(self, key, direction):
        return _Cursor(sorted(self.rows, key=lambda r: r.get(key) or "", reverse=(direction == -1)))

    def limit(self, n):
        return _Cursor(self.rows[:n])

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows]


class _Collection:
    def __init__(self, rows=()):
        self.rows = [dict(r) for r in rows]
        self.inserted = []

    def find(self, flt=None, proj=None):
        flt = flt or {}
        return _Cursor([r for r in self.rows if all(r.get(k) == v for k, v in flt.items())])

    async def find_one(self, flt, proj=None):
        rows = self.find(flt).rows
        return dict(rows[0]) if rows else None

    async def count_documents(self, flt):
        return len(self.find(flt).rows)

    async def update_one(self, flt, upd):
        for r in self.rows:
            if all(r.get(k) == v for k, v in flt.items()):
                r.update(upd.get("$set", {}))
                return type("R", (), {"modified_count": 1})()
        return type("R", (), {"modified_count": 0})()

    async def insert_one(self, doc):
        self.inserted.append(dict(doc))
        self.rows.append(dict(doc))

    def aggregate(self, pipeline):
        return _Cursor([{"issued": 40, "spent": 15}])


class _DB:
    def __init__(self):
        self.users = _Collection([
            {"id": "admin-1", "name": "Owner", "email": "owner@x.io", "role": "admin", "mfa_enabled": True, "created_at": "2026-01-01"},
            {"id": "admin-2", "name": "Second", "email": "two@x.io", "role": "admin", "mfa_enabled": False, "created_at": "2026-01-02"},
            {"id": "user-9", "name": "Regular", "email": "reg@x.io", "email_verified": True, "role": "user", "created_at": "2026-01-03"},
        ])
        self.coins_ledger = _Collection()
        self.listings = _Collection([{"id": "L1", "title": "Car", "moderation": "pending", "created_at": "2026-02-01"}])
        self.reports = _Collection([{"id": "R1", "status": "open", "reason": "spam", "created_at": "2026-02-01"}])
        self.admin_logs = _Collection([{"admin_id": "admin-1", "action": "listing_approve", "ts": "2026-02-01"}])


@pytest.fixture()
def db(monkeypatch):
    fake = _DB()
    monkeypatch.setattr(server, "db", fake)
    monkeypatch.setattr(server, "admin_stats", lambda: _stats())
    return fake


async def _stats():
    return {
        "users": 3, "new_users_24h": 1, "active_listings": 10, "pending_moderation": 1,
        "open_reports": 1, "messages_24h": 5, "total_views": 100, "total_clicks": 9,
        "daily_7d": [{"date": "2026-02-01", "users": 1, "listings": 2, "views": 3}],
        "top_categories": [], "top_keywords": [],
    }


def run(coro):
    return asyncio.run(coro)


def test_overview_payload(db):
    out = run(server.admin_overview())
    assert out["kpis"]["users"] == 3
    # S06: no coins economy KPI on the admin overview.
    assert "coins_issued_7d" not in out["kpis"]
    assert "coins_spent_7d" not in out["kpis"]
    assert out["queues"]["pending_listings"][0]["id"] == "L1"
    assert out["queues"]["open_reports"][0]["id"] == "R1"
    assert out["recent_actions"][0]["action"] == "listing_approve"


def test_team_lists_admins_only(db):
    out = run(server.admin_team())
    assert out["count"] == 2
    assert {a["email"] for a in out["admins"]} == {"owner@x.io", "two@x.io"}


def test_revoke_other_admin_ok_and_audited(db):
    out = run(server.admin_set_role("admin-2", server.TeamRoleIn(role="user"), ADMIN))
    assert out["role"] == "user"
    assert db.users.rows[1]["role"] == "user"
    assert any(d.get("action") == "role_revoke" for d in db.admin_logs.inserted)


def test_cannot_revoke_self(db):
    with pytest.raises(HTTPException) as exc:
        run(server.admin_set_role("admin-1", server.TeamRoleIn(role="user"), ADMIN))
    assert exc.value.status_code == 400


def test_cannot_revoke_last_admin(db):
    run(server.admin_set_role("admin-2", server.TeamRoleIn(role="user"), ADMIN))
    with pytest.raises(HTTPException) as exc:
        run(server.admin_set_role("admin-1", server.TeamRoleIn(role="user"), {"id": "admin-2", "role": "admin"}))
    assert exc.value.status_code == 400


def test_grant_by_email(db):
    out = run(server.admin_grant_by_email({"email": "REG@x.io"}, ADMIN))
    assert out["role"] == "admin"
    assert db.users.rows[2]["role"] == "admin"


def test_grant_by_email_unknown_404(db):
    with pytest.raises(HTTPException) as exc:
        run(server.admin_grant_by_email({"email": "ghost@x.io"}, ADMIN))
    assert exc.value.status_code == 404
