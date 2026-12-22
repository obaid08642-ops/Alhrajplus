// Phase 2 group B routes: listing adjuncts (30 routes).
//   POST   /api/listings/quality-score
//   GET    /api/listings/reconfirm-due
//   GET    /api/listings/trending
//   POST   /api/listings/{id}/shares
//   POST|DELETE /api/listings/{id}/boost, GET .../boost/quote
//   PUT|GET /api/listings/{id}/car-timeline
//   POST   /api/listings/{id}/confirm-availability
//   PUT|GET|DELETE /api/listings/{id}/moving-mode
//   POST|DELETE /api/listings/{id}/possession-challenge (+ /complete)
//   PUT|GET|DELETE /api/listings/{id}/price-drop-schedule (+ pause/resume)
//   GET    /api/listings/{id}/price-position
//   GET|POST|DELETE /api/listings/{id}/price-vote (+ GET /mine)
//   POST   /api/listings/{id}/reconfirm
//   POST   /api/listings/{id}/reserve-request
//   POST   /api/listings/{id}/trade-in
//   POST   /api/listings/{id}/translate
//
// Isolation contract (same as listings/jobs routes): one resolved
// country per request; public surfaces resolve explicit > cf > default
// and foreign-country listings are indistinguishable 404s; private
// surfaces use the ACCOUNT country and a differing client country is
// 409 country_switch_required, never a silent move. Every SQL statement
// carries country_code = ?. Guest calls to auth routes answer 401
// auth_required (sign-in sheet + return to action).
//
// Honest boundaries: boost purchase/quote pricing is Phase 5 coins
// (501, state + ordering only here); translation without a configured
// provider is 501; OCR-required possession without an OCR provider is
// 501. Scores/aggregates come only from real inputs behind their
// honesty gates. Direct classifieds only: reserve/trade-in record
// buyer<->seller intent; no payment, escrow, shipping or guarantee.
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed, notImplemented } from './http.ts';
import {
  dbNotConfigured, isActor, listingNotFound, optionalActor, readBody,
  requireActor, resolveRequestCountry, type Actor,
} from './listings-routes.ts';
import { dbForCountry, filterCountryRows, isSupportedCountry } from './logic.mjs';
import { maskContactInfo } from './jobs.mjs';
import { publicListing, type ListingDbRow } from './listings.mjs';
import {
  POSSESSION_BADGE_DAYS, POSSESSION_CODE_TTL_MINUTES,
  POSSESSION_DAILY_LIMIT, POSSESSION_MAX_ATTEMPTS, RECONFIRM_AFTER_DAYS,
  RECONFIRM_GRACE_DAYS, RESERVE_OPEN_CAP, TRANSLATE_LANGS,
  VOTE_MAX_PER_SELLER_DAY, VOTE_MAX_PER_USER_DAY, VOTE_VALUES,
  boostState, carFingerprint, computePricePosition, iso, majorFromMinor,
  mergeCarTimeline, movingLabel, newPossessionCode, odometerAnomalies,
  possessionPublicBlock, priceDropView, priceVoteAggregate, publicShare,
  qualityScore, reconfirmDue, tradeInDifference, validateCarTimelineInput,
  validateMovingInput, validatePossessionCompleteInput,
  validatePriceDropInput, validateQualityInput, validateReserveInput,
  validateShareInput, validateTradeInInput, validateTranslateInput,
  voteWeight, type CarTimelineEntry, type PriceDropRow, type ShareRow,
} from './groupb.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

interface GroupBListingRow extends ListingDbRow {
  boosted_until: number | null;
  availability_confirmed_at: number | null;
  reconfirm_prompted_at: number | null;
  category_slug: string;
  category_parent_id: string | null;
}

const COLUMNS =
  'l.id, l.country_code, l.seller_id, l.category_id, l.city_id, ' +
  'l.region_id, l.district_id, l.slug, ' +
  'l.title, l.description, l.price_minor, l.currency_code, l.price_type, ' +
  'l.condition, l.status, l.attrs_json, l.lat, l.lng, l.view_count, ' +
  'l.favorite_count, l.comment_count, l.click_count, l.contact_hidden, ' +
  'l.show_phone, l.sort_at, l.published_at, l.renewed_at, l.expires_at, ' +
  'l.created_at, l.updated_at, l.deleted_at, l.version, l.boosted_until, ' +
  'l.availability_confirmed_at, l.reconfirm_prompted_at, ' +
  '(u.phone_e164 IS NOT NULL) AS seller_has_phone, ' +
  'c.slug AS category_slug, c.parent_id AS category_parent_id';
const FROM =
  'FROM listings l JOIN users u ON u.id = l.seller_id ' +
  'JOIN categories c ON c.id = l.category_id ' +
  'AND c.country_code = l.country_code ';

const validationError = (errors: string[]): Response =>
  errorJson(422, 'validation_error', 'validation_error', { errors });

function countrySwitchError(actor: Actor, raw: unknown): Response | null {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return null;
  }
  const cc = String(raw).trim().toUpperCase();
  if (!isSupportedCountry(cc)) {
    return errorJson(400, 'country_unsupported', 'country_unsupported',
      { country: cc });
  }
  if (cc !== actor.user.country_code) {
    return errorJson(409, 'country_switch_required',
      'country_switch_required',
      { country: cc, account_country: actor.user.country_code });
  }
  return null;
}

/** Strict integer query param: absent -> fallback, garbage -> 'invalid',
 *  out of range clamps (legacy limit behaviour). */
function intParam(
  url: URL, name: string, fallback: number, min: number, max: number,
): number | 'invalid' {
  const raw = url.searchParams.get(name);
  if (raw === null || raw.trim() === '') return fallback;
  if (!/^-?\d+$/.test(raw.trim())) return 'invalid';
  return Math.max(min, Math.min(max, Number(raw)));
}

async function loadListing(
  db: D1Database, country: string, id: string,
): Promise<GroupBListingRow | null> {
  return db.prepare(
    `SELECT ${COLUMNS} ${FROM}WHERE l.id = ? AND l.country_code = ?`,
  ).bind(id, country).first<GroupBListingRow>();
}
const isPublic = (row: GroupBListingRow, now: number): boolean =>
  row.status === 'active' && row.deleted_at === null &&
  (row.expires_at === null || row.expires_at > now);

/** Owner surface: foreign or non-owner listings are the same 404. */
async function loadOwnListing(
  actor: Actor, id: string,
): Promise<GroupBListingRow | null> {
  const row = await loadListing(actor.db, actor.user.country_code, id);
  return row && row.seller_id === actor.user.id ? row : null;
}
/** Same-country read surface: public listings for anyone, own listings
 *  in any state; a stranger's non-public listing stays a 404. */
async function loadReadableListing(
  actor: Actor, id: string, now: number,
): Promise<GroupBListingRow | null> {
  const row = await loadListing(actor.db, actor.user.country_code, id);
  if (!row) return null;
  return row.seller_id === actor.user.id || isPublic(row, now) ? row : null;
}
async function blockedBetween(
  db: D1Database, a: string, b: string, country: string,
): Promise<boolean> {
  const row = await db.prepare(
    'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
    '((blocker_id = ? AND blocked_id = ?) OR ' +
    '(blocker_id = ? AND blocked_id = ?))',
  ).bind(country, a, b, b, a).first<{ x: number }>();
  return row !== null;
}
function attrsOf(row: GroupBListingRow): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(row.attrs_json ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}
const isAuctionOrRental = (row: GroupBListingRow): boolean => {
  const attrs = attrsOf(row);
  return row.price_type === 'auction' ||
    String(attrs.listing_format ?? '').toLowerCase() === 'auction' ||
    String(attrs.listing_mode ?? '').toLowerCase() === 'rental';
};

