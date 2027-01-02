// Phase 2 social routes: seller/category follows + following list,
// recommended + story feeds, comment edit.
//
// Legacy routes (contracts/routes.json phase 2, backend/server.py):
//   POST   /api/sellers/{seller_id}/follow     (toggle / ?following=)
//   DELETE /api/sellers/{seller_id}/follow
//   GET    /api/sellers/{seller_id}/follow-status
//   GET    /api/following                      (categories + sellers)
//   POST   /api/follow/category/{name}
//   DELETE /api/follow/category/{name}
//   GET    /api/listings/recommended           (60% category + trending)
//   GET    /api/listings/stories               (story-format listings)
// New routes (no legacy counterpart; task-requested, marked as such):
//   GET    /api/sellers/{seller_id}/followers  (public follower list)
//   POST   /api/listings/stories               (create story listing)
//   DELETE /api/listings/stories/{listing_id}  (owner soft-delete)
//   POST   /api/listings/stories/{listing_id}/view (deduped view count)
//   PUT|PATCH /api/listing-comments/{comment_id}  (author-only edit)
// Wiring note for the parent: register handleSocialRoute BEFORE
// handleEngagementRoute (engagement 405s PUT/PATCH on listing-comments)
// and anywhere relative to listings/discovery (reserved segments make
// recommended/stories fall through; seller sub-paths do not collide).
//
// Isolation contract (same as listings/engagement): country is the
// partition key. Personal routes scope to the account HOME country
// stamped from the users row; explicit foreign country = 409 switch
// required. Public feeds resolve ONE browse country and carry a
// structural country_code predicate on every query. Foreign-country
// seller/category/listing/comment ids are indistinguishable 404s.
// Guests may read recommended/stories/followers; follow, story
// create/delete and comment edit need a session (401 auth_required).
import type { Env } from './env.ts';
import { notifyUser } from './phase6-notifications.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { clampLimit, dbForCountry, filterCountryRows, normalizeArabic, tokenize } from './logic.mjs';
import { publicListing, validateListingInput, type ListingDbRow } from './listings.mjs';
import { counterWindowBucket, parseOffset } from './engagement.mjs';
import {
  persistContentFlags, scanListingContent, scanTextContent,
} from './content-flags.mjs';
import {
  LISTING_COLUMNS,
  clientCountryMismatch,
  dbNotConfigured,
  isActor,
  listingNotFound,
  loadListing,
  optionalActor,
  publicCacheHeaders,
  readBody,
  requireActor,
  regulatedGateError,
  resolveRequestCountry,
  validateCategoryAttrs,
  type Actor,
} from './listings-routes.ts';
import {
  FOLLOW_MAX_PER_USER,
  RECOMMENDED_TRENDING_WINDOW_MS,
  isStoryAttrs,
  parseCategoryName,
  parseFeedLimit,
  parseFollowingParam,
  recommendedSplit,
  storyAttrs,
  validateCommentEditInput,
} from './social.mjs';
import {
  buildAffinityProfile, diversify, scoreRecommended,
} from './recommendations.mjs';

interface SellerRow {
  id: string; country_code: string; display_name: string;
  status: string; deleted_at: number | null; created_at: number;
}
interface FollowingCategoryRow {
  category_id: string; category: string; name_ar: string;
  country_code: string; ts: number;
}
interface FollowingSellerRow {
  seller_id: string; country_code: string; ts: number; seller_name: string;
}
interface FollowerRow {
  id: string; display_name: string; country_code: string; followed_at: number;
}
interface CommentRow {
  id: string; listing_id: string; country_code: string; author_id: string;
  author_name: string; parent_id: string | null; body: string;
  status: string; moderation_state: string; seller_id: string;
  created_at: number; updated_at: number; edited_at: number | null;
}

const PUBLIC_PREDICATE =
  "l.country_code = ? AND l.status = 'active' AND l.deleted_at IS NULL " +
  'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
  "AND u.status = 'active' AND u.deleted_at IS NULL";
const STORY_PREDICATE =
  "(json_extract(l.attrs_json, '$.listing_format') = 'story' " +
  "OR (json_extract(l.attrs_json, '$.listing_format') IS NULL " +
  "AND json_extract(l.attrs_json, '$.is_story') = 1))";

const sellerNotFound = (): Response =>
  errorJson(404, 'seller_not_found', 'seller_not_found');
const commentNotFound = (): Response =>
  errorJson(404, 'comment_not_found', 'comment_not_found');

function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

// Malformed-input guards (2026-12-22 audit): path ids, actor/resolved
// country, DB row shapes and counts are never trusted verbatim. Caps
// preserve valid traffic (ids are uuid/slug sized in production).
const INVISIBLE_RE =
  /[\u0000-\u0020\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const cleanId = (raw: unknown, max = 128): string | null =>
  typeof raw === 'string' && raw.length >= 1 && raw.length <= max &&
  !INVISIBLE_RE.test(raw) && !raw.includes('/') && !raw.includes('\\')
    ? raw : null;
const COUNTRY_RE = /^[A-Z]{2}$/;
const internalError = (): Response =>
  errorJson(500, 'internal_error', 'internal_error');
const safeCount = (raw: unknown): number => {
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0
    ? Math.trunc(n) : 0;
};
const safeText = (raw: unknown): string => (typeof raw === 'string' ? raw : '');
const safeRows = <T,>(raw: unknown): T[] => (Array.isArray(raw) ? raw as T[] : []);
const isPlainObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const changesOf = (run: unknown): number =>
  safeCount((run as { meta?: { changes?: unknown } } | null)?.meta?.changes);
// Shared live-follow cap (seller + category + location): count only
// follows the /api/following surface can actually show -- a live
// in-country seller who is not blocked either way, an existing
// category, an existing location. Dead rows (banned/deleted/blocked
// seller, deleted category/location) are invisible in both clients
// and their ids never surface there to unfollow, so counting them
// filled the cap forever. Seller/category inserts previously also
// ignored location follows entirely, so the shared cap the location
// path enforced could be exceeded through the other two doors.
// Binds: user, country, country, user, user, user, country, user,
// country (see liveFollowBinds).
const LIVE_FOLLOW_COUNT_SQL =
  "((SELECT COUNT(*) FROM follows f JOIN users u " +
  "ON u.id = f.target_id AND u.country_code = f.country_code " +
  "AND u.status = 'active' AND u.deleted_at IS NULL " +
  "WHERE f.follower_id = ? AND f.target_type = 'seller' " +
  'AND f.country_code = ? ' +
  'AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.country_code = ? ' +
  'AND ((b.blocker_id = ? AND b.blocked_id = f.target_id) ' +
  'OR (b.blocker_id = f.target_id AND b.blocked_id = ?)))) + ' +
  '(SELECT COUNT(*) FROM follows f JOIN categories c ' +
  'ON c.id = f.target_id AND c.country_code = f.country_code ' +
  "WHERE f.follower_id = ? AND f.target_type = 'category' " +
  'AND f.country_code = ?) + ' +
  '(SELECT COUNT(*) FROM location_follows f JOIN locations loc ' +
  'ON loc.id = f.location_id AND loc.country_code = f.country_code ' +
  'WHERE f.follower_id = ? AND f.country_code = ?))';
const liveFollowBinds = (userId: string, country: string): unknown[] => [
  userId, country, country, userId, userId, userId, country, userId,
  country,
];
// Pre-0060 D1 has no location_follows table: seller/category
// follows must keep working there with the old follows-only cap
// instead of failing every follow (same degrade pattern as the
// following list's location section).
async function cappedFollowInsert(
  db: D1Database, liveSql: string, liveBinds: unknown[],
  fallbackSql: string, fallbackBinds: unknown[],
): Promise<unknown> {
  try {
    return await db.prepare(liveSql).bind(...liveBinds).run();
  } catch {
    return db.prepare(fallbackSql).bind(...fallbackBinds).run();
  }
}

/** A session helper returning a malformed actor must fail closed, not
 *  bind an unbounded/foreign country or id into every query. */
const actorSane = (actor: Actor): boolean =>
  cleanId(actor?.user?.id) !== null &&
  typeof actor?.user?.country_code === 'string' &&
  COUNTRY_RE.test(actor.user.country_code) &&
  typeof actor?.db?.prepare === 'function';

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Personal-route country guard (same contract as engagement): an
 *  explicit country disagreeing with the account home country is a
 *  409 switch-required, never a silent cross-country read/write. */
function personalCountryGuard(
  request: Request, url: URL, env: Env, actor: Actor,
): Response | null {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  if (!COUNTRY_RE.test(resolved.country ?? '')) return internalError();
  if (resolved.explicit && resolved.country !== actor.user.country_code) {
    return errorJson(409, 'country_switch_required', 'country_switch_required', {
      home_country: actor.user.country_code,
      requested_country: resolved.country,
    });
  }
  return null;
}

function paging(url: URL): { limit: number; offset: number } | { error: Response } {
  const offset = parseOffset(url.searchParams.get('offset') ?? url.searchParams.get('skip'));
  if (offset === null) return { error: errorJson(400, 'offset_invalid', 'offset_invalid') };
  return { limit: clampLimit(url.searchParams.get('limit')), offset };
}

async function loadSellerInCountry(
  db: D1Database, sellerId: string, country: string,
): Promise<SellerRow | null> {
  const row = await db
    .prepare(
      'SELECT id, country_code, display_name, status, deleted_at, created_at ' +
      'FROM users WHERE id = ? AND country_code = ?',
    )
    .bind(sellerId, country)
    .first<SellerRow>();
  return row && row.id === sellerId && row.country_code === country ? row : null;
}

const isLiveSeller = (row: SellerRow | null): row is SellerRow =>
  row !== null && row.status === 'active' && row.deleted_at === null;

async function blockedBetween(
  db: D1Database, a: string, b: string, country: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
      '((blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?))',
    )
    .bind(country, a, b, b, a)
    .first<{ x: number }>();
  return row !== null;
}

