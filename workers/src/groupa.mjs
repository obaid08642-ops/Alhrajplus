// Phase 2 remainder group A pure logic: my-car file, listing drafts,
// possession renewals, price-drop schedules, last search event,
// storefront and vacation. Ported from the legacy contracts
// (car_files.py, listing_drafts.py, adjacent_features vacation,
// novel3 possession renewal, server.py storefront/search-event).
// No DB, no I/O: routes own storage; everything here validates or
// shapes views, and rejects malformed/huge/boolean inputs instead of
// coercing them silently.
import { normalizeArabic } from './logic.mjs';
import { sanitizeCaptionUrl, sanitizeVideoCaptions } from './captions.mjs';
import { minorToMajor } from './currency.mjs';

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
const MAX_DATE_MS = 8_640_000_000_000_000;
const validMs = (v) =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_DATE_MS;
const safeNow = (v) => (validMs(v) ? v : Date.now());
const finiteNum = (v) =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const strOrNull = (v) => (typeof v === 'string' ? v : null);
// Control/bidi-override chars never belong in stored text; zero-width
// space / word-joiner / BOM are stripped so invisible-only values read
// as empty. ZWNJ/ZWJ stay (legitimate in Arabic-script text).
const BAD_CHARS = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const INVISIBLE = /[\u200b\u2060\ufeff]/g;
const cleanText = (v) => v.replace(INVISIBLE, '');
export const iso = (ms) => (validMs(ms) ? new Date(ms).toISOString() : null);

/** Strict YYYY-MM-DD (real calendar date) or null. */
export function parseDateOnly(value) {
  if (typeof value !== 'string') return null;
  const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const [, y, mo, d] = m;
  const date = new Date(Date.UTC(2000, +mo - 1, +d));
  date.setUTCFullYear(+y);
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
  if (!Number.isInteger(cap) || cap <= 0) return undefined;
  const text = value.trim();
  if (!text) return null;
  if (text.length > cap || /[\u0000-\u0020\u007f\\\u200b-\u200f\u202a-\u202e\u2060\ufeff]/.test(text)) return undefined;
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
  if (value === null || value === undefined) return null;
  let num;
  if (typeof value === 'number') num = value;
  else if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return null;
    if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(text)) return undefined;
    num = Number(text);
  } else return undefined; // bool/object/BigInt/Symbol never coerce
  if (!Number.isFinite(num) || num < lo || num > hi) return undefined;
  if (integer && !Number.isInteger(num)) return undefined;
  return num;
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
export function sanitizeCar(payload, options) {
  try { return sanitizeCarImpl(payload, options); }
  catch { return { ok: false, errors: ['payload_invalid'], value: {} }; }
}
function sanitizeCarImpl(payload, options) {
  const partial = isPlainObject(options) && options.partial === true;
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
      if (BAD_CHARS.test(raw)) { errors.push(`${key}_invalid`); continue; }
      const text = cleanText(raw).trim();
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
  try { return sanitizeCarRecordImpl(payload, safeNow(nowMs)); }
  catch { return { ok: false, errors: ['payload_invalid'], value: {} }; }
}
function sanitizeCarRecordImpl(payload, nowMs) {
  const errors = [];
  if (!isPlainObject(payload)) return { ok: false, errors: ['payload_invalid'], value: {} };
  let kind = 'service';
  if (payload.kind !== undefined) {
    if (typeof payload.kind === 'string' && payload.kind.trim()) {
      kind = payload.kind.trim();
    } else errors.push('kind_invalid');
  }
  if (!RECORD_KINDS.includes(kind)) errors.push('kind_invalid');
  let date = parseDateOnly(payload.date);
  if (payload.date !== undefined && payload.date !== null && payload.date !== '' && !date) {
    errors.push('date_invalid');
  }
  if (!date) date = todayOnly(nowMs);
  if (dateMs(date) > dateMs(todayOnly(nowMs)) + 86400_000) errors.push('date_in_future');
  const title = typeof payload.title === 'string'
    ? cleanText(payload.title).trim().slice(0, 160) : '';
  if (payload.title !== undefined && typeof payload.title !== 'string') errors.push('title_invalid');
  if (typeof payload.title === 'string' && BAD_CHARS.test(payload.title)) errors.push('title_invalid');
  if (kind !== 'mileage' && !title) errors.push('title_required');
  if (payload.notes !== undefined && payload.notes !== null &&
      (typeof payload.notes !== 'string' || BAD_CHARS.test(payload.notes))) {
    errors.push('notes_invalid');
  }
  const mileage = cleanNumber(payload.mileage_km, 0, 5_000_000, true);
  if (mileage === undefined) errors.push('mileage_km_invalid');
  const cost = cleanNumber(payload.cost, 0, 100_000_000);
  if (cost === undefined) errors.push('cost_invalid');
  const receipt = cleanUrl(payload.receipt_url);
  if (receipt === undefined) errors.push('receipt_url_invalid');
  let severity = null;
  if (kind === 'accident') {
    if (payload.severity === undefined || payload.severity === null) {
      severity = 'minor';
    } else if (ACCIDENT_SEVERITIES.includes(payload.severity)) {
      severity = payload.severity;
    } else errors.push('severity_invalid'); // never downgrade to minor
  }
  if (payload.currency !== undefined && payload.currency !== null &&
      (typeof payload.currency !== 'string' ||
       !/^[A-Za-z]{3,8}$/.test(payload.currency.trim()))) {
    errors.push('currency_invalid');
  }
  const clientId = typeof payload.client_record_id === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{7,99}$/.test(payload.client_record_id.trim())
    ? payload.client_record_id.trim() : null;
  if (payload.client_record_id !== undefined && payload.client_record_id !== null &&
      clientId === null) errors.push('client_record_id_invalid');
  return {
    ok: errors.length === 0,
    errors: [...new Set(errors)],
    value: {
      kind, date, title,
      notes: typeof payload.notes === 'string'
        ? cleanText(payload.notes).trim().slice(0, 2000) || null : null,
      mileage_km: mileage ?? null, cost: cost ?? null,
      currency: typeof payload.currency === 'string' &&
        /^[A-Za-z]{3,8}$/.test(payload.currency.trim())
        ? payload.currency.trim() : null,
      receipt_url: receipt ?? null, severity, client_id: clientId,
    },
  };
}

