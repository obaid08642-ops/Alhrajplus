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
import { minorToMajor } from './currency.mjs';
import {
  isOptionLabelKey, legacyValueAliasTarget, publicListing,
  savedSearchMatches, sellerTypeBasis, type ListingDbRow,
} from './listings.mjs';
import { expandedFtsQuery, loadSynonymMap } from './search-expand.mjs';
import {
  LISTING_COLUMNS,
  dbNotConfigured,
  isActor,
  listingNotFound,
  optionalActor as optionalActorRaw,
  publicCacheHeaders,
  requireActor as requireActorRaw,
  resolveRequestCountry as resolveRequestCountryRaw,
  type Actor,
} from './listings-routes.ts';
// --- Malformed-input containment helpers (2026-12-22 hardening) ---
// Path/query/body inputs and DB rows/write results are untrusted shapes
// at runtime: garbage must fail closed (400/404/409 or a generic 500),
// never fake a success, leak extra columns, or throw out of the handler.
const CONTROL_OR_BIDI_RE =
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/;
const CONTROL_OR_BIDI_TEXT_RE =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/;
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const ROLES = ['user', 'moderator', 'admin'];
const SUPPORTED = ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG'];
const LISTING_STATUSES = ['active', 'paused', 'sold', 'expired', 'pending', 'rejected', 'draft'];
const EPOCH_MAX = 4102444800000; // 2100-01-01

function isRow(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function cleanId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v);
}
function cleanInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
}
function cleanNum(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}
function cleanText(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max && !CONTROL_OR_BIDI_RE.test(v);
}
function cleanBodyText(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max && !CONTROL_OR_BIDI_TEXT_RE.test(v);
}
function cleanNullableText(v: unknown, max: number): v is string | null {
  return v === null || cleanText(v, max);
}
function epochMs(v: unknown): v is number {
  return cleanInt(v, 0, EPOCH_MAX);
}
function cleanNullableEpoch(v: unknown): v is number | null {
  return v === null || epochMs(v);
}
// Strict D1 write result: meta.changes must be a real non-negative
// integer. String/BigInt/NaN/missing changes are malformed, never a
// fake success (created/removed/deleted/recorded/counted).
function metaChanges(result: unknown): number | null {
  if (!isRow(result) || !isRow(result.meta)) return null;
  return cleanInt(result.meta.changes, 0, 1000000000) ? result.meta.changes : null;
}
// Silent-engagement hook (2026-12-29): a question/comment/answer
// used to land with no signal to the other party — the seller only
// saw a question by reopening the listing, the asker never learned
// the seller answered. Route through Phase 6 notifyUser (inbox +
// push, prefs/mutes honored; from_user_id/listing_id params make
// user/listing mutes work). Best-effort, never fails the write,
// never notifies the actor about their own action.
async function notifyEngagement(
  env: Env, actor: Actor,
  input: { userId: unknown; kind: string; listingId: string;
    dedupeKey: string; extra?: Record<string, unknown> },
): Promise<void> {
  try {
    if (!cleanId(input.userId) || input.userId === actor.user.id) return;
    const { notifyUser } = await import('./phase6-notifications.ts');
    await notifyUser(env, actor.db, {
      userId: input.userId, country: actor.user.country_code,
      kind: input.kind, category: 'transactional',
      params: { listing_id: input.listingId,
        from_user_id: actor.user.id, ...(input.extra ?? {}) },
      deepLink: `/listing/${input.listingId}`,
      dedupeKey: input.dedupeKey,
    });
  } catch { /* best-effort; main write already landed */ }
}
function internalError(): Response {
  return errorJson(500, 'internal_error', 'internal_error');
}
function dupQuery(url: URL, names: string[]): boolean {
  return names.some((name) => url.searchParams.getAll(name).length > 1);
}
function rowsOf<T>(result: unknown): T[] | null {
  if (!isRow(result) || !Array.isArray(result.results)) return null;
  return result.results as T[];
}
function totalOf(row: unknown): number | null {
  if (row === null || row === undefined) return 0;
  return isRow(row) && cleanInt(row.n, 0, 1000000000) ? row.n : null;
}
// Duplicate top-level JSON keys: JSON.parse silently keeps the last
// value, smuggling a second conflicting instruction past validation.
// Prototype-chain keys are rejected outright.
function hasDuplicateTopLevelKeys(text: string): boolean {
  const seen = new Set<string>();
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') j += 2;
        else if (text[j] === '"') break;
        else j++;
      }
      if (depth === 1) {
        let k = j + 1;
        while (k < text.length && ' \t\n\r'.includes(text[k] ?? '')) k++;
        if (text[k] === ':') {
          let key: unknown;
          try { key = JSON.parse(text.slice(i, j + 1)); } catch { return true; }
          if (typeof key !== 'string' || seen.has(key) ||
              key === '__proto__' || key === 'constructor' || key === 'prototype') {
            return true;
          }
          seen.add(key);
        }
      }
      i = j + 1;
      continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    i++;
  }
  return false;
}
async function readBodyText(
  request: Request, maxBytes: number,
): Promise<string | null> {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(length) && length > maxBytes) return null;
  try {
    // Stream with a hard byte cap: text.length counts UTF-16 code
    // units, so a multibyte body could exceed the byte cap while
    // passing a character check, and an unbounded read buffers the
    // whole upload before any cap applies. Invalid UTF-8 is rejected,
    // never replacement-char laundered into stored text.
    const stream = request.body;
    if (stream && typeof stream.getReader === 'function') {
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
      const buf = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
      return new TextDecoder('utf-8', { fatal: true }).decode(buf);
    }
    const text = await request.text();
    return new TextEncoder().encode(text).byteLength > maxBytes ? null : text;
  } catch { return null; }
}
async function readBody(
  request: Request, maxBytes = 65536,
): Promise<Record<string, unknown> | null> {
  const text = await readBodyText(request, maxBytes);
  if (text === null || hasDuplicateTopLevelKeys(text)) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRow(parsed) ? parsed : null;
  } catch { return null; }
}
/** Every client country spelling (country/country_code/cc) must agree
 *  with the stamped country; null/array/padded values are malformed,
 *  never coerced or silently treated as absent. */
function bodyCountryGuard(
  body: Record<string, unknown>, stamped: string,
): Response | null {
  const codes: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    const raw = body[name];
    if (raw === undefined || raw === '') continue;
    if (typeof raw !== 'string' || !/^[A-Za-z]{2}$/.test(raw)) {
      return errorJson(400, 'country_unsupported', 'country_unsupported', {
        country: typeof raw === 'string' && raw.length <= 8 ? raw : null,
      });
    }
    codes.push(raw.toUpperCase());
  }
  const distinct = [...new Set(codes)];
  if (distinct.length > 1) {
    return errorJson(400, 'country_conflict', 'country_conflict', { countries: distinct });
  }
  const cc = distinct[0];
  if (!cc) return null;
  if (!SUPPORTED.includes(cc)) {
    return errorJson(400, 'country_unsupported', 'country_unsupported', { country: cc });
  }
  if (cc !== stamped) {
    return errorJson(409, 'country_switch_required', 'country_switch_required', {
      home_country: stamped, requested_country: cc,
    });
  }
  return null;
}
function queryCountryShapeBad(url: URL): boolean {
  return ['country', 'country_code', 'cc'].some((name) =>
    url.searchParams.getAll(name).some(
      (v) => v !== '' && !/^[A-Za-z]{2}$/.test(v)));
}
/** Helper results are re-validated: a garbage resolved country or an
 *  invented actor role must never drive queries or moderation. */
function resolveRequestCountry(
  request: Request, url: URL, env: Env,
): { country: string; explicit: boolean } | { error: Response } {
  if (queryCountryShapeBad(url)) {
    return { error: errorJson(400, 'country_unsupported', 'country_unsupported', { country: null }) };
  }
  const resolved = resolveRequestCountryRaw(request, url, env);
  if ('error' in resolved) return resolved;
  if (!isRow(resolved) || typeof resolved.country !== 'string' ||
      !SUPPORTED.includes(resolved.country) ||
      typeof resolved.explicit !== 'boolean') {
    return { error: internalError() };
  }
  return resolved;
}
function actorSane(actor: unknown): actor is Actor {
  if (!isRow(actor) || !isRow(actor.user) || !isRow(actor.db) ||
      typeof (actor.db as unknown as D1Database).prepare !== 'function') return false;
  const u = actor.user as Record<string, unknown>;
  return cleanId(u.id) && typeof u.country_code === 'string' &&
    SUPPORTED.includes(u.country_code) && typeof u.role === 'string' &&
    ROLES.includes(u.role);
}
async function requireActor(
  request: Request, env: Env, action: string, pathname: string,
): Promise<Actor | { error: Response }> {
  const actor = await requireActorRaw(request, env, action, pathname);
  if (!isActor(actor)) return actor;
  return actorSane(actor) ? actor : { error: internalError() };
}

/** Staff moderation audit (S07): actor + kind + country + reason. */
async function auditStaff(
  actor: Actor, action: string, targetType: string, targetId: string,
  reason: string,
): Promise<void> {
  await actor.db.prepare(
    'INSERT INTO audit_log (id, country_code, actor_id, actor_kind, action, ' +
    'target_type, target_id, details_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).bind(
    crypto.randomUUID(), actor.user.country_code, actor.user.id,
    actor.user.role, action, targetType, targetId,
    JSON.stringify({ reason }), Date.now(),
  ).run();
}
const isStaff = (actor: Actor): boolean =>
  actor.user.role === 'moderator' || actor.user.role === 'admin';
async function optionalActor(request: Request, env: Env): Promise<Actor | null> {
  const actor = await optionalActorRaw(request, env);
  return actor !== null && actorSane(actor) ? actor : null;
}
// Core listing-row shape before publicListing/comparisons: garbage
// fields (object title, string expiry, BigInt counters, bidi title)
// must not reach JSON encoding, engageability checks or the payload.
function listingSane(r: unknown, country: string): r is ListingJoinRow {
  if (!isRow(r)) return false;
  return cleanId(r.id) && r.country_code === country && cleanId(r.seller_id) &&
    cleanId(r.category_id) &&
    (r.city_id === null || cleanId(r.city_id)) &&
    (r.region_id === null || r.region_id === undefined || cleanId(r.region_id)) &&
    (r.district_id === null || r.district_id === undefined || cleanId(r.district_id)) &&
    cleanNullableText(r.slug ?? null, 200) && cleanText(r.title, 500) &&
    cleanBodyText(r.description, 10000) &&
    (r.price_minor === null || cleanInt(r.price_minor, 0, 1000000000000)) &&
    typeof r.currency_code === 'string' && /^[A-Z]{3}$/.test(r.currency_code) &&
    cleanText(r.price_type, 40) && cleanNullableText(r.condition ?? null, 40) &&
    typeof r.status === 'string' && LISTING_STATUSES.includes(r.status) &&
    typeof r.attrs_json === 'string' && r.attrs_json.length <= 100000 &&
    (r.lat === null || r.lat === undefined || cleanNum(r.lat, -90, 90)) &&
    (r.lng === null || r.lng === undefined || cleanNum(r.lng, -180, 180)) &&
    cleanInt(r.view_count, 0, 1000000000000) &&
    cleanInt(r.favorite_count, 0, 1000000000000) &&
    cleanInt(r.comment_count, 0, 1000000000000) &&
    (r.click_count === undefined || cleanInt(r.click_count, 0, 1000000000000)) &&
    (r.contact_hidden === 0 || r.contact_hidden === 1) &&
    (r.show_phone === 0 || r.show_phone === 1) &&
    epochMs(r.sort_at) && cleanNullableEpoch(r.published_at) &&
    cleanNullableEpoch(r.renewed_at) && cleanNullableEpoch(r.expires_at) &&
    epochMs(r.created_at) && epochMs(r.updated_at) &&
    cleanNullableEpoch(r.deleted_at) &&
    cleanInt(r.version, 0, 1000000000) &&
    (r.seller_has_phone === undefined || r.seller_has_phone === 0 || r.seller_has_phone === 1);
}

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
  if (row === null || row === undefined) return false;
  if (!isRow(row) || row.x !== 1) throw new Error('block_row_malformed');
  return true;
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
  savedSearchSignature,
  validateSavedSearchInput,
} from './engagement.mjs';
import { scanTextContent } from './content-flags.mjs';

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
    const decoded = decodeURIComponent(segment);
    // Huge/bidi/control/traversal ids are the same 404 as missing and
    // are never bound in SQL.
    return cleanId(decoded) ? decoded : null;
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
  if (dupQuery(url, ['limit', 'offset'])) {
    return { error: errorJson(400, 'paging_invalid', 'paging_invalid') };
  }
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
  if (!listingSane(row, actor.user.country_code) || row.id !== id) return null;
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
  if (!listingSane(row, country) || row.id !== id) return null;
  const visible =
    row.status === 'active' && (row.expires_at === null || row.expires_at > Date.now());
  return visible ? row : null;
}

