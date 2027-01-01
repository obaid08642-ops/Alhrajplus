// Deep-link parsing for every URL format that can reach the app:
//   https://{own-host}/{cc}/listing/{slug}   canonical SEO/share form
//   https://{own-host}/listing/{slug}        legacy bare form
//   shaary://listing/{slug}               custom scheme
//   shaary://{cc}/listing/{slug}          custom scheme + country
//   ... same for category/{key} and city/{slug}[/{categoryKey}]
//   model/{category}/{brand}/{model}         web IntentLanding make-model
//   city/{slug}/model/{category}/{brand}/{model}  city-make-model
//   jobs/{sector}                            web IntentLanding jobs-segment
//   city/{slug}/jobs/{sector}                jobs-city (sector = subcategory)
//   (the four intent kinds route to CategoryListings, which forwards
//   subcategory / cf[brand] / cf[model] to /listings exactly like the
//   web IntentLandingPage listingParams; country rules unchanged)
//   verify-email?token=...  (web VerifyEmailPage twin; token validated
//     here and again in the screen, never logged or forwarded elsewhere)
//   market/city/{city}/{category}            city-category report
//   market/{category}/{brand}/{model}        model-country report
//   city/{city}/market/{category}/{brand}/{model}  model-city report
//     (the three web MarketReportPage routes; country prefix/query
//     rules above apply unchanged, so a report link can never silently
//     open under a different country than the one it names)
// Country rules mirror the backend: an explicit supported {cc} prefix is
// authoritative; ?country=/country_code=/cc= must agree with it or the
// link is REJECTED (never silently opened in the wrong country); an
// unsupported two-letter prefix is rejected, not guessed. Foreign hosts
// are rejected. When the app is not installed none of this runs: the
// https URL is the canonical web listing page (web fallback).
export const SUPPORTED_COUNTRIES = ["SA", "AE", "KW", "QA", "BH", "OM", "EG"];

// First path segments the app's linking config (mobile/App.js) owns.
// A supported {cc} prefix may precede any of them (web canonical
// /{cc}/deals, /{cc}/post, /{cc}/login, /{cc}/register, ...): the
// prefix is stripped for React Navigation and carried as the country
// param, with the same conflict/unsupported rejection as listing
// links. Before this list only listing|category|city|seller|company
// survived a country prefix; /eg/deals etc. opened nothing.
export const DEEP_LINK_SECTIONS = [
  "listing", "category", "city", "verify-email", "market", "model", "jobs",
  "seller", "store", "company", "deals", "post", "login", "register",
  "forgot-password", "reset-password", "search", "map",
  "notifications", "auctions", "reels", "chat", "chat-thread",
  "profile", "categories", "guides", "compare", "trust",
  "trust-transparency", "terms", "privacy", "about", "contact",
  "safety", "refunds", "favorites", "watchlist", "my-listings", "seller-dashboard",
  "my-reports", "viewings", "adjacent", "seller-tools", "hidden-listings",
  "verify-seller", "offers", "buy-requests", "support", "my-cars",
  "my-applications", "car-report", "market-report", "settings",
  "price-alerts", "saved-searches", "following", "phone-verification", "coins",
  "calls", "ai", "page", "deal-receipt",
  // App.js linking screens that were missing here, so a
  // country-prefixed form (shaary://eg/free, /eg/entities) failed
  // stripCountryPrefix and opened nothing; plus the web redirect
  // twins /referral + /wallet -> Coins and the emailed account
  // deletion links (token consumed only on explicit press in-app).
  "free", "entities", "entity", "buying-agent", "ban-appeal",
  "referral", "wallet", "cancel-deletion", "delete-account", "collections",
  // Post-746 audit: web /answer/{kind}/{city}/{category}, /download
  // and /flights (web redirect to home) opened nothing in-app.
  "answer", "download", "flights",
];

