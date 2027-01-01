// S32b free entities + free/giveaway section + meetup checklist
// (U-082/U-083) — Workers/D1 implementation of the client contracts
// that previously existed only in the retired Python backend
// (wiring guard, Phase 7 gate), completed so no surface ends at
// 'pending':
//   GET    /api/seller-entities
//   POST   /api/seller-entities
//   GET    /api/seller-entities/mine
//   GET    /api/seller-entities/{id}
//   PATCH  /api/seller-entities/{id}            (owner/manager edit,
//                                                status owner-only)
//   GET    /api/seller-entities/{id}/audit      (owner/manager only)
//   POST   /api/seller-entities/{id}/members
//   POST   /api/seller-entities/{id}/members/me/respond
//   DELETE /api/seller-entities/{id}/members/{user_id}
//   POST   /api/seller-entities/{id}/listings/{listing_id}
//   DELETE /api/seller-entities/{id}/listings/{listing_id}
//   GET    /api/free-section
//   POST   /api/listings/{id}/giveaway/claim    (notifies the giver)
//   GET    /api/giveaway/claims/mine            (giver + claimer views)
//   POST   /api/giveaway/claims/{id}/decide     (giver accept/decline,
//                                                claimer cancel; accept
//                                                re-checks the 3/30d cap,
//                                                claims the listing,
//                                                declines the rest,
//                                                notifies everyone)
//   GET    /api/listings/{id}/meetup-checklist
//   GET    /api/viewings/meeting-points
// Storage is migrations 0067 + 0068 (cancelled status, claimed_by/at
// stamps). Rules mirror the slice: country isolation on every
// query, completely free (no plan/subscription/fee/coin fields
// exist), caps (3 entities/user/country, 50 members, 3 accepted
// claims/30d), audit row per entity transition and per claim
// decision, giver + claimer no-resale pledges, intentional
// labelled zero only.
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { dbForCountry } from './logic.mjs';
import { publicListing, type ListingDbRow } from './listings.mjs';
import { detectContentFlags } from './content-flags.mjs';
import { maskContactInfo } from './jobs.mjs';
import {
  LISTING_COLUMNS, dbNotConfigured, isActor, optionalActor,
  publicCacheHeaders, readBody, requireActor, resolveRequestCountry,
  type Actor,
} from './listings-routes.ts';
import {
  ENTITY_KINDS, ENTITY_MAX_MEMBERS, ENTITY_MAX_PER_USER,
  GIVEAWAY_KINDS, GIVEAWAY_MAX_CLAIMS_PER_MONTH, entityCan,
  entityPublicView, entitySlug, giveawayPublicBlock,
  inspectionTemplate, meetingPointsPayload, validateEntity,
} from './s32b-free.mjs';
import { s32bMigrationRequired } from './s32b-giveaway-gate.ts';

type Row = Record<string, unknown>;
const isObj = (v: unknown): v is Row =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const cleanId = (v: unknown): string | null =>
  typeof v === 'string' && ID_RE.test(v) ? v : null;
const decodeSeg = (raw: string): string | null => {
  try { return cleanId(decodeURIComponent(raw)); } catch { return null; }
};
const rowsOf = (res: unknown): Row[] =>
  isObj(res) && Array.isArray(res.results)
    ? (res.results as Row[]).filter(isObj) : [];
const changesOf = (res: unknown): number => {
  const meta = isObj(res) ? res.meta : null;
  const n = isObj(meta) ? meta.changes : null;
  return typeof n === 'number' && Number.isSafeInteger(n) ? n : 0;
};
const internalError = (): Response =>
  errorJson(500, 'internal_error', 'internal_error');
const isMissingSchema = (err: unknown): boolean =>
  /no such (table|column)/i.test(
    String((err as Error)?.message ?? err ?? ''));
const isUnique = (err: unknown): boolean =>
  /unique|constraint/i.test(String((err as Error)?.message ?? err ?? ''));
const DAY_MS = 24 * 60 * 60 * 1000;
const RESERVED_SLUGS = new Set(['mine', 'members', 'listings']);

// Account-country guard (house pattern, s20): an explicit country
// that disagrees with the account country is a switch-required 409,
// never a silent cross-country read/write.
function countryGuard(actor: Actor, values: unknown[]): Response | null {
  for (const raw of values) {
    if (raw === undefined || raw === null || raw === '') continue;
    if (typeof raw !== 'string' || !/^[A-Za-z]{2}$/.test(raw)) {
      return errorJson(400, 'country_unsupported', 'country_unsupported');
    }
    if (raw.toUpperCase() !== actor.user.country_code) {
      return errorJson(409, 'country_switch_required',
        'country_switch_required', {
          country: raw.toUpperCase(),
          account_country: actor.user.country_code,
        });
    }
  }
  return null;
}
const guardQuery = (actor: Actor, url: URL): Response | null =>
  countryGuard(actor, ['country', 'country_code', 'cc']
    .flatMap((n) => url.searchParams.getAll(n)));
const guardBody = (actor: Actor, body: Row): Response | null =>
  countryGuard(actor, [body.country, body.country_code, body.cc]);

interface PublicScope { db: D1Database; country: string; explicit: boolean }
function publicScope(
  request: Request, env: Env, url: URL,
): PublicScope | { error: Response } {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return { error: resolved.error };
  let db: D1Database | undefined;
  try { db = dbForCountry(env, resolved.country); } catch {
    return { error: internalError() };
  }
  if (!db || typeof db.prepare !== 'function') {
    return { error: dbNotConfigured() };
  }
  return { db, country: resolved.country, explicit: resolved.explicit };
}

const PUBLIC_LISTING =
  "l.country_code = ? AND l.status = 'active' AND l.deleted_at IS NULL " +
  'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
  "AND u.status = 'active' AND u.deleted_at IS NULL";
const CARD_SELECT =
  `SELECT ${LISTING_COLUMNS}, l.entity_id, l.giveaway_kind, ` +
  'l.giveaway_state, l.giveaway_condition, c.slug AS category_slug, ' +
  'city.name_ar AS city_name, city.name_en AS city_name_en ' +
  'FROM listings l JOIN users u ON u.id = l.seller_id ' +
  'LEFT JOIN categories c ON c.id = l.category_id ' +
  'AND c.country_code = l.country_code ' +
  'LEFT JOIN locations city ON city.id = l.city_id ' +
  'AND city.country_code = l.country_code ';

/** Public card + S32b extras: giveaway label (intentional zero
 *  only), entity attribution, honest stored counters. */
function cardView(row: Row, now: number): Row {
  const base = publicListing(
    row as unknown as ListingDbRow) as unknown as Row;
  const created = typeof row.created_at === 'number'
    && Number.isFinite(row.created_at) ? row.created_at : null;
  const count = (v: unknown): number | null =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
  return {
    ...base,
    entity_id: typeof row.entity_id === 'string' ? row.entity_id : null,
    giveaway_block: giveawayPublicBlock(row),
    card_stats: {
      views: count(row.view_count),
      favorites: count(row.favorite_count),
      age_days: created !== null && created <= now
        ? Math.floor((now - created) / DAY_MS) : null,
      response: null,
    },
  };
}

const ENTITY_SELECT =
  'SELECT e.*, ' +
  '(SELECT COUNT(*) FROM seller_entity_members m ' +
  " WHERE m.entity_id = e.id AND m.status = 'active') + 1 " +
  'AS member_count, ' +
  '(SELECT COUNT(*) FROM listings l JOIN users u ON u.id = l.seller_id ' +
  ' WHERE l.entity_id = e.id AND l.country_code = e.country_code ' +
  " AND l.status = 'active' AND l.deleted_at IS NULL " +
  ' AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
  " AND u.status = 'active' AND u.deleted_at IS NULL) " +
  'AS listing_count FROM seller_entities e ';
const entityView = (row: Row): Row => entityPublicView(row, {
  member_count: typeof row.member_count === 'number'
    ? row.member_count : 0,
  listing_count: typeof row.listing_count === 'number'
    ? row.listing_count : 0,
});
const entityNotFound = (): Response =>
  errorJson(404, 'الكيان غير موجود في دولتك', 'entity_not_found');

async function loadEntity(
  db: D1Database, country: string, idOrSlug: string,
  opts: { publicOnly?: boolean } = {},
): Promise<Row | null> {
  const row = await db.prepare(
    ENTITY_SELECT +
    'JOIN users o ON o.id = e.owner_id ' +
    'WHERE e.country_code = ? AND (e.id = ? OR e.slug = ?) ' +
    (opts.publicOnly
      ? "AND e.status = 'active' AND o.status = 'active' " +
        'AND o.deleted_at IS NULL '
      : "AND e.status <> 'deleted' ") +
    'LIMIT 1',
  ).bind(Date.now(), country, idOrSlug, idOrSlug)
    .first<Row>() as Row | null;
  return isObj(row) && typeof row.id === 'string' ? row : null;
}

