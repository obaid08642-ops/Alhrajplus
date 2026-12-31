import { useCallback, useEffect, useState, useRef } from "react";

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
        && !/[\s\u0000-\u001f\u007f/?#\\\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(t) ? t : null;
};
const safeCountryCode = (v) => {
    if (typeof v !== "string") return "";
    const t = v.trim().toUpperCase();
    return /^[A-Z]{2}$/.test(t) ? t : "";
};
const safeBaseUrl = (v) => {
    if (typeof v !== "string") return "";
    const t = v.trim();
    // Reject anything the URL parser would silently reinterpret
    // (embedded tabs/newlines, backslashes) before parsing.
    if (t.length < 1 || t.length > 2048
        || /[\s\u0000-\u001f\u007f\\]/.test(t)) return "";
    let u;
    try { u = new URL(t); } catch (_) { return ""; }
    // Credentials, query or fragment in the base would reshape (or
    // leak into) the socket URL once the auction path is appended.
    if ((u.protocol !== "http:" && u.protocol !== "https:")
        || !u.hostname || u.username || u.password || u.search || u.hash) return "";
    const path = u.pathname.replace(/\/+$/, "");
    return `${u.protocol === "https:" ? "wss" : "ws"}://${u.host}${path}`;
};
const safeSeq = (v) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0
    ? v : null);
