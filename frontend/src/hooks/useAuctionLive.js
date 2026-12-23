import { useEffect, useState, useRef } from "react";

const MAX_WS_MESSAGE_CHARS = 65536;
const isRecord = (v) => {
    try { return !!v && typeof v === "object" && !Array.isArray(v); }
    catch (_) { return false; }
};
const safeGet = (o, k) => { try { return o?.[k]; } catch (_) { return undefined; } };
// Ids are path segments: bounded, no whitespace/control/slash/query
// characters, so a malformed id can never reshape the socket URL.
const safeListingId = (v) => {
    if (typeof v === "number") {
        return Number.isSafeInteger(v) && v > 0 ? String(v) : null;
    }
    if (typeof v !== "string") return null;
    const t = v.trim();
    return t.length >= 1 && t.length <= 128 && t !== "." && t !== ".."
        && !/[\s\u0000-\u001f\u007f/?#\\]/.test(t) ? t : null;
};
const safeCountryCode = (v) => {
    if (typeof v !== "string") return "";
    const t = v.trim().toUpperCase();
    return /^[A-Z]{2}$/.test(t) ? t : "";
};
const safeBaseUrl = (v) => {
    if (typeof v !== "string") return "";
    const t = v.trim().replace(/\/+$/, "");
    if (t.length < 1 || t.length > 2048
        || !/^https?:\/\/[^\s\u0000-\u001f\u007f]+$/i.test(t)) return "";
    return t.replace(/^http/i, "ws");
};
const safeSeq = (v) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0
    ? v : null);
// Money/counts: real finite numbers (or short numeric strings) inside
// sane bounds; NaN/Infinity/negative/huge/object values never reach UI.
const safeMoney = (v) => {
    const n = typeof v === "number" ? v
        : (typeof v === "string" && v.trim().length >= 1 && v.trim().length <= 32
            ? Number(v) : NaN);
    return Number.isFinite(n) && n >= 0 && n <= 1e15 ? n : null;
};
const safeCount = (v) => {
    const n = safeMoney(v);
    return n !== null && Number.isSafeInteger(n) && n <= 1e9 ? n : null;
};
const safeStatus = (v) => (typeof v === "string" && v.trim().length <= 64
    && /^[A-Za-z0-9_-]+$/.test(v.trim()) ? v.trim() : null);
const safeCurrency = (v) => {
    if (typeof v !== "string") return null;
    const t = v.trim().toUpperCase();
    return /^[A-Z]{3}$/.test(t) ? t : null;
};
const safeEndAt = (v) => {
    if (typeof v === "number") {
        return Number.isFinite(v) && v >= 946684800000 && v <= 4102444800000 ? v : null;
    }
    if (typeof v !== "string" || v.length < 1 || v.length > 64) return null;
    return Number.isFinite(Date.parse(v)) ? v : null;
};
// A top bid is a record whose amount must be real money; copy it bounded
// and getter-safe (<=32 keys, <=512-char strings, depth <=2) so a huge
// or cyclic payload cannot reach rendering. A bare numeric top becomes
// { amount } so amount consumers work either way.
function sanitizeBidValue(v, depth) {
    if (typeof v === "string") return v.length <= 512 ? v : v.slice(0, 512);
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (typeof v === "boolean" || v === null) return v;
    if (isRecord(v) && depth < 2) {
        const out = {};
        let n = 0;
        try {
            for (const k in v) {
                if (n >= 32) break;
                if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
                if (k.length > 64 || k === "__proto__" || k === "constructor"
                    || k === "prototype") continue;
                const val = safeGet(v, k);
                if (val === undefined) continue;
                out[k] = sanitizeBidValue(val, depth + 1);
                n += 1;
            }
        } catch (_) { /* keep what was validated */ }
        return Object.freeze(out);
    }
    return null;
}
const safeTopBid = (v) => {
    const money = safeMoney(v);
    if (money !== null) return Object.freeze({ amount: money });
    if (!isRecord(v)) return null;
    const amount = safeMoney(safeGet(v, "amount"));
    if (amount === null) return null;
    const clean = sanitizeBidValue(v, 0);
    return Object.freeze({ ...clean, amount });
};
// Only bounded JSON text records with a known type are events; null /
// array / Blob / huge frames are dropped instead of crashing onmessage.
const parseAuctionMessage = (data) => {
    if (typeof data !== "string" || data.length > MAX_WS_MESSAGE_CHARS) return null;
    let msg;
    try { msg = JSON.parse(data); } catch (_) { return null; }
    if (!isRecord(msg)) return null;
    const type = safeGet(msg, "type");
    return type === "snapshot" || type === "bid" || type === "ended"
        || type === "heartbeat" ? msg : null;
};

