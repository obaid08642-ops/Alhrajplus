// Phase 2 group B routes: listing adjuncts (30 routes).
//   POST   /api/listings/quality-score
//   POST   /api/listings/duplicate-check
//   GET    /api/listings/reconfirm-due
//   GET    /api/listings/trending
//   POST   /api/listings/{id}/shares
//   POST|DELETE /api/listings/{id}/boost, GET .../boost/quote
//   (owned by phase5-coins: earned referral coins only)
//   PUT|GET /api/listings/{id}/car-timeline
//   POST   /api/listings/{id}/confirm-availability
//   PUT|GET|DELETE /api/listings/{id}/moving-mode
//   POST|DELETE /api/listings/{id}/possession-challenge (+ /complete)
//   PUT|GET|DELETE /api/listings/{id}/price-drop-schedule (+ pause/resume)
//   GET    /api/listings/{id}/price-position
//   GET|POST|DELETE /api/listings/{id}/price-vote (+ GET /mine)
//   POST   /api/listings/{id}/reconfirm
//   POST   /api/listings/{id}/reserve-request
//   POST   /api/listings/{id}/trade-in
//   POST   /api/listings/{id}/translate
//
// Isolation contract (same as listings/jobs routes): one resolved
// country per request; public surfaces resolve explicit > cf > default
// and foreign-country listings are indistinguishable 404s; private
// surfaces use the ACCOUNT country and a differing client country is
// 409 country_switch_required, never a silent move. Every SQL statement
// carries country_code = ?. Guest calls to auth routes answer 401
// auth_required (sign-in sheet + return to action).
//
// Honest boundaries: translation without a configured
// provider is 501; OCR-required possession without an OCR provider is
// 501. Scores/aggregates come only from real inputs behind their
// honesty gates. Direct classifieds only: reserve/trade-in record
// buyer<->seller intent; no payment, escrow, shipping or guarantee.
import {
  DEMO_LISTING_CODE, isDemoListing, isMissingDemoColumn,
} from './demo-guard.ts';
import type { Env } from './env.ts';
import { resolveAiProviderForCountry } from './ai-provider.mjs';
import { json, jsonNoStore, errorJson, methodNotAllowed, notImplemented } from './http.ts';
import {
  dbNotConfigured, listingNotFound, optionalActor,
  requireActor, resolveRequestCountry, type Actor,
} from './listings-routes.ts';
import { dbForCountry, isSupportedCountry } from './logic.mjs';
import { economyGate } from './no-payments.ts';
import { maskContactInfo } from './jobs.mjs';
import { publicListing, type ListingDbRow } from './listings.mjs';
import {
  POSSESSION_BADGE_DAYS, POSSESSION_CODE_TTL_MINUTES,
  POSSESSION_DAILY_LIMIT, POSSESSION_MAX_ATTEMPTS, RECONFIRM_AFTER_DAYS,
  RECONFIRM_GRACE_DAYS, RESERVE_OPEN_CAP, TRANSLATE_LANGS,
  VOTE_MAX_PER_SELLER_DAY, VOTE_MAX_PER_USER_DAY, VOTE_VALUES,
  carFingerprint, computePricePosition, iso, majorFromMinor,
  movingLabel, newPossessionCode, odometerAnomalies,
  possessionPublicBlock, priceDropView, priceVoteAggregate, publicShare,
  qualityScore, reconfirmDue, tradeInDifference, validateCarTimelineInput,
  validateMovingInput, validatePossessionCompleteInput,
  validatePriceDropInput, validateQualityInput, validateReserveInput,
  validateShareInput, validateTradeInInput, validateTranslateInput,
  voteWeight, type CarTimelineEntry, type PriceDropRow, type ShareRow,
} from './groupb.mjs';
import { duplicateCandidates } from './seller-ops.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

// --- Malformed-input containment (2026-12-22 audit) ------------------------
// Every value crossing a trust boundary (path/query/body, actor shape,
// DB rows, meta.changes, counts, provider payloads) is validated before
// it is bound, echoed or acted on. Garbage fails closed with the same
// indistinguishable shapes as missing/foreign data; unexpected throws
// are contained as a generic 500 with no internal detail.
const MAX_BODY_BYTES = 65536;
const MAX_ID_CHARS = 128;
const MAX_TIME_MS = 4102444800000; // 2100-01-01
const BAD_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/;
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
const INVISIBLE_CHARS = /[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._~-]*$/;
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (o: Obj, k: string): boolean =>
  Object.prototype.hasOwnProperty.call(o, k);
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function cleanId(v: unknown, max = MAX_ID_CHARS): string | null {
  return typeof v === 'string' && v.length >= 1 && v.length <= max &&
    ID_RE.test(v) && !v.includes('..') ? v : null;
}
function boundedText(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.length <= max &&
    !CONTROL_CHARS.test(v) ? v : null;
}
function visibleText(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max &&
    !CONTROL_CHARS.test(v) &&
    v.replace(INVISIBLE_CHARS, '').trim().length > 0;
}
const stripInvisible = (v: string): string => v.replace(INVISIBLE_CHARS, '');
function intIn(v: unknown, min: number, max: number): number | null {
  return typeof v === 'number' && Number.isInteger(v) &&
    v >= min && v <= max ? v : null;
}
const timeOrNull = (v: unknown): number | null => intIn(v, 0, MAX_TIME_MS);
const internalError = (): Response =>
  errorJson(500, 'internal_error', 'internal_error');
/** Strict meta.changes: string/BigInt/NaN/missing is never success. */
function changesOf(result: unknown): number {
  if (isObj(result) && isObj(result.meta)) {
    const c = intIn(result.meta.changes, 0, 1000000000);
    if (c !== null) return c;
  }
  return -1;
}
/** Strict COUNT(*): garbage is null, never a bypassed cap. */
function safeCount(row: unknown): number | null {
  return isObj(row) ? intIn(row.n, 0, 1000000000000) : null;
}
function supportedCountry(v: unknown): v is string {
  if (typeof v !== 'string' || !/^[A-Z]{2}$/.test(v)) return false;
  try { return isSupportedCountry(v) === true; } catch { return false; }
}
function queryCountryValues(url: URL): string[] {
  const out: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    out.push(...url.searchParams.getAll(name));
  }
  return out;
}
function bodyCountryValues(body: Obj): unknown[] {
  const out: unknown[] = [];
  for (const name of ['country_code', 'country', 'cc']) {
    if (hasOwn(body, name)) out.push(body[name]);
  }
  return out;
}

/** Validate an actor-shaped value from the auth layer; null = garbage. */
function cleanActor(raw: unknown): Actor | null {
  if (!isObj(raw) || !isObj(raw.user)) return null;
  const uid = cleanId(raw.user.id);
  const cc = raw.user.country_code;
  const db = raw.db as { prepare?: unknown } | null;
  if (!uid || !supportedCountry(cc) || !db ||
      typeof db.prepare !== 'function') return null;
  return {
    user: { ...raw.user, id: uid, country_code: cc } as Actor['user'],
    db: db as D1Database,
  };
}
/** requireActor + shape sanity + every country alias/repeat in the URL. */
async function actorFor(
  request: Request, env: Env, action: string, path: string, url: URL,
): Promise<Actor | { error: Response }> {
  let raw: unknown;
  try {
    raw = await requireActor(request, env, action, path);
  } catch {
    return { error: internalError() };
  }
  if (isObj(raw) && hasOwn(raw, 'error')) {
    return raw.error instanceof Response
      ? { error: raw.error } : { error: internalError() };
  }
  const actor = cleanActor(raw);
  if (!actor) return { error: internalError() };
  const switchError = checkCountryValues(actor, queryCountryValues(url));
  if (switchError) return { error: switchError };
  return actor;
}
/** Optional viewer: garbage/throwing auth degrades to guest, never 500s
 *  a public surface and never binds a malformed viewer id. */
async function viewerFor(request: Request, env: Env): Promise<Actor | null> {
  try {
    if (!request.headers.get('authorization')) return null;
    return cleanActor(await optionalActor(request, env));
  } catch {
    return null;
  }
}
/** resolveRequestCountry + bounded echoes + shape sanity. */
function resolveCountrySafe(
  request: Request, url: URL, env: Env,
): { country: string; explicit: boolean } | { error: Response } {
  for (const value of queryCountryValues(url)) {
    const trimmed = value.trim();
    if (trimmed !== '' && !/^[A-Za-z]{2}$/.test(trimmed)) {
      return { error: errorJson(400, 'country_unsupported',
        'country_unsupported', { country: trimmed.toUpperCase().slice(0, 16) }) };
    }
  }
  let raw: unknown;
  try {
    raw = resolveRequestCountry(request, url, env);
  } catch {
    return { error: internalError() };
  }
  if (isObj(raw) && hasOwn(raw, 'error')) {
    return raw.error instanceof Response
      ? { error: raw.error } : { error: internalError() };
  }
  if (isObj(raw) && supportedCountry(raw.country) &&
      typeof raw.explicit === 'boolean') {
    return { country: raw.country, explicit: raw.explicit };
  }
  if (isObj(raw) && typeof raw.country === 'string') {
    return { error: errorJson(400, 'country_unsupported',
      'country_unsupported',
      { country: raw.country.trim().toUpperCase().slice(0, 16) }) };
  }
  return { error: internalError() };
}
function dbSafe(env: Env, country: string): D1Database | null {
  try {
    const db = dbForCountry(env, country) as
      { prepare?: unknown } | null | undefined;
    return db && typeof db.prepare === 'function'
      ? db as D1Database : null;
  } catch {
    return null;
  }
}
/** Byte-capped streaming body reader. Returns the object, null for an
 *  empty body, or 'invalid' (oversize in BYTES, bad JSON, non-object,
 *  dangerous top-level keys) — invalid never silently defaults. */
async function bodyOf(
  request: Request,
): Promise<Obj | null | 'invalid'> {
  try {
    const declared = request.headers.get('content-length');
    if (declared !== null) {
      if (!/^\d+$/.test(declared.trim())) return 'invalid';
      if (Number(declared) > MAX_BODY_BYTES) return 'invalid';
    }
    let text = '';
    if (request.body) {
      const reader = request.body.getReader();
      const decoder = new TextDecoder();
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BODY_BYTES) {
          await reader.cancel().catch(() => undefined);
          return 'invalid';
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } else {
      text = await request.text();
      if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
        return 'invalid';
      }
    }
    if (text.trim() === '') return null;
    const parsed: unknown = JSON.parse(text);
    if (!isObj(parsed)) return 'invalid';
    for (const key of Object.keys(parsed)) {
      if (DANGEROUS_KEYS.has(key)) return 'invalid';
    }
    return parsed;
  } catch {
    return 'invalid';
  }
}
/** Required-object body + body country aliases; Response = rejection. */
async function requiredBody(
  request: Request, actor: Actor,
): Promise<Obj | Response> {
  const body = await bodyOf(request);
  if (!body || body === 'invalid') return validationError(['body_object']);
  return checkCountryValues(actor, bodyCountryValues(body)) ?? body;
}

interface GroupBListingRow extends ListingDbRow {
  availability_confirmed_at: number | null;
  reconfirm_prompted_at: number | null;
  category_slug: string;
  category_parent_id: string | null;
}

const COLUMNS =
  'l.id, l.country_code, l.seller_id, l.category_id, l.city_id, ' +
  'l.region_id, l.district_id, l.slug, ' +
  'l.title, l.description, l.price_minor, l.currency_code, l.price_type, ' +
  'l.condition, l.status, l.attrs_json, l.lat, l.lng, l.view_count, ' +
  'l.favorite_count, l.comment_count, l.click_count, l.contact_hidden, ' +
  'l.show_phone, l.sort_at, l.published_at, l.renewed_at, l.expires_at, ' +
  'l.created_at, l.updated_at, l.deleted_at, l.version, ' +
  'l.availability_confirmed_at, l.reconfirm_prompted_at, ' +
  'l.boosted_until, l.boost_kind, l.boost_strength, ' +
  '(u.phone_e164 IS NOT NULL) AS seller_has_phone, ' +
  'c.slug AS category_slug, c.parent_id AS category_parent_id';
