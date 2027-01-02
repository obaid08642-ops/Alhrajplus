// Phase 2 remainder group A routes (22): users/me cars (9),
// listing-drafts (6), possession-renewals / price-drop-schedules /
// search-event / storefront (4) and vacation (3). Parent wires
// handleGroupARoute into index.ts after jobs; self-contained.
//
// Isolation contract (same as listings/jobs): every surface here is
// personal, so the country is the ACCOUNT country, a client country
// echo that differs is 409 country_switch_required, and every SQL
// statement carries country_code = ? bound to that one country plus
// the owner id. Foreign-country / other-owner rows are
// indistinguishable 404s (lists: empty), never leaked. Guests get
// 401 auth_required on all 22 (sign-in sheet + return to action).
// Direct classifieds only: no payment/escrow/shipping/guarantee
// field is read or stored; car/draft data is owner-reported, never
// labelled verified; plate/VIN never leave the owner view and are
// never copied into a sell draft; full IMEI/VIN are publish-time
// only and only their last 4 characters persist.
import type { Env } from './env.ts';
import { applyCaptionsToAttrs } from './captions.mjs';
import { jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import {
  clientCountryMismatch,
  duplicateIdentifierSignalForPublish,
  extractIdentifiersForPublish,
  isActor,
  pricePercentileJsonForPublish,
  maybeEvaluateFraudAfterCreate,
  moderationFlagsForListing,
  riskHoldDecision,
  riskSignalsJsonForPublish,
  riskStorageFieldsForPublish,
  riskSummaryForPublish,
  storeListingUrlHashesForPublish,
  storedIdentifiersForPublish,
  requireActor,
  collectListingMediaRefs,
  linkListingMedia,
  runPublishPipeline,
  validateCategoryAttrs,
  regulatedGateError,
  validateListingMediaRefs,
  auctionInsertStatement,
  auctionStateForListing,
  type Actor,
} from './listings-routes.ts';
import { parseAuctionTerms } from './auction-terms.mjs';
import {
  applyGiveawayColumns, giveawayCreateGate, giveawayEditGuard,
} from './s32b-giveaway-gate.ts';
import { publicBaseUrl } from './media.mjs';
import { majorToMinor } from './currency.mjs';
import {
  filterCountryRows,
  normalizeArabic,
  tokenize,
} from './logic.mjs';
import {
  isEditableStatus,
  publicListing,
  statusAfterEdit,
  validateListingInput,
  type ListingDbRow,
} from './listings.mjs';
import {
  DRAFT_EXPIRY_DAYS,
  DRAFT_PUBLISH_LEASE_MS,
  DRAFT_TOMBSTONE_DAYS,
  MAX_CARS_PER_USER_COUNTRY,
  MAX_CREATE_DRAFTS,
  MAX_RECORDS_PER_CAR,
  carMedia,
  carOwnerView,
  carSummaryView,
  draftExpired,
  draftView,
  possessionRenewalState,
  priceDropView,
  sanitizeCar,
  sanitizeCarRecord,
  sanitizeDraftPayload,
  sellDraftPayload,
  storefrontSlug,
  storefrontView,
  vacationActive,
  vacationView,
  validateSearchEvent,
  validateStorefrontInput,
  validateVacationInput,
  type CarRecordRow,
  type CarRow,
  type DraftRow,
  type PriceDropRow,
  type StorefrontRow,
  type VacationRow,
} from './groupa.mjs';

const DAY_MS = 86400_000;
const carNotFound = (): Response =>
  errorJson(404, 'car_not_found', 'car_not_found');
const draftNotFound = (): Response =>
  errorJson(404, 'draft_not_found', 'draft_not_found');
const listingNotFound = (): Response =>
  errorJson(404, 'listing_not_found', 'listing_not_found');
const validationFailed = (errors: string[]): Response =>
  errorJson(422, 'validation_failed', 'validation_failed', { errors });

// Malformed-input guards (2026-12-22 audit): path ids, actor/helper
// results, DB row shapes and counts are never trusted verbatim. Caps
// preserve valid traffic (ids are uuid/slug sized in production).
const INVISIBLE_RE =
  /[\u0000-\u0020\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const CTRL_RE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const cleanId = (raw: unknown, max = 128): string | null =>
  typeof raw === 'string' && raw.length >= 1 && raw.length <= max &&
  !INVISIBLE_RE.test(raw) && !raw.includes('/') && !raw.includes('\\')
    ? raw : null;
const COUNTRY_RE = /^[A-Z]{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const internalError = (): Response =>
  errorJson(500, 'internal_error', 'internal_error');
const isPlainObj = (raw: unknown): raw is Record<string, unknown> =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw);
const finiteNum = (raw: unknown): number | null =>
  typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
const safeCount = (raw: unknown): number => {
  const n = typeof raw === 'bigint' ? Number(raw)
    : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0
    ? Math.trunc(n) : 0;
};
const changesOf = (run: unknown): number =>
  safeCount((run as { meta?: { changes?: unknown } } | null)?.meta?.changes);
const safeRows = <T,>(raw: unknown): T[] =>
  (Array.isArray(raw) ? raw as T[] : []);
const boundedStr = (raw: unknown, max: number): raw is string =>
  typeof raw === 'string' && raw.length <= max;
const optBoundedStr = (raw: unknown, max: number): boolean =>
  raw === null || raw === undefined || boundedStr(raw, max);
const flag01 = (raw: unknown): boolean =>
  raw === 0 || raw === 1 || raw === true || raw === false ||
  raw === null || raw === undefined;
const optFinite = (raw: unknown): boolean =>
  raw === null || raw === undefined || finiteNum(raw) !== null;
const intAtLeast = (raw: unknown, min: number): boolean =>
  typeof raw === 'number' && Number.isInteger(raw) && raw >= min;
const jsonBounded = (raw: unknown, max: number): boolean => {
  try {
    const text = JSON.stringify(raw);
    return typeof text === 'string' && text.length <= max;
  } catch { return false; }
};
/** Validator/helper result shape: ok flag, bounded errors, plain value. */
const resultSane = (raw: unknown): raw is {
  ok: boolean; errors: string[]; value: Record<string, unknown>;
} => isPlainObj(raw) && typeof raw.ok === 'boolean' &&
  Array.isArray(raw.errors) && raw.errors.length <= 50 &&
  raw.errors.every((e) => boundedStr(e, 128)) &&
  (!raw.ok || isPlainObj(raw.value));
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
/** clientCountryMismatch with bounded echoes: a huge/object country
 *  value is a bounded 400, never reflected verbatim. */
function countryMismatch(
  body: Record<string, unknown>, country: string,
): Response | null {
  for (const name of ['country', 'country_code', 'cc']) {
    const raw = body[name];
    if (raw === undefined || raw === null || raw === '') continue;
    if (typeof raw !== 'string' || raw.trim().length > 8 ||
        CTRL_RE.test(raw)) {
      return errorJson(400, 'country_unsupported', 'country_unsupported',
        { country: null });
    }
  }
  const mismatch = clientCountryMismatch(body, country);
  return mismatch === null || mismatch instanceof Response
    ? mismatch : internalError();
}
function carRowSane(row: unknown): row is CarDbRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.user_id) !== null &&
    boundedStr(r.brand, 200) && boundedStr(r.model, 200) &&
    optBoundedStr(r.trim, 200) && intAtLeast(r.year, 1900) &&
    (r.year as number) <= 2100 && optBoundedStr(r.color, 100) &&
    optBoundedStr(r.nickname, 200) && optBoundedStr(r.photo_url, 4096) &&
    optBoundedStr(r.plate, 64) && optBoundedStr(r.vin, 64) &&
    (r.mileage_km === null || r.mileage_km === undefined ||
      (finiteNum(r.mileage_km) !== null && (r.mileage_km as number) >= 0)) &&
    optBoundedStr(r.transmission, 32) && optBoundedStr(r.fuel_type, 32) &&
    optBoundedStr(r.documents_json, 65536) &&
    optBoundedStr(r.next_service_date, 32) &&
    (r.next_service_mileage_km === null ||
      r.next_service_mileage_km === undefined ||
      (finiteNum(r.next_service_mileage_km) !== null &&
        (r.next_service_mileage_km as number) >= 0)) &&
    flag01(r.share_enabled) && optBoundedStr(r.share_token_hash, 128) &&
    optFinite(r.share_expires_at) &&
    (r.listing_id === null || r.listing_id === undefined ||
      cleanId(r.listing_id) !== null) &&
    optFinite(r.created_at) && optFinite(r.updated_at);
}
function recordRowSane(row: unknown): row is CarRecordRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && cleanId(r.car_id) !== null &&
    typeof r.country_code === 'string' && COUNTRY_RE.test(r.country_code) &&
    boundedStr(r.kind, 32) && boundedStr(r.record_date, 32) &&
    boundedStr(r.title, 500) && optBoundedStr(r.notes, 4000) &&
    optFinite(r.mileage_km) && optFinite(r.cost) &&
    optBoundedStr(r.currency, 8) && optBoundedStr(r.receipt_url, 4096) &&
    optBoundedStr(r.severity, 32) && optFinite(r.created_at);
}
const DRAFT_STATUSES = ['active', 'publishing', 'published'];
function draftRowSane(row: unknown): row is DraftRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && cleanId(r.user_id) !== null &&
    typeof r.country_code === 'string' && COUNTRY_RE.test(r.country_code) &&
    (r.kind === 'create' || r.kind === 'edit') &&
    (r.listing_id === null || r.listing_id === undefined ||
      cleanId(r.listing_id) !== null) &&
    (r.client_draft_id === null || r.client_draft_id === undefined ||
      cleanId(r.client_draft_id, 200) !== null) &&
    typeof r.status === 'string' && DRAFT_STATUSES.includes(r.status) &&
    intAtLeast(r.version, 0) && boundedStr(r.payload_json, 262144) &&
    (r.publish_key === null || r.publish_key === undefined ||
      cleanId(r.publish_key, 100) !== null) &&
    (r.published_listing_id === null ||
      r.published_listing_id === undefined ||
      cleanId(r.published_listing_id) !== null) &&
    optFinite(r.publishing_started_at) &&
    optFinite(r.base_listing_updated_at) &&
    optBoundedStr(r.last_publish_error, 1000) &&
    optFinite(r.created_at) && optFinite(r.updated_at) &&
    finiteNum(r.expires_at) !== null;
}
function carValueSane(v: Record<string, unknown>, partial: boolean): boolean {
  const reqStr = (raw: unknown, max: number): boolean =>
    partial ? optBoundedStr(raw, max)
      : boundedStr(raw, max) && raw.length > 0;
  return reqStr(v.brand, 200) && reqStr(v.model, 200) &&
    optBoundedStr(v.trim, 200) &&
    (partial ? (v.year === undefined || v.year === null ||
        (intAtLeast(v.year, 1900) && (v.year as number) <= 2100))
      : intAtLeast(v.year, 1900) && (v.year as number) <= 2100) &&
    optBoundedStr(v.color, 100) && optBoundedStr(v.nickname, 200) &&
    optBoundedStr(v.photo_url, 4096) && optBoundedStr(v.plate, 64) &&
    optBoundedStr(v.vin, 64) &&
    (v.mileage_km === null || v.mileage_km === undefined ||
      (finiteNum(v.mileage_km) !== null && (v.mileage_km as number) >= 0)) &&
    optBoundedStr(v.transmission, 32) && optBoundedStr(v.fuel_type, 32) &&
    (v.documents === undefined ||
      (isPlainObj(v.documents) && jsonBounded(v.documents, 65536))) &&
    optBoundedStr(v.next_service_date, 32) &&
    (v.next_service_mileage_km === null ||
      v.next_service_mileage_km === undefined ||
      (finiteNum(v.next_service_mileage_km) !== null &&
        (v.next_service_mileage_km as number) >= 0));
}
function recordValueSane(v: Record<string, unknown>): boolean {
  return (v.client_id === null || v.client_id === undefined ||
      cleanId(v.client_id, 200) !== null) &&
    boundedStr(v.kind, 32) && boundedStr(v.date, 32) &&
    boundedStr(v.title, 500) && optBoundedStr(v.notes, 4000) &&
    optFinite(v.mileage_km) && optFinite(v.cost) &&
    optBoundedStr(v.currency, 8) && optBoundedStr(v.receipt_url, 4096) &&
    optBoundedStr(v.severity, 32);
}

async function readBodyOrEmpty(
  request: Request,
): Promise<Record<string, unknown> | null> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > 65536) return null;
  let text: string;
  try { text = await request.text(); } catch { return null; }
  if (text.length > 65536) return null;
  if (text.trim() === '') return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>) : null;
  } catch { return null; }
}

function queryCountryMismatch(actor: Actor, url: URL): Response | null {
  for (const name of ['country_code', 'country', 'cc']) {
    for (const raw of url.searchParams.getAll(name)) {
      const mismatch = countryMismatch(
        { country_code: raw }, actor.user.country_code);
      if (mismatch) return mismatch;
    }
  }
  return null;
}

function validClientId(raw: unknown): string | null | 'invalid' {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') return 'invalid';
  const text = raw.trim();
  return text.length >= 8 && text.length <= 100 &&
    !CTRL_RE.test(text) && !text.includes('/') && !text.includes('\\')
    ? text : 'invalid';
}

function randomToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Unified share contract with group C's car report: only the SHA-256
// hex of the token is stored (share_token_hash); the raw token is
// returned to the owner once, at mint/rotate time, and never persisted.
async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}

// --- My car file -----------------------------------------------------------

interface CarDbRow extends Omit<CarRow, 'documents'> {
  documents_json: string;
}
const CAR_COLUMNS =
  'id, country_code, user_id, brand, model, trim, year, color, nickname, ' +
  'photo_url, plate, vin, mileage_km, transmission, fuel_type, ' +
  'documents_json, next_service_date, next_service_mileage_km, ' +
  'share_enabled, share_token_hash, share_expires_at, listing_id, ' +
  'created_at, updated_at';
const RECORD_COLUMNS =
  'id, car_id, country_code, kind, record_date, title, notes, mileage_km, ' +
  'cost, currency, receipt_url, severity, created_at';

