// Phase 2 slice A pure logic: favorites/hidden, comments/questions,
// seller ratings, saved searches/history/trending, view/click counters.
// No I/O here; route handlers (engagement-routes.ts) own D1 access.
// Isolation contract is the same as listings: country is the partition
// key, stamped from the account row / resolved browse country, never
// trusted from the client body.
import { normalizeArabic } from './logic.mjs';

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

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Client dedupe id (comment/question/rating/counter/search event):
 *  8..128 chars of a conservative alphabet, so it is safe as a unique key
 *  and can never smuggle SQL/URL structure. Returns null when invalid. */
export function parseClientId(raw) {
  if (typeof raw !== 'string') return null;
  const v = raw.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(v) ? v : null;
}

/** check-batch id list: comma-separated, 1..100 ids, each 1..128 chars
 *  without whitespace/control. Returns null on any malformed input
 *  (fail closed, never a partial answer that could leak by omission). */
export function parseIdBatch(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const parts = raw.split(',').map((p) => p.trim());
  if (parts.length === 0 || parts.length > 100) return null;
  const seen = new Set();
  for (const part of parts) {
    if (part.length === 0 || part.length > 128 || /[\s\u0000-\u001f]/.test(part)) {
      return null;
    }
    seen.add(part);
  }
  return [...seen];
}

const PHONE_LIKE = /(?:\+?\d[\s\-()]{0,2}){9,}/;
const LINK_LIKE = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|me|co|eg|sa|ae|kw|qa|bh|om)\b)/i;

/** First-line moderation: comments/questions carrying a phone number or
 *  an external link wait in 'pending' for a moderator instead of going
 *  public instantly (contact-bypass / spam guard). Everything else is
 *  approved immediately; moderators can still hide/delete afterwards. */
export function moderationStateForText(text) {
  const t = String(text ?? '');
  return PHONE_LIKE.test(t) || LINK_LIKE.test(t) ? 'pending' : 'approved';
}

function validateTextBody(body, field, maxLength) {
  if (!isPlainObject(body)) return { ok: false, errors: ['body_invalid'] };
  const raw = body[field];
  if (typeof raw !== 'string') return { ok: false, errors: [`${field}_required`] };
  const value = raw.trim();
  if (value.length === 0) return { ok: false, errors: [`${field}_required`] };
  if (value.length > maxLength) return { ok: false, errors: [`${field}_too_long`] };
  return { ok: true, errors: [], value };
}

export function validateCommentInput(body) {
  const text = validateTextBody(body, 'body', COMMENT_MAX_LENGTH);
  if (!text.ok) return text;
  const clientId = parseClientId(body.client_id);
  if (clientId === null) return { ok: false, errors: ['client_id_invalid'] };
  let parentId = null;
  if (body.parent_id !== undefined && body.parent_id !== null && body.parent_id !== '') {
    if (typeof body.parent_id !== 'string' || body.parent_id.length > 128 ||
        /[\s\u0000-\u001f]/.test(body.parent_id)) {
      return { ok: false, errors: ['parent_id_invalid'] };
    }
    parentId = body.parent_id;
  }
  return {
    ok: true,
    errors: [],
    value: {
      body: text.value,
      client_id: clientId,
      parent_id: parentId,
      moderation_state: moderationStateForText(text.value),
    },
  };
}

export function validateQuestionInput(body) {
  const text = validateTextBody(body, 'question', QUESTION_MAX_LENGTH);
  if (!text.ok) return text;
  const clientId = parseClientId(body.client_id);
  if (clientId === null) return { ok: false, errors: ['client_id_invalid'] };
  return {
    ok: true,
    errors: [],
    value: {
      question: text.value,
      client_id: clientId,
      moderation_state: moderationStateForText(text.value),
    },
  };
}

export function validateAnswerInput(body) {
  const text = validateTextBody(body, 'answer', QUESTION_MAX_LENGTH);
  if (!text.ok) return text;
  return { ok: true, errors: [], value: { answer: text.value } };
}

/** Rating input. Protected fields (seller_id from path, buyer/country
 *  stamped by the handler, status) are never read from the body. */
