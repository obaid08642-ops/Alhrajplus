import { useEffect, useState, useRef } from "react";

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
        if (!listingId) return;
        stopRef.current = false;
        const base = (process.env.REACT_APP_BACKEND_URL || "").replace(/^http/, "ws");
        if (!base) return;
        // The listing's own country scopes the socket server-side;
        // without it a non-default-country auction is rejected (1008).
        const qs = countryCode
            ? `?country_code=${encodeURIComponent(countryCode)}` : "";
        const url = `${base}/api/ws/auctions/${listingId}${qs}`;

        const connect = () => {
            if (stopRef.current) return;
            try {
                const ws = new WebSocket(url);
                wsRef.current = ws;
                ws.onopen = () => {
                    backoffMs.current = 1000; // reset backoff on success
                    setConnected(true);
                    // Heartbeat — keeps proxies + load balancers from idling us out.
                    if (pingTimer.current) clearInterval(pingTimer.current);
                    pingTimer.current = setInterval(() => {
                        try { ws.readyState === 1 && ws.send("ping"); } catch (_) { /* ignore */ }
                    }, 25000);
                };
                ws.onmessage = (e) => {
                    if (e.data === "pong") return;
                    let msg;
                    try { msg = JSON.parse(e.data); } catch (_) { return; }
                    if (msg.type === "snapshot") {
                        if (typeof msg.seq === "number") lastSeqRef.current = msg.seq;
                        setTopBid(msg.top_bid || msg.top || null);
                        setBidCount(msg.bid_count || 0);
                        setStatus(msg.status || null);
                        setStartingPrice(msg.starting_price ?? null);
                        setAuctionEndAt(msg.auction_end_at || null);
                        if (msg.reserve_met != null) setReserveMet(!!msg.reserve_met);
                        if (msg.buy_now != null) setBuyNow(msg.buy_now);
                        if (msg.min_increment != null) setMinIncrement(msg.min_increment);
                        if (msg.currency) setCurrency(msg.currency);
                        if (msg.ended) { setEnded(true); stopRef.current = true; }
                        setLastEventAt(Date.now());
                    } else if (typeof msg.seq === "number"
                        && msg.seq <= lastSeqRef.current
                        && (msg.type === "bid" || msg.type === "ended")) {
                        return; // stale/replayed event — never regress
                    } else if (msg.type === "bid") {
                        if (typeof msg.seq === "number") lastSeqRef.current = msg.seq;
                        setTopBid(msg.bid || null);
                        setBidCount(msg.bid_count || 0);
                        if (msg.extended_to) setAuctionEndAt(msg.extended_to);
                        if (msg.reserve_met != null) setReserveMet(!!msg.reserve_met);
                        setLastEventAt(Date.now());
                    } else if (msg.type === "ended") {
                        if (typeof msg.seq === "number") lastSeqRef.current = msg.seq;
                        if (msg.bid || msg.top) setTopBid(msg.bid || msg.top);
                        if (msg.bid_count != null) setBidCount(msg.bid_count);
                        setStatus(msg.status || "ended");
                        setEnded(true);
                        stopRef.current = true; // terminal: no reconnect
                        setLastEventAt(Date.now());
                    } else if (msg.type === "heartbeat") {
                        // server-side keep-alive, ignore
                    }
                };
                ws.onclose = (event) => {
                    setConnected(false);
                    if (pingTimer.current) clearInterval(pingTimer.current);
                    // 1008 = wrong country / nonexistent / not public:
                    // reconnecting can never succeed. 1000 = terminal
                    // final snapshot delivered. Stop for both.
                    if (event && (event.code === 1008 || event.code === 1000)) {
                        stopRef.current = true;
                    }
                    if (stopRef.current) return;
                    // Exponential backoff capped at 16s.
                    reconnectTimer.current = setTimeout(connect, backoffMs.current);
                    backoffMs.current = Math.min(backoffMs.current * 2, 16000);
                };
                ws.onerror = () => { try { ws.close(); } catch (_) { /* ignore */ } };
            } catch (_) {
                reconnectTimer.current = setTimeout(connect, backoffMs.current);
                backoffMs.current = Math.min(backoffMs.current * 2, 16000);
            }
        };
        connect();
        return () => {
            stopRef.current = true;
            if (pingTimer.current) clearInterval(pingTimer.current);
            if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
            try { wsRef.current && wsRef.current.close(); } catch (_) { /* ignore */ }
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
