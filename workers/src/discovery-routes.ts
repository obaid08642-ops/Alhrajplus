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
import { applyAdminMfaDowngrade } from './admin-gate.ts';
import { isMissingDemoColumn } from './demo-guard.ts';
import type { Env } from './env.ts';
import {
  aiProviderStatusWithConfig, loadAiConfig,
  resolveAiProviderForCountry,
} from './ai-provider.mjs';
import { decodeImagePixels } from './image-decode.mjs';
import { detectPrivacyRegions } from './privacy-detect.mjs';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { minorToMajor } from './currency.mjs';
import { authenticateRequest } from './auth-routes.ts';
import {
  authRequiredBody,
  dbForCountry,
  isSupportedCountry,
  normalizeArabic,
} from './logic.mjs';
import { publicListing, type ListingDbRow } from './listings.mjs';
import { maskContactInfo } from './jobs.mjs';
import { mediaPublicUrl } from './media.mjs';
import { normalizeBusinessHours } from './groupa.mjs';
import { seriousnessFor, verificationBlock } from './gap-routes.ts';
import { computeTrust } from './trust-truth.ts';
import { expandedFtsQuery, loadSynonymMap } from './search-expand.mjs';
import {
  AI_AUTOFILL_DAILY_QUOTA, AI_IMAGE_MAX_BYTES, AI_IMAGE_MAX_DIM,
  cleanImageQuality, maskAiText, narrowingKeys, parseAiImage,
  priceNarrowingAttrs, validateFieldSuggestions,
  type NarrowingAttrs,
} from './ai-listing.mjs';
import {
  cleanIdempotencyKey, finishAiCall, reserveAiCall, sha256HexText,
} from './ai-usage.ts';
import {
  COLLECTION_MAX_ITEMS,
  COLLECTION_MAX_MEMBERS,
  aiDescriptionBody,
  aiPriceSuggestBody,
  aiValuationBody,
  cleanAutofillResult,
  geoDetectBody,
  geoReverseBody,
  countryCenter,
  haversineKm,
  mapStyleConfig,
  parseMapBounds,
  parseMapLimit,
  parseNearParams,
  parsePriceRange,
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

// --- Malformed-input containment helpers (2026-12-22 hardening) ---
// DB rows, write results, env bindings and auth claims are untrusted
// shapes at runtime: a garbage row must fail closed (404/400/500 with a
// generic code), never leak another country's data, fake a success, or
// throw out of the handler with an internal message.
const MAX_BODY_BYTES = 65536;
const CONTROL_OR_BIDI_RE =
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const TEXT_CONTROL_RE =
  /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const COUNTRY_RE = /^[A-Za-z]{2}$/;
const ROLES = ['user', 'moderator', 'admin'];
const PRICE_TYPES = ['fixed', 'negotiable', 'free', 'auction', 'on_request'];
const CONDITIONS = ['new', 'used', 'refurbished'];
const MAX_TS = 4102444800000; // 2100-01-01

class RouteError extends Error {
  status: number; code: string; extra: Record<string, unknown>;
  constructor(status: number, code: string, extra: Record<string, unknown> = {}) {
    super(code); this.status = status; this.code = code; this.extra = extra;
  }
}
function fail(status: number, code: string, extra?: Record<string, unknown>): never {
  throw new RouteError(status, code, extra);
}
function isRow(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function cleanId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v) && !/^\.+$/.test(v);
}
function cleanSlug(v: unknown): v is string {
  return typeof v === 'string' && SLUG_RE.test(v) && !v.includes('..');
}
function cleanText(v: unknown, min: number, max: number, allowNewline = false): v is string {
  return typeof v === 'string' && v.length >= min && v.length <= max &&
    !(allowNewline ? TEXT_CONTROL_RE : CONTROL_OR_BIDI_RE).test(v);
}
function cleanInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
}
const cleanTs = (v: unknown): v is number => cleanInt(v, 0, MAX_TS);
const cleanTsOrNull = (v: unknown): v is number | null => v === null || cleanTs(v);
function metaChanges(result: unknown): number | null {
  if (!isRow(result) || !isRow(result.meta)) return null;
  return cleanInt(result.meta.changes, 0, 1000000000) ? result.meta.changes : null;
}
function dbOk(db: unknown): db is D1Database {
  return !!db && typeof (db as D1Database).prepare === 'function';
}
function dbFor(env: Env, country: string): D1Database | null {
  try {
    const db = dbForCountry(env, country);
    return dbOk(db) ? db : null;
  } catch { return null; }
}
function internalError(): Response {
  return errorJson(500, 'internal_error', 'internal_error');
}
// all() shape: a non-array results is a malformed DB answer, never a
// silently-empty page. Rows are capped at the route's own limit so a
// garbage result set cannot fan out into unbounded work.
function rowsOf(result: unknown, cap: number): Record<string, unknown>[] {
  if (!isRow(result) || !Array.isArray(result.results)) fail(500, 'internal_error');
  return (result.results as unknown[]).slice(0, cap)
    .filter((r): r is Record<string, unknown> => isRow(r));
}
// first() shape: row, null (absent), or undefined (garbage shape).
function firstRow(result: unknown): Record<string, unknown> | null | undefined {
  if (result === null || result === undefined) return null;
  return isRow(result) ? result : undefined;
}
function countOf(row: Record<string, unknown> | null | undefined): number {
  if (!row || !cleanInt(row.n, 0, 1000000000)) fail(500, 'internal_error');
  return row.n;
}
// One query param, exactly once: duplicates/padding are never silently
// resolved to the first/trimmed value.
function singleParam(url: URL, name: string, code: string): string | null {
  const values = url.searchParams.getAll(name);
  if (values.length > 1) fail(400, code);
  return values[0] ?? null;
}
function exactCountry(raw: unknown): string | null {
  return typeof raw === 'string' && COUNTRY_RE.test(raw) ? raw.toUpperCase() : null;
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

function queryCountries(url: URL): string[] {
  const out: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    const values = url.searchParams.getAll(name);
    if (values.length > 1) fail(400, 'country_conflict');
    if (values.length === 1) {
      const cc = exactCountry(values[0]);
      if (cc === null) fail(400, 'country_unsupported', { country: null });
      out.push(cc);
    }
  }
  return out;
}
function bodyCountries(body: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    if (name in body) {
      const cc = exactCountry(body[name]);
      if (cc === null) fail(400, 'country_unsupported', { country: null });
      out.push(cc);
    }
  }
  return out;
}
function distinctCountries(values: string[]): string | null {
  const distinct = [...new Set(values)];
  if (distinct.length > 1) {
    fail(400, 'country_conflict', { countries: distinct });
  }
  return distinct[0] ?? null;
}
function fallbackCountry(request: Request, env: Env): string {
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  const detected = exactCountry(cf?.country);
  if (detected !== null && isSupportedCountry(detected)) return detected;
  const fallback = (env as unknown as Record<string, unknown> | null)?.DEFAULT_COUNTRY;
  if (fallback === undefined) return 'EG';
  const cc = exactCountry(fallback);
  if (cc === null || !isSupportedCountry(cc)) {
    fail(400, 'country_unsupported', { country: null });
  }
  return cc;
}
function resolveExplicitCountry(values: string[], request: Request, env: Env): CountryResult {
  const explicit = distinctCountries(values);
  if (explicit !== null) {
    if (!isSupportedCountry(explicit)) {
      return { error: errorJson(400, 'country_unsupported', 'country_unsupported', { country: explicit }) };
    }
    return { country: explicit, explicit: true };
  }
  return { country: fallbackCountry(request, env), explicit: false };
}
function resolveRequestCountry(request: Request, url: URL, env: Env): CountryResult {
  return resolveExplicitCountry(queryCountries(url), request, env);
}

/** Body-carried country (POST helpers): every alias present must be an
 *  exact supported code and agree with the query country; absent =
 *  cf/default resolution like the query path. */
function resolveBodyCountry(
  request: Request, env: Env, body: Record<string, unknown>, url?: URL,
): CountryResult {
  const values = [...bodyCountries(body), ...(url ? queryCountries(url) : [])];
  return resolveExplicitCountry(values, request, env);
}

function publicCacheHeaders(country: string, explicit: boolean): Record<string, string> {
  return explicit
    ? { 'cache-control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600', 'x-country-code': country }
    : { 'cache-control': 'private, max-age=60', 'x-country-code': country };
}
const dbNotConfigured = (): Response => errorJson(503, 'db_not_configured', 'db_not_configured');
const listingNotFound = (): Response => errorJson(404, 'listing_not_found', 'listing_not_found');
const sellerNotFound = (): Response => errorJson(404, 'seller_not_found', 'seller_not_found');
const collectionNotFound = (): Response =>
  errorJson(404, 'collection_not_found', 'collection_not_found');

function hasDuplicateTopLevelKeys(text: string): boolean {
  const seen = new Set<string>();
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') j += 2;
        else if (text[j] === '"') break;
        else j++;
      }
      if (depth === 1) {
        let k = j + 1;
        while (k < text.length && ' \t\n\r'.includes(text[k] ?? '')) k++;
        if (text[k] === ':') {
          let key: unknown;
          try { key = JSON.parse(text.slice(i, j + 1)); } catch { return true; }
          if (typeof key !== 'string' || seen.has(key)) return true;
          seen.add(key);
        }
      }
      i = j + 1;
      continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    i++;
  }
  return false;
}

async function readBodyText(
  request: Request, maxBytes: number = MAX_BODY_BYTES,
): Promise<string | null> {
  const contentType = request.headers.get('content-type');
  const media = contentType?.split(';')[0]?.trim().toLowerCase();
  if (media !== 'application/json' && !(media ?? '').endsWith('+json')) return null;
  // Stream with a hard byte cap: text.length counts UTF-16 code units,
  // so a multibyte body could exceed 65,536 bytes while passing a
  // character check, and an unbounded read buffers the whole upload.
  const stream = request.body;
  if (stream && typeof stream.getReader === 'function') {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
    const buf = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  }
  const text = await request.text();
  return new TextEncoder().encode(text).byteLength > maxBytes ? null : text;
}

function parseBodyText(text: string): Record<string, unknown> | null {
  if (hasDuplicateTopLevelKeys(text)) return null;
  const parsed: unknown = JSON.parse(text);
  if (!isRow(parsed)) return null;
  const keys = Object.keys(parsed);
  if (keys.length > 100) return null;
  if (keys.some((k) => k === '__proto__' || k === 'constructor' || k === 'prototype')) return null;
  return parsed;
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const text = await readBodyText(request);
    return text === null ? null : parseBodyText(text);
  } catch { return null; }
}

/** Optional body (join / AI helpers): absent/empty = {}, present but
 *  malformed = null. Never decided by the content-length header, which
 *  chunked bodies do not carry. */
async function readBodyOptional(
  request: Request, maxBytes: number = MAX_BODY_BYTES,
): Promise<Record<string, unknown> | null> {
  try {
    if (!request.body) return {};
    const text = await readBodyText(request, maxBytes);
    if (text === null) return null;
    return text.trim() === '' ? {} : parseBodyText(text);
  } catch { return null; }
}

