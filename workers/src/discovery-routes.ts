// Phase 2 slice B routes: map/nearby, seller public profile + listings,
// shared collections, share-pack, neighbors/related-by-city, honest
// AI helpers (price suggest / valuation / description aid), honest geo
// (cf.country only, no fake reverse). Seed structure lives in
// scripts/generate_seed.py + validateSeedPack (discovery.mjs).
//
// Isolation contract (same as listings-routes): one resolved country
// per request, structural country_code = ? on every public query,
// explicit unsupported/conflicting country = 400 never substituted,
// foreign-country entities are indistinguishable 404s. Seller phone
// and email never appear in any payload here.
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { authenticateRequest } from './auth-routes.ts';
import {
  authRequiredBody,
  clampLimit,
  dbForCountry,
  filterCountryRows,
  isSupportedCountry,
  parseCountryCode,
  resolveCountry,
} from './logic.mjs';
import { publicListing, type ListingDbRow } from './listings.mjs';
import { expandedFtsQuery, loadSynonymMap } from './search-expand.mjs';
import {
  COLLECTION_MAX_ITEMS,
  COLLECTION_MAX_MEMBERS,
  aiDescriptionBody,
  aiPriceSuggestBody,
  aiValuationBody,
  geoDetectBody,
  geoReverseBody,
  parseMapBounds,
  parseMapLimit,
  parseReverseParams,
  roundCoord,
  sharePack,
  validateAiInput,
  validateCollectionInput,
  validateListingIdInput,
} from './discovery.mjs';

interface UserRow {
  id: string; country_code: string; display_name: string;
  role: string; status: string; deleted_at: number | null;
  created_at: number; email_verified_at: number | null;
  phone_verified_at: number | null;
}
interface Actor { user: UserRow; db: D1Database }
type CountryResult = { country: string; explicit: boolean } | { error: Response };

const LISTING_COLUMNS =
  'l.id, l.country_code, l.seller_id, l.category_id, l.city_id, ' +
  'l.region_id, l.district_id, l.slug, ' +
  'l.title, l.description, l.price_minor, l.currency_code, l.price_type, ' +
  'l.condition, l.status, l.attrs_json, l.lat, l.lng, l.view_count, ' +
  'l.favorite_count, l.comment_count, l.contact_hidden, l.show_phone, ' +
  'l.sort_at, l.published_at, l.renewed_at, l.expires_at, l.created_at, ' +
  'l.updated_at, l.deleted_at, l.version, ' +
  '(u.phone_e164 IS NOT NULL) AS seller_has_phone';
const PUBLIC_PREDICATE =
  "l.country_code = ? AND l.status = 'active' AND l.deleted_at IS NULL " +
  'AND (l.expires_at IS NULL OR l.expires_at > ?)';

function resolveRequestCountry(request: Request, url: URL, env: Env): CountryResult {
  const explicitValues: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    for (const value of url.searchParams.getAll(name)) {
      if (value.trim() !== '') explicitValues.push(value);
    }
  }
  const distinct = [...new Set(explicitValues.map((v) => v.trim().toUpperCase()))];
  if (distinct.length > 1) {
    return { error: errorJson(400, 'country_conflict', 'country_conflict', { countries: distinct }) };
  }
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  const resolved = resolveCountry({
    explicit: distinct[0],
    detected: typeof cf?.country === 'string' ? cf.country : undefined,
    fallback: env.DEFAULT_COUNTRY ?? 'EG',
  });
  if (resolved.country === null) {
    return { error: errorJson(400, 'country_unsupported', 'country_unsupported', { country: distinct[0] ?? null }) };
  }
  return { country: resolved.country, explicit: resolved.source === 'explicit' };
}

/** Body-carried country (POST helpers): explicit unsupported = 400,
 *  absent = cf/default resolution like the query path. */
function resolveBodyCountry(request: Request, env: Env, raw: unknown): CountryResult {
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const cc = String(raw).trim().toUpperCase();
    if (!isSupportedCountry(cc)) {
      return { error: errorJson(400, 'country_unsupported', 'country_unsupported', { country: cc }) };
    }
    return { country: cc, explicit: true };
  }
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  const resolved = resolveCountry({
    detected: typeof cf?.country === 'string' ? cf.country : undefined,
    fallback: env.DEFAULT_COUNTRY ?? 'EG',
  });
  return { country: resolved.country ?? 'EG', explicit: false };
}

