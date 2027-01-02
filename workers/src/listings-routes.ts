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
import { applyAdminMfaDowngrade } from './admin-gate.ts';
import {
  DEMO_LISTING_CODE, isDemoListing, isMissingDemoColumn,
} from './demo-guard.ts';
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed, d1LimitOrInternal } from './http.ts';
import { CACHE_TIERS } from './public-cache.mjs';
import { authenticateRequest } from './auth-routes.ts';
import { optionRowsToEntries } from './groupc.mjs';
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
  renewGate,
  carFileSummary,
  conditionBlock,
  confirmedAvailableAt,
  confirmedSoldPrice,
  computeRisk,
  riskModerationFlags,
  riskPublicSummary,
  statusAfterRiskHold,
  contactPhoneFromAttrs,
  disclosureRequired,
  identifierRecord,
  isoOrNull,
  maskVin,
  normalizeImei,
  normalizeVin,
  parsePricePercentileSnapshot,
  pricePercentileBlock,
  publicIdentifiers,
  publicListing,
  slimCardListing,
  savedSearchMatches,
  sellerTypeBasis,
  sellerVacationBlock,
  sellerVerificationBlock,
  statusAfterEdit,
  suggestFtsQuery,
  schemaFieldsOf,
  canonicalizeAttrsAgainstSchema,
  legacyValueAliasTarget,
  pruneInapplicableAttrs,
  customFieldMatchValues,
  equivalentFieldKeys,
  validateAttrsAgainstSchema,
  validateListingInput,
  type ListingDbRow,
} from './listings.mjs';
import { applyTaxonomyScope } from './taxonomy-scope.mjs';
import {
  expandedFtsQuery, fuzzyCandidates, loadSynonymMap,
} from './search-expand.mjs';
import {
  modelFamilyTier, relaxedModelQueries,
} from './search-rank.mjs';
import {
  mediaPublicUrl, parseMediaKey, publicBaseUrl,
} from './media.mjs';
import { firstResponseMinutes, responseTimeSummary } from './groupc.mjs';
import { listingQuality, QUALITY_TIP_AR } from './s20-seller.mjs';
import { applyCaptionsToAttrs } from './captions.mjs';
import {
  diversify, haversineKm, scoreSimilarWithinTier, similarReasons,
} from './recommendations.mjs';
import {
  NEAR_DUPLICATE_MAX_DISTANCE, anyNearDuplicate, hammingHex,
  hashBands, validDhash,
} from './dhash.mjs';
import {
  RESPONDER_POOL_LIMIT, rankFastestResponse,
} from './responder-rank.mjs';
import {
  AI_MODERATION_SYSTEM_PROMPT, aiModerationBlob,
  parseAiModerationResult,
} from './ai-moderation.mjs';
import { resolveAiProviderForCountry } from './ai-provider.mjs';
import { notifyPriceDrop } from './price-drop-sweep.mjs';
import { minorToMajor } from './currency.mjs';
import { autoApproveDecision } from './auto-approve.mjs';
import {
  isDeterministicContentFlag, mergeStoredFlags,
  sanitizeStoredFlags, scanListingContent,
} from './content-flags.mjs';
import {
  parseAuctionTerms, type AuctionTerms,
} from './auction-terms.mjs';
import { regulatedGateDecision } from './regulated-gate.mjs';
import {
  applyCatalogOverrides, moderationNeedsReview, readPausedCountries,
  readSiteControl, readWriteGateControls,
} from './site-controls.mjs';
import { computeTrust } from './trust-truth.ts';
import {
  auctionView, sweepAuction, type AuctionRow,
} from './chat-engine.ts';
import {
  applyGiveawayColumns, giveawayCreateGate, giveawayEditGuard,
} from './s32b-giveaway-gate.ts';

/**
 * Prepared auction-row insert for publish batches (S04): listing and
 * auction land in ONE D1 batch, so an auction listing can never exist
 * without its auction row (or vice versa). Status starts scheduled;
 * sweepAuction activates it when the listing is approved/active.
 */
export function auctionInsertStatement(
  db: D1Database,
  input: { listingId: string; country: string; sellerId: string;
    currencyCode: string; terms: AuctionTerms; now: number },
): D1PreparedStatement {
  return db.prepare(
    'INSERT INTO auctions (id, listing_id, country_code, seller_id, ' +
    'start_price_minor, min_increment_minor, buy_now_price_minor, ' +
    'reserve_price_minor, currency_code, status, starts_at, ends_at, ' +
    "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, " +
    "'scheduled', ?, ?, ?, ?)",
  ).bind(
    crypto.randomUUID(), input.listingId, input.country, input.sellerId,
    input.terms.start_price_minor, input.terms.min_increment_minor,
    input.terms.buy_now_price_minor, input.terms.reserve_price_minor,
    input.currencyCode, input.terms.starts_at, input.terms.ends_at,
    input.now, input.now,
  );
}

/** Current auction_state for a listing, or null (detail/publish). */
export async function auctionStateForListing(
  db: D1Database, listingId: string, country: string, now: number,
): Promise<Record<string, unknown> | null> {
  try {
    const row = await db.prepare(
      'SELECT * FROM auctions WHERE listing_id = ? AND country_code = ?',
    ).bind(listingId, country).first<AuctionRow>();
    if (!row || row.listing_id !== listingId) return null;
    const swept = await sweepAuction(db, row, now);
    return auctionView(swept, now);
  } catch { return null; }
}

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
  availability_confirmed_at?: number | null;
  is_demo?: number | null;
  seller_phone_verified_at?: number | null;
  seller_email_verified_at?: number | null;
  seller_identity_verified_at?: number | null;
  seller_licence_verified_at?: number | null;
  seller_profile_json?: string | null;
  seller_status?: string;
  seller_deleted_at?: number | null;
  seller_country?: string;
  moderation_reason?: string | null;
  moderated_at?: number | null;
  rank?: number;
  sort_key?: number;
  boosted_until?: number | null;
  boost_kind?: string | null;
  boost_strength?: number | null;
  boost_live_strength?: number;
  rel_tie?: number;
}
export interface Actor {
  user: UserRow;
  db: D1Database;
  /** S07: admin session without MFA proof, downgraded to user. */
  adminMfaBlocked?: boolean;
}

export const LISTING_COLUMNS =
  'l.id, l.country_code, l.seller_id, l.category_id, l.city_id, ' +
  'l.region_id, l.district_id, l.slug, ' +
  'l.title, l.description, l.price_minor, l.currency_code, l.price_type, ' +
  'l.condition, l.status, l.attrs_json, l.lat, l.lng, l.view_count, ' +
  'l.favorite_count, l.comment_count, l.click_count, l.contact_hidden, l.show_phone, ' +
  'l.sort_at, l.published_at, l.renewed_at, l.expires_at, l.created_at, ' +
  'l.updated_at, l.deleted_at, l.version, l.availability_confirmed_at, ' +
  'l.boosted_until, l.boost_kind, l.boost_strength, ' +
  '(u.phone_e164 IS NOT NULL) AS seller_has_phone, u.status AS seller_status, u.deleted_at AS seller_deleted_at';
const RANK_EXPR = 'bm25(listings_fts, 0, 0, 10.0, 1.0, 3.0)';
// Condition bucket shared by the search condition filter and its
// facet: the listings.condition column when present, else derived
// from the taxonomy attrs.condition posting value (legacy rows
// posted before the column derivation existed). Mirrors
// deriveListingCondition in listings.mjs.
const CONDITION_BUCKET_EXPR =
  "CASE WHEN l.condition IN ('new', 'used', 'refurbished') " +
  'THEN l.condition ' +
  "WHEN LOWER(CAST(json_extract(l.attrs_json, '$.condition') AS TEXT)) " +
  "IN ('new', 'new_sealed', 'new_with_tags', " +
  "'\u062c\u062f\u064a\u062f', '\u062c\u062f\u064a\u062f\u0629') THEN 'new' " +
  "WHEN LOWER(CAST(json_extract(l.attrs_json, '$.condition') AS TEXT)) " +
  "= 'refurbished' THEN 'refurbished' " +
  "WHEN json_extract(l.attrs_json, '$.condition') IS NOT NULL " +
  "THEN 'used' END";
const PUBLIC_PREDICATE =
  "l.country_code = ? AND l.status = 'active' AND l.deleted_at IS NULL " +
  "AND (l.expires_at IS NULL OR l.expires_at > ?) " +
  "AND u.status = 'active' AND u.deleted_at IS NULL";

// Seller-facing rejection view (S08): the separate 0051 columns
// (rejection_reason_code / rejection_reason_note) win per
// field; the combined moderation_reason is the fallback for
// pre-0051 rows ("<code>: <note>", bare "<code>", or free
// text as the note). Same keys the clients already read --
// only the source gets more precise, contract unchanged.
const REJECTION_CODES = new Set([
  'prohibited_content', 'stolen_or_counterfeit', 'fraud_suspected',
  'misleading_info', 'duplicate_listing', 'wrong_category',
  'missing_required_info', 'contact_info_in_listing',
  'price_manipulation', 'license_missing', 'spam', 'other',
]);
function rejectionView(input: {
  status: unknown; moderationReason: unknown;
  code?: unknown; note?: unknown;
}): { rejection_reason_code: string | null;
      rejection_reason_note: string | null } {
  if (input.status !== 'rejected' && input.status !== 'hidden') {
    return { rejection_reason_code: null, rejection_reason_note: null };
  }
  const bounded = (v: unknown, max: number): string | null =>
    typeof v === 'string' && v.length >= 1 && v.length <= max
      ? v : null;
  const reason = bounded(input.moderationReason, 500);
  let code: string | null = null;
  let note: string | null = null;
  if (reason !== null) {
    if (REJECTION_CODES.has(reason)) {
      code = reason;
    } else {
      const sep = reason.indexOf(': ');
      const head = sep > 0 ? reason.slice(0, sep) : '';
      if (REJECTION_CODES.has(head)) {
        code = head;
        note = bounded(reason.slice(sep + 2), 500);
      } else {
        note = reason;
      }
    }
  }
  const storedCode = bounded(input.code, 64);
  if (storedCode !== null && REJECTION_CODES.has(storedCode)) {
    code = storedCode;
  }
  const storedNote = bounded(input.note, 500);
  if (storedNote !== null) note = storedNote;
  return { rejection_reason_code: code, rejection_reason_note: note };
}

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
    flag01(r.seller_has_phone) &&
    (r.boost_kind === null || r.boost_kind === undefined ||
      r.boost_kind === 'boost' || r.boost_kind === 'feature') &&
    [r.sort_at, r.published_at, r.renewed_at, r.expires_at, r.created_at,
      r.updated_at, r.deleted_at, r.sort_key, r.seller_deleted_at,
      r.boosted_until, r.boost_strength, r.boost_live_strength]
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
// Demo-badge parity (watch-2312): backend public cards project
// is_demo (CARD_PROJECTION, server.py 14655) so seller_ops.
// confirmed_available_at nulls the freshness badge for demo
// listings; workers LISTING_COLUMNS never selected the 0020
// column, so a demo card with a fresh stamp derived the badge
// publicListing could not suppress (detail already reads
// is_demo optionally). One batched optional read stamps the
// page rows before publicListing; a pre-0020 D1 has no demo
// marking to read, so rows stay unstamped instead of 500ing
// browse (same optional pattern as the detail stamps).
// Owner mine is deliberately NOT stamped: the backend
// owner-card projection omits is_demo, so its badge derives
// there too.
async function stampDemoFlags(
  db: D1Database, rows: ListingJoinRow[], country: string,
): Promise<void> {
  const ids = [...new Set(rows.map((r) => r.id)
    .filter((id) => cleanId(id) !== null))].slice(0, 100);
  if (!ids.length) return;
  try {
    // json_each join forces one PK probe per page id (2 binds, no
    // 100-bind chunking). The old country_code = ? AND id IN (...)
    // shape let the planner range-scan a country-leading index
    // instead -- measured scanning the whole country partition for
    // a 24-id page on a 100k-listing SQLite replica, i.e. the stamp
    // could cost more rows read than the browse page itself.
    const demo = new Map<string, number>();
    const found = await db.prepare(
      'SELECT l.id AS id, l.is_demo AS is_demo FROM json_each(?) j ' +
      'CROSS JOIN listings l ON l.id = j.value WHERE l.country_code = ?',
    ).bind(JSON.stringify(ids), country)
      .all<{ id: string; is_demo: unknown }>();
    for (const r of safeRows<{ id: unknown; is_demo: unknown }>(
      found?.results)) {
      if (isPlainObj(r) && cleanId(r.id) !== null &&
          (r.is_demo === 0 || r.is_demo === 1)) {
        demo.set(r.id as string, r.is_demo);
      }
    }
    for (const row of rows) {
      const flag = demo.get(row.id);
      if (flag !== undefined) row.is_demo = flag;
    }
  } catch (err) {
    // Pre-0020: no demo marking exists to stamp. Any other read
    // failure fails closed: label the page sample rather than
    // risk an unlabeled sample card (badge law).
    if (!isMissingDemoColumn(err)) {
      for (const row of rows) row.is_demo = 1;
    }
  }
}
const safeEncodeCursor = (payload: Parameters<typeof encodeCursor>[0]): string | null => {
  try {
    const encoded: unknown = encodeCursor(payload);
    return typeof encoded === 'string' && encoded.length <= 1024 ? encoded : null;
  } catch { return null; }
};
interface SafeCursor { key: number; id: string; sort?: number; boost?: number; fq?: string; tie?: number }
const safeCursor = (raw: unknown): SafeCursor | null => {
  if (!isPlainObj(raw)) return null;
  const key = finiteNum(raw.key);
  if (key === null || cleanId(raw.id) === null) return null;
  if (raw.sort !== undefined && finiteNum(raw.sort) === null) return null;
  if (raw.boost !== undefined &&
      !(typeof raw.boost === 'number' && Number.isInteger(raw.boost) &&
        raw.boost >= 0 && raw.boost <= 10)) return null;
  if (raw.fq !== undefined &&
      !(typeof raw.fq === 'string' && raw.fq.length >= 1 &&
        raw.fq.length <= 200)) return null;
  if (raw.tie !== undefined &&
      !(typeof raw.tie === 'number' && Number.isInteger(raw.tie) &&
        raw.tie >= 0 && raw.tie <= 999)) return null;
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
export function publicCacheHeaders(
  country: string,
  explicit: boolean,
  tier: 'listings' | 'taxonomy' | 'meta' = 'listings',
): Record<string, string> {
  if (typeof country !== 'string' || !COUNTRY_RE.test(country)) {
    return { 'cache-control': 'private, max-age=60' };
  }
  return explicit
    ? {
        'cache-control': CACHE_TIERS[tier],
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
  const adminMfaBlocked = applyAdminMfaDowngrade(env, auth, user);
  return { user, db: homeDb, adminMfaBlocked };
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
// - Relevance before earned featuring (S14): in relevance mode BM25
//   ranks first and a live referral-coin upgrade (boost_kind +
//   boosted_until > now, visible earned-upgrade badge) only breaks
//   relevance ties. In explicit-sort/browse modes the earned upgrade
//   still leads. Legacy markers never rank.
// - page/skip present => offset mode (legacy parity): page is 1-indexed,
//   skip = (page - 1) * limit and overrides an explicit skip; skip alone
//   is clamped >= 0; limit clamps to 20 in this mode only.
// - otherwise cursor (keyset) mode as before, limit default 24 / max 60.
//   The cursor signature binds the effective sort (+ lat/lng for
//   nearest/farthest), and the keyset tuple is
//   (upgrade strength, primary key, sort_at, id) so changing sort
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
  // json_each throughout: seller ids cap at 100, counterparts at
  // 500, conversations at 1000 -- every per-id IN list here blew
  // D1's 100-parameter cap (fastest_response sort 500'd at scale).
  const participants = safeRows<{ conversation_id: string; user_id: string }>(
    (await db.prepare(
      'SELECT cp.conversation_id, cp.user_id ' +
      'FROM conversation_participants cp ' +
      'JOIN conversations c ON c.id = cp.conversation_id ' +
      'WHERE c.country_code = ? AND cp.conversation_id IN (' +
      'SELECT conversation_id FROM conversation_participants ' +
      'WHERE user_id IN (SELECT value FROM json_each(?))) LIMIT 5000',
    ).bind(country, JSON.stringify(ids)).all()).results)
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
    const bad = safeRows<{ id: string }>((await db.prepare(
      'SELECT id FROM users WHERE id IN (SELECT value FROM json_each(?)) AND ' +
      "(status <> 'active' OR deleted_at IS NOT NULL OR country_code <> ?)",
    ).bind(JSON.stringify(counterpartIds), country).all()).results);
    for (const row of bad) if (cleanId(row.id) !== null) excluded.add(row.id);
    const blocks = safeRows<{ blocker_id: string; blocked_id: string }>(
      (await db.prepare(
        'SELECT blocker_id, blocked_id FROM blocks WHERE country_code = ? ' +
        'AND (blocker_id IN (SELECT value FROM json_each(?)) ' +
        'OR blocked_id IN (SELECT value FROM json_each(?))) LIMIT 1000',
      ).bind(country, JSON.stringify(ids), JSON.stringify(ids)).all()).results);
    // A blocked pair poisons only that pair's conversation, handled
    // per seller below via blockedPairs.
    blockedPairs = new Set(blocks
      .filter((b) => cleanId(b.blocker_id) !== null &&
        cleanId(b.blocked_id) !== null)
      .map((b) => `${b.blocker_id}|${b.blocked_id}`));
  }
  const keptIds = [...byConvo.keys()].slice(0, 1000);
  if (!keptIds.length) return out;
  const messages = safeRows<{
    conversation_id: string; sender_id: string; created_at: number;
  }>((await db.prepare(
    'SELECT conversation_id, sender_id, created_at FROM messages ' +
    'WHERE country_code = ? AND conversation_id IN ' +
    '(SELECT value FROM json_each(?)) ' +
    'AND deleted_for_all_at IS NULL ORDER BY created_at ASC, id ASC ' +
    'LIMIT 20000',
  ).bind(country, JSON.stringify(keptIds)).all()).results)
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

// Relevance trust terms read columns added by later migrations
// (licence 0020, phone proof 0055). A database that has not run
// them yet must degrade those terms to 0, never 500 the search;
// probe once per database binding and cache.
const trustColumnsCache = new WeakMap<object, Promise<Set<string>>>();
function trustColumns(db: D1Database): Promise<Set<string>> {
  let cached = trustColumnsCache.get(db);
  if (!cached) {
    cached = (async () => {
      try {
        const rows = await db.prepare(
          "SELECT name FROM pragma_table_info('users') " +
          "WHERE name IN ('licence_verified_at', 'phone_proof_method')",
        ).all<{ name: string }>();
        return new Set((rows.results ?? []).map((r) => r.name));
      } catch {
        // Probe failure: assume the migrated schema (production).
        return new Set(['licence_verified_at', 'phone_proof_method']);
      }
    })();
    trustColumnsCache.set(db, cached);
  }
  return cached;
}

// --- D1 budget caches (2027-01-01) -----------------------------------
// Facet aggregates: four GROUP BY scans per credentialed browse
// (anonymous browse is edge-cached, signed-in is private/no-store).
// Cache the computed facets in-isolate for 60s keyed by country +
// canonical filter segments. A viewer with no hidden/blocked rows
// shares the public variant; a viewer with exclusions gets a
// viewer-keyed variant (presence probed once per 60s, two indexed
// EXISTS). Keyed by DB binding (WeakMap) so tests/other bindings
// never read another database's facets.
const FACET_CACHE_TTL_MS = 60_000;
// Stale-while-revalidate window (post-747 audit): past the 60s TTL
// the next browse used to pay the full aggregate scan synchronously
// (the "cold facets" cliff every minute per isolate/key). A stale
// entry up to 5 minutes old is served immediately while ONE
// background refresh (inflight-deduped) recomputes; only a truly
// cold isolate (no entry, or older than the stale window) blocks.
const FACET_STALE_MS = 300_000;
const FACET_CACHE_MAX = 256;
// Evict oldest-inserted entries instead of clear(): clearing at 256
// made every key cold at once (a self-inflicted stampede).
function evictOldest<V>(map: Map<string, V>, max: number): void {
  while (map.size >= max) {
    const oldest = map.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}
const facetCache = new WeakMap<object,
  Map<string, { storedAt: number; facets: Record<string, unknown> }>>();
const viewerExclusionCache = new WeakMap<object,
  Map<string, { storedAt: number; has: boolean }>>();
// Cold-cache stampede guard (post-746 audit): concurrent misses for
// the same facet key share ONE computation instead of each running
// the aggregate scans.
const facetInflight = new WeakMap<object,
  Map<string, Promise<Record<string, unknown> | null>>>();
// Cold-isolate tier (post-754 audit): the in-isolate map above dies
// with the isolate, so the first credentialed browse per key in a
// fresh isolate still paid the aggregate scan synchronously (the
// documented "cold facets blocking once per key" remainder). The
// PUBLIC variant only (viewer has no hidden/blocked rows, so the
// facets are viewer-independent; the key already carries the
// country) also rides caches.default, which survives isolate
// eviction inside the datacenter. Viewer-scoped variants never
// enter the shared cache. The cache key is a SHA-256 of the facet
// key on the API origin under a never-routed path, so search text
// and filter binds never appear in a cache URL. Ages are enforced
// from the stored timestamp with the same 60s TTL / 5min stale
// window as the in-isolate tier; a malformed entry is ignored.
function facetEdgeCache(): Cache | undefined {
  try {
    const candidate = (globalThis as { caches?: CacheStorage })
      .caches?.default;
    if (candidate && typeof candidate.match === 'function'
        && typeof candidate.put === 'function') return candidate;
  } catch { /* cache unavailable */ }
  return undefined;
}
async function facetEdgeRequest(
  origin: string, rawKey: string,
): Promise<Request | null> {
  try {
    const digest = await crypto.subtle.digest(
      'SHA-256', new TextEncoder().encode(rawKey));
    const hex = [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, '0')).join('');
    return new Request(`${origin}/__facet-cache/v1/${hex}`);
  } catch { return null; }
}
function validFacetPayload(
  value: unknown,
): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const v = value as Record<string, unknown>;
  const namedOk = (rows: unknown, max: number): boolean =>
    Array.isArray(rows) && rows.length <= max && rows.every((row) =>
      row !== null && typeof row === 'object' && !Array.isArray(row));
  const price = v.price as Record<string, unknown> | null;
  if (!namedOk(v.categories, 24) || !namedOk(v.cities, 24)
      || !namedOk(v.conditions, 3)
      || !price || typeof price !== 'object' || Array.isArray(price)
      || typeof price.total !== 'number'
      || typeof price.priced !== 'number') return null;
  return v;
}
async function readFacetEdge(
  origin: string, rawKey: string,
): Promise<{ storedAt: number; facets: Record<string, unknown> }
  | null> {
  const cache = facetEdgeCache();
  if (!cache) return null;
  const keyRequest = await facetEdgeRequest(origin, rawKey);
  if (!keyRequest) return null;
  try {
    const hit: unknown = await cache.match(keyRequest);
    if (!(hit instanceof Response)) return null;
    const body: unknown = await hit.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return null;
    }
    const storedAt = (body as Record<string, unknown>).storedAt;
    const facets = validFacetPayload(
      (body as Record<string, unknown>).facets);
    if (typeof storedAt !== 'number' || !Number.isFinite(storedAt)
        || storedAt > Date.now() + 60_000 || !facets) return null;
    return { storedAt, facets };
  } catch { return null; }
}
async function writeFacetEdge(
  origin: string, rawKey: string, facets: Record<string, unknown>,
): Promise<void> {
  const cache = facetEdgeCache();
  if (!cache) return;
  const keyRequest = await facetEdgeRequest(origin, rawKey);
  if (!keyRequest) return;
  try {
    await cache.put(keyRequest, new Response(
      JSON.stringify({ storedAt: Date.now(), facets }),
      { headers: {
        'content-type': 'application/json',
        // Entry may live for the stale window; freshness is
        // enforced from storedAt on read, never from this header.
        'cache-control': `public, max-age=${FACET_STALE_MS / 1000}`,
      } }));
  } catch { /* best effort: in-isolate tier still applies */ }
}
async function viewerHasExclusions(
  db: D1Database, country: string, viewerId: string,
): Promise<boolean> {
  let perDb = viewerExclusionCache.get(db);
  if (!perDb) { perDb = new Map(); viewerExclusionCache.set(db, perDb); }
  const key = `${country}:${viewerId}`;
  const hit = perDb.get(key);
  if (hit && Date.now() - hit.storedAt <= FACET_CACHE_TTL_MS) return hit.has;
  let has = true; // probe failure: viewer-keyed variant, never public
  try {
    const row = await db.prepare(
      'SELECT EXISTS(SELECT 1 FROM hidden_listings WHERE user_id = ? ' +
      'AND country_code = ?) AS hidden, EXISTS(SELECT 1 FROM blocks ' +
      'WHERE country_code = ? AND (blocker_id = ? OR blocked_id = ?)) ' +
      'AS blocked',
    ).bind(viewerId, country, country, viewerId, viewerId)
      .first<{ hidden: number; blocked: number }>();
    if (row) has = row.hidden === 1 || row.blocked === 1;
  } catch { /* keep viewer-keyed */ }
  evictOldest(perDb, FACET_CACHE_MAX);
  perDb.set(key, { storedAt: Date.now(), has });
  return has;
}