function toCarRow(row: CarDbRow): CarRow {
  let documents: CarRow['documents'] = {};
  try {
    const parsed: unknown = JSON.parse(
      typeof row.documents_json === 'string' &&
        row.documents_json.length <= 65536 ? row.documents_json : '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      documents = parsed as CarRow['documents'];
    }
  } catch { documents = {}; }
  const { documents_json: _ignored, ...rest } = row;
  return { ...rest, documents };
}

async function loadCar(
  actor: Actor, carId: string,
): Promise<CarRow | null> {
  const row = await actor.db.prepare(
    `SELECT ${CAR_COLUMNS} FROM user_cars ` +
    'WHERE id = ? AND country_code = ? AND user_id = ?',
  ).bind(carId, actor.user.country_code, actor.user.id).first<CarDbRow>();
  return row && carRowSane(row) && row.id === carId &&
    row.country_code === actor.user.country_code &&
    row.user_id === actor.user.id ? toCarRow(row) : null;
}

async function loadRecords(
  actor: Actor, carId: string,
): Promise<CarRecordRow[]> {
  const { results } = await actor.db.prepare(
    `SELECT ${RECORD_COLUMNS} FROM user_car_records ` +
    'WHERE car_id = ? AND country_code = ? AND user_id = ? ' +
    'ORDER BY record_date DESC, created_at DESC, id DESC LIMIT ?',
  ).bind(carId, actor.user.country_code, actor.user.id,
    MAX_RECORDS_PER_CAR).all<CarRecordRow>();
  return safeRows<CarRecordRow>(
    filterCountryRows(safeRows(results), actor.user.country_code))
    .filter((row) => recordRowSane(row) && row.car_id === carId &&
      row.country_code === actor.user.country_code);
}

function payloadOf(body: Record<string, unknown>): unknown {
  if ('payload' in body) return body.payload;
  const { country_code: _c, country: _cc, client_id: _id,
    idempotency_key: _k, ...rest } = body;
  return rest;
}

async function createCar(
  request: Request, env: Env, pathname: string,
): Promise<Response> {
  const actor = await actorFor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = countryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const clientId = validClientId(body.client_id ?? body.idempotency_key);
  if (clientId === 'invalid') return validationFailed(['client_id_invalid']);
  const country = actor.user.country_code;
  if (clientId) {
    const existing = await actor.db.prepare(
      `SELECT ${CAR_COLUMNS} FROM user_cars WHERE user_id = ? ` +
      'AND country_code = ? AND client_id = ?',
    ).bind(actor.user.id, country, clientId).first<CarDbRow>();
    if (existing) {
      if (!carRowSane(existing) ||
          existing.country_code !== country ||
          existing.user_id !== actor.user.id) return internalError();
      const car = toCarRow(existing);
      return jsonNoStore(carOwnerView(car, await loadRecords(actor, car.id)));
    }
  }
  const clean = sanitizeCar(payloadOf(body));
  if (!resultSane(clean as unknown)) return internalError();
  if (!clean.ok) return validationFailed(clean.errors);
  if (!carValueSane(clean.value as unknown as Record<string, unknown>, false)) return internalError();
  const v = clean.value;
  const now = Date.now();
  const id = crypto.randomUUID();
  // Cap inside the insert: concurrent creates cannot race past 10.
  const inserted = await actor.db.prepare(
    'INSERT INTO user_cars (id, country_code, user_id, client_id, brand, ' +
    'model, trim, year, color, nickname, photo_url, plate, vin, ' +
    'mileage_km, transmission, fuel_type, documents_json, ' +
    'next_service_date, next_service_mileage_km, created_at, updated_at) ' +
    'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? ' +
    'WHERE (SELECT COUNT(*) FROM user_cars WHERE user_id = ? ' +
    'AND country_code = ?) < ?',
  ).bind(
    id, country, actor.user.id, clientId, v.brand, v.model, v.trim ?? null,
    v.year, v.color ?? null, v.nickname ?? null, v.photo_url ?? null,
    v.plate ?? null, v.vin ?? null, v.mileage_km ?? null,
    v.transmission ?? null, v.fuel_type ?? null,
    JSON.stringify(v.documents ?? {}), v.next_service_date ?? null,
    v.next_service_mileage_km ?? null, now, now,
    actor.user.id, country, MAX_CARS_PER_USER_COUNTRY,
  ).run();
  if (changesOf(inserted) === 0) {
    return errorJson(422, 'car_limit_reached', 'car_limit_reached',
      { max_cars: MAX_CARS_PER_USER_COUNTRY });
  }
  const car = await loadCar(actor, id);
  if (!car) return internalError();
  return jsonNoStore(carOwnerView(car, []), 201);
}

async function listCars(
  request: Request, env: Env, url: URL, pathname: string,
): Promise<Response> {
  const actor = await actorFor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  const country = actor.user.country_code;
  const { results } = await actor.db.prepare(
    `SELECT ${CAR_COLUMNS} FROM user_cars WHERE user_id = ? ` +
    'AND country_code = ? ORDER BY updated_at DESC, id DESC LIMIT 50',
  ).bind(actor.user.id, country).all<CarDbRow>();
  const rows = safeRows<CarDbRow>(
    filterCountryRows(safeRows(results), country))
    .filter((row) => carRowSane(row) && row.country_code === country &&
      row.user_id === actor.user.id);
  const cars: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const car = toCarRow(row);
    const summary: unknown = carSummaryView(
      car, await loadRecords(actor, car.id));
    if (isPlainObj(summary) && summary.id === car.id) cars.push(summary);
  }
  const reminders = cars.flatMap((car) =>
    (Array.isArray(car.reminders) ? car.reminders : [])
      .filter((r): r is Record<string, unknown> =>
        isPlainObj(r) && jsonBounded(r, 4096))
      .slice(0, 50)
      .map((r) => ({ ...r, car_id: car.id })));
  return jsonNoStore({ cars, reminders, country_code: country });
}

async function getCar(
  request: Request, env: Env, url: URL, carId: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', `/api/users/me/cars/${carId}`);
  if (!isActor(actor)) return actor.error;
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  const car = await loadCar(actor, carId);
  if (!car) return carNotFound();
  return jsonNoStore(carOwnerView(car, await loadRecords(actor, car.id)));
}

async function updateCar(
  request: Request, env: Env, carId: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', `/api/users/me/cars/${carId}`);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = countryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const car = await loadCar(actor, carId);
  if (!car) return carNotFound();
  const clean = sanitizeCar(payloadOf(body), { partial: true });
  if (!resultSane(clean as unknown)) return internalError();
  if (!clean.ok) return validationFailed(clean.errors);
  if (!carValueSane(clean.value as unknown as Record<string, unknown>, true)) return internalError();
  const v = clean.value;
  const documents = v.documents
    ? { ...car.documents, ...v.documents } : car.documents;
  const merged: CarRow = {
    ...car,
    brand: v.brand ?? car.brand, model: v.model ?? car.model,
    trim: v.trim !== undefined ? v.trim : car.trim,
    year: v.year ?? car.year,
    color: v.color !== undefined ? v.color : car.color,
    nickname: v.nickname !== undefined ? v.nickname : car.nickname,
    photo_url: v.photo_url !== undefined ? v.photo_url : car.photo_url,
    plate: v.plate !== undefined ? v.plate : car.plate,
    vin: v.vin !== undefined ? v.vin : car.vin,
    mileage_km: v.mileage_km !== undefined ? v.mileage_km : car.mileage_km,
    transmission: v.transmission !== undefined ? v.transmission : car.transmission,
    fuel_type: v.fuel_type !== undefined ? v.fuel_type : car.fuel_type,
    documents,
    next_service_date: v.next_service_date !== undefined
      ? v.next_service_date : car.next_service_date,
    next_service_mileage_km: v.next_service_mileage_km !== undefined
      ? v.next_service_mileage_km : car.next_service_mileage_km,
    updated_at: Date.now(),
  };
  const updated = await actor.db.prepare(
    'UPDATE user_cars SET brand = ?, model = ?, trim = ?, year = ?, ' +
    'color = ?, nickname = ?, photo_url = ?, plate = ?, vin = ?, ' +
    'mileage_km = ?, transmission = ?, fuel_type = ?, documents_json = ?, ' +
    'next_service_date = ?, next_service_mileage_km = ?, updated_at = ? ' +
    'WHERE id = ? AND country_code = ? AND user_id = ?',
  ).bind(
    merged.brand, merged.model, merged.trim, merged.year, merged.color,
    merged.nickname, merged.photo_url, merged.plate, merged.vin,
    merged.mileage_km, merged.transmission, merged.fuel_type,
    JSON.stringify(documents), merged.next_service_date,
    merged.next_service_mileage_km, merged.updated_at,
    carId, actor.user.country_code, actor.user.id,
  ).run();
  if (changesOf(updated) === 0) return carNotFound();
  return jsonNoStore(carOwnerView(merged, await loadRecords(actor, carId)));
}

async function deleteCar(
  request: Request, env: Env, url: URL, carId: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', `/api/users/me/cars/${carId}`);
  if (!isActor(actor)) return actor.error;
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  const car = await loadCar(actor, carId);
  if (!car) return carNotFound();
  const media: unknown = carMedia(car, await loadRecords(actor, carId));
  if (!isPlainObj(media) || !Array.isArray(media.images)) {
    return internalError();
  }
  const deleted = await actor.db.prepare(
    'DELETE FROM user_cars WHERE id = ? AND country_code = ? AND user_id = ?',
  ).bind(carId, actor.user.country_code, actor.user.id).run();
  if (changesOf(deleted) === 0) return carNotFound();
  // Media bytes are Phase 3 (R2); report the count honestly instead of
  // pretending a cleanup queue ran. URLs stay owner-known only.
  return jsonNoStore({ ok: true, media_queued: 0,
    media_orphaned: media.images.length });
}

async function addCarRecord(
  request: Request, env: Env, carId: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', `/api/users/me/cars/${carId}/records`);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = countryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const car = await loadCar(actor, carId);
  if (!car) return carNotFound();
  const clean = sanitizeCarRecord(payloadOf(body));
  if (!resultSane(clean as unknown)) return internalError();
  if (!clean.ok) return validationFailed(clean.errors);
  if (!recordValueSane(clean.value as unknown as Record<string, unknown>)) return internalError();
  const v = clean.value;
  const country = actor.user.country_code;
  if (v.client_id) {
    const existing = await actor.db.prepare(
      'SELECT id FROM user_car_records WHERE car_id = ? ' +
      'AND country_code = ? AND user_id = ? AND client_id = ?',
    ).bind(carId, country, actor.user.id, v.client_id)
      .first<{ id: string }>();
    if (existing && cleanId(existing.id) === null) return internalError();
    if (existing) {
      return jsonNoStore(carOwnerView(car, await loadRecords(actor, carId)));
    }
  }
  const now = Date.now();
  const inserted = await actor.db.prepare(
    'INSERT INTO user_car_records (id, country_code, car_id, user_id, ' +
    'client_id, kind, record_date, title, notes, mileage_km, cost, ' +
    'currency, receipt_url, severity, created_at) ' +
    'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? ' +
    'WHERE (SELECT COUNT(*) FROM user_car_records WHERE car_id = ? ' +
    'AND country_code = ?) < ?',
  ).bind(
    crypto.randomUUID(), country, carId, actor.user.id, v.client_id,
    v.kind, v.date, v.title, v.notes, v.mileage_km, v.cost, v.currency,
    v.receipt_url, v.severity, now, carId, country, MAX_RECORDS_PER_CAR,
  ).run();
  if (changesOf(inserted) === 0) {
    return errorJson(422, 'car_record_limit_reached',
      'car_record_limit_reached', { max_records: MAX_RECORDS_PER_CAR });
  }
  if (v.mileage_km !== null) {
    // Odometer only ever advances (conditional max, never stale-write).
    await actor.db.prepare(
      'UPDATE user_cars SET mileage_km = ?, updated_at = ? WHERE id = ? ' +
      'AND country_code = ? AND user_id = ? ' +
      'AND (mileage_km IS NULL OR mileage_km < ?)',
    ).bind(v.mileage_km, now, carId, country, actor.user.id, v.mileage_km)
      .run();
  }
  await actor.db.prepare(
    'UPDATE user_cars SET updated_at = ? WHERE id = ? ' +
    'AND country_code = ? AND user_id = ?',
  ).bind(now, carId, country, actor.user.id).run();
  const fresh = await loadCar(actor, carId);
  return jsonNoStore(
    carOwnerView(fresh ?? car, await loadRecords(actor, carId)), 201);
}

async function deleteCarRecord(
  request: Request, env: Env, url: URL, carId: string, recordId: string,
): Promise<Response> {
  const actor = await actorFor(request, env, 'personal',
    `/api/users/me/cars/${carId}/records/${recordId}`);
  if (!isActor(actor)) return actor.error;
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  const car = await loadCar(actor, carId);
  if (!car) return carNotFound();
  const deleted = await actor.db.prepare(
    'DELETE FROM user_car_records WHERE id = ? AND car_id = ? ' +
    'AND country_code = ? AND user_id = ?',
  ).bind(recordId, carId, actor.user.country_code, actor.user.id).run();
  if (changesOf(deleted) === 0) {
    return errorJson(404, 'car_record_not_found', 'car_record_not_found');
  }
  await actor.db.prepare(
    'UPDATE user_cars SET updated_at = ? WHERE id = ? ' +
    'AND country_code = ? AND user_id = ?',
  ).bind(Date.now(), carId, actor.user.country_code, actor.user.id).run();
  const fresh = await loadCar(actor, carId);
  return jsonNoStore(carOwnerView(fresh ?? car, await loadRecords(actor, carId)));
}

