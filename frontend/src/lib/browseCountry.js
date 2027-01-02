// Browsing country vs account country — ONE mechanism, web + mobile.
//
// hp_country is the BROWSING market (IP/manual/link choice), deliberately
// independent of the account country: a Saudi account may browse Egypt.
// Public browse surfaces scope by the browsing market, so the api
// interceptor attaches ?country_code=<browse>. Account surfaces scope
// by the ACCOUNT country server-side and refuse a differing client
// country (409 country_switch_required on chat/offers/favorites/...,
// 400 on notifications), so attaching the browsing country there broke
// Messages/Notifications/Favorites/Search/Seller/Admin for every user
// browsing a market other than their account's.
//
// Rules (allowlist, fail closed):
// - "public"  : known public browse read (or view/analytics beacon).
//               The interceptor attaches the browsing country when the
//               caller did not pin one explicitly (a listing's own
//               country always wins over the browsing market).
// - "account" : signed-in surface. The interceptor NEVER attaches the
//               browsing country and STRIPS any country_code/country
//               query param a call site passed from the browsing
//               market, so one forgetful call site cannot re-break the
//               surface. Body fields are never touched: a body
//               country_code can be a deliberate target (register,
//               publish, saved-search market) owned by the call site.
// - "admin"   : staff surface. Never attach browsing country (it
//               silently re-scoped "own country"/ALL panels); an
//               explicit selector country from the panel is kept.
// - "auth"    : never attach; explicit params kept (OAuth country).
// - "unknown" : never attach (fail closed); explicit params kept, so a
//               new public endpoint opts in here deliberately instead
//               of inheriting the browsing country by accident.
//
// Mirrored byte-for-byte between web and mobile — a parity test
// pins the two copies identical.

const ACCOUNT_PREFIXES = new Set([
  "account", "barter", "blocks", "bundle-offers", "buy-requests",
  "chat", "coins", "deal-confirmations", "deal-ratings", "deal-receipts",
  "deal-stories", "real-estate", "trust-circle",
  "economy", "favorites", "follow", "following", "hidden-listings",
  "inbox", "inspections", "job-applications", "listing-offers",
  "media", "notification-mutes", "notifications", "offers",
  "price-alerts", "push", "referral", "rental-requests", "reports",
  "reservations", "saved-searches", "seller", "seller-entities",
  "seller-offers", "support", "verify", "viewings", "voice",
  "waitlist", "watches", "ws",
]);

// Mixed prefixes whose named subtree is the account surface while the
// rest stays public browse.
const ACCOUNT_SUBTREES = [
  ["users", "me"],
  ["listings", "me"], ["listings", "recent"],
  ["listings", "reconfirm-due"], ["listings", "drafts"],
  ["collections", "mine"], ["compare", "set"],
  ["free-section", "mine"], ["giveaway", "claims"],
  ["search", "saved"], ["search", "history"], ["search", "save"],
  ["trust", "badges"],
];

// /listings/:id/<account-action>: seller/owner tools on one listing.
// Public siblings (similar, neighbors, comments, questions, ...) stay
// public browse.
const LISTING_ACCOUNT_ACTIONS = new Set([
  "offers", "applications", "haggle-rule", "boost",
  "discovery-profile", "price-drop-schedule",
]);

// Mixed prefixes where a mutation is an account action (bid, comment,
// rate, follow) but reads are public browse.
const MUTATION_ACCOUNT_PREFIXES = new Set([
  "auctions", "collections", "listing-comments", "listing-questions",
  "seller-ratings", "sellers",
]);

// Known public browse prefixes (reads). Anything not listed here or
// above is "unknown" and receives no browsing country.
const PUBLIC_PREFIXES = new Set([
  "auctions", "cars", "categories", "cities", "collections",
  "compare", "countries", "deals", "discovery", "employers",
  "entities", "entity", "free-section", "geo", "giveaway", "home",
  "listing-comments", "listing-questions", "listings", "locations",
  "market", "meta", "search", "seller-ratings", "sellers", "seo", "site",
  "sold-prices", "static-pages", "stores", "taxonomy", "trust",
  "users",
]);

