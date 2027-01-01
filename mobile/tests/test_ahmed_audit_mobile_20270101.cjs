// Expanded proactive mobile audit 2027-01-01 (Android+iOS journeys,
// excluding search/stories/map/posting/bottom-bar slices).
// Run from repo root: node mobile/tests/test_ahmed_audit_mobile_20270101.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const chat = read("mobile/src/screens/ChatScreen.js");
const fab = read("mobile/src/components/AIAssistantFab.js");
const notif = read("mobile/src/notifications.js");
const listing = read("mobile/src/screens/ListingDetailScreen.js");
const auctionPanel = read("mobile/src/components/AuctionPanelMobile.js");
const auctions = read("mobile/src/screens/AuctionsScreen.js");
const offers = read("mobile/src/screens/OffersScreen.js");
const more = read("mobile/src/screens/MoreScreens.js");

// 1. Android hardware/gesture back in a chat thread returns to the
//    inbox (header-back parity), claimed only while a thread is open.
assert.ok(chat.includes("BackHandler"), "chat BackHandler imported");
assert.ok(chat.includes('BackHandler.addEventListener("hardwareBackPress"'), "hardware back claimed");
assert.ok(chat.includes("if (!threadOpen) return undefined;"), "back only claimed in thread");
assert.ok(chat.includes("closeThread();\n      return true;"), "back closes thread to inbox");

// 2. Chat list status bar follows the theme (was dark icons on the
//    dark background in dark mode).
assert.ok(chat.includes('barStyle={isDark ? "light-content" : "dark-content"}'), "themed chat status bar");
assert.ok(!chat.includes('barStyle="dark-content"'), "no hardcoded dark status bar");

// 3. Call start is double-tap guarded: one shared startCall, both
//    buttons disabled while starting/visible, no inline POST handlers.
assert.ok(chat.includes("const startCall = async (kind)"), "shared startCall");
assert.ok(chat.includes("if (callStartRef.current || voiceCallVisible) return;"), "call start guard");
assert.ok(chat.includes('onPress={() => startCall("audio")}'), "audio via startCall");
assert.ok(chat.includes('onPress={() => startCall("video")}'), "video via startCall");
assert.strictEqual((chat.match(/api\.post\("\/voice\/calls"/g) || []).length, 1, "one voice-call POST site");

// 4. AI FAB never covers the chat composer (thread lives in ChatTab)
//    or auth-recovery flows.
for (const route of ["ChatTab", "ForgotPassword", "ResetPassword", "VerifyEmail"]) {
  assert.ok(fab.includes(`"${route}"`), `FAB hidden on ${route}`);
}

// 5. Notification routing: canonical country-prefixed URLs capture
//    the {cc} segment (post-736: switch browsing for public
//    surfaces, never discard it); /free is explicit; /admin
//    (web-only) opens web.
assert.ok(notif.includes("(sa|ae|kw|qa|bh|om|eg)"), "country prefix capture");
assert.ok(notif.includes("setNotificationCountrySwitcher"), "country switcher");
assert.ok(notif.includes('safeNavigate(url, "FreeSection")'), "free section explicit");
assert.ok(notif.includes("https://www.shaary.net${url}"), "admin opens web admin");

// 6. Arabic-Indic digits fold to Latin in amount/PIN inputs instead
//    of being stripped to empty (offer, price alert, bids, counter).
for (const [name, src] of [["listing", listing], ["auctionPanel", auctionPanel],
    ["auctions", auctions], ["offers", offers]]) {
  assert.ok(src.includes('from "../latinDigits"'), `${name} imports toLatinDigits`);
  assert.ok(src.includes("toLatinDigits("), `${name} folds digits`);
}
assert.ok(!listing.includes('setOfferVal(v.replace(/[^0-9.]/g, ""))'), "offer input folds first");
assert.ok(!auctionPanel.includes('textOf(v, 20).replace(/[^0-9.]/g, "")'), "bid input folds first");

// 7. Quiet-hours steppers meet the 44px touch target.
assert.ok((more.match(/minWidth: 44, minHeight: 44/g) || []).length >= 2, "quiet steppers 44px");

console.log("ahmed-audit-mobile-20270101: all assertions passed");
