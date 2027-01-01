// Profile/settings restructure (2027-01-01): clear sections, every
// row opens a real page/section, no dead or duplicate rows, clear
// back, >=44px targets, guest parity web<->mobile.
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "..");
const ROOT = path.join(SRC, "..", "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const readRoot = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("profile/settings restructure 2027-01-01", () => {
  const profile = read("pages/ProfilePage.js");
  const settings = read("pages/StaticPages.js");
  const backBar = read("components/layout/BackBar.js");
  const app = read("App.js");
  const mProfile = readRoot("mobile/src/screens/ProfileScreen.js");
  const mSettings = readRoot("mobile/src/screens/MoreScreens.js");

  test("settings and legal pages keep the global back bar", () => {
    // They render no back of their own; suppressing the global bar
    // left no clear way back.
    expect(backBar).not.toMatch(/terms\|privacy\|refunds\|safety\|about\|contact\|settings/);
    expect(backBar).toContain('data-testid="global-back-btn"');
  });

  test("web profile rows open real routes, incl. messages and settings sections", () => {
    for (const [testid, to] of [
      ["menu-messages", "/chat"],
      ["menu-my-listings", "/my-listings"],
      ["menu-favorites", "/favorites"],
      ["menu-account-settings", "/settings#account"],
      ["menu-notification-settings", "/settings#notifications"],
      ["menu-privacy-security", "/settings#security"],
      ["menu-settings", "/settings"],
    ]) {
      expect(profile).toContain(`to="${to}" data-testid="${testid}"`);
      const bare = to.split("#")[0];
      expect(app).toContain(`path="${bare}"`);
    }
    // No duplicate menu testids.
    const ids = [...profile.matchAll(/data-testid="(menu-[^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("web settings is sectioned with activity links and guest register", () => {
    for (const id of ["appearance", "activity", "account", "security", "notifications", "legal"]) {
      expect(settings).toContain(`data-testid="settings-section-${id}"`);
      expect(settings).toContain(`id="settings-${id}"`);
    }
    expect(settings).toContain('data-testid="settings-guest-register"');
    expect(settings).toContain('data-testid="settings-link-my-listings"');
    expect(settings).toContain('data-testid="settings-link-favorites"');
    expect(settings).toContain('data-testid="settings-logout"');
  });

  test("web guest profile has 44px settings/legal rows like mobile", () => {
    for (const id of ["profile-guest-settings", "profile-guest-safety",
      "profile-guest-terms", "profile-guest-privacy", "profile-guest-contact"]) {
      expect(profile).toContain(`data-testid="${id}"`);
      expect(mProfile).toContain(`testID="${id}"`);
    }
    expect(profile).toMatch(/profile-guest-settings" className="flex min-h-11/);
    expect(profile).toContain('aria-pressed={safeTab === "listings"}');
    expect(profile).toContain("min-h-11 flex-1 sm:flex-none px-5");
  });

  test("mobile profile has no duplicate notifications/settings rows", () => {
    expect(mProfile.match(/go\("Notifications"\)/g)).toHaveLength(1);
    // One authed settings row + one guest settings row.
    expect(mProfile.match(/go\("Settings"\)/g)).toHaveLength(2);
    expect(mProfile).toContain('testID="menu-notifications"');
    expect(mProfile).toContain('testID="menu-settings"');
    expect(mProfile).toContain('testID="profile-guest-menu"');
  });

  test("mobile settings is sectioned, auth-gated, with logout and activity", () => {
    for (const id of ["appearance", "activity", "account", "notifications", "legal"]) {
      expect(mSettings).toContain(`testID="settings-section-${id}"`);
    }
    expect(mSettings).toContain('testID="settings-logout"');
    expect(mSettings).toContain('testID="settings-my-listings"');
    expect(mSettings).toContain('testID="settings-favorites"');
    expect(mSettings).toContain('testID="settings-guest-login"');
    // Auth-only rows are gated, not dead ends for guests.
    for (const route of ["MfaSecurity", "Sessions", "NotifSettings", "Notifications"]) {
      expect(mSettings).toContain(`{user && <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "${route}")}`);
    }
    // New rows are in the nav whitelist (otherwise they are dead).
    for (const route of ["Register", "MyListings", "Favorites", "Main"]) {
      expect(mSettings).toContain(`"${route}"`);
    }
    expect(mSettings).toMatch(/menuItem: \{\s*\n\s*minHeight: 52,/);
  });
});
