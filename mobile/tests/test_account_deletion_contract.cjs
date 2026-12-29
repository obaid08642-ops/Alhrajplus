// Account deletion contract (2026-12-29 lane B): the backend
// requires { confirm: true } (400 confirmation_required otherwise)
// and revokes every session immediately on success, so the mobile
// settings screen must send the confirmation and clear the local
// session. Regression: it posted an empty body, so every in-app
// deletion request failed -- a store-compliance break.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const src = fs.readFileSync(
  path.join(root, "src", "screens", "MoreScreens.js"), "utf8");

assert.ok(
  src.includes('api.post("/auth/request-account-deletion", { confirm: true })'),
  "posts explicit confirmation");
assert.ok(
  !src.includes('api.post("/auth/request-account-deletion")'),
  "never posts an empty deletion request");
assert.ok(src.includes("await logout();"), "clears local session on success");
assert.ok(src.includes('testID="mobile-delete-account"'), "delete entry kept");

const keys = [
  "طلب حذف الحساب",
  "تم استلام طلب حذف الحساب. سيتم مراجعته من قبل الإدارة خلال 48 ساعة.",
  "تعذر إرسال الطلب",
];
for (const key of keys) {
  assert.ok(src.includes(`t("${key}")`), `uses t(${key})`);
  for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
    const dict = require(path.join(root, "src", "i18n", `${lang}.js`));
    assert.ok(dict[key], `${key} missing in mobile ${lang}`);
  }
}
console.log("account deletion mobile contract ok");