export function carDocumentStatus(documents, nowMs = Date.now()) {
  try { return carDocumentStatusImpl(documents, safeNow(nowMs)); }
  catch {
    return Object.fromEntries(DOCUMENT_KEYS.map((k) =>
      [k, { expiry: null, status: 'unknown', days_left: null }]));
  }
}
function carDocumentStatusImpl(documents, nowMs) {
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
  if (!isPlainObject(car)) return [];
  nowMs = safeNow(nowMs);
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
  const target = finiteNum(car.next_service_mileage_km);
  const current = finiteNum(car.mileage_km);
  if (target !== null && target > 0 && current !== null && current >= 0 &&
      current >= target - 1000) {
    out.push({ type: 'service_mileage',
      status: current >= target ? 'expired' : 'expiring',
      target_km: target, mileage_km: current });
  }
  return out;
}

/** Owner-reported summary. Never labelled verified/inspected. */
export function carSummary(car, records, nowMs = Date.now()) {
  if (!isPlainObject(car)) car = {};
  nowMs = safeNow(nowMs);
  const rows = (Array.isArray(records) ? records : []).filter(isPlainObject);
  const services = rows.filter((r) => r.kind === 'service' || r.kind === 'repair');
  const accidents = rows.filter((r) => r.kind === 'accident');
  const lastService = services.map((r) => parseDateOnly(r.date))
    .filter(Boolean).sort().at(-1) ?? null;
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
    mileage_km: finiteNum(car.mileage_km),
  };
}

export function carRecordView(row) {
  if (!isPlainObject(row)) return null;
  return {
    id: strOrNull(row.id) ?? finiteNum(row.id), kind: strOrNull(row.kind),
    date: parseDateOnly(row.record_date ?? row.date),
    title: strOrNull(row.title), notes: strOrNull(row.notes),
    mileage_km: finiteNum(row.mileage_km), cost: finiteNum(row.cost),
    currency: strOrNull(row.currency),
    receipt_url: urlOk(row.receipt_url),
    severity: ACCIDENT_SEVERITIES.includes(row.severity) ? row.severity : null,
    created_at: iso(row.created_at),
  };
}

function carBaseView(car, records, nowMs) {
  const docsIn = isPlainObject(car.documents) ? car.documents : {};
  const documents = {};
  for (const key of DOCUMENT_KEYS) {
    if (!has(docsIn, key)) continue;
    const entry = docsIn[key];
    documents[key] = {
      expiry: parseDateOnly(isPlainObject(entry) ? entry.expiry : entry),
    };
  }
  return {
    id: strOrNull(car.id) ?? finiteNum(car.id),
    user_id: strOrNull(car.user_id), country_code: strOrNull(car.country_code),
    brand: strOrNull(car.brand), model: strOrNull(car.model),
    trim: strOrNull(car.trim),
    year: finiteNum(car.year), color: strOrNull(car.color),
    nickname: strOrNull(car.nickname),
    photo_url: urlOk(car.photo_url),
    mileage_km: finiteNum(car.mileage_km),
    transmission: strOrNull(car.transmission),
    fuel_type: strOrNull(car.fuel_type),
    documents,
    documents_status: carDocumentStatus(car.documents, nowMs),
    next_service_date: parseDateOnly(car.next_service_date),
    next_service_mileage_km: finiteNum(car.next_service_mileage_km),
    listing_id: strOrNull(car.listing_id) ?? finiteNum(car.listing_id),
    reminders: carReminders(car, nowMs),
    summary: carSummary(car, records, nowMs),
    created_at: iso(car.created_at), updated_at: iso(car.updated_at),
  };
}

