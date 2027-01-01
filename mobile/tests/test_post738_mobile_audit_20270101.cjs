// Post-#738 mobile parity audit (2027-01-01): web fixes from
// #736-#738 checked against Android+iOS (shared RN code) plus new
// defects found walking every screen statically. Pins:
//  - auctions/deals/my-listings/watchlist/hidden/offers/category
//    paging (rows past the first page were unreachable on mobile)
//  - deals server-side sort (discount/savings/price_asc)
//  - following load-more keyed off longest list, not the sum
//  - listing-detail per-listing state reset + load race + 404 text
//  - /post?category&sub&q / draft / edit / video prefill end-to-end
//    (notification router forwards, PostScreen applies)
//  - map subcategory filter + deep-link params (native + web)
//  - search external param adoption while mounted
//  - share failure feedback (compare + storefront)
// Run from repo root: node mobile/tests/test_post738_mobile_audit_20270101.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const has = (p, needle) => assert.ok(read(p).includes(needle), `${p} missing: ${needle}`);

// --- Auctions paging + country-scoped chip (isolation law) ---
has("mobile/src/screens/AuctionsScreen.js", 'params: { limit: 30, offset: items.length }');
has("mobile/src/screens/AuctionsScreen.js", 'testID="auctions-load-more"');
assert.ok(!read("mobile/src/screens/AuctionsScreen.js").includes("من جميع الدول"),
  "auctions are country-scoped, chip must not claim all countries");

// --- Deals sort + paging ---
const other = read("mobile/src/screens/OtherScreens.js");
has("mobile/src/screens/OtherScreens.js", 'params: { limit: 30, sort: sortBy, offset: items.length }');
has("mobile/src/screens/OtherScreens.js", 'testID="deals-sort"');
for (const k of ["discount", "savings", "price_asc"]) {
  assert.ok(other.includes(`"${k}"`), `deals sort ${k}`);
}
// --- My listings cursor + watchlist offset paging ---
has("mobile/src/screens/OtherScreens.js", '"/listings/me/mine", { params: { limit: 24, cursor: nextCursor');
has("mobile/src/screens/OtherScreens.js", '"/watches", { params: { limit: 50, offset: items.length } }');

// --- Hidden listings total/offset paging (was server-default 24) ---
has("mobile/src/screens/ParityScreens.js",
  '"/hidden-listings",\n                { params: { limit: 50, offset: items.length } }');

// --- Offers paging + honest load error (was silent empty) ---
const offers = read("mobile/src/screens/OffersScreen.js");
has("mobile/src/screens/OffersScreen.js", '"/offers/mine", { params: { limit: 50, offset: 0 } }');
has("mobile/src/screens/OffersScreen.js", 'testID="offers-load-more"');
has("mobile/src/screens/OffersScreen.js", 'testID="offers-load-error"');
assert.ok(!offers.includes("catch (_) { safeSet(setOffers, []); }"),
  "offers load failure must not render as zero offers");

// --- Category listings cursor paging + honest error ---
const more = read("mobile/src/screens/MoreScreens.js");
has("mobile/src/screens/MoreScreens.js", "listingPageState(data, { limit: LISTINGS_PAGE_LIMIT })");
has("mobile/src/screens/MoreScreens.js", "nextListingPageParams(");
assert.ok(!more.includes("limit: 30\n        }\n      });"),
  "category listings fixed first page must be gone");
// Following load-more: longest list, not sum of three totals.
has("mobile/src/screens/MoreScreens.js", "Math.max(countOf(totals0.categories)");

// --- Listing detail state reset / race / 404 ---
const detail = read("mobile/src/screens/ListingDetailScreen.js");
has("mobile/src/screens/ListingDetailScreen.js", "loadedIdRef.current === id");
has("mobile/src/screens/ListingDetailScreen.js", "setCommentText(\"\")");
has("mobile/src/screens/ListingDetailScreen.js", "setOfferVal(\"\")");
has("mobile/src/screens/ListingDetailScreen.js", "if (!alive) return;");
has("mobile/src/screens/ListingDetailScreen.js", "e?.response?.status === 404");
has("mobile/src/screens/ListingDetailScreen.js", 't("الإعلان غير موجود")');

// --- Post deep-link prefill end-to-end ---
const notif = read("mobile/src/notifications.js");
for (const k of ['params.get("category")', 'params.get("sub")',
  'params.get("q")', 'params.get("draft")', 'params.get("edit")',
  'params.get("video")']) {
  assert.ok(notif.includes(k), `notifications forwards ${k}`);
}
const post = read("mobile/src/screens/PostScreen.js");
has("mobile/src/screens/PostScreen.js", "idOf(routeParams.editId) || idOf(routeParams.edit)");
has("mobile/src/screens/PostScreen.js", "prefillCategory");
has("mobile/src/screens/PostScreen.js", "resumeDraftId");
has("mobile/src/screens/PostScreen.js", "applyDraft(draft)");

// --- Map subcategory + link params, native and web ---
for (const f of ["mobile/src/screens/MapScreen.native.js",
  "mobile/src/screens/MapScreen.web.js"]) {
  has(f, 'testID="map-subcategory-chips"');
  has(f, "linkSubcategoryId");
  has(f, "subcategoryId || categoryId");
}

// --- Search param adoption while mounted ---
has("mobile/src/screens/SearchScreen.js", "adoptedParamsRef");
has("mobile/src/screens/SearchScreen.js", "runSearch(nextQ, nextFilters)");

// --- Share failure feedback ---
has("mobile/src/components/ListingCompareMobile.js",
  't("تعذر المشاركة؛ انسخ الرابط يدوياً.")');
has("mobile/src/components/SellerS20PanelsMobile.js",
  't("تعذر المشاركة؛ انسخ الرابط يدوياً.")');

// --- expo-blur: declared + locked, optional-require fallback so an
// older binary without the native module still runs (new EAS build
// required for real blur; JS alone cannot add a native module). ---
const pkg = JSON.parse(read("mobile/package.json"));
assert.ok(pkg.dependencies["expo-blur"], "expo-blur dependency declared");
assert.ok(read("mobile/yarn.lock").includes("expo-blur@~15.0.8"),
  "expo-blur locked");
has("mobile/src/components/FloatingTabBar.js", 'require("expo-blur")');
has("mobile/src/components/FloatingTabBar.js", "hasNativeBlur");

console.log("PASS post738 mobile audit parity pins");
