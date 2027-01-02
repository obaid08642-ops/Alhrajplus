// Phase 4 remainder group A: offers/haggle, viewings (free check-in),
// deals/receipts/stories. Direct classifieds only: accepted offers,
// viewings, deal confirmations and receipts record an offline
// agreement between the two parties -- no payment, escrow, shipping,
// money wallet or coins. S06 removed the meetup stake: stake routes
// answer 410, and any legacy held/pending/disputed/burned stake is
// refunded to its owner (idempotently, never burned) the next time
// the viewing is read or acted on. Legacy rows are kept, not deleted.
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
import { applyAdminMfaDowngrade } from './admin-gate.ts';
import { DEMO_LISTING_CODE, isDemoListing } from './demo-guard.ts';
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
import { economyGate } from './no-payments.ts';
import { reportContextJson } from './report-context.mjs';
import {
  exponentFor, majorToMinor as isoMajorToMinor, minorToMajor,
} from './currency.mjs';

interface UserRow {
  id: string; country_code: string; display_name: string;
  role: string; status: string; deleted_at: number | null;
  email_verified_at: number | null; phone_verified_at: number | null;
}
interface Actor { user: UserRow; db: D1Database; country: string; env: Env }
interface ListingRow {
  id: string; country_code: string; seller_id: string; title: string;
  price_minor: number | null; currency_code: string; status: string;
  category_id: string; city_id: string; attrs_json: string;
  created_at: number; deleted_at: number | null;
}
type Body = Record<string, unknown>;

const HOUR = 3600_000;
const DAY = 24 * HOUR;
// S18: counter moves (either side, haggle auto-counter included) are
// capped so a negotiation always terminates in accept/reject/withdraw.
export const MAX_OFFER_COUNTER_ROUNDS = 5;
// S18: accepting holds the listing for this long by default (the
// accepter may ask 1..168h); the hold is a record only -- no payment,
// escrow or guarantee attaches to it.
export const DEFAULT_OFFER_RESERVE_HOURS = 48;
// Legacy stake amounts only, for validating/refunding old rows.
const STAKE_TIERS = [5, 10, 20];
const err = (status: number, code: string, extra: Body = {}): Response =>
  errorJson(status, code, code, extra);
const notFound = (what: string): Response => err(404, `${what}_not_found`);
const invalid = (code: string): Response => err(422, code);

// Malformed-input guards (2026-12-22 audit): path/body ids, actor and
// helper results, DB row shapes and counts are never trusted verbatim.
// Caps preserve valid traffic (ids are uuid/slug sized in production);
// anything malformed fails closed (400/404/409/422/500) instead of
// being bound, echoed, or acted on. Direct classifieds only: offers,
// viewings, deals and receipts record offline intent between parties;
// no payment, escrow, shipping or guarantee is added or implied.
const INVISIBLE_RE =
  /[\u0000-\u0020\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const CTRL_RE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const CTRL_RE_G =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;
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
const boundedStr = (raw: unknown, max: number): raw is string =>
  typeof raw === 'string' && raw.length <= max;
const optBoundedStr = (raw: unknown, max: number): boolean =>
  raw === null || raw === undefined || boundedStr(raw, max);
const intRange = (raw: unknown, min: number, max: number): boolean =>
  typeof raw === 'number' && Number.isInteger(raw) && raw >= min && raw <= max;
const tsOk = (raw: unknown): boolean => intRange(raw, 0, 4102444800000);
const optTsOk = (raw: unknown): boolean =>
  raw === null || raw === undefined || tsOk(raw);
const moneyOk = (raw: unknown): boolean => intRange(raw, 0, 9e15);
const optMoneyOk = (raw: unknown): boolean =>
  raw === null || raw === undefined || moneyOk(raw);
const flag01 = (raw: unknown): boolean =>
  raw === 0 || raw === 1 || raw === true || raw === false ||
  raw === null || raw === undefined;
const optCleanId = (raw: unknown, max = 128): boolean =>
  raw === null || raw === undefined || cleanId(raw, max) !== null;
const optClientId = (raw: unknown): boolean =>
  raw === null || raw === undefined ||
  (typeof raw === 'string' && raw.length >= 8 && raw.length <= 128 &&
    !CTRL_RE.test(raw) && !raw.includes('/') && !raw.includes('\\'));
const stripInvisible = (text: string): string => text.replace(CTRL_RE_G, '');
const cleanText = (raw: unknown): string =>
  typeof raw === 'string' ? stripInvisible(raw.trim()) : '';
/** maskContact with containment: a throwing / non-string / expanding
 *  helper result fails closed instead of being stored or echoed. */
function maskSafe(text: string): string {
  const masked: unknown = maskContact(text);
  if (typeof masked !== 'string' || masked.length > text.length + 16) {
    throw new Error('internal_error');
  }
  return stripInvisible(masked);
}
/** COUNT(*) value: malformed counts fail closed as "limit reached". */
function countOf(row: unknown): number {
  const raw = isPlainObj(row) ? row.n : undefined;
  return intRange(raw, 0, 1e12) ? (raw as number) : Number.POSITIVE_INFINITY;
}
/** D1 run() changes: BigInt/string/garbage zero is still zero. */
function changesOf(run: unknown): number {
  const raw = isPlainObj(run) && isPlainObj(run.meta)
    ? run.meta.changes : undefined;
  return intRange(raw, 1, 1e12) ? (raw as number) : 0;
}
function safeResults<T>(raw: unknown, max: number): T[] {
  if (!Array.isArray(raw)) throw new Error('internal_error');
  return (raw as T[]).slice(0, max);
}
const dbShapeOk = (db: unknown): boolean =>
  isPlainObj(db) &&
  typeof (db as { prepare?: unknown }).prepare === 'function';
/** clampLimit with shape containment; repeated differing limit values
 *  are an error (null) instead of silently using the first. */
function limitOf(url: URL, fallback: number, max: number): number | null {
  const values = url.searchParams.getAll('limit');
  if (new Set(values).size > 1) return null;
  let clamped: unknown;
  try { clamped = clampLimit(values[0] ?? null, fallback, max); }
  catch { clamped = fallback; }
  if (typeof clamped !== 'number' || Number.isNaN(clamped)) return fallback;
  if (clamped > max) return max;
  if (!Number.isInteger(clamped) || clamped < 1) return fallback;
  return clamped;
}
const repeatedDiffers = (url: URL, name: string): boolean =>
  new Set(url.searchParams.getAll(name)).size > 1;
function parseJsonObj(text: unknown): Body {
  if (typeof text !== 'string' || text.length > 65536) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return isPlainObj(parsed) ? parsed : {};
  } catch { return {}; }
}
function historySafe(row: { history_json: string }): HistoryEntry[] {
  if (typeof row?.history_json !== 'string' ||
      row.history_json.length > 65536) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(row.history_json); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  const out: HistoryEntry[] = [];
  for (const e of parsed.slice(-50)) {
    if (!isPlainObj(e) || !boundedStr(e.action, 64) ||
        CTRL_RE.test(e.action as string) ||
        !(cleanId(e.by) !== null || e.by === 'system' ||
          e.by === 'both_parties') || !tsOk(e.at)) continue;
    const entry: HistoryEntry = {
      action: e.action as string, by: e.by as string, at: e.at as number };
    if (moneyOk(e.amount_minor)) entry.amount_minor = e.amount_minor as number;
    out.push(entry);
  }
  return out;
}
/** Consent/confirmations maps: only the two parties' own keys survive,
 *  so spoof keys or prototype names can never fake public display or
 *  a confirmation. */
function partyMap(text: unknown, sellerId: string, buyerId: string): Body {
  const raw = parseJsonObj(text);
  const out: Body = {};
  for (const id of [sellerId, buyerId]) {
    if (Object.hasOwn(raw, id)) out[id] = raw[id];
  }
  return out;
}
const consentSafe = (row: DealRow | ReceiptRow): Record<string, boolean> => {
  const raw = partyMap(row.consent_json, row.seller_id, row.buyer_id);
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'boolean') out[k] = v;
  }
  return out;
};
const confirmationsSafe = (row: ReceiptRow): Record<string, Body> => {
  const raw = partyMap(row.confirmations_json, row.seller_id, row.buyer_id);
  const out: Record<string, Body> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (isPlainObj(v)) out[k] = v;
  }
  return out;
};
const noShowSafe = (row: ViewingRow): string[] => {
  if (typeof row.no_show_json !== 'string' ||
      row.no_show_json.length > 4096) return [];
  try {
    const parsed: unknown = JSON.parse(row.no_show_json);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((v): v is string =>
      v === row.buyer_id || v === row.seller_id))];
  } catch { return []; }
};
function listingRowSane(row: unknown): row is ListingRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.seller_id) !== null &&
    boundedStr(r.title, 500) && optMoneyOk(r.price_minor) &&
    typeof r.currency_code === 'string' &&
    CURRENCY_RE.test(r.currency_code) && boundedStr(r.status, 32) &&
    cleanId(r.category_id) !== null && optCleanId(r.city_id) &&
    boundedStr(r.attrs_json, 65536) && tsOk(r.created_at) &&
    optTsOk(r.deleted_at);
}
function offerRowSane(row: unknown): row is OfferRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.listing_id) !== null &&
    cleanId(r.seller_id) !== null && cleanId(r.buyer_id) !== null &&
    moneyOk(r.amount_minor) && moneyOk(r.original_amount_minor) &&
    optMoneyOk(r.counter_amount_minor) &&
    optMoneyOk(r.accepted_amount_minor) &&
    typeof r.currency_code === 'string' &&
    CURRENCY_RE.test(r.currency_code) && boundedStr(r.message, 2000) &&
    boundedStr(r.status, 32) &&
    ['pending', 'countered', 'accepted', 'rejected', 'expired',
      'auto_rejected', 'withdrawn', 'superseded'].includes(r.status as string) &&
    // S18 columns (0063): absent on a pre-migration row is tolerated
    // for reads; present-but-malformed fails closed.
    (r.counter_rounds === undefined || r.counter_rounds === null ||
      intRange(r.counter_rounds, 0, 1000)) &&
    optMoneyOk(r.last_buyer_amount_minor) &&
    optMoneyOk(r.last_seller_amount_minor) &&
    optCleanId(r.conversation_id) && optCleanId(r.reservation_id) &&
    optTsOk(r.reserve_until) && optTsOk(r.expiry_notified_at) &&
    optBoundedStr(r.closed_reason, 64) &&
    optBoundedStr(r.auto_reject_reason, 64) &&
    (r.countered_by === null || r.countered_by === undefined ||
      r.countered_by === 'system' || cleanId(r.countered_by) !== null) &&
    flag01(r.haggle_auto) && optClientId(r.client_offer_id) &&
    optClientId(r.client_action_id) &&
    boundedStr(r.decision_message, 2000) && optTsOk(r.decision_at) &&
    (r.decision_by === null || r.decision_by === undefined ||
      r.decision_by === 'system' || cleanId(r.decision_by) !== null) &&
    boundedStr(r.history_json, 1048576) && tsOk(r.expires_at) &&
    tsOk(r.created_at) && tsOk(r.updated_at);
}
function haggleRowSane(row: unknown): row is HaggleRuleRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && cleanId(r.listing_id) !== null &&
    cleanId(r.seller_id) !== null &&
    (r.mode === 'pct' || r.mode === 'floor') &&
    (r.max_discount_pct === null || r.max_discount_pct === undefined ||
      (typeof r.max_discount_pct === 'number' &&
        Number.isFinite(r.max_discount_pct) &&
        r.max_discount_pct > 0 && r.max_discount_pct <= 90)) &&
    optMoneyOk(r.floor_price_minor) && flag01(r.auto_counter) &&
    flag01(r.active) && tsOk(r.created_at) && tsOk(r.updated_at);
}
function viewingRowSane(row: unknown): row is ViewingRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.listing_id) !== null &&
    boundedStr(r.listing_title, 500) && optCleanId(r.conversation_id) &&
    cleanId(r.buyer_id) !== null && cleanId(r.seller_id) !== null &&
    cleanId(r.proposer_id) !== null && tsOk(r.proposed_at) &&
    boundedStr(r.place_name, 500) && optBoundedStr(r.note, 2000) &&
    boundedStr(r.status, 32) &&
    ['proposed', 'accepted', 'declined', 'cancelled', 'expired',
      'completed', 'no_show_reported'].includes(r.status as string) &&
    boundedStr(r.history_json, 1048576) &&
    boundedStr(r.no_show_json, 4096) && optClientId(r.client_viewing_id) &&
    (r.stake_tier === null || r.stake_tier === undefined ||
      STAKE_TIERS.includes(r.stake_tier as number)) &&
    optBoundedStr(r.stake_status, 32) && optTsOk(r.stake_dispute_until) &&
    optBoundedStr(r.stake_dispute_json, 4096) &&
    intRange(r.stake_code_attempts, 0, 1000) &&
    optTsOk(r.buyer_checked_in_at) && optTsOk(r.seller_checked_in_at) &&
    tsOk(r.created_at) && tsOk(r.updated_at);
}
function stakeRowSane(row: unknown): row is StakeRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.viewing_id) !== null &&
    (r.role === 'buyer' || r.role === 'seller') &&
    typeof r.country_code === 'string' && COUNTRY_RE.test(r.country_code) &&
    cleanId(r.user_id) !== null &&
    STAKE_TIERS.includes(r.amount as number) &&
    boundedStr(r.status, 32) &&
    ['held', 'checked_in', 'placing', 'pending_burn', 'disputed',
      'refunded', 'burned'].includes(r.status as string) &&
    optBoundedStr(r.code_hash, 128) && tsOk(r.placed_at) &&
    optTsOk(r.checkin_at) && flag01(r.mutual_confirmed) &&
    optTsOk(r.settled_at);
}
function dealRowSane(row: unknown): row is DealRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.listing_id) !== null &&
    boundedStr(r.listing_title, 500) && optCleanId(r.category_id) &&
    optCleanId(r.city_id) && cleanId(r.seller_id) !== null &&
    cleanId(r.buyer_id) !== null && cleanId(r.initiator_id) !== null &&
    optMoneyOk(r.asking_price_minor) && moneyOk(r.final_price_minor) &&
    (r.currency_code === null || r.currency_code === undefined ||
      (typeof r.currency_code === 'string' &&
        CURRENCY_RE.test(r.currency_code))) &&
    boundedStr(r.status, 32) &&
    ['pending', 'confirmed', 'rejected', 'cancelled', 'expired']
      .includes(r.status as string) &&
    boundedStr(r.consent_json, 65536) && boundedStr(r.source, 64) &&
    optCleanId(r.receipt_id) && optBoundedStr(r.condition, 32) &&
    optClientId(r.client_deal_id) && boundedStr(r.history_json, 1048576) &&
    optTsOk(r.confirmed_at) && optTsOk(r.expires_at) &&
    optBoundedStr(r.delivery_pin_hash, 128) &&
    optBoundedStr(r.delivery_pin_salt, 128) &&
    optCleanId(r.delivery_pin_created_by) &&
    optTsOk(r.delivery_pin_expires_at) &&
    intRange(r.delivery_attempts, 0, 1000) && optTsOk(r.delivered_at) &&
    optCleanId(r.delivered_by) && tsOk(r.created_at) && tsOk(r.updated_at);
}
function ratingRowSane(row: unknown): row is DealRatingRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.deal_id) !== null &&
    cleanId(r.listing_id) !== null && boundedStr(r.listing_title, 500) &&
    cleanId(r.author_id) !== null && cleanId(r.subject_id) !== null &&
    (r.role === 'buyer' || r.role === 'seller') &&
    intRange(r.stars, 1, 5) && boundedStr(r.comment, 2000) &&
    flag01(r.would_deal_again) &&
    (r.status === 'hidden' || r.status === 'revealed') &&
    tsOk(r.window_closes_at) && optTsOk(r.revealed_at) &&
    tsOk(r.created_at) && tsOk(r.updated_at);
}
function receiptRowSane(row: unknown): row is ReceiptRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.listing_id) !== null &&
    boundedStr(r.listing_title, 500) && optCleanId(r.category_id) &&
    optCleanId(r.city_id) && cleanId(r.seller_id) !== null &&
    cleanId(r.buyer_id) !== null && cleanId(r.initiator_id) !== null &&
    optMoneyOk(r.asking_price_minor) && moneyOk(r.final_price_minor) &&
    boundedStr(r.condition, 32) &&
    (r.currency_code === null || r.currency_code === undefined ||
      (typeof r.currency_code === 'string' &&
        CURRENCY_RE.test(r.currency_code))) &&
    boundedStr(r.status, 32) &&
    ['pending', 'confirmed', 'cancelled', 'expired']
      .includes(r.status as string) &&
    boundedStr(r.code_hash, 128) && intRange(r.code_attempts, 0, 1000) &&
    flag01(r.code_locked) && boundedStr(r.confirmations_json, 8192) &&
    boundedStr(r.consent_json, 65536) && optClientId(r.client_receipt_id) &&
    boundedStr(r.history_json, 1048576) && intRange(r.version, 0, 1000000) &&
    optTsOk(r.confirmed_at) && optCleanId(r.deal_confirmation_id) &&
    tsOk(r.expires_at) && tsOk(r.created_at) && tsOk(r.updated_at);
}
function storyRowSane(row: unknown): row is StoryRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.listing_id) !== null &&
    optCleanId(r.category_id) && optCleanId(r.city_id) &&
    optMoneyOk(r.final_price_minor) && optMoneyOk(r.asking_price_minor) &&
    (r.currency_code === null || r.currency_code === undefined ||
      (typeof r.currency_code === 'string' &&
        CURRENCY_RE.test(r.currency_code))) &&
    (r.days_to_sell === null || r.days_to_sell === undefined ||
      intRange(r.days_to_sell, 0, 100000)) &&
    boundedStr(r.note, 2000) && tsOk(r.created_at) && tsOk(r.updated_at);
}
function cardRowSane(row: unknown): row is DealCardRow {
  if (!isPlainObj(row)) return false;
  const r = row;
  return cleanId(r.id) !== null && typeof r.country_code === 'string' &&
    COUNTRY_RE.test(r.country_code) && cleanId(r.seller_id) !== null &&
    cleanId(r.category_id) !== null && optCleanId(r.city_id) &&
    optBoundedStr(r.slug, 200) && boundedStr(r.title, 500) &&
    moneyOk(r.price_minor) && (r.price_minor as number) > 0 &&
    typeof r.currency_code === 'string' &&
    CURRENCY_RE.test(r.currency_code) && boundedStr(r.price_type, 32) &&
    optBoundedStr(r.condition, 32) && boundedStr(r.attrs_json, 65536) &&
    tsOk(r.created_at) && optTsOk(r.published_at);
}
const mustRow = <T,>(row: T | null, ok: boolean): T => {
  if (!row || !ok) throw new Error('internal_error');
  return row;
};