function pathSegments(url) {
  if (typeof url !== "string" || !url) return null;
  let path = url.split(/[?#]/)[0];
  // Tolerate an absolute URL (template-built) as well as api-relative.
  const scheme = path.match(/^[a-z][a-z0-9+.-]*:\/\/[^/]+(\/.*)?$/i);
  if (scheme) path = scheme[1] || "/";
  let segments;
  try {
    segments = path.split("/").filter(Boolean)
      .map((s) => decodeURIComponent(s).toLowerCase());
  } catch (_) {
    return null; // bad encoding: fail closed, attach nothing
  }
  if (segments[0] === "api") segments.shift();
  return segments.length ? segments : null;
}

function verbOf(method) {
  return typeof method === "string" && method.trim()
    ? method.trim().toLowerCase() : "get";
}

// Classify an api path for country attachment. See header for rules.
export function classifyApiPath(url, method) {
  const segments = pathSegments(url);
  if (!segments) return "unknown";
  const [head, second, third] = segments;
  const verb = verbOf(method);
  const read = verb === "get" || verb === "head";

  if (head === "admin" || (head === "locations" && second === "admin")) {
    return "admin";
  }
  if (head === "auth") return "auth";
  if (ACCOUNT_PREFIXES.has(head)) return "account";
  if (ACCOUNT_SUBTREES.some(([h, n]) => head === h && second === n)) {
    return "account";
  }
  if (head === "ai") {
    // Public AI reads only; assistant/buying-agent/autofill are
    // account tools whose body country is a deliberate target market.
    return read && (second === "price-badge" || second === "providers")
      ? "public" : "account";
  }
  if (head === "listings" && third && LISTING_ACCOUNT_ACTIONS.has(third)) {
    return "account";
  }
  if (head === "listings" && second && third === "price-vote"
      && segments[3] === "mine") {
    return "account";
  }
  if (head === "trust" && second === "safe-meeting-checklist" && !read) {
    return "account";
  }
  if (!read) {
    // Public beacons that record the browsed market.
    if (head === "listings" && third === "view") return "public";
    if (head === "shares" && third === "open") return "public";
    if (head === "search" && ["log", "event", "empty"].includes(second)) {
      return "public";
    }
    if (head === "analytics" && second === "events") return "public";
    if (head === "contact") return "unknown";
    // Every other mutation is an account action or a compute call
    // whose country (if any) the caller pins explicitly in the body.
    if (MUTATION_ACCOUNT_PREFIXES.has(head) || PUBLIC_PREFIXES.has(head)) {
      return "account";
    }
    return "unknown";
  }
  return PUBLIC_PREFIXES.has(head) ? "public" : "unknown";
}

export function isAccountApiPath(url, method) {
  return classifyApiPath(url, method) === "account";
}

// True only when the browsing country may ride this request.
export function shouldAttachBrowseCountry(url, method) {
  return classifyApiPath(url, method) === "public";
}

// Remove country_code/country from a URL query string (account
// surfaces). Other params, order and the fragment are preserved.
export function stripCountryQuery(url) {
  if (typeof url !== "string" || !url.includes("?")) return url;
  const hashAt = url.indexOf("#");
  const hash = hashAt >= 0 ? url.slice(hashAt) : "";
  const beforeHash = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const qAt = beforeHash.indexOf("?");
  const path = beforeHash.slice(0, qAt);
  const kept = beforeHash.slice(qAt + 1).split("&").filter((pair) => {
    if (!pair) return false;
    const key = pair.split("=")[0];
    let decoded = key;
    try { decoded = decodeURIComponent(key.replace(/\+/g, " ")); } catch (_) {}
    return decoded !== "country_code" && decoded !== "country";
  });
  return path + (kept.length ? `?${kept.join("&")}` : "") + hash;
}

// Apply the country rules to an axios-style config in place:
// attach `browseCountry` (already validated, or null) to public
// surfaces without an explicit pin; strip query country params from
// account surfaces. Returns the classification.
export function applyBrowseCountry(config, browseCountry) {
  if (!config || typeof config !== "object") return "unknown";
  const kind = classifyApiPath(config.url, config.method);
  try {
    if (kind === "account") {
      if (typeof config.url === "string") {
        config.url = stripCountryQuery(config.url);
      }
      const params = config.params;
      if (params && typeof params === "object") {
        if (typeof params.delete === "function"
            && typeof params.has === "function") {
          params.delete("country_code");
          params.delete("country");
        } else if (!Array.isArray(params)) {
          delete params.country_code;
          delete params.country;
        }
      }
    } else if (kind === "public" && browseCountry) {
      const inUrl = typeof config.url === "string"
        && /[?&](country_code|country)=/.test(config.url);
      const params = config.params;
      const pinned = params && typeof params === "object"
        && (typeof params.has === "function"
          ? params.has("country_code") || params.has("country")
          : params.country_code !== undefined
            || params.country !== undefined);
      if (!inUrl && !pinned) {
        if (params && typeof params === "object"
            && typeof params.set === "function"
            && typeof params.has === "function") {
          params.set("country_code", browseCountry);
        } else if (!params || typeof params !== "object"
            || Array.isArray(params)) {
          if (params == null) {
            config.params = { country_code: browseCountry };
          }
        } else {
          params.country_code = browseCountry;
        }
      }
    }
  } catch (_) { /* a hostile config must never kill the request */ }
  return kind;
}