// Impressions: one INSERT per served listing (24-60/browse) burned
// the 100k rows-written/day free cap. Buffer deduped
// (viewer, listing, UTC day) sightings in-isolate and flush as ONE
// upsert per (listing, day) into listing_impression_daily
// (migration 0083): rows written per flush = distinct listings,
// not viewer x listing. Trade-offs, documented honestly: dedupe is
// per-isolate (a viewer served by two isolates counts twice), and
// an isolate evicted before flush loses <=30s of counts. Analytics
// readers sum the counter table + the legacy row table. Pre-0083
// (counter table absent) the flush falls back to the legacy
// per-viewer INSERT OR IGNORE rows, so deploy order cannot lose
// impressions. Flush triggers: >=1,000 pending sightings or a
// browse arriving >=30s after the oldest pending sighting.
interface PendingImpression {
  country: string; listingId: string; sellerId: string;
  viewerKey: string; day: string; createdAt: number;
}
const IMPRESSION_FLUSH_MS = 30_000;
const IMPRESSION_FLUSH_MAX = 1000;
const impressionBuffers = new WeakMap<object, {
  pending: PendingImpression[]; seen: Set<string>; oldestAt: number;
}>();
function impressionBuffer(db: D1Database) {
  let buf = impressionBuffers.get(db);
  if (!buf) {
    buf = { pending: [], seen: new Set(), oldestAt: 0 };
    impressionBuffers.set(db, buf);
  }
  return buf;
}
/** Flush buffered impressions for one DB binding (browse + tests). */
export async function flushImpressionBuffer(db: D1Database): Promise<void> {
  const buf = impressionBuffers.get(db);
  if (!buf || buf.pending.length === 0) return;
  const pending = buf.pending;
  buf.pending = [];
  buf.oldestAt = 0;
  // seen stays for the UTC day (dedupe across flushes); prune other
  // days so the set cannot grow across days in a long-lived isolate.
  const today = new Date().toISOString().slice(0, 10);
  for (const key of buf.seen) {
    if (!key.endsWith(`|${today}`)) buf.seen.delete(key);
  }
  const byListing = new Map<string, PendingImpression & { n: number }>();
  for (const p of pending) {
    const key = `${p.country}|${p.listingId}|${p.day}`;
    const agg = byListing.get(key);
    if (agg) agg.n += 1;
    else byListing.set(key, { ...p, n: 1 });
  }
  const now = Date.now();
  const upserts = [...byListing.values()].map((a) => db.prepare(
    'INSERT INTO listing_impression_daily (country_code, listing_id, ' +
    'seller_id, day, impressions, updated_at) VALUES (?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(country_code, listing_id, day) DO UPDATE SET ' +
    'impressions = impressions + excluded.impressions, ' +
    'seller_id = excluded.seller_id, updated_at = excluded.updated_at',
  ).bind(a.country, a.listingId, a.sellerId, a.day, a.n, now));
  try {
    if (typeof db.batch === 'function') await db.batch(upserts);
    else for (const stmt of upserts) await stmt.run();
    return;
  } catch { /* pre-0083: legacy rows below */ }
  try {
    const legacy = pending.map((p) => db.prepare(
      'INSERT OR IGNORE INTO listing_impressions (id, country_code, ' +
      'listing_id, seller_id, viewer_key, day, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).bind(crypto.randomUUID(), p.country, p.listingId, p.sellerId,
      p.viewerKey, p.day, p.createdAt));
    if (typeof db.batch === 'function') await db.batch(legacy);
    else for (const stmt of legacy) await stmt.run();
  } catch { /* analytics never fails browse */ }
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
  // Relevance proximity signal: coordinates are optional there, so a
  // malformed pair is ignored (never a 422 breaking existing search
  // clients); nearest/farthest keep the hard requirement below.
  const relevanceCoords = explicitSort === null &&
    (url.searchParams.get('q') ?? '').trim() !== '';
  if (relevanceCoords) {
    const latRaw = url.searchParams.get('lat') ??
      url.searchParams.get('latitude');
    const lngRaw = url.searchParams.get('lng') ??
      url.searchParams.get('longitude');
    const la = latRaw === null || latRaw.trim() === '' ? NaN : Number(latRaw);
    const ln = lngRaw === null || lngRaw.trim() === '' ? NaN : Number(lngRaw);
    if (Number.isFinite(la) && la >= -90 && la <= 90 &&
        Number.isFinite(ln) && ln >= -180 && ln <= 180) {
      lat = la; lng = ln;
    }
  }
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
    // No DB binding is an outage/misconfiguration, not an empty
    // marketplace: a 200 empty page masks a broken deploy behind a
    // plausible "no listings" answer (and shared caches could store
    // it). Every other route group answers 503 db_not_configured;
    // browse now does the same (Phase 0 stub retired 2026-12-31).
    return dbNotConfigured();
  }
  const categoryRaw = url.searchParams.get('category_id');
  const cityRaw = url.searchParams.get('city_id');
  const districtRaw = url.searchParams.get('district_id');
  const regionRaw = url.searchParams.get('region_id');
  const categoryId = categoryRaw ? cleanId(categoryRaw) : null;
  const cityId = cityRaw ? cleanId(cityRaw) : null;
  // Relevance-only proximity hint (not a filter): same-city listings
  // win relevance ties. Folded into the cursor signature below.
  const nearCityRaw = url.searchParams.get('near_city_id');
  const nearCityId = nearCityRaw ? cleanId(nearCityRaw) : null;
  if (nearCityRaw && nearCityId === null) {
    return errorJson(400, 'filter_invalid', 'filter_invalid');
  }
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
  // Legacy client filter contract (web SearchAndMap + mobile
  // SearchScreen have always sent these; browse silently ignored
  // every one, so category/trust/photo filters returned the whole
  // country). All are country-fenced below and folded into the
  // cursor signature. Unknown category/subcategory/location slugs
  // match nothing (exact empty), never the unfiltered country.
  const boolParam = (name: string): boolean | 'invalid' => {
    const raw = url.searchParams.get(name);
    if (raw === null || raw === '' || raw === 'false' || raw === '0') return false;
    if (raw === 'true' || raw === '1') return true;
    return 'invalid';
  };
  const verifiedOnly = boolParam('verified_only');
  // S32a explicit trust filters (honest meanings, legacy
  // verified_only/min_trust kept): phone = proven number
  // (telegram_contact/sms_otp), seller = reviewed licence grant
  // (never identity), confirmed deals = >=1 deal both parties
  // confirmed on-platform in this country.
  const phoneVerifiedOnly = boolParam('phone_verified_only');
  const sellerVerifiedOnly = boolParam('seller_verified_only');
  const confirmedDealsOnly = boolParam('confirmed_deals_only');
  const hasRealPrice = boolParam('has_real_price');
  const photoOnly = boolParam('photo_only');
  const hasVideo = boolParam('has_video');
  // Facet counts are opt-in (?facets=1): four bounded aggregate
  // queries on the first page only, never on cursor/load-more pages.
  const facetsWanted = boolParam('facets');
  const conditionRaw = url.searchParams.get('condition') ?? '';
  const conditionFilter = conditionRaw === '' ? null
    : (['new', 'used', 'refurbished'].includes(conditionRaw)
      ? conditionRaw : 'invalid');
  const minTrustRaw = url.searchParams.get('min_trust') ?? '';
  const sellerTypeRaw = url.searchParams.get('seller_type') ?? '';
  const daysRaw = url.searchParams.get('days');
  const days = daysRaw === null || daysRaw === '' ? null
    : parseNonNegativeInt(daysRaw);
  const minRatingRaw = url.searchParams.get('min_rating');
  const minRating = minRatingRaw === null || minRatingRaw === '' ? null
    : Number(minRatingRaw);
  if (verifiedOnly === 'invalid' || phoneVerifiedOnly === 'invalid' ||
      sellerVerifiedOnly === 'invalid' ||
      confirmedDealsOnly === 'invalid' || hasRealPrice === 'invalid' ||
      photoOnly === 'invalid' || hasVideo === 'invalid' ||
      facetsWanted === 'invalid' || conditionFilter === 'invalid' ||
      (minTrustRaw !== '' && !['contact_verified', 'established', 'trusted']
        .includes(minTrustRaw)) ||
      (sellerTypeRaw !== '' && !['individual', 'trader']
        .includes(sellerTypeRaw)) ||
      (daysRaw !== null && daysRaw !== '' &&
        (days === null || days < 1 || days > 365)) ||
      (minRating !== null &&
        (!Number.isFinite(minRating) || minRating < 1 || minRating > 5))) {
    return errorJson(400, 'filter_invalid', 'filter_invalid');
  }
  const slugParam = (name: string): string | null | 'invalid' => {
    const raw = url.searchParams.get(name);
    if (raw === null || raw === '') return null;
    return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(raw) ? raw : 'invalid';
  };
  const categorySlug = slugParam('category');
  const subcategorySlug = slugParam('subcategory');
  const locationRaw = url.searchParams.get('location_id');
  const locationId = locationRaw ? cleanId(locationRaw) : null;
  if (categorySlug === 'invalid' || subcategorySlug === 'invalid' ||
      (locationRaw && locationId === null)) {
    return errorJson(400, 'filter_invalid', 'filter_invalid');
  }
  // cf[key]=a,b and cf[key][min|max]=n over attrs_json (flat custom
  // fields). Keys are regex-fenced before interpolation; every value
  // is bound. Bounded count/length so a filter flood cannot turn
  // browse into an unbounded json_extract scan.
  const cfFilters: { key: string; values?: string[]; min?: number; max?: number }[] = [];
  {
    const byKey = new Map<string, { key: string; values?: string[]; min?: number; max?: number }>();
    let seen = 0;
    for (const [rawKey, rawValue] of url.searchParams.entries()) {
      const m = /^cf\[([a-z0-9_]{1,64})\](?:\[(min|max)\])?$/.exec(rawKey);
      if (!m) continue;
      if (++seen > 24 || rawValue.length > 500) {
        return errorJson(400, 'filter_invalid', 'filter_invalid');
      }
      const entry = byKey.get(m[1]!) ?? { key: m[1]! };
      if (m[2]) {
        // Numeric bounds compare numerically; ISO date bounds
        // (event_date, delivery_date...) compare as text. A date
        // bound used to 400 the whole browse request.
        if (/^\d{4}-\d{2}-\d{2}$/.test(rawValue.trim())) {
          entry[m[2] as 'min' | 'max'] = rawValue.trim() as unknown as number;
        } else {
          const n = Number(rawValue);
          if (!Number.isFinite(n)) {
            return errorJson(400, 'filter_invalid', 'filter_invalid');
          }
          entry[m[2] as 'min' | 'max'] = n;
        }
      } else {
        const values = rawValue.split(',').map((v) => v.trim())
          .filter((v) => v !== '' && v.length <= 100).slice(0, 20);
        if (!values.length) {
          return errorJson(400, 'filter_invalid', 'filter_invalid');
        }
        entry.values = values;
      }
      byKey.set(m[1]!, entry);
    }
    cfFilters.push(...byKey.values());
  }
  // Category tree (S14): a parent category includes every descendant;
  // category+subcategory narrows to the subcategory branch instead of
  // the old impossible `category_id = parent AND category_id = child`
  // zero-result trap. A subcategory outside the chosen parent, or an
  // unknown slug/id in this country, matches nothing honestly.
  const subcategoryIdRaw = url.searchParams.get('subcategory_id');
  const subcategoryIdParam = subcategoryIdRaw
    ? cleanId(subcategoryIdRaw) : null;
  if (subcategoryIdRaw && subcategoryIdParam === null) {
    return errorJson(400, 'filter_invalid', 'filter_invalid');
  }
  type CategoryRef = { id: string; parent_id: string | null };
  const resolveCategory = async (
    slug: string | null, id: string | null,
  ): Promise<CategoryRef | null | ''> => {
    if (slug === null && id === null) return null;
    try {
      const row = await db.prepare(
        'SELECT id, parent_id FROM categories WHERE country_code = ? ' +
        'AND (slug = ? OR id = ?) LIMIT 1',
      ).bind(country, slug ?? '', id ?? slug ?? '')
        .first<CategoryRef>();
      return row && cleanId(row.id) !== null
        ? { id: row.id,
            parent_id: cleanId(row.parent_id) } : '';
    } catch { return ''; }
  };
  const categoryRef = await resolveCategory(categorySlug, categoryId);
  const subcategoryRef = await resolveCategory(
    subcategorySlug, subcategoryIdParam);
  let effectiveCategoryId: string | null = null;
  if (categoryRef === '' || subcategoryRef === '') {
    effectiveCategoryId = '';
  } else if (subcategoryRef !== null && categoryRef !== null) {
    // Subcategory must sit inside the chosen parent branch.
    let inside = subcategoryRef.id === categoryRef.id;
    let parentId = subcategoryRef.parent_id;
    for (let depth = 0; !inside && parentId && depth < 6; depth += 1) {
      if (parentId === categoryRef.id) { inside = true; break; }
      const up = await resolveCategory(null, parentId);
      parentId = up !== null && up !== '' ? up.parent_id : null;
    }
    effectiveCategoryId = inside ? subcategoryRef.id : '';
  } else if (subcategoryRef !== null) {
    effectiveCategoryId = subcategoryRef.id;
  } else if (categoryRef !== null) {
    effectiveCategoryId = categoryRef.id;
  }
  let locationOk = true;
  if (locationId !== null) {
    try {
      const row = await db.prepare(
        'SELECT id FROM locations WHERE id = ? AND country_code = ? LIMIT 1',
      ).bind(locationId, country).first<{ id: string }>();
      locationOk = !!row;
    } catch { locationOk = false; }
  }
  // Legacy slug/name location filters (city=/region=/district=, the
  // documented agent/legacy contract): resolve INSIDE this country
  // only. A foreign or unknown slug matches nothing (exact empty),
  // never silently widens to the whole country — previously these
  // params were ignored, so ?city=<foreign-city> returned every
  // listing in the chosen country as if it were that city's.
  const placeParam = (name: string): string | null | 'invalid' => {
    const raw = url.searchParams.get(name);
    if (raw === null || raw === '') return null;
    const v = raw.trim();
    return v.length >= 1 && v.length <= 120 &&
      !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(v)
      ? v : 'invalid';
  };
  const cityPlace = placeParam('city');
  const regionPlace = placeParam('region');
  const districtPlace = placeParam('district');
  if (cityPlace === 'invalid' || regionPlace === 'invalid' ||
      districtPlace === 'invalid') {
    return errorJson(400, 'filter_invalid', 'filter_invalid');
  }
  const resolvePlace = async (
    place: string | null, levels: string[],
  ): Promise<string | null | ''> => {
    if (place === null) return null;
    try {
      const marks = levels.map(() => '?').join(',');
      const row = await db.prepare(
        'SELECT id FROM locations WHERE country_code = ? AND is_active = 1 ' +
        `AND level IN (${marks}) AND (slug = ? OR id = ? OR name_ar = ? ` +
        'OR name_short_ar = ? OR name_en = ?) LIMIT 1',
      ).bind(country, ...levels, place, place, place, place, place)
        .first<{ id: string }>();
      return row && cleanId(row.id) !== null ? row.id : '';
    } catch { return ''; }
  };
  const mergePlace = (
    idParam: string | null, resolved: string | null | '',
  ): string | null => resolved === null ? idParam
    : resolved === '' || (idParam !== null && idParam !== resolved)
      ? '' : resolved;
  const effCityId = mergePlace(cityId,
    await resolvePlace(cityPlace, ['adm2']));
  const effRegionId = mergePlace(regionId,
    await resolvePlace(regionPlace, ['adm1']));
  const effDistrictId = mergePlace(districtId,
    await resolvePlace(districtPlace, ['adm3', 'city']));
  const trustSig = [
    verifiedOnly === true, phoneVerifiedOnly === true,
    sellerVerifiedOnly === true, confirmedDealsOnly === true,
    hasRealPrice === true, photoOnly === true,
    hasVideo === true, minTrustRaw, sellerTypeRaw, days, minRating,
    effectiveCategoryId, locationId, conditionFilter,
    cfFilters.map((f) => [f.key, f.values ?? null, f.min ?? null, f.max ?? null]),
  ];
  const synonymMap = q.trim() === '' ? null
    : await loadSynonymMap(db, country);
  const ftsRaw: unknown = q.trim() === '' ? null
    : expandedFtsQuery(q, { country, synonyms: synonymMap ?? undefined });
  if (ftsRaw !== null && (typeof ftsRaw !== 'string' || ftsRaw.length > 8192)) {
    return internalError();
  }
  let fts = ftsRaw as string | null;
  let fuzzyQuery: string | null = null;
  let relaxedQuery: string | null = null;
  const sort: BrowseSort | 'relevance' =
    explicitSort ?? (fts === null ? 'newest' : 'relevance');
  if (q.trim() !== '' && fts === null) {
    return json(
      {
        // The query expanded to nothing searchable, so the match set
        // is provably empty: exact 0, not an unknown/null total.
        items: [], country, country_code: country, limit, total: 0, next_cursor: null,
        page: offsetMode ? page : 1, total_approx: false, fuzzy: false,
        sort, ...pagingFields, source: 'd1',
        ...(facetsWanted === true ? { facets: {
          categories: [], cities: [], conditions: [],
          price: { total: 0, priced: 0, min_minor: null, max_minor: null },
        } } : {}),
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
    categoryId, effCityId, effDistrictId, effRegionId, minPrice, maxPrice, normalizeArabic(q), hideForViewer,
    sort, lat, lng, nearCityId, JSON.stringify(trustSig),
  ]);
  if (typeof sigRaw !== 'string' || sigRaw.length > 128) return internalError();
  const sig = sigRaw;
  const cursorRaw = offsetMode ? null : url.searchParams.get('cursor');
  const cursor = cursorRaw === null || cursorRaw.length > 512
    ? null : safeCursor(decodeCursor(cursorRaw, { kind, country, sig }));
  if (cursorRaw !== null && cursor === null) {
    return errorJson(400, 'invalid_cursor', 'invalid_cursor');
  }
  // Pre-tie relevance cursors cannot page the new tuple honestly
  // (they would skip/duplicate rows at equal BM25+boost): refuse
  // explicitly so the client restarts from page 1.
  if (sort === 'relevance' && cursor !== null &&
      cursor.tie === undefined) {
    return errorJson(400, 'invalid_cursor', 'invalid_cursor');
  }
  // fastest_response ranks a bounded pool in memory (medians are
  // computed on demand, backend parity), so it pages by page/skip
  // only. A cursor is refused explicitly, never silently mixed.
  if (sort === 'fastest_response' && cursorRaw !== null) {
    return errorJson(400, 'invalid_cursor', 'invalid_cursor');
  }
  if (cursor?.fq && fts !== null) {
    // Page 2+ of a fuzzy-corrected search pages the corrected set.
    const corrected: unknown = expandedFtsQuery(cursor.fq,
      { country, synonyms: synonymMap ?? undefined });
    if (typeof corrected !== 'string' || corrected.length > 8192) {
      return errorJson(400, 'invalid_cursor', 'invalid_cursor');
    }
    fts = corrected;
    fuzzyQuery = cursor.fq;
  }
  const now = Date.now();

  // Ordering tuple: relevance mode (BM25, earned-upgrade strength
  // DESC, sort_at DESC, id); other modes (earned-upgrade strength
  // DESC, primary, sort_at DESC, id). Only a live upgrade bought
  // with referral-
  // earned coins (boost_kind set by the spend path, boosted_until
  // in the future) ranks first, and it carries a visible
  // earned-upgrade badge (publicListing) until it expires — the
  // CASE is evaluated against `now`, so expiry ends the priority
  // immediately, not at the next cron sweep. Legacy markers
  // (boost_kind NULL) never rank.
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

  const boostedExpr =
    '(CASE WHEN l.boost_kind IS NOT NULL AND l.boosted_until > ? ' +
    'THEN MAX(COALESCE(l.boost_strength, 0), 1) ELSE 0 END)';
  // Relevance tie-break score (2026-12-31): after BM25 and the
  // earned-upgrade tiebreak, before recency. Bounded integer so it
  // can ride the keyset cursor: city proximity (same near_city 30,
  // else coordinate distance buckets 30/20/10) dominates seller
  // trust (licence 8 + proven phone 4 + verified email 2 + account
  // >=90d 1 = 15 max), which dominates popularity/quality buckets
  // (views + 5*favorites + 2*clicks; 6/4/2/1). Every input is a
  // column of the already country-fenced row/seller join -- no new
  // query, no cross-country signal, no paid input. Non-relevance
  // sorts keep the constant 0 and their exact old ordering.
  const relBinds: unknown[] = [];
  let relTieExpr = '0';
  if (sort === 'relevance') {
    const proxParts: string[] = [];
    if (nearCityId !== null) {
      proxParts.push('(CASE WHEN l.city_id = ? THEN 30 ELSE 0 END)');
      relBinds.push(nearCityId);
    }
    if (lat !== null && lng !== null) {
      const dist2 =
        '((l.lat - ?) * (l.lat - ?) + (l.lng - ?) * (l.lng - ?))';
      proxParts.push(
        `(CASE WHEN l.lat IS NULL OR l.lng IS NULL THEN 0 ` +
        `WHEN ${dist2} < 0.01 THEN 30 WHEN ${dist2} < 0.25 THEN 20 ` +
        `WHEN ${dist2} < 1 THEN 10 ELSE 0 END)`);
      for (let i = 0; i < 3; i += 1) relBinds.push(lat, lat, lng, lng);
    }
    // Scalar MAX needs >=2 args in SQLite (1-arg MAX is aggregate).
    const proximity = proxParts.length > 1
      ? `MAX(${proxParts.join(', ')})`
      : proxParts.length === 1 ? proxParts[0]! : '0';
    relBinds.push(now - 90 * 86_400_000);
    const trustCols = await trustColumns(db);
    const licenceTerm = trustCols.has('licence_verified_at')
      ? '(CASE WHEN u.licence_verified_at IS NOT NULL THEN 8 ELSE 0 END)'
      : '0';
    const phoneTerm = trustCols.has('phone_proof_method')
      ? "(CASE WHEN u.phone_verified_at IS NOT NULL AND " +
        "u.phone_proof_method IN ('telegram_contact', 'sms_otp') " +
        'THEN 4 ELSE 0 END)'
      : '0';
    relTieExpr =
      `(${proximity} + ${licenceTerm} + ${phoneTerm}` +
      ' + (CASE WHEN u.email_verified_at IS NOT NULL THEN 2 ELSE 0 END)' +
      ' + (CASE WHEN u.created_at <= ? THEN 1 ELSE 0 END)' +
      ' + (CASE WHEN (COALESCE(l.view_count, 0) + ' +
      '5 * COALESCE(l.favorite_count, 0) + ' +
      '2 * COALESCE(l.click_count, 0)) >= 1000 THEN 6 ' +
      'WHEN (COALESCE(l.view_count, 0) + ' +
      '5 * COALESCE(l.favorite_count, 0) + ' +
      '2 * COALESCE(l.click_count, 0)) >= 200 THEN 4 ' +
      'WHEN (COALESCE(l.view_count, 0) + ' +
      '5 * COALESCE(l.favorite_count, 0) + ' +
      '2 * COALESCE(l.click_count, 0)) >= 50 THEN 2 ' +
      'WHEN (COALESCE(l.view_count, 0) + ' +
      '5 * COALESCE(l.favorite_count, 0) + ' +
      '2 * COALESCE(l.click_count, 0)) >= 10 THEN 1 ELSE 0 END))';
  }
  const binds: unknown[] = [now, ...primaryBinds, ...relBinds];
  let sql: string;
  const selectCols =
    `${LISTING_COLUMNS}, ${boostedExpr} AS boost_live_strength, ` +
    `${primaryExpr} AS sort_key, ${relTieExpr} AS rel_tie`;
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
  // Facet segments: every filter append is recorded with its binds so
  // the facet aggregates below can replay the SAME country-fenced
  // predicate, each excluding only its own dimension (standard facet
  // semantics: category counts ignore the category filter, city
  // counts ignore the location filter, price stats ignore the price
  // bounds, condition counts ignore the condition filter). No second
  // hand-maintained filter list to drift from browse.
  const facetParts: { name: string; text: string; binds: unknown[] }[] = [];
  const addFilter = (name: string, text: string, ...fb: unknown[]): void => {
    sql += text;
    binds.push(...fb);
    facetParts.push({ name, text, binds: fb });
  };
  if (hideForViewer !== null) {
    // Hidden listings AND blocked sellers (either direction) leave
    // browse/search, matching trending/recommended; browse previously
    // honoured only hidden, so a blocked seller kept surfacing here.
    addFilter('viewer',
      ' AND NOT EXISTS (SELECT 1 FROM hidden_listings h ' +
      'WHERE h.user_id = ? AND h.listing_id = l.id AND h.country_code = ?) ' +
      'AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.country_code = ? ' +
      'AND ((b.blocker_id = ? AND b.blocked_id = l.seller_id) ' +
      'OR (b.blocker_id = l.seller_id AND b.blocked_id = ?)))',
      hideForViewer, country, country, hideForViewer, hideForViewer);
  }
  if (effectiveCategoryId !== null) {
    if (effectiveCategoryId === '') addFilter('category', ' AND 1 = 0');
    else {
      addFilter('category',
        ' AND l.category_id IN (WITH RECURSIVE tree(id) AS ' +
        '(SELECT ? UNION SELECT c.id FROM categories c ' +
        'JOIN tree ON c.parent_id = tree.id WHERE c.country_code = ?) ' +
        'SELECT id FROM tree)',
        effectiveCategoryId, country);
    }
  }
  // city_id is the adm2 city on every listing (district listings carry
  // the same city_id), so a city filter matches the city and all its
  // districts. district_id/region_id narrow inside the country
  // predicate above (country-first, never a cross-country filter).
  if (effCityId !== null) {
    if (effCityId === '') addFilter('location', ' AND 1 = 0');
    else addFilter('location', ' AND l.city_id = ?', effCityId);
  }
  if (effDistrictId !== null) {
    if (effDistrictId === '') addFilter('location', ' AND 1 = 0');
    else addFilter('location', ' AND l.district_id = ?', effDistrictId);
  }
  if (effRegionId !== null) {
    if (effRegionId === '') addFilter('location', ' AND 1 = 0');
    else addFilter('location', ' AND l.region_id = ?', effRegionId);
  }
  if (minPrice !== null) addFilter('price', ' AND l.price_minor >= ?', minPrice);
  if (maxPrice !== null) addFilter('price', ' AND l.price_minor <= ?', maxPrice);
  if (conditionFilter !== null && conditionFilter !== 'invalid') {
    addFilter('condition',
      ` AND (${CONDITION_BUCKET_EXPR}) = ?`, conditionFilter);
  }
  // Legacy client filters (see parsing above); category tree filter
  // is applied with the canonical filters above.
  if (locationId !== null) {
    if (!locationOk) addFilter('location', ' AND 1 = 0');
    else {
      addFilter('location',
        ' AND (l.city_id = ? OR l.district_id = ? OR l.region_id = ?)',
        locationId, locationId, locationId);
    }
  }
  if (days !== null) {
    addFilter('other', ' AND l.sort_at >= ?', now - days * 86_400_000);
  }
  if (verifiedOnly === true || sellerVerifiedOnly === true) {
    // Identity badge legally blocked (S09): licence grant only.
    addFilter('other', ' AND u.licence_verified_at IS NOT NULL');
  }
  if (confirmedDealsOnly === true) {
    addFilter('other',
      ' AND EXISTS (SELECT 1 FROM deal_confirmations dc ' +
      'WHERE dc.seller_id = l.seller_id AND dc.country_code = ? ' +
      "AND dc.status = 'confirmed')",
      country);
  }
  // min_trust mirrors trust-truth tiers: contact = proven phone,
  // established = proven phone + email and account >= 90 days,
  // trusted = reviewed licence grant (identity legally blocked).
  const phoneProven = "u.phone_verified_at IS NOT NULL AND " +
    "u.phone_proof_method IN ('telegram_contact', 'sms_otp')";
  if (phoneVerifiedOnly === true) addFilter('other', ' AND ' + phoneProven);
  if (minTrustRaw === 'contact_verified') {
    addFilter('other', ' AND ' + phoneProven);
  } else if (minTrustRaw === 'established') {
    addFilter('other', ' AND ' + phoneProven +
      ' AND u.email_verified_at IS NOT NULL AND u.created_at <= ?',
      now - 90 * 86_400_000);
  } else if (minTrustRaw === 'trusted') {
    addFilter('other', ' AND u.licence_verified_at IS NOT NULL');
  }
  if (hasRealPrice === true) {
    addFilter('other',
      " AND l.price_minor > 0 AND l.price_type IN ('fixed', 'negotiable')");
  }
  if (photoOnly === true) {
    addFilter('other',
      ' AND EXISTS (SELECT 1 FROM media_assets ma' +
      ' WHERE ma.listing_id = l.id AND ma.country_code = ?' +
      " AND ma.kind = 'image' AND ma.status = 'ready'" +
      ' AND ma.deleted_at IS NULL)',
      country);
  }
  if (hasVideo === true) {
    addFilter('other',
      ' AND EXISTS (SELECT 1 FROM media_assets ma' +
      ' WHERE ma.listing_id = l.id AND ma.country_code = ?' +
      " AND ma.kind = 'video' AND ma.status = 'ready'" +
      ' AND ma.deleted_at IS NULL)',
      country);
  }
  if (minRating !== null) {
    addFilter('other',
      ' AND EXISTS (SELECT 1 FROM deal_ratings sr' +
      ' WHERE sr.subject_id = l.seller_id AND sr.country_code = ?' +
      " AND sr.status = 'revealed' GROUP BY sr.subject_id" +
      ' HAVING AVG(sr.stars) >= ?)',
      country, minRating);
  }
  if (sellerTypeRaw !== '') {
    // Full sellerTypeBasis mirror (listings.mjs, the detail-page
    // classification): declared + declared_licence + account +
    // configured storefront + active-volume >= 10. Filter and badge
    // must never disagree about who is a trader. Binds in textual
    // order: storefront country, volume country, volume now.
    const declaredValues =
      "('dealer','trader','business','store','showroom','company'," +
      "'\u0645\u0639\u0631\u0636','\u062a\u0627\u062c\u0631')";
    const attr = (key: string) =>
      `LOWER(TRIM(COALESCE(json_extract(l.attrs_json, '$.${key}'), '')))`;
    const profile = (key: string) =>
      `LOWER(TRIM(COALESCE(json_extract(u.profile_json, '$.${key}'), '')))`;
    const traderExpr =
      `(${attr('seller_type')} IN ${declaredValues}` +
      ` OR ${attr('listed_by')} IN ('agent','developer')` +
      ` OR (${attr('post_type')} <> 'seeker' AND (` +
      `${attr('employer_type')} IN` +
      " ('company','recruitment_agency','government','startup')" +
      ` OR ${attr('company_name')} <> ''))` +
      ` OR ${attr('agent_license')} <> ''` +
      ` OR ${attr('trakheesi_permit')} <> ''` +
      ` OR ${profile('account_type')} IN ${declaredValues}` +
      ` OR ${profile('seller_type')} IN ${declaredValues}` +
      ` OR ${profile('type')} IN ${declaredValues}` +
      ' OR EXISTS (SELECT 1 FROM user_storefronts us' +
      ' WHERE us.user_id = l.seller_id AND us.country_code = ?' +
      " AND TRIM(us.store_name) <> '' AND (" +
      " TRIM(us.store_description) <> ''" +
      " OR TRIM(COALESCE(us.store_logo, '')) <> ''" +
      " OR TRIM(COALESCE(us.store_cover, '')) <> ''" +
      ' OR EXISTS (SELECT 1 FROM json_tree(us.business_hours_json) jt' +
      " WHERE jt.type IN ('text','integer','real')" +
      " AND TRIM(CAST(jt.value AS TEXT)) NOT IN ('', '0'))))" +
      ' OR (SELECT COUNT(*) FROM listings lv' +
      ' WHERE lv.seller_id = l.seller_id AND lv.country_code = ?' +
      " AND lv.status = 'active' AND lv.deleted_at IS NULL" +
      ' AND (lv.expires_at IS NULL OR lv.expires_at > ?)) >= 10)';
    addFilter('other', sellerTypeRaw === 'trader'
      ? ` AND ${traderExpr}` : ` AND NOT ${traderExpr}`,
      country, country, now);
  }
  for (const f of cfFilters) {
    // Taxonomy single-source matching (union of both slices): the
    // filter sends the stable value_key posting stored; stored
    // listings may still carry a legacy Arabic label, a case
    // variant ('Other'/'128GB'), a boolean (stored JSON true ->
    // CAST '1'; absent counts as false, e.g. negotiable is only
    // stored when true), a multi array (features/amenities:
    // membership, never whole-JSON equality), or the legacy field
    // name (make/car_brand for brand). Expand each wanted value to
    // every stored form meaning the same choice -- the same
    // customFieldMatchValues law saved-search matching uses -- and
    // match scalar or array membership, case-insensitively.
    // Expansion and key count are capped so a filter flood cannot
    // exceed D1's bound-parameter budget.
    const keys = equivalentFieldKeys(f.key)
      .filter((k) => /^[a-z0-9_]{1,64}$/.test(k)).slice(0, 6);
    if (f.values) {
      const expanded = new Set<string>();
      let wantsFalse = false;
      for (const v of f.values) {
        for (const m of customFieldMatchValues(f.key, v)) {
          expanded.add(String(m).toLowerCase());
        }
        const lower = v.trim().toLowerCase();
        if (lower === 'true' || lower === '1') {
          expanded.add('true'); expanded.add('1');
        }
        if (lower === 'false' || lower === '0') {
          expanded.add('false'); expanded.add('0');
          wantsFalse = true;
        }
        if (['other', '\u0623\u062e\u0631\u0649', '\u0622\u062e\u0631']
            .includes(lower)) {
          expanded.add('other');
          expanded.add('\u0623\u062e\u0631\u0649');
          expanded.add('\u0622\u062e\u0631');
        }
      }
      const matchValues = [...expanded].slice(0, 60);
      // ONE bound parameter per filter, however many values/keys:
      // the wanted set rides as a JSON array expanded by
      // json_each(?). The old per-value IN lists bound
      // values x keys x 2 (the exact-values fallback alone hit
      // 20 x 6 x 2 = 240), blowing D1's 100-parameter ceiling for
      // the whole browse statement once several cf filters combine.
      const parts: string[] = [];
      const nullParts: string[] = [];
      for (const k of keys) {
        const expr = `json_extract(l.attrs_json, '$.${k}')`;
        parts.push(
          `(LOWER(CAST(${expr} AS TEXT)) = mv.value OR EXISTS ` +
          `(SELECT 1 FROM json_each(CASE WHEN ` +
          `json_type(l.attrs_json, '$.${k}') = 'array' ` +
          `THEN ${expr} ELSE '[]' END) je ` +
          'WHERE LOWER(CAST(je.value AS TEXT)) = mv.value))');
        if (wantsFalse) nullParts.push(`${expr} IS NULL`);
      }
      addFilter('other',
        ' AND (EXISTS (SELECT 1 FROM json_each(?) mv WHERE ' +
        `${parts.join(' OR ')})` +
        (nullParts.length ? ` OR ${nullParts.join(' OR ')}` : '') + ')',
        JSON.stringify(matchValues));
    }
    if (f.min !== undefined || f.max !== undefined) {
      // Numeric bounds compare numerically; ISO date bounds
      // (event_date, delivery_date...) arrive as text and compare
      // as text. Min and max must hold on the SAME stored key
      // (canonical or one legacy alias), never split across keys.
      // Bounds bind once (2 parameters) in a subquery every key
      // reads, instead of once per key (up to 6 keys x 2 bounds
      // per filter against D1's 100-parameter ceiling).
      const parts: string[] = [];
      for (const k of keys) {
        const conds: string[] = [];
        for (const bound of ['min', 'max'] as const) {
          const v = f[bound] as number | string | undefined;
          if (v === undefined) continue;
          const op = bound === 'min' ? '>=' : '<=';
          const cast = typeof v === 'string' ? 'TEXT' : 'REAL';
          conds.push(
            `CAST(json_extract(l.attrs_json, '$.${k}') AS ${cast})` +
            ` ${op} b.${bound === 'min' ? 'mn' : 'mx'}`);
        }
        parts.push(`(${conds.join(' AND ')})`);
      }
      addFilter('other',
        ' AND EXISTS (SELECT 1 FROM ' +
        '(SELECT ? AS mn, ? AS mx) b WHERE ' +
        `${parts.join(' OR ')})`,
        (f.min ?? null) as number | string | null,
        (f.max ?? null) as number | string | null);
    }
  }
  if (cursor !== null) {
    // Keyset predicate over the full ordering tuple. Each fragment is
    // emitted with fresh binds in textual order.
    // Relevance mode: BM25 first, earned upgrade tiebreak only.
    const boostPart = { expr: boostedExpr, dir: 'DESC' as const,
      value: cursor.boost ?? 0, exprBinds: [now] as unknown[] };
    const primaryPart = { expr: primaryExpr, dir: primaryDir,
      value: cursor.key, exprBinds: primaryBinds };
    const tiePart = { expr: relTieExpr, dir: 'DESC' as const,
      value: cursor.tie ?? 0, exprBinds: relBinds };
    const tuple: { expr: string; dir: 'ASC' | 'DESC'; value: unknown; exprBinds: unknown[] }[] = [
      ...(sort === 'relevance'
        ? [primaryPart, boostPart, tiePart] : [boostPart, primaryPart]),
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
  const fastest = sort === 'fastest_response';
  const pageLimit = fastest ? RESPONDER_POOL_LIMIT : limit + 1;
  const useOffset = offsetMode && !fastest;
  // S33b capacity: ordering by the boost CASE first defeats every
  // browse index -- SQLite scans all active listings of the country
  // and temp-b-tree sorts them (measured locally at 20k active:
  // 44.5ms/run vs 0.78ms/run, identical ids; docs/capacity-layers-
  // s33b.md). Live-boosted rows are the tiny earned-coins set, so
  // merge two bounded branches instead: boosted rows via
  // idx_listings_boosted, the rest in index order, each branch
  // limited to the page window, outer sort over <=2 windows. The
  // ordering tuple and cursor predicate are unchanged, so pages
  // are identical. FTS relevance keeps the single query (BM25 is
  // the first key and the match set bounds the sort). The union
  // duplicates binds, so it only applies while the composed
  // statement stays within D1's documented 100 bound parameters;
  // wider filter/cursor shapes keep the original query.
  const branchLimit = pageLimit + (useOffset ? skip : 0);
  const composedBinds = (binds.length + 2) * 2 + 1 + (useOffset ? 1 : 0);
  if (fts === null && sort !== 'relevance' && composedBinds <= 100) {
    const live = '(l.boost_kind IS NOT NULL AND l.boosted_until > ?)';
    const tie = hasSortAtTiebreak ? ', l.sort_at DESC' : '';
    const outerTie = hasSortAtTiebreak ? ', sort_at DESC' : '';
    const boostedBranch =
      `${sql} AND ${live} ORDER BY boost_live_strength DESC, ` +
      `sort_key ${primaryDir}${tie}, l.id ${idDir} LIMIT ?`;
    const plainBranch =
      `${sql} AND NOT ${live} ORDER BY sort_key ${primaryDir}` +
      `${tie}, l.id ${idDir} LIMIT ?`;
    sql = 'SELECT * FROM (' +
      `SELECT * FROM (${boostedBranch}) UNION ALL ` +
      `SELECT * FROM (${plainBranch})) ` +
      `ORDER BY boost_live_strength DESC, sort_key ${primaryDir}` +
      `${outerTie}, id ${idDir} LIMIT ?` +
      (useOffset ? ' OFFSET ?' : '');
    const branchBinds = [...binds, now, branchLimit];
    binds.length = 0;
    binds.push(...branchBinds, ...branchBinds, pageLimit);
    if (useOffset) binds.push(skip);
  } else {
    sql += sort === 'relevance'
      ? ` ORDER BY sort_key ${primaryDir}, boost_live_strength DESC` +
        ', rel_tie DESC, l.sort_at DESC' + `, l.id ${idDir} LIMIT ?`
      : ` ORDER BY boost_live_strength DESC, sort_key ${primaryDir}` +
        (hasSortAtTiebreak ? ', l.sort_at DESC' : '') +
        `, l.id ${idDir} LIMIT ?`;
    binds.push(pageLimit);
    if (useOffset) {
      sql += ' OFFSET ?';
      binds.push(skip);
    }
  }
  let { results } = await db.prepare(sql).bind(...binds).all<ListingJoinRow>();
  // Defense in depth: drop any foreign/malformed row a query/cache bug
  // produced; one bad row never kills the page.
  const scopeRows = (rows: unknown) => safeRows<ListingJoinRow>(
    filterCountryRows<ListingJoinRow>(safeRows(rows), country))
    .filter((row) => listingRowSane(row) && row.country_code === country);
  let scoped = scopeRows(results);
  // Model-family relaxation: zero results for "iphone 15 pro max"
  // retries "iphone 15 pro", then "iphone 15" (same country-fenced
  // query, labelled relaxed_query, cursor pages the relaxed set via
  // fq). Exact results always win; relaxation never widens a
  // non-empty page and never invents terms.
  if (fts !== null && fuzzyQuery === null && cursor === null &&
      skip === 0 && scoped.length === 0 && q.trim() !== '') {
    try {
      for (const relaxed of relaxedModelQueries(q)) {
        const relaxedFts: unknown = expandedFtsQuery(relaxed,
          { country, synonyms: synonymMap ?? undefined });
        if (typeof relaxedFts !== 'string' ||
            relaxedFts.length > 8192) continue;
        const ftsBindIndex = primaryBinds.length + relBinds.length + 4;
        if (binds[ftsBindIndex] !== fts) break;
        const retryBinds = [...binds];
        retryBinds[ftsBindIndex] = relaxedFts;
        const retry = await db.prepare(sql).bind(...retryBinds)
          .all<ListingJoinRow>();
        const retryScoped = scopeRows(retry?.results);
        if (retryScoped.length > 0) {
          results = retry.results;
          scoped = retryScoped;
          relaxedQuery = relaxed;
          fuzzyQuery = relaxed;
          break;
        }
      }
    } catch { /* relaxation is best-effort; empty stays honest */ }
  }
  // Fuzzy / did-you-mean (S14): only on a zero-result first page.
  // Candidates come from the FTS vocabulary prefix range + country
  // synonym keys, ranked by edit distance, and a correction is used
  // only after the SAME country-fenced query returns rows for it --
  // a term existing only in another market is never suggested.
  if (fts !== null && fuzzyQuery === null && cursor === null &&
      skip === 0 && scoped.length === 0 && q.trim() !== '') {
    try {
      const toks = tokenize(q).slice(0, 8);
      const synonymKeys = synonymMap ? [...synonymMap.keys()] : [];
      let attempts = 0;
      outer: for (let i = 0; i < toks.length; i += 1) {
        const token = toks[i]!;
        if (token.length < 3 || /^\d+$/.test(token)) continue;
        let vocab: { term: string; doc: number }[] = [];
        try {
          const found = await db.prepare(
            'SELECT term, doc FROM listings_fts_vocab ' +
            'WHERE term >= ? AND term < ? LIMIT 5000',
          ).bind(token[0], token[0] + '\uffff')
            .all<{ term: string; doc: number }>();
          vocab = safeRows<{ term: string; doc: number }>(found?.results)
            .filter((r) => typeof r.term === 'string');
        } catch { /* pre-0059: synonym keys still correct */ }
        const candidates = fuzzyCandidates(
          token, [...vocab, ...synonymKeys], 3);
        for (const candidate of candidates) {
          if (++attempts > 6) break outer;
          const corrected = toks.map((t, j) =>
            j === i ? candidate.term : t).join(' ');
          const correctedFts: unknown = expandedFtsQuery(corrected,
            { country, synonyms: synonymMap ?? undefined });
          if (typeof correctedFts !== 'string' ||
              correctedFts.length > 8192) continue;
          const ftsBindIndex = primaryBinds.length + relBinds.length + 4;
          if (binds[ftsBindIndex] !== fts) break outer;
          const retryBinds = [...binds];
          retryBinds[ftsBindIndex] = correctedFts;
          const retry = await db.prepare(sql).bind(...retryBinds)
            .all<ListingJoinRow>();
          const retryScoped = scopeRows(retry?.results);
          if (retryScoped.length > 0) {
            results = retry.results;
            scoped = retryScoped;
            fuzzyQuery = corrected;
            break outer;
          }
        }
      }
    } catch { /* fuzzy is best-effort; exact empty stays honest */ }
  }
  let pageRows = scoped.slice(0, limit);
  let poolTotal: number | null = null;
  // Exact total without a COUNT(*) when it is provable from this page:
  // first page (no cursor, skip 0) and the limit+1 probe came back
  // with at most `limit` rows, so the whole match set was fetched and
  // scoped.length IS the total (empty market => explicit 0, not null).
  // Any deeper page or a full probe keeps total null/approx: counting
  // there would cost a scan per browse at scale.
  if (!fastest && cursor === null && skip === 0 &&
      safeRows(results).length <= limit) {
    poolTotal = scoped.length;
  }
  if (fastest) {
    const medians = await sellerResponseMedians(
      db, country, scoped.map((row) => row.seller_id));
    const ranked = rankFastestResponse(scoped, medians);
    poolTotal = ranked.length;
    pageRows = ranked.slice(skip, skip + limit);
  }
  await stampDemoFlags(db, pageRows, country);
  // S20 real impressions: served in browse results, deduped per
  // viewer/listing/UTC-day, own listings excluded. Fail-soft
  // (pre-0065 table absent) and never blocks the page.
  try {
    const viewerSeed = hideForViewer
      ? `user:${hideForViewer}`
      : `anon:${request.headers.get('cf-connecting-ip') ?? ''}|${(request.headers.get('user-agent') ?? '').slice(0, 200)}`;
    const digest = await crypto.subtle.digest(
      'SHA-256', new TextEncoder().encode(viewerSeed));
    const viewerKey = [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, '0')).join('');
    const day = new Date(now).toISOString().slice(0, 10);
    // Buffered aggregate counter (see flushImpressionBuffer): no
    // per-listing write in the browse path at all; the flush is
    // one upsert per distinct listing per window.
    const buf = impressionBuffer(db);
    for (const row of pageRows.slice(0, 60)) {
      if (hideForViewer !== null && row.seller_id === hideForViewer) {
        continue;
      }
      const seenKey = `${viewerKey}|${row.id}|${day}`;
      if (buf.seen.has(seenKey)) continue;
      buf.seen.add(seenKey);
      if (buf.pending.length === 0) buf.oldestAt = now;
      buf.pending.push({ country, listingId: row.id,
        sellerId: row.seller_id, viewerKey, day, createdAt: now });
    }
    if (buf.seen.size > 200_000) buf.seen.clear();
    if (buf.pending.length >= IMPRESSION_FLUSH_MAX
        || (buf.pending.length > 0
          && now - buf.oldestAt >= IMPRESSION_FLUSH_MS)) {
      await flushImpressionBuffer(db);
    }
  } catch { /* impressions are analytics, never a browse failure */ }
  const last = pageRows[pageRows.length - 1];
  const nextCursor =
    !fastest && !offsetMode && scoped.length > limit && last
      ? safeEncodeCursor({
          kind,
          country,
          sig,
          key: finiteNum(last.sort_key) ?? 0,
          id: last.id,
          boost: typeof last.boost_live_strength === 'number' &&
            Number.isInteger(last.boost_live_strength)
            ? Math.max(0, Math.min(10, last.boost_live_strength)) : 0,
          ...(hasSortAtTiebreak ? { sort: finiteNum(last.sort_at) ?? 0 } : {}),
          ...(sort === 'relevance'
            ? { tie: typeof last.rel_tie === 'number' &&
                Number.isInteger(last.rel_tie)
                ? Math.max(0, Math.min(999, last.rel_tie)) : 0 }
            : {}),
          ...(fuzzyQuery ? { fq: fuzzyQuery } : {}),
        })
      : null;
  const items = pageRows.flatMap((row) => {
    try {
      // publicListing stamps is_boosted/badge from the live
      // earned upgrade (boost_kind + boosted_until > now).
      return [publicListing(row) as unknown as Record<string, unknown>];
    } catch { return []; }
  });
  // Full cards (perf/UX audit 2026-12-30): browse/search previously
  // shipped publicListing alone -- no images, category or city names
  // -- so web/mobile grids rendered text covers while similar/
  // favorites (attachFullCards) showed photos. Two batched queries
  // for the whole page, same helper, fail-soft to the projection.
  try {
    const { attachFullCards } = await import('./s15-engagement.ts');
    await attachFullCards(env, db, country, items);
  } catch { /* cards still carry the public projection */ }
  // Opt-in slim card payload (?view=card): grids drop the duplicated
  // attrs object, full description and non-cover image URLs.
  const viewItems = url.searchParams.get('view') === 'card'
    ? items.map((item) => slimCardListing(item)) : items;
  // Facet counts (opt-in, first page only): exactly four bounded
  // aggregate queries replaying the recorded filter segments, each
  // excluding only its own dimension. Category/city group on the
  // indexed public category/city columns; the FTS match (final,
  // post fuzzy/relaxed correction) fences text searches. A failure
  // or an over-wide bind list yields facets:null (honest unknown),
  // never fabricated zeros and never a failed browse.
  let facets: Record<string, unknown> | null = null;
  if (facetsWanted === true && cursor === null && skip === 0 && !fastest) {
    try {
      const fromBase = fts === null
        ? 'FROM listings l JOIN users u ON u.id = l.seller_id '
        : 'FROM listings_fts JOIN listings l ' +
          'ON l.id = listings_fts.listing_id ' +
          'JOIN users u ON u.id = l.seller_id ';
      const whereBase = PUBLIC_PREDICATE + (fts === null ? ''
        : ' AND listings_fts.country_code = ? AND listings_fts MATCH ?');
      const baseBinds: unknown[] = fts === null
        ? [country, now] : [country, now, country, fts];
      const facetQuery = (
        select: string, join: string, exclude: string, tail: string,
      ): { sql: string; binds: unknown[] } => {
        const parts = facetParts.filter((part) => part.name !== exclude);
        return {
          sql: `SELECT ${select} ${fromBase}${join}WHERE ${whereBase}` +
            parts.map((part) => part.text).join('') + tail,
          binds: [...baseBinds, ...parts.flatMap((part) => part.binds)],
        };
      };
      const queries = [
        facetQuery(
          'l.category_id AS id, c.slug AS slug, c.name_ar AS name_ar, ' +
          'c.name_en AS name_en, c.parent_id AS parent_id, COUNT(*) AS n',
          'JOIN categories c ON c.id = l.category_id ' +
          'AND c.country_code = l.country_code ',
          'category',
          ' GROUP BY l.category_id ORDER BY n DESC, c.slug ASC LIMIT 24'),
        facetQuery(
          'l.city_id AS id, loc.slug AS slug, loc.name_ar AS name_ar, ' +
          'loc.name_en AS name_en, COUNT(*) AS n',
          'JOIN locations loc ON loc.id = l.city_id ' +
          'AND loc.country_code = l.country_code ',
          'location',
          ' GROUP BY l.city_id ORDER BY n DESC, loc.slug ASC LIMIT 24'),
        facetQuery(
          `(${CONDITION_BUCKET_EXPR}) AS value, COUNT(*) AS n`,
          '', 'condition',
          ` AND (${CONDITION_BUCKET_EXPR}) IS NOT NULL` +
          ` GROUP BY (${CONDITION_BUCKET_EXPR}) ORDER BY n DESC LIMIT 3`),
        facetQuery(
          'COUNT(*) AS total, ' +
          'SUM(CASE WHEN l.price_minor > 0 THEN 1 ELSE 0 END) AS priced, ' +
          'MIN(CASE WHEN l.price_minor > 0 THEN l.price_minor END) ' +
          'AS min_minor, ' +
          'MAX(CASE WHEN l.price_minor > 0 THEN l.price_minor END) ' +
          'AS max_minor',
          '', 'price', ''),
      ];
      // 60s in-isolate facet cache (see facetCache above): public
      // variant unless this viewer actually has hidden/blocked rows.
      let facetKey: string | null = null;
      // Default scoped: only a proven public variant may use the
      // shared edge tier (see readFacetEdge above).
      let facetViewerScoped = true;
      let facetPerDb = facetCache.get(db);
      if (!facetPerDb) { facetPerDb = new Map(); facetCache.set(db, facetPerDb); }
      try {
        const viewerScoped = hideForViewer !== null
          && await viewerHasExclusions(db, country, hideForViewer);
        facetViewerScoped = viewerScoped;
        const rawKey = JSON.stringify([country, fts,
          viewerScoped ? hideForViewer : null,
          facetParts.filter((part) => part.name !== 'viewer')
            .map((part) => [part.name, part.text, part.binds])]);
        facetKey = rawKey.length <= 4096 ? rawKey : null;
      } catch { facetKey = null; }
      let facetHit = facetKey ? facetPerDb.get(facetKey) : undefined;
      if (facetKey && !facetViewerScoped
          && !(facetHit
            && Date.now() - facetHit.storedAt <= FACET_CACHE_TTL_MS)) {
        // Cold isolate (or expired in-isolate entry): the shared
        // edge tier may still hold this public variant. A fresh
        // edge entry skips the scan entirely; a stale one feeds
        // the stale-while-revalidate path below.
        const edgeHit = await readFacetEdge(url.origin, facetKey);
        if (edgeHit && (!facetHit
            || edgeHit.storedAt > facetHit.storedAt)) {
          facetHit = edgeHit;
          evictOldest(facetPerDb, FACET_CACHE_MAX);
          facetPerDb.set(facetKey, edgeHit);
        }
      }
      if (facetHit
          && Date.now() - facetHit.storedAt <= FACET_CACHE_TTL_MS) {
        facets = facetHit.facets;
        // LRU touch: hot keys survive eviction.
        if (facetKey) {
          facetPerDb.delete(facetKey);
          facetPerDb.set(facetKey, facetHit);
        }
      } else if (queries.every((query) => query.binds.length <= 96)) {
        // D1 caps bound parameters at 100; a filter flood that wide
        // keeps its browse page and honestly gets no facets.
        const countOf = (v: unknown): number =>
          typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
        const nameOf = (v: unknown): string =>
          typeof v === 'string' ? v.slice(0, 120) : '';
        const slugOf = (v: unknown): string =>
          typeof v === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(v)
            ? v : '';
        const minorOf = (v: unknown): number | null =>
          typeof v === 'number' && Number.isSafeInteger(v) && v > 0
            ? v : null;
        const named = (rows: unknown) =>
          safeRows<Record<string, unknown>>(
            (rows as { results?: unknown })?.results)
            .filter((row) => cleanId(row.id) !== null &&
              slugOf(row.slug) !== '' && countOf(row.n) > 0)
            .slice(0, 24)
            .map((row) => ({
              id: row.id, slug: slugOf(row.slug),
              name_ar: nameOf(row.name_ar), name_en: nameOf(row.name_en),
              ...(cleanId(row.parent_id) !== null
                ? { parent_id: row.parent_id } : {}),
              count: countOf(row.n),
            }));
        const computeFacets = async (
        ): Promise<Record<string, unknown> | null> => {
          // Cold-cache scan cut (post-746 audit): when NO category /
          // location / condition / price filter is active, all four
          // facet predicates are identical, so ONE grouped scan
          // (category x city x condition, LEFT JOINs so orphan
          // category/city rows still count toward condition/price
          // exactly as the four-query form did) rolls up to the same
          // four facets in-isolate. Any dimension filter present ->
          // the original four queries, each excluding its own
          // dimension. Combo rows are capped; past the cap the
          // four-query form runs instead of a truncated rollup.
          const dimensionFiltered = facetParts.some((part) =>
            ['category', 'location', 'condition', 'price']
              .includes(part.name));
          if (!dimensionFiltered) {
            const partsSql = facetParts.map((part) => part.text).join('');
            const combined = await db.prepare(
              'SELECT l.category_id AS cat_id, c.slug AS cat_slug, ' +
              'c.name_ar AS cat_name_ar, c.name_en AS cat_name_en, ' +
              'c.parent_id AS cat_parent_id, l.city_id AS city_id, ' +
              'loc.slug AS city_slug, loc.name_ar AS city_name_ar, ' +
              'loc.name_en AS city_name_en, ' +
              `(${CONDITION_BUCKET_EXPR}) AS cond, COUNT(*) AS n, ` +
              'SUM(CASE WHEN l.price_minor > 0 THEN 1 ELSE 0 END) ' +
              'AS priced, MIN(CASE WHEN l.price_minor > 0 ' +
              'THEN l.price_minor END) AS min_minor, ' +
              'MAX(CASE WHEN l.price_minor > 0 THEN l.price_minor END) ' +
              `AS max_minor ${fromBase}` +
              'LEFT JOIN categories c ON c.id = l.category_id ' +
              'AND c.country_code = l.country_code ' +
              'LEFT JOIN locations loc ON loc.id = l.city_id ' +
              `AND loc.country_code = l.country_code WHERE ${whereBase}` +
              partsSql +
              ' GROUP BY l.category_id, l.city_id, cond LIMIT 5001',
            ).bind(...baseBinds,
              ...facetParts.flatMap((part) => part.binds))
              .all<Record<string, unknown>>();
            const rows = safeRows<Record<string, unknown>>(
              (combined as { results?: unknown })?.results);
            if (rows.length <= 5000) {
              type NamedAcc = { id: unknown; slug: string;
                name_ar: string; name_en: string;
                parent_id?: unknown; count: number };
              const cats = new Map<string, NamedAcc>();
              const cities = new Map<string, NamedAcc>();
              const conds = new Map<string, number>();
              let total = 0; let priced = 0;
              let minMinor: number | null = null;
              let maxMinor: number | null = null;
              const addNamed = (map: Map<string, NamedAcc>,
                id: unknown, slug: unknown, nameAr: unknown,
                nameEn: unknown, parentId: unknown, n: number) => {
                if (cleanId(id) === null || slugOf(slug) === '') return;
                const key = String(id);
                const hit = map.get(key);
                if (hit) { hit.count += n; return; }
                map.set(key, { id, slug: slugOf(slug),
                  name_ar: nameOf(nameAr), name_en: nameOf(nameEn),
                  ...(cleanId(parentId) !== null
                    ? { parent_id: parentId } : {}), count: n });
              };
              for (const row of rows) {
                const n = countOf(row.n);
                if (n === 0) continue;
                total += n;
                priced += countOf(row.priced);
                const mn = minorOf(row.min_minor);
                const mx = minorOf(row.max_minor);
                if (mn !== null && (minMinor === null || mn < minMinor)) {
                  minMinor = mn;
                }
                if (mx !== null && (maxMinor === null || mx > maxMinor)) {
                  maxMinor = mx;
                }
                addNamed(cats, row.cat_id, row.cat_slug,
                  row.cat_name_ar, row.cat_name_en, row.cat_parent_id, n);
                addNamed(cities, row.city_id, row.city_slug,
                  row.city_name_ar, row.city_name_en, null, n);
                if (['new', 'used', 'refurbished']
                    .includes(row.cond as string)) {
                  conds.set(row.cond as string,
                    (conds.get(row.cond as string) ?? 0) + n);
                }
              }
              const topNamed = (map: Map<string, NamedAcc>) =>
                [...map.values()]
                  .sort((x, y) => y.count - x.count
                    || x.slug.localeCompare(y.slug))
                  .slice(0, 24);
              return {
                categories: topNamed(cats),
                cities: topNamed(cities),
                conditions: [...conds.entries()]
                  .map(([value, count]) => ({ value, count }))
                  .sort((x, y) => y.count - x.count
                    || x.value.localeCompare(y.value))
                  .slice(0, 3),
                price: { total, priced,
                  min_minor: minMinor, max_minor: maxMinor },
              };
            }
          }
          const results = await Promise.all(queries.map((query) =>
            db.prepare(query.sql).bind(...query.binds)
              .all<Record<string, unknown>>()));
          const priceRow = safeRows<Record<string, unknown>>(
            (results[3] as { results?: unknown })?.results)[0] ?? {};
          return {
            categories: named(results[0]),
            cities: named(results[1]),
            conditions: safeRows<Record<string, unknown>>(
              (results[2] as { results?: unknown })?.results)
              .filter((row) => ['new', 'used', 'refurbished']
                .includes(row.value as string) && countOf(row.n) > 0)
              .map((row) => ({ value: row.value, count: countOf(row.n) })),
            price: {
              total: countOf(priceRow.total),
              priced: countOf(priceRow.priced),
              min_minor: minorOf(priceRow.min_minor),
              max_minor: minorOf(priceRow.max_minor),
            },
          };
        };
        const storeFacets = (value: Record<string, unknown> | null) => {
          if (facetKey && value) {
            evictOldest(facetPerDb, FACET_CACHE_MAX);
            facetPerDb.set(facetKey,
              { storedAt: Date.now(), facets: value });
            if (!facetViewerScoped) {
              void writeFacetEdge(url.origin, facetKey, value);
            }
          }
        };
        if (facetKey) {
          let inflightPerDb = facetInflight.get(db);
          if (!inflightPerDb) {
            inflightPerDb = new Map();
            facetInflight.set(db, inflightPerDb);
          }
          let pending = inflightPerDb.get(facetKey);
          if (!pending) {
            pending = computeFacets().finally(() => {
              inflightPerDb.delete(facetKey as string);
            });
            inflightPerDb.set(facetKey, pending);
          }
          const stale = facetHit
            && Date.now() - facetHit.storedAt <= FACET_STALE_MS
            ? facetHit.facets : null;
          if (stale) {
            // Serve stale now; refresh in the background. No
            // waitUntil reaches this handler, so completion rides
            // the isolate staying warm -- if it is evicted first,
            // the next request simply re-triggers the refresh
            // while still serving stale inside the window.
            facets = stale;
            void pending.then(storeFacets).catch(() => {});
          } else {
            facets = await pending;
            storeFacets(facets);
          }
        } else {
          facets = await computeFacets();
        }
      }
    } catch { facets = null; }
  }
  return json(
    {
      items: viewItems,
      country,
      country_code: country,
      limit,
      // Exact when provable (fastest_response pool, or an exhausted
      // first page -- see poolTotal above); otherwise count skipped
      // under cursor/offset paging (scale).
      total: poolTotal,
      // null total = approximate/unknown, and FTS expansion here is
      // never the legacy fuzzy fallback, so fuzzy stays honestly false.
      total_approx: poolTotal === null,
      fuzzy: fuzzyQuery !== null && relaxedQuery === null,
      did_you_mean: relaxedQuery === null ? fuzzyQuery : null,
      relaxed_query: relaxedQuery,
      page: offsetMode ? page : 1,
      next_cursor: nextCursor,
      sort,
      ...pagingFields,
      source: 'd1',
      ...(facetsWanted === true ? { facets } : {}),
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
      `SELECT ${LISTING_COLUMNS}, l.moderation_reason, l.moderated_at, ` +
        'u.display_name AS seller_name, ' +
        'u.profile_json AS seller_profile_json, ' +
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
  // Auction state rides the detail payload (S04): panels read
  // listing.auction_state instead of guessing from custom_fields.
  const auctionState = await auctionStateForListing(db, row.id, country, now);
  const auctionArchived = auctionState !== null
    && ['ended', 'sold', 'cancelled'].includes(
      auctionState.status as string)
    && ['sold', 'expired'].includes(row.status);
  const publiclyVisible =
    ((row.status === 'active'
      && (row.expires_at === null || row.expires_at > now))
      || auctionArchived) &&
    row.seller_status === 'active' && (row.seller_deleted_at ?? null) === null;
  let preview = false;
  if (!publiclyVisible) {
    const actor = await optionalActor(request, env);
    // Staff preview is own-country only (same fence as the
    // price-history preview): a foreign moderator/admin gets the
    // same 404 as any guest for a non-public listing.
    const canPreview =
      actor !== null &&
      (actor.user.id === row.seller_id ||
        (actor.user.country_code === country &&
          (actor.user.role === 'moderator' ||
            actor.user.role === 'admin')));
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

  // Detail join keys (matrix 2026-12-25, remaining 13 keys/route):
  // every value comes from its real D1 source via the pure ports in
  // listings.mjs; a failed/absent join yields the backend honest
  // null, never a fabricated block. The last 3 keys
  // (price_percentile, identifiers,
  // saved_search_alerts_dispatched_at) read migration 0037 columns
  // in their own optional query: pre-0037 D1 answers null / {} /
  // null -- no snapshot, record or dispatch ever existed there, so
  // those are the honest values, not unknowns.
  const pub = publicListing(row);
  const detailAttrs = isPlainObj(pub?.attrs)
    ? pub.attrs as Record<string, unknown> : {};
  const optFirst = async <T,>(sql: string, binds: unknown[]):
    Promise<T | null> => {
    try {
      const found: unknown = await db.prepare(sql)
        .bind(...binds).first();
      return isPlainObj(found) ? found as T : null;
    } catch { return null; }
  };
  const [vacation, storefront, activeRow, deal, renewRow, stamps,
    trustRow, rejectionRow] =
    await Promise.all([
      optFirst<{ active: number; ends_at: number | null;
        message: string }>(
        'SELECT active, ends_at, message FROM user_vacation_modes ' +
        'WHERE user_id = ? AND country_code = ?',
        [row.seller_id, country]),
      optFirst<Record<string, unknown>>(
        'SELECT store_name, store_description, store_logo, ' +
        'store_cover, business_hours_json FROM user_storefronts ' +
        'WHERE user_id = ? AND country_code = ?',
        [row.seller_id, country]),
      optFirst<{ n: number }>(
        'SELECT COUNT(*) n FROM listings WHERE seller_id = ? ' +
        "AND country_code = ? AND status = 'active' " +
        'AND deleted_at IS NULL ' +
        'AND (expires_at IS NULL OR expires_at > ?)',
        [row.seller_id, country, now]),
      row.status === 'sold'
        ? optFirst<Record<string, unknown>>(
          'SELECT seller_id, buyer_id, final_price_minor, ' +
          'currency_code, status, consent_json, confirmed_at ' +
          'FROM deal_confirmations WHERE listing_id = ? ' +
          "AND country_code = ? AND status = 'confirmed'",
          [row.id, country])
        : Promise.resolve(null),
      // Migration 0036 columns: pre-migration D1 answers nulls
      // (unknown), never a fabricated 0/stamp.
      optFirst<{ renew_count: number | null;
        price_updated_at: number | null }>(
        'SELECT renew_count, price_updated_at FROM listings ' +
        'WHERE id = ? AND country_code = ?', [row.id, country]),
      // 0020 stamps in their own optional read: a pre-0020 D1 (or a
      // partial test harness) still serves detail with honest
      // missing levels instead of 500ing the whole page.
      optFirst<Record<string, unknown>>(
        'SELECT l.is_demo, u.phone_verified_at, u.email_verified_at, ' +
        'u.identity_verified_at, u.licence_verified_at ' +
        'FROM listings l JOIN users u ON u.id = l.seller_id ' +
        'WHERE l.id = ? AND l.country_code = ?', [row.id, country]),
      // Migration 0037 columns, optional like 0036 above.
      optFirst<{ price_percentile_json: string | null;
        identifiers_json: string | null;
        saved_search_alerts_dispatched_at: number | null }>(
        'SELECT price_percentile_json, identifiers_json, ' +
        'saved_search_alerts_dispatched_at FROM listings ' +
        'WHERE id = ? AND country_code = ?', [row.id, country]),
      // Migration 0051 separate rejection columns, optional:
      // pre-0051 detail falls back to moderation_reason.
      optFirst<{ rejection_reason_code: unknown;
        rejection_reason_note: unknown }>(
        'SELECT rejection_reason_code, rejection_reason_note ' +
        'FROM listings WHERE id = ? AND country_code = ?',
        [row.id, country]),
    ]);
  let carFile: Record<string, unknown> | null = null;
  const carFileId = cleanId(detailAttrs.car_file_id);
  if (carFileId !== null) {
    const car = await optFirst<Record<string, unknown>>(
      'SELECT id, brand, model, trim, year, mileage_km, ' +
      'documents_json FROM user_cars WHERE id = ? ' +
      'AND user_id = ? AND country_code = ? AND deleted_at IS NULL',
      [carFileId, row.seller_id, country]);
    if (car && car.id === carFileId) {
      let records: unknown[] = [];
      try {
        const found = await db.prepare(
          'SELECT kind, record_date, severity FROM user_car_records ' +
          'WHERE car_id = ? AND user_id = ? AND country_code = ? ' +
          'ORDER BY record_date DESC, id DESC LIMIT 500',
        ).bind(carFileId, row.seller_id, country).all();
        records = safeRows(found?.results).filter(isPlainObj);
      } catch { records = []; }
      carFile = carFileSummary(car, records, now) as
        Record<string, unknown> | null;
    }
  }
  const basis = sellerTypeBasis(detailAttrs, {
    profile_json: row.seller_profile_json ?? null,
    storefront: storefront ?? {},
  }, safeCount(activeRow?.n));
  const condition = conditionBlock(detailAttrs,
    typeof row.category_slug === 'string' ? row.category_slug : null);
  // If the stamps read failed entirely, the shared guard decides:
  // only pre-0020 fails open, a transient failure labels the page
  // sample instead of presenting a possible sample as real.
  const demoFlag = stamps
    ? (stamps.is_demo === 1 ? 1 : 0)
    : (await isDemoListing(db, country, row.id) ? 1 : 0);
  const detailKeys: Record<string, unknown> = {
    // Sample-listing badge: detail stamps already read is_demo
    // (0020); emit it so web/mobile label the page and disable
    // contact/offer/bid instead of presenting a sample as real.
    is_demo: demoFlag,
    availability_confirmed_at: isoOrNull(row.availability_confirmed_at),
    confirmed_available_at: confirmedAvailableAt({
      status: row.status, expires_at: row.expires_at,
      availability_confirmed_at: row.availability_confirmed_at ?? null,
      is_demo: demoFlag,
    }, now),
    seller_vacation: sellerVacationBlock(vacation, now),
    seller_verification: sellerVerificationBlock({
      phone_verified_at: stamps?.phone_verified_at ?? null,
      email_verified_at: stamps?.email_verified_at ?? null,
      identity_verified_at: stamps?.identity_verified_at ?? null,
      licence_verified_at: stamps?.licence_verified_at ?? null,
    }),
    confirmed_sold_price: confirmedSoldPrice(deal),
    car_file: carFile,
    // Backend classification replaces the declared attr on detail
    // (seller_filters.classify_seller_type); basis rides along.
    seller_type: basis.length ? 'trader' : 'individual',
    seller_type_basis: basis,
    renew_count: typeof renewRow?.renew_count === 'number' &&
      Number.isFinite(renewRow.renew_count)
      ? Math.max(0, Math.trunc(renewRow.renew_count)) : null,
    price_updated_at: isoOrNull(renewRow?.price_updated_at),
    price_percentile: parsePricePercentileSnapshot(
      trustRow?.price_percentile_json ?? null),
    identifiers: publicIdentifiers(
      trustRow?.identifiers_json ?? null),
    saved_search_alerts_dispatched_at: isoOrNull(
      trustRow?.saved_search_alerts_dispatched_at),
    // Backend attaches condition_block only when items exist.
    ...(condition.items.length ? { condition_block: condition } : {}),
  };
  return json(
    {
      ...pub,
      ...detailKeys,
      // Seller proof lane (2026-12-29): a rejected/hidden seller must
      // see WHY, not only the status. Owner/moderator preview only;
      // the public payload never carries moderation internals.
      ...(preview ? {
        moderation_reason: typeof row.moderation_reason === 'string'
          && row.moderation_reason.length <= 500
          ? row.moderation_reason : null,
        // Separate code/note for the seller (0051 columns win,
        // moderation_reason fallback) -- additive keys, same
        // names my-listings already returns.
        ...rejectionView({
          status: row.status,
          moderationReason: row.moderation_reason,
          code: rejectionRow?.rejection_reason_code,
          note: rejectionRow?.rejection_reason_note,
        }),
        moderated_at: isoOrNull(
          typeof row.moderated_at === 'number' ? row.moderated_at : null),
      } : {}),
      images,
      videos,
      image_count: images.length,
      ...(auctionState ? {
        auction_state: auctionState,
        is_auction: true,
        listing_format: 'auction',
      } : {}),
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
  categorySlug: string | null;
  parentSlug: string | null;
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
    categorySlug: null,
    parentSlug: null,
  });
  const category = await db
    .prepare(
      'SELECT id, slug, parent_id FROM categories WHERE id = ? AND country_code = ? AND is_active = 1',
    )
    .bind(categoryId, country)
    .first<{ id: string; slug: string; parent_id: string | null }>();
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
  let parentSlug: string | null = null;
  if (category.parent_id) {
    const parent = await db.prepare(
      'SELECT slug FROM categories WHERE id = ? AND country_code = ?',
    ).bind(category.parent_id, country).first<{ slug: string }>()
      .catch(() => null);
    parentSlug = typeof parent?.slug === 'string' ? parent.slug : null;
  }
  return {
    error: null, regionId, districtId,
    categorySlug: typeof category.slug === 'string' ? category.slug : null,
    parentSlug,
  };
}

/** Site-controls write gate (post-765 audit): a paused country
 *  accepts no new listing writes and an admin-disabled category
 *  refuses posting — both controls were stored but never read.
 *  One bounded admin_controls query; storage failure fails open
 *  (legacy law). Drafts are exempt at the call sites. */
async function siteControlWriteGate(
  db: D1Database, country: string,
  slugs: Array<string | null>,
  opts: { checkCatalog: boolean },
): Promise<Response | null> {
  const { catalog, paused } = await readWriteGateControls(db, country);
  if (paused.has(country)) {
    return errorJson(403, 'country_paused', 'country_paused', { country });
  }
  if (opts.checkCatalog && catalog) {
    const disabled = new Set(
      Array.isArray(catalog.disabled)
        ? catalog.disabled.filter((k): k is string => typeof k === 'string')
        : []);
    if (slugs.some((slug) => slug !== null && disabled.has(slug))) {
      return errorJson(422, 'category_disabled', 'category_disabled',
        { country });
    }
  }
  return null;
}


/** S30 regulated-category gate (U-078): publishing (anything beyond
 *  draft) in a regulated category is blocked honestly while the
 *  platform is not compliant -- Saudi real estate until REGA
 *  registration/linkage + Nafath advertiser verification + lawyer
 *  sign-off exist and the owner plants the compliance flag, plus a
 *  declared ad-licence number on the listing (declared, never
 *  displayed as official verification). Fail closed: an unreadable
 *  category row blocks publication rather than waving it through. */
export async function regulatedGateError(
  env: Env, db: D1Database, country: string, categoryId: string,
  attrs: Record<string, unknown>,
): Promise<Response | null> {
  let cat: { slug: string; parent_slug: string | null } | null = null;
  try {
    cat = await db.prepare(
      'SELECT c.slug AS slug, p.slug AS parent_slug FROM categories c ' +
      'LEFT JOIN categories p ON p.id = c.parent_id ' +
      'AND p.country_code = c.country_code ' +
      'WHERE c.id = ? AND c.country_code = ?',
    ).bind(categoryId, country)
      .first<{ slug: string; parent_slug: string | null }>();
  } catch { cat = null; }
  if (!cat || typeof cat.slug !== 'string') {
    return errorJson(503, 'regulated_gate_unavailable',
      'regulated_gate_unavailable', { country });
  }
  const decision = regulatedGateDecision({
    country, categorySlug: cat.slug, parentSlug: cat.parent_slug,
    attrs, env: env as unknown as Record<string, unknown>,
  });
  if (!decision.blocked) return null;
  return errorJson(403, decision.code ?? 'regulated_category_blocked',
    decision.code ?? 'regulated_category_blocked', {
      country, category: cat.slug, missing: decision.missing,
      licence_declared_not_verified: decision.licence_declared,
    });
}

function parseAttrsJson(raw: unknown): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(
      typeof raw === 'string' ? raw : '{}');
    return isPlainObj(parsed) ? parsed : {};
  } catch { return {}; }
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


// --- Trust snapshot writers (migration 0037) ----------------------
// Comparable-price snapshot: backend _comparable_prices ladder
// adapted to D1 (no subcategory column, so city_category ->
// country_category, the backend no-subcategory ladder), per-seller
// cap 3, 500-row newest sample, 8-sample honesty gate inside
// pricePercentileBlock. Subject must be a real local asking price
// (backend _subject_price_comparable: > 1 unit, not free/on_request/
// auction, country currency -- create/edit already fence currency).
// Fail-open to null like _compute_listing_risk_safe: a snapshot
// failure never blocks publish and never fabricates a block.
async function computePricePercentileJson(
  db: D1Database,
  input: { country: string; categoryId: string; cityId: string;
    priceMinor: number | null; priceType: string;
    currencyCode: string; excludeId: string | null; now: number },
): Promise<string | null> {
  try {
    if (input.priceMinor === null || input.priceMinor <= 100 ||
        !['fixed', 'negotiable'].includes(input.priceType)) return null;
    const scopes: Array<[string, boolean]> = [
      ['city_category', true], ['country_category', false],
    ];
    for (const [scope, cityScoped] of scopes) {
      const base =
        'SELECT l.seller_id, l.price_minor FROM listings l ' +
        'JOIN users u ON u.id = l.seller_id ' +
        'WHERE l.country_code = ? AND l.category_id = ? ' +
        (cityScoped ? 'AND l.city_id = ? ' : '') +
        "AND l.status = 'active' AND l.deleted_at IS NULL " +
        'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
        'AND l.price_minor > 100 AND l.price_minor <= 100000000000000 ' +
        'AND l.currency_code = ? ' +
        "AND l.price_type IN ('fixed', 'negotiable') " +
        "AND u.status = 'active' AND u.deleted_at IS NULL " +
        (input.excludeId ? 'AND l.id <> ? ' : '');
      const binds: unknown[] = [input.country, input.categoryId];
      if (cityScoped) binds.push(input.cityId);
      binds.push(input.now, input.currencyCode);
      if (input.excludeId) binds.push(input.excludeId);
      const tail = 'ORDER BY l.created_at DESC, l.id DESC LIMIT 500';
      let rows: Array<{ seller_id: string; price_minor: number }> = [];
      try {
        // is_demo (0020) excluded where the column exists; a
        // pre-0020 D1 has no demo marking to exclude.
        const found = await db.prepare(
          base + 'AND l.is_demo = 0 ' + tail).bind(...binds)
          .all<{ seller_id: string; price_minor: number }>();
        rows = safeRows(found?.results);
      } catch (err) {
        // Only pre-0020 may drop the demo exclusion; a transient
        // failure must not let samples move the percentile.
        if (!isMissingDemoColumn(err)) return null;
        const found = await db.prepare(base + tail).bind(...binds)
          .all<{ seller_id: string; price_minor: number }>();
        rows = safeRows(found?.results);
      }
      const perSeller = new Map<string, number>();
      const prices: number[] = [];
      for (const row of rows) {
        if (!isPlainObj(row) || typeof row.seller_id !== 'string' ||
            typeof row.price_minor !== 'number' ||
            !Number.isFinite(row.price_minor)) continue;
        const seen = perSeller.get(row.seller_id) ?? 0;
        if (seen >= 3) continue;
        perSeller.set(row.seller_id, seen + 1);
        prices.push(minorToMajor(row.price_minor,
          input.currencyCode) ?? 0);
      }
      if (prices.length >= 8) {
        const block = pricePercentileBlock(
          minorToMajor(input.priceMinor, input.currencyCode) ?? 0,
          prices, scope,
          new Date(input.now).toISOString());
        return block ? JSON.stringify(block) : null;
      }
    }
    return null;
  } catch { return null; }
}

async function identifierHash(kind: string, normalized: string):
  Promise<string> {
  // trust_core.identifier_hash: domain-prefixed SHA-256 hex.
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`alhrajplus-${kind}-v1:${normalized}`));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}

interface IdentifierOutcome {
  error: Response | null;
  // null = no identifier input supplied (keep stored records);
  // otherwise the full replacement records object ({} = cleared).
  records: Record<string, unknown> | null;
  attrs: Record<string, unknown>;
}

// Backend _identifier_updates adapted: top-level imei/vin replace,
// explicit null clears (edit), a fresh full VIN in attrs.vin is
// validated + rewritten masked, an already-masked attrs.vin is not
// a new declaration. A supplied-but-invalid identifier is a 422,
// never silently dropped. Privacy root fix beyond backend: a full
// attrs.imei (backend custom_fields had no such field; workers
// attrs ride the public payload verbatim) is treated as the
// declaration and removed, never stored or served in full.
async function extractIdentifiers(
  body: Record<string, unknown>,
  rawAttrs: Record<string, unknown>,
  existing: Record<string, unknown>,
  partial: boolean,
): Promise<IdentifierOutcome> {
  const attrs = { ...rawAttrs };
  const records: Record<string, unknown> = partial ? { ...existing } : {};
  let changed = !partial;
  const fail = (code: string): IdentifierOutcome => ({
    error: errorJson(422, code, code), records: null, attrs,
  });
  const declare = async (kind: 'imei' | 'vin', raw: unknown):
    Promise<Response | null> => {
    const normalized = kind === 'imei'
      ? normalizeImei(raw) : normalizeVin(raw);
    if (!normalized) return errorJson(422, `${kind}_invalid`,
      `${kind}_invalid`);
    records[kind] = identifierRecord(
      kind, normalized, await identifierHash(kind, normalized));
    changed = true;
    return null;
  };
  for (const kind of ['imei', 'vin'] as const) {
    const raw = body[kind];
    if (raw === undefined) continue;
    if (raw === null) {
      if (partial) { delete records[kind]; changed = true; }
      continue;
    }
    if (typeof raw !== 'string' || raw.length > 64) {
      return fail(`${kind}_invalid`);
    }
    if (raw.trim() === '') continue;
    const error = await declare(kind, raw);
    if (error) return { error, records: null, attrs };
    if (kind === 'vin') attrs.vin = maskVin(normalizeVin(raw)!);
  }
  if (body.vin === undefined && typeof attrs.vin === 'string' &&
      attrs.vin.trim() !== '' && !attrs.vin.includes('\u2022')) {
    const error = await declare('vin', attrs.vin);
    if (error) return { error, records: null, attrs };
    attrs.vin = maskVin(normalizeVin(attrs.vin)!);
  }
  if (typeof attrs.imei === 'string' && attrs.imei.trim() !== '') {
    if (body.imei === undefined) {
      const error = await declare('imei', attrs.imei);
      if (error) return { error, records: null, attrs };
    }
    delete attrs.imei;
  }
  return { error: null, records: changed ? records : null, attrs };
}

async function storedIdentifiers(
  db: D1Database, id: string, country: string,
): Promise<Record<string, unknown>> {
  try {
    const row: unknown = await db.prepare(
      'SELECT identifiers_json FROM listings ' +
      'WHERE id = ? AND country_code = ?').bind(id, country).first();
    if (isPlainObj(row) && typeof row.identifiers_json === 'string') {
      const parsed: unknown = JSON.parse(row.identifiers_json);
      if (isPlainObj(parsed)) return parsed;
    }
  } catch { /* pre-0037: no records exist */ }
  return {};
}


// Duplicate-identifier risk signal (backend
// _duplicate_identifier_signal + trust_core weight 50 in the full
// compute_risk): same IMEI/VIN hash declared on ANOTHER seller's
// listing in the same country, excluding deleted/rejected/demo and
// banned sellers; on edit only an earlier-created other listing
// counts (subject_created_at law, so the first declarer is never
// flagged by a later copy). Signal only: workers stores the
// boolean (0038) for admin review; it feeds the full
// compute_risk derivation below (watch-2027) as one required
// signal. Fail-open null
// (not observed) like _compute_listing_risk_safe; no identifiers
// declared is an observed 0. Hash only is compared; the full
// IMEI/VIN and the other listing id never leave this function.
async function duplicateIdentifierSignal(
  db: D1Database,
  records: Record<string, unknown> | null,
  input: { country: string; sellerId: string;
    excludeId: string | null; subjectCreatedAt: number | null },
): Promise<number | null> {
  const hashes: Array<[string, string]> = [];
  if (records) {
    for (const kind of ['imei', 'vin']) {
      const rec = records[kind];
      if (isPlainObj(rec) && typeof rec.hash === 'string' &&
          /^[0-9a-f]{64}$/.test(rec.hash)) hashes.push([kind, rec.hash]);
    }
  }
  if (!hashes.length) return 0;
  try {
    for (const [kind, hash] of hashes) {
      const base =
        'SELECT l.created_at FROM listings l ' +
        'JOIN users u ON u.id = l.seller_id ' +
        'WHERE l.country_code = ? AND l.seller_id <> ? ' +
        "AND l.status NOT IN ('deleted', 'rejected') " +
        'AND l.deleted_at IS NULL ' +
        "AND u.status = 'active' AND u.deleted_at IS NULL " +
        (input.excludeId ? 'AND l.id <> ? ' : '') +
        `AND json_extract(l.identifiers_json, '$.${kind}.hash') = ? `;
      const binds: unknown[] = [input.country, input.sellerId];
      if (input.excludeId) binds.push(input.excludeId);
      binds.push(hash);
      let rows: Array<{ created_at: unknown }> = [];
      try {
        const found = await db.prepare(
          base + 'AND l.is_demo = 0 LIMIT 50').bind(...binds)
          .all<{ created_at: unknown }>();
        rows = safeRows(found?.results);
      } catch (err) {
        if (!isMissingDemoColumn(err)) return null;
        const found = await db.prepare(base + 'LIMIT 50')
          .bind(...binds).all<{ created_at: unknown }>();
        rows = safeRows(found?.results);
      }
      for (const row of rows) {
        if (!isPlainObj(row)) continue;
        if (input.subjectCreatedAt === null) return 1;
        if (typeof row.created_at === 'number' &&
            Number.isFinite(row.created_at) &&
            row.created_at < input.subjectCreatedAt) return 1;
      }
    }
    return 0;
  } catch { return null; }
}

// Observed risk signals (trust_core.compute_risk inputs that
// workers can genuinely observe at create/edit; stored as one
// JSON object in 0039 risk_signals_json, admin-only):
// - contact_in_description: backend _contact_in_description --
//   the phone_spam / offsite_contact patterns from
//   detect_moderation_flags, exact (Arabic cues unicode-escaped).
// - repeated_identical_count: own active/paused listings with the
//   same normalized title in the same country, newest 100,
//   subject excluded (backend _own_rows law).
// - price_ratio: price / comparable median, only when the
//   percentile snapshot cleared its 8-sample gate (backend:
//   no sample -> no price signal, key absent here).
// - new_account_high_value: backend law exact -- high-value
//   category (trust_core.HIGH_VALUE_CATEGORIES) and (account
//   younger than NEW_ACCOUNT_DAYS=7 days OR zero prior approved
//   listings in the country). Workers category slug IS the
//   backend category key (seed generator: slug = taxonomy key,
//   subcategory = child row), so the mapping is the seeded row
//   itself, never a guessed table. Prior-approved maps to
//   statuses that passed review (active/paused/sold/expired/
//   hidden, not deleted); the subject counts on edit, as in
//   backend _prior (no exclusion there).
// - missing_defect_disclosure: disclosure_required(category
//   slug, subcategory slug or attrs.subcategory, attrs.post_type)
//   and no valid defects_declaration in attrs (detail law).
// - duplicate_photo_other_seller / reused_photo_within_listing
//   (watch-1957, 0040 content_sha256): exact SHA-256 equality
//   over the subject listing's ready image media. Backend law
//   adapted: same country only, other seller only (own reuse
//   never penalized), dead rows never accuse (deleted/removed/
//   rejected other listings excluded; sold/expired stay),
//   first-come (only EARLIER other listings count on edit).
//   Deviation: backend also matches url_hash; workers observes
//   exact bytes, perceptual dHash near-duplicates (0044,
//   device-computed, Hamming <= 6 via LSH bands; media without
//   a dHash stays a documented miss, never a fabricated match)
//   plus
//   (watch-2357) exact platform-URL identity: a draft URL
//   resolving to a ready media row without content_sha256
//   (pre-0040/fail-open) still identifies that row by r2_key,
//   the normalized-URL identity backend url_fingerprint
//   hashes, so an attached other/own listing is observed
//   true per-signal. A false still needs the complete-hash
//   gate (missing bytes could match elsewhere). External/
//   gone-row/thumb URLs keep a null hash entry but their
//   normalized-URL fingerprint (0043 store, written at
//   create/draft-publish/edit) can still observe true
//   per-signal, and a repeated normalized URL observes
//   reused-within true (backend url_hash law); no store
//   match stays unobserved, never a fabricated false. A
//   resized/recompressed copy matches only when both sides
//   carry a dHash (0044); otherwise a documented miss, never
//   a fabricated match. same_seller_photo_reuse rides the
//   same gate (backend _duplicate_photo_signal: reported,
//   never penalized; dead own rows excluded; first-come
//   filter is other-seller only, so a later own listing
//   still counts). Emitted only under a complete gate:
//   attached media (edit/draft-publish; create has no media
//   attached yet) where EVERY ready image carries a hash, or
//   a risk-preview draft (watch-2227) where every one of the
//   first 6 non-empty image URLs resolves on the configured
//   platform media base to a ready hashed media row -- the
//   honest workers subset of backend draft URL fingerprint-
//   ing (server.py 8188-8213/8614-8691; external URLs stay
//   unobserved, resolved rows also yield their dHash). Empty draft
//   images observe all-false, exactly like backend
//   fingerprints=[]. A partial set could fabricate a
//   false, so the keys stay absent then.
// Fail-open per signal like _compute_listing_risk_safe: a
// failed read omits its key, and the score derivation below
// then stores NULL (not derived) instead of scoring a
// partial set.
const HIGH_VALUE_CATEGORIES = new Set([
  'cars', 'realestate', 'phones', 'electronics', 'equipment',
  'business',
]);
const NEW_ACCOUNT_MS = 7 * 86_400_000;
const CONTACT_PHONE_RE =
  /(?:\+?\d[\s\-\u200f.\u00a0]?){10,}/;
const CONTACT_OFFSITE_RE = new RegExp(
  '(whatsapp|\\u0648\\u0627\\u062a\\u0633\\s*\\u0627\\u0628' +
  '|\\u0648\\u0627\\u062a\\u0633\\u0627\\u0628' +
  '|\\u062a\\u064a\\u0644\\u064a\\u062c\\u0631\\u0627\\u0645' +
  '|telegram|\\u0633\\u064a\\u062c\\u0646\\u0627\\u0644|signal)' +
  '\\s*[:\\-]?\\s*\\+?\\d', 'i');
// Backend url_fingerprint (trust_core 367-375): SHA-256 of
// the normalized URL (query/fragment/trailing slash dropped).
function normalizeDraftUrl(raw: string): string {
  return (raw.trim().split('?')[0] ?? '').split('#')[0]
    ?.replace(/\/+$/, '') ?? '';
}
async function urlFingerprintHex(normalized: string):
  Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(normalized));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}
