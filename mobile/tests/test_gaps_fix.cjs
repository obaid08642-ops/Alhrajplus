// Node checks for gaps-fix mobile modules (no RN runtime needed).
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
(async () => {
  const load = async (rel, names) => {
    const src = fs.readFileSync(path.join(__dirname, "..", rel), "utf8")
      .replace(/export const /g, "const ")
      .replace(/export async function /g, "async function ")
      .replace(/export function /g, "function ")
      .replace(/export default /g, "");
    const mod = { exports: {} };
    new Function("module", "exports", "require",
      src + "\nmodule.exports = { " + names.join(", ") + " };")
      (mod, mod.exports, require);
    return mod.exports;
  };
  const admin = await load("src/adminSections.js", ["ADMIN_SECTIONS","adminParitySummary"]);
  assert.strictEqual(admin.ADMIN_SECTIONS.length, 33, "33 sections (S06: + read-only coins_referrals review)");
  assert.strictEqual(new Set(admin.ADMIN_SECTIONS.map((s) => s.key)).size, 33);
  const sum = admin.adminParitySummary();
  assert.strictEqual(sum.total, 33);
  assert.ok(sum.mobile >= 8 && sum.webOnly > 0, JSON.stringify(sum));
  const conn = await load("src/connectivity.js", ["normalizeNetState","subscribeConnectivity","fetchConnectivity"]);
  assert.deepStrictEqual(conn.normalizeNetState(null), { online: null, type: null });
  assert.strictEqual(conn.normalizeNetState({ isConnected: false }).online, false);
  assert.strictEqual(conn.normalizeNetState({ isConnected: true, isInternetReachable: false }).online, false);
  assert.strictEqual(conn.normalizeNetState({ isConnected: true, isInternetReachable: true, type: "wifi" }).online, true);
  assert.strictEqual(conn.normalizeNetState({}).online, null);
  let seen = null;
  const fake = { addEventListener: (fn) => { fn({ isConnected: false, type: "none" }); return () => {}; } };
  conn.subscribeConnectivity((s) => { seen = s; }, fake);
  assert.strictEqual(seen.online, false);
  assert.deepStrictEqual(await conn.fetchConnectivity(null), { online: null, type: null });
  console.log("ALL PASS", sum);
})().catch((e) => { console.error(e); process.exit(1); });
