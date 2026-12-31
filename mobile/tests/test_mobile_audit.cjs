// Unit + contract tests for deep-audit-mobile patch. Run from repo root:
//   node <stage>/tests/test_mobile_audit.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
function loadPure(p, stubs = {}) {
  let src = read(p);
  for (const [k, v] of Object.entries(stubs)) src = src.replace(k, v);
  src = src.replace(/^import[^;]+;$/gm, "").replace(/export (async function|function|const)/g, "$1");
  const names = [...read(p).matchAll(/export (?:async function|function|const) (\w+)/g)].map(m => m[1]);
  const mod = { exports: {} };
  new Function("module", "exports", src + `\nmodule.exports={${names.join(",")}};`)(mod, mod.exports);
  return mod.exports;
}
(async () => {
  const r = loadPure("mobile/src/responsive.js");
  assert.strictEqual(r.columnsForWidth(320), 2);
  assert.strictEqual(r.columnsForWidth(599), 2);
  assert.strictEqual(r.columnsForWidth(600), 3);
  assert.strictEqual(r.columnsForWidth(834), 3);   // iPad portrait
  assert.strictEqual(r.columnsForWidth(1024), 4);  // iPad landscape
  assert.strictEqual(r.columnsForWidth(1400), 5);
  assert.ok(r.cardWidthFor(390, 2) >= 160 && r.cardWidthFor(390, 2) <= 190);
  assert.deepStrictEqual(r.clampFabPosition({ x: 9999, y: -5 }, { width: 390, height: 800, size: 58 }), { x: 316, y: 80 });

  const q = loadPure("mobile/src/socketQueue.js");
  let queue = [];
  queue = q.enqueueSocketEvent(queue, { type: "call_offer", call_id: "c1", to: "u" }, 1000);
  queue = q.enqueueSocketEvent(queue, { type: "call_offer", call_id: "c1", to: "u" }, 2000); // dedupe
  queue = q.enqueueSocketEvent(queue, { type: "call_ice", call_id: "c1" }, 2000);
  queue = q.enqueueSocketEvent(queue, { type: "call_ice", call_id: "c1" }, 2100); // ICE kept
  queue = q.enqueueSocketEvent(queue, { type: "typing" }, 2100); // not replayable
  assert.strictEqual(queue.length, 3);
  assert.strictEqual(q.drainFreshSocketEvents(queue, 3000).length, 3);
  assert.strictEqual(q.drainFreshSocketEvents(queue, 2000 + 46000).length, 0, "stale call events must expire");


  // Contracts
  const walk = (d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })
    .flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const mobileJs = walk("mobile/src").filter(f => f.endsWith(".js")).map(read).join("\n") + read("mobile/App.js");
  assert.ok(!mobileJs.includes('Dimensions.get("window")'), "no module-load dimension snapshots");
  assert.ok(read("mobile/src/listingFlags.js").includes("/favorites/check-batch"), "batch favorite check (already on origin/main)");
  // Journey merge: terms/privacy/about/contact/safety/trust-transparency
  // are canonicalised in deepLink.js onto StaticPage/Trust (alias route
  // names removed); verify-email stays a linking-config path in App.js.
  for (const a of ["terms", "privacy", "about", "contact", "safety", "trust-transparency"])
    assert.ok(read("mobile/src/deepLink.js").includes(`"${a}"`), `deep link ${a}`);
  assert.ok(read("mobile/App.js").includes('"verify-email"'), "deep link verify-email");
  assert.ok(read("mobile/src/screens/AuthScreens.js").includes('textContentType="password"'));
  assert.ok(read("mobile/src/screens/AuthScreens.js").includes('autoComplete="one-time-code"'));
  // BAR_HEIGHT 68 = owner-approved identity brief (batch 2, 2026-12-30);
  // the old 48 assertion predated the floating-bar redesign.
  assert.ok(read("mobile/src/components/FloatingTabBar.js").includes("BAR_HEIGHT = 68"));
  const android = read("mobile/scripts/run-maestro-android.sh");
  const ios = read("mobile/scripts/run-maestro-ios.sh");
  // Workflow assertions live in test_e2e_workflow_owner_gate.cjs:
  // only the owner can edit .github/workflows/e2e-mobile.yml, so
  // that gate stays RED (named, not weakened) until he applies
  // docs/S27-E2E-MOBILE-OWNER-WORKFLOW-AR.md. Everything else in
  // this file must be green without him.
  for (const f of ["164-guest-deeplink-aliases", "165-guest-auth-fields", "166-guest-tabbar-search"]) {
    assert.ok(fs.existsSync(path.join(ROOT, `mobile/.maestro/flows/${f}.yaml`)), f);
    assert.ok(android.includes(f) && ios.includes(f), `guest parity ${f}`);
  }
  JSON.parse(read("mobile/app.json"));
  console.log("ALL MOBILE AUDIT TESTS PASS");
})().catch(e => { console.error(e); process.exit(1); });
