import { readFileSync } from "fs";
import { join } from "path";

// Account deletion contract (2026-12-29 lane B): the backend
// requires { confirm: true } (400 confirmation_required otherwise)
// and revokes every session immediately on success, so the web
// settings page must send the confirmation and clear the local
// session. Regression: it posted an empty body, so every deletion
// request failed with 400 and no account was ever soft-deleted.
// The admin Users panel must expose the deletion queue + per-account
// erase (final hard-delete) using only already-translated copy.
const settings = readFileSync(
  join(__dirname, "..", "pages", "StaticPages.js"), "utf8");
const usersPanel = readFileSync(
  join(__dirname, "..", "components", "admin", "UsersPanel.js"), "utf8");

describe("account deletion web contract", () => {
  test("settings posts explicit confirmation and logs out locally", () => {
    expect(settings).toContain(
      'api.post("/auth/request-account-deletion", { confirm: true })');
    expect(settings).not.toContain(
      'api.post("/auth/request-account-deletion")');
    expect(settings).toContain("await logout();");
    expect(settings).toContain('data-testid="delete-account-btn"');
  });

  test("admin panel loads deletion queue and erases per account", () => {
    expect(usersPanel).toContain('api.get("/admin/users/deletion-queue")');
    expect(usersPanel).toContain("/erase`");
    expect(usersPanel).toContain(
      '{ confirm: true, reason: "admin_finalized_account_deletion" }');
    expect(usersPanel).toContain('data-testid="deletion-queue"');
    expect(usersPanel).toContain("user-erase-${row.id}");
  });

  test("queue copy keys are translated in every locale", () => {
    const keys = [
      "طلب حذف الحساب", // i18n-data: tr() key, translated in all locales
      "حذف", // i18n-data: tr() key, translated in all locales
      "لا توجد نتائج", // i18n-data: tr() key, translated in all locales
      "تم الحذف", // i18n-data: tr() key, translated in all locales
      "تعذر إرسال الطلب", // i18n-data: tr() key, translated in all locales
    ];
    for (const key of keys) {
      expect(usersPanel).toContain(`tr("${key}")`);
      for (const locale of ["en", "ur", "hi", "bn", "fr"]) {
        const dict = JSON.parse(readFileSync(
          join(__dirname, "..", "i18n", `auto_${locale}.json`), "utf8"));
        expect(dict[key]).toBeTruthy();
      }
    }
  });
});
