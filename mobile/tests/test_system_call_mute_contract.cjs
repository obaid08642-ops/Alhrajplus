// Contract: the system call-UI mute button (CallKit on iOS,
// ConnectionService on Android) must reach the real audio track.
// nativeCallSystem already emitted { type: "mute" }, but the
// ChatScreen bridge handled only answer/end/reset and dropped it —
// the track stayed live while the system UI showed muted, in-app
// state desynced, and the peer was never told. Source-level: no
// RN runtime needed.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const sys = read("mobile/src/calls/nativeCallSystem.native.js");
const call = read("mobile/src/components/NativeVoiceCall.native.js");
const chat = read("mobile/src/screens/ChatScreen.js");

// Producer: native layer emits the mute event with a strict boolean.
assert.match(sys, /didPerformSetMutedCallAction/);
assert.match(sys, /emit\(\{ type: "mute", callId, muted: fieldOf\(payload, "muted"\) === true/);

// Bridge: ChatScreen forwards it (was dropped), scoped to the active
// call by the existing callId guard, and clears it on end/reset.
assert.match(chat, /const \[systemMute, setSystemMute\] = useState\(null\)/);
assert.match(chat, /event\.callId !== active\.call_id/);
assert.match(chat, /else if \(event\.type === "mute"\)/);
assert.match(chat, /setSystemMute\(\{ call_id: active\.call_id, muted: event\.muted === true, nonce: Date\.now\(\) \}\)/);
assert.match(chat, /setSystemMute\(null\)/);
assert.match(chat, /systemMute=\{systemMute\}/);

// Consumer: prop is sanitized, call-scoped, applied to the audio
// track, mirrored in state, and signalled to the peer exactly once
// (ref guard absorbs the iOS setNativeCallMuted echo).
assert.match(call, /systemMute = null,/);
assert.match(call, /systemMute\.call_id !== callId/);
assert.match(call, /const mutedRef = useRef\(false\)/);
assert.match(call, /if \(mutedRef\.current === nextMuted\) \{ setMuted\(nextMuted\); return; \}/);
assert.match(call, /emit\("call_mute", \{ muted: nextMuted \}\)/);
// In-app toggle and per-call reset keep the ref in sync.
assert.match(call, /mutedRef\.current = nextMuted;\s*\n\s*setMuted\(nextMuted\);\s*\n\s*emit\("call_mute"/);
assert.match(call, /mutedRef\.current = false;\s*\n\s*setMuted\(false\)/);
// A system mute landing before media is ready still silences the
// track that is about to be sent.
assert.match(call, /track\.enabled = !mutedRef\.current/);

console.log("test_system_call_mute_contract: ok");