// 0043 store write: direct create inserts; draft-publish
// and edit replace the set when images are supplied
// (backend _risk_storage_fields replaces media_hashes on
// every create/edit computation, so a removed photo must
// stop accusing; absent images keep the stored set).
// Backend stores fingerprints for the first 10 images
// (_MEDIA_HASH_MAX_IMAGES). Fail-open: a pre-0043 D1 has no
// table and publishing must never fail for bookkeeping.
async function storeListingUrlHashes(
  db: D1Database, country: string, listingId: string,
  images: unknown, now: number, replace = false,
): Promise<void> {
  try {
    if (replace) {
      await db.prepare(
        'DELETE FROM listing_media_url_hashes ' +
        'WHERE country_code = ? AND listing_id = ?',
      ).bind(country, listingId).run();
    }
    const urls = Array.isArray(images)
      ? images.filter((u): u is string =>
          typeof u === 'string' && u.trim().length > 0)
        .slice(0, 10)
      : [];
    const seen = new Set<string>();
    for (const raw of urls) {
      const hash = await urlFingerprintHex(
        normalizeDraftUrl(raw));
      if (seen.has(hash)) continue;
      seen.add(hash);
      await db.prepare(
        'INSERT OR IGNORE INTO listing_media_url_hashes ' +
        '(country_code, url_hash, listing_id, created_at) ' +
        'VALUES (?, ?, ?, ?)',
      ).bind(country, hash, listingId, now).run();
    }
  } catch { /* pre-0043/unobserved: never fail the create */ }
}
async function computeRiskSignalsJson(
  db: D1Database,
  input: { country: string; sellerId: string;
    excludeId: string | null; title: string; description: string;
    priceMinor: number | null; percentileJson: string | null;
    categoryId: string | null;
    attrs: Record<string, unknown>;
    draftImages?: unknown; draftMediaBase?: string | null },
): Promise<string> {
  const signals: Record<string, unknown> = {
    contact_in_description:
      CONTACT_PHONE_RE.test(input.description) ||
      CONTACT_OFFSITE_RE.test(input.description),
  };
  // S08-A deterministic content scan (content-flags.mjs): the
  // ONE flag producer for direct create, edit and draft-publish
  // (groupa reaches this same gate via riskSignalsJsonForPublish).
  // Country banned_words + built-in seed + external_link /
  // bank_request / offsite_contact over title AND description.
  // Result rides the admin-only signals JSON into
  // riskStorageFields -> riskHoldDecision, which stores the
  // flags and holds pending_review; content_checked=false
  // (banned_words unreadable/overflowed) keeps auto-approve
  // fail-closed even when AI is clean. Never throws: a failed
  // scan is unchecked, never a fabricated clean.
  try {
    const content = await scanListingContent(db, {
      country: input.country, title: input.title,
      description: input.description,
    });
    signals.content_flags = content.flags;
    signals.content_checked = content.checked;
  } catch {
    signals.content_flags = [];
    signals.content_checked = false;
  }
  try {
    const normTitle = input.title.trim().toLowerCase()
      .split(/\s+/).filter(Boolean).join(' ');
    if (!normTitle) {
      signals.repeated_identical_count = 0;
    } else {
      const found = await db.prepare(
        'SELECT title FROM listings WHERE seller_id = ? ' +
        'AND country_code = ? ' +
        "AND status IN ('active', 'paused') " +
        (input.excludeId ? 'AND id <> ? ' : '') +
        'ORDER BY created_at DESC LIMIT 100',
      ).bind(input.sellerId, input.country,
        ...(input.excludeId ? [input.excludeId] : []))
        .all<{ title: unknown }>();
      let repeated = 0;
      for (const row of safeRows(found?.results)) {
        if (!isPlainObj(row) || typeof row.title !== 'string') continue;
        const other = row.title.trim().toLowerCase()
          .split(/\s+/).filter(Boolean).join(' ');
        if (other === normTitle) repeated += 1;
      }
      signals.repeated_identical_count = repeated;
    }
  } catch { /* unobserved: key absent, never a fabricated 0 */ }
  try {
    if (input.percentileJson && input.priceMinor !== null &&
        input.priceMinor > 0) {
      const block: unknown = JSON.parse(input.percentileJson);
      if (isPlainObj(block) && typeof block.median === 'number' &&
          Number.isFinite(block.median) && block.median > 0) {
        signals.price_ratio = Number(
          ((input.priceMinor / 100) / block.median).toFixed(6));
      }
    }
  } catch { /* no snapshot: no price signal */ }
  try {
    if (input.categoryId) {
      const cat: unknown = await db.prepare(
        'SELECT slug, parent_id FROM categories ' +
        'WHERE id = ? AND country_code = ?',
      ).bind(input.categoryId, input.country).first();
      if (isPlainObj(cat) && typeof cat.slug === 'string' &&
          cat.slug) {
        let category: string | null = cat.slug;
        let subcategory: string | null =
          typeof input.attrs.subcategory === 'string'
            ? input.attrs.subcategory : null;
        if (typeof cat.parent_id === 'string' && cat.parent_id) {
          const parent: unknown = await db.prepare(
            'SELECT slug FROM categories ' +
            'WHERE id = ? AND country_code = ?',
          ).bind(cat.parent_id, input.country).first();
          if (isPlainObj(parent) &&
              typeof parent.slug === 'string' && parent.slug) {
            category = parent.slug;
            subcategory = cat.slug;
          } else {
            category = null; // parent unresolvable: unobserved
          }
        }
        if (category) {
          const declaration = isPlainObj(
            input.attrs.defects_declaration)
            ? input.attrs.defects_declaration : null;
          const declared = declaration !== null &&
            (declaration.status === 'none_declared' ||
             declaration.status === 'has_defects');
          signals.missing_defect_disclosure =
            disclosureRequired(category, subcategory,
              typeof input.attrs.post_type === 'string'
                ? input.attrs.post_type : null) && !declared;
          if (!HIGH_VALUE_CATEGORIES.has(category)) {
            signals.new_account_high_value = false;
          } else {
            const user: unknown = await db.prepare(
              'SELECT created_at FROM users WHERE id = ?',
            ).bind(input.sellerId).first();
            if (isPlainObj(user) &&
                typeof user.created_at === 'number' &&
                Number.isFinite(user.created_at)) {
              if (Date.now() - user.created_at < NEW_ACCOUNT_MS) {
                signals.new_account_high_value = true;
              } else {
                const prior: unknown = await db.prepare(
                  'SELECT COUNT(*) AS n FROM listings ' +
                  'WHERE seller_id = ? AND country_code = ? ' +
                  "AND status IN ('active', 'paused', 'sold', " +
                  "'expired', 'hidden') AND deleted_at IS NULL",
                ).bind(input.sellerId, input.country).first();
                if (isPlainObj(prior) &&
                    typeof prior.n === 'number' &&
                    Number.isFinite(prior.n)) {
                  signals.new_account_high_value = prior.n === 0;
                }
              }
            }
          }
        }
      }
    }
  } catch { /* unobserved: keys absent, never fabricated */ }
  try {
    // Photo-hash acquisition, two honest sources. Draft
    // preview URLs (watch-2227) win when supplied non-empty
    // (backend fingerprints body.images even with
    // listing_id); attached media is the edit/draft-publish
    // source and the listing_id-without-images fallback.
    let hashes: (string | null)[] | null = null;
    let subjectDhashes: string[] = [];
    // U-018: subset computed by the server from landed bytes
    // (unforgeable); client-source hashes stay weaker evidence.
    let subjectServerDhashes: string[] = [];
    let draftKeys: string[] | null = null;
    let draftUrlHashes: string[] = [];
    const draftUrls = Array.isArray(input.draftImages)
      ? input.draftImages.filter((u): u is string =>
          typeof u === 'string' && u.trim().length > 0)
        .slice(0, 6)
      : null;
    if (draftUrls !== null &&
        (draftUrls.length > 0 || !input.excludeId)) {
      // Backend law: no draft photos -> fingerprints [] ->
      // all three photo signals observed false.
      hashes = [];
      draftKeys = [];
      for (const rawUrl of draftUrls) {
        const url = normalizeDraftUrl(rawUrl);
        // Every draft URL is fingerprinted (backend law),
        // including external/gone/thumb: the 0043 store can
        // still observe an exact-URL duplicate/reuse true.
        draftUrlHashes.push(await urlFingerprintHex(url));
        const base = input.draftMediaBase;
        // Host fence: only the configured platform media
        // base resolves to a media row; anything else keeps
        // a null hash entry (partial gate, no false).
        if (!base || !url.startsWith(`${base}/`)) {
          hashes.push(null);
          continue;
        }
        let key: string;
        try {
          key = url.slice(base.length + 1).split('/')
            .map((s) => decodeURIComponent(s)).join('/');
        } catch { hashes.push(null); continue; }
        const parsed = parseMediaKey(key, input.country);
        // Thumb URLs carry different bytes (backend dHash
        // territory): never resolved to the main row's hash.
        if (!parsed || parsed.role !== 'main') {
          hashes.push(null);
          continue;
        }
        // Pre-0044 D1 has no dhash column: fall back to the
        // exact-hash read so sha observation never regresses.
        let row: unknown;
        try {
          row = await db.prepare(
            'SELECT content_sha256, dhash, dhash_source FROM media_assets ' +
            'WHERE r2_key = ? AND country_code = ? ' +
            "AND kind = 'image' AND status = 'ready' " +
            'AND deleted_at IS NULL LIMIT 1',
          ).bind(key, input.country).first();
        } catch {
          row = await db.prepare(
            'SELECT content_sha256 FROM media_assets ' +
            'WHERE r2_key = ? AND country_code = ? ' +
            "AND kind = 'image' AND status = 'ready' " +
            'AND deleted_at IS NULL LIMIT 1',
          ).bind(key, input.country).first();
        }
        if (!isPlainObj(row)) {
          // Gone-row platform URL: url_hash identity only.
          hashes.push(null);
          continue;
        }
        draftKeys.push(key);
        const rowDhash = validDhash(
          (row as unknown as Record<string, unknown>).dhash);
        if (rowDhash !== null) {
          subjectDhashes.push(rowDhash);
          if ((row as unknown as Record<string, unknown>)
            .dhash_source === 'server') {
            subjectServerDhashes.push(rowDhash);
          }
        }
        // Hashless ready row: key identity observed, bytes
        // unobserved (null entry, partial gate below).
        hashes.push(typeof row.content_sha256 === 'string' &&
          /^[0-9a-f]{64}$/.test(row.content_sha256)
          ? row.content_sha256 : null);
      }
    } else if (input.excludeId) {
      // Pre-0044 fallback as in the draft path above.
      let found: { results?: unknown } | null;
      try {
        found = await db.prepare(
          'SELECT content_sha256, dhash, dhash_source FROM media_assets ' +
          'WHERE listing_id = ? AND country_code = ? ' +
          "AND kind = 'image' AND status = 'ready' " +
          'AND deleted_at IS NULL ' +
          'ORDER BY sort_order ASC LIMIT 20',
        ).bind(input.excludeId, input.country)
          .all<{ content_sha256: unknown; dhash: unknown }>();
      } catch {
        found = await db.prepare(
          'SELECT content_sha256 FROM media_assets ' +
          'WHERE listing_id = ? AND country_code = ? ' +
          "AND kind = 'image' AND status = 'ready' " +
          'AND deleted_at IS NULL ' +
          'ORDER BY sort_order ASC LIMIT 20',
        ).bind(input.excludeId, input.country)
          .all<{ content_sha256: unknown }>();
      }
      const attachedRows = safeRows(found?.results)
        .filter(isPlainObj);
      subjectDhashes = attachedRows
        .map((r) => validDhash(r.dhash))
        .filter((d): d is string => d !== null);
      subjectServerDhashes = attachedRows
        .filter((r) => r.dhash_source === 'server')
        .map((r) => validDhash(r.dhash))
        .filter((d): d is string => d !== null);
      hashes = attachedRows.map((r) =>
        typeof r.content_sha256 === 'string' &&
        /^[0-9a-f]{64}$/.test(r.content_sha256)
          ? r.content_sha256 : null);
      // Attached empty set stays unobserved (existing law);
      // only an explicitly empty DRAFT observes all-false.
      if (hashes.length === 0) hashes = null;
    }
    if (hashes !== null) {
      const complete = hashes.every((h) => h !== null);
      const present = hashes.filter(
        (h): h is string => h !== null);
      const reusedTrue =
        anyNearDuplicate(subjectDhashes) ||
        new Set(present).size !== present.length ||
        (draftKeys !== null &&
         new Set(draftKeys).size !== draftKeys.length) ||
        new Set(draftUrlHashes).size !==
          draftUrlHashes.length;
      // Reused-within false needs complete bytes, except a
      // single draft photo cannot repeat itself.
      if (reusedTrue || complete ||
          (draftKeys !== null && hashes.length <= 1)) {
        signals.reused_photo_within_listing = reusedTrue;
      }
      if (hashes.length === 0) {
        signals.duplicate_photo_other_seller = false;
        signals.same_seller_photo_reuse = false;
      } else {
        const excludeClause = input.excludeId
          ? 'AND m.listing_id <> ? ' : '';
        const excludeStoreClause = input.excludeId
          ? 'AND h.listing_id <> ? ' : '';
        const firstComeClause = input.excludeId
          ? 'AND l.created_at < (SELECT created_at FROM ' +
            'listings WHERE id = ?) '
          : '';
        let serverVerifiedHit = false;
        const identityHit = async (
          sellerClause: string, firstCome: boolean,
        ): Promise<boolean> => {
          const clauses: Array<[string, string[]]> = [];
          if (present.length > 0) {
            clauses.push([
              `AND m.content_sha256 IN (${present.map(
                () => '?').join(',')}) `, present]);
          }
          if (!complete && draftKeys !== null &&
              draftKeys.length > 0) {
            clauses.push([
              `AND m.r2_key IN (${draftKeys.map(
                () => '?').join(',')}) `, draftKeys]);
          }
          for (const [identity, values] of clauses) {
            const hit: unknown = await db.prepare(
              'SELECT 1 AS hit FROM media_assets m ' +
              'JOIN listings l ON l.id = m.listing_id ' +
              'AND l.country_code = m.country_code ' +
              'WHERE m.country_code = ? ' +
              "AND m.kind = 'image' AND m.status = 'ready' " +
              'AND m.deleted_at IS NULL ' +
              identity + excludeClause + sellerClause +
              'AND l.deleted_at IS NULL ' +
              "AND l.status NOT IN ('deleted', 'removed', " +
              "'rejected') " +
              (firstCome ? firstComeClause : '') + 'LIMIT 1',
            ).bind(input.country, ...values,
              ...(input.excludeId ? [input.excludeId] : []),
              input.sellerId,
              ...(firstCome && input.excludeId
                ? [input.excludeId] : []))
              .first();
            if (isPlainObj(hit) && hit.hit === 1) return true;
          }
          // 0043 url_hash store: exact normalized-URL identity
          // for external/gone/thumb draft URLs (partial gate
          // only; the complete-hash false law is unchanged).
          // Same dead-row/first-come/seller law. A pre-0043
          // D1 has no table: that read alone is unobserved,
          // the media identity above still stands.
          if (!complete && draftUrlHashes.length > 0) {
            try {
              const hit: unknown = await db.prepare(
                'SELECT 1 AS hit FROM ' +
                'listing_media_url_hashes h ' +
                'JOIN listings l ON l.id = h.listing_id ' +
                'AND l.country_code = h.country_code ' +
                'WHERE h.country_code = ? ' +
                `AND h.url_hash IN (${draftUrlHashes.map(
                  () => '?').join(',')}) ` +
                excludeStoreClause + sellerClause +
                'AND l.deleted_at IS NULL ' +
                "AND l.status NOT IN ('deleted', 'removed', " +
                "'rejected') " +
                (firstCome ? firstComeClause : '') +
                'LIMIT 1',
              ).bind(input.country, ...draftUrlHashes,
                ...(input.excludeId ? [input.excludeId] : []),
                input.sellerId,
                ...(firstCome && input.excludeId
                  ? [input.excludeId] : []))
                .first();
              if (isPlainObj(hit) && hit.hit === 1) {
                return true;
              }
            } catch { /* pre-0043: store unobserved */ }
          }
          // 0044 dHash near-duplicates: LSH band candidates
          // (indexed, capped like backend's 300-row scan),
          // exact Hamming distance decides. Same dead-row /
          // first-come / seller law. Pre-0044 D1 or a failed
          // read leaves near-duplicates unobserved; the exact
          // identities above still stand.
          if (subjectDhashes.length > 0) {
            try {
              const bands = [...new Set(subjectDhashes
                .flatMap((d) => hashBands(d)))];
              const rows = await db.prepare(
                'SELECT DISTINCT m.dhash AS dhash, m.dhash_source AS dhash_source FROM ' +
                'media_dhash_bands b ' +
                'JOIN media_assets m ON m.id = b.media_id ' +
                'AND m.country_code = b.country_code ' +
                'JOIN listings l ON l.id = m.listing_id ' +
                'AND l.country_code = m.country_code ' +
                'WHERE b.country_code = ? ' +
                `AND b.band IN (${bands.map(() => '?')
                  .join(',')}) ` +
                "AND m.kind = 'image' AND m.status = 'ready' " +
                'AND m.deleted_at IS NULL ' +
                excludeClause + sellerClause +
                'AND l.deleted_at IS NULL ' +
                "AND l.status NOT IN ('deleted', 'removed', " +
                "'rejected') " +
                (firstCome ? firstComeClause : '') +
                'LIMIT 300',
              ).bind(input.country, ...bands,
                ...(input.excludeId ? [input.excludeId] : []),
                input.sellerId,
                ...(firstCome && input.excludeId
                  ? [input.excludeId] : []))
                .all<{ dhash: unknown }>();
              for (const r of safeRows(rows?.results)) {
                if (!isPlainObj(r)) continue;
                for (const subject of subjectDhashes) {
                  const distance = hammingHex(subject, r.dhash);
                  if (distance !== null &&
                      distance <= NEAR_DUPLICATE_MAX_DISTANCE) {
                    // U-018 strong form: both sides computed by
                    // the server from landed bytes -- neither
                    // uploader could forge or omit the hash.
                    if (r.dhash_source === 'server' &&
                        subjectServerDhashes.includes(subject)) {
                      serverVerifiedHit = true;
                    }
                    return true;
                  }
                }
              }
            } catch { /* pre-0044: near-dup unobserved */ }
          }
          return false;
        };
        const dupHit = await identityHit(
          'AND l.seller_id <> ? ', true);
        if (dupHit || complete) {
          signals.duplicate_photo_other_seller = dupHit;
          signals.duplicate_photo_server_verified =
            dupHit && serverVerifiedHit;
        }
        const ownHit = await identityHit(
          'AND l.seller_id = ? ', false);
        if (ownHit || complete) {
          signals.same_seller_photo_reuse = ownHit;
        }
      }
    }
  } catch { /* pre-0040/unobserved: keys absent, never assumed */ }
  return JSON.stringify(signals);
}

