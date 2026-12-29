// Node checks for the parity slice (no RN runtime): country-prefixed
// deep links, Android intent-filter sections, global offline banner
// mount, and guest returnTo wiring.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

// --- deepLink.js behaviour ---
const src = read("src/deepLink.js")
  .replace(/export const /g, "const ")
  .replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", "require",
  src + "\nmodule.exports = { parseDeepLink, stripCountryPrefix, DEEP_LINK_SECTIONS };")(
  mod, mod.exports, require);
const { parseDeepLink, stripCountryPrefix } = mod.exports;
const hosts = ["www.shaary.net"];

// Country-prefixed public/account sections strip + carry country.
assert.deepStrictEqual(stripCountryPrefix("eg/deals"), { path: "deals", country: "EG" });
assert.deepStrictEqual(stripCountryPrefix("/sa/post"), { path: "post", country: "SA" });
assert.deepStrictEqual(stripCountryPrefix("eg/login"), { path: "login", country: "EG" });
assert.deepStrictEqual(stripCountryPrefix("kw/seller/abc"), { path: "seller/abc", country: "KW" });
// Country root opens home under that country.
assert.deepStrictEqual(stripCountryPrefix("eg"), { path: "", country: "EG" });
assert.deepStrictEqual(stripCountryPrefix("/sa/"), { path: "", country: "SA" });
// Unsupported country / unknown section never strip.
assert.deepStrictEqual(stripCountryPrefix("fr/deals"), { path: "fr/deals", country: null });
assert.deepStrictEqual(stripCountryPrefix("eg/nope"), { path: "eg/nope", country: null });
assert.deepStrictEqual(stripCountryPrefix("deals"), { path: "deals", country: null });
// Conflict / unsupported rejection now covers every section.
assert.strictEqual(parseDeepLink("https://www.shaary.net/eg/deals?country=SA", hosts).reason, "country_conflict");
assert.strictEqual(parseDeepLink("https://www.shaary.net/fr/deals", hosts).reason, "country_unsupported");
assert.strictEqual(parseDeepLink("https://www.shaary.net/eg/post?cc=AE", hosts).reason, "country_conflict");
// Pre-existing owned routes unchanged.
assert.strictEqual(parseDeepLink("https://www.shaary.net/eg/listing/abc", hosts).screen, "ListingDetail");
assert.strictEqual(parseDeepLink("shaary://eg/category/cars", hosts).screen, "CategoryListings");

// --- Android intent filters claim the exact public sections ---
const deeplinks = require(path.join(root, "app.config.deeplinks.js"));
const filters = deeplinks.intentFilters({});
const prefixes = filters.flatMap((f) => (f.data || []).map((d) => d.pathPrefix));
for (const p of ["/deals", "/eg/deals", "/auctions", "/guides", "/search",
  "/verify-email", "/eg/listing/", "/listing/",
  // Market-report links (bare + country) open the app, matching the
  // iOS AASA public set; deepLink.js parses them to MarketReport.
  "/market/", "/eg/market/", "/model/", "/eg/model/", "/jobs/", "/sa/jobs/"]) {
  assert.ok(prefixes.includes(p), "missing intent prefix " + p);
}
// Account/auth pages are not claimed as App Links.
for (const p of ["/login", "/post", "/wallet", "/notifications", "/chat"]) {
  assert.ok(!prefixes.includes(p), "must not claim " + p);
}

// --- Offline banner is mounted globally, not only in admin summary ---
const app = read("App.js");
assert.ok(app.includes('import OfflineBanner from "./src/components/OfflineBanner"'));
assert.ok(app.includes("<OfflineBanner />"));

// --- Guest returnTo: allowlist + callers ---
const auth = read("src/screens/AuthScreens.js");
assert.ok(auth.includes("RETURN_TO_SCREENS"));
for (const name of ['"Offers"', '"Trust"', '"BuyRequests"', '"Favorites"',
  '"SellerDashboard"', '"Notifications"', '"ListingDetail"', '"Wallet"']) {
  assert.ok(auth.includes(name), "allowlist missing " + name);
}
// Auth/admin screens are never resumable.
assert.ok(!/RETURN_TO_SCREENS = \[[^\]]*"(Login|Register|Admin)"/.test(auth));
const offers = read("src/screens/OffersScreen.js");
assert.ok(offers.includes('navigate("Login", { returnTo: "Offers" })'));
const listing = read("src/screens/ListingDetailScreen.js");
assert.ok(!listing.includes('goNav(navigation, "Login")'),
  "ListingDetail guest gates must carry returnTo");
const home = read("src/screens/HomeScreen.js");
// Create-account CTA opens Register, not Login.
assert.ok(home.includes('navigateOf(nav, "Register")'));

console.log("ALL PASS parity guest/offline/deeplink");
