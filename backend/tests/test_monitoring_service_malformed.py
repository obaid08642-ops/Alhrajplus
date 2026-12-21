"""Malformed-input hardening for backend/monitoring_service.py.

Proven on main (5fa1abc1) by importing the real module: a non-string
required_text / malformed configured URL / container listing ref crashed
the whole monitoring run before anything was recorded; a result missing
"status" or with malformed checks crashed record_monitoring_result
before the transition row was inserted (so every later run re-alerts);
an arbitrary status string was interpolated unescaped into the alert
email HTML; a whitespace-only MONITORING_ALERT_EMAIL masked the
ADMIN_EMAIL fallback so alerts were silently never sent.
"""
import asyncio
import os
import sys
import types

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import monitoring_service as mon  # noqa: E402


class _Resp:
    def __init__(self, status_code=200, text='"status" Sitemap: <sitemapindex application/ld+json BreadcrumbList'):
        self.status_code = status_code
        self.text = text


class _Client:
    async def get(self, url, headers=None):
        if not isinstance(url, str):
            raise TypeError("url type")
        if url.startswith("http://[") or url.startswith("/"):
            raise mon.httpx.InvalidURL("bad url")
        return _Resp()


class _AsyncClient(_Client):
    def __init__(self, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False


class _Coll:
    def __init__(self, one=None):
        self.one = one
        self.inserted = []

    async def find_one(self, *args, **kwargs):
        return self.one

    async def insert_one(self, doc):
        self.inserted.append(doc)

    async def delete_many(self, *args, **kwargs):
        return None


class _DB:
    def __init__(self, sample=None, prev=None):
        self.listings = _Coll(sample)
        self.monitoring_runs = _Coll(prev)

    async def command(self, *args):
        return {"ok": 1}


async def _flush(db, limit=20):
    return {"sent": 1}


async def _summary(db):
    return {"failed": 0, "pending": 0, "processing": 0}


def _run(db, **overrides):
    kwargs = dict(
        site_url="https://example.com", redis_status="on",
        flush_indexnow=_flush, indexnow_summary=_summary,
        listing_seo_ref=lambda sample: "7-x",
    )
    kwargs.update(overrides)
    return asyncio.run(mon.run_platform_monitoring(db, **kwargs))


def test_http_check_malformed_inputs_fail_closed_not_crash():
    check = asyncio.run(mon.monitor_http_check(_Client(), "x", "https://example.com", 123))
    assert check["ok"] is False and check["status_code"] == 200
    check = asyncio.run(mon.monitor_http_check(_Client(), "x", "http://[::1"))
    assert check["ok"] is False and "InvalidURL" in check["detail"]
    check = asyncio.run(mon.monitor_http_check(_Client(), ["x"], ["https://example.com"]))
    assert check["ok"] is False and check["name"] == "check" and check["detail"] == "invalid url"
    # Valid input unchanged.
    check = asyncio.run(mon.monitor_http_check(_Client(), "api_health", "https://example.com/api/health", '"status"'))
    assert check["ok"] is True and check["detail"] == "ok" and check["status_code"] == 200


def test_recipient_whitespace_primary_falls_back(monkeypatch):
    monkeypatch.setenv("MONITORING_ALERT_EMAIL", "   ")
    monkeypatch.setenv("ADMIN_EMAIL", "admin@example.com")
    assert mon.monitor_alert_recipient() == "admin@example.com"
    monkeypatch.setenv("MONITORING_ALERT_EMAIL", " ops@example.com ")
    assert mon.monitor_alert_recipient() == "ops@example.com"


def test_run_malformed_listing_ref_fails_one_check(monkeypatch):
    monkeypatch.setattr(mon.httpx, "AsyncClient", _AsyncClient)
    result = _run(_DB(sample={"id": 1}), listing_seo_ref=lambda sample: ["x"])
    listing = [c for c in result["checks"] if c["name"] == "listing_schema"]
    assert listing and listing[0]["ok"] is False and result["status"] == "down"

    def boom(sample):
        raise RuntimeError("ref boom")

    result = _run(_DB(sample={"id": 1}), listing_seo_ref=boom)
    listing = [c for c in result["checks"] if c["name"] == "listing_schema"]
    assert listing and listing[0]["ok"] is False and "RuntimeError" in listing[0]["detail"]


def test_run_malformed_site_and_redis_report_down(monkeypatch):
    monkeypatch.setattr(mon.httpx, "AsyncClient", _AsyncClient)
    result = _run(_DB(), site_url=["https://example.com"], redis_status={"k": "v"})
    assert result["status"] == "down"
    redis = [c for c in result["checks"] if c["name"] == "redis"][0]
    assert redis["ok"] is False and redis["detail"] == "unknown"
    result = _run(_DB(), site_url="http://[::1")
    assert result["status"] == "down" and result["failed_count"] >= 3
    # Valid run unchanged in shape.
    result = _run(_DB(sample={"id": 7}))
    assert result["status"] == "healthy" and result["failed_count"] == 0


def test_record_missing_or_malformed_status_records_down(monkeypatch):
    monkeypatch.delenv("MONITORING_ALERT_EMAIL", raising=False)
    monkeypatch.delenv("ADMIN_EMAIL", raising=False)
    db = _DB(prev={"status": "healthy"})
    result = asyncio.run(mon.record_monitoring_result(db, {"checks": []}))
    assert result["status"] == "down" and len(db.monitoring_runs.inserted) == 1
    db = _DB(prev={"status": "healthy"})
    result = asyncio.run(mon.record_monitoring_result(db, ["not", "a", "dict"]))
    assert result["status"] == "down" and len(db.monitoring_runs.inserted) == 1
    db = _DB(prev={"status": "healthy"})
    result = asyncio.run(mon.record_monitoring_result(
        db, {"status": "<script>alert(1)</script>", "checks": []}))
    assert result["status"] == "down"


def test_record_malformed_checks_still_alerts_and_inserts(monkeypatch):
    sent = []
    fake_resend = types.SimpleNamespace(
        Emails=types.SimpleNamespace(send=lambda payload: sent.append(payload)))
    monkeypatch.setattr(mon, "resend", fake_resend)
    monkeypatch.setenv("ADMIN_EMAIL", "admin@example.com")
    monkeypatch.delenv("MONITORING_ALERT_EMAIL", raising=False)
    db = _DB(prev={"status": "healthy"})
    result = asyncio.run(mon.record_monitoring_result(
        db, {"status": "down", "checks": [{"name": 123, "ok": False, "detail": "x"}, {"ok": False}]},
        resend_api_key="k", sender_email="s@example.com"))
    assert result["alert_sent"] is True and len(sent) == 1
    assert "<script>" not in sent[0]["html"]
    assert len(db.monitoring_runs.inserted) == 1
    assert db.monitoring_runs.inserted[0]["id"].startswith("monitor_")


def test_record_generated_id_wins_over_malformed_result_id(monkeypatch):
    monkeypatch.delenv("MONITORING_ALERT_EMAIL", raising=False)
    monkeypatch.delenv("ADMIN_EMAIL", raising=False)
    db = _DB()
    asyncio.run(mon.record_monitoring_result(
        db, {"status": "healthy", "checks": [], "id": ["evil"]}))
    inserted = db.monitoring_runs.inserted[0]
    assert isinstance(inserted["id"], str) and inserted["id"].startswith("monitor_")


def test_record_huge_detail_notify_string_and_status_mismatch(monkeypatch):
    # Proven on main 720a02f7: detail={"n": 10**5000} crashed str()
    # building alert rows (0 rows inserted); notify="false" still
    # alerted; status="healthy" over a failed check sent recovery;
    # warning="false" counted, name/detail unbounded, whitespace
    # key/sender still attempted a send.
    sent = []
    fake_resend = types.SimpleNamespace(
        Emails=types.SimpleNamespace(send=lambda payload: sent.append(payload)))
    monkeypatch.setattr(mon, "resend", fake_resend)
    monkeypatch.setenv("ADMIN_EMAIL", "admin@example.com")
    monkeypatch.delenv("MONITORING_ALERT_EMAIL", raising=False)

    db = _DB(prev={"status": "healthy"})
    result = asyncio.run(mon.record_monitoring_result(
        db, {"status": "down", "extra": 10**5000, "checks": [
            {"name": "x", "ok": False, "detail": {"n": 10**5000}}]},
        resend_api_key="k", sender_email="s@example.com"))
    assert result["alert_sent"] is True and len(db.monitoring_runs.inserted) == 1
    assert "extra" not in db.monitoring_runs.inserted[0]

    sent.clear()
    db = _DB(prev={"status": "healthy"})
    result = asyncio.run(mon.record_monitoring_result(
        db, {"status": "down", "checks": [{"name": "x", "ok": False, "detail": "y"}]},
        notify="false", resend_api_key="k", sender_email="s@example.com"))
    assert result["alert_sent"] is False and sent == []

    db = _DB(prev={"status": "down"})
    result = asyncio.run(mon.record_monitoring_result(
        db, {"status": "healthy", "checks": [{"name": "x", "ok": False, "detail": "y"}]},
        resend_api_key="k", sender_email="s@example.com"))
    assert result["status"] == "down" and result["recovery_sent"] is False

    db = _DB()
    result = asyncio.run(mon.record_monitoring_result(
        db, {"status": "degraded", "checks": [{
            "name": "n" * 5000, "ok": True, "warning": "false",
            "status_code": 10**5000, "latency_ms": float("inf"),
            "detail": "d" * 100000}]}, notify=False))
    check = result["checks"][0]
    assert len(check["name"]) <= 100 and len(check["detail"]) <= 500
    assert check["warning"] is False and result["warning_count"] == 0
    assert check["status_code"] is None and check["latency_ms"] is None
    assert result["status"] == "healthy"

    sent.clear()
    db = _DB(prev={"status": "healthy"})
    asyncio.run(mon.record_monitoring_result(
        db, {"status": "down", "checks": [{"name": "x", "ok": False, "detail": "y"}]},
        resend_api_key="  ", sender_email="  "))
    assert sent == []
