// OAuth start navigation (2026-12-31 live-login fix).
//
// The SPA normally calls a same-origin relative "/api" base (Pages
// proxy). A top-level OAuth start MUST land on the API host itself:
// the provider callback is registered on api.shaary.net, and the
// oauth_state cookie set by /start only reaches that callback when
// /start was served by the same host. Navigating to the relative
// "/api/auth/<provider>/start" sets the cookie on www, so the api
// callback never sees it (invalid_state); rejecting the relative
// base outright (the old safeApiBase) made Google/Snapchat/Apple
// buttons fail before navigating at all.
const PROVIDER_PATHS = {
  google: "/auth/google/start",
  apple: "/auth/apple/start",
  x: "/auth/x/start",
  snapchat: "/auth/snapchat/start",
};
const COUNTRIES = ["EG", "SA", "AE", "KW", "QA", "BH", "OM"];

export function oauthStartUrl(apiBase, provider, country, hostname) {
  const path = PROVIDER_PATHS[provider];
  if (!path) return "";
  const cc = COUNTRIES.includes(country) ? country : "SA";
  const query = `?browser_redirect=1&country=${cc}`;
  const base = typeof apiBase === "string" ? apiBase.trim().replace(/\/+$/, "") : "";
  if (/^https:\/\/[^\s\\]+$/.test(base)) {
    try {
      const u = new URL(base);
      if (u.username || u.password || u.search || u.hash) return "";
      return `${u.origin}${u.pathname.replace(/\/+$/, "")}${path}${query}`;
    } catch (_) {
      return "";
    }
  }
  if (base === "/api" || base === "") {
    const host = typeof hostname === "string" ? hostname.toLowerCase() : "";
    if (host === "shaary.net" || host === "www.shaary.net") {
      return `https://api.shaary.net/api${path}${query}`;
    }
    // Dev / preview same-origin proxy: relative start keeps the
    // cookie on the serving host.
    return `/api${path}${query}`;
  }
  return "";
}
