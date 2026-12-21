// Phase 4 remainder group A: offers/haggle (9), viewings (13 incl.
// safety-tips + stake-config), deals/receipts/stories (14 incl.
// public deals/today) = 36 routes. Direct classifieds only:
// accepted offers, viewings, deal confirmations and receipts record
// an offline agreement between the two parties -- no payment, escrow,
// shipping or money wallet. The viewing stake holds earned coins
// only (fixed tiers 5/10/20, refund on check-in/cancel, burn to the
// community pool after a no-show dispute window; never to the
// counterparty).
//
// Isolation contract (same as chat/Phase 2): the ACCOUNT country is
// authoritative on every route here (35 need an account (guests get 401
// auth_required); GET /api/deals/today is the one public read). A differing client country is 409
// country_switch_required, never a silent move. Cross-country or
// non-participant entities are indistinguishable 404s. Migration
// 0015 adds seeded-country + parent-country triggers on every table.
//
// Money: stored as integer minor units; request/response carry both
// the legacy major amount (amount / final_price / floor_price) and
// the *_minor twin. Timestamps are epoch ms (staged-tree convention);
// proposed_at also accepts an ISO string. Create routes dedupe on
// client_*_id (same id + same payload replays, different = 409).
//
// Wiring: index.ts calls handlePhase4OffersRoute before listings
// (it owns /api/listings/{id}/{offers,haggle-rule,follower-offer,
// offer-to-interested,deal-confirmation,deal-receipt}). Group A is
// the single owner of follower-offer/offer-to-interested/
// deal-confirmation/deal-receipt (group C duplicates removed).
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { authenticateRequest } from './auth-routes.ts';
import {
  authRequiredBody,
  clampLimit,
  dbForCountry,
  isSupportedCountry,
  parseCountryCode,
  resolveCountry,
} from './logic.mjs';
import { maskContact } from './groupa.mjs';

interface UserRow {
  id: string; country_code: string; display_name: string;
  role: string; status: string; deleted_at: number | null;
  email_verified_at: number | null; phone_verified_at: number | null;
}
interface Actor { user: UserRow; db: D1Database; country: string }
interface ListingRow {
  id: string; country_code: string; seller_id: string; title: string;
  price_minor: number | null; currency_code: string; status: string;
  category_id: string; city_id: string; attrs_json: string;
  created_at: number; deleted_at: number | null;
}
type Body = Record<string, unknown>;

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const STAKE_TIERS = [5, 10, 20];
const err = (status: number, code: string, extra: Body = {}): Response =>
  errorJson(status, code, code, extra);
const notFound = (what: string): Response => err(404, `${what}_not_found`);
const invalid = (code: string): Response => err(422, code);

async function readBody(request: Request): Promise<Body | null> {
  try {
    const text = await request.text();
    if (text.length > 131072) return null;
    if (text.trim() === '') return {};
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Body) : null;
  } catch { return null; }
}

async function requireActor(
  request: Request, env: Env, pathname: string,
): Promise<Actor | { error: Response }> {
  const auth = await authenticateRequest(request, env);
  if (auth.state === 'none' || auth.state === 'invalid') {
    return { error: jsonNoStore(authRequiredBody('phase4_offers', pathname), 401) };
  }
  if (auth.state === 'unverifiable') {
    return { error: err(501, 'not_implemented', { phase: 1, feature: 'session_verification' }) };
  }
  const claimsCountry = parseCountryCode(auth.claims.country);
  const db = claimsCountry !== null && isSupportedCountry(claimsCountry)
    ? dbForCountry(env, claimsCountry) : env.DB;
  if (!db) return { error: err(503, 'db_not_configured') };
  const user = await db.prepare(
    'SELECT id, country_code, display_name, role, status, deleted_at, ' +
    'email_verified_at, phone_verified_at FROM users WHERE id = ?',
  ).bind(auth.claims.sub).first<UserRow>();
  if (!user || user.deleted_at !== null) {
    return { error: jsonNoStore(authRequiredBody('phase4_offers', pathname), 401) };
  }
  if (user.status !== 'active') return { error: err(403, 'account_not_active') };
  if (!isSupportedCountry(user.country_code)) {
    return { error: err(403, 'account_country_unsupported') };
  }
  return { user, db: dbForCountry(env, user.country_code) ?? db, country: user.country_code };
}
const isActor = (v: Actor | { error: Response }): v is Actor => !('error' in v);

/** Client country (query or body) must equal the account country. */
function countrySwitchError(actor: Actor, url: URL, body: Body): Response | null {
  const raw: unknown[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    raw.push(...url.searchParams.getAll(name));
    if (body[name] !== undefined) raw.push(body[name]);
  }
  const distinct = [...new Set(raw
    .filter((v) => v !== null && String(v).trim() !== '')
    .map((v) => String(v).trim().toUpperCase()))];
  if (distinct.length > 1) return err(400, 'country_conflict', { countries: distinct });
  const cc = distinct[0];
  if (cc === undefined) return null;
  if (!isSupportedCountry(cc)) return err(400, 'country_unsupported', { country: cc });
  if (cc !== actor.country) {
    return err(409, 'country_switch_required', { country: cc, account_country: actor.country });
  }
  return null;
}

// --- small validators -------------------------------------------------------
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
function clientId(body: Body, name: string): string | null | 'invalid' {
  const v = body[name];
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.trim().length < 8 || v.trim().length > 100) return 'invalid';
  return v.trim();
}
/** Major amount (legacy float) or *_minor int -> minor units. */
function moneyMinor(body: Body, majorName: string, minorName: string,
  opts: { maxMajor: number; minMajorExclusive?: number }): number | null {
  const minor = body[minorName];
  if (minor !== undefined && minor !== null) {
    if (typeof minor !== 'number' || !Number.isInteger(minor) || minor <= 0
      || minor > opts.maxMajor * 100) return null;
    if (opts.minMajorExclusive !== undefined
      && minor <= opts.minMajorExclusive * 100) return null;
    return minor;
  }
  const major = body[majorName];
  if (typeof major !== 'number' || !Number.isFinite(major) || major <= 0
    || major > opts.maxMajor) return null;
  if (opts.minMajorExclusive !== undefined && major <= opts.minMajorExclusive) return null;
  return Math.round(major * 100);
}
const major = (minor: number | null): number | null =>
  minor === null ? null : minor / 100;
function intIn(v: unknown, lo: number, hi: number, fallback: number): number | null {
  if (v === undefined || v === null) return fallback;
  return typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null;
}
function parseJson<T>(text: string | null, fallback: T): T {
  if (!text) return fallback;
  try { return JSON.parse(text) as T; } catch { return fallback; }
}
type HistoryEntry = { action: string; by: string; at: number; amount_minor?: number };
const historyOf = (row: { history_json: string }): HistoryEntry[] =>
  parseJson<HistoryEntry[]>(row.history_json, []);
const pushHistory = (row: { history_json: string }, e: HistoryEntry): string =>
  JSON.stringify([...historyOf(row), e]);

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function randomCode(digits: number): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String((buf[0] ?? 0) % 10 ** digits).padStart(digits, '0');
}
function randomTokenCode(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const buf = new Uint8Array(8);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => alphabet[b % alphabet.length]).join('');
}
const timingSafeEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

async function notify(actor: Actor, userId: string, kind: string,
  deepLink: string, dedupeKey: string, params: Body): Promise<void> {
  await actor.db.prepare(
    'INSERT OR IGNORE INTO notifications (id, user_id, country_code, kind, ' +
    'title_key, body_key, params_json, deep_link, dedupe_key, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(crypto.randomUUID(), userId, actor.country, kind,
    `notifications.${kind}.title`, `notifications.${kind}.body`,
    JSON.stringify(params), deepLink, dedupeKey, Date.now()).run();
}
async function blockedBetween(actor: Actor, a: string, b: string): Promise<boolean> {
  const row = await actor.db.prepare(
    'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
    '((blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)) LIMIT 1',
  ).bind(actor.country, a, b, b, a).first<{ x: number }>();
  return row !== null;
}
async function blockedIds(actor: Actor): Promise<Set<string>> {
  const { results } = await actor.db.prepare(
    'SELECT blocked_id AS id FROM blocks WHERE blocker_id = ? AND country_code = ? ' +
    'UNION SELECT blocker_id AS id FROM blocks WHERE blocked_id = ? AND country_code = ?',
  ).bind(actor.user.id, actor.country, actor.user.id, actor.country)
    .all<{ id: string }>();
  return new Set(results.map((r) => r.id));
}

const LISTING_COLS = 'id, country_code, seller_id, title, price_minor, ' +
  'currency_code, status, category_id, city_id, attrs_json, created_at, deleted_at';
async function loadListing(actor: Actor, listingId: string): Promise<ListingRow | null> {
  return actor.db.prepare(
    `SELECT ${LISTING_COLS} FROM listings WHERE id = ? AND country_code = ? ` +
    'AND deleted_at IS NULL',
  ).bind(listingId, actor.country).first<ListingRow>();
}
function listingAttrs(listing: ListingRow): Body {
  return parseJson<Body>(listing.attrs_json, {});
}
function listingMode(listing: ListingRow): string {
  const mode = listingAttrs(listing).listing_mode;
  return typeof mode === 'string' && mode !== '' ? mode.toLowerCase() : 'standard';
}
/** Counterparty must be an active account in the actor's country. */
async function counterpartyOk(actor: Actor, userId: string): Promise<boolean> {
  const row = await actor.db.prepare(
    'SELECT id FROM users WHERE id = ? AND country_code = ? AND deleted_at IS NULL ' +
    "AND status = 'active'",
  ).bind(userId, actor.country).first<{ id: string }>();
  return row !== null;
}
/** Resolve seller/buyer pair for a listing + counterparty (deal/receipt). */
async function resolveParties(actor: Actor, listing: ListingRow,
  counterpartyId: string): Promise<{ sellerId: string; buyerId: string } | { error: Response }> {
  const sellerId = listing.seller_id;
  let buyerId: string;
  if (actor.user.id === sellerId) {
    buyerId = counterpartyId;
  } else {
    if (counterpartyId !== sellerId) return { error: invalid('counterparty_must_be_seller') };
    buyerId = actor.user.id;
  }
  if (!counterpartyId || buyerId === sellerId) return { error: invalid('counterparty_invalid') };
  if (!(await counterpartyOk(actor, counterpartyId))) return { error: notFound('counterparty') };
  if (await blockedBetween(actor, sellerId, buyerId)) {
    return { error: err(403, 'contact_unavailable') };
  }
  return { sellerId, buyerId };
}

// --- offers / haggle --------------------------------------------------------
interface OfferRow {
  id: string; country_code: string; listing_id: string; seller_id: string;
  buyer_id: string; amount_minor: number; original_amount_minor: number;
  counter_amount_minor: number | null; accepted_amount_minor: number | null;
  currency_code: string; message: string; status: string;
  auto_reject_reason: string | null; countered_by: string | null;
  haggle_auto: number; client_offer_id: string | null;
  client_action_id: string | null; decision_message: string;
  decision_at: number | null; decision_by: string | null;
  history_json: string; expires_at: number; created_at: number; updated_at: number;
}
function offerView(row: OfferRow): Body {
  return {
    id: row.id, country_code: row.country_code, listing_id: row.listing_id,
    seller_id: row.seller_id, buyer_id: row.buyer_id,
    amount: major(row.amount_minor), amount_minor: row.amount_minor,
    original_amount: major(row.original_amount_minor),
    original_amount_minor: row.original_amount_minor,
    counter_amount: major(row.counter_amount_minor),
    counter_amount_minor: row.counter_amount_minor,
    accepted_amount: major(row.accepted_amount_minor),
    accepted_amount_minor: row.accepted_amount_minor,
    currency: row.currency_code, currency_code: row.currency_code,
    message: row.message, status: row.status,
    auto_reject_reason: row.auto_reject_reason, countered_by: row.countered_by,
    haggle_auto: row.haggle_auto === 1, client_offer_id: row.client_offer_id,
    decision_message: row.decision_message, decision_at: row.decision_at,
    decision_by: row.decision_by, action_history: historyOf(row),
    expires_at: row.expires_at, created_at: row.created_at,
    updated_at: row.updated_at, payment: 'offline_between_parties',
  };
}
async function lazyExpireOffer(actor: Actor, row: OfferRow, now: number): Promise<OfferRow> {
  if ((row.status === 'pending' || row.status === 'countered') && row.expires_at <= now) {
    await actor.db.prepare(
      "UPDATE listing_offers SET status = 'expired', updated_at = ? " +
      'WHERE id = ? AND status = ?',
    ).bind(now, row.id, row.status).run();
    return { ...row, status: 'expired', updated_at: now };
  }
  return row;
}
interface HaggleRuleRow {
  id: string; listing_id: string; seller_id: string; mode: string;
  max_discount_pct: number | null; floor_price_minor: number | null;
  auto_counter: number; active: number; created_at: number; updated_at: number;
}
function haggleFloorMinor(rule: HaggleRuleRow, askingMinor: number | null): number | null {
  if (rule.active !== 1 || askingMinor === null || askingMinor <= 0) return null;
  if (rule.mode === 'pct' && rule.max_discount_pct !== null) {
    return Math.round(askingMinor * (100 - rule.max_discount_pct) / 100);
  }
  if (rule.floor_price_minor !== null) return Math.min(rule.floor_price_minor, askingMinor);
  return null;
}
function haggleView(rule: HaggleRuleRow | null, listing: ListingRow, owner: boolean): Body {
  if (!rule || rule.active !== 1) return { listing_id: listing.id, enabled: false };
  if (!owner) {
    // Buyers learn only that structured haggle exists; the floor/pct
    // would just move every offer to the floor.
    return { listing_id: listing.id, enabled: true, auto_counter: rule.auto_counter === 1 };
  }
  const floor = haggleFloorMinor(rule, listing.price_minor);
  return {
    listing_id: listing.id, enabled: true, mode: rule.mode,
    max_discount_pct: rule.max_discount_pct,
    floor_price: major(floor), floor_price_minor: floor,
    auto_counter: rule.auto_counter === 1, updated_at: rule.updated_at,
  };
}