/** owner | manager | member | null for an actor on an entity. */
async function entityRole(
  db: D1Database, entity: Row, userId: string,
): Promise<string | null> {
  if (entity.owner_id === userId) return 'owner';
  const row = await db.prepare(
    'SELECT role FROM seller_entity_members WHERE entity_id = ? ' +
    "AND user_id = ? AND status = 'active'",
  ).bind(entity.id, userId).first<Row>() as Row | null;
  return isObj(row) && typeof row.role === 'string' ? row.role : null;
}

const auditStmt = (
  db: D1Database, entityId: string, actorId: string,
  action: string, meta: Row, now: number,
) => db.prepare(
  'INSERT INTO seller_entity_audit ' +
  '(id, entity_id, actor_id, action, meta_json, created_at) ' +
  'VALUES (?, ?, ?, ?, ?, ?)',
).bind(crypto.randomUUID(), entityId, actorId, action,
  JSON.stringify(meta).slice(0, 2000), now);

async function blockedEitherWay(
  db: D1Database, country: string, a: string, b: string,
): Promise<boolean> {
  const row = await db.prepare(
    'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
    '((blocker_id = ? AND blocked_id = ?) OR ' +
    '(blocker_id = ? AND blocked_id = ?)) LIMIT 1',
  ).bind(country, a, b, b, a).first<Row>() as Row | null;
  return isObj(row);
}

// --- entities: directory / mine / page --------------------------------
async function listEntities(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const scope = publicScope(request, env, url);
  if ('error' in scope) return scope.error;
  const kind = url.searchParams.get('kind');
  if (kind !== null && kind !== '' && !ENTITY_KINDS.includes(kind)) {
    return errorJson(422, 'kind غير صحيح', 'entity_kind_invalid');
  }
  const city = (url.searchParams.get('city') ?? '').trim().slice(0, 80);
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 80);
  const rawLimit = Number(url.searchParams.get('limit'));
  const limit = Number.isInteger(rawLimit) && rawLimit > 0
    ? Math.min(rawLimit, 50) : 20;
  const rawOffset = url.searchParams.get('offset');
  const offset = rawOffset === null || rawOffset === '' ? 0
    : Number(rawOffset);
  if (!Number.isInteger(offset) || offset < 0 || offset > 100000) {
    return errorJson(422, 'pagination_invalid', 'pagination_invalid');
  }
  const sort = url.searchParams.get('sort') || 'newest';
  const order = {
    newest: 'e.created_at DESC, e.id DESC',
    oldest: 'e.created_at ASC, e.id ASC',
    name: 'lower(e.name) ASC, e.id ASC',
    listings: 'listing_count DESC, e.created_at DESC, e.id DESC',
  }[sort];
  if (!order) {
    return errorJson(422, 'sort_invalid', 'sort_invalid');
  }
  const where = ["e.country_code = ?", "e.status = 'active'",
    "o.status = 'active'", 'o.deleted_at IS NULL'];
  const binds: unknown[] = [Date.now(), scope.country];
  if (kind) { where.push('e.kind = ?'); binds.push(kind); }
  if (city) { where.push('e.city = ?'); binds.push(city); }
  if (q) {
    where.push('instr(lower(e.name), lower(?)) > 0');
    binds.push(q);
  }
  const totalRow = await scope.db.prepare(
    'SELECT COUNT(*) AS n FROM seller_entities e ' +
    'JOIN users o ON o.id = e.owner_id WHERE ' +
    where.join(' AND '),
  ).bind(...binds.slice(1)).first<Row>() as Row | null;
  const total = isObj(totalRow) && typeof totalRow.n === 'number'
    ? totalRow.n : 0;
  const found: unknown = await scope.db.prepare(
    ENTITY_SELECT + 'JOIN users o ON o.id = e.owner_id WHERE ' +
    where.join(' AND ') + ` ORDER BY ${order} LIMIT ? OFFSET ?`,
  ).bind(...binds, limit, offset).all();
  const items = rowsOf(found)
    .filter((r) => r.country_code === scope.country)
    .map(entityView);
  return json({
    items, total, limit, offset,
    has_more: offset + items.length < total,
    country_code: scope.country, free: true,
  }, 200, publicCacheHeaders(scope.country, scope.explicit));
}

async function myEntities(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/seller-entities/mine');
  if (!isActor(actor)) return actor.error;
  const guard = guardQuery(actor, url);
  if (guard) return guard;
  const country = actor.user.country_code;
  const now = Date.now();
  const rawJoinedLimit = Number(url.searchParams.get('joined_limit'));
  const joinedLimit = Number.isInteger(rawJoinedLimit) && rawJoinedLimit > 0
    ? Math.min(rawJoinedLimit, 50) : 50;
  const rawJoinedOffset = url.searchParams.get('joined_offset');
  const joinedOffset = rawJoinedOffset === null || rawJoinedOffset === ''
    ? 0 : Number(rawJoinedOffset);
  if (!Number.isInteger(joinedOffset) || joinedOffset < 0
      || joinedOffset > 100000) {
    return errorJson(422, 'pagination_invalid', 'pagination_invalid');
  }
  const ownedRes: unknown = await actor.db.prepare(
    ENTITY_SELECT +
    "WHERE e.owner_id = ? AND e.country_code = ? AND e.status <> 'deleted' " +
    'ORDER BY e.created_at DESC LIMIT 50',
  ).bind(now, actor.user.id, country).all();
  const joinedRes: unknown = await actor.db.prepare(
    ENTITY_SELECT +
    'JOIN seller_entity_members mm ON mm.entity_id = e.id ' +
    "AND mm.user_id = ? AND mm.status IN ('active', 'invited') " +
    "WHERE e.country_code = ? AND e.status <> 'deleted' " +
    'ORDER BY e.created_at DESC LIMIT ? OFFSET ?',
  ).bind(now, actor.user.id, country, joinedLimit, joinedOffset).all();
  const joinedTotalRes = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM seller_entities e ' +
    'JOIN seller_entity_members mm ON mm.entity_id = e.id ' +
    "AND mm.user_id = ? AND mm.status IN ('active', 'invited') " +
    "WHERE e.country_code = ? AND e.status <> 'deleted'",
  ).bind(actor.user.id, country).first<{ n: number }>();
  const joinedRows = rowsOf(joinedRes);
  // my_role/my_status ride a second bounded read keyed by entity id.
  const mine = new Map<string, Row>();
  if (joinedRows.length) {
    const ids = joinedRows.map((r) => String(r.id)).slice(0, 50);
    const marks = ids.map(() => '?').join(', ');
    const memRes: unknown = await actor.db.prepare(
      'SELECT entity_id, role, status FROM seller_entity_members ' +
      `WHERE user_id = ? AND entity_id IN (${marks})`,
    ).bind(actor.user.id, ...ids).all();
    for (const m of rowsOf(memRes)) {
      if (typeof m.entity_id === 'string') mine.set(m.entity_id, m);
    }
  }
  return jsonNoStore({
    owned: rowsOf(ownedRes).map(entityView),
    joined: joinedRows.map((r) => ({
      ...entityView(r),
      my_role: mine.get(String(r.id))?.role ?? null,
      my_status: mine.get(String(r.id))?.status ?? null,
    })),
    joined_total: joinedTotalRes?.n ?? joinedRows.length,
    joined_limit: joinedLimit,
    joined_offset: joinedOffset,
    joined_has_more: joinedOffset + joinedRows.length
      < (joinedTotalRes?.n ?? joinedRows.length),
    country_code: country,
    free: true,
  });
}

const ENTITY_ERROR_AR: Record<string, string> = {
  entity_free_only: 'الكيان مجاني بلا اشتراك أو رسوم',
  entity_kind_invalid: 'نوع الكيان غير صحيح',
  entity_name_required: 'اسم الكيان مطلوب',
  entity_category_invalid: 'فئة غير موجودة في دولتك',
  entity_categories_too_many: 'فئات كثيرة جدًا',
  entity_invalid: 'بيانات الكيان غير صحيحة',
};

/** Category declarations are checked against this country's real
 *  taxonomy (fail closed), never trusted from the client. Returns
 *  null when no categories were declared (nothing to check). */
async function categoryKeysFor(
  db: D1Database, country: string, categories: unknown,
): Promise<Set<string> | null> {
  if (!Array.isArray(categories) || !categories.length) return null;
  const wanted = [...new Set(categories
    .filter((c): c is string => typeof c === 'string')
    .map((c) => c.trim().toLowerCase()).filter(Boolean))].slice(0, 32);
  const keys = new Set<string>();
  if (wanted.length) {
    const marks = wanted.map(() => '?').join(', ');
    const found: unknown = await db.prepare(
      'SELECT slug FROM categories WHERE country_code = ? ' +
      `AND is_active = 1 AND slug IN (${marks})`,
    ).bind(country, ...wanted).all();
    for (const r of rowsOf(found)) {
      if (typeof r.slug === 'string') keys.add(r.slug);
    }
  }
  return keys;
}