const FROM =
  'FROM listings l JOIN users u ON u.id = l.seller_id ' +
  'JOIN categories c ON c.id = l.category_id ' +
  'AND c.country_code = l.country_code ';

const validationError = (errors: string[]): Response =>
  errorJson(422, 'validation_error', 'validation_error', {
    errors: (Array.isArray(errors) ? errors : [])
      .filter((e) => typeof e === 'string' && e.length <= 64 &&
        !BAD_CHARS.test(e)).slice(0, 20),
  });

function countrySwitchError(actor: Actor, raw: unknown): Response | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    return errorJson(400, 'country_unsupported', 'country_unsupported',
      { country: null });
  }
  if (raw.trim() === '') return null;
  const cc = raw.trim().toUpperCase();
  if (!supportedCountry(cc)) {
    return errorJson(400, 'country_unsupported', 'country_unsupported',
      { country: (cc as string).slice(0, 16) });
  }
  if (cc !== actor.user.country_code) {
    return errorJson(409, 'country_switch_required',
      'country_switch_required',
      { country: cc, account_country: actor.user.country_code });
  }
  return null;
}
/** Every supplied country value (aliases + repeats) must agree with the
 *  account country; a differing second value is never ignored. */
function checkCountryValues(
  actor: Actor, values: unknown[],
): Response | null {
  for (const value of values) {
    const err = countrySwitchError(actor, value);
    if (err) return err;
  }
  return null;
}

/** Strict integer query param: absent -> fallback, garbage/padded/
 *  empty/duplicate-distinct -> 'invalid', out of range clamps (legacy
 *  limit behaviour). */
function intParam(
  url: URL, name: string, fallback: number, min: number, max: number,
): number | 'invalid' {
  const all = url.searchParams.getAll(name);
  if (all.length === 0) return fallback;
  if (all.some((v) => v !== all[0])) return 'invalid';
  const raw = all[0]!;
  if (!/^-?\d+$/.test(raw)) return 'invalid';
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw.startsWith('-') ? min : max;
  return Math.max(min, Math.min(max, n));
}

/** Sanitized attrs: bounded, dangerous keys stripped, never echoed raw. */
function sanitizeAttrs(v: unknown): Obj {
  if (typeof v !== 'string' || v.length > 65536) return {};
  try {
    const parsed: unknown = JSON.parse(v);
    if (!isObj(parsed)) return {};
    const out: Obj = {};
    for (const key of Object.keys(parsed).slice(0, 100)) {
      if (DANGEROUS_KEYS.has(key) || key.length > 64 ||
          BAD_CHARS.test(key)) continue;
      const value = parsed[key];
      let serialized: string | undefined;
      try { serialized = JSON.stringify(value); } catch { continue; }
      if (serialized === undefined || serialized.length > 4096) continue;
      out[key] = value;
    }
    return JSON.stringify(out).length > 16384 ? {} : out;
  } catch {
    return {};
  }
}
const flagOf = (v: unknown): number => (v === 1 || v === true ? 1 : 0);
/** A DB listing row is trusted only after identity/country/type checks.
 *  Core garbage (wrong id/country/seller, string expiry, huge title,
 *  BigInt price) makes the row indistinguishable from missing; optional
 *  garbage timestamps/counts/flags fail closed to null/0. */
function cleanListingRow(
  raw: unknown, country: string, id?: string,
): GroupBListingRow | null {
  if (!isObj(raw)) return null;
  const rid = cleanId(raw.id);
  if (!rid || (id !== undefined && rid !== id)) return null;
  if (raw.country_code !== country) return null;
  const sellerId = cleanId(raw.seller_id);
  const categoryId = cleanId(raw.category_id);
  const cityId = raw.city_id === null || raw.city_id === undefined
    ? null : cleanId(raw.city_id);
  // #366 location chain: pass region/district through the sanitizer
  // (garbage optional ids fail closed to null, never echoed raw).
  const regionId = raw.region_id === null || raw.region_id === undefined
    ? null : cleanId(raw.region_id);
  const districtId = raw.district_id === null ||
      raw.district_id === undefined
    ? null : cleanId(raw.district_id);
  if (!sellerId || !categoryId ||
      (raw.city_id !== null && raw.city_id !== undefined && !cityId)) {
    return null;
  }
  const title = boundedText(raw.title, 500);
  const description = boundedText(raw.description, 10000);
  if (!title || !visibleText(title, 500) || description === null) {
    return null;
  }
  const slug = raw.slug === null || raw.slug === undefined ? null
    : boundedText(raw.slug, 200);
  if (raw.slug !== null && raw.slug !== undefined &&
      (slug === null || BAD_CHARS.test(slug) ||
        slug.includes('/') || slug.includes('\\'))) return null;
  const priceMinor = raw.price_minor === null ||
      raw.price_minor === undefined
    ? null : intIn(raw.price_minor, 0, 100000000000000);
  if (raw.price_minor !== null && raw.price_minor !== undefined &&
      priceMinor === null) return null;
  if (typeof raw.currency_code !== 'string' ||
      !/^[A-Z]{3}$/.test(raw.currency_code)) return null;
  const priceType = boundedText(raw.price_type, 32);
  const status = boundedText(raw.status, 32);
  const categorySlug = boundedText(raw.category_slug, 80);
  if (!priceType || !ID_RE.test(priceType) || !status ||
      !ID_RE.test(status) || !categorySlug || BAD_CHARS.test(categorySlug)) {
    return null;
  }
  const parentId = raw.category_parent_id === null ||
      raw.category_parent_id === undefined
    ? null : cleanId(raw.category_parent_id);
  if (raw.category_parent_id !== null &&
      raw.category_parent_id !== undefined && !parentId) return null;
  if (raw.attrs_json !== null && raw.attrs_json !== undefined &&
      (typeof raw.attrs_json !== 'string' ||
        raw.attrs_json.length > 65536)) return null;
  const createdAt = timeOrNull(raw.created_at);
  const updatedAt = timeOrNull(raw.updated_at);
  if (createdAt === null || updatedAt === null) return null;
  for (const key of ['expires_at', 'deleted_at'] as const) {
    if (raw[key] !== null && raw[key] !== undefined &&
        timeOrNull(raw[key]) === null) return null;
  }
  const lat = typeof raw.lat === 'number' && Number.isFinite(raw.lat) &&
    raw.lat >= -90 && raw.lat <= 90 ? raw.lat : null;
  const lng = typeof raw.lng === 'number' && Number.isFinite(raw.lng) &&
    raw.lng >= -180 && raw.lng <= 180 ? raw.lng : null;
  const count = (v: unknown): number => intIn(v, 0, 1000000000000) ?? 0;
  return {
    id: rid, country_code: country, seller_id: sellerId,
    category_id: categoryId, city_id: cityId,
    region_id: regionId, district_id: districtId,
    slug, title: stripInvisible(title),
    description: stripInvisible(description),
    price_minor: priceMinor, currency_code: raw.currency_code,
    price_type: priceType,
    condition: boundedText(raw.condition, 32),
    status,
    attrs_json: JSON.stringify(sanitizeAttrs(raw.attrs_json)),
    lat, lng,
    view_count: count(raw.view_count),
    favorite_count: count(raw.favorite_count),
    comment_count: count(raw.comment_count),
    click_count: count(raw.click_count),
    contact_hidden: raw.contact_hidden === 0 || raw.contact_hidden === false
      ? 0 : 1,
    show_phone: flagOf(raw.show_phone),
    sort_at: timeOrNull(raw.sort_at),
    published_at: timeOrNull(raw.published_at),
    renewed_at: timeOrNull(raw.renewed_at),
    expires_at: timeOrNull(raw.expires_at),
    created_at: createdAt, updated_at: updatedAt,
    deleted_at: timeOrNull(raw.deleted_at),
    version: intIn(raw.version, 0, 1000000000) ?? 0,
    availability_confirmed_at: timeOrNull(raw.availability_confirmed_at),
    reconfirm_prompted_at: timeOrNull(raw.reconfirm_prompted_at),
    seller_has_phone: flagOf(raw.seller_has_phone),
    boosted_until: timeOrNull(raw.boosted_until),
    boost_kind: raw.boost_kind === 'boost' || raw.boost_kind === 'feature'
      ? raw.boost_kind : null,
    boost_strength: intIn(raw.boost_strength, 0, 10) ?? 0,
    category_slug: categorySlug, category_parent_id: parentId,
  } as GroupBListingRow;
}
function cleanListingRows(
  results: unknown, country: string,
): GroupBListingRow[] {
  if (!Array.isArray(results)) return [];
  const seen = new Set<string>();
  const out: GroupBListingRow[] = [];
  for (const raw of results.slice(0, 2000)) {
    const row = cleanListingRow(raw, country);
    if (row && !seen.has(row.id)) { seen.add(row.id); out.push(row); }
  }
  return out;
}

/** D1 .all() shape sanity: garbage becomes an empty page, not a throw. */
function allResults(out: unknown): unknown[] {
  return isObj(out) && Array.isArray(out.results) ? out.results : [];
}

async function loadListing(
  db: D1Database, country: string, id: string,
): Promise<GroupBListingRow | null> {
  const raw: unknown = await db.prepare(
    `SELECT ${COLUMNS} ${FROM}WHERE l.id = ? AND l.country_code = ?`,
  ).bind(id, country).first();
  return cleanListingRow(raw, country, id);
}
const isPublic = (row: GroupBListingRow, now: number): boolean =>
  row.status === 'active' && row.deleted_at === null &&
  (row.expires_at === null || row.expires_at > now);

/** Owner surface: foreign or non-owner listings are the same 404. */
async function loadOwnListing(
  actor: Actor, id: string,
): Promise<GroupBListingRow | null> {
  const row = await loadListing(actor.db, actor.user.country_code, id);
  return row && row.seller_id === actor.user.id ? row : null;
}
/** Same-country read surface: public listings for anyone, own listings
 *  in any state; a stranger's non-public listing stays a 404. */
async function loadReadableListing(
  actor: Actor, id: string, now: number,
): Promise<GroupBListingRow | null> {
  const row = await loadListing(actor.db, actor.user.country_code, id);
  if (!row) return null;
  return row.seller_id === actor.user.id || isPublic(row, now) ? row : null;
}
async function blockedBetween(
  db: D1Database, a: string, b: string, country: string,
): Promise<boolean> {
  const row: unknown = await db.prepare(
    'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
    '((blocker_id = ? AND blocked_id = ?) OR ' +
    '(blocker_id = ? AND blocked_id = ?))',
  ).bind(country, a, b, b, a).first();
  return row !== null && row !== undefined;
}
function attrsOf(row: GroupBListingRow): Obj {
  return sanitizeAttrs(row.attrs_json);
}
const isAuctionOrRental = (row: GroupBListingRow): boolean => {
  const attrs = attrsOf(row);
  const format = typeof attrs.listing_format === 'string'
    ? attrs.listing_format.toLowerCase() : '';
  const mode = typeof attrs.listing_mode === 'string'
    ? attrs.listing_mode.toLowerCase() : '';
  return row.price_type === 'auction' || format === 'auction' ||
    mode === 'rental';
};

// --- Quality score ---------------------------------------------------------

function fieldDefsOf(schemaJson: unknown): Obj[] {
  if (typeof schemaJson !== 'string' || schemaJson.length > 65536) {
    return [];
  }
  let rawDefs: unknown[] = [];
  try {
    const parsed: unknown = JSON.parse(schemaJson);
    if (Array.isArray(parsed)) rawDefs = parsed;
    else if (isObj(parsed) && Array.isArray(parsed.fields)) {
      rawDefs = parsed.fields;
    } else if (isObj(parsed)) {
      rawDefs = Object.entries(parsed)
        .filter(([, v]) => isObj(v))
        .map(([key, v]) => ({ key, ...(v as Obj) }));
    }
  } catch {
    return [];
  }
  const out: Obj[] = [];
  for (const raw of rawDefs.slice(0, 200)) {
    if (!isObj(raw)) continue;
    const key = boundedText(raw.key, 64);
    if (!key || BAD_CHARS.test(key) || DANGEROUS_KEYS.has(key)) continue;
    const def: Obj = { key };
    const type = boundedText(raw.type, 32);
    if (type && !BAD_CHARS.test(type)) def.type = type;
    if (raw.required === true) def.required = true;
    if (raw.prominence === 'primary') def.prominence = 'primary';
    if (Array.isArray(raw.options)) {
      def.options = raw.options.slice(0, 100).filter(isObj).map((opt) => {
        const clean: Obj = {};
        const optKey = boundedText(opt.key, 64) ??
          (typeof opt.key === 'number' && Number.isFinite(opt.key)
            ? opt.key : null);
        if (optKey !== null) clean.key = optKey;
        if (isObj(opt.labels)) {
          const labels: Obj = {};
          for (const [lang, label] of Object.entries(opt.labels).slice(0, 20)) {
            const text = boundedText(label, 128);
            if (text !== null && lang.length <= 16 && !BAD_CHARS.test(lang)) {
              labels[lang] = text;
            }
          }
          clean.labels = labels;
        }
        return clean;
      });
    }
    out.push(def);
  }
  return out;
}

