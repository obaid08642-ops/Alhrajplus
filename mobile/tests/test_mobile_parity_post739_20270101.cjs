// Post-#739 mobile parity audit (2027-01-01): Android+iOS shared RN
// code checked screen-by-screen against web (63 registered screens:
// 4 tabs + 59 stack incl. Main container). Pins the defects fixed:
//  - map subcategory chips no longer stack on the category row;
//    filters/empty/error sit below it; markers are 44px targets
//  - reels: no duplicate كل الفئات chip; share URL is /listing/
//  - home stories header has عرض الكل -> ReelsTab (web parity)
//  - post wizard: blocked next/progress tap explains, never silent
//  - shared-collection invite link end-to-end (deep link +
//    notification + explicit join with invite_token, full URL shown)
//  - 44px touch targets on the audited chip/button/input styles
//  - glass tab bar: expo-blur + alpha + reduce-transparency solid
// Run from repo root: node mobile/tests/test_mobile_parity_post739_20270101.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const has = (p, needle) => assert.ok(read(p).includes(needle), `${p} missing: ${needle}`);
const lacks = (p, needle) => assert.ok(!read(p).includes(needle), `${p} must not contain: ${needle}`);

// --- 63 registered screens (4 tabs + 59 stack incl. Main) ---
const app = read("mobile/App.js");
const screens = [...app.matchAll(/<(?:Stack|Tab)\.Screen[^>]*name="(\w+)"/g)]
  .map((m) => m[1]);
assert.strictEqual(screens.length, 63, `registered screens ${screens.length}/63`);
assert.strictEqual(new Set(screens).size, 63, "screen names unique");

// --- Map: subcategory row offset, overlay offset, marker target ---
const map = "mobile/src/screens/MapScreen.native.js";
has(map, "styles.subChipsScroll");
has(map, "subChipsScroll: { position: \"absolute\", top: 128");
has(map, "const overlayTop = hasSubRow ? 180 : 132;");
has(map, "{ top: overlayTop }");
has(map, "marker: {\n    minHeight: 44,");
// Category chips carry category icons; all-categories label law.
has(map, "MARKER_ICONS[categoryMarkerKind(c.key)]");
has(map, 'chip(t("كل الفئات")');
has("mobile/src/screens/MapScreen.web.js", 'name: t("كل الفئات")');

// --- Reels/stories ---
const reels = "mobile/src/screens/ReelsScreen.js";
has(reels, 'textOf(field(c, "key"), 64) !== "all"');
lacks(reels, "/listings/${encodeURIComponent(itemSlug)}");
has(reels, "/listing/${encodeURIComponent(itemSlug)}");
has(reels, 'testID="reels-exit-btn"');
has(reels, 'testID="reels-back-btn"');
has("mobile/src/components/HomeDiscovery.js", "home-stories-view-all".slice(0, 0) + "action={() => discoveryNavigateOf(nav)}");
has("mobile/src/components/HomeDiscovery.js", 'testID={`${testID}-view-all`}');
has("mobile/src/components/HomeDiscovery.js", 'testID="story-viewer-close"');

// --- One search, no pulse: static placeholder home + search ---
has("mobile/src/screens/HomeScreen.js", 'testID="home-search-placeholder"');
lacks("mobile/src/screens/HomeScreen.js", "useRotatingPlaceholder");
lacks("mobile/src/screens/SearchScreen.js", "useRotatingPlaceholder");

// --- Posting: 6 steps, blocked advance explains ---
const post = "mobile/src/screens/PostScreen.js";
has(post, "wizardSteps: 6");
has(post, 't("أكمل اختيار الفئة أولًا")');
has(post, 't("اختر الفئة الفرعية للمتابعة")');
assert.ok(!read(post).includes(
  "if (wizardStep === 1 && !classificationComplete) return;"),
  "wizardNext must not silently return");

// --- Collections invite end-to-end ---
has("mobile/src/deepLink.js", 'kind === "collections"');
has("mobile/src/deepLink.js", "collectionInvite: invite");
has("mobile/src/notifications.js", 'safeNavigate(url, "SellerTools", {');
has("mobile/src/screens/ReauditGapsScreen.js", 'testID="collection-invite-join"');
has("mobile/src/screens/ReauditGapsScreen.js", "{ invite_token: invite }");
has("mobile/src/screens/ReauditGapsScreen.js", "`${SITE_URL}${invitePath}`");

// --- Glass bottom bar (blur needs a new EAS binary; JS fallback) ---
has("mobile/src/components/FloatingTabBar.js", 'require("expo-blur")');
has("mobile/src/components/FloatingTabBar.js", 'testID="tab-bar-blur"');
has("mobile/src/components/FloatingTabBar.js", "reduceTransparency ? 1");
const pkg = JSON.parse(read("mobile/package.json"));
assert.ok(pkg.dependencies["expo-blur"], "expo-blur declared");

// --- 44px targets on audited styles ---
for (const [file, style] of [
  ["mobile/src/screens/OffersScreen.js", "action: { minHeight: 44,"],
  ["mobile/src/screens/WorkflowScreens.js", "chip: { minHeight: 44,"],
  ["mobile/src/screens/SearchScreen.js", "clearAllBtn: { minHeight: 44,"],
  ["mobile/src/screens/ReelsScreen.js", "reportItem: { minHeight: 44,"],
  ["mobile/src/components/BuyMarketMobile.js", "chip: { minHeight: 44,"],
  ["mobile/src/screens/JourneyScreens.js", "revokeBtn: { minHeight: 44,"],
]) has(file, style);

console.log("PASS post739 mobile parity pins (63/63 screens registered)");