async function followerCount(
  db: D1Database, sellerId: string, country: string,
): Promise<number> {
  const row = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM follows WHERE target_type = 'seller' " +
      'AND target_id = ? AND country_code = ?',
    )
    .bind(sellerId, country)
    .first<{ n: number }>();
  return safeCount(row?.n);
}

// ---------------------------------------------------------------------------
// Seller follow / unfollow / status (legacy)
// ---------------------------------------------------------------------------

async function followSeller(
  request: Request, env: Env, url: URL, sellerId: string,
  forced: boolean | null,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/sellers/${sellerId}/follow`);
  if (!isActor(actor)) return actor.error;
  if (!actorSane(actor)) return internalError();
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const country = actor.user.country_code;
  if (sellerId === actor.user.id) {
    return errorJson(400, 'self_follow', 'self_follow');
  }
  const desired = forced ?? parseFollowingParam(url.searchParams.get('following'));
  if (desired === 'invalid') {
    return errorJson(400, 'following_invalid', 'following_invalid');
  }
  const existing = await actor.db
    .prepare(
      "SELECT created_at FROM follows WHERE follower_id = ? AND target_type = 'seller' " +
      'AND target_id = ? AND country_code = ?',
    )
    .bind(actor.user.id, sellerId, country)
    .first<{ created_at: number }>();

  // Unfollow (explicit false, DELETE, or legacy toggle-off): works even
  // after block/ban when a row exists. No row + no live in-country
  // seller is a 404 (foreign/missing indistinguishable); no row + live
  // seller is an idempotent false.
  if (desired === false || (desired === null && existing)) {
    if (!existing) {
      const seller = await loadSellerInCountry(actor.db, sellerId, country);
      if (!isLiveSeller(seller)) return sellerNotFound();
    }
    const removed = await actor.db
      .prepare(
        "DELETE FROM follows WHERE follower_id = ? AND target_type = 'seller' " +
        'AND target_id = ? AND country_code = ?',
      )
      .bind(actor.user.id, sellerId, country)
      .run();
    return jsonNoStore({
      following: false, seller_id: sellerId, country_code: country,
      removed: changesOf(removed) > 0,
      followers: await followerCount(actor.db, sellerId, country),
    });
  }

  const seller = await loadSellerInCountry(actor.db, sellerId, country);
  if (!isLiveSeller(seller)) return sellerNotFound();
  if (await blockedBetween(actor.db, actor.user.id, sellerId, country)) {
    return errorJson(403, 'blocked', 'blocked');
  }
  if (!existing) {
    // Atomic cap: the insert only lands while under the legacy limit;
    // INSERT OR IGNORE makes concurrent/duplicate follows converge.
    const inserted = await cappedFollowInsert(actor.db,
      "INSERT OR IGNORE INTO follows (follower_id, target_type, target_id, country_code, created_at) " +
      "SELECT ?, 'seller', ?, ?, ? WHERE " +
      LIVE_FOLLOW_COUNT_SQL + ' < ?',
      [actor.user.id, sellerId, country, Date.now(),
        ...liveFollowBinds(actor.user.id, country), FOLLOW_MAX_PER_USER],
      "INSERT OR IGNORE INTO follows (follower_id, target_type, target_id, country_code, created_at) " +
      "SELECT ?, 'seller', ?, ?, ? WHERE " +
      '(SELECT COUNT(*) FROM follows WHERE follower_id = ? AND country_code = ?) < ?',
      [actor.user.id, sellerId, country, Date.now(),
        actor.user.id, country, FOLLOW_MAX_PER_USER]);
    if (changesOf(inserted) === 0) {
      const raced = await actor.db
        .prepare(
          "SELECT 1 AS x FROM follows WHERE follower_id = ? AND target_type = 'seller' " +
          'AND target_id = ? AND country_code = ?',
        )
        .bind(actor.user.id, sellerId, country)
        .first<{ x: number }>();
      if (!raced) return errorJson(429, 'follow_limit', 'follow_limit');
    }
    // New follower notifies the seller once (inbox + web/Expo push,
    // prefs/mute/quiet-hours inside notifyUser). Only on a real row
    // creation: re-follow after unfollow is deduped per day so
    // follow/unfollow toggling cannot spam the seller. Best-effort:
    // a notification failure never fails the follow itself.
    if (changesOf(inserted) > 0) {
      try {
        await notifyUser(env, actor.db, {
          userId: sellerId, country, kind: 'new_follower',
          category: 'social',
          params: { from_user_id: actor.user.id },
          deepLink: `/seller/${actor.user.id}`,
          dedupeKey: `new_follower:${actor.user.id}:${sellerId}:${Math.floor(Date.now() / 86_400_000)}`,
        });
      } catch { /* follow already landed */ }
    }
  }
  return jsonNoStore({
    following: true, seller_id: sellerId, country_code: country,
    created: !existing,
    followers: await followerCount(actor.db, sellerId, country),
  });
}

async function followStatus(
  request: Request, env: Env, url: URL, sellerId: string,
): Promise<Response> {
  // Legacy requires auth here (guest gate classification in auth.mjs
  // says public; the handler contract wins: 401 auth_required).
  const actor = await requireActor(request, env, 'personal', `/api/sellers/${sellerId}/follow-status`);
  if (!isActor(actor)) return actor.error;
  if (!actorSane(actor)) return internalError();
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const country = actor.user.country_code;
  if (sellerId === actor.user.id) {
    return jsonNoStore({ following: false, country_code: country, exists: true, self: true });
  }
  const seller = await loadSellerInCountry(actor.db, sellerId, country);
  if (!isLiveSeller(seller) ||
      await blockedBetween(actor.db, actor.user.id, sellerId, country)) {
    // Legacy: never claim following=true for a deleted/banned/blocked/
    // foreign seller.
    return jsonNoStore({ following: false, country_code: country, exists: false });
  }
  const row = await actor.db
    .prepare(
      "SELECT 1 AS x FROM follows WHERE follower_id = ? AND target_type = 'seller' " +
      'AND target_id = ? AND country_code = ?',
    )
    .bind(actor.user.id, sellerId, country)
    .first<{ x: number }>();
  return jsonNoStore({
    following: row !== null, country_code: country, exists: true,
    followers: await followerCount(actor.db, sellerId, country),
  });
}

// ---------------------------------------------------------------------------
// Following list (legacy) + followers list (new)
// ---------------------------------------------------------------------------

async function listFollowing(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/following');
  if (!isActor(actor)) return actor.error;
  if (!actorSane(actor)) return internalError();
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const country = actor.user.country_code;
  const page = paging(url);
  if ('error' in page) return page.error;
  const countOf = async (sql: string, binds: unknown[]): Promise<number> => {
    try {
      const row: unknown = await actor.db.prepare(sql).bind(...binds).first();
      return isPlainObj(row) && typeof row.n === 'number' ? row.n : 0;
    } catch { return 0; }
  };
  const sellerWhere = "f.follower_id = ? AND f.target_type = 'seller' " +
    'AND f.country_code = ? AND u.country_code = f.country_code ' +
    "AND u.status = 'active' AND u.deleted_at IS NULL " +
    'AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.country_code = ? AND ' +
    '  ((b.blocker_id = ? AND b.blocked_id = f.target_id) ' +
    '   OR (b.blocker_id = f.target_id AND b.blocked_id = ?)))';
  const sellerBinds = [actor.user.id, country, country,
    actor.user.id, actor.user.id];
  const [catTotal, sellerTotal, locTotal] = await Promise.all([
    countOf('SELECT COUNT(*) AS n FROM follows f ' +
      'JOIN categories c ON c.id = f.target_id ' +
      'AND c.country_code = f.country_code ' +
      "WHERE f.follower_id = ? AND f.target_type = 'category' " +
      'AND f.country_code = ?', [actor.user.id, country]),
    countOf('SELECT COUNT(*) AS n FROM follows f ' +
      'JOIN users u ON u.id = f.target_id WHERE ' + sellerWhere,
      sellerBinds),
    countOf('SELECT COUNT(*) AS n FROM location_follows f ' +
      'JOIN locations loc ON loc.id = f.location_id ' +
      'AND loc.country_code = f.country_code ' +
      'WHERE f.follower_id = ? AND f.country_code = ?',
      [actor.user.id, country]),
  ]);
  const { results: catRows } = await actor.db
    .prepare(
      'SELECT f.target_id AS category_id, c.slug AS category, c.name_ar, ' +
      'f.country_code, f.created_at AS ts FROM follows f ' +
      'JOIN categories c ON c.id = f.target_id AND c.country_code = f.country_code ' +
      "WHERE f.follower_id = ? AND f.target_type = 'category' AND f.country_code = ? " +
      'ORDER BY f.created_at DESC, f.target_id DESC LIMIT ? OFFSET ?',
    )
    .bind(actor.user.id, country, page.limit, page.offset)
    .all<FollowingCategoryRow>();
  const { results: sellerRows } = await actor.db
    .prepare(
      'SELECT f.target_id AS seller_id, f.country_code, f.created_at AS ts, ' +
      'u.display_name AS seller_name FROM follows f ' +
      'JOIN users u ON u.id = f.target_id WHERE ' + sellerWhere +
      ' ORDER BY f.created_at DESC, f.target_id DESC LIMIT ? OFFSET ?',
    )
    .bind(...sellerBinds, page.limit, page.offset)
    .all<FollowingSellerRow>();
  let locRows: Array<Record<string, unknown>> = [];
  try {
    const found = await actor.db.prepare(
      'SELECT f.location_id, loc.slug, loc.name_ar, loc.level, ' +
      'f.country_code, f.created_at AS ts FROM location_follows f ' +
      'JOIN locations loc ON loc.id = f.location_id ' +
      'AND loc.country_code = f.country_code ' +
      'WHERE f.follower_id = ? AND f.country_code = ? ' +
      'ORDER BY f.created_at DESC, f.location_id DESC LIMIT ? OFFSET ?',
    ).bind(actor.user.id, country, page.limit, page.offset)
      .all<Record<string, unknown>>();
    locRows = safeRows(found?.results);
  } catch { locRows = []; }
  const categories = filterCountryRows<FollowingCategoryRow>(safeRows(catRows), country)
    .filter((row) => cleanId(row.category_id) !== null)
    .map((row) => ({
      category_id: row.category_id, category: safeText(row.category),
      name_ar: safeText(row.name_ar), country_code: row.country_code,
      ts: safeCount(row.ts),
    }));
  const sellers = filterCountryRows<FollowingSellerRow>(safeRows(sellerRows), country)
    .filter((row) => cleanId(row.seller_id) !== null)
    .map((row) => ({
      seller_id: row.seller_id,
      country_code: row.country_code,
      ts: safeCount(row.ts),
      seller: { id: row.seller_id, name: safeText(row.seller_name), display_name: safeText(row.seller_name), avatar_url: null },
    }));
  const locations = locRows
    .filter((row) => isPlainObj(row) && cleanId(row.location_id) !== null &&
      row.country_code === country)
    .map((row) => ({
      location_id: row.location_id,
      slug: safeText(row.slug), name_ar: safeText(row.name_ar),
      level: safeText(row.level), country_code: row.country_code,
      ts: safeCount(row.ts),
    }));
  return jsonNoStore({
    categories, sellers, locations, country_code: country, country,
    limit: page.limit, offset: page.offset,
    totals: { categories: catTotal, sellers: sellerTotal,
      locations: locTotal },
    total: catTotal + sellerTotal + locTotal,
  });
}

async function listFollowers(
  request: Request, env: Env, url: URL, sellerId: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  if (!COUNTRY_RE.test(country ?? '')) return internalError();
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const page = paging(url);
  if ('error' in page) return page.error;
  const seller = await loadSellerInCountry(db, sellerId, country);
  if (!isLiveSeller(seller)) return sellerNotFound();
  const where =
    "f.target_type = 'seller' AND f.target_id = ? AND f.country_code = ? " +
    'AND u.country_code = ? ' + "AND u.status = 'active' AND u.deleted_at IS NULL " +
    'AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.country_code = ? AND ' +
    '  ((b.blocker_id = ? AND b.blocked_id = f.follower_id) ' +
    '   OR (b.blocker_id = f.follower_id AND b.blocked_id = ?)))';
  const binds = [sellerId, country, country, country, sellerId, sellerId];
  const totalRow = await db
    .prepare(`SELECT COUNT(*) AS n FROM follows f JOIN users u ON u.id = f.follower_id WHERE ${where}`)
    .bind(...binds)
    .first<{ n: number }>();
  const { results } = await db
    .prepare(
      'SELECT f.follower_id AS id, u.display_name, f.country_code, f.created_at AS followed_at ' +
      `FROM follows f JOIN users u ON u.id = f.follower_id WHERE ${where} ` +
      'ORDER BY f.created_at DESC, f.follower_id DESC LIMIT ? OFFSET ?',
    )
    .bind(...binds, page.limit, page.offset)
    .all<FollowerRow>();
  const items = filterCountryRows<FollowerRow>(safeRows(results), country)
    .filter((row) => cleanId(row.id) !== null)
    .map((row) => ({
      id: row.id, display_name: safeText(row.display_name), avatar_url: null,
      country_code: row.country_code, followed_at: safeCount(row.followed_at),
    }));
  return json(
    { items, seller_id: sellerId, country_code: country, country, limit: page.limit, offset: page.offset, total: safeCount(totalRow?.n) },
    200, publicCacheHeaders(country, explicit),
  );
}

// ---------------------------------------------------------------------------
// Category follow / unfollow (legacy)
// ---------------------------------------------------------------------------

async function resolveCategory(
  db: D1Database, name: string, country: string,
): Promise<{ id: string; slug: string; name_ar: string } | null> {
  const row = await db
    .prepare(
      'SELECT id, slug, name_ar FROM categories ' +
      'WHERE slug = ? AND country_code = ? AND is_active = 1',
    )
    .bind(name, country)
    .first<{ id: string; slug: string; name_ar: string }>();
  return row && cleanId(row.id) !== null && typeof row.slug === 'string'
    ? row : null;
}

async function followCategory(
  request: Request, env: Env, url: URL, rawName: string, follow: boolean,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/follow/category/${rawName}`);
  if (!isActor(actor)) return actor.error;
  if (!actorSane(actor)) return internalError();
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const country = actor.user.country_code;
  const name = parseCategoryName(rawName);
  if (name === null) return errorJson(400, 'category_invalid', 'category_invalid');
  const category = await resolveCategory(actor.db, name, country);
  if (!follow) {
    // Legacy unfollow is idempotent even for an unknown category.
    if (category) {
      await actor.db
        .prepare(
          "DELETE FROM follows WHERE follower_id = ? AND target_type = 'category' " +
          'AND target_id = ? AND country_code = ?',
        )
        .bind(actor.user.id, category.id, country)
        .run();
    }
    return jsonNoStore({ ok: true, following: false, category: name, country_code: country });
  }
  // Legacy 422 for a category that does not exist in the active country
  // (a foreign-only slug is indistinguishable from unknown here).
  if (!category) return errorJson(422, 'category_invalid', 'category_invalid');
  const inserted = await cappedFollowInsert(actor.db,
    "INSERT OR IGNORE INTO follows (follower_id, target_type, target_id, country_code, created_at) " +
    "SELECT ?, 'category', ?, ?, ? WHERE " +
    LIVE_FOLLOW_COUNT_SQL + ' < ?',
    [actor.user.id, category.id, country, Date.now(),
      ...liveFollowBinds(actor.user.id, country), FOLLOW_MAX_PER_USER],
    "INSERT OR IGNORE INTO follows (follower_id, target_type, target_id, country_code, created_at) " +
    "SELECT ?, 'category', ?, ?, ? WHERE " +
    '(SELECT COUNT(*) FROM follows WHERE follower_id = ? AND country_code = ?) < ?',
    [actor.user.id, category.id, country, Date.now(),
      actor.user.id, country, FOLLOW_MAX_PER_USER]);
  if (changesOf(inserted) === 0) {
    const raced = await actor.db
      .prepare(
        "SELECT 1 AS x FROM follows WHERE follower_id = ? AND target_type = 'category' " +
        'AND target_id = ? AND country_code = ?',
      )
      .bind(actor.user.id, category.id, country)
      .first<{ x: number }>();
    if (!raced) return errorJson(429, 'follow_limit', 'follow_limit');
  }
  return jsonNoStore({
    ok: true, following: true, category: category.slug,
    category_id: category.id, country_code: country,
  });
}

