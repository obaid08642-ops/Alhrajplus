// Config-driven associatedDomains / intentFilters for app.config.js.
// Replaces the hardcoded undecided domains in app.json
// (alhraj.online / alhrajplus.com): hosts come from
// EXPO_PUBLIC_SITE_URL (the one chosen domain, owner step). Unset =>
// no https claims at all (fail-closed); the harajplus:// scheme link
// still works. Android pathPrefixes include country-prefixed forms
// (/{cc}/listing/) matching the web canonical, not only /listing/.

const COUNTRIES = ["sa", "ae", "kw", "qa", "bh", "om", "eg"];
const SECTIONS = ["listing", "category", "city", "seller", "company", "model", "jobs"];

function hostsFromEnv(env = process.env) {
  const raw = env.EXPO_PUBLIC_SITE_URL;
  if (typeof raw !== "string" || !raw.trim()) return [];
  let u; try { u = new URL(raw.trim()); } catch { return []; }
  if (u.protocol !== "https:" || !u.host) return [];
  const apex = u.host.startsWith("www.") ? u.host.slice(4) : u.host;
  return [...new Set([u.host, apex, `www.${apex}`])];
}

function associatedDomains(env) {
  return hostsFromEnv(env).map((h) => `applinks:${h}`);
}

function intentFilters(env) {
  const filters = [{
    action: "VIEW", autoVerify: false, category: ["BROWSABLE", "DEFAULT"],
    data: [{ scheme: "harajplus", host: "listing" }, { scheme: "harajplus", host: "auth", pathPrefix: "/callback" }],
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

module.exports = { hostsFromEnv, associatedDomains, intentFilters, COUNTRIES, SECTIONS };
