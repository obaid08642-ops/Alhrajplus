// Indexing mechanism: dynamic sitemap XML (with per-shard lastmod and
// ar/en hreflang alternates) + IndexNow publish/update/delete hook.
// Honest limits: IndexNow notifies Bing/Yandex/Seznam/Naver-class
// engines; Google does not consume IndexNow — Google discovery is the
// sitemap + internal links + crawl. No engine guarantees instant
// indexing; this makes a new listing *discoverable* immediately
// (sitemap is DB-driven, ping fires on publish), ranking/indexing
// remains the engine's decision. Fail-closed: no key => configured
// false, nothing submitted, never faked.

export const COUNTRIES = ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG'];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function validBase(raw) {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  let u; try { u = new URL(raw.trim()); } catch { return null; }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username ||
      u.password || u.search || u.hash || !u.host) return null;
  return u.origin + u.pathname.replace(/\/+$/, '');
}

const refOk = (s) => typeof s === 'string' && s.length >= 1 && s.length <= 128 &&
  !/[\s\u0000-\u001f\u007f/\\?#<>"'`:]/.test(s) && s !== '.' && s !== '..' && !s.includes('..');

/** Canonical listing URL: /{cc}/listing/{slug|id} — one form everywhere. */
export function listingUrl(base, country, ref) {
  const b = validBase(base);
  if (!b || !COUNTRIES.includes(country) || !refOk(ref)) return null;
  return `${b}/${country.toLowerCase()}/listing/${encodeURIComponent(ref)}`;
}

/** ar is the default (no param, matches frontend SEO.js); en = ?lang=en. */
export function hreflangAlternates(url) {
  if (!url) return [];
  return [
    { hreflang: 'ar', href: url },
    { hreflang: 'en', href: `${url}?lang=en` },
    { hreflang: 'x-default', href: url },
  ];
}

/** urlset with lastmod + xhtml hreflang alternates per URL. */
export function urlsetXml(urls) {
  const items = urls.filter((u) => u && typeof u.loc === 'string').map((u) => {
    const lm = Number.isSafeInteger(u.lastmod) && u.lastmod > 0 && u.lastmod <= 4102444800000
      ? `<lastmod>${new Date(u.lastmod).toISOString()}</lastmod>` : '';
    const alt = (u.alternates || []).map((a) =>
      `<xhtml:link rel="alternate" hreflang="${esc(a.hreflang)}" href="${esc(a.href)}"/>`).join('');
    return `<url><loc>${esc(u.loc)}</loc>${lm}${alt}</url>`;
  }).join('');
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" ' +
    'xmlns:xhtml="http://www.w3.org/1999/xhtml">' + items + '</urlset>';
}

/** Sitemap index WITH lastmod per shard (newest listing in shard), so
 *  crawlers re-fetch only the shard that changed — page 1 on publish. */
export function sitemapIndexXml(shards) {
  const items = shards.filter((s) => s && typeof s.loc === 'string').map((s) => {
    const lm = Number.isSafeInteger(s.lastmod) && s.lastmod > 0 && s.lastmod <= 4102444800000
      ? `<lastmod>${new Date(s.lastmod).toISOString()}</lastmod>` : '';
    return `<sitemap><loc>${esc(s.loc)}</loc>${lm}</sitemap>`;
  }).join('');
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + items + '</sitemapindex>';
}

const keyOk = (k) => typeof k === 'string' && /^[A-Za-z0-9-]{8,128}$/.test(k.trim());

/**
 * URLs to notify for one listing lifecycle event. publish/update ping
 * the listing + its city/category landing (internal-link hub); delete
 * pings the listing URL itself (IndexNow deletion signal) + landing.
 * Country-scoped: every URL carries the listing's own country only.
 */
export function indexingEventUrls({ base, country, ref, citySlug, categorySlug }) {
  const listing = listingUrl(base, country, ref);
  if (!listing) return [];
  const b = validBase(base); const cc = country.toLowerCase();
  const urls = [listing, `${listing}?lang=en`];
  if (refOk(citySlug) && refOk(categorySlug)) {
    urls.push(`${b}/${cc}/city/${encodeURIComponent(citySlug)}/${encodeURIComponent(categorySlug)}`);
  } else if (refOk(categorySlug)) {
    urls.push(`${b}/${cc}/category/${encodeURIComponent(categorySlug)}`);
  }
  return [...new Set(urls)];
}

/**
 * Enqueue into the existing outbox (kind='indexnow') in the SAME
 * transaction/batch as the listing write, so a publish can never lose
 * its ping. dedupe_key collapses repeat edits inside the drain window.
 * db = D1-shaped handle. Returns {enqueued} — false when unconfigured
 * (no key) so callers can surface configured:false honestly.
 */
export async function enqueueIndexNow(db, env, event) {
  if (!keyOk(env?.INDEXNOW_KEY)) return { configured: false, enqueued: false };
  const urls = indexingEventUrls(event);
  if (!urls.length || !db?.prepare) return { configured: true, enqueued: false };
  const now = Date.now();
  const dedupe = `indexnow:${event.country}:${event.ref}:${Math.floor(now / 60000)}`;
  await db.prepare(
    'INSERT INTO outbox (id, country_code, kind, payload_json, dedupe_key, available_at, created_at) ' +
    'VALUES (?,?,?,?,?,?,?) ON CONFLICT(dedupe_key) DO UPDATE SET payload_json = excluded.payload_json',
  ).bind(crypto.randomUUID(), event.country, 'indexnow',
    JSON.stringify({ event: event.type, urls }), dedupe, now, now).run();
  return { configured: true, enqueued: true, urls };
}

/**
 * Drain-side submit. Fail-closed unconfigured; same-host URLs only;
 * deduped and capped at IndexNow's 10,000-URL batch limit.
 * fetchFn injectable for tests. Never throws into the publish path.
 */
export async function submitIndexNow(env, base, urls, fetchFn = fetch) {
  if (!keyOk(env?.INDEXNOW_KEY)) return { configured: false, submitted: false, count: 0 };
  const b = validBase(base);
  if (!b) return { configured: true, submitted: false, count: 0, error: 'base_invalid' };
  const host = new URL(b).host;
  const clean = [...new Set((urls || []).filter((u) => {
    try { return new URL(u).host === host; } catch { return false; }
  }))].slice(0, 10000);
  if (!clean.length) return { configured: true, submitted: false, count: 0 };
  try {
    const res = await fetchFn('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        host, key: env.INDEXNOW_KEY.trim(),
        keyLocation: `${b}/api/seo/indexnow/key`, urlList: clean,
      }),
    });
    return { configured: true, submitted: res.status >= 200 && res.status < 300,
      status: res.status, count: clean.length };
  } catch (err) {
    return { configured: true, submitted: false, count: clean.length,
      error: String(err?.message || err).slice(0, 200) };
  }
}
