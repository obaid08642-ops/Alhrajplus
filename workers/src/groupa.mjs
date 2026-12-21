// Phase 2 remainder group A pure logic: my-car file, listing drafts,
// possession renewals, price-drop schedules, last search event,
// storefront and vacation. Ported from the legacy contracts
// (car_files.py, listing_drafts.py, adjacent_features vacation,
// novel3 possession renewal, server.py storefront/search-event).
// No DB, no I/O: routes own storage; everything here validates or
// shapes views, and rejects malformed/huge/boolean inputs instead of
// coercing them silently.
import { normalizeArabic } from './logic.mjs';

export const MAX_CARS_PER_USER_COUNTRY = 10;
export const MAX_RECORDS_PER_CAR = 500;
export const CAR_REMINDER_WINDOW_DAYS = 30;
export const MAX_CREATE_DRAFTS = 5;
export const DRAFT_EXPIRY_DAYS = 30;
export const DRAFT_TOMBSTONE_DAYS = 7;
export const DRAFT_PUBLISH_LEASE_MS = 60 * 60 * 1000;
export const VACATION_MAX_DAYS = 90;
export const POSSESSION_RENEWAL_WINDOW_DAYS = 7;

const RECORD_KINDS = ['service', 'repair', 'accident', 'mileage', 'document', 'other'];
const DOCUMENT_KEYS = ['registration', 'inspection', 'insurance'];
const TRANSMISSIONS = ['automatic', 'manual'];
const FUEL_TYPES = ['petrol', 'diesel', 'hybrid', 'electric', 'phev'];
const ACCIDENT_SEVERITIES = ['minor', 'major'];
const CAR_STR_CAPS = {
  brand: 80, model: 80, trim: 80, color: 40, nickname: 80,
  photo_url: 2048, plate: 32, vin: 32, transmission: 16, fuel_type: 16,
};
const CAR_FIELDS = [
  'brand', 'model', 'trim', 'year', 'color', 'nickname', 'photo_url',
  'plate', 'vin', 'mileage_km', 'transmission', 'fuel_type',
  'documents', 'next_service_date', 'next_service_mileage_km',
];

const isPlainObject = (v) =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (obj, key) =>
  Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;
export const iso = (ms) =>
  typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : null;

/** Strict YYYY-MM-DD (real calendar date) or null. */
export function parseDateOnly(value) {
  if (typeof value !== 'string') return null;
  const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const [, y, mo, d] = m;
  const date = new Date(Date.UTC(+y, +mo - 1, +d));
  if (date.getUTCFullYear() !== +y || date.getUTCMonth() !== +mo - 1 ||
      date.getUTCDate() !== +d) return null;
  return `${y}-${mo}-${d}`;
}
const dateMs = (dateOnly) => Date.parse(`${dateOnly}T00:00:00Z`);
const todayOnly = (nowMs) => new Date(nowMs).toISOString().slice(0, 10);

/** Absolute http(s) without userinfo, or a same-origin path. Else null. */
export function cleanUrl(value, cap = 2048) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') return undefined; // invalid marker
  const text = value.trim();
  if (text.length > cap || /[\u0000-\u0020\u007f]/.test(text)) return undefined;
  if (text.startsWith('/') && !text.startsWith('//')) return text;
  try {
    const url = new URL(text);
    if (!['https:', 'http:'].includes(url.protocol) || !url.hostname ||
        url.username || url.password) return undefined;
  } catch { return undefined; }
  return text;
}
const urlOk = (value) => {
  const cleaned = cleanUrl(value);
  return typeof cleaned === 'string' ? cleaned : null;
};

function cleanNumber(value, lo, hi, integer = false) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean' || typeof value === 'object') return undefined;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < lo || num > hi) return undefined;
  return integer ? Math.trunc(num) : num;
}

