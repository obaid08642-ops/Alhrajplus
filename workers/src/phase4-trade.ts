// Phase 4 remainder group B: inspections, buy-requests, barter,
// bundle + seller offers, rental + reservations (31 contract routes;
// the task brief's sub-counts sum to 28 because routes.json actually
// carries 8 buy-request routes and both bundle-preset routes --
// every route in these families is implemented here, see
// PHASE4_TRADE_ROUTES; group B is the single owner of
// inspection-template + bundle-preset x2 -- group C duplicates were
// removed at integration).
//
//   GET    /api/listings/{id}/inspection-template
//   POST   /api/listings/{id}/inspections
//   GET    /api/inspections/mine
//   GET|PUT /api/inspections/{id}
//   POST   /api/inspections/{id}/respond
//   POST|GET /api/buy-requests          GET /api/buy-requests/mine
//   DELETE /api/buy-requests/{id}       POST .../{id}/respond
//   GET    /api/buy-requests/{id}/matches
//   PUT    /api/buy-requests/{id}/alerts
//   POST   /api/buy-requests/{id}/close
//   GET    /api/barter/listings (public)  GET /api/barter/matches
//   GET    /api/barter/swap-chains
//   POST   /api/bundle-offers           GET /api/bundle-offers/mine
//   POST   /api/bundle-offers/{id}/respond
//   GET    /api/seller-offers/mine      POST /api/seller-offers/{id}/respond
//   PUT    /api/seller/bundle-preset
//   GET    /api/sellers/{id}/bundle-preset (public)
//   POST   /api/listings/{id}/rental-requests
//   GET    /api/rental-requests/mine
//   POST   /api/rental-requests/{id}/respond|handover|return
//   GET    /api/reservations/mine       POST /api/reservations/{id}/respond
//
// Isolation contract (same as Phase 2/4 chat): private surfaces use
// the ACCOUNT country; a differing client country is 409
// country_switch_required, never a silent move; foreign-country or
// non-party entities are indistinguishable 404s. The two public
// reads (barter browse, bundle preset) resolve explicit > cf >
// default and filter by that one country. Guests get 401
// auth_required on everything else.
//
// Owner model: direct classifieds only. Every flow records an
// agreement/intent for an OFFLINE deal -- no payment, escrow,
// shipping, deposit-holding or guarantee anywhere (views carry
// payment: 'offline_between_parties' / deposit_held_by_platform:
// false where money is mentioned). Money is integer minor units;
// legacy major-unit fields are mirrored in views for compatibility.
//
// Dedupe: creates accept a client_*_id (8..128); a retry with the
// same id + same payload replays the original row (200,
// idempotent_replay: true), the same id with a different payload is
// 409. One-open guards (bundle open_key, buy-response unique,
// rental period unique, seller-offer pending unique) are database
// partial uniques, and state transitions are single-statement
// claims (UPDATE ... WHERE status = <expected>), with rental
// accept / reservation accept additionally guarded by a NOT EXISTS
// overlap clause inside the same statement, so concurrent accepts
// cannot both win.
import { DEMO_LISTING_CODE, anyDemoListing, isDemoListing } from './demo-guard.ts';
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import {
  currencyForCountry, majorToMinor as isoMajorToMinor, minorToMajor,
} from './currency.mjs';
import {
  dbNotConfigured, isActor, optionalActor, readBody, requireActor,
  resolveRequestCountry, type Actor,
} from './listings-routes.ts';
import { dbForCountry, isSupportedCountry, normalizeArabic } from './logic.mjs';
import { maskContactInfo } from './jobs.mjs';

export const PHASE4_TRADE_ROUTES: readonly string[] = [
  'GET /api/listings/{listing_id}/inspection-template',
  'POST /api/listings/{listing_id}/inspections',
  'GET /api/inspections/mine',
  'GET /api/inspections/{inspection_id}',
  'PUT /api/inspections/{inspection_id}',
  'POST /api/inspections/{inspection_id}/respond',
  'POST /api/buy-requests',
  'GET /api/buy-requests',
  'GET /api/buy-requests/mine',
  'DELETE /api/buy-requests/{request_id}',
  'POST /api/buy-requests/{request_id}/respond',
  'GET /api/buy-requests/{request_id}/matches',
  'GET /api/buy-requests/{request_id}/responses',
  'PUT /api/buy-requests/{request_id}/alerts',
  'POST /api/buy-requests/{request_id}/close',
  'GET /api/barter/listings',
  'GET /api/barter/matches',
  'GET /api/barter/swap-chains',
  'POST /api/bundle-offers',
  'GET /api/bundle-offers/mine',
  'POST /api/bundle-offers/{bundle_id}/respond',
  'GET /api/seller-offers/mine',
  'POST /api/seller-offers/{offer_id}/respond',
  'PUT /api/seller/bundle-preset',
  'GET /api/sellers/{seller_id}/bundle-preset',
  'POST /api/listings/{listing_id}/rental-requests',
  'GET /api/rental-requests/mine',
  'POST /api/rental-requests/{rental_id}/respond',
  'POST /api/rental-requests/{rental_id}/handover',
  'POST /api/rental-requests/{rental_id}/return',
  'GET /api/reservations/mine',
  'POST /api/reservations/{reservation_id}/respond',
];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const iso = (ms: number): string => new Date(ms).toISOString();
const isoOrNull = (ms: number | null): string | null =>
  ms === null ? null : iso(ms);
const major = (minor: number | null, currency?: string | null):
  number | null => minor === null
    ? null : minorToMajor(minor, currency ?? 'SAR');

const validationError = (errors: string[]): Response =>
  errorJson(422, 'validation_error', 'validation_error', { errors });
const notFound = (what: string): Response =>
  errorJson(404, `${what}_not_found`, `${what}_not_found`);
const conflict = (code: string): Response => errorJson(409, code, code);
const forbidden = (code: string): Response => errorJson(403, code, code);

// Malformed-input guards (2026-12-22 audit): path/body ids, actor and
// helper results, DB row shapes and counts are never trusted verbatim.
// Caps preserve valid traffic (ids are uuid/slug sized in production);
// anything malformed fails closed (404/409/422/500) instead of being
// bound, echoed, or acted on. Direct classifieds only: no payment,
// escrow, shipping or guarantee is added or implied by these guards.
const INVISIBLE_RE =
  /[\u0000-\u0020\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const CTRL_RE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const CTRL_RE_G =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;
const cleanId = (raw: unknown, max = 128): string | null =>
  typeof raw === 'string' && raw.length >= 1 && raw.length <= max &&
  !INVISIBLE_RE.test(raw) && !raw.includes('/') && !raw.includes('\\')
    ? raw : null;
const COUNTRY_RE = /^[A-Z]{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const internalError = (): Response =>
  errorJson(500, 'internal_error', 'internal_error');
const isPlainObj = (raw: unknown): raw is Record<string, unknown> =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw);
const finiteNum = (raw: unknown): number | null =>
  typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
const boundedStr = (raw: unknown, max: number): raw is string =>
  typeof raw === 'string' && raw.length <= max;
const optBoundedStr = (raw: unknown, max: number): boolean =>
  raw === null || raw === undefined || boundedStr(raw, max);
const intIn = (raw: unknown, min: number, max: number): boolean =>
  typeof raw === 'number' && Number.isInteger(raw) && raw >= min && raw <= max;
// Epoch-ms timestamps: 0 .. 2100-01-01. Anything else would make
// iso() throw or echo nonsense years.
const tsOk = (raw: unknown): boolean => intIn(raw, 0, 4102444800000);
const optTsOk = (raw: unknown): boolean =>
  raw === null || raw === undefined || tsOk(raw);
const moneyOk = (raw: unknown): boolean => intIn(raw, 0, 1e14);
const optMoneyOk = (raw: unknown): boolean =>
  raw === null || raw === undefined || moneyOk(raw);
const flag01 = (raw: unknown): boolean =>
  raw === 0 || raw === 1 || raw === true || raw === false ||
  raw === null || raw === undefined;
const optCleanId = (raw: unknown, max = 128): boolean =>
  raw === null || raw === undefined || cleanId(raw, max) !== null;
/** Stored client dedupe id shape (internal spaces were allowed). */
const optClientId = (raw: unknown): boolean =>
  raw === null || raw === undefined ||
  (typeof raw === 'string' && raw.length >= 8 && raw.length <= 128 &&
    !CTRL_RE.test(raw) && !raw.includes('/') && !raw.includes('\\'));
const stripInvisible = (text: string): string =>
  text.replace(CTRL_RE_G, '');
/** maskContactInfo with containment: a throwing / non-string /
//  expanding helper result fails closed instead of being stored. */
function maskSafe(text: string): string {
  const masked: unknown = maskContactInfo(text);
  if (typeof masked !== 'string' || masked.length > text.length + 16) {
    throw new Error('internal_error');
  }
  return stripInvisible(masked);
}
/** COUNT(*) value: malformed counts fail closed as "limit reached". */
function countOf(row: unknown): number {
  const raw = isPlainObj(row) ? row.n : undefined;
  const n = typeof raw === 'bigint' ? Number(raw)
    : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0
    ? Math.trunc(n) : Number.POSITIVE_INFINITY;
}
/** D1 run() changes: BigInt/string/garbage zero is still zero. */
function changesOf(run: unknown): number {
  const raw = isPlainObj(run) && isPlainObj(run.meta)
    ? run.meta.changes : undefined;
  const n = typeof raw === 'bigint' ? Number(raw)
    : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n) && n > 0
    ? Math.trunc(n) : 0;
}
const safeRows = <T,>(raw: unknown, max: number): T[] =>
  Array.isArray(raw) ? (raw as T[]).slice(0, max) : [];
function actorSane(actor: Actor): boolean {
  return isPlainObj(actor) && isPlainObj(actor.user) &&
    cleanId(actor.user.id) !== null &&
    typeof actor.user.country_code === 'string' &&
    COUNTRY_RE.test(actor.user.country_code) &&
    boundedStr(actor.user.display_name, 200) &&
    isPlainObj(actor.db) &&
    typeof (actor.db as { prepare?: unknown }).prepare === 'function';
}
/** requireActor + isActor with containment: a null/malformed actor or
 *  a non-Response error fails closed instead of throwing or leaking. */
async function actorFor(
  request: Request, env: Env, action: string, path: string,
): Promise<Actor | { error: Response }> {
  const actor = await requireActor(request, env, action, path);
  let is = false;
  try { is = isActor(actor); } catch { is = false; }
  if (!is) {
    const err = (actor as { error?: unknown } | null)?.error;
    return { error: err instanceof Response ? err : internalError() };
  }
  return actorSane(actor as Actor)
    ? actor as Actor : { error: internalError() };
}
/** readBody with a content-length pre-check (never read a declared
 *  oversize body) and a plain-object shape check. */
async function bodyFor(
  request: Request,
): Promise<Record<string, unknown> | null> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > 65536) return null;
  const body: unknown = await readBody(request);
  return isPlainObj(body) ? body : null;
}
const countryValues = (body: Record<string, unknown>): unknown[] =>
  [body.country, body.country_code, body.cc];
/** resolveRequestCountry with shape containment for public reads. */
function resolvedCountry(
  request: Request, url: URL, env: Env,
): { country: string; explicit: boolean } | { error: Response } {
  const resolved: unknown = resolveRequestCountry(request, url, env);
  if (!isPlainObj(resolved)) return { error: internalError() };
  if ('error' in resolved) {
    return resolved.error instanceof Response
      ? { error: resolved.error } : { error: internalError() };
  }
  const country = resolved.country;
  if (typeof country !== 'string' || !COUNTRY_RE.test(country) ||
      !isSupportedCountry(country)) {
    return { error: internalError() };
  }
  return { country, explicit: resolved.explicit === true };
}
/** Public-read DB handle with shape containment. */
function publicDb(
  env: Env, country: string,
): { db: D1Database } | { error: Response } {
  const db: unknown = dbForCountry(env, country) ?? env.DB;
  if (!db) return { error: dbNotConfigured() };
  if (!isPlainObj(db) ||
      typeof (db as { prepare?: unknown }).prepare !== 'function') {
    return { error: internalError() };
  }
  return { db: db as unknown as D1Database };
}
function listingRowSane(row: unknown): row is ListingRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.seller_id) !== null &&
    cleanId(r.category_id) !== null && optCleanId(r.city_id) &&
    boundedStr(r.title, 500) && optBoundedStr(r.description, 10000) &&
    optBoundedStr(r.title_norm, 10000) &&
    optBoundedStr(r.desc_norm, 10000) && optMoneyOk(r.price_minor) &&
    typeof r.currency_code === 'string' &&
    CURRENCY_RE.test(r.currency_code) &&
    optBoundedStr(r.price_type, 32) && optBoundedStr(r.condition, 32) &&
    boundedStr(r.status, 32) && boundedStr(r.attrs_json, 65536) &&
    optTsOk(r.expires_at) && optTsOk(r.deleted_at) && tsOk(r.created_at) &&
    boundedStr(r.category_slug, 64) &&
    optBoundedStr(r.category_parent_slug, 64) &&
    optBoundedStr(r.city_slug, 64) && optBoundedStr(r.city_name, 200);
}
function inspectionRowSane(row: unknown): row is InspectionRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.listing_id) !== null &&
    boundedStr(r.listing_title, 500) && boundedStr(r.category_slug, 64) &&
    cleanId(r.seller_id) !== null && cleanId(r.buyer_id) !== null &&
    cleanId(r.creator_id) !== null && boundedStr(r.answers_json, 8192) &&
    boundedStr(r.notes, 2000) && boundedStr(r.status, 32) &&
    intIn(r.version, 1, 1000000) && boundedStr(r.content_hash, 256) &&
    boundedStr(r.signatures_json, 8192) &&
    optClientId(r.client_inspection_id) &&
    boundedStr(r.history_json, 65536) && optTsOk(r.completed_at) &&
    tsOk(r.expires_at) && tsOk(r.created_at) && tsOk(r.updated_at);
}
function buyRowSane(row: unknown): row is BuyRequestRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.user_id) !== null &&
    boundedStr(r.title, 500) && boundedStr(r.category_slug, 64) &&
    optBoundedStr(r.subcategory_slug, 64) &&
    boundedStr(r.keywords_json, 8192) && boundedStr(r.condition, 32) &&
    boundedStr(r.description, 10000) && optMoneyOk(r.budget_min_minor) &&
    optMoneyOk(r.budget_max_minor) &&
    typeof r.currency_code === 'string' &&
    CURRENCY_RE.test(r.currency_code) && boundedStr(r.city_name, 500) &&
    optCleanId(r.region_id) && optCleanId(r.city_id) &&
    optCleanId(r.district_id) && optCleanId(r.location_id) &&
    flag01(r.alerts_enabled) && boundedStr(r.status, 32) &&
    optClientId(r.client_request_id) && tsOk(r.expires_at) &&
    tsOk(r.created_at) && tsOk(r.updated_at);
}
function bundleRowSane(row: unknown): row is BundleRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.buyer_id) !== null &&
    cleanId(r.seller_id) !== null &&
    boundedStr(r.listing_ids_json, 4096) &&
    boundedStr(r.items_json, 16384) &&
    typeof r.currency_code === 'string' &&
    CURRENCY_RE.test(r.currency_code) && moneyOk(r.subtotal_minor) &&
    finiteNum(r.discount_percent) !== null &&
    (r.discount_percent as number) >= 0 &&
    (r.discount_percent as number) <= 100 &&
    (r.counter_discount_percent === null ||
      r.counter_discount_percent === undefined ||
      (finiteNum(r.counter_discount_percent) !== null &&
        (r.counter_discount_percent as number) >= 0 &&
        (r.counter_discount_percent as number) <= 100)) &&
    moneyOk(r.discount_amount_minor) && moneyOk(r.total_minor) &&
    optMoneyOk(r.agreed_total_minor) && boundedStr(r.message, 2000) &&
    boundedStr(r.status, 32) && optClientId(r.client_bundle_id) &&
    optBoundedStr(r.open_key, 256) &&
    boundedStr(r.history_json, 65536) && optTsOk(r.accepted_at) &&
    tsOk(r.expires_at) && tsOk(r.created_at) && tsOk(r.updated_at);
}
function sellerOfferRowSane(row: unknown): row is SellerOfferRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.listing_id) !== null &&
    boundedStr(r.listing_title, 500) && cleanId(r.seller_id) !== null &&
    cleanId(r.buyer_id) !== null && moneyOk(r.amount_minor) &&
    optMoneyOk(r.asking_price_minor) &&
    finiteNum(r.discount_percent) !== null &&
    (r.discount_percent as number) >= -1000 &&
    (r.discount_percent as number) <= 100 &&
    (r.currency_code === null || r.currency_code === undefined ||
      (typeof r.currency_code === 'string' &&
        CURRENCY_RE.test(r.currency_code))) &&
    boundedStr(r.message, 2000) && boundedStr(r.status, 32) &&
    boundedStr(r.source, 64) && optClientId(r.client_request_id) &&
    boundedStr(r.history_json, 65536) && tsOk(r.expires_at) &&
    tsOk(r.created_at) && tsOk(r.updated_at);
}
function rentalRowSane(row: unknown): row is RentalRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.listing_id) !== null &&
    boundedStr(r.listing_title, 500) && cleanId(r.renter_id) !== null &&
    cleanId(r.owner_id) !== null &&
    typeof r.start_date === 'string' && DATE_RE.test(r.start_date) &&
    typeof r.end_date === 'string' && DATE_RE.test(r.end_date) &&
    intIn(r.days, 1, 3660) && moneyOk(r.price_per_day_minor) &&
    intIn(r.total_estimate_minor, 0, 9e15) &&
    typeof r.currency_code === 'string' &&
    CURRENCY_RE.test(r.currency_code) &&
    optMoneyOk(r.deposit_amount_declared_minor) &&
    boundedStr(r.terms_json, 16384) && boundedStr(r.message, 2000) &&
    boundedStr(r.status, 32) &&
    boundedStr(r.handover_confirmations_json, 32768) &&
    boundedStr(r.return_confirmations_json, 32768) &&
    optClientId(r.client_rental_id) &&
    boundedStr(r.history_json, 65536) && tsOk(r.created_at) &&
    tsOk(r.updated_at);
}
function reservationRowSane(row: unknown): row is ReservationRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.listing_id) !== null &&
    boundedStr(r.listing_title, 500) && cleanId(r.buyer_id) !== null &&
    cleanId(r.seller_id) !== null &&
    finiteNum(r.hold_hours) !== null &&
    (r.hold_hours as number) > 0 && (r.hold_hours as number) <= 8760 &&
    boundedStr(r.message, 2000) && boundedStr(r.status, 32) &&
    boundedStr(r.history_json, 65536) && optTsOk(r.responded_at) &&
    tsOk(r.expires_at) && tsOk(r.created_at) && tsOk(r.updated_at);
}

function parseJson(raw: string | null | undefined): unknown {
  if (typeof raw !== 'string' || !raw || raw.length > 262144) return null;
  try { return JSON.parse(raw) as unknown; } catch { return null; }
}
function jsonObject(raw: string | null | undefined): Record<string, unknown> {
  const parsed = parseJson(raw);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed as Record<string, unknown> : {};
}
function jsonArray(raw: string | null | undefined): unknown[] {
  const parsed = parseJson(raw);
  return Array.isArray(parsed) ? parsed : [];
}
const str = (v: unknown): string =>
  typeof v === 'string' ? v.trim() : '';
const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** Optional client dedupe id: absent -> null, malformed -> 'invalid'. */
function clientId(body: Record<string, unknown>, field: string): string | null | 'invalid' {
  const raw = body[field];
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || raw.trim().length < 8 ||
      raw.trim().length > 128 || CTRL_RE.test(raw.trim()) ||
      raw.includes('/') || raw.includes('\\')) {
    return 'invalid';
  }
  return raw.trim();
}

/** Masked free text with a length cap; null when over the cap. */
function maskedText(raw: unknown, max: number): string | null {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') return null;
  const text = stripInvisible(raw).replace(/\s+/g, ' ').trim();
  if (text.length > max) return null;
  return text === '' ? '' : maskSafe(text);
}

