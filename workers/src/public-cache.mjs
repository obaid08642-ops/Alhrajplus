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
  if (pathname === '/api/meta/countries') {
    return ['taxonomy-all'];
  }
  if (pathname === '/api/meta/categories' || pathname === '/api/locations/children'
      || /^\/api\/locations\/(get|path)\/[^/]+$/.test(pathname)
      || /^\/api\/meta\/catalog\/[^/]+$/.test(pathname)
      || /^\/api\/meta\/(car-models|car-trims|phone-models|phone-variants)$/
        .test(pathname)
      || /^\/api\/static-pages\/[^/]+$/.test(pathname)
      || pathname === '/api/meta/feature-flags'
      || pathname === '/api/meta/theme'
      || pathname === '/api/site/banner') {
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
  // Admin-control edits (theme/flags/banner/static pages) purge the
  // same taxonomy tag their public reads carry.
  if (pathname === '/api/admin/theme'
      || pathname === '/api/admin/feature-flags'
      || /^\/api\/admin\/controls\/(theme|feature_flags|site_banner)$/
        .test(pathname)
      || pathname === '/api/admin/seo'
      || pathname.startsWith('/api/admin/seo/')) {
    return country
      ? [`taxonomy-${country}`]
      : SUPPORTED_COUNTRIES.map((cc) => `taxonomy-${cc}`);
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

// --- Semi-static KV/memory layer (D1 daily-limit slice 2027-01-01) ---
//
// The edge layers above only serve ANONYMOUS explicit-country GETs:
// a logged-in web user (session cookie) or mobile Bearer client
// bypasses them on every request, so /api/meta/categories re-read
// up to 8,000 taxonomy_options rows from D1 per page load and the
// free-plan 5M rows-read/day cap burned on data that changes only
// on admin/seed edits. The paths below are audited user-independent
// (handlers resolve country/lang only, never the actor), so the
// router may serve one shared copy to credentialed and anonymous
// readers alike -- stored from an origin 200 with no set-cookie,
// keyed by pathname + canonical query (country + lang inside it).
// Anything not listed here keeps the old anonymous-only law.
const SEMI_STATIC = Object.freeze([
  // [pattern, freshSeconds, staleSeconds, countryIndependent, kv]
  // kv=false variants are unbounded (per-id location pages): they
  // get isolate memory + edge cache only, so distinct-id traffic
  // can never burn the KV free-tier 1,000 writes/day. The router
  // also skips KV for locations/children?q= search variants.
  [/^\/api\/meta\/countries$/, 21600, 86400, true, true],
  [/^\/api\/meta\/categories$/, 21600, 86400, false, true],
  [/^\/api\/locations\/children$/, 21600, 86400, false, true],
  [/^\/api\/locations\/(get|path)\/[^/]+$/, 21600, 86400, false, false],
  [/^\/api\/meta\/catalog\/[^/]+$/, 21600, 86400, false, true],
  [/^\/api\/meta\/(car-models|car-trims|phone-models|phone-variants)$/,
    21600, 86400, false, true],
  [/^\/api\/static-pages\/[^/]+$/, 21600, 86400, false, true],
  // Admin-control surfaces change by owner action and are purged on
  // that mutation (below); short fresh window bounds any missed purge.
  [/^\/api\/meta\/(feature-flags|theme)$/, 300, 3600, false, true],
  [/^\/api\/site\/banner$/, 60, 3600, false, true],
]);

export function semiStaticPolicy(pathname) {
  if (typeof pathname !== 'string' || pathname.length > 512) return null;
  if (isPrivateCachePath(pathname)) return null;
  for (const [pattern, fresh, stale, independent, kv] of SEMI_STATIC) {
    if (pattern.test(pathname)) {
      return { freshSeconds: fresh, staleSeconds: stale,
        countryIndependent: independent, kv };
    }
  }
  return null;
}

// KV key for one semi-static variant. canonicalUrl comes from
// normalizeCacheKey (sorted params, tracking dropped, country
// uppercased, header lang folded in), so country+lang+version are
// all in the key. Oversized variants are simply not KV-cached
// (KV keys cap at 512 bytes) instead of risking a truncated alias.
export const SEMI_STATIC_KEY_PREFIX = 'd1cache:v1:';
export function semiStaticCacheKey(pathname, canonicalUrl) {
  if (!semiStaticPolicy(pathname)) return null;
  if (typeof canonicalUrl !== 'string') return null;
  let url;
  try { url = new URL(canonicalUrl); } catch { return null; }
  if (url.pathname !== pathname) return null;
  const key = `${SEMI_STATIC_KEY_PREFIX}${pathname}${url.search}`;
  return key.length <= 450 ? key : null;
}

// KV/memory prefixes an admin mutation must drop. Deleting every
// country/lang variant of the affected pathname is deliberate: the
// variant count is small, refill is one origin read per variant,
// and a missed variant would serve pre-edit taxonomy for hours.
export function semiStaticInvalidationPrefixes(method, pathname) {
  const m = typeof method === 'string' ? method.toUpperCase() : '';
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return [];
  if (typeof pathname !== 'string') return [];
  const p = SEMI_STATIC_KEY_PREFIX;
  if (/^\/api\/locations\/admin\b/.test(pathname)) {
    return [`${p}/api/locations/`];
  }
  if (pathname === '/api/admin/theme'
      || pathname === '/api/admin/controls/theme') {
    return [`${p}/api/meta/theme`];
  }
  if (pathname === '/api/admin/feature-flags'
      || pathname === '/api/admin/controls/feature_flags') {
    return [`${p}/api/meta/feature-flags`];
  }
  if (pathname === '/api/admin/controls/site_banner') {
    return [`${p}/api/site/banner`];
  }
  if (pathname === '/api/admin/seo' || pathname.startsWith('/api/admin/seo/')) {
    return [`${p}/api/static-pages/`];
  }
  if (TAXONOMY_MUTATION.test(pathname)) {
    return [`${p}/api/meta/categories`, `${p}/api/meta/countries`,
      `${p}/api/meta/catalog/`, `${p}/api/locations/`];
  }
  return [];
}

// D1 free-plan daily cap classification. When the cap is hit every
// D1 statement throws; surfacing that as a raw 500 internal_error
// (especially on login) reads as a broken site and invites retry
// storms. Recognize only limit/quota-shaped messages -- a generic
// DB error must stay an honest 500, never a fake "try tomorrow".
const D1_LIMIT_RE = /(exceed\w*[^.]{0,80}(limit|quota|rows?\s*read|reads?\b)|daily[^.]{0,40}(limit|quota|cap)|rows?\s*read[^.]{0,40}(limit|exceed)|too many (requests|reads)|rate.?limit|quota[^.]{0,40}(exceed|exhaust))/i;
export function isD1LimitError(err) {
  try {
    const parts = [];
    if (typeof err === 'string') parts.push(err);
    else if (err && typeof err === 'object') {
      for (const key of ['message', 'code', 'name']) {
        const v = err[key];
        if (typeof v === 'string') parts.push(v);
      }
      const cause = err.cause;
      if (cause && typeof cause === 'object'
          && typeof cause.message === 'string') parts.push(cause.message);
    }
    const text = parts.join(' ').slice(0, 1024);
    return text.length > 0 && D1_LIMIT_RE.test(text);
  } catch { return false; }
}

// Seconds until the next UTC midnight (D1 daily counters reset
// then), clamped so Retry-After is always sane.
export function d1LimitRetryAfterSeconds(nowMs) {
  const now = typeof nowMs === 'number' && Number.isFinite(nowMs)
    ? nowMs : Date.now();
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(),
    d.getUTCDate() + 1);
  return Math.min(86400, Math.max(60, Math.ceil((next - now) / 1000)));
}