async function readBody(request: Request): Promise<Body | null> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > 131072) return null;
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
  const auth: unknown = await authenticateRequest(request, env);
  if (!isPlainObj(auth) || typeof auth.state !== 'string') {
    return { error: internalError() };
  }
  const authError = (): Response => {
    let body: unknown;
    try { body = authRequiredBody('phase4_offers', pathname); }
    catch { body = null; }
    const safe = isPlainObj(body) &&
      JSON.stringify(body).length <= 1000 ? body
      : { detail: 'auth_required', code: 'auth_required',
          action: 'phase4_offers', return_to: pathname };
    return jsonNoStore(safe, 401);
  };
  if (auth.state === 'none' || auth.state === 'invalid') {
    return { error: authError() };
  }
  if (auth.state === 'unverifiable') {
    return { error: err(503, 'provider_not_configured') };
  }
  if (auth.state !== 'valid' || !isPlainObj(auth.claims) ||
      cleanId(auth.claims.sub) === null) {
    return { error: authError() };
  }
  const sub = auth.claims.sub as string;
  const claimsCountry = parseCountryCode(auth.claims.country);
  if (auth.claims.country !== undefined && auth.claims.country !== null &&
      (claimsCountry === null || !isSupportedCountry(claimsCountry))) {
    return { error: authError() };
  }
  const db: unknown = claimsCountry !== null
    ? dbForCountry(env, claimsCountry) : env.DB;
  if (!db) return { error: err(503, 'db_not_configured') };
  if (!dbShapeOk(db)) return { error: internalError() };
  const user: unknown = await (db as D1Database).prepare(
    'SELECT id, country_code, display_name, role, status, deleted_at, ' +
    'email_verified_at, phone_verified_at FROM users WHERE id = ?',
  ).bind(sub).first<UserRow>();
  if (!isPlainObj(user) || user.id !== sub ||
      typeof user.country_code !== 'string' ||
      !COUNTRY_RE.test(user.country_code) ||
      !boundedStr(user.display_name, 200) ||
      !boundedStr(user.role, 32) || !boundedStr(user.status, 32) ||
      !optTsOk(user.deleted_at) || !optTsOk(user.email_verified_at) ||
      !optTsOk(user.phone_verified_at)) {
    return user === null || !isPlainObj(user) || user.id !== sub ||
      (user.deleted_at !== null && user.deleted_at !== undefined)
      ? { error: authError() } : { error: internalError() };
  }
  if (user.deleted_at !== null && user.deleted_at !== undefined) {
    return { error: authError() };
  }
  if (user.status !== 'active') return { error: err(403, 'account_not_active') };
  if (!isSupportedCountry(user.country_code) ||
      (claimsCountry !== null && user.country_code !== claimsCountry)) {
    return { error: err(403, 'account_country_unsupported') };
  }
  const actorDb: unknown = dbForCountry(env, user.country_code) ?? db;
  if (!dbShapeOk(actorDb)) return { error: internalError() };
  applyAdminMfaDowngrade(env, auth, user as { role?: unknown });
  return { user: user as unknown as UserRow,
    db: actorDb as D1Database, country: user.country_code, env };
}
const isActor = (v: Actor | { error: Response }): v is Actor =>
  v !== null && typeof v === 'object' && !('error' in v);

/** Client country (query or body) must equal the account country.
 *  Malformed/huge/object values are bounded, never echoed verbatim. */
function countrySwitchError(actor: Actor, url: URL, body: Body): Response | null {
  const raw: unknown[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    raw.push(...url.searchParams.getAll(name));
    if (body[name] !== undefined) raw.push(body[name]);
  }
  const values: string[] = [];
  for (const v of raw) {
    if (v === null || v === undefined) continue;
    if (typeof v !== 'string' || v.trim().length > 8 || CTRL_RE.test(v)) {
      return err(400, 'country_unsupported', { country: null });
    }
    if (v.trim() !== '') values.push(v.trim().toUpperCase());
  }
  const distinct = [...new Set(values)];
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
  if (typeof v !== 'string' || v.trim().length < 8 || v.trim().length > 100
    || CTRL_RE.test(v) || v.includes('/') || v.includes('\\')) return 'invalid';
  return v.trim();
}
/** Major amount (legacy float) or *_minor int -> minor units. */
function moneyMinor(body: Body, majorName: string, minorName: string,
  opts: { maxMajor: number; minMajorExclusive?: number },
  currency?: string): number | null {
  const scale = 10 ** (exponentFor(currency ?? 'SAR') ?? 2);
  const minor = body[minorName];
  if (minor !== undefined && minor !== null) {
    if (typeof minor !== 'number' || !Number.isInteger(minor) || minor <= 0
      || minor > opts.maxMajor * scale) return null;
    if (opts.minMajorExclusive !== undefined
      && minor <= opts.minMajorExclusive * scale) return null;
    return minor;
  }
  const major = body[majorName];
  if (typeof major !== 'number' || !Number.isFinite(major) || major <= 0
    || major > opts.maxMajor) return null;
  if (opts.minMajorExclusive !== undefined && major <= opts.minMajorExclusive) return null;
  const rounded = isoMajorToMinor(major, currency ?? 'SAR');
  return rounded !== null && rounded > 0 &&
    rounded <= opts.maxMajor * scale ? rounded : null;
}
const major = (minor: number | null, currency?: string | null):
  number | null => minor === null
    ? null : minorToMajor(minor, currency ?? 'SAR');
function intIn(v: unknown, lo: number, hi: number, fallback: number): number | null {
  if (v === undefined || v === null) return fallback;
  return typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null;
}

type HistoryEntry = { action: string; by: string; at: number; amount_minor?: number };
const historyOf = (row: { history_json: string }): HistoryEntry[] =>
  historySafe(row);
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

// Unified Phase 6 path: inbox + phone/web push with preferences,
// mutes, quiet hours and delivery logging. Before this, offers /
// viewings / deals wrote the inbox row directly, so a seller never
// got a push for a buyer offer (or a viewing/deal update) unless
// they happened to open the app. Category 'offer' is cap-exempt
// (direct-party transactional); follower_offer is a seller promo
// blast, so it rides the capped 'promo' category like other
// marketing. from_user_id lets a recipient mute the sender.
// Best-effort: the offer/deal row itself is the record, and a
// notification failure must never fail the main write (the old
// direct insert could throw after the write and 500 the request).
// Dynamic import: phase6 imports listings-routes (cycle guard,
// same pattern as phase5-admin / groupa).
async function notify(actor: Actor, userId: string, kind: string,
  deepLink: string, dedupeKey: string, params: Body): Promise<void> {
  if (cleanId(userId) === null) return;
  try {
    const { notifyUser } = await import('./phase6-notifications.ts');
    await notifyUser(actor.env, actor.db, {
      userId, country: actor.country, kind,
      category: kind === 'follower_offer' ? 'promo' : 'offer',
      params: { ...params, from_user_id: actor.user.id },
      deepLink, dedupeKey,
    });
  } catch { /* inbox/push is best-effort; main write already landed */ }
}
async function blockedBetween(actor: Actor, a: string, b: string): Promise<boolean> {
  const row = await actor.db.prepare(
    'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
    '((blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)) LIMIT 1',
  ).bind(actor.country, a, b, b, a).first<{ x: number }>();
  if (row === null) return false;
  return true; // any present row blocks; malformed rows fail closed
}
async function blockedIds(actor: Actor): Promise<Set<string>> {
  const { results } = await actor.db.prepare(
    'SELECT blocked_id AS id FROM blocks WHERE blocker_id = ? AND country_code = ? ' +
    'UNION SELECT blocker_id AS id FROM blocks WHERE blocked_id = ? AND country_code = ?',
  ).bind(actor.user.id, actor.country, actor.user.id, actor.country)
    .all<{ id: string }>();
  return new Set(safeResults<{ id: string }>(results, 1000)
    .map((r) => r?.id).filter((id): id is string => cleanId(id) !== null));
}

const LISTING_COLS = 'id, country_code, seller_id, title, price_minor, ' +
  'currency_code, status, category_id, city_id, attrs_json, created_at, deleted_at';
async function loadListing(actor: Actor, listingId: string): Promise<ListingRow | null> {
  const row: unknown = await actor.db.prepare(
    `SELECT ${LISTING_COLS} FROM listings WHERE id = ? AND country_code = ? ` +
    'AND deleted_at IS NULL',
  ).bind(listingId, actor.country).first<ListingRow>();
  return listingRowSane(row) && row.id === listingId &&
    row.country_code === actor.country ? row : null;
}
function listingAttrs(listing: ListingRow): Body {
  return parseJsonObj(listing.attrs_json);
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
  return isPlainObj(row) && row.id === userId;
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
  // S18 (0063); optional so a pre-migration row still reads.
  counter_rounds?: number | null;
  last_buyer_amount_minor?: number | null;
  last_seller_amount_minor?: number | null;
  conversation_id?: string | null; reservation_id?: string | null;
  reserve_until?: number | null; expiry_notified_at?: number | null;
  closed_reason?: string | null;
}
const counterRoundsOf = (row: OfferRow): number =>
  intRange(row.counter_rounds, 0, 1000) ? (row.counter_rounds as number) : 0;
function offerView(row: OfferRow): Body {
  return {
    id: row.id, country_code: row.country_code, listing_id: row.listing_id,
    seller_id: row.seller_id, buyer_id: row.buyer_id,
    amount: major(row.amount_minor, row.currency_code), amount_minor: row.amount_minor,
    original_amount: major(row.original_amount_minor, row.currency_code),
    original_amount_minor: row.original_amount_minor,
    counter_amount: major(row.counter_amount_minor, row.currency_code),
    counter_amount_minor: row.counter_amount_minor,
    accepted_amount: major(row.accepted_amount_minor, row.currency_code),
    accepted_amount_minor: row.accepted_amount_minor,
    currency: row.currency_code, currency_code: row.currency_code,
    message: row.message, status: row.status,
    auto_reject_reason: row.auto_reject_reason, countered_by: row.countered_by,
    haggle_auto: row.haggle_auto === 1, client_offer_id: row.client_offer_id,
    decision_message: row.decision_message, decision_at: row.decision_at,
    decision_by: row.decision_by, action_history: historyOf(row),
    expires_at: row.expires_at, created_at: row.created_at,
    updated_at: row.updated_at, payment: 'offline_between_parties',
    // S18: negotiation state both clients render identically.
    counter_rounds: counterRoundsOf(row),
    max_counter_rounds: MAX_OFFER_COUNTER_ROUNDS,
    counter_rounds_remaining: Math.max(0,
      MAX_OFFER_COUNTER_ROUNDS - counterRoundsOf(row)),
    last_buyer_amount: major(row.last_buyer_amount_minor ?? null),
    last_buyer_amount_minor: row.last_buyer_amount_minor ?? null,
    last_seller_amount: major(row.last_seller_amount_minor ?? null),
    last_seller_amount_minor: row.last_seller_amount_minor ?? null,
    // Whose move it is: pending = seller, countered = buyer.
    awaiting: row.status === 'pending' ? 'seller'
      : row.status === 'countered' ? 'buyer' : null,
    conversation_id: row.conversation_id ?? null,
    reservation_id: row.reservation_id ?? null,
    reserve_until: row.reserve_until ?? null,
    closed_reason: row.closed_reason ?? null,
  };
}
/** Amount sanity vs the asking price (S18): warnings the client must
 *  confirm, never silent acceptance. Returns [] when asking is
 *  unknown/non-positive (free or unpriced listings). */
function amountWarnings(amountMinor: number, askingMinor: number | null): string[] {
  if (askingMinor === null || !moneyOk(askingMinor) || askingMinor <= 0) return [];
  const warnings: string[] = [];
  if (amountMinor > askingMinor) warnings.push('above_asking');
  if (amountMinor * 4 < askingMinor) warnings.push('far_below_asking');
  return warnings;
}
/** Expire one open offer and notify BOTH parties exactly once. The
 *  claim UPDATE (status + expiry_notified_at guard) is the dedupe:
 *  a racing read/sweep that loses the claim sends nothing. */
async function expireOfferClaimed(actor: Actor, row: OfferRow, now: number): Promise<boolean> {
  let claim: unknown;
  try {
    claim = await actor.db.prepare(
      "UPDATE listing_offers SET status = 'expired', updated_at = ?, " +
      'expiry_notified_at = ? WHERE id = ? AND status = ? ' +
      'AND expiry_notified_at IS NULL',
    ).bind(now, now, row.id, row.status).run();
  } catch {
    // Pre-0063 database: no expiry_notified_at column yet. Expire
    // without the stamp rather than failing the read.
    claim = await actor.db.prepare(
      "UPDATE listing_offers SET status = 'expired', updated_at = ? " +
      'WHERE id = ? AND status = ?',
    ).bind(now, row.id, row.status).run();
  }
  if (changesOf(claim) === 0) return false;
  for (const userId of [row.buyer_id, row.seller_id]) {
    await notify(actor, userId, 'listing_offer_update',
      `/listing/${row.listing_id}`, `offer:${row.id}:expired:${userId}`,
      { listing_id: row.listing_id, offer_id: row.id, status: 'expired' });
  }
  return true;
}
async function lazyExpireOffer(actor: Actor, row: OfferRow, now: number): Promise<OfferRow> {
  if ((row.status === 'pending' || row.status === 'countered') && row.expires_at <= now) {
    await expireOfferClaimed(actor, row, now);
    return { ...row, status: 'expired', updated_at: now,
      expiry_notified_at: now };
  }
  return row;
}
interface HaggleRuleRow {
  id: string; listing_id: string; seller_id: string; mode: string;
  max_discount_pct: number | null; floor_price_minor: number | null;
  auto_counter: number; active: number; created_at: number; updated_at: number;
}
function haggleFloorMinor(rule: HaggleRuleRow, askingMinor: number | null): number | null {
  if (!haggleRowSane(rule) || rule.active !== 1 ||
      askingMinor === null || !moneyOk(askingMinor) || askingMinor <= 0) return null;
  if (rule.mode === 'pct' && rule.max_discount_pct !== null &&
      rule.max_discount_pct !== undefined) {
    return Math.round(askingMinor * (100 - rule.max_discount_pct) / 100);
  }
  if (rule.floor_price_minor !== null && rule.floor_price_minor !== undefined) {
    return Math.min(rule.floor_price_minor, askingMinor);
  }
  return null;
}
function haggleView(rule: HaggleRuleRow | null, listing: ListingRow, owner: boolean): Body {
  if (!rule || !haggleRowSane(rule) || rule.listing_id !== listing.id ||
      rule.active !== 1) return { listing_id: listing.id, enabled: false };
  if (!owner) {
    // Buyers learn only that structured haggle exists; the floor/pct
    // would just move every offer to the floor.
    return { listing_id: listing.id, enabled: true, auto_counter: rule.auto_counter === 1 };
  }
  const floor = haggleFloorMinor(rule, listing.price_minor);
  return {
    listing_id: listing.id, enabled: true, mode: rule.mode,
    max_discount_pct: rule.max_discount_pct,
    floor_price: major(floor, listing.currency_code), floor_price_minor: floor,
    auto_counter: rule.auto_counter === 1, updated_at: rule.updated_at,
  };
}

