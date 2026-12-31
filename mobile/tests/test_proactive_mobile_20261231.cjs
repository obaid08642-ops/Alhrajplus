// Proactive mobile audit 2026-12-31: navigation traps, chat socket
// root causes, home categories/feed error states. Run from repo root.
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const app = read("mobile/App.js");
const chat = read("mobile/src/screens/ChatScreen.js");
const home = read("mobile/src/screens/HomeScreen.js");
const sock = read("mobile/src/useChatSocket.js");
const post = read("mobile/src/screens/PostScreen.js");
const search = read("mobile/src/screens/SearchScreen.js");
const auth = read("mobile/src/screens/AuthScreens.js");

// 1. Every titled stack screen gets a back button even as first route
//    (deep link / notification cold start): pop or reset to Main.
assert.ok(app.includes("headerLeft: ({ canGoBack })"), "stack headerLeft fallback");
assert.ok(app.includes('testID="stack-header-back"'), "header back testID");
assert.ok(app.includes('routes: [{ name: "Main" }]'), "header back resets to Main");

// 2. Stack Chat list/guest: back button + standalone bottom bar;
//    thread back is RTL-aware; reconnecting banner exists.
assert.ok(chat.includes('isStackChat'), "stack chat detection");
assert.ok((chat.match(/testID="chat-list-back"/g) || []).length >= 2, "chat list+guest back");
assert.ok((chat.match(/StandaloneFloatingTabBar activeKey="ChatTab"/g) || []).length >= 2, "chat standalone bar");
assert.ok(chat.includes('testID="chat-reconnecting"'), "reconnecting banner");
assert.ok(chat.includes("I18nManager.isRTL ? <ChevronRight"), "RTL back icon");
// Opening a conversation must never fail silently into a dead list.
assert.ok((chat.match(/تعذر فتح المحادثة/g) || []).length >= 2, "open-conversation error surfaced");
assert.ok(!chat.includes("if (opened) setActiveConvoId(opened.conversation_id);\n      } catch (_) {}"), "no swallowed open failure");

// 3. Socket root causes: expired token refresh, half-open watchdog,
//    foreground reconnect, reconnecting flag only after a real drop.
assert.ok(sock.includes("tokenExpiresSoon"), "exp check");
assert.ok(sock.includes('api.get("/auth/me")'), "forces REST refresh path");
assert.ok(sock.includes("lastFrameAtRef"), "pong watchdog");
assert.ok(sock.includes("70000"), "watchdog window");
assert.ok(sock.includes('AppState.addEventListener("change"'), "foreground reconnect");
assert.ok(sock.includes("everConnectedRef"), "reconnecting only after drop");
assert.ok(sock.includes("return { send, connected, reconnecting, subscribe }"), "reconnecting exported");

// 4. Home: categories two rows of four + show more, loading skeleton,
//    error+retry (never silently missing), feed error != empty market.
assert.ok(home.includes("liveCategories.slice(0, 8)"), "8 categories = two rows");
assert.ok(home.includes('t("عرض المزيد")'), "show more label");
assert.ok(home.includes('testID="home-cats-loading"') || home.includes('"home-cats-loading"'), "cats skeleton");
assert.ok(home.includes('testID="home-cats-retry"'), "cats retry");
assert.ok(home.includes('testID="home-feed-error"'), "feed error state");
assert.ok(home.includes('testID="home-feed-retry"'), "feed retry");
assert.ok(!home.includes('}).catch(() => {});\n    try {\n      const lists'), "categories failure not swallowed");

// 5. Post/Search back falls back to Main as first route; 48dp targets.
assert.ok(post.includes('testID="post-back"') && post.includes("canGoBack"), "post back fallback");
assert.ok(search.includes('testID="search-back"') && search.includes("canGoBack"), "search back fallback");
assert.ok(chat.includes("minWidth: 48,\n    minHeight: 48"), "chat headBtn 48dp");

// 6. No flag emoji in language labels.
assert.ok(!/[\u{1F1E6}-\u{1F1FF}]/u.test(auth), "no flag emoji");

// 7. New strings exist in every locale.
for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
  const loc = read(`mobile/src/i18n/${lang}.js`);
  for (const key of ["تعذر فتح المحادثة", "تعذر تحميل الأقسام", "تعذر تحميل الإعلانات"]) {
    assert.ok(loc.includes(`"${key}"`), `${lang} missing ${key}`);
  }
}
console.log("proactive mobile 20261231: all assertions passed");