function sanitizeDocuments(value, errors) {
  if (value === null || value === undefined) return {};
  if (!isPlainObject(value)) { errors.push('documents_invalid'); return {}; }
  const out = {};
  for (const key of DOCUMENT_KEYS) {
    if (!has(value, key)) continue;
    const entry = value[key];
    if (entry === null) { out[key] = { expiry: null }; continue; }
    const raw = typeof entry === 'string' ? entry
      : isPlainObject(entry) ? entry.expiry : undefined;
    if (raw === undefined) { errors.push('documents_invalid'); continue; }
    if (raw === null || raw === '') { out[key] = { expiry: null }; continue; }
    const expiry = parseDateOnly(raw);
    if (!expiry) { errors.push('document_expiry_invalid'); continue; }
    out[key] = { expiry };
  }
  return out;
}

/** Whitelist + validate client car fields (legacy sanitize_car). */
export function sanitizeCar(payload, { partial = false } = {}) {
  const errors = [];
  if (!isPlainObject(payload)) return { ok: false, errors: ['payload_invalid'], value: {} };
  const value = {};
  for (const key of CAR_FIELDS) {
    if (!has(payload, key)) continue;
    const raw = payload[key];
    if (key === 'photo_url') {
      const cleaned = cleanUrl(raw, CAR_STR_CAPS.photo_url);
      if (cleaned === undefined) errors.push('photo_url_invalid');
      else value.photo_url = cleaned;
    } else if (key in CAR_STR_CAPS) {
      if (raw === null) { value[key] = null; continue; }
      if (typeof raw !== 'string') { errors.push(`${key}_invalid`); continue; }
      const text = raw.trim();
      if (text.length > CAR_STR_CAPS[key]) { errors.push(`${key}_too_long`); continue; }
      value[key] = text || null;
    } else if (key === 'year') {
      const n = cleanNumber(raw, 1920, 2027, true);
      if (n === undefined) errors.push('year_invalid'); else value.year = n;
    } else if (key === 'mileage_km' || key === 'next_service_mileage_km') {
      const n = cleanNumber(raw, 0, 5_000_000, true);
      if (n === undefined) errors.push(`${key}_invalid`); else value[key] = n;
    } else if (key === 'next_service_date') {
      if (raw === null || raw === '') value.next_service_date = null;
      else {
        const parsed = parseDateOnly(raw);
        if (!parsed) errors.push('next_service_date_invalid');
        else value.next_service_date = parsed;
      }
    } else if (key === 'documents') {
      value.documents = sanitizeDocuments(raw, errors);
    }
  }
  if (value.transmission && !TRANSMISSIONS.includes(value.transmission)) {
    errors.push('transmission_invalid');
  }
  if (value.fuel_type && !FUEL_TYPES.includes(value.fuel_type)) {
    errors.push('fuel_type_invalid');
  }
  for (const required of ['brand', 'model', 'year']) {
    if (!partial && !value[required]) errors.push('brand_model_year_required');
    // Partial update may omit a required field but never blank it.
    if (partial && has(payload, required) && !value[required]) {
      errors.push('brand_model_year_required');
    }
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)], value };
}