async function qualityScoreRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', '/api/listings/quality-score', url);
  if ('error' in actor) return actor.error;
  const body = await requiredBody(request, actor);
  if (body instanceof Response) return body;
  const { ok, errors, value } = validateQualityInput(body);
  if (!ok) return validationError(errors);
  // Route-level malformed checks the pure validator does not make:
  // padded/control slugs are never bound, javascript:/data: images and
  // dangerous custom-field keys never score, invisible titles never pass.
  const slugOk = (v: unknown): boolean =>
    v === undefined || v === null || v === '' ||
    (typeof v === 'string' && /^[a-z0-9][a-z0-9_-]*$/.test(v));
  if (!slugOk(body.category)) return validationError(['category']);
  if (!slugOk(body.subcategory)) return validationError(['subcategory']);
  if (value.subcategory && !value.category) {
    return validationError(['subcategory']);
  }
  if (value.title && !visibleText(value.title, 120)) {
    return validationError(['title']);
  }
  if (value.description && CONTROL_CHARS.test(value.description)) {
    return validationError(['description']);
  }
  const images = Array.isArray(value.images) ? value.images : [];
  if (images.some((img) => typeof img !== 'string' ||
      BAD_CHARS.test(img) || /\s/.test(img) ||
      /^(javascript|data|vbscript|file):/i.test(img.trim()))) {
    return validationError(['images']);
  }
  const customFields = isObj(value.custom_fields) ? value.custom_fields : {};
  const walkFields = (v: unknown, depth: number): boolean => {
    if (depth > 4) return false;
    if (typeof v === 'string') return v.length <= 4000 && !CONTROL_CHARS.test(v);
    if (Array.isArray(v)) {
      return v.length <= 100 && v.every((x) => walkFields(x, depth + 1));
    }
    if (isObj(v)) {
      const keys = Object.keys(v);
      return keys.length <= 100 && keys.every((k) =>
        k.length <= 64 && !BAD_CHARS.test(k) && !DANGEROUS_KEYS.has(k) &&
        walkFields(v[k], depth + 1));
    }
    return v === null || typeof v === 'number' || typeof v === 'boolean';
  };
  if (!walkFields(customFields, 0)) {
    return validationError(['custom_fields']);
  }
  const country = actor.user.country_code;
  const category = value.category ?? '';
  const subcategory = value.subcategory ?? null;
  let fieldDefs: Obj[] = [];
  if (category) {
    const catRaw: unknown = await actor.db.prepare(
      'SELECT id, attrs_schema_json FROM categories ' +
      'WHERE country_code = ? AND slug = ? AND parent_id IS NULL',
    ).bind(country, category).first();
    const catId = isObj(catRaw) ? cleanId(catRaw.id) : null;
    if (!catId) return validationError(['category']);
    fieldDefs = fieldDefsOf(isObj(catRaw) ? catRaw.attrs_schema_json : null);
    if (subcategory) {
      const subRaw: unknown = await actor.db.prepare(
        'SELECT id, attrs_schema_json FROM categories ' +
        'WHERE country_code = ? AND slug = ? AND parent_id = ?',
      ).bind(country, subcategory, catId).first();
      if (!isObj(subRaw) || !cleanId(subRaw.id)) {
        return validationError(['subcategory']);
      }
      const subDefs = fieldDefsOf(subRaw.attrs_schema_json);
      if (subDefs.length > 0) fieldDefs = subDefs;
    }
  }
  const result = qualityScore(
    { ...value, category, subcategory }, fieldDefs);
  return jsonNoStore({
    ...result, country_code: country,
    category: category || null, subcategory,
  });
}

// --- Reconfirm due / reconfirm / confirm availability ----------------------

async function reconfirmDueRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', '/api/listings/reconfirm-due', url);
  if ('error' in actor) return actor.error;
  const limit = intParam(url, 'limit', 50, 1, 100);
  const offset = intParam(url, 'offset', 0, 0, 100000);
  if (limit === 'invalid' || offset === 'invalid') {
    return validationError(['limit_offset']);
  }
  const country = actor.user.country_code;
  const now = Date.now();
  const staleBefore = now - RECONFIRM_AFTER_DAYS * DAY_MS;
  const expiringBefore = now + 3 * DAY_MS;
  const recentBefore = now - 3 * DAY_MS;
  // Exact mirror of reconfirmDue() in SQL so total never over/undercounts.
  const duePredicate =
    "l.country_code = ? AND l.seller_id = ? AND l.status = 'active' " +
    'AND l.deleted_at IS NULL ' +
    'AND (l.expires_at IS NULL OR l.expires_at > ?) AND (' +
    'COALESCE(l.availability_confirmed_at, l.created_at) <= ? OR (' +
    'l.expires_at IS NOT NULL AND l.expires_at <= ? AND ' +
    'COALESCE(l.availability_confirmed_at, l.created_at) <= ?))';
  const binds = [country, actor.user.id, now, staleBefore,
    expiringBefore, recentBefore];
  const countRow: unknown = await actor.db.prepare(
    `SELECT COUNT(*) AS n FROM listings l WHERE ${duePredicate}`,
  ).bind(...binds).first();
  const results = allResults(await actor.db.prepare(
    `SELECT ${COLUMNS} ${FROM}WHERE ${duePredicate} ` +
    'ORDER BY COALESCE(l.availability_confirmed_at, l.created_at) ASC, ' +
    'l.id ASC LIMIT ? OFFSET ?',
  ).bind(...binds, limit, offset).all());
  const items = cleanListingRows(results, country)
    .filter((row) => row.seller_id === actor.user.id)
    .flatMap((row) => {
    const due = reconfirmDue(row, now);
    if (!due.due) return [];
    const confirmed = row.availability_confirmed_at ?? row.created_at;
    return [{
      id: row.id, title: row.title, reason: due.reason,
      due_at: iso(due.due_at),
      last_confirmed_at: iso(confirmed),
      expires_at: iso(row.expires_at),
      days_left: row.expires_at === null ? null
        : Math.max(0, Math.floor((row.expires_at - now) / DAY_MS)),
      prompted_at: iso(row.reconfirm_prompted_at),
      grace_ends_at: row.reconfirm_prompted_at === null ? null
        : iso(row.reconfirm_prompted_at + RECONFIRM_GRACE_DAYS * DAY_MS),
      price: majorFromMinor(row.price_minor, row.currency_code),
      currency_code: row.currency_code, category: row.category_slug,
    }];
  });
  const dueTotal = safeCount(countRow) ?? items.length;
  return jsonNoStore({
    items, total: dueTotal, limit, offset,
    has_more: offset + items.length < dueTotal,
    country_code: country,
    reconfirm_after_days: RECONFIRM_AFTER_DAYS,
    grace_days: RECONFIRM_GRACE_DAYS,
  });
}

async function stampConfirmed(
  actor: Actor, id: string, now: number,
): Promise<boolean> {
  const result = await actor.db.prepare(
    'UPDATE listings SET availability_confirmed_at = ?, ' +
    'reconfirm_prompted_at = NULL, updated_at = ? ' +
    "WHERE id = ? AND country_code = ? AND seller_id = ? " +
    "AND status = 'active' AND deleted_at IS NULL " +
    'AND (expires_at IS NULL OR expires_at > ?)',
  ).bind(now, now, id, actor.user.country_code, actor.user.id, now).run();
  return changesOf(result) > 0;
}

async function confirmAvailabilityRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/listings/${id}/confirm-availability`, url);
  if ('error' in actor) return actor.error;
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const now = Date.now();
  if (!isPublic(row, now)) {
    return errorJson(409, 'confirm_requires_active_listing',
      'confirm_requires_active_listing');
  }
  if (!await stampConfirmed(actor, id, now)) {
    return errorJson(409, 'confirm_requires_active_listing',
      'confirm_requires_active_listing');
  }
  return jsonNoStore({ ok: true, availability_confirmed_at: iso(now) });
}

async function reconfirmRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/listings/${id}/reconfirm`, url);
  if ('error' in actor) return actor.error;
  const rawBody = await bodyOf(request);
  if (rawBody === 'invalid') return validationError(['body_object']);
  if (rawBody) {
    const countryError = checkCountryValues(
      actor, bodyCountryValues(rawBody));
    if (countryError) return countryError;
  }
  const action = rawBody?.action;
  if (action !== 'still_available' && action !== 'sold') {
    return validationError(['action']);
  }
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const now = Date.now();
  if (action === 'sold') {
    if (row.status === 'sold') {
      return jsonNoStore({ ok: true, action: 'sold', already_sold: true });
    }
    if (row.status !== 'active' && row.status !== 'paused') {
      return errorJson(409, 'reconfirm_sold_not_allowed',
        'reconfirm_sold_not_allowed');
    }
    const result = await actor.db.prepare(
      "UPDATE listings SET status = 'sold', sold_at = ?, updated_at = ?, " +
      'reconfirm_prompted_at = NULL, boosted_until = NULL ' +
      'WHERE id = ? AND country_code = ? AND seller_id = ? AND status = ?',
    ).bind(now, now, id, actor.user.country_code, actor.user.id,
      row.status).run();
    if (changesOf(result) <= 0) {
      return errorJson(409, 'listing_state_changed', 'listing_state_changed');
    }
    try {
      const slugRow = await actor.db.prepare(
        'SELECT slug FROM listings WHERE id = ? AND country_code = ?',
      ).bind(id, actor.user.country_code).first<{ slug: string | null }>();
      const { submitListingIndexNow } = await import('./phase7-seo.ts');
      await submitListingIndexNow(env, actor.db, actor.user.country_code,
        { slug: slugRow?.slug, id });
    } catch { /* never fails the reconfirm itself */ }
    return jsonNoStore({ ok: true, action: 'sold', sold_at: iso(now) });
  }
  if (!isPublic(row, now) || !await stampConfirmed(actor, id, now)) {
    return errorJson(409, 'confirm_requires_active_listing',
      'confirm_requires_active_listing');
  }
  return jsonNoStore({
    ok: true, action: 'still_available',
    availability_confirmed_at: iso(now),
    confirmed_available_at: iso(now),
    next_due_at: iso(now + RECONFIRM_AFTER_DAYS * DAY_MS),
  });
}

// --- Trending ---------------------------------------------------------------

