// Phase 2 first slices: listings CRUD + Arabic FTS5 search + country-
// isolated browse/detail/suggest/similar + reveal-number + moderation.
//
// Isolation contract (plan, owner order 2026-12-21): country is the
// partition key. Every public query carries a structural
// `country_code = ?` predicate bound to the ONE resolved country; an
// explicit unsupported/conflicting country is 400, never substituted.
// Create stamps country/currency/seller from the account row + countries
// table, never from the client body. Guest browse/search/detail need no
// account; publish/edit/delete/renew/reveal/mine require a session.
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { authenticateRequest } from './auth-routes.ts';
import {
  authRequiredBody,
  clampLimit,
  dbForCountry,
  filterCountryRows,
  isSupportedCountry,
  normalizeArabic,
  parseCountryCode,
  resolveCountry,
  tokenize,
} from './logic.mjs';
import {
  REVEAL_LIMIT_PER_HOUR,
  decodeCursor,
  encodeCursor,
  filterSignature,
  isEditableStatus,
  moderatorTransition,
  nextExpiryMs,
  ownerTransition,
  contactPhoneFromAttrs,
  publicListing,
  statusAfterEdit,
  suggestFtsQuery,
  validateListingInput,
  type ListingDbRow,
} from './listings.mjs';
import { expandedFtsQuery, loadSynonymMap } from './search-expand.mjs';
import { mediaPublicUrl } from './media.mjs';
import { firstResponseMinutes, responseTimeSummary } from './groupc.mjs';
import {
  RESPONDER_POOL_LIMIT, rankFastestResponse,
} from './responder-rank.mjs';

export interface UserRow {
  id: string;
  country_code: string;
  display_name: string;
  phone_e164: string | null;
  role: string;
  status: string;
  deleted_at: number | null;
}
interface ListingJoinRow extends ListingDbRow {
  seller_name?: string;
  seller_status?: string;
  seller_deleted_at?: number | null;
  seller_country?: string;
  rank?: number;
  is_boosted?: number;
  sort_key?: number;
}
export interface Actor {
  user: UserRow;
  db: D1Database;
}

export const LISTING_COLUMNS =
  'l.id, l.country_code, l.seller_id, l.category_id, l.city_id, ' +
  'l.region_id, l.district_id, l.slug, ' +
  'l.title, l.description, l.price_minor, l.currency_code, l.price_type, ' +
  'l.condition, l.status, l.attrs_json, l.lat, l.lng, l.view_count, ' +
  'l.favorite_count, l.comment_count, l.click_count, l.contact_hidden, l.show_phone, ' +
  'l.sort_at, l.published_at, l.renewed_at, l.expires_at, l.created_at, ' +
  'l.updated_at, l.deleted_at, l.version, ' +
  '(u.phone_e164 IS NOT NULL) AS seller_has_phone, u.status AS seller_status, u.deleted_at AS seller_deleted_at';
const RANK_EXPR = 'bm25(listings_fts, 0, 0, 10.0, 1.0)';
const PUBLIC_PREDICATE =
  "l.country_code = ? AND l.status = 'active' AND l.deleted_at IS NULL " +
  "AND (l.expires_at IS NULL OR l.expires_at > ?) " +
  "AND u.status = 'active' AND u.deleted_at IS NULL";

function present(v: string | undefined): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

// Malformed-input guards (2026-12-22 audit): path/query ids, actor and
// helper results, DB row shapes and counts are never trusted verbatim.
// Caps preserve valid traffic (ids are uuid/slug sized in production).
const INVISIBLE_RE =
  /[\u0000-\u0020\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const cleanId = (raw: unknown, max = 128): string | null =>
  typeof raw === 'string' && raw.length >= 1 && raw.length <= max &&
  !INVISIBLE_RE.test(raw) && !raw.includes('/') && !raw.includes('\\')
    ? raw : null;
const COUNTRY_RE = /^[A-Z]{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const internalError = (): Response =>
  errorJson(500, 'internal_error', 'internal_error');
const isPlainObj = (raw: unknown): raw is Record<string, unknown> =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw);
const finiteNum = (raw: unknown): number | null =>
  typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
const safeCount = (raw: unknown): number => {
  const n = typeof raw === 'bigint' ? Number(raw)
    : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0
    ? Math.trunc(n) : 0;
};
const changesOf = (run: unknown): number =>
  safeCount((run as { meta?: { changes?: unknown } } | null)?.meta?.changes);
const safeLimit = (raw: unknown, fallback: number, max: number): number => {
  const n = finiteNum(raw);
  return n === null || n <= 0 ? fallback : Math.min(Math.trunc(n), max);
};
const safeRows = <T,>(raw: unknown): T[] => (Array.isArray(raw) ? raw as T[] : []);
const flag01 = (raw: unknown): boolean =>
  raw === 0 || raw === 1 || raw === true || raw === false ||
  raw === null || raw === undefined;
const optFinite = (raw: unknown): boolean =>
  raw === null || raw === undefined || finiteNum(raw) !== null;
/** A listing row is trusted only with sane identity/types: malformed
 *  counts/timestamps/flags (string expiry, BigInt counts, string
 *  contact_hidden) must never reach publicListing or comparisons. */
function listingRowSane(row: unknown): row is ListingJoinRow {
  if (!isPlainObj(row)) return false;
  const r = row as Record<string, unknown>;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.seller_id) !== null &&
    cleanId(r.category_id) !== null && cleanId(r.city_id) !== null &&
    (r.slug === null || r.slug === undefined || cleanId(r.slug) !== null) &&
    typeof r.title === 'string' && r.title.length <= 500 &&
    typeof r.description === 'string' && r.description.length <= 10000 &&
    (r.price_minor === null || (finiteNum(r.price_minor) !== null &&
      (r.price_minor as number) >= 0)) &&
    typeof r.currency_code === 'string' && CURRENCY_RE.test(r.currency_code) &&
    typeof r.price_type === 'string' && r.price_type.length <= 32 &&
    (r.condition === null || r.condition === undefined ||
      (typeof r.condition === 'string' && r.condition.length <= 32)) &&
    typeof r.status === 'string' && r.status.length <= 32 &&
    (r.attrs_json === null || r.attrs_json === undefined ||
      (typeof r.attrs_json === 'string' && r.attrs_json.length <= 65536)) &&
    (r.lat === null || r.lat === undefined ||
      (finiteNum(r.lat) !== null && Math.abs(r.lat as number) <= 90)) &&
    (r.lng === null || r.lng === undefined ||
      (finiteNum(r.lng) !== null && Math.abs(r.lng as number) <= 180)) &&
    [r.view_count, r.favorite_count, r.comment_count, r.click_count]
      .every((v) => v === null || v === undefined || safeCount(v) === v) &&
    flag01(r.contact_hidden) && flag01(r.show_phone) &&
    flag01(r.seller_has_phone) && flag01(r.is_boosted) &&
    [r.sort_at, r.published_at, r.renewed_at, r.expires_at, r.created_at,
      r.updated_at, r.deleted_at, r.sort_key, r.seller_deleted_at]
      .every(optFinite) &&
    (r.version === undefined ||
      (finiteNum(r.version) !== null && Number.isInteger(r.version) &&
        (r.version as number) >= 0)) &&
    (r.seller_status === undefined ||
      (typeof r.seller_status === 'string' && r.seller_status.length <= 32));
}
/** Per-row public projection: one malformed row never kills the page. */
function publicRows(rows: unknown, country: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const row of safeRows<ListingJoinRow>(rows)) {
    if (!listingRowSane(row) || row.country_code !== country) continue;
    try {
      out.push(publicListing(row) as unknown as Record<string, unknown>);
    } catch { /* skip malformed row */ }
  }
  return out;
}
const safeEncodeCursor = (payload: Parameters<typeof encodeCursor>[0]): string | null => {
  try {
    const encoded: unknown = encodeCursor(payload);
    return typeof encoded === 'string' && encoded.length <= 1024 ? encoded : null;
  } catch { return null; }
};
interface SafeCursor { key: number; id: string; sort?: number; boost?: number }
const safeCursor = (raw: unknown): SafeCursor | null => {
  if (!isPlainObj(raw)) return null;
  const key = finiteNum(raw.key);
  if (key === null || cleanId(raw.id) === null) return null;
  if (raw.sort !== undefined && finiteNum(raw.sort) === null) return null;
  if (raw.boost !== undefined && raw.boost !== 0 && raw.boost !== 1) return null;
  return raw as unknown as SafeCursor;
};

export async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const declared = Number(request.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > 65536) return null;
    // Read-then-cap: content-length alone is bypassed by chunked bodies.
    const text = await request.text();
    if (text.length > 65536) return null;
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

type CountryResult =
  | { country: string; explicit: boolean }
  | { error: Response };

/** Resolve the one country for a public request. All country-ish params
 *  (country/country_code/cc, repeated included) must agree; disagreement
 *  or an unsupported explicit value is a 400, never a silent substitution. */
export function resolveRequestCountry(request: Request, url: URL, env: Env): CountryResult {
  const explicitValues: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    for (const value of url.searchParams.getAll(name)) {
      if (value.trim() !== '') explicitValues.push(value);
    }
  }
  const distinct = [...new Set(explicitValues.map((v) => v.trim().toUpperCase()))];
  if (distinct.length > 1) {
    return {
      error: errorJson(400, 'country_conflict', 'country_conflict', {
        // Never echo unbounded client values back.
        countries: distinct.filter((v) => v.length <= 16).slice(0, 8),
      }),
    };
  }
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  let resolved: { country: string | null; source: string };
  try {
    resolved = resolveCountry({
      explicit: distinct[0],
      detected: typeof cf?.country === 'string' && cf.country.length <= 16
        ? cf.country : undefined,
      fallback: typeof env?.DEFAULT_COUNTRY === 'string' &&
        env.DEFAULT_COUNTRY.length <= 16 ? env.DEFAULT_COUNTRY : 'EG',
    });
  } catch {
    return { error: internalError() };
  }
  if (!resolved || typeof resolved !== 'object') return { error: internalError() };
  if (resolved.country === null) {
    return {
      error: errorJson(400, 'country_unsupported', 'country_unsupported', {
        country: distinct[0] !== undefined && distinct[0].length <= 16
          ? distinct[0] : null,
      }),
    };
  }
  if (typeof resolved.country !== 'string' || !COUNTRY_RE.test(resolved.country)) {
    return { error: internalError() };
  }
  return { country: resolved.country, explicit: resolved.source === 'explicit' };
}

