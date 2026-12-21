// Phase 7 SEO/snapshots/cache (74 plan routes; 6 already owned by Phase 2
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
import { requireActor, isActor, readBody, resolveRequestCountry, publicCacheHeaders, dbNotConfigured } from './listings-routes.ts';
import { dbForCountry, isSupportedCountry, SUPPORTED_COUNTRIES, normalizeArabic } from './logic.mjs';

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
  'GET /api/sitemaps/static.xml', 'GET /api/static-pages/{slug}', 'GET /category/{key}',
  'GET /city/{slug}', 'GET /city/{slug}/jobs/{sector}', 'GET /city/{slug}/market/{cat}/{make}/{model}',
  'GET /city/{slug}/model/{cat}/{make}/{model}', 'GET /city/{slug}/{cat}', 'GET /compare',
  'GET /docs/api', 'GET /feed.atom', 'GET /feed.xml', 'GET /guides', 'GET /guides/{slug}',
  'GET /jobs/{sector}', 'GET /listing/{ref}', 'GET /llms-full.txt', 'GET /llms.txt',
  'GET /market/city/{slug}/{cat}', 'GET /market/{cat}/{make}/{model}', 'GET /model/{cat}/{make}/{model}',
  'GET /openapi.json', 'GET /robots.txt', 'GET /sitemap.xml', 'GET /sitemaps/landings/{page}.xml',
  'GET /sitemaps/listings-index/{shard}.xml', 'GET /sitemaps/listings/{page}.xml', 'GET /sitemaps/static.xml',
] as const;