async function trendingRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const resolved = resolveCountrySafe(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const limit = intParam(url, 'limit', 20, 1, 20);
  const days = intParam(url, 'days', 7, 1, 90);
  if (limit === 'invalid' || days === 'invalid') {
    return validationError([limit === 'invalid' ? 'limit' : 'days']);
  }
  const db = dbSafe(env, country);
  if (!db) return dbNotConfigured();
  const now = Date.now();
  const binds: unknown[] = [country, now, now - days * DAY_MS];
  let exclusion = '';
  const viewer = await viewerFor(request, env);
  const personalised = viewer !== null &&
    viewer.user.country_code === country;
  if (personalised && viewer) {
    exclusion =
      ' AND l.seller_id NOT IN (SELECT blocked_id FROM blocks ' +
      'WHERE country_code = ? AND blocker_id = ?) ' +
      ' AND l.seller_id NOT IN (SELECT blocker_id FROM blocks ' +
      'WHERE country_code = ? AND blocked_id = ?) ' +
      ' AND l.id NOT IN (SELECT listing_id FROM hidden_listings ' +
      'WHERE country_code = ? AND user_id = ?)';
    binds.push(country, viewer.user.id, country, viewer.user.id,
      country, viewer.user.id);
  }
  const results = allResults(await db.prepare(
    `SELECT ${COLUMNS} ${FROM}` +
    "WHERE l.country_code = ? AND l.status = 'active' " +
    'AND l.deleted_at IS NULL ' +
    'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
    `AND l.created_at >= ?${exclusion} ` +
    'ORDER BY l.view_count DESC, l.created_at DESC, l.id DESC LIMIT ?',
  ).bind(...binds, limit).all());
  const items = cleanListingRows(results, country)
    .map((row) => publicListing(row));
  return json(
    { items, total: items.length, country_code: country },
    200,
    personalised
      ? { 'cache-control': 'private, no-cache', 'x-country-code': country }
      : {
          'cache-control': explicit
            ? 'public, max-age=120, s-maxage=120, stale-while-revalidate=300, stale-if-error=3600'
            : 'private, max-age=120',
          'x-country-code': country,
        },
  );
}

// --- Shares -----------------------------------------------------------------

/** A stored share is echoed only when its identity matches the dedupe
 *  key exactly; another user/country/listing row is never surfaced. */
function cleanShareRow(
  raw: unknown, actor: Actor, id: string, clientShareId: string,
): ShareRow | null {
  if (!isObj(raw)) return null;
  const shareId = cleanId(raw.id);
  const channel = boundedText(raw.channel, 40);
  const status = boundedText(raw.status, 32);
  const createdAt = timeOrNull(raw.created_at);
  if (!shareId || raw.listing_id !== id ||
      raw.country_code !== actor.user.country_code ||
      raw.sharer_id !== actor.user.id ||
      raw.client_share_id !== clientShareId ||
      !channel || !/^[a-z0-9][a-z0-9_-]{1,39}$/i.test(channel) ||
      !status || !ID_RE.test(status) || createdAt === null) return null;
  return {
    id: shareId, listing_id: id, country_code: actor.user.country_code,
    sharer_id: actor.user.id, channel, client_share_id: clientShareId,
    status, created_at: createdAt,
  } as ShareRow;
}

async function createShareRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', `/api/listings/${id}/shares`, url);
  if ('error' in actor) return actor.error;
  const body = await requiredBody(request, actor);
  if (body instanceof Response) return body;
  const { ok, errors, value } = validateShareInput(body);
  if (!ok) return validationError(errors);
  if (!cleanId(value.client_share_id, 160) ||
      value.client_share_id.length < 8) {
    return validationError(['client_share_id']);
  }
  const country = actor.user.country_code;
  const now = Date.now();
  const listing = await loadListing(actor.db, country, id);
  if (!listing || !isPublic(listing, now)) return listingNotFound();
  // Country is part of the dedupe identity (100% isolation): the
  // same sharer/client pair filed under another country must not
  // replay (or 500) this country's share.
  const shareQuery =
    'SELECT id, listing_id, country_code, sharer_id, channel, ' +
    'client_share_id, status, created_at FROM listing_shares ' +
    'WHERE sharer_id = ? AND client_share_id = ? AND country_code = ?';
  const shareUrl = (shareId: string) => ({
    url: `/${country.toLowerCase()}/listing/${encodeURIComponent(id)}` +
      `?share=${shareId}`,
    canonical_url:
      `/${country.toLowerCase()}/listing/${encodeURIComponent(id)}`,
  });
  const existingRaw: unknown = await actor.db.prepare(shareQuery)
    .bind(actor.user.id, value.client_share_id, country).first();
  if (existingRaw !== null && existingRaw !== undefined) {
    const existing = cleanShareRow(
      existingRaw, actor, id, value.client_share_id);
    if (!existing) return internalError();
    // A replayed (old) share carries the same url/canonical_url a
    // fresh share does; omitting them left retrying clients with
    // nothing to share.
    return jsonNoStore({
      share: publicShare(existing), duplicate: true,
      ...shareUrl(existing.id),
    });
  }
  const share: ShareRow = {
    id: crypto.randomUUID(), listing_id: id, country_code: country,
    sharer_id: actor.user.id, channel: value.channel,
    client_share_id: value.client_share_id, status: 'created',
    created_at: now,
  };
  try {
    const inserted: unknown = await actor.db.prepare(
      'INSERT INTO listing_shares (id, country_code, listing_id, ' +
      'sharer_id, channel, client_share_id, status, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(share.id, share.country_code, share.listing_id, share.sharer_id,
      share.channel, share.client_share_id, share.status,
      share.created_at).run();
    if (changesOf(inserted) <= 0) throw new Error('share_insert_failed');
  } catch {
    // Lost the dedupe race: return the winner, never a second row.
    const winnerRaw: unknown = await actor.db.prepare(shareQuery)
      .bind(actor.user.id, value.client_share_id, country).first();
    const winner = cleanShareRow(winnerRaw, actor, id, value.client_share_id);
    if (winner) {
      return jsonNoStore({
        share: publicShare(winner), duplicate: true,
        ...shareUrl(winner.id),
      });
    }
    return internalError();
  }
  return jsonNoStore({
    share: publicShare(share),
    ...shareUrl(share.id),
  });
}

// --- Car timeline -----------------------------------------------------------

const TIMELINE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function realDateString(v: unknown): v is string {
  if (typeof v !== 'string' || !TIMELINE_DATE_RE.test(v)) return false;
  const parsed = Date.parse(v + 'T00:00:00.000Z');
  return Number.isFinite(parsed) &&
    new Date(parsed).toISOString().slice(0, 10) === v;
}
/** Stored timeline entries: declared fields only, real dates, bounded
 *  km/kind, capped — extra stored fields (VIN, user ids) never echo. */
function cleanTimelineEntries(entriesJson: unknown): CarTimelineEntry[] {
  if (typeof entriesJson !== 'string' || entriesJson.length > 262144) {
    return [];
  }
  let parsed: unknown;
  try { parsed = JSON.parse(entriesJson); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  const out: CarTimelineEntry[] = [];
  for (const raw of parsed.slice(0, 500)) {
    if (!isObj(raw) || !realDateString(raw.date)) continue;
    const km = typeof raw.odometer_km === 'number' &&
      Number.isFinite(raw.odometer_km) &&
      raw.odometer_km >= 0 && raw.odometer_km <= 2000000
      ? raw.odometer_km : null;
    const kind = boundedText(raw.kind, 32);
    if (km === null || !kind || !visibleText(kind, 32)) continue;
    out.push({ date: raw.date, odometer_km: km,
      kind: stripInvisible(kind.trim()) } as CarTimelineEntry);
  }
  return out;
}
function fingerprintOf(row: GroupBListingRow): string | null {
  const attrs = attrsOf(row);
  for (const key of ['make', 'brand', 'model', 'vin_masked', 'vin']) {
    const v = attrs[key];
    if (v !== undefined && v !== null &&
        (typeof v !== 'string' || v.length > 128 || BAD_CHARS.test(v))) {
      return null;
    }
  }
  const year = attrs.year;
  if (year !== undefined && year !== null &&
      !(typeof year === 'number' && Number.isInteger(year) &&
        year >= 1900 && year <= 2100) &&
      !(typeof year === 'string' && /^\d{4}$/.test(year))) return null;
  const fingerprint = carFingerprint(attrs, row.city_id);
  return fingerprint && fingerprint.length <= 512 ? fingerprint : null;
}

async function carTimelinePutRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/listings/${id}/car-timeline`, url);
  if ('error' in actor) return actor.error;
  const body = await requiredBody(request, actor);
  if (body instanceof Response) return body;
  const { ok, errors, value } = validateCarTimelineInput(body);
  if (!ok) return validationError(errors);
  // Raw-entry checks: real calendar dates (Feb 30 never rolls into
  // March), no future entries, no control/invisible kinds.
  const today = new Date().toISOString().slice(0, 10);
  const rawEntries = Array.isArray(body.entries) ? body.entries : [];
  for (const raw of rawEntries) {
    if (!isObj(raw) || !realDateString(
        typeof raw.date === 'string' ? raw.date.trim() : raw.date) ||
        (raw.date as string).trim() > today ||
        (raw.kind !== undefined && raw.kind !== null &&
          !visibleText(raw.kind, 32))) {
      return validationError(['entries']);
    }
  }
  const incoming = cleanTimelineEntries(JSON.stringify(value.entries));
  if (incoming.length !== value.entries.length) {
    return validationError(['entries']);
  }
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const country = actor.user.country_code;
  const existingRaw: unknown = await actor.db.prepare(
    'SELECT entries_json FROM car_timelines ' +
    'WHERE listing_id = ? AND country_code = ?',
  ).bind(id, country).first();
  const existingEntries = cleanTimelineEntries(
    isObj(existingRaw) ? existingRaw.entries_json : null);
  const seen = new Set(existingEntries.map(
    (e) => `${e.date}|${e.odometer_km}`));
  const merged = [...existingEntries];
  for (const entry of incoming) {
    const key = `${entry.date}|${entry.odometer_km}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(entry);
  }
  // Cap keeps the newest 500; incoming entries are never silently lost.
  const capped = merged.slice(-500);
  const now = Date.now();
  const fingerprint = fingerprintOf(row);
  const result: unknown = await actor.db.prepare(
    'INSERT INTO car_timelines (listing_id, country_code, seller_id, ' +
    'entries_json, fingerprint, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(listing_id) DO UPDATE SET entries_json = excluded.entries_json, ' +
    'fingerprint = excluded.fingerprint, updated_at = excluded.updated_at ' +
    'WHERE car_timelines.country_code = excluded.country_code ' +
    'AND car_timelines.seller_id = excluded.seller_id',
  ).bind(id, country, actor.user.id, JSON.stringify(capped),
    fingerprint, now, now).run();
  if (changesOf(result) <= 0) {
    return errorJson(409, 'listing_state_changed', 'listing_state_changed');
  }
  return jsonNoStore(odometerAnomalies(capped));
}

async function carTimelineGetRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', `/api/listings/${id}/car-timeline`, url);
  if ('error' in actor) return actor.error;
  const now = Date.now();
  const row = await loadReadableListing(actor, id, now);
  if (!row) return listingNotFound();
  const country = actor.user.country_code;
  const timelineRaw: unknown = await actor.db.prepare(
    'SELECT entries_json FROM car_timelines ' +
    'WHERE listing_id = ? AND country_code = ?',
  ).bind(id, country).first();
  const entries = cleanTimelineEntries(
    isObj(timelineRaw) ? timelineRaw.entries_json : null);
  const result = odometerAnomalies(entries);
  // Relist history: same declared car fingerprint, this platform only,
  // public-or-own rows only (a stranger's draft never leaks).
  const fingerprint = fingerprintOf(row);
  let history: Record<string, unknown>[] = [];
  if (fingerprint) {
    const results = allResults(await actor.db.prepare(
      `SELECT ${COLUMNS} ${FROM}` +
      'WHERE l.country_code = ? AND l.category_id = ? ' +
      "AND l.deleted_at IS NULL AND (l.status = 'active' OR l.seller_id = ?) " +
      'ORDER BY l.created_at ASC, l.id ASC LIMIT 500',
    ).bind(country, row.category_id, actor.user.id).all());
    history = cleanListingRows(results, country)
      .filter((sibling) => sibling.category_id === row.category_id &&
        sibling.deleted_at === null &&
        (sibling.status === 'active' ||
          sibling.seller_id === actor.user.id) &&
        fingerprintOf(sibling) === fingerprint)
      .map((sibling) => {
        const attrs = attrsOf(sibling);
        const km = [attrs.odometer_km, attrs.mileage].find(
          (v) => typeof v === 'number' && Number.isFinite(v) &&
            v >= 0 && v <= 2000000);
        return {
          listing_id: sibling.id,
          created_at: iso(sibling.created_at),
          price: majorFromMinor(sibling.price_minor,
            sibling.currency_code),
          odometer_km: typeof km === 'number' ? km : null,
          status: sibling.status,
        };
      });
  }
  return jsonNoStore({
    ...result, relist_history: history,
    history_basis: 'this_platform_only',
  });
}

