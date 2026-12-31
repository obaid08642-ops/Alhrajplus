// Journey merge (2026-12-31): alias route names that pointed at the
// exact same component as a canonical screen were removed from the
// navigator (68 -> 59 stack routes). Every URL that used an alias
// must still land on the canonical screen with identical params, and
// no in-app navigation may target a removed name.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const app = fs.readFileSync(path.join(ROOT, "App.js"), "utf8");
const stack = [...app.matchAll(/<Stack\.Screen name="([^"]+)"/g)].map((m) => m[1]);
const tabs = [...app.matchAll(/<Tab\.Screen\s+name="([^"]+)"/g)].map((m) => m[1]);
assert.strictEqual(stack.length, 59, `stack routes ${stack.length}`);
assert.strictEqual(new Set(stack).size, stack.length, "duplicate stack route names");
assert.deepStrictEqual(tabs.sort(), ["ChatTab", "HomeTab", "ProfileTab", "ReelsTab"]);

const REMOVED = ["CitySearch", "CityCategory", "Storefront", "TrustTransparency",
  "Terms", "Privacy", "About", "Contact", "Safety"];
for (const name of REMOVED) {
  assert.ok(!stack.includes(name), `${name} still registered`);
  assert.ok(!new RegExp(`^\\s+${name}:`, "m").test(app), `${name} still in linking config`);
}
for (const name of ["Search", "CategoryListings", "SellerProfile", "Trust", "StaticPage"]) {
  assert.ok(stack.includes(name), `${name} canonical screen missing`);
}

// No src navigation targets a removed alias (comments and the legacy
// returnTo normalisation in AuthScreens are the only allowed mentions).
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (/\.js$/.test(e.name)) out.push(full);
  }
  return out;
}
for (const file of walk(path.join(ROOT, "src"))) {
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (line.trim().startsWith("//")) continue;
    for (const name of REMOVED) {
      if (line.includes(`"${name}"`) && /(go\(|goNav|navigate|safeNavigate|returnTo)/.test(line)
          && !line.includes('=== "TrustTransparency"')) {
        assert.fail(`${path.relative(ROOT, file)} navigates to removed ${name}: ${line.trim()}`);
      }
    }
  }
}

// Deep-link canonicalisation: same params the alias screens received.
const src = fs.readFileSync(path.join(ROOT, "src/deepLink.js"), "utf8")
  .replace(/export const /g, "const ").replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", "require",
  src + "\nmodule.exports = { parseDeepLink, stripCountryPrefix };")(mod, mod.exports, require);
const { parseDeepLink } = mod.exports;
const hosts = ["example.com"];
const cases = [
  ["https://example.com/city/sa-ruh", "Search", { slug: "sa-ruh", country: null }],
  ["https://example.com/sa/city/sa-ruh/cars", "CategoryListings",
    { slug: "sa-ruh", categoryKey: "cars", country: "SA" }],
  ["https://example.com/store/my-shop", "SellerProfile", { storeSlug: "my-shop", country: null }],
  ["https://example.com/eg/store/my-shop", "SellerProfile", { storeSlug: "my-shop", country: "EG" }],
  ["https://example.com/trust-transparency", "Trust", { tab: "transparency", country: null }],
  ["shaary://terms", "StaticPage", { slug: "terms", country: null }],
  ["https://example.com/sa/privacy", "StaticPage", { slug: "privacy", country: "SA" }],
  ["https://example.com/about", "StaticPage", { slug: "about", country: null }],
  ["https://example.com/contact", "StaticPage", { slug: "contact", country: null }],
  ["https://example.com/safety", "StaticPage", { slug: "safety", country: null }],
];
for (const [url, screen, params] of cases) {
  const got = parseDeepLink(url, hosts);
  assert.strictEqual(got.ok, true, url + " " + JSON.stringify(got));
  assert.strictEqual(got.screen, screen, url);
  assert.deepStrictEqual(got.params, params, url);
  assert.ok(stack.includes(got.screen), `${got.screen} not registered`);
}
// Country conflict on a canonicalised path is still rejected.
assert.strictEqual(parseDeepLink("https://example.com/sa/terms?country_code=EG", hosts).ok, false);
assert.strictEqual(parseDeepLink("https://example.com/xx/store/my-shop", hosts).ok, false);

// Profile account menu is grouped, rows unchanged (testIDs preserved).
const profile = fs.readFileSync(path.join(ROOT, "src/screens/ProfileScreen.js"), "utf8");
for (const id of ["profile-menu-section-activity", "profile-menu-section-account",
  "profile-menu-section-help", "menu-coins", "menu-seller-dashboard", "profile-support"]) {
  assert.ok(profile.includes(id), `ProfileScreen missing ${id}`);
}
console.log("ALL PASS journey route merge: 59 stack + 4 tabs, 9 aliases canonicalised");
