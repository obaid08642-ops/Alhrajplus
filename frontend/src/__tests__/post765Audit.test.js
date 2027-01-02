// Post-765 audit (2027-01-02): catalog / countries / moderation /
// lifecycle admin controls were saved and read by nobody in Workers.
// Panel side: lifetimes were erased on every save, masked-number
// countries had no input (so the feature could never enable), and
// lifetime/reminder inputs presented dead controls as working while
// expiry is the free 24h renew model.
import fs from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("site controls panel round-trips what it stores", () => {
  test("lifetimes preserved, masked countries editable", () => {
    const panel = read("frontend/src/components/admin/ControlsPanel.js");
    expect(panel).toContain("lifetimes:normLifetimes(o.lifetimes)");
    expect(panel).toContain('tr("دول الرقم المقنّع")');
    expect(panel).toContain("masked_numbers.countries");
  });

  test("dead lifetime/reminder inputs are gone", () => {
    const panel = read("frontend/src/components/admin/ControlsPanel.js");
    expect(panel).not.toContain('tr("مدة الإعلان الافتراضية (يوم)")');
    expect(panel).not.toContain('tr("تذكير قبل الانتهاء (يوم)")');
  });

  test("new panel string exists in every locale file", () => {
    const counts = [];
    for (const lang of ["en", "fr", "ur", "hi", "bn"]) {
      const dict = JSON.parse(read(`frontend/src/i18n/auto_${lang}.json`));
      expect(typeof dict["دول الرقم المقنّع"]).toBe("string");
      counts.push(Object.keys(dict).length);
    }
    // Parity = every locale carries the same key set size; the
    // absolute total grows as strings are added (4701 -> 4703).
    expect(new Set(counts).size).toBe(1);
    expect(counts[0]).toBeGreaterThanOrEqual(4701);
  });

  test("workers readers consume every panel control key", () => {
    const listings = read("workers/src/listings-routes.ts");
    expect(listings).toContain("applyCatalogOverrides");
    expect(listings).toContain("readPausedCountries");
    expect(listings).toContain("moderationNeedsReview");
    expect(listings).toContain("siteControlWriteGate");
    const groupc = read("workers/src/groupc-routes.ts");
    expect(groupc).toContain("lifecycleView");
    const cache = read("workers/src/public-cache.mjs");
    expect(cache).toContain("controls/banner");
  });
});
