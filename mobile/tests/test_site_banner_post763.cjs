// Post-763: mobile site banner refetches per browsing country and
// browseCountry classifies /site/banner public (country_code rides
// the request, so the banner is the browsed country's, cacheable)
// while account surfaces stay stripped. Web parity is pinned by
// frontend post763Audit + browseCountry tests.
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const banner = read("mobile/src/components/SiteBannerMobile.js");
assert.ok(banner.includes("useCountry"), "banner reads browsing country");
assert.ok(banner.includes("}, [country]);"), "banner refetches on country switch");

const web = read("frontend/src/lib/browseCountry.js");
const mob = read("mobile/src/browseCountry.js");
assert.strictEqual(mob, web, "browseCountry copies byte-identical");
assert.ok(mob.includes('"seo", "site"'), "site is a public browse prefix");
for (const head of ['"deal-stories"', '"real-estate"', '"trust-circle"']) {
  assert.ok(mob.includes(head), `${head} classified account`);
}
console.log("site banner post763: ok");

// Post-764: every server level renders as itself on mobile too.
const norm = read("mobile/src/siteBanner.js");
assert.ok(norm.includes('"danger", "error"'), "danger/error levels recognised");
assert.ok(banner.includes("palette.onDanger"), "danger colours used");
assert.ok(banner.includes("palette.onSuccess"), "success colours used");
console.log("site banner post764 levels: ok");
