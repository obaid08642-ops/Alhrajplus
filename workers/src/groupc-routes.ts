// Phase 2 remainder group C routes (34): seller auto-reply (3),
// bulk import (2), seller dashboard / scheduled-renew / showcase /
// trade-ins / analytics (5), seller response-time (1), AI helpers (5),
// meta catalogs + lifecycle + legacy map (7), locations (4), search
// empty / multi-location / log (3), real-estate unit groups (1), car
// report (1), short videos (1), delete listing answer (1). Parent wires
// handleGroupCRoute into index.ts after jobs; engagement must pass
// DELETE /api/listing-questions/{id}/answer through (it 405s it today).
//
// Isolation contract (same as listings/discovery/jobs): one resolved
// country per request; public surfaces resolve explicit > cf > default
// and foreign-country entities are indistinguishable 404s; private
// surfaces use the ACCOUNT country and a differing client country is
// 409 country_switch_required, never a silent move. Every SQL statement
// carries country_code = ?. Guest-first: browsing/meta/locations/search
// need no account; seller/AI/write surfaces answer 401 auth_required.
// Direct classifieds only: no payment/escrow/shipping anywhere; coins
// are earned-only (showcase spends earned coins, renew is free).
// External AI providers are not wired in Workers: transcribe/translate/
// image-search validate input deterministically, then answer an honest
// 501 provider_not_configured -- never fabricated AI output.
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { authenticateRequest } from './auth-routes.ts';
import {
  authRequiredBody,
  dbForCountry,
  filterCountryRows,
  isSupportedCountry,
  normalizeArabic,
  parseCountryCode,
  resolveCountry,
  tokenize,
} from './logic.mjs';
import { publicListing, statusAfterEdit, type ListingDbRow } from './listings.mjs';
import { expandedFtsQuery, loadSynonymMap } from './search-expand.mjs';
import {
  LOCATE_MAX_KM,
  SHOWCASE_COIN_COST,
  SHOWCASE_DAYS,
  bulkPreview,
  carModels,
  carReportView,
  carTrims,
  catalogPayload,
  dailySeries,
  dialectSuggestions,
  firstResponseMinutes,
  groupUnits,
  haversineKm,
  legacyMapPayload,
  lifecycleBody,
  locationView,
  looksLikePii,
  parseBulkFeed,
  parseLocateParams,
  parseMultiLocations,
  phoneModels,
  phoneVariants,
  priceBadge,
  qualityScore,
  renderAutoReply,
  responseTimeSummary,
  suggestCategory,
  validateAutoReply,
  validateEmptySearch,
  validateImageSearchInput,
  validateSchedule,
  validateSearchLog,
  validateShowcase,
  validateSuggestCategoryInput,
  validateTranslateInput,
  type BulkRow,
  type LocationRow,
} from './groupc.mjs';

interface UserRow {
  id: string; country_code: string; display_name: string;
  role: string; status: string; deleted_at: number | null;
  created_at: number; email_verified_at: number | null;
  phone_verified_at: number | null;
}
interface Actor { user: UserRow; db: D1Database }
type CountryResult = { country: string; explicit: boolean } | { error: Response };

const dbNotConfigured = (): Response =>
  errorJson(503, 'db_not_configured', 'db_not_configured');
const listingNotFound = (): Response =>
  errorJson(404, 'listing_not_found', 'listing_not_found');
const sellerNotFound = (): Response =>
  errorJson(404, 'seller_not_found', 'seller_not_found');
const locationNotFound = (): Response =>
  errorJson(404, 'location_not_found', 'location_not_found');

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

function publicCacheHeaders(country: string, explicit: boolean): Record<string, string> {
  return explicit
    ? { 'cache-control': 'public, max-age=60, stale-while-revalidate=300', 'x-country-code': country }
    : { 'cache-control': 'private, max-age=60', 'x-country-code': country };
}

async function readBody(
  request: Request, maxBytes = 65536,
): Promise<Record<string, unknown> | null> {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(length) && length > maxBytes) return null;
  try {
    const text = await request.text();
    if (text.length > maxBytes) return null;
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

/** Private surfaces: a client-supplied country may echo the account
 *  country but never move the action to another market. */
function countrySwitchError(actor: Actor, raw: unknown): Response | null {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const cc = String(raw).trim().toUpperCase();
  if (!isSupportedCountry(cc)) {
    return errorJson(400, 'country_unsupported', 'country_unsupported', { country: cc });
  }
  if (cc !== actor.user.country_code) {
    return errorJson(409, 'country_switch_required', 'country_switch_required', {
      country: cc, account_country: actor.user.country_code,
    });
  }
  return null;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function blockedBetween(
  db: D1Database, a: string, b: string, country: string,
): Promise<boolean> {
  const row = await db.prepare(
    'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
    '((blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?))',
  ).bind(country, a, b, b, a).first<{ x: number }>();
  return row !== null;
}

/** Optional viewer for public surfaces: guests browse freely; a signed-in
 *  viewer additionally gets block/hidden exclusion. Invalid sessions are
 *  treated as guests here (the surface itself needs no account). */
async function optionalViewerId(request: Request, env: Env): Promise<string | null> {
  const auth = await authenticateRequest(request, env);
  return auth.state === 'valid' ? auth.claims.sub : null;
}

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

function safeDecode(segment: string): string | null {
  try { return decodeURIComponent(segment); } catch { return null; }
}

// --- Seller auto-reply ----------------------------------------------------
async function getAutoReply(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/seller/auto-reply');
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, url.searchParams.get('country_code'));
  if (guard) return guard;
  const row = await actor.db.prepare(
    'SELECT enabled, template FROM seller_auto_replies ' +
    'WHERE user_id = ? AND country_code = ?',
  ).bind(actor.user.id, actor.user.country_code)
    .first<{ enabled: number; template: string }>();
  return jsonNoStore({
    country_code: actor.user.country_code,
    enabled: row?.enabled === 1,
    template: row?.template ?? '',
  });
}

async function putAutoReply(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/seller/auto-reply');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const parsed = validateAutoReply(body);
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
  const now = Date.now();
  await actor.db.prepare(
    'INSERT INTO seller_auto_replies (user_id, country_code, enabled, template, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET ' +
    'enabled = excluded.enabled, template = excluded.template, updated_at = excluded.updated_at',
  ).bind(
    actor.user.id, actor.user.country_code,
    parsed.value.enabled ? 1 : 0, parsed.value.template, now, now,
  ).run();
  return jsonNoStore({
    ok: true,
    country_code: actor.user.country_code,
    enabled: parsed.value.enabled,
    template: parsed.value.template,
    note: 'لا يُرسل أي رد إلا بعد تفعيلك الصريح، وكل رد موسوم بأنه آلي',
  });
}

async function previewAutoReply(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', '/api/seller/auto-reply/preview',
  );
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  if (body.template !== undefined && typeof body.template !== 'string') {
    return errorJson(400, 'template_invalid', 'template_invalid');
  }
  const template = String(body.template ?? '');
  if (template.length > 500) return errorJson(400, 'template_too_long', 'template_too_long');
  // Optional real listing of the seller's own for a faithful preview;
  // a foreign/other seller's listing is a 404, never rendered.
  let sample: { title: string; price: number | null; city: string } = {
    title: 'مثال: سيارة للبيع', price: 50000, city: 'الرياض',
  };
  if (body.listing_id !== undefined && body.listing_id !== null) {
    if (typeof body.listing_id !== 'string' || body.listing_id.length > 128) {
      return errorJson(400, 'listing_id_invalid', 'listing_id_invalid');
    }
    const row = await actor.db.prepare(
      'SELECT l.title, l.price_minor, loc.name_ar AS city_name FROM listings l ' +
      'LEFT JOIN locations loc ON loc.id = l.city_id AND loc.country_code = l.country_code ' +
      'WHERE l.id = ? AND l.country_code = ? AND l.seller_id = ? AND l.deleted_at IS NULL',
    ).bind(body.listing_id, actor.user.country_code, actor.user.id)
      .first<{ title: string; price_minor: number | null; city_name: string | null }>();
    if (!row) return listingNotFound();
    sample = {
      title: row.title,
      price: row.price_minor === null ? null : row.price_minor / 100,
      city: row.city_name ?? '',
    };
  }
  return jsonNoStore({ preview: renderAutoReply(template, sample) });
}

// --- Bulk import ------------------------------------------------------------
interface ResolvedBulkRow extends BulkRow {
  category_id: string | null;
  city_id: string | null;
  region_id: string | null;
  existing_listing_id: string | null;
  existing_status: string | null;
  planned: string;
}

