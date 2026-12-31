// Listing price-history contract (mobile twin of
// frontend/src/lib/priceHistory.test.js).
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const src = fs.readFileSync(path.join(root, "mobile/src/priceHistory.js"), "utf8")
  .replace(/export const /g, "const ")
  .replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", src + `
module.exports = { PRICE_HISTORY_LABEL_KEYS, currencySymbolFor,
  normalizePriceHistory, formatChangePct, fillTemplate, chartGeometry };`)(mod, mod.exports);
const ph = mod.exports;

// Byte-identical shared logic with web.
assert.strictEqual(
  fs.readFileSync(path.join(root, "mobile/src/priceHistory.js"), "utf8"),
  fs.readFileSync(path.join(root, "frontend/src/lib/priceHistory.js"), "utf8"),
  "priceHistory.js must stay byte-identical web/mobile");

const down = ph.normalizePriceHistory({
  points: [
    { price_minor: 100000, recorded_at: "2026-12-01T00:00:00Z" },
    { price_minor: 90000, recorded_at: "2026-12-10T00:00:00Z" },
    { price_minor: 80000, recorded_at: "2026-12-20T00:00:00Z" },
  ],
  first_minor: 100000, lowest_minor: 80000, current_minor: 80000,
  change_pct: -20, currency_code: "SAR",
});
assert.strictEqual(down.points.length, 3);
assert.strictEqual(down.lowestMinor, 80000);
assert.strictEqual(down.direction, "down");
assert.strictEqual(down.currencyCode, "SAR");

// Hidden: failure shapes and a single point.
assert.strictEqual(ph.normalizePriceHistory(null), null);
assert.strictEqual(ph.normalizePriceHistory({}), null);
assert.strictEqual(ph.normalizePriceHistory({ points: [
  { price_minor: 5000, recorded_at: "2026-12-01T00:00:00Z" },
] }), null);
assert.strictEqual(ph.normalizePriceHistory({ points: [
  { price_minor: 5000, recorded_at: "2026-12-01T00:00:00Z" },
  { price_minor: "abc", recorded_at: "2026-12-02T00:00:00Z" },
] }), null);

// Rise/flat + derived summary when server fields are absent.
const up = ph.normalizePriceHistory({ points: [
  { price_minor: 50000, recorded_at: "2026-12-01T00:00:00Z" },
  { price_minor: 60000, recorded_at: "2026-12-05T00:00:00Z" },
], currency_code: "kwd" });
assert.strictEqual(up.direction, "up");
assert.strictEqual(up.changePct, 20);
assert.strictEqual(up.currencyCode, "KWD");
assert.strictEqual(ph.formatChangePct(-12.54), "12.5");
assert.strictEqual(ph.fillTemplate("down {pct}", { pct: "20%" }), "down 20%");
assert.strictEqual(ph.currencySymbolFor("KWD"), "د.ك");

// Geometry: time-scaled, inverted, RTL-mirrored, flat at mid-height.
const geo = ph.chartGeometry(down.points, 320, 96, 8, false);
assert.strictEqual(geo.coords[0].x, 8);
assert.strictEqual(geo.coords[2].x, 312);
assert.strictEqual(geo.coords[0].y, 8);
assert.strictEqual(geo.coords[2].y, 88);
assert.strictEqual(geo.lowestCoord.priceMinor, 80000);
const rtl = ph.chartGeometry(down.points, 320, 96, 8, true);
assert.strictEqual(rtl.coords[0].x, 312);
assert.strictEqual(rtl.coords[2].x, 8);

// Panel wiring: endpoint, hide-on-failure, plain SVG, a11y, mount.
const panel = fs.readFileSync(
  path.join(root, "mobile/src/components/PriceHistoryPanelMobile.js"), "utf8");
assert.ok(panel.includes("/price-history"), "panel consumes the endpoint");
assert.ok(panel.includes("normalizePriceHistory(data)"));
assert.ok(panel.includes(".catch("), "failure hides the panel");
assert.ok(panel.includes("if (!id || !history) return null;"));
assert.ok(panel.includes("react-native-svg"), "plain SVG, no chart library");
assert.ok(!/victory|nivo|recharts/.test(panel));
assert.ok(panel.includes("accessibilityLabel"));
assert.ok(panel.includes('testID="price-history-panel"'));

const detail = fs.readFileSync(
  path.join(root, "mobile/src/screens/ListingDetailScreen.js"), "utf8");
assert.ok(detail.includes("PriceHistoryPanelMobile"), "mounted on detail screen");
assert.ok(detail.includes("!isJobListing(listing) && <PriceHistoryPanelMobile"));

// All label keys present in every mobile dictionary (6th language is
// Arabic, the source key itself).
for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
  const table = fs.readFileSync(path.join(root, `mobile/src/i18n/${lang}.js`), "utf8");
  for (const key of ph.PRICE_HISTORY_LABEL_KEYS) {
    assert.ok(table.includes(JSON.stringify(key)), `${lang} missing ${key}`);
  }
}

console.log("PASS price-history contract (mobile)");
