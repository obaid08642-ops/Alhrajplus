// Phase 2 listings/search pure logic: validation, Arabic dialect synonym
// expansion, cursor pagination, lifecycle transitions, public projection.
// No Cloudflare APIs: shared by listings-routes.ts and node tests.
// Arabic literals are unicode-escaped by tooling so this file stays
// ASCII-clean like the other src/*.mjs modules.
import { normalizeArabic, tokenize, parseCountryCode, SUPPORTED_COUNTRIES } from './logic.mjs';

const ZERO_WIDTH = /[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function stripZeroWidth(v) { return v.replace(ZERO_WIDTH, ''); }
function safeGet(obj, key) {
  try { return obj[key]; } catch { return undefined; }
}
function truthyFlag(v) { return v === true || v === 1 || v === '1' || v === 'true'; }

export const LISTING_TTL_MS = 24 * 60 * 60 * 1000; // free listing, renewed 24h
export const REVEAL_LIMIT_PER_HOUR = 30;
export const LISTING_STATUSES = Object.freeze([
  'draft', 'pending_review', 'active', 'paused', 'sold', 'expired',
  'hidden', 'rejected', 'deleted',
]);

// ---------------------------------------------------------------------------
// Dialect synonyms, per country (plan: synonyms are per-country data and
// their results must never leak across the border; the SQL country
// predicate is what enforces the border, this table only widens matching
// INSIDE one country). Groups are seeded from the legacy taxonomy
// SEARCH_SYNONYMS_AR (backend/taxonomy.py) + workers-pilot subset; the full
// taxonomy load replaces/augments this seed in a later Phase 2 slice.
// 'all' groups apply in every supported country; EG/GULF groups only there
// (e.g. EG car word vs Gulf car word expand only in their own market).
// ---------------------------------------------------------------------------
const GULF = ['SA', 'AE', 'KW', 'QA', 'BH', 'OM'];
const SYNONYM_SEED = [
  { countries: 'all', terms: ['\u062f\u0628\u0627\u0628', '\u0645\u0648\u062a\u0648\u0633\u064a\u0643\u0644', '\u062f\u0631\u0627\u062c\u0629 \u0646\u0627\u0631\u064a\u0629', '\u0633\u0643\u0648\u062a\u0631'] },
  { countries: 'all', terms: ['\u0633\u064a\u0627\u0643\u0644', '\u0639\u062c\u0644\u0629', '\u0628\u0633\u0643\u0644\u064a\u062a\u0629', '\u062f\u0631\u0627\u062c\u0629 \u0647\u0648\u0627\u0626\u064a\u0629'] },
  { countries: 'all', terms: ['\u062c\u0648\u0627\u0644', '\u0645\u0648\u0628\u0627\u064a\u0644', '\u0647\u0627\u062a\u0641', '\u062a\u0644\u064a\u0641\u0648\u0646'] },
  { countries: 'all', terms: ['\u0633\u064a\u0627\u0631\u0629', '\u0633\u064a\u0627\u0631\u0627\u062a'] },
  { countries: 'all', terms: ['\u0634\u0642\u0629', '\u0634\u0642\u0642'] },
  { countries: 'all', terms: ['\u0643\u0646\u0628\u0629', '\u0643\u0646\u0628', '\u0627\u0646\u062a\u0631\u064a\u0647', '\u0635\u0627\u0644\u0648\u0646'] },
  { countries: 'all', terms: ['\u062b\u0644\u0627\u062c\u0629', '\u062a\u0644\u0627\u062c\u0629'] },
  { countries: 'all', terms: ['\u0625\u0637\u0627\u0631\u0627\u062a', '\u0643\u0627\u0648\u062a\u0634', '\u0643\u0641\u0631\u0627\u062a'] },
  { countries: 'all', terms: ['\u0648\u0638\u064a\u0641\u0629', '\u0634\u063a\u0644', '\u0648\u0638\u0627\u0626\u0641'] },
  { countries: 'all', terms: ['\u0645\u062d\u0644', '\u062f\u0643\u0627\u0646'] },
  { countries: 'all', terms: ['\u0645\u0633\u062a\u0639\u0645\u0644', '\u0645\u0633\u062a\u062e\u062f\u0645'] },
  { countries: 'all', terms: ['\u0644\u0627\u0628\u062a\u0648\u0628', '\u062d\u0627\u0633\u0628 \u0645\u062d\u0645\u0648\u0644'] },
  { countries: 'all', terms: ['\u0634\u0646\u0637', '\u062d\u0642\u0627\u0626\u0628'] },
  { countries: 'all', terms: ['\u062c\u0632\u0645', '\u0623\u062d\u0630\u064a\u0629'] },
  { countries: 'all', terms: ['\u063a\u0646\u0645', '\u062e\u0631\u0641\u0627\u0646', '\u0636\u0627\u0646'] },
  { countries: 'all', terms: ['\u0625\u0628\u0644', '\u062c\u0645\u0627\u0644'] },
  { countries: 'all', terms: ['\u0645\u0643\u064a\u0641', '\u062a\u0643\u064a\u064a\u0641'] },
  { countries: ['EG'], terms: ['\u0639\u0631\u0628\u064a\u0629', '\u0633\u064a\u0627\u0631\u0629', '\u0639\u0631\u0628\u064a\u0627\u062a'] },
  { countries: ['EG'], terms: ['\u0639\u062c\u0644', '\u0639\u062c\u0644\u0629', '\u062f\u0631\u0627\u062c\u0629 \u0647\u0648\u0627\u0626\u064a\u0629'] },
  { countries: ['EG'], terms: ['\u0623\u0633\u0627\u0646\u0633\u064a\u0631', '\u0645\u0635\u0639\u062f'] },
  { countries: ['EG'], terms: ['\u0628\u0644\u0643\u0648\u0646\u0629', '\u0634\u0631\u0641\u0629'] },
  { countries: ['EG'], terms: ['\u062c\u0631\u0627\u062c', '\u0645\u0648\u0642\u0641'] },
  { countries: ['EG'], terms: ['\u0645\u064a\u0643\u0631\u0648\u0628\u0627\u0635', '\u0641\u0627\u0646'] },
  { countries: ['EG'], terms: ['\u0635\u0646\u0627\u064a\u0639\u064a', '\u062d\u0631\u0641\u064a'] },
  { countries: ['EG'], terms: ['\u0641\u062a\u064a\u0633', '\u062c\u064a\u0631'] },
  { countries: GULF, terms: ['\u0645\u0648\u062a\u0631', '\u0633\u064a\u0627\u0631\u0629'] },
  { countries: GULF, terms: ['\u0648\u0627\u0646\u064a\u062a', '\u0628\u064a\u0643 \u0623\u0628'] },
  { countries: GULF, terms: ['\u0642\u064a\u0631', '\u062c\u064a\u0631'] },
  { countries: GULF, terms: ['\u0645\u0645\u0634\u0649', '\u0639\u062f\u0627\u062f'] },
  { countries: GULF, terms: ['\u0627\u0633\u062a\u0631\u0627\u062d\u0629', '\u0634\u0627\u0644\u064a\u0647'] },
  { countries: GULF, terms: ['\u062a\u0642\u0628\u064a\u0644', '\u062a\u0646\u0627\u0632\u0644'] },
  { countries: GULF, terms: ['\u0634\u064a\u0648\u0644', '\u0644\u0648\u062f\u0631'] },
  { countries: GULF, terms: ['\u0643\u0641\u0631\u0627\u062a', '\u0625\u0637\u0627\u0631\u0627\u062a'] },
];

// Normalized groups, computed once. Terms are stored normalized so query
// tokens (already normalized by tokenize) match exactly.
export const SYNONYM_GROUPS = Object.freeze(
  SYNONYM_SEED.map((g) => Object.freeze({
    countries: g.countries,
    terms: Object.freeze([...new Set(g.terms.map((t) => normalizeArabic(t).trim()))]),
  })),
);

/**
 * Equivalent terms for one normalized token inside one country: the token
 * itself plus every term of every group (applicable to that country) that
 * contains the token as a whole term. Multi-word equivalents stay phrases.
 * Unknown country -> identity only (fail narrow, never widen).
 */
export function expandTokenForCountry(token, country) {
  if (typeof token !== 'string' || token.trim().length === 0) return [];
  token = token.trim();
  const code = parseCountryCode(country);
  const out = new Set([token]);
  if (code === null || !SUPPORTED_COUNTRIES.includes(code)) return [...out];
  for (const group of SYNONYM_GROUPS) {
    if (group.countries !== 'all' && !group.countries.includes(code)) continue;
    if (group.terms.includes(token)) {
      for (const term of group.terms) out.add(term);
    }
  }
  return [...out];
}

/**
 * FTS5 MATCH expression for a user query in one country, or null when the
 * query has no searchable token. Every alternative is a quoted string, so
 * user input can never inject FTS operators (OR/NEAR/column filters) or
 * break out of the country predicate that the SQL adds separately.
 */
export function searchFtsQuery(query, country) {
  const toks = tokenize(query).slice(0, 8);
  if (!toks.length) return null;
  return toks
    .map((t) => '(' + expandTokenForCountry(t, country)
      .map((x) => '"' + x.replaceAll('"', '""') + '"')
      .join(' OR ') + ')')
    .join(' AND ');
}

/** Prefix MATCH for search suggestions (last token is the typed prefix). */
export function suggestFtsQuery(query, country) {
  const toks = tokenize(query).slice(0, 4);
  if (!toks.length) return null;
  const last = toks[toks.length - 1];
  const head = toks.slice(0, -1).map((t) => '"' + t.replaceAll('"', '""') + '"');
  const prefixAlts = expandTokenForCountry(last, country)
    .filter((x) => !x.includes(' '))
    .map((x) => '"' + x.replaceAll('"', '""') + '"*');
  return [...head, '(' + prefixAlts.join(' OR ') + ')'].join(' AND ');
}

// ---------------------------------------------------------------------------
// Cursor pagination. A cursor is bound to country + kind + filter signature:
// replaying an EG cursor against SA (or another filter set) is a 400, never
// a silent cross-country page. Keyset only, no OFFSET at scale.
// ---------------------------------------------------------------------------
function b64urlEncode(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}
function b64urlDecode(text) {
  const b64 = text.replaceAll('-', '+').replaceAll('_', '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function encodeCursor(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const { kind, country, sig, key, id, sort, boost } = input;
  for (const v of [kind, country, sig]) {
    if (typeof v !== 'string' || v.length === 0 || v.length > 64) return null;
  }
  if (typeof key !== 'number' || !Number.isFinite(key) || Math.abs(key) > 1e15) return null;
  if (typeof id !== 'string' || id.length === 0 || id.length > 128) return null;
  if (sort !== undefined && (typeof sort !== 'number' || !Number.isFinite(sort))) return null;
  if (boost !== undefined && boost !== 0 && boost !== 1) return null;
  const payload = { v: 1, kind, country, sig, key, id };
  if (typeof sort === 'number') payload.sort = sort;
  // Boosted-first browse ordering: the flag is part of the keyset tuple.
  if (boost === 0 || boost === 1) payload.boost = boost;
  return b64urlEncode(JSON.stringify(payload));
}

/** Returns the cursor object or null for anything malformed/mismatched. */
export function decodeCursor(raw, opts) {
  const { kind, country, sig } = (opts && typeof opts === 'object') ? opts : {};
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512) return null;
  let parsed;
  try {
    parsed = JSON.parse(b64urlDecode(raw));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.v !== 1 || parsed.kind !== kind) return null;
  if (parsed.country !== country || parsed.sig !== sig) return null;
  if (typeof parsed.id !== 'string' || parsed.id.length === 0 || parsed.id.length > 128) return null;
  if (typeof parsed.key !== 'number' || !Number.isFinite(parsed.key) || Math.abs(parsed.key) > 1e15) return null;
  if (parsed.sort !== undefined &&
      (typeof parsed.sort !== 'number' || !Number.isFinite(parsed.sort))) return null;
  if (parsed.boost !== undefined && parsed.boost !== 0 && parsed.boost !== 1) return null;
  return parsed;
}

/** Short stable signature for a filter set (not a security MAC; the country
 *  predicate in SQL is the isolation, this only stops cursor confusion). */
export function filterSignature(parts) {
  const list = Array.isArray(parts) ? parts : [];
  const text = list.map((p) =>
    (typeof p === 'string' || typeof p === 'number' ||
     typeof p === 'boolean' || typeof p === 'bigint') ? String(p) : '').join('|');
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

// ---------------------------------------------------------------------------
// Listing input validation. Protected fields (country_code, seller_id,
// currency_code, status, moderation) are NOT read here: the route stamps
// them from the account/database and rejects client mismatches separately,
// so nothing in this value object can spoof them.
// ---------------------------------------------------------------------------
const PRICE_TYPES = ['fixed', 'negotiable', 'free', 'on_request'];
const CONDITIONS = ['new', 'used', 'refurbished'];

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function validateListingInput(rawBody, opts) {
  const partial = Boolean(opts && typeof opts === 'object' && opts.partial);
  const errors = [];
  const value = {};
  if (!isPlainObject(rawBody)) return { ok: false, errors: ['body_not_object'], value };
  // Snapshot known fields getter-safely: a throwing getter is malformed
  // input (field absent/invalid), never a 500.
  const body = {};
  for (const k of ['title', 'description', 'category_id', 'city_id', 'price_type',
    'price_minor', 'condition', 'attrs', 'lat', 'lng', 'contact_hidden',
    'show_phone', 'draft', 'client_id', 'district_id']) {
    try {
      if (Object.prototype.hasOwnProperty.call(rawBody, k)) body[k] = rawBody[k];
    } catch { body[k] = undefined; }
  }
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;

  if (has('title') || !partial) {
    const title = typeof body.title === 'string' ? stripZeroWidth(body.title).trim() : '';
    if (title.length < 3 || title.length > 200) errors.push('title_length');
    else value.title = title;
  }
  if (has('description') || !partial) {
    const description = body.description === undefined ? '' : body.description;
    if (typeof description !== 'string' || description.length > 5000) {
      errors.push('description_length');
    } else value.description = stripZeroWidth(description).trim();
  }
  for (const field of ['category_id', 'city_id']) {
    if (has(field) || !partial) {
      const v = body[field];
      if (typeof v !== 'string' || v.trim().length === 0 || v.length > 128) {
        errors.push(field + '_required');
      } else value[field] = v.trim();
    }
  }
  // Optional district (adm3 / EG village under the adm2 city); null
  // clears it on edit. Chain/country/level are checked server-side
  // against the locations table, never trusted from the client.
  // region_id is NOT read: it is derived from the city chain.
  if (has('district_id')) {
    const v = body.district_id;
    if (v !== null && (typeof v !== 'string' || v.trim().length === 0 || v.length > 128)) {
      errors.push('district_id_invalid');
    } else value.district_id = v === null ? null : v.trim();
  }
  if (has('price_type') || !partial) {
    const priceType = body.price_type === undefined ? 'fixed' : body.price_type;
    if (priceType === 'auction') errors.push('price_type_auction_phase4');
    else if (!PRICE_TYPES.includes(priceType)) errors.push('price_type_invalid');
    else value.price_type = priceType;
  }
  if (has('price_minor') || !partial) {
    const price = body.price_minor === undefined ? null : body.price_minor;
    if (price !== null && (!Number.isInteger(price) || price < 0 || price > 1e12)) {
      errors.push('price_minor_invalid');
    } else value.price_minor = price;
  }
  // Cross-field price rules only when both sides are known in this payload;
  // the route re-checks the merged row on partial edits.
  const effectiveType = value.price_type ?? (partial ? undefined : 'fixed');
  if (effectiveType === 'free') value.price_minor = 0;
  if ((effectiveType === 'fixed' || effectiveType === 'negotiable') &&
      value.price_minor === null) {
    errors.push('price_required');
  }
  if (has('condition')) {
    if (body.condition !== null && !CONDITIONS.includes(body.condition)) {
      errors.push('condition_invalid');
    } else value.condition = body.condition;
  }
  if (has('attrs')) {
    let attrsJson = null;
    try {
      if (isPlainObject(body.attrs) && Object.keys(body.attrs).length <= 50 &&
          !Object.keys(body.attrs).some((k) => DANGEROUS_KEYS.has(k))) {
        attrsJson = JSON.stringify(body.attrs);
      }
    } catch { attrsJson = null; }
    if (attrsJson === null || attrsJson.length > 8192) {
      errors.push('attrs_invalid');
    } else value.attrs = JSON.parse(attrsJson);
  }
  for (const [field, min, max] of [['lat', -90, 90], ['lng', -180, 180]]) {
    if (has(field)) {
      const v = body[field];
      if (v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)) {
        errors.push(field + '_invalid');
      } else value[field] = v;
    }
  }
  for (const field of ['contact_hidden', 'show_phone']) {
    if (has(field)) {
      if (typeof body[field] !== 'boolean') errors.push(field + '_invalid');
      else value[field] = body[field] ? 1 : 0;
    }
  }
  if (has('draft')) {
    if (typeof body.draft !== 'boolean') errors.push('draft_invalid');
    else value.draft = body.draft;
  }
  if (has('client_id')) {
    if (typeof body.client_id !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(body.client_id.trim())) {
      errors.push('client_id_invalid');
    } else value.client_id = body.client_id.trim();
  }
  return { ok: errors.length === 0, errors, value };
}

// ---------------------------------------------------------------------------
// Lifecycle / moderation transitions. Owner actions and moderator decisions
// are separate sets: an owner can never approve/reject/hide (moderation),
// a moderator decision never edits content.
// ---------------------------------------------------------------------------
const OWNER_TRANSITIONS = {
  pause: { from: ['active'], to: 'paused' },
  resume: { from: ['paused'], to: 'active' },
  renew: { from: ['active', 'paused', 'expired'], to: 'active' },
  'mark-sold': { from: ['active', 'paused'], to: 'sold' },
  republish: { from: ['expired', 'sold', 'paused', 'rejected'], to: 'pending_review' },
  publish: { from: ['draft'], to: 'pending_review' },
};
const MODERATOR_TRANSITIONS = {
  approve: { from: ['pending_review', 'hidden'], to: 'active' },
  reject: { from: ['pending_review'], to: 'rejected' },
  hide: { from: ['active', 'pending_review'], to: 'hidden' },
};

export function ownerTransition(status, action) {
  if (typeof action !== 'string' ||
      !Object.prototype.hasOwnProperty.call(OWNER_TRANSITIONS, action)) return null;
  const rule = OWNER_TRANSITIONS[action];
  return rule.from.includes(status) ? rule.to : null;
}
export function moderatorTransition(status, decision) {
  if (typeof decision !== 'string' ||
      !Object.prototype.hasOwnProperty.call(MODERATOR_TRANSITIONS, decision)) return null;
  const rule = MODERATOR_TRANSITIONS[decision];
  return rule.from.includes(status) ? rule.to : null;
}
export function isEditableStatus(status) {
  return ['draft', 'pending_review', 'active', 'paused', 'expired', 'rejected'].includes(status);
}
/** Editing title/description/category/city/district of a live listing re-moderates
 *  (bait-and-switch guard); other edits keep the current status. */
export function statusAfterEdit(status, changedFields) {
  if (status === 'rejected' || status === 'expired') return 'pending_review';
  if (status === 'active' &&
      (!Array.isArray(changedFields) || changedFields.some((f) =>
        ['title', 'description', 'category_id', 'city_id', 'district_id'].includes(f)))) {
    return 'pending_review';
  }
  return status;
}
export function nextExpiryMs(nowMs) {
  return (typeof nowMs === 'number' && Number.isFinite(nowMs))
    ? nowMs + LISTING_TTL_MS : NaN;
}
export function isExpiredAt(row, nowMs) {
  if (!row || typeof row !== 'object') return true;
  const exp = safeGet(row, 'expires_at');
  if (exp === null || exp === undefined) return false;
  // A present-but-malformed expiry (NaN/string) must fail closed: the
  // listing is treated as expired, never publicly visible forever.
  if (typeof exp !== 'number' || !Number.isFinite(exp)) return true;
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return true;
  return exp <= nowMs;
}
/** Publicly visible = approved/active, not deleted, not past 24h expiry.
 *  The SQL carries the same predicate; this mirrors it for tests/guards. */
export function isPubliclyVisible(row, nowMs) {
  if (!row || typeof row !== 'object') return false;
  const deleted = safeGet(row, 'deleted_at');
  const isDeleted = deleted !== null && deleted !== undefined &&
    deleted !== false && deleted !== 0 && deleted !== '0' && deleted !== 'false' && deleted !== '';
  return safeGet(row, 'status') === 'active' && !isDeleted && !isExpiredAt(row, nowMs);
}

// ---------------------------------------------------------------------------
// Public projection: explicit allowlist. Phone, normalized search columns
// and moderation internals never leave through browse/detail.
// ---------------------------------------------------------------------------
// Contact secrecy: listing payloads (list/detail/search/discovery and
// every surface built on publicListing) must never carry a phone/email,
// for guests or signed-in viewers alike -- a UI gate is not secrecy.
// attrs is seller-supplied (draft publish merges custom_fields+attrs,
// incl. legacy contact_phone), so contact keys are stripped recursively
// here, at the single public projection. The only way out is the
// authenticated, audited, rate-limited reveal-contact endpoint.
export const CONTACT_ATTR_KEYS = Object.freeze([
  'contact_phone', 'contact_phone_source', 'seller_phone', 'phone',
  'phone_number', 'phone_e164', 'mobile', 'mobile_number', 'telephone',
  'tel', 'whatsapp', 'whatsapp_number', 'contact_whatsapp', 'email',
  'contact_email', 'seller_email', 'contact', 'contact_number',
  'contact_info', 'owner_phone', 'user_phone', 'cellphone', 'cell',
  'phone_no', 'mobile_no', 'whatsapp_no',
]);
// Key matching is separator/case-insensitive (phoneNumber, contactPhone,
// whats_app all match) but exact after normalization, so legitimate
// catalogue attrs like phone_brand / phone_model / phone_storage stay.
const normalizeAttrKey = (key) =>
  key.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
const CONTACT_KEY_SET = new Set(CONTACT_ATTR_KEYS.map(normalizeAttrKey));
export function stripContactAttrs(value) {
  if (Array.isArray(value)) return value.map(stripContactAttrs);
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    if (CONTACT_KEY_SET.has(normalizeAttrKey(key))) continue;
    out[key] = stripContactAttrs(entry);
  }
  return out;
}
/** Per-listing contact number stored in attrs (legacy contact_phone).
 *  Server-side only: reveal-contact returns it after auth+audit; it is
 *  stripped from every listing payload by stripContactAttrs above. */
