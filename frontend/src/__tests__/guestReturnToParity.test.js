// Guest return-to + offline parity regressions: account pages sent
// guests to a bare /login (losing their place after sign-in), the
// notifications guest view had no login button and flashed during
// session load, collection pages (favorites/my-listings/offers/...)
// showed a 401 error + empty state to guests, and the web app had no
// global offline signal (mobile banner twin).
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

describe("guest login keeps returnTo", () => {
  const cases = [
    ["../pages/AdjacentPage.js", 'encodeURIComponent("/adjacent")'],
    ["../pages/MyReportsPage.js", 'encodeURIComponent("/my-reports")'],
    ["../pages/WalletPage.js", 'encodeURIComponent("/wallet")'],
    ["../pages/ProfilePage.js", 'encodeURIComponent("/profile")'],
    ["../pages/NotificationsPage.js", 'encodeURIComponent("/notifications")'],
  ];
  test.each(cases)("%s returns after sign-in", (file, needle) => {
    const src = read(file);
    expect(src).toContain("/login?returnTo=");
    expect(src).toContain(needle);
  });
  test("viewings preserves the focused viewing id", () => {
    expect(read("../pages/ViewingsPage.js")).toContain("`/viewings/${encodeURIComponent(String(focusId)");
  });
  test("trust preserves the tab", () => {
    expect(read("../pages/TrustPage.js")).toContain("`/trust?tab=${tab}`");
  });
  test("no bare /login redirect remains on gated account pages", () => {
    for (const file of ["AdjacentPage", "MyReportsPage", "ViewingsPage", "TrustPage"]) {
      expect(read(`../pages/${file}.js`)).not.toContain('nav("/login")');
    }
  });
});

describe("notifications guest view", () => {
  const src = read("../pages/NotificationsPage.js");
  test("has a login button and waits for session load", () => {
    expect(src).toContain('data-testid="notifications-guest-login-btn"');
    expect(src).toContain("authLoading");
  });
  test("urdu renders RTL like arabic", () => {
    expect(src).toContain('const direction = isRTL ? "rtl" : "ltr"');
  });
});

describe("collection pages guest gate", () => {
  const src = read("../pages/AccountCollectionPage.js");
  test("guests get a login CTA instead of a 401 empty state", () => {
    expect(src).toContain('data-testid="collection-guest-login-btn"');
    expect(src).toContain("if (authLoading || !user) { setBusy(false); return; }");
  });
});

describe("global offline banner (web twin of mobile)", () => {
  test("banner listens to online/offline and is mounted in Layout", () => {
    const banner = read("../components/OfflineBanner.js");
    expect(banner).toContain('data-testid="offline-banner"');
    expect(banner).toContain('addEventListener("offline"');
    expect(banner).toContain('addEventListener("online"');
    expect(read("../App.js")).toContain("<OfflineBanner />");
  });
});
