// Post-766 audit (2027-01-02): ai_config was saved by the AI panel
// and read by no AI call site; notification_templates rows were
// read by no sender/inbox render; ThemePanel site_name/tagline_ar
// saved and displayed nowhere; AI panel max_attempts/quota/
// daily_limit/weight inputs had no machinery behind them.
import fs from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("dead admin controls wired or removed", () => {
  test("AI panel offers only honored controls, incl. global enabled", () => {
    const panel = read("frontend/src/components/admin/AIProvidersPanel.js");
    expect(panel).toContain("enabled:o.enabled!==false");
    expect(panel).toContain("config.enabled !== false");
    expect(panel).not.toContain('tr("أقصى محاولات")');
    expect(panel).not.toContain('tr("عتبة الحصة %")');
    expect(panel).not.toContain('tr("الحد اليومي")');
    expect(panel).not.toContain('tr("الوزن")');
    expect(panel).not.toContain("gemini, grok");
  });

  test("theme panel no longer offers dead name/tagline inputs", () => {
    const panel = read("frontend/src/components/admin/ThemePanel.js");
    expect(panel).not.toContain('tr("اسم الموقع")');
    expect(panel).not.toContain('tr("شعار رئيسي")');
    // Stored values still round-trip untouched.
    expect(panel).toContain("site_name: cleanText(t.site_name, 80)");
  });

  test("workers readers consume ai_config and stored templates", () => {
    const provider = read("workers/src/ai-provider.mjs");
    expect(provider).toContain("loadAiConfig");
    expect(provider).toContain("admin_disabled");
    for (const f of ["discovery-routes.ts", "groupb-routes.ts",
      "listings-routes.ts", "phase4-assist.ts"]) {
      expect(read(`workers/src/${f}`))
        .toContain("resolveAiProviderForCountry");
    }
    const notif = read("workers/src/phase6-notifications.ts");
    expect(notif).toContain("loadStoredTemplates");
    expect(notif).toContain("active = 1");
    const admin = read("workers/src/phase5-admin.ts");
    expect(admin).toContain("AI_CONFIG_KEYS");
  });
});
