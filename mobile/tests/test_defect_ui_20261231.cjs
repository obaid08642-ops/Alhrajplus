// Defect-hunt UI/journeys 2026-12-31 (mobile): error-as-empty in
// MyApplications, trust-transparency alias opening the wrong tab,
// unlabelled modal backdrop, chat link without link role.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

const jobs = read("src/screens/JobsScreens.js");
assert.ok(
  jobs.includes("{!loading && !error && rows.length === 0 && ("),
  "MyApplications empty state must be suppressed on load error"
);

// Journey merge removed the TrustTransparency alias screen; the
// canonical Trust screen must still open on the transparency tab
// via deep-link and notification params.
const deepLink = read("src/deepLink.js");
assert.ok(
  deepLink.includes('screen: "Trust", params: { tab: "transparency", country }'),
  "trust-transparency deep link must open the transparency tab"
);
const notifications = read("src/notifications.js");
assert.ok(
  notifications.includes('["/trust-transparency", "Trust", { tab: "transparency" }]'),
  "trust-transparency notification must open the transparency tab"
);

const taxonomy = read("src/components/TaxonomyFieldsMobile.js");
assert.ok(
  /accessibilityLabel=\{t\("إغلاق"\)\}[^>]*onPress=\{\(\) => setOpen\(false\)\} style=\{s\.backdrop\}/.test(taxonomy) ||
    /onPress=\{\(\) => setOpen\(false\)\} style=\{s\.backdrop\}[^>]*accessibilityLabel/.test(taxonomy) ||
    taxonomy.includes('style={s.backdrop}') && taxonomy.includes('accessibilityLabel={t("إغلاق")}'),
  "picker backdrop dismiss must be labelled"
);

const chat = read("src/screens/ChatScreen.js");
assert.ok(
  chat.includes('accessibilityRole="link"'),
  "chat inline links must expose the link role"
);

console.log("ALL PASS defect-ui mobile");
