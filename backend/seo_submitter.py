"""
Durable IndexNow delivery for public listing discovery.

The sitemap remains the canonical discovery mechanism for Google and all crawlers.
Google's Indexing API is reserved for eligible JobPosting and livestreaming
BroadcastEvent pages, so it is intentionally not used for marketplace listings.
IndexNow supplements the sitemap for participating engines when a public URL is
added, updated, moved, hidden, or deleted. Delivery is persisted in MongoDB so a
temporary network outage never turns a listing write into a failed user action or a
lost signal.
"""
from __future__ import annotations

import asyncio
import logging
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, List, Optional
from urllib.parse import urlparse

import httpx
from pymongo import ReturnDocument

logger = logging.getLogger(__name__)

INDEXNOW_ENDPOINT = "https://api.indexnow.org/IndexNow"
INDEXNOW_MAX_URLS = 10_000
INDEXNOW_MAX_ATTEMPTS = 8
INDEXNOW_RETRY_BASE_SECONDS = 30
INDEXNOW_PROCESSING_TIMEOUT_SECONDS = 600  # a claim older than this belongs to a dead worker


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: datetime) -> str:
    return value.isoformat()


def _normalise_urls(urls: List[str], host: str) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for raw in urls:
        url = str(raw or "").strip()
        try:
            parsed = urlparse(url)
            # .port/.hostname validate lazily: malformed bracketed
            # hosts and invalid ports raise ValueError here, and a
            # filter must skip such rows, not crash the whole batch.
            hostname = parsed.hostname
            port = parsed.port
            userinfo = parsed.username or parsed.password
        except ValueError:
            continue
        if (parsed.scheme != "https" or hostname != host
                or not parsed.path or userinfo or port == 0):
            continue
        if url not in seen:
            result.append(url)
            seen.add(url)
    return result[:INDEXNOW_MAX_URLS]


async def peek_indexnow_key(db) -> Optional[str]:
    """Read-only key lookup (Smoke16-C): verifying a guessed
    /{key}.txt must never WRITE — the old get-or-create minted a
    key on any well-formed guess."""
    doc = await db.system.find_one({"_id": "indexnow_key"})
    key = doc.get("key") if isinstance(doc, dict) else None
    return key if isinstance(key, str) and key else None


async def get_or_create_indexnow_key(db) -> str:
    """Return a stable ownership key without logging or exposing it.

    Smoke16-C $setOnInsert: two concurrent first calls both passed
    the find, then $set overwrote each other — the loser returned a
    key that no longer matched the stored one (key file 404)."""
    existing = await peek_indexnow_key(db)
    if existing:
        return existing
    key = secrets.token_hex(16)
    await db.system.update_one(
        {"_id": "indexnow_key"},
        {"$setOnInsert": {"key": key}},
        upsert=True,
    )
    return await peek_indexnow_key(db) or key


async def submit_urls(db, urls: List[str], host: str, timeout: float = 8.0) -> Optional[dict]:
    """Submit one validated batch to IndexNow; caller owns retries and persistence."""
    urls = _normalise_urls(urls, host)
    if not urls:
        return {"status": "skipped", "submitted": 0}
    try:
        key = await get_or_create_indexnow_key(db)
        payload = {
            "host": host,
            "key": key,
            "keyLocation": f"https://{host}/{key}.txt",
            "urlList": urls,
        }
        async with httpx.AsyncClient(timeout=timeout) as client_http:
            response = await client_http.post(INDEXNOW_ENDPOINT, json=payload)
        if response.status_code in (200, 202):
            logger.info("[IndexNow] accepted %d URL(s): %s", len(urls), response.status_code)
            return {"status": response.status_code, "submitted": len(urls)}
        logger.warning("[IndexNow] rejected batch: status=%s", response.status_code)
        return {"status": response.status_code, "submitted": 0}
    except Exception as exc:
        logger.warning("[IndexNow] delivery failed: %s", type(exc).__name__)
        return None


