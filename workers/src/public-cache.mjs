// Public-read CDN cache policy (load-capacity audit 2026-12-28, layer 2/3).
//
// Pure, dependency-free, ASCII-only like logic.mjs/scale-guard.mjs so it is
// unit-testable with plain node. The router (index.ts) is the only caller
// for key/tag/purge decisions; route modules use the tier strings.
//
// Two cache layers sit in front of D1 after this slice:
//   1. Workers Cache ([cache] enabled in wrangler.toml): tiered, in front
//      of the Worker, request-collapsing. A HIT does not run Worker code
//      or touch D1, but still counts as a Workers request for billing /
//      the free-plan daily request cap. It honors Cache-Control, Vary and
//      Cache-Tag on the response, and ctx.cache.purge({tags}) from code.
//   2. Workers Cache API (caches.default, pre-existing in index.ts):
//      per-datacenter, Worker still runs. Kept as the fallback for
//      deploys whose upload path does not carry the [cache] setting.
// Both layers only ever store anonymous, explicit-country, `public`
// 200 GET responses; the router downgrades anything credentialed and
// defaults everything else to no-store, so enabling layer 1 can never
// shared-cache an auth/private/personalized body (heuristic freshness
// included). See docs/cdn-cache-2026-12-28.md.

// Freshness tiers. max-age = browser, s-maxage = shared edge caches.
// listings/search/detail change on publish/edit/delete: short edge TTL,
// stale served while one background revalidation runs, stale on origin
// error so a D1 hiccup does not blank browse. Mutation purge (below)
// makes the common write visible immediately; TTL is the backstop for
// variants/tags a purge cannot name.
// taxonomy (categories/locations/countries) changes only on admin seed
// edits: long edge TTL, purge on admin mutation, SWR covers the rest.
export const CACHE_TIERS = Object.freeze({
  listings: 'public, max-age=60, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600',
  taxonomy: 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400, stale-if-error=86400',
  meta: 'public, max-age=300, s-maxage=300, stale-while-revalidate=600, stale-if-error=3600',
});

export const SUPPORTED_COUNTRIES = Object.freeze(
  ['EG', 'SA', 'AE', 'KW', 'QA', 'BH', 'OM']);

const COUNTRY_RE = /^[A-Z]{2}$/;
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const LANG_RE = /^[A-Za-z]{2}(-[A-Za-z]{2})?$/;
// Tracking params never change the response body; keeping them in the
// key fragments the cache and lets anyone mint unbounded variants.
const TRACKING_PARAM = /^(utm_[a-z0-9_]+|fbclid|gclid|dclid|msclkid|ttclid|twclid|igshid|mc_cid|mc_eid|_ga|_gl|yclid|rb_clickid|s_cid)$/i;
const COUNTRY_PARAMS = new Set(['country', 'country_code', 'cc']);

/**
 * Canonical Cache-API/coalescing key for a public GET, or null when the
 * request shape is ambiguous and must not be shared:
 * - duplicate param with differing values (handlers read the first
 *   value, so sorting duplicates could change semantics);
 * - lang param conflicting with the X-Shaary-Language header (the body
 *   may be localized by either; one key must name one variant).
 * Tracking params are dropped, remaining params sorted, country values
 * uppercased, and a header-only language is folded into the key as
 * lang= so mobile (header) and web (param) share one variant.
 */
