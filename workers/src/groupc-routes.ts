// Phase 2 remainder group C routes (34): seller auto-reply (3),
// bulk import (2), seller dashboard / scheduled-renew /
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
// Direct classifieds only: no payment/escrow/shipping anywhere;
// coins are referral-earned only (upgrade own listings), renew and
// every other feature here are free for everyone.
// External AI providers are not wired in Workers: transcribe/translate/
// image-search validate input deterministically, then answer an honest
// 501 provider_not_configured -- never fabricated AI output.
import { applyAdminMfaDowngrade } from './admin-gate.ts';
import { isMissingDemoColumn } from './demo-guard.ts';
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed, d1LimitOrInternal } from './http.ts';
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
import {
  linkListingMedia, platformMediaKey, runPublishPipeline,
  validateListingMediaRefs, regulatedGateError, validateCategoryAttrs,
} from './listings-routes.ts';
import { majorToMinor, minorToMajor } from './currency.mjs';
import { MEDIA_CAPS, mediaPublicUrl } from './media.mjs';
import { expandedFtsQuery, loadSynonymMap } from './search-expand.mjs';
import { economyGate } from './no-payments.ts';
import { lifecycleView, readSiteControl } from './site-controls.mjs';
import {
  detectListingContentFlags, loadCountryBannedWords,
  persistContentFlags,
} from './content-flags.mjs';
import {
  LOCATE_MAX_KM,
  bulkPreview,
  carModels,
  carReportView,
  carTrims,
  catalogParentValue,
  catalogPayload,
  catalogPayloadFromRows,
  dailySeries,
  dialectSuggestions,
  firstResponseMinutes,
  groupUnits,
  haversineKm,
  legacyMapPayload,
  lifecycleBody,
  locationView,
  looksLikePii,
  optionSetKeysForCatalog,
  parseBulkFeed,
  parseLocateParams,
  parseMultiLocations,
  phoneModels,
  phoneVariants,
  priceBadge,
  renderAutoReply,
  responseTimeSummary,
  suggestCategory,
  validateAutoReply,
  validateEmptySearch,
  validateImageSearchInput,
  validateSchedule,
  validateSearchLog,
  validateSuggestCategoryInput,
  validateTranslateInput,
  type BulkRow,
  type LocationRow,
} from './groupc.mjs';
import { listingQuality, QUALITY_TIP_AR } from './s20-seller.mjs';
import { geoDetectBody } from './discovery.mjs';
import { attentionReasons, profileCompleteness } from './seller-ops.mjs';

interface UserRow {
  id: string; country_code: string; display_name: string;
  role: string; status: string; deleted_at: number | null;
  created_at: number; email_verified_at: number | null;
  phone_verified_at: number | null;
}
interface Actor { user: UserRow; db: D1Database }
type CountryResult = { country: string; explicit: boolean } | { error: Response };

// --- Malformed-input containment helpers (2026-12-22 hardening) ---
// Request bodies/query/path ids and DB rows/write results are untrusted
// shapes at runtime: garbage must fail closed (400/404/409 or a generic
// 500), never fake a success, leak extra columns, count a garbage
// verified-at as verified, or throw out of the handler.
const CONTROL_OR_BIDI_RE =
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/;
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const ROLES = ['user', 'moderator', 'admin'];
const EPOCH_MAX = 4102444800000; // 2100-01-01

function isRow(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function cleanId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v);
}
function cleanInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
}
function cleanNum(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}
function cleanText(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max && !CONTROL_OR_BIDI_RE.test(v);
}
function cleanNullableText(v: unknown, max: number): v is string | null {
  return v === null || cleanText(v, max);
}
function epochMs(v: unknown): v is number {
  return cleanInt(v, 0, EPOCH_MAX);
}
function cleanNullableEpoch(v: unknown): v is number | null {
  return v === null || epochMs(v);
}
// Strict D1 write result: meta.changes must be a real non-negative
// integer. String/BigInt/NaN/missing changes are malformed, never a
// fake success (deleted/updated/created/recorded/duplicate).
function metaChanges(result: unknown): number | null {
  if (!isRow(result) || !isRow(result.meta)) return null;
  return cleanInt(result.meta.changes, 0, 1000000000) ? result.meta.changes : null;
}
function dbOk(db: unknown): db is D1Database {
  return !!db && typeof (db as D1Database).prepare === 'function';
}
function internalError(): Response {
  return errorJson(500, 'internal_error', 'internal_error');
}
// A repeated query parameter is ambiguous: the second value must not be
// silently ignored in favour of the first.
function dupQuery(url: URL, names: string[]): boolean {
  return names.some((name) => url.searchParams.getAll(name).length > 1);
}
function rowsOf<T>(result: unknown): T[] | null {
  if (!isRow(result) || !Array.isArray(result.results)) return null;
  return result.results as T[];
}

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
      if (value === '') continue;
      // Padded/control-laden codes are malformed, never trimmed into a
      // different market than the client literally sent.
      if (!/^[A-Za-z]{2}$/.test(value)) {
        return { error: errorJson(400, 'country_unsupported', 'country_unsupported', { country: null }) };
      }
      explicitValues.push(value);
    }
  }
  const distinct = [...new Set(explicitValues.map((v) => v.toUpperCase()))];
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

function publicCacheHeaders(
  country: string, explicit: boolean, tier: 'listings' | 'taxonomy' = 'listings',
): Record<string, string> {
  if (!explicit) {
    return { 'cache-control': 'private, max-age=60', 'x-country-code': country };
  }
  return tier === 'taxonomy'
    ? { 'cache-control': 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400, stale-if-error=86400', 'x-country-code': country }
    : { 'cache-control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600', 'x-country-code': country };
}

// Duplicate top-level JSON keys: JSON.parse silently keeps the last
// value, smuggling a second conflicting instruction past validation.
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

async function readBody(
  request: Request, maxBytes = 65536,
): Promise<Record<string, unknown> | null> {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(length) && length > maxBytes) return null;
  try {
    // Stream with a hard byte cap: text.length counts UTF-16 code
    // units, so a multibyte body could exceed the byte cap while
    // passing a character check, and an unbounded read buffers the
    // whole upload before any cap applies.
    let text: string;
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
      text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } else {
      text = await request.text();
      if (new TextEncoder().encode(text).byteLength > maxBytes) return null;
    }
    if (hasDuplicateTopLevelKeys(text)) return null;
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>) : null;
  } catch { return null; }
}

