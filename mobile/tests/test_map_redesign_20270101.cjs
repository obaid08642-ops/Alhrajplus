// Map root redesign (owner screenshot 2027-01-01) — mobile parity
// contracts: bottom boundary above the floating bar, fixed search
// pill + category chips over the map, category-icon markers,
// clean filter sheet, bottom listing card strip, embedded
// detail/post map. Arabic labels shape natively in MapLibre
// Native (no RTL plugin on Android/iOS).
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");
const native = read("src", "screens", "MapScreen.native.js");
const web = read("src", "screens", "MapScreen.web.js");
const shared = read("src", "reelsMap.js");

// Shared contract values.
assert.ok(shared.includes("MAP_BOTTOM_RESERVE = 120"), "reserve 120");
assert.ok(shared.includes("categoryMarkerKind"), "marker kinds shared");
assert.strictEqual(
  shared,
  fs.readFileSync(path.join(__dirname, "..", "..", "frontend", "src", "lib", "reelsMap.js"), "utf8"),
  "reelsMap.js byte-identical web/mobile");

// Native: boundary + overlay shape + markers + card strip.
for (const needle of [
  "MAP_BOTTOM_RESERVE + Math.max(0, insets?.bottom || 0)",
  'testID="map-search-bar"',
  'testID="map-search-input"',
  'testID="map-category-chips"',
  'testID="map-filters-btn"',
  'testID="map-filters-sheet"',
  'testID="map-locate-btn"',
  'testID="map-count"',
  'testID="map-pin-list"',
  'testID="map-empty"',
  'testID="map-error"',
  "categoryMarkerKind(item.category)",
  "Marker",
  "StandaloneFloatingTabBar",
]) {
  assert.ok(native.includes(needle), `native map missing ${needle}`);
}
// Old cluttered stacked header is gone.
assert.ok(!native.includes("styles.header"), "old header removed");
assert.ok(!native.includes("خريطة الإعلانات\")}</Text>"), "old title block removed");

// Mobile web: same shape as accessible list, reserve applied.
for (const needle of [
  "MAP_BOTTOM_RESERVE",
  'testID="map-search-input"',
  'testID="map-category-chips"',
  'testID="map-pin-list"',
  "category_id",
  "CategoryIcon",
]) {
  assert.ok(web.includes(needle), `mobile web map missing ${needle}`);
}

// Detail + post embedded map journeys.
const listingMap = read("src", "components", "ListingMap.native.js");
assert.ok(listingMap.includes("categoryMarkerKind(category)"), "detail/post category marker");
assert.ok(listingMap.includes("onPinChange"), "tap-to-pin picker");
assert.ok(fs.existsSync(path.join(__dirname, "..", "src", "components", "ListingMap.web.js")),
  "ListingMap web fallback exists");
const detail = read("src", "screens", "ListingDetailScreen.js");
assert.ok(detail.includes('testID="mobile-listing-map"'), "detail embedded map");
const post = read("src", "screens", "PostScreen.js");
assert.ok(post.includes('testID="post-pin-map"'), "post pin picker map");
assert.ok(post.includes("onPinChange"), "post pin change wired");

console.log("map redesign mobile contracts ok");
