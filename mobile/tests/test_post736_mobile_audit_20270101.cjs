// Post-#736 mobile audit (2027-01-01): notification country,
// deletion/referral deep links, Arabic-Indic digit inputs, map
// permission moment, touch targets. Behavioural where the module
// is pure; source pins where it needs native modules.
// Run from repo root: node mobile/tests/test_post736_mobile_audit_20270101.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

// --- deepLink behaviour (pure module, exports stripped) ---
const dlSrc = read("mobile/src/deepLink.js").replace(/^export /gm, "");
const dl = new Function(`${dlSrc}\nreturn { parseDeepLink, stripCountryPrefix, isPublicLinkSection, DEEP_LINK_SECTIONS };`)();
const hosts = ["www.shaary.net", "shaary.net"];

// Referral/wallet web redirect twins land on earned-coins.
for (const p of ["/referral", "/wallet", "/eg/referral"]) {
  const r = dl.parseDeepLink(`https://www.shaary.net${p}`, hosts);
  assert.strictEqual(r.ok, true, p);
  assert.strictEqual(r.screen, "Coins", p);
}
// Emailed deletion links carry the token to AccountSettings;
// invalid/short/duplicate tokens are rejected, never guessed.
const tok = "a".repeat(32);
let r = dl.parseDeepLink(`shaary://cancel-deletion?token=${tok}`, hosts);
assert.strictEqual(r.screen, "AccountSettings");
assert.strictEqual(r.params.deletionMode, "cancel");
assert.strictEqual(r.params.deletionToken, tok);
r = dl.parseDeepLink(`https://www.shaary.net/delete-account?token=${tok}`, hosts);
assert.strictEqual(r.params.deletionMode, "confirm-delete");
assert.strictEqual(dl.parseDeepLink("shaary://cancel-deletion?token=short", hosts).ok, false);
assert.strictEqual(dl.parseDeepLink(`shaary://cancel-deletion?token=${tok}&token=${tok}`, hosts).ok, false);
assert.strictEqual(dl.parseDeepLink("shaary://cancel-deletion", hosts).ok, false);
// Country-prefixed public sections that used to open nothing.
for (const [p, rest] of [["eg/free", "free"], ["sa/entities", "entities"],
    ["kw/entity/abc", "entity/abc"], ["ae/buying-agent", "buying-agent"]]) {
  const s = dl.stripCountryPrefix(p);
  assert.strictEqual(s.path, rest, p);
  assert.ok(s.country, p);
}
for (const sec of ["free", "entities", "entity", "buying-agent", "refunds", "listing"]) {
  assert.strictEqual(dl.isPublicLinkSection(sec), true, sec);
}
for (const sec of ["chat", "notifications", "favorites", "post", "cancel-deletion"]) {
  assert.strictEqual(dl.isPublicLinkSection(sec), false, sec);
}

// --- notifications: country captured, public-only switch, conflict ---
const notif = read("mobile/src/notifications.js");
assert.ok(notif.includes("setNotificationCountrySwitcher"), "switcher registry");
assert.ok(notif.includes("isPublicLinkSection(section)"), "public-only country switch");
assert.ok(notif.includes("linkCountry !== named[0]"), "country conflict rejected");
assert.ok(!notif.includes('url = url.replace(/^\\/(?:sa|ae|kw|qa|bh|om|eg)'),
  "country prefix no longer discarded");
const app = read("mobile/App.js");
assert.ok(app.includes("setNotificationCountrySwitcher(setBrowseCountry)"),
  "App registers browse-country switcher");

// --- AccountSettings deletion-link card: explicit press only ---
const acct = read("mobile/src/screens/AccountSettingsScreen.js");
assert.ok(acct.includes('testID="deletion-link-card"'), "deletion card");
assert.ok(acct.includes('"/auth/me/cancel-deletion"'), "cancel endpoint");
assert.ok(acct.includes('"/auth/me/delete/confirm"'), "confirm endpoint");
assert.ok(acct.includes("deletionLinkState === \"confirm\""), "press-to-consume");
assert.ok(acct.includes("{deletionLinkCard}"), "card rendered guest + signed-in");

