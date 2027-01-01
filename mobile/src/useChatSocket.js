/**
 * Mobile WebSocket hook — production-ready real-time chat client.
 * Uses the native React Native WebSocket implementation (no extra deps).
 *
 * Token is read from secure storage (api.js → SecureStore). URL is derived from
 * BACKEND_URL by swapping the scheme: https → wss, http → ws.
 */
import { useEffect, useRef, useState, useCallback } from "react";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import api, { BACKEND_URL } from "./api";

const TOKEN_KEY = "hp_access_token";
import { enqueueSocketEvent, drainFreshSocketEvents, translateServerCallEvent, callSignalRestRequest } from "./socketQueue";
import { translateServerChatEvent, receiptsSocketFrame } from "./chatContract";

async function readToken() {
    try {
        if (SecureStore.isAvailableAsync && (await SecureStore.isAvailableAsync())) {
            const t = await SecureStore.getItemAsync(TOKEN_KEY);
            if (t) return t;
        }
    } catch (_) {}
    // Guard the AsyncStorage fallback like the SecureStore branch above:
    // an unguarded rejection here propagated out of connect() (called
    // fire-and-forget from useEffect/scheduleRetry), surfacing as an
    // unhandled rejection and leaving the socket disconnected with no
    // retry scheduled. undefined (vs null = no token / guest) signals a
    // transient storage failure so connect() can schedule a retry.
    return AsyncStorage.getItem(TOKEN_KEY).catch(() => undefined);
}

// Access tokens expire while the 30-day refresh token stays valid.
// REST recovers via the api.js 401 interceptor, but the socket used to
// retry forever with the same expired token (permanent "reconnecting").
// Decode exp locally; when expired/near expiry, one authenticated REST
// call forces the interceptor refresh before we read the token again.
function tokenExpiresSoon(token) {
    try {
        const part = String(token).split(".")[1];
        if (!part || typeof atob !== "function") return false;
        const json = atob(part.replace(/-/g, "+").replace(/_/g, "/"));
        const exp = JSON.parse(json)?.exp;
        return typeof exp === "number" && exp * 1000 < Date.now() + 60000;
    } catch (_) { return false; }
}

