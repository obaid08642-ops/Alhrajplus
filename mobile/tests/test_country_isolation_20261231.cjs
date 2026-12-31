// Country isolation contract (mobile): one browse-country mechanism
// mirrored byte-for-byte with web, deep-link country application,
// account-country sync/chat identity, residue + logout purge.
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const root = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

// 1) browseCountry mirrored byte-for-byte web <-> mobile.
assert.strictEqual(
  read("mobile/src/browseCountry.js"),
  read("frontend/src/lib/browseCountry.js"),
  "browseCountry copies must be identical",
);
// 2) Both interceptors route through it; neither attaches raw.
for (const p of ["mobile/src/api.js", "frontend/src/lib/api.js"]) {
  const src = read(p);
  assert.match(src, /applyBrowseCountry\(config, cc\)/, p);
  assert.doesNotMatch(src, /setParam\(config, "country_code", cc\)/, p);
}
// 3) Deep-link country: public sections apply (link source), account
//    sections never move browsing.
const app = read("mobile/App.js");
assert.match(app, /isPublicLinkScreen\(parsed\.screen\)/);
assert.match(app, /isPublicLinkSection\(String\(stripped\)/);
assert.match(app, /setBrowseCountry\(parsed\.country, \{ source: "link" \}\)/);
const deep = read("mobile/src/deepLink.js");
for (const accountSection of ["chat", "notifications", "favorites", "profile", "post"]) {
  const pub = deep.match(/PUBLIC_LINK_SECTIONS = \[([\s\S]*?)\]/)[1];
  assert.ok(!pub.includes(`"${accountSection}"`), `${accountSection} must not be public-link`);
}
// 4) Sync + chat queue identity is the account country, not browsing.
assert.match(app, /const cc = \(user && user\.country_code\) \|\| null;/);
assert.doesNotMatch(app, /const cc = country \|\|/);
const chat = read("mobile/src/screens/ChatScreen.js");
assert.match(chat, /queueStorageKey\(user\?\.country_code, convoId, user\?\.id\)/);
assert.doesNotMatch(chat, /countryCode: country \|\| user\?\.country_code/);
// 5) Residue purge covers compare; logout purge covers compare/admin.
assert.match(read("mobile/src/CountryContext.js"), /recommend\|compare/);
assert.match(read("frontend/src/contexts/CountryContext.js"), /recommend\|compare/);
for (const p of ["mobile/src/syncEngine.js", "frontend/src/lib/syncEngine.js"]) {
  const src = read(p);
  assert.match(src, /"shaary_compare_ids", "hp_admin_"/, p);
  assert.match(src, /e\.country === cacheCountry/, p);
}
// 6) Link source never becomes a manual pin (both contexts).
for (const p of ["mobile/src/CountryContext.js", "frontend/src/contexts/CountryContext.js"]) {
  assert.match(read(p), /opts\.source === "link" \? "link" : "explicit"/, p);
  assert.match(read(p), /"link"[\s\S]{0,400}persistCountry\(stored, "stored"\)|persistCountry\(normalizedStored, "stored"\)/, p);
}
console.log("country isolation contract PASS");
