// Post-767 audit (2027-01-02): the feature-flags panel presented
// image_search (no provider, S14) and kyc_identity_verification
// (env-only S09 legal lock) as working toggles; neither changed
// anything when flipped.
import fs from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("dead feature-flag toggles hidden", () => {
  test("OpsPanels hides non-actionable flags, keeps actionable ones", () => {
    const panel = read("frontend/src/components/admin/OpsPanels.js");
    expect(panel).toContain(
      'NON_ACTIONABLE_FLAGS=new Set(["image_search","kyc_identity_verification"])');
    expect(panel).toContain("!NON_ACTIONABLE_FLAGS.has(name)");
    // voice_search/pwa_install remain real, consumer-backed toggles.
    expect(panel).not.toContain('"voice_search","pwa_install"');
  });

  test("workers enforce the KYC env-only lock and watchlist gate", () => {
    const admin = read("workers/src/phase5-admin.ts");
    expect(admin).toContain("ENV_ONLY_ROLLOUT_FLAGS");
    const notif = read("workers/src/phase6-notifications.ts");
    expect(notif).toContain("cats.watchlist === false");
    const gap = read("workers/src/gap-routes.ts");
    expect(gap).toContain("'stale_listing_alerts',");
  });
});