// --- Quality score ---------------------------------------------------------

function fieldDefsOf(schemaJson: string): Record<string, unknown>[] {
  try {
    const parsed: unknown = JSON.parse(schemaJson ?? '{}');
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (f): f is Record<string, unknown> =>
          !!f && typeof f === 'object' && !Array.isArray(f));
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if (Array.isArray(obj.fields)) {
        return obj.fields.filter(
          (f): f is Record<string, unknown> =>
            !!f && typeof f === 'object' && !Array.isArray(f));
      }
      return Object.entries(obj)
        .filter(([, v]) => !!v && typeof v === 'object' && !Array.isArray(v))
        .map(([key, v]) => ({ key, ...(v as Record<string, unknown>) }));
    }
  } catch {
    return [];
  }
  return [];
}

async function qualityScoreRoute(
  request: Request, env: Env,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', '/api/listings/quality-score');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return validationError(['body_object']);
  const { ok, errors, value } = validateQualityInput(body);
  if (!ok) return validationError(errors);
  const switchError = countrySwitchError(actor, value.country_code);
  if (switchError) return switchError;
  const country = actor.user.country_code;
  const category = value.category ?? '';
  const subcategory = value.subcategory ?? null;
  let fieldDefs: Record<string, unknown>[] = [];
  if (category) {
    const cat = await actor.db.prepare(
      'SELECT id, attrs_schema_json FROM categories ' +
      'WHERE country_code = ? AND slug = ? AND parent_id IS NULL',
    ).bind(country, category)
      .first<{ id: string; attrs_schema_json: string }>();
    if (!cat) return validationError(['category']);
    fieldDefs = fieldDefsOf(cat.attrs_schema_json);
    if (subcategory) {
      const sub = await actor.db.prepare(
        'SELECT id, attrs_schema_json FROM categories ' +
        'WHERE country_code = ? AND slug = ? AND parent_id = ?',
      ).bind(country, subcategory, cat.id)
        .first<{ id: string; attrs_schema_json: string }>();
      if (!sub) return validationError(['subcategory']);
      const subDefs = fieldDefsOf(sub.attrs_schema_json);
      if (subDefs.length > 0) fieldDefs = subDefs;
    }
  }
  const result = qualityScore(
    { ...value, category, subcategory }, fieldDefs);
  return jsonNoStore({
    ...result, country_code: country,
    category: category || null, subcategory,
  });
}

// --- Reconfirm due / reconfirm / confirm availability ----------------------

async function reconfirmDueRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', '/api/listings/reconfirm-due');
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(
    actor, url.searchParams.get('country_code'));
  if (switchError) return switchError;
  const limit = intParam(url, 'limit', 50, 1, 100);
  if (limit === 'invalid') return validationError(['limit']);
  const country = actor.user.country_code;
  const now = Date.now();
  const staleBefore = now - RECONFIRM_AFTER_DAYS * DAY_MS;
  const expiringBefore = now + 3 * DAY_MS;
  const recentBefore = now - 3 * DAY_MS;
  // Exact mirror of reconfirmDue() in SQL so total never over/undercounts.
  const duePredicate =
    "l.country_code = ? AND l.seller_id = ? AND l.status = 'active' " +
    'AND l.deleted_at IS NULL ' +
    'AND (l.expires_at IS NULL OR l.expires_at > ?) AND (' +
    'COALESCE(l.availability_confirmed_at, l.created_at) <= ? OR (' +
    'l.expires_at IS NOT NULL AND l.expires_at <= ? AND ' +
    'COALESCE(l.availability_confirmed_at, l.created_at) <= ?))';
  const binds = [country, actor.user.id, now, staleBefore,
    expiringBefore, recentBefore];
  const countRow = await actor.db.prepare(
    `SELECT COUNT(*) AS n FROM listings l WHERE ${duePredicate}`,
  ).bind(...binds).first<{ n: number }>();
  const { results } = await actor.db.prepare(
    `SELECT ${COLUMNS} ${FROM}WHERE ${duePredicate} ` +
    'ORDER BY COALESCE(l.availability_confirmed_at, l.created_at) ASC, ' +
    'l.id ASC LIMIT ?',
  ).bind(...binds, limit).all<GroupBListingRow>();
  const items = filterCountryRows<GroupBListingRow>(results, country).flatMap((row) => {
    const due = reconfirmDue(row, now);
    if (!due.due) return [];
    const confirmed = row.availability_confirmed_at ?? row.created_at;
    return [{
      id: row.id, title: row.title, reason: due.reason,
      due_at: iso(due.due_at),
      last_confirmed_at: iso(confirmed),
      expires_at: iso(row.expires_at),
      days_left: row.expires_at === null ? null
        : Math.max(0, Math.floor((row.expires_at - now) / DAY_MS)),
      prompted_at: iso(row.reconfirm_prompted_at),
      grace_ends_at: row.reconfirm_prompted_at === null ? null
        : iso(row.reconfirm_prompted_at + RECONFIRM_GRACE_DAYS * DAY_MS),
      price: majorFromMinor(row.price_minor),
      currency_code: row.currency_code, category: row.category_slug,
    }];
  });
  return jsonNoStore({
    items, total: countRow?.n ?? items.length, country_code: country,
    reconfirm_after_days: RECONFIRM_AFTER_DAYS,
    grace_days: RECONFIRM_GRACE_DAYS,
  });
}

async function stampConfirmed(
  actor: Actor, id: string, now: number,
): Promise<boolean> {
  const result = await actor.db.prepare(
    'UPDATE listings SET availability_confirmed_at = ?, ' +
    'reconfirm_prompted_at = NULL, updated_at = ? ' +
    "WHERE id = ? AND country_code = ? AND seller_id = ? " +
    "AND status = 'active' AND deleted_at IS NULL " +
    'AND (expires_at IS NULL OR expires_at > ?)',
  ).bind(now, now, id, actor.user.country_code, actor.user.id, now).run();
  return (result.meta.changes ?? 0) > 0;
}

async function confirmAvailabilityRoute(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', `/api/listings/${id}/confirm-availability`);
  if (!isActor(actor)) return actor.error;
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const now = Date.now();
  if (!isPublic(row, now)) {
    return errorJson(409, 'confirm_requires_active_listing',
      'confirm_requires_active_listing');
  }
  if (!await stampConfirmed(actor, id, now)) {
    return errorJson(409, 'confirm_requires_active_listing',
      'confirm_requires_active_listing');
  }
  return jsonNoStore({ ok: true, availability_confirmed_at: iso(now) });
}

async function reconfirmRoute(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', `/api/listings/${id}/reconfirm`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  const action = body?.action;
  if (action !== 'still_available' && action !== 'sold') {
    return validationError(['action']);
  }
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const now = Date.now();
  if (action === 'sold') {
    if (row.status === 'sold') {
      return jsonNoStore({ ok: true, action: 'sold', already_sold: true });
    }
    if (row.status !== 'active' && row.status !== 'paused') {
      return errorJson(409, 'reconfirm_sold_not_allowed',
        'reconfirm_sold_not_allowed');
    }
    const result = await actor.db.prepare(
      "UPDATE listings SET status = 'sold', sold_at = ?, updated_at = ?, " +
      'reconfirm_prompted_at = NULL, boosted_until = NULL ' +
      'WHERE id = ? AND country_code = ? AND seller_id = ? AND status = ?',
    ).bind(now, now, id, actor.user.country_code, actor.user.id,
      row.status).run();
    if ((result.meta.changes ?? 0) === 0) {
      return errorJson(409, 'listing_state_changed', 'listing_state_changed');
    }
    return jsonNoStore({ ok: true, action: 'sold', sold_at: iso(now) });
  }
  if (!isPublic(row, now) || !await stampConfirmed(actor, id, now)) {
    return errorJson(409, 'confirm_requires_active_listing',
      'confirm_requires_active_listing');
  }
  return jsonNoStore({
    ok: true, action: 'still_available',
    availability_confirmed_at: iso(now),
    confirmed_available_at: iso(now),
    next_due_at: iso(now + RECONFIRM_AFTER_DAYS * DAY_MS),
  });
}

