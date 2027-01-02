// Post-#737 mobile audit (2027-01-01): site-banner parity with web,
// residual Arabic-Indic digit numeric fields, compare share URL,
// password-reset field bounds, Android lock-screen privacy.
// Run from repo root: node mobile/tests/test_post737_mobile_audit_20270101.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

// --- siteBanner behaviour (pure module, exports stripped) ---
const sbSrc = read("mobile/src/siteBanner.js").replace(/^export /gm, "");
const sb = new Function(`${sbSrc}\nreturn { normalizeSiteBanner, safeBannerUrl, safeBannerText };`)();
assert.strictEqual(sb.normalizeSiteBanner({}, "ar"), null);
assert.strictEqual(sb.normalizeSiteBanner(null, "ar"), null);
assert.strictEqual(sb.normalizeSiteBanner([], "ar"), null);
assert.strictEqual(sb.normalizeSiteBanner({ text_ar: "  " }, "ar"), null);
let b = sb.normalizeSiteBanner(
  { text_ar: "صيانة الليلة", text_en: "Maintenance tonight", level: "warning", url: "/safety" }, "ar");
assert.deepStrictEqual(b, { text: "صيانة الليلة", level: "warning", warning: true, url: "/safety" });
b = sb.normalizeSiteBanner({ text_ar: "صيانة", text_en: "Maintenance" }, "en");
assert.strictEqual(b.text, "Maintenance");
assert.strictEqual(b.warning, false);
// Script / credential / protocol-relative urls never become links.
for (const bad of ["javascript:alert(1)", "data:text/html,x",
    "https://trusted@evil.example/", "//evil.example/x", "/\\evil", "https://exa mple.com"]) {
  assert.strictEqual(sb.safeBannerUrl(bad), "", bad);
}
assert.strictEqual(sb.safeBannerUrl("https://www.shaary.net/safety"),
  "https://www.shaary.net/safety");
// Bidi/control spoofing stripped, copy capped like web.
assert.strictEqual(sb.safeBannerText("a\u202eb\u0007c"), "a b c");
assert.strictEqual(sb.safeBannerText("x".repeat(400)).length, 300);

// Banner mounted globally (web shows it on every page) + fetches twin endpoint.
const app = read("mobile/App.js");
assert.ok(app.includes('import SiteBannerMobile from "./src/components/SiteBannerMobile";'));
assert.ok(app.includes("<SiteBannerMobile />"));
const banner = read("mobile/src/components/SiteBannerMobile.js");
assert.ok(banner.includes('api.get("/site/banner")'));
assert.ok(banner.includes('testID="site-banner"'));
assert.ok(banner.includes("minHeight: 48"), "48pt touch targets");

// --- residual Arabic-Indic digits: Number("٥٠٠٠") is NaN, so every
// numeric parse helper must latinize first (737 covered other files).
const ldSrc = read("mobile/src/latinDigits.js").replace(/^export /gm, "");
const ld = new Function(`${ldSrc}\nreturn { toLatinDigits };`)();
assert.strictEqual(Number(ld.toLatinDigits("٥٠٠٠")), 5000);
assert.strictEqual(Number(ld.toLatinDigits("٥٫٥")), 5.5);
for (const f of ["mobile/src/components/Novel2Bits.js",
    "mobile/src/components/Novel3Bits.js"]) {
  assert.ok(read(f).includes("Number(toLatinDigits(v))"), f);
}
for (const f of ["mobile/src/components/NovelBitsMobile.js",
    "mobile/src/components/TrustSweepBitsMobile.js"]) {
  const src = read(f);
  assert.ok(src.includes('Number(typeof v === "string" ? toLatinDigits(v) : v)'), f);
  assert.ok(src.includes("toLatinDigits(String(v ?? \"\"))"), f);
}
assert.ok(read("mobile/src/components/TradeInPanelMobile.js")
  .includes("Number(toLatinDigits(value))"));
for (const f of ["mobile/src/screens/AdjacentScreens.js",
    "mobile/src/screens/ParityScreens.js"]) {
  assert.ok(read(f).includes("Number(toLatinDigits(v))"), f);
}

// --- compare-platforms share carries the page URL, not just a title.
assert.ok(read("mobile/src/screens/ParityScreens.js")
  .includes("url: `${SITE_URL}/compare`"));

// --- password reset fields bounded like the auth twins.
const pr = read("mobile/src/screens/PasswordReset.js");
assert.ok(pr.includes("maxLength={254}"), "forgot email bound");
assert.ok(pr.includes("maxLength={4096}"), "reset token bound");

// --- Android: general notifications private on lock screen, calls public.
const notif = read("mobile/src/notifications.js");
const defIdx = notif.indexOf('setNotificationChannelAsync("default"');
const callIdx = notif.indexOf('setNotificationChannelAsync("shaary_calls"');
assert.ok(defIdx > 0 && callIdx > defIdx);
assert.ok(notif.slice(defIdx, callIdx)
  .includes("AndroidNotificationVisibility.PRIVATE"));
assert.ok(notif.slice(callIdx)
  .includes("AndroidNotificationVisibility.PUBLIC"));

console.log("post737 mobile audit: all assertions passed");