const REF_RE = /^[^\s/?#<>"'`:\\]{1,128}$/;
const refOk = (v) => REF_RE.test(v) && !v.includes("..");

export function parseDeepLink(rawUrl, ownHosts = []) {
  if (typeof rawUrl !== "string" || !rawUrl || rawUrl.length > 2048) {
    return { ok: false, reason: "invalid_url" };
  }
  let url;
  try { url = new URL(rawUrl); } catch { return { ok: false, reason: "invalid_url" }; }
  const isScheme = url.protocol === "shaary:";
  if (!isScheme && url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, reason: "unsupported_scheme" };
  }
  if (!isScheme && !ownHosts.includes(url.hostname.toLowerCase())) {
    return { ok: false, reason: "foreign_host" };
  }
  // Custom scheme puts the first segment in the host slot:
  // shaary://listing/x -> host "listing", path "/x".
  const segments = (isScheme ? [url.hostname, ...url.pathname.split("/")] : url.pathname.split("/"))
    .filter(Boolean)
    .map((s) => { try { return decodeURIComponent(s); } catch { return null; } });
  if (segments.some((s) => s === null)) return { ok: false, reason: "bad_encoding" };

  let country = null;
  if (segments.length >= 2 && /^[a-z]{2}$/i.test(segments[0]) &&
      DEEP_LINK_SECTIONS.includes(segments[1])) {
    const cc = segments[0].toUpperCase();
    if (!SUPPORTED_COUNTRIES.includes(cc)) return { ok: false, reason: "country_unsupported" };
    country = cc;
    segments.shift();
  }
  const queryCountries = ["country", "country_code", "cc"]
    .flatMap((n) => url.searchParams.getAll(n))
    .map((v) => v.toUpperCase());
  if (queryCountries.some((v) => !/^[A-Z]{2}$/.test(v))) {
    return { ok: false, reason: "country_invalid" };
  }
  if (new Set(queryCountries).size > 1) return { ok: false, reason: "country_conflict" };
  if (queryCountries.length) {
    if (!SUPPORTED_COUNTRIES.includes(queryCountries[0])) {
      return { ok: false, reason: "country_unsupported" };
    }
    if (country && country !== queryCountries[0]) {
      return { ok: false, reason: "country_conflict" };
    }
    country = queryCountries[0];
  }

  const [kind, a, b, c, d, e] = segments;
  if (kind === "verify-email" && segments.length === 1) {
    const tokens = url.searchParams.getAll("token");
    const token = tokens.length === 1 ? tokens[0].trim() : "";
    if (!token || token.length > 4096 ||
        /[\s\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/.test(token)) {
      return { ok: false, reason: "token_invalid" };
    }
    return { ok: true, screen: "VerifyEmail", params: { token, country }, country };
  }
  const slug = (v) => (refOk(v) ? v.toLowerCase() : null);
  if (kind === "market" && segments.length === 4 && a === "city" && slug(b) && slug(c)) {
    return { ok: true, screen: "MarketReport", country,
      params: { type: "city-category", cityId: slug(b), category: slug(c), country } };
  }
  if (kind === "market" && segments.length === 4 && a !== "city" && slug(a) && slug(b) && slug(c)) {
    return { ok: true, screen: "MarketReport", country,
      params: { type: "model-country", category: slug(a), brand: slug(b), model: slug(c), country } };
  }
  if (kind === "city" && segments.length === 6 && b === "market" &&
      slug(a) && slug(c) && slug(d) && slug(e)) {
    return { ok: true, screen: "MarketReport", country,
      params: { type: "model-city", cityId: slug(a), category: slug(c), brand: slug(d), model: slug(e), country } };
  }
  if (kind === "model" && segments.length === 4 && slug(a) && slug(b) && slug(c)) {
    return { ok: true, screen: "CategoryListings", country,
      params: { categoryKey: slug(a), brand: slug(b), model: slug(c),
        intentKind: "make-model", country } };
  }
  if (kind === "jobs" && segments.length === 2 && slug(a)) {
    return { ok: true, screen: "CategoryListings", country,
      params: { categoryKey: "jobs", subcategory: slug(a), sector: slug(a),
        intentKind: "jobs-segment", country } };
  }
  if (kind === "city" && segments.length === 6 && b === "model" &&
      refOk(a) && slug(c) && slug(d) && slug(e)) {
    return { ok: true, screen: "CategoryListings", country,
      params: { slug: a, categoryKey: slug(c), brand: slug(d), model: slug(e),
        intentKind: "city-make-model", country } };
  }
  if (kind === "city" && segments.length === 4 && b === "jobs" &&
      refOk(a) && slug(c)) {
    return { ok: true, screen: "CategoryListings", country,
      params: { slug: a, categoryKey: "jobs", subcategory: slug(c),
        sector: slug(c), intentKind: "jobs-city", country } };
  }
  if (kind === "compare" && segments.length === 1) {
    const rawIds = url.searchParams.getAll("ids");
    const ids = rawIds.join(",").split(",").map((v) => v.trim())
      .filter((v) => refOk(v)).slice(0, 4);
    return { ok: true, screen: "Compare", country,
      params: { ...(ids.length ? { ids: ids.join(",") } : {}), country } };
  }
  if (kind === "buy-requests" && segments.length === 1) {
    const request = url.searchParams.get("request") || "";
    return { ok: true, screen: "BuyRequests", country,
      params: { ...(refOk(request) ? { request } : {}), country } };
  }
  // shaary://chat/{convoId} (legacy backend/notification form):
  // open that exact thread. Bare chat (tab) stays with the linking
  // config's ChatTab matcher.
  if (kind === "chat" && segments.length === 2 && refOk(a)) {
    const callId = url.searchParams.get("call_id") || "";
    const to = url.searchParams.get("to") || "";
    return { ok: true, screen: "Chat", country,
      params: { convo: a, country,
        ...(refOk(to) ? { to } : {}),
        ...(refOk(callId) ? { call_id: callId } : {}),
        ...(url.searchParams.get("video") === "1" ? { video: true } : {}) } };
  }
  // shaary://deal-receipt/{id}?code={code} (QR payload): deal-tools
  // tab with receipt + code prefilled; confirming stays manual.
  if (kind === "deal-receipt" && segments.length === 2 && refOk(a)) {
    const code = url.searchParams.get("code") || "";
    return { ok: true, screen: "Adjacent", country,
      params: { tab: "dealtools", dealReceiptId: a, country,
        ...(refOk(code) ? { dealReceiptCode: code } : {}) } };
  }
  if (kind === "answer" && segments.length === 4
      && (a === "cheapest" || a === "best") && slug(b) && slug(c)) {
    // Web AnswerPage (cheapest/best {category} in {city}): the app
    // twin is the city+category listing list with the same ranking
    // intent (cheapest = price_asc, best = popular), country rules
    // unchanged. Unknown kinds are rejected, never guessed.
    return { ok: true, screen: "CategoryListings", country,
      params: { slug: slug(b), categoryKey: slug(c),
        sort: a === "cheapest" ? "price_asc" : "popular",
        intentKind: `answer-${a}`, country } };
  }
  if ((kind === "download" || kind === "flights") && segments.length === 1) {
    // Already inside the app: /download's purpose is fulfilled and
    // web /flights redirects home; both land on the home tabs under
    // the named country instead of opening nothing.
    return { ok: true, screen: "Main", params: { country }, country };
  }
  if ((kind === "referral" || kind === "wallet") && segments.length === 1) {
    // Web twins redirect both to /coins (earned-only coins; the
    // wallet name is a legacy redirect, never a payment surface).
    return { ok: true, screen: "Coins", params: { country }, country };
  }
  if ((kind === "cancel-deletion" || kind === "delete-account")
      && segments.length === 1) {
    const tokens = url.searchParams.getAll("token");
    const token = tokens.length === 1 ? tokens[0].trim() : "";
    if (token.length < 16 || token.length > 256
        || /[\s\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/.test(token)) {
      return { ok: false, reason: "token_invalid" };
    }
    return { ok: true, screen: "AccountSettings", country,
      params: { deletionMode: kind === "cancel-deletion" ? "cancel" : "confirm-delete",
        deletionToken: token, country } };
  }
  if (kind === "collections" && segments.length === 2 && refOk(a)) {
    // Shared-collection invite (/collections/{id}?invite={token},
    // minted by POST /collections/{id}/invite): land on SellerTools
    // where joining stays an explicit press with the token; the
    // token is never auto-consumed by opening the link.
    const invites = url.searchParams.getAll("invite");
    const invite = invites.length === 1 ? invites[0].trim() : "";
    const inviteOk = invite.length >= 16 && invite.length <= 128
      && !/[\s\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/.test(invite);
    return { ok: true, screen: "SellerTools", country,
      params: { collectionId: a, country,
        ...(inviteOk ? { collectionInvite: invite } : {}) } };
  }
  if (kind === "listing" && segments.length === 2 && refOk(a)) {
    return { ok: true, screen: "ListingDetail", params: { id: a, country }, country };
  }
  if (kind === "category" && segments.length === 2 && refOk(a)) {
    return { ok: true, screen: "CategoryListings", params: { categoryKey: a, country }, country };
  }
  // Journey merge (2026-12-31): alias route names CitySearch /
  // CityCategory / Storefront / TrustTransparency / Terms / Privacy /
  // About / Contact / Safety were removed from the navigator; every
  // URL below lands on the one canonical screen with the same params
  // the alias used to receive (Search reads slug, CategoryListings
  // reads slug+categoryKey, SellerProfile reads storeSlug,
  // StaticPage reads slug).
  if (kind === "city" && segments.length === 2 && refOk(a)) {
    return { ok: true, screen: "Search", params: { slug: a, country }, country };
  }
  if (kind === "city" && segments.length === 3 && refOk(a) && refOk(b)) {
    return { ok: true, screen: "CategoryListings", params: { slug: a, categoryKey: b, country }, country };
  }
  if (kind === "store" && segments.length === 2 && refOk(a)) {
    return { ok: true, screen: "SellerProfile", params: { storeSlug: a, country }, country };
  }
  if (kind === "trust-transparency" && segments.length === 1) {
    return { ok: true, screen: "Trust", params: { tab: "transparency", country }, country };
  }
  if (["terms", "privacy", "about", "contact", "safety", "refunds"].includes(kind) && segments.length === 1) {
    return { ok: true, screen: "StaticPage", params: { slug: kind, country }, country };
  }
  return { ok: false, reason: "unknown_path" };
}

// Cold-start deep link state must carry Main UNDER the linked
// screen: a single-route state traps Android hardware/gesture back
// (it exits the app) even though the header back button lands on
// Main. With the underlay, every back path pops to the tabs.
export function withMainUnderlay(state) {
  if (!state || typeof state !== "object" || !Array.isArray(state.routes)
      || state.routes.length === 0) return state;
  const first = state.routes[0];
  if (!first || typeof first !== "object" || first.name === "Main") return state;
  const index = Number.isSafeInteger(state.index)
    && state.index >= 0 && state.index < state.routes.length
    ? state.index + 1 : state.routes.length;
  return { ...state, index, routes: [{ name: "Main" }, ...state.routes] };
}

// Canonical share/deep link for a listing: country-prefixed web URL
// (opens the app via App Links/Universal Links when installed, the web
// listing page otherwise) + the custom-scheme twin.
export function listingDeepLinks(siteUrl, country, slugOrId) {
  const cc = typeof country === "string" ? country.toLowerCase() : "";
  const ref = encodeURIComponent(String(slugOrId ?? ""));
  const base = typeof siteUrl === "string" ? siteUrl.replace(/\/+$/, "") : "";
  const path = SUPPORTED_COUNTRIES.includes(cc.toUpperCase())
    ? `/${cc}/listing/${ref}` : `/listing/${ref}`;
  return { web: `${base}${path}`, app: `shaary://${path.replace(/^\//, "")}` };
}

// Country-prefixed paths for screens parseDeepLink does not own
// (seller/:id, deals, post, login, ...): strip the {cc} segment so
// React Navigation's default matcher sees the bare screen path, and
// carry the country as a param. parseDeepLink above still runs first
// and rejects unsupported/conflicting countries for every section in
// DEEP_LINK_SECTIONS, so stripping here can never silently open a
// link under a different country than the one it names.
const CC_ONLY = /^(sa|ae|kw|qa|bh|om|eg)\/?$/i;
export function stripCountryPrefix(rawPath) {
  if (typeof rawPath !== "string") return { path: rawPath, country: null };
  const clean = rawPath.replace(/^\/+/, "");
  // Country home (/{cc} or /{cc}/): the web canonical country root
  // opens the app home tab under that country.
  const only = clean.match(CC_ONLY);
  if (only) return { path: "", country: only[1].toUpperCase() };
  const slash = clean.indexOf("/");
  if (slash <= 0) return { path: clean, country: null };
  const cc = clean.slice(0, slash).toUpperCase();
  const rest = clean.slice(slash + 1);
  const section = rest.split(/[/?#]/)[0].toLowerCase();
  if (!SUPPORTED_COUNTRIES.includes(cc) || !DEEP_LINK_SECTIONS.includes(section)) {
    return { path: clean, country: null };
  }
  return { path: rest, country: cc };
}

// Sections whose country is the BROWSING market: a deep link naming
// one must switch browsing to that country (source "link"), or the
// screen fetches under the previously stored market and the named
// listing/category 404s. Account sections (chat, notifications,
// favorites, profile, post, ...) are scoped by the ACCOUNT country:
// their link country must never move the browsing market.
export const PUBLIC_LINK_SECTIONS = [
  "listing", "category", "city", "market", "model", "jobs", "seller",
  "store", "company", "deals", "login", "register", "search", "map",
  "auctions", "reels", "categories", "guides", "compare", "trust",
  "trust-transparency", "terms", "privacy", "about", "contact",
  "safety", "adjacent", "page", "refunds", "free", "entities",
  "entity", "buying-agent", "answer", "download", "flights",
];
export function isPublicLinkSection(section) {
  return typeof section === "string"
    && PUBLIC_LINK_SECTIONS.includes(section.toLowerCase());
}
// Screen names parseDeepLink returns for public surfaces.
const PUBLIC_LINK_SCREENS = new Set([
  "ListingDetail", "CategoryListings", "Search", "MarketReport",
  "SellerProfile", "StaticPage", "Trust", "Compare", "BuyRequests",
]);
export function isPublicLinkScreen(screen) {
  return PUBLIC_LINK_SCREENS.has(screen);
}