const esc = (v: unknown): string => String(v ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
const dec = (s: string): string | null => { try { return decodeURIComponent(s); } catch { return null; } };
const slugOk = (s: string): boolean => /^[a-z0-9][a-z0-9\-_]{0,119}$/i.test(s);
function site(env: Env, url: URL): string {
  const raw = (env.PUBLIC_SITE_URL ?? '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s/]+/.test(raw) ? raw : url.origin;
}
function priceText(r: Row): string {
  if (r.price_type === 'free') return 'مجاني';
  if (r.price_minor === null || r.price_minor === undefined) return 'السعر عند التواصل';
  const major = Number(r.price_minor) / 100;
  return `${major.toLocaleString('ar-EG')} ${String(r.currency_code ?? '')}`.trim();
}
async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
interface Ctx { country: string; explicit: boolean; db: D1Database | null; base: string; lang: string }
function ctxOf(request: Request, env: Env, url: URL, pathCountry: string | null): Ctx | { error: Response } {
  let country: string; let explicit: boolean;
  if (pathCountry) {
    const q = url.searchParams.get('country') ?? url.searchParams.get('country_code');
    if (q && q.trim().toUpperCase() !== pathCountry) {
      return { error: errorJson(400, 'country_conflict', 'country_conflict') };
    }
    country = pathCountry; explicit = true;
  } else {
    const r = resolveRequestCountry(request, url, env);
    if ('error' in r) return r;
    country = r.country; explicit = r.explicit;
  }
  const langRaw = (url.searchParams.get('lang') ?? 'ar').toLowerCase();
  return { country, explicit, db: dbForCountry(env, country) ?? null, base: site(env, url), lang: langRaw === 'en' ? 'en' : 'ar' };
}
const isCtx = (v: Ctx | { error: Response }): v is Ctx => !('error' in v);
const canon = (c: Ctx, path: string): string => `${c.base}/${c.country.toLowerCase()}${path}`;
function cacheHead(c: Ctx, etag: string): Record<string, string> {
  return { ...publicCacheHeaders(c.country, c.explicit), etag: `"${etag}"`, vary: 'Accept-Language' };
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
async function textResponse(request: Request, c: Ctx, body: string, type: string): Promise<Response> {
  const etag = await sha256(body);
  const inm = request.headers.get('if-none-match');
  if (inm && inm.replace(/"/g, '').trim() === etag) {
    return new Response(null, { status: 304, headers: cacheHead(c, etag) });
  }
  return new Response(request.method === 'HEAD' ? null : body, {
    headers: { 'content-type': type, ...cacheHead(c, etag) },
  });
}
function page(c: Ctx, title: string, desc: string, path: string, inner: string, jsonLd?: unknown): string {
  const url = canon(c, path);
  const dir = c.lang === 'ar' ? 'rtl' : 'ltr';
  return `<!doctype html><html lang="${c.lang}" dir="${dir}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>` +
    `<meta name="description" content="${esc(desc.slice(0, 300))}">` +
    `<link rel="canonical" href="${esc(url)}">` +
    `<link rel="alternate" hreflang="${c.lang}-${c.country}" href="${esc(url)}">` +
    `<link rel="alternate" hreflang="x-default" href="${esc(url)}">` +
    `<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc.slice(0, 300))}">` +
    `<meta property="og:url" content="${esc(url)}"><meta property="og:type" content="website">` +
    (jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>` : '') +
    `</head><body><main>${inner}</main></body></html>`;
}
const LISTING_SQL =
  'SELECT l.*, c.slug AS category_slug, c.name_ar AS category_name, loc.slug AS city_slug, loc.name_ar AS city_name ' +
  'FROM listings l JOIN categories c ON c.id = l.category_id AND c.country_code = l.country_code ' +
  'JOIN locations loc ON loc.id = l.city_id AND loc.country_code = l.country_code ';
const ACTIVE = "l.status = 'active' AND l.deleted_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > ?)";
async function listingCards(db: D1Database, c: Ctx, where: string, binds: unknown[], limit = 50): Promise<Row[]> {
  const { results } = await db.prepare(
    `${LISTING_SQL} WHERE l.country_code = ? AND ${ACTIVE} ${where} ORDER BY l.sort_at DESC, l.id DESC LIMIT ?`,
  ).bind(c.country, Date.now(), ...binds, limit).all<Row>();
  return results.filter((r) => r.country_code === c.country);
}
function cardsHtml(c: Ctx, rows: Row[]): string {
  if (!rows.length) return '<p>لا توجد إعلانات حاليًا.</p>';
  return '<ul>' + rows.map((r) =>
    `<li><a href="${esc(canon(c, `/listing/${encodeURIComponent(String(r.slug ?? r.id))}`))}">${esc(r.title)}</a> ` +
    `<span class="price">${esc(priceText(r))}</span> <span>${esc(r.city_name ?? '')}</span></li>`).join('') + '</ul>';
}
function publicListing(c: Ctx, r: Row): Row {
  return {
    id: r.id, slug: r.slug, title: r.title, description: r.description, country_code: r.country_code,
    category_slug: r.category_slug, city_slug: r.city_slug, price_minor: r.price_minor,
    currency_code: r.currency_code, price_text: priceText(r), condition: r.condition,
    view_count: r.view_count, published_at: r.published_at, updated_at: r.updated_at,
    canonical_url: canon(c, `/listing/${encodeURIComponent(String(r.slug ?? r.id))}`),
  };
}
async function findListing(db: D1Database, c: Ctx, ref: string): Promise<Row | null> {
  const row = await db.prepare(`${LISTING_SQL} WHERE l.country_code = ? AND ${ACTIVE} AND (l.id = ? OR l.slug = ?) LIMIT 1`)
    .bind(c.country, Date.now(), ref, ref).first<Row>();
  return row && row.country_code === c.country ? row : null;
}
async function categoryRow(db: D1Database, c: Ctx, key: string): Promise<Row | null> {
  const row = await db.prepare('SELECT * FROM categories WHERE country_code = ? AND slug = ? AND is_active = 1')
    .bind(c.country, key).first<Row>();
  return row && row.country_code === c.country ? row : null;
}
async function cityRow(db: D1Database, c: Ctx, slug: string): Promise<Row | null> {
  const row = await db.prepare('SELECT * FROM locations WHERE country_code = ? AND slug = ? AND is_active = 1')
    .bind(c.country, slug).first<Row>();
  return row && row.country_code === c.country ? row : null;
}
const notFoundPage = (): Response => errorJson(404, 'not_found', 'not_found');

const xmlEsc = esc;
function urlset(urls: Array<{ loc: string; lastmod?: number | null }>): string {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    urls.map((u) => `<url><loc>${xmlEsc(u.loc)}</loc>` +
      (u.lastmod ? `<lastmod>${new Date(Number(u.lastmod)).toISOString()}</lastmod>` : '') + '</url>').join('') +
    '</urlset>';
}
const PAGE_SIZE = 1000;
async function sitemapIndex(request: Request, c: Ctx): Promise<Response> {
  if (!c.db) return dbNotConfigured();
  const n = await c.db.prepare(`SELECT COUNT(*) AS n FROM listings l WHERE l.country_code = ? AND ${ACTIVE}`)
    .bind(c.country, Date.now()).first<Row>();
  const pages = Math.max(1, Math.ceil(Number(n?.n ?? 0) / PAGE_SIZE));
  const cc = c.country.toLowerCase();
  const maps = [`${c.base}/${cc}/sitemaps/static.xml`, `${c.base}/${cc}/sitemaps/landings/1.xml`];
  for (let i = 1; i <= pages; i += 1) maps.push(`${c.base}/${cc}/sitemaps/listings/${i}.xml`);
  const body = '<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    maps.map((m) => `<sitemap><loc>${xmlEsc(m)}</loc></sitemap>`).join('') + '</sitemapindex>';
  return textResponse(request, c, body, 'application/xml; charset=utf-8');
}
async function sitemapPart(request: Request, c: Ctx, kind: string, pageRaw: string): Promise<Response> {
  if (!c.db) return dbNotConfigured();
  const pageNo = Number(pageRaw);
  if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > 100000) return notFoundPage();
  if (kind === 'static') {
    const cats = await c.db.prepare('SELECT slug, updated_at FROM categories WHERE country_code = ? AND is_active = 1 ORDER BY sort_order LIMIT 5000')
      .bind(c.country).all<Row>();
    const cities = await c.db.prepare("SELECT slug, updated_at FROM locations WHERE country_code = ? AND is_active = 1 AND level IN ('city','adm2') ORDER BY sort_order LIMIT 5000")
      .bind(c.country).all<Row>();
    const guides = await c.db.prepare('SELECT slug, updated_at FROM seo_guides WHERE country_code = ? LIMIT 1000')
      .bind(c.country).all<Row>().catch(() => ({ results: [] as Row[] }));
    const urls = [
      { loc: canon(c, '/'), lastmod: null },
      ...cats.results.map((r) => ({ loc: canon(c, `/category/${encodeURIComponent(String(r.slug))}`), lastmod: r.updated_at as number })),
      ...cities.results.map((r) => ({ loc: canon(c, `/city/${encodeURIComponent(String(r.slug))}`), lastmod: r.updated_at as number })),
      ...guides.results.map((r) => ({ loc: canon(c, `/guides/${encodeURIComponent(String(r.slug))}`), lastmod: r.updated_at as number })),
    ];
    return textResponse(request, c, urlset(urls), 'application/xml; charset=utf-8');
  }
  if (kind === 'landings') {
    const min = Math.max(1, Number.parseInt('1', 10) || 1);
    const { results } = await c.db.prepare(
      'SELECT loc.slug AS city_slug, c.slug AS category_slug, COUNT(*) AS n, MAX(l.updated_at) AS lastmod ' +
      'FROM listings l JOIN categories c ON c.id = l.category_id AND c.country_code = l.country_code ' +
      'JOIN locations loc ON loc.id = l.city_id AND loc.country_code = l.country_code ' +
      `WHERE l.country_code = ? AND ${ACTIVE} GROUP BY loc.slug, c.slug HAVING COUNT(*) >= ? ` +
      'ORDER BY n DESC LIMIT ? OFFSET ?',
    ).bind(c.country, Date.now(), min, PAGE_SIZE, (pageNo - 1) * PAGE_SIZE).all<Row>();
    return textResponse(request, c, urlset(results.map((r) => ({
      loc: canon(c, `/city/${encodeURIComponent(String(r.city_slug))}/${encodeURIComponent(String(r.category_slug))}`),
      lastmod: r.lastmod as number,
    }))), 'application/xml; charset=utf-8');
  }
  const { results } = await c.db.prepare(
    `SELECT id, slug, updated_at FROM listings l WHERE l.country_code = ? AND ${ACTIVE} ORDER BY l.sort_at DESC, l.id DESC LIMIT ? OFFSET ?`,
  ).bind(c.country, Date.now(), PAGE_SIZE, (pageNo - 1) * PAGE_SIZE).all<Row>();
  return textResponse(request, c, urlset(results.map((r) => ({
    loc: canon(c, `/listing/${encodeURIComponent(String(r.slug ?? r.id))}`), lastmod: r.updated_at as number,
  }))), 'application/xml; charset=utf-8');
}
function robotsBody(c: Ctx): string {
  const lines = [
    'User-agent: *', 'Allow: /',
    'Disallow: /api/admin/', 'Disallow: /api/auth/', 'Disallow: /api/users/me',
    'Disallow: /*?*country=', '',
    '# AI search/retrieval allowed; training on listings disallowed by policy',
    'User-agent: GPTBot', 'Disallow: /listing/', '',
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
    const when = new Date(Number(r.published_at ?? r.updated_at ?? Date.now())).toISOString();
    return atom
      ? `<entry><title>${xmlEsc(r.title)}</title><link href="${xmlEsc(link)}"/><id>${xmlEsc(link)}</id><updated>${when}</updated><summary>${xmlEsc(`${priceText(r)} — ${String(r.description ?? '').slice(0, 200)}`)}</summary></entry>`
      : `<item><title>${xmlEsc(r.title)}</title><link>${xmlEsc(link)}</link><guid>${xmlEsc(link)}</guid><pubDate>${new Date(when).toUTCString()}</pubDate><description>${xmlEsc(`${priceText(r)} — ${String(r.description ?? '').slice(0, 200)}`)}</description></item>`;
  }).join('');
  const body = atom
    ? `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Alhrajplus ${c.country}</title><link href="${xmlEsc(canon(c, '/'))}"/><id>${xmlEsc(canon(c, '/'))}</id><updated>${new Date().toISOString()}</updated>${items}</feed>`
    : `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Alhrajplus ${c.country}</title><link>${xmlEsc(canon(c, '/'))}</link><description>Latest listings ${c.country}</description>${items}</channel></rss>`;
  return textResponse(request, c, body, 'application/xml; charset=utf-8');
}
function llmsBody(c: Ctx, full: boolean): string {
  const lines = [
    '# Alhrajplus', '',
    '> Direct classifieds for SA/AE/KW/QA/BH/OM/EG. Total country isolation: every URL is scoped to one country.',
    '> No payments, escrow, shipping or guarantee; buyers and sellers deal directly.', '',
    '## Countries',
    ...SUPPORTED_COUNTRIES.map((cc) => `- [${cc}](${c.base}/${cc.toLowerCase()}/): listings, categories, cities`),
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
function openApi(c: Ctx): Row {
  return {
    openapi: '3.1.0',
    info: { title: 'Alhrajplus public API', version: '1.0.0', description: 'Country-isolated classifieds. country param required for public caching.' },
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

async function htmlListing(request: Request, c: Ctx, ref: string): Promise<Response> {
  if (!c.db) return dbNotConfigured();
  const r = await findListing(c.db, c, ref);
  if (!r) return notFoundPage();
  const path = `/listing/${encodeURIComponent(String(r.slug ?? r.id))}`;
  const inner = `<h1>${esc(r.title)}</h1><p class="price">${esc(priceText(r))}</p>` +
    `<p>${esc(r.description)}</p><p>${esc(r.category_name ?? '')} — ${esc(r.city_name ?? '')}</p>`;
  const ld = { '@context': 'https://schema.org', '@type': 'Product', name: r.title, description: r.description,
    offers: r.price_minor !== null && r.price_minor !== undefined
      ? { '@type': 'Offer', priceCurrency: r.currency_code, price: Number(r.price_minor) / 100, availability: 'https://schema.org/InStock' }
      : undefined };
  return htmlResponse(request, c, page(c, String(r.title), String(r.description ?? ''), path, inner, ld));
}
async function htmlListingList(request: Request, c: Ctx, title: string, path: string,
  where: string, binds: unknown[]): Promise<Response> {
  if (!c.db) return dbNotConfigured();
  const rows = await listingCards(c.db, c, where, binds);
  const inner = `<h1>${esc(title)}</h1>${cardsHtml(c, rows)}`;
  return htmlResponse(request, c, page(c, title, title, path, inner,
    { '@context': 'https://schema.org', '@type': 'ItemList', numberOfItems: rows.length }));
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
  const n = Number(row?.n ?? 0);
  return { country_code: c.country, category_key: categoryKey, listings: n, sellers: Number(row?.sellers ?? 0),
    avg_price_minor: n && row?.avg_minor !== null ? Math.round(Number(row?.avg_minor)) : null,
    min_price_minor: row?.min_minor ?? null, max_price_minor: row?.max_minor ?? null,
    sample_sufficient: n >= 5 };
}
async function searchListings(db: D1Database, c: Ctx, q: string, limit: number): Promise<Row[]> {
  const norm = normalizeArabic(q).trim();
  if (!norm) return listingCards(db, c, '', [], limit);
  const terms = norm.split(/\s+/).filter(Boolean).slice(0, 6)
    .map((t) => `"${t.replace(/"/g, '')}"*`).join(' ');
  try {
    const { results } = await db.prepare(
      `${LISTING_SQL} JOIN listings_fts f ON f.listing_id = l.id AND f.country_code = l.country_code ` +
      `WHERE l.country_code = ? AND ${ACTIVE} AND listings_fts MATCH ? ORDER BY rank LIMIT ?`,
    ).bind(c.country, Date.now(), terms, limit).all<Row>();
    return results.filter((r) => r.country_code === c.country);
  } catch {
    return listingCards(db, c, 'AND (l.title_norm LIKE ? OR l.desc_norm LIKE ?)', [`%${norm}%`, `%${norm}%`], limit);
  }
}
async function requireAdmin(request: Request, env: Env, url: URL): Promise<{ db: D1Database; country: string; actorId: string } | { error: Response }> {
  const actor = await requireActor(request, env, 'admin', url.pathname);
  if (!isActor(actor)) return actor;
  if (actor.user.role !== 'admin') return { error: errorJson(403, 'admin_required', 'admin_required') };
  return { db: actor.db, country: actor.user.country_code, actorId: actor.user.id };
}

export async function generateSnapshots(env: Env, country: string, base: string, limit = 500): Promise<{ generated: number; configured: boolean }> {
  const db = dbForCountry(env, country);
  if (!db || !env.MEDIA) return { generated: 0, configured: false };
  const c: Ctx = { country, explicit: true, db, base, lang: 'ar' };
  const rows = await listingCards(db, c, '', [], Math.min(limit, 500));
  let generated = 0;
  for (const r of rows) {
    const path = `/listing/${encodeURIComponent(String(r.slug ?? r.id))}`;
    const body = page(c, String(r.title), String(r.description ?? ''), path,
      `<h1>${esc(r.title)}</h1><p class="price">${esc(priceText(r))}</p><p>${esc(r.description)}</p>`);
    const key = `snapshots/${country.toLowerCase()}${path}.html`;
    const etag = await sha256(body);
    await env.MEDIA.put(key, body, { httpMetadata: { contentType: 'text/html; charset=utf-8', cacheControl: 'public, max-age=300, stale-while-revalidate=3600' } });
    await db.prepare('INSERT INTO seo_snapshots (country_code, path, r2_key, etag, bytes, generated_at) VALUES (?,?,?,?,?,?) ' +
      'ON CONFLICT(country_code, path) DO UPDATE SET r2_key = excluded.r2_key, etag = excluded.etag, bytes = excluded.bytes, generated_at = excluded.generated_at')
      .bind(country, path, key, etag, new TextEncoder().encode(body).length, Date.now()).run();
    generated += 1;
  }
  return { generated, configured: true };
}
export interface Phase7CronSummary {
  configured: boolean;
  countries: Record<string, { generated: number; configured: boolean; error?: string }>;
}
export async function runPhase7Cron(env: Env): Promise<Phase7CronSummary> {
  const base = (env.PUBLIC_SITE_URL ?? '').trim().replace(/\/+$/, '');
  const summary: Phase7CronSummary = { configured: /^https?:\/\//.test(base), countries: {} };
  if (!summary.configured) return summary; // no public origin yet: honest no-op
  for (const cc of SUPPORTED_COUNTRIES) {
    try {
      summary.countries[cc] = await generateSnapshots(env, cc, base, 200);
    } catch (err) {
      // Per-country isolation of failures, but never silent.
      const error = String((err as Error)?.message ?? err);
      summary.countries[cc] = { generated: 0, configured: true, error };
      console.error(JSON.stringify({ event: 'cron.phase7_country_failed', country: cc, error }));
    }
  }
  return summary;
}

export async function handlePhase7Route(request: Request, env: Env, url: URL): Promise<Response | null> {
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
    /^\/(api\/)?sitemaps\//.test(path) ||
    /^\/(listing|category|city|compare|guides|jobs|market|model|docs)(\/|$)/.test(path);
  if (!mine) return null;
  const c = ctxOf(request, env, url, pathCountry);
  if (!isCtx(c)) return c.error;
  const seg = (re: RegExp): [string, string, string, string] | null => {
    const m = path.match(re);
    if (!m) return null;
    const out: string[] = [];
    for (const g of m.slice(1)) { const d = dec(g); if (d === null) return null; out.push(d); }
    while (out.length < 4) out.push('');
    return out as [string, string, string, string];
  };

  // ---- well-known / agent / docs ----
  if (path === '/.well-known/agent-skills/index.json') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return json({ skills: [{ name: 'public-listing-search', url: `${c.base}/.well-known/agent-skills/public-listing-search/SKILL.md` }] },
      200, publicCacheHeaders(c.country, c.explicit));
  }
  if (path === '/.well-known/agent-skills/public-listing-search/SKILL.md' || path === '/agent/home.md') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return textResponse(request, c, llmsBody(c, true), 'text/markdown; charset=utf-8');
  }
  if (path === '/.well-known/apple-app-site-association') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    const ids = (env.IOS_UNIVERSAL_LINK_APP_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    return json({ applinks: { apps: [], details: ids.map((appID) => ({ appID, paths: ['/listing/*', '/*/listing/*'] })) },
      configured: ids.length > 0 }, 200, publicCacheHeaders(c.country, c.explicit));
  }
  if (path === '/.well-known/assetlinks.json') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    const pkg = (env.ANDROID_APP_LINK_PACKAGE ?? '').trim();
    const fps = (env.ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    return json(pkg && fps.length ? [{ relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: pkg, sha256_cert_fingerprints: fps } }] : [],
      200, publicCacheHeaders(c.country, c.explicit));
  }
  if (path === '/.well-known/did.json') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return json({ '@context': ['https://www.w3.org/ns/did/v1'], id: `did:web:${new URL(c.base).host}` },
      200, publicCacheHeaders(c.country, c.explicit));
  }
  if (path === '/.well-known/mcp/server-card.json') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return json({ name: 'alhrajplus', version: '1.0.0', endpoint: `${c.base}/api/mcp`,
      tools: ['search_listings'], countries: [...SUPPORTED_COUNTRIES] }, 200, publicCacheHeaders(c.country, c.explicit));
  }
  if (path === '/.well-known/public-openapi.json' || path === '/openapi.json') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return json(openApi(c), 200, publicCacheHeaders(c.country, c.explicit));
  }
  if (path === '/docs/api') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return htmlResponse(request, c, page(c, 'API', 'Alhrajplus public API', '/docs/api',
      `<h1>API</h1><p><a href="${esc(c.base)}/openapi.json">OpenAPI</a></p>`));
  }
  if (path === '/api/mcp') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const body = await readBody(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const id = body.id ?? null;
    if (body.method === 'tools/list') {
      return jsonNoStore({ jsonrpc: '2.0', id, result: { tools: [{ name: 'search_listings',
        description: 'Search active listings in exactly one country',
        inputSchema: { type: 'object', properties: { country: { type: 'string' }, q: { type: 'string' } }, required: ['country'] } }] } });
    }
    if (body.method === 'tools/call') {
      const params = (body.params ?? {}) as Row;
      const args = (params.arguments ?? {}) as Row;
      const cc = typeof args.country === 'string' ? args.country.trim().toUpperCase() : '';
      if (params.name !== 'search_listings') return jsonNoStore({ jsonrpc: '2.0', id, error: { code: -32602, message: 'unknown_tool' } });
      if (!isSupportedCountry(cc)) return jsonNoStore({ jsonrpc: '2.0', id, error: { code: -32602, message: 'country_unsupported' } });
      const db = dbForCountry(env, cc);
      if (!db) return dbNotConfigured();
      const rows = await searchListings(db, { ...c, country: cc, db }, typeof args.q === 'string' ? args.q : '', 20);
      return jsonNoStore({ jsonrpc: '2.0', id, result: { listings: rows.map((r) => publicListing({ ...c, country: cc }, r)) } });
    }
    return jsonNoStore({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method_not_found' } });
  }

  // ---- robots / sitemaps / feeds / llms ----
  if (/^\/(api\/)?robots\.txt$/.test(path)) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return textResponse(request, c, robotsBody(c), 'text/plain; charset=utf-8');
  }
  if (/^\/(api\/)?sitemap\.xml$/.test(path)) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return sitemapIndex(request, c);
  }
  let m = seg(/^\/(?:api\/)?sitemaps\/(static)\.xml$/);
  if (m) { if (!get) return methodNotAllowed(['GET', 'HEAD']); return sitemapPart(request, c, 'static', '1'); }
  m = seg(/^\/(?:api\/)?sitemaps\/(listings|landings|listings-index)\/(\d+)\.xml$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return sitemapPart(request, c, m[0] === 'landings' ? 'landings' : 'listings', m[1]);
  }
  if (/^\/(api\/)?feed\.(xml|atom)$/.test(path)) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return feed(request, c, path.endsWith('.atom'));
  }
  if (/^\/llms(-full)?\.txt$/.test(path)) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return textResponse(request, c, llmsBody(c, path.includes('full')), 'text/plain; charset=utf-8');
  }

  // ---- HTML pages ----
  m = seg(/^\/listing\/([^/]+)$/);
  if (m) { if (!get) return methodNotAllowed(['GET', 'HEAD']); return htmlListing(request, c, m[0]); }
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
    const city = await cityRow(c.db, c, m[0]);
    if (!city) return notFoundPage();
    return htmlListingList(request, c, `وظائف ${String(city.name_ar)}`, path,
      "AND loc.slug = ? AND c.slug LIKE '%job%'", [m[0]]);
  }
  m = seg(/^\/city\/([^/]+)\/(?:market|model)\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const city = await cityRow(c.db, c, m[0]);
    if (!city || !slugOk(m[2]) || !slugOk(m[3])) return notFoundPage();
    return htmlListingList(request, c, `${m[2]} ${m[3]} — ${String(city.name_ar)}`, path,
      'AND loc.slug = ? AND c.slug = ? AND (l.title_norm LIKE ? OR l.desc_norm LIKE ?)',
      [m[0], m[1], `%${normalizeArabic(m[3])}%`, `%${normalizeArabic(m[3])}%`]);
  }
  m = seg(/^\/city\/([^/]+)\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const city = await cityRow(c.db, c, m[0]);
    const cat = await categoryRow(c.db, c, m[1]);
    if (!city || !cat) return notFoundPage();
    return htmlListingList(request, c, `${String(cat.name_ar)} — ${String(city.name_ar)}`, path,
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
  m = seg(/^\/(?:market|model)\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!slugOk(m[1]) || !slugOk(m[2])) return notFoundPage();
    return htmlListingList(request, c, `${m[1]} ${m[2]}`, path,
      'AND c.slug = ? AND (l.title_norm LIKE ? OR l.desc_norm LIKE ?)',
      [m[0], `%${normalizeArabic(m[2])}%`, `%${normalizeArabic(m[2])}%`]);
  }
  m = seg(/^\/market\/city\/([^/]+)\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const city = await cityRow(c.db, c, m[0]);
    if (!city) return notFoundPage();
    return htmlListingList(request, c, `${m[1]} — ${String(city.name_ar)}`, path,
      'AND loc.slug = ? AND c.slug = ?', [m[0], m[1]]);
  }
  m = seg(/^\/jobs\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    return htmlListingList(request, c, `وظائف ${m[0]}`, path, "AND c.slug LIKE '%job%'", []);
  }
  if (path === '/compare') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const ids = (url.searchParams.get('ids') ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 4);
    const rows: Row[] = [];
    for (const id of ids) { const r = await findListing(c.db, c, id); if (r) rows.push(r); }
    const inner = `<h1>مقارنة</h1>${rows.length ? cardsHtml(c, rows) : '<p>اختر إعلانات للمقارنة.</p>'}`;
    return htmlResponse(request, c, page(c, 'مقارنة', 'مقارنة إعلانات', '/compare', inner));
  }
  if (path === '/guides') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const { results } = await c.db.prepare('SELECT slug, title FROM seo_guides WHERE country_code = ? ORDER BY updated_at DESC LIMIT 200')
      .bind(c.country).all<Row>().catch(() => ({ results: [] as Row[] }));
    const inner = '<h1>أدلة</h1><ul>' + results.map((r) =>
      `<li><a href="${esc(canon(c, `/guides/${encodeURIComponent(String(r.slug))}`))}">${esc(r.title)}</a></li>`).join('') + '</ul>';
    return htmlResponse(request, c, page(c, 'أدلة', 'أدلة الشراء والبيع', '/guides', inner));
  }
  m = seg(/^\/guides\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const g = await c.db.prepare('SELECT * FROM seo_guides WHERE country_code = ? AND slug = ?')
      .bind(c.country, m[0]).first<Row>().catch(() => null);
    if (!g) return notFoundPage();
    return htmlResponse(request, c, page(c, String(g.title), String(g.body).slice(0, 300),
      `/guides/${encodeURIComponent(m[0])}`, `<h1>${esc(g.title)}</h1><article>${esc(g.body)}</article>`));
  }
  m = seg(/^\/answer\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const agg = await aggregates(c.db, c, m[2]);
    const inner = `<h1>${esc(m[1])}</h1><p>إعلانات نشطة: ${esc(agg.listings)}، بائعون: ${esc(agg.sellers)}` +
      (agg.avg_price_minor !== null ? `، متوسط السعر: ${esc(Number(agg.avg_price_minor) / 100)}` : '') + '</p>';
    return htmlResponse(request, c, page(c, m[1], 'إجابة من بيانات السوق الفعلية', path, inner));
  }

  // ---- JSON API ----
  if (path === '/api/agent/search' || path === '/api/discovery/listings') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit') ?? 20) || 20));
    const rows = await searchListings(c.db, c, url.searchParams.get('q') ?? '', limit);
    return json({ country_code: c.country, listings: rows.map((r) => publicListing(c, r)) },
      200, publicCacheHeaders(c.country, c.explicit));
  }
  if (path === '/api/listings/discovery-preview') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (!c.db) return dbNotConfigured();
    const body = await readBody(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const rows = await searchListings(c.db, c, typeof body.q === 'string' ? body.q : '', 10);
    return jsonNoStore({ country_code: c.country, listings: rows.map((r) => publicListing(c, r)) });
  }
  m = seg(/^\/api\/listings\/([^/]+)\/discovery-profile$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const r = await findListing(c.db, c, m[0]);
    if (!r) return notFoundPage();
    return json({ listing: publicListing(c, r) }, 200, publicCacheHeaders(c.country, c.explicit));
  }
  m = seg(/^\/api\/shares\/([^/]+)\/open$/);
  if (m) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (!c.db) return dbNotConfigured();
    const share = await c.db.prepare('SELECT * FROM listing_shares WHERE id = ? AND country_code = ?')
      .bind(m[0], c.country).first<Row>().catch(() => null);
    if (!share) return notFoundPage();
    // Deduped counted open per visitor (0023): refresh loops cannot inflate
    // counts or grow the table unboundedly. Hash only, never a raw IP.
    const shareId = m[0];
    const ip = request.headers.get('cf-connecting-ip')?.trim();
    const visitorHash = ip ? await sha256(`share-open:${env.SESSION_SIGNING_KEY ?? ''}:${ip}`) : null;
    await c.db.prepare(
      'INSERT INTO share_opens (id, country_code, share_id, opened_at, visitor_hash) VALUES (?,?,?,?,?) ' +
      'ON CONFLICT(country_code, share_id, visitor_hash) WHERE visitor_hash IS NOT NULL DO NOTHING',
    ).bind(crypto.randomUUID(), c.country, shareId, Date.now(), visitorHash).run()
      .catch(async () => {
        // Pre-0023 deploy: fall back to the original insert shape.
        await c.db!.prepare('INSERT INTO share_opens (id, country_code, share_id, opened_at) VALUES (?,?,?,?)')
          .bind(crypto.randomUUID(), c.country, shareId, Date.now()).run();
      });
    const r = await findListing(c.db, c, String(share.listing_id));
    return jsonNoStore({ opened: true, listing: r ? publicListing(c, r) : null });
  }
  m = seg(/^\/api\/static-pages\/([^/]+)$/);
  if (m) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const p = await c.db.prepare('SELECT * FROM seo_static_pages WHERE country_code = ? AND slug = ?')
      .bind(c.country, m[0]).first<Row>().catch(() => null);
    if (!p) return notFoundPage();
    return json({ country_code: c.country, slug: p.slug, title: p.title, body: p.body, updated_at: p.updated_at },
      200, publicCacheHeaders(c.country, c.explicit));
  }
  if (path.startsWith('/api/market/')) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const cat = url.searchParams.get('category') ?? url.searchParams.get('category_key');
    if (path === '/api/market/heat' || path === '/api/market/heat/top') {
      const { results } = await c.db.prepare(
        'SELECT c.slug AS category_key, COUNT(*) AS listings, SUM(l.view_count) AS views FROM listings l ' +
        'JOIN categories c ON c.id = l.category_id AND c.country_code = l.country_code ' +
        `WHERE l.country_code = ? AND ${ACTIVE} GROUP BY c.slug ORDER BY listings DESC LIMIT 20`,
      ).bind(c.country, Date.now()).all<Row>();
      return json({ country_code: c.country, heat: results }, 200, publicCacheHeaders(c.country, c.explicit));
    }
    if (path === '/api/market/price-trend') {
      const since = Date.now() - 90 * 86_400_000;
      const { results } = await c.db.prepare(
        'SELECT CAST(l.created_at / 604800000 AS INTEGER) AS week, COUNT(*) AS listings, AVG(l.price_minor) AS avg_minor ' +
        'FROM listings l JOIN categories c ON c.id = l.category_id AND c.country_code = l.country_code ' +
        `WHERE l.country_code = ? AND ${ACTIVE} AND l.price_minor IS NOT NULL AND l.created_at >= ? ` +
        (cat ? 'AND c.slug = ? ' : '') + 'GROUP BY week ORDER BY week',
      ).bind(c.country, Date.now(), since, ...(cat ? [cat] : [])).all<Row>();
      return json({ country_code: c.country, category_key: cat, trend: results }, 200, publicCacheHeaders(c.country, c.explicit));
    }
    if (path === '/api/market/season') {
      const agg = await aggregates(c.db, c, cat);
      return json({ ...agg, month: new Date().getUTCMonth() + 1 }, 200, publicCacheHeaders(c.country, c.explicit));
    }
    return notFoundPage();
  }
  if (path === '/api/seo/indexnow/key') {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    const key = (env.INDEXNOW_KEY ?? '').trim();
    // IndexNow verifies ownership by fetching keyLocation and expecting the
    // bare key as text/plain — JSON here would fail verification live.
    // ?format=json keeps the honest configured probe for admin tooling.
    if (key.length >= 8 && url.searchParams.get('format') !== 'json') {
      return new Response(request.method === 'HEAD' ? null : key, {
        headers: { 'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'public, max-age=3600', 'x-country-code': c.country },
      });
    }
    return jsonNoStore({ configured: key.length >= 8, key: key.length >= 8 ? key : null,
      key_location: `${c.base}/api/seo/indexnow/key`, country_code: c.country });
  }
  if (path === '/api/seo/indexnow/resubmit-all') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const admin = await requireAdmin(request, env, url);
    if ('error' in admin) return admin.error;
    const body = await readBody(request) ?? {};
    const rawCc = typeof body.country === 'string' ? body.country.trim().toUpperCase() : admin.country;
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
    const key = (env.INDEXNOW_KEY ?? '').trim();
    if (key.length < 8) {
      for (const u of urls) {
        await db.prepare('INSERT INTO indexnow_submissions (id, country_code, url, url_hash, status, created_at) VALUES (?,?,?,?,?,?) ' +
          'ON CONFLICT(country_code, url_hash) DO UPDATE SET status = excluded.status')
          .bind(crypto.randomUUID(), rawCc, u, await sha256(u), 'unconfigured', Date.now()).run();
      }
      return jsonNoStore({ configured: false, queued: urls.length, submitted: 0, country_code: rawCc });
    }
    let submitted = 0; let lastError: string | null = null;
    try {
      const res = await fetch('https://api.indexnow.org/indexnow', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ host: new URL(c.base).host, key, keyLocation: `${c.base}/api/seo/indexnow/key`, urlList: urls }),
      });
      if (res.ok || res.status === 202) submitted = urls.length; else lastError = `http_${res.status}`;
    } catch { lastError = 'network_error'; }
    for (const u of urls) {
      await db.prepare('INSERT INTO indexnow_submissions (id, country_code, url, url_hash, status, attempts, last_error, created_at, submitted_at) VALUES (?,?,?,?,?,1,?,?,?) ' +
        'ON CONFLICT(country_code, url_hash) DO UPDATE SET status = excluded.status, attempts = attempts + 1, last_error = excluded.last_error, submitted_at = excluded.submitted_at')
        .bind(crypto.randomUUID(), rawCc, u, await sha256(u), submitted ? 'submitted' : 'failed',
          lastError, Date.now(), submitted ? Date.now() : null).run();
    }
    return jsonNoStore({ configured: true, queued: urls.length, submitted, error: lastError, country_code: rawCc });
  }
  if (path === '/api/admin/seo') {
    const admin = await requireAdmin(request, env, url);
    if ('error' in admin) return admin.error;
    if (method === 'GET') {
      const row = await admin.db.prepare('SELECT settings_json, updated_at FROM seo_settings WHERE country_code = ?')
        .bind(admin.country).first<Row>().catch(() => null);
      const snaps = await admin.db.prepare('SELECT COUNT(*) AS n, MAX(generated_at) AS last FROM seo_snapshots WHERE country_code = ?')
        .bind(admin.country).first<Row>().catch(() => null);
      return jsonNoStore({ country_code: admin.country,
        settings: row ? JSON.parse(String(row.settings_json)) : {},
        snapshots: { count: Number(snaps?.n ?? 0), last_generated_at: snaps?.last ?? null },
        indexnow_configured: (env.INDEXNOW_KEY ?? '').trim().length >= 8 });
    }
    if (method === 'POST') {
      const body = await readBody(request);
      if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
      if (body.action === 'rebuild_snapshots') {
        const out = await generateSnapshots(env, admin.country, c.base, 500);
        return jsonNoStore({ country_code: admin.country, ...out });
      }
      const settings = body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings) ? body.settings : null;
      if (!settings) return errorJson(400, 'settings_invalid', 'settings_invalid');
      await admin.db.prepare('INSERT INTO seo_settings (country_code, settings_json, updated_by, updated_at) VALUES (?,?,?,?) ' +
        'ON CONFLICT(country_code) DO UPDATE SET settings_json = excluded.settings_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
        .bind(admin.country, JSON.stringify(settings).slice(0, 20000), admin.actorId, Date.now()).run();
      return jsonNoStore({ country_code: admin.country, saved: true });
    }
    return methodNotAllowed(['GET', 'POST']);
  }
  if (path.startsWith('/api/seo/')) {
    if (!get) return methodNotAllowed(['GET', 'HEAD']);
    if (!c.db) return dbNotConfigured();
    const cat = url.searchParams.get('category') ?? url.searchParams.get('category_key');
    const city = url.searchParams.get('city');
    if (path === '/api/seo/landing') {
      const rows = await listingCards(c.db, c,
        `${cat ? 'AND c.slug = ?' : ''} ${city ? 'AND loc.slug = ?' : ''}`,
        [...(cat ? [cat] : []), ...(city ? [city] : [])]);
      return json({ country_code: c.country, category_key: cat, city, listings: rows.map((r) => publicListing(c, r)),
        canonical_url: canon(c, city && cat ? `/city/${city}/${cat}` : cat ? `/category/${cat}` : city ? `/city/${city}` : '/') },
        200, publicCacheHeaders(c.country, c.explicit));
    }
    m = seg(/^\/api\/seo\/listing\/([^/]+)$/);
    if (m) {
      const r = await findListing(c.db, c, m[0]);
      if (!r) return notFoundPage();
      return json({ listing: publicListing(c, r), robots: 'index,follow' }, 200, publicCacheHeaders(c.country, c.explicit));
    }
    if (path === '/api/seo/guides' || path === '/api/seo/guide') {
      const slug = url.searchParams.get('slug');
      if (path === '/api/seo/guide' && slug) {
        const g = await c.db.prepare('SELECT * FROM seo_guides WHERE country_code = ? AND slug = ?')
          .bind(c.country, slug).first<Row>().catch(() => null);
        if (!g) return notFoundPage();
        return json({ country_code: c.country, slug: g.slug, title: g.title, body: g.body }, 200, publicCacheHeaders(c.country, c.explicit));
      }
      const { results } = await c.db.prepare('SELECT slug, title, category_key, updated_at FROM seo_guides WHERE country_code = ? ORDER BY updated_at DESC LIMIT 200')
        .bind(c.country).all<Row>().catch(() => ({ results: [] as Row[] }));
      return json({ country_code: c.country, guides: results }, 200, publicCacheHeaders(c.country, c.explicit));
    }
    if (path === '/api/seo/answer' || path === '/api/seo/market-report' || path === '/api/seo/price-guides') {
      const agg = await aggregates(c.db, c, cat);
      return json({ ...agg, canonical_url: canon(c, cat ? `/category/${encodeURIComponent(cat)}` : '/') },
        200, publicCacheHeaders(c.country, c.explicit));
    }
    if (path === '/api/seo/compare') {
      const ids = (url.searchParams.get('ids') ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 4);
      const rows: Row[] = [];
      for (const id of ids) { const r = await findListing(c.db, c, id); if (r) rows.push(r); }
      return json({ country_code: c.country, listings: rows.map((r) => publicListing(c, r)) },
        200, publicCacheHeaders(c.country, c.explicit));
    }
    if (path === '/api/seo/deep-links') {
      return json({ country_code: c.country, links: {
        home: canon(c, '/'), sitemap: `${c.base}/${c.country.toLowerCase()}/sitemap.xml`,
        feed: `${c.base}/${c.country.toLowerCase()}/feed.xml` } }, 200, publicCacheHeaders(c.country, c.explicit));
    }
    if (path === '/api/seo/indexing-layers') {
      return json({ country_code: c.country, layers: [
        { name: 'sitemap', url: `${c.base}/${c.country.toLowerCase()}/sitemap.xml` },
        { name: 'robots', url: `${c.base}/robots.txt` },
        { name: 'llms', url: `${c.base}/llms.txt` },
        { name: 'indexnow', configured: (env.INDEXNOW_KEY ?? '').trim().length >= 8 },
        { name: 'snapshots_r2', configured: Boolean(env.MEDIA) },
      ] }, 200, publicCacheHeaders(c.country, c.explicit));
    }
    return notFoundPage();
  }
  return null;
}
