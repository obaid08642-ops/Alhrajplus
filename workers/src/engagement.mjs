// Phase 2 slice A pure logic: favorites/hidden, comments/questions,
// seller ratings, saved searches/history/trending, view/click counters.
// No I/O here; route handlers (engagement-routes.ts) own D1 access.
// Isolation contract is the same as listings: country is the partition
// key, stamped from the account row / resolved browse country, never
// trusted from the client body.
import { normalizeArabic } from './logic.mjs';
import { majorToMinor } from './currency.mjs';
import { detectContentFlags } from './content-flags.mjs';

export const COMMENT_MAX_LENGTH = 2000;
export const QUESTION_MAX_LENGTH = 1000;
export const RATING_BODY_MAX_LENGTH = 1000;
export const COMMENTS_PER_HOUR = 20;
export const QUESTIONS_PER_HOUR = 20;
export const SAVED_SEARCH_MAX_PER_USER = 50;
export const SEARCH_HISTORY_MAX_PER_USER = 100;
// Trending: a query needs at least this many DISTINCT actors inside the
// window before it is shown, so one user's searches can never surface
// (privacy) or be inflated into a trend by a single actor.
export const TRENDING_MIN_ACTORS = 3;
export const TRENDING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
// Counter dedupe windows: one counted view per actor per listing per
// 30 minutes, one counted click per 10 minutes. Counts move only when a
// real dedupe-ledger row lands (migration 0005), never on a bare POST.
export const COUNTER_WINDOW_MS = Object.freeze({
  view: 30 * 60 * 1000,
  click: 10 * 60 * 1000,
});

// Malformed-input hardening (2026-12-22 full audit, cumulative on the
// phone-fold stage): every export fails closed on wrong types, throwing
// getters, inherited fields, invisible/bidi text, prototype-chain keys
// and unbounded work instead of throwing or passing junk through.
// Bidi controls, ZWSP, word joiner, BOM and C0/C1 controls are stripped
// from display text; ZWNJ/ZWJ are kept there (legitimate in Arabic-
// script words and emoji) but never count as visible content alone,
// and are stripped from identifiers, where a purely invisible value
// must never count as present.
const STRIP_DISPLAY = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;
const HAS_INVISIBLE = /[\u0000-\u0020\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff|]/;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_RAW_PAD = 4096;

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Own-property read only: inherited/polluted-prototype fields are not
 *  client input. Throwing getters propagate to the caller's catch. */
function own(body, field) {
  return Object.prototype.hasOwnProperty.call(body, field) ? body[field] : undefined;
}

/** Strip display-hostile chars and lone surrogates; keep ZWNJ/ZWJ. */
function cleanDisplay(text) {
  return text.replace(STRIP_DISPLAY, '')
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '');
}

/** Visible content: something remains after removing whitespace and
 *  every invisible/format char (incl. ZWNJ/ZWJ). */
function hasVisible(text) {
  return text.replace(/[\s\u200c\u200d]/g, '').length > 0;
}

/** Id shape shared by parent/listing/category/city/batch ids: 1..128
 *  chars, no whitespace/control/invisible/bidi, no '|' (signature
 *  separator), never a prototype-chain key. */
function isValidId(raw) {
  return typeof raw === 'string' && raw.length >= 1 && raw.length <= 128 &&
    !HAS_INVISIBLE.test(raw) && !DANGEROUS_KEYS.has(raw);
}

/** Client dedupe id (comment/question/rating/counter/search event):
 *  8..128 chars of a conservative alphabet, so it is safe as a unique key
 *  and can never smuggle SQL/URL structure. Returns null when invalid. */
export function parseClientId(raw) {
  if (typeof raw !== 'string' || raw.length > 1024) return null;
  const v = raw.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(v) ? v : null;
}

/** check-batch id list: comma-separated, 1..100 ids, each 1..128 chars
 *  without whitespace/control. Returns null on any malformed input
 *  (fail closed, never a partial answer that could leak by omission). */
export function parseIdBatch(raw) {
  // Cap before split: 100 ids x 128 chars + commas + padding fits well
  // under 20,000; anything longer is junk, not work to materialise.
  if (typeof raw !== 'string' || raw.length > 20000 || raw.trim() === '') return null;
  const parts = raw.split(',');
  if (parts.length === 0 || parts.length > 100) return null;
  const seen = new Set();
  for (const part of parts) {
    const id = part.trim();
    if (!isValidId(id)) return null;
    seen.add(id);
  }
  return [...seen];
}