/** Public caching only when the country is explicit in the URL (part of the
 *  cache key). IP/default-resolved responses are private: a shared cache
 *  must never serve one country's page to another country. */
export function publicCacheHeaders(country: string, explicit: boolean): Record<string, string> {
  if (typeof country !== 'string' || !COUNTRY_RE.test(country)) {
    return { 'cache-control': 'private, max-age=60' };
  }
  return explicit
    ? {
        'cache-control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600',
        'x-country-code': country,
      }
    : { 'cache-control': 'private, max-age=60', 'x-country-code': country };
}

export function dbNotConfigured(): Response {
  return errorJson(503, 'db_not_configured', 'db_not_configured');
}
export function listingNotFound(): Response {
  // Foreign-country, hidden, pending, expired and missing are
  // indistinguishable from outside (legacy blocked==missing parity).
  return errorJson(404, 'listing_not_found', 'listing_not_found');
}

/** Authenticated actor or an error Response. Country/role come from the
 *  account row, not the (possibly stale) JWT claims. */
export async function requireActor(
  request: Request,
  env: Env,
  action: string,
  pathname: string,
): Promise<Actor | { error: Response }> {
  const safeAction = typeof action === 'string' && action.length <= 64
    ? action : 'personal';
  const safePath = typeof pathname === 'string' && pathname.length <= 512
    ? pathname : '/api/listings';
  let auth: Awaited<ReturnType<typeof authenticateRequest>>;
  try {
    auth = await authenticateRequest(request, env);
  } catch {
    return { error: internalError() };
  }
  if (!auth || typeof auth !== 'object' ||
      auth.state === 'none' || auth.state === 'invalid') {
    return { error: jsonNoStore(authRequiredBody(safeAction, safePath), 401) };
  }
  if (auth.state === 'unverifiable') {
    return { error: errorJson(503, 'provider_not_configured', 'provider_not_configured') };
  }
  const claims = (auth as { claims?: { sub?: unknown; country?: unknown } }).claims;
  if (auth.state !== 'valid' || !claims || cleanId(claims.sub) === null) {
    return { error: jsonNoStore(authRequiredBody(safeAction, safePath), 401) };
  }
  const claimsCountry = parseCountryCode(claims.country);
  let db: D1Database | undefined;
  try {
    db = claimsCountry !== null && isSupportedCountry(claimsCountry)
      ? dbForCountry(env, claimsCountry)
      : env?.DB;
  } catch {
    return { error: internalError() };
  }
  if (!db) return { error: dbNotConfigured() };
  if (typeof db.prepare !== 'function') return { error: internalError() };
  let user: UserRow | null;
  try {
    user = await db
      .prepare(
        'SELECT id, country_code, display_name, phone_e164, role, status, deleted_at ' +
          'FROM users WHERE id = ?',
      )
      .bind(claims.sub)
      .first<UserRow>();
  } catch {
    return { error: internalError() };
  }
  if (!user || typeof user !== 'object' || user.deleted_at !== null) {
    // deleted_at must be exactly null; a malformed value fails closed.
    if (user && typeof user === 'object' && user.deleted_at !== null &&
        finiteNum(user.deleted_at) === null) return { error: internalError() };
    return { error: jsonNoStore(authRequiredBody(safeAction, safePath), 401) };
  }
  // The account row must be the claimed identity with sane field types;
  // a wrong-id or malformed row is never trusted as the actor.
  if (user.id !== claims.sub || cleanId(user.id) === null ||
      typeof user.display_name !== 'string' || user.display_name.length > 500 ||
      typeof user.role !== 'string' || user.role.length > 32 ||
      !(user.phone_e164 === null ||
        (typeof user.phone_e164 === 'string' && user.phone_e164.length <= 32))) {
    return { error: internalError() };
  }
  if (user.status !== 'active') {
    return { error: errorJson(403, 'account_not_active', 'account_not_active') };
  }
  if (!isSupportedCountry(user.country_code)) {
    return { error: errorJson(403, 'account_country_unsupported', 'account_country_unsupported') };
  }
  // Re-route to the account's real home country binding when it differs
  // from the claims country (split-DB future: identity row is the source).
  let homeDb: D1Database;
  try {
    homeDb = dbForCountry(env, user.country_code) ?? db;
  } catch {
    return { error: internalError() };
  }
  if (typeof homeDb?.prepare !== 'function') return { error: internalError() };
  return { user, db: homeDb };
}

export function isActor(v: Actor | { error: Response }): v is Actor {
  return v !== null && typeof v === 'object' && !('error' in v);
}

/** Optional actor for owner/moderator preview on the guest detail route.
 *  An invalid/absent token simply means guest; it never blocks public data. */
export async function optionalActor(request: Request, env: Env): Promise<Actor | null> {
  if (!request.headers.get('authorization')) return null;
  const actor = await requireActor(request, env, 'personal', '/api/listings');
  return isActor(actor) ? actor : null;
}

