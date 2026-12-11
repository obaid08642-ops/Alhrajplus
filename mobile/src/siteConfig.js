// Single domain plug-in (mobile mirror of backend/site_config.py).
// The origin lives in app.json -> expo.extra.siteUrl (rewritten by
// tools/sync_site_domain.py when the owner picks the domain) and can
// be overridden per-build with EXPO_PUBLIC_SITE_URL. Share links,
// referral links, report links and deep-link prefixes derive from
// SITE_URL; nothing else in mobile hardcodes a domain. Unset ->
// historical placeholder fallback (documented, dev-only).
import Constants from "expo-constants";

export const FALLBACK_SITE_URL = "https://www.alhraj.online";

function normalizeOrigin(raw) {
  const value = String(raw || "").trim().replace(/\/+$/, "");
  if (!value) return "";
  try {
    const parsed = new URL(value.includes("://") ? value : `https://${value}`);
    if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) return "";
    let host = parsed.hostname.toLowerCase();
    if (host === "alhraj.online") host = "www.alhraj.online";
    const port = parsed.port ? `:${parsed.port}` : "";
    return `${parsed.protocol}//${host}${port}`;
  } catch (_) {
    return "";
  }
}

const extra = Constants?.expoConfig?.extra || Constants?.manifest?.extra || {};
export const SITE_URL =
  normalizeOrigin(process.env.EXPO_PUBLIC_SITE_URL) ||
  normalizeOrigin(extra.siteUrl) ||
  FALLBACK_SITE_URL;
export const SITE_HOST = new URL(SITE_URL).hostname;
export const APEX_HOST = SITE_HOST.startsWith("www.")
  ? SITE_HOST.slice(4)
  : SITE_HOST;
// Configured host + apex/www twin + legacy hosts (migration window).
export const OWN_HOSTS = [
  ...new Set([
    SITE_HOST, APEX_HOST, `www.${APEX_HOST}`,
    "alhraj.online", "www.alhraj.online", "alhrajplus.com", "www.alhrajplus.com",
  ]),
];
export const DEEP_LINK_PREFIXES = OWN_HOSTS.map((h) => `https://${h}`);
export const SUPPORT_EMAIL = `support@${APEX_HOST}`;
export const CONTACT_EMAIL = `contact@${APEX_HOST}`;

export function siteUrl(path = "/") {
  const p = `/${String(path || "/").replace(/^\/+/, "")}`;
  return SITE_URL + (p === "/" ? "" : p);
}
