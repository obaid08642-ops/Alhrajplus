"""Platform monitoring service — extracted from server.py (batch 4 split).

Runs bounded, read-only public and dependency checks (Mongo ping, Redis
status, IndexNow queue drain, public HTTP/schema probes), persists a compact
history, and emails an alert only on a healthy<->unhealthy transition.

Dependencies are passed in by server.py's thin wrappers so the historical
module-level patch points (server.db, server._redis_status, the IndexNow
helpers) keep working for callers and tests.
"""
from __future__ import annotations

import asyncio
import logging
import os
import time
import uuid
from datetime import datetime, timedelta, timezone
from html import escape as html_escape
from urllib.parse import quote

import httpx
import resend

logger = logging.getLogger(__name__)

_MONITOR_TIMEOUT_SECONDS = 10.0
_MONITOR_LATENCY_WARNING_MS = 4000


def monitor_alert_recipient() -> str:
    # A whitespace-only primary must not mask the ADMIN_EMAIL fallback,
    # or transition alerts are silently never sent.
    for key in ("MONITORING_ALERT_EMAIL", "ADMIN_EMAIL"):
        value = os.environ.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def _safe_check_name(name) -> str:
    return name[:100] if isinstance(name, str) and name else "check"


async def monitor_http_check(client: httpx.AsyncClient, name: str, url: str, required_text: str = "") -> dict:
    safe_name = _safe_check_name(name)
    if not isinstance(url, str) or not url.strip():
        return {"name": safe_name, "ok": False, "warning": False, "status_code": None, "latency_ms": None, "detail": "invalid url"}
    started = time.perf_counter()
    try:
        response = await client.get(url, headers={"User-Agent": "HarajPlus-Monitor/1.0"})
        latency_ms = round((time.perf_counter() - started) * 1000, 1)
        status_code = response.status_code if isinstance(response.status_code, int) and not isinstance(response.status_code, bool) else None
        body = response.text if isinstance(response.text, str) else ""
        # A malformed (non-string) required_text must fail the check,
        # never crash the whole monitoring run or pass unchecked.
        required_ok = required_text == "" or (isinstance(required_text, str) and required_text in body)
        valid = status_code == 200 and required_ok
        warning = valid and latency_ms > _MONITOR_LATENCY_WARNING_MS
        return {
            "name": safe_name, "ok": valid, "warning": warning, "status_code": status_code,
            "latency_ms": latency_ms,
            "detail": "slow" if warning else ("ok" if valid else "unexpected response"),
        }
    except (httpx.HTTPError, httpx.InvalidURL, TypeError, ValueError) as exc:
        # InvalidURL (malformed configured site URL) is not an HTTPError;
        # it must report this check down, not abort the whole run.
        return {"name": safe_name, "ok": False, "warning": False, "status_code": None, "latency_ms": None, "detail": f"network error: {type(exc).__name__}"}