// ---------------------------------------------------------------------------
// Category follow status/count + location follow (S15)
// ---------------------------------------------------------------------------

async function categoryFollowStatus(
  request: Request, env: Env, url: URL, rawName: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    `/api/follow/category/${rawName}/status`);
  if (!isActor(actor)) return actor.error;
  if (!actorSane(actor)) return internalError();
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const country = actor.user.country_code;
  const name = parseCategoryName(rawName);
  if (name === null) return errorJson(400, 'category_invalid', 'category_invalid');
  const category = await resolveCategory(actor.db, name, country);
  if (!category) return errorJson(422, 'category_invalid', 'category_invalid');
  const mine: unknown = await actor.db.prepare(
    "SELECT 1 AS x FROM follows WHERE follower_id = ? " +
    "AND target_type = 'category' AND target_id = ? AND country_code = ?",
  ).bind(actor.user.id, category.id, country).first();
  const countRow: unknown = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM follows WHERE target_type = \'category\' ' +
    'AND target_id = ? AND country_code = ?',
  ).bind(category.id, country).first();
  return jsonNoStore({
    ok: true, following: isPlainObj(mine) && mine.x === 1,
    category: category.slug, category_id: category.id,
    followers: isPlainObj(countRow) && typeof countRow.n === 'number'
      ? countRow.n : 0,
    country_code: country,
  });
}

