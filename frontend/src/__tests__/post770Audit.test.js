// Post-769 audit (2027-01-02): account-country transfer was a
// silent no-op on web and mobile. Both clients sent
// PUT /users/me { country_code }, which the server stores as the
// BROWSE preference only (gap-routes updateMe); the account move
// requires account_country_code + confirm_country_transfer. The
// UI toasted "transferred" while the account country never moved,
// and nobody handled requires_relogin (sessions are revoked).
import fs from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("post-769 account-country transfer contract", () => {
  test("web panel sends the explicit transfer pair and signs out", () => {
    const panel = read(
      "frontend/src/components/account/AccountSettingsPanels.js");
    expect(panel).toContain("account_country_code: target");
    expect(panel).toContain("confirm_country_transfer: true");
    expect(panel).not.toContain(
      'api.put("/users/me", { country_code: target })');
    // Success is only claimed on a confirmed server transfer.
    expect(panel).toContain("data.account_country_transferred !== true");
    expect(panel).toContain("data.requires_relogin === true");
    expect(panel).toContain('window.location.href = "/login"');
  });

  test("mobile moveAccountCountry sends the pair and verifies", () => {
    const ctx = read("mobile/src/CountryContext.js");
    expect(ctx).toContain("account_country_code: requested");
    expect(ctx).toContain("confirm_country_transfer: true");
    expect(ctx).not.toContain(
      'api.put("/users/me", { country_code: requested })');
    expect(ctx).toContain("data.account_country_transferred !== true");
    const screen = read("mobile/src/screens/AccountSettingsScreen.js");
    expect(screen).toContain("data.requires_relogin === true");
    expect(screen).toContain("await auth.logout()");
  });

  test("server contract the clients now speak still exists", () => {
    const gap = read("workers/src/gap-routes.ts");
    expect(gap).toContain("body.account_country_code");
    expect(gap).toContain("body.confirm_country_transfer !== true");
    expect(gap).toContain("requires_relogin: true");
  });
});
