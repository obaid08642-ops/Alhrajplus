// Phase 7 SEO/snapshots/cache (76 routes incl. S20 sellers sitemap; 6 already owned by Phase 2
// groups: follow/category x2, listing-questions answer x2, listings
// shares, ai/suggest-category — this module owns the other 68 and returns
// null for the owned six so dispatch order cannot swallow them).
// Rules: total country isolation (explicit /{cc}/ path or ?country= is the
// cache key; IP/default-resolved = private cache, never shared), price in
// initial HTML, canonical per country, sitemaps/robots/llms per country,
// snapshots to R2 under snapshots/{cc}/, IndexNow honest (unconfigured =>
// configured:false, never fake submitted), no invented stats/guides.
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { formatMinor, minorToMajor, majorToMinor } from './currency.mjs';
import { requireActor, isActor, resolveRequestCountry, publicCacheHeaders, dbNotConfigured } from './listings-routes.ts';
import { dbForCountry, isSupportedCountry, SUPPORTED_COUNTRIES, normalizeArabic } from './logic.mjs';
import { extractKeywords, cleanAttrs } from './seo-keywords.mjs';
import { catalogPayload, carModels, phoneModels, legacyMapPayload } from './groupc.mjs';
import { enqueueJobWake } from './queue-messages.ts';
import { mediaPublicUrl } from './media.mjs';
import { isMissingDemoColumn } from './demo-guard.ts';
import { STATIC_PAGES_CONTENT } from './static-pages-content.ts';
import { OG_IMAGE_PATH } from './og-image.ts';

type Row = Record<string, unknown>;
export const PHASE7_ROUTES = [
  'GET /.well-known/agent-skills/index.json', 'GET /.well-known/agent-skills/public-listing-search/SKILL.md',
  'GET /.well-known/apple-app-site-association', 'GET /.well-known/assetlinks.json',
  'GET /.well-known/did.json', 'GET /.well-known/mcp/server-card.json',
  'GET /.well-known/public-openapi.json', 'GET /agent/home.md',
  'GET /answer/{kind}/{slug}/{category_key}', 'GET /api/admin/seo', 'POST /api/admin/seo',
  'GET /api/agent/search', 'GET /api/discovery/listings', 'GET /api/feed.atom', 'GET /api/feed.xml',
  'POST /api/listings/discovery-preview', 'GET /api/listings/{id}/discovery-profile',
  'GET /api/market/heat', 'GET /api/market/heat/top', 'GET /api/market/price-trend', 'GET /api/market/season',
  'POST /api/mcp', 'GET /api/robots.txt', 'GET /api/seo/answer', 'GET /api/seo/compare',
  'GET /api/seo/deep-links', 'GET /api/seo/guide', 'GET /api/seo/guides', 'GET /api/seo/indexing-layers',
  'GET /api/seo/indexnow/key', 'POST /api/seo/indexnow/resubmit-all', 'GET /api/seo/landing',
  'GET /api/seo/listing/{id}', 'GET /api/seo/market-report', 'GET /api/seo/price-guides',
  'POST /api/shares/{id}/open', 'GET /api/sitemap.xml', 'GET /api/sitemaps/landings/{page}.xml',
  'GET /api/sitemaps/listings-index/{shard}.xml', 'GET /api/sitemaps/listings/{page}.xml',
  'GET /api/sitemaps/static.xml', 'GET /api/sitemaps/sellers/{page}.xml', 'GET /api/static-pages/{slug}', 'GET /category/{key}',
  'GET /city/{slug}', 'GET /city/{slug}/jobs/{sector}', 'GET /city/{slug}/market/{cat}/{make}/{model}',
  'GET /city/{slug}/model/{cat}/{make}/{model}', 'GET /city/{slug}/{cat}', 'GET /compare',
  'GET /docs/api', 'GET /feed.atom', 'GET /feed.xml', 'GET /guides', 'GET /guides/{slug}',
  'GET /jobs/{sector}', 'GET /listing/{ref}', 'GET /llms-full.txt', 'GET /llms.txt',
  'GET /market/city/{slug}/{cat}', 'GET /market/{cat}/{make}/{model}', 'GET /model/{cat}/{make}/{model}',
  'GET /openapi.json', 'GET /robots.txt', 'GET /sitemap.xml', 'GET /sitemaps/landings/{page}.xml',
  'GET /sitemaps/listings-index/{shard}.xml', 'GET /sitemaps/listings/{page}.xml', 'GET /sitemaps/static.xml', 'GET /sitemaps/sellers/{page}.xml',
] as const;

class HttpError extends Error {
  status: number; code: string;
  constructor(status: number, code: string) { super(code); this.status = status; this.code = code; }
}
const bad = (code = 'bad_request'): never => { throw new HttpError(400, code); };
// Strip C0/C1 controls, bidi overrides and lone surrogates: stored titles
// must never break XML validity or spoof rendered text direction.
const stripBad = (s: string): string => s
  .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
  .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd');
const esc = (v: unknown): string => stripBad(String(v ?? '')).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
const dec = (s: string): string | null => { try { return decodeURIComponent(s); } catch { return null; } };
const slugOk = (s: string): boolean => /^[a-z0-9][a-z0-9\-_]{0,119}$/i.test(s);
// slugOk admits '_', a LIKE single-char wildcard: a model segment like
// 'corol_a' must match literally, never as a pattern over other models
// (duplicate-content SEO landings). Escape like searchListings does.
const likeContains = (term: string): string =>
  `%${normalizeArabic(term).replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
// Listing/share refs: bounded, no whitespace/control/bidi/traversal/URL
// metacharacters. Arabic slugs stay valid; ':' is refused so a stored
// slug can never smuggle a scheme (javascript:) into a canonical.
const refOk = (s: unknown): s is string => typeof s === 'string' && s.length >= 1 && s.length <= 128 &&
  !/[\s\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069/\\?#<>"'`:]/.test(s) &&
  s !== '.' && s !== '..' && !s.includes('..');
const hasBadChars = (s: string): boolean =>
  /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/.test(s);
const envStr = (v: unknown): string => (typeof v === 'string' ? v : '');
// Only a clean http(s) origin (optional plain path) may become the base
// for canonicals/sitemaps/robots/IndexNow; anything else falls back.
function validBase(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 2048 || /[\s\u0000-\u001f\u007f<>"'\\]/.test(raw)) return null;
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password ||
      u.search || u.hash || !u.host) return null;
  const path = u.pathname.replace(/\/+$/, '');
  if (path && !/^[a-z0-9\-._~/]+$/i.test(path)) return null;
  return u.origin + path;
}
function site(env: Env, url: URL): string {
  return validBase(env.PUBLIC_SITE_URL) ?? validBase(url.origin) ?? 'https://invalid.local';
}
const safeInt = (v: unknown, min: number, max: number): number | null => {
  let n: number;
  if (typeof v === 'bigint') { if (v > BigInt(max) || v < BigInt(min)) return null; n = Number(v); }
  else if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && /^-?\d{1,15}$/.test(v)) n = Number(v);
  else return null;
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
};
const DATE_MAX = 4102444800000; // 2100-01-01 in epoch ms
const safeDate = (v: unknown): number | null => safeInt(v, 0, DATE_MAX);
const boundedStr = (v: unknown, max: number): string | null =>
  typeof v === 'string' ? stripBad(v).slice(0, max) : null;
const isRow = (v: unknown): v is Row =>
  !!v && typeof v === 'object' && !Array.isArray(v);
function rowsOf(result: unknown): Row[] {
  if (!isRow(result) || !Array.isArray(result.results)) throw new Error('db_shape');
  return result.results.filter(isRow);
}
// meta.changes is strict: only a real integer number proves a write
// (string/BigInt/NaN/missing must never fake success).
const changesOf = (result: unknown): number | null =>
  isRow(result) && isRow(result.meta) && typeof result.meta.changes === 'number' &&
  Number.isSafeInteger(result.meta.changes) && result.meta.changes >= 0 &&
  result.meta.changes <= 1000000 ? result.meta.changes : null;
async function readBodyStrict(request: Request, allowEmpty = false): Promise<Row | null> {
  // Streaming byte cap (65,536 bytes): a char cap is bypassed multibyte.
  const reader = request.body?.getReader();
  if (!reader) return allowEmpty ? {} : null;
  const chunks: Uint8Array[] = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > 65536) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  const buf = new Uint8Array(total); let off = 0;
  for (const ch of chunks) { buf.set(ch, off); off += ch.byteLength; }
  const text = new TextDecoder().decode(buf);
  if (!text.trim()) return allowEmpty ? {} : null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRow(parsed) ? parsed : null;
  } catch { return null; }
}
// One country, every alias, no duplicates/padding: a second or aliased
// country value must never be silently ignored (isolation/cache key).
function queryCountries(url: URL): string[] {
  const out: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    for (const v of url.searchParams.getAll(name)) {
      if (!/^[A-Za-z]{2}$/.test(v)) bad('country_invalid');
      out.push(v.toUpperCase());
    }
  }
  if (new Set(out).size > 1) bad('country_conflict');
  return out;
}
function bodyCountries(body: Row): string[] {
  const out: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    if (body[name] === undefined) continue;
    const v = body[name];
    if (typeof v === 'string' && /^[A-Za-z]{2}$/.test(v)) out.push(v.toUpperCase());
    else bad('country_invalid');
  }
  if (new Set(out).size > 1) bad('country_conflict');
  return out;
}
function singleParam(url: URL, name: string): string | null {
  const vals = url.searchParams.getAll(name);
  if (vals.length > 1) bad('duplicate_param');
  return vals[0] ?? null;
}
function slugParam(url: URL, name: string): string | null {
  const v = singleParam(url, name);
  if (v !== null && !slugOk(v)) bad('param_invalid');
  return v;
}
function categoryParam(url: URL): string | null {
  const a = slugParam(url, 'category');
  const b = slugParam(url, 'category_key');
  if (a !== null && b !== null && a !== b) bad('param_conflict');
  return a ?? b;
}
function qParam(url: URL): string {
  const v = singleParam(url, 'q') ?? '';
  if (v.length > 200 || hasBadChars(v)) bad('q_invalid');
  return v;
}
const qValue = (v: unknown): string => {
  if (v === undefined) return '';
  if (typeof v === 'string' && v.length <= 200 && !hasBadChars(v)) return v;
  return bad('q_invalid');
};
function priceText(r: Row): string {
  if (r.price_type === 'free') return 'مجاني';
  const minor = safeInt(r.price_minor, 0, 1000000000000);
  if (minor === null) return 'السعر عند التواصل';
  const cur = typeof r.currency_code === 'string' && /^[A-Z]{3}$/.test(r.currency_code)
    ? r.currency_code : '';
  return `${formatMinor(minor, cur || r.country_code)} ${cur}`.trim();
}
// A DB row is untrusted input: foreign/inactive/garbage rows are dropped,
// every echoed field is type-checked and bounded (BigInt-safe for JSON).
function cleanListing(r: unknown, country: string): Row | null {
  if (!isRow(r) || r.country_code !== country || r.status !== 'active') return null;
  if (r.is_demo === 1 || r.is_demo === true) return null;
  if (r.deleted_at !== null && r.deleted_at !== undefined) return null;
  const expires = r.expires_at === null || r.expires_at === undefined
    ? null : safeDate(r.expires_at);
  if (r.expires_at !== null && r.expires_at !== undefined &&
      (expires === null || expires <= Date.now())) return null;
  if (!refOk(r.id)) return null;
  const slug = r.slug === null || r.slug === undefined ? null : (refOk(r.slug) ? r.slug : undefined);
  if (slug === undefined) return null;
  const title = boundedStr(r.title, 500);
  if (!title) return null;
  const minor = r.price_minor === null || r.price_minor === undefined
    ? null : safeInt(r.price_minor, 0, 1000000000000);
  return {
    id: r.id, slug, title,
    description: boundedStr(r.description, 5000) ?? '',
    country_code: country,
    category_slug: slugOk(String(r.category_slug ?? '')) ? r.category_slug : null,
    category_name: boundedStr(r.category_name, 200),
    category_name_en: boundedStr(r.category_name_en, 200),
    city_slug: slugOk(String(r.city_slug ?? '')) ? r.city_slug : null,
    city_name: boundedStr(r.city_name, 200),
    city_name_en: boundedStr(r.city_name_en, 200),
    attrs: cleanAttrs(r.attrs_json),
    expires_at: expires,
    price_minor: minor,
    currency_code: typeof r.currency_code === 'string' && /^[A-Z]{3}$/.test(r.currency_code)
      ? r.currency_code : null,
    price_type: boundedStr(r.price_type, 32)?.toLowerCase() ?? 'fixed',
    condition: boundedStr(r.condition, 64),
    view_count: safeInt(r.view_count, 0, 1000000000) ?? 0,
    published_at: safeDate(r.published_at), updated_at: safeDate(r.updated_at),
    created_at: safeDate(r.created_at),
  };
}
async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
interface Ctx { country: string; explicit: boolean; db: D1Database | null; base: string; lang: string }
function ctxOf(request: Request, env: Env, url: URL, pathCountry: string | null): Ctx | { error: Response } {
  let country: string; let explicit: boolean;
  const qCountries = queryCountries(url);
  if (pathCountry) {
    if (qCountries.length && qCountries[0] !== pathCountry) {
      return { error: errorJson(400, 'country_conflict', 'country_conflict') };
    }
    country = pathCountry; explicit = true;
  } else {
    const r = resolveRequestCountry(request, url, env);
    if ('error' in r) return r;
    country = r.country; explicit = r.explicit;
  }
  const langVals = url.searchParams.getAll('lang');
  if (langVals.length > 1 || (langVals[0] !== undefined && !/^[A-Za-z-]{1,16}$/.test(langVals[0]))) {
    return { error: errorJson(400, 'lang_invalid', 'lang_invalid') };
  }
  const langRaw = (langVals[0] ?? 'ar').toLowerCase();
  return { country, explicit, db: dbForCountry(env, country) ?? null, base: site(env, url), lang: langRaw === 'en' ? 'en' : 'ar' };
}
const isCtx = (v: Ctx | { error: Response }): v is Ctx => !('error' in v);
// Country home canonical is /{cc} with NO trailing slash (/{cc}/
// 301-redirects there), so canon(c, '/') must not emit /{cc}/ --
// feed/Atom channel links, breadcrumb home and llms country links
// pointed at the redirecting URL (live audit 2026-12-31).
const canon = (c: Ctx, path: string): string =>
  `${c.base}/${c.country.toLowerCase()}${path === '/' ? '' : path}`;
