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
  // P12: 32 sections mirror the 32 web tabs (stale S06 "ads" orphan
  // removed); only read-only in-screen cards count as mobile surface,
  // user-surface routes are not admin parity (web-only law, U-123).
  assert.strictEqual(admin.ADMIN_SECTIONS.length, 32, "32 sections mirror web tabs");
  assert.strictEqual(new Set(admin.ADMIN_SECTIONS.map((s) => s.key)).size, 32);
  assert.ok(!admin.ADMIN_SECTIONS.some((s) => s.key === "ads"));
  const sum = admin.adminParitySummary();
  assert.deepStrictEqual({ ...sum }, { total: 32, mobile: 3, webOnly: 29 });
  assert.ok(admin.ADMIN_SECTIONS.every((s) => s.webOnly === true || s.inScreen));
  const conn = await load("src/connectivity.js", ["normalizeNetState","subscribeConnectivity","fetchConnectivity"]);
  assert.deepStrictEqual(conn.normalizeNetState(null), { online: null, type: null, cellularGeneration: null });
  assert.strictEqual(conn.normalizeNetState({ isConnected: false }).online, false);
  assert.strictEqual(conn.normalizeNetState({ isConnected: true, isInternetReachable: false }).online, false);
  assert.strictEqual(conn.normalizeNetState({ isConnected: true, isInternetReachable: true, type: "wifi" }).online, true);
  assert.strictEqual(conn.normalizeNetState({}).online, null);
  let seen = null;
  const fake = { addEventListener: (fn) => { fn({ isConnected: false, type: "none" }); return () => {}; } };
  conn.subscribeConnectivity((s) => { seen = s; }, fake);
  assert.strictEqual(seen.online, false);
  assert.deepStrictEqual(await conn.fetchConnectivity(null), { online: null, type: null, cellularGeneration: null });
  console.log("ALL PASS", sum);
})().catch((e) => { console.error(e); process.exit(1); });
