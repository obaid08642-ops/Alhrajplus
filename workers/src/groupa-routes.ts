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
import { jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import {
  clientCountryMismatch,
  isActor,
  requireActor,
  type Actor,
} from './listings-routes.ts';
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

async function readBodyOrEmpty(
  request: Request,
): Promise<Record<string, unknown> | null> {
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
  const raw = url.searchParams.get('country_code') ??
    url.searchParams.get('country') ?? url.searchParams.get('cc');
  return raw === null ? null
    : clientCountryMismatch({ country_code: raw }, actor.user.country_code);
}

function validClientId(raw: unknown): string | null | 'invalid' {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') return 'invalid';
  const text = raw.trim();
  return text.length >= 8 && text.length <= 100 ? text : 'invalid';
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
  'share_enabled, share_token_hash, listing_id, created_at, updated_at';
const RECORD_COLUMNS =
  'id, car_id, country_code, kind, record_date, title, notes, mileage_km, ' +
  'cost, currency, receipt_url, severity, created_at';

function toCarRow(row: CarDbRow): CarRow {
  let documents: CarRow['documents'] = {};
  try {
    const parsed: unknown = JSON.parse(row.documents_json ?? '{}');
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
  return row ? toCarRow(row) : null;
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
  return filterCountryRows(results, actor.user.country_code) as CarRecordRow[];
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
  const actor = await requireActor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, actor.user.country_code);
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
      const car = toCarRow(existing);
      return jsonNoStore(carOwnerView(car, await loadRecords(actor, car.id)));
    }
  }
  const clean = sanitizeCar(payloadOf(body));
  if (!clean.ok) return validationFailed(clean.errors);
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
  if ((inserted.meta?.changes ?? 0) === 0) {
    return errorJson(422, 'car_limit_reached', 'car_limit_reached',
      { max_cars: MAX_CARS_PER_USER_COUNTRY });
  }
  const car = await loadCar(actor, id);
  return jsonNoStore(carOwnerView(car!, []), 201);
}

async function listCars(
  request: Request, env: Env, url: URL, pathname: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  const country = actor.user.country_code;
  const { results } = await actor.db.prepare(
    `SELECT ${CAR_COLUMNS} FROM user_cars WHERE user_id = ? ` +
    'AND country_code = ? ORDER BY updated_at DESC, id DESC LIMIT 50',
  ).bind(actor.user.id, country).all<CarDbRow>();
  const rows = filterCountryRows(results, country) as CarDbRow[];
  const cars = [];
  for (const row of rows) {
    const car = toCarRow(row);
    cars.push(carSummaryView(car, await loadRecords(actor, car.id)));
  }
  const reminders = cars.flatMap((car) =>
    ((car.reminders as Array<Record<string, unknown>>) ?? [])
      .map((r) => ({ car_id: car.id, ...r })));
  return jsonNoStore({ cars, reminders, country_code: country });
}