// Saved-search alert dispatch (alert_dispatch.dispatch_saved_search_
// alerts adapted to D1): candidates are saved searches in the
// listing country with alerts_enabled on (0038; backend query
// alerts_enabled != False, legacy/pre-0038 missing column counts
// as on -- the fallback query below), owner excluded, owner
// account still in the listing country and not banned/deleted
// (backend _eligible_owners), matched on stored filters, fan-out
// capped at 200, scan capped at 5000, dedupe_key
// saved_search:{saved}:{listing} makes hook retries safe. The
// stamp is written after the fan-out even when nothing matched
// (backend law) and only where still null, so a re-activation
// never re-alerts or moves the stamp; a stamp failure never
// fails the dispatch. Called when a listing becomes public
// (admin approve, moderator approve, owner publish/republish/
// resume/renew, edit staying active) and by the sweep fallback.
export async function dispatchSavedSearchAlerts(
  env: Env, db: D1Database,
  listing: { id: string; country_code: string; seller_id: string;
    category_id: string; city_id: string; title: string;
    price_minor: number | null },
): Promise<{ matched: number; sent: number; duplicates: number;
  skipped: number }> {
  const counts = { matched: 0, sent: 0, duplicates: 0, skipped: 0 };
  // Demo/sample listings never alert: the sweep and S15 already
  // exclude is_demo=1, but this direct publish-hook dispatch did
  // not. No stamp is written, so a later real listing is unaffected.
  if (await isDemoListing(db, listing.country_code, listing.id)) {
    counts.skipped += 1;
    return counts;
  }
  // S15 buy-match + follow fan-out rides every activation path that
  // reaches this dispatch (create auto-approve, edit-active,
  // publish/resume/renew/republish, moderator/admin approve, sweep).
  // Its queue dedupe makes re-scans safe and edit-to-match alert
  // once; it runs BEFORE the saved-search stamp early-return.
  try {
    const { dispatchS15Alerts } = await import('./s15-engagement.ts');
    await dispatchS15Alerts(env, db, listing);
  } catch { /* S15 queue sweep retries; never fail the activation */ }
  try {
    // Already dispatched: renew/resume/edit re-activation must not
    // re-alert (stamp law; dedupe_key is the second guard). A
    // pre-0037 D1 has no stamp column and falls through.
    try {
      const stamped: unknown = await db.prepare(
        'SELECT saved_search_alerts_dispatched_at AS stamp ' +
        'FROM listings WHERE id = ? AND country_code = ?',
      ).bind(listing.id, listing.country_code).first();
      if (isPlainObj(stamped) &&
          typeof stamped.stamp === 'number' &&
          Number.isFinite(stamped.stamp)) {
        counts.skipped += 1;
        return counts;
      }
    } catch { /* pre-0037: no stamp exists */ }
    // S14 subject facts: rich index text (title/desc/meta), category
    // ancestry (parent saved search matches child listing), location
    // ids, seller trust/type, media and rating -- everything a saved
    // full-filter set can test. Missing columns (pre-0059) degrade to
    // the narrower subject, never to a wider match.
    let searchText = '';
    let listingAttrs: Record<string, unknown> = {};
    const subject: Record<string, unknown> = { ...listing };
    try {
      const row: unknown = await db.prepare(
        'SELECT l.title_norm, l.desc_norm, l.search_blob, l.attrs_json, ' +
        'l.region_id, l.district_id, l.price_type, l.sort_at, ' +
        'l.created_at, u.profile_json AS seller_profile_json, ' +
        'u.phone_verified_at AS seller_phone_verified_at, ' +
        'u.phone_proof_method AS seller_phone_proof_method, ' +
        'u.email_verified_at AS seller_email_verified_at, ' +
        'u.licence_verified_at AS seller_licence_verified_at, ' +
        'u.created_at AS seller_created_at, ' +
        'EXISTS (SELECT 1 FROM media_assets ma WHERE ma.listing_id = l.id ' +
        "AND ma.country_code = l.country_code AND ma.kind = 'image' " +
        "AND ma.status = 'ready' AND ma.deleted_at IS NULL) AS has_photo, " +
        'EXISTS (SELECT 1 FROM media_assets ma WHERE ma.listing_id = l.id ' +
        "AND ma.country_code = l.country_code AND ma.kind = 'video' " +
        "AND ma.status = 'ready' AND ma.deleted_at IS NULL) AS has_video, " +
        '(SELECT COUNT(*) FROM deal_confirmations dc ' +
        'WHERE dc.seller_id = l.seller_id ' +
        'AND dc.country_code = l.country_code ' +
        "AND dc.status = 'confirmed') AS seller_confirmed_deals, " +
        '(SELECT AVG(sr.stars) FROM deal_ratings sr ' +
        'WHERE sr.subject_id = l.seller_id ' +
        'AND sr.country_code = l.country_code ' +
        "AND sr.status = 'revealed') AS seller_rating_avg " +
        'FROM listings l JOIN users u ON u.id = l.seller_id ' +
        'WHERE l.id = ? AND l.country_code = ?')
        .bind(listing.id, listing.country_code).first();
      if (isPlainObj(row)) {
        let metaNorm = '';
        try {
          const meta: unknown = await db.prepare(
            'SELECT meta_norm FROM listings_fts WHERE listing_id = ? ' +
            'AND country_code = ?')
            .bind(listing.id, listing.country_code).first();
          if (isPlainObj(meta) && typeof meta.meta_norm === 'string') {
            metaNorm = meta.meta_norm;
          }
        } catch { /* pre-0059 FTS has no meta column */ }
        searchText = [row.title_norm, row.desc_norm, row.search_blob,
          metaNorm].filter((v) => typeof v === 'string').join(' ');
        if (typeof row.attrs_json === 'string') {
          try {
            const parsed: unknown = JSON.parse(row.attrs_json);
            if (isPlainObj(parsed)) listingAttrs = parsed;
          } catch { /* corrupt attrs match no custom filter */ }
        }
        for (const key of ['region_id', 'district_id', 'price_type',
            'sort_at', 'created_at', 'seller_phone_verified_at',
            'seller_phone_proof_method', 'seller_email_verified_at',
            'seller_licence_verified_at', 'seller_created_at',
            'seller_rating_avg', 'seller_confirmed_deals']) {
          subject[key] = row[key] ?? null;
        }
        subject.has_photo = row.has_photo === 1;
        subject.has_video = row.has_video === 1;
        // Seller type basis: same law as browse/detail.
        let storefront: Record<string, unknown> | null = null;
        let activeCount = 0;
        try {
          const store: unknown = await db.prepare(
            'SELECT store_name, store_description, store_logo, ' +
            'store_cover, business_hours_json FROM user_storefronts ' +
            'WHERE user_id = ? AND country_code = ? LIMIT 1')
            .bind(listing.seller_id, listing.country_code).first();
          if (isPlainObj(store)) storefront = store;
          const counted: unknown = await db.prepare(
            'SELECT COUNT(*) AS n FROM listings WHERE seller_id = ? ' +
            "AND country_code = ? AND status = 'active' " +
            'AND deleted_at IS NULL ' +
            'AND (expires_at IS NULL OR expires_at > ?)')
            .bind(listing.seller_id, listing.country_code, Date.now())
            .first();
          if (isPlainObj(counted) && typeof counted.n === 'number') {
            activeCount = counted.n;
          }
        } catch { /* basis degrades to declared/profile only */ }
        subject.seller_type_basis = sellerTypeBasis(listingAttrs, {
          profile_json: row.seller_profile_json,
          storefront: storefront ?? undefined,
        }, activeCount);
      }
    } catch { /* subject stays the narrow listing shape */ }
    subject.search_text = searchText;
    subject.attrs = listingAttrs;
    // Category ancestry, country-fenced, bounded depth.
    const categoryIds: string[] = [listing.category_id];
    try {
      const chain = await db.prepare(
        'WITH RECURSIVE anc(id, parent_id, depth) AS (' +
        'SELECT id, parent_id, 0 FROM categories ' +
        'WHERE id = ? AND country_code = ? ' +
        'UNION ALL SELECT c.id, c.parent_id, anc.depth + 1 ' +
        'FROM categories c JOIN anc ON c.id = anc.parent_id ' +
        'WHERE c.country_code = ? AND anc.depth < 6) ' +
        'SELECT id FROM anc',
      ).bind(listing.category_id, listing.country_code,
        listing.country_code).all<{ id: string }>();
      for (const r of safeRows<{ id: string }>(chain?.results)) {
        if (cleanId(r.id) !== null && !categoryIds.includes(r.id)) {
          categoryIds.push(r.id);
        }
      }
    } catch { /* exact category only */ }
    subject.category_ids = categoryIds;
    const candidateSql = (alertsColumn: boolean,
      customColumn: boolean, filtersColumn: boolean) =>
      'SELECT s.id, s.user_id, s.q_norm, s.category_id, s.city_id, ' +
      's.min_price_minor, s.max_price_minor' +
      (customColumn ? ', s.custom_fields_json' : '') +
      (filtersColumn ? ', s.filters_json' : '') +
      ' FROM saved_searches s ' +
      'JOIN users u ON u.id = s.user_id ' +
      'WHERE s.country_code = ? AND s.user_id <> ? ' +
      'AND u.country_code = s.country_code ' +
      "AND u.status = 'active' AND u.deleted_at IS NULL " +
      'AND NOT EXISTS (SELECT 1 FROM hidden_listings h ' +
      'WHERE h.user_id = s.user_id AND h.listing_id = ? ' +
      'AND h.country_code = s.country_code) ' +
      'AND NOT EXISTS (SELECT 1 FROM blocks b ' +
      'WHERE b.country_code = s.country_code ' +
      'AND ((b.blocker_id = s.user_id AND b.blocked_id = ?) ' +
      'OR (b.blocker_id = ? AND b.blocked_id = s.user_id))) ' +
      (alertsColumn
        ? 'AND (s.alerts_enabled IS NULL OR s.alerts_enabled <> 0) '
        : '') +
      // Parent-category saved searches match child listings (S14).
      `AND (s.category_id IS NULL OR s.category_id IN (${
        categoryIds.map(() => '?').join(',')})) ` +
      'ORDER BY s.created_at ASC, s.id ASC LIMIT 5000 OFFSET ?';
    const candidateBinds = [listing.country_code, listing.seller_id,
      listing.id, listing.seller_id, listing.seller_id, ...categoryIds];
    // Page the FULL candidate set (S15 no-loss fan-out): the old
    // single LIMIT 5000 silently dropped every later saved search.
    const candidateRows: Array<Record<string, unknown>> = [];
    for (let offset = 0; ; offset += 5000) {
      let found;
      try {
        found = await db.prepare(candidateSql(true, true, true))
          .bind(...candidateBinds, offset).all<Record<string, unknown>>();
      } catch {
        try {
          found = await db.prepare(candidateSql(true, true, false))
            .bind(...candidateBinds, offset).all<Record<string, unknown>>();
        } catch {
          try {
            found = await db.prepare(candidateSql(true, false, false))
              .bind(...candidateBinds, offset).all<Record<string, unknown>>();
          } catch {
            found = await db.prepare(candidateSql(false, false, false))
              .bind(...candidateBinds, offset).all<Record<string, unknown>>();
          }
        }
      }
      const pageRows = safeRows<Record<string, unknown>>(found?.results);
      candidateRows.push(...pageRows);
      if (pageRows.length < 5000) break;
    }
    const found = { results: candidateRows };
    // Country synonyms in saved-search matching (S14), same map as
    // live search; EG dialect never alerts in a Gulf market.
    const synonyms = await loadSynonymMap(db, listing.country_code)
      .catch(() => undefined);
    const matched = safeRows(found?.results)
      .filter((saved): saved is Record<string, unknown> =>
        isPlainObj(saved) &&
        cleanId(saved.id) !== null && cleanId(saved.user_id) !== null &&
        savedSearchMatches(saved, subject,
          { country: listing.country_code, synonyms }));
    counts.matched = matched.length;
    const { notifyUser } = await import('./phase6-notifications.ts');
    // Overflow past the inline batch is enqueued durably (S15
    // queue) instead of silently dropped; the sweep drains it.
    for (const saved of matched.slice(200)) {
      try {
        await db.prepare(
          'INSERT OR IGNORE INTO s15_alert_queue (id, country_code, ' +
          'kind, recipient_id, listing_id, ref_id, dedupe_key, ' +
          'deep_link, title, status, attempts, created_at) ' +
          "VALUES (?, ?, 'saved_search', ?, ?, ?, ?, ?, ?, 'pending', 0, ?)",
        ).bind(crypto.randomUUID(), listing.country_code, saved.user_id,
          listing.id, saved.id,
          `saved_search:${saved.id}:${listing.id}`,
          `/listing/${listing.id}`, listing.title.slice(0, 120),
          Date.now()).run();
      } catch { counts.skipped += 1; }
    }
    for (const saved of matched.slice(0, 200)) {
      const result: unknown = await notifyUser(env, db, {
        userId: saved.user_id as string,
        country: listing.country_code,
        kind: 'saved_search',
        category: 'saved_search',
        params: {
          listing_id: listing.id,
          saved_search_id: saved.id,
          title: listing.title.slice(0, 80),
        },
        deepLink: `/listing/${listing.id}`,
        dedupeKey: `saved_search:${saved.id}:${listing.id}`,
      }).catch(() => null);
      const status = isPlainObj(result) ? result.status : null;
      if (status === 'sent') counts.sent += 1;
      else if (status === 'duplicate') counts.duplicates += 1;
      else counts.skipped += 1;
    }
    try {
      await db.prepare(
        'UPDATE listings SET saved_search_alerts_dispatched_at = ? ' +
        'WHERE id = ? AND country_code = ? ' +
        'AND saved_search_alerts_dispatched_at IS NULL',
      ).bind(Date.now(), listing.id, listing.country_code).run();
    } catch { /* pre-0037 or stamp race: dedupe_key still guards */ }
  } catch { counts.skipped += 1; }
  return counts;
}