async function requireActor(
  request: Request, env: Env, action: string, pathname: string,
): Promise<Actor | { error: Response }> {
  const auth: unknown = await authenticateRequest(request, env);
  if (!isRow(auth)) return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  if (auth.state === 'none' || auth.state === 'invalid') {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (auth.state === 'unverifiable') {
    return { error: errorJson(503, 'provider_not_configured', 'provider_not_configured') };
  }
  if (auth.state !== 'valid' || !isRow(auth.claims) ||
      !cleanId(auth.claims.sub) ||
      typeof auth.claims.country !== 'string' ||
      !isSupportedCountry(auth.claims.country) ||
      exactCountry(auth.claims.country) !== auth.claims.country ||
      typeof auth.claims.role !== 'string' || !ROLES.includes(auth.claims.role)) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  const claims = auth.claims as { sub: string; country: string; role: string };
  const db = dbFor(env, claims.country);
  if (!db) return { error: dbNotConfigured() };
  const row = firstRow(await db.prepare(
    'SELECT id, country_code, display_name, role, status, deleted_at, ' +
    'created_at, email_verified_at, phone_verified_at FROM users WHERE id = ?',
  ).bind(claims.sub).first());
  if (!row || row.id !== claims.sub || row.deleted_at !== null) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (row.status !== 'active') {
    return { error: errorJson(403, 'account_not_active', 'account_not_active') };
  }
  if (typeof row.country_code !== 'string' || !isSupportedCountry(row.country_code) ||
      exactCountry(row.country_code) !== row.country_code) {
    return { error: errorJson(403, 'account_country_unsupported', 'account_country_unsupported') };
  }
  if (typeof row.role !== 'string' || !ROLES.includes(row.role) ||
      !cleanText(row.display_name, 1, 500) || !cleanTs(row.created_at)) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  const user = row as unknown as UserRow;
  applyAdminMfaDowngrade(env, auth, user);
  return { user, db: dbFor(env, user.country_code) ?? db };
}
const isActor = (v: Actor | { error: Response }): v is Actor => !('error' in v);

async function currencyFor(db: D1Database, country: string): Promise<string | null> {
  const row = firstRow(await db.prepare(
    'SELECT code, currency_code, is_active FROM countries WHERE code = ? AND is_active = 1',
  ).bind(country).first());
  if (!row || row.code !== country || row.is_active !== 1 ||
      typeof row.currency_code !== 'string' || !CURRENCY_RE.test(row.currency_code)) {
    return null;
  }
  return row.currency_code;
}

/** Category/city ids, when supplied, must exist in the resolved
 *  country; a foreign id is a 400, never a silent widening. The row
 *  itself is verified, not just its existence. */
async function validateScopedIds(
  db: D1Database, country: string,
  categoryId: string | null, cityId: string | null,
): Promise<Response | null> {
  if (categoryId) {
    const row = firstRow(await db.prepare(
      'SELECT id, country_code FROM categories WHERE id = ? AND country_code = ? AND is_active = 1',
    ).bind(categoryId, country).first());
    if (!row || row.id !== categoryId || row.country_code !== country) {
      return errorJson(400, 'category_not_in_country', 'category_not_in_country');
    }
  }
  if (cityId) {
    const row = firstRow(await db.prepare(
      'SELECT id, country_code FROM locations WHERE id = ? AND country_code = ? AND is_active = 1',
    ).bind(cityId, country).first());
    if (!row || row.id !== cityId || row.country_code !== country) {
      return errorJson(400, 'city_not_in_country', 'city_not_in_country');
    }
  }
  return null;
}

const flagOk = (v: unknown): boolean =>
  v === null || v === undefined || v === 0 || v === 1 || v === true || v === false;
const countFieldOk = (v: unknown): boolean =>
  v === null || v === undefined || cleanInt(v, 0, 1000000000);
const coordOk = (v: unknown, bound: number): boolean =>
  v === null || (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= bound);
const idOrNullOk = (v: unknown): boolean => v === null || v === undefined || cleanId(v);

/** A listing row is served only if every echoed field is a clean,
 *  bounded scalar, it belongs to the resolved country, and it is
 *  actually public (active, not deleted, not expired). */
function cleanListingRow(
  row: Record<string, unknown>, country: string, expectedId?: string,
): boolean {
  if (!cleanId(row.id) || (expectedId !== undefined && row.id !== expectedId)) return false;
  if (row.country_code !== country || row.status !== 'active' || row.deleted_at !== null) return false;
  if (!cleanTsOrNull(row.expires_at) ||
      (row.expires_at !== null && (row.expires_at as number) <= Date.now())) return false;
  if (!cleanId(row.seller_id) || !idOrNullOk(row.category_id) || !idOrNullOk(row.city_id) ||
      !idOrNullOk(row.region_id) || !idOrNullOk(row.district_id)) return false;
  if (!(row.slug === null || row.slug === undefined || cleanSlug(row.slug))) return false;
  if (!cleanText(row.title, 1, 500) || !cleanText(row.description, 0, 5000, true)) return false;
  if (!(row.price_minor === null || cleanInt(row.price_minor, 0, 1000000000000))) return false;
  if (typeof row.currency_code !== 'string' || !CURRENCY_RE.test(row.currency_code)) return false;
  if (typeof row.price_type !== 'string' || !PRICE_TYPES.includes(row.price_type)) return false;
  if (!(row.condition === null || row.condition === undefined ||
        (typeof row.condition === 'string' && CONDITIONS.includes(row.condition)))) return false;
  if (!(row.attrs_json === null || row.attrs_json === undefined ||
        (typeof row.attrs_json === 'string' && row.attrs_json.length <= 20000))) return false;
  if (!coordOk(row.lat, 90) || !coordOk(row.lng, 180)) return false;
  if ((row.lat === null) !== (row.lng === null)) return false;
  if (!countFieldOk(row.view_count) || !countFieldOk(row.favorite_count) ||
      !countFieldOk(row.comment_count)) return false;
  if (!flagOk(row.contact_hidden) || !flagOk(row.show_phone) ||
      !flagOk(row.seller_has_phone)) return false;
  if (!cleanTs(row.sort_at) || !cleanTsOrNull(row.published_at) ||
      !cleanTsOrNull(row.renewed_at) || !cleanTs(row.created_at) ||
      !cleanTs(row.updated_at)) return false;
  if (!(row.version === null || row.version === undefined ||
        cleanInt(row.version, 0, 1000000000))) return false;
  return true;
}

function publicItems(
  result: unknown, country: string, cap: number, excludeId?: string,
): Record<string, unknown>[] {
  const items: Record<string, unknown>[] = [];
  for (const row of rowsOf(result, cap)) {
    if (!cleanListingRow(row, country)) continue;
    if (excludeId !== undefined && row.id === excludeId) continue;
    const item = publicListing(row as unknown as ListingDbRow);
    if (isRow(item)) items.push(item as Record<string, unknown>);
  }
  return items;
}

async function loadPublicListing(
  db: D1Database, country: string, id: string,
): Promise<(ListingDbRow & { city_name_ar?: string; category_name_ar?: string }) | null> {
  const row = firstRow(await db.prepare(
    `SELECT ${LISTING_COLUMNS}, loc.name_ar AS city_name_ar, cat.name_ar AS category_name_ar ` +
    'FROM listings l JOIN users u ON u.id = l.seller_id ' +
    'LEFT JOIN locations loc ON loc.id = l.city_id AND loc.country_code = l.country_code ' +
    'LEFT JOIN categories cat ON cat.id = l.category_id AND cat.country_code = l.country_code ' +
    `WHERE l.id = ? AND ${PUBLIC_PREDICATE}`,
  ).bind(id, country, Date.now()).first());
  if (!row || !cleanListingRow(row, country, id)) return null;
  return {
    ...row,
    city_name_ar: cleanText(row.city_name_ar, 1, 200) ? row.city_name_ar : undefined,
    category_name_ar: cleanText(row.category_name_ar, 1, 200) ? row.category_name_ar : undefined,
  } as ListingDbRow & { city_name_ar?: string; category_name_ar?: string };
}

// --- Map / nearby -------------------------------------------------------
// S19 contract: category_id (parent includes descendants) / city_id /
// q / bounds / near (lat+lng+radius_km) / price range in minor units.
// Every pin carries price (minor + major + currency), category/city
// ids+slugs+names, and distance_km when a near point was given. The
// response also carries the camera center (selected city, else
// country capital viewport), the basemap style config (production
// provider, never OSM Foundation tiles) and coordinate coverage for
// the country so an empty map is explainable, not mysterious.
async function mapNearby(request: Request, env: Env, url: URL): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const boundParams = new URLSearchParams();
  for (const name of ['min_lat', 'max_lat', 'min_lng', 'max_lng']) {
    const value = singleParam(url, name, 'bounds_invalid');
    if (value !== null) {
      if (value === '' || value !== value.trim()) fail(400, 'bounds_invalid');
      boundParams.set(name, value);
    }
  }
  const parsed = parseMapBounds(boundParams);
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
  const limitRaw = singleParam(url, 'limit', 'limit_invalid');
  if (limitRaw !== null && (limitRaw === '' || limitRaw !== limitRaw.trim())) {
    fail(400, 'limit_invalid');
  }
  const limit = parseMapLimit(limitRaw);
  if (limit === null) return errorJson(400, 'limit_invalid', 'limit_invalid');
  const q = singleParam(url, 'q', 'q_invalid');
  if (q !== null && (q.length > 200 || CONTROL_OR_BIDI_RE.test(q) || q.trim() === '')) {
    return errorJson(400, q !== null && q.length > 200 ? 'q_too_long' : 'q_invalid',
      q !== null && q.length > 200 ? 'q_too_long' : 'q_invalid');
  }
  // Legacy clients sent category=<slug>; it was silently ignored
  // before S19 (the audit's silent-filter bug). Resolve it honestly:
  // a slug/id in this country becomes category_id, anything else 400.
  let categoryId = singleParam(url, 'category_id', 'category_id_invalid');
  const legacyCategory = singleParam(url, 'category', 'category_invalid');
  const cityId = singleParam(url, 'city_id', 'city_id_invalid');
  if (categoryId !== null && !cleanId(categoryId)) fail(400, 'category_id_invalid');
  if (cityId !== null && !cleanId(cityId)) fail(400, 'city_id_invalid');
  if (legacyCategory !== null &&
      (legacyCategory.length > 80 || legacyCategory !== legacyCategory.trim() ||
       CONTROL_OR_BIDI_RE.test(legacyCategory))) {
    fail(400, 'category_invalid');
  }
  const nearParsed = parseNearParams((name) => singleParam(url, name, 'near_params_invalid'));
  if ('error' in nearParsed) return errorJson(400, nearParsed.error, nearParsed.error);
  const near = nearParsed.near;
  const priceParsed = parsePriceRange((name) => singleParam(url, name, 'price_range_invalid'));
  if ('error' in priceParsed) return errorJson(400, priceParsed.error, priceParsed.error);
  const db = dbFor(env, country);
  if (!db) return dbNotConfigured();
  if (legacyCategory) {
    const row = firstRow(await db.prepare(
      'SELECT id, country_code FROM categories WHERE country_code = ? ' +
      'AND is_active = 1 AND (slug = ? OR id = ?)',
    ).bind(country, legacyCategory.toLowerCase(), legacyCategory).first());
    if (!row || row.country_code !== country || !cleanId(row.id)) {
      return errorJson(400, 'category_not_in_country', 'category_not_in_country');
    }
    if (categoryId !== null && categoryId !== row.id) {
      return errorJson(400, 'category_conflict', 'category_conflict');
    }
    categoryId = row.id;
  }
  const scopedError = await validateScopedIds(db, country, categoryId, cityId);
  if (scopedError) return scopedError;

  const now = Date.now();
  const binds: unknown[] = [country, now];
  let sql =
    'SELECT l.id, l.country_code, l.slug, l.title, l.price_minor, ' +
    'l.currency_code, l.category_id, l.city_id, l.lat, l.lng, l.sort_at, ' +
    'cat.slug AS category_slug, cat.name_ar AS category_name_ar, ' +
    'loc.name_ar AS city_name_ar ' +
    'FROM listings l JOIN users u ON u.id = l.seller_id ' +
    'LEFT JOIN categories cat ON cat.id = l.category_id ' +
    'AND cat.country_code = l.country_code ' +
    'LEFT JOIN locations loc ON loc.id = l.city_id ' +
    'AND loc.country_code = l.country_code ';
  const fts = q
    ? expandedFtsQuery(q, { country, synonyms: await loadSynonymMap(db, country) })
    : null;
  if (fts !== null && (typeof fts !== 'string' || fts.length > 2000)) fail(500, 'internal_error');
  const tiles = mapStyleConfig(env as unknown as Record<string, unknown>);
  if (q && fts === null) {
    // A query with no searchable tokens matches nothing; it must never
    // widen into an unfiltered country map.
    return json({
      items: [], country, count: 0, tiles,
      center: await mapCenter(db, country, cityId),
      coverage: await mapCoverage(db, country, now),
    }, 200, publicCacheHeaders(country, explicit));
  }
  if (fts) {
    sql += 'JOIN listings_fts ON listings_fts.listing_id = l.id ';
  }
  sql += `WHERE ${PUBLIC_PREDICATE} AND u.status = 'active' ` +
    'AND u.deleted_at IS NULL AND l.lat IS NOT NULL AND l.lng IS NOT NULL ';
  if (fts) {
    sql += 'AND listings_fts.country_code = ? AND listings_fts MATCH ? ';
    binds.push(country, fts);
  }
  const b = parsed.bounds;
  if (b.min_lat !== null) { sql += 'AND l.lat BETWEEN ? AND ? '; binds.push(b.min_lat, b.max_lat); }
  if (b.min_lng !== null) { sql += 'AND l.lng BETWEEN ? AND ? '; binds.push(b.min_lng, b.max_lng); }
  if (categoryId) {
    // Parent category includes its descendants (same law as search).
    sql += 'AND l.category_id IN (WITH RECURSIVE sub(id) AS (' +
      'SELECT id FROM categories WHERE id = ? AND country_code = ? ' +
      'UNION ALL SELECT c.id FROM categories c JOIN sub ON c.parent_id = sub.id ' +
      'WHERE c.country_code = ?) SELECT id FROM sub) ';
    binds.push(categoryId, country, country);
  }
  if (cityId) {
    sql += 'AND (l.city_id = ? OR l.region_id = ? OR l.district_id = ?) ';
    binds.push(cityId, cityId, cityId);
  }
  if (priceParsed.min_price_minor !== null) {
    sql += 'AND l.price_minor IS NOT NULL AND l.price_minor >= ? ';
    binds.push(priceParsed.min_price_minor);
  }
  if (priceParsed.max_price_minor !== null) {
    sql += 'AND l.price_minor IS NOT NULL AND l.price_minor <= ? ';
    binds.push(priceParsed.max_price_minor);
  }
  if (near) {
    // Bounding-box prefilter (index-friendly), exact haversine below.
    const latDelta = near.radius_km / 111.32;
    const lngDelta = near.radius_km /
      (111.32 * Math.max(0.01, Math.cos((near.lat * Math.PI) / 180)));
    sql += 'AND l.lat BETWEEN ? AND ? AND l.lng BETWEEN ? AND ? ';
    binds.push(
      Math.max(-90, near.lat - latDelta), Math.min(90, near.lat + latDelta),
      Math.max(-180, near.lng - lngDelta), Math.min(180, near.lng + lngDelta),
    );
  }
  // Near queries rank by distance, so fetch a bounded candidate set
  // and sort in memory; plain viewport queries keep recency order.
  const fetchLimit = near ? Math.min(1000, limit * 5) : limit;
  sql += 'ORDER BY l.sort_at DESC, l.id DESC LIMIT ?';
  binds.push(fetchLimit);
  const result: unknown = await db.prepare(sql).bind(...binds).all();
  let pins = rowsOf(result, fetchLimit)
    .filter((r) => r.country_code === country && cleanId(r.id) &&
      cleanText(r.title, 1, 500) &&
      (r.price_minor === null || cleanInt(r.price_minor, 0, 1000000000000)) &&
      typeof r.currency_code === 'string' && CURRENCY_RE.test(r.currency_code) &&
      idOrNullOk(r.category_id) && idOrNullOk(r.city_id) &&
      typeof r.lat === 'number' && Number.isFinite(r.lat) && Math.abs(r.lat) <= 90 &&
      typeof r.lng === 'number' && Number.isFinite(r.lng) && Math.abs(r.lng) <= 180 &&
      cleanTs(r.sort_at))
    .map((r) => {
      const lat = roundCoord(r.lat as number);
      const lng = roundCoord(r.lng as number);
      const distanceKm = near && lat !== null && lng !== null
        ? Math.round(haversineKm(near.lat, near.lng, lat, lng) * 10) / 10
        : null;
      return {
        id: r.id, slug: cleanSlug(r.slug) ? r.slug : null, title: r.title,
        price_minor: r.price_minor,
        price: r.price_minor === null ? null
          : minorToMajor(r.price_minor as number, r.currency_code as string),
        currency_code: r.currency_code, currency: r.currency_code,
        category_id: r.category_id ?? null,
        category: cleanSlug(r.category_slug) ? r.category_slug : null,
        category_name_ar: cleanText(r.category_name_ar, 1, 200)
          ? r.category_name_ar : null,
        city_id: r.city_id ?? null,
        city: cleanText(r.city_name_ar, 1, 200) ? r.city_name_ar : null,
        country_code: country,
        lat, lng, distance_km: distanceKm,
      };
    });
  if (near) {
    pins = pins
      .filter((p) => p.distance_km !== null && p.distance_km <= near.radius_km)
      .sort((a, z) => (a.distance_km ?? 0) - (z.distance_km ?? 0))
      .slice(0, limit);
  }
  // Bottom-card cover + sample label: batched optional reads (a
  // pre-media/pre-0020 D1 answers honest null/0, never a fabricated
  // image and never an unlabeled sample when the flag exists).
  // Country-scoped like every query here; first ready image wins.
  const pinIds = pins.map((p) => p.id as string);
  const coverById = new Map<string, string>();
  const demoById = new Map<string, number>();
  // Chunk 90, not 100: country_code binds too and D1 caps a
  // statement at 100 bound parameters (100 ids + country = 101
  // silently failed both reads on a full chunk: no covers, and
  // real pins fail-closed as sample-labelled).
  for (let i = 0; i < pinIds.length; i += 90) {
    const chunk = pinIds.slice(i, i + 90);
    const marks = chunk.map(() => '?').join(',');
    try {
      const media = await db.prepare(
        'SELECT listing_id, r2_key FROM media_assets ' +
        'WHERE country_code = ? AND kind = \'image\' ' +
        "AND status = 'ready' AND deleted_at IS NULL " +
        `AND listing_id IN (${marks}) ` +
        'ORDER BY sort_order ASC, created_at ASC',
      ).bind(country, ...chunk).all();
      for (const r of rowsOf(media, chunk.length * 20)) {
        if (typeof r.listing_id !== 'string' ||
            coverById.has(r.listing_id)) continue;
        const url = mediaPublicUrl(
          env as unknown as Record<string, unknown>,
          typeof r.r2_key === 'string' ? r.r2_key : '', country);
        if (typeof url === 'string' && url) coverById.set(r.listing_id, url);
      }
    } catch { /* honest no-cover */ }
    try {
      // json_each PK probes (see stampDemoFlags): country+IN let
      // the planner scan the country partition for one page.
      const demo = await db.prepare(
        'SELECT l.id AS id, l.is_demo AS is_demo FROM json_each(?) j ' +
        'CROSS JOIN listings l ON l.id = j.value WHERE l.country_code = ?',
      ).bind(JSON.stringify(chunk), country).all();
      for (const r of rowsOf(demo, chunk.length)) {
        if (typeof r.id === 'string' && (r.is_demo === 0 || r.is_demo === 1)) {
          demoById.set(r.id, r.is_demo);
        }
      }
    } catch (err) {
      // Pre-0020: no sample flag exists. Any other failure fails
      // closed: label the chunk sample rather than risk an
      // unlabeled sample pin (badge law).
      if (!isMissingDemoColumn(err)) {
        for (const id of chunk) demoById.set(id, 1);
      }
    }
  }
  const enrichedPins = pins.map((p) => ({
    ...p,
    image: coverById.get(p.id as string) ?? null,
    images: coverById.has(p.id as string)
      ? [coverById.get(p.id as string)] : [],
    is_demo: demoById.get(p.id as string) ?? 0,
  }));
  return json({
    items: enrichedPins, country, count: enrichedPins.length, tiles,
    center: await mapCenter(db, country, cityId),
    coverage: await mapCoverage(db, country, now),
    filters: {
      category_id: categoryId, city_id: cityId, q: q ?? null,
      bounds: b, near,
      min_price_minor: priceParsed.min_price_minor,
      max_price_minor: priceParsed.max_price_minor,
    },
  }, 200, publicCacheHeaders(country, explicit));
}

