// i18n-sync guard (2026-12-29): every Arabic tr()/t() source string in
// web src must exist in all five locale chunks + the canonical table,
// so non-Arabic users never silently fall back to Arabic. Also pins the
// formerly hardcoded admin/TopBar option labels and the seller
// dashboard guest returnTo.
import fs from "fs";
import path from "path";
import canon from "../auto_translations.json";
import en from "../i18n/auto_en.json";
import ur from "../i18n/auto_ur.json";
import hi from "../i18n/auto_hi.json";
import bn from "../i18n/auto_bn.json";
import fr from "../i18n/auto_fr.json";

const CHUNKS = { en, ur, hi, bn, fr };
const SRC = path.join(__dirname, "..");

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__" || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.jsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

function arabicKeys() {
  const keys = new Map();
  const re = /\b(?:tr|t)\(\s*(["'`])((?:\\.|(?!\1).)*?)\1\s*[,)]/gs;
  for (const file of walk(SRC)) {
    const text = fs.readFileSync(file, "utf8");
    for (const m of text.matchAll(re)) {
      const raw = m[2];
      if (raw.includes("${")) continue;
      const key = raw.replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\n/g, "\n").trim();
      if (/[\u0600-\u06ff]/.test(key) && !keys.has(key)) keys.set(key, path.relative(SRC, file));
    }
  }
  return keys;
}

describe("i18n sync: web tr()/t() coverage", () => {
  const keys = arabicKeys();
  test("scans a real corpus", () => {
    expect(keys.size).toBeGreaterThan(2000);
  });
  test("every key exists in canonical table and all 5 chunks", () => {
    const missing = [];
    for (const [key, file] of keys) {
      if (!canon[key]) missing.push(`${key} (${file}) missing in canonical`);
      for (const [lang, chunk] of Object.entries(CHUNKS)) {
        if (!chunk[key] || !String(chunk[key]).trim()) missing.push(`${key} (${file}) missing ${lang}`);
      }
    }
    expect(missing).toEqual([]);
  });
});

describe("canonical table and runtime chunks cannot drift", () => {
  // A plain-string canonical entry (robots.txt note) plus four
  // chunk-only improvements left split_translations --check and
  // check_i18n_coverage red while runtime silently used chunks.
  test("every canonical entry is a 5-language map equal to chunks", () => {
    const drift = [];
    for (const [key, entry] of Object.entries(canon)) {
      if (!entry || typeof entry !== "object") { drift.push(`${key}: not a language map`); continue; }
      for (const [lang, chunk] of Object.entries(CHUNKS)) {
        if (entry[lang] !== chunk[key]) drift.push(`${key} ${lang}`);
      }
    }
    for (const [lang, chunk] of Object.entries(CHUNKS)) {
      for (const key of Object.keys(chunk)) {
        if (!canon[key]) drift.push(`${key} extra in ${lang}`);
      }
    }
    expect(drift).toEqual([]);
  });
});

describe("formerly hardcoded labels go through tr()", () => {
  const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
  test("admin option labels", () => {
    const lifecycle = read("components/admin/ListingLifecyclePanel.js");
    for (const label of ["أقدم من شهر", "أقدم من شهرين", "أقدم من 6 أشهر", "أقدم من سنة", "أقدم من 5 سنوات", "كل الحالات", "نشط", "مباع", "موقوف"]) { // i18n-data: dictionary keys / language autonyms under test, not UI copy
      expect(lifecycle).toContain(`{tr("${label}")}`);
    }
    // S06 amendment: read-only earned-coins/referral review exists;
    // the old grant/config economy panels stay deleted.
    expect(fs.existsSync(path.join(SRC, "components/admin/ReferralsPanel.js"))).toBe(false);
    expect(fs.existsSync(path.join(SRC, "components/admin/EconomyPanel.js"))).toBe(false);
    expect(fs.existsSync(path.join(SRC, "components/admin/CoinsReferralsPanel.js"))).toBe(true);
    const visitors = read("components/admin/VisitorsPanel.js");
    for (const label of ["24 ساعة", "7 أيام", "30 يومًا", "90 يومًا", "كل الأجهزة", "جوال", "جهاز لوحي", "كمبيوتر"]) { // i18n-data: dictionary keys / language autonyms under test, not UI copy
      expect(visitors).toContain(`{tr("${label}")}`);
    }
    expect(visitors).not.toContain(">Mobile<");
  });
  test("language row lives in account settings, not the header (batch 2)", () => {
    // Brief: language/dark move from the header to the account.
    const topbar = read("components/layout/TopBar.js");
    expect(topbar).not.toContain("lang-btn");
    const settings = read("pages/StaticPages.js");
    expect(settings).toContain('tr("تلقائي حسب الجهاز")');
    expect(settings).toContain("العربية"); // i18n-data: dictionary keys / language autonyms under test, not UI copy
    expect(settings).toContain("اردو"); // i18n-data: dictionary keys / language autonyms under test, not UI copy
  });
  test("seller dashboard guest login keeps returnTo", () => {
    const src = read("pages/SellerDashboardPage.js");
    expect(src).toContain('nav(`/login?returnTo=${encodeURIComponent("/seller-dashboard")}`, { replace: true })');
    expect(src).not.toContain('nav("/login")');
  });
});
