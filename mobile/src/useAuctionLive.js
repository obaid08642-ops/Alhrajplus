// Mobile auction live socket (web useAuctionLive parity, quota
// audit 2027-01-02): mobile polled /auctions/{id}/bids every 4s
// (900 Workers requests/hour/viewer) while web already rides the
// AuctionDO socket. This hook connects with a scoped 60s WS ticket
// (auction:<listing_id>, same mint as chat) and reports connected +
// a lastEventAt tick; callers keep the 4s poll only while the
// socket is down and slow it to a 30s safety poll while connected.
// Guests (no token / ticket mint fails) simply stay disconnected
// and keep polling, exactly as before. Event payloads are not
// rendered from here: the tick triggers the caller's existing
// bids refresh, so masked bid history stays server-shaped.
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import api, { BACKEND_URL } from "./api";

export function useAuctionLive(listingId, enabled) {
  const id = typeof listingId === "string"
    && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(listingId)
    ? listingId : "";
  const [connected, setConnected] = useState(false);
  const [lastEventAt, setLastEventAt] = useState(0);
  const wsRef = useRef(null);

  useEffect(() => {
    setConnected(false);
    if (!id || enabled !== true) return undefined;
    if (typeof BACKEND_URL !== "string"
      || !/^https?:\/\//i.test(BACKEND_URL.trim())) return undefined;
    const base = BACKEND_URL.trim().replace(/\/+$/, "");
    let alive = true;
    let retryTimer = null;
    let pingTimer = null;
    let retries = 0;

    const connect = async () => {
      if (!alive || AppState.currentState !== "active") return;
      let ticket = null;
      try {
        const { data } = await api.post("/ws/ticket", {
          scope: "auction", listing_id: id,
        }, { retry: false });
        if (data && typeof data.ticket === "string"
          && /^[A-Za-z0-9._-]{16,4096}$/.test(data.ticket)) {
          ticket = data.ticket;
        }
      } catch (_) { /* guest / no auction: poll fallback stands */ }
      if (!alive || !ticket) return;
      let ws;
      try {
        ws = new WebSocket(
          `${base.replace(/^http/i, "ws")}/api/ws/auctions/`
          + `${encodeURIComponent(id)}?ticket=${encodeURIComponent(ticket)}`);
      } catch (_) { return; }
      wsRef.current = ws;
      const isCurrent = () => alive && wsRef.current === ws;
      ws.onopen = () => {
        if (!isCurrent()) { try { ws.close(); } catch (_) {} return; }
        retries = 0;
        setConnected(true);
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          try { if (ws.readyState === 1) ws.send("ping"); } catch (_) {}
        }, 25000);
      };
      ws.onmessage = (e) => {
        if (!isCurrent()) return;
        if (typeof e?.data !== "string" || e.data === "pong"
          || e.data.length > 65536) return;
        // Any real frame (snapshot/bid/ended) means server state
        // moved: tick so the caller refreshes bids once.
        setLastEventAt(Date.now());
      };
      const down = () => {
        if (!isCurrent()) return;
        wsRef.current = null;
        setConnected(false);
        if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
        // Bounded reconnect with backoff; poll covers meanwhile.
        if (retries >= 6) return;
        retries += 1;
        retryTimer = setTimeout(connect,
          Math.min(1000 * 2 ** retries, 30000));
      };
      ws.onclose = down;
      ws.onerror = () => { try { ws.close(); } catch (_) {} };
    };
    connect();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active" && alive && !wsRef.current) {
        retries = 0;
        connect();
      }
    });
    return () => {
      alive = false;
      if (retryTimer) clearTimeout(retryTimer);
      if (pingTimer) clearInterval(pingTimer);
      try { sub.remove(); } catch (_) {}
      const ws = wsRef.current;
      wsRef.current = null;
      try { ws?.close(); } catch (_) {}
    };
  }, [id, enabled]);

  return { connected, lastEventAt };
}