/** Full owner view: plate/VIN + records (owner only). share.token is
 * the raw token ONLY in the mint/rotate response (transient injection);
 * at rest only its SHA-256 hash exists, so other owner views show null. */
export function carOwnerView(car, records, nowMs = Date.now()) {
  if (!isPlainObject(car)) return null;
  nowMs = safeNow(nowMs);
  const rows = (Array.isArray(records) ? records : []).filter(isPlainObject);
  const sorted = [...rows].sort((a, b) =>
    String(parseDateOnly(b.record_date ?? b.date) ?? '')
      .localeCompare(String(parseDateOnly(a.record_date ?? a.date) ?? '')));
  const shareOn = car.share_enabled === 1 || car.share_enabled === true;
  return {
    ...carBaseView(car, rows, nowMs),
    plate: strOrNull(car.plate), vin: strOrNull(car.vin),
    share: {
      enabled: shareOn,
      expires_at: shareOn ? iso(car.share_expires_at) : null,
      token: shareOn ? strOrNull(car.share_token) : null,
    },
    records: sorted.map(carRecordView),
  };
}

/** List view: no records, plate, VIN or share token ever. */
export function carSummaryView(car, records, nowMs = Date.now()) {
  if (!isPlainObject(car)) return null;
  const rows = (Array.isArray(records) ? records : []).filter(isPlainObject);
  const view = carBaseView(car, rows, safeNow(nowMs));
  return {
    ...view,
    share: { enabled: car.share_enabled === 1 || car.share_enabled === true,
      expires_at: (car.share_enabled === 1 || car.share_enabled === true) ? iso(car.share_expires_at) : null },
    records_count: view.summary.records_count,
  };
}

export function carMedia(car, records) {
  const urls = [];
  if (isPlainObject(car) && urlOk(car.photo_url)) urls.push(urlOk(car.photo_url));
  for (const record of Array.isArray(records) ? records : []) {
    if (isPlainObject(record) && urlOk(record.receipt_url)) {
      urls.push(urlOk(record.receipt_url));
    }
  }
  return { images: [...new Set(urls)], videos: [], models: [] };
}