async function followLocation(
  request: Request, env: Env, url: URL,
  locationId: string, follow: boolean,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    `/api/follow/location/${locationId}`);
  if (!isActor(actor)) return actor.error;
  if (!actorSane(actor)) return internalError();
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const country = actor.user.country_code;
  if (!follow) {
    await actor.db.prepare(
      'DELETE FROM location_follows WHERE follower_id = ? ' +
      'AND location_id = ? AND country_code = ?',
    ).bind(actor.user.id, locationId, country).run().catch(() => null);
    return jsonNoStore({
      ok: true, following: false, location_id: locationId,
      country_code: country,
    });
  }
  const loc: unknown = await actor.db.prepare(
    'SELECT id, slug, name_ar, level FROM locations ' +
    'WHERE id = ? AND country_code = ? AND is_active = 1',
  ).bind(locationId, country).first();
  if (!isPlainObj(loc) || loc.id !== locationId) {
    return errorJson(422, 'location_invalid', 'location_invalid');
  }
  // Shared cap across seller/category/location follows.
  const inserted = await actor.db.prepare(
    'INSERT OR IGNORE INTO location_follows (follower_id, location_id, ' +
    'country_code, created_at) SELECT ?, ?, ?, ? WHERE ' +
    LIVE_FOLLOW_COUNT_SQL + ' < ?',
  ).bind(actor.user.id, locationId, country, Date.now(),
    ...liveFollowBinds(actor.user.id, country),
    FOLLOW_MAX_PER_USER).run();
  if (changesOf(inserted) === 0) {
    const raced: unknown = await actor.db.prepare(
      'SELECT 1 AS x FROM location_follows WHERE follower_id = ? ' +
      'AND location_id = ? AND country_code = ?',
    ).bind(actor.user.id, locationId, country).first();
    if (!isPlainObj(raced)) {
      return errorJson(429, 'follow_limit', 'follow_limit');
    }
  }
  const countRow: unknown = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM location_follows ' +
    'WHERE location_id = ? AND country_code = ?',
  ).bind(locationId, country).first();
  return jsonNoStore({
    ok: true, following: true, location_id: locationId,
    slug: safeText(loc.slug), name_ar: safeText(loc.name_ar),
    level: safeText(loc.level),
    followers: isPlainObj(countRow) && typeof countRow.n === 'number'
      ? countRow.n : 0,
    country_code: country,
  });
}

async function locationFollowStatus(
  request: Request, env: Env, url: URL, locationId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    `/api/follow/location/${locationId}/status`);
  if (!isActor(actor)) return actor.error;
  if (!actorSane(actor)) return internalError();
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const country = actor.user.country_code;
  const loc: unknown = await actor.db.prepare(
    'SELECT id FROM locations WHERE id = ? AND country_code = ? ' +
    'AND is_active = 1',
  ).bind(locationId, country).first();
  if (!isPlainObj(loc)) {
    return errorJson(422, 'location_invalid', 'location_invalid');
  }
  const mine: unknown = await actor.db.prepare(
    'SELECT 1 AS x FROM location_follows WHERE follower_id = ? ' +
    'AND location_id = ? AND country_code = ?',
  ).bind(actor.user.id, locationId, country).first().catch(() => null);
  const countRow: unknown = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM location_follows ' +
    'WHERE location_id = ? AND country_code = ?',
  ).bind(locationId, country).first().catch(() => null);
  return jsonNoStore({
    ok: true, following: isPlainObj(mine) && mine.x === 1,
    location_id: locationId,
    followers: isPlainObj(countRow) && typeof countRow.n === 'number'
      ? countRow.n : 0,
    country_code: country,
  });
}

// ---------------------------------------------------------------------------
// Recommended + stories feeds (legacy GETs)
// ---------------------------------------------------------------------------

interface FeedContext {
  country: string; explicit: boolean; db: D1Database;
  viewerId: string | null; limit: number;
}

async function feedContext(
  request: Request, env: Env, url: URL,
): Promise<FeedContext | { error: Response }> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved;
  if (!COUNTRY_RE.test(resolved.country ?? '')) return { error: internalError() };
  const limit = parseFeedLimit(url.searchParams.get('limit'));
  if (limit === null) return { error: errorJson(400, 'limit_invalid', 'limit_invalid') };
  const db = dbForCountry(env, resolved.country);
  if (!db) return { error: dbNotConfigured() };
  const viewer = await optionalActor(request, env);
  // Personalization (hidden/blocked) only for a same-country viewer;
  // a foreign viewer gets the plain public feed of the browse country.
  const viewerId = viewer && viewer.user?.country_code === resolved.country &&
      cleanId(viewer.user?.id) !== null
    ? viewer.user.id : null;
  return { country: resolved.country, explicit: resolved.explicit, db, viewerId, limit };
}

/** Category filter accepts a category id or slug, resolved inside the
 *  browse country only. Unknown/foreign resolves to null = no category
 *  slice (legacy match-values behaviour), never a widened query. */
async function resolveFeedCategory(
  db: D1Database, url: URL, country: string,
): Promise<string | null> {
  const raw = url.searchParams.get('category_id') ?? url.searchParams.get('category');
  if (raw === null || raw.trim() === '') return null;
  if (raw.length > 128 || /[\s\u0000-\u001f]/.test(raw)) return null;
  const row = await db
    .prepare(
      'SELECT id FROM categories WHERE country_code = ? AND is_active = 1 ' +
      'AND (id = ? OR slug = ?)',
    )
    .bind(country, raw, raw.trim().toLowerCase())
    .first<{ id: string }>();
  return cleanId(row?.id);
}

function viewerExclusions(ctx: FeedContext, binds: unknown[]): string {
  if (ctx.viewerId === null) return '';
  binds.push(ctx.viewerId, ctx.country, ctx.country, ctx.viewerId, ctx.viewerId);
  return (
    ' AND NOT EXISTS (SELECT 1 FROM hidden_listings h WHERE h.user_id = ? ' +
    'AND h.listing_id = l.id AND h.country_code = ?) ' +
    'AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.country_code = ? AND ' +
    '((b.blocker_id = ? AND b.blocked_id = l.seller_id) ' +
    'OR (b.blocker_id = l.seller_id AND b.blocked_id = ?)))'
  );
}

