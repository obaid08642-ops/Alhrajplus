// Mobile notif/call/deep-link defect fixes (2026-12-31):
// startup listeners+channels, shaary:// prefix, chat/{id} and
// deal-receipt/{id} routes, routeFromUrl scheme/host validation,
// call hasVideo/convo_id/cancel, global CallKit answer/end.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseDeepLink } from "../src/deepLink.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const notif = read("src/notifications.js");
const app = read("App.js");
const chat = read("src/screens/ChatScreen.js");
const native = read("src/calls/nativeCallSystem.native.js");
const voip = read("src/calls/voipPush.js");

// Behaviour: deep-link parser routes chat/{id} + deal-receipt/{id}.
const own = ["www.shaary.net", "shaary.net"];
let r = parseDeepLink("shaary://chat/cv_123", own);
assert.equal(r.ok, true); assert.equal(r.screen, "Chat");
assert.equal(r.params.convo, "cv_123");
r = parseDeepLink("shaary://chat/cv_9?call_id=call_1&video=1", own);
assert.equal(r.screen, "Chat"); assert.equal(r.params.call_id, "call_1");
assert.equal(r.params.video, true);
assert.equal(parseDeepLink("harajplus://chat/cv_9", own).ok, false, "pre-rename scheme retired");
r = parseDeepLink("shaary://deal-receipt/rc_1?code=ABC123", own);
assert.equal(r.ok, true); assert.equal(r.screen, "Adjacent");
assert.equal(r.params.tab, "dealtools");
assert.equal(r.params.dealReceiptId, "rc_1");
assert.equal(r.params.dealReceiptCode, "ABC123");
r = parseDeepLink("https://evil.example/chat/cv_1", own);
assert.equal(r.ok, false, "foreign host rejected");

// 2) Listeners/channels at startup, token registration login-gated.
assert.ok(app.includes("useEffect(() => { initNotifications(); }, []);"),
  "initNotifications unconditional at startup");
assert.ok(notif.includes("export function initNotifications()"));
assert.ok(notif.includes("attachListenersOnce();\n    return ensureAndroidChannelsOnce();"));
assert.ok(app.includes("if (user) {\n            registerForNotifications();"),
  "token registration still gated on login");

// 3) shaary:// prefix + deal-receipt/chat navigation targets.
assert.ok(app.includes('"shaary://"') && !app.includes("harajplus://"), "only shaary scheme prefix");
assert.ok(notif.includes('safeNavigate(url, "Adjacent", {'), "deal-receipt route");
assert.ok(read("src/screens/AdjacentScreens.js").includes("dealReceiptId={idOf"),
  "adjacent threads receipt params");
assert.ok(read("src/components/Novel2Bits.js").includes("deepReceiptCode"),
  "receipt code prefilled, confirm stays manual");

// 4) routeFromUrl accepts own schemes, rejects foreign https hosts.
assert.ok(notif.includes("shaary:\\/\\/"), "own scheme accepted");
assert.ok(notif.includes("OWN_HOSTS.includes(parsed.hostname.toLowerCase())"),
  "https host checked against OWN_HOSTS");
assert.ok(notif.includes('import { OWN_HOSTS } from "./siteConfig";'));

// 5) Call notification: hasVideo, convo_id twin, cancel -> endNativeCall.
assert.ok(notif.includes("hasVideo,\n                        payload: {"),
  "hasVideo passed to native call UI");
assert.ok(notif.includes("payloadField(data, \"convo_id\")"), "convo_id accepted");
assert.ok(notif.includes("endNativeCall(cancelId, \"remote\")"),
  "cancel dismisses native ringing UI");
assert.ok(voip.includes("parseCallCancelWake"), "voip cancel wake handled");
assert.ok(chat.includes("incomingVideo === true"), "chat honours video param");
assert.ok(chat.includes("autoAcceptCall === true"), "CallKit answer auto-accepts");

// 6) Global CallKit handler outside chat thread.
assert.ok(notif.includes("attachGlobalNativeCallHandler();"));
assert.ok(notif.includes('event.type === "answer"'), "global answer");
assert.ok(notif.includes("auto_accept: \"1\""), "answer navigates with auto_accept");
assert.ok(notif.includes('{ action: "reject" }'), "global end rejects ringing call");
assert.ok(notif.includes('call.direction !== "incoming"'),
  "reject only for incoming unanswered calls");
assert.ok(native.includes("answered: true"), "knownCalls marks answered");
assert.ok(native.includes("connected: true"), "knownCalls marks connected");

console.log("notif/call/deeplink fix contract mobile ok");
