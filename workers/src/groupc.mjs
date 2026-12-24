// Phase 2 remainder group C pure logic: seller auto-reply / bulk import /
// showcase / scheduled renew / analytics series, response-time and
// price-badge statistics, deterministic AI-input validation, meta
// catalogs + taxonomy legacy map + lifecycle, location views, search
// helpers, real-estate unit grouping and car-report shaping.
//
// Reference data at the bottom (car/phone catalogs, taxonomy catalogs,
// legacy map) is extracted verbatim from the legacy backend
// (backend/catalogs.py + backend/taxonomy.py, 2026-12-21) -- it is the
// same curated catalog data the legacy /api/meta/* routes serve, not
// invented entries. Everything derived here is computed from real rows
// passed in; thin samples answer null, never a fabricated number.
import { normalizeArabic, tokenize } from './logic.mjs';
import { SYNONYM_GROUPS } from './listings.mjs';

export const AUTO_REPLY_MAX = 500;
export const BULK_MAX_ROWS = 200;
export const BULK_MAX_TEXT = 2_000_000;
export const MAX_SEARCH_LOCATIONS = 10;
export const SHOWCASE_MAX_LISTINGS = 10;
export const SHOWCASE_DAYS = 7;
export const SHOWCASE_COIN_COST = 150;
export const LOCATE_MAX_KM = 150;


const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// Batch-1 malformed-input hardening (2026-12-22): every export below
// fails closed on wrong types, throwing getters, invisible/bidi text
// and unbounded work instead of throwing or passing junk through.
// Bidi controls, ZWSP, word joiner, BOM and C0/C1 controls are
// stripped from display text; ZWNJ/ZWJ are kept there (legitimate in
// Arabic-script words) but stripped from identifiers, where a purely
// invisible value must never count as present.
const STRIP_DISPLAY = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u2060\ufeff\u202a-\u202e\u2066-\u2069]/g;
const STRIP_ID = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2060\ufeff\u202a-\u202e\u2066-\u2069]/g;
const HAS_INVISIBLE = /[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2060\ufeff\u202a-\u202e\u2066-\u2069]/;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_SCAN = 1_000_000;

export function cleanText(value, limit) {
  const cap = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100_000) : 0;
  if (cap === 0) return '';
  let text;
  if (typeof value === 'string') text = value;
  else if (typeof value === 'number' && Number.isFinite(value)) text = String(value);
  else if (typeof value === 'bigint') text = String(value).slice(0, 64);
  else return '';
  return text.slice(0, MAX_SCAN).replace(STRIP_DISPLAY, '')
    .replace(/\s+/g, ' ').trim().slice(0, cap);
}
function idText(value, limit) {
  return cleanText(value, limit).replace(STRIP_ID, '');
}
function visibleLength(text) {
  return text.slice(0, 100_000).replace(STRIP_ID, '').trim().length;
}
function num(value) {
  // Decimal only: hex, Infinity, arrays, booleans and objects with a
  // valueOf coercion are not prices.
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.replaceAll(',', '').trim();
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

// --- Seller auto-reply (opt-in only, template is seller-approved) ------
export function validateAutoReply(body) {
  try {
    if (!isPlainObject(body)) return { error: 'body_invalid' };
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
      return { error: 'enabled_invalid' };
    }
    if (body.template !== undefined && typeof body.template !== 'string') {
      return { error: 'template_invalid' };
    }
    const enabled = body.enabled === true;
    const template = String(body.template ?? '').slice(0, MAX_SCAN)
      .replace(STRIP_DISPLAY, '').trim();
    if (template.length > AUTO_REPLY_MAX) return { error: 'template_too_long' };
    if (enabled && visibleLength(template) < 5) return { error: 'template_too_short' };
    return { value: { enabled, template } };
  } catch { return { error: 'body_invalid' }; }
}

/** Render {title}/{price}/{city}; unknown tokens are stripped, never
 *  left as raw placeholders in a buyer-facing message. */
export function renderAutoReply(template, listing = {}) {
  try {
    if (typeof template !== 'string') return '';
    const src = isPlainObject(listing) ? listing : {};
    let price = '';
    if (typeof src.price === 'number' && Number.isFinite(src.price) && src.price >= 0) {
      price = String(src.price);
    } else if (typeof src.price === 'string' && src.price.trim().length <= 32 &&
        num(src.price) !== null && num(src.price) >= 0) {
      price = src.price.trim();
    }
    const values = {
      title: cleanText(src.title, 120),
      price,
      city: cleanText(src.city, 80),
    };
    let out = template.slice(0, AUTO_REPLY_MAX).replace(STRIP_DISPLAY, '');
    for (const [key, value] of Object.entries(values)) {
      // Function replacer: a title containing $& / $' / $$ must stay
      // literal, never act as a replacement pattern.
      out = out.replaceAll(`{${key}}`, () => value);
    }
    out = out.replace(/\{[a-z_]+\}/g, '');
    return out.replace(/\s+/g, ' ').trim().slice(0, AUTO_REPLY_MAX);
  } catch { return ''; }
}

// --- Bulk import feed parsing (CSV / XML / JSON rows, bounded) ---------
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^\ufeff/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
      // Bound work before materialising a million-row feed.
      if (rows.length > BULK_MAX_ROWS + 100) return 'too_many';
    } else field += ch;
  }
  if (quoted) return null;
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const [header, ...data] = rows.filter((r) => r.some((c) => c.trim() !== ''));
  if (!header || !header.some((h) => h.trim() !== '')) return null;
  if (header.length > 100) return null;
  const keys = header.map((h) => h.trim().toLowerCase());
  if (new Set(keys).size !== keys.length) return null;
  for (const key of keys) {
    if (key && (key.length > 64 || DANGEROUS_KEYS.has(key) || HAS_INVISIBLE.test(key))) {
      return null;
    }
  }
  if (data.length > BULK_MAX_ROWS) return 'too_many';
  return data.map((cells) => {
    const out = {};
    keys.forEach((key, i) => { if (key) out[key] = cells[i] ?? ''; });
    return out;
  });
}

function decodeXmlText(text) {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const cp = Number.parseInt(hex, 16);
      return cp >= 32 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const cp = Number(dec);
      return cp >= 32 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseXmlFeed(text) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) return null;
  // Bound the regex scans: a real 200-row feed has far fewer tags.
  if ((text.match(/</g) ?? []).length > 20_000) return null;
  const rows = [];
  const listingRe = /<listing\b[^>]*>([\s\S]*?)<\/listing>/gi;
  let match;
  while ((match = listingRe.exec(text)) !== null) {
    const row = {};
    const childRe = /<([a-zA-Z_][\w.-]*)\b[^>]*>([\s\S]*?)<\/\1>/g;
    let child;
    const inner = match[1];
    // Nested containers (images/custom_fields) are handled by scanning
    // their own children; flat tags are read directly.
    const images = [];
    const custom = {};
    let invalid = false;
    let rest = inner.replace(/<images\b[^>]*>([\s\S]*?)<\/images>/gi, (_m, body) => {
      for (const u of body.matchAll(/<[^>]+>([^<]+)<\/[^>]+>/g)) {
        if (u[1].trim()) images.push(decodeXmlText(u[1].trim()));
      }
      return '';
    }).replace(/<custom_fields\b[^>]*>([\s\S]*?)<\/custom_fields>/gi, (_m, body) => {
      for (const c of body.matchAll(/<([a-zA-Z_][\w.-]*)\b[^>]*>([^<]*)<\/\1>/g)) {
        if (DANGEROUS_KEYS.has(c[1]) || c[1] in custom) invalid = true;
        else custom[c[1]] = decodeXmlText(c[2].trim());
      }
      return '';
    });
    while ((child = childRe.exec(rest)) !== null) {
      const tag = child[1].split(':').pop().toLowerCase();
      if (DANGEROUS_KEYS.has(tag)) { invalid = true; continue; }
      const raw = child[2].trim();
      const isCdata = raw.startsWith('<![CDATA[') && raw.endsWith(']]>');
      if (isCdata || !child[2].includes('<')) {
        if (tag in row) invalid = true;
        else row[tag] = decodeXmlText(raw);
      }
    }
    if (invalid) return null;
    if (images.length) row.images = images;
    if (Object.keys(custom).length) row.custom_fields = custom;
    rows.push(row);
    if (rows.length > BULK_MAX_ROWS) break;
  }
  return rows;
}

/** Exactly one source; every bound is a hard reject, never truncation
 *  that would silently drop dealer rows. */
export function parseBulkFeed(body) {
  try {
    if (!isPlainObject(body)) return { error: 'body_invalid' };
    // A present-but-wrong-typed source is an error, never ignored.
    if (body.csv_text !== undefined && typeof body.csv_text !== 'string') {
      return { error: 'feed_source_invalid' };
    }
    if (body.xml_text !== undefined && typeof body.xml_text !== 'string') {
      return { error: 'feed_source_invalid' };
    }
    const sources = [
      typeof body.csv_text === 'string' && body.csv_text !== '',
      typeof body.xml_text === 'string' && body.xml_text !== '',
      body.rows !== undefined && body.rows !== null,
    ].filter(Boolean).length;
    if (sources !== 1) return { error: 'feed_source_invalid' };
    let rows;
    if (body.rows !== undefined && body.rows !== null) {
      if (!Array.isArray(body.rows)) return { error: 'rows_invalid' };
      if (body.rows.length > BULK_MAX_ROWS) return { error: 'too_many_rows' };
      // Copies, not aliases of caller objects.
      rows = body.rows.map((r) => (isPlainObject(r) ? { ...r } : {}));
    } else if (typeof body.csv_text === 'string' && body.csv_text !== '') {
      if (body.csv_text.length > BULK_MAX_TEXT) return { error: 'csv_too_large' };
      rows = parseCsv(body.csv_text);
      if (rows === 'too_many') return { error: 'too_many_rows' };
      if (rows === null) return { error: 'csv_invalid' };
    } else {
      if (body.xml_text.length > BULK_MAX_TEXT) return { error: 'xml_too_large' };
      rows = parseXmlFeed(body.xml_text);
      if (rows === null || rows.length === 0) return { error: 'xml_invalid' };
    }
    if (rows.length > BULK_MAX_ROWS) return { error: 'too_many_rows' };
    return { rows };
  } catch { return { error: 'body_invalid' }; }
}

function jsonSafeSize(value, depth) {
  // Returns an approximate serialised size, or -1 when the value is
  // not JSON-safe (BigInt/Symbol/function/undefined/circular/deep).
  if (value === null || typeof value === 'boolean') return 5;
  if (typeof value === 'number') return Number.isFinite(value) ? 24 : -1;
  if (typeof value === 'string') return value.length + 2;
  if (depth > 3) return -1;
  if (Array.isArray(value)) {
    let size = 2;
    for (const item of value) {
      const part = jsonSafeSize(item, depth + 1);
      if (part < 0) return -1;
      size += part + 1;
      if (size > 8192) return size;
    }
    return size;
  }
  if (isPlainObject(value)) {
    let size = 2;
    for (const [key, item] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(key) || key.length > 64) return -1;
      const part = jsonSafeSize(item, depth + 1);
      if (part < 0) return -1;
      size += key.length + part + 4;
      if (size > 8192) return size;
    }
    return size;
  }
  return -1;
}

export function validateBulkRow(row, index) {
  const safeIndex = Number.isInteger(index) && index >= 0 ? index : 0;
  try {
    const errors = [];
    const src = isPlainObject(row) ? row : {};
    const action = typeof src.action === 'string'
      ? cleanText(src.action, 20).toLowerCase()
      : (src.action === undefined || src.action === null || src.action === ''
        ? 'upsert' : '');
    if (action !== 'upsert' && action !== 'delete') errors.push('action_invalid');
    const externalId = idText(src.external_id, 80);
    if (!externalId) errors.push('external_id_required');
    if (typeof src.external_id === 'string' && src.external_id.trim().length > 80) {
      errors.push('external_id_too_long');
    }
    const title = cleanText(src.title, 200);
    const description = (typeof src.description === 'string'
      ? src.description.slice(0, 100_000) : '')
      .replace(STRIP_DISPLAY, '').trim().slice(0, 5000);
    const category = idText(src.category, 60).toLowerCase();
    const price = src.price === undefined || src.price === null || src.price === ''
      ? null : num(src.price);
    if (action === 'upsert') {
      if (visibleLength(title) < 4) errors.push('title_too_short');
      if (visibleLength(description) < 5) errors.push('description_too_short');
      if (!category) errors.push('category_required');
    }
    // A present price is validated on delete rows too: it is echoed
    // back in the preview and must never carry junk downstream.
    if (src.price !== undefined && src.price !== null && src.price !== '' &&
        (price === null || price < 0 || price > 1e10)) {
      errors.push('price_invalid');
    }
    let images = src.images ?? [];
    if (typeof images === 'string') {
      images = images.slice(0, 100_000).split(/[|,\s]+/).filter(Boolean);
    }
    if (!Array.isArray(images) || images.length > 30) {
      errors.push('images_invalid');
      images = [];
    } else {
      const clean = [];
      for (const raw of images) {
        const url = typeof raw === 'string' ? raw.trim() : '';
        let ok = false;
        if (url.length <= 2048 && !HAS_INVISIBLE.test(url)) {
          try {
            const parsed = new URL(url);
            ok = (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
              !parsed.username && !parsed.password;
          } catch { ok = false; }
        }
        if (!ok) errors.push('image_url_invalid');
        else if (!clean.includes(url)) clean.push(url);
      }
      images = clean;
    }
    let custom = {};
    if (src.custom_fields !== undefined && !isPlainObject(src.custom_fields)) {
      errors.push('custom_fields_invalid');
    } else if (isPlainObject(src.custom_fields)) {
      custom = { ...src.custom_fields };
    }
    for (const [key, value] of Object.entries(src)) {
      if (key.startsWith('cf_') && value !== null && value !== undefined && value !== '') {
        const name = key.slice(3);
        if (!name || name.length > 64 || DANGEROUS_KEYS.has(name)) {
          errors.push('custom_fields_invalid');
        } else if (!Object.prototype.hasOwnProperty.call(custom, name)) {
          Object.defineProperty(custom, name, {
            value, enumerable: true, writable: true, configurable: true,
          });
        }
      }
    }
    if (Object.keys(custom).length > 50) {
      errors.push('custom_fields_too_large');
      custom = {};
    } else {
      const size = jsonSafeSize(custom, 0);
      if (size < 0) {
        errors.push('custom_fields_invalid');
        custom = {};
      } else if (size > 8192) {
        errors.push('custom_fields_too_large');
        custom = {};
      }
    }
    return {
      index: safeIndex,
      external_id: externalId,
      action,
      title,
      description,
      price,
      category,
      subcategory: idText(src.subcategory, 60).toLowerCase() || null,
      city: idText(src.city, 80) || null,
      district: idText(src.district, 80) || null,
      images,
      custom_fields: custom,
      errors: [...new Set(errors)],
      valid: errors.length === 0,
    };
  } catch {
    return {
      index: safeIndex, external_id: '', action: '', title: '',
      description: '', price: null, category: '', subcategory: null,
      city: null, district: null, images: [], custom_fields: {},
      errors: ['row_invalid'], valid: false,
    };
  }
}

export function bulkPreview(rows) {
  const empty = {
    rows: [], total: 0, valid: 0, invalid: 0, duplicate_external_ids: [],
  };
  if (rows === null || rows === undefined) return empty;
  if (!Array.isArray(rows)) return empty;
  if (rows.length > 1000) {
    return { ...empty, total: rows.length, invalid: rows.length };
  }
  const validated = rows.map((r, i) => validateBulkRow(r, i));
  const seen = new Set();
  const duplicates = [];
  for (const row of validated) {
    if (row.external_id && seen.has(row.external_id)) {
      duplicates.push(row.external_id);
      row.errors.push('external_id_duplicate');
      row.valid = false;
    }
    if (row.external_id) seen.add(row.external_id);
  }
  return {
    rows: validated,
    total: validated.length,
    valid: validated.filter((r) => r.valid).length,
    invalid: validated.filter((r) => !r.valid).length,
    duplicate_external_ids: [...new Set(duplicates)].sort(),
  };
}

// --- Multi-location search parsing --------------------------------------
export function parseMultiLocations(raw) {
  try {
    if (raw === null || raw === undefined) return { places: [] };
    if (typeof raw !== 'string' && !Array.isArray(raw)) {
      return { error: 'locations_invalid' };
    }
    if (typeof raw === 'string' && raw.length > 10_000) {
      return { error: 'location_too_long' };
    }
    if (Array.isArray(raw) && raw.length > 1000) {
      return { error: 'too_many_locations' };
    }
    const parts = Array.isArray(raw) ? raw : raw.split(',');
    const places = [];
    for (const part of parts) {
      if (typeof part !== 'string') return { error: 'locations_invalid' };
      if (part.trim().length > 120) return { error: 'location_too_long' };
      const value = idText(part, 120);
      if (value && !places.includes(value)) places.push(value);
    }
    if (places.length > MAX_SEARCH_LOCATIONS) return { error: 'too_many_locations' };
    return { places };
  } catch { return { error: 'locations_invalid' }; }
}

// --- Showcase / scheduled renew -----------------------------------------
export function validateShowcase(body) {
  try {
    if (!isPlainObject(body)) return { error: 'body_invalid' };
    if (!Array.isArray(body.listing_ids)) return { error: 'listing_ids_invalid' };
    if (body.listing_ids.length > 100) return { error: 'too_many_listings' };
    const ids = [];
    const seen = new Set();
    for (const raw of body.listing_ids) {
      if (typeof raw !== 'string' || raw.trim() === '' || raw.length > 128 ||
          HAS_INVISIBLE.test(raw.trim())) {
        return { error: 'listing_ids_invalid' };
      }
      const id = raw.trim();
      if (!seen.has(id)) { seen.add(id); ids.push(id); }
    }
    if (!ids.length) return { error: 'listing_ids_required' };
    if (ids.length > SHOWCASE_MAX_LISTINGS) return { error: 'too_many_listings' };
    const key = typeof body.idempotency_key === 'string'
      ? body.idempotency_key.trim() : '';
    if (key.length < 8 || key.length > 160 || HAS_INVISIBLE.test(key)) {
      return { error: 'idempotency_key_invalid' };
    }
    return { value: { listingIds: ids, idempotencyKey: key } };
  } catch { return { error: 'body_invalid' }; }
}

export function validateSchedule(runAt, nowMs = Date.now()) {
  if (typeof runAt !== 'string' || runAt.trim() === '' || runAt.length > 64 ||
      !Number.isFinite(nowMs)) {
    return { error: 'run_at_invalid' };
  }
  // Naive timestamps are read as UTC (legacy parity); an explicit
  // offset is honoured. Date.parse alone would read naive as local
  // and silently roll impossible dates (Feb 30, 25:00) forward, so
  // the calendar components are verified explicitly.
  const text = runAt.trim();
  const parts = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i
    .exec(text);
  if (!parts) return { error: 'run_at_invalid' };
  const [, y, mo, d, h = '0', mi = '0', s = '0', zone] = parts;
  const [yy, mm, dd, hh, mn, ss] = [y, mo, d, h, mi, s].map(Number);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31 || hh > 23 || mn > 59 || ss > 60) {
    return { error: 'run_at_invalid' };
  }
  const probe = new Date(Date.UTC(yy, mm - 1, dd));
  if (probe.getUTCFullYear() !== yy || probe.getUTCMonth() !== mm - 1 ||
      probe.getUTCDate() !== dd) {
    return { error: 'run_at_invalid' };
  }
  if (zone && zone.toUpperCase() !== 'Z') {
    const digits = zone.replace(':', '');
    const offH = Number(digits.slice(1, 3));
    const offM = Number(digits.slice(3, 5));
    if (offH > 14 || offM > 59) return { error: 'run_at_invalid' };
  }
  const normalized = zone ? text : `${text}Z`;
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return { error: 'run_at_invalid' };
  if (ms <= nowMs) return { error: 'run_at_not_future' };
  if (ms - nowMs > 90 * 86400_000) return { error: 'run_at_too_far' };
  return { value: ms };
}

// --- Seller analytics daily series (own events only, zero-filled) -------
export function dailySeries(events, days, nowMs = Date.now()) {
  if (!Number.isFinite(nowMs)) return [];
  const span = Math.max(1, Math.min(Number.isInteger(days) ? days : 30, 90));
  const counts = new Map();
  const list = Array.isArray(events) ? events.slice(0, 100_000) : [];
  for (const event of list) {
    try {
      if (!isPlainObject(event)) continue;
      const kind = event.kind;
      if (!['impressions', 'views', 'contacts'].includes(kind)) continue;
      const at = event.created_at;
      const when = typeof at === 'number' || typeof at === 'string'
        ? new Date(at) : null;
      if (!when || !Number.isFinite(when.getTime())) continue;
      const day = when.toISOString().slice(0, 10);
      const bucket = counts.get(day) ?? { impressions: 0, views: 0, contacts: 0 };
      const weight = Number.isInteger(event.count) && event.count > 0
        ? Math.min(event.count, 1_000_000) : 1;
      bucket[kind] = Math.min(bucket[kind] + weight, 1_000_000_000);
      counts.set(day, bucket);
    } catch { /* one malformed event never sinks the series */ }
  }
  const series = [];
  for (let offset = span - 1; offset >= 0; offset--) {
    const day = new Date(nowMs - offset * 86400_000).toISOString().slice(0, 10);
    series.push({
      date: day,
      ...(counts.get(day) ?? { impressions: 0, views: 0, contacts: 0 }),
    });
  }
  return series;
}

/** Deterministic listing-quality score from real completeness signals
 *  (title/description length, price, media, attrs, location precision).
 *  It is a completeness score, labelled as such -- not a market claim. */
export function qualityScore(row) {
  try {
    if (!isPlainObject(row)) return 0;
    const title = typeof row.title === 'string' ? row.title : '';
    const description = typeof row.description === 'string' ? row.description : '';
    let score = 0;
    if (visibleLength(title) >= 10) score += 20;
    else if (visibleLength(title) >= 4) score += 10;
    if (visibleLength(description) >= 80) score += 25;
    else if (visibleLength(description) >= 20) score += 12;
    if (typeof row.price_minor === 'number' && Number.isFinite(row.price_minor) &&
        row.price_minor >= 0) score += 15;
    const media = Number.isInteger(row.media_count) && row.media_count >= 0
      ? row.media_count : 0;
    if (media >= 3) score += 25;
    else if (media >= 1) score += 12;
    let attrs = {};
    if (typeof row.attrs_json === 'string' && row.attrs_json.length <= 65_536) {
      try { attrs = JSON.parse(row.attrs_json); } catch { attrs = {}; }
    }
    const attrCount = isPlainObject(attrs) ? Object.keys(attrs).length : 0;
    if (attrCount >= 3) score += 10;
    else if (attrCount >= 1) score += 5;
    if (typeof row.lat === 'number' && Number.isFinite(row.lat) &&
        row.lat >= -90 && row.lat <= 90 &&
        typeof row.lng === 'number' && Number.isFinite(row.lng) &&
        row.lng >= -180 && row.lng <= 180) score += 5;
    return Math.min(100, score);
  } catch { return 0; }
}

// --- Response time (median first reply, sample-gated) -------------------
// Batch-2 malformed-input hardening (2026-12-22): same rules as batch 1
// -- wrong types, throwing getters, invisible/bidi text and unbounded
// work fail closed instead of throwing or passing junk through.
function validId(value) {
  return typeof value === 'string' && value.length >= 1 &&
    value.length <= 128 && !HAS_INVISIBLE.test(value);
}

export function firstResponseMinutes(messages, sellerId, participantsByConvo) {
  if (!validId(sellerId) || !Array.isArray(messages)) return [];
  let getParties;
  try {
    if (!participantsByConvo ||
        typeof participantsByConvo.get !== 'function') return [];
    getParties = (id) => participantsByConvo.get(id);
  } catch { return []; }
  const byConvo = new Map();
  const eligible = new Map();
  for (const msg of messages.slice(0, 100_000)) {
    let convoId; let senderId; let createdAt;
    try {
      if (!isPlainObject(msg)) continue;
      convoId = msg.conversation_id;
      senderId = msg.sender_id;
      createdAt = msg.created_at;
    } catch { continue; }
    if (!validId(convoId) || !validId(senderId) ||
        typeof createdAt !== 'number' || !Number.isFinite(createdAt) ||
        createdAt < 0) continue;
    if (!eligible.has(convoId)) {
      let ok = false;
      try {
        const parties = getParties(convoId);
        ok = Array.isArray(parties) &&
          parties.slice(0, 1000).includes(sellerId);
      } catch { ok = false; }
      eligible.set(convoId, ok);
    }
    if (!eligible.get(convoId)) continue;
    if (!byConvo.has(convoId)) byConvo.set(convoId, []);
    byConvo.get(convoId).push({ sender_id: senderId, created_at: createdAt });
  }
  const samples = [];
  for (const msgs of byConvo.values()) {
    const sorted = msgs.sort((a, b) => a.created_at - b.created_at);
    const firstIncoming = sorted.find((m) => m.sender_id !== sellerId);
    if (!firstIncoming) continue;
    const reply = sorted.find(
      (m) => m.sender_id === sellerId && m.created_at >= firstIncoming.created_at,
    );
    if (!reply) continue;
    const minutes = (reply.created_at - firstIncoming.created_at) / 60000;
    // A first reply more than 10 years later is junk data, not a sample.
    if (Number.isFinite(minutes) && minutes <= 5_256_000) samples.push(minutes);
  }
  return samples;
}

export function responseTimeSummary(samples) {
  let clean;
  try {
    if (!Array.isArray(samples)) return null;
    clean = samples.slice(0, 100_000)
      .filter((s) => typeof s === 'number' && Number.isFinite(s) &&
        s >= 0 && s <= 5_256_000)
      .sort((a, b) => a - b);
  } catch { return null; }
  if (clean.length < 3) return null;
  const mid = Math.floor(clean.length / 2);
  const median = clean.length % 2
    ? clean[mid] : clean[mid - 1] + (clean[mid] - clean[mid - 1]) / 2;
  const bucket = median <= 60 ? 'within_hour'
    : median <= 360 ? 'within_6_hours'
      : median <= 1440 ? 'within_day' : 'over_day';
  return {
    median_minutes: Math.round(median * 10) / 10,
    bucket,
    samples: clean.length,
  };
}

// --- Price badge (deterministic distribution, sample-gated) ------------
export function priceBadge(priceMinor, sampleMinor) {
  // price_minor is integer minor units; anything past 1e15 minor
  // (1e13 major) is junk and would overflow the average into
  // an "Infinity" label.
  if (typeof priceMinor !== 'number' || !Number.isFinite(priceMinor) ||
      priceMinor <= 0 || priceMinor > 1e15) return { badge: null };
  let prices;
  try {
    if (!Array.isArray(sampleMinor)) return { badge: null };
    prices = sampleMinor.slice(0, 10_000)
      .filter((p) => typeof p === 'number' && Number.isFinite(p) &&
        p > 0 && p <= 1e15)
      .sort((a, b) => a - b);
  } catch { return { badge: null }; }
  if (prices.length < 3) {
    return { badge: null, reason: 'insufficient_samples', samples: prices.length };
  }
  const p25 = prices[Math.floor(prices.length / 4)];
  const p75 = prices[Math.floor((3 * prices.length) / 4)];
  const avgMajor = Math.round(
    prices.reduce((sum, p) => sum + p, 0) / prices.length / 100,
  );
  const avgText = avgMajor.toLocaleString('en-US');
  if (priceMinor < p25) {
    return {
      badge: 'deal', label: '\u0635\u0641\u0642\u0629 \u0645\u0645\u062a\u0627\u0632\u0629',
      sub: `\u0623\u0642\u0644 \u0645\u0646 75% \u0645\u0646 \u0625\u0639\u0644\u0627\u0646\u0627\u062a \u0645\u0645\u0627\u062b\u0644\u0629 (\u0645\u062a\u0648\u0633\u0637 \u0627\u0644\u0633\u0648\u0642 ${avgText})`,
      color: 'emerald', icon: '\u{1f525}', samples: prices.length,
    };
  }
  if (priceMinor > p75) {
    return {
      badge: 'high', label: '\u0633\u0639\u0631 \u0645\u0631\u062a\u0641\u0639',
      sub: `\u0623\u0639\u0644\u0649 \u0645\u0646 75% \u0645\u0646 \u0625\u0639\u0644\u0627\u0646\u0627\u062a \u0645\u0645\u0627\u062b\u0644\u0629 (\u0645\u062a\u0648\u0633\u0637 \u0627\u0644\u0633\u0648\u0642 ${avgText})`,
      color: 'amber', icon: '\u26a1', samples: prices.length,
    };
  }
  return {
    badge: 'fair', label: '\u0633\u0639\u0631 \u0645\u0646\u0627\u0633\u0628',
    sub: `\u0636\u0645\u0646 \u0645\u062a\u0648\u0633\u0637 \u0627\u0644\u0633\u0648\u0642 (${avgText})`,
    color: 'blue', icon: '\u2713', samples: prices.length,
  };
}

// --- AI helper input validation (provider itself is not wired) ----------
export const TRANSLATE_LANGS = Object.freeze(['ar', 'en', 'ur', 'hi', 'bn', 'fr']);
export function validateTranslateInput(body) {
  try {
    if (!isPlainObject(body)) return { error: 'body_invalid' };
    if (typeof body.text !== 'string' || body.text.length > 2000) {
      return { error: 'text_invalid' };
    }
    const text = body.text.replace(STRIP_DISPLAY, '');
    if (visibleLength(text) < 1) return { error: 'text_invalid' };
    const target = typeof body.target_lang === 'string'
      ? body.target_lang.trim().toLowerCase() : '';
    if (!TRANSLATE_LANGS.includes(target)) return { error: 'target_lang_invalid' };
    return { value: { text, targetLang: target } };
  } catch { return { error: 'body_invalid' }; }
}

export function validateSuggestCategoryInput(body) {
  try {
    if (!isPlainObject(body)) return { error: 'body_invalid' };
    if (typeof body.title !== 'string' || body.title.length > 200) {
      return { error: 'title_invalid' };
    }
    const title = body.title.replace(STRIP_DISPLAY, '').trim();
    if (visibleLength(title) < 2) return { error: 'title_invalid' };
    return { value: { title } };
  } catch { return { error: 'body_invalid' }; }
}

const IMAGE_MAGIC = [
  { mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', test: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { mime: 'image/gif', test: (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 },
  {
    mime: 'image/webp',
    test: (b) => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50,
  },
];
/** Deterministic image validation (base64 shape + magic bytes + size)
 *  that runs before the honest provider-absent answer. */
export function validateImageSearchInput(body) {
  let raw;
  try {
    if (!isPlainObject(body) || typeof body.image_base64 !== 'string') {
      return { error: 'image_invalid' };
    }
    raw = body.image_base64;
  } catch { return { error: 'image_invalid' }; }
  // Length gate before trim/regex work (route body cap is 12,200,000).
  if (raw.length > 12_200_000) return { error: 'image_invalid' };
  raw = raw.trim();
  const dataUri = raw.match(
    /^data:([^;,]+)(?:;[^;,=]+=[^;,]+)*;base64,(.*)$/is,
  );
  const declared = dataUri ? dataUri[1].trim().toLowerCase() : null;
  if (dataUri) raw = dataUri[2];
  raw = raw.replace(/\s+/g, '');
  if (raw.length < 100 || raw.length > 12_100_000 || raw.length % 4 === 1 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return { error: 'image_invalid' };
  // Exact decoded size from length/padding; only the head is decoded
  // for magic bytes, never the whole (up to 9,000,000-byte) payload.
  const padding = raw.endsWith('==') ? 2 : raw.endsWith('=') ? 1 : 0;
  const sizeBytes = Math.floor((raw.length * 3) / 4) - padding;
  if (sizeBytes < 64 || sizeBytes > 9_000_000) return { error: 'image_invalid' };
  let bytes;
  try {
    const bin = atob(raw.slice(0, 16));
    bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch { return { error: 'image_invalid' }; }
  const found = IMAGE_MAGIC.find((m) => m.test(bytes));
  if (!found || (declared && declared !== found.mime)) return { error: 'image_invalid' };
  return { value: { mime: found.mime, sizeBytes } };
}

/** Deterministic category suggestion: title tokens scored against the
 *  country's own category slugs/names plus dialect synonym groups.
 *  No match = empty suggestion (legacy graceful no-op), never a guess
 *  dressed up as AI. */
export function suggestCategory(title, categories, country) {
  const empty = { category: '', subcategory: '', confidence: null };
  if (typeof title !== 'string' || !Array.isArray(categories)) return empty;
  const code = typeof country === 'string' ? country.slice(0, 16) : '';
  try {
    const titleTokens = new Set(tokenize(title.slice(0, 1000)));
    if (!titleTokens.size) return empty;
    const expanded = new Set(titleTokens);
    for (const group of SYNONYM_GROUPS) {
      if (group.countries !== 'all' && !group.countries.includes(code)) continue;
      if (group.terms.some((t) => titleTokens.has(t))) {
        for (const term of group.terms) expanded.add(term);
      }
    }
    const cats = [];
    for (const cat of categories.slice(0, 10_000)) {
      try {
        if (!isPlainObject(cat) || !validId(cat.id) || !validId(cat.slug)) {
          continue;
        }
        cats.push({
          id: cat.id,
          parent_id: validId(cat.parent_id) ? cat.parent_id : null,
          slug: cat.slug,
          name_ar: typeof cat.name_ar === 'string' ? cat.name_ar.slice(0, 500) : '',
          name_en: typeof cat.name_en === 'string' ? cat.name_en.slice(0, 500) : '',
        });
      } catch { /* skip junk category row */ }
    }
    let best = null;
    for (const cat of cats) {
      if (cat.slug === 'all' || cat.slug === 'auctions') continue;
      const nameTokens = new Set([
        ...tokenize(cat.slug.replaceAll('_', ' ')),
        ...tokenize(cat.name_ar),
        ...tokenize(cat.name_en),
      ]);
      let score = 0;
      for (const token of nameTokens) if (expanded.has(token)) score++;
      if (score && (!best || score > best.score ||
          (score === best.score && cat.parent_id && !best.cat.parent_id))) {
        best = { cat, score };
      }
    }
    if (!best) return empty;
    const byId = new Map();
    for (const cat of cats) if (!byId.has(cat.id)) byId.set(cat.id, cat);
    let parent = best.cat.parent_id ? byId.get(best.cat.parent_id) : null;
    if (parent && (parent.id === best.cat.id ||
        parent.slug === 'all' || parent.slug === 'auctions')) parent = null;
    return {
      category: parent ? parent.slug : best.cat.slug,
      subcategory: parent ? best.cat.slug : '',
      confidence: Math.min(0.95, 0.5 + best.score * 0.15),
    };
  } catch { return empty; }
}

// --- Locations ------------------------------------------------------------
const LEVEL_KIND = {
  adm1: 'region', adm2: 'city', adm3: 'district', city: 'city', district: 'district',
};
export function locationView(row, pathIds, lang = 'ar') {
  let src = {};
  try { if (isPlainObject(row)) src = row; } catch { src = {}; }
  const field = (key) => { try { return src[key]; } catch { return undefined; } };
  const cleanName = (value) => (typeof value === 'string'
    ? value.slice(0, 500).replace(STRIP_DISPLAY, '') : null);
  const id = validId(field('id')) ? field('id') : null;
  const countryRaw = field('country_code');
  const country = validId(countryRaw) && countryRaw.length <= 16
    ? countryRaw : null;
  const levelRaw = field('level');
  const level = typeof levelRaw === 'string' && levelRaw.length >= 1 &&
    levelRaw.length <= 32 && !HAS_INVISIBLE.test(levelRaw) ? levelRaw : null;
  const nameAr = cleanName(field('name_ar')) ?? '';
  const nameEn = cleanName(field('name_en'));
  const parentRaw = field('parent_id');
  const parentId = validId(parentRaw) ? parentRaw : null;
  const latRaw = field('lat');
  const lngRaw = field('lng');
  const lat = typeof latRaw === 'number' && Number.isFinite(latRaw) &&
    Math.abs(latRaw) <= 90 ? latRaw : null;
  const lng = typeof lngRaw === 'number' && Number.isFinite(lngRaw) &&
    Math.abs(lngRaw) <= 180 ? lngRaw : null;
  let path = [];
  try {
    if (Array.isArray(pathIds)) {
      path = pathIds.slice(0, 32).filter((p) => validId(p));
    }
  } catch { path = []; }
  const activeRaw = field('is_active');
  return {
    id,
    country,
    country_code: country,
    // Own-property lookup only: '__proto__'/'constructor' levels must
    // not resolve through the prototype chain into objects/functions.
    kind: level && Object.hasOwn(LEVEL_KIND, level) ? LEVEL_KIND[level] : level,
    level,
    name: lang === 'en' ? (nameEn ?? nameAr) : nameAr,
    name_ar: nameAr,
    name_en: nameEn,
    name_short_ar: nameAr,
    parent_id: parentId,
    path_ids: path,
    aliases: [],
    lat,
    lng,
    population: null,
    active: activeRaw === 1 || activeRaw === true,
    needs_parent: !parentId && level !== 'adm1',
  };
}

export function haversineKm(lat1, lng1, lat2, lng2) {
  // Infinity (never a coerced/periodic distance) on junk coordinates,
  // so nearest-place callers fail closed.
  const ok = (v, max) => typeof v === 'number' && Number.isFinite(v) &&
    Math.abs(v) <= max;
  if (!ok(lat1, 90) || !ok(lat2, 90) || !ok(lng1, 180) || !ok(lng2, 180)) {
    return Infinity;
  }
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(Math.max(0, a))));
}

export function parseLocateParams(params) {
  const get = (key) => {
    try {
      if (!params || typeof params.get !== 'function') return undefined;
      return params.get(key);
    } catch { return undefined; }
  };
  // Decimal degrees only: hex ('0x10'), exponents ('1e2') and other
  // Number() coercions are not GPS coordinates.
  const coord = (raw) => {
    if (typeof raw !== 'string') return NaN;
    const text = raw.trim();
    if (text.length < 1 || text.length > 32 ||
        !/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(text)) return NaN;
    return Number(text);
  };
  const lat = coord(get('lat'));
  const lng = coord(get('lng'));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) ||
      Math.abs(lat) > 90 || Math.abs(lng) > 180) return { error: 'lat_lng_invalid' };
  const langRaw = get('lang');
  const lang = langRaw === null ? 'ar' : langRaw;
  if (!TRANSLATE_LANGS.includes(lang)) return { error: 'lang_invalid' };
  return { value: { lat, lng, lang } };
}

// --- Search helpers ---------------------------------------------------------
export function looksLikePii(query) {
  // Gates recording a search term (dialect candidates / term votes):
  // fail closed on anything phone/email/url/handle shaped. Scan is
  // bounded; callers pass at most 100 chars.
  let q;
  if (typeof query === 'string') q = query.slice(0, 1000);
  else if (typeof query === 'number' && Number.isFinite(query)) q = String(query);
  else return false;
  // NFKC + invisible/bidi strip + Arabic-Indic digit folding, so
  // fullwidth/Arabic-Indic/zero-width-split numbers cannot slip past.
  q = normalizeArabic(q).trim();
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(q)) return true;
  if (/https?:\/\/|www\./.test(q)) return true;
  if (/\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.(?:com|net|org|io|me|eg|sa|ae|kw|qa|bh|om|info|biz|co|app|site|online)\b/
    .test(q)) return true;
  if (/(?:^|\s)@[a-z0-9_.]{3,}/.test(q)) return true;
  if (/\b[a-z0-9._%+-]+\s+(?:at|\(at\))\s+[a-z0-9-]+\s+(?:dot|\(dot\))\s+(?:com|net|org|io|me|eg|sa)\b/
    .test(q)) return true;
  // Phone/card digit runs, embedded in text or grouped with
  // separators: 7+ consecutive digits, a +-prefixed run, or a
  // separator-grouped run of 10+ digits (dates/year ranges stay safe).
  for (const run of q.match(/\+?\d(?:[\d\s.()/-]*\d)?/g) ?? []) {
    const digits = run.replace(/\D/g, '');
    if (digits.length < 7) continue;
    if (run.startsWith('+') || /\d{7,}/.test(run) || digits.length >= 10) {
      return true;
    }
  }
  return false;
}

export function validateEmptySearch(body) {
  try {
    if (!isPlainObject(body)) return { error: 'body_invalid' };
    if (typeof body.term !== 'string' || body.term.length > 60) {
      return { error: 'term_invalid' };
    }
    const term = body.term.replace(STRIP_DISPLAY, '').trim();
    if (visibleLength(term) < 2) return { error: 'term_invalid' };
    const resultCount = body.result_count === undefined ? 0 : body.result_count;
    if (!Number.isInteger(resultCount) || resultCount < 0 || resultCount > 1_000_000) {
      return { error: 'result_count_invalid' };
    }
    // Seller-demand signal: optional browse context. Without a
    // category the event cannot reach category followers, so it is
    // simply not stored as a demand event (backend parity).
    const category = typeof body.category === 'string'
      ? body.category.replace(STRIP_DISPLAY, '').trim().toLowerCase()
        .slice(0, 80) || null
      : null;
    const city = typeof body.city === 'string'
      ? body.city.replace(STRIP_DISPLAY, '').trim().slice(0, 80) || null
      : null;
    return {
      value: {
        term, resultCount: resultCount === 0 ? 0 : resultCount,
        category, city,
      },
    };
  } catch { return { error: 'body_invalid' }; }
}

export function dialectSuggestions(term, country) {
  if (typeof term !== 'string') return [];
  const code = typeof country === 'string' ? country.slice(0, 16) : '';
  try {
    const norm = normalizeArabic(term.slice(0, 200)).trim();
    if (!norm) return [];
    const out = new Set();
    for (const group of SYNONYM_GROUPS) {
      if (group.countries !== 'all' && !group.countries.includes(code)) continue;
      if (group.terms.includes(norm)) {
        for (const t of group.terms) if (t !== norm) out.add(t);
      }
    }
    return [...out].sort();
  } catch { return []; }
}

export function validateSearchLog(body) {
  try {
    if (!isPlainObject(body)) return { error: 'body_invalid' };
    if (typeof body.query !== 'string' || body.query.length > 100) {
      return { error: 'query_invalid' };
    }
    const query = body.query.replace(STRIP_DISPLAY, '').trim();
    if (visibleLength(query) < 1) return { error: 'query_invalid' };
    const results = body.results === undefined ? null : body.results;
    if (results !== null &&
        (!Number.isInteger(results) || results < 0 || results > 1_000_000)) {
      return { error: 'results_invalid' };
    }
    return { value: { query, results: results === 0 ? 0 : results } };
  } catch { return { error: 'body_invalid' }; }
}

// --- Real-estate unit grouping ----------------------------------------------
// Batch-3 malformed-input hardening (2026-12-22): unit grouping, car
// report, lifecycle and meta catalogs fail closed on wrong types,
// throwing getters, prototype-chain keys, invisible/bidi text and
// unbounded work, and never hand out live references to catalog data.
function fieldOf(obj, key) {
  try { return obj?.[key]; } catch { return undefined; }
}
function parseJsonObject(value) {
  if (typeof value !== 'string' || value.length > 100_000) return {};
  try {
    const parsed = JSON.parse(value);
    return isPlainObject(parsed) ? parsed : {};
  } catch { return {}; }
}
function strictNum(value) {
  // Decimal only, no exponent/comma/hex coercion (attrs are JSON data).
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.length > 32) return null;
  const text = value.trim();
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}
function sanitizeId(value) {
  if (typeof value !== 'string') return null;
  const id = idText(value, 128);
  return validId(id) ? id : null;
}
function countryCode(value) {
  return typeof value === 'string' && /^[A-Z]{2}$/.test(value) ? value : null;
}
function displayText(value, cap) {
  if (typeof value !== 'string') return null;
  const text = value.slice(0, 10_000).replace(STRIP_DISPLAY, '').slice(0, cap);
  return visibleLength(text) > 0 ? text.trim() : null;
}
function validDate(value, maxYear) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (year < 1900 || year > maxYear || month < 1 || month > 12 ||
      day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? value : null;
}
function mileageOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) &&
    value >= 0 && value <= 10_000_000 ? value : null;
}
function ownValue(obj, key) {
  return key && Object.prototype.hasOwnProperty.call(obj, key)
    ? obj[key] : undefined;
}
function catalogKey(value) {
  return typeof value === 'string' ? idText(value, 80) : '';
}

function unitKey(row, attrs) {
  const rooms = strictNum(attrs.rooms ?? attrs.bedrooms);
  const area = strictNum(attrs.area_m2 ?? attrs.area ?? attrs.area_sqm ??
    attrs.size);
  if (!Number.isInteger(rooms) || rooms < 1 || rooms > 100 ||
      area === null || area <= 0 || area > 1_000_000) return null;
  const cityId = sanitizeId(fieldOf(row, 'city_id'));
  if (!cityId) return null;
  const title = fieldOf(row, 'title');
  if (typeof title !== 'string') return null;
  const titleCore = normalizeArabic(title.slice(0, 1_000))
    .replace(/\d+/g, '').split(/\s+/).filter(Boolean).slice(0, 6).join(' ');
  if (!titleCore || !/\p{L}/u.test(titleCore)) return null;
  const district = typeof attrs.district === 'string'
    ? cleanText(attrs.district, 80) : '';
  return [cityId, district, rooms, Math.floor(area / 10) * 10, titleCore]
    .join('|');
}

export function groupUnits(rows) {
  if (!Array.isArray(rows)) return [];
  const groups = new Map();
  const seen = new Set();
  const limit = Math.min(rows.length, 10_000);
  for (let i = 0; i < limit; i++) {
    let row;
    try { row = rows[i]; } catch { continue; }
    if (!isPlainObject(row)) continue;
    const listingId = sanitizeId(fieldOf(row, 'id'));
    if (!listingId || seen.has(listingId)) continue;
    const attrs = parseJsonObject(fieldOf(row, 'attrs_json'));
    const key = unitKey(row, attrs);
    if (!key) continue;
    seen.add(listingId);
    const price = fieldOf(row, 'price_minor');
    const currency = fieldOf(row, 'currency_code');
    const commission = strictNum(attrs.commission_pct);
    const member = {
      seller_id: sanitizeId(fieldOf(row, 'seller_id')),
      listing_id: listingId,
      price_minor: Number.isInteger(price) && price >= 0 && price <= 1e15
        ? price : null,
      currency_code: typeof currency === 'string' &&
        /^[A-Z]{3}$/.test(currency) ? currency : null,
      commission_pct: commission !== null && commission >= 0 &&
        commission <= 100 ? commission : null,
    };
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(member);
  }
  const out = [];
  for (const [key, members] of groups) {
    if (members.length < 2) continue;
    out.push({
      unit_key: key,
      listing_ids: members.map((m) => m.listing_id),
      brokers: members,
      count: members.length,
    });
  }
  return out.sort((a, b) => b.count - a.count);
}

// --- Car report shaping (owner-reported, no plate/VIN ever) -----------------
export function carReportView(car, records) {
  const source = isPlainObject(car) ? car : {};
  const text = (key, cap) => displayText(fieldOf(source, key), cap);
  const yearRaw = fieldOf(source, 'year');
  const year = Number.isInteger(yearRaw) && yearRaw >= 1900 &&
    yearRaw <= 2100 ? yearRaw : null;
  const mileage = mileageOrNull(fieldOf(source, 'mileage_km'));
  // Unified documents contract (group A writes documents_json as
  // {inspection|insurance|registration: {expiry}}); status is derived
  // from a real calendar expiry date, never stored or client-claimed.
  const docs = parseJsonObject(fieldOf(source, 'documents_json'));
  const today = new Date().toISOString().slice(0, 10);
  const docView = (name) => {
    const doc = isPlainObject(docs[name]) ? docs[name] : {};
    const expiry = validDate(doc.expiry, 9999);
    return {
      status: expiry === null ? 'unknown'
        : expiry < today ? 'expired' : 'valid',
      expiry,
    };
  };
  const rows = [];
  if (Array.isArray(records)) {
    const limit = Math.min(records.length, 1_000);
    for (let i = 0; i < limit; i++) {
      let record;
      try { record = records[i]; } catch { continue; }
      if (!isPlainObject(record)) continue;
      const kindRaw = fieldOf(record, 'kind');
      const severityRaw = fieldOf(record, 'severity');
      rows.push({
        date: validDate(fieldOf(record, 'record_date'), 2100),
        kind: typeof kindRaw === 'string'
          ? idText(kindRaw, 32) || null : null,
        title: displayText(fieldOf(record, 'title'), 200),
        mileage_km: mileageOrNull(fieldOf(record, 'mileage_km')),
        notes: displayText(fieldOf(record, 'notes'), 1_000),
        severity: typeof severityRaw === 'string'
          ? idText(severityRaw, 32) || null : null,
      });
    }
  }
  rows.sort((a, b) => (a.date && b.date
    ? b.date.localeCompare(a.date) : a.date ? -1 : b.date ? 1 : 0));
  const accidents = rows.filter((r) => r.kind === 'accident');
  const services = rows.filter((r) => r.kind === 'service');
  const lastService = services.find((r) => r.date !== null);
  return {
    brand: text('brand', 80),
    model: text('model', 80),
    trim: text('trim', 80),
    year,
    color: text('color', 40),
    fuel_type: text('fuel_type', 40),
    transmission: text('transmission', 40),
    mileage_km: mileage,
    country_code: countryCode(fieldOf(source, 'country_code')),
    owner_reported: true,
    records: rows,
    summary: {
      records_count: rows.length,
      service_records_count: services.length,
      accidents_count: accidents.length,
      accident_history: accidents.length ? 'reported' : 'none',
      last_service_date: lastService ? lastService.date : null,
      mileage_km: mileage,
      owner_reported: true,
      documents: {
        inspection: docView('inspection'),
        insurance: docView('insurance'),
        registration: docView('registration'),
      },
    },
  };
}

// --- Meta: lifecycle defaults (legacy trust_lifecycle, renew free) ----------
export function lifecycleBody(country) {
  return {
    lifetimes: {
      food: 14, tickets_events: 30, jobs: 30, services: 60, cars: 60,
      realestate: 90, business: 90, equipment: 60, livestock: 30,
      auctions: 30,
    },
    default_lifetime_days: 45,
    reminder_days: 3,
    renew_coins: 0,
    masked_numbers: {
      available: false, enabled: false, provider_configured: false,
      countries: [],
    },
    country_code: countryCode(country),
  };
}

// --- Meta catalogs (extracted legacy reference data, see header) ------------
// Own-property lookups only ('__proto__'/'constructor' are not brands,
// models or catalogs) and every returned array/object is a copy, so a
// caller mutating a payload cannot corrupt the shared catalog data.
export function carModels(brand) {
  const models = ownValue(CAR_CATALOG, catalogKey(brand));
  return isPlainObject(models) ? Object.keys(models) : ['Other'];
}
export function carTrims(brand, model) {
  const models = ownValue(CAR_CATALOG, catalogKey(brand));
  const trims = isPlainObject(models)
    ? ownValue(models, catalogKey(model)) : undefined;
  return Array.isArray(trims) ? [...trims] : ['Other'];
}
export function phoneModels(brand) {
  const models = ownValue(PHONE_CATALOG, catalogKey(brand));
  return isPlainObject(models) ? Object.keys(models) : ['Other'];
}
export function phoneVariants(brand, model) {
  const models = ownValue(PHONE_CATALOG, catalogKey(brand));
  const variants = isPlainObject(models)
    ? ownValue(models, catalogKey(model)) : undefined;
  if (!isPlainObject(variants)) {
    return { storage: ['Other'], color: ['Other'] };
  }
  return {
    storage: Array.isArray(variants.storage) ? [...variants.storage] : ['Other'],
    color: Array.isArray(variants.color) ? [...variants.color] : ['Other'],
  };
}

function renderCatalogEntries(entries, lang, country) {
  const cc = countryCode(country);
  const out = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!isPlainObject(entry)) continue;
    if (Array.isArray(entry.countries) && entry.countries.length &&
        !entry.countries.includes(cc)) continue;
    const labels = isPlainObject(entry.labels) ? entry.labels : {};
    let label = labels[lang] ?? labels.en ?? entry.key;
    if (typeof label !== 'string') label = entry.key;
    const byCountry = entry.label_ar_by_country;
    const local = cc && isPlainObject(byCountry)
      ? ownValue(byCountry, cc) : undefined;
    if (lang === 'ar' && typeof local === 'string' && local) label = local;
    const rendered = { key: entry.key, label, labels: { ...labels } };
    if (entry.search_synonyms_ar) {
      rendered.search_synonyms_ar = Array.isArray(entry.search_synonyms_ar)
        ? [...entry.search_synonyms_ar] : entry.search_synonyms_ar;
    }
    if (entry.countries) {
      rendered.countries = Array.isArray(entry.countries)
        ? [...entry.countries] : entry.countries;
    }
    if (typeof local === 'string' && local) {
      rendered.label_ar_by_country = { [cc]: local };
    }
    out.push(rendered);
  }
  return out;
}

export function catalogPayload(name, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const lang = fieldOf(opts, 'lang') ?? 'ar';
  const language = ['ar', 'en', 'ur', 'hi', 'bn', 'fr'].includes(lang)
    ? lang : 'ar';
  const brand = catalogKey(fieldOf(opts, 'brand')) || null;
  const model = catalogKey(fieldOf(opts, 'model')) || null;
  const country = countryCode(fieldOf(opts, 'country')) ?? undefined;
  if (name === 'cars' || name === 'phones') {
    if (brand && model) {
      if (name === 'cars') {
        return {
          name, kind: 'trims', brand, model,
          entries: carTrims(brand, model).map((t) => ({ key: t, label: t })),
        };
      }
      const variants = phoneVariants(brand, model);
      return {
        name, kind: 'variants', brand, model,
        storage: variants.storage, color: variants.color,
      };
    }
    if (brand) {
      const models = name === 'cars' ? carModels(brand) : phoneModels(brand);
      return {
        name, kind: 'models', brand,
        entries: models.map((m) => ({ key: m, label: m })),
      };
    }
    const brands = Object.keys(name === 'cars' ? CAR_CATALOG : PHONE_CATALOG);
    const payload = {
      name, kind: 'brands',
      entries: brands.map((b) => ({ key: b, label: b })),
    };
    if (name === 'cars') {
      const year = new Date().getUTCFullYear();
      payload.years = Array.from({ length: 31 }, (_, i) => String(year + 1 - i));
    }
    return payload;
  }
  const cat = typeof name === 'string' && name.length <= 80
    ? ownValue(TAXONOMY_CATALOGS, name) : undefined;
  if (!isPlainObject(cat)) return null;
  if (cat.entries) {
    return {
      name, kind: cat.kind,
      entries: renderCatalogEntries(cat.entries, language, country),
    };
  }
  const groups = {};
  for (const [group, entries] of Object.entries(cat.groups ?? {})) {
    groups[group] = renderCatalogEntries(entries, language, country);
  }
  return { name, kind: cat.kind, groups };
}

export function legacyMapPayload() {
  // Deep copy: the legacy map is shared reference data, never a live
  // handle a caller can mutate for every later request.
  return JSON.parse(JSON.stringify(LEGACY_MAP));
}

// Extracted 2026-12-21 from legacy backend/catalogs.py (CAR_CATALOG,
// PHONE_CATALOG) and backend/taxonomy.py (CATALOGS, legacy_map_payload).
const CAR_CATALOG = {"Toyota":{"Camry":["LE","SE","XLE","XSE","Hybrid","Other"],"Corolla":["LE","SE","XLE","Hybrid LE","Other"],"Land Cruiser":["GR Sport","VX","VXR","EXR","GX-R","Other"],"Prado":["TXL","VXR","VXL","TX","Other"],"Hilux":["GLX","GL","DLX","TRD","Other"],"RAV4":["LE","XLE","Adventure","Limited","Hybrid","Other"],"Yaris":["E","Y","SE","Other"],"Avalon":["XLE","Touring","Limited","Other"],"Hiace":["GL","Commuter","Other"],"Innova":["GL","GLX","Other"],"Highlander":["LE","XLE","Limited","Platinum","Other"],"Fortuner":["EX","VX","VXR","Other"],"FJ Cruiser":["GXR","GX","Other"],"Supra":["GR","Other"],"Crown":["Premium","Majesta","Other"],"Corolla Cross":["LE","XLE","Hybrid","Other"],"Rush":["G","Other"],"Raize":["E","G","Other"],"Veloz":["GLX","Other"],"Prius":["LE","Other"],"C-HR":["Comfort","Dynamic","Other"],"GR86":["Manual","Automatic","Other"],"Land Cruiser Pickup":["Single Cab","Double Cab","Other"],"Coaster":["Standard","Full Option","Other"],"Other":["Other"]},"Lexus":{"LX":["570","600 F Sport","600 VIP","Other"],"GX":["460","550","Other"],"ES":["250","300h","350","Other"],"IS":["300","350","Other"],"RX":["350","350h","450h+","500h","Other"],"NX":["250","350","450h+","Other"],"LS":["500","500h","Other"],"LC":["500","500h","Other"],"UX":["200","250h","Other"],"LM":["350h","500h","Other"],"RZ":["300e","450e","Other"],"GS":["350","450h","F","Other"],"RC":["300","350","F","Other"],"Other":["Other"]},"Nissan":{"Patrol":["XE","SE","LE Platinum","LE Titanium","Nismo","Other"],"Sunny":["S","SV","SL","Other"],"Altima":["S","SV","SR","SL","Other"],"Maxima":["SV","SR","Platinum","Other"],"Pathfinder":["SV","SL","Platinum","Other"],"Armada":["SV","SL","Platinum","Other"],"X-Trail":["S","SV","SL","Other"],"Kicks":["S","SV","SR","Other"],"Navara":["S","SE","SL","Other"],"Urvan":["Standard","High Roof","Other"],"GT-R":["Premium","Track Edition","Nismo","Other"],"Magnite":["S","SV","SL","Other"],"Juke":["S","SV","SL","Other"],"Z":["Sport","Performance","Nismo","Other"],"Other":["Other"]},"Hyundai":{"Sonata":["GL","GLS","Smart","Limited","Other"],"Elantra":["GL","GLS","Smart","Limited","Other"],"Accent":["GL","GLS","Smart","Other"],"Tucson":["GL","GLS","Limited","N Line","Other"],"Santa Fe":["GL","GLS","Calligraphy","Other"],"Palisade":["GL","GLS","Calligraphy","Other"],"Creta":["GL","GLS","Smart","Other"],"Staria":["GL","Smart","Premium","Other"],"Kona":["GL","GLS","N Line","Other"],"i10":["GL","GLS","Other"],"i20":["GL","GLS","Other"],"Veloster":["GLS","Turbo","N","Other"],"Azera":["Smart","Limited","Calligraphy","Other"],"Venue":["GL","GLS","Other"],"Ioniq 5":["Standard","Premium","Other"],"Ioniq 6":["Standard","Premium","Other"],"Other":["Other"]},"Kia":{"Cerato":["LX","EX","GT-Line","Other"],"Pegas":["LX","EX","Other"],"Sportage":["LX","EX","GT-Line","Other"],"Sorento":["LX","EX","SX","Other"],"Telluride":["LX","EX","SX","Other"],"Carnival":["LX","EX","SX","Other"],"Picanto":["LX","EX","Other"],"Optima":["LX","EX","Other"],"Stinger":["GT","GT-Line","Other"],"Seltos":["LX","EX","GT-Line","Other"],"K5":["LX","EX","GT-Line","Other"],"Rio":["LX","EX","Other"],"Sonet":["LX","EX","Other"],"EV6":["Standard","Premium","Other"],"EV9":["Standard","Premium","Other"],"Mohave":["LX","EX","Other"],"Other":["Other"]},"Honda":{"Civic":["LX","EX","Sport","Touring","Other"],"Accord":["LX","Sport","EX-L","Touring","Other"],"CR-V":["LX","EX","Touring","Other"],"HR-V":["LX","EX","Sport","Other"],"Pilot":["LX","EX","Touring","Elite","Other"],"City":["LX","EX","Other"],"Odyssey":["LX","EX","Touring","Elite","Other"],"ZR-V":["LX","EX","Other"],"Other":["Other"]},"Ford":{"F-150":["XL","XLT","Lariat","Raptor","Limited","Other"],"Mustang":["EcoBoost","GT","Mach-E","Shelby GT500","Other"],"Explorer":["XLT","Limited","ST","Platinum","Other"],"Edge":["SE","SEL","Titanium","ST","Other"],"Bronco":["Base","Big Bend","Wildtrak","Raptor","Other"],"Expedition":["XLT","Limited","Platinum","Other"],"Ranger":["XL","XLT","Wildtrak","Raptor","Other"],"Taurus":["SE","SEL","Limited","Other"],"Territory":["Ambiente","Trend","Titanium","Other"],"Everest":["XLT","Limited","Platinum","Other"],"Escape":["Trend","Titanium","Other"],"Focus":["Trend","Titanium","ST","Other"],"Bronco Sport":["Big Bend","Outer Banks","Badlands","Other"],"Other":["Other"]},"Chevrolet":{"Tahoe":["LS","LT","Z71","Premier","High Country","Other"],"Suburban":["LS","LT","Premier","High Country","Other"],"Silverado":["WT","Custom","LT","Trail Boss","High Country","Other"],"Camaro":["LT","SS","ZL1","Other"],"Corvette":["Stingray","Z06","Other"],"Captiva":["LT","LTZ","Other"],"Traverse":["LS","LT","Premier","Other"],"Equinox":["LS","LT","Premier","Other"],"Trailblazer":["LS","LT","RS","Other"],"Malibu":["LS","LT","Premier","Other"],"Groove":["LT","Premier","Other"],"Aveo":["Standard","Full Option","Other"],"Optra":["Standard","Full Option","Other"],"Lanos":["Standard","Full Option","Other"],"Blazer":["LT","RS","Premier","Other"],"Other":["Other"]},"GMC":{"Yukon":["SLE","SLT","AT4","Denali","Other"],"Sierra":["SLE","SLT","AT4","Denali","Other"],"Terrain":["SLE","SLT","Denali","Other"],"Acadia":["SLE","SLT","AT4","Denali","Other"],"Canyon":["SL","Elevation","AT4","Other"],"Hummer EV":["Pickup","SUV","Other"],"Savana":["Standard","Full Option","Other"],"Other":["Other"]},"Mercedes-Benz":{"C-Class":["C200","C300","C43 AMG","C63 AMG","Other"],"E-Class":["E200","E300","E450","E53 AMG","E63 AMG","Other"],"S-Class":["S450","S500","S580","S63 AMG","Maybach","Other"],"G-Class":["G400d","G500","G63 AMG","Other"],"GLC":["GLC300","GLC43 AMG","GLC63 AMG","Other"],"GLE":["GLE350","GLE450","GLE53 AMG","GLE63 AMG","Other"],"GLS":["GLS450","GLS580","GLS63 AMG","Maybach","Other"],"A-Class":["A200","A35 AMG","A45 AMG","Other"],"CLA":["CLA200","CLA35 AMG","CLA45 AMG","Other"],"GLA":["GLA200","GLA35 AMG","Other"],"GLB":["GLB200","GLB35 AMG","Other"],"CLS":["CLS350","CLS450","CLS53 AMG","Other"],"AMG GT":["43","55","63","Other"],"EQE":["350","500","Other"],"EQS":["450","580","Other"],"V-Class":["Avantgarde","Exclusive","Other"],"Sprinter":["Standard","Full Option","Other"],"Other":["Other"]},"BMW":{"3 Series":["320i","330i","M340i","M3","Other"],"5 Series":["520i","530i","M550i","M5","Other"],"7 Series":["730i","740i","750i","M760i","Other"],"X1":["sDrive18i","sDrive20i","Other"],"X3":["xDrive20i","xDrive30i","M40i","X3 M","Other"],"X5":["xDrive40i","xDrive50i","M50i","X5 M","Other"],"X6":["xDrive40i","M50i","X6 M","Other"],"X7":["xDrive40i","M50i","Other"],"M3":["Competition","CSL","Other"],"M5":["Competition","CS","Other"],"2 Series":["218i","220i","M240i","M2","Other"],"4 Series":["420i","430i","M440i","M4","Other"],"8 Series":["840i","M850i","M8","Other"],"X2":["sDrive20i","M35i","Other"],"X4":["xDrive30i","M40i","X4 M","Other"],"Z4":["sDrive20i","M40i","Other"],"iX":["xDrive40","xDrive50","M60","Other"],"i7":["eDrive50","xDrive60","M70","Other"],"Other":["Other"]},"Audi":{"A3":["30 TFSI","35 TFSI","S3","RS3","Other"],"A4":["35 TFSI","40 TFSI","45 TFSI","S4","RS4","Other"],"A6":["40 TFSI","45 TFSI","55 TFSI","S6","RS6","Other"],"A8":["50 TFSI","55 TFSI","S8","Other"],"Q3":["35 TFSI","40 TFSI","RS Q3","Other"],"Q5":["40 TFSI","45 TFSI","55 TFSI","SQ5","Other"],"Q7":["45 TFSI","55 TFSI","SQ7","Other"],"Q8":["55 TFSI","SQ8","RS Q8","Other"],"A5":["40 TFSI","45 TFSI","S5","RS5","Other"],"A7":["45 TFSI","55 TFSI","S7","RS7","Other"],"Q2":["30 TFSI","35 TFSI","Other"],"TT":["45 TFSI","TTS","TT RS","Other"],"R8":["V10","V10 Performance","Other"],"Other":["Other"]},"Porsche":{"911":["Carrera","Carrera S","Turbo","Turbo S","GT3","GT3 RS","Other"],"Cayenne":["Base","S","Turbo","Turbo GT","Other"],"Macan":["Base","S","GTS","Turbo","Other"],"Panamera":["4","4S","Turbo S","Other"],"Taycan":["4S","Turbo","Turbo S","Other"],"Cayman":["Base","S","GT4","GT4 RS","Other"],"Other":["Other"]},"Land Rover":{"Range Rover":["HSE","Autobiography","SV","SVAutobiography","Other"],"Range Rover Sport":["SE","HSE","Autobiography","SVR","Other"],"Range Rover Velar":["S","SE","HSE","Other"],"Range Rover Evoque":["S","SE","HSE","Other"],"Defender":["110","90","130","Other"],"Discovery":["S","SE","HSE","Other"],"Discovery Sport":["S","SE","HSE","Other"],"Other":["Other"]},"Jeep":{"Wrangler":["Sport","Sahara","Rubicon","Other"],"Grand Cherokee":["Laredo","Limited","Trailhawk","Summit","SRT","Other"],"Cherokee":["Sport","Latitude","Limited","Trailhawk","Other"],"Compass":["Sport","Latitude","Limited","Other"],"Gladiator":["Sport","Mojave","Rubicon","Other"],"Renegade":["Sport","Limited","Trailhawk","Other"],"Wagoneer":["Series II","Series III","Other"],"Grand Wagoneer":["Series II","Series III","Obsidian","Other"],"Avenger":["Standard","Full Option","Other"],"Other":["Other"]},"Dodge":{"Charger":["SXT","GT","R/T","Scat Pack","Hellcat","Other"],"Challenger":["SXT","R/T","Scat Pack","Hellcat","Other"],"Durango":["GT","R/T","Citadel","SRT Hellcat","Other"],"Ram 1500":["Tradesman","Big Horn","Laramie","TRX","Limited","Other"],"Hornet":["GT","R/T","Other"],"Other":["Other"]},"Tesla":{"Model 3":["RWD","Long Range","Performance","Other"],"Model Y":["RWD","Long Range","Performance","Other"],"Model S":["Dual Motor","Plaid","Other"],"Model X":["Dual Motor","Plaid","Other"],"Cybertruck":["AWD","Cyberbeast","Other"],"Other":["Other"]},"MG":{"ZS":["STD","LUX","Other"],"RX5":["STD","LUX","Other"],"RX8":["STD","LUX","Other"],"HS":["STD","Trophy","Other"],"MG5":["STD","LUX","Other"],"MG6":["STD","LUX","Other"],"GT":["STD","LUX","Other"],"MG4":["Standard","Premium","Other"],"Marvel R":["Standard","Premium","Other"],"Whale":["Standard","Premium","Other"],"Other":["Other"]},"Geely":{"Emgrand":["GS","GL","Other"],"Coolray":["Standard","Sport","Other"],"Tugella":["Standard","Sport","Other"],"Preface":["Standard","Full Option","Other"],"Monjaro":["Standard","Full Option","Other"],"Okavango":["Standard","Full Option","Other"],"Starray":["Standard","Premium","Other"],"GX3 Pro":["Standard","Full Option","Other"],"Other":["Other"]},"Volkswagen":{"Golf":["GTI","R","Other"],"Polo":["Standard","Full Option","Other"],"Passat":["Standard","Full Option","Other"],"Tiguan":["Life","Elegance","R-Line","Other"],"Touareg":["Elegance","Atmosphere","R-Line","Other"],"Teramont":["Comfortline","Highline","R-Line","Other"],"T-Roc":["Standard","Full Option","Other"],"Arteon":["Standard","Full Option","Other"],"ID.4":["Pure","Pro","Other"],"ID.6":["Pure","Pro","Other"],"Amarok":["Life","Style","PanAmericana","Other"],"Other":["Other"]},"BYD":{"Atto 3":["Comfort","Design","Other"],"Dolphin":["Standard","Premium","Other"],"Seagull":["Standard","Premium","Other"],"Han":["Executive","Premium","Other"],"Tang":["Standard","Premium","Other"],"Seal":["Dynamic","Premium","Performance","Other"],"Sealion 7":["Standard","Premium","Other"],"Song Plus DM-i":["Standard","Premium","Other"],"Song Pro DM-i":["Standard","Premium","Other"],"Qin Plus DM-i":["Standard","Premium","Other"],"Shark":["Standard","Premium","Other"],"Other":["Other"]},"Changan":{"Alsvin":["Basic","Trend","Full Option","Other"],"Eado Plus":["Trend","Smart","Limited","Other"],"UNI-V":["Standard","Premium","Other"],"UNI-T":["Trend","Smart","Limited","Other"],"UNI-K":["Standard","Premium","Other"],"CS35 Plus":["Trend","Smart","Limited","Other"],"CS55 Plus":["Trend","Smart","Limited","Other"],"CS75 Plus":["Trend","Smart","Limited","Other"],"CS85":["Standard","Premium","Other"],"CS95":["Platinum","Royale","Other"],"Hunter":["Single Cab","Double Cab","Other"],"Deepal S07":["Standard","Premium","Other"],"Deepal L07":["Standard","Premium","Other"],"Other":["Other"]},"Haval":{"Jolion":["Basic","Active","Premium","Other"],"Jolion Pro":["Active","Premium","Other"],"H6":["Basic","Active","Premium","Other"],"H6 GT":["Standard","Premium","Other"],"H9":["Comfort","Premium","Other"],"Dargo":["Comfort","Premium","Other"],"Other":["Other"]},"Tank":{"Tank 300":["Conqueror","Other"],"Tank 500":["Prestige","Other"],"Tank 700":["Standard","Premium","Other"],"Other":["Other"]},"Jetour":{"Dashing":["Comfort","Luxury","Other"],"X70":["Standard","Premium","Other"],"X70 Plus":["Comfort","Luxury","Other"],"X90 Plus":["Comfort","Luxury","Other"],"X95":["Standard","Premium","Other"],"T2":["Luxury","Other"],"Other":["Other"]},"Chery":{"Tiggo 4 Pro":["Comfort","Luxury","Other"],"Tiggo 7 Pro":["Comfort","Luxury","Flagship","Other"],"Tiggo 7 Pro Max":["Comfort","Luxury","Flagship","Other"],"Tiggo 8 Pro":["Comfort","Luxury","Flagship","Other"],"Tiggo 8 Pro Max":["Luxury","Flagship","Other"],"Arrizo 5":["Comfort","Luxury","Other"],"Arrizo 6 Pro":["Comfort","Luxury","Other"],"Arrizo 8":["Luxury","Flagship","Other"],"Other":["Other"]},"Omoda":{"C5":["Comfort","Luxury","Other"],"E5":["Standard","Premium","Other"],"Other":["Other"]},"Jaecoo":{"J7":["Luxury","Flagship","Other"],"J8":["Standard","Premium","Other"],"Other":["Other"]},"Exeed":{"LX":["Comfort","Luxury","Other"],"TXL":["Luxury","Flagship","Other"],"VX":["Luxury","Flagship","Other"],"RX":["Standard","Premium","Other"],"Other":["Other"]},"GAC":{"GS3 Emzoom":["GB","GL","Other"],"GS4":["GE","GL","Other"],"GS8":["GT","GX","Other"],"Emkoo":["GE","GL","Other"],"Empow":["GB","GL","Other"],"GN8":["GL","GT","Other"],"M8":["Standard","Premium","Other"],"Other":["Other"]},"Hongqi":{"H5":["Comfort","Deluxe","Other"],"H7":["Standard","Premium","Other"],"H9":["Deluxe","Flagship","Other"],"HS3":["Standard","Premium","Other"],"HS5":["Comfort","Deluxe","Other"],"HS7":["Standard","Premium","Other"],"E-HS9":["Standard","Premium","Other"],"HQ9":["Standard","Premium","Other"],"Other":["Other"]},"Zeekr":{"001":["Standard","Premium","Other"],"X":["Standard","Premium","Other"],"7X":["Standard","Premium","Other"],"009":["Standard","Premium","Other"],"Other":["Other"]},"Xpeng":{"G6":["Standard","Premium","Other"],"G9":["Standard","Premium","Other"],"P7":["Standard","Premium","Other"],"Other":["Other"]},"Leapmotor":{"C10":["Standard","Premium","Other"],"C11":["Standard","Premium","Other"],"T03":["Standard","Premium","Other"],"Other":["Other"]},"Bestune":{"T77":["Deluxe","Premium","Other"],"T99":["Standard","Premium","Other"],"B70":["Standard","Premium","Other"],"T55":["Standard","Premium","Other"],"Other":["Other"]},"JAC":{"JS4":["Standard","Full Option","Other"],"JS6":["Standard","Full Option","Other"],"J7":["Standard","Full Option","Other"],"T8":["Single Cab","Double Cab","Other"],"S4":["Standard","Full Option","Other"],"Other":["Other"]},"DFSK":{"Glory 580":["Standard","Full Option","Other"],"Glory 600":["Standard","Full Option","Other"],"Other":["Other"]},"BAIC":{"BJ40":["Standard","Premium","Other"],"X55":["Standard","Premium","Other"],"X7":["Standard","Premium","Other"],"Other":["Other"]},"Great Wall":{"Poer":["Single Cab","Double Cab","Other"],"Wingle":["Single Cab","Double Cab","Other"],"Other":["Other"]},"Maxus":{"T60":["Single Cab","Double Cab","Other"],"T70":["Double Cab","Other"],"D90":["Standard","Premium","Other"],"G50":["Standard","Premium","Other"],"Other":["Other"]},"Mitsubishi":{"Pajero":["GL","GLS","Exceed","Other"],"Pajero Sport":["GLX","4WD","Other"],"Outlander":["GLX","GLS","Other"],"ASX":["GLX","GLS","Other"],"Eclipse Cross":["GLX","GLS","Other"],"Attrage":["GL","GLX","Other"],"Mirage":["GLX","Other"],"L200":["Single Cab","Double Cab","Sportero","Other"],"Xpander":["GLX","Cross","Other"],"Xforce":["Standard","Premium","Other"],"Other":["Other"]},"Mazda":{"Mazda2":["Standard","Full Option","Other"],"Mazda3":["Standard","Full Option","Other"],"Mazda6":["Standard","Full Option","Other"],"CX-3":["Standard","Full Option","Other"],"CX-30":["Standard","Full Option","Other"],"CX-5":["Standard","High","Full Option","Other"],"CX-9":["Standard","Full Option","Other"],"CX-60":["High","Full Option","Signature","Other"],"CX-90":["High","Full Option","Signature","Other"],"MX-5":["Soft Top","RF","Other"],"Other":["Other"]},"Suzuki":{"Swift":["GL","GLX","Sport","Other"],"Dzire":["GL","GLX","Other"],"Baleno":["GL","GLX","Other"],"Ciaz":["GL","GLX","Other"],"Ertiga":["GL","GLX","Other"],"Vitara":["GL","GLX","Other"],"Grand Vitara":["GL","GLX","Hybrid","Other"],"Jimny":["GL","GLX","Other"],"Fronx":["GL","GLX","Other"],"S-Presso":["GL","GLX","Other"],"Other":["Other"]},"Isuzu":{"D-Max":["Single Cab","Double Cab","LS","GT","Other"],"MU-X":["Standard","Premium","Other"],"Other":["Other"]},"Subaru":{"Forester":["Standard","Full Option","Other"],"Outback":["Standard","Full Option","Other"],"Crosstrek":["Standard","Full Option","Other"],"Impreza":["Standard","Full Option","Other"],"WRX":["GT","Other"],"BRZ":["Standard","Full Option","Other"],"Ascent":["Standard","Full Option","Other"],"Solterra":["Standard","Premium","Other"],"Other":["Other"]},"Ram":{"1500":["Tradesman","Big Horn","Laramie","Rebel","Limited","TRX","Other"],"2500":["Tradesman","Big Horn","Laramie","Limited","Other"],"3500":["Tradesman","Big Horn","Laramie","Limited","Other"],"Other":["Other"]},"Cadillac":{"Escalade":["Luxury","Premium Luxury","Sport","Platinum","V","Other"],"CT4":["Luxury","Premium Luxury","Sport","V","Other"],"CT5":["Luxury","Premium Luxury","Sport","V","Other"],"XT4":["Luxury","Premium Luxury","Sport","Other"],"XT5":["Luxury","Premium Luxury","Sport","Other"],"XT6":["Luxury","Premium Luxury","Sport","Other"],"Lyriq":["Luxury","Sport","Other"],"Other":["Other"]},"Lincoln":{"Navigator":["Reserve","Black Label","Other"],"Aviator":["Reserve","Black Label","Other"],"Corsair":["Reserve","Other"],"Nautilus":["Reserve","Black Label","Other"],"MKZ":["Standard","Full Option","Other"],"Continental":["Standard","Full Option","Other"],"Other":["Other"]},"Infiniti":{"Q50":["Luxe","Sport","Red Sport 400","Other"],"Q60":["Luxe","Red Sport 400","Other"],"QX50":["Luxe","Essential","Autograph","Other"],"QX55":["Luxe","Essential","Sensory","Other"],"QX60":["Luxe","Essential","Autograph","Other"],"QX80":["Luxe","Sensory","Autograph","Other"],"Other":["Other"]},"Genesis":{"G70":["Standard","Sport","Other"],"G80":["Standard","Prestige","Other"],"G90":["Prestige","Other"],"GV60":["Standard","Performance","Other"],"GV70":["Standard","Sport","Other"],"GV80":["Standard","Prestige","Other"],"Other":["Other"]},"Lucid":{"Air":["Pure","Touring","Grand Touring","Sapphire","Other"],"Gravity":["Touring","Grand Touring","Other"],"Other":["Other"]},"Mini":{"Cooper":["Cooper","Cooper S","JCW","Other"],"Countryman":["Cooper","Cooper S","JCW","Other"],"Clubman":["Cooper","Cooper S","JCW","Other"],"Convertible":["Cooper","Cooper S","JCW","Other"],"Aceman":["Standard","Premium","Other"],"Other":["Other"]},"Fiat":{"500":["Pop","Lounge","Abarth","Other"],"500X":["Standard","Full Option","Other"],"Tipo":["Standard","Full Option","Other"],"Panda":["Standard","Full Option","Other"],"Doblo":["Standard","Full Option","Other"],"Ducato":["Standard","Full Option","Other"],"Other":["Other"]},"Opel":{"Astra":["Edition","Elegance","GS Line","Other"],"Corsa":["Edition","Elegance","GS Line","Other"],"Mokka":["Edition","Elegance","GS Line","Other"],"Grandland":["Edition","Elegance","Ultimate","Other"],"Crossland":["Standard","Full Option","Other"],"Insignia":["Edition","Elegance","GS Line","Other"],"Other":["Other"]},"Peugeot":{"208":["Active","Allure","GT","Other"],"2008":["Active","Allure","GT","Other"],"308":["Active","Allure","GT","Other"],"3008":["Active","Allure","GT","Other"],"408":["Allure","GT","Other"],"508":["Allure","GT","Other"],"5008":["Active","Allure","GT","Other"],"Partner":["Standard","Full Option","Other"],"Rifter":["Standard","Full Option","Other"],"Landtrek":["Single Cab","Double Cab","Other"],"Traveller":["Standard","Full Option","Other"],"Other":["Other"]},"Renault":{"Megane":["Life","Intens","RS","Other"],"Logan":["Standard","Full Option","Other"],"Sandero":["Life","Stepway","Other"],"Duster":["Life","Intens","Other"],"Koleos":["Life","Intens","Other"],"Captur":["Life","Intens","Other"],"Arkana":["Standard","Full Option","Other"],"Kadjar":["Standard","Full Option","Other"],"Talisman":["Standard","Full Option","Other"],"Dokker":["Standard","Full Option","Other"],"Fluence":["Standard","Full Option","Other"],"Other":["Other"]},"Citroen":{"C3":["Live","Feel","Shine","Other"],"C3 Aircross":["Feel","Shine","Other"],"C4":["Feel","Shine","Other"],"C4 X":["Feel","Shine","Other"],"C5 Aircross":["Feel","Shine","Other"],"C5 X":["Feel","Shine","Other"],"Berlingo":["Standard","Full Option","Other"],"Spacetourer":["Standard","Full Option","Other"],"Other":["Other"]},"Skoda":{"Octavia":["Ambition","Style","RS","Other"],"Superb":["Ambition","Style","Laurin & Klement","Other"],"Kodiaq":["Ambition","Style","Sportline","Other"],"Karoq":["Ambition","Style","Other"],"Kamiq":["Standard","Full Option","Other"],"Fabia":["Standard","Full Option","Other"],"Scala":["Standard","Full Option","Other"],"Enyaq":["Standard","Premium","Other"],"Other":["Other"]},"Seat":{"Leon":["Reference","Style","FR","Other"],"Ibiza":["Reference","Style","FR","Other"],"Arona":["Reference","Style","FR","Other"],"Ateca":["Style","FR","Other"],"Tarraco":["Standard","Full Option","Other"],"Other":["Other"]},"Cupra":{"Formentor":["VZ","Other"],"Leon":["VZ","Other"],"Ateca":["VZ","Other"],"Born":["Standard","Premium","Other"],"Tavascan":["Standard","Premium","Other"],"Terramar":["Standard","Premium","Other"],"Other":["Other"]},"Volvo":{"XC40":["Core","Plus","Ultimate","Other"],"XC60":["Core","Plus","Ultimate","Other"],"XC90":["Core","Plus","Ultimate","Other"],"S60":["Core","Plus","Ultimate","Other"],"S90":["Plus","Ultimate","Other"],"V60":["Standard","Full Option","Other"],"EX30":["Core","Plus","Ultra","Other"],"EX90":["Plus","Ultra","Other"],"EC40":["Standard","Premium","Other"],"Other":["Other"]},"Jaguar":{"F-Pace":["S","SE","HSE","SVR","Other"],"E-Pace":["S","SE","HSE","Other"],"F-Type":["P300","P450","R","Other"],"XF":["Standard","Full Option","Other"],"XE":["Standard","Full Option","Other"],"I-Pace":["Standard","Full Option","Other"],"Other":["Other"]},"Alfa Romeo":{"Giulia":["Sprint","Veloce","Quadrifoglio","Other"],"Stelvio":["Sprint","Veloce","Quadrifoglio","Other"],"Tonale":["Sprint","Veloce","Other"],"Other":["Other"]},"Maserati":{"Ghibli":["GT","Modena","Trofeo","Other"],"Levante":["GT","Modena","Trofeo","Other"],"Quattroporte":["GT","Modena","Trofeo","Other"],"Grecale":["GT","Modena","Trofeo","Other"],"MC20":["Coupe","Cielo","Other"],"Other":["Other"]},"Bentley":{"Continental GT":["V8","Speed","Other"],"Flying Spur":["V8","Speed","Other"],"Bentayga":["V8","Speed","EWB","Other"],"Other":["Other"]},"Aston Martin":{"DB11":["V8","AMR","Other"],"DB12":["Coupe","Volante","Other"],"Vantage":["Coupe","Roadster","Other"],"DBX":["DBX","DBX707","Other"],"Other":["Other"]},"Rolls-Royce":{"Ghost":["Standard","Black Badge","Other"],"Phantom":["Standard","EWB","Other"],"Cullinan":["Standard","Black Badge","Other"],"Wraith":["Standard","Full Option","Other"],"Dawn":["Standard","Full Option","Other"],"Spectre":["Standard","Premium","Other"],"Other":["Other"]},"Lamborghini":{"Huracan":["EVO","Tecnica","STO","Other"],"Urus":["S","Performante","SE","Other"],"Revuelto":["Standard","Premium","Other"],"Temerario":["Standard","Premium","Other"],"Other":["Other"]},"Ferrari":{"Roma":["Coupe","Spider","Other"],"296 GTB":["GTB","GTS","Other"],"SF90":["Stradale","Spider","Other"],"Purosangue":["Standard","Premium","Other"],"F8":["Tributo","Spider","Other"],"812":["Superfast","GTS","Other"],"Other":["Other"]},"McLaren":{"720S":["Coupe","Spider","Other"],"750S":["Coupe","Spider","Other"],"Artura":["Coupe","Spider","Other"],"GT":["Standard","Full Option","Other"],"Other":["Other"]},"Proton":{"Saga":["Standard","Premium","Other"],"Persona":["Standard","Full Option","Other"],"X50":["Standard","Executive","Flagship","Other"],"X70":["Standard","Executive","Premium","Other"],"Other":["Other"]},"KGM":{"Torres":["Standard","Full Option","Other"],"Rexton":["Standard","Full Option","Other"],"Korando":["Standard","Full Option","Other"],"Tivoli":["Standard","Full Option","Other"],"Musso":["Single Cab","Double Cab","Other"],"Other":["Other"]},"Other":{"Other":["Other"]}};
const PHONE_CATALOG = {"Apple":{"iPhone 16 Pro Max":{"storage":["256GB","512GB","1TB"],"color":["Black Titanium","White Titanium","Natural Titanium","Desert Titanium"]},"iPhone 16 Pro":{"storage":["128GB","256GB","512GB","1TB"],"color":["Black Titanium","White Titanium","Natural Titanium","Desert Titanium"]},"iPhone 16 Plus":{"storage":["128GB","256GB","512GB"],"color":["Black","White","Pink","Teal","Ultramarine"]},"iPhone 16":{"storage":["128GB","256GB","512GB"],"color":["Black","White","Pink","Teal","Ultramarine"]},"iPhone 15 Pro Max":{"storage":["256GB","512GB","1TB"],"color":["Natural Titanium","Blue Titanium","White Titanium","Black Titanium"]},"iPhone 15 Pro":{"storage":["128GB","256GB","512GB","1TB"],"color":["Natural Titanium","Blue Titanium","White Titanium","Black Titanium"]},"iPhone 15 Plus":{"storage":["128GB","256GB","512GB"],"color":["Pink","Yellow","Green","Blue","Black"]},"iPhone 15":{"storage":["128GB","256GB","512GB"],"color":["Pink","Yellow","Green","Blue","Black"]},"iPhone 14 Pro Max":{"storage":["128GB","256GB","512GB","1TB"],"color":["Space Black","Silver","Gold","Deep Purple"]},"iPhone 14 Pro":{"storage":["128GB","256GB","512GB","1TB"],"color":["Space Black","Silver","Gold","Deep Purple"]},"iPhone 14 Plus":{"storage":["128GB","256GB","512GB"],"color":["Midnight","Starlight","Blue","Purple","Red","Yellow"]},"iPhone 14":{"storage":["128GB","256GB","512GB"],"color":["Midnight","Starlight","Blue","Purple","Red","Yellow"]},"iPhone 13 Pro Max":{"storage":["128GB","256GB","512GB","1TB"],"color":["Graphite","Silver","Gold","Sierra Blue","Alpine Green"]},"iPhone 13 Pro":{"storage":["128GB","256GB","512GB","1TB"],"color":["Graphite","Silver","Gold","Sierra Blue","Alpine Green"]},"iPhone 13":{"storage":["128GB","256GB","512GB"],"color":["Midnight","Starlight","Blue","Pink","Red","Green"]},"iPhone 13 mini":{"storage":["128GB","256GB","512GB"],"color":["Midnight","Starlight","Blue","Pink","Red","Green"]},"iPhone 12 Pro Max":{"storage":["128GB","256GB","512GB"],"color":["Graphite","Silver","Gold","Pacific Blue"]},"iPhone 12 Pro":{"storage":["128GB","256GB","512GB"],"color":["Graphite","Silver","Gold","Pacific Blue"]},"iPhone 12":{"storage":["64GB","128GB","256GB"],"color":["Black","White","Red","Green","Blue","Purple"]},"iPhone 12 mini":{"storage":["64GB","128GB","256GB"],"color":["Black","White","Red","Green","Blue","Purple"]},"iPhone 11 Pro Max":{"storage":["64GB","256GB","512GB"],"color":["Space Gray","Silver","Gold","Midnight Green"]},"iPhone 11 Pro":{"storage":["64GB","256GB","512GB"],"color":["Space Gray","Silver","Gold","Midnight Green"]},"iPhone 11":{"storage":["64GB","128GB","256GB"],"color":["Black","White","Red","Yellow","Purple","Green"]},"iPhone XS Max":{"storage":["64GB","256GB","512GB"],"color":["Space Gray","Silver","Gold"]},"iPhone XS":{"storage":["64GB","256GB","512GB"],"color":["Space Gray","Silver","Gold"]},"iPhone XR":{"storage":["64GB","128GB","256GB"],"color":["Black","White","Red","Yellow","Coral","Blue"]},"iPhone X":{"storage":["64GB","256GB"],"color":["Space Gray","Silver"]},"iPhone SE (3rd gen)":{"storage":["64GB","128GB","256GB"],"color":["Midnight","Starlight","Red"]},"iPhone 17 Pro Max":{"storage":["256GB","512GB","1TB","2TB"],"color":["Silver","Cosmic Orange","Deep Blue","Other"]},"iPhone 17 Pro":{"storage":["256GB","512GB","1TB"],"color":["Silver","Cosmic Orange","Deep Blue","Other"]},"iPhone Air":{"storage":["256GB","512GB","1TB"],"color":["Sky Blue","Light Gold","Cloud White","Space Black","Other"]},"iPhone 17":{"storage":["256GB","512GB"],"color":["Black","White","Mist Blue","Sage","Lavender","Other"]},"iPhone 16e":{"storage":["128GB","256GB","512GB"],"color":["Black","White","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Samsung":{"Galaxy S24 Ultra":{"storage":["256GB","512GB","1TB"],"color":["Titanium Black","Titanium Gray","Titanium Violet","Titanium Yellow"]},"Galaxy S24+":{"storage":["256GB","512GB"],"color":["Onyx Black","Marble Gray","Cobalt Violet","Amber Yellow"]},"Galaxy S24":{"storage":["128GB","256GB","512GB"],"color":["Onyx Black","Marble Gray","Cobalt Violet","Amber Yellow"]},"Galaxy S23 Ultra":{"storage":["256GB","512GB","1TB"],"color":["Phantom Black","Cream","Green","Lavender"]},"Galaxy S23+":{"storage":["256GB","512GB"],"color":["Phantom Black","Cream","Green","Lavender"]},"Galaxy S23":{"storage":["128GB","256GB"],"color":["Phantom Black","Cream","Green","Lavender"]},"Galaxy S22 Ultra":{"storage":["128GB","256GB","512GB","1TB"],"color":["Phantom Black","Phantom White","Burgundy","Green"]},"Galaxy S22+":{"storage":["128GB","256GB"],"color":["Phantom Black","Phantom White","Pink Gold","Green"]},"Galaxy S22":{"storage":["128GB","256GB"],"color":["Phantom Black","Phantom White","Pink Gold","Green"]},"Galaxy Z Fold 6":{"storage":["256GB","512GB","1TB"],"color":["Silver Shadow","Pink","Navy"]},"Galaxy Z Fold 5":{"storage":["256GB","512GB","1TB"],"color":["Phantom Black","Cream","Icy Blue"]},"Galaxy Z Flip 6":{"storage":["256GB","512GB"],"color":["Silver Shadow","Blue","Yellow","Mint"]},"Galaxy Z Flip 5":{"storage":["256GB","512GB"],"color":["Mint","Graphite","Cream","Lavender"]},"Galaxy Note 20 Ultra":{"storage":["128GB","256GB","512GB"],"color":["Mystic Bronze","Mystic Black","Mystic White"]},"Galaxy Note 20":{"storage":["128GB","256GB"],"color":["Mystic Bronze","Mystic Gray","Mystic Green"]},"Galaxy A55":{"storage":["128GB","256GB"],"color":["Awesome Lilac","Awesome Iceblue","Awesome Navy","Awesome Lemon"]},"Galaxy A35":{"storage":["128GB","256GB"],"color":["Awesome Lilac","Awesome Iceblue","Awesome Navy","Awesome Lemon"]},"Galaxy A15":{"storage":["128GB","256GB"],"color":["Blue Black","Blue","Yellow","Light Blue"]},"Galaxy S25 Ultra":{"storage":["256GB","512GB","1TB"],"color":["Titanium Black","Titanium Gray","Titanium Silverblue","Titanium Whitesilver","Other"]},"Galaxy S25+":{"storage":["256GB","512GB"],"color":["Navy","Silver Shadow","Icyblue","Mint","Other"]},"Galaxy S25":{"storage":["128GB","256GB","512GB"],"color":["Navy","Silver Shadow","Icyblue","Mint","Other"]},"Galaxy S24 FE":{"storage":["128GB","256GB","512GB"],"color":["Black","White","Blue","Other"]},"Galaxy Z Fold 7":{"storage":["256GB","512GB","1TB"],"color":["Blue Shadow","Silver Shadow","Jetblack","Other"]},"Galaxy Z Flip 7":{"storage":["256GB","512GB"],"color":["Blue Shadow","Coralred","Jetblack","Mint","Other"]},"Galaxy A56":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Galaxy A36":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Galaxy A26":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Galaxy A16":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Galaxy A06":{"storage":["64GB","128GB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Xiaomi":{"Xiaomi 14 Ultra":{"storage":["256GB","512GB","1TB"],"color":["Black","White","Blue"]},"Xiaomi 14 Pro":{"storage":["256GB","512GB","1TB"],"color":["Black","White","Green"]},"Xiaomi 14":{"storage":["256GB","512GB","1TB"],"color":["Black","White","Jade Green","Pink"]},"Xiaomi 13 Pro":{"storage":["256GB","512GB","1TB"],"color":["Ceramic Black","Ceramic White","Flora Green"]},"Xiaomi 13":{"storage":["128GB","256GB","512GB"],"color":["Black","White","Flora Green","Mountain Blue"]},"Redmi Note 13 Pro":{"storage":["128GB","256GB","512GB"],"color":["Midnight Black","Forest Green","Lavender Purple","Aurora Purple"]},"Redmi Note 13":{"storage":["128GB","256GB"],"color":["Midnight Black","Mint Green","Ice Blue"]},"Poco F6 Pro":{"storage":["256GB","512GB","1TB"],"color":["Black","White"]},"Poco F6":{"storage":["256GB","512GB"],"color":["Black","White","Titan","Green"]},"Xiaomi 15 Ultra":{"storage":["256GB","512GB","1TB"],"color":["Black","White","Blue","Other"]},"Xiaomi 15":{"storage":["256GB","512GB","1TB"],"color":["Black","White","Blue","Other"]},"Redmi Note 14 Pro":{"storage":["128GB","256GB","512GB"],"color":["Black","White","Blue","Other"]},"Redmi Note 14":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Poco X7 Pro":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Huawei":{"Pura 70 Ultra":{"storage":["512GB","1TB"],"color":["Black","Brown","Green","White"]},"Pura 70 Pro+":{"storage":["512GB","1TB"],"color":["Black","Pink","Purple"]},"Pura 70 Pro":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Green"]},"Mate 60 Pro+":{"storage":["512GB","1TB"],"color":["Black","White","Purple","Green"]},"Mate 60 Pro":{"storage":["256GB","512GB","1TB"],"color":["Black","White","Green","Purple"]},"Mate 60":{"storage":["256GB","512GB"],"color":["Black","White","Purple","Green"]},"P60 Pro":{"storage":["256GB","512GB","1TB"],"color":["Rococo Pearl","Feather Black","Emerald Green"]},"Nova 12 Ultra":{"storage":["256GB","512GB"],"color":["Black","Green","Sky","Pink"]},"Pura 80 Ultra":{"storage":["512GB","1TB"],"color":["Black","White","Blue","Other"]},"Pura 80 Pro":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"Mate X6":{"storage":["512GB"],"color":["Black","White","Blue","Other"]},"Nova 13 Pro":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"Nova 13":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Honor":{"Magic 6 Pro":{"storage":["256GB","512GB","1TB"],"color":["Black","Green","Purple"]},"Magic 6":{"storage":["256GB","512GB"],"color":["Black","Green","White"]},"Magic V2":{"storage":["256GB","512GB","1TB"],"color":["Black","Purple","Silk Black"]},"Magic V3":{"storage":["256GB","512GB","1TB"],"color":["Black","Red","Green","Tundra Brown"]},"Honor 200 Pro":{"storage":["256GB","512GB"],"color":["Black","White","Purple","Green"]},"Magic 7 Pro":{"storage":["256GB","512GB","1TB"],"color":["Black","White","Blue","Other"]},"Honor 400 Pro":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"Honor 400":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Honor X9c":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"Honor X8c":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Oppo":{"Find X7 Ultra":{"storage":["256GB","512GB","1TB"],"color":["Black","Blue","Brown"]},"Find X7":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Brown"]},"Reno 12 Pro":{"storage":["256GB","512GB"],"color":["Black","Purple","Green"]},"Reno 12":{"storage":["256GB","512GB"],"color":["Black","Purple","Green","White"]},"Find X8 Pro":{"storage":["256GB","512GB","1TB"],"color":["Black","White","Blue","Other"]},"Find X8":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"Reno 13 Pro":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"Reno 13":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"A5 Pro":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"OnePlus":{"OnePlus 12":{"storage":["256GB","512GB","1TB"],"color":["Silky Black","Flowy Emerald","Pale Green"]},"OnePlus 11":{"storage":["128GB","256GB","512GB"],"color":["Titan Black","Eternal Green","Marble Odyssey"]},"OnePlus Nord 4":{"storage":["256GB","512GB"],"color":["Mercurial Silver","Obsidian Midnight","Oasis Green"]},"OnePlus 13":{"storage":["256GB","512GB","1TB"],"color":["Black","White","Blue","Other"]},"OnePlus 13R":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Google":{"Pixel 9 Pro XL":{"storage":["256GB","512GB","1TB"],"color":["Obsidian","Porcelain","Hazel","Rose Quartz"]},"Pixel 9 Pro":{"storage":["128GB","256GB","512GB","1TB"],"color":["Obsidian","Porcelain","Hazel","Rose Quartz"]},"Pixel 9":{"storage":["128GB","256GB"],"color":["Obsidian","Porcelain","Wintergreen","Peony"]},"Pixel 8 Pro":{"storage":["128GB","256GB","512GB","1TB"],"color":["Obsidian","Porcelain","Bay"]},"Pixel 8":{"storage":["128GB","256GB"],"color":["Obsidian","Hazel","Rose","Mint"]},"Pixel 7 Pro":{"storage":["128GB","256GB","512GB"],"color":["Obsidian","Snow","Hazel"]},"Pixel 7":{"storage":["128GB","256GB"],"color":["Obsidian","Snow","Lemongrass"]},"Pixel 10 Pro XL":{"storage":["256GB","512GB","1TB"],"color":["Moonstone","Jade","Porcelain","Obsidian","Other"]},"Pixel 10 Pro":{"storage":["128GB","256GB","512GB","1TB"],"color":["Moonstone","Jade","Porcelain","Obsidian","Other"]},"Pixel 10":{"storage":["128GB","256GB"],"color":["Indigo","Frost","Lemongrass","Obsidian","Other"]},"Pixel 9a":{"storage":["128GB","256GB"],"color":["Obsidian","Porcelain","Iris","Peony","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Nothing":{"Phone (2a)":{"storage":["128GB","256GB"],"color":["Black","White","Milk"]},"Phone (2)":{"storage":["128GB","256GB","512GB"],"color":["White","Dark Gray"]},"Phone (3)":{"storage":["256GB","512GB"],"color":["Black","White","Other"]},"Phone (3a) Pro":{"storage":["128GB","256GB"],"color":["Black","White","Other"]},"Phone (3a)":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Realme":{"GT 7 Pro":{"storage":["256GB","512GB","1TB"],"color":["Black","White","Blue","Other"]},"GT 6":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"14 Pro+":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"13 Pro+":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"13 Pro":{"storage":["128GB","256GB","512GB"],"color":["Black","White","Blue","Other"]},"12 Pro+":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"12+":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"11":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"C75":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"C67":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"C65":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"C55":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Note 60":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Note 50":{"storage":["64GB","128GB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Vivo":{"X200 Pro":{"storage":["256GB","512GB","1TB"],"color":["Black","White","Blue","Other"]},"X200":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"X100 Pro":{"storage":["256GB","512GB","1TB"],"color":["Black","White","Blue","Other"]},"V40":{"storage":["128GB","256GB","512GB"],"color":["Black","White","Blue","Other"]},"V40 Lite":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"V30":{"storage":["128GB","256GB","512GB"],"color":["Black","White","Blue","Other"]},"Y28":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Y18":{"storage":["64GB","128GB"],"color":["Black","White","Blue","Other"]},"Y03":{"storage":["64GB","128GB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Infinix":{"Hot 50 Pro+":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Hot 50":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Hot 40 Pro":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Hot 40":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Note 40 Pro":{"storage":["256GB"],"color":["Black","White","Blue","Other"]},"Note 40":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Zero 40":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"GT 20 Pro":{"storage":["256GB"],"color":["Black","White","Blue","Other"]},"Smart 9":{"storage":["64GB","128GB"],"color":["Black","White","Blue","Other"]},"Smart 8":{"storage":["64GB","128GB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Tecno":{"Camon 30 Premier":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"Camon 30":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Spark 20 Pro":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Spark 20":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Spark Go 2024":{"storage":["64GB","128GB"],"color":["Black","White","Blue","Other"]},"Pova 6 Pro":{"storage":["256GB"],"color":["Black","White","Blue","Other"]},"Phantom V Fold":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"Phantom V Flip":{"storage":["256GB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Motorola":{"Edge 50 Pro":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"Edge 50 Fusion":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Moto G85":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Moto G54":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Razr 50 Ultra":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Sony":{"Xperia 1 VI":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"Xperia 5 V":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Xperia 10 VI":{"storage":["128GB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Nokia":{"G42":{"storage":["128GB"],"color":["Black","White","Blue","Other"]},"C32":{"storage":["64GB","128GB"],"color":["Black","White","Blue","Other"]},"X30":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"G22":{"storage":["64GB","128GB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Nubia":{"RedMagic 9 Pro":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"Z60 Ultra":{"storage":["256GB","512GB","1TB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"iQOO":{"iQOO 12":{"storage":["256GB","512GB","1TB"],"color":["Black","White","Blue","Other"]},"Neo9 Pro":{"storage":["128GB","256GB","512GB"],"color":["Black","White","Blue","Other"]},"Z9":{"storage":["128GB","256GB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Asus":{"ROG Phone 8 Pro":{"storage":["256GB","512GB","1TB"],"color":["Black","White","Blue","Other"]},"Zenfone 11 Ultra":{"storage":["256GB","512GB"],"color":["Black","White","Blue","Other"]},"Other":{"storage":["Other"],"color":["Other"]}},"Other":{"Other":{"storage":["Other"],"color":["Other"]}}};
const TAXONOMY_CATALOGS = {"electronics_brands":{"kind":"brands_by_subcategory","groups":{"laptops":[{"key":"Apple","labels":{"ar":"Apple","en":"Apple","ur":"Apple","hi":"Apple","bn":"Apple","fr":"Apple"}},{"key":"Dell","labels":{"ar":"Dell","en":"Dell","ur":"Dell","hi":"Dell","bn":"Dell","fr":"Dell"}},{"key":"HP","labels":{"ar":"HP","en":"HP","ur":"HP","hi":"HP","bn":"HP","fr":"HP"}},{"key":"Lenovo","labels":{"ar":"Lenovo","en":"Lenovo","ur":"Lenovo","hi":"Lenovo","bn":"Lenovo","fr":"Lenovo"}},{"key":"ASUS","labels":{"ar":"ASUS","en":"ASUS","ur":"ASUS","hi":"ASUS","bn":"ASUS","fr":"ASUS"}},{"key":"Acer","labels":{"ar":"Acer","en":"Acer","ur":"Acer","hi":"Acer","bn":"Acer","fr":"Acer"}},{"key":"MSI","labels":{"ar":"MSI","en":"MSI","ur":"MSI","hi":"MSI","bn":"MSI","fr":"MSI"}},{"key":"Microsoft","labels":{"ar":"Microsoft","en":"Microsoft","ur":"Microsoft","hi":"Microsoft","bn":"Microsoft","fr":"Microsoft"}},{"key":"Huawei","labels":{"ar":"Huawei","en":"Huawei","ur":"Huawei","hi":"Huawei","bn":"Huawei","fr":"Huawei"}},{"key":"Samsung","labels":{"ar":"Samsung","en":"Samsung","ur":"Samsung","hi":"Samsung","bn":"Samsung","fr":"Samsung"}},{"key":"LG","labels":{"ar":"LG","en":"LG","ur":"LG","hi":"LG","bn":"LG","fr":"LG"}},{"key":"Razer","labels":{"ar":"Razer","en":"Razer","ur":"Razer","hi":"Razer","bn":"Razer","fr":"Razer"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"desktops":[{"key":"Apple","labels":{"ar":"Apple","en":"Apple","ur":"Apple","hi":"Apple","bn":"Apple","fr":"Apple"}},{"key":"Dell","labels":{"ar":"Dell","en":"Dell","ur":"Dell","hi":"Dell","bn":"Dell","fr":"Dell"}},{"key":"HP","labels":{"ar":"HP","en":"HP","ur":"HP","hi":"HP","bn":"HP","fr":"HP"}},{"key":"Lenovo","labels":{"ar":"Lenovo","en":"Lenovo","ur":"Lenovo","hi":"Lenovo","bn":"Lenovo","fr":"Lenovo"}},{"key":"ASUS","labels":{"ar":"ASUS","en":"ASUS","ur":"ASUS","hi":"ASUS","bn":"ASUS","fr":"ASUS"}},{"key":"Acer","labels":{"ar":"Acer","en":"Acer","ur":"Acer","hi":"Acer","bn":"Acer","fr":"Acer"}},{"key":"MSI","labels":{"ar":"MSI","en":"MSI","ur":"MSI","hi":"MSI","bn":"MSI","fr":"MSI"}},{"key":"Microsoft","labels":{"ar":"Microsoft","en":"Microsoft","ur":"Microsoft","hi":"Microsoft","bn":"Microsoft","fr":"Microsoft"}},{"key":"Huawei","labels":{"ar":"Huawei","en":"Huawei","ur":"Huawei","hi":"Huawei","bn":"Huawei","fr":"Huawei"}},{"key":"Samsung","labels":{"ar":"Samsung","en":"Samsung","ur":"Samsung","hi":"Samsung","bn":"Samsung","fr":"Samsung"}},{"key":"LG","labels":{"ar":"LG","en":"LG","ur":"LG","hi":"LG","bn":"LG","fr":"LG"}},{"key":"Razer","labels":{"ar":"Razer","en":"Razer","ur":"Razer","hi":"Razer","bn":"Razer","fr":"Razer"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"monitors":[{"key":"Samsung","labels":{"ar":"Samsung","en":"Samsung","ur":"Samsung","hi":"Samsung","bn":"Samsung","fr":"Samsung"}},{"key":"LG","labels":{"ar":"LG","en":"LG","ur":"LG","hi":"LG","bn":"LG","fr":"LG"}},{"key":"Dell","labels":{"ar":"Dell","en":"Dell","ur":"Dell","hi":"Dell","bn":"Dell","fr":"Dell"}},{"key":"HP","labels":{"ar":"HP","en":"HP","ur":"HP","hi":"HP","bn":"HP","fr":"HP"}},{"key":"ASUS","labels":{"ar":"ASUS","en":"ASUS","ur":"ASUS","hi":"ASUS","bn":"ASUS","fr":"ASUS"}},{"key":"Acer","labels":{"ar":"Acer","en":"Acer","ur":"Acer","hi":"Acer","bn":"Acer","fr":"Acer"}},{"key":"MSI","labels":{"ar":"MSI","en":"MSI","ur":"MSI","hi":"MSI","bn":"MSI","fr":"MSI"}},{"key":"BenQ","labels":{"ar":"BenQ","en":"BenQ","ur":"BenQ","hi":"BenQ","bn":"BenQ","fr":"BenQ"}},{"key":"ViewSonic","labels":{"ar":"ViewSonic","en":"ViewSonic","ur":"ViewSonic","hi":"ViewSonic","bn":"ViewSonic","fr":"ViewSonic"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"tv":[{"key":"Samsung","labels":{"ar":"Samsung","en":"Samsung","ur":"Samsung","hi":"Samsung","bn":"Samsung","fr":"Samsung"}},{"key":"LG","labels":{"ar":"LG","en":"LG","ur":"LG","hi":"LG","bn":"LG","fr":"LG"}},{"key":"Sony","labels":{"ar":"Sony","en":"Sony","ur":"Sony","hi":"Sony","bn":"Sony","fr":"Sony"}},{"key":"TCL","labels":{"ar":"TCL","en":"TCL","ur":"TCL","hi":"TCL","bn":"TCL","fr":"TCL"}},{"key":"Hisense","labels":{"ar":"Hisense","en":"Hisense","ur":"Hisense","hi":"Hisense","bn":"Hisense","fr":"Hisense"}},{"key":"Toshiba","labels":{"ar":"Toshiba","en":"Toshiba","ur":"Toshiba","hi":"Toshiba","bn":"Toshiba","fr":"Toshiba"}},{"key":"Panasonic","labels":{"ar":"Panasonic","en":"Panasonic","ur":"Panasonic","hi":"Panasonic","bn":"Panasonic","fr":"Panasonic"}},{"key":"Philips","labels":{"ar":"Philips","en":"Philips","ur":"Philips","hi":"Philips","bn":"Philips","fr":"Philips"}},{"key":"Xiaomi","labels":{"ar":"Xiaomi","en":"Xiaomi","ur":"Xiaomi","hi":"Xiaomi","bn":"Xiaomi","fr":"Xiaomi"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"audio":[{"key":"Sony","labels":{"ar":"Sony","en":"Sony","ur":"Sony","hi":"Sony","bn":"Sony","fr":"Sony"}},{"key":"Bose","labels":{"ar":"Bose","en":"Bose","ur":"Bose","hi":"Bose","bn":"Bose","fr":"Bose"}},{"key":"JBL","labels":{"ar":"JBL","en":"JBL","ur":"JBL","hi":"JBL","bn":"JBL","fr":"JBL"}},{"key":"Apple","labels":{"ar":"Apple","en":"Apple","ur":"Apple","hi":"Apple","bn":"Apple","fr":"Apple"}},{"key":"Samsung","labels":{"ar":"Samsung","en":"Samsung","ur":"Samsung","hi":"Samsung","bn":"Samsung","fr":"Samsung"}},{"key":"Anker","labels":{"ar":"Anker","en":"Anker","ur":"Anker","hi":"Anker","bn":"Anker","fr":"Anker"}},{"key":"Beats","labels":{"ar":"Beats","en":"Beats","ur":"Beats","hi":"Beats","bn":"Beats","fr":"Beats"}},{"key":"Sennheiser","labels":{"ar":"Sennheiser","en":"Sennheiser","ur":"Sennheiser","hi":"Sennheiser","bn":"Sennheiser","fr":"Sennheiser"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"cameras":[{"key":"Canon","labels":{"ar":"Canon","en":"Canon","ur":"Canon","hi":"Canon","bn":"Canon","fr":"Canon"}},{"key":"Nikon","labels":{"ar":"Nikon","en":"Nikon","ur":"Nikon","hi":"Nikon","bn":"Nikon","fr":"Nikon"}},{"key":"Sony","labels":{"ar":"Sony","en":"Sony","ur":"Sony","hi":"Sony","bn":"Sony","fr":"Sony"}},{"key":"Fujifilm","labels":{"ar":"Fujifilm","en":"Fujifilm","ur":"Fujifilm","hi":"Fujifilm","bn":"Fujifilm","fr":"Fujifilm"}},{"key":"GoPro","labels":{"ar":"GoPro","en":"GoPro","ur":"GoPro","hi":"GoPro","bn":"GoPro","fr":"GoPro"}},{"key":"DJI","labels":{"ar":"DJI","en":"DJI","ur":"DJI","hi":"DJI","bn":"DJI","fr":"DJI"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"appliances":[{"key":"LG","labels":{"ar":"LG","en":"LG","ur":"LG","hi":"LG","bn":"LG","fr":"LG"}},{"key":"Samsung","labels":{"ar":"Samsung","en":"Samsung","ur":"Samsung","hi":"Samsung","bn":"Samsung","fr":"Samsung"}},{"key":"Toshiba","labels":{"ar":"Toshiba","en":"Toshiba","ur":"Toshiba","hi":"Toshiba","bn":"Toshiba","fr":"Toshiba"}},{"key":"Panasonic","labels":{"ar":"Panasonic","en":"Panasonic","ur":"Panasonic","hi":"Panasonic","bn":"Panasonic","fr":"Panasonic"}},{"key":"Hitachi","labels":{"ar":"Hitachi","en":"Hitachi","ur":"Hitachi","hi":"Hitachi","bn":"Hitachi","fr":"Hitachi"}},{"key":"Sharp","labels":{"ar":"Sharp","en":"Sharp","ur":"Sharp","hi":"Sharp","bn":"Sharp","fr":"Sharp"}},{"key":"Whirlpool","labels":{"ar":"Whirlpool","en":"Whirlpool","ur":"Whirlpool","hi":"Whirlpool","bn":"Whirlpool","fr":"Whirlpool"}},{"key":"Bosch","labels":{"ar":"Bosch","en":"Bosch","ur":"Bosch","hi":"Bosch","bn":"Bosch","fr":"Bosch"}},{"key":"Siemens","labels":{"ar":"Siemens","en":"Siemens","ur":"Siemens","hi":"Siemens","bn":"Siemens","fr":"Siemens"}},{"key":"Midea","labels":{"ar":"Midea","en":"Midea","ur":"Midea","hi":"Midea","bn":"Midea","fr":"Midea"}},{"key":"Haier","labels":{"ar":"Haier","en":"Haier","ur":"Haier","hi":"Haier","bn":"Haier","fr":"Haier"}},{"key":"Carrier","labels":{"ar":"Carrier","en":"Carrier","ur":"Carrier","hi":"Carrier","bn":"Carrier","fr":"Carrier"}},{"key":"Gree","labels":{"ar":"Gree","en":"Gree","ur":"Gree","hi":"Gree","bn":"Gree","fr":"Gree"}},{"key":"Tornado","labels":{"ar":"Tornado","en":"Tornado","ur":"Tornado","hi":"Tornado","bn":"Tornado","fr":"Tornado"}},{"key":"Fresh","labels":{"ar":"Fresh","en":"Fresh","ur":"Fresh","hi":"Fresh","bn":"Fresh","fr":"Fresh"}},{"key":"ZANUSSI","labels":{"ar":"ZANUSSI","en":"ZANUSSI","ur":"ZANUSSI","hi":"ZANUSSI","bn":"ZANUSSI","fr":"ZANUSSI"}},{"key":"Daewoo","labels":{"ar":"Daewoo","en":"Daewoo","ur":"Daewoo","hi":"Daewoo","bn":"Daewoo","fr":"Daewoo"}},{"key":"Sony","labels":{"ar":"Sony","en":"Sony","ur":"Sony","hi":"Sony","bn":"Sony","fr":"Sony"}},{"key":"Hoover","labels":{"ar":"Hoover","en":"Hoover","ur":"Hoover","hi":"Hoover","bn":"Hoover","fr":"Hoover"}},{"key":"Westpoint","labels":{"ar":"Westpoint","en":"Westpoint","ur":"Westpoint","hi":"Westpoint","bn":"Westpoint","fr":"Westpoint"}},{"key":"GE","labels":{"ar":"GE","en":"GE","ur":"GE","hi":"GE","bn":"GE","fr":"GE"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"ac_cooling":[{"key":"LG","labels":{"ar":"LG","en":"LG","ur":"LG","hi":"LG","bn":"LG","fr":"LG"}},{"key":"Samsung","labels":{"ar":"Samsung","en":"Samsung","ur":"Samsung","hi":"Samsung","bn":"Samsung","fr":"Samsung"}},{"key":"Carrier","labels":{"ar":"Carrier","en":"Carrier","ur":"Carrier","hi":"Carrier","bn":"Carrier","fr":"Carrier"}},{"key":"Gree","labels":{"ar":"Gree","en":"Gree","ur":"Gree","hi":"Gree","bn":"Gree","fr":"Gree"}},{"key":"Midea","labels":{"ar":"Midea","en":"Midea","ur":"Midea","hi":"Midea","bn":"Midea","fr":"Midea"}},{"key":"Haier","labels":{"ar":"Haier","en":"Haier","ur":"Haier","hi":"Haier","bn":"Haier","fr":"Haier"}},{"key":"Toshiba","labels":{"ar":"Toshiba","en":"Toshiba","ur":"Toshiba","hi":"Toshiba","bn":"Toshiba","fr":"Toshiba"}},{"key":"Panasonic","labels":{"ar":"Panasonic","en":"Panasonic","ur":"Panasonic","hi":"Panasonic","bn":"Panasonic","fr":"Panasonic"}},{"key":"Sharp","labels":{"ar":"Sharp","en":"Sharp","ur":"Sharp","hi":"Sharp","bn":"Sharp","fr":"Sharp"}},{"key":"Tornado","labels":{"ar":"Tornado","en":"Tornado","ur":"Tornado","hi":"Tornado","bn":"Tornado","fr":"Tornado"}},{"key":"Fresh","labels":{"ar":"Fresh","en":"Fresh","ur":"Fresh","hi":"Fresh","bn":"Fresh","fr":"Fresh"}},{"key":"ZANUSSI","labels":{"ar":"ZANUSSI","en":"ZANUSSI","ur":"ZANUSSI","hi":"ZANUSSI","bn":"ZANUSSI","fr":"ZANUSSI"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"networking":[{"key":"TP-Link","labels":{"ar":"TP-Link","en":"TP-Link","ur":"TP-Link","hi":"TP-Link","bn":"TP-Link","fr":"TP-Link"}},{"key":"Huawei","labels":{"ar":"Huawei","en":"Huawei","ur":"Huawei","hi":"Huawei","bn":"Huawei","fr":"Huawei"}},{"key":"Cisco","labels":{"ar":"Cisco","en":"Cisco","ur":"Cisco","hi":"Cisco","bn":"Cisco","fr":"Cisco"}},{"key":"Netgear","labels":{"ar":"Netgear","en":"Netgear","ur":"Netgear","hi":"Netgear","bn":"Netgear","fr":"Netgear"}},{"key":"ASUS","labels":{"ar":"ASUS","en":"ASUS","ur":"ASUS","hi":"ASUS","bn":"ASUS","fr":"ASUS"}},{"key":"D-Link","labels":{"ar":"D-Link","en":"D-Link","ur":"D-Link","hi":"D-Link","bn":"D-Link","fr":"D-Link"}},{"key":"Ubiquiti","labels":{"ar":"Ubiquiti","en":"Ubiquiti","ur":"Ubiquiti","hi":"Ubiquiti","bn":"Ubiquiti","fr":"Ubiquiti"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"printers":[{"key":"HP","labels":{"ar":"HP","en":"HP","ur":"HP","hi":"HP","bn":"HP","fr":"HP"}},{"key":"Canon","labels":{"ar":"Canon","en":"Canon","ur":"Canon","hi":"Canon","bn":"Canon","fr":"Canon"}},{"key":"Epson","labels":{"ar":"Epson","en":"Epson","ur":"Epson","hi":"Epson","bn":"Epson","fr":"Epson"}},{"key":"Brother","labels":{"ar":"Brother","en":"Brother","ur":"Brother","hi":"Brother","bn":"Brother","fr":"Brother"}},{"key":"Samsung","labels":{"ar":"Samsung","en":"Samsung","ur":"Samsung","hi":"Samsung","bn":"Samsung","fr":"Samsung"}},{"key":"Xerox","labels":{"ar":"Xerox","en":"Xerox","ur":"Xerox","hi":"Xerox","bn":"Xerox","fr":"Xerox"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}]}},"appliance_types":{"kind":"types","entries":[{"key":"refrigerator","labels":{"ar":"\u062b\u0644\u0627\u062c\u0629","en":"Refrigerator","ur":"\u0631\u06cc\u0641\u0631\u06cc\u062c\u0631\u06cc\u0679\u0631","hi":"\u0930\u0947\u092b\u094d\u0930\u093f\u091c\u0930\u0947\u091f\u0930","bn":"\u09b0\u09c7\u09ab\u09cd\u09b0\u09bf\u099c\u09be\u09b0\u09c7\u099f\u09b0","fr":"R\u00e9frig\u00e9rateur"},"label_ar_by_country":{"EG":"\u062a\u0644\u0627\u062c\u0629"},"search_synonyms_ar":["\u062b\u0644\u0627\u062c\u0629","\u062a\u0644\u0627\u062c\u0629"]},{"key":"washing_machine","labels":{"ar":"\u063a\u0633\u0627\u0644\u0629 \u0645\u0644\u0627\u0628\u0633","en":"Washing Machine","ur":"\u0648\u0627\u0634\u0646\u06af \u0645\u0634\u06cc\u0646","hi":"\u0935\u0949\u0936\u093f\u0902\u0917 \u092e\u0936\u0940\u0928","bn":"\u0993\u09af\u09bc\u09be\u09b6\u09bf\u0982 \u09ae\u09c7\u09b6\u09bf\u09a8","fr":"Machine \u00e0 laver"}},{"key":"dryer","labels":{"ar":"\u0646\u0634\u0627\u0641\u0629","en":"Dryer","ur":"\u0688\u0631\u0627\u0626\u0631","hi":"\u0921\u094d\u0930\u093e\u092f\u0930","bn":"\u09a1\u09cd\u09b0\u09be\u09af\u09bc\u09be\u09b0","fr":"S\u00e8che-linge"},"label_ar_by_country":{"EG":"\u0645\u062c\u0641\u0641 \u0645\u0644\u0627\u0628\u0633"}},{"key":"dishwasher","labels":{"ar":"\u063a\u0633\u0627\u0644\u0629 \u0635\u062d\u0648\u0646","en":"Dishwasher","ur":"\u0688\u0634 \u0648\u0627\u0634\u0631","hi":"\u0921\u093f\u0936\u0935\u0949\u0936\u0930","bn":"\u09a1\u09bf\u09b6\u0993\u09af\u09bc\u09be\u09b6\u09be\u09b0","fr":"Lave-vaisselle"},"label_ar_by_country":{"EG":"\u063a\u0633\u0627\u0644\u0629 \u0623\u0637\u0628\u0627\u0642"},"search_synonyms_ar":["\u063a\u0633\u0627\u0644\u0629 \u0635\u062d\u0648\u0646","\u063a\u0633\u0627\u0644\u0629 \u0623\u0637\u0628\u0627\u0642"]},{"key":"electric_oven","labels":{"ar":"\u0641\u0631\u0646 \u0643\u0647\u0631\u0628\u0627\u0626\u064a","en":"Electric Oven","ur":"\u0627\u0644\u06cc\u06a9\u0679\u0631\u06a9 \u0627\u0648\u0648\u0646","hi":"\u0907\u0932\u0947\u0915\u094d\u091f\u094d\u0930\u093f\u0915 \u0913\u0935\u0928","bn":"\u0987\u09b2\u09c7\u0995\u099f\u09cd\u09b0\u09bf\u0995 \u0993\u09ad\u09c7\u09a8","fr":"Four \u00e9lectrique"}},{"key":"gas_oven","labels":{"ar":"\u0641\u0631\u0646 \u063a\u0627\u0632","en":"Gas Oven","ur":"\u06af\u06cc\u0633 \u0627\u0648\u0648\u0646","hi":"\u0917\u0948\u0938 \u0913\u0935\u0928","bn":"\u0997\u09cd\u09af\u09be\u09b8 \u0993\u09ad\u09c7\u09a8","fr":"Four \u00e0 gaz"}},{"key":"microwave","labels":{"ar":"\u0645\u064a\u0643\u0631\u0648\u0648\u064a\u0641","en":"Microwave","ur":"\u0645\u0627\u0626\u06cc\u06a9\u0631\u0648\u0648\u06cc\u0648","hi":"\u092e\u093e\u0907\u0915\u094d\u0930\u094b\u0935\u0947\u0935","bn":"\u09ae\u09be\u0987\u0995\u09cd\u09b0\u09cb\u0993\u09af\u09bc\u09c7\u09ad","fr":"Micro-ondes"}},{"key":"split_ac","labels":{"ar":"\u0645\u0643\u064a\u0641 \u0633\u0628\u0644\u064a\u062a","en":"Split AC","ur":"\u0627\u0633\u067e\u0644\u0679 \u0627\u06d2 \u0633\u06cc","hi":"\u0938\u094d\u092a\u094d\u0932\u093f\u091f \u090f\u0938\u0940","bn":"\u09b8\u09cd\u09aa\u09cd\u09b2\u09bf\u099f \u098f\u09b8\u09bf","fr":"Clim split"}},{"key":"window_ac","labels":{"ar":"\u0645\u0643\u064a\u0641 \u0634\u0628\u0627\u0643","en":"Window AC","ur":"\u0648\u0646\u0688\u0648 \u0627\u06d2 \u0633\u06cc","hi":"\u0935\u093f\u0902\u0921\u094b \u090f\u0938\u0940","bn":"\u0989\u0987\u09a8\u09cd\u09a1\u09cb \u098f\u09b8\u09bf","fr":"Clim fen\u00eatre"}},{"key":"freezer","labels":{"ar":"\u0641\u0631\u064a\u0632\u0631","en":"Freezer","ur":"\u0641\u0631\u06cc\u0632\u0631","hi":"\u092b\u094d\u0930\u0940\u091c\u093c\u0930","bn":"\u09ab\u09cd\u09b0\u09bf\u099c\u09be\u09b0","fr":"Cong\u00e9lateur"},"label_ar_by_country":{"EG":"\u062f\u064a\u0628 \u0641\u0631\u064a\u0632\u0631"}},{"key":"blender","labels":{"ar":"\u062e\u0644\u0627\u0637","en":"Blender","ur":"\u0628\u0644\u06cc\u0646\u0688\u0631","hi":"\u092c\u094d\u0932\u0947\u0902\u0921\u0930","bn":"\u09ac\u09cd\u09b2\u09c7\u09a8\u09cd\u09a1\u09be\u09b0","fr":"Mixeur"}},{"key":"food_processor","labels":{"ar":"\u0645\u062d\u0636\u0631\u0629 \u0637\u0639\u0627\u0645","en":"Food Processor","ur":"\u0641\u0648\u0688 \u067e\u0631\u0648\u0633\u06cc\u0633\u0631","hi":"\u092b\u0942\u0921 \u092a\u094d\u0930\u094b\u0938\u0947\u0938\u0930","bn":"\u09ab\u09c1\u09a1 \u09aa\u09cd\u09b0\u09b8\u09c7\u09b8\u09b0","fr":"Robot de cuisine"}},{"key":"vacuum","labels":{"ar":"\u0645\u0643\u0646\u0633\u0629 \u0643\u0647\u0631\u0628\u0627\u0626\u064a\u0629","en":"Vacuum Cleaner","ur":"\u0648\u06cc\u06a9\u06cc\u0648\u0645 \u06a9\u0644\u06cc\u0646\u0631","hi":"\u0935\u0948\u0915\u094d\u092f\u0942\u092e \u0915\u094d\u0932\u0940\u0928\u0930","bn":"\u09ad\u09cd\u09af\u09be\u0995\u09c1\u09af\u09bc\u09be\u09ae \u0995\u09cd\u09b2\u09bf\u09a8\u09be\u09b0","fr":"Aspirateur"},"label_ar_by_country":{"EG":"\u0645\u0643\u0646\u0633\u0629"}},{"key":"water_heater","labels":{"ar":"\u0633\u062e\u0627\u0646 \u0645\u064a\u0627\u0647","en":"Water Heater","ur":"\u0648\u0627\u0679\u0631 \u06c1\u06cc\u0679\u0631","hi":"\u0935\u0949\u091f\u0930 \u0939\u0940\u091f\u0930","bn":"\u0993\u09af\u09bc\u09be\u099f\u09be\u09b0 \u09b9\u09bf\u099f\u09be\u09b0","fr":"Chauffe-eau"}},{"key":"fan","labels":{"ar":"\u0645\u0631\u0648\u062d\u0629","en":"Fan","ur":"\u067e\u0646\u06a9\u06be\u0627","hi":"\u092a\u0902\u0916\u093e","bn":"\u09aa\u09be\u0996\u09be","fr":"Ventilateur"}},{"key":"television","labels":{"ar":"\u062a\u0644\u0641\u0632\u064a\u0648\u0646","en":"Television","ur":"\u0679\u06cc \u0648\u06cc","hi":"\u091f\u0940\u0935\u0940","bn":"\u099f\u09bf\u09ad\u09bf","fr":"T\u00e9l\u00e9vision"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}]},"livestock_breeds":{"kind":"breeds_by_subcategory","groups":{"camels":[{"key":"majahim","labels":{"ar":"\u0627\u0644\u0645\u062c\u0627\u0647\u064a\u0645","en":"Majahim","ur":"\u0645\u062c\u0627\u06c1\u06cc\u0645","hi":"\u092e\u091c\u093e\u0939\u0940\u092e","bn":"\u09ae\u09be\u099c\u09be\u09b9\u09bf\u09ae","fr":"Majahim"}},{"key":"wadh","labels":{"ar":"\u0627\u0644\u0648\u0636\u062d","en":"Wadh","ur":"\u0648\u0636\u062d","hi":"\u0935\u0927","bn":"\u0993\u09af\u09bc\u09be\u09a6\u09b9","fr":"Wadh"}},{"key":"maghatir","labels":{"ar":"\u0627\u0644\u0645\u063a\u0627\u062a\u064a\u0631","en":"Maghatir","ur":"\u0645\u063a\u0627\u062a\u06cc\u0631","hi":"\u092e\u0917\u093e\u0924\u0940\u0930","bn":"\u09ae\u09be\u0997\u09be\u09a4\u09bf\u09b0","fr":"Maghatir"}},{"key":"sufr","labels":{"ar":"\u0627\u0644\u0635\u0641\u0631","en":"Sufr","ur":"\u0635\u0641\u0631","hi":"\u0938\u0941\u092b\u093c\u094d\u0930","bn":"\u09b8\u09c1\u09ab\u09b0","fr":"Sufr"}},{"key":"shaal","labels":{"ar":"\u0627\u0644\u0634\u0639\u0644","en":"Sha'al","ur":"\u0634\u0639\u0644","hi":"\u0936\u0905\u0932","bn":"\u09b6\u09be\u0986\u09b2","fr":"Sha'al"}},{"key":"aseel_camel","labels":{"ar":"\u0623\u0635\u064a\u0644","en":"Aseel","ur":"\u0627\u0635\u06cc\u0644","hi":"\u0905\u0938\u0940\u0932","bn":"\u0986\u09b8\u09bf\u09b2","fr":"Aseel"}},{"key":"heela","labels":{"ar":"\u062d\u064a\u0644\u0629","en":"Heela","ur":"\u062d\u06cc\u0644\u06c1","hi":"\u0939\u0940\u0932\u093e","bn":"\u09b9\u09bf\u09b2\u09be","fr":"Heela"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"sheep_goats":[{"key":"naimi","labels":{"ar":"\u0646\u0639\u064a\u0645\u064a","en":"Naimi","ur":"\u0646\u0639\u06cc\u0645\u06cc","hi":"\u0928\u0948\u092e\u0940","bn":"\u09a8\u09be\u0987\u09ae\u09bf","fr":"Naimi"}},{"key":"najdi","labels":{"ar":"\u0646\u062c\u062f\u064a","en":"Najdi","ur":"\u0646\u062c\u062f\u06cc","hi":"\u0928\u091c\u0926\u0940","bn":"\u09a8\u09be\u099c\u09a6\u09bf","fr":"Najdi"}},{"key":"harri","labels":{"ar":"\u062d\u0631\u064a","en":"Harri","ur":"\u062d\u0631\u06cc","hi":"\u0939\u0930\u0940","bn":"\u09b9\u09be\u09b0\u09bf","fr":"Harri"}},{"key":"sawakni","labels":{"ar":"\u0635\u0648\u0627\u0643\u0646\u064a","en":"Sawakni","ur":"\u0635\u0648\u0627\u06a9\u0646\u06cc","hi":"\u0938\u0935\u093e\u0915\u0928\u0940","bn":"\u09b8\u09be\u0993\u09af\u09bc\u09be\u0995\u09a8\u09bf","fr":"Sawakni"}},{"key":"awassi","labels":{"ar":"\u0639\u0648\u0627\u0633","en":"Awassi","ur":"\u0639\u0648\u0627\u0633","hi":"\u0905\u0935\u093e\u0938\u0940","bn":"\u0986\u0993\u09af\u09bc\u09be\u09b8\u09bf","fr":"Awassi"}},{"key":"sawakni_alt","labels":{"ar":"\u0627\u0644\u0633\u0648\u0627\u0643\u0646\u064a","en":"Al-Sawakni","ur":"\u0627\u0644\u0633\u0648\u0627\u06a9\u0646\u06cc","hi":"\u0905\u0932-\u0938\u0935\u093e\u0915\u0928\u0940","bn":"\u0986\u09b2-\u09b8\u09be\u0993\u09af\u09bc\u09be\u0995\u09a8\u09bf","fr":"Al-Sawakni"}},{"key":"habsi","labels":{"ar":"\u0627\u0644\u062d\u0628\u0633\u064a","en":"Al-Habsi","ur":"\u0627\u0644\u062d\u0628\u0633\u06cc","hi":"\u0905\u0932-\u0939\u092c\u0938\u0940","bn":"\u0986\u09b2-\u09b9\u09be\u09ac\u09b8\u09bf","fr":"Al-Habsi"}},{"key":"barbari","labels":{"ar":"\u0627\u0644\u0628\u0631\u0628\u0631\u064a","en":"Barbari","ur":"\u0628\u0631\u0628\u0631\u06cc","hi":"\u092c\u0930\u092c\u0930\u0940","bn":"\u09ac\u09be\u09b0\u09ac\u09be\u09b0\u09bf","fr":"Barbari"}},{"key":"rahmani","labels":{"ar":"\u0631\u062d\u0645\u0627\u0646\u064a","en":"Rahmani","ur":"\u0631\u062d\u0645\u0627\u0646\u06cc","hi":"\u0930\u0939\u092e\u093e\u0928\u0940","bn":"\u09b0\u09be\u09b9\u09ae\u09be\u09a8\u09bf","fr":"Rahmani"},"countries":["EG"]},{"key":"osimi","labels":{"ar":"\u0623\u0648\u0633\u064a\u0645\u064a","en":"Osimi","ur":"\u0627\u0648\u0633\u06cc\u0645\u06cc","hi":"\u0913\u0938\u093f\u092e\u0940","bn":"\u0993\u09b8\u09bf\u09ae\u09bf","fr":"Osimi"},"countries":["EG"]},{"key":"barqi","labels":{"ar":"\u0628\u0631\u0642\u064a","en":"Barqi","ur":"\u0628\u0631\u0642\u06cc","hi":"\u092c\u0930\u0915\u0940","bn":"\u09ac\u09be\u09b0\u0995\u09bf","fr":"Barqi"},"countries":["EG"]},{"key":"saeedi_sheep","labels":{"ar":"\u0635\u0639\u064a\u062f\u064a","en":"Saeedi","ur":"\u0635\u0639\u06cc\u062f\u06cc","hi":"\u0938\u0908\u0926\u0940","bn":"\u09b8\u09be\u0987\u09a6\u09bf","fr":"Saeedi"},"countries":["EG"]},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"cattle":[{"key":"holstein","labels":{"ar":"\u0647\u0648\u0644\u0634\u062a\u0627\u064a\u0646","en":"Holstein","ur":"\u06c1\u0648\u0644\u0633\u0679\u06cc\u0646","hi":"\u0939\u094b\u0932\u094d\u0938\u094d\u091f\u0940\u0928","bn":"\u09b9\u09cb\u09b2\u09b8\u09cd\u099f\u09be\u0987\u09a8","fr":"Holstein"}},{"key":"jersey","labels":{"ar":"\u062c\u064a\u0631\u0633\u064a","en":"Jersey","ur":"\u062c\u0631\u0633\u06cc","hi":"\u091c\u0930\u094d\u0938\u0940","bn":"\u099c\u09be\u09b0\u09cd\u09b8\u09bf","fr":"Jersey"}},{"key":"baladi_cattle","labels":{"ar":"\u0628\u0642\u0631 \u0628\u0644\u062f\u064a","en":"Baladi Cattle","ur":"\u0628\u0644\u062f\u06cc \u06af\u0627\u0626\u06d2","hi":"\u092c\u0932\u0926\u0940 \u0917\u093e\u092f","bn":"\u09ac\u09be\u09b2\u09be\u09a6\u09bf \u0997\u09b0\u09c1","fr":"Bovin Baladi"}},{"key":"indian_cattle","labels":{"ar":"\u0628\u0642\u0631 \u0647\u0646\u062f\u064a","en":"Indian Cattle","ur":"\u06c1\u0646\u062f\u06cc \u06af\u0627\u0626\u06d2","hi":"\u092d\u093e\u0930\u0924\u0940\u092f \u0917\u093e\u092f","bn":"\u09ad\u09be\u09b0\u09a4\u09c0\u09af\u09bc \u0997\u09b0\u09c1","fr":"Bovin indien"}},{"key":"angus","labels":{"ar":"\u0623\u0646\u063a\u0648\u0633","en":"Angus","ur":"\u0627\u06cc\u0646\u06af\u0633","hi":"\u090f\u0902\u0917\u0938","bn":"\u0985\u09cd\u09af\u09be\u0999\u09cd\u0997\u09be\u09b8","fr":"Angus"}},{"key":"brown_swiss","labels":{"ar":"\u0628\u0631\u0627\u0648\u0646 \u0633\u0648\u064a\u0633","en":"Brown Swiss","ur":"\u0628\u0631\u0627\u0624\u0646 \u0633\u0648\u0626\u0633","hi":"\u092c\u094d\u0930\u093e\u0909\u0928 \u0938\u094d\u0935\u093f\u0938","bn":"\u09ac\u09cd\u09b0\u09be\u0989\u09a8 \u09b8\u09c1\u0987\u09b8","fr":"Brown Swiss"}},{"key":"charolais","labels":{"ar":"\u0634\u0627\u0631\u0648\u0644\u064a\u0647","en":"Charolais","ur":"\u0686\u0627\u0631\u0648\u0644\u06d2","hi":"\u0936\u093e\u0930\u094b\u0932\u0947","bn":"\u09b6\u09be\u09b0\u09cb\u09b2\u09c7","fr":"Charolais"}},{"key":"crossbred_cattle","labels":{"ar":"\u062e\u0644\u064a\u0637","en":"Crossbred","ur":"\u0645\u062e\u0644\u0648\u0637","hi":"\u0938\u0902\u0915\u0930","bn":"\u09b8\u0982\u0995\u09b0","fr":"Crois\u00e9"},"countries":["EG"]},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"buffalo":[{"key":"baladi_buffalo","labels":{"ar":"\u062c\u0627\u0645\u0648\u0633 \u0628\u0644\u062f\u064a","en":"Baladi Buffalo","ur":"\u0628\u0644\u062f\u06cc \u0628\u06be\u06cc\u0646\u0633","hi":"\u092c\u0932\u0926\u0940 \u092d\u0948\u0902\u0938","bn":"\u09ac\u09be\u09b2\u09be\u09a6\u09bf \u09ae\u09b9\u09bf\u09b7","fr":"Buffle Baladi"},"countries":["EG"]},{"key":"crossbred_buffalo","labels":{"ar":"\u062c\u0627\u0645\u0648\u0633 \u062e\u0644\u064a\u0637","en":"Crossbred Buffalo","ur":"\u0645\u062e\u0644\u0648\u0637 \u0628\u06be\u06cc\u0646\u0633","hi":"\u0938\u0902\u0915\u0930 \u092d\u0948\u0902\u0938","bn":"\u09b8\u0982\u0995\u09b0 \u09ae\u09b9\u09bf\u09b7","fr":"Buffle crois\u00e9"},"countries":["EG"]},{"key":"italian_buffalo","labels":{"ar":"\u062c\u0627\u0645\u0648\u0633 \u0625\u064a\u0637\u0627\u0644\u064a","en":"Italian Buffalo","ur":"\u0627\u0637\u0627\u0644\u0648\u06cc \u0628\u06be\u06cc\u0646\u0633","hi":"\u0907\u0924\u093e\u0932\u0935\u0940 \u092d\u0948\u0902\u0938","bn":"\u0987\u09a4\u09be\u09b2\u09c0\u09af\u09bc \u09ae\u09b9\u09bf\u09b7","fr":"Buffle italien"},"countries":["EG"]},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"horses":[{"key":"arabian","labels":{"ar":"\u0639\u0631\u0628\u064a \u0623\u0635\u064a\u0644","en":"Purebred Arabian","ur":"\u0639\u0631\u0628\u06cc \u0627\u0635\u06cc\u0644","hi":"\u0905\u0930\u092c\u0940 \u0918\u094b\u0921\u093c\u093e","bn":"\u0986\u09b0\u09ac\u09bf \u0998\u09cb\u09a1\u09bc\u09be","fr":"Pur-sang arabe"}},{"key":"waho","labels":{"ar":"\u062e\u064a\u0644 \u0648\u0627\u0647\u0648","en":"WAHO Arabian","ur":"\u0648\u0627\u06c1\u0648","hi":"\u0935\u093e\u0939\u094b","bn":"\u0993\u09af\u09bc\u09be\u09b9\u09cb","fr":"WAHO"}},{"key":"thoroughbred","labels":{"ar":"\u0625\u0646\u062c\u0644\u064a\u0632\u064a \u062b\u0648\u0631\u0648\u0628\u0631\u064a\u062f","en":"Thoroughbred","ur":"\u062a\u06be\u0631\u0648\u0628\u0631\u06cc\u0688","hi":"\u0925\u0949\u0930\u094b\u092c\u094d\u0930\u0947\u0921","bn":"\u09a5\u09b0\u09cb\u09ac\u09cd\u09b0\u09c7\u09a1","fr":"Pur-sang anglais"}},{"key":"quarter_horse","labels":{"ar":"\u0643\u0648\u0627\u0631\u062a\u0631","en":"Quarter Horse","ur":"\u06a9\u0648\u0627\u0631\u0679\u0631","hi":"\u0915\u094d\u0935\u093e\u0930\u094d\u091f\u0930","bn":"\u0995\u09cb\u09af\u09bc\u09be\u09b0\u09cd\u099f\u09be\u09b0","fr":"Quarter Horse"}},{"key":"arabi_horse","labels":{"ar":"\u0622\u0631\u0627\u0628\u064a","en":"Arabi","ur":"\u0622\u0631\u0627\u0628\u06cc","hi":"\u0905\u0930\u092c\u0940","bn":"\u0986\u09b0\u09be\u09ac\u09bf","fr":"Arabi"}},{"key":"crossbred_horse","labels":{"ar":"\u0645\u0647\u062c\u0646","en":"Crossbred","ur":"\u0645\u062e\u0644\u0648\u0637 \u0646\u0633\u0644","hi":"\u0938\u0902\u0915\u0930","bn":"\u09b8\u0982\u0995\u09b0","fr":"Crois\u00e9"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"birds_poultry":[{"key":"baladi_chicken","labels":{"ar":"\u062f\u062c\u0627\u062c \u0628\u0644\u062f\u064a","en":"Baladi Chicken","ur":"\u0628\u0644\u062f\u06cc \u0645\u0631\u063a\u06cc","hi":"\u092c\u0932\u0926\u0940 \u092e\u0941\u0930\u094d\u0917\u0940","bn":"\u09ac\u09be\u09b2\u09be\u09a6\u09bf \u09ae\u09c1\u09b0\u0997\u09bf","fr":"Poulet Baladi"}},{"key":"broiler_chicken","labels":{"ar":"\u062f\u062c\u0627\u062c \u0644\u0627\u062d\u0645","en":"Broiler Chicken","ur":"\u0628\u0631\u0627\u0626\u0644\u0631","hi":"\u092c\u094d\u0930\u0949\u092f\u0932\u0930","bn":"\u09ac\u09cd\u09b0\u09af\u09bc\u09b2\u09be\u09b0","fr":"Poulet de chair"}},{"key":"layer_chicken","labels":{"ar":"\u062f\u062c\u0627\u062c \u0628\u064a\u0627\u0636","en":"Layer Chicken","ur":"\u0627\u0646\u0688\u06d2 \u062f\u06cc\u0646\u06d2 \u0648\u0627\u0644\u06cc \u0645\u0631\u063a\u06cc","hi":"\u0905\u0902\u0921\u093e \u092e\u0941\u0930\u094d\u0917\u0940","bn":"\u09a1\u09bf\u09ae \u09aa\u09be\u09a1\u09bc\u09be \u09ae\u09c1\u09b0\u0997\u09bf","fr":"Poule pondeuse"}},{"key":"racing_pigeon","labels":{"ar":"\u062d\u0645\u0627\u0645 \u0632\u0627\u062c\u0644","en":"Racing Pigeon","ur":"\u0631\u06cc\u0633\u0646\u06af \u06a9\u0628\u0648\u062a\u0631","hi":"\u0930\u0947\u0938\u093f\u0902\u0917 \u0915\u092c\u0942\u0924\u0930","bn":"\u09b0\u09c7\u09b8\u09bf\u0982 \u09aa\u09be\u09af\u09bc\u09b0\u09be","fr":"Pigeon voyageur"}},{"key":"ornamental_pigeon","labels":{"ar":"\u062d\u0645\u0627\u0645 \u0632\u064a\u0646\u0629","en":"Ornamental Pigeon","ur":"\u0622\u0631\u0627\u0626\u0634\u06cc \u06a9\u0628\u0648\u062a\u0631","hi":"\u0938\u091c\u093e\u0935\u091f\u0940 \u0915\u092c\u0942\u0924\u0930","bn":"\u09b8\u09be\u099c\u09c7\u09b0 \u09aa\u09be\u09af\u09bc\u09b0\u09be","fr":"Pigeon d'ornement"}},{"key":"duck","labels":{"ar":"\u0628\u0637","en":"Duck","ur":"\u0628\u0637\u062e","hi":"\u092c\u0924\u094d\u0924\u0916","bn":"\u09b9\u09be\u0981\u09b8","fr":"Canard"}},{"key":"goose","labels":{"ar":"\u0625\u0648\u0632","en":"Goose","ur":"\u06c1\u0646\u0633","hi":"\u0939\u0902\u0938","bn":"\u09b0\u09be\u099c\u09b9\u09be\u0981\u09b8","fr":"Oie"}},{"key":"turkey","labels":{"ar":"\u062f\u064a\u0643 \u0631\u0648\u0645\u064a","en":"Turkey","ur":"\u0679\u0631\u06a9\u06cc","hi":"\u091f\u0930\u094d\u0915\u0940","bn":"\u099f\u09be\u09b0\u09cd\u0995\u09bf","fr":"Dinde"}},{"key":"canary","labels":{"ar":"\u0643\u0646\u0627\u0631\u064a","en":"Canary","ur":"\u06a9\u0646\u06cc\u0631\u06cc","hi":"\u0915\u0948\u0928\u0930\u0940","bn":"\u0995\u09cd\u09af\u09be\u09a8\u09be\u09b0\u09bf","fr":"Canari"}},{"key":"parrot","labels":{"ar":"\u0628\u0628\u063a\u0627\u0621","en":"Parrot","ur":"\u0637\u0648\u0637\u0627","hi":"\u0924\u094b\u0924\u093e","bn":"\u09a4\u09cb\u09a4\u09be","fr":"Perroquet"}},{"key":"falcon_generic","labels":{"ar":"\u0635\u0642\u0631","en":"Falcon","ur":"\u0628\u0627\u0632","hi":"\u092c\u093e\u091c\u093c","bn":"\u09ac\u09be\u099c\u09aa\u09be\u0996\u09bf","fr":"Faucon"}},{"key":"goldfinch","labels":{"ar":"\u062d\u0633\u0648\u0646","en":"Goldfinch","ur":"\u062d\u0633\u0648\u0646","hi":"\u0917\u094b\u0932\u094d\u0921\u092b\u093f\u0902\u091a","bn":"\u0997\u09cb\u09b2\u09cd\u09a1\u09ab\u09bf\u099e\u09cd\u099a","fr":"Chardonneret"}},{"key":"fayoumi","labels":{"ar":"\u0641\u064a\u0648\u0645\u064a","en":"Fayoumi","ur":"\u0641\u06cc\u0648\u0645\u06cc","hi":"\u092b\u093c\u092f\u094d\u092f\u0942\u092e\u0940","bn":"\u09ab\u09be\u0987\u09af\u09bc\u09c1\u09ae\u09bf","fr":"Fayoumi"},"countries":["EG"]},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"falcons":[{"key":"hurr","labels":{"ar":"\u062d\u0631","en":"Hurr (Saker)","ur":"\u062d\u0631","hi":"\u0939\u0941\u0930\u094d\u0930","bn":"\u09b9\u09c1\u09b0","fr":"Hurr"}},{"key":"shaheen","labels":{"ar":"\u0634\u0627\u0647\u064a\u0646","en":"Shaheen (Peregrine)","ur":"\u0634\u0627\u06c1\u06cc\u0646","hi":"\u0936\u093e\u0939\u0940\u0928","bn":"\u09b6\u09be\u09b9\u09bf\u09a8","fr":"Shaheen"}},{"key":"gyr","labels":{"ar":"\u062c\u064a\u0631","en":"Gyr","ur":"\u06af\u06cc\u0631","hi":"\u0917\u094d\u092f\u0930","bn":"\u0997\u09bf\u09b0","fr":"Gerfaut"}},{"key":"wakri","labels":{"ar":"\u0648\u0643\u0631\u064a","en":"Wakri","ur":"\u0648\u06a9\u0631\u06cc","hi":"\u0935\u0915\u0930\u0940","bn":"\u0993\u09af\u09bc\u09be\u0995\u09b0\u09bf","fr":"Wakri"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"cats":[{"key":"persian_cat","labels":{"ar":"\u0634\u064a\u0631\u0627\u0632\u064a","en":"Persian","ur":"\u0641\u0627\u0631\u0633\u06cc \u0628\u0644\u06cc","hi":"\u092b\u093c\u093e\u0930\u0938\u0940 \u092c\u093f\u0932\u094d\u0932\u0940","bn":"\u09aa\u09be\u09b0\u09b8\u09bf\u09af\u09bc\u09be\u09a8 \u09ac\u09bf\u09a1\u09bc\u09be\u09b2","fr":"Persan"}},{"key":"british_shorthair","labels":{"ar":"\u0628\u0631\u064a\u062a\u0634 \u0634\u0648\u0631\u062a \u0647\u064a\u0631","en":"British Shorthair","ur":"\u0628\u0631\u0637\u0627\u0646\u0648\u06cc \u0634\u0627\u0631\u0679 \u06c1\u06cc\u0626\u0631","hi":"\u092c\u094d\u0930\u093f\u091f\u093f\u0936 \u0936\u0949\u0930\u094d\u091f\u0939\u0947\u092f\u0930","bn":"\u09ac\u09cd\u09b0\u09bf\u099f\u09bf\u09b6 \u09b6\u09b0\u09cd\u099f\u09b9\u09c7\u09af\u09bc\u09be\u09b0","fr":"British Shorthair"}},{"key":"scottish_fold","labels":{"ar":"\u0633\u0643\u0648\u062a\u0634 \u0641\u0648\u0644\u062f","en":"Scottish Fold","ur":"\u0627\u0633\u06a9\u0627\u0679\u0634 \u0641\u0648\u0644\u0688","hi":"\u0938\u094d\u0915\u0949\u091f\u093f\u0936 \u092b\u094b\u0932\u094d\u0921","bn":"\u09b8\u09cd\u0995\u099f\u09bf\u09b6 \u09ab\u09cb\u09b2\u09cd\u09a1","fr":"Scottish Fold"}},{"key":"siamese_cat","labels":{"ar":"\u0633\u064a\u0627\u0645\u064a","en":"Siamese","ur":"\u0633\u06cc\u0627\u0645\u06cc","hi":"\u0938\u094d\u092f\u093e\u092e\u0940\u091c\u093c","bn":"\u09b8\u09bf\u09af\u09bc\u09be\u09ae\u09bf\u099c","fr":"Siamois"}},{"key":"maine_coon","labels":{"ar":"\u0645\u0627\u064a\u0646 \u0643\u0648\u0646","en":"Maine Coon","ur":"\u0645\u06cc\u0646 \u06a9\u0648\u0646","hi":"\u092e\u0947\u0928 \u0915\u0942\u0928","bn":"\u09ae\u09c7\u0987\u09a8 \u0995\u09c1\u09a8","fr":"Maine Coon"}},{"key":"baladi_cat","labels":{"ar":"\u0628\u0644\u062f\u064a","en":"Baladi","ur":"\u0628\u0644\u062f\u06cc","hi":"\u092c\u0932\u0926\u0940","bn":"\u09ac\u09be\u09b2\u09be\u09a6\u09bf","fr":"Baladi"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"dogs":[{"key":"german_shepherd","labels":{"ar":"\u062c\u064a\u0631\u0645\u0646 \u0634\u064a\u0628\u0631\u062f","en":"German Shepherd","ur":"\u062c\u0631\u0645\u0646 \u0634\u06cc\u0641\u0631\u0688","hi":"\u091c\u0930\u094d\u092e\u0928 \u0936\u0947\u092b\u0930\u094d\u0921","bn":"\u099c\u09be\u09b0\u09cd\u09ae\u09be\u09a8 \u09b6\u09c7\u09ab\u09be\u09b0\u09cd\u09a1","fr":"Berger allemand"}},{"key":"golden_retriever","labels":{"ar":"\u062c\u0648\u0644\u062f\u0646 \u0631\u064a\u062a\u0631\u064a\u0641\u0631","en":"Golden Retriever","ur":"\u06af\u0648\u0644\u0688\u0646 \u0631\u06cc\u0679\u0631\u06cc\u0648\u0631","hi":"\u0917\u094b\u0932\u094d\u0921\u0928 \u0930\u093f\u091f\u094d\u0930\u0940\u0935\u0930","bn":"\u0997\u09cb\u09b2\u09cd\u09a1\u09c7\u09a8 \u09b0\u09bf\u099f\u09cd\u09b0\u09bf\u09ad\u09be\u09b0","fr":"Golden Retriever"}},{"key":"labrador","labels":{"ar":"\u0644\u0627\u0628\u0631\u0627\u062f\u0648\u0631","en":"Labrador","ur":"\u0644\u06cc\u0628\u0631\u0627\u0688\u0648\u0631","hi":"\u0932\u0948\u092c\u094d\u0930\u093e\u0921\u094b\u0930","bn":"\u09b2\u09cd\u09af\u09be\u09ac\u09cd\u09b0\u09be\u09a1\u09b0","fr":"Labrador"}},{"key":"husky","labels":{"ar":"\u0647\u0627\u0633\u0643\u064a","en":"Husky","ur":"\u06c1\u0633\u06a9\u06cc","hi":"\u0939\u0938\u094d\u0915\u0940","bn":"\u09b9\u09be\u09b8\u09cd\u0995\u09bf","fr":"Husky"}},{"key":"pomeranian","labels":{"ar":"\u0628\u0648\u0645\u064a\u0631\u0627\u0646\u064a\u0627\u0646","en":"Pomeranian","ur":"\u067e\u0648\u0645\u06cc\u0631\u06cc\u0646\u06cc\u0646","hi":"\u092a\u094b\u092e\u0947\u0930\u0947\u0928\u093f\u092f\u0928","bn":"\u09aa\u09cb\u09ae\u09c7\u09b0\u09be\u09a8\u09bf\u09af\u09bc\u09be\u09a8","fr":"Pomeranian"}},{"key":"baladi_dog","labels":{"ar":"\u0628\u0644\u062f\u064a","en":"Baladi","ur":"\u0628\u0644\u062f\u06cc","hi":"\u092c\u0932\u0926\u0940","bn":"\u09ac\u09be\u09b2\u09be\u09a6\u09bf","fr":"Baladi"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}],"rabbits_small":[{"key":"rabbit_breed","labels":{"ar":"\u0623\u0631\u0627\u0646\u0628","en":"Rabbits","ur":"\u062e\u0631\u06af\u0648\u0634","hi":"\u0916\u0930\u0917\u094b\u0936","bn":"\u0996\u09b0\u0997\u09cb\u09b6","fr":"Lapins"}},{"key":"hamster","labels":{"ar":"\u0647\u0627\u0645\u0633\u062a\u0631","en":"Hamster","ur":"\u06c1\u06cc\u0645\u0633\u0679\u0631","hi":"\u0939\u0948\u092e\u094d\u0938\u094d\u091f\u0930","bn":"\u09b9\u09cd\u09af\u09be\u09ae\u09b8\u09cd\u099f\u09be\u09b0","fr":"Hamster"}},{"key":"reptiles","labels":{"ar":"\u0632\u0648\u0627\u062d\u0641","en":"Reptiles","ur":"\u0631\u06cc\u0646\u06af\u0646\u06d2 \u0648\u0627\u0644\u06d2","hi":"\u0938\u0930\u0940\u0938\u0943\u092a","bn":"\u09b8\u09b0\u09c0\u09b8\u09c3\u09aa","fr":"Reptiles"}},{"key":"ornamental_fish_small","labels":{"ar":"\u0623\u0633\u0645\u0627\u0643 \u0632\u064a\u0646\u0629","en":"Ornamental Fish","ur":"\u0622\u0631\u0627\u0626\u0634\u06cc \u0645\u0686\u06be\u0644\u06cc","hi":"\u0938\u091c\u093e\u0935\u091f\u0940 \u092e\u091b\u0932\u0940","bn":"\u09b8\u09be\u099c\u09c7\u09b0 \u09ae\u09be\u099b","fr":"Poissons d'ornement"}},{"key":"guinea_pig","labels":{"ar":"\u062e\u0646\u0632\u064a\u0631 \u063a\u064a\u0646\u064a\u0627","en":"Guinea Pig","ur":"\u06af\u0646\u06cc \u067e\u06af","hi":"\u0917\u093f\u0928\u0940 \u092a\u093f\u0917","bn":"\u0997\u09bf\u09a8\u09bf\u09aa\u09bf\u0997","fr":"Cochon d'Inde"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}]}},"equipment_types":{"kind":"types","entries":[{"key":"excavators","labels":{"ar":"\u062d\u0641\u0627\u0631\u0627\u062a","en":"Excavators","ur":"\u06a9\u06be\u062f\u0627\u0626\u06cc \u0645\u0634\u06cc\u0646\u06cc\u06ba","hi":"\u0916\u0941\u0926\u093e\u0908 \u092e\u0936\u0940\u0928","bn":"\u0996\u09a8\u09a8\u09af\u09a8\u09cd\u09a4\u09cd\u09b0","fr":"Excavatrices"}},{"key":"loaders","labels":{"ar":"\u0634\u064a\u0648\u0644\u0627\u062a","en":"Loaders","ur":"\u0644\u0648\u0688\u0631\u0632","hi":"\u0932\u094b\u0921\u0930","bn":"\u09b2\u09cb\u09a1\u09be\u09b0","fr":"Chargeuses"},"label_ar_by_country":{"EG":"\u0644\u0648\u0627\u062f\u0631"},"search_synonyms_ar":["\u0634\u064a\u0648\u0644","\u0644\u0648\u062f\u0631","\u0634\u064a\u0648\u0644\u0627\u062a","\u0644\u0648\u0627\u062f\u0631"]},{"key":"cranes","labels":{"ar":"\u0631\u0627\u0641\u0639\u0627\u062a","en":"Cranes","ur":"\u06a9\u0631\u06cc\u0646\u06cc\u06ba","hi":"\u0915\u094d\u0930\u0947\u0928","bn":"\u0995\u09cd\u09b0\u09c7\u09a8","fr":"Grues"}},{"key":"construction_machinery","labels":{"ar":"\u0645\u0639\u062f\u0627\u062a \u0628\u0646\u0627\u0621","en":"Construction Machinery","ur":"\u062a\u0639\u0645\u06cc\u0631\u0627\u062a\u06cc \u0622\u0644\u0627\u062a","hi":"\u0928\u093f\u0930\u094d\u092e\u093e\u0923 \u092e\u0936\u0940\u0928\u0930\u0940","bn":"\u09a8\u09bf\u09b0\u09cd\u09ae\u09be\u09a3 \u09af\u09a8\u09cd\u09a4\u09cd\u09b0","fr":"Machines de construction"}},{"key":"generators_type","labels":{"ar":"\u0645\u0648\u0644\u062f\u0627\u062a","en":"Generators","ur":"\u062c\u0646\u0631\u06cc\u0679\u0631\u0632","hi":"\u091c\u0928\u0930\u0947\u091f\u0930","bn":"\u099c\u09c7\u09a8\u09be\u09b0\u09c7\u099f\u09b0","fr":"G\u00e9n\u00e9rateurs"}},{"key":"trucks_type","labels":{"ar":"\u0634\u0627\u062d\u0646\u0627\u062a","en":"Trucks","ur":"\u0679\u0631\u06a9","hi":"\u091f\u094d\u0930\u0915","bn":"\u099f\u09cd\u09b0\u09be\u0995","fr":"Camions"}},{"key":"concrete_mixers","labels":{"ar":"\u062e\u0644\u0627\u0637\u0627\u062a \u062e\u0631\u0633\u0627\u0646\u0629","en":"Concrete Mixers","ur":"\u06a9\u0646\u06a9\u0631\u06cc\u0679 \u0645\u06a9\u0633\u0631","hi":"\u0915\u0902\u0915\u094d\u0930\u0940\u091f \u092e\u093f\u0915\u094d\u0938\u0930","bn":"\u0995\u0982\u0995\u09cd\u09b0\u09bf\u099f \u09ae\u09bf\u0995\u09cd\u09b8\u09be\u09b0","fr":"B\u00e9tonni\u00e8res"}},{"key":"air_compressors","labels":{"ar":"\u0636\u0648\u0627\u063a\u0637 \u0647\u0648\u0627\u0621","en":"Air Compressors","ur":"\u0627\u06cc\u0626\u0631 \u06a9\u0645\u067e\u0631\u06cc\u0633\u0631","hi":"\u090f\u092f\u0930 \u0915\u0902\u092a\u094d\u0930\u0947\u0938\u0930","bn":"\u098f\u09af\u09bc\u09be\u09b0 \u0995\u09ae\u09cd\u09aa\u09cd\u09b0\u09c7\u09b8\u09b0","fr":"Compresseurs d'air"}},{"key":"water_pumps","labels":{"ar":"\u0636\u062e \u0645\u064a\u0627\u0647","en":"Water Pumps","ur":"\u0648\u0627\u0679\u0631 \u067e\u0645\u067e","hi":"\u0935\u0949\u091f\u0930 \u092a\u0902\u092a","bn":"\u0993\u09af\u09bc\u09be\u099f\u09be\u09b0 \u09aa\u09be\u09ae\u09cd\u09aa","fr":"Pompes \u00e0 eau"}},{"key":"finishing_machinery","labels":{"ar":"\u0622\u0644\u064a\u0627\u062a \u062a\u0634\u0637\u064a\u0628","en":"Finishing Machinery","ur":"\u0641\u0646\u0634\u0646\u06af \u0645\u0634\u06cc\u0646\u0631\u06cc","hi":"\u092b\u093f\u0928\u093f\u0936\u093f\u0902\u0917 \u092e\u0936\u0940\u0928\u0930\u0940","bn":"\u09ab\u09bf\u09a8\u09bf\u09b6\u09bf\u0982 \u09af\u09a8\u09cd\u09a4\u09cd\u09b0","fr":"Machines de finition"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}]},"equipment_brands":{"kind":"brands","entries":[{"key":"Caterpillar (CAT)","labels":{"ar":"Caterpillar (CAT)","en":"Caterpillar (CAT)","ur":"Caterpillar (CAT)","hi":"Caterpillar (CAT)","bn":"Caterpillar (CAT)","fr":"Caterpillar (CAT)"}},{"key":"Komatsu","labels":{"ar":"Komatsu","en":"Komatsu","ur":"Komatsu","hi":"Komatsu","bn":"Komatsu","fr":"Komatsu"}},{"key":"Hitachi","labels":{"ar":"Hitachi","en":"Hitachi","ur":"Hitachi","hi":"Hitachi","bn":"Hitachi","fr":"Hitachi"}},{"key":"Volvo","labels":{"ar":"Volvo","en":"Volvo","ur":"Volvo","hi":"Volvo","bn":"Volvo","fr":"Volvo"}},{"key":"JCB","labels":{"ar":"JCB","en":"JCB","ur":"JCB","hi":"JCB","bn":"JCB","fr":"JCB"}},{"key":"Hyundai","labels":{"ar":"Hyundai","en":"Hyundai","ur":"Hyundai","hi":"Hyundai","bn":"Hyundai","fr":"Hyundai"}},{"key":"Liebherr","labels":{"ar":"Liebherr","en":"Liebherr","ur":"Liebherr","hi":"Liebherr","bn":"Liebherr","fr":"Liebherr"}},{"key":"Kobelco","labels":{"ar":"Kobelco","en":"Kobelco","ur":"Kobelco","hi":"Kobelco","bn":"Kobelco","fr":"Kobelco"}},{"key":"Doosan","labels":{"ar":"Doosan","en":"Doosan","ur":"Doosan","hi":"Doosan","bn":"Doosan","fr":"Doosan"}},{"key":"Bobcat","labels":{"ar":"Bobcat","en":"Bobcat","ur":"Bobcat","hi":"Bobcat","bn":"Bobcat","fr":"Bobcat"}},{"key":"Case","labels":{"ar":"Case","en":"Case","ur":"Case","hi":"Case","bn":"Case","fr":"Case"}},{"key":"Sany","labels":{"ar":"Sany","en":"Sany","ur":"Sany","hi":"Sany","bn":"Sany","fr":"Sany"}},{"key":"XCMG","labels":{"ar":"XCMG","en":"XCMG","ur":"XCMG","hi":"XCMG","bn":"XCMG","fr":"XCMG"}},{"key":"Mitsubishi","labels":{"ar":"Mitsubishi","en":"Mitsubishi","ur":"Mitsubishi","hi":"Mitsubishi","bn":"Mitsubishi","fr":"Mitsubishi"}},{"key":"Atlas Copco","labels":{"ar":"Atlas Copco","en":"Atlas Copco","ur":"Atlas Copco","hi":"Atlas Copco","bn":"Atlas Copco","fr":"Atlas Copco"}},{"key":"Mercedes-Benz","labels":{"ar":"Mercedes-Benz","en":"Mercedes-Benz","ur":"Mercedes-Benz","hi":"Mercedes-Benz","bn":"Mercedes-Benz","fr":"Mercedes-Benz"}},{"key":"MAN","labels":{"ar":"MAN","en":"MAN","ur":"MAN","hi":"MAN","bn":"MAN","fr":"MAN"}},{"key":"Scania","labels":{"ar":"Scania","en":"Scania","ur":"Scania","hi":"Scania","bn":"Scania","fr":"Scania"}},{"key":"Iveco","labels":{"ar":"Iveco","en":"Iveco","ur":"Iveco","hi":"Iveco","bn":"Iveco","fr":"Iveco"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}]},"furniture_types":{"kind":"types","entries":[{"key":"sofa_majlis","labels":{"ar":"\u0643\u0646\u0628 / \u0645\u062c\u0644\u0633","en":"Sofa / Majlis","ur":"\u0635\u0648\u0641\u06c1 / \u0645\u062c\u0644\u0633","hi":"\u0938\u094b\u092b\u093e / \u092e\u091c\u0932\u093f\u0938","bn":"\u09b8\u09cb\u09ab\u09be / \u09ae\u099c\u09b2\u09bf\u09b8","fr":"Canap\u00e9 / Majlis"},"label_ar_by_country":{"EG":"\u0627\u0646\u062a\u0631\u064a\u0647 / \u0635\u0627\u0644\u0648\u0646"},"search_synonyms_ar":["\u0643\u0646\u0628","\u0645\u062c\u0644\u0633","\u0627\u0646\u062a\u0631\u064a\u0647","\u0635\u0627\u0644\u0648\u0646"]},{"key":"bed","labels":{"ar":"\u0633\u0631\u064a\u0631","en":"Bed","ur":"\u0628\u0633\u062a\u0631","hi":"\u092c\u093f\u0938\u094d\u0924\u0930","bn":"\u09ac\u09bf\u099b\u09be\u09a8\u09be","fr":"Lit"}},{"key":"wardrobe_type","labels":{"ar":"\u062e\u0632\u0627\u0646\u0629 / \u062f\u0648\u0644\u0627\u0628","en":"Wardrobe","ur":"\u0627\u0644\u0645\u0627\u0631\u06cc","hi":"\u0905\u0932\u092e\u093e\u0930\u0940","bn":"\u0986\u09b2\u09ae\u09be\u09b0\u09bf","fr":"Armoire"},"label_ar_by_country":{"SA":"\u062f\u0648\u0644\u0627\u0628","EG":"\u062f\u0648\u0644\u0627\u0628"}},{"key":"dining_table","labels":{"ar":"\u0637\u0627\u0648\u0644\u0629 \u0637\u0639\u0627\u0645","en":"Dining Table","ur":"\u06a9\u06be\u0627\u0646\u06d2 \u06a9\u06cc \u0645\u06cc\u0632","hi":"\u092d\u094b\u091c\u0928 \u092e\u0947\u091c\u093c","bn":"\u0996\u09be\u09ac\u09be\u09b0 \u099f\u09c7\u09ac\u09bf\u09b2","fr":"Table \u00e0 manger"}},{"key":"coffee_table","labels":{"ar":"\u0637\u0627\u0648\u0644\u0629 \u0642\u0647\u0648\u0629","en":"Coffee Table","ur":"\u06a9\u0627\u0641\u06cc \u0679\u06cc\u0628\u0644","hi":"\u0915\u0949\u092b\u093c\u0940 \u091f\u0947\u092c\u0932","bn":"\u0995\u09ab\u09bf \u099f\u09c7\u09ac\u09bf\u09b2","fr":"Table basse"}},{"key":"chairs_type","labels":{"ar":"\u0643\u0631\u0627\u0633\u064a","en":"Chairs","ur":"\u06a9\u0631\u0633\u06cc\u0627\u06ba","hi":"\u0915\u0941\u0930\u094d\u0938\u093f\u092f\u093e\u0901","bn":"\u099a\u09c7\u09af\u09bc\u09be\u09b0","fr":"Chaises"}},{"key":"desk","labels":{"ar":"\u0645\u0643\u062a\u0628","en":"Desk","ur":"\u0645\u06cc\u0632","hi":"\u0921\u0947\u0938\u094d\u0915","bn":"\u09a1\u09c7\u09b8\u09cd\u0995","fr":"Bureau"}},{"key":"corner_sofa","labels":{"ar":"\u0631\u0643\u0646","en":"Corner Sofa","ur":"\u06a9\u0627\u0631\u0646\u0631 \u0635\u0648\u0641\u06c1","hi":"\u0915\u0949\u0930\u094d\u0928\u0930 \u0938\u094b\u092b\u093e","bn":"\u0995\u09cb\u09a8\u09be\u09b0 \u09b8\u09cb\u09ab\u09be","fr":"Canap\u00e9 d'angle"},"label_ar_by_country":{"SA":"\u0631\u0643\u0646\u064a\u0629","EG":"\u0631\u0643\u0646\u0629"}},{"key":"decor_type","labels":{"ar":"\u062a\u062d\u0641\u0629 / \u062f\u064a\u0643\u0648\u0631","en":"Decor","ur":"\u0688\u06cc\u06a9\u0648\u0631","hi":"\u0938\u091c\u093e\u0935\u091f","bn":"\u09b8\u09be\u099c\u09b8\u099c\u09cd\u099c\u09be","fr":"D\u00e9cor"}},{"key":"carpet_type","labels":{"ar":"\u0633\u062c\u0627\u062f","en":"Carpet","ur":"\u0642\u0627\u0644\u06cc\u0646","hi":"\u0915\u093e\u0932\u0940\u0928","bn":"\u0995\u09be\u09b0\u09cd\u09aa\u09c7\u099f","fr":"Tapis"}},{"key":"curtains_type","labels":{"ar":"\u0633\u062a\u0627\u0626\u0631","en":"Curtains","ur":"\u067e\u0631\u062f\u06d2","hi":"\u092a\u0930\u094d\u0926\u0947","bn":"\u09aa\u09b0\u09cd\u09a6\u09be","fr":"Rideaux"}},{"key":"full_bedroom_set","labels":{"ar":"\u063a\u0631\u0641\u0629 \u0646\u0648\u0645 \u0643\u0627\u0645\u0644\u0629","en":"Full Bedroom Set","ur":"\u0645\u06a9\u0645\u0644 \u0628\u06cc\u0688 \u0631\u0648\u0645 \u0633\u06cc\u0679","hi":"\u092a\u0942\u0930\u093e \u092c\u0947\u0921\u0930\u0942\u092e \u0938\u0947\u091f","bn":"\u09b8\u09ae\u09cd\u09aa\u09c2\u09b0\u09cd\u09a3 \u09b6\u09af\u09bc\u09a8\u0995\u0995\u09cd\u09b7 \u09b8\u09c7\u099f","fr":"Chambre compl\u00e8te"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}]},"kids_item_types":{"kind":"types","entries":[{"key":"kids_clothing_type","labels":{"ar":"\u0645\u0644\u0627\u0628\u0633","en":"Clothing","ur":"\u06a9\u067e\u0691\u06d2","hi":"\u0915\u092a\u0921\u093c\u0947","bn":"\u09aa\u09cb\u09b6\u09be\u0995","fr":"V\u00eatements"}},{"key":"kids_toys_type","labels":{"ar":"\u0623\u0644\u0639\u0627\u0628","en":"Toys","ur":"\u06a9\u06be\u0644\u0648\u0646\u06d2","hi":"\u0916\u093f\u0932\u094c\u0928\u0947","bn":"\u0996\u09c7\u09b2\u09a8\u09be","fr":"Jouets"}},{"key":"kids_furniture_type","labels":{"ar":"\u0623\u062b\u0627\u062b (\u0645\u0647\u062f/\u0633\u0631\u064a\u0631)","en":"Furniture (Crib/Bed)","ur":"\u0641\u0631\u0646\u06cc\u0686\u0631","hi":"\u092b\u0930\u094d\u0928\u0940\u091a\u0930","bn":"\u0986\u09b8\u09ac\u09be\u09ac","fr":"Mobilier"}},{"key":"stroller_type","labels":{"ar":"\u0639\u0631\u0628\u0629 \u0623\u0637\u0641\u0627\u0644","en":"Stroller","ur":"\u0627\u0633\u0679\u0631\u0648\u0644\u0631","hi":"\u0938\u094d\u091f\u094d\u0930\u0949\u0932\u0930","bn":"\u09b8\u09cd\u099f\u09cd\u09b0\u09b2\u09be\u09b0","fr":"Poussette"}},{"key":"car_seat_type","labels":{"ar":"\u0643\u0631\u0633\u064a \u0633\u064a\u0627\u0631\u0629","en":"Car Seat","ur":"\u06a9\u0627\u0631 \u0633\u06cc\u0679","hi":"\u0915\u093e\u0930 \u0938\u0940\u091f","bn":"\u0995\u09be\u09b0 \u09b8\u09bf\u099f","fr":"Si\u00e8ge auto"}},{"key":"diapers_supplies","labels":{"ar":"\u062d\u0641\u0627\u0636\u0627\u062a \u0648\u0645\u0633\u062a\u0644\u0632\u0645\u0627\u062a","en":"Diapers & Supplies","ur":"\u0688\u0627\u0626\u067e\u0631 \u0648 \u0633\u0627\u0645\u0627\u0646","hi":"\u0921\u093e\u092f\u092a\u0930 \u0914\u0930 \u0938\u093e\u092e\u093e\u0928","bn":"\u09a1\u09be\u09af\u09bc\u09be\u09aa\u09be\u09b0 \u0993 \u09b8\u09be\u09ae\u0997\u09cd\u09b0\u09c0","fr":"Couches & Fournitures"}},{"key":"kids_books_type","labels":{"ar":"\u0643\u062a\u0628 \u0623\u0637\u0641\u0627\u0644","en":"Kids Books","ur":"\u0628\u0686\u0648\u06ba \u06a9\u06cc \u06a9\u062a\u0627\u0628\u06cc\u06ba","hi":"\u092c\u091a\u094d\u091a\u094b\u0902 \u0915\u0940 \u0915\u093f\u0924\u093e\u092c\u0947\u0902","bn":"\u09b6\u09bf\u09b6\u09c1\u09a6\u09c7\u09b0 \u09ac\u0987","fr":"Livres enfants"}},{"key":"baby_feeding","labels":{"ar":"\u0623\u062f\u0648\u0627\u062a \u062a\u063a\u0630\u064a\u0629 \u0648\u0631\u0636\u0627\u0639\u0629","en":"Feeding & Nursing","ur":"\u06a9\u06be\u0644\u0627\u0646\u06d2 \u0648 \u062f\u0648\u062f\u06be \u067e\u0644\u0627\u0646\u06d2 \u06a9\u0627 \u0633\u0627\u0645\u0627\u0646","hi":"\u0916\u093f\u0932\u093e\u0928\u0947 \u0914\u0930 \u0938\u094d\u0924\u0928\u092a\u093e\u0928 \u0938\u093e\u092e\u093e\u0928","bn":"\u0996\u09be\u0993\u09af\u09bc\u09be\u09a8\u09cb \u0993 \u09b8\u09cd\u09a4\u09a8\u09cd\u09af\u09aa\u09be\u09a8 \u09b8\u09be\u09ae\u0997\u09cd\u09b0\u09c0","fr":"Alimentation & Allaitement"}},{"key":"baby_walker","labels":{"ar":"\u0645\u0634\u0627\u064a\u0627\u062a","en":"Baby Walkers","ur":"\u0628\u0686\u0648\u06ba \u06a9\u06d2 \u0648\u0627\u06a9\u0631","hi":"\u092c\u0947\u092c\u0940 \u0935\u0949\u0915\u0930","bn":"\u09ac\u09c7\u09ac\u09bf \u0993\u09af\u09bc\u09be\u0995\u09be\u09b0","fr":"Trotteurs"}},{"key":"high_chair","labels":{"ar":"\u0643\u0631\u0627\u0633\u064a \u0637\u0639\u0627\u0645 \u0623\u0637\u0641\u0627\u0644","en":"High Chairs","ur":"\u0628\u0686\u0648\u06ba \u06a9\u06cc \u06a9\u06be\u0627\u0646\u06d2 \u06a9\u06cc \u06a9\u0631\u0633\u06cc\u0627\u06ba","hi":"\u0939\u093e\u0908 \u091a\u0947\u092f\u0930","bn":"\u09b9\u09be\u0987 \u099a\u09c7\u09af\u09bc\u09be\u09b0","fr":"Chaises hautes"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}]},"fashion_brands":{"kind":"brands","entries":[{"key":"Nike","labels":{"ar":"Nike","en":"Nike","ur":"Nike","hi":"Nike","bn":"Nike","fr":"Nike"}},{"key":"Adidas","labels":{"ar":"Adidas","en":"Adidas","ur":"Adidas","hi":"Adidas","bn":"Adidas","fr":"Adidas"}},{"key":"Zara","labels":{"ar":"Zara","en":"Zara","ur":"Zara","hi":"Zara","bn":"Zara","fr":"Zara"}},{"key":"H&M","labels":{"ar":"H&M","en":"H&M","ur":"H&M","hi":"H&M","bn":"H&M","fr":"H&M"}},{"key":"Gucci","labels":{"ar":"Gucci","en":"Gucci","ur":"Gucci","hi":"Gucci","bn":"Gucci","fr":"Gucci"}},{"key":"Louis Vuitton","labels":{"ar":"Louis Vuitton","en":"Louis Vuitton","ur":"Louis Vuitton","hi":"Louis Vuitton","bn":"Louis Vuitton","fr":"Louis Vuitton"}},{"key":"Chanel","labels":{"ar":"Chanel","en":"Chanel","ur":"Chanel","hi":"Chanel","bn":"Chanel","fr":"Chanel"}},{"key":"Dior","labels":{"ar":"Dior","en":"Dior","ur":"Dior","hi":"Dior","bn":"Dior","fr":"Dior"}},{"key":"Rolex","labels":{"ar":"Rolex","en":"Rolex","ur":"Rolex","hi":"Rolex","bn":"Rolex","fr":"Rolex"}},{"key":"Omega","labels":{"ar":"Omega","en":"Omega","ur":"Omega","hi":"Omega","bn":"Omega","fr":"Omega"}},{"key":"Casio","labels":{"ar":"Casio","en":"Casio","ur":"Casio","hi":"Casio","bn":"Casio","fr":"Casio"}},{"key":"Seiko","labels":{"ar":"Seiko","en":"Seiko","ur":"Seiko","hi":"Seiko","bn":"Seiko","fr":"Seiko"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}]},"beauty_brands":{"kind":"brands","entries":[{"key":"Abdul Samad Al Qurashi","labels":{"ar":"\u0639\u0628\u062f\u0627\u0644\u0635\u0645\u062f \u0627\u0644\u0642\u0631\u0634\u064a","en":"Abdul Samad Al Qurashi","ur":"Abdul Samad Al Qurashi","hi":"Abdul Samad Al Qurashi","bn":"Abdul Samad Al Qurashi","fr":"Abdul Samad Al Qurashi"}},{"key":"Arabian Oud","labels":{"ar":"\u0627\u0644\u0639\u0631\u0628\u064a\u0629 \u0644\u0644\u0639\u0648\u062f","en":"Arabian Oud","ur":"Arabian Oud","hi":"Arabian Oud","bn":"Arabian Oud","fr":"Arabian Oud"}},{"key":"Ajmal","labels":{"ar":"\u0623\u062c\u0645\u0644","en":"Ajmal","ur":"Ajmal","hi":"Ajmal","bn":"Ajmal","fr":"Ajmal"}},{"key":"Lattafa","labels":{"ar":"\u0644\u0637\u0627\u0641\u0629","en":"Lattafa","ur":"Lattafa","hi":"Lattafa","bn":"Lattafa","fr":"Lattafa"}},{"key":"Armaf","labels":{"ar":"\u0623\u0631\u0645\u0627\u0641","en":"Armaf","ur":"Armaf","hi":"Armaf","bn":"Armaf","fr":"Armaf"}},{"key":"Chanel","labels":{"ar":"Chanel","en":"Chanel","ur":"Chanel","hi":"Chanel","bn":"Chanel","fr":"Chanel"}},{"key":"Dior","labels":{"ar":"Dior","en":"Dior","ur":"Dior","hi":"Dior","bn":"Dior","fr":"Dior"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}]},"sports_types":{"kind":"types","entries":[{"key":"bicycle_type","labels":{"ar":"\u062f\u0631\u0627\u062c\u0629 \u0647\u0648\u0627\u0626\u064a\u0629","en":"Bicycle","ur":"\u0633\u0627\u0626\u06cc\u06a9\u0644","hi":"\u0938\u093e\u0907\u0915\u093f\u0932","bn":"\u09b8\u09be\u0987\u0995\u09c7\u09b2","fr":"V\u00e9lo"}},{"key":"ebike_type","labels":{"ar":"\u062f\u0631\u0627\u062c\u0629 \u0643\u0647\u0631\u0628\u0627\u0626\u064a\u0629","en":"Electric Bike","ur":"\u0627\u0644\u06cc\u06a9\u0679\u0631\u06a9 \u0633\u0627\u0626\u06cc\u06a9\u0644","hi":"\u0907\u0932\u0947\u0915\u094d\u091f\u094d\u0930\u093f\u0915 \u0938\u093e\u0907\u0915\u093f\u0932","bn":"\u0987\u09b2\u09c7\u0995\u099f\u09cd\u09b0\u09bf\u0995 \u09b8\u09be\u0987\u0995\u09c7\u09b2","fr":"V\u00e9lo \u00e9lectrique"}},{"key":"fitness_type","labels":{"ar":"\u0623\u062c\u0647\u0632\u0629 \u0644\u064a\u0627\u0642\u0629","en":"Fitness Equipment","ur":"\u0641\u0679\u0646\u0633 \u0622\u0644\u0627\u062a","hi":"\u092b\u093f\u091f\u0928\u0947\u0938 \u0909\u092a\u0915\u0930\u0923","bn":"\u09ab\u09bf\u099f\u09a8\u09c7\u09b8 \u09af\u09a8\u09cd\u09a4\u09cd\u09b0","fr":"\u00c9quipement fitness"}},{"key":"sports_clothing_type","labels":{"ar":"\u0645\u0644\u0627\u0628\u0633 \u0631\u064a\u0627\u0636\u064a\u0629","en":"Sports Clothing","ur":"\u06a9\u06be\u06cc\u0644\u0648\u06ba \u06a9\u06d2 \u06a9\u067e\u0691\u06d2","hi":"\u0916\u0947\u0932 \u0915\u092a\u0921\u093c\u0947","bn":"\u0996\u09c7\u09b2\u09be\u09b0 \u09aa\u09cb\u09b6\u09be\u0995","fr":"V\u00eatements de sport"}},{"key":"sports_shoes_type","labels":{"ar":"\u0623\u062d\u0630\u064a\u0629 \u0631\u064a\u0627\u0636\u064a\u0629","en":"Sports Shoes","ur":"\u06a9\u06be\u06cc\u0644\u0648\u06ba \u06a9\u06d2 \u062c\u0648\u062a\u06d2","hi":"\u0916\u0947\u0932 \u091c\u0942\u0924\u0947","bn":"\u0996\u09c7\u09b2\u09be\u09b0 \u099c\u09c1\u09a4\u09be","fr":"Chaussures de sport"}},{"key":"camping_gear_type","labels":{"ar":"\u0623\u062f\u0648\u0627\u062a \u062a\u062e\u064a\u064a\u0645","en":"Camping Gear","ur":"\u06a9\u06cc\u0645\u067e\u0646\u06af \u0633\u0627\u0645\u0627\u0646","hi":"\u0915\u0948\u0902\u092a\u093f\u0902\u0917 \u0938\u093e\u092e\u093e\u0928","bn":"\u0995\u09cd\u09af\u09be\u09ae\u09cd\u09aa\u09bf\u0982 \u09b8\u09be\u09ae\u0997\u09cd\u09b0\u09c0","fr":"\u00c9quipement camping"}},{"key":"balls_rackets_type","labels":{"ar":"\u0643\u0631\u0627\u062a \u0648\u0645\u0636\u0627\u0631\u0628","en":"Balls & Rackets","ur":"\u06af\u06cc\u0646\u062f\u06cc\u06ba \u0648 \u0631\u06cc\u06a9\u06cc\u0679","hi":"\u0917\u0947\u0902\u0926 \u0914\u0930 \u0930\u0948\u0915\u0947\u091f","bn":"\u09ac\u09b2 \u0993 \u09b0\u200d\u09cd\u09af\u09be\u0995\u09c7\u099f","fr":"Ballons & Raquettes"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}]},"industries":{"kind":"types","entries":[{"key":"it","labels":{"ar":"\u062a\u0642\u0646\u064a\u0629 \u0627\u0644\u0645\u0639\u0644\u0648\u0645\u0627\u062a","en":"IT","ur":"\u0622\u0626\u06cc \u0679\u06cc","hi":"\u0906\u0908\u091f\u0940","bn":"\u0986\u0987\u099f\u09bf","fr":"Informatique"}},{"key":"engineering","labels":{"ar":"\u0647\u0646\u062f\u0633\u0629","en":"Engineering","ur":"\u0627\u0646\u062c\u06cc\u0646\u0626\u0631\u0646\u06af","hi":"\u0907\u0902\u091c\u0940\u0928\u093f\u092f\u0930\u093f\u0902\u0917","bn":"\u0987\u099e\u09cd\u099c\u09bf\u09a8\u09bf\u09af\u09bc\u09be\u09b0\u09bf\u0982","fr":"Ing\u00e9nierie"}},{"key":"healthcare","labels":{"ar":"\u0637\u0628 \u0648\u0635\u062d\u0629","en":"Healthcare","ur":"\u0635\u062d\u062a","hi":"\u0938\u094d\u0935\u093e\u0938\u094d\u0925\u094d\u092f","bn":"\u09b8\u09cd\u09ac\u09be\u09b8\u09cd\u09a5\u09cd\u09af","fr":"Sant\u00e9"}},{"key":"education","labels":{"ar":"\u062a\u0639\u0644\u064a\u0645","en":"Education","ur":"\u062a\u0639\u0644\u06cc\u0645","hi":"\u0936\u093f\u0915\u094d\u0937\u093e","bn":"\u09b6\u09bf\u0995\u09cd\u09b7\u09be","fr":"\u00c9ducation"}},{"key":"sales","labels":{"ar":"\u0645\u0628\u064a\u0639\u0627\u062a","en":"Sales","ur":"\u0633\u06cc\u0644\u0632","hi":"\u092c\u093f\u0915\u094d\u0930\u0940","bn":"\u09ac\u09bf\u0995\u09cd\u09b0\u09af\u09bc","fr":"Ventes"}},{"key":"marketing","labels":{"ar":"\u062a\u0633\u0648\u064a\u0642","en":"Marketing","ur":"\u0645\u0627\u0631\u06a9\u06cc\u0679\u0646\u06af","hi":"\u092e\u093e\u0930\u094d\u0915\u0947\u091f\u093f\u0902\u0917","bn":"\u09ae\u09be\u09b0\u09cd\u0995\u09c7\u099f\u09bf\u0982","fr":"Marketing"}},{"key":"sales_marketing","labels":{"ar":"\u0645\u0628\u064a\u0639\u0627\u062a \u0648\u062a\u0633\u0648\u064a\u0642","en":"Sales & Marketing","ur":"\u0633\u06cc\u0644\u0632 \u0648 \u0645\u0627\u0631\u06a9\u06cc\u0679\u0646\u06af","hi":"\u092c\u093f\u0915\u094d\u0930\u0940 \u0914\u0930 \u092e\u093e\u0930\u094d\u0915\u0947\u091f\u093f\u0902\u0917","bn":"\u09ac\u09bf\u0995\u09cd\u09b0\u09af\u09bc \u0993 \u09ac\u09bf\u09aa\u09a3\u09a8","fr":"Ventes & Marketing"}},{"key":"accounting_finance","labels":{"ar":"\u0645\u062d\u0627\u0633\u0628\u0629 \u0648\u0645\u0627\u0644\u064a\u0629","en":"Accounting & Finance","ur":"\u0627\u06a9\u0627\u0624\u0646\u0679\u0646\u06af \u0648 \u0645\u0627\u0644\u06cc\u0627\u062a","hi":"\u0932\u0947\u0916\u093e \u090f\u0935\u0902 \u0935\u093f\u0924\u094d\u0924","bn":"\u09b9\u09bf\u09b8\u09be\u09ac \u0993 \u0985\u09b0\u09cd\u09a5","fr":"Comptabilit\u00e9 & Finance"}},{"key":"hr","labels":{"ar":"\u0645\u0648\u0627\u0631\u062f \u0628\u0634\u0631\u064a\u0629","en":"Human Resources","ur":"\u0627\u06cc\u0686 \u0622\u0631","hi":"\u092e\u093e\u0928\u0935 \u0938\u0902\u0938\u093e\u0927\u0928","bn":"\u09ae\u09be\u09a8\u09ac\u09b8\u09ae\u09cd\u09aa\u09a6","fr":"Ressources humaines"}},{"key":"legal","labels":{"ar":"\u0642\u0627\u0646\u0648\u0646","en":"Legal","ur":"\u0642\u0627\u0646\u0648\u0646\u06cc","hi":"\u0935\u093f\u0927\u093f","bn":"\u0986\u0987\u09a8","fr":"Juridique"}},{"key":"media","labels":{"ar":"\u0625\u0639\u0644\u0627\u0645","en":"Media","ur":"\u0645\u06cc\u0688\u06cc\u0627","hi":"\u092e\u0940\u0921\u093f\u092f\u093e","bn":"\u09ae\u09bf\u09a1\u09bf\u09af\u09bc\u09be","fr":"M\u00e9dias"}},{"key":"hospitality","labels":{"ar":"\u0636\u064a\u0627\u0641\u0629","en":"Hospitality","ur":"\u0645\u06c1\u0645\u0627\u0646 \u0646\u0648\u0627\u0632\u06cc","hi":"\u0939\u0949\u0938\u094d\u092a\u093f\u091f\u0948\u0932\u093f\u091f\u0940","bn":"\u0986\u09a4\u09bf\u09a5\u09c7\u09af\u09bc\u09a4\u09be","fr":"H\u00f4tellerie"}},{"key":"construction","labels":{"ar":"\u0628\u0646\u0627\u0621 \u0648\u0645\u0642\u0627\u0648\u0644\u0627\u062a","en":"Construction","ur":"\u062a\u0639\u0645\u06cc\u0631\u0627\u062a","hi":"\u0928\u093f\u0930\u094d\u092e\u093e\u0923","bn":"\u09a8\u09bf\u09b0\u09cd\u09ae\u09be\u09a3","fr":"Construction"}},{"key":"manufacturing","labels":{"ar":"\u0635\u0646\u0627\u0639\u0629 \u0648\u0625\u0646\u062a\u0627\u062c","en":"Manufacturing","ur":"\u0635\u0646\u0639\u062a \u0648 \u067e\u06cc\u062f\u0627\u0648\u0627\u0631","hi":"\u0935\u093f\u0928\u093f\u0930\u094d\u092e\u093e\u0923","bn":"\u0989\u09ce\u09aa\u09be\u09a6\u09a8","fr":"Industrie"}},{"key":"logistics","labels":{"ar":"\u0646\u0642\u0644 \u0648\u0644\u0648\u062c\u0633\u062a\u064a\u0627\u062a","en":"Logistics","ur":"\u0646\u0642\u0644 \u0648 \u062d\u0645\u0644","hi":"\u0930\u0938\u0926","bn":"\u09aa\u09b0\u09bf\u09ac\u09b9\u09a8","fr":"Logistique"}},{"key":"customer_service","labels":{"ar":"\u062e\u062f\u0645\u0629 \u0639\u0645\u0644\u0627\u0621","en":"Customer Service","ur":"\u06a9\u0633\u0679\u0645\u0631 \u0633\u0631\u0648\u0633","hi":"\u0917\u094d\u0930\u093e\u0939\u0915 \u0938\u0947\u0935\u093e","bn":"\u0997\u09cd\u09b0\u09be\u09b9\u0995 \u09b8\u09c7\u09ac\u09be","fr":"Service client"}},{"key":"admin","labels":{"ar":"\u0625\u062f\u0627\u0631\u064a \u0648\u0645\u0643\u062a\u0628\u064a","en":"Administrative","ur":"\u0627\u0646\u062a\u0638\u0627\u0645\u06cc","hi":"\u092a\u094d\u0930\u0936\u093e\u0938\u0928\u093f\u0915","bn":"\u09aa\u09cd\u09b0\u09b6\u09be\u09b8\u09a8\u09bf\u0995","fr":"Administratif"}},{"key":"domestic","labels":{"ar":"\u0639\u0645\u0627\u0644\u0629 \u0645\u0646\u0632\u0644\u064a\u0629","en":"Domestic Work","ur":"\u06af\u06be\u0631\u06cc\u0644\u0648 \u0645\u0644\u0627\u0632\u0645\u062a","hi":"\u0918\u0930\u0947\u0932\u0942 \u0915\u093e\u092e","bn":"\u0997\u09c3\u09b9\u0995\u09b0\u09cd\u09ae","fr":"Emploi domestique"}},{"key":"agriculture","labels":{"ar":"\u0632\u0631\u0627\u0639\u0629","en":"Agriculture","ur":"\u0632\u0631\u0627\u0639\u062a","hi":"\u0915\u0943\u0937\u093f","bn":"\u0995\u09c3\u09b7\u09bf","fr":"Agriculture"}},{"key":"design_creative","labels":{"ar":"\u062a\u0635\u0645\u064a\u0645 \u0648\u0625\u0628\u062f\u0627\u0639","en":"Design & Creative","ur":"\u0688\u06cc\u0632\u0627\u0626\u0646","hi":"\u0921\u093f\u091c\u093c\u093e\u0907\u0928","bn":"\u09a1\u09bf\u099c\u09be\u0987\u09a8","fr":"Design & Cr\u00e9ation"}},{"key":"security","labels":{"ar":"\u0623\u0645\u0646 \u0648\u062d\u0631\u0627\u0633\u0629","en":"Security","ur":"\u0633\u06cc\u06a9\u06cc\u0648\u0631\u0679\u06cc","hi":"\u0938\u0941\u0930\u0915\u094d\u0937\u093e","bn":"\u09a8\u09bf\u09b0\u09be\u09aa\u09a4\u09cd\u09a4\u09be","fr":"S\u00e9curit\u00e9"}},{"key":"retail","labels":{"ar":"\u062a\u062c\u0632\u0626\u0629 \u0648\u0645\u062a\u0627\u062c\u0631","en":"Retail","ur":"\u062e\u0631\u062f\u06c1 \u0641\u0631\u0648\u0634\u06cc","hi":"\u0916\u0941\u0926\u0930\u093e","bn":"\u0996\u09c1\u099a\u09b0\u09be","fr":"Commerce de d\u00e9tail"}},{"key":"realestate","labels":{"ar":"\u0639\u0642\u0627\u0631\u0627\u062a","en":"Real Estate","ur":"\u062c\u0627\u0626\u06cc\u062f\u0627\u062f","hi":"\u0930\u093f\u092f\u0932 \u090f\u0938\u094d\u091f\u0947\u091f","bn":"\u09b0\u09bf\u09af\u09bc\u09c7\u09b2 \u098f\u09b8\u09cd\u099f\u09c7\u099f","fr":"Immobilier"}},{"key":"driving_transport","labels":{"ar":"\u0642\u064a\u0627\u062f\u0629 \u0648\u0646\u0642\u0644","en":"Driving & Transport","ur":"\u0688\u0631\u0627\u0626\u06cc\u0648\u0646\u06af \u0648 \u0646\u0642\u0644 \u0648 \u062d\u0645\u0644","hi":"\u0921\u094d\u0930\u093e\u0907\u0935\u093f\u0902\u0917 \u0914\u0930 \u092a\u0930\u093f\u0935\u0939\u0928","bn":"\u09a1\u09cd\u09b0\u09be\u0987\u09ad\u09bf\u0982 \u0993 \u09aa\u09b0\u09bf\u09ac\u09b9\u09a8","fr":"Conduite & Transport"}},{"key":"banking","labels":{"ar":"\u0628\u0646\u0648\u0643","en":"Banking","ur":"\u0628\u06cc\u0646\u06a9\u0646\u06af","hi":"\u092c\u0948\u0902\u0915\u093f\u0902\u0917","bn":"\u09ac\u09cd\u09af\u09be\u0982\u0995\u09bf\u0982","fr":"Banque"}},{"key":"oil_gas_energy","labels":{"ar":"\u0646\u0641\u0637 \u0648\u063a\u0627\u0632 \u0648\u0637\u0627\u0642\u0629","en":"Oil, Gas & Energy","ur":"\u062a\u06cc\u0644\u060c \u06af\u06cc\u0633 \u0648 \u062a\u0648\u0627\u0646\u0627\u0626\u06cc","hi":"\u0924\u0947\u0932, \u0917\u0948\u0938 \u0914\u0930 \u090a\u0930\u094d\u091c\u093e","bn":"\u09a4\u09c7\u09b2, \u0997\u09cd\u09af\u09be\u09b8 \u0993 \u09b6\u0995\u09cd\u09a4\u09bf","fr":"P\u00e9trole, Gaz & \u00c9nergie"}},{"key":"beauty_wellness","labels":{"ar":"\u062c\u0645\u0627\u0644 \u0648\u0639\u0627\u0641\u064a\u0629","en":"Beauty & Wellness","ur":"\u062e\u0648\u0628\u0635\u0648\u0631\u062a\u06cc \u0648 \u0635\u062d\u062a","hi":"\u0938\u094c\u0902\u0926\u0930\u094d\u092f \u0914\u0930 \u0915\u0932\u094d\u092f\u093e\u0923","bn":"\u09b8\u09cc\u09a8\u09cd\u09a6\u09b0\u09cd\u09af \u0993 \u09b8\u09c1\u09b8\u09cd\u09a5\u09a4\u09be","fr":"Beaut\u00e9 & Bien-\u00eatre"}},{"key":"textiles_garment","labels":{"ar":"\u0645\u0646\u0633\u0648\u062c\u0627\u062a \u0648\u0645\u0644\u0627\u0628\u0633","en":"Textiles & Garments","ur":"\u0679\u06cc\u06a9\u0633\u0679\u0627\u0626\u0644 \u0648 \u0645\u0644\u0628\u0648\u0633\u0627\u062a","hi":"\u0935\u0938\u094d\u0924\u094d\u0930 \u0914\u0930 \u092a\u0930\u093f\u0927\u093e\u0928","bn":"\u099f\u09c7\u0995\u09cd\u09b8\u099f\u09be\u0987\u09b2 \u0993 \u09aa\u09cb\u09b6\u09be\u0995","fr":"Textile & Confection"}},{"key":"food_beverage","labels":{"ar":"\u0623\u063a\u0630\u064a\u0629 \u0648\u0645\u0634\u0631\u0648\u0628\u0627\u062a","en":"Food & Beverage","ur":"\u06a9\u06be\u0627\u0646\u0627 \u0648 \u0645\u0634\u0631\u0648\u0628\u0627\u062a","hi":"\u0916\u093e\u0926\u094d\u092f \u0914\u0930 \u092a\u0947\u092f","bn":"\u0996\u09be\u09a6\u09cd\u09af \u0993 \u09aa\u09be\u09a8\u09c0\u09af\u09bc","fr":"Agroalimentaire"}},{"key":"secretarial_admin","labels":{"ar":"\u0633\u0643\u0631\u062a\u0627\u0631\u064a\u0629 \u0648\u0625\u062f\u0627\u0631\u0629","en":"Secretarial & Admin","ur":"\u0633\u06cc\u06a9\u0631\u0679\u0631\u06cc \u0648 \u0627\u0646\u062a\u0638\u0627\u0645\u06cc\u06c1","hi":"\u0938\u091a\u093f\u0935\u0940\u092f \u0914\u0930 \u092a\u094d\u0930\u0936\u093e\u0938\u0928","bn":"\u09b8\u099a\u09bf\u09ac\u09be\u09b2\u09af\u09bc \u0993 \u09aa\u09cd\u09b0\u09b6\u09be\u09b8\u09a8","fr":"Secr\u00e9tariat & Administration"}},{"key":"other","labels":{"ar":"\u0622\u062e\u0631","en":"Other","ur":"\u062f\u06cc\u06af\u0631","hi":"\u0905\u0928\u094d\u092f","bn":"\u0985\u09a8\u09cd\u09af\u09be\u09a8\u09cd\u09af","fr":"Autre"}}]},"services_tree":{"kind":"types","entries":[{"key":"plumbing","labels":{"ar":"\u0633\u0628\u0627\u0643\u0629","en":"Plumbing","ur":"\u067e\u0644\u0645\u0628\u0646\u06af","hi":"\u0928\u0932\u0938\u093e\u091c\u093c\u0940","bn":"\u09aa\u09cd\u09b2\u09be\u09ae\u09cd\u09ac\u09bf\u0982","fr":"Plomberie"}},{"key":"electrical","labels":{"ar":"\u0643\u0647\u0631\u0628\u0627\u0621","en":"Electrical","ur":"\u0628\u062c\u0644\u06cc","hi":"\u092c\u093f\u091c\u0932\u0940","bn":"\u09ac\u09bf\u09a6\u09cd\u09af\u09c1\u09ce","fr":"\u00c9lectricit\u00e9"}},{"key":"ac","labels":{"ar":"\u062a\u0643\u064a\u064a\u0641 \u0648\u062a\u0628\u0631\u064a\u062f","en":"AC & Cooling","ur":"\u0627\u06d2 \u0633\u06cc \u0648 \u06a9\u0648\u0644\u0646\u06af","hi":"\u090f\u0938\u0940 \u0914\u0930 \u0915\u0942\u0932\u093f\u0902\u0917","bn":"\u098f\u09b8\u09bf \u0993 \u09b6\u09c0\u09a4\u09b2\u09c0\u0995\u09b0\u09a3","fr":"Climatisation"}},{"key":"cleaning","labels":{"ar":"\u0646\u0638\u0627\u0641\u0629","en":"Cleaning","ur":"\u0635\u0641\u0627\u0626\u06cc","hi":"\u0938\u092b\u093e\u0908","bn":"\u09aa\u09b0\u09bf\u09b7\u09cd\u0995\u09be\u09b0","fr":"Nettoyage"}},{"key":"pest_control","labels":{"ar":"\u0645\u0643\u0627\u0641\u062d\u0629 \u062d\u0634\u0631\u0627\u062a","en":"Pest Control","ur":"\u06a9\u06cc\u0691\u06d2 \u06a9\u0646\u0679\u0631\u0648\u0644","hi":"\u0915\u0940\u091f \u0928\u093f\u092f\u0902\u0924\u094d\u0930\u0923","bn":"\u0995\u09c0\u099f\u09aa\u09a4\u0999\u09cd\u0997 \u09a8\u09bf\u09af\u09bc\u09a8\u09cd\u09a4\u09cd\u09b0\u09a3","fr":"D\u00e9sinsectisation"}},{"key":"moving","labels":{"ar":"\u0646\u0642\u0644 \u0639\u0641\u0634","en":"Moving","ur":"\u0645\u0646\u062a\u0642\u0644\u06cc","hi":"\u092e\u0942\u0935\u093f\u0902\u0917","bn":"\u09b8\u09cd\u09a5\u09be\u09a8\u09be\u09a8\u09cd\u09a4\u09b0","fr":"D\u00e9m\u00e9nagement"}},{"key":"drivers","labels":{"ar":"\u0633\u0627\u0626\u0642\u064a\u0646","en":"Drivers","ur":"\u0688\u0631\u0627\u0626\u06cc\u0648\u0631\u0632","hi":"\u0921\u094d\u0930\u093e\u0907\u0935\u0930","bn":"\u099a\u09be\u09b2\u0995","fr":"Chauffeurs"}},{"key":"delivery","labels":{"ar":"\u062a\u0648\u0635\u064a\u0644 \u0648\u0646\u0642\u0644","en":"Delivery","ur":"\u0688\u0644\u06cc\u0648\u0631\u06cc","hi":"\u0921\u093f\u0932\u0940\u0935\u0930\u0940","bn":"\u09a1\u09c7\u09b2\u09bf\u09ad\u09be\u09b0\u09bf","fr":"Livraison"}},{"key":"construction","labels":{"ar":"\u0628\u0646\u0627\u0621 \u0648\u062a\u0631\u0645\u064a\u0645","en":"Construction & Renovation","ur":"\u062a\u0639\u0645\u06cc\u0631 \u0648 \u0645\u0631\u0645\u062a","hi":"\u0928\u093f\u0930\u094d\u092e\u093e\u0923 \u0914\u0930 \u0928\u0935\u0940\u0928\u0940\u0915\u0930\u0923","bn":"\u09a8\u09bf\u09b0\u09cd\u09ae\u09be\u09a3 \u0993 \u09b8\u0982\u09b8\u09cd\u0995\u09be\u09b0","fr":"Construction"}},{"key":"painting","labels":{"ar":"\u062f\u0647\u0627\u0646\u0627\u062a","en":"Painting","ur":"\u067e\u06cc\u0646\u0679\u0646\u06af","hi":"\u092a\u0947\u0902\u091f\u093f\u0902\u0917","bn":"\u09b0\u0999 \u0995\u09b0\u09be","fr":"Peinture"}},{"key":"carpentry","labels":{"ar":"\u0646\u062c\u0627\u0631\u0629","en":"Carpentry","ur":"\u0628\u0691\u06be\u0626\u06cc","hi":"\u092c\u0922\u093c\u0908\u0917\u0940\u0930\u0940","bn":"\u099b\u09c1\u09a4\u09be\u09b0","fr":"Menuiserie"}},{"key":"insulation_waterproofing","labels":{"ar":"\u0639\u0632\u0644 \u0648\u0639\u0648\u0627\u0632\u0644","en":"Insulation & Waterproofing","ur":"\u0627\u0646\u0633\u0648\u0644\u06cc\u0634\u0646","hi":"\u0907\u0928\u094d\u0938\u0941\u0932\u0947\u0936\u0928","bn":"\u0987\u09a8\u09b8\u09c1\u09b2\u09c7\u09b6\u09a8","fr":"Isolation"}},{"key":"domestic_workers","labels":{"ar":"\u0639\u0645\u0627\u0644\u0629 \u0645\u0646\u0632\u0644\u064a\u0629","en":"Domestic Workers","ur":"\u06af\u06be\u0631\u06cc\u0644\u0648 \u0645\u0644\u0627\u0632\u0645\u06cc\u0646","hi":"\u0918\u0930\u0947\u0932\u0942 \u0915\u0930\u094d\u092e\u091a\u093e\u0930\u0940","bn":"\u0997\u09c3\u09b9\u0995\u09b0\u09cd\u09ae\u09c0","fr":"Employ\u00e9s de maison"}},{"key":"tutoring","labels":{"ar":"\u062a\u062f\u0631\u064a\u0633 \u062e\u0635\u0648\u0635\u064a","en":"Tutoring","ur":"\u0679\u06cc\u0648\u0634\u0646","hi":"\u091f\u094d\u092f\u0942\u0936\u0928","bn":"\u099f\u09bf\u0989\u09b6\u09a8","fr":"Tutorat"}},{"key":"beauty","labels":{"ar":"\u062a\u062c\u0645\u064a\u0644","en":"Beauty","ur":"\u0628\u06cc\u0648\u0679\u06cc","hi":"\u092c\u094d\u092f\u0942\u091f\u0940","bn":"\u09b8\u09cc\u09a8\u09cd\u09a6\u09b0\u09cd\u09af","fr":"Beaut\u00e9"}},{"key":"events","labels":{"ar":"\u062a\u0646\u0638\u064a\u0645 \u0641\u0639\u0627\u0644\u064a\u0627\u062a","en":"Events","ur":"\u062a\u0642\u0631\u06cc\u0628\u0627\u062a","hi":"\u0907\u0935\u0947\u0902\u091f\u094d\u0938","bn":"\u0987\u09ad\u09c7\u09a8\u09cd\u099f","fr":"\u00c9v\u00e9nements"}},{"key":"tech_support","labels":{"ar":"\u0635\u064a\u0627\u0646\u0629 \u0643\u0645\u0628\u064a\u0648\u062a\u0631 \u0648\u0623\u062c\u0647\u0632\u0629","en":"Tech Support","ur":"\u0679\u06cc\u06a9 \u0633\u067e\u0648\u0631\u0679","hi":"\u0924\u0915\u0928\u0940\u0915\u0940 \u0938\u0939\u093e\u092f\u0924\u093e","bn":"\u099f\u09c7\u0995 \u09b8\u09be\u09aa\u09cb\u09b0\u09cd\u099f","fr":"Support technique"}},{"key":"digital_marketing_design","labels":{"ar":"\u062a\u0633\u0648\u064a\u0642 \u0648\u062a\u0635\u0645\u064a\u0645 \u0631\u0642\u0645\u064a","en":"Digital Marketing & Design","ur":"\u0688\u06cc\u062c\u06cc\u0679\u0644 \u0645\u0627\u0631\u06a9\u06cc\u0679\u0646\u06af \u0648 \u0688\u06cc\u0632\u0627\u0626\u0646","hi":"\u0921\u093f\u091c\u093f\u091f\u0932 \u092e\u093e\u0930\u094d\u0915\u0947\u091f\u093f\u0902\u0917 \u0914\u0930 \u0921\u093f\u091c\u093c\u093e\u0907\u0928","bn":"\u09a1\u09bf\u099c\u09bf\u099f\u09be\u09b2 \u09ae\u09be\u09b0\u09cd\u0995\u09c7\u099f\u09bf\u0982 \u0993 \u09a1\u09bf\u099c\u09be\u0987\u09a8","fr":"Marketing & Design digital"}},{"key":"gardening","labels":{"ar":"\u0628\u0633\u062a\u0646\u0629","en":"Gardening","ur":"\u0628\u0627\u063a\u0628\u0627\u0646\u06cc","hi":"\u092c\u093e\u0917\u0935\u093e\u0928\u0940","bn":"\u09ac\u09be\u0997\u09be\u09a8","fr":"Jardinage"}},{"key":"legal_accounting","labels":{"ar":"\u0642\u0627\u0646\u0648\u0646 \u0648\u0645\u062d\u0627\u0633\u0628\u0629","en":"Legal & Accounting","ur":"\u0642\u0627\u0646\u0648\u0646 \u0648 \u0627\u06a9\u0627\u0624\u0646\u0679\u0646\u06af","hi":"\u0935\u093f\u0927\u093f \u0914\u0930 \u0932\u0947\u0916\u093e","bn":"\u0986\u0987\u09a8 \u0993 \u09b9\u09bf\u09b8\u09be\u09ac","fr":"Juridique & Comptabilit\u00e9"}},{"key":"car_transport","labels":{"ar":"\u0646\u0642\u0644 \u0633\u064a\u0627\u0631\u0627\u062a","en":"Car Transport","ur":"\u06a9\u0627\u0631 \u0646\u0642\u0644 \u0648 \u062d\u0645\u0644","hi":"\u0915\u093e\u0930 \u092a\u0930\u093f\u0935\u0939\u0928","bn":"\u0997\u09be\u09a1\u09bc\u09bf \u09aa\u09b0\u09bf\u09ac\u09b9\u09a8","fr":"Transport de voitures"}},{"key":"business_services","labels":{"ar":"\u062e\u062f\u0645\u0627\u062a \u0634\u0631\u0643\u0627\u062a","en":"Business Services","ur":"\u06a9\u0627\u0631\u0648\u0628\u0627\u0631\u06cc \u062e\u062f\u0645\u0627\u062a","hi":"\u0935\u094d\u092f\u093e\u0935\u0938\u093e\u092f\u093f\u0915 \u0938\u0947\u0935\u093e\u090f\u0901","bn":"\u09ac\u09cd\u09af\u09ac\u09b8\u09be\u09af\u09bc\u09bf\u0995 \u09b8\u09c7\u09ac\u09be","fr":"Services aux entreprises"}},{"key":"photography_video","labels":{"ar":"\u062a\u0635\u0648\u064a\u0631 \u0648\u0641\u064a\u062f\u064a\u0648","en":"Photography & Video","ur":"\u0641\u0648\u0679\u0648\u06af\u0631\u0627\u0641\u06cc \u0648 \u0648\u06cc\u0688\u06cc\u0648","hi":"\u092b\u094b\u091f\u094b\u0917\u094d\u0930\u093e\u092b\u0940 \u0914\u0930 \u0935\u0940\u0921\u093f\u092f\u094b","bn":"\u09ab\u099f\u09cb\u0997\u09cd\u09b0\u09be\u09ab\u09bf \u0993 \u09ad\u09bf\u09a1\u09bf\u0993","fr":"Photo & Vid\u00e9o"}},{"key":"appliance_repair","labels":{"ar":"\u0635\u064a\u0627\u0646\u0629 \u0623\u062c\u0647\u0632\u0629 \u0645\u0646\u0632\u0644\u064a\u0629","en":"Appliance Repair","ur":"\u0622\u0644\u0627\u062a \u06a9\u06cc \u0645\u0631\u0645\u062a","hi":"\u0909\u092a\u0915\u0930\u0923 \u092e\u0930\u092e\u094d\u092e\u0924","bn":"\u09af\u09a8\u09cd\u09a4\u09cd\u09b0 \u09ae\u09c7\u09b0\u09be\u09ae\u09a4","fr":"R\u00e9paration d'\u00e9lectrom\u00e9nager"}},{"key":"tailoring","labels":{"ar":"\u062e\u064a\u0627\u0637\u0629 \u0648\u062a\u0641\u0635\u064a\u0644","en":"Tailoring","ur":"\u0633\u0644\u0627\u0626\u06cc","hi":"\u0938\u093f\u0932\u093e\u0908","bn":"\u09b8\u09c7\u09b2\u09be\u0987","fr":"Couture"}},{"key":"translation","labels":{"ar":"\u062a\u0631\u062c\u0645\u0629","en":"Translation","ur":"\u062a\u0631\u062c\u0645\u06c1","hi":"\u0905\u0928\u0941\u0935\u093e\u0926","bn":"\u0985\u09a8\u09c1\u09ac\u09be\u09a6","fr":"Traduction"}},{"key":"consulting","labels":{"ar":"\u0627\u0633\u062a\u0634\u0627\u0631\u0627\u062a","en":"Consulting","ur":"\u0645\u0634\u0627\u0648\u0631\u062a","hi":"\u092a\u0930\u093e\u092e\u0930\u094d\u0936","bn":"\u09aa\u09b0\u09be\u09ae\u09b0\u09cd\u09b6","fr":"Conseil"}},{"key":"health_wellness","labels":{"ar":"\u0635\u062d\u0629 \u0648\u0639\u0627\u0641\u064a\u0629","en":"Health & Wellness","ur":"\u0635\u062d\u062a \u0648 \u062a\u0646\u062f\u0631\u0633\u062a\u06cc","hi":"\u0938\u094d\u0935\u093e\u0938\u094d\u0925\u094d\u092f \u0914\u0930 \u0915\u0932\u094d\u092f\u093e\u0923","bn":"\u09b8\u09cd\u09ac\u09be\u09b8\u09cd\u09a5\u09cd\u09af \u0993 \u09b8\u09c1\u09b8\u09cd\u09a5\u09a4\u09be","fr":"Sant\u00e9 & Bien-\u00eatre"}}]}};
const LEGACY_MAP = {"category_migration":{"pets":"livestock","books_courses":"books"},"subcategory_migration":{"cars.cars_used":{"category":"cars","subcategory":"cars_used","extra_fields":{}},"cars.cars_new":{"category":"cars","subcategory":"cars_new","extra_fields":{}},"cars.trucks":{"category":"cars","subcategory":"trucks","extra_fields":{}},"cars.spare_parts":{"category":"cars","subcategory":"spare_parts","extra_fields":{}},"cars.accessories":{"category":"cars","subcategory":"accessories","extra_fields":{}},"cars.car_services":{"category":"cars","subcategory":"car_services","extra_fields":{}},"cars.plates":{"category":"cars","subcategory":"plates","extra_fields":{}},"realestate.apt_rent":{"category":"realestate","subcategory":"apartment","extra_fields":{"deal_type":"rent"}},"realestate.apt_sale":{"category":"realestate","subcategory":"apartment","extra_fields":{"deal_type":"sale"}},"realestate.villa_rent":{"category":"realestate","subcategory":"villa","extra_fields":{"deal_type":"rent"}},"realestate.villa_sale":{"category":"realestate","subcategory":"villa","extra_fields":{"deal_type":"sale"}},"realestate.land":{"category":"realestate","subcategory":"land","extra_fields":{}},"realestate.commercial":{"category":"realestate","subcategory":"shop","extra_fields":{}},"realestate.farms":{"category":"realestate","subcategory":"farm","extra_fields":{}},"electronics.mobiles":{"category":"phones","subcategory":"smartphones","extra_fields":{}},"electronics.laptops":{"category":"electronics","subcategory":"laptops","extra_fields":{}},"electronics.tablets":{"category":"phones","subcategory":"tablets","extra_fields":{}},"electronics.audio":{"category":"electronics","subcategory":"audio","extra_fields":{}},"electronics.tv":{"category":"electronics","subcategory":"tv","extra_fields":{}},"electronics.appliances":{"category":"electronics","subcategory":"appliances","extra_fields":{}},"electronics.gaming":{"category":"games","subcategory":"consoles","extra_fields":{}},"jobs.job_offer":{"category":"jobs","subcategory":"general_jobs","extra_fields":{"post_type":"offer"}},"jobs.job_seeker":{"category":"jobs","subcategory":"general_jobs","extra_fields":{"post_type":"seeker"}},"services.plumbing":{"category":"services","subcategory":"plumbing","extra_fields":{}},"services.electrical":{"category":"services","subcategory":"electrical","extra_fields":{}},"services.ac":{"category":"services","subcategory":"ac","extra_fields":{}},"services.cleaning":{"category":"services","subcategory":"cleaning","extra_fields":{}},"services.moving":{"category":"services","subcategory":"moving","extra_fields":{}},"services.drivers":{"category":"services","subcategory":"drivers","extra_fields":{}},"services.delivery":{"category":"services","subcategory":"delivery","extra_fields":{}},"services.construction":{"category":"services","subcategory":"construction","extra_fields":{}},"services.painting":{"category":"services","subcategory":"painting","extra_fields":{}},"services.carpentry":{"category":"services","subcategory":"carpentry","extra_fields":{}},"services.tutoring":{"category":"services","subcategory":"tutoring","extra_fields":{}},"services.beauty":{"category":"services","subcategory":"beauty","extra_fields":{}},"services.events":{"category":"services","subcategory":"events","extra_fields":{}},"services.tech_support":{"category":"services","subcategory":"tech_support","extra_fields":{}},"services.gardening":{"category":"services","subcategory":"gardening","extra_fields":{}},"furniture.majlis":{"category":"furniture","subcategory":"majlis_sofas","extra_fields":{}},"furniture.bedroom":{"category":"furniture","subcategory":"bedroom","extra_fields":{}},"furniture.tables":{"category":"furniture","subcategory":"tables_chairs","extra_fields":{}},"furniture.wardrobes":{"category":"furniture","subcategory":"wardrobes","extra_fields":{}},"furniture.kitchen":{"category":"furniture","subcategory":"kitchen","extra_fields":{}},"furniture.decor":{"category":"furniture","subcategory":"decor_antiques","extra_fields":{}},"furniture.office_furniture":{"category":"furniture","subcategory":"office_furniture","extra_fields":{}},"livestock.camels":{"category":"livestock","subcategory":"camels","extra_fields":{}},"livestock.horses":{"category":"livestock","subcategory":"horses","extra_fields":{}},"livestock.sheep":{"category":"livestock","subcategory":"sheep_goats","extra_fields":{}},"livestock.cattle":{"category":"livestock","subcategory":"cattle","extra_fields":{}},"livestock.birds":{"category":"livestock","subcategory":"birds_poultry","extra_fields":{}},"livestock.cats":{"category":"livestock","subcategory":"cats","extra_fields":{}},"livestock.dogs":{"category":"livestock","subcategory":"dogs","extra_fields":{}},"livestock.fish":{"category":"livestock","subcategory":"fish","extra_fields":{}},"livestock.rabbits":{"category":"livestock","subcategory":"rabbits_small","extra_fields":{}},"livestock.supplies":{"category":"livestock","subcategory":"supplies_feed","extra_fields":{}},"personal.men_clothes":{"category":"personal","subcategory":"men_clothes","extra_fields":{}},"personal.women_clothes":{"category":"personal","subcategory":"women_clothes","extra_fields":{}},"personal.kids_clothes":{"category":"personal","subcategory":"kids_clothes","extra_fields":{}},"personal.perfumes":{"category":"beauty_health","subcategory":"perfumes","extra_fields":{}},"personal.watches":{"category":"personal","subcategory":"watches","extra_fields":{}},"personal.jewelry":{"category":"personal","subcategory":"jewelry","extra_fields":{}},"personal.bags":{"category":"personal","subcategory":"bags","extra_fields":{}},"personal.shoes":{"category":"personal","subcategory":"shoes","extra_fields":{}},"personal.glasses":{"category":"personal","subcategory":"glasses","extra_fields":{}},"auctions.car_auctions":{"category":"auctions","subcategory":"car_auctions","extra_fields":{}},"auctions.real_estate_auctions":{"category":"auctions","subcategory":"real_estate_auctions","extra_fields":{}},"auctions.antiques":{"category":"auctions","subcategory":"antiques","extra_fields":{}},"auctions.rare_items":{"category":"auctions","subcategory":"rare_items","extra_fields":{}},"books.academic":{"category":"books","subcategory":"academic","extra_fields":{}},"books.religious":{"category":"books","subcategory":"religious","extra_fields":{}},"books.novels":{"category":"books","subcategory":"novels_literature","extra_fields":{}},"books.magazines":{"category":"books","subcategory":"magazines","extra_fields":{}},"games.consoles":{"category":"games","subcategory":"consoles","extra_fields":{}},"games.video_games":{"category":"games","subcategory":"video_games","extra_fields":{}},"games.toys":{"category":"kids","subcategory":"kids_toys","extra_fields":{}},"games.board_games":{"category":"games","subcategory":"board_games","extra_fields":{}},"garden.plants":{"category":"garden","subcategory":"plants","extra_fields":{}},"garden.garden_tools":{"category":"garden","subcategory":"garden_tools","extra_fields":{}},"garden.outdoor_furniture":{"category":"garden","subcategory":"outdoor_furniture","extra_fields":{}},"sports.fitness":{"category":"sports","subcategory":"fitness_equipment","extra_fields":{}},"sports.bicycles":{"category":"sports","subcategory":"bicycles","extra_fields":{}},"sports.outdoor":{"category":"sports","subcategory":"outdoor_camping","extra_fields":{}},"sports.team_sports":{"category":"sports","subcategory":"team_sports","extra_fields":{}},"kids.baby_gear":{"category":"kids","subcategory":"baby_gear","extra_fields":{}},"kids.kids_toys":{"category":"kids","subcategory":"kids_toys","extra_fields":{}},"kids.kids_furniture":{"category":"kids","subcategory":"kids_furniture","extra_fields":{}},"phones.smartphones":{"category":"phones","subcategory":"smartphones","extra_fields":{}},"phones.tablets":{"category":"phones","subcategory":"tablets","extra_fields":{}},"phones.phone_accessories":{"category":"phones","subcategory":"phone_accessories","extra_fields":{}},"phones.smart_watches":{"category":"phones","subcategory":"smart_watches","extra_fields":{}},"pets.cats":{"category":"livestock","subcategory":"cats","extra_fields":{}},"pets.dogs":{"category":"livestock","subcategory":"dogs","extra_fields":{}},"pets.birds":{"category":"livestock","subcategory":"birds_poultry","extra_fields":{}},"pets.fish":{"category":"livestock","subcategory":"fish","extra_fields":{}},"pets.pet_accessories":{"category":"livestock","subcategory":"supplies_feed","extra_fields":{}},"beauty_health.cosmetics":{"category":"beauty_health","subcategory":"cosmetics","extra_fields":{}},"beauty_health.perfumes":{"category":"beauty_health","subcategory":"perfumes","extra_fields":{}},"beauty_health.skincare":{"category":"beauty_health","subcategory":"skincare","extra_fields":{}},"beauty_health.haircare":{"category":"beauty_health","subcategory":"haircare","extra_fields":{}},"beauty_health.health_supplements":{"category":"beauty_health","subcategory":"health_supplements","extra_fields":{}},"food.homemade":{"category":"food","subcategory":"homemade","extra_fields":{}},"food.sweets":{"category":"food","subcategory":"sweets","extra_fields":{}},"food.honey_dates":{"category":"food","subcategory":"honey_dates","extra_fields":{}},"food.groceries":{"category":"food","subcategory":"groceries","extra_fields":{}},"business.shops_for_sale":{"category":"business","subcategory":"shops_for_sale","extra_fields":{}},"business.company_assets":{"category":"business","subcategory":"company_assets","extra_fields":{}},"business.investment":{"category":"business","subcategory":"investment_partnership","extra_fields":{}},"equipment.construction":{"category":"equipment","subcategory":"construction_equipment","extra_fields":{}},"equipment.agri_equipment":{"category":"equipment","subcategory":"agri_equipment","extra_fields":{}},"equipment.generators":{"category":"equipment","subcategory":"generators","extra_fields":{}},"equipment.trucks":{"category":"cars","subcategory":"trucks","extra_fields":{}},"books_courses.books":{"category":"books","subcategory":"academic","extra_fields":{}},"books_courses.online_courses":{"category":"books","subcategory":"online_courses","extra_fields":{}},"books_courses.schoolbooks":{"category":"books","subcategory":"schoolbooks","extra_fields":{}},"tickets_events.concert_tickets":{"category":"tickets_events","subcategory":"concert_tickets","extra_fields":{}},"tickets_events.sports_tickets":{"category":"tickets_events","subcategory":"sports_tickets","extra_fields":{}},"tickets_events.travel_tickets":{"category":"tickets_events","subcategory":"travel_tickets","extra_fields":{}},"all.misc":{"category":"all","subcategory":"misc","extra_fields":{}},"realestate.farm_resthouse":{"category":"realestate","subcategory":"resthouse","extra_fields":{}}},"field_key_aliases":{"make":"brand","car_brand":"brand","phone_brand":"brand","car_model":"model","phone_model":"model","car_year":"year","car_trim":"trim","job_type":"employment_type","education_level":"education","field":"industry","area":"area_m2","rental_or_sale":"deal_type","listing_type":"deal_type","furnishing":"furnished","air_conditioning":"ac_type","experience_years":"experience","power":"inverter","phone_color":"color","mileage":"kilometers","nationality_required":"nationality_preference"},"value_aliases":{"transmission":{"\u0623\u0648\u062a\u0648\u0645\u0627\u062a\u064a\u0643":"automatic","\u0639\u0627\u062f\u064a":"manual","\u0639\u0627\u062f\u064a (\u064a\u062f\u0648\u064a)":"manual"},"fuel_type":{"\u0628\u0646\u0632\u064a\u0646":"petrol","\u062f\u064a\u0632\u0644":"diesel","\u0647\u0627\u064a\u0628\u0631\u062f":"hybrid","\u0643\u0647\u0631\u0628\u0627\u0621":"electric","\u0647\u0627\u064a\u0628\u0631\u062f \u0642\u0627\u0628\u0644 \u0644\u0644\u0634\u062d\u0646":"phev","\u0643\u0647\u0631\u0628\u0627\u0626\u064a":"electric"},"drive_type":{"\u062f\u0641\u0639 \u0623\u0645\u0627\u0645\u064a":"fwd","\u062f\u0641\u0639 \u062e\u0644\u0641\u064a":"rwd","\u062f\u0641\u0639 \u0631\u0628\u0627\u0639\u064a \u0645\u0633\u062a\u0645\u0631":"awd","\u062f\u0628\u0644":"4wd"},"body_type":{"\u0633\u064a\u062f\u0627\u0646":"sedan","SUV":"suv","\u0643\u0631\u0648\u0633 \u0623\u0648\u0641\u0631":"crossover","\u0643\u0648\u0628\u064a\u0647":"coupe","\u0647\u0627\u062a\u0634\u0628\u0627\u0643":"hatchback","\u0628\u064a\u0643 \u0623\u0628":"pickup","\u0641\u0627\u0646":"van","\u0643\u0627\u0628\u0631\u064a\u0648\u0644\u064a\u0647":"convertible","\u0633\u062a\u064a\u0634\u0646":"wagon","\u0645\u064a\u0646\u064a \u0641\u0627\u0646":"minivan"},"condition":{"\u062c\u062f\u064a\u062f":"new","\u0645\u0645\u062a\u0627\u0632":"excellent","\u062c\u064a\u062f \u062c\u062f\u064b\u0627":"very_good","\u062c\u064a\u062f":"good","\u064a\u062d\u062a\u0627\u062c \u0635\u064a\u0627\u0646\u0629":"needs_repair","\u0645\u0635\u062f\u0648\u0645":"damaged","\u0645\u0633\u062a\u0639\u0645\u0644":"used","\u064a\u062d\u062a\u0627\u062c \u062a\u062c\u062f\u064a\u062f":"needs_renovation","\u0644\u0644\u0647\u062f\u0645":"for_demolition","\u062c\u062f\u064a\u062f \u0628\u0643\u0631\u062a\u0648\u0646\u0647":"new_sealed","\u0643\u0627\u0644\u062c\u062f\u064a\u062f":"like_new","\u064a\u062d\u062a\u0627\u062c \u062a\u0631\u0645\u064a\u0645":"needs_restoration","\u062c\u062f\u064a\u062f \u0628\u0627\u0644\u062a\u0627\u063a":"new_with_tags","\u0644\u0644\u0642\u0637\u0639 / \u0627\u0644\u0641\u0643":"for_parts","\u0644\u0644\u0647\u0648\u0627\u0629 / \u0644\u0644\u062c\u0645\u0639":"collectors","\u062a\u062d\u0641\u0629 / \u0623\u062b\u0631\u064a":"antique","\u062c\u062f\u064a\u062f\u0629":"new","\u0645\u0633\u062a\u0639\u0645\u0644\u0629":"used","\u0645\u0645\u062a\u0627\u0632\u0629":"excellent","\u062a\u062d\u062a\u0627\u062c \u0625\u0635\u0644\u0627\u062d\u0627\u062a":"needs_repair","\u0645\u0633\u062a\u0639\u0645\u0644 \u0645\u0645\u062a\u0627\u0632":"excellent","\u0645\u0633\u062a\u0639\u0645\u0644 \u062c\u064a\u062f":"good","\u062c\u062f\u064a\u062f \u0628\u0627\u0644\u0643\u0631\u062a\u0648\u0646":"new_sealed","\u062c\u062f\u064a\u062f \u0628\u0627\u0644\u0639\u0644\u0628\u0629":"new_sealed","\u062c\u062f\u064a\u062f \u0648\u0645\u063a\u0644\u0651\u0641":"new_sealed","\u0645\u0641\u062a\u0648\u062d \u063a\u064a\u0631 \u0645\u0633\u062a\u0639\u0645\u0644":"like_new","\u0634\u0628\u0647 \u062c\u062f\u064a\u062f":"like_new","\u0644\u0644\u062a\u0631\u0645\u064a\u0645":"needs_restoration","\u062c\u064a\u062f \u062c\u062f\u0627\u064b":"very_good"},"color":{"\u0623\u0628\u064a\u0636":"white","\u0623\u0633\u0648\u062f":"black","\u0641\u0636\u064a":"silver","\u0631\u0645\u0627\u062f\u064a":"grey","\u0623\u0632\u0631\u0642":"blue","\u0623\u062d\u0645\u0631":"red","\u0630\u0647\u0628\u064a":"gold","\u0628\u0646\u064a":"brown","\u0623\u062e\u0636\u0631":"green","\u0628\u064a\u062c":"beige","\u0622\u062e\u0631":"other"},"interior_color":{"\u0623\u0628\u064a\u0636":"white","\u0623\u0633\u0648\u062f":"black","\u0641\u0636\u064a":"silver","\u0631\u0645\u0627\u062f\u064a":"grey","\u0623\u0632\u0631\u0642":"blue","\u0623\u062d\u0645\u0631":"red","\u0630\u0647\u0628\u064a":"gold","\u0628\u0646\u064a":"brown","\u0623\u062e\u0636\u0631":"green","\u0628\u064a\u062c":"beige","\u0622\u062e\u0631":"other"},"engine_size":{"\u0623\u0642\u0644 \u0645\u0646 1.5L":"lt_1_5","1.5L-2.0L":"1_5_2_0","2.1L-3.0L":"2_1_3_0","3.1L-4.0L":"3_1_4_0","\u0623\u0643\u062b\u0631 \u0645\u0646 4.0L":"gt_4_0","\u0643\u0647\u0631\u0628\u0627\u0621":"electric","\u0643\u0647\u0631\u0628\u0627\u0626\u064a":"electric"},"cylinders":{"\u0643\u0647\u0631\u0628\u0627\u0621":"electric","\u0643\u0647\u0631\u0628\u0627\u0626\u064a":"electric"},"regional_specs":{"\u062e\u0644\u064a\u062c\u064a":"gcc","\u0633\u0639\u0648\u062f\u064a":"saudi","\u0625\u0645\u0627\u0631\u0627\u062a\u064a":"emirati","\u0645\u0635\u0631\u064a":"egyptian","\u0623\u0645\u0631\u064a\u0643\u064a":"american","\u0643\u0646\u062f\u064a":"canadian","\u0623\u0648\u0631\u0648\u0628\u064a":"european","\u064a\u0627\u0628\u0627\u0646\u064a":"japanese","\u0643\u0648\u0631\u064a":"korean","\u0635\u064a\u0646\u064a":"chinese","\u0622\u062e\u0631":"other","\u0623\u062e\u0631\u0649":"other"},"seller_type":{"\u0641\u0631\u062f":"individual","\u0645\u0639\u0631\u0636":"dealer"},"ownership":{"\u0645\u0644\u0643":"owned","\u0644\u0644\u062a\u0646\u0627\u0632\u0644":"lease_transfer"},"customs_status":{"\u0645\u062f\u0641\u0648\u0639 \u0627\u0644\u062c\u0645\u0631\u0643":"paid","\u063a\u064a\u0631 \u0645\u062f\u0641\u0648\u0639 \u0627\u0644\u062c\u0645\u0631\u0643":"unpaid","\u0645\u062f\u0641\u0648\u0639":"paid","\u0645\u0639\u0631\u0648\u0636 \u0644\u0644\u062a\u0646\u0627\u0632\u0644":"unpaid"},"inspection_status":{"\u0641\u062d\u0635 \u062d\u062f\u064a\u062b":"recent","\u0645\u0646\u062a\u0647\u064a":"expired","\u0644\u0645 \u064a\u064f\u0641\u062d\u0635":"none","\u064a\u062d\u062a\u0627\u062c \u062a\u062c\u062f\u064a\u062f":"needs_renewal","\u0641\u062d\u0635 \u0645\u0646\u062a\u0647\u064a":"expired","\u0644\u0645 \u064a\u062a\u0645 \u0627\u0644\u0641\u062d\u0635":"none"},"accident_history":{"\u0628\u062f\u0648\u0646 \u062d\u0648\u0627\u062f\u062b":"none","\u0628\u0633\u064a\u0637\u0629":"minor","\u0643\u0628\u064a\u0631\u0629":"major","\u063a\u064a\u0631 \u0645\u0639\u0631\u0648\u0641":"unknown","\u062d\u0648\u0627\u062f\u062b \u0628\u0633\u064a\u0637\u0629":"minor","\u062d\u0648\u0627\u062f\u062b \u0643\u0628\u064a\u0631\u0629":"major"},"service_history":{"\u0645\u0648\u062b\u0642":"documented","\u062c\u0632\u0626\u064a":"partial","\u063a\u064a\u0631 \u0645\u062a\u0648\u0641\u0631":"none"},"warranty":{"\u0633\u0627\u0631\u064a":"active","\u0645\u0646\u062a\u0647\u064a":"expired","\u0644\u0627 \u064a\u0648\u062c\u062f":"none","\u0636\u0645\u0627\u0646 \u0648\u0643\u064a\u0644":"agent_warranty","\u0636\u0645\u0627\u0646 \u0645\u062d\u0644":"store","\u0645\u0639 \u0636\u0645\u0627\u0646":"agent_warranty","\u0636\u0645\u0627\u0646 \u0645\u0646\u062a\u0647\u064a":"expired","\u0636\u0645\u0627\u0646 \u0645\u0646\u062a\u0647\u064d":"expired","\u0628\u062f\u0648\u0646 \u0636\u0645\u0627\u0646":"none","\u0646\u0639\u0645":"agent_warranty","\u0644\u0627":"none"},"finance_available":{"\u0646\u0639\u0645":true,"\u0644\u0627":false,"\u063a\u064a\u0631 \u0645\u062d\u062f\u062f":"unspecified"},"export_available":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"boat_type":{"\u064a\u062e\u062a":"yacht","\u0642\u0627\u0631\u0628 \u0635\u064a\u062f":"fishing","\u0642\u0627\u0631\u0628 \u0633\u0631\u064a\u0639":"speedboat","\u062c\u062a \u0633\u0643\u064a":"jet_ski","\u0642\u0627\u0631\u0628 \u0634\u0631\u0627\u0639\u064a":"sailboat","\u0622\u062e\u0631":"other"},"truck_type":{"\u0628\u064a\u0643 \u0623\u0628":"pickup","\u0633\u0637\u062d\u0647":"flatbed","\u0627\u0644\u0639\u0644\u0628\u0629":"box","\u0635\u0647\u0631\u064a\u062c":"tanker","\u0642\u0644\u0627\u0628":"dump","\u0645\u0642\u0637\u0648\u0631\u0629":"trailer","\u062d\u0627\u0641\u0644\u0629":"bus","\u0622\u062e\u0631":"other"},"part_origin":{"\u0623\u0635\u0644\u064a\u0629 \u0648\u0643\u0627\u0644\u0629":"oem_original","\u062a\u062c\u0627\u0631\u064a / \u0628\u062f\u064a\u0644":"aftermarket","\u0623\u0635\u0644\u064a\u0629 \u0645\u0633\u062a\u0639\u0645\u0644\u0629":"used_original"},"part_side":{"\u064a\u0633\u0627\u0631":"left_side","\u064a\u0645\u064a\u0646":"right_side","\u0632\u0648\u062c (\u064a\u0645\u064a\u0646 \u0648\u064a\u0633\u0627\u0631)":"pair_side","\u0623\u0645\u0627\u0645\u064a":"front_side","\u062e\u0644\u0641\u064a":"rear_side"},"plate_type":{"\u062e\u0627\u0635\u0629":"private","\u062a\u062c\u0627\u0631\u064a\u0629":"commercial","\u062f\u0631\u0627\u062c\u0629 \u0646\u0627\u0631\u064a\u0629":"motorcycle"},"rental_period":{"\u064a\u0648\u0645\u064a":"daily","\u0623\u0633\u0628\u0648\u0639\u064a":"weekly","\u0634\u0647\u0631\u064a":"monthly","\u0631\u0628\u0639 \u0633\u0646\u0648\u064a":"quarterly","\u0633\u0646\u0648\u064a":"yearly","\u062d\u0633\u0628 \u0627\u0644\u0645\u0634\u0631\u0648\u0639":"per_project"},"driver_included":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"service_kind":{"\u0641\u062d\u0635":"inspection","\u0646\u0642\u0644 \u0648\u0634\u062d\u0646":"shipping","\u062a\u0623\u0645\u064a\u0646":"insurance","\u062a\u0644\u0645\u064a\u0639 \u0648\u062d\u0645\u0627\u064a\u0629":"detailing","\u0635\u064a\u0627\u0646\u0629":"maintenance","\u0622\u062e\u0631":"other"},"motorcycle_type":{"\u0631\u064a\u0627\u0636\u064a\u0629":"sport_bike","\u0643\u0631\u0648\u0632\u0631":"cruiser","\u0633\u0643\u0648\u062a\u0631":"scooter","\u0637\u0631\u0642 \u0648\u0639\u0631\u0629":"offroad","\u0633\u064a\u0627\u062d\u064a\u0629":"touring"},"originality":{"\u0623\u0635\u0644\u064a":"original","\u0645\u0631\u0645\u0645\u0629":"restored","\u0645\u0639\u062f\u0644\u0629":"modified"},"running":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"features":{"\u0641\u062a\u062d\u0629 \u0633\u0642\u0641":"sunroof","\u0645\u0642\u0627\u0639\u062f \u062c\u0644\u062f":"leather_seats","\u0643\u0627\u0645\u064a\u0631\u0627 360":"camera_360","\u062d\u0633\u0627\u0633\u0627\u062a \u0631\u0643\u0646":"parking_sensors","\u0645\u062b\u0628\u062a \u0633\u0631\u0639\u0629":"cruise_control","Apple CarPlay":"apple_carplay","Android Auto":"android_auto","\u0645\u0642\u0627\u0639\u062f \u0645\u062f\u0641\u0623\u0629":"heated_seats","\u0646\u0642\u0637\u0629 \u0639\u0645\u064a\u0627\u0621":"blind_spot","\u0645\u0633\u0627\u0639\u062f \u0627\u0644\u062d\u0627\u0631\u0629":"lane_assist","\u062f\u062e\u0648\u0644 \u0628\u062f\u0648\u0646 \u0645\u0641\u062a\u0627\u062d":"keyless_entry","\u062a\u0634\u063a\u064a\u0644 \u0639\u0646 \u0628\u064f\u0639\u062f":"remote_start"},"charging_type":{"\u0634\u062d\u0646 \u0645\u0646\u0632\u0644\u064a":"home_charging","\u0634\u062d\u0646 \u0633\u0631\u064a\u0639":"fast_charging","Type 2":"type2","CCS":"ccs","CHAdeMO":"chademo"},"ev_charging_port":{"Type 2":"type2","CCS2":"ccs2","CCS1":"ccs1","CHAdeMO":"chademo","GB/T":"gbt","Tesla / NACS":"tesla_nacs"},"negotiable":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"ownership_transfer_method":{"\u0639\u0642\u062f \u0645\u0633\u062c\u0644 \u0634\u0647\u0631 \u0639\u0642\u0627\u0631\u064a":"registered_contract","\u062a\u0648\u0643\u064a\u0644 \u0628\u064a\u0639":"sale_power_of_attorney","\u062a\u0648\u0643\u064a\u0644 \u0625\u062f\u0627\u0631\u0629":"management_power_of_attorney","\u0639\u0642\u062f \u0627\u0628\u062a\u062f\u0627\u0626\u064a":"preliminary_contract"},"paint_status":{"\u0628\u062f\u064a \u0648\u0643\u0627\u0644\u0629":"factory_paint","\u0631\u0634 \u062e\u0627\u0631\u062c\u064a":"exterior_respray","\u0631\u0634 \u062f\u0627\u062e\u0644\u064a":"interior_respray","\u0633\u0645\u0643\u0631\u0629":"bodywork"},"first_owner":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"agency_maintenance":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"plate_distinctive":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"deal_type":{"\u0644\u0644\u0628\u064a\u0639":"sale","\u0644\u0644\u0625\u064a\u062c\u0627\u0631":"rent","\u0644\u0644\u062a\u0642\u0628\u064a\u0644":"takeover","\u0644\u0644\u0628\u064a\u0639 \u0623\u0648 \u0627\u0644\u0625\u064a\u062c\u0627\u0631":"both"},"facade":{"\u0634\u0645\u0627\u0644\u064a\u0629":"north","\u062c\u0646\u0648\u0628\u064a\u0629":"south","\u0634\u0631\u0642\u064a\u0629":"east","\u063a\u0631\u0628\u064a\u0629":"west","\u0632\u0627\u0648\u064a\u0629":"corner","\u062b\u0644\u0627\u062b \u0648\u0627\u062c\u0647\u0627\u062a":"three","\u0623\u0631\u0628\u0639 \u0648\u0627\u062c\u0647\u0627\u062a":"four"},"furnished":{"\u0645\u0641\u0631\u0648\u0634":"furnished","\u063a\u064a\u0631 \u0645\u0641\u0631\u0648\u0634":"unfurnished","\u062c\u0632\u0626\u064a":"partial","\u0646\u0639\u0645":"furnished","\u0644\u0627":"unfurnished","\u062c\u0632\u0626\u064a\u0627\u064b":"partial","\u0645\u0641\u0631\u0648\u0634\u0629 \u0628\u0627\u0644\u0643\u0627\u0645\u0644":"furnished","\u0645\u0641\u0631\u0648\u0634\u0629 \u062c\u0632\u0626\u064a\u0627\u064b":"partial","\u063a\u064a\u0631 \u0645\u0641\u0631\u0648\u0634\u0629":"unfurnished","\u0645\u0639 \u0623\u062c\u0647\u0632\u0629 \u0641\u0642\u0637":"partial"},"rent_period":{"\u064a\u0648\u0645\u064a":"daily","\u0634\u0647\u0631\u064a":"monthly","\u0633\u0646\u0648\u064a":"yearly"},"elevator":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"ac_type":{"\u0645\u0631\u0643\u0632\u064a":"central","\u0633\u0628\u0644\u064a\u062a":"split","\u0634\u0628\u0627\u0643":"window","\u0644\u0627 \u064a\u0648\u062c\u062f":"none","\u063a\u064a\u0631 \u0645\u062a\u0648\u0641\u0631":"none"},"amenities":{"\u0645\u0633\u0628\u062d":"pool","\u062d\u062f\u064a\u0642\u0629":"garden","\u063a\u0631\u0641\u0629 \u062e\u0627\u062f\u0645\u0629":"maid_room","\u063a\u0631\u0641\u0629 \u0633\u0627\u0626\u0642":"driver_room","\u0633\u0637\u062d":"roof","\u0645\u0648\u0642\u0641 \u062e\u0627\u0635":"private_parking","\u0623\u0645\u0646 \u0648\u062d\u0631\u0627\u0633\u0629":"security","\u0646\u0627\u062f\u064a \u0631\u064a\u0627\u0636\u064a":"gym","\u0634\u0631\u0641\u0629":"balcony","\u0645\u062e\u0632\u0646":"storage","\u0645\u0635\u0639\u062f":"elevator","\u063a\u064a\u0631 \u0645\u062d\u062f\u062f":"unspecified"},"utilities":{"\u0643\u0647\u0631\u0628\u0627\u0621":"electricity","\u0645\u0627\u0621":"water","\u0635\u0631\u0641 \u0635\u062d\u064a":"sewage","\u0623\u0644\u064a\u0627\u0641 \u0628\u0635\u0631\u064a\u0629":"fiber","\u063a\u0627\u0632":"gas","\u063a\u064a\u0631 \u0645\u062d\u062f\u062f":"unspecified"},"ownership_type":{"\u0635\u0643 \u0625\u0644\u0643\u062a\u0631\u0648\u0646\u064a":"electronic_deed","\u0639\u0642\u062f":"contract","\u0645\u0646\u062d\u0629":"grant","\u0639\u0644\u0649 \u0627\u0644\u062e\u0627\u0631\u0637\u0629":"off_plan","\u062d\u0642 \u0627\u0646\u062a\u0641\u0627\u0639":"usufruct","\u063a\u064a\u0631 \u0645\u0639\u0631\u0648\u0641":"unknown","\u063a\u064a\u0631 \u0645\u062d\u062f\u062f":"unknown"},"completion_status":{"\u062c\u0627\u0647\u0632":"ready","\u0639\u0644\u0649 \u0627\u0644\u062e\u0627\u0631\u0637\u0629":"off_plan","\u0642\u064a\u062f \u0627\u0644\u0625\u0646\u0634\u0627\u0621":"under_construction"},"installment_available":{"\u0646\u0639\u0645":true,"\u0644\u0627":false,"\u063a\u064a\u0631 \u0645\u062d\u062f\u062f":"unspecified"},"listed_by":{"\u0645\u0627\u0644\u0643":"owner","\u0648\u0633\u064a\u0637":"agent","\u0645\u0637\u0648\u0631":"developer"},"land_use":{"\u0633\u0643\u0646\u064a\u0629":"residential","\u062a\u062c\u0627\u0631\u064a\u0629":"commercial","\u0633\u0643\u0646\u064a \u062a\u062c\u0627\u0631\u064a":"mixed_use","\u0632\u0631\u0627\u0639\u064a\u0629":"agricultural","\u0635\u0646\u0627\u0639\u064a\u0629":"industrial"},"finishing_level":{"\u0639\u0644\u0649 \u0627\u0644\u0637\u0648\u0628":"red_brick","\u0645\u062d\u0627\u0631\u0629":"plaster","\u0646\u0635\u0641 \u062a\u0634\u0637\u064a\u0628":"semi_finished","\u062a\u0634\u0637\u064a\u0628 \u0643\u0627\u0645\u0644":"full_finished","\u0633\u0648\u0628\u0631 \u0644\u0648\u0643\u0633":"super_lux","\u0623\u0644\u062a\u0631\u0627 \u0644\u0648\u0643\u0633":"ultra_lux","\u062a\u0634\u0637\u064a\u0628 \u0644\u0648\u0643\u0633":"lux"},"fal_license_type":{"\u0648\u0633\u0627\u0637\u0629 \u0639\u0642\u0627\u0631\u064a\u0629":"brokerage","\u062a\u0633\u0648\u064a\u0642":"marketing","\u0625\u062f\u0627\u0631\u0629 \u0623\u0645\u0644\u0627\u0643":"property_management","\u0625\u062f\u0627\u0631\u0629 \u0645\u0631\u0627\u0641\u0642":"facilities_management","\u0645\u0632\u0627\u062f\u0627\u062a \u0639\u0642\u0627\u0631\u064a\u0629":"auction"},"tenant_type":{"\u0639\u0648\u0627\u0626\u0644":"families","\u0639\u0632\u0627\u0628":"bachelors","\u0645\u0648\u0638\u0641\u0627\u062a":"female_employees","\u0639\u0645\u0627\u0644":"workers","\u0634\u0631\u0643\u0627\u062a":"companies"},"rent_payment_terms":{"\u062f\u0641\u0639\u0629 \u0648\u0627\u062d\u062f\u0629":"one_payment","\u062f\u0641\u0639\u062a\u064a\u0646":"two_payments","\u0634\u0647\u0631\u064a":"monthly_payment"},"ejar_registered":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"ownership_document_eg":{"\u0639\u0642\u062f \u0645\u0633\u062c\u0644 \u0634\u0647\u0631 \u0639\u0642\u0627\u0631\u064a":"registered_deed","\u0642\u0627\u0628\u0644 \u0644\u0644\u062a\u0633\u062c\u064a\u0644":"registrable","\u0635\u062d\u0629 \u062a\u0648\u0642\u064a\u0639":"signature_validity","\u062a\u0633\u0644\u0633\u0644 \u0645\u0644\u0643\u064a\u0629":"ownership_chain","\u062d\u0635\u0629 \u0641\u064a \u0627\u0644\u0623\u0631\u0636":"land_share_doc","\u062a\u0645\u0644\u064a\u0643":"freehold"},"old_rent":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"land_share":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"utilities_meters":{"\u0639\u062f\u0627\u062f \u0643\u0647\u0631\u0628\u0627\u0621 \u0642\u062f\u064a\u0645":"old_electricity_meter","\u0639\u062f\u0627\u062f \u0643\u0647\u0631\u0628\u0627\u0621 \u0643\u0627\u0631\u062a":"card_electricity_meter","\u0639\u062f\u0627\u062f \u063a\u0627\u0632":"gas_meter","\u0639\u062f\u0627\u062f \u0645\u064a\u0627\u0647":"water_meter","\u0645\u0648\u062a\u0648\u0631 \u0645\u064a\u0627\u0647":"water_motor"},"view_orientation":{"\u0628\u062d\u0631\u064a":"sea_facing","\u0642\u0628\u0644\u064a":"southern","\u0634\u0631\u0642\u064a":"eastern","\u063a\u0631\u0628\u064a":"western","\u0641\u064a\u0648 \u0645\u0641\u062a\u0648\u062d":"open_view","\u063a\u064a\u0631 \u0645\u062c\u0631\u0648\u062d":"unobstructed"},"deed_type_gulf":{"\u0635\u0643 \u0625\u0644\u0643\u062a\u0631\u0648\u0646\u064a":"electronic_deed","\u0635\u0643 \u0648\u0631\u0642\u064a":"paper_deed","\u062d\u062c\u0629 \u0627\u0633\u062a\u062d\u0643\u0627\u0645":"hujjat_istihkam","\u0645\u0646\u062d\u0629":"grant_deed"},"storage":{"32GB":"32gb","64GB":"64gb","128GB":"128gb","256GB":"256gb","512GB":"512gb","1TB":"1tb","2TB":"2tb","\u0622\u062e\u0631":"other"},"ram":{"2GB":"2gb","3GB":"3gb","4GB":"4gb","6GB":"6gb","8GB":"8gb","12GB":"12gb","16GB":"16gb","24GB":"24gb","32GB":"32gb"},"sim_type":{"\u0634\u0631\u064a\u062d\u0629 \u0639\u0627\u062f\u064a\u0629":"physical","eSIM":"esim","\u0634\u0631\u064a\u062d\u062a\u064a\u0646":"dual"},"network":{"5G":"5g","4G":"4g","3G":"3g"},"repair_history":{"\u0644\u0645 \u064a\u064f\u0641\u062a\u062d":"never","\u062a\u0645\u062a \u0635\u064a\u0627\u0646\u062a\u0647":"repaired","\u063a\u064a\u0631 \u0645\u0639\u0631\u0648\u0641":"unknown"},"accessories_included":{"\u0627\u0644\u0639\u0644\u0628\u0629":"box","\u0634\u0627\u062d\u0646":"charger","\u0643\u064a\u0628\u0644":"cable","\u062c\u0631\u0627\u0628":"case","\u0633\u0645\u0627\u0639\u0627\u062a":"earbuds"},"region_version":{"\u062e\u0644\u064a\u062c\u064a":"gcc","\u0645\u0635\u0631":"egypt","\u0639\u0627\u0644\u0645\u064a":"global","\u0622\u062e\u0631":"other"},"operator":{"\u0622\u062e\u0631":"other"},"customs_paid":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"warranty_region":{"\u0636\u0645\u0627\u0646 \u0645\u062d\u0644\u064a":"local_warranty","\u0636\u0645\u0627\u0646 \u062f\u0648\u0644\u064a":"international_warranty","\u0636\u0645\u0627\u0646 \u0625\u0645\u0627\u0631\u0627\u062a\u064a":"uae_warranty"},"brand":{"\u0622\u062e\u0631":"other","\u0639\u0628\u062f\u0627\u0644\u0635\u0645\u062f \u0627\u0644\u0642\u0631\u0634\u064a":"Abdul Samad Al Qurashi","\u0627\u0644\u0639\u0631\u0628\u064a\u0629 \u0644\u0644\u0639\u0648\u062f":"Arabian Oud","\u0623\u062c\u0645\u0644":"Ajmal","\u0644\u0637\u0627\u0641\u0629":"Lattafa","\u0623\u0631\u0645\u0627\u0641":"Armaf","\u0623\u062e\u0631\u0649":"other","\u0633\u0627\u0643\u0648 (SACO)":"SACO","\u0645\u062d\u0644\u064a":"local","\u0645\u0633\u062a\u0648\u0631\u062f":"imported","\u0635\u0646\u0627\u0639\u0629 \u064a\u062f\u0648\u064a\u0629":"handmade","\u062a\u0648\u064a\u0648\u062a\u0627":"Toyota","\u0646\u064a\u0633\u0627\u0646":"Nissan","\u0647\u0648\u0646\u062f\u0627":"Honda","\u0647\u064a\u0648\u0646\u062f\u0627\u064a":"Hyundai","\u0643\u064a\u0627":"Kia","\u0645\u0631\u0633\u064a\u062f\u0633":"Mercedes-Benz","\u0623\u0648\u062f\u064a":"Audi","\u0644\u0643\u0632\u0633":"Lexus","\u0641\u0648\u0631\u062f":"Ford","\u0634\u0641\u0631\u0648\u0644\u064a\u0647":"Chevrolet","\u062f\u0648\u062f\u062c":"Dodge","\u0643\u0631\u0627\u064a\u0633\u0644\u0631":"Chrysler","\u062c\u064a\u0628":"Jeep","\u0643\u0627\u062f\u064a\u0644\u0627\u0643":"Cadillac","\u0644\u064a\u0646\u0643\u0648\u0644\u0646":"Lincoln","\u0628\u064a\u0648\u0643":"Buick","\u0628\u0646\u062a\u0644\u064a":"Bentley","\u0631\u0648\u0644\u0632 \u0631\u0648\u064a\u0633":"Rolls-Royce","\u0641\u064a\u0631\u0627\u0631\u064a":"Ferrari","\u0644\u0627\u0645\u0628\u0648\u0631\u063a\u064a\u0646\u064a":"Lamborghini","\u0628\u0648\u0631\u0634":"Porsche","\u0645\u0627\u0632\u064a\u0631\u0627\u062a\u064a":"Maserati","\u0623\u0633\u062a\u0648\u0646 \u0645\u0627\u0631\u062a\u0646":"Aston Martin","\u062c\u0627\u0643\u0648\u0627\u0631":"Jaguar","\u0644\u0627\u0646\u062f \u0631\u0648\u0641\u0631":"Land Rover","\u0641\u0648\u0644\u0641\u0648":"Volvo","\u0645\u064a\u062a\u0633\u0648\u0628\u064a\u0634\u064a":"Mitsubishi","\u0633\u0648\u0632\u0648\u0643\u064a":"Suzuki","\u0625\u0646\u0641\u064a\u0646\u064a\u062a\u064a":"Infiniti","\u0623\u0643\u0648\u0631\u0627":"Acura","\u062a\u0633\u0644\u0627":"Tesla","\u062c\u064a\u0644\u064a":"Geely","\u0634\u064a\u0631\u064a":"Chery","\u0647\u0627\u0641\u0627\u0644":"Haval","\u062c\u064a\u0646\u064a\u0633\u064a\u0633":"Genesis","\u0645\u0627\u0643\u0644\u0627\u0631\u064a\u0646":"McLaren","\u0628\u0648\u063a\u0627\u062a\u064a":"Bugatti"},"resolution":{"HD":"hd","FHD":"fhd","4K":"4k","8K":"8k"},"panel":{"LED":"led","OLED":"oled","QLED":"qled","Mini-LED":"mini_led"},"appliance_type":{"\u062b\u0644\u0627\u062c\u0629":"refrigerator","\u063a\u0633\u0627\u0644\u0629 \u0645\u0644\u0627\u0628\u0633":"washing_machine","\u0646\u0634\u0627\u0641\u0629":"dryer","\u063a\u0633\u0627\u0644\u0629 \u0635\u062d\u0648\u0646":"dishwasher","\u0641\u0631\u0646 \u0643\u0647\u0631\u0628\u0627\u0626\u064a":"electric_oven","\u0641\u0631\u0646 \u063a\u0627\u0632":"gas_oven","\u0645\u064a\u0643\u0631\u0648\u0648\u064a\u0641":"microwave","\u0645\u0643\u064a\u0641 \u0633\u0628\u0644\u064a\u062a":"split_ac","\u0645\u0643\u064a\u0641 \u0634\u0628\u0627\u0643":"window_ac","\u0641\u0631\u064a\u0632\u0631":"freezer","\u062e\u0644\u0627\u0637":"blender","\u0645\u062d\u0636\u0631\u0629 \u0637\u0639\u0627\u0645":"food_processor","\u0645\u0643\u0646\u0633\u0629 \u0643\u0647\u0631\u0628\u0627\u0626\u064a\u0629":"vacuum","\u0633\u062e\u0627\u0646 \u0645\u064a\u0627\u0647":"water_heater","\u0645\u0631\u0648\u062d\u0629":"fan","\u062a\u0644\u0641\u0632\u064a\u0648\u0646":"television","\u0622\u062e\u0631":"other"},"inverter":{"\u0646\u0639\u0645":true,"\u0644\u0627":false,"\u0645\u0648\u0641\u0631 \u0644\u0644\u0637\u0627\u0642\u0629 (Inverter)":true,"\u0645\u0648\u0641\u0631 \u0644\u0644\u0637\u0627\u0642\u0629":true,"\u0639\u0627\u062f\u064a":false},"voltage":{"110V":"110v","220V":"220v","110V/220V":"dual_voltage","\u063a\u064a\u0631 \u0645\u062d\u062f\u062f":"unspecified"},"usage":{"\u0645\u0646\u0632\u0644\u064a":"home_use","\u062a\u062c\u0627\u0631\u064a / \u0645\u0637\u0639\u0645":"commercial_use","\u0645\u0643\u062a\u0628\u064a":"office_use","\u0635\u0646\u0627\u0639\u064a":"industrial_use"},"camera_type":{"DSLR":"dslr","\u0628\u062f\u0648\u0646 \u0645\u0631\u0622\u0629":"mirrorless","\u0643\u0627\u0645\u064a\u0631\u0627 \u0623\u0643\u0634\u0646":"action","\u062f\u0631\u0648\u0646":"drone","\u0639\u062f\u0633\u0629":"lens"},"instrument_type":{"\u0639\u0648\u062f":"oud_instrument","\u0628\u064a\u0627\u0646\u0648":"piano","\u062c\u064a\u062a\u0627\u0631":"guitar","\u0643\u0645\u0627\u0646":"violin","\u0637\u0628\u0648\u0644 \u0648\u0625\u064a\u0642\u0627\u0639":"drums","\u0623\u0648\u0631\u062c \u0648\u0643\u064a\u0628\u0648\u0631\u062f":"keyboard_instrument","\u0622\u0644\u0627\u062a \u0646\u0641\u062e":"wind_instrument","\u0622\u062e\u0631":"other"},"audio_type":{"\u0633\u0645\u0627\u0639\u0627\u062a \u0631\u0623\u0633":"headphones","\u0633\u0645\u0627\u0639\u0627\u062a":"earbuds","\u0633\u0645\u0627\u0639\u0629 \u062e\u0627\u0631\u062c\u064a\u0629":"speaker","\u0633\u0627\u0648\u0646\u062f \u0628\u0627\u0631":"soundbar","\u0645\u0633\u0631\u062d \u0645\u0646\u0632\u0644\u064a":"home_theater"},"gas_cylinder":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"post_type":{"\u0639\u0631\u0636 \u0648\u0638\u064a\u0641\u0629":"offer","\u0628\u0627\u062d\u062b \u0639\u0646 \u0639\u0645\u0644":"seeker","\u062a\u0642\u062f\u064a\u0645 \u062e\u062f\u0645\u0629":"offer","\u0637\u0644\u0628 \u062e\u062f\u0645\u0629":"request","\u0645\u0641\u0642\u0648\u062f":"lost_item","\u0645\u0648\u062c\u0648\u062f":"found_item"},"industry":{"\u062a\u0642\u0646\u064a\u0629 \u0627\u0644\u0645\u0639\u0644\u0648\u0645\u0627\u062a":"it","\u0647\u0646\u062f\u0633\u0629":"engineering","\u0637\u0628 \u0648\u0635\u062d\u0629":"healthcare","\u062a\u0639\u0644\u064a\u0645":"education","\u0645\u0628\u064a\u0639\u0627\u062a":"sales","\u062a\u0633\u0648\u064a\u0642":"marketing","\u0645\u0628\u064a\u0639\u0627\u062a \u0648\u062a\u0633\u0648\u064a\u0642":"sales_marketing","\u0645\u062d\u0627\u0633\u0628\u0629 \u0648\u0645\u0627\u0644\u064a\u0629":"accounting_finance","\u0645\u0648\u0627\u0631\u062f \u0628\u0634\u0631\u064a\u0629":"hr","\u0642\u0627\u0646\u0648\u0646":"legal","\u0625\u0639\u0644\u0627\u0645":"media","\u0636\u064a\u0627\u0641\u0629":"hospitality","\u0628\u0646\u0627\u0621 \u0648\u0645\u0642\u0627\u0648\u0644\u0627\u062a":"construction","\u0635\u0646\u0627\u0639\u0629 \u0648\u0625\u0646\u062a\u0627\u062c":"manufacturing","\u0646\u0642\u0644 \u0648\u0644\u0648\u062c\u0633\u062a\u064a\u0627\u062a":"logistics","\u062e\u062f\u0645\u0629 \u0639\u0645\u0644\u0627\u0621":"customer_service","\u0625\u062f\u0627\u0631\u064a \u0648\u0645\u0643\u062a\u0628\u064a":"admin","\u0639\u0645\u0627\u0644\u0629 \u0645\u0646\u0632\u0644\u064a\u0629":"domestic","\u0632\u0631\u0627\u0639\u0629":"agriculture","\u062a\u0635\u0645\u064a\u0645 \u0648\u0625\u0628\u062f\u0627\u0639":"design_creative","\u0623\u0645\u0646 \u0648\u062d\u0631\u0627\u0633\u0629":"security","\u062a\u062c\u0632\u0626\u0629 \u0648\u0645\u062a\u0627\u062c\u0631":"retail","\u0639\u0642\u0627\u0631\u0627\u062a":"realestate","\u0642\u064a\u0627\u062f\u0629 \u0648\u0646\u0642\u0644":"driving_transport","\u0628\u0646\u0648\u0643":"banking","\u0646\u0641\u0637 \u0648\u063a\u0627\u0632 \u0648\u0637\u0627\u0642\u0629":"oil_gas_energy","\u062c\u0645\u0627\u0644 \u0648\u0639\u0627\u0641\u064a\u0629":"beauty_wellness","\u0645\u0646\u0633\u0648\u062c\u0627\u062a \u0648\u0645\u0644\u0627\u0628\u0633":"textiles_garment","\u0623\u063a\u0630\u064a\u0629 \u0648\u0645\u0634\u0631\u0648\u0628\u0627\u062a":"food_beverage","\u0633\u0643\u0631\u062a\u0627\u0631\u064a\u0629 \u0648\u0625\u062f\u0627\u0631\u0629":"secretarial_admin","\u0622\u062e\u0631":"other","\u0623\u062e\u0631\u0649":"other","\u062a\u0639\u0644\u064a\u0645 \u0648\u062a\u062f\u0631\u064a\u0633":"education","\u0625\u0639\u0644\u0627\u0645 \u0648\u0635\u062d\u0627\u0641\u0629":"media","\u0636\u064a\u0627\u0641\u0629 \u0648\u0633\u064a\u0627\u062d\u0629":"hospitality","\u0628\u0646\u0627\u0621":"construction","\u0635\u0646\u0627\u0639\u0629":"manufacturing","\u0625\u062f\u0627\u0631\u064a":"admin"},"experience":{"\u0628\u062f\u0648\u0646 \u062e\u0628\u0631\u0629":"exp_none","1-2 \u0633\u0646\u0629":"1_2","3-5 \u0633\u0646\u0648\u0627\u062a":"3_5","6-10 \u0633\u0646\u0648\u0627\u062a":"6_10","\u0623\u0643\u062b\u0631 \u0645\u0646 10 \u0633\u0646\u0648\u0627\u062a":"gt_10","\u0645\u0628\u062a\u062f\u0626":"beginner","1-3 \u0633\u0646\u0648\u0627\u062a":"1_3","4-7 \u0633\u0646\u0648\u0627\u062a":"4_7","8+ \u0633\u0646\u0648\u0627\u062a":"8_plus"},"experience_level":{"\u0645\u0628\u062a\u062f\u0626":"entry","\u0645\u0647\u0646\u064a\u0629 \u0645\u0628\u0643\u0631\u0629":"junior","\u0645\u062a\u0648\u0633\u0637":"mid","\u0645\u062a\u0642\u062f\u0645":"senior","\u0642\u064a\u0627\u062f\u064a":"lead","\u0645\u062f\u064a\u0631":"manager","\u062a\u0646\u0641\u064a\u0630\u064a":"director","\u0645\u0628\u062a\u062f\u0626 (Entry)":"entry","\u0645\u0647\u0646\u064a\u0629 \u0645\u0628\u0643\u0631\u0629 (Junior)":"junior","\u0645\u062a\u0648\u0633\u0637 (Mid-level)":"mid","\u0645\u062a\u0648\u0633\u0637 (Mid)":"mid","\u0645\u062a\u0642\u062f\u0645 (Senior)":"senior","\u0642\u064a\u0627\u062f\u064a (Lead)":"lead","\u0645\u062f\u064a\u0631 (Manager)":"manager","\u062a\u0646\u0641\u064a\u0630\u064a (Director / VP)":"director","\u0645\u0628\u062a\u062f\u0626 (Junior)":"junior","\u062e\u0628\u064a\u0631 (Expert)":"expert"},"education":{"\u062b\u0627\u0646\u0648\u064a":"high_school","\u062f\u0628\u0644\u0648\u0645":"diploma","\u0628\u0643\u0627\u0644\u0648\u0631\u064a\u0648\u0633":"bachelor","\u0645\u0627\u062c\u0633\u062a\u064a\u0631":"master","\u062f\u0643\u062a\u0648\u0631\u0627\u0647":"phd","\u0628\u062f\u0648\u0646 \u0645\u0624\u0647\u0644":"none","\u063a\u064a\u0631 \u0645\u062d\u062f\u062f":"none"},"employment_type":{"\u062f\u0648\u0627\u0645 \u0643\u0627\u0645\u0644":"full_time","\u062f\u0648\u0627\u0645 \u062c\u0632\u0626\u064a":"part_time","\u0639\u0642\u062f":"contract","\u0645\u0624\u0642\u062a":"temporary","\u062a\u062f\u0631\u064a\u0628":"internship","\u0639\u0645\u0644 \u062d\u0631 / \u0641\u0631\u064a\u0644\u0627\u0646\u0633":"freelance","\u0645\u0648\u0633\u0645\u064a":"seasonal","\u062a\u0637\u0648\u0639":"volunteer","\u0639\u0642\u062f \u0645\u062d\u062f\u062f \u0627\u0644\u0645\u062f\u0629":"contract","\u062a\u062f\u0631\u064a\u0628 / Internship":"internship","\u0641\u0631\u064a\u0644\u0627\u0646\u0633 / \u0639\u0645\u0644 \u062d\u0631":"freelance"},"workplace_type":{"\u0641\u064a \u0645\u0642\u0631 \u0627\u0644\u0639\u0645\u0644":"on_site","\u0639\u0646 \u0628\u064f\u0639\u062f":"remote","\u0647\u0627\u064a\u0628\u0631\u062f":"hybrid","\u0645\u064a\u062f\u0627\u0646\u064a":"field_based","\u0631\u064a\u0645\u0648\u062a":"remote","\u0645\u0646 \u0627\u0644\u0645\u0646\u0632\u0644":"remote","\u0647\u062c\u064a\u0646":"hybrid","\u062d\u0636\u0648\u0631\u064a":"on_site"},"salary_mode":{"\u0631\u0627\u062a\u0628 \u0645\u0639\u0644\u0646":"disclosed","\u064a\u064f\u062d\u062f\u062f \u0628\u0639\u062f \u0627\u0644\u0645\u0642\u0627\u0628\u0644\u0629":"after_interview","\u062d\u0633\u0628 \u0627\u0644\u0627\u062a\u0641\u0627\u0642":"negotiable","\u0642\u0627\u0628\u0644 \u0644\u0644\u062a\u0641\u0627\u0648\u0636":"negotiable"},"salary_period":{"\u0634\u0647\u0631\u064a":"monthly","\u0633\u0646\u0648\u064a":"annual","\u0623\u0633\u0628\u0648\u0639\u064a":"weekly","\u064a\u0648\u0645\u064a":"daily","\u0628\u0627\u0644\u0633\u0627\u0639\u0629":"hourly"},"salary_currency":{"\u0631\u064a\u0627\u0644 \u0633\u0639\u0648\u062f\u064a":"SAR","\u062f\u0631\u0647\u0645 \u0625\u0645\u0627\u0631\u0627\u062a\u064a":"AED","\u062f\u064a\u0646\u0627\u0631 \u0643\u0648\u064a\u062a\u064a":"KWD","\u0631\u064a\u0627\u0644 \u0642\u0637\u0631\u064a":"QAR","\u062f\u064a\u0646\u0627\u0631 \u0628\u062d\u0631\u064a\u0646\u064a":"BHD","\u0631\u064a\u0627\u0644 \u0639\u0645\u0627\u0646\u064a":"OMR","\u062c\u0646\u064a\u0647 \u0645\u0635\u0631\u064a":"EGP","\u062f\u0648\u0644\u0627\u0631 \u0623\u0645\u0631\u064a\u0643\u064a":"USD","\u0631.\u0633":"SAR","\u062f.\u0625":"AED","\u062f.\u0643":"KWD","\u0631.\u0642":"QAR","\u062f.\u0628":"BHD","\u0631.\u0639":"OMR"},"salary_includes":{"\u0634\u0627\u0645\u0644 \u0627\u0644\u0628\u062f\u0644\u0627\u062a":"includes_allowances","\u0631\u0627\u062a\u0628 \u0623\u0633\u0627\u0633\u064a \u0641\u0642\u0637":"basic_only","\u0631\u0627\u062a\u0628 + \u0639\u0645\u0648\u0644\u0629":"plus_commission","\u0639\u0645\u0648\u0644\u0629 \u0641\u0642\u0637":"commission_only","\u0634\u0627\u0645\u0644 \u0627\u0644\u0633\u0643\u0646":"includes_housing","\u0634\u0627\u0645\u0644 \u0627\u0644\u0645\u0648\u0627\u0635\u0644\u0627\u062a":"includes_transport"},"skills":{"\u062a\u0648\u0627\u0635\u0644":"communication","\u0639\u0645\u0644 \u062c\u0645\u0627\u0639\u064a":"teamwork","\u0642\u064a\u0627\u062f\u0629":"driving","\u062a\u0641\u0627\u0648\u0636":"negotiation","\u0645\u0628\u064a\u0639\u0627\u062a":"sales","\u062e\u062f\u0645\u0629 \u0639\u0645\u0644\u0627\u0621":"customer_service","\u0625\u0643\u0633\u0644":"excel","\u0648\u0648\u0631\u062f":"word_processing","\u0628\u0648\u0631\u0628\u0648\u064a\u0646\u062a":"powerpoint","\u062d\u0627\u0633\u0628 \u0622\u0644\u064a":"computer_skills","\u0643\u062a\u0627\u0628\u0629 \u0633\u0631\u064a\u0639\u0629":"typing","\u0625\u062f\u062e\u0627\u0644 \u0628\u064a\u0627\u0646\u0627\u062a":"data_entry","\u0645\u062d\u0627\u0633\u0628\u0629":"accounting","\u0645\u0633\u0643 \u062f\u0641\u0627\u062a\u0631":"bookkeeping","\u062a\u062d\u0644\u064a\u0644 \u0645\u0627\u0644\u064a":"financial_analysis","\u062a\u0633\u0648\u064a\u0642":"marketing","\u0633\u0648\u0634\u064a\u0627\u0644 \u0645\u064a\u062f\u064a\u0627":"social_media","\u062a\u062d\u0633\u064a\u0646 \u0645\u062d\u0631\u0643\u0627\u062a \u0627\u0644\u0628\u062d\u062b SEO":"seo","\u062a\u0633\u0648\u064a\u0642 \u0631\u0642\u0645\u064a":"digital_marketing","\u0643\u062a\u0627\u0628\u0629 \u0645\u062d\u062a\u0648\u0649":"content_writing","\u062a\u0635\u0645\u064a\u0645 \u062c\u0631\u0627\u0641\u064a\u0643":"graphic_design","\u0645\u0648\u0646\u062a\u0627\u062c \u0641\u064a\u062f\u064a\u0648":"video_editing","\u062a\u0635\u0648\u064a\u0631":"photography","\u0628\u0631\u0645\u062c\u0629":"programming","\u062a\u0637\u0648\u064a\u0631 \u0648\u064a\u0628":"web_development","\u062a\u0637\u0648\u064a\u0631 \u062a\u0637\u0628\u064a\u0642\u0627\u062a":"mobile_development","\u0634\u0628\u0643\u0627\u062a":"networking","\u062f\u0639\u0645 \u0641\u0646\u064a":"it_support","\u062a\u062f\u0631\u064a\u0633":"teaching","\u062a\u0645\u0631\u064a\u0636":"nursing","\u0635\u064a\u062f\u0644\u0629":"pharmacy_skill","\u062a\u0631\u0645\u064a\u0632 \u0637\u0628\u064a":"medical_coding","\u0637\u0628\u062e":"cooking","\u0628\u0627\u0631\u064a\u0633\u062a\u0627":"barista","\u0643\u0627\u0634\u064a\u0631":"cashier","\u062a\u0648\u0635\u064a\u0644":"delivery_skill","\u062a\u0634\u063a\u064a\u0644 \u0631\u0627\u0641\u0639\u0629 \u0634\u0648\u0643\u064a\u0629":"forklift_operation","\u0625\u062f\u0627\u0631\u0629 \u0645\u062e\u0627\u0632\u0646":"warehouse_management","\u062c\u0631\u062f \u0648\u0645\u062e\u0632\u0648\u0646":"inventory","\u0635\u064a\u0627\u0646\u0629 \u0643\u0647\u0631\u0628\u0627\u0621":"electrical_maintenance","\u0633\u0628\u0627\u0643\u0629":"plumbing_skill","\u0646\u062c\u0627\u0631\u0629":"carpentry_skill","\u0644\u062d\u0627\u0645":"welding","\u062f\u0647\u0627\u0646\u0627\u062a":"painting_skill","\u0635\u064a\u0627\u0646\u0629 \u062a\u0643\u064a\u064a\u0641":"ac_maintenance","\u0645\u064a\u0643\u0627\u0646\u064a\u0643\u0627 \u0633\u064a\u0627\u0631\u0627\u062a":"auto_mechanics","\u062e\u064a\u0627\u0637\u0629":"tailoring_skill","\u062d\u0644\u0627\u0642\u0629 \u0648\u062a\u0635\u0641\u064a\u0641 \u0634\u0639\u0631":"hairdressing","\u0645\u0643\u064a\u0627\u062c":"makeup","\u062a\u0646\u0638\u064a\u0641":"cleaning_skill","\u0631\u0639\u0627\u064a\u0629 \u0623\u0637\u0641\u0627\u0644":"childcare","\u0631\u0639\u0627\u064a\u0629 \u0645\u0633\u0646\u064a\u0646":"elderly_care","\u0635\u064a\u0627\u063a\u0629 \u0642\u0627\u0646\u0648\u0646\u064a\u0629":"legal_drafting","\u0645\u0628\u064a\u0639\u0627\u062a \u0639\u0642\u0627\u0631\u064a\u0629":"realestate_sales","\u0625\u062f\u0627\u0631\u0629 \u0645\u0634\u0627\u0631\u064a\u0639":"project_management","\u0645\u0631\u0627\u0642\u0628\u0629 \u062c\u0648\u062f\u0629":"quality_control","\u062a\u0634\u063a\u064a\u0644 \u0645\u0627\u0643\u064a\u0646\u0627\u062a":"machine_operation","\u062a\u0631\u062c\u0645\u0629 \u0645\u062d\u062a\u0648\u0649":"translation","\u0632\u0631\u0627\u0639\u0629":"agriculture"},"languages":{"\u0639\u0631\u0628\u064a":"arabic","\u0625\u0646\u062c\u0644\u064a\u0632\u064a":"english","\u0623\u0631\u062f\u0648":"urdu","\u0647\u0646\u062f\u064a":"hindi","\u0628\u0646\u063a\u0627\u0644\u064a":"bengali","\u0641\u0631\u0646\u0633\u064a":"french","\u0622\u062e\u0631":"other"},"english_level":{"\u0623\u0633\u0627\u0633\u064a":"basic","\u0645\u062a\u0648\u0633\u0637":"intermediate","\u0628\u0637\u0644\u0627\u0642\u0629":"fluent","\u0644\u063a\u0629 \u0623\u0645":"native"},"licenses":{"\u0631\u062e\u0635\u0629 \u0642\u064a\u0627\u062f\u0629":"driving_license","\u0631\u062e\u0635\u0629 \u0646\u0642\u0644 \u062b\u0642\u064a\u0644":"heavy_vehicle_license","\u0631\u062e\u0635\u0629 \u062f\u0631\u0627\u062c\u0629 \u0646\u0627\u0631\u064a\u0629":"motorcycle_license","\u062a\u0631\u062e\u064a\u0635 \u0645\u0645\u0627\u0631\u0633 \u0635\u062d\u064a":"health_practitioner_license","\u062a\u0631\u062e\u064a\u0635 \u0645\u062d\u0627\u0645\u0627\u0629":"lawyer_license","\u0631\u062e\u0635\u0629 / \u0625\u062c\u0627\u0632\u0629 \u062a\u062f\u0631\u064a\u0633":"teacher_license","\u0631\u062e\u0635\u0629 \u0631\u0627\u0641\u0639\u0629 \u0634\u0648\u0643\u064a\u0629":"forklift_license","\u0634\u0647\u0627\u062f\u0629 \u0644\u062d\u0627\u0645":"welding_certificate","\u0634\u0647\u0627\u062f\u0629 \u0633\u0644\u0627\u0645\u0629 \u063a\u0630\u0627\u0621":"food_safety_certificate","\u062a\u0631\u062e\u064a\u0635 \u0623\u0645\u0646\u064a":"security_license"},"employer_type":{"\u0634\u0631\u0643\u0629":"company","\u0645\u0643\u062a\u0628 \u062a\u0648\u0638\u064a\u0641":"recruitment_agency","\u0641\u0631\u062f":"individual","\u062c\u0647\u0629 \u062d\u0643\u0648\u0645\u064a\u0629":"government","\u0634\u0631\u0643\u0629 \u0646\u0627\u0634\u0626\u0629":"startup"},"company_size":{"\u0641\u0631\u062f":"individual","\u0641\u0631\u062f/\u0645\u0633\u062a\u0642\u0644":"individual"},"benefits":{"\u0633\u0643\u0646":"housing","\u062a\u0623\u0645\u064a\u0646":"insurance","\u062a\u0623\u0645\u064a\u0646\u0627\u062a \u0627\u062c\u062a\u0645\u0627\u0639\u064a\u0629":"social_insurance","\u0645\u0648\u0627\u0635\u0644\u0627\u062a":"transport","\u0648\u062c\u0628\u0627\u062a":"meals","\u062a\u0630\u0627\u0643\u0631 \u0633\u0641\u0631":"tickets","\u0639\u0645\u0648\u0644\u0629":"commission","\u0645\u0643\u0627\u0641\u0622\u062a":"bonuses","\u062a\u062f\u0631\u064a\u0628 \u0648\u062a\u0637\u0648\u064a\u0631":"training","\u0628\u062f\u0644 \u0639\u0645\u0644 \u0625\u0636\u0627\u0641\u064a":"overtime"},"urgent_hiring":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"cv_required":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"gender_preference":{"\u0644\u0627 \u064a\u0647\u0645":"any","\u0630\u0643\u0631":"male","\u0623\u0646\u062b\u0649":"female"},"notice_period":{"\u0641\u0648\u0631\u064b\u0627":"immediate","\u0623\u0633\u0628\u0648\u0639":"one_week","\u0623\u0633\u0628\u0648\u0639\u0627\u0646":"two_weeks","\u0634\u0647\u0631":"one_month","\u0634\u0647\u0631\u0627\u0646":"two_months","\u062b\u0644\u0627\u062b\u0629 \u0623\u0634\u0647\u0631":"three_months"},"work_schedule":{"\u062f\u0648\u0627\u0645 \u0635\u0628\u0627\u062d\u064a":"morning","\u062f\u0648\u0627\u0645 \u0645\u0633\u0627\u0626\u064a":"evening","\u062f\u0648\u0627\u0645 \u0644\u064a\u0644\u064a":"night_shift","\u062f\u0648\u0627\u0645\u064a\u0646":"two_shifts","\u0645\u0646\u0627\u0648\u0628\u0627\u062a \u0645\u062a\u0646\u0627\u0648\u0628\u0629":"rotating_shifts","\u0646\u0647\u0627\u064a\u0629 \u0627\u0644\u0623\u0633\u0628\u0648\u0639":"weekend","\u0645\u0631\u0646 / \u0645\u062a\u063a\u064a\u0631":"flexible"},"transferable_iqama":{"\u0625\u0642\u0627\u0645\u0629 \u0642\u0627\u0628\u0644\u0629 \u0644\u0644\u0646\u0642\u0644":"transferable","\u0625\u0642\u0627\u0645\u0629 \u063a\u064a\u0631 \u0642\u0627\u0628\u0644\u0629 \u0644\u0644\u0646\u0642\u0644":"not_transferable","\u062a\u0623\u0634\u064a\u0631\u0629 / \u0625\u0642\u0627\u0645\u0629 \u062c\u062f\u064a\u062f\u0629":"new_visa","\u0644\u0627 \u062a\u062a\u0637\u0644\u0628":"not_required","\u0646\u0642\u0644 \u0643\u0641\u0627\u0644\u0629":"transferable","\u062a\u0623\u0634\u064a\u0631\u0629 \u0645\u062a\u0648\u0641\u0631\u0629":"new_visa","\u063a\u064a\u0631 \u0645\u062d\u062f\u062f":"not_required"},"saudization":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"pricing_type":{"\u0628\u0627\u0644\u0633\u0627\u0639\u0629":"hourly","\u0628\u0627\u0644\u0632\u064a\u0627\u0631\u0629":"per_visit","\u0628\u0627\u0644\u0642\u0637\u0639\u0629 / \u0627\u0644\u0645\u0647\u0645\u0629":"per_task","\u0628\u0627\u0644\u0645\u062a\u0631 \u0627\u0644\u0645\u0631\u0628\u0639":"per_m2","\u0627\u0634\u062a\u0631\u0627\u0643":"subscription","\u062d\u0633\u0628 \u0627\u0644\u0627\u062a\u0641\u0627\u0642":"negotiable","\u0628\u0627\u0644\u0642\u0637\u0639\u0629/\u0627\u0644\u0645\u0647\u0645\u0629":"per_task","\u0645\u062a\u0631 \u0645\u0631\u0628\u0639":"per_m2","\u0627\u0634\u062a\u0631\u0627\u0643 \u0634\u0647\u0631\u064a":"subscription"},"certified":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"available_24_7":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"frequency":{"\u0645\u0631\u0629 \u0648\u0627\u062d\u062f\u0629":"once","\u0623\u0633\u0628\u0648\u0639\u064a":"weekly","\u0643\u0644 \u0623\u0633\u0628\u0648\u0639\u064a\u0646":"biweekly","\u0634\u0647\u0631\u064a":"monthly","\u062d\u0633\u0628 \u0627\u0644\u0637\u0644\u0628":"on_demand","\u0627\u0634\u062a\u0631\u0627\u0643":"subscription","\u0627\u0634\u062a\u0631\u0627\u0643 \u062f\u0627\u0626\u0645":"subscription"},"schedule_type":{"\u0627\u0644\u0622\u0646":"now","\u062a\u062d\u062f\u064a\u062f \u0648\u0642\u062a \u0644\u0627\u062d\u0642":"scheduled"},"vehicle_type":{"\u062f\u0628\u0627\u0628 \u0635\u063a\u064a\u0631":"small_bike","\u0633\u064a\u0627\u0631\u0629 \u0633\u064a\u062f\u0627\u0646":"sedan_car","\u0633\u064a\u0627\u0631\u0629 SUV":"suv_car","\u0628\u064a\u0643 \u0623\u0628":"pickup","\u0648\u0646\u064a\u062a / \u0644\u0648\u0631\u064a":"lorry","\u0634\u0627\u062d\u0646\u0629 \u0643\u0628\u064a\u0631\u0629":"big_truck","\u0634\u0627\u062d\u0646\u0629 \u0645\u0628\u0631\u062f\u0629":"refrigerated_truck"},"load_type":{"\u062e\u0641\u064a\u0641 (\u0623\u0642\u0644 \u0645\u0646 50 \u0643\u062c\u0645)":"light_load","\u0645\u062a\u0648\u0633\u0637 (50-200 \u0643\u062c\u0645)":"medium_load","\u062b\u0642\u064a\u0644 (200-1000 \u0643\u062c\u0645)":"heavy_load","\u062b\u0642\u064a\u0644 \u062c\u062f\u0627\u064b (+1000 \u0643\u062c\u0645)":"very_heavy_load"},"delivery_recurrence":{"\u0645\u0631\u0629 \u0648\u0627\u062d\u062f\u0629":"once","\u064a\u0648\u0645\u064a":"daily","\u0623\u0633\u0628\u0648\u0639\u064a":"weekly","\u0634\u0647\u0631\u064a":"monthly","\u0644\u0645\u0631\u0629 \u0648\u0627\u062d\u062f\u0629":"once"},"package_type":{"\u0648\u062b\u0627\u0626\u0642 / \u0645\u0633\u062a\u0646\u062f\u0627\u062a":"documents","\u0637\u0631\u0648\u062f \u0635\u063a\u064a\u0631\u0629":"small_parcels","\u0623\u062b\u0627\u062b":"furniture_pkg","\u0623\u062c\u0647\u0632\u0629 \u0643\u0628\u064a\u0631\u0629":"large_appliances","\u0628\u0636\u0627\u0626\u0639 \u062a\u062c\u0627\u0631\u064a\u0629":"commercial_goods","\u0622\u062e\u0631":"other","\u0623\u062e\u0631\u0649":"other"},"property_size":{"\u0627\u0633\u062a\u0648\u062f\u064a\u0648":"studio"},"service_duration":{"\u0633\u0627\u0639\u0629":"one_hour","\u0633\u0627\u0639\u062a\u0627\u0646":"two_hours","\u0646\u0635\u0641 \u064a\u0648\u0645 (4 \u0633\u0627\u0639\u0627\u062a)":"half_day","\u064a\u0648\u0645 \u0643\u0627\u0645\u0644 (8 \u0633\u0627\u0639\u0627\u062a)":"full_day","\u0623\u0643\u062b\u0631 \u0645\u0646 \u064a\u0648\u0645":"multi_day"},"preferred_time":{"\u062f\u0648\u0627\u0645 \u0635\u0628\u0627\u062d\u064a":"morning","\u062f\u0648\u0627\u0645 \u0645\u0633\u0627\u0626\u064a":"evening","\u0646\u0647\u0627\u064a\u0629 \u0627\u0644\u0623\u0633\u0628\u0648\u0639":"weekend","\u0645\u0631\u0646 / \u0645\u062a\u063a\u064a\u0631":"flexible","\u0635\u0628\u0627\u062d\u0627\u064b (6 - 12)":"morning","\u0638\u0647\u0631\u0627\u064b (12 - 4)":"evening","\u0645\u0633\u0627\u0621\u064b (4 - 9)":"evening","\u0644\u064a\u0644\u0627\u064b (9+)":"evening","\u0645\u0631\u0646":"flexible"},"materials_included":{"\u0645\u0648\u0627\u062f \u0627\u0644\u062a\u0646\u0638\u064a\u0641 \u0645\u0646 \u0627\u0644\u0645\u0632\u0648\u062f":"materials_by_provider","\u0627\u0644\u0639\u0645\u064a\u0644 \u064a\u0648\u0641\u0651\u0631 \u0627\u0644\u0645\u0648\u0627\u062f":"materials_by_client","\u062d\u0633\u0628 \u0627\u0644\u0627\u062a\u0641\u0627\u0642":"negotiable","\u0646\u0639\u0645 \u2014 \u0645\u0648\u0627\u062f \u0627\u0644\u062a\u0646\u0638\u064a\u0641 \u0645\u0646 \u0627\u0644\u0645\u0632\u0648\u062f":"materials_by_provider","\u0644\u0627 \u2014 \u0627\u0644\u0639\u0645\u064a\u0644 \u064a\u0648\u0641\u0651\u0631 \u0627\u0644\u0645\u0648\u0627\u062f":"materials_by_client"},"project_type":{"\u0645\u0648\u0642\u0639 \u0648\u064a\u0628":"website","\u062a\u0637\u0628\u064a\u0642 \u062c\u0648\u0627\u0644":"mobile_app","\u062a\u0635\u0645\u064a\u0645 \u0647\u0648\u064a\u0629 / \u0644\u0648\u0642\u0648":"branding","\u062a\u0635\u0645\u064a\u0645 UI/UX":"ui_ux","\u0645\u0648\u0634\u0646 \u062c\u0631\u0627\u0641\u064a\u0643":"motion_graphics","\u062a\u0633\u0648\u064a\u0642 \u0631\u0642\u0645\u064a":"digital_marketing","\u062f\u0631\u0627\u0633\u0629 \u062c\u062f\u0648\u0649":"feasibility","\u0627\u0633\u062a\u0634\u0627\u0631\u0627\u062a \u0623\u0639\u0645\u0627\u0644":"business_consulting","\u062a\u0631\u062c\u0645\u0629 \u0645\u062d\u062a\u0648\u0649":"translation","\u0643\u062a\u0627\u0628\u0629 \u0645\u062d\u062a\u0648\u0649":"content_writing","\u0622\u062e\u0631":"other"},"delivery_time":{"24 \u0633\u0627\u0639\u0629":"24h","3 \u0623\u064a\u0627\u0645":"3_days","\u0623\u0633\u0628\u0648\u0639":"1_week","\u0623\u0633\u0628\u0648\u0639\u0627\u0646":"2_weeks","\u0634\u0647\u0631":"1_month","\u0623\u0643\u062b\u0631 \u0645\u0646 \u0634\u0647\u0631":"gt_1_month","\u062d\u0633\u0628 \u0627\u0644\u0645\u0634\u0631\u0648\u0639":"per_project"},"revisions":{"\u0645\u0631\u0627\u062c\u0639\u0629 \u0648\u0627\u062d\u062f\u0629":"one_revision","2-3 \u0645\u0631\u0627\u062c\u0639\u0627\u062a":"2_3_revisions","\u062d\u062a\u0649 \u0627\u0644\u0631\u0636\u0627 \u0627\u0644\u062a\u0627\u0645":"until_satisfied","\u063a\u064a\u0631 \u0645\u062d\u062f\u062f":"unspecified"},"budget_range":{"\u0623\u0642\u0644 \u0645\u0646 500":"lt_500","\u0623\u0643\u062b\u0631 \u0645\u0646 10000":"gt_10000","\u062d\u0633\u0628 \u0627\u0644\u0639\u0631\u0636":"per_offer"},"communication_method":{"\u0647\u0627\u062a\u0641":"phone","\u062d\u0636\u0648\u0631\u064a":"in_person"},"subject":{"\u0631\u064a\u0627\u0636\u064a\u0627\u062a":"math","\u0639\u0644\u0648\u0645 / \u0641\u064a\u0632\u064a\u0627\u0621 / \u0643\u064a\u0645\u064a\u0627\u0621":"science","\u0623\u062d\u064a\u0627\u0621":"biology","\u0625\u0646\u062c\u0644\u064a\u0632\u064a":"english","\u0639\u0631\u0628\u064a":"arabic","\u062d\u0627\u0633\u0628 \u0622\u0644\u064a / \u0628\u0631\u0645\u062c\u0629":"computer_programming","\u062a\u0635\u0645\u064a\u0645":"design_subject","\u0645\u0648\u0633\u064a\u0642\u0649":"music","\u062a\u062d\u0641\u064a\u0638 \u0642\u0631\u0622\u0646":"quran","\u062a\u0623\u0633\u064a\u0633 \u0627\u0628\u062a\u062f\u0627\u0626\u064a":"primary_foundation","\u0644\u063a\u0627\u062a \u0623\u062c\u0646\u0628\u064a\u0629":"foreign_languages","\u0622\u062e\u0631":"other","\u062f\u0631\u0627\u0633\u064a":"academic_subject","\u062f\u064a\u0646\u064a":"religious_subject","\u0631\u0648\u0627\u064a\u0627\u062a":"novel_subject","\u0623\u0637\u0641\u0627\u0644":"children_subject","\u062a\u0637\u0648\u064a\u0631 \u0630\u0627\u062a":"self_development","\u0623\u0639\u0645\u0627\u0644":"business_subject","\u0639\u0644\u0648\u0645":"science_subject","\u062a\u0627\u0631\u064a\u062e":"history_subject"},"level":{"\u062a\u0623\u0633\u064a\u0633 / \u0631\u0648\u0636\u0629":"kindergarten","\u0627\u0628\u062a\u062f\u0627\u0626\u064a":"primary","\u0645\u062a\u0648\u0633\u0637":"intermediate","\u062b\u0627\u0646\u0648\u064a":"secondary","\u062c\u0627\u0645\u0639\u064a":"university","\u062a\u062d\u0636\u064a\u0631\u064a / \u0645\u0647\u0627\u0631\u0627\u062a":"prep_skills","\u0643\u0628\u0627\u0631":"adults","\u0645\u0628\u062a\u062f\u0626":"beginner","\u0645\u062a\u0642\u062f\u0645":"advanced"},"session_duration":{"30 \u062f\u0642\u064a\u0642\u0629":"30_min","45 \u062f\u0642\u064a\u0642\u0629":"45_min","\u0633\u0627\u0639\u0629":"one_hour","\u0633\u0627\u0639\u0629 \u0648\u0646\u0635\u0641":"90_min","\u0633\u0627\u0639\u062a\u0627\u0646":"two_hours"},"sessions_count":{"\u062c\u0644\u0633\u0629 \u0648\u0627\u062d\u062f\u0629":"one_session","5 \u062c\u0644\u0633\u0627\u062a":"5_sessions","10 \u062c\u0644\u0633\u0627\u062a":"10_sessions","20 \u062c\u0644\u0633\u0629":"20_sessions","\u0634\u0647\u0631\u064a (\u0627\u0634\u062a\u0631\u0627\u0643)":"monthly_subscription","\u062d\u0633\u0628 \u0627\u0644\u0627\u062a\u0641\u0627\u0642":"negotiable"},"delivery_mode":{"\u0623\u0648\u0646\u0644\u0627\u064a\u0646":"online","\u062d\u0636\u0648\u0631\u064a \u0641\u064a \u0645\u0646\u0632\u0644 \u0627\u0644\u0637\u0627\u0644\u0628":"at_student_home","\u062d\u0636\u0648\u0631\u064a \u0641\u064a \u0645\u0643\u0627\u0646 \u0627\u0644\u0645\u0639\u0644\u0645":"at_teacher_place","\u0647\u062c\u064a\u0646":"hybrid_mode","\u0623\u0648\u0646\u0644\u0627\u064a\u0646 (Zoom / Meet)":"online"},"edu_schedule":{"\u062f\u0648\u0627\u0645 \u0635\u0628\u0627\u062d\u064a":"morning","\u062f\u0648\u0627\u0645 \u0645\u0633\u0627\u0626\u064a":"evening","\u0646\u0647\u0627\u064a\u0629 \u0627\u0644\u0623\u0633\u0628\u0648\u0639":"weekend","\u064a\u0648\u0645\u064a":"daily","\u0645\u0631\u0646 / \u0645\u062a\u063a\u064a\u0631":"flexible","\u0635\u0628\u0627\u062d\u064a":"morning","\u0645\u0633\u0627\u0626\u064a":"evening","\u0645\u0631\u0646":"flexible"},"domestic_worker_nationality":{"\u0641\u0644\u0628\u064a\u0646\u064a\u0629":"filipina","\u0625\u0646\u062f\u0648\u0646\u064a\u0633\u064a\u0629":"indonesian","\u0625\u062b\u064a\u0648\u0628\u064a\u0629":"ethiopian","\u0633\u0631\u064a\u0644\u0627\u0646\u0643\u064a\u0629":"sri_lankan","\u0628\u0646\u063a\u0644\u0627\u062f\u064a\u0634\u064a\u0629":"bangladeshi","\u0643\u064a\u0646\u064a\u0629":"kenyan","\u0623\u0648\u063a\u0646\u062f\u064a\u0629":"ugandan","\u0622\u062e\u0631":"other"},"furniture_type":{"\u0643\u0646\u0628 / \u0645\u062c\u0644\u0633":"sofa_majlis","\u0633\u0631\u064a\u0631":"bed","\u062e\u0632\u0627\u0646\u0629 / \u062f\u0648\u0644\u0627\u0628":"wardrobe_type","\u0637\u0627\u0648\u0644\u0629 \u0637\u0639\u0627\u0645":"dining_table","\u0637\u0627\u0648\u0644\u0629 \u0642\u0647\u0648\u0629":"coffee_table","\u0643\u0631\u0627\u0633\u064a":"chairs_type","\u0645\u0643\u062a\u0628":"desk","\u0631\u0643\u0646":"corner_sofa","\u062a\u062d\u0641\u0629 / \u062f\u064a\u0643\u0648\u0631":"decor_type","\u0633\u062c\u0627\u062f":"carpet_type","\u0633\u062a\u0627\u0626\u0631":"curtains_type","\u063a\u0631\u0641\u0629 \u0646\u0648\u0645 \u0643\u0627\u0645\u0644\u0629":"full_bedroom_set","\u0622\u062e\u0631":"other","\u0643\u0646\u0628":"sofa_majlis","\u062e\u0632\u0627\u0646\u0629":"wardrobe_type","\u0637\u0627\u0648\u0644\u0629":"dining_table","\u062a\u062d\u0641\u0629":"decor_type"},"material":{"\u062e\u0634\u0628 \u0637\u0628\u064a\u0639\u064a":"natural_wood","\u062e\u0634\u0628 MDF":"mdf","\u0645\u0639\u062f\u0646":"metal","\u0642\u0645\u0627\u0634":"fabric","\u062c\u0644\u062f \u0637\u0628\u064a\u0639\u064a":"genuine_leather","\u062c\u0644\u062f \u0635\u0646\u0627\u0639\u064a":"faux_leather","\u0628\u0644\u0627\u0633\u062a\u064a\u0643":"plastic","\u0632\u062c\u0627\u062c":"glass","\u0631\u0648\u0637\u0627\u0646":"rattan","\u0631\u062e\u0627\u0645":"marble","\u0622\u062e\u0631":"other","\u0630\u0647\u0628\u064a":"gold","\u0641\u0636\u064a":"silver","\u0633\u062a\u064a\u0644":"steel","\u062c\u0644\u062f":"genuine_leather","\u062e\u0634\u0628":"natural_wood"},"usage_duration":{"\u062c\u062f\u064a\u062f - \u0644\u0645 \u064a\u0633\u062a\u062e\u062f\u0645":"unused","\u0623\u0642\u0644 \u0645\u0646 6 \u0623\u0634\u0647\u0631":"lt_6m","6 \u0634\u0647\u0648\u0631 - \u0633\u0646\u0629":"6m_1y","1-3 \u0633\u0646\u0648\u0627\u062a":"1_3y","3-5 \u0633\u0646\u0648\u0627\u062a":"3_5y","\u0623\u0643\u062b\u0631 \u0645\u0646 5 \u0633\u0646\u0648\u0627\u062a":"gt_5y"},"delivery_available":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"size":{"\u0635\u063a\u064a\u0631":"small","\u0645\u062a\u0648\u0633\u0637":"medium","\u0643\u0628\u064a\u0631":"large","\u0636\u062e\u0645":"xl","\u0645\u0641\u0631\u062f":"single_bed","\u0645\u0632\u062f\u0648\u062c":"double_bed","\u0643\u064a\u0646\u062c":"king","\u0643\u0648\u064a\u0646":"queen"},"location_room":{"\u0645\u062c\u0644\u0633":"majlis_room","\u0635\u0627\u0644\u0629":"living_room","\u063a\u0631\u0641\u0629 \u0646\u0648\u0645":"bedroom_room","\u063a\u0631\u0641\u0629 \u0623\u0637\u0641\u0627\u0644":"kids_room","\u0645\u0637\u0628\u062e":"kitchen_room","\u0645\u0643\u062a\u0628":"office_room","\u062e\u0627\u0631\u062c\u064a / \u062d\u062f\u064a\u0642\u0629":"outdoor_area","\u0645\u062f\u062e\u0644":"entrance","\u0622\u062e\u0631":"other"},"furniture_set_type_eg":{"\u0627\u0646\u062a\u0631\u064a\u0647":"entree_set","\u0635\u0627\u0644\u0648\u0646":"salon_set","\u0633\u0641\u0631\u0629":"dining_set","\u0646\u0648\u0645":"bedroom_set_eg","\u0623\u0637\u0641\u0627\u0644":"kids_set_eg","\u0645\u0637\u0628\u062e":"kitchen_set_eg"},"breed":{"\u0627\u0644\u0645\u062c\u0627\u0647\u064a\u0645":"majahim","\u0627\u0644\u0648\u0636\u062d":"wadh","\u0627\u0644\u0645\u063a\u0627\u062a\u064a\u0631":"maghatir","\u0627\u0644\u0635\u0641\u0631":"sufr","\u0627\u0644\u0634\u0639\u0644":"shaal","\u0623\u0635\u064a\u0644":"aseel_camel","\u062d\u064a\u0644\u0629":"heela","\u0622\u062e\u0631":"other","\u0646\u0639\u064a\u0645\u064a":"naimi","\u0646\u062c\u062f\u064a":"najdi","\u062d\u0631\u064a":"harri","\u0635\u0648\u0627\u0643\u0646\u064a":"sawakni","\u0639\u0648\u0627\u0633":"awassi","\u0627\u0644\u0633\u0648\u0627\u0643\u0646\u064a":"sawakni_alt","\u0627\u0644\u062d\u0628\u0633\u064a":"habsi","\u0627\u0644\u0628\u0631\u0628\u0631\u064a":"barbari","\u0631\u062d\u0645\u0627\u0646\u064a":"rahmani","\u0623\u0648\u0633\u064a\u0645\u064a":"osimi","\u0628\u0631\u0642\u064a":"barqi","\u0635\u0639\u064a\u062f\u064a":"saeedi_sheep","\u0647\u0648\u0644\u0634\u062a\u0627\u064a\u0646":"holstein","\u062c\u064a\u0631\u0633\u064a":"jersey","\u0628\u0642\u0631 \u0628\u0644\u062f\u064a":"baladi_cattle","\u0628\u0642\u0631 \u0647\u0646\u062f\u064a":"indian_cattle","\u0623\u0646\u063a\u0648\u0633":"angus","\u0628\u0631\u0627\u0648\u0646 \u0633\u0648\u064a\u0633":"brown_swiss","\u0634\u0627\u0631\u0648\u0644\u064a\u0647":"charolais","\u062e\u0644\u064a\u0637":"crossbred_cattle","\u062c\u0627\u0645\u0648\u0633 \u0628\u0644\u062f\u064a":"baladi_buffalo","\u062c\u0627\u0645\u0648\u0633 \u062e\u0644\u064a\u0637":"crossbred_buffalo","\u062c\u0627\u0645\u0648\u0633 \u0625\u064a\u0637\u0627\u0644\u064a":"italian_buffalo","\u0639\u0631\u0628\u064a \u0623\u0635\u064a\u0644":"arabian","\u062e\u064a\u0644 \u0648\u0627\u0647\u0648":"waho","\u0625\u0646\u062c\u0644\u064a\u0632\u064a \u062b\u0648\u0631\u0648\u0628\u0631\u064a\u062f":"thoroughbred","\u0643\u0648\u0627\u0631\u062a\u0631":"quarter_horse","\u0622\u0631\u0627\u0628\u064a":"arabi_horse","\u0645\u0647\u062c\u0646":"crossbred_horse","\u062f\u062c\u0627\u062c \u0628\u0644\u062f\u064a":"baladi_chicken","\u062f\u062c\u0627\u062c \u0644\u0627\u062d\u0645":"broiler_chicken","\u062f\u062c\u0627\u062c \u0628\u064a\u0627\u0636":"layer_chicken","\u062d\u0645\u0627\u0645 \u0632\u0627\u062c\u0644":"racing_pigeon","\u062d\u0645\u0627\u0645 \u0632\u064a\u0646\u0629":"ornamental_pigeon","\u0628\u0637":"duck","\u0625\u0648\u0632":"goose","\u062f\u064a\u0643 \u0631\u0648\u0645\u064a":"turkey","\u0643\u0646\u0627\u0631\u064a":"canary","\u0628\u0628\u063a\u0627\u0621":"parrot","\u0635\u0642\u0631":"falcon_generic","\u062d\u0633\u0648\u0646":"goldfinch","\u0641\u064a\u0648\u0645\u064a":"fayoumi","\u062d\u0631":"hurr","\u0634\u0627\u0647\u064a\u0646":"shaheen","\u062c\u064a\u0631":"gyr","\u0648\u0643\u0631\u064a":"wakri","\u0634\u064a\u0631\u0627\u0632\u064a":"persian_cat","\u0628\u0631\u064a\u062a\u0634 \u0634\u0648\u0631\u062a \u0647\u064a\u0631":"british_shorthair","\u0633\u0643\u0648\u062a\u0634 \u0641\u0648\u0644\u062f":"scottish_fold","\u0633\u064a\u0627\u0645\u064a":"siamese_cat","\u0645\u0627\u064a\u0646 \u0643\u0648\u0646":"maine_coon","\u0628\u0644\u062f\u064a":"baladi_dog","\u062c\u064a\u0631\u0645\u0646 \u0634\u064a\u0628\u0631\u062f":"german_shepherd","\u062c\u0648\u0644\u062f\u0646 \u0631\u064a\u062a\u0631\u064a\u0641\u0631":"golden_retriever","\u0644\u0627\u0628\u0631\u0627\u062f\u0648\u0631":"labrador","\u0647\u0627\u0633\u0643\u064a":"husky","\u0628\u0648\u0645\u064a\u0631\u0627\u0646\u064a\u0627\u0646":"pomeranian","\u0623\u0631\u0627\u0646\u0628":"rabbit_breed","\u0647\u0627\u0645\u0633\u062a\u0631":"hamster","\u0632\u0648\u0627\u062d\u0641":"reptiles","\u0623\u0633\u0645\u0627\u0643 \u0632\u064a\u0646\u0629":"ornamental_fish_small","\u062e\u0646\u0632\u064a\u0631 \u063a\u064a\u0646\u064a\u0627":"guinea_pig","\u0642\u0637\u0637":"other","\u0643\u0644\u0627\u0628":"other"},"gender":{"\u0630\u0643\u0631":"male","\u0623\u0646\u062b\u0649":"female","\u0632\u0648\u062c":"pair","\u063a\u064a\u0631 \u0645\u062d\u062f\u062f":"unspecified","\u0631\u062c\u0627\u0644\u064a":"men","\u0646\u0633\u0627\u0626\u064a":"women","\u0623\u0637\u0641\u0627\u0644":"kids_gender","\u0644\u0644\u062c\u0646\u0633\u064a\u0646":"unisex","\u0648\u0644\u062f":"boy","\u0628\u0646\u062a":"girl","\u0645\u062d\u0627\u064a\u062f":"unisex"},"health_status":{"\u0633\u0644\u064a\u0645":"healthy","\u062a\u062d\u062a \u0627\u0644\u0639\u0644\u0627\u062c":"under_treatment","\u0643\u0627\u0645\u0644 \u0627\u0644\u062a\u0637\u0639\u064a\u0645\u0627\u062a":"vaccinated_full","\u062c\u0632\u0626\u064a \u0627\u0644\u062a\u0637\u0639\u064a\u0645":"vaccinated_partial","\u063a\u064a\u0631 \u0645\u0644\u0642\u062d":"not_vaccinated","\u062d\u0627\u0645\u0644 / \u0639\u0634\u0627\u0631":"pregnant","\u0633\u0644\u064a\u0645 \u062a\u0645\u0627\u0645\u0627\u064b":"healthy","\u0645\u0639\u0627\u0641\u0649 \u0645\u0646 \u0627\u0644\u0623\u0645\u0631\u0627\u0636":"healthy","\u0628\u062d\u0627\u062c\u0629 \u0644\u0641\u062d\u0635":"under_treatment"},"purpose":{"\u0644\u0644\u0628\u064a\u0639":"sale","\u0644\u0644\u062a\u0631\u0628\u064a\u0629":"breeding","\u0644\u0644\u0630\u0628\u062d":"slaughter","\u0644\u0644\u062d\u0644\u064a\u0628 / \u0627\u0644\u0625\u0646\u062a\u0627\u062c":"milk_production","\u0644\u0644\u0632\u064a\u0646\u0629 / \u0627\u0644\u0623\u0644\u064a\u0641":"pet","\u0633\u0628\u0627\u0642":"racing","\u0639\u0631\u0636 / \u062c\u0645\u0627\u0644":"show","\u062a\u0628\u0646\u064a":"adoption","\u0644\u0644\u0645\u0632\u0627\u062f":"sale"},"cage_type":{"\u0642\u0641\u0635 \u0645\u0641\u0631\u062f":"single_cage","\u0642\u0641\u0635 \u062c\u0645\u0627\u0639\u064a":"group_cage","\u0642\u0641\u0635 \u062a\u0631\u0628\u064a\u0629":"breeding_cage","\u062d\u0638\u064a\u0631\u0629 \u0645\u0641\u062a\u0648\u062d\u0629":"open_barn","\u062d\u0638\u064a\u0631\u0629 \u0645\u063a\u0644\u0642\u0629":"closed_barn","\u062d\u0638\u064a\u0631\u0629 \u0623\u0631\u0636\u064a\u0629":"ground_barn","\u062d\u0638\u064a\u0631\u0629 \u0628\u0637\u0627\u0631\u064a\u0627\u062a":"battery_cage"},"training_level":{"\u063a\u064a\u0631 \u0645\u062f\u0631\u0628":"untrained","\u0645\u0628\u062a\u062f\u0626":"beginner","\u0645\u062a\u0648\u0633\u0637":"intermediate","\u0645\u062a\u0642\u062f\u0645":"advanced","\u0628\u0637\u0644 \u0633\u0628\u0627\u0642\u0627\u062a":"champion"},"horse_usage":{"\u0633\u0628\u0627\u0642":"racing","\u0644\u0644\u062a\u0631\u0628\u064a\u0629":"breeding","\u0631\u0643\u0648\u0628 / \u0631\u064a\u0627\u0636\u0629":"riding","\u0639\u0631\u0636 / \u062c\u0645\u0627\u0644":"show","\u062a\u062c\u0627\u0631\u0629":"trade","\u062a\u0631\u0628\u064a\u0629":"breeding"},"vaccinated":{"\u0646\u0639\u0645":true,"\u0644\u0627":false,"\u0646\u0639\u0645 \u2014 \u0643\u0627\u0645\u0644 \u0627\u0644\u062a\u0637\u0639\u064a\u0645\u0627\u062a":true,"\u0646\u0639\u0645 \u2014 \u062c\u0632\u0626\u064a":true,"\u063a\u064a\u0631 \u0645\u0639\u0631\u0648\u0641":"unknown"},"trained":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"pedigree":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"livestock_age_class":{"\u062d\u0648\u0627\u0631":"huwar","\u0645\u0641\u0631\u0648\u062f":"mafroud","\u062d\u0642\u064a":"hiqqi","\u0644\u0642\u064a":"laqqi","\u062c\u0630\u0639":"jadha","\u062b\u0646\u064a":"thani","\u0631\u0628\u0627\u0639":"ruba","\u0633\u062f\u064a\u0633":"sadis","\u062c\u0627\u0645\u0639":"jamea"},"livestock_state":{"\u062f\u0641\u064a\u0639":"dafee","\u0645\u0636\u0627\u0631\u064a\u0639":"madaree","\u0631\u063a\u0648\u062b":"raghouth","\u0645\u062a\u0627\u0628\u064a\u0639":"mutabee","\u0645\u0637\u0627\u0641\u064a\u0644":"matafeel","\u0639\u0634\u0627\u0631":"pregnant_ashar","\u0648\u0627\u0644\u062f\u0629":"delivered"},"falcon_passport":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"horse_lineage":{"\u0648\u0627\u0647\u0648":"waho","\u0634\u0639\u0628\u064a":"shaabi","\u0625\u0646\u062c\u0644\u064a\u0632\u064a":"english_lineage","\u0639\u0631\u0628\u064a \u0623\u0635\u064a\u0644":"arabian_lineage","\u0645\u0647\u062c\u0646":"crossbred_lineage"},"authenticity":{"\u0623\u0635\u0644\u064a \u0645\u0639 \u0627\u0644\u0639\u0644\u0628\u0629":"original_with_box","\u0623\u0635\u0644\u064a":"original","\u062a\u0642\u0644\u064a\u062f":"replica"},"gold_karat":{"24K":"24k","22K":"22k","21K":"21k","18K":"18k","14K":"14k","9K":"9k"},"abaya_style":{"\u0639\u0628\u0627\u064a\u0629":"abaya","\u062c\u0644\u0627\u0628\u064a\u0629":"jalabiya","\u0641\u0631\u0627\u0634\u0629":"farasha"},"item_type":{"\u0645\u0644\u0627\u0628\u0633":"kids_clothing_type","\u0623\u0644\u0639\u0627\u0628":"kids_toys_type","\u0623\u062b\u0627\u062b (\u0645\u0647\u062f/\u0633\u0631\u064a\u0631)":"kids_furniture_type","\u0639\u0631\u0628\u0629 \u0623\u0637\u0641\u0627\u0644":"stroller_type","\u0643\u0631\u0633\u064a \u0633\u064a\u0627\u0631\u0629":"car_seat_type","\u062d\u0641\u0627\u0636\u0627\u062a \u0648\u0645\u0633\u062a\u0644\u0632\u0645\u0627\u062a":"diapers_supplies","\u0643\u062a\u0628 \u0623\u0637\u0641\u0627\u0644":"kids_books_type","\u0623\u062f\u0648\u0627\u062a \u062a\u063a\u0630\u064a\u0629 \u0648\u0631\u0636\u0627\u0639\u0629":"baby_feeding","\u0645\u0634\u0627\u064a\u0627\u062a":"baby_walker","\u0643\u0631\u0627\u0633\u064a \u0637\u0639\u0627\u0645 \u0623\u0637\u0641\u0627\u0644":"high_chair","\u0622\u062e\u0631":"other","\u0639\u0637\u0631":"perfumes","\u0645\u0643\u064a\u0627\u062c":"cosmetics","\u0643\u0631\u064a\u0645/\u0633\u064a\u0631\u0648\u0645":"skincare","\u0623\u062f\u0648\u0627\u062a \u0634\u0639\u0631":"haircare","\u0645\u0643\u0645\u0651\u0644 \u063a\u0630\u0627\u0626\u064a":"health_supplements","\u0623\u062c\u0647\u0632\u0629 \u0645\u0646\u0632\u0644\u064a\u0629 \u0635\u062d\u064a\u0629":"medical_equipment"},"age_range":{"0-6 \u0634\u0647\u0648\u0631":"0_6m","6-12 \u0634\u0647\u0631":"6_12m","1-2 \u0633\u0646\u0629":"1_2y","3-5 \u0633\u0646\u0648\u0627\u062a":"3_5y_age","6-9 \u0633\u0646\u0648\u0627\u062a":"6_9y","10+ \u0633\u0646\u0648\u0627\u062a":"10_plus","\u062d\u062f\u064a\u062b \u0627\u0644\u0648\u0644\u0627\u062f\u0629":"0_6m","0-1 \u0633\u0646\u0629":"6_12m","1-3 \u0633\u0646\u0648\u0627\u062a":"1_2y","5-10 \u0633\u0646\u0648\u0627\u062a":"6_9y","10+":"10_plus"},"platform":{"PS5":"ps5","PS4":"ps4","Xbox Series X/S":"xbox_series","Xbox One":"xbox_one","Nintendo Switch":"switch","PC":"pc","\u062c\u0648\u0627\u0644":"mobile_platform","\u0643\u0644\u0627\u0633\u064a\u0643\u064a / \u0631\u064a\u062a\u0631\u0648":"retro","\u0622\u062e\u0631":"other","Mobile":"mobile_platform"},"region":{"\u0639\u0631\u0628\u064a":"arabic","\u0625\u0646\u062c\u0644\u064a\u0632\u064a":"english","\u0622\u0633\u064a\u0648\u064a":"asian","\u0623\u0648\u0631\u0648\u0628\u064a":"european","\u0623\u0645\u0631\u064a\u0643\u064a":"american"},"account_included":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"sport_type":{"\u062f\u0631\u0627\u062c\u0629 \u0647\u0648\u0627\u0626\u064a\u0629":"bicycle_type","\u062f\u0631\u0627\u062c\u0629 \u0643\u0647\u0631\u0628\u0627\u0626\u064a\u0629":"ebike_type","\u0623\u062c\u0647\u0632\u0629 \u0644\u064a\u0627\u0642\u0629":"fitness_type","\u0645\u0644\u0627\u0628\u0633 \u0631\u064a\u0627\u0636\u064a\u0629":"sports_clothing_type","\u0623\u062d\u0630\u064a\u0629 \u0631\u064a\u0627\u0636\u064a\u0629":"sports_shoes_type","\u0623\u062f\u0648\u0627\u062a \u062a\u062e\u064a\u064a\u0645":"camping_gear_type","\u0643\u0631\u0627\u062a \u0648\u0645\u0636\u0627\u0631\u0628":"balls_rackets_type","\u0622\u062e\u0631":"other"},"item_kind":{"\u0646\u0628\u0627\u062a":"plant","\u0628\u0630\u0648\u0631 \u0648\u0623\u0634\u062a\u0627\u0644":"seeds","\u062a\u0631\u0628\u0629 \u0648\u0623\u0633\u0645\u062f\u0629":"soil_fertilizer","\u0623\u062f\u0648\u0627\u062a \u062d\u062f\u0627\u0626\u0642":"garden_tools_kind","\u0646\u0638\u0627\u0645 \u0631\u064a":"irrigation_kind","\u0623\u062b\u0627\u062b \u062e\u0627\u0631\u062c\u064a":"outdoor_furniture_kind"},"language":{"\u0639\u0631\u0628\u064a":"arabic","\u0625\u0646\u062c\u0644\u064a\u0632\u064a":"english","\u0623\u0631\u062f\u0648":"urdu","\u0647\u0646\u062f\u064a":"hindi","\u0628\u0646\u063a\u0627\u0644\u064a":"bengali","\u0641\u0631\u0646\u0633\u064a":"french","\u0622\u062e\u0631":"other","\u0623\u062e\u0631\u0649":"other"},"course_format":{"\u0645\u0633\u062c\u0644":"recorded","\u0645\u0628\u0627\u0634\u0631":"live","\u062d\u0636\u0648\u0631\u064a":"in_person"},"certificate":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"school_curriculum":{"\u0639\u0627\u0645":"general_curriculum","\u0623\u0632\u0647\u0631\u064a":"azhari","\u0644\u063a\u0627\u062a":"languages_curriculum","\u0625\u0646\u062a\u0631\u0646\u0627\u0634\u0648\u0646\u0627\u0644":"international_curriculum"},"exam_system":{"\u0642\u062f\u0631\u0627\u062a":"qudurat","\u062a\u062d\u0635\u064a\u0644\u064a":"tahsili","\u0633\u062a\u064a\u0628":"step_exam"},"food_type":{"\u0623\u0643\u0644\u0627\u062a \u0645\u0646\u0632\u0644\u064a\u0629":"homemade_food","\u062d\u0644\u0648\u064a\u0627\u062a":"sweets_food","\u0639\u0633\u0644":"honey","\u062a\u0645\u0648\u0631":"dates","\u0642\u0647\u0648\u0629":"coffee","\u0634\u0627\u064a":"tea","\u0628\u0642\u0627\u0644\u0629":"groceries_food","\u0636\u064a\u0627\u0641\u0629 \u0648\u0645\u0646\u0627\u0633\u0628\u0627\u062a":"catering_food","\u0623\u0643\u0644\u0627\u062a \u0634\u0639\u0628\u064a\u0629":"homemade_food","\u0645\u062e\u0644\u0644\u0627\u062a":"groceries_food","\u062e\u0636\u0627\u0631/\u0641\u0648\u0627\u0643\u0647":"groceries_food","\u062e\u0628\u0632 \u0648\u0645\u062e\u0628\u0648\u0632\u0627\u062a":"homemade_food","\u0622\u062e\u0631":"other"},"dates_variety":{"\u0633\u0643\u0631\u064a":"sukkari","\u0639\u062c\u0648\u0629":"ajwa","\u062e\u0644\u0627\u0635":"khalas_dates","\u0635\u0642\u0639\u064a":"saqai","\u0639\u0646\u0628\u0631\u0629":"anbara","\u0632\u063a\u0644\u0648\u0644":"zaghloul","\u0633\u0645\u0627\u0646\u064a":"samani_dates","\u062d\u064a\u0627\u0646\u064a":"hayani"},"honey_type":{"\u0633\u062f\u0631":"sidr_honey","\u0637\u0644\u062d":"talh_honey","\u0628\u0631\u0633\u064a\u0645":"clover_honey","\u0645\u0648\u0627\u0644\u062d":"citrus_honey"},"biz_kind":{"\u0645\u062d\u0644 \u0642\u0627\u0626\u0645":"shop_biz","\u0634\u0631\u0643\u0629":"company_biz","\u0623\u0635\u0648\u0644/\u0645\u0639\u062f\u0627\u062a \u0634\u0631\u0643\u0629":"assets_biz","\u0634\u0631\u0627\u0643\u0629":"partnership","\u0627\u0645\u062a\u064a\u0627\u0632 \u062a\u062c\u0627\u0631\u064a":"franchise","\u062a\u0631\u062e\u064a\u0635 \u062a\u062c\u0627\u0631\u064a":"license_biz","\u0645\u062d\u0644 \u0642\u0627\u0626\u0645 \u0644\u0644\u0628\u064a\u0639":"shop_biz","\u062a\u0646\u0627\u0632\u0644/\u062e\u0644\u0648 \u0631\u062c\u0644":"shop_biz","\u0627\u0633\u062a\u062b\u0645\u0627\u0631":"partnership"},"equipment_type":{"\u062d\u0641\u0627\u0631\u0627\u062a":"excavators","\u0634\u064a\u0648\u0644\u0627\u062a":"loaders","\u0631\u0627\u0641\u0639\u0627\u062a":"cranes","\u0645\u0639\u062f\u0627\u062a \u0628\u0646\u0627\u0621":"construction_machinery","\u0645\u0648\u0644\u062f\u0627\u062a":"generators_type","\u0634\u0627\u062d\u0646\u0627\u062a":"trucks_type","\u062e\u0644\u0627\u0637\u0627\u062a \u062e\u0631\u0633\u0627\u0646\u0629":"concrete_mixers","\u0636\u0648\u0627\u063a\u0637 \u0647\u0648\u0627\u0621":"air_compressors","\u0636\u062e \u0645\u064a\u0627\u0647":"water_pumps","\u0622\u0644\u064a\u0627\u062a \u062a\u0634\u0637\u064a\u0628":"finishing_machinery","\u0622\u062e\u0631":"other","\u0644\u0648\u062f\u0631":"loaders","\u062d\u0641\u0627\u0631":"excavators","\u0634\u064a\u0648\u0644":"loaders","\u0643\u0631\u064a\u0646":"cranes","\u062e\u0644\u0627\u0637\u0629":"concrete_mixers","\u0636\u0627\u063a\u0637\u0629":"air_compressors","\u062c\u0631\u0651\u0627\u0631 \u0632\u0631\u0627\u0639\u064a":"construction_machinery","\u0645\u0648\u0644\u062f \u0643\u0647\u0631\u0628\u0627\u0621":"generators_type","\u0634\u0627\u062d\u0646\u0629":"trucks_type"},"insurance_required":{"\u062a\u0623\u0645\u064a\u0646 \u0634\u0627\u0645\u0644":"full_insurance","\u062a\u0623\u0645\u064a\u0646 \u0623\u0633\u0627\u0633\u064a":"basic_insurance","\u0644\u0627 \u064a\u0648\u062c\u062f":"none","\u062d\u0633\u0628 \u0627\u0644\u0627\u062a\u0641\u0627\u0642":"negotiable","\u0646\u0639\u0645 \u2014 \u062a\u0623\u0645\u064a\u0646 \u0634\u0627\u0645\u0644":"full_insurance","\u0646\u0639\u0645 \u2014 \u062a\u0623\u0645\u064a\u0646 \u0623\u0633\u0627\u0633\u064a":"basic_insurance","\u0644\u0627":"none"},"availability":{"\u0645\u062a\u0627\u062d \u0627\u0644\u0622\u0646":"available_now","\u0645\u062a\u0627\u062d \u062e\u0644\u0627\u0644 \u0623\u0633\u0628\u0648\u0639":"within_week","\u062a\u062d\u062f\u064a\u062f \u0648\u0642\u062a \u0644\u0627\u062d\u0642":"scheduled","\u0645\u062d\u062c\u0648\u0632 \u062c\u0632\u0626\u064a\u0627\u064b":"partially_booked","\u0645\u062a\u0627\u062d \u062d\u0633\u0628 \u0627\u0644\u062c\u062f\u0648\u0644":"scheduled"},"location_type":{"\u062f\u0627\u062e\u0644 \u0627\u0644\u0648\u0631\u0634\u0629":"workshop_location","\u0641\u064a \u0645\u0648\u0642\u0639 \u0627\u0644\u0639\u0645\u0644":"worksite_location","\u0645\u0648\u0642\u0639 \u062a\u062e\u0632\u064a\u0646":"storage_location","\u0645\u062a\u0646\u0642\u0644 / \u062d\u0633\u0628 \u0627\u0644\u0637\u0644\u0628":"mobile_location","\u0641\u064a \u0627\u0644\u0645\u0648\u0642\u0639 (On-site)":"no","\u0639\u0646 \u0628\u064f\u0639\u062f (Remote)":"yes","\u0647\u062c\u064a\u0646 (Hybrid)":"hybrid_work"},"ticket_type":{"\u062d\u0641\u0644 \u0645\u0648\u0633\u064a\u0642\u064a":"concert","\u0645\u0628\u0627\u0631\u0627\u0629 \u0631\u064a\u0627\u0636\u064a\u0629":"sports_event","\u062a\u0630\u0643\u0631\u0629 \u0633\u0641\u0631":"travel_ticket","\u0645\u0633\u0631\u062d\u064a\u0629/\u0633\u064a\u0646\u0645\u0627":"theater","\u0645\u0639\u0631\u0636/\u0645\u0624\u062a\u0645\u0631":"exhibition","\u0622\u062e\u0631":"other","\u062a\u0630\u0643\u0631\u0629 \u0637\u064a\u0631\u0627\u0646":"travel_ticket"},"transfer_method":{"\u0625\u0644\u0643\u062a\u0631\u0648\u0646\u064a":"electronic_transfer","\u0648\u0631\u0642\u064a":"paper","\u062a\u062d\u0648\u064a\u0644 \u062d\u0633\u0627\u0628":"account_transfer"},"category_type":{"\u0633\u064a\u0627\u0631\u0627\u062a":"cars_cat","\u0639\u0642\u0627\u0631\u0627\u062a":"realestate_cat","\u0633\u0627\u0639\u0627\u062a \u0648\u0625\u0643\u0633\u0633\u0648\u0627\u0631\u0627\u062a \u0641\u0627\u062e\u0631\u0629":"luxury_watches","\u0645\u062c\u0648\u0647\u0631\u0627\u062a":"jewelry_cat","\u062a\u062d\u0641 \u0648\u0623\u0646\u062a\u064a\u0643\u0627\u062a":"antiques_cat","\u0646\u0648\u0627\u062f\u0631 \u0648\u0639\u0645\u0644\u0627\u062a":"rare_coins","\u0625\u0644\u0643\u062a\u0631\u0648\u0646\u064a\u0627\u062a":"electronics_cat","\u0641\u0646 \u0648\u0623\u0639\u0645\u0627\u0644 \u064a\u062f\u0648\u064a\u0629":"art_handmade","\u0623\u0632\u064a\u0627\u0621 \u0641\u0627\u062e\u0631\u0629":"luxury_fashion","\u0644\u0648\u062d\u0627\u062a \u0633\u064a\u0627\u0631\u0627\u062a \u0645\u0645\u064a\u0632\u0629":"plates_cat","\u0645\u0627\u0634\u064a\u0629 \u0648\u062e\u064a\u0644":"livestock_cat","\u0622\u062e\u0631":"other","\u0623\u062e\u0631\u0649":"other"},"auction_duration":{"3 \u0623\u064a\u0627\u0645":"3_days","5 \u0623\u064a\u0627\u0645":"5_days","7 \u0623\u064a\u0627\u0645":"7_days","\u062d\u0633\u0628 \u0627\u0644\u062a\u0627\u0631\u064a\u062e \u0627\u0644\u0645\u062d\u062f\u062f":"custom_date"},"shipping_option":{"\u0627\u0633\u062a\u0644\u0627\u0645 \u0645\u0646 \u0627\u0644\u0628\u0627\u0626\u0639":"pickup_from_seller","\u0634\u062d\u0646 \u062f\u0627\u062e\u0644 \u0627\u0644\u0645\u062f\u064a\u0646\u0629":"ship_city","\u0634\u062d\u0646 \u062f\u0627\u062e\u0644 \u0627\u0644\u062f\u0648\u0644\u0629":"ship_country","\u0634\u062d\u0646 \u062f\u0648\u0644\u064a":"ship_international","\u062d\u0633\u0628 \u0627\u0644\u0627\u062a\u0641\u0627\u0642":"negotiable"},"payment_method":{"\u062a\u062d\u0648\u064a\u0644 \u0628\u0646\u0643\u064a":"bank_transfer","\u0646\u0642\u062f\u064a \u0639\u0646\u062f \u0627\u0644\u0627\u0633\u062a\u0644\u0627\u0645":"cash_on_delivery","Apple Pay / STC Pay":"apple_stc_pay","\u0628\u0637\u0627\u0642\u0629 \u0627\u0626\u062a\u0645\u0627\u0646\u064a\u0629":"card_payment","\u0643\u0627\u0634 \u062d\u0635\u0631\u0627\u064b":"cash_only","\u0641\u0648\u062f\u0627\u0641\u0648\u0646 \u0643\u0627\u0634":"vodafone_cash","\u0625\u0646\u0633\u062a\u0627\u0628\u0627\u064a":"instapay","\u0643\u064a \u0646\u062a KNET":"knet","\u0643\u0627\u0634":"cash_only","\u0628\u0646\u0643\u064a / \u062a\u0645\u0648\u064a\u0644":"bank_transfer","\u0643\u0627\u0634 + \u0628\u0646\u0643\u064a":"bank_transfer","\u0623\u0642\u0633\u0627\u0637 \u0645\u0646 \u0627\u0644\u0645\u0627\u0644\u0643":"installments","\u062a\u062d\u0648\u064a\u0644 \u0628\u0646\u0643\u064a \u0634\u0647\u0631\u064a":"bank_transfer","\u062d\u0633\u0628 \u0627\u0644\u0627\u062a\u0641\u0627\u0642":"negotiable"},"seal_status":{"\u0645\u062f\u0641\u0648\u0639":"paid","\u0645\u0639\u0631\u0648\u0636 \u0644\u0644\u062a\u0646\u0627\u0632\u0644":"unpaid"},"listing_type":{"\u0644\u0644\u0628\u064a\u0639":"sale","\u0644\u0644\u0625\u064a\u062c\u0627\u0631":"rent","\u062a\u062d\u0648\u064a\u0644 \u0628\u0646\u0643\u064a":"bank_transfer","\u0623\u0642\u0633\u0627\u0637":"installments"},"rental_or_sale":{"\u0644\u0644\u0628\u064a\u0639":"sale","\u0644\u0644\u0625\u064a\u062c\u0627\u0631":"rent","\u0644\u0644\u0628\u064a\u0639 \u0623\u0648 \u0627\u0644\u0625\u064a\u062c\u0627\u0631":"both"},"property_type":{"\u0634\u0642\u0629":"apartment","\u0641\u064a\u0644\u0627":"villa","\u0628\u064a\u062a":"house","\u0628\u064a\u062a \u0634\u0639\u0628\u064a":"house","\u0639\u0645\u0627\u0631\u0629":"building","\u0639\u0645\u0627\u0631\u0629 \u0643\u0627\u0645\u0644\u0629":"building","\u0639\u0645\u0627\u0631\u0629 \u0633\u0643\u0646\u064a\u0629":"building","\u062f\u0648\u0631":"floor","\u063a\u0631\u0641\u0629":"room","\u0627\u0633\u062a\u0631\u0627\u062d\u0629":"farm_resthouse","\u0645\u062d\u0644":"shop","\u0645\u062d\u0644 \u062a\u062c\u0627\u0631\u064a":"shop","\u0645\u0643\u062a\u0628":"office","\u0645\u0633\u062a\u0648\u062f\u0639":"warehouse","\u0645\u0633\u062a\u0648\u062f\u0639 / \u0645\u062e\u0632\u0646":"warehouse","\u0623\u0631\u0636":"land","\u0623\u0631\u0636 \u0633\u0643\u0646\u064a\u0629":"land","\u0623\u0631\u0636 \u062a\u062c\u0627\u0631\u064a\u0629":"land","\u0623\u0631\u0636 \u0632\u0631\u0627\u0639\u064a\u0629":"land","\u0645\u0632\u0631\u0639\u0629":"farm_resthouse","\u062f\u0648\u0628\u0644\u0643\u0633":"duplex_townhouse","\u0628\u0646\u062a\u0647\u0627\u0648\u0633":"apartment","\u0627\u0633\u062a\u0648\u062f\u064a\u0648":"apartment","\u0645\u062c\u0645\u0639 \u062a\u062c\u0627\u0631\u064a":"shop","\u0634\u0627\u0644\u064a\u0647":"chalet","\u0634\u0627\u0644\u064a\u0647 / \u0627\u0633\u062a\u0631\u0627\u062d\u0629":"chalet","\u0631\u0648\u0641":"apartment"},"furnishing":{"\u0645\u0641\u0631\u0648\u0634\u0629 \u0628\u0627\u0644\u0643\u0627\u0645\u0644":"furnished","\u0645\u0641\u0631\u0648\u0634\u0629 \u062c\u0632\u0626\u064a\u0627\u064b":"partial","\u063a\u064a\u0631 \u0645\u0641\u0631\u0648\u0634\u0629":"unfurnished","\u0645\u0639 \u0623\u062c\u0647\u0632\u0629 \u0641\u0642\u0637":"partial"},"parking":{"\u0645\u062a\u0648\u0641\u0631":true,"\u063a\u064a\u0631 \u0645\u062a\u0648\u0641\u0631":false,"\u063a\u064a\u0631 \u0645\u062d\u062f\u062f":"unspecified"},"air_conditioning":{"\u0645\u0631\u0643\u0632\u064a":"central","\u0633\u0628\u0644\u064a\u062a":"split","\u0634\u0628\u0627\u0643":"window","\u063a\u064a\u0631 \u0645\u062a\u0648\u0641\u0631":"none"},"ownership_document":{"\u0645\u062a\u0648\u0641\u0631\u0629":"available","\u063a\u064a\u0631 \u0645\u062a\u0648\u0641\u0631\u0629":"unavailable","\u0644\u0644\u0645\u0631\u0627\u062c\u0639\u0629":"under_review"},"make":{"\u0622\u062e\u0631":"Other","\u0628\u064a\u0643 \u0623\u0628":"Other","\u062a\u0648\u064a\u0648\u062a\u0627":"Toyota","\u0646\u064a\u0633\u0627\u0646":"Nissan","\u0647\u0648\u0646\u062f\u0627":"Honda","\u0647\u064a\u0648\u0646\u062f\u0627\u064a":"Hyundai","\u0643\u064a\u0627":"Kia","\u0645\u0631\u0633\u064a\u062f\u0633":"Mercedes-Benz","\u0623\u0648\u062f\u064a":"Audi","\u0644\u0643\u0632\u0633":"Lexus","\u0641\u0648\u0631\u062f":"Ford","\u0634\u0641\u0631\u0648\u0644\u064a\u0647":"Chevrolet","\u062f\u0648\u062f\u062c":"Dodge","\u0643\u0631\u0627\u064a\u0633\u0644\u0631":"Chrysler","\u062c\u064a\u0628":"Jeep","\u0643\u0627\u062f\u064a\u0644\u0627\u0643":"Cadillac","\u0644\u064a\u0646\u0643\u0648\u0644\u0646":"Lincoln","\u0628\u064a\u0648\u0643":"Buick","\u0628\u0646\u062a\u0644\u064a":"Bentley","\u0631\u0648\u0644\u0632 \u0631\u0648\u064a\u0633":"Rolls-Royce","\u0641\u064a\u0631\u0627\u0631\u064a":"Ferrari","\u0644\u0627\u0645\u0628\u0648\u0631\u063a\u064a\u0646\u064a":"Lamborghini","\u0628\u0648\u0631\u0634":"Porsche","\u0645\u0627\u0632\u064a\u0631\u0627\u062a\u064a":"Maserati","\u0623\u0633\u062a\u0648\u0646 \u0645\u0627\u0631\u062a\u0646":"Aston Martin","\u062c\u0627\u0643\u0648\u0627\u0631":"Jaguar","\u0644\u0627\u0646\u062f \u0631\u0648\u0641\u0631":"Land Rover","\u0641\u0648\u0644\u0641\u0648":"Volvo","\u0645\u064a\u062a\u0633\u0648\u0628\u064a\u0634\u064a":"Mitsubishi","\u0633\u0648\u0632\u0648\u0643\u064a":"Suzuki","\u0625\u0646\u0641\u064a\u0646\u064a\u062a\u064a":"Infiniti","\u0623\u0643\u0648\u0631\u0627":"Acura","\u062a\u0633\u0644\u0627":"Tesla","\u062c\u064a\u0644\u064a":"Geely","\u0634\u064a\u0631\u064a":"Chery","\u0647\u0627\u0641\u0627\u0644":"Haval","\u062c\u064a\u0646\u064a\u0633\u064a\u0633":"Genesis","\u0645\u0627\u0643\u0644\u0627\u0631\u064a\u0646":"McLaren","\u0628\u0648\u063a\u0627\u062a\u064a":"Bugatti"},"field":{"\u0622\u062e\u0631":"other","\u0623\u062e\u0631\u0649":"other","\u062a\u0639\u0644\u064a\u0645 \u0648\u062a\u062f\u0631\u064a\u0633":"education","\u0625\u0639\u0644\u0627\u0645 \u0648\u0635\u062d\u0627\u0641\u0629":"media","\u0636\u064a\u0627\u0641\u0629 \u0648\u0633\u064a\u0627\u062d\u0629":"hospitality","\u0628\u0646\u0627\u0621 \u0648\u0645\u0642\u0627\u0648\u0644\u0627\u062a":"construction","\u0635\u0646\u0627\u0639\u0629 \u0648\u0625\u0646\u062a\u0627\u062c":"manufacturing","\u0625\u062f\u0627\u0631\u064a \u0648\u0645\u0643\u062a\u0628\u064a":"admin","\u062a\u0635\u0645\u064a\u0645 \u0648\u0625\u0628\u062f\u0627\u0639":"design_creative","\u0623\u0645\u0646 \u0648\u062d\u0631\u0627\u0633\u0629":"security","\u062a\u062c\u0632\u0626\u0629 \u0648\u0645\u062a\u0627\u062c\u0631":"retail","\u0639\u0642\u0627\u0631\u0627\u062a":"realestate","\u0632\u0631\u0627\u0639\u0629":"agriculture"},"experience_years":{"\u0628\u062f\u0648\u0646 \u062e\u0628\u0631\u0629":"exp_none","1-2 \u0633\u0646\u0629":"1_2","3-5 \u0633\u0646\u0648\u0627\u062a":"3_5","6-10 \u0633\u0646\u0648\u0627\u062a":"6_10","\u0623\u0643\u062b\u0631 \u0645\u0646 10":"gt_10"},"education_level":{"\u062b\u0627\u0646\u0648\u064a":"high_school","\u062f\u0628\u0644\u0648\u0645":"diploma","\u0628\u0643\u0627\u0644\u0648\u0631\u064a\u0648\u0633":"bachelor","\u0645\u0627\u062c\u0633\u062a\u064a\u0631":"master","\u062f\u0643\u062a\u0648\u0631\u0627\u0647":"phd","\u063a\u064a\u0631 \u0645\u062d\u062f\u062f":"none"},"job_type":{"\u062f\u0648\u0627\u0645 \u0643\u0627\u0645\u0644":"full_time","\u062f\u0648\u0627\u0645 \u062c\u0632\u0626\u064a":"part_time","\u0639\u0642\u062f \u0645\u062d\u062f\u062f \u0627\u0644\u0645\u062f\u0629":"contract","\u062a\u062f\u0631\u064a\u0628 / Internship":"internship","\u0641\u0631\u064a\u0644\u0627\u0646\u0633 / \u0639\u0645\u0644 \u062d\u0631":"freelance","\u0645\u0648\u0633\u0645\u064a":"seasonal","\u062a\u0637\u0648\u0639":"volunteer"},"remote_allowed":{"\u0646\u0639\u0645":"yes","\u0647\u062c\u064a\u0646":"hybrid_work","\u0644\u0627":"no"},"visa_status":{"\u062a\u0623\u0634\u064a\u0631\u0629 \u0645\u062a\u0648\u0641\u0631\u0629":"provided","\u0646\u0642\u0644 \u0643\u0641\u0627\u0644\u0629":"transfer","\u0644\u0627 \u062a\u062a\u0637\u0644\u0628":"not_required","\u063a\u064a\u0631 \u0645\u062d\u062f\u062f":"unspecified"},"company_verified":{"\u0646\u0639\u0645":true,"\u0644\u0627":false},"service_type":{"\u0633\u0628\u0627\u0643\u0629":"plumbing","\u0643\u0647\u0631\u0628\u0627\u0621":"electrical","\u062a\u0643\u064a\u064a\u0641":"ac","\u0646\u0638\u0627\u0641\u0629":"cleaning","\u062a\u0646\u0638\u064a\u0641":"cleaning","\u0646\u0642\u0644 \u0639\u0641\u0634":"moving","\u0633\u0627\u0626\u0642":"drivers","\u062a\u0648\u0635\u064a\u0644":"delivery","\u062a\u0648\u0635\u064a\u0644 / \u0646\u0642\u0644":"delivery","\u0628\u0646\u0627\u0621":"construction","\u062f\u0647\u0627\u0646":"painting","\u0646\u062c\u0627\u0631\u0629":"carpentry","\u062a\u062f\u0631\u064a\u0633":"tutoring","\u062a\u0639\u0644\u064a\u0645":"tutoring","\u062a\u062c\u0645\u064a\u0644":"beauty","\u062a\u0646\u0638\u064a\u0645 \u0641\u0639\u0627\u0644\u064a\u0627\u062a":"events","\u0635\u064a\u0627\u0646\u0629 \u0623\u062c\u0647\u0632\u0629":"tech_support","\u0635\u064a\u0627\u0646\u0629":"tech_support","\u0628\u0633\u062a\u0646\u0629":"gardening","\u062a\u0635\u0645\u064a\u0645":"digital_marketing_design","\u0628\u0631\u0645\u062c\u0629":"digital_marketing_design","\u062e\u062f\u0645\u0627\u062a \u0645\u0646\u0632\u0644\u064a\u0629":"cleaning","\u062e\u062f\u0645\u0627\u062a \u0623\u0639\u0645\u0627\u0644":"legal_accounting","\u0622\u062e\u0631":"other"},"delivery_time_window":{"8 \u0635 - 12 \u0638":"8-12","12 \u0638 - 4 \u0645":"12-16","4 \u0645 - 8 \u0645":"16-20","8 \u0645 - 12 \u0644":"20-24","\u0644\u064a\u0644\u0627\u064b (12 - 6 \u0635)":"0-6"},"rooms":{"\u0627\u0633\u062a\u0648\u062f\u064a\u0648":"studio","\u063a\u0631\u0641\u0629 1":"1","\u063a\u0631\u0641\u0629 2":"2","\u063a\u0631\u0641\u0629 3":"3","\u063a\u0631\u0641\u0629 4":"4","\u063a\u0631\u0641\u0629 5+":"5+"},"edu_subject":{"\u0631\u064a\u0627\u0636\u064a\u0627\u062a":"math","\u0639\u0644\u0648\u0645 / \u0641\u064a\u0632\u064a\u0627\u0621 / \u0643\u064a\u0645\u064a\u0627\u0621":"science","\u0623\u062d\u064a\u0627\u0621":"biology","\u0625\u0646\u062c\u0644\u064a\u0632\u064a":"english","\u0639\u0631\u0628\u064a":"arabic","\u062d\u0627\u0633\u0628 \u0622\u0644\u064a / \u0628\u0631\u0645\u062c\u0629":"computer_programming","\u062a\u0635\u0645\u064a\u0645":"design_subject","\u0645\u0648\u0633\u064a\u0642\u0649":"music","\u062a\u062d\u0641\u064a\u0638 \u0642\u0631\u0622\u0646":"quran","\u062a\u0623\u0633\u064a\u0633 \u0627\u0628\u062a\u062f\u0627\u0626\u064a":"primary_foundation","\u0644\u063a\u0627\u062a \u0623\u062c\u0646\u0628\u064a\u0629":"foreign_languages","\u0622\u062e\u0631":"other"},"edu_level":{"\u062a\u0623\u0633\u064a\u0633 / \u0631\u0648\u0636\u0629":"kindergarten","\u0627\u0628\u062a\u062f\u0627\u0626\u064a":"primary","\u0645\u062a\u0648\u0633\u0637":"intermediate","\u062b\u0627\u0646\u0648\u064a":"secondary","\u062c\u0627\u0645\u0639\u064a":"university","\u062a\u062d\u0636\u064a\u0631\u064a / \u0645\u0647\u0627\u0631\u0627\u062a":"prep_skills","\u0643\u0628\u0627\u0631":"adults"},"animal_type":{"\u0625\u0628\u0644":"camels","\u0623\u063a\u0646\u0627\u0645":"sheep_goats","\u0623\u0628\u0642\u0627\u0631":"cattle","\u062e\u064a\u0648\u0644":"horses","\u0637\u064a\u0648\u0631":"birds_poultry","\u062d\u064a\u0648\u0627\u0646\u0627\u062a \u0623\u0644\u064a\u0641\u0629":"cats","\u0642\u0637\u0629":"cats","\u0643\u0644\u0628":"dogs","\u0637\u0627\u0626\u0631":"birds_poultry","\u0623\u0631\u0646\u0628":"rabbits_small","\u0647\u0627\u0645\u0633\u062a\u0631":"rabbits_small","\u0633\u0645\u0643":"fish","\u0632\u0648\u0627\u062d\u0641":"rabbits_small","\u0645\u0633\u062a\u0644\u0632\u0645\u0627\u062a/\u0623\u0643\u0644":"supplies_feed","\u0622\u062e\u0631":"other"},"pet_type":{"\u0642\u0637\u0629":"cats","\u0643\u0644\u0628":"dogs","\u0637\u0627\u0626\u0631":"birds_poultry","\u0623\u0631\u0646\u0628":"rabbits_small","\u0647\u0627\u0645\u0633\u062a\u0631":"rabbits_small","\u0633\u0645\u0643":"fish","\u0632\u0648\u0627\u062d\u0641":"rabbits_small","\u0645\u0633\u062a\u0644\u0632\u0645\u0627\u062a/\u0623\u0643\u0644":"supplies_feed","\u0622\u062e\u0631":"other"},"age":{"\u0635\u063a\u064a\u0631 (\u0623\u0642\u0644 \u0645\u0646 6 \u0634\u0647\u0648\u0631)":"lt_6m","\u0645\u062a\u0648\u0633\u0637 (6 \u0634\u0647\u0648\u0631 - \u0633\u0646\u0629)":"6m_1y","\u0643\u0628\u064a\u0631 (\u0623\u0643\u062b\u0631 \u0645\u0646 \u0633\u0646\u0629)":"gt_1y","\u0628\u0627\u0644\u0623\u0634\u0647\u0631 \u2014 \u062d\u062f\u062f":"by_months","\u0628\u0627\u0644\u0633\u0646\u0648\u0627\u062a \u2014 \u062d\u062f\u062f":"by_years"},"game_type":{"\u062c\u0647\u0627\u0632 \u0643\u0648\u0646\u0633\u0648\u0644":"consoles","\u0644\u0639\u0628\u0629 \u0641\u064a\u062f\u064a\u0648":"video_games","\u0645\u0644\u062d\u0642\u0627\u062a (\u064a\u062f \u062a\u062d\u0643\u0645/\u0633\u0645\u0627\u0639\u0629)":"gaming_accessories","\u0644\u0639\u0628\u0629 \u0637\u0627\u0648\u0644\u0629":"board_games","\u0644\u0639\u0628\u0629 \u0623\u0637\u0641\u0627\u0644":"kids_toys","\u0643\u0631\u062a \u0627\u0634\u062a\u0631\u0627\u0643":"game_cards"},"kind":{"\u0643\u062a\u0627\u0628 \u0648\u0631\u0642\u064a":"academic","\u0643\u062a\u0627\u0628 \u0625\u0644\u0643\u062a\u0631\u0648\u0646\u064a":"academic","\u0643\u0648\u0631\u0633 \u0623\u0648\u0646\u0644\u0627\u064a\u0646":"online_courses","\u0643\u062a\u0628 \u0645\u062f\u0631\u0633\u064a\u0629/\u062c\u0627\u0645\u0639\u064a\u0629":"schoolbooks","\u0631\u0648\u0627\u064a\u0627\u062a":"novels_literature","\u062f\u064a\u0646\u064a":"religious"},"mileage":{"\u0623\u0642\u0644 \u0645\u0646 10,000 \u0643\u0645":"lt_10000","10,000 - 50,000 \u0643\u0645":"10000_50000","50,000 - 100,000 \u0643\u0645":"50000_100000","100,000 - 200,000 \u0643\u0645":"100000_200000","\u0623\u0643\u062b\u0631 \u0645\u0646 200,000 \u0643\u0645":"gt_200000"},"power":{"\u0645\u0648\u0641\u0631 \u0644\u0644\u0637\u0627\u0642\u0629 (Inverter)":true,"\u0645\u0648\u0641\u0631 \u0644\u0644\u0637\u0627\u0642\u0629":true,"\u0639\u0627\u062f\u064a":false,"\u063a\u064a\u0631 \u0645\u062d\u062f\u062f":"unspecified"},"origin":{"\u0643\u0648\u0631\u064a\u0627 \u0627\u0644\u062c\u0646\u0648\u0628\u064a\u0629":"south_korea","\u0627\u0644\u064a\u0627\u0628\u0627\u0646":"japan","\u0623\u0644\u0645\u0627\u0646\u064a\u0627":"germany","\u0627\u0644\u0635\u064a\u0646":"china","\u062a\u0631\u0643\u064a\u0627":"turkey","\u0625\u064a\u0637\u0627\u0644\u064a\u0627":"italy","\u0623\u0645\u0631\u064a\u0643\u0627":"usa","\u0627\u0644\u0633\u0639\u0648\u062f\u064a\u0629":"saudi_arabia","\u0627\u0644\u0625\u0645\u0627\u0631\u0627\u062a":"uae","\u062a\u0627\u064a\u0644\u0627\u0646\u062f":"thailand","\u0622\u062e\u0631":"other"},"building_age":{"\u062a\u062d\u062a \u0627\u0644\u0625\u0646\u0634\u0627\u0621":"under_construction","\u062c\u062f\u064a\u062f (0-1 \u0633\u0646\u0629)":"0_1y","2-5 \u0633\u0646\u0648\u0627\u062a":"2_5y","6-10 \u0633\u0646\u0648\u0627\u062a":"6_10y","11-20 \u0633\u0646\u0629":"11_20y","\u0623\u0643\u062b\u0631 \u0645\u0646 20 \u0633\u0646\u0629":"gt_20y"}}};