/** Validate one car record (legacy sanitize_record). */
export function sanitizeCarRecord(payload, nowMs = Date.now()) {
  const errors = [];
  if (!isPlainObject(payload)) return { ok: false, errors: ['payload_invalid'], value: {} };
  const kind = typeof payload.kind === 'string' && payload.kind.trim()
    ? payload.kind.trim() : 'service';
  if (!RECORD_KINDS.includes(kind)) errors.push('kind_invalid');
  let date = parseDateOnly(payload.date);
  if (payload.date !== undefined && payload.date !== null && payload.date !== '' && !date) {
    errors.push('date_invalid');
  }
  if (!date) date = todayOnly(nowMs);
  if (dateMs(date) > dateMs(todayOnly(nowMs)) + 86400_000) errors.push('date_in_future');
  const title = typeof payload.title === 'string' ? payload.title.trim().slice(0, 160) : '';
  if (payload.title !== undefined && typeof payload.title !== 'string') errors.push('title_invalid');
  if (kind !== 'mileage' && !title) errors.push('title_required');
  if (payload.notes !== undefined && payload.notes !== null &&
      typeof payload.notes !== 'string') errors.push('notes_invalid');
  const mileage = cleanNumber(payload.mileage_km, 0, 5_000_000, true);
  if (mileage === undefined) errors.push('mileage_km_invalid');
  const cost = cleanNumber(payload.cost, 0, 100_000_000);
  if (cost === undefined) errors.push('cost_invalid');
  const receipt = cleanUrl(payload.receipt_url);
  if (receipt === undefined) errors.push('receipt_url_invalid');
  const severity = kind === 'accident'
    ? (ACCIDENT_SEVERITIES.includes(payload.severity) ? payload.severity : 'minor')
    : null;
  const clientId = typeof payload.client_record_id === 'string' &&
    payload.client_record_id.trim().length >= 8 &&
    payload.client_record_id.trim().length <= 100
    ? payload.client_record_id.trim() : null;
  if (payload.client_record_id !== undefined && payload.client_record_id !== null &&
      clientId === null) errors.push('client_record_id_invalid');
  return {
    ok: errors.length === 0,
    errors: [...new Set(errors)],
    value: {
      kind, date, title,
      notes: typeof payload.notes === 'string'
        ? payload.notes.trim().slice(0, 2000) || null : null,
      mileage_km: mileage ?? null, cost: cost ?? null,
      currency: typeof payload.currency === 'string'
        ? payload.currency.trim().slice(0, 8) || null : null,
      receipt_url: receipt ?? null, severity, client_id: clientId,
    },
  };
}

export function carDocumentStatus(documents, nowMs = Date.now()) {
  const today = dateMs(todayOnly(nowMs));
  const docs = isPlainObject(documents) ? documents : {};
  const out = {};
  for (const key of DOCUMENT_KEYS) {
    const entry = docs[key];
    const expiry = parseDateOnly(
      isPlainObject(entry) ? entry.expiry : entry);
    if (!expiry) {
      out[key] = { expiry: null, status: 'unknown', days_left: null };
    } else {
      const days = Math.round((dateMs(expiry) - today) / 86400_000);
      out[key] = {
        expiry,
        status: days < 0 ? 'expired'
          : days <= CAR_REMINDER_WINDOW_DAYS ? 'expiring' : 'valid',
        days_left: days,
      };
    }
  }
  return out;
}

export function carReminders(car, nowMs = Date.now()) {
  const out = [];
  for (const [key, meta] of Object.entries(carDocumentStatus(car.documents, nowMs))) {
    if (meta.status === 'expired' || meta.status === 'expiring') {
      out.push({ type: 'document', document: key, status: meta.status,
        expiry: meta.expiry, days_left: meta.days_left });
    }
  }
  const today = dateMs(todayOnly(nowMs));
  const next = parseDateOnly(car.next_service_date);
  if (next && (dateMs(next) - today) / 86400_000 <= CAR_REMINDER_WINDOW_DAYS) {
    out.push({ type: 'service',
      status: dateMs(next) < today ? 'expired' : 'expiring',
      expiry: next, days_left: Math.round((dateMs(next) - today) / 86400_000) });
  }
  const target = car.next_service_mileage_km;
  const current = car.mileage_km;
  if (target && current !== null && current !== undefined &&
      current >= target - 1000) {
    out.push({ type: 'service_mileage',
      status: current >= target ? 'expired' : 'expiring',
      target_km: target, mileage_km: current });
  }
  return out;
}

/** Owner-reported summary. Never labelled verified/inspected. */
export function carSummary(car, records, nowMs = Date.now()) {
  const rows = Array.isArray(records) ? records : [];
  const services = rows.filter((r) => r.kind === 'service' || r.kind === 'repair');
  const accidents = rows.filter((r) => r.kind === 'accident');
  const lastService = services.map((r) => r.date).filter(Boolean).sort().at(-1) ?? null;
  const docs = carDocumentStatus(car.documents, nowMs);
  return {
    owner_reported: true,
    records_count: rows.length,
    service_records_count: services.length,
    accidents_count: accidents.length,
    accident_history: accidents.some((r) => r.severity === 'major')
      ? 'major' : accidents.length ? 'minor' : 'none',
    last_service_date: lastService,
    documents: Object.fromEntries(
      Object.entries(docs).map(([k, v]) => [k, { status: v.status, expiry: v.expiry }])),
    mileage_km: car.mileage_km ?? null,
  };
}

