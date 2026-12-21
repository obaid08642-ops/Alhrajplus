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

/** Desired-state follow flag: absent = legacy toggle (null); explicit
 *  true/false (or 1/0) converges on retries; anything else is malformed
 *  ('invalid') and must fail closed, never toggle by accident. */
export function parseFollowingParam(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const v = String(raw).trim().toLowerCase();
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  return 'invalid';
}

/** Legacy feed limit: default 20, numeric values clamp to 1..20;
 *  non-numeric input is malformed (null), not silently defaulted. */
export function parseFeedLimit(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return FEED_MAX_LIMIT;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(1, Math.min(FEED_MAX_LIMIT, Math.trunc(n)));
}

/** Recommended split (legacy): with a category, 60% of the limit is the
 *  category-newest slice and trending fills the remainder (including
 *  whatever a thin category slice could not supply). */
export function recommendedSplit(limit, hasCategory) {
  const category = hasCategory ? Math.max(1, Math.trunc(limit * 0.6)) : 0;
  return { category, trending: Math.max(0, limit - category) };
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
  if (attrs.listing_format === 'story') return true;
  if (attrs.listing_format !== undefined && attrs.listing_format !== null &&
      attrs.listing_format !== '') return false;
  return attrs.is_story === true;
}

/** Force the story marker on create: client attrs can add fields but
 *  can never un-story (or pre-story another format) the row. */
export function storyAttrs(attrs) {
  const base = isPlainObject(attrs) ? { ...attrs } : {};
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
  const hasBody = typeof body.body === 'string';
  const hasText = typeof body.text === 'string';
  if (hasBody && hasText && body.body.trim() !== body.text.trim()) {
    return { ok: false, errors: ['body_conflict'] };
  }
  const raw = hasBody ? body.body : hasText ? body.text : null;
  if (raw === null) return { ok: false, errors: ['body_required'] };
  const value = raw.trim();
  if (value.length === 0) return { ok: false, errors: ['body_required'] };
  if (value.length > COMMENT_MAX_LENGTH) {
    return { ok: false, errors: ['body_too_long'] };
  }
  return {
    ok: true,
    errors: [],
    value: { body: value, moderation_state: moderationStateForText(value) },
  };
}