/** Camera center: the selected location's own coordinates when it
 *  has them, else the country capital viewport. Source is named so
 *  clients never present a country center as the viewer's position. */
async function mapCenter(
  db: D1Database, country: string, cityId: string | null,
): Promise<Record<string, unknown> | null> {
  if (cityId) {
    const row = firstRow(await db.prepare(
      'SELECT id, name_ar, lat, lng FROM locations WHERE id = ? ' +
      'AND country_code = ? AND is_active = 1',
    ).bind(cityId, country).first());
    if (row && typeof row.lat === 'number' && Number.isFinite(row.lat) &&
        Math.abs(row.lat) <= 90 && typeof row.lng === 'number' &&
        Number.isFinite(row.lng) && Math.abs(row.lng) <= 180) {
      return {
        lat: roundCoord(row.lat), lng: roundCoord(row.lng), zoom: 11,
        source: 'city', city_id: cityId,
        city_ar: cleanText(row.name_ar, 1, 200) ? row.name_ar : null,
      };
    }
  }
  return countryCenter(country);
}

/** Coordinate coverage for the country: how many public listings can
 *  appear on the map at all. Measured live per request (two counts),
 *  so an empty map distinguishes "no listings" from "listings exist
 *  but carry no coordinates". */
// Coverage is a whole-country aggregate on every map request;
// cache it in-isolate per DB+country for 300s (counts move only
// on publish/expire, and the map pins themselves stay live).
const mapCoverageCache = new WeakMap<object,
  Map<string, { storedAt: number; value: Record<string, unknown> }>>();
async function mapCoverage(
  db: D1Database, country: string, now: number,
): Promise<Record<string, unknown>> {
  let perDb = mapCoverageCache.get(db);
  if (!perDb) { perDb = new Map(); mapCoverageCache.set(db, perDb); }
  const hit = perDb.get(country);
  if (hit && now - hit.storedAt <= 300_000) return hit.value;
  const value = await mapCoverageLive(db, country, now);
  perDb.set(country, { storedAt: now, value });
  return value;
}
async function mapCoverageLive(
  db: D1Database, country: string, now: number,
): Promise<Record<string, unknown>> {
  const row = firstRow(await db.prepare(
    'SELECT COUNT(*) AS total, ' +
    'SUM(CASE WHEN l.lat IS NOT NULL AND l.lng IS NOT NULL THEN 1 ELSE 0 END) AS with_coords ' +
    'FROM listings l JOIN users u ON u.id = l.seller_id ' +
    `WHERE ${PUBLIC_PREDICATE} AND u.status = 'active' AND u.deleted_at IS NULL`,
  ).bind(country, now).first());
  const total = row && cleanInt(row.total, 0, 1000000000) ? row.total : 0;
  const withCoords = row && cleanInt(row.with_coords, 0, 1000000000)
    ? row.with_coords : 0;
  return {
    country_code: country,
    active_listings: total,
    with_coordinates: withCoords,
    without_coordinates: Math.max(0, total - withCoords),
    coverage_pct: total > 0
      ? Math.round((withCoords / total) * 1000) / 10 : null,
  };
}

// --- Seller public profile + listings -----------------------------------
function foldDigits(str: string): string {
  return str.replace(/[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]/g, (c) => {
    const cp = c.codePointAt(0) ?? 0;
    const zero = cp >= 0xff10 ? 0xff10 : cp >= 0x06f0 ? 0x06f0 : 0x0660;
    return String(cp - zero);
  });
}
function strictLimit(url: URL, fallback: number, max: number): number {
  const raw = singleParam(url, 'limit', 'limit_invalid');
  if (raw === null) return fallback;
  const folded = foldDigits(raw);
  if (!/^[0-9]{1,10}$/.test(folded)) fail(400, 'limit_invalid');
  const n = Number(folded);
  if (!Number.isSafeInteger(n) || n < 1) fail(400, 'limit_invalid');
  return Math.min(n, max);
}
const verifiedAt = (v: unknown): boolean => cleanTs(v) && v > 0;
function strictSkip(url: URL): number {
  const raw = singleParam(url, 'skip', 'skip_invalid');
  if (raw === null) return 0;
  const folded = foldDigits(raw);
  if (!/^[0-9]{1,10}$/.test(folded)) fail(400, 'skip_invalid');
  const n = Number(folded);
  if (!Number.isSafeInteger(n) || n < 0) fail(400, 'skip_invalid');
  return Math.min(n, 100000);
}

// --- Seller profile legacy keys (matrix 2026-12-25) ----------------------
// FastAPI GET /sellers/{id} also returns name/avatar_url/bio/city/
// created_at/business_hours/seller_trust/seller_type/seller_type_basis/
// seriousness/verification/verified. Every value below traces to a real
// Workers source: users.display_name/created_at/profile_json (gap-routes
// presentMe fields), user_storefronts.business_hours_json (groupa
// storefront), seller_ratings + sold listings + open reports feeding the
// backend trust_lifecycle.compute_trust points (same table gap-routes
// myTrust uses), seller_filters.seller_level_trader_basis rules, and the
// existing gap-routes verificationBlock/seriousnessFor computations.
// Optional tables are fail-soft: a partial deploy yields honest
// null/empty values, never a fabricated score or a 500.
type SellerRow = Record<string, unknown>;
const TRADER_DECLARED = new Set([
  'dealer', 'trader', 'business', 'store', 'showroom', 'company',
  '\u0645\u0639\u0631\u0636', '\u062a\u0627\u062c\u0631',
]);

function sellerProfileJson(seller: SellerRow): SellerRow {
  try {
    const parsed: unknown = JSON.parse(
      typeof seller.profile_json === 'string' ? seller.profile_json : '{}');
    return isRow(parsed) ? parsed : {};
  } catch { return {}; }
}
const profileStr = (v: unknown, max: number): string | null =>
  cleanText(v, 1, max, true) ? v : null;

// U-005 unified store hours: one normalizer (groupa.mjs) for write
// and public read — valid sat..fri days only, strict HH:MM, legacy
// {text} read as note, note contact-masked (it leaked raw before).
function cleanBusinessHours(raw: unknown): SellerRow | null {
  return normalizeBusinessHours(raw).value as SellerRow | null;
}

async function sellerLegacyKeys(
  db: D1Database, country: string, seller: SellerRow, activeListings: number,
): Promise<SellerRow> {
  const sellerId = seller.id as string;
  const profile = sellerProfileJson(seller);
  const now = Date.now();
  const one = async (sql: string, binds: unknown[]): Promise<SellerRow> => {
    try {
      const row = firstRow(await db.prepare(sql).bind(...binds).first());
      return row ?? {};
    } catch { return {}; }
  };
  const store = await one(
    'SELECT store_name, store_slug, store_description, store_logo, store_cover, ' +
    'business_hours_json FROM user_storefronts ' +
    'WHERE user_id = ? AND country_code = ?', [sellerId, country]);
  const rating = await one(
    'SELECT AVG(stars) AS avg_stars, COUNT(*) AS rating_n ' +
    'FROM deal_ratings WHERE subject_id = ? AND country_code = ? ' +
    "AND status = 'revealed'", [sellerId, country]);
  const sold = await one(
    'SELECT COUNT(*) AS sold_n FROM deal_confirmations WHERE seller_id = ? ' +
    "AND country_code = ? AND status = 'confirmed'",
    [sellerId, country]);
  const followers = await one(
    'SELECT COUNT(*) AS follower_n FROM follows WHERE target_type = ? ' +
    'AND target_id = ? AND country_code = ?',
    ['seller', sellerId, country]);
  const reports = await one(
    'SELECT COUNT(*) AS report_n FROM reports WHERE target_id = ? ' +
    "AND country_code = ? AND target_type = 'user' " +
    "AND status IN ('open', 'reviewing')", [sellerId, country]);
  const num = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
  const ratingCount = Math.floor(num(rating.rating_n));
  const ratingAvg = ratingCount > 0
    ? Math.round(Math.min(5, num(rating.avg_stars)) * 10) / 10 : 0;
  const soldCount = Math.floor(num(sold.sold_n));
  const openReports = Math.floor(num(reports.report_n));
  const followersCount = Math.floor(num(followers.follower_n));

  let verification: SellerRow;
  try {
    verification = await verificationBlock({ db, user: seller, country });
  } catch {
    // Identity/licence tables not migrated yet: contact rung only,
    // derived from the real users timestamps, same block shape.
    const phoneOk = verifiedAt(seller.phone_verified_at);
    verification = {
      tier: phoneOk ? 'contact' : 'none',
      tier_level: phoneOk ? 1 : 0,
      levels: [],
      phone_verified: phoneOk,
      email_verified: verifiedAt(seller.email_verified_at),
      identity_verified: false, identity_expired: false,
      identity_verified_at: null, identity_expires_at: null,
      identity_method: null,
    };
  }

  // S09 single truth: trust-truth.computeTrust (confirmed deals
  // and deal ratings only; self-marked sold never counts).
  const ageDays = Math.max(0,
    Math.floor((now - (seller.created_at as number)) / 86400000));
  const trust = computeTrust({
    accountAgeDays: ageDays,
    emailVerified: verification.email_verified === true,
    phoneProven: verification.phone_verified === true,
    phoneVerifiedAt: typeof seller.phone_verified_at === 'number'
      ? seller.phone_verified_at : null,
    identityVerified: false,
    identityExpiresAt: null,
    licenceVerified: verification.licence_verified === true,
    licenceExpiresAt: typeof verification.licence_expires_at === 'string'
      ? Date.parse(verification.licence_expires_at) : null,
    confirmedDeals: soldCount,
    dealRatingAvg: ratingCount > 0 ? ratingAvg : null,
    dealRatingCount: ratingCount,
    activeListings,
    vouchesReceived: 0,
    openReports,
  });
  const score = trust.score;
  const tier = trust.tier;

  // seller_filters.seller_level_trader_basis, same three bases.
  const basis: string[] = [];
  for (const k of ['account_type', 'seller_type', 'type']) {
    const v = profile[k];
    if (typeof v === 'string' &&
        TRADER_DECLARED.has(v.trim().toLowerCase())) {
      basis.push('account'); break;
    }
  }
  const hours = cleanBusinessHours(store.business_hours_json);
  const configured = Boolean(
    profileStr(store.store_description, 1000) ||
    profileStr(store.store_logo, 500) ||
    profileStr(store.store_cover, 500) || hours);
  if (profileStr(store.store_name, 100) && configured) {
    basis.push('storefront');
  }
  if (activeListings >= 10) basis.push('active_volume');

  let seriousness: unknown = null;
  try {
    seriousness = (await seriousnessFor(db, sellerId, country)).summary;
  } catch { seriousness = null; }

  const avatar = profileStr(profile.avatar_url, 500);
  const bio = profileStr(profile.bio, 2000);
  return {
    name: seller.display_name,
    avatar_url: avatar && avatar.toLowerCase().startsWith('https://')
      ? avatar : null,
    // Public boundary: contact info masked exactly like the backend.
    bio: bio ? maskContactInfo(bio).slice(0, 2000) : null,
    city: profileStr(profile.city, 100),
    created_at: new Date(seller.created_at as number).toISOString(),
    business_hours: hours,
    // Public storefront contract (S03): saved store data must round-trip
    // to Web/Mobile, never appear empty while rows exist.
    store_name: profileStr(store.store_name, 100),
    store_slug: profileStr(store.store_slug, 120),
    store_description: (() => {
      const d = profileStr(store.store_description, 1000);
      return d ? maskContactInfo(d).slice(0, 1000) : null;
    })(),
    store_logo: (() => {
      const u = profileStr(store.store_logo, 500);
      return u && u.toLowerCase().startsWith('https://') ? u : null;
    })(),
    store_cover: (() => {
      const u = profileStr(store.store_cover, 500);
      return u && u.toLowerCase().startsWith('https://') ? u : null;
    })(),
    // Real aggregates; rating_avg is explicit null with no ratings,
    // never a fabricated 0. Counts are real (0 is a true count).
    rating_avg: ratingCount > 0 ? ratingAvg : null,
    rating_count: ratingCount,
    followers: followersCount,
    seller_trust: {
      tier, badge: trust.badge, score,
      earned: trust.earned, badges: trust.badges,
      criteria: trust.criteria,
      rating_avg: ratingCount > 0 ? ratingAvg : null,
      rating_count: ratingCount,
      confirmed_deals: soldCount,
      sold_count: soldCount,
    },
    seller_type: basis.length > 0 ? 'trader' : 'individual',
    seller_type_basis: basis,
    seriousness,
    verification,
    verified: false, // identity legally blocked (S09)
  };
}

async function sellerProfile(request: Request, env: Env, url: URL, sellerId: string): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbFor(env, country);
  if (!db) return dbNotConfigured();
  // Country-scoped: a seller whose home country differs is a 404,
  // indistinguishable from missing/suspended/deleted. The returned row
  // is verified too, so a query bug cannot relabel a foreign seller.
  let seller: SellerRow | null = null;
  try {
    seller = firstRow(await db.prepare(
      'SELECT id, country_code, display_name, created_at, profile_json, ' +
      'email_verified_at, phone_verified_at, phone_proof_method FROM users ' +
      "WHERE id = ? AND country_code = ? AND status = 'active' AND deleted_at IS NULL",
    ).bind(sellerId, country).first()) ?? null;
  } catch {
    // Pre-0055 partial deploy: no proof column, phone never verified.
    seller = firstRow(await db.prepare(
      'SELECT id, country_code, display_name, created_at, profile_json, ' +
      'email_verified_at, phone_verified_at FROM users ' +
      "WHERE id = ? AND country_code = ? AND status = 'active' AND deleted_at IS NULL",
    ).bind(sellerId, country).first()) ?? null;
  }
  if (!seller || seller.id !== sellerId || seller.country_code !== country ||
      !cleanText(seller.display_name, 1, 500) || !cleanTs(seller.created_at)) {
    return sellerNotFound();
  }
  const countRow = firstRow(await db.prepare(
    "SELECT COUNT(*) AS n FROM listings WHERE country_code = ? AND seller_id = ? " +
    "AND status = 'active' AND deleted_at IS NULL " +
    'AND (expires_at IS NULL OR expires_at > ?)',
  ).bind(country, sellerId, Date.now()).first());
  const activeListings = countOf(countRow);
  return json({
    id: seller.id,
    display_name: seller.display_name,
    country_code: country,
    member_since: seller.created_at,
    email_verified: verifiedAt(seller.email_verified_at),
    phone_verified: verifiedAt(seller.phone_verified_at) &&
      (seller.phone_proof_method === 'telegram_contact' ||
       seller.phone_proof_method === 'sms_otp'),
    active_listings: activeListings,
    ...await sellerLegacyKeys(db, country, seller, activeListings),
  }, 200, publicCacheHeaders(country, explicit));
}