async function requireActor(
  request: Request, env: Env, action: string, pathname: string,
): Promise<Actor | { error: Response }> {
  const auth = await authenticateRequest(request, env);
  if (!isRow(auth) || auth.state === 'none' || auth.state === 'invalid') {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (auth.state !== 'valid') {
    return { error: errorJson(503, 'provider_not_configured', 'provider_not_configured') };
  }
  const claims = isRow(auth.claims) ? auth.claims : null;
  if (!claims || !cleanId(claims.sub)) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  const claimsCountry = parseCountryCode(claims.country);
  const db = claimsCountry !== null && isSupportedCountry(claimsCountry)
    ? dbForCountry(env, claimsCountry) : env.DB;
  if (!dbOk(db)) return { error: dbNotConfigured() };
  const user = await db.prepare(
    'SELECT id, country_code, display_name, role, status, deleted_at, ' +
    'created_at, email_verified_at, phone_verified_at FROM users WHERE id = ?',
  ).bind(claims.sub).first<UserRow>();
  // The row must be the claimed user with clean shapes: a mismatched or
  // garbage row must never act as another account, and a garbage
  // verified-at must never count as verified.
  if (!isRow(user) || user.id !== claims.sub ||
      !cleanNullableEpoch(user.deleted_at) || user.deleted_at !== null) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (user.status !== 'active') {
    return { error: errorJson(403, 'account_not_active', 'account_not_active') };
  }
  if (!isSupportedCountry(user.country_code) ||
      typeof user.country_code !== 'string' ||
      user.country_code !== user.country_code.toUpperCase()) {
    return { error: errorJson(403, 'account_country_unsupported', 'account_country_unsupported') };
  }
  if (!ROLES.includes(user.role)) return { error: internalError() };
  const cleanUser: UserRow = {
    ...user,
    display_name: cleanText(user.display_name, 500) ? user.display_name : '',
    created_at: epochMs(user.created_at) ? user.created_at : 0,
    email_verified_at: epochMs(user.email_verified_at) ? user.email_verified_at : null,
    phone_verified_at: epochMs(user.phone_verified_at) ? user.phone_verified_at : null,
  };
  const actorDb = dbForCountry(env, user.country_code) ?? db;
  if (!dbOk(actorDb)) return { error: dbNotConfigured() };
  applyAdminMfaDowngrade(env, auth, cleanUser);
  return { user: cleanUser, db: actorDb };
}
const isActor = (v: Actor | { error: Response }): v is Actor => !('error' in v);

/** Private surfaces: a client-supplied country may echo the account
 *  country but never move the action to another market. */
function countrySwitchError(actor: Actor, values: unknown[]): Response | null {
  const codes: string[] = [];
  for (const raw of values) {
    if (raw === undefined || raw === '') continue;
    // Explicit null / non-string / padded values are malformed, never
    // coerced (['SA'] -> 'SA') or silently treated as absent.
    if (typeof raw !== 'string' || !/^[A-Za-z]{2}$/.test(raw)) {
      return errorJson(400, 'country_unsupported', 'country_unsupported', {
        country: typeof raw === 'string' && raw.length <= 8 ? raw : null,
      });
    }
    codes.push(raw.toUpperCase());
  }
  const distinct = [...new Set(codes)];
  if (distinct.length > 1) {
    return errorJson(400, 'country_conflict', 'country_conflict', {
      countries: distinct,
    });
  }
  const cc = distinct[0];
  if (!cc) return null;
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
// Every client spelling (country / country_code / cc, body or query)
// must agree with the account country; an ignored alias is a silent
// cross-market move.
const countryGuardBody = (actor: Actor, body: Record<string, unknown>) =>
  countrySwitchError(actor, [body.country, body.country_code, body.cc]);
const countryGuardQuery = (actor: Actor, url: URL) =>
  countrySwitchError(actor, ['country', 'country_code', 'cc']
    .flatMap((name) => url.searchParams.getAll(name)));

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
  return isRow(row);
}

/** Optional viewer for public surfaces: guests browse freely; a signed-in
 *  viewer additionally gets block/hidden exclusion. Invalid sessions are
 *  treated as guests here (the surface itself needs no account). */
async function optionalViewerId(request: Request, env: Env): Promise<string | null> {
  const auth = await authenticateRequest(request, env);
  return isRow(auth) && auth.state === 'valid' && isRow(auth.claims) &&
    cleanId(auth.claims.sub) ? auth.claims.sub : null;
}

const LISTING_COLUMNS =
  'l.id, l.country_code, l.seller_id, l.category_id, l.city_id, ' +
  'l.region_id, l.district_id, l.slug, ' +
  'l.title, l.description, l.price_minor, l.currency_code, l.price_type, ' +
  'l.condition, l.status, l.attrs_json, l.lat, l.lng, l.view_count, ' +
  'l.favorite_count, l.comment_count, l.contact_hidden, l.show_phone, ' +
  'l.sort_at, l.published_at, l.renewed_at, l.expires_at, l.created_at, ' +
  'l.updated_at, l.deleted_at, l.version, ' +
  'l.boosted_until, l.boost_kind, l.boost_strength, ' +
  '(u.phone_e164 IS NOT NULL) AS seller_has_phone';
const PUBLIC_PREDICATE =
  "l.country_code = ? AND l.status = 'active' AND l.deleted_at IS NULL " +
  'AND (l.expires_at IS NULL OR l.expires_at > ?)';

// Core listing-row shape before publicListing: garbage fields (object
// title, string price, BigInt counters) must not reach JSON encoding
// or the public payload.
function validListingRow(r: unknown, country: string): boolean {
  if (!isRow(r)) return false;
  return cleanId(r.id) && r.country_code === country && cleanId(r.seller_id) &&
    cleanId(r.category_id) &&
    (r.city_id === null || cleanId(r.city_id)) &&
    cleanText(r.slug, 200) && cleanText(r.title, 500) &&
    cleanText(r.description, 5000) &&
    (r.price_minor === null || cleanInt(r.price_minor, 0, 1000000000000)) &&
    typeof r.currency_code === 'string' && /^[A-Z]{3}$/.test(r.currency_code) &&
    cleanText(r.price_type, 40) && cleanNullableText(r.condition, 40) &&
    cleanText(r.status, 40) &&
    typeof r.attrs_json === 'string' && r.attrs_json.length <= 100000 &&
    (r.lat === null || cleanNum(r.lat, -90, 90)) &&
    (r.lng === null || cleanNum(r.lng, -180, 180)) &&
    cleanInt(r.view_count, 0, 1000000000000) &&
    cleanInt(r.favorite_count, 0, 1000000000000) &&
    cleanInt(r.comment_count, 0, 1000000000000) &&
    (r.contact_hidden === 0 || r.contact_hidden === 1) &&
    (r.show_phone === 0 || r.show_phone === 1) &&
    epochMs(r.sort_at) && cleanNullableEpoch(r.published_at) &&
    cleanNullableEpoch(r.renewed_at) && cleanNullableEpoch(r.expires_at) &&
    epochMs(r.created_at) && epochMs(r.updated_at) &&
    cleanNullableEpoch(r.deleted_at) &&
    cleanInt(r.version, 0, 1000000000) &&
    (r.seller_has_phone === 0 || r.seller_has_phone === 1) &&
    cleanNullableEpoch(r.boosted_until) &&
    (r.boost_kind === null || r.boost_kind === undefined ||
      r.boost_kind === 'boost' || r.boost_kind === 'feature') &&
    (r.boost_strength === null || r.boost_strength === undefined ||
      cleanInt(r.boost_strength, 0, 10));
}

function safeDecode(segment: string): string | null {
  try { return decodeURIComponent(segment); } catch { return null; }
}

// --- Seller auto-reply ----------------------------------------------------
async function getAutoReply(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/seller/auto-reply');
  if (!isActor(actor)) return actor.error;
  const guard = countryGuardQuery(actor, url);
  if (guard) return guard;
  const row = await actor.db.prepare(
    'SELECT enabled, template FROM seller_auto_replies ' +
    'WHERE user_id = ? AND country_code = ?',
  ).bind(actor.user.id, actor.user.country_code)
    .first<{ enabled: number; template: string }>();
  if (row !== null && row !== undefined &&
      (!isRow(row) || (row.enabled !== 0 && row.enabled !== 1) ||
       !cleanText(row.template, 500))) {
    return internalError();
  }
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
  const guard = countryGuardBody(actor, body);
  if (guard) return guard;
  const parsed = validateAutoReply(body);
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
  if (CONTROL_OR_BIDI_RE.test(parsed.value.template)) {
    return errorJson(400, 'template_invalid', 'template_invalid');
  }
  const now = Date.now();
  const written = await actor.db.prepare(
    'INSERT INTO seller_auto_replies (user_id, country_code, enabled, template, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET ' +
    'enabled = excluded.enabled, template = excluded.template, updated_at = excluded.updated_at',
  ).bind(
    actor.user.id, actor.user.country_code,
    parsed.value.enabled ? 1 : 0, parsed.value.template, now, now,
  ).run();
  if (metaChanges(written) !== 1) return internalError();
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
  const guard = countryGuardBody(actor, body);
  if (guard) return guard;
  if (body.template !== undefined && typeof body.template !== 'string') {
    return errorJson(400, 'template_invalid', 'template_invalid');
  }
  const template = String(body.template ?? '');
  if (template.length > 500) return errorJson(400, 'template_too_long', 'template_too_long');
  if (CONTROL_OR_BIDI_RE.test(template)) {
    return errorJson(400, 'template_invalid', 'template_invalid');
  }
  // Optional real listing of the seller's own for a faithful preview;
  // a foreign/other seller's listing is a 404, never rendered.
  let sample: { title: string; price: number | null; city: string } = {
    title: 'مثال: سيارة للبيع', price: 50000, city: 'الرياض',
  };
  if (body.listing_id !== undefined && body.listing_id !== null) {
    if (!cleanId(body.listing_id)) {
      return errorJson(400, 'listing_id_invalid', 'listing_id_invalid');
    }
    const row = await actor.db.prepare(
      'SELECT l.title, l.price_minor, loc.name_ar AS city_name FROM listings l ' +
      'LEFT JOIN locations loc ON loc.id = l.city_id AND loc.country_code = l.country_code ' +
      'WHERE l.id = ? AND l.country_code = ? AND l.seller_id = ? AND l.deleted_at IS NULL',
    ).bind(body.listing_id, actor.user.country_code, actor.user.id)
      .first<{ title: string; price_minor: number | null; city_name: string | null }>();
    if (!row) return listingNotFound();
    if (!isRow(row) || !cleanText(row.title, 500) ||
        !(row.price_minor === null || cleanInt(row.price_minor, 0, 1000000000000)) ||
        !cleanNullableText(row.city_name, 200)) {
      return internalError();
    }
    sample = {
      title: row.title,
      price: minorToMajor(row.price_minor, actor.user.country_code),
      city: row.city_name ?? '',
    };
  }
  return jsonNoStore({ preview: renderAutoReply(template, sample) });
}

// --- Bulk import ------------------------------------------------------------
interface ResolvedBulkRow extends BulkRow {
  attrs: Record<string, unknown>;
  category_id: string | null;
  city_id: string | null;
  region_id: string | null;
  existing_listing_id: string | null;
  existing_status: string | null;
  existing_slug: string | null;
  planned: string;
}

async function prepareBulkRows(
  env: Env, actor: Actor, body: Record<string, unknown>,
): Promise<{ rows: ResolvedBulkRow[]; preview: ReturnType<typeof bulkPreview> } | { error: Response }> {
  const feed = parseBulkFeed(body);
  if ('error' in feed) return { error: errorJson(400, feed.error, feed.error) };
  const preview = bulkPreview(feed.rows);
  const country = actor.user.country_code;
  const categories = rowsOf<{ id: string; parent_id: string | null; slug: string }>(
    await actor.db.prepare(
      'SELECT id, parent_id, slug FROM categories WHERE country_code = ? AND is_active = 1',
    ).bind(country).all());
  if (!categories || categories.some((c) => !isRow(c) || !cleanId(c.id) ||
      !(c.parent_id === null || cleanId(c.parent_id)) || !cleanText(c.slug, 120))) {
    return { error: internalError() };
  }
  const catBySlug = new Map(categories.map((c) => [c.slug, c]));
  const catById = new Map(categories.map((c) => [c.id, c]));
  // Bulk city resolves to adm2 cities only (real seed levels); a
  // region/district/village name must not pose as the listing city.
  const locations = rowsOf<{ id: string; slug: string; name_ar: string;
    name_en: string | null; parent_id: string | null; parent_level: string | null }>(
    await actor.db.prepare(
      'SELECT c.id, c.slug, c.name_ar, c.name_en, c.parent_id, ' +
      'p.level AS parent_level FROM locations c ' +
      'LEFT JOIN locations p ON p.id = c.parent_id ' +
      'AND p.country_code = c.country_code ' +
      "WHERE c.country_code = ? AND c.is_active = 1 AND c.level = 'adm2' LIMIT 20000",
    ).bind(country).all());
  if (!locations || locations.some((l) => !isRow(l) || !cleanId(l.id) ||
      !cleanText(l.slug, 120) || !cleanText(l.name_ar, 200) ||
      !cleanNullableText(l.name_en, 200) ||
      !(l.parent_id === null || cleanId(l.parent_id)) ||
      !cleanNullableText(l.parent_level, 20))) {
    return { error: internalError() };
  }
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
  const existingByExternal = new Map<string, { id: string; status: string; slug: string | null }>();
  if (externalIds.length) {
    // json_each: a 200-row bulk feed bound 202 parameters > D1 cap,
    // so full-size imports always failed preview/commit.
    const results = rowsOf<{ id: string; status: string; slug: string | null; bulk_external_id: string }>(
      await actor.db.prepare(
        'SELECT id, status, slug, bulk_external_id FROM listings WHERE seller_id = ? ' +
        'AND country_code = ? AND deleted_at IS NULL ' +
        'AND bulk_external_id IN (SELECT value FROM json_each(?))',
      ).bind(actor.user.id, country, JSON.stringify(externalIds)).all());
    if (!results || results.some((r) => !isRow(r) || !cleanId(r.id) ||
        !cleanText(r.status, 40) || !cleanText(r.bulk_external_id, 80))) {
      return { error: internalError() };
    }
    for (const row of results) {
      existingByExternal.set(row.bulk_external_id, { id: row.id, status: row.status, slug: row.slug });
    }
  }
  const rows: ResolvedBulkRow[] = [];
  for (const row of preview.rows) {
    const errors = [...row.errors];
    let categoryId: string | null = null;
    let cityId: string | null = null;
    if (row.action === 'upsert') {
      const sub = row.subcategory
        ? catBySlug.get(row.subcategory) ?? catById.get(row.subcategory) : undefined;
      const cat = catBySlug.get(row.category) ?? catById.get(row.category);
      if (row.subcategory && !sub) errors.push('subcategory_not_in_country');
      else if (!cat && !sub) errors.push('category_not_in_country');
      // A subcategory from a different parent must not silently
      // override the stated category (cars + boat subcategory
      // filed the row under boats with car fields).
      else if (sub && cat && sub.id !== cat.id &&
          sub.parent_id !== cat.id) {
        errors.push('subcategory_not_in_category');
      } else categoryId = (sub ?? cat)!.id;
      if (!row.city) errors.push('city_required');
      else {
        cityId = locByKey.get(row.city) ??
          locByKey.get(normalizeArabic(row.city).trim()) ??
          locByKey.get(row.city.toLowerCase()) ?? null;
        if (!cityId) errors.push('city_not_in_country');
      }
    }
    // S17: bulk images are platform media only, flagged in
    // preview exactly as commit will enforce.
    if (row.action === 'upsert' && row.images.some(
        (u) => platformMediaKey(env, u, country) === null)) {
      errors.push('external_media_url');
    }
    // Taxonomy single-source law: canonicalize brand/model/etc. to
    // the DB value_keys search and filters use, and prune fields
    // scoped to other subcategories. Bulk rows used to store raw
    // custom_fields, so an imported car never appeared under the
    // brand/model filter it was imported with. pruneOnly (like
    // copy/story/relist): dealer feeds are not held to the full
    // required spec set direct posting enforces. Runs in preview
    // too, so the report shows the values that will be stored.
    const attrs: Record<string, unknown> = { ...row.custom_fields };
    const existing = existingByExternal.get(row.external_id) ?? null;
    rows.push({
      ...row,
      attrs,
      errors: [...new Set(errors)],
      valid: errors.length === 0,
      category_id: categoryId,
      city_id: cityId,
      region_id: cityId ? (regionByCity.get(cityId) ?? null) : null,
      existing_listing_id: existing?.id ?? null,
      existing_status: existing?.status ?? null,
      existing_slug: existing?.slug ?? null,
      planned: row.action === 'delete' ? 'delete' : existing ? 'update' : 'create',
    });
  }
  // Validate in bounded parallel chunks: 200 sequential taxonomy
  // gates would serialize ~3 D1 reads each into preview latency.
  const toValidate = rows.filter((r) => r.action === 'upsert' &&
    r.category_id !== null && r.errors.length === 0);
  for (let i = 0; i < toValidate.length; i += 20) {
    await Promise.all(toValidate.slice(i, i + 20).map(async (r) => {
      const attrsError = await validateCategoryAttrs(
        actor.db, country, r.category_id!, r.attrs,
        { pruneOnly: true });
      if (attrsError) {
        r.errors = [...new Set([...r.errors, 'attrs_invalid'])];
        r.valid = false;
      }
    }));
  }
  return { rows, preview };
}

// S20: persist every import run with its per-row error report so
// web/mobile can re-download it (GET /api/seller/import-runs/{id}/
// report). Fail-soft pre-0065: the import itself never breaks.
async function persistImportRun(
  actor: Actor, mode: 'preview' | 'commit',
  report: Record<string, unknown>[],
  counts: { total: number; valid: number; invalid: number;
    created: number; updated: number; deleted: number; rejected: number },
): Promise<string | null> {
  try {
    const id = crypto.randomUUID();
    const inserted = await actor.db.prepare(
      'INSERT INTO seller_import_runs (id, country_code, seller_id, mode, ' +
      'total, valid, invalid, created_n, updated_n, deleted_n, rejected_n, ' +
      'report_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, actor.user.country_code, actor.user.id, mode,
      counts.total, counts.valid, counts.invalid, counts.created,
      counts.updated, counts.deleted, counts.rejected,
      JSON.stringify(report).slice(0, 500000), Date.now()).run();
    return metaChanges(inserted) === 1 ? id : null;
  } catch { return null; }
}

async function bulkImportPreview(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', '/api/seller/bulk-import/preview',
  );
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request, 2_100_000);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countryGuardBody(actor, body);
  if (guard) return guard;
  const prepared = await prepareBulkRows(env, actor, body);
  if ('error' in prepared) return prepared.error;
  const rows = prepared.rows;
  const reportRows = rows.map((r) => ({
      index: r.index, external_id: r.external_id, action: r.action,
      errors: r.errors, valid: r.valid, planned: r.planned,
      images: r.images.length,
    }));
  const runId = await persistImportRun(actor, 'preview', reportRows, {
    total: rows.length,
    valid: rows.filter((r) => r.valid).length,
    invalid: rows.filter((r) => !r.valid).length,
    created: 0, updated: 0, deleted: 0, rejected: 0,
  });
  return jsonNoStore({
    country_code: actor.user.country_code,
    run_id: runId,
    report_path: runId ? `/api/seller/import-runs/${runId}/report` : null,
    rows: rows.map((r) => ({
      index: r.index, external_id: r.external_id, action: r.action,
      title: r.title, description: r.description, price: r.price,
      category: r.category, subcategory: r.subcategory, city: r.city,
      district: r.district, images: r.images, custom_fields: r.attrs,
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
  const guard = countryGuardBody(actor, body);
  if (guard) return guard;
  const prepared = await prepareBulkRows(env, actor, body);
  if ('error' in prepared) return prepared.error;
  const country = actor.user.country_code;
  const currencyRow = await actor.db.prepare(
    'SELECT currency_code FROM countries WHERE code = ? AND is_active = 1',
  ).bind(country).first<{ currency_code: string }>();
  if (!isRow(currencyRow) ||
      typeof currencyRow.currency_code !== 'string' ||
      !/^[A-Z]{3}$/.test(currencyRow.currency_code)) {
    return dbNotConfigured();
  }
  // S08-A: deterministic content scan for every bulk row --
  // the same producer as direct create/edit (content-flags.mjs).
  // Country words load once for the whole import; seed +
  // patterns apply even when the table is unreadable.
  const contentWords = await loadCountryBannedWords(
    actor.db, country);
  const results: Record<string, unknown>[] = [];
  const visibilityRefs: Array<{ slug?: unknown; id?: unknown }> = [];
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
      // S30: bulk import is publication -- regulated rows are
      // rejected per-row with the honest code, never imported.
      if (row.action !== 'delete') {
        const gateError = await regulatedGateError(
          env, actor.db, country, row.category_id ?? '',
          { ...row.attrs });
        if (gateError) {
          entry.status = 'invalid';
          entry.errors = ['regulated_category_blocked'];
          results.push(entry);
          continue;
        }
      }
      if (row.action === 'upsert' && row.images.length > 0) {
        const mediaError = await validateListingMediaRefs(
          env, actor.db, { country, sellerId: actor.user.id,
            refs: row.images.map((url) => ({ url, kind: 'image' })) });
        if (mediaError) {
          entry.status = 'invalid';
          entry.errors = ['external_media_url'];
          results.push(entry);
          continue;
        }
      }
      if (row.action === 'delete') {
        if (!row.existing_listing_id) {
          entry.status = 'not_found';
        } else {
          const deleted = await actor.db.prepare(
            "UPDATE listings SET status = 'deleted', deleted_at = ?, updated_at = ?, " +
            'version = version + 1 WHERE id = ? AND seller_id = ? AND country_code = ? ' +
            'AND deleted_at IS NULL',
          ).bind(now, now, row.existing_listing_id, actor.user.id, country).run();
          if (metaChanges(deleted) !== 1) throw new Error('row_write_unconfirmed');
          entry.status = 'deleted';
          entry.listing_id = row.existing_listing_id;
          if (['active', 'paused', 'sold', 'expired']
              .includes(row.existing_status ?? '')) {
            visibilityRefs.push({ slug: row.existing_slug,
              id: row.existing_listing_id });
          }
        }
      } else if (row.existing_listing_id) {
        // Content edits of a live listing re-enter moderation
        // (bait-and-switch guard, same rule as the edit route).
        // S08-A: a deterministic flag holds pending_review from
        // ANY non-draft status (paused/sold/hidden included);
        // a flagged draft stays draft with flags stored, and
        // publish re-scans through the listings gate.
        const contentFlags = detectListingContentFlags(
          row, contentWords.words);
        const nextStatus = contentFlags.length > 0 &&
            row.existing_status !== 'draft'
          ? 'pending_review'
          : statusAfterEdit(row.existing_status ?? 'active', [
              'title', 'description', 'category_id', 'city_id',
            ]);
        const attrs = { ...row.attrs };
        if (row.images.length) attrs.images = row.images;
        const updated = await actor.db.prepare(
          'UPDATE listings SET title = ?, description = ?, title_norm = ?, desc_norm = ?, ' +
          'price_minor = ?, price_type = ?, category_id = ?, city_id = ?, ' +
          'region_id = ?, district_id = NULL, attrs_json = ?, ' +
          'status = ?, updated_at = ?, version = version + 1 ' +
          'WHERE id = ? AND seller_id = ? AND country_code = ? AND deleted_at IS NULL',
        ).bind(
          row.title, row.description,
          normalizeArabic(row.title), normalizeArabic(row.description),
          majorToMinor(row.price, currencyRow.currency_code),
          row.price === null ? 'on_request' : 'fixed',
          row.category_id, row.city_id, row.region_id, JSON.stringify(attrs),
          nextStatus, now, row.existing_listing_id, actor.user.id, country,
        ).run();
        if (metaChanges(updated) !== 1) throw new Error('row_write_unconfirmed');
        await persistContentFlags(actor.db, {
          id: row.existing_listing_id, country,
          flags: contentFlags, checked: contentWords.checked,
        });
        entry.status = 'updated';
        entry.listing_id = row.existing_listing_id;
        entry.moderation = nextStatus;
        await linkListingMedia(env, actor.db, {
          listingId: row.existing_listing_id, country,
          sellerId: actor.user.id,
          refs: row.images.map((url) => ({ url, kind: 'image' })) });
        if (nextStatus === 'pending_review') {
          const piped = await runPublishPipeline(env, actor.db, {
            id: row.existing_listing_id, country,
            sellerId: actor.user.id, title: row.title,
            description: row.description, status: nextStatus,
            riskLevel: null, flagsJson: null,
            contentChecked: contentWords.checked,
            priorFlagsJson: null });
          entry.moderation = piped.status;
        }
        // A live listing edited back into moderation leaves public
        // view; ping its canonical URL like the single-edit route.
        if (row.existing_status === 'active' && nextStatus !== 'active') {
          visibilityRefs.push({ slug: row.existing_slug,
            id: row.existing_listing_id });
        }
      } else {
        const id = crypto.randomUUID();
        const slugTokens = tokenize(row.title).slice(0, 8).join('-').slice(0, 60);
        const slug = `${slugTokens ? `${slugTokens}-` : ''}${id.slice(0, 8)}`;
        const attrs = { ...row.attrs };
        if (row.images.length) attrs.images = row.images;
        if (row.district) attrs.district = row.district;
        const created = await actor.db.prepare(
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
          majorToMinor(row.price, currencyRow.currency_code),
          currencyRow.currency_code,
          row.price === null ? 'on_request' : 'fixed',
          'pending_review', JSON.stringify(attrs), now,
          row.external_id, now, now,
        ).run();
        if (metaChanges(created) !== 1) throw new Error('row_write_unconfirmed');
        await persistContentFlags(actor.db, {
          id, country,
          flags: detectListingContentFlags(row, contentWords.words),
          checked: contentWords.checked,
        });
        entry.status = 'created';
        entry.listing_id = id;
        entry.moderation = 'pending_review';
        // S17 unified pipeline for bulk-created rows too.
        await linkListingMedia(env, actor.db, {
          listingId: id, country, sellerId: actor.user.id,
          refs: row.images.map((url) => ({ url, kind: 'image' })) });
        const piped = await runPublishPipeline(env, actor.db, {
          id, country, sellerId: actor.user.id, title: row.title,
          description: row.description, status: 'pending_review',
          riskLevel: null, flagsJson: null,
          contentChecked: contentWords.checked,
          priorFlagsJson: null });
        entry.moderation = piped.status;
      }
    } catch {
      entry.status = 'rejected';
      entry.error = 'row_rejected';
    }
    results.push(entry);
  }
  // S08: bulk creation is publish velocity too -- a dealer
  // import crossing the same bands as direct create (>5/1h or
  // >20/24h) proactively evaluates the account for the HUMAN
  // fraud queue (never auto-ban/hide). One evaluation after
  // the whole import, only when rows were actually created;
  // fail-safe inside maybeEvaluateFraudAfterCreate, so the
  // import result never breaks on the fraud queue.
  if (results.some((r) => r.status === 'created')) {
    try {
      const { maybeEvaluateFraudAfterCreate } =
        await import('./listings-routes.ts');
      await maybeEvaluateFraudAfterCreate(
        actor.db, country, actor.user.id, Date.now());
    } catch { /* human queue retry on next publish */ }
  }
  if (visibilityRefs.length) {
    try {
      const { submitListingsIndexNowBulk } = await import('./phase7-seo.ts');
      await submitListingsIndexNowBulk(env, actor.db, country, visibilityRefs);
    } catch { /* never fails the import itself */ }
  }
  const count = (status: string) => results.filter((r) => r.status === status).length;
  const runId = await persistImportRun(actor, 'commit', results, {
    total: results.length,
    valid: results.filter((r) => r.status !== 'invalid').length,
    invalid: count('invalid'),
    created: count('created'), updated: count('updated'),
    deleted: count('deleted'),
    rejected: count('rejected') + count('invalid'),
  });
  return jsonNoStore({
    country_code: country,
    run_id: runId,
    report_path: runId ? `/api/seller/import-runs/${runId}/report` : null,
    results,
    created: count('created'),
    updated: count('updated'),
    deleted: count('deleted'),
    rejected: count('rejected') + count('invalid'),
    images_note_ar: 'صور الاستيراد روابط HTTPS محفوظة مع الإعلان وتظهر بعد إشرافه؛ لا تُنشر قبل الاعتماد',
  });
}

// --- Seller dashboard / analytics / trade-ins -------------------------------
async function optionalCount(
  db: D1Database, sql: string, binds: unknown[],
): Promise<number | null> {
  try {
    const row = await db.prepare(sql).bind(...binds).first<{ n: number }>();
    if (row === null || row === undefined) return 0;
    return isRow(row) && cleanInt(row.n, 0, 1000000000) ? row.n : null;
  } catch { return null; }
}

async function sellerDashboard(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/seller/dashboard');
  if (!isActor(actor)) return actor.error;
  const guard = countryGuardQuery(actor, url);
  if (guard) return guard;
  const country = actor.user.country_code;
  const now = Date.now();
  const soon = now + 3 * 86400_000;
  // Action lists page by growing limit (default 5, max 50): the
  // counts in the section titles must never strand items 6+.
  const rawListLimit = Number(url.searchParams.get('list_limit') ?? 5);
  const listLimit = Number.isInteger(rawListLimit) && rawListLimit > 0
    ? Math.min(rawListLimit, 50) : 5;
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
    "SUM(CASE WHEN status = 'active' AND boost_kind IS NOT NULL AND boosted_until IS NOT NULL AND boosted_until > ? AND (expires_at IS NULL OR expires_at > ?) THEN 1 ELSE 0 END) AS featured_active, " +
    "SUM(CASE WHEN status = 'active' AND expires_at IS NOT NULL AND expires_at > ? AND expires_at <= ? THEN 1 ELSE 0 END) AS expiring_soon, " +
    "SUM(CASE WHEN status = 'active' AND (expires_at IS NULL OR expires_at > ?) AND sort_at < ? THEN 1 ELSE 0 END) AS reconfirm_due " +
    'FROM listings WHERE seller_id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(now, now, now, now, now, now, now, soon, now, now - 86400_000, actor.user.id, country)
    .first<Record<string, number | null>>();
  // Aggregate counts must be real non-negative integers; a garbage
  // aggregate (string/BigInt/NaN) is corrupt data, not a number to echo.
  const aggFields = ['total', 'active', 'pending', 'paused', 'sold', 'expired',
    'rejected', 'other', 'views_total', 'views_active', 'favorites_active',
    'featured_active', 'expiring_soon', 'reconfirm_due'];
  if (agg !== null && agg !== undefined &&
      (!isRow(agg) || aggFields.some((f) =>
        !(agg[f] === null || agg[f] === undefined ||
          cleanInt(agg[f], 0, 1000000000000))))) {
    return internalError();
  }
  const num = (v: number | null | undefined) => v ?? 0;

  // Quality: deterministic completeness score over own live-ish rows.
  const qualityRows = rowsOf<{
    id: string; title: string; description: string; price_minor: number | null;
    attrs_json: string; lat: number | null; lng: number | null; media_count: number;
  }>(await actor.db.prepare(
    'SELECT l.id, l.title, l.description, l.price_minor, l.attrs_json, l.lat, l.lng, ' +
    '(SELECT COUNT(*) FROM media_assets m WHERE m.listing_id = l.id ' +
    "AND m.country_code = l.country_code AND m.status = 'ready' AND m.deleted_at IS NULL) AS media_count " +
    'FROM listings l WHERE l.seller_id = ? AND l.country_code = ? ' +
    "AND l.status IN ('active', 'pending_review', 'paused') AND l.deleted_at IS NULL " +
    'ORDER BY l.sort_at DESC, l.id ASC LIMIT 1000',
  ).bind(actor.user.id, country).all());
  if (!qualityRows || qualityRows.some((r) => !isRow(r) ||
      !cleanText(r.title, 500) || !cleanText(r.description, 5000) ||
      !(r.price_minor === null || cleanInt(r.price_minor, 0, 1000000000000)) ||
      typeof r.attrs_json !== 'string' || r.attrs_json.length > 100000 ||
      !(r.lat === null || cleanNum(r.lat, -90, 90)) ||
      !(r.lng === null || cleanNum(r.lng, -180, 180)) ||
      !cleanInt(r.media_count, 0, 1000000))) {
    return internalError();
  }
  const qualityEligible = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM listings WHERE seller_id = ? ' +
    'AND country_code = ? ' +
    "AND status IN ('active', 'pending_review', 'paused') " +
    'AND deleted_at IS NULL',
  ).bind(actor.user.id, country).first<{ n: number }>();
  const qualityDetails = qualityRows.map((r) => listingQuality(r));
  const scores = qualityDetails.map((q) => q.score);
  const tipCounts = new Map<string, number>();
  for (const q of qualityDetails) {
    for (const tip of q.tips) tipCounts.set(tip, (tipCounts.get(tip) ?? 0) + 1);
  }
  const topTips = [...tipCounts.entries()]
    .sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([tip, listings]) => ({
      tip, listings, tip_ar: QUALITY_TIP_AR[tip] ?? tip,
    }));

  const expiring = rowsOf<{ id: string; title: string; expires_at: number }>(
    await actor.db.prepare(
    'SELECT id, title, expires_at FROM listings WHERE seller_id = ? AND country_code = ? ' +
    "AND status = 'active' AND deleted_at IS NULL AND expires_at IS NOT NULL " +
    'AND expires_at > ? AND expires_at <= ? ORDER BY expires_at ASC, id ASC LIMIT ?',
  ).bind(actor.user.id, country, now, soon, listLimit).all());
  const reconfirm = rowsOf<{
    id: string; title: string; expires_at: number | null; sort_at: number;
  }>(await actor.db.prepare(
    'SELECT id, title, expires_at, sort_at FROM listings WHERE seller_id = ? ' +
    "AND country_code = ? AND status = 'active' AND deleted_at IS NULL " +
    'AND (expires_at IS NULL OR expires_at > ?) AND sort_at < ? ' +
    'ORDER BY sort_at ASC, id ASC LIMIT ?',
  ).bind(actor.user.id, country, now, now - 86400_000, listLimit).all());
  const rejected = rowsOf<{
    id: string; title: string; moderation_reason: string | null;
    moderated_at: number | null;
  }>(await actor.db.prepare(
    'SELECT id, title, moderation_reason, moderated_at FROM listings ' +
    'WHERE seller_id = ? AND country_code = ? AND deleted_at IS NULL ' +
    "AND status = 'rejected' ORDER BY moderated_at DESC, created_at DESC LIMIT ?",
  ).bind(actor.user.id, country, listLimit).all());
  if (!expiring || expiring.some((r) => !isRow(r) || !cleanId(r.id) ||
        !cleanText(r.title, 500) || !epochMs(r.expires_at)) ||
      !reconfirm || reconfirm.some((r) => !isRow(r) || !cleanId(r.id) ||
        !cleanText(r.title, 500) || !cleanNullableEpoch(r.expires_at) ||
        !epochMs(r.sort_at)) ||
      !rejected || rejected.some((r) => !isRow(r) || !cleanId(r.id) ||
        !cleanText(r.title, 500) ||
        !cleanNullableText(r.moderation_reason, 500) ||
        !cleanNullableEpoch(r.moderated_at))) {
    return internalError();
  }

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
  if (chatAgg !== null && chatAgg !== undefined &&
      (!isRow(chatAgg) || !cleanInt(chatAgg.conversations, 0, 1000000000) ||
       !cleanInt(chatAgg.unread, 0, 1000000000))) {
    return internalError();
  }

  const reportRows = rowsOf<{ status: string; n: number }>(
    await actor.db.prepare(
    'SELECT r.status AS status, COUNT(*) AS n FROM reports r ' +
    'JOIN listings l ON l.id = r.target_id AND l.country_code = r.country_code ' +
    "WHERE r.country_code = ? AND r.target_type = 'listing' AND l.seller_id = ? " +
    'GROUP BY r.status',
  ).bind(country, actor.user.id).all());
  if (!reportRows || reportRows.some((r) => !isRow(r) ||
      !cleanText(r.status, 40) || !cleanInt(r.n, 0, 1000000000))) {
    return internalError();
  }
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

  // Awaiting-reply queue (competitor gap 9 increment): unanswered
  // visible questions + top-level visible comments from other users
  // with no visible seller reply, on own non-deleted listings only.
  // Country is pinned on every table; own/answered/hidden rows never
  // count. Rating + followers complete the unified seller summary.
  const awaitingWhereQ =
    'FROM listing_questions q JOIN listings l ON l.id = q.listing_id ' +
    'AND l.country_code = q.country_code ' +
    "WHERE q.country_code = ? AND l.seller_id = ? AND l.deleted_at IS NULL " +
    "AND q.status = 'visible' AND q.asker_id <> ? " +
    "AND (q.answer IS NULL OR TRIM(q.answer) = '')";
  const awaitingWhereC =
    'FROM listing_comments c JOIN listings l ON l.id = c.listing_id ' +
    'AND l.country_code = c.country_code ' +
    "WHERE c.country_code = ? AND l.seller_id = ? AND l.deleted_at IS NULL " +
    "AND c.status = 'visible' AND c.deleted_at IS NULL " +
    'AND c.parent_id IS NULL AND c.author_id <> ? ' +
    'AND NOT EXISTS (SELECT 1 FROM listing_comments r ' +
    'WHERE r.parent_id = c.id AND r.country_code = c.country_code ' +
    "AND r.author_id = ? AND r.status = 'visible' AND r.deleted_at IS NULL)";
  const awaitingCounts = await actor.db.prepare(
    'SELECT (SELECT COUNT(*) ' + awaitingWhereQ + ') AS questions, ' +
    '(SELECT COUNT(*) ' + awaitingWhereC + ') AS comments',
  ).bind(country, actor.user.id, actor.user.id,
    country, actor.user.id, actor.user.id, actor.user.id)
    .first<{ questions: number; comments: number }>();
  if (!awaitingCounts || !isRow(awaitingCounts) ||
      !cleanInt(awaitingCounts.questions, 0, 1000000000) ||
      !cleanInt(awaitingCounts.comments, 0, 1000000000)) {
    return internalError();
  }
  const awaitingRows = rowsOf<{
    kind: string; id: string; listing_id: string; title: string;
    body: string; created_at: number;
  }>(await actor.db.prepare(
    "SELECT 'question' AS kind, q.id AS id, q.listing_id AS listing_id, " +
    'l.title AS title, q.question AS body, q.created_at AS created_at ' +
    awaitingWhereQ +
    ' UNION ALL ' +
    "SELECT 'comment' AS kind, c.id AS id, c.listing_id AS listing_id, " +
    'l.title AS title, c.body AS body, c.created_at AS created_at ' +
    awaitingWhereC +
    ' ORDER BY created_at ASC, id ASC LIMIT ?',
  ).bind(country, actor.user.id, actor.user.id,
    country, actor.user.id, actor.user.id, actor.user.id, listLimit).all());
  if (!awaitingRows || awaitingRows.some((r) => !isRow(r) ||
      (r.kind !== 'question' && r.kind !== 'comment') ||
      !cleanId(r.id) || !cleanId(r.listing_id) ||
      !cleanText(r.title, 500) || !cleanText(r.body, 2000) ||
      !epochMs(r.created_at))) {
    return internalError();
  }
  const ratingRow = await actor.db.prepare(
    'SELECT COUNT(*) AS n, AVG(stars) AS avg_stars FROM deal_ratings ' +
    "WHERE country_code = ? AND subject_id = ? AND status = 'revealed'",
  ).bind(country, actor.user.id)
    .first<{ n: number; avg_stars: number | null }>()
    .catch(() => ({ n: 0, avg_stars: null }));
  if (!ratingRow || !isRow(ratingRow) ||
      !cleanInt(ratingRow.n, 0, 1000000000) ||
      !(ratingRow.avg_stars === null ||
        cleanNum(ratingRow.avg_stars, 1, 5)) ||
      (ratingRow.n === 0) !== (ratingRow.avg_stars === null)) {
    return internalError();
  }
  const followersRow = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM follows ' +
    "WHERE country_code = ? AND target_type = 'seller' AND target_id = ?",
  ).bind(country, actor.user.id).first<{ n: number }>();
  if (!followersRow || !isRow(followersRow) ||
      !cleanInt(followersRow.n, 0, 1000000000)) {
    return internalError();
  }

  const coinsRow = await actor.db.prepare(
    'SELECT COALESCE(SUM(delta), 0) AS balance FROM coins_ledger ' +
    'WHERE user_id = ? AND country_code = ? ' +
    "AND reason IN ('referral', 'boost_spend', 'feature_spend', 'expiry') " +
    'AND created_at >= COALESCE((SELECT CAST(value_json AS INTEGER) ' +
    'FROM economy_config WHERE country_code = ? ' +
    "AND key = 'referral_coins_epoch_ms'), 0)",
  ).bind(actor.user.id, country, country)
    .first<{ balance: number }>().catch(() => null);
  const coinsBalance = coinsRow && cleanInt(
    coinsRow.balance, -1000000000000, 1000000000000)
    ? Math.max(0, coinsRow.balance) : 0;
  // Needs-attention (stale/weak own active listings) + honest
  // profile completeness from account facts only.
  const qualityById = new Map(qualityRows.map(
    (r, i) => [r.id, qualityDetails[i]?.score]));
  const attentionRows = rowsOf<{
    id: string; title: string; created_at: number;
    expires_at: number | null; view_count: number; media_count: number;
  }>(await actor.db.prepare(
    'SELECT l.id, l.title, l.created_at, l.expires_at, l.view_count, ' +
    '(SELECT COUNT(*) FROM media_assets m WHERE m.listing_id = l.id ' +
    "AND m.country_code = l.country_code AND m.status = 'ready' " +
    'AND m.deleted_at IS NULL) AS media_count ' +
    'FROM listings l WHERE l.seller_id = ? AND l.country_code = ? ' +
    "AND l.status = 'active' AND l.deleted_at IS NULL " +
    'ORDER BY l.created_at ASC, l.id ASC LIMIT 200',
  ).bind(actor.user.id, country).all());
  const needsAttention = (attentionRows ?? [])
    .filter((r) => isRow(r) && cleanId(r.id) && cleanText(r.title, 500))
    .map((r) => ({ id: r.id, title: r.title,
      reasons: attentionReasons({ status: 'active',
        created_at: r.created_at, expires_at: r.expires_at,
        views: r.view_count, quality_score: qualityById.get(r.id),
        media_count: r.media_count }, now),
      views: cleanInt(r.view_count, 0, 1000000000) ? r.view_count : 0 }))
    .filter((r) => r.reasons.length > 0).slice(0, listLimit);
  const profileRow = await actor.db.prepare(
    'SELECT avatar_media_id, profile_json FROM users WHERE id = ?',
  ).bind(actor.user.id).first<{
    avatar_media_id: string | null; profile_json: string;
  }>().catch(() => null);
  let profileJson: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(
      typeof profileRow?.profile_json === 'string'
        ? profileRow.profile_json : '{}');
    if (isRow(parsed)) profileJson = parsed;
  } catch { profileJson = {}; }
  const completeness = profileCompleteness({
    avatar_media_id: profileRow?.avatar_media_id ?? '',
    display_name: actor.user.display_name,
    city: typeof profileJson.city === 'string' ? profileJson.city : '',
    city_id: typeof profileJson.city_id === 'string'
      ? profileJson.city_id : '',
    bio: typeof profileJson.bio === 'string' ? profileJson.bio : '',
    phone_verified_at: actor.user.phone_verified_at,
    email_verified_at: actor.user.email_verified_at,
  });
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
        unscored: Math.max(0,
          (qualityEligible?.n ?? scores.length) - scores.length),
        basis: 'listing_completeness',
        top_tips: topTips,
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
    // Earned-only referral coins: post-epoch referral credits minus
    // upgrade spends/expiry. Legacy balances are frozen, never shown
    // as spendable. Coins cannot be bought.
    coins: {
      balance: coinsBalance,
      featured_active: num(agg?.featured_active),
      purchasable: false,
      earn_via: ['referral_invite'],
    },
    awaiting_reply: {
      questions: awaitingCounts.questions,
      comments: awaitingCounts.comments,
      total: awaitingCounts.questions + awaitingCounts.comments,
    },
    rating: {
      average: ratingRow.avg_stars === null ? null
        : Math.round(ratingRow.avg_stars * 10) / 10,
      count: ratingRow.n,
    },
    followers: followersRow.n,
    reports_on_my_listings: reports,
    profile_completeness: completeness,
    appeals: { pending: appealsPending ?? 0, available: appealsPending !== null },
    list_limit: listLimit,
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
      needs_attention: needsAttention,
      awaiting_reply: awaitingRows.map((r) => ({
        kind: r.kind, id: r.id, listing_id: r.listing_id,
        title: r.title, body: r.body,
        created_at: new Date(r.created_at).toISOString(),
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
  const guard = countryGuardQuery(actor, url);
  if (guard) return guard;
  if (dupQuery(url, ['days'])) return errorJson(400, 'days_invalid', 'days_invalid');
  const daysRaw = url.searchParams.get('days');
  let days = 30;
  if (daysRaw !== null && daysRaw.trim() !== '') {
    if (!/^\d{1,10}$/.test(daysRaw.trim())) {
      return errorJson(400, 'days_invalid', 'days_invalid');
    }
    days = Math.max(1, Math.min(Number(daysRaw), 90));
  }
  const country = actor.user.country_code;
  const now = Date.now();
  const since = now - days * 86400_000;
  // Own data only, three real sources: impressions/coalesced events,
  // the view-counter ledger, and contact reveals. No backfilled estimates.
  // Aggregated per UTC day IN SQL (post-740 perf/correctness audit):
  // the old code pulled up to 4 x 50,000 raw rows into the Worker
  // and dailySeries then sliced the merged list at 100,000, so a
  // busy seller silently lost the NEWEST days (oldest-first LIMIT)
  // and contacts (pushed last) from totals. Day buckets are at
  // most 91 rows per source however large the ledgers grow.
  type DayBucket = { day: string; kind: string; n: number };
  const DAY_EXPR = "date(created_at / 1000, 'unixepoch')";
  const sellerEvents = rowsOf<DayBucket>(
    await actor.db.prepare(
    `SELECT ${DAY_EXPR} AS day, kind, SUM(count) AS n FROM seller_events ` +
    'WHERE seller_id = ? AND country_code = ? AND created_at >= ? ' +
    "AND kind IN ('impressions', 'views', 'contacts') " +
    'GROUP BY day, kind LIMIT 1000',
  ).bind(actor.user.id, country, since).all());
  const viewEvents = rowsOf<DayBucket>(await actor.db.prepare(
    "SELECT date(e.created_at / 1000, 'unixepoch') AS day, " +
    "'views' AS kind, COUNT(*) AS n FROM listing_counter_events e " +
    'JOIN listings l ON l.id = e.listing_id AND l.country_code = e.country_code ' +
    "WHERE e.country_code = ? AND e.kind = 'view' AND l.seller_id = ? " +
    'AND e.created_at >= ? GROUP BY day LIMIT 1000',
  ).bind(country, actor.user.id, since).all());
  const contactEvents = rowsOf<DayBucket>(await actor.db.prepare(
    "SELECT date(r.created_at / 1000, 'unixepoch') AS day, " +
    "'contacts' AS kind, COUNT(*) AS n FROM listing_contact_reveals r " +
    'JOIN listings l ON l.id = r.listing_id AND l.country_code = r.country_code ' +
    'WHERE r.country_code = ? AND l.seller_id = ? ' +
    'AND r.created_at >= ? GROUP BY day LIMIT 1000',
  ).bind(country, actor.user.id, since).all());
  const bucketOk = (e: unknown): e is DayBucket => isRow(e) &&
    typeof e.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.day) &&
    cleanText(e.kind, 40) && cleanInt(e.n, 0, 1000000000);
  if (!sellerEvents || sellerEvents.some((e) => !bucketOk(e)) ||
      !viewEvents || viewEvents.some((e) => !bucketOk(e)) ||
      !contactEvents || contactEvents.some((e) => !bucketOk(e))) {
    return internalError();
  }
  // S20: real impressions from browse serving (deduped viewer/
  // listing/day). Pre-0065 the table is absent and impressions stay
  // the legacy seller_events sum only -- never estimated.
  let impressionEvents: DayBucket[] = [];
  try {
    impressionEvents = rowsOf<DayBucket>(
      await actor.db.prepare(
        `SELECT ${DAY_EXPR} AS day, 'impressions' AS kind, ` +
        'COUNT(*) AS n FROM listing_impressions ' +
        'WHERE seller_id = ? AND country_code = ? AND created_at >= ? ' +
        'GROUP BY day LIMIT 1000',
      ).bind(actor.user.id, country, since).all()) ?? [];
  } catch { impressionEvents = []; }
  // Aggregate counter (migration 0083): browse flushes one upsert
  // per listing/day instead of one row per viewer; readers sum
  // both tables. Day-granular at the window edge.
  try {
    const sinceDay = new Date(since).toISOString().slice(0, 10);
    const counterEvents = rowsOf<DayBucket>(
      await actor.db.prepare(
        "SELECT day, 'impressions' AS kind, SUM(impressions) AS n " +
        'FROM listing_impression_daily ' +
        'WHERE seller_id = ? AND country_code = ? AND day >= ? ' +
        'GROUP BY day LIMIT 1000',
      ).bind(actor.user.id, country, sinceDay).all()) ?? [];
    impressionEvents = [...impressionEvents, ...counterEvents];
  } catch { /* pre-0083 */ }
  const events: { kind: string; count: number; created_at: number }[] = [];
  for (const e of [...sellerEvents, ...impressionEvents,
    ...viewEvents, ...contactEvents]) {
    if (!bucketOk(e)) continue;
    // dailySeries caps one event's weight at 1,000,000; split a
    // larger day bucket so the cap can never undercount a day.
    let remaining = e.n;
    const at = Date.parse(`${e.day}T12:00:00Z`);
    if (!Number.isFinite(at)) return internalError();
    while (remaining > 0) {
      const chunk = Math.min(remaining, 1000000);
      events.push({ kind: e.kind, count: chunk, created_at: at });
      remaining -= chunk;
    }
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
  if (active !== null && active !== undefined &&
      (!isRow(active) || !cleanInt(active.n, 0, 1000000000))) {
    return internalError();
  }
  return jsonNoStore({
    country_code: country,
    days,
    series,
    totals,
    active_listings: active?.n ?? 0,
    impressions_definition_ar: 'ظهور الإعلان في نتائج التصفح مرة واحدة لكل مشاهد وإعلان في اليوم، دون إعلاناتك أنت',
    note: 'الانطباعات تُسجّل من تاريخ إطلاق الميزة — لا بيانات مُقدّرة بأثر رجعي',
  });
}

async function sellerTradeIns(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/seller/trade-ins');
  if (!isActor(actor)) return actor.error;
  const guard = countryGuardQuery(actor, url);
  if (guard) return guard;
  const results = rowsOf<Record<string, unknown>>(await actor.db.prepare(
    'SELECT id, listing_id, buyer_id, trade_in_title, message, ' +
    'listing_price_minor, trade_in_value_minor, estimated_difference_minor, ' +
    'status, created_at FROM trade_ins WHERE seller_id = ? AND country_code = ? ' +
    'ORDER BY created_at DESC, id DESC LIMIT 50',
  ).bind(actor.user.id, actor.user.country_code).all());
  // Explicit fields only: spreading the raw row would leak any extra
  // column the table grows; garbage shapes are corrupt data, not output.
  const minor = (v: unknown) =>
    v === null || cleanInt(v, -1000000000000, 1000000000000);
  if (!results || results.some((r) => !isRow(r) || !cleanId(r.id) ||
      !cleanId(r.listing_id) || !cleanId(r.buyer_id) ||
      !cleanNullableText(r.trade_in_title, 500) ||
      !cleanNullableText(r.message, 2000) ||
      !minor(r.listing_price_minor) || !minor(r.trade_in_value_minor) ||
      !minor(r.estimated_difference_minor) ||
      !cleanText(r.status, 40) || !epochMs(r.created_at))) {
    return internalError();
  }
  return jsonNoStore({
    country_code: actor.user.country_code,
    items: results.map((r) => ({
      id: r.id,
      listing_id: r.listing_id,
      buyer_id: r.buyer_id,
      trade_in_title: r.trade_in_title,
      message: r.message,
      listing_price_minor: r.listing_price_minor,
      trade_in_value_minor: r.trade_in_value_minor,
      estimated_difference_minor: r.estimated_difference_minor,
      status: r.status,
      created_at: new Date(r.created_at as number).toISOString(),
      country_code: actor.user.country_code,
      label: 'فرق تقديري: قيمة الاستبدال كما صرّح بها المشتري، والتقييم النهائي بعد المعاينة — المنصة لا تحتجز أي مبلغ',
    })),
  });
}

// --- Scheduled renew (free for everyone) ----------------------------------
async function scheduledRenew(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', '/api/seller/scheduled-renew',
  );
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countryGuardBody(actor, body);
  if (guard) return guard;
  if (!cleanId(body.listing_id)) {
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
  if (!isRow(listing) || listing.id !== body.listing_id ||
      !cleanText(listing.status, 40)) {
    return internalError();
  }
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
  const insertedChanges = metaChanges(inserted);
  if (insertedChanges === null || insertedChanges > 1) return internalError();
  const duplicate = insertedChanges === 0;
  const row = await actor.db.prepare(
    'SELECT id, run_at, status, created_at FROM scheduled_renews ' +
    'WHERE user_id = ? AND country_code = ? AND listing_id = ? AND run_at = ?',
  ).bind(actor.user.id, country, body.listing_id, parsed.value)
    .first<{ id: string; run_at: number; status: string; created_at: number }>();
  if (!isRow(row) || !cleanId(row.id) || row.run_at !== parsed.value ||
      !cleanText(row.status, 40) || !epochMs(row.created_at)) {
    return internalError();
  }
  return jsonNoStore({
    id: row.id,
    user_id: actor.user.id,
    listing_id: body.listing_id,
    country_code: country,
    run_at: new Date(parsed.value).toISOString(),
    status: row.status,
    created_at: new Date(row.created_at).toISOString(),
    duplicate,
    note: 'التجديد مجاني دائمًا — الجدولة أتمتة مجانية له',
  });
}

async function sellerResponseTime(
  request: Request, env: Env, url: URL, sellerId: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!dbOk(db)) return dbNotConfigured();
  const seller = await db.prepare(
    'SELECT id FROM users WHERE id = ? AND country_code = ? ' +
    "AND status = 'active' AND deleted_at IS NULL",
  ).bind(sellerId, country).first<{ id: string }>();
  if (!seller) return sellerNotFound();
  if (!isRow(seller) || seller.id !== sellerId) return internalError();
  const viewerId = await optionalViewerId(request, env);
  if (viewerId && viewerId !== sellerId &&
      await blockedBetween(db, viewerId, sellerId, country)) {
    return sellerNotFound();
  }
  const convos = rowsOf<{ id: string }>(await db.prepare(
    'SELECT c.id AS id FROM conversations c ' +
    'JOIN conversation_participants cp ON cp.conversation_id = c.id ' +
    'AND cp.user_id = ? WHERE c.country_code = ? ' +
    'ORDER BY c.last_message_at DESC, c.id DESC LIMIT 200',
  ).bind(sellerId, country).all());
  if (!convos || convos.some((c) => !isRow(c) || !cleanId(c.id))) {
    return internalError();
  }
  const convoIds = convos.map((c) => c.id);
  let samples: number[] = [];
  if (convoIds.length) {
    // json_each throughout this handler: the conversation scan caps
    // at 200, so per-id binds exceeded D1's 100-parameter cap for
    // any seller with >99 conversations (response-time 500'd).
    const participants = rowsOf<{ conversation_id: string; user_id: string }>(
      await db.prepare(
      'SELECT conversation_id, user_id FROM conversation_participants ' +
      'WHERE conversation_id IN (SELECT value FROM json_each(?))',
    ).bind(JSON.stringify(convoIds)).all());
    if (!participants || participants.some((pt) => !isRow(pt) ||
        !cleanId(pt.conversation_id) || !cleanId(pt.user_id))) {
      return internalError();
    }
    const counterpartIds = [...new Set(
      participants.map((p) => p.user_id).filter((id) => id !== sellerId),
    )];
    const excluded = new Set<string>();
    if (counterpartIds.length) {
      const bad = rowsOf<{ id: string }>(await db.prepare(
        'SELECT id FROM users WHERE id IN (SELECT value FROM json_each(?)) AND ' +
        "(status <> 'active' OR deleted_at IS NOT NULL OR country_code <> ?)",
      ).bind(JSON.stringify(counterpartIds), country).all());
      if (!bad || bad.some((r) => !isRow(r) || !cleanId(r.id))) {
        return internalError();
      }
      for (const row of bad) excluded.add(row.id);
      const blocks = rowsOf<{ blocker_id: string; blocked_id: string }>(
        await db.prepare(
        'SELECT blocker_id, blocked_id FROM blocks WHERE country_code = ? AND ' +
        '((blocker_id = ? AND blocked_id IN (SELECT value FROM json_each(?))) OR ' +
        '(blocked_id = ? AND blocker_id IN (SELECT value FROM json_each(?))))',
      ).bind(country, sellerId, JSON.stringify(counterpartIds),
        sellerId, JSON.stringify(counterpartIds))
        .all());
      if (!blocks || blocks.some((r) => !isRow(r) || !cleanId(r.blocker_id) ||
          !cleanId(r.blocked_id))) {
        return internalError();
      }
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
      // Oldest-first scan: truncation can only lose a sample, never
      // shorten one (legacy batch-2 rule). json_each keeps keptIds
      // to one bind; LIMIT 5000 is the global oldest cap.
      const messageRows = rowsOf<{
        conversation_id: string; sender_id: string; created_at: number;
      }>(await db.prepare(
        'SELECT conversation_id, sender_id, created_at FROM messages ' +
        'WHERE country_code = ? AND conversation_id IN ' +
        '(SELECT value FROM json_each(?)) ' +
        'AND deleted_for_all_at IS NULL ORDER BY created_at ASC, id ASC LIMIT 5000',
      ).bind(country, JSON.stringify(keptIds)).all());
      if (!messageRows || messageRows.some((m) => !isRow(m) ||
          !cleanId(m.conversation_id) || !cleanId(m.sender_id) ||
          !epochMs(m.created_at))) {
        return internalError();
      }
      const messages = messageRows
        .sort((a, b) => a.created_at - b.created_at)
        .slice(0, 5000);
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
  if (!dbOk(db)) return dbNotConfigured();
  const now = Date.now();
  const headers = publicCacheHeaders(country, explicit);
  // Subject must be publicly visible in its country: active, unexpired,
  // seller in good standing (backend public_listing_filter).
  const subject = await db.prepare(
    'SELECT l.id, l.category_id, l.price_minor, l.currency_code, ' +
    'l.price_type FROM listings l JOIN users u ON u.id = l.seller_id ' +
    "WHERE l.id = ? AND l.country_code = ? AND l.status = 'active' " +
    'AND l.deleted_at IS NULL ' +
    'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
    "AND u.country_code = ? AND u.status = 'active' AND u.deleted_at IS NULL",
  ).bind(listingId, country, now, country).first<{
    id: string; category_id: string; price_minor: number | null;
    currency_code: string; price_type: string;
  }>();
  if (subject !== null && subject !== undefined &&
      (!isRow(subject) || subject.id !== listingId || !cleanId(subject.category_id) ||
       !(subject.price_minor === null ||
         cleanInt(subject.price_minor, 0, 1000000000000)) ||
       typeof subject.currency_code !== 'string' ||
       !/^[A-Z]{3}$/.test(subject.currency_code) ||
       !cleanText(subject.price_type, 40))) {
    return internalError();
  }
  // Backend comparable law: a real asking price is > 1 major unit
  // (price_minor > 100); 1.00 is the symbolic on-request placeholder
  // and free/on_request/auction money never compares to the market.
  if (!subject || subject.price_minor === null || subject.price_minor <= 100 ||
      subject.price_type === 'free' || subject.price_type === 'on_request' ||
      subject.price_type === 'auction') {
    return json({ badge: null }, 200, headers);
  }
  // The market currency is the country's own (backend
  // normalize_currency); a foreign-currency subject gets no badge and
  // foreign-currency rows never enter the sample. A missing countries
  // row (partial seed) falls back to the subject currency, the old
  // behaviour, rather than failing the read.
  let marketCurrency = subject.currency_code;
  try {
    const countryRow = await db.prepare(
      'SELECT currency_code FROM countries WHERE code = ? AND is_active = 1',
    ).bind(country).first<{ currency_code: string }>();
    if (countryRow && isRow(countryRow) &&
        typeof countryRow.currency_code === 'string' &&
        /^[A-Z]{3}$/.test(countryRow.currency_code)) {
      if (subject.currency_code !== countryRow.currency_code) {
        return json({ badge: null }, 200, headers);
      }
      marketCurrency = countryRow.currency_code;
    }
  } catch { /* countries table unmigrated: subject currency stands */ }
  const comparableSql = (demo: string): string =>
    'SELECT l.price_minor FROM listings l JOIN users u ON u.id = l.seller_id ' +
    'WHERE l.country_code = ? AND l.category_id = ? ' +
    "AND l.status = 'active' AND l.deleted_at IS NULL " +
    'AND (l.expires_at IS NULL OR l.expires_at > ?) AND l.id <> ? ' +
    'AND l.price_minor IS NOT NULL AND l.price_minor > 100 ' +
    'AND l.currency_code = ? ' +
    "AND l.price_type IN ('fixed', 'negotiable') " +
    "AND u.country_code = ? AND u.status = 'active' AND u.deleted_at IS NULL" +
    `${demo} ORDER BY l.created_at DESC, l.id DESC LIMIT 200`;
  const runComparables = async (demo: string) => rowsOf<{ price_minor: number }>(
    await db.prepare(comparableSql(demo))
      .bind(country, subject.category_id, now, listingId, marketCurrency, country)
      .all());
  let results: { price_minor: number }[] | null;
  try {
    // Demo rows never move the market, when is_demo has migrated.
    results = await runComparables(' AND l.is_demo = 0');
  } catch (err) {
    // Only pre-0020 may drop the demo exclusion; a transient
    // failure must not let samples move comparables.
    if (!isMissingDemoColumn(err)) return internalError();
    results = await runComparables('');
  }
  if (!results || results.some((r) => !isRow(r) ||
      !cleanInt(r.price_minor, 1, 1000000000000))) {
    return internalError();
  }
  return json(
    priceBadge(subject.price_minor,
      results.map((r) => r.price_minor), marketCurrency),
    200, headers,
  );
}

async function aiTranscribe(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/ai/transcribe');
  if (!isActor(actor)) return actor.error;
  // Reject an oversized upload before formData() buffers/parses it.
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(declared) && declared > 26 * 1024 * 1024) {
    return errorJson(413, 'audio_too_large', 'audio_too_large');
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return errorJson(400, 'audio_required', 'audio_required');
  }
  if (form.getAll('audio').length > 1 || form.getAll('lang').length > 1) {
    return errorJson(400, 'audio_invalid', 'audio_invalid');
  }
  const audio = form.get('audio');
  if (!audio || typeof audio === 'string') {
    return errorJson(400, 'audio_required', 'audio_required');
  }
  if (audio.type && !audio.type.startsWith('audio/') &&
      audio.type !== 'application/octet-stream') {
    return errorJson(400, 'audio_invalid', 'audio_invalid');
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
  const guard = countryGuardBody(actor, body);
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
  const guard = countryGuardBody(actor, body);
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
  const guard = countryGuardBody(actor, body);
  if (guard) return guard;
  const parsed = validateSuggestCategoryInput(body);
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
  const country = actor.user.country_code;
  const categories = rowsOf<{
    id: string; parent_id: string | null; slug: string;
    name_ar: string; name_en: string | null;
  }>(await actor.db.prepare(
    'SELECT id, parent_id, slug, name_ar, name_en FROM categories ' +
    'WHERE country_code = ? AND is_active = 1 ORDER BY sort_order ASC, slug ASC',
  ).bind(country).all());
  if (!categories || categories.some((c) => !isRow(c) || !cleanId(c.id) ||
      !(c.parent_id === null || cleanId(c.parent_id)) ||
      !cleanText(c.slug, 120) || !cleanText(c.name_ar, 200) ||
      !cleanNullableText(c.name_en, 200))) {
    return internalError();
  }
  const suggestion = suggestCategory(parsed.value.title, categories, country);
  return jsonNoStore({
    ...suggestion,
    country_code: country,
    method: suggestion.category ? 'deterministic_taxonomy_match' : null,
  });
}

// --- Meta catalogs --------------------------------------------------------------
function metaParam(url: URL, name: string): string | null | 'invalid' {
  if (dupQuery(url, [name])) return 'invalid';
  const value = url.searchParams.get(name);
  if (value === null || value === '') return null;
  // Padded/control/bidi values are malformed, never trimmed/echoed
  // into a shared-cache payload.
  if (value.length > 80 || value !== value.trim() ||
      CONTROL_OR_BIDI_RE.test(value)) {
    return 'invalid';
  }
  return value;
}


// Read picker options from D1 taxonomy_options for one country.
// Universal rows ('*') plus that country's overrides only; any DB
// failure (pre-0080 table missing, unseeded) returns null so the
// caller serves the embedded fallback explicitly.
async function catalogFromDb(
  env: Env, country: string, name: string,
  brand: string | null, model: string | null, lang: string,
): Promise<Record<string, unknown> | null> {
  try {
    const db = dbForCountry(env, country);
    if (!db) return null;
    const setKeys = optionSetKeysForCatalog(name, brand, model);
    if (!setKeys.length) return null;
    const placeholders = setKeys.map(() => '?').join(', ');
    // Parent-scope in SQL, not JS (D1 read budget 2027-01-01): the
    // payload builder keeps only this parent_value for cars/phones
    // cascades, so reading the whole set first burned 1,021-11,355
    // rows per picker click (and LIMIT 5000 truncated phone
    // variants). Generic catalogs are not parent-scoped (null).
    const parent = catalogParentValue(name, brand, model);
    const { results } = await db.prepare(
      'SELECT country_code, set_key, subcategory_key, parent_value, ' +
      'value_key, label_ar, label_en, labels_json, sort_order, ' +
      'is_active FROM taxonomy_options ' +
      `WHERE country_code IN (?, '*') AND set_key IN (${placeholders}) ` +
      (parent === null ? '' : 'AND parent_value = ? ') +
      'ORDER BY sort_order ASC, value_key ASC LIMIT 5000',
    ).bind(country, ...setKeys, ...(parent === null ? [] : [parent]))
      .all<Record<string, unknown>>();
    const rowsBySet: Record<string, Record<string, unknown>[]> = {};
    for (const row of Array.isArray(results) ? results : []) {
      const setKey = typeof row.set_key === 'string' ? row.set_key : '';
      if (!setKeys.includes(setKey)) continue;
      if (!rowsBySet[setKey]) rowsBySet[setKey] = [];
      rowsBySet[setKey].push(row);
    }
    return catalogPayloadFromRows(name, rowsBySet, {
      lang, brand, model, country,
    });
  } catch {
    return null;
  }
}

async function metaCatalog(
  request: Request, env: Env, url: URL, name: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  if (dupQuery(url, ['lang'])) {
    return errorJson(400, 'lang_invalid', 'lang_invalid');
  }
  const lang = url.searchParams.get('lang') ?? 'ar';
  if (!['ar', 'en', 'ur', 'hi', 'bn', 'fr'].includes(lang)) {
    return errorJson(400, 'lang_invalid', 'lang_invalid');
  }
  const brand = metaParam(url, 'brand');
  const model = metaParam(url, 'model');
  if (brand === 'invalid' || model === 'invalid') {
    return errorJson(400, 'param_too_long', 'param_too_long');
  }
  // DB first (migration 0080 taxonomy_options, country-isolated);
  // the embedded catalog is the explicit fallback on a pre-0080 D1
  // or an unseeded set, and the payload says which source served it.
  const dbPayload = await catalogFromDb(
    env, resolved.country, name, brand, model, lang);
  const payload = dbPayload ?? (() => {
    const embedded = catalogPayload(name, {
      lang, brand, model, country: resolved.country,
    });
    return embedded ? { ...embedded, source: 'fallback' } : null;
  })();
  if (!payload) return errorJson(404, 'catalog_not_found', 'catalog_not_found');
  return json(
    { ...payload, country_code: resolved.country },
    200,
    resolved.explicit
      ? { 'cache-control': 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400, stale-if-error=86400', 'x-country-code': resolved.country }
      : { 'cache-control': 'private, max-age=300', 'x-country-code': resolved.country },
  );
}

async function metaBrandModel(
  request: Request, env: Env, url: URL, kind: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const brand = metaParam(url, 'brand');
  if (brand === 'invalid') return errorJson(400, 'param_too_long', 'param_too_long');
  if (!brand) return errorJson(400, 'brand_required', 'brand_required');
  const headers = resolved.explicit
    ? { 'cache-control': 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400, stale-if-error=86400', 'x-country-code': resolved.country }
    : { 'cache-control': 'private, max-age=300', 'x-country-code': resolved.country };
  const langRaw = url.searchParams.get('lang') ?? 'ar';
  const lang = ['ar', 'en', 'ur', 'hi', 'bn', 'fr'].includes(langRaw)
    ? langRaw : 'ar';
  if (kind === 'car-models' || kind === 'phone-models') {
    const name = kind === 'car-models' ? 'cars' : 'phones';
    const dbPayload = await catalogFromDb(
      env, resolved.country, name, brand, null, lang);
    const entries = dbPayload && Array.isArray(dbPayload.entries)
      ? dbPayload.entries as Array<Record<string, unknown>> : null;
    const models = entries
      ? entries.map((e) => String(e.key))
      : (name === 'cars' ? carModels(brand) : phoneModels(brand));
    return json({
      brand, models, country_code: resolved.country,
      source: entries ? 'db' : 'fallback',
    }, 200, headers);
  }
  const model = metaParam(url, 'model');
  if (model === 'invalid') return errorJson(400, 'param_too_long', 'param_too_long');
  if (!model) return errorJson(400, 'model_required', 'model_required');
  if (kind === 'car-trims') {
    const dbPayload = await catalogFromDb(
      env, resolved.country, 'cars', brand, model, lang);
    const entries = dbPayload && Array.isArray(dbPayload.entries)
      ? dbPayload.entries as Array<Record<string, unknown>> : null;
    return json(
      { brand, model,
        trims: entries ? entries.map((e) => String(e.key))
          : carTrims(brand, model),
        country_code: resolved.country,
        source: entries ? 'db' : 'fallback' },
      200, headers,
    );
  }
  const dbVariants = await catalogFromDb(
    env, resolved.country, 'phones', brand, model, lang);
  if (dbVariants) {
    return json(
      { brand, model, storage: dbVariants.storage,
        color: dbVariants.color, country_code: resolved.country,
        source: 'db' },
      200, headers,
    );
  }
  return json(
    { brand, model, ...phoneVariants(brand, model),
      country_code: resolved.country, source: 'fallback' },
    200, headers,
  );
}

async function metaLifecycle(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  // Admin lifecycle control (masked numbers / lifetimes) for this
  // country; previously the panel saved it and this endpoint served
  // hardcoded defaults forever. No DB binding -> honest defaults.
  const db = dbForCountry(env, resolved.country);
  const stored = db
    ? await readSiteControl(db, resolved.country, 'lifecycle') : null;
  return json(stored ? lifecycleView(stored, resolved.country)
    : lifecycleBody(resolved.country), 200, {
    'cache-control': resolved.explicit ? 'public, max-age=60, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600' : 'private, max-age=60',
    'x-country-code': resolved.country,
  });
}

function metaLegacyMap(request: Request, env: Env, url: URL): Response {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  return json(legacyMapPayload(), 200, {
    // Body is country-independent but x-country-code is not: public
    // only when the country is explicit in the URL (cache-key law).
    'cache-control': resolved.explicit
      ? 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400, stale-if-error=86400'
      : 'private, max-age=300',
    'x-country-code': resolved.country,
  });
}

// --- Locations ------------------------------------------------------------------
const LOCATION_COLUMNS =
  'id, country_code, parent_id, level, slug, name_ar, name_en, lat, lng, ' +
  'sort_order, is_active';

const LOCATION_LEVELS = ['country', 'adm0', 'adm1', 'adm2', 'adm3', 'adm4',
  'adm5', 'region', 'city', 'district', 'village', 'area'];
function validLocationRow(r: unknown): boolean {
  if (!isRow(r)) return false;
  return cleanId(r.id) && typeof r.country_code === 'string' &&
    (r.parent_id === null || cleanId(r.parent_id)) &&
    typeof r.level === 'string' && LOCATION_LEVELS.includes(r.level) &&
    cleanText(r.slug, 120) && cleanText(r.name_ar, 200) &&
    cleanNullableText(r.name_en, 200) &&
    (r.lat === null || cleanNum(r.lat, -90, 90)) &&
    (r.lng === null || cleanNum(r.lng, -180, 180)) &&
    cleanInt(r.sort_order, -1000000, 1000000) &&
    (r.is_active === 0 || r.is_active === 1);
}

async function loadLocationPath(
  db: D1Database, country: string, locId: string,
): Promise<LocationRow[] | null> {
  // Walk parents by primary key (D1 read budget 2027-01-01): the
  // old shape read every location row of the country (10,892 rows
  // across 7 countries) to build one breadcrumb. Depth is a
  // handful of levels; the cap + seen set keep a corrupt cycle
  // fail-closed, and a missing/foreign/inactive ancestor still
  // means no partial breadcrumb. Only chain rows are validated
  // now -- one malformed row elsewhere in the country no longer
  // 500s every location page.
  const path: LocationRow[] = [];
  const seen = new Set<string>();
  let currentId: string | null = locId;
  while (currentId) {
    if (seen.has(currentId) || path.length >= 32) return null;
    seen.add(currentId);
    const row: LocationRow | null = await db.prepare(
      `SELECT ${LOCATION_COLUMNS} FROM locations ` +
      'WHERE id = ? AND country_code = ?',
    ).bind(currentId, country).first<LocationRow>();
    if (!row) return null; // missing/foreign/broken chain
    if (!validLocationRow(row)) {
      throw new Error('location_row_malformed');
    }
    if (row.id !== currentId || row.country_code !== country ||
        row.is_active !== 1) return null;
    path.unshift(row);
    currentId = row.parent_id;
  }
  return path.length ? path : null;
}

// Locate scans the country location set for the nearest node; with
// no geo index that is a full-country rows-read per GPS fix. Cache
// the validated slim rows per country in-isolate for one hour
// (bounded total rows); admin location edits surface within the
// hour, and the picker answer is a prefill, never an authority.
const locateRowsCache = new Map<string,
  { storedAt: number; rows: LocationRow[] }>();
const LOCATE_CACHE_TTL_MS = 3600_000;
const LOCATE_CACHE_MAX_ROWS = 60000;
async function loadLocateRows(
  db: D1Database, country: string,
): Promise<LocationRow[] | null> {
  const hit = locateRowsCache.get(country);
  if (hit && Date.now() - hit.storedAt <= LOCATE_CACHE_TTL_MS) {
    return hit.rows;
  }
  const results = rowsOf<LocationRow>(await db.prepare(
    `SELECT ${LOCATION_COLUMNS} FROM locations WHERE country_code = ? ` +
    'AND is_active = 1 AND lat IS NOT NULL AND lng IS NOT NULL ' +
    'AND NOT (lat = 0 AND lng = 0) LIMIT 20000',
  ).bind(country).all());
  if (!results || results.some((r) => !validLocationRow(r) ||
      r.lat === null || r.lng === null)) {
    return null;
  }
  const rows = filterCountryRows(results, country) as LocationRow[];
  locateRowsCache.delete(country);
  locateRowsCache.set(country, { storedAt: Date.now(), rows });
  let total = 0;
  for (const e of locateRowsCache.values()) total += e.rows.length;
  while (total > LOCATE_CACHE_MAX_ROWS && locateRowsCache.size > 1) {
    const oldest = locateRowsCache.keys().next().value as string;
    total -= locateRowsCache.get(oldest)?.rows.length ?? 0;
    locateRowsCache.delete(oldest);
  }
  return rows;
}

function locationLang(url: URL): string | null {
  if (dupQuery(url, ['lang'])) return null;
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
  if (!dbOk(db)) return dbNotConfigured();
  const path = await loadLocationPath(db, resolved.country, locId);
  if (!path) return locationNotFound();
  const node = path[path.length - 1]!;
  return json(
    locationView(node, path.map((r) => r.id), lang),
    200, publicCacheHeaders(resolved.country, resolved.explicit, 'taxonomy'),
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
  if (!dbOk(db)) return dbNotConfigured();
  const path = await loadLocationPath(db, resolved.country, locId);
  if (!path) return locationNotFound();
  return json(
    path.map((row, i) => locationView(row, path.slice(0, i + 1).map((r) => r.id), lang)),
    200, publicCacheHeaders(resolved.country, resolved.explicit, 'taxonomy'),
  );
}

async function locationLocate(request: Request, env: Env, url: URL): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const parsed = parseLocateParams(url.searchParams);
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
  const db = dbForCountry(env, resolved.country);
  if (!dbOk(db)) return dbNotConfigured();
  const { lat, lng, lang } = parsed.value;
  const results = await loadLocateRows(db, resolved.country);
  if (!results) return internalError();
  let nearest: LocationRow | null = null;
  let nearestKm = Infinity;
  for (const row of results) {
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
  // Same body as /api/geo/detect-country (detected/raw_country/reason)
  // so clients need exactly one detect contract; ip:null kept for
  // legacy readers of this route.
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  const raw = typeof cf?.country === 'string' ? cf.country : undefined;
  return json(
    { ...geoDetectBody(raw), ip: null },
    200, { 'cache-control': 'private, no-store' },
  );
}

// --- Search empty / multi-location / log ---------------------------------------
async function searchEmpty(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/search/empty');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countryGuardBody(actor, body);
  if (guard) return guard;
  const parsed = validateEmptySearch(body);
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
  const country = actor.user.country_code;
  const norm = normalizeArabic(parsed.value.term).trim();
  let recorded = false;
  if (parsed.value.resultCount === 0 && norm.length >= 2 && norm.length <= 60 &&
      !looksLikePii(parsed.value.term)) {
    const now = Date.now();
    const written = await actor.db.prepare(
      'INSERT INTO dialect_candidates (term, country_code, empty_searches, status, created_at, updated_at) ' +
      "VALUES (?, ?, 1, 'pending_review', ?, ?) " +
      'ON CONFLICT(country_code, term) DO UPDATE SET ' +
      'empty_searches = empty_searches + 1, updated_at = excluded.updated_at',
    ).bind(norm, country, now, now).run();
    if (metaChanges(written) !== 1) return internalError();
    recorded = true;
    // Seller-demand signal (migration 0032): store the zero-result
    // event for the hourly aggregate sweep. Searcher identity is a
    // salted hash only; the >=5 distinct-searcher privacy threshold
    // is enforced in demand-signal.mjs, so a lone searcher can never
    // surface to a seller. Category must be a real category slug in
    // the searcher's own country. Best-effort: a partial deploy
    // without 0032 must not break the dialect-review recording.
    if (parsed.value.category) {
      try {
        const cat = await actor.db.prepare(
          'SELECT slug FROM categories WHERE country_code = ? ' +
          'AND slug = ? AND is_active = 1 LIMIT 1',
        ).bind(country, parsed.value.category).first<{ slug: string }>();
        const salt = (typeof env.DEMAND_SIGNAL_SALT === 'string' &&
          env.DEMAND_SIGNAL_SALT) ||
          (typeof env.SESSION_SIGNING_KEY === 'string' &&
            env.SESSION_SIGNING_KEY) || '';
        if (cat && cat.slug === parsed.value.category && salt) {
          const digest = await crypto.subtle.digest(
            'SHA-256',
            new TextEncoder().encode(`${salt}:${actor.user.id}`));
          const searcherHash = [...new Uint8Array(digest)]
            .map((b) => b.toString(16).padStart(2, '0')).join('')
            .slice(0, 32);
          await actor.db.prepare(
            'INSERT INTO demand_events (id, country_code, category, ' +
            'city, term, searcher_hash, created_at) ' +
            'VALUES (?, ?, ?, ?, ?, ?, ?)',
          ).bind(crypto.randomUUID(), country, cat.slug,
            parsed.value.city, parsed.value.term.slice(0, 60),
            searcherHash, now).run();
        }
      } catch { /* demand store is best-effort, never a 500 */ }
    }
  }
  const suggestions = new Set(dialectSuggestions(parsed.value.term, country));
  const results = rowsOf<{ expansion_norm: string }>(await actor.db.prepare(
    'SELECT expansion_norm FROM search_synonyms WHERE country_code = ? AND term_norm = ? LIMIT 20',
  ).bind(country, norm).all());
  if (!results || results.some((r) => !isRow(r) ||
      !cleanText(r.expansion_norm, 120))) {
    return internalError();
  }
  for (const row of results) {
    if (row.expansion_norm !== norm) suggestions.add(row.expansion_norm);
  }
  return jsonNoStore({
    recorded_for_review: recorded,
    suggestions: [...suggestions].sort(),
    country_code: country,
  });
}

// Blocked/hidden exclusion as SQL predicates, never id bind lists:
// the old shape loaded up to 1000 blocked + 1000 hidden ids and
// bound them into NOT IN (...), which throws past D1's 100-bind cap
// (a viewer who hid/blocked ~95+ rows broke multi-location search
// and reels outright) and silently stopped excluding past 1000.
function viewerExclusionSql(
  country: string, viewerId: string | null,
): { sql: string; binds: unknown[] } {
  if (!viewerId) return { sql: '', binds: [] };
  return {
    sql: 'AND NOT EXISTS (SELECT 1 FROM blocks b ' +
      'WHERE b.country_code = ? AND ((b.blocker_id = ? ' +
      'AND b.blocked_id = l.seller_id) OR (b.blocked_id = ? ' +
      'AND b.blocker_id = l.seller_id))) ' +
      'AND NOT EXISTS (SELECT 1 FROM hidden_listings h ' +
      'WHERE h.user_id = ? AND h.listing_id = l.id ' +
      'AND h.country_code = ?) ',
    binds: [country, viewerId, viewerId, viewerId, country],
  };
}

async function searchMultiLocation(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  if (dupQuery(url, ['locations', 'limit', 'q', 'category'])) {
    return errorJson(400, 'param_duplicate', 'param_duplicate');
  }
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
  if (q !== null && CONTROL_OR_BIDI_RE.test(q)) {
    return errorJson(400, 'q_invalid', 'q_invalid');
  }
  const db = dbForCountry(env, country);
  if (!dbOk(db)) return dbNotConfigured();

  // Resolve every place inside the one country (id/slug/name), then
  // expand to descendants so a city search includes its districts.
  // An unknown/foreign place is a 400, never a silent widening.
  // Point queries only (D1 budget): candidates by id/slug/name via
  // json_each IN lists (indexes in migration 0083), never the whole
  // country set. Arabic name matching is normalized in JS, so the
  // candidate list carries every spelling variant of the normalized
  // place (alef/hamza, yaa/maksura, haa/ta-marbuta, waw/hamza);
  // a place too ambiguous to expand falls back to a LIKE pattern
  // with wildcards at the ambiguous positions, still JS-verified.
  const exactKeys = new Set<string>();
  const nameVariants = new Set<string>();
  const likePatterns: string[] = [];
  const VARIANT_CHARS: Record<string, string[]> = {
    '\u0627': ['\u0627', '\u0623', '\u0625', '\u0622'],
    '\u064a': ['\u064a', '\u0649', '\u0626'],
    '\u0647': ['\u0647', '\u0629'],
    '\u0648': ['\u0648', '\u0624'],
  };
  for (const place of parsed.places) {
    const norm = normalizeArabic(place).trim();
    exactKeys.add(place);
    exactKeys.add(norm);
    exactKeys.add(place.toLowerCase());
    nameVariants.add(place);
    nameVariants.add(norm);
    let variants = [''];
    let overflow = false;
    for (const ch of norm) {
      const options = VARIANT_CHARS[ch] ?? [ch];
      if (variants.length * options.length > 512) {
        overflow = true;
        break;
      }
      variants = variants.flatMap((v) => options.map((o) => v + o));
    }
    if (overflow) {
      likePatterns.push([...norm].map((ch) =>
        VARIANT_CHARS[ch] ? '_'
          : ch.replace(/[\\%_]/g, '\\$&')).join(''));
    } else {
      for (const v of variants) nameVariants.add(v);
    }
  }
  const likeSql = likePatterns.length
    ? ` OR (${likePatterns.map(() => "name_ar LIKE ? ESCAPE '\\'")
      .join(' OR ')})`
    : '';
  const locations = rowsOf<{
    id: string; parent_id: string | null; slug: string;
    name_ar: string; name_en: string | null;
  }>(await db.prepare(
    'SELECT id, parent_id, slug, name_ar, name_en FROM locations ' +
    'WHERE country_code = ? AND is_active = 1 AND (' +
    'id IN (SELECT value FROM json_each(?)) ' +
    'OR slug IN (SELECT value FROM json_each(?)) ' +
    'OR name_ar IN (SELECT value FROM json_each(?)) ' +
    'OR lower(name_en) IN (SELECT value FROM json_each(?))' +
    likeSql + ') LIMIT 5000',
  ).bind(country, JSON.stringify([...exactKeys]),
    JSON.stringify([...exactKeys]), JSON.stringify([...nameVariants]),
    JSON.stringify([...exactKeys].map((k) => k.toLowerCase())),
    ...likePatterns).all());
  if (!locations || locations.some((l) => !isRow(l) || !cleanId(l.id) ||
      !(l.parent_id === null || cleanId(l.parent_id)) ||
      !cleanText(l.slug, 120) || !cleanText(l.name_ar, 200) ||
      !cleanNullableText(l.name_en, 200))) {
    return internalError();
  }
  // Deterministic priority id > slug > normalized name > English
  // name (the old full-load map was last-row-wins in unspecified
  // order for collisions); duplicate keys keep the smallest id.
  const sorted = [...locations].sort((a, b) =>
    String(a.id).localeCompare(String(b.id)));
  const byId = new Map<string, string>();
  const bySlug = new Map<string, string>();
  const byNormName = new Map<string, string>();
  const byNameEn = new Map<string, string>();
  for (const loc of sorted) {
    if (!byId.has(loc.id)) byId.set(loc.id, loc.id);
    if (!bySlug.has(loc.slug)) bySlug.set(loc.slug, loc.id);
    const normName = normalizeArabic(loc.name_ar).trim();
    if (!byNormName.has(normName)) byNormName.set(normName, loc.id);
    if (loc.name_en && !byNameEn.has(loc.name_en.toLowerCase())) {
      byNameEn.set(loc.name_en.toLowerCase(), loc.id);
    }
  }
  const lookup = (key: string): string | undefined =>
    byId.get(key) ?? bySlug.get(key) ?? byNormName.get(key)
    ?? byNameEn.get(key);
  const rootIds: string[] = [];
  for (const place of parsed.places) {
    const id = lookup(place) ??
      lookup(normalizeArabic(place).trim()) ??
      lookup(place.toLowerCase());
    if (!id) {
      return errorJson(400, 'location_not_in_country', 'location_not_in_country', {
        location: place,
      });
    }
    if (!rootIds.includes(id)) rootIds.push(id);
  }

  let categoryId: string | null = null;
  const category = url.searchParams.get('category');
  if (category !== null && category.trim() !== '') {
    if (category.length > 80 || category !== category.trim() ||
        CONTROL_OR_BIDI_RE.test(category)) {
      return errorJson(400, 'category_invalid', 'category_invalid');
    }
    const row = await db.prepare(
      'SELECT id FROM categories WHERE country_code = ? AND is_active = 1 ' +
      'AND (slug = ? OR id = ?)',
    ).bind(country, category.toLowerCase(), category)
      .first<{ id: string }>();
    if (!row) {
      return errorJson(400, 'category_not_in_country', 'category_not_in_country');
    }
    if (!isRow(row) || !cleanId(row.id)) return internalError();
    categoryId = row.id;
  }

  const viewerId = await optionalViewerId(request, env);
  const exclusions = viewerExclusionSql(country, viewerId);
  // Descendants resolve in SQL from the <=10 root places: binding
  // every descendant id (the old shape, sliced at 5000) threw past
  // D1's 100-bind cap for any region with ~95+ districts and
  // silently truncated larger ones. Matching city/region/district
  // also fixes district places, which city_id alone never matched.
  const rootMarks = rootIds.map(() => '?').join(', ');
  const binds: unknown[] = [country, ...rootIds, country, country, Date.now()];
  // UNION (not UNION ALL): a corrupt parent cycle terminates
  // instead of recursing until D1 kills the statement.
  let sql = 'WITH RECURSIVE loctree(id) AS (' +
    'SELECT id FROM locations WHERE country_code = ? ' +
    `AND is_active = 1 AND id IN (${rootMarks}) ` +
    'UNION SELECT c.id FROM locations c ' +
    'JOIN loctree ON c.parent_id = loctree.id ' +
    'WHERE c.country_code = ? AND c.is_active = 1) ' +
    `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id `;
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
  sql += `WHERE ${PUBLIC_PREDICATE} AND (l.city_id IN (SELECT id FROM loctree) ` +
    'OR l.region_id IN (SELECT id FROM loctree) ' +
    'OR l.district_id IN (SELECT id FROM loctree)) ';
  if (fts) {
    sql += 'AND listings_fts.country_code = ? AND listings_fts MATCH ? ';
    binds.push(country, fts);
  }
  if (categoryId) {
    // Parent category includes descendants (S14 category tree).
    sql += 'AND l.category_id IN (WITH RECURSIVE tree(id) AS ' +
      '(SELECT ? UNION SELECT c.id FROM categories c ' +
      'JOIN tree ON c.parent_id = tree.id WHERE c.country_code = ?) ' +
      'SELECT id FROM tree) ';
    binds.push(categoryId, country);
  }
  sql += exclusions.sql;
  binds.push(...exclusions.binds);
  // Relevance before earned featuring (S14): with q, BM25 ranks
  // first and a live earned upgrade (transparent badge) only breaks
  // relevance ties. Without q the earned upgrade still leads browse.
  const boostOrder =
    '(CASE WHEN l.boost_kind IS NOT NULL AND l.boosted_until > ? ' +
    'THEN MAX(COALESCE(l.boost_strength, 0), 1) ELSE 0 END) DESC, ';
  sql += fts
    ? `ORDER BY bm25(listings_fts, 0, 0, 10.0, 1.0, 3.0), ${boostOrder}l.sort_at DESC, l.id DESC LIMIT ?`
    : `ORDER BY ${boostOrder}l.sort_at DESC, l.id DESC LIMIT ?`;
  binds.push(Date.now(), limit);
  const results = rowsOf<ListingDbRow & { country_code: string }>(
    await db.prepare(sql).bind(...binds).all());
  if (!results || results.some((r) => !validListingRow(r, country))) {
    return internalError();
  }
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
  const explicitValues: unknown[] = [body.country, body.country_code, body.cc,
    ...['country', 'country_code', 'cc']
      .flatMap((name) => url.searchParams.getAll(name))];
  let explicit: string | null = null;
  for (const raw of explicitValues) {
    if (raw === undefined || raw === '') continue;
    if (typeof raw !== 'string' || !/^[A-Za-z]{2}$/.test(raw)) {
      return errorJson(400, 'country_unsupported', 'country_unsupported', {
        country: typeof raw === 'string' && raw.length <= 8 ? raw : null,
      });
    }
    const code = raw.toUpperCase();
    if (explicit !== null && explicit !== code) {
      return errorJson(400, 'country_conflict', 'country_conflict', {
        countries: [explicit, code],
      });
    }
    explicit = code;
  }
  if (explicit !== null && !isSupportedCountry(explicit)) {
    return errorJson(400, 'country_unsupported', 'country_unsupported', {
      country: explicit,
    });
  }
  // One auth pass: requireActor already verifies the session row
  // (the old shape authenticated twice -- session row read twice
  // plus the user row -- on every search log). No Authorization
  // header = guest with zero D1 auth reads; an invalid/banned
  // session still degrades to a guest log, exactly as before.
  let actor: Actor | null = null;
  if (request.headers.get('authorization')) {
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
  if (!dbOk(db)) return dbNotConfigured();
  const { query, results } = parsed.value;
  const qNorm = normalizeArabic(query).trim().slice(0, 100);
  const now = Date.now();

  if (qNorm.length >= 2 && !looksLikePii(query)) {
    const identity = actor
      ? `u:${actor.user.id}${results !== null ? ':r' : ''}`
      : `a:${(request.headers.get('cf-connecting-ip') ?? '').slice(0, 64)}|${(request.headers.get('user-agent') ?? '').slice(0, 512)}${results !== null ? ':r' : ''}`;
    const identityHash = await sha256Hex(identity);
    const day = new Date(now).toISOString().slice(0, 10);
    const vote = await db.prepare(
      'INSERT OR IGNORE INTO search_term_votes ' +
      '(identity_hash, country_code, q_norm, day, created_at) VALUES (?, ?, ?, ?, ?)',
    ).bind(identityHash, country, qNorm, day, now).run();
    const voteChanges = metaChanges(vote);
    if (voteChanges === null || voteChanges > 1) return internalError();
    if (voteChanges > 0) {
      if (results === null) {
        const counted = await db.prepare(
          'INSERT INTO search_terms (country_code, q_norm, q, count, last_seen_at) ' +
          'VALUES (?, ?, ?, 1, ?) ON CONFLICT(country_code, q_norm) DO UPDATE SET ' +
          'count = count + 1, q = excluded.q, last_seen_at = excluded.last_seen_at',
        ).bind(country, qNorm, query, now).run();
        if (metaChanges(counted) !== 1) return internalError();
      } else {
        const column = results <= 0 ? 'zero_count' : 'hit_count';
        const counted = await db.prepare(
          `INSERT INTO search_terms (country_code, q_norm, q, ${column}, last_results, last_seen_at) ` +
          'VALUES (?, ?, ?, 1, ?, ?) ON CONFLICT(country_code, q_norm) DO UPDATE SET ' +
          `${column} = ${column} + 1, q = excluded.q, ` +
          'last_results = excluded.last_results, last_seen_at = excluded.last_seen_at',
        ).bind(country, qNorm, query, results, now).run();
        if (metaChanges(counted) !== 1) return internalError();
      }
      // Trending source compatibility (engagement slice reads this).
      const actorHash = await sha256Hex(`search:${identity}`);
      const eventWritten = await db.prepare(
        'INSERT OR IGNORE INTO search_events ' +
        '(id, country_code, q_norm, actor_hash, bucket_hour, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?)',
      ).bind(
        crypto.randomUUID(), country, qNorm, actorHash,
        Math.floor(now / 3600000), now,
      ).run();
      const eventChanges = metaChanges(eventWritten);
      if (eventChanges === null || eventChanges > 1) return internalError();
    }
  }

  if (actor) {
    // Prune only when a new term landed: the DELETE scanned the
    // user's history on every logged search (quota audit
    // 2027-01-02). One PK probe names the new-term case.
    const existingTerm: unknown = await db.prepare(
      'SELECT 1 AS x FROM search_history ' +
      'WHERE user_id = ? AND country_code = ? AND q_norm = ?',
    ).bind(actor.user.id, country, qNorm).first();
    const historyWritten = await db.prepare(
      'INSERT INTO search_history (id, user_id, country_code, q, q_norm, search_count, last_searched_at, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, 1, ?, ?) ON CONFLICT(user_id, country_code, q_norm) DO UPDATE SET ' +
      'q = excluded.q, search_count = search_count + 1, last_searched_at = excluded.last_searched_at',
    ).bind(
      crypto.randomUUID(), actor.user.id, country, query, qNorm, now, now,
    ).run();
    if (metaChanges(historyWritten) !== 1) return internalError();
    if (!(isRow(existingTerm) && existingTerm.x === 1)) {
      const pruned = await db.prepare(
        'DELETE FROM search_history WHERE user_id = ? AND country_code = ? AND id NOT IN (' +
        'SELECT id FROM search_history WHERE user_id = ? AND country_code = ? ' +
        'ORDER BY last_searched_at DESC LIMIT 20)',
      ).bind(actor.user.id, country, actor.user.id, country).run();
      if (metaChanges(pruned) === null) return internalError();
    }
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
  const guard = countryGuardQuery(actor, url);
  if (guard) return guard;
  const country = actor.user.country_code;
  if (dupQuery(url, ['city'])) return errorJson(400, 'city_invalid', 'city_invalid');
  let cityId: string | null = null;
  const city = url.searchParams.get('city');
  if (city !== null && city !== '') {
    if (city.length > 120 || city !== city.trim() ||
        CONTROL_OR_BIDI_RE.test(city)) {
      return errorJson(400, 'city_invalid', 'city_invalid');
    }
    const row = await actor.db.prepare(
      'SELECT id FROM locations WHERE country_code = ? AND is_active = 1 AND ' +
      '(id = ? OR slug = ? OR name_ar = ? OR name_en = ?)',
    ).bind(country, city, city, city, city)
      .first<{ id: string }>();
    if (!row) {
      return errorJson(400, 'city_not_in_country', 'city_not_in_country');
    }
    if (!isRow(row) || !cleanId(row.id)) return internalError();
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
  const results = rowsOf<{
    id: string; seller_id: string; city_id: string; title: string;
    price_minor: number | null; currency_code: string; attrs_json: string;
    country_code: string;
  }>(await actor.db.prepare(sql).bind(...binds).all());
  if (!results || results.some((r) => !isRow(r) || !cleanId(r.id) ||
      !cleanId(r.seller_id) || !cleanId(r.city_id) ||
      !cleanText(r.title, 500) ||
      !(r.price_minor === null || cleanInt(r.price_minor, 0, 1000000000000)) ||
      typeof r.currency_code !== 'string' ||
      !/^[A-Z]{3}$/.test(r.currency_code) ||
      typeof r.attrs_json !== 'string' || r.attrs_json.length > 100000 ||
      r.country_code !== country)) {
    return internalError();
  }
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
  if (dupQuery(url, ['token'])) {
    return errorJson(404, 'car_report_not_available', 'car_report_not_available');
  }
  const token = url.searchParams.get('token') ?? '';
  const notAvailable = (): Response =>
    errorJson(404, 'car_report_not_available', 'car_report_not_available');
  if (!token || token.length > 256) return notAvailable();
  const db = dbForCountry(env, resolved.country);
  if (!dbOk(db)) return dbNotConfigured();
  const car = await db.prepare(
    'SELECT id, country_code, brand, model, trim, year, color, fuel_type, ' +
    'transmission, mileage_km, documents_json, share_enabled, ' +
    'share_token_hash, share_expires_at ' +
    'FROM user_cars WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(carId, resolved.country).first<{
    id: string; country_code: string; brand: string | null; model: string | null;
    trim: string | null; year: number | null; color: string | null;
    fuel_type: string | null; transmission: string | null;
    mileage_km: number | null; documents_json: string;
    share_enabled: number; share_token_hash: string | null;
    share_expires_at: number | null;
  }>();
  if (!car || !isRow(car) || car.id !== carId ||
      car.country_code !== resolved.country ||
      car.share_enabled !== 1 ||
      // U-099: expired (or legacy expiry-less) links are dead links.
      typeof car.share_expires_at !== 'number' ||
      !Number.isFinite(car.share_expires_at) ||
      car.share_expires_at <= Date.now() ||
      typeof car.share_token_hash !== 'string' ||
      !/^[0-9a-f]{64}$/.test(car.share_token_hash)) {
    return notAvailable();
  }
  if (!cleanNullableText(car.brand, 200) || !cleanNullableText(car.model, 200) ||
      !cleanNullableText(car.trim, 200) ||
      !(car.year === null || cleanInt(car.year, 1900, 2100)) ||
      !cleanNullableText(car.color, 100) ||
      !cleanNullableText(car.fuel_type, 100) ||
      !cleanNullableText(car.transmission, 100) ||
      !(car.mileage_km === null || cleanInt(car.mileage_km, 0, 100000000)) ||
      typeof car.documents_json !== 'string' ||
      car.documents_json.length > 100000) {
    return internalError();
  }
  const tokenHash = await sha256Hex(token);
  // Constant-time compare over equal-length hex digests.
  let diff = tokenHash.length ^ car.share_token_hash.length;
  for (let i = 0; i < Math.max(tokenHash.length, car.share_token_hash.length); i++) {
    diff |= (tokenHash.charCodeAt(i) || 0) ^ (car.share_token_hash.charCodeAt(i) || 0);
  }
  if (diff !== 0) return notAvailable();
  const records = rowsOf<{
    kind: string; title: string; record_date: string;
    mileage_km: number | null; notes: string | null; severity: string | null;
  }>(await db.prepare(
    'SELECT kind, title, record_date, mileage_km, notes, severity ' +
    'FROM user_car_records ' +
    'WHERE car_id = ? AND country_code = ? ORDER BY record_date DESC, id DESC LIMIT 200',
  ).bind(carId, resolved.country).all());
  if (!records || records.some((r) => !isRow(r) || !cleanText(r.kind, 60) ||
      !cleanText(r.title, 500) || !cleanText(r.record_date, 40) ||
      !(r.mileage_km === null || cleanInt(r.mileage_km, 0, 100000000)) ||
      !cleanNullableText(r.notes, 2000) ||
      !cleanNullableText(r.severity, 60))) {
    return internalError();
  }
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
        !epochMs(cursor.created_at) || !cleanId(cursor.id)) return null;
    return { created_at: cursor.created_at, id: cursor.id };
  } catch { return null; }
}

async function shortVideos(request: Request, env: Env, url: URL): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  if (dupQuery(url, ['limit', 'cursor', 'category', 'category_id', 'city_id'])) {
    return errorJson(400, 'param_duplicate', 'param_duplicate');
  }
  const limitRaw = url.searchParams.get('limit');
  let limit = 20;
  if (limitRaw !== null && limitRaw.trim() !== '') {
    if (!/^\d{1,10}$/.test(limitRaw.trim())) {
      return errorJson(400, 'limit_invalid', 'limit_invalid');
    }
    limit = Math.max(1, Math.min(Number(limitRaw), 20));
  }
  const cursorRaw = url.searchParams.get('cursor');
  const cursor = cursorRaw ? decodeFeedCursor(cursorRaw, country) : null;
  if (cursorRaw && !cursor) return errorJson(400, 'cursor_invalid', 'cursor_invalid');
  const db = dbForCountry(env, country);
  if (!dbOk(db)) return dbNotConfigured();
  // Filters: category_id (canonical; parent includes descendants),
  // category (legacy slug/id, resolved honestly), city_id.
  let categoryId: string | null = null;
  const categoryIdRaw = url.searchParams.get('category_id');
  if (categoryIdRaw !== null && categoryIdRaw.trim() !== '') {
    if (!cleanId(categoryIdRaw)) {
      return errorJson(400, 'category_id_invalid', 'category_id_invalid');
    }
    categoryId = categoryIdRaw;
  }
  const category = url.searchParams.get('category');
  if (category !== null && category.trim() !== '') {
    if (category.length > 80 || category !== category.trim() ||
        CONTROL_OR_BIDI_RE.test(category)) {
      return errorJson(400, 'category_invalid', 'category_invalid');
    }
    const row = await db.prepare(
      'SELECT id FROM categories WHERE country_code = ? AND is_active = 1 AND (slug = ? OR id = ?)',
    ).bind(country, category.toLowerCase(), category)
      .first<{ id: string }>();
    if (!row) {
      return errorJson(400, 'category_not_in_country', 'category_not_in_country');
    }
    if (!isRow(row) || !cleanId(row.id)) return internalError();
    if (categoryId !== null && categoryId !== row.id) {
      return errorJson(400, 'category_conflict', 'category_conflict');
    }
    categoryId = row.id;
  }
  if (categoryId !== null && category === null) {
    const row = await db.prepare(
      'SELECT id FROM categories WHERE id = ? AND country_code = ? AND is_active = 1',
    ).bind(categoryId, country).first<{ id: string }>();
    if (!row || !isRow(row) || row.id !== categoryId) {
      return errorJson(400, 'category_not_in_country', 'category_not_in_country');
    }
  }
  let cityId: string | null = null;
  const cityIdRaw = url.searchParams.get('city_id');
  if (cityIdRaw !== null && cityIdRaw.trim() !== '') {
    if (!cleanId(cityIdRaw)) {
      return errorJson(400, 'city_id_invalid', 'city_id_invalid');
    }
    const row = await db.prepare(
      'SELECT id FROM locations WHERE id = ? AND country_code = ? AND is_active = 1',
    ).bind(cityIdRaw, country).first<{ id: string }>();
    if (!row || !isRow(row) || row.id !== cityIdRaw) {
      return errorJson(400, 'city_not_in_country', 'city_not_in_country');
    }
    cityId = cityIdRaw;
  }
  const viewerId = await optionalViewerId(request, env);
  const exclusions = viewerExclusionSql(country, viewerId);
  // Bind order follows SQL text: duration subqueries, then the
  // public predicate (country, now), then the EXISTS duration.
  const binds: unknown[] = [];
  // S19: one duration law everywhere -- MEDIA_CAPS.videoMaxDurationMs
  // (60s), the same cap upload intent and both clients enforce. A
  // declared short_video flag no longer admits longer videos, and a
  // video with unknown duration is not a reel.
  const maxDurationMs = MEDIA_CAPS.videoMaxDurationMs;
  let sql =
    `SELECT ${LISTING_COLUMNS}, l.reel_view_count, ` +
    'cat.slug AS category_slug, loc.name_ar AS city_name, ' +
    '(SELECT m.id FROM media_assets m WHERE m.listing_id = l.id ' +
    "AND m.country_code = l.country_code AND m.kind = 'video' AND m.status = 'ready' " +
    'AND m.deleted_at IS NULL AND m.duration_ms BETWEEN 1 AND ? ' +
    'ORDER BY m.sort_order ASC, m.created_at ASC LIMIT 1) AS video_media_id, ' +
    '(SELECT m.r2_key FROM media_assets m WHERE m.listing_id = l.id ' +
    "AND m.country_code = l.country_code AND m.kind = 'video' AND m.status = 'ready' " +
    'AND m.deleted_at IS NULL AND m.duration_ms BETWEEN 1 AND ? ' +
    'ORDER BY m.sort_order ASC, m.created_at ASC LIMIT 1) AS video_r2_key, ' +
    '(SELECT m.thumb_r2_key FROM media_assets m WHERE m.listing_id = l.id ' +
    "AND m.country_code = l.country_code AND m.kind = 'video' AND m.status = 'ready' " +
    'AND m.deleted_at IS NULL AND m.duration_ms BETWEEN 1 AND ? ' +
    'ORDER BY m.sort_order ASC, m.created_at ASC LIMIT 1) AS video_thumb_key, ' +
    '(SELECT m.duration_ms FROM media_assets m WHERE m.listing_id = l.id ' +
    "AND m.country_code = l.country_code AND m.kind = 'video' AND m.status = 'ready' " +
    'AND m.deleted_at IS NULL AND m.duration_ms BETWEEN 1 AND ? ' +
    'ORDER BY m.sort_order ASC, m.created_at ASC LIMIT 1) AS video_duration_ms, ' +
    '(SELECT m.r2_key FROM media_assets m WHERE m.listing_id = l.id ' +
    "AND m.country_code = l.country_code AND m.kind = 'image' AND m.status = 'ready' " +
    'AND m.deleted_at IS NULL ORDER BY m.sort_order ASC, m.created_at ASC ' +
    'LIMIT 1) AS poster_image_key ' +
    'FROM listings l JOIN users u ON u.id = l.seller_id ' +
    'LEFT JOIN categories cat ON cat.id = l.category_id ' +
    'AND cat.country_code = l.country_code ' +
    'LEFT JOIN locations loc ON loc.id = l.city_id ' +
    'AND loc.country_code = l.country_code ' +
    `WHERE ${PUBLIC_PREDICATE} AND u.status = 'active' ` +
    'AND u.deleted_at IS NULL AND EXISTS (' +
    'SELECT 1 FROM media_assets m WHERE m.listing_id = l.id ' +
    "AND m.country_code = l.country_code AND m.kind = 'video' AND m.status = 'ready' " +
    'AND m.deleted_at IS NULL AND m.duration_ms BETWEEN 1 AND ?) ';
  binds.push(maxDurationMs, maxDurationMs, maxDurationMs, maxDurationMs,
    country, Date.now(), maxDurationMs);
  if (categoryId) {
    sql += 'AND l.category_id IN (WITH RECURSIVE sub(id) AS (' +
      'SELECT id FROM categories WHERE id = ? AND country_code = ? ' +
      'UNION SELECT c.id FROM categories c JOIN sub ON c.parent_id = sub.id ' +
      'WHERE c.country_code = ?) SELECT id FROM sub) ';
    binds.push(categoryId, country, country);
  }
  if (cityId) {
    sql += 'AND (l.city_id = ? OR l.region_id = ? OR l.district_id = ?) ';
    binds.push(cityId, cityId, cityId);
  }
  sql += exclusions.sql;
  binds.push(...exclusions.binds);
  if (cursor) {
    sql += 'AND (l.created_at < ? OR (l.created_at = ? AND l.id < ?)) ';
    binds.push(cursor.created_at, cursor.created_at, cursor.id);
  }
  sql += 'ORDER BY l.created_at DESC, l.id DESC LIMIT ?';
  binds.push(limit + 1);
  const results = rowsOf<ListingDbRow & {
    country_code: string;
    reel_view_count: number;
    category_slug: string | null;
    city_name: string | null;
    video_media_id: string | null;
    video_r2_key: string | null;
    video_thumb_key: string | null;
    video_duration_ms: number | null;
    poster_image_key: string | null;
  }>(await db.prepare(sql).bind(...binds).all());
  if (!results || results.some((r) => !validListingRow(r, country) ||
      !cleanInt(r.reel_view_count, 0, 1000000000) ||
      !(r.video_media_id === null || cleanId(r.video_media_id)) ||
      !(r.video_duration_ms === null ||
        cleanInt(r.video_duration_ms, 0, maxDurationMs)))) {
    return internalError();
  }
  const rows = filterCountryRows(results, country) as typeof results;
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  // Playable contract: every served reel carries a real https video
  // URL (videos[]/video_url/video.url) and a poster when one exists
  // (device poster thumb first, else first listing image). A row
  // whose media key cannot produce a public URL is dropped, never
  // served as an unplayable reel -- that was the pre-S19 empty feed.
  const items: Record<string, unknown>[] = [];
  for (const r of page) {
    const videoUrl = typeof r.video_r2_key === 'string'
      ? mediaPublicUrl(env as unknown as Record<string, unknown>,
          r.video_r2_key, country)
      : null;
    if (!videoUrl || !r.video_media_id) continue;
    const posterUrl =
      (typeof r.video_thumb_key === 'string'
        ? mediaPublicUrl(env as unknown as Record<string, unknown>,
            r.video_thumb_key, country)
        : null) ??
      (typeof r.poster_image_key === 'string'
        ? mediaPublicUrl(env as unknown as Record<string, unknown>,
            r.poster_image_key, country)
        : null);
    const pub = publicListing(r);
    items.push({
      ...pub,
      category: cleanText(r.category_slug, 80) ? r.category_slug : null,
      city: cleanText(r.city_name, 200) ? r.city_name : null,
      videos: [videoUrl],
      video_url: videoUrl,
      poster: posterUrl,
      poster_url: posterUrl,
      images: posterUrl ? [posterUrl] : [],
      reel_view_count: r.reel_view_count,
      video: {
        media_id: r.video_media_id, url: videoUrl,
        poster_url: posterUrl, duration_ms: r.video_duration_ms,
        max_duration_ms: maxDurationMs,
        captions_url: pub.captions_url ?? null,
      },
    });
  }
  const last = page[page.length - 1];
  return json({
    items,
    total: hasMore ? null : items.length,
    next_cursor: hasMore && last
      ? encodeFeedCursor(country, last.created_at, last.id) : null,
    country_code: country,
    max_duration_ms: maxDurationMs,
    filters: { category_id: categoryId, city_id: cityId },
  }, 200, publicCacheHeaders(country, explicit));
}

// --- Reel view counting -----------------------------------------------------
// POST /api/listings/{id}/reel-view {device_id?}: counts one view per
// viewer per UTC day. Signed-in viewers key on the account; guests
// key on a client-held anonymous device id (stored locally by the
// clients, never an IP). The stored key is a salted SHA-256; the raw
// device id never lands in D1. Owner views do not count.
async function reelView(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country } = resolved;
  const body = await readBody(request, 4096);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  for (const name of ['country', 'country_code', 'cc']) {
    const v = body[name];
    if (v !== undefined && v !== null && v !== '' &&
        (typeof v !== 'string' || v.toUpperCase() !== country)) {
      return errorJson(409, 'country_switch_required',
        'country_switch_required');
    }
  }
  const deviceId = body.device_id;
  if (deviceId !== undefined && deviceId !== null &&
      (typeof deviceId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(deviceId))) {
    return errorJson(400, 'device_id_invalid', 'device_id_invalid');
  }
  const db = dbForCountry(env, country);
  if (!dbOk(db)) return dbNotConfigured();
  const viewerId = await optionalViewerId(request, env);
  if (!viewerId && !deviceId) {
    return errorJson(400, 'viewer_key_required', 'viewer_key_required');
  }
  const now = Date.now();
  const row = await db.prepare(
    'SELECT l.id, l.seller_id, l.reel_view_count FROM listings l ' +
    'JOIN users u ON u.id = l.seller_id ' +
    `WHERE l.id = ? AND ${PUBLIC_PREDICATE} AND u.status = 'active' ` +
    'AND u.deleted_at IS NULL AND EXISTS (' +
    'SELECT 1 FROM media_assets m WHERE m.listing_id = l.id ' +
    "AND m.country_code = l.country_code AND m.kind = 'video' " +
    "AND m.status = 'ready' AND m.deleted_at IS NULL " +
    'AND m.duration_ms BETWEEN 1 AND ?)',
  ).bind(listingId, country, now, MEDIA_CAPS.videoMaxDurationMs)
    .first<{ id: string; seller_id: string; reel_view_count: number }>();
  if (!row || !isRow(row) || row.id !== listingId ||
      !cleanId(row.seller_id) ||
      !cleanInt(row.reel_view_count, 0, 1000000000)) {
    return listingNotFound();
  }
  if (viewerId && viewerId === row.seller_id) {
    return jsonNoStore({
      counted: false, reason: 'owner_view',
      reel_view_count: row.reel_view_count,
    });
  }
  const salt = typeof env.SESSION_SIGNING_KEY === 'string' &&
    env.SESSION_SIGNING_KEY.length >= 16 ? env.SESSION_SIGNING_KEY : '';
  const viewerKeyHash = await sha256Hex(
    `reel-view:${country}:${salt}:` +
    (viewerId ? `user:${viewerId}` : `device:${deviceId as string}`));
  const day = new Date(now).toISOString().slice(0, 10);
  const inserted = await db.prepare(
    'INSERT OR IGNORE INTO reel_views ' +
    '(id, listing_id, media_id, country_code, viewer_id, ' +
    'viewer_key_hash, view_day, viewed_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)',
  ).bind(crypto.randomUUID(), listingId, country, viewerId,
    viewerKeyHash, day, now).run();
  const counted = metaChanges(inserted) === 1;
  let count = row.reel_view_count;
  if (counted) {
    await db.prepare(
      'UPDATE listings SET reel_view_count = reel_view_count + 1 ' +
      'WHERE id = ? AND country_code = ?',
    ).bind(listingId, country).run();
    count += 1;
  }
  return jsonNoStore({ counted, reel_view_count: count });
}

// --- Delete listing answer ------------------------------------------------------------
async function deleteListingAnswer(
  request: Request, env: Env, url: URL, questionId: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'comment', `/api/listing-questions/${questionId}/answer`,
  );
  if (!isActor(actor)) return actor.error;
  const guard = countryGuardQuery(actor, url);
  if (guard) return guard;
  const row = await actor.db.prepare(
    'SELECT q.id, q.answer, l.seller_id FROM listing_questions q ' +
    'JOIN listings l ON l.id = q.listing_id AND l.country_code = q.country_code ' +
    "WHERE q.id = ? AND q.country_code = ? AND q.status <> 'deleted'",
  ).bind(questionId, actor.user.country_code)
    .first<{ id: string; answer: string | null; seller_id: string }>();
  const isMod = actor.user.role === 'moderator' || actor.user.role === 'admin';
  if (!row || !isRow(row) || row.id !== questionId || !cleanId(row.seller_id) ||
      (row.seller_id !== actor.user.id && !isMod)) {
    return errorJson(404, 'question_not_found', 'question_not_found');
  }
  if (row.answer !== null && typeof row.answer !== 'string') {
    return internalError();
  }
  if (!row.answer || row.answer.trim() === '') {
    return errorJson(404, 'answer_not_found', 'answer_not_found');
  }
  const deleted = await actor.db.prepare(
    'UPDATE listing_questions SET answer = NULL, answered_at = NULL, updated_at = ? ' +
    'WHERE id = ? AND country_code = ?',
  ).bind(Date.now(), questionId, actor.user.country_code).run();
  if (metaChanges(deleted) !== 1) return internalError();
  return jsonNoStore({ ok: true });
}

// --- Dispatcher ------------------------------------------------------------------------
/** Returns a Response for group C routes, or null when not ours. */
export async function handleGroupCRoute(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response | null> {
  // Containment: no DB/env/row-shape failure may throw out of the
  // handler (leaking internals or breaking JSON encoding upstream).
  try {
    return await dispatchGroupCRoute(request, env, url);
  } catch (err) {
    return d1LimitOrInternal(err);
  }
}

async function dispatchGroupCRoute(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const rawMethod = request.method.toUpperCase();
  const method = rawMethod === 'HEAD' ? 'GET' : rawMethod;

  const gated = economyGate(pathname);
  if (gated) return gated;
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
    if (id === null || !cleanId(id)) return sellerNotFound();
    return sellerResponseTime(request, env, url, id);
  }
  const priceBadgeMatch = pathname.match(/^\/api\/ai\/price-badge\/([^/]+)$/);
  if (priceBadgeMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = safeDecode(priceBadgeMatch[1]!);
    if (id === null || !cleanId(id)) return json({ badge: null });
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
    if (name === null || name.length > 80 || !/^[A-Za-z0-9._:-]+$/.test(name)) {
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
    if (id === null || !cleanId(id)) return locationNotFound();
    return locationGet(request, env, url, id);
  }
  const locationPathMatch = pathname.match(/^\/api\/locations\/path\/([^/]+)$/);
  if (locationPathMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = safeDecode(locationPathMatch[1]!);
    if (id === null || !cleanId(id)) return locationNotFound();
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
    if (id === null || !cleanId(id)) {
      return errorJson(404, 'car_report_not_available', 'car_report_not_available');
    }
    return carReport(request, env, url, id);
  }
  if (pathname === '/api/listings/short-videos') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return shortVideos(request, env, url);
  }
  const reelViewMatch = pathname.match(/^\/api\/listings\/([^/]+)\/reel-view$/);
  if (reelViewMatch) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const id = safeDecode(reelViewMatch[1]!);
    if (id === null || !cleanId(id)) return listingNotFound();
    return reelView(request, env, url, id);
  }
  const answerMatch = pathname.match(/^\/api\/listing-questions\/([^/]+)\/answer$/);
  if (answerMatch && method === 'DELETE') {
    const id = safeDecode(answerMatch[1]!);
    if (id === null || !cleanId(id)) {
      return errorJson(404, 'question_not_found', 'question_not_found');
    }
    return deleteListingAnswer(request, env, url, id);
  }
  return null;
}