const entityTextBlocked = (name: string, description: string): boolean =>
  [...detectContentFlags(name), ...detectContentFlags(description)]
    .some((f) => f === 'offsite_contact' || f === 'external_link'
      || f === 'bank_request' || f.startsWith('banned_word:'));

async function createEntity(
  request: Request, env: Env,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/seller-entities');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = guardBody(actor, body);
  if (guard) return guard;
  const country = actor.user.country_code;
  const validated = validateEntity(body,
    await categoryKeysFor(actor.db, country, body.categories));
  if (!validated.ok) {
    return errorJson(422,
      ENTITY_ERROR_AR[validated.code] ?? validated.code, validated.code);
  }
  const { fields } = validated;
  if (entityTextBlocked(fields.name, fields.description)) {
    return errorJson(422,
      'نص الكيان يحتوي محتوى غير مسموح أو بيانات تواصل',
      'entity_text_not_allowed');
  }
  const ownedRow = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM seller_entities WHERE owner_id = ? ' +
    "AND country_code = ? AND status <> 'deleted'",
  ).bind(actor.user.id, country).first<Row>() as Row | null;
  const owned = isObj(ownedRow) && typeof ownedRow.n === 'number'
    ? ownedRow.n : 0;
  if (owned >= ENTITY_MAX_PER_USER) {
    return errorJson(429, 'وصلت إلى حد الكيانات في دولتك',
      'entity_cap_reached');
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  let slug = entitySlug(fields.name);
  if (!slug || RESERVED_SLUGS.has(slug)) {
    slug = `entity-${actor.user.id.slice(0, 8)}`;
  }
  const clash = await actor.db.prepare(
    'SELECT id FROM seller_entities WHERE country_code = ? AND slug = ?',
  ).bind(country, slug).first<Row>() as Row | null;
  if (isObj(clash)) slug = `${slug.slice(0, 71)}-${actor.user.id.slice(0, 8)}`;
  const insert = (slugValue: string) => actor.db.batch([
    actor.db.prepare(
      'INSERT INTO seller_entities (id, country_code, owner_id, kind, ' +
      'name, slug, description, city, categories_json, status, ' +
      'created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ' +
      "'active', ?, ?)",
    ).bind(id, country, actor.user.id, fields.kind, fields.name,
      slugValue, fields.description, fields.city,
      JSON.stringify(fields.categories), now, now),
    auditStmt(actor.db, id, actor.user.id, 'entity_created',
      { kind: fields.kind }, now),
  ]);
  try {
    await insert(slug);
  } catch (err) {
    if (!isUnique(err)) throw err;
    slug = `${slug.slice(0, 71)}-${id.slice(0, 8)}`;
    await insert(slug);
  }
  return jsonNoStore(entityPublicView({
    id, slug, kind: fields.kind, name: fields.name,
    description: fields.description, city: fields.city,
    categories: fields.categories, country_code: country,
    owner_id: actor.user.id, status: 'active', created_at: now,
  }, { member_count: 1, listing_count: 0 }), 201);
}

async function entityPage(
  request: Request, env: Env, url: URL, idOrSlug: string,
): Promise<Response> {
  const scope = publicScope(request, env, url);
  if ('error' in scope) return scope.error;
  // A paused entity leaves the public directory, but its owner and
  // active members must still open it — otherwise pausing is a
  // one-way lockout (the resume button lives on this very page).
  // Everyone else keeps the indistinguishable public 404.
  let entity = await loadEntity(scope.db, scope.country, idOrSlug,
    { publicOnly: true });
  let memberView = false;
  if (!entity) {
    const candidate = await loadEntity(scope.db, scope.country, idOrSlug);
    if (candidate && candidate.status === 'paused') {
      const viewer = await optionalActor(request, env).catch(() => null);
      if (viewer && viewer.user.country_code === scope.country &&
          await entityRole(scope.db, candidate, viewer.user.id)) {
        entity = candidate;
        memberView = true;
      }
    }
  }
  if (!entity) return entityNotFound();
  const rawListingsLimit = Number(
    url.searchParams.get('listings_limit') ?? 20);
  const listingsLimit = Number.isInteger(rawListingsLimit) &&
      rawListingsLimit > 0 ? Math.min(rawListingsLimit, 50) : 20;
  const rawListingsOffset = url.searchParams.get('listings_offset');
  const listingsOffset = rawListingsOffset === null ||
      rawListingsOffset === '' ? 0 : Number(rawListingsOffset);
  if (!Number.isInteger(listingsOffset) || listingsOffset < 0 ||
      listingsOffset > 100000) {
    return errorJson(422, 'pagination_invalid', 'pagination_invalid');
  }
  const now = Date.now();
  const memberRes: unknown = await scope.db.prepare(
    'SELECT m.user_id, m.role, m.joined_at, u.display_name AS name ' +
    'FROM seller_entity_members m JOIN users u ON u.id = m.user_id ' +
    "WHERE m.entity_id = ? AND m.country_code = ? AND m.status = 'active' " +
    "AND u.status = 'active' AND u.deleted_at IS NULL " +
    'ORDER BY m.joined_at ASC LIMIT ?',
  ).bind(entity.id, scope.country, ENTITY_MAX_MEMBERS).all();
  const ownerRow = await scope.db.prepare(
    'SELECT display_name AS name FROM users WHERE id = ? AND country_code = ?',
  ).bind(entity.owner_id, scope.country).first<Row>() as Row | null;
  const members = [
    {
      user_id: entity.owner_id, role: 'owner',
      name: isObj(ownerRow) && typeof ownerRow.name === 'string'
        ? ownerRow.name : null,
    },
    ...rowsOf(memberRes).map((m) => ({
      user_id: m.user_id, role: m.role,
      name: typeof m.name === 'string' ? m.name : null,
    })),
  ];
  const listingRes: unknown = await scope.db.prepare(
    CARD_SELECT + 'WHERE ' + PUBLIC_LISTING + ' AND l.entity_id = ? ' +
    'ORDER BY (l.boosted_until IS NOT NULL AND l.boosted_until > ?) DESC, ' +
    'l.created_at DESC, l.id DESC LIMIT ? OFFSET ?',
  ).bind(scope.country, now, entity.id, now,
    listingsLimit, listingsOffset).all();
  const listings = rowsOf(listingRes)
    .filter((r) => r.country_code === scope.country)
    .map((r) => cardView(r, now));
  const view = entityView(entity);
  const listingsTotal = typeof view.listing_count === 'number'
    ? view.listing_count : listings.length;
  const body = {
    ...view, members, listings,
    listings_total: listingsTotal,
    listings_limit: listingsLimit,
    listings_offset: listingsOffset,
    listings_has_more: listingsOffset + listings.length < listingsTotal,
  };
  // Member view of a paused entity is private: never public-cache it.
  return memberView ? jsonNoStore(body)
    : json(body, 200,
      publicCacheHeaders(scope.country, scope.explicit));
}

