// Mobile deep-link parity with web canonical URLs.
// Web canonical is /{cc}/listing/{ref}; the app screens are
// listing/:id etc. Without stripping the country segment, a shared
// canonical link opens the app but matches NO screen (the gap this
// closes). Same ref + country on web, Android and iOS.
//
// Wire in App.js:
//   import { linkingConfig } from "./src/deepLinkRoutes";
//   const linking = linkingConfig(Linking, DEEP_LINK_PREFIXES, getStateFromPathDefault)
// where getStateFromPathDefault is React Navigation's getStateFromPath.

export const COUNTRIES = ["SA", "AE", "KW", "QA", "BH", "OM", "EG"];
const CC_SEGMENT = /^(sa|ae|kw|qa|bh|om|eg)\/(listing|category|city)\//i;

/**
 * "sa/listing/abc?x=1" -> { path: "listing/abc?x=1", country: "SA" }
 * Non-country paths pass through untouched with country null.
 */
export function stripCountryPrefix(rawPath) {
  if (typeof rawPath !== "string") return { path: rawPath, country: null };
  const clean = rawPath.replace(/^\/+/, "");
  const m = clean.match(CC_SEGMENT);
  if (!m) return { path: clean, country: null };
  return { path: clean.slice(m[1].length + 1), country: m[1].toUpperCase() };
}

const refOk = (s) => typeof s === "string" && s.length >= 1 && s.length <= 128 &&
  !/[\s/\\?#<>"'`:]/.test(s) && s !== "." && s !== ".." && !s.includes("..");

/** Parse harajplus:// or https://{ownHost} listing links (mirror of
 *  workers/src/deep-links.mjs parseListingDeepLink — keep in sync). */
export function parseListingDeepLink(raw, ownHosts = []) {
  if (typeof raw !== "string" || raw.length > 2048) return null;
  let u; try { u = new URL(raw); } catch { return null; }
  const isApp = u.protocol === "harajplus:";
  if (!isApp) {
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const hosts = ownHosts.map((h) => String(h).toLowerCase());
    if (hosts.length && !hosts.includes(u.host.toLowerCase())) return null;
  }
  const seg = u.pathname.split("/").filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch { return s; }
  });
  const parts = isApp && u.host === "listing" ? ["listing", ...seg] : seg;
  let country = null; let ref = null;
  if (parts.length === 3 && COUNTRIES.includes(parts[0].toUpperCase()) && parts[1] === "listing") {
    country = parts[0].toUpperCase(); ref = parts[2];
  } else if (parts.length === 2 && parts[0] === "listing") {
    ref = parts[1];
  } else return null;
  const qCountry = (u.searchParams.get("country") || "").toUpperCase();
  if (qCountry) {
    if (!COUNTRIES.includes(qCountry)) return null;
    if (country && country !== qCountry) return null;
    country = qCountry;
  }
  if (!refOk(ref)) return null;
  return { country, ref };
}

/**
 * React Navigation linking config: country-prefixed web paths route to
 * the same screens as app-scheme paths, carrying country as a param so
 * ListingDetail fetches from the listing's own country (isolation).
 */
export function linkingConfig(Linking, prefixes, defaultGetStateFromPath, screens) {
  return {
    prefixes: [Linking.createURL("/"), "harajplus://", ...prefixes],
    config: { screens },
    getStateFromPath(path, options) {
      const { path: stripped, country } = stripCountryPrefix(path);
      const state = defaultGetStateFromPath(stripped, options);
      if (state && country) {
        // Attach country to the deepest route's params.
        let route = state.routes?.[state.routes.length - 1];
        while (route?.state?.routes?.length) {
          route = route.state.routes[route.state.routes.length - 1];
        }
        if (route) route.params = { ...(route.params || {}), country };
      }
      return state;
    },
  };
}