// Sweep fallback (alert_dispatch.sweep_saved_search_alerts):
// recently public listings the publish hook missed -- became
// active before the dispatch writer existed, or via a transition
// with no hook -- are dispatched + stamped, bounded so enabling
// it never blasts old inventory: backend window 48h / limit 200,
// adapted to D1 timestamps as created_at OR updated_at inside
// the window (an edit-reactivation/renew of an older listing
// bumps updated_at; created_at alone would miss exactly those).
// Active, unexpired, not deleted, seller active, demo excluded
// where 0020 exists, stamp still null, oldest first. Dedupe keys
// cover any race with the hook. Pre-0037 D1 (no stamp column)
// sweeps nothing and reports zeros, never throws.
export async function sweepSavedSearchAlerts(
  env: Env, db: D1Database, now = Date.now(),
): Promise<{ listings: number; matched: number; sent: number;
  duplicates: number; skipped: number }> {
  const totals = { listings: 0, matched: 0, sent: 0,
    duplicates: 0, skipped: 0 };
  const cutoff = now - 48 * 60 * 60 * 1000;
  const base =
    'SELECT l.id, l.country_code, l.seller_id, l.category_id, ' +
    'l.city_id, l.title, l.price_minor FROM listings l ' +
    'JOIN users u ON u.id = l.seller_id ' +
    "WHERE l.status = 'active' AND l.deleted_at IS NULL " +
    'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
    'AND l.saved_search_alerts_dispatched_at IS NULL ' +
    'AND (l.created_at >= ? OR l.updated_at >= ?) ' +
    "AND u.status = 'active' AND u.deleted_at IS NULL ";
  const tail = 'ORDER BY l.created_at ASC, l.id ASC LIMIT 200';
  let rows: Array<Record<string, unknown>> = [];
  try {
    try {
      const found = await db.prepare(base + 'AND l.is_demo = 0 ' + tail)
        .bind(now, cutoff, cutoff).all<Record<string, unknown>>();
      rows = safeRows(found?.results);
    } catch (err) {
      // Only pre-0020 may drop the demo exclusion; otherwise the
      // sweep alerts on samples. Fail closed: sweep nothing now,
      // the next cron retries.
      if (!isMissingDemoColumn(err)) return totals;
      const found = await db.prepare(base + tail)
        .bind(now, cutoff, cutoff).all<Record<string, unknown>>();
      rows = safeRows(found?.results);
    }
  } catch { return totals; }
  for (const row of rows) {
    if (!isPlainObj(row) || cleanId(row.id) === null ||
        typeof row.country_code !== 'string' ||
        cleanId(row.seller_id) === null ||
        cleanId(row.category_id) === null ||
        cleanId(row.city_id) === null) {
      totals.skipped += 1;
      continue;
    }
    totals.listings += 1;
    const counts = await dispatchSavedSearchAlerts(env, db, {
      id: row.id as string,
      country_code: row.country_code,
      seller_id: row.seller_id as string,
      category_id: row.category_id as string,
      city_id: row.city_id as string,
      title: typeof row.title === 'string' ? row.title : '',
      price_minor: typeof row.price_minor === 'number' &&
        Number.isFinite(row.price_minor) ? row.price_minor : null,
    });
    totals.matched += counts.matched;
    totals.sent += counts.sent;
    totals.duplicates += counts.duplicates;
    totals.skipped += counts.skipped;
  }
  return totals;
}

// Best-effort dispatch for a listing row that just became/stayed
// active; the stamp guard inside makes repeat calls no-ops.
async function dispatchIfActive(
  env: Env, db: D1Database,
  row: { id: string; country_code: string; seller_id: string;
    category_id: string; city_id: string; title: string;
    price_minor: number | null },
): Promise<void> {
  await dispatchSavedSearchAlerts(env, db, row).catch(() => null);
}

// Draft-publish entry to the same identifier law (create mode:
// supplied imei/vin become the stored records, attrs.vin masked).
export async function extractIdentifiersForPublish(
  body: Record<string, unknown>,
  attrs: Record<string, unknown>,
): Promise<IdentifierOutcome> {
  return extractIdentifiers(body, attrs, {}, false);
}

export async function storedIdentifiersForPublish(
  db: D1Database, id: string, country: string,
): Promise<Record<string, unknown>> {
  return storedIdentifiers(db, id, country);
}

// Draft-publish entry to the same percentile snapshot + duplicate
// signal laws (no second implementation in groupa-routes).
export async function pricePercentileJsonForPublish(
  db: D1Database,
  input: { country: string; categoryId: string; cityId: string;
    priceMinor: number | null; priceType: string;
    currencyCode: string; excludeId: string | null; now: number },
): Promise<string | null> {
  return computePricePercentileJson(db, input);
}

export async function riskSignalsJsonForPublish(
  db: D1Database,
  input: { country: string; sellerId: string;
    excludeId: string | null; title: string; description: string;
    priceMinor: number | null; percentileJson: string | null;
    categoryId: string | null;
    attrs: Record<string, unknown>;
    draftImages?: unknown; draftMediaBase?: string | null },
): Promise<string> {
  return computeRiskSignalsJson(db, input);
}

// Draft-publish entry to the 0043 store (replace law
// above); a non-array payload.images stores nothing.
export async function storeListingUrlHashesForPublish(
  db: D1Database, country: string, listingId: string,
  images: unknown, now: number,
): Promise<void> {
  if (!Array.isArray(images)) return;
  return storeListingUrlHashes(
    db, country, listingId, images, now, true);
}

export async function duplicateIdentifierSignalForPublish(
  db: D1Database,
  records: Record<string, unknown> | null,
  input: { country: string; sellerId: string;
    excludeId: string | null; subjectCreatedAt: number | null },
): Promise<number | null> {
  return duplicateIdentifierSignal(db, records, input);
}

// Full risk derivation (trust_core.compute_risk via listings.mjs
// computeRisk, backend _risk_storage_fields shape): score /
// level / reason codes / computed-at for the 0041 columns.
// Derived ONLY from a complete observed signal set -- the
// signals JSON plus the duplicate-identifier boolean (0/1;
// null = unobserved). Any required signal absent (create-time
// photo keys, partial hash set, unresolvable category, failed
// read) returns all-null: not derived, never a fabricated
// clean 0/low. price_ratio absent is backend None (gate not
// cleared). Reasons are codes only; weights never leave
// computeRisk. Admin-only columns, never in public views.
function riskStorageFields(
  signalsJson: string,
  duplicateSignal: number | null,
  now: number,
): { score: number | null; level: string | null;
     reasonsJson: string | null; computedAt: number | null;
     contentFlags: string[]; contentChecked: boolean } {
  const none = { score: null, level: null, reasonsJson: null,
    computedAt: null, contentFlags: [] as string[],
    contentChecked: false };
  let signals: unknown;
  try { signals = JSON.parse(signalsJson); } catch { return none; }
  if (!isPlainObj(signals)) return none;
  // S08-A: deterministic content flags ride through even when
  // the risk score itself cannot derive -- a banned word holds
  // the listing regardless of photo/price signal completeness.
  const contentFlags = Array.isArray(signals.content_flags)
    ? signals.content_flags.filter(
        (f): f is string => isDeterministicContentFlag(f))
    : [];
  const contentChecked = signals.content_checked === true;
  const risk = computeRisk({
    ...signals,
    duplicate_identifier_other_seller:
      duplicateSignal === 1 ? true
        : duplicateSignal === 0 ? false : null,
  });
  if (!risk) return { ...none, contentFlags, contentChecked };
  return {
    score: risk.score,
    level: risk.level,
    reasonsJson: JSON.stringify(risk.reasons.map((x) => x.code)),
    computedAt: now,
    contentFlags,
    contentChecked,
  };
}
// Owner risk_summary (backend _risk_public_summary) from the
// derived storage fields: codes only; not-derived reads nulls.
// same_seller_photo_reuse is read back from the signals JSON
// and rides only when the photo gate genuinely observed it
// (strict boolean); create/draft/partial-hash omit the key.
export function riskSummaryForPublish(fields: {
  score: number | null; level: string | null;
  reasonsJson: string | null;
}, signalsJson?: string | null):
    ReturnType<typeof riskPublicSummary> {
  let reuse: unknown;
  try {
    const signals: unknown = signalsJson
      ? JSON.parse(signalsJson) : null;
    if (isPlainObj(signals)) reuse = signals.same_seller_photo_reuse;
  } catch { /* corrupt signals: reuse unobserved, omitted */ }
  return riskPublicSummary(
    fields.score, fields.level, fields.reasonsJson, reuse);
}
// Stored-triple summary for the client_id dedupe replay
// (backend stored-listing branch: reuse key omitted). The
// replay previously referenced riskFields before its
// declaration and crashed; pre-0041/corrupt reads nulls.
async function storedRiskSummary(
  db: D1Database, id: string,
): Promise<ReturnType<typeof riskPublicSummary>> {
  try {
    const row: unknown = await db.prepare(
      'SELECT risk_score, risk_level, risk_reasons_json ' +
      'FROM listings WHERE id = ?',
    ).bind(id).first();
    if (isPlainObj(row)) {
      return riskPublicSummary(
        row.risk_score, row.risk_level, row.risk_reasons_json);
    }
  } catch { /* pre-0041: no risk columns */ }
  return riskPublicSummary(null, null, null);
}
export function riskStorageFieldsForPublish(
  signalsJson: string,
  duplicateSignal: number | null,
  now: number,
): { score: number | null; level: string | null;
     reasonsJson: string | null; computedAt: number | null;
     contentFlags: string[]; contentChecked: boolean } {
  return riskStorageFields(signalsJson, duplicateSignal, now);
}

// risk_high + deterministic-content routing decision
// (backend create/edit law + S08-A):
// - consistent derived high: merge [risk_high, risk:<code>]
//   into the stored flags (deduped, other flags preserved)
//   and hold pending_review (draft stays draft).
// - any deterministic content flag (banned_word:<word>,
//   external_link, bank_request, offsite_contact from
//   content-flags.mjs): merge and hold pending_review the
//   same way, whatever the risk score or AI say. A completed
//   clean re-scan (contentChecked) replaces stale content
//   flags, so fixing the text unflags; an incomplete scan
//   never clears an existing content flag or its hold.
// - consistent low/medium: stale risk flags clear, EXCEPT a
//   listing already held pending/rejected keeps its flags
//   and hold for admin re-review (falling score never
//   auto-approves or silently clears).
// - not derived / corrupt triple: risk flags untouched; an
//   existing risk_high or content-flag hold still routes a
//   would-be active/paused/expired status back to
//   pending_review, so a partial-signal edit cannot release
//   the hold. Corrupt flags themselves never route and are
//   never wiped unless a fresh hold rewrites the record.
export function riskHoldDecision(input: {
  existingStatus: string; nextStatus: string;
  existingFlagsJson: string | null;
  riskFields: { score: number | null; level: string | null;
    reasonsJson: string | null;
    contentFlags?: string[]; contentChecked?: boolean };
}): { status: string; flagsJson: string | null } {
  const derived = riskModerationFlags(
    input.riskFields.score, input.riskFields.level,
    input.riskFields.reasonsJson);
  const content = Array.isArray(input.riskFields.contentFlags)
    ? input.riskFields.contentFlags.filter(
        isDeterministicContentFlag)
    : [];
  const checked = input.riskFields.contentChecked === true;
  const existing = sanitizeStoredFlags(input.existingFlagsJson);
  const corrupt = existing === null &&
    input.existingFlagsJson !== null;
  let flags = existing ? [...existing] : [];
  if (checked) {
    flags = flags.filter((f) => !isDeterministicContentFlag(f));
  }
  for (const flag of content) {
    if (!flags.includes(flag)) flags.push(flag);
  }
  let held = content.length > 0;
  if (derived === null) {
    if (flags.includes('risk_high')) held = true;
    if (!checked &&
        flags.some(isDeterministicContentFlag)) held = true;
  } else if (derived.length > 0) {
    for (const flag of derived) {
      if (!flags.includes(flag)) flags.push(flag);
    }
    held = true;
  } else if (!(input.nextStatus === 'pending_review' &&
      (input.existingStatus === 'pending_review' ||
       input.existingStatus === 'rejected'))) {
    flags = flags.filter(
      (f) => f !== 'risk_high' && !f.startsWith('risk:'));
  }
  if (corrupt && !held) {
    // Unknown stored flags are never silently wiped by a
    // clean-looking edit; auto-approve reads them as corrupt
    // and holds (maybeAutoApprove), a human clears them.
    return { status: input.nextStatus,
      flagsJson: input.existingFlagsJson };
  }
  if (input.existingFlagsJson === null && flags.length === 0 &&
      derived === null && !checked) {
    return { status: input.nextStatus, flagsJson: null };
  }
  return {
    status: held
      ? statusAfterRiskHold(input.nextStatus, true)
      : input.nextStatus,
    flagsJson: JSON.stringify(mergeStoredFlags(
      JSON.stringify(flags), [])),
  };
}
export async function moderationFlagsForListing(
  db: D1Database, id: string,
): Promise<string | null> {
  try {
    const row = await db
      .prepare('SELECT moderation_flags_json FROM listings ' +
        'WHERE id = ? AND deleted_at IS NULL')
      .bind(id)
      .first<{ moderation_flags_json: string | null }>();
    return typeof row?.moderation_flags_json === 'string'
      ? row.moderation_flags_json : null;
  } catch { return null; /* pre-0042: no flag store */ }
}

// Admin moderation_flagged ping (backend create/edit law,
// server.py 14062-14078 / 27236-27252): when a listing is
// routed to review with a changed risk_high flag set, ping
// same-country active admins (role=admin, limit 10) with
// kind/template moderation_flagged, params title[:50] +
// flags summary (first 3), deep link /admin?tab=moderation.
// Category system (cap-exempt) + priority high = backend
// critical lane; a marketing cap or a mute must never
// silence it. Dynamic phase6 import (phase6 imports
// requireActor from this file; same pattern as the coins/
// seo hooks). Best-effort: never fails create/edit, bogus
// or unchanged flag sets send nothing.
export async function notifyAdminsModerationFlagged(
  env: Env, db: D1Database,
  input: { country: string; listingId: string; title: string;
    flagsJson: string | null; priorFlagsJson: string | null },
): Promise<{ sent: number; duplicates: number; skipped: number }> {
  const counts = { sent: 0, duplicates: 0, skipped: 0 };
  try {
    if (!input || typeof db?.prepare !== 'function' ||
        !isSupportedCountry(input.country) ||
        cleanId(input.listingId) === null) {
      counts.skipped += 1;
      return counts;
    }
    // S08-A: deterministic content flags ping too (sanitizer
    // that survives banned_word:<Arabic>); phone_spam alone
    // still does not.
    const flags = sanitizeStoredFlags(input.flagsJson);
    if (!flags || flags.length === 0 ||
        !(flags.includes('risk_high') ||
          flags.some(isDeterministicContentFlag))) {
      counts.skipped += 1;
      return counts;
    }
    const prior = sanitizeStoredFlags(input.priorFlagsJson);
    // Set comparison, not order: a re-scan may re-append a
    // deterministic flag at a different position without the
    // routing record actually changing.
    if (prior && prior.length === flags.length &&
        prior.every((f) => flags.includes(f))) {
      counts.skipped += 1; // unchanged set: no re-ping
      return counts;
    }
    const found = await db.prepare(
      "SELECT id FROM users WHERE role = 'admin' " +
      "AND country_code = ? AND status = 'active' " +
      'AND deleted_at IS NULL ' +
      'ORDER BY created_at ASC, id ASC LIMIT 10',
    ).bind(input.country).all<{ id: unknown }>();
    const adminIds = safeRows(found?.results)
      .map((r) => (isPlainObj(r) ? cleanId(r.id) : null))
      .filter((id): id is string => id !== null);
    if (adminIds.length === 0) {
      counts.skipped += 1;
      return counts;
    }
    const { notifyUser } = await import('./phase6-notifications.ts');
    const dedupe = `moderation_flagged:${input.listingId}:` +
      [...flags].sort().join('.');
    for (const adminId of adminIds) {
      const result = await notifyUser(env, db, {
        userId: adminId,
        country: input.country,
        kind: 'moderation_flagged',
        category: 'system',
        priority: 'high',
        deepLink: '/admin?tab=moderation',
        params: {
          title: typeof input.title === 'string'
            ? input.title.slice(0, 50) : '',
          flags: flags.slice(0, 3).join(', '),
          listing_id: input.listingId,
          flag_codes: flags,
        },
        // dedupe_key is globally UNIQUE: per-recipient key
        // (broadcast law), else only the first admin pings.
        dedupeKey: dedupe.length + adminId.length + 1 <= 200
          ? `${dedupe}:${adminId}`
          : `moderation_flagged:${input.listingId}:${adminId}`,
      });
      if (result.status === 'sent') counts.sent += 1;
      else if (result.status === 'duplicate') counts.duplicates += 1;
      else counts.skipped += 1;
    }
  } catch { counts.skipped += 1; /* best-effort ping */ }
  return counts;
}

// AI moderation pass (backend ai_moderate_listing law,
// server.py 14235-14311; create 14121, edit 27337): Gemini
// classifies title+description best-effort. Fail-closed at
// every step: no GEMINI_API_KEY (env slot exists, owner
// sets the secret) = no-op; provider error / malformed
// reply / pre-0045 columns = nothing written, nothing
// flagged, nobody pinged -- never a fabricated clean score
// and never an invented accusation. Risky (score >= 0.6
// with a known category) merges ai:<category> into the
// 0042 flags, holds the listing pending_review (draft
// stays draft; deleted/rejected/sold/expired untouched),
// and pings same-country active admins (limit 10) with
// kind/template ai_moderation_flagged, params score% +
// first 3 categories, deep link /admin?tab=moderation.
// Awaited like backend create; 8s provider timeout bounds
// the added latency and only applies when a key is set.
export async function aiModerateListing(
  env: Env, db: D1Database,
  input: { country: string; listingId: string; title: string;
    description: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: string; score: number | null;
  categories: string[]; sent: number }> {
  const out = { status: 'skipped', score: null as number | null,
    categories: [] as string[], sent: 0 };
  try {
    if (typeof db?.prepare !== 'function' ||
        !isSupportedCountry(input?.country) ||
        cleanId(input?.listingId) === null) return out;
    const apiKey = (await resolveAiProviderForCountry(
      env, db, input.country))?.key;
    if (typeof apiKey !== 'string') return out;
    const blob = aiModerationBlob(input.title, input.description);
    if (!blob.trim()) return out;
    const response = await fetchImpl(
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
            parts: [{ text: AI_MODERATION_SYSTEM_PROMPT }],
          },
          contents: [{
            role: 'user',
            parts: [{ text: `إعلان للتصنيف:\n${blob}` }],
          }],
        }),
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!response.ok) return out;
    const payload: unknown = await response.json();
    const candidates = isPlainObj(payload) &&
      Array.isArray(payload.candidates) ? payload.candidates : [];
    const first = candidates.length > 0 && isPlainObj(candidates[0])
      ? candidates[0] : null;
    const parts = first && isPlainObj(first.content) &&
      Array.isArray(first.content.parts) ? first.content.parts : [];
    const text = parts.slice(0, 20)
      .map((part) => isPlainObj(part) &&
        typeof part.text === 'string' && part.text.length <= 8000
        ? part.text : '')
      .join('');
    const parsed = parseAiModerationResult(text);
    if (!parsed) return out;
    out.score = parsed.score;
    out.categories = parsed.categories;
    const row: unknown = await db.prepare(
      'SELECT status, moderation_flags_json FROM listings ' +
      'WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
    ).bind(input.listingId, input.country).first();
    if (!isPlainObj(row) || typeof row.status !== 'string') {
      return out;
    }
    const now = Date.now();
    let flagsJson: string | null = null;
    let nextStatus = row.status;
    if (parsed.risky) {
      // mergeStoredFlags, not mergeModerationFlags: an
      // existing banned_word:<Arabic> flag must survive.
      flagsJson = JSON.stringify(mergeStoredFlags(
        typeof row.moderation_flags_json === 'string'
          ? row.moderation_flags_json : null,
        parsed.categories.map((c) => `ai:${c}`)));
      if (!['draft', 'rejected', 'sold', 'expired', 'deleted']
        .includes(row.status)) {
        nextStatus = 'pending_review';
      }
    }
    const updated: unknown = await db.prepare(
      'UPDATE listings SET ai_moderation_score = ?, ' +
      'ai_moderation_categories_json = ?, ' +
      'ai_moderation_reason = ?, ai_moderation_at = ?, ' +
      'moderation_flags_json = COALESCE(?, ' +
      'moderation_flags_json), status = ?, updated_at = ? ' +
      'WHERE id = ? AND country_code = ? ' +
      'AND deleted_at IS NULL',
    ).bind(parsed.score, JSON.stringify(parsed.categories),
      parsed.reason, now, flagsJson, nextStatus, now,
      input.listingId, input.country).run();
    if (changesOf(updated) <= 0) return out;
    out.status = parsed.risky ? 'flagged' : 'clean';
    if (!parsed.risky) return out;
    const found = await db.prepare(
      "SELECT id FROM users WHERE role = 'admin' " +
      "AND country_code = ? AND status = 'active' " +
      'AND deleted_at IS NULL ' +
      'ORDER BY created_at ASC, id ASC LIMIT 10',
    ).bind(input.country).all<{ id: unknown }>();
    const adminIds = safeRows(found?.results)
      .map((r) => (isPlainObj(r) ? cleanId(r.id) : null))
      .filter((id): id is string => id !== null);
    if (adminIds.length === 0) return out;
    const { notifyUser } = await import('./phase6-notifications.ts');
    const dedupe = `ai_moderation_flagged:${input.listingId}:` +
      parsed.categories.join('.');
    for (const adminId of adminIds) {
      const result = await notifyUser(env, db, {
        userId: adminId,
        country: input.country,
        kind: 'ai_moderation_flagged',
        category: 'system',
        priority: 'high',
        deepLink: '/admin?tab=moderation',
        params: {
          score: Math.trunc(parsed.score * 100),
          categories: parsed.categories.slice(0, 3).join(', '),
          listing_id: input.listingId,
          flag_codes: parsed.categories.map((c) => `ai:${c}`),
        },
        dedupeKey: dedupe.length + adminId.length + 1 <= 200
          ? `${dedupe}:${adminId}`
          : `ai_moderation_flagged:${input.listingId}:${adminId}`,
      });
      if (result.status === 'sent') out.sent += 1;
    }
  } catch { /* best-effort: listing flow never blocked */ }
  return out;
}

// Auto-approve (2026-12-29, S08-A): activate a pending_review
// listing immediately only when autoApproveDecision says every
// signal is clean (env on + risk low + zero flags + the
// deterministic content scan completed clean + AI pass ran
// clean). A deterministic flag or an incomplete content scan
// holds pending_review however clean AI says the text is. Mirrors moderator approve side effects exactly
// (published/expires/sort stamps, IndexNow,
// saved-search dispatch) so an auto-approved listing is
// indistinguishable from a human-approved one, except the
// auto_approved flag records how it activated. The UPDATE is
// status-guarded: a concurrent moderator decision always wins.
// Best-effort: any failure leaves the listing pending_review.
export async function maybeAutoApprove(
  env: Env, db: D1Database,
  input: { id: string; country: string; sellerId: string;
    status: string; riskLevel: string | null;
    flagsJson: string | null;
    contentChecked?: boolean | undefined;
    ai: { status: string; score: number | null } },
): Promise<boolean> {
  try {
    const stored = input.flagsJson === null
      ? [] : sanitizeStoredFlags(input.flagsJson);
    // A previous auto_approved stamp is provenance, not a
    // hold; every other stored flag (risk/ai/deterministic)
    // blocks. Corrupt flags read as a hold, never clean.
    const flags = stored === null ? ['corrupt_flags']
      : stored.filter((f) => f !== 'auto_approved');
    const decision = autoApproveDecision({
      envValue: (env as unknown as Record<string, unknown>)
        .LISTING_AUTO_APPROVE,
      status: input.status,
      riskLevel: input.riskLevel,
      flags,
      contentChecked: input.contentChecked === true,
      aiStatus: input.ai?.status,
      aiScore: input.ai?.score,
    });
    if (!decision.approve) return false;
    // Site-controls moderation hold: require_review_new_sellers was
    // stored by the panel and read by nobody, so auto-approve waved
    // brand-new sellers straight through. Only paid for (one control
    // row + seller signals) when the toggle is actually on; a held
    // listing simply stays pending_review for a human.
    const moderation = await readSiteControl(db, input.country, 'moderation');
    if (moderation?.require_review_new_sellers === true) {
      const seller = await db.prepare(
        'SELECT created_at, phone_verified_at, phone_proof_method, ' +
        'email_verified_at FROM users WHERE id = ? AND country_code = ?',
      ).bind(input.sellerId, input.country).first<{
        created_at: number; phone_verified_at: number | null;
        phone_proof_method: string | null;
        email_verified_at: number | null }>().catch(() => null);
      const count = async (sql: string): Promise<number> => {
        const row = await db.prepare(sql)
          .bind(input.sellerId, input.country)
          .first<{ n: number }>().catch(() => null);
        return typeof row?.n === 'number' && Number.isFinite(row.n)
          ? row.n : 0;
      };
      const [approved, deals, active, reports, ratingRow] =
        await Promise.all([
          count('SELECT COUNT(*) n FROM listings WHERE seller_id = ? ' +
            'AND country_code = ? AND published_at IS NOT NULL ' +
            'AND deleted_at IS NULL'),
          count("SELECT COUNT(*) n FROM deal_confirmations " +
            "WHERE seller_id = ? AND country_code = ? AND status = 'confirmed'"),
          count("SELECT COUNT(*) n FROM listings WHERE seller_id = ? " +
            "AND country_code = ? AND status = 'active'"),
          count("SELECT COUNT(*) n FROM reports WHERE target_id = ? " +
            "AND country_code = ? AND target_type = 'user' " +
            "AND status IN ('open','reviewing')"),
          db.prepare(
            'SELECT COALESCE(AVG(stars),0) AS avg, COUNT(*) AS n ' +
            'FROM deal_ratings WHERE subject_id = ? AND country_code = ? ' +
            "AND status = 'revealed'",
          ).bind(input.sellerId, input.country)
            .first<{ avg: number; n: number }>().catch(() => null),
        ]);
      const phoneProven = typeof seller?.phone_verified_at === 'number'
        && (seller.phone_proof_method === 'telegram_contact'
          || seller.phone_proof_method === 'sms_otp');
      const ageDays = typeof seller?.created_at === 'number'
        ? Math.max(0, Math.floor((Date.now() - seller.created_at) / 86_400_000))
        : 0;
      const trust = computeTrust({
        accountAgeDays: ageDays,
        emailVerified: typeof seller?.email_verified_at === 'number',
        phoneProven,
        phoneVerifiedAt: typeof seller?.phone_verified_at === 'number'
          ? seller.phone_verified_at : null,
        identityVerified: false,
        identityExpiresAt: null,
        licenceVerified: false,
        licenceExpiresAt: null,
        confirmedDeals: deals,
        dealRatingAvg: ratingRow && ratingRow.n > 0 ? ratingRow.avg : null,
        dealRatingCount: ratingRow?.n ?? 0,
        activeListings: active,
        vouchesReceived: 0,
        openReports: reports,
      });
      if (moderationNeedsReview(moderation, {
        created_at: seller?.created_at,
        // The listing being decided is not yet approved, so the
        // published count is exactly the prior-approved signal.
        approved_listings_count: approved,
        phone_verified: phoneProven,
        trust_score: trust.score,
      }, Date.now())) return false;
    }
    // S30: auto-approve never activates a regulated-category
    // listing the gate blocks (legacy rows included).
    const gateRow = await db.prepare(
      'SELECT category_id, attrs_json FROM listings ' +
      'WHERE id = ? AND country_code = ?',
    ).bind(input.id, input.country).first<{
      category_id: string; attrs_json: string }>();
    if (!gateRow || await regulatedGateError(
      env, db, input.country, gateRow.category_id,
      parseAttrsJson(gateRow.attrs_json))) return false;
    const now = Date.now();
    const flagsJson = JSON.stringify(mergeStoredFlags(
      input.flagsJson, ['auto_approved']));
    const updated = await db.prepare(
      "UPDATE listings SET status = 'active', " +
      'moderation_reason = NULL, moderated_at = ?, ' +
      'moderated_by = NULL, ' +
      'published_at = COALESCE(published_at, ?), ' +
      'expires_at = ?, sort_at = ?, ' +
      'moderation_flags_json = ?, ' +
      'version = version + 1, updated_at = ? ' +
      "WHERE id = ? AND country_code = ? AND seller_id = ? " +
      "AND status = 'pending_review' AND deleted_at IS NULL",
    ).bind(now, now,
      finiteNum(nextExpiryMs(now)) ?? now + 86400000, now,
      flagsJson, now, input.id, input.country, input.sellerId)
      .run();
    if (changesOf(updated) <= 0) return false;
    const row = await loadListing(db, input.id, input.country);
    if (row) {
      await indexNowHook(env, db, input.country, row);
      await dispatchIfActive(env, db, row);
    }
    return true;
  } catch { return false; }
}


// ---------------------------------------------------------------------------
// S17 unified publish pipeline: EVERY path that puts a listing in
// front of moderation -- direct create, direct edit, draft publish
// (create + edit), owner publish/republish, archive restore, copy --
// runs the same sequence: admin moderation notice (when held),
// AI moderation, auto-approve, then IndexNow + saved-search/buy/
// follow dispatch when the listing ends active. Before S17 the
// draft path (the one web/mobile actually use) skipped AI and
// auto-approve entirely, so identical payloads landed differently.
// ---------------------------------------------------------------------------
export interface PublishPipelineInput {
  id: string; country: string; sellerId: string;
  title: string; description: string;
  status: string;
  riskLevel: string | null;
  flagsJson: string | null;
  contentChecked?: boolean | undefined;
  priorFlagsJson?: string | null;
  notifyAdmins?: boolean;
}
export async function runPublishPipeline(
  env: Env, db: D1Database, input: PublishPipelineInput,
): Promise<{ status: string; autoApproved: boolean }> {
  if (input.status === 'pending_review' && input.notifyAdmins !== false) {
    await notifyAdminsModerationFlagged(env, db, {
      country: input.country, listingId: input.id, title: input.title,
      flagsJson: input.flagsJson,
      priorFlagsJson: input.priorFlagsJson ?? null,
    });
  }
  const ai = await aiModerateListing(env, db, {
    country: input.country, listingId: input.id,
    title: input.title, description: input.description,
  });
  const autoApproved = await maybeAutoApprove(env, db, {
    id: input.id, country: input.country, sellerId: input.sellerId,
    status: input.status, riskLevel: input.riskLevel,
    flagsJson: input.flagsJson,
    contentChecked: input.contentChecked, ai,
  });
  // Lightweight core-column read (not loadListing's full join):
  // the pipeline must also run on draft-publish databases that
  // predate later listing columns.
  const row = await db.prepare(
    'SELECT id, country_code, seller_id, category_id, city_id, ' +
    'title, price_minor, status, slug FROM listings ' +
    'WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(input.id, input.country).first<{
    id: string; country_code: string; seller_id: string;
    category_id: string; city_id: string; title: string;
    price_minor: number | null; status: string; slug: string }>()
    .catch(() => null);
  const status = row?.status ?? input.status;
  if (row && status === 'active' && !autoApproved) {
    // Became/stayed public without auto-approve dispatching:
    // IndexNow + alert dispatch (stamp-guarded, so a listing that
    // was already dispatched is a no-op).
    await indexNowHook(env, db, input.country, row);
    await dispatchIfActive(env, db, row);
  } else if (row && input.status === 'pending_review' &&
      status === 'pending_review') {
    // Held for review: make sure a previously indexed URL is
    // recrawled and dropped from the index.
    await indexNowHook(env, db, input.country, row);
  }
  return { status, autoApproved };
}

/** taxonomy_options alias map for canonicalization:
 *  fieldKey -> { lowercased value_key/label_ar/label_en -> value_key }
 *  for the values actually supplied, read country-fenced from the
 *  same tables the posting pickers and search filters serve.
 *  Set-key mapping mirrors the picker contract: catalog cars/phones
 *  fields read `<catalog>.<field>`, other catalogs read the catalog
 *  set itself (electronics_brands...), everything else reads
 *  `<rootCategory>.<field>`. Empty on pre-0080/failure.
 *
 *  Parent/subcategory law (post-740 audit): a child option only
 *  canonicalizes under its own parent_value (model under its
 *  brand, trim under `brand|model`) and its own subcategory_key.
 *  The old map ignored both, so brand=Toyota + model=Civic stored
 *  a Honda model under a Toyota (invisible to the Toyota+Civic
 *  filter, polluting Honda's), a label shared by two parents
 *  mapped to whichever row the DB returned first, and a boats
 *  condition value could canonicalize a car. Now: matching-parent
 *  rows win, an alias with several distinct canonicals under the
 *  matching parent is left unmapped (never guessed), and a
 *  supplied child whose every candidate belongs to another
 *  supplied parent is reported in `mismatches` for a 422. */
async function loadTaxonomyAliases(
  db: D1Database, country: string, rootSlug: string,
  fields: Array<Record<string, unknown>>,
  attrs: Record<string, unknown>,
  subcategory: string | null,
): Promise<{
  aliases: Record<string, Record<string, string>>;
  mismatches: string[];
}> {
  const out: Record<string, Record<string, string>> = {};
  const mismatches: string[] = [];
  try {
    const setToFields = new Map<string, Set<string>>();
    const wanted = new Set<string>();
    const suppliedByField = new Map<string, string[]>();
    for (const field of fields) {
      const key = typeof field.key === 'string' ? field.key : '';
      if (!key || key.length > 128 || !(key in attrs)) continue;
      const raw = attrs[key];
      const scalars = Array.isArray(raw) ? raw.slice(0, 50) : [raw];
      let any = false;
      for (const v of scalars) {
        if ((typeof v === 'string' || typeof v === 'number') &&
            String(v).trim() && String(v).length <= 200) {
          const norm = String(v).trim().toLowerCase();
          wanted.add(norm);
          const list = suppliedByField.get(key) ?? [];
          if (!list.includes(norm)) list.push(norm);
          suppliedByField.set(key, list);
          any = true;
        }
      }
      if (!any) continue;
      const catalog = typeof field.catalog === 'string'
        ? field.catalog : '';
      const sets = catalog === 'cars' || catalog === 'phones'
        ? [`${catalog}.${key}`]
        : catalog ? [catalog]
        : rootSlug ? [`${rootSlug}.${key}`] : [];
      if (rootSlug) sets.push(`${rootSlug}.${key}`);
      for (const setKey of sets) {
        if (!/^[A-Za-z0-9._-]{1,80}$/.test(setKey)) continue;
        if (!setToFields.has(setKey)) setToFields.set(setKey, new Set());
        setToFields.get(setKey)!.add(key);
      }
    }
    const setKeys = [...setToFields.keys()].slice(0, 40);
    if (!setKeys.length || !wanted.size) return { aliases: out, mismatches };
    // One targeted query per set with only that set's supplied
    // values: the old single query matched every supplied value
    // against every set under one LIMIT 1000, so a common value
    // (year 2024, trim XLE, storage 256GB) flooded the result and
    // truncated away the brand/model rows canonicalization needed.
    const perSet = await Promise.all(setKeys.map(async (setKey) => {
      const vals = [...new Set(
        [...(setToFields.get(setKey) ?? [])]
          .flatMap((f) => (suppliedByField.get(f) ?? []).flatMap((v) => {
            // Arabic brand labels resolve through the legacy alias
            // table (DB label_ar is the proper name), so fetch the
            // stable-key row too or the parent never resolves.
            const legacy: unknown = legacyValueAliasTarget(f, v);
            return typeof legacy === 'string' && legacy
              ? [v, legacy.toLowerCase()] : [v];
          })),
      )].slice(0, 64);
      if (!vals.length) return [];
      // Each value binds 3x (value_key/label_ar/label_en) plus
      // country + set_key: 64 values in one statement = 194 binds,
      // over D1's 100-parameter ceiling, so a multi-value field
      // with >32 values failed canonicalization outright. Chunk
      // by 30 (2 + 3*30 = 92 binds) and keep every value.
      const rows: Array<Record<string, unknown>> = [];
      for (let i = 0; i < vals.length; i += 30) {
        const chunk = vals.slice(i, i + 30);
        const valMarks = chunk.map(() => '?').join(', ');
        const { results } = await db.prepare(
          'SELECT country_code, set_key, subcategory_key, parent_value, ' +
          'value_key, label_ar, label_en, is_active FROM taxonomy_options ' +
          "WHERE country_code IN (?, '*') AND set_key = ? " +
          `AND (lower(value_key) IN (${valMarks}) ` +
          `OR lower(label_ar) IN (${valMarks}) ` +
          `OR lower(label_en) IN (${valMarks})) LIMIT 1000`,
        ).bind(country, setKey, ...chunk, ...chunk, ...chunk)
          .all<Record<string, unknown>>();
        if (Array.isArray(results)) rows.push(...results);
      }
      return rows;
    }));
    const results = perSet.flat();
    // Country row beats universal; an inactive country row excludes
    // the value for this country only (never canonicalize into it).
    const winners = new Map<string, Record<string, unknown>>();
    for (const row of Array.isArray(results) ? results : []) {
      if (!isPlainObj(row)) continue;
      const scope = [row.set_key, row.subcategory_key ?? '',
        row.parent_value ?? '', row.value_key].join('|');
      const prev = winners.get(scope);
      if (!prev || (prev.country_code === '*' &&
          row.country_code === country)) {
        winners.set(scope, row);
      }
    }
    type Candidate = { canonical: string; parent: string; aliases: string[] };
    const candidates = new Map<string, Map<string, Candidate[]>>();
    for (const row of winners.values()) {
      if (row.is_active === 0 || row.is_active === false) continue;
      const rowSub = typeof row.subcategory_key === 'string'
        ? row.subcategory_key : '';
      if (subcategory && rowSub && rowSub !== subcategory) continue;
      const setKey = typeof row.set_key === 'string' ? row.set_key : '';
      const valueKey = typeof row.value_key === 'string'
        ? row.value_key : '';
      if (!valueKey || valueKey.length > 200) continue;
      // One stored form for the manual row everywhere: 'other'
      // (some catalog variant rows still carry 'Other').
      const canonical = valueKey.toLowerCase() === 'other'
        ? 'other' : valueKey;
      const parent = typeof row.parent_value === 'string'
        ? row.parent_value : '';
      const aliases: string[] = [];
      for (const alias of [row.value_key, row.label_ar, row.label_en]) {
        if (typeof alias === 'string' && alias.trim()) {
          const norm = alias.trim().toLowerCase();
          if (!aliases.includes(norm)) aliases.push(norm);
        }
      }
      for (const fieldKey of setToFields.get(setKey) ?? []) {
        if (!candidates.has(fieldKey)) candidates.set(fieldKey, new Map());
        const byAlias = candidates.get(fieldKey)!;
        for (const norm of aliases) {
          const list = byAlias.get(norm) ?? [];
          if (!list.some((c) => c.canonical === canonical &&
              c.parent === parent)) {
            list.push({ canonical, parent, aliases });
          }
          byAlias.set(norm, list);
        }
      }
    }
    // Values the supplied attrs resolve to, for parent matching:
    // every raw supplied scalar plus the canonical of any supplied
    // alias that is unambiguous before parent filtering (brand
    // label -> 'Toyota', which is what model.parent_value names).
    const resolved = new Set<string>(wanted);
    const resolvedByField = new Map<string, Set<string>>();
    for (const [fieldKey, supplied] of suppliedByField) {
      const mine = new Set<string>();
      for (const norm of supplied) {
        const legacy: unknown = legacyValueAliasTarget(fieldKey, norm);
        if (typeof legacy === 'string' && legacy) {
          mine.add(legacy.toLowerCase());
          resolved.add(legacy.toLowerCase());
        }
        const cands = candidates.get(fieldKey)?.get(norm) ?? [];
        const canonicals = [...new Set(cands.map((c) => c.canonical))];
        if (canonicals.length === 1) {
          mine.add((canonicals[0] as string).toLowerCase());
          resolved.add((canonicals[0] as string).toLowerCase());
        }
      }
      resolvedByField.set(fieldKey, mine);
    }
    const parentMatches = (parent: string): boolean =>
      parent === '' || parent.split('|')
        .every((part) => resolved.has(part.trim().toLowerCase()));
    for (const [fieldKey, supplied] of suppliedByField) {
      const byAlias = candidates.get(fieldKey);
      if (!byAlias) continue;
      // Only a resolved parent field proves a mismatch: model
      // sits under brand, trim/storage/color under model. An
      // unresolved parent (manual/unknown value) proves nothing,
      // and unrelated resolved fields (transmission, color...)
      // must never manufacture a parent mismatch.
      const parentField = fieldKey === 'model' ? 'brand'
        : ['trim', 'storage', 'color'].includes(fieldKey) ? 'model'
        : null;
      const parentResolved = parentField !== null &&
        suppliedByField.has(parentField) &&
        (resolvedByField.get(parentField)?.size ?? 0) > 0;
      // Emit aliases from parent-matching rows only, and only
      // where they name one canonical (never guess a shared label).
      const emit = new Map<string, Set<string>>();
      for (const norm of supplied) {
        const cands = byAlias.get(norm) ?? [];
        if (!cands.length) continue;
        const matching = cands.filter((c) => parentMatches(c.parent));
        if (!matching.length) {
          if (parentResolved && !mismatches.includes(fieldKey)) {
            mismatches.push(fieldKey);
          }
          continue;
        }
        for (const cand of matching) {
          for (const alias of cand.aliases) {
            const set = emit.get(alias) ?? new Set<string>();
            set.add(cand.canonical);
            emit.set(alias, set);
          }
        }
      }
      for (const [alias, canonicals] of emit) {
        if (canonicals.size !== 1) continue;
        if (!out[fieldKey]) out[fieldKey] = {};
        out[fieldKey][alias] = [...canonicals][0] as string;
      }
    }
  } catch {
    return { aliases: {}, mismatches: [] };
  }
  return { aliases: out, mismatches };
}

