// Demo/sample listing contract (2027-01-01, mobile half of
// docs/SAMPLE-SEED-STUDY-20270101-AR.md step 1): an is_demo=1
// listing carries the explicit «عيّنة للعرض — ليست للبيع» badge on
// the card (grid + wide) and the detail screen, and phone /
// offer / bid stay visible but disabled with explicit text —
// with handler-level guards so no resume/deep-link path can
// transact on a sample. Messaging a sample stays allowed
// (owner decision 2027-01-01). Real listings keep every path.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const MOBILE = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(MOBILE, rel), "utf8");

// --- predicate: only a server-stamped 1/true is a sample ---
const demoSrc = read("src/demoListing.js").replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports",
  demoSrc + "\nmodule.exports = { isDemoListing };")(mod, mod.exports);
const { isDemoListing } = mod.exports;

assert.strictEqual(isDemoListing({ is_demo: 1 }), true);
assert.strictEqual(isDemoListing({ is_demo: true }), true);
for (const v of [0, false, "1", "true", null, undefined, 2, -1, {}, []]) {
  assert.strictEqual(isDemoListing({ is_demo: v }), false, `is_demo=${String(v)}`);
}
assert.strictEqual(isDemoListing(null), false);
assert.strictEqual(isDemoListing(undefined), false);
assert.strictEqual(isDemoListing([{ is_demo: 1 }]), false);
assert.strictEqual(isDemoListing({}), false);
const evil = {};
Object.defineProperty(evil, "is_demo", { get() { throw new Error("boom"); } });
assert.strictEqual(isDemoListing(evil), false, "throwing getter must not crash");

// --- badge component: exact label, nothing for real listings ---
const badge = read("src/components/DemoListingBadgeMobile.js");
assert.ok(badge.includes('t("عيّنة للعرض — ليست للبيع")'), "exact badge label");
assert.ok(badge.includes("if (!isDemoListing(listing)) return null;"));
assert.ok(badge.includes("demo-badge-"), "badge testID");

// --- card: badge in BOTH layouts + explicit a11y label ---
const card = read("src/components/ListingCard.js");
assert.strictEqual(
  (card.match(/<DemoListingBadgeMobile listing=\{listing\} \/>/g) || []).length, 2,
  "grid and wide cards both badge a sample");
assert.ok(card.includes("const isDemo = isDemoListing(listing);"));
assert.ok(card.includes('t("عيّنة للعرض — ليست للبيع")'), "card a11y label carries the sample label");

// --- detail: banner + disabled-with-text + handler guards ---
const detail = read("src/screens/ListingDetailScreen.js");
assert.ok(detail.includes("const isDemo = isDemoListing(listing);"));
assert.ok(detail.includes('testID="listing-demo-banner"'), "detail banner");
assert.ok(detail.includes("<DemoListingBadgeMobile listing={listing} large />"));
assert.ok(detail.includes(
  't("هذا إعلان عيّنة للعرض فقط وليس للبيع، لذلك الهاتف والعروض والمزايدة غير متاحة.")'),
  "explicit banner text");
assert.ok(detail.includes('testID="listing-demo-post-cta"'), "free-post alternative CTA");
// phone: never shown/revealed for a sample, disabled button instead
assert.ok(detail.includes("const showPhone = !isDemo &&"), "showPhone off for sample");
assert.ok(detail.includes('if (isDemo) return ""; // sample: no phone to reveal'));
assert.ok(detail.includes('testID="mobile-show-number-demo-disabled"'));
assert.ok(detail.includes('testID="mobile-call-demo-disabled"'));
assert.ok(detail.includes('testID="listing-sticky-call-demo-disabled"'));
// contact/messaging: ALLOWED on a sample (owner 2027-01-01) —
// no disabled contact control, no handler refusal, sticky contact
// branch is not gated on isDemo.
assert.ok(!detail.includes("mobile-contact-demo-disabled"));
assert.ok(!detail.includes("listing-sticky-contact-demo-disabled"));
assert.ok(!detail.includes('t("التواصل غير متاح لإعلان العيّنة")'));
assert.ok(detail.includes('testID="mobile-contact-seller-btn"'));
assert.ok(!/const openChat = \(\) => \{[^}]*isDemo/.test(detail),
  "openChat must not refuse a sample");
