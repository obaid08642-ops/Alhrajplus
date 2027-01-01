// Batch-realtime (2027-01-01) mobile contract: tab bar + bell share
// one badge-summary poller (was full conversation list q30s + bell
// unread-count per focus/push); call poll reads state from the
// signals response; chat polls pause in background and receipts are
// written only when the tail advances.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

(async () => {
  const root = path.join(__dirname, "..");
  const mod = await import(
    pathToFileURL(path.join(root, "src", "badgeSummary.js")).href);

  assert.deepEqual(
    mod.parseBadgeSummary({ chat_unread: 3, notifications_unread: 2 }),
    { chatUnread: 3, notificationsUnread: 2, incomingCall: null });
  assert.equal(mod.parseBadgeSummary({ chat_unread: "3" }), null);
  assert.equal(mod.parseBadgeSummary(null), null);

  // Coalescing + hidden pause + ringing acceleration, fake timers.
  const timers = [];
  let fetches = 0;
  let hidden = false;
  let clock = 1000000;
  let payload = { chat_unread: 1, notifications_unread: 0, incoming_call: null };
  const poller = mod.createBadgeSummaryPoller({
    fetchSummary: async () => { fetches += 1; return payload; },
    baseIntervalMs: 30000,
    ringingIntervalMs: 3000,
    isHidden: () => hidden,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
    now: () => clock,
  });
  const settle = async () => {
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  };
  const seenA = [];
  const seenB = [];
  poller.subscribe("u1", (s) => seenA.push(s));
  poller.subscribe("u1", (s) => seenB.push(s));
  await settle();
  assert.equal(fetches, 1, "two subscribers, one fetch");
  assert.equal(seenA.at(-1).chatUnread, 1);
  assert.equal(seenB.at(-1).chatUnread, 1);
  assert.equal(timers.at(-1).ms, 30000, "previous tab cadence kept");

  hidden = true;
  const t = timers.shift();
  await t.fn(); await settle();
  assert.equal(fetches, 1, "backgrounded: zero requests");
  hidden = false;
  payload = {
    chat_unread: 1, notifications_unread: 1,
    incoming_call: { call_id: "c1", conversation_id: "cv1", caller_id: "u2", kind: "audio", created_at: 5 },
  };
  // Poke spam right after the fresh fetch mints no request...
  poller.poke();
  await settle();
  assert.equal(fetches, 1, "poke inside 10s of fresh summary is throttled");
  // ...but returning after a real background spell refreshes now.
  clock += 30000;
  poller.poke();
  await settle();
  assert.equal(fetches, 2, "foreground poke refreshes now");
  assert.equal(timers.at(-1).ms, 3000, "ringing accelerates");

  // Source wiring: no surface polls the old endpoints on a timer.
  const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
  const tab = read("src/components/FloatingTabBar.js");
  assert.ok(tab.includes("subscribeBadgeSummary"), "tab bar on shared poller");
  assert.ok(!tab.includes('api.get("/chat/conversations")'),
    "tab bar no longer fetches full list");
  assert.ok(tab.includes("data.conversations") && tab.includes("unread_count"),
    "unreadOfConversations reads the real server shape");
  const bell = read("src/components/NotificationBell.js");
  assert.ok(bell.includes("subscribeBadgeSummary"), "bell on shared poller");
  assert.ok(!bell.includes("/notifications/unread-count"),
    "bell no longer fetches unread-count separately");
  const call = read("src/components/NativeVoiceCall.native.js");
  assert.ok(call.includes("recOf(data).call?.state"),
    "call state rides signals response");
  const chat = read("src/screens/ChatScreen.js");
  assert.ok(chat.includes("receiptSeqRef"), "receipt writes deduped by seq");
  assert.ok(chat.includes('AppState.currentState === "active"'),
    "chat polls pause in background");
  assert.ok(chat.includes("recOf(data).call"),
    "incoming recovery uses signals call row");
  const client = read("src/badgeSummaryClient.js");
  assert.ok(client.includes('"/chat/badge-summary"'), "client hits summary");
  assert.ok(client.includes("baseIntervalMs: 30000"), "30s cadence kept");

  // Post-747: chat socket mints a scoped WS ticket (web parity);
  // splash plugin + logo materialisation on entrypoints.
  const sock = read("src/useChatSocket.js");
  assert.ok(sock.includes('api.post("/ws/ticket"'), "ticket minted over REST");
  assert.ok(sock.includes("&ticket=${encodeURIComponent(ticket)}"),
    "ticket rides socket URL, full token is fallback only");
  const appJson = JSON.parse(read("app.json"));
  assert.equal(appJson.expo.splash, undefined, "legacy splash key retired");
  const splashPlugin = appJson.expo.plugins.find(
    (pl) => Array.isArray(pl) && pl[0] === "expo-splash-screen");
  assert.ok(splashPlugin, "expo-splash-screen plugin configured");
  assert.equal(splashPlugin[1].dark.backgroundColor, "#0F0F10");
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.dependencies["expo-splash-screen"], "~31.0.13");
  for (const script of ["start", "android", "ios", "web"]) {
    assert.ok(pkg.scripts[script].includes("generate-logo-assets.mjs"),
      `${script} materialises the logo mark first`);
  }
  const appJs = read("App.js");
  assert.ok(appJs.includes("preventAutoHideAsync"), "splash held to first frame");
  assert.ok(appJs.includes("setTimeout(hideNativeSplash, 3000)"),
    "splash hard-cap hide");

  console.log("batch-realtime mobile contract: ok");
})().catch((err) => { console.error(err); process.exit(1); });
