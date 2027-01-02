// S06 guard (owner amendment): Shaary web has NO payments — no wallet,
// purchase/top-up of coins, stake/wager, affiliate, missions or paid
// banners/flight links. Coins exist ONLY as referral-earned rewards
// spent on upgrading the owner's own listing (CoinsPage,
// EarnedCoinsUpgradeDialog, /coins + /referral APIs); admin review is
// read-only with no grant. Legacy /wallet links heal to /coins.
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
// The only surfaces allowed to name the coins/referral APIs.
const EARNED_COINS_FILES = new Set([
  "lib/earnedCoins.js",
  "pages/CoinsPage.js",
  "components/EarnedCoinsUpgradeDialog.js",
  "components/admin/CoinsReferralsPanel.js",
  // Panel matrix declares the coins panel's API prefixes only.
  "lib/adminTabs.js",
  "pages/Auth.js",
]);

const BANNED = [
  /WalletPage/, /FlightsPage/, /AdSlot/, /FinancePanel/, /AdsPanel/,
  /\/showcase\b/, /\/stake\b/, /\/missions\b/, /\/admin\/ads\b/,
  /api\.get\("\/ads"/, /trip\.com/i, /affiliate/i, /wager/i,
  /viewing_stake/, /coins\/purchase/, /coins\/topup/, /coins\/buy/,
  /paywall/i, /محفظتي/, /رهان الجدية/, /مهام جودة بالكوينز/, // i18n-data: banned-surface patterns, not visible copy
];
const COINS_ONLY = [
  /\/coins\//, /\/referral\//, /\/economy\//, /is_boosted/,
  /boost_products/, /coins_granted/,
];

describe("S06 no-payments exposure (web, earned-only coins)", () => {
  test("payment surface files stay deleted; earned-coins files exist", () => {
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
    for (const rel of EARNED_COINS_FILES) {
      expect(fs.existsSync(path.join(SRC, rel))).toBe(true);
    }
  });

  test("no payment endpoints, links or components in web source", () => {
    const hits = [];
    for (const file of walk(SRC)) {
      const rel = path.relative(SRC, file);
      if (LEGACY_GUARDS.has(rel)) continue;
      const text = fs.readFileSync(file, "utf8");
      for (const re of BANNED) {
        if (re.test(text)) hits.push(`${rel} matches ${re}`);
      }
      if (!EARNED_COINS_FILES.has(rel)) {
        for (const re of COINS_ONLY) {
          if (re.test(text)) hits.push(`${rel} matches ${re}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  test("earned-coins surfaces never buy, top up or grant", () => {
    for (const rel of EARNED_COINS_FILES) {
      const text = fs.readFileSync(path.join(SRC, rel), "utf8");
      expect(text).not.toMatch(/api\.(post|put|patch)\([^)]*(purchase|topup|buy|grant|claim)/i);
      expect(text).not.toMatch(/\/wallet/);
    }
    const admin = fs.readFileSync(
      path.join(SRC, "components/admin/CoinsReferralsPanel.js"), "utf8");
    // Admin review only: approve/reject review (reason required, no
    // coin grant, no balance edit). The only PUTs are the referral
    // reward config (earned-only economy config, Workers contract
    // GET|PUT /api/admin/economy/config) and the legacy meetup-stake
    // refund-only settlement (decision pinned to "refund").
    const posts = admin.match(/api\.post\([^)]*\)/gs) || [];
    expect(posts).toHaveLength(1);
    expect(admin).toContain("/admin/referrals/${encodeURIComponent(row.id)}/review");
    expect(admin).toContain('review(r, "approve")');
    expect(admin).toContain('review(r, "reject")');
    const puts = admin.match(/api\.put\(([^,)]*)/g) || [];
    expect(puts).toHaveLength(2);
    expect(admin).toContain('api.put("/admin/economy/config", { referral_coins: value })');
    expect(admin).toContain('api.put(`/admin/meetup-stake-disputes/${encodeURIComponent(row.viewing_id)}`');
    expect(admin).toContain('{ decision: "refund", role: row.role, reason }');
    expect(admin).not.toMatch(/api\.(patch|delete)\(/);
    expect(admin).not.toMatch(/coins_balance|\/grant|api\.post\([^)]*coins/i);
  });

  test("coins route exists; legacy wallet/referral heal to it", () => {
    const app = fs.readFileSync(path.join(SRC, "App.js"), "utf8");
    expect(app).toContain('<Route path="/coins"');
    expect(app).toContain(
      '<Route path="/wallet" element={<Navigate to="/coins" replace />} />');
    expect(app).toContain(
      '<Route path="/referral" element={<Navigate to="/coins" replace />} />');
    const mw = fs.readFileSync(
      path.join(FRONTEND, "functions/_middleware.js"), "utf8");
    expect(mw).toContain('pathname === "/wallet"');
    expect(mw).toContain('redirect: "/coins"');
    expect(mw).toContain('pathname === "/flights"');
  });

  test("admin has read-only coins/referrals review, no finance/ads tabs", () => {
    const admin = fs.readFileSync(path.join(SRC, "pages/AdminPage.js"), "utf8");
    for (const key of ["referrals", "economy", "finance", "ads"]) {
      expect(admin).not.toContain(`"${key}"`);
    }
    expect(admin).toContain('"coins_referrals"');
  });

  test("support form has no payment category", () => {
    const wf = fs.readFileSync(path.join(SRC, "pages/WorkflowPage.js"), "utf8");
    expect(wf).not.toContain('"payment"');
    expect(wf).toContain('["general", "account", "listing", "chat", "safety", "technical", "other"]');
  });

  test("owner upgrade + transparent featured badge are wired", () => {
    const detail = fs.readFileSync(
      path.join(SRC, "pages/ListingDetail.js"), "utf8");
    expect(detail).toContain('data-testid="upgrade-listing-detail-btn"');
    expect(detail).toContain('data-testid="listing-featured-badge"');
    const profile = fs.readFileSync(
      path.join(SRC, "pages/ProfilePage.js"), "utf8");
    // Journey merge: the upgrade action moved from the duplicate
    // profile listings tab to canonical /my-listings.
    const mine = fs.readFileSync(
      path.join(SRC, "pages/AccountCollectionPage.js"), "utf8");
    expect(mine).toContain("upgrade-listing-");
    expect(profile).toContain('data-testid="menu-coins"');
    const card = fs.readFileSync(
      path.join(SRC, "components/listings/ListingCard.js"), "utf8");
    expect(card).toContain("featured-badge-");
  });

  test("CSP frames no external host", () => {
    const headers = fs.readFileSync(
      path.join(FRONTEND, "public/_headers"), "utf8");
    expect(headers).toContain("frame-src 'self';");
    expect(headers).not.toContain("trip.com");
    // Vercel topology must mirror the Pages CSP exactly and enforce
    // it: it previously kept report-only with bare https:/wss: and
    // the removed trip.com affiliate frame allowance.
    const vercel = JSON.parse(fs.readFileSync(
      path.join(FRONTEND, "..", "vercel.json"), "utf8"));
    const csp = vercel.headers.flatMap((h) => h.headers)
      .filter((h) => h.key.startsWith("Content-Security-Policy"));
    expect(csp).toHaveLength(1);
    expect(csp[0].key).toBe("Content-Security-Policy");
    const pagesCsp = headers.split("\n")
      .find((l) => l.includes("Content-Security-Policy:"))
      .split("Content-Security-Policy:")[1].trim();
    expect(csp[0].value).toBe(pagesCsp);
    expect(csp[0].value).not.toContain("trip.com");
  });
});