/** Strict integer query param: absent -> fallback, garbage -> 'invalid'. */
function intParam(
  url: URL, name: string, fallback: number, min: number, max: number,
): number | 'invalid' {
  const values = url.searchParams.getAll(name)
    .map((v) => v.trim()).filter((v) => v !== '');
  if (values.length === 0) return fallback;
  if (values.some((v) => !/^-?\d+$/.test(v))) return 'invalid';
  const distinct = [...new Set(values.map((v) => Number(v)))];
  if (distinct.length > 1) return 'invalid';
  return Math.max(min, Math.min(max, distinct[0] ?? fallback));
}

function roleParam(url: URL): 'all' | 'buyer' | 'seller' | 'invalid' {
  const values = url.searchParams.getAll('role')
    .map((v) => v.trim().toLowerCase());
  const role = values[0] ?? 'all';
  if (values.some((v) => v !== role)) return 'invalid';
  return role === 'all' || role === 'buyer' || role === 'seller'
    ? role : 'invalid';
}

/** Private-surface country law: any client-supplied country that is
 *  not the account country is an error, never a silent switch. */
function countrySwitchError(actor: Actor, values: unknown[]): Response | null {
  for (const raw of values) {
    if (raw === undefined || raw === null || raw === '') continue;
    if (typeof raw !== 'string' && typeof raw !== 'number' &&
        typeof raw !== 'boolean') {
      return errorJson(400, 'country_unsupported', 'country_unsupported',
        { country: null });
    }
    if (String(raw).trim() === '') continue;
    const cc = String(raw).trim().toUpperCase();
    if (cc.length > 8 || CTRL_RE.test(cc)) {
      return errorJson(400, 'country_unsupported', 'country_unsupported',
        { country: null });
    }
    if (!isSupportedCountry(cc)) {
      return errorJson(400, 'country_unsupported', 'country_unsupported',
        { country: cc });
    }
    if (cc !== actor.user.country_code) {
      return errorJson(409, 'country_switch_required',
        'country_switch_required',
        { country: cc, account_country: actor.user.country_code });
    }
  }
  return null;
}
const queryCountries = (url: URL): string[] =>
  ['country', 'country_code', 'cc']
    .flatMap((name) => url.searchParams.getAll(name));

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}

interface HistoryEntry { action: string; by: string; at: string }
function historyOf(raw: string): HistoryEntry[] {
  return jsonArray(raw).filter(isRecord).slice(-100).map((h) => ({
    action: boundedStr(h.action, 64) ? h.action : '',
    by: boundedStr(h.by, 128) ? h.by : '',
    at: boundedStr(h.at, 64) ? h.at : '',
  }));
}
const appendHistory = (
  raw: string, action: string, by: string, now: number,
): string => JSON.stringify(
  [...historyOf(raw), { action, by, at: iso(now) }]);

/** Unified Phase 6 path: inbox + phone/web push with preferences,
 *  mutes, quiet hours and delivery logging. Before this, trade
 *  transitions (inspection, buy-request reply, bundle, rental,
 *  reservation) wrote the inbox row directly, so the counterparty
 *  never got a push unless they happened to open the app.
 *  Category 'transactional' is cap-exempt (direct-party); dedupe_key
 *  makes a retried transition notify once; from_user_id lets a
 *  recipient mute the sender. Never blocks the main write.
 *  Dynamic import: phase6 imports listings-routes (cycle guard,
 *  same pattern as phase5-admin / groupa). */
async function notify(
  env: Env, db: D1Database, recipientId: string, country: string,
  kind: string, entity: string, entityId: string, action: string,
  actorId: string, title: string, now: number,
  deepLink = '/adjacent',
): Promise<void> {
  try {
    const { notifyUser } = await import('./phase6-notifications.ts');
    await notifyUser(env, db, {
      userId: recipientId, country, kind, category: 'transactional',
      params: {
        entity, entity_id: entityId, sender_id: actorId,
        from_user_id: actorId,
        title: stripInvisible(title).slice(0, 80),
      },
      deepLink,
      dedupeKey: `${entity}:${entityId}:${action}:${recipientId}:${now}`,
    });
  } catch { /* inbox/push is best-effort; the row itself is the record */ }
}

async function blockedBetween(
  db: D1Database, a: string, b: string, country: string,
): Promise<boolean> {
  const row = await db.prepare(
    'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
    '((blocker_id = ? AND blocked_id = ?) OR ' +
    '(blocker_id = ? AND blocked_id = ?))',
  ).bind(country, a, b, b, a).first<{ x: number }>();
  return row !== null;
}
async function blockedIds(
  db: D1Database, userId: string, country: string,
): Promise<Set<string>> {
  const results = safeRows<{ blocker_id: string; blocked_id: string }>(
    (await db.prepare(
      'SELECT blocker_id, blocked_id FROM blocks WHERE country_code = ? ' +
      'AND (blocker_id = ? OR blocked_id = ?)',
    ).bind(country, userId, userId)
      .all<{ blocker_id: string; blocked_id: string }>())?.results, 10000);
  const out = new Set<string>();
  for (const r of results) {
    if (!isPlainObj(r)) continue;
    const other = r.blocker_id === userId ? r.blocked_id
      : r.blocked_id === userId ? r.blocker_id : null;
    if (other !== null && cleanId(other) !== null) out.add(other);
  }
  return out;
}

// --- listings ---------------------------------------------------------------

interface ListingRow {
  id: string; country_code: string; seller_id: string;
  category_id: string; city_id: string; title: string;
  description: string; title_norm: string; desc_norm: string;
  price_minor: number | null; currency_code: string;
  price_type: string; condition: string | null; status: string;
  attrs_json: string; expires_at: number | null; deleted_at: number | null;
  created_at: number; category_slug: string;
  category_parent_slug: string | null; city_slug: string | null;
  city_name: string | null;
}
const LISTING_SELECT =
  'SELECT l.id, l.country_code, l.seller_id, l.category_id, l.city_id, ' +
  'l.title, l.description, l.title_norm, l.desc_norm, l.price_minor, ' +
  'l.currency_code, l.price_type, l.condition, l.status, l.attrs_json, ' +
  'l.expires_at, l.deleted_at, l.created_at, c.slug AS category_slug, ' +
  'pc.slug AS category_parent_slug, loc.slug AS city_slug, ' +
  'loc.name_ar AS city_name FROM listings l ' +
  'JOIN categories c ON c.id = l.category_id AND c.country_code = l.country_code ' +
  'LEFT JOIN categories pc ON pc.id = c.parent_id AND pc.country_code = l.country_code ' +
  'LEFT JOIN locations loc ON loc.id = l.city_id AND loc.country_code = l.country_code ';

async function loadListing(
  db: D1Database, country: string, id: string,
): Promise<ListingRow | null> {
  const row: unknown = await db.prepare(
    `${LISTING_SELECT}WHERE l.id = ? AND l.country_code = ?`,
  ).bind(id, country).first<ListingRow>();
  return listingRowSane(row) && row.id === id &&
    row.country_code === country ? row : null;
}
const isPublicListing = (row: ListingRow, now: number): boolean =>
  row.status === 'active' && row.deleted_at === null &&
  (row.expires_at === null || row.expires_at > now);
const attrsOf = (row: ListingRow): Record<string, unknown> =>
  jsonObject(row.attrs_json);
const listingMode = (row: ListingRow): string => {
  const raw = attrsOf(row).listing_mode;
  if (raw === undefined || raw === null) return 'standard';
  const mode = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return SLUG_RE.test(mode) ? mode : 'unknown';
};
const wantSlug = (raw: unknown): string =>
  typeof raw === 'string' && SLUG_RE.test(raw.trim().toLowerCase())
    ? raw.trim().toLowerCase() : '';
/** Top-level category slug + subcategory slug for a listing row. */
function categoryOf(row: ListingRow): { category: string; subcategory: string | null } {
  if (row.category_parent_slug) {
    return { category: row.category_parent_slug, subcategory: row.category_slug };
  }
  const sub = wantSlug(attrsOf(row).subcategory);
  return {
    category: row.category_slug,
    subcategory: sub || null,
  };
}
function barterOf(row: ListingRow): Record<string, unknown> {
  const barter = attrsOf(row).barter;
  return isRecord(barter) ? barter : {};
}
/** Public card: never phone/contact, never seller-private attrs. */
function listingCard(row: ListingRow): Record<string, unknown> {
  const { category, subcategory } = categoryOf(row);
  const barter = barterOf(row);
  return {
    id: row.id, country_code: row.country_code, seller_id: row.seller_id,
    title: stripInvisible(row.title), price_minor: row.price_minor,
    price: major(row.price_minor, row.currency_code), currency_code: row.currency_code,
    category, subcategory, city_id: row.city_id,
    city: row.city_name ?? row.city_slug, condition: row.condition,
    listing_mode: listingMode(row),
    barter: listingMode(row) === 'barter' ? {
      want_category: wantSlug(barter.want_category) || null,
      want_subcategory: wantSlug(barter.want_subcategory) || null,
    } : null,
    status: row.status, created_at: iso(row.created_at),
  };
}

/** Category slug must exist as a top-level category in this country. */
async function validCategory(
  db: D1Database, country: string, slug: string,
): Promise<{ id: string } | null> {
  if (!SLUG_RE.test(slug)) return null;
  const row: unknown = await db.prepare(
    'SELECT id FROM categories WHERE country_code = ? AND slug = ? ' +
    'AND parent_id IS NULL AND is_active = 1',
  ).bind(country, slug).first<{ id: string }>();
  return isPlainObj(row) && cleanId(row.id) !== null
    ? { id: row.id as string } : null;
}
async function validSubcategory(
  db: D1Database, country: string, parentId: string, slug: string,
): Promise<boolean> {
  if (!SLUG_RE.test(slug) || cleanId(parentId) === null) return false;
  const row: unknown = await db.prepare(
    'SELECT id FROM categories WHERE country_code = ? AND slug = ? ' +
    'AND parent_id = ? AND is_active = 1',
  ).bind(country, slug, parentId).first<{ id: string }>();
  return isPlainObj(row) && cleanId(row.id) !== null;
}

/** Is there a live reservation hold on this listing by someone else? */
async function reservedByOther(
  db: D1Database, country: string, listingId: string, userId: string,
  now: number,
): Promise<boolean> {
  const row = await db.prepare(
    'SELECT 1 AS x FROM listing_reservations WHERE listing_id = ? ' +
    "AND country_code = ? AND status = 'reserved' AND expires_at > ? " +
    'AND buyer_id <> ?',
  ).bind(listingId, country, now, userId).first<{ x: number }>();
  return row !== null;
}

// --- inspections ------------------------------------------------------------
// Templates ported from legacy novel2.INSPECTION_TEMPLATES (labels are
// the i18n keys; label_en is the fallback). Deliberately short: a
// meetup checklist nobody finishes is worse than a short one both
// parties actually sign.
type TemplateItem = readonly [key: string, labelAr: string, labelEn: string];
const INSPECTION_TEMPLATES: Record<string, readonly TemplateItem[]> = {
  cars: [
    ['papers_match', 'أوراق السيارة مطابقة للبائع ورقم الهيكل', 'Papers match the seller and VIN'],
    ['engine_start', 'تشغيل المحرك دون أصوات أو دخان غير طبيعي', 'Engine starts without abnormal noise or smoke'],
    ['gearbox', 'ناقل الحركة يعمل بسلاسة في كل الغيارات', 'Gearbox shifts smoothly through all gears'],
    ['body_paint', 'فحص الهيكل والدهان والحوادث الظاهرة', 'Body, paint and visible accident damage checked'],
    ['tyres_brakes', 'الإطارات والفرامل بحالة آمنة', 'Tyres and brakes in safe condition'],
    ['ac_electrics', 'المكيف والكهرباء والعدادات تعمل', 'AC, electrics and gauges work'],
  ],
  phones: [
    ['imei_match', 'رقم IMEI مطابق للعلبة أو الفاتورة', 'IMEI matches the box or invoice'],
    ['screen', 'الشاشة سليمة دون كسور أو بقع', 'Screen intact, no cracks or spots'],
    ['battery', 'صحة البطارية مقبولة ومعروضة في الإعدادات', 'Battery health acceptable and shown in settings'],
    ['cameras', 'الكاميرات والسماعات والميكروفون تعمل', 'Cameras, speakers and microphone work'],
    ['unlocked_reset', 'الهاتف مفتوح وممسوح من حساب المالك', 'Phone unlocked and removed from owner\'s account'],
  ],
  electronics: [
    ['powers_on', 'الجهاز يعمل ويقلع بشكل طبيعي', 'Device powers on and boots normally'],
    ['screen_display', 'الشاشة والعرض دون عيوب ظاهرة', 'Screen/display has no visible defects'],
    ['ports_buttons', 'المنافذ والأزرار كلها تعمل', 'All ports and buttons work'],
    ['accessories', 'الملحقات المتفق عليها موجودة', 'Agreed accessories are present'],
    ['serial_match', 'الرقم التسلسلي مطابق للفاتورة', 'Serial number matches the invoice'],
  ],
  realestate: [
    ['deed_match', 'الصك أو العقد مطابق للعقار والمالك', 'Deed/contract matches the property and owner'],
    ['rooms_area', 'الغرف والمساحة مطابقة للإعلان', 'Rooms and area match the listing'],
    ['water_electric', 'الماء والكهرباء والصرف تعمل', 'Water, electricity and drainage work'],
    ['leaks_cracks', 'لا تسريبات أو تشققات ظاهرة', 'No visible leaks or cracks'],
    ['boundaries', 'الحدود والمواقف والمداخل واضحة', 'Boundaries, parking and entrances are clear'],
  ],
  furniture: [
    ['structure', 'الهيكل ثابت دون كسور أو اهتزاز', 'Frame solid, no breaks or wobble'],
    ['surface', 'السطح والقماش دون بقع أو تمزق ظاهر', 'Surface/fabric has no visible stains or tears'],
    ['parts_complete', 'كل القطع والبراغي موجودة', 'All parts and fittings present'],
    ['dimensions', 'المقاسات مطابقة للإعلان', 'Dimensions match the listing'],
  ],
  generic: [
    ['as_described', 'السلعة مطابقة لوصف الإعلان وصوره', 'Item matches the listing description and photos'],
    ['works', 'السلعة تعمل أو تؤدي غرضها كما هو معلن', 'Item works / serves its stated purpose'],
    ['no_hidden_damage', 'لا عيوب خفية ظاهرة عند الفحص', 'No hidden defects visible on inspection'],
    ['accessories', 'الملحقات المتفق عليها موجودة', 'Agreed accessories are present'],
  ],
};
const TEMPLATE_ALIASES: Record<string, string> = {
  equipment: 'electronics', games: 'electronics', sports: 'generic',
  kids: 'generic', personal: 'generic', beauty_health: 'generic',
  livestock: 'generic', business: 'generic', garden: 'generic',
  books: 'generic', food: 'generic', tickets_events: 'generic',
  vehicles: 'cars', cars_vehicles: 'cars', mobile: 'phones',
  mobiles: 'phones', 'real-estate': 'realestate', property: 'realestate',
};
const INSPECTION_ANSWERS = ['pass', 'fail', 'na'] as const;
const INSPECTION_TTL_MS = 14 * DAY_MS;
const INSPECTION_MAX_OPEN = 10;

function inspectionTemplate(category: string): Record<string, unknown> {
  const rawCat = category.trim().toLowerCase();
  const cat = SLUG_RE.test(rawCat) ? rawCat : 'generic';
  const key = Object.hasOwn(INSPECTION_TEMPLATES, cat) ? cat
    : Object.hasOwn(TEMPLATE_ALIASES, cat)
      ? (TEMPLATE_ALIASES[cat] ?? 'generic') : 'generic';
  return {
    category: cat || 'generic', template: key,
    items: (INSPECTION_TEMPLATES[key] ?? []).map(([k, ar, en]) => ({
      key: k, label_ar: ar, label_en: en,
    })),
    answers: [...INSPECTION_ANSWERS],
  };
}
/** Every template item answered pass/fail/na; unknown keys rejected
 *  so a client cannot smuggle extra signed text. */
function validateAnswers(
  category: string, raw: unknown,
): Record<string, string> | null {
  if (!isRecord(raw) || Object.keys(raw).length > 20) return null;
  const template = inspectionTemplate(category);
  const items = template.items as { key: string }[];
  const allowed = items.map((i) => i.key).sort();
  if (Object.keys(raw).sort().join(',') !== allowed.join(',')) return null;
  const out: Record<string, string> = {};
  for (const key of allowed) {
    if (typeof raw[key] !== 'string') return null;
    const value = (raw[key] as string).trim().toLowerCase();
    if (!(INSPECTION_ANSWERS as readonly string[]).includes(value)) return null;
    out[key] = value;
  }
  return out;
}
const inspectionHash = (
  listingId: string, category: string,
  answers: Record<string, string>, notes: string,
): Promise<string> => sha256Hex(JSON.stringify({
  answers, category, listing_id: listingId, notes,
}));

interface InspectionRow {
  id: string; country_code: string; listing_id: string;
  listing_title: string; category_slug: string; seller_id: string;
  buyer_id: string; creator_id: string; answers_json: string;
  notes: string; status: string; version: number; content_hash: string;
  signatures_json: string; client_inspection_id: string | null;
  history_json: string; completed_at: number | null; expires_at: number;
  created_at: number; updated_at: number;
}
function inspectionView(row: InspectionRow, viewerId: string): Record<string, unknown> {
  const signatures = jsonObject(row.signatures_json);
  const publicSigs: Record<string, unknown> = {};
  for (const uid of [row.seller_id, row.buyer_id]) {
    if (!Object.hasOwn(signatures, uid)) continue;
    const sig = signatures[uid];
    const s = isRecord(sig) ? sig : {};
    publicSigs[uid] = {
      signed_at: boundedStr(s.signed_at, 64) ? s.signed_at : null,
      version: intIn(s.version, 1, 1000000) ? s.version : null,
    };
  }
  const answersRaw = jsonObject(row.answers_json);
  const answers: Record<string, string> = {};
  for (const [k, v] of Object.entries(answersRaw)) {
    if (SLUG_RE.test(k) && typeof v === 'string' &&
        (INSPECTION_ANSWERS as readonly string[]).includes(v)) {
      answers[k] = v;
    }
  }
  return {
    id: row.id, country_code: row.country_code, listing_id: row.listing_id,
    listing_title: stripInvisible(row.listing_title),
    category: row.category_slug,
    template: inspectionTemplate(row.category_slug),
    seller_id: row.seller_id, buyer_id: row.buyer_id,
    creator_id: row.creator_id,
    role: row.seller_id === viewerId ? 'seller' : 'buyer',
    answers, notes: stripInvisible(row.notes),
    status: row.status, version: row.version,
    content_hash: row.content_hash,
    signed_by: Object.keys(publicSigs).sort(),
    my_signed: Object.hasOwn(publicSigs, viewerId), signatures: publicSigs,
    // Honest label: in-app acknowledgement, not a legal e-signature.
    signature_kind: 'in_app_acknowledgement',
    history: historyOf(row.history_json),
    completed_at: isoOrNull(row.completed_at),
    expires_at: iso(row.expires_at),
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
}
async function loadInspection(
  actor: Actor, id: string,
): Promise<InspectionRow | null> {
  const row: unknown = await actor.db.prepare(
    'SELECT * FROM inspection_checklists WHERE id = ? AND country_code = ?',
  ).bind(id, actor.user.country_code).first<InspectionRow>();
  if (!inspectionRowSane(row) || row.id !== id ||
      row.country_code !== actor.user.country_code ||
      (row.seller_id !== actor.user.id && row.buyer_id !== actor.user.id)) {
    return null;
  }
  return expireInspection(actor.db, row, Date.now());
}
async function expireInspection(
  db: D1Database, row: InspectionRow, now: number,
): Promise<InspectionRow> {
  if (row.status !== 'pending_signatures' || row.expires_at > now) return row;
  const res = await db.prepare(
    "UPDATE inspection_checklists SET status = 'expired', " +
    'version = version + 1, updated_at = ? WHERE id = ? ' +
    "AND status = 'pending_signatures' AND version = ?",
  ).bind(now, row.id, row.version).run();
  return changesOf(res) > 0
    ? { ...row, status: 'expired', version: row.version + 1, updated_at: now }
    : row;
}
function signedPatch(
  row: Pick<InspectionRow, 'seller_id' | 'buyer_id' | 'version' | 'content_hash' | 'signatures_json'>,
  userId: string, now: number,
): Promise<{ signaturesJson: string; completed: boolean }> {
  return sha256Hex(
    `inspection:${userId}:${row.version}:${row.content_hash}:${iso(now)}`,
  ).then((signatureHash) => {
    const signatures: Record<string, unknown> =
      Object.assign(Object.create(null), jsonObject(row.signatures_json));
    signatures[userId] = {
      signed_at: iso(now), version: row.version,
      content_hash: row.content_hash, signature_hash: signatureHash,
    };
    return {
      signaturesJson: JSON.stringify(signatures),
      completed: Object.hasOwn(signatures, row.seller_id) &&
        Object.hasOwn(signatures, row.buyer_id),
    };
  });
}

async function inspectionTemplateRoute(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'viewings', `/api/listings/${listingId}/inspection-template`);
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(actor, queryCountries(url));
  if (switchError) return switchError;
  const listing = await loadListing(actor.db, actor.user.country_code, listingId);
  const now = Date.now();
  if (!listing || listing.deleted_at !== null ||
      !(listing.seller_id === actor.user.id || isPublicListing(listing, now) ||
        ['active', 'paused', 'sold'].includes(listing.status))) {
    return notFound('listing');
  }
  return jsonNoStore({
    listing_id: listingId, country_code: actor.user.country_code,
    ...inspectionTemplate(categoryOf(listing).category),
  });
}