// Separators people actually type inside a phone number: spaces, dashes,
// parens, dots, underscores, slashes and the Arabic decimal/thousands
// separators (U+066B/U+066C). At most 2 between digits, 9+ digits total.
// Comma/colon/semicolon/pipe/Arabic-comma only count in tight 3-4 digit
// groups (010,0123,4567), so ordinary text like "model 2026, 50000 km"
// is not mistaken for a phone number.
const PHONE_LIKE = /(?:\+?\d[\s\-()._\/\u066b\u066c]{0,2}){9,}|(?:\d{3,4}[,;:|\u060c]){2,}\d{3,4}/;
// External-link heuristic: scheme (incl. hxxp defang), www, a bare
// domain on a wide TLD list with a normal, spaced or defanged dot, or
// a bare IPv4 address. Contact-bypass links wait for a moderator.
const LINK_LIKE = new RegExp(
  '(hxxps?|https?)\\s*:\\s*\\/\\/' +
  '|www\\s*(?:\\.|\\[\\.\\]|\\(\\.\\))' +
  '|\\b[a-z0-9][a-z0-9-]*\\s*(?:\\.|\\[\\.\\]|\\(\\.\\))\\s*' +
  '(com|net|org|io|me|co|eg|sa|ae|kw|qa|bh|om|ly|gl|gd|app|site|online|' +
  'store|xyz|top|click|link|info|biz|tv|cc|ws|mobi|name|pro|tech|live|' +
  'shop|chat|social|page|website|space|fun|vip|club|press|host|pw|su|' +
  'ru|cn|uk|de|fr|it|es|nl|us|ca|au|in|pk|bd|lk|np|ph|id|my|sg|th|vn|' +
  'jp|kr|br|mx|ar|tr|ir|iq|jo|lb|ps|ye|sd|ma|dz|tn)\\b' +
  '|\\b\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\b',
  'i',
);

/** Fold text before the phone/link heuristics: normalizeArabic converts
 *  Arabic-Indic and Extended Arabic-Indic digits to ASCII, NFKC folds
 *  fullwidth digits, and invisible/format chars (zero-width, bidi marks)
 *  are stripped, so a number written the way Arabic speakers actually
 *  type it (or split with zero-width chars) cannot slip past a heuristic
 *  that only ever saw ASCII digits. */
function foldForModeration(text) {
  return normalizeArabic(text);
}

/** First-line moderation: comments/questions carrying a phone number or
 *  an external link wait in 'pending' for a moderator instead of going
 *  public instantly (contact-bypass / spam guard). Everything else is
 *  approved immediately; moderators can still hide/delete afterwards.
 *  Absent text (null/undefined) has nothing to moderate; any other
 *  non-string or oversized input fails closed to 'pending' (callers
 *  pass validated strings of at most COMMENT_MAX_LENGTH). */
export function moderationStateForText(text) {
  if (text === null || text === undefined) return 'approved';
  if (typeof text !== 'string' || text.length > 10000) return 'pending';
  const t = foldForModeration(text);
  return PHONE_LIKE.test(t) || LINK_LIKE.test(t) ? 'pending' : 'approved';
}

/** S08-A: comments/questions also wait for a moderator when the
 *  deterministic content scan trips (built-in banned seed,
 *  external_link, bank_request, offsite_contact -- the same
 *  producer as listing publish). Country banned_words are
 *  layered on in engagement-routes, which owns D1 access.
 *  Answers/ratings keep moderationStateForText only: there a
 *  pending verdict is a hard 400, and an honest review saying
 *  "طلب تحويل بنكي" must not be blocked outright. */
export function contentModerationStateForText(text) {
  if (moderationStateForText(text) === 'pending') return 'pending';
  if (typeof text !== 'string') return 'approved';
  return detectContentFlags(text).length > 0
    ? 'pending' : 'approved';
}

