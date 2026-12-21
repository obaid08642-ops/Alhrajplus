// Phase 2 slice A routes: favorites, hidden listings, comments/questions,
// seller ratings, saved searches + search history + trending, and atomic
// view/click counters.
//
// Isolation contract (same as listings-routes): country is the partition
// key. Personal routes are scoped to the account's HOME country stamped
// from the users row; a foreign-country listing/seller/comment simply
// does not exist here (404, indistinguishable from missing). Guest reads
// (comments, questions, ratings, trending) resolve ONE browse country
// and carry a structural country_code predicate. Guests can read and
// count views/clicks; posting/favoriting/rating/saving needs a session.
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { clampLimit, dbForCountry, filterCountryRows } from './logic.mjs';
import { publicListing, type ListingDbRow } from './listings.mjs';
import { expandedFtsQuery, loadSynonymMap } from './search-expand.mjs';
import {
  LISTING_COLUMNS,
  clientCountryMismatch,
  dbNotConfigured,
  isActor,
  listingNotFound,
  optionalActor,
  publicCacheHeaders,
  readBody,
  requireActor,
  resolveRequestCountry,
  type Actor,
} from './listings-routes.ts';
async function pairBlocked(
  db: D1Database, country: string, a: string, b: string,
): Promise<boolean> {
  if (a === b) return false;
  const row = await db
    .prepare(
      'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
        '((blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?))',
    )
    .bind(country, a, b, b, a)
    .first<{ x: number }>();
  return row !== null;
}

import {
  COMMENTS_PER_HOUR,
  QUESTIONS_PER_HOUR,
  SAVED_SEARCH_MAX_PER_USER,
  SEARCH_HISTORY_MAX_PER_USER,
  TRENDING_MIN_ACTORS,
  TRENDING_WINDOW_MS,
  counterWindowBucket,
  normalizeSearchQuery,
  parseClientId,
  parseIdBatch,
  parseOffset,
  validateAnswerInput,
  validateCommentInput,
  validateQuestionInput,
  moderationStateForText,
  validateRatingInput,
  validateSavedSearchInput,
} from './engagement.mjs';

interface ListingJoinRow extends ListingDbRow {
  seller_has_phone?: number;
  marked_at?: number;
}
interface CommentRow {
  id: string; listing_id: string; country_code: string; author_id: string;
  author_name: string; parent_id: string | null; body: string;
  status: string; moderation_state: string; seller_id: string;
  created_at: number; updated_at: number;
}
interface QuestionRow {
  id: string; listing_id: string; country_code: string; asker_id: string;
  asker_name: string; question: string; answer: string | null;
  answered_at: number | null; status: string; moderation_state: string;
  seller_id: string; created_at: number; updated_at: number;
}
interface RatingRow {
  id: string; country_code: string; seller_id: string; buyer_id: string;
  buyer_name?: string; listing_id: string; stars: number; body: string;
  status: string; created_at: number; updated_at: number;
}

const PUBLIC_STATUSES = "('active', 'paused', 'sold', 'expired')";

function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Personal-route country guard: an explicit country that disagrees with
 *  the account home country is a 409 switch-required (never a silent
 *  cross-country read/write); conflicting/unsupported params are 400. */
function personalCountryGuard(
  request: Request,
  url: URL,
  env: Env,
  actor: Actor,
): Response | null {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  if (resolved.explicit && resolved.country !== actor.user.country_code) {
    return errorJson(409, 'country_switch_required', 'country_switch_required', {
      home_country: actor.user.country_code,
      requested_country: resolved.country,
    });
  }
  return null;
}

function paging(url: URL): { limit: number; offset: number } | { error: Response } {
  const offset = parseOffset(url.searchParams.get('offset'));
  if (offset === null) return { error: errorJson(400, 'offset_invalid', 'offset_invalid') };
  return { limit: clampLimit(url.searchParams.get('limit')), offset };
}

/** Listing that may be favorited/hidden/commented on: in the actor's
 *  country, not deleted, and either publicly listable or the actor's own.
 *  Foreign, pending-of-others, rejected and missing are all the same 404. */
async function loadEngageableListing(
  actor: Actor,
  id: string,
): Promise<ListingJoinRow | null> {
  const row = await actor.db
    .prepare(
      `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
        'WHERE l.id = ? AND l.country_code = ? AND l.deleted_at IS NULL',
    )
    .bind(id, actor.user.country_code)
    .first<ListingJoinRow>();
  if (!row || row.country_code !== actor.user.country_code) return null;
  const engageable =
    ['active', 'paused', 'sold', 'expired'].includes(row.status) ||
    row.seller_id === actor.user.id;
  return engageable ? row : null;
}

async function loadPublicListing(
  db: D1Database,
  country: string,
  id: string,
): Promise<ListingJoinRow | null> {
  const row = await db
    .prepare(
      `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
        'WHERE l.id = ? AND l.country_code = ? AND l.deleted_at IS NULL',
    )
    .bind(id, country)
    .first<ListingJoinRow>();
  if (!row || row.country_code !== country) return null;
  const visible =
    row.status === 'active' && (row.expires_at === null || row.expires_at > Date.now());
  return visible ? row : null;
}

// ---------------------------------------------------------------------------
// Favorites + hidden listings (same shape, different table)
// ---------------------------------------------------------------------------

type MarkTable = 'favorites' | 'hidden_listings';
const MARK_KEY: Record<MarkTable, string> = {
  favorites: 'favorite',
  hidden_listings: 'hidden',
};

async function listMarks(
  request: Request, env: Env, url: URL, table: MarkTable,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/${table === 'favorites' ? 'favorites' : 'hidden-listings'}`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const page = paging(url);
  if ('error' in page) return page.error;
  const country = actor.user.country_code;
  const where =
    `m.user_id = ? AND m.country_code = ? AND l.country_code = ? ` +
    `AND l.deleted_at IS NULL AND (l.status IN ${PUBLIC_STATUSES} OR l.seller_id = ?)`;
  const totalRow = await actor.db
    .prepare(`SELECT COUNT(*) AS n FROM ${table} m JOIN listings l ON l.id = m.listing_id WHERE ${where}`)
    .bind(actor.user.id, country, country, actor.user.id)
    .first<{ n: number }>();
  const { results } = await actor.db
    .prepare(
      `SELECT ${LISTING_COLUMNS}, m.created_at AS marked_at FROM ${table} m ` +
        'JOIN listings l ON l.id = m.listing_id JOIN users u ON u.id = l.seller_id ' +
        `WHERE ${where} ORDER BY m.created_at DESC, l.id DESC LIMIT ? OFFSET ?`,
    )
    .bind(actor.user.id, country, country, actor.user.id, page.limit, page.offset)
    .all<ListingJoinRow>();
  const items = filterCountryRows<ListingJoinRow>(results, country).map((row) => ({
    ...publicListing(row),
    [`${MARK_KEY[table]}_at`]: row.marked_at ?? null,
  }));
  return jsonNoStore({ items, country, limit: page.limit, offset: page.offset, total: totalRow?.n ?? 0 });
}

async function addMark(
  request: Request, env: Env, url: URL, table: MarkTable, id: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/favorites/${id}`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const listing = await loadEngageableListing(actor, id);
  if (!listing) return listingNotFound();
  const inserted = await actor.db
    .prepare(`INSERT OR IGNORE INTO ${table} (user_id, listing_id, country_code, created_at) VALUES (?, ?, ?, ?)`)
    .bind(actor.user.id, id, actor.user.country_code, Date.now())
    .run();
  const created = (inserted.meta?.changes ?? 0) > 0;
  const fresh = await actor.db
    .prepare('SELECT favorite_count FROM listings WHERE id = ?')
    .bind(id)
    .first<{ favorite_count: number }>();
  return jsonNoStore({
    listing_id: id,
    country_code: actor.user.country_code,
    [MARK_KEY[table]]: true,
    created,
    favorite_count: fresh?.favorite_count ?? listing.favorite_count,
  }, created ? 201 : 200);
}