async function createOffer(actor: Actor, listingId: string, body: Body): Promise<Response> {
  const amountMinor = moneyMinor(body, 'amount', 'amount_minor', { maxMajor: 1_000_000_000 });
  const message = str(body.message);
  const expiresHours = intIn(body.expires_in_hours, 1, 720, 72);
  const cid = clientId(body, 'client_offer_id');
  if (amountMinor === null) return invalid('amount_invalid');
  if (message.length > 1000) return invalid('message_too_long');
  if (expiresHours === null) return invalid('expires_in_hours_invalid');
  if (cid === 'invalid') return invalid('client_offer_id_invalid');
  const listing = await loadListing(actor, listingId);
  if (!listing || listing.status !== 'active') return notFound('listing');
  if (listing.seller_id === actor.user.id) return err(400, 'own_listing_offer');
  const mode = listingMode(listing);
  if (mode === 'barter') return err(409, 'barter_listing_offer');
  if (mode === 'rental') return err(409, 'rental_listing_offer');
  const reserved = await actor.db.prepare(
    "SELECT id FROM listing_reservations WHERE listing_id = ? AND country_code = ? " +
    "AND status = 'reserved' AND expires_at > ? AND buyer_id <> ? LIMIT 1",
  ).bind(listingId, actor.country, Date.now(), actor.user.id).first<{ id: string }>();
  if (reserved) return err(409, 'listing_reserved_for_other');
  if (cid !== null) {
    const replay = await actor.db.prepare(
      'SELECT * FROM listing_offers WHERE buyer_id = ? AND client_offer_id = ?',
    ).bind(actor.user.id, cid).first<OfferRow>();
    if (replay) {
      if (replay.listing_id !== listingId
        || replay.original_amount_minor !== amountMinor
        || replay.message !== message) {
        return err(409, 'client_offer_id_conflict');
      }
      return jsonNoStore({ ...offerView(replay), idempotent_replay: true });
    }
  }
  if (await blockedBetween(actor, actor.user.id, listing.seller_id)) {
    return err(403, 'negotiation_unavailable');
  }
  const now = Date.now();
  const countered = await actor.db.prepare(
    "SELECT id FROM listing_offers WHERE listing_id = ? AND buyer_id = ? " +
    "AND status = 'countered'",
  ).bind(listingId, actor.user.id).first<{ id: string }>();
  if (countered) return err(409, 'counter_offer_open');
  const existing = await actor.db.prepare(
    "SELECT * FROM listing_offers WHERE listing_id = ? AND buyer_id = ? " +
    "AND status = 'pending'",
  ).bind(listingId, actor.user.id).first<OfferRow>();

  // Structured haggle / minimum-offer floor: auto-counter or politely
  // decline below the hidden floor; the floor itself is never revealed
  // and the seller is not notified (that is the point of the floor).
  const rule = await actor.db.prepare(
    'SELECT * FROM haggle_rules WHERE listing_id = ? AND country_code = ? AND active = 1',
  ).bind(listingId, actor.country).first<HaggleRuleRow>();
  const attrs = listingAttrs(listing);
  const minOfferMinor = typeof attrs.min_offer_amount === 'number'
    && Number.isFinite(attrs.min_offer_amount) && attrs.min_offer_amount > 0
    ? Math.round(attrs.min_offer_amount * 100) : null;
  let floor = rule ? haggleFloorMinor(rule, listing.price_minor) : null;
  if (floor !== null && minOfferMinor !== null) floor = Math.max(floor, minOfferMinor);
  const haggleIntervenes = floor !== null && amountMinor < floor;
  const belowMin = !haggleIntervenes && minOfferMinor !== null && amountMinor < minOfferMinor;
  if (haggleIntervenes || belowMin) {
    let outcome: 'counter' | 'decline' = 'decline';
    let counterMinor: number | null = null;
    if (haggleIntervenes && rule && rule.auto_counter === 1
      && listing.price_minor !== null && floor !== null) {
      const recent = await actor.db.prepare(
        'SELECT COUNT(*) AS n FROM haggle_events WHERE listing_id = ? AND buyer_id = ? ' +
        "AND outcome = 'counter' AND created_at >= ?",
      ).bind(listingId, actor.user.id, now - 7 * DAY).first<{ n: number }>();
      if ((recent?.n ?? 0) < 3) {
        outcome = 'counter';
        counterMinor = Math.min(listing.price_minor,
          Math.max(floor, Math.round((amountMinor + listing.price_minor) / 2)));
      }
    }
    if (haggleIntervenes) {
      await actor.db.prepare(
        'INSERT INTO haggle_events (id, country_code, listing_id, buyer_id, seller_id, ' +
        'outcome, offer_amount_minor, counter_amount_minor, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(crypto.randomUUID(), actor.country, listingId, actor.user.id,
        listing.seller_id, outcome, amountMinor, counterMinor, now).run();
    }
    const id = existing?.id ?? crypto.randomUUID();
    const status = outcome === 'counter' ? 'countered' : 'auto_rejected';
    const history = pushHistory(existing ?? { history_json: '[]' }, {
      action: outcome === 'counter' ? 'haggle_counter'
        : haggleIntervenes ? 'haggle_decline' : 'auto_reject',
      by: 'system', at: now, amount_minor: counterMinor ?? amountMinor,
    });
    const values = [
      actor.country, listingId, listing.seller_id, actor.user.id,
      counterMinor ?? amountMinor, amountMinor, counterMinor,
      listing.currency_code, message, status,
      outcome === 'counter' ? null
        : haggleIntervenes ? 'haggle_below_floor' : 'below_seller_minimum',
      outcome === 'counter' ? 'system' : null, haggleIntervenes ? 1 : 0,
      cid, now, history,
      outcome === 'counter' ? now + 72 * HOUR : now,
      existing?.created_at ?? now, now,
    ];
    if (existing) {
      await actor.db.prepare(
        'UPDATE listing_offers SET country_code = ?, listing_id = ?, seller_id = ?, ' +
        'buyer_id = ?, amount_minor = ?, original_amount_minor = ?, ' +
        'counter_amount_minor = ?, currency_code = ?, message = ?, status = ?, ' +
        'auto_reject_reason = ?, countered_by = ?, haggle_auto = ?, ' +
        'client_offer_id = ?, decision_at = ?, decision_by = \'system\', ' +
        'history_json = ?, expires_at = ?, created_at = ?, updated_at = ? WHERE id = ?',
      ).bind(...values, id).run();
    } else {
      await actor.db.prepare(
        'INSERT INTO listing_offers (id, country_code, listing_id, seller_id, buyer_id, ' +
        'amount_minor, original_amount_minor, counter_amount_minor, currency_code, ' +
        'message, status, auto_reject_reason, countered_by, haggle_auto, ' +
        'client_offer_id, decision_at, decision_by, history_json, expires_at, ' +
        'created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ' +
        "?, ?, 'system', ?, ?, ?, ?)",
      ).bind(id, ...values).run();
    }
    const row = await actor.db.prepare('SELECT * FROM listing_offers WHERE id = ?')
      .bind(id).first<OfferRow>();
    await notify(actor, actor.user.id, 'listing_offer_update', `/listing/${listingId}`,
      `offer:${id}:${status}:${now}`, { listing_id: listingId, offer_id: id, status });
    const view: Body = { ...offerView(row as OfferRow) };
    if (haggleIntervenes) view.haggle = { outcome };
    if (belowMin && attrs.min_offer_visibility === 'public' && minOfferMinor !== null) {
      view.min_offer = { amount: major(minOfferMinor), amount_minor: minOfferMinor,
        currency_code: listing.currency_code };
    }
    return jsonNoStore(view);
  }

  const expiresAt = now + expiresHours * HOUR;
  if (existing) {
    const history = pushHistory(existing,
      { action: 'revise', by: actor.user.id, at: now, amount_minor: amountMinor });
    await actor.db.prepare(
      'UPDATE listing_offers SET amount_minor = ?, original_amount_minor = ?, ' +
      'message = ?, client_offer_id = ?, history_json = ?, expires_at = ?, ' +
      'updated_at = ? WHERE id = ? AND status = \'pending\'',
    ).bind(amountMinor, amountMinor, message, cid, history, expiresAt, now,
      existing.id).run();
    const row = await actor.db.prepare('SELECT * FROM listing_offers WHERE id = ?')
      .bind(existing.id).first<OfferRow>();
    await notify(actor, listing.seller_id, 'listing_offer', `/listing/${listingId}`,
      `offer:${existing.id}:revise:${now}`,
      { listing_id: listingId, offer_id: existing.id, amount_minor: amountMinor });
    return jsonNoStore(offerView(row as OfferRow));
  }
  const id = crypto.randomUUID();
  await actor.db.prepare(
    'INSERT INTO listing_offers (id, country_code, listing_id, seller_id, buyer_id, ' +
    'amount_minor, original_amount_minor, currency_code, message, status, ' +
    'client_offer_id, history_json, expires_at, created_at, updated_at) ' +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)",
  ).bind(id, actor.country, listingId, listing.seller_id, actor.user.id,
    amountMinor, amountMinor, listing.currency_code, message, cid,
    JSON.stringify([{ action: 'create', by: actor.user.id, at: now, amount_minor: amountMinor }]),
    expiresAt, now, now).run();
  const row = await actor.db.prepare('SELECT * FROM listing_offers WHERE id = ?')
    .bind(id).first<OfferRow>();
  await notify(actor, listing.seller_id, 'listing_offer', `/listing/${listingId}`,
    `offer:${id}:create`, { listing_id: listingId, offer_id: id, amount_minor: amountMinor });
  return jsonNoStore(offerView(row as OfferRow));
}

async function listListingOffers(actor: Actor, listingId: string): Promise<Response> {
  const listing = await loadListing(actor, listingId);
  // Owner surface; non-owner and cross-country are the same 404.
  if (!listing || listing.seller_id !== actor.user.id) return notFound('listing');
  const { results } = await actor.db.prepare(
    'SELECT * FROM listing_offers WHERE listing_id = ? AND country_code = ? ' +
    'ORDER BY updated_at DESC LIMIT 200',
  ).bind(listingId, actor.country).all<OfferRow>();
  const now = Date.now();
  const items: Body[] = [];
  for (const row of results) items.push(offerView(await lazyExpireOffer(actor, row, now)));
  return jsonNoStore(items);
}

async function myOffers(actor: Actor, url: URL): Promise<Response> {
  const role = url.searchParams.get('role') ?? 'all';
  if (!['all', 'buyer', 'seller'].includes(role)) return err(400, 'role_invalid');
  const where = role === 'buyer' ? 'buyer_id = ?'
    : role === 'seller' ? 'seller_id = ?' : '(buyer_id = ? OR seller_id = ?)';
  const binds = role === 'all'
    ? [actor.country, actor.user.id, actor.user.id]
    : [actor.country, actor.user.id];
  const { results } = await actor.db.prepare(
    `SELECT * FROM listing_offers WHERE country_code = ? AND ${where} ` +
    'ORDER BY updated_at DESC LIMIT 100',
  ).bind(...binds).all<OfferRow>();
  const now = Date.now();
  const items: Body[] = [];
  for (const raw of results) {
    const row = await lazyExpireOffer(actor, raw, now);
    const listing = await loadListing(actor, row.listing_id);
    if (!listing) continue;
    items.push({
      ...offerView(row), is_seller: row.seller_id === actor.user.id,
      listing: {
        id: listing.id, title: listing.title, price: major(listing.price_minor),
        price_minor: listing.price_minor, currency: listing.currency_code,
        currency_code: listing.currency_code, status: listing.status,
      },
    });
  }
  return jsonNoStore(items);
}

async function decideOffer(actor: Actor, offerId: string, body: Body): Promise<Response> {
  const action = str(body.action);
  if (!['accept', 'reject', 'counter'].includes(action)) return invalid('action_invalid');
  const message = str(body.message);
  if (message.length > 1000) return invalid('message_too_long');
  const cid = clientId(body, 'client_action_id');
  if (cid === 'invalid') return invalid('client_action_id_invalid');
  const counterMinor = action === 'counter'
    ? moneyMinor(body, 'counter_amount', 'counter_amount_minor', { maxMajor: 1_000_000_000 })
    : null;
  if (action === 'counter' && counterMinor === null) return invalid('counter_amount_required');
  const found = await actor.db.prepare(
    'SELECT * FROM listing_offers WHERE id = ? AND country_code = ?',
  ).bind(offerId, actor.country).first<OfferRow>();
  if (!found || (actor.user.id !== found.seller_id && actor.user.id !== found.buyer_id)) {
    return notFound('offer');
  }
  if (cid !== null && found.client_action_id === cid) {
    return jsonNoStore({ success: true, idempotent_replay: true,
      offer_id: offerId, status: found.status, offer: offerView(found) });
  }
  const now = Date.now();
  const offer = await lazyExpireOffer(actor, found, now);
  if (offer.status === 'expired' && found.status !== 'expired') {
    return err(409, 'offer_expired');
  }
  if (!['pending', 'countered'].includes(offer.status)) return err(409, 'offer_closed');
  if (await blockedBetween(actor, offer.buyer_id, offer.seller_id)) {
    return err(403, 'negotiation_unavailable');
  }
  const isSeller = actor.user.id === offer.seller_id;
  if (offer.status === 'pending' && !isSeller) return err(403, 'seller_decides_pending_offer');
  if (offer.status === 'countered' && (isSeller || action === 'counter')) {
    return err(403, 'buyer_decides_counter_offer');
  }
  const status = action === 'accept' ? 'accepted'
    : action === 'reject' ? 'rejected' : 'countered';
  const amountMinor = action === 'counter' && counterMinor !== null
    ? counterMinor : offer.amount_minor;
  const history = pushHistory(offer,
    { action, by: actor.user.id, at: now, amount_minor: amountMinor });
  const claim = await actor.db.prepare(
    'UPDATE listing_offers SET status = ?, amount_minor = ?, ' +
    'counter_amount_minor = ?, accepted_amount_minor = ?, countered_by = ?, ' +
    'decision_message = ?, decision_at = ?, decision_by = ?, ' +
    'client_action_id = ?, history_json = ?, expires_at = ?, updated_at = ? ' +
    'WHERE id = ? AND status = ?',
  ).bind(status, amountMinor,
    action === 'counter' ? counterMinor : offer.counter_amount_minor,
    action === 'accept' ? offer.amount_minor : offer.accepted_amount_minor,
    action === 'counter' ? actor.user.id : offer.countered_by,
    message, now, actor.user.id, cid, history,
    action === 'counter' ? now + 72 * HOUR : offer.expires_at,
    now, offerId, offer.status).run();
  if ((claim.meta?.changes ?? 0) === 0) return err(409, 'offer_state_changed');
  const row = await actor.db.prepare('SELECT * FROM listing_offers WHERE id = ?')
    .bind(offerId).first<OfferRow>();
  const recipient = isSeller ? offer.buyer_id : offer.seller_id;
  await notify(actor, recipient, 'listing_offer_update', `/listing/${offer.listing_id}`,
    `offer:${offerId}:${status}:${now}`,
    { listing_id: offer.listing_id, offer_id: offerId, status });
  return jsonNoStore({ success: true, offer_id: offerId, status,
    offer: offerView(row as OfferRow), ...offerView(row as OfferRow) });
}

async function setHaggleRule(actor: Actor, listingId: string, body: Body): Promise<Response> {
  const listing = await loadListing(actor, listingId);
  if (!listing || listing.seller_id !== actor.user.id) return notFound('listing');
  if (listingMode(listing) !== 'standard' || listing.price_minor === null
    || listing.price_minor <= 0) return err(409, 'haggle_requires_priced_standard_listing');
  if (!['active', 'paused'].includes(listing.status)) return err(409, 'listing_not_active');
  const pctRaw = body.max_discount_pct;
  const floorMinor = body.floor_price === undefined && body.floor_price_minor === undefined
    ? null : moneyMinor(body, 'floor_price', 'floor_price_minor', { maxMajor: 1e12 });
  const hasPct = pctRaw !== undefined && pctRaw !== null;
  const hasFloor = body.floor_price !== undefined && body.floor_price !== null
    || body.floor_price_minor !== undefined && body.floor_price_minor !== null;
  if (hasPct === hasFloor) return invalid('haggle_rule_exactly_one');
  let mode: string; let pct: number | null; let floor: number | null;
  if (hasPct) {
    if (typeof pctRaw !== 'number' || !Number.isFinite(pctRaw)
      || pctRaw <= 0 || pctRaw > 90) return invalid('haggle_pct_range');
    mode = 'pct'; pct = Math.round(pctRaw * 100) / 100;
    floor = Math.round(listing.price_minor * (100 - pct) / 100);
  } else {
    if (floorMinor === null || floorMinor >= listing.price_minor) {
      return invalid('haggle_floor_range');
    }
    mode = 'floor'; floor = floorMinor;
    pct = Math.round((1 - floor / listing.price_minor) * 10000) / 100;
  }
  const autoCounter = body.auto_counter === undefined ? 1 : body.auto_counter ? 1 : 0;
  const now = Date.now();
  const existing = await actor.db.prepare(
    'SELECT * FROM haggle_rules WHERE listing_id = ?',
  ).bind(listingId).first<HaggleRuleRow>();
  if (existing) {
    await actor.db.prepare(
      'UPDATE haggle_rules SET mode = ?, max_discount_pct = ?, floor_price_minor = ?, ' +
      'auto_counter = ?, active = 1, updated_at = ? WHERE id = ?',
    ).bind(mode, pct, floor, autoCounter, now, existing.id).run();
  } else {
    await actor.db.prepare(
      'INSERT INTO haggle_rules (id, country_code, listing_id, seller_id, mode, ' +
      'max_discount_pct, floor_price_minor, auto_counter, active, created_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
    ).bind(crypto.randomUUID(), actor.country, listingId, actor.user.id, mode,
      pct, floor, autoCounter, now, now).run();
  }
  const rule = await actor.db.prepare('SELECT * FROM haggle_rules WHERE listing_id = ?')
    .bind(listingId).first<HaggleRuleRow>();
  return jsonNoStore(haggleView(rule, listing, true));
}

async function getHaggleRule(actor: Actor, listingId: string): Promise<Response> {
  const listing = await loadListing(actor, listingId);
  if (!listing) return notFound('listing');
  const rule = await actor.db.prepare(
    'SELECT * FROM haggle_rules WHERE listing_id = ? AND country_code = ?',
  ).bind(listingId, actor.country).first<HaggleRuleRow>();
  return jsonNoStore(haggleView(rule, listing, listing.seller_id === actor.user.id));
}

