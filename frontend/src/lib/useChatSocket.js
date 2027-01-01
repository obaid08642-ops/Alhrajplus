import { useEffect, useRef, useState, useCallback } from "react";
import { useAuth } from "@/contexts/AuthContext";
import api, { API_BASE, tokenStore, refreshSession } from "@/lib/api";
import {
    callSignalRestRequest,
    enqueueReplayable,
    isSocketEvent,
    serializeSocketEvent,
    translateServerCallEvent,
} from "./chatSocketQueue";
import { translateServerChatEvent, receiptsSocketFrame } from "./chatContract";

export function websocketOriginFromApiBase(apiBase = API_BASE, pageOrigin = "") {
    const origin = pageOrigin
        || (typeof window !== "undefined" ? window.location.origin : "");
    // Relative /api rides the Pages proxy for HTTP, but a WebSocket
    // upgrade through that proxy is not guaranteed — connect straight
    // to the API host on the production site (cookie is scoped to
    // .shaary.net, Origin www is CORS-allowed server-side).
    if (!/^https?:\/\//i.test(apiBase)) {
        try {
            const host = new URL(origin).hostname.toLowerCase();
            if (host === "shaary.net" || host === "www.shaary.net") {
                return "wss://api.shaary.net";
            }
        } catch (_) { /* fall through to same-origin */ }
    }
    const absoluteApiBase = /^https?:\/\//i.test(apiBase) ? apiBase : `${origin}${apiBase}`;
    return absoluteApiBase.replace(/\/api\/?$/, "").replace(/^http/i, "ws");
}

/**
 * Single shared WebSocket connection for chat real-time events.
 *
 * Reconnects automatically with exponential backoff (max 30s). Pings every
 * 25s to keep the connection alive through Render/Vercel idle timeouts.
 *
 * Returns:
 *   {
 *     send(eventObj),               // queue or send
 *     connected,                    // bool
 *     subscribe(type, handler),     // returns unsubscribe()
 *   }
 */