async function getCar(
  request: Request, env: Env, url: URL, carId: string,
): Promise<Response> {
  const actor = await requireActor(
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
  const actor = await requireActor(
    request, env, 'personal', `/api/users/me/cars/${carId}`);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const car = await loadCar(actor, carId);
  if (!car) return carNotFound();
  const clean = sanitizeCar(payloadOf(body), { partial: true });
  if (!clean.ok) return validationFailed(clean.errors);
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
  if ((updated.meta?.changes ?? 0) === 0) return carNotFound();
  return jsonNoStore(carOwnerView(merged, await loadRecords(actor, carId)));
}

async function deleteCar(
  request: Request, env: Env, url: URL, carId: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/users/me/cars/${carId}`);
  if (!isActor(actor)) return actor.error;
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  const car = await loadCar(actor, carId);
  if (!car) return carNotFound();
  const media = carMedia(car, await loadRecords(actor, carId));
  const deleted = await actor.db.prepare(
    'DELETE FROM user_cars WHERE id = ? AND country_code = ? AND user_id = ?',
  ).bind(carId, actor.user.country_code, actor.user.id).run();
  if ((deleted.meta?.changes ?? 0) === 0) return carNotFound();
  // Media bytes are Phase 3 (R2); report the count honestly instead of
  // pretending a cleanup queue ran. URLs stay owner-known only.
  return jsonNoStore({ ok: true, media_queued: 0,
    media_orphaned: media.images.length });
}

async function addCarRecord(
  request: Request, env: Env, carId: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/users/me/cars/${carId}/records`);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const car = await loadCar(actor, carId);
  if (!car) return carNotFound();
  const clean = sanitizeCarRecord(payloadOf(body));
  if (!clean.ok) return validationFailed(clean.errors);
  const v = clean.value;
  const country = actor.user.country_code;
  if (v.client_id) {
    const existing = await actor.db.prepare(
      'SELECT id FROM user_car_records WHERE car_id = ? ' +
      'AND country_code = ? AND user_id = ? AND client_id = ?',
    ).bind(carId, country, actor.user.id, v.client_id).first();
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
  if ((inserted.meta?.changes ?? 0) === 0) {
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
  const actor = await requireActor(request, env, 'personal',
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
  if ((deleted.meta?.changes ?? 0) === 0) {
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
  const actor = await requireActor(
    request, env, 'personal', `/api/users/me/cars/${carId}/share`);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
    return validationFailed(['enabled_invalid']);
  }
  const car = await loadCar(actor, carId);
  if (!car) return carNotFound();
  const enabled = body.enabled === true;
  // Enabling always mints/rotates: the stored value is a hash, so a
  // previous raw token can never be re-shown (shown once, here).
  const token = enabled ? randomToken() : null;
  const tokenHash = token ? await sha256Hex(token) : null;
  const updated = await actor.db.prepare(
    'UPDATE user_cars SET share_enabled = ?, share_token_hash = ?, ' +
    'updated_at = ? WHERE id = ? AND country_code = ? AND user_id = ?',
  ).bind(enabled ? 1 : 0, tokenHash, Date.now(), carId,
    actor.user.country_code, actor.user.id).run();
  if ((updated.meta?.changes ?? 0) === 0) return carNotFound();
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
  return actor.db.prepare(
    `SELECT ${DRAFT_COLUMNS} FROM listing_drafts WHERE id = ? ` +
    'AND country_code = ? AND user_id = ?',
  ).bind(draftId, actor.user.country_code, actor.user.id).first<DraftRow>();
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
  if (!clean.ok) return { error: validationFailed(clean.errors) };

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
        { home_country: country, requested_country: existing.country_code }) };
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
    if (winner && winner.country_code === country &&
        winner.status !== 'published' && !draftExpired(winner, now)) {
      return { row: winner, created: false };
    }
    return { error: errorJson(409, 'draft_conflict', 'draft_conflict') };
  }
  if ((inserted.meta?.changes ?? 0) === 0) {
    return { error: errorJson(409, 'draft_limit_reached',
      'draft_limit_reached', { max_create_drafts: MAX_CREATE_DRAFTS }) };
  }
  const row = await loadDraft(actor, id);
  return { row: row!, created: true };
}

async function createDraft(
  request: Request, env: Env, pathname: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const kind = body.kind === undefined ? 'create' : body.kind;
  if (kind !== 'create' && kind !== 'edit') {
    return validationFailed(['kind_invalid']);
  }
  const listingId = typeof body.listing_id === 'string' &&
    body.listing_id.trim() !== '' && body.listing_id.length <= 128
    ? body.listing_id.trim() : null;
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
    if (!listing) return listingNotFound();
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
  const actor = await requireActor(request, env, 'personal', pathname);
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
  const drafts = (filterCountryRows(results, country) as DraftRow[])
    .filter((row) => !draftExpired(row, now)).map(draftView);
  return jsonNoStore({
    drafts, max_create_drafts: MAX_CREATE_DRAFTS,
    expiry_days: DRAFT_EXPIRY_DAYS, country_code: country,
  });
}

