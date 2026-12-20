"""
WebSocket hub for real-time chat events.

Events (JSON, over a single per-user WS connection):
  Client → Server:
    {"type": "typing",   "to": "<user_id>", "is_typing": bool}
    {"type": "read",     "convo_id": "<id>"}
    {"type": "ping"}

  Server → Client:
    {"type": "message",   "data": {<full message doc>}}
    {"type": "typing",    "from": "<user_id>", "is_typing": bool}
    {"type": "presence",  "user_id": "<id>", "online": bool, "last_seen": "iso"}
    {"type": "delivered", "convo_id": "<id>", "by": "<user_id>"}
    {"type": "read",      "convo_id": "<id>", "by": "<user_id>"}
    {"type": "pong"}
"""
from __future__ import annotations
import asyncio
import json
import logging
import math
import os
import time
import uuid
from datetime import datetime, timezone
from typing import Dict, Set, Optional

from fastapi import WebSocket

logger = logging.getLogger("haraj_plus.ws")


def _env_positive_int(name: str, default: int) -> int:
    """Deployment caps must never crash import or disable chat.

    ``hub = ChatHub()`` runs at module load, so a malformed value
    (``WS_MAX_CONNS_PER_USER=five``, an empty string, ``5.0``)
    previously raised ValueError and took the whole backend import
    down with it; ``0``/negative silently made ``at_capacity()``
    true for every user. Garbage and non-positive values fall back
    to the documented default instead."""
    try:
        value = int(str(os.environ.get(name) or "").strip())
    except (TypeError, ValueError):
        return default
    return value if value > 0 else default


def _env_positive_float(name: str, default: float) -> float:
    """Same guard for the send timeout: garbage crashed import,
    ``inf`` let one wedged socket stall fan-out forever, and a
    zero/negative timeout made ``asyncio.wait_for`` drop (and
    evict) healthy sockets on every send."""
    try:
        value = float(str(os.environ.get(name) or "").strip())
    except (TypeError, ValueError):
        return default
    return value if math.isfinite(value) and value > 0 else default