/**
 * Live auction subscription via the backend's WebSocket bridge.
 *
 *   const { topBid, bidCount, status, connected, lastEventAt, refresh } =
 *     useAuctionLive(listingId);
 *
 * Notes:
 * - Replaces 2-3s polling with a sub-second push channel.
 * - Auto-reconnects with exponential backoff (1s → 16s cap).
 * - Sends a ping every 25s so corporate proxies don't kill the socket.
 * - Falls back gracefully: if the WS handshake never opens, callers can
 *   still poll on a slow interval using `connected === false` as a signal.
 */
export function useAuctionLive(listingId, countryCode) {
    const [topBid, setTopBid] = useState(null);
    const [bidCount, setBidCount] = useState(0);
    const [status, setStatus] = useState(null);
    const [startingPrice, setStartingPrice] = useState(null);
    const [auctionEndAt, setAuctionEndAt] = useState(null);
    const [connected, setConnected] = useState(false);
    const [reserveMet, setReserveMet] = useState(null);
    const [ended, setEnded] = useState(false);
    const [buyNow, setBuyNow] = useState(null);
    const [minIncrement, setMinIncrement] = useState(null);
    const [currency, setCurrency] = useState(null);
    const [lastEventAt, setLastEventAt] = useState(null);
    const wsRef = useRef(null);
    const reconnectTimer = useRef(null);
    const pingTimer = useRef(null);
    const backoffMs = useRef(1000);
    const stopRef = useRef(false);
    const lastSeqRef = useRef(-1);

    useEffect(() => {
        // Reset per listing: switching auctions must never show the
        // previous auction's bid/status/ended state while connecting.
        setTopBid(null); setBidCount(0); setStatus(null);
        setStartingPrice(null); setAuctionEndAt(null); setConnected(false);
        setReserveMet(null); setEnded(false); setBuyNow(null);
        setMinIncrement(null); setCurrency(null); setLastEventAt(null);
        lastSeqRef.current = -1;
        backoffMs.current = 1000;
        stopRef.current = false;
        const id = safeListingId(listingId);
        if (!id) return undefined;
        let base = "";
        try { base = safeBaseUrl(process.env.REACT_APP_BACKEND_URL); } catch (_) {}
        if (!base) return undefined;
        // The listing's own country scopes the socket server-side;
        // without it a non-default-country auction is rejected (1008).
        const country = safeCountryCode(countryCode);
        const qs = country ? `?country_code=${encodeURIComponent(country)}` : "";
        const url = `${base}/api/ws/auctions/${encodeURIComponent(id)}${qs}`;
        let stopped = false;
        const isCurrent = (ws) => !stopped && wsRef.current === ws;
        const clearPing = () => {
            if (pingTimer.current) { clearInterval(pingTimer.current); pingTimer.current = null; }
        };
        const scheduleReconnect = () => {
            if (stopped || stopRef.current || reconnectTimer.current) return;
            reconnectTimer.current = setTimeout(() => {
                reconnectTimer.current = null;
                connect();
            }, backoffMs.current);
            backoffMs.current = Math.min(backoffMs.current * 2, 16000);
        };
        const terminate = (ws) => {
            stopRef.current = true; // terminal: no reconnect
            clearPing();
            setConnected(false);
            try { ws.close(); } catch (_) { /* ignore */ }
        };
        const applyCommon = (msg) => {
            const reserve = safeGet(msg, "reserve_met");
            if (typeof reserve === "boolean") setReserveMet(reserve);
            setLastEventAt(Date.now());
        };

        const connect = () => {
            if (stopped || stopRef.current) return;
            const existing = wsRef.current;
            if (existing && (existing.readyState === 0 || existing.readyState === 1)) return;
            try {
                const ws = new WebSocket(url);
                wsRef.current = ws;
                ws.onopen = () => {
                    if (!isCurrent(ws)) return;
                    backoffMs.current = 1000; // reset backoff on success
                    setConnected(true);
                    // Heartbeat — keeps proxies + load balancers from idling us out.
                    clearPing();
                    pingTimer.current = setInterval(() => {
                        try { ws.readyState === 1 && ws.send("ping"); } catch (_) { /* ignore */ }
                    }, 25000);
                };
                ws.onmessage = (e) => {
                    if (!isCurrent(ws)) return;
                    if (safeGet(e, "data") === "pong") return;
                    const msg = parseAuctionMessage(safeGet(e, "data"));
                    if (!msg) return;
                    const type = safeGet(msg, "type");
                    const seq = safeSeq(safeGet(msg, "seq"));
                    if (type === "snapshot") {
                        // A replayed older snapshot must not regress
                        // newer bid state; an equal-seq refresh may.
                        if (seq !== null && seq < lastSeqRef.current) return;
                        if (seq !== null) lastSeqRef.current = seq;
                        setTopBid(safeTopBid(safeGet(msg, "top_bid") ?? safeGet(msg, "top")));
                        const count = safeCount(safeGet(msg, "bid_count"));
                        if (count !== null) setBidCount(count);
                        setStatus(safeStatus(safeGet(msg, "status")));
                        const start = safeGet(msg, "starting_price");
                        if (start != null) setStartingPrice(safeMoney(start));
                        const endAt = safeEndAt(safeGet(msg, "auction_end_at"));
                        if (endAt !== null) setAuctionEndAt(endAt);
                        const buy = safeGet(msg, "buy_now");
                        if (buy != null) setBuyNow(safeMoney(buy));
                        const inc = safeGet(msg, "min_increment");
                        if (inc != null) setMinIncrement(safeMoney(inc));
                        const cur = safeCurrency(safeGet(msg, "currency"));
                        if (cur) setCurrency(cur);
                        applyCommon(msg);
                        if (safeGet(msg, "ended") === true) {
                            setEnded(true);
                            terminate(ws);
                        }
                    } else if (seq !== null && seq <= lastSeqRef.current
                        && (type === "bid" || type === "ended")) {
                        return; // stale/replayed event — never regress
                    } else if (type === "bid") {
                        if (seq !== null) lastSeqRef.current = seq;
                        const bid = safeTopBid(safeGet(msg, "bid"));
                        if (bid) setTopBid(bid);
                        const count = safeCount(safeGet(msg, "bid_count"));
                        if (count !== null) setBidCount(count);
                        const extended = safeEndAt(safeGet(msg, "extended_to"));
                        if (extended !== null) setAuctionEndAt(extended);
                        applyCommon(msg);
                    } else if (type === "ended") {
                        if (seq !== null) lastSeqRef.current = seq;
                        const bid = safeTopBid(safeGet(msg, "bid") ?? safeGet(msg, "top"));
                        if (bid) setTopBid(bid);
                        const count = safeCount(safeGet(msg, "bid_count"));
                        if (count !== null) setBidCount(count);
                        setStatus(safeStatus(safeGet(msg, "status")) || "ended");
                        setEnded(true);
                        applyCommon(msg);
                        terminate(ws);
                    }
                    // heartbeat: server-side keep-alive, ignore
                };
                ws.onclose = (event) => {
                    if (!isCurrent(ws)) return;
                    wsRef.current = null;
                    setConnected(false);
                    clearPing();
                    // 1008 = wrong country / nonexistent / not public:
                    // reconnecting can never succeed. 1000 = terminal
                    // final snapshot delivered. Stop for both.
                    const code = safeGet(event, "code");
                    if (code === 1008 || code === 1000) stopRef.current = true;
                    scheduleReconnect();
                };
                ws.onerror = () => {
                    if (isCurrent(ws)) { try { ws.close(); } catch (_) { /* ignore */ } }
                };
            } catch (_) {
                scheduleReconnect();
            }
        };
        connect();
        return () => {
            stopped = true;
            stopRef.current = true;
            clearPing();
            if (reconnectTimer.current) {
                clearTimeout(reconnectTimer.current);
                reconnectTimer.current = null;
            }
            const ws = wsRef.current;
            wsRef.current = null;
            if (ws) {
                ws.onopen = null; ws.onmessage = null;
                ws.onclose = null; ws.onerror = null;
                try { ws.close(); } catch (_) { /* ignore */ }
            }
        };
    }, [listingId, countryCode]);

    return {
        topBid,
        bidCount,
        status,
        startingPrice,
        auctionEndAt,
        connected,
        reserveMet,
        ended,
        buyNow,
        minIncrement,
        currency,
        lastEventAt,
        // No-op manual refresh placeholder so callers used to polling can switch
        // their UI button to this without rewriting handlers.
        refresh: () => { },
    };
}