export function normalizeCacheKey(rawUrl, languageHeader) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 4096) {
    return null;
  }
  let url;
  try { url = new URL(rawUrl); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const byName = new Map();
  for (const [name, value] of url.searchParams.entries()) {
    if (TRACKING_PARAM.test(name)) continue;
    const prev = byName.get(name);
    if (prev !== undefined && prev !== value) return null;
    byName.set(name, value);
  }
  for (const name of COUNTRY_PARAMS) {
    const value = byName.get(name);
    if (value !== undefined && /^[A-Za-z]{2}$/.test(value.trim())) {
      byName.set(name, value.trim().toUpperCase());
    }
  }
  const headerLang = typeof languageHeader === 'string'
    && LANG_RE.test(languageHeader.trim())
    ? languageHeader.trim().toLowerCase() : null;
  const paramLang = byName.get('lang');
  if (headerLang && paramLang !== undefined
      && paramLang.trim().toLowerCase() !== headerLang) return null;
  if (headerLang && paramLang === undefined) byName.set('lang', headerLang);
  const query = [...byName.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join('&');
  return `${url.origin}${url.pathname}${query ? `?${query}` : ''}`;
}

// Paths that must never enter a shared cache even if a route bug marks
// the response public. Belt over the response-header gate, not a
// substitute for it: public browse/detail/search/meta stay cacheable.
// (/api/coins, /api/wallet, /api/missions are removed S06 surfaces kept
// here defensively so their 410s are never shared-cached either.)
const PRIVATE_PATH_PREFIXES = Object.freeze([
  '/api/auth/', '/api/admin/', '/api/users/me', '/api/coins',
  '/api/wallet', '/api/chat', '/api/notifications', '/api/missions',
  '/api/search/saved', '/api/search/history', '/api/search/save',
  '/api/favorites', '/api/following', '/api/blocks', '/api/reports',
  '/api/support', '/api/kyc', '/api/media/upload', '/api/cloudinary/',
  '/api/locations/admin', '/api/seo/indexnow/resubmit-all',
  '/api/seller-entities/mine',
]);
export function isPrivateCachePath(pathname) {
  if (typeof pathname !== 'string') return true;
  return PRIVATE_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix));
}

function listingIdFromPath(pathname) {
  const detail = /^\/api\/listings\/([^/]+)$/.exec(pathname);
  const sub = /^\/api\/listings\/([^/]+)\/(similar|comments|questions)$/.exec(pathname);
  const raw = detail?.[1] ?? sub?.[1] ?? null;
  if (!raw) return null;
  let id;
  try { id = decodeURIComponent(raw); } catch { return null; }
  return ID_RE.test(id) ? id : null;
}

/**
 * Cache-Tag values for a public response, assigned centrally by the
 * router so every variant of a URL carries identical tags (a Workers
 * Cache requirement). Empty array = TTL-only, no tag purge.
 */
export function cacheTagsFor(pathname, country) {
  if (typeof pathname !== 'string') return [];
  const cc = typeof country === 'string' && COUNTRY_RE.test(country)
    ? country : null;
  if (pathname === '/api/meta/countries' || pathname === '/api/locations/countries') {
    return ['taxonomy-all'];
  }
  if (pathname === '/api/meta/categories' || pathname === '/api/locations/children') {
    return cc ? [`taxonomy-${cc}`] : [];
  }
  const listingId = listingIdFromPath(pathname);
  if (listingId) return [`listing-${listingId}`];
  if (cc && (pathname === '/api/listings'
      || pathname === '/api/search/suggest' || pathname === '/api/discovery/listings'
      || pathname === '/api/agent/search')) {
    return [`listings-${cc}`];
  }
  // S32b free entities + free section: entity mutations purge
  // entities-<cc>; listing mutations already purge listings-<cc>,
  // which both surfaces also carry (their listing rows change).
  if (cc && pathname !== '/api/seller-entities/mine'
      && (pathname === '/api/seller-entities'
        || /^\/api\/seller-entities\/[^/]+$/.test(pathname))) {
    return [`entities-${cc}`, `listings-${cc}`];
  }
  if (cc && pathname === '/api/free-section') {
    return [`free-${cc}`, `listings-${cc}`];
  }
  return [];
}

const LISTING_MUTATION = /^\/api\/listings\/([^/]+)(?:\/(pause|resume|renew|mark-sold|republish|publish|moderate))?$/;
const TAXONOMY_MUTATION = /^\/api\/(locations\/admin|categories\/admin|admin\/(categories|locations))\b/;

/**
 * Tags to purge after a successful mutation, or [] when the write does
 * not affect a tagged public read. country/id come from the mutation
 * response body when the router could read them; without a known
 * country every country's list tag is purged (lists refill cheaply,
 * publish rate is far below read rate, and a stale list in the wrong
 * country is worse than a cold one).
 */