export function carRecordView(row) {
  return {
    id: row.id, kind: row.kind, date: row.record_date ?? row.date,
    title: row.title, notes: row.notes ?? null,
    mileage_km: row.mileage_km ?? null, cost: row.cost ?? null,
    currency: row.currency ?? null,
    receipt_url: urlOk(row.receipt_url),
    severity: row.severity ?? null, created_at: iso(row.created_at),
  };
}

function carBaseView(car, records, nowMs) {
  return {
    id: car.id, user_id: car.user_id, country_code: car.country_code,
    brand: car.brand, model: car.model, trim: car.trim ?? null,
    year: car.year, color: car.color ?? null, nickname: car.nickname ?? null,
    photo_url: urlOk(car.photo_url),
    mileage_km: car.mileage_km ?? null,
    transmission: car.transmission ?? null, fuel_type: car.fuel_type ?? null,
    documents: isPlainObject(car.documents) ? car.documents : {},
    documents_status: carDocumentStatus(car.documents, nowMs),
    next_service_date: car.next_service_date ?? null,
    next_service_mileage_km: car.next_service_mileage_km ?? null,
    listing_id: car.listing_id ?? null,
    reminders: carReminders(car, nowMs),
    summary: carSummary(car, records, nowMs),
    created_at: iso(car.created_at), updated_at: iso(car.updated_at),
  };
}

/** Full owner view: plate/VIN + records (owner only). share.token is
 * the raw token ONLY in the mint/rotate response (transient injection);
 * at rest only its SHA-256 hash exists, so other owner views show null. */
export function carOwnerView(car, records, nowMs = Date.now()) {
  const sorted = [...records].sort((a, b) =>
    String(b.record_date ?? b.date).localeCompare(String(a.record_date ?? a.date)));
  return {
    ...carBaseView(car, records, nowMs),
    plate: car.plate ?? null, vin: car.vin ?? null,
    share: {
      enabled: car.share_enabled === 1 || car.share_enabled === true,
      token: (car.share_enabled === 1 || car.share_enabled === true)
        ? car.share_token ?? null : null,
    },
    records: sorted.map(carRecordView),
  };
}

/** List view: no records, plate, VIN or share token ever. */
export function carSummaryView(car, records, nowMs = Date.now()) {
  const view = carBaseView(car, records, nowMs);
  return {
    ...view,
    share: { enabled: car.share_enabled === 1 || car.share_enabled === true },
    records_count: view.summary.records_count,
  };
}

export function carMedia(car, records) {
  const urls = [];
  if (urlOk(car.photo_url)) urls.push(car.photo_url);
  for (const record of records ?? []) {
    if (urlOk(record.receipt_url)) urls.push(record.receipt_url);
  }
  return { images: [...new Set(urls)], videos: [], models: [] };
}

/** Sell-from-file draft payload. Plate/VIN deliberately absent. */
export function sellDraftPayload(car, records, nowMs = Date.now()) {
  const s = carSummary(car, records, nowMs);
  const title = [car.brand, car.model, car.trim, car.year ? String(car.year) : '']
    .filter(Boolean).join(' ').trim().slice(0, 120);
  const lines = [];
  if (s.service_records_count) {
    lines.push(`سجل صيانة موثق من المالك: ${s.service_records_count} سجل` +
      (s.last_service_date ? `، آخر صيانة ${s.last_service_date}` : ''));
  }
  lines.push('حوادث مسجلة من المالك: ' +
    (s.accidents_count === 0 ? 'لا يوجد' : String(s.accidents_count)));
  const custom = {
    brand: car.brand, model: car.model, trim: car.trim ?? null,
    year: car.year, kilometers: car.mileage_km ?? null,
    transmission: car.transmission ?? null, fuel_type: car.fuel_type ?? null,
    color: car.color ?? null,
    service_history: s.service_records_count >= 3 ? 'documented'
      : s.service_records_count ? 'partial' : 'none',
    accident_history: s.accident_history,
    inspection_status: s.documents.inspection.status === 'valid' ? 'recent'
      : s.documents.inspection.status === 'expired' ? 'expired' : null,
    car_file_id: car.id,
  };
  for (const key of Object.keys(custom)) {
    if (custom[key] === null || custom[key] === undefined) delete custom[key];
  }
  return {
    title, description: lines.join('\n'),
    category: 'cars', subcategory: 'cars_used',
    custom_fields: custom,
    images: urlOk(car.photo_url) ? [car.photo_url] : [],
    post_type: 'offer',
  };
}