/** Sell-from-file draft payload. Plate/VIN deliberately absent. */
export function sellDraftPayload(car, records, nowMs = Date.now()) {
  if (!isPlainObject(car)) return null;
  nowMs = safeNow(nowMs);
  const s = carSummary(car, records, nowMs);
  const year = finiteNum(car.year);
  const title = [strOrNull(car.brand), strOrNull(car.model),
    strOrNull(car.trim), year ? String(year) : '']
    .filter(Boolean).join(' ').trim().slice(0, 120);
  const lines = [];
  if (s.service_records_count) {
    lines.push(`سجل صيانة موثق من المالك: ${s.service_records_count} سجل` +
      (s.last_service_date ? `، آخر صيانة ${s.last_service_date}` : ''));
  }
  lines.push('حوادث مسجلة من المالك: ' +
    (s.accidents_count === 0 ? 'لا يوجد' : String(s.accidents_count)));
  const custom = {
    brand: strOrNull(car.brand), model: strOrNull(car.model),
    trim: strOrNull(car.trim),
    year, kilometers: finiteNum(car.mileage_km),
    transmission: strOrNull(car.transmission),
    fuel_type: strOrNull(car.fuel_type),
    color: strOrNull(car.color),
    service_history: s.service_records_count >= 3 ? 'documented'
      : s.service_records_count ? 'partial' : 'none',
    accident_history: s.accident_history,
    inspection_status: s.documents.inspection.status === 'valid' ? 'recent'
      : s.documents.inspection.status === 'expired' ? 'expired' : null,
    car_file_id: strOrNull(car.id) ?? finiteNum(car.id),
  };
  for (const key of Object.keys(custom)) {
    if (custom[key] === null || custom[key] === undefined) delete custom[key];
  }
  return {
    title, description: lines.join('\n'),
    category: 'cars', subcategory: 'cars_used',
    custom_fields: custom,
    images: urlOk(car.photo_url) ? [urlOk(car.photo_url)] : [],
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
  // S32b giveaway block (kind/condition/pickup_only/no_resale_pledge);
  // validated for real at publish by the giveaway gate.
  'giveaway',
  // Seller-supplied WebVTT caption tracks aligned with videos[].
  'video_captions', 'captions_url',
];
const DRAFT_STR_CAPS = {
  title: 200, description: 5000, currency: 16, currency_code: 16,
  category: 80, subcategory: 80, category_id: 128, region_id: 120,
  city_id: 120, district_id: 120, location_id: 120, city: 200,
  district: 200, region: 200, contact_phone: 40,
  contact_phone_source: 16, post_type: 32, listing_format: 16,
  price_type: 16, condition: 16, step: 64, listing_mode: 16,
  min_offer_visibility: 16,
};
const POST_TYPE_VALUES = ['offer', 'request', 'seeker', 'lost_item', 'found_item'];
const MAX_CUSTOM_FIELDS_BYTES = 8192;

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// JSON-safe deep copy: drops $-keys, dotted keys, prototype keys and
// full identifiers (vin/imei, any depth/case -- publish-time only,
// never autosaved). Returns undefined for anything not JSON-safe
// (BigInt/Symbol/function/class instance), circular, too deep or
// too many nodes, instead of throwing or recursing forever.
function sanitizeJson(value, depth = 0, seen = new Set(), budget = { n: 10000 }) {
  if (value === null || typeof value === 'boolean' ||
      typeof value === 'string') return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (depth > 20 || budget.n-- <= 0) return undefined;
  if (Array.isArray(value)) {
    if (seen.has(value)) return undefined;
    seen.add(value);
    const out = [];
    for (const entry of value) {
      const cleaned = sanitizeJson(entry, depth + 1, seen, budget);
      if (cleaned === undefined) { seen.delete(value); return undefined; }
      out.push(cleaned);
    }
    seen.delete(value);
    return out;
  }
  if (isPlainObject(value) &&
      (Object.getPrototypeOf(value) === Object.prototype ||
       Object.getPrototypeOf(value) === null)) {
    if (seen.has(value)) return undefined;
    seen.add(value);
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      const low = key.toLowerCase();
      if (key.includes('$') || key.includes('.') ||
          UNSAFE_KEYS.has(key) || low === 'vin' || low === 'imei') continue;
      const cleaned = sanitizeJson(entry, depth + 1, seen, budget);
      if (cleaned === undefined) { seen.delete(value); return undefined; }
      out[key] = cleaned;
    }
    seen.delete(value);
    return out;
  }
  return undefined;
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
  try { return sanitizeDraftPayloadImpl(payload); }
  catch { return { ok: false, errors: ['payload_invalid'], value: {} }; }
}
function sanitizeDraftPayloadImpl(payload) {
  const errors = [];
  if (!isPlainObject(payload)) return { ok: false, errors: ['payload_invalid'], value: {} };
  if (![null, undefined, 'standard', 'auction', 'story'].includes(payload.listing_format)) {
    errors.push('listing_format_invalid');
  }
  if (payload.post_type !== null && payload.post_type !== undefined &&
      !POST_TYPE_VALUES.includes(payload.post_type)) {
    errors.push('post_type_invalid');
  }
  if (![null, undefined, 'standard', 'barter', 'rental'].includes(payload.listing_mode)) {
    errors.push('listing_mode_invalid');
  }
  if (![null, undefined, 'public', 'hidden', 'private'].includes(payload.min_offer_visibility)) {
    errors.push('min_offer_visibility_invalid');
  }
  const value = {};
  for (const field of DRAFT_FIELDS) {
    if (!has(payload, field)) continue;
    const raw = payload[field];
    if (field in DRAFT_STR_CAPS) {
      if (raw === null) value[field] = null;
      else if (typeof raw === 'string' && !BAD_CHARS.test(raw)) {
        value[field] = cleanText(raw).slice(0, DRAFT_STR_CAPS[field]);
      } else errors.push(`${field}_invalid`);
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
      const cleaned = Array.isArray(raw) && raw.length <= cap
        ? raw.map((u) => cleanUrl(u)) : null;
      if (!cleaned || cleaned.some((u) => typeof u !== 'string')) {
        errors.push(`${field}_invalid`);
      } else value[field] = cleaned;
    } else if (['barter', 'rental_terms', 'short_video', 'defects_declaration',
      'custom_fields', 'attrs', 'ai_state', 'giveaway'].includes(field)) {
      if (raw === null && field !== 'custom_fields' && field !== 'attrs') {
        value[field] = null;
        continue;
      }
      if (!isPlainObject(raw)) {
        errors.push(`${field}_invalid`);
        continue;
      }
      const cleaned = sanitizeJson(raw);
      if (cleaned === undefined) {
        errors.push(`${field}_invalid`);
        continue;
      }
      const cap = field === 'ai_state' ? 64 * 1024
        : ['barter', 'rental_terms', 'short_video'].includes(field)
          ? 8192 : MAX_CUSTOM_FIELDS_BYTES;
      if (JSON.stringify(cleaned).length > cap) errors.push(`${field}_too_large`);
      else value[field] = cleaned;
    } else if (field === 'lat' || field === 'lng') {
      const bound = field === 'lat' ? 90 : 180;
      if (raw === null) value[field] = null;
      else if (typeof raw === 'number' && Number.isFinite(raw) &&
               raw >= -bound && raw <= bound) value[field] = raw;
      else errors.push(`${field}_invalid`);
    } else if (field === 'video_captions') {
      if (raw === null) value[field] = null;
      else if (Array.isArray(raw) && raw.length <= 5
          && raw.every((v) => v === null || v === ''
            || sanitizeCaptionUrl(v))) {
        value[field] = sanitizeVideoCaptions(raw);
      } else errors.push('video_captions_invalid');
    } else if (field === 'captions_url') {
      if (raw === null || raw === '') value[field] = null;
      else if (sanitizeCaptionUrl(raw)) value[field] = sanitizeCaptionUrl(raw);
      else errors.push('captions_url_invalid');
    } else if (field === 'show_phone' || field === 'contact_hidden') {
      const parsed = strictBool(raw);
      if (parsed === undefined) errors.push(`${field}_invalid`);
      else value[field] = parsed;
    }
  }
  if (typeof value.price === 'number' &&
      Number.isInteger(value.price_minor) &&
      Math.round(value.price * 100) !== value.price_minor &&
      Math.round(value.price * 1000) !== value.price_minor) {
    errors.push('price_invalid');
  }
  if (value.min_offer_visibility === 'private') {
    value.min_offer_visibility = 'hidden';
  }
  // Drafts autosave mid-typing: a partial number (dial code only,
  // first digits) must save; publish validates the full number.
  // The old {5,38} floor made choosing "other phone" (prefilled
  // "+966") fail every autosave with a draft error.
  if (typeof value.contact_phone === 'string' && value.contact_phone.trim() &&
      !/^\+?[0-9][0-9\s-]{0,38}$/.test(value.contact_phone.trim())) {
    errors.push('contact_phone_invalid');
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)], value };
}