// --- Trending ---------------------------------------------------------------

async function trendingRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const limit = intParam(url, 'limit', 20, 1, 20);
  const days = intParam(url, 'days', 7, 1, 90);
  if (limit === 'invalid' || days === 'invalid') {
    return validationError([limit === 'invalid' ? 'limit' : 'days']);
  }
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const now = Date.now();
  const binds: unknown[] = [country, now, now - days * DAY_MS];
  let exclusion = '';
  const viewer = await optionalActor(request, env);
  const personalised = viewer !== null &&
    viewer.user.country_code === country;
  if (personalised && viewer) {
    exclusion =
      ' AND l.seller_id NOT IN (SELECT blocked_id FROM blocks ' +
      'WHERE country_code = ? AND blocker_id = ?) ' +
      ' AND l.seller_id NOT IN (SELECT blocker_id FROM blocks ' +
      'WHERE country_code = ? AND blocked_id = ?) ' +
      ' AND l.id NOT IN (SELECT listing_id FROM hidden_listings ' +
      'WHERE country_code = ? AND user_id = ?)';
    binds.push(country, viewer.user.id, country, viewer.user.id,
      country, viewer.user.id);
  }
  const { results } = await db.prepare(
    `SELECT ${COLUMNS} ${FROM}` +
    "WHERE l.country_code = ? AND l.status = 'active' " +
    'AND l.deleted_at IS NULL ' +
    'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
    `AND l.created_at >= ?${exclusion} ` +
    'ORDER BY l.view_count DESC, l.created_at DESC, l.id DESC LIMIT ?',
  ).bind(...binds, limit).all<GroupBListingRow>();
  const items = filterCountryRows<GroupBListingRow>(results, country)
    .map((row) => publicListing(row));
  return json(
    { items, total: items.length, country_code: country },
    200,
    personalised
      ? { 'cache-control': 'private, no-cache', 'x-country-code': country }
      : {
          'cache-control': explicit
            ? 'public, max-age=120, stale-while-revalidate=300'
            : 'private, max-age=120',
          'x-country-code': country,
        },
  );
}

// --- Shares -----------------------------------------------------------------

async function createShareRoute(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/listings/${id}/shares`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return validationError(['body_object']);
  const { ok, errors, value } = validateShareInput(body);
  if (!ok) return validationError(errors);
  const switchError = countrySwitchError(actor, value.country_code);
  if (switchError) return switchError;
  const country = actor.user.country_code;
  const now = Date.now();
  const listing = await loadListing(actor.db, country, id);
  if (!listing || !isPublic(listing, now)) return listingNotFound();
  const existing = await actor.db.prepare(
    'SELECT id, listing_id, country_code, sharer_id, channel, ' +
    'client_share_id, status, created_at FROM listing_shares ' +
    'WHERE sharer_id = ? AND client_share_id = ?',
  ).bind(actor.user.id, value.client_share_id).first<ShareRow>();
  if (existing) {
    return jsonNoStore({ share: publicShare(existing), duplicate: true });
  }
  const share: ShareRow = {
    id: crypto.randomUUID(), listing_id: id, country_code: country,
    sharer_id: actor.user.id, channel: value.channel,
    client_share_id: value.client_share_id, status: 'created',
    created_at: now,
  };
  try {
    await actor.db.prepare(
      'INSERT INTO listing_shares (id, country_code, listing_id, ' +
      'sharer_id, channel, client_share_id, status, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(share.id, share.country_code, share.listing_id, share.sharer_id,
      share.channel, share.client_share_id, share.status,
      share.created_at).run();
  } catch {
    // Lost the dedupe race: return the winner, never a second row.
    const winner = await actor.db.prepare(
      'SELECT id, listing_id, country_code, sharer_id, channel, ' +
      'client_share_id, status, created_at FROM listing_shares ' +
      'WHERE sharer_id = ? AND client_share_id = ?',
    ).bind(actor.user.id, value.client_share_id).first<ShareRow>();
    if (winner) {
      return jsonNoStore({ share: publicShare(winner), duplicate: true });
    }
    throw new Error('share_insert_failed');
  }
  return jsonNoStore({
    share: publicShare(share),
    url: `/listing/${id}?share=${share.id}`,
  });
}

// --- Boost (state/ordering only; purchase is Phase 5 coins) -----------------

async function boostQuoteRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', `/api/listings/${id}/boost/quote`);
  if (!isActor(actor)) return actor.error;
  const productId = url.searchParams.get('product_id');
  if (productId !== null &&
      (productId.trim().length < 1 || productId.length > 64)) {
    return validationError(['product_id']);
  }
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const state = boostState(row, Date.now());
  return jsonNoStore({
    ok: true,
    // No invented price: the coins economy (products, scarcity,
    // concurrent limits) lands in Phase 5.
    quote: null,
    purchase: {
      available: false, phase: 5,
      reason: 'boost_purchase_coins_not_migrated',
    },
    already_featured: state.already_featured,
    is_boosted: state.is_boosted,
    boost_until: state.boost_until,
  });
}

async function boostRoute(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', `/api/listings/${id}/boost`);
  if (!isActor(actor)) return actor.error;
  const body = (await readBody(request)) ?? {};
  const productId = body.product_id;
  if (productId !== undefined &&
      (typeof productId !== 'string' || productId.trim().length < 1 ||
        productId.length > 64)) {
    return validationError(['product_id']);
  }
  const idempotencyKey = body.idempotency_key;
  if (idempotencyKey !== undefined &&
      (typeof idempotencyKey !== 'string' || idempotencyKey.length > 160)) {
    return validationError(['idempotency_key']);
  }
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const now = Date.now();
  const state = boostState(row, now);
  if (state.already_featured) {
    return errorJson(409, 'already_featured', 'already_featured',
      { boost_until: state.boost_until });
  }
  if (!isPublic(row, now)) {
    return errorJson(409, 'boost_requires_active_listing',
      'boost_requires_active_listing');
  }
  // Ordering/state only in Phase 2: granting a boost without the coins
  // charge would be a free paid product. Honest phase gate.
  return notImplemented(5, 'boost_purchase_coins');
}

async function unboostRoute(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', `/api/listings/${id}/boost`);
  if (!isActor(actor)) return actor.error;
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  await actor.db.prepare(
    'UPDATE listings SET boosted_until = NULL, updated_at = ? ' +
    'WHERE id = ? AND country_code = ? AND seller_id = ?',
  ).bind(Date.now(), id, actor.user.country_code, actor.user.id).run();
  return jsonNoStore({ ok: true, is_boosted: false, boost_until: null });
}

// --- Car timeline -----------------------------------------------------------

async function carTimelinePutRoute(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', `/api/listings/${id}/car-timeline`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return validationError(['body_object']);
  const { ok, errors, value } = validateCarTimelineInput(body);
  if (!ok) return validationError(errors);
  const switchError = countrySwitchError(actor, value.country_code);
  if (switchError) return switchError;
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const country = actor.user.country_code;
  const existing = await actor.db.prepare(
    'SELECT entries_json FROM car_timelines ' +
    'WHERE listing_id = ? AND country_code = ?',
  ).bind(id, country).first<{ entries_json: string }>();
  let existingEntries: CarTimelineEntry[] = [];
  try {
    const parsed: unknown = JSON.parse(existing?.entries_json ?? '[]');
    if (Array.isArray(parsed)) {
      existingEntries = parsed as CarTimelineEntry[];
    }
  } catch {
    existingEntries = [];
  }
  const merged = mergeCarTimeline(existingEntries, value.entries);
  const now = Date.now();
  const fingerprint = carFingerprint(attrsOf(row), row.city_id);
  await actor.db.prepare(
    'INSERT INTO car_timelines (listing_id, country_code, seller_id, ' +
    'entries_json, fingerprint, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(listing_id) DO UPDATE SET entries_json = excluded.entries_json, ' +
    'fingerprint = excluded.fingerprint, updated_at = excluded.updated_at ' +
    'WHERE car_timelines.country_code = excluded.country_code ' +
    'AND car_timelines.seller_id = excluded.seller_id',
  ).bind(id, country, actor.user.id, JSON.stringify(merged),
    fingerprint, now, now).run();
  return jsonNoStore(odometerAnomalies(merged));
}

async function carTimelineGetRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/listings/${id}/car-timeline`);
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(
    actor, url.searchParams.get('country_code'));
  if (switchError) return switchError;
  const now = Date.now();
  const row = await loadReadableListing(actor, id, now);
  if (!row) return listingNotFound();
  const country = actor.user.country_code;
  const timeline = await actor.db.prepare(
    'SELECT entries_json FROM car_timelines ' +
    'WHERE listing_id = ? AND country_code = ?',
  ).bind(id, country).first<{ entries_json: string }>();
  let entries: CarTimelineEntry[] = [];
  try {
    const parsed: unknown = JSON.parse(timeline?.entries_json ?? '[]');
    if (Array.isArray(parsed)) entries = parsed as CarTimelineEntry[];
  } catch {
    entries = [];
  }
  const result = odometerAnomalies(entries);
  // Relist history: same declared car fingerprint, this platform only,
  // public-or-own rows only (a stranger's draft never leaks).
  const fingerprint = carFingerprint(attrsOf(row), row.city_id);
  let history: Record<string, unknown>[] = [];
  if (fingerprint) {
    const { results } = await actor.db.prepare(
      `SELECT ${COLUMNS} ${FROM}` +
      'WHERE l.country_code = ? AND l.category_id = ? ' +
      "AND l.deleted_at IS NULL AND (l.status = 'active' OR l.seller_id = ?) " +
      'ORDER BY l.created_at ASC, l.id ASC LIMIT 500',
    ).bind(country, row.category_id, actor.user.id)
      .all<GroupBListingRow>();
    history = filterCountryRows<GroupBListingRow>(results, country)
      .filter((sibling) =>
        carFingerprint(attrsOf(sibling), sibling.city_id) === fingerprint)
      .map((sibling) => {
        const attrs = attrsOf(sibling);
        return {
          listing_id: sibling.id,
          created_at: iso(sibling.created_at),
          price: majorFromMinor(sibling.price_minor),
          odometer_km: typeof attrs.odometer_km === 'number'
            ? attrs.odometer_km
            : typeof attrs.mileage === 'number' ? attrs.mileage : null,
          status: sibling.status,
        };
      });
  }
  return jsonNoStore({
    ...result, relist_history: history,
    history_basis: 'this_platform_only',
  });
}