async function deleteHaggleRule(actor: Actor, listingId: string): Promise<Response> {
  const res = await actor.db.prepare(
    'DELETE FROM haggle_rules WHERE listing_id = ? AND seller_id = ? AND country_code = ?',
  ).bind(listingId, actor.user.id, actor.country).run();
  if ((res.meta?.changes ?? 0) === 0) return notFound('haggle_rule');
  return jsonNoStore({ listing_id: listingId, enabled: false });
}

async function offerToInterested(actor: Actor, listingId: string, body: Body): Promise<Response> {
  const listing = await loadListing(actor, listingId);
  if (!listing || listing.seller_id !== actor.user.id || listing.status !== 'active') {
    return notFound('listing');
  }
  if (listingMode(listing) !== 'standard') return err(409, 'seller_offer_standard_only');
  if (listing.price_minor === null || listing.price_minor <= 0) {
    return invalid('price_required');
  }
  const amountMinor = body.amount === undefined && body.amount_minor === undefined
    ? null : moneyMinor(body, 'amount', 'amount_minor', { maxMajor: 1_000_000_000 });
  const pctRaw = body.discount_percent;
  const hasAmount = body.amount !== undefined && body.amount !== null
    || body.amount_minor !== undefined && body.amount_minor !== null;
  const hasPct = pctRaw !== undefined && pctRaw !== null;
  if (hasAmount === hasPct) return invalid('seller_offer_exactly_one');
  let finalMinor: number; let pct: number;
  if (hasPct) {
    if (typeof pctRaw !== 'number' || !Number.isFinite(pctRaw)
      || pctRaw <= 0 || pctRaw > 90) return invalid('discount_percent_invalid');
    pct = Math.round(pctRaw * 100) / 100;
    finalMinor = Math.round(listing.price_minor * (100 - pct) / 100);
  } else {
    if (amountMinor === null) return invalid('amount_invalid');
    finalMinor = amountMinor;
    pct = Math.round((1 - finalMinor / listing.price_minor) * 10000) / 100;
  }
  if (finalMinor <= 0 || finalMinor >= listing.price_minor) {
    return invalid('seller_offer_must_be_below_asking');
  }
  const message = maskContact(str(body.message)).slice(0, 500);
  const expiresHours = intIn(body.expires_in_hours, 1, 336, 72);
  if (expiresHours === null) return invalid('expires_in_hours_invalid');
  const now = Date.now();
  const last = await actor.db.prepare(
    'SELECT created_at FROM seller_offers WHERE listing_id = ? AND seller_id = ? ' +
    'ORDER BY created_at DESC LIMIT 1',
  ).bind(listingId, actor.user.id).first<{ created_at: number }>();
  if (last && now - last.created_at < 7 * DAY) return err(429, 'seller_offer_cooldown');
  // Interested = favorite / prior offer in this country (watches and
  // price-alerts land in Phase 6; their tables do not exist yet).
  const { results: interested } = await actor.db.prepare(
    'SELECT user_id AS id FROM favorites WHERE listing_id = ? AND country_code = ? ' +
    'UNION SELECT buyer_id AS id FROM listing_offers WHERE listing_id = ? ' +
    'AND country_code = ?',
  ).bind(listingId, actor.country, listingId, actor.country).all<{ id: string }>();
  const blocked = await blockedIds(actor);
  const recipients: string[] = [];
  for (const row of interested) {
    if (row.id === actor.user.id || blocked.has(row.id)) continue;
    if (await counterpartyOk(actor, row.id)) recipients.push(row.id);
    if (recipients.length >= 200) break;
  }
  if (recipients.length === 0) return err(409, 'no_interested_users');
  const expiresAt = now + expiresHours * HOUR;
  let sent = 0;
  for (const buyerId of recipients) {
    const id = crypto.randomUUID();
    try {
      await actor.db.prepare(
        'INSERT INTO seller_offers (id, country_code, listing_id, listing_title, ' +
        'seller_id, buyer_id, amount_minor, asking_price_minor, discount_percent, ' +
        'currency_code, message, status, source, history_json, expires_at, ' +
        "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', " +
        "'interested', ?, ?, ?, ?)",
      ).bind(id, actor.country, listingId, listing.title.slice(0, 120),
        actor.user.id, buyerId, finalMinor, listing.price_minor, pct,
        listing.currency_code, message,
        JSON.stringify([{ action: 'send', by: actor.user.id, at: now }]),
        expiresAt, now, now).run();
    } catch { continue; } // one pending seller offer per buyer already open
    sent++;
    await notify(actor, buyerId, 'seller_offer', `/listing/${listingId}`,
      `seller_offer:${id}`, { listing_id: listingId, offer_id: id, amount_minor: finalMinor });
  }
  if (sent === 0) return err(409, 'no_interested_users');
  return jsonNoStore({
    listing_id: listingId, amount: major(finalMinor), amount_minor: finalMinor,
    asking_price: major(listing.price_minor), asking_price_minor: listing.price_minor,
    discount_percent: pct, currency_code: listing.currency_code,
    message, status: 'pending', expires_at: expiresAt, recipients: sent,
    payment: 'offline_between_parties',
  });
}

async function followerOffer(actor: Actor, listingId: string, body: Body): Promise<Response> {
  const listing = await loadListing(actor, listingId);
  if (!listing || listing.seller_id !== actor.user.id || listing.status !== 'active') {
    return notFound('listing');
  }
  const pctRaw = body.discount_pct;
  const hours = intIn(body.hours, 1, 168, 24);
  if (typeof pctRaw !== 'number' || !Number.isFinite(pctRaw)
    || pctRaw < 1 || pctRaw > 50 || hours === null) return invalid('follower_offer_invalid');
  const pct = Math.round(pctRaw * 10) / 10;
  const cid = clientId(body, 'client_offer_id');
  if (cid === 'invalid') return invalid('client_offer_id_invalid');
  if (cid !== null) {
    const replay = await actor.db.prepare(
      'SELECT * FROM follower_offers WHERE seller_id = ? AND client_offer_id = ?',
    ).bind(actor.user.id, cid).first<Body>();
    if (replay) {
      if (replay.listing_id !== listingId || replay.discount_pct !== pct
        || replay.hours !== hours) return err(409, 'client_offer_id_conflict');
      return jsonNoStore({ offer: replay, followers_notified: 0, idempotent_replay: true });
    }
  }
  const now = Date.now();
  const expiresAt = now + hours * HOUR;
  const id = crypto.randomUUID();
  await actor.db.prepare(
    'INSERT INTO follower_offers (id, country_code, listing_id, seller_id, ' +
    'discount_pct, hours, client_offer_id, expires_at, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(id, actor.country, listingId, actor.user.id, pct, hours, cid, expiresAt, now).run();
  const { results: followers } = await actor.db.prepare(
    "SELECT follower_id AS id FROM follows WHERE target_type = 'seller' " +
    'AND target_id = ? AND country_code = ? LIMIT 200',
  ).bind(actor.user.id, actor.country).all<{ id: string }>();
  const blocked = await blockedIds(actor);
  let sent = 0;
  for (const follower of followers) {
    if (blocked.has(follower.id)) continue;
    if (!(await counterpartyOk(actor, follower.id))) continue;
    await notify(actor, follower.id, 'follower_offer', `/listing/${listingId}`,
      `follower_offer:${id}:${follower.id}`,
      { listing_id: listingId, discount_pct: pct, expires_at: expiresAt });
    sent++;
  }
  return jsonNoStore({
    offer: {
      id, listing_id: listingId, seller_id: actor.user.id,
      country_code: actor.country, discount_pct: pct, hours,
      expires_at: expiresAt, created_at: now,
    },
    followers_notified: sent,
  });
}

// --- viewings + stake -------------------------------------------------------
interface ViewingRow {
  id: string; country_code: string; listing_id: string; listing_title: string;
  conversation_id: string | null; buyer_id: string; seller_id: string;
  proposer_id: string; proposed_at: number; place_name: string;
  note: string | null; status: string; history_json: string;
  no_show_json: string; client_viewing_id: string | null;
  stake_tier: number | null; stake_status: string | null;
  stake_dispute_until: number | null; stake_dispute_json: string | null;
  stake_code_attempts: number; buyer_checked_in_at: number | null;
  seller_checked_in_at: number | null; created_at: number; updated_at: number;
}
interface StakeRow {
  viewing_id: string; role: string; country_code: string; user_id: string;
  amount: number; status: string; code_hash: string | null;
  placed_at: number; checkin_at: number | null; mutual_confirmed: number;
  settled_at: number | null;
}
const SAFETY_TIP_CODES = [
  'meet_public_place', 'bring_companion', 'inspect_before_paying',
  'no_advance_transfer', 'pay_at_public_meeting', 'platform_intermediary',
  'keep_chat_in_app', 'verify_documents', 'share_meeting_details',
  'trust_your_instinct',
];
async function stakesOf(actor: Actor, viewingId: string): Promise<StakeRow[]> {
  const { results } = await actor.db.prepare(
    'SELECT * FROM viewing_stakes WHERE viewing_id = ? AND country_code = ?',
  ).bind(viewingId, actor.country).all<StakeRow>();
  return results;
}
function stakeView(row: ViewingRow, stakes: StakeRow[], viewerId: string): Body | null {
  if (row.stake_tier === null) return null;
  const role = row.seller_id === viewerId ? 'seller' : 'buyer';
  const other = role === 'buyer' ? 'seller' : 'buyer';
  const party = (name: string): Body => {
    const stake = stakes.find((s) => s.role === name);
    const checkedInAt = name === 'buyer' ? row.buyer_checked_in_at : row.seller_checked_in_at;
    if (!stake) return { staked: false, checked_in: checkedInAt !== null };
    return {
      staked: true, amount: stake.amount, status: stake.status,
      checked_in: stake.checkin_at !== null || checkedInAt !== null,
      checkin_at: stake.checkin_at ?? checkedInAt,
      mutual_confirmed: stake.mutual_confirmed === 1,
    };
  };
  const dispute = parseJson<Body | null>(row.stake_dispute_json, null);
  return {
    tier: row.stake_tier, status: row.stake_status,
    mine: party(role), theirs: party(other),
    dispute_until: row.stake_dispute_until,
    dispute_status: dispute?.status ?? null,
    my_dispute: dispute?.by === viewerId,
    tiers: STAKE_TIERS, checkin_grace_minutes: 60,
    dispute_window_hours: 48, burn_destination: 'community_pool',
    coins: 'earned_only_never_money',
  };
}
async function viewingView(actor: Actor, row: ViewingRow): Promise<Body> {
  return {
    id: row.id, listing_id: row.listing_id, listing_title: row.listing_title,
    conversation_id: row.conversation_id, country_code: row.country_code,
    buyer_id: row.buyer_id, seller_id: row.seller_id,
    proposer_id: row.proposer_id, is_proposer: row.proposer_id === actor.user.id,
    role: row.seller_id === actor.user.id ? 'seller' : 'buyer',
    proposed_at: row.proposed_at,
    proposed_at_iso: new Date(row.proposed_at).toISOString(),
    place_name: row.place_name, note: row.note, status: row.status,
    history: historyOf(row),
    no_show_reported_by: parseJson<string[]>(row.no_show_json, []),
    stake: stakeView(row, await stakesOf(actor, row.id), actor.user.id),
    created_at: row.created_at, updated_at: row.updated_at,
    safety: { safety_url: '/safety', tip_codes: SAFETY_TIP_CODES },
  };
}
async function loadViewing(actor: Actor, viewingId: string,
  allowBlocked = false): Promise<ViewingRow | null> {
  const row = await actor.db.prepare(
    'SELECT * FROM viewing_appointments WHERE id = ? AND country_code = ?',
  ).bind(viewingId, actor.country).first<ViewingRow>();
  if (!row || (actor.user.id !== row.buyer_id && actor.user.id !== row.seller_id)) return null;
  if (!allowBlocked) {
    const other = row.buyer_id === actor.user.id ? row.seller_id : row.buyer_id;
    if (await blockedBetween(actor, actor.user.id, other)) return null;
  }
  return row;
}
async function coinBalance(actor: Actor, userId: string): Promise<number> {
  const row = await actor.db.prepare(
    'SELECT COALESCE(SUM(delta), 0) AS balance FROM coins_ledger ' +
    'WHERE user_id = ? AND country_code = ?',
  ).bind(userId, actor.country).first<{ balance: number }>();
  return row?.balance ?? 0;
}
/** Idempotent earned-coin move; returns false if the key already ran. */
async function coinMove(actor: Actor, userId: string, delta: number,
  reason: string, viewingId: string, key: string): Promise<boolean> {
  const existing = await actor.db.prepare(
    'SELECT id FROM coins_ledger WHERE idempotency_key = ?',
  ).bind(key).first<{ id: string }>();
  if (existing) return false;
  const balance = await coinBalance(actor, userId);
  if (balance + delta < 0) throw new Error('coins_insufficient');
  await actor.db.prepare(
    'INSERT INTO coins_ledger (id, user_id, country_code, delta, balance_after, ' +
    'reason, ref_type, ref_id, idempotency_key, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(crypto.randomUUID(), userId, actor.country, delta, balance + delta,
    reason, 'viewing', viewingId, key, Date.now()).run();
  return true;
}
async function refundStake(actor: Actor, row: ViewingRow, stake: StakeRow): Promise<void> {
  if (stake.status === 'refunded') return;
  const hold = await actor.db.prepare(
    'SELECT id FROM coins_ledger WHERE idempotency_key = ?',
  ).bind(`meetup_stake_hold:${row.id}:${stake.user_id}`).first<{ id: string }>();
  if (hold) {
    await coinMove(actor, stake.user_id, stake.amount, 'meetup_stake_refund',
      row.id, `meetup_stake_refund:${row.id}:${stake.user_id}`);
  }
  await actor.db.prepare(
    "UPDATE viewing_stakes SET status = 'refunded', settled_at = ? " +
    'WHERE viewing_id = ? AND role = ?',
  ).bind(Date.now(), row.id, stake.role).run();
}
async function burnStake(actor: Actor, row: ViewingRow, stake: StakeRow): Promise<void> {
  if (stake.status === 'burned') return;
  const now = Date.now();
  const key = `meetup_stake_burn:${row.id}:${stake.user_id}`;
  const already = await actor.db.prepare(
    'SELECT id FROM coins_community_pool_ledger WHERE idempotency_key = ?',
  ).bind(key).first<{ id: string }>();
  if (!already) {
    await actor.db.batch([
      actor.db.prepare(
        'INSERT INTO coins_community_pool_ledger (id, country_code, viewing_id, ' +
        'user_id, amount, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).bind(crypto.randomUUID(), actor.country, row.id, stake.user_id,
        stake.amount, key, now),
      actor.db.prepare(
        'INSERT INTO coins_community_pool (country_code, burned_total, created_at, ' +
        'updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(country_code) DO UPDATE SET ' +
        'burned_total = burned_total + excluded.burned_total, ' +
        'updated_at = excluded.updated_at',
      ).bind(actor.country, stake.amount, now, now),
    ]);
  }
  const other = stake.role === 'buyer' ? row.seller_id : row.buyer_id;
  const noShow = parseJson<string[]>(row.no_show_json, []);
  if (!noShow.includes(other)) noShow.push(other);
  await actor.db.batch([
    actor.db.prepare(
      "UPDATE viewing_stakes SET status = 'burned', settled_at = ? " +
      'WHERE viewing_id = ? AND role = ?',
    ).bind(now, row.id, stake.role),
    actor.db.prepare(
      'UPDATE viewing_appointments SET no_show_json = ?, updated_at = ? WHERE id = ?',
    ).bind(JSON.stringify(noShow), now, row.id),
  ]);
}
/** Lazy stake settlement (legacy sweep semantics, run on read/action). */
async function settleStakes(actor: Actor, row: ViewingRow): Promise<ViewingRow> {
  if (row.stake_tier === null || row.stake_status === 'settled') return row;
  const now = Date.now();
  let stakes = await stakesOf(actor, row.id);
  if (row.stake_status === 'pending_settlement' || row.stake_status === 'disputed') {
    if (row.stake_dispute_until !== null && now >= row.stake_dispute_until) {
      for (const stake of stakes) {
        if (stake.status === 'pending_burn') await burnStake(actor, row, stake);
      }
      stakes = await stakesOf(actor, row.id);
      const remaining = stakes.some((s) =>
        ['held', 'checked_in', 'pending_burn', 'disputed', 'placing'].includes(s.status));
      if (!remaining) {
        await actor.db.prepare(
          "UPDATE viewing_appointments SET stake_status = 'settled', updated_at = ? " +
          'WHERE id = ?',
        ).bind(now, row.id).run();
      }
    }
    const fresh = await actor.db.prepare(
      'SELECT * FROM viewing_appointments WHERE id = ?',
    ).bind(row.id).first<ViewingRow>();
    return fresh ?? row;
  }
  const graceEnd = row.proposed_at + 60 * 60_000;
  const checked = new Set<string>();
  if (row.buyer_checked_in_at !== null) checked.add('buyer');
  if (row.seller_checked_in_at !== null) checked.add('seller');
  for (const s of stakes) if (s.checkin_at !== null) checked.add(s.role);
  const held = stakes.filter((s) => s.status === 'held' || s.status === 'checked_in');
  if (now < graceEnd) {
    // Both checked in early: refund immediately (undisputable).
    if (held.length > 0 && checked.size === 2
      && held.every((s) => checked.has(s.role))) {
      for (const stake of held) await refundStake(actor, row, stake);
      await actor.db.prepare(
        "UPDATE viewing_appointments SET stake_status = 'settled', updated_at = ? " +
        'WHERE id = ?',
      ).bind(now, row.id).run();
      const fresh = await actor.db.prepare(
        'SELECT * FROM viewing_appointments WHERE id = ?',
      ).bind(row.id).first<ViewingRow>();
      return fresh ?? row;
    }
    return row;
  }
  if (held.length === 0) return row;
  const bothStaked = stakes.length === 2;
  let pendingBurn = false;
  for (const stake of held) {
    const other = stake.role === 'buyer' ? 'seller' : 'buyer';
    if (checked.has(stake.role) || (!checked.has(other) && !bothStaked)) {
      await refundStake(actor, row, stake);
    } else {
      pendingBurn = true;
      await actor.db.prepare(
        "UPDATE viewing_stakes SET status = 'pending_burn' " +
        'WHERE viewing_id = ? AND role = ?',
      ).bind(row.id, stake.role).run();
    }
  }
  await actor.db.prepare(
    'UPDATE viewing_appointments SET stake_status = ?, stake_dispute_until = ?, ' +
    'updated_at = ? WHERE id = ?',
  ).bind(pendingBurn ? 'pending_settlement' : 'settled',
    pendingBurn ? graceEnd + 48 * HOUR : row.stake_dispute_until, now, row.id).run();
  const fresh = await actor.db.prepare(
    'SELECT * FROM viewing_appointments WHERE id = ?',
  ).bind(row.id).first<ViewingRow>();
  return fresh ?? row;
}
async function refundAllStakes(actor: Actor, row: ViewingRow): Promise<void> {
  if (row.stake_tier === null || row.stake_status === 'settled') return;
  for (const stake of await stakesOf(actor, row.id)) {
    if (['held', 'checked_in', 'placing'].includes(stake.status)) {
      await refundStake(actor, row, stake);
    }
  }
  await actor.db.prepare(
    "UPDATE viewing_appointments SET stake_status = 'settled', updated_at = ? WHERE id = ?",
  ).bind(Date.now(), row.id).run();
}

async function proposeViewing(actor: Actor, body: Body): Promise<Response> {
  const listingId = str(body.listing_id);
  const placeName = str(body.place_name);
  const noteRaw = str(body.note);
  const cid = clientId(body, 'client_viewing_id');
  if (!listingId || listingId.length > 80) return invalid('listing_id_invalid');
  if (placeName.length < 3 || placeName.length > 120) return invalid('place_name_invalid');
  if (noteRaw.length > 500) return invalid('note_too_long');
  if (cid === 'invalid') return invalid('client_viewing_id_invalid');
  const proposedAt = typeof body.proposed_at === 'number'
    ? body.proposed_at
    : typeof body.proposed_at === 'string' ? Date.parse(body.proposed_at) : NaN;
  if (!Number.isFinite(proposedAt)) return invalid('proposed_at_invalid');
  if (cid !== null) {
    const replay = await actor.db.prepare(
      'SELECT * FROM viewing_appointments WHERE proposer_id = ? AND client_viewing_id = ?',
    ).bind(actor.user.id, cid).first<ViewingRow>();
    if (replay) {
      if (replay.listing_id !== listingId || replay.proposed_at !== proposedAt
        || replay.place_name !== maskContact(placeName)) {
        return err(409, 'client_viewing_id_conflict');
      }
      return jsonNoStore({ ...await viewingView(actor, replay), idempotent_replay: true });
    }
  }
  const listing = await loadListing(actor, listingId);
  if (!listing || listing.status !== 'active') return notFound('listing');
  if (listing.seller_id === actor.user.id) return invalid('own_listing_viewing');
  if (await blockedBetween(actor, actor.user.id, listing.seller_id)) {
    return err(403, 'contact_unavailable');
  }
  const now = Date.now();
  if (proposedAt < now + 30 * 60_000) return invalid('proposed_at_too_soon');
  if (proposedAt > now + 30 * DAY) return invalid('proposed_at_too_far');
  if (maskContact(placeName) !== placeName) return invalid('place_name_contact_info');
  let conversationId: string | null = null;
  const convoRaw = str(body.conversation_id);
  if (convoRaw) {
    const convo = await actor.db.prepare(
      'SELECT id FROM conversations WHERE id = ? AND country_code = ?',
    ).bind(convoRaw, actor.country).first<{ id: string }>();
    if (!convo) return invalid('conversation_id_invalid');
    const { results: parts } = await actor.db.prepare(
      'SELECT user_id FROM conversation_participants WHERE conversation_id = ? ' +
      'AND left_at IS NULL',
    ).bind(convoRaw).all<{ user_id: string }>();
    const ids = new Set(parts.map((p) => p.user_id));
    if (!ids.has(actor.user.id) || !ids.has(listing.seller_id)) {
      return invalid('conversation_id_invalid');
    }
    conversationId = convoRaw;
  }
  const recent = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM viewing_appointments WHERE proposer_id = ? ' +
    'AND country_code = ? AND created_at >= ?',
  ).bind(actor.user.id, actor.country, now - DAY).first<{ n: number }>();
  if ((recent?.n ?? 0) >= 10) return err(429, 'viewing_daily_cap');
  const id = crypto.randomUUID();
  try {
    await actor.db.prepare(
      'INSERT INTO viewing_appointments (id, country_code, listing_id, listing_title, ' +
      'conversation_id, buyer_id, seller_id, proposer_id, proposed_at, place_name, ' +
      'note, status, history_json, client_viewing_id, created_at, updated_at) ' +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?, ?)",
    ).bind(id, actor.country, listingId, listing.title.slice(0, 120),
      conversationId, actor.user.id, listing.seller_id, actor.user.id,
      proposedAt, placeName, noteRaw ? maskContact(noteRaw) : null,
      JSON.stringify([{ action: 'propose', by: actor.user.id, at: now }]),
      cid, now, now).run();
  } catch {
    return err(409, 'viewing_pending_exists');
  }
  const row = await actor.db.prepare(
    'SELECT * FROM viewing_appointments WHERE id = ?',
  ).bind(id).first<ViewingRow>();
  await notify(actor, listing.seller_id, 'viewing', `/viewings/${id}`,
    `viewing:${id}:proposed`, { viewing_id: id, listing_id: listingId });
  return jsonNoStore(await viewingView(actor, row as ViewingRow));
}