function parsePriceBound(raw: string | null): number | null | 'invalid' {
  if (raw === null || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 1e12 ? n : 'invalid';
}

// Legacy GET /api/listings sort + paging parity, integrated with the
// cursor design instead of replacing it:
// - sort: newest (default) / oldest / price_asc / price_desc / popular /
//   nearest / farthest / fastest_response; unknown values fall back to
//   newest (legacy
//   if/elif-else behaviour). With q and no explicit sort, relevance
//   (bm25 rank) stays the primary key as before.
// - is_boosted (boosted_until > now) is ALWAYS the first ordering key,
//   DESC, in both paging modes and relevance mode.
// - page/skip present => offset mode (legacy parity): page is 1-indexed,
//   skip = (page - 1) * limit and overrides an explicit skip; skip alone
//   is clamped >= 0; limit clamps to 20 in this mode only.
// - otherwise cursor (keyset) mode as before, limit default 24 / max 60.
//   The cursor signature binds the effective sort (+ lat/lng for
//   nearest/farthest), and the keyset tuple is
//   (is_boosted, primary key, sort_at, id) so changing sort mid-paging
//   is a 400 invalid_cursor, never a silently mixed page.
// - nearest/farthest need a valid lat/lng (lat|latitude, lng|longitude)
//   or the answer is 422 lat_lng_required, before any DB work. Distance
//   ordering uses squared degree distance (deterministic ordering key,
//   not a displayed distance); listings without coordinates sort last
//   in both directions. Null prices also sort last in both price sorts.
const BROWSE_SORTS = [
  'newest', 'oldest', 'price_asc', 'price_desc', 'popular', 'nearest', 'farthest',
  'fastest_response',
] as const;

// Batched seller first-reply medians for sort=fastest_response
// (workers/D1 parity with backend _seller_response_medians): same
// country scope, same inactive/deleted/foreign + blocked counterpart
// exclusion as GET /api/sellers/{id}/response-time, same >=3-sample
// gate (responseTimeSummary). Bounded scans: sellers beyond the caps
// are simply unmeasured and rank after measured sellers.
async function sellerResponseMedians(
  db: D1Database, country: string, sellerIds: string[],
): Promise<Map<string, { median_minutes: number; samples: number }>> {
  const ids = [...new Set(sellerIds.filter((id) => cleanId(id) !== null))]
    .slice(0, 100);
  const out = new Map<string, { median_minutes: number; samples: number }>();
  if (!ids.length) return out;
  const ph = ids.map(() => '?').join(', ');
  const participants = safeRows<{ conversation_id: string; user_id: string }>(
    (await db.prepare(
      'SELECT cp.conversation_id, cp.user_id ' +
      'FROM conversation_participants cp ' +
      'JOIN conversations c ON c.id = cp.conversation_id ' +
      'WHERE c.country_code = ? AND cp.conversation_id IN (' +
      'SELECT conversation_id FROM conversation_participants ' +
      `WHERE user_id IN (${ph})) LIMIT 5000`,
    ).bind(country, ...ids).all()).results)
    .filter((r) => cleanId(r.conversation_id) !== null &&
      cleanId(r.user_id) !== null);
  const byConvo = new Map<string, string[]>();
  for (const row of participants) {
    if (!byConvo.has(row.conversation_id)) byConvo.set(row.conversation_id, []);
    byConvo.get(row.conversation_id)!.push(row.user_id);
  }
  const sellerSet = new Set(ids);
  const counterpartIds = [...new Set(participants
    .map((r) => r.user_id).filter((id) => !sellerSet.has(id)))].slice(0, 500);
  const excluded = new Set<string>();
  let blockedPairs = new Set<string>();
  if (counterpartIds.length) {
    const cph = counterpartIds.map(() => '?').join(', ');
    const bad = safeRows<{ id: string }>((await db.prepare(
      'SELECT id FROM users WHERE id IN (' + cph + ') AND ' +
      "(status <> 'active' OR deleted_at IS NOT NULL OR country_code <> ?)",
    ).bind(...counterpartIds, country).all()).results);
    for (const row of bad) if (cleanId(row.id) !== null) excluded.add(row.id);
    const blocks = safeRows<{ blocker_id: string; blocked_id: string }>(
      (await db.prepare(
        'SELECT blocker_id, blocked_id FROM blocks WHERE country_code = ? ' +
        `AND (blocker_id IN (${ph}) OR blocked_id IN (${ph})) LIMIT 1000`,
      ).bind(country, ...ids, ...ids).all()).results);
    // A blocked pair poisons only that pair's conversation, handled
    // per seller below via blockedPairs.
    blockedPairs = new Set(blocks
      .filter((b) => cleanId(b.blocker_id) !== null &&
        cleanId(b.blocked_id) !== null)
      .map((b) => `${b.blocker_id}|${b.blocked_id}`));
  }
  const keptIds = [...byConvo.keys()].slice(0, 1000);
  if (!keptIds.length) return out;
  const kph = keptIds.map(() => '?').join(', ');
  const messages = safeRows<{
    conversation_id: string; sender_id: string; created_at: number;
  }>((await db.prepare(
    'SELECT conversation_id, sender_id, created_at FROM messages ' +
    `WHERE country_code = ? AND conversation_id IN (${kph}) ` +
    'AND deleted_for_all_at IS NULL ORDER BY created_at ASC, id ASC ' +
    'LIMIT 20000',
  ).bind(country, ...keptIds).all()).results)
    .filter((m) => cleanId(m.conversation_id) !== null &&
      cleanId(m.sender_id) !== null &&
      typeof m.created_at === 'number' && Number.isFinite(m.created_at));
  for (const sid of ids) {
    const mine = new Map<string, string[]>();
    for (const [convoId, parties] of byConvo) {
      if (!parties.includes(sid)) continue;
      const others = parties.filter((id) => id !== sid);
      if (others.some((id) => excluded.has(id))) continue;
      if (others.some((id) =>
        blockedPairs.has(`${sid}|${id}`) ||
        blockedPairs.has(`${id}|${sid}`))) continue;
      mine.set(convoId, parties);
    }
    if (!mine.size) continue;
    const summary = responseTimeSummary(
      firstResponseMinutes(messages, sid, mine));
    if (summary) out.set(sid, summary);
  }
  return out;
}
type BrowseSort = (typeof BROWSE_SORTS)[number];

function parseNonNegativeInt(raw: string | null): number | null {
  if (raw === null || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

async function browseListings(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const headers = publicCacheHeaders(country, explicit);

  const sortRaw = url.searchParams.get('sort');
  const explicitSort: BrowseSort | null =
    sortRaw !== null && (BROWSE_SORTS as readonly string[]).includes(sortRaw)
      ? (sortRaw as BrowseSort)
      : null;
  // Offset (legacy parity) mode iff page or skip is present.
  const pageParam = url.searchParams.get('page');
  const skipParam = url.searchParams.get('skip');
  const offsetMode = pageParam !== null || skipParam !== null;
  const limit = offsetMode
    ? safeLimit(clampLimit(url.searchParams.get('limit'), 20, 20), 20, 20)
    : safeLimit(clampLimit(url.searchParams.get('limit')), 24, 60);
  let page: number | null = null;
  let skip = 0;
  if (offsetMode) {
    if (pageParam !== null) {
      page = Math.max(1, parseNonNegativeInt(pageParam) ?? 1);
      skip = Math.min(10000, (page - 1) * limit); // page overrides skip (legacy)
    } else {
      // Deep OFFSET is a full-scan DoS; cap it (cursor mode is the
      // scale path, legacy offset is parity only).
      skip = Math.min(10000, Math.max(0, parseNonNegativeInt(skipParam) ?? 0));
      page = Math.floor(skip / limit) + 1;
    }
  }
  let lat: number | null = null;
  let lng: number | null = null;
  if (explicitSort === 'nearest' || explicitSort === 'farthest') {
    const latRaw = url.searchParams.get('lat') ?? url.searchParams.get('latitude');
    const lngRaw = url.searchParams.get('lng') ?? url.searchParams.get('longitude');
    lat = latRaw === null || latRaw.trim() === '' ? NaN : Number(latRaw);
    lng = lngRaw === null || lngRaw.trim() === '' ? NaN : Number(lngRaw);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 ||
        !Number.isFinite(lng) || lng < -180 || lng > 180) {
      return errorJson(422, 'lat_lng_required', 'lat_lng_required', {
        sort: explicitSort,
      });
    }
  }
  const pagingFields = offsetMode ? { page, skip } : {};

  const db = dbForCountry(env, country);
  if (db && typeof db.prepare !== 'function') return internalError();
  if (!db) {
    // Binding not wired yet (OWNER_STEP): honest empty stub, clearly marked.
    return json(
      {
        items: [], country, country_code: country, limit, total: null, next_cursor: null,
        // Legacy FastAPI paging keys (cursorPaging reads fuzzy /
        // total_approx; page is always present there).
        page: offsetMode ? page : 1, total_approx: true, fuzzy: false,
        sort: explicitSort ?? 'newest', ...pagingFields, source: 'stub_no_db',
      },
      200, headers,
    );
  }
  const categoryRaw = url.searchParams.get('category_id');
  const cityRaw = url.searchParams.get('city_id');
  const districtRaw = url.searchParams.get('district_id');
  const regionRaw = url.searchParams.get('region_id');
  const categoryId = categoryRaw ? cleanId(categoryRaw) : null;
  const cityId = cityRaw ? cleanId(cityRaw) : null;
  const districtId = districtRaw ? cleanId(districtRaw) : null;
  const regionId = regionRaw ? cleanId(regionRaw) : null;
  if ((categoryRaw && categoryId === null) || (cityRaw && cityId === null) ||
      (districtRaw && districtId === null) || (regionRaw && regionId === null)) {
    return errorJson(400, 'filter_invalid', 'filter_invalid');
  }
  const minPrice = parsePriceBound(url.searchParams.get('min_price'));
  const maxPrice = parsePriceBound(url.searchParams.get('max_price'));
  if (minPrice === 'invalid' || maxPrice === 'invalid' ||
      (minPrice !== null && maxPrice !== null && minPrice > maxPrice)) {
    return errorJson(400, 'price_range_invalid', 'price_range_invalid');
  }
  const q = url.searchParams.get('q') ?? '';
  if (q.length > 200) return errorJson(400, 'q_too_long', 'q_too_long');
  const ftsRaw: unknown = q.trim() === '' ? null
    : expandedFtsQuery(q, { country, synonyms: await loadSynonymMap(db, country) });
  if (ftsRaw !== null && (typeof ftsRaw !== 'string' || ftsRaw.length > 8192)) {
    return internalError();
  }
  const fts = ftsRaw as string | null;
  const sort: BrowseSort | 'relevance' =
    explicitSort ?? (fts === null ? 'newest' : 'relevance');
  if (q.trim() !== '' && fts === null) {
    return json(
      {
        items: [], country, country_code: country, limit, total: null, next_cursor: null,
        page: offsetMode ? page : 1, total_approx: true, fuzzy: false,
        sort, ...pagingFields, source: 'd1',
      },
      200, headers,
    );
  }
  const kind = fts === null ? 'browse' : 'search';
  // Slice A: a signed-in user's hidden listings leave their browse/search
  // (same-country only); the response becomes private, never shared-cache.
  const viewer = await optionalActor(request, env);
  const hideForViewer =
    viewer !== null && viewer.user.country_code === country &&
    cleanId(viewer.user.id) !== null ? viewer.user.id : null;
  const sigRaw: unknown = filterSignature([
    categoryId, cityId, districtId, regionId, minPrice, maxPrice, normalizeArabic(q), hideForViewer,
    sort, lat, lng,
  ]);
  if (typeof sigRaw !== 'string' || sigRaw.length > 128) return internalError();
  const sig = sigRaw;
  const cursorRaw = offsetMode ? null : url.searchParams.get('cursor');
  const cursor = cursorRaw === null || cursorRaw.length > 512
    ? null : safeCursor(decodeCursor(cursorRaw, { kind, country, sig }));
  if (cursorRaw !== null && cursor === null) {
    return errorJson(400, 'invalid_cursor', 'invalid_cursor');
  }
  // fastest_response ranks a bounded pool in memory (medians are
  // computed on demand, backend parity), so it pages by page/skip
  // only. A cursor is refused explicitly, never silently mixed.
  if (sort === 'fastest_response' && cursorRaw !== null) {
    return errorJson(400, 'invalid_cursor', 'invalid_cursor');
  }
  const now = Date.now();

  // Ordering tuple: (is_boosted DESC, primary, sort_at DESC, id).
  // Primary expression + direction per sort; every expression is a
  // repeatable SQL fragment with its own binds so the keyset predicate
  // below can reuse it verbatim.
  // boost_rank (migration 0031) materialises the boosted bit so the
  // ordering tuple is index-served; a CASE over boosted_until vs now()
  // forced a temp B-tree sort of the whole country slice per page.
  // Triggers derive it from boosted_until on write and the minute cron
  // sweep clears elapsed boosts (<=1 sweep interval of rank overrun).
  const boostedExpr = 'l.boost_rank';
  let primaryExpr: string;
  let primaryDir: 'ASC' | 'DESC';
  const primaryBinds: unknown[] = [];
  switch (sort) {
    case 'oldest':
      primaryExpr = 'l.sort_at'; primaryDir = 'ASC'; break;
    case 'price_asc':
      primaryExpr = 'COALESCE(l.price_minor, 9007199254740991)';
      primaryDir = 'ASC'; break;
    case 'price_desc':
      primaryExpr = 'COALESCE(l.price_minor, -1)';
      primaryDir = 'DESC'; break;
    case 'popular':
      primaryExpr = '(l.view_count + l.favorite_count + l.click_count)';
      primaryDir = 'DESC'; break;
    case 'nearest':
    case 'farthest': {
      const dist2 =
        '((l.lat - ?) * (l.lat - ?) + (l.lng - ?) * (l.lng - ?))';
      primaryExpr = sort === 'nearest'
        ? `COALESCE(${dist2}, 1e18)`
        : `COALESCE(${dist2}, -1)`;
      primaryDir = sort === 'nearest' ? 'ASC' : 'DESC';
      primaryBinds.push(lat, lat, lng, lng);
      break;
    }
    case 'relevance':
      primaryExpr = RANK_EXPR; primaryDir = 'ASC'; break;
    case 'fastest_response':
      // Pool order only: relevance top-pool with q, newest pool
      // without; rankFastestResponse applies the speed ordering.
      primaryExpr = fts === null ? 'l.sort_at' : RANK_EXPR;
      primaryDir = fts === null ? 'DESC' : 'ASC'; break;
    default: // newest
      primaryExpr = 'l.sort_at'; primaryDir = 'DESC'; break;
  }
  const idDir = sort === 'oldest' ? 'ASC' : 'DESC';
  const hasSortAtTiebreak = sort !== 'newest' && sort !== 'oldest';

  const binds: unknown[] = [...primaryBinds];
  let sql: string;
  const selectCols =
    `${LISTING_COLUMNS}, ${boostedExpr} AS is_boosted, ${primaryExpr} AS sort_key`;
  if (fts === null) {
    sql =
      `SELECT ${selectCols} FROM listings l JOIN users u ON u.id = l.seller_id ` +
      `WHERE ${PUBLIC_PREDICATE}`;
    binds.push(country, now);
  } else {
    sql =
      `SELECT ${selectCols} ` +
      'FROM listings_fts JOIN listings l ON l.id = listings_fts.listing_id ' +
      'JOIN users u ON u.id = l.seller_id ' +
      `WHERE ${PUBLIC_PREDICATE} AND listings_fts.country_code = ? AND listings_fts MATCH ?`;
    binds.push(country, now, country, fts);
  }
  if (hideForViewer !== null) {
    sql +=
      ' AND NOT EXISTS (SELECT 1 FROM hidden_listings h ' +
      'WHERE h.user_id = ? AND h.listing_id = l.id AND h.country_code = ?)';
    binds.push(hideForViewer, country);
  }
  if (categoryId) { sql += ' AND l.category_id = ?'; binds.push(categoryId); }
  // city_id is the adm2 city on every listing (district listings carry
  // the same city_id), so a city filter matches the city and all its
  // districts. district_id/region_id narrow inside the country
  // predicate above (country-first, never a cross-country filter).
  if (cityId) { sql += ' AND l.city_id = ?'; binds.push(cityId); }
  if (districtId) { sql += ' AND l.district_id = ?'; binds.push(districtId); }
  if (regionId) { sql += ' AND l.region_id = ?'; binds.push(regionId); }
  if (minPrice !== null) { sql += ' AND l.price_minor >= ?'; binds.push(minPrice); }
  if (maxPrice !== null) { sql += ' AND l.price_minor <= ?'; binds.push(maxPrice); }
  if (cursor !== null) {
    // Keyset predicate over the full ordering tuple. Each fragment is
    // emitted with fresh binds in textual order.
    const tuple: { expr: string; dir: 'ASC' | 'DESC'; value: unknown; exprBinds: unknown[] }[] = [
      { expr: boostedExpr, dir: 'DESC', value: cursor.boost ?? 0, exprBinds: [] },
      { expr: primaryExpr, dir: primaryDir, value: cursor.key, exprBinds: primaryBinds },
      ...(hasSortAtTiebreak
        ? [{ expr: 'l.sort_at', dir: 'DESC' as const, value: cursor.sort ?? 0, exprBinds: [] as unknown[] }]
        : []),
      { expr: 'l.id', dir: idDir, value: cursor.id, exprBinds: [] },
    ];
    const terms: string[] = [];
    for (let i = 0; i < tuple.length; i++) {
      const parts: string[] = [];
      for (let j = 0; j < i; j++) {
        parts.push(`${tuple[j]!.expr} = ?`);
        binds.push(...tuple[j]!.exprBinds, tuple[j]!.value);
      }
      const op = tuple[i]!.dir === 'DESC' ? '<' : '>';
      parts.push(`${tuple[i]!.expr} ${op} ?`);
      binds.push(...tuple[i]!.exprBinds, tuple[i]!.value);
      terms.push(`(${parts.join(' AND ')})`);
    }
    sql += ` AND (${terms.join(' OR ')})`;
  }
  sql +=
    ` ORDER BY is_boosted DESC, sort_key ${primaryDir}` +
    (hasSortAtTiebreak ? ', l.sort_at DESC' : '') +
    `, l.id ${idDir} LIMIT ?`;
  const fastest = sort === 'fastest_response';
  binds.push(fastest ? RESPONDER_POOL_LIMIT : limit + 1);
  if (offsetMode && !fastest) {
    sql += ' OFFSET ?';
    binds.push(skip);
  }
  const { results } = await db.prepare(sql).bind(...binds).all<ListingJoinRow>();
  // Defense in depth: drop any foreign/malformed row a query/cache bug
  // produced; one bad row never kills the page.
  const scoped = safeRows<ListingJoinRow>(
    filterCountryRows<ListingJoinRow>(safeRows(results), country))
    .filter((row) => listingRowSane(row) && row.country_code === country);
  let pageRows = scoped.slice(0, limit);
  let poolTotal: number | null = null;
  if (fastest) {
    const medians = await sellerResponseMedians(
      db, country, scoped.map((row) => row.seller_id));
    const ranked = rankFastestResponse(scoped, medians);
    poolTotal = ranked.length;
    pageRows = ranked.slice(skip, skip + limit);
  }
  const last = pageRows[pageRows.length - 1];
  const nextCursor =
    !fastest && !offsetMode && scoped.length > limit && last
      ? safeEncodeCursor({
          kind,
          country,
          sig,
          key: finiteNum(last.sort_key) ?? 0,
          id: last.id,
          boost: (last.is_boosted as unknown) === 1 || (last.is_boosted as unknown) === true ? 1 : 0,
          ...(hasSortAtTiebreak ? { sort: finiteNum(last.sort_at) ?? 0 } : {}),
        })
      : null;
  return json(
    {
      items: pageRows.flatMap((row) => {
        try {
          return [{
            ...publicListing(row),
            is_boosted: (row.is_boosted as unknown) === 1 || (row.is_boosted as unknown) === true,
          }];
        } catch { return []; }
      }),
      country,
      country_code: country,
      limit,
      // Pool size for fastest_response (backend parity); count
      // skipped under cursor/offset paging otherwise (scale).
      total: poolTotal,
      // total is exact only when poolTotal is counted; null total =
      // approximate/unknown, and FTS expansion here is never the
      // legacy fuzzy fallback, so fuzzy stays honestly false.
      total_approx: poolTotal === null,
      fuzzy: false,
      page: offsetMode ? page : 1,
      next_cursor: nextCursor,
      sort,
      ...pagingFields,
      source: 'd1',
    },
    200,
    hideForViewer !== null
      ? { 'cache-control': 'private, no-store', 'x-country-code': country }
      : headers,
  );
}
async function listingDetail(
  request: Request,
  env: Env,
  url: URL,
  idOrSlug: string,
  bySlugOnly: boolean,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const now = Date.now();
  const row = await db
    .prepare(
      `SELECT ${LISTING_COLUMNS}, u.display_name AS seller_name, ` +
        'u.country_code AS seller_country, c.slug AS category_slug, ' +
        'city.name_ar AS city_name, city.name_en AS city_name_en, ' +
        'city.level AS city_level, reg.name_ar AS region_name, ' +
        'reg.name_en AS region_name_en, reg.level AS region_level, ' +
        'dist.name_ar AS district_name, dist.name_en AS district_name_en, ' +
        'dist.level AS district_level FROM listings l ' +
        'JOIN users u ON u.id = l.seller_id ' +
        // Country-fenced taxonomy joins: a foreign category/location row
        // can never label this listing (legacy category/city keys).
        'LEFT JOIN categories c ON c.id = l.category_id ' +
        'AND c.country_code = l.country_code ' +
        'LEFT JOIN locations city ON city.id = l.city_id ' +
        'AND city.country_code = l.country_code ' +
        'LEFT JOIN locations reg ON reg.id = l.region_id ' +
        'AND reg.country_code = l.country_code ' +
        'LEFT JOIN locations dist ON dist.id = l.district_id ' +
        'AND dist.country_code = l.country_code ' +
        'WHERE l.country_code = ? AND l.deleted_at IS NULL AND ' +
        (bySlugOnly ? 'l.slug = ?' : '(l.id = ? OR l.slug = ?)'),
    )
    .bind(...(bySlugOnly ? [country, idOrSlug] : [country, idOrSlug, idOrSlug]))
    .first<ListingJoinRow>();
  if (!listingRowSane(row) || row.country_code !== country ||
      (bySlugOnly ? row.slug !== idOrSlug
        : row.id !== idOrSlug && row.slug !== idOrSlug)) {
    return listingNotFound();
  }
  const publiclyVisible =
    row.status === 'active' && (row.expires_at === null || row.expires_at > now) &&
    row.seller_status === 'active' && (row.seller_deleted_at ?? null) === null;
  let preview = false;
  if (!publiclyVisible) {
    const actor = await optionalActor(request, env);
    const canPreview =
      actor !== null &&
      (actor.user.id === row.seller_id ||
        actor.user.role === 'moderator' ||
        actor.user.role === 'admin');
    if (!canPreview) return listingNotFound();
    preview = true;
  }
  // Legacy images/videos/image_count: ready media of THIS listing in
  // THIS country only; url null (unconfigured R2 base) drops the entry,
  // never a fabricated URL. Bounded like the client gallery cap.
  let images: string[] = [];
  let videos: string[] = [];
  try {
    const media = await db.prepare(
      'SELECT kind, r2_key FROM media_assets WHERE listing_id = ? ' +
      "AND country_code = ? AND status = 'ready' AND deleted_at IS NULL " +
      "AND kind IN ('image', 'video') ORDER BY sort_order ASC, created_at ASC LIMIT 40",
    ).bind(row.id, country).all<{ kind: string; r2_key: string }>();
    for (const m of safeRows<{ kind: string; r2_key: string }>(media?.results)) {
      if (!isPlainObj(m)) continue;
      const url = mediaPublicUrl(env as unknown as Record<string, unknown>,
        typeof m.r2_key === 'string' ? m.r2_key : '', country);
      if (typeof url !== 'string' || !url) continue;
      if (m.kind === 'image' && images.length < 20) images.push(url);
      if (m.kind === 'video' && videos.length < 20) videos.push(url);
    }
  } catch { images = []; videos = []; }
  return json(
    {
      ...publicListing(row),
      images,
      videos,
      image_count: images.length,
      seller: {
        id: row.seller_id,
        display_name: typeof row.seller_name === 'string'
          ? row.seller_name.slice(0, 500) : '',
        country_code: typeof row.seller_country === 'string' &&
          COUNTRY_RE.test(row.seller_country)
          ? row.seller_country : row.country_code,
      },
    },
    200,
    // Owner/moderator preview of a non-public listing must NEVER enter
    // a shared cache (cache poisoning would publish pending/hidden ads).
    preview
      ? { 'cache-control': 'private, no-store', 'x-country-code': country }
      : publicCacheHeaders(country, explicit),
  );
}

interface TaxonomyCheck {
  error: Response | null;
  regionId: string | null;
  districtId: string | null;
}

/** Category + city (+ optional district) must be active rows of THIS
 *  country at the real seed levels: city = adm2 (the old
 *  level IN ('city','district') check rejected every real city --
 *  'city' in the seed is EG villages only), district = adm3 or an EG
 *  village (level 'city') whose ancestor chain sits under the city.
 *  region_id is derived server-side from the city parent (adm1),
 *  never read from the client. */
async function validateCategoryCity(
  db: D1Database,
  country: string,
  categoryId: string,
  cityId: string,
  districtId: string | null = null,
): Promise<TaxonomyCheck> {
  const fail = (code: string): TaxonomyCheck => ({
    error: errorJson(400, code, code, { country }),
    regionId: null,
    districtId: null,
  });
  const category = await db
    .prepare(
      'SELECT id FROM categories WHERE id = ? AND country_code = ? AND is_active = 1',
    )
    .bind(categoryId, country)
    .first<{ id: string }>();
  if (!category || category.id !== categoryId) return fail('category_not_in_country');
  const city = await db
    .prepare(
      'SELECT c.id, c.parent_id, p.level AS parent_level FROM locations c ' +
        'LEFT JOIN locations p ON p.id = c.parent_id ' +
        'AND p.country_code = c.country_code ' +
        "WHERE c.id = ? AND c.country_code = ? AND c.is_active = 1 AND c.level = 'adm2'",
    )
    .bind(cityId, country)
    .first<{ id: string; parent_id: string | null; parent_level: string | null }>();
  if (!city || city.id !== cityId) return fail('city_not_in_country');
  const regionId = city.parent_level === 'adm1' ? city.parent_id : null;
  if (districtId !== null) {
    const district = await db
      .prepare(
        'SELECT d.id FROM locations d ' +
          'LEFT JOIN locations p ON p.id = d.parent_id ' +
          'AND p.country_code = d.country_code ' +
          'WHERE d.id = ? AND d.country_code = ? AND d.is_active = 1 ' +
          "AND d.level IN ('adm3', 'city') " +
          'AND (d.parent_id = ? OR p.parent_id = ?)',
      )
      .bind(districtId, country, cityId, cityId)
      .first<{ id: string }>();
    if (!district || district.id !== districtId) return fail('district_not_in_city');
  }
  return { error: null, regionId, districtId };
}

export function clientCountryMismatch(
  body: Record<string, unknown>,
  stampedCountry: string,
): Response | null {
  if (!isPlainObj(body)) {
    return errorJson(400, 'country_unsupported', 'country_unsupported', {
      country: null,
    });
  }
  if (typeof stampedCountry !== 'string' || !COUNTRY_RE.test(stampedCountry)) {
    return internalError();
  }
  for (const name of ['country', 'country_code', 'cc']) {
    const raw = body[name];
    if (raw === undefined || raw === null || raw === '') continue;
    const code = parseCountryCode(raw);
    if (code === null || !isSupportedCountry(code)) {
      return errorJson(400, 'country_unsupported', 'country_unsupported', {
        // Never echo unbounded/non-string client values back.
        country: typeof raw === 'string' && raw.length <= 16 ? raw : null,
      });
    }
    if (code !== stampedCountry) {
      // Legacy parity: acting in another country needs an explicit switch
      // of the account's active country first (409), never a silent stamp.
      return errorJson(409, 'country_switch_required', 'country_switch_required', {
        home_country: stampedCountry,
        requested_country: code,
      });
    }
  }
  return null;
}

/** The validator's ok value is re-checked field by field: a malformed
 *  helper result must never insert undefined/unbounded binds. */
function listingValueSane(value: unknown, partial: boolean): boolean {
  if (!isPlainObj(value)) return false;
  const v = value as Record<string, unknown>;
  const reqId = (raw: unknown): boolean =>
    partial && raw === undefined ? true : cleanId(raw) !== null;
  const optStr = (raw: unknown, max: number): boolean =>
    raw === undefined || raw === null ||
    (typeof raw === 'string' && raw.length <= max);
  return reqId(v.category_id) && reqId(v.city_id) &&
    (partial && v.title === undefined ? true
      : typeof v.title === 'string' && v.title.length >= 1 && v.title.length <= 500) &&
    optStr(v.description, 10000) &&
    (v.price_minor === undefined || v.price_minor === null ||
      (finiteNum(v.price_minor) !== null && Number.isInteger(v.price_minor) &&
        (v.price_minor as number) >= 0 && (v.price_minor as number) <= 1e12)) &&
    optStr(v.price_type, 32) && optStr(v.condition, 32) &&
    (v.attrs === undefined || isPlainObj(v.attrs)) &&
    (v.lat === undefined || v.lat === null ||
      (finiteNum(v.lat) !== null && Math.abs(v.lat as number) <= 90)) &&
    (v.lng === undefined || v.lng === null ||
      (finiteNum(v.lng) !== null && Math.abs(v.lng as number) <= 180)) &&
    (v.contact_hidden === undefined || v.contact_hidden === 0 || v.contact_hidden === 1) &&
    (v.show_phone === undefined || v.show_phone === 0 || v.show_phone === 1) &&
    (v.draft === undefined || typeof v.draft === 'boolean') &&
    (v.client_id === undefined || v.client_id === null || cleanId(v.client_id) !== null);
}
const validationFailed = (errors: unknown): Response =>
  errorJson(400, 'validation_failed', 'validation_failed', {
    errors: Array.isArray(errors)
      ? errors.filter((e) => typeof e === 'string' && e.length <= 64).slice(0, 20)
      : ['validation_failed'],
  });
const currencyTypeBad = (body: Record<string, unknown>): boolean =>
  body.currency_code !== undefined && body.currency_code !== null &&
  body.currency_code !== '' && typeof body.currency_code !== 'string';

async function createListing(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'publish', '/api/listings');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const country = actor.user.country_code;
  const mismatch = clientCountryMismatch(body, country);
  if (mismatch) return mismatch;
  if (currencyTypeBad(body)) {
    return errorJson(400, 'currency_mismatch', 'currency_mismatch');
  }
  const validated = validateListingInput(body);
  if (!validated || typeof validated !== 'object' || !validated.ok) {
    return validationFailed(validated?.errors);
  }
  const { value } = validated;
  if (!listingValueSane(value, false)) return validationFailed(['validation_failed']);
  const countryRow = await actor.db
    .prepare('SELECT currency_code FROM countries WHERE code = ? AND is_active = 1')
    .bind(country)
    .first<{ currency_code: string }>();
  if (!countryRow || typeof countryRow.currency_code !== 'string' ||
      !CURRENCY_RE.test(countryRow.currency_code)) return dbNotConfigured();
  if (typeof body.currency_code === 'string' && body.currency_code !== '' &&
      body.currency_code.toUpperCase() !== countryRow.currency_code) {
    return errorJson(400, 'currency_mismatch', 'currency_mismatch', {
      currency_code: countryRow.currency_code,
    });
  }
  const taxonomy = await validateCategoryCity(
    actor.db, country, value.category_id!, value.city_id!,
    value.district_id ?? null,
  );
  if (taxonomy.error) return taxonomy.error;
  if (value.client_id) {
    const existing = await actor.db
      .prepare('SELECT id FROM listings WHERE seller_id = ? AND client_id = ? AND deleted_at IS NULL')
      .bind(actor.user.id, value.client_id)
      .first<{ id: string }>();
    if (existing) {
      if (cleanId(existing.id) === null) return internalError();
      const row = await loadListing(actor.db, existing.id);
      if (!row) return listingNotFound();
      return jsonNoStore({ ...publicListing(row), deduped: true });
    }
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  const tokenized: unknown = tokenize(value.title!);
  const slugTokens = (Array.isArray(tokenized)
    ? tokenized.filter((t): t is string => typeof t === 'string') : [])
    .slice(0, 8).join('-').slice(0, 60);
  const slug = (slugTokens ? slugTokens + '-' : '') + id.slice(0, 8);
  const status = value.draft ? 'draft' : 'pending_review';
  await actor.db
    .prepare(
      'INSERT INTO listings (id, country_code, seller_id, category_id, city_id, ' +
        'region_id, district_id, slug, ' +
        'title, description, title_norm, desc_norm, price_minor, currency_code, ' +
        'price_type, condition, status, attrs_json, lat, lng, contact_hidden, ' +
        'show_phone, sort_at, created_at, updated_at, client_id) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(
      id, country, actor.user.id, value.category_id, value.city_id,
      taxonomy.regionId, taxonomy.districtId, slug,
      value.title, value.description ?? '',
      normalizeArabic(value.title!), normalizeArabic(value.description ?? ''),
      value.price_minor ?? null, countryRow.currency_code,
      value.price_type ?? 'fixed', value.condition ?? null, status,
      JSON.stringify(value.attrs ?? {}), value.lat ?? null, value.lng ?? null,
      value.contact_hidden ?? 0, value.show_phone ?? 1, now, now, now,
      value.client_id ?? null,
    )
    .run()
    .catch(async (err: unknown) => {
      // Concurrent retry lost the unique race: replay the winner.
      if (!value.client_id || !/unique|constraint/i.test(String((err as Error)?.message ?? err))) throw err;
      const winner = await actor.db
        .prepare('SELECT id FROM listings WHERE seller_id = ? AND client_id = ?')
        .bind(actor.user.id, value.client_id)
        .first<{ id: string }>();
      if (!winner || cleanId(winner.id) === null) throw err;
      return { meta: { changes: 0 }, dedupedId: winner.id };
    });
  const dedupedRow = value.client_id
    ? await actor.db
        .prepare('SELECT id FROM listings WHERE seller_id = ? AND client_id = ?')
        .bind(actor.user.id, value.client_id)
        .first<{ id: string }>()
    : null;
  if (dedupedRow && dedupedRow.id !== id) {
    if (cleanId(dedupedRow.id) === null) return internalError();
    const row = await loadListing(actor.db, dedupedRow.id);
    if (!row) return listingNotFound();
    return jsonNoStore({ ...publicListing(row), deduped: true });
  }
  const row = await loadListing(actor.db, id);
  if (!row) return internalError();
  return jsonNoStore(publicListing(row), 201);
}

export async function loadListing(db: D1Database, id: string): Promise<ListingJoinRow | null> {
  if (cleanId(id) === null || typeof db?.prepare !== 'function') return null;
  const row = await db
    .prepare(
      `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
        'WHERE l.id = ? AND l.deleted_at IS NULL',
    )
    .bind(id)
    .first<ListingJoinRow>();
  return listingRowSane(row) && row.id === id ? row : null;
}

async function loadOwnedListing(
  actor: Actor,
  id: string,
): Promise<ListingJoinRow | { error: Response }> {
  const row = await loadListing(actor.db, id);
  // Non-owner and missing are indistinguishable (no existence oracle).
  if (!row || row.seller_id !== actor.user.id) return { error: listingNotFound() };
  return row;
}

async function editListing(
  request: Request,
  env: Env,
  id: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'publish', `/api/listings/${id}`);
  if (!isActor(actor)) return actor.error;
  const existing = await loadOwnedListing(actor, id);
  if ('error' in existing) return existing.error;
  if (!isEditableStatus(existing.status)) {
    return errorJson(409, 'listing_not_editable', 'listing_not_editable', {
      status: existing.status,
    });
  }
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mismatch = clientCountryMismatch(body, existing.country_code);
  if (mismatch) return mismatch;
  if (currencyTypeBad(body)) {
    return errorJson(400, 'currency_mismatch', 'currency_mismatch', {
      currency_code: existing.currency_code,
    });
  }
  if (typeof body.currency_code === 'string' && body.currency_code !== '' &&
      body.currency_code.toUpperCase() !== existing.currency_code) {
    return errorJson(400, 'currency_mismatch', 'currency_mismatch', {
      currency_code: existing.currency_code,
    });
  }
  if (body.version !== undefined && body.version !== existing.version) {
    return errorJson(409, 'version_conflict', 'version_conflict', {
      version: existing.version,
    });
  }
  const validated = validateListingInput(body, { partial: true });
  if (!validated || typeof validated !== 'object' || !validated.ok) {
    return validationFailed(validated?.errors);
  }
  const { value } = validated;
  if (!listingValueSane(value, true)) return validationFailed(['validation_failed']);
  const categoryId = value.category_id ?? existing.category_id;
  const cityId = value.city_id ?? existing.city_id;
  // Moving city without naming a district clears the old district (it
  // cannot belong to the new city); naming one validates its chain.
  const districtId = value.district_id !== undefined
    ? value.district_id
    : cityId !== existing.city_id
      ? null
      : (existing.district_id ?? null);
  let regionId = existing.region_id ?? null;
  if (value.category_id !== undefined || value.city_id !== undefined ||
      value.district_id !== undefined) {
    const taxonomy = await validateCategoryCity(
      actor.db, existing.country_code, categoryId, cityId, districtId,
    );
    if (taxonomy.error) return taxonomy.error;
    regionId = taxonomy.regionId;
  }
  const priceType = value.price_type ?? existing.price_type;
  let priceMinor = value.price_minor !== undefined ? value.price_minor : existing.price_minor;
  if (priceType === 'free') priceMinor = 0;
  if ((priceType === 'fixed' || priceType === 'negotiable') && priceMinor === null) {
    return errorJson(400, 'validation_failed', 'validation_failed', {
      errors: ['price_required'],
    });
  }
  const title = value.title ?? existing.title;
  const description = value.description ?? existing.description;
  const changed: string[] = [];
  if (title !== existing.title) changed.push('title');
  if (description !== existing.description) changed.push('description');
  if (categoryId !== existing.category_id) changed.push('category_id');
  if (cityId !== existing.city_id) changed.push('city_id');
  if (districtId !== (existing.district_id ?? null)) changed.push('district_id');
  const statusRaw: unknown =
    existing.status === 'draft'
      ? value.draft === false
        ? 'pending_review'
        : 'draft'
      : statusAfterEdit(existing.status, changed);
  if (typeof statusRaw !== 'string' || statusRaw.length > 32) return internalError();
  const status = statusRaw;
  const now = Date.now();
  const result = await actor.db
    .prepare(
      'UPDATE listings SET title = ?, description = ?, title_norm = ?, desc_norm = ?, ' +
        'category_id = ?, city_id = ?, region_id = ?, district_id = ?, ' +
        'price_minor = ?, price_type = ?, condition = ?, ' +
        'attrs_json = ?, lat = ?, lng = ?, contact_hidden = ?, show_phone = ?, ' +
        'status = ?, version = version + 1, updated_at = ? ' +
        'WHERE id = ? AND seller_id = ? AND version = ? AND deleted_at IS NULL',
    )
    .bind(
      title, description, normalizeArabic(title), normalizeArabic(description),
      categoryId, cityId, regionId, districtId, priceMinor, priceType,
      value.condition !== undefined ? value.condition : existing.condition,
      value.attrs !== undefined ? JSON.stringify(value.attrs) : existing.attrs_json,
      value.lat !== undefined ? value.lat : existing.lat,
      value.lng !== undefined ? value.lng : existing.lng,
      value.contact_hidden ?? existing.contact_hidden,
      value.show_phone ?? existing.show_phone,
      status, now, id, actor.user.id, existing.version,
    )
    .run();
  if (changesOf(result) === 0) {
    return errorJson(409, 'version_conflict', 'version_conflict');
  }
  const row = await loadListing(actor.db, id);
  if (!row) return internalError();
  if (status === 'active') {
    await indexNowHook(env, actor.db, existing.country_code, row);
  }
  return jsonNoStore(publicListing(row));
}

async function deleteListing(request: Request, env: Env, id: string): Promise<Response> {
  const actor = await requireActor(request, env, 'publish', `/api/listings/${id}`);
  if (!isActor(actor)) return actor.error;
  const existing = await loadOwnedListing(actor, id);
  if ('error' in existing) return existing.error;
  const now = Date.now();
  const deleted = await actor.db
    .prepare(
      "UPDATE listings SET status = 'deleted', deleted_at = ?, " +
        'version = version + 1, updated_at = ? WHERE id = ? AND seller_id = ? AND deleted_at IS NULL',
    )
    .bind(now, now, id, actor.user.id)
    .run();
  if (changesOf(deleted) === 0) return listingNotFound();
  await indexNowHook(env, actor.db, existing.country_code, existing);
  return jsonNoStore({ success: true, id, status: 'deleted' });
}

// Publish coin hook: first transition to active awards publish_coins once
// per listing (idempotent in phase5-coins). Dynamic import avoids the
// listings<->coins module cycle. Never fails the transition itself.
async function publishCoinHook(
  env: Env, db: D1Database, sellerId: string, country: string, listingId: string,
): Promise<{ awarded: number; replayed: boolean; reason: string }> {
  try {
    const { awardPublishCoins } = await import('./phase5-coins.ts');
    const result: unknown = await awardPublishCoins(db, env, { sellerId, country, listingId });
    if (!isPlainObj(result)) return { awarded: 0, replayed: false, reason: 'unavailable' };
    return {
      awarded: safeCount(result.awarded),
      replayed: result.replayed === true,
      reason: typeof result.reason === 'string' ? result.reason.slice(0, 64) : 'ok',
    };
  } catch (err) {
    console.error(JSON.stringify({
      event: 'coins.publish_hook_failed', country, listing_id: listingId,
      error: String((err as Error)?.message ?? err),
    }));
    return { awarded: 0, replayed: false, reason: 'unavailable' };
  }
}

// Publish-time IndexNow hook (dynamic import avoids the listings<->
// phase7 cycle, same pattern as publishCoinHook). Queues + submits the
// canonical listing URL the moment it becomes active / changes / is
// removed; never fails or meaningfully delays the transition itself.
async function indexNowHook(
  env: Env, db: D1Database, country: string,
  row: { slug?: unknown; id?: unknown },
): Promise<void> {
  try {
    const { submitListingIndexNow } = await import('./phase7-seo.ts');
    await submitListingIndexNow(env, db, country, { slug: row.slug, id: row.id });
  } catch (err) {
    console.error(JSON.stringify({ event: 'indexnow.publish_hook_failed', country,
      error: String((err as Error)?.message ?? err).slice(0, 200) }));
  }
}

async function ownerAction(
  request: Request,
  env: Env,
  id: string,
  action: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'publish', `/api/listings/${id}/${action}`);
  if (!isActor(actor)) return actor.error;
  const existing = await loadOwnedListing(actor, id);
  if ('error' in existing) return existing.error;
  // An active-but-past-24h listing renews from 'expired' semantics even
  // before any cron flips the stored status.
  const effectiveStatus =
    existing.status === 'active' &&
    existing.expires_at !== null &&
    existing.expires_at <= Date.now()
      ? 'expired'
      : existing.status;
  const toRaw: unknown = ownerTransition(effectiveStatus, action);
  if (toRaw !== null && (typeof toRaw !== 'string' || toRaw.length > 32)) {
    return internalError();
  }
  const to = toRaw as string | null;
  if (to === null) {
    return errorJson(409, 'invalid_transition', 'invalid_transition', {
      status: effectiveStatus,
      action,
    });
  }
  const now = Date.now();
  const renewing = action === 'renew' || action === 'resume';
  const acted = await actor.db
    .prepare(
      'UPDATE listings SET status = ?, expires_at = ?, renewed_at = ?, ' +
        'sort_at = ?, sold_at = ?, version = version + 1, updated_at = ? ' +
        'WHERE id = ? AND seller_id = ? AND status = ? AND version = ? AND deleted_at IS NULL',
    )
    .bind(
      to,
      renewing ? (finiteNum(nextExpiryMs(now)) ?? now + 86400000) : existing.expires_at,
      action === 'renew' ? now : existing.renewed_at,
      renewing ? now : existing.sort_at,
      action === 'mark-sold' ? now : null,
      now, id, actor.user.id, existing.status, existing.version,
    )
    .run();
  if (changesOf(acted) === 0) {
    return errorJson(409, 'version_conflict', 'version_conflict');
  }
  const row = await loadListing(actor.db, id);
  if (!row) return internalError();
  if (to === 'active' && (action === 'publish' || action === 'republish')) {
    const coins = await publishCoinHook(
      env, actor.db, actor.user.id, existing.country_code, id);
    await indexNowHook(env, actor.db, existing.country_code, row);
    return jsonNoStore({ ...publicListing(row), coins_awarded: coins.awarded });
  }
  // Renew/resume back to active and sold/hidden removals also move the
  // sitemap; notify IndexNow so Bing/Yandex recrawl the canonical URL.
  if (to === 'active' || action === 'mark-sold' || action === 'hide') {
    await indexNowHook(env, actor.db, existing.country_code, row);
  }
  return jsonNoStore(publicListing(row));
}

async function moderateListing(
  request: Request,
  env: Env,
  id: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/listings/${id}/moderate`);
  if (!isActor(actor)) return actor.error;
  if (actor.user.role !== 'moderator' && actor.user.role !== 'admin') {
    return errorJson(403, 'moderator_required', 'moderator_required');
  }
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const decision = typeof body.decision === 'string' ? body.decision : '';
  if (!['approve', 'reject', 'hide'].includes(decision)) {
    return errorJson(400, 'decision_invalid', 'decision_invalid');
  }
  if (body.reason !== undefined && body.reason !== null &&
      typeof body.reason !== 'string') {
    return errorJson(400, 'reason_invalid', 'reason_invalid');
  }
  const reason =
    typeof body.reason === 'string' && body.reason.length <= 500 ? body.reason : null;
  const row = await loadListing(actor.db, id);
  // Moderation is country-scoped and never self-service: a foreign
  // moderator, or the seller wearing a moderator hat, gets the same
  // 404 as a missing listing.
  if (!row || row.country_code !== actor.user.country_code ||
      row.seller_id === actor.user.id) return listingNotFound();
  const mismatch = clientCountryMismatch(body, row.country_code);
  if (mismatch) return listingNotFound();
  const toRaw: unknown = moderatorTransition(row.status, decision);
  if (toRaw !== null && (typeof toRaw !== 'string' || toRaw.length > 32)) {
    return internalError();
  }
  const to = toRaw as string | null;
  if (to === null) {
    return errorJson(409, 'invalid_transition', 'invalid_transition', {
      status: row.status,
      decision,
    });
  }
  const now = Date.now();
  const moderated = await actor.db
    .prepare(
      'UPDATE listings SET status = ?, moderation_reason = ?, moderated_at = ?, ' +
        'moderated_by = ?, published_at = ?, expires_at = ?, sort_at = ?, ' +
        'version = version + 1, updated_at = ? WHERE id = ? AND status = ? AND version = ?',
    )
    .bind(
      to, reason, now, actor.user.id,
      to === 'active' ? (row.published_at ?? now) : row.published_at,
      to === 'active' ? (finiteNum(nextExpiryMs(now)) ?? now + 86400000) : row.expires_at,
      to === 'active' ? now : row.sort_at,
      now, id, row.status, row.version,
    )
    .run();
  if (changesOf(moderated) === 0) {
    return errorJson(409, 'version_conflict', 'version_conflict');
  }
  const updated = await loadListing(actor.db, id);
  if (!updated) return internalError();
  if (to === 'active') {
    const coins = await publishCoinHook(
      env, actor.db, row.seller_id, row.country_code, id);
    await indexNowHook(env, actor.db, row.country_code, updated);
    return jsonNoStore({ ...publicListing(updated), coins_awarded: coins.awarded });
  }
  return jsonNoStore(publicListing(updated));
}

async function revealContact(
  request: Request,
  env: Env,
  url: URL,
  id: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'reveal_contact', `/api/listings/${id}/reveal-contact`);
  if (!isActor(actor)) return actor.error;
  // Viewer country: explicit browse choice wins, else account home country.
  // The listing must live in exactly that country or it does not exist here.
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const hasExplicitCountry = ['country', 'country_code', 'cc'].some(
    (name) => (url.searchParams.get(name) ?? '').trim() !== '',
  );
  const country = hasExplicitCountry ? resolved.country : actor.user.country_code;
  const db = dbForCountry(env, country) ?? actor.db;
  const now = Date.now();
  const row = await db
    .prepare(
      'SELECT l.id, l.country_code, l.seller_id, l.status, l.contact_hidden, ' +
        'l.show_phone, l.expires_at, l.attrs_json, u.phone_e164 AS seller_phone, u.status AS seller_status, u.deleted_at AS seller_deleted_at ' +
        'FROM listings l JOIN users u ON u.id = l.seller_id ' +
        'WHERE l.id = ? AND l.country_code = ? AND l.deleted_at IS NULL',
    )
    .bind(id, country)
    .first<{
      id: string; country_code: string; seller_id: string; status: string;
      contact_hidden: number; show_phone: number; expires_at: number | null;
      seller_phone: string | null; attrs_json: string; seller_status: string; seller_deleted_at: number | null;
    }>();
  if (!row || typeof row !== 'object' || row.id !== id ||
      row.country_code !== country || cleanId(row.seller_id) === null ||
      typeof row.status !== 'string' || row.status.length > 32 ||
      !(row.expires_at === null || finiteNum(row.expires_at) !== null) ||
      typeof row.seller_status !== 'string' ||
      !(row.seller_deleted_at === null || finiteNum(row.seller_deleted_at) !== null)) {
    return listingNotFound();
  }
  const isOwner = row.seller_id === actor.user.id;
  const publiclyVisible =
    row.status === 'active' && (row.expires_at === null || row.expires_at > now);
  if (!publiclyVisible && !isOwner) return listingNotFound();
  if (!isOwner && (row.seller_status !== 'active' || row.seller_deleted_at !== null)) {
    return listingNotFound();
  }
  if (!isOwner) {
    const blocked = await db
      .prepare(
        'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
          '((blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?))',
      )
      .bind(country, actor.user.id, row.seller_id, row.seller_id, actor.user.id)
      .first<{ x: number }>();
    if (blocked) return listingNotFound();
  }
  // Malformed flag types fail closed as hidden, never as visible.
  if (!isOwner && ((row.contact_hidden as unknown) !== 0 &&
      (row.contact_hidden as unknown) !== false ||
      (row.show_phone as unknown) !== 1 && (row.show_phone as unknown) !== true)) {
    return errorJson(403, 'contact_hidden', 'contact_hidden');
  }
  // Per-listing number (attrs.contact_phone, stripped from every public
  // payload) wins over the account number; both leave only here, after
  // auth + country isolation + the audited reveal insert below.
  const phone = contactPhoneFromAttrs(row.attrs_json) ?? row.seller_phone;
  if (typeof phone !== 'string' || !/^\+[0-9]{7,15}$/.test(phone)) {
    return errorJson(404, 'contact_unavailable', 'contact_unavailable');
  }
  if (!isOwner) {
    // Atomic guard: the insert only lands while the viewer is under the
    // hourly cap, so concurrent reveals cannot race past it.
    const inserted = await db
      .prepare(
        'INSERT INTO listing_contact_reveals (id, country_code, listing_id, viewer_id, created_at) ' +
          'SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM listing_contact_reveals ' +
          'WHERE viewer_id = ? AND created_at > ?) < ?',
      )
      .bind(
        crypto.randomUUID(), country, id, actor.user.id, now,
        actor.user.id, now - 60 * 60 * 1000,
        finiteNum(REVEAL_LIMIT_PER_HOUR) ?? 30,
      )
      .run();
    if (changesOf(inserted) === 0) {
      return errorJson(429, 'reveal_rate_limited', 'reveal_rate_limited');
    }
  }
  return jsonNoStore({
    listing_id: id,
    country_code: country,
    phone,
  });
}

async function myListings(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/listings/me/mine');
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  const status = url.searchParams.get('status');
  if (status && !/^[a-z_]{1,32}$/.test(status)) {
    return errorJson(400, 'filter_invalid', 'filter_invalid');
  }
  const limit = safeLimit(clampLimit(url.searchParams.get('limit')), 24, 60);
  const sigRaw: unknown = filterSignature([status, actor.user.id]);
  if (typeof sigRaw !== 'string' || sigRaw.length > 128) return internalError();
  const sig = sigRaw;
  const cursorRaw = url.searchParams.get('cursor');
  const cursor = cursorRaw === null || cursorRaw.length > 512
    ? null
    : safeCursor(decodeCursor(cursorRaw, { kind: 'mine', country, sig }));
  if (cursorRaw !== null && cursor === null) {
    return errorJson(400, 'invalid_cursor', 'invalid_cursor');
  }
  const binds: unknown[] = [actor.user.id, country];
  let sql =
    `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
    'WHERE l.seller_id = ? AND l.country_code = ? AND l.deleted_at IS NULL';
  if (status) { sql += ' AND l.status = ?'; binds.push(status); }
  if (cursor !== null) {
    sql += ' AND (l.sort_at < ? OR (l.sort_at = ? AND l.id < ?))';
    binds.push(cursor.key, cursor.key, cursor.id);
  }
  sql += ' ORDER BY l.sort_at DESC, l.id DESC LIMIT ?';
  binds.push(limit + 1);
  const { results } = await actor.db.prepare(sql).bind(...binds).all<ListingJoinRow>();
  const scoped = safeRows<ListingJoinRow>(
    filterCountryRows<ListingJoinRow>(safeRows(results), country))
    .filter((row) => listingRowSane(row) && row.country_code === country);
  const page = scoped.slice(0, limit);
  const last = page[page.length - 1];
  return jsonNoStore({
    items: publicRows(page, country),
    country,
    limit,
    next_cursor:
      scoped.length > limit && last
        ? safeEncodeCursor({ kind: 'mine', country, sig,
            key: finiteNum(last.sort_at) ?? 0, id: last.id })
        : null,
  });
}

async function suggest(request: Request, env: Env, url: URL): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const q = url.searchParams.get('q') ?? '';
  if (q.length > 200) return errorJson(400, 'q_too_long', 'q_too_long');
  const ftsRaw: unknown = suggestFtsQuery(q, country);
  if (ftsRaw !== null && (typeof ftsRaw !== 'string' || ftsRaw.length > 8192)) {
    return internalError();
  }
  const fts = ftsRaw as string | null;
  if (fts === null) {
    return json({ items: [], country }, 200, publicCacheHeaders(country, explicit));
  }
  const { results } = await db
    .prepare(
      'SELECT l.title AS title, MAX(l.sort_at) AS newest FROM listings_fts ' +
        'JOIN listings l ON l.id = listings_fts.listing_id ' +
        'JOIN users u ON u.id = l.seller_id ' +
        `WHERE ${PUBLIC_PREDICATE} AND listings_fts.country_code = ? AND listings_fts MATCH ? ` +
        'GROUP BY l.title_norm ORDER BY newest DESC LIMIT 10',
    )
    .bind(country, Date.now(), country, fts)
    .all<{ title: string }>();
  return json(
    { items: safeRows<{ title: unknown }>(results)
        .filter((r) => r && typeof r.title === 'string' &&
          r.title.length >= 1 && r.title.length <= 500)
        .map((r) => ({ title: r.title as string })), country },
    200,
    publicCacheHeaders(country, explicit),
  );
}

async function similarListings(
  request: Request,
  env: Env,
  url: URL,
  id: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const now = Date.now();
  const base = await db
    .prepare(
      'SELECT id, category_id FROM listings WHERE id = ? AND country_code = ? ' +
        "AND status = 'active' AND deleted_at IS NULL " +
        'AND (expires_at IS NULL OR expires_at > ?)',
    )
    .bind(id, country, now)
    .first<{ id: string; category_id: string }>();
  if (!base || base.id !== id || cleanId(base.category_id) === null) {
    return listingNotFound();
  }
  const limit = safeLimit(clampLimit(url.searchParams.get('limit'), 12, 24), 12, 24);
  const { results } = await db
    .prepare(
      `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
        `WHERE ${PUBLIC_PREDICATE} AND l.category_id = ? AND l.id != ? ` +
        'ORDER BY l.sort_at DESC, l.id DESC LIMIT ?',
    )
    .bind(country, now, base.category_id, id, limit)
    .all<ListingJoinRow>();
  const items = publicRows(
    filterCountryRows<ListingJoinRow>(safeRows(results), country), country);
  return json({ items, country, limit }, 200, publicCacheHeaders(country, explicit));
}