async function prepareBulkRows(
  actor: Actor, body: Record<string, unknown>,
): Promise<{ rows: ResolvedBulkRow[]; preview: ReturnType<typeof bulkPreview> } | { error: Response }> {
  const feed = parseBulkFeed(body);
  if ('error' in feed) return { error: errorJson(400, feed.error, feed.error) };
  const preview = bulkPreview(feed.rows);
  const country = actor.user.country_code;
  const { results: categories } = await actor.db.prepare(
    'SELECT id, parent_id, slug FROM categories WHERE country_code = ? AND is_active = 1',
  ).bind(country).all<{ id: string; parent_id: string | null; slug: string }>();
  const catBySlug = new Map(categories.map((c) => [c.slug, c]));
  const catById = new Map(categories.map((c) => [c.id, c]));
  // Bulk city resolves to adm2 cities only (real seed levels); a
  // region/district/village name must not pose as the listing city.
  const { results: locations } = await actor.db.prepare(
    'SELECT c.id, c.slug, c.name_ar, c.name_en, c.parent_id, ' +
    'p.level AS parent_level FROM locations c ' +
    'LEFT JOIN locations p ON p.id = c.parent_id ' +
    'AND p.country_code = c.country_code ' +
    "WHERE c.country_code = ? AND c.is_active = 1 AND c.level = 'adm2' LIMIT 20000",
  ).bind(country).all<{ id: string; slug: string; name_ar: string;
    name_en: string | null; parent_id: string | null; parent_level: string | null }>();
  const locByKey = new Map<string, string>();
  const regionByCity = new Map<string, string | null>();
  for (const loc of locations) {
    locByKey.set(loc.id, loc.id);
    locByKey.set(loc.slug, loc.id);
    locByKey.set(normalizeArabic(loc.name_ar).trim(), loc.id);
    if (loc.name_en) locByKey.set(loc.name_en.toLowerCase(), loc.id);
    regionByCity.set(loc.id, loc.parent_level === 'adm1' ? loc.parent_id : null);
  }
  const externalIds = preview.rows.map((r) => r.external_id).filter(Boolean);
  const existingByExternal = new Map<string, { id: string; status: string }>();
  if (externalIds.length) {
    const placeholders = externalIds.map(() => '?').join(', ');
    const { results } = await actor.db.prepare(
      'SELECT id, status, bulk_external_id FROM listings WHERE seller_id = ? ' +
      `AND country_code = ? AND deleted_at IS NULL AND bulk_external_id IN (${placeholders})`,
    ).bind(actor.user.id, country, ...externalIds)
      .all<{ id: string; status: string; bulk_external_id: string }>();
    for (const row of results) {
      existingByExternal.set(row.bulk_external_id, { id: row.id, status: row.status });
    }
  }
  const rows: ResolvedBulkRow[] = preview.rows.map((row) => {
    const errors = [...row.errors];
    let categoryId: string | null = null;
    let cityId: string | null = null;
    if (row.action === 'upsert') {
      const sub = row.subcategory
        ? catBySlug.get(row.subcategory) ?? catById.get(row.subcategory) : undefined;
      const cat = catBySlug.get(row.category) ?? catById.get(row.category);
      if (row.subcategory && !sub) errors.push('subcategory_not_in_country');
      else if (!cat && !sub) errors.push('category_not_in_country');
      else categoryId = (sub ?? cat)!.id;
      if (!row.city) errors.push('city_required');
      else {
        cityId = locByKey.get(row.city) ??
          locByKey.get(normalizeArabic(row.city).trim()) ??
          locByKey.get(row.city.toLowerCase()) ?? null;
        if (!cityId) errors.push('city_not_in_country');
      }
    }
    const existing = existingByExternal.get(row.external_id) ?? null;
    return {
      ...row,
      errors: [...new Set(errors)],
      valid: errors.length === 0,
      category_id: categoryId,
      city_id: cityId,
      region_id: cityId ? (regionByCity.get(cityId) ?? null) : null,
      existing_listing_id: existing?.id ?? null,
      existing_status: existing?.status ?? null,
      planned: row.action === 'delete' ? 'delete' : existing ? 'update' : 'create',
    };
  });
  return { rows, preview };
}

async function bulkImportPreview(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', '/api/seller/bulk-import/preview',
  );
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request, 2_100_000);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const prepared = await prepareBulkRows(actor, body);
  if ('error' in prepared) return prepared.error;
  const rows = prepared.rows;
  return jsonNoStore({
    country_code: actor.user.country_code,
    rows: rows.map((r) => ({
      index: r.index, external_id: r.external_id, action: r.action,
      title: r.title, description: r.description, price: r.price,
      category: r.category, subcategory: r.subcategory, city: r.city,
      district: r.district, images: r.images, custom_fields: r.custom_fields,
      errors: r.errors, valid: r.valid,
      existing_listing_id: r.existing_listing_id, planned: r.planned,
    })),
    total: rows.length,
    valid: rows.filter((r) => r.valid).length,
    invalid: rows.filter((r) => !r.valid).length,
    duplicate_external_ids: prepared.preview.duplicate_external_ids,
    note: 'المعاينة لا تنشر شيئًا؛ عند التنفيذ يمر كل صف بنفس بوابات النشر والإشراف العادية',
  });
}

async function bulkImportCommit(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', '/api/seller/bulk-import/commit',
  );
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request, 2_100_000);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const prepared = await prepareBulkRows(actor, body);
  if ('error' in prepared) return prepared.error;
  const country = actor.user.country_code;
  const currencyRow = await actor.db.prepare(
    'SELECT currency_code FROM countries WHERE code = ? AND is_active = 1',
  ).bind(country).first<{ currency_code: string }>();
  if (!currencyRow) return dbNotConfigured();
  const results: Record<string, unknown>[] = [];
  for (const row of prepared.rows) {
    const entry: Record<string, unknown> = {
      external_id: row.external_id, action: row.action,
    };
    if (!row.valid) {
      entry.status = 'invalid';
      entry.errors = row.errors;
      results.push(entry);
      continue;
    }
    const now = Date.now();
    try {
      if (row.action === 'delete') {
        if (!row.existing_listing_id) {
          entry.status = 'not_found';
        } else {
          await actor.db.prepare(
            "UPDATE listings SET status = 'deleted', deleted_at = ?, updated_at = ?, " +
            'version = version + 1 WHERE id = ? AND seller_id = ? AND country_code = ? ' +
            'AND deleted_at IS NULL',
          ).bind(now, now, row.existing_listing_id, actor.user.id, country).run();
          entry.status = 'deleted';
          entry.listing_id = row.existing_listing_id;
        }
      } else if (row.existing_listing_id) {
        // Content edits of a live listing re-enter moderation
        // (bait-and-switch guard, same rule as the edit route).
        const nextStatus = statusAfterEdit(row.existing_status ?? 'active', [
          'title', 'description', 'category_id', 'city_id',
        ]);
        const attrs = { ...row.custom_fields };
        if (row.images.length) attrs.images = row.images;
        await actor.db.prepare(
          'UPDATE listings SET title = ?, description = ?, title_norm = ?, desc_norm = ?, ' +
          'price_minor = ?, price_type = ?, category_id = ?, city_id = ?, ' +
          'region_id = ?, district_id = NULL, attrs_json = ?, ' +
          'status = ?, updated_at = ?, version = version + 1 ' +
          'WHERE id = ? AND seller_id = ? AND country_code = ? AND deleted_at IS NULL',
        ).bind(
          row.title, row.description,
          normalizeArabic(row.title), normalizeArabic(row.description),
          row.price === null ? null : Math.round(row.price * 100),
          row.price === null ? 'on_request' : 'fixed',
          row.category_id, row.city_id, row.region_id, JSON.stringify(attrs),
          nextStatus, now, row.existing_listing_id, actor.user.id, country,
        ).run();
        entry.status = 'updated';
        entry.listing_id = row.existing_listing_id;
        entry.moderation = nextStatus;
      } else {
        const id = crypto.randomUUID();
        const slugTokens = tokenize(row.title).slice(0, 8).join('-').slice(0, 60);
        const slug = `${slugTokens ? `${slugTokens}-` : ''}${id.slice(0, 8)}`;
        const attrs = { ...row.custom_fields };
        if (row.images.length) attrs.images = row.images;
        if (row.district) attrs.district = row.district;
        await actor.db.prepare(
          'INSERT INTO listings (id, country_code, seller_id, category_id, city_id, ' +
          'region_id, slug, ' +
          'title, description, title_norm, desc_norm, price_minor, currency_code, ' +
          'price_type, status, attrs_json, contact_hidden, show_phone, sort_at, ' +
          'bulk_external_id, created_at, updated_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)',
        ).bind(
          id, country, actor.user.id, row.category_id, row.city_id, row.region_id, slug,
          row.title, row.description,
          normalizeArabic(row.title), normalizeArabic(row.description),
          row.price === null ? null : Math.round(row.price * 100),
          currencyRow.currency_code,
          row.price === null ? 'on_request' : 'fixed',
          'pending_review', JSON.stringify(attrs), now,
          row.external_id, now, now,
        ).run();
        entry.status = 'created';
        entry.listing_id = id;
        entry.moderation = 'pending_review';
      }
    } catch {
      entry.status = 'rejected';
      entry.error = 'row_rejected';
    }
    results.push(entry);
  }
  const count = (status: string) => results.filter((r) => r.status === status).length;
  return jsonNoStore({
    country_code: country,
    results,
    created: count('created'),
    updated: count('updated'),
    deleted: count('deleted'),
    rejected: count('rejected') + count('invalid'),
  });
}

// --- Seller dashboard / analytics / trade-ins -------------------------------
async function optionalCount(
  db: D1Database, sql: string, binds: unknown[],
): Promise<number | null> {
  try {
    const row = await db.prepare(sql).bind(...binds).first<{ n: number }>();
    return row?.n ?? 0;
  } catch { return null; }
}