async function myViewings(actor: Actor, url: URL): Promise<Response> {
  const status = url.searchParams.get('status');
  const statuses = ['proposed', 'accepted', 'declined', 'cancelled',
    'expired', 'completed', 'no_show_reported'];
  if (status !== null && !statuses.includes(status)) return invalid('status_invalid');
  const limit = clampLimit(url.searchParams.get('limit'), 50, 100);
  const { results } = await actor.db.prepare(
    'SELECT * FROM viewing_appointments WHERE country_code = ? ' +
    'AND (buyer_id = ? OR seller_id = ?) ' +
    (status ? 'AND status = ? ' : '') +
    'ORDER BY proposed_at ASC, id ASC LIMIT ?',
  ).bind(...(status
    ? [actor.country, actor.user.id, actor.user.id, status, limit]
    : [actor.country, actor.user.id, actor.user.id, limit]))
    .all<ViewingRow>();
  const blocked = await blockedIds(actor);
  const items: Body[] = [];
  for (const raw of results) {
    const other = raw.seller_id === actor.user.id ? raw.buyer_id : raw.seller_id;
    if (blocked.has(other)) continue;
    items.push(await viewingView(actor, await settleStakes(actor, raw)));
  }
  return jsonNoStore({ items, country_code: actor.country });
}

async function transitionViewing(actor: Actor, viewingId: string,
  action: string): Promise<Response> {
  const row = await loadViewing(actor, viewingId, action === 'cancel');
  if (!row) return notFound('viewing');
  const now = Date.now();
  const isProposer = row.proposer_id === actor.user.id;
  let newStatus: string | null = null;
  let error: string | null = null;
  if (action === 'accept' || action === 'decline') {
    if (isProposer) error = 'proposer_cannot_respond';
    else if (row.status !== 'proposed') error = 'not_proposed';
    else if (now >= row.proposed_at) error = 'already_passed';
    else newStatus = action === 'accept' ? 'accepted' : 'declined';
  } else if (action === 'cancel') {
    if (!['proposed', 'accepted'].includes(row.status)) error = 'not_cancellable';
    else if (now >= row.proposed_at) error = 'already_passed';
    else newStatus = 'cancelled';
  } else if (action === 'complete') {
    if (row.status !== 'accepted') error = 'not_accepted';
    else if (now < row.proposed_at) error = 'not_yet_due';
    else newStatus = 'completed';
  }
  if (error !== null || newStatus === null) return err(409, `viewing_${error ?? 'invalid'}`);
  const history = pushHistory(row, { action, by: actor.user.id, at: now });
  const claim = await actor.db.prepare(
    'UPDATE viewing_appointments SET status = ?, history_json = ?, updated_at = ? ' +
    'WHERE id = ? AND status = ?',
  ).bind(newStatus, history, now, viewingId, row.status).run();
  if ((claim.meta?.changes ?? 0) === 0) return err(409, 'viewing_state_changed');
  let fresh = await actor.db.prepare(
    'SELECT * FROM viewing_appointments WHERE id = ?',
  ).bind(viewingId).first<ViewingRow>() as ViewingRow;
  if (action === 'cancel' || action === 'decline') {
    await refundAllStakes(actor, fresh);
    fresh = await actor.db.prepare(
      'SELECT * FROM viewing_appointments WHERE id = ?',
    ).bind(viewingId).first<ViewingRow>() as ViewingRow;
  }
  const other = fresh.buyer_id === actor.user.id ? fresh.seller_id : fresh.buyer_id;
  await notify(actor, other, 'viewing', `/viewings/${viewingId}`,
    `viewing:${viewingId}:${action}:${now}`,
    { viewing_id: viewingId, listing_id: fresh.listing_id, action });
  return jsonNoStore(await viewingView(actor, await settleStakes(actor, fresh)));
}

async function reportNoShow(actor: Actor, viewingId: string, body: Body): Promise<Response> {
  const note = str(body.note);
  if (note.length > 500) return invalid('note_too_long');
  const row = await loadViewing(actor, viewingId, true);
  if (!row) return notFound('viewing');
  const reported = parseJson<string[]>(row.no_show_json, []);
  if (reported.includes(actor.user.id)) return err(409, 'no_show_already_reported');
  const now = Date.now();
  const effective = ['accepted', 'no_show_reported', 'completed'].includes(row.status)
    ? 'accepted' : row.status;
  if (effective !== 'accepted') return err(409, 'viewing_not_accepted');
  if (now < row.proposed_at) return err(409, 'viewing_not_yet_due');
  if (now > row.proposed_at + 7 * DAY) return err(409, 'viewing_report_window_closed');
  const other = row.buyer_id === actor.user.id ? row.seller_id : row.buyer_id;
  const history = pushHistory(row, { action: 'report_no_show', by: actor.user.id, at: now });
  const claim = await actor.db.prepare(
    "UPDATE viewing_appointments SET status = 'no_show_reported', no_show_json = ?, " +
    'history_json = ?, updated_at = ? WHERE id = ? AND no_show_json = ?',
  ).bind(JSON.stringify([...reported, actor.user.id]), history, now,
    viewingId, row.no_show_json).run();
  if ((claim.meta?.changes ?? 0) === 0) return err(409, 'no_show_already_reported');
  const reportId = crypto.randomUUID();
  await actor.db.prepare(
    'INSERT OR IGNORE INTO reports (id, country_code, reporter_id, target_type, ' +
    'target_id, reason, details, status, created_at) ' +
    "VALUES (?, ?, ?, 'user', ?, 'other', ?, 'open', ?)",
  ).bind(reportId, actor.country, actor.user.id, other,
    `viewing_no_show:${viewingId}${note ? `:${maskContact(note)}` : ''}`, now).run();
  const fresh = await actor.db.prepare(
    'SELECT * FROM viewing_appointments WHERE id = ?',
  ).bind(viewingId).first<ViewingRow>() as ViewingRow;
  const view = await viewingView(actor, await settleStakes(actor, fresh));
  view.report = { id: reportId, status: 'received' };
  return jsonNoStore(view);
}

async function stakeOnViewing(actor: Actor, viewingId: string, body: Body): Promise<Response> {
  const tier = body.tier;
  if (typeof tier !== 'number' || !STAKE_TIERS.includes(tier)) {
    return invalid('stake_tier_invalid');
  }
  const row = await loadViewing(actor, viewingId);
  if (!row) return notFound('viewing');
  const now = Date.now();
  if (row.status !== 'accepted') return err(409, 'stake_requires_accepted_viewing');
  if (now >= row.proposed_at) return err(409, 'stake_after_appointment_time');
  const role = row.seller_id === actor.user.id ? 'seller' : 'buyer';
  const stakes = await stakesOf(actor, viewingId);
  if (stakes.some((s) => s.role === role)) return err(409, 'stake_already_placed');
  if (row.stake_tier !== null && row.stake_tier !== tier) {
    return invalid('stake_tier_must_match_counterparty');
  }
  if (actor.user.email_verified_at === null && actor.user.phone_verified_at === null) {
    return err(403, 'stake_requires_verified_account');
  }
  const concurrent = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM viewing_stakes WHERE country_code = ? AND user_id = ? ' +
    "AND status IN ('held', 'checked_in', 'placing')",
  ).bind(actor.country, actor.user.id).first<{ n: number }>();
  if ((concurrent?.n ?? 0) >= 5) return err(429, 'stake_concurrent_cap');
  const pair = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM viewing_appointments WHERE buyer_id = ? ' +
    'AND seller_id = ? AND stake_tier IS NOT NULL AND created_at >= ? AND id <> ?',
  ).bind(row.buyer_id, row.seller_id, now - 30 * DAY, viewingId)
    .first<{ n: number }>();
  if ((pair?.n ?? 0) >= 3) return err(429, 'stake_pair_cap');
  if ((await coinBalance(actor, actor.user.id)) < tier) {
    return err(422, 'coins_insufficient');
  }
  const code = randomCode(6);
  const codeHash = await sha256Hex(`stake-checkin:${viewingId}:${actor.user.id}:${code}`);
  try {
    await actor.db.prepare(
      'INSERT INTO viewing_stakes (viewing_id, role, country_code, user_id, amount, ' +
      "status, code_hash, placed_at) VALUES (?, ?, ?, ?, ?, 'placing', ?, ?)",
    ).bind(viewingId, role, actor.country, actor.user.id, tier, codeHash, now).run();
  } catch { return err(409, 'stake_already_placed'); }
  try {
    await coinMove(actor, actor.user.id, -tier, 'meetup_stake_hold', viewingId,
      `meetup_stake_hold:${viewingId}:${actor.user.id}`);
  } catch {
    await actor.db.prepare(
      'DELETE FROM viewing_stakes WHERE viewing_id = ? AND role = ? AND status = \'placing\'',
    ).bind(viewingId, role).run();
    return err(422, 'coins_insufficient');
  }
  await actor.db.batch([
    actor.db.prepare(
      "UPDATE viewing_stakes SET status = 'held' WHERE viewing_id = ? AND role = ?",
    ).bind(viewingId, role),
    actor.db.prepare(
      "UPDATE viewing_appointments SET stake_tier = ?, stake_status = 'open', " +
      'updated_at = ? WHERE id = ?',
    ).bind(tier, now, viewingId),
  ]);
  const fresh = await actor.db.prepare(
    'SELECT * FROM viewing_appointments WHERE id = ?',
  ).bind(viewingId).first<ViewingRow>() as ViewingRow;
  const other = role === 'buyer' ? row.seller_id : row.buyer_id;
  await notify(actor, other, 'viewing_stake', `/viewings/${viewingId}`,
    `viewing:${viewingId}:stake:${actor.user.id}`,
    { viewing_id: viewingId, amount: tier });
  const view = await viewingView(actor, fresh);
  const stake = view.stake as Body;
  stake.my_checkin_code = code; // shown once, to its owner only
  stake.balance = await coinBalance(actor, actor.user.id);
  return jsonNoStore(view);
}