async function sellerListings(request: Request, env: Env, url: URL, sellerId: string): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const limit = strictLimit(url, 20, 60);
  const skip = strictSkip(url);
  const db = dbFor(env, country);
  if (!db) return dbNotConfigured();
  const seller = firstRow(await db.prepare(
    "SELECT id, country_code FROM users WHERE id = ? AND country_code = ? " +
    "AND status = 'active' AND deleted_at IS NULL",
  ).bind(sellerId, country).first());
  if (!seller || seller.id !== sellerId || seller.country_code !== country) {
    return sellerNotFound();
  }
  const now = Date.now();
  // Free competitor-parity (2026-12-31): search inside a seller store
  // (?q=, Arabic-normalized over title_norm/desc_norm, LIKE wildcards
  // escaped) + category facet counts. Facets reflect the q-filtered
  // store BEFORE the optional ?category_id= filter (standard facet
  // semantics), bounded to 50 categories; no new table/migration.
  const rawQ = singleParam(url, 'q', 'q_invalid');
  if (rawQ !== null && (rawQ.length > 100 || CONTROL_OR_BIDI_RE.test(rawQ))) {
    fail(400, 'q_invalid');
  }
  const q = rawQ === null ? '' : String(normalizeArabic(rawQ)).trim();
  const categoryId = singleParam(url, 'category_id', 'category_id_invalid');
  if (categoryId !== null && !cleanId(categoryId)) {
    fail(400, 'category_id_invalid');
  }
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const qSql = q
    ? " AND (l.title_norm LIKE ? ESCAPE '\\' OR l.desc_norm LIKE ? ESCAPE '\\')"
    : '';
  const qBinds: unknown[] = q ? [like, like] : [];
  const catSql = categoryId ? ' AND l.category_id = ?' : '';
  const catBinds: unknown[] = categoryId ? [categoryId] : [];
  const totalRow = firstRow(await db.prepare(
    'SELECT COUNT(*) AS n FROM listings l WHERE l.country_code = ? ' +
    "AND l.seller_id = ? AND l.status = 'active' AND l.deleted_at IS NULL " +
    'AND (l.expires_at IS NULL OR l.expires_at > ?)' + qSql + catSql,
  ).bind(country, sellerId, now, ...qBinds, ...catBinds).first());
  const total = countOf(totalRow);
  const facetRes: unknown = await db.prepare(
    'SELECT l.category_id AS category_id, COUNT(*) AS n FROM listings l ' +
    'WHERE l.country_code = ? AND l.seller_id = ? ' +
    "AND l.status = 'active' AND l.deleted_at IS NULL " +
    'AND (l.expires_at IS NULL OR l.expires_at > ?)' + qSql +
    ' GROUP BY l.category_id ORDER BY n DESC, l.category_id ASC LIMIT 50',
  ).bind(country, sellerId, now, ...qBinds).all();
  const categories = rowsOf(facetRes, 50)
    .filter((r) => cleanId(r.category_id) && typeof r.n === 'number')
    .map((r) => ({ category_id: r.category_id, count: r.n }));
  const sort = singleParam(url, 'sort', 'sort_invalid') || 'newest';
  const order = {
    newest: 'l.sort_at DESC, l.id DESC',
    oldest: 'l.sort_at ASC, l.id ASC',
    price_asc: '(l.price_minor IS NULL) ASC, l.price_minor ASC, l.id DESC',
    price_desc: '(l.price_minor IS NULL) ASC, l.price_minor DESC, l.id DESC',
    views: 'l.view_count DESC, l.sort_at DESC, l.id DESC',
  }[sort];
  if (!order) fail(400, 'sort_invalid');
  const result: unknown = await db.prepare(
    `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
    `WHERE ${PUBLIC_PREDICATE} AND l.seller_id = ?` + qSql + catSql +
    ` ORDER BY ${order} LIMIT ? OFFSET ?`,
  ).bind(country, now, sellerId, ...qBinds, ...catBinds, limit, skip).all();
  const items = publicItems(result, country, limit);
  // Backend seller listings echo country_code; native country stays.
  return json({
    items, total, country, country_code: country,
    limit, skip, has_more: skip + items.length < total,
    ...(q ? { q: rawQ } : {}),
    ...(categoryId ? { category_id: categoryId } : {}),
    sort,
    facets: { categories },
  }, 200,
    publicCacheHeaders(country, explicit));
}

// --- Collections ----------------------------------------------------------
function cleanCollectionRow(
  row: Record<string, unknown> | null | undefined, country: string, expectedId?: string,
): row is Record<string, unknown> {
  return !!row && cleanId(row.id) &&
    (expectedId === undefined || row.id === expectedId) &&
    row.country_code === country && cleanId(row.owner_id) &&
    cleanText(row.title, 1, 80) && cleanTs(row.created_at) && cleanTs(row.updated_at);
}

async function collectionView(
  db: D1Database, row: Record<string, unknown>, viewerId?: string,
): Promise<Record<string, unknown>> {
  const country = row.country_code as string;
  // Live members only: a member since banned/deleted (or whose
  // account left the country) cannot open the collection, so they
  // must not inflate member_count/member_ids or fill the join cap.
  const membersResult: unknown = await db.prepare(
    'SELECT m.user_id FROM collection_members m ' +
    'JOIN users u ON u.id = m.user_id ' +
    'AND u.country_code = m.country_code ' +
    "AND u.status = 'active' AND u.deleted_at IS NULL " +
    'WHERE m.collection_id = ? AND m.country_code = ? ' +
    'ORDER BY m.joined_at ASC, m.user_id ASC LIMIT ?',
  ).bind(row.id, country, COLLECTION_MAX_MEMBERS).all();
  const memberIds: string[] = [];
  for (const m of rowsOf(membersResult, COLLECTION_MAX_MEMBERS)) {
    if (cleanId(m.user_id) && !memberIds.includes(m.user_id)) memberIds.push(m.user_id);
  }
  const itemsResult: unknown = await db.prepare(
    `SELECT ${LISTING_COLUMNS} FROM collection_items ci ` +
    'JOIN listings l ON l.id = ci.listing_id JOIN users u ON u.id = l.seller_id ' +
    'WHERE ci.collection_id = ? AND ci.country_code = ? AND ' +
    PUBLIC_PREDICATE.replaceAll('l.country_code = ?', 'l.country_code = ci.country_code') +
    ' ORDER BY ci.added_at ASC, l.id ASC LIMIT ?',
  ).bind(row.id, country, Date.now(), COLLECTION_MAX_ITEMS).all();
  return {
    id: row.id, title: row.title, owner_id: row.owner_id,
    country_code: country, created_at: row.created_at,
    // Privacy (S15): the member roster is owner-only; members see
    // the count, never who else is inside.
    ...(viewerId !== undefined && viewerId === row.owner_id
      ? { member_ids: memberIds } : {}),
    member_count: memberIds.length,
    is_owner: viewerId !== undefined && viewerId === row.owner_id,
    listings: publicItems(itemsResult, country, COLLECTION_MAX_ITEMS),
    note: 'مجموعة مشتركة للتنسيق فقط — الشراء والدفع خارج المنصة مباشرة مع البائع',
  };
}

function actorCountryMismatch(
  body: Record<string, unknown>, actor: Actor, url?: URL,
): Response | null {
  const values = [...bodyCountries(body), ...(url ? queryCountries(url) : [])];
  const explicit = distinctCountries(values);
  if (explicit !== null && explicit !== actor.user.country_code) {
    return errorJson(409, 'country_switch_required', 'country_switch_required',
      { account_country: actor.user.country_code });
  }
  return null;
}

async function createCollection(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/collections');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = actorCountryMismatch(body, actor, url);
  if (mismatch) return mismatch;
  if (typeof body.title === 'string' && CONTROL_OR_BIDI_RE.test(body.title)) {
    return errorJson(400, 'title_invalid', 'title_invalid');
  }
  if (Array.isArray(body.listing_ids) &&
      body.listing_ids.some((id) => typeof id === 'string' &&
        (id !== id.trim() || !cleanId(id)))) {
    return errorJson(400, 'listing_ids_invalid', 'listing_ids_invalid');
  }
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
  // Cap is per owner per country, like the mine list: collections
  // owned before an account country transfer stay in the old
  // country, invisible here, and must not fill this country's cap.
  const created: unknown = await actor.db.prepare(
    'INSERT INTO shared_collections (id, country_code, owner_id, title, created_at, updated_at) ' +
    'SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM shared_collections ' +
    'WHERE owner_id = ? AND country_code = ?) < 50',
  ).bind(id, country, actor.user.id, valid.title, now, now,
    actor.user.id, country).run();
  const createdChanges = metaChanges(created);
  if (createdChanges === 0) {
    return errorJson(429, 'collection_limit', 'collection_limit');
  }
  if (createdChanges !== 1) fail(500, 'internal_error');
  try {
    const batchResult: unknown = await actor.db.batch([
      actor.db.prepare(
        'INSERT INTO collection_members (collection_id, country_code, user_id, joined_at) VALUES (?, ?, ?, ?)',
      ).bind(id, country, actor.user.id, now),
      ...valid.listingIds.map((listingId) => actor.db.prepare(
        'INSERT INTO collection_items (collection_id, country_code, listing_id, added_by, added_at) ' +
        'VALUES (?, ?, ?, ?, ?)',
      ).bind(id, country, listingId, actor.user.id, now)),
    ]);
    if (!Array.isArray(batchResult) ||
        batchResult.length !== 1 + valid.listingIds.length ||
        batchResult.some((r) => metaChanges(r) !== 1)) {
      fail(500, 'internal_error');
    }
  } catch (e) {
    // The collection row exists but its members/items do not: remove
    // the orphan instead of reporting a half-created collection.
    try {
      await actor.db.prepare(
        'DELETE FROM shared_collections WHERE id = ? AND country_code = ?',
      ).bind(id, country).run();
    } catch { /* containment response below stands */ }
    throw e;
  }
  const row = firstRow(await actor.db.prepare(
    'SELECT * FROM shared_collections WHERE id = ? AND country_code = ?',
  ).bind(id, country).first());
  if (!cleanCollectionRow(row, country, id) || row.owner_id !== actor.user.id) {
    fail(500, 'internal_error');
  }
  return jsonNoStore(await collectionView(actor.db, row, actor.user.id), 201);
}

async function myCollections(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/collections/mine');
  if (!isActor(actor)) return actor.error;
  const mismatch = actorCountryMismatch({}, actor, url);
  if (mismatch) return mismatch;
  const country = actor.user.country_code;
  const result: unknown = await actor.db.prepare(
    'SELECT c.* FROM shared_collections c ' +
    'JOIN collection_members m ON m.collection_id = c.id AND m.country_code = c.country_code ' +
    'WHERE m.user_id = ? AND c.country_code = ? ORDER BY c.created_at DESC, c.id DESC LIMIT 50',
  ).bind(actor.user.id, country).all();
  const items = [];
  for (const row of rowsOf(result, 50)) {
    if (!cleanCollectionRow(row, country)) continue;
    items.push(await collectionView(actor.db, row, actor.user.id));
  }
  return jsonNoStore({ country_code: country, items });
}

async function joinCollection(
  request: Request, env: Env, url: URL, collectionId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/collections');
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOptional(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = actorCountryMismatch(body, actor, url);
  if (mismatch) return mismatch;
  const country = actor.user.country_code;
  const row = firstRow(await actor.db.prepare(
    'SELECT * FROM shared_collections WHERE id = ? AND country_code = ?',
  ).bind(collectionId, country).first());
  if (!cleanCollectionRow(row, country, collectionId)) return collectionNotFound();
  const existing = firstRow(await actor.db.prepare(
    'SELECT user_id, country_code FROM collection_members ' +
    'WHERE collection_id = ? AND user_id = ? AND country_code = ?',
  ).bind(collectionId, actor.user.id, country).first());
  if (existing !== null &&
      (existing === undefined || existing.user_id !== actor.user.id ||
       existing.country_code !== country)) {
    fail(500, 'internal_error');
  }
  if (!existing) {
    // S15 privacy: bare-id join is closed. The owner mints/rotates
    // an invite token; only its hash is stored.
    const tokenRaw = typeof body.invite_token === 'string'
      ? body.invite_token : url.searchParams.get('invite') ?? '';
    const storedHash = typeof row.invite_token_hash === 'string'
      ? row.invite_token_hash : null;
    if (!storedHash || tokenRaw.length < 16 || tokenRaw.length > 128 ||
        (await sha256HexText(tokenRaw)) !== storedHash) {
      return errorJson(403, 'collection_invite_invalid',
        'collection_invite_invalid');
    }
    const liveMembers =
      'SELECT COUNT(*) AS n FROM collection_members m ' +
      'JOIN users u ON u.id = m.user_id ' +
      'AND u.country_code = m.country_code ' +
      "AND u.status = 'active' AND u.deleted_at IS NULL " +
      'WHERE m.collection_id = ? AND m.country_code = ?';
    const countRow = firstRow(await actor.db.prepare(liveMembers)
      .bind(collectionId, country).first());
    if (countOf(countRow) >= COLLECTION_MAX_MEMBERS) {
      return errorJson(409, 'collection_full', 'collection_full');
    }
    const joined: unknown = await actor.db.prepare(
      'INSERT INTO collection_members (collection_id, country_code, user_id, joined_at) ' +
      'SELECT ?, ?, ?, ? WHERE (' + liveMembers + ') < ?',
    ).bind(collectionId, country, actor.user.id, Date.now(), collectionId, country, COLLECTION_MAX_MEMBERS).run();
    const changes = metaChanges(joined);
    if (changes === 0) {
      return errorJson(409, 'collection_full', 'collection_full');
    }
    if (changes !== 1) fail(500, 'internal_error');
  }
  return jsonNoStore(await collectionView(actor.db, row, actor.user.id));
}

async function addCollectionItem(
  request: Request, env: Env, url: URL, collectionId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/collections');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = actorCountryMismatch(body, actor, url);
  if (mismatch) return mismatch;
  if (typeof body.listing_id === 'string' &&
      (body.listing_id !== body.listing_id.trim() || !cleanId(body.listing_id))) {
    return errorJson(400, 'listing_id_invalid', 'listing_id_invalid');
  }
  const listingId = validateListingIdInput(body);
  if (!listingId) return errorJson(400, 'listing_id_invalid', 'listing_id_invalid');
  const country = actor.user.country_code;
  const row = firstRow(await actor.db.prepare(
    'SELECT c.* FROM shared_collections c ' +
    'JOIN collection_members m ON m.collection_id = c.id AND m.country_code = c.country_code ' +
    'WHERE c.id = ? AND c.country_code = ? AND m.user_id = ?',
  ).bind(collectionId, country, actor.user.id).first());
  if (!cleanCollectionRow(row, country, collectionId)) return collectionNotFound();
  if (!(await loadPublicListing(actor.db, country, listingId))) {
    return errorJson(404, 'listing_not_found', 'listing_not_found');
  }
  const existing = firstRow(await actor.db.prepare(
    'SELECT listing_id, country_code FROM collection_items ' +
    'WHERE collection_id = ? AND listing_id = ? AND country_code = ?',
  ).bind(collectionId, listingId, country).first());
  if (existing !== null &&
      (existing === undefined || existing.listing_id !== listingId ||
       existing.country_code !== country)) {
    fail(500, 'internal_error');
  }
  if (!existing) {
    // Count only live items -- the same join collectionView uses.
    // Items whose listing sold/paused/expired/was deleted are
    // invisible in both clients and their ids never surface there
    // to remove, so counting them filled the cap forever with an
    // empty-looking collection.
    const liveCount =
      'SELECT COUNT(*) AS n FROM collection_items ci ' +
      'JOIN listings l ON l.id = ci.listing_id ' +
      'AND l.country_code = ci.country_code ' +
      "AND l.status = 'active' AND l.deleted_at IS NULL " +
      'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
      'WHERE ci.collection_id = ? AND ci.country_code = ?';
    const countRow = firstRow(await actor.db.prepare(liveCount)
      .bind(Date.now(), collectionId, country).first());
    if (countOf(countRow) >= COLLECTION_MAX_ITEMS) {
      return errorJson(409, 'collection_full', 'collection_full');
    }
    const added: unknown = await actor.db.prepare(
      'INSERT INTO collection_items (collection_id, country_code, listing_id, added_by, added_at) ' +
      'SELECT ?, ?, ?, ?, ? WHERE (' + liveCount + ') < ?',
    ).bind(collectionId, country, listingId, actor.user.id, Date.now(),
      Date.now(), collectionId, country, COLLECTION_MAX_ITEMS).run();
    const changes = metaChanges(added);
    if (changes === 0) {
      return errorJson(409, 'collection_full', 'collection_full');
    }
    if (changes !== 1) fail(500, 'internal_error');
  }
  return jsonNoStore(await collectionView(actor.db, row, actor.user.id));
}

// --- Collection privacy/admin (S15): invite token, get, rename,
// delete, leave, remove item/member. Joining by bare id is closed:
// a non-member needs the owner's current invite token (hash only
// stored; rotating revokes every previously shared invite).
// sha256HexText: imported from ai-usage.ts (S16); S15 local copy removed at phase3 gate (identical impl).
async function loadCollectionFor(
  actor: Actor, collectionId: string, need: 'owner' | 'member' | 'any',
): Promise<Record<string, unknown> | null> {
  const country = actor.user.country_code;
  const row = firstRow(await actor.db.prepare(
    'SELECT * FROM shared_collections WHERE id = ? AND country_code = ?',
  ).bind(collectionId, country).first());
  if (!cleanCollectionRow(row, country, collectionId)) return null;
  if (need === 'any') return row;
  if (need === 'owner') return row.owner_id === actor.user.id ? row : null;
  const member = firstRow(await actor.db.prepare(
    'SELECT user_id FROM collection_members WHERE collection_id = ? ' +
    'AND user_id = ? AND country_code = ?',
  ).bind(collectionId, actor.user.id, country).first());
  return member ? row : null;
}
async function collectionInvite(
  request: Request, env: Env, url: URL, collectionId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/collections');
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOptional(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = actorCountryMismatch(body, actor, url);
  if (mismatch) return mismatch;
  const row = await loadCollectionFor(actor, collectionId, 'owner');
  if (!row) return collectionNotFound();
  const token = [...crypto.getRandomValues(new Uint8Array(24))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  await actor.db.prepare(
    'UPDATE shared_collections SET invite_token_hash = ?, ' +
    'updated_at = ? WHERE id = ? AND country_code = ?',
  ).bind(await sha256HexText(token), Date.now(), collectionId,
    actor.user.country_code).run();
  return jsonNoStore({
    ok: true, id: collectionId, invite_token: token,
    invite_path: `/collections/${collectionId}?invite=${token}`,
  });
}
async function collectionGet(
  request: Request, env: Env, url: URL, collectionId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/collections');
  if (!isActor(actor)) return actor.error;
  const mismatch = actorCountryMismatch({}, actor, url);
  if (mismatch) return mismatch;
  const row = await loadCollectionFor(actor, collectionId, 'member');
  if (!row) return collectionNotFound();
  return jsonNoStore(await collectionView(actor.db, row, actor.user.id));
}
async function collectionRename(
  request: Request, env: Env, url: URL, collectionId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/collections');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = actorCountryMismatch(body, actor, url);
  if (mismatch) return mismatch;
  const valid = validateCollectionInput({ title: body.title });
  if ('error' in valid) return errorJson(400, valid.error, valid.error);
  const row = await loadCollectionFor(actor, collectionId, 'owner');
  if (!row) return collectionNotFound();
  await actor.db.prepare(
    'UPDATE shared_collections SET title = ?, updated_at = ? ' +
    'WHERE id = ? AND country_code = ?',
  ).bind(valid.title, Date.now(), collectionId,
    actor.user.country_code).run();
  return jsonNoStore({ ok: true, id: collectionId, title: valid.title });
}
async function collectionDelete(
  request: Request, env: Env, url: URL, collectionId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/collections');
  if (!isActor(actor)) return actor.error;
  const mismatch = actorCountryMismatch({}, actor, url);
  if (mismatch) return mismatch;
  const row = await loadCollectionFor(actor, collectionId, 'owner');
  if (!row) return collectionNotFound();
  await actor.db.prepare(
    'DELETE FROM shared_collections WHERE id = ? AND country_code = ?',
  ).bind(collectionId, actor.user.country_code).run();
  return jsonNoStore({ ok: true, id: collectionId });
}
async function collectionLeave(
  request: Request, env: Env, url: URL, collectionId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/collections');
  if (!isActor(actor)) return actor.error;
  const mismatch = actorCountryMismatch({}, actor, url);
  if (mismatch) return mismatch;
  const row = await loadCollectionFor(actor, collectionId, 'member');
  if (!row) return collectionNotFound();
  if (row.owner_id === actor.user.id) {
    return errorJson(422, 'collection_owner_cannot_leave',
      'collection_owner_cannot_leave');
  }
  await actor.db.prepare(
    'DELETE FROM collection_members WHERE collection_id = ? ' +
    'AND user_id = ? AND country_code = ?',
  ).bind(collectionId, actor.user.id, actor.user.country_code).run();
  return jsonNoStore({ ok: true, id: collectionId, left: true });
}
async function collectionRemoveItem(
  request: Request, env: Env, url: URL,
  collectionId: string, listingId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/collections');
  if (!isActor(actor)) return actor.error;
  const mismatch = actorCountryMismatch({}, actor, url);
  if (mismatch) return mismatch;
  const row = await loadCollectionFor(actor, collectionId, 'member');
  if (!row) return collectionNotFound();
  const isOwner = row.owner_id === actor.user.id;
  const res: unknown = await actor.db.prepare(
    'DELETE FROM collection_items WHERE collection_id = ? ' +
    'AND listing_id = ? AND country_code = ?' +
    (isOwner ? '' : ' AND added_by = ?'),
  ).bind(...(isOwner
    ? [collectionId, listingId, actor.user.country_code]
    : [collectionId, listingId, actor.user.country_code, actor.user.id]))
    .run();
  return jsonNoStore({ ok: true, removed: (metaChanges(res) ?? 0) > 0 });
}
async function collectionRemoveMember(
  request: Request, env: Env, url: URL,
  collectionId: string, memberId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/collections');
  if (!isActor(actor)) return actor.error;
  const mismatch = actorCountryMismatch({}, actor, url);
  if (mismatch) return mismatch;
  const row = await loadCollectionFor(actor, collectionId, 'owner');
  if (!row) return collectionNotFound();
  if (memberId === actor.user.id) {
    return errorJson(422, 'collection_owner_cannot_be_removed',
      'collection_owner_cannot_be_removed');
  }
  const res: unknown = await actor.db.prepare(
    'DELETE FROM collection_members WHERE collection_id = ? ' +
    'AND user_id = ? AND country_code = ?',
  ).bind(collectionId, memberId, actor.user.country_code).run();
  return jsonNoStore({ ok: true, removed: (metaChanges(res) ?? 0) > 0 });
}

// --- Share-pack + neighbors ----------------------------------------------
function safeSiteUrl(env: Env, url: URL): string {
  const raw = (env as unknown as Record<string, unknown> | null)?.PUBLIC_SITE_URL;
  if (typeof raw === 'string' && raw.trim() !== '' && raw === raw.trim() &&
      !CONTROL_OR_BIDI_RE.test(raw) && !raw.includes(' ')) {
    try {
      const parsed = new URL(raw);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
          !parsed.username && !parsed.password && !parsed.search && !parsed.hash &&
          /^[A-Za-z0-9._~/-]*$/.test(parsed.pathname) &&
          !parsed.pathname.includes('..')) {
        return parsed.origin + parsed.pathname.replace(/\/+$/, '');
      }
    } catch { /* fall through to request origin */ }
  }
  return url.origin;
}

// Backend reaudit_gaps.share_pack parity keys (links/poster/qr_payload)
// beside the native sharePack body. Text cleaning mirrors _clean_text
// (whitespace collapse, then code-point slice); quoting mirrors
// urllib quote(safe='') (encodeURIComponent leaves !'()* bare).
function cleanShareText(value: unknown, limit: number): string {
  return [...String(value ?? '').replace(/\s+/g, ' ').trim()]
    .slice(0, limit).join('');
}
function pythonQuote(value: string): string {
  return encodeURIComponent(value).replace(/[!\'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
}

async function listingSharePack(request: Request, env: Env, url: URL, id: string): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbFor(env, country);
  if (!db) return dbNotConfigured();
  const row = await loadPublicListing(db, country, id);
  if (!row) return listingNotFound();
  const pack = sharePack({ siteUrl: safeSiteUrl(env, url), listing: row });
  const packUrl = typeof pack.url === 'string' ? pack.url : '';
  const priceText = typeof pack.price_text === 'string' ? pack.price_text : '';
  const text = cleanShareText(`${row.title} ${priceText}`.trim(), 200);
  const encodedUrl = pythonQuote(packUrl);
  const encodedText = pythonQuote(text);
  return json({
    ...pack,
    qr_payload: packUrl,
    poster: {
      title: cleanShareText(row.title, 120),
      price_text: cleanShareText(priceText, 60),
      url: packUrl,
    },
    links: {
      whatsapp: `https://wa.me/?text=${encodedText}%20${encodedUrl}`,
      telegram: `https://t.me/share/url?url=${encodedUrl}&text=${encodedText}`,
      facebook: `https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}`,
      x: `https://twitter.com/intent/tweet?text=${encodedText}&url=${encodedUrl}`,
    },
  }, 200, publicCacheHeaders(country, explicit));
}