export function validateRatingInput(body) {
  if (!isPlainObject(body)) return { ok: false, errors: ['body_invalid'] };
  const errors = [];
  const listingId = body.listing_id;
  if (typeof listingId !== 'string' || listingId.trim() === '' || listingId.length > 128 ||
      /[\s\u0000-\u001f]/.test(listingId)) {
    errors.push('listing_id_invalid');
  }
  const stars = body.stars;
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) errors.push('stars_invalid');
  let text = '';
  if (body.body !== undefined && body.body !== null) {
    if (typeof body.body !== 'string' || body.body.trim().length > RATING_BODY_MAX_LENGTH) {
      errors.push('body_too_long');
    } else {
      text = body.body.trim();
    }
  }
  let clientId = null;
  if (body.client_id !== undefined && body.client_id !== null && body.client_id !== '') {
    clientId = parseClientId(body.client_id);
    if (clientId === null) errors.push('client_id_invalid');
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    value: { listing_id: listingId, stars, body: text, client_id: clientId },
  };
}

/** Aggregate over REAL visible rating rows only. average is null (not 0,
 *  not invented) when there are no ratings. */
export function ratingAggregate(rows) {
  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let count = 0;
  let sum = 0;
  for (const row of rows ?? []) {
    const stars = Number(row?.stars);
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) continue;
    distribution[stars] += 1;
    count += 1;
    sum += stars;
  }
  return {
    count,
    average: count === 0 ? null : Math.round((sum / count) * 100) / 100,
    distribution,
  };
}

function optionalId(raw, field, errors) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || raw.length > 128 || /[\s\u0000-\u001f]/.test(raw)) {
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
  return raw;
}

/** Saved-search input. Country/category/city country checks happen in
 *  the handler + DB triggers; here only shape. At least one of q /
 *  category / city / price bound must be present (an empty saved search
 *  is a whole-country firehose, not a search). */
export function validateSavedSearchInput(body) {
  if (!isPlainObject(body)) return { ok: false, errors: ['body_invalid'] };
  const errors = [];
  let name = '';
  if (body.name !== undefined && body.name !== null) {
    if (typeof body.name !== 'string' || body.name.trim().length > 80) {
      errors.push('name_invalid');
    } else {
      name = body.name.trim();
    }
  }
  let q = '';
  if (body.q !== undefined && body.q !== null) {
    if (typeof body.q !== 'string' || body.q.trim().length > 200) {
      errors.push('q_invalid');
    } else {
      q = body.q.trim();
    }
  }
  const categoryId = optionalId(body.category_id, 'category_id', errors);
  const cityId = optionalId(body.city_id, 'city_id', errors);
  const minPrice = optionalPrice(body.min_price_minor, 'min_price_minor', errors);
  const maxPrice = optionalPrice(body.max_price_minor, 'max_price_minor', errors);
  if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
    errors.push('price_range_invalid');
  }
  if (q === '' && categoryId === null && cityId === null &&
      minPrice === null && maxPrice === null) {
    errors.push('search_empty');
  }
  if (errors.length > 0) return { ok: false, errors };
  const value = {
    name,
    q,
    q_norm: normalizeArabic(q),
    category_id: categoryId,
    city_id: cityId,
    min_price_minor: minPrice,
    max_price_minor: maxPrice,
  };
  value.signature = savedSearchSignature(value);
  return { ok: true, errors: [], value };
}

/** Dedupe signature for a saved search (country is stamped separately;
 *  the unique key is (user_id, signature) and a user has one home
 *  country, so the signature itself needs no country part). */
export function savedSearchSignature(value) {
  return [
    value.q_norm ?? '',
    value.category_id ?? '',
    value.city_id ?? '',
    value.min_price_minor ?? '',
    value.max_price_minor ?? '',
  ].join('|');
}

/** Normalize a raw search query for history/trending. Returns null when
 *  the query must not be recorded at all: too short after normalization,
 *  or phone-like (a searched phone number is personal data, never a
 *  trend and never stored in the anonymized event ledger). */
export function normalizeSearchQuery(raw) {
  if (typeof raw !== 'string') return null;
  const q = raw.trim();
  if (q.length === 0 || q.length > 200) return null;
  if (PHONE_LIKE.test(q)) return null;
  const qNorm = normalizeArabic(q);
  if (qNorm.length < 2) return null;
  return { q, q_norm: qNorm };
}

/** Dedupe bucket for a counter event: floor(now / window). Same actor +
 *  listing + kind inside one bucket counts exactly once (DB unique). */
export function counterWindowBucket(kind, nowMs) {
  const window = COUNTER_WINDOW_MS[kind];
  if (!window || !Number.isFinite(nowMs)) return null;
  return Math.floor(nowMs / window);
}

export function parseOffset(raw) {
  if (raw === null || raw === undefined || raw === '') return 0;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 10000 ? n : null;
}
