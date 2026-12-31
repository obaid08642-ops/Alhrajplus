// Journey/UI gaps (mobile contracts): deal-confirm resume,
// in-store search + facets, unlink re-auth, register OTP
// auto-submit, AI human escalation, compact country picker.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// guestGate logic exercised for real (ESM exports stripped).
const gateSrc = read("src/guestGate.js")
  .replace(/export const /g, "const ")
  .replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", "require",
  gateSrc + "\nmodule.exports = { createPendingAction,"
  + " pendingActionRoute, buildReturnTo, parsePendingAction };")(
  mod, mod.exports, require);
const { createPendingAction, pendingActionRoute, buildReturnTo,
  parsePendingAction } = mod.exports;

const pending = createPendingAction("deal_confirm",
  { listingId: "l1", sellerId: "s1" }, 1000);
assert.ok(pending, "deal_confirm pending");
const route = pendingActionRoute(
  parsePendingAction(JSON.stringify(pending)), { id: "u1" }, 2000);
assert.strictEqual(route.name, "ListingDetail");
assert.strictEqual(route.params.resume, "deal_confirm");
assert.strictEqual(buildReturnTo("deal_confirm", { listingId: "l1" }),
  "/listing/l1?resume=deal_confirm");

const detail = read("src/screens/ListingDetailScreen.js");
assert.ok(detail.includes('gateGuest("deal_confirm")'), "gate deal");
assert.ok(detail.includes('resumeIntent === "deal_confirm"'), "resume deal");
const bits = read("src/components/AdjacentBitsMobile.js");
assert.ok(bits.includes("autoOpen = safeGet(p, \"autoOpen\") === true"),
  "deal autoOpen prop");

const seller = read("src/screens/SellerProfile.js");
assert.ok(seller.includes('testID="seller-store-search-input"'), "store q");
assert.ok(seller.includes('testID="seller-store-facets"'), "store facets");
assert.ok(seller.includes("params.category_id=categoryId"), "facet param");
assert.ok(seller.includes("moreParams.category_id=facetCategory"),
  "loadMore keeps facet");

const settings = read("src/screens/AccountSettingsScreen.js");
assert.ok(settings.includes('testID="unlink-reauth-panel"'), "reauth panel");
assert.ok(settings.includes('"reauth_required"'), "reauth contract");
assert.ok(settings.includes("body.current_password = reauthPw"),
  "reauth password proof");
assert.ok(settings.includes("body.code = reauthCode.trim()"),
  "reauth otp proof");
assert.ok(settings.includes("body.mfa_code = reauthMfa.trim()"),
  "reauth mfa proof");

const auth = read("src/screens/AuthScreens.js");
assert.ok(auth.includes("registerOtpAutoRef"), "register otp auto");
assert.ok(auth.includes('testID="register-country-summary"'),
  "compact country summary");
assert.ok(auth.includes('testID="register-country-change"'),
  "compact country change");
assert.ok(auth.includes("setCountryOpen(false)"), "country collapses");

const ai = read("src/screens/AIAssistantScreen.js");
assert.ok(ai.includes('testID="ai-support-link"'), "ai human link");
assert.ok(ai.includes("prefillMessage:transcript"), "ai transcript prefill");
const flow = read("src/screens/WorkflowScreens.js");
assert.ok(flow.includes("prefillMessage"), "support prefill");
assert.ok(flow.includes('route={safeGet(p, "route")}'),
  "support route passed");

for (const lang of ["en", "fr", "bn", "hi", "ur"]) {
  const dict = read(`src/i18n/${lang}.js`);
  assert.ok(dict.includes('"ابحث في إعلانات هذا البائع"'), `${lang} store q`);
  assert.ok(dict.includes('"مسح البحث"'), `${lang} clear search`);
}

console.log("journeys ui 20261231: ok");
