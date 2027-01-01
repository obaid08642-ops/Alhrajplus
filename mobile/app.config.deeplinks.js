// Config-driven associatedDomains / intentFilters for app.config.js.
// The chosen domain is shaary.net (canonical www.shaary.net); hosts
// come from EXPO_PUBLIC_SITE_URL when set, else default to shaary.net
// + www.shaary.net. AASA/assetlinks must be live on that domain for
// verification to pass. The shaary:// scheme is primary; the legacy
// Android pathPrefixes include country-prefixed forms
// (/{cc}/listing/) matching the web canonical, not only /listing/.

const COUNTRIES = ["sa", "ae", "kw", "qa", "bh", "om", "eg"];
// "market" joins model/jobs: mobile/src/deepLink.js parses
// market/city/{city}/{category}, market/{category}/{brand}/{model}
// and {cc}/market/... to MarketReport, but Android never claimed
// those prefixes, so shared market-report links opened the browser
// instead of the app (iOS AASA in workers/src/phase7-seo.ts claims
// the same public set -- keep the two lists in sync).
// store/entity join post-748: canonical /{cc}/store/{slug} is what
// the sitemap and store-share emit, and /{cc}/entity/{id} is a
// public web route, but neither was claimed https on either
// platform, so shared links opened the browser instead of the app.
const SECTIONS = ["listing", "category", "city", "seller", "company", "model", "jobs", "market", "answer", "store", "entity"];
// Exact public pages the app linking config owns (mobile/App.js).
// app.json claimed these, but app.config.js overrides intentFilters
// with this module, so they silently stopped opening the app on
// Android. pathPrefix "/deals" also matches "/deals/..." (and any
// 404 lookalike, which lands on the app home tab). Country-prefixed
// forms are claimed only where the web canonical has them (deals).
const EXACT_SECTIONS = [
  "deals", "auctions", "reels", "guides", "search", "map", "compare",
  "trust", "trust-transparency", "terms", "privacy", "about",
  "contact", "safety", "refunds", "verify-email", "download", "flights",
  // Public web sections (post-748): /free and /entities answered on
  // web + custom scheme but were never claimed https.
  "free", "entities",
];
// Every public exact section also answers under /{cc}/... on web
// (App.js country routes; guides/compare/search/map included), so
// claim the country form too — canonical /{cc}/guides/{slug} links
// previously opened the browser. verify-email stays bare-only:
// the emailed token link keeps its existing single claimed form.
const COUNTRY_EXACT_SECTIONS = [
  "deals", "download", "flights", "auctions", "reels", "guides",
  "search", "map", "compare", "trust", "trust-transparency",
  "terms", "privacy", "about", "contact", "safety", "refunds",
  "free", "entities",
];

// Custom-scheme hosts: shaary://{host}/... puts the first segment in
// the host slot, so every first segment the resolver/linking config
// owns needs its own Android intent-filter host or the link never
// reaches the app. This mirrors DEEP_LINK_SECTIONS in
// mobile/src/deepLink.js plus the extra first segments registered in
// mobile/App.js linking screens (store/free/entities/entity/
// buying-agent/ban-appeal) and the country codes themselves
// (shaary://eg/listing/...). Only "listing" and "auth" were claimed
// before, so shaary://chat-thread/..., shaary://seller/...,
// shaary://eg/... etc. silently opened nothing on Android. Keep in
// sync with deepLink.js DEEP_LINK_SECTIONS + App.js screens; the
// release guard fails when a section there has no scheme host here.
// https App Links stay limited to the public sets above: account
// pages are claimed on the custom scheme only, never as App Links.
const SCHEME_HOSTS = [
  "listing", "category", "city", "verify-email", "market", "model",
  "jobs", "seller", "company", "deals", "post", "login", "register",
  "forgot-password", "reset-password", "search", "map",
  "notifications", "auctions", "reels", "chat", "chat-thread",
  "profile", "categories", "guides", "compare", "trust",
  "trust-transparency", "terms", "privacy", "about", "contact",
  "safety", "refunds", "favorites", "watchlist", "my-listings",
  "seller-dashboard", "my-reports", "viewings", "adjacent",
  "seller-tools", "hidden-listings", "verify-seller", "offers",
  "buy-requests", "support", "my-cars", "my-applications",
  "car-report", "market-report", "settings", "price-alerts",
  "saved-searches", "following", "phone-verification", "coins",
  "calls", "ai", "page",
  // App.js linking screens not in DEEP_LINK_SECTIONS:
  "store", "free", "entities", "entity", "buying-agent", "ban-appeal",
  // QR deal-receipt links: shaary://deal-receipt/{id}?code=...
  "deal-receipt",
  // Web redirect twins + emailed deletion links on the custom
  // scheme (https stays unclaimed on both platforms until the
  // AASA path list in workers claims them too, so the emailed
  // https link keeps opening the working web page meanwhile).
  "referral", "wallet", "cancel-deletion", "delete-account",
  // Shared-collection invite shaary://collections/{id}?invite=...
  // (https form needs the workers AASA list to claim it first).
  "collections", "answer", "download", "flights",
  // Country-prefixed custom-scheme links: shaary://{cc}/listing/...
  ...COUNTRIES,
];