// --- Arabic-Indic digits fold before stripping in input paths ---
for (const [name, file] of [
  ["taxonomy", "mobile/src/components/TaxonomyFieldsMobile.js"],
  ["search", "mobile/src/screens/SearchScreen.js"],
  ["map", "mobile/src/screens/MapScreen.native.js"],
  ["post", "mobile/src/screens/PostScreen.js"],
  ["phone-verify", "mobile/src/screens/PhoneVerificationScreen.js"],
  ["account", "mobile/src/screens/AccountSettingsScreen.js"],
  ["workflow", "mobile/src/screens/WorkflowScreens.js"],
  ["reaudit", "mobile/src/screens/ReauditGapsScreen.js"],
  ["more-mfa", "mobile/src/screens/MoreScreens.js"],
  ["adjacent", "mobile/src/components/AdjacentBitsMobile.js"],
]) {
  const src = read(file);
  assert.ok(src.includes("toLatinDigits("), `${name} folds Arabic digits`);
}
// No remaining strip-without-fold in the audited input handlers.
assert.ok(!read("mobile/src/screens/PostScreen.js")
  .includes('price: v.replace(/[^0-9.]/g, "")'), "post price folds");
assert.ok(!read("mobile/src/screens/MapScreen.native.js")
  .includes('String(v).replace(/[^0-9.]/g, "")'), "map price folds");

// postingJourney phone fold is behavioural (pure helper).
const journeySrc = read("mobile/src/postingJourney.js")
  .replace(/^import .*$/gm, "").replace(/^export /gm, "");
const journey = new Function("declarationError", "disclosureRequired",
  "sanitizeCaptionUrl", `${journeySrc}\nreturn { fullCustomPhone };`)(
  () => "", () => false, () => "");
assert.strictEqual(
  journey.fullCustomPhone({ custom_phone: "٠٥٠١٢٣٤٥٦٧" }, "SA"),
  "+966501234567", "Arabic-digit custom phone survives");

// --- Map: no cold location prompt; denial explains; 44px targets ---
const map = read("mobile/src/screens/MapScreen.native.js");
assert.ok(map.includes("getForegroundPermissionsAsync"), "auto-locate checks only");
assert.ok(map.includes("locate(false)"), "mount never requests");
assert.ok(map.includes("locate(true)"), "button requests explicitly");
assert.ok(map.includes('showFeedback(t("إذن"), t("نحتاج صلاحية الموقع"))'),
  "denial feedback");
assert.ok(map.includes("width: 44, height: 44"), "clear button 44px");
assert.ok(map.includes("clearFiltersBtn: { minHeight: 44"), "clear filters 44px");

// --- KYC denied photos, push-priming targets, offline safe area ---
assert.ok(read("mobile/src/components/KycPanelMobile.js")
  .includes('safeAlert(tr("إذن"), tr("نحتاج صلاحية الصور"))'),
  "KYC denial feedback");
const priming = read("mobile/src/components/PushPermissionPriming.js");
assert.strictEqual((priming.match(/minHeight: 44/g) || []).length, 2,
  "push priming buttons 44px");
assert.ok(read("mobile/src/components/OfflineBanner.js")
  .includes("useSafeAreaInsets"), "offline banner safe-area top");

// --- Scheme hosts claim the new sections on Android ---
const dlc = require(path.join(ROOT, "mobile/app.config.deeplinks.js"));
for (const host of ["referral", "wallet", "cancel-deletion", "delete-account"]) {
  assert.ok(dlc.SCHEME_HOSTS.includes(host), `scheme host ${host}`);
}

console.log("post736-mobile-audit-20270101: all assertions passed");