// --- entities: patch + audit read --------------------------------------
async function patchEntity(
  request: Request, env: Env, entityRef: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/seller-entities');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = guardBody(actor, body);
  if (guard) return guard;
  const country = actor.user.country_code;
  const entity = await loadEntity(actor.db, country, entityRef);
  if (!entity) return entityNotFound();
  const role = await entityRole(actor.db, entity, actor.user.id);
  if (!entityCan(role, 'edit')) {
    return errorJson(403, 'لا صلاحية لتعديل هذا الكيان',
      'entity_forbidden');
  }
  // Kind is identity, not an editable field; status (pause/resume)
  // is the owner's alone. Paid fields stay refused via validateEntity.
  if (body.kind !== undefined && body.kind !== null
      && String(body.kind).trim().toLowerCase() !== entity.kind) {
    return errorJson(422, 'لا يمكن تغيير نوع الكيان',
      'entity_kind_immutable');
  }
  let status: string | null = null;
  if (body.status !== undefined && body.status !== null) {
    if (body.status !== 'active' && body.status !== 'paused') {
      return errorJson(422, 'حالة الكيان غير صحيحة',
        'entity_status_invalid');
    }
    if (role !== 'owner') {
      return errorJson(403, 'إيقاف الكيان للمالك فقط',
        'entity_status_owner_only');
    }
    status = body.status;
  }
  const currentCategories = (() => {
    try {
      const parsed: unknown = JSON.parse(
        typeof entity.categories_json === 'string'
          ? entity.categories_json : '[]');
      return Array.isArray(parsed)
        ? parsed.filter((c): c is string => typeof c === 'string') : [];
    } catch { return []; }
  })();
  const pick = (key: string, fallback: unknown): unknown =>
    body[key] === undefined || body[key] === null ? fallback : body[key];
  const merged: Row = {
    kind: entity.kind,
    name: pick('name', entity.name),
    description: pick('description', entity.description),
    city: pick('city', entity.city),
    categories: pick('categories', currentCategories),
  };
  // Any paid-plan field in the patch body is refused, not ignored.
  for (const key of Object.keys(body)) {
    if (!(key in merged) && key !== 'status' && key !== 'kind'
        && key !== 'country' && key !== 'country_code' && key !== 'cc') {
      merged[key] = body[key];
    }
  }
  const validated = validateEntity(merged, await categoryKeysFor(
    actor.db, country,
    body.categories === undefined || body.categories === null
      ? null : body.categories));
  if (!validated.ok) {
    return errorJson(422,
      ENTITY_ERROR_AR[validated.code] ?? validated.code, validated.code);
  }
  const { fields } = validated;
  if (entityTextBlocked(fields.name, fields.description)) {
    return errorJson(422,
      'نص الكيان يحتوي محتوى غير مسموح أو بيانات تواصل',
      'entity_text_not_allowed');
  }
  const now = Date.now();
  const changed = ['name', 'description', 'city', 'categories']
    .filter((k) => body[k] !== undefined && body[k] !== null);
  if (status) changed.push('status');
  // Slug deliberately stable across renames: shared links keep working.
  const results: unknown = await actor.db.batch([
    actor.db.prepare(
      'INSERT INTO seller_entity_audit (id, entity_id, actor_id, action, ' +
      'meta_json, created_at) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (' +
      'SELECT 1 FROM seller_entities WHERE id = ? AND country_code = ? ' +
      "AND status <> 'deleted')",
    ).bind(crypto.randomUUID(), entity.id, actor.user.id,
      'entity_updated', JSON.stringify({ fields: changed.sort() }), now,
      entity.id, country),
    actor.db.prepare(
      'UPDATE seller_entities SET name = ?, description = ?, city = ?, ' +
      'categories_json = ?, status = COALESCE(?, status), updated_at = ? ' +
      "WHERE id = ? AND country_code = ? AND status <> 'deleted'",
    ).bind(fields.name, fields.description, fields.city,
      JSON.stringify(fields.categories), status, now, entity.id, country),
  ]);
  const second = Array.isArray(results) ? results[1] : null;
  if (changesOf(second) === 0) return entityNotFound();
  const fresh = await loadEntity(actor.db, country, String(entity.id));
  if (!fresh) return entityNotFound();
  return jsonNoStore({ ...entityView(fresh), my_role: role });
}

async function entityAudit(
  request: Request, env: Env, url: URL, entityRef: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/seller-entities');
  if (!isActor(actor)) return actor.error;
  const guard = guardQuery(actor, url);
  if (guard) return guard;
  const country = actor.user.country_code;
  const entity = await loadEntity(actor.db, country, entityRef);
  if (!entity) return entityNotFound();
  const role = await entityRole(actor.db, entity, actor.user.id);
  if (!entityCan(role, 'audit')) {
    return errorJson(403, 'سجل التدقيق للمالك والمشرفين',
      'entity_audit_forbidden');
  }
  const rawLimit = Number(url.searchParams.get('limit'));
  const limit = Number.isInteger(rawLimit) && rawLimit > 0
    ? Math.min(rawLimit, 100) : 100;
  const rawOffset = url.searchParams.get('offset');
  const offset = rawOffset === null || rawOffset === '' ? 0
    : Number(rawOffset);
  if (!Number.isInteger(offset) || offset < 0 || offset > 100000) {
    return errorJson(422, 'pagination_invalid', 'pagination_invalid');
  }
  const totalRow = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM seller_entity_audit WHERE entity_id = ?',
  ).bind(entity.id).first<Row>() as Row | null;
  const total = isObj(totalRow) && typeof totalRow.n === 'number'
    ? totalRow.n : 0;
  const found: unknown = await actor.db.prepare(
    'SELECT id, entity_id, actor_id, action, meta_json, created_at ' +
    'FROM seller_entity_audit WHERE entity_id = ? ' +
    'ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?',
  ).bind(entity.id, limit, offset).all();
  const items = rowsOf(found).map((r) => {
    let meta: unknown = {};
    try {
      meta = JSON.parse(typeof r.meta_json === 'string' ? r.meta_json : '{}');
    } catch { meta = {}; }
    return {
      id: r.id, entity_id: r.entity_id, actor_id: r.actor_id,
      action: r.action, meta: isObj(meta) ? meta : {},
      created_at: r.created_at,
    };
  });
  return jsonNoStore({
    items, total, limit, offset,
    has_more: offset + items.length < total,
    entity_id: entity.id, country_code: country, free: true,
  });
}

// --- entities: members + attach ---------------------------------------
async function inviteMember(
  request: Request, env: Env, entityRef: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/seller-entities');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = guardBody(actor, body);
  if (guard) return guard;
  const country = actor.user.country_code;
  const entity = await loadEntity(actor.db, country, entityRef);
  if (!entity) return entityNotFound();
  const role = await entityRole(actor.db, entity, actor.user.id);
  if (!entityCan(role, 'invite')) {
    return errorJson(403, 'لا صلاحية لدعوة أعضاء', 'entity_forbidden');
  }
  const targetId = cleanId(body.user_id);
  const memberRole = body.role === undefined ? 'member' : body.role;
  if (!targetId) {
    return errorJson(422, 'معرّف المستخدم مطلوب', 'user_id_invalid');
  }
  if (memberRole !== 'manager' && memberRole !== 'member') {
    return errorJson(422, 'دور العضو غير صحيح', 'entity_role_invalid');
  }
  if (targetId === entity.owner_id) {
    return errorJson(422, 'المالك عضو بالفعل', 'entity_owner_member');
  }
  const target = await actor.db.prepare(
    'SELECT id FROM users WHERE id = ? AND country_code = ? ' +
    "AND status = 'active' AND deleted_at IS NULL",
  ).bind(targetId, country).first<Row>() as Row | null;
  if (!isObj(target)) {
    return errorJson(404, 'المستخدم غير موجود في دولتك',
      'user_not_found_in_country');
  }
  if (await blockedEitherWay(actor.db, country, actor.user.id, targetId)) {
    return errorJson(403, 'لا يمكن دعوة هذا المستخدم', 'user_blocked');
  }
  const countRow = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM seller_entity_members ' +
    "WHERE entity_id = ? AND status IN ('active', 'invited')",
  ).bind(entity.id).first<Row>() as Row | null;
  const count = isObj(countRow) && typeof countRow.n === 'number'
    ? countRow.n : 0;
  if (count >= ENTITY_MAX_MEMBERS) {
    return errorJson(429, 'وصل الكيان إلى حد الأعضاء',
      'entity_member_cap');
  }
  const now = Date.now();
  // Conditional upsert: a declined/removed row is revived, an
  // active/invited row changes nothing (409), races included.
  const results: unknown = await actor.db.batch([
    actor.db.prepare(
      'INSERT INTO seller_entity_members (id, entity_id, country_code, ' +
      'user_id, role, status, invited_by, created_at, updated_at, ' +
      "joined_at) VALUES (?, ?, ?, ?, ?, 'invited', ?, ?, ?, NULL) " +
      'ON CONFLICT(entity_id, user_id) DO UPDATE SET role = excluded.role, ' +
      "status = 'invited', invited_by = excluded.invited_by, " +
      'updated_at = excluded.updated_at, joined_at = NULL ' +
      "WHERE seller_entity_members.status IN ('declined', 'removed')",
    ).bind(crypto.randomUUID(), entity.id, country, targetId,
      memberRole, actor.user.id, now, now),
    actor.db.prepare(
      'INSERT INTO seller_entity_audit (id, entity_id, actor_id, action, ' +
      'meta_json, created_at) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (' +
      'SELECT 1 FROM seller_entity_members WHERE entity_id = ? ' +
      "AND user_id = ? AND status = 'invited' AND invited_by = ? " +
      'AND updated_at = ?)',
    ).bind(crypto.randomUUID(), entity.id, actor.user.id,
      'member_invited',
      JSON.stringify({ user_id: targetId, role: memberRole }), now,
      entity.id, targetId, actor.user.id, now),
  ]);
  const first = Array.isArray(results) ? results[0] : null;
  if (changesOf(first) === 0) {
    return errorJson(409, 'المستخدم عضو أو مدعو بالفعل',
      'entity_member_exists');
  }
  return jsonNoStore({
    ok: true, country_code: country,
    member: { user_id: targetId, role: memberRole, status: 'invited' },
  }, 201);
}

