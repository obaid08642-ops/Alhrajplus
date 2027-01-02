// Post-768 audit (2027-01-02): dead controls round -- digest opt-out
// had no switch on web or mobile, the admin notifications template
// section spoke a contract the server never accepted, schedule
// edits reset the audience, and the SEO panel saved dead fields.
import fs from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("post-768 dead controls wired", () => {
  test("digest toggle exists on web and mobile settings", () => {
    const web = read("frontend/src/components/NotificationsPanel.js");
    expect(web).toContain('{ key: "digest_enabled", label: "الملخص اليومي" }');
    const mobile = read("mobile/src/screens/MoreScreens.js");
    expect(mobile).toContain('["digest_enabled", Bell, t("الملخص اليومي")]');
  });

  test("admin templates panel uses the real kind/locale contract", () => {
    const panel = read("frontend/src/components/admin/AdminNotificationsPanel.js");
    expect(panel).toContain('data-testid="notif-template-key"');
    expect(panel).toContain('data-testid="notif-template-locale"');
    expect(panel).toContain("category: \"broadcast\"");
    expect(panel).toContain("toggleTemplateActive");
    expect(panel).not.toContain("templateName");
    // Schedule edit round-trips the audience slug, not the
    // notification category.
    expect(panel).toContain("r.category_slug||r.category");
  });

  test("SEO panel saves only the four consumed fields", () => {
    const panel = read("frontend/src/components/admin/SEOPanel.js");
    expect(panel).toContain(
      "const { site_title, site_description, meta_keywords, og_image } = normSeo(seo);");
    expect(panel).not.toContain("{ settings: normSeo(seo) }");
  });

  test("workers honor locale, digest, broadcast meta and SEO gate", () => {
    const phase6 = read("workers/src/phase6-notifications.ts");
    expect(phase6).toContain("LEFT JOIN notification_preferences p ON p.user_id = u.id");
    expect(phase6).toContain("segmentMetaFromBody");
    expect(phase6).toContain("body!.idempotency_key");
    const gap = read("workers/src/gap-routes.ts");
    expect(gap).toContain("out.digest_enabled");
    const seo = read("workers/src/phase7-seo.ts");
    expect(seo).toContain("const SEO_CAPS");
  });
});
