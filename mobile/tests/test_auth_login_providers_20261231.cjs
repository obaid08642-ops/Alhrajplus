// Mobile sign-in, every provider, button -> session -> deep link
// (2026-12-31 audit). Defects pinned here:
//  - useProviders hand-rolled the capability map and dropped
//    passwordLogin/passwordRegister/passwordReset, so password
//    login/register (and biometric behind it) never rendered.
//  - Telegram status polls omitted poll_token: every poll 400'd.
//  - Apple native sent no country: first-time users died with
//    country_required; the button also waited for the web Apple
//    configuration and was hidden outright on Android.
//  - A cold deep-link callback joined the in-flight session restore
//    and kept the pre-login guest; an MFA challenge arriving with
//    no auth screen mounted expired unseen.
// Run from repo root: node mobile/tests/test_auth_login_providers_20261231.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
let checks = 0;
const ok = (c, m) => { checks += 1; assert.ok(c, m); };

// Pure capability mapping, executed.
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
  ["normalizeProviders", "anySignInMethod"]);
const full = aj.normalizeProviders({
  google: true, apple: false, apple_native: true, x: true,
  snapchat: true, telegram_otp: true, email_otp: true,
  password_login: true, password_register: true, password_reset: true,
});
ok(full.passwordLogin && full.passwordRegister && full.passwordReset,
  "password capabilities survive normalization");
ok(full.appleNative === true && full.apple === false,
  "apple_native is its own capability");
ok(aj.anySignInMethod(aj.normalizeProviders({ apple_native: true })),
  "apple_native alone is a sign-in method");
ok(aj.normalizeProviders({ apple_native: "yes" }).appleNative === false,
  "apple_native fail-closed on non-boolean");

const screens = read("mobile/src/screens/AuthScreens.js");
ok(screens.includes("setProviders(normalizeProviders(data))"),
  "useProviders uses the single normalizer");
ok(screens.includes("providers.apple === true || providers.appleNative === true"),
  "iOS Apple button opens on native capability");
ok(!screens.includes('"mobile-apple-btn", isAndroid'),
  "Android Apple button not hidden (web OAuth fallback)");

const social = read("mobile/src/socialAuth.js");
ok(social.includes("data?.poll_token"), "telegram reads poll_token");
ok(/\/auth\/telegram\/status",\s*\n?\s*\{ nonce, poll_token: pollToken, platform \}/.test(social),
  "telegram status presents poll_token");
const appleNative = social.slice(social.indexOf('"/auth/apple/native"') - 1200,
  social.indexOf('"/auth/apple/native"') + 200);
ok(appleNative.includes("country"), "apple native sends home country");
for (const p of ["google", "x", "snapchat"]) {
  ok(social.includes(`runOAuth("${p}")`), `${p} button wired to OAuth`);
}
ok(social.includes('return runOAuth("apple")'),
  "apple Android falls back to web OAuth");
ok(social.includes("consumeOAuthPending(echoedState)"),
  "deep-link tokens bound to initiated state");

const ctx = read("mobile/src/AuthContext.js");
const deepLink = ctx.slice(ctx.indexOf('url.includes("auth/callback")'));
ok((deepLink.match(/bestEffort\(\(\) => fetchMe\(\)\)/g) || []).length >= 2,
  "deep-link session refresh runs after in-flight restore");

const app = read("mobile/App.js");
ok(app.includes("mfaChallengeId") && app.includes('navRef.navigate("Login")'),
  "orphan MFA challenge routes to Login");

const logic = read("workers/src/logic.mjs");
ok(logic.includes("apple_native:"), "server flags apple_native");
const index = read("workers/src/index.ts");
ok(index.includes("apple_native: safeGet(flags, 'apple_native') === true"),
  "providers endpoint exposes apple_native");
const wrangler = read("workers/wrangler.toml");
ok(wrangler.includes('APPLE_BUNDLE_ID = "com.harajplus.app"'),
  "native Apple audience planted as public var");

console.log(`PASS auth login providers: ${checks} checks`);