async function createOffer(actor: Actor, listingId: string, body: Body): Promise<Response> {
  const amountMinor = moneyMinor(body, 'amount', 'amount_minor',
    { maxMajor: 1_000_000_000 }, actor.country);
  const message = cleanText(body.message);
  const expiresHours = intIn(body.expires_in_hours, 1, 720, 72);
  const cid = clientId(body, 'client_offer_id');
  if (amountMinor === null) return invalid('amount_invalid');
  if (message.length > 1000) return invalid('message_too_long');
  if (expiresHours === null) return invalid('expires_in_hours_invalid');
  if (cid === 'invalid') return invalid('client_offer_id_invalid');
  const listing = await loadListing(actor, listingId);
  if (!listing || listing.status !== 'active') return notFound('listing');
  // Sample listings take chat, never offers.
  if (await isDemoListing(actor.db, actor.country, listingId)) {
    return err(403, DEMO_LISTING_CODE);
  }
  if (listing.seller_id === actor.user.id) return err(400, 'own_listing_offer');
  const mode = listingMode(listing);
  if (mode === 'barter') return err(409, 'barter_listing_offer');
  if (mode === 'rental') return err(409, 'rental_listing_offer');
  const reserved = await actor.db.prepare(
    "SELECT id FROM listing_reservations WHERE listing_id = ? AND country_code = ? " +
    "AND status = 'reserved' AND expires_at > ? AND buyer_id <> ? LIMIT 1",
  ).bind(listingId, actor.country, Date.now(), actor.user.id).first<{ id: string }>();
  if (reserved) return err(409, 'listing_reserved_for_other'); // present row fails closed
  const reservedForYou = await actor.db.prepare(
    "SELECT id FROM listing_reservations WHERE listing_id = ? AND country_code = ? " +
    "AND status = 'reserved' AND expires_at > ? AND buyer_id = ? LIMIT 1",
  ).bind(listingId, actor.country, Date.now(), actor.user.id).first<{ id: string }>();
  if (reservedForYou) return err(409, 'listing_reserved_for_you');
  if (cid !== null) {
    const replay = await actor.db.prepare(
      'SELECT * FROM listing_offers WHERE buyer_id = ? AND client_offer_id = ?',
    ).bind(actor.user.id, cid).first<OfferRow>();
    if (replay && (!offerRowSane(replay) ||
        replay.buyer_id !== actor.user.id ||
        replay.country_code !== actor.country)) {
      return err(409, 'client_offer_id_conflict');
    }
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
  // S18 amount limits: above the asking price, or far below it, is
  // never accepted silently -- the client shows the warning and
  // resends with the matching confirm flag. Hard cap: twice asking.
  const warnings = amountWarnings(amountMinor, listing.price_minor);
  if (listing.price_minor !== null && listing.price_minor > 0 &&
      amountMinor > listing.price_minor * 2) {
    return err(422, 'offer_amount_too_high', {
      amount_warnings: warnings,
      asking_amount: major(listing.price_minor),
      asking_amount_minor: listing.price_minor,
    });
  }
  const unconfirmed = warnings.filter((w) =>
    w === 'above_asking' ? body.confirm_above_asking !== true
      : body.confirm_far_below_asking !== true);
  if (unconfirmed.length > 0) {
    return err(422, 'offer_amount_confirmation_required', {
      amount_warnings: unconfirmed,
      asking_amount: major(listing.price_minor),
      asking_amount_minor: listing.price_minor,
    });
  }
  const now = Date.now();
  // An expired counter/pending row must not block a fresh offer
  // forever: lazy-expire (with the one-time expiry notification)
  // before deciding the negotiation is still open.
  const counteredRaw = await actor.db.prepare(
    "SELECT * FROM listing_offers WHERE listing_id = ? AND buyer_id = ? " +
    "AND status = 'countered'",
  ).bind(listingId, actor.user.id).first<OfferRow>();
  if (counteredRaw && offerRowSane(counteredRaw)) {
    const countered = await lazyExpireOffer(actor, counteredRaw, now);
    if (countered.status === 'countered') {
      return err(409, 'counter_offer_open', { offer_id: countered.id });
    }
  } else if (counteredRaw) {
    return err(409, 'counter_offer_open'); // malformed row fails closed
  }
  const existingRaw = await actor.db.prepare(
    "SELECT * FROM listing_offers WHERE listing_id = ? AND buyer_id = ? " +
    "AND status = 'pending'",
  ).bind(listingId, actor.user.id).first<OfferRow>();
  const existing = existingRaw && offerRowSane(existingRaw)
    ? await lazyExpireOffer(actor, existingRaw, now) : existingRaw;
  if (existing && existing.status !== 'pending') {
    // Expired above; fall through to a fresh offer row.
  } else if (existing && (!offerRowSane(existing) ||
      existing.listing_id !== listingId ||
      existing.buyer_id !== actor.user.id ||
      existing.country_code !== actor.country ||
      existing.seller_id !== listing.seller_id)) {
    return err(409, 'offer_state_changed');
  }
  const openExisting = existing && existing.status === 'pending'
    ? existing : null;

  // Structured haggle / minimum-offer floor: auto-counter or politely
  // decline below the hidden floor; the floor itself is never revealed
  // and the seller is not notified (that is the point of the floor).
  const rule = await actor.db.prepare(
    'SELECT * FROM haggle_rules WHERE listing_id = ? AND country_code = ? AND active = 1',
  ).bind(listingId, actor.country).first<HaggleRuleRow>();
  const ruleOk = rule && haggleRowSane(rule) &&
    rule.listing_id === listingId && rule.seller_id === listing.seller_id
    ? rule : null;
  const attrs = listingAttrs(listing);
  const minOfferMinor = typeof attrs.min_offer_amount === 'number'
    && Number.isFinite(attrs.min_offer_amount) && attrs.min_offer_amount > 0
    && attrs.min_offer_amount <= 1_000_000_000
    ? isoMajorToMinor(attrs.min_offer_amount, listing.currency_code) : null;
  let floor = ruleOk ? haggleFloorMinor(ruleOk, listing.price_minor) : null;
  if (floor !== null && minOfferMinor !== null) floor = Math.max(floor, minOfferMinor);
  const haggleIntervenes = floor !== null && amountMinor < floor;
  const belowMin = !haggleIntervenes && minOfferMinor !== null && amountMinor < minOfferMinor;
  if (haggleIntervenes || belowMin) {
    let outcome: 'counter' | 'decline' = 'decline';
    let counterMinor: number | null = null;
    if (haggleIntervenes && ruleOk && ruleOk.auto_counter === 1
      && listing.price_minor !== null && floor !== null) {
      const recent = await actor.db.prepare(
        'SELECT COUNT(*) AS n FROM haggle_events WHERE listing_id = ? AND buyer_id = ? ' +
        "AND outcome = 'counter' AND created_at >= ?",
      ).bind(listingId, actor.user.id, now - 7 * DAY).first<{ n: number }>();
      if (countOf(recent) < 3) {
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
    const id = openExisting?.id ?? crypto.randomUUID();
    const status = outcome === 'counter' ? 'countered' : 'auto_rejected';
    const history = pushHistory(openExisting ?? { history_json: '[]' }, {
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
      openExisting?.created_at ?? now, now,
      // S18: the haggle auto-counter is a counter round; both sides'
      // latest numbers are recorded for the next counter's bounds.
      (openExisting ? counterRoundsOf(openExisting) : 0) +
        (outcome === 'counter' ? 1 : 0),
      amountMinor, counterMinor,
    ];
    if (openExisting) {
      await actor.db.prepare(
        'UPDATE listing_offers SET country_code = ?, listing_id = ?, seller_id = ?, ' +
        'buyer_id = ?, amount_minor = ?, original_amount_minor = ?, ' +
        'counter_amount_minor = ?, currency_code = ?, message = ?, status = ?, ' +
        'auto_reject_reason = ?, countered_by = ?, haggle_auto = ?, ' +
        'client_offer_id = ?, decision_at = ?, decision_by = \'system\', ' +
        'history_json = ?, expires_at = ?, created_at = ?, updated_at = ?, ' +
        'counter_rounds = ?, last_buyer_amount_minor = ?, ' +
        'last_seller_amount_minor = ? WHERE id = ?',
      ).bind(...values, id).run();
    } else {
      await actor.db.prepare(
        'INSERT INTO listing_offers (id, country_code, listing_id, seller_id, buyer_id, ' +
        'amount_minor, original_amount_minor, counter_amount_minor, currency_code, ' +
        'message, status, auto_reject_reason, countered_by, haggle_auto, ' +
        'client_offer_id, decision_at, decision_by, history_json, expires_at, ' +
        'created_at, updated_at, counter_rounds, last_buyer_amount_minor, ' +
        'last_seller_amount_minor) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ' +
        "?, ?, 'system', ?, ?, ?, ?, ?, ?, ?)",
      ).bind(id, ...values).run();
    }
    const row = mustRow(await actor.db.prepare(
      'SELECT * FROM listing_offers WHERE id = ?')
      .bind(id).first<OfferRow>(), true);
    if (!offerRowSane(row) || row.id !== id ||
        row.country_code !== actor.country) throw new Error('internal_error');
    await notify(actor, actor.user.id, 'listing_offer_update', `/listing/${listingId}`,
      `offer:${id}:${status}:${now}`, { listing_id: listingId, offer_id: id, status });
    const view: Body = { ...offerView(row as OfferRow), amount_warnings: warnings };
    if (haggleIntervenes) view.haggle = { outcome };
    if (belowMin && attrs.min_offer_visibility === 'public' && minOfferMinor !== null) {
      view.min_offer = { amount: major(minOfferMinor, listing.currency_code), amount_minor: minOfferMinor,
        currency_code: listing.currency_code };
    }
    return jsonNoStore(view);
  }

  const expiresAt = now + expiresHours * HOUR;
  if (openExisting) {
    const history = pushHistory(openExisting,
      { action: 'revise', by: actor.user.id, at: now, amount_minor: amountMinor });
    await actor.db.prepare(
      'UPDATE listing_offers SET amount_minor = ?, original_amount_minor = ?, ' +
      'message = ?, client_offer_id = ?, history_json = ?, expires_at = ?, ' +
      'last_buyer_amount_minor = ?, expiry_notified_at = NULL, ' +
      'updated_at = ? WHERE id = ? AND status = \'pending\'',
    ).bind(amountMinor, amountMinor, message, cid, history, expiresAt,
      amountMinor, now,
      openExisting.id).run();
    const row = mustRow(await actor.db.prepare(
      'SELECT * FROM listing_offers WHERE id = ?')
      .bind(openExisting.id).first<OfferRow>(), true);
    if (!offerRowSane(row) || row.id !== openExisting.id ||
        row.country_code !== actor.country) throw new Error('internal_error');
    await notify(actor, listing.seller_id, 'listing_offer', `/listing/${listingId}`,
      `offer:${openExisting.id}:revise:${now}`,
      { listing_id: listingId, offer_id: openExisting.id, amount_minor: amountMinor });
    return jsonNoStore({ ...offerView(row as OfferRow), amount_warnings: warnings });
  }
  const id = crypto.randomUUID();
  await actor.db.prepare(
    'INSERT INTO listing_offers (id, country_code, listing_id, seller_id, buyer_id, ' +
    'amount_minor, original_amount_minor, currency_code, message, status, ' +
    'client_offer_id, history_json, expires_at, created_at, updated_at, ' +
    'last_buyer_amount_minor) ' +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)",
  ).bind(id, actor.country, listingId, listing.seller_id, actor.user.id,
    amountMinor, amountMinor, listing.currency_code, message, cid,
    JSON.stringify([{ action: 'create', by: actor.user.id, at: now, amount_minor: amountMinor }]),
    expiresAt, now, now, amountMinor).run();
  const row = mustRow(await actor.db.prepare(
    'SELECT * FROM listing_offers WHERE id = ?')
    .bind(id).first<OfferRow>(), true);
  if (!offerRowSane(row) || row.id !== id ||
      row.country_code !== actor.country) throw new Error('internal_error');
  await notify(actor, listing.seller_id, 'listing_offer', `/listing/${listingId}`,
    `offer:${id}:create`, { listing_id: listingId, offer_id: id, amount_minor: amountMinor });
  return jsonNoStore({ ...offerView(row as OfferRow), amount_warnings: warnings });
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
  for (const row of safeResults<OfferRow>(results, 200)) {
    if (!offerRowSane(row) || row.listing_id !== listingId ||
        row.country_code !== actor.country ||
        row.seller_id !== actor.user.id) continue;
    items.push(offerView(await lazyExpireOffer(actor, row, now)));
  }
  return jsonNoStore(items);
}

async function myOffers(actor: Actor, url: URL): Promise<Response> {
  const role = url.searchParams.get('role') ?? 'all';
  if (repeatedDiffers(url, 'role') ||
      !['all', 'buyer', 'seller'].includes(role)) return err(400, 'role_invalid');
  const where = role === 'buyer' ? 'buyer_id = ?'
    : role === 'seller' ? 'seller_id = ?' : '(buyer_id = ? OR seller_id = ?)';
  const binds = role === 'all'
    ? [actor.country, actor.user.id, actor.user.id]
    : [actor.country, actor.user.id];
  // Post-737 web audit: limit/offset paging (defaults keep the
  // legacy first-100 array for mobile/profile). The listing
  // existence filter is in SQL so pages stay full-size.
  const limit = limitOf(url, 100, 100);
  if (limit === null) return err(400, 'limit_invalid');
  const offsetRaw = url.searchParams.get('offset');
  const offset = offsetRaw === null ? 0
    : (/^\d{1,6}$/.test(offsetRaw) ? Number(offsetRaw) : null);
  if (offset === null || repeatedDiffers(url, 'offset')) {
    return err(400, 'offset_invalid');
  }
  const { results } = await actor.db.prepare(
    `SELECT * FROM listing_offers WHERE country_code = ? AND ${where} ` +
    'AND EXISTS (SELECT 1 FROM listings l WHERE l.id = listing_offers.listing_id ' +
    'AND l.country_code = listing_offers.country_code AND l.deleted_at IS NULL) ' +
    'ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?',
  ).bind(...binds, limit, offset).all<OfferRow>();
  const now = Date.now();
  const items: Body[] = [];
  for (const raw of safeResults<OfferRow>(results, limit)) {
    if (!offerRowSane(raw) || raw.country_code !== actor.country ||
        (raw.buyer_id !== actor.user.id &&
          raw.seller_id !== actor.user.id)) continue;
    const row = await lazyExpireOffer(actor, raw, now);
    const listing = await loadListing(actor, row.listing_id);
    if (!listing) continue;
    items.push({
      ...offerView(row), is_seller: row.seller_id === actor.user.id,
      listing: {
        id: listing.id, title: listing.title, price: major(listing.price_minor, listing.currency_code),
        price_minor: listing.price_minor, currency: listing.currency_code,
        currency_code: listing.currency_code, status: listing.status,
      },
    });
  }
  return jsonNoStore(items);
}

/** S18 accept, atomically: claim the offer, hold the listing
 *  temporarily (listing_reservations 'reserved'), open/reuse the real
 *  cv_ conversation for (listing, buyer) exactly as chat-routes
 *  derives it, and close every other open offer as 'superseded'.
 *  One D1 batch: the 0063 unique index (one live hold per listing)
 *  makes a racing second accept roll back whole, and every later
 *  statement is guarded on this offer having been claimed, so a
 *  lost claim writes nothing. No payment/escrow/guarantee: the hold
 *  is a time-boxed record the parties settle offline. */
async function acceptOfferAtomic(actor: Actor, offer: OfferRow, body: Body,
  message: string, cid: string | null, now: number): Promise<Response> {
  const reserveHours = intIn(body.reserve_hours, 1, 168,
    DEFAULT_OFFER_RESERVE_HOURS);
  if (reserveHours === null) return invalid('reserve_hours_invalid');
  const listing = await loadListing(actor, offer.listing_id);
  if (!listing) return err(409, 'listing_unavailable');
  if (listing.status !== 'active') return err(409, 'listing_not_active');
  // Lapsed holds free the listing before the unique index sees them.
  await actor.db.prepare(
    "UPDATE listing_reservations SET status = 'expired', updated_at = ? " +
    "WHERE listing_id = ? AND country_code = ? AND status = 'reserved' " +
    'AND expires_at <= ?',
  ).bind(now, offer.listing_id, actor.country, now).run();
  const liveHold = await actor.db.prepare(
    'SELECT id, buyer_id FROM listing_reservations WHERE listing_id = ? ' +
    "AND country_code = ? AND status = 'reserved' AND expires_at > ? LIMIT 1",
  ).bind(offer.listing_id, actor.country, now)
    .first<{ id: string; buyer_id: string }>();
  if (liveHold) return err(409, 'listing_already_reserved');
  // A buyer with an open reserve *request* on this listing reuses
  // that row (uq_reservation_open) instead of inserting a second.
  const requested = await actor.db.prepare(
    'SELECT id FROM listing_reservations WHERE listing_id = ? ' +
    "AND country_code = ? AND buyer_id = ? AND status = 'requested' LIMIT 1",
  ).bind(offer.listing_id, actor.country, offer.buyer_id)
    .first<{ id: string }>();
  const reservationId = requested && cleanId(requested.id) !== null
    ? requested.id : crypto.randomUUID();
  const dedupeKey = `${actor.country}:${offer.listing_id}:${offer.buyer_id}`;
  const conversationId = `cv_${(await sha256Hex(dedupeKey)).slice(0, 32)}`;
  const reserveUntil = now + reserveHours * HOUR;
  const history = pushHistory(offer, { action: 'accept',
    by: actor.user.id, at: now, amount_minor: offer.amount_minor });
  const claimed = 'EXISTS (SELECT 1 FROM listing_offers WHERE id = ? ' +
    "AND status = 'accepted' AND reservation_id = ?)";
  const reserveHistory = JSON.stringify([
    { action: 'offer_accepted', by: actor.user.id, at: now,
      amount_minor: offer.amount_minor }]);
  const statements = [
    actor.db.prepare(
      'UPDATE listing_offers SET status = \'accepted\', ' +
      'accepted_amount_minor = ?, decision_message = ?, decision_at = ?, ' +
      'decision_by = ?, client_action_id = ?, history_json = ?, ' +
      'conversation_id = ?, reservation_id = ?, reserve_until = ?, ' +
      'updated_at = ? WHERE id = ? AND status = ? ' +
      // Listing must still be active at claim time: it was checked
      // before the batch, but a sale/pause/delete landing between
      // check and batch must not reserve a gone listing.
      'AND EXISTS (SELECT 1 FROM listings WHERE id = ? ' +
      "AND country_code = ? AND status = 'active' AND deleted_at IS NULL)",
    ).bind(offer.amount_minor, message, now, actor.user.id, cid, history,
      conversationId, reservationId, reserveUntil, now, offer.id,
      offer.status, offer.listing_id, actor.country),
  ];
  if (requested && cleanId(requested.id) !== null) {
    statements.push(actor.db.prepare(
      "UPDATE listing_reservations SET status = 'reserved', " +
      'hold_hours = ?, expires_at = ?, responded_at = ?, ' +
      'history_json = ?, listing_title = ?, updated_at = ? ' +
      `WHERE id = ? AND status = 'requested' AND ${claimed}`,
    ).bind(reserveHours, reserveUntil, now, reserveHistory, listing.title,
      now, reservationId, offer.id, reservationId));
  } else {
    statements.push(actor.db.prepare(
      'INSERT INTO listing_reservations (id, country_code, listing_id, ' +
      'buyer_id, seller_id, hold_hours, message, status, expires_at, ' +
      'created_at, updated_at, listing_title, history_json, responded_at) ' +
      "SELECT ?, ?, ?, ?, ?, ?, '', 'reserved', ?, ?, ?, ?, ?, ? " +
      `WHERE ${claimed}`,
    ).bind(reservationId, actor.country, offer.listing_id, offer.buyer_id,
      offer.seller_id, reserveHours, reserveUntil, now, now, listing.title,
      reserveHistory, now, offer.id, reservationId));
  }
  statements.push(
    actor.db.prepare(
      'INSERT OR IGNORE INTO conversations (id, country_code, listing_id, ' +
      'kind, last_seq, last_message_at, created_at, updated_at, dedupe_key) ' +
      "SELECT ?, ?, ?, 'direct', 0, NULL, ?, ?, ? " + `WHERE ${claimed}`,
    ).bind(conversationId, actor.country, offer.listing_id, now, now,
      dedupeKey, offer.id, reservationId),
    actor.db.prepare(
      'INSERT OR IGNORE INTO conversation_participants ' +
      '(conversation_id, user_id, role, joined_at) ' +
      "SELECT ?, ?, 'buyer', ? WHERE EXISTS (SELECT 1 FROM conversations " +
      'WHERE id = ?)',
    ).bind(conversationId, offer.buyer_id, now, conversationId),
    actor.db.prepare(
      'INSERT OR IGNORE INTO conversation_participants ' +
      '(conversation_id, user_id, role, joined_at) ' +
      "SELECT ?, ?, 'seller', ? WHERE EXISTS (SELECT 1 FROM conversations " +
      'WHERE id = ?)',
    ).bind(conversationId, offer.seller_id, now, conversationId),
    // Re-open the thread for a party who had left/archived it.
    actor.db.prepare(
      'UPDATE conversation_participants SET left_at = NULL, ' +
      'archived_at = NULL WHERE conversation_id = ? AND user_id IN (?, ?) ' +
      `AND ${claimed}`,
    ).bind(conversationId, offer.buyer_id, offer.seller_id, offer.id,
      reservationId),
    // Every other open offer on the listing closes as superseded;
    // their buyers are notified below (never silently dropped).
    actor.db.prepare(
      "UPDATE listing_offers SET status = 'superseded', " +
      "closed_reason = 'another_offer_accepted', decision_at = ?, " +
      'decision_by = ?, updated_at = ? WHERE listing_id = ? ' +
      "AND country_code = ? AND id <> ? AND status IN ('pending', 'countered') " +
      `AND ${claimed}`,
    ).bind(now, actor.user.id, now, offer.listing_id, actor.country,
      offer.id, offer.id, reservationId),
  );
  try {
    await actor.db.batch(statements);
  } catch {
    // Unique live-hold index (or open-reservation index) lost the
    // race: the whole batch rolled back, nothing was accepted.
    return err(409, 'listing_already_reserved');
  }
  const row = await actor.db.prepare(
    'SELECT * FROM listing_offers WHERE id = ?',
  ).bind(offer.id).first<OfferRow>();
  if (!row || !offerRowSane(row) || row.status !== 'accepted' ||
      row.reservation_id !== reservationId) {
    return err(409, 'offer_state_changed');
  }
  const { results } = await actor.db.prepare(
    'SELECT id, buyer_id FROM listing_offers WHERE listing_id = ? ' +
    "AND country_code = ? AND status = 'superseded' AND decision_at = ? " +
    'LIMIT 500',
  ).bind(offer.listing_id, actor.country, now)
    .all<{ id: string; buyer_id: string }>();
  const superseded = safeResults<{ id: string; buyer_id: string }>(
    results, 500).filter((r) => cleanId(r?.id) !== null &&
      cleanId(r?.buyer_id) !== null);
  for (const other of superseded) {
    await notify(actor, other.buyer_id, 'listing_offer_update',
      `/listing/${offer.listing_id}`, `offer:${other.id}:superseded`,
      { listing_id: offer.listing_id, offer_id: other.id,
        status: 'superseded' });
  }
  const recipient = actor.user.id === offer.seller_id
    ? offer.buyer_id : offer.seller_id;
  await notify(actor, recipient, 'listing_offer_update',
    `/chat?convo=${conversationId}`, `offer:${offer.id}:accepted`,
    { listing_id: offer.listing_id, offer_id: offer.id,
      status: 'accepted', conversation_id: conversationId,
      reserve_until: reserveUntil });
  const view = offerView(row);
  return jsonNoStore({ success: true, offer_id: offer.id,
    status: 'accepted', offer: view, ...view,
    conversation_id: conversationId, reservation_id: reservationId,
    reserve_until: reserveUntil, superseded_count: superseded.length });
}

async function decideOffer(actor: Actor, offerId: string, body: Body): Promise<Response> {
  const action = str(body.action);
  if (!['accept', 'reject', 'counter', 'withdraw'].includes(action)) {
    return invalid('action_invalid');
  }
  const message = cleanText(body.message);
  if (message.length > 1000) return invalid('message_too_long');
  const cid = clientId(body, 'client_action_id');
  if (cid === 'invalid') return invalid('client_action_id_invalid');
  const counterMinor = action === 'counter'
    ? moneyMinor(body, 'counter_amount', 'counter_amount_minor',
      { maxMajor: 1_000_000_000 }, actor.country)
    : null;
  if (action === 'counter' && counterMinor === null) return invalid('counter_amount_required');
  const found = await actor.db.prepare(
    'SELECT * FROM listing_offers WHERE id = ? AND country_code = ?',
  ).bind(offerId, actor.country).first<OfferRow>();
  if (!found || !offerRowSane(found) || found.id !== offerId ||
      found.country_code !== actor.country ||
      (actor.user.id !== found.seller_id && actor.user.id !== found.buyer_id)) {
    return notFound('offer');
  }
  if (cid !== null && found.client_action_id === cid) {
    return jsonNoStore({ success: true, idempotent_replay: true,
      offer_id: offerId, status: found.status, offer: offerView(found),
      conversation_id: found.conversation_id ?? null,
      reservation_id: found.reservation_id ?? null,
      reserve_until: found.reserve_until ?? null });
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
  // Turn-taking (S18): pending = buyer's number on the table, seller
  // decides; countered = seller's (or haggle system's) number, buyer
  // decides. Either side may counter back on its own turn, up to the
  // round cap. The buyer may withdraw on either turn.
  if (action === 'withdraw') {
    if (isSeller) return err(403, 'buyer_withdraws_offer');
  } else if (offer.status === 'pending' && !isSeller) {
    return err(403, 'seller_decides_pending_offer');
  } else if (offer.status === 'countered' && isSeller) {
    return err(403, 'buyer_decides_counter_offer');
  }
  if ((action === 'accept' || action === 'counter') &&
      await isDemoListing(actor.db, actor.country, offer.listing_id)) {
    return err(403, DEMO_LISTING_CODE);
  }
  if (action === 'accept') {
    return acceptOfferAtomic(actor, offer, body, message, cid, now);
  }
  const rounds = counterRoundsOf(offer);
  let warnings: string[] = [];
  if (action === 'counter' && counterMinor !== null) {
    if (rounds >= MAX_OFFER_COUNTER_ROUNDS) {
      return err(409, 'counter_rounds_exhausted', {
        counter_rounds: rounds, max_counter_rounds: MAX_OFFER_COUNTER_ROUNDS });
    }
    const listing = await loadListing(actor, offer.listing_id);
    const asking = listing?.price_minor ?? null;
    warnings = amountWarnings(counterMinor, asking);
    // A counter must move toward the other side, never away from it
    // or sideways: seller counters below asking and above the
    // buyer's last number; buyer counters above their own last
    // number and below the seller's last number.
    const lastBuyer = offer.last_buyer_amount_minor ??
      offer.original_amount_minor;
    const lastSeller = offer.last_seller_amount_minor ??
      offer.counter_amount_minor;
    if (isSeller) {
      if (counterMinor <= lastBuyer) {
        return err(422, 'counter_must_exceed_buyer_offer', {
          last_buyer_amount: major(lastBuyer),
          last_buyer_amount_minor: lastBuyer });
      }
      if (asking !== null && asking > 0 && counterMinor > asking) {
        return err(422, 'counter_above_asking', {
          asking_amount: major(asking), asking_amount_minor: asking });
      }
    } else {
      if (counterMinor <= lastBuyer) {
        return err(422, 'counter_must_exceed_own_offer', {
          last_buyer_amount: major(lastBuyer),
          last_buyer_amount_minor: lastBuyer });
      }
      if (lastSeller !== null && counterMinor >= lastSeller) {
        return err(422, 'counter_must_be_below_seller_counter', {
          last_seller_amount: major(lastSeller),
          last_seller_amount_minor: lastSeller });
      }
      const unconfirmed = warnings.filter((w) =>
        w === 'above_asking' ? body.confirm_above_asking !== true
          : body.confirm_far_below_asking !== true);
      if (unconfirmed.length > 0) {
        return err(422, 'offer_amount_confirmation_required', {
          amount_warnings: unconfirmed,
          asking_amount: major(asking), asking_amount_minor: asking });
      }
    }
  }
  const status = action === 'reject' ? 'rejected'
    : action === 'withdraw' ? 'withdrawn'
    : isSeller ? 'countered' : 'pending';
  const amountMinor = action === 'counter' && counterMinor !== null
    ? counterMinor : offer.amount_minor;
  const history = pushHistory(offer,
    { action, by: actor.user.id, at: now, amount_minor: amountMinor });
  const claim = await actor.db.prepare(
    'UPDATE listing_offers SET status = ?, amount_minor = ?, ' +
    'counter_amount_minor = ?, countered_by = ?, ' +
    'decision_message = ?, decision_at = ?, decision_by = ?, ' +
    'client_action_id = ?, history_json = ?, expires_at = ?, ' +
    'counter_rounds = ?, last_buyer_amount_minor = ?, ' +
    'last_seller_amount_minor = ?, closed_reason = ?, ' +
    'expiry_notified_at = NULL, updated_at = ? ' +
    'WHERE id = ? AND status = ?',
  ).bind(status, amountMinor,
    action === 'counter' ? counterMinor : offer.counter_amount_minor,
    action === 'counter' ? actor.user.id : offer.countered_by,
    message, now, actor.user.id, cid, history,
    action === 'counter' ? now + 72 * HOUR : offer.expires_at,
    action === 'counter' ? rounds + 1 : rounds,
    action === 'counter' && !isSeller ? counterMinor
      : offer.last_buyer_amount_minor ?? offer.original_amount_minor,
    action === 'counter' && isSeller ? counterMinor
      : offer.last_seller_amount_minor ?? offer.counter_amount_minor,
    action === 'withdraw' ? 'withdrawn_by_buyer' : offer.closed_reason ?? null,
    now, offerId, offer.status).run();
  if (changesOf(claim) === 0) return err(409, 'offer_state_changed');
  const row = mustRow(await actor.db.prepare(
    'SELECT * FROM listing_offers WHERE id = ?')
    .bind(offerId).first<OfferRow>(), true);
  if (!offerRowSane(row) || row.id !== offerId ||
      row.country_code !== actor.country) throw new Error('internal_error');
  const recipient = isSeller ? offer.buyer_id : offer.seller_id;
  await notify(actor, recipient, 'listing_offer_update', `/listing/${offer.listing_id}`,
    `offer:${offerId}:${status}:${now}`,
    { listing_id: offer.listing_id, offer_id: offerId, status });
  const view = offerView(row as OfferRow);
  return jsonNoStore({ success: true, offer_id: offerId, status,
    offer: view, ...view, amount_warnings: warnings });
}

/** S18 expiry sweep (hourly cron): expire open offers past their
 *  deadline and notify both parties once each. Bounded per DB;
 *  pre-0063 databases report zeros instead of failing the tick. */
export async function sweepOfferExpiry(
  env: Env, db: D1Database, now: number,
): Promise<{ expired: number; notified: number }> {
  let rows: OfferRow[] = [];
  try {
    const { results } = await db.prepare(
      'SELECT * FROM listing_offers ' +
      "WHERE status IN ('pending', 'countered') AND expires_at <= ? " +
      'ORDER BY expires_at ASC LIMIT 500',
    ).bind(now).all<OfferRow>();
    rows = safeResults<OfferRow>(results, 500);
  } catch {
    return { expired: 0, notified: 0 };
  }
  let expired = 0;
  for (const row of rows) {
    if (!offerRowSane(row)) continue;
    const actor: Actor = {
      user: { id: row.seller_id } as UserRow, db,
      country: row.country_code, env,
    };
    if (await expireOfferClaimed(actor, row, now)) expired += 1;
  }
  return { expired, notified: expired * 2 };
}

async function setHaggleRule(actor: Actor, listingId: string, body: Body): Promise<Response> {
  const listing = await loadListing(actor, listingId);
  if (!listing || listing.seller_id !== actor.user.id) return notFound('listing');
  if (await isDemoListing(actor.db, actor.country, listingId)) {
    return err(403, DEMO_LISTING_CODE);
  }
  if (listingMode(listing) !== 'standard' || listing.price_minor === null
    || listing.price_minor <= 0) return err(409, 'haggle_requires_priced_standard_listing');
  if (!['active', 'paused'].includes(listing.status)) return err(409, 'listing_not_active');
  const pctRaw = body.max_discount_pct;
  const floorMinor = body.floor_price === undefined && body.floor_price_minor === undefined
    ? null : moneyMinor(body, 'floor_price', 'floor_price_minor',
      { maxMajor: 1e12 }, actor.country);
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
  if (existing && (!haggleRowSane(existing) ||
      existing.listing_id !== listingId ||
      existing.seller_id !== actor.user.id)) {
    return err(409, 'haggle_rule_conflict');
  }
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
  if (rule && (!haggleRowSane(rule) || rule.listing_id !== listingId ||
      rule.seller_id !== actor.user.id)) throw new Error('internal_error');
  return jsonNoStore(haggleView(rule, listing, true));
}

async function getHaggleRule(actor: Actor, listingId: string): Promise<Response> {
  const listing = await loadListing(actor, listingId);
  if (!listing) return notFound('listing');
  const rule = await actor.db.prepare(
    'SELECT * FROM haggle_rules WHERE listing_id = ? AND country_code = ?',
  ).bind(listingId, actor.country).first<HaggleRuleRow>();
  const ruleOk = rule && haggleRowSane(rule) &&
    rule.listing_id === listingId && rule.seller_id === listing.seller_id
    ? rule : null;
  return jsonNoStore(haggleView(ruleOk, listing, listing.seller_id === actor.user.id));
}

async function deleteHaggleRule(actor: Actor, listingId: string): Promise<Response> {
  const res = await actor.db.prepare(
    'DELETE FROM haggle_rules WHERE listing_id = ? AND seller_id = ? AND country_code = ?',
  ).bind(listingId, actor.user.id, actor.country).run();
  if (changesOf(res) === 0) return notFound('haggle_rule');
  return jsonNoStore({ listing_id: listingId, enabled: false });
}

async function offerToInterested(actor: Actor, listingId: string, body: Body): Promise<Response> {
  const listing = await loadListing(actor, listingId);
  if (!listing || listing.seller_id !== actor.user.id || listing.status !== 'active') {
    return notFound('listing');
  }
  if (await isDemoListing(actor.db, actor.country, listingId)) {
    return err(403, DEMO_LISTING_CODE);
  }
  if (listingMode(listing) !== 'standard') return err(409, 'seller_offer_standard_only');
  if (listing.price_minor === null || listing.price_minor <= 0) {
    return invalid('price_required');
  }
  const amountMinor = body.amount === undefined && body.amount_minor === undefined
    ? null : moneyMinor(body, 'amount', 'amount_minor',
    { maxMajor: 1_000_000_000 }, actor.country);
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
  const message = maskSafe(cleanText(body.message)).slice(0, 500);
  const expiresHours = intIn(body.expires_in_hours, 1, 336, 72);
  if (expiresHours === null) return invalid('expires_in_hours_invalid');
  const now = Date.now();
  const last = await actor.db.prepare(
    'SELECT created_at FROM seller_offers WHERE listing_id = ? AND seller_id = ? ' +
    'ORDER BY created_at DESC LIMIT 1',
  ).bind(listingId, actor.user.id).first<{ created_at: number }>();
  if (last && (!isPlainObj(last) || !tsOk(last.created_at) ||
      now - last.created_at < 7 * DAY)) return err(429, 'seller_offer_cooldown');
  // Interested = favorite / prior offer in this country (watches and
  // price-alerts land in Phase 6; their tables do not exist yet).
  const { results: interested } = await actor.db.prepare(
    'SELECT user_id AS id FROM favorites WHERE listing_id = ? AND country_code = ? ' +
    'UNION SELECT buyer_id AS id FROM listing_offers WHERE listing_id = ? ' +
    'AND country_code = ?',
  ).bind(listingId, actor.country, listingId, actor.country).all<{ id: string }>();
  const blocked = await blockedIds(actor);
  const recipients: string[] = [];
  for (const row of safeResults<{ id: string }>(interested, 400)) {
    if (!isPlainObj(row) || cleanId(row.id) === null ||
        row.id === actor.user.id || blocked.has(row.id)) continue;
    if (await counterpartyOk(actor, row.id)) recipients.push(row.id);
    if (recipients.length >= 200) break;
  }
  if (recipients.length === 0) return err(409, 'no_interested_users');
  const expiresAt = now + expiresHours * HOUR;
  // A pending seller offer past its expiry must not silently swallow
  // this send via the one-pending unique index (the per-recipient
  // insert below skips conflicts): expire stale rows for this
  // listing first, exactly as list/respond lazy expiry would.
  await actor.db.prepare(
    "UPDATE seller_offers SET status = 'expired', updated_at = ? " +
    "WHERE listing_id = ? AND country_code = ? AND status = 'pending' " +
    'AND expires_at <= ?',
  ).bind(now, listingId, actor.country, now).run();
  let sent = 0;
  const pendingNotes: Array<Promise<void>> = [];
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
    // Push transport per recipient is a network fetch; awaiting 200
    // of them serially would stall the seller's request. Collect and
    // drain in bounded parallel chunks below (notify never throws).
    pendingNotes.push(notify(actor, buyerId, 'seller_offer',
      `/listing/${listingId}`, `seller_offer:${id}`,
      { listing_id: listingId, offer_id: id, amount_minor: finalMinor }));
  }
  for (let i = 0; i < pendingNotes.length; i += 25) {
    await Promise.all(pendingNotes.slice(i, i + 25));
  }
  if (sent === 0) return err(409, 'no_interested_users');
  return jsonNoStore({
    listing_id: listingId, amount: major(finalMinor, listing.currency_code), amount_minor: finalMinor,
    asking_price: major(listing.price_minor, listing.currency_code), asking_price_minor: listing.price_minor,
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
  if (await isDemoListing(actor.db, actor.country, listingId)) {
    return err(403, DEMO_LISTING_CODE);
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
      if (!isPlainObj(replay) || cleanId(replay.id) === null ||
          replay.country_code !== actor.country ||
          replay.seller_id !== actor.user.id ||
          replay.listing_id !== listingId || replay.discount_pct !== pct
          || replay.hours !== hours || !tsOk(replay.expires_at) ||
          !tsOk(replay.created_at)) {
        return err(409, 'client_offer_id_conflict');
      }
      return jsonNoStore({ offer: {
        id: replay.id, country_code: replay.country_code,
        listing_id: replay.listing_id, seller_id: replay.seller_id,
        discount_pct: replay.discount_pct, hours: replay.hours,
        client_offer_id: cid, expires_at: replay.expires_at,
        created_at: replay.created_at,
      }, followers_notified: 0, idempotent_replay: true });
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
  const pendingNotes: Array<Promise<void>> = [];
  for (const follower of safeResults<{ id: string }>(followers, 200)) {
    if (!isPlainObj(follower) || cleanId(follower.id) === null ||
        blocked.has(follower.id)) continue;
    if (!(await counterpartyOk(actor, follower.id))) continue;
    pendingNotes.push(notify(actor, follower.id, 'follower_offer',
      `/listing/${listingId}`, `follower_offer:${id}:${follower.id}`,
      { listing_id: listingId, discount_pct: pct, expires_at: expiresAt }));
    sent++;
  }
  for (let i = 0; i < pendingNotes.length; i += 25) {
    await Promise.all(pendingNotes.slice(i, i + 25));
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
  return safeResults<StakeRow>(results, 10).filter((row) =>
    stakeRowSane(row) && row.viewing_id === viewingId &&
    row.country_code === actor.country);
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
    no_show_reported_by: noShowSafe(row),
    // S06: no stake surface. Legacy stakes are refunded by
    // settleStakes before this view is built; check-in is free.
    stake: null,
    checkin: {
      buyer_checked_in_at: row.buyer_checked_in_at,
      seller_checked_in_at: row.seller_checked_in_at,
    },
    created_at: row.created_at, updated_at: row.updated_at,
    safety: { safety_url: '/safety', tip_codes: SAFETY_TIP_CODES },
  };
}
async function loadViewing(actor: Actor, viewingId: string,
  allowBlocked = false): Promise<ViewingRow | null> {
  const row = await actor.db.prepare(
    'SELECT * FROM viewing_appointments WHERE id = ? AND country_code = ?',
  ).bind(viewingId, actor.country).first<ViewingRow>();
  if (!row || !viewingRowSane(row) || row.id !== viewingId ||
      row.country_code !== actor.country ||
      (actor.user.id !== row.buyer_id && actor.user.id !== row.seller_id)) return null;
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
  // Malformed ledger sums fail closed as zero earned coins.
  return isPlainObj(row) && intRange(row.balance, 0, 1e9)
    ? row.balance : 0;
}
/** Idempotent legacy-stake REFUND only (S06): delta must be positive;
 *  returns false if the refund key already ran. No debit path exists. */
async function coinMove(actor: Actor, userId: string, delta: number,
  reason: string, viewingId: string, key: string): Promise<boolean> {
  const existing = await actor.db.prepare(
    'SELECT id FROM coins_ledger WHERE idempotency_key = ?',
  ).bind(key).first<{ id: string }>();
  if (existing) {
    if (!isPlainObj(existing) || cleanId(existing.id) === null) {
      throw new Error('internal_error');
    }
    return false;
  }
  if (delta <= 0) throw new Error('refund_only');
  const balance = await coinBalance(actor, userId);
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
  if (hold && (!isPlainObj(hold) || cleanId(hold.id) === null)) {
    throw new Error('internal_error');
  }
  if (hold) {
    await coinMove(actor, stake.user_id, stake.amount, 'meetup_stake_refund',
      row.id, `meetup_stake_refund:${row.id}:${stake.user_id}`);
  }
  await actor.db.prepare(
    "UPDATE viewing_stakes SET status = 'refunded', settled_at = ? " +
    'WHERE viewing_id = ? AND role = ?',
  ).bind(Date.now(), row.id, stake.role).run();
}
/** S06 legacy stake settlement: refund EVERY non-refunded legacy
 *  stake (held/checked-in/placing/pending-burn/disputed, and even
 *  already-burned, restoring the owner) exactly once via the
 *  idempotent refund key. Nothing is ever burned or forfeited, and
 *  no new stake can be placed (routes are 410). Runs lazily on
 *  viewing read/action; rows are kept for audit. */
async function settleStakes(actor: Actor, row: ViewingRow): Promise<ViewingRow> {
  if (row.stake_tier === null) return row;
  const stakes = await stakesOf(actor, row.id);
  const open = stakes.filter((stake) => stake.status !== 'refunded');
  if (open.length === 0 && row.stake_status === 'settled') return row;
  for (const stake of open) await refundStake(actor, row, stake);
  await actor.db.prepare(
    "UPDATE viewing_appointments SET stake_status = 'settled', updated_at = ? " +
    'WHERE id = ?',
  ).bind(Date.now(), row.id).run();
  const fresh = await actor.db.prepare(
    'SELECT * FROM viewing_appointments WHERE id = ?',
  ).bind(row.id).first<ViewingRow>();
  return fresh && viewingRowSane(fresh) && fresh.id === row.id &&
    fresh.country_code === actor.country &&
    fresh.buyer_id === row.buyer_id && fresh.seller_id === row.seller_id
    ? fresh : { ...row, stake_status: 'settled' };
}
async function refundAllStakes(actor: Actor, row: ViewingRow): Promise<void> {
  if (row.stake_tier === null) return;
  for (const stake of await stakesOf(actor, row.id)) {
    if (stake.status !== 'refunded') await refundStake(actor, row, stake);
  }
  await actor.db.prepare(
    "UPDATE viewing_appointments SET stake_status = 'settled', updated_at = ? WHERE id = ?",
  ).bind(Date.now(), row.id).run();
}

/** Expire one unanswered viewing proposal whose time has passed and
 *  notify BOTH parties exactly once. The claim UPDATE (still
 *  'proposed' + proposed_at in the past) is the dedupe: a racing
 *  read/sweep/transition that loses the claim sends nothing. Until
 *  this existed, 'expired' was a schema/client status with no
 *  writer: accept/decline/cancel all answered already_passed, so a
 *  proposal the seller ignored stayed 'proposed' forever and the
 *  one-pending unique index blocked the buyer from ever proposing
 *  another viewing for that listing. */
async function expireViewingClaimed(
  actor: Actor, row: ViewingRow, now: number,
): Promise<boolean> {
  if (row.status !== 'proposed' || row.proposed_at > now) return false;
  const history = pushHistory(row, { action: 'expire', by: 'system', at: now });
  const claim = await actor.db.prepare(
    "UPDATE viewing_appointments SET status = 'expired', " +
    'history_json = ?, updated_at = ? WHERE id = ? ' +
    "AND status = 'proposed' AND proposed_at <= ?",
  ).bind(history, now, row.id, now).run();
  if (changesOf(claim) === 0) return false;
  // Legacy stakes (S06) refund on expiry exactly like decline/cancel.
  try { await refundAllStakes(actor, row); } catch { /* read settles */ }
  for (const userId of [row.buyer_id, row.seller_id]) {
    const other = userId === row.buyer_id ? row.seller_id : row.buyer_id;
    await notify(
      { ...actor, user: { id: other } as UserRow, country: row.country_code },
      userId, 'viewing', `/viewings/${row.id}`,
      `viewing:${row.id}:expired:${userId}`,
      { viewing_id: row.id, listing_id: row.listing_id, action: 'expire' });
  }
  return true;
}
async function lazyExpireViewing(
  actor: Actor, row: ViewingRow, now: number,
): Promise<ViewingRow> {
  if (row.status === 'proposed' && row.proposed_at <= now
      && await expireViewingClaimed(actor, row, now)) {
    return { ...row, status: 'expired', updated_at: now };
  }
  return row;
}

/** Viewing-proposal expiry sweep (hourly cron): expire unanswered
 *  proposals past their proposed time and notify both parties once
 *  each. Bounded 200 per DB; the partial one-pending index holds
 *  only 'proposed' rows, so the probe is proportional to open
 *  proposals, not viewing history. A missing table (partial
 *  deploy) reports zeros instead of failing the tick. */
export async function sweepViewingExpiry(
  env: Env, db: D1Database, now: number,
): Promise<{ expired: number; notified: number }> {
  let rows: ViewingRow[] = [];
  try {
    const { results } = await db.prepare(
      'SELECT * FROM viewing_appointments ' +
      "WHERE status = 'proposed' AND proposed_at <= ? " +
      'ORDER BY proposed_at ASC LIMIT 200',
    ).bind(now).all<ViewingRow>();
    rows = safeResults<ViewingRow>(results, 200);
  } catch {
    return { expired: 0, notified: 0 };
  }
  let expired = 0;
  for (const row of rows) {
    if (!viewingRowSane(row)) continue;
    const actor: Actor = {
      user: { id: row.seller_id } as UserRow, db,
      country: row.country_code, env,
    };
    try {
      if (await expireViewingClaimed(actor, row, now)) expired += 1;
    } catch { /* one bad row never blocks the rest */ }
  }
  return { expired, notified: expired * 2 };
}

async function proposeViewing(actor: Actor, body: Body): Promise<Response> {
  const listingId = str(body.listing_id);
  const placeName = cleanText(body.place_name);
  const noteRaw = cleanText(body.note);
  const cid = clientId(body, 'client_viewing_id');
  if (cleanId(listingId, 80) === null) return invalid('listing_id_invalid');
  if (placeName.length < 3 || placeName.length > 120) return invalid('place_name_invalid');
  if (noteRaw.length > 500) return invalid('note_too_long');
  if (cid === 'invalid') return invalid('client_viewing_id_invalid');
  if (await isDemoListing(actor.db, actor.country, listingId)) {
    return err(403, DEMO_LISTING_CODE);
  }
  const proposedRaw = body.proposed_at;
  const proposedAt = typeof proposedRaw === 'number' &&
      Number.isInteger(proposedRaw)
    ? proposedRaw
    : typeof proposedRaw === 'string' && proposedRaw.trim().length <= 40 &&
      /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/
        .test(proposedRaw.trim())
      ? Date.parse(proposedRaw.trim()) : NaN;
  if (!Number.isFinite(proposedAt) || !Number.isInteger(proposedAt)) {
    return invalid('proposed_at_invalid');
  }
  if (cid !== null) {
    const replay = await actor.db.prepare(
      'SELECT * FROM viewing_appointments WHERE proposer_id = ? AND client_viewing_id = ?',
    ).bind(actor.user.id, cid).first<ViewingRow>();
    if (replay) {
      if (!viewingRowSane(replay) || replay.proposer_id !== actor.user.id ||
          replay.country_code !== actor.country ||
          replay.listing_id !== listingId || replay.proposed_at !== proposedAt
          || replay.place_name !== maskSafe(placeName)) {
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
  if (maskSafe(placeName) !== placeName) return invalid('place_name_contact_info');
  let conversationId: string | null = null;
  const convoRaw = str(body.conversation_id);
  if (convoRaw && cleanId(convoRaw) === null) {
    return invalid('conversation_id_invalid');
  }
  if (convoRaw) {
    const convo = await actor.db.prepare(
      'SELECT id FROM conversations WHERE id = ? AND country_code = ?',
    ).bind(convoRaw, actor.country).first<{ id: string }>();
    if (!isPlainObj(convo) || convo.id !== convoRaw) {
      return invalid('conversation_id_invalid');
    }
    const { results: parts } = await actor.db.prepare(
      'SELECT user_id FROM conversation_participants WHERE conversation_id = ? ' +
      'AND left_at IS NULL',
    ).bind(convoRaw).all<{ user_id: string }>();
    const ids = new Set(safeResults<{ user_id: string }>(parts, 100)
      .map((p) => p?.user_id)
      .filter((id): id is string => cleanId(id) !== null));
    if (!ids.has(actor.user.id) || !ids.has(listing.seller_id)) {
      return invalid('conversation_id_invalid');
    }
    conversationId = convoRaw;
  }
  const recent = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM viewing_appointments WHERE proposer_id = ? ' +
    'AND country_code = ? AND created_at >= ?',
  ).bind(actor.user.id, actor.country, now - DAY).first<{ n: number }>();
  if (countOf(recent) >= 10) return err(429, 'viewing_daily_cap');
  // An unanswered proposal past its time must not block a fresh
  // proposal forever via the one-pending unique index: expire it
  // (with the one-time expiry notification) before inserting, even
  // if the hourly sweep has not run yet.
  const staleRaw = await actor.db.prepare(
    'SELECT * FROM viewing_appointments WHERE listing_id = ? ' +
    "AND buyer_id = ? AND status = 'proposed'",
  ).bind(listingId, actor.user.id).first<ViewingRow>();
  if (staleRaw && viewingRowSane(staleRaw)
      && staleRaw.country_code === actor.country) {
    await lazyExpireViewing(actor, staleRaw, now);
  }
  const id = crypto.randomUUID();
  try {
    await actor.db.prepare(
      'INSERT INTO viewing_appointments (id, country_code, listing_id, listing_title, ' +
      'conversation_id, buyer_id, seller_id, proposer_id, proposed_at, place_name, ' +
      'note, status, history_json, client_viewing_id, created_at, updated_at) ' +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?, ?)",
    ).bind(id, actor.country, listingId, listing.title.slice(0, 120),
      conversationId, actor.user.id, listing.seller_id, actor.user.id,
      proposedAt, placeName, noteRaw ? maskSafe(noteRaw) : null,
      JSON.stringify([{ action: 'propose', by: actor.user.id, at: now }]),
      cid, now, now).run();
  } catch {
    return err(409, 'viewing_pending_exists');
  }
  const row = mustRow(await actor.db.prepare(
    'SELECT * FROM viewing_appointments WHERE id = ?',
  ).bind(id).first<ViewingRow>(), true);
  if (!viewingRowSane(row) || row.id !== id ||
      row.country_code !== actor.country) throw new Error('internal_error');
  await notify(actor, listing.seller_id, 'viewing', `/viewings/${id}`,
    `viewing:${id}:proposed`, { viewing_id: id, listing_id: listingId });
  return jsonNoStore(await viewingView(actor, row as ViewingRow));
}

async function myViewings(actor: Actor, url: URL): Promise<Response> {
  const status = url.searchParams.get('status');
  const statuses = ['proposed', 'accepted', 'declined', 'cancelled',
    'expired', 'completed', 'no_show_reported'];
  if (repeatedDiffers(url, 'status') ||
      (status !== null && !statuses.includes(status))) return invalid('status_invalid');
  const limit = limitOf(url, 50, 100);
  if (limit === null) return err(400, 'limit_invalid');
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
  for (const raw of safeResults<ViewingRow>(results, 100)) {
    if (!viewingRowSane(raw) || raw.country_code !== actor.country ||
        (raw.buyer_id !== actor.user.id &&
          raw.seller_id !== actor.user.id)) continue;
    const other = raw.seller_id === actor.user.id ? raw.buyer_id : raw.seller_id;
    if (blocked.has(other)) continue;
    // Lazy expiry beside the hourly sweep: a past unanswered
    // proposal reads as 'expired' (انتهى دون رد), never as a
    // still-answerable 'proposed' the transitions would reject.
    const fresh = await lazyExpireViewing(actor, raw, Date.now());
    if (status && fresh.status !== status) continue;
    items.push(await viewingView(actor, await settleStakes(actor, fresh)));
  }
  return jsonNoStore({ items, country_code: actor.country });
}

async function transitionViewing(actor: Actor, viewingId: string,
  action: string): Promise<Response> {
  const row = await loadViewing(actor, viewingId, action === 'cancel');
  if (!row) return notFound('viewing');
  const now = Date.now();
  // A past unanswered proposal expires here instead of answering
  // already_passed forever while staying 'proposed'.
  if (row.status === 'proposed' && now >= row.proposed_at) {
    await expireViewingClaimed(actor, row, now);
    return err(409, 'viewing_already_passed');
  }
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
  if (changesOf(claim) === 0) return err(409, 'viewing_state_changed');
  let fresh = mustRow(await actor.db.prepare(
    'SELECT * FROM viewing_appointments WHERE id = ?',
  ).bind(viewingId).first<ViewingRow>(), true);
  if (!viewingRowSane(fresh) || fresh.id !== viewingId ||
      fresh.country_code !== actor.country) throw new Error('internal_error');
  if (action === 'cancel' || action === 'decline') {
    await refundAllStakes(actor, fresh);
    fresh = mustRow(await actor.db.prepare(
      'SELECT * FROM viewing_appointments WHERE id = ?',
    ).bind(viewingId).first<ViewingRow>(), true);
    if (!viewingRowSane(fresh) || fresh.id !== viewingId ||
        fresh.country_code !== actor.country) throw new Error('internal_error');
  }
  const other = fresh.buyer_id === actor.user.id ? fresh.seller_id : fresh.buyer_id;
  await notify(actor, other, 'viewing', `/viewings/${viewingId}`,
    `viewing:${viewingId}:${action}:${now}`,
    { viewing_id: viewingId, listing_id: fresh.listing_id, action });
  return jsonNoStore(await viewingView(actor, await settleStakes(actor, fresh)));
}

async function reportNoShow(actor: Actor, viewingId: string, body: Body): Promise<Response> {
  const note = cleanText(body.note);
  if (note.length > 500) return invalid('note_too_long');
  const row = await loadViewing(actor, viewingId, true);
  if (!row) return notFound('viewing');
  const reported = noShowSafe(row);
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
  if (changesOf(claim) === 0) return err(409, 'no_show_already_reported');
  const reportId = crypto.randomUUID();
  // U-017: snapshot the viewing context as it stood at report time.
  const listingTitle = row.listing_title;
  const contextJson = reportContextJson({
    kind: 'viewing_no_show', target_id: other, author_id: other,
    viewing_id: viewingId, listing_id: row.listing_id,
    listing_title: listingTitle, title: listingTitle,
    status: row.status, target_created_at: row.proposed_at,
    text: note ? maskSafe(note) : '',
  }, now);
  try {
    await actor.db.prepare(
      'INSERT OR IGNORE INTO reports (id, country_code, reporter_id, target_type, ' +
      'target_id, reason, details, status, created_at, context_snapshot_json) ' +
      "VALUES (?, ?, ?, 'user', ?, 'other', ?, 'open', ?, ?)",
    ).bind(reportId, actor.country, actor.user.id, other,
      `viewing_no_show:${viewingId}${note ? `:${maskSafe(note)}` : ''}`,
      now, contextJson).run();
  } catch (err) {
    if (!/no such column|has no column/i.test(String(err))) throw err;
    await actor.db.prepare(
      'INSERT OR IGNORE INTO reports (id, country_code, reporter_id, target_type, ' +
      'target_id, reason, details, status, created_at) ' +
      "VALUES (?, ?, ?, 'user', ?, 'other', ?, 'open', ?)",
    ).bind(reportId, actor.country, actor.user.id, other,
      `viewing_no_show:${viewingId}${note ? `:${maskSafe(note)}` : ''}`, now).run();
  }
  const fresh = mustRow(await actor.db.prepare(
      'SELECT * FROM viewing_appointments WHERE id = ?',
    ).bind(viewingId).first<ViewingRow>(), true);
    if (!viewingRowSane(fresh) || fresh.id !== viewingId ||
        fresh.country_code !== actor.country) throw new Error('internal_error');
  const view = await viewingView(actor, await settleStakes(actor, fresh));
  view.report = { id: reportId, status: 'received' };
  return jsonNoStore(view);
}

async function checkInViewing(actor: Actor, viewingId: string, body: Body): Promise<Response> {
  // S06: check-in is a free attendance stamp for each party — no
  // stake, code or balance is involved. A legacy code field is
  // refused explicitly instead of being silently honoured.
  if (body.code !== undefined && body.code !== null && body.code !== '') {
    return invalid('checkin_code_not_supported');
  }
  const row = await loadViewing(actor, viewingId);
  if (!row) return notFound('viewing');
  if (!['accepted', 'completed'].includes(row.status)) {
    return err(409, 'checkin_viewing_not_accepted');
  }
  const now = Date.now();
  if (now < row.proposed_at - 30 * 60_000) return err(409, 'checkin_not_open_yet');
  if (now > row.proposed_at + 60 * 60_000) return err(409, 'checkin_window_closed');
  const role = row.seller_id === actor.user.id ? 'seller' : 'buyer';
  const myCol = role === 'buyer' ? 'buyer_checked_in_at' : 'seller_checked_in_at';
  await actor.db.prepare(
    `UPDATE viewing_appointments SET ${myCol} = COALESCE(${myCol}, ?), ` +
    'updated_at = ? WHERE id = ?',
  ).bind(now, now, viewingId).run();
  const fresh = mustRow(await actor.db.prepare(
      'SELECT * FROM viewing_appointments WHERE id = ?',
    ).bind(viewingId).first<ViewingRow>(), true);
    if (!viewingRowSane(fresh) || fresh.id !== viewingId ||
        fresh.country_code !== actor.country) throw new Error('internal_error');
  return jsonNoStore(await viewingView(actor, await settleStakes(actor, fresh)));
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
  const consent = consentSafe(row);
  const now = Date.now();
  return {
    id: row.id, country_code: row.country_code, listing_id: row.listing_id,
    listing_title: row.listing_title, category: row.category_id,
    city: row.city_id, seller_id: row.seller_id, buyer_id: row.buyer_id,
    initiator_id: row.initiator_id,
    role: row.seller_id === viewerId ? 'seller' : 'buyer',
    asking_price: major(row.asking_price_minor, row.currency_code),
    asking_price_minor: row.asking_price_minor,
    final_price: major(row.final_price_minor, row.currency_code),
    final_price_minor: row.final_price_minor,
    currency_code: row.currency_code, status: row.status,
    consent_public: consent,
    public_display: row.status === 'confirmed'
      && consent[row.seller_id] === true && consent[row.buyer_id] === true,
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
  if (!row || !dealRowSane(row) || row.id !== dealId ||
      row.country_code !== actor.country ||
      (actor.user.id !== row.seller_id && actor.user.id !== row.buyer_id)) {
    return null;
  }
  return lazyExpireDeal(actor, row);
}
async function markListingSold(actor: Actor, listingId: string, now: number): Promise<void> {
  const sold = await actor.db.prepare(
    "UPDATE listings SET status = 'sold', sold_at = ?, updated_at = ? " +
    "WHERE id = ? AND country_code = ? AND status IN ('active', 'paused')",
  ).bind(now, now, listingId, actor.country).run();
  if (changesOf(sold) > 0) {
    // Sold via deal confirmation/receipt leaves public view; ping
    // IndexNow so the canonical URL is recrawled as sold.
    try {
      const row = await actor.db.prepare(
        'SELECT slug FROM listings WHERE id = ? AND country_code = ?',
      ).bind(listingId, actor.country).first<{ slug: string | null }>();
      const { submitListingIndexNow } = await import('./phase7-seo.ts');
      await submitListingIndexNow(actor.env, actor.db, actor.country,
        { slug: row?.slug, id: listingId });
    } catch { /* never fails the deal itself */ }
  }
}

async function createDealConfirmation(actor: Actor, listingId: string,
  body: Body): Promise<Response> {
  const counterpartyId = str(body.counterparty_id);
  const finalMinor = moneyMinor(body, 'final_price', 'final_price_minor',
    { maxMajor: 1e12, minMajorExclusive: 1 }, actor.country);
  const cid = clientId(body, 'client_deal_id');
  if (cleanId(counterpartyId, 120) === null) return invalid('counterparty_invalid');
  if (finalMinor === null) return invalid('final_price_invalid');
  if (cid === 'invalid') return invalid('client_deal_id_invalid');
  if (await isDemoListing(actor.db, actor.country, listingId)) {
    return err(403, DEMO_LISTING_CODE);
  }
  if (cid !== null) {
    const replay = await actor.db.prepare(
      'SELECT * FROM deal_confirmations WHERE initiator_id = ? AND client_deal_id = ?',
    ).bind(actor.user.id, cid).first<DealRow>();
    if (replay) {
      if (!dealRowSane(replay) || replay.initiator_id !== actor.user.id ||
          replay.country_code !== actor.country ||
          replay.listing_id !== listingId || replay.final_price_minor !== finalMinor) {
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
  if (confirmed) return err(409, 'deal_already_confirmed'); // present row fails closed
  const now = Date.now();
  // A pending deal past its 14-day expiry must not block a fresh
  // confirmation forever via the one-pending unique index: expire
  // it before inserting, exactly as list/load lazy expiry would.
  await actor.db.prepare(
    "UPDATE deal_confirmations SET status = 'expired', updated_at = ? " +
    'WHERE listing_id = ? AND seller_id = ? AND buyer_id = ? ' +
    "AND country_code = ? AND status = 'pending' " +
    'AND expires_at IS NOT NULL AND expires_at <= ?',
  ).bind(now, listingId, parties.sellerId, parties.buyerId,
    actor.country, now).run();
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
  const row = mustRow(await actor.db.prepare(
    'SELECT * FROM deal_confirmations WHERE id = ?')
    .bind(id).first<DealRow>(), true);
  if (!dealRowSane(row) || row.id !== id ||
      row.country_code !== actor.country) throw new Error('internal_error');
  await notify(actor, counterpartyId, 'deal_confirmation', '/adjacent',
    `deal:${id}:propose`, { deal_id: id, listing_id: listingId });
  return jsonNoStore(dealView(row as DealRow, actor.user.id));
}

async function myDeals(actor: Actor, url: URL): Promise<Response> {
  const limit = limitOf(url, 50, 100);
  if (limit === null) return err(400, 'limit_invalid');
  const { results } = await actor.db.prepare(
    'SELECT * FROM deal_confirmations WHERE country_code = ? ' +
    'AND (seller_id = ? OR buyer_id = ?) ORDER BY created_at DESC, id DESC LIMIT ?',
  ).bind(actor.country, actor.user.id, actor.user.id, limit).all<DealRow>();
  const blocked = await blockedIds(actor);
  const items: Body[] = [];
  for (const raw of safeResults<DealRow>(results, 100)) {
    if (!dealRowSane(raw) || raw.country_code !== actor.country ||
        (raw.seller_id !== actor.user.id &&
          raw.buyer_id !== actor.user.id)) continue;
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
  const consent = consentSafe(row);
  let status = 'cancelled';
  if (action === 'confirm') {
    const finalMinor = moneyMinor(body, 'final_price', 'final_price_minor',
      { maxMajor: 1e12, minMajorExclusive: 1 }, actor.country);
    if (finalMinor === null || Math.abs(finalMinor - row.final_price_minor) > 1) {
      return invalid('final_price_mismatch');
    }
    consent[actor.user.id] = body.consent_public === true;
    status = 'confirmed';
  } else if (action === 'reject') status = 'rejected';
  const history = pushHistory(row, { action, by: actor.user.id, at: now });
  // Confirm claim also fences a second confirmed deal on the same
  // listing (legacy parallel pendings / receipt race): the create
  // path checks, but only this atomic guard stops two confirms.
  const claim = await actor.db.prepare(
    'UPDATE deal_confirmations SET status = ?, consent_json = ?, history_json = ?, ' +
    'confirmed_at = ?, updated_at = ? WHERE id = ? AND status = \'pending\' ' +
    (action === 'confirm'
      ? 'AND NOT EXISTS (SELECT 1 FROM deal_confirmations other ' +
        'WHERE other.listing_id = deal_confirmations.listing_id ' +
        "AND other.country_code = deal_confirmations.country_code " +
        "AND other.status = 'confirmed' AND other.id <> deal_confirmations.id)"
      : ''),
  ).bind(status, JSON.stringify(consent), history,
    action === 'confirm' ? now : row.confirmed_at, now, dealId).run();
  if (changesOf(claim) === 0) return err(409, 'deal_state_changed');
  if (action === 'confirm') await markListingSold(actor, row.listing_id, now);
  const fresh = mustRow(await actor.db.prepare(
    'SELECT * FROM deal_confirmations WHERE id = ?')
    .bind(dealId).first<DealRow>(), true);
  if (!dealRowSane(fresh) || fresh.id !== dealId ||
      fresh.country_code !== actor.country) throw new Error('internal_error');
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
  // P12 anti-abuse: re-minting an ACTIVE pin kills the code the other
  // party may already hold and spams them a notification, so active
  // re-mints are cooled down 60s from mint (created = expires - 72h).
  // A locked/expired pin re-mints instantly: that is the recovery path.
  if (deliveryState(found, now) === 'active' &&
      found.delivery_pin_expires_at !== null) {
    const mintedAt = found.delivery_pin_expires_at - 72 * HOUR;
    if (now - mintedAt < 60 * 1000) {
      return err(429, 'delivery_pin_cooldown', {
        retry_after_seconds: Math.ceil((mintedAt + 60 * 1000 - now) / 1000),
      });
    }
  }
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
  if (changesOf(claim) === 0) return err(409, 'already_delivered');
  const other = found.buyer_id === actor.user.id ? found.seller_id : found.buyer_id;
  await notify(actor, other, 'delivery_pin', '/adjacent',
    `deal:${dealId}:pin:${now}`, { deal_id: dealId, listing_id: found.listing_id });
  return jsonNoStore({ deal_id: dealId, pin, pin_expires_at: expiresAt,
    instruction: 'share_at_handover_only' });
}

async function confirmDelivery(actor: Actor, dealId: string, body: Body): Promise<Response> {
  const pin = str(body.pin);
  if (pin.length < 4 || pin.length > 12 || CTRL_RE.test(pin)) return invalid('pin_invalid');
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
  // P12: reserve the attempt atomically BEFORE comparing. Checking the
  // counter then incrementing after a miss let N parallel guesses all
  // pass the <5 gate; now at most 5 comparisons ever happen per pin
  // (the successful one included), however they are parallelised.
  const reserved = await actor.db.prepare(
    'UPDATE deal_confirmations SET delivery_attempts = delivery_attempts + 1 ' +
    'WHERE id = ? AND delivery_pin_hash = ? AND delivery_attempts < 5 ' +
    'AND delivered_at IS NULL',
  ).bind(dealId, found.delivery_pin_hash).run();
  if (changesOf(reserved) === 0) return err(429, 'delivery_pin_locked');
  const actual = await sha256Hex(`${found.delivery_pin_salt ?? ''}:${pin}`);
  if (!found.delivery_pin_hash || !timingSafeEqual(found.delivery_pin_hash, actual)) {
    return invalid('delivery_pin_invalid');
  }
  const claim = await actor.db.prepare(
    'UPDATE deal_confirmations SET delivered_at = ?, delivered_by = ?, ' +
    'delivery_pin_hash = NULL, updated_at = ? WHERE id = ? ' +
    "AND status = 'confirmed' AND delivery_pin_hash = ? AND delivered_at IS NULL",
  ).bind(now, actor.user.id, now, dealId, found.delivery_pin_hash).run();
  if (changesOf(claim) === 0) return err(409, 'deal_state_changed');
  const fresh = mustRow(await actor.db.prepare(
    'SELECT * FROM deal_confirmations WHERE id = ?')
    .bind(dealId).first<DealRow>(), true);
  if (!dealRowSane(fresh) || fresh.id !== dealId ||
      fresh.country_code !== actor.country) throw new Error('internal_error');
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
    edited: row.updated_at > row.created_at &&
      row.updated_at !== row.revealed_at,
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
  const { results: rowsRaw } = await actor.db.prepare(
    'SELECT * FROM deal_ratings WHERE deal_id = ? AND country_code = ? LIMIT 4',
  ).bind(deal.id, actor.country).all<DealRatingRow>();
  const rows = safeResults<DealRatingRow>(rowsRaw, 4).filter((r) =>
    ratingRowSane(r) && r.deal_id === deal.id &&
    r.country_code === actor.country &&
    ((r.author_id === deal.seller_id && r.subject_id === deal.buyer_id &&
        r.role === 'seller') ||
      (r.author_id === deal.buyer_id && r.subject_id === deal.seller_id &&
        r.role === 'buyer')));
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
    if (changesOf(claim) === 0) continue;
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
  const comment = cleanText(body.comment).replace(/\s+/g, ' ');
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
      maskSafe(comment),
      body.would_deal_again === undefined || body.would_deal_again === null
        ? null : body.would_deal_again ? 1 : 0,
      closes, now, now).run();
  } catch { return err(409, 'blind_rating_already_submitted'); }
  const revealed = await revealBlindRatings(actor, found);
  if (!revealed) {
    await notify(actor, subject, 'blind_rating_submitted', '/adjacent',
      `deal:${dealId}:blind:${actor.user.id}`, { deal_id: dealId });
  }
  const row = mustRow(await actor.db.prepare(
    'SELECT * FROM deal_ratings WHERE id = ?')
    .bind(id).first<DealRatingRow>(), true);
  if (!ratingRowSane(row) || row.id !== id ||
      row.country_code !== actor.country) throw new Error('internal_error');
  return jsonNoStore({ ...blindRatingView(row, actor.user.id), revealed_now: revealed });
}

// P12 U-021: the author may edit/delete their OWN rating. Editing a
// hidden rating cannot break blindness (nobody has seen it); editing a
// revealed one syncs the seller_ratings copy in the same request so
// the public list and the deal_ratings aggregate never disagree.
// Deleting removes the deal_ratings row (aggregate drops it) and
// soft-deletes the public copy. Anyone else gets the same 404 as a
// missing rating. No auto-ban, no payment surface is touched.
async function ownBlindRating(actor: Actor, ratingId: string):
  Promise<DealRatingRow | null> {
  const row = await actor.db.prepare(
    'SELECT * FROM deal_ratings WHERE id = ? AND country_code = ? ' +
    'AND author_id = ?',
  ).bind(ratingId, actor.country, actor.user.id).first<DealRatingRow>();
  return row && ratingRowSane(row) && row.id === ratingId &&
    row.country_code === actor.country &&
    row.author_id === actor.user.id ? row : null;
}

async function editBlindRating(actor: Actor, ratingId: string, body: Body):
  Promise<Response> {
  const stars = body.stars;
  const comment = cleanText(body.comment).replace(/\s+/g, ' ');
  if (typeof stars !== 'number' || !Number.isInteger(stars) || stars < 1 || stars > 5) {
    return invalid('stars_invalid');
  }
  if (comment.length > 500) return invalid('comment_too_long');
  if (body.would_deal_again !== undefined && body.would_deal_again !== null
    && typeof body.would_deal_again !== 'boolean') return invalid('would_deal_again_invalid');
  const row = await ownBlindRating(actor, ratingId);
  if (!row) return notFound('deal_rating');
  const now = Date.now();
  const masked = maskSafe(comment);
  const claim = await actor.db.prepare(
    'UPDATE deal_ratings SET stars = ?, comment = ?, would_deal_again = ?, ' +
    'updated_at = ? WHERE id = ? AND author_id = ? AND country_code = ?',
  ).bind(stars, masked,
    body.would_deal_again === undefined || body.would_deal_again === null
      ? row.would_deal_again : body.would_deal_again ? 1 : 0,
    now, ratingId, actor.user.id, actor.country).run();
  if (changesOf(claim) === 0) return notFound('deal_rating');
  if (row.status === 'revealed') {
    // Sync the public copy's content only: a moderator-hidden or
    // author-deleted copy keeps its status (edit never resurrects).
    await actor.db.prepare(
      'UPDATE seller_ratings SET stars = ?, body = ?, updated_at = ? ' +
      'WHERE id = ? AND country_code = ?',
    ).bind(stars, masked, now, ratingId, actor.country).run();
  }
  const fresh = mustRow(await actor.db.prepare(
    'SELECT * FROM deal_ratings WHERE id = ?').bind(ratingId)
    .first<DealRatingRow>(), true);
  if (!ratingRowSane(fresh) || fresh.id !== ratingId) throw new Error('internal_error');
  return jsonNoStore(blindRatingView(fresh, actor.user.id));
}

async function deleteBlindRating(actor: Actor, ratingId: string):
  Promise<Response> {
  const row = await ownBlindRating(actor, ratingId);
  if (!row) return notFound('deal_rating');
  const now = Date.now();
  const claim = await actor.db.prepare(
    'DELETE FROM deal_ratings WHERE id = ? AND author_id = ? ' +
    'AND country_code = ?',
  ).bind(ratingId, actor.user.id, actor.country).run();
  if (changesOf(claim) === 0) return notFound('deal_rating');
  await actor.db.prepare(
    "UPDATE seller_ratings SET status = 'deleted', updated_at = ? " +
    'WHERE id = ? AND country_code = ?',
  ).bind(now, ratingId, actor.country).run();
  return jsonNoStore({ success: true, id: ratingId, status: 'deleted' });
}

async function myBlindRatings(actor: Actor, url: URL): Promise<Response> {
  const limit = limitOf(url, 50, 100);
  if (limit === null) return err(400, 'limit_invalid');
  const { results: deals } = await actor.db.prepare(
    "SELECT * FROM deal_confirmations WHERE country_code = ? AND status = 'confirmed' " +
    'AND (seller_id = ? OR buyer_id = ?) ORDER BY created_at DESC, id DESC LIMIT 100',
  ).bind(actor.country, actor.user.id, actor.user.id).all<DealRow>();
  const blocked = await blockedIds(actor);
  const now = Date.now();
  const awaiting: Body[] = [];
  for (const deal of safeResults<DealRow>(deals, 100)) {
    if (!dealRowSane(deal) || deal.country_code !== actor.country ||
        (deal.seller_id !== actor.user.id &&
          deal.buyer_id !== actor.user.id)) continue;
    const other = deal.seller_id === actor.user.id ? deal.buyer_id : deal.seller_id;
    if (blocked.has(other)) continue;
    await revealBlindRatings(actor, deal);
    if (deal.delivered_at !== null && now < deal.delivered_at + 14 * DAY) {
      const mine = await actor.db.prepare(
        'SELECT id FROM deal_ratings WHERE deal_id = ? AND author_id = ?',
      ).bind(deal.id, actor.user.id).first<{ id: string }>();
      if (!mine) { // present row (even malformed) fails closed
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
  const items = safeResults<DealRatingRow>(rows, 100)
    .filter((r) => ratingRowSane(r) && r.country_code === actor.country &&
      (r.author_id === actor.user.id || r.subject_id === actor.user.id))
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
  const confirmations = confirmationsSafe(row);
  const consent = consentSafe(row);
  return {
    id: row.id, country_code: row.country_code, listing_id: row.listing_id,
    listing_title: row.listing_title, category: row.category_id, city: row.city_id,
    seller_id: row.seller_id, buyer_id: row.buyer_id,
    initiator_id: row.initiator_id,
    role: row.seller_id === viewerId ? 'seller' : 'buyer',
    asking_price: major(row.asking_price_minor, row.currency_code),
    asking_price_minor: row.asking_price_minor,
    final_price: major(row.final_price_minor, row.currency_code),
    final_price_minor: row.final_price_minor,
    condition: row.condition, currency_code: row.currency_code,
    status: row.status, confirmed_by: Object.keys(confirmations).sort(),
    my_confirmed: Object.hasOwn(confirmations, viewerId),
    consent_public: consent,
    public_display: row.status === 'confirmed'
      && consent[row.seller_id] === true && consent[row.buyer_id] === true,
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
  if (!row || !receiptRowSane(row) || row.id !== receiptId ||
      row.country_code !== actor.country ||
      (actor.user.id !== row.seller_id && actor.user.id !== row.buyer_id)) return null;
  return lazyExpireReceipt(actor, row);
}

async function createReceipt(actor: Actor, listingId: string, body: Body): Promise<Response> {
  const counterpartyId = str(body.counterparty_id);
  const finalMinor = moneyMinor(body, 'final_price', 'final_price_minor',
    { maxMajor: 1e12 }, actor.country);
  const condition = str(body.condition).toLowerCase();
  const cid = clientId(body, 'client_receipt_id');
  if (cleanId(counterpartyId, 120) === null) return invalid('counterparty_invalid');
  if (finalMinor === null) return invalid('receipt_price_invalid');
  if (!RECEIPT_CONDITIONS.includes(condition)) return invalid('receipt_condition_invalid');
  if (cid === 'invalid') return invalid('client_receipt_id_invalid');
  if (await isDemoListing(actor.db, actor.country, listingId)) {
    return err(403, DEMO_LISTING_CODE);
  }
  if (cid !== null) {
    const replay = await actor.db.prepare(
      'SELECT * FROM deal_receipts WHERE initiator_id = ? AND client_receipt_id = ?',
    ).bind(actor.user.id, cid).first<ReceiptRow>();
    if (replay) {
      if (!receiptRowSane(replay) ||
          replay.initiator_id !== actor.user.id ||
          replay.country_code !== actor.country ||
          replay.listing_id !== listingId || replay.final_price_minor !== finalMinor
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
  // Count only rows the mine list can show, in this country: a
  // pending receipt whose counterparty is now blocked (either
  // direction) is hidden there, so its id never surfaces to
  // cancel it; receipts left behind in a previous account country
  // are likewise invisible here and must not fill this cap.
  const open = await actor.db.prepare(
    "SELECT COUNT(*) AS n FROM deal_receipts r WHERE r.status = 'pending' " +
    'AND r.country_code = ? AND r.expires_at > ? ' +
    'AND (r.seller_id = ? OR r.buyer_id = ?) ' +
    'AND NOT EXISTS (SELECT 1 FROM blocks b ' +
    'WHERE b.country_code = r.country_code AND ' +
    '((b.blocker_id = r.buyer_id AND b.blocked_id = r.seller_id) OR ' +
    '(b.blocker_id = r.seller_id AND b.blocked_id = r.buyer_id)))',
  ).bind(actor.country, now, actor.user.id, actor.user.id)
    .first<{ n: number }>();
  if (countOf(open) >= 5) return invalid('receipt_too_many_open');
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
  const row = mustRow(await actor.db.prepare(
    'SELECT * FROM deal_receipts WHERE id = ?')
    .bind(id).first<ReceiptRow>(), true);
  if (!receiptRowSane(row) || row.id !== id ||
      row.country_code !== actor.country) throw new Error('internal_error');
  const other = actor.user.id === parties.sellerId ? parties.buyerId : parties.sellerId;
  await notify(actor, other, 'deal_receipt', '/adjacent',
    `receipt:${id}:issue`, { receipt_id: id, listing_id: listingId });
  return jsonNoStore({ ...receiptView(row, actor.user.id), code,
    qr_payload: `shaary://deal-receipt/${id}?code=${code}` });
}

async function myReceipts(actor: Actor, url: URL): Promise<Response> {
  const limit = limitOf(url, 50, 100);
  if (limit === null) return err(400, 'limit_invalid');
  const { results } = await actor.db.prepare(
    'SELECT * FROM deal_receipts WHERE country_code = ? ' +
    'AND (seller_id = ? OR buyer_id = ?) ORDER BY created_at DESC, id DESC LIMIT ?',
  ).bind(actor.country, actor.user.id, actor.user.id, limit).all<ReceiptRow>();
  const blocked = await blockedIds(actor);
  const items: Body[] = [];
  for (const raw of safeResults<ReceiptRow>(results, 100)) {
    if (!receiptRowSane(raw) || raw.country_code !== actor.country ||
        (raw.seller_id !== actor.user.id &&
          raw.buyer_id !== actor.user.id)) continue;
    const other = raw.seller_id === actor.user.id ? raw.buyer_id : raw.seller_id;
    if (blocked.has(other)) continue;
    items.push(receiptView(await lazyExpireReceipt(actor, raw), actor.user.id));
  }
  return jsonNoStore({ items, country_code: actor.country });
}

async function confirmReceipt(actor: Actor, receiptId: string, body: Body): Promise<Response> {
  const finalMinor = moneyMinor(body, 'final_price', 'final_price_minor',
    { maxMajor: 1e12 }, actor.country);
  const condition = str(body.condition).toLowerCase();
  const code = str(body.code);
  if (code.length > 32 || CTRL_RE.test(code)) return invalid('code_invalid');
  const row = await loadReceipt(actor, receiptId);
  if (!row) return notFound('deal_receipt');
  const confirmations = confirmationsSafe(row);
  if (Object.hasOwn(confirmations, actor.user.id) &&
      ['pending', 'confirmed'].includes(row.status)) {
    return jsonNoStore(receiptView(row, actor.user.id)); // idempotent replay
  }
  if (row.status !== 'pending') return err(409, 'receipt_invalid_transition');
  if (finalMinor === null || Math.abs(finalMinor - row.final_price_minor) > 1
    || condition !== row.condition) return invalid('receipt_terms_mismatch');
  const now = Date.now();
  const isInitiator = row.initiator_id === actor.user.id;
  let claimVersion = row.version;
  if (!isInitiator) {
    if (row.code_locked === 1) return err(423, 'receipt_code_locked');
    // Reserve the attempt atomically BEFORE comparing (same rule
    // as the delivery PIN): comparing first and counting after a
    // miss let N parallel guesses all pass the <5 gate, and the
    // version guard then counted only one of them — unlimited
    // parallel brute force against the receipt code.
    const reserved = await actor.db.prepare(
      'UPDATE deal_receipts SET code_attempts = code_attempts + 1, ' +
      'code_locked = CASE WHEN code_attempts + 1 >= 5 THEN 1 ELSE 0 END, ' +
      'version = version + 1, updated_at = ? WHERE id = ? ' +
      "AND status = 'pending' AND version = ? AND code_attempts < 5 " +
      'AND code_locked = 0',
    ).bind(now, receiptId, row.version).run();
    if (changesOf(reserved) === 0) return err(423, 'receipt_code_locked');
    claimVersion = row.version + 1;
    const actual = await sha256Hex(`deal-receipt:${receiptId}:${code.toUpperCase()}`);
    if (!code || !timingSafeEqual(row.code_hash, actual)) {
      return invalid('receipt_code_invalid');
    }
  }
  confirmations[actor.user.id] = {
    at: now, final_price_minor: row.final_price_minor,
    condition: row.condition, via: isInitiator ? 'issuer' : 'qr_code',
  };
  const consent = consentSafe(row);
  consent[actor.user.id] = body.consent_public === true;
  const both = Object.hasOwn(confirmations, row.seller_id) &&
    Object.hasOwn(confirmations, row.buyer_id);
  const history = pushHistory(row, { action: 'confirm', by: actor.user.id, at: now });
  const claim = await actor.db.prepare(
    'UPDATE deal_receipts SET confirmations_json = ?, consent_json = ?, ' +
    'history_json = ?, status = ?, confirmed_at = ?, version = version + 1, ' +
    "updated_at = ? WHERE id = ? AND status = 'pending' AND version = ?",
  ).bind(JSON.stringify(confirmations), JSON.stringify(consent), history,
    both ? 'confirmed' : 'pending', both ? now : row.confirmed_at,
    now, receiptId, claimVersion).run();
  if (changesOf(claim) === 0) return err(409, 'receipt_state_changed');
  let fresh = mustRow(await actor.db.prepare(
    'SELECT * FROM deal_receipts WHERE id = ?')
    .bind(receiptId).first<ReceiptRow>(), true);
  if (!receiptRowSane(fresh) || fresh.id !== receiptId ||
      fresh.country_code !== actor.country) throw new Error('internal_error');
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
    if (deal && (!isPlainObj(deal) || cleanId(deal.id) === null)) {
      throw new Error('internal_error');
    }
    if (deal) {
      await actor.db.prepare(
        'UPDATE deal_receipts SET deal_confirmation_id = ? WHERE id = ?',
      ).bind(deal.id, receiptId).run();
      await markListingSold(actor, row.listing_id, now);
      fresh = mustRow(await actor.db.prepare(
        'SELECT * FROM deal_receipts WHERE id = ?')
        .bind(receiptId).first<ReceiptRow>(), true);
      if (!receiptRowSane(fresh) || fresh.id !== receiptId ||
          fresh.country_code !== actor.country) throw new Error('internal_error');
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
  if (changesOf(claim) === 0) return err(409, 'receipt_state_changed');
  const fresh = mustRow(await actor.db.prepare(
        'SELECT * FROM deal_receipts WHERE id = ?')
        .bind(receiptId).first<ReceiptRow>(), true);
      if (!receiptRowSane(fresh) || fresh.id !== receiptId ||
          fresh.country_code !== actor.country) throw new Error('internal_error');
  return jsonNoStore(receiptView(fresh, actor.user.id));
}

async function createStory(actor: Actor, dealId: string, body: Body): Promise<Response> {
  const note = cleanText(body.note);
  if (note.length > 280) return invalid('note_too_long');
  const row = await loadDeal(actor, dealId);
  if (!row) return notFound('deal_confirmation');
  if (row.status !== 'confirmed') return err(409, 'story_requires_confirmed_deal');
  const consent = consentSafe(row);
  consent[actor.user.id] = body.consent_public === undefined
    ? true : body.consent_public === true;
  await actor.db.prepare(
    'UPDATE deal_confirmations SET consent_json = ?, updated_at = ? WHERE id = ?',
  ).bind(JSON.stringify(consent), Date.now(), dealId).run();
  const both = consent[row.seller_id] === true && consent[row.buyer_id] === true;
  if (!both) {
    return jsonNoStore({ published: false, story: null, waiting_for_other_consent: true });
  }
  const listing = await loadListing(actor, row.listing_id);
  const now = Date.now();
  const days = listing && row.confirmed_at !== null
    && row.confirmed_at >= listing.created_at
    ? Math.floor((row.confirmed_at - listing.created_at) / DAY) : null;
  const cleanNote = maskSafe(note).replace(/\d{7,}/g, '[محذوف]').slice(0, 280);
  await actor.db.prepare(
    'INSERT INTO deal_stories (id, country_code, listing_id, category_id, city_id, ' +
    'final_price_minor, asking_price_minor, currency_code, days_to_sell, note, ' +
    'created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(id) DO UPDATE SET note = excluded.note, ' +
    'final_price_minor = excluded.final_price_minor, updated_at = excluded.updated_at',
  ).bind(dealId, actor.country, row.listing_id, row.category_id, row.city_id,
    row.final_price_minor, listing?.price_minor ?? row.asking_price_minor,
    row.currency_code, days, cleanNote, now, now).run();
  const storyRow = mustRow(await actor.db.prepare(
    'SELECT * FROM deal_stories WHERE id = ?',
  ).bind(dealId).first<StoryRow>(), true);
  if (!storyRowSane(storyRow) || storyRow.id !== dealId ||
      storyRow.country_code !== actor.country) {
    throw new Error('internal_error');
  }
  const story = storyView(storyRow);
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
    city: row.city_id, final_price: major(row.final_price_minor, row.currency_code),
    final_price_minor: row.final_price_minor,
    asking_price: major(row.asking_price_minor, row.currency_code),
    asking_price_minor: row.asking_price_minor,
    currency_code: row.currency_code, days_to_sell: row.days_to_sell,
    note: row.note, source: 'both_parties_confirmed', anonymised: true,
    created_at: row.created_at,
  };
}
async function listStories(actor: Actor, url: URL): Promise<Response> {
  const category = url.searchParams.get('category');
  const city = url.searchParams.get('city');
  if (repeatedDiffers(url, 'category') || repeatedDiffers(url, 'city') ||
      (category !== null && cleanId(category) === null) ||
      (city !== null && cleanId(city) === null)) {
    return err(400, 'filter_invalid');
  }
  const binds: unknown[] = [actor.country];
  let sql = 'SELECT * FROM deal_stories WHERE country_code = ?';
  if (category) { sql += ' AND category_id = ?'; binds.push(category); }
  if (city) { sql += ' AND city_id = ?'; binds.push(city); }
  sql += ' ORDER BY created_at DESC LIMIT 50';
  const { results } = await actor.db.prepare(sql).bind(...binds).all<StoryRow>();
  const items = safeResults<StoryRow>(results, 50)
    .filter((row) => storyRowSane(row) &&
      row.country_code === actor.country &&
      (category === null || row.category_id === category) &&
      (city === null || row.city_id === city))
    .map(storyView);
  return jsonNoStore({ items, country_code: actor.country });
}


// --- safety-tips / deals-today (legacy parity) ---------------------------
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
  const explicitRaw = ['country', 'country_code', 'cc']
    .flatMap((name) => url.searchParams.getAll(name))
    .filter((v) => v.trim() !== '');
  if (explicitRaw.some((v) => v.trim().length > 8 || CTRL_RE.test(v))) {
    return err(400, 'country_unsupported', { country: null });
  }
  const explicit = explicitRaw.map((v) => v.trim().toUpperCase());
  const distinct = [...new Set(explicit)];
  if (distinct.length > 1) {
    return err(400, 'country_conflict', { countries: distinct });
  }
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  const fallback = typeof env.DEFAULT_COUNTRY === 'string' &&
      env.DEFAULT_COUNTRY.trim().length <= 8
    ? env.DEFAULT_COUNTRY : 'EG';
  const resolved: unknown = resolveCountry({
    explicit: distinct[0],
    detected: typeof cf?.country === 'string' &&
        cf.country.trim().length <= 8 ? cf.country : undefined,
    fallback,
  });
  if (!isPlainObj(resolved) ||
      (resolved.country !== null &&
        (typeof resolved.country !== 'string' ||
          !COUNTRY_RE.test(resolved.country) ||
          !isSupportedCountry(resolved.country))) ||
      !boundedStr(resolved.source, 32)) {
    return internalError();
  }
  if (resolved.country === null) {
    return err(400, 'country_unsupported', { country: distinct[0] ?? null });
  }
  const country = resolved.country as string;
  const db: unknown = dbForCountry(env, country);
  if (!db) return err(503, 'db_not_configured');
  if (!dbShapeOk(db)) return internalError();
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
  const limit = limitOf(url, 20, 50);
  if (limit === null) return err(400, 'limit_invalid');
  // Post-737 web audit: sort + offset. The web page used to sort
  // only the first 30 discount-ranked deals client-side, so
  // "cheapest" / "biggest savings" were wrong beyond that page
  // and deals past 30 were unreachable.
  const sortRaw = url.searchParams.get('sort') ?? 'discount';
  if (!['discount', 'savings', 'price_asc'].includes(sortRaw) ||
      repeatedDiffers(url, 'sort')) return err(400, 'sort_invalid');
  const dealsOffsetRaw = url.searchParams.get('offset');
  const dealsOffset = dealsOffsetRaw === null ? 0
    : (/^\d{1,6}$/.test(dealsOffsetRaw) ? Number(dealsOffsetRaw) : null);
  if (dealsOffset === null || repeatedDiffers(url, 'offset')) {
    return err(400, 'offset_invalid');
  }
  const now = Date.now();
  const { results } = await (db as D1Database).prepare(
    'SELECT id, country_code, seller_id, category_id, city_id, slug, ' +
    'title, price_minor, currency_code, price_type, condition, ' +
    'attrs_json, created_at, published_at FROM listings ' +
    "WHERE country_code = ? AND status = 'active' AND deleted_at IS NULL " +
    'AND price_minor > 0 AND (expires_at IS NULL OR expires_at > ?) ' +
    'ORDER BY created_at DESC LIMIT 500',
  ).bind(country, now).all<DealCardRow>();
  let items = safeResults<DealCardRow>(results, 500).filter((row) =>
    cardRowSane(row) && row.country_code === country);
  if (viewerId !== null) {
    const { results: blockRows } = await (db as D1Database).prepare(
      'SELECT blocker_id, blocked_id FROM blocks WHERE country_code = ? ' +
      'AND (blocker_id = ? OR blocked_id = ?)',
    ).bind(country, viewerId, viewerId)
      .all<{ blocker_id: string; blocked_id: string }>();
    const blocked = new Set(safeResults<
      { blocker_id: string; blocked_id: string }>(blockRows, 1000)
      .filter((b) => isPlainObj(b) &&
        (b.blocker_id === viewerId || b.blocked_id === viewerId))
      .map((b) => b.blocker_id === viewerId ? b.blocked_id : b.blocker_id)
      .filter((id): id is string => cleanId(id) !== null));
    items = items.filter((it) => !blocked.has(it.seller_id));
  }
  const subcategoryOf = (row: DealCardRow): string => {
    try {
      const attrs: unknown = JSON.parse(row.attrs_json);
      if (attrs && typeof attrs === 'object' && !Array.isArray(attrs)) {
        const sub = (attrs as Body).subcategory;
        if (typeof sub === 'string' && sub.trim() &&
            sub.trim().length <= 64 && !CTRL_RE.test(sub)) {
          return sub.trim().toLowerCase();
        }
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
      title: it.title,
      price: minorToMajor(it.price_minor, it.currency_code),
      price_minor: it.price_minor, currency_code: it.currency_code,
      price_type: it.price_type, condition: it.condition,
      created_at: it.created_at, published_at: it.published_at,
      market_median: Math.trunc(
        minorToMajor(median, it.currency_code) ?? 0),
      market_median_minor: median,
      savings: Math.trunc(
        minorToMajor(savingsMinor, it.currency_code) ?? 0),
      savings_minor: savingsMinor,
      discount_pct: Math.trunc((1 - it.price_minor / median) * 100),
    }];
  }).sort((a, b) => sortRaw === 'savings'
      ? (b.savings_minor - a.savings_minor) || (b.discount_pct - a.discount_pct)
      : sortRaw === 'price_asc'
        ? (a.price_minor - b.price_minor) || (b.discount_pct - a.discount_pct)
        : b.discount_pct - a.discount_pct)
    .slice(dealsOffset, dealsOffset + limit);
  const headers: Record<string, string> = resolved.source === 'explicit'
    && viewerId === null
    ? { 'cache-control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600',
        'x-country-code': country }
    : { 'cache-control': 'private, max-age=60', 'x-country-code': country };
  return json(deals, 200, headers);
}

// --- dispatch (32 routes: 31 actor + public deals/today; S06 removed stake routes) ---------------------------------------------------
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
  // viewings (free check-in; stake routes removed S06 -> 410)
  { method: 'POST', pattern: /^\/api\/viewings$/,
    handler: (a, _p, b) => proposeViewing(a, b) },
  { method: 'GET', pattern: /^\/api\/viewings\/mine$/,
    handler: (a, _p, _b, url) => myViewings(a, url) },
  { method: 'GET', pattern: /^\/api\/viewings\/safety-tips$/,
    handler: (a) => Promise.resolve(safetyTips(a)) },
  { method: 'GET',
    // meeting-points is S32b's (s32b-free-routes), never a viewing id.
    pattern: /^\/api\/viewings\/(?!(?:mine|safety-tips|meeting-points)$)([^/]+)$/,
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
  { method: 'POST', pattern: new RegExp(`^/api/viewings/${id}/check-in$`),
    handler: (a, p, b) => checkInViewing(a, decodeURIComponent(p[0] ?? ''), b) },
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
  { method: 'PATCH', pattern: new RegExp(`^/api/deal-ratings/${id}$`),
    handler: (a, p, b) => editBlindRating(a, decodeURIComponent(p[0] ?? ''), b) },
  { method: 'DELETE', pattern: new RegExp(`^/api/deal-ratings/${id}$`),
    handler: (a, p) => deleteBlindRating(a, decodeURIComponent(p[0] ?? '')) },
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
  'GET /api/viewings/{viewing_id}',
  'POST /api/viewings/{viewing_id}/respond',
  'POST /api/viewings/{viewing_id}/cancel',
  'POST /api/viewings/{viewing_id}/complete',
  'POST /api/viewings/{viewing_id}/report-no-show',
  'POST /api/viewings/{viewing_id}/check-in',
  'POST /api/listings/{listing_id}/deal-confirmation',
  'GET /api/deal-confirmations/mine',
  'POST /api/deal-confirmations/{deal_id}/respond',
  'POST /api/deal-confirmations/{deal_id}/delivery-pin',
  'POST /api/deal-confirmations/{deal_id}/delivery-confirm',
  'POST /api/deal-confirmations/{deal_id}/blind-rating',
  'GET /api/deal-ratings/mine',
  'PATCH /api/deal-ratings/{rating_id}',
  'DELETE /api/deal-ratings/{rating_id}',
  'POST /api/listings/{listing_id}/deal-receipt',
  'GET /api/deal-receipts/mine',
  'POST /api/deal-receipts/{receipt_id}/confirm',
  'POST /api/deal-receipts/{receipt_id}/cancel',
  'POST /api/deal-confirmations/{deal_id}/story',
  'GET /api/deal-stories',
  'GET /api/deals/today',
] as const;
export const PHASE4_OFFERS_ROUTE_COUNT = PHASE4_OFFERS_ROUTES.length;

/** Returns null when the path is not one of this group's 32 routes. */
export async function handlePhase4OffersRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  try {
    const gated = economyGate(url.pathname);
    if (gated) return gated;
    const method = request.method.toUpperCase();
    if (url.pathname === '/api/deals/today') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return await dealsToday(request, env, url);
    }
    const pathMatches = ROUTES
      .map((route) => ({ route, match: route.pattern.exec(url.pathname) }))
      .filter((entry) => entry.match !== null);
    if (pathMatches.length === 0) return null;
    const found = pathMatches.find((entry) => entry.route.method === method);
    if (!found || !found.match) {
      return methodNotAllowed([...new Set(pathMatches.map((e) => e.route.method))]);
    }
    // Path ids are validated before auth/DB: whitespace, control, bidi,
    // slash and huge ids are indistinguishable family 404s.
    const rawParam = found.match[1];
    if (rawParam !== undefined) {
      let decoded: string | null = null;
      try { decoded = decodeURIComponent(rawParam); } catch { decoded = null; }
      if (decoded === null || cleanId(decoded) === null) {
        const family = url.pathname.startsWith('/api/listing-offers/')
          ? 'offer'
          : url.pathname.startsWith('/api/viewings/') ? 'viewing'
          : url.pathname.startsWith('/api/deal-confirmations/')
            ? 'deal_confirmation'
          : url.pathname.startsWith('/api/deal-ratings/') ? 'deal_rating'
          : url.pathname.startsWith('/api/deal-receipts/') ? 'deal_receipt'
          : 'listing';
        return notFound(family);
      }
    }
    const actorOrError = await requireActor(request, env, url.pathname);
    if (!isActor(actorOrError)) {
      const error = (actorOrError as { error?: unknown })?.error;
      return error instanceof Response ? error : internalError();
    }
    const body = method === 'GET' || method === 'DELETE'
      ? {} : await readBody(request);
    if (body === null) return invalid('body_invalid');
    const countryError = countrySwitchError(actorOrError, url, body);
    if (countryError) return countryError;
    return await found.route.handler(
      actorOrError, found.match.slice(1), body, url);
  } catch {
    return internalError();
  }
}
export const dispatchPhase4Offers = handlePhase4OffersRoute;
