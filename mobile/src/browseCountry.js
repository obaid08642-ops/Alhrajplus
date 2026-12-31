// Browsing country vs account country (2026-12-31 messages fix).
//
// hp_country is the BROWSING market: IP/manual choice, deliberately
// independent of the account country (CountryContext: localStorage
// wins, never snapped to user.country_code). Public browse surfaces
// scope by it, so the api interceptor attaches ?country_code=.
//
// Account surfaces scope by the ACCOUNT country server-side and
// refuse a differing client country (409 country_switch_required on
// chat/offers, 400 on notifications): attaching the browsing country
// there broke Messages/Notifications/favorites/... for every user
// browsing a market other than their account's. Never attach it to
// an account path; an explicit caller-supplied country param is
// still left untouched by the interceptor.
//
// Mirrored byte-for-byte in mobile/src/browseCountry.js.
const ACCOUNT_PREFIXES = new Set([
  "account", "admin", "ai", "auth", "barter", "blocks", "bundle-offers",
  "buy-requests", "chat", "coins", "deal-confirmations", "deal-ratings",
  "economy", "favorites", "follow", "following", "hidden-listings",
  "inbox", "job-applications", "listing-offers", "media",
  "notification-mutes", "notifications", "offers", "price-alerts",
  "push", "referral", "rental-requests", "reports", "reservations",
  "saved-searches", "seller", "seller-entities", "seller-offers",
  "support", "verify",
  "viewings", "voice", "watches", "ws",
]);
// Mixed prefixes whose /me|/mine subtree is the account surface while
// the rest stays public browse.
const ACCOUNT_SUBTREES = [
  ["users", "me"], ["listings", "me"], ["listings", "recent"],
  ["collections", "mine"], ["listings", "drafts"], ["giveaway", "claims"], ["trust", "badges"],
  ["free-section", "mine"], ["search", "history"], ["search", "saved"],
  ["search", "save"],
];
// Mixed prefixes where a mutation is an account action (publish,
// bid, comment) but reads are public browse.
const MUTATION_ACCOUNT_PREFIXES = new Set([
  "auctions", "collections", "listing-comments", "listing-questions",
  "seller-ratings",
]);

function pathSegments(url) {
  if (typeof url !== "string" || !url) return null;
  const path = url.split(/[?#]/)[0];
  const segments = path.split("/").filter(Boolean);
  // Callers pass api-relative paths ("/chat/..."); tolerate a leading
  // "/api" if a full path ever arrives.
  if (segments[0] === "api") segments.shift();
  return segments.length ? segments : null;
}

export function isAccountApiPath(url) {
  const segments = pathSegments(url);
  if (!segments) return true; // garbage: fail safe, attach nothing
  if (ACCOUNT_PREFIXES.has(segments[0])) return true;
  return ACCOUNT_SUBTREES.some(
    ([head, next]) => segments[0] === head && segments[1] === next);
}

export function shouldAttachBrowseCountry(url, method) {
  const segments = pathSegments(url);
  if (!segments || isAccountApiPath(url)) return false;
  const verb = typeof method === "string" ? method.trim().toLowerCase() : "get";
  if (verb === "get" || verb === "head") return true;
  // Public view tracking scopes to the browsed market.
  if (segments[0] === "listings" && segments[2] === "view") return true;
  if (segments[0] === "listings") return false; // publish/edit/delete
  if (MUTATION_ACCOUNT_PREFIXES.has(segments[0])) return false;
  return true;
}