async function getDraft(
  request: Request, env: Env, url: URL, draftId: string,
): Promise<Response> {
  const actor = await requireActor(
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
  const actor = await requireActor(
    request, env, 'personal', `/api/users/me/listing-drafts/${draftId}`);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  if (body.force !== undefined && typeof body.force !== 'boolean') {
    return validationFailed(['force_invalid']);
  }
  let baseVersion: number | null = null;
  if (body.base_version !== undefined && body.base_version !== null) {
    if (!Number.isInteger(body.base_version) ||
        (body.base_version as number) < 0) {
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
  if (!clean.ok) return validationFailed(clean.errors);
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
  if ((updated.meta?.changes ?? 0) === 0) {
    const fresh = await loadDraft(actor, draftId);
    return errorJson(409, 'draft_version_conflict', 'draft_version_conflict',
      fresh ? { draft: draftView(fresh) } : {});
  }
  const fresh = await loadDraft(actor, draftId);
  return jsonNoStore(draftView(fresh!));
}

async function discardDraft(
  request: Request, env: Env, url: URL, draftId: string,
): Promise<Response> {
  const actor = await requireActor(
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
  if ((deleted.meta?.changes ?? 0) === 0) {
    return errorJson(409, 'draft_conflict', 'draft_conflict');
  }
  return jsonNoStore({ ok: true });
}

async function sellFromCar(
  request: Request, env: Env, carId: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', `/api/users/me/cars/${carId}/sell-draft`);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const car = await loadCar(actor, carId);
  if (!car) return carNotFound();
  const payload = sellDraftPayload(car, await loadRecords(actor, carId));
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

async function loadListingCountry(
  actor: Actor, listingId: string,
): Promise<ListingRowFull | null> {
  return actor.db.prepare(
    `SELECT ${LISTING_COLUMNS_FULL} FROM listings l ` +
    'JOIN users u ON u.id = l.seller_id ' +
    'WHERE l.id = ? AND l.country_code = ? AND l.deleted_at IS NULL',
  ).bind(listingId, actor.user.country_code).first<ListingRowFull>();
}

async function publishDraft(
  request: Request, env: Env, draftId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'publish',
    `/api/users/me/listing-drafts/${draftId}/publish`);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, actor.user.country_code);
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
        (typeof body[field] !== 'string' || (body[field] as string).length > 32)) {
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
  if ((claimed.meta?.changes ?? 0) === 0) {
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
  let categoryId = typeof payload.category_id === 'string'
    ? payload.category_id : null;
  const categorySlug = typeof payload.subcategory === 'string' &&
      payload.subcategory
    ? payload.subcategory
    : typeof payload.category === 'string' ? payload.category : null;
  if (!categoryId && categorySlug) {
    const category = await actor.db.prepare(
      'SELECT id FROM categories WHERE slug = ? AND country_code = ? ' +
      'AND is_active = 1',
    ).bind(categorySlug, country).first<{ id: string }>();
    if (!category) {
      return fail(errorJson(422, 'category_not_in_country',
        'category_not_in_country', { country }), 'category_not_in_country');
    }
    categoryId = category.id;
  }
  const cityId = typeof payload.city_id === 'string' ? payload.city_id
    : typeof payload.location_id === 'string' ? payload.location_id : null;

  const countryRow = await actor.db.prepare(
    'SELECT currency_code FROM countries WHERE code = ? AND is_active = 1',
  ).bind(country).first<{ currency_code: string }>();
  if (!countryRow) {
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

  const attrs: Record<string, unknown> = {
    ...(payload.custom_fields as Record<string, unknown> | undefined),
    ...(payload.attrs as Record<string, unknown> | undefined),
  };
  for (const key of ['images', 'videos', 'post_type', 'listing_mode',
    'barter', 'rental_terms', 'short_video', 'min_offer_amount',
    'min_offer_visibility', 'listing_format']) {
    if (payload[key] !== undefined && payload[key] !== null) {
      attrs[key] = payload[key];
    }
  }
  const defects = body.defects_declaration ?? payload.defects_declaration;
  if (defects !== undefined && defects !== null) {
    attrs.defects_declaration = defects;
  }
  // Publish-time identifiers: only the last 4 persist, never the full
  // IMEI/VIN (legacy contract §3).
  if (typeof body.imei === 'string' && body.imei) {
    attrs.imei_last4 = body.imei.slice(-4);
  }
  if (typeof body.vin === 'string' && body.vin) {
    attrs.vin_last4 = body.vin.slice(-4);
  }
  delete attrs.vin;
  delete attrs.imei;

  const priceMinor = typeof payload.price_minor === 'number'
    ? payload.price_minor
    : typeof payload.price === 'number'
      ? Math.round(payload.price * 100) : null;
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
  const { ok, errors, value } = validateListingInput(input,
    { partial: isEdit });
  if (!ok) {
    return fail(errorJson(422, 'draft_publish_invalid',
      'draft_publish_invalid', { errors }), errors.join(','));
  }
  // Taxonomy must belong to this country (composite FK also enforces).
  if (value.category_id) {
    const category = await actor.db.prepare(
      'SELECT id FROM categories WHERE id = ? AND country_code = ? ' +
      'AND is_active = 1',
    ).bind(value.category_id, country).first();
    if (!category) {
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
    if (!city) {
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

  let listingId: string;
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
    const updated = await actor.db.prepare(
      'UPDATE listings SET title = ?, description = ?, title_norm = ?, ' +
      'desc_norm = ?, category_id = ?, city_id = ?, region_id = ?, ' +
      'district_id = ?, price_minor = ?, ' +
      'price_type = ?, condition = ?, attrs_json = ?, lat = ?, lng = ?, ' +
      'contact_hidden = ?, show_phone = ?, status = ?, ' +
      'version = version + 1, updated_at = ? WHERE id = ? ' +
      'AND country_code = ? AND seller_id = ? AND version = ? ' +
      'AND deleted_at IS NULL',
    ).bind(
      title, description, normalizeArabic(title),
      normalizeArabic(description), nextCategory, nextCity,
      nextRegion, nextDistrict,
      value.price_minor !== undefined ? value.price_minor : existing.price_minor,
      value.price_type ?? existing.price_type,
      value.condition !== undefined ? value.condition : existing.condition,
      JSON.stringify({ ...existingAttrs, ...attrs }),
      value.lat !== undefined ? value.lat : existing.lat,
      value.lng !== undefined ? value.lng : existing.lng,
      value.contact_hidden ?? existing.contact_hidden,
      value.show_phone ?? existing.show_phone,
      statusAfterEdit(existing.status, changed), now, existing.id, country,
      actor.user.id, existing.version,
    ).run();
    if ((updated.meta?.changes ?? 0) === 0) {
      return fail(errorJson(409, 'version_conflict', 'version_conflict'),
        'version_conflict');
    }
    listingId = existing.id;
  } else {
    listingId = crypto.randomUUID();
    const slugTokens = tokenize(value.title!).slice(0, 8).join('-').slice(0, 60);
    const slug = (slugTokens ? `${slugTokens}-` : '') + listingId.slice(0, 8);
    await actor.db.prepare(
      'INSERT INTO listings (id, country_code, seller_id, category_id, ' +
      'city_id, region_id, district_id, slug, title, description, ' +
      'title_norm, desc_norm, ' +
      'price_minor, currency_code, price_type, condition, status, ' +
      'attrs_json, lat, lng, contact_hidden, show_phone, sort_at, ' +
      'created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ' +
      "?, ?, ?, ?, 'pending_review', ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      listingId, country, actor.user.id, value.category_id, value.city_id,
      regionId, value.district_id ?? null,
      slug, value.title, value.description ?? '',
      normalizeArabic(value.title!), normalizeArabic(value.description ?? ''),
      value.price_minor ?? null, countryRow.currency_code,
      value.price_type ?? 'fixed', value.condition ?? null,
      JSON.stringify(attrs), value.lat ?? null, value.lng ?? null,
      value.contact_hidden ?? 0, value.show_phone ?? 1, now, now, now,
    ).run();
  }

  await actor.db.prepare(
    "UPDATE listing_drafts SET status = 'published', " +
    'published_listing_id = ?, last_publish_error = NULL, ' +
    'publishing_started_at = NULL, updated_at = ?, expires_at = ? ' +
    'WHERE id = ? AND country_code = ? AND user_id = ? ' +
    "AND status = 'publishing'",
  ).bind(listingId, now, now + DRAFT_TOMBSTONE_DAYS * DAY_MS, draftId,
    country, actor.user.id).run();
  const listing = await loadListingCountry(actor, listingId);
  return jsonNoStore({
    ok: true, already_published: false, listing_id: listingId,
    listing: listing ? publicListing(listing) : null,
  });
}

// --- Possession renewals / price-drop schedules ----------------------------

async function possessionRenewals(
  request: Request, env: Env, url: URL, pathname: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', pathname);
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
  const items = (filterCountryRows(results, country) as typeof results)
    .map((row) => ({
      listing_id: row.id, title: row.title,
      ...possessionRenewalState(row.possession_badge_expires_at, now),
    }))
    .filter((item) => item.renewal_due);
  return jsonNoStore({
    items, country_code: country,
    renew_via: '/listings/{id}/possession-challenge',
  });
}

async function priceDropSchedules(
  request: Request, env: Env, url: URL, pathname: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  const rawLimit = url.searchParams.get('limit');
  let limit = 50;
  if (rawLimit !== null && rawLimit.trim() !== '') {
    const parsed = Number(rawLimit);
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
  const items = (filterCountryRows(results, country) as PriceDropRow[])
    .map(priceDropView);
  return jsonNoStore({ items, country_code: country });
}

// --- Search event / storefront ---------------------------------------------

async function searchEvent(
  request: Request, env: Env, pathname: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const clean = validateSearchEvent(body);
  if (!clean.ok) return validationFailed(clean.errors);
  const { query, category, city, results_count: resultsCount } = clean.value;
  if (!query && !category) return jsonNoStore({ ok: true, skipped: true });
  const country = actor.user.country_code;
  const existing = await actor.db.prepare(
    'SELECT query, category, country_code, reminded FROM user_last_search ' +
    'WHERE user_id = ? AND country_code = ?',
  ).bind(actor.user.id, country).first<{
    query: string; category: string; country_code: string; reminded: number;
  }>();
  const material = !existing || existing.query !== query ||
    existing.category !== category;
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
  const actor = await requireActor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const clean = validateStorefrontInput(body);
  if (!clean.ok) return validationFailed(clean.errors);
  const country = actor.user.country_code;
  const existing = await actor.db.prepare(
    'SELECT user_id, country_code, store_name, store_slug, ' +
    'store_description, store_logo, store_cover, business_hours_json, ' +
    'created_at, updated_at FROM user_storefronts WHERE user_id = ? ' +
    'AND country_code = ?',
  ).bind(actor.user.id, country).first<StorefrontRow>();
  const v = clean.value;
  const now = Date.now();
  let storeName = existing?.store_name ?? '';
  let storeSlug = existing?.store_slug ?? '';
  if ('store_name' in v) {
    storeName = (v.store_name as string) ||
      actor.user.display_name.trim().slice(0, 100);
    const base = storefrontSlug(storeName, actor.user.id);
    storeSlug = base;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const clash = await actor.db.prepare(
        'SELECT user_id FROM user_storefronts WHERE country_code = ? ' +
        'AND store_slug = ? AND user_id <> ?',
      ).bind(country, storeSlug, actor.user.id).first();
      if (!clash) break;
      storeSlug = attempt === 0
        ? `${base.slice(0, 71)}-${actor.user.id.slice(0, 8)}`
        : `${base.slice(0, 66)}-${actor.user.id.slice(0, 8)}-${attempt}`;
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
  return jsonNoStore({ success: true, ...storefrontView(row) });
}

// --- Vacation ----------------------------------------------------------------

const VACATION_COLUMNS =
  'user_id, country_code, active, starts_at, ends_at, message, ' +
  'pause_notifications, paused_count, ended_at, created_at, updated_at';

async function loadVacation(actor: Actor): Promise<VacationRow | null> {
  return actor.db.prepare(
    `SELECT ${VACATION_COLUMNS} FROM user_vacation_modes ` +
    'WHERE user_id = ? AND country_code = ?',
  ).bind(actor.user.id, actor.user.country_code).first<VacationRow>();
}

/** Resume exactly the listings vacation paused (flag-owned), never
 *  hand-paused or expired ones. Returns the resumed count. */
async function resumeVacation(actor: Actor, now: number): Promise<number> {
  const country = actor.user.country_code;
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
  return resumed.meta?.changes ?? 0;
}

async function getVacation(
  request: Request, env: Env, url: URL, pathname: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  let row = await loadVacation(actor);
  const now = Date.now();
  if (row && row.active === 1 && !vacationActive(row, now)) {
    await resumeVacation(actor, now);
    row = await loadVacation(actor);
  }
  return jsonNoStore(vacationView(row, actor.user.country_code, now));
}

async function setVacation(
  request: Request, env: Env, pathname: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOrEmpty(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const now = Date.now();
  const clean = validateVacationInput(body, now);
  if (!clean.ok) return validationFailed(clean.errors);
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
    skippedAuctions = skipped?.n ?? 0;
    const paused = await actor.db.prepare(
      "UPDATE listings SET status = 'paused', vacation_paused = 1, " +
      'updated_at = ? WHERE seller_id = ? AND country_code = ? ' +
      "AND status = 'active' AND deleted_at IS NULL " +
      "AND COALESCE(json_extract(attrs_json, '$.listing_format'), '') " +
      "<> 'auction'",
    ).bind(now, actor.user.id, country).run();
    pausedCount = paused.meta?.changes ?? 0;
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
  const actor = await requireActor(request, env, 'personal', pathname);
  if (!isActor(actor)) return actor.error;
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  const resumed = await resumeVacation(actor, Date.now());
  const row = await loadVacation(actor);
  return jsonNoStore({
    ...vacationView(row, actor.user.country_code),
    resumed_listings: resumed,
  });
}

// --- Router ------------------------------------------------------------------

function safeDecode(segment: string): string | null {
  try {
    const decoded = decodeURIComponent(segment);
    return decoded.length <= 128 ? decoded : null;
  } catch { return null; }
}

/** Returns a Response for group A routes, or null when not ours. */
export async function handleGroupARoute(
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
