// Config-driven associatedDomains / intentFilters for app.config.js.
// The chosen domain is shaary.net (canonical www.shaary.net); hosts
// come from EXPO_PUBLIC_SITE_URL when set, else default to shaary.net
// + www.shaary.net. AASA/assetlinks must be live on that domain for
// verification to pass. The shaary:// scheme is primary; the legacy
// harajplus:// scheme stays as an alias so old links still open.
// Android pathPrefixes include country-prefixed forms
// (/{cc}/listing/) matching the web canonical, not only /listing/.

const COUNTRIES = ["sa", "ae", "kw", "qa", "bh", "om", "eg"];
const SECTIONS = ["listing", "category", "city", "seller", "company", "model", "jobs"];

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
    }
    filters.push({ action: "VIEW", autoVerify: true, category: ["BROWSABLE", "DEFAULT"], data });
  }
  return filters;
}

module.exports = { hostsFromEnv, associatedDomains, intentFilters, COUNTRIES, SECTIONS, LEGACY_HOSTS, DEFAULT_HOSTS };
