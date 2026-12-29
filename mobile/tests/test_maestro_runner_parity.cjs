// Maestro runner parity guard (2026-12-29 lane D). Flow 169
// (guest country deeplink, added with the parity slice) landed in
// the Android GUEST_FLOWS list only; the iOS mirror silently ran
// one guest flow fewer, so "same list" was a comment, not a fact.
// Run from repo root: node mobile/tests/test_maestro_runner_parity.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

function guestList(script) {
  const m = read(script).match(/GUEST_FLOWS=\(([\s\S]*?)\n\)/);
  assert.ok(m, `${script} has GUEST_FLOWS`);
  return [...m[1].matchAll(/mobile\/\.maestro\/flows\/([\w-]+\.yaml)/g)].map((x) => x[1]);
}

const android = guestList("mobile/scripts/run-maestro-android.sh");
const ios = guestList("mobile/scripts/run-maestro-ios.sh");
assert.deepStrictEqual(ios, android, "iOS guest list must mirror Android exactly (same flows, same order)");
assert.strictEqual(new Set(android).size, android.length, "no duplicate guest flows");
for (const f of android)
  assert.ok(fs.existsSync(path.join(ROOT, "mobile/.maestro/flows", f)), `listed flow exists: ${f}`);

// Every flow tagged guest must be in the guest list — a new guest
// flow that nobody wires into the runners is zero coverage.
const all = fs.readdirSync(path.join(ROOT, "mobile/.maestro/flows")).filter((f) => f.endsWith(".yaml"));
// 11/14 are guest-tagged but interpolate E2E_SELLER_ID, so they
// belong to the full suite only (runner header documents this).
const FULL_ONLY = new Set(["11-seller-company-jobs.yaml", "14-kyc-seller-profile.yaml"]);
const missing = all.filter((f) => !FULL_ONLY.has(f) && (() => {
  const head = read(path.join("mobile/.maestro/flows", f)).slice(0, 2000);
  return /# tags: guest\b/.test(head) && !android.includes(f);
})());
assert.deepStrictEqual(missing, [], `guest-tagged flows missing from runners: ${missing.join(", ")}`);

console.log(`ALL PASS maestro runner parity (${android.length} guest flows, ${all.length} total)`);