class ChatHub:
    """Local socket registry with optional Redis Pub/Sub fan-out.

    Redis is required for horizontally scaled production. Without it, the
    local registry remains a development/single-worker fallback.
    """
    def __init__(self) -> None:
        self._conns: Dict[str, Set[WebSocket]] = {}
        # A TCP socket can survive a suspended browser/app longer than the
        # client is genuinely reachable. Presence therefore requires a recent
        # application heartbeat, not merely an entry left in this map.
        self._activity: Dict[WebSocket, float] = {}
        self._presence_state: Dict[str, bool] = {}
        self._presence_ttl_seconds = 75.0
        self._lock = asyncio.Lock()
        self._redis_url = os.environ.get("REDIS_URL", "").strip()
        self._redis = None
        self._pubsub = None
        self._pubsub_client = None
        self._subscriber_task: Optional[asyncio.Task] = None
        self._instance_id = uuid.uuid4().hex
        self._channel = "hp:v1:chat:events"
        # Smoke16-B: presence fan-out targets are resolved by the
        # server (conversation partners only, block/country/ban
        # aware). No resolver => no broadcast (fail closed), never
        # the old every-connected-user blast.
        self.presence_targets = None  # async (user_id) -> [user_id]
        # Scale (2026-12-12): caps are deployment-shaped, not code.
        # Cloud Run concurrency (80/instance today) binds long before
        # 5000; a VM tier can raise WS_MAX_CONNS_GLOBAL. See
        # docs/SCALING-100K-AR.md.
        self.max_conns_per_user = _env_positive_int(
            "WS_MAX_CONNS_PER_USER", 5)
        self.max_conns_global = _env_positive_int(
            "WS_MAX_CONNS_GLOBAL", 5000)
        self.send_timeout = _env_positive_float(
            "WS_SEND_TIMEOUT_S", 5.0)
        self._presence = None  # lazy scale_layer PresenceRegistry
        self._presence_checked_at = {}

    async def _ensure_redis(self) -> None:
        if not self._redis_url or self._redis is not None:
            return
        try:
            import redis.asyncio as redis_async
            self._redis = redis_async.Redis.from_url(self._redis_url, decode_responses=True, socket_connect_timeout=1.0, socket_timeout=2.0, health_check_interval=30, max_connections=_env_positive_int("REDIS_CHAT_MAX_CONNECTIONS", 10))
            await self._redis.ping()
            # Pub/sub needs its own client with NO socket timeout:
            # a 1-2s timeout kills listen() between messages.
            self._pubsub_client = redis_async.Redis.from_url(self._redis_url, decode_responses=True, socket_connect_timeout=2.0, socket_timeout=None, health_check_interval=30, max_connections=2)
            self._subscriber_task = asyncio.create_task(self._consume_redis())
            logger.info("[ws] Redis Pub/Sub connected for cross-instance chat")
        except Exception as exc:
            logger.warning("[ws] Redis Pub/Sub unavailable; using local sockets: %s", exc)
            try:
                if self._redis is not None:
                    await self._redis.aclose()
            except Exception:
                pass
            self._redis = None
            self._pubsub = None

    async def _consume_redis(self) -> None:
        # Scale fix: previously the first Redis hiccup (or the old
        # 1s socket timeout) killed this task permanently while
        # _redis stayed non-None, so cross-instance chat silently
        # stopped until restart. Reconnect with backoff instead.
        backoff = 1.0
        while True:
            try:
                self._pubsub = self._pubsub_client.pubsub(
                    ignore_subscribe_messages=True)
                await self._pubsub.subscribe(self._channel)
                backoff = 1.0
                async for message in self._pubsub.listen():
                    if not message or message.get("type") != "message":
                        continue
                    try:
                        envelope = json.loads(message.get("data") or "{}")
                        if envelope.get("origin") == self._instance_id:
                            continue
                        target = envelope.get("target_user_id")
                        payload = envelope.get("payload") or {}
                        # Smoke16-B: "*" presence blasts are retired —
                        # a peer instance still emitting one must not
                        # resurrect the global presence leak here.
                        if target and target != "*":
                            await self._send_local(target, payload)
                    except Exception:
                        logger.debug("[ws] ignored malformed Redis event", exc_info=True)
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.warning("[ws] Redis subscriber reconnecting "
                               "in %.0fs", backoff, exc_info=True)
                await asyncio.sleep(backoff)
                backoff = min(30.0, backoff * 2)

    async def _publish(self, target_user_id: str, payload: dict, exclude_user_id: Optional[str] = None) -> None:
        if self._redis is None:
            return
        envelope = {"origin": self._instance_id, "target_user_id": target_user_id, "exclude_user_id": exclude_user_id, "payload": payload}
        try:
            await self._redis.publish(self._channel, json.dumps(envelope, ensure_ascii=False, default=str))
        except Exception:
            logger.debug("[ws] Redis publish failed; local delivery remains active", exc_info=True)

    def connection_count(self, user_id: Optional[str] = None) -> int:
        if user_id is not None:
            return len(self._conns.get(user_id) or ())
        return sum(len(v) for v in self._conns.values())

    def at_capacity(self, user_id: str) -> bool:
        return (self.connection_count(user_id)
                >= self.max_conns_per_user
                or self.connection_count() >= self.max_conns_global)

    async def connect(self, user_id: str, ws: WebSocket) -> bool:
        await self._ensure_redis()
        async with self._lock:
            if self.at_capacity(user_id):
                return False
            was_online = self._presence_state.get(user_id, False)
            self._conns.setdefault(user_id, set()).add(ws)
            self._activity[ws] = time.monotonic()
            self._presence_state[user_id] = True
        registry = self._presence_registry()
        if registry is not None:
            await registry.heartbeat(user_id)
        if not was_online:
            await self._broadcast_presence(user_id, True)
        return True

    async def touch(self, user_id: str, ws: WebSocket) -> None:
        """Record a live client heartbeat or event for an active socket."""
        became_online = False
        async with self._lock:
            if ws in self._conns.get(user_id, set()):
                became_online = not self._presence_state.get(user_id, False)
                self._activity[ws] = time.monotonic()
                self._presence_state[user_id] = True
        # Refresh fleet presence (throttled): connect-only
        # heartbeat would expire under a long-lived socket and
        # presence-directed publish would skip a live user.
        now = time.monotonic()
        if now - self._presence_checked_at.get(user_id, 0) > 30:
            self._presence_checked_at[user_id] = now
            registry = self._presence_registry()
            if registry is not None:
                await registry.heartbeat(user_id)
        if became_online:
            await self._broadcast_presence(user_id, True)

    async def disconnect(self, user_id: str, ws: WebSocket, db) -> None:
        async with self._lock:
            self._activity.pop(ws, None)
            conns = self._conns.get(user_id)
            if conns:
                conns.discard(ws)
                if not conns:
                    self._conns.pop(user_id, None)
        if not self.is_online(user_id):
            self._presence_state[user_id] = False
            ts = datetime.now(timezone.utc).isoformat()
            try:
                await db.users.update_one({"id": user_id}, {"$set": {"last_seen": ts}})
            except Exception:
                pass
            await self._broadcast_presence(user_id, False, last_seen=ts)

    def is_online(self, user_id: str) -> bool:
        now = time.monotonic()
        conns = self._conns.get(user_id, set())
        return any(now - self._activity.get(ws, 0.0) <= self._presence_ttl_seconds for ws in conns)

    async def expire_inactive(self, db) -> None:
        """Broadcast offline state for sockets whose heartbeat expired.

        The socket remains registered so a late mobile heartbeat can restore
        presence without a forced disconnect, but it cannot count as online.
        """
        now = time.monotonic()
        async with self._lock:
            expired_users = [
                uid for uid, conns in self._conns.items()
                if self._presence_state.get(uid, False)
                and not any(now - self._activity.get(ws, 0.0) <= self._presence_ttl_seconds for ws in conns)
            ]
            for uid in expired_users:
                self._presence_state[uid] = False
        for uid in expired_users:
            ts = datetime.now(timezone.utc).isoformat()
            try:
                await db.users.update_one({"id": uid}, {"$set": {"last_seen": ts}})
            except Exception:
                pass
            await self._broadcast_presence(uid, False, last_seen=ts)

    async def _send_local(self, user_id: str, payload: dict) -> int:
        now = time.monotonic()
        conns = [ws for ws in self._conns.get(user_id, ()) if now - self._activity.get(ws, 0.0) <= self._presence_ttl_seconds]
        if not conns:
            return 0
        text = json.dumps(payload, ensure_ascii=False, default=str)

        async def _one(ws):
            # Smoke16-B: one wedged socket must not stall the
            # sender's request / fan-out for everyone else. Scale:
            # sockets are sent in parallel, not sequentially.
            await asyncio.wait_for(ws.send_text(text),
                                   timeout=self.send_timeout)
            return ws
        results = await asyncio.gather(
            *[_one(ws) for ws in conns], return_exceptions=True)
        delivered = sum(1 for r in results
                        if not isinstance(r, BaseException))
        stale = [ws for ws, r in zip(conns, results)
                 if isinstance(r, BaseException)]
        if stale:
            async with self._lock:
                current = self._conns.get(user_id, set())
                for ws in stale:
                    current.discard(ws)
                if not current:
                    self._conns.pop(user_id, None)
        return delivered

    def _presence_registry(self):
        if self._presence is None:
            try:
                import scale_layer
                self._presence = scale_layer.get_presence()
            except Exception:
                self._presence = False
        return self._presence or None

    async def send_to_user(self, user_id: str, payload: dict) -> int:
        await self._ensure_redis()
        delivered = await self._send_local(user_id, payload)
        # Presence-directed fan-out: if the target has no socket on
        # ANY instance, publishing only burns deserialize CPU on
        # every instance. Unknown (Redis down) => publish anyway;
        # never drop on uncertainty. Opt-in until presence
        # heartbeats are proven in production.
        if os.environ.get("WS_PRESENCE_DIRECTED") == "1" \
                and self._redis is not None:
            registry = self._presence_registry()
            if registry is not None:
                online = await registry.is_online(user_id)
                if online is False:
                    return delivered
        await self._publish(user_id, payload)
        return delivered

    async def _broadcast_local(self, payload: dict, exclude_user: Optional[str] = None) -> None:
        peers = [uid for uid in self._conns.keys() if uid != exclude_user]
        for peer in peers:
            await self._send_local(peer, payload)

    async def _broadcast_presence(self, user_id: str, online: bool, last_seen: Optional[str] = None) -> None:
        """Smoke16-B: presence goes ONLY to conversation partners
        (server-resolved, block/country/ban aware). The old code
        blasted every connected user — anyone online learned every
        other user's online/last-seen transitions in real time."""
        if self.presence_targets is None:
            return
        try:
            targets = await self.presence_targets(user_id)
        except Exception:
            logger.debug("[ws] presence target resolve failed",
                         exc_info=True)
            return
        payload = {"type": "presence", "user_id": user_id, "online": online}
        if last_seen:
            payload["last_seen"] = last_seen
        for target in dict.fromkeys(targets or []):
            if target and target != user_id:
                await self._send_local(target, payload)
                await self._publish(target, payload)


hub = ChatHub()