// ---------------------------------------------------------------------------
// Listing drafts (legacy listing_drafts.py sanitize_payload)
// ---------------------------------------------------------------------------
export const DRAFT_FIELDS = [
  'title', 'description', 'price', 'price_minor', 'currency', 'currency_code',
  'category', 'subcategory', 'category_id', 'city_id', 'custom_fields',
  'attrs', 'images', 'videos', 'region_id', 'district_id', 'location_id',
  'city', 'district', 'region', 'lat', 'lng', 'show_phone', 'contact_hidden',
  'contact_phone', 'contact_phone_source', 'post_type', 'listing_format',
  'price_type', 'condition', 'step', 'ai_state', 'defects_declaration',
  'listing_mode', 'barter', 'rental_terms', 'short_video',
  'min_offer_amount', 'min_offer_visibility',
];
const DRAFT_STR_CAPS = {
  title: 120, description: 4000, currency: 16, currency_code: 16,
  category: 80, subcategory: 80, category_id: 128, region_id: 120,
  city_id: 120, district_id: 120, location_id: 120, city: 200,
  district: 200, region: 200, contact_phone: 40,
  contact_phone_source: 16, post_type: 32, listing_format: 16,
  price_type: 16, condition: 16, step: 64, listing_mode: 16,
  min_offer_visibility: 16,
};
const POST_TYPE_VALUES = ['offer', 'request', 'seeker', 'lost_item', 'found_item'];
const MAX_CUSTOM_FIELDS_BYTES = 64 * 1024;

function cleanKeys(value) {
  if (Array.isArray(value)) return value.map(cleanKeys);
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key.includes('$') || key.includes('.')) continue;
    out[key] = cleanKeys(entry);
  }
  return out;
}
function containsNonFinite(value) {
  if (typeof value === 'number') return !Number.isFinite(value);
  if (Array.isArray(value)) return value.some(containsNonFinite);
  if (isPlainObject(value)) return Object.values(value).some(containsNonFinite);
  return false;
}
function strictBool(value) {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const low = value.trim().toLowerCase();
    if (['true', '1', 'yes'].includes(low)) return true;
    if (['false', '0', 'no'].includes(low)) return false;
  }
  if (value === 0 || value === 1) return value === 1;
  return undefined;
}

