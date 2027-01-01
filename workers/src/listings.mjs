// Phase 2 listings/search pure logic: validation, Arabic dialect synonym
// expansion, cursor pagination, lifecycle transitions, public projection.
// No Cloudflare APIs: shared by listings-routes.ts and node tests.
// Arabic literals are unicode-escaped by tooling so this file stays
// ASCII-clean like the other src/*.mjs modules.
import { normalizeArabic, tokenize, parseCountryCode, SUPPORTED_COUNTRIES } from './logic.mjs';
import {
  LEGACY_VALUE_ALIASES, OPTION_LABEL_KEYS,
} from './legacy-value-aliases.mjs';
import { minorToMajor } from './currency.mjs';
import { captionsFromAttrs } from './captions.mjs';
import { fieldBelongsToSubcategory } from './taxonomy-scope.mjs';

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
  const { kind, country, sig, key, id, sort, boost, fq, tie } = input;
  for (const v of [kind, country, sig]) {
    if (typeof v !== 'string' || v.length === 0 || v.length > 64) return null;
  }
  if (typeof key !== 'number' || !Number.isFinite(key) || Math.abs(key) > 1e15) return null;
  if (typeof id !== 'string' || id.length === 0 || id.length > 128) return null;
  if (sort !== undefined && (typeof sort !== 'number' || !Number.isFinite(sort))) return null;
  if (boost !== undefined &&
      !(typeof boost === 'number' && Number.isInteger(boost) &&
        boost >= 0 && boost <= 10)) return null;
  // S14 fuzzy correction: the corrected query travels in the cursor so
  // page 2+ pages the corrected result set, never the empty exact one.
  if (fq !== undefined &&
      !(typeof fq === 'string' && fq.length >= 1 && fq.length <= 200)) {
    return null;
  }
  // Relevance tie-break score (proximity/trust/popularity bucket,
  // listings-routes rel_tie): part of the keyset tuple in relevance
  // mode only, bounded so a forged cursor cannot widen the tuple.
  if (tie !== undefined &&
      !(typeof tie === 'number' && Number.isInteger(tie) &&
        tie >= 0 && tie <= 999)) return null;
  const payload = { v: 1, kind, country, sig, key, id };
  if (typeof fq === 'string') payload.fq = fq;
  if (typeof sort === 'number') payload.sort = sort;
  // Earned-upgrade strength is part of the keyset tuple: upgraded
  // listings rank first (transparently, with a badge) until expiry.
  if (typeof boost === 'number') payload.boost = boost;
  if (typeof tie === 'number') payload.tie = tie;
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
  if (parsed.boost !== undefined &&
      !(typeof parsed.boost === 'number' && Number.isInteger(parsed.boost) &&
        parsed.boost >= 0 && parsed.boost <= 10)) return null;
  if (parsed.fq !== undefined &&
      !(typeof parsed.fq === 'string' && parsed.fq.length >= 1 &&
        parsed.fq.length <= 200)) return null;
  if (parsed.tie !== undefined &&
      !(typeof parsed.tie === 'number' && Number.isInteger(parsed.tie) &&
        parsed.tie >= 0 && parsed.tie <= 999)) return null;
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
const PRICE_TYPES = ['fixed', 'negotiable', 'free', 'on_request', 'auction'];
const CONDITIONS = ['new', 'used', 'refurbished'];
// Taxonomy condition keys (attrs.condition, the posting picker) ->
// listings.condition column vocabulary (search condition filter +
// facets). Posting clients send only attrs.condition, so without
// this derivation the column stayed NULL and the condition
// filter/facet never matched a posted listing.
const CONDITION_BUCKETS = {
  new: 'new', new_sealed: 'new', new_with_tags: 'new',
  refurbished: 'refurbished',
  used: 'used', like_new: 'used', excellent: 'used',
  very_good: 'used', good: 'used', damaged: 'used',
  needs_repair: 'used', antique: 'used', for_parts: 'used',
};
export function deriveListingCondition(attrsCondition) {
  if (typeof attrsCondition !== 'string') return null;
  const text = attrsCondition.trim();
  if (!text) return null;
  const legacy = legacyValueAliasTarget('condition', text);
  const key = (typeof legacy === 'string' ? legacy : text)
    .trim().toLowerCase();
  return CONDITION_BUCKETS[key] ?? null;
}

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
    if (!PRICE_TYPES.includes(priceType)) errors.push('price_type_invalid');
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
  // Posting pickers write attrs.condition; the search condition
  // filter/facets read the listings.condition column. Derive the
  // column from the same taxonomy value when no explicit top-level
  // condition was sent, so the two can never disagree.
  if (!has('condition') && isPlainObject(value.attrs)) {
    const derived = deriveListingCondition(value.attrs.condition);
    if (derived) value.condition = derived;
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
  // Unified relist (2026-12-31): one owner verb for bringing a
  // finished listing back, exactly the republish transition and
  // pipeline. Hidden (moderation) and active listings cannot
  // relist: hidden goes through appeal, active through renew/copy.
  relist: { from: ['expired', 'sold', 'paused', 'rejected'], to: 'pending_review' },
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
// Renew gate (2026-12-29, S06): the model is free listings renewed
// every 24h for everyone equally — that equal, transparent recency
// bump is the only visibility mechanism; there is no featured/boost
// distinction, paid or earned. Renew /
// resume / scheduled-renew used to restamp sort_at on EVERY call, so
// a bot renewing (or pause/resume cycling, or scheduling renews
// minutes apart) kept a listing pinned at the top for free forever.
// One bump per 24h window anchored at the last sort_at stamp
// (publish / approve / renew all stamp it). An expired listing is
// always due; a legacy row with no usable sort_at is due once and
// gets stamped. A future sort_at fails closed (no bump) until the
// expiry passes, which then makes it due.
export function renewGate(row, nowMs) {
  if (!row || typeof row !== 'object' ||
      typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
    return { due: false, next_renew_at: null };
  }
  if (safeGet(row, 'status') === 'expired' || isExpiredAt(row, nowMs)) {
    return { due: true, next_renew_at: nowMs };
  }
  const sortAt = safeGet(row, 'sort_at');
  if (typeof sortAt !== 'number' || !Number.isFinite(sortAt) || sortAt <= 0) {
    return { due: true, next_renew_at: nowMs };
  }
  const next = sortAt + LISTING_TTL_MS;
  return { due: nowMs >= next, next_renew_at: next };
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
    // Captions are projected sanitized (captions.mjs): a legacy or
    // hand-edited attrs row can never push a non-.vtt / credentialed
    // URL into a player's <track> or the mobile overlay fetch.
    const caps = captionsFromAttrs(attrs);
    if (caps.video_captions.length) attrs.video_captions = caps.video_captions;
    else delete attrs.video_captions;
    if (caps.captions_url) attrs.captions_url = caps.captions_url;
    else delete attrs.captions_url;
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
    // S17 archive: stored status stays a non-public lifecycle state
    // ('paused') so every public predicate excludes it unchanged;
    // archived_at is the archive marker and the projection names it.
    status: typeof get('archived_at') === 'number' &&
      Number.isFinite(get('archived_at')) ? 'archived'
      : scalar(get('status')),
    is_archived: typeof get('archived_at') === 'number' &&
      Number.isFinite(get('archived_at')),
    archived_at: scalar(get('archived_at')),
    attrs,
    captions_url: attrs.captions_url ?? null,
    video_captions: attrs.video_captions ?? [],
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
    // Card freshness parity (watch-2257): backend cards project
    // availability_confirmed_at and stamp confirmed_available_at
    // fresh-only (<=14 days, active, unexpired, never future;
    // detail already did, browse/similar/mine never selected
    // the 0010 column). Emitted only when the row carries the
    // column: unselected callers keep both keys absent
    // (unknown), never a fabricated null.
    ...('availability_confirmed_at' in row ? {
      availability_confirmed_at:
        isoOrNull(get('availability_confirmed_at')),
      confirmed_available_at: confirmedAvailableAt({
        status: get('status'), expires_at: get('expires_at'),
        availability_confirmed_at:
          get('availability_confirmed_at') ?? null,
        is_demo: get('is_demo') ?? 0,
      }, Date.now()),
    } : {}),
    // Earned-upgrade badge: is_boosted only while a referral-coin
    // upgrade is live (boost_kind set by the spend path and
    // boosted_until in the future). Legacy markers never badge.
    ...(('boosted_until' in row || 'boost_kind' in row) ? (() => {
      const until = get('boosted_until');
      const kind = get('boost_kind');
      const live = (kind === 'boost' || kind === 'feature') &&
        typeof until === 'number' && Number.isFinite(until) &&
        until > Date.now();
      return {
        is_boosted: live,
        boost_kind: live ? kind : null,
        boosted_until: live ? new Date(until).toISOString() : null,
        boost_badge: live ? {
          kind, label_key: 'earned_upgrade', earned_only: true,
          until: new Date(until).toISOString(),
        } : null,
      };
    })() : {}),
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
    price: minorToMajor(priceMinor, scalar(get('currency_code')) ??
      scalar(get('country_code'))),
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

/**
 * Card view (`?view=card` on browse/search, perf audit 2026-12-30):
 * the same publicListing object minus the bytes a grid card never
 * renders. Measured on a representative row: the full projection is
 * ~3.9KB/item (94KB per 24-item page) because `attrs` and
 * `custom_fields` serialize the identical object twice, the full
 * description (cards clamp to 2 lines) rides every row, and the
 * image URL list repeats inside custom_fields. Card view keeps
 * every scalar/alias key clients read, keeps custom_fields (minus
 * its media arrays), caps description at an excerpt, and keeps only
 * the cover image while preserving image_count. Opt-in only: the
 * default browse contract is byte-identical to before.
 */
export function slimCardListing(item) {
  if (!isPlainObject(item)) return item;
  const out = { ...item };
  delete out.attrs;
  if (typeof out.description === 'string' && out.description.length > 280) {
    out.description = out.description.slice(0, 280);
    out.description_truncated = true;
  }
  if (Array.isArray(out.images)) {
    if (typeof out.image_count !== 'number') {
      out.image_count = out.images.length;
    }
    out.images = out.images.slice(0, 1);
  }
  if (isPlainObject(out.custom_fields)) {
    const cf = { ...out.custom_fields };
    delete cf.images;
    delete cf.videos;
    out.custom_fields = cf;
  }
  return out;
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
// Keys needing other tables/columns are attached by the detail
// route from their real sources (helpers at the end of this file);
// price_percentile, identifiers and saved_search_alerts_dispatched_at
// are attached by the detail route from migration 0037 columns
// (helpers at the end of this file) -- never invented here.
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
// Exported for the risk-signal computation in listings-routes
// (trust_core.disclosure_required, same port as detail).
export function disclosureRequired(category, subcategory, postType) {
  if (legacyText(postType).toLowerCase() === 'request') return false;
  const cat = legacyText(category).toLowerCase();
  const sub = legacyText(subcategory).toLowerCase();
  if (cat === 'cars') return !DISCLOSURE_VEHICLE_EXEMPT.has(sub);
  if (cat === 'phones') return !DISCLOSURE_PHONE_EXEMPT.has(sub);
  return cat === 'electronics';
}
// trust_core.compute_risk exact port: weights, thresholds
// (medium >= 35, high >= 60), price ratios (far-below <= 0.55,
// below <= 0.75), repeated >= 2, score capped at 100, reason
// order price/photo/identifier/new-account/contact/repeated/
// disclosure/reused. Weights stay internal to this function;
// only reason codes leave it. Completeness gate (workers
// honesty law, stricter than backend where every signal is
// always a bool): every required signal must be genuinely
// observed -- the six booleans plus an integer
// repeated_identical_count -- or the result is null (not
// derived), never a fabricated clean score from a partial
// set. price_ratio is the one optional input: absent/null is
// backend None (no comparable sample cleared the gate); a
// present-but-invalid ratio is corrupt input, also null.
const RISK_WEIGHTS = {
  price_far_below_market: 35,
  price_below_market: 20,
  duplicate_photo_other_seller: 45,
  duplicate_identifier_other_seller: 50,
  new_account_high_value: 20,
  contact_in_description: 15,
  repeated_identical_listings: 20,
  missing_defect_disclosure: 15,
  reused_photo_within_listing: 10,
};
export function computeRisk(signals) {
  if (!isPlainObject(signals)) return null;
  const boolKeys = [
    'duplicate_photo_other_seller',
    'duplicate_identifier_other_seller',
    'new_account_high_value',
    'contact_in_description',
    'missing_defect_disclosure',
    'reused_photo_within_listing',
  ];
  for (const key of boolKeys) {
    if (typeof signals[key] !== 'boolean') return null;
  }
  const repeated = signals.repeated_identical_count;
  if (!Number.isInteger(repeated) || repeated < 0) return null;
  const ratio = signals.price_ratio;
  if (ratio !== undefined && ratio !== null &&
      (typeof ratio !== 'number' || !Number.isFinite(ratio) ||
       ratio <= 0)) return null;
  const reasons = [];
  const add = (code) => reasons.push({ code });
  if (typeof ratio === 'number') {
    if (ratio <= 0.55) add('price_far_below_market');
    else if (ratio <= 0.75) add('price_below_market');
  }
  if (signals.duplicate_photo_other_seller) {
    add('duplicate_photo_other_seller');
  }
  if (signals.duplicate_identifier_other_seller) {
    add('duplicate_identifier_other_seller');
  }
  if (signals.new_account_high_value) {
    add('new_account_high_value');
  }
  if (signals.contact_in_description) {
    add('contact_in_description');
  }
  if (repeated >= 2) add('repeated_identical_listings');
  if (signals.missing_defect_disclosure) {
    add('missing_defect_disclosure');
  }
  if (signals.reused_photo_within_listing) {
    add('reused_photo_within_listing');
  }
  const score = Math.min(100, reasons.reduce(
    (sum, r) => sum + RISK_WEIGHTS[r.code], 0));
  const level = score >= 60 ? 'high'
    : score >= 35 ? 'medium' : 'low';
  return {
    score, level, reasons,
    routes_to_review: score >= 60,
  };
}
// Backend _risk_public_summary (owner/preview): score + level +
// reason codes + routes_to_review, never weights, never the
// other seller's listing ids. Sanitized like the admin surface:
// only a consistent stored triple (int score 0..100, level
// matching the 35/60 thresholds, known codes only) is exposed;
// anything else -- not derived yet, corrupt, inconsistent --
// reads score/level/routes_to_review null with no reasons,
// never a fabricated clean 0/low/false. same_seller_photo_
// reuse (backend result branch, server.py 8533-8535) rides
// only when genuinely observed (strict boolean from the
// photo-signal gate); unobserved/corrupt omits the key,
// never a fabricated false. It is never penalized: no
// weight and no reason code in computeRisk.
export function riskPublicSummary(score, level, reasonsJson,
    sameSellerPhotoReuse) {
  const none = { score: null, level: null, reasons: [],
    routes_to_review: null };
  const withReuse = (summary) => {
    if (typeof sameSellerPhotoReuse === 'boolean') {
      summary.same_seller_photo_reuse = sameSellerPhotoReuse;
    }
    return summary;
  };
  if (!Number.isInteger(score) || score < 0 || score > 100 ||
      typeof reasonsJson !== 'string' ||
      reasonsJson.length > 1024) return withReuse(none);
  const wantLevel = score >= 60 ? 'high'
    : score >= 35 ? 'medium' : 'low';
  if (level !== wantLevel) return withReuse(none);
  let codes;
  try { codes = JSON.parse(reasonsJson); } catch {
    return withReuse(none);
  }
  if (!Array.isArray(codes) || codes.length > 9 ||
      !codes.every((c) => typeof c === 'string' &&
        Object.hasOwn(RISK_WEIGHTS, c))) return withReuse(none);
  return withReuse({
    score, level,
    reasons: codes.map((code) => ({ code })),
    routes_to_review: level === 'high',
  });
}
// Backend moderation_flags law (server.py create/edit): a
// derived high score appends 'risk_high' plus one
// 'risk:<code>' per reason and holds the listing pending;
// a falling score never auto-approves a held listing.
// Workers store the flags in 0042 moderation_flags_json
// (NULL = never computed). Sanitized like every risk
// surface: only bounded flag tokens survive; corrupt or
// oversized JSON reads null (unknown), never a fabricated
// clean []. Flags are admin-only: they never enter
// publicListing or the owner risk_summary shape.
const MODERATION_FLAG_RE = /^[a-z0-9][a-z0-9_:\-]{0,63}$/;
const FLAG_CONTROL_RE = /[\u0000-\u001f\u007f]/;
// Deterministic content flags (S08-A, content-flags.mjs) carry
// the matched word verbatim: banned_word:<Arabic> must survive
// every sanitizer, or a stored hold reads corrupt (null) and
// admin approve / resume logic silently leaves it in place.
// Same acceptance rule as content-flags sanitizeStoredFlags.
function isModerationFlagToken(f) {
  return typeof f === 'string' && f.length >= 1 &&
    f.length <= 100 && !FLAG_CONTROL_RE.test(f) &&
    f !== 'banned_word:' &&
    (MODERATION_FLAG_RE.test(f) || f.startsWith('banned_word:'));
}
export function sanitizeModerationFlags(flagsJson) {
  if (typeof flagsJson !== 'string' || flagsJson.length > 4096) {
    return null;
  }
  let parsed;
  try { parsed = JSON.parse(flagsJson); } catch { return null; }
  if (!Array.isArray(parsed) || parsed.length > 32 ||
      !parsed.every(isModerationFlagToken)) return null;
  return [...new Set(parsed)];
}
// Flags a derived triple routes with: null when the triple
// is not derived / corrupt / inconsistent (never routes),
// [] for a consistent low/medium, backend flag list for a
// consistent high (score >= 60 units, level and known
// reason codes agreeing -- riskPublicSummary law).
export function riskModerationFlags(score, level, reasonsJson) {
  const summary = riskPublicSummary(score, level, reasonsJson);
  if (summary.routes_to_review === null) return null;
  if (!summary.routes_to_review) return [];
  return ['risk_high',
    ...summary.reasons.map((r) => `risk:${r.code}`)];
}
export function mergeModerationFlags(existingJson, added) {
  const existing = sanitizeModerationFlags(existingJson) ?? [];
  const merged = [...existing];
  for (const flag of Array.isArray(added) ? added : []) {
    if (isModerationFlagToken(flag) &&
        !merged.includes(flag)) merged.push(flag);
  }
  if (merged.length > 32) {
    // Overflow keeps routing flags (risk_high + deterministic
    // content flags) ahead of provenance tokens.
    const routing = merged.filter((f) => f === 'risk_high' ||
      f === 'external_link' || f === 'bank_request' ||
      f === 'offsite_contact' || f.startsWith('banned_word:'));
    const rest = merged.filter((f) => !routing.includes(f));
    return [...routing, ...rest].slice(0, 32);
  }
  return merged;
}
// Admin approve clears the risk routing record (other flags
// preserved); corrupt flags read null so callers leave the
// column untouched instead of silently wiping unknowns.
export function withoutRiskFlags(existingJson) {
  const existing = sanitizeModerationFlags(existingJson);
  if (existing === null) return null;
  return existing.filter((f) => f !== 'risk_high' &&
    !f.startsWith('risk:'));
}
export function hasRiskHoldFlag(flagsJson) {
  const flags = sanitizeModerationFlags(flagsJson);
  return flags !== null && flags.includes('risk_high');
}
// Pending hold: every publishable status routes to review;
// a draft stays draft (not public; publish re-derives and
// routes to pending_review by the existing transition).
export function statusAfterRiskHold(status, held) {
  return held && status !== 'draft' ? 'pending_review' : status;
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

// ---------------------------------------------------------------------------
// Listing-detail join keys (matrix 2026-12-25: the 13 keys/route left
// after the 11 attrs-derivable keys above). Pure ports of the FastAPI
// backend; the detail route supplies the joined rows, nothing here
// invents a value a table does not hold:
// - availability_confirmed_at / confirmed_available_at: listings
//   column (migration 0010) + seller_ops.confirmed_available_at
//   (fresh <= 14 days, active, unexpired, not demo; stale = null).
// - seller_vacation: user_vacation_modes (0009) +
//   adjacent_features.vacation_active (active and ends_at future).
// - seller_verification: trust_lifecycle.verification_block +
//   trust_sweep.verification_levels over the D1 stamps that exist
//   (phone/email/identity/licence verified_at). D1 stores no
//   identity expiry/method or licence declaration, so those fields
//   are honestly null and the licence level is verified|missing
//   only (never 'declared' without a declaration store); a missing
//   identity expiry keeps counting, the backend legacy rule.
// - confirmed_sold_price: deal_confirmations (0015), both parties'
//   consent_public true, sold listings only (server._attach_
//   adjacent_detail); final_price_minor / 100 like listing price.
// - car_file: car_files.trust_summary_for_listing + summary over
//   user_cars/user_car_records (0009), owner+country fenced by the
//   route query. D1 stores only the share-token HASH, so share is
//   always null here -- the raw token is never fabricated.
// - condition_block: decision_numbers.condition_block ported exact,
//   incl. taxonomy LEGACY_VALUE_ALIASES/AR overrides and the
//   field->categories scoping; unknown category slug = unscoped
//   (backend legacy rule). Detail attaches it only when items
//   exist, exactly like server._attach_decision_blocks.
// - seller_type_basis: seller_filters.classify_seller_type --
//   declared (attrs) + declared_licence + account (profile_json
//   account_type/seller_type/type) + storefront (user_storefronts
//   name + description/logo/cover/hours) + active_volume (>= 10
//   active public listings in the country).
// renew_count / price_updated_at gain real columns + write paths
// in migration 0036; price_percentile / identifiers /
// saved_search_alerts_dispatched_at gain columns + writers in
// migration 0037 (helpers at the end of this file).
export function isoOrNull(ms) {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0
    ? new Date(ms).toISOString() : null;
}
const RECONFIRM_AFTER_MS = 14 * 24 * 60 * 60 * 1000;
export function confirmedAvailableAt(row, nowMs) {
  if (!isPlainObject(row) || row.status !== 'active') return null;
  if (row.is_demo === 1 || row.is_demo === true) return null;
  const expires = row.expires_at;
  if (typeof expires === 'number' && Number.isFinite(expires) &&
      expires <= nowMs) return null;
  const confirmed = row.availability_confirmed_at;
  if (typeof confirmed !== 'number' || !Number.isFinite(confirmed) ||
      confirmed <= 0 || confirmed > nowMs) return null;
  if (nowMs - confirmed > RECONFIRM_AFTER_MS) return null;
  return new Date(confirmed).toISOString();
}
export function sellerVacationBlock(record, nowMs) {
  if (!isPlainObject(record)) return null;
  const active = record.active === 1 || record.active === true;
  const ends = record.ends_at;
  if (!active || typeof ends !== 'number' || !Number.isFinite(ends) ||
      ends <= nowMs) return null;
  return {
    ends_at: new Date(ends).toISOString(),
    message: typeof record.message === 'string'
      ? record.message.slice(0, 500) : '',
  };
}
export function sellerVerificationBlock(seller) {
  const s = isPlainObject(seller) ? seller : {};
  const stamp = (v) => (typeof v === 'number' && Number.isFinite(v) &&
    v > 0 ? v : null);
  const phoneAt = stamp(s.phone_verified_at);
  const emailAt = stamp(s.email_verified_at);
  const identityAt = stamp(s.identity_verified_at);
  const licenceAt = stamp(s.licence_verified_at);
  const level = (key, status, verifiedAt, basis, extra) => ({
    key, status,
    verified_at: isoOrNull(verifiedAt),
    expires_at: null, basis, ...(extra ?? {}),
  });
  const levels = [
    level('phone', phoneAt ? 'verified' : 'missing', phoneAt,
      phoneAt ? 'otp' : null),
    level('email', emailAt ? 'verified' : 'missing', emailAt,
      emailAt ? 'email_link' : null),
    level('identity', identityAt ? 'verified' : 'missing', identityAt,
      null),
    level('licence', licenceAt ? 'verified' : 'missing', licenceAt,
      licenceAt ? 'admin_review' : null,
      { licence_type: null, number_masked: null, country_code: null }),
  ];
  const tier = licenceAt ? 'licence'
    : identityAt ? 'identity' : phoneAt ? 'contact' : 'none';
  return {
    tier,
    tier_level: { none: 0, contact: 1, identity: 2, licence: 3 }[tier],
    levels,
    phone_verified: Boolean(phoneAt),
    email_verified: Boolean(emailAt),
    identity_verified: Boolean(identityAt),
    identity_expired: false,
    identity_verified_at: isoOrNull(identityAt),
    identity_expires_at: null,
    identity_method: null,
  };
}
export function confirmedSoldPrice(deal) {
  if (!isPlainObject(deal) || deal.status !== 'confirmed') return null;
  let consent = deal.consent;
  if (typeof deal.consent_json === 'string') {
    try { consent = JSON.parse(deal.consent_json); } catch { consent = null; }
  }
  if (!isPlainObject(consent)) return null;
  const parties = [deal.seller_id, deal.buyer_id];
  if (parties.some((p) => typeof p !== 'string' || !p) ||
      parties[0] === parties[1]) return null;
  if (!parties.every((p) => consent[p] === true)) return null;
  const minor = deal.final_price_minor;
  if (typeof minor !== 'number' || !Number.isFinite(minor) ||
      minor <= 0) return null;
  return {
    price: minorToMajor(minor, typeof deal.currency_code === 'string'
      ? deal.currency_code : deal.country_code),
    currency_code: typeof deal.currency_code === 'string' &&
      /^[A-Z]{3}$/.test(deal.currency_code) ? deal.currency_code : null,
    confirmed_at: isoOrNull(deal.confirmed_at),
    basis: 'both_parties_confirmed',
  };
}
const CAR_DOCUMENT_KEYS = ['registration', 'inspection', 'insurance'];
const CAR_REMINDER_WINDOW_DAYS = 30;
function carDocumentStatus(documents, nowMs) {
  const docs = isPlainObject(documents) ? documents : {};
  const today = new Date(nowMs);
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(),
    today.getUTCDate());
  const out = {};
  for (const key of CAR_DOCUMENT_KEYS) {
    const entry = docs[key];
    const raw = isPlainObject(entry) ? entry.expiry : entry;
    const m = typeof raw === 'string'
      ? /^(\d{4})-(\d{2})-(\d{2})/.exec(raw.trim()) : null;
    const expiryMs = m
      ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
    if (!Number.isFinite(expiryMs)) {
      out[key] = { expiry: null, status: 'unknown', days_left: null };
      continue;
    }
    const days = Math.round((expiryMs - todayUtc) / 86400000);
    out[key] = {
      expiry: new Date(expiryMs).toISOString().slice(0, 10),
      status: days < 0 ? 'expired'
        : days <= CAR_REMINDER_WINDOW_DAYS ? 'expiring' : 'valid',
      days_left: days,
    };
  }
  return out;
}
export function carFileSummary(car, records, nowMs) {
  if (!isPlainObject(car)) return null;
  const rows = (Array.isArray(records) ? records : [])
    .filter(isPlainObject);
  const services = rows.filter(
    (r) => r.kind === 'service' || r.kind === 'repair');
  const accidents = rows.filter((r) => r.kind === 'accident');
  const serviceDates = services
    .map((r) => r.record_date ?? r.date)
    .filter((d) => typeof d === 'string' && d.length >= 10)
    .sort();
  let documents = car.documents;
  if (typeof car.documents_json === 'string') {
    try { documents = JSON.parse(car.documents_json); }
    catch { documents = {}; }
  }
  const docs = carDocumentStatus(documents, nowMs);
  const str = (v, max) => (typeof v === 'string' && v
    ? v.slice(0, max) : null);
  return {
    owner_reported: true,
    records_count: rows.length,
    service_records_count: services.length,
    accidents_count: accidents.length,
    accident_history: accidents.some((r) => r.severity === 'major')
      ? 'major' : accidents.length ? 'minor' : 'none',
    last_service_date: serviceDates.length
      ? serviceDates[serviceDates.length - 1].slice(0, 10) : null,
    documents: Object.fromEntries(CAR_DOCUMENT_KEYS.map((k) => [k, {
      status: docs[k].status, expiry: docs[k].expiry,
    }])),
    mileage_km: typeof car.mileage_km === 'number' &&
      Number.isFinite(car.mileage_km) ? car.mileage_km : null,
    car: {
      brand: str(car.brand, 80), model: str(car.model, 80),
      trim: str(car.trim, 80),
      year: typeof car.year === 'number' && Number.isFinite(car.year)
        ? car.year : null,
    },
    // Raw share token is never stored in D1 (hash only): no token
    // can honestly be handed out from the detail payload.
    share: null,
  };
}
export function declaredTraderBasis(attrs) {
  const a = isPlainObject(attrs) ? attrs : {};
  const basis = [];
  const seeker = legacyText(a.post_type).toLowerCase() === 'seeker';
  if (DECLARED_TRADER_VALUES.has(legacyText(a.seller_type).toLowerCase()) ||
      LISTED_BY_TRADER.has(legacyText(a.listed_by).toLowerCase()) ||
      (!seeker && (EMPLOYER_TRADER.has(
          legacyText(a.employer_type).toLowerCase()) ||
        legacyText(a.company_name) !== ''))) {
    basis.push('declared');
  }
  if (legacyText(a.agent_license) !== '' ||
      legacyText(a.trakheesi_permit) !== '') {
    basis.push('declared_licence');
  }
  return basis;
}
const TRADER_ACTIVE_LISTING_THRESHOLD = 10;
export function sellerTypeBasis(attrs, seller, activeCount) {
  const basis = declaredTraderBasis(attrs);
  const s = isPlainObject(seller) ? seller : {};
  let profile = s.profile;
  if (typeof s.profile_json === 'string') {
    try { profile = JSON.parse(s.profile_json); } catch { profile = null; }
  }
  const p = isPlainObject(profile) ? profile : {};
  for (const key of ['account_type', 'seller_type', 'type']) {
    if (DECLARED_TRADER_VALUES.has(legacyText(p[key]).toLowerCase())) {
      basis.push('account');
      break;
    }
  }
  const store = isPlainObject(s.storefront) ? s.storefront : {};
  let hours = store.business_hours;
  if (typeof store.business_hours_json === 'string') {
    try { hours = JSON.parse(store.business_hours_json); }
    catch { hours = null; }
  }
  const hoursSet = isPlainObject(hours) && Object.values(hours).some(
    (v) => legacyText(v) !== '' ||
      ((Array.isArray(v) || isPlainObject(v)) &&
        Object.values(v).some((x) => legacyText(x) !== '')));
  const configured = legacyText(store.store_description) !== '' ||
    legacyText(store.store_logo) !== '' ||
    legacyText(store.store_cover) !== '' || hoursSet;
  if (legacyText(store.store_name) !== '' && configured) {
    basis.push('storefront');
  }
  const count = typeof activeCount === 'number' &&
    Number.isFinite(activeCount) ? Math.trunc(activeCount) : 0;
  if (count >= TRADER_ACTIVE_LISTING_THRESHOLD) {
    basis.push('active_volume');
  }
  return basis;
}
const CONDITION_SIGNALS = {
  condition: {
    new: ['good', 2], new_sealed: ['good', 2], like_new: ['good', 2],
    excellent: ['good', 2], new_with_tags: ['good', 1],
    very_good: ['good', 1], good: ['good', 1], used: ['neutral', 0],
    antique: ['neutral', 0], collectors: ['neutral', 0],
    needs_renovation: ['warn', -1], needs_restoration: ['warn', -1],
    needs_repair: ['bad', -2], damaged: ['bad', -2],
    for_parts: ['bad', -2], for_demolition: ['bad', -2],
  },
  paint_status: {
    factory_paint: ['good', 2], exterior_respray: ['warn', -1],
    interior_respray: ['bad', -2], bodywork: ['bad', -2],
  },
  accident_history: {
    none: ['good', 2], minor: ['warn', -1], major: ['bad', -2],
    unknown: ['neutral', null],
  },
  inspection_status: {
    recent: ['good', 2], expired: ['warn', -1],
    needs_renewal: ['warn', -1], none: ['warn', -1],
  },
  repair_history: {
    never: ['good', 2], repaired: ['warn', -1],
    unknown: ['neutral', null],
  },
  warranty: {
    active: ['good', 2], agent_warranty: ['good', 2],
    store: ['good', 1], local_warranty: ['good', 1],
    international_warranty: ['good', 1], uae_warranty: ['good', 1],
    expired: ['warn', -1], none: ['neutral', 0],
  },
  service_history: {
    documented: ['good', 2], partial: ['neutral', 0],
    none: ['warn', -1],
  },
  finishing_level: {
    ultra_lux: ['good', 2], super_lux: ['good', 2], lux: ['good', 1],
    full_finished: ['good', 1], semi_finished: ['neutral', 0],
    plaster: ['warn', -1], red_brick: ['warn', -1],
  },
  health_status: {
    healthy: ['good', 2], vaccinated_full: ['good', 2],
    vaccinated_partial: ['neutral', 0], pregnant: ['neutral', 0],
    under_treatment: ['warn', -1], not_vaccinated: ['warn', -1],
  },
};
const CONDITION_ORDER = [
  'condition', 'paint_status', 'accident_history', 'inspection_status',
  'repair_history', 'battery_health', 'warranty', 'service_history',
  'finishing_level', 'health_status',
];
const CONDITION_FIELD_CATEGORIES = {
  condition: ['all', 'auctions', 'beauty_health', 'books', 'cars',
    'electronics', 'equipment', 'furniture', 'games', 'garden', 'kids',
    'personal', 'phones', 'realestate', 'sports'],
  paint_status: ['cars'],
  accident_history: ['cars'],
  inspection_status: ['cars'],
  repair_history: ['phones'],
  battery_health: ['phones'],
  warranty: ['cars', 'electronics', 'phones'],
  service_history: ['cars'],
  finishing_level: ['realestate'],
  health_status: ['livestock'],
};
const TAXONOMY_CATEGORIES = new Set([
  'all', 'auctions', 'beauty_health', 'books', 'business', 'cars',
  'electronics', 'equipment', 'food', 'furniture', 'games', 'garden',
  'jobs', 'kids', 'livestock', 'personal', 'phones', 'realestate',
  'services', 'sports', 'tickets_events',
]);
// taxonomy.LEGACY_VALUE_ALIASES + AR_COUNTRY_OVERRIDES, unicode-escaped.
const CONDITION_VALUE_ALIASES = {"accident_history": {"\u0628\u062f\u0648\u0646 \u062d\u0648\u0627\u062f\u062b": "none", "\u0628\u0633\u064a\u0637\u0629": "minor", "\u062d\u0648\u0627\u062f\u062b \u0628\u0633\u064a\u0637\u0629": "minor", "\u062d\u0648\u0627\u062f\u062b \u0643\u0628\u064a\u0631\u0629": "major", "\u063a\u064a\u0631 \u0645\u0639\u0631\u0648\u0641": "unknown", "\u0643\u0628\u064a\u0631\u0629": "major"}, "battery_health": {}, "condition": {"\u062a\u062d\u062a\u0627\u062c \u0625\u0635\u0644\u0627\u062d\u0627\u062a": "needs_repair", "\u062a\u062d\u0641\u0629 / \u0623\u062b\u0631\u064a": "antique", "\u062c\u062f\u064a\u062f": "new", "\u062c\u062f\u064a\u062f \u0628\u0627\u0644\u062a\u0627\u063a": "new_with_tags", "\u062c\u062f\u064a\u062f \u0628\u0627\u0644\u062a\u0643\u062a": "new_with_tags", "\u062c\u062f\u064a\u062f \u0628\u0627\u0644\u0639\u0644\u0628\u0629": "new_sealed", "\u062c\u062f\u064a\u062f \u0628\u0627\u0644\u0643\u0631\u062a\u0648\u0646": "new_sealed", "\u062c\u062f\u064a\u062f \u0628\u0643\u0631\u062a\u0648\u0646\u0647": "new_sealed", "\u062c\u062f\u064a\u062f \u0645\u062a\u0628\u0631\u0634\u0645 / \u0628\u0627\u0644\u0643\u0631\u062a\u0648\u0646\u0629": "new_sealed", "\u062c\u062f\u064a\u062f \u0648\u0645\u063a\u0644\u0651\u0641": "new_sealed", "\u062c\u062f\u064a\u062f\u0629": "new", "\u062c\u064a\u062f": "good", "\u062c\u064a\u062f \u062c\u062f\u0627\u064b": "very_good", "\u062c\u064a\u062f \u062c\u062f\u064b\u0627": "very_good", "\u0634\u0628\u0647 \u062c\u062f\u064a\u062f": "like_new", "\u0643\u0627\u0644\u062c\u062f\u064a\u062f": "like_new", "\u0643\u0633\u0631 \u0632\u064a\u0631\u0648": "like_new", "\u0644\u0644\u062a\u0631\u0645\u064a\u0645": "needs_restoration", "\u0644\u0644\u0642\u0637\u0639 / \u0627\u0644\u0641\u0643": "for_parts", "\u0644\u0644\u0647\u062f\u0645": "for_demolition", "\u0644\u0644\u0647\u0648\u0627\u0629 / \u0644\u0644\u062c\u0645\u0639": "collectors", "\u0645\u062e\u0628\u0648\u0637\u0629 / \u0639\u0627\u0645\u0644\u0629 \u062d\u0627\u062f\u062b\u0629": "damaged", "\u0645\u0633\u062a\u062e\u062f\u0645": "used", "\u0645\u0633\u062a\u0639\u0645\u0644": "used", "\u0645\u0633\u062a\u0639\u0645\u0644 \u062c\u064a\u062f": "good", "\u0645\u0633\u062a\u0639\u0645\u0644 \u0645\u0645\u062a\u0627\u0632": "excellent", "\u0645\u0633\u062a\u0639\u0645\u0644\u0629": "used", "\u0645\u0635\u062f\u0648\u0645": "damaged", "\u0645\u0641\u062a\u0648\u062d \u063a\u064a\u0631 \u0645\u0633\u062a\u0639\u0645\u0644": "like_new", "\u0645\u0645\u062a\u0627\u0632": "excellent", "\u0645\u0645\u062a\u0627\u0632\u0629": "excellent", "\u064a\u062d\u062a\u0627\u062c \u062a\u062c\u062f\u064a\u062f": "needs_renovation", "\u064a\u062d\u062a\u0627\u062c \u062a\u0631\u0645\u064a\u0645": "needs_restoration", "\u064a\u062d\u062a\u0627\u062c \u062a\u0634\u0637\u064a\u0628 / \u0639\u0644\u0649 \u0627\u0644\u0645\u062d\u0627\u0631\u0629": "needs_renovation", "\u064a\u062d\u062a\u0627\u062c \u0635\u064a\u0627\u0646\u0629": "needs_repair"}, "finishing_level": {"\u0623\u0644\u062a\u0631\u0627 \u0644\u0648\u0643\u0633": "ultra_lux", "\u062a\u0634\u0637\u064a\u0628 \u0643\u0627\u0645\u0644": "full_finished", "\u062a\u0634\u0637\u064a\u0628 \u0644\u0648\u0643\u0633": "lux", "\u0633\u0648\u0628\u0631 \u0644\u0648\u0643\u0633": "super_lux", "\u0639\u0644\u0649 \u0627\u0644\u0637\u0648\u0628": "red_brick", "\u0645\u062d\u0627\u0631\u0629": "plaster", "\u0646\u0635\u0641 \u062a\u0634\u0637\u064a\u0628": "semi_finished"}, "health_status": {"\u0628\u062d\u0627\u062c\u0629 \u0644\u0641\u062d\u0635": "under_treatment", "\u062a\u062d\u062a \u0627\u0644\u0639\u0644\u0627\u062c": "under_treatment", "\u062c\u0632\u0626\u064a \u0627\u0644\u062a\u0637\u0639\u064a\u0645": "vaccinated_partial", "\u062d\u0627\u0645\u0644 / \u0639\u0634\u0627\u0631": "pregnant", "\u062f\u0641\u064a\u0639 / \u0645\u0636\u0627\u0631\u064a\u0639": "pregnant", "\u0633\u0644\u064a\u0645": "healthy", "\u0633\u0644\u064a\u0645 \u062a\u0645\u0627\u0645\u0627\u064b": "healthy", "\u0639\u0634\u0627\u0631": "pregnant", "\u063a\u064a\u0631 \u0645\u0644\u0642\u062d": "not_vaccinated", "\u0643\u0627\u0645\u0644 \u0627\u0644\u062a\u0637\u0639\u064a\u0645\u0627\u062a": "vaccinated_full", "\u0645\u0639\u0627\u0641\u0649 \u0645\u0646 \u0627\u0644\u0623\u0645\u0631\u0627\u0636": "healthy"}, "inspection_status": {"\u0641\u062d\u0635 \u062d\u062f\u064a\u062b": "recent", "\u0641\u062d\u0635 \u0645\u0646\u062a\u0647\u064a": "expired", "\u0644\u0645 \u064a\u062a\u0645 \u0627\u0644\u0641\u062d\u0635": "none", "\u0644\u0645 \u064a\u064f\u0641\u062d\u0635": "none", "\u0645\u0646\u062a\u0647\u064a": "expired", "\u064a\u062d\u062a\u0627\u062c \u062a\u062c\u062f\u064a\u062f": "needs_renewal"}, "paint_status": {"\u0628\u062f\u064a \u0648\u0643\u0627\u0644\u0629": "factory_paint", "\u0631\u0634 \u062e\u0627\u0631\u062c\u064a": "exterior_respray", "\u0631\u0634 \u062e\u0627\u0631\u062c\u064a \u062a\u062c\u0645\u064a\u0644\u064a": "exterior_respray", "\u0631\u0634 \u062f\u0627\u062e\u0644\u064a": "interior_respray", "\u0631\u0634 \u062f\u0648\u0627\u062e\u0644": "interior_respray", "\u0633\u0645\u0643\u0631\u0629": "bodywork", "\u0641\u0627\u0628\u0631\u064a\u0643\u0627 \u0628\u0631\u0647 \u0648\u062c\u0648\u0647": "factory_paint"}, "repair_history": {"\u062a\u0645\u062a \u0635\u064a\u0627\u0646\u062a\u0647": "repaired", "\u063a\u064a\u0631 \u0645\u0639\u0631\u0648\u0641": "unknown", "\u0644\u0645 \u064a\u064f\u0641\u062a\u062d": "never"}, "service_history": {"\u062c\u0632\u0626\u064a": "partial", "\u063a\u064a\u0631 \u0645\u062a\u0648\u0641\u0631": "none", "\u0645\u0648\u062b\u0642": "documented"}, "warranty": {"\u0628\u062f\u0648\u0646 \u0636\u0645\u0627\u0646": "none", "\u0633\u0627\u0631\u064a": "active", "\u0636\u0645\u0627\u0646 \u0627\u0644\u0648\u0643\u064a\u0644 / \u0627\u0644\u062a\u0648\u0643\u064a\u0644": "agent_warranty", "\u0636\u0645\u0627\u0646 \u0645\u062d\u0644": "store", "\u0636\u0645\u0627\u0646 \u0645\u062d\u0644\u064a / \u0636\u0645\u0627\u0646 \u0627\u0644\u0648\u0643\u064a\u0644": "agent_warranty", "\u0636\u0645\u0627\u0646 \u0645\u0646\u062a\u0647\u064a": "expired", "\u0636\u0645\u0627\u0646 \u0645\u0646\u062a\u0647\u064d": "expired", "\u0636\u0645\u0627\u0646 \u0648\u0643\u064a\u0644": "agent_warranty", "\u0643\u0641\u0627\u0644\u0629 \u0627\u0644\u0648\u0643\u0627\u0644\u0629": "agent_warranty", "\u0644\u0627": "none", "\u0644\u0627 \u064a\u0648\u062c\u062f": "none", "\u0645\u0639 \u0636\u0645\u0627\u0646": "agent_warranty", "\u0645\u0646\u062a\u0647\u064a": "expired", "\u0646\u0639\u0645": "agent_warranty"}};
function conditionNumber(raw) {
  if (typeof raw === 'boolean' || raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === 'string') {
    const text = raw.trim().replace(/,/g, '')
      .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x660))
      .replace(/[\u06f0-\u06f9]/g, (c) => String(c.charCodeAt(0) - 0x6f0));
    if (!text || text.includes('_')) return null;
    const value = Number(text);
    return Number.isFinite(value) ? value : null;
  }
  return null;
}
function batterySignal(raw) {
  const value = conditionNumber(raw);
  if (value === null || !(value > 0 && value <= 100)) return null;
  const shown = Number.isInteger(value) ? value : value;
  if (value >= 90) return [shown, 'good', 2];
  if (value >= 85) return [shown, 'good', 1];
  if (value >= 80) return [shown, 'neutral', 0];
  if (value >= 70) return [shown, 'warn', -1];
  return [shown, 'bad', -2];
}
export function conditionBlock(attrs, categorySlug) {
  const cf = isPlainObject(attrs) ? attrs : {};
  const rawCategory = typeof categorySlug === 'string'
    ? categorySlug.trim().toLowerCase() : '';
  const category = TAXONOMY_CATEGORIES.has(rawCategory) &&
    rawCategory !== 'all' ? rawCategory : null;
  const items = [];
  const scores = [];
  const declared = {};
  let unrecognized = false;
  for (const key of CONDITION_ORDER) {
    if (category !== null &&
        !(CONDITION_FIELD_CATEGORIES[key] ?? []).includes(category)) {
      continue;
    }
    const raw = cf[key];
    if (raw === null || raw === undefined || raw === '' ||
        raw === false || (Array.isArray(raw) && raw.length === 0)) {
      continue;
    }
    let value;
    let tone;
    let score;
    if (key === 'battery_health') {
      const signal = batterySignal(raw);
      if (signal === null) continue;
      [value, tone, score] = signal;
    } else {
      if (typeof raw !== 'string' || raw.trim() === '') continue;
      const text = raw.trim();
      value = (CONDITION_VALUE_ALIASES[key] ?? {})[text] ??
        text.toLowerCase();
      if (!(value in CONDITION_SIGNALS[key])) unrecognized = true;
      [tone, score] = CONDITION_SIGNALS[key][value] ?? ['neutral', null];
    }
    items.push({ key, value, tone });
    declared[key] = value;
    if (score !== null && score !== undefined) scores.push(score);
  }
  let grade = null;
  if (scores.length >= 2) {
    const bad = scores.filter((s) => s <= -2).length;
    const average = scores.reduce((a, b) => a + b, 0) / scores.length;
    if (bad >= 2 || average <= -1.0) grade = 'needs_attention';
    else if (average >= 1.25 && !bad && !unrecognized) {
      grade = 'excellent';
    } else if (average >= 0.4 && !bad && !unrecognized) grade = 'good';
    else grade = 'fair';
  }
  const badges = [];
  if (declared.paint_status === 'factory_paint' &&
      declared.accident_history === 'none') badges.push('fabrika');
  if (declared.accident_history === 'none') badges.push('no_accidents');
  if (declared.inspection_status === 'recent') badges.push('inspected');
  if (typeof declared.battery_health === 'number' &&
      declared.battery_health >= 85) badges.push('battery_85_plus');
  if (declared.repair_history === 'never') badges.push('never_repaired');
  if (declared.warranty === 'active' ||
      declared.warranty === 'agent_warranty') {
    badges.push('warranty_active');
  }
  if (declared.service_history === 'documented') {
    badges.push('documented_service');
  }
  if (['ultra_lux', 'super_lux', 'lux'].includes(
      declared.finishing_level)) badges.push('lux_finish');
  if (declared.health_status === 'healthy' ||
      declared.health_status === 'vaccinated_full') {
    badges.push('healthy');
  }
  return {
    items, grade, badges, signals: scores.length,
    declared_not_verified: true,
  };
}

// ------------------------------------------------------------------
// Trust snapshot keys (matrix 2026-12-25, last 3 detail keys):
// price_percentile (trust_core.price_percentile_block over
// price_position.compute_price_position, 8-sample honesty gate),
// identifiers (trust_core normalize/mask/record/public forms) and
// saved-search alert matching (alert_dispatch.saved_search_matches
// adapted to the D1 saved_searches columns). Pure ports; routes own
// SQL, hashing and notification delivery. Nothing here fabricates:
// below the gate / invalid identifier / no stored record all yield
// the backend honest null / {} forms.
// ------------------------------------------------------------------
// Python round() is banker's rounding (half to even); the backend
// percentile/median figures use it, so port it exactly instead of
// Math.round (half up) or samples at .5 boundaries would drift.
function pyRound(value, digits) {
  const factor = 10 ** digits;
  const scaled = value * factor;
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  let rounded;
  if (diff > 0.5) rounded = floor + 1;
  else if (diff < 0.5) rounded = floor;
  else rounded = floor % 2 === 0 ? floor : floor + 1;
  return rounded / factor;
}
function positiveFinitePrice(value) {
  if (typeof value === 'boolean') return null;
  const number = typeof value === 'number' ? value
    : typeof value === 'string' && value.trim() !== ''
      ? Number(value) : NaN;
  return Number.isFinite(number) && number > 0 ? number : null;
}
function priceQuantile(sortedPrices, q) {
  if (!sortedPrices.length) return 0;
  const idx = Math.min(sortedPrices.length - 1,
    Math.max(0, pyRound(q * (sortedPrices.length - 1), 0)));
  return sortedPrices[idx];
}
export function pricePercentileBlock(price, comparablePrices, scope,
  computedAt) {
  const own = positiveFinitePrice(price);
  if (own === null || !Array.isArray(comparablePrices)) return null;
  const prices = comparablePrices
    .map(positiveFinitePrice)
    .filter((p) => p !== null)
    .sort((a, b) => a - b);
  // price_position.MIN_SAMPLES = 8: below it there is no block.
  if (prices.length < 8) return null;
  const below = prices.filter((p) => p < own).length;
  const equal = prices.filter((p) => p === own).length;
  const percentile = pyRound(
    100.0 * (below + 0.5 * equal) / prices.length, 1);
  const median = priceQuantile(prices, 0.5);
  let belowMedian = 0.0;
  if (median > 0 && own < median) {
    belowMedian = pyRound(100.0 * (median - own) / median, 1);
  }
  return {
    percentile,
    cheaper_than_pct: pyRound(100.0 - percentile, 1),
    below_median_pct: belowMedian,
    median,
    samples: prices.length,
    scope,
    // trust_core.PRICE_WARNING_RATIO = 0.60.
    warning: Boolean(median > 0 && own / median <= 0.60),
    computed_at: computedAt ?? null,
  };
}
// Stored snapshot read-back: only the exact backend block shape with
// finite figures rides the detail payload; a corrupt/legacy JSON
// value yields null, never a half-trusted block.
export function parsePricePercentileSnapshot(raw) {
  let value = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { return null; }
  }
  if (!isPlainObject(value)) return null;
  const num = (k) => (typeof value[k] === 'number' &&
    Number.isFinite(value[k]) ? value[k] : null);
  const percentile = num('percentile');
  const cheaper = num('cheaper_than_pct');
  const belowMedian = num('below_median_pct');
  const median = num('median');
  const samples = num('samples');
  if (percentile === null || cheaper === null ||
      belowMedian === null || median === null || median <= 0 ||
      samples === null || !Number.isInteger(samples) || samples < 8 ||
      typeof value.scope !== 'string' || value.scope.length > 40 ||
      typeof value.warning !== 'boolean') return null;
  return {
    percentile,
    cheaper_than_pct: cheaper,
    below_median_pct: belowMedian,
    median,
    samples,
    scope: value.scope,
    warning: value.warning,
    computed_at: typeof value.computed_at === 'string' &&
      value.computed_at.length <= 40 ? value.computed_at : null,
  };
}
// --- identifiers (trust_core) -------------------------------------
const ARABIC_DIGITS_RE = /[\u0660-\u0669\u06f0-\u06f9]/g;
function latinDigits(text) {
  return text.replace(ARABIC_DIGITS_RE, (ch) => {
    const code = ch.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
}
function digitsOnly(value) {
  return latinDigits(String(value ?? '')).replace(/\D/g, '');
}
function luhnOk(digits) {
  let total = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    total += d;
  }
  return total % 10 === 0;
}
export function normalizeImei(value) {
  const digits = digitsOnly(value);
  return digits.length === 15 && luhnOk(digits) ? digits : null;
}
export function maskImei(digits) {
  return digits.slice(0, 2) + '\u2022'.repeat(11) + digits.slice(-2);
}
const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/;
export function normalizeVin(value) {
  const text = latinDigits(
    String(value ?? '').replace(/[\s-]/g, '')).toUpperCase();
  return VIN_RE.test(text) ? text : null;
}
export function maskVin(vin) {
  return vin.slice(0, 3) + '\u2022'.repeat(11) + vin.slice(-3);
}
// Hash is computed by the route (crypto.subtle is async); the stored
// record shape is trust_core.identifier_record exactly. The full
// identifier itself is never persisted.
export function identifierRecord(kind, normalized, hash) {
  return {
    masked: kind === 'imei' ? maskImei(normalized) : maskVin(normalized),
    hash,
    source: 'seller_declared',
    verified: false,
  };
}
export function publicIdentifiers(stored) {
  let value = stored;
  if (typeof stored === 'string') {
    try { value = JSON.parse(stored); } catch { return {}; }
  }
  const out = {};
  if (!isPlainObject(value)) return out;
  for (const kind of ['imei', 'vin']) {
    const rec = value[kind];
    if (isPlainObject(rec) && typeof rec.masked === 'string' &&
        rec.masked.length > 0 && rec.masked.length <= 32) {
      out[kind] = {
        masked: rec.masked,
        source: 'seller_declared',
        verified: false,
      };
    }
  }
  return out;
}
// --- saved-search matching (alert_dispatch, D1 columns) -----------
// D1 saved_searches carries q_norm/category_id/city_id/price bounds
// only (no alerts_enabled opt-out store, no custom_fields): matching
// is exactly those stored filters, country/owner fenced by the
// route query. q_norm must appear in the listing search text.
function plainCustomFields(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? v : null;
}
function parseJsonObject(v) {
  if (typeof v !== 'string' || v.length > 65536) return null;
  try { return JSON.parse(v); } catch { return null; }
}
// Legacy field-key aliases (taxonomy_validation.
// LEGACY_FIELD_KEY_ALIASES, exact 20-entry port) + the full
// legacy VALUE alias table (taxonomy.LEGACY_VALUE_ALIASES,
// 214 fields / 1565 values incl. the manual 678-value /
// 127-field table and boolean Arabic yes/no rows) and the
// OPTION_LABELS key set (621 keys), both GENERATED into
// legacy-value-aliases.mjs from backend/taxonomy.py by
// workers/scripts/generate_legacy_value_aliases.py -- never
// hand-edited. Matching mirrors alert_dispatch.
// _custom_value_matches over taxonomy_validation.
// custom_field_match_values; save-time acceptance in
// engagement-routes mirrors build_custom_field_filters.
const LEGACY_FIELD_KEY_ALIASES = {
  make: 'brand', car_brand: 'brand', phone_brand: 'brand',
  car_model: 'model', phone_model: 'model', car_year: 'year',
  car_trim: 'trim', job_type: 'employment_type',
  education_level: 'education', field: 'industry',
  area: 'area_m2', rental_or_sale: 'deal_type',
  listing_type: 'deal_type', furnishing: 'furnished',
  air_conditioning: 'ac_type', experience_years: 'experience',
  power: 'inverter', phone_color: 'color',
  mileage: 'kilometers',
  nationality_required: 'nationality_preference',
};
export function equivalentFieldKeys(fieldKey) {
  const keys = new Set([fieldKey]);
  for (const [legacy, target] of
      Object.entries(LEGACY_FIELD_KEY_ALIASES)) {
    if (target === fieldKey) keys.add(legacy);
  }
  if (LEGACY_FIELD_KEY_ALIASES[fieldKey]) {
    keys.add(LEGACY_FIELD_KEY_ALIASES[fieldKey]);
  }
  return [...keys];
}
const OPTION_LABEL_KEY_SET = new Set(OPTION_LABEL_KEYS);
// Stored legacy value -> stable key for a field, or null. The
// equivalent (legacy/target) field keys are unioned: they are
// the same field under its old and new names (1942 key law),
// and some alias rows live only under one of the names (car
// makes under make/brand). Backend lookups use the saved key
// alone, which is always the taxonomy key after save-time
// validation, so the union only widens legacy-key reads.
export function legacyValueAliasTarget(fieldKey, value) {
  if (typeof value !== 'string') return null;
  for (const key of equivalentFieldKeys(fieldKey)) {
    const table = LEGACY_VALUE_ALIASES[key];
    if (table && Object.hasOwn(table, value)) return table[value];
  }
  return null;
}
export function isOptionLabelKey(value) {
  return typeof value === 'string' &&
    OPTION_LABEL_KEY_SET.has(value);
}
// taxonomy_validation.custom_field_match_values: stored values
// meaning `value` for a field. A legacy Arabic value expands to
// itself + its stable key + every sibling legacy value of that
// key; a stable key expands to itself + all its legacy values;
// numbers match numeric and string storage.
export function customFieldMatchValues(fieldKey, value) {
  const values = [];
  const add = (v) => { if (!values.includes(v)) values.push(v); };
  add(value);
  const tables = equivalentFieldKeys(fieldKey)
    .map((k) => LEGACY_VALUE_ALIASES[k]).filter(Boolean);
  const target = typeof value === 'string'
    ? legacyValueAliasTarget(fieldKey, value) : null;
  if (target !== null) {
    add(target);
    for (const table of tables) {
      for (const [legacy, stable] of Object.entries(table)) {
        if (stable === target) add(legacy);
      }
    }
  } else {
    for (const table of tables) {
      for (const [legacy, stable] of Object.entries(table)) {
        if (stable === value) add(legacy);
      }
    }
  }
  const num = typeof value === 'number' &&
      Number.isFinite(value) ? value
    : typeof value === 'string' && value.trim() !== '' &&
      Number.isFinite(Number(value)) ? Number(value) : null;
  if (num !== null) { add(num); add(String(num)); }
  return values;
}
function boolSignal(v) {
  if (v === true || v === 1) return true;
  if (v === false || v === 0) return false;
  if (typeof v === 'string') {
    const t = v.trim();
    if (t === '\u0646\u0639\u0645') return true;
    if (t === '\u0644\u0627') return false;
  }
  return null;
}
function customScalarMatches(want, candidate, acceptable) {
  if (candidate === want) return true;
  // Legacy value aliases: candidate stored as an Arabic option
  // label / manual variant of the wanted stable key (or the
  // reverse) matches exactly, backend acceptable-set law.
  if (acceptable && acceptable.some((v) => v === candidate)) {
    return true;
  }
  const wantBool = boolSignal(want);
  const candBool = boolSignal(candidate);
  if (wantBool !== null && candBool !== null &&
      (typeof want === 'boolean' || typeof candidate === 'boolean' ||
       (typeof want === 'string' && boolSignal(want) !== null &&
        !/^\d+$/.test(want.trim())) ||
       (typeof candidate === 'string' &&
        boolSignal(candidate) !== null &&
        !/^\d+$/.test(candidate.trim())))) {
    return wantBool === candBool;
  }
  const wantNum = typeof want === 'number' ? want
    : typeof want === 'string' && want.trim() !== '' &&
      Number.isFinite(Number(want)) ? Number(want) : null;
  const candNum = typeof candidate === 'number' ? candidate
    : typeof candidate === 'string' && candidate.trim() !== '' &&
      Number.isFinite(Number(candidate)) ? Number(candidate) : null;
  if (wantNum !== null && candNum !== null) return wantNum === candNum;
  if (typeof want === 'string' && typeof candidate === 'string') {
    return normalizeArabic(candidate) === normalizeArabic(want);
  }
  return false;
}
function customValueMatches(wanted, stored, fieldKey) {
  if (stored === undefined || stored === null) return false;
  const candidates = Array.isArray(stored) ? stored : [stored];
  if (plainCustomFields(wanted)) {
    // {min, max} range only; any other object shape never matches
    // (backend range law; a malformed bound must not crash or
    // widen the fan-out).
    const keys = Object.keys(wanted);
    if (!keys.length || keys.some((k) => k !== 'min' && k !== 'max')) {
      return false;
    }
    const { min: lo, max: hi } = wanted;
    for (const value of candidates) {
      const num = typeof value === 'number' ? value
        : typeof value === 'string' && value.trim() !== '' &&
          Number.isFinite(Number(value)) ? Number(value) : null;
      const loNum = lo === null || lo === undefined ? null
        : Number.isFinite(Number(lo)) && String(lo).trim() !== ''
          ? Number(lo) : null;
      const hiNum = hi === null || hi === undefined ? null
        : Number.isFinite(Number(hi)) && String(hi).trim() !== ''
          ? Number(hi) : null;
      if (num !== null && (lo === null || lo === undefined ||
            loNum !== null) && (hi === null || hi === undefined ||
            hiNum !== null)) {
        if (loNum !== null && num < loNum) continue;
        if (hiNum !== null && num > hiNum) continue;
        return true;
      }
      // ISO date range (backend _date_range_clause mirror):
      // inclusive end-of-day on a date-only upper bound.
      const iso = /^\d{4}-\d{2}-\d{2}/;
      if (typeof value === 'string' && iso.test(value) &&
          (lo === null || lo === undefined ||
            (typeof lo === 'string' && iso.test(lo))) &&
          (hi === null || hi === undefined ||
            (typeof hi === 'string' && iso.test(hi)))) {
        const text = value.trim();
        if (typeof lo === 'string' && text < lo.trim()) continue;
        if (typeof hi === 'string') {
          let hiText = hi.trim();
          if (hiText.length === 10) hiText += 'T23:59:59';
          if (text > hiText) continue;
        }
        return true;
      }
    }
    return false;
  }
  const wantedValues = Array.isArray(wanted) ? wanted : [wanted];
  return wantedValues.some((want) => {
    const acceptable = fieldKey
      ? customFieldMatchValues(fieldKey, want) : null;
    return candidates.some((candidate) =>
      customScalarMatches(want, candidate, acceptable));
  });
}

export function savedSearchMatches(saved, listing, options = {}) {
  if (!isPlainObject(saved) || !isPlainObject(listing)) return false;
  const filters = plainCustomFields(saved.filters) ??
    plainCustomFields(parseJsonObject(saved.filters_json)) ?? {};
  // Category tree (S14): a saved parent category matches listings in
  // any descendant; the caller passes listing.category_ids (self +
  // ancestors, country-fenced) or category_parent_id. A saved
  // subcategory narrows to that branch. Without ancestry data the
  // exact-id law still applies (never widen on missing data).
  const categoryIds = new Set(
    (Array.isArray(listing.category_ids) ? listing.category_ids : [])
      .filter((v) => typeof v === 'string' && v));
  if (typeof listing.category_id === 'string') {
    categoryIds.add(listing.category_id);
  }
  if (typeof listing.category_parent_id === 'string' &&
      listing.category_parent_id) {
    categoryIds.add(listing.category_parent_id);
  }
  if (saved.category_id && !categoryIds.has(saved.category_id)) {
    return false;
  }
  if (filters.subcategory_id &&
      !categoryIds.has(filters.subcategory_id)) {
    return false;
  }
  if (saved.city_id && saved.city_id !== listing.city_id) return false;
  if (filters.region_id && filters.region_id !== listing.region_id) {
    return false;
  }
  if (filters.district_id &&
      filters.district_id !== listing.district_id) return false;
  if (filters.location_id &&
      ![listing.city_id, listing.district_id, listing.region_id]
        .includes(filters.location_id)) return false;
  // Full-filter parity (S14): every filter the clients can save is
  // honoured at alert/run time. Listing-side facts are stamped by the
  // caller (seller_type_basis / trust fields / media / rating); a
  // filter whose fact is unobserved fails closed, never widens.
  if (filters.seller_type === 'trader' || filters.seller_type === 'individual') {
    const basis = Array.isArray(listing.seller_type_basis)
      ? listing.seller_type_basis : null;
    if (basis === null) return false;
    const isTrader = basis.length > 0;
    if (filters.seller_type === 'trader' ? !isTrader : isTrader) {
      return false;
    }
  }
  if (filters.verified_only === true &&
      !listing.seller_licence_verified_at) return false;
  // S32a explicit trust filters; unobserved fact fails closed.
  if (filters.seller_verified_only === true &&
      !listing.seller_licence_verified_at) return false;
  if (filters.phone_verified_only === true &&
      !(listing.seller_phone_verified_at &&
        ['telegram_contact', 'sms_otp']
          .includes(listing.seller_phone_proof_method))) return false;
  if (filters.confirmed_deals_only === true &&
      !(typeof listing.seller_confirmed_deals === 'number' &&
        listing.seller_confirmed_deals >= 1)) return false;
  if (filters.min_trust) {
    const phoneProven = Boolean(listing.seller_phone_verified_at) &&
      ['telegram_contact', 'sms_otp']
        .includes(listing.seller_phone_proof_method);
    if (filters.min_trust === 'contact_verified' && !phoneProven) {
      return false;
    }
    if (filters.min_trust === 'established' &&
        !(phoneProven && listing.seller_email_verified_at &&
          typeof listing.seller_created_at === 'number' &&
          listing.seller_created_at <= Date.now() - 90 * 86400000)) {
      return false;
    }
    if (filters.min_trust === 'trusted' &&
        !listing.seller_licence_verified_at) return false;
  }
  if (filters.has_real_price === true &&
      !(typeof listing.price_minor === 'number' &&
        listing.price_minor > 0 &&
        ['fixed', 'negotiable'].includes(listing.price_type))) {
    return false;
  }
  if (filters.photo_only === true && listing.has_photo !== true) {
    return false;
  }
  if (filters.has_video === true && listing.has_video !== true) {
    return false;
  }
  if (typeof filters.min_rating === 'number' &&
      !(typeof listing.seller_rating_avg === 'number' &&
        listing.seller_rating_avg >= filters.min_rating)) return false;
  if (typeof filters.days === 'number') {
    const at = typeof listing.sort_at === 'number' ? listing.sort_at
      : typeof listing.created_at === 'number' ? listing.created_at : null;
    if (at === null || at < Date.now() - filters.days * 86400000) {
      return false;
    }
  }
  const price = listing.price_minor;
  if (saved.min_price_minor !== null &&
      saved.min_price_minor !== undefined) {
    if (typeof price !== 'number' || price < saved.min_price_minor) {
      return false;
    }
  }
  if (saved.max_price_minor !== null &&
      saved.max_price_minor !== undefined) {
    if (typeof price !== 'number' || price > saved.max_price_minor) {
      return false;
    }
  }
  // custom_fields (backend saved_search_matches /
  // _custom_value_matches): every non-empty saved filter must
  // match the listing attrs, reading legacy equivalent keys
  // (equivalent_field_keys) and boolean Arabic aliases. Range
  // {min,max} coalesces the first present equivalent key
  // (backend _numeric_range_clause ifNull order: taxonomy key,
  // then legacy keys); scalar/list matches any equivalent key
  // and any legacy value alias of the wanted value
  // (custom_field_match_values acceptable set).
  const custom = plainCustomFields(saved.custom_fields) ??
    plainCustomFields(parseJsonObject(saved.custom_fields_json));
  if (custom && Object.keys(custom).length) {
    const attrs = plainCustomFields(listing.attrs) ??
      plainCustomFields(parseJsonObject(listing.attrs_json)) ?? {};
    for (const [key, wanted] of Object.entries(custom)) {
      if (wanted === null || wanted === '' ||
          (Array.isArray(wanted) && !wanted.length)) continue;
      const storedValues = equivalentFieldKeys(key)
        .map((k) => attrs[k])
        .filter((v) => v !== undefined && v !== null);
      if (!storedValues.length) return false;
      const matched = plainCustomFields(wanted)
        ? customValueMatches(wanted, storedValues[0], key)
        : storedValues.some(
            (v) => customValueMatches(wanted, v, key));
      if (!matched) return false;
    }
  }
  const q = typeof saved.q_norm === 'string' && saved.q_norm.trim()
    ? saved.q_norm.trim()
    : (typeof saved.q === 'string' ? normalizeArabic(saved.q).trim() : '');
  if (q) {
    const haystack = typeof listing.search_text === 'string'
      ? listing.search_text : '';
    // Country synonyms (S14): a saved dialect word (سياكل) alerts on
    // the standard word (دراجة هوائية) and vice versa, using the same
    // per-country map as live search. options.synonyms is that map;
    // without it the built-in country groups still apply when the
    // caller stamps options.country. Each query token needs itself or
    // one expansion present as a whole token/phrase in the haystack.
    const map = options && options.synonyms instanceof Map
      ? options.synonyms : null;
    const hayTokens = new Set(haystack.split(/\s+/).filter(Boolean));
    const present = (term) => term.includes(' ')
      ? (' ' + haystack + ' ').includes(' ' + term + ' ')
      : hayTokens.has(term) ||
        [...hayTokens].some((t) => t.startsWith(term) && term.length >= 3);
    const tokenOk = (token) => {
      if (present(token)) return true;
      const expansions = new Set();
      if (map) {
        for (const e of map.get(token) ?? []) expansions.add(e);
        const bare = token.startsWith('ال') && token.length > 4
          ? token.slice(2) : null;
        if (bare) for (const e of map.get(bare) ?? []) expansions.add(e);
      } else if (options && typeof options.country === 'string') {
        for (const e of expandTokenForCountry(token, options.country)) {
          expansions.add(e);
        }
      }
      return [...expansions].some((e) =>
        typeof e === 'string' && e && present(e));
    };
    if (!q.split(/\s+/).every(tokenOk)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Server-side attrs validation against the category schema (S17).
// The posting clients render fields from categories.attrs_schema_json
// but nothing enforced them server-side: a direct API call could
// publish a car/job/real-estate listing with missing required fields,
// wrong types, or option values outside the taxonomy. This validator
// is the contract: required (when visible), type, option membership
// (stable key OR legacy Arabic label, which stored listings still
// carry), numeric min/max, and text length. Catalog-driven fields
// (brand/model...) have no inline options; their values are bounded
// strings here and catalog membership stays a client/search concern.
// System attrs the pipeline itself writes (images, post_type, ...)
// are not taxonomy fields and are never rejected here.
// ---------------------------------------------------------------------------
export const SYSTEM_ATTRS_KEYS = Object.freeze(new Set([
  'images', 'videos', 'post_type', 'listing_mode', 'listing_format',
  'barter', 'rental_terms', 'short_video', 'min_offer_amount',
  'min_offer_visibility', 'defects_declaration', 'is_auction',
  'model_3d_url', 'subcategory', 'category', 'contact_phone',
  'contact_phone_source', 'imei_last4', 'vin_last4', 'seller_type',
  'screening_questions', 'application_deadline',
]));

function schemaFieldVisible(field, subcategory, attrs) {
  const vw = isPlainObject(field.visible_when) ? field.visible_when : null;
  if (!vw) return true;
  if (Array.isArray(vw.subcategory_in) &&
      !vw.subcategory_in.includes(subcategory)) return false;
  if (Array.isArray(vw.subcategory_not_in) &&
      vw.subcategory_not_in.includes(subcategory)) return false;
  if (typeof vw.field === 'string' && vw.field) {
    const current = attrs[vw.field];
    const wanted = Array.isArray(vw.in) ? vw.in : [];
    if (!wanted.some((w) => (typeof w === 'string' ||
        typeof w === 'number') && String(w) === String(current))) {
      return false;
    }
  }
  return true;
}

function attrFilled(value) {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function optionAccepted(field, value) {
  const detail = Array.isArray(field.options_detail)
    ? field.options_detail : [];
  const plain = Array.isArray(field.options) ? field.options : [];
  if (detail.length === 0 && plain.length === 0) return true;
  const accepted = new Set();
  for (const opt of detail) {
    if (!isPlainObject(opt)) continue;
    for (const k of ['key', 'value', 'label', 'label_ar', 'label_en']) {
      if (typeof opt[k] === 'string' || typeof opt[k] === 'number') {
        accepted.add(String(opt[k]).trim().toLowerCase());
      }
    }
    if (isPlainObject(opt.labels)) {
      for (const v of Object.values(opt.labels)) {
        if (typeof v === 'string') accepted.add(v.trim().toLowerCase());
      }
    }
  }
  for (const opt of plain) {
    if (typeof opt === 'string' || typeof opt === 'number') {
      accepted.add(String(opt).trim().toLowerCase());
    } else if (isPlainObject(opt)) {
      for (const k of ['key', 'value']) {
        if (typeof opt[k] === 'string' || typeof opt[k] === 'number') {
          accepted.add(String(opt[k]).trim().toLowerCase());
        }
      }
    }
  }
  // Legacy stored Arabic labels for this field stay valid.
  const aliases = LEGACY_VALUE_ALIASES[field.key];
  if (isPlainObject(aliases)) {
    for (const [label, key] of Object.entries(aliases)) {
      accepted.add(label.trim().toLowerCase());
      accepted.add(String(key).trim().toLowerCase());
    }
  }
  return accepted.has(String(value).trim().toLowerCase());
}

/** fields: merged taxonomy field defs (parent + subcategory).
 *  Returns { ok, errors: ['attrs.<key>_required'|'_invalid', ...] }. */
export function validateAttrsAgainstSchema(fields, attrs, subcategory) {
  const errors = [];
  const list = Array.isArray(fields) ? fields : [];
  const values = isPlainObject(attrs) ? attrs : {};
  const sub = typeof subcategory === 'string' ? subcategory : null;
  const seen = new Set();
  for (const field of list) {
    if (!isPlainObject(field) || typeof field.key !== 'string' ||
        !field.key || field.key.length > 128) {
      continue;
    }
    if (SYSTEM_ATTRS_KEYS.has(field.key)) continue;
    // Scope BEFORE dedupe: duplicate keys exist per subcategory
    // (cars model/year/condition, phones brand/model); deduping
    // first kept the cars variant and silently skipped the boat/
    // motorcycle variant. No subcategory chosen: scoped fields do
    // not apply at all — never the union across subcategories.
    if (!fieldBelongsToSubcategory(field, sub)) continue;
    if (seen.has(field.key)) continue;
    seen.add(field.key);
    if (!schemaFieldVisible(field, sub, values)) continue;
    const value = values[field.key];
    const filled = attrFilled(value);
    if (!filled) {
      if (field.required === true) {
        errors.push(`attrs.${field.key}_required`);
      }
      continue;
    }
    const type = String(field.type ?? field.field_type ?? '')
      .trim().toLowerCase();
    const bad = () => errors.push(`attrs.${field.key}_invalid`);
    if (type === 'number' || type === 'integer' || type === 'range') {
      const num = typeof value === 'number' ? value
        : typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())
          ? Number(value) : NaN;
      if (!Number.isFinite(num)) { bad(); continue; }
      if (typeof field.min === 'number' && num < field.min) bad();
      else if (typeof field.max === 'number' && num > field.max) bad();
    } else if (type === 'boolean' || type === 'checkbox' ||
        type === 'toggle') {
      if (!(typeof value === 'boolean' ||
          ['true', 'false', '1', '0', 'yes', 'no'].includes(
            String(value).trim().toLowerCase()))) bad();
    } else if (type === 'select' || type === 'radio' ||
        type === 'catalog') {
      if (!(typeof value === 'string' || typeof value === 'number') ||
          String(value).length > 200 ||
          !optionAccepted(field, value)) bad();
    } else if (type === 'multi' || type === 'multiselect' ||
        type === 'checkboxes' || type === 'tags') {
      const arr = Array.isArray(value) ? value : [value];
      if (arr.length > 50 || arr.some((v) =>
          !(typeof v === 'string' || typeof v === 'number') ||
          String(v).length > 200 || !optionAccepted(field, v))) bad();
    } else if (type === 'date') {
      if (typeof value !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}/.test(value)) bad();
    } else if (type === 'url') {
      if (typeof value !== 'string' || value.length > 2048 ||
          !/^https?:\/\/[^\s\\]+$/i.test(value.trim())) bad();
    } else {
      // text/textarea/unknown: bounded scalar text only.
      if (!(typeof value === 'string' || typeof value === 'number') ||
          String(value).length > 2000) bad();
    }
  }
  return { ok: errors.length === 0, errors };
}

// --- canonical stored values (taxonomy single-source law) -----------
// Posting pickers, search filters and facets must speak ONE value
// vocabulary: the taxonomy_options value_key (migration 0080) /
// schema option key. Validation above historically ACCEPTED the key,
// any localized label, or a legacy Arabic label and stored whichever
// form arrived, while cf[...] browse filters matched the stored text
// exactly -- so a listing saved as a label (or 'Other', or '128GB')
// was invisible to the same choice picked in the filter ('other',
// '128gb'). Canonicalization runs before validation/storage on every
// write path: a known label/legacy/case variant becomes its stable
// key; an unknown manual value is left untouched (it stays out of
// the picker lists, which read taxonomy_options only, and remains
// findable by its exact cf value). dbOptionAliases maps
// fieldKey -> { lowercased alias -> value_key } built by the route
// from taxonomy_options for the listing's country (universal rows +
// that country's overrides); schema options and the legacy alias
// table are the pre-0080 fallback vocabulary.
const OTHER_ALIASES = new Set([
  'other', '\u0623\u062e\u0631\u0649', '\u0622\u062e\u0631',
]);
function schemaOptionAliasMap(field) {
  const map = new Map();
  const add = (alias, key) => {
    if ((typeof alias === 'string' || typeof alias === 'number') &&
        typeof key === 'string' && key) {
      const norm = String(alias).trim().toLowerCase();
      if (norm && !map.has(norm)) map.set(norm, key);
    }
  };
  const detail = Array.isArray(field.options_detail)
    ? field.options_detail : [];
  for (const opt of detail) {
    if (!isPlainObject(opt)) continue;
    const key = typeof opt.key === 'string' ? opt.key
      : typeof opt.value === 'string' ? opt.value : null;
    if (!key) continue;
    for (const k of ['key', 'value', 'label', 'label_ar', 'label_en']) {
      add(opt[k], key);
    }
    if (isPlainObject(opt.labels)) {
      for (const v of Object.values(opt.labels)) add(v, key);
    }
  }
  const plain = Array.isArray(field.options) ? field.options : [];
  for (const opt of plain) {
    if (typeof opt === 'string' || typeof opt === 'number') {
      add(opt, String(opt));
    } else if (isPlainObject(opt)) {
      const key = typeof opt.key === 'string' ? opt.key
        : typeof opt.value === 'string' ? opt.value : null;
      if (!key) continue;
      for (const k of ['key', 'value', 'label', 'label_ar', 'label_en']) {
        add(opt[k], key);
      }
      if (isPlainObject(opt.labels)) {
        for (const v of Object.values(opt.labels)) add(v, key);
      }
    }
  }
  return map;
}
function canonicalScalar(field, value, dbAliases) {
  if (typeof value !== 'string' && typeof value !== 'number') {
    return value;
  }
  const text = String(value).trim();
  if (!text) return value;
  const lower = text.toLowerCase();
  // DB vocabulary first: it is the single source both pickers read.
  if (dbAliases && Object.hasOwn(dbAliases, lower)) {
    return dbAliases[lower];
  }
  const schemaMap = schemaOptionAliasMap(field);
  if (schemaMap.has(lower)) return schemaMap.get(lower);
  const legacy = legacyValueAliasTarget(field.key, text);
  if (typeof legacy === 'string') {
    // A legacy Arabic label of a DB value whose canonical key is a
    // proper name (brand 'Toyota') resolves through the DB map when
    // present; the legacy stable key is the fallback form.
    if (dbAliases && Object.hasOwn(dbAliases, legacy.toLowerCase())) {
      return dbAliases[legacy.toLowerCase()];
    }
    return legacy;
  }
  if (OTHER_ALIASES.has(lower)) return 'other';
  return text;
}
/** Returns a shallow copy of attrs with taxonomy values in their
 *  canonical stored form. Unknown/manual values pass through. */
export function canonicalizeAttrsAgainstSchema(
  fields, attrs, subcategory, dbOptionAliases = {},
) {
  const values = isPlainObject(attrs) ? attrs : {};
  const out = { ...values };
  const list = Array.isArray(fields) ? fields : [];
  // One merged def per key: a catalog/select def beats a text def of
  // the same key (cars model is catalog for cars_used, text for
  // motorcycles; both store the same vocabulary).
  const rank = (type) => (type === 'catalog' || type === 'select' ||
      type === 'multi' || type === 'boolean' || type === 'number' ||
      type === 'integer' ? 1 : 0);
  const byKey = new Map();
  for (const field of list) {
    if (!isPlainObject(field) || typeof field.key !== 'string' ||
        !field.key || field.key.length > 128) continue;
    // No subcategory (root-category listing): subcategory is
    // unknown, not "none" — canonicalize every known key.
    if (subcategory && !fieldBelongsToSubcategory(field, subcategory)) {
      continue;
    }
    const type = String(field.type ?? field.field_type ?? '')
      .trim().toLowerCase();
    const prev = byKey.get(field.key);
    if (!prev || rank(type) > rank(prev.type)) {
      byKey.set(field.key, { field, type });
    }
  }
  const aliasesOf = (key) => {
    const raw = isPlainObject(dbOptionAliases)
      ? dbOptionAliases[key] : null;
    return isPlainObject(raw) ? raw : null;
  };
  for (const [key, { field, type }] of byKey) {
    if (SYSTEM_ATTRS_KEYS.has(key)) continue;
    if (!Object.hasOwn(out, key)) continue;
    const value = out[key];
    if (value === undefined || value === null || value === '') continue;
    if (type === 'number' || type === 'integer' || type === 'range') {
      if (typeof value === 'string' &&
          /^-?\d+(\.\d+)?$/.test(value.trim())) {
        out[key] = Number(value);
      }
    } else if (type === 'boolean' || type === 'checkbox' ||
        type === 'toggle') {
      if (typeof value === 'string') {
        const t = value.trim().toLowerCase();
        if (['true', '1', 'yes', '\u0646\u0639\u0645'].includes(t)) {
          out[key] = true;
        } else if (['false', '0', 'no', '\u0644\u0627'].includes(t)) {
          out[key] = false;
        }
      } else if (value === 1 || value === 0) {
        out[key] = value === 1;
      }
    } else if (type === 'multi' || type === 'multiselect' ||
        type === 'checkboxes' || type === 'tags') {
      const arr = Array.isArray(value) ? value : [value];
      const mapped = arr.map(
        (v) => canonicalScalar(field, v, aliasesOf(key)));
      out[key] = [...new Set(mapped)];
    } else if (type === 'select' || type === 'radio' ||
        type === 'catalog') {
      out[key] = canonicalScalar(field, value, aliasesOf(key));
    } else if (aliasesOf(key)) {
      // Text-typed but catalog-fed in the clients (phones color,
      // electronics model, kids/sports brand): canonicalize only on
      // a DB vocabulary hit, never mangle genuine free text.
      const hit = canonicalScalar(field, value, aliasesOf(key));
      if (hit !== value &&
          !(typeof value === 'string' &&
            OTHER_ALIASES.has(value.trim().toLowerCase()))) {
        out[key] = hit;
      } else if (typeof value === 'string' &&
          OTHER_ALIASES.has(value.trim().toLowerCase()) &&
          Object.hasOwn(aliasesOf(key), 'other')) {
        out[key] = aliasesOf(key).other;
      }
    }
  }
  return out;
}


/** Remove stored attrs whose taxonomy field does not belong to the
 *  listing's subcategory (car carrying boat_type/truck_type/
 *  rental_period from the old union form). Unknown/system keys and
 *  mirror keys (service_type/property_type/animal_type) are kept;
 *  a known key with at least one applicable variant is kept. */
export function pruneInapplicableAttrs(fields, attrs, subcategory) {
  const values = isPlainObject(attrs) ? attrs : {};
  const list = Array.isArray(fields) ? fields : [];
  const known = new Set();
  const applicable = new Set();
  for (const field of list) {
    if (!isPlainObject(field) || typeof field.key !== 'string'
        || !field.key || field.key.length > 128) continue;
    known.add(field.key);
    // No subcategory: unknown, keep stored attrs (root listing);
    // pruning only fires against a known subcategory.
    if (!subcategory || fieldBelongsToSubcategory(field, subcategory)) {
      applicable.add(field.key);
    }
  }
  const removed = [];
  for (const key of Object.keys(values)) {
    const base = key.endsWith('_other') ? key.slice(0, -6) : key;
    // A known taxonomy key scoped to other subcategories is
    // contamination even when it doubles as a system key
    // (seller_type on a motorcycle); unknown system keys stay.
    if (known.has(base) && !applicable.has(base)) {
      delete values[key];
      removed.push(key);
    }
  }
  return removed;
}

/** Field defs from one attrs_schema_json blob ({} when absent). */
export function schemaFieldsOf(attrsSchemaJson) {
  try {
    const parsed = JSON.parse(
      typeof attrsSchemaJson === 'string' ? attrsSchemaJson : '{}');
    if (!isPlainObject(parsed) || !Array.isArray(parsed.fields)) {
      return [];
    }
    return parsed.fields.filter((f) => isPlainObject(f) &&
      typeof f.key === 'string' && f.key.length <= 128).slice(0, 200);
  } catch { return []; }
}
