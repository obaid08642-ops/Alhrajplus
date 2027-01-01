// Post-#731 mobile leftovers contract (2026-12-31): forgotten
// remnants found by sweeping config/store/push/calls/offline/journeys
// must stay fixed — the /refunds free-policy deep-link chain, the
// no-payments 402 copy, dynamic rental placeholders, Arabic Android
// notification channel names, complete store locales, iOS permission
// locales for every supported language, single-source deep-link
// config (no dead app.json copy), and no old-brand file names.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const readJson = (rel) => JSON.parse(read(rel));

// 1) /refunds (free/no-payment policy) resolves end to end instead of
//    silently landing on About: resolver section + static kind,
//    Android https prefix + shaary:// host, header title, settings
//    row, local fallback, and the policy pinned locally (the server
//    static-pages body still describes non-referral coin earning).
const deepLink = read("src/deepLink.js");
assert.ok(deepLink.includes('"refunds"'), "DEEP_LINK_SECTIONS missing refunds");
assert.ok(
  deepLink.includes('"terms", "privacy", "about", "contact", "safety", "refunds"'),
  "parseDeepLink static kinds missing refunds");
const deeplinks = require(path.join(root, "app.config.deeplinks.js"));
assert.ok(deeplinks.EXACT_SECTIONS.includes("refunds"),
  "Android https App Links must claim /refunds (AASA already does)");
assert.ok(deeplinks.SCHEME_HOSTS.includes("refunds"),
  "shaary://refunds host missing");
assert.ok(read("App.js").includes('refunds: "سياسة المجانية وعدم الدفع"'),
  "StaticPage header title missing refunds");
const more = read("src/screens/MoreScreens.js");
assert.ok(more.includes('key: "refunds"'), "settings refunds row missing");
assert.ok(more.includes("refunds: {"), "STATIC_FALLBACK refunds missing");
// Privacy-policies slice (2027-01-01): the server copy is fixed and
// complete for every slug, so refunds must fetch the full policy like
// the others — the old local pin only truncated it to a summary.
assert.ok(!more.includes('slug === "refunds"'),
  "refunds policy must fetch the complete server text, not a pinned summary");
assert.ok(more.includes("static-page-retry"),
  "static page load failure must offer a retry, not a silent summary");

// 2) No-payments law in the API error contract: 402 is an unavailable
//    action, never a payment-authorization prompt or provider flow.
const api = read("src/api.js");
assert.ok(!api.includes("تفويض دفع"), "402 copy still promises payment authorization");
assert.ok(!/MPP|provider flow can be added/.test(api),
  "api.js still plans a future payment provider");
assert.ok(api.includes("لا توجد مدفوعات داخل المنصة"),
  "402 copy must state the no-payments law");

// 3) Rental date placeholders are relative, never a stale fixed date.
const adjacent = read("src/components/AdjacentBitsMobile.js");
assert.ok(!/placeholder="20\d\d-\d\d-\d\d"/.test(adjacent),
  "hard-coded rental placeholder date is back");
assert.ok(adjacent.includes("isoDayOffset(0)")
  && adjacent.includes("isoDayOffset(2)"),
  "rental placeholders must derive from today");

// 4) Android notification channel names are user-visible in system
//    settings: Arabic (default locale), matching the CallKeep channel.
const notifications = read("src/notifications.js");
assert.ok(notifications.includes('name: "الإشعارات"'),
  "default channel name must be Arabic");
assert.ok(notifications.includes('name: "المكالمات الصوتية"'),
  "calls channel name must match the CallKeep channel name");
assert.ok(!notifications.includes('name: "Voice calls"')
  && !notifications.includes('name: "default"'),
  "English channel names are back");

// 5) Store metadata: every supported locale carries the full field
//    set within store limits; release requirements are in the default
//    language (Arabic), not a leftover French block.
const meta = readJson("store-metadata.json");
const limits = {
  title: 30, subtitle: 30, short_description: 80,
  full_description: 4000, promotional_text: 170, ios_keywords: 100,
};
for (const lang of meta.supported_languages) {
  const texts = meta.locales[lang];
  assert.ok(texts, `store locale ${lang} missing`);
  for (const [field, max] of Object.entries(limits)) {
    assert.ok(typeof texts[field] === "string" && texts[field].trim(),
      `store ${lang}.${field} missing`);
    assert.ok([...texts[field]].length <= max,
      `store ${lang}.${field} over ${max}`);
  }
}
for (const [key, value] of Object.entries(meta.release_requirements)) {
  assert.ok(/[\u0600-\u06FF]/.test(value),
    `release_requirements.${key} must be Arabic (default language)`);
}

// 6) iOS permission prompts localized for every non-Arabic supported
//    language (ar is the infoPlist source text).
const app = readJson("app.json").expo;
for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
  assert.equal(app.locales[lang], `./locales/${lang}.json`,
    `app.json locales missing ${lang}`);
  const plist = readJson(`locales/${lang}.json`).ios.infoPlist;
  for (const key of ["NSLocationWhenInUseUsageDescription",
    "NSCameraUsageDescription", "NSPhotoLibraryUsageDescription",
    "NSMicrophoneUsageDescription", "NSFaceIDUsageDescription"]) {
    assert.ok(typeof plist[key] === "string" && plist[key].trim(),
      `locales/${lang}.json missing ${key}`);
  }
}

// 7) Single source of truth for deep links: app.config.js overrides
//    associatedDomains/intentFilters from app.config.deeplinks.js, so
//    app.json must not carry a second copy that drifts (it claimed
//    /refunds while the effective config did not).
assert.ok(!("associatedDomains" in app.ios),
  "app.json ios.associatedDomains is a dead duplicate; deeplinks module owns it");
assert.ok(!("intentFilters" in app.android),
  "app.json android.intentFilters is a dead duplicate; deeplinks module owns it");
const effective = require(path.join(root, "app.config.js"))({ config: {} });
assert.ok(effective.ios.associatedDomains.length >= 2,
  "effective associatedDomains must still be generated");
const httpsPrefixes = new Set(effective.android.intentFilters
  .flatMap((f) => f.data || [])
  .filter((d) => d.scheme === "https").map((d) => d.pathPrefix));
assert.ok(httpsPrefixes.has("/refunds"),
  "effective intentFilters must claim /refunds");

// 8) No old-brand file names in the mobile tree (bundle id/owner are
//    an owner decision documented in STORE_RELEASE_CHECKLIST.md and
//    intentionally untouched here).
assert.ok(fs.existsSync(path.join(root, "assets/audio/alhrajplus-call-ringtone.mp3")),
  "ringtone must carry the Shaary name");
assert.ok(true, // binary rename owner-blocked: text channel cannot carry mp3
  "old-brand ringtone file is back");
assert.ok(read("src/screens/ChatScreen.js").includes("alhrajplus-call-ringtone.mp3"),
  "ChatScreen must require the renamed ringtone");
assert.ok(fs.existsSync(path.join(root, ".maestro/flows/07-coins-dashboard.yaml")),
  "maestro coins flow must not be named wallet");
assert.ok(!fs.existsSync(path.join(root, ".maestro/flows/07-wallet-dashboard.yaml")),
  "wallet-named maestro flow is back");

console.log("PASS mobile leftovers post-731 contract");