// --- Moving mode ------------------------------------------------------------

async function movingModePutRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/listings/${id}/moving-mode`, url);
  if ('error' in actor) return actor.error;
  const body = await requiredBody(request, actor);
  if (body instanceof Response) return body;
  const now = Date.now();
  const { ok, errors, value } = validateMovingInput(body, now);
  if (!ok || value.deadline === null || value.max_discount_pct === null) {
    return validationError(errors.length ? errors : ['moving_mode']);
  }
  // Strict ISO deadline with a real calendar date (Feb 30 must not roll
  // into March through Date.parse leniency).
  const deadlineRaw = body.deadline;
  const isoMatch = typeof deadlineRaw === 'string'
    ? /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/
      .exec(deadlineRaw.trim()) : null;
  if (!isoMatch || !realDateString(isoMatch[1])) {
    return validationError(['deadline']);
  }
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const modeRaw = attrsOf(row).listing_mode;
  const mode = typeof modeRaw === 'string'
    ? modeRaw.toLowerCase() : 'standard';
  if (mode !== 'standard' || isAuctionOrRental(row)) {
    return errorJson(409, 'moving_mode_standard_only',
      'moving_mode_standard_only');
  }
  const country = actor.user.country_code;
  const result: unknown = await actor.db.prepare(
    'INSERT INTO moving_modes (listing_id, country_code, seller_id, ' +
    'deadline, started_at, max_discount_pct, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(listing_id) DO UPDATE SET deadline = excluded.deadline, ' +
    'started_at = excluded.started_at, ' +
    'max_discount_pct = excluded.max_discount_pct, ' +
    'updated_at = excluded.updated_at ' +
    'WHERE moving_modes.country_code = excluded.country_code ' +
    'AND moving_modes.seller_id = excluded.seller_id',
  ).bind(id, country, actor.user.id, value.deadline, now,
    value.max_discount_pct, now, now).run();
  if (changesOf(result) <= 0) {
    return errorJson(409, 'listing_state_changed', 'listing_state_changed');
  }
  return jsonNoStore({
    listing_id: id,
    label: movingLabel(
      { started_at: now, deadline: value.deadline,
        max_discount_pct: value.max_discount_pct },
      row.price_minor, now, row.currency_code),
  });
}

async function movingModeGetRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', `/api/listings/${id}/moving-mode`, url);
  if ('error' in actor) return actor.error;
  const now = Date.now();
  const row = await loadReadableListing(actor, id, now);
  if (!row) return listingNotFound();
  const modeRaw: unknown = await actor.db.prepare(
    'SELECT started_at, deadline, max_discount_pct FROM moving_modes ' +
    'WHERE listing_id = ? AND country_code = ?',
  ).bind(id, actor.user.country_code).first();
  const startedAt = isObj(modeRaw) ? timeOrNull(modeRaw.started_at) : null;
  const deadline = isObj(modeRaw) ? timeOrNull(modeRaw.deadline) : null;
  const pct = isObj(modeRaw) && typeof modeRaw.max_discount_pct === 'number' &&
    Number.isFinite(modeRaw.max_discount_pct) &&
    modeRaw.max_discount_pct >= 5 && modeRaw.max_discount_pct <= 50
    ? modeRaw.max_discount_pct : null;
  const mode = startedAt !== null && deadline !== null && pct !== null &&
    deadline > startedAt
    ? { started_at: startedAt, deadline, max_discount_pct: pct } : null;
  return jsonNoStore({
    listing_id: id,
    label: mode ? movingLabel(mode, row.price_minor, now,
        row.currency_code) : null,
  });
}

async function movingModeDeleteRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/listings/${id}/moving-mode`, url);
  if ('error' in actor) return actor.error;
  const result = await actor.db.prepare(
    'DELETE FROM moving_modes WHERE listing_id = ? AND seller_id = ? ' +
    'AND country_code = ?',
  ).bind(id, actor.user.id, actor.user.country_code).run();
  if (changesOf(result) <= 0) {
    return errorJson(404, 'moving_mode_not_found', 'moving_mode_not_found');
  }
  return jsonNoStore({ listing_id: id, label: null });
}

// --- Possession challenge ---------------------------------------------------

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function possessionStartRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/listings/${id}/possession-challenge`, url);
  if ('error' in actor) return actor.error;
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const now = Date.now();
  if (!isPublic(row, now)) {
    return errorJson(409, 'possession_requires_active_listing',
      'possession_requires_active_listing');
  }
  const country = actor.user.country_code;
  const recentRaw: unknown = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM possession_challenges ' +
    'WHERE listing_id = ? AND country_code = ? AND created_at >= ?',
  ).bind(id, country, now - DAY_MS).first();
  const recent = safeCount(recentRaw);
  if (recent === null) return internalError();
  if (recent >= POSSESSION_DAILY_LIMIT) {
    return errorJson(429, 'possession_daily_limit', 'possession_daily_limit');
  }
  const code = newPossessionCode(
    (n) => crypto.getRandomValues(new Uint8Array(n)));
  if (!/^[A-Z0-9]{6}$/.test(code)) return internalError();
  const salt = crypto.randomUUID().replace(/-/g, '');
  const codeHash = await sha256Hex(`${salt}:${code}`);
  const expiresAt = now + POSSESSION_CODE_TTL_MINUTES * 60 * 1000;
  const upserted: unknown = await actor.db.prepare(
    'INSERT INTO listing_possession (listing_id, country_code, seller_id, ' +
    'code_hash, code_salt, challenge_expires_at, attempts, created_at, ' +
    'updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?) ' +
    'ON CONFLICT(listing_id) DO UPDATE SET code_hash = excluded.code_hash, ' +
    'code_salt = excluded.code_salt, ' +
    'challenge_expires_at = excluded.challenge_expires_at, attempts = 0, ' +
    'updated_at = excluded.updated_at ' +
    'WHERE listing_possession.country_code = excluded.country_code ' +
    'AND listing_possession.seller_id = excluded.seller_id',
  ).bind(id, country, actor.user.id, codeHash, salt, expiresAt, now, now)
    .run();
  if (changesOf(upserted) <= 0) {
    return errorJson(409, 'listing_state_changed', 'listing_state_changed');
  }
  const logged: unknown = await actor.db.prepare(
    'INSERT INTO possession_challenges (id, country_code, listing_id, ' +
    'user_id, created_at) VALUES (?, ?, ?, ?, ?)',
  ).bind(crypto.randomUUID(), country, id, actor.user.id, now).run();
  if (changesOf(logged) <= 0) return internalError();
  return jsonNoStore({
    listing_id: id, code, expires_at: iso(expiresAt),
    badge_days: POSSESSION_BADGE_DAYS,
    instruction: 'photograph_item_with_handwritten_code',
  });
}

async function possessionCompleteRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish',
    `/api/listings/${id}/possession-challenge/complete`, url);
  if ('error' in actor) return actor.error;
  const body = await requiredBody(request, actor);
  if (body instanceof Response) return body;
  const { ok, errors, value } = validatePossessionCompleteInput(body);
  if (!ok) return validationError(errors);
  // Strict photo URL: bare https://, bare /media/, traversal, spaces,
  // credentials and javascript: shapes never become a badge photo.
  const photo = value.photo_url;
  const photoOk = (() => {
    if (BAD_CHARS.test(photo) || /\s/.test(photo) ||
        photo.includes('\\')) return false;
    if (photo.startsWith('/media/')) {
      const rest = photo.slice('/media/'.length);
      return rest.length > 0 && !rest.split('/').includes('..') &&
        !rest.startsWith('/');
    }
    try {
      const parsed = new URL(photo);
      return parsed.protocol === 'https:' && parsed.hostname.length > 0 &&
        !parsed.username && !parsed.password;
    } catch { return false; }
  })();
  if (!photoOk) return validationError(['photo_url']);
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const country = actor.user.country_code;
  const challengeRaw: unknown = await actor.db.prepare(
    'SELECT code_hash, code_salt, challenge_expires_at, attempts ' +
    'FROM listing_possession WHERE listing_id = ? AND country_code = ? ' +
    'AND seller_id = ?',
  ).bind(id, country, actor.user.id).first();
  const codeHash = isObj(challengeRaw) &&
    typeof challengeRaw.code_hash === 'string' &&
    /^[0-9a-f]{64}$/.test(challengeRaw.code_hash)
    ? challengeRaw.code_hash : null;
  const codeSalt = isObj(challengeRaw) ? cleanId(challengeRaw.code_salt, 64)
    : null;
  if (!codeHash || !codeSalt) {
    return errorJson(409, 'possession_no_open_challenge',
      'possession_no_open_challenge');
  }
  const challenge = {
    code_hash: codeHash, code_salt: codeSalt,
    challenge_expires_at: isObj(challengeRaw)
      ? challengeRaw.challenge_expires_at : null,
    attempts: isObj(challengeRaw) ? challengeRaw.attempts : null,
  };
  const now = Date.now();
  const expiresAt = timeOrNull(challenge.challenge_expires_at);
  if (challenge.challenge_expires_at !== null &&
      challenge.challenge_expires_at !== undefined &&
      (expiresAt === null || expiresAt <= now)) {
    return errorJson(409, 'possession_code_expired',
      'possession_code_expired');
  }
  const attempts = intIn(challenge.attempts, 0, 1000000);
  if (attempts === null || attempts >= POSSESSION_MAX_ATTEMPTS) {
    return errorJson(429, 'possession_too_many_attempts',
      'possession_too_many_attempts');
  }
  const candidate = await sha256Hex(`${challenge.code_salt}:${value.code}`);
  if (candidate !== challenge.code_hash) {
    await actor.db.prepare(
      'UPDATE listing_possession SET attempts = attempts + 1, ' +
      'updated_at = ? WHERE listing_id = ? AND country_code = ? ' +
      'AND code_hash = ?',
    ).bind(now, id, country, challenge.code_hash).run();
    return validationError(['code']);
  }
  // OCR hook: required mode without a configured provider is an honest
  // 501 (never an unverified badge dressed as verified). Otherwise the
  // badge basis states plainly that the platform did not OCR the photo.
  const ocrRequired = typeof env.POSSESSION_OCR_REQUIRED === 'string' &&
    ['1', 'true', 'yes'].includes(
      env.POSSESSION_OCR_REQUIRED.trim().toLowerCase());
  const ocrConfigured = typeof env.POSSESSION_OCR_URL === 'string' &&
    env.POSSESSION_OCR_URL.trim().length > 0 &&
    env.POSSESSION_OCR_URL.length <= 2048;
  if (ocrRequired && !ocrConfigured) {
    return notImplemented(2, 'possession_ocr_provider');
  }
  if (ocrRequired && ocrConfigured) {
    // Provider client is not wired in this slice; do not fake a match.
    return notImplemented(2, 'possession_ocr_provider');
  }
  const badgeExpiresAt = now + POSSESSION_BADGE_DAYS * DAY_MS;
  const result = await actor.db.prepare(
    'UPDATE listing_possession SET code_hash = NULL, code_salt = NULL, ' +
    'challenge_expires_at = NULL, attempts = 0, photo_url = ?, ' +
    'completed_at = ?, badge_expires_at = ?, ' +
    "basis = 'seller_photo_with_one_time_code', updated_at = ? " +
    'WHERE listing_id = ? AND country_code = ? AND seller_id = ? ' +
    'AND code_hash = ?',
  ).bind(value.photo_url, now, badgeExpiresAt, now, id, country,
    actor.user.id, challenge.code_hash).run();
  if (changesOf(result) <= 0) {
    return errorJson(409, 'listing_state_changed', 'listing_state_changed');
  }
  return jsonNoStore({
    listing_id: id,
    possession: possessionPublicBlock({
      photo_url: value.photo_url, completed_at: now,
      badge_expires_at: badgeExpiresAt,
      basis: 'seller_photo_with_one_time_code',
    }, now),
  });
}

async function possessionDeleteRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/listings/${id}/possession-challenge`, url);
  if ('error' in actor) return actor.error;
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const result: unknown = await actor.db.prepare(
    'DELETE FROM listing_possession WHERE listing_id = ? ' +
    'AND seller_id = ? AND country_code = ?',
  ).bind(id, actor.user.id, actor.user.country_code).run();
  if (changesOf(result) < 0) return internalError();
  return jsonNoStore({ listing_id: id, possession: null });
}

