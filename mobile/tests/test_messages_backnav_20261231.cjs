// Owner report 2026-12-31: universal mobile back + inbox polling.
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const root = path.join(__dirname, "..");
const app = fs.readFileSync(path.join(root, "App.js"), "utf8");
const chat = fs.readFileSync(path.join(root, "src/screens/ChatScreen.js"), "utf8");

// Every stack screen inherits headerLeft back with Main fallback.
assert(app.includes('testID="stack-header-back"'), "global back button");
assert(app.includes("headerLeft: ({ canGoBack })"), "canGoBack check");
assert(app.includes('routes: [{ name: "Main" }]'), "Main fallback");
// headerShown:false screens carry their own back/home affordance.
for (const f of ["PostScreen.js", "ChatScreen.js", "SearchScreen.js", "AuthScreens.js"]) {
  const src = fs.readFileSync(path.join(root, "src/screens", f), "utf8");
  assert(/goBack|goHome|onBack/.test(src), `${f} own back`);
}
// Inbox polls while focused (per-conversation socket cannot).
// Batch-realtime: same 8s cadence, skipped while backgrounded.
assert(chat.includes('AppState.currentState === "active") loadConvos()'),
  "inbox polling");
assert(chat.includes("}, 8000);"), "inbox polling cadence");
console.log("messages-backnav contract PASS");
