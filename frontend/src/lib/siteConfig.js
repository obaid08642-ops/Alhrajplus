// Single domain plug-in (web mirror of backend/site_config.py).
// ONE build-time env var drives every web surface:
//   REACT_APP_SITE_URL=https://www.example.com
// Canonical, OG, schema @id, share links and notification-link
// internalisation all derive from SITE_URL below. When it is unset
// (local/dev) the historical placeholder is used so builds stay
// deterministic; production must set it (see
// docs/DOMAIN-MIGRATION-AR.md). Static files that cannot read env
// (public/index.html) are rewritten by tools/sync_site_domain.py.
export const FALLBACK_SITE_URL = "https://www.alhraj.online";

function normalizeOrigin(raw) {
  const value = String(raw || "").trim().replace(/\/+$/, "");
  if (!value) return "";
  try {
    const parsed = new URL(value.includes("://") ? value : `https://${value}`);
    if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) return "";
    let host = parsed.hostname.toLowerCase();
    // Legacy apex redirects to www; canonicals must name www.
    if (host === "alhraj.online") host = "www.alhraj.online";
    const port = parsed.port ? `:${parsed.port}` : "";
    return `${parsed.protocol}//${host}${port}`;
  } catch (_) {
    return "";
  }
}

export const SITE_URL =
  normalizeOrigin(process.env.REACT_APP_SITE_URL) || FALLBACK_SITE_URL;
export const SITE_HOST = new URL(SITE_URL).hostname;
export const APEX_HOST = SITE_HOST.startsWith("www.")
  ? SITE_HOST.slice(4)
  : SITE_HOST;
// Hosts whose absolute URLs are really ours (configured host, its
// apex/www twin, and the legacy placeholder during migration).
export const OWN_HOSTS = [
  ...new Set([SITE_HOST, APEX_HOST, `www.${APEX_HOST}`, "alhraj.online", "www.alhraj.online"]),
];
export const SUPPORT_EMAIL =
  process.env.REACT_APP_SUPPORT_EMAIL || `support@${APEX_HOST}`;
export const CONTACT_EMAIL =
  process.env.REACT_APP_CONTACT_EMAIL || `contact@${APEX_HOST}`;

export function canonicalUrl(path = "/") {
  const p = `/${String(path || "/").replace(/^\/+/, "")}`;
  return SITE_URL + (p === "/" ? "" : p);
}
export const OG_IMAGE_URL = canonicalUrl("/og-image.png");