/** Server-side category attrs contract (S17): merge parent +
 *  subcategory schema fields and validate the listing attrs.
 *  Returns an error Response (422 with field names) or null.
 *  A category with no schema imposes nothing; a schema that fails
 *  to load fails closed only when the category row itself is gone
 *  (validateCategoryCity already proved it exists). */
export async function validateCategoryAttrs(
  db: D1Database, country: string, categoryId: string,
  attrs: Record<string, unknown>,
  options: { pruneOnly?: boolean } = {},
): Promise<Response | null> {
  const cat = await db.prepare(
    'SELECT id, parent_id, slug, attrs_schema_json FROM categories ' +
    'WHERE id = ? AND country_code = ? AND is_active = 1',
  ).bind(categoryId, country).first<{
    id: string; parent_id: string | null; slug: string;
    attrs_schema_json: string | null }>();
  if (!cat || cat.id !== categoryId) {
    return errorJson(422, 'category_not_in_country',
      'category_not_in_country', { country });
  }
  let subcategory: string | null = null;
  let rootSlug = typeof cat.slug === 'string' ? cat.slug : '';
  let fields: Record<string, unknown>[] = [];
  if (cat.parent_id) {
    subcategory = typeof cat.slug === 'string' ? cat.slug : null;
    const parent = await db.prepare(
      'SELECT slug, attrs_schema_json FROM categories ' +
      'WHERE id = ? AND country_code = ? AND is_active = 1',
    ).bind(cat.parent_id, country)
      .first<{ slug: string; attrs_schema_json: string | null }>();
    if (parent) {
      if (typeof parent.slug === 'string' && parent.slug) {
        rootSlug = parent.slug;
      }
      fields = [
        ...applyTaxonomyScope(
          schemaFieldsOf(parent.attrs_schema_json), rootSlug, '', country),
        ...applyTaxonomyScope(
          schemaFieldsOf(cat.attrs_schema_json), rootSlug,
          subcategory ?? '', country),
      ];
    } else {
      fields = applyTaxonomyScope(
        schemaFieldsOf(cat.attrs_schema_json), rootSlug,
        subcategory ?? '', country);
    }
  } else {
    fields = applyTaxonomyScope(
      schemaFieldsOf(cat.attrs_schema_json), rootSlug, '', country);
    // A root-category publish bypassed every subcategory-scoped
    // required field (brand/model/year...) because scoped fields
    // do not apply without a subcategory -- and the listing then
    // never appears under subcategory search/filters. When the
    // category actually has subcategories in this country, the
    // listing must name one (category_id = the subcategory row,
    // which draft publish already resolves from the slug).
    // pruneOnly paths (copy/story/relist/import) and story format
    // keep their exemption; a category with no children imposes
    // nothing.
    if (!options.pruneOnly && attrs.is_story !== true) {
      const child = await db.prepare(
        'SELECT id FROM categories WHERE parent_id = ? ' +
        'AND country_code = ? AND is_active = 1 LIMIT 1',
      ).bind(categoryId, country).first<{ id: string }>();
      if (child && typeof child.id === 'string' && child.id) {
        return errorJson(422, 'subcategory_required',
          'subcategory_required', { category: rootSlug });
      }
    }
  }
  if (fields.length === 0) return null;
  // Taxonomy single-source law: canonicalize stored values to the
  // taxonomy_options value_key vocabulary the posting pickers and
  // the search filters both read, BEFORE validation/storage, on
  // every write path that funnels through here (create, edit,
  // draft publish). The DB lookup is targeted at the supplied
  // values only and country-fenced (universal '*' rows + this
  // country's overrides; a country is_active=0 exclusion wins and
  // never canonicalizes into the excluded value). Pre-0080 or any
  // DB failure degrades to schema + legacy-alias canonicalization.
  const { aliases: dbAliases, mismatches } = await loadTaxonomyAliases(
    db, country, rootSlug, fields, attrs, subcategory);
  // A child value that exists only under a different supplied
  // parent (Toyota + Civic) is a posting error, not a listing:
  // storing it would make it invisible to its own brand+model
  // filter. pruneOnly copies of legacy rows keep their raw value
  // instead of being held hostage (canonicalization above already
  // refused to map it into the wrong parent).
  if (mismatches.length && !options.pruneOnly) {
    return errorJson(422, 'attrs_invalid', 'attrs_invalid', {
      errors: mismatches.map((f) => `attrs.${f}_parent_mismatch`),
    });
  }
  // Stored attrs must belong to the subcategory: drop known
  // taxonomy keys scoped to other subcategories (union-form
  // contamination) before canonicalizing/validating/storing.
  pruneInapplicableAttrs(fields, attrs, subcategory);
  Object.assign(attrs, canonicalizeAttrsAgainstSchema(
    fields, attrs, subcategory, dbAliases));
  // Copy/repost of a legacy listing: prune contamination and
  // canonicalize, but do not hold the copy hostage to required
  // fields added since the original was posted.
  if (options.pruneOnly) return null;
  const verdict = validateAttrsAgainstSchema(fields, attrs, subcategory);
  if (verdict.ok) return null;
  return errorJson(422, 'attrs_invalid', 'attrs_invalid',
    { errors: verdict.errors });
}

// ---------------------------------------------------------------------------
// S17 safe media: listing media must be platform media. A URL is
// platform media only when it sits under the configured R2 public
// base AND its key parses as this country's listing-scope key AND
// a ready media_assets row owned by the seller backs it. Anything
// else (external hotlink, another seller's media, fabricated key)
// is rejected at publish/create/edit -- never stored, never
// hotlinked, never outside moderation/EXIF control. Accepted media
// is linked (media_assets.listing_id) so delete/archive/retention
// can account for its bytes.
// ---------------------------------------------------------------------------
export interface ListingMediaRef { url: string; kind: string }
export function collectListingMediaRefs(
  attrs: Record<string, unknown>,
  extra?: { images?: unknown; videos?: unknown },
): ListingMediaRef[] {
  const refs: ListingMediaRef[] = [];
  const push = (raw: unknown, kind: string) => {
    if (Array.isArray(raw)) {
      for (const u of raw.slice(0, 40)) {
        if (typeof u === 'string' && u.trim()) {
          refs.push({ url: u.trim(), kind });
        }
      }
    } else if (typeof raw === 'string' && raw.trim()) {
      refs.push({ url: raw.trim(), kind });
    }
  };
  push(extra?.images ?? attrs.images, 'image');
  push(extra?.videos ?? attrs.videos, 'video');
  push(attrs.model_3d_url, 'document');
  return refs;
}

export function platformMediaKey(
  env: Env, url: string, country: string,
): string | null {
  const base = publicBaseUrl(env as unknown as Record<string, unknown>);
  if (!base || typeof url !== 'string') return null;
  const clean = url.split(/[?#]/)[0]!;
  if (!clean.startsWith(base + '/')) return null;
  let key: string;
  try {
    key = clean.slice(base.length + 1).split('/')
      .map((seg) => decodeURIComponent(seg)).join('/');
  } catch { return null; }
  const parsed = parseMediaKey(key, country);
  if (!parsed || parsed.scope !== 'listing' || parsed.role !== 'main') {
    return null;
  }
  return key;
}

/** Validate refs and link their media rows to the listing.
 *  Returns an error Response or null. Linking is idempotent and
 *  never steals media already linked to another listing of the
 *  same seller (copy shares rows by reference; retention purge
 *  reference-counts keys before deleting bytes). */
export async function linkListingMedia(
  env: Env, db: D1Database,
  input: { listingId: string; country: string; sellerId: string;
    refs: ListingMediaRef[] },
): Promise<Response | null> {
  const seen = new Set<string>();
  for (const ref of input.refs) {
    if (seen.has(ref.url)) continue;
    seen.add(ref.url);
    const key = platformMediaKey(env, ref.url, input.country);
    if (key === null) {
      return errorJson(422, 'external_media_url', 'external_media_url',
        { errors: ['external_media_url'] });
    }
    const row = await db.prepare(
      'SELECT id, owner_id, listing_id, kind, status FROM media_assets ' +
      'WHERE r2_key = ? AND country_code = ? AND deleted_at IS NULL',
    ).bind(key, input.country).first<{
      id: string; owner_id: string; listing_id: string | null;
      kind: string; status: string }>();
    if (!row || row.owner_id !== input.sellerId ||
        row.status !== 'ready' || row.kind !== ref.kind) {
      return errorJson(422, 'media_not_owned', 'media_not_owned',
        { errors: ['media_not_owned'] });
    }
    if (row.listing_id === null) {
      await db.prepare(
        'UPDATE media_assets SET listing_id = ? WHERE id = ? ' +
        'AND country_code = ? AND listing_id IS NULL',
      ).bind(input.listingId, row.id, input.country).run();
    }
  }
  return null;
}

/** Pre-insert variant: validate refs without linking yet (the
 *  listing row does not exist). Same rejection law. */
export async function validateListingMediaRefs(
  env: Env, db: D1Database,
  input: { country: string; sellerId: string;
    refs: ListingMediaRef[] },
): Promise<Response | null> {
  // listingId placeholder never binds: link only updates rows with
  // listing_id IS NULL to that id, so validate against a sentinel
  // would steal the link. Validate read-only instead.
  const seen = new Set<string>();
  for (const ref of input.refs) {
    if (seen.has(ref.url)) continue;
    seen.add(ref.url);
    const key = platformMediaKey(env, ref.url, input.country);
    if (key === null) {
      return errorJson(422, 'external_media_url', 'external_media_url',
        { errors: ['external_media_url'] });
    }
    const row = await db.prepare(
      'SELECT id, owner_id, kind, status FROM media_assets ' +
      'WHERE r2_key = ? AND country_code = ? AND deleted_at IS NULL',
    ).bind(key, input.country).first<{
      id: string; owner_id: string; kind: string; status: string }>();
    if (!row || row.owner_id !== input.sellerId ||
        row.status !== 'ready' || row.kind !== ref.kind) {
      return errorJson(422, 'media_not_owned', 'media_not_owned',
        { errors: ['media_not_owned'] });
    }
  }
  return null;
}

/** Proactive fraud evaluation on high publish velocity
 *  (S08): the fraud score already prices velocity
 *  (phase5-trust fraudScore: >5 listings/1h, >20/24h are its
 *  top velocity bands) but nothing evaluated the account at
 *  publish time, so a velocity burst only surfaced on a later
 *  report/block. Crossing either band now runs evaluateFraud,
 *  which queues a HUMAN-review alert at/above threshold and
 *  never bans/hides anything (auto_action 'none'). Fail-safe:
 *  any error here is swallowed -- publishing never breaks or
 *  rolls back because the fraud queue hiccuped. */
export async function maybeEvaluateFraudAfterCreate(
  db: D1Database, country: string, sellerId: string, now: number,
): Promise<boolean> {
  try {
    const row = await db.prepare(
      'SELECT ' +
      '(SELECT COUNT(*) FROM listings WHERE country_code = ? ' +
      '  AND seller_id = ? AND deleted_at IS NULL ' +
      '  AND created_at >= ?) AS last_hour, ' +
      '(SELECT COUNT(*) FROM listings WHERE country_code = ? ' +
      '  AND seller_id = ? AND deleted_at IS NULL ' +
      '  AND created_at >= ?) AS last_24h',
    ).bind(country, sellerId, now - 3600_000,
      country, sellerId, now - 86400_000)
      .first<{ last_hour: number; last_24h: number }>();
    const lastHour = typeof row?.last_hour === 'number'
      ? row.last_hour : 0;
    const last24h = typeof row?.last_24h === 'number'
      ? row.last_24h : 0;
    if (!(lastHour > 5 || last24h > 20)) return false;
    const { evaluateFraud } = await import('./phase5-trust.ts');
    await evaluateFraud(db, country, sellerId);
    return true;
  } catch { return false; }
}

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
  if (!value.draft) {
    const controlGate = await siteControlWriteGate(
      actor.db, country,
      [taxonomy.categorySlug, taxonomy.parentSlug],
      { checkCatalog: true });
    if (controlGate) return controlGate;
  }
  if (value.client_id) {
    const existing = await actor.db
      .prepare('SELECT id FROM listings WHERE seller_id = ? AND client_id = ? AND country_code = ? AND deleted_at IS NULL')
      .bind(actor.user.id, value.client_id, country)
      .first<{ id: string }>();
    if (existing) {
      if (cleanId(existing.id) === null) return internalError();
      const row = await loadListing(actor.db, existing.id, country);
      if (!row) return listingNotFound();
      return jsonNoStore({ ...publicListing(row), deduped: true,
        risk_summary: await storedRiskSummary(
          actor.db, existing.id) });
    }
  }
  // S32b giveaway gate (U-083): pledge/blocked-category/money-demand/
  // cap rules + relist block, shared with draft-publish. A giveaway
  // create is forced to the intentional labelled zero before insert;
  // the 0067 columns land right after the listing row.
  const giveawayGate = await giveawayCreateGate(actor.db, {
    country, sellerId: actor.user.id, categoryId: value.category_id!,
    title: value.title!, description: value.description ?? '',
    container: {
      ...body,
      listing_mode: body.listing_mode
        ?? (isPlainObj(value.attrs) ? value.attrs.listing_mode : undefined),
      listing_format: body.listing_format
        ?? (isPlainObj(value.attrs) ? value.attrs.listing_format : undefined),
    },
    priceMinor: value.price_minor ?? null,
    priceType: value.price_type ?? 'fixed',
  });
  if ('error' in giveawayGate) return giveawayGate.error;
  if (giveawayGate.giveaway) {
    value.price_minor = 0;
    value.price_type = 'free';
  }
  const identifiers = await extractIdentifiers(
    body, isPlainObj(value.attrs) ? value.attrs : {}, {}, false);
  if (identifiers.error) return identifiers.error;
  const captionsGate = applyCaptionsToAttrs(body, identifiers.attrs);
  if (captionsGate.error) {
    return errorJson(422, captionsGate.error, captionsGate.error);
  }
  if (giveawayGate.giveaway) identifiers.attrs.price_mode = 'free';
  // S17: category attrs contract + platform-media-only, enforced
  // server-side before anything is stored.
  const attrsError = await validateCategoryAttrs(
    actor.db, country, value.category_id!, identifiers.attrs);
  if (attrsError) return attrsError;
  if (!value.draft) {
    const gateError = await regulatedGateError(
      env, actor.db, country, value.category_id!, identifiers.attrs);
    if (gateError) return gateError;
  }
  const mediaRefs = collectListingMediaRefs(identifiers.attrs,
    { images: body.images, videos: body.videos });
  const mediaError = await validateListingMediaRefs(env, actor.db, {
    country, sellerId: actor.user.id, refs: mediaRefs });
  if (mediaError) return mediaError;
  const now = Date.now();
  // S04: an auction payload must carry valid terms and lands with
  // its auction row in the same batch; malformed terms are a 400,
  // never a silent fixed-price listing.
  const auctionParsed = parseAuctionTerms(
    body, identifiers.attrs, now, value.price_minor ?? null,
    countryRow.currency_code);
  if (auctionParsed && 'error' in auctionParsed) {
    return errorJson(400, 'auction_terms_invalid', 'auction_terms_invalid');
  }
  const auctionTerms = auctionParsed?.terms ?? null;
  const percentileJson = await computePricePercentileJson(actor.db, {
    country, categoryId: value.category_id!, cityId: value.city_id!,
    priceMinor: value.price_minor ?? null,
    priceType: value.price_type ?? 'fixed',
    currencyCode: countryRow.currency_code, excludeId: null, now,
  });
  const duplicateSignal = await duplicateIdentifierSignal(
    actor.db, identifiers.records, {
      country, sellerId: actor.user.id, excludeId: null,
      subjectCreatedAt: null,
    });
  const riskSignalsJson = await computeRiskSignalsJson(actor.db, {
    country, sellerId: actor.user.id, excludeId: null,
    title: value.title!, description: value.description ?? '',
    priceMinor: value.price_minor ?? null, percentileJson,
    categoryId: value.category_id!, attrs: identifiers.attrs,
    // Create-time photo observation (watch-0027, backend
    // create law server.py 14000): body.images fingerprinted
    // like risk-preview, absent -> [] -> all-false derives.
    // Platform-base URLs resolve by r2_key/content hash;
    // external/gone/thumb stay unobserved, score null.
    draftImages: body.images ?? [],
    draftMediaBase: publicBaseUrl(
      env as unknown as Record<string, unknown>),
  });
  // No media is attached at create; observation is from the
  // supplied draft URLs only, exactly like the preview the
  // seller just saw. Unresolvable URLs keep this all-null.
  const riskFields = riskStorageFields(
    riskSignalsJson, duplicateSignal, now);
  const id = crypto.randomUUID();
  const tokenized: unknown = tokenize(value.title!);
  const slugTokens = (Array.isArray(tokenized)
    ? tokenized.filter((t): t is string => typeof t === 'string') : [])
    .slice(0, 8).join('-').slice(0, 60);
  const slug = (slugTokens ? slugTokens + '-' : '') + id.slice(0, 8);
  const createDecision = riskHoldDecision({
    existingStatus: value.draft ? 'draft' : 'pending_review',
    nextStatus: value.draft ? 'draft' : 'pending_review',
    existingFlagsJson: null, riskFields,
  });
  const status = createDecision.status;
  const insertListingStmt = actor.db
    .prepare(
      'INSERT INTO listings (id, country_code, seller_id, category_id, city_id, ' +
        'region_id, district_id, slug, ' +
        'title, description, title_norm, desc_norm, price_minor, currency_code, ' +
        'price_type, condition, status, attrs_json, lat, lng, contact_hidden, ' +
        'show_phone, sort_at, created_at, updated_at, client_id, ' +
        'price_updated_at, price_percentile_json, identifiers_json, ' +
        'duplicate_identifier_other_seller, risk_signals_json, ' +
        'risk_score, risk_level, risk_reasons_json, ' +
        'risk_computed_at, moderation_flags_json) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(
      id, country, actor.user.id, value.category_id, value.city_id,
      taxonomy.regionId, taxonomy.districtId, slug,
      value.title, value.description ?? '',
      normalizeArabic(value.title!), normalizeArabic(value.description ?? ''),
      value.price_minor ?? auctionTerms?.start_price_minor ?? null,
      countryRow.currency_code,
      auctionTerms ? 'auction' : (value.price_type ?? 'fixed'),
      value.condition ?? null, status,
      JSON.stringify(identifiers.attrs), value.lat ?? null, value.lng ?? null,
      value.contact_hidden ?? 0, value.show_phone ?? 1, now, now, now,
      value.client_id ?? null, now, percentileJson,
      identifiers.records && Object.keys(identifiers.records).length
        ? JSON.stringify(identifiers.records) : null,
      duplicateSignal, riskSignalsJson,
      riskFields.score, riskFields.level, riskFields.reasonsJson,
      riskFields.computedAt, createDecision.flagsJson,
    );
  await (auctionTerms
    ? actor.db.batch([insertListingStmt, auctionInsertStatement(
        actor.db, { listingId: id, country, sellerId: actor.user.id,
          currencyCode: countryRow.currency_code, terms: auctionTerms,
          now })])
    : insertListingStmt.run())
    .catch(async (err: unknown) => {
      // Concurrent retry lost the unique race: replay the winner.
      if (!value.client_id || !/unique|constraint/i.test(String((err as Error)?.message ?? err))) throw err;
      const winner = await actor.db
        .prepare('SELECT id FROM listings WHERE seller_id = ? AND client_id = ? AND country_code = ?')
        .bind(actor.user.id, value.client_id, country)
        .first<{ id: string }>();
      if (!winner || cleanId(winner.id) === null) throw err;
      return { meta: { changes: 0 }, dedupedId: winner.id };
    });
  const dedupedRow = value.client_id
    ? await actor.db
        .prepare('SELECT id FROM listings WHERE seller_id = ? AND client_id = ? AND country_code = ?')
        .bind(actor.user.id, value.client_id, country)
        .first<{ id: string }>()
    : null;
  if (dedupedRow && dedupedRow.id !== id) {
    if (cleanId(dedupedRow.id) === null) return internalError();
    const row = await loadListing(actor.db, dedupedRow.id, country);
    if (!row) return listingNotFound();
    return jsonNoStore({ ...publicListing(row), deduped: true,
      risk_summary: riskSummaryForPublish(
        riskFields, riskSignalsJson) });
  }
  // S32b: persist the 0067 giveaway columns on the new row before
  // the publish pipeline can make it public.
  if (giveawayGate.giveaway) {
    await applyGiveawayColumns(actor.db, id, country,
      giveawayGate.giveaway);
  }
  // S08: high publish velocity proactively evaluates the
  // account for the human fraud queue (never auto-ban,
  // fail-safe -- see maybeEvaluateFraudAfterCreate).
  await maybeEvaluateFraudAfterCreate(
    actor.db, country, actor.user.id, now);
  // 0043: fingerprint the supplied image URLs onto the new
  // listing so a later external/gone-URL draft can observe
  // an exact-URL duplicate/reuse (backend media_hashes).
  await storeListingUrlHashes(
    actor.db, country, id, body.images, now);
  await linkListingMedia(env, actor.db, {
    listingId: id, country, sellerId: actor.user.id, refs: mediaRefs });
  await runPublishPipeline(env, actor.db, {
    id, country, sellerId: actor.user.id,
    title: value.title ?? '', description: value.description ?? '',
    status, riskLevel: riskFields.level,
    flagsJson: createDecision.flagsJson,
    contentChecked: riskFields.contentChecked, priorFlagsJson: null,
  });
  const row = await loadListing(actor.db, id, actor.user.country_code);
  if (!row) return internalError();
  return jsonNoStore({ ...publicListing(row),
    ...(giveawayGate.giveaway ? {
      giveaway_block: {
        kind: giveawayGate.giveaway.kind,
        condition: giveawayGate.giveaway.condition,
        pickup_only: giveawayGate.giveaway.pickup_only,
        state: giveawayGate.giveaway.state,
        intentional_zero_price: true,
      },
    } : {}),
    ...(auctionTerms ? {
      auction_state: await auctionStateForListing(
        actor.db, id, country, Date.now()),
      is_auction: true, listing_format: 'auction',
    } : {}),
    risk_summary: riskSummaryForPublish(
      riskFields, riskSignalsJson) }, 201);
}

export async function loadListing(
  db: D1Database, id: string, country?: string,
): Promise<ListingJoinRow | null> {
  if (cleanId(id) === null || typeof db?.prepare !== 'function') return null;
  // Country is part of identity (100% isolation): every caller that
  // knows the acting country must pass it, so a same-seller row
  // filed under another country is indistinguishable from missing
  // instead of editable/copyable through this country's session.
  const fenced = typeof country === 'string' && country.length > 0;
  const row = await db
    .prepare(
      `SELECT ${LISTING_COLUMNS} FROM listings l JOIN users u ON u.id = l.seller_id ` +
        'WHERE l.id = ? AND l.deleted_at IS NULL' +
        (fenced ? ' AND l.country_code = ?' : ''),
    )
    .bind(...(fenced ? [id, country] : [id]))
    .first<ListingJoinRow>();
  return listingRowSane(row) && row.id === id &&
    (!fenced || row.country_code === country) ? row : null;
}

async function loadOwnedListing(
  actor: Actor,
  id: string,
): Promise<ListingJoinRow | { error: Response }> {
  const row = await loadListing(actor.db, id, actor.user.country_code);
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
  let editSlugs: Array<string | null> = [null, null];
  if (value.category_id !== undefined || value.city_id !== undefined ||
      value.district_id !== undefined) {
    const taxonomy = await validateCategoryCity(
      actor.db, existing.country_code, categoryId, cityId, districtId,
    );
    if (taxonomy.error) return taxonomy.error;
    regionId = taxonomy.regionId;
    editSlugs = [taxonomy.categorySlug, taxonomy.parentSlug];
  }
  const priceType = value.price_type ?? existing.price_type;
  let priceMinor = value.price_minor !== undefined ? value.price_minor : existing.price_minor;
  if (priceType === 'free') priceMinor = 0;
  if ((priceType === 'fixed' || priceType === 'negotiable') && priceMinor === null) {
    return errorJson(400, 'validation_failed', 'validation_failed', {
      errors: ['price_required'],
    });
  }
  // S32b: a stored giveaway keeps its intentional zero on edit.
  const giveawayLock = await giveawayEditGuard(
    actor.db, existing.country_code, id, priceMinor, priceType);
  if (giveawayLock) return giveawayLock;
  const title = value.title ?? existing.title;
  const description = value.description ?? existing.description;
  const changed: string[] = [];
  if (title !== existing.title) changed.push('title');
  if (description !== existing.description) changed.push('description');
  if (categoryId !== existing.category_id) changed.push('category_id');
  if (cityId !== existing.city_id) changed.push('city_id');
  if (districtId !== (existing.district_id ?? null)) changed.push('district_id');
  const existingAttrs: Record<string, unknown> = (() => {
    try {
      const parsed: unknown = JSON.parse(existing.attrs_json);
      return isPlainObj(parsed) ? parsed : {};
    } catch { return {}; }
  })();
  const identifiers = await extractIdentifiers(
    body,
    value.attrs !== undefined && isPlainObj(value.attrs)
      ? value.attrs : existingAttrs,
    await storedIdentifiers(actor.db, id, existing.country_code),
    true);
  if (identifiers.error) return identifiers.error;
  const captionsGate = applyCaptionsToAttrs(body, identifiers.attrs);
  if (captionsGate.error) {
    return errorJson(422, captionsGate.error, captionsGate.error);
  }
  // S17: attrs contract re-checked when the edit touches attrs or
  // category (a title-only edit of a legacy listing is not held
  // hostage to a schema that gained required fields since).
  if (value.attrs !== undefined || value.category_id !== undefined) {
    const attrsError = await validateCategoryAttrs(
      actor.db, existing.country_code, categoryId, identifiers.attrs);
    if (attrsError) return attrsError;
  }
  const mediaRefs = collectListingMediaRefs(identifiers.attrs,
    { images: body.images, videos: body.videos });
  const mediaSupplied = Array.isArray(body.images) ||
    Array.isArray(body.videos) || value.attrs !== undefined;
  if (mediaSupplied) {
    const mediaError = await validateListingMediaRefs(env, actor.db, {
      country: existing.country_code, sellerId: actor.user.id,
      refs: mediaRefs });
    if (mediaError) return mediaError;
  }
  const statusRaw: unknown =
    existing.status === 'draft'
      ? value.draft === false
        ? 'pending_review'
        : 'draft'
      : statusAfterEdit(existing.status, changed);
  if (typeof statusRaw !== 'string' || statusRaw.length > 32) return internalError();
  const statusBeforeRisk = statusRaw;
  if (statusBeforeRisk !== 'draft') {
    // Paused country binds edits like creates; moving INTO a
    // disabled category is refused, staying in one is not trapped.
    const controlGate = await siteControlWriteGate(
      actor.db, existing.country_code, editSlugs,
      { checkCatalog: categoryId !== existing.category_id });
    if (controlGate) return controlGate;
    const gateError = await regulatedGateError(
      env, actor.db, existing.country_code, categoryId,
      identifiers.attrs);
    if (gateError) return gateError;
  }
  const now = Date.now();
  const percentileJson = await computePricePercentileJson(actor.db, {
    country: existing.country_code, categoryId, cityId,
    priceMinor, priceType, currencyCode: existing.currency_code,
    excludeId: id, now,
  });
  const duplicateSignal = await duplicateIdentifierSignal(
    actor.db,
    identifiers.records ??
      await storedIdentifiers(actor.db, id, existing.country_code),
    { country: existing.country_code, sellerId: actor.user.id,
      excludeId: id, subjectCreatedAt: existing.created_at });
  const riskSignalsJson = await computeRiskSignalsJson(actor.db, {
    country: existing.country_code, sellerId: actor.user.id,
    excludeId: id, title, description, priceMinor, percentileJson,
    categoryId, attrs: identifiers.attrs,
  });
  const riskFields = riskStorageFields(
    riskSignalsJson, duplicateSignal, now);
  const priorFlagsJson =
    await moderationFlagsForListing(actor.db, id);
  const editDecision = riskHoldDecision({
    existingStatus: existing.status,
    nextStatus: statusBeforeRisk,
    existingFlagsJson: priorFlagsJson,
    riskFields,
  });
  const status = editDecision.status;
  const result = await actor.db
    .prepare(
      'UPDATE listings SET title = ?, description = ?, title_norm = ?, desc_norm = ?, ' +
        'category_id = ?, city_id = ?, region_id = ?, district_id = ?, ' +
        'price_minor = ?, price_type = ?, condition = ?, ' +
        'price_updated_at = CASE WHEN price_minor IS NOT ? ' +
        'THEN ? ELSE price_updated_at END, ' +
        'attrs_json = ?, lat = ?, lng = ?, contact_hidden = ?, show_phone = ?, ' +
        'price_percentile_json = ?, ' +
        'duplicate_identifier_other_seller = ?, ' +
        'risk_signals_json = ?, ' +
        'risk_score = ?, risk_level = ?, ' +
        'risk_reasons_json = ?, risk_computed_at = ?, ' +
        'moderation_flags_json = ?, ' +
        (identifiers.records !== null ? 'identifiers_json = ?, ' : '') +
        'status = ?, version = version + 1, updated_at = ? ' +
        'WHERE id = ? AND seller_id = ? AND version = ? AND deleted_at IS NULL',
    )
    .bind(
      title, description, normalizeArabic(title), normalizeArabic(description),
      categoryId, cityId, regionId, districtId, priceMinor, priceType,
      value.condition !== undefined ? value.condition : existing.condition,
      priceMinor, now,
      JSON.stringify(identifiers.attrs),
      value.lat !== undefined ? value.lat : existing.lat,
      value.lng !== undefined ? value.lng : existing.lng,
      value.contact_hidden ?? existing.contact_hidden,
      value.show_phone ?? existing.show_phone,
      percentileJson, duplicateSignal, riskSignalsJson,
      riskFields.score, riskFields.level, riskFields.reasonsJson,
      riskFields.computedAt, editDecision.flagsJson,
      ...(identifiers.records !== null
        ? [Object.keys(identifiers.records).length
          ? JSON.stringify(identifiers.records) : null]
        : []),
      status, now, id, actor.user.id, existing.version,
    )
    .run();
  if (changesOf(result) === 0) {
    return errorJson(409, 'version_conflict', 'version_conflict');
  }
  // 0043 replace: supplied body.images re-fingerprint the
  // listing; absent images keep the stored set.
  if (Array.isArray(body.images)) {
    await storeListingUrlHashes(
      actor.db, existing.country_code, id, body.images, now,
      true);
  }
  if (mediaSupplied) {
    await linkListingMedia(env, actor.db, {
      listingId: id, country: existing.country_code,
      sellerId: actor.user.id, refs: mediaRefs });
  }
  const pipeline = ['rejected', 'hidden'].includes(existing.status)
    ? { status, autoApproved: false }
    : await runPublishPipeline(env, actor.db, {
        id, country: existing.country_code,
        sellerId: actor.user.id, title, description, status,
        riskLevel: riskFields.level,
        flagsJson: editDecision.flagsJson,
        contentChecked: riskFields.contentChecked, priorFlagsJson,
      });
  const row = await loadListing(actor.db, id, actor.user.country_code);
  if (!row) return internalError();
  if (existing.status === 'active' && row.status !== 'active') {
    // Was public, this edit held it for re-moderation: recrawl so
    // the stale indexed URL is dropped.
    await indexNowHook(env, actor.db, existing.country_code, row);
  }
  void pipeline;
  // Manual price drop (2026-12-29 lane B): favoriters who asked for
  // price alerts were never told -- the template/pref/digest existed
  // with no producer. Only a real >=1% drop on a listing that ends
  // this edit public, same priced type before and after; dedupe per
  // recipient+listing+new price makes raise/drop gaming silent.
  if (row.status === 'active' &&
      (existing.price_type === 'fixed' ||
        existing.price_type === 'negotiable') &&
      (priceType === 'fixed' || priceType === 'negotiable') &&
      typeof existing.price_minor === 'number' &&
      typeof priceMinor === 'number' &&
      priceMinor < existing.price_minor) {
    // Any real drop: target alerts cross even under 1%; favoriter
    // notices keep the >=1% law inside notifyPriceDrop.
    try {
      const { notifyUser } = await import('./phase6-notifications.ts');
      await notifyPriceDrop(actor.db,
        (i) => notifyUser(env, actor.db, i), {
          listingId: id, sellerId: actor.user.id,
          country: existing.country_code, title,
          oldMinor: existing.price_minor, newMinor: priceMinor,
          currency: existing.currency_code,
        });
    } catch { /* best-effort: the edit itself already landed */ }
  }
  return jsonNoStore({ ...publicListing(row),
    risk_summary: riskSummaryForPublish(
      riskFields, riskSignalsJson) });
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
  // S17 safe delete: soft delete with a 30-day restore window;
  // media bytes survive until the retention purge so restore is
  // whole. The client dialog (sold / delete / cancel) decides
  // before this is ever called; cancel sends nothing.
  return jsonNoStore({ success: true, id, status: 'deleted',
    restore_until: now + LISTING_RESTORE_WINDOW_MS });
}

// --- S17 archive / restore / copy / retention -------------------------
export const LISTING_RESTORE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
export const LISTING_EXPIRED_ARCHIVE_MS = 90 * 24 * 60 * 60 * 1000;

const migrationPending = (): Response =>
  errorJson(503, 'migration_pending', 'migration_pending');

async function archiveListing(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'publish',
    `/api/listings/${id}/archive`);
  if (!isActor(actor)) return actor.error;
  const existing = await loadOwnedListing(actor, id);
  if ('error' in existing) return existing.error;
  const now = Date.now();
  const effective = existing.status === 'active' &&
      existing.expires_at !== null && existing.expires_at <= now
    ? 'expired' : existing.status;
  let updated: unknown;
  try {
    updated = await actor.db.prepare(
      "UPDATE listings SET status = 'paused', archived_at = ?, " +
      'archived_from_status = ?, version = version + 1, ' +
      'updated_at = ? WHERE id = ? AND seller_id = ? ' +
      'AND deleted_at IS NULL AND archived_at IS NULL',
    ).bind(now, effective, now, id, actor.user.id).run();
  } catch { return migrationPending(); }
  if (changesOf(updated) === 0) {
    return errorJson(409, 'already_archived', 'already_archived');
  }
  if (effective === 'active') {
    await indexNowHook(env, actor.db, existing.country_code, existing);
  }
  const row = await loadListing(actor.db, id, actor.user.country_code);
  if (!row) return internalError();
  return jsonNoStore({ ...publicListing(row), status: 'archived',
    is_archived: true, archived_at: now,
    archived_from_status: effective });
}

