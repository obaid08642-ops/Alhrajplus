// Lane D contract audit (2026-12-29): mobile social buttons were
// fail-open (initial true + !== false showed Apple/Google/X/Snapchat
// when the providers fetch failed or the server has them off), mobile
// had no email-OTP sign-in (password routes are otp_only 503), and
// quiet hours had no mobile/web settings UI.
// Run from repo root: node mobile/tests/test_email_otp_failclosed.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const screens = read("mobile/src/screens/AuthScreens.js");
assert.ok(!screens.includes('field(data, "google") !== false'), "google not fail-open");
assert.ok(!screens.includes("providers.apple !== false"), "apple not fail-open");
assert.ok(screens.includes("useState({ google: false, apple: false, appleNative: false, x: false, snapchat: false, telegram: false, emailOtp: false, password: false, passwordLogin: false, passwordRegister: false, passwordReset: false, stagingTestLogin: false })"), "providers start closed");
for (const k of ["google", "x", "snapchat"]) {
  assert.ok(screens.includes(`providers.${k} === true &&`), `${k} button fail-closed`);
}
// Apple gates per platform: iOS native (apple_native) or web OAuth
// (apple); Android web OAuth only, never hidden outright.
assert.ok(screens.includes("providers.apple === true || providers.appleNative === true"), "apple iOS gate");
assert.ok(screens.includes("{appleVisible && socialBtn(\"apple\""), "apple button gated");
assert.ok(!screens.includes('"mobile-apple-btn", isAndroid'), "apple not hidden on Android");
// Single capability mapping: normalizeProviders (accountJourney) is
// fail-closed and yields passwordLogin/passwordRegister, which the
// login/register screens actually read.
assert.ok(screens.includes("normalizeProviders(data)"), "providers via normalizeProviders");
const journey = read("mobile/src/accountJourney.js");
for (const k of ["google", "apple", "x", "snapchat"]) {
  assert.ok(journey.includes(`field(d, "${k}") === true`), `${k} fail-closed flag`);
}
assert.ok(journey.includes("passwordLogin: pickPassword"), "passwordLogin capability mapped");
assert.ok(journey.includes("passwordRegister: pickPassword"), "passwordRegister capability mapped");
assert.ok(screens.includes('testID="mobile-otp-toggle"'), "otp toggle");
assert.ok(screens.includes('testID="mobile-otp-code"'), "otp code input");
assert.ok(screens.includes('testID="mobile-otp-submit"'), "otp submit");
assert.ok(screens.includes("requestEmailOtp"), "otp request wired");
assert.ok(screens.includes("verifyEmailOtp"), "otp verify wired");

const ctx = read("mobile/src/AuthContext.js");
assert.ok(ctx.includes('"/auth/otp/request"'), "otp request endpoint");
assert.ok(ctx.includes('"/auth/otp/verify"'), "otp verify endpoint");
assert.ok(ctx.includes('channel: "email"'), "email channel only, no SMS");
assert.ok(!ctx.includes('channel: "sms"'), "never SMS");
assert.ok(ctx.includes('purpose: "login"'), "login purpose");
assert.ok(ctx.includes('Platform.OS === "ios" ? "ios" : "android"'), "platform tag");
assert.ok(ctx.includes("applyAuthResponse(response)"), "session shape shared with login");
// Arabic-keyboard digits fold to Latin in the OTP input + verify,
// instead of being stripped into an empty/wrong code.
assert.ok(screens.includes("toLatinDigits(textOf(v, 12))"), "otp input folds Arabic digits");
assert.ok(ctx.includes("\\u0660-\\u0669"), "otp verify folds Arabic digits");

const more = read("mobile/src/screens/MoreScreens.js");
assert.ok(more.includes('quietRow("quiet_start"'), "mobile quiet start UI");
assert.ok(more.includes('quietRow("quiet_end"'), "mobile quiet end UI");
assert.ok(more.includes('"/push/preferences"'), "mobile settings endpoint (web parity; same store as the former /users/me/notifications/settings alias)");

const panel = read("frontend/src/components/NotificationsPanel.js");
assert.ok(panel.includes('data-testid="pref-quiet-hours"'), "web quiet UI");
assert.ok(panel.includes("quiet_start: next.start"), "web quiet save contract");

console.log("mobile email-otp + fail-closed providers + quiet-hours contracts OK");
