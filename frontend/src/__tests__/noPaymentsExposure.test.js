// S06 guard: Shaary web has NO payments economy — no wallet, coins,
// boost/showcase, stake/wager, affiliate or paid banners/flight links,
// and no payment CTA. Legacy deep links heal to live screens instead
// of dead ends. Safety copy that warns about payment scams and
// negated "no payments" statements are allowed; economy surfaces are
// not. Translation dictionaries are excluded (dead keys are pruned
// separately); every other web source file is scanned.
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "..");
const FRONTEND = path.join(SRC, "..");

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__" || entry.name === "node_modules"
        || entry.name === "i18n") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.jsx?$/.test(entry.name) && !/\.test\.jsx?$/.test(entry.name)
        && entry.name !== "auto_translations.json") out.push(full);
  }
  return out;
}

// Files allowed to name legacy economy routes/types solely to heal or
// hide them (redirects, notification filtering, flag filtering).
const LEGACY_GUARDS = new Set([
  "App.js",
  "lib/notificationLinks.js",
  "pages/NotificationsPage.js",
  "components/NotificationBell.js",
  "components/admin/OpsPanels.js",
]);

const BANNED = [
  /\/coins\b/, /\/wallet\b/, /\/boost\b/, /\/showcase\b/, /\/stake\b/,
  /\/economy\//, /\/referral\b/, /\/missions\b/, /\/admin\/ads\b/,
  /api\.get\("\/ads"/, /trip\.com/i, /affiliate/i, /wager/i,
  /is_boosted/, /boost_products/, /coins_granted/, /viewing_stake/,
  /FeatureBoostDialog/, /WalletPage/, /FlightsPage/, /AdSlot/,
  /EconomyPanel/, /FinancePanel/, /AdsPanel/, /ReferralsPanel/,
  /coinsEconomy/, /محفظتي/, /رهان الجدية/, /مهام جودة بالكوينز/, // i18n-data: banned-surface patterns, not visible copy
];

describe("S06 no-payments exposure (web)", () => {
  test("economy surface files are deleted", () => {
    for (const rel of [
      "pages/WalletPage.js", "pages/FlightsPage.js",
      "components/FeatureBoostDialog.js", "lib/coinsEconomy.js",
      "components/admin/EconomyPanel.js",
      "components/admin/FinancePanel.js",
      "components/admin/AdsPanel.js",
      "components/admin/ReferralsPanel.js",
      "components/listings/AdSlot.js",
    ]) {
      expect(fs.existsSync(path.join(SRC, rel))).toBe(false);
    }
  });

  test("no economy endpoints, links or components in web source", () => {
    const hits = [];
    for (const file of walk(SRC)) {
      const rel = path.relative(SRC, file);
      if (LEGACY_GUARDS.has(rel)) continue;
      const text = fs.readFileSync(file, "utf8");
      for (const re of BANNED) {
        if (re.test(text)) hits.push(`${rel} matches ${re}`);
      }
    }
    expect(hits).toEqual([]);
  });

  test("legacy routes redirect to live screens, never dead-end", () => {
    const app = fs.readFileSync(path.join(SRC, "App.js"), "utf8");
    expect(app).toContain(
      '<Route path="/wallet" element={<Navigate to="/profile" replace />} />');
    expect(app).toContain(
      '<Route path="/flights" element={<Navigate to="/" replace />} />');
    const mw = fs.readFileSync(
      path.join(FRONTEND, "functions/_middleware.js"), "utf8");
    expect(mw).toContain('pathname === "/wallet"');
    expect(mw).toContain('pathname === "/flights"');
    expect(mw).not.toContain("Coins");
  });

  test("admin has no economy/finance/ads/referral tabs", () => {
    const admin = fs.readFileSync(path.join(SRC, "pages/AdminPage.js"), "utf8");
    for (const key of ["referrals", "economy", "finance", "ads"]) {
      expect(admin).not.toContain(`"${key}"`);
    }
  });

  test("support form has no payment category", () => {
    const wf = fs.readFileSync(path.join(SRC, "pages/WorkflowPage.js"), "utf8");
    expect(wf).not.toContain('"payment"');
    expect(wf).toContain('["general", "account", "listing", "report"]');
  });

  test("free fair exposure is labelled where boost used to be", () => {
    const detail = fs.readFileSync(
      path.join(SRC, "pages/ListingDetail.js"), "utf8");
    expect(detail).toContain('data-testid="free-fair-exposure"');
    const profile = fs.readFileSync(
      path.join(SRC, "pages/ProfilePage.js"), "utf8");
    expect(profile).toContain("free-fair-exposure-");
  });

  test("CSP frames no external host", () => {
    const headers = fs.readFileSync(
      path.join(FRONTEND, "public/_headers"), "utf8");
    expect(headers).toContain("frame-src 'self';");
    expect(headers).not.toContain("trip.com");
  });
});