async function restoreListing(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'publish',
    `/api/listings/${id}/restore`);
  if (!isActor(actor)) return actor.error;
  const now = Date.now();
  let raw: Record<string, unknown> | null = null;
  try {
    raw = await actor.db.prepare(
      'SELECT id, country_code, seller_id, category_id, attrs_json, ' +
      'title, description, status, ' +
      'archived_at, archived_from_status, deleted_at, purged_at, ' +
      'risk_level, moderation_flags_json FROM listings ' +
      'WHERE id = ? AND seller_id = ? AND country_code = ?',
    ).bind(id, actor.user.id, actor.user.country_code)
      .first<Record<string, unknown>>();
  } catch { return migrationPending(); }
  if (!raw || raw.id !== id) return listingNotFound();
  const archivedAt = finiteNum(raw.archived_at);
  const deletedAt = finiteNum(raw.deleted_at);
  const from = typeof raw.archived_from_status === 'string'
    ? raw.archived_from_status : null;
  let to: string;
  let pipeline = false;
  if (deletedAt !== null) {
    if (raw.purged_at !== null && raw.purged_at !== undefined) {
      return errorJson(410, 'listing_purged', 'listing_purged');
    }
    if (now - deletedAt > LISTING_RESTORE_WINDOW_MS) {
      return errorJson(410, 'restore_window_expired',
        'restore_window_expired');
    }
    to = 'pending_review';
    pipeline = true;
  } else if (archivedAt !== null) {
    // Sold/paused/rejected/draft restore to exactly that state;
    // anything that was (or would be) public re-enters moderation
    // through the unified pipeline instead of silently relisting.
    if (from !== null &&
        ['sold', 'paused', 'rejected', 'draft'].includes(from)) {
      to = from;
    } else {
      to = 'pending_review';
      pipeline = true;
    }
  } else {
    return errorJson(409, 'not_archived', 'not_archived');
  }
  if (pipeline && typeof raw.category_id === 'string') {
    const gateError = await regulatedGateError(
      env, actor.db, actor.user.country_code, raw.category_id,
      parseAttrsJson(raw.attrs_json));
    if (gateError) return gateError;
  }
  const updated = await actor.db.prepare(
    'UPDATE listings SET status = ?, archived_at = NULL, ' +
    'archived_from_status = NULL, deleted_at = NULL, ' +
    'version = version + 1, updated_at = ? WHERE id = ? ' +
    'AND seller_id = ? AND country_code = ?',
  ).bind(to, now, id, actor.user.id, actor.user.country_code).run();
  if (changesOf(updated) === 0) return listingNotFound();
  if (pipeline) {
    await runPublishPipeline(env, actor.db, {
      id, country: actor.user.country_code, sellerId: actor.user.id,
      title: typeof raw.title === 'string' ? raw.title : '',
      description: typeof raw.description === 'string'
        ? raw.description : '',
      status: 'pending_review',
      riskLevel: typeof raw.risk_level === 'string'
        ? raw.risk_level : null,
      flagsJson: typeof raw.moderation_flags_json === 'string'
        ? raw.moderation_flags_json : null,
      contentChecked: true, priorFlagsJson: null,
    });
  }
  const row = await loadListing(actor.db, id, actor.user.country_code);
  if (!row) return internalError();
  return jsonNoStore(publicListing(row));
}

async function copyListing(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'publish',
    `/api/listings/${id}/copy`);
  if (!isActor(actor)) return actor.error;
  const existing = await loadOwnedListing(actor, id);
  if ('error' in existing) return existing.error;
  // A sample must never launder itself into a real listing: the
  // copy INSERT does not carry is_demo, so copying a demo would
  // mint an unlabeled real ad (same guard as auction relist).
  if (await isDemoListing(actor.db, existing.country_code, id)) {
    return errorJson(403, DEMO_LISTING_CODE, DEMO_LISTING_CODE);
  }
  const copyAttrs = parseAttrsJson(existing.attrs_json);
  const copyGateError = await regulatedGateError(
    env, actor.db, existing.country_code, existing.category_id,
    copyAttrs);
  if (copyGateError) return copyGateError;
  // A copy must not carry union-form contamination (boat_type on
  // a car) into the new listing.
  const copyAttrsError = await validateCategoryAttrs(
    actor.db, existing.country_code, existing.category_id,
    copyAttrs, { pruneOnly: true });
  if (copyAttrsError) return copyAttrsError;
  const now = Date.now();
  const newId = crypto.randomUUID();
  const slug = `${(existing.slug ?? 'listing').slice(0, 50)}-` +
    newId.slice(0, 8);
  // Copy content, never counters/auction/risk provenance: the copy
  // is a new listing that re-enters moderation via the pipeline.
  // Media URLs are shared by reference (r2_key is unique per media
  // row); retention purge reference-counts keys across listings
  // before deleting bytes, so purging the original cannot break
  // the copy.
  const inserted = await actor.db.prepare(
    'INSERT INTO listings (id, country_code, seller_id, category_id, ' +
    'city_id, region_id, district_id, slug, title, description, ' +
    'title_norm, desc_norm, price_minor, currency_code, price_type, ' +
    'condition, status, attrs_json, lat, lng, contact_hidden, ' +
    'show_phone, sort_at, created_at, updated_at, price_updated_at) ' +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, " +
    "'pending_review', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(
    newId, existing.country_code, actor.user.id, existing.category_id,
    existing.city_id, existing.region_id ?? null,
    existing.district_id ?? null, slug, existing.title,
    existing.description, normalizeArabic(existing.title),
    normalizeArabic(existing.description), existing.price_minor,
    existing.currency_code, existing.price_type,
    existing.condition ?? null, JSON.stringify(copyAttrs),
    existing.lat ?? null, existing.lng ?? null,
    existing.contact_hidden ?? 0, existing.show_phone ?? 1,
    now, now, now, now,
  ).run();
  if (changesOf(inserted) === 0) return internalError();
  await runPublishPipeline(env, actor.db, {
    id: newId, country: existing.country_code,
    sellerId: actor.user.id, title: existing.title,
    description: existing.description, status: 'pending_review',
    riskLevel: null, flagsJson: null, contentChecked: false,
    priorFlagsJson: null,
  });
  const row = await loadListing(actor.db, newId, actor.user.country_code);
  if (!row) return internalError();
  return jsonNoStore({ ...publicListing(row), copied_from: id }, 201);
}

/** Retention sweep (S17), cron-driven, bounded per call:
 *  - expired listings archive after 90 days (owner can restore/
 *    copy; media kept);
 *  - deleted listings purge after the 30-day restore window:
 *    linked media bytes are deleted from R2 (reference-counted
 *    across listings sharing a key via copy), media rows are
 *    tombstoned, and listing content is cleared. Without an R2
 *    binding, listings with media are NOT stamped purged -- bytes
 *    remaining is reported, never faked as deleted. */
export async function sweepListingRetention(
  env: Env, db: D1Database, now = Date.now(),
): Promise<{ archived: number; purged: number;
  mediaBytesDeleted: number; blockedNoR2: number }> {
  const counts = { archived: 0, purged: 0, mediaBytesDeleted: 0,
    blockedNoR2: 0 };
  try {
    const archived = await db.prepare(
      "UPDATE listings SET status = 'paused', archived_at = ?, " +
      "archived_from_status = 'expired', updated_at = ? " +
      'WHERE id IN (SELECT id FROM listings ' +
      "WHERE status = 'expired' AND archived_at IS NULL " +
      'AND deleted_at IS NULL AND expires_at IS NOT NULL ' +
      'AND expires_at < ? ORDER BY expires_at ASC LIMIT 200)',
    ).bind(now, now, now - LISTING_EXPIRED_ARCHIVE_MS).run();
    counts.archived = changesOf(archived);
  } catch { return counts; }
  let doomed: Array<{ id: string; country_code: string }> = [];
  try {
    const found = await db.prepare(
      'SELECT id, country_code FROM listings ' +
      "WHERE status = 'deleted' AND purged_at IS NULL " +
      'AND deleted_at IS NOT NULL AND deleted_at < ? ' +
      'ORDER BY deleted_at ASC LIMIT 100',
    ).bind(now - LISTING_RESTORE_WINDOW_MS)
      .all<{ id: string; country_code: string }>();
    doomed = safeRows<{ id: string; country_code: string }>(
      found?.results)
      .filter((r) => isPlainObj(r) && cleanId(r.id) !== null &&
        typeof r.country_code === 'string' &&
        COUNTRY_RE.test(r.country_code));
  } catch { return counts; }
  const bucket = (env as unknown as Record<string, unknown>).MEDIA as
    { delete?: (keys: string[]) => Promise<unknown> } | undefined;
  for (const listing of doomed) {
    // Media for this listing = rows linked to it PLUS rows whose
    // key its attrs reference (a copy shares rows by reference and
    // may hold no listing_id link of its own).
    const listingRow = await db.prepare(
      'SELECT attrs_json FROM listings WHERE id = ? AND country_code = ?',
    ).bind(listing.id, listing.country_code)
      .first<{ attrs_json: string }>();
    let attrs: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(listingRow?.attrs_json ?? '{}');
      if (isPlainObj(parsed)) attrs = parsed;
    } catch { attrs = {}; }
    const refKeys = new Set<string>();
    for (const ref of collectListingMediaRefs(attrs)) {
      const key = platformMediaKey(env, ref.url, listing.country_code);
      if (key) refKeys.add(key);
    }
    const refKeyList = [...refKeys].slice(0, 64);
    const media = await db.prepare(
      'SELECT id, r2_key, thumb_r2_key, listing_id FROM media_assets ' +
      'WHERE country_code = ? AND deleted_at IS NULL ' +
      'AND (listing_id = ?' +
      (refKeyList.length
        ? ` OR r2_key IN (${refKeyList.map(() => '?').join(',')})`
        : '') +
      ')',
    ).bind(listing.country_code, listing.id, ...refKeyList)
      .all<{ id: string; r2_key: string;
        thumb_r2_key: string | null; listing_id: string | null }>();
    const mine = safeRows<{ id: string; r2_key: string;
        thumb_r2_key: string | null; listing_id: string | null }>(
      media?.results)
      .filter((r) => isPlainObj(r) && typeof r.r2_key === 'string')
      .filter((r) => r.listing_id === listing.id ||
        refKeys.has(r.r2_key as string));
    const keysToDelete: string[] = [];
    const sharedRowIds: string[] = [];
    const deadRowIds: string[] = [];
    for (const row of mine) {
      // Reference count: another live listing (a copy) still
      // referencing this key in attrs keeps the bytes alive. The key
      // is escaped: '_' in an r2_key is a LIKE wildcard otherwise,
      // and a near-identical key would falsely keep dead bytes alive.
      const refs = await db.prepare(
        'SELECT COUNT(*) AS n FROM listings WHERE id <> ? ' +
        'AND country_code = ? AND deleted_at IS NULL ' +
        "AND attrs_json LIKE ? ESCAPE '\\'",
      ).bind(listing.id, listing.country_code,
        `%${row.r2_key.replace(/[%_\\]/g, '\\$&')}%`).first<{ n: number }>();
      if ((refs?.n ?? 0) === 0) {
        keysToDelete.push(row.r2_key);
        if (typeof row.thumb_r2_key === 'string' &&
            row.thumb_r2_key) keysToDelete.push(row.thumb_r2_key);
        deadRowIds.push(row.id);
      } else {
        sharedRowIds.push(row.id);
      }
    }
    if (keysToDelete.length > 0) {
      if (!bucket || typeof bucket.delete !== 'function') {
        counts.blockedNoR2 += 1;
        continue;
      }
      await bucket.delete(keysToDelete);
      counts.mediaBytesDeleted += keysToDelete.length;
    }
    // Tombstone only rows whose bytes actually died. A shared row
    // stays ready (unlinked) so the surviving copy keeps its media
    // and its own later purge can still delete the bytes.
    for (const mediaId of deadRowIds) {
      await db.prepare(
        "UPDATE media_assets SET status = 'deleted', deleted_at = ?, " +
        'listing_id = NULL WHERE id = ? AND country_code = ?',
      ).bind(now, mediaId, listing.country_code).run();
    }
    for (const mediaId of sharedRowIds) {
      await db.prepare(
        'UPDATE media_assets SET listing_id = NULL ' +
        'WHERE id = ? AND country_code = ? AND listing_id = ?',
      ).bind(mediaId, listing.country_code, listing.id).run();
    }
    const purged = await db.prepare(
      "UPDATE listings SET title = 'deleted-listing', " +
      "description = '', title_norm = '', desc_norm = '', " +
      "attrs_json = '{}', price_minor = NULL, lat = NULL, " +
      'lng = NULL, slug = NULL, purged_at = ?, updated_at = ? ' +
      'WHERE id = ? AND country_code = ? AND purged_at IS NULL',
    ).bind(now, now, listing.id, listing.country_code).run();
    counts.purged += changesOf(purged);
  }
  return counts;
}

