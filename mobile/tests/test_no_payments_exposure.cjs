// S06 guard: Shaary mobile has NO payment economy surfaces.
// No wallet/coins/boost/showcase/stake/wager/affiliate/paid-banner/
// payment-CTA screen, route, deep link, notification target, card,
// menu row or copy may reappear in mobile source, i18n dictionaries,
// Maestro flows or store listing. Listing prices/currencies and
// "payment stays off-platform" safety copy are not payment surfaces
// and stay allowed.
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const files = [
  path.join(ROOT, "App.js"),
  path.join(ROOT, "app.config.deeplinks.js"),
  path.join(ROOT, "STORE_LISTING_AR.md"),
  ...walk(path.join(ROOT, "src")).filter((f) => f.endsWith(".js")),
  ...walk(path.join(ROOT, ".maestro")).filter((f) => /\.(yaml|md)$/.test(f)),
];

const BANNED = [
  /\bwallet\b/i, /\bcoins?\b/i, /كوينز/, /محفظة|محفظتي|محفظتك/,
  /\bboost(?:ed|ing)?\b/i, /is_boosted/, /ترويج|مُروَّج|رَوِّج/,
  /\bshowcase\b/i, /\bstake\b/i, /\bwager\b/i, /رهان/,
  /\baffiliate\b/i, /Allianceid/, /skyscanner/i, /trip\.com/i,
  /\btopup\b/i, /top-up/i, /\bcheckout\b/i, /paywall/i,
  /\/coins\//, /\/economy\//, /\/missions\b/, /\/referral\//,
  /referral_code/, /profile-coins/, /owner-boost/, /register-referral/,
  /سياسة الاسترداد ونقاط/, /لوحة صدارة الإحالات/, /برنامج الإحالة/,
  /حجز الطيران/, /"Flights"/, /"Wallet"/, /"Refunds"/,
  /shaary:\/\/(wallet|flights|referral)/,
];
// Permission APIs contain the substring "coins" (permissiONs) — not a surface.
const ALLOW = /PermissionsAsync|useCameraPermissions|additionalPermissions|local checkout/;

let failed = 0;
for (const file of files) {
  const rel = path.relative(ROOT, file);
  const lines = fs.readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    if (ALLOW.test(line)) return;
    for (const re of BANNED) {
      if (re.test(line)) {
        console.error(`FAIL ${rel}:${i + 1} matches ${re}: ${line.trim().slice(0, 160)}`);
        failed++;
        break;
      }
    }
  });
}

// Deleted surfaces must stay deleted.
for (const gone of [
  "src/screens/WalletScreen.js", "src/screens/FlightsScreen.js",
  "src/featureBoost.js", "src/coinsEconomy.js",
]) {
  if (fs.existsSync(path.join(ROOT, gone))) {
    console.error(`FAIL deleted S06 surface reappeared: ${gone}`);
    failed++;
  }
}

if (failed) process.exit(1);
console.log(`PASS S06 no-payments exposure guard: ${files.length} mobile files clean`);