// --- Moving mode ------------------------------------------------------------

async function movingModePutRoute(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', `/api/listings/${id}/moving-mode`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return validationError(['body_object']);
  const now = Date.now();
  const { ok, errors, value } = validateMovingInput(body, now);
  if (!ok || value.deadline === null || value.max_discount_pct === null) {
    return validationError(errors.length ? errors : ['moving_mode']);
  }
  const switchError = countrySwitchError(actor, value.country_code);
  if (switchError) return switchError;
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const mode = String(attrsOf(row).listing_mode ?? 'standard').toLowerCase();
  if (mode !== 'standard' || isAuctionOrRental(row)) {
    return errorJson(409, 'moving_mode_standard_only',
      'moving_mode_standard_only');
  }
  const country = actor.user.country_code;
  await actor.db.prepare(
    'INSERT INTO moving_modes (listing_id, country_code, seller_id, ' +
    'deadline, started_at, max_discount_pct, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(listing_id) DO UPDATE SET deadline = excluded.deadline, ' +
    'started_at = excluded.started_at, ' +
    'max_discount_pct = excluded.max_discount_pct, ' +
    'updated_at = excluded.updated_at ' +
    'WHERE moving_modes.country_code = excluded.country_code ' +
    'AND moving_modes.seller_id = excluded.seller_id',
  ).bind(id, country, actor.user.id, value.deadline, now,
    value.max_discount_pct, now, now).run();
  return jsonNoStore({
    listing_id: id,
    label: movingLabel(
      { started_at: now, deadline: value.deadline,
        max_discount_pct: value.max_discount_pct },
      row.price_minor, now),
  });
}