async function sellerDashboard(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/seller/dashboard');
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, url.searchParams.get('country_code'));
  if (guard) return guard;
  const country = actor.user.country_code;
  const now = Date.now();
  const soon = now + 3 * 86400_000;
  const agg = await actor.db.prepare(
    'SELECT COUNT(*) AS total, ' +
    "SUM(CASE WHEN status = 'active' AND (expires_at IS NULL OR expires_at > ?) THEN 1 ELSE 0 END) AS active, " +
    "SUM(CASE WHEN status = 'pending_review' THEN 1 ELSE 0 END) AS pending, " +
    "SUM(CASE WHEN status = 'paused' THEN 1 ELSE 0 END) AS paused, " +
    "SUM(CASE WHEN status = 'sold' THEN 1 ELSE 0 END) AS sold, " +
    "SUM(CASE WHEN status = 'expired' OR (status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?) THEN 1 ELSE 0 END) AS expired, " +
    "SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected, " +
    "SUM(CASE WHEN status IN ('draft', 'hidden') THEN 1 ELSE 0 END) AS other, " +
    'COALESCE(SUM(view_count), 0) AS views_total, ' +
    "COALESCE(SUM(CASE WHEN status = 'active' AND (expires_at IS NULL OR expires_at > ?) THEN view_count ELSE 0 END), 0) AS views_active, " +
    "COALESCE(SUM(CASE WHEN status = 'active' AND (expires_at IS NULL OR expires_at > ?) THEN favorite_count ELSE 0 END), 0) AS favorites_active, " +
    "SUM(CASE WHEN status = 'active' AND boosted_until IS NOT NULL AND boosted_until > ? " +
    'AND (expires_at IS NULL OR expires_at > ?) THEN 1 ELSE 0 END) AS featured_active, ' +
    "SUM(CASE WHEN status = 'active' AND expires_at IS NOT NULL AND expires_at > ? AND expires_at <= ? THEN 1 ELSE 0 END) AS expiring_soon, " +
    "SUM(CASE WHEN status = 'active' AND (expires_at IS NULL OR expires_at > ?) AND sort_at < ? THEN 1 ELSE 0 END) AS reconfirm_due " +
    'FROM listings WHERE seller_id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(now, now, now, now, now, now, now, soon, now, now - 86400_000, actor.user.id, country)
    .first<Record<string, number | null>>();
  const num = (v: number | null | undefined) => v ?? 0;

  // Quality: deterministic completeness score over own live-ish rows.
  const { results: qualityRows } = await actor.db.prepare(
    'SELECT l.title, l.description, l.price_minor, l.attrs_json, l.lat, l.lng, ' +
    '(SELECT COUNT(*) FROM media_assets m WHERE m.listing_id = l.id ' +
    "AND m.country_code = l.country_code AND m.status = 'ready' AND m.deleted_at IS NULL) AS media_count " +
    'FROM listings l WHERE l.seller_id = ? AND l.country_code = ? ' +
    "AND l.status IN ('active', 'pending_review', 'paused') AND l.deleted_at IS NULL LIMIT 1000",
  ).bind(actor.user.id, country).all<{
    title: string; description: string; price_minor: number | null;
    attrs_json: string; lat: number | null; lng: number | null; media_count: number;
  }>();
  const scores = qualityRows.map((r) => qualityScore(r));

  const { results: expiring } = await actor.db.prepare(
    'SELECT id, title, expires_at FROM listings WHERE seller_id = ? AND country_code = ? ' +
    "AND status = 'active' AND deleted_at IS NULL AND expires_at IS NOT NULL " +
    'AND expires_at > ? AND expires_at <= ? ORDER BY expires_at ASC, id ASC LIMIT 5',
  ).bind(actor.user.id, country, now, soon)
    .all<{ id: string; title: string; expires_at: number }>();
  const { results: reconfirm } = await actor.db.prepare(
    'SELECT id, title, expires_at, sort_at FROM listings WHERE seller_id = ? ' +
    "AND country_code = ? AND status = 'active' AND deleted_at IS NULL " +
    'AND (expires_at IS NULL OR expires_at > ?) AND sort_at < ? ' +
    'ORDER BY sort_at ASC, id ASC LIMIT 5',
  ).bind(actor.user.id, country, now, now - 86400_000)
    .all<{ id: string; title: string; expires_at: number | null; sort_at: number }>();
  const { results: rejected } = await actor.db.prepare(
    'SELECT id, title, moderation_reason, moderated_at FROM listings ' +
    'WHERE seller_id = ? AND country_code = ? AND deleted_at IS NULL ' +
    "AND status = 'rejected' ORDER BY moderated_at DESC, created_at DESC LIMIT 5",
  ).bind(actor.user.id, country).all<{
    id: string; title: string; moderation_reason: string | null;
    moderated_at: number | null;
  }>();

  const chatAgg = await actor.db.prepare(
    'SELECT COUNT(DISTINCT c.id) AS conversations, ' +
    '(SELECT COUNT(*) FROM messages m JOIN conversation_participants cp2 ' +
    'ON cp2.conversation_id = m.conversation_id AND cp2.user_id = ? ' +
    'WHERE m.country_code = ? AND m.sender_id <> ? AND m.seq > cp2.last_read_seq ' +
    'AND m.deleted_for_all_at IS NULL) AS unread ' +
    'FROM conversations c JOIN conversation_participants cp ' +
    'ON cp.conversation_id = c.id AND cp.user_id = ? AND cp.left_at IS NULL ' +
    'WHERE c.country_code = ?',
  ).bind(actor.user.id, country, actor.user.id, actor.user.id, country)
    .first<{ conversations: number; unread: number }>();

  const { results: reportRows } = await actor.db.prepare(
    'SELECT r.status AS status, COUNT(*) AS n FROM reports r ' +
    'JOIN listings l ON l.id = r.target_id AND l.country_code = r.country_code ' +
    "WHERE r.country_code = ? AND r.target_type = 'listing' AND l.seller_id = ? " +
    'GROUP BY r.status',
  ).bind(country, actor.user.id).all<{ status: string; n: number }>();
  const reports = { total: 0, open: 0, action_taken: 0, no_violation: 0, closed: 0 };
  for (const row of reportRows) {
    reports.total += row.n;
    if (row.status === 'open' || row.status === 'reviewing') reports.open += row.n;
    else if (row.status === 'actioned') reports.action_taken += row.n;
    else if (row.status === 'dismissed') reports.no_violation += row.n;
  }

  // Offers/appeals tables belong to other slices; when absent the counts
  // are labelled unavailable instead of pretending to be real zeros.
  const offersTotal = await optionalCount(actor.db,
    'SELECT COUNT(*) AS n FROM listing_offers WHERE seller_id = ? AND country_code = ?',
    [actor.user.id, country]);
  const offersByStatus = async (status: string) => offersTotal === null ? 0
    : (await optionalCount(actor.db,
      'SELECT COUNT(*) AS n FROM listing_offers WHERE seller_id = ? AND country_code = ? AND status = ?',
      [actor.user.id, country, status])) ?? 0;
  const appealsPending = await optionalCount(actor.db,
    "SELECT COUNT(*) AS n FROM listing_appeals WHERE user_id = ? AND country_code = ? AND status = 'pending'",
    [actor.user.id, country]);

  const coinsRow = await actor.db.prepare(
    'SELECT COALESCE(SUM(delta), 0) AS balance FROM coins_ledger ' +
    'WHERE user_id = ? AND country_code = ?',
  ).bind(actor.user.id, country).first<{ balance: number }>();

  return jsonNoStore({
    country_code: country,
    generated_at: new Date(now).toISOString(),
    listings: {
      total: num(agg?.total),
      active: num(agg?.active),
      pending: num(agg?.pending),
      paused: num(agg?.paused),
      sold: num(agg?.sold),
      expired: num(agg?.expired),
      rejected: num(agg?.rejected),
      other: num(agg?.other),
      views_total: num(agg?.views_total),
      views_active: num(agg?.views_active),
      favorites_active: num(agg?.favorites_active),
      quality: {
        average: scores.length
          ? Math.round((scores.reduce((s, v) => s + v, 0) / scores.length) * 10) / 10
          : null,
        scored: scores.length,
        unscored: 0,
        basis: 'listing_completeness',
      },
      featured_active: num(agg?.featured_active),
      expiring_soon_count: num(agg?.expiring_soon),
      reconfirm_due_count: num(agg?.reconfirm_due),
    },
    offers: {
      total: offersTotal ?? 0,
      pending: await offersByStatus('pending'),
      countered: await offersByStatus('countered'),
      accepted: await offersByStatus('accepted'),
      rejected: await offersByStatus('rejected'),
      expired: await offersByStatus('expired'),
      actionable: (await offersByStatus('pending')) + (await offersByStatus('countered')),
      available: offersTotal !== null,
    },
    chats: {
      conversations: chatAgg?.conversations ?? 0,
      unread: chatAgg?.unread ?? 0,
    },
    coins: {
      balance: coinsRow?.balance ?? 0,
      level: null,
      featured_active: num(agg?.featured_active),
      featured_limit: null,
    },
    reports_on_my_listings: reports,
    appeals: { pending: appealsPending ?? 0, available: appealsPending !== null },
    action_lists: {
      expiring_soon: expiring.map((r) => ({
        id: r.id, title: r.title,
        expires_at: new Date(r.expires_at).toISOString(),
        days_left: Math.max(0, Math.ceil((r.expires_at - now) / 86400_000)),
      })),
      reconfirm_due: reconfirm.map((r) => ({
        id: r.id, title: r.title,
        expires_at: r.expires_at === null ? null : new Date(r.expires_at).toISOString(),
        sort_at: r.sort_at,
      })),
      rejected: rejected.map((r) => ({
        id: r.id, title: r.title,
        rejection_reason_code: r.moderation_reason,
        rejected_at: r.moderated_at === null
          ? null : new Date(r.moderated_at).toISOString(),
      })),
    },
  });
}

async function sellerAnalytics(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/seller/analytics');
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, url.searchParams.get('country_code'));
  if (guard) return guard;
  const daysRaw = url.searchParams.get('days');
  let days = 30;
  if (daysRaw !== null && daysRaw.trim() !== '') {
    if (!/^\d+$/.test(daysRaw.trim())) {
      return errorJson(400, 'days_invalid', 'days_invalid');
    }
    days = Math.max(1, Math.min(Number(daysRaw), 90));
  }
  const country = actor.user.country_code;
  const now = Date.now();
  const since = now - days * 86400_000;
  // Own data only, three real sources: impressions/coalesced events,
  // the view-counter ledger, and contact reveals. No backfilled estimates.
  const events: { kind: string; count: number; created_at: number }[] = [];
  const { results: sellerEvents } = await actor.db.prepare(
    'SELECT kind, count, created_at FROM seller_events ' +
    'WHERE seller_id = ? AND country_code = ? AND created_at >= ? ' +
    'ORDER BY created_at ASC LIMIT 50000',
  ).bind(actor.user.id, country, since)
    .all<{ kind: string; count: number; created_at: number }>();
  events.push(...sellerEvents);
  const { results: viewEvents } = await actor.db.prepare(
    "SELECT e.created_at AS created_at FROM listing_counter_events e " +
    'JOIN listings l ON l.id = e.listing_id AND l.country_code = e.country_code ' +
    "WHERE e.country_code = ? AND e.kind = 'view' AND l.seller_id = ? " +
    'AND e.created_at >= ? ORDER BY e.created_at ASC LIMIT 50000',
  ).bind(country, actor.user.id, since).all<{ created_at: number }>();
  for (const e of viewEvents) events.push({ kind: 'views', count: 1, created_at: e.created_at });
  const { results: contactEvents } = await actor.db.prepare(
    'SELECT r.created_at AS created_at FROM listing_contact_reveals r ' +
    'JOIN listings l ON l.id = r.listing_id AND l.country_code = r.country_code ' +
    'WHERE r.country_code = ? AND l.seller_id = ? AND r.created_at >= ? ' +
    'ORDER BY r.created_at ASC LIMIT 50000',
  ).bind(country, actor.user.id, since).all<{ created_at: number }>();
  for (const e of contactEvents) {
    events.push({ kind: 'contacts', count: 1, created_at: e.created_at });
  }
  const series = dailySeries(events, days, now);
  const totals = {
    impressions: series.reduce((s, d) => s + d.impressions, 0),
    views: series.reduce((s, d) => s + d.views, 0),
    contacts: series.reduce((s, d) => s + d.contacts, 0),
  };
  const active = await actor.db.prepare(
    "SELECT COUNT(*) AS n FROM listings WHERE seller_id = ? AND country_code = ? " +
    "AND status = 'active' AND deleted_at IS NULL " +
    'AND (expires_at IS NULL OR expires_at > ?)',
  ).bind(actor.user.id, country, now).first<{ n: number }>();
  return jsonNoStore({
    country_code: country,
    days,
    series,
    totals,
    active_listings: active?.n ?? 0,
    note: 'الانطباعات تُسجّل من تاريخ إطلاق الميزة — لا بيانات مُقدّرة بأثر رجعي',
  });
}

