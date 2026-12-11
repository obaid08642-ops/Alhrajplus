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
import os
import time
import uuid
from datetime import datetime, timezone
from typing import Dict, Set, Optional

from fastapi import WebSocket

logger = logging.getLogger("haraj_plus.ws")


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
        self._subscriber_task: Optional[asyncio.Task] = None
        self._instance_id = uuid.uuid4().hex
        self._channel = "hp:v1:chat:events"
        # Smoke16-B: presence fan-out targets are resolved by the
        # server (conversation partners only, block/country/ban
        # aware). No resolver => no broadcast (fail closed), never
        # the old every-connected-user blast.
        self.presence_targets = None  # async (user_id) -> [user_id]
        self.max_conns_per_user = 5
        self.max_conns_global = 5000
        self.send_timeout = 5.0

    async def _ensure_redis(self) -> None:
        if not self._redis_url or self._redis is not None:
            return
        try:
            import redis.asyncio as redis_async
            self._redis = redis_async.Redis.from_url(self._redis_url, decode_responses=True, socket_connect_timeout=1.0, socket_timeout=1.0)
            await self._redis.ping()
            self._pubsub = self._redis.pubsub(ignore_subscribe_messages=True)
            await self._pubsub.subscribe(self._channel)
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
        try:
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
        except Exception as exc:
            logger.warning("[ws] Redis subscriber stopped: %s", exc)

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
        delivered = 0
        stale = []
        for ws in conns:
            try:
                # Smoke16-B: one wedged socket must not stall the
                # sender's request / fan-out for everyone else.
                await asyncio.wait_for(ws.send_text(text),
                                       timeout=self.send_timeout)
                delivered += 1
            except Exception:
                stale.append(ws)
        if stale:
            async with self._lock:
                current = self._conns.get(user_id, set())
                for ws in stale:
                    current.discard(ws)
                if not current:
                    self._conns.pop(user_id, None)
        return delivered

    async def send_to_user(self, user_id: str, payload: dict) -> int:
        await self._ensure_redis()
        delivered = await self._send_local(user_id, payload)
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