async function respondInvite(
  request: Request, env: Env, entityRef: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/seller-entities');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = guardBody(actor, body);
  if (guard) return guard;
  const action = body.action;
  if (action !== 'accept' && action !== 'decline') {
    return errorJson(422, 'action غير صحيح', 'action_invalid');
  }
  const country = actor.user.country_code;
  const entity = await loadEntity(actor.db, country, entityRef);
  if (!entity) return entityNotFound();
  const now = Date.now();
  const newStatus = action === 'accept' ? 'active' : 'declined';
  const results: unknown = await actor.db.batch([
    actor.db.prepare(
      'INSERT INTO seller_entity_audit (id, entity_id, actor_id, action, ' +
      'meta_json, created_at) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (' +
      'SELECT 1 FROM seller_entity_members WHERE entity_id = ? ' +
      "AND user_id = ? AND status = 'invited')",
    ).bind(crypto.randomUUID(), entity.id, actor.user.id,
      `member_${newStatus}`, '{}', now, entity.id, actor.user.id),
    actor.db.prepare(
      'UPDATE seller_entity_members SET status = ?, updated_at = ?, ' +
      'joined_at = ? WHERE entity_id = ? AND user_id = ? ' +
      "AND status = 'invited'",
    ).bind(newStatus, now, action === 'accept' ? now : null,
      entity.id, actor.user.id),
  ]);
  const second = Array.isArray(results) ? results[1] : null;
  if (changesOf(second) === 0) {
    return errorJson(404, 'لا دعوة معلقة لك في هذا الكيان',
      'entity_invite_not_found');
  }
  return jsonNoStore({ ok: true, status: newStatus, country_code: country });
}

async function removeMember(
  request: Request, env: Env, url: URL,
  entityRef: string, memberUserId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/seller-entities');
  if (!isActor(actor)) return actor.error;
  const guard = guardQuery(actor, url);
  if (guard) return guard;
  const country = actor.user.country_code;
  const entity = await loadEntity(actor.db, country, entityRef);
  if (!entity) return entityNotFound();
  if (memberUserId === entity.owner_id) {
    return errorJson(422, 'لا يمكن إزالة مالك الكيان',
      'entity_owner_remove');
  }
  if (memberUserId !== actor.user.id) {
    const role = await entityRole(actor.db, entity, actor.user.id);
    if (!entityCan(role, 'remove_member')) {
      return errorJson(403, 'لا صلاحية لإزالة الأعضاء',
        'entity_forbidden');
    }
  }
  const now = Date.now();
  const results: unknown = await actor.db.batch([
    actor.db.prepare(
      'INSERT INTO seller_entity_audit (id, entity_id, actor_id, action, ' +
      'meta_json, created_at) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (' +
      'SELECT 1 FROM seller_entity_members WHERE entity_id = ? ' +
      "AND user_id = ? AND status IN ('active', 'invited'))",
    ).bind(crypto.randomUUID(), entity.id, actor.user.id,
      'member_removed', JSON.stringify({ user_id: memberUserId }), now,
      entity.id, memberUserId),
    actor.db.prepare(
      "UPDATE seller_entity_members SET status = 'removed', " +
      'updated_at = ? WHERE entity_id = ? AND user_id = ? ' +
      "AND status IN ('active', 'invited')",
    ).bind(now, entity.id, memberUserId),
    // Detach the removed member's listings from the entity page.
    actor.db.prepare(
      'UPDATE listings SET entity_id = NULL WHERE entity_id = ? ' +
      'AND seller_id = ? AND country_code = ?',
    ).bind(entity.id, memberUserId, country),
  ]);
  const second = Array.isArray(results) ? results[1] : null;
  if (changesOf(second) === 0) {
    return errorJson(404, 'العضو غير موجود', 'entity_member_not_found');
  }
  return jsonNoStore({ ok: true, country_code: country });
}

async function attachListing(
  request: Request, env: Env, url: URL,
  entityRef: string, listingId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/seller-entities');
  if (!isActor(actor)) return actor.error;
  const guard = guardQuery(actor, url);
  if (guard) return guard;
  const country = actor.user.country_code;
  const entity = await loadEntity(actor.db, country, entityRef);
  if (!entity) return entityNotFound();
  const role = await entityRole(actor.db, entity, actor.user.id);
  if (!entityCan(role, 'attach')) {
    return errorJson(403, 'لست عضوًا نشطًا في هذا الكيان',
      'entity_forbidden');
  }
  const now = Date.now();
  const results: unknown = await actor.db.batch([
    actor.db.prepare(
      'INSERT INTO seller_entity_audit (id, entity_id, actor_id, action, ' +
      'meta_json, created_at) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (' +
      'SELECT 1 FROM listings WHERE id = ? AND seller_id = ? ' +
      'AND country_code = ? AND deleted_at IS NULL)',
    ).bind(crypto.randomUUID(), entity.id, actor.user.id,
      'listing_attached', JSON.stringify({ listing_id: listingId }), now,
      listingId, actor.user.id, country),
    actor.db.prepare(
      'UPDATE listings SET entity_id = ? WHERE id = ? AND seller_id = ? ' +
      'AND country_code = ? AND deleted_at IS NULL',
    ).bind(entity.id, listingId, actor.user.id, country),
  ]);
  const second = Array.isArray(results) ? results[1] : null;
  if (changesOf(second) === 0) {
    return errorJson(404, 'الإعلان غير موجود في دولتك',
      'listing_not_found');
  }
  return jsonNoStore({
    ok: true, entity_id: entity.id, listing_id: listingId,
    country_code: country,
  });
}

async function detachListing(
  request: Request, env: Env, url: URL,
  entityRef: string, listingId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/seller-entities');
  if (!isActor(actor)) return actor.error;
  const guard = guardQuery(actor, url);
  if (guard) return guard;
  const country = actor.user.country_code;
  const entity = await loadEntity(actor.db, country, entityRef);
  if (!entity) return entityNotFound();
  const listing = await actor.db.prepare(
    'SELECT seller_id FROM listings WHERE id = ? AND entity_id = ? ' +
    'AND country_code = ? AND deleted_at IS NULL LIMIT 1',
  ).bind(listingId, entity.id, country).first<Row>() as Row | null;
  if (!isObj(listing)) {
    return errorJson(404, 'الإعلان غير مرتبط بهذا الكيان',
      'entity_listing_not_attached');
  }
  // The listing owner may always detach their own listing; the
  // entity owner/manager may detach any listing from their page.
  if (listing.seller_id !== actor.user.id) {
    const role = await entityRole(actor.db, entity, actor.user.id);
    if (!entityCan(role, 'remove_member')) {
      return errorJson(403, 'لا صلاحية لفصل هذا الإعلان',
        'entity_forbidden');
    }
  }
  const now = Date.now();
  const results: unknown = await actor.db.batch([
    actor.db.prepare(
      'INSERT INTO seller_entity_audit (id, entity_id, actor_id, action, ' +
      'meta_json, created_at) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (' +
      'SELECT 1 FROM listings WHERE id = ? AND entity_id = ? ' +
      'AND country_code = ? AND deleted_at IS NULL)',
    ).bind(crypto.randomUUID(), entity.id, actor.user.id,
      'listing_detached', JSON.stringify({ listing_id: listingId }), now,
      listingId, entity.id, country),
    actor.db.prepare(
      'UPDATE listings SET entity_id = NULL WHERE id = ? ' +
      'AND entity_id = ? AND country_code = ? AND deleted_at IS NULL',
    ).bind(listingId, entity.id, country),
  ]);
  const second = Array.isArray(results) ? results[1] : null;
  if (changesOf(second) === 0) {
    return errorJson(404, 'الإعلان غير مرتبط بهذا الكيان',
      'entity_listing_not_attached');
  }
  return jsonNoStore({
    ok: true, entity_id: entity.id, listing_id: listingId,
    country_code: country, free: true,
  });
}