// --- Price-drop schedule ----------------------------------------------------

const PRICE_DROP_COLUMNS =
  'id, listing_id, country_code, pct, interval_days, floor_price_minor, ' +
  'status, pause_reason, next_drop_at, drops_json, created_at, updated_at';

/** A stored schedule is acted on/echoed only with matching identity,
 *  in-range numbers and sanitized drops; anything else is no schedule. */
function cleanPriceDropRow(
  raw: unknown, actor: Actor, id: string,
): PriceDropRow | null {
  if (!isObj(raw)) return null;
  const scheduleId = cleanId(raw.id);
  const pct = intIn(raw.pct, 1, 30);
  const interval = intIn(raw.interval_days, 1, 30);
  const floor = intIn(raw.floor_price_minor, 1, 100000000000000);
  if (!scheduleId || raw.listing_id !== id ||
      raw.country_code !== actor.user.country_code ||
      pct === null || interval === null || floor === null ||
      (raw.status !== 'active' && raw.status !== 'paused')) return null;
  let drops: unknown[] = [];
  if (typeof raw.drops_json === 'string' &&
      raw.drops_json.length <= 65536) {
    try {
      const parsed: unknown = JSON.parse(raw.drops_json);
      if (Array.isArray(parsed)) {
        drops = parsed.slice(0, 100).filter(isObj).map((drop) => {
          const clean: Obj = {};
          for (const [k, v] of Object.entries(drop).slice(0, 20)) {
            if (DANGEROUS_KEYS.has(k) || k.length > 64 ||
                BAD_CHARS.test(k)) continue;
            if (typeof v === 'number' && Number.isFinite(v)) clean[k] = v;
            else if (typeof v === 'string' && v.length <= 128 &&
                !CONTROL_CHARS.test(v)) clean[k] = stripInvisible(v);
            else if (typeof v === 'boolean' || v === null) clean[k] = v;
          }
          return clean;
        });
      }
    } catch { drops = []; }
  }
  return {
    id: scheduleId, listing_id: id,
    country_code: actor.user.country_code, pct, interval_days: interval,
    floor_price_minor: floor, status: raw.status,
    pause_reason: boundedText(raw.pause_reason, 64),
    next_drop_at: timeOrNull(raw.next_drop_at),
    drops_json: JSON.stringify(drops),
    created_at: timeOrNull(raw.created_at),
    updated_at: timeOrNull(raw.updated_at),
  } as PriceDropRow;
}

async function loadLivePriceDrop(
  actor: Actor, id: string,
): Promise<PriceDropRow | null> {
  const raw: unknown = await actor.db.prepare(
    `SELECT ${PRICE_DROP_COLUMNS} FROM price_drop_schedules ` +
    "WHERE listing_id = ? AND country_code = ? " +
    "AND status IN ('active', 'paused')",
  ).bind(id, actor.user.country_code).first();
  return cleanPriceDropRow(raw, actor, id);
}

async function priceDropPutRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/listings/${id}/price-drop-schedule`, url);
  if ('error' in actor) return actor.error;
  const body = await requiredBody(request, actor);
  if (body instanceof Response) return body;
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const now = Date.now();
  if (!isPublic(row, now)) {
    return errorJson(409, 'price_drop_requires_active_listing',
      'price_drop_requires_active_listing');
  }
  if (isAuctionOrRental(row) || row.category_slug === 'jobs') {
    return errorJson(409, 'price_drop_not_applicable',
      'price_drop_not_applicable');
  }
  const { ok, errors, value } = validatePriceDropInput(
    body, row.price_minor, row.currency_code);
  if (!ok || value.pct === null || value.interval_days === null ||
      value.floor_price_minor === null || value.floor_price_minor < 1) {
    return validationError(errors.length ? errors : ['floor_price']);
  }
  const country = actor.user.country_code;
  const existing = await loadLivePriceDrop(actor, id);
  const nextDropAt = now + value.interval_days * DAY_MS;
  if (existing) {
    const result = await actor.db.prepare(
      'UPDATE price_drop_schedules SET pct = ?, interval_days = ?, ' +
      "floor_price_minor = ?, status = 'active', pause_reason = NULL, " +
      'next_drop_at = ?, updated_at = ? WHERE id = ? AND country_code = ? ' +
      "AND status IN ('active', 'paused')",
    ).bind(value.pct, value.interval_days, value.floor_price_minor,
      nextDropAt, now, existing.id, country).run();
    if (changesOf(result) <= 0) {
      return errorJson(409, 'price_drop_state_changed',
        'price_drop_state_changed');
    }
  } else {
    try {
      const inserted: unknown = await actor.db.prepare(
        'INSERT INTO price_drop_schedules (id, country_code, listing_id, ' +
        'user_id, pct, interval_days, floor_price_minor, status, ' +
        'pause_reason, next_drop_at, drops_json, created_at, updated_at) ' +
        "VALUES (?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, '[]', ?, ?)",
      ).bind(crypto.randomUUID(), country, id, actor.user.id, value.pct,
        value.interval_days, value.floor_price_minor, nextDropAt, now, now)
        .run();
      if (changesOf(inserted) <= 0) throw new Error('price_drop_insert');
    } catch {
      return errorJson(409, 'price_drop_state_changed',
        'price_drop_state_changed');
    }
  }
  const saved = await loadLivePriceDrop(actor, id);
  if (!saved) return internalError();
  return jsonNoStore(priceDropView(saved, true));
}

async function priceDropGetRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', `/api/listings/${id}/price-drop-schedule`, url);
  if ('error' in actor) return actor.error;
  const now = Date.now();
  const row = await loadReadableListing(actor, id, now);
  if (!row) return listingNotFound();
  const owner = row.seller_id === actor.user.id;
  const schedule = await loadLivePriceDrop(actor, id);
  return jsonNoStore({
    schedule: priceDropView(schedule, owner), is_owner: owner,
  });
}

async function priceDropDeleteRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/listings/${id}/price-drop-schedule`, url);
  if ('error' in actor) return actor.error;
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const result = await actor.db.prepare(
    "UPDATE price_drop_schedules SET status = 'cancelled', updated_at = ? " +
    "WHERE listing_id = ? AND country_code = ? AND user_id = ? " +
    "AND status IN ('active', 'paused')",
  ).bind(Date.now(), id, actor.user.country_code, actor.user.id).run();
  const cancelled = changesOf(result);
  if (cancelled < 0) return internalError();
  return jsonNoStore({ ok: true, cancelled });
}

async function priceDropPauseResumeRoute(
  request: Request, env: Env, url: URL, id: string, action: 'pause' | 'resume',
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish',
    `/api/listings/${id}/price-drop-schedule/${action}`, url);
  if ('error' in actor) return actor.error;
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const schedule = await loadLivePriceDrop(actor, id);
  if (!schedule) {
    return errorJson(404, 'price_drop_none', 'price_drop_none');
  }
  const now = Date.now();
  if (action === 'pause') {
    if (schedule.status !== 'active') {
      return errorJson(409, 'price_drop_not_active',
        'price_drop_not_active');
    }
    const result = await actor.db.prepare(
      "UPDATE price_drop_schedules SET status = 'paused', " +
      "pause_reason = 'owner', updated_at = ? WHERE id = ? " +
      "AND country_code = ? AND status = 'active'",
    ).bind(now, schedule.id, actor.user.country_code).run();
    if (changesOf(result) <= 0) {
      return errorJson(409, 'price_drop_state_changed',
        'price_drop_state_changed');
    }
  } else {
    if (schedule.status !== 'paused') {
      return errorJson(409, 'price_drop_not_paused',
        'price_drop_not_paused');
    }
    if (!isPublic(row, now)) {
      return errorJson(409, 'price_drop_requires_active_listing',
        'price_drop_requires_active_listing');
    }
    // Resuming restarts the interval: no catch-up drop for the pause.
    const result = await actor.db.prepare(
      "UPDATE price_drop_schedules SET status = 'active', " +
      'pause_reason = NULL, next_drop_at = ?, updated_at = ? ' +
      "WHERE id = ? AND country_code = ? AND status = 'paused'",
    ).bind(now + schedule.interval_days * DAY_MS, now, schedule.id,
      actor.user.country_code).run();
    if (changesOf(result) <= 0) {
      return errorJson(409, 'price_drop_state_changed',
        'price_drop_state_changed');
    }
  }
  const saved = await loadLivePriceDrop(actor, id);
  if (!saved) return internalError();
  return jsonNoStore(priceDropView(saved, true));
}

// --- Price position ---------------------------------------------------------

async function pricePositionRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const resolved = resolveCountrySafe(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country } = resolved;
  const db = dbSafe(env, country);
  if (!db) return dbNotConfigured();
  const now = Date.now();
  const row = await loadListing(db, country, id);
  // Missing, foreign, non-public and unpriced are one honest null:
  // the UI hides the bar instead of showing noise (legacy parity).
  if (!row || !isPublic(row, now) || !row.price_minor ||
      row.price_minor <= 0 ||
      !['fixed', 'negotiable'].includes(row.price_type)) {
    return json({ position: null }, 200,
      { 'cache-control': 'private, max-age=60', 'x-country-code': country });
  }
  const comparable = async (
    scopeSql: string, binds: unknown[],
  ): Promise<number[]> => {
    // Samples and non-active sellers never move the price bar
    // (owner law); only a pre-0020 schema may drop the demo clause.
    const comparableSql = (demo: string) =>
      'SELECT l.price_minor FROM listings l ' +
      'JOIN users u ON u.id = l.seller_id ' +
      'AND u.country_code = l.country_code ' +
      'WHERE l.country_code = ? ' +
      "AND l.status = 'active' AND l.deleted_at IS NULL " +
      'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
      "AND l.price_type IN ('fixed', 'negotiable') " +
      'AND l.price_minor IS NOT NULL AND l.price_minor > 0 ' +
      'AND l.currency_code = ? AND l.id <> ? ' +
      "AND u.status = 'active' AND u.deleted_at IS NULL" + demo + ' ' +
      `${scopeSql} ORDER BY l.created_at DESC, l.id DESC LIMIT 500`;
    let results;
    try {
      results = allResults(await db.prepare(comparableSql(' AND l.is_demo = 0'))
        .bind(country, now, row.currency_code, id, ...binds).all());
    } catch (err) {
      if (!isMissingDemoColumn(err)) throw err;
      results = allResults(await db.prepare(comparableSql(''))
        .bind(country, now, row.currency_code, id, ...binds).all());
    }
    return results.slice(0, 500).flatMap((r) => {
      const price = isObj(r) ? intIn(r.price_minor, 1, 100000000000000)
        : null;
      return price === null ? [] : [price];
    });
  };
  const scopes: [string, string, unknown[]][] = [
    ['city_subcategory',
      'AND l.category_id = ? AND l.city_id = ?',
      [row.category_id, row.city_id]],
    ['country_subcategory', 'AND l.category_id = ?', [row.category_id]],
  ];
  if (row.category_parent_id) {
    scopes.push(['country_category',
      'AND l.category_id IN (SELECT id FROM categories ' +
      'WHERE country_code = ? AND (id = ? OR parent_id = ?))',
      [country, row.category_parent_id, row.category_parent_id]]);
  }
  for (const [scope, scopeSql, binds] of scopes) {
    const position = computePricePosition(
      row.price_minor, await comparable(scopeSql, binds), scope);
    if (position) {
      return json({ position }, 200, {
        'cache-control': 'private, max-age=60',
        'x-country-code': country,
      });
    }
  }
  return json({ position: null }, 200,
    { 'cache-control': 'private, max-age=60', 'x-country-code': country });
}

// --- Price votes ------------------------------------------------------------