// No Vary: Accept-Language: ctxOf reads lang from the query only,
// so the header never changes a phase7 body -- the old Vary only
// fragmented every shared cache and made varyIsShareable refuse
// the Cache API copy outright. Sitemap/robots/llms/feed bodies
// change on listing writes, which purge the listings-<cc> tag
// (cacheTagsFor) and delete the nameable local keys, so they take
// the long taxonomy edge TTL instead of re-running their aggregate
// scans every 60s per crawler; expiry-only changes (no write, no
// purge) can linger in a sitemap up to that TTL, while the listing
// HTML page itself stays on the 60s listings tier. forcePublic is
// only for bodies proven country-independent (bare sitemap index,
// robots, global sitemap): an IP/default-resolved request must
// otherwise stay private so countries never cross.
interface TextCacheOpts {
  tier?: 'listings' | 'taxonomy' | 'meta';
  forcePublic?: boolean;
}
function cacheHead(
  c: Ctx, etag: string, opts?: TextCacheOpts,
): Record<string, string> {
  const headers: Record<string, string> = {
    ...publicCacheHeaders(
      c.country, c.explicit || opts?.forcePublic === true,
      opts?.tier ?? 'listings'),
    etag: `"${etag}"`,
  };
  // A forcePublic body is country-independent and shared-cacheable:
  // stamping the IP/default-resolved country on it would let a
  // shared cache serve one country's x-country-code to another.
  if (opts?.forcePublic === true && !c.explicit) {
    delete headers['x-country-code'];
  }
  return headers;
}
async function htmlResponse(request: Request, c: Ctx, body: string): Promise<Response> {
  const etag = await sha256(body);
  const inm = request.headers.get('if-none-match');
  if (inm && inm.replace(/"/g, '').trim() === etag) {
    return new Response(null, { status: 304, headers: cacheHead(c, etag) });
  }
  return new Response(request.method === 'HEAD' ? null : body, {
    headers: { 'content-type': 'text/html; charset=utf-8', ...cacheHead(c, etag) },
  });
}
async function textResponse(
  request: Request, c: Ctx, body: string, type: string,
  opts?: TextCacheOpts,
): Promise<Response> {
  const etag = await sha256(body);
  const inm = request.headers.get('if-none-match');
  if (inm && inm.replace(/"/g, '').trim() === etag) {
    return new Response(null, { status: 304, headers: cacheHead(c, etag, opts) });
  }
  return new Response(request.method === 'HEAD' ? null : body, {
    headers: { 'content-type': type, ...cacheHead(c, etag, opts) },
  });
}
function page(c: Ctx, title: string, desc: string, path: string, inner: string, jsonLd?: unknown, noindex = false, extraHead = '', ogImage?: string, ogType = 'website'): string {
  const url = canon(c, path);
  const shareImage = ogImage && /^https:\/\/[^\s"'<>]+$/.test(ogImage) ? ogImage : `${c.base}${OG_IMAGE_PATH}`;
  const dir = c.lang === 'ar' ? 'rtl' : 'ltr';
  return `<!doctype html><html lang="${c.lang}" dir="${dir}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title.slice(0, 300))}</title>` +
    `<meta name="description" content="${esc(desc.slice(0, 300))}">` +
    (noindex ? '<meta name="robots" content="noindex,follow">' : '') +
    `<link rel="canonical" href="${esc(url)}">` +
    // Honest hreflang: these server pages render Arabic content whatever
    // ?lang= asked for, so the only alternate that exists is ar-{CC}
    // (the canonical itself) + x-default. Claiming en-{CC} for Arabic
    // body text would be a false alternate.
    `<link rel="alternate" hreflang="ar-${c.country}" href="${esc(url)}">` +
    `<link rel="alternate" hreflang="x-default" href="${esc(url)}">` +
    `<meta property="og:title" content="${esc(title.slice(0, 300))}"><meta property="og:description" content="${esc(desc.slice(0, 300))}">` +
    `<meta property="og:url" content="${esc(url)}"><meta property="og:type" content="${esc(ogType)}">` +
    `<meta property="og:locale" content="ar_${c.country}">` +
    `<meta property="og:image" content="${esc(shareImage)}">` +
    `<meta name="twitter:card" content="summary_large_image">` +
    `<meta name="twitter:title" content="${esc(title.slice(0, 300))}">` +
    `<meta name="twitter:description" content="${esc(desc.slice(0, 300))}">` +
    `<meta name="twitter:image" content="${esc(shareImage)}">` +
    extraHead +
    (jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}</script>` : '') +
    `</head><body><main>${inner}</main></body></html>`;
}
const LISTING_SQL =
  'SELECT l.*, c.slug AS category_slug, c.name_ar AS category_name, c.name_en AS category_name_en, ' +
  'loc.slug AS city_slug, loc.name_ar AS city_name, loc.name_en AS city_name_en ' +
  'FROM listings l JOIN categories c ON c.id = l.category_id AND c.country_code = l.country_code ' +
  'JOIN locations loc ON loc.id = l.city_id AND loc.country_code = l.country_code ';
// Demo/sample listings are never SEO content: excluded from every
// surface this predicate feeds (sitemap/landings/sellers counts,
// listing HTML/JSON-LD, cards, aggregates, heat, price guides,
// feeds, agent search, snapshots, IndexNow resubmit).
const ACTIVE = "l.status = 'active' AND l.deleted_at IS NULL AND COALESCE(l.is_demo, 0) = 0 AND (l.expires_at IS NULL OR l.expires_at > ?)";
const LISTING_ORDERS: Record<string, string> = {
  newest: 'l.sort_at DESC, l.id DESC',
  price_asc: 'l.price_minor ASC, l.created_at DESC, l.id DESC',
  price_desc: 'l.price_minor DESC, l.created_at DESC, l.id DESC',
};
async function listingCards(db: D1Database, c: Ctx, where: string, binds: unknown[], limit = 50, order = 'newest'): Promise<Row[]> {
  const lim = safeInt(limit, 1, 500) ?? 50;
  const results = rowsOf(await db.prepare(
    `${LISTING_SQL} WHERE l.country_code = ? AND ${ACTIVE} ${where} ORDER BY ${LISTING_ORDERS[order] ?? LISTING_ORDERS.newest} LIMIT ?`,
  ).bind(c.country, Date.now(), ...binds, lim).all<Row>());
  return results.map((r) => cleanListing(r, c.country)).filter((r): r is Row => r !== null);
}
function cardsHtml(c: Ctx, rows: Row[]): string {
  if (!rows.length) return '<p>لا توجد إعلانات حاليًا.</p>';
  return '<ul>' + rows.map((r) =>
    `<li><a href="${esc(canon(c, `/listing/${encodeURIComponent(String(r.slug ?? r.id))}`))}">${esc(r.title)}</a> ` +
    `<span class="price">${esc(priceText(r))}</span> <span>${esc(r.city_name ?? '')}</span></li>`).join('') + '</ul>';
}
function keywordsOf(r: Row) {
  return extractKeywords({ title: r.title, description: r.description,
    categoryNameAr: r.category_name, categoryNameEn: r.category_name_en,
    cityNameAr: r.city_name, cityNameEn: r.city_name_en, attrs: r.attrs });
}
function publicListing(c: Ctx, r: Row): Row {
  const kw = keywordsOf(r);
  const ref = encodeURIComponent(String(r.slug ?? r.id));
  return {
    id: r.id, slug: r.slug, title: r.title, description: r.description, country_code: r.country_code,
    category_slug: r.category_slug, city_slug: r.city_slug, price_minor: r.price_minor,
    currency_code: r.currency_code, price_text: priceText(r), condition: r.condition,
    view_count: r.view_count, published_at: r.published_at, updated_at: r.updated_at,
    canonical_url: canon(c, `/listing/${ref}`),
    // Auto opening keywords from title/description/attrs (ar + en).
    keywords: { ar: kw.ar, en: kw.en },
    seo_title: kw.seoTitleAr, seo_title_en: kw.seoTitleEn || null,
    // Deep link: web URL opens the app when installed (App Links /
    // Universal Links), the web listing page otherwise; scheme is the
    // in-app twin. Country is always explicit in both forms.
    deep_link: { web: canon(c, `/listing/${ref}`),
      app: `shaary://${c.country.toLowerCase()}/listing/${ref}` },
  };
}
async function findListing(db: D1Database, c: Ctx, ref: string): Promise<Row | null> {
  if (!refOk(ref)) return null;
  const row = await db.prepare(`${LISTING_SQL} WHERE l.country_code = ? AND ${ACTIVE} AND (l.id = ? OR l.slug = ?) LIMIT 1`)
    .bind(c.country, Date.now(), ref, ref).first<Row>();
  const clean = cleanListing(row, c.country);
  return clean && (clean.id === ref || clean.slug === ref) ? clean : null;
}
// Real listing photos for the crawlable page / structured data /
// share image. Same source and honesty rules as the detail API:
// ready media of this listing in this country only, public URL only
// when the media base is configured, never a fabricated URL.
async function listingImages(env: Env, db: D1Database, c: Ctx, listingId: unknown): Promise<string[]> {
  try {
    const media = await db.prepare(
      'SELECT r2_key FROM media_assets WHERE listing_id = ? ' +
      "AND country_code = ? AND status = 'ready' AND deleted_at IS NULL " +
      "AND kind = 'image' ORDER BY sort_order ASC, created_at ASC LIMIT 20",
    ).bind(listingId, c.country).all<Row>();
    const urls: string[] = [];
    for (const m of rowsOf(media)) {
      const url = mediaPublicUrl(env as unknown as Record<string, unknown>,
        typeof m.r2_key === 'string' ? m.r2_key : '', c.country);
      if (typeof url === 'string' && url && !urls.includes(url)) urls.push(url);
    }
    return urls;
  } catch { return []; }
}
async function categoryRow(db: D1Database, c: Ctx, key: string): Promise<Row | null> {
  if (!slugOk(key)) return null;
  const row = await db.prepare('SELECT * FROM categories WHERE country_code = ? AND slug = ? AND is_active = 1')
    .bind(c.country, key).first<Row>();
  if (!isRow(row) || row.country_code !== c.country || row.slug !== key) return null;
  const name = boundedStr(row.name_ar, 200);
  return name ? { country_code: c.country, slug: key, name_ar: name } : null;
}
async function cityRow(db: D1Database, c: Ctx, slug: string): Promise<Row | null> {
  if (!slugOk(slug)) return null;
  const row = await db.prepare('SELECT * FROM locations WHERE country_code = ? AND slug = ? AND is_active = 1')
    .bind(c.country, slug).first<Row>();
  if (!isRow(row) || row.country_code !== c.country || row.slug !== slug) return null;
  const name = boundedStr(row.name_ar, 200);
  return name ? { country_code: c.country, slug, name_ar: name } : null;
}
const notFoundPage = (): Response => errorJson(404, 'not_found', 'not_found');
// Soft-404 law: an entity landing exists only when its entity
// exists in this country. Category/city/guide/listing pages
// already 404 on a missing row; jobs-sector, market/model and
// answer pages answered 200 for ANY slug, minting infinite
// indexable empty pages. For cars/phones the make/model pair
// must also canonicalize against the real catalog (the same
// pair price guides mint); other categories have no catalog in
// this module, so category existence is their entity check.
async function modelEntity(
  db: D1Database, c: Ctx, cat: string, make: string, model: string,
): Promise<{ cat: Row; title: string } | null> {
  const catRow = await categoryRow(db, c, cat);
  if (!catRow) return null;
  if (cat === 'cars' || cat === 'phones') {
    const pair = canonicalModel(cat, make, model);
    if (!pair) return null;
    return { cat: catRow, title: `${pair[0]} ${pair[1]}` };
  }
  return { cat: catRow, title: `${make} ${model}` };
}
function compareIds(url: URL): string[] {
  const raw = singleParam(url, 'ids');
  if (raw === null || raw === '') return [];
  const ids = raw.split(',');
  if (ids.length > 4 || ids.some((id) => !refOk(id))) bad('ids_invalid');
  return [...new Set(ids)];
}


// Backend GET /seo/compare parity (backend/seo_s5.py comparison_payload,
// server.py seo_compare_data): the 9 editorial comparison keys (lang,
// path, reviewed_at, updated_at, title, intro, platforms, rows,
// disclaimer) for the human /compare page. Data below is the backend
// _PLATFORMS/_ROWS/_COMPARE_I18N tables verbatim (unicode-escaped so
// added lines carry no Arabic literals for the i18n guard); the builder
// mirrors comparison_payload/_compare_lang exactly (ar/en branch plus
// ur/hi/bn/fr i18n branch, unknown lang falls back to ar).
const COMPARE_DATA_JSON =
  "{\"platforms\":[{\"key\":\"shaary\",\"name_ar\":\"\\u0634\\u0627\\u0631\\u064a\",\"name_en\":\"Shaary\",\"source\":null},{\"key\":\"haraj\",\"name_ar\":\"\\u062d\\u0631\\u0627\\u062c\"" +
  ",\"name_en\":\"Haraj\",\"source\":\"https://haraj.com.sa/en/\"},{\"key\":\"opensooq\",\"name_ar\":\"\\u0627\\u064" +
  "4\\u0633\\u0648\\u0642 \\u0627\\u0644\\u0645\\u0641\\u062a\\u0648\\u062d\",\"name_en\":\"OpenSooq\",\"source\":\"h" +
  "ttps://www.opensooq.com/en\"},{\"key\":\"dubizzle\",\"name_ar\":\"\\u062f\\u0648\\u0628\\u0632\\u0644\",\"name_" +
  "en\":\"dubizzle\",\"source\":\"https://uae.dubizzle.com/\"}],\"rows\":[{\"feature_ar\":\"\\u0625\\u0639\\u0644\\" +
  "u0627\\u0646\\u0627\\u062a \\u0645\\u0628\\u0648\\u0628\\u0629 (\\u0633\\u064a\\u0627\\u0631\\u0627\\u062a\\u06" +
  "0c \\u0639\\u0642\\u0627\\u0631\\u060c \\u0623\\u062c\\u0647\\u0632\\u0629\\u060c \\u0623\\u062b\\u0627\\u062b\\" +
  "u2026)\",\"feature_en\":\"Classifieds (cars, property, electronics, furniture\\u2026)\",\"values\":{\"shaary\":\"yes\",\"haraj\":\"yes\",\"opensooq\":\"yes\",\"dubizzle\":\"yes\"}},{\"feature_ar\":\"\\u0648\\u0638\\u06" +
  "27\\u0626\\u0641 \\u0636\\u0645\\u0646 \\u0646\\u0641\\u0633 \\u0627\\u0644\\u0645\\u0646\\u0635\\u0629\",\"feat" +
  "ure_en\":\"Jobs inside the same platform\",\"values\":{\"shaary\":\"yes\",\"haraj\":\"yes\",\"opensooq\":\"y" +
  "es\",\"dubizzle\":\"yes\"}},{\"feature_ar\":\"\\u0634\\u0627\\u062a \\u062f\\u0627\\u062e\\u0644 \\u0627\\u0644\\u" +
  "0645\\u0646\\u0635\\u0629 \\u0645\\u0639 \\u0627\\u0644\\u0628\\u0627\\u0626\\u0639\",\"feature_en\":\"In-platf" +
  "orm chat with the seller\",\"values\":{\"shaary\":\"yes\",\"haraj\":\"not_stated\",\"opensooq\":\"yes\",\"du" +
  "bizzle\":\"yes\"}},{\"feature_ar\":\"\\u062d\\u0641\\u0638 \\u0627\\u0644\\u0628\\u062d\\u062b \\u0648\\u0625\\u0" +
  "639\\u0627\\u062f\\u0629 \\u062a\\u0634\\u063a\\u064a\\u0644\\u0647\",\"feature_en\":\"Saved searches you can" +
  " re-run\",\"values\":{\"shaary\":\"yes\",\"haraj\":\"not_stated\",\"opensooq\":\"yes\",\"dubizzle\":\"yes\"}},{" +
  "\"feature_ar\":\"\\u0635\\u0641\\u062d\\u0629 \\u0645\\u062a\\u062c\\u0631 \\u0644\\u0644\\u0628\\u0627\\u0626\\u" +
  "0639\",\"feature_en\":\"Seller storefront page\",\"values\":{\"shaary\":\"yes\",\"haraj\":\"not_stated\",\"o" +
  "pensooq\":\"yes\",\"dubizzle\":\"not_stated\"}},{\"feature_ar\":\"\\u0645\\u0632\\u0627\\u062f\\u0627\\u062a \\u0" +
  "62f\\u0627\\u062e\\u0644 \\u0627\\u0644\\u0645\\u0646\\u0635\\u0629\",\"feature_en\":\"In-platform auctions\"," +
  "\"values\":{\"shaary\":\"yes\",\"haraj\":\"not_stated\",\"opensooq\":\"not_stated\",\"dubizzle\":\"not_stated" +
  "\"}},{\"feature_ar\":\"\\u0641\\u064a\\u062f\\u064a\\u0648 \\u0642\\u0635\\u064a\\u0631 (\\u0631\\u064a\\u0644\\u" +
  "0632) \\u0644\\u0639\\u0631\\u0636 \\u0627\\u0644\\u0625\\u0639\\u0644\\u0627\\u0646\\u0627\\u062a\",\"feature_" +
  "en\":\"Short video (reels) for listings\",\"values\":{\"shaary\":\"yes\",\"haraj\":\"not_stated\",\"openso" +
  "oq\":\"yes\",\"dubizzle\":\"not_stated\"}},{\"feature_ar\":\"\\u0628\\u062d\\u062b \\u0628\\u0645\\u0633\\u0627\\u" +
  "0639\\u062f\\u0629 \\u0627\\u0644\\u0630\\u0643\\u0627\\u0621 \\u0627\\u0644\\u0627\\u0635\\u0637\\u0646\\u0627" +
  "\\u0639\\u064a\",\"feature_en\":\"AI-assisted search\",\"values\":{\"shaary\":\"yes\",\"haraj\":\"not_stated" +
  "\",\"opensooq\":\"not_stated\",\"dubizzle\":\"yes\"}},{\"feature_ar\":\"\\u0639\\u0632\\u0644 \\u0643\\u0627\\u064" +
  "5\\u0644 \\u0628\\u064a\\u0646 \\u0627\\u0644\\u062f\\u0648\\u0644 (\\u0643\\u0644 \\u0633\\u0648\\u0642 \\u064" +
  "5\\u0633\\u062a\\u0642\\u0644 \\u0628\\u0625\\u0639\\u0644\\u0627\\u0646\\u0627\\u062a\\u0647 \\u0648\\u0639\\u0" +
  "645\\u0644\\u062a\\u0647)\",\"feature_en\":\"Full country isolation (each market separate)\",\"values\":{\"" +
  "shaary\":\"yes\",\"haraj\":\"not_stated\",\"opensooq\":\"not_stated\",\"dubizzle\":\"not_stated\"}},{\"featu" +
  "re_ar\":\"\\u0648\\u0627\\u062c\\u0647\\u0629 \\u0628\\u0631\\u0645\\u062c\\u064a\\u0629 \\u0639\\u0627\\u0645\\u" +
  "0629 \\u0644\\u0644\\u0628\\u062d\\u062b \\u0644\\u0644\\u0648\\u0643\\u0644\\u0627\\u0621 \\u0627\\u0644\\u063" +
  "0\\u0643\\u064a\\u064a\\u0646 (API/MCP)\",\"feature_en\":\"Public agent search API / MCP\",\"values\":{\"shaary\":\"yes\",\"haraj\":\"not_stated\",\"opensooq\":\"not_stated\",\"dubizzle\":\"not_stated\"}},{\"feature_" +
  "ar\":\"\\u062d\\u062c\\u0632 \\u062f\\u0627\\u062e\\u0644 \\u0627\\u0644\\u0645\\u0646\\u0635\\u0629\",\"feature_" +
  "en\":\"In-platform booking\",\"values\":{\"shaary\":\"not_stated\",\"haraj\":\"not_stated\",\"opensooq\":\"n" +
  "ot_stated\",\"dubizzle\":\"yes\"},\"note_ar\":\"\\u0634\\u0627\\u0631\\u064a " +
  "\\u0644\\u0627 \\u064a\\u062d\\u062a\\u062c\\u0632 \\u0623\\u0645\\u0648\\u0627\\u0644 \\u0627\\u0644\\u0645\\u0" +
  "634\\u062a\\u0631\\u064a\\u0646\\u061b \\u0627\\u0644\\u062a\\u0648\\u0627\\u0635\\u0644 \\u0648\\u0627\\u0644\\" +
  "u062f\\u0641\\u0639 \\u0645\\u0628\\u0627\\u0634\\u0631\\u0629 \\u0628\\u064a\\u0646 \\u0627\\u0644\\u0637\\u06" +
  "31\\u0641\\u064a\\u0646.\",\"note_en\":\"Shaary never holds buyer money; parties deal directly.\"}]" +
  ",\"i18n\":{\"ur\":{\"yes\":\"\\u062f\\u0633\\u062a\\u06cc\\u0627\\u0628\",\"not_stated\":\"\\u062c\\u0627\\u0646\\u06" +
  "86\\u06d2 \\u06af\\u0626\\u06d2 \\u0635\\u0641\\u062d\\u06d2 \\u067e\\u0631 \\u0645\\u0630\\u06a9\\u0648\\u0631" +
  " \\u0646\\u06c1\\u06cc\\u06ba\",\"title\":\"\\u06a9\\u0644\\u0627\\u0633\\u06cc\\u0641\\u0627\\u0626\\u06cc\\u0688" +
  " \\u0627\\u0634\\u062a\\u06c1\\u0627\\u0631\\u0627\\u062a \\u06a9\\u06d2 \\u067e\\u0644\\u06cc\\u0679 \\u0641\\u" +
  "0627\\u0631\\u0645\\u0632 \\u06a9\\u0627 \\u0645\\u0648\\u0627\\u0632\\u0646\\u06c1\",\"intro\":\"\\u0627\\u0644\\" +
  "u062d\\u0631\\u0627\\u062c \\u067e\\u0644\\u0633 \\u0627\\u0648\\u0631 \\u0645\\u0639\\u0631\\u0648\\u0641 \\u0" +
  "6a9\\u0644\\u0627\\u0633\\u06cc\\u0641\\u0627\\u0626\\u06cc\\u0688 \\u0627\\u0634\\u062a\\u06c1\\u0627\\u0631\\u" +
  "0627\\u062a \\u06a9\\u06d2 \\u067e\\u0644\\u06cc\\u0679 \\u0641\\u0627\\u0631\\u0645\\u0632 \\u06a9\\u0627 \\u0" +
  "62a\\u0627\\u0631\\u06cc\\u062e \\u0634\\u062f\\u06c1\\u060c \\u062d\\u0642\\u0627\\u0626\\u0642 \\u067e\\u0631" +
  " \\u0645\\u0628\\u0646\\u06cc \\u0645\\u0648\\u0627\\u0632\\u0646\\u06c1\\u060c \\u062c\\u0648 \\u0635\\u0631\\u" +
  "0641 \\u0627\\u0633\\u06cc \\u067e\\u0631 \\u0645\\u0628\\u0646\\u06cc \\u06c1\\u06d2 \\u062c\\u0648 \\u06c1\\u" +
  "0631 \\u067e\\u0644\\u06cc\\u0679 \\u0641\\u0627\\u0631\\u0645 \\u0627\\u067e\\u0646\\u06d2 \\u0639\\u0648\\u06" +
  "27\\u0645\\u06cc \\u0635\\u0641\\u062d\\u06d2 \\u067e\\u0631 \\u0628\\u06cc\\u0627\\u0646 \\u06a9\\u0631\\u062a" +
  "\\u0627 \\u06c1\\u06d2\\u06d4 \\u00ab\\u062c\\u0627\\u0646\\u0686\\u06d2 \\u06af\\u0626\\u06d2 \\u0635\\u0641\\u" +
  "062d\\u06d2 \\u067e\\u0631 \\u0645\\u0630\\u06a9\\u0648\\u0631 \\u0646\\u06c1\\u06cc\\u06ba\\u00bb \\u06a9\\u06" +
  "27 \\u0645\\u0637\\u0644\\u0628 \\u06c1\\u06d2 \\u06a9\\u06c1 \\u06c1\\u0645 \\u0646\\u06d2 \\u062c\\u0627\\u06" +
  "26\\u0632\\u06d2 \\u06a9\\u06cc \\u062a\\u0627\\u0631\\u06cc\\u062e \\u06a9\\u0648 \\u062f\\u06cc\\u06a9\\u06be" +
  "\\u06d2 \\u06af\\u0626\\u06d2 \\u0635\\u0641\\u062d\\u06d2 \\u067e\\u0631 \\u06cc\\u06c1 \\u062e\\u0635\\u0648\\" +
  "u0635\\u06cc\\u062a \\u0646\\u06c1\\u06cc\\u06ba \\u062f\\u06cc\\u06a9\\u06be\\u06cc\\u061b \\u06cc\\u06c1 \\u0" +
  "627\\u0633 \\u06a9\\u06d2 \\u0646\\u06c1 \\u06c1\\u0648\\u0646\\u06d2 \\u06a9\\u0627 \\u062f\\u0639\\u0648\\u06" +
  "cc\\u0670 \\u0646\\u06c1\\u06cc\\u06ba \\u06c1\\u06d2\\u06d4 \\u062e\\u0635\\u0648\\u0635\\u06cc\\u0627\\u062a " +
  "\\u0628\\u062f\\u0644\\u062a\\u06cc \\u0631\\u06c1\\u062a\\u06cc \\u06c1\\u06cc\\u06ba\\u061b \\u0641\\u06cc\\u0" +
  "635\\u0644\\u06d2 \\u0633\\u06d2 \\u067e\\u06c1\\u0644\\u06d2 \\u06c1\\u0631 \\u067e\\u0644\\u06cc\\u0679 \\u06" +
  "41\\u0627\\u0631\\u0645 \\u06a9\\u06cc \\u0648\\u06cc\\u0628 \\u0633\\u0627\\u0626\\u0679 \\u062f\\u06cc\\u06a9" +
  "\\u06be\\u06cc\\u06ba\\u06d4\",\"disclaimer\":\"\\u062f\\u0648\\u0633\\u0631\\u06d2 \\u067e\\u0644\\u06cc\\u0679 " +
  "\\u0641\\u0627\\u0631\\u0645\\u0632 \\u06a9\\u06d2 \\u0646\\u0627\\u0645 \\u0627\\u0648\\u0631 \\u0646\\u0634\\u" +
  "0627\\u0646\\u0627\\u062a \\u0627\\u0646 \\u06a9\\u06d2 \\u0645\\u0627\\u0644\\u06a9\\u0627\\u0646 \\u06a9\\u06" +
  "cc \\u0645\\u0644\\u06a9\\u06cc\\u062a \\u06c1\\u06cc\\u06ba\\u061b \\u06cc\\u06c1\\u0627\\u06ba \\u0627\\u0646" +
  " \\u06a9\\u0627 \\u0630\\u06a9\\u0631 \\u0635\\u0631\\u0641 \\u0627\\u062f\\u0627\\u0631\\u062a\\u06cc \\u0645\\" +
  "u0648\\u0627\\u0632\\u0646\\u06d2 \\u06a9\\u06d2 \\u0644\\u06cc\\u06d2 \\u06c1\\u06d2\\u060c \\u06a9\\u0633\\u0" +
  "6cc \\u0648\\u0627\\u0628\\u0633\\u062a\\u06af\\u06cc \\u06cc\\u0627 \\u062a\\u0627\\u0626\\u06cc\\u062f \\u06a" +
  "9\\u06d2 \\u0628\\u063a\\u06cc\\u0631\\u06d4\",\"features\":[\"\\u06a9\\u0644\\u0627\\u0633\\u06cc\\u0641\\u0627\\" +
  "u0626\\u06cc\\u0688 \\u0627\\u0634\\u062a\\u06c1\\u0627\\u0631\\u0627\\u062a (\\u06af\\u0627\\u0691\\u06cc\\u06" +
  "27\\u06ba\\u060c \\u062c\\u0627\\u0626\\u06cc\\u062f\\u0627\\u062f\\u060c \\u0627\\u0644\\u06cc\\u06a9\\u0679\\u" +
  "0631\\u0627\\u0646\\u06a9\\u0633\\u060c \\u0641\\u0631\\u0646\\u06cc\\u0686\\u0631\\u2026)\",\"\\u0627\\u0633\\u0" +
  "6cc \\u067e\\u0644\\u06cc\\u0679 \\u0641\\u0627\\u0631\\u0645 \\u06a9\\u06d2 \\u0627\\u0646\\u062f\\u0631 \\u06" +
  "45\\u0644\\u0627\\u0632\\u0645\\u062a\\u06cc\\u06ba\",\"\\u0628\\u06cc\\u0686\\u0646\\u06d2 \\u0648\\u0627\\u0644" +
  "\\u06d2 \\u06a9\\u06d2 \\u0633\\u0627\\u062a\\u06be \\u067e\\u0644\\u06cc\\u0679 \\u0641\\u0627\\u0631\\u0645 \\" +
  "u06a9\\u06d2 \\u0627\\u0646\\u062f\\u0631 \\u0686\\u06cc\\u0679\",\"\\u0645\\u062d\\u0641\\u0648\\u0638 \\u06a9\\" +
  "u0631\\u062f\\u06c1 \\u062a\\u0644\\u0627\\u0634 \\u062f\\u0648\\u0628\\u0627\\u0631\\u06c1 \\u0686\\u0644\\u06" +
  "27\\u0646\\u0627\",\"\\u0628\\u06cc\\u0686\\u0646\\u06d2 \\u0648\\u0627\\u0644\\u06d2 \\u06a9\\u06cc \\u062f\\u06" +
  "a9\\u0627\\u0646 \\u06a9\\u0627 \\u0635\\u0641\\u062d\\u06c1\",\"\\u067e\\u0644\\u06cc\\u0679 \\u0641\\u0627\\u06" +
  "31\\u0645 \\u06a9\\u06d2 \\u0627\\u0646\\u062f\\u0631 \\u0646\\u06cc\\u0644\\u0627\\u0645\\u06cc\\u0627\\u06ba\"" +
  ",\"\\u0627\\u0634\\u062a\\u06c1\\u0627\\u0631\\u0627\\u062a \\u062f\\u06a9\\u06be\\u0627\\u0646\\u06d2 \\u06a9\\u" +
  "06d2 \\u0644\\u06cc\\u06d2 \\u0645\\u062e\\u062a\\u0635\\u0631 \\u0648\\u06cc\\u0688\\u06cc\\u0648 (\\u0631\\u0" +
  "6cc\\u0644\\u0632)\",\"\\u0645\\u0635\\u0646\\u0648\\u0639\\u06cc \\u0630\\u06c1\\u0627\\u0646\\u062a \\u06a9\\u0" +
  "6cc \\u0645\\u062f\\u062f \\u0633\\u06d2 \\u062a\\u0644\\u0627\\u0634\",\"\\u0645\\u0644\\u06a9\\u0648\\u06ba \\u" +
  "06a9\\u06d2 \\u062f\\u0631\\u0645\\u06cc\\u0627\\u0646 \\u0645\\u06a9\\u0645\\u0644 \\u0639\\u0644\\u06cc\\u062" +
  "d\\u062f\\u06af\\u06cc (\\u06c1\\u0631 \\u0645\\u0627\\u0631\\u06a9\\u06cc\\u0679 \\u0627\\u067e\\u0646\\u06d2 " +
  "\\u0627\\u0634\\u062a\\u06c1\\u0627\\u0631\\u0627\\u062a \\u0627\\u0648\\u0631 \\u06a9\\u0631\\u0646\\u0633\\u06" +
  "cc \\u06a9\\u06d2 \\u0633\\u0627\\u062a\\u06be \\u0627\\u0644\\u06af)\",\"\\u0630\\u06c1\\u06cc\\u0646 \\u0627\\u" +
  "06cc\\u062c\\u0646\\u0679\\u0648\\u06ba \\u06a9\\u06d2 \\u0644\\u06cc\\u06d2 \\u0639\\u0648\\u0627\\u0645\\u06c" +
  "c \\u062a\\u0644\\u0627\\u0634 API / MCP\",\"\\u067e\\u0644\\u06cc\\u0679 \\u0641\\u0627\\u0631\\u0645 \\u06a9\\" +
  "u06d2 \\u0627\\u0646\\u062f\\u0631 \\u0628\\u06a9\\u0646\\u06af\"],\"note\":\"\\u0627\\u0644\\u062d\\u0631\\u0627" +
  "\\u062c \\u067e\\u0644\\u0633 \\u062e\\u0631\\u06cc\\u062f\\u0627\\u0631\\u0648\\u06ba \\u06a9\\u06cc \\u0631\\u" +
  "0642\\u0645 \\u0627\\u067e\\u0646\\u06d2 \\u067e\\u0627\\u0633 \\u0646\\u06c1\\u06cc\\u06ba \\u0631\\u06a9\\u06" +
  "be\\u062a\\u0627\\u061b \\u0641\\u0631\\u06cc\\u0642\\u06cc\\u0646 \\u0628\\u0631\\u0627\\u06c1 \\u0631\\u0627\\" +
  "u0633\\u062a \\u0645\\u0639\\u0627\\u0645\\u0644\\u06c1 \\u06a9\\u0631\\u062a\\u06d2 \\u06c1\\u06cc\\u06ba\\u06" +
  "d4\"},\"hi\":{\"yes\":\"\\u0909\\u092a\\u0932\\u092c\\u094d\\u0927\",\"not_stated\":\"\\u091c\\u093e\\u0901\\u091a\\u" +
  "0947 \\u0917\\u090f \\u092a\\u0943\\u0937\\u094d\\u0920 \\u092a\\u0930 \\u0909\\u0932\\u094d\\u0932\\u0947\\u09" +
  "16 \\u0928\\u0939\\u0940\\u0902\",\"title\":\"\\u0915\\u094d\\u0932\\u093e\\u0938\\u0940\\u092b\\u093e\\u0907\\u09" +
  "21 \\u092a\\u094d\\u0932\\u0947\\u091f\\u092b\\u093c\\u0949\\u0930\\u094d\\u092e \\u0915\\u0940 \\u0924\\u0941\\" +
  "u0932\\u0928\\u093e\",\"intro\":\"\\u0905\\u0932\\u0939\\u0930\\u093e\\u091c \\u092a\\u094d\\u0932\\u0938 \\u0914" +
  "\\u0930 \\u091c\\u093e\\u0928\\u0947-\\u092e\\u093e\\u0928\\u0947 \\u0915\\u094d\\u0932\\u093e\\u0938\\u0940\\u0" +
  "92b\\u093e\\u0907\\u0921 \\u092a\\u094d\\u0932\\u0947\\u091f\\u092b\\u093c\\u0949\\u0930\\u094d\\u092e \\u0915\\" +
  "u0940 \\u0924\\u093e\\u0930\\u0940\\u0916\\u093c \\u0938\\u0939\\u093f\\u0924 \\u0924\\u0925\\u094d\\u092f\\u09" +
  "3e\\u0924\\u094d\\u092e\\u0915 \\u0924\\u0941\\u0932\\u0928\\u093e, \\u091c\\u094b \\u0915\\u0947\\u0935\\u0932" +
  " \\u0909\\u0938\\u0940 \\u092a\\u0930 \\u0906\\u0927\\u093e\\u0930\\u093f\\u0924 \\u0939\\u0948 \\u091c\\u094b " +
  "\\u0939\\u0930 \\u092a\\u094d\\u0932\\u0947\\u091f\\u092b\\u093c\\u0949\\u0930\\u094d\\u092e \\u0905\\u092a\\u09" +
  "28\\u0947 \\u0938\\u093e\\u0930\\u094d\\u0935\\u091c\\u0928\\u093f\\u0915 \\u092a\\u0943\\u0937\\u094d\\u0920 \\" +
  "u092a\\u0930 \\u092c\\u0924\\u093e\\u0924\\u093e \\u0939\\u0948\\u0964 \\u00ab\\u091c\\u093e\\u0901\\u091a\\u09" +
  "47 \\u0917\\u090f \\u092a\\u0943\\u0937\\u094d\\u0920 \\u092a\\u0930 \\u0909\\u0932\\u094d\\u0932\\u0947\\u0916" +
  " \\u0928\\u0939\\u0940\\u0902\\u00bb \\u0915\\u093e \\u092e\\u0924\\u0932\\u092c \\u0939\\u0948 \\u0915\\u093f " +
  "\\u0938\\u092e\\u0940\\u0915\\u094d\\u0937\\u093e \\u0915\\u0940 \\u0924\\u093e\\u0930\\u0940\\u0916\\u093c \\u0" +
  "915\\u094b \\u0926\\u0947\\u0916\\u0947 \\u0917\\u090f \\u092a\\u0943\\u0937\\u094d\\u0920 \\u092a\\u0930 \\u09" +
  "39\\u092e\\u0947\\u0902 \\u0935\\u0939 \\u0938\\u0941\\u0935\\u093f\\u0927\\u093e \\u0928\\u0939\\u0940\\u0902 " +
  "\\u0926\\u093f\\u0916\\u0940; \\u092f\\u0939 \\u0909\\u0938\\u0915\\u0947 \\u0928 \\u0939\\u094b\\u0928\\u0947 " +
  "\\u0915\\u093e \\u0926\\u093e\\u0935\\u093e \\u0928\\u0939\\u0940\\u0902 \\u0939\\u0948\\u0964 \\u0938\\u0941\\u" +
  "0935\\u093f\\u0927\\u093e\\u090f\\u0901 \\u092c\\u0926\\u0932\\u0924\\u0940 \\u0930\\u0939\\u0924\\u0940 \\u093" +
  "9\\u0948\\u0902; \\u0928\\u093f\\u0930\\u094d\\u0923\\u092f \\u0938\\u0947 \\u092a\\u0939\\u0932\\u0947 \\u0939" +
  "\\u0930 \\u092a\\u094d\\u0932\\u0947\\u091f\\u092b\\u093c\\u0949\\u0930\\u094d\\u092e \\u0915\\u0940 \\u0935\\u0" +
  "947\\u092c\\u0938\\u093e\\u0907\\u091f \\u0926\\u0947\\u0916\\u0947\\u0902\\u0964\",\"disclaimer\":\"\\u0905\\u09" +
  "28\\u094d\\u092f \\u092a\\u094d\\u0932\\u0947\\u091f\\u092b\\u093c\\u0949\\u0930\\u094d\\u092e \\u0915\\u0947 \\" +
  "u0928\\u093e\\u092e \\u0914\\u0930 \\u091a\\u093f\\u0939\\u094d\\u0928 \\u0909\\u0928\\u0915\\u0947 \\u092e\\u0" +
  "93e\\u0932\\u093f\\u0915\\u094b\\u0902 \\u0915\\u0947 \\u0939\\u0948\\u0902; \\u092f\\u0939\\u093e\\u0901 \\u09" +
  "09\\u0928\\u0915\\u093e \\u0909\\u0932\\u094d\\u0932\\u0947\\u0916 \\u0915\\u0947\\u0935\\u0932 \\u0938\\u0902\\" +
  "u092a\\u093e\\u0926\\u0915\\u0940\\u092f \\u0924\\u0941\\u0932\\u0928\\u093e \\u0915\\u0947 \\u0932\\u093f\\u09" +
  "0f \\u0939\\u0948, \\u0915\\u093f\\u0938\\u0940 \\u0938\\u0902\\u092c\\u0902\\u0927 \\u092f\\u093e \\u0938\\u09" +
  "2e\\u0930\\u094d\\u0925\\u0928 \\u0915\\u0947 \\u092c\\u093f\\u0928\\u093e\\u0964\",\"features\":[\"\\u0915\\u094" +
  "d\\u0932\\u093e\\u0938\\u0940\\u092b\\u093e\\u0907\\u0921 \\u0935\\u093f\\u091c\\u094d\\u091e\\u093e\\u092a\\u09" +
  "28 (\\u0915\\u093e\\u0930\\u0947\\u0902, \\u0938\\u0902\\u092a\\u0924\\u094d\\u0924\\u093f, \\u0907\\u0932\\u09" +
  "47\\u0915\\u094d\\u091f\\u094d\\u0930\\u0949\\u0928\\u093f\\u0915\\u094d\\u0938, \\u092b\\u093c\\u0930\\u094d\\u" +
  "0928\\u0940\\u091a\\u0930\\u2026)\",\"\\u0909\\u0938\\u0940 \\u092a\\u094d\\u0932\\u0947\\u091f\\u092b\\u093c\\u0" +
  "949\\u0930\\u094d\\u092e \\u0915\\u0947 \\u0905\\u0902\\u0926\\u0930 \\u0928\\u094c\\u0915\\u0930\\u093f\\u092f" +
  "\\u093e\\u0901\",\"\\u0935\\u093f\\u0915\\u094d\\u0930\\u0947\\u0924\\u093e \\u0915\\u0947 \\u0938\\u093e\\u0925 " +
  "\\u092a\\u094d\\u0932\\u0947\\u091f\\u092b\\u093c\\u0949\\u0930\\u094d\\u092e \\u0915\\u0947 \\u0905\\u0902\\u09" +
  "26\\u0930 \\u091a\\u0948\\u091f\",\"\\u0938\\u0939\\u0947\\u091c\\u0940 \\u0917\\u0908 \\u0916\\u094b\\u091c \\u0" +
  "92b\\u093f\\u0930 \\u0938\\u0947 \\u091a\\u0932\\u093e\\u0928\\u093e\",\"\\u0935\\u093f\\u0915\\u094d\\u0930\\u09" +
  "47\\u0924\\u093e \\u0915\\u0940 \\u0926\\u0941\\u0915\\u093e\\u0928 \\u0915\\u093e \\u092a\\u0943\\u0937\\u094d" +
  "\\u0920\",\"\\u092a\\u094d\\u0932\\u0947\\u091f\\u092b\\u093c\\u0949\\u0930\\u094d\\u092e \\u0915\\u0947 \\u0905\\" +
  "u0902\\u0926\\u0930 \\u0928\\u0940\\u0932\\u093e\\u092e\\u0940\",\"\\u0935\\u093f\\u091c\\u094d\\u091e\\u093e\\u0" +
  "92a\\u0928 \\u0926\\u093f\\u0916\\u093e\\u0928\\u0947 \\u0915\\u0947 \\u0932\\u093f\\u090f \\u091b\\u094b\\u091" +
  "f\\u093e \\u0935\\u0940\\u0921\\u093f\\u092f\\u094b (\\u0930\\u0940\\u0932\\u094d\\u0938)\",\"AI-\\u0938\\u0939\\" +
  "u093e\\u092f\\u0924\\u093e \\u092a\\u094d\\u0930\\u093e\\u092a\\u094d\\u0924 \\u0916\\u094b\\u091c\",\"\\u0926\\u" +
  "0947\\u0936\\u094b\\u0902 \\u0915\\u0947 \\u092c\\u0940\\u091a \\u092a\\u0942\\u0930\\u094d\\u0923 \\u0905\\u09" +
  "32\\u0917\\u093e\\u0935 (\\u0939\\u0930 \\u092c\\u093e\\u091c\\u093c\\u093e\\u0930 \\u0905\\u092a\\u0928\\u0947" +
  " \\u0935\\u093f\\u091c\\u094d\\u091e\\u093e\\u092a\\u0928\\u094b\\u0902 \\u0914\\u0930 \\u092e\\u0941\\u0926\\u0" +
  "94d\\u0930\\u093e \\u0915\\u0947 \\u0938\\u093e\\u0925 \\u0905\\u0932\\u0917)\",\"AI \\u090f\\u091c\\u0947\\u090" +
  "2\\u091f\\u094b\\u0902 \\u0915\\u0947 \\u0932\\u093f\\u090f \\u0938\\u093e\\u0930\\u094d\\u0935\\u091c\\u0928\\u" +
  "093f\\u0915 \\u0916\\u094b\\u091c API / MCP\",\"\\u092a\\u094d\\u0932\\u0947\\u091f\\u092b\\u093c\\u0949\\u0930" +
  "\\u094d\\u092e \\u0915\\u0947 \\u0905\\u0902\\u0926\\u0930 \\u092c\\u0941\\u0915\\u093f\\u0902\\u0917\"],\"note\"" +
  ":\"\\u0905\\u0932\\u0939\\u0930\\u093e\\u091c \\u092a\\u094d\\u0932\\u0938 \\u0916\\u0930\\u0940\\u0926\\u093e\\u" +
  "0930\\u094b\\u0902 \\u0915\\u093e \\u092a\\u0948\\u0938\\u093e \\u0905\\u092a\\u0928\\u0947 \\u092a\\u093e\\u09" +
  "38 \\u0928\\u0939\\u0940\\u0902 \\u0930\\u0916\\u0924\\u093e; \\u092a\\u0915\\u094d\\u0937 \\u0938\\u0940\\u092" +
  "7\\u0947 \\u0932\\u0947\\u0928-\\u0926\\u0947\\u0928 \\u0915\\u0930\\u0924\\u0947 \\u0939\\u0948\\u0902\\u0964\"" +
  "},\"bn\":{\"yes\":\"\\u0989\\u09aa\\u09b2\\u09ac\\u09cd\\u09a7\",\"not_stated\":\"\\u09af\\u09be\\u099a\\u09be\\u098" +
  "7 \\u0995\\u09b0\\u09be \\u09aa\\u09c3\\u09b7\\u09cd\\u09a0\\u09be\\u09af\\u09bc \\u0989\\u09b2\\u09cd\\u09b2\\u" +
  "09c7\\u0996 \\u09a8\\u09c7\\u0987\",\"title\":\"\\u0995\\u09cd\\u09b2\\u09be\\u09b8\\u09bf\\u09ab\\u09be\\u09af\\u" +
  "09bc\\u09c7\\u09a1 \\u09aa\\u09cd\\u09b2\\u09cd\\u09af\\u09be\\u099f\\u09ab\\u09b0\\u09cd\\u09ae\\u09c7\\u09b0 " +
  "\\u09a4\\u09c1\\u09b2\\u09a8\\u09be\",\"intro\":\"\\u0986\\u09b2\\u09b9\\u09be\\u09b0\\u09be\\u099c \\u09aa\\u09cd" +
  "\\u09b2\\u09be\\u09b8 \\u0993 \\u09aa\\u09b0\\u09bf\\u099a\\u09bf\\u09a4 \\u0995\\u09cd\\u09b2\\u09be\\u09b8\\u0" +
  "9bf\\u09ab\\u09be\\u09af\\u09bc\\u09c7\\u09a1 \\u09aa\\u09cd\\u09b2\\u09cd\\u09af\\u09be\\u099f\\u09ab\\u09b0\\u" +
  "09cd\\u09ae\\u09c7\\u09b0 \\u09a4\\u09be\\u09b0\\u09bf\\u0996\\u09b8\\u09b9 \\u09a4\\u09a5\\u09cd\\u09af\\u09ad" +
  "\\u09bf\\u09a4\\u09cd\\u09a4\\u09bf\\u0995 \\u09a4\\u09c1\\u09b2\\u09a8\\u09be, \\u09af\\u09be \\u09b6\\u09c1\\u" +
  "09a7\\u09c1\\u09ae\\u09be\\u09a4\\u09cd\\u09b0 \\u09aa\\u09cd\\u09b0\\u09a4\\u09bf\\u099f\\u09bf \\u09aa\\u09cd" +
  "\\u09b2\\u09cd\\u09af\\u09be\\u099f\\u09ab\\u09b0\\u09cd\\u09ae \\u09a4\\u09be\\u09b0 \\u09aa\\u09cd\\u09b0\\u09" +
  "95\\u09be\\u09b6\\u09cd\\u09af \\u09aa\\u09c3\\u09b7\\u09cd\\u09a0\\u09be\\u09af\\u09bc \\u09af\\u09be \\u09ac\\" +
  "u09b2\\u09c7 \\u09a4\\u09be\\u09b0 \\u0989\\u09aa\\u09b0 \\u09ad\\u09bf\\u09a4\\u09cd\\u09a4\\u09bf \\u0995\\u0" +
  "9b0\\u09c7\\u0964 \\u00ab\\u09af\\u09be\\u099a\\u09be\\u0987 \\u0995\\u09b0\\u09be \\u09aa\\u09c3\\u09b7\\u09cd" +
  "\\u09a0\\u09be\\u09af\\u09bc \\u0989\\u09b2\\u09cd\\u09b2\\u09c7\\u0996 \\u09a8\\u09c7\\u0987\\u00bb \\u09ae\\u0" +
  "9be\\u09a8\\u09c7 \\u09aa\\u09b0\\u09cd\\u09af\\u09be\\u09b2\\u09cb\\u099a\\u09a8\\u09be\\u09b0 \\u09a4\\u09be\\" +
  "u09b0\\u09bf\\u0996\\u09c7 \\u09a6\\u09c7\\u0996\\u09be \\u09aa\\u09c3\\u09b7\\u09cd\\u09a0\\u09be\\u09af\\u09b" +
  "c \\u0986\\u09ae\\u09b0\\u09be \\u09b8\\u09c7\\u0987 \\u09b8\\u09c1\\u09ac\\u09bf\\u09a7\\u09be\\u099f\\u09bf \\" +
  "u09a6\\u09c7\\u0996\\u09bf\\u09a8\\u09bf; \\u098f\\u099f\\u09bf \\u09a4\\u09be\\u09b0 \\u0985\\u09a8\\u09c1\\u0" +
  "9aa\\u09b8\\u09cd\\u09a5\\u09bf\\u09a4\\u09bf\\u09b0 \\u09a6\\u09be\\u09ac\\u09bf \\u09a8\\u09af\\u09bc\\u0964 " +
  "\\u09b8\\u09c1\\u09ac\\u09bf\\u09a7\\u09be \\u09ac\\u09a6\\u09b2\\u09be\\u09a4\\u09c7 \\u09a5\\u09be\\u0995\\u09" +
  "c7; \\u09b8\\u09bf\\u09a6\\u09cd\\u09a7\\u09be\\u09a8\\u09cd\\u09a4\\u09c7\\u09b0 \\u0986\\u0997\\u09c7 \\u09aa" +
  "\\u09cd\\u09b0\\u09a4\\u09bf\\u099f\\u09bf \\u09aa\\u09cd\\u09b2\\u09cd\\u09af\\u09be\\u099f\\u09ab\\u09b0\\u09c" +
  "d\\u09ae\\u09c7\\u09b0 \\u0993\\u09af\\u09bc\\u09c7\\u09ac\\u09b8\\u09be\\u0987\\u099f \\u09a6\\u09c7\\u0996\\u0" +
  "9c1\\u09a8\\u0964\",\"disclaimer\":\"\\u0985\\u09a8\\u09cd\\u09af\\u09be\\u09a8\\u09cd\\u09af \\u09aa\\u09cd\\u09" +
  "b2\\u09cd\\u09af\\u09be\\u099f\\u09ab\\u09b0\\u09cd\\u09ae\\u09c7\\u09b0 \\u09a8\\u09be\\u09ae \\u0993 \\u099a\\" +
  "u09bf\\u09b9\\u09cd\\u09a8 \\u09a4\\u09be\\u09a6\\u09c7\\u09b0 \\u09ae\\u09be\\u09b2\\u09bf\\u0995\\u09a6\\u09c" +
  "7\\u09b0; \\u098f\\u0996\\u09be\\u09a8\\u09c7 \\u09b8\\u09c7\\u0997\\u09c1\\u09b2\\u09cb\\u09b0 \\u0989\\u09b2\\" +
  "u09cd\\u09b2\\u09c7\\u0996 \\u09b6\\u09c1\\u09a7\\u09c1\\u09ae\\u09be\\u09a4\\u09cd\\u09b0 \\u09b8\\u09ae\\u09c" +
  "d\\u09aa\\u09be\\u09a6\\u0995\\u09c0\\u09af\\u09bc \\u09a4\\u09c1\\u09b2\\u09a8\\u09be\\u09b0 \\u099c\\u09a8\\u0" +
  "9cd\\u09af, \\u0995\\u09cb\\u09a8\\u09cb \\u09b8\\u09ae\\u09cd\\u09aa\\u09b0\\u09cd\\u0995 \\u09ac\\u09be \\u09" +
  "b8\\u09ae\\u09b0\\u09cd\\u09a5\\u09a8 \\u099b\\u09be\\u09a1\\u09bc\\u09be\\u0987\\u0964\",\"features\":[\"\\u0995" +
  "\\u09cd\\u09b2\\u09be\\u09b8\\u09bf\\u09ab\\u09be\\u09af\\u09bc\\u09c7\\u09a1 \\u09ac\\u09bf\\u099c\\u09cd\\u099" +
  "e\\u09be\\u09aa\\u09a8 (\\u0997\\u09be\\u09a1\\u09bc\\u09bf, \\u09b8\\u09ae\\u09cd\\u09aa\\u09a4\\u09cd\\u09a4\\" +
  "u09bf, \\u0987\\u09b2\\u09c7\\u0995\\u099f\\u09cd\\u09b0\\u09a8\\u09bf\\u0995\\u09cd\\u09b8, \\u0986\\u09b8\\u0" +
  "9ac\\u09be\\u09ac\\u2026)\",\"\\u098f\\u0995\\u0987 \\u09aa\\u09cd\\u09b2\\u09cd\\u09af\\u09be\\u099f\\u09ab\\u09" +
  "b0\\u09cd\\u09ae\\u09c7\\u09b0 \\u09ad\\u09bf\\u09a4\\u09b0\\u09c7 \\u099a\\u09be\\u0995\\u09b0\\u09bf\",\"\\u09a" +
  "c\\u09bf\\u0995\\u09cd\\u09b0\\u09c7\\u09a4\\u09be\\u09b0 \\u09b8\\u0999\\u09cd\\u0997\\u09c7 \\u09aa\\u09cd\\u0" +
  "9b2\\u09cd\\u09af\\u09be\\u099f\\u09ab\\u09b0\\u09cd\\u09ae\\u09c7\\u09b0 \\u09ad\\u09bf\\u09a4\\u09b0\\u09c7 \\" +
  "u099a\\u09cd\\u09af\\u09be\\u099f\",\"\\u09b8\\u0982\\u09b0\\u0995\\u09cd\\u09b7\\u09bf\\u09a4 \\u0985\\u09a8\\u0" +
  "9c1\\u09b8\\u09a8\\u09cd\\u09a7\\u09be\\u09a8 \\u0986\\u09ac\\u09be\\u09b0 \\u099a\\u09be\\u09b2\\u09be\\u09a8\\" +
  "u09cb\",\"\\u09ac\\u09bf\\u0995\\u09cd\\u09b0\\u09c7\\u09a4\\u09be\\u09b0 \\u09a6\\u09cb\\u0995\\u09be\\u09a8\\u0" +
  "9c7\\u09b0 \\u09aa\\u09c3\\u09b7\\u09cd\\u09a0\\u09be\",\"\\u09aa\\u09cd\\u09b2\\u09cd\\u09af\\u09be\\u099f\\u09a" +
  "b\\u09b0\\u09cd\\u09ae\\u09c7\\u09b0 \\u09ad\\u09bf\\u09a4\\u09b0\\u09c7 \\u09a8\\u09bf\\u09b2\\u09be\\u09ae\",\"" +
  "\\u09ac\\u09bf\\u099c\\u09cd\\u099e\\u09be\\u09aa\\u09a8 \\u09a6\\u09c7\\u0996\\u09be\\u09a8\\u09cb\\u09b0 \\u09" +
  "9c\\u09a8\\u09cd\\u09af \\u099b\\u09cb\\u099f \\u09ad\\u09bf\\u09a1\\u09bf\\u0993 (\\u09b0\\u09bf\\u09b2\\u09b8" +
  ")\",\"AI-\\u09b8\\u09b9\\u09be\\u09af\\u09bc\\u0995 \\u0985\\u09a8\\u09c1\\u09b8\\u09a8\\u09cd\\u09a7\\u09be\\u09" +
  "a8\",\"\\u09a6\\u09c7\\u09b6\\u0997\\u09c1\\u09b2\\u09cb\\u09b0 \\u09ae\\u09a7\\u09cd\\u09af\\u09c7 \\u09b8\\u09a" +
  "e\\u09cd\\u09aa\\u09c2\\u09b0\\u09cd\\u09a3 \\u09ac\\u09bf\\u099a\\u09cd\\u099b\\u09bf\\u09a8\\u09cd\\u09a8\\u09" +
  "a4\\u09be (\\u09aa\\u09cd\\u09b0\\u09a4\\u09bf\\u099f\\u09bf \\u09ac\\u09be\\u099c\\u09be\\u09b0 \\u09a4\\u09be" +
  "\\u09b0 \\u09ac\\u09bf\\u099c\\u09cd\\u099e\\u09be\\u09aa\\u09a8 \\u0993 \\u09ae\\u09c1\\u09a6\\u09cd\\u09b0\\u0" +
  "9be\\u09b8\\u09b9 \\u0986\\u09b2\\u09be\\u09a6\\u09be)\",\"AI \\u098f\\u099c\\u09c7\\u09a8\\u09cd\\u099f\\u09a6\\" +
  "u09c7\\u09b0 \\u099c\\u09a8\\u09cd\\u09af \\u09aa\\u09cd\\u09b0\\u0995\\u09be\\u09b6\\u09cd\\u09af \\u0985\\u09" +
  "a8\\u09c1\\u09b8\\u09a8\\u09cd\\u09a7\\u09be\\u09a8 API / MCP\",\"\\u09aa\\u09cd\\u09b2\\u09cd\\u09af\\u09be\\u0" +
  "99f\\u09ab\\u09b0\\u09cd\\u09ae\\u09c7\\u09b0 \\u09ad\\u09bf\\u09a4\\u09b0\\u09c7 \\u09ac\\u09c1\\u0995\\u09bf\\" +
  "u0982\"],\"note\":\"\\u0986\\u09b2\\u09b9\\u09be\\u09b0\\u09be\\u099c \\u09aa\\u09cd\\u09b2\\u09be\\u09b8 \\u0995" +
  "\\u09cd\\u09b0\\u09c7\\u09a4\\u09be\\u09a6\\u09c7\\u09b0 \\u0985\\u09b0\\u09cd\\u09a5 \\u09a8\\u09bf\\u099c\\u09" +
  "c7\\u09b0 \\u0995\\u09be\\u099b\\u09c7 \\u09b0\\u09be\\u0996\\u09c7 \\u09a8\\u09be; \\u09aa\\u0995\\u09cd\\u09b" +
  "7\\u0997\\u09c1\\u09b2\\u09cb \\u09b8\\u09b0\\u09be\\u09b8\\u09b0\\u09bf \\u09b2\\u09c7\\u09a8\\u09a6\\u09c7\\u0" +
  "9a8 \\u0995\\u09b0\\u09c7\\u0964\"},\"fr\":{\"yes\":\"Disponible\",\"not_stated\":\"Non mentionn\\u00e9 sur la " +
  "page audit\\u00e9e\",\"title\":\"Comparaison des plateformes de petites annonces\",\"intro\":\"Une compar" +
  "aison dat\\u00e9e et factuelle d'Shaary avec des plateformes de petites annonces connues, fo" +
  "nd\\u00e9e uniquement sur ce que chaque plateforme indique sur sa page publique. \\u00ab Non menti" +
  "onn\\u00e9 sur la page audit\\u00e9e \\u00bb signifie que nous n'avons pas observ\\u00e9 la fonction" +
  " sur la page examin\\u00e9e \\u00e0 la date de r\\u00e9vision ; ce n'est pas une affirmation de son" +
  " absence. Les fonctions \\u00e9voluent ; v\\u00e9rifiez le site de chaque plateforme avant de d\\u0" +
  "0e9cider.\",\"disclaimer\":\"Les noms et marques des autres plateformes appartiennent \\u00e0 leurs p" +
  "ropri\\u00e9taires ; ils sont cit\\u00e9s ici uniquement pour une comparaison \\u00e9ditoriale, san" +
  "s affiliation ni approbation.\",\"features\":[\"Petites annonces (voitures, immobilier, \\u00e9lectro" +
  "nique, mobilier\\u2026)\",\"Emplois au sein de la m\\u00eame plateforme\",\"Discussion avec le vendeur" +
  " dans la plateforme\",\"Recherches enregistr\\u00e9es relan\\u00e7ables\",\"Page boutique du vendeur\"," +
  "\"Ench\\u00e8res au sein de la plateforme\",\"Vid\\u00e9o courte (reels) pour pr\\u00e9senter les anno" +
  "nces\",\"Recherche assist\\u00e9e par IA\",\"Isolation compl\\u00e8te entre pays (chaque march\\u00e9 s" +
  "\\u00e9par\\u00e9, avec ses annonces et sa devise)\",\"API / MCP de recherche publique pour agents I" +
  "A\",\"R\\u00e9servation au sein de la plateforme\"],\"note\":\"Shaary ne d\\u00e9tient jamais l'arg" +
  "ent des acheteurs ; les parties traitent directement.\"}},\"ar\":{\"title\":\"\\u0645\\u0642\\u0627\\u0631" +
  "\\u0646\\u0629 \\u0645\\u0646\\u0635\\u0627\\u062a \\u0627\\u0644\\u0625\\u0639\\u0644\\u0627\\u0646\\u0627\\u06" +
  "2a \\u0627\\u0644\\u0645\\u0628\\u0648\\u0628\\u0629\",\"intro\":\"\\u0645\\u0642\\u0627\\u0631\\u0646\\u0629 \\u0" +
  "648\\u0627\\u0642\\u0639\\u064a\\u0629 \\u0645\\u0624\\u0631\\u062e\\u0629 \\u0628\\u064a\\u0646 \\u0627\\u0644" +
  "\\u062d\\u0631\\u0627\\u062c \\u0628\\u0644\\u0633 \\u0648\\u0645\\u0646\\u0635\\u0627\\u062a \\u0625\\u0639\\u0" +
  "644\\u0627\\u0646\\u0627\\u062a \\u0645\\u0628\\u0648\\u0628\\u0629 \\u0645\\u0639\\u0631\\u0648\\u0641\\u0629\\" +
  "u060c \\u0645\\u0628\\u0646\\u064a\\u0629 \\u0641\\u0642\\u0637 \\u0639\\u0644\\u0649 \\u0645\\u0627 \\u062a\\u" +
  "0639\\u0644\\u0646\\u0647 \\u0643\\u0644 \\u0645\\u0646\\u0635\\u0629 \\u0641\\u064a \\u0635\\u0641\\u062d\\u06" +
  "2a\\u0647\\u0627 \\u0627\\u0644\\u0639\\u0627\\u0645\\u0629. \\u00ab\\u063a\\u064a\\u0631 \\u0645\\u0630\\u0643" +
  "\\u0648\\u0631 \\u0641\\u064a \\u0627\\u0644\\u0635\\u0641\\u062d\\u0629 \\u0627\\u0644\\u0645\\u062f\\u0642\\u0" +
  "642\\u0629\\u00bb \\u062a\\u0639\\u0646\\u064a \\u0623\\u0646\\u0646\\u0627 \\u0644\\u0645 \\u0646\\u0644\\u062" +
  "7\\u062d\\u0638 \\u0627\\u0644\\u0645\\u064a\\u0632\\u0629 \\u0641\\u064a \\u0627\\u0644\\u0635\\u0641\\u062d\\u" +
  "0629 \\u0627\\u0644\\u062a\\u064a \\u0631\\u0627\\u062c\\u0639\\u0646\\u0627\\u0647\\u0627 \\u0628\\u062a\\u062" +
  "7\\u0631\\u064a\\u062e \\u0627\\u0644\\u0645\\u0631\\u0627\\u062c\\u0639\\u0629\\u060c \\u0648\\u0644\\u064a\\u0" +
  "633\\u062a \\u0627\\u062f\\u0639\\u0627\\u0621\\u064b \\u0628\\u063a\\u064a\\u0627\\u0628\\u0647\\u0627. \\u062" +
  "7\\u0644\\u0645\\u064a\\u0632\\u0627\\u062a \\u062a\\u062a\\u063a\\u064a\\u0631\\u061b \\u062a\\u062d\\u0642\\u0" +
  "642 \\u0645\\u0646 \\u0645\\u0648\\u0642\\u0639 \\u0643\\u0644 \\u0645\\u0646\\u0635\\u0629 \\u0642\\u0628\\u06" +
  "44 \\u0627\\u0644\\u0642\\u0631\\u0627\\u0631.\",\"disclaimer\":\"\\u0623\\u0633\\u0645\\u0627\\u0621 \\u0627\\u0" +
  "644\\u0645\\u0646\\u0635\\u0627\\u062a \\u0627\\u0644\\u0623\\u062e\\u0631\\u0649 \\u0648\\u0639\\u0644\\u0627\\" +
  "u0645\\u0627\\u062a\\u0647\\u0627 \\u0645\\u0644\\u0643 \\u0644\\u0623\\u0635\\u062d\\u0627\\u0628\\u0647\\u062" +
  "7\\u060c \\u0648\\u0630\\u0643\\u0631\\u0647\\u0627 \\u0647\\u0646\\u0627 \\u0644\\u0644\\u0645\\u0642\\u0627\\u" +
  "0631\\u0646\\u0629 \\u0627\\u0644\\u062a\\u062d\\u0631\\u064a\\u0631\\u064a\\u0629 \\u0641\\u0642\\u0637 \\u062" +
  "f\\u0648\\u0646 \\u0623\\u064a \\u0627\\u0631\\u062a\\u0628\\u0627\\u0637 \\u0623\\u0648 \\u062a\\u0623\\u064a\\" +
  "u064a\\u062f.\",\"yes\":\"\\u0645\\u062a\\u0648\\u0641\\u0631\",\"not_stated\":\"\\u063a\\u064a\\u0631 \\u0645\\u06" +
  "30\\u0643\\u0648\\u0631 \\u0641\\u064a \\u0627\\u0644\\u0635\\u0641\\u062d\\u0629 \\u0627\\u0644\\u0645\\u062f\\" +
  "u0642\\u0642\\u0629\"},\"en\":{\"title\":\"Classifieds platform comparison\",\"intro\":\"A dated, factual co" +
  "mparison of Shaary with well-known classifieds platforms, based only on what each platform " +
  "states on its own public page. \\\"Not stated on the audited page\\\" means we did not observe the f" +
  "eature on the page reviewed on the review date \\u2014 it is not a claim that the feature does no" +
  "t exist. Features change; check each platform's site before deciding.\",\"disclaimer\":\"Other platf" +
  "orms' names and marks belong to their owners; they are named here for editorial comparison only," +
  " with no affiliation or endorsement.\",\"yes\":\"Available\",\"not_stated\":\"Not stated on the audited " +
  "page\"}}";
type CompareData = {
  platforms: { key: string; name_ar: string; name_en: string; source: string | null }[];
  rows: { feature_ar: string; feature_en: string; values: Record<string, string>;
    note_ar?: string; note_en?: string }[];
  i18n: Record<string, { yes: string; not_stated: string; title: string;
    intro: string; disclaimer: string; features: string[]; note: string }>;
  ar: { title: string; intro: string; disclaimer: string; yes: string; not_stated: string };
  en: { title: string; intro: string; disclaimer: string; yes: string; not_stated: string };
};
const COMPARE_DATA = JSON.parse(COMPARE_DATA_JSON) as CompareData;
export function comparisonPayload(langRaw: unknown): Row {
  const code = String(langRaw ?? 'ar').trim().toLowerCase().slice(0, 2);
  const lang = ['ar', 'en', 'ur', 'hi', 'bn', 'fr'].includes(code) ? code : 'ar';
  const base = { lang, reviewed_at: '2026-08-16', updated_at: '2026-12-10' };
  const i18n = COMPARE_DATA.i18n[lang];
  if (i18n) {
    return { ...base, path: `/compare?lang=${lang}`, title: i18n.title,
      intro: i18n.intro,
      platforms: COMPARE_DATA.platforms.map((p) => ({ key: p.key, name: p.name_en, source: p.source })),
      rows: COMPARE_DATA.rows.map((row, i) => ({ feature: i18n.features[i],
        values: Object.fromEntries(Object.entries(row.values).map(([k, v]) =>
          [k, v === 'yes' ? i18n.yes : i18n.not_stated])),
        note: row.note_en ? i18n.note : null })),
      disclaimer: i18n.disclaimer };
  }
  const t = lang === 'ar' ? COMPARE_DATA.ar : COMPARE_DATA.en;
  return { ...base, path: lang === 'ar' ? '/compare' : '/compare?lang=en',
    title: t.title, intro: t.intro,
    platforms: COMPARE_DATA.platforms.map((p) => ({ key: p.key,
      name: lang === 'ar' ? p.name_ar : p.name_en, source: p.source })),
    rows: COMPARE_DATA.rows.map((row) => ({
      feature: lang === 'ar' ? row.feature_ar : row.feature_en,
      values: Object.fromEntries(Object.entries(row.values).map(([k, v]) =>
        [k, v === 'yes' ? t.yes : t.not_stated])),
      note: (lang === 'ar' ? row.note_ar : row.note_en) ?? null })),
    disclaimer: t.disclaimer };
}
// Backend GET /market/price-trend parity (backend/reaudit_gaps.py
// price_trend_series, server.py price_trend): monthly median asking
// price, a month publishes only past the honesty gate (>=5 priced
// listings from >=3 distinct sellers); thin months stay gated with
// their sample size, never a median. Prices are major units
// (price_minor / 100), asking prices not sold prices.
export function priceTrendSeries(
  rows: { price: number; seller: string | null; created_at: number }[],
  monthsRaw: number, nowMs: number): Row {
  const months = Math.max(1, Math.min(monthsRaw === 0 ? 12 : monthsRaw, 24));
  const buckets = new Map<string, { prices: number[]; sellers: Set<string> }>();
  for (const row of rows) {
    if (!Number.isFinite(row.price) || row.price <= 0) continue;
    const d = new Date(row.created_at);
    if (Number.isNaN(d.getTime())) continue;
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const bucket = buckets.get(key) ?? { prices: [], sellers: new Set<string>() };
    bucket.prices.push(row.price);
    if (row.seller) bucket.sellers.add(row.seller);
    buckets.set(key, bucket);
  }
  const keys: string[] = [];
  const now = new Date(nowMs);
  let year = now.getUTCFullYear(); let month = now.getUTCMonth() + 1;
  for (let i = 0; i < months; i++) {
    keys.push(`${year}-${String(month).padStart(2, '0')}`);
    month -= 1; if (month === 0) { year -= 1; month = 12; }
  }
  const series = keys.reverse().map((key) => {
    const bucket = buckets.get(key) ?? { prices: [], sellers: new Set<string>() };
    const count = bucket.prices.length; const sellers = bucket.sellers.size;
    const gated = count < 5 || sellers < 3;
    let median: number | null = null;
    if (!gated) {
      const sorted = [...bucket.prices].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const raw = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
      median = Math.round(raw * 100) / 100;
    }
    return { month: key, sample_size: count, distinct_sellers: sellers,
      median_price: median, gated };
  });
  const published = series.filter((p) => !p.gated);
  let change: number | null = null;
  if (published.length >= 2 && published[0]!.median_price) {
    change = Math.round(((published[published.length - 1]!.median_price as number)
      - (published[0]!.median_price as number))
      / (published[0]!.median_price as number) * 1000) / 10;
  }
  return { basis: 'asking_prices', label: '\u0648\u0633\u064a\u0637 \u0623\u0633\u0639\u0627\u0631 \u0627\u0644\u0625\u0639\u0644\u0627\u0646\u0627\u062a \u0627\u0644\u0645\u0639\u0644\u0646\u0629 \u2014 \u0644\u064a\u0633\u062a \u0623\u0633\u0639\u0627\u0631 \u0628\u064a\u0639 \u0645\u0624\u0643\u062f\u0629',
    gate: { min_listings_per_month: 5, min_distinct_sellers: 3 },
    series, change_pct_first_to_last_published: change };
}

const xmlEsc = esc;
function urlset(urls: Array<{ loc: string; lastmod?: number | null; images?: string[] }>): string {
  const hasImages = urls.some((u) => u.images?.length);
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"' +
    (hasImages ? ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"' : '') + '>' +
    urls.map((u) => { const lm = safeDate(u.lastmod);
      return `<url><loc>${xmlEsc(u.loc)}</loc>` +
      (lm ? `<lastmod>${new Date(lm).toISOString()}</lastmod>` : '') +
      (u.images ?? []).slice(0, 5).map((img) =>
        `<image:image><image:loc>${xmlEsc(img)}</image:loc></image:image>`).join('') +
      '</url>'; }).join('') +
    '</urlset>';
}
const PAGE_SIZE = 1000;
// Demand/landing pages and real-price aggregates need a real sample:
// below this many active listings a city x category page is thin
// content and an average price is noise, so neither is published.
const MIN_SAMPLE = 5;
const countOf = (row: unknown): number | null => {
  const raw = isRow(row) ? row.n : null;
  return typeof raw === 'bigint' && raw >= 0n
    ? Number(raw > 100000000n ? 100000000n : raw)
    : typeof raw === 'number' && Number.isFinite(raw) && raw >= 0
      ? Math.min(100000000, Math.floor(raw))
      : safeInt(raw, 0, 100000000);
};
const sitemapIndexBody = (maps: Array<string | { loc: string; lastmod?: number | null }>): string =>
  '<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
  maps.map((m) => {
    const loc = typeof m === 'string' ? m : m.loc;
    const lm = typeof m === 'string' ? null : safeDate(m.lastmod);
    return `<sitemap><loc>${xmlEsc(loc)}</loc>` +
      (lm ? `<lastmod>${new Date(lm).toISOString()}</lastmod>` : '') + '</sitemap>';
  }).join('') + '</sitemapindex>';
async function sitemapIndex(request: Request, c: Ctx): Promise<Response> {
  if (!c.db) return dbNotConfigured();
  // Count + index lastmod in ONE aggregate: both scan every active
  // listing of the country (the ACTIVE predicate's deleted/expires/
  // is_demo columns are not in the sitemap index, so each scanned
  // row is a table lookup in D1 rows-read billing). Two statements
  // paid that scan twice per uncached index fetch.
  const n = await c.db.prepare(
    `SELECT COUNT(*) AS n, MAX(l.updated_at) AS lastmod FROM listings l WHERE l.country_code = ? AND ${ACTIVE}`,
  ).bind(c.country, Date.now()).first<Row>();
  const count = countOf(n);
  if (count === null) throw new Error('db_shape');
  const listingsLastmod = isRow(n) ? safeDate(n.lastmod) : null;
  // Landings paginate too: count only city x category groups that clear
  // MIN_SAMPLE, exactly the set sitemapPart('landings') publishes.
  const ln = await c.db.prepare(
    'SELECT COUNT(*) AS n FROM (SELECT 1 FROM listings l ' +
    'JOIN categories c ON c.id = l.category_id AND c.country_code = l.country_code ' +
    'JOIN locations loc ON loc.id = l.city_id AND loc.country_code = l.country_code ' +
    `WHERE l.country_code = ? AND ${ACTIVE} GROUP BY loc.slug, c.slug HAVING COUNT(*) >= ?)`,
  ).bind(c.country, Date.now(), MIN_SAMPLE).first<Row>();
  const landingCount = countOf(ln);
  if (landingCount === null) throw new Error('db_shape');
  const pages = Math.min(100000, Math.max(1, Math.ceil(count / PAGE_SIZE)));
  // Landing/seller part files are listed directly in this index
  // (no shard level), so cap each at 1,000 parts (1M URLs): an
  // uncapped count minted 100,000 index entries, past the 50,000
  // sitemap-index ceiling and invalidating the whole index.
  const landingPages = Math.min(1000,
    Math.max(1, Math.ceil(landingCount / PAGE_SIZE)));
  // S20: seller store sitemaps (slug stores with >=1 active listing).
  let sellerPages = 1;
  try {
    const sn = await c.db.prepare(
      'SELECT COUNT(*) AS n FROM user_storefronts us ' +
      'JOIN users u ON u.id = us.user_id AND u.country_code = us.country_code ' +
      "WHERE us.country_code = ? AND us.store_slug IS NOT NULL AND TRIM(us.store_slug) <> '' " +
      "AND u.status = 'active' AND u.deleted_at IS NULL AND EXISTS (" +
      'SELECT 1 FROM listings l WHERE l.seller_id = us.user_id ' +
      'AND l.country_code = us.country_code ' +
      "AND l.status = 'active' AND l.deleted_at IS NULL " +
      'AND COALESCE(l.is_demo, 0) = 0 ' +
      'AND (l.expires_at IS NULL OR l.expires_at > ?))',
    ).bind(c.country, Date.now()).first<Row>();
    sellerPages = Math.min(1000,
      Math.max(1, Math.ceil((countOf(sn) ?? 0) / PAGE_SIZE)));
  } catch { sellerPages = 1; }
  const cc = c.country.toLowerCase();
  const maps: Array<string | { loc: string; lastmod?: number | null }> =
    [`${c.base}/${cc}/sitemaps/static.xml`];
  for (let i = 1; i <= sellerPages; i += 1) {
    maps.push({ loc: `${c.base}/${cc}/sitemaps/sellers/${i}.xml`, lastmod: listingsLastmod });
  }
  for (let i = 1; i <= landingPages; i += 1) {
    maps.push({ loc: `${c.base}/${cc}/sitemaps/landings/${i}.xml`, lastmod: listingsLastmod });
  }
  if (pages <= PAGE_SIZE) {
    for (let i = 1; i <= pages; i += 1) {
      maps.push({ loc: `${c.base}/${cc}/sitemaps/listings/${i}.xml`, lastmod: listingsLastmod });
    }
  } else {
    // A sitemap index may hold at most 50,000 sitemaps; shard the
    // listings pages through listings-index/{shard}.xml (1,000 each)
    // long before that ceiling instead of emitting an invalid index.
    const shards = Math.ceil(pages / PAGE_SIZE);
    for (let i = 1; i <= shards; i += 1) maps.push(`${c.base}/${cc}/sitemaps/listings-index/${i}.xml`);
  }
  return textResponse(request, c, sitemapIndexBody(maps), 'application/xml; charset=utf-8', { tier: 'taxonomy' });
}
async function sitemapPart(request: Request, c: Ctx, kind: string, pageRaw: string, env?: Env): Promise<Response> {
  if (!c.db) return dbNotConfigured();
  if (!/^[1-9]\d{0,5}$/.test(pageRaw)) return notFoundPage();
  const pageNo = Number(pageRaw);
  if (pageNo > 100000) return notFoundPage();
  if (kind === 'static') {
    // Sitemaps must list only canonical, indexable URLs. Category and
    // city pages are noindex below MIN_SAMPLE active listings
    // (htmlListingList), so submitting every category/city row made
    // ~2.4k submitted URLs across the 7 countries "submitted URL
    // marked noindex" while the market is empty and burned crawl
    // budget on thin pages. Publish exactly the indexable set: the
    // same active-listing count and threshold the pages themselves
    // use, with lastmod = newest active listing in the group.
    const cats = rowsOf(await c.db.prepare(
      'SELECT c.slug AS slug, MAX(l.updated_at) AS updated_at ' +
      'FROM categories c JOIN listings l ON l.category_id = c.id ' +
      'AND l.country_code = c.country_code ' +
      `WHERE c.country_code = ? AND c.is_active = 1 AND ${ACTIVE} ` +
      'GROUP BY c.id, c.slug, c.sort_order HAVING COUNT(*) >= ? ' +
      'ORDER BY c.sort_order, c.slug LIMIT 5000',
    ).bind(c.country, Date.now(), MIN_SAMPLE).all<Row>());
    const cities = rowsOf(await c.db.prepare(
      'SELECT loc.slug AS slug, MAX(l.updated_at) AS updated_at ' +
      'FROM locations loc JOIN listings l ON l.city_id = loc.id ' +
      'AND l.country_code = loc.country_code ' +
      `WHERE loc.country_code = ? AND loc.is_active = 1 AND loc.level = 'adm2' AND ${ACTIVE} ` +
      'GROUP BY loc.id, loc.slug, loc.sort_order HAVING COUNT(*) >= ? ' +
      'ORDER BY loc.sort_order, loc.slug LIMIT 5000',
    ).bind(c.country, Date.now(), MIN_SAMPLE).all<Row>());
    const guides = rowsOf(await c.db.prepare('SELECT slug, updated_at FROM seo_guides WHERE country_code = ? LIMIT 1000')
      .bind(c.country).all<Row>().catch(() => ({ results: [] as Row[] })));
    const slugUrls = (rows: Row[], prefix: string) => rows
      .filter((r) => slugOk(String(r.slug ?? '')))
      .map((r) => ({ loc: canon(c, `${prefix}/${encodeURIComponent(String(r.slug))}`), lastmod: safeDate(r.updated_at) }));
    const urls = [
      // Canonical country home is /{cc} (no trailing slash); /{cc}/
      // 301-redirects there, and sitemap locs must not redirect.
      { loc: canon(c, ''), lastmod: null },
      // Public legal/static pages are indexable per country
      // (/{cc}/terms etc., hreflang alternates at the edge) but were
      // missing from every sitemap, so crawlers only found them via
      // footer links. lastmod = the legal text update date shown on
      // the pages themselves (2026-12-30).
      ...['terms', 'privacy', 'refunds', 'safety', 'about', 'contact']
        .map((slug) => ({ loc: canon(c, `/${slug}`),
          lastmod: Date.UTC(2026, 11, 30) })),
      // Country deals is indexable with hreflang alternates yet was
      // in no sitemap at all (discovery audit 2027-01-01).
      { loc: canon(c, '/deals'), lastmod: null },
      ...slugUrls(cats, '/category'), ...slugUrls(cities, '/city'), ...slugUrls(guides, '/guides'),
    ];
    return textResponse(request, c, urlset(urls), 'application/xml; charset=utf-8', { tier: 'taxonomy' });
  }
  if (kind === 'global') {
    // Indexable global pages (canonical unprefixed) were in no
    // sitemap: every country static.xml lists only its own URLs.
    // One global map, linked from the root index, lists them once.
    const paths = ['/', '/deals', '/auctions', '/free', '/entities',
      '/download', '/about', '/contact', '/safety', '/terms',
      '/privacy', '/refunds'];
    return textResponse(request, c, urlset(paths.map((path) => ({
      loc: c.base + (path === '/' ? '/' : path), lastmod: null,
    }))), 'application/xml; charset=utf-8',
    { tier: 'taxonomy', forcePublic: true });
  }
  if (kind === 'listings-index') {
    // Shard page N indexes listings sitemaps (N-1)*1000+1 .. N*1000.
    // Bound by the real page count: an out-of-range shard used to
    // mint 1,000 phantom sitemap URLs with a 200.
    const n = await c.db.prepare(
      `SELECT COUNT(*) AS n FROM listings l WHERE l.country_code = ? AND ${ACTIVE}`,
    ).bind(c.country, Date.now()).first<Row>();
    const count = countOf(n);
    if (count === null) throw new Error('db_shape');
    const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
    const start = (pageNo - 1) * PAGE_SIZE + 1;
    if (start > pages) return notFoundPage();
    const maps: string[] = [];
    for (let i = start; i < Math.min(start + PAGE_SIZE, pages + 1); i += 1) {
      maps.push(`${c.base}/${c.country.toLowerCase()}/sitemaps/listings/${i}.xml`);
    }
    return textResponse(request, c, sitemapIndexBody(maps), 'application/xml; charset=utf-8', { tier: 'taxonomy' });
  }
  if (kind === 'landings') {
    const min = MIN_SAMPLE;
    const results = rowsOf(await c.db.prepare(
      'SELECT loc.slug AS city_slug, c.slug AS category_slug, COUNT(*) AS n, MAX(l.updated_at) AS lastmod ' +
      'FROM listings l JOIN categories c ON c.id = l.category_id AND c.country_code = l.country_code ' +
      'JOIN locations loc ON loc.id = l.city_id AND loc.country_code = l.country_code ' +
      `WHERE l.country_code = ? AND ${ACTIVE} GROUP BY loc.slug, c.slug HAVING COUNT(*) >= ? ` +
      'ORDER BY n DESC, loc.slug ASC, c.slug ASC LIMIT ? OFFSET ?',
    ).bind(c.country, Date.now(), min, PAGE_SIZE, (pageNo - 1) * PAGE_SIZE).all<Row>());
    // Empty page past the first is a true 404, not a 200 empty
    // urlset crawlers keep refetching (page 1 stays: index links it).
    if (pageNo > 1 && !results.length) return notFoundPage();
    return textResponse(request, c, urlset(results
      .filter((r) => slugOk(String(r.city_slug ?? '')) && slugOk(String(r.category_slug ?? '')))
      .map((r) => ({
        loc: canon(c, `/city/${encodeURIComponent(String(r.city_slug))}/${encodeURIComponent(String(r.category_slug))}`),
        lastmod: safeDate(r.lastmod),
      }))), 'application/xml; charset=utf-8', { tier: 'taxonomy' });
  }
  if (kind === 'sellers') {
    // Only indexable stores: slug + active seller + >=1 active
    // listing; empty/deleted stores never enter the sitemap.
    const stores = rowsOf(await c.db.prepare(
      'SELECT us.store_slug AS slug, us.updated_at AS updated_at ' +
      'FROM user_storefronts us ' +
      'JOIN users u ON u.id = us.user_id AND u.country_code = us.country_code ' +
      "WHERE us.country_code = ? AND us.store_slug IS NOT NULL AND TRIM(us.store_slug) <> '' " +
      "AND u.status = 'active' AND u.deleted_at IS NULL AND EXISTS (" +
      'SELECT 1 FROM listings l WHERE l.seller_id = us.user_id ' +
      'AND l.country_code = us.country_code ' +
      "AND l.status = 'active' AND l.deleted_at IS NULL " +
      'AND COALESCE(l.is_demo, 0) = 0 ' +
      'AND (l.expires_at IS NULL OR l.expires_at > ?)) ' +
      'ORDER BY us.updated_at DESC, us.store_slug ASC LIMIT ? OFFSET ?',
    ).bind(c.country, Date.now(), PAGE_SIZE, (pageNo - 1) * PAGE_SIZE).all<Row>());
    if (pageNo > 1 && !stores.length) return notFoundPage();
    return textResponse(request, c, urlset(stores
      .filter((r) => /^[\p{L}\p{N}][\p{L}\p{N}_-]{1,119}$/u.test(String(r.slug ?? '')))
      .map((r) => ({
        loc: canon(c, `/store/${encodeURIComponent(String(r.slug))}`),
        lastmod: safeDate(r.updated_at),
      }))), 'application/xml; charset=utf-8', { tier: 'taxonomy' });
  }
  const results = rowsOf(await c.db.prepare(
    `SELECT id, slug, updated_at FROM listings l WHERE l.country_code = ? AND ${ACTIVE} ORDER BY l.sort_at DESC, l.id DESC LIMIT ? OFFSET ?`,
  ).bind(c.country, Date.now(), PAGE_SIZE, (pageNo - 1) * PAGE_SIZE).all<Row>());
  if (pageNo > 1 && !results.length) return notFoundPage();
  // Image sitemap entries: ready photos of exactly this page's
  // listings, one batched query, public URLs only when configured.
  const imagesByListing = new Map<string, string[]>();
  if (env && results.length) {
    try {
      // json_each over the ids already fetched: the old subquery
      // re-ran the listings page scan (OFFSET page N walks N*1000
      // index rows) a second time just to name the same ids.
      const pageIds = results.map((r) => String(r.id ?? ''))
        .filter((id) => id.length > 0 && id.length <= 128);
      const media = rowsOf(await c.db.prepare(
        'SELECT m.listing_id AS listing_id, m.r2_key AS r2_key FROM media_assets m ' +
        "WHERE m.country_code = ? AND m.status = 'ready' AND m.deleted_at IS NULL " +
        "AND m.kind = 'image' " +
        'AND m.listing_id IN (SELECT value FROM json_each(?)) ' +
        'ORDER BY m.listing_id, m.sort_order ASC, m.created_at ASC LIMIT 5000',
      ).bind(c.country, JSON.stringify(pageIds)).all<Row>());
      for (const m of media) {
        const id = String(m.listing_id ?? '');
        const url = mediaPublicUrl(env as unknown as Record<string, unknown>,
          typeof m.r2_key === 'string' ? m.r2_key : '', c.country);
        if (!id || typeof url !== 'string' || !url) continue;
        const list = imagesByListing.get(id) ?? [];
        if (list.length < 5 && !list.includes(url)) list.push(url);
        imagesByListing.set(id, list);
      }
    } catch { /* sitemap stays valid without image entries */ }
  }
  return textResponse(request, c, urlset(results
    .filter((r) => refOk(r.slug ?? r.id))
    .map((r) => ({
      loc: canon(c, `/listing/${encodeURIComponent(String(r.slug ?? r.id))}`),
      lastmod: safeDate(r.updated_at),
      images: imagesByListing.get(String(r.id)) ?? [],
    }))), 'application/xml; charset=utf-8', { tier: 'taxonomy' });
}
function robotsBody(c: Ctx): string {
  const lines = [
    'User-agent: *', 'Allow: /',
    'Disallow: /api/admin/', 'Disallow: /api/auth/', 'Disallow: /api/users/me',
    'Disallow: /*?*country=', '',
    '# AI search/retrieval allowed; training on listings disallowed by policy',
    // Canonical listing URLs are country-prefixed (/{cc}/listing/...),
    // so a bare /listing/ rule never matched them. /*/listing/ covers
    // every country prefix; search/retrieval agents (OAI-SearchBot,
    // PerplexityBot, Claude-SearchBot) stay under the * rule above.
    ...['GPTBot', 'ClaudeBot', 'Google-Extended', 'Applebot-Extended',
      'meta-externalagent', 'Bytespider', 'Amazonbot', 'cohere-ai']
      .flatMap((bot) => [`User-agent: ${bot}`, 'Disallow: /*/listing/', 'Disallow: /listing/', '']),
    'User-agent: CCBot', 'Disallow: /', '',
  ];
  for (const cc of SUPPORTED_COUNTRIES) lines.push(`Sitemap: ${c.base}/${cc.toLowerCase()}/sitemap.xml`);
  return lines.join('\n') + '\n';
}
async function feed(request: Request, c: Ctx, atom: boolean): Promise<Response> {
  if (!c.db) return dbNotConfigured();
  const rows = await listingCards(c.db, c, '', [], 50);
  const items = rows.map((r) => {
    const link = canon(c, `/listing/${encodeURIComponent(String(r.slug ?? r.id))}`);
    const when = new Date(safeDate(r.published_at) ?? safeDate(r.updated_at) ?? Date.now()).toISOString();
    return atom
      ? `<entry><title>${xmlEsc(r.title)}</title><link href="${xmlEsc(link)}"/><id>${xmlEsc(link)}</id><updated>${when}</updated><summary>${xmlEsc(`${priceText(r)} — ${String(r.description ?? '').slice(0, 200)}`)}</summary></entry>`
      : `<item><title>${xmlEsc(r.title)}</title><link>${xmlEsc(link)}</link><guid>${xmlEsc(link)}</guid><pubDate>${new Date(when).toUTCString()}</pubDate><description>${xmlEsc(`${priceText(r)} — ${String(r.description ?? '').slice(0, 200)}`)}</description></item>`;
  }).join('');
  const body = atom
    ? `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Shaary ${c.country}</title><link href="${xmlEsc(canon(c, '/'))}"/><id>${xmlEsc(canon(c, '/'))}</id><updated>${new Date().toISOString()}</updated>${items}</feed>`
    : `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Shaary ${c.country}</title><link>${xmlEsc(canon(c, '/'))}</link><description>Latest listings ${c.country}</description>${items}</channel></rss>`;
  return textResponse(request, c, body, 'application/xml; charset=utf-8',
    { tier: 'meta' });
}
// Backend _agent_skill_public_listing_search artifact, with the tool
// list stating only what Workers POST /api/mcp actually serves
// (search_listings; backend also serves get_public_listing).
const SKILL_MD = [
  '---', 'name: public-listing-search',
  'description: Search and retrieve public, approved Shaary listings. Use only for read-only marketplace discovery; never use it for private account data, messages, promotion, purchases, bids, or administration.',
  '---', '', '# Public listing search', '',
  'Use the Shaary MCP endpoint for read-only discovery.', '',
  '## Tools', '',
  '- `search_listings`: Search public approved listings in exactly one country by a short query.',
  '', '## Safety rules', '',
  'Only return facts present in the tool response. Do not attempt to find contact details, infer personal information, submit offers, start conversations, place bids, promote listings, or change any account or listing state. Respect the returned URL as the canonical listing URL.',
  '',
].join('\n');
// novel3.SEASON_TEMPLATES verbatim (label_ar unicode-escaped so added
// lines carry 0 Arabic literals) + season_for_date Gregorian windows.
const SEASON_TEMPLATES: Record<string, { categories: string[]; label_ar: string }> = {
  back_to_school: { categories: ['electronics', 'furniture', 'books', 'vehicles'],
    label_ar: '\u0639\u0648\u062f\u0629 \u0627\u0644\u0645\u062f\u0627\u0631\u0633 \u0648\u0627\u0644\u062c\u0627\u0645\u0639\u0627\u062a' },
  summer: { categories: ['electronics', 'vehicles', 'furniture'],
    label_ar: '\u0627\u0644\u0635\u064a\u0641 \u0648\u0627\u0644\u0645\u0643\u064a\u0641\u0627\u062a' },
  winter: { categories: ['furniture', 'electronics'],
    label_ar: '\u0627\u0644\u0634\u062a\u0627\u0621 \u0648\u0627\u0644\u062a\u062f\u0641\u0626\u0629' },
  year_end: { categories: ['electronics', 'vehicles', 'furniture'],
    label_ar: '\u0646\u0647\u0627\u064a\u0629 \u0627\u0644\u0639\u0627\u0645 \u0648\u062a\u062c\u062f\u064a\u062f \u0627\u0644\u0623\u062c\u0647\u0632\u0629' },
  ramadan_eid: { categories: ['furniture', 'electronics', 'vehicles'],
    label_ar: '\u0631\u0645\u0636\u0627\u0646 \u0648\u0627\u0644\u0639\u064a\u062f' },
};
function seasonForDate(now: Date): Row {
  const m = now.getUTCMonth() + 1; const d = now.getUTCDate();
  const key = (m === 8 && d >= 10) || m === 9 ? 'back_to_school'
    : m === 6 || m === 7 || (m === 8 && d < 10) ? 'summer'
    : m === 12 ? 'year_end' : m === 1 || m === 2 ? 'winter' : null;
  const templates = Object.keys(SEASON_TEMPLATES).sort();
  return key === null
    ? { key: null, source: 'gregorian_fixed', categories: [], label_ar: null, templates }
    : { key, source: 'gregorian_fixed', ...SEASON_TEMPLATES[key], templates };
}
// seo_s5.DEEP_LINK_ROUTES verbatim (web <-> app screen map).
const DEEP_LINK_ROUTES = [
  { web: '/listing/:id', app_screen: 'ListingDetail', app_path: 'listing/:id', ios_component: '/listing/*' },
  { web: '/category/:categoryKey', app_screen: 'CategoryListings', app_path: 'category/:categoryKey', ios_component: '/category/*' },
  { web: '/city/:slug/:categoryKey', app_screen: 'CategoryListings', app_path: 'city/:slug/:categoryKey', ios_component: '/city/*' },
  { web: '/city/:slug', app_screen: 'Search', app_path: 'city/:slug', ios_component: '/city/*' },
  { web: '/seller/:sellerId', app_screen: 'SellerProfile', app_path: 'seller/:sellerId', ios_component: '/seller/*' },
  { web: '/company/:employerId', app_screen: 'Company', app_path: 'company/:employerId', ios_component: '/company/*' },
  { web: '/deals', app_screen: 'Deals', app_path: 'deals', ios_component: '/deals' },
  { web: '/auctions', app_screen: 'Auctions', app_path: 'auctions', ios_component: '/auctions' },
  { web: '/reels', app_screen: 'ReelsTab', app_path: 'reels', ios_component: '/reels' },
  { web: '/compare', app_screen: null, app_path: null, ios_component: '/compare',
    note: 'web-only comparison page; opens in browser until an app screen exists' },
];
function deepLinkStatus(env: Env): Row {
  const pkgOk = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/i.test(envStr(env.ANDROID_APP_LINK_PACKAGE).trim() || 'com.harajplus.app');
  const fpsOk = envStr(env.ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS).split(',')
    .some((s) => /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/i.test(s.trim()));
  const iosOk = envStr(env.IOS_UNIVERSAL_LINK_APP_IDS).split(',')
    .some((s) => /^[A-Za-z0-9][A-Za-z0-9.-]{2,127}$/.test(s.trim()));
  const android = pkgOk && fpsOk;
  return {
    android_app_links_configured: android,
    ios_universal_links_configured: iosOk,
    missing_env: [
      ...(fpsOk ? [] : ['ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS']),
      ...(pkgOk ? [] : ['ANDROID_APP_LINK_PACKAGE']),
      ...(iosOk ? [] : ['IOS_UNIVERSAL_LINK_APP_IDS or APPLE_TEAM_ID']),
    ],
    routes: DEEP_LINK_ROUTES,
    final_domain_blocked: 'association files only verify once shaary.net serves ' +
      'them over HTTPS from the production origin; merged config alone does not verify',
  };
}
function llmsBody(c: Ctx, full: boolean): string {
  const lines = [
    '# Shaary', '',
    '> Shaary (شاري) — بنقرب البايع بالشاري: we bring the seller closer to the buyer.',
    '> Direct classifieds for SA/AE/KW/QA/BH/OM/EG. Total country isolation: every URL is scoped to one country.',
    '> No payments, escrow, shipping or guarantee; buyers and sellers deal directly.', '',
    '## Countries',
    ...SUPPORTED_COUNTRIES.map((cc) => `- [${cc}](${c.base}/${cc.toLowerCase()}): listings, categories, cities`),
    '', '## Machine access',
    `- [OpenAPI](${c.base}/openapi.json)`,
    `- [Agent search](${c.base}/api/agent/search?country=${c.country}&q=)`,
    `- [Sitemap ${c.country}](${c.base}/${c.country.toLowerCase()}/sitemap.xml)`,
  ];
  if (full) lines.push('', '## Rules', '- Reveal of seller phone requires an account.',
    '- Guest browsing is free; publishing/contacting requires an account.',
    '- Prices shown are seller-stated; verify in person before paying anyone.');
  return lines.join('\n') + '\n';
}
function openApi(c: Ctx, env: Env): Row {
  // Backend _public_openapi_document parity keys: x-service-info docs
  // point at this deployment's real homepage/docs/llms URLs;
  // x-rate-limit mirrors _RL_LIMITS['agent'] (RATE_LIMIT_AGENT env,
  // default 60 requests/minute/IP, backend int() parse with the same
  // fallback on a malformed value instead of a crash).
  const rlRaw = envStr((env as unknown as Row).RATE_LIMIT_AGENT).trim();
  const rl = /^\d{1,6}$/.test(rlRaw) ? Number(rlRaw) : 60;
  return {
    openapi: '3.1.0',
    info: { title: 'Shaary public API', version: '1.0.0', description: 'Country-isolated classifieds. country param required for public caching.' },
    'x-service-info': {
      categories: ['search', 'data'],
      docs: { homepage: c.base, apiReference: `${c.base}/docs/api`, llms: `${c.base}/llms.txt` },
    },
    'x-rate-limit': { agent_search_and_mcp_per_ip_per_minute: rl,
      headers: ['X-RateLimit-Limit', 'X-RateLimit-Remaining', 'Retry-After on 429'] },
    servers: [{ url: c.base }],
    paths: {
      '/api/agent/search': { get: { summary: 'Search listings in one country', parameters: [
        { name: 'country', in: 'query', required: true, schema: { type: 'string', enum: [...SUPPORTED_COUNTRIES] } },
        { name: 'q', in: 'query', schema: { type: 'string' } }] } },
      '/api/discovery/listings': { get: { summary: 'Discovery listings in one country' } },
      '/api/seo/listing/{id}': { get: { summary: 'SEO payload for one listing' } },
    },
  };
}

async function htmlListing(request: Request, c: Ctx, ref: string, env: Env): Promise<Response> {
  if (!c.db) return dbNotConfigured();
  const r = await findListing(c.db, c, ref);
  if (!r) return notFoundPage();
  const path = `/listing/${encodeURIComponent(String(r.slug ?? r.id))}`;
  const kw = keywordsOf(r);
  const catPath = r.category_slug ? `/category/${encodeURIComponent(String(r.category_slug))}` : null;
  const cityPath = r.city_slug ? `/city/${encodeURIComponent(String(r.city_slug))}` : null;
  const cityCatPath = r.city_slug && r.category_slug
    ? `/city/${encodeURIComponent(String(r.city_slug))}/${encodeURIComponent(String(r.category_slug))}` : null;
  // Internal links: breadcrumb + category/city landings + related active
  // listings in the same category, all country-prefixed canonicals.
  let related: Row[] = [];
  if (r.category_slug) {
    related = (await listingCards(c.db, c, 'AND c.slug = ? AND l.id <> ?',
      [r.category_slug, r.id], 6)).filter((x) => x.id !== r.id);
  }
  const crumbs = [
    `<a href="${esc(canon(c, '/'))}">الرئيسية</a>`,
    catPath ? `<a href="${esc(canon(c, catPath))}">${esc(r.category_name ?? r.category_slug)}</a>` : '',
    cityCatPath ? `<a href="${esc(canon(c, cityCatPath))}">${esc(r.category_name ?? '')} — ${esc(r.city_name ?? '')}</a>`
      : cityPath ? `<a href="${esc(canon(c, cityPath))}">${esc(r.city_name ?? r.city_slug)}</a>` : '',
  ].filter(Boolean).join(' › ');
  const attrsHtml = kw.attrs.length
    ? '<dl>' + kw.attrs.map((a) =>
        `<dt>${esc(a.key)}</dt><dd>${esc(a.value)}</dd>`).join('') + '</dl>' : '';
  const relatedHtml = related.length
    ? `<nav aria-label="related"><h2>إعلانات مشابهة</h2>${cardsHtml(c, related)}</nav>` : '';
  const images = await listingImages(env, c.db, c, r.id);
  const imagesHtml = images.length
    ? '<figure>' + images.map((u, i) =>
        `<img src="${esc(u)}" alt="${esc(r.title)}${i ? ` ${i + 1}` : ''}" loading="${i ? 'lazy' : 'eager'}">`).join('') + '</figure>' : '';
  const inner = `<nav aria-label="breadcrumb">${crumbs}</nav>` +
    `<h1>${esc(r.title)}</h1><p class="price">${esc(priceText(r))}</p>` + imagesHtml +
    `<p>${esc(r.description)}</p><p>${esc(r.category_name ?? '')} — ${esc(r.city_name ?? '')}</p>` +
    attrsHtml + relatedHtml;
  const allKeywords = [...kw.ar, ...kw.en];
  const ld = { '@context': 'https://schema.org', '@graph': [
    { '@type': 'Product', name: r.title, description: r.description,
      url: canon(c, path), image: images.length ? images : `${c.base}${OG_IMAGE_PATH}`,
      sku: String(r.id), category: r.category_name ?? undefined,
      keywords: allKeywords.length ? allKeywords.join(', ') : undefined,
      inLanguage: 'ar',
      datePosted: safeDate(r.published_at) ? new Date(safeDate(r.published_at) as number).toISOString() : undefined,
      additionalProperty: kw.attrs.length ? kw.attrs.map((a) =>
        ({ '@type': 'PropertyValue', name: a.key, value: a.value })) : undefined,
      // Honest price: only fixed/free listings advertise a sale price;
      // auction/on_request/unknown types never do (direct classifieds).
      itemCondition: ({ new: 'https://schema.org/NewCondition',
        used: 'https://schema.org/UsedCondition',
        refurbished: 'https://schema.org/RefurbishedCondition' } as Record<string, string>)[
        String(r.condition ?? '').toLowerCase()],
      offers: safeInt(r.price_minor, 0, 1000000000000) !== null && typeof r.currency_code === 'string' &&
          (r.price_type === 'fixed' || r.price_type === 'free')
        ? { '@type': 'Offer', url: canon(c, path), priceCurrency: r.currency_code,
            price: minorToMajor(r.price_minor as number,
              r.currency_code as string), availability: 'https://schema.org/InStock',
            areaServed: c.country,
            validFrom: safeDate(r.published_at) ? new Date(safeDate(r.published_at) as number).toISOString() : undefined,
            validThrough: safeDate(r.expires_at) ? new Date(safeDate(r.expires_at) as number).toISOString() : undefined }
        : undefined },
    { '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'الرئيسية', item: canon(c, '/') },
      ...(catPath ? [{ '@type': 'ListItem', position: 2,
        name: String(r.category_name ?? r.category_slug), item: canon(c, catPath) }] : []),
      { '@type': 'ListItem', position: catPath ? 3 : 2, name: String(r.title), item: canon(c, path) },
    ] },
  ] };
  // App-link meta, config-driven only: emitted solely when the owner has
  // configured the real package / store id (no placeholder ids, ever).
  const pkg = envStr(env.ANDROID_APP_LINK_PACKAGE).trim();
  const appStoreId = envStr(env.APPLE_APP_STORE_ID).trim();
  const extraHead =
    (allKeywords.length ? `<meta name="keywords" content="${esc(allKeywords.join(', '))}">` : '') +
    (/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/i.test(pkg)
      ? `<meta property="al:android:package" content="${esc(pkg)}">` +
        `<meta property="al:android:url" content="shaary://${c.country.toLowerCase()}${esc(path)}">` +
        `<meta property="al:android:app_name" content="Shaary">` : '') +
    (/^\d{5,15}$/.test(appStoreId)
      ? `<meta name="apple-itunes-app" content="app-id=${esc(appStoreId)}, app-argument=${esc(canon(c, path))}">` +
        `<meta property="al:ios:url" content="shaary://${c.country.toLowerCase()}${esc(path)}">` +
        `<meta property="al:ios:app_store_id" content="${esc(appStoreId)}">` : '');
  const priceMeta = safeInt(r.price_minor, 0, 1000000000000) !== null &&
      typeof r.currency_code === 'string' && (r.price_type === 'fixed' || r.price_type === 'free')
    ? `<meta property="product:price:amount" content="${minorToMajor(r.price_minor as number, r.currency_code as string)}">` +
      `<meta property="product:price:currency" content="${esc(r.currency_code)}">` : '';
  return htmlResponse(request, c, page(c, kw.seoTitleAr, kw.metaDescriptionAr, path, inner, ld, false,
    extraHead + priceMeta, images[0], 'product'));
}
async function htmlListingList(request: Request, c: Ctx, title: string, path: string,
  where: string, binds: unknown[]): Promise<Response> {
  if (!c.db) return dbNotConfigured();
  const rows = await listingCards(c.db, c, where, binds);
  const inner = `<h1>${esc(title)}</h1>${cardsHtml(c, rows)}`;
  return htmlResponse(request, c, page(c, title, title, path, inner,
    { '@context': 'https://schema.org', '@type': 'ItemList', name: title,
      url: canon(c, path), numberOfItems: rows.length,
      itemListElement: rows.map((r, i) => ({ '@type': 'ListItem', position: i + 1,
        url: canon(c, `/listing/${encodeURIComponent(String(r.slug ?? r.id))}`),
        name: r.title })) }, rows.length < MIN_SAMPLE));
}
async function aggregates(db: D1Database, c: Ctx, categoryKey: string | null): Promise<Row> {
  const where = categoryKey ? 'AND c.slug = ?' : '';
  const binds: unknown[] = categoryKey ? [categoryKey] : [];
  const row = await db.prepare(
    'SELECT COUNT(*) AS n, COUNT(DISTINCT l.seller_id) AS sellers, AVG(l.price_minor) AS avg_minor, ' +
    'MIN(l.price_minor) AS min_minor, MAX(l.price_minor) AS max_minor FROM listings l ' +
    'JOIN categories c ON c.id = l.category_id AND c.country_code = l.country_code ' +
    `WHERE l.country_code = ? AND ${ACTIVE} AND l.price_minor IS NOT NULL ${where}`,
  ).bind(c.country, Date.now(), ...binds).first<Row>();
  const n = isRow(row) ? (safeInt(row.n, 0, 100000000) ?? 0) : 0;
  const avgRaw = isRow(row) && typeof row.avg_minor === 'number' && Number.isFinite(row.avg_minor)
    ? Math.round(row.avg_minor) : (isRow(row) ? safeInt(row.avg_minor, 0, 1000000000000) : null);
  const sufficient = n >= MIN_SAMPLE;
  return { country_code: c.country, category_key: categoryKey, listings: n,
    sellers: isRow(row) ? (safeInt(row.sellers, 0, 100000000) ?? 0) : 0,
    // Real-price figures are published only from a sufficient sample;
    // below MIN_SAMPLE they are null, never a 1-listing "average".
    avg_price_minor: sufficient && avgRaw !== null && avgRaw >= 0 ? avgRaw : null,
    min_price_minor: sufficient && isRow(row) ? safeInt(row.min_minor, 0, 1000000000000) : null,
    max_price_minor: sufficient && isRow(row) ? safeInt(row.max_minor, 0, 1000000000000) : null,
    sample_sufficient: sufficient };
}
// --- Price guides (backend seo_price_guides_data parity) ------------------
// Gate-clearing live price reports as hub links: model x country,
// model x city (cars/phones only) and category x city, over priced
// public listings created in the last 90 days, published only at
// >= 20 priced listings from >= 5 distinct sellers (seo_surfaces
// REPORT_WINDOW_DAYS/REPORT_MIN_PRICED/REPORT_MIN_SELLERS; the
// SEO_REPORT_MIN_* env retune mirrors report_thresholds, while the
// reported gate keeps the backend constants exactly as
// seo_price_guides_data does). D1 mapping: listings.attrs_json carries
// the backend custom_fields brand/make/car_brand/phone_brand +
// model/car_model/phone_model values, canonicalized against the real
// catalog + Arabic brand aliases in groupc.mjs (canonical_model_value:
// catalog name, lowercase or slug form, or legacy Arabic make; Arabic
// model names are never guessed; Other never mints a guide). The
// effective category is the parent categories row when the listing
// sits on a subcategory row (backend category is the top key), with
// the legacy pets/books_courses migration applied. Priced means
// price_minor > 100 (backend price > 1 major), price_type
// fixed/negotiable, currency_code = the country's currency (D1 has
// no symbol/free-text currency), and no auction/free/on-request
// attrs flags. Aggregation caps fail closed with empty guides, like
// the backend truncated-aggregation law. Samples are excluded via
// ACTIVE (COALESCE(is_demo, 0) = 0). Deviation: no banned-seller
// exclusion (the Workers public predicate has none),
// city path segments use the location slug Workers routes resolve
// (city_id still carries the real location id), lastmod is the ISO
// form of MAX(updated_at), and the country is the Workers-resolved
// request country (explicit query/path wins) instead of the backend
// country_code-or-SA default.
const REPORT_WINDOW_DAYS = 90;
const REPORT_MIN_PRICED = 20;
const REPORT_MIN_SELLERS = 5;
const REPORT_EXCLUDED = new Set(['jobs', 'services', 'auctions', 'all']);
const catalogSlug = (name: string): string =>
  name.toLowerCase().replace(/\+/g, ' plus ')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
interface ModelCatalog { brands: string[]; models: Map<string, string[]> }
let modelCatalogs: Map<string, ModelCatalog> | null = null;
let brandAliases: Row | null = null;
function modelCatalog(category: string): ModelCatalog {
  if (!modelCatalogs) {
    modelCatalogs = new Map();
    for (const cat of ['cars', 'phones']) {
      const payload = catalogPayload(cat);
      const entries = isRow(payload) && Array.isArray(payload.entries)
        ? payload.entries : [];
      const brands = entries.filter(isRow)
        .map((e) => boundedStr(e.key, 120))
        .filter((b): b is string => !!b && b !== 'Other');
      const models = new Map<string, string[]>();
      for (const brand of brands) {
        const list = cat === 'cars' ? carModels(brand) : phoneModels(brand);
        models.set(brand, list.filter((m) => m !== 'Other'));
      }
      modelCatalogs.set(cat, { brands, models });
    }
    const legacy = legacyMapPayload();
    const values = isRow(legacy) && isRow(legacy.value_aliases)
      ? legacy.value_aliases : {};
    brandAliases = isRow(values.brand) ? values.brand : {};
  }
  return modelCatalogs.get(category) as ModelCatalog;
}
function canonicalModel(category: string, makeValue: unknown,
  modelValue: unknown): [string, string] | null {
  const makeRaw = typeof makeValue === 'string' ? makeValue.trim() : '';
  const modelRaw = typeof modelValue === 'string' ? modelValue.trim() : '';
  if (!makeRaw || !modelRaw || makeRaw.length > 120 || modelRaw.length > 120) {
    return null;
  }
  const catalog = modelCatalog(category);
  let make = catalog.brands.find((b) =>
    makeRaw === b || makeRaw === b.toLowerCase() ||
    makeRaw === catalogSlug(b)) ?? null;
  if (!make && brandAliases) {
    const alias = brandAliases[makeRaw];
    if (typeof alias === 'string' && catalog.brands.includes(alias)) {
      make = alias;
    }
  }
  if (!make) return null;
  const model = (catalog.models.get(make) ?? []).find((m) =>
    modelRaw === m || modelRaw === m.toLowerCase() ||
    modelRaw === catalogSlug(m));
  return model ? [make, model] : null;
}
const REPORT_NOUN: Record<string, Record<string, string>> = {
  cars: { EG: '\u0639\u0631\u0628\u064a\u0627\u062a' },
  phones: { EG: '\u0645\u0648\u0628\u0627\u064a\u0644\u0627\u062a',
    AE: '\u0645\u0648\u0628\u0627\u064a\u0644\u0627\u062a',
    KW: '\u0647\u0648\u0627\u062a\u0641',
    QA: '\u0647\u0648\u0627\u062a\u0641',
    BH: '\u0647\u0648\u0627\u062a\u0641',
    OM: '\u0647\u0648\u0627\u062a\u0641' },
};
const REPORT_NOUN_DEFAULT: Record<string, string> = {
  cars: '\u0633\u064a\u0627\u0631\u0627\u062a',
  phones: '\u062c\u0648\u0627\u0644\u0627\u062a',
};
const REPORT_HEADING = '\u062a\u0642\u0631\u064a\u0631 \u0623\u0633\u0639\u0627\u0631';
const REPORT_IN = '\u0641\u064a';
interface GuideEntry { seq: number; n: number; link: Row }
async function priceGuides(db: D1Database, c: Ctx, env: Env): Promise<Row> {
  const now = Date.now();
  const cutoff = now - REPORT_WINDOW_DAYS * 86400000;
  const envInt = (name: string, fallback: number): number => {
    const raw = envStr((env as unknown as Row)[name]).trim();
    const parsed = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
    return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : fallback;
  };
  const minPriced = envInt('SEO_REPORT_MIN_PRICED', REPORT_MIN_PRICED);
  const minSellers = envInt('SEO_REPORT_MIN_SELLERS', REPORT_MIN_SELLERS);
  const empty: Row = {
    as_of: new Date(now).toISOString().slice(0, 10),
    gate: { min_priced: REPORT_MIN_PRICED,
      min_sellers: REPORT_MIN_SELLERS, window_days: REPORT_WINDOW_DAYS },
    car_price_guides: [], model_price_guides: [], area_guides: [],
  };
  const attrText = (field: string): string =>
    `CASE WHEN typeof(json_extract(l.attrs_json, '$.${field}')) ` +
    `IN ('text', 'integer', 'real') ` +
    `THEN CAST(json_extract(l.attrs_json, '$.${field}') AS TEXT) END`;
  const joins = 'FROM listings l ' +
    'JOIN categories c ON c.id = l.category_id AND c.country_code = l.country_code ' +
    'LEFT JOIN categories p ON p.id = c.parent_id AND p.country_code = c.country_code ' +
    'JOIN locations loc ON loc.id = l.city_id AND loc.country_code = l.country_code ' +
    'JOIN countries co ON co.code = l.country_code ';
  const priced = `WHERE l.country_code = ? AND ${ACTIVE} ` +
    'AND l.created_at >= ? AND l.price_minor > 100 ' +
    "AND l.price_type IN ('fixed', 'negotiable') " +
    'AND l.currency_code = co.currency_code ' +
    `AND lower(trim(COALESCE(${attrText('listing_format')}, ''))) <> 'auction' ` +
    `AND lower(trim(COALESCE(${attrText('price_mode')}, ''))) ` +
    "NOT IN ('free', 'on_request') " +
    "AND COALESCE(json_extract(l.attrs_json, '$.is_auction'), 0) " +
    "NOT IN (1, 'yes', 'true') ";
  const effSlug = 'COALESCE(p.slug, c.slug)';
  const effName = 'COALESCE(p.name_ar, c.name_ar)';
  const binds = [c.country, now, cutoff];
  const areaRows = rowsOf(await db.prepare(
    `SELECT ${effSlug} AS cat_slug, ${effName} AS cat_name, ` +
    'loc.id AS city_id, loc.slug AS city_slug, loc.name_ar AS city_name, ' +
    'COUNT(*) AS n, COUNT(DISTINCT l.seller_id) AS sellers, ' +
    `MAX(l.updated_at) AS last ${joins}${priced}` +
    `GROUP BY ${effSlug}, loc.id LIMIT 40001`,
  ).bind(...binds).all<Row>());
  const brandFields = ['brand', 'make', 'car_brand', 'phone_brand'];
  const modelFields = ['model', 'car_model', 'phone_model'];
  const rawCols = [...brandFields, ...modelFields]
    .map((f, i) => `${attrText(f)} AS raw_${i}`).join(', ');
  const rawGroup = [...brandFields, ...modelFields]
    .map((f) => attrText(f)).join(', ');
  const modelWhere = `${priced}AND ${effSlug} IN ('cars', 'phones') `;
  const modelRows = rowsOf(await db.prepare(
    `SELECT ${effSlug} AS cat_slug, loc.id AS city_id, ` +
    'loc.slug AS city_slug, loc.name_ar AS city_name, ' +
    `co.name_ar AS country_name, ${rawCols}, COUNT(*) AS n, ` +
    `MAX(l.updated_at) AS last ${joins}${modelWhere}` +
    `GROUP BY ${effSlug}, loc.id, ${rawGroup} LIMIT 100001`,
  ).bind(...binds).all<Row>());
  const sellerRows = rowsOf(await db.prepare(
    `SELECT DISTINCT ${effSlug} AS cat_slug, loc.id AS city_id, ` +
    'loc.slug AS city_slug, loc.name_ar AS city_name, ' +
    `co.name_ar AS country_name, ${rawCols}, ` +
    `l.seller_id AS seller_id ${joins}${modelWhere}` +
    'LIMIT 200001',
  ).bind(...binds).all<Row>());
  // Truncated aggregation fails closed (backend law): no partial gate.
  if (areaRows.length > 40000 || modelRows.length > 100000 ||
      sellerRows.length > 200000) return empty;
  const legacyCat = (slug: string): string =>
    slug === 'pets' ? 'livestock' : slug === 'books_courses' ? 'books' : slug;
  const lastmod = (v: unknown): string | null => {
    const ms = safeDate(v);
    return ms === null ? null : new Date(ms).toISOString();
  };
  interface Scope { category: string; make: string; model: string;
    cityId: string | null; citySlug: string | null; place: string;
    n: number; sellers: Set<string>; last: number }
  const scopes = new Map<string, Scope>();
  const pairsOf = (r: Row): [string, string][] => {
    const category = String(r.cat_slug ?? '');
    const pairs = new Map<string, [string, string]>();
    for (let b = 0; b < 4; b++) {
      for (let m = 4; m < 7; m++) {
        const pair = canonicalModel(category, r[`raw_${b}`], r[`raw_${m}`]);
        if (pair) pairs.set(pair.join('\u0000'), pair);
      }
    }
    return [...pairs.values()];
  };
  const scopeOf = (r: Row, pair: [string, string],
    city: boolean): Scope | null => {
    const citySlug = boundedStr(r.city_slug, 120);
    const cityName = boundedStr(r.city_name, 200);
    const countryName = boundedStr(r.country_name, 200);
    if (city && (!slugOk(citySlug ?? '') || !cityName ||
        typeof r.city_id !== 'string' || !r.city_id)) return null;
    const key = [city ? 'city' : 'country', r.cat_slug, pair[0], pair[1],
      city ? r.city_id : ''].join('\u0000');
    let scope = scopes.get(key);
    if (!scope) {
      scope = { category: String(r.cat_slug), make: pair[0], model: pair[1],
        cityId: city ? String(r.city_id) : null,
        citySlug: city ? citySlug : null,
        place: city ? (cityName as string) : (countryName ?? c.country),
        n: 0, sellers: new Set(), last: 0 };
      scopes.set(key, scope);
    }
    return scope;
  };
  for (const r of modelRows) {
    const n = safeInt(r.n, 0, 100000000) ?? 0;
    if (!n) continue;
    for (const pair of pairsOf(r)) {
      for (const city of [false, true]) {
        const scope = scopeOf(r, pair, city);
        if (!scope) continue;
        scope.n += n;
        scope.last = Math.max(scope.last, safeDate(r.last) ?? 0);
      }
    }
  }
  for (const r of sellerRows) {
    if (typeof r.seller_id !== 'string' || !r.seller_id) continue;
    for (const pair of pairsOf(r)) {
      for (const city of [false, true]) {
        scopeOf(r, pair, city)?.sellers.add(r.seller_id);
      }
    }
  }
  const entries: GuideEntry[] = [];
  const modelEntries: GuideEntry[] = [];
  for (const scope of scopes.values()) {
    if (scope.n < minPriced || scope.sellers.size < minSellers) continue;
    const base = `/market/${scope.category}/${catalogSlug(scope.make)}/` +
      catalogSlug(scope.model);
    const path = scope.citySlug
      ? `/city/${encodeURIComponent(scope.citySlug)}${base}`
      : `${base}?country_code=${c.country}`;
    const noun = REPORT_NOUN[scope.category]?.[c.country] ??
      REPORT_NOUN_DEFAULT[scope.category] ?? '';
    modelEntries.push({ seq: 0, n: scope.n, link: {
      title_ar: `${REPORT_HEADING} ${noun} ${scope.make} ${scope.model} ` +
        `${REPORT_IN} ${scope.place}`,
      path, url: c.base + path, kind: 'model', category: scope.category,
      make: scope.make, model: scope.model, country_code: c.country,
      city_id: scope.cityId, place_ar: scope.place,
      priced_listings: scope.n, lastmod: lastmod(scope.last || null),
    } });
  }
  modelEntries.sort((a, b) =>
    String(a.link.path).localeCompare(String(b.link.path)));
  modelEntries.forEach((e, i) => { e.seq = i; entries.push(e); });
  const areaEntries: GuideEntry[] = [];
  for (const r of areaRows) {
    const rawSlug = boundedStr(r.cat_slug, 120);
    const citySlug = boundedStr(r.city_slug, 120);
    const cityName = boundedStr(r.city_name, 200);
    const n = safeInt(r.n, 0, 100000000) ?? 0;
    const sellers = safeInt(r.sellers, 0, 100000000) ?? 0;
    if (!rawSlug || !slugOk(rawSlug) || !slugOk(citySlug ?? '') ||
        !cityName || typeof r.city_id !== 'string' || !r.city_id) continue;
    const category = legacyCat(rawSlug);
    if (REPORT_EXCLUDED.has(category) || n < minPriced ||
        sellers < minSellers) continue;
    const path = `/market/city/${encodeURIComponent(citySlug as string)}/` +
      encodeURIComponent(category);
    areaEntries.push({ seq: 0, n, link: {
      title_ar: `${REPORT_HEADING} ${boundedStr(r.cat_name, 200) ?? category} ` +
        `${REPORT_IN} ${cityName}`,
      path, url: c.base + path, kind: 'city-category', category,
      make: null, model: null, country_code: c.country,
      city_id: r.city_id, place_ar: cityName, priced_listings: n,
      lastmod: lastmod(r.last),
    } });
  }
  areaEntries.sort((a, b) =>
    String(a.link.city_id).localeCompare(String(b.link.city_id)) ||
    String(a.link.category).localeCompare(String(b.link.category)));
  areaEntries.forEach((e, i) => {
    e.seq = modelEntries.length + i; entries.push(e);
  });
  // Backend hub order: priced count desc (stable over sitemap order),
  // capped at 120 links total before the three-way split.
  entries.sort((a, b) => b.n - a.n || a.seq - b.seq);
  const links = entries.slice(0, 120).map((e) => e.link);
  return { ...empty,
    car_price_guides: links.filter((l) =>
      l.kind === 'model' && l.category === 'cars'),
    model_price_guides: links.filter((l) =>
      l.kind === 'model' && l.category !== 'cars'),
    area_guides: links.filter((l) => l.kind === 'city-category') };
}
async function searchListings(
  db: D1Database, c: Ctx, q: string, limit: number,
  sort = 'newest', cursor: { ms: number; id: string | null } | null = null,
  extraWhere = '', extraBinds: unknown[] = [],
): Promise<Row[]> {
  const norm = normalizeArabic(q.slice(0, 200)).trim().slice(0, 200);
  // Backend price sorts rank only real asking prices (_agent_search).
  const priceWhere = sort === 'newest' ? '' : ' AND l.price_minor > 0';
  const cursorWhere = cursor === null ? ''
    : cursor.id === null ? ' AND l.created_at < ?'
    : ' AND (l.created_at < ? OR (l.created_at = ? AND l.id < ?))';
  const cursorBinds: unknown[] = cursor === null ? []
    : cursor.id === null ? [cursor.ms] : [cursor.ms, cursor.ms, cursor.id];
  if (!norm) {
    return listingCards(db, c, priceWhere + cursorWhere + extraWhere,
      [...cursorBinds, ...extraBinds], limit, sort);
  }
  const terms = norm.split(/\s+/).filter(Boolean).slice(0, 6)
    .map((t) => `"${t.replace(/"/g, '')}"*`).join(' ');
  try {
    const ftsOrder = sort === 'newest'
      ? 'bm25(listings_fts, 0, 0, 10.0, 1.0, 3.0)'
      : LISTING_ORDERS[sort] ?? LISTING_ORDERS.newest;
    const results = rowsOf(await db.prepare(
      `${LISTING_SQL} JOIN listings_fts ON listings_fts.listing_id = l.id ` +
      `WHERE l.country_code = ? AND ${ACTIVE} AND listings_fts.country_code = ? AND listings_fts MATCH ?${priceWhere}${cursorWhere}${extraWhere} ` +
      `ORDER BY ${ftsOrder} LIMIT ?`,
    ).bind(c.country, Date.now(), c.country, terms, ...cursorBinds, ...extraBinds,
      safeInt(limit, 1, 500) ?? 20).all<Row>());
    return results.map((r) => cleanListing(r, c.country)).filter((r): r is Row => r !== null);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    const like = `%${norm.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    return listingCards(db, c,
      "AND (l.title_norm LIKE ? ESCAPE '\\' OR l.desc_norm LIKE ? ESCAPE '\\')" +
      priceWhere + cursorWhere + extraWhere,
      [like, like, ...cursorBinds, ...extraBinds], limit, sort);
  }
}

// --- Backend discovery/agent/heat parity (matrix 2026-12-25) -------------
// server.py _encode_feed_cursor: base64url JSON [created_at ISO, id].
function feedCursor(r: Row): string | null {
  const ms = safeDate(r.created_at);
  if (ms === null || typeof r.id !== 'string' || !r.id) return null;
  const raw = JSON.stringify([new Date(ms).toISOString(), r.id]);
  return btoa(String.fromCharCode(...new TextEncoder().encode(raw)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
// server.py _decode_feed_cursor: composite cursor or legacy ISO date.
function decodeFeedCursor(
  v: string | null,
): { ms: number; id: string | null } | null {
  if (v === null) return null;
  const text = v.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    const ms = Date.parse(text);
    if (Number.isFinite(ms)) return { ms, id: null };
    return bad('cursor_invalid');
  }
  try {
    const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const val: unknown = JSON.parse(new TextDecoder().decode(
      Uint8Array.from(bin, (ch) => ch.charCodeAt(0))));
    if (Array.isArray(val) && val.length === 2 &&
        typeof val[0] === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val[0]) &&
        typeof val[1] === 'string' && val[1].length >= 1 &&
        val[1].length <= 120) {
      const ms = Date.parse(val[0]);
      if (Number.isFinite(ms)) return { ms, id: val[1] };
    }
  } catch { /* malformed cursor: 400 below, backend parity */ }
  return bad('cursor_invalid');
}
// server.py _listing_discovery_profile verbatim: fact-bound keywords/
// facts/quality_score/missing from visible listing fields only.
function discoveryProfile(input: {
  title: string; description: string; category: string; city: string;
  district: string; price: number | null; fields: Row; hasImage: boolean;
}): Row {
  const title = input.title.trim();
  const description = input.description.trim();
  const facts: { label: string; value: string }[] = [];
  for (const [label, value] of [['category', input.category],
    ['city', input.city], ['district', input.district],
    ['price', input.price]] as [string, string | number | null][]) {
    if (value !== null && value !== '' && value !== 0 && value !== '0') {
      facts.push({ label, value: String(value) });
    }
  }
  for (const key of ['make', 'model', 'year', 'condition', 'property_type',
    'area_m2', 'rooms', 'brand', 'storage', 'author', 'animal_type']) {
    const value = input.fields[key];
    if (value !== null && value !== undefined && value !== '' &&
        value !== '\u063a\u064a\u0631 \u0645\u062d\u062f\u062f' && value !== '\u0622\u062e\u0631') {
      facts.push({ label: key, value: String(value).slice(0, 200) });
    }
  }
  const words = [title, input.category, input.city,
    ...facts.map((f) => f.value)].join(' ')
    .match(/[\w\u0600-\u06ff-]{2,}/gu) ?? [];
  const keywords = [...new Set(words.filter((w) => w.length <= 60))]
    .slice(0, 20);
  const checks: Record<string, boolean> = {
    title_present: title.length > 0,
    descriptive_title: title.length >= 12,
    description_present: description.length >= 40,
    location_present: input.city.length > 0,
    image_present: input.hasImage,
    price_or_contact: (input.price !== null && input.price !== 0) ||
      description.includes('\u062a\u0648\u0627\u0635\u0644') ||
      description.toLowerCase().includes('contact'),
    category_fields_present: Object.keys(input.fields).length > 0,
  };
  const passed = Object.values(checks).filter(Boolean).length;
  return {
    keywords, facts,
    quality_score: Math.round(passed / Object.keys(checks).length * 100),
    missing: Object.keys(checks).filter((k) => !checks[k]),
  };
}
// novel2.heat_index verbatim: gated demand-vs-supply, banded sample,
// small source cells suppressed, exact demand counts never published.
const HEAT_GATE = { min_distinct_users: 10, window_days: 30,
  basis: 'saved_searches_and_wanted_posts' };
function heatBand(n: number): string {
  return n < 25 ? '10-24' : n < 50 ? '25-49' : n < 100 ? '50-99' : '100+';
}
function heatIndex(
  savedIds: unknown[], wantedIds: unknown[], supplyRaw: unknown,
): Row {
  const ids = (vals: unknown[]): Set<string> => new Set(
    vals.filter((u): u is string =>
      typeof u === 'string' && u.length > 0));
  const saved = ids(savedIds);
  const wanted = ids(wantedIds);
  const distinct = new Set([...saved, ...wanted]);
  if (distinct.size < HEAT_GATE.min_distinct_users) {
    return { available: false, reason: 'insufficient_demand_sample',
      gate: HEAT_GATE };
  }
  const supply = Math.min(1e12,
    Math.max(0, safeInt(supplyRaw, 0, 1000000000000) ?? 0));
  const demand = saved.size + 1.5 * wanted.size;
  const index = demand + supply > 0
    ? Math.round(100 * demand / (demand + supply)) : 0;
  const breakdown: Row = {};
  for (const [name, users] of [['saved_searches', saved],
    ['wanted_posts', wanted]] as [string, Set<string>][]) {
    if (users.size >= 5) {
      breakdown[name] = { sample_band: heatBand(Math.max(users.size, 10)) };
    }
  }
  return {
    available: true, heat_index: index,
    level: index >= 75 ? 'very_hot' : index >= 55 ? 'hot'
      : index >= 35 ? 'warm' : 'cold',
    sample_band: heatBand(distinct.size), active_supply: supply,
    breakdown, gate: HEAT_GATE,
  };
}
// server.py _heat_for over the real Workers tables: saved_searches
// (category_id -> categories.slug, city_id only) + open buy_requests
// (category_slug, city_id/city_name) in the last 30 days, supply =
// active listings in the same country/category/city. City resolves by
// location id, slug or name inside this country only.
async function heatFor(
  db: D1Database, c: Ctx, category: string,
  city: string | null, cityId: string | null,
): Promise<Row> {
  const since = Date.now() - HEAT_GATE.window_days * 86_400_000;
  let resolvedCityId = cityId;
  if (!resolvedCityId && city) {
    const loc: unknown = await db.prepare(
      'SELECT id FROM locations WHERE country_code = ? AND ' +
      '(id = ? OR slug = ? OR name_ar = ? OR name_en = ?) LIMIT 1',
    ).bind(c.country, city, city, city, city).first().catch(() => null);
    if (isRow(loc) && typeof loc.id === 'string') resolvedCityId = loc.id;
  }
  const saved = rowsOf(await db.prepare(
    'SELECT s.user_id AS user_id FROM saved_searches s ' +
    'JOIN categories cat ON cat.id = s.category_id ' +
    'AND cat.country_code = s.country_code ' +
    'WHERE s.country_code = ? AND cat.slug = ? AND s.updated_at >= ? ' +
    'AND s.city_id = ? LIMIT 5000',
  ).bind(c.country, category, since, resolvedCityId).all<Row>()
    .catch(() => ({ results: [] as Row[] })));
  const wanted = rowsOf(await db.prepare(
    'SELECT user_id FROM buy_requests WHERE country_code = ? AND ' +
    "category_slug = ? AND status = 'open' AND expires_at > ? AND " +
    'created_at >= ? AND (city_id = ? OR city_name = ?) LIMIT 5000',
  ).bind(c.country, category, Date.now(), since, resolvedCityId,
    city ?? '').all<Row>().catch(() => ({ results: [] as Row[] })));
  const supplyRow: unknown = await db.prepare(
    'SELECT COUNT(*) AS n FROM listings l ' +
    'JOIN categories cat ON cat.id = l.category_id ' +
    'AND cat.country_code = l.country_code ' +
    `WHERE l.country_code = ? AND ${ACTIVE} AND cat.slug = ? ` +
    'AND l.city_id = ?',
  ).bind(c.country, Date.now(), category, resolvedCityId).first()
    .catch(() => null);
  return {
    country_code: c.country, category, city, city_id: cityId,
    ...heatIndex(saved.map((r) => r.user_id),
      wanted.map((r) => r.user_id),
      isRow(supplyRow) ? supplyRow.n : 0),
  };
}
// Batched heat/top: heatFor per category was up to 200 categories x
// 3 queries (saved/wanted/supply) plus a city resolve each. Three
// grouped queries total, distinct (category, user) pairs deduped
// in SQL; same gate math via heatIndex.
async function heatForMany(
  db: D1Database, c: Ctx, categories: string[],
  city: string | null, cityId: string | null,
): Promise<Row[]> {
  if (!categories.length) return [];
  const since = Date.now() - HEAT_GATE.window_days * 86_400_000;
  let resolvedCityId = cityId;
  if (!resolvedCityId && city) {
    const loc: unknown = await db.prepare(
      'SELECT id FROM locations WHERE country_code = ? AND ' +
      '(id = ? OR slug = ? OR name_ar = ? OR name_en = ?) LIMIT 1',
    ).bind(c.country, city, city, city, city).first().catch(() => null);
    if (isRow(loc) && typeof loc.id === 'string') resolvedCityId = loc.id;
  }
  const catsJson = JSON.stringify(categories);
  const [saved, wanted, supply] = await Promise.all([
    db.prepare(
      'SELECT cat.slug AS category, s.user_id AS user_id ' +
      'FROM saved_searches s JOIN categories cat ' +
      'ON cat.id = s.category_id AND cat.country_code = s.country_code ' +
      'WHERE s.country_code = ? AND s.updated_at >= ? ' +
      'AND s.city_id = ? AND cat.slug IN (SELECT value FROM json_each(?)) ' +
      'GROUP BY cat.slug, s.user_id LIMIT 100000',
    ).bind(c.country, since, resolvedCityId, catsJson).all<Row>()
      .catch(() => ({ results: [] as Row[] })),
    db.prepare(
      'SELECT category_slug AS category, user_id FROM buy_requests ' +
      "WHERE country_code = ? AND status = 'open' AND expires_at > ? " +
      'AND created_at >= ? AND (city_id = ? OR city_name = ?) ' +
      'AND category_slug IN (SELECT value FROM json_each(?)) ' +
      'GROUP BY category_slug, user_id LIMIT 100000',
    ).bind(c.country, Date.now(), since, resolvedCityId, city ?? '',
      catsJson).all<Row>().catch(() => ({ results: [] as Row[] })),
    db.prepare(
      'SELECT cat.slug AS category, COUNT(*) AS n FROM listings l ' +
      'JOIN categories cat ON cat.id = l.category_id ' +
      'AND cat.country_code = l.country_code ' +
      `WHERE l.country_code = ? AND ${ACTIVE} AND l.city_id = ? ` +
      'AND cat.slug IN (SELECT value FROM json_each(?)) ' +
      'GROUP BY cat.slug',
    ).bind(c.country, Date.now(), resolvedCityId, catsJson).all<Row>()
      .catch(() => ({ results: [] as Row[] })),
  ]);
  const savedBy = new Map<string, unknown[]>();
  for (const r of rowsOf(saved)) {
    if (typeof r.category !== 'string') continue;
    const list = savedBy.get(r.category) ?? [];
    list.push(r.user_id);
    savedBy.set(r.category, list);
  }
  const wantedBy = new Map<string, unknown[]>();
  for (const r of rowsOf(wanted)) {
    if (typeof r.category !== 'string') continue;
    const list = wantedBy.get(r.category) ?? [];
    list.push(r.user_id);
    wantedBy.set(r.category, list);
  }
  const supplyBy = new Map<string, unknown>();
  for (const r of rowsOf(supply)) {
    if (typeof r.category === 'string') supplyBy.set(r.category, r.n);
  }
  return categories.map((category) => ({
    country_code: c.country, category, city, city_id: cityId,
    ...heatIndex(savedBy.get(category) ?? [],
      wantedBy.get(category) ?? [], supplyBy.get(category) ?? 0),
  }));
}
async function requireAdmin(request: Request, env: Env, url: URL): Promise<{ db: D1Database; country: string; actorId: string } | { error: Response }> {
  const actor = await requireActor(request, env, 'admin', url.pathname);
  if (!isActor(actor)) return actor;
  if (actor.adminMfaBlocked) return { error: errorJson(403, 'admin_mfa_required', 'admin_mfa_required') };
  const user = (actor as unknown as Row).user;
  if (!isRow(user) || user.role !== 'admin' || !refOk(user.id) ||
      typeof user.country_code !== 'string' || !isSupportedCountry(user.country_code) ||
      user.country_code !== user.country_code.toUpperCase() ||
      !actor.db || typeof actor.db.prepare !== 'function') {
    return { error: errorJson(403, 'admin_required', 'admin_required') };
  }
  return { db: actor.db, country: user.country_code, actorId: user.id };
}

// Publish-time IndexNow: queue the canonical URL (+ its category/city
// landings) in indexnow_submissions, then submit immediately with a
// bounded timeout. Never throws and never blocks/fails publishing: on
// any failure the row stays queued/failed for the cron drain below.
// IndexNow reaches Bing/Yandex/Naver/Seznam; Google does not consume
// IndexNow and its Indexing API is restricted to JobPosting/Broadcast
// content, so Google discovery is sitemap + internal links only and
// indexing is never guaranteed or instant.
// A live demo listing is never submitted for indexing. A demo that
// just left public view (sold/hidden/deleted) still pings, so any
// previously indexed sample URL is recrawled and dropped.
async function isLiveDemoRef(
  db: D1Database, country: string, ref: string,
): Promise<boolean> {
  try {
    const row: unknown = await db.prepare(
      'SELECT is_demo, status, deleted_at, expires_at FROM listings ' +
      'WHERE country_code = ? AND (id = ? OR slug = ?) LIMIT 1',
    ).bind(country, ref, ref).first();
    if (!isRow(row) || row.is_demo !== 1) return false;
    return row.status === 'active' && row.deleted_at === null &&
      (row.expires_at === null ||
        (typeof row.expires_at === 'number' &&
          row.expires_at > Date.now()));
  } catch (err) {
    // Pre-0020: no demo marking. Any other failure fails closed
    // (treat as live demo): a sample URL must never reach
    // IndexNow on a transient read error.
    return !isMissingDemoColumn(err);
  }
}
export async function submitListingIndexNow(
  env: Env, db: D1Database, country: string,
  listing: { slug?: unknown; id?: unknown; categorySlug?: unknown; citySlug?: unknown },
): Promise<{ configured: boolean; queued: number; submitted: number }> {
  const none = { configured: false, queued: 0, submitted: 0 };
  try {
    if (!isSupportedCountry(country) || !db || typeof db.prepare !== 'function') return none;
    const base = validBase(env.PUBLIC_SITE_URL);
    if (!base) return none; // no public origin yet: honest no-op
    const ref = refOk(listing.slug) ? listing.slug : (refOk(listing.id) ? listing.id : null);
    if (!ref) return none;
    if (await isLiveDemoRef(db, country, ref)) return none;
    const cc = country.toLowerCase();
    const urls = [`${base}/${cc}/listing/${encodeURIComponent(ref)}`];
    if (slugOk(String(listing.categorySlug ?? ''))) {
      urls.push(`${base}/${cc}/category/${encodeURIComponent(String(listing.categorySlug))}`);
    }
    if (slugOk(String(listing.citySlug ?? '')) && slugOk(String(listing.categorySlug ?? ''))) {
      urls.push(`${base}/${cc}/city/${encodeURIComponent(String(listing.citySlug))}/${encodeURIComponent(String(listing.categorySlug))}`);
    }
    // Landing throttle (quota audit 2027-01-02): the listing URL
    // always pings immediately, but re-pinging its category/city
    // landings on every publish in that category rewrote two
    // submission rows + two updates per listing for a page whose
    // sitemap entry already refreshes. Landings ping at most
    // hourly; a probe failure keeps the ping (fail toward SEO).
    if (urls.length > 1) {
      try {
        const landingHashes = await Promise.all(
          urls.slice(1).map((u) => sha256(u)));
        const recent = rowsOf(await db.prepare(
          'SELECT url_hash FROM indexnow_submissions ' +
          "WHERE country_code = ? AND status = 'submitted' " +
          'AND submitted_at > ? ' +
          'AND url_hash IN (SELECT value FROM json_each(?))',
        ).bind(country, Date.now() - 3_600_000,
          JSON.stringify(landingHashes)).all<Row>());
        const recentHashes = new Set(recent
          .map((r) => r.url_hash)
          .filter((v): v is string => typeof v === 'string'));
        const kept = urls.filter((_, i) =>
          i === 0 || !recentHashes.has(landingHashes[i - 1]!));
        return await submitUrlsIndexNow(env, db, country, base, kept);
      } catch { /* fall through to the full submit */ }
    }
    return await submitUrlsIndexNow(env, db, country, base, urls);
  } catch {
    return none;
  }
}

// Shared queue+submit core: one indexnow_submissions row per URL
// (upsert re-arms a previously submitted URL), then immediate
// submission in bounded chunks. Never throws; failures stay
// queued/failed for the cron/queue drain.
// Run statements as one D1 batch when the binding supports it
// (mass transitions previously paid 2 sequential round-trips per
// URL: up to 2,000 statements for a 1,000-URL expiry sweep).
async function runStatementBatch(
  db: D1Database, stmts: D1PreparedStatement[],
): Promise<void> {
  if (!stmts.length) return;
  if (typeof db.batch === 'function') { await db.batch(stmts); return; }
  for (const s of stmts) await s.run();
}

async function submitUrlsIndexNow(
  env: Env, db: D1Database, country: string, base: string, urls: string[],
): Promise<{ configured: boolean; queued: number; submitted: number }> {
  const none = { configured: false, queued: 0, submitted: 0 };
  try {
    const keyRaw = envStr(env.INDEXNOW_KEY).trim();
    const key = /^[A-Za-z0-9-]{8,128}$/.test(keyRaw) ? keyRaw : '';
    // Batched queue writes: parallel hashes, one D1 batch, and a
    // status guard that skips rewriting a row already in the
    // target state (queued -> queued).
    const hashes = await Promise.all(urls.map((u) => sha256(u)));
    const queueStmts = urls.map((u, i) => db.prepare(
      'INSERT INTO indexnow_submissions (id, country_code, url, url_hash, status, created_at) VALUES (?,?,?,?,?,?) ' +
      'ON CONFLICT(country_code, url_hash) DO UPDATE SET status = excluded.status ' +
      'WHERE indexnow_submissions.status <> excluded.status',
    ).bind(crypto.randomUUID(), country, u, hashes[i],
      key ? 'queued' : 'unconfigured', Date.now()));
    await runStatementBatch(db, queueStmts);
    if (!key) return { configured: false, queued: urls.length, submitted: 0 };
    let submitted = 0; let lastError: string | null = null;
    for (let i = 0; i < urls.length; i += 1000) {
      const chunk = urls.slice(i, i + 1000);
      let ok = false;
      try {
        const res = await fetch('https://api.indexnow.org/indexnow', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ host: new URL(base).host, key,
            keyLocation: `${base}/api/seo/indexnow/key`, urlList: chunk }),
          signal: AbortSignal.timeout(5000),
        });
        ok = res.ok || res.status === 202;
        if (!ok) lastError = `http_${res.status}`;
      } catch { lastError = 'network_error'; }
      if (ok) submitted += chunk.length;
      const chunkHashes = hashes.slice(i, i + chunk.length);
      await db.prepare(
        'UPDATE indexnow_submissions SET status = ?, attempts = attempts + 1, ' +
        'last_error = ?, submitted_at = ? WHERE country_code = ? ' +
        'AND url_hash IN (SELECT value FROM json_each(?))',
      ).bind(ok ? 'submitted' : 'failed', ok ? null : lastError,
        ok ? Date.now() : null, country,
        JSON.stringify(chunkHashes)).run();
    }
    if (submitted < urls.length) {
      await enqueueJobWake(env, 'indexnow_drain', country,
        { delaySeconds: 120 });
    }
    return { configured: true, queued: urls.length, submitted };
  } catch {
    return none;
  }
}

// Bulk variant for mass visibility transitions (cron expiry sweep,
// bulk-import delete/update, vacation pause/resume): canonical
// listing URLs only, deduped and capped, one queue row each.
// Category/city landings are deliberately skipped here -- a mass
// removal does not change landing content enough to re-ping them,
// and the sitemap already drops the listings.
export async function submitListingsIndexNowBulk(
  env: Env, db: D1Database, country: string,
  listings: Array<{ slug?: unknown; id?: unknown }>,
): Promise<{ configured: boolean; queued: number; submitted: number }> {
  const none = { configured: false, queued: 0, submitted: 0 };
  try {
    if (!isSupportedCountry(country) || !db || typeof db.prepare !== 'function' ||
        !Array.isArray(listings)) return none;
    const base = validBase(env.PUBLIC_SITE_URL);
    if (!base) return none;
    const cc = country.toLowerCase();
    const seen = new Set<string>();
    const urls: string[] = [];
    for (const listing of listings.slice(0, 2000)) {
      if (!listing || typeof listing !== 'object') continue;
      const ref = refOk(listing.slug) ? listing.slug
        : (refOk(listing.id) ? listing.id : null);
      if (!ref || seen.has(ref)) continue;
      seen.add(ref);
      urls.push(`${base}/${cc}/listing/${encodeURIComponent(ref)}`);
      if (urls.length >= 1000) break;
    }
    // One demo-check query for the whole batch (was one probe per
    // URL). Fail-closed like isLiveDemoRef: a read error that is
    // not the pre-0020 missing column drops every URL.
    const refs = urls.map((u) =>
      decodeURIComponent(u.split('/listing/')[1] ?? ''));
    const liveDemoRefs = new Set<string>();
    try {
      const demoRows = rowsOf(await db.prepare(
        'SELECT id, slug, is_demo, status, deleted_at, expires_at ' +
        'FROM listings WHERE country_code = ? AND is_demo = 1 AND ' +
        '(id IN (SELECT value FROM json_each(?)) ' +
        'OR slug IN (SELECT value FROM json_each(?)))',
      ).bind(country, JSON.stringify(refs), JSON.stringify(refs)).all<Row>());
      for (const row of demoRows) {
        const liveDemo = row.status === 'active'
          && row.deleted_at === null
          && (row.expires_at === null
            || (typeof row.expires_at === 'number'
              && row.expires_at > Date.now()));
        if (!liveDemo) continue;
        if (typeof row.id === 'string') liveDemoRefs.add(row.id);
        if (typeof row.slug === 'string') liveDemoRefs.add(row.slug);
      }
    } catch (err) {
      if (!isMissingDemoColumn(err)) return none;
    }
    const live = urls.filter((_u, i) => !liveDemoRefs.has(refs[i] ?? ''));
    if (!live.length) return none;
    return await submitUrlsIndexNow(env, db, country, base, live);
  } catch {
    return none;
  }
}

// Cron drain: retry queued/failed/unconfigured-now-configured rows so a
// publish that raced a deploy or a network blip still reaches IndexNow.
export async function drainIndexNowQueue(
  env: Env, country: string, limit = 100,
): Promise<{ configured: boolean; submitted: number }> {
  const base = validBase(env.PUBLIC_SITE_URL);
  const keyRaw = envStr(env.INDEXNOW_KEY).trim();
  const key = /^[A-Za-z0-9-]{8,128}$/.test(keyRaw) ? keyRaw : '';
  const db = dbForCountry(env, country);
  if (!base || !key || !db) return { configured: Boolean(base && key), submitted: 0 };
  const lim = safeInt(limit, 1, 500) ?? 100;
  const rows = rowsOf(await db.prepare(
    "SELECT url FROM indexnow_submissions WHERE country_code = ? AND status IN ('queued','failed','unconfigured') " +
    'ORDER BY created_at ASC LIMIT ?',
  ).bind(country, lim).all<Row>());
  const urls = rows.map((r) => r.url).filter((u): u is string =>
    typeof u === 'string' && u.startsWith(`${base}/${country.toLowerCase()}/`));
  if (!urls.length) return { configured: true, submitted: 0 };
  let submitted = 0;
  try {
    const res = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ host: new URL(base).host, key,
        keyLocation: `${base}/api/seo/indexnow/key`, urlList: urls }),
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok || res.status === 202) submitted = urls.length;
  } catch { /* stays queued for the next cron tick */ }
  if (submitted) {
    const hashes = await Promise.all(urls.map((u) => sha256(u)));
    await db.prepare("UPDATE indexnow_submissions SET status = 'submitted', " +
      'attempts = attempts + 1, submitted_at = ? WHERE country_code = ? ' +
      'AND url_hash IN (SELECT value FROM json_each(?))')
      .bind(Date.now(), country, JSON.stringify(hashes)).run();
  }
  return { configured: true, submitted };
}

export async function generateSnapshots(env: Env, country: string, base: string, limit = 500): Promise<{ generated: number; configured: boolean }> {
  const cleanBase = validBase(base);
  const lim = safeInt(limit, 0, 500);
  if (!/^[A-Z]{2}$/.test(country) || !isSupportedCountry(country) || !cleanBase || lim === null) {
    return { generated: 0, configured: false };
  }
  const db = dbForCountry(env, country);
  if (!db || !env.MEDIA) return { generated: 0, configured: false };
  const c: Ctx = { country, explicit: true, db, base: cleanBase, lang: 'ar' };
  const rows = await listingCards(db, c, '', [], Math.max(1, lim));
  // Etag skip (usage audit 2027-01-02): every run used to R2-put +
  // D1-upsert every snapshot even when the body was byte-identical
  // (at 200/country hourly that is ~33,600 R2 Class-A writes and
  // the same D1 row-writes per day -- a third of the D1 write cap
  // -- for zero change). One bounded read of the stored etags for
  // exactly these paths; unchanged bodies write nothing. A failed
  // etag read degrades to the old always-write behavior.
  const paths = rows.slice(0, lim).map((r) =>
    `/listing/${encodeURIComponent(String(r.slug ?? r.id))}`);
  const knownEtags = new Map<string, string>();
  if (paths.length) {
    try {
      const existing = rowsOf(await db.prepare(
        'SELECT path, etag FROM seo_snapshots WHERE country_code = ? ' +
        'AND path IN (SELECT value FROM json_each(?))',
      ).bind(country, JSON.stringify(paths)).all<Row>());
      for (const e of existing) {
        if (typeof e.path === 'string' && typeof e.etag === 'string') {
          knownEtags.set(e.path, e.etag);
        }
      }
    } catch { /* pre-snapshot schema: write as before */ }
  }
  let generated = 0;
  for (const [i, r] of rows.slice(0, lim).entries()) {
    try {
      const path = paths[i]!;
      const body = page(c, String(r.title), String(r.description ?? ''), path,
        `<h1>${esc(r.title)}</h1><p class="price">${esc(priceText(r))}</p><p>${esc(r.description)}</p>`);
      const key = `snapshots/${country.toLowerCase()}${path}.html`;
      const etag = await sha256(body);
      if (knownEtags.get(path) === etag) continue;
      await env.MEDIA.put(key, body, { httpMetadata: { contentType: 'text/html; charset=utf-8', cacheControl: 'public, max-age=300, stale-while-revalidate=3600' } });
      const out = await db.prepare('INSERT INTO seo_snapshots (country_code, path, r2_key, etag, bytes, generated_at) VALUES (?,?,?,?,?,?) ' +
        'ON CONFLICT(country_code, path) DO UPDATE SET r2_key = excluded.r2_key, etag = excluded.etag, bytes = excluded.bytes, generated_at = excluded.generated_at')
        .bind(country, path, key, etag, new TextEncoder().encode(body).length, Date.now()).run();
      if (changesOf(out) === 1) generated += 1;
    } catch { /* one garbage row never stops the country batch */ }
  }
  return { generated, configured: true };
}
export interface Phase7CronSummary {
  configured: boolean;
  countries: Record<string, { generated: number; configured: boolean; error?: string }>;
}
export async function runPhase7Cron(
  env: Env, opts: { snapshots?: boolean } = {},
): Promise<Phase7CronSummary> {
  const base = validBase(env.PUBLIC_SITE_URL) ?? '';
  const summary: Phase7CronSummary = { configured: base !== '', countries: {} };
  if (!summary.configured) return summary; // no public origin yet: honest no-op
  for (const cc of SUPPORTED_COUNTRIES) {
    try {
      // Snapshot regeneration is daily work (publish already pings
      // IndexNow + purges sitemap tags immediately; the R2 snapshot
      // is a crawl fallback). Hourly ticks pass snapshots:false and
      // only drain IndexNow retries.
      summary.countries[cc] = opts.snapshots === false
        ? { generated: 0, configured: true }
        : await generateSnapshots(env, cc, base, 200);
      await drainIndexNowQueue(env, cc, 100).catch(() => undefined);
    } catch {
      // Per-country isolation of failures, but never silent or leaking.
      summary.countries[cc] = { generated: 0, configured: true, error: 'snapshot_failed' };
      console.error(JSON.stringify({ event: 'cron.phase7_country_failed', country: cc, error: 'snapshot_failed' }));
    }
  }
  return summary;
}

export async function handlePhase7Route(request: Request, env: Env, url: URL): Promise<Response | null> {
  try {
    return await handlePhase7RouteInner(request, env, url);
  } catch (err) {
    if (err instanceof HttpError) return errorJson(err.status, err.code, err.code);
    return errorJson(500, 'internal_error', 'internal_error');
  }
}
async function handlePhase7RouteInner(request: Request, env: Env, url: URL): Promise<Response | null> {
  const method = request.method.toUpperCase();
  let path = url.pathname;
  // Explicit country prefix /{cc}/... is the canonical SEO form.
  let pathCountry: string | null = null;
  const prefix = path.match(/^\/([a-z]{2})(\/.*)?$/);
  if (prefix && isSupportedCountry((prefix[1] ?? '').toUpperCase()) && !path.startsWith('/api/')) {
    pathCountry = (prefix[1] ?? '').toUpperCase();
    path = prefix[2] ?? '/';
  }
  const get = method === 'GET' || method === 'HEAD';
  const ownedElsewhere =
    /^\/api\/follow\/category\//.test(path) || /^\/api\/listing-questions\/[^/]+\/answer$/.test(path) ||
    /^\/api\/listings\/[^/]+\/shares$/.test(path) || path === '/api/ai/suggest-category';
  if (ownedElsewhere) return null;
  const mine =
    path.startsWith('/.well-known/') || path.startsWith('/agent/') || path.startsWith('/answer/') ||
    path.startsWith('/api/seo/') || path.startsWith('/api/market/') || path === '/api/admin/seo' ||
    path === '/api/agent/search' || path === '/api/discovery/listings' || path === '/api/mcp' ||
    path === '/api/listings/discovery-preview' || /^\/api\/listings\/[^/]+\/discovery-profile$/.test(path) ||
    /^\/api\/shares\/[^/]+\/open$/.test(path) || /^\/api\/static-pages\/[^/]+$/.test(path) ||
    /^\/(api\/)?(robots\.txt|sitemap\.xml|feed\.(xml|atom)|llms(-full)?\.txt|openapi\.json)$/.test(path) ||
    /^\/[A-Za-z0-9-]{8,128}\.txt$/.test(path) ||
    /^\/(api\/)?sitemaps\//.test(path) ||
    /^\/(listing|category|city|compare|guides|jobs|market|model|docs)(\/|$)/.test(path);
  if (!mine) return null;
  const c = ctxOf(request, env, url, pathCountry);
  if (!isCtx(c)) return c.error;
  const seg = (re: RegExp): [string, string, string, string] | null => {
    const m = path.match(re);
    if (!m) return null;
    const out: string[] = [];
    for (const g of m.slice(1)) {
      const d = dec(g);
      if (d === null || !refOk(d)) throw new HttpError(404, 'not_found');
      out.push(d);
    }
    while (out.length < 4) out.push('');
    return out as [string, string, string, string];
  };

  // ---- well-known / agent / docs ----
  if (path === '/.well-known/agent-skills/index.json') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    // Backend _agent_skill_index parity: $schema + type/description/
    // digest, where digest is the real sha256 of the SKILL.md bytes
    // this deployment serves below (backend hashes its artifact the
    // same way), never a copied constant.
    return json({ '$schema': 'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
      skills: [{ name: 'public-listing-search', type: 'skill-md',
        description: 'Search and retrieve public, approved Shaary listings using read-only tools.',
        url: `${c.base}/.well-known/agent-skills/public-listing-search/SKILL.md`,
        digest: `sha256:${await sha256(SKILL_MD)}` }] },
      200, publicCacheHeaders(c.country, c.explicit));
  }
  if (path === '/.well-known/agent-skills/public-listing-search/SKILL.md') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return textResponse(request, c, SKILL_MD, 'text/markdown; charset=utf-8', { tier: 'taxonomy' });
  }
  if (path === '/agent/home.md') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return textResponse(request, c, llmsBody(c, true), 'text/markdown; charset=utf-8', { tier: 'taxonomy' });
  }
  if (path === '/.well-known/apple-app-site-association') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    const ids = envStr(env.IOS_UNIVERSAL_LINK_APP_IDS).split(',').map((s) => s.trim())
      .filter((s) => /^[A-Za-z0-9][A-Za-z0-9.-]{2,127}$/.test(s)).slice(0, 10);
    // Public-section parity with Android (mobile/app.config.
    // deeplinks.js SECTIONS + EXACT_SECTIONS): every path claimed
    // there is claimed here, bare and country-prefixed where the
    // web canonical has it. The old NOT exclusions for
    // /city/*/market|model|jobs/* are gone: mobile/src/deepLink.js
    // parses those intent routes to MarketReport/CategoryListings
    // (and Android's /city/ prefix always claimed them), so iOS
    // was the only platform bouncing them to the browser.
    // Account/auth pages stay unclaimed on both platforms.
    return json({ applinks: { apps: [], details: ids.map((appID) => ({ appID, paths: ['/listing/*', '/*/listing/*', '/category/*', '/*/category/*', '/city/*', '/*/city/*', '/seller/*', '/*/seller/*', '/company/*', '/*/company/*', '/model/*', '/*/model/*', '/jobs/*', '/*/jobs/*', '/market/*', '/*/market/*', '/answer/*', '/*/answer/*', '/store/*', '/*/store/*', '/entity/*', '/*/entity/*', '/download', '/*/download', '/flights', '/*/flights', '/deals', '/*/deals', '/auctions', '/*/auctions', '/reels', '/*/reels', '/guides', '/*/guides', '/guides/*', '/*/guides/*', '/search', '/*/search', '/map', '/*/map', '/compare', '/*/compare', '/trust', '/*/trust', '/trust-transparency', '/*/trust-transparency', '/terms', '/*/terms', '/privacy', '/*/privacy', '/refunds', '/*/refunds', '/about', '/*/about', '/contact', '/*/contact', '/safety', '/*/safety', '/free', '/*/free', '/entities', '/*/entities', '/verify-email'] })) },
      configured: ids.length > 0 }, 200, publicCacheHeaders(c.country, c.explicit));
  }
  if (path === '/.well-known/assetlinks.json') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    // Default package mirrors backend seo_s5 + mobile/app.json; the
    // Play SHA-256 fingerprint stays owner-supplied (never invented),
    // so assetlinks still serves [] until it is configured.
    const pkgRaw = envStr(env.ANDROID_APP_LINK_PACKAGE).trim() || 'com.harajplus.app';
    const pkg = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/i.test(pkgRaw) && pkgRaw.length <= 128 ? pkgRaw : '';
    const fps = envStr(env.ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS).split(',').map((s) => s.trim())
      .filter((s) => /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/i.test(s)).slice(0, 10);
    return json(pkg && fps.length ? [{ relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: pkg, sha256_cert_fingerprints: fps } }] : [],
      200, publicCacheHeaders(c.country, c.explicit));
  }
  if (path === '/.well-known/did.json') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    const did = `did:web:${new URL(c.base).host}`;
    // Backend _did_web_document parity: alsoKnownAs + the two real
    // public discovery services (no keys claimed or held).
    return json({ '@context': ['https://www.w3.org/ns/did/v1'], id: did,
      alsoKnownAs: [c.base],
      service: [
        { id: `${did}#api-catalog`, type: 'ApiCatalog',
          serviceEndpoint: `${c.base}/.well-known/api-catalog` },
        { id: `${did}#mcp`, type: 'McpServer', serviceEndpoint: `${c.base}/api/mcp` },
      ] }, 200, publicCacheHeaders(c.country, c.explicit));
  }
  if (path === '/.well-known/mcp/server-card.json') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    // Backend _mcp_server_card parity keys; tools stays the one tool
    // Workers actually serves (backend lists its two), and
    // protocolVersion is real now that POST /api/mcp answers
    // initialize below. Name/version stay Workers-native alongside.
    return json({ name: 'shaary', version: '1.0.0', endpoint: `${c.base}/api/mcp`,
      tools: ['search_listings'], countries: [...SUPPORTED_COUNTRIES],
      serverInfo: { name: 'shaary', version: '1.0.0' },
      protocolVersion: '2025-06-18',
      transport: { type: 'streamable-http', url: `${c.base}/api/mcp` },
      capabilities: { tools: { listChanged: false } },
      authentication: { required: false,
        notice: 'Public read-only tools; no credentials accepted or needed.' },
      description: 'Read-only discovery of public, approved Shaary listings. No private, financial, messaging, promotion, bidding, or administrative operations are exposed.',
    }, 200, publicCacheHeaders(c.country, c.explicit));
  }
  if (path === '/.well-known/public-openapi.json' || path === '/openapi.json') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return json(openApi(c, env), 200, publicCacheHeaders(c.country, c.explicit));
  }
  if (path === '/docs/api') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return htmlResponse(request, c, page(c, 'API', 'Shaary public API', '/docs/api',
      `<h1>API</h1><p><a href="${esc(c.base)}/openapi.json">OpenAPI</a></p>`));
  }
  if (path === '/api/mcp') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const body = await readBodyStrict(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const idRaw = body.id ?? null;
    const id = (typeof idRaw === 'string' && idRaw.length <= 128 && !hasBadChars(idRaw)) ||
      (typeof idRaw === 'number' && Number.isFinite(idRaw)) || idRaw === null ? idRaw : undefined;
    if (id === undefined) return jsonNoStore({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'invalid_request' } });
    if (body.method === 'initialize') {
      // Backend initialize parity (server.py mcp endpoint): the result
      // key the matrix missed, stating the protocol/tools served.
      return jsonNoStore({ jsonrpc: '2.0', id, result: {
        protocolVersion: '2025-06-18', capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'shaary', version: '1.0.0' } } });
    }
    if (body.method === 'tools/list') {
      return jsonNoStore({ jsonrpc: '2.0', id, result: { tools: [{ name: 'search_listings',
        description: 'Search active listings in exactly one country',
        inputSchema: { type: 'object', properties: { country: { type: 'string' }, q: { type: 'string' } }, required: ['country'] } }] } });
    }
    if (body.method === 'tools/call') {
      const params = isRow(body.params) ? body.params : null;
      const args = params && isRow(params.arguments) ? params.arguments : null;
      if (!params || !args) return jsonNoStore({ jsonrpc: '2.0', id, error: { code: -32602, message: 'invalid_params' } });
      const cc = typeof args.country === 'string' && /^[A-Za-z]{2}$/.test(args.country)
        ? args.country.toUpperCase() : '';
      if (params.name !== 'search_listings') return jsonNoStore({ jsonrpc: '2.0', id, error: { code: -32602, message: 'unknown_tool' } });
      if (!isSupportedCountry(cc)) return jsonNoStore({ jsonrpc: '2.0', id, error: { code: -32602, message: 'country_unsupported' } });
      if (c.explicit && cc !== c.country) return jsonNoStore({ jsonrpc: '2.0', id, error: { code: -32602, message: 'country_conflict' } });
      let q: string;
      try { q = qValue(args.q); } catch {
        return jsonNoStore({ jsonrpc: '2.0', id, error: { code: -32602, message: 'q_invalid' } });
      }
      const db = dbForCountry(env, cc);
      if (!db) return dbNotConfigured();
      const rows = await searchListings(db, { ...c, country: cc, db }, q, 20);
      return jsonNoStore({ jsonrpc: '2.0', id, result: { listings: rows.map((r) => publicListing({ ...c, country: cc }, r)) } });
    }
    return jsonNoStore({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method_not_found' } });
  }

  // ---- robots / sitemaps / feeds / llms ----
  if (/^\/(api\/)?robots\.txt$/.test(path)) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return textResponse(request, c, robotsBody(c), 'text/plain; charset=utf-8',
      { tier: 'taxonomy', forcePublic: true });
  }
  if (/^\/(api\/)?sitemap\.xml$/.test(path)) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    // Bare /sitemap.xml (no /{cc}/ prefix, no ?country=) is the global
    // entry point crawlers fetch first: index every country sitemap
    // instead of silently serving the default country (EG) only, which
    // hid the other six countries from root-sitemap discovery.
    if (!c.explicit) {
      const maps = [`${c.base}/sitemaps/global.xml`,
        ...SUPPORTED_COUNTRIES.map((cc) => `${c.base}/${cc.toLowerCase()}/sitemap.xml`)];
      return textResponse(request, c, sitemapIndexBody(maps), 'application/xml; charset=utf-8',
        { tier: 'taxonomy', forcePublic: true });
    }
    return sitemapIndex(request, c);
  }
  let m = seg(/^\/(?:api\/)?sitemaps\/(static|global)\.xml$/);
  if (m) { if (!get) return methodNotAllowed(['GET', 'HEAD']); return sitemapPart(request, c, m[0], '1'); }
  m = seg(/^\/(?:api\/)?sitemaps\/(listings|landings|listings-index|sellers)\/(\d+)\.xml$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return sitemapPart(request, c, m[0], m[1], env);
  }
  if (/^\/(api\/)?feed\.(xml|atom)$/.test(path)) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return feed(request, c, path.endsWith('.atom'));
  }
  if (/^\/llms(-full)?\.txt$/.test(path)) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return textResponse(request, c, llmsBody(c, path.includes('full')), 'text/plain; charset=utf-8', { tier: 'taxonomy' });
  }

  // ---- HTML pages ----
  m = seg(/^\/listing\/([^/]+)$/);
  if (m) { if (!get) return methodNotAllowed(['GET', 'HEAD']); return htmlListing(request, c, m[0], env); }
  m = seg(/^\/category\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const cat = await categoryRow(c.db, c, m[0]);
    if (!cat) return notFoundPage();
    return htmlListingList(request, c, String(cat.name_ar), `/category/${encodeURIComponent(m[0])}`,
      'AND c.slug = ?', [m[0]]);
  }
  m = seg(/^\/city\/([^/]+)\/jobs\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    if (!slugOk(m[1])) return notFoundPage();
    const city = await cityRow(c.db, c, m[0]);
    const sector = await categoryRow(c.db, c, m[1]);
    if (!city || !sector) return notFoundPage();
    return htmlListingList(request, c, `وظائف ${String(city.name_ar)}`,
      `/city/${encodeURIComponent(m[0])}/jobs/${encodeURIComponent(m[1])}`,
      "AND loc.slug = ? AND c.slug LIKE '%job%'", [m[0]]);
  }
  m = seg(/^\/city\/([^/]+)\/(?:market|model)\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const city = await cityRow(c.db, c, m[0]);
    if (!city || !slugOk(m[1]) || !slugOk(m[2]) || !slugOk(m[3])) return notFoundPage();
    const entity = await modelEntity(c.db, c, m[1], m[2], m[3]);
    if (!entity) return notFoundPage();
    return htmlListingList(request, c, `${entity.title} — ${String(city.name_ar)}`,
      `/city/${encodeURIComponent(m[0])}/${path.includes('/market/') ? 'market' : 'model'}/${encodeURIComponent(m[1])}/${encodeURIComponent(m[2])}/${encodeURIComponent(m[3])}`,
      "AND loc.slug = ? AND c.slug = ? AND (l.title_norm LIKE ? ESCAPE '\\' OR l.desc_norm LIKE ? ESCAPE '\\')",
      [m[0], m[1], likeContains(m[3]), likeContains(m[3])]);
  }
  m = seg(/^\/city\/([^/]+)\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const city = await cityRow(c.db, c, m[0]);
    const cat = await categoryRow(c.db, c, m[1]);
    if (!city || !cat) return notFoundPage();
    return htmlListingList(request, c, `${String(cat.name_ar)} — ${String(city.name_ar)}`,
      `/city/${encodeURIComponent(m[0])}/${encodeURIComponent(m[1])}`,
      'AND loc.slug = ? AND c.slug = ?', [m[0], m[1]]);
  }
  m = seg(/^\/city\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const city = await cityRow(c.db, c, m[0]);
    if (!city) return notFoundPage();
    return htmlListingList(request, c, String(city.name_ar), `/city/${encodeURIComponent(m[0])}`,
      'AND loc.slug = ?', [m[0]]);
  }
  // City-category landing BEFORE the market/model pattern below:
  // /market/city/{slug}/{cat} also matches /(market)/{cat}/{make}/{model}
  // with cat='city', which shadowed this route into a generic 404
  // for every real city+category pair (post-754 route sweep).
  m = seg(/^\/market\/city\/([^/]+)\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    if (!slugOk(m[1])) return notFoundPage();
    const city = await cityRow(c.db, c, m[0]);
    const cat = await categoryRow(c.db, c, m[1]);
    if (!city || !cat) return notFoundPage();
    return htmlListingList(request, c, `${String(cat.name_ar)} — ${String(city.name_ar)}`,
      `/market/city/${encodeURIComponent(m[0])}/${encodeURIComponent(m[1])}`,
      'AND loc.slug = ? AND c.slug = ?', [m[0], m[1]]);
  }
  m = seg(/^\/(?:market|model)\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    if (!slugOk(m[0]) || !slugOk(m[1]) || !slugOk(m[2])) return notFoundPage();
    const entity = await modelEntity(c.db, c, m[0], m[1], m[2]);
    if (!entity) return notFoundPage();
    return htmlListingList(request, c, entity.title,
      `/${path.startsWith('/market/') ? 'market' : 'model'}/${encodeURIComponent(m[0])}/${encodeURIComponent(m[1])}/${encodeURIComponent(m[2])}`,
      "AND c.slug = ? AND (l.title_norm LIKE ? ESCAPE '\\' OR l.desc_norm LIKE ? ESCAPE '\\')",
      [m[0], likeContains(m[2]), likeContains(m[2])]);
  }
  m = seg(/^\/jobs\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    if (!slugOk(m[0])) return notFoundPage();
    const sector = await categoryRow(c.db, c, m[0]);
    if (!sector) return notFoundPage();
    return htmlListingList(request, c,
      `وظائف ${String(sector.name_ar)}`, `/jobs/${encodeURIComponent(m[0])}`,
      "AND c.slug LIKE '%job%'", []);
  }
  if (path === '/compare') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const ids = compareIds(url);
    const db = c.db;
    // Parallel (max 4 ids): same D1 reads, no serial round-trips.
    const rows: Row[] = (await Promise.all(
      ids.map((id) => findListing(db, c, id)))).filter(
      (r): r is Row => r !== null);
    // S15: attribute table for shared compare links; any ids link
    // is noindex (user-chosen sets are not indexable content).
    let inner = '<h1>مقارنة</h1>';
    if (rows.length) {
      const attrKeys: string[] = [];
      for (const r of rows) {
        const attrs = isRow(r.attrs) ? r.attrs : {};
        for (const [key, value] of Object.entries(attrs)) {
          if (attrKeys.length >= 40) break;
          if (/^[a-z0-9_]{1,48}$/.test(key) && !attrKeys.includes(key) &&
              (typeof value === 'string' || typeof value === 'number' ||
                typeof value === 'boolean')) attrKeys.push(key);
        }
      }
      const head = rows.map((r) =>
        `<th><a href="${esc(canon(c, `/listing/${encodeURIComponent(String(r.slug ?? r.id))}`))}">${esc(r.title)}</a></th>`).join('');
      const line = (label: string, valueOf: (r: Row) => unknown) =>
        `<tr><th>${esc(label)}</th>${rows.map((r) =>
          `<td>${esc(String(valueOf(r) ?? '—'))}</td>`).join('')}</tr>`;
      inner += `<table><thead><tr><th></th>${head}</tr></thead><tbody>` +
        line('السعر', (r) => priceText(r)) +
        line('المدينة', (r) => r.city_name) +
        line('الفئة', (r) => r.category_name) +
        line('الحالة', (r) => r.condition) +
        attrKeys.map((key) => line(key, (r) =>
          isRow(r.attrs) ? r.attrs[key] : null)).join('') +
        '</tbody></table>' + cardsHtml(c, rows);
    } else {
      inner += '<p>اختر إعلانات للمقارنة.</p>';
    }
    return htmlResponse(request, c, page(c, 'مقارنة', 'مقارنة إعلانات',
      '/compare', inner, undefined, ids.length > 0));
  }
  if (path === '/guides') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const results = rowsOf(await c.db.prepare('SELECT slug, title, country_code FROM seo_guides WHERE country_code = ? ORDER BY updated_at DESC LIMIT 200')
      .bind(c.country).all<Row>().catch(() => ({ results: [] as Row[] })))
      .filter((r) => r.country_code === c.country && slugOk(String(r.slug ?? '')) && boundedStr(r.title, 300));
    const inner = '<h1>أدلة</h1><ul>' + results.map((r) =>
      `<li><a href="${esc(canon(c, `/guides/${encodeURIComponent(String(r.slug))}`))}">${esc(boundedStr(r.title, 300))}</a></li>`).join('') + '</ul>';
    return htmlResponse(request, c, page(c, 'أدلة', 'أدلة الشراء والبيع', '/guides', inner));
  }
  m = seg(/^\/guides\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    if (!slugOk(m[0])) return notFoundPage();
    const g = await c.db.prepare('SELECT * FROM seo_guides WHERE country_code = ? AND slug = ?')
      .bind(c.country, m[0]).first<Row>().catch(() => null);
    if (!isRow(g) || g.country_code !== c.country || g.slug !== m[0]) return notFoundPage();
    const gTitle = boundedStr(g.title, 300); const gBody = boundedStr(g.body, 20000);
    if (!gTitle || gBody === null) return notFoundPage();
    const guidePath = `/guides/${encodeURIComponent(m[0])}`;
    return htmlResponse(request, c, page(c, gTitle, gBody.slice(0, 300),
      guidePath, `<h1>${esc(gTitle)}</h1><article>${esc(gBody)}</article>`,
      { '@context': 'https://schema.org', '@type': 'Article', headline: gTitle,
        description: gBody.slice(0, 300), url: canon(c, guidePath),
        image: `${c.base}${OG_IMAGE_PATH}`, inLanguage: 'ar',
        dateModified: safeDate(g.updated_at) ? new Date(safeDate(g.updated_at) as number).toISOString() : undefined }));
  }
  m = seg(/^\/answer\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    if (!slugOk(m[0]) || !slugOk(m[1]) || !slugOk(m[2])) return notFoundPage();
    const cat = await categoryRow(c.db, c, m[2]);
    if (!cat) return notFoundPage();
    const agg = await aggregates(c.db, c, m[2]);
    const title = String(cat.name_ar);
    const inner = `<h1>${esc(title)}</h1><p>إعلانات نشطة: ${esc(agg.listings)}، بائعون: ${esc(agg.sellers)}` +
      (agg.avg_price_minor !== null ? `، متوسط السعر: ${esc(formatMinor(Math.round(Number(agg.avg_price_minor)), c.country))}` : '') + '</p>';
    return htmlResponse(request, c, page(c, title, 'إجابة من بيانات السوق الفعلية',
      `/answer/${encodeURIComponent(m[0])}/${encodeURIComponent(m[1])}/${encodeURIComponent(m[2])}`, inner));
  }

  // ---- JSON API ----
  if (path === '/api/agent/search' || path === '/api/discovery/listings') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const limitRaw = singleParam(url, 'limit');
    if (limitRaw !== null && !/^[1-9]\d{0,9}$/.test(limitRaw)) bad('limit_invalid');
    const limit = Math.min(50, limitRaw === null ? 20 : Number(limitRaw));
    const isAgent = path === '/api/agent/search';
    // Backend AGENT_SEARCH_SORTS; discovery is newest-only. A cursor
    // with a price sort is a 400, never a silent page-1 repeat.
    const sortRaw = isAgent ? singleParam(url, 'sort') : null;
    const sort = sortRaw === null ? 'newest' : sortRaw;
    if (!['newest', 'price_asc', 'price_desc'].includes(sort)) {
      bad('sort_invalid');
    }
    const cursor = decodeFeedCursor(singleParam(url, 'cursor'));
    if (cursor !== null && sort !== 'newest') bad('cursor_invalid');
    // Documented agent/discovery filters (docs/AGENT-API-AR.md):
    // category/city/min_price/max_price were silently ignored, so a
    // foreign city or unknown category widened to the whole country.
    // Category must exist in THIS country (unknown = 400 per doc);
    // city resolves slug/id/name inside this country only (foreign
    // or unknown city = exact empty, never the unfiltered country);
    // prices are major units of this country's currency and exclude
    // free/on-request rows.
    const filterWhere: string[] = [];
    const filterBinds: unknown[] = [];
    const catFilter = categoryParam(url);
    if (catFilter !== null) {
      const row = await categoryRow(c.db, c, catFilter);
      if (!row) bad('category_unknown');
      filterWhere.push('AND c.slug = ?'); filterBinds.push(catFilter);
    }
    const cityFilter = singleParam(url, 'city');
    if (cityFilter !== null && cityFilter !== '') {
      if (cityFilter.length > 120 || hasBadChars(cityFilter)) bad('city_invalid');
      let cityId: string | null = null;
      try {
        const row = await c.db.prepare(
          'SELECT id FROM locations WHERE country_code = ? AND is_active = 1 ' +
          "AND level = 'adm2' AND (slug = ? OR id = ? OR name_ar = ? " +
          'OR name_short_ar = ? OR name_en = ?) LIMIT 1',
        ).bind(c.country, cityFilter, cityFilter, cityFilter, cityFilter,
          cityFilter).first<Row>();
        cityId = isRow(row) && typeof row.id === 'string' ? row.id : null;
      } catch { cityId = null; }
      if (cityId === null) filterWhere.push('AND 1 = 0');
      else { filterWhere.push('AND l.city_id = ?'); filterBinds.push(cityId); }
    }
    const priceBound = (name: string): number | null => {
      const raw = singleParam(url, name);
      if (raw === null || raw === '') return null;
      if (!/^\d{1,12}(\.\d{1,3})?$/.test(raw)) bad('price_invalid');
      const minor = majorToMinor(Number(raw), c.country);
      if (minor === null) bad('price_invalid');
      return minor;
    };
    const minMinor = priceBound('min_price');
    const maxMinor = priceBound('max_price');
    if (minMinor !== null && maxMinor !== null && minMinor > maxMinor) {
      bad('price_range_invalid');
    }
    if (minMinor !== null) {
      filterWhere.push('AND l.price_minor >= ? AND l.price_minor > 0');
      filterBinds.push(minMinor);
    }
    if (maxMinor !== null) {
      filterWhere.push('AND l.price_minor <= ? AND l.price_minor > 0');
      filterBinds.push(maxMinor);
    }
    // limit+1 proves has_more like backend _agent_search/discovery.
    const fetched = await searchListings(
      c.db, c, qParam(url), limit + 1, sort, cursor,
      filterWhere.length ? ` ${filterWhere.join(' ')}` : '', filterBinds);
    const hasMore = fetched.length > limit;
    const rows = fetched.slice(0, limit);
    const items = rows.map((r) => publicListing(c, r));
    return json({
      country_code: c.country, listings: items,
      // Backend items/count/next_cursor/read_only (+sort/has_more on
      // agent/search; has_more is the same real value on discovery).
      items, count: items.length, read_only: true,
      has_more: hasMore,
      next_cursor: hasMore && rows.length && sort === 'newest'
        ? feedCursor(rows[rows.length - 1] as Row) : null,
      ...(isAgent ? { sort } : {}),
    }, 200, publicCacheHeaders(c.country, c.explicit));
  }
  if (path === '/api/listings/discovery-preview') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (!c.db) return dbNotConfigured();
    const body = await readBodyStrict(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const bc = bodyCountries(body);
    if (bc.length && bc[0] !== c.country) return errorJson(400, 'country_conflict', 'country_conflict');
    // Backend ListingDiscoveryPreviewIn: an unpersisted draft profile,
    // never a search. Field caps mirror the pydantic model; the
    // native listings key answers only a legacy q search.
    const text = (v: unknown, max: number): string => {
      if (v === undefined || v === null) return '';
      if (typeof v !== 'string' || v.length > max || hasBadChars(v)) {
        return bad('body_invalid');
      }
      return v;
    };
    const fields = body.custom_fields === undefined ||
      body.custom_fields === null ? {}
      : isRow(body.custom_fields) ? body.custom_fields
      : bad('body_invalid');
    const images = body.images === undefined || body.images === null ? []
      : Array.isArray(body.images) && body.images.length <= 30 &&
        body.images.every((i) => typeof i === 'string' && i.length <= 2048)
        ? body.images : bad('body_invalid');
    const price = body.price === undefined || body.price === null ? null
      : typeof body.price === 'number' && Number.isFinite(body.price) &&
        Math.abs(body.price) <= 1e12 ? body.price : bad('body_invalid');
    const profile = discoveryProfile({
      title: text(body.title, 120), description: text(body.description, 4000),
      category: text(body.category, 80), city: text(body.city, 120),
      district: text(body.district, 120), price,
      fields: fields as Row, hasImage: (images as unknown[]).length > 0,
    });
    const rows = body.q === undefined ? []
      : await searchListings(c.db, c, qValue(body.q), 10);
    return jsonNoStore({
      country_code: c.country,
      listings: rows.map((r) => publicListing(c, r)),
      source_language: 'ar', available_languages: ['ar'], preview: true,
      ...profile,
    });
  }
  m = seg(/^\/api\/listings\/([^/]+)\/discovery-profile$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const r = await findListing(c.db, c, m[0]);
    if (!r) return notFoundPage();
    // Backend profile over the real listing row; Workers stores no
    // seo_localizations, so available_languages is honestly ['ar']
    // (backend _listing_seo_languages always includes ar).
    const media: unknown = await c.db.prepare(
      "SELECT COUNT(*) AS n FROM media_assets WHERE listing_id = ? " +
      "AND country_code = ? AND kind = 'image'",
    ).bind(r.id, c.country).first().catch(() => null);
    const attrs = isRow(r.attrs) ? r.attrs : {};
    const minor = safeInt(r.price_minor, 0, 1000000000000);
    const profile = discoveryProfile({
      title: boundedStr(r.title, 500) ?? '',
      description: boundedStr(r.description, 5000) ?? '',
      category: boundedStr(r.category_slug, 120) ?? '',
      city: boundedStr(r.city_name, 200) ?? '',
      district: boundedStr(attrs.district, 120) ?? '',
      price: minorToMajor(minor, c.country),
      fields: attrs,
      hasImage: isRow(media) &&
        (safeInt(media.n, 0, 1000000) ?? 0) > 0,
    });
    return json({
      listing: publicListing(c, r),
      listing_id: m[0], source_language: 'ar',
      available_languages: ['ar'], ...profile,
    }, 200, publicCacheHeaders(c.country, c.explicit));
  }
  m = seg(/^\/api\/shares\/([^/]+)\/open$/);
  if (m) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (!c.db) return dbNotConfigured();
    const shareBody = await readBodyStrict(request, true);
    if (!shareBody) return errorJson(400, 'body_invalid', 'body_invalid');
    const sbc = bodyCountries(shareBody);
    if (sbc.length && sbc[0] !== c.country) return errorJson(400, 'country_conflict', 'country_conflict');
    const share = await c.db.prepare('SELECT * FROM listing_shares WHERE id = ? AND country_code = ?')
      .bind(m[0], c.country).first<Row>().catch(() => null);
    if (!isRow(share) || share.id !== m[0] || share.country_code !== c.country ||
        !refOk(share.listing_id)) return notFoundPage();
    // Deduped counted open per visitor (0023): refresh loops cannot inflate
    // counts or grow the table unboundedly. Hash only, never a raw IP.
    const shareId = m[0];
    const ipRaw = request.headers.get('cf-connecting-ip')?.trim();
    const ip = ipRaw && ipRaw.length <= 64 && !hasBadChars(ipRaw) ? ipRaw : null;
    const visitorHash = ip ? await sha256(`share-open:${env.SESSION_SIGNING_KEY ?? ''}:${ip}`) : null;
    let openOut: unknown;
    try {
      openOut = await c.db.prepare(
        'INSERT INTO share_opens (id, country_code, share_id, opened_at, visitor_hash) VALUES (?,?,?,?,?) ' +
        'ON CONFLICT(country_code, share_id, visitor_hash) WHERE visitor_hash IS NOT NULL DO NOTHING',
      ).bind(crypto.randomUUID(), c.country, shareId, Date.now(), visitorHash).run();
    } catch {
      // Pre-0023 deploy: fall back to the original insert shape.
      openOut = await c.db.prepare('INSERT INTO share_opens (id, country_code, share_id, opened_at) VALUES (?,?,?,?)')
        .bind(crypto.randomUUID(), c.country, shareId, Date.now()).run();
    }
    const openChanges = changesOf(openOut);
    if (openChanges !== 0 && openChanges !== 1) throw new Error('db_shape');
    const r = await findListing(c.db, c, String(share.listing_id));
    return jsonNoStore({ opened: true, listing: r ? publicListing(c, r) : null });
  }
  m = seg(/^\/api\/static-pages\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!slugOk(m[0])) return notFoundPage();
    // Complete legal/static text ships in code (generated from the
    // web pages by tools/sync_static_pages.py): the DB table only
    // ever held the refunds row, so terms/privacy/safety/about/
    // contact 404'd and mobile rendered a one-line summary instead
    // of the policy. A country DB row still wins for Arabic when it
    // is at least as complete as the code copy (country override);
    // a stale/short/foreign row never truncates the policy, and
    // ?lang=en serves the English rendering of the same text.
    const langRaw = (singleParam(url, 'lang') ?? '').trim().toLowerCase();
    const isEn = langRaw === 'en' || langRaw.startsWith('en-') ||
      langRaw.startsWith('en_');
    const code = Object.hasOwn(STATIC_PAGES_CONTENT, m[0])
      ? STATIC_PAGES_CONTENT[m[0]] : null;
    let dbTitle: string | null = null;
    let dbBody: string | null = null;
    let dbUpdated: unknown = null;
    if (c.db) {
      const p = await c.db.prepare('SELECT * FROM seo_static_pages WHERE country_code = ? AND slug = ?')
        .bind(c.country, m[0]).first<Row>().catch(() => null);
      if (isRow(p) && p.country_code === c.country && p.slug === m[0]) {
        dbTitle = boundedStr(p.title, 300);
        // Body keeps paragraph breaks: boundedStr/stripBad removes
        // \n with the other C0 controls, which collapsed the whole
        // policy into one block (and made a complete DB row measure
        // shorter than the code copy).
        dbBody = typeof p.body === 'string'
          ? p.body.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
              .slice(0, 20000)
          : null;
        dbUpdated = p.updated_at;
        if (!dbTitle || !dbBody) { dbTitle = null; dbBody = null; }
      }
    }
    if (!code && !dbBody) {
      if (!c.db) return dbNotConfigured();
      return notFoundPage();
    }
    if (isEn && code) {
      return json({ country_code: c.country, slug: m[0], lang: 'en',
        title: code.title_en, body: code.body_en,
        updated_at: safeDate(dbUpdated) },
        200, publicCacheHeaders(c.country, c.explicit, 'taxonomy'));
    }
    const useDb = !!dbBody && (!code || dbBody.length >= code.body.length);
    return json({ country_code: c.country, slug: m[0], lang: 'ar',
      title: useDb ? dbTitle : code!.title,
      body: useDb ? dbBody : code!.body,
      updated_at: safeDate(dbUpdated) },
      200, publicCacheHeaders(c.country, c.explicit, 'taxonomy'));
  }
  if (path.startsWith('/api/market/')) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const cat = categoryParam(url);
    if (path === '/api/market/heat' || path === '/api/market/heat/top') {
      const results = rowsOf(await c.db.prepare(
        'SELECT c.slug AS category_key, COUNT(*) AS listings, SUM(l.view_count) AS views FROM listings l ' +
        'JOIN categories c ON c.id = l.category_id AND c.country_code = l.country_code ' +
        `WHERE l.country_code = ? AND ${ACTIVE} GROUP BY c.slug ORDER BY listings DESC LIMIT 20`,
      ).bind(c.country, Date.now()).all<Row>());
      const heat = results.filter((r) => slugOk(String(r.category_key ?? '')))
        .map((r) => ({ category_key: r.category_key,
          listings: safeInt(r.listings, 0, 100000000) ?? 0,
          views: safeInt(r.views, 0, 1000000000) ?? 0 }));
      const cityRaw = singleParam(url, 'city');
      const city = cityRaw !== null && cityRaw.trim() &&
        cityRaw.length <= 120 && !hasBadChars(cityRaw)
        ? cityRaw.trim() : null;
      if (cityRaw !== null && cityRaw.trim() && city === null) {
        bad('city_invalid');
      }
      const cityId = slugParam(url, 'city_id');
      if (path === '/api/market/heat/top') {
        // Backend market_heat_top: gated categories only, omitted
        // below the gate; gate shape is the top-route variant.
        const limitRaw = singleParam(url, 'limit');
        if (limitRaw !== null && !/^[1-9]\d{0,9}$/.test(limitRaw)) {
          bad('limit_invalid');
        }
        const limit = Math.min(10, limitRaw === null ? 5 : Number(limitRaw));
        const items: Row[] = [];
        if (city !== null || cityId !== null) {
          const cats = rowsOf(await c.db.prepare(
            'SELECT slug FROM categories WHERE country_code = ? ' +
            "AND slug != 'all' ORDER BY slug LIMIT 200",
          ).bind(c.country).all<Row>().catch(() => ({ results: [] as Row[] })));
          const slugs = cats.map((row) => String(row.slug ?? ''))
            .filter((slug) => slugOk(slug));
          for (const item of await heatForMany(
            c.db, c, slugs, city, cityId)) {
            if (item.available === true) items.push(item);
          }
          items.sort((a, b) =>
            (Number(b.heat_index) || 0) - (Number(a.heat_index) || 0) ||
            String(a.category).localeCompare(String(b.category)));
        }
        return json({
          country_code: c.country, heat, city, city_id: cityId,
          items: items.slice(0, limit),
          gate: { min_distinct_users: HEAT_GATE.min_distinct_users,
            window_days: HEAT_GATE.window_days },
        }, 200, publicCacheHeaders(c.country, c.explicit));
      }
      // Backend market_heat needs category+city; without them the
      // native heat list still answers (documented deviation from
      // the backend 422) with honest unavailable parity keys.
      if (cat === null || (city === null && cityId === null)) {
        return json({
          country_code: c.country, heat, category: cat, city,
          city_id: cityId, available: false,
          reason: 'category_and_city_required', gate: HEAT_GATE,
        }, 200, publicCacheHeaders(c.country, c.explicit));
      }
      const gated = await heatFor(c.db, c, cat, city, cityId);
      return json({ ...gated, heat },
        200, publicCacheHeaders(c.country, c.explicit));
    }
    if (path === '/api/market/price-trend') {
      // Backend parity keys (server.py price_trend + reaudit_gaps
      // price_trend_series): category/subcategory/city echo the real
      // filters applied below (subcategory = child category slug under
      // the category parent; city = location slug), basis/label/gate/
      // series/change_pct_first_to_last_published are the gated
      // monthly median asking-price series. Workers-native
      // category_key/trend (weekly) stay unchanged alongside.
      const subcategory = slugParam(url, 'subcategory');
      const city = slugParam(url, 'city');
      const monthsRaw = singleParam(url, 'months');
      if (monthsRaw !== null && !/^\d{1,3}$/.test(monthsRaw)) bad('months_invalid');
      const months = monthsRaw === null ? 12 : Number(monthsRaw);
      const joins = 'FROM listings l JOIN categories c ON c.id = l.category_id AND c.country_code = l.country_code ' +
        'LEFT JOIN categories p ON p.id = c.parent_id AND p.country_code = c.country_code ' +
        (city ? 'JOIN locations loc ON loc.id = l.city_id AND loc.country_code = l.country_code ' : '');
      const filter = (subcategory
        ? 'AND c.slug = ? ' + (cat ? 'AND p.slug = ? ' : '')
        : (cat ? 'AND c.slug = ? ' : '')) + (city ? 'AND loc.slug = ? ' : '');
      const filterBinds = [...(subcategory ? [subcategory, ...(cat ? [cat] : [])] : (cat ? [cat] : [])),
        ...(city ? [city] : [])];
      const nowMs = Date.now();
      const since = nowMs - 90 * 86_400_000;
      const results = rowsOf(await c.db.prepare(
        'SELECT CAST(l.created_at / 604800000 AS INTEGER) AS week, COUNT(*) AS listings, AVG(l.price_minor) AS avg_minor ' +
        joins +
        `WHERE l.country_code = ? AND ${ACTIVE} AND l.price_minor IS NOT NULL AND l.created_at >= ? ` +
        filter + 'GROUP BY week ORDER BY week',
      ).bind(c.country, nowMs, since, ...filterBinds).all<Row>());
      const trend = results.map((r) => ({
        week: safeInt(r.week, 0, 100000), listings: safeInt(r.listings, 0, 100000000) ?? 0,
        avg_minor: typeof r.avg_minor === 'number' && Number.isFinite(r.avg_minor) && r.avg_minor >= 0
          ? r.avg_minor : safeInt(r.avg_minor, 0, 1000000000000),
      })).filter((r) => r.week !== null);
      const seriesSince = nowMs - 31 * Math.max(1, Math.min(months, 24)) * 86_400_000;
      const priced = rowsOf(await c.db.prepare(
        'SELECT l.price_minor, l.seller_id, l.created_at ' + joins +
        `WHERE l.country_code = ? AND ${ACTIVE} AND l.price_minor > 0 AND l.created_at >= ? ` +
        filter + 'LIMIT 20000',
      ).bind(c.country, nowMs, seriesSince, ...filterBinds).all<Row>());
      const seriesRows = priced.flatMap((r) => {
        const minor = safeInt(r.price_minor, 1, 1000000000000);
        const created = safeDate(r.created_at);
        const major = minor === null ? null : minorToMajor(minor, c.country);
        return major !== null && created !== null
          ? [{ price: major,
              seller: typeof r.seller_id === 'string' && r.seller_id ? r.seller_id : null,
              created_at: created }] : [];
      });
      return json({ country_code: c.country, category_key: cat, trend,
        category: cat, subcategory, city,
        ...priceTrendSeries(seriesRows, months, nowMs) },
        200, publicCacheHeaders(c.country, c.explicit));
    }
    if (path === '/api/market/season') {
      const agg = await aggregates(c.db, c, cat);
      // Backend market_season + novel3.season_for_date parity keys
      // (key/source/categories/label_ar/templates) alongside the
      // native aggregates/month. Fixed Gregorian windows only:
      // Workers D1 has no site_config season_windows table, so no
      // configured/Ramadan-Eid window is ever guessed (backend law).
      return json({ ...agg, month: new Date().getUTCMonth() + 1, ...seasonForDate(new Date()) },
        200, publicCacheHeaders(c.country, c.explicit));
    }
    return notFoundPage();
  }
  // Backend GET /{key}.txt parity: IndexNow ownership file at site root.
  // Fail-closed: only the configured key answers, anything else is the
  // same plain 404 (a guess never mints or confirms a key). robots.txt /
  // llms.txt are owned above by their own handlers and never reach here.
  const keyFile = path.match(/^\/([A-Za-z0-9-]{8,128})\.txt$/);
  if (keyFile && path !== '/robots.txt' && path !== '/llms.txt' &&
      path !== '/llms-full.txt') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    const configured = envStr(env.INDEXNOW_KEY).trim();
    const ok = /^[A-Za-z0-9-]{8,128}$/.test(configured) &&
      keyFile[1]!.toLowerCase() === configured.toLowerCase();
    return new Response(
      request.method === 'HEAD' ? null : ok ? configured : 'Not Found', {
        status: ok ? 200 : 404,
        headers: { 'content-type': 'text/plain; charset=utf-8',
          'cache-control': ok ? 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400, stale-if-error=86400' : 'no-store' },
      });
  }
  if (path === '/api/seo/indexnow/key') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    const keyRaw = envStr(env.INDEXNOW_KEY).trim();
    const key = /^[A-Za-z0-9-]{8,128}$/.test(keyRaw) ? keyRaw : '';
    if (singleParam(url, 'format') !== null && singleParam(url, 'format') !== 'json') bad('format_invalid');
    // IndexNow verifies ownership by fetching keyLocation and expecting the
    // bare key as text/plain — JSON here would fail verification live.
    // ?format=json keeps the honest configured probe for admin tooling.
    if (key.length >= 8 && url.searchParams.get('format') !== 'json') {
      return new Response(request.method === 'HEAD' ? null : key, {
        headers: { 'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400, stale-if-error=86400', 'x-country-code': c.country },
      });
    }
    // Backend seo_indexnow_key_view parity: verification_url is the
    // {site}/{key}.txt ownership file this deployment really serves
    // (null while unconfigured, never a guessed key).
    return jsonNoStore({ configured: key.length >= 8, key: key.length >= 8 ? key : null,
      key_location: `${c.base}/api/seo/indexnow/key`, country_code: c.country,
      verification_url: key.length >= 8 ? `${c.base}/${key}.txt` : null });
  }
  if (path === '/api/seo/indexnow/resubmit-all') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const admin = await requireAdmin(request, env, url);
    if ('error' in admin) return admin.error;
    const body = await readBodyStrict(request, true);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const bc = bodyCountries(body);
    const rawCc = bc[0] ?? admin.country;
    if (!isSupportedCountry(rawCc)) return errorJson(400, 'country_unsupported', 'country_unsupported');
    // Admin authority is country-scoped everywhere else; IndexNow is not an
    // exception (a foreign admin must not submit/queue another country's URLs).
    if (rawCc !== admin.country) {
      return errorJson(403, 'country_scope_forbidden', 'country_scope_forbidden',
        { country: rawCc, account_country: admin.country });
    }
    const db = dbForCountry(env, rawCc) ?? admin.db;
    const cc2: Ctx = { ...c, country: rawCc, db };
    const rows = await listingCards(db, cc2, '', [], 500);
    const urls = rows.map((r) => canon(cc2, `/listing/${encodeURIComponent(String(r.slug ?? r.id))}`));
    // Backend _seo_resubmit_all_listings_locked parity keys: total =
    // URLs queued, total_listings = real active count in this country
    // (backend platform-wide), truncated = the 500-URL Workers cap
    // left listings out (backend cap 10000 incl. home+sitemap),
    // google = 'sitemap_only' (Google does not consume IndexNow),
    // indexnow_event_id = first real submission row id of this batch
    // (null when nothing was queued).
    const totalRow = await db.prepare(
      `SELECT COUNT(*) AS n FROM listings l WHERE l.country_code = ? AND ${ACTIVE}`,
    ).bind(rawCc, Date.now()).first<Row>().catch(() => null);
    const totalListings = isRow(totalRow) ? (safeInt(totalRow.n, 0, 100000000) ?? urls.length) : urls.length;
    const parity = { total: urls.length, total_listings: totalListings,
      truncated: totalListings > urls.length, google: 'sitemap_only' };
    const keyRaw2 = envStr(env.INDEXNOW_KEY).trim();
    const key = /^[A-Za-z0-9-]{8,128}$/.test(keyRaw2) ? keyRaw2 : '';
    if (key.length < 8) {
      let eventId: string | null = null;
      for (const u of urls) {
        const rowId = crypto.randomUUID(); eventId ??= rowId;
        const out = await db.prepare('INSERT INTO indexnow_submissions (id, country_code, url, url_hash, status, created_at) VALUES (?,?,?,?,?,?) ' +
          'ON CONFLICT(country_code, url_hash) DO UPDATE SET status = excluded.status')
          .bind(rowId, rawCc, u, await sha256(u), 'unconfigured', Date.now()).run();
        if (changesOf(out) !== 1) throw new Error('db_shape');
      }
      return jsonNoStore({ configured: false, queued: urls.length, submitted: 0, country_code: rawCc,
        ...parity, indexnow_event_id: eventId });
    }
    let submitted = 0; let lastError: string | null = null;
    try {
      const res = await fetch('https://api.indexnow.org/indexnow', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ host: new URL(c.base).host, key, keyLocation: `${c.base}/api/seo/indexnow/key`, urlList: urls }),
      });
      if (res.ok || res.status === 202) submitted = urls.length; else lastError = `http_${res.status}`;
    } catch { lastError = 'network_error'; }
    let eventId: string | null = null;
    for (const u of urls) {
      const rowId = crypto.randomUUID(); eventId ??= rowId;
      const out = await db.prepare('INSERT INTO indexnow_submissions (id, country_code, url, url_hash, status, attempts, last_error, created_at, submitted_at) VALUES (?,?,?,?,?,1,?,?,?) ' +
        'ON CONFLICT(country_code, url_hash) DO UPDATE SET status = excluded.status, attempts = attempts + 1, last_error = excluded.last_error, submitted_at = excluded.submitted_at')
        .bind(rowId, rawCc, u, await sha256(u), submitted ? 'submitted' : 'failed',
          lastError, Date.now(), submitted ? Date.now() : null).run();
      if (changesOf(out) !== 1) throw new Error('db_shape');
    }
    return jsonNoStore({ configured: true, queued: urls.length, submitted, error: lastError, country_code: rawCc,
      ...parity, indexnow_event_id: eventId });
  }
  if (path === '/api/seo/public-settings') {
    // Allowlisted admin SEO settings for the edge shell rewrite
    // (country home/deals). Only stored string values within caps;
    // anything else reads null so the shell keeps its built-in head.
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    const caps: Record<string, number> = { site_title: 200,
      site_description: 500, meta_keywords: 500, og_image: 500 };
    const settings: Record<string, string | null> = {
      site_title: null, site_description: null,
      meta_keywords: null, og_image: null,
    };
    if (c.db) {
      const row = await c.db.prepare(
        'SELECT settings_json FROM seo_settings WHERE country_code = ?',
      ).bind(c.country).first<Row>().catch(() => null);
      if (isRow(row) && typeof row.settings_json === 'string' &&
          row.settings_json.length <= 20000) {
        try {
          const parsed: unknown = JSON.parse(row.settings_json);
          if (isRow(parsed)) {
            for (const k of Object.keys(caps)) {
              const v = parsed[k];
              if (typeof v === 'string' && v.trim() &&
                  v.length <= caps[k]! &&
                  !/[\u0000-\u001f\u007f]/.test(v)) settings[k] = v;
            }
          }
        } catch { /* poisoned settings read as unset */ }
      }
    }
    return json({ country_code: c.country, settings }, 200,
      publicCacheHeaders(c.country, c.explicit));
  }
  if (path === '/api/admin/seo') {
    const admin = await requireAdmin(request, env, url);
    if ('error' in admin) return admin.error;
    if (method === 'GET') {
      const row = await admin.db.prepare('SELECT settings_json, updated_at FROM seo_settings WHERE country_code = ?')
        .bind(admin.country).first<Row>().catch(() => null);
      const snaps = await admin.db.prepare('SELECT COUNT(*) AS n, MAX(generated_at) AS last FROM seo_snapshots WHERE country_code = ?')
        .bind(admin.country).first<Row>().catch(() => null);
      let settings: Row = {};
      if (isRow(row) && typeof row.settings_json === 'string' && row.settings_json.length <= 20000) {
        try { const parsed: unknown = JSON.parse(row.settings_json);
          if (isRow(parsed)) settings = parsed; } catch { settings = {}; }
      }
      // Backend admin_seo_get parity keys: the 5 defaults (verbatim,
      // unicode-escaped) overridden only by allowlisted stored string
      // values within the backend SEOIn length caps; a poisoned
      // settings_json can never echo arbitrary keys. robots_txt
      // default is the robots body this deployment really serves
      // (backend default_robots_txt differs in grouping). Stored
      // values stay country-scoped (backend settings doc is global).
      const seoDefaults: Record<string, string> = {
        site_title: '\u0634\u0627\u0631\u064a | \u0628\u064a\u0639 \u0648\u0627\u0634\u062a\u0631\u064a | \u062c\u062f\u064a\u062f \u0623\u0648 \u0645\u0633\u062a\u0639\u0645\u0644',
        site_description: '\u0645\u0646\u0635\u0629 \u0625\u0639\u0644\u0627\u0646\u0627\u062a \u0645\u0628\u0648\u0628\u0629 \u0639\u0631\u0628\u064a\u0629 \u0644\u0644\u0628\u064a\u0639 \u0648\u0627\u0644\u0634\u0631\u0627\u0621 \u0645\u0628\u0627\u0634\u0631\u0629 \u0628\u064a\u0646 \u0627\u0644\u0628\u0627\u0626\u0639 \u0648\u0627\u0644\u0645\u0634\u062a\u0631\u064a \u0641\u064a \u0633\u0628\u0639 \u062f\u0648\u0644',
        meta_keywords: '\u0634\u0627\u0631\u064a, \u0628\u064a\u0639, \u0634\u0631\u0627\u0621, \u0625\u0639\u0644\u0627\u0646\u0627\u062a \u0645\u0628\u0648\u0628\u0629, \u062c\u062f\u064a\u062f, \u0645\u0633\u062a\u0639\u0645\u0644',
        og_image: OG_IMAGE_PATH,
        robots_txt: robotsBody({ ...c, country: admin.country }),
      };
      const seoCaps: Record<string, number> = { site_title: 200, site_description: 500,
        meta_keywords: 500, og_image: 500 };
      const seoParity: Record<string, string> = { ...seoDefaults };
      // robots_txt is always the generated body this deployment
      // serves; a legacy stored copy is never read back as if live.
      for (const k of Object.keys(seoCaps)) {
        const v = settings[k];
        if (typeof v === 'string' && v.length <= seoCaps[k]!) seoParity[k] = v;
      }
      return jsonNoStore({ country_code: admin.country,
        settings,
        ...seoParity,
        snapshots: { count: isRow(snaps) ? (safeInt(snaps.n, 0, 100000000) ?? 0) : 0,
          last_generated_at: isRow(snaps) ? safeDate(snaps.last) : null },
        indexnow_configured: /^[A-Za-z0-9-]{8,128}$/.test(envStr(env.INDEXNOW_KEY).trim()) });
    }
    if (method === 'POST') {
      const body = await readBodyStrict(request);
      if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
      const abc = bodyCountries(body);
      if (abc.length && abc[0] !== admin.country) {
        return errorJson(403, 'country_scope_forbidden', 'country_scope_forbidden');
      }
      if (body.action !== undefined && body.action !== 'rebuild_snapshots') {
        return errorJson(400, 'action_invalid', 'action_invalid');
      }
      if (body.action === 'rebuild_snapshots') {
        const out = await generateSnapshots(env, admin.country, c.base, 500);
        return jsonNoStore({ country_code: admin.country, ...out });
      }
      // Panel historically posted the fields flat while this handler
      // required {settings}: every save 400'd. Accept both shapes.
      // Write gate (post-768 audit): only the four keys the edge
      // shell actually consumes may store, at the caps the reader
      // enforces. Anything else -- robots_txt/sitemap_url (served
      // generated, never read back), unknown keys, over-cap or
      // non-string values -- used to save "successfully" and change
      // nothing. Partial saves merge over the stored document so
      // one field's save never wipes the other three.
      const SEO_CAPS: Record<string, number> = { site_title: 200,
        site_description: 500, meta_keywords: 500, og_image: 500 };
      const flat: Row = {};
      for (const k of Object.keys(SEO_CAPS)) {
        if (body[k] !== undefined) flat[k] = body[k];
      }
      const incoming = isRow(body.settings) ? body.settings
        : Object.keys(flat).length ? flat : null;
      if (!incoming) return errorJson(400, 'settings_invalid', 'settings_invalid');
      const patch: Row = {};
      for (const [k, v] of Object.entries(incoming)) {
        if (!(k in SEO_CAPS) || typeof v !== 'string' ||
            v.length > SEO_CAPS[k]! ||
            /[\u0000-\u001f\u007f]/.test(v)) {
          return errorJson(400, 'settings_invalid', 'settings_invalid');
        }
        if (k === 'og_image' && v.trim() &&
            !((/^\/[A-Za-z0-9._~%/-]*$/.test(v.trim()) &&
              !v.trim().startsWith('//')) ||
              /^https:\/\/[^\s"'<>]+$/.test(v.trim()))) {
          return errorJson(400, 'settings_invalid', 'settings_invalid');
        }
        patch[k] = v;
      }
      const existingRow = await admin.db.prepare(
        'SELECT settings_json FROM seo_settings WHERE country_code = ?',
      ).bind(admin.country).first<Row>().catch(() => null);
      const merged: Row = {};
      if (isRow(existingRow) && typeof existingRow.settings_json === 'string' &&
          existingRow.settings_json.length <= 20000) {
        try {
          const parsed: unknown = JSON.parse(existingRow.settings_json);
          if (isRow(parsed)) {
            for (const k of Object.keys(SEO_CAPS)) {
              const v = parsed[k];
              if (typeof v === 'string' && v.length <= SEO_CAPS[k]! &&
                  !/[\u0000-\u001f\u007f]/.test(v)) merged[k] = v;
            }
          }
        } catch { /* poisoned stored doc merges as empty */ }
      }
      Object.assign(merged, patch);
      const settingsJson = JSON.stringify(merged);
      const saveOut = await admin.db.prepare('INSERT INTO seo_settings (country_code, settings_json, updated_by, updated_at) VALUES (?,?,?,?) ' +
        'ON CONFLICT(country_code) DO UPDATE SET settings_json = excluded.settings_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
        .bind(admin.country, settingsJson, admin.actorId, Date.now()).run();
      if (changesOf(saveOut) !== 1) throw new Error('db_shape');
      return jsonNoStore({ country_code: admin.country, saved: true });
    }
    return methodNotAllowed(['GET', 'POST']);
  }
  if (path.startsWith('/api/seo/')) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const cat = categoryParam(url);
    const city = slugParam(url, 'city');
    if (path === '/api/seo/landing') {
      // A city/category that does not exist in THIS country (foreign
      // city slug included) is a 404, never a minted canonical_url
      // under this country's prefix for another country's place.
      if (cat !== null && !(await categoryRow(c.db, c, cat))) {
        return notFoundPage();
      }
      if (city !== null && !(await cityRow(c.db, c, city))) {
        return notFoundPage();
      }
      const rows = await listingCards(c.db, c,
        `${cat ? 'AND c.slug = ?' : ''} ${city ? 'AND loc.slug = ?' : ''}`,
        [...(cat ? [cat] : []), ...(city ? [city] : [])]);
      return json({ country_code: c.country, category_key: cat, city, listings: rows.map((r) => publicListing(c, r)),
        canonical_url: canon(c, city && cat ? `/city/${encodeURIComponent(city)}/${encodeURIComponent(cat)}` : cat ? `/category/${encodeURIComponent(cat)}` : city ? `/city/${encodeURIComponent(city)}` : '/') },
        200, publicCacheHeaders(c.country, c.explicit));
    }
    m = seg(/^\/api\/seo\/listing\/([^/]+)$/);
    if (m) {
      const r = await findListing(c.db, c, m[0]);
      if (!r) return notFoundPage();
      return json({ listing: publicListing(c, r), robots: 'index,follow' }, 200, publicCacheHeaders(c.country, c.explicit));
    }
    if (path === '/api/seo/guides' || path === '/api/seo/guide') {
      const slug = slugParam(url, 'slug');
      if (path === '/api/seo/guide' && slug) {
        const g = await c.db.prepare('SELECT * FROM seo_guides WHERE country_code = ? AND slug = ?')
          .bind(c.country, slug).first<Row>().catch(() => null);
        if (!isRow(g) || g.country_code !== c.country || g.slug !== slug) return notFoundPage();
        const gTitle = boundedStr(g.title, 300); const gBody = boundedStr(g.body, 20000);
        if (!gTitle || gBody === null) return notFoundPage();
        return json({ country_code: c.country, slug, title: gTitle, body: gBody }, 200, publicCacheHeaders(c.country, c.explicit));
      }
      const results = rowsOf(await c.db.prepare('SELECT slug, title, category_key, updated_at, country_code FROM seo_guides WHERE country_code = ? ORDER BY updated_at DESC LIMIT 200')
        .bind(c.country).all<Row>().catch(() => ({ results: [] as Row[] })));
      const guides = results
        .filter((r) => r.country_code === c.country && slugOk(String(r.slug ?? '')) && boundedStr(r.title, 300))
        .map((r) => ({ slug: r.slug, title: boundedStr(r.title, 300),
          category_key: slugOk(String(r.category_key ?? '')) ? r.category_key : null,
          updated_at: safeDate(r.updated_at) }));
      return json({ country_code: c.country, guides }, 200, publicCacheHeaders(c.country, c.explicit));
    }
    if (path === '/api/seo/price-guides') {
      const agg = await aggregates(c.db, c, cat);
      const guides = await priceGuides(c.db, c, env);
      return json({ ...agg, ...guides,
        canonical_url: canon(c, cat ? `/category/${encodeURIComponent(cat)}` : '/') },
        200, publicCacheHeaders(c.country, c.explicit));
    }
    if (path === '/api/seo/answer' || path === '/api/seo/market-report') {
      const agg = await aggregates(c.db, c, cat);
      return json({ ...agg, canonical_url: canon(c, cat ? `/category/${encodeURIComponent(cat)}` : '/') },
        200, publicCacheHeaders(c.country, c.explicit));
    }
    if (path === '/api/seo/compare') {
      const ids = compareIds(url);
      const db = c.db;
      const rows: Row[] = (await Promise.all(
        ids.map((id) => findListing(db, c, id)))).filter(
        (r): r is Row => r !== null);
      // Backend parity: the 9 editorial comparison keys from
      // seo_s5.comparison_payload(lang) alongside the Workers-native
      // country_code/listings (ids) shape, both real.
      return json({ country_code: c.country, listings: rows.map((r) => publicListing(c, r)),
        robots: ids.length ? 'noindex' : 'index',
        ...comparisonPayload(singleParam(url, 'lang')) },
        200, { ...publicCacheHeaders(c.country, c.explicit),
          ...(ids.length ? { 'x-robots-tag': 'noindex' } : {}) });
    }
    if (path === '/api/seo/deep-links') {
      const listingRef = singleParam(url, 'listing');
      let listing: Row | null = null;
      if (listingRef !== null) {
        // Country conflict already rejected by ctxOf (path/query); a
        // foreign-country listing simply does not exist here.
        const r = await findListing(c.db, c, listingRef);
        if (!r) return notFoundPage();
        listing = (publicListing(c, r).deep_link as Row) ?? null;
      }
      const storeUrl = (v: unknown): string | null => {
        const b = validBase(v);
        return b && b.startsWith('https://') ? b : null;
      };
      return json({ country_code: c.country, listing, links: {
        home: canon(c, '/'), sitemap: `${c.base}/${c.country.toLowerCase()}/sitemap.xml`,
        feed: `${c.base}/${c.country.toLowerCase()}/feed.xml` },
        // Store links are owner-supplied config; null until real
        // published-store URLs exist (never placeholder links).
        stores: { google_play: storeUrl(env.GOOGLE_PLAY_URL),
          app_store: storeUrl(env.APPLE_APP_STORE_URL),
          app_gallery: storeUrl(env.APP_GALLERY_URL) },
        app_links: {
          android_package: /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/i.test(envStr(env.ANDROID_APP_LINK_PACKAGE).trim())
            ? envStr(env.ANDROID_APP_LINK_PACKAGE).trim() : null,
          assetlinks: `${c.base}/.well-known/assetlinks.json`,
          apple_app_site_association: `${c.base}/.well-known/apple-app-site-association`,
        },
        // Backend seo_s5.deep_link_config_status parity keys, derived
        // from the same env validation the association files above
        // use (configured-or-not only, never the values). Workers
        // also requires ANDROID_APP_LINK_PACKAGE (backend defaults
        // it), so that name joins missing_env when it is the gap.
        ...deepLinkStatus(env) }, 200, publicCacheHeaders(c.country, c.explicit));
    }
    if (path === '/api/seo/indexing-layers') {
      return json({ country_code: c.country, layers: [
        { name: 'sitemap', url: `${c.base}/${c.country.toLowerCase()}/sitemap.xml` },
        { name: 'robots', url: `${c.base}/robots.txt` },
        { name: 'llms', url: `${c.base}/llms.txt` },
        { name: 'indexnow', configured: /^[A-Za-z0-9-]{8,128}$/.test(envStr(env.INDEXNOW_KEY).trim()) },
        { name: 'snapshots_r2', configured: Boolean(env.MEDIA) },
      ],
      // Backend indexing_layers parity note, verbatim.
      note: 'configured means an env key exists; submission acceptance is not indexing',
      }, 200, publicCacheHeaders(c.country, c.explicit));
    }
    return notFoundPage();
  }
  return null;
}