async function setCarShare(
  request: Request, env: Env, carId: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', `/api/users/me/cars/${carId}/share`);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = countryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
    return validationFailed(['enabled_invalid']);
  }
  // U-099: a share link always expires (default 30d, owner may pick
  // 1..90d); disabling clears token and expiry together.
  const days = body.expires_in_days === undefined ? 30 : body.expires_in_days;
  if (!Number.isInteger(days) || (days as number) < 1 || (days as number) > 90) {
    return validationFailed(['expires_in_days_invalid']);
  }
  const car = await loadCar(actor, carId);
  if (!car) return carNotFound();
  const enabled = body.enabled === true;
  // Enabling always mints/rotates: the stored value is a hash, so a
  // previous raw token can never be re-shown (shown once, here).
  const token = enabled ? randomToken() : null;
  const tokenHash = token ? await sha256Hex(token) : null;
  const nowMs = Date.now();
  const updated = await actor.db.prepare(
    'UPDATE user_cars SET share_enabled = ?, share_token_hash = ?, ' +
    'share_expires_at = ?, updated_at = ? ' +
    'WHERE id = ? AND country_code = ? AND user_id = ?',
  ).bind(enabled ? 1 : 0, tokenHash,
    enabled ? nowMs + (days as number) * 86400000 : null, nowMs, carId,
    actor.user.country_code, actor.user.id).run();
  if (changesOf(updated) === 0) return carNotFound();
  const fresh = await loadCar(actor, carId);
  return jsonNoStore(carOwnerView(
    { ...(fresh ?? car), share_token: token },
    await loadRecords(actor, carId),
  ));
}

// --- Listing drafts --------------------------------------------------------

const DRAFT_COLUMNS =
  'id, user_id, country_code, kind, listing_id, client_draft_id, status, ' +
  'version, payload_json, publish_key, published_listing_id, ' +
  'publishing_started_at, base_listing_updated_at, last_publish_error, ' +
  'created_at, updated_at, expires_at';

async function loadDraft(actor: Actor, draftId: string): Promise<DraftRow | null> {
  const row = await actor.db.prepare(
    `SELECT ${DRAFT_COLUMNS} FROM listing_drafts WHERE id = ? ` +
    'AND country_code = ? AND user_id = ?',
  ).bind(draftId, actor.user.country_code, actor.user.id).first<DraftRow>();
  return row && draftRowSane(row) && row.id === draftId &&
    row.country_code === actor.user.country_code &&
    row.user_id === actor.user.id ? row : null;
}

type DraftResult = { row: DraftRow; created: boolean } | { error: Response };

async function createDraftInternal(
  actor: Actor,
  input: {
    kind: string; listingId: string | null; clientDraftId: string | null;
    payload: unknown; baseListingUpdatedAt: number | null;
  },
): Promise<DraftResult> {
  const country = actor.user.country_code;
  const now = Date.now();
  const clean = sanitizeDraftPayload(input.payload ?? {});
  if (!resultSane(clean as unknown)) return { error: internalError() };
  if (!clean.ok) return { error: validationFailed(clean.errors) };
  if (!jsonBounded(clean.value, 262144)) {
    return { error: internalError() };
  }

  const findExisting = async (): Promise<DraftRow | null> => {
    if (input.clientDraftId) {
      const byClient = await actor.db.prepare(
        `SELECT ${DRAFT_COLUMNS} FROM listing_drafts WHERE user_id = ? ` +
        'AND client_draft_id = ?',
      ).bind(actor.user.id, input.clientDraftId).first<DraftRow>();
      if (byClient) return byClient;
    }
    if (input.kind === 'edit' && input.listingId) {
      return actor.db.prepare(
        `SELECT ${DRAFT_COLUMNS} FROM listing_drafts WHERE user_id = ? ` +
        "AND kind = 'edit' AND listing_id = ? " +
        "AND status IN ('active', 'publishing')",
      ).bind(actor.user.id, input.listingId).first<DraftRow>();
    }
    return null;
  };
  const deleteCorpse = async (row: DraftRow): Promise<void> => {
    await actor.db.prepare(
      'DELETE FROM listing_drafts WHERE id = ? AND user_id = ? ' +
      'AND status = ? AND version = ? AND expires_at = ?',
    ).bind(row.id, actor.user.id, row.status, row.version, row.expires_at).run();
  };

  const existing = await findExisting();
  if (existing) {
    if (existing.country_code !== country) {
      return { error: errorJson(409, 'country_switch_required',
        'country_switch_required',
        { home_country: country,
          requested_country: typeof existing.country_code === 'string' &&
            COUNTRY_RE.test(existing.country_code)
            ? existing.country_code : null }) };
    }
    if (!draftRowSane(existing) || existing.user_id !== actor.user.id ||
        (input.clientDraftId &&
          existing.client_draft_id !== input.clientDraftId) ||
        (input.kind === 'edit' && input.listingId &&
          (existing.kind !== 'edit' ||
            existing.listing_id !== input.listingId))) {
      return { error: internalError() };
    }
    const corpse = existing.status === 'published' || draftExpired(existing, now);
    if (!corpse) return { row: existing, created: false };
    await deleteCorpse(existing);
  }

  const id = crypto.randomUUID();
  const insertSql =
    'INSERT INTO listing_drafts (id, country_code, user_id, kind, ' +
    'listing_id, client_draft_id, status, version, payload_json, ' +
    'base_listing_updated_at, created_at, updated_at, expires_at) ' +
    'SELECT ?, ?, ?, ?, ?, ?, \'active\', 1, ?, ?, ?, ?, ?' +
    (input.kind === 'create'
      ? ' WHERE (SELECT COUNT(*) FROM listing_drafts WHERE user_id = ? ' +
        "AND country_code = ? AND kind = 'create' " +
        "AND status IN ('active', 'publishing') AND expires_at > ?) < ?"
      : '');
  const binds: unknown[] = [
    id, country, actor.user.id, input.kind, input.listingId,
    input.clientDraftId, JSON.stringify(clean.value),
    input.baseListingUpdatedAt, now, now, now + DRAFT_EXPIRY_DAYS * DAY_MS,
  ];
  if (input.kind === 'create') {
    binds.push(actor.user.id, country, now, MAX_CREATE_DRAFTS);
  }
  let inserted;
  try {
    inserted = await actor.db.prepare(insertSql).bind(...binds).run();
  } catch {
    // Unique-index race (client_draft_id / edit draft): the winner is
    // the idempotent result.
    const winner = await findExisting();
    if (winner && draftRowSane(winner) &&
        winner.user_id === actor.user.id &&
        winner.country_code === country &&
        winner.status !== 'published' && !draftExpired(winner, now)) {
      return { row: winner, created: false };
    }
    return { error: errorJson(409, 'draft_conflict', 'draft_conflict') };
  }
  if (changesOf(inserted) === 0) {
    return { error: errorJson(409, 'draft_limit_reached',
      'draft_limit_reached', { max_create_drafts: MAX_CREATE_DRAFTS }) };
  }
  const row = await loadDraft(actor, id);
  if (!row) return { error: internalError() };
  return { row, created: true };
}

async function createDraft(
  request: Request, env: Env, pathname: string,
): Promise<Response> {
  const actor = await actorFor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = countryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const kind = body.kind === undefined ? 'create' : body.kind;
  if (kind !== 'create' && kind !== 'edit') {
    return validationFailed(['kind_invalid']);
  }
  const listingId = typeof body.listing_id === 'string'
    ? cleanId(body.listing_id.trim()) : null;
  if (body.listing_id !== undefined && body.listing_id !== null && !listingId) {
    return validationFailed(['listing_id_invalid']);
  }
  if (kind === 'edit' && !listingId) {
    return validationFailed(['listing_id_required']);
  }
  const clientDraftId = validClientId(body.client_draft_id);
  if (clientDraftId === 'invalid') {
    return validationFailed(['client_draft_id_invalid']);
  }
  let baseListingUpdatedAt: number | null = null;
  if (kind === 'edit') {
    const listing = await actor.db.prepare(
      'SELECT id, country_code, updated_at FROM listings WHERE id = ? ' +
      'AND country_code = ? AND seller_id = ? AND deleted_at IS NULL',
    ).bind(listingId, actor.user.country_code, actor.user.id)
      .first<{ id: string; country_code: string; updated_at: number }>();
    if (!listing || listing.id !== listingId ||
        listing.country_code !== actor.user.country_code ||
        finiteNum(listing.updated_at) === null) return listingNotFound();
    baseListingUpdatedAt = listing.updated_at;
  }
  const result = await createDraftInternal(actor, {
    kind, listingId: kind === 'edit' ? listingId : null,
    clientDraftId, payload: body.payload ?? {},
    baseListingUpdatedAt,
  });
  if ('error' in result) return result.error;
  return jsonNoStore(draftView(result.row), result.created ? 201 : 200);
}

async function listDrafts(
  request: Request, env: Env, url: URL, pathname: string,
): Promise<Response> {
  const actor = await actorFor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  const country = actor.user.country_code;
  const { results } = await actor.db.prepare(
    `SELECT ${DRAFT_COLUMNS} FROM listing_drafts WHERE user_id = ? ` +
    "AND country_code = ? AND status IN ('active', 'publishing') " +
    'ORDER BY updated_at DESC, id DESC LIMIT 50',
  ).bind(actor.user.id, country).all<DraftRow>();
  const now = Date.now();
  const drafts = safeRows<DraftRow>(
    filterCountryRows(safeRows(results), country))
    .filter((row) => draftRowSane(row) && row.country_code === country &&
      row.user_id === actor.user.id && !draftExpired(row, now))
    .map((row) => draftView(row) as unknown)
    .filter((view): view is Record<string, unknown> => isPlainObj(view));
  return jsonNoStore({
    drafts, max_create_drafts: MAX_CREATE_DRAFTS,
    expiry_days: DRAFT_EXPIRY_DAYS, country_code: country,
  });
}

async function getDraft(
  request: Request, env: Env, url: URL, draftId: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', `/api/users/me/listing-drafts/${draftId}`);
  if (!isActor(actor)) return actor.error;
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  const row = await loadDraft(actor, draftId);
  if (!row) return draftNotFound();
  if (draftExpired(row)) {
    return errorJson(410, 'draft_expired', 'draft_expired');
  }
  return jsonNoStore(draftView(row));
}

async function autosaveDraft(
  request: Request, env: Env, draftId: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', `/api/users/me/listing-drafts/${draftId}`);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = countryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  if (body.force !== undefined && typeof body.force !== 'boolean') {
    return validationFailed(['force_invalid']);
  }
  let baseVersion: number | null = null;
  if (body.base_version !== undefined && body.base_version !== null) {
    if (!Number.isInteger(body.base_version) ||
        (body.base_version as number) < 0 ||
        (body.base_version as number) > 1_000_000_000) {
      return validationFailed(['base_version_invalid']);
    }
    baseVersion = body.base_version as number;
  }
  const row = await loadDraft(actor, draftId);
  if (!row) return draftNotFound();
  if (draftExpired(row)) return errorJson(410, 'draft_expired', 'draft_expired');
  if (row.status !== 'active') {
    return errorJson(409, 'draft_not_editable', 'draft_not_editable',
      { draft: draftView(row) });
  }
  if (baseVersion !== null && body.force !== true &&
      baseVersion !== row.version) {
    return errorJson(409, 'draft_version_conflict', 'draft_version_conflict',
      { draft: draftView(row) });
  }
  const clean = sanitizeDraftPayload(body.payload ?? {});
  if (!resultSane(clean as unknown)) return internalError();
  if (!clean.ok) return validationFailed(clean.errors);
  if (!jsonBounded(clean.value, 262144)) return internalError();
  let existingPayload: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(row.payload_json);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      existingPayload = parsed as Record<string, unknown>;
    }
  } catch { existingPayload = {}; }
  const now = Date.now();
  const updated = await actor.db.prepare(
    'UPDATE listing_drafts SET payload_json = ?, version = version + 1, ' +
    'updated_at = ?, expires_at = ? WHERE id = ? AND country_code = ? ' +
    "AND user_id = ? AND status = 'active' AND version = ?",
  ).bind(
    JSON.stringify({ ...existingPayload, ...clean.value }), now,
    now + DRAFT_EXPIRY_DAYS * DAY_MS, draftId, actor.user.country_code,
    actor.user.id, row.version,
  ).run();
  if (changesOf(updated) === 0) {
    const fresh = await loadDraft(actor, draftId);
    return errorJson(409, 'draft_version_conflict', 'draft_version_conflict',
      fresh ? { draft: draftView(fresh) } : {});
  }
  const fresh = await loadDraft(actor, draftId);
  if (!fresh) return internalError();
  return jsonNoStore(draftView(fresh));
}

async function discardDraft(
  request: Request, env: Env, url: URL, draftId: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'personal', `/api/users/me/listing-drafts/${draftId}`);
  if (!isActor(actor)) return actor.error;
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  const row = await loadDraft(actor, draftId);
  if (!row) return draftNotFound();
  if (draftExpired(row)) return errorJson(410, 'draft_expired', 'draft_expired');
  if (row.status === 'publishing') {
    return errorJson(409, 'draft_publishing', 'draft_publishing');
  }
  const deleted = await actor.db.prepare(
    'DELETE FROM listing_drafts WHERE id = ? AND country_code = ? ' +
    'AND user_id = ? AND status = ? AND version = ?',
  ).bind(draftId, actor.user.country_code, actor.user.id, row.status,
    row.version).run();
  if (changesOf(deleted) === 0) {
    return errorJson(409, 'draft_conflict', 'draft_conflict');
  }
  return jsonNoStore({ ok: true });
}

async function sellFromCar(
  request: Request, env: Env, carId: string,
): Promise<Response> {
  const actor = await actorFor(
    request, env, 'publish', `/api/users/me/cars/${carId}/sell-draft`);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = countryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const car = await loadCar(actor, carId);
  if (!car) return carNotFound();
  const payload: unknown = sellDraftPayload(
    car, await loadRecords(actor, carId));
  if (!isPlainObj(payload) || !jsonBounded(payload, 262144)) {
    return internalError();
  }
  // Deterministic client id: a double-tap returns the same draft
  // instead of burning the 5-draft cap with duplicates.
  const result = await createDraftInternal(actor, {
    kind: 'create', listingId: null,
    clientDraftId: `car-sell-${car.id}`,
    payload, baseListingUpdatedAt: null,
  });
  if ('error' in result) return result.error;
  return jsonNoStore({ draft: draftView(result.row), payload },
    result.created ? 201 : 200);
}