/** Keep only draft fields with caps; explicit nulls preserved. */
export function sanitizeDraftPayload(payload) {
  const errors = [];
  if (!isPlainObject(payload)) return { ok: false, errors: ['payload_invalid'], value: {} };
  if (![null, undefined, 'standard', 'auction', 'story'].includes(payload.listing_format)) {
    errors.push('listing_format_invalid');
  }
  if (payload.post_type && !POST_TYPE_VALUES.includes(payload.post_type)) {
    errors.push('post_type_invalid');
  }
  if (![null, undefined, 'standard', 'barter', 'rental'].includes(payload.listing_mode)) {
    errors.push('listing_mode_invalid');
  }
  if (![null, undefined, 'public', 'hidden'].includes(payload.min_offer_visibility)) {
    errors.push('min_offer_visibility_invalid');
  }
  const value = {};
  for (const field of DRAFT_FIELDS) {
    if (!has(payload, field)) continue;
    const raw = payload[field];
    if (field in DRAFT_STR_CAPS) {
      if (raw === null) value[field] = null;
      else if (typeof raw === 'string') value[field] = raw.slice(0, DRAFT_STR_CAPS[field]);
      else errors.push(`${field}_invalid`);
    } else if (field === 'price' || field === 'min_offer_amount') {
      if (raw === null) value[field] = null;
      else if (typeof raw === 'number' && Number.isFinite(raw) &&
               raw >= 0 && raw <= 1e12) value[field] = raw;
      else errors.push('price_invalid');
    } else if (field === 'price_minor') {
      if (raw === null) value[field] = null;
      else if (Number.isInteger(raw) && raw >= 0 && raw <= 1e12) value[field] = raw;
      else errors.push('price_minor_invalid');
    } else if (field === 'images' || field === 'videos') {
      const cap = field === 'images' ? 30 : 5;
      if (!Array.isArray(raw) || raw.length > cap ||
          raw.some((u) => typeof u !== 'string' || u.length > 2048)) {
        errors.push(`${field}_invalid`);
      } else value[field] = [...raw];
    } else if (['barter', 'rental_terms', 'short_video', 'defects_declaration',
      'custom_fields', 'attrs', 'ai_state'].includes(field)) {
      if (raw === null && field !== 'custom_fields' && field !== 'attrs') {
        value[field] = null;
        continue;
      }
      if (!isPlainObject(raw) || containsNonFinite(raw)) {
        errors.push(`${field}_invalid`);
        continue;
      }
      const cleaned = cleanKeys(raw);
      if (field === 'custom_fields' || field === 'attrs') {
        // Full identifiers are publish-time only, never autosaved.
        delete cleaned.vin;
        delete cleaned.imei;
      }
      const cap = ['barter', 'rental_terms', 'short_video'].includes(field)
        ? 8192 : MAX_CUSTOM_FIELDS_BYTES;
      if (JSON.stringify(cleaned).length > cap) errors.push(`${field}_too_large`);
      else value[field] = cleaned;
    } else if (field === 'lat' || field === 'lng') {
      const bound = field === 'lat' ? 90 : 180;
      if (raw === null) value[field] = null;
      else if (typeof raw === 'number' && Number.isFinite(raw) &&
               raw >= -bound && raw <= bound) value[field] = raw;
      else errors.push(`${field}_invalid`);
    } else if (field === 'show_phone' || field === 'contact_hidden') {
      const parsed = strictBool(raw);
      if (parsed === undefined) errors.push(`${field}_invalid`);
      else value[field] = parsed;
    }
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)], value };
}

export function draftView(row) {
  let payload = {};
  try { payload = JSON.parse(row.payload_json ?? '{}'); } catch { payload = {}; }
  if (!isPlainObject(payload)) payload = {};
  return {
    id: row.id, user_id: row.user_id, country_code: row.country_code,
    kind: row.kind, listing_id: row.listing_id ?? null,
    client_draft_id: row.client_draft_id ?? null,
    status: row.status, version: row.version,
    ...payload,
    publish_key: row.publish_key ?? null,
    published_listing_id: row.published_listing_id ?? null,
    publishing_started_at: iso(row.publishing_started_at),
    base_listing_updated_at: iso(row.base_listing_updated_at),
    last_publish_error: row.last_publish_error ?? null,
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
    expires_at: iso(row.expires_at),
  };
}

export function draftExpired(row, nowMs = Date.now()) {
  if (row.status === 'publishing' && row.publishing_started_at &&
      nowMs < row.publishing_started_at + DRAFT_PUBLISH_LEASE_MS) return false;
  return typeof row.expires_at === 'number' && row.expires_at <= nowMs;
}

// ---------------------------------------------------------------------------
// Possession renewals / price-drop schedules (read views)
// ---------------------------------------------------------------------------
export function possessionRenewalState(badgeExpiresAtMs, nowMs = Date.now()) {
  if (!badgeExpiresAtMs || !Number.isFinite(badgeExpiresAtMs)) {
    return { state: 'none', renewal_due: true, badge_expires_at: null };
  }
  if (badgeExpiresAtMs <= nowMs) {
    return { state: 'expired', renewal_due: true,
      badge_expires_at: iso(badgeExpiresAtMs) };
  }
  const due = badgeExpiresAtMs <= nowMs + POSSESSION_RENEWAL_WINDOW_DAYS * 86400_000;
  return {
    state: due ? 'expiring' : 'fresh', renewal_due: due,
    badge_expires_at: iso(badgeExpiresAtMs),
    days_left: Math.max(0, Math.floor((badgeExpiresAtMs - nowMs) / 86400_000)),
  };
}