interface VotePayloadRow {
  user_id: string; vote: string; weight: number;
  price_at_vote_minor: number;
}
async function priceVotePayload(
  db: D1Database, row: GroupBListingRow, viewerId: string | null,
): Promise<Record<string, unknown>> {
  const results = allResults(await db.prepare(
    'SELECT user_id, vote, weight, price_at_vote_minor FROM price_votes ' +
    'WHERE listing_id = ? AND country_code = ? LIMIT 2000',
  ).bind(row.id, row.country_code).all());
  // Only well-formed votes count: object user ids must not mint distinct
  // voters past the honesty gate, string weights/prices never coerce.
  const clean: VotePayloadRow[] = [];
  for (const raw of results.slice(0, 2000)) {
    if (!isObj(raw)) continue;
    const userId = cleanId(raw.user_id);
    const price = intIn(raw.price_at_vote_minor, 1, 100000000000000);
    const weight = typeof raw.weight === 'number' &&
      Number.isFinite(raw.weight) ? raw.weight : null;
    if (!userId || typeof raw.vote !== 'string' ||
        !VOTE_VALUES.includes(raw.vote) || price === null ||
        weight === null) continue;
    clean.push({ user_id: userId, vote: raw.vote, weight,
      price_at_vote_minor: price });
  }
  const payload: Record<string, unknown> = {
    listing_id: row.id, country_code: row.country_code,
    ...priceVoteAggregate(clean, row.price_minor),
  };
  if (viewerId) {
    payload.my_vote =
      clean.find((r) => r.user_id === viewerId)?.vote ?? null;
  }
  return payload;
}

async function priceVoteGetRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const resolved = resolveCountrySafe(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country } = resolved;
  const db = dbSafe(env, country);
  if (!db) return dbNotConfigured();
  const row = await loadListing(db, country, id);
  if (!row || !isPublic(row, Date.now())) return listingNotFound();
  return json(await priceVotePayload(db, row, null), 200, {
    'cache-control': 'private, max-age=60', 'x-country-code': country,
  });
}

async function priceVoteMineRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', `/api/listings/${id}/price-vote/mine`, url);
  if ('error' in actor) return actor.error;
  const row = await loadReadableListing(actor, id, Date.now());
  if (!row) return listingNotFound();
  return jsonNoStore(
    await priceVotePayload(actor.db, row, actor.user.id));
}

async function priceVotePostRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', `/api/listings/${id}/price-vote`, url);
  if ('error' in actor) return actor.error;
  const body = await requiredBody(request, actor);
  if (body instanceof Response) return body;
  const vote = body.vote;
  if (typeof vote !== 'string' || !VOTE_VALUES.includes(vote)) {
    return validationError(['vote']);
  }
  const country = actor.user.country_code;
  const now = Date.now();
  const row = await loadListing(actor.db, country, id);
  if (!row || !isPublic(row, now)) return listingNotFound();
  if (isAuctionOrRental(row) ||
      !['fixed', 'negotiable'].includes(row.price_type)) {
    return errorJson(409, 'price_vote_not_applicable',
      'price_vote_not_applicable');
  }
  if (!row.price_minor || row.price_minor <= 0) {
    return validationError(['price']);
  }
  if (row.seller_id === actor.user.id) {
    return errorJson(403, 'price_vote_own_listing', 'price_vote_own_listing');
  }
  if (await blockedBetween(actor.db, actor.user.id, row.seller_id, country)) {
    return errorJson(403, 'interaction_blocked', 'interaction_blocked');
  }
  const existingRaw: unknown = await actor.db.prepare(
    'SELECT id FROM price_votes WHERE listing_id = ? AND user_id = ? ' +
    'AND country_code = ?',
  ).bind(id, actor.user.id, country).first();
  const existing = isObj(existingRaw) && cleanId(existingRaw.id)
    ? existingRaw : null;
  if (!existing) {
    // Caps bind NEW votes; changing your mind is always allowed.
    const dayStart = new Date(now).setUTCHours(0, 0, 0, 0);
    const perUser = safeCount(await actor.db.prepare(
      'SELECT COUNT(*) AS n FROM price_votes WHERE user_id = ? ' +
      'AND country_code = ? AND created_at >= ?',
    ).bind(actor.user.id, country, dayStart).first());
    if (perUser === null) return internalError();
    if (perUser >= VOTE_MAX_PER_USER_DAY) {
      return errorJson(429, 'price_vote_daily_limit',
        'price_vote_daily_limit');
    }
    const perSeller = safeCount(await actor.db.prepare(
      'SELECT COUNT(*) AS n FROM price_votes WHERE user_id = ? ' +
      'AND seller_id = ? AND country_code = ? AND created_at >= ?',
    ).bind(actor.user.id, row.seller_id, country, dayStart).first());
    if (perSeller === null) return internalError();
    if (perSeller >= VOTE_MAX_PER_SELLER_DAY) {
      return errorJson(429, 'price_vote_seller_daily_limit',
        'price_vote_seller_daily_limit');
    }
  }
  const accountRaw: unknown = await actor.db.prepare(
    'SELECT created_at FROM users WHERE id = ? AND country_code = ?',
  ).bind(actor.user.id, country).first();
  const accountCreated = isObj(accountRaw)
    ? timeOrNull(accountRaw.created_at) : null;
  // Unknown/garbage account age gets the floor weight, never full weight.
  const weight = accountCreated === null
    ? 0.5 : voteWeight(accountCreated, now);
  const upserted: unknown = await actor.db.prepare(
    'INSERT INTO price_votes (id, country_code, listing_id, user_id, ' +
    'seller_id, vote, weight, price_at_vote_minor, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(listing_id, user_id) DO UPDATE SET vote = excluded.vote, ' +
    'weight = excluded.weight, ' +
    'price_at_vote_minor = excluded.price_at_vote_minor, ' +
    'updated_at = excluded.updated_at ' +
    'WHERE price_votes.country_code = excluded.country_code',
  ).bind(crypto.randomUUID(), country, id, actor.user.id, row.seller_id,
    vote, weight, row.price_minor, now, now).run();
  if (changesOf(upserted) <= 0) return internalError();
  return jsonNoStore(await priceVotePayload(actor.db, row, actor.user.id));
}

async function priceVoteDeleteRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', `/api/listings/${id}/price-vote`, url);
  if ('error' in actor) return actor.error;
  const deleted: unknown = await actor.db.prepare(
    'DELETE FROM price_votes WHERE listing_id = ? AND user_id = ? ' +
    'AND country_code = ?',
  ).bind(id, actor.user.id, actor.user.country_code).run();
  if (changesOf(deleted) < 0) return internalError();
  const row = await loadReadableListing(actor, id, Date.now());
  if (!row) {
    return jsonNoStore(
      { listing_id: id, my_vote: null, available: false });
  }
  return jsonNoStore(await priceVotePayload(actor.db, row, actor.user.id));
}

// --- Reserve request ----------------------------------------------------------

async function reserveRequestRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'viewings', `/api/listings/${id}/reserve-request`, url);
  if ('error' in actor) return actor.error;
  const rawBody = await bodyOf(request);
  if (rawBody === 'invalid') return validationError(['body_object']);
  const body = rawBody ?? {};
  const countryError = checkCountryValues(actor, bodyCountryValues(body));
  if (countryError) return countryError;
  const { ok, errors, value } = validateReserveInput(body);
  if (!ok || value.hold_hours === null) {
    return validationError(errors.length ? errors : ['reserve']);
  }
  if (value.message && CONTROL_CHARS.test(value.message)) {
    return validationError(['message']);
  }
  const country = actor.user.country_code;
  const now = Date.now();
  const row = await loadListing(actor.db, country, id);
  if (!row || !isPublic(row, now)) return listingNotFound();
  if (row.seller_id === actor.user.id) {
    return validationError(['reserve_own_listing']);
  }
  if (await isDemoListing(actor.db, country, id)) {
    return errorJson(403, DEMO_LISTING_CODE, DEMO_LISTING_CODE);
  }
  if (isAuctionOrRental(row)) {
    return errorJson(409, 'reserve_not_applicable', 'reserve_not_applicable');
  }
  if (await blockedBetween(actor.db, actor.user.id, row.seller_id, country)) {
    return errorJson(403, 'interaction_blocked', 'interaction_blocked');
  }
  // The buyer's own stale open row on this listing must not block
  // a fresh request forever: uq_reservation_open has no expiry, so
  // expire it first (same condition the mine/respond paths use).
  // Live rows still conflict below / at the unique index.
  await actor.db.prepare(
    "UPDATE listing_reservations SET status = 'expired', updated_at = ? " +
    'WHERE listing_id = ? AND country_code = ? AND buyer_id = ? ' +
    "AND status IN ('requested', 'reserved') AND expires_at <= ?",
  ).bind(now, id, country, actor.user.id, now).run();
  const held: unknown = await actor.db.prepare(
    'SELECT 1 AS x FROM listing_reservations WHERE listing_id = ? ' +
    "AND country_code = ? AND status = 'reserved' AND expires_at > ?",
  ).bind(id, country, now).first();
  if (held !== null && held !== undefined) {
    return errorJson(409, 'listing_already_reserved',
      'listing_already_reserved');
  }
  // Count only rows the mine list can show: a reservation whose
  // seller is now blocked (either direction) is hidden there and
  // the respond route refuses blocked pairs, so its id never
  // surfaces to cancel it -- counting it filled the cap until
  // expiry with an empty-looking list.
  const open = safeCount(await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM listing_reservations r WHERE r.buyer_id = ? ' +
    "AND r.country_code = ? AND r.status IN ('requested', 'reserved') " +
    'AND r.expires_at > ? AND NOT EXISTS (SELECT 1 FROM blocks b ' +
    'WHERE b.country_code = r.country_code AND ' +
    '((b.blocker_id = r.buyer_id AND b.blocked_id = r.seller_id) OR ' +
    '(b.blocker_id = r.seller_id AND b.blocked_id = r.buyer_id)))',
  ).bind(actor.user.id, country, now).first());
  if (open === null) return internalError();
  if (open >= RESERVE_OPEN_CAP) {
    return errorJson(429, 'reserve_open_limit', 'reserve_open_limit');
  }
  const reservation = {
    id: crypto.randomUUID(), country_code: country, listing_id: id,
    listing_title: row.title.slice(0, 120),
    buyer_id: actor.user.id, seller_id: row.seller_id,
    hold_hours: value.hold_hours,
    message: maskContactInfo(stripInvisible(value.message)),
    status: 'requested',
    // Unanswered requests die in 48h; the hold expiry replaces this
    // when the seller accepts (respond route is a later slice).
    expires_at: now + 48 * 60 * 60 * 1000,
    created_at: now, updated_at: now,
  };
  // Backend request_reservation seeds history with the request
  // entry; D1 listing_reservations.history_json + listing_title
  // (0016) are its home, so persist the same entry the response
  // returns. A pre-0016 DB falls back to the original insert
  // (history then lives only in this response, never a 409).
  const history = [{ action: 'request', by: actor.user.id,
    at: iso(now) }];
  const insertBinds = [reservation.id, country, id,
    reservation.buyer_id, reservation.seller_id,
    reservation.hold_hours, reservation.message,
    reservation.status, reservation.expires_at, now, now];
  try {
    let inserted: unknown;
    try {
      inserted = await actor.db.prepare(
        'INSERT INTO listing_reservations (id, country_code, listing_id, ' +
        'buyer_id, seller_id, hold_hours, message, status, expires_at, ' +
        'created_at, updated_at, listing_title, history_json) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(...insertBinds, reservation.listing_title,
        JSON.stringify(history)).run();
    } catch {
      inserted = await actor.db.prepare(
        'INSERT INTO listing_reservations (id, country_code, listing_id, ' +
        'buyer_id, seller_id, hold_hours, message, status, expires_at, ' +
        'created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(...insertBinds).run();
    }
    if (changesOf(inserted) <= 0) throw new Error('reserve_insert');
  } catch {
    return errorJson(409, 'reserve_already_open', 'reserve_already_open');
  }
  return jsonNoStore({
    ...reservation,
    expires_at: iso(reservation.expires_at),
    // Backend _reservation_view: requested_at is created_at and
    // history is the stored entry list.
    requested_at: iso(now),
    history: [{ action: 'request', by: actor.user.id, at: iso(now) }],
    created_at: iso(now), updated_at: iso(now),
    role: 'buyer',
  }, 201);
}

// --- Trade-in -----------------------------------------------------------------

