// OWNER GATE (S27): .github/workflows/e2e-mobile.yml can only be
// edited by the repo owner (agent token has no workflow scope).
// These assertions are intentionally RED until the owner applies
// docs/S27-E2E-MOBILE-OWNER-WORKFLOW-AR.md verbatim. Do not weaken
// or delete them to make CI green; a red here means "owner step
// pending", named exactly. Run from repo root:
//   node mobile/tests/test_e2e_workflow_owner_gate.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || path.resolve(__dirname, "..", "..");
const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/e2e-mobile.yml"), "utf8");
assert.ok(wf.includes("run-maestro-ios.sh"),
  "OWNER: workflow iOS job must invoke mobile/scripts/run-maestro-ios.sh (parity runner), not inline 2 guest flows");
assert.ok(wf.includes("E2E_SEED_MSG_TEXT: ${{ secrets.E2E_SEED_MSG_TEXT }}"),
  "OWNER: workflow must pass E2E_SEED_MSG_TEXT secret the full suite requires (both jobs)");
assert.ok(!wf.includes("alhrajplus.onrender.com"),
  "OWNER: workflow must not fall back to the production backend; staging URL required, fail closed when unset");
console.log("ALL PASS e2e workflow owner gate (owner step applied)");
