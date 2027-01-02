// Post-764 audit (2027-01-02): banner levels and schedule window
// were accepted by the server but lost/misrendered by the clients —
// success/danger/error rendered as info on web+mobile, the admin
// panel had no level selector, and every panel save silently erased
// a scheduled starts_at/ends_at window.
import fs from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("banner levels render as themselves (web + mobile parity)", () => {
  test("web maps every server level to its own colours", () => {
    const web = read("frontend/src/components/SiteBanner.js");
    for (const cls of ["--on-warning", "--on-success", "--on-danger"]) {
      expect(web).toContain(cls);
    }
    expect(web).toContain('level === "danger"');
  });

  test("mobile maps every server level to its own palette", () => {
    const norm = read("mobile/src/siteBanner.js");
    expect(norm).toContain('"danger", "error"');
    const mob = read("mobile/src/components/SiteBannerMobile.js");
    for (const key of ["palette.onWarning", "palette.onSuccess", "palette.onDanger"]) {
      expect(mob).toContain(key);
    }
  });
});

describe("admin panel banner controls are complete", () => {
  test("level selector + schedule window round-trip", () => {
    const panel = read("frontend/src/components/admin/ControlsPanel.js");
    expect(panel).toContain('value="danger"');
    expect(panel).toContain("starts_at");
    expect(panel).toContain("ends_at");
    expect(panel).toContain("datetime-local");
    // normBanner must keep the window, not drop it on save.
    expect(panel).toContain("if(s!==null)b.starts_at=s");
    expect(panel).toContain("if(e!==null)b.ends_at=e");
  });

  test("new panel strings exist in every locale file", () => {
    for (const lang of ["en", "fr", "ur", "hi", "bn"]) {
      const dict = JSON.parse(read(`frontend/src/i18n/auto_${lang}.json`));
      for (const key of ["مستوى البانر", "معلومة", "نجاح", "خطر",
        "بداية البانر (اختياري)", "نهاية البانر (اختياري)",
        "نهاية البانر بعد بدايته"]) {
        expect(typeof dict[key]).toBe("string");
      }
    }
  });
});