function validateTextBody(body, field, maxLength) {
  if (!isPlainObject(body)) return { ok: false, errors: ['body_invalid'] };
  const raw = own(body, field);
  if (typeof raw !== 'string') return { ok: false, errors: [`${field}_required`] };
  if (raw.length > maxLength + MAX_RAW_PAD) {
    return { ok: false, errors: [`${field}_too_long`] };
  }
  const value = cleanDisplay(raw).trim();
  if (!hasVisible(value)) return { ok: false, errors: [`${field}_required`] };
  if (value.length > maxLength) return { ok: false, errors: [`${field}_too_long`] };
  return { ok: true, errors: [], value };
}

export function validateCommentInput(body) {
  try {
    // S17 contract repair: web/mobile send {text, client_comment_id};
    // the canonical names are {body, client_id}. Accept both, with
    // the canonical name winning when both are present.
    const aliased = isPlainObject(body)
      ? { ...body,
          body: own(body, 'body') ?? own(body, 'text'),
          client_id: own(body, 'client_id') ??
            own(body, 'client_comment_id') }
      : body;
    const text = validateTextBody(aliased, 'body', COMMENT_MAX_LENGTH);
    if (!text.ok) return text;
    const clientId = parseClientId(own(aliased, 'client_id'));
    if (clientId === null) return { ok: false, errors: ['client_id_invalid'] };
    let parentId = null;
    const rawParent = own(aliased, 'parent_id');
    if (rawParent !== undefined && rawParent !== null && rawParent !== '') {
      if (!isValidId(rawParent)) {
        return { ok: false, errors: ['parent_id_invalid'] };
      }
      parentId = rawParent;
    }
    return {
      ok: true,
      errors: [],
      value: {
        body: text.value,
        client_id: clientId,
        parent_id: parentId,
        moderation_state: contentModerationStateForText(text.value),
      },
    };
  } catch { return { ok: false, errors: ['body_invalid'] }; }
}

export function validateQuestionInput(body) {
  try {
    const text = validateTextBody(body, 'question', QUESTION_MAX_LENGTH);
    if (!text.ok) return text;
    const clientId = parseClientId(own(body, 'client_id'));
    if (clientId === null) return { ok: false, errors: ['client_id_invalid'] };
    return {
      ok: true,
      errors: [],
      value: {
        question: text.value,
        client_id: clientId,
        moderation_state: contentModerationStateForText(text.value),
      },
    };
  } catch { return { ok: false, errors: ['body_invalid'] }; }
}

export function validateAnswerInput(body) {
  try {
    const text = validateTextBody(body, 'answer', QUESTION_MAX_LENGTH);
    if (!text.ok) return text;
    return { ok: true, errors: [], value: { answer: text.value } };
  } catch { return { ok: false, errors: ['body_invalid'] }; }
}

/** Rating input. Protected fields (seller_id from path, buyer/country
 *  stamped by the handler, status) are never read from the body. */
export function validateRatingInput(body) {
  try {
    if (!isPlainObject(body)) return { ok: false, errors: ['body_invalid'] };
    const errors = [];
    const listingId = own(body, 'listing_id');
    if (!isValidId(listingId)) errors.push('listing_id_invalid');
    const stars = own(body, 'stars');
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) errors.push('stars_invalid');
    let text = '';
    const rawBody = own(body, 'body');
    if (rawBody !== undefined && rawBody !== null) {
      if (typeof rawBody !== 'string' || rawBody.length > RATING_BODY_MAX_LENGTH + MAX_RAW_PAD) {
        errors.push('body_too_long');
      } else {
        text = cleanDisplay(rawBody).trim();
        if (!hasVisible(text)) text = '';
        if (text.length > RATING_BODY_MAX_LENGTH) errors.push('body_too_long');
      }
    }
    let clientId = null;
    const rawClient = own(body, 'client_id');
    if (rawClient !== undefined && rawClient !== null && rawClient !== '') {
      clientId = parseClientId(rawClient);
      if (clientId === null) errors.push('client_id_invalid');
    }
    if (errors.length > 0) return { ok: false, errors };
    return {
      ok: true,
      errors: [],
      value: { listing_id: listingId, stars, body: text, client_id: clientId },
    };
  } catch { return { ok: false, errors: ['body_invalid'] }; }
}

/** Aggregate over REAL visible rating rows only. average is null (not 0,
 *  not invented) when there are no ratings. Only an array of rows with
 *  a numeric integer stars counts: string/boolean/array/BigInt/valueOf
 *  coercions never fabricate a rating. Work is capped at 100,000 rows
 *  (rows past the cap are never read). */