// Money/counts: real finite numbers (or short numeric strings) inside
// sane bounds; NaN/Infinity/negative/huge/object values never reach UI.
const safeMoney = (v) => {
    // Strict decimal strings only: Number() would also accept hex
    // ("0x10"), binary and exponent forms a price must never take.
    const n = typeof v === "number" ? v
        : (typeof v === "string" && /^\d{1,16}(\.\d{1,6})?$/.test(v.trim())
            ? Number(v.trim()) : NaN);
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
const MIN_END_MS = 946684800000; // 2000-01-01
const MAX_END_MS = 4102444800000; // 2100-01-01
const safeEndAt = (v) => {
    if (typeof v === "number") {
        // New contract sends ends_at as epoch ms; normalize to ISO so
        // every consumer (countdowns, safeDateTime cleaners) sees one form.
        return Number.isFinite(v) && v >= MIN_END_MS && v <= MAX_END_MS
            ? new Date(v).toISOString() : null;
    }
    if (typeof v !== "string" || v.length < 1 || v.length > 64) return null;
    // ISO calendar dates only, validated as real calendar days:
    // Date.parse alone accepts "Jan 1 9999", year "123" and rolls
    // 2026-02-30 over into March. The normalized ISO form is returned
    // so no bidi/control characters can ride along into rendering.
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/
        .exec(v.trim());
    if (!m) return null;
    const [, y, mo, d, hh, mm, ss] = m;
    const probe = new Date(Date.UTC(+y, +mo - 1, +d));
    if (probe.getUTCFullYear() !== +y || probe.getUTCMonth() !== +mo - 1
        || probe.getUTCDate() !== +d) return null;
    if ((hh !== undefined && +hh > 23) || (mm !== undefined && +mm > 59)
        || (ss !== undefined && +ss > 59)) return null;
    const ms = Date.parse(v.trim().replace(" ", "T"));
    return Number.isFinite(ms) && ms >= MIN_END_MS && ms <= MAX_END_MS
        ? new Date(ms).toISOString() : null;
};
const endAtMs = (v) => (typeof v === "number" ? v
    : (typeof v === "string" ? Date.parse(v) : NaN));
// A top bid is a record whose amount must be real money; copy it bounded
// and getter-safe (<=32 keys, <=512-char strings, depth <=2) so a huge
// or cyclic payload cannot reach rendering. A bare numeric top becomes
// { amount } so amount consumers work either way.
const BIDI_OR_CONTROL = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
function sanitizeBidValue(v, depth) {
    // Bidder names/labels render in the UI: bidi overrides and control
    // characters must not spoof the displayed text.
    if (typeof v === "string") {
        const clean = v.replace(BIDI_OR_CONTROL, "");
        return clean.length <= 512 ? clean : clean.slice(0, 512);
    }
    if (typeof v === "number") {
        return Number.isFinite(v) && Math.abs(v) <= 1e15 ? v : null;
    }
    if (typeof v === "boolean" || v === null) return v;
    if (isRecord(v) && depth < 2) {
        const out = {};
        let n = 0;
        try {
            for (const k in v) {
                if (n >= 32) break;
                if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
                if (k.length > 64 || k === "__proto__" || k === "constructor"
                    || k === "prototype"
                    || /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(k)) continue;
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
// New server contract prices in minor units (*_minor, x100); the UI
// works in major units, so convert at this boundary only.
const minorToMajor = (v) => {
    const n = safeMoney(v);
    return n === null ? null : n / 100;
};
const safeTopBid = (v) => {
    const money = safeMoney(v);
    if (money !== null) return Object.freeze({ amount: money });
    if (!isRecord(v)) return null;
    const amount = safeMoney(safeGet(v, "amount"))
        ?? minorToMajor(safeGet(v, "amount_minor"));
    if (amount === null) return null;
    const clean = sanitizeBidValue(v, 0);
    const seq = safeSeq(safeGet(v, "seq"));
    return Object.freeze({ ...clean, amount, ...(seq !== null ? { seq } : {}) });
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
        || type === "auction_sold" || type === "heartbeat" ? msg : null;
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
    const refreshRef = useRef(null);
    // Normalized primitives as effect deps: 123 and "123" (or a fresh
    // object identity per render) are the same auction and must not
    // tear down and rebuild the socket on every render.
    const id = safeListingId(listingId);
    const country = safeCountryCode(countryCode);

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
        if (!id) return undefined;
        let base = "";
        try {
            base = safeBaseUrl(
                (typeof window !== "undefined" && window.__APP_CONFIG__
                    && window.__APP_CONFIG__.BACKEND_URL)
                || process.env.REACT_APP_BACKEND_URL);
        } catch (_) {}
        // Production serves the API same-origin (/api via the Pages
        // proxy, config.js BACKEND_URL=""): without this fallback the
        // auction socket never even attempted to connect.
        if (!base && typeof window !== "undefined") {
            base = safeBaseUrl(window.location.origin);
        }
        if (!base) return undefined;
        // The listing's own country scopes the socket server-side;
        // without it a non-default-country auction is rejected (1008).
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
            clearConnectTimer();
            setConnected(false);
            try { ws.close(); } catch (_) { /* ignore */ }
        };
        // New contract nests state under `auction` with *_minor prices
        // and ends_at (ms); legacy events are flat with major prices.
        // Read nested first, flat as fallback, convert minor -> major.
        const auctionOf = (msg) => {
            const a = safeGet(msg, "auction");
            return isRecord(a) ? a : null;
        };
        const pickMoney = (sources, majorKeys, minorKeys) => {
            for (const s of sources) {
                if (!isRecord(s)) continue;
                for (const k of majorKeys) {
                    const n = safeMoney(safeGet(s, k));
                    if (n !== null) return n;
                }
                for (const k of minorKeys) {
                    const n = minorToMajor(safeGet(s, k));
                    if (n !== null) return n;
                }
            }
            return null;
        };
        const pickCount = (msg) => {
            for (const s of [auctionOf(msg), msg]) {
                if (!isRecord(s)) continue;
                const n = safeCount(safeGet(s, "bid_count"));
                if (n !== null) return n;
            }
            return null;
        };
        const pickStatus = (msg) => {
            for (const s of [auctionOf(msg), msg]) {
                if (!isRecord(s)) continue;
                const st = safeStatus(safeGet(s, "status"));
                if (st) return st;
            }
            return null;
        };
        const applyTerms = (msg, authoritative, extendOnly = false) => {
            const sources = [auctionOf(msg), msg];
            const starting = pickMoney(sources,
                ["starting_price", "starting_bid"], ["start_price_minor"]);
            if (starting !== null || authoritative) setStartingPrice(starting);
            const buy = pickMoney(sources,
                ["buy_now", "buy_now_price"], ["buy_now_price_minor"]);
            if (buy !== null || authoritative) setBuyNow(buy);
            const inc = pickMoney(sources,
                ["min_increment"], ["min_increment_minor"]);
            if (inc !== null || authoritative) setMinIncrement(inc);
            let cur = null;
            for (const s of sources) {
                if (!isRecord(s)) continue;
                cur = safeCurrency(safeGet(s, "currency"))
                    || safeCurrency(safeGet(s, "currency_code"));
                if (cur) break;
            }
            if (cur !== null || authoritative) setCurrency(cur);
            let end = null;
            for (const s of sources) {
                if (!isRecord(s)) continue;
                end = safeEndAt(safeGet(s, "auction_end_at"))
                    ?? safeEndAt(safeGet(s, "ends_at"))
                    ?? safeEndAt(safeGet(s, "extended_to"));
                if (end !== null) break;
            }
            if (end !== null) {
                if (extendOnly) {
                    // An extension may only move the end later; a
                    // stale/poisoned earlier value is ignored.
                    setAuctionEndAt((prev) => (
                        endAtMs(end) >= endAtMs(prev)
                        || !Number.isFinite(endAtMs(prev)) ? end : prev));
                } else setAuctionEndAt(end);
            } else if (authoritative) setAuctionEndAt(null);
        };
        // Top bid from the bid record, else synthesized from the
        // auction's current price when bids exist.
        const topBidOf = (msg) => {
            const bid = safeTopBid(safeGet(msg, "bid")
                ?? safeGet(msg, "top_bid") ?? safeGet(msg, "top"));
            if (bid) return bid;
            const count = pickCount(msg);
            if (!count) return null;
            const current = pickMoney([auctionOf(msg), msg],
                ["current_bid", "current_price"], ["current_price_minor"]);
            return current !== null && current > 0
                ? Object.freeze({ amount: current }) : null;
        };
        const applyCommon = (msg, authoritative) => {
            const a = auctionOf(msg);
            const reserve = safeGet(msg, "reserve_met")
                ?? (a ? safeGet(a, "reserve_met") : undefined);
            if (typeof reserve === "boolean") setReserveMet(reserve);
            else if (authoritative) setReserveMet(null);
            setLastEventAt(Date.now());
        };
        let connectTimer = null;
        const clearConnectTimer = () => {
            if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
        };

        const connect = () => {
            if (stopped || stopRef.current) return;
            const existing = wsRef.current;
            if (existing) {
                let state = null;
                try { state = existing.readyState; } catch (_) { state = null; }
                if (state === 0 || state === 1) return;
                wsRef.current = null; // dead/unreadable socket: replace it
            }
            try {
                const ws = new WebSocket(url);
                wsRef.current = ws;
                let snapshotSeen = false;
                // A handshake that never completes must not wedge the
                // hook in CONNECTING forever with no reconnect.
                clearConnectTimer();
                connectTimer = setTimeout(() => {
                    connectTimer = null;
                    if (!isCurrent(ws)) return;
                    let state = null;
                    try { state = ws.readyState; } catch (_) { state = null; }
                    if (state === 1) return;
                    wsRef.current = null;
                    setConnected(false);
                    try { ws.close(); } catch (_) { /* ignore */ }
                    scheduleReconnect();
                }, 10000);
                ws.onopen = () => {
                    if (!isCurrent(ws)) return;
                    clearConnectTimer();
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
                    // New contract: seq rides on the bid record.
                    const bidRaw = safeGet(msg, "bid");
                    const seq = safeSeq(safeGet(msg, "seq"))
                        ?? safeSeq(isRecord(bidRaw) ? safeGet(bidRaw, "seq") : null);
                    if (type === "snapshot") {
                        // A replayed older snapshot on the same socket
                        // must not regress newer bid state; an equal-seq
                        // refresh may. The first snapshot of a fresh
                        // socket is authoritative even with a lower seq:
                        // a restarted server renumbers from zero, and
                        // rejecting its snapshot would wedge stale state
                        // (and every later bid) forever.
                        if (snapshotSeen && seq !== null
                            && seq < lastSeqRef.current) return;
                        snapshotSeen = true;
                        lastSeqRef.current = seq !== null ? seq : -1;
                        // A snapshot is the whole truth: fields it omits
                        // or corrupts clear instead of leaving stale
                        // buy-now / increment / currency / reserve terms
                        // from an earlier snapshot on screen.
                        setTopBid(topBidOf(msg));
                        setBidCount(pickCount(msg) ?? 0);
                        const snapStatus = pickStatus(msg);
                        const a = auctionOf(msg);
                        const snapEnded = safeGet(msg, "ended") === true
                            || (a !== null && safeGet(a, "ended") === true)
                            || ["ended", "sold", "cancelled"].includes(snapStatus);
                        setStatus(snapStatus || (snapEnded ? "ended" : null));
                        applyTerms(msg, true);
                        applyCommon(msg, true);
                        if (snapEnded) {
                            setEnded(true);
                            terminate(ws);
                        }
                    } else if (seq !== null && seq <= lastSeqRef.current
                        && (type === "bid" || type === "ended"
                            || type === "auction_sold")) {
                        return; // stale/replayed event — never regress
                    } else if (type === "bid") {
                        if (seq !== null) lastSeqRef.current = seq;
                        const bid = topBidOf(msg);
                        if (bid) setTopBid(bid);
                        const count = pickCount(msg);
                        if (count !== null) setBidCount(count);
                        const st = pickStatus(msg);
                        if (st) setStatus(st);
                        // End may only move later on a bid (anti-snipe
                        // extension via auction.ends_at / extended_to).
                        applyTerms(msg, false, true);
                        applyCommon(msg);
                    } else if (type === "ended" || type === "auction_sold") {
                        if (seq !== null) lastSeqRef.current = seq;
                        const bid = topBidOf(msg);
                        if (bid) setTopBid(bid);
                        const count = pickCount(msg);
                        if (count !== null) setBidCount(count);
                        applyTerms(msg, false);
                        setStatus(pickStatus(msg)
                            || (type === "auction_sold" ? "sold" : "ended"));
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
                    clearConnectTimer();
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
        // Manual refresh: reconnect now when disconnected (skipping
        // any pending backoff), never resurrect a terminal auction,
        // and never disturb a healthy socket.
        refreshRef.current = () => {
            if (stopped || stopRef.current) return;
            const existing = wsRef.current;
            let state = null;
            try { state = existing ? existing.readyState : null; } catch (_) {}
            if (state === 0 || state === 1) return;
            if (reconnectTimer.current) {
                clearTimeout(reconnectTimer.current);
                reconnectTimer.current = null;
            }
            backoffMs.current = 1000;
            connect();
        };
        connect();
        return () => {
            stopped = true;
            stopRef.current = true;
            refreshRef.current = null;
            clearPing();
            clearConnectTimer();
            if (reconnectTimer.current) {
                clearTimeout(reconnectTimer.current);
                reconnectTimer.current = null;
            }
            const ws = wsRef.current;
            wsRef.current = null;
            if (ws) {
                // Handler teardown must never prevent the close itself.
                try { ws.onopen = null; } catch (_) {}
                try { ws.onmessage = null; } catch (_) {}
                try { ws.onclose = null; } catch (_) {}
                try { ws.onerror = null; } catch (_) {}
                try { ws.close(); } catch (_) { /* ignore */ }
            }
        };
    }, [id, country]);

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
        // Reconnect immediately when disconnected; a no-op while the
        // socket is healthy or the auction reached a terminal state.
        refresh: useCallback(() => {
            try { refreshRef.current?.(); } catch (_) { /* ignore */ }
        }, []),
    };
}
