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
// Key-size bounds (search-cache slice 2027-01-01): a shared-cache key
// is minted per distinct filter combination, so unbounded param
// counts / value lengths let anyone pollute the cache with junk
// variants and evict real browse pages. Past the caps the request
// simply renders unshared (still correct, just uncached).
export const MAX_CACHE_KEY_PARAMS = 32;
export const MAX_CACHE_KEY_LENGTH = 2048;
const MAX_PARAM_NAME_LENGTH = 64;
const MAX_PARAM_VALUE_LENGTH = 1024;
// Integer filter params whose handlers parse numerically and echo
// numbers, so leading zeros are the same variant (limit=024 == 24).
const INT_PARAMS = new Set(['limit', 'page', 'skip', 'offset']);
// Decimal price bounds parsed to minor units; 100.50 == 100.5.
const DECIMAL_PARAMS = new Set(
  ['min_price', 'max_price', 'price_min', 'price_max']);
// Browse boolean filters (boolParam law in listings-routes): absent,
// '' , '0' and 'false' are one variant; '1' and 'true' are the other.
// Scoped to /api/listings -- other handlers may read '' differently.
const BROWSE_BOOL_PARAMS = new Set([
  'facets', 'verified_only', 'phone_verified_only',
  'seller_verified_only', 'confirmed_deals_only', 'has_real_price',
  'photo_only', 'has_video',
]);
const GEO_PARAMS = ['lat', 'lng', 'latitude', 'longitude'];

/**
 * Browse carrying the viewer's precise coordinates (nearest/farthest
 * sort, relevance proximity): the body embeds distance_km computed
 * from that exact point, and the URL itself is personal location.
 * Such responses must never enter a shared cache (unbounded variant
 * pollution + precise location stored in a shared key); the router
 * downgrades them to private and normalizeCacheKey refuses a key.
 */