async function listingNeighbors(request: Request, env: Env, url: URL, id: string): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbFor(env, country);
  if (!db) return dbNotConfigured();
  const current = await loadPublicListing(db, country, id);
  if (!current || !cleanId(current.category_id) || !cleanId(current.city_id) ||
      !cleanTs(current.sort_at)) {
    return listingNotFound();
  }
  const now = Date.now();
  const brief = (row: Record<string, unknown> | null | undefined) => (
    row && cleanListingRow(row, country) && row.id !== id
      ? { id: row.id, slug: cleanSlug(row.slug) ? row.slug : null,
          title: row.title, country_code: country }
      : null);
  // Neighbors/related are same country + same city + same category;
  // never widened to another city or country when the city is empty.
  const newer = firstRow(await db.prepare(
    `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
    `WHERE ${PUBLIC_PREDICATE} AND l.category_id = ? AND l.city_id = ? AND l.id <> ? ` +
    'AND (l.sort_at > ? OR (l.sort_at = ? AND l.id > ?)) ' +
    'ORDER BY l.sort_at ASC, l.id ASC LIMIT 1',
  ).bind(country, now, current.category_id, current.city_id, id,
    current.sort_at, current.sort_at, id).first());
  const older = firstRow(await db.prepare(
    `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
    `WHERE ${PUBLIC_PREDICATE} AND l.category_id = ? AND l.city_id = ? AND l.id <> ? ` +
    'AND (l.sort_at < ? OR (l.sort_at = ? AND l.id < ?)) ' +
    'ORDER BY l.sort_at DESC, l.id DESC LIMIT 1',
  ).bind(country, now, current.category_id, current.city_id, id,
    current.sort_at, current.sort_at, id).first());
  const relatedResult: unknown = await db.prepare(
    `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
    `WHERE ${PUBLIC_PREDICATE} AND l.category_id = ? AND l.city_id = ? AND l.id <> ? ` +
    'ORDER BY l.sort_at DESC, l.id DESC LIMIT 12',
  ).bind(country, now, current.category_id, current.city_id, id).all();
  // Backend listing_neighbors returns category = the listing's top
  // category key; D1 stores category_id (a subcategory row's
  // parent_id is the top row), so resolve the top slug. A missing/
  // inactive category row yields null, never a guessed slug.
  const catRow = await categoryRow(db, country, 'id',
    current.category_id as string);
  const parentRow = catRow?.parent_id
    ? await categoryRow(db, country, 'id', catRow.parent_id) : null;
  return json({
    next: brief(newer), previous: brief(older),
    related: publicItems(relatedResult, country, 12, id),
    country_code: country, category_id: current.category_id,
    category: parentRow?.slug ?? catRow?.slug ?? null,
    city_id: current.city_id,
  }, 200, publicCacheHeaders(country, explicit));
}

// --- Valuation statistics ---------------------------------------------------
// Backend valuation is deterministic comparable statistics, not AI
// (server.py _valuation_payload 7143): widening scopes
// city+subcategory -> country+subcategory (or city+category when no
// subcategory) -> country+category, estimate and days widening
// independently, each stopping at the first scope clearing its
// 8-sample honesty gate (decision_numbers.py 500/518), per-seller cap
// 3 (_cap_per_seller 7125), newest 500 rows per scope. D1 mapping:
// category_id is the single category column (a subcategory is a
// categories row whose parent_id is the top category; the
// country_category scope covers the top row plus its children),
// price_minor/100 is the major-unit price (backend price > 1 major
// becomes price_minor > 100, ceiling 1e12 major), price_type
// fixed/negotiable is the no-free/on-request/auction law, and the
// sold scope swaps active+expiry for status='sold' + sold_at +
// renewed_at IS NULL (backend republish exclusion; D1 has no
// republish_count). Sample (is_demo) and non-active-seller rows are
// excluded like every other market-stat surface (owner law: samples
// never move the market; only a pre-0020 schema may drop the demo
// clause). Deviations: configured/reason stay the native
// AI-provider keys while
// estimate_reason/expected_days_reason carry the backend values.
interface ValuationTarget {
  categoryId: string | null;
  subcategoryId: string | null;
  cityId: string | null;
  cityPresent: boolean;
  excludeId: string | null;
  subjectPrice: number | null;
  attrs?: NarrowingAttrs | null;
}
interface CategoryRow { id: string; slug: string; parent_id: string | null }

function roundHalfEven(value: number, digits: number): number {
  const factor = 10 ** digits;
  const scaled = value * factor;
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  const rounded = diff > 0.5 + 1e-9 ? floor + 1
    : diff < 0.5 - 1e-9 ? floor
    : floor % 2 === 0 ? floor : floor + 1;
  return rounded / factor;
}
function quantileOf(sorted: number[], q: number): number {
  const idx = Math.min(sorted.length - 1,
    Math.max(0, roundHalfEven(q * (sorted.length - 1), 0)));
  return sorted[idx]!;
}
function capPerSeller<T extends Record<string, unknown>>(rows: T[]): T[] {
  const seen = new Map<string, number>();
  const out: T[] = [];
  for (const row of rows) {
    const seller = row.seller_id;
    if (typeof seller === 'string' && seller !== '') {
      const count = seen.get(seller) ?? 0;
      if (count >= 3) continue;
      seen.set(seller, count + 1);
    }
    out.push(row);
  }
  return out;
}

async function categoryRow(
  db: D1Database, country: string, column: 'id' | 'slug', value: string,
): Promise<CategoryRow | null> {
  const row = firstRow(await db.prepare(
    `SELECT id, slug, parent_id, country_code FROM categories ` +
    `WHERE ${column} = ? AND country_code = ? AND is_active = 1`,
  ).bind(value, country).first());
  if (row === undefined) fail(500, 'internal_error');
  if (!row) return null;
  if (!cleanId(row.id) || row.country_code !== country ||
      typeof row.slug !== 'string' || !SLUG_RE.test(row.slug) ||
      !(row.parent_id === null || cleanId(row.parent_id))) {
    fail(500, 'internal_error');
  }
  return { id: row.id, slug: row.slug, parent_id: row.parent_id };
}

async function valuationBody(
  db: D1Database | null, country: string, currency: string | null,
  listingId: string | null, target: ValuationTarget,
): Promise<Record<string, unknown>> {
  const base = aiValuationBody(country, currency, listingId);
  let estimate: Record<string, unknown> | null = null;
  let position: Record<string, unknown> | null = null;
  let days: Record<string, unknown> | null = null;
  let estimateSamples = 0;
  let daysSamples = 0;
  let estimateFilters: string[] = [];
  let daysFilters: string[] = [];
  if (db && currency && (target.categoryId || target.subcategoryId)) {
    const now = Date.now();
    const scopes: { name: string; sub: boolean; city: boolean }[] = [];
    if (target.subcategoryId && target.cityPresent) {
      scopes.push({ name: 'city_subcategory', sub: true, city: true });
    }
    if (target.subcategoryId) {
      scopes.push({ name: 'country_subcategory', sub: true, city: false });
    } else if (target.cityPresent) {
      scopes.push({ name: 'city_category', sub: false, city: true });
    }
    scopes.push({ name: 'country_category', sub: false, city: false });
    // S16 narrowing: brand/model/condition/year filters on the
    // comparable sample (attrs_json aliases + condition column).
    // Narrowed scopes are tried first; widening drops the filters
    // and says so via filters_applied, never silently.
    const attrs = target.attrs ?? null;
    const attrKeys = narrowingKeys(attrs);
    const attrWhere = (useAttrs: boolean) => {
      if (!useAttrs || !attrs || attrKeys.length === 0) {
        return { sql: '', binds: [] as unknown[], keys: [] as string[] };
      }
      const clauses: string[] = [];
      const binds: unknown[] = [];
      const jsonAny = (keys: string[]) => '(' + keys.map((k) =>
        `lower(trim(CAST(json_extract(l.attrs_json, '$.${k}') AS TEXT))) = ?`
      ).join(' OR ') + ')';
      if (attrs.brand) {
        const keys = ['brand', 'make', 'car_brand', 'phone_brand'];
        clauses.push(jsonAny(keys));
        binds.push(...keys.map(() => attrs.brand));
      }
      if (attrs.model) {
        const keys = ['model', 'car_model', 'phone_model'];
        clauses.push(jsonAny(keys));
        binds.push(...keys.map(() => attrs.model));
      }
      if (attrs.condition) {
        clauses.push("(l.condition = ? OR lower(trim(CAST(" +
          "json_extract(l.attrs_json, '$.condition') AS TEXT))) = ?)");
        binds.push(attrs.condition, attrs.condition);
      }
      if (attrs.year) {
        clauses.push("(CAST(json_extract(l.attrs_json, '$.year') AS INTEGER) " +
          'BETWEEN ? AND ? OR CAST(json_extract(l.attrs_json, ' +
          "'$.model_year') AS INTEGER) BETWEEN ? AND ?)");
        binds.push(attrs.year - 1, attrs.year + 1,
          attrs.year - 1, attrs.year + 1);
      }
      return { sql: ' AND ' + clauses.join(' AND '), binds, keys: attrKeys };
    };
    type Scope = { name: string; sub: boolean; city: boolean; narrowed: boolean };
    const widened: Scope[] = [];
    for (const scope of scopes) {
      if (attrKeys.length) widened.push({ ...scope, narrowed: true });
      widened.push({ ...scope, narrowed: false });
    }
    const scopeWhere = (scope: Scope) => {
      const clauses: string[] = [];
      const binds: unknown[] = [];
      if (scope.sub) {
        clauses.push('l.category_id = ?');
        binds.push(target.subcategoryId);
      } else {
        clauses.push(
          'l.category_id IN (SELECT id FROM categories ' +
          'WHERE country_code = ? AND (id = ? OR parent_id = ?))');
        binds.push(country, target.categoryId, target.categoryId);
      }
      if (scope.city) {
        clauses.push('l.city_id = ?');
        binds.push(target.cityId);
      }
      if (target.excludeId) {
        clauses.push('l.id <> ?');
        binds.push(target.excludeId);
      }
      const attr = attrWhere(scope.narrowed);
      return {
        sql: (clauses.length ? ' AND ' + clauses.join(' AND ') : '') + attr.sql,
        binds: [...binds, ...attr.binds], filterKeys: attr.keys,
      };
    };
    for (const scope of widened) {
      if (scope.city && !target.cityId) continue;
      const where = scopeWhere(scope);
      const activeSql = (demo: string) =>
        'SELECT l.seller_id, l.price_minor FROM listings l ' +
        'JOIN users u ON u.id = l.seller_id ' +
        'AND u.country_code = l.country_code ' +
        "WHERE l.country_code = ? AND l.status = 'active' " +
        'AND l.deleted_at IS NULL ' +
        'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
        'AND l.price_minor > 100 AND l.price_minor <= 100000000000000 ' +
        'AND l.currency_code = ? ' +
        "AND u.status = 'active' AND u.deleted_at IS NULL" + demo +
        " AND l.price_type IN ('fixed', 'negotiable')" + where.sql +
        ' ORDER BY l.created_at DESC, l.id DESC LIMIT 500';
      let rows;
      try {
        rows = rowsOf(await db.prepare(activeSql(' AND l.is_demo = 0'))
          .bind(country, now, currency, ...where.binds).all(), 500);
      } catch (err) {
        if (!isMissingDemoColumn(err)) throw err;
        rows = rowsOf(await db.prepare(activeSql(''))
          .bind(country, now, currency, ...where.binds).all(), 500);
      }
      for (const row of rows) {
        if (!cleanId(row.seller_id) ||
            !cleanInt(row.price_minor, 101, 100000000000000)) {
          fail(500, 'internal_error');
        }
      }
      const prices = capPerSeller(rows)
        .map((row) => minorToMajor(row.price_minor as number,
          currency) ?? 0)
        .sort((a, b) => a - b);
      if (!scope.narrowed) {
        estimateSamples = Math.max(estimateSamples, prices.length);
      } else if (prices.length >= 8) {
        estimateSamples = prices.length;
      }
      if (prices.length < 8) continue;
      estimateFilters = where.filterKeys;
      estimate = {
        median: roundHalfEven(quantileOf(prices, 0.5), 2),
        p25: roundHalfEven(quantileOf(prices, 0.25), 2),
        p75: roundHalfEven(quantileOf(prices, 0.75), 2),
        samples: prices.length,
        scope: scope.name,
        confidence: prices.length >= 50 ? 'high'
          : prices.length >= 20 ? 'medium' : 'low',
        filters_applied: where.filterKeys,
        price_basis: 'asking_prices',
      };
      const subject = target.subjectPrice;
      if (subject !== null && subject > 0) {
        const below = prices.filter((p) => p < subject).length;
        const equal = prices.filter((p) => p === subject).length;
        const percentile = roundHalfEven(
          100 * (below + 0.5 * equal) / prices.length, 1);
        position = {
          price: subject,
          percentile,
          band: percentile <= 25 ? 'deal' : percentile <= 75 ? 'fair' : 'high',
          median: quantileOf(prices, 0.5),
          p25: quantileOf(prices, 0.25),
          p75: quantileOf(prices, 0.75),
          min: prices[0],
          max: prices[prices.length - 1],
          samples: prices.length,
          scope: scope.name,
        };
      }
      break;
    }
    for (const scope of widened) {
      if (scope.city && !target.cityId) continue;
      const where = scopeWhere(scope);
      const soldSql = (demo: string) =>
        'SELECT l.seller_id, l.created_at, l.sold_at FROM listings l ' +
        'JOIN users u ON u.id = l.seller_id ' +
        'AND u.country_code = l.country_code ' +
        "WHERE l.country_code = ? AND l.status = 'sold' " +
        'AND l.deleted_at IS NULL AND l.sold_at IS NOT NULL ' +
        'AND l.sold_at <= ? AND l.renewed_at IS NULL ' +
        'AND l.price_minor > 100 AND l.price_minor <= 100000000000000 ' +
        'AND l.currency_code = ? ' +
        "AND u.status = 'active' AND u.deleted_at IS NULL" + demo +
        " AND l.price_type IN ('fixed', 'negotiable')" + where.sql +
        ' ORDER BY l.sold_at DESC, l.id DESC LIMIT 500';
      let rows;
      try {
        rows = rowsOf(await db.prepare(soldSql(' AND l.is_demo = 0'))
          .bind(country, now + 3600000, currency, ...where.binds).all(), 500);
      } catch (err) {
        if (!isMissingDemoColumn(err)) throw err;
        rows = rowsOf(await db.prepare(soldSql(''))
          .bind(country, now + 3600000, currency, ...where.binds).all(), 500);
      }
      const durations: number[] = [];
      for (const row of capPerSeller(rows)) {
        if (!cleanTs(row.created_at) || !cleanTs(row.sold_at)) continue;
        const duration = ((row.sold_at as number) -
          (row.created_at as number)) / 86400000;
        if (duration >= 0 && duration <= 3650) durations.push(duration);
      }
      durations.sort((a, b) => a - b);
      if (!scope.narrowed) {
        daysSamples = Math.max(daysSamples, durations.length);
      } else if (durations.length >= 8) {
        daysSamples = durations.length;
      }
      if (durations.length < 8) continue;
      daysFilters = where.filterKeys;
      const median = quantileOf(durations, 0.5);
      days = {
        median_days: roundHalfEven(median, 1),
        p25_days: roundHalfEven(quantileOf(durations, 0.25), 1),
        p75_days: roundHalfEven(quantileOf(durations, 0.75), 1),
        samples: durations.length,
        scope: scope.name,
        band: median <= 14 ? 'fast' : median <= 45 ? 'typical' : 'slow',
        filters_applied: where.filterKeys,
      };
      break;
    }
  }
  return {
    ...base,
    estimate,
    estimate_reason: estimate ? null : 'insufficient_samples',
    estimate_samples: estimateSamples,
    expected_days_to_sell: days,
    expected_days_reason: days ? null : 'insufficient_samples',
    expected_days_samples: daysSamples,
    position,
    filters_applied: estimateFilters,
    expected_days_filters_applied: daysFilters,
    price_basis: 'asking_prices',
    sample_size: estimateSamples,
    confidence: estimate ? estimate.confidence : null,
  };
}


interface AiTarget {
  category: CategoryRow | null;
  subcategory: CategoryRow | null;
  cityId: string | null;
  cityEcho: string | null;
}

/** Resolve category/subcategory/city inputs (ids or legacy slugs) to
 *  in-country rows. Shared by price suggestion and valuation so both
 *  widen over identical scopes. Unknown legacy labels stay labels
 *  (zero comparables), a subcategory outside its category is a 400. */
async function resolveAiTarget(
  db: D1Database | null, country: string,
  value: Record<string, unknown>,
): Promise<AiTarget | { error: Response }> {
  const label = (key: string): string | null =>
    typeof value[key] === 'string' && value[key] !== ''
      ? value[key] as string : null;
  let category: CategoryRow | null = null;
  let subcategory: CategoryRow | null = null;
  let cityId: string | null = label('city_id');
  let cityEcho: string | null = label('city');
  if (db) {
    const categoryKey = label('category_id') ?? label('category');
    if (categoryKey) {
      category = await categoryRow(db, country,
        label('category_id') ? 'id' : 'slug',
        label('category_id') ? categoryKey : categoryKey.toLowerCase());
    }
    const subcategoryKey = label('subcategory_id') ?? label('subcategory');
    if (subcategoryKey) {
      subcategory = await categoryRow(db, country,
        label('subcategory_id') ? 'id' : 'slug',
        label('subcategory_id')
          ? subcategoryKey : subcategoryKey.toLowerCase());
    }
    if (!category && subcategory?.parent_id) {
      category = await categoryRow(db, country, 'id', subcategory.parent_id);
    }
    if (category?.parent_id && !subcategory) {
      subcategory = category;
      category = await categoryRow(db, country, 'id', category.parent_id);
    }
    if (subcategory && category && subcategory.parent_id !== category.id) {
      return { error: errorJson(400, 'subcategory_invalid', 'subcategory_invalid') };
    }
    if (cityId) {
      const row = firstRow(await db.prepare(
        'SELECT id, slug, country_code FROM locations ' +
        'WHERE id = ? AND country_code = ? AND is_active = 1',
      ).bind(cityId, country).first());
      if (row === undefined) return { error: internalError() };
      if (row && typeof row.slug === 'string' && SLUG_RE.test(row.slug)) {
        cityEcho = cityEcho ?? row.slug;
      }
    } else if (cityEcho) {
      const row = firstRow(await db.prepare(
        'SELECT id, slug, country_code FROM locations ' +
        'WHERE country_code = ? AND is_active = 1 ' +
        'AND (slug = ? OR name_ar = ?) LIMIT 1',
      ).bind(country, cityEcho.toLowerCase(), cityEcho).first());
      if (row === undefined) return { error: internalError() };
      if (row && cleanId(row.id) && row.country_code === country) {
        cityId = row.id;
      }
    }
  }
  return { category, subcategory, cityId, cityEcho };
}

// S16 privacy disclosure + manual fallback contract: every autofill
// answer (success, no provider, quota exhausted, provider failure
// shape) states that the compressed photo is sent to an external AI
// provider and that manual posting stays fully available and free.
const AI_PRIVACY = {
  photo_sent_to_external_provider: true,
  provider: 'gemini',
  exif_stripped_by_client_reencode: true,
  max_image_dim: AI_IMAGE_MAX_DIM,
  max_image_bytes: AI_IMAGE_MAX_BYTES,
  manual_posting_always_available: true,
  free: true,
  // U-038: classical face/plate heuristic runs server-side on
  // the decoded photo BEFORE any provider call; detected
  // regions require explicit privacy_ack, else the photo is
  // not sent. Heuristic warning, not a guarantee of absence.
  face_plate_check_before_send: true,
};
const manualBody = (base: Record<string, unknown>, reason: string,
  extra: Record<string, unknown> = {}) => ({
  ...base, configured: false, reason, manual_available: true,
  privacy: AI_PRIVACY, ...extra,
});

// In-isolate replay cache for idempotent retries (10 min): the
// durable ledger stores only hashes, never the suggestion content,
// so a lost response can be replayed from memory without a second
// provider call; after eviction the ledger answers duplicate_request
// and the manual path remains complete.
const autofillReplay = new Map<string,
  { at: number; body: Record<string, unknown> }>();

/** Listing autofill / description aid. One unified image contract
 *  (web/mobile, photo/video frame): re-encoded EXIF-stripped
 *  JPEG/PNG/WebP <=1600px <=2MiB, verified by magic bytes + header
 *  dimensions before any provider call. Category/fields are
 *  validated against the in-country taxonomy schema, contact/links
 *  are masked, price comes from narrowed comparables, and a durable
 *  per-user daily quota + idempotency ledger caps provider cost.
 *  No provider / quota exhausted = honest manual fallback, free. */
async function aiAutofill(
  env: Env, country: string, db: D1Database | null,
  currency: string | null, body: Record<string, unknown>,
  value: Record<string, unknown>, actorId: string,
): Promise<Response> {
  const base = aiDescriptionBody(country);
  let image: { mime: string; data: string; width: number;
    height: number; sizeBytes: number } | null = null;
  if ('image_base64' in body && body.image_base64 !== null &&
      body.image_base64 !== undefined) {
    const parsed = parseAiImage(body.image_base64);
    if ('error' in parsed) {
      return errorJson(400, parsed.error, parsed.error,
        { manual_available: true, privacy: AI_PRIVACY });
    }
    image = parsed;
    // U-038 privacy gate BEFORE quota/provider: decode the
    // photo server-side (PNG/JPEG pure-JS, no paid service)
    // and run the classical face/plate heuristic. Detected
    // regions stop the send unless the seller explicitly
    // acknowledges (privacy_ack: true) -- they can blur/crop
    // or post manually. Undecodable (WebP/progressive) is
    // disclosed as unobserved, never claimed clean.
    let privacyCheck: Record<string, unknown> = {
      method: 'unobserved', faces: null, plates: null };
    try {
      const bin = atob(image.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        bytes[i] = bin.charCodeAt(i);
      }
      const decoded = await decodeImagePixels(bytes, image.mime);
      if (decoded !== null) {
        const found = detectPrivacyRegions(decoded);
        privacyCheck = {
          method: 'classical_heuristic',
          faces: found.faces, plates: found.plates,
        };
        if ((found.faces.length > 0 || found.plates.length > 0) &&
            body.privacy_ack !== true) {
          return errorJson(422, 'privacy_regions_detected',
            'privacy_regions_detected', {
              manual_available: true, privacy: AI_PRIVACY,
              privacy_check: privacyCheck,
              hint: 'blur_or_crop_or_resend_with_privacy_ack',
            });
        }
      }
    } catch { /* fail-open disclosed as unobserved above */ }
    (image as Record<string, unknown>).privacy_check = privacyCheck;
  }
  for (const key of ['category_key', 'subcategory_key']) {
    if (key in body && body[key] !== null && body[key] !== undefined &&
        (typeof body[key] !== 'string' ||
         (body[key] as string).length > 128 ||
         CONTROL_OR_BIDI_RE.test(body[key] as string))) {
      return errorJson(400, `${key}_invalid`, `${key}_invalid`);
    }
  }
  const idempotencyKey = cleanIdempotencyKey(body.idempotency_key);
  if (body.idempotency_key !== undefined &&
      body.idempotency_key !== null && !idempotencyKey) {
    return errorJson(400, 'idempotency_key_invalid',
      'idempotency_key_invalid');
  }
  const quality = cleanImageQuality(body.image_quality,
    image ? { width: image.width, height: image.height } : null);
  // Stored admin ai_config governs (enabled/order/primary/
  // per-provider enabled); env order is only the fallback.
  const aiConfig = await loadAiConfig(db, country);
  const resolvedKey = await resolveAiProviderForCountry(env, db, country);
  if (!resolvedKey) {
    const status = aiProviderStatusWithConfig(env, aiConfig);
    return jsonNoStore(manualBody(base,
      status.admin_disabled
        ? 'ai_disabled_by_admin'
        : status.emergent_proxy_key_present
          ? 'emergent_proxy_key_unusable_on_workers'
          : 'ai_provider_not_configured',
      { image_quality: quality }));
  }
  if (!db) return dbNotConfigured();
  // In-country taxonomy + field schemas for prompt and validation.
  const catRows = rowsOf(await db.prepare(
    'SELECT id, parent_id, slug, name_ar, attrs_schema_json FROM categories ' +
    'WHERE country_code = ? AND is_active = 1 ' +
    'ORDER BY parent_id IS NOT NULL, sort_order, slug LIMIT 600',
  ).bind(country).all(), 600);
  interface TaxCat { id: string; slug: string; name: string;
    fields: Record<string, unknown>[];
    children: { id: string; slug: string; name: string;
      fields: Record<string, unknown>[] }[] }
  const fieldsOf = (row: Record<string, unknown>) => {
    if (typeof row.attrs_schema_json !== 'string' ||
        row.attrs_schema_json.length > 262144) return [];
    try {
      const parsed: unknown = JSON.parse(row.attrs_schema_json);
      const fields = isRow(parsed) && Array.isArray(parsed.fields)
        ? parsed.fields : [];
      return fields.filter(isRow).slice(0, 60) as Record<string, unknown>[];
    } catch { return []; }
  };
  const tops = new Map<string, TaxCat>();
  for (const row of catRows) {
    if (!cleanId(row.id) || typeof row.slug !== 'string' ||
        !SLUG_RE.test(row.slug)) continue;
    if (row.parent_id === null || row.parent_id === undefined) {
      tops.set(row.id, {
        id: row.id, slug: row.slug,
        name: typeof row.name_ar === 'string' ? row.name_ar.slice(0, 80) : row.slug,
        fields: fieldsOf(row), children: [],
      });
    }
  }
  for (const row of catRows) {
    if (!cleanId(row.id) || typeof row.slug !== 'string' ||
        !SLUG_RE.test(row.slug) || !cleanId(row.parent_id)) continue;
    tops.get(row.parent_id)?.children.push({
      id: row.id, slug: row.slug,
      name: typeof row.name_ar === 'string' ? row.name_ar.slice(0, 80) : row.slug,
      fields: fieldsOf(row),
    });
  }
  const taxonomy = [...tops.values()].slice(0, 60).map((c) => ({
    slug: c.slug,
    children: c.children.slice(0, 40).map((ch) => ch.slug),
  }));
  const hintCategory = typeof body.category_key === 'string'
    ? body.category_key : null;
  const hintSubcategory = typeof body.subcategory_key === 'string'
    ? body.subcategory_key : null;
  const hintTop = hintCategory
    ? [...tops.values()].find((c) => c.slug === hintCategory) : undefined;
  const hintSub = hintTop && hintSubcategory
    ? hintTop.children.find((ch) => ch.slug === hintSubcategory)
    : undefined;
  // Field schema the model may use: hinted category if chosen, else
  // the union is too large for a prompt, so fields are validated
  // after classification against the classified category instead.
  const promptFields = (hintSub?.fields.length ? hintSub.fields
    : hintTop?.fields ?? []).slice(0, 30).map((f) => ({
      key: f.key, type: f.type ?? 'text',
      options: Array.isArray(f.options)
        ? f.options.slice(0, 30).map((o: unknown) =>
            isRow(o) ? o.key : o) : undefined,
    }));
  const typed = [value.title, value.text, value.description]
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    .join('\n').slice(0, 2000);
  const lang = typeof value.lang === 'string' ? value.lang : 'ar';
  const prompt = [
    'You draft a classified-ad listing for a direct buyer-seller',
    'marketplace. Reply with ONE JSON object only, no markdown:',
    '{"category_key": string|null, "subcategory_key": string|null,',
    ' "title": string, "description": string, "confidence": number,',
    ' "field_suggestions": [{"key": string, "value": string|number|boolean,',
    ' "confidence": number}]}',
    'Rules: category_key/subcategory_key MUST be copied exactly from',
    'this taxonomy or null; never invent one. Title <= 90 chars,',
    'description <= 600 chars.',
    lang === 'ar'
      ? 'Write in Arabic matching the seller country dialect if clear.'
      : `Write in language code ${lang}.`,
    'Describe only what is visible/stated;',
    'never invent brand, model, condition, price, phone, or defects.',
    'Never include phone numbers, links, emails or social handles.',
    'No payment/shipping/guarantee promises.',
    promptFields.length
      ? 'field_suggestions: ONLY these category fields, values must ' +
        `match type/options exactly: ${JSON.stringify(promptFields)}`
      : 'field_suggestions: at most 8 obvious attributes (brand, ' +
        'condition, color, size); they will be schema-validated.',
    `Taxonomy (country ${country}): ${JSON.stringify(taxonomy)}`,
    hintCategory ? `Seller-chosen category hint: ${hintCategory}` : '',
    hintSubcategory ? `Seller-chosen subcategory hint: ${hintSubcategory}` : '',
    typed ? `Seller text:\n${typed}` : '',
    image ? 'Use the attached photo.' : 'No photo attached.',
  ].filter(Boolean).join('\n');
  const parts: Record<string, unknown>[] = [{ text: prompt }];
  if (image) {
    parts.push({ inline_data: { mime_type: image.mime, data: image.data } });
  }
  // Quota + idempotency reservation BEFORE the provider call.
  const requestHash = await sha256HexText(JSON.stringify({
    country, image: image ? await sha256HexText(image.data) : null,
    typed, hintCategory, hintSubcategory, lang,
  }));
  const replayKey = idempotencyKey
    ? `${country}:${actorId}:${idempotencyKey}` : null;
  const reserved = await reserveAiCall(db, {
    country, actorId, feature: 'listing_autofill',
    dailyQuota: AI_AUTOFILL_DAILY_QUOTA,
    idempotencyKey, requestHash,
  });
  if (!reserved.ok) {
    if (reserved.reason === 'duplicate_request' && replayKey) {
      const cached = autofillReplay.get(replayKey);
      if (cached && Date.now() - cached.at < 600_000) {
        return jsonNoStore({ ...cached.body, duplicate: true });
      }
    }
    const status = reserved.reason === 'quota_exceeded' ? 429
      : reserved.reason === 'quota_unavailable' ? 503 : 409;
    return errorJson(status, reserved.reason, reserved.reason, {
      manual_available: true, privacy: AI_PRIVACY,
      quota: { daily_limit: AI_AUTOFILL_DAILY_QUOTA,
        used_today: reserved.usedToday },
    });
  }
  const reservation = reserved.reservation;
  let answerText = '';
  try {
    const response = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/' +
      'gemini-2.5-flash:generateContent',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': resolvedKey.key,
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: {
            responseMimeType: 'application/json', temperature: 0.2,
          },
        }),
        signal: AbortSignal.timeout(25_000),
      },
    );
    if (!response.ok) {
      await finishAiCall(db, reservation,
        response.status === 429 ? 'provider_429' : 'provider_error');
      return errorJson(response.status === 429 ? 429 : 502,
        response.status === 429 ? 'ai_provider_rate_limited'
          : 'ai_provider_error',
        response.status === 429 ? 'ai_provider_rate_limited'
          : 'ai_provider_error',
        { manual_available: true, privacy: AI_PRIVACY });
    }
    const payload: unknown = await response.json();
    const candidates = isRow(payload) && Array.isArray(payload.candidates)
      ? payload.candidates : [];
    const first = candidates.length > 0 && isRow(candidates[0])
      ? candidates[0] : null;
    const answerParts = first && isRow(first.content) &&
      Array.isArray(first.content.parts) ? first.content.parts : [];
    answerText = answerParts.slice(0, 10)
      .map((part) => isRow(part) && typeof part.text === 'string' &&
        part.text.length <= 16000 ? part.text : '')
      .join('');
  } catch {
    await finishAiCall(db, reservation, 'provider_error');
    return errorJson(502, 'ai_provider_error', 'ai_provider_error',
      { manual_available: true, privacy: AI_PRIVACY });
  }
  let parsed: unknown = null;
  try { parsed = JSON.parse(answerText); } catch { parsed = null; }
  if (!isRow(parsed)) {
    await finishAiCall(db, reservation, 'invalid_response');
    return errorJson(502, 'ai_provider_error', 'ai_provider_error',
      { manual_available: true, privacy: AI_PRIVACY });
  }
  await finishAiCall(db, reservation, 'success');
  const clean = cleanAutofillResult(parsed, taxonomy) as {
    category_key: string | null; subcategory_key: string | null;
    title: string | null; description: string | null;
    confidence: number | null;
    field_suggestions: { key: string; value: unknown;
      confidence: number | null }[];
  };
  const top = clean.category_key
    ? [...tops.values()].find((c) => c.slug === clean.category_key)
    : hintTop;
  const sub = top && clean.subcategory_key
    ? top.children.find((ch) => ch.slug === clean.subcategory_key)
    : hintSub;
  // Schema validation against the classified (or hinted) category:
  // unknown keys / out-of-options values are dropped, never shown.
  const schemaFields = [
    ...(top?.fields ?? []),
    ...(sub && sub.fields !== top?.fields ? sub.fields : []),
  ];
  const fieldSuggestions = validateFieldSuggestions(
    clean.field_suggestions, schemaFields);
  // Price range from comparables narrowed by validated brand/model/
  // condition/year, never from the model.
  let range: Record<string, unknown> = {
    min: null, max: null, mid: null, confidence: null, sample_size: 0,
    scope: null, filters_applied: [], price_basis: 'asking_prices',
  };
  let priceConfidence: number | null = null;
  if (top) {
    const valued = await valuationBody(db, country, currency, null, {
      categoryId: top.id, subcategoryId: sub?.id ?? null,
      cityId: null, cityPresent: false, excludeId: null,
      subjectPrice: null,
      attrs: priceNarrowingAttrs(fieldSuggestions),
    });
    const estimate = isRow(valued.estimate) ? valued.estimate : null;
    if (estimate) {
      priceConfidence = estimate.confidence === 'high' ? 0.9
        : estimate.confidence === 'medium' ? 0.7 : 0.45;
      range = {
        min: estimate.p25, max: estimate.p75, mid: estimate.median,
        confidence: priceConfidence,
        sample_size: typeof valued.sample_size === 'number'
          ? valued.sample_size : 0,
        scope: estimate.scope ?? null,
        filters_applied: estimate.filters_applied ?? [],
        price_basis: 'asking_prices',
      };
    } else if (typeof valued.sample_size === 'number') {
      range = { ...range, sample_size: valued.sample_size };
    }
  }
  const resultBody: Record<string, unknown> = {
    ...base,
    configured: true, reason: null, manual_available: true,
    privacy: AI_PRIVACY, image_quality: quality,
    quota: { daily_limit: AI_AUTOFILL_DAILY_QUOTA,
      used_today: reserved.usedToday },
    title: maskAiText(clean.title ?? ''),
    description: maskAiText(clean.description ?? ''),
    category_id: top?.id ?? null, subcategory_id: sub?.id ?? null,
    category_key: clean.category_key,
    subcategory_key: clean.subcategory_key,
    confidence: clean.confidence,
    price_confidence: priceConfidence,
    suggested_price_min: range.min, suggested_price_max: range.max,
    sample_size: range.sample_size,
    suggested_price_range: range,
    field_suggestions: fieldSuggestions,
    attributes: fieldSuggestions.length > 0
      ? Object.fromEntries(fieldSuggestions.map((f) => [f.key, f.value]))
      : null,
    price_suggestion: range.mid,
  };
  if (replayKey) {
    if (autofillReplay.size >= 500) {
      const oldest = autofillReplay.keys().next().value;
      if (oldest !== undefined) autofillReplay.delete(oldest);
    }
    autofillReplay.set(replayKey, { at: Date.now(), body: resultBody });
  }
  return jsonNoStore(resultBody);
}

// --- Honest AI helpers -----------------------------------------------------
async function aiHelper(
  request: Request, env: Env, url: URL, kind: 'price' | 'valuation' | 'description',
  listingId: string | null = null, actorId = '',
): Promise<Response> {
  // Autofill carries one compressed photo as a data URL (web/mobile
  // compress before sending); the generic 64 KiB cap made every real
  // photo a 400. Only this kind gets the larger, still bounded cap.
  const body = await readBodyOptional(
    request, kind === 'description' ? 6_000_000 : MAX_BODY_BYTES);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  // Raw-field strictness the shared validator does not cover: padded /
  // control-laden / null known fields and conflicting aliases are
  // rejected, never trimmed or silently resolved to one alias.
  for (const key of ['category', 'category_id', 'subcategory', 'subcategory_id', 'city', 'city_id']) {
    if (key in body && (typeof body[key] !== 'string' ||
        (body[key] as string) !== (body[key] as string).trim() ||
        CONTROL_OR_BIDI_RE.test(body[key] as string))) {
      return errorJson(400, `${key}_invalid`, `${key}_invalid`);
    }
  }
  for (const key of ['title', 'description', 'text']) {
    if (key in body && (typeof body[key] !== 'string' ||
        (key === 'title' ? CONTROL_OR_BIDI_RE : TEXT_CONTROL_RE)
          .test(body[key] as string))) {
      return errorJson(400, `${key}_invalid`, `${key}_invalid`);
    }
  }
  if ('price' in body && (typeof body.price !== 'number' ||
      !Number.isFinite(body.price) || body.price < 0 || body.price > 1000000000000)) {
    return errorJson(400, 'price_invalid', 'price_invalid');
  }
  for (const [label, idKey] of [['category', 'category_id'],
                                ['subcategory', 'subcategory_id'],
                                ['city', 'city_id']] as const) {
    if (label in body && idKey in body && body[label] !== body[idKey]) {
      return errorJson(400, `${label}_conflict`, `${label}_conflict`);
    }
  }
  const valid = validateAiInput(body);
  if ('error' in valid) return errorJson(400, valid.error, valid.error);
  const resolved = resolveBodyCountry(request, env, body, url);
  if ('error' in resolved) return resolved.error;
  const { country } = resolved;
  const db = dbFor(env, country);
  // Scoped-id validation only for id-shaped values present in DB seed;
  // legacy slug-shaped category/city strings are accepted as labels
  // (no estimate is produced either way in this slice). An id that
  // cannot be checked because no DB is wired fails closed, never
  // silently accepted.
  const scopedIds: [string, string][] = [];
  for (const [kind2, key] of [['category', 'category_id'],
                              ['category', 'subcategory_id'],
                              ['city', 'city_id']] as const) {
    const v = valid.value[key];
    if (typeof v === 'string' && v !== '') scopedIds.push([kind2, v]);
  }
  if (scopedIds.length > 0 && !db) return dbNotConfigured();
  for (const [kind2, scopedId] of scopedIds) {
    const scopedError = await validateScopedIds(
      db!, country, kind2 === 'category' ? scopedId : null,
      kind2 === 'city' ? scopedId : null);
    if (scopedError) return scopedError;
  }
  const currency = db ? await currencyFor(db, country) : null;
  if (kind === 'price') {
    // Market price suggestion from the same comparable-listings
    // engine as valuation (deterministic statistics, not an LLM):
    // widening in-country scopes, 8-sample honesty gate, per-seller
    // cap. Below the gate the answer stays honest-null with the
    // backend no-samples note; at/above it the seller gets the real
    // median/range the web/mobile price hint renders. Confidence is
    // numeric 0..1 because that is the client contract.
    const target = await resolveAiTarget(db, country, valid.value);
    if ('error' in target) return target.error;
    const valued = await valuationBody(db, country, currency, null, {
      categoryId: target.category && !target.category.parent_id
        ? target.category.id : null,
      subcategoryId: target.subcategory?.id ?? null,
      cityId: target.cityId,
      cityPresent: target.cityId !== null || target.cityEcho !== null,
      excludeId: null,
      subjectPrice: null,
      attrs: priceNarrowingAttrs(valid.value.custom_fields),
    });
    const estimate = isRow(valued.estimate) ? valued.estimate : null;
    const confidence = estimate?.confidence === 'high' ? 0.9
      : estimate?.confidence === 'medium' ? 0.7
      : estimate?.confidence === 'low' ? 0.45 : null;
    return jsonNoStore({
      ...aiPriceSuggestBody(country, currency),
      configured: estimate !== null,
      reason: estimate ? null : 'insufficient_samples',
      suggested: estimate ? estimate.median : null,
      p25: estimate ? estimate.p25 : null,
      median: estimate ? estimate.median : null,
      p75: estimate ? estimate.p75 : null,
      sample_size: typeof valued.sample_size === 'number'
        ? valued.sample_size : 0,
      confidence,
      confidence_label: estimate ? estimate.confidence : null,
      method: estimate ? 'comparable_listings' : null,
      scope: estimate ? estimate.scope : null,
      filters_applied: estimate ? estimate.filters_applied ?? [] : [],
      price_basis: 'asking_prices',
      currency: currency ?? null,
      note: estimate ? null
        : '\u0644\u0627 \u062a\u0648\u062c\u062f '
          + '\u0625\u0639\u0644\u0627\u0646\u0627\u062a '
          + '\u0645\u0634\u0627\u0628\u0647\u0629 '
          + '\u0643\u0627\u0641\u064a\u0629 '
          + '\u0641\u064a \u0627\u0644\u0633\u0648\u0642 '
          + '\u062d\u0627\u0644\u064a\u0627\u064b.',
    });
  }
  if (kind === 'valuation') {
    // Backend valuation() echo (server.py 7278): category/subcategory/
    // city beside the estimate. Id inputs resolve to their slug;
    // legacy slug labels resolve in-country when they exist and are
    // otherwise echoed as supplied with zero identified comparables
    // (backend 422s an unknown category; the Workers helper has
    // always accepted legacy labels, so that stays a deviation).
    const value = valid.value;
    const target = await resolveAiTarget(db, country, value);
    if ('error' in target) return target.error;
    const { category, subcategory, cityId, cityEcho } = target;
    const label = (key: string): string | null =>
      typeof value[key] === 'string' && value[key] !== ''
        ? value[key] as string : null;
    const body = await valuationBody(db, country, currency, listingId, {
      categoryId: category && !category.parent_id ? category.id : null,
      subcategoryId: subcategory?.id ?? null,
      cityId,
      cityPresent: cityId !== null || cityEcho !== null,
      excludeId: listingId,
      subjectPrice: typeof value.price === 'number' && value.price > 0
        ? value.price : null,
      attrs: priceNarrowingAttrs(value.custom_fields),
    });
    return jsonNoStore({
      ...body,
      category: category?.slug ?? label('category') ?? label('category_id'),
      subcategory: subcategory?.slug ?? label('subcategory') ??
        label('subcategory_id'),
      city: cityEcho ?? cityId,
    });
  }
  return aiAutofill(env, country, db, currency, body, valid.value, actorId);
}

async function listingValuation(request: Request, env: Env, url: URL, id: string): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country } = resolved;
  const db = dbFor(env, country);
  if (!db) return dbNotConfigured();
  const row = await loadPublicListing(db, country, id);
  if (!row) return listingNotFound();
  // Subject category/city/price from the public row itself; the
  // subject price only enters the position when it is a real local
  // asking price (backend _subject_price_comparable 6949).
  let categoryId: string | null = null;
  let subcategoryId: string | null = null;
  if (cleanId(row.category_id)) {
    const category = await categoryRow(db, country, 'id', row.category_id);
    if (category?.parent_id) {
      subcategoryId = category.id;
      categoryId = category.parent_id;
    } else {
      categoryId = row.category_id;
    }
  }
  const currency = await currencyFor(db, country);
  const subjectPrice = cleanInt(row.price_minor, 101, 100000000000000) &&
      row.currency_code === currency &&
      (row.price_type === 'fixed' || row.price_type === 'negotiable')
    ? minorToMajor(row.price_minor as number, currency) : null;
  return jsonNoStore(await valuationBody(db, country, currency ?? row.currency_code, id, {
    categoryId,
    subcategoryId,
    cityId: cleanId(row.city_id) ? row.city_id : null,
    cityPresent: cleanId(row.city_id),
    excludeId: id,
    subjectPrice,
    attrs: priceNarrowingAttrs((() => {
      try {
        const parsed: unknown = typeof row.attrs_json === 'string'
          ? JSON.parse(row.attrs_json) : {};
        return { ...(isRow(parsed) ? parsed : {}),
          condition: row.condition ?? (isRow(parsed) ? parsed.condition : null) };
      } catch { return { condition: row.condition ?? null }; }
    })()),
  }));
}

// --- Router ------------------------------------------------------------------
function safeDecode(segment: string): string | null {
  try {
    const decoded = decodeURIComponent(segment);
    return cleanId(decoded) ? decoded : null;
  } catch { return null; }
}

const DISCOVERY_PATHS = new Set([
  '/api/listings/map/nearby', '/api/listings/suggest-price', '/api/valuation',
  '/api/ai/listing-autofill', '/api/ai/providers/status',
  '/api/geo/detect-country', '/api/geo/reverse',
  '/api/collections', '/api/collections/mine',
]);
const COLLECTION_ACTION_RE = /^\/api\/collections\/([^/]+)\/(join|items)$/;
const SELLER_LISTINGS_RE = /^\/api\/sellers\/([^/]+)\/listings$/;
const SELLER_RE = /^\/api\/sellers\/([^/]+)$/;
const LISTING_SUB_RE = /^\/api\/listings\/([^/]+)\/(share-pack|neighbors|valuation)$/;

async function routeDiscovery(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const rawMethod = typeof request.method === 'string'
    ? request.method.toUpperCase() : '';
  const method = rawMethod === 'HEAD' ? 'GET' : rawMethod;

  if (pathname === '/api/listings/map/nearby') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return mapNearby(request, env, url);
  }
  if (pathname === '/api/listings/suggest-price') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return aiHelper(request, env, url, 'price');
  }
  if (pathname === '/api/valuation') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return aiHelper(request, env, url, 'valuation');
  }
  if (pathname === '/api/ai/listing-autofill') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const actor = await requireActor(request, env, 'publish', pathname);
    if (!isActor(actor)) return actor.error;
    const mismatch = actorCountryMismatch({}, actor, url);
    if (mismatch) return mismatch;
    return aiHelper(request, env, url, 'description', null, actor.user.id);
  }
  if (pathname === '/api/ai/providers/status') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    // Backend ai_provider_status: rotation is AI_PROVIDER_ORDER
    // with the same 'gemini' default. A malformed env value
    // (control chars / oversized) falls back to the default
    // instead of being reflected.
    // Truthful wiring: configured reflects a usable
    // GEMINI_API_KEY / EMERGENT_LLM_KEY via ai-provider.mjs, the
    // same resolver the moderation/assistant/translate/autofill
    // call sites use. An sk-emergent- proxy key is reported
    // present but unusable on Workers, never as configured.
    const resolvedCountry = resolveRequestCountry(request, url, env);
    const ai = 'error' in resolvedCountry
      ? aiProviderStatusWithConfig(env, null)
      : aiProviderStatusWithConfig(env, await loadAiConfig(
          dbFor(env, resolvedCountry.country), resolvedCountry.country));
    return jsonNoStore({
      configured: ai.configured,
      admin_disabled: ai.admin_disabled,
      reason: ai.configured ? null
        : ai.admin_disabled
          ? 'ai_disabled_by_admin'
          : ai.emergent_proxy_key_present
            ? 'emergent_proxy_key_unusable_on_workers'
            : 'ai_provider_not_configured',
      providers: ai.providers, rotation: ai.rotation,
      source: ai.source,
      gemini_key_present: ai.gemini_key_present,
      emergent_key_present: ai.emergent_key_present,
      emergent_proxy_key_present: ai.emergent_proxy_key_present,
      // Price suggestion + valuation are live comparable-listings
      // statistics (no LLM, work with zero provider keys); the
      // description/autofill aid is live exactly when a usable
      // provider key is configured.
      price_suggest: true, valuation: true,
      description_aid: ai.configured,
      image_contract: { max_dim: AI_IMAGE_MAX_DIM,
        max_bytes: AI_IMAGE_MAX_BYTES,
        formats: ['image/jpeg', 'image/png', 'image/webp'],
        exif_stripped_by_client_reencode: true },
      daily_quota: { listing_autofill: AI_AUTOFILL_DAILY_QUOTA },
      manual_posting_always_available: true, free: true,
    });
  }
  if (pathname === '/api/geo/detect-country') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
    // Per-visitor answer: never shared-cacheable. Only an exact
    // two-letter cf value is echoed; garbage is never reflected.
    const cfCountry = exactCountry(cf?.country);
    return jsonNoStore(geoDetectBody(cfCountry ?? undefined));
  }
  if (pathname === '/api/geo/reverse') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const params = new URLSearchParams();
    for (const name of ['lat', 'lng', 'lang']) {
      const value = singleParam(url, name, name === 'lang' ? 'lang_invalid' : 'lat_lng_invalid');
      if (value !== null) {
        if (value === '' || value !== value.trim()) {
          fail(400, name === 'lang' ? 'lang_invalid' : 'lat_lng_invalid');
        }
        params.set(name, value);
      }
    }
    const parsed = parseReverseParams(params);
    if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
    return jsonNoStore(geoReverseBody());
  }
  if (pathname === '/api/collections') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return createCollection(request, env, url);
  }
  if (pathname === '/api/collections/mine') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return myCollections(request, env, url);
  }
  const collectionAction = pathname.match(COLLECTION_ACTION_RE);
  if (collectionAction) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const id = safeDecode(collectionAction[1]!);
    if (id === null) return collectionNotFound();
    return collectionAction[2] === 'join'
      ? joinCollection(request, env, url, id)
      : addCollectionItem(request, env, url, id);
  }
  const collectionSub = pathname.match(
    /^\/api\/collections\/([^/]+)\/(invite|leave)$/);
  if (collectionSub) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const id = safeDecode(collectionSub[1]!);
    if (id === null) return collectionNotFound();
    return collectionSub[2] === 'invite'
      ? collectionInvite(request, env, url, id)
      : collectionLeave(request, env, url, id);
  }
  const collectionItemSub = pathname.match(
    /^\/api\/collections\/([^/]+)\/items\/([^/]+)$/);
  if (collectionItemSub) {
    if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
    const id = safeDecode(collectionItemSub[1]!);
    const listingId = safeDecode(collectionItemSub[2]!);
    if (id === null || listingId === null) return collectionNotFound();
    return collectionRemoveItem(request, env, url, id, listingId);
  }
  const collectionMemberSub = pathname.match(
    /^\/api\/collections\/([^/]+)\/members\/([^/]+)$/);
  if (collectionMemberSub) {
    if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
    const id = safeDecode(collectionMemberSub[1]!);
    const memberId = safeDecode(collectionMemberSub[2]!);
    if (id === null || memberId === null) return collectionNotFound();
    return collectionRemoveMember(request, env, url, id, memberId);
  }
  const collectionOne = pathname.match(/^\/api\/collections\/([^/]+)$/);
  if (collectionOne) {
    const id = safeDecode(collectionOne[1]!);
    if (id === null) return collectionNotFound();
    if (method === 'GET') return collectionGet(request, env, url, id);
    if (method === 'PUT') return collectionRename(request, env, url, id);
    if (method === 'DELETE') return collectionDelete(request, env, url, id);
    return methodNotAllowed(['GET', 'PUT', 'DELETE']);
  }
  const sellerListingsMatch = pathname.match(SELLER_LISTINGS_RE);
  if (sellerListingsMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = safeDecode(sellerListingsMatch[1]!);
    if (id === null) return sellerNotFound();
    return sellerListings(request, env, url, id);
  }
  const sellerMatch = pathname.match(SELLER_RE);
  if (sellerMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = safeDecode(sellerMatch[1]!);
    if (id === null) return sellerNotFound();
    return sellerProfile(request, env, url, id);
  }
  const listingSub = pathname.match(LISTING_SUB_RE);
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

/** Returns a Response for slice B routes, or null when not ours.
 *  Containment: any throw inside our routes becomes a generic 500;
 *  internal messages never leave the handler. */
export async function handleDiscoveryRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const pathname = typeof url?.pathname === 'string' ? url.pathname : '';
  const ours = DISCOVERY_PATHS.has(pathname) ||
    COLLECTION_ACTION_RE.test(pathname) ||
    /^\/api\/collections\/[^/]+(\/(invite|leave|items\/[^/]+|members\/[^/]+))?$/.test(pathname) ||
    SELLER_LISTINGS_RE.test(pathname) ||
    SELLER_RE.test(pathname) || LISTING_SUB_RE.test(pathname);
  if (!ours) return null;
  try {
    return await routeDiscovery(request, env, url);
  } catch (e) {
    if (e instanceof RouteError) return errorJson(e.status, e.code, e.code, e.extra);
    return internalError();
  }
}