async function createInspectionRoute(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'viewings', `/api/listings/${listingId}/inspections`);
  if (!isActor(actor)) return actor.error;
  const body = await bodyFor(request);
  if (!body) return validationError(['body_object']);
  const switchError = countrySwitchError(
    actor, [...queryCountries(url), ...countryValues(body)]);
  if (switchError) return switchError;
  const country = actor.user.country_code;
  const now = Date.now();
  const client = clientId(body, 'client_inspection_id');
  if (client === 'invalid') return validationError(['client_inspection_id']);
  const counterpartyId = str(body.counterparty_id);
  if (cleanId(counterpartyId, 120) === null) {
    return validationError(['counterparty_id']);
  }
  const notes = maskedText(body.notes, 500);
  if (notes === null) return validationError(['notes']);
  if (client) {
    const replay = await actor.db.prepare(
      'SELECT * FROM inspection_checklists WHERE creator_id = ? ' +
      'AND client_inspection_id = ? AND country_code = ?',
    ).bind(actor.user.id, client, country).first<InspectionRow>();
    if (replay) {
      if (!inspectionRowSane(replay) ||
          replay.creator_id !== actor.user.id ||
          replay.client_inspection_id !== client ||
          replay.country_code !== country) {
        return conflict('client_inspection_id_conflict');
      }
      const other = replay.seller_id === actor.user.id
        ? replay.buyer_id : replay.seller_id;
      if (replay.listing_id !== listingId || other !== counterpartyId) {
        return conflict('client_inspection_id_conflict');
      }
      return jsonNoStore({
        ...inspectionView(await expireInspection(actor.db, replay, now), actor.user.id),
        idempotent_replay: true,
      });
    }
  }
  const listing = await loadListing(actor.db, country, listingId);
  if (!listing || listing.deleted_at !== null ||
      !['active', 'paused', 'sold'].includes(listing.status)) {
    return notFound('listing');
  }
  if (await isDemoListing(actor.db, country, listingId)) {
    return forbidden(DEMO_LISTING_CODE);
  }
  if (listingMode(listing) !== 'standard') {
    return conflict('inspection_not_applicable');
  }
  const category = categoryOf(listing).category;
  const answers = validateAnswers(category, body.answers ?? {});
  if (!answers) return validationError(['inspection_answers']);
  const sellerId = listing.seller_id;
  let buyerId: string;
  if (actor.user.id === sellerId) {
    buyerId = counterpartyId;
  } else {
    if (counterpartyId !== sellerId) return validationError(['counterparty_id']);
    buyerId = actor.user.id;
  }
  if (!buyerId || buyerId === sellerId) return validationError(['counterparty_id']);
  const otherId = actor.user.id === sellerId ? buyerId : sellerId;
  const other = await actor.db.prepare(
    'SELECT id FROM users WHERE id = ? AND country_code = ? ' +
    "AND status = 'active' AND deleted_at IS NULL",
  ).bind(otherId, country).first<{ id: string }>();
  if (!isPlainObj(other) || other.id !== otherId) return notFound('counterparty');
  if (await blockedBetween(actor.db, sellerId, buyerId, country)) {
    return forbidden('interaction_blocked');
  }
  // Count only pending checklists the mine list can show: rows
  // whose other party is blocked (hidden there) or banned/deleted
  // cannot be signed or surfaced to resolve, so counting them
  // filled the open cap until expiry with an empty-looking list.
  const open = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM inspection_checklists i ' +
    'JOIN users o ON o.id = CASE WHEN i.seller_id = ? ' +
    'THEN i.buyer_id ELSE i.seller_id END ' +
    'AND o.country_code = i.country_code ' +
    "AND o.status = 'active' AND o.deleted_at IS NULL " +
    'WHERE i.country_code = ? AND i.status = ? ' +
    'AND i.expires_at > ? AND (i.seller_id = ? OR i.buyer_id = ?) ' +
    'AND NOT EXISTS (SELECT 1 FROM blocks b ' +
    'WHERE b.country_code = i.country_code ' +
    'AND ((b.blocker_id = ? AND b.blocked_id = o.id) ' +
    'OR (b.blocker_id = o.id AND b.blocked_id = ?)))',
  ).bind(actor.user.id, country, 'pending_signatures', now,
    actor.user.id, actor.user.id, actor.user.id, actor.user.id)
    .first<{ n: number }>();
  if (countOf(open) >= INSPECTION_MAX_OPEN) {
    return errorJson(422, 'inspection_open_limit', 'inspection_open_limit');
  }
  const contentHash = await inspectionHash(listingId, category, answers, notes);
  const row: InspectionRow = {
    id: crypto.randomUUID(), country_code: country, listing_id: listingId,
    listing_title: listing.title.slice(0, 120), category_slug: category,
    seller_id: sellerId, buyer_id: buyerId, creator_id: actor.user.id,
    answers_json: JSON.stringify(answers), notes,
    status: 'pending_signatures', version: 1, content_hash: contentHash,
    signatures_json: '{}', client_inspection_id: client,
    history_json: JSON.stringify([{ action: 'create', by: actor.user.id, at: iso(now) }]),
    completed_at: null, expires_at: now + INSPECTION_TTL_MS,
    created_at: now, updated_at: now,
  };
  const signed = await signedPatch(row, actor.user.id, now);
  row.signatures_json = signed.signaturesJson;
  try {
    await actor.db.prepare(
      'INSERT INTO inspection_checklists (id, country_code, listing_id, ' +
      'listing_title, category_slug, seller_id, buyer_id, creator_id, ' +
      'answers_json, notes, status, version, content_hash, signatures_json, ' +
      'client_inspection_id, history_json, completed_at, expires_at, ' +
      'created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).bind(
      row.id, country, listingId, row.listing_title, category, sellerId,
      buyerId, actor.user.id, row.answers_json, notes, row.status, 1,
      contentHash, row.signatures_json, client, row.history_json, null,
      row.expires_at, now, now,
    ).run();
  } catch {
    return conflict('inspection_already_exists');
  }
  await notify(env, actor.db, otherId, country, 'inspection_checklist',
    'inspection_checklist', row.id, 'create', actor.user.id, listing.title, now);
  return jsonNoStore(inspectionView(row, actor.user.id), 201);
}

async function myInspectionsRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await actorFor(request, env, 'viewings', '/api/inspections/mine');
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(actor, queryCountries(url));
  if (switchError) return switchError;
  const limit = intParam(url, 'limit', 50, 1, 100);
  if (limit === 'invalid') return validationError(['limit']);
  const country = actor.user.country_code;
  const results = safeRows<InspectionRow>((await actor.db.prepare(
    'SELECT * FROM inspection_checklists WHERE country_code = ? ' +
    'AND (seller_id = ? OR buyer_id = ?) ' +
    'ORDER BY created_at DESC, id DESC LIMIT ?',
  ).bind(country, actor.user.id, actor.user.id, limit)
    .all<InspectionRow>())?.results, limit);
  const blocked = await blockedIds(actor.db, actor.user.id, country);
  const now = Date.now();
  const items: Record<string, unknown>[] = [];
  for (const row of results) {
    if (!inspectionRowSane(row) || row.country_code !== country ||
        (row.seller_id !== actor.user.id && row.buyer_id !== actor.user.id)) {
      continue;
    }
    const other = row.seller_id === actor.user.id ? row.buyer_id : row.seller_id;
    if (blocked.has(other)) continue;
    items.push(inspectionView(await expireInspection(actor.db, row, now), actor.user.id));
  }
  return jsonNoStore({ items, country_code: country });
}

async function getInspectionRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(request, env, 'viewings', `/api/inspections/${id}`);
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(actor, queryCountries(url));
  if (switchError) return switchError;
  const row = await loadInspection(actor, id);
  if (!row) return notFound('inspection');
  return jsonNoStore(inspectionView(row, actor.user.id));
}

async function editInspectionRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(request, env, 'viewings', `/api/inspections/${id}`);
  if (!isActor(actor)) return actor.error;
  const body = await bodyFor(request);
  if (!body) return validationError(['body_object']);
  const switchError = countrySwitchError(
    actor, [...queryCountries(url), ...countryValues(body)]);
  if (switchError) return switchError;
  const row = await loadInspection(actor, id);
  if (!row) return notFound('inspection');
  if (row.status !== 'pending_signatures') {
    return conflict('inspection_invalid_transition');
  }
  const answers = validateAnswers(row.category_slug, body.answers ?? {});
  if (!answers) return validationError(['inspection_answers']);
  const notes = maskedText(body.notes, 500);
  if (notes === null) return validationError(['notes']);
  const now = Date.now();
  const contentHash = await inspectionHash(row.listing_id, row.category_slug, answers, notes);
  // Edit = new version signed only by the editor; the other party's
  // old signature is discarded, never carried over.
  const draft = {
    ...row, version: row.version + 1, content_hash: contentHash,
    signatures_json: '{}',
  };
  const signed = await signedPatch(draft, actor.user.id, now);
  const history = appendHistory(row.history_json, 'edit', actor.user.id, now);
  const res = await actor.db.prepare(
    'UPDATE inspection_checklists SET answers_json = ?, notes = ?, ' +
    'content_hash = ?, signatures_json = ?, history_json = ?, ' +
    'version = version + 1, updated_at = ? WHERE id = ? AND country_code = ? ' +
    "AND status = 'pending_signatures' AND version = ?",
  ).bind(
    JSON.stringify(answers), notes, contentHash, signed.signaturesJson,
    history, now, id, actor.user.country_code, row.version,
  ).run();
  if (changesOf(res) === 0) return conflict('state_changed');
  const updated: InspectionRow = {
    ...draft, answers_json: JSON.stringify(answers), notes,
    signatures_json: signed.signaturesJson, history_json: history,
    updated_at: now,
  };
  const other = row.seller_id === actor.user.id ? row.buyer_id : row.seller_id;
  await notify(env, actor.db, other, actor.user.country_code, 'inspection_checklist',
    'inspection_checklist', id, 'edit', actor.user.id, row.listing_title, now);
  return jsonNoStore(inspectionView(updated, actor.user.id));
}

async function respondInspectionRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'viewings', `/api/inspections/${id}/respond`);
  if (!isActor(actor)) return actor.error;
  const body = await bodyFor(request);
  if (!body) return validationError(['body_object']);
  const switchError = countrySwitchError(
    actor, [...queryCountries(url), ...countryValues(body)]);
  if (switchError) return switchError;
  const action = str(body.action).toLowerCase();
  if (!['sign', 'reject', 'cancel'].includes(action)) {
    return validationError(['action']);
  }
  const row = await loadInspection(actor, id);
  if (!row) return notFound('inspection');
  if (row.status !== 'pending_signatures') {
    return conflict('inspection_invalid_transition');
  }
  const now = Date.now();
  const signatures = jsonObject(row.signatures_json);
  let status = row.status;
  let signaturesJson = row.signatures_json;
  let completedAt: number | null = row.completed_at;
  if (action === 'sign') {
    if (Object.hasOwn(signatures, actor.user.id)) {
      // Idempotent re-sign of the same version.
      return jsonNoStore({ ...inspectionView(row, actor.user.id), idempotent_replay: true });
    }
    // Sign exactly what was shown: version + hash must match.
    if (body.version !== row.version || body.content_hash !== row.content_hash) {
      return conflict('inspection_version_changed');
    }
    const signed = await signedPatch(row, actor.user.id, now);
    signaturesJson = signed.signaturesJson;
    if (signed.completed) { status = 'completed'; completedAt = now; }
  } else if (action === 'reject') {
    if (Object.hasOwn(signatures, actor.user.id)) return forbidden('inspection_already_signed');
    status = 'rejected';
  } else {
    if (row.creator_id !== actor.user.id) return forbidden('inspection_creator_only');
    status = 'cancelled';
  }
  const history = appendHistory(row.history_json, action, actor.user.id, now);
  const res = await actor.db.prepare(
    'UPDATE inspection_checklists SET status = ?, signatures_json = ?, ' +
    'completed_at = ?, history_json = ?, version = version + 1, ' +
    'updated_at = ? WHERE id = ? AND country_code = ? ' +
    "AND status = 'pending_signatures' AND version = ?",
  ).bind(
    status, signaturesJson, completedAt, history, now, id,
    actor.user.country_code, row.version,
  ).run();
  if (changesOf(res) === 0) return conflict('state_changed');
  const updated: InspectionRow = {
    ...row, status, signatures_json: signaturesJson,
    completed_at: completedAt, history_json: history,
    version: row.version + 1, updated_at: now,
  };
  const other = row.seller_id === actor.user.id ? row.buyer_id : row.seller_id;
  await notify(env, actor.db, other, actor.user.country_code, 'inspection_checklist',
    'inspection_checklist', id, action, actor.user.id, row.listing_title, now);
  return jsonNoStore(inspectionView(updated, actor.user.id));
}

// --- buy requests -----------------------------------------------------------

interface BuyRequestRow {
  id: string; country_code: string; user_id: string; title: string;
  category_slug: string; subcategory_slug: string | null;
  keywords_json: string; condition: string; description: string;
  budget_min_minor: number | null; budget_max_minor: number | null;
  currency_code: string; city_name: string; region_id: string | null;
  city_id: string | null; district_id: string | null;
  location_id: string | null; alerts_enabled: number; status: string;
  client_request_id: string | null; expires_at: number;
  created_at: number; updated_at: number;
}
const buyEffectiveStatus = (row: BuyRequestRow, now: number): string =>
  row.status === 'open' && row.expires_at <= now ? 'expired' : row.status;

function buyRequestView(
  row: BuyRequestRow, viewerId: string | null, now: number,
): Record<string, unknown> {
  // Allowlist + masking on read too (legacy rows included); the
  // alert preference is the owner's private setting.
  const keywords = jsonArray(row.keywords_json)
    .filter((k): k is string => typeof k === 'string' && k.length <= 128)
    .map((k) => maskSafe(k)).slice(0, 8);
  const out: Record<string, unknown> = {
    id: row.id, user_id: row.user_id,
    title: maskSafe(row.title),
    category: row.category_slug, subcategory: row.subcategory_slug,
    keywords, condition: row.condition,
    description: maskSafe(row.description),
    budget_min_minor: row.budget_min_minor,
    budget_max_minor: row.budget_max_minor,
    budget_min: major(row.budget_min_minor, row.currency_code),
    budget_max: major(row.budget_max_minor, row.currency_code),
    currency_code: row.currency_code,
    city: maskSafe(row.city_name),
    region_id: row.region_id, city_id: row.city_id,
    district_id: row.district_id, location_id: row.location_id,
    country_code: row.country_code,
    status: buyEffectiveStatus(row, now),
    expires_at: iso(row.expires_at),
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
  if (viewerId !== null && row.user_id === viewerId) {
    out.alerts_enabled = row.alerts_enabled === 1;
  }
  return out;
}

/** Money input: *_minor integer wins, else legacy major number. */
function moneyMinor(
  body: Record<string, unknown>, minorField: string, majorField: string,
  currency?: string,
): number | null | 'invalid' {
  const minorRaw = body[minorField];
  if (minorRaw !== undefined && minorRaw !== null) {
    return typeof minorRaw === 'number' && Number.isInteger(minorRaw) &&
      minorRaw >= 0 && minorRaw <= 1e14 ? minorRaw : 'invalid';
  }
  const majorRaw = body[majorField];
  if (majorRaw === undefined || majorRaw === null) return null;
  if (typeof majorRaw !== 'number' || !Number.isFinite(majorRaw) ||
      majorRaw < 0 || majorRaw > 1e12) return 'invalid';
  return isoMajorToMinor(majorRaw, currency ?? 'SAR') ?? 'invalid';
}

/** Score a listing against a wanted post; null = no match. Hard
 *  gates mirror legacy wanted_match: same category (+subcategory
 *  when pinned), budget window, pinned city, known condition,
 *  at least one keyword hit when keywords are set. */
function wantedMatch(
  req: BuyRequestRow, listing: ListingRow,
): { score: number; hits: string[] } | null {
  if (listing.seller_id === req.user_id) return null;
  const { category, subcategory } = categoryOf(listing);
  if (category !== req.category_slug) return null;
  if (req.subcategory_slug && subcategory !== req.subcategory_slug) return null;
  if (req.budget_max_minor !== null &&
      (listing.price_minor === null || listing.price_minor > req.budget_max_minor)) {
    return null;
  }
  if (req.budget_min_minor !== null && listing.price_minor !== null &&
      listing.price_minor < req.budget_min_minor) return null;
  if (req.city_id && listing.city_id !== req.city_id) return null;
  if (req.condition === 'new' || req.condition === 'used') {
    const known: Record<string, string> = {
      new: 'new', used: 'used', refurbished: 'used',
    };
    const mapped = listing.condition &&
      Object.hasOwn(known, listing.condition)
      ? known[listing.condition] : undefined;
    if (mapped && mapped !== req.condition) return null;
  }
  const keywords = jsonArray(req.keywords_json)
    .filter((k): k is string => typeof k === 'string' && k.length <= 60)
    .slice(0, 16);
  const haystack = `${listing.title_norm} ${listing.desc_norm}`;
  const hits = keywords.filter((k) => {
    const needle: unknown = normalizeArabic(k);
    return typeof needle === 'string' && needle.length >= 2 &&
      needle.length <= 128 && haystack.includes(needle);
  });
  if (keywords.length > 0 && hits.length === 0) return null;
  let score = 50 + hits.length * 10;
  if (req.subcategory_slug) score += 10;
  if (req.city_id) score += 10;
  if (req.condition !== 'any' && listing.condition) score += 5;
  return { score, hits };
}

/** Silent backfill on create: existing inventory shows in /matches
 *  without a push (only genuinely new listings alert, Phase 6). */
async function backfillMatches(
  db: D1Database, req: BuyRequestRow, now: number,
): Promise<void> {
  const results = safeRows<ListingRow>((await db.prepare(
    `${LISTING_SELECT}WHERE l.country_code = ? AND l.status = 'active' ` +
    'AND l.deleted_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
    'AND l.created_at >= ? AND l.seller_id <> ? ' +
    'ORDER BY l.created_at DESC LIMIT 500',
  ).bind(req.country_code, now, now - 30 * DAY_MS, req.user_id)
    .all<ListingRow>())?.results, 500);
  let made = 0;
  for (const listing of results) {
    if (made >= 100) break;
    if (!listingRowSane(listing) ||
        listing.country_code !== req.country_code ||
        !isPublicListing(listing, now)) continue;
    const match = wantedMatch(req, listing);
    if (!match) continue;
    const matchId = crypto.randomUUID();
    const matchBinds = [
      matchId, req.country_code, req.id, req.user_id,
      listing.id, stripInvisible(listing.title).slice(0, 120),
      listing.price_minor,
      match.score, JSON.stringify(match.hits), now,
    ];
    let res: unknown;
    try {
      // notified_at stamped: backfill stays silent (S15/0058).
      res = await db.prepare(
        'INSERT OR IGNORE INTO buy_request_matches (id, country_code, ' +
        'request_id, owner_id, listing_id, listing_title, price_minor, ' +
        'score, keyword_hits_json, status, created_at, notified_at) ' +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)",
      ).bind(...matchBinds, now).run();
    } catch {
      // Pre-0058 DB during the migration window: legacy insert.
      res = await db.prepare(
        'INSERT OR IGNORE INTO buy_request_matches (id, country_code, ' +
        'request_id, owner_id, listing_id, listing_title, price_minor, ' +
        'score, keyword_hits_json, status, created_at) ' +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)",
      ).bind(...matchBinds).run().catch(() => null);
    }
    if (changesOf(res) > 0) made += 1;
  }
}