export function useChatSocket(conversationId) {
    // Workers ChatDO is per-conversation: a socket without
    // conversation_id is rejected (400) and never delivers. Thread
    // callers pass it; global consumers (bell) use polling + push.
    const convoId = typeof conversationId === "string"
        && /^[A-Za-z0-9_-]{1,256}$/.test(conversationId)
        ? conversationId : "";
    const { user } = useAuth();
    const wsRef = useRef(null);
    const handlersRef = useRef(new Map()); // type → Set<handler>
    const reconnectAttempt = useRef(0);
    const pingTimer = useRef(null);
    const reconnectTimer = useRef(null);
    const outboundQueue = useRef([]);
    const [connected, setConnected] = useState(false);
    // "auth" = session refresh was rejected: reconnecting can never
    // succeed, so stop and let the UI ask for sign-in instead of
    // showing "reconnecting" forever.
    const [connectionError, setConnectionError] = useState(null);
    const userId = user?.id;
    const connectRef = useRef(null);
    const activeRef = useRef(false);

    const dispatch = useCallback((event) => {
        if (!isSocketEvent(event)) return;
        const translated = translateServerCallEvent(event)
            || translateServerChatEvent(event);
        if (translated) event = translated;
        const set = handlersRef.current.get(event.type);
        if (set) set.forEach((h) => { try { h(event); } catch (_) {} });
        const wildcard = handlersRef.current.get("*");
        if (wildcard) wildcard.forEach((h) => { try { h(event); } catch (_) {} });
    }, []);

    const scheduleReconnect = useCallback(() => {
        if (!activeRef.current || reconnectTimer.current) return;
        // Bounded: a dead session / blocked upgrade must not retry
        // forever. REST polling already covers the thread; reopening
        // it (or a fresh login) resets the counter via the effect.
        if (reconnectAttempt.current >= 10) { setConnectionError("exhausted"); return; }
        reconnectAttempt.current += 1;
        const attempt = Math.min(reconnectAttempt.current, 6);
        const delay = Math.min(1000 * 2 ** attempt, 30000); // 2s,4s,8s,16s,30s cap
        reconnectTimer.current = setTimeout(async () => {
            reconnectTimer.current = null;
            if (!activeRef.current) return;
            // The access cookie lives 1h and a WebSocket bypasses the
            // axios 401-refresh interceptor: refresh it before the
            // retry, otherwise every reconnect is a fresh 401.
            const refreshed = await refreshSession().catch(() => null);
            if (!activeRef.current) return;
            if (refreshed === false) { setConnectionError("auth"); return; }
            connectRef.current?.();
        }, delay);
    }, []);

    const connectingRef = useRef(false);
    const connect = useCallback(async () => {
        if (!activeRef.current || !userId || !convoId) return;
        if (connectingRef.current) return;
        const existing = wsRef.current;
        if (existing && (existing.readyState === WebSocket.CONNECTING
            || existing.readyState === WebSocket.OPEN)) return;
        connectingRef.current = true;
        // Scoped WS ticket (post-747): the server mints a 60s
        // chat:<conversation> credential so the full access token
        // never rides a socket URL (logs/history). Fall back to the
        // legacy cookie/token upgrade only if ticket minting fails
        // (older server, transient error) so realtime never breaks.
        let ticket = null;
        try {
            const { data } = await api.post("/ws/ticket", {
                scope: "chat", conversation_id: convoId,
            });
            if (data && typeof data.ticket === "string"
                && /^[A-Za-z0-9._-]{16,4096}$/.test(data.ticket)) {
                ticket = data.ticket;
            }
        } catch (_) { /* legacy fallback below */ }
        connectingRef.current = false;
        if (!activeRef.current) return;
        const current = wsRef.current;
        if (current && (current.readyState === WebSocket.CONNECTING
            || current.readyState === WebSocket.OPEN)) return;
        const token = ticket ? null : tokenStore.getAccess();

        // Derive the WebSocket origin from API_BASE. This keeps runtime
        // config.js overrides from splitting HTTP and real-time traffic.
        const url = `${websocketOriginFromApiBase()}/api/ws/chat?conversation_id=${encodeURIComponent(convoId)}` +
            (ticket ? `&ticket=${encodeURIComponent(ticket)}`
                : token ? `&token=${encodeURIComponent(token)}` : "");
        let ws;
        try {
            ws = new WebSocket(url);
        } catch (_) {
            scheduleReconnect();
            return;
        }
        wsRef.current = ws;

        ws.onopen = () => {
            if (wsRef.current !== ws || !activeRef.current) return;
            setConnected(true);
            setConnectionError(null);
            reconnectAttempt.current = 0;
            const queued = outboundQueue.current.splice(0, outboundQueue.current.length);
            queued.forEach((event) => {
                const wire = event && event.type === "read"
                    ? receiptsSocketFrame(event.seq) : event;
                if (!wire) return;
                const payload = serializeSocketEvent(wire);
                if (payload === null) return;
                try { if (ws.readyState === WebSocket.OPEN) ws.send(payload); } catch (_) {}
            });
            // Keep-alive ping every 25s (avoids idle proxies dropping us)
            if (pingTimer.current) clearInterval(pingTimer.current);
            pingTimer.current = setInterval(() => {
                if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
                    try { ws.send(JSON.stringify({ type: "ping" })); } catch (_) {}
                }
            }, 25000);
        };
        ws.onmessage = (e) => {
            if (wsRef.current !== ws) return;
            try {
                dispatch(JSON.parse(e.data));
            } catch (_) {}
        };
        ws.onclose = () => {
            // A stale socket (unmounted, or replaced after a user switch)
            // must never schedule a reconnect: that orphan socket would
            // dispatch every chat event a second time.
            if (wsRef.current !== ws) return;
            wsRef.current = null;
            setConnected(false);
            if (pingTimer.current) { clearInterval(pingTimer.current); pingTimer.current = null; }
            scheduleReconnect();
        };
        ws.onerror = () => {
            try { ws.close(); } catch (_) {}
        };
    }, [userId, convoId, dispatch, scheduleReconnect]);

    connectRef.current = connect;

    useEffect(() => {
        activeRef.current = true;
        connect();
        return () => {
            activeRef.current = false;
            if (pingTimer.current) { clearInterval(pingTimer.current); pingTimer.current = null; }
            if (reconnectTimer.current) { clearTimeout(reconnectTimer.current); reconnectTimer.current = null; }
            reconnectAttempt.current = 0;
            // Queued signals belong to this user/session; never replay
            // them under the next account on this device.
            outboundQueue.current = [];
            const ws = wsRef.current;
            wsRef.current = null;
            if (ws) {
                ws.onopen = null;
                ws.onmessage = null;
                ws.onclose = null;
                ws.onerror = null;
                try { ws.close(); } catch (_) {}
            }
            setConnected(false);
        };
    }, [userId, connect]);

    const signalChainRef = useRef(Promise.resolve());
    const send = useCallback((obj) => {
        // Call signalling rides REST (persisted for push-opened
        // callees; DO socket only accepts {op} frames), serialized
        // through a chain so ICE order is preserved.
        if (obj && typeof obj === "object"
            && typeof obj.type === "string" && obj.type.startsWith("call_")) {
            if (obj.type === "call_invite") return true; // POST /voice/calls rang them
            const req = callSignalRestRequest(obj,
                `sig-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);
            if (!req) return false;
            signalChainRef.current = signalChainRef.current
                .then(() => api.post(req.path, req.body))
                .catch(() => {});
            return true;
        }
        if (obj && typeof obj === "object" && obj.type === "typing") {
            const ws = wsRef.current;
            if (ws && ws.readyState === WebSocket.OPEN) {
                try {
                    ws.send(JSON.stringify({ op: "typing",
                        typing: obj.is_typing !== false,
                        kind: obj.kind === "recording" ? "recording" : "typing" }));
                    return true;
                } catch (_) {}
            }
            return false;
        }
        // S11: read receipts ride the DO receipts op with the seq
        // watermark; the legacy {type:"read"} frame was rejected as
        // op_invalid, so ticks/unread never advanced.
        if (obj && typeof obj === "object" && obj.type === "read") {
            const frame = receiptsSocketFrame(obj.seq);
            if (!frame) return false;
            const ws = wsRef.current;
            if (ws && ws.readyState === WebSocket.OPEN) {
                try { ws.send(JSON.stringify(frame)); return true; } catch (_) {}
            }
            outboundQueue.current = enqueueReplayable(outboundQueue.current, obj);
            return false;
        }
        const payload = serializeSocketEvent(obj);
        if (payload === null) return false;
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
            try { ws.send(payload); return true; } catch (_) {}
        }
        // Text/media chat messages use the idempotent REST endpoint. Retain
        // only control and call signals; ICE candidates must all remain ordered.
        outboundQueue.current = enqueueReplayable(outboundQueue.current, obj);
        return false;
    }, []);

    const subscribe = useCallback((type, handler) => {
        if (typeof type !== "string" || !type || typeof handler !== "function") return () => {};
        if (!handlersRef.current.has(type)) handlersRef.current.set(type, new Set());
        handlersRef.current.get(type).add(handler);
        return () => {
            const set = handlersRef.current.get(type);
            if (set) {
                set.delete(handler);
                if (set.size === 0) handlersRef.current.delete(type);
            }
        };
    }, []);

    const retryNow = useCallback(() => {
        setConnectionError(null);
        reconnectAttempt.current = 0;
        if (reconnectTimer.current) {
            clearTimeout(reconnectTimer.current);
            reconnectTimer.current = null;
        }
        refreshSession(true).catch(() => null).then(() => {
            if (activeRef.current) connectRef.current?.();
        });
    }, []);

    return { send, connected, subscribe, connectionError, retryNow };
}
