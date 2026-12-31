// In-app password change parity (2026-12-31): mobile mirrors the
// web panel (POST /auth/me/password) and the shared password
// policy verdicts; the email-link flow stays as the alternative.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
const readRoot = (rel) =>
  fs.readFileSync(path.join(__dirname, "..", "..", rel), "utf8");

function loadPure(src, names) {
  const body = src
    .replace(/export const /g, "const ")
    .replace(/export function /g, "function ");
  const mod = { exports: {} };
  new Function("module", "exports",
    `${body}\nmodule.exports = { ${names.join(", ")} };`)(mod, mod.exports);
  return mod.exports;
}

const mobile = loadPure(read("src/passwordPolicy.js"),
  ["validateNewPassword", "passwordScore", "PASSWORD_MIN", "PASSWORD_MAX"]);
const web = loadPure(readRoot("frontend/src/lib/passwordPolicy.js"),
  ["validateNewPassword", "passwordScore", "PASSWORD_MIN", "PASSWORD_MAX"]);
assert.strictEqual(mobile.PASSWORD_MIN, web.PASSWORD_MIN);
assert.strictEqual(mobile.PASSWORD_MAX, web.PASSWORD_MAX);
const samples = [
  "", "short", "alllowercase", "NoDigitsHere!", "Str0ng!Pass",
  "a".repeat(129), "Abcdef1!", "12345678", null, undefined, 42,
];
for (const s of samples) {
  assert.strictEqual(mobile.validateNewPassword(s),
    web.validateNewPassword(s), `verdict drift for ${String(s).slice(0, 20)}`);
  assert.strictEqual(mobile.passwordScore(s), web.passwordScore(s));
}

const screen = read("src/screens/AccountSettingsScreen.js");
assert.ok(screen.includes('api.post("/auth/me/password"'),
  "mobile posts to the password-change contract");
assert.ok(screen.includes("current_password: pwCurrent"));
assert.ok(screen.includes("new_password: pwNext"));
assert.ok(screen.includes("hasPasswordIdentity"),
  "panel gated on a password identity, like web");
assert.ok(screen.includes('testID="account-password-submit"'));
assert.ok(screen.includes('api.post("/auth/forgot-password"'),
  "email-link alternative kept");

for (const lang of ["en", "fr", "ur", "hi", "bn"]) {
  const dict = read(`src/i18n/${lang}.js`);
  for (const key of ["تأكيد كلمة المرور", "تغيير كلمة المرور",
    "تم تغيير كلمة المرور", "كلمتا المرور غير متطابقتين"]) {
    assert.ok(dict.includes(`"${key}"`), `${lang} missing ${key}`);
  }
}
console.log("password change parity OK");
