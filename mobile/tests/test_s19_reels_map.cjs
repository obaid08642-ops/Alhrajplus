// S19 Reels + discovery map (mobile twin of frontend reelsMap.test.js
// plus source contracts for the native screens).
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");
const src = read("src", "reelsMap.js")
  .replace(/export const /g, "const ")
  .replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", src + `
module.exports = { cleanReels, cleanMapPins, countryCenter, isTimeoutError,
  mapParams, reelReportPayload, tileStyleUrl, REEL_MAX_DURATION_MS };`)(
  mod, mod.exports);
const m = mod.exports;

// Byte-identical shared logic with web.
assert.strictEqual(
  read("src", "reelsMap.js"),
  fs.readFileSync(path.join(__dirname, "..", "..", "frontend", "src", "lib", "reelsMap.js"), "utf8"),
  "reelsMap.js must stay byte-identical web/mobile");

const [reel] = m.cleanReels([{
  id: "r1", videos: ["https://media.example.com/a.mp4"],
  poster_url: "https://media.example.com/p.jpg",
  seller_id: "s1", reel_view_count: 7,
}]);
assert.deepStrictEqual(reel.videos, ["https://media.example.com/a.mp4"]);
assert.strictEqual(reel.poster_url, "https://media.example.com/p.jpg");
assert.strictEqual(reel.reel_view_count, 7);
assert.deepStrictEqual(m.cleanReels([{ id: "r1", video: { media_id: "m1" } }]), []);
assert.strictEqual(m.REEL_MAX_DURATION_MS, 60000);
assert.strictEqual(m.reelReportPayload("r1", "scam").reason, "scam");

const pins = m.cleanMapPins([
  { id: "a", lat: 24.7, lng: 46.7, price: 50000, currency_code: "SAR", distance_km: 3.26 },
  { id: "b", lat: null, lng: null },
]);
assert.strictEqual(pins.length, 1);
assert.strictEqual(pins[0].distance_km, 3.3);

const params = m.mapParams({
  country: "sa", categoryId: "cat-1", cityId: "city-1",
  bounds: { min_lat: 24, max_lat: 25, min_lng: 46, max_lng: 47 },
});
assert.strictEqual(params.category_id, "cat-1");
assert.strictEqual(params.category, undefined);
assert.strictEqual(m.tileStyleUrl(undefined),
  "https://tiles.openfreemap.org/styles/liberty");
assert.strictEqual(m.tileStyleUrl({ configured: false, style_url: null }), null);
assert.strictEqual(m.tileStyleUrl({
  configured: true, style_url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
}), null);
assert.strictEqual(m.countryCenter("EG").lat, 30.0444);
assert.strictEqual(m.isTimeoutError({ code: "ECONNABORTED" }), true);

// Source contracts: no OSM tiles, no fake featured, category_id sent,
// bounds refetch, report/block/view in reels.
const mapNative = read("src", "screens", "MapScreen.native.js");
assert.ok(!mapNative.includes("tile.openstreetmap.org/{z}"), "no OSM tile URL");
assert.ok(!mapNative.includes("index % 3"), "no fake featured pins");
assert.ok(!mapNative.includes("featured:"), "no featured property");
assert.ok(mapNative.includes("categoryId"), "category_id filter wired");
assert.ok(mapNative.includes("onRegionDidChange"), "bounds refetch wired");
assert.ok(mapNative.includes("categoryMarkerKind(item.category)"), "category-icon price markers");
assert.ok(mapNative.includes("item.price.toLocaleString()"), "price labels on pins");
assert.ok(mapNative.includes("map-tiles-blocked"), "explicit blocked state");
assert.ok(mapNative.includes("map-coverage"), "coverage shown");

const reels = read("src", "screens", "ReelsScreen.js");
assert.ok(reels.includes("/reel-view"), "view counting wired");
assert.ok(reels.includes('api.post("/reports"'), "report wired");
assert.ok(reels.includes("/blocks/"), "block wired");
assert.ok(reels.includes("category_id"), "reel category filter wired");
assert.ok(reels.includes("poster_url"), "poster wired");

const mapWeb = read("src", "screens", "MapScreen.web.js");
assert.ok(mapWeb.includes("cleanMapPins(data.items)"), "web map reads items");
assert.ok(mapWeb.includes("map-error"), "web map explicit error");

console.log("s19 reels/map mobile contract: OK");