function publicCacheHeaders(country: string, explicit: boolean): Record<string, string> {
  return explicit
    ? { 'cache-control': 'public, max-age=60, stale-while-revalidate=300', 'x-country-code': country }
    : { 'cache-control': 'private, max-age=60', 'x-country-code': country };
}
const dbNotConfigured = (): Response => errorJson(503, 'db_not_configured', 'db_not_configured');
const listingNotFound = (): Response => errorJson(404, 'listing_not_found', 'listing_not_found');
const sellerNotFound = (): Response => errorJson(404, 'seller_not_found', 'seller_not_found');
const collectionNotFound = (): Response =>
  errorJson(404, 'collection_not_found', 'collection_not_found');

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    // Read-then-cap: content-length alone is bypassed by chunked bodies.
    const text = await request.text();
    if (text.length > 65536) return null;
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>) : null;
  } catch { return null; }
}

async function requireActor(
  request: Request, env: Env, action: string, pathname: string,
): Promise<Actor | { error: Response }> {
  const auth = await authenticateRequest(request, env);
  if (auth.state === 'none' || auth.state === 'invalid') {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (auth.state === 'unverifiable') {
    return { error: errorJson(503, 'provider_not_configured', 'provider_not_configured') };
  }
  const claimsCountry = parseCountryCode(auth.claims.country);
  const db = claimsCountry !== null && isSupportedCountry(claimsCountry)
    ? dbForCountry(env, claimsCountry) : env.DB;
  if (!db) return { error: dbNotConfigured() };
  const user = await db.prepare(
    'SELECT id, country_code, display_name, role, status, deleted_at, ' +
    'created_at, email_verified_at, phone_verified_at FROM users WHERE id = ?',
  ).bind(auth.claims.sub).first<UserRow>();
  if (!user || user.deleted_at !== null) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (user.status !== 'active') {
    return { error: errorJson(403, 'account_not_active', 'account_not_active') };
  }
  if (!isSupportedCountry(user.country_code)) {
    return { error: errorJson(403, 'account_country_unsupported', 'account_country_unsupported') };
  }
  return { user, db: dbForCountry(env, user.country_code) ?? db };
}
const isActor = (v: Actor | { error: Response }): v is Actor => !('error' in v);

async function currencyFor(db: D1Database, country: string): Promise<string | null> {
  const row = await db.prepare(
    'SELECT currency_code FROM countries WHERE code = ? AND is_active = 1',
  ).bind(country).first<{ currency_code: string }>();
  return row?.currency_code ?? null;
}

/** Category/city ids, when supplied, must exist in the resolved
 *  country; a foreign id is a 400, never a silent widening. */
async function validateScopedIds(
  db: D1Database, country: string,
  categoryId: string | null, cityId: string | null,
): Promise<Response | null> {
  if (categoryId) {
    const row = await db.prepare(
      'SELECT id FROM categories WHERE id = ? AND country_code = ? AND is_active = 1',
    ).bind(categoryId, country).first();
    if (!row) return errorJson(400, 'category_not_in_country', 'category_not_in_country');
  }
  if (cityId) {
    const row = await db.prepare(
      'SELECT id FROM locations WHERE id = ? AND country_code = ? AND is_active = 1',
    ).bind(cityId, country).first();
    if (!row) return errorJson(400, 'city_not_in_country', 'city_not_in_country');
  }
  return null;
}

async function loadPublicListing(
  db: D1Database, country: string, id: string,
): Promise<(ListingDbRow & { city_name_ar?: string; category_name_ar?: string }) | null> {
  return db.prepare(
    `SELECT ${LISTING_COLUMNS}, loc.name_ar AS city_name_ar, cat.name_ar AS category_name_ar ` +
    'FROM listings l JOIN users u ON u.id = l.seller_id ' +
    'LEFT JOIN locations loc ON loc.id = l.city_id AND loc.country_code = l.country_code ' +
    'LEFT JOIN categories cat ON cat.id = l.category_id AND cat.country_code = l.country_code ' +
    `WHERE l.id = ? AND ${PUBLIC_PREDICATE}`,
  ).bind(id, country, Date.now()).first();
}

// --- Map / nearby -------------------------------------------------------
async function mapNearby(request: Request, env: Env, url: URL): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const parsed = parseMapBounds(url.searchParams);
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
  const limit = parseMapLimit(url.searchParams.get('limit'));
  if (limit === null) return errorJson(400, 'limit_invalid', 'limit_invalid');
  const q = url.searchParams.get('q');
  if (q !== null && q.length > 200) return errorJson(400, 'q_too_long', 'q_too_long');
  const categoryId = url.searchParams.get('category_id') || null;
  const cityId = url.searchParams.get('city_id') || null;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const scopedError = await validateScopedIds(db, country, categoryId, cityId);
  if (scopedError) return scopedError;

  const binds: unknown[] = [country, Date.now()];
  let sql =
    'SELECT l.id, l.country_code, l.slug, l.title, l.price_minor, ' +
    'l.currency_code, l.category_id, l.city_id, l.lat, l.lng, l.sort_at ' +
    'FROM listings l ';
  const fts = q && q.trim() !== ''
    ? expandedFtsQuery(q, { country, synonyms: await loadSynonymMap(db, country) })
    : null;
  if (q && q.trim() !== '' && fts === null) {
    // A query with no searchable tokens matches nothing; it must never
    // widen into an unfiltered country map.
    return json({ items: [], country, count: 0 }, 200,
      publicCacheHeaders(country, explicit));
  }
  if (fts) {
    sql += 'JOIN listings_fts ON listings_fts.listing_id = l.id ';
  }
  sql += `WHERE ${PUBLIC_PREDICATE} AND l.lat IS NOT NULL AND l.lng IS NOT NULL `;
  if (fts) {
    sql += 'AND listings_fts.country_code = ? AND listings_fts MATCH ? ';
    binds.push(country, fts);
  }
  const b = parsed.bounds;
  if (b.min_lat !== null) { sql += 'AND l.lat BETWEEN ? AND ? '; binds.push(b.min_lat, b.max_lat); }
  if (b.min_lng !== null) { sql += 'AND l.lng BETWEEN ? AND ? '; binds.push(b.min_lng, b.max_lng); }
  if (categoryId) { sql += 'AND l.category_id = ? '; binds.push(categoryId); }
  if (cityId) { sql += 'AND l.city_id = ? '; binds.push(cityId); }
  sql += 'ORDER BY l.sort_at DESC, l.id DESC LIMIT ?';
  binds.push(limit);
  const { results } = await db.prepare(sql).bind(...binds)
    .all<Record<string, unknown> & { lat: number; lng: number; country_code: string }>();
  const pins = (filterCountryRows(results, country) as typeof results).map((r) => ({
    id: r.id, slug: r.slug ?? null, title: r.title,
    price_minor: r.price_minor, currency_code: r.currency_code,
    category_id: r.category_id, city_id: r.city_id,
    country_code: country, lat: roundCoord(r.lat), lng: roundCoord(r.lng),
  }));
  return json({ items: pins, country, count: pins.length }, 200,
    publicCacheHeaders(country, explicit));
}