async function movingModeGetRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/listings/${id}/moving-mode`);
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(
    actor, url.searchParams.get('country_code'));
  if (switchError) return switchError;
  const now = Date.now();
  const row = await loadReadableListing(actor, id, now);
  if (!row) return listingNotFound();
  const mode = await actor.db.prepare(
    'SELECT started_at, deadline, max_discount_pct FROM moving_modes ' +
    'WHERE listing_id = ? AND country_code = ?',
  ).bind(id, actor.user.country_code)
    .first<{ started_at: number; deadline: number;
      max_discount_pct: number }>();
  return jsonNoStore({
    listing_id: id,
    label: mode ? movingLabel(mode, row.price_minor, now) : null,
  });
}

async function movingModeDeleteRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', `/api/listings/${id}/moving-mode`);
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(
    actor, url.searchParams.get('country_code'));
  if (switchError) return switchError;
  const result = await actor.db.prepare(
    'DELETE FROM moving_modes WHERE listing_id = ? AND seller_id = ? ' +
    'AND country_code = ?',
  ).bind(id, actor.user.id, actor.user.country_code).run();
  if ((result.meta.changes ?? 0) === 0) {
    return errorJson(404, 'moving_mode_not_found', 'moving_mode_not_found');
  }
  return jsonNoStore({ listing_id: id, label: null });
}

// --- Possession challenge ---------------------------------------------------

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function possessionStartRoute(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', `/api/listings/${id}/possession-challenge`);
  if (!isActor(actor)) return actor.error;
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const now = Date.now();
  if (!isPublic(row, now)) {
    return errorJson(409, 'possession_requires_active_listing',
      'possession_requires_active_listing');
  }
  const country = actor.user.country_code;
  const recent = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM possession_challenges ' +
    'WHERE listing_id = ? AND country_code = ? AND created_at >= ?',
  ).bind(id, country, now - DAY_MS).first<{ n: number }>();
  if ((recent?.n ?? 0) >= POSSESSION_DAILY_LIMIT) {
    return errorJson(429, 'possession_daily_limit', 'possession_daily_limit');
  }
  const code = newPossessionCode(
    (n) => crypto.getRandomValues(new Uint8Array(n)));
  const salt = crypto.randomUUID().replace(/-/g, '');
  const codeHash = await sha256Hex(`${salt}:${code}`);
  const expiresAt = now + POSSESSION_CODE_TTL_MINUTES * 60 * 1000;
  await actor.db.prepare(
    'INSERT INTO listing_possession (listing_id, country_code, seller_id, ' +
    'code_hash, code_salt, challenge_expires_at, attempts, created_at, ' +
    'updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?) ' +
    'ON CONFLICT(listing_id) DO UPDATE SET code_hash = excluded.code_hash, ' +
    'code_salt = excluded.code_salt, ' +
    'challenge_expires_at = excluded.challenge_expires_at, attempts = 0, ' +
    'updated_at = excluded.updated_at ' +
    'WHERE listing_possession.country_code = excluded.country_code ' +
    'AND listing_possession.seller_id = excluded.seller_id',
  ).bind(id, country, actor.user.id, codeHash, salt, expiresAt, now, now)
    .run();
  await actor.db.prepare(
    'INSERT INTO possession_challenges (id, country_code, listing_id, ' +
    'user_id, created_at) VALUES (?, ?, ?, ?, ?)',
  ).bind(crypto.randomUUID(), country, id, actor.user.id, now).run();
  return jsonNoStore({
    listing_id: id, code, expires_at: iso(expiresAt),
    badge_days: POSSESSION_BADGE_DAYS,
    instruction: 'photograph_item_with_handwritten_code',
  });
}

async function possessionCompleteRoute(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish',
    `/api/listings/${id}/possession-challenge/complete`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return validationError(['body_object']);
  const { ok, errors, value } = validatePossessionCompleteInput(body);
  if (!ok) return validationError(errors);
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const country = actor.user.country_code;
  const challenge = await actor.db.prepare(
    'SELECT code_hash, code_salt, challenge_expires_at, attempts ' +
    'FROM listing_possession WHERE listing_id = ? AND country_code = ? ' +
    'AND seller_id = ?',
  ).bind(id, country, actor.user.id).first<{
    code_hash: string | null; code_salt: string | null;
    challenge_expires_at: number | null; attempts: number;
  }>();
  if (!challenge?.code_hash || !challenge.code_salt) {
    return errorJson(409, 'possession_no_open_challenge',
      'possession_no_open_challenge');
  }
  const now = Date.now();
  if (challenge.challenge_expires_at !== null &&
      challenge.challenge_expires_at <= now) {
    return errorJson(409, 'possession_code_expired',
      'possession_code_expired');
  }
  if (challenge.attempts >= POSSESSION_MAX_ATTEMPTS) {
    return errorJson(429, 'possession_too_many_attempts',
      'possession_too_many_attempts');
  }
  const candidate = await sha256Hex(`${challenge.code_salt}:${value.code}`);
  if (candidate !== challenge.code_hash) {
    await actor.db.prepare(
      'UPDATE listing_possession SET attempts = attempts + 1, ' +
      'updated_at = ? WHERE listing_id = ? AND country_code = ? ' +
      'AND code_hash = ?',
    ).bind(now, id, country, challenge.code_hash).run();
    return validationError(['code']);
  }
  // OCR hook: required mode without a configured provider is an honest
  // 501 (never an unverified badge dressed as verified). Otherwise the
  // badge basis states plainly that the platform did not OCR the photo.
  const ocrRequired = ['1', 'true', 'yes'].includes(
    String(env.POSSESSION_OCR_REQUIRED ?? '').trim().toLowerCase());
  const ocrConfigured = Boolean(env.POSSESSION_OCR_URL);
  if (ocrRequired && !ocrConfigured) {
    return notImplemented(2, 'possession_ocr_provider');
  }
  if (ocrRequired && ocrConfigured) {
    // Provider client is not wired in this slice; do not fake a match.
    return notImplemented(2, 'possession_ocr_provider');
  }
  const badgeExpiresAt = now + POSSESSION_BADGE_DAYS * DAY_MS;
  const result = await actor.db.prepare(
    'UPDATE listing_possession SET code_hash = NULL, code_salt = NULL, ' +
    'challenge_expires_at = NULL, attempts = 0, photo_url = ?, ' +
    'completed_at = ?, badge_expires_at = ?, ' +
    "basis = 'seller_photo_with_one_time_code', updated_at = ? " +
    'WHERE listing_id = ? AND country_code = ? AND seller_id = ? ' +
    'AND code_hash = ?',
  ).bind(value.photo_url, now, badgeExpiresAt, now, id, country,
    actor.user.id, challenge.code_hash).run();
  if ((result.meta.changes ?? 0) === 0) {
    return errorJson(409, 'listing_state_changed', 'listing_state_changed');
  }
  return jsonNoStore({
    listing_id: id,
    possession: possessionPublicBlock({
      photo_url: value.photo_url, completed_at: now,
      badge_expires_at: badgeExpiresAt,
      basis: 'seller_photo_with_one_time_code',
    }, now),
  });
}

async function possessionDeleteRoute(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', `/api/listings/${id}/possession-challenge`);
  if (!isActor(actor)) return actor.error;
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  await actor.db.prepare(
    'DELETE FROM listing_possession WHERE listing_id = ? ' +
    'AND seller_id = ? AND country_code = ?',
  ).bind(id, actor.user.id, actor.user.country_code).run();
  return jsonNoStore({ listing_id: id, possession: null });
}

// --- Price-drop schedule ----------------------------------------------------

const PRICE_DROP_COLUMNS =
  'id, listing_id, country_code, pct, interval_days, floor_price_minor, ' +
  'status, pause_reason, next_drop_at, drops_json, created_at, updated_at';

async function loadLivePriceDrop(
  actor: Actor, id: string,
): Promise<PriceDropRow | null> {
  return actor.db.prepare(
    `SELECT ${PRICE_DROP_COLUMNS} FROM price_drop_schedules ` +
    "WHERE listing_id = ? AND country_code = ? " +
    "AND status IN ('active', 'paused')",
  ).bind(id, actor.user.country_code).first<PriceDropRow>();
}

async function priceDropPutRoute(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', `/api/listings/${id}/price-drop-schedule`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return validationError(['body_object']);
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const now = Date.now();
  if (!isPublic(row, now)) {
    return errorJson(409, 'price_drop_requires_active_listing',
      'price_drop_requires_active_listing');
  }
  if (isAuctionOrRental(row) || row.category_slug === 'jobs') {
    return errorJson(409, 'price_drop_not_applicable',
      'price_drop_not_applicable');
  }
  const { ok, errors, value } = validatePriceDropInput(body, row.price_minor);
  if (!ok || value.pct === null || value.interval_days === null ||
      value.floor_price_minor === null) {
    return validationError(errors.length ? errors : ['price_drop']);
  }
  const switchError = countrySwitchError(actor, value.country_code);
  if (switchError) return switchError;
  const country = actor.user.country_code;
  const existing = await loadLivePriceDrop(actor, id);
  const nextDropAt = now + value.interval_days * DAY_MS;
  if (existing) {
    const result = await actor.db.prepare(
      'UPDATE price_drop_schedules SET pct = ?, interval_days = ?, ' +
      "floor_price_minor = ?, status = 'active', pause_reason = NULL, " +
      'next_drop_at = ?, updated_at = ? WHERE id = ? AND country_code = ? ' +
      "AND status IN ('active', 'paused')",
    ).bind(value.pct, value.interval_days, value.floor_price_minor,
      nextDropAt, now, existing.id, country).run();
    if ((result.meta.changes ?? 0) === 0) {
      return errorJson(409, 'price_drop_state_changed',
        'price_drop_state_changed');
    }
  } else {
    try {
      await actor.db.prepare(
        'INSERT INTO price_drop_schedules (id, country_code, listing_id, ' +
        'user_id, pct, interval_days, floor_price_minor, status, ' +
        'pause_reason, next_drop_at, drops_json, created_at, updated_at) ' +
        "VALUES (?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, '[]', ?, ?)",
      ).bind(crypto.randomUUID(), country, id, actor.user.id, value.pct,
        value.interval_days, value.floor_price_minor, nextDropAt, now, now)
        .run();
    } catch {
      return errorJson(409, 'price_drop_state_changed',
        'price_drop_state_changed');
    }
  }
  const saved = await loadLivePriceDrop(actor, id);
  return jsonNoStore(priceDropView(saved, true));
}

async function priceDropGetRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/listings/${id}/price-drop-schedule`);
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(
    actor, url.searchParams.get('country_code'));
  if (switchError) return switchError;
  const now = Date.now();
  const row = await loadReadableListing(actor, id, now);
  if (!row) return listingNotFound();
  const owner = row.seller_id === actor.user.id;
  const schedule = await loadLivePriceDrop(actor, id);
  return jsonNoStore({
    schedule: priceDropView(schedule, owner), is_owner: owner,
  });
}