// View/click counter loader: same visibility + sanity contract as
// loadPublicListing but without the users JOIN (one extra D1 row
// read per view/click for seller fields the counter never reads).
// seller_has_phone/seller_status are optional in listingSane.
async function loadCounterListing(
  db: D1Database,
  country: string,
  id: string,
): Promise<ListingJoinRow | null> {
  const row = await db
    .prepare(
      'SELECT l.id, l.country_code, l.seller_id, l.category_id, ' +
      'l.city_id, l.region_id, l.district_id, l.slug, l.title, ' +
      'l.description, l.price_minor, l.currency_code, l.price_type, ' +
      'l.condition, l.status, l.attrs_json, l.lat, l.lng, ' +
      'l.view_count, l.favorite_count, l.comment_count, l.click_count, ' +
      'l.contact_hidden, l.show_phone, l.sort_at, l.published_at, ' +
      'l.renewed_at, l.expires_at, l.created_at, l.updated_at, ' +
      'l.deleted_at, l.version FROM listings l ' +
      'WHERE l.id = ? AND l.country_code = ? AND l.deleted_at IS NULL',
    )
    .bind(id, country)
    .first<ListingJoinRow>();
  if (!listingSane(row, country) || row.id !== id) return null;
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
  const all = await actor.db
    .prepare(
      `SELECT ${LISTING_COLUMNS}, m.created_at AS marked_at FROM ${table} m ` +
        'JOIN listings l ON l.id = m.listing_id JOIN users u ON u.id = l.seller_id ' +
        `WHERE ${where} ORDER BY m.created_at DESC, l.id DESC LIMIT ? OFFSET ?`,
    )
    .bind(actor.user.id, country, country, actor.user.id, page.limit, page.offset)
    .all<ListingJoinRow>();
  const results = rowsOf<ListingJoinRow>(all);
  const total = totalOf(totalRow);
  if (results === null || total === null) return internalError();
  const items = filterCountryRows<ListingJoinRow>(results, country)
    .filter((row) => listingSane(row, country) && epochMs(row.marked_at))
    .map((row) => ({
      ...publicListing(row),
      [`${MARK_KEY[table]}_at`]: row.marked_at ?? null,
    })) as unknown as Array<Record<string, unknown>>;
  try {
    const { attachFullCards } = await import('./s15-engagement.ts');
    await attachFullCards(env, actor.db, country, items);
  } catch { /* base cards stand */ }
  // Backend list_hidden_listings/list_favorites echo country_code;
  // the native country key stays alongside.
  return jsonNoStore({ items, country, country_code: country,
    limit: page.limit, offset: page.offset, total });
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
  const changes = metaChanges(inserted);
  if (changes === null || changes > 1) return internalError();
  const created = changes > 0;
  const fresh = await actor.db
    .prepare('SELECT favorite_count FROM listings WHERE id = ? AND country_code = ?')
    .bind(id, actor.user.country_code)
    .first<{ favorite_count: number }>();
  if (fresh !== null && fresh !== undefined &&
      !(isRow(fresh) && cleanInt(fresh.favorite_count, 0, 1000000000000))) {
    return internalError();
  }
  return jsonNoStore({
    listing_id: id,
    country_code: actor.user.country_code,
    [MARK_KEY[table]]: true,
    // Legacy FastAPI contract keys clients read (data.favorited /
    // data.ok); additive, MARK_KEY above stays for Workers clients.
    ...(table === 'favorites' ? { favorited: true } : { ok: true, hidden: true }),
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
  const changes = metaChanges(removed);
  if (changes === null || changes > 1) return internalError();
  if (changes === 0) {
    // Nothing to remove: a foreign/missing listing is still a 404, an
    // in-country listing is an idempotent success.
    const listing = await loadEngageableListing(actor, id);
    if (!listing) return listingNotFound();
  }
  return jsonNoStore({
    listing_id: id,
    country_code: actor.user.country_code,
    [MARK_KEY[table]]: false,
    ...(table === 'favorites'
      ? { favorited: false }
      : { ok: true, deleted: changes > 0, hidden: false }),
    removed: changes > 0,
  });
}

/** Atomic favorite/hidden toggle (S15): one call flips state, so
 *  card hearts never depend on a possibly-stale initial check. */
async function toggleMark(
  request: Request, env: Env, url: URL, table: MarkTable, id: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/favorites/${id}/toggle`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const listing = await loadEngageableListing(actor, id);
  if (!listing) return listingNotFound();
  const removed = await actor.db
    .prepare(`DELETE FROM ${table} WHERE user_id = ? AND listing_id = ? AND country_code = ?`)
    .bind(actor.user.id, id, actor.user.country_code)
    .run();
  const removedChanges = metaChanges(removed);
  if (removedChanges === null || removedChanges > 1) return internalError();
  let marked = false;
  if (removedChanges === 0) {
    const inserted = await actor.db
      .prepare(`INSERT OR IGNORE INTO ${table} (user_id, listing_id, country_code, created_at) VALUES (?, ?, ?, ?)`)
      .bind(actor.user.id, id, actor.user.country_code, Date.now())
      .run();
    if (metaChanges(inserted) === null) return internalError();
    marked = true;
  }
  const fresh = await actor.db
    .prepare('SELECT favorite_count FROM listings WHERE id = ? AND country_code = ?')
    .bind(id, actor.user.country_code)
    .first<{ favorite_count: number }>();
  return jsonNoStore({
    listing_id: id,
    country_code: actor.user.country_code,
    [MARK_KEY[table]]: marked,
    ...(table === 'favorites'
      ? { favorited: marked }
      : { ok: true, hidden: marked }),
    favorite_count: fresh?.favorite_count ?? listing.favorite_count,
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
  if (row !== null && row !== undefined && !(isRow(row) && row.yes === 1)) {
    return internalError();
  }
  const marked = row !== null && row !== undefined;
  return jsonNoStore({
    listing_id: id,
    country_code: actor.user.country_code,
    [MARK_KEY[table]]: marked,
    ...(table === 'favorites' ? { favorited: marked } : { hidden: marked }),
  });
}

async function checkMarksBatch(
  request: Request, env: Env, url: URL, table: MarkTable,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/favorites/check-batch');
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  if (dupQuery(url, ['ids'])) return errorJson(400, 'ids_invalid', 'ids_invalid');
  const ids = parseIdBatch(url.searchParams.get('ids'));
  if (ids === null || !ids.every((id) => cleanId(id))) {
    return errorJson(400, 'ids_invalid', 'ids_invalid');
  }
  // json_each: parseIdBatch allows 100 ids; per-id binds plus
  // user+country = 102 > D1's 100-parameter cap, so a full batch
  // always failed. One JSON bind carries the whole list.
  const all = await actor.db
    .prepare(
      `SELECT listing_id FROM ${table} WHERE user_id = ? AND country_code = ? ` +
        'AND listing_id IN (SELECT value FROM json_each(?))',
    )
    .bind(actor.user.id, actor.user.country_code, JSON.stringify(ids))
    .all<{ listing_id: string }>();
  const results = rowsOf<{ listing_id: string }>(all);
  if (results === null) return internalError();
  const marked = new Set(
    results.filter((r) => isRow(r) && cleanId(r.listing_id)).map((r) => r.listing_id));
  // Foreign/missing ids answer false, same as unmarked (no existence oracle).
  const checks: Record<string, boolean> = {};
  for (const id of ids) checks[id] = marked.has(id);
  return jsonNoStore({
    country_code: actor.user.country_code, checks,
    // Additive ids arrays: mobile listingFlags reads favorited_ids /
    // hidden_ids; the checks map stays for web batch consumers.
    ...(table === 'favorites'
      ? { favorited_ids: ids.filter((id) => marked.has(id)) }
      : { hidden_ids: ids.filter((id) => marked.has(id)) }),
  });
}

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------

function commentSane(r: unknown, country: string): r is CommentRow {
  if (!isRow(r)) return false;
  return cleanId(r.id) && cleanId(r.listing_id) && r.country_code === country &&
    cleanId(r.author_id) && cleanText(r.author_name, 500) &&
    (r.parent_id === null || cleanId(r.parent_id)) &&
    cleanBodyText(r.body, 2000) &&
    ['visible', 'hidden', 'deleted'].includes(r.status as string) &&
    ['approved', 'pending', 'rejected'].includes(r.moderation_state as string) &&
    cleanId(r.seller_id) && epochMs(r.created_at) && epochMs(r.updated_at);
}
function questionSane(r: unknown, country: string): r is QuestionRow {
  if (!isRow(r)) return false;
  return cleanId(r.id) && cleanId(r.listing_id) && r.country_code === country &&
    cleanId(r.asker_id) && cleanText(r.asker_name, 500) &&
    cleanBodyText(r.question, 1000) &&
    (r.answer === null || cleanBodyText(r.answer, 1000)) &&
    cleanNullableEpoch(r.answered_at) &&
    ['visible', 'hidden', 'deleted'].includes(r.status as string) &&
    ['approved', 'pending', 'rejected'].includes(r.moderation_state as string) &&
    cleanId(r.seller_id) && epochMs(r.created_at) && epochMs(r.updated_at);
}
function publicComment(row: CommentRow) {
  return {
    id: row.id,
    listing_id: row.listing_id,
    country_code: row.country_code,
    parent_id: row.parent_id,
    body: row.body,
    // S17 client aliases: web/mobile render comment.text and
    // comment.author.name; canonical body/display_name stay.
    text: row.body,
    status: row.status,
    moderation_state: row.moderation_state,
    author: {
      id: row.author_id, display_name: row.author_name,
      name: row.author_name,
    },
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
  const all = await db
    .prepare(
      'SELECT c.id, c.listing_id, c.country_code, c.author_id, u.display_name AS author_name, ' +
        'c.parent_id, c.body, c.status, c.moderation_state, l.seller_id, c.created_at, c.updated_at ' +
        'FROM listing_comments c JOIN users u ON u.id = c.author_id ' +
        `JOIN listings l ON l.id = c.listing_id WHERE ${where} ` +
        'ORDER BY c.created_at ASC, c.id ASC LIMIT ? OFFSET ?',
    )
    .bind(...binds, page.limit, page.offset)
    .all<CommentRow>();
  const results = rowsOf<CommentRow>(all);
  const total = totalOf(totalRow);
  if (results === null || total === null) return internalError();
  const items = filterCountryRows<CommentRow>(results, country)
    .filter((row) => commentSane(row, country) && row.listing_id === listingId)
    .map(publicComment);
  const headers = actor ? { 'cache-control': 'private, no-store' } : publicCacheHeaders(country, explicit);
  return json(
    { items, country, listing_id: listingId, limit: page.limit, offset: page.offset, total },
    200, headers,
  );
}

async function loadComment(
  db: D1Database, id: string, country: string,
): Promise<CommentRow | null> {
  const row = await db
    .prepare(
      'SELECT c.id, c.listing_id, c.country_code, c.author_id, u.display_name AS author_name, ' +
        'c.parent_id, c.body, c.status, c.moderation_state, l.seller_id, c.created_at, c.updated_at ' +
        'FROM listing_comments c JOIN users u ON u.id = c.author_id ' +
        'JOIN listings l ON l.id = c.listing_id ' +
        'WHERE c.id = ? AND c.country_code = ? AND c.deleted_at IS NULL',
    )
    .bind(id, country)
    .first<CommentRow>();
  return commentSane(row, country) && row.id === id ? row : null;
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
  const mismatch = bodyCountryGuard(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const { ok, errors, value } = validateCommentInput(body);
  if (!ok || !value || !cleanBodyText(value.body, 2000) ||
      !cleanId(value.client_id) ||
      !(value.parent_id === null || cleanId(value.parent_id)) ||
      !['approved', 'pending'].includes(value.moderation_state)) {
    return errorJson(400, 'validation_failed', 'validation_failed', { errors });
  }
  // S08-A: country banned_words layer over the seed/pattern
  // scan already applied in validateCommentInput.
  if (value.moderation_state === 'approved' &&
      (await scanTextContent(
        actor.db, actor.user.country_code, value.body))
        .flags.length > 0) {
    value.moderation_state = 'pending';
  }
  if (await pairBlocked(actor.db, actor.user.country_code, actor.user.id, listing.seller_id)) {
    return listingNotFound();
  }
  // Dedupe: a retry with the same client_id returns the original row;
  // reusing the id for different content is a conflict, never a duplicate.
  const existing = await actor.db
    .prepare(
      'SELECT id, listing_id, body, parent_id FROM listing_comments ' +
        'WHERE author_id = ? AND client_id = ? AND country_code = ?')
    .bind(actor.user.id, value.client_id, actor.user.country_code)
    .first<{ id: string; listing_id: string; body: string; parent_id: string | null }>();
  if (existing !== null && existing !== undefined) {
    if (!isRow(existing) || !cleanId(existing.id)) return internalError();
    if (existing.listing_id !== listingId || existing.body !== value.body ||
        (existing.parent_id ?? null) !== value.parent_id) {
      return errorJson(409, 'client_id_conflict', 'client_id_conflict');
    }
    const row = await loadComment(actor.db, existing.id, actor.user.country_code);
    if (!row || row.listing_id !== listingId) return internalError();
    return jsonNoStore({ ...publicComment(row), deduped: true });
  }
  let parentAuthorId: string | null = null;
  if (value.parent_id !== null) {
    const parent = await actor.db
      .prepare(
        'SELECT id, author_id FROM listing_comments WHERE id = ? AND listing_id = ? AND country_code = ? ' +
          "AND status = 'visible' AND moderation_state = 'approved' AND deleted_at IS NULL",
      )
      .bind(value.parent_id, listingId, actor.user.country_code)
      .first<{ id: string; author_id: string }>();
    if (!parent || !isRow(parent) || parent.id !== value.parent_id) {
      return errorJson(400, 'parent_invalid', 'parent_invalid');
    }
    parentAuthorId = cleanId(parent.author_id) ? parent.author_id : null;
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
  const changes = metaChanges(inserted);
  if (changes === null || changes > 1) return internalError();
  if (changes === 0) {
    return errorJson(429, 'comment_rate_limited', 'comment_rate_limited');
  }
  const row = await loadComment(actor.db, id, actor.user.country_code);
  if (!row || row.listing_id !== listingId) return internalError();
  // Pending-moderation comments notify nobody yet; the moderator
  // approve path below sends the same notice on release.
  if (value.moderation_state === 'approved') {
    const isReply = value.parent_id !== null && parentAuthorId !== null;
    await notifyEngagement(env, actor, {
      userId: isReply ? parentAuthorId : listing.seller_id,
      kind: isReply ? 'comment_reply' : 'listing_comment',
      listingId, dedupeKey: `listing_comment:${id}`,
      extra: { comment_id: id },
    });
  }
  return jsonNoStore(publicComment(row), 201);
}

async function deleteComment(
  request: Request, env: Env, url: URL, commentId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'comment', `/api/listing-comments/${commentId}`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const row = await loadComment(actor.db, commentId, actor.user.country_code);
  const allowed = row !== null && row.country_code === actor.user.country_code &&
    (row.author_id === actor.user.id || row.seller_id === actor.user.id ||
     actor.user.role === 'moderator' || actor.user.role === 'admin');
  if (!row || !allowed) {
    return errorJson(404, 'comment_not_found', 'comment_not_found');
  }
  const now = Date.now();
  const deleted = await actor.db
    .prepare(
      "UPDATE listing_comments SET status = 'deleted', deleted_at = ?, updated_at = ? " +
        'WHERE id = ? AND country_code = ?')
    .bind(now, now, commentId, actor.user.country_code)
    .run();
  if (metaChanges(deleted) !== 1) return internalError();
  if (isStaff(actor) && row.author_id !== actor.user.id) {
    await auditStaff(actor, 'admin.comments.delete', 'listing_comment',
      commentId, 'admin.comments.delete');
  }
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
  const mismatch = bodyCountryGuard(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const decision = typeof body.decision === 'string' ? body.decision : '';
  if (!['approve', 'reject', 'hide', 'unhide'].includes(decision)) {
    return errorJson(400, 'decision_invalid', 'decision_invalid');
  }
  if (body.reason !== undefined && body.reason !== null &&
      !cleanText(body.reason, 500)) {
    return errorJson(400, 'reason_invalid', 'reason_invalid');
  }
  const row = await loadComment(actor.db, commentId, actor.user.country_code);
  if (!row || row.country_code !== actor.user.country_code) {
    return errorJson(404, 'comment_not_found', 'comment_not_found');
  }
  const reason = typeof body.reason === 'string' ? body.reason : null;
  const now = Date.now();
  const sets: Record<string, string> = {
    approve: "moderation_state = 'approved', status = 'visible'",
    reject: "moderation_state = 'rejected'",
    hide: "status = 'hidden'",
    unhide: "status = 'visible'",
  };
  const moderated = await actor.db
    .prepare(
      `UPDATE listing_comments SET ${sets[decision]}, moderated_by = ?, moderated_at = ?, ` +
        'moderation_reason = ?, updated_at = ? WHERE id = ? AND country_code = ?',
    )
    .bind(actor.user.id, now, reason, now, commentId, actor.user.country_code)
    .run();
  if (metaChanges(moderated) !== 1) return internalError();
  await auditStaff(actor, `admin.comments.${decision}`, 'listing_comment',
    commentId, reason ?? `admin.comments.${decision}`);
  if (decision === 'approve' && row.moderation_state === 'pending') {
    let recipient: unknown = row.seller_id;
    let kind = 'listing_comment';
    if (row.parent_id) {
      const parent = await actor.db.prepare(
        'SELECT author_id FROM listing_comments WHERE id = ? AND country_code = ?',
      ).bind(row.parent_id, actor.user.country_code)
        .first<{ author_id: string }>().catch(() => null);
      if (parent && cleanId(parent.author_id)) {
        recipient = parent.author_id; kind = 'comment_reply';
      }
    }
    // from_user_id must be the comment author (mute target), not
    // the moderator releasing it.
    await notifyEngagement(env,
      { ...actor, user: { ...actor.user, id: row.author_id } }, {
        userId: recipient, kind, listingId: row.listing_id,
        dedupeKey: `listing_comment:${commentId}`,
        extra: { comment_id: commentId },
      });
  } else if (decision === 'reject' && row.moderation_state !== 'rejected') {
    await notifyEngagement(env, actor, {
      userId: row.author_id, kind: 'comment_rejected',
      listingId: row.listing_id,
      dedupeKey: `comment_moderation:${commentId}:rejected:${now}`,
      extra: { comment_id: commentId },
    });
  }
  const updated = await loadComment(actor.db, commentId, actor.user.country_code);
  if (!updated) return internalError();
  return jsonNoStore(publicComment(updated));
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

async function loadQuestion(
  db: D1Database, id: string, country: string,
): Promise<QuestionRow | null> {
  const row = await db
    .prepare(
      'SELECT q.id, q.listing_id, q.country_code, q.asker_id, u.display_name AS asker_name, ' +
        'q.question, q.answer, q.answered_at, q.status, q.moderation_state, l.seller_id, ' +
        'q.created_at, q.updated_at FROM listing_questions q ' +
        'JOIN users u ON u.id = q.asker_id JOIN listings l ON l.id = q.listing_id ' +
        'WHERE q.id = ? AND q.country_code = ?',
    )
    .bind(id, country)
    .first<QuestionRow>();
  return questionSane(row, country) && row.id === id ? row : null;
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
  const all = await db
    .prepare(
      'SELECT q.id, q.listing_id, q.country_code, q.asker_id, u.display_name AS asker_name, ' +
        'q.question, q.answer, q.answered_at, q.status, q.moderation_state, l.seller_id, ' +
        'q.created_at, q.updated_at FROM listing_questions q ' +
        'JOIN users u ON u.id = q.asker_id JOIN listings l ON l.id = q.listing_id ' +
        `WHERE ${where} ORDER BY q.created_at ASC, q.id ASC LIMIT ? OFFSET ?`,
    )
    .bind(...binds, page.limit, page.offset)
    .all<QuestionRow>();
  const results = rowsOf<QuestionRow>(all);
  const total = totalOf(totalRow);
  if (results === null || total === null) return internalError();
  const items = filterCountryRows<QuestionRow>(results, country)
    .filter((row) => questionSane(row, country) && row.listing_id === listingId)
    .map(publicQuestion);
  const headers = actor ? { 'cache-control': 'private, no-store' } : publicCacheHeaders(country, explicit);
  // Backend list_listing_questions keys: total_visible is the
  // visible-row count (the native total here), has_more is
  // offset + returned rows < total_visible, seller_id is the
  // listing owner. Native keys stay alongside.
  return json(
    { items, country, listing_id: listingId, limit: page.limit,
      offset: page.offset, total, total_visible: total,
      has_more: page.offset + results.length < total,
      seller_id: listing.seller_id },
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
  const mismatch = bodyCountryGuard(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const { ok, errors, value } = validateQuestionInput(body);
  if (!ok || !value || !cleanBodyText(value.question, 1000) ||
      !cleanId(value.client_id) ||
      !['approved', 'pending'].includes(value.moderation_state)) {
    return errorJson(400, 'validation_failed', 'validation_failed', { errors });
  }
  // S08-A: country banned_words layer over the seed/pattern
  // scan already applied in validateQuestionInput.
  if (value.moderation_state === 'approved' &&
      (await scanTextContent(
        actor.db, actor.user.country_code, value.question))
        .flags.length > 0) {
    value.moderation_state = 'pending';
  }
  if (await pairBlocked(actor.db, actor.user.country_code, actor.user.id, listing.seller_id)) {
    return listingNotFound();
  }
  const existing = await actor.db
    .prepare(
      'SELECT id, listing_id, question FROM listing_questions ' +
        'WHERE asker_id = ? AND client_id = ? AND country_code = ?')
    .bind(actor.user.id, value.client_id, actor.user.country_code)
    .first<{ id: string; listing_id: string; question: string }>();
  if (existing !== null && existing !== undefined) {
    if (!isRow(existing) || !cleanId(existing.id)) return internalError();
    if (existing.listing_id !== listingId || existing.question !== value.question) {
      return errorJson(409, 'client_id_conflict', 'client_id_conflict');
    }
    const row = await loadQuestion(actor.db, existing.id, actor.user.country_code);
    if (!row || row.listing_id !== listingId) return internalError();
    return jsonNoStore({ ...publicQuestion(row), deduped: true });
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
  const changes = metaChanges(inserted);
  if (changes === null || changes > 1) return internalError();
  if (changes === 0) {
    return errorJson(429, 'question_rate_limited', 'question_rate_limited');
  }
  const row = await loadQuestion(actor.db, id, actor.user.country_code);
  if (!row || row.listing_id !== listingId) return internalError();
  if (value.moderation_state === 'approved') {
    await notifyEngagement(env, actor, {
      userId: listing.seller_id, kind: 'listing_question',
      listingId, dedupeKey: `listing_question:${id}`,
      extra: { question_id: id },
    });
  }
  return jsonNoStore(publicQuestion(row), 201);
}

async function questionAction(
  request: Request, env: Env, url: URL, questionId: string, action: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'comment', `/api/listing-questions/${questionId}`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const row = await loadQuestion(actor.db, questionId, actor.user.country_code);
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
    const mismatch = bodyCountryGuard(body, actor.user.country_code);
    if (mismatch) return mismatch;
    const { ok, errors, value } = validateAnswerInput(body);
    if (!ok || !value || !cleanBodyText(value.answer, 1000)) {
      return errorJson(400, 'validation_failed', 'validation_failed', { errors });
    }
    if (moderationStateForText(value.answer) === 'pending') {
      return errorJson(400, 'contact_not_allowed', 'contact_not_allowed');
    }
    const answered = await actor.db
      .prepare('UPDATE listing_questions SET answer = ?, answered_at = ?, updated_at = ? WHERE id = ? AND country_code = ?')
      .bind(value.answer, now, now, questionId, actor.user.country_code)
      .run();
    if (metaChanges(answered) !== 1) return internalError();
    if (!row.answer) {
      await notifyEngagement(env, actor, {
        userId: row.asker_id, kind: 'question_answered',
        listingId: row.listing_id,
        dedupeKey: `question_answered:${questionId}`,
        extra: { question_id: questionId },
      });
    }
  } else if (action === 'hide' || action === 'unhide') {
    if (!isSeller && !isMod) return errorJson(404, 'question_not_found', 'question_not_found');
    const toggled = await actor.db
      .prepare('UPDATE listing_questions SET status = ?, updated_at = ? WHERE id = ? AND country_code = ?')
      .bind(action === 'hide' ? 'hidden' : 'visible', now, questionId, actor.user.country_code)
      .run();
    if (metaChanges(toggled) !== 1) return internalError();
    if (isMod && !isSeller) {
      await auditStaff(actor, `admin.questions.${action}`, 'listing_question',
        questionId, `admin.questions.${action}`);
    }
  } else if (action === 'delete') {
    if (row.asker_id !== actor.user.id && !isSeller && !isMod) {
      return errorJson(404, 'question_not_found', 'question_not_found');
    }
    const deleted = await actor.db
      .prepare("UPDATE listing_questions SET status = 'deleted', updated_at = ? WHERE id = ? AND country_code = ?")
      .bind(now, questionId, actor.user.country_code)
      .run();
    if (metaChanges(deleted) !== 1) return internalError();
    if (isMod && row.asker_id !== actor.user.id && !isSeller) {
      await auditStaff(actor, 'admin.questions.delete', 'listing_question',
        questionId, 'admin.questions.delete');
    }
    return jsonNoStore({ success: true, id: questionId, status: 'deleted' });
  } else if (action === 'moderate') {
    if (!isMod) return errorJson(403, 'moderator_required', 'moderator_required');
    const body = await readBody(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const mismatch = bodyCountryGuard(body, actor.user.country_code);
    if (mismatch) return mismatch;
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
    const moderated = await actor.db
      .prepare(
        `UPDATE listing_questions SET ${sets[decision]}, moderated_by = ?, moderated_at = ?, ` +
          'updated_at = ? WHERE id = ? AND country_code = ?',
      )
      .bind(actor.user.id, now, now, questionId, actor.user.country_code)
      .run();
    if (metaChanges(moderated) !== 1) return internalError();
    await auditStaff(actor, `admin.questions.${decision}`, 'listing_question',
      questionId, `admin.questions.${decision}`);
    if (decision === 'approve' && row.moderation_state !== 'approved') {
      await notifyEngagement(env,
        { ...actor, user: { ...actor.user, id: row.asker_id } }, {
          userId: row.seller_id, kind: 'listing_question',
          listingId: row.listing_id,
          dedupeKey: `listing_question:${questionId}`,
          extra: { question_id: questionId },
        });
    } else if (decision === 'reject' &&
        row.moderation_state !== 'rejected') {
      await notifyEngagement(env, actor, {
        userId: row.asker_id, kind: 'question_rejected',
        listingId: row.listing_id,
        dedupeKey: `question_moderation:${questionId}:rejected:${now}`,
        extra: { question_id: questionId },
      });
    }
  }
  const updated = await loadQuestion(actor.db, questionId, actor.user.country_code);
  if (!updated) return internalError();
  return jsonNoStore(publicQuestion(updated));
}

// ---------------------------------------------------------------------------
// Seller ratings
// ---------------------------------------------------------------------------

function ratingSane(r: unknown, country: string): r is RatingRow {
  if (!isRow(r)) return false;
  return cleanId(r.id) && r.country_code === country && cleanId(r.seller_id) &&
    cleanId(r.buyer_id) &&
    (r.buyer_name === undefined || cleanText(r.buyer_name, 500)) &&
    cleanId(r.listing_id) && cleanInt(r.stars, 1, 5) &&
    cleanBodyText(r.body, 1000) &&
    ['visible', 'hidden', 'deleted'].includes(r.status as string) &&
    epochMs(r.created_at) && epochMs(r.updated_at);
}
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
  if (!seller || !isRow(seller) || seller.id !== sellerId ||
      seller.country_code !== country || !cleanText(seller.display_name, 500)) {
    return sellerNotFound();
  }
  // P12 U-097: a blind rating whose window closed reveals at the
  // deadline even if neither party ever opens /deal-ratings/mine —
  // the public list is a reveal surface too. Claim-then-publish,
  // exactly like phase4 revealBlindRatings (subject is the seller
  // here, so the seller_ratings copy is always the public row).
  const dueAll = await db
    .prepare(
      'SELECT id, author_id, listing_id, stars, comment FROM deal_ratings ' +
        "WHERE subject_id = ? AND country_code = ? AND status = 'hidden' " +
        'AND window_closes_at <= ? LIMIT 50',
    )
    .bind(sellerId, country, Date.now())
    .all<{ id: string; author_id: string; listing_id: string;
           stars: number; comment: string }>();
  const due = rowsOf<{ id: string; author_id: string; listing_id: string;
                        stars: number; comment: string }>(dueAll);
  if (due === null) return internalError();
  for (const row of due) {
    if (!isRow(row) || !cleanId(row.id) || !cleanId(row.author_id) ||
        !cleanId(row.listing_id) || !cleanInt(row.stars, 1, 5) ||
        !cleanBodyText(row.comment, 500)) continue;
    const nowMs = Date.now();
    const claim = await db
      .prepare(
        "UPDATE deal_ratings SET status = 'revealed', revealed_at = ?, " +
          "updated_at = ? WHERE id = ? AND status = 'hidden'",
      )
      .bind(nowMs, nowMs, row.id)
      .run();
    if (metaChanges(claim) !== 1) continue;
    await db
      .prepare(
        'INSERT OR IGNORE INTO seller_ratings (id, country_code, seller_id, ' +
          'buyer_id, listing_id, stars, body, status, client_id, created_at, ' +
          "updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'visible', ?, ?, ?)",
      )
      .bind(row.id, country, sellerId, row.author_id, row.listing_id,
        row.stars, row.comment, `blind:${row.id}`, nowMs, nowMs)
      .run();
  }
  // Aggregate from real visible rows only; average null when none exist.
  // A revealed rating whose public copy was moderator-hidden or
  // author-deleted leaves the aggregate too (list and average agree).
  const groupedAll = await db
    .prepare(
      'SELECT stars, COUNT(*) AS n FROM deal_ratings ' +
        "WHERE subject_id = ? AND country_code = ? AND status = 'revealed' " +
        'AND NOT EXISTS (SELECT 1 FROM seller_ratings sr ' +
        "WHERE sr.id = deal_ratings.id AND sr.status <> 'visible') " +
        'GROUP BY stars',
    )
    .bind(sellerId, country)
    .all<{ stars: number; n: number }>();
  const grouped = rowsOf<{ stars: number; n: number }>(groupedAll);
  if (grouped === null) return internalError();
  const distribution: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let count = 0;
  let sum = 0;
  for (const g of grouped) {
    if (isRow(g) && cleanInt(g.stars, 1, 5) && cleanInt(g.n, 0, 1000000000)) {
      distribution[g.stars] = g.n;
      count += g.n;
      sum += g.stars * g.n;
    }
  }
  const all = await db
    .prepare(
      'SELECT r.id, r.country_code, r.seller_id, r.buyer_id, u.display_name AS buyer_name, ' +
        'r.listing_id, r.stars, r.body, r.status, r.created_at, r.updated_at ' +
        'FROM seller_ratings r JOIN users u ON u.id = r.buyer_id ' +
        "WHERE r.seller_id = ? AND r.country_code = ? AND r.status = 'visible' " +
        'ORDER BY r.created_at DESC, r.id DESC LIMIT ? OFFSET ?',
    )
    .bind(sellerId, country, page.limit, page.offset)
    .all<RatingRow>();
  const results = rowsOf<RatingRow>(all);
  if (results === null) return internalError();
  // P12: load-more must key off the ITEMS total, not aggregate.count
  // (confirmed-deal only) — the two legitimately differ while legacy
  // rows are listed, and keying off the aggregate hid or looped pages.
  const totalRow = await db
    .prepare(
      'SELECT COUNT(*) AS n FROM seller_ratings ' +
        "WHERE seller_id = ? AND country_code = ? AND status = 'visible'",
    )
    .bind(sellerId, country)
    .first<{ n: number }>();
  const itemsTotal = isRow(totalRow) && cleanInt(totalRow.n, 0, 1000000000)
    ? totalRow.n : results.length;
  return json(
    {
      seller: { id: seller.id, display_name: seller.display_name, country_code: seller.country_code },
      aggregate: {
        count,
        average: count === 0 ? null : Math.round((sum / count) * 100) / 100,
        distribution,
        proof: 'confirmed_deal_only',
        note_ar: 'المتوسط من تقييمات صفقات مؤكدة من الطرفين فقط؛ التقييمات القديمة موسومة ولا تدخل المتوسط.',
      },
      items: filterCountryRows<RatingRow>(results, country)
        .filter((row) => ratingSane(row, country) && row.seller_id === sellerId)
        .map((row) => ({ ...publicRating(row), proof: 'legacy_unverified' })),
      country,
      limit: page.limit,
      offset: page.offset,
      items_total: itemsTotal,
      has_more: page.offset + results.length < itemsTotal,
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
  if (!seller || !isRow(seller) || seller.id !== sellerId) return sellerNotFound();
  if (sellerId === actor.user.id) return errorJson(400, 'self_rating', 'self_rating');
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = bodyCountryGuard(body, country);
  if (mismatch) return mismatch;
  const { ok, errors, value } = validateRatingInput(body);
  if (!ok || !value || !cleanId(value.listing_id) ||
      !cleanInt(value.stars, 1, 5) || !cleanBodyText(value.body, 1000) ||
      !(value.client_id === null || cleanId(value.client_id))) {
    return errorJson(400, 'validation_failed', 'validation_failed', { errors });
  }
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
  if (!listing || !isRow(listing) || listing.id !== value.listing_id) {
    return listingNotFound();
  }
  // S09: a rating needs a deal confirmed by BOTH parties for this
  // listing; browsing or chatting never inflates a seller rating.
  const deal = await actor.db
    .prepare(
      'SELECT id FROM deal_confirmations WHERE listing_id = ? ' +
        'AND seller_id = ? AND buyer_id = ? AND country_code = ? ' +
        "AND status = 'confirmed' LIMIT 1",
    )
    .bind(value.listing_id, sellerId, actor.user.id, country)
    .first<{ id: string }>();
  if (!deal || !isRow(deal) || !cleanId(deal.id)) {
    return errorJson(403, 'rating_requires_confirmed_deal',
      'rating_requires_confirmed_deal',
      { note_ar: 'التقييم متاح بعد صفقة مؤكدة من الطرفين داخل المنصة.' });
  }
  const now = Date.now();
  const existing = await actor.db
    .prepare(
      'SELECT id, status FROM seller_ratings ' +
        'WHERE buyer_id = ? AND seller_id = ? AND listing_id = ? AND country_code = ?',
    )
    .bind(actor.user.id, sellerId, value.listing_id, country)
    .first<{ id: string; status: string }>();
  if (existing !== null && existing !== undefined &&
      !(isRow(existing) && cleanId(existing.id) &&
        ['visible', 'hidden', 'deleted'].includes(existing.status))) {
    return internalError();
  }
  let id: string;
  let created: boolean;
  if (existing) {
    // One row per buyer-seller-listing: re-rating edits the buyer's own
    // review. A moderator-hidden rating stays hidden; a buyer-deleted
    // one revives. Never a second row inflating the aggregate.
    id = existing.id;
    created = false;
    const updated = await actor.db
      .prepare(
        'UPDATE seller_ratings SET stars = ?, body = ?, client_id = COALESCE(?, client_id), ' +
          "status = CASE WHEN status = 'deleted' THEN 'visible' ELSE status END, updated_at = ? " +
          'WHERE id = ? AND country_code = ?',
      )
      .bind(value.stars, value.body, value.client_id, now, id, country)
      .run();
    if (metaChanges(updated) !== 1) return internalError();
    // P12: if this row is the public copy of a revealed blind rating
    // (same id), keep deal_ratings in sync or the aggregate would
    // keep counting the pre-edit stars forever.
    await actor.db
      .prepare(
        'UPDATE deal_ratings SET stars = ?, comment = ?, updated_at = ? ' +
          "WHERE id = ? AND author_id = ? AND country_code = ? " +
          "AND status = 'revealed'",
      )
      .bind(value.stars, value.body, now, id, actor.user.id, country)
      .run();
  } else {
    id = crypto.randomUUID();
    created = true;
    const inserted = await actor.db
      .prepare(
        'INSERT INTO seller_ratings (id, country_code, seller_id, buyer_id, listing_id, stars, ' +
          "body, status, client_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'visible', ?, ?, ?)",
      )
      .bind(id, country, sellerId, actor.user.id, value.listing_id, value.stars, value.body, value.client_id, now, now)
      .run();
    if (metaChanges(inserted) !== 1) return internalError();
  }
  const row = await actor.db
    .prepare(
      'SELECT r.id, r.country_code, r.seller_id, r.buyer_id, u.display_name AS buyer_name, ' +
        'r.listing_id, r.stars, r.body, r.status, r.created_at, r.updated_at ' +
        'FROM seller_ratings r JOIN users u ON u.id = r.buyer_id ' +
        'WHERE r.id = ? AND r.country_code = ?',
    )
    .bind(id, country)
    .first<RatingRow>();
  if (!ratingSane(row, country) || row.id !== id || row.seller_id !== sellerId) {
    return internalError();
  }
  return jsonNoStore({ ...publicRating(row), created }, created ? 201 : 200);
}

async function ratingAction(
  request: Request, env: Env, url: URL, ratingId: string, action: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'comment', `/api/seller-ratings/${ratingId}`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const row = await actor.db
    .prepare(
      'SELECT id, country_code, buyer_id, status FROM seller_ratings ' +
        'WHERE id = ? AND country_code = ?')
    .bind(ratingId, actor.user.country_code)
    .first<{ id: string; country_code: string; buyer_id: string; status: string }>();
  if (row !== null && row !== undefined &&
      !(isRow(row) && row.id === ratingId && cleanId(row.buyer_id) &&
        ['visible', 'hidden', 'deleted'].includes(row.status))) {
    return errorJson(404, 'rating_not_found', 'rating_not_found');
  }
  const isMod = actor.user.role === 'moderator' || actor.user.role === 'admin';
  if (!row || row.country_code !== actor.user.country_code || row.status === 'deleted') {
    return errorJson(404, 'rating_not_found', 'rating_not_found');
  }
  const now = Date.now();
  if (action === 'delete') {
    if (row.buyer_id !== actor.user.id && !isMod) {
      return errorJson(404, 'rating_not_found', 'rating_not_found');
    }
    const deleted = await actor.db
      .prepare("UPDATE seller_ratings SET status = 'deleted', updated_at = ? WHERE id = ? AND country_code = ?")
      .bind(now, ratingId, actor.user.country_code)
      .run();
    if (metaChanges(deleted) !== 1) return internalError();
    // P12: deleting the public copy of a revealed blind rating also
    // removes the deal_ratings row, so it leaves every aggregate.
    await actor.db
      .prepare(
        'DELETE FROM deal_ratings WHERE id = ? AND author_id = ? ' +
          'AND country_code = ?',
      )
      .bind(ratingId, row.buyer_id, actor.user.country_code)
      .run();
    if (isMod && row.buyer_id !== actor.user.id) {
      await auditStaff(actor, 'admin.ratings.delete', 'seller_rating',
        ratingId, 'admin.ratings.delete');
    }
    return jsonNoStore({ success: true, id: ratingId, status: 'deleted' });
  }
  // moderate
  if (!isMod) return errorJson(403, 'moderator_required', 'moderator_required');
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = bodyCountryGuard(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const decision = typeof body.decision === 'string' ? body.decision : '';
  if (!['hide', 'restore'].includes(decision)) {
    return errorJson(400, 'decision_invalid', 'decision_invalid');
  }
  const moderated = await actor.db
    .prepare(
      'UPDATE seller_ratings SET status = ?, moderated_by = ?, moderated_at = ?, updated_at = ? ' +
        'WHERE id = ? AND country_code = ?',
    )
    .bind(decision === 'hide' ? 'hidden' : 'visible', actor.user.id, now, now, ratingId, actor.user.country_code)
    .run();
  if (metaChanges(moderated) !== 1) return internalError();
  await auditStaff(actor, `admin.ratings.${decision}`, 'seller_rating',
    ratingId, `admin.ratings.${decision}`);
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
  // Migration 0038 overlay; absent pre-0038 = enabled (backend
  // SavedSearchIn default True, legacy missing counts as on).
  alerts_enabled?: number | boolean | null;
  // Migration 0039 overlay; absent pre-0039 = no custom filter
  // was ever stored.
  custom_fields?: Record<string, unknown>;
  // Migration 0058 overlay (S14 full filters) + display names.
  filters?: Record<string, unknown>;
  category_slug?: string | null;
  category_name?: string | null;
  subcategory_slug?: string | null;
  subcategory_name?: string | null;
  city_name?: string | null;
}

function savedSane(r: unknown, country: string, userId?: string): r is SavedSearchRow {
  if (!isRow(r)) return false;
  return cleanId(r.id) && cleanId(r.user_id) &&
    (userId === undefined || r.user_id === userId) && r.country_code === country &&
    cleanText(r.name, 80) && cleanText(r.q, 200) && cleanText(r.q_norm, 200) &&
    (r.category_id === null || cleanId(r.category_id)) &&
    (r.city_id === null || cleanId(r.city_id)) &&
    (r.min_price_minor === null || cleanInt(r.min_price_minor, 0, 1000000000000)) &&
    (r.max_price_minor === null || cleanInt(r.max_price_minor, 0, 1000000000000)) &&
    epochMs(r.created_at) && epochMs(r.updated_at);
}
function publicSavedSearch(row: SavedSearchRow) {
  const filters = row.filters ?? {};
  const subId = typeof filters.subcategory_id === 'string'
    ? filters.subcategory_id : null;
  return {
    id: row.id,
    country_code: row.country_code,
    name: row.name,
    q: row.q,
    category_id: row.category_id,
    city_id: row.city_id,
    min_price_minor: row.min_price_minor,
    max_price_minor: row.max_price_minor,
    alerts_enabled: row.alerts_enabled !== 0 &&
      row.alerts_enabled !== false,
    custom_fields: row.custom_fields ?? {},
    // S14: full filter set + legacy display aliases both clients
    // render (category/city names, major-unit prices) so a saved
    // search list shows exactly what was saved, on web and mobile.
    filters,
    subcategory_id: subId,
    region_id: typeof filters.region_id === 'string'
      ? filters.region_id : null,
    district_id: typeof filters.district_id === 'string'
      ? filters.district_id : null,
    location_id: typeof filters.location_id === 'string'
      ? filters.location_id : null,
    category: row.category_name ?? row.category_slug ?? null,
    category_slug: row.category_slug ?? null,
    subcategory: row.subcategory_name ?? row.subcategory_slug ?? null,
    subcategory_slug: row.subcategory_slug ?? null,
    city: row.city_name ?? null,
    min_price: minorToMajor(row.min_price_minor, row.country_code),
    max_price: minorToMajor(row.max_price_minor, row.country_code),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// Optional 0038/0039 overlay: pre-0038 D1 has no opt-out store,
// so every row reads enabled -- exactly the dispatch fallback;
// pre-0039 has no custom_fields store, so every row reads {}.
async function overlayAlertsEnabled(
  db: D1Database, rows: SavedSearchRow[],
): Promise<void> {
  if (!rows.length) return;
  const ids = rows.map((row) => row.id);
  const marks = ids.map(() => '?').join(',');
  let found: { results?: unknown[] } | null = null;
  try {
    found = await db.prepare(
      'SELECT id, alerts_enabled, custom_fields_json, filters_json ' +
      `FROM saved_searches WHERE id IN (${marks})`,
    ).bind(...ids).all<Record<string, unknown>>();
  } catch {
    try {
      found = await db.prepare(
        'SELECT id, alerts_enabled, custom_fields_json ' +
        `FROM saved_searches WHERE id IN (${marks})`,
      ).bind(...ids).all<Record<string, unknown>>();
    } catch {
      try {
        found = await db.prepare(
          'SELECT id, alerts_enabled FROM saved_searches ' +
          `WHERE id IN (${marks})`,
        ).bind(...ids).all<Record<string, unknown>>();
      } catch { /* pre-0038: enabled by default, no custom store */ }
    }
  }
  if (!found) return;
  const byId = new Map<string, Record<string, unknown>>();
  for (const row of found.results ?? []) {
    if (isRow(row) && typeof row.id === 'string') byId.set(row.id, row);
  }
  for (const row of rows) {
    const stored = byId.get(row.id);
    if (!stored) continue;
    row.alerts_enabled =
      stored.alerts_enabled === 0 || stored.alerts_enabled === false
        ? 0 : 1;
    if (typeof stored.custom_fields_json === 'string' &&
        stored.custom_fields_json.length <= 8192) {
      try {
        const parsed: unknown = JSON.parse(stored.custom_fields_json);
        row.custom_fields = isRow(parsed) ? parsed : {};
      } catch { row.custom_fields = {}; }
    }
    if (typeof stored.filters_json === 'string' &&
        stored.filters_json.length <= 8192) {
      try {
        const parsed: unknown = JSON.parse(stored.filters_json);
        row.filters = isRow(parsed) ? parsed : {};
      } catch { row.filters = {}; }
    }
  }
  // Display names for category/subcategory/city (country-fenced).
  try {
    const catIds = [...new Set(rows.flatMap((row) => [
      row.category_id,
      typeof row.filters?.subcategory_id === 'string'
        ? row.filters.subcategory_id : null,
    ]).filter((v): v is string => typeof v === 'string' && !!v))];
    if (catIds.length) {
      // json_each: 50 saved searches x (category+subcategory) + country
      // = 101 binds > D1 cap; names silently vanished at the max.
      const cats = await db.prepare(
        'SELECT id, slug, name_ar FROM categories ' +
        'WHERE country_code = ? AND id IN (SELECT value FROM json_each(?))',
      ).bind(rows[0]!.country_code, JSON.stringify(catIds))
        .all<Record<string, unknown>>();
      const byCat = new Map<string, Record<string, unknown>>();
      for (const c of cats?.results ?? []) {
        if (isRow(c) && typeof c.id === 'string') byCat.set(c.id, c);
      }
      for (const row of rows) {
        const cat = row.category_id ? byCat.get(row.category_id) : null;
        if (cat) {
          row.category_slug = typeof cat.slug === 'string' ? cat.slug : null;
          row.category_name = typeof cat.name_ar === 'string'
            ? cat.name_ar : null;
        }
        const subId = typeof row.filters?.subcategory_id === 'string'
          ? row.filters.subcategory_id : null;
        const sub = subId ? byCat.get(subId) : null;
        if (sub) {
          row.subcategory_slug = typeof sub.slug === 'string'
            ? sub.slug : null;
          row.subcategory_name = typeof sub.name_ar === 'string'
            ? sub.name_ar : null;
        }
      }
    }
    const cityIds = [...new Set(rows.map((row) => row.city_id)
      .filter((v): v is string => typeof v === 'string' && !!v))];
    if (cityIds.length) {
      const cities = await db.prepare(
        'SELECT id, name_ar FROM locations ' +
        'WHERE country_code = ? AND id IN (SELECT value FROM json_each(?))',
      ).bind(rows[0]!.country_code, JSON.stringify(cityIds))
        .all<Record<string, unknown>>();
      const byCity = new Map<string, string>();
      for (const c of cities?.results ?? []) {
        if (isRow(c) && typeof c.id === 'string' &&
            typeof c.name_ar === 'string') byCity.set(c.id, c.name_ar);
      }
      for (const row of rows) {
        if (row.city_id) row.city_name = byCity.get(row.city_id) ?? null;
      }
    }
  } catch { /* names are display-only; ids/filters still exact */ }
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
  const mismatch = bodyCountryGuard(body, country);
  if (mismatch) return mismatch;
  // Backend SavedSearchIn.alerts_enabled: bool, default True.
  if (body.alerts_enabled !== undefined &&
      typeof body.alerts_enabled !== 'boolean') {
    return errorJson(400, 'alerts_enabled_invalid',
      'alerts_enabled_invalid');
  }
  const alertsEnabled = body.alerts_enabled !== false;
  const { ok, errors, value } = validateSavedSearchInput(body, actor.user.country_code);
  if (!ok || !value || !cleanText(value.name, 80) || !cleanText(value.q, 200) ||
      !cleanText(value.q_norm, 200) ||
      !(value.category_id === null || cleanId(value.category_id)) ||
      !(value.city_id === null || cleanId(value.city_id)) ||
      !(value.min_price_minor === null || cleanInt(value.min_price_minor, 0, 1000000000000)) ||
      !(value.max_price_minor === null || cleanInt(value.max_price_minor, 0, 1000000000000)) ||
      typeof value.signature !== 'string' || value.signature.length > 8192) {
    return errorJson(400, 'validation_failed', 'validation_failed', { errors });
  }
  if (value.category_id !== null) {
    const category = await actor.db
      .prepare('SELECT id FROM categories WHERE id = ? AND country_code = ? AND is_active = 1')
      .bind(value.category_id, country)
      .first<{ id: string }>();
    if (!category || !isRow(category) || category.id !== value.category_id) {
      return errorJson(400, 'category_not_in_country', 'category_not_in_country', { country });
    }
  }
  if (value.city_id !== null) {
    const city = await actor.db
      .prepare(
        'SELECT id FROM locations WHERE id = ? AND country_code = ? AND is_active = 1 ' +
          "AND level = 'adm2'",
      )
      .bind(value.city_id, country)
      .first<{ id: string }>();
    if (!city || !isRow(city) || city.id !== value.city_id) {
      return errorJson(400, 'city_not_in_country', 'city_not_in_country', { country });
    }
  }
  // S14 legacy alias resolution: category/subcategory slugs and a
  // city slug/name resolve inside the user's country or the save is
  // rejected explicitly -- a filter is never silently dropped.
  const filters: Record<string, unknown> = { ...(value.filters ?? {}) };
  const resolveCategoryRef = async (
    ref: string,
  ): Promise<{ id: string; parent_id: string | null } | null> => {
    const row: unknown = await actor.db.prepare(
      'SELECT id, parent_id FROM categories WHERE country_code = ? ' +
      'AND is_active = 1 AND (slug = ? OR id = ?) LIMIT 1',
    ).bind(country, ref, ref).first();
    return isRow(row) && cleanId(row.id)
      ? { id: row.id,
          parent_id: cleanId(row.parent_id) ? row.parent_id : null }
      : null;
  };
  if (value.legacy?.category) {
    const resolved = await resolveCategoryRef(value.legacy.category);
    if (!resolved) {
      return errorJson(400, 'category_not_in_country',
        'category_not_in_country', { country });
    }
    if (value.category_id !== null &&
        value.category_id !== resolved.id) {
      return errorJson(400, 'validation_failed', 'validation_failed',
        { errors: ['category_conflict'] });
    }
    value.category_id = resolved.id;
  }
  if (value.legacy?.subcategory) {
    const resolved = await resolveCategoryRef(value.legacy.subcategory);
    if (!resolved) {
      return errorJson(400, 'subcategory_not_in_country',
        'subcategory_not_in_country', { country });
    }
    if (typeof filters.subcategory_id === 'string' &&
        filters.subcategory_id !== resolved.id) {
      return errorJson(400, 'validation_failed', 'validation_failed',
        { errors: ['subcategory_conflict'] });
    }
    filters.subcategory_id = resolved.id;
    if (value.category_id === null && resolved.parent_id) {
      value.category_id = resolved.parent_id;
    }
  }
  if (typeof filters.subcategory_id === 'string') {
    const sub = await resolveCategoryRef(filters.subcategory_id);
    if (!sub || sub.id !== filters.subcategory_id) {
      return errorJson(400, 'subcategory_not_in_country',
        'subcategory_not_in_country', { country });
    }
    if (value.category_id === null && sub.parent_id) {
      value.category_id = sub.parent_id;
    } else if (value.category_id !== null &&
        sub.parent_id !== null &&
        sub.parent_id !== value.category_id &&
        sub.id !== value.category_id) {
      return errorJson(400, 'validation_failed', 'validation_failed',
        { errors: ['subcategory_conflict'] });
    }
  }
  for (const key of ['region_id', 'district_id', 'location_id'] as const) {
    const ref = filters[key];
    if (typeof ref === 'string') {
      const row: unknown = await actor.db.prepare(
        'SELECT id FROM locations WHERE id = ? AND country_code = ? ' +
        'AND is_active = 1 LIMIT 1',
      ).bind(ref, country).first();
      if (!isRow(row) || row.id !== ref) {
        return errorJson(400, 'location_not_in_country',
          'location_not_in_country', { country });
      }
    }
  }
  if (value.legacy?.city && value.city_id === null) {
    const row: unknown = await actor.db.prepare(
      'SELECT id FROM locations WHERE country_code = ? ' +
      'AND is_active = 1 AND (slug = ? OR id = ? OR name_ar = ? ' +
      "OR name_en = ?) AND level IN ('adm2', 'city') LIMIT 1",
    ).bind(country, value.legacy.city, value.legacy.city,
      value.legacy.city, value.legacy.city).first();
    if (!isRow(row) || !cleanId(row.id)) {
      return errorJson(400, 'city_not_in_country',
        'city_not_in_country', { country });
    }
    value.city_id = row.id;
  } else if (value.legacy?.city && value.city_id !== null) {
    const row: unknown = await actor.db.prepare(
      'SELECT id FROM locations WHERE country_code = ? ' +
      'AND (slug = ? OR id = ? OR name_ar = ? OR name_en = ?) LIMIT 1',
    ).bind(country, value.legacy.city, value.legacy.city,
      value.legacy.city, value.legacy.city).first();
    if (isRow(row) && cleanId(row.id) && row.id !== value.city_id) {
      return errorJson(400, 'validation_failed', 'validation_failed',
        { errors: ['city_conflict'] });
    }
  }
  value.filters = filters;
  // Signature after resolution so a slug save dedupes with the
  // canonical id save of the same search.
  value.signature = savedSearchSignature(value);
  const customToValidate = isRow(value.custom_fields)
    ? value.custom_fields : {};
  if (Object.keys(customToValidate).length &&
      !(await customFieldsTaxonomyValid(actor.db, country,
          value.category_id, customToValidate))) {
    return errorJson(400, 'validation_failed', 'validation_failed',
      { errors: ['custom_fields_invalid'] });
  }
  // Validation canonicalizes custom values in place (label ->
  // value_key); the dedupe signature must be computed from the
  // canonical form or a label save and a key save of the same
  // search split into two rows.
  value.signature = savedSearchSignature(value);
  const existing = await actor.db
    .prepare(`SELECT ${SAVED_COLUMNS} FROM saved_searches WHERE user_id = ? AND country_code = ? AND signature = ?`)
    .bind(actor.user.id, country, value.signature)
    .first<SavedSearchRow>();
  if (existing !== null && existing !== undefined) {
    if (!savedSane(existing, country, actor.user.id)) return internalError();
    // Re-save updates the alert preference (backend save_search
    // updates the existing row incl. alerts_enabled). The dedupe
    // signature includes custom_fields, so a re-save here carries
    // the same custom filter the row already stores.
    let alertsStored = false;
    if (body.alerts_enabled !== undefined) {
      try {
        await actor.db.prepare(
          'UPDATE saved_searches SET alerts_enabled = ?, ' +
          'updated_at = ? WHERE id = ? AND user_id = ? ' +
          'AND country_code = ?',
        ).bind(alertsEnabled ? 1 : 0, Date.now(), existing.id,
          actor.user.id, country).run();
        alertsStored = true;
      } catch {
        if (!alertsEnabled) {
          return errorJson(503, 'alerts_unavailable',
            'alerts_unavailable');
        }
      }
    }
    await overlayAlertsEnabled(actor.db, [existing]);
    if (alertsStored) existing.alerts_enabled = alertsEnabled ? 1 : 0;
    return jsonNoStore({ ...publicSavedSearch(existing), deduped: true });
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  const customFields = value.custom_fields ?? {};
  const hasCustom = Object.keys(customFields).length > 0;
  const hasFilters = Object.keys(filters).length > 0;
  // Atomic per-user-per-country cap, same pattern as reveal/comment
  // limits. Country-scoped like the list/delete above: rows saved
  // before an account country transfer stay in the old country,
  // invisible here, and must not fill this country's cap.
  const insertSaved = (alertsColumn: boolean, customColumn: boolean,
      filtersColumn: boolean) =>
    actor.db
      .prepare(
        'INSERT INTO saved_searches (id, user_id, country_code, name, q, q_norm, category_id, ' +
          'city_id, min_price_minor, max_price_minor, signature, created_at, updated_at' +
          (alertsColumn ? ', alerts_enabled' : '') +
          (customColumn ? ', custom_fields_json' : '') +
          (filtersColumn ? ', filters_json' : '') + ') ' +
          'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?' +
          (alertsColumn ? ', ?' : '') + (customColumn ? ', ?' : '') +
          (filtersColumn ? ', ?' : '') +
          ' WHERE ' +
          '(SELECT COUNT(*) FROM saved_searches WHERE user_id = ? ' +
          'AND country_code = ?) < ?',
      )
      .bind(
        id, actor.user.id, country, value.name, value.q, value.q_norm,
        value.category_id, value.city_id, value.min_price_minor,
        value.max_price_minor,
        value.signature, now, now,
        ...(alertsColumn ? [alertsEnabled ? 1 : 0] : []),
        ...(customColumn ? [JSON.stringify(customFields)] : []),
        ...(filtersColumn ? [JSON.stringify(filters)] : []),
        actor.user.id, country, SAVED_SEARCH_MAX_PER_USER,
      )
      .run();
  // Pre-migration D1 cannot store an opt-out / custom / full filter;
  // never silently drop any -- fall back only when the value being
  // dropped is the default (alerts on, no custom, no filters).
  let inserted = null;
  const attempts: Array<[boolean, boolean, boolean]> = [[true, true, true]];
  if (!hasFilters) attempts.push([true, true, false]);
  if (!hasCustom && !hasFilters) attempts.push([true, false, false]);
  if (alertsEnabled && !hasFilters) attempts.push([false, true, false]);
  if (alertsEnabled && !hasCustom && !hasFilters) {
    attempts.push([false, false, false]);
  }
  for (const [alertsColumn, customColumn, filtersColumn] of attempts) {
    try {
      inserted = await insertSaved(alertsColumn, customColumn,
        filtersColumn);
      break;
    } catch { /* try the next pre-migration shape */ }
  }
  if (inserted === null) {
    if (hasFilters) {
      return errorJson(503, 'filters_unavailable', 'filters_unavailable');
    }
    if (hasCustom) {
      return errorJson(503, 'custom_fields_unavailable',
        'custom_fields_unavailable');
    }
    return errorJson(503, 'alerts_unavailable', 'alerts_unavailable');
  }
  const changes = metaChanges(inserted);
  if (changes === null || changes > 1) return internalError();
  if (changes === 0) {
    return errorJson(429, 'saved_search_limit', 'saved_search_limit', {
      limit: SAVED_SEARCH_MAX_PER_USER,
    });
  }
  const row = await actor.db
    .prepare(
      `SELECT ${SAVED_COLUMNS} FROM saved_searches ` +
        'WHERE id = ? AND user_id = ? AND country_code = ?')
    .bind(id, actor.user.id, country)
    .first<SavedSearchRow>();
  if (!savedSane(row, country, actor.user.id) || row.id !== id) return internalError();
  row.alerts_enabled = alertsEnabled ? 1 : 0;
  row.custom_fields = customFields;
  row.filters = filters;
  await overlayAlertsEnabled(actor.db, [row]);
  row.filters = filters;
  return jsonNoStore(publicSavedSearch(row), 201);
}

// Taxonomy validation of saved-search custom_fields (backend
// save_search -> build_custom_field_filters(custom_field_pairs)):
// only filterable taxonomy fields, type-checked values, select
// values accepted exactly as the backend builder accepts them:
// a known option key, a legacy alias (auto-built label or
// manual variant, generated table in legacy-value-aliases.mjs)
// whose stable key is a known option, the value itself being
// an OPTION_LABELS key, or an alias whose stable key is an
// OPTION_LABELS key; seeded Arabic/English option labels also
// stand (the seed-carried subset). Field definitions come from the
// seeded categories.attrs_schema_json (seed generator field_
// schema: key/type/filterable/options, already country-filtered,
// so the backend country-scoped rejection is inherent). A
// category with no seeded schema (unseeded D1) cannot be
// validated against anything real, so shape-only validation
// stands -- the same pre-migration fallback law as 0038/0039.
// Backend raises 422; workers validation answers 400
// validation_failed, as every other saved-search shape error.
function taxonomyFieldDefs(schemaJson: unknown):
    Array<Record<string, unknown>> {
  if (typeof schemaJson !== 'string' ||
      schemaJson.length > 262144) return [];
  try {
    const parsed: unknown = JSON.parse(schemaJson);
    const fields = isRow(parsed) && Array.isArray(parsed.fields)
      ? parsed.fields : [];
    return fields.filter(isRow).slice(0, 400);
  } catch { return []; }
}
async function customFieldsTaxonomyValid(
  db: D1Database, country: string, categoryId: string | null,
  custom: Record<string, unknown>,
): Promise<boolean> {
  const schemas: string[] = [];
  try {
    if (categoryId !== null) {
      const cat: unknown = await db.prepare(
        'SELECT parent_id, attrs_schema_json FROM categories ' +
        'WHERE id = ? AND country_code = ?',
      ).bind(categoryId, country).first();
      if (!isRow(cat)) return true; // category check already ran
      if (typeof cat.parent_id === 'string' && cat.parent_id) {
        const parent: unknown = await db.prepare(
          'SELECT attrs_schema_json FROM categories ' +
          'WHERE id = ? AND country_code = ?',
        ).bind(cat.parent_id, country).first();
        if (isRow(parent) &&
            typeof parent.attrs_schema_json === 'string') {
          schemas.push(parent.attrs_schema_json);
        }
      } else if (typeof cat.attrs_schema_json === 'string') {
        schemas.push(cat.attrs_schema_json);
      }
    } else {
      const found = await db.prepare(
        'SELECT attrs_schema_json FROM categories ' +
        'WHERE country_code = ? AND parent_id IS NULL ' +
        'AND is_active = 1 LIMIT 64',
      ).bind(country).all<Record<string, unknown>>();
      for (const row of (found?.results ?? [])) {
        if (isRow(row) &&
            typeof row.attrs_schema_json === 'string') {
          schemas.push(row.attrs_schema_json);
        }
      }
    }
  } catch { return true; }
  const defsByKey = new Map<string,
    Array<Record<string, unknown>>>();
  for (const schema of schemas) {
    for (const def of taxonomyFieldDefs(schema)) {
      if (def.filterable !== true ||
          typeof def.key !== 'string') continue;
      const list = defsByKey.get(def.key) ?? [];
      list.push(def);
      defsByKey.set(def.key, list);
    }
  }
  if (!defsByKey.size) return true; // unseeded: shape-only law
  const numeric = (v: unknown): boolean =>
    (typeof v === 'number' && Number.isFinite(v)) ||
    (typeof v === 'string' && v.trim() !== '' &&
     Number.isFinite(Number(v)));
  const isoDate = (v: unknown): boolean =>
    typeof v === 'string' &&
    /^\d{4}-\d{2}-\d{2}/.test(v.trim()) &&
    !Number.isNaN(Date.parse(v.trim()));
  const boolValue = (v: unknown): boolean =>
    typeof v === 'boolean' ||
    (typeof v === 'string' &&
     ['true', 'false', '1', '0',
      '\u0646\u0639\u0645', '\u0644\u0627']
       .includes(v.trim().toLowerCase()));
  for (const [key, wanted] of Object.entries(custom)) {
    const defs = defsByKey.get(key);
    if (!defs) return false; // unknown / non-filterable filter
    const types = new Set(defs.map((d) => d.type));
    const ftype = types.has('select') ? 'select'
      : types.has('multi') ? 'multi'
      : types.size === 1 && types.has('boolean') ? 'boolean'
      : types.size === 1 && types.has('number') ? 'number'
      : types.size === 1 && types.has('date') ? 'date'
      : types.has('catalog') ? 'catalog' : 'text';
    if (isRow(wanted)) { // {min, max} range: number/date only
      if (ftype === 'number') {
        if ((wanted.min !== undefined && !numeric(wanted.min)) ||
            (wanted.max !== undefined && !numeric(wanted.max))) {
          return false;
        }
      } else if (ftype === 'date') {
        if ((wanted.min !== undefined && !isoDate(wanted.min)) ||
            (wanted.max !== undefined && !isoDate(wanted.max))) {
          return false;
        }
      } else return false;
      continue;
    }
    const values = Array.isArray(wanted) ? wanted : [wanted];
    if (ftype === 'number') {
      if (!values.every(numeric)) return false;
    } else if (ftype === 'date') {
      if (!values.every(isoDate)) return false;
    } else if (ftype === 'boolean') {
      if (!values.every(boolValue)) return false;
    } else if (ftype === 'select' || ftype === 'multi') {
      const valid = new Set<string>();
      const canonicalOf = new Map<string, string>();
      for (const def of defs) {
        const opts = [
          ...(Array.isArray(def.options) ? def.options : []),
          ...(Array.isArray(def.options_detail)
            ? def.options_detail : []),
        ];
        for (const opt of opts) {
          if (!isRow(opt)) continue;
          const optKey = typeof opt.key === 'string' && opt.key
            ? opt.key : null;
          for (const label of [opt.key, opt.label_ar,
              opt.label_en]) {
            if (typeof label === 'string' && label) {
              valid.add(label);
              // Taxonomy single-source law: a saved filter stores
              // the value_key posting/search use, never the
              // display label the picker showed.
              if (optKey && !canonicalOf.has(label)) {
                canonicalOf.set(label, optKey);
              }
            }
          }
        }
      }
      // build_custom_field_filters select/multi law: reject
      // only when the value is not a valid option, its legacy
      // alias target is not a valid option, and neither the
      // value nor its target is an OPTION_LABELS key.
      const accepted = (v: unknown): boolean => {
        if (typeof v !== 'string') return false;
        if (valid.has(v) || isOptionLabelKey(v)) return true;
        const target = legacyValueAliasTarget(key, v);
        return target !== null &&
          (valid.has(String(target)) ||
           (typeof target === 'string' &&
            isOptionLabelKey(target)));
      };
      if (valid.size && !values.every(accepted)) return false;
      const canon = (v: unknown): unknown => {
        if (typeof v !== 'string') return v;
        const direct = canonicalOf.get(v);
        if (direct) return direct;
        const target = legacyValueAliasTarget(key, v);
        if (typeof target === 'string' && target) {
          return canonicalOf.get(target) ?? target;
        }
        return v;
      };
      custom[key] = Array.isArray(wanted)
        ? wanted.map(canon) : canon(wanted);
    }
    // catalog / text: any bounded scalar (shape law already ran)
  }
  return true;
}

async function listSavedSearches(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/search/saved');
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const all = await actor.db
    .prepare(
      `SELECT ${SAVED_COLUMNS} FROM saved_searches WHERE user_id = ? AND country_code = ? ` +
        'ORDER BY created_at DESC, id DESC LIMIT ?',
    )
    .bind(actor.user.id, actor.user.country_code, SAVED_SEARCH_MAX_PER_USER)
    .all<SavedSearchRow>();
  const results = rowsOf<SavedSearchRow>(all);
  if (results === null) return internalError();
  const mine = filterCountryRows<SavedSearchRow>(
    results, actor.user.country_code)
    .filter((row) => savedSane(row, actor.user.country_code, actor.user.id));
  await overlayAlertsEnabled(actor.db, mine);
  return jsonNoStore({
    items: mine.map(publicSavedSearch),
    country: actor.user.country_code,
  });
}

async function loadOwnSavedSearch(actor: Actor, id: string): Promise<SavedSearchRow | null> {
  const row = await actor.db
    .prepare(`SELECT ${SAVED_COLUMNS} FROM saved_searches WHERE id = ? AND user_id = ? AND country_code = ?`)
    .bind(id, actor.user.id, actor.user.country_code)
    .first<SavedSearchRow>();
  if (!(savedSane(row, actor.user.country_code, actor.user.id) &&
      row.id === id)) return null;
  await overlayAlertsEnabled(actor.db, [row]);
  return row;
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
  const changes = metaChanges(removed);
  if (changes === null || changes > 1) return internalError();
  if (changes === 0) {
    return errorJson(404, 'saved_search_not_found', 'saved_search_not_found');
  }
  return jsonNoStore({ success: true, id, deleted: true });
}

// S32a: saved-search mute is ONE switch. alerts_enabled is the
// canonical store dispatch already honours; the legacy
// notification_mutes scope='search' row is cleared on every toggle
// so resume truly resumes (two switches let the UI show
// "alerts off" while the mute button toggled the other store, and
// unmuting could never resume a search saved with alerts off).
// The search itself is never deleted by muting.
async function patchSavedSearchAlerts(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/search/saved/${id}`);
  if (!isActor(actor)) return actor.error;
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const body = await readBody(request);
  if (!body || typeof body.alerts_enabled !== 'boolean') {
    return errorJson(400, 'alerts_enabled_invalid',
      'alerts_enabled_invalid');
  }
  const mismatch = bodyCountryGuard(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const saved = await loadOwnSavedSearch(actor, id);
  if (!saved) return errorJson(404, 'saved_search_not_found', 'saved_search_not_found');
  let updated;
  try {
    updated = await actor.db.prepare(
      'UPDATE saved_searches SET alerts_enabled = ?, updated_at = ? ' +
      'WHERE id = ? AND user_id = ? AND country_code = ?',
    ).bind(body.alerts_enabled ? 1 : 0, Date.now(), id,
      actor.user.id, actor.user.country_code).run();
  } catch {
    // Pre-0038 D1 has no opt-out store: say so, never fake a mute.
    return errorJson(503, 'alerts_store_unavailable',
      'alerts_store_unavailable');
  }
  if (metaChanges(updated) !== 1) return internalError();
  try {
    await actor.db.prepare(
      'DELETE FROM notification_mutes WHERE user_id = ? ' +
      "AND country_code = ? AND scope = 'search' AND target_id = ?",
    ).bind(actor.user.id, actor.user.country_code, id).run();
  } catch { /* legacy mute store absent: alerts switch still exact */ }
  const fresh = await loadOwnSavedSearch(actor, id);
  if (!fresh) return internalError();
  return jsonNoStore({
    ...publicSavedSearch(fresh),
    muted: body.alerts_enabled === false,
  });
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
  if (dupQuery(url, ['limit'])) return errorJson(400, 'paging_invalid', 'paging_invalid');
  const limit = clampLimit(url.searchParams.get('limit'));
  const fts = saved.q.trim() === ''
    ? null
    : expandedFtsQuery(saved.q, { country, synonyms: await loadSynonymMap(actor.db, country) });
  if (saved.q.trim() !== '' && fts === null) {
    return jsonNoStore({ saved_search: publicSavedSearch(saved),
      items: [], total: 0, country, limit });
  }
  const filters = saved.filters ?? {};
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
  // Running a saved search honours hide/block like browse does; it
  // previously returned hidden and blocked-seller listings verbatim.
  sql +=
    ' AND NOT EXISTS (SELECT 1 FROM hidden_listings h ' +
    'WHERE h.user_id = ? AND h.listing_id = l.id AND h.country_code = ?) ' +
    'AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.country_code = ? ' +
    'AND ((b.blocker_id = ? AND b.blocked_id = l.seller_id) ' +
    'OR (b.blocker_id = l.seller_id AND b.blocked_id = ?)))';
  binds.push(actor.user.id, country, country, actor.user.id,
    actor.user.id);
  // Category tree (S14): parent includes descendants; a saved
  // subcategory narrows to its branch.
  const treeFilter = (categoryId: string) => {
    sql += ' AND l.category_id IN (WITH RECURSIVE tree(id) AS ' +
      '(SELECT ? UNION ALL SELECT c.id FROM categories c ' +
      'JOIN tree ON c.parent_id = tree.id WHERE c.country_code = ?) ' +
      'SELECT id FROM tree)';
    binds.push(categoryId, country);
  };
  if (typeof filters.subcategory_id === 'string') {
    treeFilter(filters.subcategory_id);
  } else if (saved.category_id) {
    treeFilter(saved.category_id);
  }
  if (saved.city_id) { sql += ' AND l.city_id = ?'; binds.push(saved.city_id); }
  if (typeof filters.region_id === 'string') {
    sql += ' AND l.region_id = ?'; binds.push(filters.region_id);
  }
  if (typeof filters.district_id === 'string') {
    sql += ' AND l.district_id = ?'; binds.push(filters.district_id);
  }
  if (typeof filters.location_id === 'string') {
    sql += ' AND (l.city_id = ? OR l.district_id = ? OR l.region_id = ?)';
    binds.push(filters.location_id, filters.location_id,
      filters.location_id);
  }
  if (saved.min_price_minor !== null) { sql += ' AND l.price_minor >= ?'; binds.push(saved.min_price_minor); }
  if (saved.max_price_minor !== null) { sql += ' AND l.price_minor <= ?'; binds.push(saved.max_price_minor); }
  if (filters.has_real_price === true) {
    sql += " AND l.price_minor > 0 AND l.price_type IN ('fixed', 'negotiable')";
  }
  if (filters.verified_only === true ||
      filters.seller_verified_only === true) {
    sql += ' AND u.licence_verified_at IS NOT NULL';
  }
  if (filters.phone_verified_only === true) {
    sql += ' AND u.phone_verified_at IS NOT NULL ' +
      "AND u.phone_proof_method IN ('telegram_contact', 'sms_otp')";
  }
  if (filters.confirmed_deals_only === true) {
    sql += ' AND EXISTS (SELECT 1 FROM deal_confirmations dc ' +
      'WHERE dc.seller_id = l.seller_id AND dc.country_code = ? ' +
      "AND dc.status = 'confirmed')";
    binds.push(country);
  }
  if (typeof filters.days === 'number') {
    sql += ' AND l.sort_at >= ?';
    binds.push(Date.now() - filters.days * 86_400_000);
  }
  if (filters.photo_only === true) {
    sql += ' AND EXISTS (SELECT 1 FROM media_assets ma' +
      ' WHERE ma.listing_id = l.id AND ma.country_code = ?' +
      " AND ma.kind = 'image' AND ma.status = 'ready'" +
      ' AND ma.deleted_at IS NULL)';
    binds.push(country);
  }
  if (filters.has_video === true) {
    sql += ' AND EXISTS (SELECT 1 FROM media_assets ma' +
      ' WHERE ma.listing_id = l.id AND ma.country_code = ?' +
      " AND ma.kind = 'video' AND ma.status = 'ready'" +
      ' AND ma.deleted_at IS NULL)';
    binds.push(country);
  }
  // Remaining filters (custom_fields, seller_type, min_trust,
  // min_rating) have no SQL index shape, so the run post-filters in
  // JS over a bounded scan with the same matcher dispatch uses.
  const customFields = saved.custom_fields ?? {};
  const hasCustom = Object.keys(customFields).length > 0;
  const needsPostFilter = hasCustom ||
    typeof filters.seller_type === 'string' ||
    typeof filters.min_trust === 'string' ||
    typeof filters.min_rating === 'number';
  const sort = typeof filters.sort === 'string' ? filters.sort : 'newest';
  // Relevance runs BM25 (same weights as browse). Nearest/farthest/
  // fastest need live viewer coords/response data a saved search
  // does not store; they run newest and say so via sort_applied,
  // never silently pretend.
  const sortApplied = sort === 'relevance' && fts === null ? 'newest'
    : ['nearest', 'farthest', 'fastest_response'].includes(sort)
      ? 'newest' : sort;
  const orderBy = sortApplied === 'relevance'
    ? 'bm25(listings_fts, 0, 0, 10.0, 1.0, 3.0) ASC, l.sort_at DESC, l.id DESC'
    : sort === 'oldest' ? 'l.sort_at ASC, l.id ASC'
    : sort === 'price_asc'
      ? 'COALESCE(l.price_minor, 9007199254740991) ASC, l.sort_at DESC, l.id DESC'
    : sort === 'price_desc'
      ? 'COALESCE(l.price_minor, -1) DESC, l.sort_at DESC, l.id DESC'
    : sort === 'popular'
      ? '(l.view_count + l.favorite_count + l.click_count) DESC, l.sort_at DESC, l.id DESC'
    : 'l.sort_at DESC, l.id DESC';
  sql += ` ORDER BY ${orderBy} LIMIT ?`;
  binds.push(needsPostFilter ? Math.max(limit, 500) : limit + 1);
  const all = await actor.db.prepare(sql).bind(...binds).all<ListingJoinRow>();
  const results = rowsOf<ListingJoinRow>(all);
  if (results === null) return internalError();
  let rows = filterCountryRows<ListingJoinRow>(results, country)
    .filter((row) => listingSane(row, country));
  let total: number | null = null;
  if (needsPostFilter) {
    // Stamp seller facts for the matcher (bounded, one query).
    const sellerIds = [...new Set(rows.map((row) => row.seller_id))]
      .filter((v) => cleanId(v)).slice(0, 500);
    const sellerFacts = new Map<string, Record<string, unknown>>();
    if (sellerIds.length) {
      // Chunked under D1's 100-bind cap: up to 500 seller ids + 5
      // scalar binds threw on production, and the catch below then
      // failed the post-filter closed -- an empty saved-search run
      // exactly when many sellers matched.
      for (let i = 0; i < sellerIds.length; i += 90) {
        const chunk = sellerIds.slice(i, i + 90);
        try {
        const found = await actor.db.prepare(
          'SELECT u.id, u.profile_json, u.phone_verified_at, ' +
          'u.phone_proof_method, u.email_verified_at, ' +
          'u.licence_verified_at, u.created_at, ' +
          '(SELECT AVG(sr.stars) FROM deal_ratings sr ' +
          'WHERE sr.subject_id = u.id AND sr.country_code = ? ' +
          "AND sr.status = 'revealed') AS rating_avg, " +
          '(SELECT COUNT(*) FROM listings lv WHERE lv.seller_id = u.id ' +
          "AND lv.country_code = ? AND lv.status = 'active' " +
          'AND lv.deleted_at IS NULL ' +
          'AND (lv.expires_at IS NULL OR lv.expires_at > ?)) ' +
          'AS active_count, ' +
          '(SELECT COUNT(*) FROM deal_confirmations dc ' +
          'WHERE dc.seller_id = u.id AND dc.country_code = ? ' +
          "AND dc.status = 'confirmed') AS confirmed_deals, " +
          'us.store_name, us.store_description, us.store_logo, ' +
          'us.store_cover, us.business_hours_json ' +
          'FROM users u LEFT JOIN user_storefronts us ' +
          'ON us.user_id = u.id AND us.country_code = ? ' +
          `WHERE u.id IN (${chunk.map(() => '?').join(',')})`,
        ).bind(country, country, Date.now(), country, country, ...chunk)
          .all<Record<string, unknown>>();
        for (const r of found?.results ?? []) {
          if (isRow(r) && typeof r.id === 'string') {
            sellerFacts.set(r.id, r);
          }
        }
        } catch { /* facts unobserved: post-filter fails closed */ }
      }
    }
    rows = rows.filter((row) => {
      const facts = sellerFacts.get(row.seller_id);
      let attrs: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(row.attrs_json ?? '{}');
        if (isRow(parsed)) attrs = parsed;
      } catch { /* corrupt attrs */ }
      return savedSearchMatches(
        { custom_fields: customFields, filters },
        {
          attrs_json: row.attrs_json,
          category_id: row.category_id,
          city_id: row.city_id,
          region_id: row.region_id,
          district_id: row.district_id,
          price_minor: row.price_minor,
          price_type: row.price_type,
          sort_at: row.sort_at,
          created_at: row.created_at,
          has_photo: true, has_video: true,
          seller_type_basis: facts
            ? sellerTypeBasis(attrs, {
                profile_json: facts.profile_json,
                storefront: facts,
              }, typeof facts.active_count === 'number'
                ? facts.active_count : 0)
            : null,
          seller_phone_verified_at: facts?.phone_verified_at ?? null,
          seller_phone_proof_method: facts?.phone_proof_method ?? null,
          seller_email_verified_at: facts?.email_verified_at ?? null,
          seller_licence_verified_at:
            facts?.licence_verified_at ?? null,
          seller_created_at: facts?.created_at ?? null,
          seller_rating_avg: facts?.rating_avg ?? null,
          seller_confirmed_deals:
            typeof facts?.confirmed_deals === 'number'
              ? facts.confirmed_deals : null,
        });
    });
    total = rows.length <= limit && results.length < 500
      ? rows.length : null;
    rows = rows.slice(0, limit);
  } else {
    total = rows.length <= limit ? rows.length : null;
    rows = rows.slice(0, limit);
  }
  return jsonNoStore({
    saved_search: publicSavedSearch(saved),
    items: rows.map(publicListing),
    total,
    total_approx: total === null,
    sort_applied: sortApplied,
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
  const changes = metaChanges(inserted);
  if (changes === null || changes > 1) throw new Error('search_event_unconfirmed');
  return changes > 0;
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
  const mismatch = bodyCountryGuard(body, actor.user.country_code);
  if (mismatch) return mismatch;
  const normalized = normalizeSearchQuery(body.q);
  if (normalized === null || !cleanText(normalized.q, 200) ||
      !cleanText(normalized.q_norm, 200)) {
    return errorJson(400, 'query_not_recordable', 'query_not_recordable');
  }
  const country = actor.user.country_code;
  const now = Date.now();
  const written = await actor.db
    .prepare(
      'INSERT INTO search_history (id, user_id, country_code, q, q_norm, search_count, ' +
        'last_searched_at, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?) ' +
        'ON CONFLICT (user_id, country_code, q_norm) DO UPDATE SET ' +
        'q = excluded.q, search_count = search_count + 1, last_searched_at = excluded.last_searched_at',
    )
    .bind(crypto.randomUUID(), actor.user.id, country, normalized.q, normalized.q_norm, now, now)
    .run();
  if (metaChanges(written) !== 1) return internalError();
  // Keep only the newest N per user (privacy + bounded storage).
  const pruned = await actor.db
    .prepare(
      'DELETE FROM search_history WHERE user_id = ? AND country_code = ? AND id NOT IN ' +
        '(SELECT id FROM search_history WHERE user_id = ? AND country_code = ? ' +
        ' ORDER BY last_searched_at DESC, id DESC LIMIT ?)',
    )
    .bind(actor.user.id, country, actor.user.id, country, SEARCH_HISTORY_MAX_PER_USER)
    .run();
  if (metaChanges(pruned) === null) return internalError();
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
  if (dupQuery(url, ['limit'])) return errorJson(400, 'paging_invalid', 'paging_invalid');
  const limit = clampLimit(url.searchParams.get('limit'), 50, SEARCH_HISTORY_MAX_PER_USER);
  const all = await actor.db
    .prepare(
      'SELECT id, country_code, q, q_norm, search_count, last_searched_at FROM search_history ' +
        'WHERE user_id = ? AND country_code = ? ORDER BY last_searched_at DESC, id DESC LIMIT ?',
    )
    .bind(actor.user.id, actor.user.country_code, limit)
    .all<Record<string, unknown> & { country_code: string }>();
  const results = rowsOf<Record<string, unknown> & { country_code: string }>(all);
  if (results === null) return internalError();
  const items = (filterCountryRows(results, actor.user.country_code) as
    Record<string, unknown>[])
    .filter((r) => cleanId(r.id) && cleanText(r.q, 200) && cleanText(r.q_norm, 200) &&
      cleanInt(r.search_count, 1, 1000000000) && epochMs(r.last_searched_at))
    .map((r) => ({
      id: r.id, country_code: r.country_code, q: r.q, q_norm: r.q_norm,
      search_count: r.search_count, last_searched_at: r.last_searched_at,
    }));
  return jsonNoStore({ items, country: actor.user.country_code, limit });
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
  const deleted = metaChanges(removed);
  if (deleted === null) return internalError();
  return jsonNoStore({ success: true, deleted });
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
  // Every alias spelling must agree; null/array/padded values are
  // malformed, never coerced (['SA'] -> 'SA') or treated as absent.
  const aliasCodes: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    const raw = body[name];
    if (raw === undefined || raw === '') continue;
    if (typeof raw !== 'string' || !/^[A-Za-z]{2}$/.test(raw)) {
      return errorJson(400, 'country_unsupported', 'country_unsupported', {
        country: typeof raw === 'string' && raw.length <= 8 ? raw : null,
      });
    }
    aliasCodes.push(raw.toUpperCase());
  }
  const distinct = [...new Set(aliasCodes)];
  if (distinct.length > 1) {
    return errorJson(400, 'country_conflict', 'country_conflict', { countries: distinct });
  }
  const fromBody = distinct[0];
  if (fromBody !== undefined && !SUPPORTED.includes(fromBody)) {
    return errorJson(400, 'country_unsupported', 'country_unsupported', { country: fromBody });
  }
  const cfCountry = (request as unknown as { cf?: { country?: unknown } }).cf?.country;
  if (!resolved.explicit && typeof cfCountry === 'string' &&
      SUPPORTED.includes(cfCountry) && fromBody !== undefined &&
      fromBody !== cfCountry) {
    // Detected country wins over a client claim (trending pollution guard).
    return errorJson(400, 'country_conflict', 'country_conflict');
  }
  if (resolved.explicit) {
    if (fromBody !== undefined && fromBody !== country) {
      return errorJson(400, 'country_conflict', 'country_conflict');
    }
  } else if (fromBody !== undefined) {
    country = fromBody;
  }
  const clientId = parseClientId(body.client_id);
  if (clientId === null) return errorJson(400, 'client_id_invalid', 'client_id_invalid');
  const normalized = normalizeSearchQuery(body.q);
  if (normalized === null || !cleanText(normalized.q_norm, 200)) {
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
  if (dupQuery(url, ['limit'])) return errorJson(400, 'paging_invalid', 'paging_invalid');
  const limit = clampLimit(url.searchParams.get('limit'), 10, 20);
  const since = Date.now() - TRENDING_WINDOW_MS;
  // Per-country only, distinct-actor threshold: a query searched by one
  // person (however often) never appears, and no actor identity leaves.
  const all = await db
    .prepare(
      'SELECT q_norm, COUNT(DISTINCT actor_hash) AS actors, COUNT(*) AS searches ' +
        'FROM search_events WHERE country_code = ? AND created_at > ? ' +
        'GROUP BY q_norm HAVING COUNT(DISTINCT actor_hash) >= ? ' +
        'ORDER BY actors DESC, searches DESC, q_norm ASC LIMIT ?',
    )
    .bind(country, since, TRENDING_MIN_ACTORS, limit)
    .all<{ q_norm: string; actors: number; searches: number }>();
  const results = rowsOf<{ q_norm: string; actors: number; searches: number }>(all);
  if (results === null) return internalError();
  return json(
    {
      items: results
        .filter((r) => isRow(r) && cleanText(r.q_norm, 200) &&
          cleanInt(r.actors, TRENDING_MIN_ACTORS, 1000000000) &&
          cleanInt(r.searches, 1, 1000000000))
        .map((r) => ({ q: r.q_norm, actors: r.actors, searches: r.searches })),
      country,
      window_days: 7,
      min_actors: TRENDING_MIN_ACTORS,
      limit,
    },
    200,
    // Meta tier (300s edge): a 7-day GROUP BY over search_events is
    // the priciest search read and its answer moves slowly; listing
    // writes do not change it, so no purge tag (see public-cache).
    publicCacheHeaders(country, explicit, 'meta'),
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
  const listing = await loadCounterListing(db, country, listingId);
  if (!listing) return listingNotFound();
  // Body is optional here; do not trust content-length (absent on some
  // clients). Empty body = {}, malformed/duplicate-key/oversized-byte
  // JSON = 400, same strict reader as every other body.
  const rawText = await readBodyText(request, 65536);
  if (rawText === null) return errorJson(400, 'body_invalid', 'body_invalid');
  let body: Record<string, unknown> = {};
  if (rawText.trim() !== '') {
    if (hasDuplicateTopLevelKeys(rawText)) {
      return errorJson(400, 'body_invalid', 'body_invalid');
    }
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (!isRow(parsed)) return errorJson(400, 'body_invalid', 'body_invalid');
      body = parsed;
    } catch {
      return errorJson(400, 'body_invalid', 'body_invalid');
    }
  }
  const countryGuard = bodyCountryGuard(body, country);
  if (countryGuard) {
    // Guest surface: a conflicting client country is a plain 400,
    // never a switch-required for an account that may not exist.
    return countryGuard.status === 409
      ? errorJson(400, 'country_conflict', 'country_conflict') : countryGuard;
  }
  const actor = await optionalActor(request, env);
  // Counts come from the loader row (already sanity-checked);
  // re-selecting them before/after the increment cost two extra
  // D1 row reads per view/click. The counted increment is applied
  // locally below -- a concurrent increment landing in between is
  // the same race the old re-select only narrowed, not closed.
  const baseCounts = {
    view_count: listing.view_count,
    click_count: listing.click_count ?? 0,
  };
  if (actor && actor.user.id === listing.seller_id) {
    // The seller refreshing their own listing is not an audience view.
    return jsonNoStore({
      listing_id: listingId, country_code: country, kind, counted: false,
      // Backend click/view contract: ok always true on a 2xx,
      // tracked only when the event was accepted/counted.
      ok: true, tracked: false,
      reason: 'own_listing', ...baseCounts,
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
  const changes = metaChanges(inserted);
  if (changes === null || changes > 1) return internalError();
  const counted = changes > 0;
  if (counted) {
    const column = kind === 'view' ? 'view_count' : 'click_count';
    const bumped = await db
      .prepare(`UPDATE listings SET ${column} = ${column} + 1 WHERE id = ? AND country_code = ?`)
      .bind(listingId, country)
      .run();
    if (metaChanges(bumped) !== 1) return internalError();
  }
  // S15 real recently-viewed: signed-in same-country views record
  // (even when the public counter deduped this window).
  if (kind === 'view' && actor && actor.user.country_code === country) {
    try {
      const { recordRecentView } = await import('./s15-engagement.ts');
      await recordRecentView(db, actor.user.id, country, listingId);
    } catch { /* history is best-effort beside the counter */ }
  }
  const finalCounts = counted
    ? { ...baseCounts,
        [kind === 'view' ? 'view_count' : 'click_count']:
          baseCounts[kind === 'view' ? 'view_count' : 'click_count'] + 1 }
    : baseCounts;
  return jsonNoStore({
    listing_id: listingId, country_code: country, kind, counted,
    ok: true, tracked: counted, ...finalCounts,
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
  // Containment: no DB/env/row-shape failure may throw out of the
  // handler (leaking internals or breaking JSON encoding upstream).
  try {
    return await dispatchEngagementRoute(request, env, url);
  } catch {
    return internalError();
  }
}

async function dispatchEngagementRoute(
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
    const toggle = pathname.match(new RegExp(`^${prefix}/([^/]+)/toggle$`));
    if (toggle) {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      const id = safeDecode(toggle[1]!);
      return id === null ? listingNotFound() : toggleMark(request, env, url, table, id);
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
    if (method === 'PATCH') {
      return patchSavedSearchAlerts(request, env, url, id);
    }
    if (method !== 'DELETE') return methodNotAllowed(['DELETE', 'PATCH']);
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
