// Post-#737 full audit (2027-01-01): biometric unlock of the stored
// password must be biometric-only -- a device PIN/passcode fallback
// would let anyone who knows the phone PIN retrieve the reusable
// account password. Password login remains the fallback path.
// Run from repo root: node mobile/tests/test_post737_full_audit_20270101.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const src = fs.readFileSync(path.join(ROOT, "mobile/src/biometric.js"), "utf8");
assert.ok(!src.includes("disableDeviceFallback: false"),
  "no PIN fallback for biometric credential unlock");
assert.strictEqual(
  (src.match(/disableDeviceFallback: true/g) || []).length, 2,
  "both enable and login prompts are biometric-only");
console.log("post737 mobile audit ok");