async function sellerTradeIns(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/seller/trade-ins');
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, url.searchParams.get('country_code'));
  if (guard) return guard;
  const { results } = await actor.db.prepare(
    'SELECT id, listing_id, buyer_id, trade_in_title, message, ' +
    'listing_price_minor, trade_in_value_minor, estimated_difference_minor, ' +
    'status, created_at FROM trade_ins WHERE seller_id = ? AND country_code = ? ' +
    'ORDER BY created_at DESC, id DESC LIMIT 50',
  ).bind(actor.user.id, actor.user.country_code).all<Record<string, unknown>>();
  return jsonNoStore({
    country_code: actor.user.country_code,
    items: results.map((r) => ({
      ...r,
      country_code: actor.user.country_code,
      created_at: new Date(Number(r.created_at)).toISOString(),
      label: 'فرق تقديري: قيمة الاستبدال كما صرّح بها المشتري، والتقييم النهائي بعد المعاينة — المنصة لا تحتجز أي مبلغ',
    })),
  });
}

// --- Scheduled renew (free) + showcase (earned coins) -----------------------
async function scheduledRenew(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', '/api/seller/scheduled-renew',
  );
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  if (typeof body.listing_id !== 'string' || body.listing_id.trim() === '' ||
      body.listing_id.length > 128) {
    return errorJson(400, 'listing_id_invalid', 'listing_id_invalid');
  }
  const parsed = validateSchedule(body.run_at);
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
  const country = actor.user.country_code;
  const listing = await actor.db.prepare(
    'SELECT id, status FROM listings WHERE id = ? AND seller_id = ? ' +
    'AND country_code = ? AND deleted_at IS NULL',
  ).bind(body.listing_id, actor.user.id, country)
    .first<{ id: string; status: string }>();
  if (!listing) return listingNotFound();
  if (listing.status === 'deleted' || listing.status === 'rejected') {
    return errorJson(409, 'listing_not_renewable', 'listing_not_renewable');
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  const inserted = await actor.db.prepare(
    'INSERT OR IGNORE INTO scheduled_renews ' +
    '(id, user_id, country_code, listing_id, run_at, status, created_at) ' +
    "VALUES (?, ?, ?, ?, ?, 'scheduled', ?)",
  ).bind(id, actor.user.id, country, body.listing_id, parsed.value, now).run();
  const duplicate = (inserted.meta?.changes ?? 0) === 0;
  const row = await actor.db.prepare(
    'SELECT id, run_at, status, created_at FROM scheduled_renews ' +
    'WHERE user_id = ? AND country_code = ? AND listing_id = ? AND run_at = ?',
  ).bind(actor.user.id, country, body.listing_id, parsed.value)
    .first<{ id: string; run_at: number; status: string; created_at: number }>();
  return jsonNoStore({
    id: row?.id ?? id,
    user_id: actor.user.id,
    listing_id: body.listing_id,
    country_code: country,
    run_at: new Date(parsed.value).toISOString(),
    status: row?.status ?? 'scheduled',
    created_at: new Date(row?.created_at ?? now).toISOString(),
    charged_coins: 0,
    duplicate,
    note: 'التجديد مجاني دائمًا — الجدولة أتمتة مجانية له',
  });
}

async function sellerShowcase(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'publish', '/api/seller/showcase');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const parsed = validateShowcase(body);
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
  const { listingIds, idempotencyKey } = parsed.value;
  const country = actor.user.country_code;
  const now = Date.now();
  const placeholders = listingIds.map(() => '?').join(', ');
  const { results: rows } = await actor.db.prepare(
    'SELECT id, showcase_until FROM listings WHERE id IN (' + placeholders + ') ' +
    "AND seller_id = ? AND country_code = ? AND status = 'active' " +
    'AND deleted_at IS NULL AND (expires_at IS NULL OR expires_at > ?)',
  ).bind(...listingIds, actor.user.id, country, now)
    .all<{ id: string; showcase_until: number | null }>();
  if (rows.length !== listingIds.length) {
    return errorJson(400, 'showcase_listings_invalid', 'showcase_listings_invalid');
  }
  // Earned-coins spend gate: verified account + an approved (active)
  // listing. Admins bypass like legacy; nobody can buy coins.
  if (actor.user.role !== 'admin') {
    const reasons: string[] = [];
    if (!actor.user.email_verified_at && !actor.user.phone_verified_at) {
      reasons.push('not_verified');
    }
    if (!rows.length) reasons.push('no_approved_listing');
    if (reasons.length) {
      return errorJson(403, 'coins_spend_locked', 'coins_spend_locked', {
        message: 'لا يمكن صرف الـCoins قبل توثيق الحساب ونشر إعلان معتمد',
        reasons,
      });
    }
  }
  const refHash = (await sha256Hex(listingIds.join(','))).slice(0, 32);
  const existing = await actor.db.prepare(
    'SELECT id, ref_id, balance_after FROM coins_ledger WHERE idempotency_key = ?',
  ).bind(idempotencyKey)
    .first<{ id: string; ref_id: string | null; balance_after: number }>();
  const until = now + SHOWCASE_DAYS * 86400_000;
  if (existing) {
    if (existing.ref_id !== refHash) {
      return errorJson(409, 'idempotency_key_reused', 'idempotency_key_reused');
    }
    const currentUntil = Math.max(
      ...rows.map((r) => r.showcase_until ?? 0), 0,
    );
    return jsonNoStore({
      ok: true, duplicate: true, charged_coins: 0,
      showcase_until: currentUntil
        ? new Date(currentUntil).toISOString() : new Date(until).toISOString(),
      listing_ids: listingIds,
      balance: existing.balance_after,
      note: 'عملات مكتسبة فقط — لا تُشترى بالمال',
    });
  }
  const balanceRow = await actor.db.prepare(
    'SELECT COALESCE(SUM(delta), 0) AS balance FROM coins_ledger ' +
    'WHERE user_id = ? AND country_code = ?',
  ).bind(actor.user.id, country).first<{ balance: number }>();
  const balance = balanceRow?.balance ?? 0;
  if (balance < SHOWCASE_COIN_COST) {
    return errorJson(409, 'insufficient_coins', 'insufficient_coins', {
      balance, cost: SHOWCASE_COIN_COST,
    });
  }
  const ledgerId = crypto.randomUUID();
  try {
    await actor.db.batch([
      actor.db.prepare(
        'INSERT INTO coins_ledger (id, user_id, country_code, delta, balance_after, ' +
        'reason, ref_type, ref_id, idempotency_key, created_at) ' +
        "VALUES (?, ?, ?, ?, ?, 'feature_spend', 'seller_showcase', ?, ?, ?)",
      ).bind(
        ledgerId, actor.user.id, country, -SHOWCASE_COIN_COST,
        balance - SHOWCASE_COIN_COST, refHash, idempotencyKey, now,
      ),
      actor.db.prepare(
        'UPDATE listings SET showcase_until = ?, ' +
        'boosted_until = MAX(COALESCE(boosted_until, 0), ?), updated_at = ? ' +
        'WHERE id IN (' + placeholders + ') AND seller_id = ? AND country_code = ?',
      ).bind(until, until, now, ...listingIds, actor.user.id, country),
    ]);
  } catch {
    // Unique idempotency race: the winner's row is the answer.
    const winner = await actor.db.prepare(
      'SELECT ref_id, balance_after FROM coins_ledger WHERE idempotency_key = ?',
    ).bind(idempotencyKey).first<{ ref_id: string | null; balance_after: number }>();
    if (winner && winner.ref_id === refHash) {
      return jsonNoStore({
        ok: true, duplicate: true, charged_coins: 0,
        showcase_until: new Date(until).toISOString(),
        listing_ids: listingIds, balance: winner.balance_after,
        note: 'عملات مكتسبة فقط — لا تُشترى بالمال',
      });
    }
    return errorJson(409, 'idempotency_key_reused', 'idempotency_key_reused');
  }
  return jsonNoStore({
    ok: true, duplicate: false, charged_coins: SHOWCASE_COIN_COST,
    showcase_until: new Date(until).toISOString(),
    listing_ids: listingIds,
    balance: balance - SHOWCASE_COIN_COST,
    note: 'عملات مكتسبة فقط — لا تُشترى بالمال',
  });
}