export function contactPhoneFromAttrs(attrsJson) {
  try {
    const parsed = JSON.parse(attrsJson ?? '{}');
    if (!isPlainObject(parsed)) return null;
    for (const key of ['contact_phone', 'seller_phone', 'phone', 'whatsapp']) {
      const v = parsed[key];
      if (typeof v === 'string' && v.trim().length >= 5 && v.trim().length <= 40) {
        return v.trim();
      }
    }
  } catch { /* malformed attrs: no per-listing number */ }
  return null;
}
export function publicListing(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const get = (k) => safeGet(row, k);
  const scalar = (v) => (typeof v === 'string' ||
    (typeof v === 'number' && Number.isFinite(v))) ? v : null;
  const count = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0)
    ? Math.floor(v) : 0;
  const coord = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) &&
    v >= min && v <= max) ? Math.round(v * 1000) / 1000 : null;
  let attrs = {};
  try {
    const rawAttrs = get('attrs_json');
    const parsed = JSON.parse(typeof rawAttrs === 'string' ? rawAttrs : '{}');
    if (isPlainObject(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        if (!DANGEROUS_KEYS.has(k)) attrs[k] = v;
      }
    }
    attrs = stripContactAttrs(attrs);
  } catch {
    attrs = {};
  }
  const attrStr = (k) => {
    const v = attrs[k];
    return typeof v === 'string' && v.length > 0 && v.length <= 128 ? v : null;
  };
  const priceMinor = get('price_minor');
  const pathIds = [scalar(get('region_id')), scalar(get('city_id')),
    scalar(get('district_id'))].filter((v) => typeof v === 'string' && v);
  const pathEntry = (idKey, nameKey, enKey, levelKey) => {
    const id = scalar(get(idKey));
    const name = scalar(get(nameKey));
    if (typeof id !== 'string' || !id || typeof name !== 'string' || !name) return null;
    return {
      id, kind: scalar(get(levelKey)), level: scalar(get(levelKey)),
      name_ar: name, name_en: scalar(get(enKey)),
    };
  };
  const locationPath = [
    pathEntry('region_id', 'region_name', 'region_name_en', 'region_level'),
    pathEntry('city_id', 'city_name', 'city_name_en', 'city_level'),
    pathEntry('district_id', 'district_name', 'district_name_en', 'district_level'),
  ].filter(Boolean);
  const format = attrStr('listing_format');
  const mode = attrStr('listing_mode');
  return {
    id: scalar(get('id')),
    country_code: scalar(get('country_code')),
    seller_id: scalar(get('seller_id')),
    category_id: scalar(get('category_id')),
    city_id: scalar(get('city_id')),
    region_id: scalar(get('region_id')),
    district_id: scalar(get('district_id')),
    slug: scalar(get('slug')),
    title: scalar(get('title')),
    description: scalar(get('description')),
    price_minor: scalar(get('price_minor')),
    currency_code: scalar(get('currency_code')),
    price_type: scalar(get('price_type')),
    condition: scalar(get('condition')),
    status: scalar(get('status')),
    attrs,
    // ~110m rounding on every public surface, not just the map: exact
    // seller coordinates are a safety leak. Non-numeric/out-of-range
    // coordinates become null, never coerced or NaN.
    lat: coord(get('lat'), -90, 90),
    lng: coord(get('lng'), -180, 180),
    view_count: count(get('view_count')),
    favorite_count: count(get('favorite_count')),
    comment_count: count(get('comment_count')),
    click_count: count(get('click_count')),
    contact_hidden: truthyFlag(get('contact_hidden')),
    has_phone: truthyFlag(get('seller_has_phone')),
    published_at: scalar(get('published_at')),
    renewed_at: scalar(get('renewed_at')),
    expires_at: scalar(get('expires_at')),
    created_at: scalar(get('created_at')),
    updated_at: scalar(get('updated_at')),
    version: scalar(get('version')),
    // Legacy FastAPI contract aliases (matrix 2026-12-25: listing detail
    // missed 45 snapshot keys; web/mobile read price/custom_fields/
    // category/city/views/favorites/user_id, never price_minor/attrs).
    // Additive only: Workers-native keys above are unchanged. Taxonomy
    // slug/name fields are present only when the query joined them
    // (detail route); elsewhere they are honestly null.
    user_id: scalar(get('seller_id')),
    category: scalar(get('category_slug')),
    subcategory: scalar(get('subcategory_slug')) ?? attrStr('subcategory'),
    city: scalar(get('city_name')),
    region: scalar(get('region_name')),
    district: scalar(get('district_name')),
    price: typeof priceMinor === 'number' && Number.isFinite(priceMinor) &&
      priceMinor >= 0 ? priceMinor / 100 : null,
    currency: scalar(get('currency_code')),
    views: count(get('view_count')),
    favorites: count(get('favorite_count')),
    custom_fields: attrs,
    location_id: scalar(get('city_id')),
    location_path_ids: pathIds,
    location_path: locationPath,
    post_type: attrStr('post_type'),
    seller_type: attrStr('seller_type'),
    listing_format: format ??
      (get('price_type') === 'auction' ? 'auction' : 'standard'),
    listing_mode: mode ?? 'standard',
    ...legacyDetailKeys(row, attrs),
  };
}

