// Journey merge (2026-12-31, web): duplicate/orphan surfaces unified
// onto one canonical screen each, old URLs preserved as redirects.
// Pins the merge so a future slice cannot silently re-split them.
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("journey merge: canonical redirects keep old links working", () => {
  const app = read("App.js");
  test("seller tools live in the dashboard, /seller-tools redirects", () => {
    expect(app).toContain('path="/seller-tools" element={<Navigate to="/seller-dashboard#seller-tools" replace />}');
    expect(app).not.toContain("ReauditGapsPage");
    const dash = read("pages/SellerDashboardPage.js");
    expect(dash).toContain('id="seller-tools"');
    expect(dash).toContain("SellerToolsSection embedded");
    expect(read("pages/ReauditGapsPage.js")).toContain("embedded = false");
  });
  test("trust alias opens transparency tab; admin appeals single-canonical", () => {
    // Defect-hunt superseded the plain /trust redirect: it landed on
    // the ratings tab and bounced guests to login, so the alias now
    // renders the same page on its public transparency tab.
    expect(app).toContain('<TrustPage initialTab="transparency" />');
    expect(app).toContain('path="/admin/appeals" element={<Navigate to="/admin?tab=appeals" replace />}');
  });
});

describe("journey merge: account collections are one tabbed surface", () => {
  test("tab bar covers all eight collections", () => {
    const tabs = read("components/account/CollectionTabs.js");
    for (const to of ["/my-listings", "/favorites", "/watchlist", "/following",
      "/saved-searches", "/price-alerts", "/offers", "/hidden-listings"]) {
      expect(tabs).toContain(`"${to}"`);
    }
    expect(read("pages/AccountCollectionPage.js")).toContain("<CollectionTabs active={pathname} />");
    expect(read("components/account/AccountPanels.js")).toContain('<CollectionTabs active="/price-alerts" />');
  });
  test("profile keeps listings/favorites/offers tabs beside the menu", () => {
    // Integration (post-724) restored the profile collection tabs +
    // coins dialog next to the grouped menu; the canonical
    // collection pages keep the same actions, so nothing is lost
    // whichever surface the user picks.
    const profile = read("pages/ProfilePage.js");
    expect(profile).toContain('data-testid="tab-listings"');
    expect(profile).toContain('data-testid="tab-favorites"');
    expect(profile).toContain('data-testid="tab-offers"');
    const collection = read("pages/AccountCollectionPage.js");
    expect(collection).toContain("upgrade-listing-");
    expect(collection).toContain("del-${id}");
    expect(collection).toContain("edit-listing-");
  });
  test("profile menu is the single account entry (my-listings + support in, tools out)", () => {
    const profile = read("pages/ProfilePage.js");
    expect(profile).toContain('data-testid="menu-my-listings"');
    expect(profile).toContain('to="/support" data-testid="menu-support"');
    expect(profile).not.toContain('data-testid="menu-seller-tools"');
  });
});

describe("journey merge: one support entry, notifications reach preferences", () => {
  test("settings help and contact point at ticket support", () => {
    const statik = read("pages/StaticPages.js");
    // Signed-in users open ticket support; guests (who cannot file
    // tickets) go to the contact form instead of a login bounce.
    expect(statik).toContain('label: tr("المساعدة والدعم"), to: user ? "/support" : "/contact"');
    expect(statik).toContain('data-testid="contact-support-tickets"');
  });
  test("notifications inbox links to notification preferences", () => {
    expect(read("pages/NotificationsPage.js"))
      .toContain('data-testid="notifications-settings-link"');
  });
});
