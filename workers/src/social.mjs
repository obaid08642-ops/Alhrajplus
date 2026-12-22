// Phase 2 social slice pure logic: seller/category follows, recommended
// + story feeds, comment edit. No I/O; social-routes.ts owns D1 access.
// Legacy contracts (backend/server.py): follow is an idempotent
// desired-state write (?following=true/false) with bare POST keeping the
// legacy toggle; recommended = 60% category-newest + trending fill,
// limit clamped 1..20, anonymous-friendly; stories = story-format
// listings inside the public country boundary, limit clamped 1..20.
// Country is stamped from the account row / resolved browse country,
// never trusted from the client body.
import { COMMENT_MAX_LENGTH, moderationStateForText } from './engagement.mjs';

// Legacy row cap for follows (storage/fan-out abuse vector).
export const FOLLOW_MAX_PER_USER = 1000;
// Legacy feed hard cap: never more than 20 per recommended/stories call.
export const FEED_MAX_LIMIT = 20;
export const RECOMMENDED_TRENDING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// Property reads on caller-built objects can throw (getters); a malformed
// input must fail closed, never crash the route.
function safeGet(obj, key) {
  try { return obj[key]; } catch { return undefined; }
}

// Fold Arabic-Indic / Eastern Arabic / fullwidth digits to ASCII so a
// limit typed on an Arabic keyboard parses like its Latin twin.
function foldDigits(v) {
  return v.replace(/[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]/g, (ch) => {
    const c = ch.codePointAt(0);
    const base = c >= 0xff10 ? 0xff10 : c >= 0x06f0 ? 0x06f0 : 0x0660;
    return String(c - base);
  });
}

/** Desired-state follow flag: absent = legacy toggle (null); explicit
 *  true/false (or 1/0) converges on retries; anything else is malformed
 *  ('invalid') and must fail closed, never toggle by accident. */
export function parseFollowingParam(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'boolean') return raw;
  if (raw === 1) return true;
  if (raw === 0) return false;
  // Only a real string may spell the flag: arrays/objects that merely
  // stringify to 'true' are malformed, never a desired-state write.
  if (typeof raw !== 'string') return 'invalid';
  const v = foldDigits(raw).trim().toLowerCase();
  if (v === '') return null;
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  return 'invalid';
}

/** Legacy feed limit: default 20, numeric values clamp to 1..20;
 *  non-numeric input is malformed (null), not silently defaulted. */
export function parseFeedLimit(raw) {
  if (raw === null || raw === undefined) return FEED_MAX_LIMIT;
  let n;
  if (typeof raw === 'number') {
    n = raw;
  } else if (typeof raw === 'string') {
    const v = foldDigits(raw).trim();
    if (v === '') return FEED_MAX_LIMIT;
    // Plain decimal only: hex/exponent spellings and coerced
    // booleans/arrays/objects are malformed, not a limit.
    if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(v)) return null;
    n = Number(v);
  } else {
    return null;
  }
  if (!Number.isFinite(n)) return null;
  return Math.max(1, Math.min(FEED_MAX_LIMIT, Math.trunc(n)));
}

/** Recommended split (legacy): with a category, 60% of the limit is the
 *  category-newest slice and trending fills the remainder (including
 *  whatever a thin category slice could not supply). */
export function recommendedSplit(limit, hasCategory) {
  // Defensive clamp: a non-finite / fractional / oversized limit must
  // never leak NaN, fractional or unbounded slice sizes to D1 LIMITs.
  const total = typeof limit === 'number' && Number.isFinite(limit)
    ? Math.max(0, Math.min(FEED_MAX_LIMIT, Math.trunc(limit)))
    : 0;
  const category = hasCategory === true && total > 0
    ? Math.min(total, Math.max(1, Math.trunc(total * 0.6)))
    : 0;
  return { category, trending: total - category };
}

/** Category follow name: a taxonomy slug, shape-checked before lookup.
 *  Resolution to a category row happens in the actor's country only. */
export function parseCategoryName(raw) {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9_-]{0,79}$/.test(v) ? v : null;
}

/** Story marker lives in listing attrs (legacy listing_format='story',
 *  legacy is_story=true rows match too; an explicit non-story format
 *  never resurrects as a story). */
export function isStoryAttrs(attrs) {
  if (!isPlainObject(attrs)) return false;
  const format = safeGet(attrs, 'listing_format');
  if (typeof format === 'string' && format.trim().toLowerCase() === 'story') {
    return true;
  }
  if (format !== undefined && format !== null &&
      !(typeof format === 'string' && format.trim() === '')) return false;
  const legacy = safeGet(attrs, 'is_story');
  // Legacy rows may carry the flag as 1 / 'true' after D1 round-trips.
  return legacy === true || legacy === 1 ||
    (typeof legacy === 'string' && legacy.trim().toLowerCase() === 'true');
}

/** Force the story marker on create: client attrs can add fields but
 *  can never un-story (or pre-story another format) the row. */
export function storyAttrs(attrs) {
  const base = {};
  if (isPlainObject(attrs)) {
    let keys = [];
    try { keys = Object.keys(attrs); } catch { keys = []; }
    for (const key of keys) {
      // Never carry prototype-polluting keys into a stored attrs blob.
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      const value = safeGet(attrs, key);
      if (value !== undefined) base[key] = value;
    }
  }
  delete base.is_story;
  return { ...base, listing_format: 'story' };
}

/** Comment edit input. Only the text is editable; protected fields
 *  (author/listing/country/status/moderation) are never read from the
 *  body. `body` is the workers field, `text` the legacy alias; both
 *  present and disagreeing is malformed. Edited text is re-moderated
 *  with the same first-line heuristic as create. */
export function validateCommentEditInput(body) {
  if (!isPlainObject(body)) return { ok: false, errors: ['body_invalid'] };
  const rawBody = safeGet(body, 'body');
  const rawText = safeGet(body, 'text');
  // A present-but-non-string field is malformed; silently falling back
  // to the alias would edit the comment to text the client did not
  // unambiguously send.
  if ((rawBody !== undefined && rawBody !== null && typeof rawBody !== 'string') ||
      (rawText !== undefined && rawText !== null && typeof rawText !== 'string')) {
    return { ok: false, errors: ['body_invalid'] };
  }
  const hasBody = typeof rawBody === 'string';
  const hasText = typeof rawText === 'string';
  if (hasBody && hasText && rawBody.trim() !== rawText.trim()) {
    return { ok: false, errors: ['body_conflict'] };
  }
  const raw = hasBody ? rawBody : hasText ? rawText : null;
  if (raw === null) return { ok: false, errors: ['body_required'] };
  const value = raw.trim();
  // Zero-width / BOM-only text is empty content, not a comment.
  if (value.replace(/[\u200b-\u200f\ufeff]/g, '').trim().length === 0) {
    return { ok: false, errors: ['body_required'] };
  }
  if (value.length > COMMENT_MAX_LENGTH) {
    return { ok: false, errors: ['body_too_long'] };
  }
  return {
    ok: true,
    errors: [],
    value: { body: value, moderation_state: moderationStateForText(value) },
  };
}