async function removeMark(
  request: Request, env: Env, url: URL, table: MarkTable, id: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/favorites/${id}`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const removed = await actor.db
    .prepare(`DELETE FROM ${table} WHERE user_id = ? AND listing_id = ? AND country_code = ?`)
    .bind(actor.user.id, id, actor.user.country_code)
    .run();
  if ((removed.meta?.changes ?? 0) === 0) {
    // Nothing to remove: a foreign/missing listing is still a 404, an
    // in-country listing is an idempotent success.
    const listing = await loadEngageableListing(actor, id);
    if (!listing) return listingNotFound();
  }
  return jsonNoStore({
    listing_id: id,
    country_code: actor.user.country_code,
    [MARK_KEY[table]]: false,
    removed: (removed.meta?.changes ?? 0) > 0,
  });
}

async function checkMark(
  request: Request, env: Env, url: URL, table: MarkTable, id: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/favorites/${id}/check`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const listing = await loadEngageableListing(actor, id);
  if (!listing) return listingNotFound();
  const row = await actor.db
    .prepare(`SELECT 1 AS yes FROM ${table} WHERE user_id = ? AND listing_id = ? AND country_code = ?`)
    .bind(actor.user.id, id, actor.user.country_code)
    .first<{ yes: number }>();
  return jsonNoStore({
    listing_id: id,
    country_code: actor.user.country_code,
    [MARK_KEY[table]]: row !== null,
  });
}

async function checkMarksBatch(
  request: Request, env: Env, url: URL, table: MarkTable,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/favorites/check-batch');
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const ids = parseIdBatch(url.searchParams.get('ids'));
  if (ids === null) return errorJson(400, 'ids_invalid', 'ids_invalid');
  const placeholders = ids.map(() => '?').join(', ');
  const { results } = await actor.db
    .prepare(
      `SELECT listing_id FROM ${table} WHERE user_id = ? AND country_code = ? ` +
        `AND listing_id IN (${placeholders})`,
    )
    .bind(actor.user.id, actor.user.country_code, ...ids)
    .all<{ listing_id: string }>();
  const marked = new Set(results.map((r) => r.listing_id));
  // Foreign/missing ids answer false, same as unmarked (no existence oracle).
  const checks: Record<string, boolean> = {};
  for (const id of ids) checks[id] = marked.has(id);
  return jsonNoStore({ country_code: actor.user.country_code, checks });
}

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------

