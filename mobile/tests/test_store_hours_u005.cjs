// U-005 unified store hours (mobile twin of frontend storeHours.test.js).
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

assert.strictEqual(
  fs.readFileSync(path.join(__dirname, "..", "src", "storeHours.js"), "utf8"),
  fs.readFileSync(path.join(__dirname, "..", "..", "frontend", "src", "lib", "storeHours.js"), "utf8"),
  "storeHours.js must stay byte-identical web/mobile");

const src = fs.readFileSync(path.join(__dirname, "..", "src", "storeHours.js"), "utf8")
  .replace(/export const /g, "const ")
  .replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", src + `
module.exports = { STORE_DAYS, normalizeStoreHours, serializeStoreHours,
  invalidStoreDays, storeHoursRows, isStoreOpenNow, cropRect,
  STORE_IMAGE_SPECS };`)(mod, mod.exports);
const m = mod.exports;

const state = m.normalizeStoreHours({
  sat: { open: "09:00", close: "22:00" }, fri: { closed: true }, text: "يوميًا",
});
assert.deepStrictEqual(m.serializeStoreHours(state), {
  sat: { closed: false, open: "09:00", close: "22:00" },
  fri: { closed: true }, note: "يوميًا",
});
assert.deepStrictEqual(m.storeHoursRows(state && {
  fri: { closed: true }, sat: { open: "09:00", close: "22:00" },
}).rows.map((r) => r.key), ["sat", "fri"]);
// 2026-01-03 Saturday, 2026-01-04 Sunday (overnight spill).
const hours = { sat: { open: "18:00", close: "02:00" } };
assert.strictEqual(m.isStoreOpenNow(hours, new Date(2026, 0, 4, 1, 0)), true);
assert.strictEqual(m.isStoreOpenNow(hours, new Date(2026, 0, 4, 3, 0)), false);
assert.strictEqual(m.isStoreOpenNow(null), null);
assert.deepStrictEqual(m.cropRect(1500, 1000, 3), { sx: 0, sy: 250, sw: 1500, sh: 500 });
assert.strictEqual(m.STORE_IMAGE_SPECS.logo.aspect, 1);
assert.strictEqual(m.STORE_IMAGE_SPECS.cover.aspect, 3);
const bad = m.normalizeStoreHours({ sat: { open: "09:00", close: "22:00" } });
bad.days.sat.close = "09:00";
assert.deepStrictEqual(m.invalidStoreDays(bad), ["sat"]);
console.log("PASS store hours U-005 mobile twin");