async def queue_urls(db, urls: List[str], host: str, trigger: str) -> Optional[str]:
    """Persist a discovery event, then make a best-effort first delivery attempt."""
    urls = _normalise_urls(urls, host)
    if not urls:
        return None
    now = _now()
    event_id = f"indexnow_{uuid.uuid4().hex}"
    await db.indexnow_outbox.insert_one({
        "id": event_id,
        "host": host,
        "urls": urls,
        "trigger": trigger,
        "status": "pending",
        "attempts": 0,
        "created_at": _iso(now),
        "updated_at": _iso(now),
        "next_attempt_at": _iso(now),
    })
    await flush_pending(db, limit=1)
    return event_id


# Load-beyond50: every publish/edit spawned its own background
# task doing an outbox insert + claim + key lookup + external
# IndexNow POST (289 outbox rows / 291 delivery attempts in one
# local ladder). Coalesce per (host, trigger) over a short window
# into ONE outbox row + ONE delivery; 2s is invisible to crawlers
# next to the sitemap, and queue_urls/flush semantics are unchanged
# for direct callers. A crash inside the window loses the batch
# signal only -- the sitemap remains canonical (same loss class as
# a crash before the old per-post task ran).
import os as _os
_BATCH_S = float(_os.environ.get("INDEXNOW_BATCH_S", "2"))
_BATCH_MAX_URLS = 500
_pending: dict = {}
_flush_task = None


def enqueue_in_background(db, urls: List[str], host: str, trigger: str = "listing_change") -> None:
    """Queue delivery asynchronously so publication and edits never wait on a crawler."""
    global _flush_task
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        logger.warning("[IndexNow] no active event loop; event was not queued")
        return
    key = (host, trigger)
    bucket = _pending.setdefault(key, {"db": db, "urls": []})
    for url in urls or []:
        if url not in bucket["urls"]:
            bucket["urls"].append(url)
    if len(bucket["urls"]) >= _BATCH_MAX_URLS:
        _drain_pending(key)
    elif _flush_task is None or _flush_task.done():
        _flush_task = asyncio.create_task(_flush_after_window())


def _drain_pending(key=None) -> None:
    keys = [key] if key is not None else list(_pending)
    for k in keys:
        bucket = _pending.pop(k, None)
        if bucket and bucket["urls"]:
            asyncio.create_task(
                queue_urls(bucket["db"], bucket["urls"], k[0], k[1]))


async def _flush_after_window() -> None:
    await asyncio.sleep(max(0.0, _BATCH_S))
    _drain_pending()


async def flush_pending(db, limit: int = 20) -> dict[str, int]:
    """Claim and deliver queued events. Safe to call from the protected cron route."""
    # Reaper (audit P1): a worker that died after claiming an event left it in
    # "processing" forever — never retried, never failed. Return stale claims
    # to pending before claiming new work.
    stale_before = _iso(_now() - timedelta(seconds=INDEXNOW_PROCESSING_TIMEOUT_SECONDS))
    reap = await db.indexnow_outbox.update_many(
        {"status": "processing", "processing_started_at": {"$lte": stale_before}},
        {"$set": {"status": "pending", "next_attempt_at": _iso(_now())}, "$unset": {"processing_started_at": ""}},
    )
    reaped = int(getattr(reap, "modified_count", 0) or 0)
    if reaped:
        logger.warning("[IndexNow] reaped %d stale processing event(s)", reaped)
    delivered = failed = 0
    for _ in range(max(0, min(int(limit), 100))):
        now = _now()
        event = await db.indexnow_outbox.find_one_and_update(
            {"status": "pending", "next_attempt_at": {"$lte": _iso(now)}},
            {"$set": {"status": "processing", "updated_at": _iso(now), "processing_started_at": _iso(now)}, "$inc": {"attempts": 1}},
            sort=[("created_at", 1)],
            return_document=ReturnDocument.AFTER,
        )
        if not event:
            break
        result = await submit_urls(db, event.get("urls") or [], event.get("host") or "")
        completed_at = _now()
        if result and result.get("status") in (200, 202):
            await db.indexnow_outbox.update_one(
                {"id": event["id"], "status": "processing"},
                {"$set": {"status": "delivered", "delivered_at": _iso(completed_at), "updated_at": _iso(completed_at), "result": result}, "$unset": {"processing_started_at": ""}},
            )
            delivered += 1
            continue
        attempts = int(event.get("attempts") or 1)
        terminal = attempts >= INDEXNOW_MAX_ATTEMPTS
        delay = min(3600, INDEXNOW_RETRY_BASE_SECONDS * (2 ** min(attempts, 7)))
        update: dict[str, Any] = {
            "status": "failed" if terminal else "pending",
            "updated_at": _iso(completed_at),
            "last_failure_at": _iso(completed_at),
            "next_attempt_at": _iso(completed_at + timedelta(seconds=delay)),
            "result": result or {"status": "network_error"},
        }
        await db.indexnow_outbox.update_one(
            {"id": event["id"], "status": "processing"},
            {"$set": update, "$unset": {"processing_started_at": ""}},
        )
        failed += 1
    return {"delivered": delivered, "failed": failed, "reaped": reaped}