async function failPublish(
  actor: Actor, draftId: string, message: string,
): Promise<void> {
  await actor.db.prepare(
    "UPDATE listing_drafts SET status = 'active', " +
    'last_publish_error = ?, publishing_started_at = NULL, updated_at = ? ' +
    'WHERE id = ? AND country_code = ? AND user_id = ? ' +
    "AND status = 'publishing'",
  ).bind(message.slice(0, 500), Date.now(), draftId,
    actor.user.country_code, actor.user.id).run();
}

interface ListingRowFull extends ListingDbRow { seller_id: string }
const LISTING_COLUMNS_FULL =
  'l.id, l.country_code, l.seller_id, l.category_id, l.city_id, ' +
  'l.region_id, l.district_id, l.slug, ' +
  'l.title, l.description, l.price_minor, l.currency_code, l.price_type, ' +
  'l.condition, l.status, l.attrs_json, l.lat, l.lng, l.view_count, ' +
  'l.favorite_count, l.comment_count, l.click_count, l.contact_hidden, ' +
  'l.show_phone, l.sort_at, l.published_at, l.renewed_at, l.expires_at, ' +
  'l.created_at, l.updated_at, l.deleted_at, l.version, ' +
  '(u.phone_e164 IS NOT NULL) AS seller_has_phone';

function listingRowSane(row: unknown): row is ListingRowFull {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.seller_id) !== null &&
    cleanId(r.category_id) !== null && cleanId(r.city_id) !== null &&
    (r.slug === null || r.slug === undefined ||
      cleanId(r.slug) !== null) &&
    boundedStr(r.title, 500) && boundedStr(r.description, 10000) &&
    (r.price_minor === null || r.price_minor === undefined ||
      (finiteNum(r.price_minor) !== null &&
        (r.price_minor as number) >= 0)) &&
    typeof r.currency_code === 'string' && CURRENCY_RE.test(r.currency_code) &&
    boundedStr(r.price_type, 32) && optBoundedStr(r.condition, 32) &&
    boundedStr(r.status, 32) && optBoundedStr(r.attrs_json, 262144) &&
    (r.lat === null || r.lat === undefined ||
      (finiteNum(r.lat) !== null && Math.abs(r.lat as number) <= 90)) &&
    (r.lng === null || r.lng === undefined ||
      (finiteNum(r.lng) !== null && Math.abs(r.lng as number) <= 180)) &&
    flag01(r.contact_hidden) && flag01(r.show_phone) &&
    flag01(r.seller_has_phone) &&
    [r.view_count, r.favorite_count, r.comment_count, r.click_count]
      .every((v) => v === null || v === undefined || safeCount(v) === v) &&
    [r.sort_at, r.published_at, r.renewed_at, r.expires_at, r.created_at,
      r.updated_at, r.deleted_at].every(optFinite) &&
    intAtLeast(r.version, 0);
}
async function loadListingCountry(
  actor: Actor, listingId: string,
): Promise<ListingRowFull | null> {
  const row = await actor.db.prepare(
    `SELECT ${LISTING_COLUMNS_FULL} FROM listings l ` +
    'JOIN users u ON u.id = l.seller_id ' +
    'WHERE l.id = ? AND l.country_code = ? AND l.deleted_at IS NULL',
  ).bind(listingId, actor.user.country_code).first<ListingRowFull>();
  return row && listingRowSane(row) && row.id === listingId &&
    row.country_code === actor.user.country_code ? row : null;
}