export function useChatSocket(conversationId) {
    // Workers ChatDO is per-conversation: no conversation_id = 400
    // and a socket that never delivers. Thread callers pass it.
    const convoId = typeof conversationId === "string"
        && /^[A-Za-z0-9_-]{1,256}$/.test(conversationId)
        ? conversationId : "";
    const wsRef = useRef(null);
    const handlersRef = useRef(new Map());
    const reconnect = useRef(0);
    const pingTimer = useRef(null);
    const retryTimer = useRef(null);
    const outboundQueue = useRef([]);
    const aliveRef = useRef(true);
    const connectingRef = useRef(false);
    const [connected, setConnected] = useState(false);
    const [reconnecting, setReconnecting] = useState(false);
    const everConnectedRef = useRef(false);
    const lastFrameAtRef = useRef(0);

    const dispatch = useCallback((event) => {
        // Server frames are untrusted: null/array/scalar frames and
        // non-string types must never reach handlers. Snapshot the
        // handler set so subscribe/unsubscribe during dispatch is safe.
        if (!event || typeof event !== "object" || Array.isArray(event)) return;
        if (typeof event.type !== "string" || !event.type || event.type.length > 128) return;
        const translated = translateServerCallEvent(event)
            || translateServerChatEvent(event);
        if (translated) event = translated;
        const set = handlersRef.current.get(event.type);
        if (set) [...set].forEach((h) => { try { h(event); } catch (_) {} });
    }, []);

    const connect = useCallback(async () => {
        // One in-flight attempt only: overlapping connect() calls used
        // to open parallel sockets whose stale onclose then marked the
        // live socket disconnected and scheduled spurious retries.
        if (!aliveRef.current || connectingRef.current || !convoId) return;
        connectingRef.current = true;
        try {
        let token = await readToken();
        if (!aliveRef.current) return; // unmounted while reading token
        if (typeof token === "string" && token && tokenExpiresSoon(token)) {
            // Force the REST 401->refresh path, then re-read storage.
            try { await api.get("/auth/me"); } catch (_) {}
            if (!aliveRef.current) return;
            token = await readToken();
            if (!aliveRef.current) return;
        }
        if (token === undefined) { scheduleRetry(); return; }
        // A malformed stored token (spaces/control/huge) is not a
        // credential; never put it in a socket URL.
        if (typeof token !== "string" || !token || token.length > 8192
            || /[\s\u0000-\u001f\u007f]/.test(token)) return;
        if (typeof BACKEND_URL !== "string"
            || !/^https?:\/\//i.test(BACKEND_URL.trim())) return;
        const base = BACKEND_URL.trim().replace(/\/+$/, "");
        // Scoped WS ticket (post-747, web parity): mint a 60s
        // chat:<conversation> credential over authenticated REST so
        // the full access token stops riding the socket URL. Legacy
        // token query remains only as a fallback if minting fails.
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
        if (!aliveRef.current) return;
        const url = `${base.replace(/^http/i, "ws")}/api/ws/chat?conversation_id=${encodeURIComponent(convoId)}` +
            (ticket ? `&ticket=${encodeURIComponent(ticket)}`
                : `&token=${encodeURIComponent(token)}`);
        let ws;
        try { ws = new WebSocket(url); } catch (_) { scheduleRetry(); return; }
        wsRef.current = ws;
        const isCurrent = () => aliveRef.current && wsRef.current === ws;
        ws.onopen = () => {
            if (!isCurrent()) { try { ws.close(); } catch (_) {} return; }
            setConnected(true);
            setReconnecting(false);
            everConnectedRef.current = true;
            lastFrameAtRef.current = Date.now();
            reconnect.current = 0;
            // Flush only control events that are safe to replay after a
            // reconnect. Message bodies are persisted through REST with a
            // client_message_id and are not sent through this queue.
            const queued = drainFreshSocketEvents(outboundQueue.current.splice(0, outboundQueue.current.length));
            queued.forEach(item => {
                const wire = item && item.type === "read"
                    ? receiptsSocketFrame(item.seq) : item;
                if (!wire) return;
                try { if (ws.readyState === 1) ws.send(JSON.stringify(wire)); } catch (_) {}
            });
            if (pingTimer.current) clearInterval(pingTimer.current);
            pingTimer.current = setInterval(() => {
                // Half-open socket (network switch, NAT drop): pings go
                // nowhere and no close event ever fires, so the UI sat
                // "connected" forever. The DO acks every ping; >70s
                // without any frame means dead — close to trigger retry.
                if (Date.now() - lastFrameAtRef.current > 70000) {
                    try { ws.close(); } catch (_) {}
                    return;
                }
                if (ws.readyState === 1) { try { ws.send(JSON.stringify({ type: "ping" })); } catch (_) {} }
            }, 25000);
        };
        ws.onmessage = (e) => {
            if (!isCurrent() || typeof e?.data !== "string" || e.data.length > 262144) return;
            lastFrameAtRef.current = Date.now();
            try { dispatch(JSON.parse(e.data)); } catch (_) {}
        };
        ws.onclose = () => {
            if (!isCurrent()) return; // stale socket: live one unaffected
            wsRef.current = null;
            setConnected(false);
            if (everConnectedRef.current) setReconnecting(true);
            if (pingTimer.current) { clearInterval(pingTimer.current); pingTimer.current = null; }
            scheduleRetry();
        };
        ws.onerror = () => { try { ws.close(); } catch (_) {} };
        } finally { connectingRef.current = false; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [convoId]);

    const scheduleRetry = useCallback(() => {
        if (!aliveRef.current || retryTimer.current) return;
        // Bounded: a dead session / blocked upgrade must not retry
        // forever; REST polling covers the thread meanwhile.
        if (reconnect.current >= 10) { setReconnecting(false); return; }
        reconnect.current += 1;
        const a = Math.min(reconnect.current, 6);
        retryTimer.current = setTimeout(() => { retryTimer.current = null; connect(); }, Math.min(1000 * 2 ** a, 30000));
    }, [connect]);

    // Returning to foreground: reconnect NOW instead of waiting out a
    // backoff timer scheduled while backgrounded (timers throttle).
    useEffect(() => {
        const sub = AppState.addEventListener("change", (state) => {
            if (state !== "active" || !aliveRef.current || wsRef.current) return;
            if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null; }
            reconnect.current = 0;
            connect();
        });
        return () => { try { sub.remove(); } catch (_) {} };
    }, [connect]);

    useEffect(() => {
        aliveRef.current = true;
        reconnect.current = 0;
        connect();
        return () => {
            aliveRef.current = false;
            if (pingTimer.current) clearInterval(pingTimer.current);
            if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null; }
            const ws = wsRef.current; wsRef.current = null;
            try { ws?.close(); } catch (_) {}
        };
    }, [connect]);

    const signalChainRef = useRef(Promise.resolve());
    const send = useCallback((obj) => {
        // Call signalling over REST (persisted for push-opened
        // callees); serialized so ICE order survives.
        if (obj && typeof obj === "object"
            && typeof obj.type === "string" && obj.type.startsWith("call_")) {
            if (obj.type === "call_invite") return true;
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
            if (ws && ws.readyState === 1) {
                try {
                    ws.send(JSON.stringify({ op: "typing",
                        typing: obj.is_typing !== false,
                        kind: obj.kind === "recording" ? "recording" : "typing" }));
                    return true;
                } catch (_) {}
            }
            return false;
        }
        // S11: receipts op with seq watermark (legacy {type:"read"}
        // was op_invalid on the DO; ticks never advanced).
        if (obj && typeof obj === "object" && obj.type === "read") {
            const frame = receiptsSocketFrame(obj.seq);
            if (!frame) return false;
            const ws = wsRef.current;
            if (ws && ws.readyState === 1) {
                try { ws.send(JSON.stringify(frame)); return true; } catch (_) {}
            }
            outboundQueue.current = enqueueSocketEvent(outboundQueue.current, obj);
            return false;
        }
        // Only bounded, serializable control objects may be sent or
        // queued: circular/BigInt/huge payloads used to poison the
        // outbound queue and fail every later flush.
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
        let payload;
        try { payload = JSON.stringify(obj); } catch (_) { return false; }
        if (!payload || payload.length > 65536) return false;
        const ws = wsRef.current;
        if (ws && ws.readyState === 1) {
            try { ws.send(payload); return true; } catch (_) {}
        }
        // Chat bodies use idempotent REST. Keep call/control signals while
        // reconnecting; every ICE candidate is retained in arrival order.
        outboundQueue.current = enqueueSocketEvent(outboundQueue.current, obj);
        return false;
    }, []);

    const subscribe = useCallback((type, handler) => {
        if (typeof type !== "string" || !type || type.length > 128
            || /[\u0000-\u001f\u007f]/.test(type)
            || typeof handler !== "function") return () => {};
        if (!handlersRef.current.has(type)) handlersRef.current.set(type, new Set());
        const existing = handlersRef.current.get(type);
        if (existing.size >= 100 && !existing.has(handler)) return () => {};
        existing.add(handler);
        return () => {
            const set = handlersRef.current.get(type);
            if (set) { set.delete(handler); if (!set.size) handlersRef.current.delete(type); }
        };
    }, []);

    return { send, connected, reconnecting, subscribe };
}