async function regenerateStakeCode(actor: Actor, viewingId: string): Promise<Response> {
  const row = await loadViewing(actor, viewingId);
  if (!row) return notFound('viewing');
  const role = row.seller_id === actor.user.id ? 'seller' : 'buyer';
  const stake = (await stakesOf(actor, viewingId)).find((s) => s.role === role);
  if (!stake || !['held', 'checked_in'].includes(stake.status)) {
    return err(409, 'stake_not_held');
  }
  const code = randomCode(6);
  await actor.db.prepare(
    'UPDATE viewing_stakes SET code_hash = ? WHERE viewing_id = ? AND role = ?',
  ).bind(await sha256Hex(`stake-checkin:${viewingId}:${actor.user.id}:${code}`),
    viewingId, role).run();
  return jsonNoStore({ my_checkin_code: code });
}

async function checkInViewing(actor: Actor, viewingId: string, body: Body): Promise<Response> {
  const code = str(body.code);
  if (code.length > 12) return invalid('code_invalid');
  const row = await loadViewing(actor, viewingId);
  if (!row) return notFound('viewing');
  if (row.stake_tier === null) return err(409, 'stake_none');
  if (!['accepted', 'completed'].includes(row.status)) {
    return err(409, 'checkin_viewing_not_accepted');
  }
  const now = Date.now();
  if (now < row.proposed_at - 30 * 60_000) return err(409, 'checkin_not_open_yet');
  if (now > row.proposed_at + 60 * 60_000) return err(409, 'checkin_window_closed');
  const role = row.seller_id === actor.user.id ? 'seller' : 'buyer';
  const other = role === 'buyer' ? 'seller' : 'buyer';
  const stakes = await stakesOf(actor, viewingId);
  if (code) {
    const otherStake = stakes.find((s) => s.role === other);
    if (row.stake_code_attempts >= 5) return err(429, 'checkin_code_locked');
    const expected = otherStake?.code_hash ?? '';
    const otherId = other === 'buyer' ? row.buyer_id : row.seller_id;
    const actual = await sha256Hex(`stake-checkin:${viewingId}:${otherId}:${code}`);
    if (!expected || !timingSafeEqual(expected, actual)) {
      await actor.db.prepare(
        'UPDATE viewing_appointments SET stake_code_attempts = stake_code_attempts + 1 ' +
        'WHERE id = ?',
      ).bind(viewingId).run();
      return invalid('checkin_code_invalid');
    }
  }
  const myCol = role === 'buyer' ? 'buyer_checked_in_at' : 'seller_checked_in_at';
  const otherCol = other === 'buyer' ? 'buyer_checked_in_at' : 'seller_checked_in_at';
  await actor.db.prepare(
    `UPDATE viewing_appointments SET ${myCol} = ?` +
    (code ? `, ${otherCol} = ?` : '') + ', updated_at = ? WHERE id = ?',
  ).bind(...(code ? [now, now, now, viewingId] : [now, now, viewingId])).run();
  await actor.db.prepare(
    'UPDATE viewing_stakes SET checkin_at = COALESCE(checkin_at, ?), ' +
    "status = CASE WHEN status = 'held' THEN 'checked_in' ELSE status END, " +
    'mutual_confirmed = CASE WHEN ? THEN 1 ELSE mutual_confirmed END ' +
    'WHERE viewing_id = ? AND role = ?',
  ).bind(now, code ? 1 : 0, viewingId, role).run();
  if (code) {
    await actor.db.prepare(
      'UPDATE viewing_stakes SET checkin_at = COALESCE(checkin_at, ?), ' +
      "status = CASE WHEN status = 'held' THEN 'checked_in' ELSE status END, " +
      'mutual_confirmed = 1 WHERE viewing_id = ? AND role = ?',
    ).bind(now, viewingId, other).run();
  }
  const fresh = await actor.db.prepare(
    'SELECT * FROM viewing_appointments WHERE id = ?',
  ).bind(viewingId).first<ViewingRow>() as ViewingRow;
  return jsonNoStore(await viewingView(actor, await settleStakes(actor, fresh)));
}

async function disputeStake(actor: Actor, viewingId: string, body: Body): Promise<Response> {
  const reason = str(body.reason);
  if (reason.length < 3 || reason.length > 500) return invalid('reason_invalid');
  const row = await loadViewing(actor, viewingId, true);
  if (!row) return notFound('viewing');
  const settled = await settleStakes(actor, row);
  const role = settled.seller_id === actor.user.id ? 'seller' : 'buyer';
  const stake = (await stakesOf(actor, viewingId)).find((s) => s.role === role);
  const now = Date.now();
  if (!stake || stake.status !== 'pending_burn'
    || settled.stake_dispute_until === null || now > settled.stake_dispute_until) {
    return err(409, 'stake_dispute_not_open');
  }
  const dispute = {
    by: actor.user.id, role, reason: maskContact(reason),
    status: 'pending', at: now,
  };
  const claim = await actor.db.prepare(
    "UPDATE viewing_stakes SET status = 'disputed' WHERE viewing_id = ? " +
    "AND role = ? AND status = 'pending_burn'",
  ).bind(viewingId, role).run();
  if ((claim.meta?.changes ?? 0) === 0) return err(409, 'stake_dispute_not_open');
  await actor.db.prepare(
    "UPDATE viewing_appointments SET stake_status = 'disputed', " +
    'stake_dispute_json = ?, updated_at = ? WHERE id = ?',
  ).bind(JSON.stringify(dispute), now, viewingId).run();
  const fresh = await actor.db.prepare(
    'SELECT * FROM viewing_appointments WHERE id = ?',
  ).bind(viewingId).first<ViewingRow>() as ViewingRow;
  return jsonNoStore(await viewingView(actor, fresh));
}

// --- deals / receipts / stories ---------------------------------------------
interface DealRow {
  id: string; country_code: string; listing_id: string; listing_title: string;
  category_id: string | null; city_id: string | null; seller_id: string;
  buyer_id: string; initiator_id: string; asking_price_minor: number | null;
  final_price_minor: number; currency_code: string | null; status: string;
  consent_json: string; source: string; receipt_id: string | null;
  condition: string | null; client_deal_id: string | null;
  history_json: string; confirmed_at: number | null; expires_at: number | null;
  delivery_pin_hash: string | null; delivery_pin_salt: string | null;
  delivery_pin_created_by: string | null; delivery_pin_expires_at: number | null;
  delivery_attempts: number; delivered_at: number | null;
  delivered_by: string | null; created_at: number; updated_at: number;
}
function deliveryState(row: DealRow, now: number): string {
  if (row.delivered_at !== null) return 'delivered';
  if (!row.delivery_pin_hash) return 'none';
  if (row.delivery_attempts >= 5) return 'locked';
  if (row.delivery_pin_expires_at !== null && row.delivery_pin_expires_at <= now) {
    return 'expired';
  }
  return 'active';
}
function deliveryView(row: DealRow, viewerId: string, now: number): Body {
  const closes = row.delivered_at !== null ? row.delivered_at + 14 * DAY : null;
  return {
    state: deliveryState(row, now),
    pin_created_by_me: row.delivery_pin_created_by === viewerId,
    pin_expires_at: row.delivery_pin_expires_at,
    delivered_at: row.delivered_at,
    blind_rating_open: closes !== null && now < closes,
    blind_rating_closes_at: closes,
    blind_rating_window_days: 14,
  };
}
function dealView(row: DealRow, viewerId: string): Body {
  const consent = parseJson<Record<string, boolean>>(row.consent_json, {});
  const now = Date.now();
  return {
    id: row.id, country_code: row.country_code, listing_id: row.listing_id,
    listing_title: row.listing_title, category: row.category_id,
    city: row.city_id, seller_id: row.seller_id, buyer_id: row.buyer_id,
    initiator_id: row.initiator_id,
    role: row.seller_id === viewerId ? 'seller' : 'buyer',
    asking_price: major(row.asking_price_minor),
    asking_price_minor: row.asking_price_minor,
    final_price: major(row.final_price_minor),
    final_price_minor: row.final_price_minor,
    currency_code: row.currency_code, status: row.status,
    consent_public: consent,
    public_display: row.status === 'confirmed'
      && Object.keys(consent).length === 2
      && Object.values(consent).every(Boolean),
    confirmed_at: row.confirmed_at, expires_at: row.expires_at,
    history: historyOf(row), created_at: row.created_at,
    updated_at: row.updated_at, source: row.source,
    delivery: row.status === 'confirmed' ? deliveryView(row, viewerId, now) : null,
    payment: 'offline_between_parties',
  };
}
async function lazyExpireDeal(actor: Actor, row: DealRow): Promise<DealRow> {
  const now = Date.now();
  if (row.status === 'pending' && row.expires_at !== null && row.expires_at <= now) {
    await actor.db.prepare(
      "UPDATE deal_confirmations SET status = 'expired', updated_at = ? " +
      "WHERE id = ? AND status = 'pending'",
    ).bind(now, row.id).run();
    return { ...row, status: 'expired', updated_at: now };
  }
  return row;
}
async function loadDeal(actor: Actor, dealId: string): Promise<DealRow | null> {
  const row = await actor.db.prepare(
    'SELECT * FROM deal_confirmations WHERE id = ? AND country_code = ?',
  ).bind(dealId, actor.country).first<DealRow>();
  if (!row || (actor.user.id !== row.seller_id && actor.user.id !== row.buyer_id)) {
    return null;
  }
  return lazyExpireDeal(actor, row);
}
async function markListingSold(actor: Actor, listingId: string, now: number): Promise<void> {
  await actor.db.prepare(
    "UPDATE listings SET status = 'sold', sold_at = ?, updated_at = ? " +
    "WHERE id = ? AND country_code = ? AND status IN ('active', 'paused')",
  ).bind(now, now, listingId, actor.country).run();
}

async function createDealConfirmation(actor: Actor, listingId: string,
  body: Body): Promise<Response> {
  const counterpartyId = str(body.counterparty_id);
  const finalMinor = moneyMinor(body, 'final_price', 'final_price_minor',
    { maxMajor: 1e12, minMajorExclusive: 1 });
  const cid = clientId(body, 'client_deal_id');
  if (!counterpartyId || counterpartyId.length > 120) return invalid('counterparty_invalid');
  if (finalMinor === null) return invalid('final_price_invalid');
  if (cid === 'invalid') return invalid('client_deal_id_invalid');
  if (cid !== null) {
    const replay = await actor.db.prepare(
      'SELECT * FROM deal_confirmations WHERE initiator_id = ? AND client_deal_id = ?',
    ).bind(actor.user.id, cid).first<DealRow>();
    if (replay) {
      if (replay.listing_id !== listingId || replay.final_price_minor !== finalMinor) {
        return err(409, 'client_deal_id_conflict');
      }
      return jsonNoStore({ ...dealView(replay, actor.user.id), idempotent_replay: true });
    }
  }
  const listing = await loadListing(actor, listingId);
  if (!listing || !['active', 'paused', 'sold'].includes(listing.status)) {
    return notFound('listing');
  }
  if (listingMode(listing) !== 'standard') return err(409, 'deal_standard_only');
  const parties = await resolveParties(actor, listing, counterpartyId);
  if ('error' in parties) return parties.error;
  const confirmed = await actor.db.prepare(
    "SELECT id FROM deal_confirmations WHERE listing_id = ? AND status = 'confirmed'",
  ).bind(listingId).first<{ id: string }>();
  if (confirmed) return err(409, 'deal_already_confirmed');
  const now = Date.now();
  const id = crypto.randomUUID();
  try {
    await actor.db.prepare(
      'INSERT INTO deal_confirmations (id, country_code, listing_id, listing_title, ' +
      'category_id, city_id, seller_id, buyer_id, initiator_id, asking_price_minor, ' +
      'final_price_minor, currency_code, status, consent_json, client_deal_id, ' +
      "history_json, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, " +
      "?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)",
    ).bind(id, actor.country, listingId, listing.title.slice(0, 120),
      listing.category_id, listing.city_id, parties.sellerId, parties.buyerId,
      actor.user.id, listing.price_minor, finalMinor, listing.currency_code,
      JSON.stringify({ [actor.user.id]: body.consent_public === true }), cid,
      JSON.stringify([{ action: 'propose', by: actor.user.id, at: now }]),
      now + 14 * DAY, now, now).run();
  } catch { return err(409, 'deal_pending_exists'); }
  const row = await actor.db.prepare('SELECT * FROM deal_confirmations WHERE id = ?')
    .bind(id).first<DealRow>();
  await notify(actor, counterpartyId, 'deal_confirmation', '/adjacent',
    `deal:${id}:propose`, { deal_id: id, listing_id: listingId });
  return jsonNoStore(dealView(row as DealRow, actor.user.id));
}

async function myDeals(actor: Actor, url: URL): Promise<Response> {
  const limit = clampLimit(url.searchParams.get('limit'), 50, 100);
  const { results } = await actor.db.prepare(
    'SELECT * FROM deal_confirmations WHERE country_code = ? ' +
    'AND (seller_id = ? OR buyer_id = ?) ORDER BY created_at DESC, id DESC LIMIT ?',
  ).bind(actor.country, actor.user.id, actor.user.id, limit).all<DealRow>();
  const blocked = await blockedIds(actor);
  const items: Body[] = [];
  for (const raw of results) {
    const other = raw.seller_id === actor.user.id ? raw.buyer_id : raw.seller_id;
    if (blocked.has(other)) continue;
    items.push(dealView(await lazyExpireDeal(actor, raw), actor.user.id));
  }
  return jsonNoStore({ items, country_code: actor.country });
}

async function respondDeal(actor: Actor, dealId: string, body: Body): Promise<Response> {
  const action = str(body.action);
  if (!['confirm', 'reject', 'cancel'].includes(action)) return invalid('action_invalid');
  const row = await loadDeal(actor, dealId);
  if (!row) return notFound('deal_confirmation');
  if (row.status !== 'pending') return err(409, 'deal_invalid_transition');
  const isInitiator = row.initiator_id === actor.user.id;
  if (action === 'cancel' && !isInitiator) return err(403, 'initiator_only_cancel');
  if (action !== 'cancel' && isInitiator) return err(403, 'counterparty_only_respond');
  const now = Date.now();
  const consent = parseJson<Record<string, boolean>>(row.consent_json, {});
  let status = 'cancelled';
  if (action === 'confirm') {
    const finalMinor = moneyMinor(body, 'final_price', 'final_price_minor',
      { maxMajor: 1e12, minMajorExclusive: 1 });
    if (finalMinor === null || Math.abs(finalMinor - row.final_price_minor) > 1) {
      return invalid('final_price_mismatch');
    }
    consent[actor.user.id] = body.consent_public === true;
    status = 'confirmed';
  } else if (action === 'reject') status = 'rejected';
  const history = pushHistory(row, { action, by: actor.user.id, at: now });
  const claim = await actor.db.prepare(
    'UPDATE deal_confirmations SET status = ?, consent_json = ?, history_json = ?, ' +
    'confirmed_at = ?, updated_at = ? WHERE id = ? AND status = \'pending\'',
  ).bind(status, JSON.stringify(consent), history,
    action === 'confirm' ? now : row.confirmed_at, now, dealId).run();
  if ((claim.meta?.changes ?? 0) === 0) return err(409, 'deal_state_changed');
  if (action === 'confirm') await markListingSold(actor, row.listing_id, now);
  const fresh = await actor.db.prepare('SELECT * FROM deal_confirmations WHERE id = ?')
    .bind(dealId).first<DealRow>() as DealRow;
  const other = fresh.buyer_id === actor.user.id ? fresh.seller_id : fresh.buyer_id;
  await notify(actor, other, 'deal_confirmation', '/adjacent',
    `deal:${dealId}:${action}:${now}`, { deal_id: dealId, listing_id: row.listing_id });
  return jsonNoStore(dealView(fresh, actor.user.id));
}