async def queue_summary(db) -> dict[str, int]:
    """Return safe aggregate queue counts for the admin monitoring dashboard."""
    pending = await db.indexnow_outbox.count_documents({"status": "pending"})
    processing = await db.indexnow_outbox.count_documents({"status": "processing"})
    failed = await db.indexnow_outbox.count_documents({"status": "failed"})
    return {"pending": pending, "processing": processing, "failed": failed}


# ---------------------------------------------------------------
# Reaudit 2026-12-12 S1 layers 3/5/6: Bing SubmitUrlBatch, Yandex
# recrawl, Google Indexing API (JobPosting ONLY). Every layer is
# env-key gated and FAILS CLOSED: no key -> {"status": "disabled"}
# and zero network calls. Nothing here claims a URL was indexed —
# only that a submission was accepted by the engine's API.
# ---------------------------------------------------------------
import os as _os

BING_SUBMIT_BATCH_ENDPOINT = (
    "https://ssl.bing.com/webmaster/api.svc/json/SubmitUrlBatch")
BING_MAX_URLS = 500
YANDEX_RECRAWL_ENDPOINT = (
    "https://api.webmaster.yandex.net/v4/user/{user_id}"
    "/hosts/{host_id}/recrawl/queue")
YANDEX_MAX_URLS = 20
GOOGLE_INDEXING_ENDPOINT = (
    "https://indexing.googleapis.com/v3/urlNotifications:publish")
GOOGLE_INDEXING_MAX_URLS = 100  # default quota is 200/day; stay under


def indexing_layers_status(env=None) -> dict:
    """Honest per-layer readiness from env only (never probes)."""
    e = _os.environ if env is None else env
    return {
        "indexnow": {"configured": True,
                     "note": "key minted/stored server-side"},
        "bing_submit_url_batch": {
            "configured": bool(str(e.get("BING_WEBMASTER_API_KEY")
                                   or "").strip()),
            "env": "BING_WEBMASTER_API_KEY"},
        "yandex_recrawl": {
            "configured": bool(
                str(e.get("YANDEX_WEBMASTER_TOKEN") or "").strip()
                and str(e.get("YANDEX_WEBMASTER_USER_ID") or "").strip()
                and str(e.get("YANDEX_WEBMASTER_HOST_ID") or "").strip()),
            "env": "YANDEX_WEBMASTER_TOKEN + _USER_ID + _HOST_ID"},
        "google_indexing_jobs_only": {
            "configured": bool(
                str(e.get("GOOGLE_INDEXING_SERVICE_ACCOUNT_JSON")
                    or "").strip()),
            "env": "GOOGLE_INDEXING_SERVICE_ACCOUNT_JSON",
            "scope": "JobPosting pages only — never marketplace "
                     "listings (Google policy)"},
    }


async def submit_bing_batch(urls, host, *, env=None, timeout=10.0,
                            transport=None) -> dict:
    e = _os.environ if env is None else env
    key = str(e.get("BING_WEBMASTER_API_KEY") or "").strip()
    if not key:
        return {"status": "disabled", "submitted": 0,
                "reason": "BING_WEBMASTER_API_KEY not set"}
    urls = _normalise_urls(list(urls or []), host)[:BING_MAX_URLS]
    if not urls:
        return {"status": "skipped", "submitted": 0}
    try:
        async with httpx.AsyncClient(timeout=timeout,
                                     transport=transport) as client:
            response = await client.post(
                BING_SUBMIT_BATCH_ENDPOINT,
                params={"apikey": key},
                json={"siteUrl": f"https://{host}", "urlList": urls})
        ok = response.status_code == 200
        return {"status": response.status_code,
                "submitted": len(urls) if ok else 0}
    except Exception as exc:
        logger.warning("[BingBatch] delivery failed: %s", type(exc).__name__)
        return {"status": "network_error", "submitted": 0}