async function createBuyRequestRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await actorFor(request, env, 'publish', '/api/buy-requests');
  if (!isActor(actor)) return actor.error;
  const body = await bodyFor(request);
  if (!body) return validationError(['body_object']);
  const switchError = countrySwitchError(
    actor, [...queryCountries(url), ...countryValues(body)]);
  if (switchError) return switchError;
  const country = actor.user.country_code;
  const now = Date.now();
  const client = clientId(body, 'client_request_id');
  if (client === 'invalid') return validationError(['client_request_id']);
  const titleRaw = str(body.title);
  if (titleRaw.length < 3 || titleRaw.length > 160) {
    return validationError(['title']);
  }
  const title = maskSafe(titleRaw);
  const categorySlug = str(body.category).toLowerCase();
  const category = await validCategory(actor.db, country, categorySlug);
  if (!category) return validationError(['category']);
  let subcategorySlug: string | null = null;
  if (str(body.subcategory)) {
    subcategorySlug = str(body.subcategory).toLowerCase();
    if (!(await validSubcategory(actor.db, country, category.id, subcategorySlug))) {
      return validationError(['subcategory']);
    }
  }
  const description = maskedText(body.description, 4000) ?? null;
  if (description === null) return validationError(['description']);
  const budgetMin = moneyMinor(body, 'budget_min_minor', 'budget_min',
    actor.user.country_code);
  const budgetMax = moneyMinor(body, 'budget_max_minor', 'budget_max',
    actor.user.country_code);
  if (budgetMin === 'invalid' || budgetMax === 'invalid') {
    return validationError(['budget']);
  }
  if (budgetMin !== null && budgetMax !== null && budgetMin > budgetMax) {
    return validationError(['budget_range']);
  }
  const condition = str(body.condition || 'any').toLowerCase();
  if (!['new', 'used', 'any'].includes(condition)) {
    return validationError(['condition']);
  }
  let keywords: string[] = [];
  if (body.keywords !== undefined) {
    if (!Array.isArray(body.keywords) || body.keywords.length > 16 ||
        body.keywords.some((k) => typeof k !== 'string' || k.trim().length > 60)) {
      return validationError(['keywords']);
    }
    keywords = [...new Set(body.keywords
      .map((k) => maskSafe((k as string).trim()))
      .filter((k) => k.length >= 2 && k.length <= 64))];
  }
  const cityName = maskedText(body.city, 120);
  if (cityName === null) return validationError(['city']);
  const locationIds: Record<string, string | null> = {};
  for (const field of ['region_id', 'city_id', 'district_id', 'location_id']) {
    const value = str(body[field]) || null;
    if (value) {
      if (cleanId(value) === null) return validationError([field]);
      const loc: unknown = await actor.db.prepare(
        'SELECT id FROM locations WHERE id = ? AND country_code = ? AND is_active = 1',
      ).bind(value, country).first<{ id: string }>();
      if (!isPlainObj(loc) || loc.id !== value) {
        return validationError([field]);
      }
    }
    locationIds[field] = value;
  }
  let expiresAt = now + 30 * DAY_MS;
  if (body.expires_at !== undefined && body.expires_at !== null && body.expires_at !== '') {
    const parsed = typeof body.expires_at === 'number' &&
        Number.isInteger(body.expires_at)
      ? body.expires_at
      : typeof body.expires_at === 'string' && body.expires_at.length <= 64
        ? Date.parse(body.expires_at) : NaN;
    if (!Number.isFinite(parsed) || parsed <= now || parsed > now + 90 * DAY_MS) {
      return validationError(['expires_at']);
    }
    expiresAt = parsed;
  }
  if (body.alerts_enabled !== undefined && typeof body.alerts_enabled !== 'boolean') {
    return validationError(['alerts_enabled']);
  }
  if (client) {
    const replay = await actor.db.prepare(
      'SELECT * FROM buy_requests WHERE user_id = ? AND client_request_id = ? ' +
      'AND country_code = ?',
    ).bind(actor.user.id, client, country).first<BuyRequestRow>();
    if (replay) {
      if (!buyRowSane(replay) || replay.user_id !== actor.user.id ||
          replay.client_request_id !== client ||
          replay.country_code !== country) {
        return conflict('client_request_id_conflict');
      }
      if (replay.title !== title || replay.category_slug !== categorySlug) {
        return conflict('client_request_id_conflict');
      }
      return jsonNoStore({
        ...buyRequestView(replay, actor.user.id, now), idempotent_replay: true,
      });
    }
  }
  // Demand-capture dedupe: the zero-result CTAs (web + mobile) make
  // re-tapping "post a buy request" for the same words easy, and a
  // second identical open request only splits seller responses and
  // alerts. An exact match (title/category/subcategory/condition/
  // city/budget) returns the existing open request instead of
  // creating a twin; any differing field still creates a new one.
  const duplicate = await actor.db.prepare(
    'SELECT * FROM buy_requests WHERE user_id = ? AND country_code = ? ' +
    "AND status = 'open' AND expires_at > ? " +
    'AND LOWER(TRIM(title)) = LOWER(TRIM(?)) AND category_slug = ? ' +
    'AND subcategory_slug IS ? AND condition = ? ' +
    'AND COALESCE(city_name, \'\') = ? ' +
    'AND budget_min_minor IS ? AND budget_max_minor IS ? ' +
    'ORDER BY created_at ASC, id ASC LIMIT 1',
  ).bind(
    actor.user.id, country, now, title, categorySlug, subcategorySlug,
    condition, cityName, budgetMin, budgetMax,
  ).first<BuyRequestRow>();
  if (duplicate) {
    if (!buyRowSane(duplicate) || duplicate.user_id !== actor.user.id ||
        duplicate.country_code !== country) {
      return conflict('buy_request_duplicate_conflict');
    }
    return jsonNoStore({
      ...buyRequestView(duplicate, actor.user.id, now), duplicate: true,
    });
  }
  const open = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM buy_requests WHERE user_id = ? ' +
    "AND country_code = ? AND status = 'open' AND expires_at > ?",
  ).bind(actor.user.id, country, now).first<{ n: number }>();
  if (countOf(open) >= 20) {
    return errorJson(422, 'buy_request_open_limit', 'buy_request_open_limit');
  }
  // The 7 supported countries each have exactly one currency
  // (currency.mjs COUNTRY_CURRENCY, mirrored by the countries seed).
  // Never write the ISO no-currency code into a real row: it
  // poisons minor-unit scaling and price display downstream. An
  // unmapped country here is a config error, answered honestly.
  const currencyCode = currencyForCountry(country);
  if (!currencyCode) return dbNotConfigured();
  const row: BuyRequestRow = {
    id: crypto.randomUUID(), country_code: country, user_id: actor.user.id,
    title, category_slug: categorySlug, subcategory_slug: subcategorySlug,
    keywords_json: JSON.stringify(keywords), condition,
    description: description ?? '', budget_min_minor: budgetMin,
    budget_max_minor: budgetMax,
    currency_code: currencyCode,
    city_name: cityName, region_id: locationIds.region_id ?? null,
    city_id: locationIds.city_id ?? null,
    district_id: locationIds.district_id ?? null,
    location_id: locationIds.location_id ?? null,
    alerts_enabled: body.alerts_enabled === false ? 0 : 1,
    status: 'open', client_request_id: client, expires_at: expiresAt,
    created_at: now, updated_at: now,
  };
  try {
    await actor.db.prepare(
      'INSERT INTO buy_requests (id, country_code, user_id, title, ' +
      'category_slug, subcategory_slug, keywords_json, condition, ' +
      'description, budget_min_minor, budget_max_minor, currency_code, ' +
      'city_name, region_id, city_id, district_id, location_id, ' +
      'alerts_enabled, status, client_request_id, expires_at, created_at, ' +
      'updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).bind(
      row.id, country, row.user_id, title, categorySlug, subcategorySlug,
      row.keywords_json, condition, row.description, budgetMin, budgetMax,
      row.currency_code, cityName, row.region_id, row.city_id,
      row.district_id, row.location_id, row.alerts_enabled, 'open', client,
      expiresAt, now, now,
    ).run();
  } catch {
    return conflict('buy_request_already_exists');
  }
  await backfillMatches(actor.db, row, now);
  return jsonNoStore(buyRequestView(row, actor.user.id, now), 201);
}

async function listBuyRequestsRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await actorFor(request, env, 'publish', '/api/buy-requests');
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(actor, queryCountries(url));
  if (switchError) return switchError;
  const limit = intParam(url, 'limit', 50, 1, 200);
  const offset = intParam(url, 'offset', 0, 0, 10000);
  if (limit === 'invalid' || offset === 'invalid') {
    return validationError(['limit_offset']);
  }
  const country = actor.user.country_code;
  const now = Date.now();
  const clauses = [
    'country_code = ?', "status = 'open'", 'expires_at > ?',
  ];
  const binds: unknown[] = [country, now];
  const categorySlug = str(url.searchParams.get('category')).toLowerCase();
  if (categorySlug) {
    if (!(await validCategory(actor.db, country, categorySlug))) {
      return validationError(['category']);
    }
    clauses.push('category_slug = ?');
    binds.push(categorySlug);
  }
  const city = str(url.searchParams.get('city'));
  if (city.length > 128 || CTRL_RE.test(city)) {
    return validationError(['city']);
  }
  if (city) {
    clauses.push('(city_name = ? OR city_id = ?)');
    binds.push(city, city);
  }
  const blocked = await blockedIds(actor.db, actor.user.id, country);
  const results = safeRows<BuyRequestRow>((await actor.db.prepare(
    `SELECT * FROM buy_requests WHERE ${clauses.join(' AND ')} ` +
    'ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?',
  ).bind(...binds, limit, offset).all<BuyRequestRow>())?.results, limit);
  // Legacy shape: bare array.
  return jsonNoStore(results
    .filter((r) => buyRowSane(r) && r.country_code === country &&
      r.status === 'open' && r.expires_at > now && !blocked.has(r.user_id))
    .map((r) => buyRequestView(r, null, now)));
}

async function myBuyRequestsRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await actorFor(request, env, 'publish', '/api/buy-requests/mine');
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(actor, queryCountries(url));
  if (switchError) return switchError;
  const limit = intParam(url, 'limit', 200, 1, 200);
  const offset = intParam(url, 'offset', 0, 0, 10000);
  if (limit === 'invalid' || offset === 'invalid') {
    return validationError(['limit_offset']);
  }
  const now = Date.now();
  const results = safeRows<BuyRequestRow>((await actor.db.prepare(
    'SELECT * FROM buy_requests WHERE user_id = ? AND country_code = ? ' +
    'ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?',
  ).bind(actor.user.id, actor.user.country_code, limit, offset)
    .all<BuyRequestRow>())?.results, limit);
  return jsonNoStore(results
    .filter((r) => buyRowSane(r) && r.user_id === actor.user.id &&
      r.country_code === actor.user.country_code)
    .map((r) => buyRequestView(r, actor.user.id, now)));
}

async function loadBuyRequest(
  actor: Actor, id: string,
): Promise<BuyRequestRow | null> {
  const row: unknown = await actor.db.prepare(
    'SELECT * FROM buy_requests WHERE id = ? AND country_code = ?',
  ).bind(id, actor.user.country_code).first<BuyRequestRow>();
  return buyRowSane(row) && row.id === id &&
    row.country_code === actor.user.country_code ? row : null;
}

async function deleteBuyRequestRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/buy-requests/${id}`);
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(actor, queryCountries(url));
  if (switchError) return switchError;
  const res = await actor.db.prepare(
    'DELETE FROM buy_requests WHERE id = ? AND user_id = ? AND country_code = ?',
  ).bind(id, actor.user.id, actor.user.country_code).run();
  if (changesOf(res) === 0) return notFound('buy_request');
  // Responses + matches cascade with the request row.
  return jsonNoStore({ success: true, id });
}

async function respondBuyRequestRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/buy-requests/${id}/respond`);
  if (!isActor(actor)) return actor.error;
  const body = await bodyFor(request);
  if (!body) return validationError(['body_object']);
  const switchError = countrySwitchError(
    actor, [...queryCountries(url), ...countryValues(body)]);
  if (switchError) return switchError;
  const country = actor.user.country_code;
  const now = Date.now();
  const client = clientId(body, 'client_response_id');
  if (client === 'invalid') return validationError(['client_response_id']);
  const messageRaw = str(body.message);
  if (messageRaw.length < 1 || messageRaw.length > 2000) {
    return validationError(['message']);
  }
  const message = maskSafe(messageRaw);
  const listingId = str(body.listing_id) || null;
  if (listingId !== null && cleanId(listingId) === null) {
    return validationError(['listing_id']);
  }
  if (client) {
    const replay = await actor.db.prepare(
      'SELECT * FROM buy_request_responses WHERE responder_id = ? ' +
      'AND client_response_id = ? AND country_code = ?',
    ).bind(actor.user.id, client, country).first<Record<string, unknown>>();
    if (replay) {
      if (!isPlainObj(replay) || cleanId(replay.id) === null ||
          replay.responder_id !== actor.user.id ||
          replay.client_response_id !== client ||
          replay.country_code !== country ||
          !optCleanId(replay.listing_id) ||
          !boundedStr(replay.message, 4000) ||
          !boundedStr(replay.status, 32) || !tsOk(replay.created_at)) {
        return conflict('client_response_id_conflict');
      }
      if (replay.request_id !== id || replay.message !== message) {
        return conflict('client_response_id_conflict');
      }
      return jsonNoStore({
        id: replay.id, request_id: id, responder_id: actor.user.id,
        listing_id: replay.listing_id, message: replay.message,
        country_code: country, status: replay.status,
        created_at: iso(Number(replay.created_at)), idempotent_replay: true,
      });
    }
  }
  const req = await loadBuyRequest(actor, id);
  if (!req) return notFound('buy_request');
  if (buyEffectiveStatus(req, now) !== 'open') {
    return conflict('buy_request_not_open');
  }
  if (req.user_id === actor.user.id) return validationError(['own_buy_request']);
  if (await blockedBetween(actor.db, actor.user.id, req.user_id, country)) {
    return forbidden('interaction_blocked');
  }
  if (listingId) {
    const listing = await loadListing(actor.db, country, listingId);
    if (!listing || !isPublicListing(listing, now)) return notFound('listing');
    if (listing.seller_id !== actor.user.id) {
      return forbidden('listing_not_owned');
    }
    if (await isDemoListing(actor.db, country, listingId)) {
      return forbidden(DEMO_LISTING_CODE);
    }
  }
  // Count only responses the owner can actually see: responders
  // since banned/deleted, or blocked with the owner, are filtered
  // out of the owner's list, so counting them filled the response
  // cap with invisible rows no one could clear.
  const count = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM buy_request_responses r ' +
    'JOIN users u ON u.id = r.responder_id ' +
    'AND u.country_code = r.country_code ' +
    "AND u.status = 'active' AND u.deleted_at IS NULL " +
    'WHERE r.request_id = ? AND r.country_code = ? ' +
    'AND NOT EXISTS (SELECT 1 FROM blocks b ' +
    'WHERE b.country_code = r.country_code ' +
    'AND ((b.blocker_id = ? AND b.blocked_id = r.responder_id) ' +
    'OR (b.blocker_id = r.responder_id AND b.blocked_id = ?)))',
  ).bind(id, country, req.user_id, req.user_id).first<{ n: number }>();
  if (countOf(count) >= 200) {
    return errorJson(422, 'buy_request_response_limit', 'buy_request_response_limit');
  }
  const responseId = crypto.randomUUID();
  try {
    await actor.db.prepare(
      'INSERT INTO buy_request_responses (id, country_code, request_id, ' +
      'responder_id, listing_id, message, status, client_response_id, ' +
      "created_at) VALUES (?, ?, ?, ?, ?, ?, 'sent', ?, ?)",
    ).bind(responseId, country, id, actor.user.id, listingId, message, client, now).run();
  } catch {
    // Unique (request_id, responder_id): one response per responder.
    return conflict('buy_request_already_responded');
  }
  await notify(env, actor.db, req.user_id, country, 'buy_request_response',
    'buy_request', id, 'respond', actor.user.id, req.title, now,
    `/buy-requests?request=${id}`);
  return jsonNoStore({
    id: responseId, request_id: id, responder_id: actor.user.id,
    listing_id: listingId, message, country_code: country,
    status: 'sent', created_at: iso(now),
  }, 201);
}