async function metaCountries(env: Env): Promise<Response> {
  const fallback =
    present(env.DEFAULT_COUNTRY) && isSupportedCountry(env.DEFAULT_COUNTRY)
      ? env.DEFAULT_COUNTRY
      : 'EG';
  const db = dbForCountry(env, fallback);
  if (!db) return dbNotConfigured();
  const { results } = await db
    .prepare(
      'SELECT code, name_ar, name_en, currency_code, phone_code FROM countries ' +
        'WHERE is_active = 1 ORDER BY sort_order ASC, code ASC',
    )
    .all<Record<string, unknown>>();
  const items = safeRows<Record<string, unknown>>(results)
    .filter((r) => isPlainObj(r) && typeof r.code === 'string' &&
      COUNTRY_RE.test(r.code) &&
      typeof r.name_ar === 'string' && r.name_ar.length <= 100 &&
      typeof r.name_en === 'string' && r.name_en.length <= 100 &&
      typeof r.currency_code === 'string' && CURRENCY_RE.test(r.currency_code) &&
      typeof r.phone_code === 'string' && /^\+?[0-9]{1,8}$/.test(r.phone_code))
    .slice(0, 500)
    .map((r) => ({ code: r.code, name_ar: r.name_ar, name_en: r.name_en,
      currency_code: r.currency_code, phone_code: r.phone_code }));
  return json({ items }, 200, {
    'cache-control': 'public, max-age=3600, stale-while-revalidate=86400',
  });
}