// --- Seller public profile + listings -----------------------------------
async function sellerProfile(request: Request, env: Env, url: URL, sellerId: string): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  // Country-scoped: a seller whose home country differs is a 404,
  // indistinguishable from missing/suspended/deleted.
  const seller = await db.prepare(
    'SELECT id, country_code, display_name, created_at, ' +
    'email_verified_at, phone_verified_at FROM users ' +
    "WHERE id = ? AND country_code = ? AND status = 'active' AND deleted_at IS NULL",
  ).bind(sellerId, country).first<UserRow>();
  if (!seller) return sellerNotFound();
  const countRow = await db.prepare(
    "SELECT COUNT(*) AS n FROM listings WHERE country_code = ? AND seller_id = ? " +
    "AND status = 'active' AND deleted_at IS NULL " +
    'AND (expires_at IS NULL OR expires_at > ?)',
  ).bind(country, sellerId, Date.now()).first<{ n: number }>();
  return json({
    id: seller.id,
    display_name: seller.display_name,
    country_code: country,
    member_since: seller.created_at,
    email_verified: seller.email_verified_at !== null,
    phone_verified: seller.phone_verified_at !== null,
    active_listings: countRow?.n ?? 0,
    // Ratings/followers land with slice A; honest nulls, never fake 0.
    rating_avg: null, rating_count: null, followers: null,
  }, 200, publicCacheHeaders(country, explicit));
}