export function isPreciseGeoSearch(pathname, searchParams) {
  if (pathname !== '/api/listings' || !searchParams
      || typeof searchParams.get !== 'function') return false;
  return GEO_PARAMS.some((name) => {
    const value = searchParams.get(name);
    return typeof value === 'string' && value.trim() !== '';
  });
}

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
  if (isPreciseGeoSearch(url.pathname, url.searchParams)) return null;
  const semi = semiStaticEntry(url.pathname);
  const byName = new Map();
  for (const [name, value] of url.searchParams.entries()) {
    if (TRACKING_PARAM.test(name)) continue;
    // Semi-static variant-minting guard (D1/KV budget 2027-01-01):
    // only params the audited handler actually reads may enter the
    // key. A junk ?x=1 previously minted a fresh origin render plus
    // a KV write per distinct value on every taxonomy surface.
    // Country aliases and lang are handled below for every entry.
    if (semi && !COUNTRY_PARAMS.has(name) && name !== 'lang'
        && !semi.params.includes(name)) continue;
    if (name.length > MAX_PARAM_NAME_LENGTH
        || value.length > MAX_PARAM_VALUE_LENGTH) return null;
    const prev = byName.get(name);
    // Semi-static handlers dup-check several params (lang, brand,
    // model, category...): a repeated param is a 400 there, so it
    // must never share the single-param 200 variant's key.
    if (prev !== undefined && (semi || prev !== value)) return null;
    byName.set(name, value);
    if (byName.size > MAX_CACHE_KEY_PARAMS) return null;
  }
  // Country aliases are one variant: every country resolver reads
  // country/country_code/cc identically and bodies echo the resolved
  // code, so country=EG, cc=eg and country_code=EG share one key.
  // Aliases that disagree are ambiguous and never shared.
  const aliasValues = new Set();
  for (const name of COUNTRY_PARAMS) {
    const value = byName.get(name);
    if (value !== undefined && /^[A-Za-z]{2}$/.test(value.trim())) {
      aliasValues.add(value.trim().toUpperCase());
    }
  }
  if (aliasValues.size > 1) return null;
  if (aliasValues.size === 1) {
    for (const name of COUNTRY_PARAMS) byName.delete(name);
    byName.set('country_code', [...aliasValues][0]);
  }
  for (const [name, value] of [...byName.entries()]) {
    if (INT_PARAMS.has(name) && /^\d+$/.test(value)) {
      byName.set(name, value.replace(/^0+(?=\d)/, ''));
    } else if (DECIMAL_PARAMS.has(name)
        && /^\d+(\.\d+)?$/.test(value)) {
      const [whole, fraction = ''] = value.split('.');
      const cleanWhole = whole.replace(/^0+(?=\d)/, '');
      const cleanFraction = fraction.replace(/0+$/, '');
      byName.set(name,
        cleanFraction ? `${cleanWhole}.${cleanFraction}` : cleanWhole);
    } else if (url.pathname === '/api/listings'
        && BROWSE_BOOL_PARAMS.has(name)) {
      if (value === 'true' || value === '1') byName.set(name, '1');
      else if (value === 'false' || value === '0' || value === '') {
        byName.delete(name);
      }
      // Any other value is the handler's 400: keep it verbatim so it
      // can never collide with a cached 200 variant.
    }
  }
  if (semi) {
    // Canonicalize semi-static params to the handler's effective
    // variant: values the handler treats identically share one key,
    // values it 400s on never share a 200 variant's key (null).
    // No semi-static handler reads the language header, so it is
    // ignored here instead of fragmenting variants.
    if (semi.countryIndependent) {
      for (const name of COUNTRY_PARAMS) byName.delete(name);
    }
    const lang = canonicalSemiLang(semi.langMode, byName.get('lang'));
    if (lang === null) return null;
    if (lang === '') byName.delete('lang');
    else byName.set('lang', lang);
    // category/category_key are aliases in phase7 categoryParam:
    // equal values are one variant, differing values are its 400.
    const cat = byName.get('category');
    const catKey = byName.get('category_key');
    if (cat !== undefined && catKey !== undefined && cat !== catKey) {
      return null;
    }
    if (catKey !== undefined) {
      byName.delete('category_key');
      byName.set('category', catKey);
    }
    // Only params whose handler maps '' to absent; slug params
    // (city_id/subcategory/category) 400 on '' and keep it verbatim.
    for (const name of ['parent_id', 'brand', 'model', 'city']) {
      if (byName.get(name) === '') byName.delete(name);
    }
    if (byName.has('view') && byName.get('view') !== 'summary') {
      byName.delete('view');
    }
    const level = byName.get('level');
    if (level !== undefined) {
      const levels = [...new Set(level.split(',')
        .map((x) => x.trim()).filter(Boolean))].sort();
      if (levels.length) byName.set('level', levels.join(','));
      else byName.delete('level');
    }
    const q = byName.get('q');
    if (q !== undefined) {
      const trimmed = q.trim().slice(0, 200);
      if (trimmed) byName.set('q', trimmed);
      else byName.delete('q');
    }
  } else {
    const headerLang = typeof languageHeader === 'string'
      && LANG_RE.test(languageHeader.trim())
      ? languageHeader.trim().toLowerCase() : null;
    const paramLang = byName.get('lang');
    if (headerLang && paramLang !== undefined
        && paramLang.trim().toLowerCase() !== headerLang) return null;
    if (headerLang && paramLang === undefined) byName.set('lang', headerLang);
  }
  const query = [...byName.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join('&');
  const key = `${url.origin}${url.pathname}${query ? `?${query}` : ''}`;
  return key.length <= MAX_CACHE_KEY_LENGTH ? key : null;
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

const LISTING_SUB_RE =
  /^\/api\/listings\/([^/]+)\/(similar|comments|questions|neighbors|share-pack|price-history)$/;

function listingIdFromPath(pathname) {
  const detail = /^\/api\/listings\/([^/]+)$/.exec(pathname);
  const sub = LISTING_SUB_RE.exec(pathname);
  const raw = detail?.[1] ?? sub?.[1] ?? null;
  if (!raw || raw === 'by-slug') return null;
  let id;
  try { id = decodeURIComponent(raw); } catch { return null; }
  return ID_RE.test(id) ? id : null;
}

// Canonical SEO surfaces carry the country in the PATH (/{cc}/...),
// never in a query param, so the router's explicit-country gate and
// cacheTagsFor both missed them: sitemap/robots/llms/feed and the
// listing/category/city HTML pages were never Cache-API/coalescing
// eligible and carried no purge tag, so every crawler re-fetch past
// the 60s s-maxage re-ran their aggregate scans in D1 (sitemap index
// alone: COUNT + landing GROUP BY + MAX + seller EXISTS, each
// scanning every active listing of the country). Only the audited
// phase7 SEO shapes below resolve a path country; app/private
// /{cc}/... routes never do.
const SEO_PATH_RE = new RegExp(
  '^/([a-z]{2})(?:/(?:sitemap\\.xml|robots\\.txt|llms(?:-full)?\\.txt'
  + '|feed\\.(?:xml|atom)|sitemaps/[^/]+(?:/[^/]+)?'
  + '|(?:listing|category|city|guides|model|market|jobs|compare)'
  + '(?:/[^/]+){0,3}))$');
export function seoPathCountry(pathname) {
  if (typeof pathname !== 'string' || pathname.length > 512) return null;
  const m = SEO_PATH_RE.exec(pathname);
  if (!m) return null;
  const cc = (m[1] ?? '').toUpperCase();
  return SUPPORTED_COUNTRIES.includes(cc) ? cc : null;
}

/**
 * Cache-Tag values for a public response, assigned centrally by the
 * router so every variant of a URL carries identical tags (a Workers
 * Cache requirement). Empty array = TTL-only, no tag purge.
 */
export function cacheTagsFor(pathname, country) {
  if (typeof pathname !== 'string') return [];
  const cc = (typeof country === 'string' && COUNTRY_RE.test(country)
    ? country : null) ?? seoPathCountry(pathname);
  // SEO/sitemap surfaces change on listing writes in their country:
  // the listings-<cc> tag a publish/edit/delete already purges is
  // what makes their longer edge TTL safe (see phase7 textResponse).
  // Bare (unprefixed) sitemap/robots are country-independent bodies.
  if (pathname === '/sitemap.xml' || pathname === '/robots.txt'
      || pathname === '/sitemaps/global.xml') {
    return SUPPORTED_COUNTRIES.map((c) => `listings-${c}`);
  }
  if (cc && seoPathCountry(pathname) === cc) {
    return [`listings-${cc}`];
  }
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
  if (listingId) {
    // similar/neighbors embed OTHER listings, so a publish/delete
    // anywhere in the country can change them: carry the country
    // list tag too. Detail/comments/questions/share-pack/
    // price-history change only with this listing.
    const sub = LISTING_SUB_RE.exec(pathname)?.[2];
    if (cc && (sub === 'similar' || sub === 'neighbors')) {
      return [`listing-${listingId}`, `listings-${cc}`];
    }
    return [`listing-${listingId}`];
  }
  // by-slug detail: the slug is not the id a mutation purge names,
  // so the country list tag is the only purge that can reach it.
  if (cc && /^\/api\/listings\/by-slug\/[^/]+$/.test(pathname)) {
    return [`listings-${cc}`];
  }
  if (cc && (pathname === '/api/listings'
      || pathname === '/api/search/suggest' || pathname === '/api/discovery/listings'
      || pathname === '/api/agent/search'
      // Map pins, seller store search/facets and the seller profile
      // (active_listings count) all change on listing writes.
      || pathname === '/api/listings/map/nearby'
      || /^\/api\/sellers\/[^/]+(\/listings)?$/.test(pathname))) {
    return [`listings-${cc}`];
  }
  // Market/SEO aggregates change on listing writes: carry the
  // country list tag so the edge copy refreshes on publish (the
  // semi-static memory copy is TTL-bounded instead).
  if (cc && (/^\/api\/market\/(heat(\/top)?|price-trend|season)$/
        .test(pathname)
      || /^\/api\/seo\/(price-guides|answer|market-report)$/
        .test(pathname))) {
    return [`listings-${cc}`];
  }
  // /api/search/trending deliberately carries no tag: it changes with
  // search events, not listing writes, and its longer meta TTL is
  // the bound (a listing purge must not cold-start it).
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

// archive/restore/relist/copy were missing: an archived listing
// stayed in cached browse and a copied/restored one stayed absent
// until TTL. reveal-contact/contact are deliberately absent --
// revealing a phone changes no public body and must not cold-start
// the country's lists.
// boost (earned upgrade spend/cancel) changes ordering + badge in
// browse/detail; comments/questions change the detail sub-resources
// carrying listing-<id>. Media delete changes listing imagery but
// names only the media id, so it purges the country lists (detail
// variants are TTL-bounded). listing-comments/{id} edit/moderate
// names the comment, not the listing: country lists are the only
// purge that can reach comment-bearing surfaces.
const LISTING_MUTATION = /^\/api\/listings\/([^/]+)(?:\/(pause|resume|renew|mark-sold|republish|publish|moderate|archive|restore|relist|copy|boost|comments|questions))?$/;
const COMMENT_MUTATION = /^\/api\/listing-comments\/[^/]+(\/moderate)?$/;
const MEDIA_MUTATION = /^\/api\/media\/[^/]+$/;
const TAXONOMY_MUTATION = /^\/api\/(locations\/admin|categories\/admin|admin\/(categories|locations))\b/;
// Admin writes that change public visibility (approve/reject/delete/
// bulk/demo/appeal reinstate, seller ban/unban/erase, verification
// badges in cards). Without these a rejected or banned seller's
// listings survived in the front cache until TTL+SWR expiry.
const ADMIN_LISTING_ACTION =
  /^\/api\/admin\/listings\/([^/]+)\/(approve|reject)$/;
const ADMIN_LISTING_DELETE = /^\/api\/admin\/listings\/([^/]+)$/;
const ADMIN_LISTS_MUTATION = new RegExp(
  '^/api/admin/(?:listings/(?:bulk-delete|bulk-hide|appeals/[^/]+/decide)'
  + '|demo-listings'
  + '|users/[^/]+/(?:ban|unban|erase'
  + '|identity-verification|licence-verification))$');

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
  if (COMMENT_MUTATION.test(pathname)
      && (m === 'PUT' || m === 'PATCH' || m === 'DELETE' || m === 'POST')) {
    return listTags;
  }
  if (m === 'DELETE' && MEDIA_MUTATION.test(pathname)
      && pathname !== '/api/media/upload') {
    return listTags;
  }
  const adminAction = ADMIN_LISTING_ACTION.exec(pathname);
  const adminDelete = m === 'DELETE'
    ? ADMIN_LISTING_DELETE.exec(pathname) : null;
  if ((adminAction && m === 'POST') || adminDelete) {
    let id = null;
    try {
      id = decodeURIComponent((adminAction ?? adminDelete)[1]);
    } catch { id = null; }
    const tags = id && ID_RE.test(id) ? [`listing-${id}`] : [];
    return [...tags, ...listTags];
  }
  if (ADMIN_LISTS_MUTATION.test(pathname)
      && (m === 'POST' || m === 'PUT' || m === 'DELETE')) {
    return listTags;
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
      // 'banner' is the key the panel actually saves (site_banner is
      // the canonical row); catalog/countries/lifecycle now feed the
      // taxonomy-tagged meta reads, so their saves purge it too.
      || /^\/api\/admin\/controls\/(theme|feature_flags|site_banner|banner|catalog|countries|lifecycle|moderation)$/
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
 * Exact Cache-API keys for the nameable SEO surfaces of the given
 * countries (the canonical no-query forms crawlers fetch). The
 * front Workers Cache is purged by the listings-<cc> tag; this
 * datacenter's Cache API is keyed by URL, so a listing mutation
 * deletes these directly instead of leaving the sitemap/feed copy
 * to its (now longer) TTL. Deeper sitemap pages and per-listing
 * HTML variants are unnameable here and stay TTL/tag bounded.
 */
export function seoLocalInvalidationKeys(origin, countries) {
  if (typeof origin !== 'string' || !/^https?:\/\/[^/]+$/.test(origin)) {
    return [];
  }
  if (!Array.isArray(countries)) return [];
  const keys = [`${origin}/sitemap.xml`, `${origin}/robots.txt`,
    `${origin}/sitemaps/global.xml`];
  for (const cc of countries) {
    if (typeof cc !== 'string' || !SUPPORTED_COUNTRIES.includes(cc)) {
      continue;
    }
    const p = `${origin}/${cc.toLowerCase()}`;
    keys.push(`${p}/sitemap.xml`, `${p}/sitemaps/static.xml`,
      `${p}/sitemaps/listings/1.xml`, `${p}/sitemaps/landings/1.xml`,
      `${p}/sitemaps/sellers/1.xml`, `${p}/feed.xml`, `${p}/feed.atom`,
      `${p}/llms.txt`, `${p}/llms-full.txt`);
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
// bypasses them on every request, so /api/meta/categories re-scanned
// ~20,100 taxonomy_options rows in D1 per page load (2,266 returned;
// the pre-0082 index could not range on kind) and the free-plan 5M
// rows-read/day cap burned on data that changes only on admin/seed
// edits. The paths below are audited user-independent (handlers
// resolve country/lang only, never the actor), so the router may
// serve one shared copy to credentialed and anonymous readers alike
// -- stored from an origin 200 with no set-cookie, keyed by pathname
// + canonical query (country + lang inside it). Anything not listed
// here keeps the old anonymous-only law.
//
// Each entry also names the ONLY query params its handler reads
// (normalizeCacheKey drops the rest, so junk params cannot mint
// origin renders or KV writes) and how lang canonicalizes:
//   supported: exact ar/en/ur/hi/bn/fr, anything else is the
//     handler's 400 and never shares a key;
//   categories: handler slices a lowercase xx[-YY] to xx and falls
//     back to ar otherwise; unsupported xx labels fall back to ar;
//   brandmodel: exact supported, else ar (handler fallback);
//   children: lang validated but unused -- valid values drop out,
//     invalid shapes are the handler's 400;
//   phase7: ctxOf 400s on lang outside [A-Za-z-]{1,16}; effective
//     lang is en only for exactly 'en' (static pages: en* prefix);
//   ignore: handler never reads lang.
export const SUPPORTED_LANGS = Object.freeze(
  ['ar', 'en', 'ur', 'hi', 'bn', 'fr']);
const SEMI_STATIC = Object.freeze([
  // [pattern, freshSeconds, staleSeconds, countryIndependent, kv,
  //  params, langMode]
  // kv=true only where the variant set is bounded (country x lang x
  // small enums) or junk values 400/404/fallback instead of storing
  // a 200: distinct-id/free-text variants get isolate memory + edge
  // cache only, so they can never burn the KV free-tier 1,000
  // writes/day. The router additionally keeps locations/children
  // parent_id/cursor/q variants memory-only (see index.ts).
  [/^\/api\/meta\/countries$/, 21600, 86400, true, true, [], 'ignore'],
  // category=<root slug> scopes the tree + option read server-side;
  // it MUST be in the key or a scoped body would serve as the full
  // tree (and vice versa). Unknown slugs 400, so KV variants stay
  // bounded by real roots x country x lang.
  [/^\/api\/meta\/categories$/, 21600, 86400, false, true,
    ['parent_id', 'view', 'category'], 'categories'],
  [/^\/api\/locations\/children$/, 21600, 86400, false, true,
    ['parent_id', 'limit', 'level', 'q', 'cursor'], 'children'],
  [/^\/api\/locations\/(get|path)\/[^/]+$/, 21600, 86400, false, false,
    [], 'supported'],
  [/^\/api\/meta\/catalog\/[^/]+$/, 21600, 86400, false, true,
    ['brand', 'model'], 'supported'],
  [/^\/api\/meta\/(car-models|car-trims|phone-models|phone-variants)$/,
    21600, 86400, false, true, ['brand', 'model'], 'brandmodel'],
  [/^\/api\/static-pages\/[^/]+$/, 21600, 86400, false, true,
    [], 'static'],
  // Admin-control surfaces change by owner action and are purged on
  // that mutation (below); short fresh window bounds any missed purge.
  [/^\/api\/meta\/(feature-flags|theme)$/, 300, 3600, false, true,
    [], 'ignore'],
  [/^\/api\/site\/banner$/, 60, 3600, false, true, [], 'ignore'],
  // Market/SEO aggregates (verified user-independent: phase7 ctxOf
  // resolves country/lang only; aggregates read public listings).
  // Category/city values are free-form slugs -- a junk slug still
  // 200s with empty aggregates -- so these are memory-only; the
  // fresh TTL bounds staleness (no mutation purge names them).
  [/^\/api\/market\/heat(\/top)?$/, 900, 3600, false, false,
    ['category', 'category_key', 'city', 'city_id', 'limit'], 'phase7'],
  [/^\/api\/market\/price-trend$/, 3600, 86400, false, false,
    ['category', 'category_key', 'subcategory', 'city', 'months'],
    'phase7'],
  [/^\/api\/market\/season$/, 3600, 86400, false, false,
    ['category', 'category_key'], 'phase7'],
  [/^\/api\/seo\/(price-guides|answer|market-report)$/, 3600, 86400,
    false, false, ['category', 'category_key'], 'phase7'],
  // Trending: limit clamps to 1..20, so variants are bounded
  // (7 countries x ~21 limits) and KV-safe.
  [/^\/api\/search\/trending$/, 300, 3600, false, true,
    ['limit'], 'ignore'],
]);

function semiStaticEntry(pathname) {
  if (typeof pathname !== 'string' || pathname.length > 512) return null;
  if (isPrivateCachePath(pathname)) return null;
  for (const [pattern, fresh, stale, independent, kv, params, langMode]
    of SEMI_STATIC) {
    if (pattern.test(pathname)) {
      return { freshSeconds: fresh, staleSeconds: stale,
        countryIndependent: independent, kv, params, langMode };
    }
  }
  return null;
}

export function semiStaticPolicy(pathname) {
  const entry = semiStaticEntry(pathname);
  if (!entry) return null;
  return { freshSeconds: entry.freshSeconds,
    staleSeconds: entry.staleSeconds,
    countryIndependent: entry.countryIndependent, kv: entry.kv };
}

// Canonical lang for a semi-static variant: '' = drop from key,
// null = handler 400 shape, never share. Absent lang is the
// handler default (ar, or unused) and drops out so ?lang=ar and
// no-lang are one variant.
function canonicalSemiLang(mode, raw) {
  if (raw === undefined) return '';
  switch (mode) {
    case 'ignore':
      return '';
    case 'supported':
      if (!SUPPORTED_LANGS.includes(raw)) return null;
      return raw === 'ar' ? '' : raw;
    case 'brandmodel': {
      const lang = SUPPORTED_LANGS.includes(raw) ? raw : 'ar';
      return lang === 'ar' ? '' : lang;
    }
    case 'categories': {
      const sliced = /^[a-z]{2}(-[A-Za-z]{2})?$/.test(raw)
        ? raw.slice(0, 2) : 'ar';
      const lang = SUPPORTED_LANGS.includes(sliced) ? sliced : 'ar';
      return lang === 'ar' ? '' : lang;
    }
    case 'children':
      return /^[a-z]{2}(-[A-Za-z]{2})?$/.test(raw) ? '' : null;
    case 'phase7':
      if (!/^[A-Za-z-]{1,16}$/.test(raw)) return null;
      return raw.toLowerCase() === 'en' ? 'en' : '';
    case 'static': {
      if (!/^[A-Za-z-]{1,16}$/.test(raw)) return null;
      const lower = raw.trim().toLowerCase();
      return lower === 'en' || lower.startsWith('en-') ? 'en' : '';
    }
    default:
      return null;
  }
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
  if (pathname === '/api/admin/controls/site_banner'
      || pathname === '/api/admin/controls/banner') {
    return [`${p}/api/site/banner`];
  }
  if (pathname === '/api/admin/controls/catalog') {
    return [`${p}/api/meta/categories`];
  }
  if (pathname === '/api/admin/controls/countries') {
    return [`${p}/api/meta/countries`];
  }
  if (pathname === '/api/admin/controls/lifecycle') {
    return [`${p}/api/meta/lifecycle`];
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