export function ratingAggregate(rows) {
  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let count = 0;
  let sum = 0;
  if (Array.isArray(rows)) {
    const limit = Math.min(rows.length, 100000);
    for (let i = 0; i < limit; i += 1) {
      let stars;
      try {
        const row = rows[i];
        stars = row !== null && typeof row === 'object' ? own(row, 'stars') : undefined;
      } catch { continue; }
      if (!Number.isInteger(stars) || stars < 1 || stars > 5) continue;
      distribution[stars] += 1;
      count += 1;
      sum += stars;
    }
  }
  return {
    count,
    average: count === 0 ? null : Math.round((sum / count) * 100) / 100,
    distribution,
  };
}

function optionalId(raw, field, errors) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (!isValidId(raw)) {
    errors.push(`${field}_invalid`);
    return null;
  }
  return raw;
}

function optionalPrice(raw, field, errors) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (!Number.isInteger(raw) || raw < 0 || raw > 1e12) {
    errors.push(`${field}_invalid`);
    return null;
  }
  return raw === 0 ? 0 : raw;
}

const CUSTOM_KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;
const CUSTOM_DANGEROUS = new Set(['__proto__', 'constructor', 'prototype']);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function customScalar(raw) {
  if (typeof raw === 'string') {
    const text = cleanDisplay(raw).trim();
    return text !== '' && text.length <= 200 ? text : undefined;
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && Math.abs(raw) <= 1e12 ? raw : undefined;
  }
  if (typeof raw === 'boolean') return raw;
  return undefined;
}
/** SavedSearchIn.custom_fields, bounded: backend validates the
 * filters against the taxonomy at save time
 * (build_custom_field_filters); workers has no taxonomy port, so
 * shape is bounded here (<=20 keys, scalar / any-of list /
 * {min,max} numeric-or-date range) and matching is exact.
 * Empty entries (null/''/[]) are dropped -- backend matching
 * skips them, so they carry no filter meaning. */
function cleanCustomFields(raw, errors) {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) {
    errors.push('custom_fields_invalid');
    return {};
  }
  const entries = Object.entries(raw);
  if (entries.length > 20) {
    errors.push('custom_fields_invalid');
    return {};
  }
  const out = {};
  for (const [key, value] of entries) {
    if (!CUSTOM_KEY_RE.test(key) || CUSTOM_DANGEROUS.has(key)) {
      errors.push('custom_fields_invalid');
      return {};
    }
    if (value === null || value === '' ||
        (Array.isArray(value) && !value.length)) continue;
    if (Array.isArray(value)) {
      if (value.length > 20) {
        errors.push('custom_fields_invalid');
        return {};
      }
      const list = value.map(customScalar);
      if (list.some((v) => v === undefined)) {
        errors.push('custom_fields_invalid');
        return {};
      }
      out[key] = list;
    } else if (isPlainObject(value)) {
      const keys = Object.keys(value);
      if (!keys.length || keys.some((k) => k !== 'min' && k !== 'max')) {
        errors.push('custom_fields_invalid');
        return {};
      }
      const range = {};
      for (const bound of ['min', 'max']) {
        const v = value[bound];
        if (v === undefined || v === null) continue;
        if (typeof v === 'number' && Number.isFinite(v) &&
            Math.abs(v) <= 1e12) range[bound] = v;
        else if (typeof v === 'string' && ISO_DATE_RE.test(v.trim()) &&
            !Number.isNaN(Date.parse(v.trim()))) range[bound] = v.trim();
        else {
          errors.push('custom_fields_invalid');
          return {};
        }
      }
      if (!Object.keys(range).length) {
        errors.push('custom_fields_invalid');
        return {};
      }
      if (typeof range.min === 'number' &&
          typeof range.max === 'number' && range.min > range.max) {
        errors.push('custom_fields_invalid');
        return {};
      }
      out[key] = range;
    } else {
      const scalar = customScalar(value);
      if (scalar === undefined) {
        errors.push('custom_fields_invalid');
        return {};
      }
      out[key] = scalar;
    }
  }
  return out;
}
/** Canonical custom_fields for the dedupe signature: sorted keys,
 * URI-escaped so a '|' inside a value can never shift field
 * boundaries. Empty custom_fields appends nothing, so legacy
 * signatures (and existing rows) dedupe byte-identically. */
