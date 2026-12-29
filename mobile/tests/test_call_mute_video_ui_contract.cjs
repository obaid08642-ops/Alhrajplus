// Contract: mobile call mute/camera UI must speak the same signal
// language as web VoiceCallModal (#675) — outbound emit, inbound
// peer state, REST-poll mapping, ChatScreen subscription, and
// offline replay on both queues. Source-level: no RN runtime needed.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const call = read("mobile/src/components/NativeVoiceCall.native.js");
const chat = read("mobile/src/screens/ChatScreen.js");

// Outbound: toggles emit signals (were local-only before).
assert.match(call, /emit\("call_mute", \{ muted: nextMuted \}\)/);
assert.match(call, /emit\("call_video_toggle", \{ camera_on: next \}\)/);
// Emit whitelist admits the three new types.
for (const t of ["call_mute", "call_video_toggle", "call_renegotiate"]) {
  assert.ok(call.includes(`"${t}"`), `emit whitelist ${t}`);
}
// Inbound: peer state tracked and rendered, reset per call.
assert.match(call, /const \[peerMuted, setPeerMuted\] = useState\(false\)/);
assert.match(call, /const \[peerCameraOn, setPeerCameraOn\] = useState\(true\)/);
assert.match(call, /setPeerMuted\(recOf\(event\.data\)\.muted === true\)/);
assert.match(call, /setPeerCameraOn\(recOf\(event\.data\)\.camera_on !== false\)/);
assert.match(call, /testID="peer-muted"/);
assert.match(call, /testID="peer-call-state"/);
// Renegotiate accepted from either role; initial offer stays receiver-only.
assert.match(call, /event\.type === "call_renegotiate"/);
assert.match(call, /role !== "receiver" && !renegotiate/);
// REST poll maps persisted signal types.
for (const m of ['mute: "call_mute"', 'video_toggle: "call_video_toggle"',
                 'renegotiate: "call_renegotiate"']) {
  assert.ok(call.includes(m), `poll map ${m}`);
  assert.ok(chat.includes(m), `recovery map ${m}`);
}
// Toggle dedupe must not swallow true -> false -> true.
assert.match(call, /signalingEvents\.entries\(\)/);
assert.match(chat, /never dedupe them/);
// ChatScreen subscribes and unsubscribes the three events.
for (const t of ["call_mute", "call_video_toggle", "call_renegotiate"]) {
  assert.ok(chat.includes(`subscribe("${t}"`), `subscribe ${t}`);
}
assert.match(chat, /offMute\?\.\(\); offVideoToggle\?\.\(\); offRenegotiate\?\.\(\)/);

// Offline replay: both queues keep toggle/renegotiate signals (45s
// call expiry still applies) instead of dropping them socket-down.
for (const p of ["mobile/src/socketQueue.js",
                 "frontend/src/lib/chatSocketQueue.js"]) {
  const src = read(p);
  const replay = src.slice(src.indexOf("REPLAYABLE"), src.indexOf("REPLAYABLE") + 400);
  for (const t of ["call_mute", "call_video_toggle", "call_renegotiate"]) {
    assert.ok(replay.includes(`"${t}"`), `${p} replayable ${t}`);
  }
}
// Functional: mobile queue actually enqueues a mute signal.
const qsrc = read("mobile/src/socketQueue.js")
  .replace(/export function /g, "function ")
  .replace(/export const /g, "const ");
const mod = { exports: {} };
new Function("module", "exports", "require",
  qsrc + "\nmodule.exports = { enqueueSocketEvent, drainFreshSocketEvents };")(
  mod, mod.exports, require);
const now = Date.now();
let queue = mod.exports.enqueueSocketEvent([], {
  type: "call_mute", call_id: "call-1", data: { muted: true },
}, now);
assert.strictEqual(queue.length, 1, "mute signal queued while offline");
const drained = mod.exports.drainFreshSocketEvents(queue, now + 1000);
assert.strictEqual(drained.length, 1);
assert.strictEqual(drained[0].type, "call_mute");
// Stale toggle (>45s call expiry) is not resurrected.
const stale = mod.exports.drainFreshSocketEvents(queue, now + 60000);
assert.strictEqual(stale.length, 0);
console.log("test_call_mute_video_ui_contract: ok");
