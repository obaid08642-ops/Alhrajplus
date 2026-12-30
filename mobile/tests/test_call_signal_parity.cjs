// Node checks for mobile call-signal translation parity with web
// chatSocketQueue and backend SIGNAL_TYPES (offer/answer/ice/
// renegotiate/hangup/mute/video_toggle). No RN runtime needed.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const src = fs.readFileSync(
  path.join(__dirname, "..", "src/socketQueue.js"), "utf8")
  .replace(/export function /g, "function ")
  .replace(/export const /g, "const ");
const mod = { exports: {} };
new Function("module", "exports", "require",
  src + "\nmodule.exports = { translateServerCallEvent, callSignalRestRequest };")(
  mod, mod.exports, require);
const { translateServerCallEvent, callSignalRestRequest } = mod.exports;

for (const [signal, legacy] of [
  ["offer", "call_offer"], ["answer", "call_answer"],
  ["ice", "call_ice"], ["hangup", "call_hangup"],
  ["mute", "call_mute"], ["video_toggle", "call_video_toggle"],
  ["renegotiate", "call_renegotiate"],
]) {
  const ev = translateServerCallEvent({
    type: "call_signal", call_id: "call-1", from_user_id: "u1",
    signal_type: signal, payload: { data: { muted: true } },
  });
  assert.strictEqual(ev.type, legacy, signal);
  assert.deepStrictEqual(ev.data, { muted: true });
  const req = callSignalRestRequest(
    { type: legacy, call_id: "call-1", data: { muted: true } }, "sig-1");
  if (legacy === "call_hangup") {
    // Outbound hangup ends the call instead of persisting a signal.
    assert.strictEqual(req.path, "/voice/calls/call-1/end");
  } else {
    assert.strictEqual(req.path, "/voice/calls/call-1/signal");
    assert.strictEqual(req.body.type, signal);
  }
}
// Unknown signal types and malformed ids stay dropped.
assert.strictEqual(translateServerCallEvent({
  type: "call_signal", call_id: "call-1", from_user_id: "u1",
  signal_type: "screen_share", payload: {},
}), null);
assert.strictEqual(callSignalRestRequest(
  { type: "call_mute", call_id: "bad id", data: {} }, "sig-1"), null);
// S12 accept: outbound -> respond {action:"accept"}; inbound
// call_state accepted -> call_accept.
assert.deepStrictEqual(callSignalRestRequest(
  { type: "call_accept", call_id: "call-1" }, "sig-1"), {
  method: "post", path: "/voice/calls/call-1/respond",
  body: { action: "accept" },
});
assert.strictEqual(translateServerCallEvent({
  type: "call_state",
  call: { id: "call-1", caller_id: "u1", state: "accepted" },
}).type, "call_accept");
console.log("test_call_signal_parity: ok");
