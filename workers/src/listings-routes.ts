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
import { json, jsonNoStore, errorJson, methodNotAllowed, notImplemented } from './http.ts';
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
  publicListing,
  statusAfterEdit,
  suggestFtsQuery,
  validateListingInput,
  type ListingDbRow,
} from './listings.mjs';
import { expandedFtsQuery, loadSynonymMap } from './search-expand.mjs';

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
  'l.id, l.country_code, l.seller_id, l.category_id, l.city_id, l.slug, ' +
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

export async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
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
        countries: distinct,
      }),
    };
  }
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  const resolved = resolveCountry({
    explicit: distinct[0],
    detected: typeof cf?.country === 'string' ? cf.country : undefined,
    fallback: env.DEFAULT_COUNTRY ?? 'EG',
  });
  if (resolved.country === null) {
    return {
      error: errorJson(400, 'country_unsupported', 'country_unsupported', {
        country: distinct[0] ?? null,
      }),
    };
  }
  return { country: resolved.country, explicit: resolved.source === 'explicit' };
}

/** Public caching only when the country is explicit in the URL (part of the
 *  cache key). IP/default-resolved responses are private: a shared cache
 *  must never serve one country's page to another country. */
export function publicCacheHeaders(country: string, explicit: boolean): Record<string, string> {
  return explicit
    ? {
        'cache-control': 'public, max-age=60, stale-while-revalidate=300',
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
  const auth = await authenticateRequest(request, env);
  if (auth.state === 'none' || auth.state === 'invalid') {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (auth.state === 'unverifiable') {
    return { error: notImplemented(1, 'session_verification') };
  }
  const claimsCountry = parseCountryCode(auth.claims.country);
  const db =
    claimsCountry !== null && isSupportedCountry(claimsCountry)
      ? dbForCountry(env, claimsCountry)
      : env.DB;
  if (!db) return { error: dbNotConfigured() };
  const user = await db
    .prepare(
      'SELECT id, country_code, display_name, phone_e164, role, status, deleted_at ' +
        'FROM users WHERE id = ?',
    )
    .bind(auth.claims.sub)
    .first<UserRow>();
  if (!user || user.deleted_at !== null) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (user.status !== 'active') {
    return { error: errorJson(403, 'account_not_active', 'account_not_active') };
  }
  if (!isSupportedCountry(user.country_code)) {
    return { error: errorJson(403, 'account_country_unsupported', 'account_country_unsupported') };
  }
  // Re-route to the account's real home country binding when it differs
  // from the claims country (split-DB future: identity row is the source).
  const homeDb = dbForCountry(env, user.country_code) ?? db;
  return { user, db: homeDb };
}

export function isActor(v: Actor | { error: Response }): v is Actor {
  return !('error' in v);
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
//   nearest / farthest; unknown values fall back to newest (legacy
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
] as const;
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
    ? clampLimit(url.searchParams.get('limit'), 20, 20)
    : clampLimit(url.searchParams.get('limit'));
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
  if (!db) {
    // Binding not wired yet (OWNER_STEP): honest empty stub, clearly marked.
    return json(
      {
        items: [], country, limit, total: null, next_cursor: null,
        sort: explicitSort ?? 'newest', ...pagingFields, source: 'stub_no_db',
      },
      200, headers,
    );
  }
  const categoryId = url.searchParams.get('category_id');
  const cityId = url.searchParams.get('city_id');
  const minPrice = parsePriceBound(url.searchParams.get('min_price'));
  const maxPrice = parsePriceBound(url.searchParams.get('max_price'));
  if (minPrice === 'invalid' || maxPrice === 'invalid' ||
      (minPrice !== null && maxPrice !== null && minPrice > maxPrice)) {
    return errorJson(400, 'price_range_invalid', 'price_range_invalid');
  }
  const q = url.searchParams.get('q') ?? '';
  if (q.length > 200) return errorJson(400, 'q_too_long', 'q_too_long');
  const fts = q.trim() === '' ? null
    : expandedFtsQuery(q, { country, synonyms: await loadSynonymMap(db, country) });
  const sort: BrowseSort | 'relevance' =
    explicitSort ?? (fts === null ? 'newest' : 'relevance');
  if (q.trim() !== '' && fts === null) {
    return json(
      {
        items: [], country, limit, total: null, next_cursor: null,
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
    viewer !== null && viewer.user.country_code === country ? viewer.user.id : null;
  const sig = filterSignature([
    categoryId, cityId, minPrice, maxPrice, normalizeArabic(q), hideForViewer,
    sort, lat, lng,
  ]);
  const cursorRaw = offsetMode ? null : url.searchParams.get('cursor');
  const cursor = cursorRaw === null ? null : decodeCursor(cursorRaw, { kind, country, sig });
  if (cursorRaw !== null && cursor === null) {
    return errorJson(400, 'invalid_cursor', 'invalid_cursor');
  }
  const now = Date.now();

  // Ordering tuple: (is_boosted DESC, primary, sort_at DESC, id).
  // Primary expression + direction per sort; every expression is a
  // repeatable SQL fragment with its own binds so the keyset predicate
  // below can reuse it verbatim.
  // No bind: unixepoch-ms in SQL keeps browse bind order stable
  // (country, expiry-now, ...). Second precision is enough for boost expiry.
  const boostedExpr =
    '(CASE WHEN l.boosted_until IS NOT NULL AND ' +
    "l.boosted_until > CAST(strftime('%s', 'now') AS INTEGER) * 1000 THEN 1 ELSE 0 END)";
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
  if (cityId) { sql += ' AND l.city_id = ?'; binds.push(cityId); }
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
  binds.push(limit + 1);
  if (offsetMode) {
    sql += ' OFFSET ?';
    binds.push(skip);
  }
  const { results } = await db.prepare(sql).bind(...binds).all<ListingJoinRow>();
  // Defense in depth: drop any foreign row a query/cache bug produced.
  const scoped = filterCountryRows<ListingJoinRow>(results, country);
  const pageRows = scoped.slice(0, limit);
  const last = pageRows[pageRows.length - 1];
  const nextCursor =
    !offsetMode && scoped.length > limit && last
      ? encodeCursor({
          kind,
          country,
          sig,
          key: last.sort_key ?? 0,
          id: last.id,
          boost: last.is_boosted ? 1 : 0,
          ...(hasSortAtTiebreak ? { sort: last.sort_at } : {}),
        })
      : null;
  return json(
    {
      items: pageRows.map((row) => ({
        ...publicListing(row),
        is_boosted: Boolean(row.is_boosted),
      })),
      country,
      limit,
      total: null, // count skipped under cursor/offset paging (scale)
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
        'u.country_code AS seller_country FROM listings l ' +
        'JOIN users u ON u.id = l.seller_id ' +
        'WHERE l.country_code = ? AND l.deleted_at IS NULL AND ' +
        (bySlugOnly ? 'l.slug = ?' : '(l.id = ? OR l.slug = ?)'),
    )
    .bind(...(bySlugOnly ? [country, idOrSlug] : [country, idOrSlug, idOrSlug]))
    .first<ListingJoinRow>();
  if (!row || row.country_code !== country) return listingNotFound();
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
  return json(
    {
      ...publicListing(row),
      seller: {
        id: row.seller_id,
        display_name: row.seller_name ?? '',
        country_code: row.seller_country ?? row.country_code,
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

async function validateCategoryCity(
  db: D1Database,
  country: string,
  categoryId: string,
  cityId: string,
): Promise<Response | null> {
  const category = await db
    .prepare(
      'SELECT id FROM categories WHERE id = ? AND country_code = ? AND is_active = 1',
    )
    .bind(categoryId, country)
    .first<{ id: string }>();
  if (!category) {
    return errorJson(400, 'category_not_in_country', 'category_not_in_country', {
      country,
    });
  }
  const city = await db
    .prepare(
      'SELECT id FROM locations WHERE id = ? AND country_code = ? AND is_active = 1 ' +
        "AND level IN ('city', 'district')",
    )
    .bind(cityId, country)
    .first<{ id: string }>();
  if (!city) {
    return errorJson(400, 'city_not_in_country', 'city_not_in_country', { country });
  }
  return null;
}

export function clientCountryMismatch(
  body: Record<string, unknown>,
  stampedCountry: string,
): Response | null {
  for (const name of ['country', 'country_code', 'cc']) {
    const raw = body[name];
    if (raw === undefined || raw === null || raw === '') continue;
    const code = parseCountryCode(raw);
    if (code === null || !isSupportedCountry(code)) {
      return errorJson(400, 'country_unsupported', 'country_unsupported', {
        country: String(raw),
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

async function createListing(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'publish', '/api/listings');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const country = actor.user.country_code;
  const mismatch = clientCountryMismatch(body, country);
  if (mismatch) return mismatch;
  const { ok, errors, value } = validateListingInput(body);
  if (!ok) return errorJson(400, 'validation_failed', 'validation_failed', { errors });
  const countryRow = await actor.db
    .prepare('SELECT currency_code FROM countries WHERE code = ? AND is_active = 1')
    .bind(country)
    .first<{ currency_code: string }>();
  if (!countryRow) return dbNotConfigured();
  if (typeof body.currency_code === 'string' && body.currency_code !== '' &&
      body.currency_code.toUpperCase() !== countryRow.currency_code) {
    return errorJson(400, 'currency_mismatch', 'currency_mismatch', {
      currency_code: countryRow.currency_code,
    });
  }
  const taxonomyError = await validateCategoryCity(
    actor.db, country, value.category_id!, value.city_id!,
  );
  if (taxonomyError) return taxonomyError;
  if (value.client_id) {
    const existing = await actor.db
      .prepare('SELECT id FROM listings WHERE seller_id = ? AND client_id = ? AND deleted_at IS NULL')
      .bind(actor.user.id, value.client_id)
      .first<{ id: string }>();
    if (existing) {
      const row = await loadListing(actor.db, existing.id);
      return jsonNoStore({ ...publicListing(row!), deduped: true });
    }
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  const slugTokens = tokenize(value.title!).slice(0, 8).join('-').slice(0, 60);
  const slug = (slugTokens ? slugTokens + '-' : '') + id.slice(0, 8);
  const status = value.draft ? 'draft' : 'pending_review';
  await actor.db
    .prepare(
      'INSERT INTO listings (id, country_code, seller_id, category_id, city_id, slug, ' +
        'title, description, title_norm, desc_norm, price_minor, currency_code, ' +
        'price_type, condition, status, attrs_json, lat, lng, contact_hidden, ' +
        'show_phone, sort_at, created_at, updated_at, client_id) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(
      id, country, actor.user.id, value.category_id, value.city_id, slug,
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
      if (!winner) throw err;
      return { meta: { changes: 0 }, dedupedId: winner.id };
    });
  const dedupedRow = value.client_id
    ? await actor.db
        .prepare('SELECT id FROM listings WHERE seller_id = ? AND client_id = ?')
        .bind(actor.user.id, value.client_id)
        .first<{ id: string }>()
    : null;
  if (dedupedRow && dedupedRow.id !== id) {
    const row = await loadListing(actor.db, dedupedRow.id);
    return jsonNoStore({ ...publicListing(row!), deduped: true });
  }
  const row = await loadListing(actor.db, id);
  return jsonNoStore(publicListing(row!), 201);
}

export async function loadListing(db: D1Database, id: string): Promise<ListingJoinRow | null> {
  return db
    .prepare(
      `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
        'WHERE l.id = ? AND l.deleted_at IS NULL',
    )
    .bind(id)
    .first<ListingJoinRow>();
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
  const { ok, errors, value } = validateListingInput(body, { partial: true });
  if (!ok) return errorJson(400, 'validation_failed', 'validation_failed', { errors });
  const categoryId = value.category_id ?? existing.category_id;
  const cityId = value.city_id ?? existing.city_id;
  if (value.category_id !== undefined || value.city_id !== undefined) {
    const taxonomyError = await validateCategoryCity(
      actor.db, existing.country_code, categoryId, cityId,
    );
    if (taxonomyError) return taxonomyError;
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
  const status =
    existing.status === 'draft'
      ? value.draft === false
        ? 'pending_review'
        : 'draft'
      : statusAfterEdit(existing.status, changed);
  const now = Date.now();
  const result = await actor.db
    .prepare(
      'UPDATE listings SET title = ?, description = ?, title_norm = ?, desc_norm = ?, ' +
        'category_id = ?, city_id = ?, price_minor = ?, price_type = ?, condition = ?, ' +
        'attrs_json = ?, lat = ?, lng = ?, contact_hidden = ?, show_phone = ?, ' +
        'status = ?, version = version + 1, updated_at = ? ' +
        'WHERE id = ? AND seller_id = ? AND version = ? AND deleted_at IS NULL',
    )
    .bind(
      title, description, normalizeArabic(title), normalizeArabic(description),
      categoryId, cityId, priceMinor, priceType,
      value.condition !== undefined ? value.condition : existing.condition,
      value.attrs !== undefined ? JSON.stringify(value.attrs) : existing.attrs_json,
      value.lat !== undefined ? value.lat : existing.lat,
      value.lng !== undefined ? value.lng : existing.lng,
      value.contact_hidden ?? existing.contact_hidden,
      value.show_phone ?? existing.show_phone,
      status, now, id, actor.user.id, existing.version,
    )
    .run();
  if ((result.meta?.changes ?? 0) === 0) {
    return errorJson(409, 'version_conflict', 'version_conflict');
  }
  const row = await loadListing(actor.db, id);
  return jsonNoStore(publicListing(row!));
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
  if ((deleted.meta?.changes ?? 0) === 0) return listingNotFound();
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
    return await awardPublishCoins(db, env, { sellerId, country, listingId });
  } catch (err) {
    console.error(JSON.stringify({
      event: 'coins.publish_hook_failed', country, listing_id: listingId,
      error: String((err as Error)?.message ?? err),
    }));
    return { awarded: 0, replayed: false, reason: 'unavailable' };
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
  const to = ownerTransition(effectiveStatus, action);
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
      renewing ? nextExpiryMs(now) : existing.expires_at,
      action === 'renew' ? now : existing.renewed_at,
      renewing ? now : existing.sort_at,
      action === 'mark-sold' ? now : null,
      now, id, actor.user.id, existing.status, existing.version,
    )
    .run();
  if ((acted.meta?.changes ?? 0) === 0) {
    return errorJson(409, 'version_conflict', 'version_conflict');
  }
  const row = await loadListing(actor.db, id);
  if (to === 'active' && (action === 'publish' || action === 'republish')) {
    const coins = await publishCoinHook(
      env, actor.db, actor.user.id, existing.country_code, id);
    return jsonNoStore({ ...publicListing(row!), coins_awarded: coins.awarded });
  }
  return jsonNoStore(publicListing(row!));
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
  const to = moderatorTransition(row.status, decision);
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
      to === 'active' ? nextExpiryMs(now) : row.expires_at,
      to === 'active' ? now : row.sort_at,
      now, id, row.status, row.version,
    )
    .run();
  if ((moderated.meta?.changes ?? 0) === 0) {
    return errorJson(409, 'version_conflict', 'version_conflict');
  }
  const updated = await loadListing(actor.db, id);
  if (to === 'active') {
    const coins = await publishCoinHook(
      env, actor.db, row.seller_id, row.country_code, id);
    return jsonNoStore({ ...publicListing(updated!), coins_awarded: coins.awarded });
  }
  return jsonNoStore(publicListing(updated!));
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
        'l.show_phone, l.expires_at, u.phone_e164 AS seller_phone, u.status AS seller_status, u.deleted_at AS seller_deleted_at ' +
        'FROM listings l JOIN users u ON u.id = l.seller_id ' +
        'WHERE l.id = ? AND l.country_code = ? AND l.deleted_at IS NULL',
    )
    .bind(id, country)
    .first<{
      id: string; country_code: string; seller_id: string; status: string;
      contact_hidden: number; show_phone: number; expires_at: number | null;
      seller_phone: string | null; seller_status: string; seller_deleted_at: number | null;
    }>();
  if (!row || row.country_code !== country) return listingNotFound();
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
  if (!isOwner && (row.contact_hidden === 1 || row.show_phone === 0)) {
    return errorJson(403, 'contact_hidden', 'contact_hidden');
  }
  if (!row.seller_phone) {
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
        actor.user.id, now - 60 * 60 * 1000, REVEAL_LIMIT_PER_HOUR,
      )
      .run();
    if ((inserted.meta?.changes ?? 0) === 0) {
      return errorJson(429, 'reveal_rate_limited', 'reveal_rate_limited');
    }
  }
  return jsonNoStore({
    listing_id: id,
    country_code: country,
    phone: row.seller_phone,
  });
}

async function myListings(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/listings/me/mine');
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  const status = url.searchParams.get('status');
  const limit = clampLimit(url.searchParams.get('limit'));
  const sig = filterSignature([status, actor.user.id]);
  const cursorRaw = url.searchParams.get('cursor');
  const cursor = cursorRaw === null
    ? null
    : decodeCursor(cursorRaw, { kind: 'mine', country, sig });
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
  const scoped = filterCountryRows<ListingJoinRow>(results, country);
  const page = scoped.slice(0, limit);
  const last = page[page.length - 1];
  return jsonNoStore({
    items: page.map(publicListing),
    country,
    limit,
    next_cursor:
      scoped.length > limit && last
        ? encodeCursor({ kind: 'mine', country, sig, key: last.sort_at, id: last.id })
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
  const fts = suggestFtsQuery(q, country);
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
    { items: results.map((r) => ({ title: r.title })), country },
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
  if (!base) return listingNotFound();
  const limit = clampLimit(url.searchParams.get('limit'), 12, 24);
  const { results } = await db
    .prepare(
      `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
        `WHERE ${PUBLIC_PREDICATE} AND l.category_id = ? AND l.id != ? ` +
        'ORDER BY l.sort_at DESC, l.id DESC LIMIT ?',
    )
    .bind(country, now, base.category_id, id, limit)
    .all<ListingJoinRow>();
  const items = filterCountryRows<ListingJoinRow>(results, country).map(publicListing);
  return json({ items, country, limit }, 200, publicCacheHeaders(country, explicit));
}

async function metaCountries(env: Env): Promise<Response> {
  const fallback =
    present(env.DEFAULT_COUNTRY) && isSupportedCountry(env.DEFAULT_COUNTRY)
      ? env.DEFAULT_COUNTRY
      : 'EG';
  const db = env.DB ?? dbForCountry(env, fallback);
  if (!db) return dbNotConfigured();
  const { results } = await db
    .prepare(
      'SELECT code, name_ar, name_en, currency_code, phone_code FROM countries ' +
        'WHERE is_active = 1 ORDER BY sort_order ASC, code ASC',
    )
    .all<Record<string, unknown>>();
  return json({ items: results }, 200, {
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
  const parentId = url.searchParams.get('parent_id');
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
  return json(
    { items: filterCountryRows(results as { country_code?: unknown }[], country), country },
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
  const parentId = url.searchParams.get('parent_id');
  const binds: unknown[] = [country];
  let sql =
    'SELECT id, country_code, parent_id, level, slug, name_ar, name_en, lat, lng, sort_order ' +
    'FROM locations WHERE country_code = ? AND is_active = 1';
  if (parentId !== null && parentId !== '') {
    sql += ' AND parent_id = ?';
    binds.push(parentId);
  } else {
    sql += ' AND parent_id IS NULL';
  }
  sql += ' ORDER BY sort_order ASC, name_ar ASC LIMIT 500';
  const { results } = await db.prepare(sql).bind(...binds).all<Record<string, unknown>>();
  return json(
    { items: filterCountryRows(results as { country_code?: unknown }[], country), country },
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
    if (slug === null) return listingNotFound();
    return listingDetail(request, env, url, slug, true);
  }
  const action = pathname.match(
    /^\/api\/listings\/([^/]+)\/(pause|resume|renew|mark-sold|republish|publish|moderate|reveal-contact|contact|similar)$/,
  );
  if (action) {
    const id = safeDecode(action[1]!);
    if (id === null) return listingNotFound();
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
    if (method === 'GET') return listingDetail(request, env, url, id, false);
    if (method === 'PUT') return editListing(request, env, id);
    if (method === 'DELETE') return deleteListing(request, env, id);
    return methodNotAllowed(['GET', 'PUT', 'DELETE']);
  }
  return null;
}
