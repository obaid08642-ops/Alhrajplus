// Privacy/policies slice (2027-01-01), mobile parity: settings,
// profile, register and my-data privacy entries all open the complete
// StaticPage (full server text, ar+en), never a truncated summary;
// load failure is honest with a retry; delete/export journeys intact.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const more = read("src/screens/MoreScreens.js");
const profile = read("src/screens/ProfileScreen.js");
const auth = read("src/screens/AuthScreens.js");
const myData = read("src/components/MyTrustDataPanelMobile.js");
const account = read("src/screens/AccountSettingsScreen.js");
const app = read("App.js");

// Settings rows for every legal slug, each with a testID.
for (const slug of ["terms", "privacy", "refunds", "safety"]) {
  assert.ok(more.includes(`key: "${slug}"`), `settings row ${slug}`);
  assert.ok(more.includes(`testID="mobile-${slug}-settings"`),
    `settings testID ${slug}`);
}
// Profile rows incl. the free/no-payment policy (web parity).
for (const slug of ["terms", "privacy", "refunds", "safety", "about"]) {
  assert.ok(profile.includes(`slug: "${slug}"`), `profile row ${slug}`);
}
assert.ok(profile.includes('testID="profile-refunds"'), "profile refunds testID");

// Register legal links (were missing entirely on mobile).
assert.ok(auth.includes('testID="register-terms-link"'), "register terms link");
assert.ok(auth.includes('testID="register-privacy-link"'), "register privacy link");
assert.ok(auth.includes('go("StaticPage", { slug: "terms" })'), "register terms nav");
assert.ok(auth.includes('go("StaticPage", { slug: "privacy" })'), "register privacy nav");

// My-data privacy row links to the full policy (web twin does).
assert.ok(myData.includes('testID="my-data-privacy-link"'), "my-data privacy link");
assert.ok(myData.includes('"StaticPage", { slug: "privacy" }'), "my-data privacy nav");

// StaticPageScreen fetches the complete text for ALL slugs (no
// refunds pin), in the UI language, with honest failure + retry.
assert.ok(!more.includes('slug === "refunds"'), "no refunds summary pin");
assert.ok(more.includes("`/static-pages/${encId(slug)}`"), "static-pages fetch");
assert.ok(more.includes('lang === "en" ? "en" : "ar"'), "language param");
assert.ok(more.includes('testID="static-page-retry"'), "retry on failure");
assert.ok(more.includes('testID="static-page-load-failed"'), "honest failure state");
assert.ok(more.includes("selectable"), "policy text selectable");

// Header title exists for every slug (clear back + title in stack).
for (const slug of ["terms", "privacy", "refunds", "safety", "about", "contact"]) {
  assert.ok(app.includes(`${slug}: "`), `header title ${slug}`);
}

// Delete-account + export journeys: confirm, cancel, messages.
assert.ok(account.includes('testID="account-export"'), "export button");
assert.ok(account.includes('"/auth/me/export"'), "export endpoint");
assert.ok(account.includes('testID="account-delete"'), "delete button");
assert.ok(account.includes('"/auth/request-account-deletion"'), "delete endpoint");
assert.ok(account.includes('testID="account-deletion-cancel"'), "cancel deletion");
assert.ok(account.includes('"/auth/me/cancel-deletion"'), "cancel endpoint");
assert.ok(more.includes('testID="mobile-delete-account"'), "settings delete entry");

console.log("privacy-policies mobile contract OK");