async function sellerListings(request: Request, env: Env, url: URL, sellerId: string): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const seller = await db.prepare(
    "SELECT id FROM users WHERE id = ? AND country_code = ? " +
    "AND status = 'active' AND deleted_at IS NULL",
  ).bind(sellerId, country).first();
  if (!seller) return sellerNotFound();
  const limit = clampLimit(url.searchParams.get('limit'), 20, 60);
  const now = Date.now();
  const totalRow = await db.prepare(
    "SELECT COUNT(*) AS n FROM listings WHERE country_code = ? AND seller_id = ? " +
    "AND status = 'active' AND deleted_at IS NULL AND (expires_at IS NULL OR expires_at > ?)",
  ).bind(country, sellerId, now).first<{ n: number }>();
  const { results } = await db.prepare(
    `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
    `WHERE ${PUBLIC_PREDICATE} AND l.seller_id = ? ` +
    'ORDER BY l.sort_at DESC, l.id DESC LIMIT ?',
  ).bind(country, now, sellerId, limit).all<ListingDbRow>();
  const items = (filterCountryRows(results, country) as ListingDbRow[]).map((r) => publicListing(r));
  return json({ items, total: totalRow?.n ?? 0, country }, 200,
    publicCacheHeaders(country, explicit));
}

// --- Collections ----------------------------------------------------------
interface CollectionRow {
  id: string; country_code: string; owner_id: string; title: string;
  created_at: number; updated_at: number;
}

async function collectionView(db: D1Database, row: CollectionRow): Promise<Record<string, unknown>> {
  const { results: members } = await db.prepare(
    'SELECT user_id FROM collection_members WHERE collection_id = ? AND country_code = ? ' +
    'ORDER BY joined_at ASC, user_id ASC',
  ).bind(row.id, row.country_code).all<{ user_id: string }>();
  const { results: items } = await db.prepare(
    `SELECT ${LISTING_COLUMNS} FROM collection_items ci ` +
    'JOIN listings l ON l.id = ci.listing_id JOIN users u ON u.id = l.seller_id ' +
    'WHERE ci.collection_id = ? AND ci.country_code = ? AND ' +
    PUBLIC_PREDICATE.replaceAll('l.country_code = ?', 'l.country_code = ci.country_code') +
    ' ORDER BY ci.added_at ASC, l.id ASC LIMIT ?',
  ).bind(row.id, row.country_code, Date.now(), COLLECTION_MAX_ITEMS).all<ListingDbRow>();
  return {
    id: row.id, title: row.title, owner_id: row.owner_id,
    country_code: row.country_code, created_at: row.created_at,
    member_ids: members.map((m) => m.user_id),
    member_count: members.length,
    listings: (filterCountryRows(items, row.country_code) as ListingDbRow[]).map((r) => publicListing(r)),
    note: 'مجموعة مشتركة للتنسيق فقط — الشراء والدفع خارج المنصة مباشرة مع البائع',
  };
}

function actorCountryMismatch(body: Record<string, unknown>, actor: Actor): Response | null {
  const raw = body.country_code ?? body.country;
  if (raw !== undefined && raw !== null && String(raw).trim() !== '' &&
      String(raw).trim().toUpperCase() !== actor.user.country_code) {
    return errorJson(409, 'country_switch_required', 'country_switch_required',
      { account_country: actor.user.country_code });
  }
  return null;
}

async function createCollection(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/collections');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = actorCountryMismatch(body, actor);
  if (mismatch) return mismatch;
  const valid = validateCollectionInput(body);
  if ('error' in valid) return errorJson(400, valid.error, valid.error);
  const country = actor.user.country_code;
  // Every initial listing must be public in the actor's country;
  // a foreign/hidden id rejects the whole create (no silent drop).
  for (const listingId of valid.listingIds) {
    if (!(await loadPublicListing(actor.db, country, listingId))) {
      return errorJson(400, 'listing_not_in_country', 'listing_not_in_country', { listing_id: listingId });
    }
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  const created = await actor.db.prepare(
    'INSERT INTO shared_collections (id, country_code, owner_id, title, created_at, updated_at) ' +
    'SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM shared_collections WHERE owner_id = ?) < 50',
  ).bind(id, country, actor.user.id, valid.title, now, now, actor.user.id).run();
  if ((created.meta?.changes ?? 0) === 0) {
    return errorJson(429, 'collection_limit', 'collection_limit');
  }
  await actor.db.batch([
    actor.db.prepare(
      'INSERT INTO collection_members (collection_id, country_code, user_id, joined_at) VALUES (?, ?, ?, ?)',
    ).bind(id, country, actor.user.id, now),
    ...valid.listingIds.map((listingId) => actor.db.prepare(
      'INSERT INTO collection_items (collection_id, country_code, listing_id, added_by, added_at) ' +
      'VALUES (?, ?, ?, ?, ?)',
    ).bind(id, country, listingId, actor.user.id, now)),
  ]);
  const row = await actor.db.prepare(
    'SELECT * FROM shared_collections WHERE id = ? AND country_code = ?',
  ).bind(id, country).first<CollectionRow>();
  return jsonNoStore(await collectionView(actor.db, row!), 201);
}

async function myCollections(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/collections/mine');
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  const { results } = await actor.db.prepare(
    'SELECT c.* FROM shared_collections c ' +
    'JOIN collection_members m ON m.collection_id = c.id AND m.country_code = c.country_code ' +
    'WHERE m.user_id = ? AND c.country_code = ? ORDER BY c.created_at DESC, c.id DESC LIMIT 50',
  ).bind(actor.user.id, country).all<CollectionRow>();
  const items = [];
  for (const row of filterCountryRows(results, country) as CollectionRow[]) {
    items.push(await collectionView(actor.db, row));
  }
  return jsonNoStore({ country_code: country, items });
}

async function joinCollection(request: Request, env: Env, collectionId: string): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/collections');
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  const row = await actor.db.prepare(
    'SELECT * FROM shared_collections WHERE id = ? AND country_code = ?',
  ).bind(collectionId, country).first<CollectionRow>();
  if (!row) return collectionNotFound();
  const existing = await actor.db.prepare(
    'SELECT user_id FROM collection_members WHERE collection_id = ? AND user_id = ?',
  ).bind(collectionId, actor.user.id).first();
  if (!existing) {
    const countRow = await actor.db.prepare(
      'SELECT COUNT(*) AS n FROM collection_members WHERE collection_id = ? AND country_code = ?',
    ).bind(collectionId, country).first<{ n: number }>();
    if ((countRow?.n ?? 0) >= COLLECTION_MAX_MEMBERS) {
      return errorJson(409, 'collection_full', 'collection_full');
    }
    const joined = await actor.db.prepare(
      'INSERT INTO collection_members (collection_id, country_code, user_id, joined_at) ' +
      'SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM collection_members WHERE collection_id = ? AND country_code = ?) < ?',
    ).bind(collectionId, country, actor.user.id, Date.now(), collectionId, country, COLLECTION_MAX_MEMBERS).run();
    if ((joined.meta?.changes ?? 0) === 0) {
      return errorJson(409, 'collection_full', 'collection_full');
    }
  }
  return jsonNoStore(await collectionView(actor.db, row));
}

async function addCollectionItem(request: Request, env: Env, collectionId: string): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/collections');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const listingId = validateListingIdInput(body);
  if (!listingId) return errorJson(400, 'listing_id_invalid', 'listing_id_invalid');
  const country = actor.user.country_code;
  const row = await actor.db.prepare(
    'SELECT c.* FROM shared_collections c ' +
    'JOIN collection_members m ON m.collection_id = c.id AND m.country_code = c.country_code ' +
    'WHERE c.id = ? AND c.country_code = ? AND m.user_id = ?',
  ).bind(collectionId, country, actor.user.id).first<CollectionRow>();
  if (!row) return collectionNotFound();
  if (!(await loadPublicListing(actor.db, country, listingId))) {
    return errorJson(404, 'listing_not_found', 'listing_not_found');
  }
  const existing = await actor.db.prepare(
    'SELECT listing_id FROM collection_items WHERE collection_id = ? AND listing_id = ?',
  ).bind(collectionId, listingId).first();
  if (!existing) {
    const countRow = await actor.db.prepare(
      'SELECT COUNT(*) AS n FROM collection_items WHERE collection_id = ? AND country_code = ?',
    ).bind(collectionId, country).first<{ n: number }>();
    if ((countRow?.n ?? 0) >= COLLECTION_MAX_ITEMS) {
      return errorJson(409, 'collection_full', 'collection_full');
    }
    const added = await actor.db.prepare(
      'INSERT INTO collection_items (collection_id, country_code, listing_id, added_by, added_at) ' +
      'SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM collection_items WHERE collection_id = ? AND country_code = ?) < ?',
    ).bind(collectionId, country, listingId, actor.user.id, Date.now(), collectionId, country, COLLECTION_MAX_ITEMS).run();
    if ((added.meta?.changes ?? 0) === 0) {
      return errorJson(409, 'collection_full', 'collection_full');
    }
  }
  return jsonNoStore(await collectionView(actor.db, row));
}

// --- Share-pack + neighbors ----------------------------------------------
async function listingSharePack(request: Request, env: Env, url: URL, id: string): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const row = await loadPublicListing(db, country, id);
  if (!row) return listingNotFound();
  const siteUrl = env.PUBLIC_SITE_URL && env.PUBLIC_SITE_URL.trim() !== ''
    ? env.PUBLIC_SITE_URL : url.origin;
  return json(sharePack({ siteUrl, listing: row }), 200,
    publicCacheHeaders(country, explicit));
}

async function listingNeighbors(request: Request, env: Env, url: URL, id: string): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const current = await loadPublicListing(db, country, id);
  if (!current) return listingNotFound();
  const now = Date.now();
  const brief = (r: ListingDbRow | null) => (r
    ? { id: r.id, slug: r.slug ?? null, title: r.title, country_code: country }
    : null);
  // Neighbors/related are same country + same city + same category;
  // never widened to another city or country when the city is empty.
  const newer = await db.prepare(
    `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
    `WHERE ${PUBLIC_PREDICATE} AND l.category_id = ? AND l.city_id = ? AND l.id <> ? ` +
    'AND (l.sort_at > ? OR (l.sort_at = ? AND l.id > ?)) ' +
    'ORDER BY l.sort_at ASC, l.id ASC LIMIT 1',
  ).bind(country, now, current.category_id, current.city_id, id,
    current.sort_at, current.sort_at, id).first<ListingDbRow>();
  const older = await db.prepare(
    `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
    `WHERE ${PUBLIC_PREDICATE} AND l.category_id = ? AND l.city_id = ? AND l.id <> ? ` +
    'AND (l.sort_at < ? OR (l.sort_at = ? AND l.id < ?)) ' +
    'ORDER BY l.sort_at DESC, l.id DESC LIMIT 1',
  ).bind(country, now, current.category_id, current.city_id, id,
    current.sort_at, current.sort_at, id).first<ListingDbRow>();
  const { results: related } = await db.prepare(
    `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
    `WHERE ${PUBLIC_PREDICATE} AND l.category_id = ? AND l.city_id = ? AND l.id <> ? ` +
    'ORDER BY l.sort_at DESC, l.id DESC LIMIT 12',
  ).bind(country, now, current.category_id, current.city_id, id).all<ListingDbRow>();
  return json({
    next: brief(newer), previous: brief(older),
    related: (filterCountryRows(related, country) as ListingDbRow[]).map((r) => publicListing(r)),
    country_code: country, category_id: current.category_id, city_id: current.city_id,
  }, 200, publicCacheHeaders(country, explicit));
}