async function buyRequestMatchesRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/buy-requests/${id}/matches`);
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(actor, queryCountries(url));
  if (switchError) return switchError;
  const limit = intParam(url, 'limit', 50, 1, 100);
  if (limit === 'invalid') return validationError(['limit']);
  const country = actor.user.country_code;
  const req = await loadBuyRequest(actor, id);
  if (!req || req.user_id !== actor.user.id) return notFound('buy_request');
  const results = safeRows<Record<string, unknown>>(
    (await actor.db.prepare(
      'SELECT * FROM buy_request_matches WHERE request_id = ? ' +
      'AND country_code = ? ORDER BY score DESC, created_at DESC LIMIT ?',
    ).bind(id, country, limit)
      .all<Record<string, unknown>>())?.results, limit);
  const now = Date.now();
  const items: Record<string, unknown>[] = [];
  for (const row of results) {
    if (!isPlainObj(row) || cleanId(row.id) === null ||
        row.request_id !== id || cleanId(row.listing_id) === null ||
        !boundedStr(row.listing_title, 500) ||
        !optMoneyOk(row.price_minor) ||
        finiteNum(row.score) === null ||
        !boundedStr(row.keyword_hits_json, 4096) ||
        !boundedStr(row.status, 32) || !tsOk(row.created_at)) continue;
    const listing = await loadListing(
      actor.db, country, row.listing_id as string);
    // Drop matches whose listing is no longer public in this market.
    if (!listing || !isPublicListing(listing, now)) continue;
    items.push({
      id: row.id, request_id: id, listing_id: row.listing_id,
      listing_title: stripInvisible(row.listing_title as string),
      price_minor: row.price_minor, price: major(row.price_minor as number | null, listing.currency_code),
      score: row.score,
      keyword_hits: jsonArray(row.keyword_hits_json as string)
        .filter((k): k is string => typeof k === 'string' && k.length <= 60)
        .slice(0, 16),
      status: row.status, created_at: iso(Number(row.created_at)),
      listing: listingCard(listing),
    });
  }
  if (items.length) {
    try {
      const { attachFullCards } = await import('./s15-engagement.ts');
      const cards = items
        .map((item) => item.listing)
        .filter((v): v is Record<string, unknown> => isPlainObj(v));
      if (cards.length) await attachFullCards(env, actor.db, country, cards);
    } catch { /* base card stands */ }
  }
  return jsonNoStore({ items, country_code: country });
}

/** Owner reads seller responses (S15 P0: replies were write-only).
 *  A responder may read back only their own response. Blocked
 *  responders disappear for the owner, same as the market list. */
async function buyRequestResponsesRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/buy-requests/${id}/responses`);
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(actor, queryCountries(url));
  if (switchError) return switchError;
  const limit = intParam(url, 'limit', 50, 1, 200);
  const offset = intParam(url, 'offset', 0, 0, 10000);
  if (limit === 'invalid' || offset === 'invalid') {
    return validationError(['limit_offset']);
  }
  const country = actor.user.country_code;
  const req = await loadBuyRequest(actor, id);
  if (!req) return notFound('buy_request');
  const isOwner = req.user_id === actor.user.id;
  const blocked = isOwner
    ? await blockedIds(actor.db, actor.user.id, country)
    : new Set<string>();
  // Total must match the items filter below: blocked responders
  // are skipped there, so counting them made total exceed every
  // page the owner could ever see (broken has-more/pagination).
  const totalRow: unknown = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM buy_request_responses r ' +
    'WHERE r.request_id = ? AND r.country_code = ?' +
    (isOwner
      ? ' AND NOT EXISTS (SELECT 1 FROM blocks b ' +
        'WHERE b.country_code = r.country_code ' +
        'AND ((b.blocker_id = ? AND b.blocked_id = r.responder_id) ' +
        'OR (b.blocker_id = r.responder_id AND b.blocked_id = ?)))'
      : ' AND r.responder_id = ?'),
  ).bind(...(isOwner
    ? [id, country, actor.user.id, actor.user.id]
    : [id, country, actor.user.id]))
    .first();
  const results = safeRows<Record<string, unknown>>(
    (await actor.db.prepare(
      'SELECT r.*, u.display_name AS responder_name ' +
      'FROM buy_request_responses r ' +
      'JOIN users u ON u.id = r.responder_id ' +
      'WHERE r.request_id = ? AND r.country_code = ?' +
      (isOwner ? '' : ' AND r.responder_id = ?') +
      ' ORDER BY r.created_at DESC, r.id DESC LIMIT ? OFFSET ?',
    ).bind(...(isOwner
      ? [id, country, limit, offset]
      : [id, country, actor.user.id, limit, offset]))
      .all<Record<string, unknown>>())?.results, limit);
  const now = Date.now();
  const items: Record<string, unknown>[] = [];
  for (const row of results) {
    if (!isPlainObj(row) || cleanId(row.id) === null ||
        row.request_id !== id || cleanId(row.responder_id) === null ||
        !boundedStr(row.message, 4000) ||
        !boundedStr(row.status, 32) || !tsOk(row.created_at)) continue;
    if (blocked.has(row.responder_id as string)) continue;
    let listing: Record<string, unknown> | null = null;
    if (cleanId(row.listing_id) !== null) {
      const found = await loadListing(
        actor.db, country, row.listing_id as string);
      if (found && isPublicListing(found, now)) {
        listing = listingCard(found);
      }
    }
    items.push({
      id: row.id, request_id: id,
      responder_id: row.responder_id,
      responder_name: boundedStr(row.responder_name, 200)
        ? stripInvisible(row.responder_name as string) : null,
      listing_id: row.listing_id ?? null, listing,
      message: stripInvisible(row.message as string),
      status: row.status, created_at: iso(Number(row.created_at)),
      chat_path: `/chat?to=${row.responder_id}`,
    });
  }
  if (items.length) {
    try {
      const { attachFullCards } = await import('./s15-engagement.ts');
      const cards = items
        .map((item) => item.listing)
        .filter((v): v is Record<string, unknown> => isPlainObj(v));
      if (cards.length) await attachFullCards(env, actor.db, country, cards);
    } catch { /* cards keep the base projection */ }
  }
  return jsonNoStore({
    items, request_id: id, country_code: country,
    limit, offset,
    total: isPlainObj(totalRow) && typeof totalRow.n === 'number'
      ? totalRow.n : items.length,
  });
}

async function buyRequestAlertsRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/buy-requests/${id}/alerts`);
  if (!isActor(actor)) return actor.error;
  const body = await bodyFor(request);
  if (!body || typeof body.alerts_enabled !== 'boolean') {
    return validationError(['alerts_enabled']);
  }
  const switchError = countrySwitchError(
    actor, [...queryCountries(url), ...countryValues(body)]);
  if (switchError) return switchError;
  const res = await actor.db.prepare(
    'UPDATE buy_requests SET alerts_enabled = ?, updated_at = ? ' +
    'WHERE id = ? AND user_id = ? AND country_code = ?',
  ).bind(
    body.alerts_enabled ? 1 : 0, Date.now(), id, actor.user.id,
    actor.user.country_code,
  ).run();
  if (changesOf(res) === 0) return notFound('buy_request');
  return jsonNoStore({ id, alerts_enabled: body.alerts_enabled });
}

async function closeBuyRequestRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/buy-requests/${id}/close`);
  if (!isActor(actor)) return actor.error;
  const body = (await bodyFor(request)) ?? {};
  const switchError = countrySwitchError(
    actor, [...queryCountries(url), ...countryValues(body)]);
  if (switchError) return switchError;
  const now = Date.now();
  const res = await actor.db.prepare(
    "UPDATE buy_requests SET status = 'closed', updated_at = ? " +
    'WHERE id = ? AND user_id = ? AND country_code = ? ' +
    "AND status = 'open' AND expires_at > ?",
  ).bind(now, id, actor.user.id, actor.user.country_code, now).run();
  if (changesOf(res) === 0) return notFound('buy_request');
  return jsonNoStore({ id, status: 'closed' });
}

// --- barter -----------------------------------------------------------------
// Read surfaces over listings.attrs_json (listing_mode='barter',
// barter.want_category / want_subcategory). No barter table: a swap
// is agreed in chat and completed offline like every other deal.

async function barterListingsRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const resolved = resolvedCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const country = resolved.country;
  const dbResult = publicDb(env, country);
  if ('error' in dbResult) return dbResult.error;
  const db = dbResult.db;
  const limit = intParam(url, 'limit', 20, 1, 20);
  if (limit === 'invalid') return validationError(['limit']);
  const have = str(url.searchParams.get('have_category')).toLowerCase();
  const want = str(url.searchParams.get('want_category')).toLowerCase();
  const city = str(url.searchParams.get('city'));
  if (have && !(await validCategory(db, country, have))) {
    return validationError(['have_category']);
  }
  if (want && !(await validCategory(db, country, want))) {
    return validationError(['want_category']);
  }
  const now = Date.now();
  const results = safeRows<ListingRow>((await db.prepare(
    `${LISTING_SELECT}WHERE l.country_code = ? AND l.status = 'active' ` +
    'AND l.deleted_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
    'ORDER BY l.created_at DESC, l.id DESC LIMIT 500',
  ).bind(country, now).all<ListingRow>())?.results, 500);
  const viewerRaw: unknown = await optionalActor(request, env);
  if (viewerRaw !== null && viewerRaw !== undefined &&
      !actorSane(viewerRaw as Actor)) return internalError();
  const viewer = (viewerRaw ?? null) as Actor | null;
  const blocked = viewer && viewer.user.country_code === country
    ? await blockedIds(db, viewer.user.id, country) : new Set<string>();
  const items = results
    .filter((row) => listingRowSane(row) && row.country_code === country &&
      isPublicListing(row, now))
    .filter((row) => listingMode(row) === 'barter')
    .filter((row) => !blocked.has(row.seller_id))
    .filter((row) => !have || categoryOf(row).category === have)
    .filter((row) => !want || wantSlug(barterOf(row).want_category) === want)
    .filter((row) => !city || row.city_id === city ||
      row.city_slug === city || row.city_name === city)
    .slice(0, limit)
    .map(listingCard);
  return json(
    { items, total: items.length, country_code: country }, 200,
    resolved.explicit
      ? { 'cache-control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600', 'x-country-code': country }
      : { 'cache-control': 'private, max-age=60', 'x-country-code': country },
  );
}

async function barterMatchesRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await actorFor(request, env, 'publish', '/api/barter/matches');
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(actor, queryCountries(url));
  if (switchError) return switchError;
  const limit = intParam(url, 'limit', 20, 1, 20);
  if (limit === 'invalid') return validationError(['limit']);
  const country = actor.user.country_code;
  let have = str(url.searchParams.get('have_category')).toLowerCase();
  let want = str(url.searchParams.get('want_category')).toLowerCase();
  const listingId = str(url.searchParams.get('listing_id'));
  let mySub: string | null = null;
  let wantSub: string | null = null;
  let myCity: string | null = null;
  if (listingId && cleanId(listingId) === null) return notFound('listing');
  if (listingId) {
    const own = await loadListing(actor.db, country, listingId);
    if (!own || own.seller_id !== actor.user.id || listingMode(own) !== 'barter') {
      return notFound('listing');
    }
    const cats = categoryOf(own);
    have = cats.category;
    mySub = cats.subcategory;
    myCity = own.city_id;
    const barter = barterOf(own);
    want = wantSlug(barter.want_category);
    wantSub = wantSlug(barter.want_subcategory) || null;
  }
  if (!(await validCategory(actor.db, country, have)) ||
      !(await validCategory(actor.db, country, want))) {
    return validationError(['have_category', 'want_category']);
  }
  const now = Date.now();
  const results = safeRows<ListingRow>((await actor.db.prepare(
    `${LISTING_SELECT}WHERE l.country_code = ? AND l.status = 'active' ` +
    'AND l.deleted_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
    'AND l.seller_id <> ? ORDER BY l.created_at DESC, l.id DESC LIMIT 500',
  ).bind(country, now, actor.user.id).all<ListingRow>())?.results, 500);
  const blocked = await blockedIds(actor.db, actor.user.id, country);
  const scored = results
    .filter((row) => listingRowSane(row) && row.country_code === country &&
      isPublicListing(row, now) && row.seller_id !== actor.user.id)
    .filter((row) => listingMode(row) === 'barter')
    .filter((row) => row.id !== listingId && !blocked.has(row.seller_id))
    .filter((row) => categoryOf(row).category === want)
    .filter((row) => wantSlug(barterOf(row).want_category) === have)
    .map((row) => {
      const reasons = ['category_swap'];
      const barter = barterOf(row);
      if (wantSub && categoryOf(row).subcategory === wantSub) {
        reasons.push('want_subcategory_match');
      }
      if (mySub && wantSlug(barter.want_subcategory) === mySub) {
        reasons.push('have_subcategory_match');
      }
      if (myCity && row.city_id === myCity) reasons.push('same_city');
      return {
        ...listingCard(row), match_reasons: reasons,
        match_score: reasons.length, _created: row.created_at,
      };
    })
    .sort((a, b) => b.match_score - a.match_score || b._created - a._created)
    .slice(0, limit)
    .map(({ _created, ...rest }) => rest);
  return jsonNoStore({
    items: scored, total: scored.length, country_code: country,
    have_category: have, want_category: want,
  });
}

async function barterSwapChainsRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await actorFor(request, env, 'publish', '/api/barter/swap-chains');
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(actor, queryCountries(url));
  if (switchError) return switchError;
  const listingId = str(url.searchParams.get('listing_id'));
  if (cleanId(listingId) === null) return validationError(['listing_id']);
  const country = actor.user.country_code;
  const own = await loadListing(actor.db, country, listingId);
  if (!own || own.seller_id !== actor.user.id) return notFound('listing');
  const have = categoryOf(own).category;
  const want = wantSlug(barterOf(own).want_category);
  if (listingMode(own) !== 'barter' || !want) {
    return validationError(['barter_listing']);
  }
  const now = Date.now();
  const results = safeRows<ListingRow>((await actor.db.prepare(
    `${LISTING_SELECT}WHERE l.country_code = ? AND l.status = 'active' ` +
    'AND l.deleted_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
    'AND l.seller_id <> ? ORDER BY l.created_at DESC LIMIT 500',
  ).bind(country, now, actor.user.id).all<ListingRow>())?.results, 500);
  const blocked = await blockedIds(actor.db, actor.user.id, country);
  const rows = results.filter((row) =>
    listingRowSane(row) && row.country_code === country &&
    isPublicListing(row, now) && row.seller_id !== actor.user.id &&
    listingMode(row) === 'barter' && !blocked.has(row.seller_id) &&
    wantSlug(barterOf(row).want_category) !== '');
  // Triple swap A(me) -> B -> C -> A; direct 2-swaps live on
  // /barter/matches and are excluded here (legacy novel3 rule).
  const chains: Record<string, unknown>[] = [];
  for (const b of rows) {
    if (categoryOf(b).category !== want) continue;
    const midWant = wantSlug(barterOf(b).want_category);
    if (midWant === have) continue;
    for (const c of rows) {
      if (c.seller_id === b.seller_id) continue;
      if (categoryOf(c).category !== midWant) continue;
      if (wantSlug(barterOf(c).want_category) !== have) continue;
      chains.push({
        legs: [
          { from: 'me', to_listing_id: b.id, category: have },
          { from_listing_id: b.id, to_listing_id: c.id, category: midWant },
          { from_listing_id: c.id, to: 'me', category: want },
        ],
        listing_ids: [b.id, c.id],
        listings: [b, c].map((row) => ({
          id: row.id, title: stripInvisible(row.title),
          category: categoryOf(row).category,
          city: row.city_name ?? row.city_slug,
        })),
        same_city: b.city_id === c.city_id,
      });
      if (chains.length >= 20) break;
    }
    if (chains.length >= 20) break;
  }
  chains.sort((a, b) => Number(b.same_city) - Number(a.same_city));
  return jsonNoStore({ chains, country_code: country });
}

// --- bundle offers ----------------------------------------------------------

interface BundleRow {
  id: string; country_code: string; buyer_id: string; seller_id: string;
  listing_ids_json: string; items_json: string; currency_code: string;
  subtotal_minor: number; discount_percent: number;
  counter_discount_percent: number | null; discount_amount_minor: number;
  total_minor: number; agreed_total_minor: number | null; message: string;
  status: string; client_bundle_id: string | null; open_key: string;
  history_json: string; accepted_at: number | null; expires_at: number;
  created_at: number; updated_at: number;
}
function bundleView(row: BundleRow, viewerId: string): Record<string, unknown> {
  return {
    id: row.id, country_code: row.country_code, buyer_id: row.buyer_id,
    seller_id: row.seller_id,
    role: row.seller_id === viewerId ? 'seller' : 'buyer',
    listing_ids: jsonArray(row.listing_ids_json)
      .filter((i): i is string => cleanId(i) !== null).slice(0, 10),
    items: jsonArray(row.items_json).filter(isRecord)
      .filter((i) => cleanId(i.id) !== null && boundedStr(i.title, 500) &&
        moneyOk(i.price_minor))
      .slice(0, 10).map((i) => ({
        id: i.id, title: stripInvisible(i.title as string),
        price_minor: i.price_minor, price: major(i.price_minor as number, row.currency_code),
      })),
    currency_code: row.currency_code,
    subtotal_minor: row.subtotal_minor, subtotal: major(row.subtotal_minor, row.currency_code),
    discount_percent: row.discount_percent,
    counter_discount_percent: row.counter_discount_percent,
    discount_amount_minor: row.discount_amount_minor,
    discount_amount: major(row.discount_amount_minor, row.currency_code),
    total_minor: row.total_minor, total: major(row.total_minor, row.currency_code),
    agreed_total_minor: row.agreed_total_minor,
    agreed_total: major(row.agreed_total_minor, row.currency_code),
    message: stripInvisible(row.message), status: row.status,
    expires_at: iso(row.expires_at), accepted_at: isoOrNull(row.accepted_at),
    history: historyOf(row.history_json),
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
    payment: 'offline_between_parties',
  };
}
async function expireBundle(
  db: D1Database, row: BundleRow, now: number,
): Promise<BundleRow> {
  if (!['pending', 'countered'].includes(row.status) || row.expires_at > now) {
    return row;
  }
  const res = await db.prepare(
    "UPDATE bundle_offers SET status = 'expired', updated_at = ? " +
    'WHERE id = ? AND status = ?',
  ).bind(now, row.id, row.status).run();
  return changesOf(res) > 0
    ? { ...row, status: 'expired', updated_at: now } : row;
}
/** (subtotal, discount, total) in minor units; every item needs a
 *  real price (> 1 major, legacy rule) -- a bundle over unpriced
 *  listings would invent money. */
function bundleTotals(
  pricesMinor: (number | null)[], pct: unknown,
): { subtotal: number; discount: number; total: number } | null {
  if (pricesMinor.length < 2 || pricesMinor.length > 10) return null;
  if (pricesMinor.some((p) => p === null || !Number.isInteger(p) ||
      p <= 100 || p > 1e14)) return null;
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 1 || pct > 90) {
    return null;
  }
  const subtotal = pricesMinor.reduce<number>((sum, p) => sum + (p ?? 0), 0);
  const total = Math.round(subtotal * (100 - pct) / 100);
  return { subtotal, discount: subtotal - total, total };
}