export function priceDropView(row) {
  let drops = [];
  try { drops = JSON.parse(row.drops_json ?? '[]'); } catch { drops = []; }
  if (!Array.isArray(drops)) drops = [];
  const active = row.status === 'active';
  return {
    id: row.id, listing_id: row.listing_id, country_code: row.country_code,
    pct: row.pct, interval_days: row.interval_days,
    floor_price: row.floor_price_minor === null || row.floor_price_minor === undefined
      ? null : row.floor_price_minor / 100,
    floor_price_minor: row.floor_price_minor ?? null,
    status: row.status, pause_reason: row.pause_reason ?? null,
    next_drop_at: iso(row.next_drop_at), drops,
    label: active
      ? { auto_price_drop: true, pct: row.pct, interval_days: row.interval_days }
      : null,
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
}

// ---------------------------------------------------------------------------
// Search event / storefront / vacation
// ---------------------------------------------------------------------------
export function validateSearchEvent(body) {
  const errors = [];
  if (!isPlainObject(body)) return { ok: false, errors: ['body_invalid'], value: {} };
  for (const [field, cap] of [['query', 200], ['category', 80], ['city', 200]]) {
    if (body[field] !== undefined && body[field] !== null &&
        typeof body[field] !== 'string') errors.push(`${field}_invalid`);
    else if (typeof body[field] === 'string' && body[field].length > cap) {
      errors.push(`${field}_too_long`);
    }
  }
  let resultsCount = 0;
  if (body.results_count !== undefined && body.results_count !== null) {
    if (!Number.isInteger(body.results_count) ||
        body.results_count < 0 || body.results_count > 1_000_000) {
      errors.push('results_count_invalid');
    } else resultsCount = body.results_count;
  }
  return {
    ok: errors.length === 0, errors,
    value: {
      query: typeof body.query === 'string' ? body.query.trim().slice(0, 200) : '',
      category: typeof body.category === 'string' ? body.category.trim().slice(0, 80) : '',
      city: typeof body.city === 'string' ? body.city.trim().slice(0, 200) : '',
      results_count: resultsCount,
    },
  };
}

const CONTACT_PATTERN =
  /(\+?\d[\d\s-]{6,}\d)|([^\s@]+@[^\s@]+\.[^\s@]+)|(https?:\/\/)|(www\.)/i;
export const containsContact = (text) =>
  typeof text === 'string' && CONTACT_PATTERN.test(text);
export const maskContact = (text) =>
  typeof text === 'string'
    ? text.replace(/\+?\d[\d\s-]{6,}\d/g, '***')
        .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '***')
        .replace(/https?:\/\/\S+/gi, '***')
    : '';

export function storefrontSlug(name, userId) {
  const slug = normalizeArabic(String(name ?? ''))
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return slug || `store-${String(userId ?? '').slice(0, 8)}`;
}