// --- free / giveaway section + claim -----------------------------------
async function freeSection(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const scope = publicScope(request, env, url);
  if ('error' in scope) return scope.error;
  const kind = url.searchParams.get('kind');
  if (kind !== null && kind !== '' && !GIVEAWAY_KINDS.includes(kind)) {
    return errorJson(422, 'kind غير صحيح', 'giveaway_kind_invalid');
  }
  const city = (url.searchParams.get('city') ?? '').trim().slice(0, 80);
  const category = (url.searchParams.get('category') ?? '')
    .trim().toLowerCase().slice(0, 80);
  const rawLimit = Number(url.searchParams.get('limit'));
  const limit = Number.isInteger(rawLimit) && rawLimit > 0
    ? Math.min(rawLimit, 20) : 20;
  const rawSkip = Number(url.searchParams.get('skip'));
  const skip = Number.isInteger(rawSkip) && rawSkip > 0
    ? Math.min(rawSkip, 100000) : 0;
  const now = Date.now();
  // Intentional labelled zero only: free price type + zero minor.
  // A legacy symbolic/missing price never enters the section.
  const baseWhere = [PUBLIC_LISTING, "l.price_type = 'free'",
    'COALESCE(l.price_minor, 0) = 0'];
  const baseBinds: unknown[] = [scope.country, now];
  if (city) {
    baseWhere.push('(city.name_ar = ? OR city.name_en = ? OR city.slug = ?)');
    baseBinds.push(city, city, city.toLowerCase());
  }
  if (category) {
    baseWhere.push(
      '(c.slug = ? OR EXISTS (SELECT 1 FROM categories p ' +
      'WHERE p.id = c.parent_id AND p.country_code = c.country_code ' +
      'AND p.slug = ?))');
    baseBinds.push(category, category);
  }
  const facetRes: unknown = await scope.db.prepare(
    'SELECT l.giveaway_kind AS kind, COUNT(*) AS n FROM listings l ' +
    'JOIN users u ON u.id = l.seller_id ' +
    'LEFT JOIN categories c ON c.id = l.category_id ' +
    'AND c.country_code = l.country_code ' +
    'LEFT JOIN locations city ON city.id = l.city_id ' +
    'AND city.country_code = l.country_code WHERE ' +
    baseWhere.join(' AND ') +
    " AND l.giveaway_state = 'available' " +
    'AND l.giveaway_kind IS NOT NULL GROUP BY l.giveaway_kind',
  ).bind(...baseBinds).all();
  const facets: Record<string, number> = {
    giveaway: 0, reuse: 0, donation: 0,
  };
  for (const r of rowsOf(facetRes)) {
    if (typeof r.kind === 'string' && r.kind in facets
        && typeof r.n === 'number') facets[r.kind] = r.n;
  }
  const where = [...baseWhere];
  const binds = [...baseBinds];
  if (kind) {
    where.push('l.giveaway_kind = ?', "l.giveaway_state = 'available'");
    binds.push(kind);
  }
  const totalRow = await scope.db.prepare(
    'SELECT COUNT(*) AS n FROM listings l ' +
    'JOIN users u ON u.id = l.seller_id ' +
    'LEFT JOIN categories c ON c.id = l.category_id ' +
    'AND c.country_code = l.country_code ' +
    'LEFT JOIN locations city ON city.id = l.city_id ' +
    'AND city.country_code = l.country_code WHERE ' +
    where.join(' AND '),
  ).bind(...binds).first<Row>() as Row | null;
  const total = isObj(totalRow) && typeof totalRow.n === 'number'
    ? totalRow.n : 0;
  const found: unknown = await scope.db.prepare(
    CARD_SELECT + 'WHERE ' + where.join(' AND ') +
    ' ORDER BY l.created_at DESC, l.id DESC LIMIT ? OFFSET ?',
  ).bind(...binds, limit, skip).all();
  const items = rowsOf(found)
    .filter((r) => r.country_code === scope.country)
    .map((r) => cardView(r, now));
  return json({
    items, total, facets, country_code: scope.country, free: true,
    note_ar: 'كل ما هنا بسعر صفر مقصود وموسوم — لا دفع ولا رسوم، ' +
      'والاستلام بالاتفاق المباشر',
  }, 200, publicCacheHeaders(scope.country, scope.explicit));
}

/** Best-effort transactional notification for a claim transition.
 *  Inbox row + push via phase6 (prefs/mutes honored there); a
 *  notification failure never rolls back the decision itself. */
async function notifyGiveaway(
  env: Env, db: D1Database, country: string, userId: string,
  kind: string, claim: Row,
): Promise<void> {
  try {
    const { notifyUser } = await import('./phase6-notifications.ts');
    await notifyUser(env, db, {
      userId, country, kind, category: 'transactional',
      params: {
        title: typeof claim.listing_title === 'string'
          ? claim.listing_title.slice(0, 120) : '',
        claim_id: String(claim.id ?? ''),
        listing_id: String(claim.listing_id ?? ''),
      },
      deepLink: '/free',
      dedupeKey: `giveaway:${String(claim.id ?? '')}:${kind}`,
    });
  } catch { /* decision already landed; notification is best-effort */ }
}

/** audit_log row for a claim decision, conditional on the claim
 *  having reached `status` (so a lost race writes no false audit). */
const claimAuditStmt = (
  db: D1Database, country: string, actorId: string, action: string,
  claim: Row, status: string, now: number,
) => db.prepare(
  'INSERT INTO audit_log (id, country_code, actor_id, actor_kind, action, ' +
  'target_type, target_id, details_json, created_at) ' +
  'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (' +
  'SELECT 1 FROM giveaway_claims WHERE id = ? AND status = ? ' +
  'AND decided_at = ?)',
).bind(crypto.randomUUID(), country, actorId, 'user', action,
  'giveaway_claim', String(claim.id),
  JSON.stringify({
    listing_id: claim.listing_id, giver_id: claim.giver_id,
    claimer_id: claim.claimer_id, free: true,
  }).slice(0, 2000), now, claim.id, status, now);

const claimView = (row: Row, viewerId: string): Row => ({
  id: row.id,
  listing_id: row.listing_id,
  listing_title: typeof row.listing_title === 'string'
    ? row.listing_title : '',
  giver_id: row.giver_id,
  claimer_id: row.claimer_id,
  country_code: row.country_code,
  status: row.status,
  pledge_no_resale: row.pledge_no_resale === 1
    || row.pledge_no_resale === true,
  message: typeof row.message === 'string' ? row.message : null,
  created_at: row.created_at,
  decided_at: row.decided_at ?? null,
  role: row.giver_id === viewerId ? 'giver' : 'claimer',
  free: true,
});

async function claimGiveaway(
  request: Request, env: Env, listingId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/listings');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = guardBody(actor, body);
  if (guard) return guard;
  if (body.pledge_no_resale !== true) {
    return errorJson(422, 'التعهد بعدم إعادة البيع مطلوب لطلب العطاء',
      'giveaway_pledge_required');
  }
  const messageRaw = body.message;
  if (messageRaw !== undefined && messageRaw !== null
      && (typeof messageRaw !== 'string' || messageRaw.length > 500)) {
    return errorJson(422, 'رسالة الطلب طويلة جدًا', 'message_invalid');
  }
  const country = actor.user.country_code;
  const now = Date.now();
  const listing = await actor.db.prepare(
    'SELECT l.id, l.seller_id, l.title, l.giveaway_kind, ' +
    'l.giveaway_state FROM listings l JOIN users u ON u.id = l.seller_id ' +
    'WHERE ' + PUBLIC_LISTING + ' AND l.id = ? ' +
    "AND l.price_type = 'free' AND COALESCE(l.price_minor, 0) = 0 " +
    'AND l.giveaway_kind IS NOT NULL LIMIT 1',
  ).bind(country, now, listingId).first<Row>() as Row | null;
  if (!isObj(listing)) {
    return errorJson(404, 'إعلان العطاء غير موجود في دولتك',
      'giveaway_not_found');
  }
  if (listing.giveaway_state !== 'available') {
    return errorJson(409, 'هذا العطاء لم يعد متاحًا',
      'giveaway_not_available');
  }
  if (listing.seller_id === actor.user.id) {
    return errorJson(422, 'لا يمكنك طلب عطائك', 'giveaway_own_claim');
  }
  if (await blockedEitherWay(actor.db, country, actor.user.id,
      String(listing.seller_id))) {
    return errorJson(403, 'لا يمكن التواصل مع هذا المستخدم',
      'user_blocked');
  }
  const acceptedRow = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM giveaway_claims WHERE claimer_id = ? ' +
    "AND country_code = ? AND status = 'accepted' AND decided_at >= ?",
  ).bind(actor.user.id, country, now - 30 * DAY_MS)
    .first<Row>() as Row | null;
  const accepted = isObj(acceptedRow) && typeof acceptedRow.n === 'number'
    ? acceptedRow.n : 0;
  if (accepted >= GIVEAWAY_MAX_CLAIMS_PER_MONTH) {
    return errorJson(429, 'وصلت إلى حد استلام العطاء الشهري',
      'giveaway_claim_cap');
  }
  const message = typeof messageRaw === 'string' && messageRaw.trim()
    ? maskContactInfo(messageRaw.trim()).slice(0, 500) : null;
  const row = {
    id: crypto.randomUUID(),
    listing_id: listingId,
    listing_title: typeof listing.title === 'string'
      ? listing.title.slice(0, 120) : '',
    giver_id: String(listing.seller_id),
    claimer_id: actor.user.id,
    country_code: country,
    status: 'pending',
    pledge_no_resale: true,
    message,
    created_at: now,
    decided_at: null,
  };
  try {
    await actor.db.prepare(
      'INSERT INTO giveaway_claims (id, country_code, listing_id, ' +
      'listing_title, giver_id, claimer_id, status, pledge_no_resale, ' +
      "message, created_at, decided_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', " +
      '1, ?, ?, NULL)',
    ).bind(row.id, country, row.listing_id, row.listing_title,
      row.giver_id, row.claimer_id, row.message, now).run();
  } catch (err) {
    if (isUnique(err)) {
      return errorJson(409, 'لديك طلب معلّق على هذا العطاء',
        'giveaway_claim_pending');
    }
    throw err;
  }
  await notifyGiveaway(env, actor.db, country, row.giver_id,
    'giveaway_claim_received', row);
  return jsonNoStore(row, 201);
}

