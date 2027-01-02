// Post-760 audit (2027-01-02): supporting slogans literal, design
// ratchet green again, mobile call minimize actually reveals chat,
// web call has one minimize control, compare fetches in parallel,
// route/table index reflects migration 0085's dropped table.
import fs from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("supporting slogans literal (owner 2027-01-02)", () => {
  test("«عندنا البايع والشاري» replaces the truncated form web+mobile", () => {
    for (const rel of [
      "frontend/src/components/SplashScreen.js",
      "frontend/src/components/layout/Footer.js",
      "mobile/src/screens/HomeScreen.js",
    ]) {
      expect(read(rel)).toContain("عندنا البايع والشاري");
      expect(read(rel)).not.toContain("عندنا هتلاقي");
    }
  });

  test("«هتلاقي البايع والشاري» on auth surfaces web+mobile", () => {
    expect(read("frontend/src/pages/Auth.js")
      .split("هتلاقي البايع والشاري").length - 1).toBe(2);
    expect(read("mobile/src/screens/AuthScreens.js")
      .split("هتلاقي البايع والشاري").length - 1).toBe(2);
  });

  test("both keys translated 5/5 web and mobile", () => {
    const table = JSON.parse(read("frontend/src/auto_translations.json"));
    for (const key of ["عندنا البايع والشاري", "هتلاقي البايع والشاري"]) {
      expect(Object.keys(table[key]).sort())
        .toEqual(["bn", "en", "fr", "hi", "ur"]);
      for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
        expect(read(`mobile/src/i18n/${lang}.js`)).toContain(`"${key}"`);
      }
    }
    expect(table["عندنا هتلاقي"]).toBeUndefined();
  });
});

describe("design ratchet repaired, not raised", () => {
  test("baselines at or below the post-755 ratchet", () => {
    const guard = read("tools/check_design_consistency.py");
    const base = (key) => Number(
      guard.match(new RegExp(`"${key}": (\\d+)`))[1]);
    expect(base("web_font_black")).toBeLessThanOrEqual(196);
    expect(base("web_glow_shadow")).toBe(0);
    expect(base("mob_fontsize_offscale")).toBeLessThanOrEqual(46);
    expect(base("mob_weight_800_900")).toBeLessThanOrEqual(325);
    expect(base("mob_touchable_opacity")).toBeLessThanOrEqual(725);
  });

  test("invalid glow shadow gone; token shadow in its place", () => {
    for (const rel of [
      "frontend/src/pages/ListingDetail.js",
      "frontend/src/pages/ReelsPage.js",
      "frontend/src/pages/ProfilePage.js",
      "frontend/src/components/listings/ListingCard.js",
    ]) {
      expect(read(rel)).not.toContain("shadow-[var(--primary)]");
      expect(read(rel)).not.toContain("shadow-[var(--accent)]");
      expect(read(rel)).toContain("shadow-raised");
    }
  });

  test("More/Auth mobile surfaces migrated to PressableScale", () => {
    for (const rel of [
      "mobile/src/screens/MoreScreens.js",
      "mobile/src/screens/AuthScreens.js",
    ]) {
      const src = read(rel);
      expect(src).not.toContain("<TouchableOpacity");
      expect(src).toContain(
        'import { PressableScale } from "../components/ui/motion";');
    }
  });
});

describe("call minimize parity", () => {
  test("mobile minimized bar is outside the Modal, both modes", () => {
    const src = read("mobile/src/components/NativeVoiceCall.native.js");
    expect(src).toContain("visible={visible && !minimized}");
    expect(src.split("visible={visible && !minimized}").length - 1).toBe(2);
    expect(src).toContain('testID="call-minimized-bar"');
    expect(src).toContain('t("المحادثة")');
    expect(src).not.toContain("video-call-minimized-bar");
  });

  test("web voice call has exactly one minimize control", () => {
    const src = read("frontend/src/components/VoiceCallModal.js");
    // video panel onMinimize + voice CallControl; no duplicate button
    expect(src.split("setMinimized(true)").length - 1).toBe(2);
  });
});

describe("compare + index", () => {
  test("compare listings fetched in parallel, order preserved", () => {
    const src = read("workers/src/phase7-seo.ts");
    expect(src).not.toContain(
      "for (const id of ids) { const r = await findListing");
    expect(src.split("ids.map((id) => findListing").length - 1).toBe(2);
  });

  test("route/table index drops listings_fts_kw (0085)", () => {
    const idx = JSON.parse(
      read("docs/backend-truth/route-table-index.json"));
    expect(idx.counts).toEqual({ routes: 634, tables: 180, orphans: 0 });
    expect(JSON.stringify(idx)).not.toContain("listings_fts_kw");
  });
});
