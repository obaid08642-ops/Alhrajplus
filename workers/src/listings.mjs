// Phase 2 listings/search pure logic: validation, Arabic dialect synonym
// expansion, cursor pagination, lifecycle transitions, public projection.
// No Cloudflare APIs: shared by listings-routes.ts and node tests.
// Arabic literals are unicode-escaped by tooling so this file stays
// ASCII-clean like the other src/*.mjs modules.
import { normalizeArabic, tokenize, parseCountryCode, SUPPORTED_COUNTRIES } from './logic.mjs';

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

export function encodeCursor({ kind, country, sig, key, id, sort, boost }) {
  const payload = { v: 1, kind, country, sig, key, id };
  if (typeof sort === 'number') payload.sort = sort;
  // Boosted-first browse ordering: the flag is part of the keyset tuple.
  if (boost === 0 || boost === 1) payload.boost = boost;
  return b64urlEncode(JSON.stringify(payload));
}

/** Returns the cursor object or null for anything malformed/mismatched. */
export function decodeCursor(raw, { kind, country, sig }) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512) return null;
  let parsed;
  try {
    parsed = JSON.parse(b64urlDecode(raw));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  if (parsed.v !== 1 || parsed.kind !== kind) return null;
  if (parsed.country !== country || parsed.sig !== sig) return null;
  if (typeof parsed.id !== 'string' || parsed.id.length === 0) return null;
  if (typeof parsed.key !== 'number' || !Number.isFinite(parsed.key)) return null;
  if (parsed.sort !== undefined &&
      (typeof parsed.sort !== 'number' || !Number.isFinite(parsed.sort))) return null;
  if (parsed.boost !== undefined && parsed.boost !== 0 && parsed.boost !== 1) return null;
  return parsed;
}

/** Short stable signature for a filter set (not a security MAC; the country
 *  predicate in SQL is the isolation, this only stops cursor confusion). */
export function filterSignature(parts) {
  const text = parts.map((p) => String(p ?? '')).join('|');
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

export function validateListingInput(body, { partial = false } = {}) {
  const errors = [];
  const value = {};
  if (!isPlainObject(body)) return { ok: false, errors: ['body_not_object'], value };

  const has = (k) => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;

  if (has('title') || !partial) {
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (title.length < 3 || title.length > 200) errors.push('title_length');
    else value.title = title;
  }
  if (has('description') || !partial) {
    const description = body.description === undefined ? '' : body.description;
    if (typeof description !== 'string' || description.length > 5000) {
      errors.push('description_length');
    } else value.description = description.trim();
  }
  for (const field of ['category_id', 'city_id']) {
    if (has(field) || !partial) {
      const v = body[field];
      if (typeof v !== 'string' || v.trim().length === 0 || v.length > 128) {
        errors.push(field + '_required');
      } else value[field] = v.trim();
    }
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
    if (!isPlainObject(body.attrs) || Object.keys(body.attrs).length > 50 ||
        JSON.stringify(body.attrs).length > 8192) {
      errors.push('attrs_invalid');
    } else value.attrs = body.attrs;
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
  const rule = OWNER_TRANSITIONS[action];
  return rule && rule.from.includes(status) ? rule.to : null;
}
export function moderatorTransition(status, decision) {
  const rule = MODERATOR_TRANSITIONS[decision];
  return rule && rule.from.includes(status) ? rule.to : null;
}
export function isEditableStatus(status) {
  return ['draft', 'pending_review', 'active', 'paused', 'expired', 'rejected'].includes(status);
}
/** Editing title/description/category/city of a live listing re-moderates
 *  (bait-and-switch guard); other edits keep the current status. */
export function statusAfterEdit(status, changedFields) {
  if (status === 'rejected' || status === 'expired') return 'pending_review';
  if (status === 'active' &&
      changedFields.some((f) =>
        ['title', 'description', 'category_id', 'city_id'].includes(f))) {
    return 'pending_review';
  }
  return status;
}
export function nextExpiryMs(nowMs) {
  return nowMs + LISTING_TTL_MS;
}
export function isExpiredAt(row, nowMs) {
  return row.expires_at !== null && row.expires_at !== undefined && row.expires_at <= nowMs;
}
/** Publicly visible = approved/active, not deleted, not past 24h expiry.
 *  The SQL carries the same predicate; this mirrors it for tests/guards. */
export function isPubliclyVisible(row, nowMs) {
  return row.status === 'active' && !row.deleted_at && !isExpiredAt(row, nowMs);
}

// ---------------------------------------------------------------------------
// Public projection: explicit allowlist. Phone, normalized search columns
// and moderation internals never leave through browse/detail.
// ---------------------------------------------------------------------------
export function publicListing(row) {
  let attrs = {};
  try {
    const parsed = JSON.parse(row.attrs_json ?? '{}');
    if (isPlainObject(parsed)) attrs = parsed;
  } catch {
    attrs = {};
  }
  return {
    id: row.id,
    country_code: row.country_code,
    seller_id: row.seller_id,
    category_id: row.category_id,
    city_id: row.city_id,
    slug: row.slug ?? null,
    title: row.title,
    description: row.description,
    price_minor: row.price_minor,
    currency_code: row.currency_code,
    price_type: row.price_type,
    condition: row.condition ?? null,
    status: row.status,
    attrs,
    // ~110m rounding on every public surface, not just the map: exact
    // seller coordinates are a safety leak.
    lat: row.lat === null || row.lat === undefined ? null : Math.round(row.lat * 1000) / 1000,
    lng: row.lng === null || row.lng === undefined ? null : Math.round(row.lng * 1000) / 1000,
    view_count: row.view_count ?? 0,
    favorite_count: row.favorite_count ?? 0,
    comment_count: row.comment_count ?? 0,
    click_count: row.click_count ?? 0,
    contact_hidden: Boolean(row.contact_hidden),
    has_phone: Boolean(row.seller_has_phone),
    published_at: row.published_at ?? null,
    renewed_at: row.renewed_at ?? null,
    expires_at: row.expires_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    version: row.version,
  };
}