export function draftView(row) {
  if (!isPlainObject(row)) return null;
  let payload = {};
  try {
    payload = typeof row.payload_json === 'string'
      ? JSON.parse(row.payload_json) : {};
  } catch { payload = {}; }
  if (!isPlainObject(payload)) payload = {};
  // Row identity/ownership/country/status fields always win over
  // anything autosaved in the stored payload (key order preserved).
  const view = {
    id: row.id, user_id: row.user_id, country_code: row.country_code,
    kind: row.kind, listing_id: row.listing_id ?? null,
    client_draft_id: row.client_draft_id ?? null,
    status: row.status, version: row.version,
  };
  const reserved = new Set([...Object.keys(view), 'publish_key',
    'published_listing_id', 'publishing_started_at',
    'base_listing_updated_at', 'last_publish_error', 'created_at',
    'updated_at', 'expires_at', 'abandoned_reminded_at']);
  for (const [key, entry] of Object.entries(payload)) {
    if (!reserved.has(key) && !UNSAFE_KEYS.has(key)) view[key] = entry;
  }
  // Backend listing_drafts serialize always carries the payload
  // title/category keys (null until set) and
  // abandoned_reminded_at (None on create, stamped by the
  // abandoned-draft nudge; D1 listing_drafts has no such column
  // yet, so the honest value here is null, never a payload spoof).
  if (!('title' in view)) view.title = null;
  if (!('category' in view)) view.category = null;
  return {
    ...view,
    abandoned_reminded_at: null,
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
  if (!isPlainObject(row) || !validMs(nowMs)) return true;
  if (row.status === 'publishing' && validMs(row.publishing_started_at) &&
      row.publishing_started_at <= nowMs &&
      nowMs < row.publishing_started_at + DRAFT_PUBLISH_LEASE_MS) return false;
  return !validMs(row.expires_at) || row.expires_at <= nowMs;
}

// ---------------------------------------------------------------------------
// Possession renewals / price-drop schedules (read views)
// ---------------------------------------------------------------------------
export function possessionRenewalState(badgeExpiresAtMs, nowMs = Date.now()) {
  if (!validMs(badgeExpiresAtMs) || badgeExpiresAtMs <= 0) {
    return { state: 'none', renewal_due: true, badge_expires_at: null };
  }
  if (!validMs(nowMs)) {
    return { state: 'none', renewal_due: true,
      badge_expires_at: iso(badgeExpiresAtMs) };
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
  if (!isPlainObject(row)) return null;
  let drops = [];
  try {
    drops = typeof row.drops_json === 'string'
      ? JSON.parse(row.drops_json) : [];
  } catch { drops = []; }
  if (!Array.isArray(drops)) drops = [];
  drops = drops.filter(isPlainObject).slice(0, 100);
  const pct = finiteNum(row.pct);
  const interval = finiteNum(row.interval_days);
  const pctOk = pct !== null && pct > 0 && pct <= 100 ? pct : null;
  const intervalOk = interval !== null && Number.isInteger(interval) &&
    interval >= 1 && interval <= 365 ? interval : null;
  const floorMinor = Number.isInteger(row.floor_price_minor) &&
    row.floor_price_minor >= 0 ? row.floor_price_minor : null;
  const active = row.status === 'active' && pctOk !== null &&
    intervalOk !== null;
  return {
    id: strOrNull(row.id) ?? finiteNum(row.id),
    listing_id: strOrNull(row.listing_id) ?? finiteNum(row.listing_id),
    country_code: strOrNull(row.country_code),
    pct: pctOk, interval_days: intervalOk,
    floor_price: minorToMajor(floorMinor, row.country_code),
    floor_price_minor: floorMinor,
    status: strOrNull(row.status), pause_reason: strOrNull(row.pause_reason),
    next_drop_at: iso(row.next_drop_at), drops,
    label: active
      ? { auto_price_drop: true, pct: pctOk, interval_days: intervalOk }
      : null,
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
}

// ---------------------------------------------------------------------------
// Search event / storefront / vacation
// ---------------------------------------------------------------------------
export function validateSearchEvent(body) {
  try { return validateSearchEventImpl(body); }
  catch { return { ok: false, errors: ['body_invalid'], value: {} }; }
}
function validateSearchEventImpl(body) {
  const errors = [];
  if (!isPlainObject(body)) return { ok: false, errors: ['body_invalid'], value: {} };
  for (const [field, cap] of [['query', 200], ['category', 80], ['city', 200]]) {
    if (body[field] !== undefined && body[field] !== null &&
        (typeof body[field] !== 'string' || BAD_CHARS.test(body[field]))) {
      errors.push(`${field}_invalid`);
    }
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
      query: typeof body.query === 'string' && !BAD_CHARS.test(body.query)
        ? cleanText(body.query).trim().slice(0, 200) : '',
      category: typeof body.category === 'string' && !BAD_CHARS.test(body.category)
        ? cleanText(body.category).trim().slice(0, 80) : '',
      city: typeof body.city === 'string' && !BAD_CHARS.test(body.city)
        ? cleanText(body.city).trim().slice(0, 200) : '',
      results_count: resultsCount,
    },
  };
}

// Fold before scanning: NFKC + Arabic-Indic digits (normalizeArabic),
// every other Unicode decimal-digit block, unicode dots and Cyrillic/
// Greek lookalikes, so a phone/link cannot hide behind script tricks.
const DIGIT_BLOCKS = [0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6,
  0x0c66, 0x0ce6, 0x0d66, 0x0de6, 0x0e50, 0x0ed0, 0x0f20, 0x1040,
  0x17e0, 0x1810, 0x1946, 0x19d0, 0x1a80, 0x1a90, 0x1b50, 0x1bb0,
  0x1c40, 0x1c50, 0xa620, 0xa8d0, 0xa900, 0xa9d0, 0xa9f0, 0xaa50,
  0xabf0];
const CONFUSABLES = {
  '\u0430': 'a', '\u0435': 'e', '\u043e': 'o', '\u0440': 'p',
  '\u0441': 'c', '\u0445': 'x', '\u0443': 'y', '\u0456': 'i',
  '\u0458': 'j', '\u0455': 's', '\u04bb': 'h', '\u03b1': 'a',
  '\u03bf': 'o', '\u03c1': 'p', '\u03c4': 't', '\u03bd': 'v',
};
function foldScan(text) {
  return normalizeArabic(text)
    .replace(/\p{Nd}/gu, (d) => {
      const cp = d.codePointAt(0);
      if (cp >= 0x30 && cp <= 0x39) return d;
      for (const start of DIGIT_BLOCKS) {
        if (cp >= start && cp <= start + 9) return String(cp - start);
      }
      return d;
    })
    .replace(/[\u3002\uff0e\uff61\u2024]/g, '.')
    .replace(/[\u0430\u0435\u043e\u0440\u0441\u0445\u0443\u0456\u0458\u0455\u04bb\u03b1\u03bf\u03c1\u03c4\u03bd]/g,
      (c) => CONFUSABLES[c] ?? c);
}
const PHONE_SCAN = /\+?\d(?:[\s\-./_(),:|*]*\d){7,}/;
const CONTACT_PATTERN = new RegExp(
  PHONE_SCAN.source +
  '|[^\\s@]+@[^\\s@]+\\.[^\\s@]+' +
  '|(?:https?|hxxps?):\\/\\/|www\\.|javascript:|data:text' +
  '|\\b[a-z0-9][a-z0-9-]*\\.(?:com|net|org|me|io|co|eg|sa|ae|kw|qa|bh|om|info|biz|online|site|store|link|ly|gl|be|app|dev)\\b',
  'i');
export const containsContact = (text) =>
  typeof text === 'string' && CONTACT_PATTERN.test(foldScan(text));
export const maskContact = (text) => {
  if (typeof text !== 'string') return '';
  const masked = text
    .replace(/\+?\p{Nd}(?:[\s\-./_(),:|*]*\p{Nd}){7,}/gu, '***')
    .replace(/[^\s@]+@[^\s@]+[\u3002\uff0e\uff61.][^\s@]+/g, '***')
    .replace(/(?:https?|hxxps?):\/\/\S+/gi, '***')
    .replace(/\bwww[\u3002\uff0e\uff61.]\S+/gi, '***')
    .replace(/\b[a-z0-9][a-z0-9-]*[\u3002\uff0e\uff61.](?:com|net|org|me|io|co|eg|sa|ae|kw|qa|bh|om|info|biz|online|site|store|link|ly|gl|be|app|dev)\b(?:\/\S*)?/gi,
      '***');
  // Homoglyph/invisible tricks the literal patterns cannot rewrite:
  // fail closed rather than leak the contact.
  return containsContact(masked) ? '***' : masked;
};

export function storefrontSlug(name, userId) {
  const safeStr = (v) =>
    typeof v === 'string' || typeof v === 'number' ||
    typeof v === 'bigint' ? String(v) : '';
  let slug = '';
  try {
    slug = normalizeArabic(safeStr(name))
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80)
      .replace(/-+$/g, '');
  } catch { slug = ''; }
  return slug || `store-${safeStr(userId).slice(0, 8)}`;
}

// --- U-005 unified store hours -------------------------------------------
// ONE schema on every surface (web/mobile editors, Workers, legacy
// backend): flat day keys sat..fri, each {closed, open, close} with
// strict HH:MM (00:00-23:59); close <= open means overnight (e.g.
// 18:00-02:00), open === close is invalid (never a fake 24h). An
// optional free-text note (<=200, contact info rejected on write and
// masked on public read) rides along; legacy {text} from the old web
// free-text field is read as the note and rewritten as note on save.
export const STORE_DAYS = Object.freeze(
  ['sat', 'sun', 'mon', 'tue', 'wed', 'thu', 'fri']);
const STORE_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isStoreTime = (v) =>
  typeof v === 'string' && STORE_TIME_RE.test(v);

/**
 * normalizeBusinessHours(raw, {strict}) -> {ok, value}
 * strict (write path): unknown keys / partial days / bad times /
 * contact-bearing note fail closed. Lenient (public read): salvage
 * valid days only, mask the note, never throw, null when empty.
 */
export function normalizeBusinessHours(raw, options = {}) {
  const strict = isPlainObject(options) && options.strict === true;
  try {
    let hours = raw;
    if (typeof hours === 'string') {
      try { hours = JSON.parse(hours); } catch { hours = null; }
    }
    if (!isPlainObject(hours)) {
      return strict && raw !== null && raw !== undefined
        ? { ok: false, value: null } : { ok: true, value: null };
    }
    if (Object.keys(hours).length > 14 ||
        JSON.stringify(hours).length > 4000) {
      return strict ? { ok: false, value: null } : { ok: true, value: null };
    }
    const out = {};
    let ok = true;
    for (const [key, entry] of Object.entries(hours)) {
      if (key === 'note' || key === 'text') {
        if (typeof entry !== 'string') { ok = false; continue; }
        const note = cleanText(entry).trim().slice(0, 200);
        if (!note) continue;
        if (strict && (BAD_CHARS.test(entry) || containsContact(note))) {
          ok = false; continue;
        }
        // note beats legacy text regardless of key order.
        if (key === 'note' || !out.note) {
          out.note = strict ? note : maskContact(note);
        }
        continue;
      }
      if (!STORE_DAYS.includes(key)) { ok = false; continue; }
      if (!isPlainObject(entry)) { ok = false; continue; }
      for (const k of Object.keys(entry)) {
        if (!['closed', 'open', 'close'].includes(k)) ok = false;
      }
      const closed = entry.closed;
      if (closed !== undefined && typeof closed !== 'boolean') {
        ok = false; continue;
      }
      if (closed === true) {
        // A closed day keeps no times: one truth, no stale hours.
        out[key] = { closed: true };
        continue;
      }
      let { open, close } = entry;
      if (!strict) {
        // Legacy rows may carry H:MM; pad on public read (write
        // stays strict HH:MM — both editors emit padded times).
        const pad = (v) => (typeof v === 'string' &&
          /^([01]?\d|2[0-3]):[0-5]\d$/.test(v)
          ? v.padStart(5, '0') : v);
        open = pad(open); close = pad(close);
      }
      if (open === undefined && close === undefined &&
          closed === undefined) {
        ok = false; continue; // empty day object carries no truth
      }
      if (!isStoreTime(open) || !isStoreTime(close) || open === close) {
        ok = false; continue;
      }
      out[key] = { closed: false, open, close };
    }
    if (strict && !ok) return { ok: false, value: null };
    return { ok: true, value: Object.keys(out).length ? out : null };
  } catch {
    return strict ? { ok: false, value: null } : { ok: true, value: null };
  }
}

/** Partial storefront update validation (legacy StorefrontUpdateIn). */
export function validateStorefrontInput(body) {
  try { return validateStorefrontInputImpl(body); }
  catch { return { ok: false, errors: ['body_invalid'], value: {} }; }
}
function validateStorefrontInputImpl(body) {
  const errors = [];
  const value = {};
  if (!isPlainObject(body)) return { ok: false, errors: ['body_invalid'], value };
  if (has(body, 'store_name')) {
    if (body.store_name !== null &&
        (typeof body.store_name !== 'string' ||
         BAD_CHARS.test(body.store_name))) {
      errors.push('store_name_invalid');
    } else {
      value.store_name = cleanText(body.store_name ?? '').trim().slice(0, 100);
    }
  }
  if (has(body, 'store_description')) {
    if (body.store_description !== null &&
        (typeof body.store_description !== 'string' ||
         BAD_CHARS.test(body.store_description))) {
      errors.push('store_description_invalid');
    } else {
      value.store_description =
        cleanText(body.store_description ?? '').trim().slice(0, 1000);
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
    else {
      const norm = normalizeBusinessHours(hours, { strict: true });
      if (!norm.ok) errors.push('business_hours_invalid');
      else value.business_hours = norm.value ?? {};
    }
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)], value };
}