async function metaCategories(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const parentRaw = url.searchParams.get('parent_id');
  const parentId = parentRaw ? cleanId(parentRaw) : null;
  if (parentRaw && parentId === null) {
    return errorJson(400, 'filter_invalid', 'filter_invalid');
  }
  const binds: unknown[] = [country];
  let sql =
    'SELECT id, country_code, parent_id, slug, name_ar, name_en, icon, sort_order ' +
    'FROM categories WHERE country_code = ? AND is_active = 1';
  if (parentId !== null && parentId !== '') {
    sql += ' AND parent_id = ?';
    binds.push(parentId);
  }
  sql += ' ORDER BY parent_id ASC, sort_order ASC, slug ASC LIMIT 500';
  const { results } = await db.prepare(sql).bind(...binds).all<Record<string, unknown>>();
  const items = safeRows<Record<string, unknown>>(
    filterCountryRows(safeRows(results) as { country_code?: unknown }[], country))
    .filter((r) => isPlainObj(r) && cleanId(r.id) !== null &&
      (r.parent_id === null || r.parent_id === undefined ||
        cleanId(r.parent_id) !== null) &&
      typeof r.slug === 'string' && r.slug.length <= 128 &&
      typeof r.name_ar === 'string' && r.name_ar.length <= 200 &&
      (r.name_en === null || r.name_en === undefined ||
        (typeof r.name_en === 'string' && r.name_en.length <= 200)) &&
      (r.icon === null || r.icon === undefined ||
        (typeof r.icon === 'string' && r.icon.length <= 128)) &&
      optFinite(r.sort_order))
    .slice(0, 500)
    .map((r) => ({ id: r.id, country_code: r.country_code,
      parent_id: r.parent_id ?? null, slug: r.slug, name_ar: r.name_ar,
      name_en: r.name_en ?? null, icon: r.icon ?? null, sort_order: r.sort_order ?? null }));
  return json(
    { items, country },
    200,
    publicCacheHeaders(country, explicit),
  );
}