// Listing-detail legacy keys derivable from the stored row + attrs
// alone (matrix 2026-12-25: detail/by-slug still missed 24 snapshot
// keys/route after the 21 aliases above). Every value is traced to
// the FastAPI backend; nothing is fabricated:
// - barter/rental_terms/short_video/defects_declaration: stored
//   verbatim in attrs_json at draft publish (groupa-routes), backend
//   doc defaults null when the mode/declaration is absent
//   (server.py create doc).
// - disclosure/disclosure_incomplete: trust_core.disclosure_block /
//   disclosure_required ported exactly (declared, never verified).
// - re_license: server._re_license_block ported exactly
//   (advertiser-declared, verified false).
// - auction_end_at: listing_format.normalize_format stores the same
//   ISO stamp in custom_fields.auction_end_at; passthrough only when
//   it parses as a date, else null (Workers create does not derive
//   an auction end, so an absent stamp stays honestly null).
// - seller_type_declared_trader: seller_filters.
//   declared_trader_materialized = bool(declared_trader_basis(attrs)).
// - seo_available_languages: server._listing_seo_languages; Workers
//   has no seo_localizations writer/store, so only the source
//   language 'ar' can honestly be claimed.
// Keys needing other tables/columns (car_file, seller_vacation,
// seller_verification, confirmed_sold_price, price_percentile,
// identifiers masked forms, condition_block, seller_type_basis,
// availability/confirmed stamps, renew_count, price_updated_at,
// saved_search_alerts_dispatched_at) stay absent until the detail
// route can select/join their real sources -- never invented here.
const DISCLOSURE_VEHICLE_EXEMPT = new Set([
  'spare_parts', 'accessories', 'car_services', 'plates',
  'car_rental', 'tires_batteries',
]);
const DISCLOSURE_PHONE_EXEMPT = new Set([
  'phone_accessories', 'phone_numbers',
]);
const DECLARED_TRADER_VALUES = new Set([
  'dealer', 'trader', 'business', 'store', 'showroom', 'company',
  '\u0645\u0639\u0631\u0636', '\u062a\u0627\u062c\u0631',
]);
const LISTED_BY_TRADER = new Set(['agent', 'developer']);
const EMPLOYER_TRADER = new Set([
  'company', 'recruitment_agency', 'government', 'startup',
]);
function legacyText(value) {
  if (typeof value === 'boolean' || value === null ||
      value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) && value !== 0 ? String(value) : '';
  }
  return typeof value === 'string' ? value.trim() : '';
}
function disclosureRequired(category, subcategory, postType) {
  if (legacyText(postType).toLowerCase() === 'request') return false;
  const cat = legacyText(category).toLowerCase();
  const sub = legacyText(subcategory).toLowerCase();
  if (cat === 'cars') return !DISCLOSURE_VEHICLE_EXEMPT.has(sub);
  if (cat === 'phones') return !DISCLOSURE_PHONE_EXEMPT.has(sub);
  return cat === 'electronics';
}
function legacyDetailKeys(row, attrs) {
  const get = (k) => safeGet(row, k);
  const objOrNull = (v) => (isPlainObject(v) ? v : null);
  const category = typeof get('category_slug') === 'string'
    ? get('category_slug') : null;
  const subcategory = typeof get('subcategory_slug') === 'string'
    ? get('subcategory_slug')
    : (typeof attrs.subcategory === 'string' ? attrs.subcategory : null);
  const declaration = objOrNull(attrs.defects_declaration);
  const required = disclosureRequired(category, subcategory,
    attrs.post_type);
  const declaredAt = typeof attrs.defects_declared_at === 'string' &&
    attrs.defects_declared_at.length <= 40
    ? attrs.defects_declared_at : null;
  let disclosure;
  if (declaration && (declaration.status === 'none_declared' ||
      declaration.status === 'has_defects')) {
    disclosure = {
      required,
      status: declaration.status,
      items: (Array.isArray(declaration.items)
        ? declaration.items : [])
        .filter(isPlainObject).slice(0, 10)
        .map((i) => ({
          code: typeof i.code === 'string' ? i.code : null,
          note: typeof i.note === 'string' ? i.note.slice(0, 300) : '',
        })),
      declared_by_seller: true,
      verified: false,
      declared_at: declaredAt,
    };
  } else {
    disclosure = {
      required,
      status: required ? 'not_declared' : 'not_required',
      items: [],
      declared_by_seller: false,
      verified: false,
      declared_at: null,
    };
  }
  const licenceNumber = legacyText(attrs.agent_license);
  const country = typeof get('country_code') === 'string'
    ? get('country_code').toUpperCase() : '';
  const reLicense = category === 'realestate' && licenceNumber ? {
    number: licenceNumber.slice(0, 128),
    type: country === 'SA' ? 'fal' : 'agent_license',
    country_code: country,
    verified: false,
    source: 'advertiser_declared',
    label_ar: country === 'SA'
      ? '\u0631\u0642\u0645 \u0641\u0627\u0644 (\u0645\u064f\u062f\u062e\u0644 \u0645\u0646 \u0627\u0644\u0645\u0639\u0644\u0646)'
      : '\u0631\u0642\u0645 \u062a\u0631\u062e\u064a\u0635 \u0627\u0644\u0648\u0633\u064a\u0637 (\u0645\u064f\u062f\u062e\u0644 \u0645\u0646 \u0627\u0644\u0645\u0639\u0644\u0646)',
    label_en: country === 'SA'
      ? 'FAL number (advertiser-declared)'
      : 'Agent licence (advertiser-declared)',
  } : null;
  const auctionEnd = typeof attrs.auction_end_at === 'string' &&
    attrs.auction_end_at.length <= 40 &&
    Number.isFinite(Date.parse(attrs.auction_end_at))
    ? attrs.auction_end_at : null;
  const seeker = legacyText(attrs.post_type).toLowerCase() === 'seeker';
  const declaredTrader =
    DECLARED_TRADER_VALUES.has(
      legacyText(attrs.seller_type).toLowerCase()) ||
    LISTED_BY_TRADER.has(legacyText(attrs.listed_by).toLowerCase()) ||
    (!seeker && (EMPLOYER_TRADER.has(
        legacyText(attrs.employer_type).toLowerCase()) ||
      legacyText(attrs.company_name) !== '')) ||
    legacyText(attrs.agent_license) !== '' ||
    legacyText(attrs.trakheesi_permit) !== '';
  return {
    barter: objOrNull(attrs.barter),
    rental_terms: objOrNull(attrs.rental_terms),
    short_video: objOrNull(attrs.short_video),
    defects_declaration: declaration,
    defects_declared_at: declaration ? declaredAt : null,
    disclosure,
    disclosure_incomplete: required && !declaration,
    re_license: reLicense,
    auction_end_at: auctionEnd,
    seller_type_declared_trader: declaredTrader,
    seo_available_languages: ['ar'],
  };
}