async function createBundleRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await actorFor(request, env, 'offers', '/api/bundle-offers');
  if (!isActor(actor)) return actor.error;
  const body = await bodyFor(request);
  if (!body) return validationError(['body_object']);
  const switchError = countrySwitchError(
    actor, [...queryCountries(url), ...countryValues(body)]);
  if (switchError) return switchError;
  const country = actor.user.country_code;
  const now = Date.now();
  if (!Array.isArray(body.listing_ids) ||
      body.listing_ids.some((i) => typeof i !== 'string' ||
        cleanId(i.trim()) === null)) {
    return validationError(['listing_ids']);
  }
  const listingIds = (body.listing_ids as string[]).map((i) => i.trim());
  if (new Set(listingIds).size !== listingIds.length ||
      listingIds.length < 2 || listingIds.length > 10) {
    return validationError(['listing_ids']);
  }
  const discount = body.discount_percent;
  if (typeof discount !== 'number' || !Number.isFinite(discount) ||
      discount < 1 || discount > 90) {
    return validationError(['discount_percent']);
  }
  const expiresInHours = body.expires_in_hours === undefined
    ? 72 : body.expires_in_hours;
  if (typeof expiresInHours !== 'number' ||
      !Number.isInteger(expiresInHours) ||
      expiresInHours < 1 || expiresInHours > 336) {
    return validationError(['expires_in_hours']);
  }
  const message = maskedText(body.message, 500);
  if (message === null) return validationError(['message']);
  const client = clientId(body, 'client_bundle_id');
  if (client === 'invalid') return validationError(['client_bundle_id']);
  if (client) {
    const replay = await actor.db.prepare(
      'SELECT * FROM bundle_offers WHERE buyer_id = ? AND client_bundle_id = ? ' +
      'AND country_code = ?',
    ).bind(actor.user.id, client, country).first<BundleRow>();
    if (replay) {
      if (!bundleRowSane(replay) || replay.buyer_id !== actor.user.id ||
          replay.client_bundle_id !== client ||
          replay.country_code !== country) {
        return conflict('client_bundle_id_conflict');
      }
      const sameIds = [...jsonArray(replay.listing_ids_json)].sort().join(',') ===
        [...listingIds].sort().join(',');
      if (!sameIds || replay.discount_percent !== discount) {
        return conflict('client_bundle_id_conflict');
      }
      return jsonNoStore({
        ...bundleView(await expireBundle(actor.db, replay, now), actor.user.id),
        idempotent_replay: true,
      });
    }
  }
  const listings: ListingRow[] = [];
  for (const id of listingIds) {
    const listing = await loadListing(actor.db, country, id);
    if (!listing || !isPublicListing(listing, now)) return notFound('listing');
    listings.push(listing);
  }
  if (await anyDemoListing(actor.db, country, listingIds)) {
    return forbidden(DEMO_LISTING_CODE);
  }
  const sellerIds = new Set(listings.map((l) => l.seller_id));
  if (sellerIds.size !== 1) return validationError(['bundle_one_seller']);
  const sellerId = listings[0]?.seller_id ?? '';
  if (sellerId === actor.user.id) return validationError(['bundle_own_listings']);
  if (await blockedBetween(actor.db, actor.user.id, sellerId, country)) {
    return forbidden('interaction_blocked');
  }
  if (listings.some((l) => listingMode(l) !== 'standard')) {
    return conflict('bundle_standard_only');
  }
  for (const listing of listings) {
    if (await reservedByOther(actor.db, country, listing.id, actor.user.id, now)) {
      return conflict('listing_reserved');
    }
  }
  if (new Set(listings.map((l) => l.currency_code)).size !== 1) {
    return validationError(['bundle_currency_mismatch']);
  }
  const bundleCurrency = listings[0]?.currency_code ??
    currencyForCountry(country);
  if (!bundleCurrency || !CURRENCY_RE.test(bundleCurrency)) {
    return validationError(['bundle_currency_mismatch']);
  }
  const totals = bundleTotals(listings.map((l) => l.price_minor), discount);
  if (!totals) return validationError(['bundle_unpriced_listing']);
  const recent = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM bundle_offers WHERE buyer_id = ? ' +
    'AND country_code = ? AND created_at >= ?',
  ).bind(actor.user.id, country, now - DAY_MS).first<{ n: number }>();
  if (countOf(recent) >= 20) {
    return errorJson(429, 'bundle_daily_limit', 'bundle_daily_limit');
  }
  const openKey = await sha256Hex(
    [actor.user.id, sellerId, country, ...[...listingIds].sort()].join('|'));
  // A pending/countered bundle past its expiry must not block a
  // fresh bundle on the same set forever via the open_key unique
  // index: expire it before inserting, exactly as list/respond
  // lazy expiry would.
  await actor.db.prepare(
    "UPDATE bundle_offers SET status = 'expired', updated_at = ? " +
    "WHERE open_key = ? AND country_code = ? " +
    "AND status IN ('pending', 'countered') AND expires_at <= ?",
  ).bind(now, openKey, country, now).run();
  const row: BundleRow = {
    id: crypto.randomUUID(), country_code: country, buyer_id: actor.user.id,
    seller_id: sellerId, listing_ids_json: JSON.stringify(listingIds),
    items_json: JSON.stringify(listings.map((l) => ({
      id: l.id, title: stripInvisible(l.title).slice(0, 120),
      price_minor: l.price_minor,
    }))),
    currency_code: bundleCurrency,
    subtotal_minor: totals.subtotal, discount_percent: discount,
    counter_discount_percent: null, discount_amount_minor: totals.discount,
    total_minor: totals.total, agreed_total_minor: null, message,
    status: 'pending', client_bundle_id: client, open_key: openKey,
    history_json: JSON.stringify([{ action: 'propose', by: actor.user.id, at: iso(now) }]),
    accepted_at: null, expires_at: now + expiresInHours * HOUR_MS,
    created_at: now, updated_at: now,
  };
  try {
    await actor.db.prepare(
      'INSERT INTO bundle_offers (id, country_code, buyer_id, seller_id, ' +
      'listing_ids_json, items_json, currency_code, subtotal_minor, ' +
      'discount_percent, counter_discount_percent, discount_amount_minor, ' +
      'total_minor, agreed_total_minor, message, status, client_bundle_id, ' +
      'open_key, history_json, accepted_at, expires_at, created_at, ' +
      'updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).bind(
      row.id, country, row.buyer_id, sellerId, row.listing_ids_json,
      row.items_json, row.currency_code, totals.subtotal, discount, null,
      totals.discount, totals.total, null, message, 'pending', client,
      openKey, row.history_json, null, row.expires_at, now, now,
    ).run();
  } catch {
    // Partial-unique open_key: one open bundle on the same set.
    return conflict('bundle_already_open');
  }
  await notify(env, actor.db, sellerId, country, 'bundle_offer', 'bundle_offer',
    row.id, 'propose', actor.user.id, listings[0]?.title ?? '', now);
  return jsonNoStore(bundleView(row, actor.user.id), 201);
}

async function myBundlesRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await actorFor(request, env, 'offers', '/api/bundle-offers/mine');
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(actor, queryCountries(url));
  if (switchError) return switchError;
  const role = roleParam(url);
  if (role === 'invalid') return validationError(['role']);
  const limit = intParam(url, 'limit', 50, 1, 100);
  if (limit === 'invalid') return validationError(['limit']);
  const country = actor.user.country_code;
  const party = role === 'buyer' ? 'buyer_id = ?'
    : role === 'seller' ? 'seller_id = ?' : '(buyer_id = ? OR seller_id = ?)';
  const binds = role === 'all'
    ? [country, actor.user.id, actor.user.id, limit]
    : [country, actor.user.id, limit];
  const results = safeRows<BundleRow>((await actor.db.prepare(
    `SELECT * FROM bundle_offers WHERE country_code = ? AND ${party} ` +
    'ORDER BY created_at DESC, id DESC LIMIT ?',
  ).bind(...binds).all<BundleRow>())?.results, limit);
  const blocked = await blockedIds(actor.db, actor.user.id, country);
  const now = Date.now();
  const items: Record<string, unknown>[] = [];
  for (const row of results) {
    if (!bundleRowSane(row) || row.country_code !== country ||
        (row.buyer_id !== actor.user.id && row.seller_id !== actor.user.id)) {
      continue;
    }
    const other = row.buyer_id === actor.user.id ? row.seller_id : row.buyer_id;
    if (blocked.has(other)) continue;
    items.push(bundleView(await expireBundle(actor.db, row, now), actor.user.id));
  }
  return jsonNoStore({ items, country_code: country });
}

async function respondBundleRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'offers', `/api/bundle-offers/${id}/respond`);
  if (!isActor(actor)) return actor.error;
  const body = await bodyFor(request);
  if (!body) return validationError(['body_object']);
  const switchError = countrySwitchError(
    actor, [...queryCountries(url), ...countryValues(body)]);
  if (switchError) return switchError;
  const action = str(body.action).toLowerCase();
  if (!['accept', 'reject', 'counter', 'cancel'].includes(action)) {
    return validationError(['action']);
  }
  const country = actor.user.country_code;
  const now = Date.now();
  let row = await actor.db.prepare(
    'SELECT * FROM bundle_offers WHERE id = ? AND country_code = ?',
  ).bind(id, country).first<BundleRow>();
  if (!bundleRowSane(row) || row.id !== id || row.country_code !== country ||
      (row.buyer_id !== actor.user.id && row.seller_id !== actor.user.id)) {
    return notFound('bundle_offer');
  }
  if (await blockedBetween(actor.db, row.buyer_id, row.seller_id, country)) {
    return forbidden('interaction_blocked');
  }
  row = await expireBundle(actor.db, row, now);
  const isBuyer = row.buyer_id === actor.user.id;
  const isSeller = row.seller_id === actor.user.id;
  const table: Record<string, { status: string; allowed: boolean }> = {
    'pending:accept': { status: 'accepted', allowed: isSeller },
    'pending:reject': { status: 'rejected', allowed: isSeller },
    'pending:counter': { status: 'countered', allowed: isSeller },
    'pending:cancel': { status: 'cancelled', allowed: isBuyer },
    'countered:accept': { status: 'accepted', allowed: isBuyer },
    'countered:reject': { status: 'rejected', allowed: isBuyer },
    'countered:cancel': { status: 'cancelled', allowed: isBuyer },
  };
  const hit = table[`${row.status}:${action}`];
  if (!hit) {
    return conflict(row.status === 'expired'
      ? 'bundle_expired' : 'bundle_invalid_transition');
  }
  if (!hit.allowed) return forbidden('bundle_forbidden_role');
  if ((action === 'accept' || action === 'counter') &&
      await anyDemoListing(actor.db, country,
        jsonArray(row.listing_ids_json).filter(
          (i): i is string => typeof i === 'string'))) {
    return forbidden(DEMO_LISTING_CODE);
  }
  let counterPct: number | null = row.counter_discount_percent;
  let discountAmount = row.discount_amount_minor;
  let total = row.total_minor;
  let expiresAt = row.expires_at;
  let acceptedAt: number | null = row.accepted_at;
  let agreedTotal: number | null = row.agreed_total_minor;
  if (action === 'counter') {
    const pct = body.counter_discount_percent;
    if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 1 || pct > 90) {
      return validationError(['counter_discount_percent']);
    }
    const items = jsonArray(row.items_json).filter(isRecord);
    const totals = bundleTotals(
      items.map((i) => i.price_minor as number), pct);
    if (!totals) return validationError(['counter_discount_percent']);
    counterPct = pct;
    discountAmount = totals.discount;
    total = totals.total;
    expiresAt = now + 72 * HOUR_MS;
  }
  if (action === 'accept') {
    // Re-verify the bundle still exists as proposed: a sold, paused,
    // repriced or newly-reserved item voids acceptance instead of
    // agreeing a total over a changed bundle.
    const items = jsonArray(row.items_json).filter(isRecord);
    if (items.length < 2 || items.length > 10 ||
        items.some((i) => cleanId(i.id) === null || !moneyOk(i.price_minor))) {
      return conflict('bundle_listings_changed');
    }
    for (const item of items) {
      const listing = await loadListing(actor.db, country, item.id as string);
      if (!listing || !isPublicListing(listing, now) ||
          listing.seller_id !== row.seller_id ||
          listing.price_minor !== item.price_minor ||
          await reservedByOther(actor.db, country, listing.id, row.buyer_id, now)) {
        return conflict('bundle_listings_changed');
      }
    }
    acceptedAt = now;
    agreedTotal = total;
  }
  const history = appendHistory(row.history_json, action, actor.user.id, now);
  const res = await actor.db.prepare(
    'UPDATE bundle_offers SET status = ?, counter_discount_percent = ?, ' +
    'discount_amount_minor = ?, total_minor = ?, agreed_total_minor = ?, ' +
    'accepted_at = ?, expires_at = ?, history_json = ?, updated_at = ? ' +
    'WHERE id = ? AND country_code = ? AND status = ?',
  ).bind(
    hit.status, counterPct, discountAmount, total, agreedTotal, acceptedAt,
    expiresAt, history, now, id, country, row.status,
  ).run();
  if (changesOf(res) === 0) return conflict('state_changed');
  const updated: BundleRow = {
    ...row, status: hit.status, counter_discount_percent: counterPct,
    discount_amount_minor: discountAmount, total_minor: total,
    agreed_total_minor: agreedTotal, accepted_at: acceptedAt,
    expires_at: expiresAt, history_json: history, updated_at: now,
  };
  const other = isBuyer ? row.seller_id : row.buyer_id;
  const firstItem = jsonArray(row.items_json).filter(isRecord)[0];
  await notify(env, actor.db, other, country, 'bundle_update', 'bundle_offer',
    id, action, actor.user.id, String(firstItem?.title ?? ''), now);
  return jsonNoStore(bundleView(updated, actor.user.id));
}

// --- seller offers (mine/respond; send side is group A/C) -------------------

interface SellerOfferRow {
  id: string; country_code: string; listing_id: string;
  listing_title: string; seller_id: string; buyer_id: string;
  amount_minor: number; asking_price_minor: number | null;
  discount_percent: number; currency_code: string | null; message: string;
  status: string; source: string; client_request_id: string | null;
  history_json: string; expires_at: number; created_at: number;
  updated_at: number;
}
function sellerOfferView(row: SellerOfferRow, viewerId: string): Record<string, unknown> {
  return {
    id: row.id, country_code: row.country_code, listing_id: row.listing_id,
    listing_title: stripInvisible(row.listing_title),
    seller_id: row.seller_id,
    buyer_id: row.buyer_id,
    role: row.seller_id === viewerId ? 'seller' : 'buyer',
    amount_minor: row.amount_minor, amount: major(row.amount_minor, row.currency_code),
    asking_price_minor: row.asking_price_minor,
    asking_price: major(row.asking_price_minor, row.currency_code),
    discount_percent: row.discount_percent,
    currency_code: row.currency_code,
    message: stripInvisible(row.message),
    status: row.status, source: row.source,
    expires_at: iso(row.expires_at), history: historyOf(row.history_json),
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
    payment: 'offline_between_parties',
  };
}
async function expireSellerOffer(
  db: D1Database, row: SellerOfferRow, now: number,
): Promise<SellerOfferRow> {
  if (row.status !== 'pending' || row.expires_at > now) return row;
  const res = await db.prepare(
    "UPDATE seller_offers SET status = 'expired', updated_at = ? " +
    "WHERE id = ? AND status = 'pending'",
  ).bind(now, row.id).run();
  return changesOf(res) > 0
    ? { ...row, status: 'expired', updated_at: now } : row;
}

async function mySellerOffersRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await actorFor(request, env, 'offers', '/api/seller-offers/mine');
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(actor, queryCountries(url));
  if (switchError) return switchError;
  const role = roleParam(url);
  if (role === 'invalid') return validationError(['role']);
  const limit = intParam(url, 'limit', 50, 1, 100);
  if (limit === 'invalid') return validationError(['limit']);
  const country = actor.user.country_code;
  const party = role === 'buyer' ? 'buyer_id = ?'
    : role === 'seller' ? 'seller_id = ?' : '(buyer_id = ? OR seller_id = ?)';
  const binds = role === 'all'
    ? [country, actor.user.id, actor.user.id, limit]
    : [country, actor.user.id, limit];
  const results = safeRows<SellerOfferRow>((await actor.db.prepare(
    `SELECT * FROM seller_offers WHERE country_code = ? AND ${party} ` +
    'ORDER BY created_at DESC, id DESC LIMIT ?',
  ).bind(...binds).all<SellerOfferRow>())?.results, limit);
  const blocked = await blockedIds(actor.db, actor.user.id, country);
  const now = Date.now();
  const items: Record<string, unknown>[] = [];
  for (const row of results) {
    if (!sellerOfferRowSane(row) || row.country_code !== country ||
        (row.seller_id !== actor.user.id && row.buyer_id !== actor.user.id)) {
      continue;
    }
    const other = row.seller_id === actor.user.id ? row.buyer_id : row.seller_id;
    if (blocked.has(other)) continue;
    items.push(sellerOfferView(await expireSellerOffer(actor.db, row, now), actor.user.id));
  }
  return jsonNoStore({ items, country_code: country });
}

async function respondSellerOfferRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'offers', `/api/seller-offers/${id}/respond`);
  if (!isActor(actor)) return actor.error;
  const body = await bodyFor(request);
  if (!body) return validationError(['body_object']);
  const switchError = countrySwitchError(
    actor, [...queryCountries(url), ...countryValues(body)]);
  if (switchError) return switchError;
  const action = str(body.action).toLowerCase();
  if (!['accept', 'reject', 'cancel'].includes(action)) {
    return validationError(['action']);
  }
  const country = actor.user.country_code;
  const now = Date.now();
  let row = await actor.db.prepare(
    'SELECT * FROM seller_offers WHERE id = ? AND country_code = ?',
  ).bind(id, country).first<SellerOfferRow>();
  if (!sellerOfferRowSane(row) || row.id !== id ||
      row.country_code !== country ||
      (row.seller_id !== actor.user.id && row.buyer_id !== actor.user.id)) {
    return notFound('seller_offer');
  }
  row = await expireSellerOffer(actor.db, row, now);
  if (row.status !== 'pending') return conflict('seller_offer_invalid_transition');
  const isSeller = row.seller_id === actor.user.id;
  if (action === 'cancel' && !isSeller) return forbidden('seller_offer_seller_only');
  if (action !== 'cancel' && isSeller) return forbidden('seller_offer_buyer_only');
  if (await blockedBetween(actor.db, row.seller_id, row.buyer_id, country)) {
    return forbidden('interaction_blocked');
  }
  if (action === 'accept') {
    if (await isDemoListing(actor.db, country, row.listing_id)) {
      return forbidden(DEMO_LISTING_CODE);
    }
    const listing = await loadListing(actor.db, country, row.listing_id);
    if (!listing || !isPublicListing(listing, now)) {
      return conflict('seller_offer_listing_unavailable');
    }
  }
  const status = { accept: 'accepted', reject: 'rejected', cancel: 'cancelled' }[action] ?? '';
  const history = appendHistory(row.history_json, action, actor.user.id, now);
  const res = await actor.db.prepare(
    'UPDATE seller_offers SET status = ?, history_json = ?, updated_at = ? ' +
    "WHERE id = ? AND country_code = ? AND status = 'pending'",
  ).bind(status, history, now, id, country).run();
  if (changesOf(res) === 0) return conflict('state_changed');
  if (action === 'accept') {
    // Fold into the normal offer ledger as an accepted offer so deal
    // confirmation / seriousness see one agreed price (legacy). The
    // listing_offers table is group A's 0014; one accepted row per
    // buyer+listing from this source, never a duplicate on retry
    // (the claim above already ran exactly once).
    const existing = await actor.db.prepare(
      'SELECT id FROM listing_offers WHERE listing_id = ? AND buyer_id = ? ' +
      "AND country_code = ? AND status = 'accepted'",
    ).bind(row.listing_id, row.buyer_id, country).first<{ id: string }>();
    if (!existing) {
      try {
        await actor.db.prepare(
          'INSERT INTO listing_offers (id, country_code, listing_id, ' +
          'seller_id, buyer_id, amount_minor, original_amount_minor, ' +
          'accepted_amount_minor, currency_code, message, status, ' +
          'decision_at, decision_by, history_json, expires_at, created_at, ' +
          "updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'accepted', " +
          '?, ?, ?, ?, ?, ?)',
        ).bind(
          crypto.randomUUID(), country, row.listing_id, row.seller_id,
          row.buyer_id, row.amount_minor, row.amount_minor, row.amount_minor,
          row.currency_code ?? currencyForCountry(country) ?? '', row.message, now, actor.user.id,
          JSON.stringify([{ action: 'accept_seller_offer', by: actor.user.id, at: iso(now), amount_minor: row.amount_minor }]),
          row.expires_at, now, now,
        ).run();
      } catch { /* ledger fold is best-effort; seller_offers row is the record */ }
    }
  }
  const updated: SellerOfferRow = {
    ...row, status, history_json: history, updated_at: now,
  };
  const other = isSeller ? row.buyer_id : row.seller_id;
  await notify(env, actor.db, other, country, 'seller_offer_update', 'seller_offer',
    id, action, actor.user.id, row.listing_title, now);
  return jsonNoStore(sellerOfferView(updated, actor.user.id));
}

// --- bundle preset ----------------------------------------------------------

function validateBundlePreset(raw: unknown): Record<string, number> | null {
  if (!isRecord(raw) || Object.keys(raw).length === 0) return null;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    const count = Number(key);
    if (![2, 3, 5].includes(count) || String(count) !== key.trim()) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) ||
        value < 1 || value > 90) return null;
    out[String(count)] = value;
  }
  const ordered = Object.keys(out).sort().map((k) => out[k] ?? 0);
  if (ordered.some((v, i) => i > 0 && v < (ordered[i - 1] ?? 0))) return null;
  return out;
}

async function putBundlePresetRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await actorFor(request, env, 'offers', '/api/seller/bundle-preset');
  if (!isActor(actor)) return actor.error;
  const body = await bodyFor(request);
  if (!body) return validationError(['body_object']);
  const switchError = countrySwitchError(
    actor, [...queryCountries(url), ...countryValues(body)]);
  if (switchError) return switchError;
  const tiers = validateBundlePreset(body.tiers);
  if (!tiers) return validationError(['tiers']);
  const country = actor.user.country_code;
  const now = Date.now();
  await actor.db.prepare(
    'INSERT INTO bundle_presets (user_id, country_code, tiers_json, ' +
    'created_at, updated_at) VALUES (?, ?, ?, ?, ?) ' +
    'ON CONFLICT(user_id, country_code) DO UPDATE SET ' +
    'tiers_json = excluded.tiers_json, updated_at = excluded.updated_at',
  ).bind(actor.user.id, country, JSON.stringify(tiers), now, now).run();
  return jsonNoStore({ ok: true, country_code: country, tiers });
}

