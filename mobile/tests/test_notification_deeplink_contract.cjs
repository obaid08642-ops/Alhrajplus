// Notification deep-link contract (2026-12-29 lane C): legacy
// /chat/<convoId> and /sell pushes must route to real screens, and
// ChatScreen must honour a convo-only param (notification tap).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const notif = fs.readFileSync(path.join(root, "src", "notifications.js"), "utf8");
assert.ok(notif.includes('url.match(/^\\/chat\\/([^/?#]+)'), "legacy chat route");
assert.ok(notif.includes('safeNavigate(url, "Chat", { convo'), "opens exact thread");
assert.ok(notif.includes('url.startsWith("/sell?")'), "legacy sell route");
assert.ok(notif.includes('["/my-cars", "MyCars"]'), "car-document route");
const chat = fs.readFileSync(
  path.join(root, "src", "screens", "ChatScreen.js"), "utf8");
assert.ok(chat.includes("initialConvo"), "convo param read");
assert.ok(chat.includes("c.id === initialConvo"), "thread opened from list");
console.log("notification deeplink contract mobile ok");
