// Competitor touches (2026-12-31) mobile contract:
// 1) Home carousel is always multi-slide (post/cars/realestate/
//    phones/free) even with no deals/auctions, real routes only,
//    original icon/shape art, no external images, auto-advance
//    with touch pause + reduced motion.
// 2) Rotating search placeholder (home header + search screen),
//    only while empty/unfocused, reduced-motion frozen.
// 3) Distinctive touch: segmented progress bar driving advance.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

// --- pure rotation logic ---
const pureSrc = read("src/placeholderRotation.js")
  .replace(/export const /g, "const ")
  .replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", pureSrc +
  "\nmodule.exports = { PLACEHOLDER_INTERVAL_MS, nextPlaceholderIndex," +
  " placeholderAt, shouldRotatePlaceholder };")(mod, mod.exports);
const { PLACEHOLDER_INTERVAL_MS, nextPlaceholderIndex,
  placeholderAt, shouldRotatePlaceholder } = mod.exports;

assert.ok(PLACEHOLDER_INTERVAL_MS >= 1500 && PLACEHOLDER_INTERVAL_MS <= 5000);
assert.strictEqual(nextPlaceholderIndex(0, 5), 1);
assert.strictEqual(nextPlaceholderIndex(4, 5), 0, "wraps");
assert.strictEqual(nextPlaceholderIndex(0, 0), 0, "empty safe");
assert.strictEqual(nextPlaceholderIndex(-3, 5), 0, "negative safe");
assert.strictEqual(nextPlaceholderIndex("x", 5), 0, "garbage safe");
assert.strictEqual(placeholderAt(["a", "b"], 3), "b", "modulo");
assert.strictEqual(placeholderAt([], 0), "");
assert.strictEqual(placeholderAt(null, 0), "");
assert.strictEqual(placeholderAt(["a"], -1), "a");
assert.strictEqual(shouldRotatePlaceholder(
  { active: true, reducedMotion: false, count: 5 }), true);
assert.strictEqual(shouldRotatePlaceholder(
  { active: false, reducedMotion: false, count: 5 }), false,
  "no rotation while focused/non-empty (caller folds into active)");
assert.strictEqual(shouldRotatePlaceholder(
  { active: true, reducedMotion: true, count: 5 }), false,
  "reduced motion freezes rotation");
assert.strictEqual(shouldRotatePlaceholder(
  { active: true, reducedMotion: false, count: 1 }), false);
assert.strictEqual(shouldRotatePlaceholder(), false);

// --- hook wiring ---
const hook = read("src/useRotatingPlaceholder.js");
assert.ok(hook.includes("AccessibilityInfo.isReduceMotionEnabled"),
  "hook reads reduced motion");
assert.ok(hook.includes("reduceMotionChanged"),
  "hook follows reduced-motion changes live");
assert.ok(hook.includes("clearInterval"), "hook cleans up interval");

// --- home carousel: always multi-slide, real routes ---
const home = read("src/screens/HomeScreen.js");
const app = read("App.js");
for (const key of ["post", "cars", "realestate", "phones", "free"]) {
  assert.ok(home.includes(`key: "${key}"`), `always-on slide ${key}`);
  assert.ok(home.includes(`home-carousel-${key}`), `testID ${key}`);
}
// The five always-on slides must not be gated on deals/auctions data.
const slidesBlock = home.slice(home.indexOf("const slides = ["),
  home.indexOf("const safeIndex"));
const unconditional = slidesBlock.slice(0, slidesBlock.indexOf("...(hasDeals"));
for (const key of ["post", "cars", "realestate", "phones", "free"]) {
  assert.ok(unconditional.includes(`key: "${key}"`),
    `${key} slide is unconditional`);
}
assert.ok(slidesBlock.includes("...(hasDeals ?"), "deals stay conditional");
assert.ok(slidesBlock.includes("...(hasAuctions ?"),
  "auctions stay conditional");
// Real routes, verified against App.js registrations.
for (const route of ["Post", "CategoryListings", "FreeSection",
  "Deals", "Auctions"]) {
  assert.ok(app.includes(`name="${route}"`), `route ${route} registered`);
  assert.ok(slidesBlock.includes(`route: "${route}"`),
    `carousel uses route ${route}`);
}
for (const cat of ["cars", "realestate", "phones"]) {
  assert.ok(slidesBlock.includes(`categoryKey: "${cat}"`),
    `categoryKey ${cat}`);
}
// Subtitles + original icon/shape art, no external images.
assert.ok((slidesBlock.match(/subtitle: t\(/g) || []).length >= 7,
  "every slide has a subtitle");
for (const icon of ["Megaphone", "CarFront", "House", "Smartphone", "Gift"]) {
  assert.ok(home.includes(icon), `slide icon ${icon}`);
}
assert.ok(home.includes("SlideArt"), "shape artwork component");
assert.ok(!/https?:\/\//.test(home), "no external image URLs on home");
assert.ok(!/<Image[\s>]/.test(home), "carousel uses no raster images");
// Auto-advance: touch pause, background pause, reduced motion.
assert.ok(home.includes("onTouchStart") && home.includes("setPaused(true)"),
  "touch pauses auto-advance");
assert.ok(home.includes("AccessibilityInfo.isReduceMotionEnabled"),
  "carousel reads reduced motion");
assert.ok(home.includes("AppState"), "backgrounding pauses advance");
// Distinctive touch: segmented progress drives the advance.
assert.ok(home.includes("home-carousel-segments"), "segmented progress bar");
assert.ok(home.includes("home-carousel-segment-"), "tappable segments");
assert.ok(home.includes("Animated.timing(progress"),
  "progress animation drives auto-advance");
assert.ok(home.includes("hapticSelection"), "manual slide move haptic");

// --- rotating placeholder surfaces ---
for (const phrase of ["ابحث عن موبايل...", "ابحث عن سيارة...",
  "ابحث عن عقار...", "ابحث عن وظيفة..."]) {
  assert.ok(home.includes(`t("${phrase}")`), `home phrase ${phrase}`);
}
assert.ok(home.includes("home-search-placeholder"),
  "home header placeholder testID");
const search = read("src/screens/SearchScreen.js");
for (const phrase of ["ابحث عن موبايل...", "ابحث عن سيارة...",
  "ابحث عن عقار...", "ابحث عن وظيفة..."]) {
  assert.ok(search.includes(`t("${phrase}")`), `search phrase ${phrase}`);
}
assert.ok(search.includes("!q && !searchFocused"),
  "rotation only while empty and unfocused");
assert.ok(search.includes("onFocus") && search.includes("onBlur"),
  "focus tracked");
assert.ok(search.includes("placeholder={searchPlaceholder"),
  "rotating placeholder bound to input");

console.log("PASS competitor touches mobile: always-multi-slide carousel" +
  " + rotating placeholder + segmented progress");
