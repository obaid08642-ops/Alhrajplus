// Slice D1-c mobile: staging test sign-in renders only on the
// server flag (impossible in production), and a D1 outage during
// sign-in reads as localized «الخدمة مشغولة مؤقتًا».
// Run from repo root: node mobile/tests/test_staging_login_service_busy_20270101.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
let checks = 0;
const ok = (c, m) => { checks += 1; assert.ok(c, m); };

function loadPure(rel, names) {
  const src = read(rel)
    .replace(/export const /g, "const ")
    .replace(/export function /g, "function ");
  const mod = { exports: {} };
  new Function("module", "exports", "require",
    `${src}\nmodule.exports = { ${names.join(", ")} };`)(
    mod, mod.exports, require);
  return mod.exports;
}
const aj = loadPure("mobile/src/accountJourney.js",
  ["normalizeProviders", "anySignInMethod", "arabicErrorKey"]);

ok(aj.normalizeProviders({}).stagingTestLogin === false,
  "staging test login off by default");
ok(aj.normalizeProviders({ staging_test_login: false }).stagingTestLogin === false,
  "staging test login off when server says false");
ok(aj.normalizeProviders({ staging_test_login: "true" }).stagingTestLogin === false,
  "staging test login fail-closed on non-boolean");
ok(aj.normalizeProviders({ staging_test_login: true }).stagingTestLogin === true,
  "staging test login on only with exact server true");
ok(aj.anySignInMethod(aj.normalizeProviders({ staging_test_login: true })),
  "staging test login alone counts as a sign-in method");

const BUSY_AR = "الخدمة مشغولة مؤقتًا. حاول مرة أخرى بعد قليل.";
ok(aj.arabicErrorKey({ code: "service_busy" }) === BUSY_AR,
  "service_busy maps to the localized busy message");
ok(aj.arabicErrorKey({ code: "state_store_unavailable" }) === BUSY_AR,
  "state_store_unavailable maps to the localized busy message");
ok(aj.arabicErrorKey({ kind: "service_busy" }) === BUSY_AR,
  "503 kind maps to the localized busy message");

const screens = read("mobile/src/screens/AuthScreens.js");
ok(screens.includes("providers.stagingTestLogin === true"),
  "login screen gates the staging form on the server flag");
ok(screens.includes('testID="mobile-staging-login-form"'),
  "staging form present");
ok(screens.includes('testID="mobile-staging-login-submit"'),
  "staging submit present");
const ctx = read("mobile/src/AuthContext.js");
ok(ctx.includes('"/auth/staging/login"'), "context posts to staging login");
ok(ctx.includes("stagingLogin"), "context exposes stagingLogin");
const api = read("mobile/src/api.js");
ok(api.includes('status === 503) kind = "service_busy"'),
  "503 classified service_busy");

console.log(`staging-login-service-busy mobile: ${checks}/${checks} checks passed`);