async function publishDraft(
  request: Request, env: Env, draftId: string,
): Promise<Response> {
  const actor = await actorFor(request, env, 'publish',
    `/api/users/me/listing-drafts/${draftId}/publish`);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = countryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  if (body.force !== undefined && typeof body.force !== 'boolean') {
    return validationFailed(['force_invalid']);
  }
  const publishKey = validClientId(body.idempotency_key);
  if (publishKey === 'invalid') {
    return validationFailed(['idempotency_key_invalid']);
  }
  for (const field of ['imei', 'vin']) {
    if (body[field] !== undefined && body[field] !== null &&
        (typeof body[field] !== 'string' ||
         (body[field] as string).length > 32 ||
         INVISIBLE_RE.test(body[field] as string))) {
      return validationFailed([`${field}_invalid`]);
    }
  }
  if (body.defects_declaration !== undefined &&
      body.defects_declaration !== null &&
      (typeof body.defects_declaration !== 'object' ||
       Array.isArray(body.defects_declaration))) {
    return validationFailed(['defects_declaration_invalid']);
  }
  const country = actor.user.country_code;
  let row = await loadDraft(actor, draftId);
  if (!row) return draftNotFound();
  const now = Date.now();
  if (row.status === 'published') {
    if (publishKey && row.publish_key === publishKey) {
      return jsonNoStore({ ok: true, already_published: true,
        listing_id: row.published_listing_id });
    }
    return errorJson(409, 'draft_already_published',
      'draft_already_published', { draft: draftView(row) });
  }
  if (row.status === 'publishing') {
    const leaseEnd = (row.publishing_started_at ?? 0) + DRAFT_PUBLISH_LEASE_MS;
    if (now < leaseEnd) {
      return errorJson(409, 'draft_publishing', 'draft_publishing',
        { draft: draftView(row) });
    }
    // Crashed publish past its lease: recover to active, then re-claim.
    await actor.db.prepare(
      "UPDATE listing_drafts SET status = 'active', " +
      'publishing_started_at = NULL, ' +
      "last_publish_error = 'publish_recovered', updated_at = ? " +
      'WHERE id = ? AND country_code = ? AND user_id = ? ' +
      "AND status = 'publishing' AND publishing_started_at = ?",
    ).bind(now, draftId, country, actor.user.id,
      row.publishing_started_at).run();
    row = await loadDraft(actor, draftId);
    if (!row || row.status !== 'active') {
      return errorJson(409, 'draft_publishing', 'draft_publishing');
    }
  }
  if (draftExpired(row, now)) {
    return errorJson(410, 'draft_expired', 'draft_expired');
  }
  const claimed = await actor.db.prepare(
    "UPDATE listing_drafts SET status = 'publishing', publish_key = ?, " +
    'publishing_started_at = ?, expires_at = MAX(expires_at, ?), ' +
    'updated_at = ? WHERE id = ? AND country_code = ? AND user_id = ? ' +
    "AND status = 'active'",
  ).bind(publishKey, now, now + DRAFT_PUBLISH_LEASE_MS, now, draftId,
    country, actor.user.id).run();
  if (changesOf(claimed) === 0) {
    return errorJson(409, 'draft_publishing', 'draft_publishing');
  }
  const fail = async (response: Response, message: string): Promise<Response> => {
    await failPublish(actor, draftId, message);
    return response;
  };

  let payload: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(row.payload_json);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      payload = parsed as Record<string, unknown>;
    }
  } catch { payload = {}; }
  if (row.kind === 'create') {
    payload = Object.fromEntries(
      Object.entries(payload).filter(([, v]) => v !== null));
  }
  delete payload.step;
  delete payload.ai_state;
  delete payload.region;

  // Resolve category slug (legacy) or id (workers) inside the country.
  // Wrong-type / unbounded payload ids fail closed, never bound/ignored.
  const badPayload = (field: string): Promise<Response> =>
    fail(errorJson(422, 'draft_publish_invalid', 'draft_publish_invalid',
      { errors: [field] }), field);
  for (const field of ['category_id', 'city_id', 'location_id',
      'subcategory', 'category', 'currency_code', 'currency']) {
    const raw = payload[field];
    if (raw !== undefined && raw !== null && raw !== '' &&
        (typeof raw !== 'string' || cleanId(raw.trim()) === null)) {
      return badPayload(`${field}_invalid`);
    }
  }
  let categoryId = typeof payload.category_id === 'string' &&
      payload.category_id.trim() !== ''
    ? payload.category_id.trim() : null;
  const categorySlug = typeof payload.subcategory === 'string' &&
      payload.subcategory.trim() !== ''
    ? payload.subcategory.trim()
    : typeof payload.category === 'string' &&
        payload.category.trim() !== ''
      ? payload.category.trim() : null;
  if (!categoryId && categorySlug) {
    const category = await actor.db.prepare(
      'SELECT id FROM categories WHERE slug = ? AND country_code = ? ' +
      'AND is_active = 1',
    ).bind(categorySlug, country).first<{ id: string }>();
    if (!category || cleanId(category.id) === null) {
      return fail(errorJson(422, 'category_not_in_country',
        'category_not_in_country', { country }), 'category_not_in_country');
    }
    categoryId = category.id;
  }
  const cityId = typeof payload.city_id === 'string' &&
      payload.city_id.trim() !== '' ? payload.city_id.trim()
    : typeof payload.location_id === 'string' &&
        payload.location_id.trim() !== ''
      ? payload.location_id.trim() : null;

  const countryRow = await actor.db.prepare(
    'SELECT currency_code FROM countries WHERE code = ? AND is_active = 1',
  ).bind(country).first<{ currency_code: string }>();
  if (!countryRow || typeof countryRow.currency_code !== 'string' ||
      !CURRENCY_RE.test(countryRow.currency_code)) {
    return fail(errorJson(503, 'db_not_configured', 'db_not_configured'),
      'db_not_configured');
  }
  const payloadCurrency = typeof payload.currency_code === 'string'
    ? payload.currency_code
    : typeof payload.currency === 'string' ? payload.currency : null;
  if (payloadCurrency &&
      payloadCurrency.toUpperCase() !== countryRow.currency_code) {
    return fail(errorJson(422, 'currency_mismatch', 'currency_mismatch',
      { currency_code: countryRow.currency_code }), 'currency_mismatch');
  }

  for (const field of ['custom_fields', 'attrs']) {
    const raw = payload[field];
    if (raw !== undefined && raw !== null && !isPlainObj(raw)) {
      return badPayload(`${field}_invalid`);
    }
  }
  const attrs: Record<string, unknown> = {
    ...(payload.custom_fields as Record<string, unknown> | undefined),
    ...(payload.attrs as Record<string, unknown> | undefined),
  };
  // An edit draft "touches attrs" only when it actually carries
  // custom_fields/attrs keys (a title/photo-only draft keeps the
  // direct-edit exemption); when it does, the merged attrs must
  // pass the same taxonomy gate as direct edit (below, isEdit).
  const touchesAttrs = [payload.custom_fields, payload.attrs].some(
    (v) => isPlainObj(v) && Object.keys(v).length > 0);
  for (const key of ['images', 'videos', 'post_type', 'listing_mode',
    'barter', 'rental_terms', 'short_video', 'min_offer_amount',
    'min_offer_visibility', 'listing_format', 'video_captions',
    'captions_url']) {
    if (payload[key] !== undefined && payload[key] !== null) {
      attrs[key] = payload[key];
    }
  }
  const defects = body.defects_declaration ?? payload.defects_declaration;
  if (defects !== undefined && defects !== null) {
    if (!isPlainObj(defects)) {
      return badPayload('defects_declaration_invalid');
    }
    attrs.defects_declaration = defects;
  }
  if (!jsonBounded(attrs, 262144)) return badPayload('attrs_invalid');
  // Publish-time identifiers: masked + hash records (0037), never
  // the full IMEI/VIN; last-4 attrs kept for legacy readers. A
  // supplied-but-invalid identifier fails the publish (422 law),
  // it is never silently dropped to last-4.
  const publishIdentifiers = await extractIdentifiersForPublish(
    body, attrs);
  if (publishIdentifiers.error) {
    return fail(publishIdentifiers.error, 'identifier_invalid');
  }
  Object.assign(attrs, publishIdentifiers.attrs);
  const captionsGate = applyCaptionsToAttrs(body, attrs);
  if (captionsGate.error) return badPayload(captionsGate.error);
  if (typeof body.imei === 'string' && body.imei) {
    attrs.imei_last4 = body.imei.slice(-4);
  }
  if (typeof body.vin === 'string' && body.vin) {
    attrs.vin_last4 = body.vin.slice(-4);
  }
  delete attrs.imei;

  for (const field of ['price_minor', 'price']) {
    const raw = payload[field];
    if (raw !== undefined && raw !== null &&
        (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 ||
         raw > 1e13)) {
      return badPayload(`${field}_invalid`);
    }
  }
  const priceMinor = typeof payload.price_minor === 'number'
    ? payload.price_minor
    : typeof payload.price === 'number'
      ? majorToMinor(payload.price, countryRow.currency_code) : null;
  // Only fields the draft actually carries: an edit draft that only
  // changed the title must not re-validate (or clear) price/contact.
  const input: Record<string, unknown> = { attrs };
  if (payload.title !== undefined) input.title = payload.title;
  if (payload.description !== undefined) input.description = payload.description;
  if (categoryId) input.category_id = categoryId;
  if (cityId) input.city_id = cityId;
  if (typeof payload.district_id === 'string' && payload.district_id) {
    input.district_id = payload.district_id;
  }
  if (typeof payload.price_type === 'string') {
    input.price_type = payload.price_type;
  }
  if (priceMinor !== null || payload.price === null ||
      payload.price_minor === null) {
    input.price_minor = priceMinor;
  }
  for (const field of ['condition', 'lat', 'lng', 'contact_hidden',
    'show_phone']) {
    if (payload[field] !== undefined) input[field] = payload[field];
  }
  const isEdit = row.kind === 'edit';
  const validated: unknown = validateListingInput(input,
    { partial: isEdit });
  if (!resultSane(validated)) {
    return fail(internalError(), 'validator_malformed');
  }
  const { ok, errors } = validated;
  const value = validated.value as typeof validated.value & {
    category_id?: string; city_id?: string; title?: string;
    description?: string; price_minor?: number | null;
    price_type?: string; condition?: string | null;
    lat?: number | null; lng?: number | null;
    contact_hidden?: number; show_phone?: number;
  };
  if (!ok) {
    return fail(errorJson(422, 'draft_publish_invalid',
      'draft_publish_invalid', { errors }), errors.join(','));
  }
  const valueSane =
    (isEdit
      ? (value.category_id === undefined ||
          cleanId(value.category_id) !== null) &&
        (value.city_id === undefined || cleanId(value.city_id) !== null) &&
        (value.title === undefined || boundedStr(value.title, 500))
      : cleanId(value.category_id) !== null &&
        cleanId(value.city_id) !== null &&
        boundedStr(value.title, 500) && value.title.length > 0) &&
    optBoundedStr(value.description, 10000) &&
    (value.price_minor === undefined || value.price_minor === null ||
      (finiteNum(value.price_minor) !== null && value.price_minor >= 0)) &&
    optBoundedStr(value.price_type, 32) &&
    optBoundedStr(value.condition, 32) &&
    (value.lat === undefined || value.lat === null ||
      (finiteNum(value.lat) !== null && Math.abs(value.lat) <= 90)) &&
    (value.lng === undefined || value.lng === null ||
      (finiteNum(value.lng) !== null && Math.abs(value.lng) <= 180)) &&
    flag01(value.contact_hidden) && flag01(value.show_phone);
  if (!valueSane) {
    return fail(errorJson(422, 'draft_publish_invalid',
      'draft_publish_invalid', { errors: ['value_invalid'] }),
      'value_invalid');
  }
  // S04: auction terms parse once here; the auction row lands in the
  // same batch as the listing insert/update below. Malformed terms
  // fail the publish instead of silently downgrading to fixed price.
  const auctionParsed = parseAuctionTerms(
    { ...payload, auction: body.auction ?? payload.auction },
    attrs, now, priceMinor, countryRow.currency_code);
  if (auctionParsed && 'error' in auctionParsed) {
    return fail(errorJson(422, 'auction_terms_invalid',
      'auction_terms_invalid'), 'auction_terms_invalid');
  }
  const auctionTerms = auctionParsed?.terms ?? null;
  if (auctionTerms) {
    attrs.is_auction = true;
    attrs.listing_format = 'auction';
  }
  // Taxonomy must belong to this country (composite FK also enforces).
  if (value.category_id) {
    const category = await actor.db.prepare(
      'SELECT id FROM categories WHERE id = ? AND country_code = ? ' +
      'AND is_active = 1',
    ).bind(value.category_id, country).first<{ id: string }>();
    if (!category || category.id !== value.category_id) {
      return fail(errorJson(422, 'category_not_in_country',
        'category_not_in_country', { country }), 'category_not_in_country');
    }
  }
  // City = adm2 in the real seed ('city' level is EG villages only);
  // region is derived from the city parent, district (adm3/village)
  // must chain under the city. Same rules as listings-routes.
  let regionId: string | null = null;
  const effectiveCityId = value.city_id ?? null;
  if (effectiveCityId) {
    const city = await actor.db.prepare(
      'SELECT c.id, c.parent_id, p.level AS parent_level FROM locations c ' +
      'LEFT JOIN locations p ON p.id = c.parent_id ' +
      'AND p.country_code = c.country_code ' +
      "WHERE c.id = ? AND c.country_code = ? AND c.is_active = 1 AND c.level = 'adm2'",
    ).bind(effectiveCityId, country)
      .first<{ id: string; parent_id: string | null; parent_level: string | null }>();
    if (!city || city.id !== effectiveCityId) {
      return fail(errorJson(422, 'city_not_in_country',
        'city_not_in_country', { country }), 'city_not_in_country');
    }
    regionId = city.parent_level === 'adm1' ? city.parent_id : null;
    if (value.district_id) {
      const district = await actor.db.prepare(
        'SELECT d.id FROM locations d ' +
        'LEFT JOIN locations dp ON dp.id = d.parent_id ' +
        'AND dp.country_code = d.country_code ' +
        'WHERE d.id = ? AND d.country_code = ? AND d.is_active = 1 ' +
        "AND d.level IN ('adm3', 'city') " +
        'AND (d.parent_id = ? OR dp.parent_id = ?)',
      ).bind(value.district_id, country, effectiveCityId, effectiveCityId).first();
      if (!district) {
        return fail(errorJson(422, 'district_not_in_city',
          'district_not_in_city', { country }), 'district_not_in_city');
      }
    }
  }

  // S32b giveaway gate (U-083), create drafts only — same shared
  // rules as direct create. A giveaway publish is forced to the
  // intentional labelled zero; the 0067 columns land after insert.
  let publishGiveaway: Awaited<
    ReturnType<typeof giveawayCreateGate>> | null = null;
  if (!isEdit) {
    publishGiveaway = await giveawayCreateGate(actor.db, {
      country, sellerId: actor.user.id,
      categoryId: value.category_id!,
      title: value.title!, description: value.description ?? '',
      container: {
        ...payload,
        auction: body.auction ?? payload.auction,
        listing_mode: payload.listing_mode ?? attrs.listing_mode,
        listing_format: payload.listing_format ?? attrs.listing_format,
      },
      priceMinor: value.price_minor ?? null,
      priceType: auctionTerms ? 'auction'
        : (value.price_type ?? 'fixed'),
    });
    if ('error' in publishGiveaway) {
      return fail(publishGiveaway.error, 'giveaway_gate');
    }
    if (publishGiveaway.giveaway) {
      value.price_minor = 0;
      value.price_type = 'free';
      attrs.price_mode = 'free';
    }
  }

  // S17: same attrs contract + platform-media-only law as direct
  // create/edit, checked before any row is written. Edit drafts
  // that touch neither category nor attrs keep the direct-edit
  // exemption for attrs; media refs actually carried are always
  // validated (external hotlinks never publish).
  const mediaRefs = collectListingMediaRefs(attrs,
    { images: payload.images, videos: payload.videos });
  if (mediaRefs.length > 0) {
    const mediaError = await validateListingMediaRefs(env, actor.db, {
      country, sellerId: actor.user.id, refs: mediaRefs });
    if (mediaError) return fail(mediaError, 'external_media_url');
  }
  // Create drafts validate here; edit drafts validate the MERGED
  // attrs in the isEdit branch (the existing row is not loaded
  // yet, and validating the partial payload alone would both
  // false-fail required fields the listing already carries and --
  // the old bug -- skip canonicalize/prune entirely when the
  // draft changed brand/model without naming a category).
  if (!isEdit) {
    const attrsError = await validateCategoryAttrs(
      actor.db, country,
      (value.category_id ?? categoryId)!, attrs);
    if (attrsError) return fail(attrsError, 'attrs_invalid');
  }

  let listingId: string;
  let publishStatus = 'pending_review';
  let publishTitle = '';
  let publishDescription = '';
  let publishFlagsJson: string | null = null;
  let publishPriorFlagsJson: string | null = null;
  let publishRiskFields: { score: number | null;
    level: string | null; reasonsJson: string | null;
    contentChecked?: boolean | undefined } =
    { score: null, level: null, reasonsJson: null };
  let publishRiskSignalsJson: string | null = null;
  if (isEdit) {
    const existing = await loadListingCountry(actor, row.listing_id!);
    if (!existing || existing.seller_id !== actor.user.id) {
      return fail(listingNotFound(), 'listing_not_found');
    }
    if (!isEditableStatus(existing.status)) {
      return fail(errorJson(409, 'listing_not_editable',
        'listing_not_editable', { status: existing.status }),
        'listing_not_editable');
    }
    if (row.base_listing_updated_at && body.force !== true &&
        existing.updated_at > row.base_listing_updated_at) {
      return fail(errorJson(409, 'listing_changed_since_draft',
        'listing_changed_since_draft'), 'listing_changed_since_draft');
    }
    // S32b: a stored giveaway keeps its intentional zero on edit.
    const giveawayLock = await giveawayEditGuard(
      actor.db, country, existing.id,
      value.price_minor !== undefined
        ? value.price_minor : existing.price_minor,
      auctionTerms ? 'auction'
        : (value.price_type ?? existing.price_type));
    if (giveawayLock) return fail(giveawayLock, 'giveaway_price_locked');
    const title = value.title ?? existing.title;
    const description = value.description ?? existing.description;
    const nextCategory = value.category_id ?? existing.category_id;
    const nextCity = value.city_id ?? existing.city_id;
    const nextDistrict = value.district_id !== undefined
      ? value.district_id
      : nextCity !== existing.city_id
        ? null
        : (existing.district_id ?? null);
    const nextRegion = value.city_id ? regionId : (existing.region_id ?? null);
    const changed: string[] = [];
    if (title !== existing.title) changed.push('title');
    if (description !== existing.description) changed.push('description');
    if (nextCategory !== existing.category_id) changed.push('category_id');
    if (nextCity !== existing.city_id) changed.push('city_id');
    if (nextDistrict !== (existing.district_id ?? null)) changed.push('district_id');
    let existingAttrs: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(existing.attrs_json);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        existingAttrs = parsed as Record<string, unknown>;
      }
    } catch { existingAttrs = {}; }
    const mergedAttrs: Record<string, unknown> =
      { ...existingAttrs, ...attrs };
    // Taxonomy single-source law, same as direct edit: an edit
    // draft that touches attrs or category canonicalizes/prunes/
    // validates the merged set against the effective category, so
    // a brand/model change without a category field can no longer
    // store raw labels the search filters cannot match. A draft
    // touching neither keeps the legacy exemption.
    if (touchesAttrs || value.category_id) {
      const attrsError = await validateCategoryAttrs(
        actor.db, country, nextCategory, mergedAttrs);
      if (attrsError) return fail(attrsError, 'attrs_invalid');
    }
    // S30: draft-publish is publication -- same regulated gate,
    // on the effective (next) category + merged attrs.
    if (statusAfterEdit(existing.status, changed) !== 'draft') {
      const gateError = await regulatedGateError(
        env, actor.db, country, nextCategory, mergedAttrs);
      if (gateError) {
        return fail(gateError, 'regulated_category_blocked');
      }
    }
    const titleNorm: unknown = normalizeArabic(title);
    const descNorm: unknown = normalizeArabic(description);
    // Percentile snapshot + duplicate signal follow the edit, same
    // laws as listings edit (1857 gap: draft-publish read null).
    const editPercentileJson = await pricePercentileJsonForPublish(
      actor.db, {
        country, categoryId: nextCategory, cityId: nextCity,
        priceMinor: value.price_minor !== undefined
          ? value.price_minor : existing.price_minor,
        priceType: value.price_type ?? existing.price_type,
        currencyCode: existing.currency_code,
        excludeId: existing.id, now,
      });
    const editRecords = {
      ...(await storedIdentifiersForPublish(
        actor.db, existing.id, country)),
      ...(publishIdentifiers.records ?? {}),
    };
    const editDuplicateSignal =
      await duplicateIdentifierSignalForPublish(
        actor.db, editRecords, {
          country, sellerId: actor.user.id,
          excludeId: existing.id,
          subjectCreatedAt: existing.created_at,
        });
    const editRiskSignalsJson = await riskSignalsJsonForPublish(
      actor.db, {
        country, sellerId: actor.user.id, excludeId: existing.id,
        title, description,
        priceMinor: value.price_minor !== undefined
          ? value.price_minor : existing.price_minor,
        percentileJson: editPercentileJson,
        // 1942 signature: without these the new-account and
        // defect-disclosure signals stayed unobserved on the
        // draft-publish path (and no score could derive).
        categoryId: nextCategory,
        attrs: mergedAttrs,
        // Draft-publish photo observation (watch-0042):
        // payload.images ride the same draft gate as create
        // (#571) / risk-preview; absent -> [] -> attached
        // media fallback inside the gate (edit law), so a
        // title-only edit draft never fabricates all-false.
        draftImages: payload.images ?? [],
        draftMediaBase: publicBaseUrl(
          env as unknown as Record<string, unknown>),
      });
    const editRiskFields = riskStorageFieldsForPublish(
      editRiskSignalsJson, editDuplicateSignal, now);
    publishRiskFields = editRiskFields;
    publishRiskSignalsJson = editRiskSignalsJson;
    const priorFlagsJson =
      await moderationFlagsForListing(actor.db, existing.id);
    const editDecision = riskHoldDecision({
      existingStatus: existing.status,
      nextStatus: statusAfterEdit(existing.status, changed),
      existingFlagsJson: priorFlagsJson,
      riskFields: editRiskFields,
    });
    if (!boundedStr(titleNorm, 10000) || !boundedStr(descNorm, 10000)) {
      return fail(internalError(), 'normalize_malformed');
    }
    const updated = await actor.db.prepare(
      'UPDATE listings SET title = ?, description = ?, title_norm = ?, ' +
      'desc_norm = ?, category_id = ?, city_id = ?, region_id = ?, ' +
      'district_id = ?, price_minor = ?, ' +
      'price_updated_at = CASE WHEN price_minor IS NOT ? ' +
      'THEN ? ELSE price_updated_at END, ' +
      'price_type = ?, condition = ?, attrs_json = ?, lat = ?, lng = ?, ' +
      'contact_hidden = ?, show_phone = ?, ' +
      'price_percentile_json = ?, ' +
      'duplicate_identifier_other_seller = ?, ' +
      'risk_signals_json = ?, ' +
      'risk_score = ?, risk_level = ?, ' +
      'risk_reasons_json = ?, risk_computed_at = ?, ' +
      'moderation_flags_json = ?, ' +
      (publishIdentifiers.records &&
        Object.keys(publishIdentifiers.records).length
        ? 'identifiers_json = ?, ' : '') +
      'status = ?, ' +
      'version = version + 1, updated_at = ? WHERE id = ? ' +
      'AND country_code = ? AND seller_id = ? AND version = ? ' +
      'AND deleted_at IS NULL',
    ).bind(
      title, description, titleNorm, descNorm, nextCategory, nextCity,
      nextRegion, nextDistrict,
      value.price_minor !== undefined ? value.price_minor : existing.price_minor,
      value.price_minor !== undefined ? value.price_minor : existing.price_minor,
      now,
      auctionTerms ? 'auction'
        : (value.price_type ?? existing.price_type),
      value.condition !== undefined ? value.condition : existing.condition,
      JSON.stringify(mergedAttrs),
      value.lat !== undefined ? value.lat : existing.lat,
      value.lng !== undefined ? value.lng : existing.lng,
      value.contact_hidden ?? existing.contact_hidden,
      value.show_phone ?? existing.show_phone,
      editPercentileJson, editDuplicateSignal, editRiskSignalsJson,
      editRiskFields.score, editRiskFields.level,
      editRiskFields.reasonsJson, editRiskFields.computedAt,
      editDecision.flagsJson,
      ...(publishIdentifiers.records &&
        Object.keys(publishIdentifiers.records).length
        ? [JSON.stringify({
            ...(await storedIdentifiersForPublish(
              actor.db, existing.id, country)),
            ...publishIdentifiers.records,
          })] : []),
      editDecision.status, now, existing.id, country,
      actor.user.id, existing.version,
    ).run();
    if (changesOf(updated) === 0) {
      return fail(errorJson(409, 'version_conflict', 'version_conflict'),
        'version_conflict');
    }
    if (auctionTerms) {
      const existingAuction = await actor.db.prepare(
        'SELECT id, bid_count, status FROM auctions ' +
        'WHERE listing_id = ? AND country_code = ?',
      ).bind(existing.id, country).first<{
        id: string; bid_count: number; status: string }>();
      if (!existingAuction) {
        await auctionInsertStatement(actor.db, {
          listingId: existing.id, country, sellerId: actor.user.id,
          currencyCode: existing.currency_code, terms: auctionTerms, now,
        }).run();
      } else if (existingAuction.bid_count === 0
          && ['live', 'scheduled'].includes(existingAuction.status)) {
        await actor.db.prepare(
          'UPDATE auctions SET start_price_minor = ?, ' +
          'min_increment_minor = ?, buy_now_price_minor = ?, ' +
          'reserve_price_minor = ?, starts_at = ?, ends_at = ?, ' +
          'updated_at = ? WHERE id = ? AND country_code = ? ' +
          'AND bid_count = 0',
        ).bind(auctionTerms.start_price_minor,
          auctionTerms.min_increment_minor,
          auctionTerms.buy_now_price_minor,
          auctionTerms.reserve_price_minor, auctionTerms.starts_at,
          auctionTerms.ends_at, now, existingAuction.id, country).run();
      }
    }
    // 0043 replace from payload.images (absent keeps set).
    await storeListingUrlHashesForPublish(
      actor.db, country, existing.id, payload.images, now);
    publishStatus = editDecision.status;
    publishTitle = title;
    publishDescription = description;
    publishFlagsJson = editDecision.flagsJson;
    publishPriorFlagsJson = priorFlagsJson;
    listingId = existing.id;
  } else {
    const gateError = await regulatedGateError(
      env, actor.db, country, value.category_id!, attrs);
    if (gateError) {
      return fail(gateError, 'regulated_category_blocked');
    }
    listingId = crypto.randomUUID();
    const tokens: unknown = tokenize(value.title!);
    const titleNorm: unknown = normalizeArabic(value.title!);
    const descNorm: unknown = normalizeArabic(value.description ?? '');
    if (!Array.isArray(tokens) ||
        !tokens.every((t) => boundedStr(t, 128)) ||
        !boundedStr(titleNorm, 10000) || !boundedStr(descNorm, 10000)) {
      return fail(internalError(), 'normalize_malformed');
    }
    const createPercentileJson = await pricePercentileJsonForPublish(
      actor.db, {
        country, categoryId: value.category_id!,
        cityId: value.city_id!,
        priceMinor: value.price_minor ?? null,
        priceType: value.price_type ?? 'fixed',
        currencyCode: countryRow.currency_code,
        excludeId: null, now,
      });
    const createDuplicateSignal =
      await duplicateIdentifierSignalForPublish(
        actor.db, publishIdentifiers.records, {
          country, sellerId: actor.user.id, excludeId: null,
          subjectCreatedAt: null,
        });
    const createRiskSignalsJson = await riskSignalsJsonForPublish(
      actor.db, {
        country, sellerId: actor.user.id, excludeId: null,
        title: value.title!, description: value.description ?? '',
        priceMinor: value.price_minor ?? null,
        percentileJson: createPercentileJson,
        categoryId: value.category_id!, attrs,
        // Draft-publish create photo observation
        // (watch-0042, backend create law server.py 14000):
        // payload.images fingerprinted like #571 create,
        // absent -> [] -> all-false derives; external/gone
        // URLs stay unobserved, score null.
        draftImages: payload.images ?? [],
        draftMediaBase: publicBaseUrl(
          env as unknown as Record<string, unknown>),
      });
    const createRiskFields = riskStorageFieldsForPublish(
      createRiskSignalsJson, createDuplicateSignal, now);
    publishRiskFields = createRiskFields;
    publishRiskSignalsJson = createRiskSignalsJson;
    const createDecision = riskHoldDecision({
      existingStatus: 'pending_review',
      nextStatus: 'pending_review',
      existingFlagsJson: null, riskFields: createRiskFields,
    });
    const slugTokens = (tokens as string[]).slice(0, 8).join('-').slice(0, 60);
    const slug = (slugTokens ? `${slugTokens}-` : '') + listingId.slice(0, 8);
    const insertListingStmt = actor.db.prepare(
      'INSERT INTO listings (id, country_code, seller_id, category_id, ' +
      'city_id, region_id, district_id, slug, title, description, ' +
      'title_norm, desc_norm, ' +
      'price_minor, currency_code, price_type, condition, status, ' +
      'attrs_json, lat, lng, contact_hidden, show_phone, sort_at, ' +
      'created_at, updated_at, price_updated_at, identifiers_json, ' +
      'price_percentile_json, duplicate_identifier_other_seller, ' +
      'risk_signals_json, risk_score, risk_level, ' +
      'risk_reasons_json, risk_computed_at, ' +
      'moderation_flags_json) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ' +
      '?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      listingId, country, actor.user.id, value.category_id, value.city_id,
      regionId, value.district_id ?? null,
      slug, value.title, value.description ?? '',
      titleNorm, descNorm,
      value.price_minor ?? auctionTerms?.start_price_minor ?? null,
      countryRow.currency_code,
      auctionTerms ? 'auction' : (value.price_type ?? 'fixed'),
      value.condition ?? null, createDecision.status,
      JSON.stringify(attrs), value.lat ?? null, value.lng ?? null,
      value.contact_hidden ?? 0, value.show_phone ?? 1, now, now, now,
      now,
      publishIdentifiers.records &&
        Object.keys(publishIdentifiers.records).length
        ? JSON.stringify(publishIdentifiers.records) : null,
      createPercentileJson, createDuplicateSignal,
      createRiskSignalsJson,
      createRiskFields.score, createRiskFields.level,
      createRiskFields.reasonsJson, createRiskFields.computedAt,
      createDecision.flagsJson,
    );
    const insertedListing = auctionTerms
      ? (await actor.db.batch([insertListingStmt,
          auctionInsertStatement(actor.db, {
            listingId, country, sellerId: actor.user.id,
            currencyCode: countryRow.currency_code,
            terms: auctionTerms, now })]))[0]
      : await insertListingStmt.run();
    if (changesOf(insertedListing) === 0) {
      return fail(internalError(), 'listing_insert_failed');
    }
    // S32b: 0067 giveaway columns before the publish pipeline.
    if (publishGiveaway && 'giveaway' in publishGiveaway
        && publishGiveaway.giveaway) {
      await applyGiveawayColumns(actor.db, listingId, country,
        publishGiveaway.giveaway);
    }
    // 0043 store fill from payload.images, like direct
    // create body.images (#573).
    await storeListingUrlHashesForPublish(
      actor.db, country, listingId, payload.images, now);
    publishStatus = createDecision.status;
    publishTitle = value.title ?? '';
    publishDescription = value.description ?? '';
    publishFlagsJson = createDecision.flagsJson;
    publishPriorFlagsJson = null;
  }

  await actor.db.prepare(
    "UPDATE listing_drafts SET status = 'published', " +
    'published_listing_id = ?, last_publish_error = NULL, ' +
    'publishing_started_at = NULL, updated_at = ?, expires_at = ? ' +
    'WHERE id = ? AND country_code = ? AND user_id = ? ' +
    "AND status = 'publishing'",
  ).bind(listingId, now, now + DRAFT_TOMBSTONE_DAYS * DAY_MS, draftId,
    country, actor.user.id).run();
  // S08: publishing a create draft is a publish like direct
  // create -- crossing the velocity bands (>5/1h or >20/24h)
  // proactively evaluates the account for the HUMAN fraud
  // queue (never auto-ban/hide, fail-safe). Edit drafts create
  // no listing, so they do not move publish velocity.
  if (!isEdit) {
    await maybeEvaluateFraudAfterCreate(
      actor.db, country, actor.user.id, now);
  }
  // S17 unified pipeline: draft publish now runs the exact
  // moderation notice / AI / auto-approve / IndexNow / alert
  // dispatch sequence as direct create/edit.
  await linkListingMedia(env, actor.db, {
    listingId, country, sellerId: actor.user.id, refs: mediaRefs });
  await runPublishPipeline(env, actor.db, {
    id: listingId, country, sellerId: actor.user.id,
    title: publishTitle, description: publishDescription,
    status: publishStatus, riskLevel: publishRiskFields.level,
    flagsJson: publishFlagsJson,
    contentChecked: publishRiskFields.contentChecked,
    priorFlagsJson: publishPriorFlagsJson,
  });
  const listing = await loadListingCountry(actor, listingId);
  const publicView: unknown = listing ? publicListing(listing) : null;
  return jsonNoStore({
    ok: true, already_published: false, listing_id: listingId,
    listing: isPlainObj(publicView)
      ? { ...publicView,
          ...(auctionTerms ? {
            auction_state: await auctionStateForListing(
              actor.db, listingId, country, Date.now()),
            is_auction: true, listing_format: 'auction',
          } : {}),
          risk_summary: riskSummaryForPublish(
            publishRiskFields, publishRiskSignalsJson) }
      : null,
  });
}