export function customFieldsSignature(custom) {
  try {
    if (!isPlainObject(custom)) return '';
    const keys = Object.keys(custom).sort();
    if (!keys.length) return '';
    const canonical = {};
    for (const key of keys) canonical[key] = custom[key];
    return '|cf:' + encodeURIComponent(JSON.stringify(canonical));
  } catch { return ''; }
}


// S14 full saved-search filters. Every filter the web/mobile search
// screens can set is storable; a recognized filter with a malformed
// value is an explicit validation error, never a silent drop (the
// old contract dropped mobile category/price/location on the floor).
const SAVED_FILTER_ENUMS = {
  seller_type: ['individual', 'trader'],
  min_trust: ['contact_verified', 'established', 'trusted'],
  sort: ['newest', 'oldest', 'price_asc', 'price_desc', 'popular',
    'nearest', 'farthest', 'fastest_response', 'relevance'],
};
const SAVED_FILTER_IDS = ['subcategory_id', 'region_id', 'district_id',
  'location_id'];
const SAVED_FILTER_BOOLS = ['verified_only', 'has_real_price',
  'photo_only', 'has_video', 'phone_verified_only',
  'seller_verified_only', 'confirmed_deals_only'];
export function cleanSavedSearchFilters(raw, errors) {
  const out = {};
  if (raw === undefined || raw === null) return out;
  if (!isPlainObject(raw)) { errors.push('filters_invalid'); return out; }
  for (const key of SAVED_FILTER_IDS) {
    const v = optionalId(own(raw, key), key, errors);
    if (v !== null) out[key] = v;
  }
  for (const [key, allowed] of Object.entries(SAVED_FILTER_ENUMS)) {
    const v = own(raw, key);
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string' || !allowed.includes(v)) {
      errors.push(`${key}_invalid`);
    } else if (!(key === 'sort' && v === 'newest')) out[key] = v;
  }
  for (const key of SAVED_FILTER_BOOLS) {
    const v = own(raw, key);
    if (v === undefined || v === null || v === false) continue;
    if (v !== true) errors.push(`${key}_invalid`);
    else out[key] = true;
  }
  const rating = own(raw, 'min_rating');
  if (rating !== undefined && rating !== null && rating !== '') {
    const n = typeof rating === 'number' ? rating
      : typeof rating === 'string' && rating.trim() !== ''
        ? Number(rating) : NaN;
    if (!Number.isFinite(n) || n < 1 || n > 5) {
      errors.push('min_rating_invalid');
    } else out.min_rating = n;
  }
  const days = own(raw, 'days');
  if (days !== undefined && days !== null && days !== '') {
    const n = typeof days === 'number' ? days
      : typeof days === 'string' && /^\d{1,3}$/.test(days.trim())
        ? Number(days) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > 365) {
      errors.push('days_invalid');
    } else out.days = n;
  }
  return out;
}
/** Canonical filters for the dedupe signature (sorted keys). */
export function savedFiltersSignature(filters) {
  try {
    if (!isPlainObject(filters)) return '';
    const keys = Object.keys(filters).sort();
    if (!keys.length) return '';
    const canonical = {};
    for (const key of keys) canonical[key] = filters[key];
    return '|f:' + encodeURIComponent(JSON.stringify(canonical));
  } catch { return ''; }
}
function legacyMajorPrice(raw, field, errors, country) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = typeof raw === 'number' ? raw
    : typeof raw === 'string' && /^\d{1,12}(\.\d{1,3})?$/.test(raw.trim())
      ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > 1e10) {
    errors.push(`${field}_invalid`);
    return null;
  }
  return majorToMinor(n, country ?? 'SAR');
}
function legacySlug(raw, field, errors) {
  if (raw === undefined || raw === null || raw === '') return null;
  // Shape only -- the handler resolves country-fenced or rejects
  // explicitly. Slugs/ids carry no spaces; a city name may.
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > 120 ||
      (field !== 'city' && /[\s\u0000-\u001f\u007f]/.test(raw.trim()))) {
    errors.push(`${field}_invalid`);
    return null;
  }
  return cleanDisplay(raw).trim();
}

/** Saved-search input. Country/category/city country checks happen in
 *  the handler + DB triggers; here only shape. At least one of q /
 *  category / city / price bound must be present (an empty saved search
 *  is a whole-country firehose, not a search). An invisible-only or
 *  punctuation-only q is not a search. */