async function confirmedDeal(actor: Actor, dealId: string):
  Promise<DealRow | { error: Response }> {
  const row = await loadDeal(actor, dealId);
  if (!row) return { error: notFound('deal_confirmation') };
  if (row.status !== 'confirmed') return { error: err(409, 'deal_not_confirmed') };
  return row;
}

async function createDeliveryPin(actor: Actor, dealId: string): Promise<Response> {
  const found = await confirmedDeal(actor, dealId);
  if ('error' in found) return found.error;
  const now = Date.now();
  if (deliveryState(found, now) === 'delivered') return err(409, 'already_delivered');
  const pin = randomCode(6);
  const salt = crypto.randomUUID().replaceAll('-', '');
  const hash = await sha256Hex(`${salt}:${pin}`);
  const expiresAt = now + 72 * HOUR;
  const claim = await actor.db.prepare(
    'UPDATE deal_confirmations SET delivery_pin_hash = ?, delivery_pin_salt = ?, ' +
    'delivery_pin_created_by = ?, delivery_pin_expires_at = ?, ' +
    'delivery_attempts = 0, updated_at = ? WHERE id = ? AND status = \'confirmed\' ' +
    'AND delivered_at IS NULL',
  ).bind(hash, salt, actor.user.id, expiresAt, now, dealId).run();
  if ((claim.meta?.changes ?? 0) === 0) return err(409, 'already_delivered');
  const other = found.buyer_id === actor.user.id ? found.seller_id : found.buyer_id;
  await notify(actor, other, 'delivery_pin', '/adjacent',
    `deal:${dealId}:pin:${now}`, { deal_id: dealId, listing_id: found.listing_id });
  return jsonNoStore({ deal_id: dealId, pin, pin_expires_at: expiresAt,
    instruction: 'share_at_handover_only' });
}

async function confirmDelivery(actor: Actor, dealId: string, body: Body): Promise<Response> {
  const pin = str(body.pin);
  if (pin.length < 4 || pin.length > 12) return invalid('pin_invalid');
  const found = await confirmedDeal(actor, dealId);
  if ('error' in found) return found.error;
  const now = Date.now();
  const state = deliveryState(found, now);
  if (state === 'delivered') {
    return jsonNoStore({ deal_id: dealId, delivered: true, already: true,
      ...deliveryView(found, actor.user.id, now) });
  }
  if (state === 'none') return err(409, 'delivery_pin_none');
  if (state === 'expired') return err(409, 'delivery_pin_expired');
  if (state === 'locked') return err(429, 'delivery_pin_locked');
  if (found.delivery_pin_created_by === actor.user.id) {
    return err(403, 'counterparty_confirms_delivery');
  }
  const actual = await sha256Hex(`${found.delivery_pin_salt ?? ''}:${pin}`);
  if (!found.delivery_pin_hash || !timingSafeEqual(found.delivery_pin_hash, actual)) {
    await actor.db.prepare(
      'UPDATE deal_confirmations SET delivery_attempts = delivery_attempts + 1 ' +
      'WHERE id = ? AND delivery_pin_hash = ?',
    ).bind(dealId, found.delivery_pin_hash).run();
    return invalid('delivery_pin_invalid');
  }
  const claim = await actor.db.prepare(
    'UPDATE deal_confirmations SET delivered_at = ?, delivered_by = ?, ' +
    'delivery_pin_hash = NULL, updated_at = ? WHERE id = ? ' +
    "AND status = 'confirmed' AND delivery_pin_hash = ? AND delivered_at IS NULL",
  ).bind(now, actor.user.id, now, dealId, found.delivery_pin_hash).run();
  if ((claim.meta?.changes ?? 0) === 0) return err(409, 'deal_state_changed');
  const fresh = await actor.db.prepare('SELECT * FROM deal_confirmations WHERE id = ?')
    .bind(dealId).first<DealRow>() as DealRow;
  const other = fresh.buyer_id === actor.user.id ? fresh.seller_id : fresh.buyer_id;
  await notify(actor, other, 'delivery_confirmed', '/adjacent',
    `deal:${dealId}:delivered`, { deal_id: dealId, listing_id: fresh.listing_id });
  return jsonNoStore({ deal_id: dealId, delivered: true,
    ...deliveryView(fresh, actor.user.id, now) });
}

interface DealRatingRow {
  id: string; country_code: string; deal_id: string; listing_id: string;
  listing_title: string; author_id: string; subject_id: string; role: string;
  stars: number; comment: string; would_deal_again: number | null;
  status: string; window_closes_at: number; revealed_at: number | null;
  created_at: number; updated_at: number;
}
function blindRatingView(row: DealRatingRow, viewerId: string): Body {
  const mine = row.author_id === viewerId;
  const view: Body = {
    id: row.id, deal_id: row.deal_id, listing_id: row.listing_id,
    listing_title: row.listing_title, country_code: row.country_code,
    role: row.role, mine, status: row.status, created_at: row.created_at,
    revealed_at: row.revealed_at, window_closes_at: row.window_closes_at,
  };
  if (mine || row.status === 'revealed') {
    view.stars = row.stars;
    view.comment = row.comment;
    view.would_deal_again = row.would_deal_again === null
      ? null : row.would_deal_again === 1;
  }
  return view;
}
/** Reveal due blind ratings once; publish into seller_ratings when the
 *  subject is the seller (its trigger requires listing seller = subject). */
async function revealBlindRatings(actor: Actor, deal: DealRow): Promise<boolean> {
  const { results: rows } = await actor.db.prepare(
    'SELECT * FROM deal_ratings WHERE deal_id = ? AND country_code = ? LIMIT 4',
  ).bind(deal.id, actor.country).all<DealRatingRow>();
  const hidden = rows.filter((r) => r.status === 'hidden');
  if (hidden.length === 0) return false;
  const now = Date.now();
  const authors = new Set(rows.map((r) => r.author_id));
  const both = authors.has(deal.seller_id) && authors.has(deal.buyer_id);
  const windowClosed = deal.delivered_at !== null && now >= deal.delivered_at + 14 * DAY;
  if (!both && !windowClosed) return false;
  let revealed = false;
  for (const row of hidden) {
    const claim = await actor.db.prepare(
      "UPDATE deal_ratings SET status = 'revealed', revealed_at = ?, updated_at = ? " +
      "WHERE id = ? AND status = 'hidden'",
    ).bind(now, now, row.id).run();
    if ((claim.meta?.changes ?? 0) === 0) continue;
    revealed = true;
    if (row.subject_id === deal.seller_id) {
      await actor.db.prepare(
        'INSERT OR IGNORE INTO seller_ratings (id, country_code, seller_id, buyer_id, ' +
        'listing_id, stars, body, status, client_id, created_at, updated_at) ' +
        "VALUES (?, ?, ?, ?, ?, ?, ?, 'visible', ?, ?, ?)",
      ).bind(row.id, actor.country, row.subject_id, row.author_id, row.listing_id,
        row.stars, row.comment, `blind:${row.id}`, now, now).run();
    }
  }
  if (revealed) {
    for (const party of [deal.seller_id, deal.buyer_id]) {
      await notify(actor, party, 'blind_rating_revealed', '/adjacent',
        `deal:${deal.id}:blind_revealed:${party}`, { deal_id: deal.id });
    }
  }
  return revealed;
}

async function submitBlindRating(actor: Actor, dealId: string, body: Body): Promise<Response> {
  const stars = body.stars;
  const comment = str(body.comment).replace(/\s+/g, ' ');
  if (typeof stars !== 'number' || !Number.isInteger(stars) || stars < 1 || stars > 5) {
    return invalid('stars_invalid');
  }
  if (comment.length > 500) return invalid('comment_too_long');
  if (body.would_deal_again !== undefined && body.would_deal_again !== null
    && typeof body.would_deal_again !== 'boolean') return invalid('would_deal_again_invalid');
  const found = await confirmedDeal(actor, dealId);
  if ('error' in found) return found.error;
  const now = Date.now();
  if (found.delivered_at === null) return err(409, 'delivery_not_confirmed');
  const closes = found.delivered_at + 14 * DAY;
  if (now >= closes) return err(409, 'blind_rating_window_closed');
  const subject = found.buyer_id === actor.user.id ? found.seller_id : found.buyer_id;
  const id = crypto.randomUUID();
  try {
    await actor.db.prepare(
      'INSERT INTO deal_ratings (id, country_code, deal_id, listing_id, listing_title, ' +
      'author_id, subject_id, role, stars, comment, would_deal_again, status, ' +
      "window_closes_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, " +
      "?, ?, 'hidden', ?, ?, ?)",
    ).bind(id, actor.country, dealId, found.listing_id,
      found.listing_title, actor.user.id, subject,
      found.seller_id === actor.user.id ? 'seller' : 'buyer', stars,
      maskContact(comment),
      body.would_deal_again === undefined || body.would_deal_again === null
        ? null : body.would_deal_again ? 1 : 0,
      closes, now, now).run();
  } catch { return err(409, 'blind_rating_already_submitted'); }
  const revealed = await revealBlindRatings(actor, found);
  if (!revealed) {
    await notify(actor, subject, 'blind_rating_submitted', '/adjacent',
      `deal:${dealId}:blind:${actor.user.id}`, { deal_id: dealId });
  }
  const row = await actor.db.prepare('SELECT * FROM deal_ratings WHERE id = ?')
    .bind(id).first<DealRatingRow>() as DealRatingRow;
  return jsonNoStore({ ...blindRatingView(row, actor.user.id), revealed_now: revealed });
}

async function myBlindRatings(actor: Actor, url: URL): Promise<Response> {
  const limit = clampLimit(url.searchParams.get('limit'), 50, 100);
  const { results: deals } = await actor.db.prepare(
    "SELECT * FROM deal_confirmations WHERE country_code = ? AND status = 'confirmed' " +
    'AND (seller_id = ? OR buyer_id = ?) ORDER BY created_at DESC, id DESC LIMIT 100',
  ).bind(actor.country, actor.user.id, actor.user.id).all<DealRow>();
  const blocked = await blockedIds(actor);
  const now = Date.now();
  const awaiting: Body[] = [];
  for (const deal of deals) {
    const other = deal.seller_id === actor.user.id ? deal.buyer_id : deal.seller_id;
    if (blocked.has(other)) continue;
    await revealBlindRatings(actor, deal);
    if (deal.delivered_at !== null && now < deal.delivered_at + 14 * DAY) {
      const mine = await actor.db.prepare(
        'SELECT id FROM deal_ratings WHERE deal_id = ? AND author_id = ?',
      ).bind(deal.id, actor.user.id).first<{ id: string }>();
      if (!mine) {
        awaiting.push({
          deal_id: deal.id, listing_id: deal.listing_id,
          listing_title: deal.listing_title,
          role: deal.seller_id === actor.user.id ? 'seller' : 'buyer',
          window_closes_at: deal.delivered_at + 14 * DAY,
        });
      }
    }
  }
  const { results: rows } = await actor.db.prepare(
    'SELECT * FROM deal_ratings WHERE country_code = ? ' +
    'AND (author_id = ? OR subject_id = ?) ORDER BY created_at DESC, id DESC LIMIT ?',
  ).bind(actor.country, actor.user.id, actor.user.id, limit).all<DealRatingRow>();
  const items = rows
    .filter((r) => !blocked.has(r.author_id === actor.user.id ? r.subject_id : r.author_id))
    .map((r) => blindRatingView(r, actor.user.id));
  return jsonNoStore({ items, awaiting_my_rating: awaiting, country_code: actor.country });
}

interface ReceiptRow {
  id: string; country_code: string; listing_id: string; listing_title: string;
  category_id: string | null; city_id: string | null; seller_id: string;
  buyer_id: string; initiator_id: string; asking_price_minor: number | null;
  final_price_minor: number; condition: string; currency_code: string | null;
  status: string; code_hash: string; code_attempts: number; code_locked: number;
  confirmations_json: string; consent_json: string;
  client_receipt_id: string | null; history_json: string; version: number;
  confirmed_at: number | null; deal_confirmation_id: string | null;
  expires_at: number; created_at: number; updated_at: number;
}
const RECEIPT_CONDITIONS = ['new', 'like_new', 'excellent', 'good', 'fair', 'for_parts'];
function receiptView(row: ReceiptRow, viewerId: string): Body {
  const confirmations = parseJson<Record<string, unknown>>(row.confirmations_json, {});
  const consent = parseJson<Record<string, boolean>>(row.consent_json, {});
  return {
    id: row.id, country_code: row.country_code, listing_id: row.listing_id,
    listing_title: row.listing_title, category: row.category_id, city: row.city_id,
    seller_id: row.seller_id, buyer_id: row.buyer_id,
    initiator_id: row.initiator_id,
    role: row.seller_id === viewerId ? 'seller' : 'buyer',
    asking_price: major(row.asking_price_minor),
    asking_price_minor: row.asking_price_minor,
    final_price: major(row.final_price_minor),
    final_price_minor: row.final_price_minor,
    condition: row.condition, currency_code: row.currency_code,
    status: row.status, confirmed_by: Object.keys(confirmations).sort(),
    my_confirmed: viewerId in confirmations, consent_public: consent,
    public_display: row.status === 'confirmed'
      && Object.keys(consent).length === 2 && Object.values(consent).every(Boolean),
    code_locked: row.code_locked === 1, confirmed_at: row.confirmed_at,
    deal_confirmation_id: row.deal_confirmation_id, expires_at: row.expires_at,
    created_at: row.created_at, updated_at: row.updated_at,
    payment: 'offline_between_parties',
  };
}
async function lazyExpireReceipt(actor: Actor, row: ReceiptRow): Promise<ReceiptRow> {
  const now = Date.now();
  if (row.status === 'pending' && row.expires_at <= now) {
    await actor.db.prepare(
      "UPDATE deal_receipts SET status = 'expired', version = version + 1, " +
      "updated_at = ? WHERE id = ? AND status = 'pending' AND version = ?",
    ).bind(now, row.id, row.version).run();
    return { ...row, status: 'expired', version: row.version + 1, updated_at: now };
  }
  return row;
}
async function loadReceipt(actor: Actor, receiptId: string): Promise<ReceiptRow | null> {
  const row = await actor.db.prepare(
    'SELECT * FROM deal_receipts WHERE id = ? AND country_code = ?',
  ).bind(receiptId, actor.country).first<ReceiptRow>();
  if (!row || (actor.user.id !== row.seller_id && actor.user.id !== row.buyer_id)) return null;
  return lazyExpireReceipt(actor, row);
}