async function getBundlePresetRoute(
  request: Request, env: Env, url: URL, sellerId: string,
): Promise<Response> {
  const resolved = resolvedCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const country = resolved.country;
  const dbResult = publicDb(env, country);
  if ('error' in dbResult) return dbResult.error;
  const db = dbResult.db;
  const items = intParam(url, 'items', 0, 0, 1000);
  if (items === 'invalid') return validationError(['items']);
  const row: unknown = await db.prepare(
    'SELECT tiers_json FROM bundle_presets WHERE user_id = ? AND country_code = ?',
  ).bind(sellerId, country).first<{ tiers_json: string }>();
  const tiersRaw = jsonObject(
    isPlainObj(row) && typeof row.tiers_json === 'string'
      ? row.tiers_json : null);
  const tiers: Record<string, number> = {};
  for (const key of ['2', '3', '5']) {
    const pct = tiersRaw[key];
    if (typeof pct === 'number' && Number.isFinite(pct) &&
        pct >= 1 && pct <= 90) tiers[key] = pct;
  }
  let applicable: number | null = null;
  if (items > 0) {
    for (const [key, pct] of Object.entries(tiers)) {
      if (items >= Number(key) && typeof pct === 'number') {
        applicable = Math.max(applicable ?? 0, pct);
      }
    }
  }
  return json({
    seller_id: sellerId, country_code: country, tiers,
    applicable_discount_pct: applicable,
  }, 200, resolved.explicit
    ? { 'cache-control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600', 'x-country-code': country }
    : { 'cache-control': 'private, max-age=60', 'x-country-code': country });
}

// --- rental requests --------------------------------------------------------

