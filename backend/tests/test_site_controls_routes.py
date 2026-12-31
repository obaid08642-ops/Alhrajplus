"""Site controls wiring: /admin/controls/{key} + public /site/banner.

ControlsPanel.js reads/writes {"value": {...}} per key; SiteBanner.js
reads GET /site/banner and renders nothing on {}. These routes were
missing entirely (site_controls.py was never imported by server.py).
"""
from conftest import all_routes
import asyncio

import pytest
from fastapi import HTTPException

import server

ADMIN = {"id": "admin-1", "role": "admin"}


class _SettingsColl:
    def __init__(self):
        self.docs = {}

    async def find_one(self, query, projection=None):
        doc = self.docs.get(query.get("_key"))
        return dict(doc) if doc else None

    async def update_one(self, query, update, upsert=False):
        key = query.get("_key")
        doc = self.docs.setdefault(key, {"_key": key})
        doc.update(update.get("$set") or {})
        return None


class _LogsColl:
    def __init__(self):
        self.rows = []

    async def insert_one(self, doc):
        self.rows.append(dict(doc))
        return None


class _DB:
    def __init__(self):
        self.settings = _SettingsColl()
        self.admin_logs = _LogsColl()


@pytest.fixture()
def fake_db(monkeypatch):
    fake = _DB()
    monkeypatch.setattr(server, "db", fake)
    return fake


def test_get_unset_control_returns_empty_value(fake_db):
    out = asyncio.run(server.get_admin_site_control("catalog", user=ADMIN))
    assert out == {"key": "catalog", "value": {}, "updated_at": None}


def test_put_then_get_roundtrip(fake_db):
    value = {"disabled": ["jobs"], "order": ["cars"], "custom": []}
    saved = asyncio.run(server.update_admin_site_control("catalog", {"value": value}, user=ADMIN))
    assert saved["value"] == value and saved["updated_at"]
    out = asyncio.run(server.get_admin_site_control("catalog", user=ADMIN))
    assert out["value"] == value
    assert fake_db.admin_logs.rows and fake_db.admin_logs.rows[0]["action"] == "site_control_update"


def test_unknown_control_key_404(fake_db):
    with pytest.raises(HTTPException) as exc:
        asyncio.run(server.get_admin_site_control("nope", user=ADMIN))
    assert exc.value.status_code == 404
    with pytest.raises(HTTPException) as exc:
        asyncio.run(server.update_admin_site_control("nope", {"value": {}}, user=ADMIN))
    assert exc.value.status_code == 404


def test_put_requires_object_value(fake_db):
    for body in ({}, {"value": []}, {"value": "x"}, None):
        with pytest.raises(HTTPException) as exc:
            asyncio.run(server.update_admin_site_control("banner", body, user=ADMIN))
        assert exc.value.status_code == 422


def test_public_banner_empty_until_enabled(fake_db):
    assert asyncio.run(server.get_site_banner()) == {}
    asyncio.run(server.update_admin_site_control(
        "banner",
        {"value": {"enabled": False, "text_ar": "صيانة", "text_en": "Maintenance"}},
        user=ADMIN,
    ))
    assert asyncio.run(server.get_site_banner()) == {}


def test_public_banner_serves_sanitized_payload(fake_db):
    asyncio.run(server.update_admin_site_control(
        "banner",
        {"value": {"enabled": True, "text_ar": "صيانة الليلة", "text_en": "Maintenance tonight",
                   "url": "https://example.com", "level": "warning"}},
        user=ADMIN,
    ))
    out = asyncio.run(server.get_site_banner())
    assert out == {
        "text_ar": "صيانة الليلة",
        "text_en": "Maintenance tonight",
        "url": "https://example.com",
        "level": "warning",
    }


def test_routes_registered_with_admin_dependency():
    by_path = {}
    for route in all_routes(server.app):
        path = getattr(route, "path", "")
        if path in ("/api/admin/controls/{key}", "/api/site/banner"):
            deps = [d.call for d in route.dependant.dependencies]
            by_path.setdefault(path, {})[tuple(sorted(route.methods or []))] = deps
    controls = by_path["/api/admin/controls/{key}"]
    assert ("GET",) in controls and ("PUT",) in controls
    assert server.require_admin in controls[("GET",)]
    assert server.require_admin in controls[("PUT",)]
    banner = by_path["/api/site/banner"]
    assert ("GET",) in banner
    assert server.require_admin not in banner[("GET",)]