// --- giveaway claims: mine + decide -------------------------------------
const CLAIM_STATUSES = ['pending', 'accepted', 'declined', 'cancelled'];

async function myGiveawayClaims(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/giveaway/claims/mine');
  if (!isActor(actor)) return actor.error;
  const guard = guardQuery(actor, url);
  if (guard) return guard;
  const country = actor.user.country_code;
  const status = url.searchParams.get('status');
  if (status !== null && status !== '' && !CLAIM_STATUSES.includes(status)) {
    return errorJson(422, 'حالة الطلب غير صحيحة', 'claim_status_invalid');
  }
  const roleFilter = url.searchParams.get('role');
  if (roleFilter !== null && roleFilter !== ''
      && roleFilter !== 'giver' && roleFilter !== 'claimer') {
    return errorJson(422, 'دور الطلب غير صحيح', 'claim_role_invalid');
  }
  const rawLimit = Number(url.searchParams.get('limit'));
  const limit = Number.isInteger(rawLimit) && rawLimit > 0
    ? Math.min(rawLimit, 100) : 100;
  const where = ['country_code = ?'];
  const binds: unknown[] = [country];
  if (roleFilter === 'giver') {
    where.push('giver_id = ?'); binds.push(actor.user.id);
  } else if (roleFilter === 'claimer') {
    where.push('claimer_id = ?'); binds.push(actor.user.id);
  } else {
    where.push('(giver_id = ? OR claimer_id = ?)');
    binds.push(actor.user.id, actor.user.id);
  }
  if (status) { where.push('status = ?'); binds.push(status); }
  const found: unknown = await actor.db.prepare(
    'SELECT id, listing_id, listing_title, giver_id, claimer_id, ' +
    'country_code, status, pledge_no_resale, message, created_at, ' +
    'decided_at FROM giveaway_claims WHERE ' + where.join(' AND ') +
    ' ORDER BY created_at DESC, id DESC LIMIT ?',
  ).bind(...binds, limit).all();
  const now = Date.now();
  const acceptedRow = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM giveaway_claims WHERE claimer_id = ? ' +
    "AND country_code = ? AND status = 'accepted' AND decided_at >= ?",
  ).bind(actor.user.id, country, now - 30 * DAY_MS)
    .first<Row>() as Row | null;
  return jsonNoStore({
    items: rowsOf(found)
      .filter((r) => r.country_code === country)
      .map((r) => claimView(r, actor.user.id)),
    country_code: country,
    free: true,
    accepted_last_30d: isObj(acceptedRow)
      && typeof acceptedRow.n === 'number' ? acceptedRow.n : 0,
    accepted_cap_30d: GIVEAWAY_MAX_CLAIMS_PER_MONTH,
  });
}

async function decideGiveawayClaim(
  request: Request, env: Env, claimId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/giveaway/claims/mine');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = guardBody(actor, body);
  if (guard) return guard;
  const action = body.action;
  if (action !== 'accept' && action !== 'decline' && action !== 'cancel') {
    return errorJson(422, 'action غير صحيح', 'action_invalid');
  }
  const country = actor.user.country_code;
  const claim = await actor.db.prepare(
    'SELECT id, listing_id, listing_title, giver_id, claimer_id, ' +
    'country_code, status, pledge_no_resale, message, created_at, ' +
    'decided_at FROM giveaway_claims WHERE id = ? AND country_code = ? ' +
    'LIMIT 1',
  ).bind(claimId, country).first<Row>() as Row | null;
  // A stranger (or a foreign-country claim) learns nothing: 404.
  if (!isObj(claim)
      || (claim.giver_id !== actor.user.id
        && claim.claimer_id !== actor.user.id)) {
    return errorJson(404, 'الطلب غير موجود', 'giveaway_claim_not_found');
  }
  if (action === 'cancel' && claim.claimer_id !== actor.user.id) {
    return errorJson(403, 'إلغاء الطلب للمستلم فقط — المعطي يرفض الطلب',
      'giveaway_cancel_claimer_only');
  }
  if (action !== 'cancel' && claim.giver_id !== actor.user.id) {
    return errorJson(403, 'حسم الطلب للمعطي فقط',
      'giveaway_decide_giver_only');
  }
  if (claim.status !== 'pending') {
    return errorJson(409, 'حُسم هذا الطلب بالفعل',
      'giveaway_claim_decided', { status: claim.status });
  }
  const now = Date.now();

  if (action === 'decline' || action === 'cancel') {
    const newStatus = action === 'decline' ? 'declined' : 'cancelled';
    const results: unknown = await actor.db.batch([
      actor.db.prepare(
        'UPDATE giveaway_claims SET status = ?, decided_at = ? ' +
        "WHERE id = ? AND country_code = ? AND status = 'pending'",
      ).bind(newStatus, now, claimId, country),
      claimAuditStmt(actor.db, country, actor.user.id,
        `giveaway_claim_${newStatus}`, claim, newStatus, now),
    ]);
    const first = Array.isArray(results) ? results[0] : null;
    if (changesOf(first) === 0) {
      return errorJson(409, 'حُسم هذا الطلب بالفعل',
        'giveaway_claim_decided');
    }
    await notifyGiveaway(env, actor.db, country,
      String(action === 'decline' ? claim.claimer_id : claim.giver_id),
      `giveaway_claim_${newStatus}`, claim);
    return jsonNoStore({
      ok: true, status: newStatus, claim_id: claimId,
      listing_id: claim.listing_id, country_code: country, free: true,
    });
  }

  // Accept: re-check the recipient cap at decision time (claims made
  // before the cap filled must not all be acceptable), and the
  // blocked-pair rule, before anything changes.
  const acceptedRow = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM giveaway_claims WHERE claimer_id = ? ' +
    "AND country_code = ? AND status = 'accepted' AND decided_at >= ?",
  ).bind(claim.claimer_id, country, now - 30 * DAY_MS)
    .first<Row>() as Row | null;
  const accepted = isObj(acceptedRow) && typeof acceptedRow.n === 'number'
    ? acceptedRow.n : 0;
  if (accepted >= GIVEAWAY_MAX_CLAIMS_PER_MONTH) {
    return errorJson(429,
      'وصل المستلم إلى حد استلام العطاء الشهري — الطلب ما زال معلّقًا',
      'giveaway_claim_cap');
  }
  if (await blockedEitherWay(actor.db, country, actor.user.id,
      String(claim.claimer_id))) {
    return errorJson(403, 'لا يمكن التواصل مع هذا المستخدم',
      'user_blocked');
  }
  const othersRes: unknown = await actor.db.prepare(
    'SELECT id, claimer_id FROM giveaway_claims WHERE listing_id = ? ' +
    "AND country_code = ? AND status = 'pending' AND id <> ? " +
    'ORDER BY created_at ASC LIMIT 200',
  ).bind(claim.listing_id, country, claimId).all();
  const others = rowsOf(othersRes);
  // One batch: claim the listing (conditional on still-available),
  // accept this claim only if that landed, decline the rest only if
  // this claim was accepted, audit only on the real transition.
  const results: unknown = await actor.db.batch([
    actor.db.prepare(
      "UPDATE listings SET giveaway_state = 'claimed', " +
      'giveaway_claimed_by = ?, giveaway_claimed_at = ?, ' +
      "status = 'paused', version = version + 1, " +
      'updated_at = ? WHERE id = ? AND seller_id = ? ' +
      'AND country_code = ? AND deleted_at IS NULL ' +
      "AND status = 'active' AND giveaway_state = 'available'",
    ).bind(claim.claimer_id, now, now, claim.listing_id,
      actor.user.id, country),
    actor.db.prepare(
      "UPDATE giveaway_claims SET status = 'accepted', decided_at = ? " +
      "WHERE id = ? AND country_code = ? AND status = 'pending' " +
      'AND EXISTS (SELECT 1 FROM listings WHERE id = ? ' +
      "AND giveaway_state = 'claimed' AND giveaway_claimed_by = ? " +
      'AND giveaway_claimed_at = ?)',
    ).bind(now, claimId, country, claim.listing_id,
      claim.claimer_id, now),
    actor.db.prepare(
      "UPDATE giveaway_claims SET status = 'declined', decided_at = ? " +
      'WHERE listing_id = ? AND country_code = ? ' +
      "AND status = 'pending' AND id <> ? " +
      'AND EXISTS (SELECT 1 FROM giveaway_claims WHERE id = ? ' +
      "AND status = 'accepted' AND decided_at = ?)",
    ).bind(now, claim.listing_id, country, claimId, claimId, now),
    claimAuditStmt(actor.db, country, actor.user.id,
      'giveaway_claim_accepted', claim, 'accepted', now),
  ]);
  const listingRes = Array.isArray(results) ? results[0] : null;
  const claimRes = Array.isArray(results) ? results[1] : null;
  if (changesOf(listingRes) === 0 || changesOf(claimRes) === 0) {
    return errorJson(409, 'هذا العطاء لم يعد متاحًا',
      'giveaway_not_available');
  }
  const declinedRes = Array.isArray(results) ? results[2] : null;
  await notifyGiveaway(env, actor.db, country,
    String(claim.claimer_id), 'giveaway_claim_accepted', claim);
  for (const other of others) {
    if (typeof other.claimer_id === 'string') {
      await notifyGiveaway(env, actor.db, country, other.claimer_id,
        'giveaway_claim_declined', { ...claim, id: other.id });
    }
  }
  return jsonNoStore({
    ok: true, status: 'accepted', claim_id: claimId,
    listing_id: claim.listing_id, country_code: country, free: true,
    declined_others: changesOf(declinedRes),
  });
}