async def run_platform_monitoring(db, *, site_url: str, redis_status: str, flush_indexnow, indexnow_summary, listing_seo_ref) -> dict:
    """Run bounded, read-only public and dependency checks for Admin and cron.

    This never changes a listing or calls a search-engine indexing API.  It checks
    what an external visitor can retrieve, then records only the compact result.
    """
    checked_at = datetime.now(timezone.utc).isoformat()
    checks = []
    try:
        await db.command("ping")
        checks.append({"name": "mongo", "ok": True, "warning": False, "status_code": None, "latency_ms": None, "detail": "ok"})
    except Exception as exc:
        checks.append({"name": "mongo", "ok": False, "warning": False, "status_code": None, "latency_ms": None, "detail": type(exc).__name__})
    checks.append({"name": "redis", "ok": redis_status == "on", "warning": redis_status != "on", "status_code": None, "latency_ms": None, "detail": redis_status if isinstance(redis_status, str) else "unknown"})

    # Deterministically drain a bounded number of persisted IndexNow events.
    # Failures remain queued with backoff; monitoring does not expose URL or key data.
    try:
        indexnow_delivery = await flush_indexnow(db, limit=20)
        indexnow_summary = await indexnow_summary(db)
        checks.append({
            "name": "indexnow_delivery",
            "ok": indexnow_summary["failed"] == 0,
            "warning": bool(indexnow_summary["pending"] or indexnow_summary["processing"]),
            "status_code": None,
            "latency_ms": None,
            "detail": {**indexnow_delivery, **indexnow_summary},
        })
    except Exception as exc:
        checks.append({"name": "indexnow_delivery", "ok": False, "warning": False, "status_code": None, "latency_ms": None, "detail": type(exc).__name__})

    # A malformed site_url must fail the HTTP checks closed (reported
    # down), never stringify a container into probe URLs or crash.
    site = site_url.strip().rstrip("/") if isinstance(site_url, str) else ""
    async with httpx.AsyncClient(timeout=_MONITOR_TIMEOUT_SECONDS, follow_redirects=True) as client:
        checks.append(await monitor_http_check(client, "api_health", f"{site}/api/health", '"status"'))
        checks.append(await monitor_http_check(client, "robots", f"{site}/robots.txt", "Sitemap:"))
        checks.append(await monitor_http_check(client, "sitemap", f"{site}/sitemap.xml", "<sitemapindex"))
        try:
            sample = await db.listings.find_one({"status": "active", "moderation": "approved"}, {"_id": 0, "id": 1, "slug": 1})
        except Exception:
            sample = None
        if sample:
            # A malformed stored listing / ref helper failure must fail
            # this one check, not abort the run before it is recorded.
            try:
                raw_ref = listing_seo_ref(sample)
                if not (isinstance(raw_ref, (str, int)) and not isinstance(raw_ref, bool) and str(raw_ref).strip()):
                    checks.append({"name": "listing_schema", "ok": False, "warning": False, "status_code": None, "latency_ms": None, "detail": "invalid listing ref"})
                    raw_ref = None
            except Exception as exc:
                raw_ref = None
                checks.append({"name": "listing_schema", "ok": False, "warning": False, "status_code": None, "latency_ms": None, "detail": f"invalid listing ref: {type(exc).__name__}"})
            if raw_ref is not None:
                ref = quote(str(raw_ref), safe="-._~")
                started = time.perf_counter()
                try:
                    response = await client.get(f"{site}/listing/{ref}", headers={"User-Agent": "OAI-SearchBot/1.0"})
                    body = response.text if isinstance(response.text, str) else ""
                    latency_ms = round((time.perf_counter() - started) * 1000, 1)
                    status_code = response.status_code if isinstance(response.status_code, int) and not isinstance(response.status_code, bool) else None
                    valid = status_code == 200 and 'application/ld+json' in body and 'BreadcrumbList' in body
                    checks.append({"name": "listing_schema", "ok": valid, "warning": valid and latency_ms > _MONITOR_LATENCY_WARNING_MS, "status_code": status_code, "latency_ms": latency_ms, "detail": "ok" if valid else "schema missing"})
                except (httpx.HTTPError, httpx.InvalidURL, TypeError, ValueError) as exc:
                    checks.append({"name": "listing_schema", "ok": False, "warning": False, "status_code": None, "latency_ms": None, "detail": f"network error: {type(exc).__name__}"})
        else:
            checks.append({"name": "listing_schema", "ok": True, "warning": True, "status_code": None, "latency_ms": None, "detail": "no approved public listing sample"})

    failed = [item for item in checks if not item["ok"]]
    warnings = [item for item in checks if item.get("warning")]
    return {
        "checked_at": checked_at,
        "status": "down" if failed else ("degraded" if warnings else "healthy"),
        "checks": checks,
        "failed_count": len(failed),
        "warning_count": len(warnings),
    }