interface RentalRow {
  id: string; country_code: string; listing_id: string;
  listing_title: string; renter_id: string; owner_id: string;
  start_date: string; end_date: string; days: number;
  price_per_day_minor: number; total_estimate_minor: number;
  currency_code: string; deposit_amount_declared_minor: number | null;
  terms_json: string; message: string; status: string;
  handover_confirmations_json: string; return_confirmations_json: string;
  client_rental_id: string | null; history_json: string;
  created_at: number; updated_at: number;
}
function rentalConfirmations(
  raw: string, row: RentalRow, viewerId: string,
): Record<string, unknown> {
  const conf = jsonObject(raw);
  const mineRaw = Object.hasOwn(conf, viewerId) ? conf[viewerId] : null;
  const mine = isRecord(mineRaw) ? mineRaw : null;
  const otherId = row.renter_id === viewerId ? row.owner_id : row.renter_id;
  const otherRaw = Object.hasOwn(conf, otherId) ? conf[otherId] : null;
  const other = isRecord(otherRaw) ? otherRaw : null;
  const photosOf = (c: Record<string, unknown> | null): string[] =>
    Array.isArray(c?.photo_urls)
      ? c.photo_urls.filter((u): u is string =>
          typeof u === 'string' && u.length <= 2048 && !CTRL_RE.test(u))
          .slice(0, 10)
      : [];
  return {
    mine_confirmed: mine !== null,
    other_confirmed: other !== null,
    // Condition photos are private to the party who took them; the
    // other side sees count + confirmation only.
    my_photo_urls: photosOf(mine),
    other_photo_count: photosOf(other).length,
  };
}
function rentalView(row: RentalRow, viewerId: string): Record<string, unknown> {
  return {
    id: row.id, country_code: row.country_code, listing_id: row.listing_id,
    listing_title: stripInvisible(row.listing_title),
    renter_id: row.renter_id,
    owner_id: row.owner_id,
    role: row.owner_id === viewerId ? 'owner' : 'renter',
    start_date: row.start_date, end_date: row.end_date, days: row.days,
    price_per_day_minor: row.price_per_day_minor,
    price_per_day: major(row.price_per_day_minor, row.currency_code),
    total_estimate_minor: row.total_estimate_minor,
    total_estimate: major(row.total_estimate_minor, row.currency_code),
    currency_code: row.currency_code,
    deposit_amount_declared_minor: row.deposit_amount_declared_minor,
    deposit_amount_declared: major(row.deposit_amount_declared_minor, row.currency_code),
    deposit_held_by_platform: false,
    terms: (() => {
      const terms = jsonObject(row.terms_json);
      try {
        return JSON.stringify(terms).length <= 16384 ? terms : {};
      } catch { return {}; }
    })(),
    message: stripInvisible(row.message),
    status: row.status,
    handover: rentalConfirmations(row.handover_confirmations_json, row, viewerId),
    return: rentalConfirmations(row.return_confirmations_json, row, viewerId),
    history: historyOf(row.history_json),
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
    payment: 'offline_between_parties',
  };
}
/** ISO date/datetime -> YYYY-MM-DD (UTC) or null. */
function parseDateOnly(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.trim().length < 10 ||
      raw.trim().length > 64) return null;
  const text = raw.trim();
  const datePart = text.slice(0, 10);
  if (!DATE_RE.test(datePart)) return null;
  if (text.length > 10 &&
      (!/^[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?$/
        .test(text.slice(10)) || !Number.isFinite(Date.parse(text)))) {
    return null;
  }
  const parsed = Date.parse(`${datePart}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return null;
  // Reject overflow dates like 2026-02-31 (Date.parse rolls over).
  return new Date(parsed).toISOString().slice(0, 10) === datePart
    ? datePart : null;
}
const todayUtc = (now: number): string => iso(now).slice(0, 10);
async function expireRental(
  db: D1Database, row: RentalRow, now: number,
): Promise<RentalRow> {
  if (row.status !== 'requested' || row.start_date >= todayUtc(now)) return row;
  const res = await db.prepare(
    "UPDATE rental_requests SET status = 'expired', updated_at = ? " +
    "WHERE id = ? AND status = 'requested'",
  ).bind(now, row.id).run();
  return changesOf(res) > 0
    ? { ...row, status: 'expired', updated_at: now } : row;
}
async function loadRental(actor: Actor, id: string): Promise<RentalRow | null> {
  const row: unknown = await actor.db.prepare(
    'SELECT * FROM rental_requests WHERE id = ? AND country_code = ?',
  ).bind(id, actor.user.country_code).first<RentalRow>();
  if (!rentalRowSane(row) || row.id !== id ||
      row.country_code !== actor.user.country_code ||
      (row.renter_id !== actor.user.id && row.owner_id !== actor.user.id)) {
    return null;
  }
  return expireRental(actor.db, row, Date.now());
}
const RENTAL_BLOCKING = "('accepted', 'handover_pending', 'active', 'return_pending')";

async function createRentalRoute(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'viewings', `/api/listings/${listingId}/rental-requests`);
  if (!isActor(actor)) return actor.error;
  const body = await bodyFor(request);
  if (!body) return validationError(['body_object']);
  const switchError = countrySwitchError(
    actor, [...queryCountries(url), ...countryValues(body)]);
  if (switchError) return switchError;
  const country = actor.user.country_code;
  const now = Date.now();
  const client = clientId(body, 'client_rental_id');
  if (client === 'invalid') return validationError(['client_rental_id']);
  const startDate = parseDateOnly(body.start_date);
  const endDate = parseDateOnly(body.end_date);
  if (!startDate || !endDate || endDate < startDate) {
    return validationError(['start_date', 'end_date']);
  }
  const message = maskedText(body.message, 500);
  if (message === null) return validationError(['message']);
  if (client) {
    const replay = await actor.db.prepare(
      'SELECT * FROM rental_requests WHERE renter_id = ? AND client_rental_id = ? ' +
      'AND country_code = ?',
    ).bind(actor.user.id, client, country).first<RentalRow>();
    if (replay) {
      if (!rentalRowSane(replay) || replay.renter_id !== actor.user.id ||
          replay.client_rental_id !== client ||
          replay.country_code !== country) {
        return conflict('client_rental_id_conflict');
      }
      if (replay.listing_id !== listingId ||
          replay.start_date !== startDate || replay.end_date !== endDate) {
        return conflict('client_rental_id_conflict');
      }
      return jsonNoStore({
        ...rentalView(await expireRental(actor.db, replay, now), actor.user.id),
        idempotent_replay: true,
      });
    }
  }
  const listing = await loadListing(actor.db, country, listingId);
  if (!listing || !isPublicListing(listing, now) ||
      listingMode(listing) !== 'rental') {
    return notFound('listing');
  }
  if (listing.seller_id === actor.user.id) {
    return validationError(['rental_own_listing']);
  }
  if (await isDemoListing(actor.db, country, listingId)) {
    return forbidden(DEMO_LISTING_CODE);
  }
  if (await blockedBetween(actor.db, actor.user.id, listing.seller_id, country)) {
    return forbidden('interaction_blocked');
  }
  const termsRaw = attrsOf(listing).rental_terms;
  const terms = isRecord(termsRaw) ? termsRaw : {};
  const days = Math.round(
    (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / DAY_MS,
  ) + 1;
  const minDays = intIn(terms.min_days, 1, 365) ? terms.min_days as number : 1;
  const maxDays = intIn(terms.max_days, 1, 3650)
    ? terms.max_days as number : 365;
  if (days < minDays || days > maxDays) return validationError(['rental_days']);
  if (startDate < todayUtc(now)) return validationError(['start_date_past']);
  if (Date.parse(`${startDate}T00:00:00Z`) > now + 90 * DAY_MS) {
    return validationError(['start_date_too_far']);
  }
  const pricePerDayMinor =
    intIn(terms.price_per_day_minor, 1, 1e14)
      ? terms.price_per_day_minor as number
      : typeof terms.price_per_day === 'number' &&
          Number.isFinite(terms.price_per_day) &&
          terms.price_per_day > 0 && terms.price_per_day <= 1e12
        ? isoMajorToMinor(terms.price_per_day, listing.currency_code)
        : listing.price_minor;
  if (!pricePerDayMinor || pricePerDayMinor <= 0 ||
      !Number.isFinite(pricePerDayMinor * days) ||
      pricePerDayMinor * days > 9e15) {
    return validationError(['rental_terms']);
  }
  const depositMinor =
    intIn(terms.deposit_amount_minor, 0, 1e14)
      ? terms.deposit_amount_minor as number
      : typeof terms.deposit_amount === 'number' &&
          Number.isFinite(terms.deposit_amount) &&
          terms.deposit_amount >= 0 && terms.deposit_amount <= 1e12
        ? isoMajorToMinor(terms.deposit_amount, listing.currency_code) : null;
  const overlap = await actor.db.prepare(
    'SELECT 1 AS x FROM rental_requests WHERE listing_id = ? ' +
    `AND country_code = ? AND status IN ${RENTAL_BLOCKING} ` +
    'AND start_date <= ? AND end_date >= ?',
  ).bind(listingId, country, endDate, startDate).first<{ x: number }>();
  if (overlap) return conflict('rental_period_unavailable');
  // A requested row whose start date already passed is expired in
  // every read path (expireRental in mine/respond), so it must not
  // fill the pending cap here either: expire the renter's own stale
  // rows first, same condition, or 10 stale requests block fresh
  // creation until the renter happens to open the list.
  await actor.db.prepare(
    "UPDATE rental_requests SET status = 'expired', updated_at = ? " +
    'WHERE renter_id = ? AND country_code = ? ' +
    "AND status = 'requested' AND start_date < ?",
  ).bind(now, actor.user.id, country, todayUtc(now)).run();
  // Count only rows the mine list can show: a requested rental
  // whose owner is now blocked (either direction) is hidden there
  // and the respond route refuses blocked pairs, so its id never
  // surfaces to cancel it -- counting it filled the cap until the
  // start date passed with an empty-looking list.
  const pending = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM rental_requests r WHERE r.renter_id = ? ' +
    "AND r.country_code = ? AND r.status = 'requested' " +
    'AND NOT EXISTS (SELECT 1 FROM blocks b ' +
    'WHERE b.country_code = r.country_code AND ' +
    '((b.blocker_id = r.renter_id AND b.blocked_id = r.owner_id) OR ' +
    '(b.blocker_id = r.owner_id AND b.blocked_id = r.renter_id)))',
  ).bind(actor.user.id, country).first<{ n: number }>();
  if (countOf(pending) >= 10) {
    return errorJson(429, 'rental_pending_limit', 'rental_pending_limit');
  }
  const row: RentalRow = {
    id: crypto.randomUUID(), country_code: country, listing_id: listingId,
    listing_title: stripInvisible(listing.title).slice(0, 120),
    renter_id: actor.user.id,
    owner_id: listing.seller_id, start_date: startDate, end_date: endDate,
    days, price_per_day_minor: pricePerDayMinor,
    total_estimate_minor: pricePerDayMinor * days,
    currency_code: listing.currency_code,
    deposit_amount_declared_minor: depositMinor,
    terms_json: (() => {
      try {
        const text = JSON.stringify(terms);
        return text.length <= 16384 ? text : '{}';
      } catch { return '{}'; }
    })(),
    message, status: 'requested',
    handover_confirmations_json: '{}', return_confirmations_json: '{}',
    client_rental_id: client,
    history_json: JSON.stringify([{ action: 'request', by: actor.user.id, at: iso(now) }]),
    created_at: now, updated_at: now,
  };
  try {
    await actor.db.prepare(
      'INSERT INTO rental_requests (id, country_code, listing_id, ' +
      'listing_title, renter_id, owner_id, start_date, end_date, days, ' +
      'price_per_day_minor, total_estimate_minor, currency_code, ' +
      'deposit_amount_declared_minor, terms_json, message, status, ' +
      'handover_confirmations_json, return_confirmations_json, ' +
      'client_rental_id, history_json, created_at, updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).bind(
      row.id, country, listingId, row.listing_title, row.renter_id,
      row.owner_id, startDate, endDate, days, pricePerDayMinor,
      row.total_estimate_minor, row.currency_code, depositMinor,
      row.terms_json, message, 'requested', '{}', '{}', client,
      row.history_json, now, now,
    ).run();
  } catch {
    return conflict('rental_already_open');
  }
  await notify(env, actor.db, listing.seller_id, country, 'rental_update',
    'rental_request', row.id, 'request', actor.user.id, listing.title, now);
  return jsonNoStore(rentalView(row, actor.user.id), 201);
}

async function myRentalsRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await actorFor(request, env, 'viewings', '/api/rental-requests/mine');
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(actor, queryCountries(url));
  if (switchError) return switchError;
  const limit = intParam(url, 'limit', 50, 1, 100);
  if (limit === 'invalid') return validationError(['limit']);
  const country = actor.user.country_code;
  const results = safeRows<RentalRow>((await actor.db.prepare(
    'SELECT * FROM rental_requests WHERE country_code = ? ' +
    'AND (renter_id = ? OR owner_id = ?) ' +
    'ORDER BY created_at DESC, id DESC LIMIT ?',
  ).bind(country, actor.user.id, actor.user.id, limit)
    .all<RentalRow>())?.results, limit);
  const blocked = await blockedIds(actor.db, actor.user.id, country);
  const now = Date.now();
  const items: Record<string, unknown>[] = [];
  for (const row of results) {
    if (!rentalRowSane(row) || row.country_code !== country ||
        (row.renter_id !== actor.user.id && row.owner_id !== actor.user.id)) {
      continue;
    }
    const other = row.renter_id === actor.user.id ? row.owner_id : row.renter_id;
    if (blocked.has(other)) continue;
    items.push(rentalView(await expireRental(actor.db, row, now), actor.user.id));
  }
  return jsonNoStore({ items, country_code: country });
}

async function respondRentalRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'viewings', `/api/rental-requests/${id}/respond`);
  if (!isActor(actor)) return actor.error;
  const body = await bodyFor(request);
  if (!body) return validationError(['body_object']);
  const switchError = countrySwitchError(
    actor, [...queryCountries(url), ...countryValues(body)]);
  if (switchError) return switchError;
  const action = str(body.action).toLowerCase();
  if (!['accept', 'reject', 'cancel'].includes(action)) {
    return validationError(['action']);
  }
  const row = await loadRental(actor, id);
  if (!row) return notFound('rental_request');
  const country = actor.user.country_code;
  const now = Date.now();
  const isOwner = row.owner_id === actor.user.id;
  const allowed: Record<string, boolean> = {
    'requested:accept': isOwner,
    'requested:reject': isOwner,
    'requested:cancel': !isOwner,
    'accepted:cancel': true,
  };
  const key = `${row.status}:${action}`;
  if (!(key in allowed)) return conflict('rental_invalid_transition');
  if (!allowed[key]) return forbidden('rental_forbidden_role');
  if (await blockedBetween(actor.db, row.renter_id, row.owner_id, country)) {
    return forbidden('interaction_blocked');
  }
  const status = { accept: 'accepted', reject: 'rejected', cancel: 'cancelled' }[action] ?? '';
  const history = appendHistory(row.history_json, action, actor.user.id, now);
  let res: D1Result;
  if (action === 'accept') {
    if (await isDemoListing(actor.db, country, row.listing_id)) {
      return forbidden(DEMO_LISTING_CODE);
    }
    const listing = await loadListing(actor.db, country, row.listing_id);
    if (!listing || !isPublicListing(listing, now) ||
        listingMode(listing) !== 'rental') {
      return conflict('rental_listing_unavailable');
    }
    // Atomic accept: the overlap re-check lives inside the claim
    // statement, so two concurrent accepts for overlapping periods
    // cannot both pass (legacy needed a lock doc for this).
    res = await actor.db.prepare(
      'UPDATE rental_requests SET status = ?, history_json = ?, ' +
      'updated_at = ? WHERE id = ? AND country_code = ? ' +
      "AND status = 'requested' AND NOT EXISTS (" +
      'SELECT 1 FROM rental_requests other WHERE other.listing_id = ? ' +
      `AND other.country_code = ? AND other.id <> ? AND other.status IN ${RENTAL_BLOCKING} ` +
      'AND other.start_date <= ? AND other.end_date >= ?)',
    ).bind(
      status, history, now, id, country, row.listing_id, country, id,
      row.end_date, row.start_date,
    ).run();
    if (changesOf(res) === 0) {
      return conflict('rental_period_unavailable');
    }
  } else {
    res = await actor.db.prepare(
      'UPDATE rental_requests SET status = ?, history_json = ?, ' +
      'updated_at = ? WHERE id = ? AND country_code = ? AND status = ?',
    ).bind(status, history, now, id, country, row.status).run();
    if (changesOf(res) === 0) return conflict('state_changed');
  }
  const updated: RentalRow = {
    ...row, status, history_json: history, updated_at: now,
  };
  const other = row.renter_id === actor.user.id ? row.owner_id : row.renter_id;
  await notify(env, actor.db, other, country, 'rental_update', 'rental_request',
    id, action, actor.user.id, row.listing_title, now);
  return jsonNoStore(rentalView(updated, actor.user.id));
}

async function rentalPhotoStepRoute(
  request: Request, env: Env, url: URL, id: string,
  step: 'handover' | 'return',
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'viewings', `/api/rental-requests/${id}/${step}`);
  if (!isActor(actor)) return actor.error;
  const body = await bodyFor(request);
  if (!body) return validationError(['body_object']);
  const switchError = countrySwitchError(
    actor, [...queryCountries(url), ...countryValues(body)]);
  if (switchError) return switchError;
  const row = await loadRental(actor, id);
  if (!row) return notFound('rental_request');
  const country = actor.user.country_code;
  const now = Date.now();
  const terms = jsonObject(row.terms_json);
  const isHandover = step === 'handover';
  const fromStatuses = isHandover
    ? ['accepted', 'handover_pending'] : ['active', 'return_pending'];
  if (!fromStatuses.includes(row.status)) {
    return conflict('rental_invalid_transition');
  }
  const required = isHandover
    ? terms.require_handover_photos !== false
    : terms.require_return_photos !== false;
  const minPhotos = required
    ? (intIn(terms.min_condition_photos, 0, 10)
      ? terms.min_condition_photos as number : 3)
    : 0;
  // Photos: verified media_ids (own, same-country, ready images)
  // and/or legacy photo_urls. Media ids are stored as media:<id>
  // refs so the view never invents a public URL for private photos.
  const photos: string[] = [];
  if (body.photo_media_ids !== undefined) {
    if (!Array.isArray(body.photo_media_ids) || body.photo_media_ids.length > 10 ||
        body.photo_media_ids.some((m) => typeof m !== 'string' ||
          cleanId(m.trim()) === null)) {
      return validationError(['photo_media_ids']);
    }
    for (const mediaId of body.photo_media_ids as string[]) {
      const media: unknown = await actor.db.prepare(
        'SELECT id FROM media_assets WHERE id = ? AND owner_id = ? ' +
        "AND country_code = ? AND kind = 'image' AND status = 'ready' " +
        'AND deleted_at IS NULL',
      ).bind(mediaId.trim(), actor.user.id, country).first<{ id: string }>();
      if (!isPlainObj(media) || media.id !== mediaId.trim()) {
        return validationError(['photo_media_ids']);
      }
      photos.push(`media:${mediaId.trim()}`);
    }
  }
  if (body.photo_urls !== undefined) {
    if (!Array.isArray(body.photo_urls) || body.photo_urls.length > 10 ||
        body.photo_urls.some((u) => typeof u !== 'string' ||
          u.trim().length > 2048 || CTRL_RE.test(u) || /\s/.test(u.trim()) ||
          !/^(https:\/\/|http:\/\/|\/)/.test(u.trim()))) {
      return validationError(['photo_urls']);
    }
    photos.push(...(body.photo_urls as string[]).map((u) => u.trim()).filter(Boolean));
  }
  const uniquePhotos = [...new Set(photos)];
  if (uniquePhotos.length < minPhotos || uniquePhotos.length > 10) {
    return validationError(['photo_urls']);
  }
  const note = maskedText(body.note, 500);
  if (note === null) return validationError(['note']);
  const field = isHandover
    ? 'handover_confirmations_json' : 'return_confirmations_json';
  const confirmations: Record<string, unknown> =
    Object.assign(Object.create(null), jsonObject(row[field]));
  const existing = Object.hasOwn(confirmations, actor.user.id)
    ? confirmations[actor.user.id] : undefined;
  if (isRecord(existing)) {
    const existingPhotos = Array.isArray(existing.photo_urls)
      ? existing.photo_urls.filter((u): u is string =>
          typeof u === 'string' && u.length <= 2048).slice(0, 10) : [];
    if (existingPhotos.join(',') === uniquePhotos.join(',')) {
      return jsonNoStore({ ...rentalView(row, actor.user.id), idempotent_replay: true });
    }
    return conflict('rental_step_already_confirmed');
  }
  confirmations[actor.user.id] = {
    photo_urls: uniquePhotos, note, at: iso(now),
  };
  const both = Object.hasOwn(confirmations, row.renter_id) &&
    Object.hasOwn(confirmations, row.owner_id);
  const status = both
    ? (isHandover ? 'active' : 'completed')
    : (isHandover ? 'handover_pending' : 'return_pending');
  const history = appendHistory(row.history_json, `${step}_confirm`, actor.user.id, now);
  // Optimistic claim on the exact confirmations snapshot read, so a
  // simultaneous confirm by the other party is never overwritten.
  const res = await actor.db.prepare(
    `UPDATE rental_requests SET ${field} = ?, status = ?, ` +
    'history_json = ?, updated_at = ? WHERE id = ? AND country_code = ? ' +
    `AND status = ? AND ${field} = ?`,
  ).bind(
    JSON.stringify(confirmations), status, history, now, id, country,
    row.status, row[field],
  ).run();
  if (changesOf(res) === 0) return conflict('state_changed');
  const updated: RentalRow = {
    ...row, status, history_json: history, updated_at: now,
    [field]: JSON.stringify(confirmations),
  } as RentalRow;
  const other = row.renter_id === actor.user.id ? row.owner_id : row.renter_id;
  await notify(env, actor.db, other, country, 'rental_update', 'rental_request',
    id, `${step}_confirm`, actor.user.id, row.listing_title, now);
  return jsonNoStore(rentalView(updated, actor.user.id));
}

// --- reservations (mine/respond over 0010 listing_reservations) --------------

interface ReservationRow {
  id: string; country_code: string; listing_id: string;
  listing_title: string; buyer_id: string; seller_id: string;
  hold_hours: number; message: string; status: string;
  history_json: string; responded_at: number | null; expires_at: number;
  created_at: number; updated_at: number;
}
function reservationView(row: ReservationRow, viewerId: string): Record<string, unknown> {
  return {
    id: row.id, country_code: row.country_code, listing_id: row.listing_id,
    listing_title: stripInvisible(row.listing_title),
    buyer_id: row.buyer_id,
    seller_id: row.seller_id,
    role: row.seller_id === viewerId ? 'seller' : 'buyer',
    hold_hours: row.hold_hours, message: stripInvisible(row.message),
    status: row.status,
    requested_at: iso(row.created_at), expires_at: iso(row.expires_at),
    responded_at: isoOrNull(row.responded_at),
    history: historyOf(row.history_json),
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
    payment: 'offline_between_parties',
  };
}
const RESERVATION_SELECT =
  'SELECT r.id, r.country_code, r.listing_id, ' +
  "COALESCE(NULLIF(r.listing_title, ''), l.title, '') AS listing_title, " +
  'r.buyer_id, r.seller_id, r.hold_hours, r.message, r.status, ' +
  'r.history_json, r.responded_at, r.expires_at, r.created_at, ' +
  'r.updated_at FROM listing_reservations r ' +
  'LEFT JOIN listings l ON l.id = r.listing_id ' +
  'AND l.country_code = r.country_code ';
async function expireReservation(
  db: D1Database, row: ReservationRow, now: number,
): Promise<ReservationRow> {
  if (!['requested', 'reserved'].includes(row.status) || row.expires_at > now) {
    return row;
  }
  const res = await db.prepare(
    "UPDATE listing_reservations SET status = 'expired', updated_at = ? " +
    'WHERE id = ? AND status = ?',
  ).bind(now, row.id, row.status).run();
  return changesOf(res) > 0
    ? { ...row, status: 'expired', updated_at: now } : row;
}

async function myReservationsRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await actorFor(request, env, 'viewings', '/api/reservations/mine');
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(actor, queryCountries(url));
  if (switchError) return switchError;
  const limit = intParam(url, 'limit', 50, 1, 100);
  if (limit === 'invalid') return validationError(['limit']);
  const country = actor.user.country_code;
  const results = safeRows<ReservationRow>((await actor.db.prepare(
    `${RESERVATION_SELECT}WHERE r.country_code = ? ` +
    'AND (r.buyer_id = ? OR r.seller_id = ?) ' +
    'ORDER BY r.created_at DESC, r.id DESC LIMIT ?',
  ).bind(country, actor.user.id, actor.user.id, limit)
    .all<ReservationRow>())?.results, limit);
  const blocked = await blockedIds(actor.db, actor.user.id, country);
  const now = Date.now();
  const items: Record<string, unknown>[] = [];
  for (const row of results) {
    if (!reservationRowSane(row) || row.country_code !== country ||
        (row.buyer_id !== actor.user.id && row.seller_id !== actor.user.id)) {
      continue;
    }
    const other = row.buyer_id === actor.user.id ? row.seller_id : row.buyer_id;
    if (blocked.has(other)) continue;
    items.push(reservationView(
      await expireReservation(actor.db, row, now), actor.user.id));
  }
  return jsonNoStore({ items, country_code: country });
}

async function respondReservationRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'viewings', `/api/reservations/${id}/respond`);
  if (!isActor(actor)) return actor.error;
  const body = await bodyFor(request);
  if (!body) return validationError(['body_object']);
  const switchError = countrySwitchError(
    actor, [...queryCountries(url), ...countryValues(body)]);
  if (switchError) return switchError;
  const action = str(body.action).toLowerCase();
  if (!['accept', 'reject', 'cancel', 'release', 'complete'].includes(action)) {
    return validationError(['action']);
  }
  const country = actor.user.country_code;
  const now = Date.now();
  let row = await actor.db.prepare(
    `${RESERVATION_SELECT}WHERE r.id = ? AND r.country_code = ?`,
  ).bind(id, country).first<ReservationRow>();
  if (!reservationRowSane(row) || row.id !== id ||
      row.country_code !== country ||
      (row.buyer_id !== actor.user.id && row.seller_id !== actor.user.id)) {
    return notFound('reservation');
  }
  row = await expireReservation(actor.db, row, now);
  const isBuyer = row.buyer_id === actor.user.id;
  const isSeller = row.seller_id === actor.user.id;
  const table: Record<string, { status: string; allowed: boolean }> = {
    'requested:accept': { status: 'reserved', allowed: isSeller },
    'requested:reject': { status: 'rejected', allowed: isSeller },
    'requested:cancel': { status: 'cancelled', allowed: isBuyer },
    'reserved:release': { status: 'released', allowed: isSeller },
    'reserved:cancel': { status: 'cancelled', allowed: isBuyer },
    'reserved:complete': { status: 'completed', allowed: isSeller },
  };
  const hit = table[`${row.status}:${action}`];
  if (!hit) return conflict('reservation_invalid_transition');
  if (!hit.allowed) return forbidden('reservation_forbidden_role');
  if ((action === 'accept' || action === 'complete') &&
      await isDemoListing(actor.db, country, row.listing_id)) {
    return forbidden(DEMO_LISTING_CODE);
  }
  if (await blockedBetween(actor.db, row.buyer_id, row.seller_id, country)) {
    return forbidden('interaction_blocked');
  }
  const history = appendHistory(row.history_json, action, actor.user.id, now);
  const expiresAt = action === 'accept'
    ? now + row.hold_hours * HOUR_MS : row.expires_at;
  let res: D1Result;
  if (action === 'accept') {
    // Exactly one live hold per listing, enforced inside the claim:
    // a racing accept for another buyer cannot also stamp reserved.
    res = await actor.db.prepare(
      'UPDATE listing_reservations SET status = ?, expires_at = ?, ' +
      'history_json = ?, responded_at = ?, updated_at = ? ' +
      'WHERE id = ? AND country_code = ? ' +
      "AND status = 'requested' AND NOT EXISTS (" +
      'SELECT 1 FROM listing_reservations other ' +
      'WHERE other.listing_id = ? AND other.country_code = ? ' +
      "AND other.id <> ? AND other.status = 'reserved' " +
      'AND other.expires_at > ?)',
    ).bind(
      hit.status, expiresAt, history, now, now, id, country,
      row.listing_id, country, id, now,
    ).run();
    if (changesOf(res) === 0) {
      return conflict('listing_already_reserved');
    }
  } else {
    res = await actor.db.prepare(
      'UPDATE listing_reservations SET status = ?, history_json = ?, ' +
      'responded_at = ?, updated_at = ? WHERE id = ? AND country_code = ? ' +
      'AND status = ?',
    ).bind(hit.status, history, now, now, id, country, row.status).run();
    if (changesOf(res) === 0) return conflict('state_changed');
  }
  if (action === 'complete') {
    // The offline deal happened: the listing is sold (legacy parity).
    const sold = await actor.db.prepare(
      "UPDATE listings SET status = 'sold', sold_at = ?, updated_at = ? " +
      "WHERE id = ? AND country_code = ? AND status = 'active'",
    ).bind(now, now, row.listing_id, country).run();
    if (changesOf(sold) > 0) {
      try {
        const slugRow = await actor.db.prepare(
          'SELECT slug FROM listings WHERE id = ? AND country_code = ?',
        ).bind(row.listing_id, country).first<{ slug: string | null }>();
        const { submitListingIndexNow } = await import('./phase7-seo.ts');
        await submitListingIndexNow(env, actor.db, country,
          { slug: slugRow?.slug, id: row.listing_id });
      } catch { /* never fails the reservation itself */ }
    }
  }
  const updated: ReservationRow = {
    ...row, status: hit.status, expires_at: expiresAt,
    history_json: history, responded_at: now, updated_at: now,
  };
  const other = isBuyer ? row.seller_id : row.buyer_id;
  await notify(env, actor.db, other, country, 'reservation_update', 'reservation',
    id, action, actor.user.id, row.listing_title, now);
  return jsonNoStore(reservationView(updated, actor.user.id));
}

// --- dispatcher -------------------------------------------------------------
// Returns null for paths outside this slice so index.ts can fall
// through to the other route groups; a known path with a wrong
// method is a 405 here (never a fall-through into another group).

export async function handlePhase4TradeRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  try {
    return await dispatchPhase4TradeRoute(request, env, url);
  } catch {
    // Fail closed: DB/auth/helper throws never leak or propagate.
    return internalError();
  }
}

/** Malformed path id on a known route+method: the family's 404 shape
 *  before actor/DB, so whitespace/control/bidi/slash/huge ids are
 *  never bound or interpolated into auth return paths. Wrong-method
 *  and unknown-subroute requests keep their 405/null behaviour. */
function malformedPathId(
  seg: string[], method: string,
): Response | null {
  const id = seg[2] ?? '';
  if (cleanId(id) !== null) return null;
  const family = seg[1];
  const sub = seg[3];
  if (family === 'listings' && seg.length === 4 &&
      ((sub === 'inspection-template' && method === 'GET') ||
        (sub === 'inspections' && method === 'POST') ||
        (sub === 'rental-requests' && method === 'POST'))) {
    return notFound('listing');
  }
  if (family === 'inspections' &&
      ((seg.length === 3 && (method === 'GET' || method === 'PUT')) ||
        (seg.length === 4 && sub === 'respond' && method === 'POST'))) {
    return notFound('inspection');
  }
  if (family === 'buy-requests' &&
      ((seg.length === 3 && method === 'DELETE') ||
        (seg.length === 4 &&
          ((sub === 'respond' && method === 'POST') ||
            (sub === 'matches' && method === 'GET') ||
            (sub === 'alerts' && method === 'PUT') ||
            (sub === 'close' && method === 'POST'))))) {
    return notFound('buy_request');
  }
  if (family === 'bundle-offers' && seg.length === 4 &&
      sub === 'respond' && method === 'POST') {
    return notFound('bundle_offer');
  }
  if (family === 'seller-offers' && seg.length === 4 &&
      sub === 'respond' && method === 'POST') {
    return notFound('seller_offer');
  }
  if (family === 'sellers' && seg.length === 4 &&
      sub === 'bundle-preset' && method === 'GET') {
    return notFound('seller');
  }
  if (family === 'rental-requests' && seg.length === 4 &&
      method === 'POST' &&
      (sub === 'respond' || sub === 'handover' || sub === 'return')) {
    return notFound('rental_request');
  }
  if (family === 'reservations' && seg.length === 4 &&
      sub === 'respond' && method === 'POST') {
    return notFound('reservation');
  }
  return null;
}

async function dispatchPhase4TradeRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const method = request.method.toUpperCase();
  const path = url.pathname.length > 1
    ? url.pathname.replace(/\/+$/, '') : url.pathname;
  const seg = path.split('/').filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch { return s; }
  });
  // seg[0] is 'api' for every route in this slice.
  if (seg[0] !== 'api') return null;
  const id = seg[2] ?? '';
  const malformed = malformedPathId(seg, method);
  if (malformed) return malformed;

  // /api/listings/{id}/inspection-template|inspections|rental-requests
  if (seg[1] === 'listings' && seg.length === 4) {
    if (seg[3] === 'inspection-template') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return inspectionTemplateRoute(request, env, url, id);
    }
    if (seg[3] === 'inspections') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return createInspectionRoute(request, env, url, id);
    }
    if (seg[3] === 'rental-requests') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return createRentalRoute(request, env, url, id);
    }
    return null;
  }
  // /api/inspections/mine | /api/inspections/{id}[/respond]
  if (seg[1] === 'inspections') {
    if (seg.length === 3 && id === 'mine') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return myInspectionsRoute(request, env, url);
    }
    if (seg.length === 3 && id) {
      if (method === 'GET') return getInspectionRoute(request, env, url, id);
      if (method === 'PUT') return editInspectionRoute(request, env, url, id);
      return methodNotAllowed(['GET', 'PUT']);
    }
    if (seg.length === 4 && seg[3] === 'respond') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return respondInspectionRoute(request, env, url, id);
    }
    return null;
  }
  // /api/buy-requests[/mine|/{id}[/respond|matches|alerts|close]]
  if (seg[1] === 'buy-requests') {
    if (seg.length === 2) {
      if (method === 'POST') return createBuyRequestRoute(request, env, url);
      if (method === 'GET') return listBuyRequestsRoute(request, env, url);
      return methodNotAllowed(['GET', 'POST']);
    }
    if (seg.length === 3 && id === 'mine') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return myBuyRequestsRoute(request, env, url);
    }
    if (seg.length === 3 && id) {
      if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
      return deleteBuyRequestRoute(request, env, url, id);
    }
    if (seg.length === 4 && id) {
      if (seg[3] === 'respond') {
        if (method !== 'POST') return methodNotAllowed(['POST']);
        return respondBuyRequestRoute(request, env, url, id);
      }
      if (seg[3] === 'matches') {
        if (method !== 'GET') return methodNotAllowed(['GET']);
        return buyRequestMatchesRoute(request, env, url, id);
      }
      if (seg[3] === 'responses') {
        if (method !== 'GET') return methodNotAllowed(['GET']);
        return buyRequestResponsesRoute(request, env, url, id);
      }
      if (seg[3] === 'alerts') {
        if (method !== 'PUT') return methodNotAllowed(['PUT']);
        return buyRequestAlertsRoute(request, env, url, id);
      }
      if (seg[3] === 'close') {
        if (method !== 'POST') return methodNotAllowed(['POST']);
        return closeBuyRequestRoute(request, env, url, id);
      }
    }
    return null;
  }
  // /api/barter/listings|matches|swap-chains
  if (seg[1] === 'barter' && seg.length === 3) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    if (id === 'listings') return barterListingsRoute(request, env, url);
    if (id === 'matches') return barterMatchesRoute(request, env, url);
    if (id === 'swap-chains') return barterSwapChainsRoute(request, env, url);
    return null;
  }
  // /api/bundle-offers[/mine|/{id}/respond]
  if (seg[1] === 'bundle-offers') {
    if (seg.length === 2) {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return createBundleRoute(request, env, url);
    }
    if (seg.length === 3 && id === 'mine') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return myBundlesRoute(request, env, url);
    }
    if (seg.length === 4 && seg[3] === 'respond') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return respondBundleRoute(request, env, url, id);
    }
    return null;
  }
  // /api/seller-offers/mine | /api/seller-offers/{id}/respond
  if (seg[1] === 'seller-offers') {
    if (seg.length === 3 && id === 'mine') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return mySellerOffersRoute(request, env, url);
    }
    if (seg.length === 4 && seg[3] === 'respond') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return respondSellerOfferRoute(request, env, url, id);
    }
    return null;
  }
  // /api/seller/bundle-preset | /api/sellers/{id}/bundle-preset
  if (seg[1] === 'seller' && seg.length === 3 && id === 'bundle-preset') {
    if (method !== 'PUT') return methodNotAllowed(['PUT']);
    return putBundlePresetRoute(request, env, url);
  }
  if (seg[1] === 'sellers' && seg.length === 4 && seg[3] === 'bundle-preset') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return getBundlePresetRoute(request, env, url, id);
  }
  // /api/rental-requests/mine | /api/rental-requests/{id}/respond|handover|return
  if (seg[1] === 'rental-requests') {
    if (seg.length === 3 && id === 'mine') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return myRentalsRoute(request, env, url);
    }
    if (seg.length === 4 && id) {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      if (seg[3] === 'respond') return respondRentalRoute(request, env, url, id);
      if (seg[3] === 'handover') {
        return rentalPhotoStepRoute(request, env, url, id, 'handover');
      }
      if (seg[3] === 'return') {
        return rentalPhotoStepRoute(request, env, url, id, 'return');
      }
    }
    return null;
  }
  // /api/reservations/mine | /api/reservations/{id}/respond
  if (seg[1] === 'reservations') {
    if (seg.length === 3 && id === 'mine') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return myReservationsRoute(request, env, url);
    }
    if (seg.length === 4 && seg[3] === 'respond') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return respondReservationRoute(request, env, url, id);
    }
    return null;
  }
  return null;
}