async function feedQuery(
  ctx: FeedContext, extraWhere: string, extraBinds: unknown[],
  orderBy: string, limit: number,
): Promise<ListingDbRow[]> {
  const binds: unknown[] = [ctx.country, Date.now(), ...extraBinds];
  const exclusions = viewerExclusions(ctx, binds);
  binds.push(limit);
  const { results } = await ctx.db
    .prepare(
      `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
      `WHERE ${PUBLIC_PREDICATE}${extraWhere}${exclusions} ORDER BY ${orderBy} LIMIT ?`,
    )
    .bind(...binds)
    .all<ListingDbRow>();
  return filterCountryRows<ListingDbRow>(safeRows(results), ctx.country);
}

function feedResponse(
  ctx: FeedContext, items: Record<string, unknown>[],
  extra: Record<string, unknown> = {},
): Response {
  const headers = ctx.viewerId !== null
    ? { 'cache-control': 'private, no-cache', 'x-country-code': ctx.country }
    : publicCacheHeaders(ctx.country, ctx.explicit);
  return json(
    { items, total: items.length, country_code: ctx.country,
      country: ctx.country, ...extra },
    200, headers,
  );
}

// --- Personalized recommended (free signals only) ---------------------
// The legacy feed knew only an explicit category or raw view counts.
// A signed-in viewer now gets a rail ranked from their OWN favorites,
// recently viewed, saved searches and category/seller/location follows
// (plus profile city), blended with recency/quality/trust and
// diversified per seller/category; each item carries explainable
// reason codes. No signal table is required: every read is fail-soft
// so a pre-migration database degrades to the legacy trending feed,
// and guests / explicit-category requests keep the legacy contract.

async function signalRows(
  ctx: FeedContext, sql: string, binds: unknown[],
): Promise<Record<string, unknown>[]> {
  try {
    const { results } = await ctx.db.prepare(sql).bind(...binds)
      .all<Record<string, unknown>>();
    return safeRows<Record<string, unknown>>(results)
      .filter((r) => isPlainObj(r)).slice(0, 200);
  } catch { return []; }
}

function attrsBrandModel(row: Record<string, unknown>): {
  brand: string; model: string;
} {
  let attrs: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(
      typeof row.attrs_json === 'string' ? row.attrs_json : '{}');
    if (isPlainObj(parsed)) attrs = parsed;
  } catch { attrs = {}; }
  const pick = (keys: string[]): string => {
    for (const key of keys) {
      const v = attrs[key];
      if (typeof v === 'string' && v.trim()) {
        return String(normalizeArabic(v.trim()) ?? '').toLowerCase();
      }
      if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    }
    return '';
  };
  return {
    brand: pick(['brand', 'make', 'manufacturer']),
    model: pick(['model']),
  };
}

// --- Onboarding interests (2026-12-31) --------------------------------
// Explicit category taste picked in the onboarding picker. Stored in
// user_interests (0077), deliberately NOT in follows: a category
// follow subscribes to new-listing alerts, an interest only feeds
// recommendation ranking. Guests keep interests on-device and pass
// ?interests=slug,slug to recommended; signed-in users persist them
// on the account via GET/PUT /api/users/me/interests.
export const INTERESTS_MAX = 12;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
function parseInterestSlugs(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > INTERESTS_MAX) return null;
  const out: string[] = [];
  for (const value of raw) {
    if (typeof value !== 'string' || !SLUG_RE.test(value)) return null;
    if (!out.includes(value)) out.push(value);
  }
  return out;
}
async function resolveInterestCategories(
  db: D1Database, country: string, slugs: string[],
): Promise<{ id: string; slug: string; name_ar: string;
  name_en: string }[] | null> {
  if (!slugs.length) return [];
  const ph = slugs.map(() => '?').join(', ');
  const res: unknown = await db.prepare(
    'SELECT id, slug, name_ar, name_en FROM categories ' +
    `WHERE country_code = ? AND is_active = 1 AND slug IN (${ph})`,
  ).bind(country, ...slugs).all();
  const rows = safeRows<Record<string, unknown>>(
    (res as { results?: unknown })?.results)
    .filter((row) => cleanId(row.id) !== null &&
      typeof row.slug === 'string' && slugs.includes(row.slug))
    .map((row) => ({
      id: row.id as string, slug: row.slug as string,
      name_ar: safeText(row.name_ar).slice(0, 120),
      name_en: safeText(row.name_en).slice(0, 120),
    }));
  // Every slug must resolve inside THIS country; a foreign/unknown
  // slug rejects the whole set instead of silently dropping it.
  return rows.length === slugs.length ? rows : null;
}
async function myInterests(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/users/me/interests');
  if (!isActor(actor)) return actor.error;
  if (!actorSane(actor)) return internalError();
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const country = actor.user.country_code;
  if (request.method.toUpperCase() === 'PUT') {
    const body = await readBody(request);
    const slugs = body ? parseInterestSlugs(body.category_slugs) : null;
    if (slugs === null) {
      return errorJson(400, 'interests_invalid', 'interests_invalid');
    }
    const categories = await resolveInterestCategories(
      actor.db, country, slugs);
    if (categories === null) {
      return errorJson(422, 'interests_invalid', 'interests_invalid');
    }
    const now = Date.now();
    const statements = [
      actor.db.prepare(
        'DELETE FROM user_interests WHERE user_id = ? AND country_code = ?',
      ).bind(actor.user.id, country),
      ...categories.map((category) => actor.db.prepare(
        'INSERT OR IGNORE INTO user_interests ' +
        '(user_id, country_code, category_id, created_at) VALUES (?, ?, ?, ?)',
      ).bind(actor.user.id, country, category.id, now)),
    ];
    if (typeof actor.db.batch === 'function') {
      await actor.db.batch(statements);
    } else {
      for (const statement of statements) await statement.run();
    }
    return jsonNoStore({
      ok: true, country_code: country,
      interests: categories, category_slugs: slugs,
    });
  }
  const res: unknown = await actor.db.prepare(
    'SELECT c.id AS id, c.slug AS slug, c.name_ar AS name_ar, ' +
    'c.name_en AS name_en FROM user_interests i ' +
    'JOIN categories c ON c.id = i.category_id ' +
    'AND c.country_code = i.country_code ' +
    'WHERE i.user_id = ? AND i.country_code = ? ' +
    'ORDER BY i.created_at ASC, c.slug ASC LIMIT ?',
  ).bind(actor.user.id, country, INTERESTS_MAX).all();
  const interests = safeRows<Record<string, unknown>>(
    (res as { results?: unknown })?.results)
    .filter((row) => cleanId(row.id) !== null &&
      typeof row.slug === 'string' && SLUG_RE.test(row.slug))
    .map((row) => ({
      id: row.id, slug: row.slug,
      name_ar: safeText(row.name_ar).slice(0, 120),
      name_en: safeText(row.name_en).slice(0, 120),
    }));
  return jsonNoStore({
    ok: true, country_code: country, interests,
    category_slugs: interests.map((row) => row.slug),
  });
}

async function personalizedRecommended(
  ctx: FeedContext, url: URL,
): Promise<Record<string, unknown>[] | null> {
  const now = Date.now();
  const viewerId = ctx.viewerId;
  // Explicit browse city (validated in-country) lets even a guest get
  // a nearby-first rail; an unknown/foreign city is ignored, never
  // widened into another market.
  let explicitCity: string | null = null;
  const rawCity = cleanId(url.searchParams.get('city_id'));
  if (rawCity !== null) {
    const rows = await signalRows(ctx,
      'SELECT id FROM locations WHERE id = ? AND country_code = ?',
      [rawCity, ctx.country]);
    if (rows[0]?.id === rawCity) explicitCity = rawCity;
  }
  // Guest onboarding interests ride as ?interests=slug,slug (stored
  // on-device only). Slugs resolve inside the browse country;
  // unknown/foreign slugs are ignored, never widened. Signed-in
  // users' account interests are read below instead.
  let guestInterestIds: string[] = [];
  const rawInterests = url.searchParams.get('interests');
  if (rawInterests !== null && rawInterests.length <= 800) {
    const slugs = parseInterestSlugs(
      rawInterests.split(',').map((slug) => slug.trim())
        .filter((slug) => slug !== ''));
    if (slugs !== null && slugs.length) {
      const ph = slugs.map(() => '?').join(', ');
      const rows = await signalRows(ctx,
        'SELECT id FROM categories WHERE country_code = ? ' +
        `AND is_active = 1 AND slug IN (${ph})`,
        [ctx.country, ...slugs]);
      guestInterestIds = rows
        .map((row) => cleanId(row.id))
        .filter((id): id is string => id !== null)
        .slice(0, INTERESTS_MAX);
    }
  }
  if (viewerId === null && explicitCity === null &&
      guestInterestIds.length === 0) return null;

  const listingSignal = (table: string, tsCol: string) => signalRows(ctx,
    `SELECT l.id AS listing_id, l.category_id, l.city_id, l.region_id, ` +
    `l.seller_id, l.attrs_json, s.${tsCol} AS ts FROM ${table} s ` +
    'JOIN listings l ON l.id = s.listing_id ' +
    'WHERE s.user_id = ? AND s.country_code = ? AND l.country_code = ? ' +
    `ORDER BY s.${tsCol} DESC LIMIT 50`,
    [viewerId, ctx.country, ctx.country]);
  const [favorites = [], recent = [], savedSearches = [], follows = [],
    locationFollows = [], profileRows = [], accountInterests = []] =
    viewerId === null
    ? [[], [], [], [], [], [], []] as Record<string, unknown>[][]
    : await Promise.all([
      listingSignal('favorites', 'created_at'),
      listingSignal('recent_views', 'viewed_at'),
      signalRows(ctx,
        'SELECT category_id, city_id, min_price_minor, max_price_minor, ' +
        'q_norm, updated_at AS ts FROM saved_searches ' +
        'WHERE user_id = ? AND country_code = ? ' +
        'ORDER BY updated_at DESC LIMIT 20',
        [viewerId, ctx.country]),
      signalRows(ctx,
        'SELECT target_type, target_id FROM follows ' +
        'WHERE follower_id = ? AND country_code = ? LIMIT 200',
        [viewerId, ctx.country]),
      signalRows(ctx,
        'SELECT location_id AS id FROM location_follows ' +
        'WHERE follower_id = ? AND country_code = ? LIMIT 50',
        [viewerId, ctx.country]),
      signalRows(ctx,
        'SELECT profile_json FROM users WHERE id = ? AND country_code = ?',
        [viewerId, ctx.country]),
      // Pre-0077 databases simply have no account interests yet.
      signalRows(ctx,
        'SELECT category_id AS id FROM user_interests ' +
        'WHERE user_id = ? AND country_code = ? LIMIT 12',
        [viewerId, ctx.country]),
    ]);
  let homeCityId = explicitCity;
  if (homeCityId === null && typeof profileRows[0]?.profile_json === 'string') {
    try {
      const profile: unknown = JSON.parse(profileRows[0].profile_json);
      if (isPlainObj(profile)) homeCityId = cleanId(profile.city_id);
    } catch { homeCityId = null; }
  }
  const stamp = (rows: Record<string, unknown>[]) => rows.map((row) => ({
    ...row, ...attrsBrandModel(row),
  }));
  const profile = buildAffinityProfile({
    favorites: stamp(favorites),
    recent: stamp(recent),
    savedSearches,
    categoryFollows: follows
      .filter((r) => r.target_type === 'category')
      .map((r) => r.target_id),
    sellerFollows: follows
      .filter((r) => r.target_type === 'seller')
      .map((r) => r.target_id),
    locationFollows: locationFollows.map((r) => r.id),
    interestCategories: [
      ...accountInterests.map((r) => r.id), ...guestInterestIds,
    ],
    homeCityId,
  }, now);
  if (profile.signalCount === 0 && explicitCity === null) return null;

  const topIds = (map: Map<string, number>, cap: number): string[] =>
    [...map.entries()].sort((a, b) => b[1] - a[1])
      .map(([id]) => id).filter((id) => cleanId(id) !== null).slice(0, cap);
  const inClause = (column: string, ids: string[]) =>
    ` AND ${column} IN (${ids.map(() => '?').join(',')})`;
  const ownExclusion = viewerId !== null ? ' AND l.seller_id <> ?' : '';
  const ownBinds = viewerId !== null ? [viewerId] : [];
  const pools: Array<Promise<ListingDbRow[]>> = [];
  const categories = topIds(profile.categories, 8);
  if (categories.length) {
    pools.push(feedQuery(ctx,
      inClause('l.category_id', categories) + ownExclusion,
      [...categories, ...ownBinds], 'l.sort_at DESC, l.id DESC', 120));
  }
  const sellers = [...profile.followedSellers]
    .filter((id) => cleanId(id) !== null).slice(0, 20);
  if (sellers.length) {
    pools.push(feedQuery(ctx,
      inClause('l.seller_id', sellers) + ownExclusion,
      [...sellers, ...ownBinds], 'l.sort_at DESC, l.id DESC', 40));
  }
  const cities = topIds(profile.cities, 5);
  if (cities.length) {
    pools.push(feedQuery(ctx,
      inClause('l.city_id', cities) + ownExclusion,
      [...cities, ...ownBinds], 'l.sort_at DESC, l.id DESC', 60));
  }
  pools.push(feedQuery(ctx,
    ' AND l.created_at >= ?' + ownExclusion,
    [now - RECOMMENDED_TRENDING_WINDOW_MS, ...ownBinds],
    'l.view_count DESC, l.created_at DESC, l.id DESC', 60));

  const byId = new Map<string, ListingDbRow>();
  for (const rows of await Promise.all(pools)) {
    for (const row of rows) {
      if (cleanId(row.id) !== null && !byId.has(row.id)) byId.set(row.id, row);
    }
  }
  const ranked = [...byId.values()]
    // Never recommend what the viewer already saved or just viewed.
    .filter((row) => !profile.seenListingIds.has(row.id))
    .map((row) => {
      const rec = row as unknown as Record<string, unknown>;
      const { score, reasons } = scoreRecommended({
        ...rec, ...attrsBrandModel(rec),
        title_norm: typeof rec.title === 'string'
          ? String(normalizeArabic(rec.title) ?? '').toLowerCase() : '',
      }, profile, now);
      return { row, score, reasons };
    })
    .sort((a, b) => b.score - a.score ||
      (b.row.sort_at ?? 0) - (a.row.sort_at ?? 0) ||
      String(b.row.id).localeCompare(String(a.row.id)));
  if (ranked.length === 0) return null;
  return diversify(ranked, ctx.limit).flatMap(({ row, reasons }) => {
    try {
      return [{
        ...publicListing(row),
        recommended_reason: reasons[0] ?? 'trending',
        recommended_reasons: reasons,
      }];
    } catch { return []; }
  });
}


async function recommendedListings(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const ctx = await feedContext(request, env, url);
  if ('error' in ctx) return ctx.error;
  // U-109: personalization is opt-out-able; personalize=0 yields a
  // plain trending feed (no category slice), same for everyone.
  const personalize = url.searchParams.get('personalize') !== '0';
  const rawCategory = personalize
    ? (url.searchParams.get('category_id') ?? url.searchParams.get('category')) : null;
  const hasCategory = rawCategory !== null && rawCategory.trim() !== '';
  const categoryId = hasCategory
    ? await resolveFeedCategory(ctx.db, url, ctx.country) : null;
  if (!hasCategory) {
    const personalized = await personalizedRecommended(ctx, url);
    if (personalized !== null) {
      return feedResponse(ctx, personalized, { personalized: true });
    }
  }
  const split = recommendedSplit(ctx.limit, hasCategory);
  const items: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  if (categoryId !== null && split.category > 0) {
    const rows = await feedQuery(
      ctx, ' AND l.category_id = ?', [categoryId],
      'l.created_at DESC, l.id DESC', split.category,
    );
    for (const row of rows) {
      if (cleanId(row.id) === null) continue;
      try {
        items.push({ ...publicListing(row), recommended_reason: 'category', recommended_reasons: ['category'] });
        seen.add(row.id);
      } catch { /* one malformed row never kills the feed */ }
    }
  }
  const trendLimit = Math.max(0, ctx.limit - items.length);
  if (trendLimit > 0) {
    const rows = await feedQuery(
      ctx, ' AND l.created_at >= ?', [Date.now() - RECOMMENDED_TRENDING_WINDOW_MS],
      'l.view_count DESC, l.created_at DESC, l.id DESC', trendLimit + seen.size,
    );
    for (const row of rows) {
      if (items.length >= ctx.limit) break;
      if (cleanId(row.id) === null || seen.has(row.id)) continue;
      try {
        items.push({ ...publicListing(row), recommended_reason: 'trending', recommended_reasons: ['trending'] });
        seen.add(row.id);
      } catch { /* one malformed row never kills the feed */ }
    }
  }
  return feedResponse(ctx, items.slice(0, ctx.limit), { personalized: false });
}

async function storyFeed(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const ctx = await feedContext(request, env, url);
  if ('error' in ctx) return ctx.error;
  const rawCategory = url.searchParams.get('category_id') ?? url.searchParams.get('category');
  const hasCategory = rawCategory !== null && rawCategory.trim() !== '';
  const categoryId = hasCategory
    ? await resolveFeedCategory(ctx.db, url, ctx.country) : null;
  if (hasCategory && categoryId === null) return feedResponse(ctx, []);
  const rows = await feedQuery(
    ctx,
    ` AND ${STORY_PREDICATE}` + (categoryId ? ' AND l.category_id = ?' : ''),
    categoryId ? [categoryId] : [],
    'l.created_at DESC, l.id DESC', ctx.limit,
  );
  const items = rows
    .filter((row) => cleanId(row.id) !== null)
    .filter((row) => {
      try {
        return isStoryAttrs(JSON.parse(row.attrs_json ?? '{}') as unknown);
      } catch {
        return false;
      }
    })
    .flatMap((row) => {
      try {
        return [{ ...publicListing(row), listing_format: 'story' }];
      } catch { return []; }
    });
  return feedResponse(ctx, items);
}

// ---------------------------------------------------------------------------
// Story create / delete / view (new; stories are listings, moderation
// and lifecycle stay the listings rules)
// ---------------------------------------------------------------------------

async function createStory(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'publish', '/api/listings/stories');
  if (!isActor(actor)) return actor.error;
  if (!actorSane(actor)) return internalError();
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const country = actor.user.country_code;
  const mismatch = clientCountryMismatch(body, country);
  if (mismatch) return mismatch;
  const { ok, errors, value } = validateListingInput(body);
  if (!ok) return errorJson(400, 'validation_failed', 'validation_failed', { errors });
  if (!value || cleanId(value.category_id) === null ||
      cleanId(value.city_id) === null ||
      typeof value.title !== 'string' || value.title === '') {
    return errorJson(400, 'validation_failed', 'validation_failed', { errors: ['value_invalid'] });
  }
  const countryRow = await actor.db
    .prepare('SELECT currency_code FROM countries WHERE code = ? AND is_active = 1')
    .bind(country)
    .first<{ currency_code: string }>();
  if (!countryRow || !/^[A-Z]{3}$/.test(countryRow.currency_code ?? '')) return dbNotConfigured();
  if (body.currency_code !== undefined && body.currency_code !== null &&
      body.currency_code !== '' &&
      (typeof body.currency_code !== 'string' ||
       body.currency_code.toUpperCase() !== countryRow.currency_code)) {
    return errorJson(400, 'currency_mismatch', 'currency_mismatch', {
      currency_code: countryRow.currency_code,
    });
  }
  const category = await actor.db
    .prepare('SELECT id FROM categories WHERE id = ? AND country_code = ? AND is_active = 1')
    .bind(value.category_id!, country)
    .first<{ id: string }>();
  if (!category) return errorJson(400, 'category_not_in_country', 'category_not_in_country', { country });
  // City = adm2 (real seed levels; 'city' is EG villages only).
  // Region derived from the city parent; optional district must
  // chain under the city -- same rules as listings-routes.
  const city = await actor.db
    .prepare(
      'SELECT c.id, c.parent_id, p.level AS parent_level FROM locations c ' +
      'LEFT JOIN locations p ON p.id = c.parent_id ' +
      'AND p.country_code = c.country_code ' +
      "WHERE c.id = ? AND c.country_code = ? AND c.is_active = 1 AND c.level = 'adm2'",
    )
    .bind(value.city_id!, country)
    .first<{ id: string; parent_id: string | null; parent_level: string | null }>();
  if (!city) return errorJson(400, 'city_not_in_country', 'city_not_in_country', { country });
  const regionId = city.parent_level === 'adm1' ? city.parent_id : null;
  if (value.district_id) {
    const district = await actor.db
      .prepare(
        'SELECT d.id FROM locations d ' +
        'LEFT JOIN locations dp ON dp.id = d.parent_id ' +
        'AND dp.country_code = d.country_code ' +
        'WHERE d.id = ? AND d.country_code = ? AND d.is_active = 1 ' +
        "AND d.level IN ('adm3', 'city') " +
        'AND (d.parent_id = ? OR dp.parent_id = ?)',
      )
      .bind(value.district_id, country, value.city_id!, value.city_id!)
      .first<{ id: string }>();
    if (!district) return errorJson(400, 'district_not_in_city', 'district_not_in_city', { country });
  }
  if (value.client_id) {
    const existing = await actor.db
      .prepare('SELECT id FROM listings WHERE seller_id = ? AND client_id = ? AND country_code = ? AND deleted_at IS NULL')
      .bind(actor.user.id, value.client_id, country)
      .first<{ id: string }>();
    if (existing) {
      const row = cleanId(existing.id) === null
        ? null : await loadListing(actor.db, existing.id, country);
      if (!row || row.id !== existing.id ||
          row.country_code !== country ||
          row.seller_id !== actor.user.id) return listingNotFound();
      return jsonNoStore({ ...publicListing(row), deduped: true });
    }
  }
  // Taxonomy single-source law: canonicalize/prune story attrs to
  // the same DB value_keys posting/search/filters use (pruneOnly:
  // a 24h story is not held to the full required spec set).
  const storyAttrValues = storyAttrs(value.attrs ?? {});
  const storyAttrsError = await validateCategoryAttrs(
    actor.db, country, value.category_id!, storyAttrValues,
    { pruneOnly: true });
  if (storyAttrsError) return storyAttrsError;
  const now = Date.now();
  const id = crypto.randomUUID();
  const slugTokens = tokenize(value.title!).slice(0, 8).join('-').slice(0, 60);
  const slug = (slugTokens ? slugTokens + '-' : '') + id.slice(0, 8);
  // S08-A: story text goes through the same deterministic
  // content scan as every listing publish path. Stories land
  // pending_review already (never auto-approved here); flags
  // are stored for the admin queue, a flagged draft stays
  // draft and publish re-scans through the listings gate.
  const content = await scanListingContent(actor.db, {
    country, title: value.title,
    description: value.description ?? '',
  });
  const status = value.draft ? 'draft' : 'pending_review';
  if (!value.draft) {
    const gateError = await regulatedGateError(
      env, actor.db, country, value.category_id!,
      isPlainObj(value.attrs) ? value.attrs : {});
    if (gateError) return gateError;
  }
  await actor.db
    .prepare(
      'INSERT INTO listings (id, country_code, seller_id, category_id, city_id, ' +
      'region_id, district_id, slug, ' +
      'title, description, title_norm, desc_norm, price_minor, currency_code, ' +
      'price_type, condition, status, attrs_json, lat, lng, contact_hidden, ' +
      'show_phone, sort_at, created_at, updated_at, client_id, expires_at) ' +
      // U-122: a story is ephemeral by definition -- 24h from creation,
      // never a permanent listing. Feed/view already filter expires_at.
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(
      id, country, actor.user.id, value.category_id, value.city_id,
      regionId, value.district_id ?? null, slug,
      value.title, value.description ?? '',
      normalizeArabic(value.title!), normalizeArabic(value.description ?? ''),
      value.price_minor ?? null, countryRow.currency_code,
      value.price_type ?? 'fixed', value.condition ?? null, status,
      JSON.stringify(storyAttrValues), value.lat ?? null,
      value.lng ?? null, value.contact_hidden ?? 0, value.show_phone ?? 1,
      now, now, now, value.client_id ?? null, now + 24 * 60 * 60 * 1000,
    )
    .run();
  await persistContentFlags(actor.db, {
    id, country, flags: content.flags, checked: content.checked,
  });
  const row = await actor.db
    .prepare(
      `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
      'WHERE l.id = ? AND l.country_code = ? AND l.deleted_at IS NULL',
    )
    .bind(id, country)
    .first<ListingDbRow>();
  if (!row || row.id !== id) return internalError();
  return jsonNoStore({ ...publicListing(row), listing_format: 'story' }, 201);
}