export function storefrontView(row) {
  if (!isPlainObject(row)) return null;
  const hours = normalizeBusinessHours(row.business_hours_json).value ?? {};
  const httpsOnly = (v) => {
    const cleaned = cleanUrl(v, 500);
    return typeof cleaned === 'string' &&
      cleaned.toLowerCase().startsWith('https://') ? cleaned : null;
  };
  return {
    store_name: strOrNull(row.store_name),
    store_slug: strOrNull(row.store_slug),
    store_description: strOrNull(row.store_description),
    store_logo: httpsOnly(row.store_logo),
    store_cover: httpsOnly(row.store_cover),
    business_hours: hours,
    country_code: strOrNull(row.country_code),
    updated_at: iso(row.updated_at),
  };
}

/** Legacy validate_vacation: >1h ahead, <=90 days, real timestamp. */
export function validateVacationInput(body, nowMs = Date.now()) {
  try { return validateVacationInputImpl(body, nowMs); }
  catch { return { ok: false, errors: ['body_invalid'], value: {} }; }
}
function validateVacationInputImpl(body, nowMs) {
  const errors = [];
  if (!isPlainObject(body)) return { ok: false, errors: ['body_invalid'], value: {} };
  let endsAt = null;
  const isoMatch = typeof body.ends_at === 'string'
    ? body.ends_at.match(
        /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})$/)
    : null;
  if (!validMs(nowMs) || !isoMatch || !parseDateOnly(isoMatch[1])) {
    errors.push('ends_at_invalid');
  } else {
    const parsed = Date.parse(body.ends_at);
    if (!Number.isFinite(parsed)) errors.push('ends_at_invalid');
    else if (parsed <= nowMs + 3600_000) errors.push('ends_at_too_soon');
    else if (parsed > nowMs + VACATION_MAX_DAYS * 86400_000) errors.push('ends_at_too_far');
    else endsAt = parsed;
  }
  if (body.message !== undefined && body.message !== null &&
      (typeof body.message !== 'string' || body.message.length > 200 ||
       BAD_CHARS.test(body.message))) {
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
  return Boolean(isPlainObject(row) &&
    (row.active === 1 || row.active === true) &&
    validMs(row.ends_at) && validMs(nowMs) && row.ends_at > nowMs);
}

export function vacationView(row, country, nowMs = Date.now()) {
  const active = vacationActive(row, nowMs);
  const paused = isPlainObject(row) && Number.isInteger(row.paused_count) &&
    row.paused_count >= 0 ? row.paused_count : 0;
  return {
    country_code: strOrNull(country), active,
    starts_at: active ? iso(row.starts_at) : null,
    ends_at: active ? iso(row.ends_at) : null,
    message: active && typeof row.message === 'string'
      ? maskContact(row.message) : '',
    pause_notifications: isPlainObject(row)
      ? row.pause_notifications === 1 || row.pause_notifications === true
      : true,
    paused_listings: active ? paused : 0,
  };
}