// --- Seller response time -----------------------------------------------------
async function sellerResponseTime(
  request: Request, env: Env, url: URL, sellerId: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const seller = await db.prepare(
    'SELECT id FROM users WHERE id = ? AND country_code = ? ' +
    "AND status = 'active' AND deleted_at IS NULL",
  ).bind(sellerId, country).first<{ id: string }>();
  if (!seller) return sellerNotFound();
  const viewerId = await optionalViewerId(request, env);
  if (viewerId && viewerId !== sellerId &&
      await blockedBetween(db, viewerId, sellerId, country)) {
    return sellerNotFound();
  }
  const { results: convos } = await db.prepare(
    'SELECT c.id AS id FROM conversations c ' +
    'JOIN conversation_participants cp ON cp.conversation_id = c.id ' +
    'AND cp.user_id = ? WHERE c.country_code = ? ' +
    'ORDER BY c.last_message_at DESC, c.id DESC LIMIT 200',
  ).bind(sellerId, country).all<{ id: string }>();
  const convoIds = convos.map((c) => c.id);
  let samples: number[] = [];
  if (convoIds.length) {
    const placeholders = convoIds.map(() => '?').join(', ');
    const { results: participants } = await db.prepare(
      'SELECT conversation_id, user_id FROM conversation_participants ' +
      `WHERE conversation_id IN (${placeholders})`,
    ).bind(...convoIds).all<{ conversation_id: string; user_id: string }>();
    const counterpartIds = [...new Set(
      participants.map((p) => p.user_id).filter((id) => id !== sellerId),
    )];
    const excluded = new Set<string>();
    if (counterpartIds.length) {
      const ph = counterpartIds.map(() => '?').join(', ');
      const { results: bad } = await db.prepare(
        'SELECT id FROM users WHERE id IN (' + ph + ') AND ' +
        "(status <> 'active' OR deleted_at IS NOT NULL OR country_code <> ?)",
      ).bind(...counterpartIds, country).all<{ id: string }>();
      for (const row of bad) excluded.add(row.id);
      const { results: blocks } = await db.prepare(
        'SELECT blocker_id, blocked_id FROM blocks WHERE country_code = ? AND ' +
        '((blocker_id = ? AND blocked_id IN (' + ph + ')) OR ' +
        '(blocked_id = ? AND blocker_id IN (' + ph + ')))',
      ).bind(country, sellerId, ...counterpartIds, sellerId, ...counterpartIds)
        .all<{ blocker_id: string; blocked_id: string }>();
      for (const row of blocks) {
        excluded.add(row.blocker_id === sellerId ? row.blocked_id : row.blocker_id);
      }
    }
    const byConvo = new Map<string, string[]>();
    for (const p of participants) {
      if (!byConvo.has(p.conversation_id)) byConvo.set(p.conversation_id, []);
      byConvo.get(p.conversation_id)!.push(p.user_id);
    }
    for (const [convoId, parties] of byConvo) {
      if (parties.some((id) => id !== sellerId && excluded.has(id))) {
        byConvo.delete(convoId);
      }
    }
    const keptIds = [...byConvo.keys()];
    if (keptIds.length) {
      const ph = keptIds.map(() => '?').join(', ');
      // Oldest-first scan: truncation can only lose a sample, never
      // shorten one (legacy batch-2 rule).
      const { results: messages } = await db.prepare(
        'SELECT conversation_id, sender_id, created_at FROM messages ' +
        `WHERE country_code = ? AND conversation_id IN (${ph}) ` +
        'AND deleted_for_all_at IS NULL ORDER BY created_at ASC, id ASC LIMIT 5000',
      ).bind(country, ...keptIds)
        .all<{ conversation_id: string; sender_id: string; created_at: number }>();
      samples = firstResponseMinutes(messages, sellerId, byConvo);
    }
  }
  const summary = responseTimeSummary(samples);
  const headers = publicCacheHeaders(country, explicit);
  if (!summary) {
    return json({
      seller_id: sellerId, country_code: country,
      median_minutes: null, bucket: null,
      samples: samples.length, reason: 'insufficient_samples',
    }, 200, headers);
  }
  return json(
    { seller_id: sellerId, country_code: country, ...summary }, 200, headers,
  );
}

// --- AI helpers ---------------------------------------------------------------
const providerAbsent = (feature: string): Response =>
  errorJson(501, 'provider_not_configured', 'provider_not_configured', {
    feature, configured: false,
  });

async function aiPriceBadge(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const now = Date.now();
  const subject = await db.prepare(
    'SELECT id, category_id, price_minor, currency_code, price_type FROM listings ' +
    "WHERE id = ? AND country_code = ? AND status = 'active' AND deleted_at IS NULL " +
    'AND (expires_at IS NULL OR expires_at > ?)',
  ).bind(listingId, country, now).first<{
    id: string; category_id: string; price_minor: number | null;
    currency_code: string; price_type: string;
  }>();
  const headers = publicCacheHeaders(country, explicit);
  if (!subject || subject.price_minor === null || subject.price_minor <= 0 ||
      subject.price_type === 'free' || subject.price_type === 'on_request' ||
      subject.price_type === 'auction') {
    return json({ badge: null }, 200, headers);
  }
  const { results } = await db.prepare(
    'SELECT price_minor FROM listings WHERE country_code = ? AND category_id = ? ' +
    "AND status = 'active' AND deleted_at IS NULL " +
    'AND (expires_at IS NULL OR expires_at > ?) AND id <> ? ' +
    'AND price_minor IS NOT NULL AND price_minor > 0 AND currency_code = ? ' +
    "AND price_type IN ('fixed', 'negotiable') " +
    'ORDER BY created_at DESC, id DESC LIMIT 200',
  ).bind(country, subject.category_id, now, listingId, subject.currency_code)
    .all<{ price_minor: number }>();
  return json(
    priceBadge(subject.price_minor, results.map((r) => r.price_minor)),
    200, headers,
  );
}

async function aiTranscribe(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/ai/transcribe');
  if (!isActor(actor)) return actor.error;
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return errorJson(400, 'audio_required', 'audio_required');
  }
  const audio = form.get('audio');
  if (!audio || typeof audio === 'string') {
    return errorJson(400, 'audio_required', 'audio_required');
  }
  const lang = form.get('lang');
  if (lang !== null && (typeof lang !== 'string' ||
      !/^[a-z]{2}(-[A-Z]{2})?$/.test(lang))) {
    return errorJson(400, 'lang_invalid', 'lang_invalid');
  }
  if (audio.size === 0) return errorJson(400, 'audio_empty', 'audio_empty');
  if (audio.size > 25 * 1024 * 1024) {
    return errorJson(413, 'audio_too_large', 'audio_too_large');
  }
  // No speech provider is wired in Workers yet (owner provider choice);
  // validated input still gets an honest 501, never invented text.
  return providerAbsent('ai_transcribe');
}

async function aiTranslate(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/ai/translate');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const parsed = validateTranslateInput(body);
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
  return providerAbsent('ai_translate');
}

async function aiImageSearch(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/ai/image-search');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request, 12_200_000);
  if (!body) return errorJson(400, 'image_invalid', 'image_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const parsed = validateImageSearchInput(body);
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
  return providerAbsent('ai_image_search');
}

async function aiSuggestCategory(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', '/api/ai/suggest-category',
  );
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const parsed = validateSuggestCategoryInput(body);
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
  const country = actor.user.country_code;
  const { results: categories } = await actor.db.prepare(
    'SELECT id, parent_id, slug, name_ar, name_en FROM categories ' +
    'WHERE country_code = ? AND is_active = 1 ORDER BY sort_order ASC, slug ASC',
  ).bind(country).all<{
    id: string; parent_id: string | null; slug: string;
    name_ar: string; name_en: string | null;
  }>();
  const suggestion = suggestCategory(parsed.value.title, categories, country);
  return jsonNoStore({
    ...suggestion,
    country_code: country,
    method: suggestion.category ? 'deterministic_taxonomy_match' : null,
  });
}

// --- Meta catalogs --------------------------------------------------------------
function metaParam(url: URL, name: string): string | null | 'invalid' {
  const value = url.searchParams.get(name);
  if (value === null || value.trim() === '') return null;
  if (value.length > 80) return 'invalid';
  return value.trim();
}

async function metaCatalog(
  request: Request, env: Env, url: URL, name: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const lang = url.searchParams.get('lang') ?? 'ar';
  if (!['ar', 'en', 'ur', 'hi', 'bn', 'fr'].includes(lang)) {
    return errorJson(400, 'lang_invalid', 'lang_invalid');
  }
  const brand = metaParam(url, 'brand');
  const model = metaParam(url, 'model');
  if (brand === 'invalid' || model === 'invalid') {
    return errorJson(400, 'param_too_long', 'param_too_long');
  }
  const payload = catalogPayload(name, {
    lang, brand, model, country: resolved.country,
  });
  if (!payload) return errorJson(404, 'catalog_not_found', 'catalog_not_found');
  return json(
    { ...payload, country_code: resolved.country },
    200,
    resolved.explicit
      ? { 'cache-control': 'public, max-age=300, stale-while-revalidate=600', 'x-country-code': resolved.country }
      : { 'cache-control': 'private, max-age=300', 'x-country-code': resolved.country },
  );
}

function metaBrandModel(
  request: Request, env: Env, url: URL, kind: string,
): Response {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const brand = metaParam(url, 'brand');
  if (brand === 'invalid') return errorJson(400, 'param_too_long', 'param_too_long');
  if (!brand) return errorJson(400, 'brand_required', 'brand_required');
  const headers = resolved.explicit
    ? { 'cache-control': 'public, max-age=300, stale-while-revalidate=600', 'x-country-code': resolved.country }
    : { 'cache-control': 'private, max-age=300', 'x-country-code': resolved.country };
  if (kind === 'car-models') {
    return json({ brand, models: carModels(brand), country_code: resolved.country }, 200, headers);
  }
  if (kind === 'phone-models') {
    return json({ brand, models: phoneModels(brand), country_code: resolved.country }, 200, headers);
  }
  const model = metaParam(url, 'model');
  if (model === 'invalid') return errorJson(400, 'param_too_long', 'param_too_long');
  if (!model) return errorJson(400, 'model_required', 'model_required');
  if (kind === 'car-trims') {
    return json(
      { brand, model, trims: carTrims(brand, model), country_code: resolved.country },
      200, headers,
    );
  }
  return json(
    { brand, model, ...phoneVariants(brand, model), country_code: resolved.country },
    200, headers,
  );
}

function metaLifecycle(request: Request, env: Env, url: URL): Response {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  return json(lifecycleBody(resolved.country), 200, {
    'cache-control': resolved.explicit ? 'public, max-age=60' : 'private, max-age=60',
    'x-country-code': resolved.country,
  });
}

function metaLegacyMap(request: Request, env: Env, url: URL): Response {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  return json(legacyMapPayload(), 200, {
    'cache-control': 'public, max-age=300, stale-while-revalidate=600',
    'x-country-code': resolved.country,
  });
}

// --- Locations ------------------------------------------------------------------
const LOCATION_COLUMNS =
  'id, country_code, parent_id, level, slug, name_ar, name_en, lat, lng, ' +
  'sort_order, is_active';

async function loadLocationPath(
  db: D1Database, country: string, locId: string,
): Promise<LocationRow[] | null> {
  const { results } = await db.prepare(
    `SELECT ${LOCATION_COLUMNS} FROM locations WHERE country_code = ? LIMIT 20000`,
  ).bind(country).all<LocationRow>();
  const byId = new Map(results.map((r) => [r.id, r]));
  const node = byId.get(locId);
  if (!node || node.is_active !== 1) return null;
  const path: LocationRow[] = [];
  const seen = new Set<string>();
  let current: LocationRow | undefined = node;
  while (current) {
    if (seen.has(current.id)) return null; // corrupt cycle: fail closed
    seen.add(current.id);
    if (current.is_active !== 1 || current.country_code !== country) return null;
    path.unshift(current);
    if (!current.parent_id) break;
    current = byId.get(current.parent_id);
    if (!current) return null; // broken chain: no partial breadcrumb
  }
  return path;
}