// Publish-time IndexNow hook (dynamic import avoids the listings<->
// phase7 cycle). Queues + submits the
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
  // Unified relist: normalize to the canonical republish path so
  // transition, risk hold, pipeline and response can never drift
  // between the two verbs.
  if (action === 'relist') action = 'republish';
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
  let to = toRaw as string | null;
  if (to === null) {
    return errorJson(409, 'invalid_transition', 'invalid_transition', {
      status: effectiveStatus,
      action,
    });
  }
  // S08-A: a deterministic content flag holds exactly like
  // risk_high -- pause/resume/renew/publish can never route
  // a flagged listing back to active around the queue. Only
  // a moderator approve (clears the flags) or a clean re-scan
  // on edit releases it.
  const heldFlags = sanitizeStoredFlags(
    await moderationFlagsForListing(actor.db, id));
  const riskHeld = to === 'active' && heldFlags !== null &&
    (heldFlags.includes('risk_high') ||
     heldFlags.some(isDeterministicContentFlag));
  if (riskHeld) to = 'pending_review';
  if (to === 'active' || to === 'pending_review') {
    const gateError = await regulatedGateError(
      env, actor.db, existing.country_code, existing.category_id,
      parseAttrsJson(existing.attrs_json));
    if (gateError) return gateError;
    // Site controls: a paused country accepts no publish/renew
    // writes (pause/mark-sold above stay allowed); a draft's first
    // publish into a disabled category is refused like create,
    // while an already-posted listing is never trapped by a later
    // disable. Draft publish must not bypass the create gate.
    if (['publish', 'republish', 'resume', 'renew'].includes(action)) {
      let slugs: Array<string | null> = [null, null];
      if (existing.status === 'draft') {
        const cat = await actor.db.prepare(
          'SELECT c.slug AS slug, p.slug AS parent_slug FROM categories c ' +
          'LEFT JOIN categories p ON p.id = c.parent_id ' +
          'AND p.country_code = c.country_code ' +
          'WHERE c.id = ? AND c.country_code = ?',
        ).bind(existing.category_id, existing.country_code)
          .first<{ slug: string; parent_slug: string | null }>()
          .catch(() => null);
        slugs = [cat?.slug ?? null, cat?.parent_slug ?? null];
      }
      const controlGate = await siteControlWriteGate(
        actor.db, existing.country_code, slugs,
        { checkCatalog: existing.status === 'draft' });
      if (controlGate) return controlGate;
    }
  }
  const now = Date.now();
  // One free bump per 24h (renewGate): an early renew of a live
  // listing is an idempotent no-op success -- no sort_at restamp, no
  // expiry extension, no renew_count, no IndexNow ping -- so web and
  // mobile buttons keep working and bots gain nothing. Resume/renew
  // from paused before the window restores visibility with the
  // original sort_at/expiry instead of bumping.
  const gate = renewGate(
    { status: effectiveStatus, sort_at: existing.sort_at,
      expires_at: existing.expires_at }, now);
  if (action === 'renew' && !riskHeld &&
      effectiveStatus === 'active' && !gate.due) {
    return jsonNoStore({ ...publicListing(existing),
      renewed: false, renew_due_at: gate.next_renew_at });
  }
  const renewing = !riskHeld && gate.due &&
    (action === 'renew' || action === 'resume');
  const acted = await actor.db
    .prepare(
      'UPDATE listings SET status = ?, expires_at = ?, renewed_at = ?, ' +
        'sort_at = ?, sold_at = ?, renew_count = renew_count + ?, ' +
        'version = version + 1, updated_at = ? ' +
        'WHERE id = ? AND seller_id = ? AND status = ? AND version = ? AND deleted_at IS NULL',
    )
    .bind(
      to,
      renewing ? (finiteNum(nextExpiryMs(now)) ?? now + 86400000) : existing.expires_at,
      renewing && action === 'renew' ? now : existing.renewed_at,
      renewing ? now : existing.sort_at,
      action === 'mark-sold' ? now : null,
      renewing && action === 'renew' ? 1 : 0,
      now, id, actor.user.id, existing.status, existing.version,
    )
    .run();
  if (changesOf(acted) === 0) {
    // A concurrent renew/resume that already landed inside this
    // window is the same idempotent no-op, not a conflict.
    if (action === 'renew' || action === 'resume') {
      const fresh = await loadOwnedListing(actor, id);
      if (!('error' in fresh) && fresh.status === 'active' &&
          !renewGate(fresh, Date.now()).due) {
        return jsonNoStore({ ...publicListing(fresh),
          renewed: false,
          renew_due_at: renewGate(fresh, Date.now()).next_renew_at });
      }
    }
    return errorJson(409, 'version_conflict', 'version_conflict');
  }
  let row = await loadListing(actor.db, id, actor.user.country_code);
  if (!row) return internalError();
  if (to === 'pending_review' &&
      (action === 'publish' || action === 'republish' || riskHeld)) {
    // S17: owner publish/republish enters the same moderation/AI/
    // auto-approve/index/alert pipeline as create and draft
    // publish (this branch was dead before: `to` is never 'active'
    // for publish/republish).
    const stored = await actor.db.prepare(
      'SELECT risk_level, moderation_flags_json FROM listings ' +
      'WHERE id = ? AND country_code = ?',
    ).bind(id, existing.country_code).first<{
      risk_level: string | null;
      moderation_flags_json: string | null }>();
    await runPublishPipeline(env, actor.db, {
      id, country: existing.country_code, sellerId: actor.user.id,
      title: existing.title, description: existing.description,
      status: 'pending_review',
      riskLevel: stored?.risk_level ?? null,
      flagsJson: stored?.moderation_flags_json ?? null,
      contentChecked: true, priorFlagsJson: null,
    });
    row = await loadListing(actor.db, id, actor.user.country_code);
    if (!row) return internalError();
    return jsonNoStore(publicListing(row));
  }
  // Renew/resume back to active and sold/paused removals also move the
  // sitemap; notify IndexNow so Bing/Yandex recrawl the canonical URL.
  if (to === 'active' || action === 'mark-sold' || action === 'pause') {
    await indexNowHook(env, actor.db, existing.country_code, row);
  }
  if (to === 'active') {
    // Renew/resume of a never-dispatched listing alerts now;
    // already-stamped listings are a stamp-guard no-op.
    await dispatchIfActive(env, actor.db, row);
  }
  if (action === 'renew' || action === 'resume') {
    return jsonNoStore({ ...publicListing(row),
      renewed: renewing,
      renew_due_at: riskHeld ? null
        : renewing ? now + 86400000 : gate.next_renew_at });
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
  const row = await loadListing(actor.db, id, actor.user.country_code);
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
  if (to === 'active') {
    const gateError = await regulatedGateError(
      env, actor.db, row.country_code, row.category_id,
      parseAttrsJson(row.attrs_json));
    if (gateError) return gateError;
  }
  const now = Date.now();
  // Human approve is the release for risk AND deterministic
  // content holds (S08-A): both flag families clear, other
  // provenance (ai:/auto_approved) stays. Corrupt flags read
  // null and the column is left untouched, as before.
  const storedFlags = decision === 'approve'
    ? sanitizeStoredFlags(
        await moderationFlagsForListing(actor.db, id))
    : null;
  const clearedFlags = storedFlags === null ? null
    : storedFlags.filter((f) =>
        f !== 'risk_high' && !f.startsWith('risk:') &&
        !isDeterministicContentFlag(f));
  const moderated = await actor.db
    .prepare(
      'UPDATE listings SET status = ?, moderation_reason = ?, moderated_at = ?, ' +
        'moderated_by = ?, published_at = ?, expires_at = ?, sort_at = ?, ' +
        (clearedFlags !== null
          ? 'moderation_flags_json = ?, ' : '') +
        'version = version + 1, updated_at = ? WHERE id = ? AND status = ? AND version = ?',
    )
    .bind(
      to, reason, now, actor.user.id,
      to === 'active' ? (row.published_at ?? now) : row.published_at,
      to === 'active' ? (finiteNum(nextExpiryMs(now)) ?? now + 86400000) : row.expires_at,
      to === 'active' ? now : row.sort_at,
      ...(clearedFlags !== null
        ? [JSON.stringify(clearedFlags)] : []),
      now, id, row.status, row.version,
    )
    .run();
  if (changesOf(moderated) === 0) {
    return errorJson(409, 'version_conflict', 'version_conflict');
  }
  const updated = await loadListing(actor.db, id, actor.user.country_code);
  if (!updated) return internalError();
  if (to === 'active') {
    await indexNowHook(env, actor.db, row.country_code, updated);
    await dispatchIfActive(env, actor.db, updated);
    return jsonNoStore(publicListing(updated));
  }
  // Hide/reject removes (or keeps removed) a possibly-indexed URL:
  // ping so Bing/Yandex recrawl and drop the stale listing page.
  await indexNowHook(env, actor.db, row.country_code, updated);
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
  // Country isolation (100% law): phone reveal is an authenticated
  // action, not public browsing. An explicit country that differs
  // from the account home country is 409 country_switch_required --
  // the same law chat/offers/engagement enforce -- never a silent
  // cross-country phone disclosure to a foreign-country account.
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  if (resolved.explicit && resolved.country !== actor.user.country_code) {
    return errorJson(409, 'country_switch_required',
      'country_switch_required', {
        account_country: actor.user.country_code,
        requested_country: resolved.country,
      });
  }
  const country = actor.user.country_code;
  const db = actor.db;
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
  // Sample listings are not for sale: no phone reveal for anyone,
  // owner included (chat stays allowed; phone/offer/bid do not).
  if (await isDemoListing(db, country, id)) {
    return errorJson(403, DEMO_LISTING_CODE, DEMO_LISTING_CODE);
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
  // S17 archive: status=archived lists the archive; every other
  // view excludes archived listings. Pre-0062 DBs have no
  // archived_at column: fall back to the unfiltered query rather
  // than breaking my-listings (archive itself 503s there).
  const buildMine = (withArchive: boolean) => {
    const binds: unknown[] = [actor.user.id, country];
    let sql =
      `SELECT ${LISTING_COLUMNS}` +
      (withArchive ? ', l.archived_at, l.deleted_at, l.purged_at' : '') +
      ', l.moderation_reason, l.moderated_at ' +
      'FROM listings l JOIN users u ON u.id = l.seller_id ' +
      'WHERE l.seller_id = ? AND l.country_code = ?';
    // S17 retention views: status=deleted lists soft-deleted rows
    // still inside (or past) the restore window so the owner can
    // restore them; every other view excludes deleted rows.
    // status=archived lists the archive; other views exclude it.
    if (status === 'deleted') {
      sql += ' AND l.deleted_at IS NOT NULL';
      if (withArchive) sql += ' AND l.purged_at IS NULL';
    } else {
      sql += ' AND l.deleted_at IS NULL';
      if (withArchive) {
        sql += status === 'archived'
          ? ' AND l.archived_at IS NOT NULL'
          : ' AND l.archived_at IS NULL';
      }
    }
    if (status && status !== 'archived' && status !== 'deleted') {
      sql += ' AND l.status = ?'; binds.push(status);
    }
    if (cursor !== null) {
      sql += ' AND (l.sort_at < ? OR (l.sort_at = ? AND l.id < ?))';
      binds.push(cursor.key, cursor.key, cursor.id);
    }
    sql += ' ORDER BY l.sort_at DESC, l.id DESC LIMIT ?';
    binds.push(limit + 1);
    return { sql, binds };
  };
  let results: ListingJoinRow[] | undefined;
  try {
    const q = buildMine(true);
    results = (await actor.db.prepare(q.sql).bind(...q.binds)
      .all<ListingJoinRow>()).results;
  } catch {
    const q = buildMine(false);
    results = (await actor.db.prepare(q.sql).bind(...q.binds)
      .all<ListingJoinRow>()).results;
  }
  const scoped = safeRows<ListingJoinRow>(
    filterCountryRows<ListingJoinRow>(safeRows(results), country))
    .filter((row) => listingRowSane(row) && row.country_code === country);
  const page = scoped.slice(0, limit);
  const last = page[page.length - 1];
  // Latest listing appeal per row (web/mobile AppealBlock contract:
  // appeal_status pending/approved/rejected). Optional table in old
  // DBs: absent table degrades to null, never breaks my-listings.
  const appealByListing = new Map<string, { status: string; decided_at: number | null }>();
  if (page.length > 0) {
    try {
      const marks = page.map(() => '?').join(',');
      const { results: appealRows } = await actor.db.prepare(
        'SELECT listing_id, status, decided_at, created_at FROM listing_appeals ' +
        `WHERE user_id = ? AND country_code = ? AND listing_id IN (${marks}) ` +
        'ORDER BY created_at DESC, id DESC',
      ).bind(actor.user.id, country, ...page.map((r) => r.id))
        .all<{ listing_id: string; status: string; decided_at: number | null }>();
      for (const a of appealRows ?? []) {
        if (a && typeof a.listing_id === 'string' &&
            ['pending', 'approved', 'rejected'].includes(a.status) &&
            !appealByListing.has(a.listing_id)) {
          appealByListing.set(a.listing_id, {
            status: a.status,
            decided_at: typeof a.decided_at === 'number' ? a.decided_at : null,
          });
        }
      }
    } catch { /* listing_appeals not migrated yet */ }
  }
  // Separate rejection columns (0051) in their own optional
  // read: pre-0051 DBs fall back to parsing moderation_reason
  // (rejectionView), never break my-listings.
  const rejectionByListing = new Map<string,
    { code: unknown; note: unknown }>();
  if (page.length > 0) {
    try {
      const marks = page.map(() => '?').join(',');
      const { results: rejectionRows } = await actor.db.prepare(
        'SELECT id, rejection_reason_code, rejection_reason_note ' +
        'FROM listings WHERE seller_id = ? AND country_code = ? ' +
        `AND id IN (${marks})`,
      ).bind(actor.user.id, country, ...page.map((r) => r.id))
        .all<{ id: string; rejection_reason_code: unknown;
          rejection_reason_note: unknown }>();
      for (const r of rejectionRows ?? []) {
        if (r && typeof r.id === 'string') {
          rejectionByListing.set(r.id, {
            code: r.rejection_reason_code,
            note: r.rejection_reason_note,
          });
        }
      }
    } catch { /* pre-0051: moderation_reason fallback only */ }
  }
  // S20 unified quality per listing (same formula as dashboard).
  const mediaCountByListing = new Map<string, number>();
  if (page.length > 0) {
    try {
      const marks = page.map(() => '?').join(',');
      const { results: mediaRows } = await actor.db.prepare(
        'SELECT listing_id, COUNT(*) AS n FROM media_assets ' +
        `WHERE country_code = ? AND status = 'ready' AND deleted_at IS NULL ` +
        `AND listing_id IN (${marks}) GROUP BY listing_id`,
      ).bind(country, ...page.map((r) => r.id))
        .all<{ listing_id: string; n: number }>();
      for (const m of mediaRows ?? []) {
        if (m && typeof m.listing_id === 'string' &&
            typeof m.n === 'number') mediaCountByListing.set(m.listing_id, m.n);
      }
    } catch { /* quality degrades to no-media tips, never breaks mine */ }
  }
  return jsonNoStore({
    items: page.flatMap((row) => {
      try {
        const reason = typeof row.moderation_reason === 'string'
          && row.moderation_reason.length <= 500
          ? row.moderation_reason : null;
        const appeal = appealByListing.get(row.id) ?? null;
        const rejected = row.status === 'rejected' || row.status === 'hidden';
        const stored = rejectionByListing.get(row.id);
        return [{
          ...(publicListing(row) as unknown as Record<string, unknown>),
          moderation_reason: reason,
          moderated_at: isoOrNull(
            typeof row.moderated_at === 'number' ? row.moderated_at : null),
          ...rejectionView({
            status: row.status, moderationReason: reason,
            code: stored?.code, note: stored?.note,
          }),
          rejected_at: rejected ? isoOrNull(
            typeof row.moderated_at === 'number' ? row.moderated_at : null) : null,
          ...(() => {
            const q = listingQuality({
              title: row.title, description: row.description,
              price_minor: row.price_minor, attrs_json: row.attrs_json,
              lat: row.lat, lng: row.lng,
              media_count: mediaCountByListing.get(row.id) ?? 0,
            });
            return {
              quality_score: q.score,
              quality_grade: q.grade,
              quality_tips: q.tips.map((tip) => QUALITY_TIP_AR[tip] ?? tip),
            };
          })(),
          appeal_status: appeal?.status ?? null,
          appeal_decided_at: isoOrNull(appeal?.decided_at ?? null),
          // S17 retention: deleted rows carry their restore deadline
          // so clients show the real window, not a guessed one.
          deleted_at: typeof (row as unknown as Record<string, unknown>).deleted_at ===
              'number'
            ? (row as unknown as Record<string, unknown>).deleted_at : null,
          restore_until: typeof (row as unknown as Record<string, unknown>)
              .deleted_at === 'number'
            ? ((row as unknown as Record<string, unknown>).deleted_at as number) +
              LISTING_RESTORE_WINDOW_MS
            : null,
        }];
      } catch { return []; }
    }),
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

// Price history / price insights (migration 0074): the asking-price
// timeline recorded by the listings triggers. Public for a publicly
// visible listing (same visibility law as listingDetail: active, not
// expired/deleted, seller active) under the ONE resolved country --
// a foreign-country id is indistinguishable from missing. A draft,
// deleted or otherwise non-public listing's history is owner /
// same-country moderator / admin preview only, never shared-cached.
// Points are the latest 500 in ascending recorded order (truncated
// says when older points exist); summary first/lowest/count come
// from aggregates over the FULL history, current is the listing's
// live price_minor (null when the price was removed -- the recorded
// points stay). change_percent is vs the first recorded point and
// null when that point is 0/absent or current is null; a 'backfill'
// first point is a declared starting point, not the original price,
// and first_source says so. Pre-0074 D1 answers an honest 503.
const PRICE_HISTORY_POINT_CAP = 500;
const PRICE_HISTORY_SOURCES = new Set(['initial', 'change', 'backfill']);
async function listingPriceHistory(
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
  const row: unknown = await db.prepare(
    'SELECT l.id, l.country_code, l.seller_id, l.price_minor, ' +
    'l.currency_code, l.status, l.expires_at, l.deleted_at, ' +
    'u.status AS seller_status, u.deleted_at AS seller_deleted_at ' +
    'FROM listings l JOIN users u ON u.id = l.seller_id ' +
    'WHERE l.id = ? AND l.country_code = ?',
  ).bind(id, country).first();
  if (!isPlainObj(row) || row.id !== id ||
      row.country_code !== country ||
      cleanId(row.seller_id) === null ||
      typeof row.currency_code !== 'string' ||
      !CURRENCY_RE.test(row.currency_code) ||
      typeof row.status !== 'string' || row.status.length > 32 ||
      !(row.price_minor === null ||
        (finiteNum(row.price_minor) !== null &&
          Number.isInteger(row.price_minor) &&
          (row.price_minor as number) >= 0)) ||
      !optFinite(row.expires_at) || !optFinite(row.deleted_at) ||
      !optFinite(row.seller_deleted_at) ||
      typeof row.seller_status !== 'string' ||
      row.seller_status.length > 32) {
    return listingNotFound();
  }
  const publiclyVisible =
    row.status === 'active' &&
    (row.deleted_at ?? null) === null &&
    (row.expires_at === null || row.expires_at === undefined ||
      (row.expires_at as number) > now) &&
    row.seller_status === 'active' &&
    (row.seller_deleted_at ?? null) === null;
  let preview = false;
  if (!publiclyVisible) {
    const actor = await optionalActor(request, env);
    const canPreview = actor !== null &&
      (actor.user.id === row.seller_id ||
        (actor.user.country_code === country &&
          (actor.user.role === 'moderator' ||
            actor.user.role === 'admin')));
    if (!canPreview) return listingNotFound();
    preview = true;
  }
  let pointRows: unknown[];
  let agg: unknown;
  let firstRow: unknown;
  try {
    const found = await db.prepare(
      'SELECT price_minor, currency_code, source, recorded_at ' +
      'FROM listing_price_history ' +
      'WHERE listing_id = ? AND country_code = ? ' +
      'ORDER BY recorded_at DESC, id DESC LIMIT ?',
    ).bind(id, country, PRICE_HISTORY_POINT_CAP + 1).all();
    pointRows = safeRows(found?.results);
    agg = await db.prepare(
      'SELECT COUNT(*) AS n, MIN(price_minor) AS lowest, ' +
      'MAX(price_minor) AS highest, MIN(recorded_at) AS first_at, ' +
      'MAX(recorded_at) AS last_at FROM listing_price_history ' +
      'WHERE listing_id = ? AND country_code = ?',
    ).bind(id, country).first();
    firstRow = await db.prepare(
      'SELECT price_minor, source, recorded_at ' +
      'FROM listing_price_history ' +
      'WHERE listing_id = ? AND country_code = ? ' +
      'ORDER BY recorded_at ASC, id ASC LIMIT 1',
    ).bind(id, country).first();
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (/listing_price_history|no such table/i.test(msg)) {
      return errorJson(503, 'price_history_not_migrated',
        'price_history_not_migrated');
    }
    throw err;
  }
  const truncated = pointRows.length > PRICE_HISTORY_POINT_CAP;
  const points = pointRows
    .slice(0, PRICE_HISTORY_POINT_CAP)
    .reverse()
    .flatMap((p) => {
      if (!isPlainObj(p) ||
          finiteNum(p.price_minor) === null ||
          !Number.isInteger(p.price_minor) ||
          (p.price_minor as number) < 0 ||
          typeof p.currency_code !== 'string' ||
          !CURRENCY_RE.test(p.currency_code) ||
          typeof p.source !== 'string' ||
          !PRICE_HISTORY_SOURCES.has(p.source) ||
          finiteNum(p.recorded_at) === null ||
          (p.recorded_at as number) <= 0) return [];
      return [{
        price_minor: p.price_minor as number,
        currency_code: p.currency_code,
        source: p.source,
        recorded_at: isoOrNull(p.recorded_at),
        recorded_at_ms: Math.trunc(p.recorded_at as number),
      }];
    });
  const aggObj = isPlainObj(agg) ? agg : {};
  const count = safeCount(aggObj.n);
  const saneMinor = (v: unknown): number | null =>
    finiteNum(v) !== null && Number.isInteger(v) && (v as number) >= 0
      ? v as number : null;
  const first = isPlainObj(firstRow) ? firstRow : null;
  const firstPrice = first ? saneMinor(first.price_minor) : null;
  const firstSource = first && typeof first.source === 'string' &&
    PRICE_HISTORY_SOURCES.has(first.source) ? first.source : null;
  const currentPrice = row.price_minor as number | null;
  const changeMinor = firstPrice !== null && currentPrice !== null
    ? currentPrice - firstPrice : null;
  const changePercent = firstPrice !== null && firstPrice > 0 &&
    currentPrice !== null
    ? Math.round(((currentPrice - firstPrice) / firstPrice) * 10000) / 100
    : null;
  const summary = {
    count,
    first_price_minor: firstPrice,
    first_source: firstSource,
    first_recorded_at: isoOrNull(
      first ? first.recorded_at : aggObj.first_at),
    lowest_price_minor: saneMinor(aggObj.lowest),
    highest_price_minor: saneMinor(aggObj.highest),
    current_price_minor: currentPrice,
    change_minor: changeMinor,
    change_percent: changePercent,
    last_recorded_at: isoOrNull(aggObj.last_at),
  };
  return json(
    {
      listing_id: id,
      country_code: country,
      currency_code: row.currency_code,
      points,
      truncated,
      summary,
      // Flat mirrors of the summary for card/detail clients.
      first_price_minor: summary.first_price_minor,
      lowest_price_minor: summary.lowest_price_minor,
      current_price_minor: summary.current_price_minor,
      change_percent: summary.change_percent,
    },
    200,
    preview
      ? { 'cache-control': 'private, no-store', 'x-country-code': country }
      : publicCacheHeaders(country, explicit),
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
  // S15 layered similar (06c): the base may be sold/paused/expired
  // (alternatives matter most then); only deleted/foreign 404s.
  const base: unknown = await db
    .prepare(
      'SELECT l.id, l.category_id, l.city_id, l.region_id, ' +
        'l.district_id, l.price_minor, l.attrs_json, l.title_norm, l.lat, l.lng, ' +
        'c.parent_id AS category_parent_id FROM listings l ' +
        'LEFT JOIN categories c ON c.id = l.category_id ' +
        'AND c.country_code = l.country_code ' +
        'WHERE l.id = ? AND l.country_code = ? AND l.deleted_at IS NULL',
    )
    .bind(id, country)
    .first();
  if (!isPlainObj(base) || base.id !== id ||
      cleanId(base.category_id) === null) {
    return listingNotFound();
  }
  const limit = safeLimit(clampLimit(url.searchParams.get('limit'), 12, 24), 12, 24);
  const viewer = await optionalActor(request, env);
  const hideForViewer =
    viewer !== null && viewer.user.country_code === country &&
    cleanId(viewer.user.id) !== null ? viewer.user.id : null;
  const exclusion = hideForViewer !== null
    ? ' AND NOT EXISTS (SELECT 1 FROM hidden_listings h ' +
      'WHERE h.user_id = ? AND h.listing_id = l.id AND h.country_code = ?) ' +
      'AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.country_code = ? ' +
      'AND ((b.blocker_id = ? AND b.blocked_id = l.seller_id) ' +
      'OR (b.blocker_id = l.seller_id AND b.blocked_id = ?)))'
    : '';
  const exclusionBinds = hideForViewer !== null
    ? [hideForViewer, country, country, hideForViewer, hideForViewer]
    : [];
  const parentId = cleanId(base.category_parent_id);
  // Candidate pool: same category, siblings (same parent), and the
  // parent category itself; demo excluded where 0020 exists.
  const poolSql = (demo: boolean) =>
    `SELECT ${LISTING_COLUMNS}, c.parent_id AS category_parent_id ` +
    'FROM listings l JOIN users u ON u.id = l.seller_id ' +
    'LEFT JOIN categories c ON c.id = l.category_id ' +
    'AND c.country_code = l.country_code ' +
    `WHERE ${PUBLIC_PREDICATE} AND l.id != ?` +
    (demo ? ' AND (l.is_demo IS NULL OR l.is_demo = 0)' : '') +
    ' AND (l.category_id = ?' +
    (parentId ? ' OR c.parent_id = ? OR l.category_id = ?' : '') +
    `)${exclusion} ORDER BY l.sort_at DESC, l.id DESC LIMIT 300`;
  const poolBinds: unknown[] = [country, now, id, base.category_id];
  if (parentId) poolBinds.push(parentId, parentId);
  poolBinds.push(...exclusionBinds);
  let pool: ListingJoinRow[] = [];
  try {
    const found = await db.prepare(poolSql(true))
      .bind(...poolBinds).all<ListingJoinRow>();
    pool = safeRows<ListingJoinRow>(found?.results).slice(0, 300);
  } catch (err) {
    // Only pre-0020 may drop the demo exclusion from similar.
    if (!isMissingDemoColumn(err)) throw err;
    const found = await db.prepare(poolSql(false))
      .bind(...poolBinds).all<ListingJoinRow>();
    pool = safeRows<ListingJoinRow>(found?.results).slice(0, 300);
  }
  // Quality pool: the newest-300 window alone can bury an exact-model
  // listing that is older but heavily favorited; merge the most
  // favorited/viewed family members too (bounded, best-effort).
  try {
    const qualitySql = poolSql(true).replace(
      'ORDER BY l.sort_at DESC, l.id DESC LIMIT 300',
      'ORDER BY l.favorite_count DESC, l.view_count DESC, ' +
      'l.sort_at DESC, l.id DESC LIMIT 100');
    const found = await db.prepare(qualitySql)
      .bind(...poolBinds).all<ListingJoinRow>();
    const seenIds = new Set(pool.map((r) => r.id));
    for (const row of safeRows<ListingJoinRow>(found?.results).slice(0, 100)) {
      if (!seenIds.has(row.id)) pool.push(row);
    }
  } catch { /* quality pool is best-effort */ }
  // Fallback tier: title-token overlap anywhere in the country so
  // a lonely category still yields honest alternatives.
  if (pool.length < limit) {
    const tokens = (typeof base.title_norm === 'string'
      ? base.title_norm.split(/\s+/).filter((t) => t.length >= 3)
      : []).slice(0, 4);
    if (tokens.length) {
      const likeSql = (demo: boolean) =>
        `SELECT ${LISTING_COLUMNS}, c.parent_id AS category_parent_id ` +
        'FROM listings l JOIN users u ON u.id = l.seller_id ' +
        'LEFT JOIN categories c ON c.id = l.category_id ' +
        'AND c.country_code = l.country_code ' +
        `WHERE ${PUBLIC_PREDICATE} AND l.id != ?` +
        (demo ? ' AND (l.is_demo IS NULL OR l.is_demo = 0)' : '') +
        ` AND (${tokens.map(() => 'l.title_norm LIKE ?').join(' OR ')})` +
        `${exclusion} ORDER BY l.sort_at DESC, l.id DESC LIMIT 100`;
      const likeBinds: unknown[] = [country, now, id,
        ...tokens.map((t) => `%${t.replace(/[%_\\]/g, '')}%`),
        ...exclusionBinds];
      try {
        const found = await db.prepare(likeSql(true))
          .bind(...likeBinds).all<ListingJoinRow>();
        const seen = new Set(pool.map((r) => r.id));
        for (const row of safeRows<ListingJoinRow>(found?.results).slice(0, 100)) {
          if (!seen.has(row.id)) pool.push(row);
        }
      } catch { /* fallback is best-effort */ }
    }
  }
  const attrOf = (raw: unknown): Record<string, unknown> => {
    if (typeof raw !== 'string') return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      return isPlainObj(parsed) ? parsed : {};
    } catch { return {}; }
  };
  const pick = (attrs: Record<string, unknown>, keys: string[]): string => {
    for (const key of keys) {
      const v = attrs[key];
      if (typeof v === 'string' && v.trim()) {
        return normalizeArabic(v.trim()) as string;
      }
      if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    }
    return '';
  };
  const baseAttrs = attrOf(base.attrs_json);
  const baseBrand = pick(baseAttrs, ['brand', 'make', 'manufacturer']);
  const baseModel = pick(baseAttrs, ['model']);
  const baseYear = Number(pick(baseAttrs, ['year', 'model_year'])) || null;
  const basePrice = typeof base.price_minor === 'number'
    ? base.price_minor : null;
  const scored = pool
    .filter((row) => listingRowSane(row) && row.country_code === country)
    .map((row) => {
      const attrs = attrOf(row.attrs_json);
      const brand = pick(attrs, ['brand', 'make', 'manufacturer']);
      const model = pick(attrs, ['model']);
      const year = Number(pick(attrs, ['year', 'model_year'])) || null;
      const sameCategory = row.category_id === base.category_id;
      const sameParent = parentId !== null &&
        (row as unknown as Record<string, unknown>).category_parent_id === parentId;
      // Tier ladder (lower = closer): exact model+year, exact model,
      // one trim dropped (15 Pro Max -> 15 Pro), base family (15),
      // adjacent generation (14/16), brand, subcategory, parent,
      // token. Model family beats brand/category so alternatives
      // stay the same product line before widening.
      let tier = 8;
      const family = baseModel && model
        ? modelFamilyTier(baseModel, model) : null;
      if (family === 0) {
        tier = baseYear && year && Math.abs(year - baseYear) <= 2 ? 0 : 1;
      } else if (family === 1) tier = 2;
      else if (family === 2) tier = 3;
      else if (family === 3) tier = 4;
      else if (baseBrand && brand === baseBrand) tier = 5;
      else if (sameCategory) tier = 6;
      else if (sameParent) tier = 7;
      const geo = base.district_id && row.district_id === base.district_id
        ? 0 : row.city_id === base.city_id ? 1
        : base.region_id && row.region_id === base.region_id ? 2 : 3;
      const priceGap = basePrice !== null && basePrice > 0 &&
          typeof row.price_minor === 'number'
        ? Math.abs(row.price_minor - basePrice) / basePrice : 9;
      const distanceKm = haversineKm(
        base.lat, base.lng, row.lat, row.lng);
      // Tier ladder stays primary; inside a tier a blend of real
      // distance (or district/city/region), price closeness, recency,
      // quality and trust orders candidates -- a stale far listing no
      // longer beats a fresh nearby one on one lexicographic key.
      const blend = scoreSimilarWithinTier(
        { row, geo, priceGap, distanceKm }, now);
      const reasons = similarReasons({
        sameModel: Boolean(baseModel && model === baseModel),
        sameBrand: Boolean(baseBrand && brand === baseBrand),
        sameCategory, sameParent, distanceKm, priceGap,
        sameCity: row.city_id === base.city_id,
        sameRegion: Boolean(base.region_id &&
          row.region_id === base.region_id),
        trustedSeller: Boolean(
          (row as unknown as Record<string, unknown>).seller_has_phone),
      });
      return { row, tier, geo, priceGap, distanceKm, blend, reasons };
    })
    .sort((a, b) => a.tier - b.tier || b.blend - a.blend ||
      (b.row.sort_at ?? 0) - (a.row.sort_at ?? 0) ||
      String(b.row.id).localeCompare(String(a.row.id)));
  // One dealer must not flood the alternatives rail; backfill keeps
  // the rail full when the market is genuinely thin.
  const picked = diversify(scored, limit, {
    maxPerSeller: 2, maxPerCategory: Number.MAX_SAFE_INTEGER,
  });
  const rows = picked.map((entry) => entry.row);
  await stampDemoFlags(db, rows, country);
  const items = publicRows(rows, country);
  // Full cards: images + category/city names (06c P1).
  try {
    const { attachFullCards } = await import('./s15-engagement.ts');
    await attachFullCards(env, db, country, items);
  } catch { /* cards still carry the public projection */ }
  items.forEach((item, index) => {
    item.similar_tier = picked[index]?.tier ?? null;
    item.similar_reasons = picked[index]?.reasons ?? [];
    const km = picked[index]?.distanceKm;
    item.distance_km = typeof km === 'number'
      ? Math.round(km * 10) / 10 : null;
  });
  return json({ items, country, limit }, 200,
    hideForViewer !== null
      ? { 'cache-control': 'private, no-store', 'x-country-code': country }
      : publicCacheHeaders(country, explicit));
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
  // Admin-paused markets are not offered as selectable (posting
  // refuses them); one bounded union read, fail-open.
  const paused = await readPausedCountries(db);
  const items = safeRows<Record<string, unknown>>(results)
    .filter((r) => !(typeof r.code === 'string' && paused.has(r.code)))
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
    'cache-control': CACHE_TIERS.taxonomy,
  });
}

// Category tree contract (S05): clients (web PostListing cleanCategory,
// mobile PostScreen, TaxonomyFields*) consume a TREE: root items with
// key (=slug), name/name_ar/name_en, fields[] from attrs_schema_json and
// subcategories[] with their own key/fields. Flat id/parent_id/slug are
// kept on every node for existing flat consumers. One contract only.
// DB-stored picker options (migration 0080): options_detail for
// select/multi/year/manual fields is served from taxonomy_options
// for the resolved country (universal '*' rows + that country's
// overrides only). Pre-0080 or unseeded: the attrs_schema_json
// options remain, so the form never loses its lists.
type DbOptionMap = Map<string, Array<Record<string, unknown>>>;

// Raw taxonomy option rows per country, cached in-isolate for the
// taxonomy fresh window (6h, same as the semi-static edge tier):
// one origin render scans ~4,494 rows (D1 analytics 2027-01-02,
// 26 renders = 116,856 rows in 3h across country/lang variants),
// and every lang variant of the same country re-scanned the same
// rows. Lang is applied after the cache, so variants share one
// scan per isolate per country. Admin taxonomy edits surface
// within the same 6h bound the edge tier already imposes.
const optionRowsCache = new WeakMap<object,
  Map<string, { at: number; rows: Record<string, unknown>[] }>>();
const OPTION_ROWS_TTL_MS = 6 * 3600_000;

async function loadDbOptionMap(
  db: ReturnType<typeof dbForCountry>, country: string, lang: string,
  rootSlug: string | null = null,
): Promise<DbOptionMap> {
  const map: DbOptionMap = new Map();
  if (!db) return map;
  try {
    // Scoped reads (usage audit 2027-01-02): enrichFieldOptions only
    // ever looks up `${rootSlug}.${field}`, so a category=/parent_id=
    // request needs only that root's sets. The unscoped query reads
    // 2,266 rows (EG seed) for every origin hit; the largest root
    // (cars) is 541 and the median root ~59. The set_key prefix
    // range rides idx_taxonomy_options_kind_cover
    // (country_code, kind, set_key, ...) per country x kind.
    // '/' is the byte after '.', so [slug+'.', slug+'/') is exactly
    // the `slug.` prefix. rootSlug is a validated category slug
    // from the country's own categories rows, never raw input.
    // In-isolate cache (post-756 quota audit) is keyed by scope:
    // a scoped row set must never answer an unscoped request; an
    // unscoped set is a superset and may answer a scoped one.
    const scoped = rootSlug !== null
      && /^[a-z0-9_-]{1,64}$/.test(rootSlug);
    const cacheKey = scoped ? `${country}|${rootSlug}` : `${country}|*`;
    const perDbCache = optionRowsCache.get(db as object);
    const hit = perDbCache?.get(cacheKey)
      ?? (scoped ? perDbCache?.get(`${country}|*`) : undefined);
    let results: Record<string, unknown>[];
    if (hit && Date.now() - hit.at < OPTION_ROWS_TTL_MS) {
      results = hit.rows;
    } else {
    const res = await db.prepare(
      'SELECT country_code, set_key, subcategory_key, parent_value, ' +
      'value_key, label_ar, label_en, labels_json, sort_order, ' +
      'is_active FROM taxonomy_options ' +
      "WHERE country_code IN (?, '*') " +
      "AND kind IN ('select', 'multi', 'year', 'manual') " +
      (scoped ? 'AND set_key >= ? AND set_key < ? ' : '') +
      'ORDER BY sort_order ASC, value_key ASC LIMIT 8000',
    ).bind(country,
      ...(scoped ? [`${rootSlug}.`, `${rootSlug}/`] : []))
      .all<Record<string, unknown>>();
    results = Array.isArray(res.results) ? res.results : [];
    // Cache only non-empty: an unseeded table may be seeded a
    // moment later and must not hide options for 6h.
    if (results.length) {
      let perDb = optionRowsCache.get(db as object);
      if (!perDb) { perDb = new Map(); optionRowsCache.set(db as object, perDb); }
      perDb.set(cacheKey, { at: Date.now(), rows: results });
    }
    }
    const bySet = new Map<string, Record<string, unknown>[]>();
    for (const row of Array.isArray(results) ? results : []) {
      const setKey = typeof row.set_key === 'string' ? row.set_key : '';
      if (!setKey) continue;
      if (!bySet.has(setKey)) bySet.set(setKey, []);
      bySet.get(setKey)!.push(row);
    }
    for (const [setKey, rows] of bySet) {
      const entries = optionRowsToEntries(rows, country, lang)
        .map((e) => ({
          key: e.key, label: e.label, label_ar: e.label,
          subcategory_key: e.subcategory_key,
          parent_value: e.parent_value,
        }));
      if (entries.length) map.set(setKey, entries);
    }
  } catch {
    return new Map();
  }
  return map;
}

function enrichFieldOptions(
  field: Record<string, unknown>, categorySlug: string,
  nodeSlug: string, optionMap: DbOptionMap,
): Record<string, unknown> {
  const key = typeof field.key === 'string' ? field.key : '';
  if (!key || !optionMap.size) return field;
  const entries = optionMap.get(`${categorySlug}.${key}`);
  if (!entries || !entries.length) return field;
  const scopes = Array.isArray(field.subcategories)
    ? field.subcategories.filter((x) => typeof x === 'string')
    : [];
  const scoped = entries.filter((e) => {
    const scope = typeof e.subcategory_key === 'string'
      ? e.subcategory_key : '';
    if (!scope) return true;
    if (scopes.length) return scopes.includes(scope);
    return scope === nodeSlug;
  });
  if (!scoped.length) return field;
  const optionsDetail = scoped.map((e) => ({
    key: e.key, label: e.label, label_ar: e.label_ar,
    parent_value: typeof e.parent_value === 'string'
      ? e.parent_value : '',
  }));
  const out: Record<string, unknown> = {
    ...field, options_detail: optionsDetail,
    options: optionsDetail.map((e) => e.label),
    options_ar: optionsDetail.map((e) => e.label_ar),
    options_source: 'db',
  };
  if (Array.isArray(field.variants)) {
    out.variants = field.variants.map((v) => isPlainObj(v)
      ? enrichFieldOptions(v, categorySlug, nodeSlug, optionMap) : v);
  }
  return out;
}

function categoryNode(
  r: Record<string, unknown>,
  lang: string,
  optionMap: DbOptionMap = new Map(),
  parentSlug = '',
  summary = false,
): Record<string, unknown> {
  let schema: Record<string, unknown> = {};
  if (!summary && typeof r.attrs_schema_json === 'string') {
    try {
      const parsed: unknown = JSON.parse(r.attrs_schema_json);
      if (isPlainObj(parsed)) schema = parsed;
    } catch { schema = {}; }
  }
  const slug = typeof r.slug === 'string' ? r.slug : '';
  const categorySlug = parentSlug || slug;
  const rawFields = Array.isArray(schema.fields)
    ? schema.fields.filter((f) => isPlainObj(f) &&
        typeof f.key === 'string' && f.key.length <= 128).slice(0, 200)
    : [];
  // Taxonomy field contract over the DB seed snapshot: scoping/
  // required/prominence from taxonomy.py, so a stale union schema
  // can never ask a car for boat/truck/rental/service fields.
  // Summary nodes carry no fields at all: applyTaxonomyScope would
  // otherwise synthesize the full field contract from taxonomy.py
  // even with an empty schema, defeating the summary payload.
  const fields = summary ? [] : applyTaxonomyScope(
    rawFields as Record<string, unknown>[], categorySlug,
    parentSlug ? slug : '',
    typeof r.country_code === 'string' ? r.country_code : '')
    .map((f) => enrichFieldOptions(f, categorySlug, slug, optionMap));
  const nameAr = typeof r.name_ar === 'string' ? r.name_ar : '';
  const nameEn = typeof r.name_en === 'string' ? r.name_en : null;
  return {
    id: r.id, country_code: r.country_code,
    parent_id: r.parent_id ?? null, slug: r.slug, key: r.slug,
    name: lang === 'en' && nameEn ? nameEn : nameAr,
    name_ar: nameAr, name_en: nameEn,
    icon: r.icon ?? null, sort_order: r.sort_order ?? null,
    fields,
    search_synonyms_ar: Array.isArray(schema.search_synonyms_ar)
      ? schema.search_synonyms_ar.filter(
          (x) => typeof x === 'string').slice(0, 50)
      : [],
    subcategories: [] as Record<string, unknown>[],
  };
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
  // category=<root slug> (additive, usage audit 2027-01-02): return
  // only that root's tree and scope the taxonomy_options read to
  // its sets (see loadDbOptionMap). Posting/search callers that
  // know the category stop paying the full-tree 2,266-row option
  // read + ~4MB body; callers without the parameter are unchanged.
  // Unknown/malformed slugs 400 (never a silent full tree), which
  // also bounds the semi-static KV variant set to real roots.
  const categoryRaw = url.searchParams.get('category');
  if (categoryRaw !== null
      && !/^[a-z0-9_-]{1,64}$/.test(categoryRaw)) {
    return errorJson(400, 'filter_invalid', 'filter_invalid');
  }
  const langRaw = url.searchParams.get('lang') ?? 'ar';
  const lang = /^[a-z]{2}(-[A-Za-z]{2})?$/.test(langRaw) ? langRaw.slice(0, 2) : 'ar';
  // view=summary (home grid / interests / waitlist callers, D1 read
  // budget 2027-01-01): tree + names + icon only. The full view also
  // loads every select/multi/year/manual taxonomy option for the
  // country (2,266 rows returned, ~20k scanned pre-0082 index) to
  // enrich posting/filter fields summary callers never read; the
  // parameter existed in clients but the server ignored it, so the
  // home page paid the full posting-form cost on every origin hit.
  const summary = url.searchParams.get('view') === 'summary';
  const { results } = await db.prepare(
    'SELECT id, country_code, parent_id, slug, name_ar, name_en, icon, ' +
    'sort_order' + (summary ? '' : ', attrs_schema_json') +
    ' FROM categories ' +
    'WHERE country_code = ? AND is_active = 1 ' +
    'ORDER BY parent_id ASC, sort_order ASC, slug ASC LIMIT 2000',
  ).bind(country).all<Record<string, unknown>>();
  const rows = safeRows<Record<string, unknown>>(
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
      optFinite(r.sort_order));
  const slugById = new Map<string, string>();
  for (const r of rows) {
    if (r.parent_id == null && typeof r.slug === 'string') {
      slugById.set(String(r.id), r.slug);
    }
  }
  // Resolve the option-read scope BEFORE loading options: the old
  // parent_id path loaded every country's options and only then
  // sliced the tree, so a one-parent request cost the full read.
  // Scope is the root slug of the requested category/parent node,
  // taken from this country's validated rows only.
  let scopeRoot: string | null = null;
  if (categoryRaw !== null) {
    const root = rows.find((r) => r.parent_id == null
      && r.slug === categoryRaw);
    if (!root) {
      return errorJson(400, 'category_not_in_country',
        'category_not_in_country', { country });
    }
    scopeRoot = categoryRaw;
  }
  if (parentId !== null && parentId !== '') {
    const parentRow = rows.find((r) => String(r.id) === parentId);
    if (!parentRow) {
      return errorJson(400, 'parent_not_in_country',
        'parent_not_in_country', { country });
    }
    const parentRoot = parentRow.parent_id == null
      ? String(parentRow.slug)
      : slugById.get(String(parentRow.parent_id)) ?? null;
    if (scopeRoot !== null && parentRoot !== scopeRoot) {
      return errorJson(400, 'filter_invalid', 'filter_invalid');
    }
    scopeRoot = parentRoot;
  }
  const optionMap = summary
    ? new Map<string, Array<Record<string, unknown>>>()
    : await loadDbOptionMap(db, country, lang, scopeRoot);
  const byId = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    const parentSlug = r.parent_id != null
      ? slugById.get(String(r.parent_id)) ?? '' : '';
    byId.set(String(r.id),
      categoryNode(r, lang, optionMap, parentSlug, summary));
  }
  const roots: Record<string, unknown>[] = [];
  for (const r of rows) {
    const node = byId.get(String(r.id))!;
    const parent = r.parent_id != null ? byId.get(String(r.parent_id)) : undefined;
    if (parent) {
      (parent.subcategories as Record<string, unknown>[]).push(node);
    } else if (r.parent_id == null) {
      roots.push(node);
    }
    // Orphan child (parent inactive/missing): never promoted to root.
  }
  // Admin catalog control (disabled/order/custom) for THIS country:
  // stored by the panel, previously read by nobody. One indexed row
  // on the taxonomy-cached origin path.
  const catalogControl = await readSiteControl(db, country, 'catalog');
  const visibleRoots = catalogControl
    ? applyCatalogOverrides(roots, catalogControl) : roots;
  let items = visibleRoots;
  if (parentId !== null && parentId !== '') {
    const parent = byId.get(parentId);
    if (!parent) {
      return errorJson(400, 'parent_not_in_country', 'parent_not_in_country', {
        country,
      });
    }
    items = parent.subcategories as Record<string, unknown>[];
    if (catalogControl && Array.isArray(catalogControl.disabled)) {
      const disabled = new Set(catalogControl.disabled);
      items = items.filter((n) => !disabled.has(n.key as string)
        && !disabled.has(n.slug as string));
    }
  } else if (categoryRaw !== null) {
    items = visibleRoots.filter((n) => n.slug === categoryRaw);
  }
  return json(
    { items, country,
      ...(categoryRaw !== null ? { category: categoryRaw } : {}),
      options_source: summary ? 'summary'
        : optionMap.size ? 'db' : 'fallback' },
    200,
    publicCacheHeaders(country, explicit, 'taxonomy'),
  );
}

// Location q= search ranks Arabic-normalized names/aliases in JS,
// which used to read the whole country location set (LIMIT 20000)
// per distinct query. Cache the validated slim country rows
// in-isolate for 1h (same pattern as groupc locateRowsCache, keyed
// by DB binding) and rank from memory; admin location edits surface
// within the hour. Non-q children queries keep their indexed SQL.
interface LocationSearchRow {
  id: unknown; country_code: unknown; parent_id: unknown;
  level: unknown; slug: unknown; name_ar: unknown; name_en: unknown;
  lat: unknown; lng: unknown; sort_order: unknown;
  name_short_ar: unknown; name_short_en: unknown; aliases_json: unknown;
}
const LOCATION_SEARCH_TTL_MS = 3600_000;
const locationSearchCache = new WeakMap<object,
  Map<string, { storedAt: number; rows: LocationSearchRow[] }>>();
function slimLocationRows(
  results: unknown, country: string,
): LocationSearchRow[] {
  return safeRows<Record<string, unknown>>(
    filterCountryRows(safeRows(results) as { country_code?: unknown }[],
      country))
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
      lng: r.lng ?? null, sort_order: r.sort_order ?? null,
      name_short_ar: r.name_short_ar ?? null,
      name_short_en: r.name_short_en ?? null,
      aliases_json: r.aliases_json ?? null }));
}
async function loadLocationSearchRows(
  db: D1Database, country: string,
): Promise<LocationSearchRow[]> {
  let perDb = locationSearchCache.get(db);
  if (!perDb) { perDb = new Map(); locationSearchCache.set(db, perDb); }
  const hit = perDb.get(country);
  if (hit && Date.now() - hit.storedAt <= LOCATION_SEARCH_TTL_MS) {
    return hit.rows;
  }
  const { results } = await db.prepare(
    'SELECT id, country_code, parent_id, level, slug, name_ar, name_en, ' +
    'name_short_ar, name_short_en, aliases_json, lat, lng, sort_order ' +
    'FROM locations WHERE country_code = ? AND is_active = 1 ' +
    'ORDER BY sort_order ASC, id ASC LIMIT 20000',
  ).bind(country).all<Record<string, unknown>>();
  const rows = slimLocationRows(results, country);
  perDb.delete(country);
  perDb.set(country, { storedAt: Date.now(), rows });
  let total = 0;
  for (const e of perDb.values()) total += e.rows.length;
  while (total > 60000 && perDb.size > 1) {
    const oldest = perDb.keys().next().value as string;
    total -= perDb.get(oldest)?.rows.length ?? 0;
    perDb.delete(oldest);
  }
  return rows;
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
  // City-first search contract (S05): q + level (comma list) + lang.
  // level filters node level anywhere in the country (or under parent_id
  // when given); q matches Arabic-normalized name/short/aliases and
  // English name. Invalid level/lang is a 400, never silently ignored.
  const levelRaw = url.searchParams.get('level');
  const levels = levelRaw === null ? null
    : [...new Set(levelRaw.split(',').map((x) => x.trim()).filter(Boolean))];
  const VALID_LEVELS = new Set(['adm1', 'adm2', 'adm3', 'city', 'district']);
  if (levels !== null && (levels.length === 0 || levels.length > 5 ||
      levels.some((l) => !VALID_LEVELS.has(l)))) {
    return errorJson(400, 'filter_invalid', 'filter_invalid');
  }
  const langRaw = url.searchParams.get('lang');
  if (langRaw !== null && !/^[a-z]{2}(-[A-Za-z]{2})?$/.test(langRaw)) {
    return errorJson(400, 'filter_invalid', 'filter_invalid');
  }
  const qRaw = url.searchParams.get('q');
  const q = qRaw === null ? '' : qRaw.trim().slice(0, 200);
  const searching = q.length > 0 || levels !== null;
  const sig = filterSignature(['location-children', hasParent ? parentId : '',
    levels ? levels.join(',') : '', normalizeArabic(q)]);
  const cursorRaw = url.searchParams.get('cursor');
  const cursor = cursorRaw === null
    ? null
    : decodeCursor(cursorRaw, { kind: 'location-children', country, sig });
  if (cursorRaw !== null && cursor === null) {
    return errorJson(400, 'invalid_cursor', 'invalid_cursor');
  }
  let scoped: LocationSearchRow[];
  if (q.length > 0) {
    // Rank from the 1h in-isolate country rows (see
    // loadLocationSearchRows) instead of a full-country D1 scan
    // per distinct query. Parent/level/cursor filters replicate
    // the old SQL predicates exactly, including keyset order.
    const all = await loadLocationSearchRows(db, country);
    scoped = all.filter((row) =>
      (!hasParent || row.parent_id === parentId)
      && (levels === null || levels.includes(row.level as string))
      && (cursor === null || (typeof row.sort_order === 'number'
        && (row.sort_order > cursor.key
          || (row.sort_order === cursor.key
            && String(row.id) > cursor.id)))));
  } else {
    const binds: unknown[] = [country];
    let sql =
      'SELECT id, country_code, parent_id, level, slug, name_ar, name_en, ' +
      'name_short_ar, name_short_en, aliases_json, lat, lng, sort_order ' +
      'FROM locations WHERE country_code = ? AND is_active = 1';
    if (hasParent) {
      sql += ' AND parent_id = ?';
      binds.push(parentId);
    } else if (!searching) {
      sql += ' AND parent_id IS NULL';
    }
    if (levels !== null) {
      sql += ` AND level IN (${levels.map(() => '?').join(',')})`;
      binds.push(...levels);
    }
    if (cursor !== null) {
      // Keyset over (sort_order, id): no silent 500-row truncation.
      sql += ' AND (sort_order > ? OR (sort_order = ? AND id > ?))';
      binds.push(cursor.key, cursor.key, cursor.id);
    }
    sql += ' ORDER BY sort_order ASC, id ASC LIMIT ?';
    binds.push(limit + 1);
    const { results } = await db.prepare(sql).bind(...binds)
      .all<Record<string, unknown>>();
    scoped = slimLocationRows(results, country);
  }
  let matched = scoped;
  if (q.length > 0) {
    const nq = normalizeArabic(q);
    const scored: { row: (typeof scoped)[number]; score: number }[] = [];
    for (const row of scoped) {
      const names = [row.name_ar, row.name_en, row.name_short_ar,
        row.name_short_en].filter((x) => typeof x === 'string') as string[];
      let aliases: string[] = [];
      if (typeof row.aliases_json === 'string') {
        try {
          const parsed: unknown = JSON.parse(row.aliases_json);
          if (Array.isArray(parsed)) {
            aliases = parsed.filter((x) => typeof x === 'string') as string[];
          }
        } catch { aliases = []; }
      }
      let score = -1;
      for (const name of [...names, ...aliases]) {
        const nn = normalizeArabic(name);
        if (nn === nq) score = Math.max(score, 3);
        else if (nn.startsWith(nq)) score = Math.max(score, 2);
        else if (nn.includes(nq)) score = Math.max(score, 1);
      }
      if (score >= 0) scored.push({ row, score });
    }
    // Same-name tiebreak by level: a city (adm2) is what most users
    // mean, then district (adm3), then EG village (city), then the
    // region (adm1) — otherwise sort_order buried the city under
    // same-named districts in the one-box picker.
    const levelRank = (level: unknown): number =>
      level === 'adm2' ? 0 : level === 'adm3' ? 1
        : level === 'city' || level === 'district' ? 2 : 3;
    scored.sort((a, b) => b.score - a.score ||
      (levelRank(a.row.level) - levelRank(b.row.level)) ||
      (Number(a.row.sort_order ?? 0) - Number(b.row.sort_order ?? 0)) ||
      String(a.row.id).localeCompare(String(b.row.id)));
    matched = scored.map((x) => x.row);
  }
  // Strip search-only columns from the public shape by building the
  // response rows explicitly (no delete on required properties).
  const items = matched.slice(0, limit).map((row) => ({
    id: row.id, country_code: row.country_code,
    parent_id: row.parent_id, level: row.level, slug: row.slug,
    name_ar: row.name_ar, name_en: row.name_en, lat: row.lat,
    lng: row.lng, sort_order: row.sort_order,
    // Short labels for picker rows (city name, not governorate title).
    name_short_ar: row.name_short_ar, name_short_en: row.name_short_en,
  }));
  const last = items[items.length - 1];
  const nextCursor = matched.length > limit && last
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
    publicCacheHeaders(country, explicit, 'taxonomy'),
  );
}

// Pre-publish duplicate warning: draft vs the seller's OWN live
// listings only (advisory, never blocks, never reads other sellers).
// Port of backend/seller_ops.duplicate_candidates; the route was
// missing in Workers so both clients silently got 405.
const DUP_STOP = new Set(['للبيع', 'للايجار', 'للإيجار', 'بيع', 'جديد',
  'مستعمل', 'for', 'sale', 'the', 'a', 'an']);
function dupTokens(text: unknown): Set<string> {
  if (typeof text !== 'string') return new Set();
  const folded = text.slice(0, 300).normalize('NFKD').toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[إأآ]/g, 'ا').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .replace(/ـ/g, '');
  return new Set((folded.match(/[0-9a-z\u0600-\u06ff]+/g) ?? [])
    .filter((t) => t.length > 1 && !DUP_STOP.has(t)));
}
async function duplicateCheck(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', '/api/listings/duplicate-check');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const country = actor.user.country_code;
  const mismatch = clientCountryMismatch(body, country);
  if (mismatch) return mismatch;
  const tokens = dupTokens(body.title);
  if (tokens.size < 2) return jsonNoStore({ matches: [], country_code: country });
  const category = typeof body.category === 'string'
    ? body.category.trim().toLowerCase().slice(0, 80) : '';
  const city = typeof body.city === 'string'
    ? body.city.trim().toLowerCase().slice(0, 120) : '';
  const price = finiteNum(body.price);
  const exclude = typeof body.listing_id === 'string' ? body.listing_id : '';
  const { results } = await actor.db.prepare(
    'SELECT l.id, l.title, l.price_minor, l.currency_code, l.status, ' +
    'c.slug AS category_slug, loc.slug AS city_slug, loc.name_ar AS city_name ' +
    'FROM listings l ' +
    'LEFT JOIN categories c ON c.id = l.category_id AND c.country_code = l.country_code ' +
    'LEFT JOIN locations loc ON loc.id = l.city_id AND loc.country_code = l.country_code ' +
    "WHERE l.seller_id = ? AND l.country_code = ? AND l.deleted_at IS NULL " +
    "AND l.status IN ('active', 'pending') " +
    'ORDER BY l.created_at DESC, l.id DESC LIMIT 200',
  ).bind(actor.user.id, country).all<Record<string, unknown>>();
  const matches: Array<Record<string, unknown>> = [];
  for (const row of safeRows(results)) {
    if (!isPlainObj(row) || cleanId(row.id) === null || row.id === exclude) continue;
    const rowCat = typeof row.category_slug === 'string'
      ? row.category_slug.toLowerCase() : '';
    if (category && rowCat && category !== rowCat) continue;
    const other = dupTokens(row.title);
    if (other.size < 2) continue;
    let inter = 0;
    for (const t of tokens) if (other.has(t)) inter += 1;
    const sim = inter / (tokens.size + other.size - inter);
    if (sim < 0.45) continue;
    const minor = finiteNum(row.price_minor);
    const divisor = ['KWD', 'BHD', 'OMR'].includes(String(row.currency_code)) ? 1000 : 100;
    const rowPrice = minor !== null && minor > 0 ? minor / divisor : null;
    const closePrice = price !== null && price > 0 && rowPrice !== null &&
      Math.abs(price - rowPrice) <= 0.10 * Math.max(price, rowPrice);
    const sameCity = city !== '' && (city === String(row.city_slug ?? '').toLowerCase() ||
      city === String(row.city_name ?? '').trim().toLowerCase());
    if (sim < 0.6 && !closePrice && !sameCity) continue;
    const reasons = [sim >= 0.999 ? 'same_title' : 'similar_title'];
    if (category && rowCat) reasons.push('same_category');
    if (closePrice) reasons.push('close_price');
    if (sameCity) reasons.push('same_city');
    matches.push({
      id: row.id,
      title: typeof row.title === 'string' ? row.title.slice(0, 200) : '',
      similarity: Math.round(sim * 100),
      reasons,
      status: typeof row.status === 'string' ? row.status : 'active',
    });
  }
  matches.sort((a, b) =>
    (b.similarity as number) - (a.similarity as number) ||
    String(a.id).localeCompare(String(b.id)));
  return jsonNoStore({ matches: matches.slice(0, 5), country_code: country });
}

const OWNER_ACTIONS = ['pause', 'resume', 'renew', 'mark-sold', 'republish', 'publish', 'relist'];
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
  } catch (err) {
    // DB/helper throws are contained: 500 JSON, no internal leak.
    // A D1 daily-limit throw is a clean 503 + Retry-After instead.
    return d1LimitOrInternal(err);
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

  if (pathname === '/api/listings') {
    if (method === 'GET') return browseListings(request, env, url);
    if (method === 'POST') return createListing(request, env);
    return methodNotAllowed(['GET', 'POST']);
  }
  if (pathname === '/api/listings/duplicate-check') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return duplicateCheck(request, env);
  }
  if (pathname === '/api/listings/me/mine') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return myListings(request, env, url);
  }
  if (pathname === '/api/search/suggest') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return suggest(request, env, url);
  }
  if (pathname === '/api/meta/countries') {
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
    /^\/api\/listings\/([^/]+)\/(pause|resume|renew|mark-sold|republish|publish|relist|archive|restore|copy|moderate|reveal-contact|contact|similar|price-history)$/,
  );
  if (action) {
    const id = safeDecode(action[1]!);
    if (id === null || cleanId(id) === null) return listingNotFound();
    const name = action[2]!;
    if (name === 'similar') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return similarListings(request, env, url, id);
    }
    if (name === 'price-history') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return listingPriceHistory(request, env, url, id);
    }
    if (name === 'contact') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return revealContact(request, env, url, id);
    }
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (name === 'archive') return archiveListing(request, env, id);
    if (name === 'restore') return restoreListing(request, env, id);
    if (name === 'copy') return copyListing(request, env, id);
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