async function locationChildren(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const parentRaw = url.searchParams.get('parent_id');
  const parentId = parentRaw ? cleanId(parentRaw) : null;
  if (parentRaw && parentId === null) {
    return errorJson(400, 'filter_invalid', 'filter_invalid');
  }
  const hasParent = parentId !== null;
  if (hasParent) {
    // A foreign/unknown parent is a 400, never a silent empty list
    // (an empty list would mask a cross-country picker bug).
    const parent = await db
      .prepare(
        'SELECT id FROM locations WHERE id = ? AND country_code = ? AND is_active = 1',
      )
      .bind(parentId, country)
      .first<{ id: string }>();
    if (!parent || parent.id !== parentId) {
      return errorJson(400, 'parent_not_in_country', 'parent_not_in_country', {
        country,
      });
    }
  }
  const limit = clampLimit(url.searchParams.get('limit'), 200, 500);
  const sig = filterSignature(['location-children', hasParent ? parentId : '']);
  const cursorRaw = url.searchParams.get('cursor');
  const cursor = cursorRaw === null
    ? null
    : decodeCursor(cursorRaw, { kind: 'location-children', country, sig });
  if (cursorRaw !== null && cursor === null) {
    return errorJson(400, 'invalid_cursor', 'invalid_cursor');
  }
  const binds: unknown[] = [country];
  let sql =
    'SELECT id, country_code, parent_id, level, slug, name_ar, name_en, lat, lng, sort_order ' +
    'FROM locations WHERE country_code = ? AND is_active = 1';
  if (hasParent) {
    sql += ' AND parent_id = ?';
    binds.push(parentId);
  } else {
    sql += ' AND parent_id IS NULL';
  }
  if (cursor !== null) {
    // Keyset over (sort_order, id): no silent 500-row truncation.
    sql += ' AND (sort_order > ? OR (sort_order = ? AND id > ?))';
    binds.push(cursor.key, cursor.key, cursor.id);
  }
  sql += ' ORDER BY sort_order ASC, id ASC LIMIT ?';
  binds.push(limit + 1);
  const { results } = await db.prepare(sql).bind(...binds).all<Record<string, unknown>>();
  const scoped = safeRows<Record<string, unknown>>(
    filterCountryRows(safeRows(results) as { country_code?: unknown }[], country))
    .filter((r) => isPlainObj(r) && cleanId(r.id) !== null &&
      (r.parent_id === null || r.parent_id === undefined ||
        cleanId(r.parent_id) !== null) &&
      typeof r.level === 'string' && r.level.length <= 32 &&
      typeof r.slug === 'string' && r.slug.length <= 128 &&
      typeof r.name_ar === 'string' && r.name_ar.length <= 200 &&
      (r.name_en === null || r.name_en === undefined ||
        (typeof r.name_en === 'string' && r.name_en.length <= 200)) &&
      optFinite(r.lat) && optFinite(r.lng) && optFinite(r.sort_order))
    .map((r) => ({ id: r.id, country_code: r.country_code,
      parent_id: r.parent_id ?? null, level: r.level, slug: r.slug,
      name_ar: r.name_ar, name_en: r.name_en ?? null, lat: r.lat ?? null,
      lng: r.lng ?? null, sort_order: r.sort_order ?? null }));
  const items = scoped.slice(0, limit);
  const last = items[items.length - 1];
  const nextCursor = scoped.length > limit && last
    ? encodeCursor({
        kind: 'location-children',
        country,
        sig,
        key: typeof last.sort_order === 'number' ? last.sort_order : 0,
        id: String(last.id),
      })
    : null;
  return json(
    { items, country, limit, next_cursor: nextCursor },
    200,
    publicCacheHeaders(country, explicit),
  );
}