assert.ok(detail.includes('t("الهاتف غير متاح لإعلان العيّنة")'));
// offer: disabled with text, submit + resume refuse
assert.ok(detail.includes('testID="mobile-make-offer-demo-disabled"'));
assert.ok(detail.includes('t("العرض غير متاح لإعلان العيّنة")'));
assert.ok(detail.includes("if (isDemo) { setOfferOpen(false); return; }"));
assert.ok(detail.includes("offer: () => { if (!isDemo) setOfferOpen(true); }"));
// bid: sticky disabled with text (panel contract below)
assert.ok(detail.includes('testID="listing-sticky-bid-demo-disabled"'));
assert.ok(detail.includes("{isDemo && isAuction ? ("), "sticky bid disabled only for sample auctions");
assert.ok(detail.includes('t("المزايدة غير متاحة لإعلان العيّنة")'));
// share carries the label too
assert.ok(detail.includes('isDemo ? `${t("عيّنة للعرض — ليست للبيع")}\\n`'));
// every demo-disabled control is really disabled, none has onPress
for (const id of ["mobile-call-demo-disabled",
  "mobile-show-number-demo-disabled", "mobile-make-offer-demo-disabled"]) {
  const at = detail.indexOf(`testID="${id}"`);
  assert.ok(at > 0, id);
  const open = detail.slice(Math.max(0, at - 400), at);
  assert.ok(open.includes("disabled"), `${id} must be disabled`);
  assert.ok(!open.includes("onPress"), `${id} must have no onPress`);
}
// real listings keep the enabled paths
for (const id of ["mobile-contact-seller-btn", "mobile-call-btn",
  "mobile-show-number-btn", "mobile-make-offer",
  "listing-sticky-contact-btn", "listing-sticky-bid-btn"]) {
  assert.ok(detail.includes(`testID="${id}"`) || detail.includes(`testID='${id}'`), id);
}

// --- auction panel: badge + disabled bid + handler guards ---
const auction = read("src/components/AuctionPanelMobile.js");
assert.ok(auction.includes("const isDemo = isDemoListing(listing);"));
assert.ok(auction.includes("<DemoListingBadgeMobile listing={listing} />"));
assert.ok(auction.includes('testID="auction-bid-demo-disabled"'));
assert.ok(auction.includes('t("المزايدة غير متاحة لإعلان العيّنة")'));
assert.ok(auction.includes("if (isDemo) return; // sample: no bids, ever"));
assert.ok(auction.includes("if (isDemo) return; // sample: no buy-now, ever"));
assert.ok(auction.includes('testID="auction-bid-submit"'), "real auction keeps bid form");

// --- freshness badge must also treat is_demo=1 as a sample ---
const sellerOps = read("src/sellerOps.js");
assert.ok(sellerOps.includes("isDemoListing(listing)"),
  "confirmedAvailableAt suppresses the badge for is_demo=1, not only true");

// --- translations: all six keys in all five dictionaries ---
const KEYS = [
  "عيّنة للعرض — ليست للبيع",
  "هذا إعلان عيّنة للعرض فقط وليس للبيع، لذلك الهاتف والعروض والمزايدة غير متاحة.",
  "الهاتف غير متاح لإعلان العيّنة",
  "العرض غير متاح لإعلان العيّنة",
  "المزايدة غير متاحة لإعلان العيّنة",
];
for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
  const dict = require(path.join(MOBILE, "src", "i18n", `${lang}.js`));
  for (const key of KEYS) {
    assert.ok(typeof dict[key] === "string" && dict[key].trim(),
      `${lang} missing: ${key}`);
    assert.notStrictEqual(dict[key], key, `${lang} untranslated: ${key}`);
  }
}

console.log("PASS demo listing badge: predicate, card x2, detail banner + " +
  "phone/offer/bid disabled-with-text + guards, messaging allowed, " +
  "auction panel, 5 keys x 5 dictionaries");
