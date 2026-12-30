// Earned-only coins logic (mobile twin of frontend earnedCoins.test.js).
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const src = fs.readFileSync(path.join(__dirname, "..", "src", "earnedCoins.js"), "utf8")
  .replace(/export const /g, "const ")
  .replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", src + `
module.exports = { normalizeCoinsMe, normalizeLedger, normalizeReferral,
  inviteLink, referralOpenPayload, spendPayload, normalizeSpendResult,
  featuredState, purposeLabelKey, normalizeAdminReferrals };`)(mod, mod.exports);
const e = mod.exports;

// Byte-identical shared logic with web.
assert.strictEqual(
  fs.readFileSync(path.join(__dirname, "..", "src", "earnedCoins.js"), "utf8"),
  fs.readFileSync(path.join(__dirname, "..", "..", "frontend", "src", "lib", "earnedCoins.js"), "utf8"),
  "earnedCoins.js must stay byte-identical web/mobile");

const coins = e.normalizeCoinsMe({
  balance: "120",
  config: { referral_coins: 20, boost_products: [
    { id: "feature_24h", cost: 100, duration_hours: 24 },
    { id: "feature_1h", cost: 15, duration_hours: 1 },
  ] },
});
assert.strictEqual(coins.balance, 120);
assert.strictEqual(coins.rewardCoins, 20);
assert.deepStrictEqual(coins.packages.map((p) => p.id), ["feature_1h", "feature_24h"]);
assert.strictEqual(e.normalizeCoinsMe({ balance: "abc" }), null);

const rows = e.normalizeLedger({ items: [
  { id: 1, amount: 20, purpose: "qualified_referral" },
  { id: 2, amount: -15, type: "listing_boost" },
] });
assert.strictEqual(rows.length, 2);
assert.strictEqual(e.purposeLabelKey(rows[1]), "تمييز إعلان بالعملات المكتسبة");

const ref = e.normalizeReferral({ referral_code: "ABC123", invited_count: 3, qualified_count: 2 });
assert.strictEqual(e.inviteLink(ref, "https://www.shaary.net"),
  "https://www.shaary.net/register?ref=ABC123");
assert.deepStrictEqual(e.referralOpenPayload("ABC123"),
  { code: "ABC123", referral_code: "ABC123" });

assert.deepStrictEqual(e.spendPayload("l1", { id: "feature_1h", kind: "feature" }, "key-1"), {
  listing_id: "l1", product_id: "feature_1h",
  purpose: "feature", idempotency_key: "key-1",
});
assert.strictEqual(e.normalizeSpendResult(
  { balance_after: 105, featured_until: "2026-12-31T00:00:00Z" }, {}).balanceAfter, 105);

const now = Date.parse("2026-12-30T00:00:00Z");
assert.strictEqual(e.featuredState(
  { is_boosted: true, boost_until: "2026-12-29T00:00:00Z" }, now).featured, false);
assert.strictEqual(e.featuredState(
  { is_featured: true, featured_until: "2026-12-31T00:00:00Z" }, now).featured, true);

assert.strictEqual(e.normalizeAdminReferrals([
  { id: "r1", inviter_code: "ABC", status: "qualified", reward_points: 20 },
])[0].rewardCoins, 20);

console.log("PASS earned-only coins logic (mobile)");
