// Config-driven associatedDomains / intentFilters for app.config.js.
// The chosen domain is shaary.net (canonical www.shaary.net); hosts
// come from EXPO_PUBLIC_SITE_URL when set, else default to shaary.net
// + www.shaary.net. AASA/assetlinks must be live on that domain for
// verification to pass. The shaary:// scheme is primary; the legacy
// harajplus:// scheme stays as an alias so old links still open.
// Android pathPrefixes include country-prefixed forms
// (/{cc}/listing/) matching the web canonical, not only /listing/.

const COUNTRIES = ["sa", "ae", "kw", "qa", "bh", "om", "eg"];
// "market" joins model/jobs: mobile/src/deepLink.js parses
// market/city/{city}/{category}, market/{category}/{brand}/{model}
// and {cc}/market/... to MarketReport, but Android never claimed
// those prefixes, so shared market-report links opened the browser
// instead of the app (iOS AASA in workers/src/phase7-seo.ts claims
// the same public set -- keep the two lists in sync).
const SECTIONS = ["listing", "category", "city", "seller", "company", "model", "jobs", "market"];
// Exact public pages the app linking config owns (mobile/App.js).
// app.json claimed these, but app.config.js overrides intentFilters
// with this module, so they silently stopped opening the app on
// Android. pathPrefix "/deals" also matches "/deals/..." (and any
// 404 lookalike, which lands on the app home tab). Country-prefixed
// forms are claimed only where the web canonical has them (deals).
const EXACT_SECTIONS = [
  "deals", "auctions", "reels", "guides", "search", "map", "compare",
  "trust", "trust-transparency", "terms", "privacy", "refunds", "about",
  "contact", "safety", "verify-email",
];
const COUNTRY_EXACT_SECTIONS = ["deals"];

// Pre-rename hosts stay claimed so old shared https links still open
// the app (mobile/src/siteConfig.js OWN_HOSTS recognises them too).
// app.config.js overrides app.json associatedDomains/intentFilters
// with these lists, so legacy hosts must live here, not only app.json.
const LEGACY_HOSTS = ["alhraj.online", "www.alhraj.online", "alhrajplus.com", "www.alhrajplus.com"];
const DEFAULT_HOSTS = ["www.shaary.net", "shaary.net"];

function hostsFromEnv(env = process.env) {
  const raw = env.EXPO_PUBLIC_SITE_URL;
  // A malformed build-time URL must not silently strip every
  // Universal/App Link from the build: fall back to shaary.net.
  if (typeof raw !== "string" || !raw.trim()) return [...DEFAULT_HOSTS, ...LEGACY_HOSTS];
  let u; try { u = new URL(raw.trim()); } catch { return [...DEFAULT_HOSTS, ...LEGACY_HOSTS]; }
  if (u.protocol !== "https:" || !u.host) return [...DEFAULT_HOSTS, ...LEGACY_HOSTS];
  const apex = u.host.startsWith("www.") ? u.host.slice(4) : u.host;
  return [...new Set([u.host, apex, `www.${apex}`, ...LEGACY_HOSTS])];
}

function associatedDomains(env) {
  return hostsFromEnv(env).map((h) => `applinks:${h}`);
}

function intentFilters(env) {
  const filters = [{
    action: "VIEW", autoVerify: false, category: ["BROWSABLE", "DEFAULT"],
    data: [
      { scheme: "shaary", host: "listing" }, { scheme: "shaary", host: "auth", pathPrefix: "/callback" },
      { scheme: "harajplus", host: "listing" }, { scheme: "harajplus", host: "auth", pathPrefix: "/callback" },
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

module.exports = { hostsFromEnv, associatedDomains, intentFilters, COUNTRIES, SECTIONS, EXACT_SECTIONS, COUNTRY_EXACT_SECTIONS, LEGACY_HOSTS, DEFAULT_HOSTS };