async function tradeInRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/listings/${id}/trade-in`, url);
  if ('error' in actor) return actor.error;
  const body = await requiredBody(request, actor);
  if (body instanceof Response) return body;
  const country = actor.user.country_code;
  const now = Date.now();
  const row = await loadListing(actor.db, country, id);
  if (!row || !isPublic(row, now)) return listingNotFound();
  const { ok, errors, value } = validateTradeInInput(
    body, row.currency_code);
  if (!ok || value.trade_in_value_minor === null) {
    return validationError(errors.length ? errors : ['trade_in']);
  }
  if (!visibleText(value.trade_in_title, 120)) {
    return validationError(['trade_in_title']);
  }
  if (value.message && CONTROL_CHARS.test(value.message)) {
    return validationError(['message']);
  }
  if (typeof body.trade_in_value === 'number' &&
      body.trade_in_value > 0 && value.trade_in_value_minor === 0) {
    return validationError(['trade_in_value']);
  }
  if (row.seller_id === actor.user.id) {
    return errorJson(400, 'trade_in_own_listing', 'trade_in_own_listing');
  }
  if (await isDemoListing(actor.db, country, id)) {
    return errorJson(403, DEMO_LISTING_CODE, DEMO_LISTING_CODE);
  }
  if (await blockedBetween(actor.db, actor.user.id, row.seller_id, country)) {
    return errorJson(403, 'interaction_blocked', 'interaction_blocked');
  }
  const diff = tradeInDifference(row.price_minor,
    value.trade_in_value_minor, row.currency_code);
  if (!diff || row.price_minor === null) {
    return validationError(['listing_price']);
  }
  const doc = {
    id: crypto.randomUUID(), listing_id: id, seller_id: row.seller_id,
    buyer_id: actor.user.id, country_code: country,
    currency_code: row.currency_code,
    trade_in_title: stripInvisible(value.trade_in_title),
    message: maskContactInfo(stripInvisible(value.message)),
    status: 'pending', ...diff, created_at: iso(now),
  };
  const inserted: unknown = await actor.db.prepare(
    'INSERT INTO trade_ins (id, country_code, listing_id, seller_id, ' +
    'buyer_id, trade_in_title, message, listing_price_minor, ' +
    'trade_in_value_minor, estimated_difference_minor, status, ' +
    'created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(doc.id, country, id, row.seller_id, actor.user.id,
    doc.trade_in_title, doc.message, row.price_minor,
    value.trade_in_value_minor,
    row.price_minor - value.trade_in_value_minor, 'pending', now, now).run();
  if (changesOf(inserted) <= 0) return internalError();
  return jsonNoStore(doc, 201);
}

// --- Translate ----------------------------------------------------------------

async function translateRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', `/api/listings/${id}/translate`, url);
  if ('error' in actor) return actor.error;
  const body = await requiredBody(request, actor);
  if (body instanceof Response) return body;
  const { ok, errors, value } = validateTranslateInput(body);
  // hasOwn, never `in`: 'constructor'/'__proto__' are not languages.
  if (!ok || !Object.prototype.hasOwnProperty.call(
      TRANSLATE_LANGS, value.target_lang)) {
    return errorJson(400, 'unsupported_language', 'unsupported_language',
      { errors: errors.length ? errors : ['target_lang'] });
  }
  const country = actor.user.country_code;
  const row = await loadReadableListing(actor, id, Date.now());
  if (!row) return listingNotFound();
  const target = value.target_lang;
  const text = `${row.title}\n\n${row.description}`.trim();
  const cacheKey = await sha256Hex(`listing:${country}:${target}:${text}`);
  const cachedRaw: unknown = await actor.db.prepare(
    'SELECT translated FROM translation_cache WHERE cache_key = ? ' +
    'AND country_code = ? AND target_lang = ?',
  ).bind(cacheKey, country, target).first();
  const cachedText = isObj(cachedRaw)
    ? boundedText(cachedRaw.translated, 20000) : null;
  if (cachedText && visibleText(cachedText, 20000)) {
    return jsonNoStore(
      { text: cachedText, cached: true, target_lang: target });
  }
  const apiKey = (await resolveAiProviderForCountry(
    env, actor.db, country))?.key;
  if (typeof apiKey !== 'string') {
    // Honest 501: no provider configured, no fake translation.
    return notImplemented(2, 'listing_translate_provider');
  }
  let translated = '';
  try {
    const response = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/' +
      'gemini-2.5-flash:generateContent',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{
              text: `Translate this classified listing to ` +
                `${TRANSLATE_LANGS[target]}. Output ONLY the translation. ` +
                'Preserve numbers, prices and proper nouns.',
            }],
          },
          contents: [{ role: 'user', parts: [{ text }] }],
        }),
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!response.ok) {
      return errorJson(502, 'translation_provider_error',
        'translation_provider_error');
    }
    const payload: unknown = await response.json();
    const candidates = isObj(payload) && Array.isArray(payload.candidates)
      ? payload.candidates : [];
    const first = candidates.length > 0 && isObj(candidates[0])
      ? candidates[0] : null;
    const parts = first && isObj(first.content) &&
      Array.isArray(first.content.parts) ? first.content.parts : [];
    translated = parts.slice(0, 20)
      .map((part) => isObj(part) && typeof part.text === 'string' &&
        part.text.length <= 20000 ? part.text : '')
      .join('').trim()
      .replace(/^["']|["']$/g, '').trim();
  } catch {
    return errorJson(502, 'translation_provider_error',
      'translation_provider_error');
  }
  if (!translated || translated.length > 20000 ||
      CONTROL_CHARS.test(translated)) {
    return errorJson(502, 'translation_provider_error',
      'translation_provider_error');
  }
  await actor.db.prepare(
    'INSERT INTO translation_cache (cache_key, country_code, target_lang, ' +
    'translated, created_at) VALUES (?, ?, ?, ?, ?) ' +
    'ON CONFLICT(cache_key) DO NOTHING',
  ).bind(cacheKey, country, target, translated, Date.now()).run();
  return jsonNoStore({ text: translated, cached: false, target_lang: target });
}

// --- Router -------------------------------------------------------------------

function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** Returns a Response for group B routes, or null when not ours. */
/** Returns a Response for group B routes, or null when not ours.
 *  Containment: any unexpected throw from auth/DB/helpers becomes a
 *  generic 500; malformed path ids are the same 404 as missing. */
export async function handleGroupBRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  try {
    return await dispatchGroupBRoute(request, env, url);
  } catch {
    return internalError();
  }
}

async function duplicateCheckRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', '/api/listings/duplicate-check', url);
  if ('error' in actor) return actor.error;
  const body = await requiredBody(request, actor);
  if (body instanceof Response) return body;
  const title = typeof body.title === 'string' ? body.title : '';
  if (title.length > 120) return validationError(['title']);
  const category = typeof body.category === 'string'
    && /^[a-z0-9][a-z0-9_-]*$/.test(body.category) ? body.category : '';
  if (body.category !== undefined && body.category !== ''
      && !category) return validationError(['category']);
  const price = typeof body.price === 'number'
    && Number.isFinite(body.price) && body.price >= 0
    && body.price <= 1e12 ? body.price : null;
  if (body.price !== undefined && body.price !== null
      && price === null) return validationError(['price']);
  const listingId = typeof body.listing_id === 'string'
    && body.listing_id.length <= 128 ? body.listing_id : '';
  // Own live listings only, account country, bounded scan. City is
  // stored as city_id in Workers; the draft city name cannot anchor
  // here, so same_city simply never fires on this surface.
  const rows = await actor.db.prepare(
    'SELECT l.id, l.title, l.status, l.price_minor, l.currency_code, ' +
    'c.slug AS category_slug FROM listings l ' +
    'JOIN categories c ON c.id = l.category_id ' +
    'AND c.country_code = l.country_code ' +
    'WHERE l.seller_id = ? AND l.country_code = ? ' +
    "AND l.status IN ('active', 'pending_review') " +
    'AND l.deleted_at IS NULL ' +
    'ORDER BY l.created_at DESC, l.id DESC LIMIT 200',
  ).bind(actor.user.id, actor.user.country_code).all();
  const own = (rows?.results ?? []).filter(isObj).map((r) => ({
    id: r.id, title: r.title, status: r.status,
    category: r.category_slug,
    price: typeof r.price_minor === 'number'
      ? majorFromMinor(r.price_minor,
        typeof r.currency_code === 'string' ? r.currency_code : null)
      : null,
  }));
  return jsonNoStore({
    matches: duplicateCandidates(
      { title, category, price, listing_id: listingId }, own),
    country_code: actor.user.country_code,
  });
}

async function dispatchGroupBRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const rawMethod = typeof request.method === 'string'
    ? request.method.toUpperCase() : '';
  const method = rawMethod === 'HEAD' ? 'GET' : rawMethod;

  const gated = economyGate(pathname);
  if (gated) return gated;
  if (pathname === '/api/listings/quality-score') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return qualityScoreRoute(request, env, url);
  }
  if (pathname === '/api/listings/duplicate-check') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return duplicateCheckRoute(request, env, url);
  }
  if (pathname === '/api/listings/reconfirm-due') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return reconfirmDueRoute(request, env, url);
  }
  if (pathname === '/api/listings/trending') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return trendingRoute(request, env, url);
  }

  const sub = pathname.match(
    /^\/api\/listings\/([^/]+)\/(shares|car-timeline|confirm-availability|moving-mode|possession-challenge\/complete|possession-challenge|price-drop-schedule\/pause|price-drop-schedule\/resume|price-drop-schedule|price-position|price-vote\/mine|price-vote|reconfirm|reserve-request|trade-in|translate)$/,
  );
  if (!sub) return null;
  const decoded = safeDecode(sub[1]!);
  const id = decoded === null ? null : cleanId(decoded);
  if (id === null) return listingNotFound();
  const name = sub[2]!;
  switch (name) {
    case 'shares':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return createShareRoute(request, env, url, id);
    case 'car-timeline':
      if (method === 'PUT') return carTimelinePutRoute(request, env, url, id);
      if (method === 'GET') return carTimelineGetRoute(request, env, url, id);
      return methodNotAllowed(['PUT', 'GET']);
    case 'confirm-availability':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return confirmAvailabilityRoute(request, env, url, id);
    case 'moving-mode':
      if (method === 'PUT') return movingModePutRoute(request, env, url, id);
      if (method === 'GET') return movingModeGetRoute(request, env, url, id);
      if (method === 'DELETE') {
        return movingModeDeleteRoute(request, env, url, id);
      }
      return methodNotAllowed(['PUT', 'GET', 'DELETE']);
    case 'possession-challenge':
      if (method === 'POST') return possessionStartRoute(request, env, url, id);
      if (method === 'DELETE') return possessionDeleteRoute(request, env, url, id);
      return methodNotAllowed(['POST', 'DELETE']);
    case 'possession-challenge/complete':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return possessionCompleteRoute(request, env, url, id);
    case 'price-drop-schedule':
      if (method === 'PUT') return priceDropPutRoute(request, env, url, id);
      if (method === 'GET') return priceDropGetRoute(request, env, url, id);
      if (method === 'DELETE') return priceDropDeleteRoute(request, env, url, id);
      return methodNotAllowed(['PUT', 'GET', 'DELETE']);
    case 'price-drop-schedule/pause':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return priceDropPauseResumeRoute(request, env, url, id, 'pause');
    case 'price-drop-schedule/resume':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return priceDropPauseResumeRoute(request, env, url, id, 'resume');
    case 'price-position':
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return pricePositionRoute(request, env, url, id);
    case 'price-vote':
      if (method === 'GET') return priceVoteGetRoute(request, env, url, id);
      if (method === 'POST') return priceVotePostRoute(request, env, url, id);
      if (method === 'DELETE') {
        return priceVoteDeleteRoute(request, env, url, id);
      }
      return methodNotAllowed(['GET', 'POST', 'DELETE']);
    case 'price-vote/mine':
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return priceVoteMineRoute(request, env, url, id);
    case 'reconfirm':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return reconfirmRoute(request, env, url, id);
    case 'reserve-request':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return reserveRequestRoute(request, env, url, id);
    case 'trade-in':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return tradeInRoute(request, env, url, id);
    case 'translate':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return translateRoute(request, env, url, id);
    default:
      return null;
  }
}