function locationLang(url: URL): string | null {
  const lang = url.searchParams.get('lang') ?? 'ar';
  return ['ar', 'en', 'ur', 'hi', 'bn', 'fr'].includes(lang) ? lang : null;
}

async function locationGet(
  request: Request, env: Env, url: URL, locId: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const lang = locationLang(url);
  if (!lang) return errorJson(400, 'lang_invalid', 'lang_invalid');
  const db = dbForCountry(env, resolved.country);
  if (!db) return dbNotConfigured();
  const path = await loadLocationPath(db, resolved.country, locId);
  if (!path) return locationNotFound();
  const node = path[path.length - 1]!;
  return json(
    locationView(node, path.map((r) => r.id), lang),
    200, publicCacheHeaders(resolved.country, resolved.explicit),
  );
}

async function locationPath(
  request: Request, env: Env, url: URL, locId: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const lang = locationLang(url);
  if (!lang) return errorJson(400, 'lang_invalid', 'lang_invalid');
  const db = dbForCountry(env, resolved.country);
  if (!db) return dbNotConfigured();
  const path = await loadLocationPath(db, resolved.country, locId);
  if (!path) return locationNotFound();
  return json(
    path.map((row, i) => locationView(row, path.slice(0, i + 1).map((r) => r.id), lang)),
    200, publicCacheHeaders(resolved.country, resolved.explicit),
  );
}

async function locationLocate(request: Request, env: Env, url: URL): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const parsed = parseLocateParams(url.searchParams);
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
  const db = dbForCountry(env, resolved.country);
  if (!db) return dbNotConfigured();
  const { lat, lng, lang } = parsed.value;
  const { results } = await db.prepare(
    `SELECT ${LOCATION_COLUMNS} FROM locations WHERE country_code = ? ` +
    'AND is_active = 1 AND lat IS NOT NULL AND lng IS NOT NULL ' +
    'AND NOT (lat = 0 AND lng = 0) LIMIT 20000',
  ).bind(resolved.country).all<LocationRow>();
  let nearest: LocationRow | null = null;
  let nearestKm = Infinity;
  for (const row of filterCountryRows(results, resolved.country) as LocationRow[]) {
    if (row.lat === null || row.lng === null) continue;
    const km = haversineKm(lat, lng, row.lat, row.lng);
    if (km < nearestKm) { nearestKm = km; nearest = row; }
  }
  // Exact GPS in the query: never shared-cache the answer.
  const headers = { 'cache-control': 'private, no-store', 'x-country-code': resolved.country };
  if (!nearest || nearestKm > LOCATE_MAX_KM) {
    return json(
      { detail: 'location_not_found', code: 'location_not_found' }, 404, headers,
    );
  }
  const path = await loadLocationPath(db, resolved.country, nearest.id);
  if (!path) {
    return json(
      { detail: 'location_not_found', code: 'location_not_found' }, 404, headers,
    );
  }
  const selection: Record<string, unknown> = {};
  path.forEach((row, i) => {
    selection[row.level] = locationView(
      row, path.slice(0, i + 1).map((r) => r.id), lang,
    );
  });
  return json(
    { country: resolved.country, selection, matched_id: nearest.id },
    200, headers,
  );
}

function locationDetectCountry(request: Request): Response {
  // Cloudflare cf.country only: no external IP lookup, no IP echo.
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  const raw = typeof cf?.country === 'string' ? cf.country.trim().toUpperCase() : '';
  const country = raw && isSupportedCountry(raw) ? raw : null;
  return json(
    { country, source: country ? 'cloudflare_cf' : null, ip: null },
    200, { 'cache-control': 'private, no-store' },
  );
}

// --- Search empty / multi-location / log ---------------------------------------
async function searchEmpty(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/search/empty');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const parsed = validateEmptySearch(body);
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
  const country = actor.user.country_code;
  const norm = normalizeArabic(parsed.value.term).trim();
  let recorded = false;
  if (parsed.value.resultCount === 0 && norm.length >= 2 && norm.length <= 60 &&
      !looksLikePii(parsed.value.term)) {
    const now = Date.now();
    await actor.db.prepare(
      'INSERT INTO dialect_candidates (term, country_code, empty_searches, status, created_at, updated_at) ' +
      "VALUES (?, ?, 1, 'pending_review', ?, ?) " +
      'ON CONFLICT(country_code, term) DO UPDATE SET ' +
      'empty_searches = empty_searches + 1, updated_at = excluded.updated_at',
    ).bind(norm, country, now, now).run();
    recorded = true;
  }
  const suggestions = new Set(dialectSuggestions(parsed.value.term, country));
  const { results } = await actor.db.prepare(
    'SELECT expansion_norm FROM search_synonyms WHERE country_code = ? AND term_norm = ? LIMIT 20',
  ).bind(country, norm).all<{ expansion_norm: string }>();
  for (const row of results) {
    if (row.expansion_norm !== norm) suggestions.add(row.expansion_norm);
  }
  return jsonNoStore({
    recorded_for_review: recorded,
    suggestions: [...suggestions].sort(),
    country_code: country,
  });
}

async function viewerExclusions(
  db: D1Database, country: string, viewerId: string | null,
): Promise<{ blockedSellers: string[]; hiddenIds: string[] }> {
  if (!viewerId) return { blockedSellers: [], hiddenIds: [] };
  const { results: blocks } = await db.prepare(
    'SELECT blocker_id, blocked_id FROM blocks WHERE country_code = ? AND ' +
    '(blocker_id = ? OR blocked_id = ?)',
  ).bind(country, viewerId, viewerId)
    .all<{ blocker_id: string; blocked_id: string }>();
  const blockedSellers = blocks.map(
    (b) => (b.blocker_id === viewerId ? b.blocked_id : b.blocker_id),
  );
  const { results: hidden } = await db.prepare(
    'SELECT listing_id FROM hidden_listings WHERE user_id = ? AND country_code = ? LIMIT 1000',
  ).bind(viewerId, country).all<{ listing_id: string }>();
  return { blockedSellers, hiddenIds: hidden.map((h) => h.listing_id) };
}

async function searchMultiLocation(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const parsed = parseMultiLocations(url.searchParams.get('locations'));
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
  if (!parsed.places.length) {
    return errorJson(400, 'locations_required', 'locations_required');
  }
  const limitRaw = url.searchParams.get('limit');
  let limit = 20;
  if (limitRaw !== null && limitRaw.trim() !== '') {
    if (!/^\d+$/.test(limitRaw.trim())) {
      return errorJson(400, 'limit_invalid', 'limit_invalid');
    }
    limit = Math.max(1, Math.min(Number(limitRaw), 20));
  }
  const q = url.searchParams.get('q');
  if (q !== null && q.length > 200) return errorJson(400, 'q_too_long', 'q_too_long');
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();

  // Resolve every place inside the one country (id/slug/name), then
  // expand to descendants so a city search includes its districts.
  // An unknown/foreign place is a 400, never a silent widening.
  const { results: locations } = await db.prepare(
    'SELECT id, parent_id, slug, name_ar, name_en FROM locations ' +
    'WHERE country_code = ? AND is_active = 1 LIMIT 20000',
  ).bind(country).all<{
    id: string; parent_id: string | null; slug: string;
    name_ar: string; name_en: string | null;
  }>();
  const byKey = new Map<string, string>();
  const children = new Map<string, string[]>();
  for (const loc of locations) {
    byKey.set(loc.id, loc.id);
    byKey.set(loc.slug, loc.id);
    byKey.set(normalizeArabic(loc.name_ar).trim(), loc.id);
    if (loc.name_en) byKey.set(loc.name_en.toLowerCase(), loc.id);
    if (loc.parent_id) {
      if (!children.has(loc.parent_id)) children.set(loc.parent_id, []);
      children.get(loc.parent_id)!.push(loc.id);
    }
  }
  const locationIds = new Set<string>();
  for (const place of parsed.places) {
    const id = byKey.get(place) ??
      byKey.get(normalizeArabic(place).trim()) ??
      byKey.get(place.toLowerCase());
    if (!id) {
      return errorJson(400, 'location_not_in_country', 'location_not_in_country', {
        location: place,
      });
    }
    const stack = [id];
    while (stack.length) {
      const current = stack.pop()!;
      if (locationIds.has(current)) continue;
      locationIds.add(current);
      for (const child of children.get(current) ?? []) stack.push(child);
    }
  }

  let categoryId: string | null = null;
  const category = url.searchParams.get('category');
  if (category !== null && category.trim() !== '') {
    if (category.length > 80) return errorJson(400, 'category_invalid', 'category_invalid');
    const row = await db.prepare(
      'SELECT id FROM categories WHERE country_code = ? AND is_active = 1 ' +
      'AND (slug = ? OR id = ?)',
    ).bind(country, category.trim().toLowerCase(), category.trim())
      .first<{ id: string }>();
    if (!row) {
      return errorJson(400, 'category_not_in_country', 'category_not_in_country');
    }
    categoryId = row.id;
  }

  const viewerId = await optionalViewerId(request, env);
  const { blockedSellers, hiddenIds } = await viewerExclusions(db, country, viewerId);
  const binds: unknown[] = [country, Date.now()];
  let sql = `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id `;
  const fts = q && q.trim() !== ''
    ? expandedFtsQuery(q, { country, synonyms: await loadSynonymMap(db, country) })
    : null;
  if (q && q.trim() !== '' && fts === null) {
    return json(
      { country_code: country, locations: parsed.places, items: [], total: 0 },
      200, publicCacheHeaders(country, explicit),
    );
  }
  if (fts) sql += 'JOIN listings_fts ON listings_fts.listing_id = l.id ';
  const locIds = [...locationIds].slice(0, 5000);
  sql += `WHERE ${PUBLIC_PREDICATE} AND l.city_id IN (${locIds.map(() => '?').join(', ')}) `;
  binds.push(...locIds);
  if (fts) {
    sql += 'AND listings_fts.country_code = ? AND listings_fts MATCH ? ';
    binds.push(country, fts);
  }
  if (categoryId) { sql += 'AND l.category_id = ? '; binds.push(categoryId); }
  if (blockedSellers.length) {
    sql += `AND l.seller_id NOT IN (${blockedSellers.map(() => '?').join(', ')}) `;
    binds.push(...blockedSellers);
  }
  if (hiddenIds.length) {
    sql += `AND l.id NOT IN (${hiddenIds.map(() => '?').join(', ')}) `;
    binds.push(...hiddenIds);
  }
  sql += 'ORDER BY (CASE WHEN l.boosted_until IS NOT NULL AND l.boosted_until > ? ' +
    'THEN 1 ELSE 0 END) DESC, l.created_at DESC, l.id DESC LIMIT ?';
  binds.push(Date.now(), limit);
  const { results } = await db.prepare(sql).bind(...binds)
    .all<ListingDbRow & { country_code: string }>();
  const items = (filterCountryRows(results, country) as typeof results)
    .map((r) => publicListing(r));
  return json(
    { country_code: country, locations: parsed.places, items, total: items.length },
    200, publicCacheHeaders(country, explicit),
  );
}