async function loadStory(
  db: D1Database, id: string, country: string,
): Promise<ListingDbRow | null> {
  const row = await db
    .prepare(
      `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
      `WHERE l.id = ? AND l.country_code = ? AND l.deleted_at IS NULL AND ${STORY_PREDICATE}`,
    )
    .bind(id, country)
    .first<ListingDbRow>();
  if (!row || row.id !== id || row.country_code !== country || cleanId(row.seller_id) === null) return null;
  try {
    return isStoryAttrs(JSON.parse(row.attrs_json ?? '{}') as unknown) ? row : null;
  } catch {
    return null;
  }
}

async function deleteStory(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'publish', `/api/listings/stories/${listingId}`);
  if (!isActor(actor)) return actor.error;
  if (!actorSane(actor)) return internalError();
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const row = await loadStory(actor.db, listingId, actor.user.country_code);
  // Non-owner, foreign, non-story and missing are one indistinguishable 404.
  if (!row || row.seller_id !== actor.user.id) return listingNotFound();
  const now = Date.now();
  await actor.db
    .prepare(
      "UPDATE listings SET status = 'deleted', deleted_at = ?, updated_at = ?, " +
      'version = version + 1 WHERE id = ? AND country_code = ? AND seller_id = ?',
    )
    .bind(now, now, listingId, actor.user.country_code, actor.user.id)
    .run();
  try {
    const { submitListingIndexNow } = await import('./phase7-seo.ts');
    await submitListingIndexNow(env, actor.db, actor.user.country_code,
      { slug: row.slug, id: listingId });
  } catch { /* never fails the delete itself */ }
  return jsonNoStore({ success: true, id: listingId, status: 'deleted' });
}

async function viewStory(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country } = resolved;
  if (!COUNTRY_RE.test(country ?? '')) return internalError();
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const row = await loadStory(db, listingId, country);
  const live = row !== null && row.status === 'active' &&
    (row.expires_at === null ||
     (typeof row.expires_at === 'number' && Number.isFinite(row.expires_at) &&
      row.expires_at > Date.now()));
  if (!row || !live) return listingNotFound();
  const viewer = await optionalActor(request, env);
  if (viewer && viewer.user.id === row.seller_id) {
    return jsonNoStore({ ok: true, tracked: false, view_count: safeCount(row.view_count) });
  }
  const ip = (request.headers.get('cf-connecting-ip') ?? 'unknown')
    .replace(INVISIBLE_RE, '').slice(0, 64) || 'unknown';
  const actorKey = viewer && viewer.user?.country_code === country &&
      cleanId(viewer.user?.id) !== null
    ? `user:${viewer.user.id}` : `ip:${ip}`;
  const actorHash = await sha256Hex(actorKey);
  const bucket = counterWindowBucket('view', Date.now());
  if (typeof bucket !== 'number' || !Number.isSafeInteger(bucket)) {
    return jsonNoStore({ ok: true, tracked: false, view_count: safeCount(row.view_count) });
  }
  const inserted = await db
    .prepare(
      'INSERT OR IGNORE INTO listing_counter_events ' +
      '(id, country_code, listing_id, kind, actor_hash, window_bucket, created_at) ' +
      "VALUES (?, ?, ?, 'view', ?, ?, ?)",
    )
    .bind(crypto.randomUUID(), country, listingId, actorHash, bucket, Date.now())
    .run();
  const tracked = changesOf(inserted) > 0;
  if (tracked) {
    await db
      .prepare('UPDATE listings SET view_count = view_count + 1 WHERE id = ? AND country_code = ?')
      .bind(listingId, country)
      .run();
  }
  const fresh = await db
    .prepare('SELECT view_count FROM listings WHERE id = ? AND country_code = ?')
    .bind(listingId, country)
    .first<{ view_count: number }>();
  return jsonNoStore({ ok: true, tracked, view_count: fresh ? safeCount(fresh.view_count) : safeCount(row.view_count) });
}

// ---------------------------------------------------------------------------
// Comment edit (new; author-only, re-moderated, country-scoped)
// ---------------------------------------------------------------------------

function publicComment(row: CommentRow) {
  return {
    id: row.id,
    listing_id: row.listing_id,
    country_code: row.country_code,
    parent_id: row.parent_id,
    body: safeText(row.body),
    status: safeText(row.status),
    moderation_state: safeText(row.moderation_state),
    author: { id: row.author_id, display_name: safeText(row.author_name) },
    is_seller: row.author_id === row.seller_id,
    edited_at: typeof row.edited_at === 'number' && Number.isFinite(row.edited_at)
      ? row.edited_at : null,
    created_at: safeCount(row.created_at),
    updated_at: safeCount(row.updated_at),
  };
}

async function editComment(
  request: Request, env: Env, url: URL, commentId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'comment', `/api/listing-comments/${commentId}`);
  if (!isActor(actor)) return actor.error;
  if (!actorSane(actor)) return internalError();
  const guard = personalCountryGuard(request, url, env, actor);
  if (guard) return guard;
  const country = actor.user.country_code;
  const row = await actor.db
    .prepare(
      'SELECT c.id, c.listing_id, c.country_code, c.author_id, u.display_name AS author_name, ' +
      'c.parent_id, c.body, c.status, c.moderation_state, l.seller_id, ' +
      'c.created_at, c.updated_at, c.edited_at ' +
      'FROM listing_comments c JOIN users u ON u.id = c.author_id ' +
      'JOIN listings l ON l.id = c.listing_id AND l.country_code = c.country_code ' +
      'WHERE c.id = ? AND c.country_code = ? AND c.deleted_at IS NULL',
    )
    .bind(commentId, country)
    .first<CommentRow>();
  // Author-only: seller/moderator/stranger/foreign/missing all 404.
  if (!row || row.country_code !== country || row.author_id !== actor.user.id) {
    return commentNotFound();
  }
  if (row.status === 'deleted' || row.moderation_state === 'rejected') {
    return errorJson(409, 'comment_not_editable', 'comment_not_editable', {
      status: row.status, moderation_state: row.moderation_state,
    });
  }
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, country);
  if (mismatch) return mismatch;
  const { ok, errors, value } = validateCommentEditInput(body);
  if (!ok || !value) return errorJson(400, 'validation_failed', 'validation_failed', { errors });
  // S08-A: edited comment text re-scans with the country's
  // banned words + seed/patterns, same producer as listings.
  const editedScan = await scanTextContent(
    actor.db, country, value.body);
  const moderationState = value.moderation_state === 'pending' ||
      editedScan.flags.length > 0
    ? 'pending' : 'approved';
  const now = Date.now();
  // Re-moderation on edit: contact-bypass text goes back to pending
  // (comment_count trigger follows); a moderator-hidden comment stays
  // hidden. The WHERE re-pins author+country against races.
  await actor.db
    .prepare(
      'UPDATE listing_comments SET body = ?, moderation_state = ?, ' +
      'edited_at = ?, updated_at = ? ' +
      'WHERE id = ? AND country_code = ? AND author_id = ? AND deleted_at IS NULL',
    )
    .bind(value.body, moderationState, now, now, commentId, country, actor.user.id)
    .run();
  const updated = await actor.db
    .prepare(
      'SELECT c.id, c.listing_id, c.country_code, c.author_id, u.display_name AS author_name, ' +
      'c.parent_id, c.body, c.status, c.moderation_state, l.seller_id, ' +
      'c.created_at, c.updated_at, c.edited_at ' +
      'FROM listing_comments c JOIN users u ON u.id = c.author_id ' +
      'JOIN listings l ON l.id = c.listing_id AND l.country_code = c.country_code ' +
      'WHERE c.id = ? AND c.country_code = ? AND c.deleted_at IS NULL',
    )
    .bind(commentId, country)
    .first<CommentRow>();
  if (!updated || updated.id !== commentId) return commentNotFound();
  return jsonNoStore(publicComment(updated));
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

/** Returns a Response for social routes, or null when not ours.
 *  Any helper/DB throw is contained as a 500 JSON (no internal leak),
 *  never an uncaught exception after a committed mutation. */
export async function handleSocialRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  try {
    return await dispatchSocialRoute(request, env, url);
  } catch {
    return internalError();
  }
}

async function dispatchSocialRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const rawMethod = request.method.toUpperCase();
  const method = rawMethod === 'HEAD' ? 'GET' : rawMethod;

  if (pathname === '/api/users/me/interests') {
    if (method !== 'GET' && method !== 'PUT') {
      return methodNotAllowed(['GET', 'PUT']);
    }
    return myInterests(request, env, url);
  }
  if (pathname === '/api/following') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return listFollowing(request, env, url);
  }
  const categoryStatus = pathname.match(/^\/api\/follow\/category\/([^/]+)\/status$/);
  if (categoryStatus) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const name = safeDecode(categoryStatus[1]!);
    if (name === null || cleanId(name) === null) return errorJson(400, 'category_invalid', 'category_invalid');
    return categoryFollowStatus(request, env, url, name);
  }
  const locationStatus = pathname.match(/^\/api\/follow\/location\/([^/]+)\/status$/);
  if (locationStatus) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = safeDecode(locationStatus[1]!);
    if (id === null || cleanId(id) === null) return errorJson(400, 'location_invalid', 'location_invalid');
    return locationFollowStatus(request, env, url, id);
  }
  const locationFollow = pathname.match(/^\/api\/follow\/location\/([^/]+)$/);
  if (locationFollow) {
    const id = safeDecode(locationFollow[1]!);
    if (id === null || cleanId(id) === null) return errorJson(400, 'location_invalid', 'location_invalid');
    if (method === 'POST') return followLocation(request, env, url, id, true);
    if (method === 'DELETE') return followLocation(request, env, url, id, false);
    return methodNotAllowed(['POST', 'DELETE']);
  }
  const categoryFollow = pathname.match(/^\/api\/follow\/category\/([^/]+)$/);
  if (categoryFollow) {
    const name = safeDecode(categoryFollow[1]!);
    if (name === null || cleanId(name) === null) return errorJson(400, 'category_invalid', 'category_invalid');
    if (method === 'POST') return followCategory(request, env, url, name, true);
    if (method === 'DELETE') return followCategory(request, env, url, name, false);
    return methodNotAllowed(['POST', 'DELETE']);
  }
  const sellerFollow = pathname.match(/^\/api\/sellers\/([^/]+)\/(follow|follow-status|followers)$/);
  if (sellerFollow) {
    const id = safeDecode(sellerFollow[1]!);
    if (id === null || cleanId(id) === null) return sellerNotFound();
    const name = sellerFollow[2]!;
    if (name === 'follow') {
      if (method === 'POST') return followSeller(request, env, url, id, null);
      if (method === 'DELETE') return followSeller(request, env, url, id, false);
      return methodNotAllowed(['POST', 'DELETE']);
    }
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return name === 'follow-status'
      ? followStatus(request, env, url, id)
      : listFollowers(request, env, url, id);
  }
  if (pathname === '/api/listings/recommended') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return recommendedListings(request, env, url);
  }
  if (pathname === '/api/listings/stories') {
    if (method === 'GET') return storyFeed(request, env, url);
    if (method === 'POST') return createStory(request, env);
    return methodNotAllowed(['GET', 'POST']);
  }
  const storyView = pathname.match(/^\/api\/listings\/stories\/([^/]+)\/view$/);
  if (storyView) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const id = safeDecode(storyView[1]!);
    return id === null || cleanId(id) === null ? listingNotFound() : viewStory(request, env, url, id);
  }
  const storyItem = pathname.match(/^\/api\/listings\/stories\/([^/]+)$/);
  if (storyItem) {
    if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
    const id = safeDecode(storyItem[1]!);
    return id === null || cleanId(id) === null ? listingNotFound() : deleteStory(request, env, url, id);
  }
  const commentItem = pathname.match(/^\/api\/listing-comments\/([^/]+)$/);
  if (commentItem && (method === 'PUT' || method === 'PATCH')) {
    const id = safeDecode(commentItem[1]!);
    return id === null || cleanId(id) === null ? commentNotFound() : editComment(request, env, url, id);
  }
  return null;
}
