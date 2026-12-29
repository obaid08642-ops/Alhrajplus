// S06 guard (owner amendment): Shaary mobile has NO payment surfaces —
// no wallet, coin purchase/top-up, showcase/stake/wager/affiliate/
// missions/paid-banner/payment-CTA. Coins exist ONLY as referral-earned
// rewards (CoinsScreen, EarnedCoinsUpgradeModal, /coins + /referral
// APIs) spent on upgrading the owner's own listing. Legacy /wallet
// notification links heal to the Coins screen.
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

// Payment surfaces banned everywhere (i18n dictionaries excluded from
// the Arabic-copy patterns: negated "no wallet" copy is required).
const BANNED = [
  /\bshowcase\b/i, /\bstake\b/i, /\bwager\b/i, /رهان/,
  /\baffiliate\b/i, /Allianceid/, /skyscanner/i, /trip\.com/i,
  /\btopup\b/i, /top-up/i, /paywall/i,
  /\/coins\/(purchase|topup|buy)\b/, /\/missions\b/,
  /حجز الطيران/, /"Flights"/, /"Wallet"/,
  /shaary:\/\/(wallet|flights)/,
  /WalletScreen/, /FlightsScreen/, /featureBoost/, /coinsEconomy/,
];
// Coins/referral API names may only live in the earned-coins surfaces
// (plus notification/deep-link healers and the register invite flow).
const EARNED_COINS_FILES = new Set([
  "src/earnedCoins.js",
  "src/screens/CoinsScreen.js",
  "src/components/EarnedCoinsUpgradeModal.js",
  "src/screens/AuthScreens.js",
  "src/notifications.js",
  "src/deepLink.js",
  "App.js",
]);
const COINS_ONLY = [/\/coins\//, /\/referral\//, /\/economy\//];

let failed = 0;
for (const file of files) {
  const rel = path.relative(ROOT, file);
  const isDict = rel.startsWith(path.join("src", "i18n"));
  const lines = fs.readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    // Negated safety copy ("no buying, no top-up, no cash wallet") is
    // the required earned-only disclosure, not a payment surface.
    if (/no (buying|buy|purchase|top-up|cash wallet)/i.test(line)) return;
    for (const re of BANNED) {
      if (re.test(line)) {
        console.error(`FAIL ${rel}:${i + 1} matches ${re}: ${line.trim().slice(0, 160)}`);
        failed++;
        return;
      }
    }
    if (!isDict && !EARNED_COINS_FILES.has(rel)) {
      for (const re of COINS_ONLY) {
        if (re.test(line)) {
          console.error(`FAIL ${rel}:${i + 1} coins API outside earned-coins surface ${re}: ${line.trim().slice(0, 160)}`);
          failed++;
          return;
        }
      }
    }
    // No purchase/grant call from any earned-coins surface.
    if (EARNED_COINS_FILES.has(rel)
        && /api\.(post|put|patch)\([^)]*(purchase|topup|buy|grant|claim)/i.test(line)) {
      console.error(`FAIL ${rel}:${i + 1} buy/grant call: ${line.trim().slice(0, 160)}`);
      failed++;
    }
  });
}

// Deleted payment surfaces stay deleted; earned-coins surfaces exist.
for (const gone of [
  "src/screens/WalletScreen.js", "src/screens/FlightsScreen.js",
  "src/featureBoost.js", "src/coinsEconomy.js",
]) {
  if (fs.existsSync(path.join(ROOT, gone))) {
    console.error(`FAIL deleted S06 surface reappeared: ${gone}`);
    failed++;
  }
}
for (const present of [
  "src/screens/CoinsScreen.js", "src/earnedCoins.js",
  "src/components/EarnedCoinsUpgradeModal.js",
]) {
  if (!fs.existsSync(path.join(ROOT, present))) {
    console.error(`FAIL earned-coins surface missing: ${present}`);
    failed++;
  }
}

if (failed) process.exit(1);
console.log(`PASS S06 no-payments guard (earned-only coins): ${files.length} mobile files clean`);