async function createReceipt(actor: Actor, listingId: string, body: Body): Promise<Response> {
  const counterpartyId = str(body.counterparty_id);
  const finalMinor = moneyMinor(body, 'final_price', 'final_price_minor', { maxMajor: 1e12 });
  const condition = str(body.condition).toLowerCase();
  const cid = clientId(body, 'client_receipt_id');
  if (!counterpartyId || counterpartyId.length > 120) return invalid('counterparty_invalid');
  if (finalMinor === null) return invalid('receipt_price_invalid');
  if (!RECEIPT_CONDITIONS.includes(condition)) return invalid('receipt_condition_invalid');
  if (cid === 'invalid') return invalid('client_receipt_id_invalid');
  if (cid !== null) {
    const replay = await actor.db.prepare(
      'SELECT * FROM deal_receipts WHERE initiator_id = ? AND client_receipt_id = ?',
    ).bind(actor.user.id, cid).first<ReceiptRow>();
    if (replay) {
      if (replay.listing_id !== listingId || replay.final_price_minor !== finalMinor
        || replay.condition !== condition) return err(409, 'client_receipt_id_conflict');
      // The one-time code is never re-served on replay.
      return jsonNoStore({ ...receiptView(replay, actor.user.id), idempotent_replay: true });
    }
  }
  const listing = await loadListing(actor, listingId);
  if (!listing || !['active', 'paused'].includes(listing.status)) return notFound('listing');
  if (listingMode(listing) !== 'standard' || listing.price_minor === null
    || listing.price_minor <= 0) return err(409, 'receipt_requires_priced_standard_listing');
  const parties = await resolveParties(actor, listing, counterpartyId);
  if ('error' in parties) return parties.error;
  const confirmed = await actor.db.prepare(
    "SELECT id FROM deal_confirmations WHERE listing_id = ? AND status = 'confirmed'",
  ).bind(listingId).first<{ id: string }>();
  if (confirmed) return err(409, 'deal_already_confirmed');
  const now = Date.now();
  const open = await actor.db.prepare(
    "SELECT COUNT(*) AS n FROM deal_receipts WHERE status = 'pending' " +
    'AND expires_at > ? AND (seller_id = ? OR buyer_id = ?)',
  ).bind(now, actor.user.id, actor.user.id).first<{ n: number }>();
  if ((open?.n ?? 0) >= 5) return invalid('receipt_too_many_open');
  const id = crypto.randomUUID();
  const code = randomTokenCode();
  const codeHash = await sha256Hex(`deal-receipt:${id}:${code}`);
  await actor.db.prepare(
    'INSERT INTO deal_receipts (id, country_code, listing_id, listing_title, ' +
    'category_id, city_id, seller_id, buyer_id, initiator_id, asking_price_minor, ' +
    'final_price_minor, condition, currency_code, status, code_hash, ' +
    'confirmations_json, consent_json, client_receipt_id, history_json, ' +
    "expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, " +
    "?, ?, 'pending', ?, '{}', ?, ?, ?, ?, ?, ?)",
  ).bind(id, actor.country, listingId, listing.title.slice(0, 120),
    listing.category_id, listing.city_id, parties.sellerId, parties.buyerId,
    actor.user.id, listing.price_minor, finalMinor, condition,
    listing.currency_code, codeHash,
    JSON.stringify({ [actor.user.id]: body.consent_public === true }), cid,
    JSON.stringify([{ action: 'issue', by: actor.user.id, at: now }]),
    now + 24 * HOUR, now, now).run();
  const row = await actor.db.prepare('SELECT * FROM deal_receipts WHERE id = ?')
    .bind(id).first<ReceiptRow>() as ReceiptRow;
  const other = actor.user.id === parties.sellerId ? parties.buyerId : parties.sellerId;
  await notify(actor, other, 'deal_receipt', '/adjacent',
    `receipt:${id}:issue`, { receipt_id: id, listing_id: listingId });
  return jsonNoStore({ ...receiptView(row, actor.user.id), code,
    qr_payload: `alhrajplus://deal-receipt/${id}?code=${code}` });
}

async function myReceipts(actor: Actor, url: URL): Promise<Response> {
  const limit = clampLimit(url.searchParams.get('limit'), 50, 100);
  const { results } = await actor.db.prepare(
    'SELECT * FROM deal_receipts WHERE country_code = ? ' +
    'AND (seller_id = ? OR buyer_id = ?) ORDER BY created_at DESC, id DESC LIMIT ?',
  ).bind(actor.country, actor.user.id, actor.user.id, limit).all<ReceiptRow>();
  const blocked = await blockedIds(actor);
  const items: Body[] = [];
  for (const raw of results) {
    const other = raw.seller_id === actor.user.id ? raw.buyer_id : raw.seller_id;
    if (blocked.has(other)) continue;
    items.push(receiptView(await lazyExpireReceipt(actor, raw), actor.user.id));
  }
  return jsonNoStore({ items, country_code: actor.country });
}

async function confirmReceipt(actor: Actor, receiptId: string, body: Body): Promise<Response> {
  const finalMinor = moneyMinor(body, 'final_price', 'final_price_minor', { maxMajor: 1e12 });
  const condition = str(body.condition).toLowerCase();
  const code = str(body.code);
  if (code.length > 32) return invalid('code_invalid');
  const row = await loadReceipt(actor, receiptId);
  if (!row) return notFound('deal_receipt');
  const confirmations = parseJson<Record<string, Body>>(row.confirmations_json, {});
  if (actor.user.id in confirmations && ['pending', 'confirmed'].includes(row.status)) {
    return jsonNoStore(receiptView(row, actor.user.id)); // idempotent replay
  }
  if (row.status !== 'pending') return err(409, 'receipt_invalid_transition');
  if (finalMinor === null || Math.abs(finalMinor - row.final_price_minor) > 1
    || condition !== row.condition) return invalid('receipt_terms_mismatch');
  const now = Date.now();
  const isInitiator = row.initiator_id === actor.user.id;
  if (!isInitiator) {
    if (row.code_locked === 1) return err(423, 'receipt_code_locked');
    const actual = await sha256Hex(`deal-receipt:${receiptId}:${code.toUpperCase()}`);
    if (!code || !timingSafeEqual(row.code_hash, actual)) {
      const attempts = row.code_attempts + 1;
      await actor.db.prepare(
        'UPDATE deal_receipts SET code_attempts = ?, code_locked = ?, ' +
        'version = version + 1, updated_at = ? WHERE id = ? ' +
        "AND status = 'pending' AND version = ?",
      ).bind(attempts, attempts >= 5 ? 1 : 0, now, receiptId, row.version).run();
      return invalid('receipt_code_invalid');
    }
  }
  confirmations[actor.user.id] = {
    at: now, final_price_minor: row.final_price_minor,
    condition: row.condition, via: isInitiator ? 'issuer' : 'qr_code',
  };
  const consent = parseJson<Record<string, boolean>>(row.consent_json, {});
  consent[actor.user.id] = body.consent_public === true;
  const both = row.seller_id in confirmations && row.buyer_id in confirmations;
  const history = pushHistory(row, { action: 'confirm', by: actor.user.id, at: now });
  const claim = await actor.db.prepare(
    'UPDATE deal_receipts SET confirmations_json = ?, consent_json = ?, ' +
    'history_json = ?, status = ?, confirmed_at = ?, version = version + 1, ' +
    "updated_at = ? WHERE id = ? AND status = 'pending' AND version = ?",
  ).bind(JSON.stringify(confirmations), JSON.stringify(consent), history,
    both ? 'confirmed' : 'pending', both ? now : row.confirmed_at,
    now, receiptId, row.version).run();
  if ((claim.meta?.changes ?? 0) === 0) return err(409, 'receipt_state_changed');
  let fresh = await actor.db.prepare('SELECT * FROM deal_receipts WHERE id = ?')
    .bind(receiptId).first<ReceiptRow>() as ReceiptRow;
  if (both) {
    // Feed the both-confirmed sold-price record (idempotent per listing).
    let deal = await actor.db.prepare(
      "SELECT id FROM deal_confirmations WHERE listing_id = ? AND status = 'confirmed'",
    ).bind(row.listing_id).first<{ id: string }>();
    if (!deal) {
      const dealId = crypto.randomUUID();
      try {
        await actor.db.prepare(
          'INSERT INTO deal_confirmations (id, country_code, listing_id, listing_title, ' +
          'category_id, city_id, seller_id, buyer_id, initiator_id, asking_price_minor, ' +
          'final_price_minor, currency_code, status, consent_json, source, receipt_id, ' +
          'condition, history_json, confirmed_at, created_at, updated_at) ' +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, 'qr_deal_receipt', " +
          '?, ?, ?, ?, ?, ?)',
        ).bind(dealId, actor.country, row.listing_id, row.listing_title,
          row.category_id, row.city_id, row.seller_id, row.buyer_id,
          row.initiator_id, row.asking_price_minor, row.final_price_minor,
          row.currency_code, JSON.stringify(consent), receiptId, row.condition,
          JSON.stringify([{ action: 'confirm', by: 'both_parties', at: now }]),
          now, now, now).run();
        deal = { id: dealId };
      } catch {
        deal = await actor.db.prepare(
          "SELECT id FROM deal_confirmations WHERE listing_id = ? AND status = 'confirmed'",
        ).bind(row.listing_id).first<{ id: string }>();
      }
    }
    if (deal) {
      await actor.db.prepare(
        'UPDATE deal_receipts SET deal_confirmation_id = ? WHERE id = ?',
      ).bind(deal.id, receiptId).run();
      await markListingSold(actor, row.listing_id, now);
      fresh = await actor.db.prepare('SELECT * FROM deal_receipts WHERE id = ?')
        .bind(receiptId).first<ReceiptRow>() as ReceiptRow;
    }
  }
  const other = fresh.buyer_id === actor.user.id ? fresh.seller_id : fresh.buyer_id;
  await notify(actor, other, 'deal_receipt', '/adjacent',
    `receipt:${receiptId}:confirm:${actor.user.id}`,
    { receipt_id: receiptId, listing_id: row.listing_id });
  return jsonNoStore(receiptView(fresh, actor.user.id));
}

async function cancelReceipt(actor: Actor, receiptId: string): Promise<Response> {
  const row = await loadReceipt(actor, receiptId);
  if (!row) return notFound('deal_receipt');
  if (row.status !== 'pending') return err(409, 'receipt_invalid_transition');
  const now = Date.now();
  const history = pushHistory(row, { action: 'cancel', by: actor.user.id, at: now });
  const claim = await actor.db.prepare(
    "UPDATE deal_receipts SET status = 'cancelled', history_json = ?, " +
    'version = version + 1, updated_at = ? WHERE id = ? ' +
    "AND status = 'pending' AND version = ?",
  ).bind(history, now, receiptId, row.version).run();
  if ((claim.meta?.changes ?? 0) === 0) return err(409, 'receipt_state_changed');
  const fresh = await actor.db.prepare('SELECT * FROM deal_receipts WHERE id = ?')
    .bind(receiptId).first<ReceiptRow>() as ReceiptRow;
  return jsonNoStore(receiptView(fresh, actor.user.id));
}

async function createStory(actor: Actor, dealId: string, body: Body): Promise<Response> {
  const note = str(body.note);
  if (note.length > 280) return invalid('note_too_long');
  const row = await loadDeal(actor, dealId);
  if (!row) return notFound('deal_confirmation');
  if (row.status !== 'confirmed') return err(409, 'story_requires_confirmed_deal');
  const consent = parseJson<Record<string, boolean>>(row.consent_json, {});
  consent[actor.user.id] = body.consent_public === undefined
    ? true : body.consent_public === true;
  await actor.db.prepare(
    'UPDATE deal_confirmations SET consent_json = ?, updated_at = ? WHERE id = ?',
  ).bind(JSON.stringify(consent), Date.now(), dealId).run();
  const both = Object.keys(consent).length >= 2 && Object.values(consent).every(Boolean);
  if (!both) {
    return jsonNoStore({ published: false, story: null, waiting_for_other_consent: true });
  }
  const listing = await loadListing(actor, row.listing_id);
  const now = Date.now();
  const days = listing && row.confirmed_at !== null
    && row.confirmed_at >= listing.created_at
    ? Math.floor((row.confirmed_at - listing.created_at) / DAY) : null;
  const cleanNote = maskContact(note).replace(/\d{7,}/g, '[محذوف]').slice(0, 280);
  await actor.db.prepare(
    'INSERT INTO deal_stories (id, country_code, listing_id, category_id, city_id, ' +
    'final_price_minor, asking_price_minor, currency_code, days_to_sell, note, ' +
    'created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(id) DO UPDATE SET note = excluded.note, ' +
    'final_price_minor = excluded.final_price_minor, updated_at = excluded.updated_at',
  ).bind(dealId, actor.country, row.listing_id, row.category_id, row.city_id,
    row.final_price_minor, listing?.price_minor ?? row.asking_price_minor,
    row.currency_code, days, cleanNote, now, now).run();
  const story = storyView(await actor.db.prepare(
    'SELECT * FROM deal_stories WHERE id = ?',
  ).bind(dealId).first<StoryRow>() as StoryRow);
  return jsonNoStore({ published: true, story, waiting_for_other_consent: false });
}

interface StoryRow {
  id: string; country_code: string; listing_id: string;
  category_id: string | null; city_id: string | null;
  final_price_minor: number | null; asking_price_minor: number | null;
  currency_code: string | null; days_to_sell: number | null; note: string;
  created_at: number; updated_at: number;
}
function storyView(row: StoryRow): Body {
  // Anonymised: no user ids, no names, no exact address.
  return {
    id: row.id, country_code: row.country_code, category: row.category_id,
    city: row.city_id, final_price: major(row.final_price_minor),
    final_price_minor: row.final_price_minor,
    asking_price: major(row.asking_price_minor),
    asking_price_minor: row.asking_price_minor,
    currency_code: row.currency_code, days_to_sell: row.days_to_sell,
    note: row.note, source: 'both_parties_confirmed', anonymised: true,
    created_at: row.created_at,
  };
}
async function listStories(actor: Actor, url: URL): Promise<Response> {
  const category = url.searchParams.get('category');
  const city = url.searchParams.get('city');
  const binds: unknown[] = [actor.country];
  let sql = 'SELECT * FROM deal_stories WHERE country_code = ?';
  if (category) { sql += ' AND category_id = ?'; binds.push(category); }
  if (city) { sql += ' AND city_id = ?'; binds.push(city); }
  sql += ' ORDER BY created_at DESC LIMIT 50';
  const { results } = await actor.db.prepare(sql).bind(...binds).all<StoryRow>();
  return jsonNoStore({ items: results.map(storyView), country_code: actor.country });
}


// --- safety-tips / stake-config / deals-today (legacy parity) --------------
// Legacy: GET /viewings/safety-tips + /viewings/stake-config require an
// account and the account country (_require_active_country); payloads
// from trust_core.safety_tips_payload / novel_features stake constants
// (tiers 5/10/20, check-in early 30m, grace 60m, dispute 48h, burn to
// the community pool, pool total + caller coin balance).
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
const SAFETY_NOTICE_AR = 'تنبيه سلامة: لا تحوّل عربوناً أو أي مبلغ لشخص لا تعرفه أبداً، وادفع فقط عند المقابلة في مكان عام بعد معاينة السلعة. المنصة وسيط لربط الطرفين فقط، وليست طرفاً في البيع ولا تستلم أو تحتفظ بأموال الصفقات ولا تتحمّل مسؤولية الصفقات بين المستخدمين.';
const SAFETY_NOTICE_EN = 'Safety notice: never transfer a deposit or any money to a stranger, and pay only at a public meeting after inspecting the item. The platform is only an intermediary connecting the parties; it is not a party to the sale, does not receive or hold deal money, and is not responsible for deals between users.';
const SAFETY_LEGAL_AR = 'دور المنصة وحدود مسؤوليتها: المنصة وسيط إلكتروني لعرض الإعلانات وربط البائعين بالمشترين فقط، وليست طرفاً في أي عملية بيع أو شراء، ولا تستلم ثمن أي سلعة ولا تحتفظ به ولا تحوّله، ولا تقدّم خدمة دفع أو حجز أموال أو ضماناً للصفقات. تتم الصفقة والدفع والتسليم مباشرة بين الطرفين وعلى مسؤوليتهما وحدهما، ولا تتحمّل المنصة مسؤولية أي مبلغ يُحوَّل خارجها أو أي اتفاق يتم بين المستخدمين. لا تحوّل عربوناً أو رسوم شحن أو أي مبلغ لشخص لا تعرفه قبل معاينة السلعة واستلامها، وقابل الطرف الآخر في مكان عام وادفع عند المقابلة فقط.';
const SAFETY_LEGAL_EN = 'Role of the platform and limits of its responsibility: the platform is an electronic intermediary that displays listings and connects sellers with buyers only. It is not a party to any sale or purchase, does not receive, hold, or transfer the price of any item, and provides no payment, escrow, or transaction-guarantee service. The deal, payment, and handover take place directly between the parties and at their sole responsibility; the platform is not responsible for any amount transferred outside it or any agreement made between users. Never transfer a deposit, shipping fees, or any amount to a stranger before inspecting and receiving the item; meet in a public place and pay only at the meeting.';

function safetyTips(actor: Actor): Response {
  return jsonNoStore({
    country_code: actor.country,
    safety_url: '/safety',
    tips: SAFETY_TIPS.map(([code, text_ar]) => ({ code, text_ar })),
    notice: {
      code: 'intermediary_safety_notice', language: 'ar',
      text: SAFETY_NOTICE_AR, text_ar: SAFETY_NOTICE_AR,
      text_en: SAFETY_NOTICE_EN, safety_url: '/safety',
    },
    legal_ar: SAFETY_LEGAL_AR,
    legal_en: SAFETY_LEGAL_EN,
  });
}

async function stakeConfig(actor: Actor): Promise<Response> {
  const pool = await actor.db.prepare(
    'SELECT burned_total FROM coins_community_pool WHERE country_code = ?',
  ).bind(actor.country).first<{ burned_total: number }>();
  return jsonNoStore({
    tiers: STAKE_TIERS,
    checkin_early_minutes: 30,
    checkin_grace_minutes: 60,
    dispute_window_hours: 48,
    burn_destination: 'community_pool',
    community_pool_burned_total: pool?.burned_total ?? 0,
    country_code: actor.country,
    balance: await coinBalance(actor, actor.user.id),
    coins: 'earned_only_never_money',
  });
}

