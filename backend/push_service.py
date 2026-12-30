"""
Unified Push Notifications module.

Supports two delivery channels:
  * Expo  — mobile (iOS/Android) via Expo Push Service.
  * Web   — desktop/mobile browsers via VAPID Web Push (RFC 8030).

The send_push_to_users() helper fans out to both based on the tokens stored
for each user, so callers never need to think about which channel a user has.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import base64
from typing import Iterable, Optional

import httpx
from pywebpush import webpush, WebPushException

logger = logging.getLogger("shaary.push")

try:
    import notification_engine as _notif_engine
except Exception:  # pragma: no cover - standalone import guard
    _notif_engine = None


def _lane_for(data: Optional[dict], explicit: Optional[str]) -> str:
    """Priority lane for one push (notification_engine policy).
    Explicit lane wins; otherwise classify by payload type; a
    payload already stamped with a lane (server payload) is
    honoured. Falls back to normal if the engine is unavailable
    — never bulk, so a broken import cannot deprioritise chat."""
    data = data or {}
    candidate = explicit or data.get("lane")
    if _notif_engine is None:
        return candidate if candidate in ("critical", "normal",
                                          "bulk") else "normal"
    return _notif_engine.classify_lane(
        data.get("type") or "", explicit=candidate)


def _policy_for(lane: str) -> dict:
    if _notif_engine is not None:
        return _notif_engine.lane_policy(lane)
    return {"expo_priority": "high" if lane == "critical"
            else "normal", "web_urgency": "high"
            if lane == "critical" else "normal",
            "ttl_seconds": 86400}

EXPO_API = "https://exp.host/--/api/v2/push/send"
EXPO_ACCESS_TOKEN = os.environ.get("EXPO_ACCESS_TOKEN", "").strip()
VAPID_PUBLIC_KEY = os.environ.get("VAPID_PUBLIC_KEY", "").strip()
VAPID_PRIVATE_KEY = os.environ.get("VAPID_PRIVATE_KEY", "").replace("\\n", "\n").strip()
try:
    import site_config as _site_cfg
    _DEFAULT_VAPID_CLAIM = f"mailto:admin@{_site_cfg.apex_host()}"
except Exception:  # pragma: no cover - standalone import guard
    _DEFAULT_VAPID_CLAIM = "mailto:admin@shaary.net"  # documented fallback
VAPID_CLAIM_EMAIL = os.environ.get("VAPID_CLAIM_EMAIL", _DEFAULT_VAPID_CLAIM).strip()


# ---------- Expo ----------
async def _send_expo(tokens: list[str], title: str, body: str, data: dict, image: Optional[str] = None, lane: str = "normal") -> tuple[int, list[str]]:
    """Send via Expo and return (accepted_count, dead_tokens).

    Audit P1: the previous implementation incremented the counter by chunk
    size without ever reading Expo's response, so every delivery metric was
    fabricated and DeviceNotRegistered tokens accumulated forever. Expo
    returns one ticket per message; only "ok" tickets count as sent, and
    DeviceNotRegistered tokens are returned so the caller can delete them.
    """
    if not tokens:
        return 0, []
    sent = 0
    dead: list[str] = []
    chunks = [tokens[i : i + 100] for i in range(0, len(tokens), 100)]
    expo_headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if EXPO_ACCESS_TOKEN:
        expo_headers["Authorization"] = f"Bearer {EXPO_ACCESS_TOKEN}"
    for chunk in chunks:
        policy = _policy_for(lane)
        def _msg(t):
            m = {
                "to": t,
                "sound": "default",
                "title": title,
                "body": body,
                "data": data,
                # Priority lane: only critical spends the
                # provider's high-priority quota; channel stays
                # the owner's MAX-importance default in all lanes.
                "priority": policy["expo_priority"],
                "ttl": policy["ttl_seconds"],
                "channelId": "default",
            }
            if image:
                m["richContent"] = {"image": image}
                m["mutableContent"] = True
            return m
        messages = [_msg(t) for t in chunk]
        try:
            async with httpx.AsyncClient(timeout=15.0) as cx:
                resp = await cx.post(EXPO_API, json=messages, headers=expo_headers)
            if resp.status_code != 200:
                logger.warning(f"[push.expo] HTTP {resp.status_code}; chunk of {len(chunk)} not counted")
                continue
            tickets = (resp.json() or {}).get("data") or []
            if len(tickets) != len(chunk):
                logger.warning(f"[push.expo] ticket count {len(tickets)} != chunk {len(chunk)}; counting tickets only")
            for token, ticket in zip(chunk, tickets):
                if (ticket or {}).get("status") == "ok":
                    sent += 1
                else:
                    err = ((ticket or {}).get("details") or {}).get("error")
                    if err == "DeviceNotRegistered":
                        dead.append(token)
                    logger.warning(f"[push.expo] ticket error for token: {err or (ticket or {}).get('message')}")
        except Exception as e:
            logger.warning(f"[push.expo] {e}")
    return sent, dead


# ---------- Web Push (VAPID) ----------
_WEB_PUSH_HOSTS = ("fcm.googleapis.com", "web.push.apple.com",
                   "updates.push.services.mozilla.com")


def _valid_web_push_endpoint(endpoint) -> bool:
    """SSRF guard (smoke round 8): only real push-service hosts.

    Mirrors server._valid_web_push_endpoint so legacy/hostile rows
    already in the DB can never make the server POST internally.
    """
    try:
        from urllib.parse import urlparse
        parsed = urlparse(str(endpoint or ""))
        # .port/.hostname raise ValueError on malformed legacy rows
        # (e.g. :abc / :99999); they must read as invalid, not crash
        # the send lane before its own try/except.
        host = (parsed.hostname or "").lower()
        port = parsed.port
        userinfo = parsed.username or parsed.password
    except Exception:
        return False
    if parsed.scheme != "https" or userinfo:
        return False
    if port not in (None, 443):
        return False
    return (host in _WEB_PUSH_HOSTS
            or host.endswith(".push.services.mozilla.com")
            or host.endswith(".notify.windows.com"))


def _send_web_sync(subscription: dict, payload: dict, lane: str = "normal", collapse: Optional[str] = None) -> bool:
    """Synchronous webpush call — runs in a worker thread."""
    if not (VAPID_PRIVATE_KEY and VAPID_CLAIM_EMAIL):
        return False
    if not _valid_web_push_endpoint((subscription or {}).get("endpoint")):
        logger.warning("[push.web] refused non-push-service endpoint")
        return False
    try:
        policy = _policy_for(lane)
        headers = {"Urgency": policy["web_urgency"]}
        if collapse:
            # RFC 8030 Topic: a newer notice about the same
            # entity replaces the undelivered older one.
            headers["Topic"] = collapse
        webpush(
            subscription_info=subscription,
            data=json.dumps(payload, ensure_ascii=False),
            vapid_private_key=VAPID_PRIVATE_KEY,
            vapid_claims={"sub": VAPID_CLAIM_EMAIL},
            ttl=policy["ttl_seconds"],
            headers=headers,
        )
        return True
    except WebPushException as e:
        # 410 / 404 → subscription expired; caller should remove from DB
        sc = getattr(e.response, "status_code", None)
        if sc in (404, 410):
            raise _WebPushGone() from e
        logger.warning(f"[push.web] {e}")
        return False
    except Exception as e:
        logger.warning(f"[push.web] {e}")
        return False


class _WebPushGone(Exception):
    pass


async def _send_web(subscriptions: list[dict], payload: dict, on_gone=None, lane: str = "normal", collapse: Optional[str] = None) -> int:
    # Bounded concurrency (audit P1): the old sequential loop made large
    # broadcasts O(n) blocking fan-outs. 20 in flight is safe for providers.
    sem = asyncio.Semaphore(20)

    async def _one(sub) -> bool:
        if not sub or "endpoint" not in sub:
            return False
        async with sem:
            try:
                return bool(await asyncio.to_thread(
                    _send_web_sync, sub, payload, lane, collapse))
            except _WebPushGone:
                if on_gone:
                    try:
                        await on_gone(sub.get("endpoint"))
                    except Exception:
                        pass
                return False

    results = await asyncio.gather(*(_one(sub) for sub in subscriptions))
    return sum(1 for ok in results if ok)


# ---------- Preference resolution ----------
# A pref split out of an older shared key inherits that key's value until
# the user sets the new key explicitly: listing Q&A used to ride on
# "comments", so a user who turned comments off must not suddenly start
# receiving Q&A push just because the keys were separated. Once
# "listing_questions" is stored (True or False) it is fully independent.
# Smoke15-A canonical notification prefs: ONE key set for both
# endpoints (/push/preferences and /users/me/notifications/settings)
# and every pref_key sender. ``deals`` is retained as the
# auction/deal-notification key (web label: deals + auctions);
# category_new_listing rides ``category_alerts``, price drops
# ``price_alerts``, job-application updates ``jobs``.
CANONICAL_NOTIFICATION_PREFS = (
    "messages", "listing_status", "deals", "watchlist", "broadcasts",
    "comments", "listing_questions", "price_alerts",
    "category_alerts", "jobs",
)
# Keys split out of an older shared key inherit it until set
# explicitly: listing Q&A rode "comments"; category alerts and
# auction/deal alerts rode "broadcasts".
PREF_FALLBACKS = {"listing_questions": "comments",
                  "category_alerts": "broadcasts",
                  "deals": "broadcasts"}


def resolve_notification_pref(prefs: Optional[dict], pref_key: str) -> bool:
    """Effective value of one notification pref (default: on)."""
    prefs = prefs or {}
    value = prefs.get(pref_key)
    if value is None:
        fallback = PREF_FALLBACKS.get(pref_key)
        value = prefs.get(fallback) if fallback else None
    return True if value is None else bool(value)


_COUNTRY_TZ = {
    "SA": "Asia/Riyadh", "AE": "Asia/Dubai", "KW": "Asia/Kuwait",
    "QA": "Asia/Qatar", "BH": "Asia/Bahrain", "OM": "Asia/Muscat",
    "EG": "Africa/Cairo",
}


def is_quiet_hour(prefs, country, now=None) -> bool:
    """S13 quiet hours (country-local, wrap-around). Inbox rows
    still land; only push transport is suppressed. Critical lane
    (incoming calls) bypasses at the caller."""
    prefs = prefs or {}
    start, end = prefs.get("quiet_start"), prefs.get("quiet_end")
    if not (type(start) is int and type(end) is int
            and 0 <= start <= 23 and 0 <= end <= 23 and start != end):
        return False
    try:
        from datetime import datetime, timezone
        from zoneinfo import ZoneInfo
        moment = now or datetime.now(timezone.utc)
        hour = moment.astimezone(
            ZoneInfo(_COUNTRY_TZ.get(str(country or "").upper(),
                                     "Asia/Riyadh"))).hour
    except Exception:
        return False
    if start < end:
        return start <= hour < end
    return hour >= start or hour < end


def _opted_out_query(uids: list, pref_key: str) -> dict:
    """Users among `uids` whose effective `pref_key` value is off."""
    fallback = PREF_FALLBACKS.get(pref_key)
    if not fallback:
        return {"id": {"$in": uids}, f"notification_prefs.{pref_key}": False}
    # {field: None} matches a missing or null field in MongoDB.
    return {"id": {"$in": uids}, "$or": [
        {f"notification_prefs.{pref_key}": False},
        {f"notification_prefs.{pref_key}": None,
         f"notification_prefs.{fallback}": False},
    ]}


# ---------- Unified ----------
async def send_push_to_users(
    db,
    user_ids: Iterable[str],
    *,
    title: str,
    body: str,
    url: str = "",
    data: Optional[dict] = None,
    pref_key: Optional[str] = None,
    image: Optional[str] = None,
    lane: Optional[str] = None,
) -> dict:
    """Fan out push to every Expo + Web token registered for the given users.

    `pref_key`: if set, users whose `notification_prefs.<pref_key>` is `False`
    will be skipped. Defaults: all prefs True.
    `url`: deep-link target. Web service-worker uses it on notification click;
    mobile clients should read it from `data.url`.
    `image`: optional HTTPS image URL — Expo supports it via `richContent.image`,
    web push relays it through `data.image` so the SW can render it.
    `lane`: notification priority lane (critical/normal/bulk);
    derived from `data["type"]`/`data["lane"]` when omitted.
    """
    lane = _lane_for(data, lane)
    uids = [u for u in {*user_ids} if u]
    if not uids:
        return {"expo": 0, "web": 0, "lane": lane}

    # Axis-2: banned accounts never receive push; a global
    # notifications_enabled=False opt-out suppresses every
    # pref-governed push (events + marketing + broadcasts).
    # pref_key=None is reserved for explicit self/admin test pushes,
    # which the requester just asked for, so the global opt-out is
    # not applied there — but banned still is.
    _blocked_q = {"id": {"$in": uids}, "$or": [{"banned": True}]}
    if pref_key:
        _blocked_q["$or"].append({"notifications_enabled": False})
    _blocked_rows = await db.users.find(
        _blocked_q, {"_id": 0, "id": 1}).to_list(length=len(uids))
    if _blocked_rows:
        _blocked = {u["id"] for u in _blocked_rows}
        uids = [u for u in uids if u not in _blocked]
    if pref_key and uids:
        # Filter out users who opted out of this pref
        opted_out = await db.users.find(
            _opted_out_query(uids, pref_key),
            {"_id": 0, "id": 1},
        ).to_list(length=len(uids))
        if opted_out:
            blocked = {u["id"] for u in opted_out}
            uids = [u for u in uids if u not in blocked]
    if uids and lane != "critical":
        _quiet_rows = await db.users.find(
            {"id": {"$in": uids}},
            {"_id": 0, "id": 1, "country_code": 1,
             "notification_prefs": 1}).to_list(length=len(uids))
        _quiet = {u["id"] for u in _quiet_rows
                  if is_quiet_hour(u.get("notification_prefs"),
                                   u.get("country_code"))}
        if _quiet:
            uids = [u for u in uids if u not in _quiet]
    if not uids:
        return {"expo": 0, "web": 0, "lane": lane}

    payload_data = {**(data or {}), "url": url, "title": title,
                    "body": body, "lane": lane}
    collapse = payload_data.get("collapse_key") or (
        _notif_engine.collapse_key(payload_data.get("type") or "",
                                   payload_data)
        if _notif_engine is not None else None)
    if collapse:
        payload_data["collapse_key"] = collapse
    if image:
        payload_data["image"] = image

    docs = await db.push_tokens.find(
        {"user_id": {"$in": uids}},
        {"_id": 0, "expo_token": 1, "web_subscription": 1, "kind": 1},
    ).to_list(length=10000)

    expo_tokens = [d["expo_token"] for d in docs if d.get("kind") == "expo" and d.get("expo_token")]
    web_subs = [d["web_subscription"] for d in docs if d.get("kind") == "web" and d.get("web_subscription")]

    async def _on_gone(endpoint: str):
        await db.push_tokens.delete_one({"kind": "web", "web_subscription.endpoint": endpoint})

    (expo_sent, expo_dead), web_sent = await asyncio.gather(
        _send_expo(expo_tokens, title, body, payload_data,
                   image=image, lane=lane),
        _send_web(web_subs, {"title": title, "body": body, "url": url, "image": image, "data": payload_data}, _on_gone, lane=lane, collapse=collapse),
    )
    if expo_dead:
        try:
            await db.push_tokens.delete_many({"kind": "expo", "expo_token": {"$in": expo_dead}})
        except Exception:
            logger.warning("[push.expo] failed to prune dead tokens")
    return {"expo": expo_sent, "web": web_sent, "lane": lane,
            "expo_dead_tokens_removed": len(expo_dead)}


def generate_vapid_keys() -> dict:
    """One-off helper — run via `python -c 'from push_service import *; print(generate_vapid_keys())'`
    to get a fresh VAPID keypair for env configuration.
    """
    from py_vapid import Vapid01
    v = Vapid01()
    v.generate_keys()
    priv_pem = v.private_pem().decode()
    # Public key URL-safe base64 (used by the browser PushManager.subscribe)
    raw_pub = v.public_key.public_bytes(
        encoding=__import__("cryptography.hazmat.primitives.serialization", fromlist=["Encoding"]).Encoding.X962,
        format=__import__("cryptography.hazmat.primitives.serialization", fromlist=["PublicFormat"]).PublicFormat.UncompressedPoint,
    )
    pub_b64 = base64.urlsafe_b64encode(raw_pub).rstrip(b"=").decode()
    return {"public": pub_b64, "private_pem": priv_pem}