async function priceDropDeleteRoute(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', `/api/listings/${id}/price-drop-schedule`);
  if (!isActor(actor)) return actor.error;
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const result = await actor.db.prepare(
    "UPDATE price_drop_schedules SET status = 'cancelled', updated_at = ? " +
    "WHERE listing_id = ? AND country_code = ? AND user_id = ? " +
    "AND status IN ('active', 'paused')",
  ).bind(Date.now(), id, actor.user.country_code, actor.user.id).run();
  return jsonNoStore({ ok: true, cancelled: result.meta.changes ?? 0 });
}

async function priceDropPauseResumeRoute(
  request: Request, env: Env, id: string, action: 'pause' | 'resume',
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish',
    `/api/listings/${id}/price-drop-schedule/${action}`);
  if (!isActor(actor)) return actor.error;
  const row = await loadOwnListing(actor, id);
  if (!row) return listingNotFound();
  const schedule = await loadLivePriceDrop(actor, id);
  if (!schedule) {
    return errorJson(404, 'price_drop_none', 'price_drop_none');
  }
  const now = Date.now();
  if (action === 'pause') {
    if (schedule.status !== 'active') {
      return errorJson(409, 'price_drop_not_active',
        'price_drop_not_active');
    }
    const result = await actor.db.prepare(
      "UPDATE price_drop_schedules SET status = 'paused', " +
      "pause_reason = 'owner', updated_at = ? WHERE id = ? " +
      "AND country_code = ? AND status = 'active'",
    ).bind(now, schedule.id, actor.user.country_code).run();
    if ((result.meta.changes ?? 0) === 0) {
      return errorJson(409, 'price_drop_state_changed',
        'price_drop_state_changed');
    }
  } else {
    if (schedule.status !== 'paused') {
      return errorJson(409, 'price_drop_not_paused',
        'price_drop_not_paused');
    }
    if (!isPublic(row, now)) {
      return errorJson(409, 'price_drop_requires_active_listing',
        'price_drop_requires_active_listing');
    }
    // Resuming restarts the interval: no catch-up drop for the pause.
    const result = await actor.db.prepare(
      "UPDATE price_drop_schedules SET status = 'active', " +
      'pause_reason = NULL, next_drop_at = ?, updated_at = ? ' +
      "WHERE id = ? AND country_code = ? AND status = 'paused'",
    ).bind(now + schedule.interval_days * DAY_MS, now, schedule.id,
      actor.user.country_code).run();
    if ((result.meta.changes ?? 0) === 0) {
      return errorJson(409, 'price_drop_state_changed',
        'price_drop_state_changed');
    }
  }
  return jsonNoStore(priceDropView(await loadLivePriceDrop(actor, id), true));
}

// --- Price position ---------------------------------------------------------

async function pricePositionRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const now = Date.now();
  const row = await loadListing(db, country, id);
  // Missing, foreign, non-public and unpriced are one honest null:
  // the UI hides the bar instead of showing noise (legacy parity).
  if (!row || !isPublic(row, now) || !row.price_minor ||
      row.price_minor <= 0 ||
      !['fixed', 'negotiable'].includes(row.price_type)) {
    return json({ position: null }, 200,
      { 'cache-control': 'private, max-age=60', 'x-country-code': country });
  }
  const comparable = async (
    scopeSql: string, binds: unknown[],
  ): Promise<number[]> => {
    const { results } = await db.prepare(
      'SELECT price_minor FROM listings WHERE country_code = ? ' +
      "AND status = 'active' AND deleted_at IS NULL " +
      'AND (expires_at IS NULL OR expires_at > ?) ' +
      "AND price_type IN ('fixed', 'negotiable') " +
      'AND price_minor IS NOT NULL AND price_minor > 0 ' +
      'AND currency_code = ? AND id <> ? ' +
      `${scopeSql} ORDER BY created_at DESC, id DESC LIMIT 500`,
    ).bind(country, now, row.currency_code, id, ...binds)
      .all<{ price_minor: number }>();
    return results.map((r) => r.price_minor);
  };
  const scopes: [string, string, unknown[]][] = [
    ['city_subcategory',
      'AND category_id = ? AND city_id = ?',
      [row.category_id, row.city_id]],
    ['country_subcategory', 'AND category_id = ?', [row.category_id]],
  ];
  if (row.category_parent_id) {
    scopes.push(['country_category',
      'AND category_id IN (SELECT id FROM categories ' +
      'WHERE country_code = ? AND (id = ? OR parent_id = ?))',
      [country, row.category_parent_id, row.category_parent_id]]);
  }
  for (const [scope, scopeSql, binds] of scopes) {
    const position = computePricePosition(
      row.price_minor, await comparable(scopeSql, binds), scope);
    if (position) {
      return json({ position }, 200, {
        'cache-control': 'private, max-age=60',
        'x-country-code': country,
      });
    }
  }
  return json({ position: null }, 200,
    { 'cache-control': 'private, max-age=60', 'x-country-code': country });
}

// --- Price votes ------------------------------------------------------------

interface VotePayloadRow {
  user_id: string; vote: string; weight: number;
  price_at_vote_minor: number;
}
async function priceVotePayload(
  db: D1Database, row: GroupBListingRow, viewerId: string | null,
): Promise<Record<string, unknown>> {
  const { results } = await db.prepare(
    'SELECT user_id, vote, weight, price_at_vote_minor FROM price_votes ' +
    'WHERE listing_id = ? AND country_code = ? LIMIT 2000',
  ).bind(row.id, row.country_code).all<VotePayloadRow>();
  const payload: Record<string, unknown> = {
    listing_id: row.id, country_code: row.country_code,
    ...priceVoteAggregate(results, row.price_minor),
  };
  if (viewerId) {
    payload.my_vote =
      results.find((r) => r.user_id === viewerId)?.vote ?? null;
  }
  return payload;
}

async function priceVoteGetRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const row = await loadListing(db, country, id);
  if (!row || !isPublic(row, Date.now())) return listingNotFound();
  return json(await priceVotePayload(db, row, null), 200, {
    'cache-control': 'private, max-age=60', 'x-country-code': country,
  });
}