// --- Car-document expiry reminder sweep -------------------------------
// Backend alert_dispatch.sweep_car_document_reminders ported to
// D1: registration/inspection/insurance expiries in
// user_cars.documents_json notify the owner at the 30-day and
// 7-day thresholds and once when expired within the 30-day grace
// window, once per (car, document, expiry, threshold) via the
// dedupe_key car_doc:{car}:{document}:{expiry}:{threshold} plus
// the document_reminders_sent_json stamp (0039). A renewed expiry
// date re-arms every threshold. A document first seen inside the
// 7-day window gets only the 7-day reminder. Country isolation:
// only while the car country is still the owner's account
// country; banned/suspended/deleted owners skipped. Backend
// pref_key=None (entering the expiry is the opt-in), so the
// workers category is transactional (cap-exempt). Pre-0039 D1
// has no stamp store: the sweep reports zeros and sends nothing
// rather than risking unstamped repeats.
const CAR_DOCUMENT_KEYS = ['registration', 'inspection', 'insurance'];
function carDocExpiryIso(entry: unknown): string | null {
  const raw = isPlainObj(entry) ? entry.expiry : entry;
  if (typeof raw !== 'string') return null;
  const iso = raw.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const parsed = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(parsed)) return null;
  // Reject overflow dates (2026-02-31) Date.parse would roll over.
  return new Date(parsed).toISOString().slice(0, 10) === iso
    ? iso : null;
}
export async function sweepCarDocumentReminders(
  env: Env, db: D1Database, now = Date.now(),
): Promise<{ cars: number; sent: number; duplicates: number;
  skipped: number }> {
  const counts = { cars: 0, sent: 0, duplicates: 0, skipped: 0 };
  const todayIso = new Date(now).toISOString().slice(0, 10);
  const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
  const lo = new Date(todayMs - 30 * DAY_MS).toISOString().slice(0, 10);
  const hi = new Date(todayMs + 30 * DAY_MS).toISOString().slice(0, 10);
  let rows: Array<Record<string, unknown>> = [];
  try {
    const found = await db.prepare(
      'SELECT c.id, c.country_code, c.user_id, c.brand, c.model, ' +
      'c.year, c.documents_json, c.document_reminders_sent_json ' +
      'FROM user_cars c JOIN users u ON u.id = c.user_id ' +
      'WHERE c.deleted_at IS NULL ' +
      'AND u.country_code = c.country_code ' +
      "AND u.status = 'active' AND u.deleted_at IS NULL " +
      'AND (' + CAR_DOCUMENT_KEYS.map((key) =>
        `json_extract(c.documents_json, '$.${key}.expiry') ` +
        'BETWEEN ? AND ?').join(' OR ') + ') ' +
      'ORDER BY c.id ASC LIMIT 1000',
    ).bind(lo, hi, lo, hi, lo, hi).all<Record<string, unknown>>();
    rows = safeRows(found?.results);
  } catch { return counts; }
  counts.cars = rows.length;
  const { notifyUser } = await import('./phase6-notifications.ts');
  for (const car of rows) {
    if (!isPlainObj(car) || cleanId(car.id) === null ||
        cleanId(car.user_id) === null ||
        typeof car.country_code !== 'string' ||
        !COUNTRY_RE.test(car.country_code)) {
      counts.skipped += 1;
      continue;
    }
    let documents: Record<string, unknown> = {};
    let sentRecord: Record<string, unknown> = {};
    try {
      const parsedDocs: unknown = JSON.parse(
        typeof car.documents_json === 'string'
          ? car.documents_json : '{}');
      if (isPlainObj(parsedDocs)) documents = parsedDocs;
      const parsedSent: unknown = JSON.parse(
        typeof car.document_reminders_sent_json === 'string'
          ? car.document_reminders_sent_json : '{}');
      if (isPlainObj(parsedSent)) sentRecord = parsedSent;
    } catch { /* corrupt JSON: no due reminder can be proven */ }
    const due: Array<{ key: string; expiry: string;
      threshold: string; daysLeft: number }> = [];
    for (const key of CAR_DOCUMENT_KEYS) {
      const expiry = carDocExpiryIso(documents[key]);
      if (!expiry) continue;
      const daysLeft = Math.round(
        (Date.parse(`${expiry}T00:00:00Z`) - todayMs) / DAY_MS);
      const threshold = daysLeft < 0
        ? (daysLeft >= -30 ? 'expired' : null)
        : daysLeft <= 7 ? '7' : daysLeft <= 30 ? '30' : null;
      if (!threshold) continue;
      const record = sentRecord[key];
      if (isPlainObj(record) && record.expiry === expiry &&
          Array.isArray(record.thresholds) &&
          record.thresholds.includes(threshold)) continue;
      due.push({ key, expiry, threshold, daysLeft });
    }
    if (!due.length) continue;
    const carName = [car.brand, car.model, car.year]
      .filter((v) => typeof v === 'string' || typeof v === 'number')
      .join(' ').trim().slice(0, 80);
    let changed = false;
    for (const item of due) {
      const template = item.threshold === 'expired'
        ? 'car_document_expired' : 'car_document_expiring';
      const result: unknown = await notifyUser(env, db, {
        userId: car.user_id as string,
        country: car.country_code,
        kind: 'car_document_expiry',
        category: 'transactional',
        titleKey: `notifications.${template}.title`,
        bodyKey: `notifications.${template}.body`,
        params: {
          car: carName, document: item.key,
          days: Math.max(item.daysLeft, 0), expiry: item.expiry,
          car_id: car.id, threshold: item.threshold,
        },
        deepLink: '/my-cars',
        dedupeKey:
          `car_doc:${car.id}:${item.key}:${item.expiry}:${item.threshold}`,
      }).catch(() => null);
      const status = isPlainObj(result) ? result.status : null;
      if (status === 'sent') counts.sent += 1;
      else if (status === 'duplicate') counts.duplicates += 1;
      else { counts.skipped += 1; continue; }
      // Stamp even on duplicate: the notification exists, so this
      // threshold is done for this expiry date either way.
      const prior = sentRecord[item.key];
      const thresholds = isPlainObj(prior) &&
          prior.expiry === item.expiry &&
          Array.isArray(prior.thresholds)
        ? prior.thresholds.filter(
            (t): t is string => typeof t === 'string')
        : [];
      if (!thresholds.includes(item.threshold)) {
        thresholds.push(item.threshold);
      }
      sentRecord[item.key] = { expiry: item.expiry, thresholds };
      changed = true;
    }
    if (changed) {
      try {
        await db.prepare(
          'UPDATE user_cars SET document_reminders_sent_json = ? ' +
          'WHERE id = ? AND country_code = ? AND user_id = ?',
        ).bind(JSON.stringify(sentRecord), car.id, car.country_code,
          car.user_id).run();
      } catch { /* dedupe_key still prevents a re-send */ }
    }
  }
  return counts;
}

