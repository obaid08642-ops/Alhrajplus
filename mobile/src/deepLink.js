// Deep-link parsing for every URL format that can reach the app:
//   https://{own-host}/{cc}/listing/{slug}   canonical SEO/share form
//   https://{own-host}/listing/{slug}        legacy bare form
//   harajplus://listing/{slug}               custom scheme
//   harajplus://{cc}/listing/{slug}          custom scheme + country
//   ... same for category/{key} and city/{slug}[/{categoryKey}]
// Country rules mirror the backend: an explicit supported {cc} prefix is
// authoritative; ?country=/country_code=/cc= must agree with it or the
// link is REJECTED (never silently opened in the wrong country); an
// unsupported two-letter prefix is rejected, not guessed. Foreign hosts
// are rejected. When the app is not installed none of this runs: the
// https URL is the canonical web listing page (web fallback).
export const SUPPORTED_COUNTRIES = ["SA", "AE", "KW", "QA", "BH", "OM", "EG"];

const REF_RE = /^[^\s/?#<>"'`:\\]{1,128}$/;
const refOk = (v) => REF_RE.test(v) && !v.includes("..");

export function parseDeepLink(rawUrl, ownHosts = []) {
  if (typeof rawUrl !== "string" || !rawUrl || rawUrl.length > 2048) {
    return { ok: false, reason: "invalid_url" };
  }
  let url;
  try { url = new URL(rawUrl); } catch { return { ok: false, reason: "invalid_url" }; }
  const isScheme = url.protocol === "harajplus:";
  if (!isScheme && url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, reason: "unsupported_scheme" };
  }
  if (!isScheme && !ownHosts.includes(url.hostname.toLowerCase())) {
    return { ok: false, reason: "foreign_host" };
  }
  // Custom scheme puts the first segment in the host slot:
  // harajplus://listing/x -> host "listing", path "/x".
  const segments = (isScheme ? [url.hostname, ...url.pathname.split("/")] : url.pathname.split("/"))
    .filter(Boolean)
    .map((s) => { try { return decodeURIComponent(s); } catch { return null; } });
  if (segments.some((s) => s === null)) return { ok: false, reason: "bad_encoding" };

  let country = null;
  if (segments.length >= 2 && /^[a-z]{2}$/i.test(segments[0]) &&
      ["listing", "category", "city"].includes(segments[1])) {
    const cc = segments[0].toUpperCase();
    if (!SUPPORTED_COUNTRIES.includes(cc)) return { ok: false, reason: "country_unsupported" };
    country = cc;
    segments.shift();
  }
  const queryCountries = ["country", "country_code", "cc"]
    .flatMap((n) => url.searchParams.getAll(n))
    .map((v) => v.toUpperCase());
  if (queryCountries.some((v) => !/^[A-Z]{2}$/.test(v))) {
    return { ok: false, reason: "country_invalid" };
  }
  if (new Set(queryCountries).size > 1) return { ok: false, reason: "country_conflict" };
  if (queryCountries.length) {
    if (!SUPPORTED_COUNTRIES.includes(queryCountries[0])) {
      return { ok: false, reason: "country_unsupported" };
    }
    if (country && country !== queryCountries[0]) {
      return { ok: false, reason: "country_conflict" };
    }
    country = queryCountries[0];
  }

  const [kind, a, b] = segments;
  if (kind === "listing" && segments.length === 2 && refOk(a)) {
    return { ok: true, screen: "ListingDetail", params: { id: a, country }, country };
  }
  if (kind === "category" && segments.length === 2 && refOk(a)) {
    return { ok: true, screen: "CategoryListings", params: { categoryKey: a, country }, country };
  }
  if (kind === "city" && segments.length === 2 && refOk(a)) {
    return { ok: true, screen: "CitySearch", params: { slug: a, country }, country };
  }
  if (kind === "city" && segments.length === 3 && refOk(a) && refOk(b)) {
    return { ok: true, screen: "CityCategory", params: { slug: a, categoryKey: b, country }, country };
  }
  return { ok: false, reason: "unknown_path" };
}

// Canonical share/deep link for a listing: country-prefixed web URL
// (opens the app via App Links/Universal Links when installed, the web
// listing page otherwise) + the custom-scheme twin.
export function listingDeepLinks(siteUrl, country, slugOrId) {
  const cc = typeof country === "string" ? country.toLowerCase() : "";
  const ref = encodeURIComponent(String(slugOrId ?? ""));
  const base = typeof siteUrl === "string" ? siteUrl.replace(/\/+$/, "") : "";
  const path = SUPPORTED_COUNTRIES.includes(cc.toUpperCase())
    ? `/${cc}/listing/${ref}` : `/listing/${ref}`;
  return { web: `${base}${path}`, app: `harajplus://${path.replace(/^\//, "")}` };
}

// Country-prefixed paths for screens parseDeepLink does not own
// (seller/:id, company/:id — claimed by the Android intent filters):
// strip the {cc} segment so React Navigation's default matcher sees
// the bare screen path, and carry the country as a param. Merged
// from the deleted deepLinkRoutes.js (batch29), extended beyond its
// listing|category|city set; listing/category/city still go through
// parseDeepLink above, which rejects country conflicts.
const CC_SEGMENT = /^(sa|ae|kw|qa|bh|om|eg)\/(seller|company)\//i;
export function stripCountryPrefix(rawPath) {
  if (typeof rawPath !== "string") return { path: rawPath, country: null };
  const clean = rawPath.replace(/^\/+/, "");
  const m = clean.match(CC_SEGMENT);
  if (!m) return { path: clean, country: null };
  return { path: clean.slice(m[1].length + 1), country: m[1].toUpperCase() };
}