function publicComment(row: CommentRow) {
  return {
    id: row.id,
    listing_id: row.listing_id,
    country_code: row.country_code,
    parent_id: row.parent_id,
    body: row.body,
    status: row.status,
    moderation_state: row.moderation_state,
    author: { id: row.author_id, display_name: row.author_name },
    is_seller: row.author_id === row.seller_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function listComments(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const page = paging(url);
  if ('error' in page) return page.error;
  const actor = await optionalActor(request, env);
  let listing = await loadPublicListing(db, country, listingId);
  if (!listing && actor && actor.user.country_code === country) {
    const own = await loadEngageableListing(actor, listingId);
    if (own && (own.seller_id === actor.user.id ||
        actor.user.role === 'moderator' || actor.user.role === 'admin')) {
      listing = own;
    }
  }
  if (!listing) return listingNotFound();
  const viewerId = actor?.user.id ?? '';
  const isMod = actor !== null && actor.user.country_code === country &&
    (actor.user.role === 'moderator' || actor.user.role === 'admin');
  const isSeller = actor !== null && actor.user.id === listing.seller_id;
  const where =
    'c.listing_id = ? AND c.country_code = ? AND c.deleted_at IS NULL ' +
    "AND (c.status = 'visible' OR (? = 1 AND c.status = 'hidden')) " +
    "AND (c.moderation_state = 'approved' OR c.author_id = ? " +
    "     OR (? = 1 AND c.moderation_state = 'pending') OR ? = 1)";
  const binds = [listingId, country, isMod ? 1 : 0, viewerId, isSeller ? 1 : 0, isMod ? 1 : 0];
  const totalRow = await db
    .prepare(`SELECT COUNT(*) AS n FROM listing_comments c WHERE ${where}`)
    .bind(...binds)
    .first<{ n: number }>();
  const { results } = await db
    .prepare(
      'SELECT c.id, c.listing_id, c.country_code, c.author_id, u.display_name AS author_name, ' +
        'c.parent_id, c.body, c.status, c.moderation_state, l.seller_id, c.created_at, c.updated_at ' +
        'FROM listing_comments c JOIN users u ON u.id = c.author_id ' +
        `JOIN listings l ON l.id = c.listing_id WHERE ${where} ` +
        'ORDER BY c.created_at ASC, c.id ASC LIMIT ? OFFSET ?',
    )
    .bind(...binds, page.limit, page.offset)
    .all<CommentRow>();
  const items = filterCountryRows<CommentRow>(results, country).map(publicComment);
  const headers = actor ? { 'cache-control': 'private, no-store' } : publicCacheHeaders(country, explicit);
  return json(
    { items, country, listing_id: listingId, limit: page.limit, offset: page.offset, total: totalRow?.n ?? 0 },
    200, headers,
  );
}

async function loadComment(db: D1Database, id: string): Promise<CommentRow | null> {
  return db
    .prepare(
      'SELECT c.id, c.listing_id, c.country_code, c.author_id, u.display_name AS author_name, ' +
        'c.parent_id, c.body, c.status, c.moderation_state, l.seller_id, c.created_at, c.updated_at ' +
        'FROM listing_comments c JOIN users u ON u.id = c.author_id ' +
        'JOIN listings l ON l.id = c.listing_id WHERE c.id = ? AND c.deleted_at IS NULL',
    )
    .bind(id)
    .first<CommentRow>();
}

async function createComment(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'comment', `/api/listings/${listingId}/comments`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const listing = await loadEngageableListing(actor, listingId);
  const commentable = listing !== null &&
    ((listing.status === 'active' &&
      (listing.expires_at === null || listing.expires_at > Date.now())) ||
     listing.seller_id === actor.user.id);
  if (!listing || !commentable) return listingNotFound();
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const { ok, errors, value } = validateCommentInput(body);
  if (!ok || !value) return errorJson(400, 'validation_failed', 'validation_failed', { errors });
  if (await pairBlocked(actor.db, actor.user.country_code, actor.user.id, listing.seller_id)) {
    return listingNotFound();
  }
  // Dedupe: a retry with the same client_id returns the original row;
  // reusing the id for different content is a conflict, never a duplicate.
  const existing = await actor.db
    .prepare('SELECT id, listing_id, body, parent_id FROM listing_comments WHERE author_id = ? AND client_id = ?')
    .bind(actor.user.id, value.client_id)
    .first<{ id: string; listing_id: string; body: string; parent_id: string | null }>();
  if (existing) {
    if (existing.listing_id !== listingId || existing.body !== value.body ||
        (existing.parent_id ?? null) !== value.parent_id) {
      return errorJson(409, 'client_id_conflict', 'client_id_conflict');
    }
    const row = await loadComment(actor.db, existing.id);
    return jsonNoStore({ ...publicComment(row!), deduped: true });
  }
  if (value.parent_id !== null) {
    const parent = await actor.db
      .prepare(
        'SELECT id FROM listing_comments WHERE id = ? AND listing_id = ? AND country_code = ? ' +
          "AND status = 'visible' AND moderation_state = 'approved' AND deleted_at IS NULL",
      )
      .bind(value.parent_id, listingId, actor.user.country_code)
      .first<{ id: string }>();
    if (!parent) return errorJson(400, 'parent_invalid', 'parent_invalid');
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  // Atomic hourly cap: the insert only lands while under the limit.
  const inserted = await actor.db
    .prepare(
      'INSERT INTO listing_comments (id, listing_id, country_code, author_id, parent_id, body, ' +
        'status, moderation_state, client_id, created_at, updated_at) ' +
        "SELECT ?, ?, ?, ?, ?, ?, 'visible', ?, ?, ?, ? WHERE " +
        '(SELECT COUNT(*) FROM listing_comments WHERE author_id = ? AND created_at > ?) < ?',
    )
    .bind(
      id, listingId, actor.user.country_code, actor.user.id, value.parent_id, value.body,
      value.moderation_state, value.client_id, now, now,
      actor.user.id, now - 60 * 60 * 1000, COMMENTS_PER_HOUR,
    )
    .run();
  if ((inserted.meta?.changes ?? 0) === 0) {
    return errorJson(429, 'comment_rate_limited', 'comment_rate_limited');
  }
  const row = await loadComment(actor.db, id);
  return jsonNoStore(publicComment(row!), 201);
}

async function deleteComment(
  request: Request, env: Env, url: URL, commentId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'comment', `/api/listing-comments/${commentId}`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const row = await loadComment(actor.db, commentId);
  const allowed = row !== null && row.country_code === actor.user.country_code &&
    (row.author_id === actor.user.id || row.seller_id === actor.user.id ||
     actor.user.role === 'moderator' || actor.user.role === 'admin');
  if (!row || !allowed) {
    return errorJson(404, 'comment_not_found', 'comment_not_found');
  }
  const now = Date.now();
  await actor.db
    .prepare("UPDATE listing_comments SET status = 'deleted', deleted_at = ?, updated_at = ? WHERE id = ?")
    .bind(now, now, commentId)
    .run();
  return jsonNoStore({ success: true, id: commentId, status: 'deleted' });
}

async function moderateComment(
  request: Request, env: Env, url: URL, commentId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/listing-comments/${commentId}/moderate`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  if (actor.user.role !== 'moderator' && actor.user.role !== 'admin') {
    return errorJson(403, 'moderator_required', 'moderator_required');
  }
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const decision = typeof body.decision === 'string' ? body.decision : '';
  if (!['approve', 'reject', 'hide', 'unhide'].includes(decision)) {
    return errorJson(400, 'decision_invalid', 'decision_invalid');
  }
  const row = await loadComment(actor.db, commentId);
  if (!row || row.country_code !== actor.user.country_code) {
    return errorJson(404, 'comment_not_found', 'comment_not_found');
  }
  const reason = typeof body.reason === 'string' && body.reason.length <= 500 ? body.reason : null;
  const now = Date.now();
  const sets: Record<string, string> = {
    approve: "moderation_state = 'approved', status = 'visible'",
    reject: "moderation_state = 'rejected'",
    hide: "status = 'hidden'",
    unhide: "status = 'visible'",
  };
  await actor.db
    .prepare(
      `UPDATE listing_comments SET ${sets[decision]}, moderated_by = ?, moderated_at = ?, ` +
        'moderation_reason = ?, updated_at = ? WHERE id = ? AND country_code = ?',
    )
    .bind(actor.user.id, now, reason, now, commentId, actor.user.country_code)
    .run();
  const updated = await loadComment(actor.db, commentId);
  return jsonNoStore(publicComment(updated!));
}

// ---------------------------------------------------------------------------
// Questions (public Q&A on a listing; seller answers)
// ---------------------------------------------------------------------------

function publicQuestion(row: QuestionRow) {
  return {
    id: row.id,
    listing_id: row.listing_id,
    country_code: row.country_code,
    question: row.question,
    answer: row.answer,
    answered_at: row.answered_at,
    status: row.status,
    moderation_state: row.moderation_state,
    asker: { id: row.asker_id, display_name: row.asker_name },
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function loadQuestion(db: D1Database, id: string): Promise<QuestionRow | null> {
  return db
    .prepare(
      'SELECT q.id, q.listing_id, q.country_code, q.asker_id, u.display_name AS asker_name, ' +
        'q.question, q.answer, q.answered_at, q.status, q.moderation_state, l.seller_id, ' +
        'q.created_at, q.updated_at FROM listing_questions q ' +
        'JOIN users u ON u.id = q.asker_id JOIN listings l ON l.id = q.listing_id ' +
        'WHERE q.id = ?',
    )
    .bind(id)
    .first<QuestionRow>();
}

async function listQuestions(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const page = paging(url);
  if ('error' in page) return page.error;
  const actor = await optionalActor(request, env);
  let listing = await loadPublicListing(db, country, listingId);
  if (!listing && actor && actor.user.country_code === country) {
    const own = await loadEngageableListing(actor, listingId);
    if (own && (own.seller_id === actor.user.id ||
        actor.user.role === 'moderator' || actor.user.role === 'admin')) {
      listing = own;
    }
  }
  if (!listing) return listingNotFound();
  const viewerId = actor?.user.id ?? '';
  const isMod = actor !== null && actor.user.country_code === country &&
    (actor.user.role === 'moderator' || actor.user.role === 'admin');
  const isSeller = actor !== null && actor.user.id === listing.seller_id;
  const where =
    'q.listing_id = ? AND q.country_code = ? ' +
    "AND (q.status = 'visible' OR (? = 1 AND q.status = 'hidden')) " +
    "AND (q.moderation_state = 'approved' OR q.asker_id = ? " +
    "     OR (? = 1 AND q.moderation_state = 'pending') OR ? = 1)";
  const binds = [listingId, country, isMod ? 1 : 0, viewerId, isSeller ? 1 : 0, isMod ? 1 : 0];
  const totalRow = await db
    .prepare(`SELECT COUNT(*) AS n FROM listing_questions q WHERE ${where}`)
    .bind(...binds)
    .first<{ n: number }>();
  const { results } = await db
    .prepare(
      'SELECT q.id, q.listing_id, q.country_code, q.asker_id, u.display_name AS asker_name, ' +
        'q.question, q.answer, q.answered_at, q.status, q.moderation_state, l.seller_id, ' +
        'q.created_at, q.updated_at FROM listing_questions q ' +
        'JOIN users u ON u.id = q.asker_id JOIN listings l ON l.id = q.listing_id ' +
        `WHERE ${where} ORDER BY q.created_at ASC, q.id ASC LIMIT ? OFFSET ?`,
    )
    .bind(...binds, page.limit, page.offset)
    .all<QuestionRow>();
  const items = filterCountryRows<QuestionRow>(results, country).map(publicQuestion);
  const headers = actor ? { 'cache-control': 'private, no-store' } : publicCacheHeaders(country, explicit);
  return json(
    { items, country, listing_id: listingId, limit: page.limit, offset: page.offset, total: totalRow?.n ?? 0 },
    200, headers,
  );
}

async function createQuestion(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'comment', `/api/listings/${listingId}/questions`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const listing = await loadEngageableListing(actor, listingId);
  const askable = listing !== null && listing.seller_id !== actor.user.id &&
    listing.status === 'active' &&
    (listing.expires_at === null || listing.expires_at > Date.now());
  if (!listing) return listingNotFound();
  if (!askable) {
    return listing.seller_id === actor.user.id
      ? errorJson(400, 'own_listing', 'own_listing')
      : listingNotFound();
  }
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const { ok, errors, value } = validateQuestionInput(body);
  if (!ok || !value) return errorJson(400, 'validation_failed', 'validation_failed', { errors });
  if (await pairBlocked(actor.db, actor.user.country_code, actor.user.id, listing.seller_id)) {
    return listingNotFound();
  }
  const existing = await actor.db
    .prepare('SELECT id, listing_id, question FROM listing_questions WHERE asker_id = ? AND client_id = ?')
    .bind(actor.user.id, value.client_id)
    .first<{ id: string; listing_id: string; question: string }>();
  if (existing) {
    if (existing.listing_id !== listingId || existing.question !== value.question) {
      return errorJson(409, 'client_id_conflict', 'client_id_conflict');
    }
    const row = await loadQuestion(actor.db, existing.id);
    return jsonNoStore({ ...publicQuestion(row!), deduped: true });
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  const inserted = await actor.db
    .prepare(
      'INSERT INTO listing_questions (id, listing_id, country_code, asker_id, question, ' +
        'status, moderation_state, client_id, created_at, updated_at) ' +
        "SELECT ?, ?, ?, ?, ?, 'visible', ?, ?, ?, ? WHERE " +
        '(SELECT COUNT(*) FROM listing_questions WHERE asker_id = ? AND created_at > ?) < ?',
    )
    .bind(
      id, listingId, actor.user.country_code, actor.user.id, value.question,
      value.moderation_state, value.client_id, now, now,
      actor.user.id, now - 60 * 60 * 1000, QUESTIONS_PER_HOUR,
    )
    .run();
  if ((inserted.meta?.changes ?? 0) === 0) {
    return errorJson(429, 'question_rate_limited', 'question_rate_limited');
  }
  const row = await loadQuestion(actor.db, id);
  return jsonNoStore(publicQuestion(row!), 201);
}

async function questionAction(
  request: Request, env: Env, url: URL, questionId: string, action: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'comment', `/api/listing-questions/${questionId}`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const row = await loadQuestion(actor.db, questionId);
  if (!row || row.country_code !== actor.user.country_code || row.status === 'deleted') {
    return errorJson(404, 'question_not_found', 'question_not_found');
  }
  const isSeller = row.seller_id === actor.user.id;
  const isMod = actor.user.role === 'moderator' || actor.user.role === 'admin';
  const now = Date.now();
  if (action === 'answer') {
    if (!isSeller) return errorJson(404, 'question_not_found', 'question_not_found');
    if (row.status !== 'visible' || row.moderation_state !== 'approved') {
      return errorJson(409, 'question_not_answerable', 'question_not_answerable');
    }
    const body = await readBody(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const { ok, errors, value } = validateAnswerInput(body);
    if (!ok || !value) return errorJson(400, 'validation_failed', 'validation_failed', { errors });
    if (moderationStateForText(value.answer) === 'pending') {
      return errorJson(400, 'contact_not_allowed', 'contact_not_allowed');
    }
    await actor.db
      .prepare('UPDATE listing_questions SET answer = ?, answered_at = ?, updated_at = ? WHERE id = ? AND country_code = ?')
      .bind(value.answer, now, now, questionId, actor.user.country_code)
      .run();
  } else if (action === 'hide' || action === 'unhide') {
    if (!isSeller && !isMod) return errorJson(404, 'question_not_found', 'question_not_found');
    await actor.db
      .prepare('UPDATE listing_questions SET status = ?, updated_at = ? WHERE id = ? AND country_code = ?')
      .bind(action === 'hide' ? 'hidden' : 'visible', now, questionId, actor.user.country_code)
      .run();
  } else if (action === 'delete') {
    if (row.asker_id !== actor.user.id && !isSeller && !isMod) {
      return errorJson(404, 'question_not_found', 'question_not_found');
    }
    await actor.db
      .prepare("UPDATE listing_questions SET status = 'deleted', updated_at = ? WHERE id = ? AND country_code = ?")
      .bind(now, questionId, actor.user.country_code)
      .run();
    return jsonNoStore({ success: true, id: questionId, status: 'deleted' });
  } else if (action === 'moderate') {
    if (!isMod) return errorJson(403, 'moderator_required', 'moderator_required');
    const body = await readBody(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const decision = typeof body.decision === 'string' ? body.decision : '';
    if (!['approve', 'reject', 'hide', 'unhide'].includes(decision)) {
      return errorJson(400, 'decision_invalid', 'decision_invalid');
    }
    const sets: Record<string, string> = {
      approve: "moderation_state = 'approved', status = 'visible'",
      reject: "moderation_state = 'rejected'",
      hide: "status = 'hidden'",
      unhide: "status = 'visible'",
    };
    await actor.db
      .prepare(
        `UPDATE listing_questions SET ${sets[decision]}, moderated_by = ?, moderated_at = ?, ` +
          'updated_at = ? WHERE id = ? AND country_code = ?',
      )
      .bind(actor.user.id, now, now, questionId, actor.user.country_code)
      .run();
  }
  const updated = await loadQuestion(actor.db, questionId);
  return jsonNoStore(publicQuestion(updated!));
}

// ---------------------------------------------------------------------------
// Seller ratings
// ---------------------------------------------------------------------------

function publicRating(row: RatingRow) {
  return {
    id: row.id,
    country_code: row.country_code,
    seller_id: row.seller_id,
    listing_id: row.listing_id,
    stars: row.stars,
    body: row.body,
    status: row.status,
    buyer: { id: row.buyer_id, display_name: row.buyer_name ?? '' },
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function sellerNotFound(): Response {
  return errorJson(404, 'seller_not_found', 'seller_not_found');
}

async function listRatings(
  request: Request, env: Env, url: URL, sellerId: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const page = paging(url);
  if ('error' in page) return page.error;
  const seller = await db
    .prepare(
      "SELECT id, display_name, country_code FROM users WHERE id = ? AND country_code = ? " +
        "AND status = 'active' AND deleted_at IS NULL",
    )
    .bind(sellerId, country)
    .first<{ id: string; display_name: string; country_code: string }>();
  if (!seller) return sellerNotFound();
  // Aggregate from real visible rows only; average null when none exist.
  const { results: grouped } = await db
    .prepare(
      'SELECT stars, COUNT(*) AS n FROM seller_ratings ' +
        "WHERE seller_id = ? AND country_code = ? AND status = 'visible' GROUP BY stars",
    )
    .bind(sellerId, country)
    .all<{ stars: number; n: number }>();
  const distribution: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let count = 0;
  let sum = 0;
  for (const g of grouped) {
    if (g.stars >= 1 && g.stars <= 5) {
      distribution[g.stars] = g.n;
      count += g.n;
      sum += g.stars * g.n;
    }
  }
  const { results } = await db
    .prepare(
      'SELECT r.id, r.country_code, r.seller_id, r.buyer_id, u.display_name AS buyer_name, ' +
        'r.listing_id, r.stars, r.body, r.status, r.created_at, r.updated_at ' +
        'FROM seller_ratings r JOIN users u ON u.id = r.buyer_id ' +
        "WHERE r.seller_id = ? AND r.country_code = ? AND r.status = 'visible' " +
        'ORDER BY r.created_at DESC, r.id DESC LIMIT ? OFFSET ?',
    )
    .bind(sellerId, country, page.limit, page.offset)
    .all<RatingRow>();
  return json(
    {
      seller: { id: seller.id, display_name: seller.display_name, country_code: seller.country_code },
      aggregate: {
        count,
        average: count === 0 ? null : Math.round((sum / count) * 100) / 100,
        distribution,
      },
      items: filterCountryRows<RatingRow>(results, country).map(publicRating),
      country,
      limit: page.limit,
      offset: page.offset,
    },
    200,
    publicCacheHeaders(country, explicit),
  );
}

async function createRating(
  request: Request, env: Env, url: URL, sellerId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'comment', `/api/sellers/${sellerId}/ratings`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const country = actor.user.country_code;
  const seller = await actor.db
    .prepare(
      "SELECT id FROM users WHERE id = ? AND country_code = ? AND status = 'active' AND deleted_at IS NULL",
    )
    .bind(sellerId, country)
    .first<{ id: string }>();
  if (!seller) return sellerNotFound();
  if (sellerId === actor.user.id) return errorJson(400, 'self_rating', 'self_rating');
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, country);
  if (mismatch) return mismatch;
  const { ok, errors, value } = validateRatingInput(body);
  if (!ok || !value) return errorJson(400, 'validation_failed', 'validation_failed', { errors });
  if (value.body && moderationStateForText(value.body) === 'pending') {
    return errorJson(400, 'contact_not_allowed', 'contact_not_allowed');
  }
  if (await pairBlocked(actor.db, country, actor.user.id, sellerId)) {
    return sellerNotFound();
  }
  // The rated listing must be this seller's, in-country, and have been
  // publicly listable; anything else is the same 404 as missing.
  const listing = await actor.db
    .prepare(
      'SELECT id FROM listings WHERE id = ? AND seller_id = ? AND country_code = ? ' +
        `AND deleted_at IS NULL AND status IN ${PUBLIC_STATUSES}`,
    )
    .bind(value.listing_id, sellerId, country)
    .first<{ id: string }>();
  if (!listing) return listingNotFound();
  const now = Date.now();
  const existing = await actor.db
    .prepare(
      'SELECT id, status FROM seller_ratings WHERE buyer_id = ? AND seller_id = ? AND listing_id = ?',
    )
    .bind(actor.user.id, sellerId, value.listing_id)
    .first<{ id: string; status: string }>();
  let id: string;
  let created: boolean;
  if (existing) {
    // One row per buyer-seller-listing: re-rating edits the buyer's own
    // review. A moderator-hidden rating stays hidden; a buyer-deleted
    // one revives. Never a second row inflating the aggregate.
    id = existing.id;
    created = false;
    await actor.db
      .prepare(
        'UPDATE seller_ratings SET stars = ?, body = ?, client_id = COALESCE(?, client_id), ' +
          "status = CASE WHEN status = 'deleted' THEN 'visible' ELSE status END, updated_at = ? " +
          'WHERE id = ? AND country_code = ?',
      )
      .bind(value.stars, value.body, value.client_id, now, id, country)
      .run();
  } else {
    id = crypto.randomUUID();
    created = true;
    await actor.db
      .prepare(
        'INSERT INTO seller_ratings (id, country_code, seller_id, buyer_id, listing_id, stars, ' +
          "body, status, client_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'visible', ?, ?, ?)",
      )
      .bind(id, country, sellerId, actor.user.id, value.listing_id, value.stars, value.body, value.client_id, now, now)
      .run();
  }
  const row = await actor.db
    .prepare(
      'SELECT r.id, r.country_code, r.seller_id, r.buyer_id, u.display_name AS buyer_name, ' +
        'r.listing_id, r.stars, r.body, r.status, r.created_at, r.updated_at ' +
        'FROM seller_ratings r JOIN users u ON u.id = r.buyer_id WHERE r.id = ?',
    )
    .bind(id)
    .first<RatingRow>();
  return jsonNoStore({ ...publicRating(row!), created }, created ? 201 : 200);
}

async function ratingAction(
  request: Request, env: Env, url: URL, ratingId: string, action: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'comment', `/api/seller-ratings/${ratingId}`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const row = await actor.db
    .prepare('SELECT id, country_code, buyer_id, status FROM seller_ratings WHERE id = ?')
    .bind(ratingId)
    .first<{ id: string; country_code: string; buyer_id: string; status: string }>();
  const isMod = actor.user.role === 'moderator' || actor.user.role === 'admin';
  if (!row || row.country_code !== actor.user.country_code || row.status === 'deleted') {
    return errorJson(404, 'rating_not_found', 'rating_not_found');
  }
  const now = Date.now();
  if (action === 'delete') {
    if (row.buyer_id !== actor.user.id && !isMod) {
      return errorJson(404, 'rating_not_found', 'rating_not_found');
    }
    await actor.db
      .prepare("UPDATE seller_ratings SET status = 'deleted', updated_at = ? WHERE id = ? AND country_code = ?")
      .bind(now, ratingId, actor.user.country_code)
      .run();
    return jsonNoStore({ success: true, id: ratingId, status: 'deleted' });
  }
  // moderate
  if (!isMod) return errorJson(403, 'moderator_required', 'moderator_required');
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const decision = typeof body.decision === 'string' ? body.decision : '';
  if (!['hide', 'restore'].includes(decision)) {
    return errorJson(400, 'decision_invalid', 'decision_invalid');
  }
  await actor.db
    .prepare(
      'UPDATE seller_ratings SET status = ?, moderated_by = ?, moderated_at = ?, updated_at = ? ' +
        'WHERE id = ? AND country_code = ?',
    )
    .bind(decision === 'hide' ? 'hidden' : 'visible', actor.user.id, now, now, ratingId, actor.user.country_code)
    .run();
  return jsonNoStore({ id: ratingId, status: decision === 'hide' ? 'hidden' : 'visible' });
}

// ---------------------------------------------------------------------------
// Saved searches, search history, trending
// ---------------------------------------------------------------------------

interface SavedSearchRow {
  id: string; user_id: string; country_code: string; name: string; q: string;
  q_norm: string; category_id: string | null; city_id: string | null;
  min_price_minor: number | null; max_price_minor: number | null;
  created_at: number; updated_at: number;
}

function publicSavedSearch(row: SavedSearchRow) {
  return {
    id: row.id,
    country_code: row.country_code,
    name: row.name,
    q: row.q,
    category_id: row.category_id,
    city_id: row.city_id,
    min_price_minor: row.min_price_minor,
    max_price_minor: row.max_price_minor,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const SAVED_COLUMNS =
  'id, user_id, country_code, name, q, q_norm, category_id, city_id, ' +
  'min_price_minor, max_price_minor, created_at, updated_at';

async function createSavedSearch(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/search/save');
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const country = actor.user.country_code;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, country);
  if (mismatch) return mismatch;
  const { ok, errors, value } = validateSavedSearchInput(body);
  if (!ok || !value) return errorJson(400, 'validation_failed', 'validation_failed', { errors });
  if (value.category_id !== null) {
    const category = await actor.db
      .prepare('SELECT id FROM categories WHERE id = ? AND country_code = ? AND is_active = 1')
      .bind(value.category_id, country)
      .first<{ id: string }>();
    if (!category) return errorJson(400, 'category_not_in_country', 'category_not_in_country', { country });
  }
  if (value.city_id !== null) {
    const city = await actor.db
      .prepare(
        'SELECT id FROM locations WHERE id = ? AND country_code = ? AND is_active = 1 ' +
          "AND level IN ('city', 'district')",
      )
      .bind(value.city_id, country)
      .first<{ id: string }>();
    if (!city) return errorJson(400, 'city_not_in_country', 'city_not_in_country', { country });
  }
  const existing = await actor.db
    .prepare(`SELECT ${SAVED_COLUMNS} FROM saved_searches WHERE user_id = ? AND country_code = ? AND signature = ?`)
    .bind(actor.user.id, country, value.signature)
    .first<SavedSearchRow>();
  if (existing) return jsonNoStore({ ...publicSavedSearch(existing), deduped: true });
  const now = Date.now();
  const id = crypto.randomUUID();
  // Atomic per-user cap, same pattern as reveal/comment limits.
  const inserted = await actor.db
    .prepare(
      'INSERT INTO saved_searches (id, user_id, country_code, name, q, q_norm, category_id, ' +
        'city_id, min_price_minor, max_price_minor, signature, created_at, updated_at) ' +
        'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ' +
        '(SELECT COUNT(*) FROM saved_searches WHERE user_id = ?) < ?',
    )
    .bind(
      id, actor.user.id, country, value.name, value.q, value.q_norm,
      value.category_id, value.city_id, value.min_price_minor, value.max_price_minor,
      value.signature, now, now, actor.user.id, SAVED_SEARCH_MAX_PER_USER,
    )
    .run();
  if ((inserted.meta?.changes ?? 0) === 0) {
    return errorJson(429, 'saved_search_limit', 'saved_search_limit', {
      limit: SAVED_SEARCH_MAX_PER_USER,
    });
  }
  const row = await actor.db
    .prepare(`SELECT ${SAVED_COLUMNS} FROM saved_searches WHERE id = ?`)
    .bind(id)
    .first<SavedSearchRow>();
  return jsonNoStore(publicSavedSearch(row!), 201);
}

async function listSavedSearches(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/search/saved');
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const { results } = await actor.db
    .prepare(
      `SELECT ${SAVED_COLUMNS} FROM saved_searches WHERE user_id = ? AND country_code = ? ` +
        'ORDER BY created_at DESC, id DESC LIMIT ?',
    )
    .bind(actor.user.id, actor.user.country_code, SAVED_SEARCH_MAX_PER_USER)
    .all<SavedSearchRow>();
  return jsonNoStore({
    items: filterCountryRows<SavedSearchRow>(results, actor.user.country_code).map(publicSavedSearch),
    country: actor.user.country_code,
  });
}

async function loadOwnSavedSearch(actor: Actor, id: string): Promise<SavedSearchRow | null> {
  return actor.db
    .prepare(`SELECT ${SAVED_COLUMNS} FROM saved_searches WHERE id = ? AND user_id = ? AND country_code = ?`)
    .bind(id, actor.user.id, actor.user.country_code)
    .first<SavedSearchRow>();
}

async function deleteSavedSearch(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/search/saved/${id}`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const removed = await actor.db
    .prepare('DELETE FROM saved_searches WHERE id = ? AND user_id = ? AND country_code = ?')
    .bind(id, actor.user.id, actor.user.country_code)
    .run();
  if ((removed.meta?.changes ?? 0) === 0) {
    return errorJson(404, 'saved_search_not_found', 'saved_search_not_found');
  }
  return jsonNoStore({ success: true, id, deleted: true });
}

async function runSavedSearch(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/search/saved/${id}/run`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const saved = await loadOwnSavedSearch(actor, id);
  if (!saved) return errorJson(404, 'saved_search_not_found', 'saved_search_not_found');
  const country = actor.user.country_code;
  const limit = clampLimit(url.searchParams.get('limit'));
  const fts = saved.q.trim() === ''
    ? null
    : expandedFtsQuery(saved.q, { country, synonyms: await loadSynonymMap(actor.db, country) });
  if (saved.q.trim() !== '' && fts === null) {
    return jsonNoStore({ saved_search: publicSavedSearch(saved), items: [], country, limit });
  }
  const binds: unknown[] = [country, Date.now()];
  let sql: string;
  if (fts === null) {
    sql =
      `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
      "WHERE l.country_code = ? AND l.status = 'active' AND l.deleted_at IS NULL " +
      "AND u.status = 'active' AND u.deleted_at IS NULL " +
      'AND (l.expires_at IS NULL OR l.expires_at > ?)';
  } else {
    sql =
      `SELECT ${LISTING_COLUMNS} FROM listings_fts JOIN listings l ON l.id = listings_fts.listing_id ` +
      'JOIN users u ON u.id = l.seller_id ' +
      "WHERE l.country_code = ? AND l.status = 'active' AND l.deleted_at IS NULL " +
      "AND u.status = 'active' AND u.deleted_at IS NULL " +
      'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
      'AND listings_fts.country_code = ? AND listings_fts MATCH ?';
    binds.push(country, fts);
  }
  if (saved.category_id) { sql += ' AND l.category_id = ?'; binds.push(saved.category_id); }
  if (saved.city_id) { sql += ' AND l.city_id = ?'; binds.push(saved.city_id); }
  if (saved.min_price_minor !== null) { sql += ' AND l.price_minor >= ?'; binds.push(saved.min_price_minor); }
  if (saved.max_price_minor !== null) { sql += ' AND l.price_minor <= ?'; binds.push(saved.max_price_minor); }
  sql += ' ORDER BY l.sort_at DESC, l.id DESC LIMIT ?';
  binds.push(limit);
  const { results } = await actor.db.prepare(sql).bind(...binds).all<ListingJoinRow>();
  return jsonNoStore({
    saved_search: publicSavedSearch(saved),
    items: filterCountryRows<ListingJoinRow>(results, country).map(publicListing),
    country,
    limit,
  });
}

async function recordSearchEvent(
  db: D1Database, country: string, qNorm: string, actorHash: string, now: number,
): Promise<boolean> {
  const inserted = await db
    .prepare(
      'INSERT OR IGNORE INTO search_events (id, country_code, q_norm, actor_hash, bucket_hour, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(crypto.randomUUID(), country, qNorm, actorHash, Math.floor(now / 3600000), now)
    .run();
  return (inserted.meta?.changes ?? 0) > 0;
}

async function recordHistory(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/search/history');
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const normalized = normalizeSearchQuery(body.q);
  if (normalized === null) {
    return errorJson(400, 'query_not_recordable', 'query_not_recordable');
  }
  const country = actor.user.country_code;
  const now = Date.now();
  await actor.db
    .prepare(
      'INSERT INTO search_history (id, user_id, country_code, q, q_norm, search_count, ' +
        'last_searched_at, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?) ' +
        'ON CONFLICT (user_id, country_code, q_norm) DO UPDATE SET ' +
        'q = excluded.q, search_count = search_count + 1, last_searched_at = excluded.last_searched_at',
    )
    .bind(crypto.randomUUID(), actor.user.id, country, normalized.q, normalized.q_norm, now, now)
    .run();
  // Keep only the newest N per user (privacy + bounded storage).
  await actor.db
    .prepare(
      'DELETE FROM search_history WHERE user_id = ? AND country_code = ? AND id NOT IN ' +
        '(SELECT id FROM search_history WHERE user_id = ? AND country_code = ? ' +
        ' ORDER BY last_searched_at DESC, id DESC LIMIT ?)',
    )
    .bind(actor.user.id, country, actor.user.id, country, SEARCH_HISTORY_MAX_PER_USER)
    .run();
  await recordSearchEvent(
    actor.db, country, normalized.q_norm, await sha256Hex(`user:${actor.user.id}`), now,
  );
  return jsonNoStore({ recorded: true, country_code: country, q_norm: normalized.q_norm });
}

async function listHistory(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/search/history');
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const limit = clampLimit(url.searchParams.get('limit'), 50, SEARCH_HISTORY_MAX_PER_USER);
  const { results } = await actor.db
    .prepare(
      'SELECT id, country_code, q, q_norm, search_count, last_searched_at FROM search_history ' +
        'WHERE user_id = ? AND country_code = ? ORDER BY last_searched_at DESC, id DESC LIMIT ?',
    )
    .bind(actor.user.id, actor.user.country_code, limit)
    .all<Record<string, unknown> & { country_code: string }>();
  return jsonNoStore({
    items: filterCountryRows(results, actor.user.country_code),
    country: actor.user.country_code,
    limit,
  });
}

async function clearHistory(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/search/history');
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const removed = await actor.db
    .prepare('DELETE FROM search_history WHERE user_id = ? AND country_code = ?')
    .bind(actor.user.id, actor.user.country_code)
    .run();
  return jsonNoStore({ success: true, deleted: removed.meta?.changes ?? 0 });
}

/** Guest trending contribution: anonymized event only, no history row,
 *  no user id. Requires a client_id so one device counts once per hour. */
async function recordGuestSearchEvent(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  let country = resolved.country;
  const cfCountry = (request as unknown as { cf?: { country?: unknown } }).cf?.country;
  if (!resolved.explicit && typeof cfCountry === 'string' &&
      ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG'].includes(cfCountry) &&
      typeof body.country_code === 'string' && body.country_code.trim() !== '' &&
      body.country_code.trim().toUpperCase() !== cfCountry) {
    // Detected country wins over a client claim (trending pollution guard).
    return errorJson(400, 'country_conflict', 'country_conflict');
  }
  if (!resolved.explicit) {
    const fromBody = typeof body.country_code === 'string' ? body.country_code : body.country;
    if (typeof fromBody === 'string' && fromBody.trim() !== '') {
      const mismatchBody = { country_code: fromBody };
      // Reuse the unsupported-country check shape; the stamped country
      // still comes from the allowlist resolver, never raw client text.
      const code = fromBody.trim().toUpperCase();
      if (!['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG'].includes(code)) {
        return errorJson(400, 'country_unsupported', 'country_unsupported', mismatchBody);
      }
      country = code;
    }
  } else if (typeof body.country_code === 'string' && body.country_code.trim() !== '' &&
      body.country_code.trim().toUpperCase() !== country) {
    return errorJson(400, 'country_conflict', 'country_conflict');
  }
  const clientId = parseClientId(body.client_id);
  if (clientId === null) return errorJson(400, 'client_id_invalid', 'client_id_invalid');
  const normalized = normalizeSearchQuery(body.q);
  if (normalized === null) {
    return errorJson(400, 'query_not_recordable', 'query_not_recordable');
  }
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const recorded = await recordSearchEvent(
    db, country, normalized.q_norm, await sha256Hex(`client:${clientId}`), Date.now(),
  );
  return jsonNoStore({ recorded, country_code: country }, 202);
}

async function trendingSearches(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const limit = clampLimit(url.searchParams.get('limit'), 10, 20);
  const since = Date.now() - TRENDING_WINDOW_MS;
  // Per-country only, distinct-actor threshold: a query searched by one
  // person (however often) never appears, and no actor identity leaves.
  const { results } = await db
    .prepare(
      'SELECT q_norm, COUNT(DISTINCT actor_hash) AS actors, COUNT(*) AS searches ' +
        'FROM search_events WHERE country_code = ? AND created_at > ? ' +
        'GROUP BY q_norm HAVING COUNT(DISTINCT actor_hash) >= ? ' +
        'ORDER BY actors DESC, searches DESC, q_norm ASC LIMIT ?',
    )
    .bind(country, since, TRENDING_MIN_ACTORS, limit)
    .all<{ q_norm: string; actors: number; searches: number }>();
  return json(
    {
      items: results.map((r) => ({ q: r.q_norm, actors: r.actors, searches: r.searches })),
      country,
      window_days: 7,
      min_actors: TRENDING_MIN_ACTORS,
      limit,
    },
    200,
    publicCacheHeaders(country, explicit),
  );
}

// ---------------------------------------------------------------------------
// View / click counters (guest allowed, deduped, never faked)
// ---------------------------------------------------------------------------

async function countListingEvent(
  request: Request, env: Env, url: URL, listingId: string, kind: 'view' | 'click',
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const listing = await loadPublicListing(db, country, listingId);
  if (!listing) return listingNotFound();
  // Body is optional here; do not trust content-length (absent on some
  // clients). Empty body = {}, malformed JSON = 400.
  const rawBody = await request.text();
  let body: Record<string, unknown> = {};
  if (rawBody.trim() !== '') {
    if (rawBody.length > 65536) return errorJson(400, 'body_invalid', 'body_invalid');
    try {
      const parsed: unknown = JSON.parse(rawBody);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return errorJson(400, 'body_invalid', 'body_invalid');
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return errorJson(400, 'body_invalid', 'body_invalid');
    }
  }
  const actor = await optionalActor(request, env);
  const counts = async () => {
    const row = await db
      .prepare('SELECT view_count, click_count FROM listings WHERE id = ? AND country_code = ?')
      .bind(listingId, country)
      .first<{ view_count: number; click_count: number }>();
    return row ?? { view_count: 0, click_count: 0 };
  };
  if (actor && actor.user.id === listing.seller_id) {
    // The seller refreshing their own listing is not an audience view.
    return jsonNoStore({
      listing_id: listingId, country_code: country, kind, counted: false,
      reason: 'own_listing', ...(await counts()),
    });
  }
  let actorKey: string;
  if (actor) {
    actorKey = `user:${actor.user.id}`;
  } else if (body.client_id !== undefined && body.client_id !== null && body.client_id !== '') {
    const clientId = parseClientId(body.client_id);
    if (clientId === null) return errorJson(400, 'client_id_invalid', 'client_id_invalid');
    // Guest actor is client+IP: rotating client_id alone cannot mint
    // unlimited view actors from one address. x-forwarded-for is
    // client-supplied and never trusted.
    actorKey = `client:${clientId}:${request.headers.get('cf-connecting-ip') ?? 'no-ip'}`;
  } else {
    const ip = request.headers.get('cf-connecting-ip');
    if (!ip) return errorJson(400, 'client_id_required', 'client_id_required');
    actorKey = `ip:${ip}`;
  }
  const now = Date.now();
  const bucket = counterWindowBucket(kind, now);
  if (bucket === null) return errorJson(400, 'kind_invalid', 'kind_invalid');
  // Exactly-once per actor/window via the ledger unique key; the counter
  // column moves only when this request's event row actually landed, and
  // the increment itself is a single atomic UPDATE.
  const inserted = await db
    .prepare(
      'INSERT OR IGNORE INTO listing_counter_events ' +
        '(id, country_code, listing_id, kind, actor_hash, window_bucket, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(
      crypto.randomUUID(), country, listingId, kind,
      await sha256Hex(actorKey), bucket, now,
    )
    .run();
  const counted = (inserted.meta?.changes ?? 0) > 0;
  if (counted) {
    const column = kind === 'view' ? 'view_count' : 'click_count';
    await db
      .prepare(`UPDATE listings SET ${column} = ${column} + 1 WHERE id = ? AND country_code = ?`)
      .bind(listingId, country)
      .run();
  }
  return jsonNoStore({
    listing_id: listingId, country_code: country, kind, counted, ...(await counts()),
  });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

/** Returns a Response for Phase 2 slice A routes, or null when not ours. */
export async function handleEngagementRoute(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const rawMethod = request.method.toUpperCase();
  const method = rawMethod === 'HEAD' ? 'GET' : rawMethod;

  for (const [prefix, table] of [
    ['/api/favorites', 'favorites'],
    ['/api/hidden-listings', 'hidden_listings'],
  ] as const) {
    if (pathname === prefix) {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return listMarks(request, env, url, table);
    }
    if (pathname === `${prefix}/check-batch`) {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return checkMarksBatch(request, env, url, table);
    }
    const check = pathname.match(new RegExp(`^${prefix}/([^/]+)/check$`));
    if (check) {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      const id = safeDecode(check[1]!);
      return id === null ? listingNotFound() : checkMark(request, env, url, table, id);
    }
    const item = pathname.match(new RegExp(`^${prefix}/([^/]+)$`));
    if (item) {
      const id = safeDecode(item[1]!);
      if (id === null) return listingNotFound();
      if (method === 'POST') return addMark(request, env, url, table, id);
      if (method === 'DELETE') return removeMark(request, env, url, table, id);
      return methodNotAllowed(['POST', 'DELETE']);
    }
  }

  const listingSub = pathname.match(
    /^\/api\/listings\/([^/]+)\/(comments|questions|view|click)$/,
  );
  if (listingSub) {
    const id = safeDecode(listingSub[1]!);
    if (id === null) return listingNotFound();
    const name = listingSub[2]!;
    if (name === 'comments') {
      if (method === 'GET') return listComments(request, env, url, id);
      if (method === 'POST') return createComment(request, env, url, id);
      return methodNotAllowed(['GET', 'POST']);
    }
    if (name === 'questions') {
      if (method === 'GET') return listQuestions(request, env, url, id);
      if (method === 'POST') return createQuestion(request, env, url, id);
      return methodNotAllowed(['GET', 'POST']);
    }
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return countListingEvent(request, env, url, id, name as 'view' | 'click');
  }

  const commentItem = pathname.match(/^\/api\/listing-comments\/([^/]+)(\/moderate)?$/);
  if (commentItem) {
    const id = safeDecode(commentItem[1]!);
    if (id === null) return errorJson(404, 'comment_not_found', 'comment_not_found');
    if (commentItem[2]) {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return moderateComment(request, env, url, id);
    }
    if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
    return deleteComment(request, env, url, id);
  }

  const questionItem = pathname.match(
    /^\/api\/listing-questions\/([^/]+)(\/(hide|unhide|answer|moderate))?$/,
  );
  if (questionItem) {
    const id = safeDecode(questionItem[1]!);
    if (id === null) return errorJson(404, 'question_not_found', 'question_not_found');
    if (questionItem[3]) {
      // DELETE .../answer is Phase 2 group C (delete answer); pass it
      // through instead of 405ing a route this slice does not own.
      if (questionItem[3] === 'answer' && method === 'DELETE') return null;
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return questionAction(request, env, url, id, questionItem[3]);
    }
    if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
    return questionAction(request, env, url, id, 'delete');
  }

  const sellerRatings = pathname.match(/^\/api\/sellers\/([^/]+)\/ratings$/);
  if (sellerRatings) {
    const id = safeDecode(sellerRatings[1]!);
    if (id === null) return sellerNotFound();
    if (method === 'GET') return listRatings(request, env, url, id);
    if (method === 'POST') return createRating(request, env, url, id);
    return methodNotAllowed(['GET', 'POST']);
  }
  const ratingItem = pathname.match(/^\/api\/seller-ratings\/([^/]+)(\/moderate)?$/);
  if (ratingItem) {
    const id = safeDecode(ratingItem[1]!);
    if (id === null) return errorJson(404, 'rating_not_found', 'rating_not_found');
    if (ratingItem[2]) {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return ratingAction(request, env, url, id, 'moderate');
    }
    if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
    return ratingAction(request, env, url, id, 'delete');
  }

  if (pathname === '/api/search/save') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return createSavedSearch(request, env, url);
  }
  if (pathname === '/api/search/saved') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return listSavedSearches(request, env, url);
  }
  const savedItem = pathname.match(/^\/api\/search\/saved\/([^/]+)(\/run)?$/);
  if (savedItem) {
    const id = safeDecode(savedItem[1]!);
    if (id === null) return errorJson(404, 'saved_search_not_found', 'saved_search_not_found');
    if (savedItem[2]) {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return runSavedSearch(request, env, url, id);
    }
    if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
    return deleteSavedSearch(request, env, url, id);
  }
  if (pathname === '/api/search/history') {
    if (method === 'GET') return listHistory(request, env, url);
    if (method === 'POST') return recordHistory(request, env, url);
    if (method === 'DELETE') return clearHistory(request, env, url);
    return methodNotAllowed(['GET', 'POST', 'DELETE']);
  }
  if (pathname === '/api/search/event') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return recordGuestSearchEvent(request, env, url);
  }
  if (pathname === '/api/search/trending') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return trendingSearches(request, env, url);
  }
  return null;
}