// --- Possession renewals / price-drop schedules ----------------------------

async function possessionRenewals(
  request: Request, env: Env, url: URL, pathname: string,
): Promise<Response> {
  const actor = await actorFor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  const country = actor.user.country_code;
  const { results } = await actor.db.prepare(
    'SELECT id, title, country_code, possession_badge_expires_at ' +
    'FROM listings WHERE seller_id = ? AND country_code = ? ' +
    "AND status = 'active' AND deleted_at IS NULL " +
    'ORDER BY possession_badge_expires_at IS NOT NULL, ' +
    'possession_badge_expires_at ASC, id ASC LIMIT 200',
  ).bind(actor.user.id, country).all<{
    id: string; title: string; country_code: string;
    possession_badge_expires_at: number | null;
  }>();
  const now = Date.now();
  const items = safeRows<typeof results[number]>(
    filterCountryRows(safeRows(results), country))
    .filter((row) => isPlainObj(row) && cleanId(row.id) !== null &&
      boundedStr(row.title, 500) && row.country_code === country &&
      optFinite(row.possession_badge_expires_at))
    .map((row): Record<string, unknown> | null => {
      const state: unknown = possessionRenewalState(
        row.possession_badge_expires_at, now);
      return isPlainObj(state) && typeof state.renewal_due === 'boolean'
        ? { ...state, listing_id: row.id, title: row.title } : null;
    })
    .filter((item): item is Record<string, unknown> =>
      item !== null && item.renewal_due === true);
  return jsonNoStore({
    items, country_code: country,
    renew_via: '/listings/{id}/possession-challenge',
  });
}

async function priceDropSchedules(
  request: Request, env: Env, url: URL, pathname: string,
): Promise<Response> {
  const actor = await actorFor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  const rawLimit = url.searchParams.get('limit');
  let limit = 50;
  if (rawLimit !== null && rawLimit.trim() !== '') {
    if (!/^[0-9]+$/.test(rawLimit.trim())) {
      return validationFailed(['limit_invalid']);
    }
    const parsed = Number(rawLimit.trim());
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
      return validationFailed(['limit_invalid']);
    }
    limit = parsed;
  }
  const country = actor.user.country_code;
  const { results } = await actor.db.prepare(
    'SELECT id, listing_id, country_code, pct, interval_days, ' +
    'floor_price_minor, status, pause_reason, next_drop_at, drops_json, ' +
    'created_at, updated_at FROM price_drop_schedules WHERE user_id = ? ' +
    "AND country_code = ? AND status IN ('active', 'paused') " +
    'ORDER BY next_drop_at IS NULL, next_drop_at ASC, id ASC LIMIT ?',
  ).bind(actor.user.id, country, limit).all<PriceDropRow>();
  const items = safeRows<PriceDropRow>(
    filterCountryRows(safeRows(results), country))
    .filter((row) => isPlainObj(row) && cleanId(row.id) !== null &&
      cleanId(row.listing_id) !== null && row.country_code === country &&
      finiteNum(row.pct) !== null && finiteNum(row.interval_days) !== null &&
      optFinite(row.floor_price_minor) && boundedStr(row.status, 32) &&
      optBoundedStr(row.pause_reason, 500) &&
      optFinite(row.next_drop_at) &&
      optBoundedStr(row.drops_json, 65536) &&
      optFinite(row.created_at) && optFinite(row.updated_at))
    .map((row) => priceDropView(row) as unknown)
    .filter((view): view is Record<string, unknown> => isPlainObj(view));
  return jsonNoStore({ items, country_code: country });
}

// --- Search event / storefront ---------------------------------------------

async function searchEvent(
  request: Request, env: Env, pathname: string,
): Promise<Response> {
  const actor = await actorFor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = countryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const clean = validateSearchEvent(body);
  if (!resultSane(clean as unknown)) return internalError();
  if (!clean.ok) return validationFailed(clean.errors);
  if (!boundedStr(clean.value.query, 500) ||
      !boundedStr(clean.value.category, 200) ||
      !optBoundedStr(clean.value.city, 200) ||
      !intAtLeast(clean.value.results_count, 0) ||
      (clean.value.results_count as number) > 1_000_000_000) {
    return internalError();
  }
  const { query, category, city, results_count: resultsCount } = clean.value;
  if (!query && !category) return jsonNoStore({ ok: true, skipped: true });
  const country = actor.user.country_code;
  const existing = await actor.db.prepare(
    'SELECT query, category, country_code, reminded FROM user_last_search ' +
    'WHERE user_id = ? AND country_code = ?',
  ).bind(actor.user.id, country).first<{
    query: string; category: string; country_code: string; reminded: number;
  }>();
  const material = !existing || !isPlainObj(existing) ||
    existing.country_code !== country ||
    typeof existing.query !== 'string' ||
    typeof existing.category !== 'string' ||
    existing.query !== query || existing.category !== category;
  const now = Date.now();
  await actor.db.prepare(
    'INSERT INTO user_last_search (user_id, country_code, query, ' +
    'category, city, results_count, reminded, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?) ' +
    'ON CONFLICT(user_id, country_code) DO UPDATE SET query = excluded.query, ' +
    'category = excluded.category, city = excluded.city, ' +
    'results_count = excluded.results_count, ' +
    'reminded = CASE WHEN ? THEN 0 ELSE user_last_search.reminded END, ' +
    'updated_at = excluded.updated_at',
  ).bind(actor.user.id, country, query, category, city, resultsCount, now,
    now, material ? 1 : 0).run();
  return jsonNoStore({ ok: true, country_code: country });
}

async function updateStorefront(
  request: Request, env: Env, pathname: string,
): Promise<Response> {
  const actor = await actorFor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = countryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const clean = validateStorefrontInput(body);
  if (!resultSane(clean as unknown)) return internalError();
  if (!clean.ok) return validationFailed(clean.errors);
  if (('store_name' in clean.value &&
        !optBoundedStr(clean.value.store_name, 200)) ||
      ('store_description' in clean.value &&
        !optBoundedStr(clean.value.store_description, 2000)) ||
      ('store_logo' in clean.value &&
        !optBoundedStr(clean.value.store_logo, 4096)) ||
      ('store_cover' in clean.value &&
        !optBoundedStr(clean.value.store_cover, 4096)) ||
      ('business_hours' in clean.value &&
        (!isPlainObj(clean.value.business_hours) ||
          !jsonBounded(clean.value.business_hours, 16384)))) {
    return internalError();
  }
  const country = actor.user.country_code;
  const existing = await actor.db.prepare(
    'SELECT user_id, country_code, store_name, store_slug, ' +
    'store_description, store_logo, store_cover, business_hours_json, ' +
    'created_at, updated_at FROM user_storefronts WHERE user_id = ? ' +
    'AND country_code = ?',
  ).bind(actor.user.id, country).first<StorefrontRow>();
  if (existing && (!isPlainObj(existing) ||
      existing.user_id !== actor.user.id ||
      existing.country_code !== country ||
      !boundedStr(existing.store_name, 200) ||
      !boundedStr(existing.store_slug, 200) ||
      !optBoundedStr(existing.store_description, 2000) ||
      !optBoundedStr(existing.store_logo, 4096) ||
      !optBoundedStr(existing.store_cover, 4096) ||
      !optBoundedStr(existing.business_hours_json, 16384) ||
      !optFinite(existing.created_at) ||
      !optFinite(existing.updated_at))) {
    return internalError();
  }
  const v = clean.value;
  const now = Date.now();
  let storeName = existing?.store_name ?? '';
  let storeSlug = existing?.store_slug ?? '';
  if ('store_name' in v) {
    storeName = (v.store_name as string) ||
      actor.user.display_name.trim().slice(0, 100);
    const base: unknown = storefrontSlug(storeName, actor.user.id);
    if (cleanId(base, 200) === null) return internalError();
    storeSlug = base as string;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const clash = await actor.db.prepare(
        'SELECT user_id FROM user_storefronts WHERE country_code = ? ' +
        'AND store_slug = ? AND user_id <> ?',
      ).bind(country, storeSlug, actor.user.id).first<{ user_id: string }>();
      if (clash && cleanId(clash.user_id) === null) return internalError();
      // S20: a slug another seller once used in this country is
      // never re-issued (old printed QR/links must not hijack).
      let historyClash: { user_id: string } | null = null;
      try {
        historyClash = await actor.db.prepare(
          'SELECT user_id FROM store_slug_history WHERE country_code = ? ' +
          'AND slug = ? AND user_id <> ?',
        ).bind(country, storeSlug, actor.user.id)
          .first<{ user_id: string }>();
      } catch { historyClash = null; }
      if (!clash && !historyClash) break;
      storeSlug = attempt === 0
        ? `${(base as string).slice(0, 71)}-${actor.user.id.slice(0, 8)}`
        : `${(base as string).slice(0, 66)}-${actor.user.id.slice(0, 8)}-${attempt}`;
    }
  }
  const row: StorefrontRow = {
    user_id: actor.user.id, country_code: country,
    store_name: storeName, store_slug: storeSlug,
    store_description: 'store_description' in v
      ? v.store_description as string : existing?.store_description ?? '',
    store_logo: 'store_logo' in v
      ? v.store_logo as string | null : existing?.store_logo ?? null,
    store_cover: 'store_cover' in v
      ? v.store_cover as string | null : existing?.store_cover ?? null,
    business_hours_json: 'business_hours' in v
      ? JSON.stringify(v.business_hours)
      : existing?.business_hours_json ?? '{}',
    created_at: existing?.created_at ?? now, updated_at: now,
  };
  await actor.db.prepare(
    'INSERT INTO user_storefronts (user_id, country_code, store_name, ' +
    'store_slug, store_description, store_logo, store_cover, ' +
    'business_hours_json, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(user_id) DO UPDATE SET store_name = excluded.store_name, ' +
    'store_slug = excluded.store_slug, ' +
    'store_description = excluded.store_description, ' +
    'store_logo = excluded.store_logo, store_cover = excluded.store_cover, ' +
    'business_hours_json = excluded.business_hours_json, ' +
    'updated_at = excluded.updated_at ' +
    'WHERE user_storefronts.country_code = excluded.country_code',
  ).bind(row.user_id, row.country_code, row.store_name, row.store_slug,
    row.store_description, row.store_logo, row.store_cover,
    row.business_hours_json, row.created_at, row.updated_at).run();
  // S20: remember every slug this store ever had so old links/QR
  // keep resolving to the current slug. Fail-soft pre-0065.
  try {
    for (const slug of [existing?.store_slug, row.store_slug]) {
      if (slug && /^[\p{L}\p{N}][\p{L}\p{N}_-]{1,119}$/u.test(slug)) {
        await actor.db.prepare(
          'INSERT OR IGNORE INTO store_slug_history (country_code, slug, ' +
          'user_id, created_at) VALUES (?, ?, ?, ?)',
        ).bind(country, slug, actor.user.id, now).run();
      }
    }
  } catch { /* pre-0065 */ }
  return jsonNoStore({ success: true, ...storefrontView(row) });
}

// Bulk IndexNow ping for mass visibility transitions (vacation
// pause/resume flips every active listing at once). Dynamic import
// avoids a module cycle; never fails the transition itself.
async function indexNowBulkHook(
  env: Env, db: D1Database, country: string,
  rows: Array<{ slug?: unknown; id?: unknown }>,
): Promise<void> {
  if (!rows.length) return;
  try {
    const { submitListingsIndexNowBulk } = await import('./phase7-seo.ts');
    await submitListingsIndexNowBulk(env, db, country, rows);
  } catch { /* queued rows/drain remain the fallback */ }
}

// --- Vacation ----------------------------------------------------------------

const VACATION_COLUMNS =
  'user_id, country_code, active, starts_at, ends_at, message, ' +
  'pause_notifications, paused_count, ended_at, created_at, updated_at';