async function searchLog(request: Request, env: Env, url: URL): Promise<Response> {
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const parsed = validateSearchLog(body);
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
  // Explicit country (body or query) must be supported; a signed-in
  // account may only log into its own market (foreign = silent no-op,
  // legacy fire-and-forget parity, never a cross-country write).
  const explicitRaw = body.country_code ?? url.searchParams.get('country_code');
  let explicit: string | null = null;
  if (explicitRaw !== undefined && explicitRaw !== null &&
      String(explicitRaw).trim() !== '') {
    explicit = String(explicitRaw).trim().toUpperCase();
    if (!isSupportedCountry(explicit)) {
      return errorJson(400, 'country_unsupported', 'country_unsupported', {
        country: explicit,
      });
    }
  }
  const auth = await authenticateRequest(request, env);
  let actor: Actor | null = null;
  if (auth.state === 'valid') {
    const resolvedActor = await requireActor(request, env, 'personal', '/api/search/log');
    if (isActor(resolvedActor)) actor = resolvedActor;
  }
  if (actor && explicit && explicit !== actor.user.country_code) {
    return jsonNoStore({ ok: true, skipped: true });
  }
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  const resolved = resolveCountry({
    explicit: explicit ?? undefined,
    detected: typeof cf?.country === 'string' ? cf.country : undefined,
    fallback: env.DEFAULT_COUNTRY ?? 'EG',
  });
  const country = actor?.user.country_code ?? resolved.country;
  if (!country) return errorJson(400, 'country_unsupported', 'country_unsupported');
  const db = actor?.db ?? dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const { query, results } = parsed.value;
  const qNorm = normalizeArabic(query).trim().slice(0, 100);
  const now = Date.now();

  if (qNorm.length >= 2 && !looksLikePii(query)) {
    const identity = actor
      ? `u:${actor.user.id}${results !== null ? ':r' : ''}`
      : `a:${request.headers.get('cf-connecting-ip') ?? ''}|${request.headers.get('user-agent') ?? ''}${results !== null ? ':r' : ''}`;
    const identityHash = await sha256Hex(identity);
    const day = new Date(now).toISOString().slice(0, 10);
    const vote = await db.prepare(
      'INSERT OR IGNORE INTO search_term_votes ' +
      '(identity_hash, country_code, q_norm, day, created_at) VALUES (?, ?, ?, ?, ?)',
    ).bind(identityHash, country, qNorm, day, now).run();
    if ((vote.meta?.changes ?? 0) > 0) {
      if (results === null) {
        await db.prepare(
          'INSERT INTO search_terms (country_code, q_norm, q, count, last_seen_at) ' +
          'VALUES (?, ?, ?, 1, ?) ON CONFLICT(country_code, q_norm) DO UPDATE SET ' +
          'count = count + 1, q = excluded.q, last_seen_at = excluded.last_seen_at',
        ).bind(country, qNorm, query, now).run();
      } else {
        const column = results <= 0 ? 'zero_count' : 'hit_count';
        await db.prepare(
          `INSERT INTO search_terms (country_code, q_norm, q, ${column}, last_results, last_seen_at) ` +
          'VALUES (?, ?, ?, 1, ?, ?) ON CONFLICT(country_code, q_norm) DO UPDATE SET ' +
          `${column} = ${column} + 1, q = excluded.q, ` +
          'last_results = excluded.last_results, last_seen_at = excluded.last_seen_at',
        ).bind(country, qNorm, query, results, now).run();
      }
      // Trending source compatibility (engagement slice reads this).
      const actorHash = await sha256Hex(`search:${identity}`);
      await db.prepare(
        'INSERT OR IGNORE INTO search_events ' +
        '(id, country_code, q_norm, actor_hash, bucket_hour, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?)',
      ).bind(
        crypto.randomUUID(), country, qNorm, actorHash,
        Math.floor(now / 3600000), now,
      ).run();
    }
  }

  if (actor) {
    await db.prepare(
      'INSERT INTO search_history (id, user_id, country_code, q, q_norm, search_count, last_searched_at, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, 1, ?, ?) ON CONFLICT(user_id, country_code, q_norm) DO UPDATE SET ' +
      'q = excluded.q, search_count = search_count + 1, last_searched_at = excluded.last_searched_at',
    ).bind(
      crypto.randomUUID(), actor.user.id, country, query, qNorm, now, now,
    ).run();
    await db.prepare(
      'DELETE FROM search_history WHERE user_id = ? AND country_code = ? AND id NOT IN (' +
      'SELECT id FROM search_history WHERE user_id = ? AND country_code = ? ' +
      'ORDER BY last_searched_at DESC LIMIT 20)',
    ).bind(actor.user.id, country, actor.user.id, country).run();
  }
  return jsonNoStore({ ok: true, country_code: country });
}

// --- Real-estate unit groups ------------------------------------------------------
async function realEstateUnitGroups(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', '/api/real-estate/unit-groups',
  );
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, url.searchParams.get('country_code'));
  if (guard) return guard;
  const country = actor.user.country_code;
  let cityId: string | null = null;
  const city = url.searchParams.get('city');
  if (city !== null && city.trim() !== '') {
    if (city.length > 120) return errorJson(400, 'city_invalid', 'city_invalid');
    const row = await actor.db.prepare(
      'SELECT id FROM locations WHERE country_code = ? AND is_active = 1 AND ' +
      '(id = ? OR slug = ? OR name_ar = ? OR name_en = ?)',
    ).bind(country, city.trim(), city.trim(), city.trim(), city.trim())
      .first<{ id: string }>();
    if (!row) {
      return errorJson(400, 'city_not_in_country', 'city_not_in_country');
    }
    cityId = row.id;
  }
  const binds: unknown[] = [country, Date.now()];
  let sql =
    'SELECT l.id, l.seller_id, l.city_id, l.title, l.price_minor, ' +
    'l.currency_code, l.attrs_json, l.country_code FROM listings l ' +
    'JOIN categories c ON c.id = l.category_id AND c.country_code = l.country_code ' +
    "WHERE l.country_code = ? AND l.status = 'active' AND l.deleted_at IS NULL " +
    'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
    "AND c.slug IN ('realestate', 'real_estate', 'properties') ";
  if (cityId) { sql += 'AND l.city_id = ? '; binds.push(cityId); }
  sql += 'ORDER BY l.created_at DESC, l.id DESC LIMIT 500';
  const { results } = await actor.db.prepare(sql).bind(...binds)
    .all<{
      id: string; seller_id: string; city_id: string; title: string;
      price_minor: number | null; currency_code: string; attrs_json: string;
      country_code: string;
    }>();
  return jsonNoStore({
    groups: groupUnits(filterCountryRows(results, country) as typeof results),
    country_code: country,
  });
}

// --- Car report (opt-in, token-gated, owner-reported) ------------------------------
async function carReport(
  request: Request, env: Env, url: URL, carId: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const token = url.searchParams.get('token') ?? '';
  const notAvailable = (): Response =>
    errorJson(404, 'car_report_not_available', 'car_report_not_available');
  if (!token || token.length > 256) return notAvailable();
  const db = dbForCountry(env, resolved.country);
  if (!db) return dbNotConfigured();
  const car = await db.prepare(
    'SELECT id, country_code, brand, model, trim, year, color, fuel_type, ' +
    'transmission, mileage_km, documents_json, share_enabled, ' +
    'share_token_hash ' +
    'FROM user_cars WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(carId, resolved.country).first<{
    id: string; country_code: string; brand: string | null; model: string | null;
    trim: string | null; year: number | null; color: string | null;
    fuel_type: string | null; transmission: string | null;
    mileage_km: number | null; documents_json: string;
    share_enabled: number; share_token_hash: string | null;
  }>();
  if (!car || car.share_enabled !== 1 || !car.share_token_hash) return notAvailable();
  const tokenHash = await sha256Hex(token);
  // Constant-time compare over equal-length hex digests.
  let diff = tokenHash.length ^ car.share_token_hash.length;
  for (let i = 0; i < Math.max(tokenHash.length, car.share_token_hash.length); i++) {
    diff |= (tokenHash.charCodeAt(i) || 0) ^ (car.share_token_hash.charCodeAt(i) || 0);
  }
  if (diff !== 0) return notAvailable();
  const { results: records } = await db.prepare(
    'SELECT kind, title, record_date, mileage_km, notes, severity ' +
    'FROM user_car_records ' +
    'WHERE car_id = ? AND country_code = ? ORDER BY record_date DESC, id DESC LIMIT 200',
  ).bind(carId, resolved.country).all<{
    kind: string; title: string; record_date: string;
    mileage_km: number | null; notes: string | null; severity: string | null;
  }>();
  return json(carReportView(car, records), 200, {
    'cache-control': 'private, no-store',
    'x-country-code': resolved.country,
  });
}

// --- Short videos ------------------------------------------------------------------
function encodeFeedCursor(country: string, createdAt: number, id: string): string {
  const bytes = new TextEncoder().encode(
    JSON.stringify({ v: 1, country, created_at: createdAt, id }),
  );
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}
function decodeFeedCursor(
  raw: string, country: string,
): { created_at: number; id: string } | null {
  if (raw.length > 512) return null;
  try {
    const b64 = raw.replaceAll('-', '+').replaceAll('_', '/');
    const parsed: unknown = JSON.parse(
      atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)),
    );
    if (!parsed || typeof parsed !== 'object') return null;
    const cursor = parsed as Record<string, unknown>;
    if (cursor.v !== 1 || cursor.country !== country ||
        typeof cursor.created_at !== 'number' ||
        !Number.isFinite(cursor.created_at) ||
        typeof cursor.id !== 'string' || cursor.id === '') return null;
    return { created_at: cursor.created_at, id: cursor.id };
  } catch { return null; }
}

