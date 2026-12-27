// Icon-only buttons must carry an accessible name (aria-label), not
// title alone: title is not reliably exposed as the accessible name
// by screen readers. VisitorsPanel already follows this pattern
// (aria-label + title); these tests pin the remaining icon-only
// buttons in ListingDetail and the admin panels to the same rule.
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

describe("icon-only buttons have aria-label, not title alone", () => {
  test("ListingDetail favorite/call/whatsapp icon buttons are labelled", () => {
    const src = read("../pages/ListingDetail.js");
    expect(src).toContain('aria-label={tr("حفظ في المفضلة")} title={tr("حفظ في المفضلة")}><Heart');
    expect(src).toContain('aria-pressed={fav} aria-label={tr("حفظ في المفضلة")}');
    expect(src).toContain('aria-label={tr("اتصال مباشر")} title={tr("اتصال مباشر")}');
    expect(src).toContain('aria-label={t("whatsapp")} title={t("whatsapp")}');
  });

  test("admin refresh/delete icon buttons are labelled", () => {
    const ai = read("../components/admin/AIProvidersPanel.js");
    const eco = read("../components/admin/EconomyPanel.js");
    expect(ai).toContain('aria-label={tr("تحديث")} title={tr("تحديث")}><RefreshCw');
    expect(eco).toContain('aria-label={tr("تحديث")} title={tr("تحديث")}><RefreshCw');
    expect(eco).toContain('aria-label={tr("حذف")} title={tr("حذف")}><Trash2');
  });
});