async function priceVoteMineRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/listings/${id}/price-vote/mine`);
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(
    actor, url.searchParams.get('country_code'));
  if (switchError) return switchError;
  const row = await loadReadableListing(actor, id, Date.now());
  if (!row) return listingNotFound();
  return jsonNoStore(
    await priceVotePayload(actor.db, row, actor.user.id));
}

async function priceVotePostRoute(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/listings/${id}/price-vote`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return validationError(['body_object']);
  const vote = body.vote;
  if (typeof vote !== 'string' || !VOTE_VALUES.includes(vote)) {
    return validationError(['vote']);
  }
  const switchError = countrySwitchError(actor, body.country_code);
  if (switchError) return switchError;
  const country = actor.user.country_code;
  const now = Date.now();
  const row = await loadListing(actor.db, country, id);
  if (!row || !isPublic(row, now)) return listingNotFound();
  if (isAuctionOrRental(row) ||
      !['fixed', 'negotiable'].includes(row.price_type)) {
    return errorJson(409, 'price_vote_not_applicable',
      'price_vote_not_applicable');
  }
  if (!row.price_minor || row.price_minor <= 0) {
    return validationError(['price']);
  }
  if (row.seller_id === actor.user.id) {
    return errorJson(403, 'price_vote_own_listing', 'price_vote_own_listing');
  }
  if (await blockedBetween(actor.db, actor.user.id, row.seller_id, country)) {
    return errorJson(403, 'interaction_blocked', 'interaction_blocked');
  }
  const existing = await actor.db.prepare(
    'SELECT id FROM price_votes WHERE listing_id = ? AND user_id = ? ' +
    'AND country_code = ?',
  ).bind(id, actor.user.id, country).first<{ id: string }>();
  if (!existing) {
    // Caps bind NEW votes; changing your mind is always allowed.
    const dayStart = new Date(now).setUTCHours(0, 0, 0, 0);
    const perUser = await actor.db.prepare(
      'SELECT COUNT(*) AS n FROM price_votes WHERE user_id = ? ' +
      'AND country_code = ? AND created_at >= ?',
    ).bind(actor.user.id, country, dayStart).first<{ n: number }>();
    if ((perUser?.n ?? 0) >= VOTE_MAX_PER_USER_DAY) {
      return errorJson(429, 'price_vote_daily_limit',
        'price_vote_daily_limit');
    }
    const perSeller = await actor.db.prepare(
      'SELECT COUNT(*) AS n FROM price_votes WHERE user_id = ? ' +
      'AND seller_id = ? AND country_code = ? AND created_at >= ?',
    ).bind(actor.user.id, row.seller_id, country, dayStart)
      .first<{ n: number }>();
    if ((perSeller?.n ?? 0) >= VOTE_MAX_PER_SELLER_DAY) {
      return errorJson(429, 'price_vote_seller_daily_limit',
        'price_vote_seller_daily_limit');
    }
  }
  const account = await actor.db.prepare(
    'SELECT created_at FROM users WHERE id = ? AND country_code = ?',
  ).bind(actor.user.id, country).first<{ created_at: number }>();
  const weight = voteWeight(account?.created_at ?? null, now);
  await actor.db.prepare(
    'INSERT INTO price_votes (id, country_code, listing_id, user_id, ' +
    'seller_id, vote, weight, price_at_vote_minor, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(listing_id, user_id) DO UPDATE SET vote = excluded.vote, ' +
    'weight = excluded.weight, ' +
    'price_at_vote_minor = excluded.price_at_vote_minor, ' +
    'updated_at = excluded.updated_at ' +
    'WHERE price_votes.country_code = excluded.country_code',
  ).bind(crypto.randomUUID(), country, id, actor.user.id, row.seller_id,
    vote, weight, row.price_minor, now, now).run();
  return jsonNoStore(await priceVotePayload(actor.db, row, actor.user.id));
}

async function priceVoteDeleteRoute(
  request: Request, env: Env, url: URL, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/listings/${id}/price-vote`);
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(
    actor, url.searchParams.get('country_code'));
  if (switchError) return switchError;
  await actor.db.prepare(
    'DELETE FROM price_votes WHERE listing_id = ? AND user_id = ? ' +
    'AND country_code = ?',
  ).bind(id, actor.user.id, actor.user.country_code).run();
  const row = await loadReadableListing(actor, id, Date.now());
  if (!row) {
    return jsonNoStore(
      { listing_id: id, my_vote: null, available: false });
  }
  return jsonNoStore(await priceVotePayload(actor.db, row, actor.user.id));
}

// --- Reserve request ----------------------------------------------------------

async function reserveRequestRoute(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'viewings', `/api/listings/${id}/reserve-request`);
  if (!isActor(actor)) return actor.error;
  const body = (await readBody(request)) ?? {};
  const { ok, errors, value } = validateReserveInput(body);
  if (!ok || value.hold_hours === null) {
    return validationError(errors.length ? errors : ['reserve']);
  }
  const switchError = countrySwitchError(actor, value.country_code);
  if (switchError) return switchError;
  const country = actor.user.country_code;
  const now = Date.now();
  const row = await loadListing(actor.db, country, id);
  if (!row || !isPublic(row, now)) return listingNotFound();
  if (row.seller_id === actor.user.id) {
    return validationError(['reserve_own_listing']);
  }
  if (isAuctionOrRental(row)) {
    return errorJson(409, 'reserve_not_applicable', 'reserve_not_applicable');
  }
  if (await blockedBetween(actor.db, actor.user.id, row.seller_id, country)) {
    return errorJson(403, 'interaction_blocked', 'interaction_blocked');
  }
  const held = await actor.db.prepare(
    'SELECT 1 AS x FROM listing_reservations WHERE listing_id = ? ' +
    "AND country_code = ? AND status = 'reserved' AND expires_at > ?",
  ).bind(id, country, now).first<{ x: number }>();
  if (held) {
    return errorJson(409, 'listing_already_reserved',
      'listing_already_reserved');
  }
  const open = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM listing_reservations WHERE buyer_id = ? ' +
    "AND country_code = ? AND status IN ('requested', 'reserved') " +
    'AND expires_at > ?',
  ).bind(actor.user.id, country, now).first<{ n: number }>();
  if ((open?.n ?? 0) >= RESERVE_OPEN_CAP) {
    return errorJson(429, 'reserve_open_limit', 'reserve_open_limit');
  }
  const reservation = {
    id: crypto.randomUUID(), country_code: country, listing_id: id,
    listing_title: row.title.slice(0, 120),
    buyer_id: actor.user.id, seller_id: row.seller_id,
    hold_hours: value.hold_hours,
    message: maskContactInfo(value.message),
    status: 'requested',
    // Unanswered requests die in 48h; the hold expiry replaces this
    // when the seller accepts (respond route is a later slice).
    expires_at: now + 48 * 60 * 60 * 1000,
    created_at: now, updated_at: now,
  };
  try {
    await actor.db.prepare(
      'INSERT INTO listing_reservations (id, country_code, listing_id, ' +
      'buyer_id, seller_id, hold_hours, message, status, expires_at, ' +
      'created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(reservation.id, country, id, reservation.buyer_id,
      reservation.seller_id, reservation.hold_hours, reservation.message,
      reservation.status, reservation.expires_at, now, now).run();
  } catch {
    return errorJson(409, 'reserve_already_open', 'reserve_already_open');
  }
  return jsonNoStore({
    ...reservation,
    expires_at: iso(reservation.expires_at),
    created_at: iso(now), updated_at: iso(now),
    role: 'buyer',
  }, 201);
}

// --- Trade-in -----------------------------------------------------------------

async function tradeInRoute(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', `/api/listings/${id}/trade-in`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return validationError(['body_object']);
  const { ok, errors, value } = validateTradeInInput(body);
  if (!ok || value.trade_in_value_minor === null) {
    return validationError(errors.length ? errors : ['trade_in']);
  }
  const switchError = countrySwitchError(actor, value.country_code);
  if (switchError) return switchError;
  const country = actor.user.country_code;
  const now = Date.now();
  const row = await loadListing(actor.db, country, id);
  if (!row || !isPublic(row, now)) return listingNotFound();
  if (row.seller_id === actor.user.id) {
    return errorJson(400, 'trade_in_own_listing', 'trade_in_own_listing');
  }
  if (await blockedBetween(actor.db, actor.user.id, row.seller_id, country)) {
    return errorJson(403, 'interaction_blocked', 'interaction_blocked');
  }
  const diff = tradeInDifference(row.price_minor, value.trade_in_value_minor);
  if (!diff || row.price_minor === null) {
    return validationError(['listing_price']);
  }
  const doc = {
    id: crypto.randomUUID(), listing_id: id, seller_id: row.seller_id,
    buyer_id: actor.user.id, country_code: country,
    currency_code: row.currency_code,
    trade_in_title: value.trade_in_title,
    message: maskContactInfo(value.message),
    status: 'pending', ...diff, created_at: iso(now),
  };
  await actor.db.prepare(
    'INSERT INTO trade_ins (id, country_code, listing_id, seller_id, ' +
    'buyer_id, trade_in_title, message, listing_price_minor, ' +
    'trade_in_value_minor, estimated_difference_minor, status, ' +
    'created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(doc.id, country, id, row.seller_id, actor.user.id,
    value.trade_in_title, doc.message, row.price_minor,
    value.trade_in_value_minor,
    row.price_minor - value.trade_in_value_minor, 'pending', now, now).run();
  return jsonNoStore(doc, 201);
}

// --- Translate ----------------------------------------------------------------

async function translateRoute(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/listings/${id}/translate`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return validationError(['body_object']);
  const { ok, errors, value } = validateTranslateInput(body);
  if (!ok) {
    return errorJson(400, 'unsupported_language', 'unsupported_language',
      { errors });
  }
  const switchError = countrySwitchError(actor, value.country_code);
  if (switchError) return switchError;
  const country = actor.user.country_code;
  const row = await loadReadableListing(actor, id, Date.now());
  if (!row) return listingNotFound();
  const target = value.target_lang;
  const text = `${row.title}\n\n${row.description}`.trim();
  const cacheKey = await sha256Hex(`listing:${country}:${target}:${text}`);
  const cached = await actor.db.prepare(
    'SELECT translated FROM translation_cache WHERE cache_key = ? ' +
    'AND country_code = ? AND target_lang = ?',
  ).bind(cacheKey, country, target).first<{ translated: string }>();
  if (cached) {
    return jsonNoStore(
      { text: cached.translated, cached: true, target_lang: target });
  }
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) {
    // Honest 501: no provider configured, no fake translation.
    return notImplemented(2, 'listing_translate_provider');
  }
  let translated = '';
  try {
    const response = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/' +
      'gemini-2.5-flash:generateContent',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{
              text: `Translate this classified listing to ` +
                `${TRANSLATE_LANGS[target]}. Output ONLY the translation. ` +
                'Preserve numbers, prices and proper nouns.',
            }],
          },
          contents: [{ role: 'user', parts: [{ text }] }],
        }),
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!response.ok) {
      return errorJson(502, 'translation_provider_error',
        'translation_provider_error');
    }
    const payload = await response.json() as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    translated = (payload.candidates?.[0]?.content?.parts ?? [])
      .map((part) => part.text ?? '').join('').trim()
      .replace(/^["']|["']$/g, '').trim();
  } catch {
    return errorJson(502, 'translation_provider_error',
      'translation_provider_error');
  }
  if (!translated) {
    return errorJson(502, 'translation_provider_error',
      'translation_provider_error');
  }
  await actor.db.prepare(
    'INSERT INTO translation_cache (cache_key, country_code, target_lang, ' +
    'translated, created_at) VALUES (?, ?, ?, ?, ?) ' +
    'ON CONFLICT(cache_key) DO NOTHING',
  ).bind(cacheKey, country, target, translated, Date.now()).run();
  return jsonNoStore({ text: translated, cached: false, target_lang: target });
}