async function loadVacation(actor: Actor): Promise<VacationRow | null> {
  const row = await actor.db.prepare(
    `SELECT ${VACATION_COLUMNS} FROM user_vacation_modes ` +
    'WHERE user_id = ? AND country_code = ?',
  ).bind(actor.user.id, actor.user.country_code).first<VacationRow>();
  if (!row) return null;
  // Malformed vacation state fails closed (500 via router containment)
  // instead of being echoed or acted on (pause/resume decisions).
  if (!isPlainObj(row) || row.user_id !== actor.user.id ||
      row.country_code !== actor.user.country_code ||
      (row.active !== 0 && row.active !== 1) ||
      !optFinite(row.starts_at) || !optFinite(row.ends_at) ||
      !optBoundedStr(row.message, 500) ||
      (row.pause_notifications !== 0 && row.pause_notifications !== 1 &&
        row.pause_notifications !== null &&
        row.pause_notifications !== undefined) ||
      !intAtLeast(row.paused_count, 0) ||
      !optFinite(row.ended_at) || !optFinite(row.created_at) ||
      !optFinite(row.updated_at)) {
    throw new Error('malformed vacation row');
  }
  return row;
}

/** Resume exactly the listings vacation paused (flag-owned), never
 *  hand-paused or expired ones. Returns the resumed count. */
async function resumeVacation(env: Env, actor: Actor, now: number): Promise<number> {
  const country = actor.user.country_code;
  const resumedRows = await actor.db.prepare(
    'SELECT id, slug FROM listings WHERE seller_id = ? ' +
    "AND country_code = ? AND status = 'paused' AND vacation_paused = 1 " +
    'AND (expires_at IS NULL OR expires_at > ?) LIMIT 1000',
  ).bind(actor.user.id, country, now).all<{ id: string; slug: string }>();
  const resumed = await actor.db.prepare(
    "UPDATE listings SET status = 'active', vacation_paused = 0, " +
    'updated_at = ? WHERE seller_id = ? AND country_code = ? ' +
    "AND status = 'paused' AND vacation_paused = 1 " +
    'AND (expires_at IS NULL OR expires_at > ?)',
  ).bind(now, actor.user.id, country, now).run();
  // Expired-while-away rows keep their pause but lose the flag.
  await actor.db.prepare(
    'UPDATE listings SET vacation_paused = 0 WHERE seller_id = ? ' +
    'AND country_code = ? AND vacation_paused = 1',
  ).bind(actor.user.id, country).run();
  await actor.db.prepare(
    'UPDATE user_vacation_modes SET active = 0, ended_at = ?, ' +
    'updated_at = ? WHERE user_id = ? AND country_code = ?',
  ).bind(now, now, actor.user.id, country).run();
  await indexNowBulkHook(env, actor.db, country,
    (resumedRows.results ?? []).map((r) => ({ slug: r.slug, id: r.id })));
  return changesOf(resumed);
}

// Vacation auto-resume sweep (post-775 audit): setVacation pauses the
// seller's listings until ends_at, but the only resume paths were the
// seller opening GET /users/me/vacation or ending it by hand -- a
// seller who never revisits that page kept every listing paused
// forever after the vacation ended. The legacy adjacent sweep
// (_process_adjacent_sweeps) resumed expired vacations and notified
// vacation_resumed; that sweep was lost in the Workers port (the
// template and both clients' notification handling survived).
// Bounded 100 expired vacations per run; the active=1 -> 0 claim is
// atomic so a concurrent lazy resume never double-notifies, and the
// notification lands after the claim so the vacation pause gate
// (active + unexpired) no longer suppresses it.
export async function sweepVacationAutoResume(
  env: Env, db: D1Database, now = Date.now(),
): Promise<{ resumed: number; listings: number; notified: number }> {
  const counts = { resumed: 0, listings: 0, notified: 0 };
  let rows: Array<Record<string, unknown>> = [];
  try {
    const found = await db.prepare(
      'SELECT user_id, country_code, ends_at FROM user_vacation_modes ' +
      'WHERE active = 1 AND ends_at IS NOT NULL AND ends_at <= ? ' +
      'ORDER BY ends_at ASC LIMIT 100',
    ).bind(now).all<Record<string, unknown>>();
    rows = safeRows(found?.results);
  } catch { return counts; }
  if (!rows.length) return counts;
  const { notifyUser } = await import('./phase6-notifications.ts');
  for (const row of rows) {
    const userId = cleanId(row.user_id);
    const country = typeof row.country_code === 'string' &&
      COUNTRY_RE.test(row.country_code) ? row.country_code : null;
    const endsAt = finiteNum(row.ends_at);
    if (!userId || !country || endsAt === null) continue;
    try {
      const claim = await db.prepare(
        'UPDATE user_vacation_modes SET active = 0, ended_at = ?, ' +
        'updated_at = ? WHERE user_id = ? AND country_code = ? ' +
        'AND active = 1 AND ends_at IS NOT NULL AND ends_at <= ?',
      ).bind(now, now, userId, country, now).run();
      if (changesOf(claim) === 0) continue;
      const actor = {
        user: { id: userId, country_code: country }, db,
      } as unknown as Actor;
      counts.listings += await resumeVacation(env, actor, now);
      counts.resumed += 1;
      const result: unknown = await notifyUser(env, db, {
        userId, country, kind: 'vacation_resumed', category: 'vacation',
        deepLink: '/adjacent',
        dedupeKey: `vacation_resumed:${userId}:${country}:${endsAt}`,
      }).catch(() => null);
      if (isPlainObj(result) && result.status === 'sent') {
        counts.notified += 1;
      }
    } catch { /* one bad row never strands the rest of the sweep */ }
  }
  return counts;
}

async function getVacation(
  request: Request, env: Env, url: URL, pathname: string,
): Promise<Response> {
  const actor = await actorFor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  let row = await loadVacation(actor);
  const now = Date.now();
  if (row && row.active === 1 && !vacationActive(row, now)) {
    await resumeVacation(env, actor, now);
    row = await loadVacation(actor);
  }
  return jsonNoStore(vacationView(row, actor.user.country_code, now));
}

async function setVacation(
  request: Request, env: Env, pathname: string,
): Promise<Response> {
  const actor = await actorFor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = countryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const now = Date.now();
  const clean = validateVacationInput(body, now);
  if (!resultSane(clean as unknown)) return internalError();
  if (!clean.ok) return validationFailed(clean.errors);
  if (finiteNum(clean.value.ends_at) === null ||
      !optBoundedStr(clean.value.message, 500) ||
      typeof clean.value.pause_notifications !== 'boolean') {
    return internalError();
  }
  const country = actor.user.country_code;
  const existing = await loadVacation(actor);
  const already = vacationActive(existing, now);
  let pausedCount = already ? existing!.paused_count : 0;
  let skippedAuctions = 0;
  if (!already) {
    const skipped = await actor.db.prepare(
      'SELECT COUNT(*) AS n FROM listings WHERE seller_id = ? ' +
      "AND country_code = ? AND status = 'active' AND deleted_at IS NULL " +
      "AND json_extract(attrs_json, '$.listing_format') = 'auction'",
    ).bind(actor.user.id, country).first<{ n: number }>();
    skippedAuctions = safeCount(skipped?.n);
    const pausedRows = await actor.db.prepare(
      'SELECT id, slug FROM listings WHERE seller_id = ? ' +
      "AND country_code = ? AND status = 'active' AND deleted_at IS NULL " +
      "AND COALESCE(json_extract(attrs_json, '$.listing_format'), '') " +
      "<> 'auction' LIMIT 1000",
    ).bind(actor.user.id, country).all<{ id: string; slug: string }>();
    const paused = await actor.db.prepare(
      "UPDATE listings SET status = 'paused', vacation_paused = 1, " +
      'updated_at = ? WHERE seller_id = ? AND country_code = ? ' +
      "AND status = 'active' AND deleted_at IS NULL " +
      "AND COALESCE(json_extract(attrs_json, '$.listing_format'), '') " +
      "<> 'auction'",
    ).bind(now, actor.user.id, country).run();
    pausedCount = changesOf(paused);
    await indexNowBulkHook(env, actor.db, country,
      (pausedRows.results ?? []).map((r) => ({ slug: r.slug, id: r.id })));
  }
  const row: VacationRow = {
    user_id: actor.user.id, country_code: country, active: 1,
    starts_at: already ? existing!.starts_at : now,
    ends_at: clean.value.ends_at, message: clean.value.message,
    pause_notifications: clean.value.pause_notifications ? 1 : 0,
    paused_count: pausedCount, ended_at: null,
    created_at: existing?.created_at ?? now, updated_at: now,
  };
  await actor.db.prepare(
    'INSERT INTO user_vacation_modes (user_id, country_code, active, ' +
    'starts_at, ends_at, message, pause_notifications, paused_count, ' +
    'ended_at, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ' +
    'NULL, ?, ?) ON CONFLICT(user_id, country_code) DO UPDATE SET ' +
    'active = 1, starts_at = excluded.starts_at, ' +
    'ends_at = excluded.ends_at, message = excluded.message, ' +
    'pause_notifications = excluded.pause_notifications, ' +
    'paused_count = excluded.paused_count, ended_at = NULL, ' +
    'updated_at = excluded.updated_at',
  ).bind(row.user_id, row.country_code, row.starts_at, row.ends_at,
    row.message, row.pause_notifications, row.paused_count,
    row.created_at, row.updated_at).run();
  return jsonNoStore({
    ...vacationView(row, country, now),
    skipped_live_auctions: skippedAuctions,
  });
}

async function endVacation(
  request: Request, env: Env, url: URL, pathname: string,
): Promise<Response> {
  const actor = await actorFor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  await loadVacation(actor);
  const resumed = await resumeVacation(env, actor, Date.now());
  const row = await loadVacation(actor);
  return jsonNoStore({
    ...vacationView(row, actor.user.country_code),
    resumed_listings: resumed,
  });
}

// --- Router ------------------------------------------------------------------

function safeDecode(segment: string): string | null {
  try {
    return cleanId(decodeURIComponent(segment));
  } catch { return null; }
}

/** Returns a Response for group A routes, or null when not ours. */
export async function handleGroupARoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  try {
    return await routeGroupA(request, env, url);
  } catch {
    // Containment: DB/auth/helper throws never leak or crash the worker.
    return internalError();
  }
}

async function routeGroupA(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const rawMethod = request.method.toUpperCase();
  const method = rawMethod === 'HEAD' ? 'GET' : rawMethod;

  if (pathname === '/api/users/me/cars') {
    if (method === 'POST') return createCar(request, env, pathname);
    if (method === 'GET') return listCars(request, env, url, pathname);
    return methodNotAllowed(['GET', 'POST']);
  }
  if (pathname === '/api/users/me/listing-drafts') {
    if (method === 'POST') return createDraft(request, env, pathname);
    if (method === 'GET') return listDrafts(request, env, url, pathname);
    return methodNotAllowed(['GET', 'POST']);
  }
  if (pathname === '/api/users/me/possession-renewals') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return possessionRenewals(request, env, url, pathname);
  }
  if (pathname === '/api/users/me/price-drop-schedules') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return priceDropSchedules(request, env, url, pathname);
  }
  if (pathname === '/api/users/me/search-event') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return searchEvent(request, env, pathname);
  }
  if (pathname === '/api/users/me/storefront') {
    if (method !== 'PUT') return methodNotAllowed(['PUT']);
    return updateStorefront(request, env, pathname);
  }
  if (pathname === '/api/users/me/vacation') {
    if (method === 'GET') return getVacation(request, env, url, pathname);
    if (method === 'PUT') return setVacation(request, env, pathname);
    if (method === 'DELETE') return endVacation(request, env, url, pathname);
    return methodNotAllowed(['GET', 'PUT', 'DELETE']);
  }

  const carRecordMatch = pathname.match(
    /^\/api\/users\/me\/cars\/([^/]+)\/records\/([^/]+)$/);
  if (carRecordMatch) {
    if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
    const carId = safeDecode(carRecordMatch[1]!);
    const recordId = safeDecode(carRecordMatch[2]!);
    if (carId === null || recordId === null) return carNotFound();
    return deleteCarRecord(request, env, url, carId, recordId);
  }
  const carActionMatch = pathname.match(
    /^\/api\/users\/me\/cars\/([^/]+)\/(records|sell-draft|share)$/);
  if (carActionMatch) {
    const carId = safeDecode(carActionMatch[1]!);
    if (carId === null) return carNotFound();
    const action = carActionMatch[2]!;
    if (action === 'records') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return addCarRecord(request, env, carId);
    }
    if (action === 'sell-draft') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return sellFromCar(request, env, carId);
    }
    if (method !== 'PUT') return methodNotAllowed(['PUT']);
    return setCarShare(request, env, carId);
  }
  const carMatch = pathname.match(/^\/api\/users\/me\/cars\/([^/]+)$/);
  if (carMatch) {
    const carId = safeDecode(carMatch[1]!);
    if (carId === null) return carNotFound();
    if (method === 'GET') return getCar(request, env, url, carId);
    if (method === 'PUT') return updateCar(request, env, carId);
    if (method === 'DELETE') return deleteCar(request, env, url, carId);
    return methodNotAllowed(['GET', 'PUT', 'DELETE']);
  }
  const draftPublishMatch = pathname.match(
    /^\/api\/users\/me\/listing-drafts\/([^/]+)\/publish$/);
  if (draftPublishMatch) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const draftId = safeDecode(draftPublishMatch[1]!);
    if (draftId === null) return draftNotFound();
    return publishDraft(request, env, draftId);
  }
  const draftMatch = pathname.match(
    /^\/api\/users\/me\/listing-drafts\/([^/]+)$/);
  if (draftMatch) {
    const draftId = safeDecode(draftMatch[1]!);
    if (draftId === null) return draftNotFound();
    if (method === 'GET') return getDraft(request, env, url, draftId);
    if (method === 'PUT') return autosaveDraft(request, env, draftId);
    if (method === 'DELETE') return discardDraft(request, env, url, draftId);
    return methodNotAllowed(['GET', 'PUT', 'DELETE']);
  }
  return null;
}
