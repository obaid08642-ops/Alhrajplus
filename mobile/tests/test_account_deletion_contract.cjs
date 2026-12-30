// Account deletion contract (2026-12-29 lane B + S10 re-auth): the
// backend requires { confirm: true } plus one server-verified
// re-auth proof (current_password | code | mfa_code; social-only
// accounts confirm via the verified inbox) and revokes every
// session immediately on success. The More menu entry therefore
// navigates to account settings -- where the proof is collected --
// and never files a confirm-only deletion request itself.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const more = fs.readFileSync(
  path.join(root, "src", "screens", "MoreScreens.js"), "utf8");
const settings = fs.readFileSync(
  path.join(root, "src", "screens", "AccountSettingsScreen.js"), "utf8");

assert.ok(
  !more.includes('"/auth/request-account-deletion"'),
  "More menu never posts a deletion request directly");
assert.ok(more.includes('goNav(navigation, "AccountSettings")'),
  "delete entry navigates to account settings");
assert.ok(more.includes('testID="mobile-delete-account"'),
  "delete entry kept");

assert.ok(settings.includes('"/auth/request-account-deletion"'),
  "settings posts the deletion request");
assert.ok(settings.includes("const body = { confirm: true };"),
  "explicit confirmation");
assert.ok(settings.includes("body.current_password = deletePassword"),
  "password proof sent");
assert.ok(settings.includes("body.mfa_code = deleteMfaCode.trim()"),
  "MFA proof sent");
assert.ok(settings.includes("body.code = deleteCode.trim()"),
  "OTP/email code proof sent");
assert.ok(settings.includes('purpose: "verify_contact"'),
  "OTP code requested for re-auth");
assert.ok(settings.includes("confirmation_required"),
  "social-only emailed confirmation handled");
assert.ok(settings.includes('"/auth/me/cancel-deletion"'),
  "single cancel path");
assert.ok(settings.includes('"/auth/me/deletion-status"'),
  "deletion status wired");
assert.ok(settings.includes("await auth.logout();"),
  "clears local session on success");
assert.ok(settings.includes('testID="account-delete"'),
  "delete button kept");

const keys = [
  "طلب حذف الحساب",
  "أعد تأكيد هويتك بكلمة المرور أو رمز التحقق بخطوتين قبل الحذف.",
  "أرسلنا رابط تأكيد الحذف إلى بريدك المؤكد. افتحه وأكّد الحذف من هناك.",
  "أرسلنا رمز تأكيد الحذف إلى بريدك المؤكد. أدخله ثم أكّد الحذف.",
];
for (const key of keys) {
  assert.ok(settings.includes(`t("${key}")`) || more.includes(`t("${key}")`),
    `uses t(${key})`);
  for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
    const dict = require(path.join(root, "src", "i18n", `${lang}.js`));
    assert.ok(dict[key], `${key} missing in mobile ${lang}`);
  }
}
console.log("account deletion mobile contract ok");