/** Partial storefront update validation (legacy StorefrontUpdateIn). */
export function validateStorefrontInput(body) {
  const errors = [];
  const value = {};
  if (!isPlainObject(body)) return { ok: false, errors: ['body_invalid'], value };
  if (has(body, 'store_name')) {
    if (body.store_name !== null && typeof body.store_name !== 'string') {
      errors.push('store_name_invalid');
    } else value.store_name = (body.store_name ?? '').trim().slice(0, 100);
  }
  if (has(body, 'store_description')) {
    if (body.store_description !== null &&
        typeof body.store_description !== 'string') {
      errors.push('store_description_invalid');
    } else {
      value.store_description = (body.store_description ?? '').trim().slice(0, 1000);
    }
  }
  for (const field of ['store_name', 'store_description']) {
    if (value[field] && containsContact(value[field])) {
      errors.push('storefront_contact_not_allowed');
    }
  }
  for (const field of ['store_logo', 'store_cover']) {
    if (!has(body, field)) continue;
    const raw = body[field];
    if (raw === null || raw === '') { value[field] = null; continue; }
    if (typeof raw !== 'string' || raw.trim().length > 500 ||
        !raw.trim().toLowerCase().startsWith('https://') ||
        cleanUrl(raw.trim(), 500) === undefined) {
      errors.push(`${field}_invalid`);
    } else value[field] = raw.trim();
  }
  if (has(body, 'business_hours')) {
    const hours = body.business_hours;
    if (hours === null) value.business_hours = {};
    else if (!isPlainObject(hours) || containsNonFinite(hours) ||
             JSON.stringify(hours).length > 4000) {
      errors.push('business_hours_invalid');
    } else {
      const cleaned = {};
      for (const [day, entry] of Object.entries(hours).slice(0, 14)) {
        if (!isPlainObject(entry)) continue;
        const cleanEntry = {};
        for (const key of ['open', 'close']) {
          if (typeof entry[key] === 'string' && entry[key].length <= 16) {
            cleanEntry[key] = entry[key];
          }
        }
        if (typeof entry.closed === 'boolean') cleanEntry.closed = entry.closed;
        if (Object.keys(cleanEntry).length) cleaned[String(day).slice(0, 20)] = cleanEntry;
      }
      value.business_hours = cleaned;
    }
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)], value };
}

export function storefrontView(row) {
  let hours = {};
  try { hours = JSON.parse(row.business_hours_json ?? '{}'); } catch { hours = {}; }
  return {
    store_name: row.store_name, store_slug: row.store_slug,
    store_description: row.store_description,
    store_logo: row.store_logo ?? null, store_cover: row.store_cover ?? null,
    business_hours: isPlainObject(hours) ? hours : {},
    country_code: row.country_code, updated_at: iso(row.updated_at),
  };
}

/** Legacy validate_vacation: >1h ahead, <=90 days, real timestamp. */
export function validateVacationInput(body, nowMs = Date.now()) {
  const errors = [];
  if (!isPlainObject(body)) return { ok: false, errors: ['body_invalid'], value: {} };
  let endsAt = null;
  if (typeof body.ends_at !== 'string' || body.ends_at.length < 10 ||
      body.ends_at.length > 64) {
    errors.push('ends_at_invalid');
  } else {
    const parsed = Date.parse(body.ends_at);
    if (!Number.isFinite(parsed)) errors.push('ends_at_invalid');
    else if (parsed <= nowMs + 3600_000) errors.push('ends_at_too_soon');
    else if (parsed > nowMs + VACATION_MAX_DAYS * 86400_000) errors.push('ends_at_too_far');
    else endsAt = parsed;
  }
  if (body.message !== undefined && body.message !== null &&
      (typeof body.message !== 'string' || body.message.length > 200)) {
    errors.push('message_invalid');
  }
  let pauseNotifications = true;
  if (body.pause_notifications !== undefined) {
    if (typeof body.pause_notifications !== 'boolean') {
      errors.push('pause_notifications_invalid');
    } else pauseNotifications = body.pause_notifications;
  }
  return {
    ok: errors.length === 0, errors,
    value: {
      ends_at: endsAt,
      message: maskContact(typeof body.message === 'string' ? body.message : '')
        .trim().slice(0, 200),
      pause_notifications: pauseNotifications,
    },
  };
}

export function vacationActive(row, nowMs = Date.now()) {
  return Boolean(row && (row.active === 1 || row.active === true) &&
    row.ends_at && row.ends_at > nowMs);
}

export function vacationView(row, country, nowMs = Date.now()) {
  const active = vacationActive(row, nowMs);
  return {
    country_code: country, active,
    starts_at: active ? iso(row.starts_at) : null,
    ends_at: active ? iso(row.ends_at) : null,
    message: active ? row.message ?? '' : '',
    pause_notifications: row
      ? row.pause_notifications === 1 || row.pause_notifications === true : true,
    paused_listings: active ? row.paused_count ?? 0 : 0,
  };
}