const OWNER_ACTIONS = ['pause', 'resume', 'renew', 'mark-sold', 'republish', 'publish'];
// Legacy Phase 2 sub-resources not built in this slice: never swallow them
// as listing ids (they must 404 as unbuilt routes, not listing_not_found).
const RESERVED_SEGMENTS = new Set([
  'recent', 'recommended', 'trending', 'stories', 'map', 'me', 'by-slug',
  'quality-score', 'risk-preview', 'suggest-price', 'reconfirm-due',
  'short-videos',
]);
function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** Returns a Response for Phase 2 slice routes, or null when not ours. */
export async function handleListingsRoute(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response | null> {
  try {
    return await dispatchListingsRoute(request, env, url);
  } catch {
    // DB/helper throws are contained: 500 JSON, no internal leak.
    return internalError();
  }
}

async function dispatchListingsRoute(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const rawMethod = request.method.toUpperCase();
  const method = rawMethod === 'HEAD' ? 'GET' : rawMethod;

  if (pathname === '/api/listings' || pathname === '/api/listings/recent') {
    if (method === 'GET') return browseListings(request, env, url);
    if (method === 'POST' && pathname === '/api/listings') return createListing(request, env);
    return methodNotAllowed(pathname === '/api/listings' ? ['GET', 'POST'] : ['GET']);
  }
  if (pathname === '/api/listings/me/mine') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return myListings(request, env, url);
  }
  if (pathname === '/api/search/suggest') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return suggest(request, env, url);
  }
  if (pathname === '/api/meta/countries' || pathname === '/api/locations/countries') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return metaCountries(env);
  }
  if (pathname === '/api/meta/categories') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return metaCategories(request, env, url);
  }
  if (pathname === '/api/locations/children') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return locationChildren(request, env, url);
  }
  const bySlug = pathname.match(/^\/api\/listings\/by-slug\/([^/]+)$/);
  if (bySlug) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const slug = safeDecode(bySlug[1]!);
    if (slug === null || cleanId(slug) === null) return listingNotFound();
    return listingDetail(request, env, url, slug, true);
  }
  const action = pathname.match(
    /^\/api\/listings\/([^/]+)\/(pause|resume|renew|mark-sold|republish|publish|moderate|reveal-contact|contact|similar)$/,
  );
  if (action) {
    const id = safeDecode(action[1]!);
    if (id === null || cleanId(id) === null) return listingNotFound();
    const name = action[2]!;
    if (name === 'similar') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return similarListings(request, env, url, id);
    }
    if (name === 'contact') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return revealContact(request, env, url, id);
    }
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (name === 'moderate') return moderateListing(request, env, id);
    if (name === 'reveal-contact') return revealContact(request, env, url, id);
    if (OWNER_ACTIONS.includes(name)) return ownerAction(request, env, id, name);
    return null;
  }
  const detail = pathname.match(/^\/api\/listings\/([^/]+)$/);
  if (detail) {
    const id = safeDecode(detail[1]!);
    if (id === null || RESERVED_SEGMENTS.has(id)) return null;
    if (cleanId(id) === null) return listingNotFound();
    if (method === 'GET') return listingDetail(request, env, url, id, false);
    if (method === 'PUT') return editListing(request, env, id);
    if (method === 'DELETE') return deleteListing(request, env, id);
    return methodNotAllowed(['GET', 'PUT', 'DELETE']);
  }
  return null;
}
