"""Dashboard multi-country lens: /admin/country-overview + reports scoping."""
import asyncio

import pytest
from fastapi import HTTPException

import server


class _Cursor:
    def __init__(self, rows):
        self.rows = list(rows)

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows]


def _matches(doc, query):
    for key, val in (query or {}).items():
        if key == "$or":
            if not any(_matches(doc, sub) for sub in val):
                return False
            continue
        if key == "$and":
            if not all(_matches(doc, sub) for sub in val):
                return False
            continue
        if isinstance(val, dict):
            if "$nin" in val and doc.get(key) in val["$nin"]:
                return False
            if "$in" in val and doc.get(key) not in val["$in"]:
                return False
            continue  # other range operators: accept
        if doc.get(key) != val:
            return False
    return True


class _Coll:
    def __init__(self, rows=()):
        self.rows = list(rows)
        self.queries = []

    async def count_documents(self, query=None):
        self.queries.append(dict(query or {}))
        return sum(1 for r in self.rows if _matches(r, query))

    def aggregate(self, pipeline):
        self.queries.append({"pipeline": pipeline})
        match = {}
        group_field = None
        for stage in pipeline:
            if "$match" in stage:
                match = stage["$match"]
            if "$group" in stage:
                group_field = str(stage["$group"].get("_id", "")).lstrip("$")
        counts = {}
        for r in self.rows:
            if _matches(r, match):
                key = r.get(group_field)
                if key is not None:
                    counts[key] = counts.get(key, 0) + 1
        return _Cursor([{"_id": k, "count": v} for k, v in counts.items()])


class _DB:
    def __init__(self):
        self.users = _Coll([
            {"country_code": "EG", "verified": True},
            {"country_code": "EG", "verified": False},
            {"country_code": "SA", "verified": True},
        ])
        self.listings = _Coll([
            {"country_code": "EG", "status": "active", "moderation": "approved", "category": "cars"},
            {"country_code": "EG", "status": "active", "moderation": "pending", "category": "auctions"},
            {"country_code": "EG", "status": "sold", "moderation": "approved", "category": "cars"},
            {"country_code": "SA", "status": "active", "moderation": "approved", "category": "cars"},
        ])
        self.buy_requests = _Coll([
            {"country_code": "EG", "status": "open"},
            {"country_code": "SA", "status": "open"},
        ])
        self.analytics_events = _Coll([
            {"country_code": "EG", "event": "page_view"},
            {"country_code": "EG", "event": "search"},
            {"country_code": "SA", "event": "page_view"},
        ])
        self.support_tickets = _Coll([])
        self.notifications = _Coll([])
        self.messages = _Coll([])
        self.conversations = _Coll([])
        self.admin_logs = _Coll([])
        self.listing_questions = _Coll([])
        self.reports = _Coll([])


@pytest.fixture()
def fake_db(monkeypatch):
    fake = _DB()
    monkeypatch.setattr(server, "db", fake)
    return fake


def test_country_overview_scopes_everything(fake_db):
    out = asyncio.run(server.admin_country_overview("EG"))
    assert out["country_code"] == "EG"
    assert out["currency"] == "EGP"
    assert out["users"]["total"] == 2
    assert out["users"]["verified"] == 1
    assert out["listings"]["total"] == 3
    assert out["listings"]["active"] == 2
    assert out["listings"]["pending_moderation"] == 1
    assert out["listings"]["auctions_active"] == 1
    assert out["listings"]["sold"] == 1
    assert out["buy_requests"] == {"by_status": {"open": 1}, "total": 1}
    assert out["events"]["last_7d"] == 2


def test_country_overview_rejects_unknown_country(fake_db):
    with pytest.raises(HTTPException) as exc:
        asyncio.run(server.admin_country_overview("XX"))
    assert exc.value.status_code == 422


def test_reports_center_scoped_queries_carry_country(fake_db):
    out = asyncio.run(server.admin_reports_center(days=14, country_code="EG"))
    assert out["country_code"] == "EG"
    assert out["buy_requests"]["by_status"] == {"open": 1}
    assert out["moderation"]["by_status"].get("pending") == 1
    assert out["activity"]["total_events"] == 2


def test_reports_center_unscoped_by_default(fake_db):
    out = asyncio.run(server.admin_reports_center(days=14))
    assert out["country_code"] is None
    assert out["activity"]["total_events"] == 3