const DEFAULT_HOSTS = ["www.shaary.net", "shaary.net"];

function hostsFromEnv(env = process.env) {
  const raw = env.EXPO_PUBLIC_SITE_URL;
  // A malformed build-time URL must not silently strip every
  // Universal/App Link from the build: fall back to shaary.net.
  if (typeof raw !== "string" || !raw.trim()) return [...DEFAULT_HOSTS];
  let u; try { u = new URL(raw.trim()); } catch { return [...DEFAULT_HOSTS]; }
  if (u.protocol !== "https:" || !u.host) return [...DEFAULT_HOSTS];
  // Placeholder hosts from a copied .env.example must never become
  // claimed Universal/App Link domains in a shipped build.
  const hostname = u.hostname.toLowerCase();
  if (hostname === "example.com" || hostname.endsWith(".example.com")) {
    return [...DEFAULT_HOSTS];
  }
  const apex = u.host.startsWith("www.") ? u.host.slice(4) : u.host;
  return [...new Set([u.host, apex, `www.${apex}`, ])];
}

function associatedDomains(env) {
  return hostsFromEnv(env).map((h) => `applinks:${h}`);
}

function intentFilters(env) {
  const filters = [{
    action: "VIEW", autoVerify: false, category: ["BROWSABLE", "DEFAULT"],
    data: [
      ...["shaary"].flatMap((scheme) => [
        ...SCHEME_HOSTS.map((host) => ({ scheme, host })),
        // OAuth return stays pinned to the exact callback path.
        { scheme, host: "auth", pathPrefix: "/callback" },
      ]),
    ],
  }];
  const hosts = hostsFromEnv(env);
  if (hosts.length) {
    const data = [];
    for (const host of hosts) {
      for (const section of SECTIONS) {
        data.push({ scheme: "https", host, pathPrefix: `/${section}/` });
        for (const cc of COUNTRIES) {
          data.push({ scheme: "https", host, pathPrefix: `/${cc}/${section}/` });
        }
      }
      for (const section of EXACT_SECTIONS) {
        data.push({ scheme: "https", host, pathPrefix: `/${section}` });
      }
      for (const section of COUNTRY_EXACT_SECTIONS) {
        for (const cc of COUNTRIES) {
          data.push({ scheme: "https", host, pathPrefix: `/${cc}/${section}` });
        }
      }
    }
    filters.push({ action: "VIEW", autoVerify: true, category: ["BROWSABLE", "DEFAULT"], data });
  }
  return filters;
}

module.exports = { hostsFromEnv, associatedDomains, intentFilters, COUNTRIES, SECTIONS, EXACT_SECTIONS, COUNTRY_EXACT_SECTIONS, SCHEME_HOSTS, DEFAULT_HOSTS };