export function validateSavedSearchInput(body, country) {
  try {
    if (!isPlainObject(body)) return { ok: false, errors: ['body_invalid'] };
    const errors = [];
    let name = '';
    const rawName = own(body, 'name');
    if (rawName !== undefined && rawName !== null) {
      if (typeof rawName !== 'string' || rawName.length > 80 + MAX_RAW_PAD) {
        errors.push('name_invalid');
      } else {
        name = cleanDisplay(rawName).trim();
        if (!hasVisible(name)) name = '';
        if (name.length > 80) errors.push('name_invalid');
      }
    }
    let q = '';
    const rawQ = own(body, 'q');
    if (rawQ !== undefined && rawQ !== null) {
      if (typeof rawQ !== 'string' || rawQ.length > 200 + MAX_RAW_PAD) {
        errors.push('q_invalid');
      } else {
        q = cleanDisplay(rawQ).replace(/\s+/g, ' ').trim();
        if (q !== '' && !hasVisible(q)) q = '';
        if (q.length > 200) errors.push('q_invalid');
        else if (q !== '' && (normalizeArabic(q).match(/[\p{L}\p{N}]/gu) ?? []).length < 2) {
          errors.push('q_invalid');
        }
      }
    }
    const customFields = cleanCustomFields(
      own(body, 'custom_fields'), errors);
    const categoryId = optionalId(own(body, 'category_id'), 'category_id', errors);
    const cityId = optionalId(own(body, 'city_id'), 'city_id', errors);
    // Legacy client aliases (S14): mobile/web historically sent
    // category/subcategory slugs, city name, location/region/district
    // ids and major-unit min_price/max_price, all silently dropped.
    // They are now first-class input: prices convert to minor here,
    // slugs/names resolve country-fenced in the handler, and any
    // unresolvable value is an explicit error there.
    const legacy = {
      category: legacySlug(own(body, 'category'), 'category', errors),
      subcategory: legacySlug(own(body, 'subcategory'), 'subcategory', errors),
      city: legacySlug(own(body, 'city'), 'city', errors),
    };
    const filters = cleanSavedSearchFilters(own(body, 'filters'), errors);
    for (const key of SAVED_FILTER_IDS) {
      const top = optionalId(own(body, key), key, errors);
      if (top !== null) {
        if (filters[key] !== undefined && filters[key] !== top) {
          errors.push(`${key}_conflict`);
        } else filters[key] = top;
      }
    }
    for (const key of [...Object.keys(SAVED_FILTER_ENUMS),
        ...SAVED_FILTER_BOOLS, 'min_rating', 'days']) {
      if (own(body, key) !== undefined && own(body, key) !== null &&
          own(body, key) !== '' && own(body, key) !== false) {
        const top = cleanSavedSearchFilters({ [key]: own(body, key) }, errors);
        if (top[key] !== undefined) {
          if (filters[key] !== undefined && filters[key] !== top[key]) {
            errors.push(`${key}_conflict`);
          } else filters[key] = top[key];
        }
      }
    }
    let minPrice = optionalPrice(own(body, 'min_price_minor'), 'min_price_minor', errors);
    let maxPrice = optionalPrice(own(body, 'max_price_minor'), 'max_price_minor', errors);
    const legacyMin = legacyMajorPrice(own(body, 'min_price'), 'min_price', errors, country);
    const legacyMax = legacyMajorPrice(own(body, 'max_price'), 'max_price', errors, country);
    if (legacyMin !== null) {
      if (minPrice !== null && minPrice !== legacyMin) {
        errors.push('min_price_conflict');
      } else minPrice = legacyMin;
    }
    if (legacyMax !== null) {
      if (maxPrice !== null && maxPrice !== legacyMax) {
        errors.push('max_price_conflict');
      } else maxPrice = legacyMax;
    }
    if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
      errors.push('price_range_invalid');
    }
    if (q === '' && categoryId === null && cityId === null &&
        minPrice === null && maxPrice === null &&
        !legacy.category && !legacy.subcategory && !legacy.city &&
        !Object.keys(filters).length &&
        !Object.keys(customFields).length) {
      errors.push('search_empty');
    }
    if (errors.length > 0) return { ok: false, errors };
    const value = {
      name,
      q,
      q_norm: normalizeArabic(q).replace(/\s+/g, ' ').trim(),
      category_id: categoryId,
      city_id: cityId,
      min_price_minor: minPrice,
      max_price_minor: maxPrice,
      custom_fields: customFields,
      filters,
      legacy,
    };
    value.signature = savedSearchSignature(value);
    return { ok: true, errors: [], value };
  } catch { return { ok: false, errors: ['body_invalid'] }; }
}