async function shortVideos(request: Request, env: Env, url: URL): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const limitRaw = url.searchParams.get('limit');
  let limit = 20;
  if (limitRaw !== null && limitRaw.trim() !== '') {
    if (!/^\d+$/.test(limitRaw.trim())) {
      return errorJson(400, 'limit_invalid', 'limit_invalid');
    }
    limit = Math.max(1, Math.min(Number(limitRaw), 20));
  }
  const cursorRaw = url.searchParams.get('cursor');
  const cursor = cursorRaw ? decodeFeedCursor(cursorRaw, country) : null;
  if (cursorRaw && !cursor) return errorJson(400, 'cursor_invalid', 'cursor_invalid');
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  let categoryId: string | null = null;
  const category = url.searchParams.get('category');
  if (category !== null && category.trim() !== '') {
    if (category.length > 80) return errorJson(400, 'category_invalid', 'category_invalid');
    const row = await db.prepare(
      'SELECT id FROM categories WHERE country_code = ? AND is_active = 1 AND (slug = ? OR id = ?)',
    ).bind(country, category.trim().toLowerCase(), category.trim())
      .first<{ id: string }>();
    if (!row) {
      return errorJson(400, 'category_not_in_country', 'category_not_in_country');
    }
    categoryId = row.id;
  }
  const viewerId = await optionalViewerId(request, env);
  const { blockedSellers, hiddenIds } = await viewerExclusions(db, country, viewerId);
  const binds: unknown[] = [country, Date.now()];
  let sql =
    `SELECT ${LISTING_COLUMNS}, ` +
    '(SELECT m.id FROM media_assets m WHERE m.listing_id = l.id ' +
    "AND m.country_code = l.country_code AND m.kind = 'video' AND m.status = 'ready' " +
    'AND m.deleted_at IS NULL ORDER BY m.sort_order ASC, m.created_at ASC LIMIT 1) AS video_media_id, ' +
    '(SELECT m.duration_ms FROM media_assets m WHERE m.listing_id = l.id ' +
    "AND m.country_code = l.country_code AND m.kind = 'video' AND m.status = 'ready' " +
    'AND m.deleted_at IS NULL ORDER BY m.sort_order ASC, m.created_at ASC LIMIT 1) AS video_duration_ms ' +
    'FROM listings l JOIN users u ON u.id = l.seller_id ' +
    `WHERE ${PUBLIC_PREDICATE} AND EXISTS (` +
    'SELECT 1 FROM media_assets m WHERE m.listing_id = l.id ' +
    "AND m.country_code = l.country_code AND m.kind = 'video' AND m.status = 'ready' " +
    'AND m.deleted_at IS NULL AND (' +
    "json_extract(l.attrs_json, '$.short_video.enabled') = 1 OR " +
    '(m.duration_ms IS NOT NULL AND m.duration_ms BETWEEN 1 AND 90000))) ';
  if (categoryId) { sql += 'AND l.category_id = ? '; binds.push(categoryId); }
  if (blockedSellers.length) {
    sql += `AND l.seller_id NOT IN (${blockedSellers.map(() => '?').join(', ')}) `;
    binds.push(...blockedSellers);
  }
  if (hiddenIds.length) {
    sql += `AND l.id NOT IN (${hiddenIds.map(() => '?').join(', ')}) `;
    binds.push(...hiddenIds);
  }
  if (cursor) {
    sql += 'AND (l.created_at < ? OR (l.created_at = ? AND l.id < ?)) ';
    binds.push(cursor.created_at, cursor.created_at, cursor.id);
  }
  sql += 'ORDER BY l.created_at DESC, l.id DESC LIMIT ?';
  binds.push(limit + 1);
  const { results } = await db.prepare(sql).bind(...binds)
    .all<ListingDbRow & {
      country_code: string;
      video_media_id: string | null;
      video_duration_ms: number | null;
    }>();
  const rows = filterCountryRows(results, country) as typeof results;
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const items = page.map((r) => ({
    ...publicListing(r),
    video: { media_id: r.video_media_id, duration_ms: r.video_duration_ms },
  }));
  const last = page[page.length - 1];
  return json({
    items,
    total: hasMore ? null : items.length,
    next_cursor: hasMore && last
      ? encodeFeedCursor(country, last.created_at, last.id) : null,
    country_code: country,
  }, 200, publicCacheHeaders(country, explicit));
}

// --- Delete listing answer ------------------------------------------------------------
async function deleteListingAnswer(
  request: Request, env: Env, url: URL, questionId: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'comment', `/api/listing-questions/${questionId}/answer`,
  );
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, url.searchParams.get('country_code'));
  if (guard) return guard;
  const row = await actor.db.prepare(
    'SELECT q.id, q.answer, l.seller_id FROM listing_questions q ' +
    'JOIN listings l ON l.id = q.listing_id AND l.country_code = q.country_code ' +
    "WHERE q.id = ? AND q.country_code = ? AND q.status <> 'deleted'",
  ).bind(questionId, actor.user.country_code)
    .first<{ id: string; answer: string | null; seller_id: string }>();
  const isMod = actor.user.role === 'moderator' || actor.user.role === 'admin';
  if (!row || (row.seller_id !== actor.user.id && !isMod)) {
    return errorJson(404, 'question_not_found', 'question_not_found');
  }
  if (!row.answer || row.answer.trim() === '') {
    return errorJson(404, 'answer_not_found', 'answer_not_found');
  }
  await actor.db.prepare(
    'UPDATE listing_questions SET answer = NULL, answered_at = NULL, updated_at = ? ' +
    'WHERE id = ? AND country_code = ?',
  ).bind(Date.now(), questionId, actor.user.country_code).run();
  return jsonNoStore({ ok: true });
}

// --- Dispatcher ------------------------------------------------------------------------
/** Returns a Response for group C routes, or null when not ours. */
export async function handleGroupCRoute(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const rawMethod = request.method.toUpperCase();
  const method = rawMethod === 'HEAD' ? 'GET' : rawMethod;

  if (pathname === '/api/seller/auto-reply') {
    if (method === 'GET') return getAutoReply(request, env, url);
    if (method === 'PUT') return putAutoReply(request, env);
    return methodNotAllowed(['GET', 'PUT']);
  }
  if (pathname === '/api/seller/auto-reply/preview') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return previewAutoReply(request, env);
  }
  if (pathname === '/api/seller/bulk-import/preview') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return bulkImportPreview(request, env);
  }
  if (pathname === '/api/seller/bulk-import/commit') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return bulkImportCommit(request, env);
  }
  if (pathname === '/api/seller/dashboard') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return sellerDashboard(request, env, url);
  }
  if (pathname === '/api/seller/scheduled-renew') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return scheduledRenew(request, env);
  }
  if (pathname === '/api/seller/showcase') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return sellerShowcase(request, env);
  }
  if (pathname === '/api/seller/trade-ins') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return sellerTradeIns(request, env, url);
  }
  if (pathname === '/api/seller/analytics') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return sellerAnalytics(request, env, url);
  }
  const responseTime = pathname.match(/^\/api\/sellers\/([^/]+)\/response-time$/);
  if (responseTime) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = safeDecode(responseTime[1]!);
    if (id === null) return sellerNotFound();
    return sellerResponseTime(request, env, url, id);
  }
  const priceBadgeMatch = pathname.match(/^\/api\/ai\/price-badge\/([^/]+)$/);
  if (priceBadgeMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = safeDecode(priceBadgeMatch[1]!);
    if (id === null) return json({ badge: null });
    return aiPriceBadge(request, env, url, id);
  }
  if (pathname === '/api/ai/transcribe') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return aiTranscribe(request, env);
  }
  if (pathname === '/api/ai/translate') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return aiTranslate(request, env);
  }
  if (pathname === '/api/ai/image-search') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return aiImageSearch(request, env);
  }
  if (pathname === '/api/ai/suggest-category') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return aiSuggestCategory(request, env);
  }
  const catalogMatch = pathname.match(/^\/api\/meta\/catalog\/([^/]+)$/);
  if (catalogMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const name = safeDecode(catalogMatch[1]!);
    if (name === null || name.length > 80) {
      return errorJson(404, 'catalog_not_found', 'catalog_not_found');
    }
    return metaCatalog(request, env, url, name);
  }
  if (pathname === '/api/meta/car-models' || pathname === '/api/meta/car-trims' ||
      pathname === '/api/meta/phone-models' || pathname === '/api/meta/phone-variants') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return metaBrandModel(request, env, url, pathname.slice('/api/meta/'.length));
  }
  if (pathname === '/api/meta/lifecycle') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return metaLifecycle(request, env, url);
  }
  if (pathname === '/api/meta/taxonomy-legacy-map') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return metaLegacyMap(request, env, url);
  }
  const locationGetMatch = pathname.match(/^\/api\/locations\/get\/([^/]+)$/);
  if (locationGetMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = safeDecode(locationGetMatch[1]!);
    if (id === null) return locationNotFound();
    return locationGet(request, env, url, id);
  }
  const locationPathMatch = pathname.match(/^\/api\/locations\/path\/([^/]+)$/);
  if (locationPathMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = safeDecode(locationPathMatch[1]!);
    if (id === null) return locationNotFound();
    return locationPath(request, env, url, id);
  }
  if (pathname === '/api/locations/locate') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return locationLocate(request, env, url);
  }
  if (pathname === '/api/locations/detect-country') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return locationDetectCountry(request);
  }
  if (pathname === '/api/search/empty') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return searchEmpty(request, env);
  }
  if (pathname === '/api/search/multi-location') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return searchMultiLocation(request, env, url);
  }
  if (pathname === '/api/search/log') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return searchLog(request, env, url);
  }
  if (pathname === '/api/real-estate/unit-groups') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return realEstateUnitGroups(request, env, url);
  }
  const carReportMatch = pathname.match(/^\/api\/cars\/([^/]+)\/report$/);
  if (carReportMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = safeDecode(carReportMatch[1]!);
    if (id === null) {
      return errorJson(404, 'car_report_not_available', 'car_report_not_available');
    }
    return carReport(request, env, url, id);
  }
  if (pathname === '/api/listings/short-videos') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return shortVideos(request, env, url);
  }
  const answerMatch = pathname.match(/^\/api\/listing-questions\/([^/]+)\/answer$/);
  if (answerMatch && method === 'DELETE') {
    const id = safeDecode(answerMatch[1]!);
    if (id === null) return errorJson(404, 'question_not_found', 'question_not_found');
    return deleteListingAnswer(request, env, url, id);
  }
  return null;
}
