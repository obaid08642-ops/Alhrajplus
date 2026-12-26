// Single domain plug-in (web mirror of backend/site_config.py).
// ONE build-time env var drives every web surface:
//   REACT_APP_SITE_URL=https://www.example.com
// Canonical, OG, schema @id, share links and notification-link
// internalisation all derive from SITE_URL below. When it is unset
// (local/dev) the historical placeholder is used so builds stay
// deterministic; production must set it (see
// docs/DOMAIN-MIGRATION-AR.md). Static files that cannot read env
// (public/index.html) are rewritten by tools/sync_site_domain.py.
export const FALLBACK_SITE_URL = "https://www.shaary.net";

const MAX_ORIGIN_CHARS = 2048;
const MAX_PATH_CHARS = 8192;
const MAX_EMAIL_CHARS = 254;

const INVISIBLE_TEST = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;

function validHostname(host) {
  if (!host || host.length > 253) return false;
  if (host.includes(":")) return true; // IPv6 literal
  return host.split(".").every((label) => label.length >= 1
    && label.length <= 63
    && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label));
}

function normalizeOrigin(raw) {
  if (typeof raw !== "string" || raw.length > MAX_ORIGIN_CHARS) return "";
  const value = raw.trim().replace(/\/+$/, "");
  // No whitespace/control/backslash anywhere inside an origin: those only
  // appear in malformed or smuggled values, never in a real site URL.
  if (!value || /[\u0000-\u0020\u007f\\]/.test(value)
      || INVISIBLE_TEST.test(value)) return "";
  try {
    const parsed = new URL(value.includes("://") ? value : `https://${value}`);
    if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) return "";
    if (parsed.username || parsed.password || parsed.port === "0") return "";
    let host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    if (!validHostname(host)) return "";
    // Legacy apex redirects to www; canonicals must name www.
    if (host === "shaary.net") host = "www.shaary.net";
    const port = parsed.port ? `:${parsed.port}` : "";
    return `${parsed.protocol}//${host}${port}`;
  } catch (_) {
    return "";
  }
}

function envValue(key) {
  try {
    return process.env[key];
  } catch (_) {
    return undefined;
  }
}

export const SITE_URL =
  normalizeOrigin(envValue("REACT_APP_SITE_URL")) || FALLBACK_SITE_URL;
export const SITE_HOST = new URL(SITE_URL).hostname;
export const APEX_HOST = SITE_HOST.startsWith("www.")
  ? SITE_HOST.slice(4)
  : SITE_HOST;
// Hosts whose absolute URLs are really ours (configured host, its
// apex/www twin, and the legacy placeholder during migration).
// Frozen: one consumer pushing a foreign host here must not make every
// own-host check in the app start trusting that host.
const IS_IP_HOST = SITE_HOST.includes(":")
  || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(SITE_HOST);
export const OWN_HOSTS = Object.freeze([
  ...new Set(IS_IP_HOST
    ? [SITE_HOST, "shaary.net", "www.shaary.net", "alhraj.online", "www.alhraj.online"]
    : [SITE_HOST, APEX_HOST, `www.${APEX_HOST}`, "shaary.net", "www.shaary.net", "alhraj.online", "www.alhraj.online"]),
]);

function safeEmail(raw, fallback) {
  if (typeof raw !== "string") return fallback;
  const value = raw.trim();
  if (!value || value.length > MAX_EMAIL_CHARS
      || !/^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(value)) {
    return fallback;
  }
  const at = value.lastIndexOf("@");
  if (at > 64 || !validHostname(value.slice(at + 1).toLowerCase())) {
    return fallback;
  }
  return value;
}

export const SUPPORT_EMAIL = safeEmail(
  envValue("REACT_APP_SUPPORT_EMAIL"), `support@${APEX_HOST}`);
export const CONTACT_EMAIL = safeEmail(
  envValue("REACT_APP_CONTACT_EMAIL"), `contact@${APEX_HOST}`);

export function canonicalUrl(path = "/") {
  // Only plain string/number paths: an object with a throwing toString (or
  // a Symbol) must degrade to the root canonical, never crash rendering.
  const raw = typeof path === "string" ? path
    : typeof path === "number" && Number.isFinite(path) ? String(path)
    : "/";
  if (raw.length > MAX_PATH_CHARS
      || /[\u0000-\u001f\u007f\\]/.test(raw)
      || INVISIBLE_TEST.test(raw)) return SITE_URL;
  const p = `/${raw.replace(/^\/+/, "")}`;
  if (p === "/") return SITE_URL;
  try {
    // Resolving against SITE_URL normalises dot segments ("/../x") and
    // encodes spaces; the leading-slash strip above already removed any
    // protocol-relative "//foreign-host" shape.
    const resolved = new URL(p, `${SITE_URL}/`);
    if (resolved.origin !== new URL(SITE_URL).origin) return SITE_URL;
    resolved.hash = "";
    return resolved.href;
  } catch (_) {
    return SITE_URL;
  }
}
export const OG_IMAGE_URL = canonicalUrl("/og-image.png");