async def submit_yandex_recrawl(urls, host, *, env=None, timeout=10.0,
                                transport=None) -> dict:
    e = _os.environ if env is None else env
    token = str(e.get("YANDEX_WEBMASTER_TOKEN") or "").strip()
    user_id = str(e.get("YANDEX_WEBMASTER_USER_ID") or "").strip()
    host_id = str(e.get("YANDEX_WEBMASTER_HOST_ID") or "").strip()
    if not (token and user_id and host_id):
        return {"status": "disabled", "submitted": 0,
                "reason": "YANDEX_WEBMASTER_* env not set"}
    urls = _normalise_urls(list(urls or []), host)[:YANDEX_MAX_URLS]
    if not urls:
        return {"status": "skipped", "submitted": 0}
    endpoint = YANDEX_RECRAWL_ENDPOINT.format(
        user_id=user_id, host_id=host_id)
    submitted, last_status = 0, None
    try:
        async with httpx.AsyncClient(timeout=timeout,
                                     transport=transport) as client:
            for url in urls:
                response = await client.post(
                    endpoint, json={"url": url},
                    headers={"Authorization": f"OAuth {token}"})
                last_status = response.status_code
                if response.status_code in (200, 202):
                    submitted += 1
                elif response.status_code == 429:
                    break  # quota: hard stop, never hammer
    except Exception as exc:
        logger.warning("[YandexRecrawl] failed: %s", type(exc).__name__)
        return {"status": "network_error", "submitted": submitted}
    return {"status": last_status, "submitted": submitted}


def _google_indexing_token(env) -> Optional[str]:
    raw = str(env.get("GOOGLE_INDEXING_SERVICE_ACCOUNT_JSON")
              or "").strip()
    if not raw:
        return None
    try:
        import json as _json

        from google.auth.transport.requests import Request as _GRequest
        from google.oauth2 import service_account as _sa
        info = _json.loads(raw)
        creds = _sa.Credentials.from_service_account_info(
            info, scopes=["https://www.googleapis.com/auth/indexing"])
        creds.refresh(_GRequest())
        return creds.token
    except Exception as exc:
        logger.warning("[GoogleIndexing] token failed: %s",
                       type(exc).__name__)
        return None


async def submit_google_job_urls(urls, host, *, env=None, timeout=10.0,
                                 transport=None, token=None) -> dict:
    """Google Indexing API — JobPosting pages ONLY.

    The caller (endpoint layer) selects URLs of job listings carrying
    JobPosting schema; this function refuses anything that is not a
    same-host listing URL and never accepts a generic URL list.
    """
    e = _os.environ if env is None else env
    if not str(e.get("GOOGLE_INDEXING_SERVICE_ACCOUNT_JSON")
               or "").strip() and not token:
        return {"status": "disabled", "submitted": 0,
                "reason": "GOOGLE_INDEXING_SERVICE_ACCOUNT_JSON not set"}
    urls = [u for u in _normalise_urls(list(urls or []), host)
            if "/listing/" in urlparse(u).path][:GOOGLE_INDEXING_MAX_URLS]
    if not urls:
        return {"status": "skipped", "submitted": 0}
    access = token or _google_indexing_token(e)
    if not access:
        return {"status": "auth_failed", "submitted": 0}
    submitted, last_status = 0, None
    try:
        async with httpx.AsyncClient(timeout=timeout,
                                     transport=transport) as client:
            for url in urls:
                response = await client.post(
                    GOOGLE_INDEXING_ENDPOINT,
                    json={"url": url, "type": "URL_UPDATED"},
                    headers={"Authorization": f"Bearer {access}"})
                last_status = response.status_code
                if response.status_code == 200:
                    submitted += 1
                elif response.status_code == 429:
                    break
    except Exception as exc:
        logger.warning("[GoogleIndexing] failed: %s", type(exc).__name__)
        return {"status": "network_error", "submitted": submitted}
    return {"status": last_status, "submitted": submitted,
            "scope": "job_posting_only"}
