// Single domain plug-in (mobile mirror of backend/site_config.py).
// The origin lives in app.json -> expo.extra.siteUrl (rewritten by
// tools/sync_site_domain.py when the owner picks the domain) and can
// be overridden per-build with EXPO_PUBLIC_SITE_URL. Share links,
// referral links, report links and deep-link prefixes derive from
// SITE_URL; nothing else in mobile hardcodes a domain. Unset ->
// canonical shaary.net fallback.
import Constants from "expo-constants";

export const FALLBACK_SITE_URL = "https://www.shaary.net";

// A configured origin must be a real host, not whatever String() made
// of a malformed config value: true -> "https://true", 12345 ->
// "https://0.0.48.57" and ["evil.example"] -> that host all minted a
// bogus origin (share/deep links + support emails) instead of failing
// closed to the fallback. Only strings count, and the host must be
// localhost, an IP, or a dotted FQDN with valid labels.
function isUsableHost(host) {
  // DNS names cap at 253 chars; a longer "host" is malformed config
  // that would mint a huge origin/deep-link prefix/support address.
  if (!host || host.length > 253) return false;
  if (host === "localhost") return true;
  if (/^\[[0-9a-f:]+\]$/.test(host)) return true; // IPv6, URL-validated
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true; // IPv4, URL-normalised
  const labels = host.split(".");
  if (labels.length < 2) return false;
  if (/^\d+$/.test(labels[labels.length - 1])) return false;
  return labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l));
}

function normalizeOrigin(raw) {
  if (typeof raw !== "string" || raw.length > 2048) return "";
  const value = raw.trim().replace(/\/+$/, "");
  // Whitespace/control/backslash anywhere is malformed config, not an
  // origin to guess at ("https:\\evil.example" parses as that host).
  if (!value || /[\s\\\u0000-\u001f\u007f]/.test(value)) return "";
  try {
    const parsed = new URL(value.includes("://") ? value : `https://${value}`);
    if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) return "";
    if (parsed.username || parsed.password || parsed.port === "0") return "";
    // Trailing dot is the same host but breaks OWN_HOSTS/deep-link
    // prefix matching and mints support@example.com. — canonicalise.
    let host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    if (!isUsableHost(host)) return "";
    if (host === "shaary.net") host = "www.shaary.net";
    const port = parsed.port ? `:${parsed.port}` : "";
    return `${parsed.protocol}//${host}${port}`;
  } catch (_) {
    return "";
  }
}

function readExtra() {
  try {
    const extra = Constants?.expoConfig?.extra || Constants?.manifest?.extra || {};
    return extra && typeof extra === "object" ? extra : {};
  } catch (_) {
    return {};
  }
}

function readEnvSiteUrl() {
  try {
    return typeof process !== "undefined" ? process.env?.EXPO_PUBLIC_SITE_URL : undefined;
  } catch (_) {
    return undefined;
  }
}

const extra = readExtra();
function readExtraSiteUrl() {
  // A throwing getter on the config object must not crash module
  // load (every share/deep link imports this); fail to fallback.
  try { return extra.siteUrl; } catch (_) { return undefined; }
}
export const SITE_URL =
  normalizeOrigin(readEnvSiteUrl()) ||
  normalizeOrigin(readExtraSiteUrl()) ||
  FALLBACK_SITE_URL;
export const SITE_HOST = new URL(SITE_URL).hostname;
export const APEX_HOST = SITE_HOST.startsWith("www.")
  ? SITE_HOST.slice(4)
  : SITE_HOST;
// Configured host + apex/www twin + legacy hosts (migration window).
const IS_IP_OR_LOCAL_HOST = SITE_HOST.startsWith("[")
  || /^\d{1,3}(\.\d{1,3}){3}$/.test(SITE_HOST)
  || SITE_HOST === "localhost" || SITE_HOST.endsWith(".localhost")
  || SITE_HOST.endsWith(".local");
export const OWN_HOSTS = [
  ...new Set([
    SITE_HOST, APEX_HOST,
    ...(IS_IP_OR_LOCAL_HOST ? [] : [`www.${APEX_HOST}`]),
    "shaary.net", "www.shaary.net",
    // Pre-rename hosts stay recognised so old shared links still open.
    "alhraj.online", "www.alhraj.online", "alhrajplus.com", "www.alhrajplus.com",
  ]),
];
export const DEEP_LINK_PREFIXES = OWN_HOSTS.map((h) => `https://${h}`);
export const SUPPORT_EMAIL = `support@${APEX_HOST}`;
export const CONTACT_EMAIL = `contact@${APEX_HOST}`;

export function siteUrl(path = "/") {
  // Non-string paths used to mint /[object Object], /123, /true share
  // links; backslashes and control chars reached the URL verbatim.
  if (typeof path !== "string" || path.length > 2048) return SITE_URL;
  const clean = path
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/\\/g, "/")
    .replace(/ /g, "%20")
    .replace(/[<>"{}|^`]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  const p = `/${clean.replace(/^\/+/, "")}`;
  return SITE_URL + (p === "/" ? "" : p);
}