// --- Honest AI helpers -----------------------------------------------------
async function aiHelper(
  request: Request, env: Env, kind: 'price' | 'valuation' | 'description',
  listingId: string | null = null,
): Promise<Response> {
  let body: Record<string, unknown> = {};
  if (request.method === 'POST') {
    body = (await readBody(request)) ?? {};
    if (Object.keys(body).length === 0 && request.headers.get('content-length') &&
        Number(request.headers.get('content-length')) > 0) {
      return errorJson(400, 'body_invalid', 'body_invalid');
    }
  }
  const valid = validateAiInput(body);
  if ('error' in valid) return errorJson(400, valid.error, valid.error);
  const resolved = resolveBodyCountry(request, env, body.country_code ?? body.country);
  if ('error' in resolved) return resolved.error;
  const { country } = resolved;
  const db = dbForCountry(env, country);
  const categoryId = (valid.value.category_id ?? valid.value.category ?? null) as string | null;
  const cityId = (valid.value.city_id ?? valid.value.city ?? null) as string | null;
  // Scoped-id validation only for id-shaped values present in DB seed;
  // legacy slug-shaped category/city strings are accepted as labels
  // (no estimate is produced either way in this slice).
  if (db && categoryId && valid.value.category_id) {
    const scopedError = await validateScopedIds(db, country, categoryId, null);
    if (scopedError) return scopedError;
  }
  if (db && cityId && valid.value.city_id) {
    const scopedError = await validateScopedIds(db, country, null, cityId);
    if (scopedError) return scopedError;
  }
  const currency = db ? await currencyFor(db, country) : null;
  if (kind === 'price') return jsonNoStore(aiPriceSuggestBody(country, currency));
  if (kind === 'valuation') return jsonNoStore(aiValuationBody(country, currency, listingId));
  return jsonNoStore(aiDescriptionBody(country));
}