// --- Router -------------------------------------------------------------------

function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** Returns a Response for group B routes, or null when not ours. */
export async function handleGroupBRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const rawMethod = request.method.toUpperCase();
  const method = rawMethod === 'HEAD' ? 'GET' : rawMethod;

  if (pathname === '/api/listings/quality-score') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return qualityScoreRoute(request, env);
  }
  if (pathname === '/api/listings/reconfirm-due') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return reconfirmDueRoute(request, env, url);
  }
  if (pathname === '/api/listings/trending') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return trendingRoute(request, env, url);
  }

  const sub = pathname.match(
    /^\/api\/listings\/([^/]+)\/(shares|boost\/quote|boost|car-timeline|confirm-availability|moving-mode|possession-challenge\/complete|possession-challenge|price-drop-schedule\/pause|price-drop-schedule\/resume|price-drop-schedule|price-position|price-vote\/mine|price-vote|reconfirm|reserve-request|trade-in|translate)$/,
  );
  if (!sub) return null;
  const id = safeDecode(sub[1]!);
  if (id === null) return listingNotFound();
  const name = sub[2]!;
  switch (name) {
    case 'shares':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return createShareRoute(request, env, id);
    case 'boost/quote':
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return boostQuoteRoute(request, env, url, id);
    case 'boost':
      if (method === 'POST') return boostRoute(request, env, id);
      if (method === 'DELETE') return unboostRoute(request, env, id);
      return methodNotAllowed(['POST', 'DELETE']);
    case 'car-timeline':
      if (method === 'PUT') return carTimelinePutRoute(request, env, id);
      if (method === 'GET') return carTimelineGetRoute(request, env, url, id);
      return methodNotAllowed(['PUT', 'GET']);
    case 'confirm-availability':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return confirmAvailabilityRoute(request, env, id);
    case 'moving-mode':
      if (method === 'PUT') return movingModePutRoute(request, env, id);
      if (method === 'GET') return movingModeGetRoute(request, env, url, id);
      if (method === 'DELETE') {
        return movingModeDeleteRoute(request, env, url, id);
      }
      return methodNotAllowed(['PUT', 'GET', 'DELETE']);
    case 'possession-challenge':
      if (method === 'POST') return possessionStartRoute(request, env, id);
      if (method === 'DELETE') return possessionDeleteRoute(request, env, id);
      return methodNotAllowed(['POST', 'DELETE']);
    case 'possession-challenge/complete':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return possessionCompleteRoute(request, env, id);
    case 'price-drop-schedule':
      if (method === 'PUT') return priceDropPutRoute(request, env, id);
      if (method === 'GET') return priceDropGetRoute(request, env, url, id);
      if (method === 'DELETE') return priceDropDeleteRoute(request, env, id);
      return methodNotAllowed(['PUT', 'GET', 'DELETE']);
    case 'price-drop-schedule/pause':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return priceDropPauseResumeRoute(request, env, id, 'pause');
    case 'price-drop-schedule/resume':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return priceDropPauseResumeRoute(request, env, id, 'resume');
    case 'price-position':
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return pricePositionRoute(request, env, url, id);
    case 'price-vote':
      if (method === 'GET') return priceVoteGetRoute(request, env, url, id);
      if (method === 'POST') return priceVotePostRoute(request, env, id);
      if (method === 'DELETE') {
        return priceVoteDeleteRoute(request, env, url, id);
      }
      return methodNotAllowed(['GET', 'POST', 'DELETE']);
    case 'price-vote/mine':
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return priceVoteMineRoute(request, env, url, id);
    case 'reconfirm':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return reconfirmRoute(request, env, id);
    case 'reserve-request':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return reserveRequestRoute(request, env, id);
    case 'trade-in':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return tradeInRoute(request, env, id);
    case 'translate':
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return translateRoute(request, env, id);
    default:
      return null;
  }
}
