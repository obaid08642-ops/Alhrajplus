// S32b (U-082/U-083) mobile: card stats honesty + giveaway label +
// screens/routes wired, no payment/subscription surface.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const src = fs.readFileSync(
  path.join(__dirname, "..", "src", "freeGrowth.js"), "utf8")
  .replace(/export const /g, "const ")
  .replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", src +
  "\nmodule.exports = { cardStatsOf, giveawayBlockOf, CLAIM_STATUS_LABELS };")(
  mod, mod.exports);
const { cardStatsOf, giveawayBlockOf, CLAIM_STATUS_LABELS } = mod.exports;

assert.strictEqual(cardStatsOf({}), null);
assert.strictEqual(cardStatsOf({ card_stats: { views: null } }), null);
assert.strictEqual(
  cardStatsOf({ card_stats: { views: 0 } }).views, 0);
assert.strictEqual(cardStatsOf({ card_stats: {
  views: 1, response: { bucket: "within_hour", samples: 2 },
} }).responseBucket, null);
const ok = cardStatsOf({ card_stats: {
  response: { bucket: "same_day", samples: 7 } } });
assert.strictEqual(ok.responseBucket, "same_day");
assert.strictEqual(ok.responseSamples, 7);
assert.strictEqual(giveawayBlockOf({ price: 1 }), null);
assert.strictEqual(giveawayBlockOf({ giveaway_block: {
  kind: "donation", state: "claimed" } }).claimed, true);

const app = fs.readFileSync(path.join(__dirname, "..", "App.js"), "utf8");
for (const name of ["FreeSection", "Entities", "Entity"]) {
  assert.ok(app.includes(`name="${name}"`), `route ${name}`);
}
const screens = fs.readFileSync(path.join(
  __dirname, "..", "src", "screens", "FreeGrowthScreens.js"), "utf8");
assert.ok(!/subscription|checkout|payment/i.test(
  screens.replace(/No subscription[^.]*/g, "")),
  "no payment surface in free screens");
assert.deepStrictEqual(Object.keys(CLAIM_STATUS_LABELS).sort(),
  ["accepted", "cancelled", "declined", "pending"]);
for (const needle of ["/giveaway/claims/mine", "/decide",
  "/viewings/meeting-points", "/audit", "api.patch", "entity-detach",
  "claim-accept", "claim-cancel"]) {
  assert.ok(screens.includes(needle), `wired ${needle}`);
}
console.log("s32b mobile free growth: ok");