async function listingValuation(request: Request, env: Env, url: URL, id: string): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const row = await loadPublicListing(db, country, id);
  if (!row) return listingNotFound();
  return jsonNoStore(aiValuationBody(country, row.currency_code, id));
}

// --- Router ------------------------------------------------------------------
function safeDecode(segment: string): string | null {
  try { return decodeURIComponent(segment); } catch { return null; }
}

/** Returns a Response for slice B routes, or null when not ours. */
export async function handleDiscoveryRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const rawMethod = request.method.toUpperCase();
  const method = rawMethod === 'HEAD' ? 'GET' : rawMethod;

  if (pathname === '/api/listings/map/nearby') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return mapNearby(request, env, url);
  }
  if (pathname === '/api/listings/suggest-price') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return aiHelper(request, env, 'price');
  }
  if (pathname === '/api/valuation') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return aiHelper(request, env, 'valuation');
  }
  if (pathname === '/api/ai/listing-autofill') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const actor = await requireActor(request, env, 'publish', pathname);
    if (!isActor(actor)) return actor.error;
    return aiHelper(request, env, 'description');
  }
  if (pathname === '/api/ai/providers/status') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return jsonNoStore({
      configured: false, reason: 'ai_provider_not_wired',
      providers: [], price_suggest: false, valuation: false, description_aid: false,
    });
  }
  if (pathname === '/api/geo/detect-country') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
    // Per-visitor answer: never shared-cacheable.
    return jsonNoStore(geoDetectBody(cf?.country));
  }
  if (pathname === '/api/geo/reverse') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const parsed = parseReverseParams(url.searchParams);
    if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
    return jsonNoStore(geoReverseBody());
  }
  if (pathname === '/api/collections') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return createCollection(request, env);
  }
  if (pathname === '/api/collections/mine') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return myCollections(request, env);
  }
  const collectionAction = pathname.match(/^\/api\/collections\/([^/]+)\/(join|items)$/);
  if (collectionAction) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const id = safeDecode(collectionAction[1]!);
    if (id === null) return collectionNotFound();
    return collectionAction[2] === 'join'
      ? joinCollection(request, env, id)
      : addCollectionItem(request, env, id);
  }
  const sellerListingsMatch = pathname.match(/^\/api\/sellers\/([^/]+)\/listings$/);
  if (sellerListingsMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = safeDecode(sellerListingsMatch[1]!);
    if (id === null) return sellerNotFound();
    return sellerListings(request, env, url, id);
  }
  const sellerMatch = pathname.match(/^\/api\/sellers\/([^/]+)$/);
  if (sellerMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = safeDecode(sellerMatch[1]!);
    if (id === null) return sellerNotFound();
    return sellerProfile(request, env, url, id);
  }
  const listingSub = pathname.match(
    /^\/api\/listings\/([^/]+)\/(share-pack|neighbors|valuation)$/,
  );
  if (listingSub) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = safeDecode(listingSub[1]!);
    if (id === null) return listingNotFound();
    if (listingSub[2] === 'share-pack') return listingSharePack(request, env, url, id);
    if (listingSub[2] === 'neighbors') return listingNeighbors(request, env, url, id);
    return listingValuation(request, env, url, id);
  }
  return null;
}