interface DealCardRow {
  id: string; country_code: string; seller_id: string;
  category_id: string; city_id: string; slug: string | null;
  title: string; price_minor: number; currency_code: string;
  price_type: string; condition: string | null; attrs_json: string;
  created_at: number; published_at: number | null;
}

/** Legacy GET /deals/today: public card list (array, legacy shape) of
 *  active listings priced below 80% of their category+subcategory
 *  median (groups of >= 3, sample capped at 500 like legacy), sorted
 *  by discount_pct desc, limit clamped 1..50 (default 20). One country
 *  only (explicit > cf > default); a signed-in viewer's blocked
 *  sellers are excluded both ways; supplied-but-invalid credentials
 *  never silently downgrade to guest. Card projection only: no phone,
 *  reserve, moderation or coordinate fields exist in the output. */
async function dealsToday(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const explicit = ['country', 'country_code', 'cc']
    .flatMap((name) => url.searchParams.getAll(name))
    .filter((v) => v.trim() !== '')
    .map((v) => v.trim().toUpperCase());
  const distinct = [...new Set(explicit)];
  if (distinct.length > 1) {
    return err(400, 'country_conflict', { countries: distinct });
  }
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  const resolved = resolveCountry({
    explicit: distinct[0],
    detected: typeof cf?.country === 'string' ? cf.country : undefined,
    fallback: env.DEFAULT_COUNTRY ?? 'EG',
  });
  if (resolved.country === null) {
    return err(400, 'country_unsupported', { country: distinct[0] ?? null });
  }
  const country = resolved.country;
  const db = dbForCountry(env, country);
  if (!db) return err(503, 'db_not_configured');
  let viewerId: string | null = null;
  if (request.headers.get('authorization')) {
    const actorOrError = await requireActor(request, env, url.pathname);
    if (!isActor(actorOrError)) return actorOrError.error;
    // Signed-in: the account country is authoritative, never a switch.
    if (actorOrError.country !== country) {
      return err(409, 'country_switch_required', {
        country, account_country: actorOrError.country,
      });
    }
    viewerId = actorOrError.user.id;
  }
  const limit = clampLimit(url.searchParams.get('limit'), 20, 50);
  const now = Date.now();
  const { results } = await db.prepare(
    'SELECT id, country_code, seller_id, category_id, city_id, slug, ' +
    'title, price_minor, currency_code, price_type, condition, ' +
    'attrs_json, created_at, published_at FROM listings ' +
    "WHERE country_code = ? AND status = 'active' AND deleted_at IS NULL " +
    'AND price_minor > 0 AND (expires_at IS NULL OR expires_at > ?) ' +
    'ORDER BY created_at DESC LIMIT 500',
  ).bind(country, now).all<DealCardRow>();
  let items = results;
  if (viewerId !== null) {
    const { results: blockRows } = await db.prepare(
      'SELECT blocker_id, blocked_id FROM blocks WHERE country_code = ? ' +
      'AND (blocker_id = ? OR blocked_id = ?)',
    ).bind(country, viewerId, viewerId)
      .all<{ blocker_id: string; blocked_id: string }>();
    const blocked = new Set(blockRows.map((b) =>
      b.blocker_id === viewerId ? b.blocked_id : b.blocker_id));
    items = items.filter((it) => !blocked.has(it.seller_id));
  }
  const subcategoryOf = (row: DealCardRow): string => {
    try {
      const attrs: unknown = JSON.parse(row.attrs_json);
      if (attrs && typeof attrs === 'object' && !Array.isArray(attrs)) {
        const sub = (attrs as Body).subcategory;
        if (typeof sub === 'string' && sub.trim()) return sub.trim().toLowerCase();
      }
    } catch { /* malformed attrs group under the category alone */ }
    return '';
  };
  const groups = new Map<string, number[]>();
  for (const it of items) {
    const key = `${it.category_id}\u0000${subcategoryOf(it)}`;
    const prices = groups.get(key) ?? [];
    prices.push(it.price_minor);
    groups.set(key, prices);
  }
  const medians = new Map<string, number>();
  for (const [key, prices] of groups) {
    if (prices.length < 3) continue;
    const sorted = [...prices].sort((a, b) => a - b);
    medians.set(key, sorted[Math.floor(sorted.length / 2)] ?? 0);
  }
  const deals = items.flatMap((it) => {
    const median = medians.get(`${it.category_id}\u0000${subcategoryOf(it)}`);
    if (!median || it.price_minor >= median * 0.8) return [];
    const savingsMinor = median - it.price_minor;
    return [{
      id: it.id, country_code: it.country_code, seller_id: it.seller_id,
      category_id: it.category_id, city_id: it.city_id, slug: it.slug,
      title: it.title, price: it.price_minor / 100,
      price_minor: it.price_minor, currency_code: it.currency_code,
      price_type: it.price_type, condition: it.condition,
      created_at: it.created_at, published_at: it.published_at,
      market_median: Math.trunc(median / 100),
      market_median_minor: median,
      savings: Math.trunc(savingsMinor / 100),
      savings_minor: savingsMinor,
      discount_pct: Math.trunc((1 - it.price_minor / median) * 100),
    }];
  }).sort((a, b) => b.discount_pct - a.discount_pct).slice(0, limit);
  const headers: Record<string, string> = resolved.source === 'explicit'
    && viewerId === null
    ? { 'cache-control': 'public, max-age=60, stale-while-revalidate=300',
        'x-country-code': country }
    : { 'cache-control': 'private, max-age=60', 'x-country-code': country };
  return json(deals, 200, headers);
}

// --- dispatch (36 routes: 35 actor + public deals/today) ---------------------------------------------------
type Handler = (actor: Actor, params: string[], body: Body, url: URL) =>
  Promise<Response>;
interface Route { method: string; pattern: RegExp; handler: Handler }
const id = '([^/]+)';
const ROUTES: Route[] = [
  // offers / haggle (9)
  { method: 'POST', pattern: new RegExp(`^/api/listings/${id}/offers$`),
    handler: (a, p, b) => createOffer(a, decodeURIComponent(p[0] ?? ''), b) },
  { method: 'GET', pattern: new RegExp(`^/api/listings/${id}/offers$`),
    handler: (a, p) => listListingOffers(a, decodeURIComponent(p[0] ?? '')) },
  { method: 'GET', pattern: /^\/api\/offers\/mine$/,
    handler: (a, _p, _b, url) => myOffers(a, url) },
  { method: 'PATCH', pattern: new RegExp(`^/api/listing-offers/${id}$`),
    handler: (a, p, b) => decideOffer(a, decodeURIComponent(p[0] ?? ''), b) },
  { method: 'PUT', pattern: new RegExp(`^/api/listings/${id}/haggle-rule$`),
    handler: (a, p, b) => setHaggleRule(a, decodeURIComponent(p[0] ?? ''), b) },
  { method: 'GET', pattern: new RegExp(`^/api/listings/${id}/haggle-rule$`),
    handler: (a, p) => getHaggleRule(a, decodeURIComponent(p[0] ?? '')) },
  { method: 'DELETE', pattern: new RegExp(`^/api/listings/${id}/haggle-rule$`),
    handler: (a, p) => deleteHaggleRule(a, decodeURIComponent(p[0] ?? '')) },
  { method: 'POST', pattern: new RegExp(`^/api/listings/${id}/offer-to-interested$`),
    handler: (a, p, b) => offerToInterested(a, decodeURIComponent(p[0] ?? ''), b) },
  { method: 'POST', pattern: new RegExp(`^/api/listings/${id}/follower-offer$`),
    handler: (a, p, b) => followerOffer(a, decodeURIComponent(p[0] ?? ''), b) },
  // viewings (13)
  { method: 'POST', pattern: /^\/api\/viewings$/,
    handler: (a, _p, b) => proposeViewing(a, b) },
  { method: 'GET', pattern: /^\/api\/viewings\/mine$/,
    handler: (a, _p, _b, url) => myViewings(a, url) },
  { method: 'GET', pattern: /^\/api\/viewings\/safety-tips$/,
    handler: (a) => Promise.resolve(safetyTips(a)) },
  { method: 'GET', pattern: /^\/api\/viewings\/stake-config$/,
    handler: (a) => stakeConfig(a) },
  { method: 'GET',
    pattern: /^\/api\/viewings\/(?!(?:mine|safety-tips|stake-config)$)([^/]+)$/,
    handler: async (a, p) => {
      const row = await loadViewing(a, decodeURIComponent(p[0] ?? ''));
      return row ? jsonNoStore(await viewingView(a, await settleStakes(a, row)))
        : notFound('viewing');
    } },
  { method: 'POST', pattern: new RegExp(`^/api/viewings/${id}/respond$`),
    handler: (a, p, b) => {
      const action = str(b.action);
      return ['accept', 'decline'].includes(action)
        ? transitionViewing(a, decodeURIComponent(p[0] ?? ''), action)
        : Promise.resolve(invalid('action_invalid'));
    } },
  { method: 'POST', pattern: new RegExp(`^/api/viewings/${id}/cancel$`),
    handler: (a, p) => transitionViewing(a, decodeURIComponent(p[0] ?? ''), 'cancel') },
  { method: 'POST', pattern: new RegExp(`^/api/viewings/${id}/complete$`),
    handler: (a, p) => transitionViewing(a, decodeURIComponent(p[0] ?? ''), 'complete') },
  { method: 'POST', pattern: new RegExp(`^/api/viewings/${id}/report-no-show$`),
    handler: (a, p, b) => reportNoShow(a, decodeURIComponent(p[0] ?? ''), b) },
  { method: 'POST', pattern: new RegExp(`^/api/viewings/${id}/stake$`),
    handler: (a, p, b) => stakeOnViewing(a, decodeURIComponent(p[0] ?? ''), b) },
  { method: 'POST', pattern: new RegExp(`^/api/viewings/${id}/stake/code$`),
    handler: (a, p) => regenerateStakeCode(a, decodeURIComponent(p[0] ?? '')) },
  { method: 'POST', pattern: new RegExp(`^/api/viewings/${id}/check-in$`),
    handler: (a, p, b) => checkInViewing(a, decodeURIComponent(p[0] ?? ''), b) },
  { method: 'POST', pattern: new RegExp(`^/api/viewings/${id}/stake/dispute$`),
    handler: (a, p, b) => disputeStake(a, decodeURIComponent(p[0] ?? ''), b) },
  // deals / receipts / stories (13 actor + deals/today below)
  { method: 'POST', pattern: new RegExp(`^/api/listings/${id}/deal-confirmation$`),
    handler: (a, p, b) => createDealConfirmation(a, decodeURIComponent(p[0] ?? ''), b) },
  { method: 'GET', pattern: /^\/api\/deal-confirmations\/mine$/,
    handler: (a, _p, _b, url) => myDeals(a, url) },
  { method: 'POST', pattern: new RegExp(`^/api/deal-confirmations/${id}/respond$`),
    handler: (a, p, b) => respondDeal(a, decodeURIComponent(p[0] ?? ''), b) },
  { method: 'POST', pattern: new RegExp(`^/api/deal-confirmations/${id}/delivery-pin$`),
    handler: (a, p) => createDeliveryPin(a, decodeURIComponent(p[0] ?? '')) },
  { method: 'POST', pattern: new RegExp(`^/api/deal-confirmations/${id}/delivery-confirm$`),
    handler: (a, p, b) => confirmDelivery(a, decodeURIComponent(p[0] ?? ''), b) },
  { method: 'POST', pattern: new RegExp(`^/api/deal-confirmations/${id}/blind-rating$`),
    handler: (a, p, b) => submitBlindRating(a, decodeURIComponent(p[0] ?? ''), b) },
  { method: 'GET', pattern: /^\/api\/deal-ratings\/mine$/,
    handler: (a, _p, _b, url) => myBlindRatings(a, url) },
  { method: 'POST', pattern: new RegExp(`^/api/listings/${id}/deal-receipt$`),
    handler: (a, p, b) => createReceipt(a, decodeURIComponent(p[0] ?? ''), b) },
  { method: 'GET', pattern: /^\/api\/deal-receipts\/mine$/,
    handler: (a, _p, _b, url) => myReceipts(a, url) },
  { method: 'POST', pattern: new RegExp(`^/api/deal-receipts/${id}/confirm$`),
    handler: (a, p, b) => confirmReceipt(a, decodeURIComponent(p[0] ?? ''), b) },
  { method: 'POST', pattern: new RegExp(`^/api/deal-receipts/${id}/cancel$`),
    handler: (a, p) => cancelReceipt(a, decodeURIComponent(p[0] ?? '')) },
  { method: 'POST', pattern: new RegExp(`^/api/deal-confirmations/${id}/story$`),
    handler: (a, p, b) => createStory(a, decodeURIComponent(p[0] ?? ''), b) },
  { method: 'GET', pattern: /^\/api\/deal-stories$/,
    handler: (a, _p, _b, url) => listStories(a, url) },
];
export const PHASE4_OFFERS_ROUTES = [
  'POST /api/listings/{listing_id}/offers',
  'GET /api/listings/{listing_id}/offers',
  'GET /api/offers/mine',
  'PATCH /api/listing-offers/{offer_id}',
  'PUT /api/listings/{listing_id}/haggle-rule',
  'GET /api/listings/{listing_id}/haggle-rule',
  'DELETE /api/listings/{listing_id}/haggle-rule',
  'POST /api/listings/{listing_id}/offer-to-interested',
  'POST /api/listings/{listing_id}/follower-offer',
  'POST /api/viewings',
  'GET /api/viewings/mine',
  'GET /api/viewings/safety-tips',
  'GET /api/viewings/stake-config',
  'GET /api/viewings/{viewing_id}',
  'POST /api/viewings/{viewing_id}/respond',
  'POST /api/viewings/{viewing_id}/cancel',
  'POST /api/viewings/{viewing_id}/complete',
  'POST /api/viewings/{viewing_id}/report-no-show',
  'POST /api/viewings/{viewing_id}/stake',
  'POST /api/viewings/{viewing_id}/stake/code',
  'POST /api/viewings/{viewing_id}/check-in',
  'POST /api/viewings/{viewing_id}/stake/dispute',
  'POST /api/listings/{listing_id}/deal-confirmation',
  'GET /api/deal-confirmations/mine',
  'POST /api/deal-confirmations/{deal_id}/respond',
  'POST /api/deal-confirmations/{deal_id}/delivery-pin',
  'POST /api/deal-confirmations/{deal_id}/delivery-confirm',
  'POST /api/deal-confirmations/{deal_id}/blind-rating',
  'GET /api/deal-ratings/mine',
  'POST /api/listings/{listing_id}/deal-receipt',
  'GET /api/deal-receipts/mine',
  'POST /api/deal-receipts/{receipt_id}/confirm',
  'POST /api/deal-receipts/{receipt_id}/cancel',
  'POST /api/deal-confirmations/{deal_id}/story',
  'GET /api/deal-stories',
  'GET /api/deals/today',
] as const;
export const PHASE4_OFFERS_ROUTE_COUNT = PHASE4_OFFERS_ROUTES.length;

/** Returns null when the path is not one of this group's 36 routes. */
export async function handlePhase4OffersRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const method = request.method.toUpperCase();
  if (url.pathname === '/api/deals/today') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return dealsToday(request, env, url);
  }
  const pathMatches = ROUTES
    .map((route) => ({ route, match: route.pattern.exec(url.pathname) }))
    .filter((entry) => entry.match !== null);
  if (pathMatches.length === 0) return null;
  const found = pathMatches.find((entry) => entry.route.method === method);
  if (!found || !found.match) {
    return methodNotAllowed([...new Set(pathMatches.map((e) => e.route.method))]);
  }
  const actorOrError = await requireActor(request, env, url.pathname);
  if (!isActor(actorOrError)) return actorOrError.error;
  const body = method === 'GET' || method === 'DELETE' ? {} : await readBody(request);
  if (body === null) return invalid('body_invalid');
  const countryError = countrySwitchError(actorOrError, url, body);
  if (countryError) return countryError;
  return found.route.handler(actorOrError, found.match.slice(1), body, url);
}
export const dispatchPhase4Offers = handlePhase4OffersRoute;