async def record_monitoring_result(db, result: dict, notify: bool = True, *, resend_api_key: str = "", sender_email: str = "", source: str = "cron") -> dict:
    """Persist a compact check history and email only on a status transition.

    Round16-D: ``source`` (manual|cron) is stored so the two
    cooldown/dedupe keys stay separate, and a future checked_at is
    clamped to now at write time so one skewed row cannot pin the
    sort/cooldown logic."""
    # A malformed result must still be recorded as down (fail-closed):
    # crashing here loses the transition row and re-alerts every run.
    if not isinstance(result, dict):
        result = {"status": "down", "checks": [], "failed_count": 1, "warning_count": 0}
    if result.get("status") not in ("healthy", "degraded", "down"):
        result["status"] = "down"
    raw_checks = result.get("checks")
    if not isinstance(raw_checks, list):
        if result["status"] == "healthy":
            result["status"] = "down"
        raw_checks = []
    checks = []
    for item in raw_checks[:50]:
        if isinstance(item, dict) and isinstance(item.get("name"), str) and isinstance(item.get("ok"), bool) and "detail" in item:
            checks.append(item)
        else:
            detail = item.get("detail") if isinstance(item, dict) else None
            checks.append({
                "name": _safe_check_name(item.get("name") if isinstance(item, dict) else None),
                "ok": False, "warning": False, "status_code": None, "latency_ms": None,
                "detail": str(detail)[:200] if isinstance(detail, (str, int, float)) and not isinstance(detail, bool) else "malformed check",
            })
    result["checks"] = checks
    result["failed_count"] = sum(1 for item in checks if not item["ok"])
    result["warning_count"] = sum(1 for item in checks if item.get("warning"))
    result["source"] = source if source in ("manual", "cron") else "cron"
    try:
        _checked = datetime.fromisoformat(
            str(result.get("checked_at") or "").replace("Z", "+00:00"))
        if _checked.tzinfo is None:
            _checked = _checked.replace(tzinfo=timezone.utc)
        if _checked > datetime.now(timezone.utc):
            result["checked_at"] = datetime.now(timezone.utc).isoformat()
    except Exception:
        result["checked_at"] = datetime.now(timezone.utc).isoformat()
    previous = await db.monitoring_runs.find_one({}, {"_id": 0, "status": 1}, sort=[("checked_at", -1)])
    if not isinstance(previous, dict):
        previous = None
    should_alert = bool(notify and result["status"] != "healthy" and previous and previous.get("status") == "healthy")
    should_recover = bool(notify and result["status"] == "healthy" and previous and previous.get("status") in {"down", "degraded"})
    result["alert_sent"] = False
    result["recovery_sent"] = False
    recipient = monitor_alert_recipient()
    if (should_alert or should_recover) and isinstance(resend_api_key, str) and resend_api_key and isinstance(sender_email, str) and sender_email and recipient:
        subject = "🚨 تنبيه مراقبة الحراج بلس" if should_alert else "✅ عادت خدمات الحراج بلس للعمل"
        rows = "".join(f"<li><strong>{html_escape(check['name'])}</strong>: {html_escape(str(check['detail']))}</li>" for check in result["checks"] if not check["ok"] or check.get("warning")) or "<li>جميع الفحوص سليمة.</li>"
        try:
            await asyncio.to_thread(resend.Emails.send, {
                "from": sender_email, "to": [recipient], "subject": subject,
                "html": f'<div dir="rtl" style="font-family:Arial,sans-serif"><h2>{subject}</h2><p>الحالة: <strong>{html_escape(result["status"])}</strong></p><ul>{rows}</ul><p>وقت الفحص UTC: {html_escape(result["checked_at"])}</p></div>',
            })
            result["alert_sent"] = should_alert
            result["recovery_sent"] = should_recover
        except Exception as exc:
            logger.error("[monitoring] failed to send alert email: %s", exc)
    # The generated id always wins; a malformed result["id"] must not
    # override it in the persisted history row.
    await db.monitoring_runs.insert_one({**result, "id": f"monitor_{uuid.uuid4().hex}"})
    await db.monitoring_runs.delete_many({"checked_at": {"$lt": (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()}})
    return result
