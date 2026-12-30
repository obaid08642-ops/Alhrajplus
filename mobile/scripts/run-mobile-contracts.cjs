// One command for every mobile contract test (S27): all
// mobile/tests/*.cjs + *.mjs EXCEPT the owner workflow gate, which
// is named separately because only the owner can turn it green
// (docs/S27-E2E-MOBILE-OWNER-WORKFLOW-AR.md). Excluding it here is
// not hiding it: this runner prints its status line every run.
// Run from repo root: node mobile/scripts/run-mobile-contracts.cjs
const fs = require("fs"), path = require("path"), { spawnSync } = require("child_process");
const ROOT = path.join(__dirname, "..", "..");
const OWNER_GATE = "test_e2e_workflow_owner_gate.cjs";
const files = fs.readdirSync(path.join(ROOT, "mobile/tests"))
  .filter((f) => /\.(cjs|mjs)$/.test(f)).sort();
let pass = 0, fail = 0;
const failed = [];
for (const f of files) {
  if (f === OWNER_GATE) continue;
  const r = spawnSync(process.execPath, [path.join("mobile/tests", f)],
    { cwd: ROOT, encoding: "utf8", timeout: 120000 });
  if (r.status === 0) { pass++; console.log(`PASS ${f}`); }
  else {
    fail++; failed.push(f);
    console.log(`FAIL ${f}\n${(r.stdout || "") + (r.stderr || "")}`.trimEnd());
  }
}
const gate = spawnSync(process.execPath, [path.join("mobile/tests", OWNER_GATE)],
  { cwd: ROOT, encoding: "utf8", timeout: 30000 });
console.log(gate.status === 0
  ? "OWNER-GATE GREEN: e2e-mobile.yml owner step applied"
  : "OWNER-GATE RED (expected until owner applies docs/S27-E2E-MOBILE-OWNER-WORKFLOW-AR.md): test_e2e_workflow_owner_gate.cjs");
console.log(`mobile contracts: ${pass} pass, ${fail} fail, ${pass + fail} total (owner gate excluded, reported above)`);
if (fail) { console.log(`failed: ${failed.join(", ")}`); process.exit(1); }