// --- meetup checklist ---------------------------------------------------
const SAFETY_TIPS: ReadonlyArray<readonly [string, string]> = [
  ['meet_public_place', 'قابل الطرف الآخر في مكان عام ومضاء، ويفضل نهارًا'],
  ['bring_companion', 'اصطحب شخصًا معك خاصة عند معاينة سيارة أو سلعة غالية'],
  ['inspect_before_paying', 'عاين السلعة وجرّبها جيدًا قبل دفع أي مبلغ'],
  ['no_advance_transfer', 'لا تحوّل عربونًا أو أي مبلغ لشخص لا تعرفه أبدًا، مهما كان السبب'],
  ['pay_at_public_meeting', 'ادفع فقط عند المقابلة في مكان عام بعد معاينة السلعة'],
  ['platform_intermediary', 'المنصة وسيط لربط الطرفين فقط وليست طرفًا في البيع ولا تستلم أموال الصفقات ولا تتحمّل مسؤولية الصفقات بين المستخدمين'],
  ['keep_chat_in_app', 'أبقِ التواصل داخل المنصة حتى تتم المعاينة'],
  ['verify_documents', 'تحقق من أوراق السلعة (استمارة/فاتورة) ومطابقتها للبائع'],
  ['share_meeting_details', 'أخبر شخصًا تثق به بمكان وموعد المقابلة'],
  ['trust_your_instinct', 'إذا شعرت بعدم الارتياح، ألغِ المقابلة وبلّغ من المنصة'],
];

async function meetupChecklist(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/listings');
  if (!isActor(actor)) return actor.error;
  const guard = guardQuery(actor, url);
  if (guard) return guard;
  const country = actor.user.country_code;
  const listing = await actor.db.prepare(
    'SELECT l.id, COALESCE(p.slug, c.slug) AS category_slug ' +
    'FROM listings l LEFT JOIN categories c ON c.id = l.category_id ' +
    'AND c.country_code = l.country_code ' +
    'LEFT JOIN categories p ON p.id = c.parent_id ' +
    'AND p.country_code = c.country_code ' +
    'WHERE l.id = ? AND l.country_code = ? AND l.deleted_at IS NULL LIMIT 1',
  ).bind(listingId, country).first<Row>() as Row | null;
  if (!isObj(listing)) {
    return errorJson(404, 'الإعلان غير موجود في دولتك',
      'listing_not_found');
  }
  return jsonNoStore({
    listing_id: listingId,
    country_code: country,
    checklist: inspectionTemplate(
      typeof listing.category_slug === 'string'
        ? listing.category_slug : 'generic'),
    meeting_points: meetingPointsPayload(country),
    safety: {
      country_code: country,
      safety_url: '/safety',
      tips: SAFETY_TIPS.map(([code, text_ar]) => ({ code, text_ar })),
    },
  });
}

/** Suggested public place types — not verified places, and no
 *  protection is claimed for any meeting (disclaimer in payload). */
async function meetingPoints(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/viewings/meeting-points');
  if (!isActor(actor)) return actor.error;
  const guard = guardQuery(actor, url);
  if (guard) return guard;
  const country = actor.user.country_code;
  return jsonNoStore({
    ...meetingPointsPayload(country),
    tips: SAFETY_TIPS.map(([code, text_ar]) => ({ code, text_ar })),
    free: true,
  });
}

// --- dispatch -------------------------------------------------------------
async function dispatch(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const rawMethod = request.method.toUpperCase();
  const method = rawMethod === 'HEAD' ? 'GET' : rawMethod;

  if (pathname === '/api/seller-entities') {
    if (!['GET', 'POST'].includes(method)) {
      return methodNotAllowed(['GET', 'POST']);
    }
    return method === 'GET'
      ? listEntities(request, env, url)
      : createEntity(request, env);
  }
  if (pathname === '/api/seller-entities/mine') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return myEntities(request, env, url);
  }
  if (pathname === '/api/free-section') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return freeSection(request, env, url);
  }
  if (pathname === '/api/giveaway/claims/mine') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return myGiveawayClaims(request, env, url);
  }
  if (pathname === '/api/viewings/meeting-points') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return meetingPoints(request, env, url);
  }
  let gm = pathname.match(/^\/api\/giveaway\/claims\/([^/]+)\/decide$/);
  if (gm) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const id = decodeSeg(gm[1]!);
    return id
      ? decideGiveawayClaim(request, env, id)
      : errorJson(404, 'الطلب غير موجود', 'giveaway_claim_not_found');
  }
  let m = pathname.match(
    /^\/api\/seller-entities\/([^/]+)\/members\/me\/respond$/);
  if (m) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const id = decodeSeg(m[1]!);
    return id ? respondInvite(request, env, id) : entityNotFound();
  }
  m = pathname.match(/^\/api\/seller-entities\/([^/]+)\/members\/([^/]+)$/);
  if (m) {
    if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
    const id = decodeSeg(m[1]!);
    const memberId = decodeSeg(m[2]!);
    return id && memberId
      ? removeMember(request, env, url, id, memberId)
      : entityNotFound();
  }
  m = pathname.match(/^\/api\/seller-entities\/([^/]+)\/members$/);
  if (m) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const id = decodeSeg(m[1]!);
    return id ? inviteMember(request, env, id) : entityNotFound();
  }
  m = pathname.match(/^\/api\/seller-entities\/([^/]+)\/audit$/);
  if (m) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = decodeSeg(m[1]!);
    return id ? entityAudit(request, env, url, id) : entityNotFound();
  }
  m = pathname.match(
    /^\/api\/seller-entities\/([^/]+)\/listings\/([^/]+)$/);
  if (m) {
    if (!['POST', 'DELETE'].includes(method)) {
      return methodNotAllowed(['POST', 'DELETE']);
    }
    const id = decodeSeg(m[1]!);
    const listingId = decodeSeg(m[2]!);
    if (!id || !listingId) return entityNotFound();
    return method === 'POST'
      ? attachListing(request, env, url, id, listingId)
      : detachListing(request, env, url, id, listingId);
  }
  m = pathname.match(/^\/api\/seller-entities\/([^/]+)$/);
  if (m) {
    if (!['GET', 'PATCH'].includes(method)) {
      return methodNotAllowed(['GET', 'PATCH']);
    }
    const id = decodeSeg(m[1]!);
    if (!id) return entityNotFound();
    return method === 'GET'
      ? entityPage(request, env, url, id)
      : patchEntity(request, env, id);
  }
  m = pathname.match(/^\/api\/listings\/([^/]+)\/giveaway\/claim$/);
  if (m) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const id = decodeSeg(m[1]!);
    return id
      ? claimGiveaway(request, env, id)
      : errorJson(404, 'إعلان العطاء غير موجود في دولتك',
          'giveaway_not_found');
  }
  m = pathname.match(/^\/api\/listings\/([^/]+)\/meetup-checklist$/);
  if (m) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = decodeSeg(m[1]!);
    return id
      ? meetupChecklist(request, env, url, id)
      : errorJson(404, 'الإعلان غير موجود في دولتك', 'listing_not_found');
  }
  return null;
}

export async function handleS32bRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  try {
    return await dispatch(request, env, url);
  } catch (err) {
    // Pre-0067/0068 D1: honest migration-required, never a fake
    // success. The 'cancelled' status CHECK only exists from 0068.
    if (isMissingSchema(err)) return s32bMigrationRequired();
    if (/check constraint/i.test(
      String((err as Error)?.message ?? err ?? ''))) {
      return s32bMigrationRequired();
    }
    return internalError();
  }
}
