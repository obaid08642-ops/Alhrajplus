// k6 WebSocket chat probe (staging only) — verifies DO chat + Hibernation path
// under concurrent connections. Requires a staging auth token + conversation id.
//   k6 run -e WS_URL=wss://staging.example.com/api/chat/ws -e AUTH_TOKEN=... \
//          -e CONVERSATION_ID=... -e VUS=200 load/k6-ws-chat.js
// Watch Durable Objects duration in the dashboard during/after: idle sockets
// must NOT burn duration (Hibernation). If duration climbs linearly with idle
// VUs, Hibernation is not wired — stop, fix before any ad spend.
import ws from "k6/ws";
import { check, sleep } from "k6";
import { assertLoadWsUrl } from "../../loadtest/lib/guard.js";
// The old substring checks accepted any host whose URL merely
// contained "staging" (e.g. in the path); the shared guard parses
// the exact hostname instead.
const URL = assertLoadWsUrl(__ENV.WS_URL, __ENV);
if (!__ENV.AUTH_TOKEN || !__ENV.CONVERSATION_ID)
  throw new Error("AUTH_TOKEN, CONVERSATION_ID required (staging)");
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