export function purgeTagsForMutation(method, pathname, known) {
  const m = typeof method === 'string' ? method.toUpperCase() : '';
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return [];
  if (typeof pathname !== 'string') return [];
  const country = known && typeof known === 'object'
    && typeof known.country === 'string' && COUNTRY_RE.test(known.country)
    ? known.country : null;
  const listTags = country
    ? [`listings-${country}`]
    : SUPPORTED_COUNTRIES.map((cc) => `listings-${cc}`);
  if (m === 'POST' && pathname === '/api/listings') {
    const id = known && typeof known === 'object'
      && typeof known.id === 'string' && ID_RE.test(known.id) ? known.id : null;
    return id ? [`listing-${id}`, ...listTags] : listTags;
  }
  const match = LISTING_MUTATION.exec(pathname);
  if (match && (m === 'PUT' || m === 'PATCH' || m === 'DELETE' || m === 'POST')) {
    let id = null;
    try { id = decodeURIComponent(match[1]); } catch { id = null; }
    const tags = id && ID_RE.test(id) ? [`listing-${id}`] : [];
    return [...tags, ...listTags];
  }
  // S32b entity mutations (create/invite/respond/remove/attach)
  // refresh the entity directory + pages of that country.
  if (pathname === '/api/seller-entities'
      || pathname.startsWith('/api/seller-entities/')) {
    return country
      ? [`entities-${country}`]
      : SUPPORTED_COUNTRIES.map((cc) => `entities-${cc}`);
  }
  if (TAXONOMY_MUTATION.test(pathname)) {
    return country
      ? [`taxonomy-${country}`, 'taxonomy-all']
      : [...SUPPORTED_COUNTRIES.map((cc) => `taxonomy-${cc}`), 'taxonomy-all'];
  }
  return [];
}

/**
 * Exact Cache-API keys a listing mutation should delete locally.
 * caches.default is per-datacenter and keyed by full URL, so only the
 * canonical detail variants the clients actually mint can be named:
 * country_code|country x 7 countries x lang ar|en|absent. List/search
 * variants are unnameable and bounded by the 60s listings TTL instead.
 */
export function localInvalidationKeys(origin, listingId) {
  if (typeof origin !== 'string' || !/^https?:\/\/[^/]+$/.test(origin)) return [];
  if (typeof listingId !== 'string' || !ID_RE.test(listingId)) return [];
  const keys = [];
  for (const cc of SUPPORTED_COUNTRIES) {
    for (const param of ['country_code', 'country']) {
      for (const lang of [null, 'ar', 'en']) {
        // Sorted-param order must match normalizeCacheKey output.
        const pairs = [[param, cc]];
        if (lang) pairs.push(['lang', lang]);
        pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        const query = pairs.map(([n, v]) => `${n}=${v}`).join('&');
        keys.push(`${origin}/api/listings/${encodeURIComponent(listingId)}?${query}`);
      }
    }
  }
  return keys;
}

/**
 * RFC 9110 If-None-Match evaluation for conditional revalidation
 * (perf audit 2026-12-30). Public JSON previously carried no ETag,
 * so every browser/mobile revalidation after max-age re-downloaded
 * the full body. Weak comparison: `W/` prefixes are ignored, `*`
 * matches any current representation, and a comma list matches if
 * any member does. Malformed/oversized headers never match (the
 * client simply gets the full 200, never a wrong 304).
 */
export function etagMatches(ifNoneMatch, etag) {
  if (typeof ifNoneMatch !== 'string' || typeof etag !== 'string') {
    return false;
  }
  if (ifNoneMatch.length === 0 || ifNoneMatch.length > 4096) return false;
  const current = etag.trim().replace(/^W\//, '');
  if (!/^"[^"]{1,256}"$/.test(current)) return false;
  for (const part of ifNoneMatch.split(',')) {
    const candidate = part.trim().replace(/^W\//, '');
    if (candidate === '*') return true;
    if (candidate === current) return true;
  }
  return false;
}
