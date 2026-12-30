// k6 WebSocket chat probe (staging only) — verifies DO chat + Hibernation path
// under concurrent connections. Requires a staging auth token + conversation id.
//   k6 run -e WS_URL=wss://staging.example.com/api/chat/ws -e AUTH_TOKEN=... \
//          -e CONVERSATION_ID=... -e VUS=200 load/k6-ws-chat.js
// Watch Durable Objects duration in the dashboard during/after: idle sockets
// must NOT burn duration (Hibernation). If duration climbs linearly with idle
// VUs, Hibernation is not wired — stop, fix before any ad spend.
import ws from "k6/ws";
import { check, sleep } from "k6";
const URL = __ENV.WS_URL;
if (!URL || !__ENV.AUTH_TOKEN || !__ENV.CONVERSATION_ID)
  throw new Error("WS_URL, AUTH_TOKEN, CONVERSATION_ID required (staging)");
if (/(shaary\.net|alhraj\.online|alhrajplus\.com)/.test(URL))
  throw new Error("Refusing production host: load tests never run on production (no override)");
if (!/staging|localhost|127\.0\.0\.1/.test(URL))
  throw new Error("Refusing WS load against non-staging host");
export const options = { vus: Number(__ENV.VUS || 100), duration: __ENV.DURATION || "2m",
  thresholds: { checks: ["rate>0.99"] } };
export default function () {
  const url = `${URL}?conversation=${encodeURIComponent(__ENV.CONVERSATION_ID)}`;
  const res = ws.connect(url, { headers: { Authorization: `Bearer ${__ENV.AUTH_TOKEN}` } }, (socket) => {
    socket.on("open", () => socket.send(JSON.stringify({ type: "ping", t: Date.now() })));
    socket.on("message", () => {});
    socket.setTimeout(() => socket.close(), 30000); // mostly idle: Hibernation must carry this
  });
  check(res, { "ws upgrade 101": (r) => r && r.status === 101 });
  sleep(1);
}