/** Dedupe signature for a saved search (country is stamped separately;
 *  the unique key is (user_id, signature) and a user has one home
 *  country, so the signature itself needs no country part). Fields are
 *  backslash-escaped before joining so a '|' inside q can never shift
 *  field boundaries and collide two different searches into one
 *  signature; signatures without '|' or '\\' are byte-identical to
 *  the original format, so existing rows still dedupe. Junk fields
 *  (non-string, oversized, bad prices, throwing getters) count as
 *  empty instead of throwing or coercing. */
export function savedSearchSignature(value) {
  const text = (raw, cap) =>
    typeof raw === 'string' && raw.length <= cap ? raw : '';
  const price = (raw) =>
    Number.isInteger(raw) && raw >= 0 && raw <= 1e12 ? String(raw) : '';
  const esc = (s) => s.replaceAll('\\', '\\\\').replaceAll('|', '\\|');
  try {
    if (!isPlainObject(value)) return '||||';
    return [
      esc(text(own(value, 'q_norm'), 1000)),
      esc(text(own(value, 'category_id'), 128)),
      esc(text(own(value, 'city_id'), 128)),
      price(own(value, 'min_price_minor')),
      price(own(value, 'max_price_minor')),
    ].join('|') + customFieldsSignature(own(value, 'custom_fields')) +
      savedFiltersSignature(own(value, 'filters'));
  } catch { return '||||'; }
}

/** Normalize a raw search query for history/trending. Returns null when
 *  the query must not be recorded at all: fewer than 2 letters/digits
 *  after normalization (punctuation/invisible-only is not a search),
 *  or phone-like (a searched phone number is personal data, never a
 *  trend and never stored in the anonymized event ledger). The stored
 *  q is display-cleaned (bidi/control stripped) and whitespace-
 *  collapsed so variants of one query share one history/trending key. */
export function normalizeSearchQuery(raw) {
  if (typeof raw !== 'string' || raw.length > MAX_RAW_PAD) return null;
  const q = cleanDisplay(raw).replace(/\s+/g, ' ').trim();
  if (q.length === 0 || q.length > 200) return null;
  const qNorm = normalizeArabic(q).replace(/\s+/g, ' ').trim();
  // Phone check runs on the folded form: an Arabic-Indic-digit number is
  // still a phone number and must never be recorded (see above).
  if (PHONE_LIKE.test(qNorm)) return null;
  if ((qNorm.match(/[\p{L}\p{N}]/gu) ?? []).length < 2) return null;
  return { q, q_norm: qNorm };
}

/** Dedupe bucket for a counter event: floor(now / window). Same actor +
 *  listing + kind inside one bucket counts exactly once (DB unique).
 *  Only the two real kinds (own keys, never prototype-chain lookups
 *  like 'constructor' yielding NaN buckets) and a sane integer
 *  epoch-ms (2026-era callers pass Date.now()) produce a bucket. */
export function counterWindowBucket(kind, nowMs) {
  if (kind !== 'view' && kind !== 'click') return null;
  if (!Number.isInteger(nowMs) || nowMs < 0 || nowMs > 4102444800000) return null;
  return Math.floor(nowMs / COUNTER_WINDOW_MS[kind]);
}

/** Pagination offset from the query string: decimal digits only
 *  (Arabic-Indic/fullwidth digits folded, as users type them), 0..
 *  10000. Hex/exponent/boolean/array/BigInt coercions are junk, not
 *  offsets. Absent/empty means 0, as before. */
export function parseOffset(raw) {
  if (raw === null || raw === undefined || raw === '') return 0;
  if (typeof raw !== 'string' || raw.length > 32) return null;
  const folded = normalizeArabic(raw.trim());
  if (!/^\d+$/.test(folded)) return null;
  const n = Number(folded);
  return n <= 10000 ? n : null;
}
