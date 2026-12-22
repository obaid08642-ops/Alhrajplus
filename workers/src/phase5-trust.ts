// Phase 5 group B: trust / fraud / reports / support (19 contract
// routes owned here). Blocks stay owned by chat-routes.ts (Phase 4),
// GET /api/cars/{id}/report and GET /api/seller/analytics stay owned
// by groupc-routes.ts (Phase 2) -- this dispatcher returns null for
// all three so exactly one dispatcher owns each route.
//
// Isolation contract (same as Phase 2/4): private surfaces use the
// ACCOUNT country; a differing client country is 409
// country_switch_required; foreign-country / non-owner entities are
// indistinguishable 404s. Public trust reads resolve explicit > cf >
// default (account country when signed in and none explicit) and
// filter by that country. Guest rules: contact + waitlist create are
// guest-ok and rate-bounded; reports/support/vouch/appeal need auth;
// supplied-but-invalid credentials never downgrade to guest.
//
// Fraud honesty: fraudScore() is an explained, deterministic score.
// Crossing the threshold writes ONE human-review alert row
// (fraud_alerts) -- it NEVER bans/suspends a user or hides a listing;
// a human decides. Trust score is explained the same way. KYC
// activation is OFF: a kyc badge shows only when a verified
// trust_identity_verifications row already exists; no route here
// grants one. Trust payloads never carry phone/email values.
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { authenticateRequest } from './auth-routes.ts';
import {
  authRequiredBody,
  dbForCountry,
  isSupportedCountry,
  normalizeArabic,
  parseCountryCode,
  resolveCountry,
} from './logic.mjs';

export const PHASE5_TRUST_ROUTES = [
  'POST /api/reports',
  'GET /api/reports/mine',
  'POST /api/listing-comments/{id}/report',
  'POST /api/listing-questions/{id}/report',
  'POST /api/listings/{id}/appeal',
  'GET /api/listings/{id}/trust-circle',
  'POST /api/trust-circle/vouch',
  'DELETE /api/trust-circle/vouch/{vouched_id}',
  'GET /api/sellers/{seller_id}/trust',
  'GET /api/trust/transparency',
  'POST /api/contact',
  'POST /api/support/tickets',
  'GET /api/support/tickets',
  'GET /api/support/tickets/{id}',
  'POST /api/support/tickets/{id}/replies',
  'POST /api/waitlist',
  'GET /api/waitlist',
  'GET /api/waitlist/demand',
  'DELETE /api/waitlist/{id}',
] as const;

// --- Pure scoring (exported for tests / admin reuse) -------------------------

export interface FraudSignals {
  accountAgeDays: number;
  openReports: number;
  actionedReports: number;
  distinctReporters: number;
  guardBlocks30d: number;
  listingsLast24h: number;
  listingsLastHour: number;
  duplicateListings: number;
  blocksReceived: number;
}
export interface ScoreReason { key: string; points: number; detail: string }
export interface FraudScore {
  score: number;
  level: 'low' | 'medium' | 'high';
  threshold: number;
  alert: boolean;
  reasons: ScoreReason[];
  auto_action: 'none';
}
export const FRAUD_ALERT_THRESHOLD = 60;

const nonNeg = (v: unknown): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : 0;
  return Math.max(0, n);
};

/** Explained fraud score 0..100. Pure: same signals, same score.
 *  `alert` only means "queue for a human" -- auto_action is always
 *  'none'; this function cannot ban anyone. */
export function fraudScore(input: Partial<FraudSignals>): FraudScore {
  const s: FraudSignals = {
    accountAgeDays: nonNeg(input.accountAgeDays),
    openReports: Math.trunc(nonNeg(input.openReports)),
    actionedReports: Math.trunc(nonNeg(input.actionedReports)),
    distinctReporters: Math.trunc(nonNeg(input.distinctReporters)),
    guardBlocks30d: Math.trunc(nonNeg(input.guardBlocks30d)),
    listingsLast24h: Math.trunc(nonNeg(input.listingsLast24h)),
    listingsLastHour: Math.trunc(nonNeg(input.listingsLastHour)),
    duplicateListings: Math.trunc(nonNeg(input.duplicateListings)),
    blocksReceived: Math.trunc(nonNeg(input.blocksReceived)),
  };
  const reasons: ScoreReason[] = [];
  const add = (key: string, points: number, detail: string): void => {
    if (points > 0) reasons.push({ key, points, detail });
  };
  add('new_account',
    s.accountAgeDays < 1 ? 20 : s.accountAgeDays < 7 ? 12 : s.accountAgeDays < 30 ? 5 : 0,
    `account age ${Math.floor(s.accountAgeDays)}d`);
  add('open_reports', Math.min(30, s.openReports * 10),
    `${s.openReports} open report(s) against this account/listings`);
  add('actioned_reports', Math.min(30, s.actionedReports * 15),
    `${s.actionedReports} report(s) previously actioned`);
  add('many_reporters', s.distinctReporters >= 3 ? 10 : 0,
    `${s.distinctReporters} distinct reporters`);
  add('guard_blocks', Math.min(25, s.guardBlocks30d * 5),
    `${s.guardBlocks30d} chat guard block(s) in 30d`);
  add('listing_velocity_24h',
    s.listingsLast24h > 20 ? 20 : s.listingsLast24h > 10 ? 12 : s.listingsLast24h > 5 ? 6 : 0,
    `${s.listingsLast24h} listing(s) created in 24h`);
  add('listing_velocity_1h', s.listingsLastHour > 5 ? 15 : 0,
    `${s.listingsLastHour} listing(s) created in 1h`);
  add('duplicate_listings',
    s.duplicateListings >= 5 ? 20 : s.duplicateListings >= 3 ? 12 : s.duplicateListings >= 2 ? 6 : 0,
    `${s.duplicateListings} duplicate listing(s) (same normalized title)`);
  add('blocks_received', Math.min(10, s.blocksReceived * 2),
    `blocked by ${s.blocksReceived} user(s)`);
  const score = Math.min(100, reasons.reduce((sum, r) => sum + r.points, 0));
  return {
    score,
    level: score >= FRAUD_ALERT_THRESHOLD ? 'high' : score >= 30 ? 'medium' : 'low',
    threshold: FRAUD_ALERT_THRESHOLD,
    alert: score >= FRAUD_ALERT_THRESHOLD,
    reasons,
    auto_action: 'none',
  };
}

export interface TrustSignals {
  accountAgeDays: number;
  emailVerified: boolean;
  phoneVerified: boolean;
  kycVerified: boolean;
  ratingAvg: number | null;
  ratingCount: number;
  soldCount: number;
  activeCount: number;
  vouchesReceived: number;
  openReports: number;
  actionedReports: number;
  guardBlocks30d: number;
}
export interface TrustFactor { key: string; impact: number; detail: string }
export interface TrustScore {
  score: number;
  tier: 'new' | 'building' | 'trusted' | 'highly_trusted';
  factors: TrustFactor[];
}

/** Explained trust score 0..100. Pure. KYC contributes only when a
 *  verified flag row exists (caller passes kycVerified); scoring
 *  itself never grants verification. */
export function trustScore(input: Partial<TrustSignals>): TrustScore {
  const age = nonNeg(input.accountAgeDays);
  const ratingCount = Math.trunc(nonNeg(input.ratingCount));
  const ratingAvg = typeof input.ratingAvg === 'number' && Number.isFinite(input.ratingAvg)
    ? Math.min(5, Math.max(0, input.ratingAvg)) : null;
  const factors: TrustFactor[] = [];
  const add = (key: string, impact: number, detail: string): void => {
    if (impact !== 0) factors.push({ key, impact: Math.round(impact), detail });
  };
  add('account_age', age >= 365 ? 20 : age >= 180 ? 15 : age >= 90 ? 10 : age >= 30 ? 6 : age >= 7 ? 3 : 0,
    `member for ${Math.floor(age)}d`);
  add('email_verified', input.emailVerified ? 5 : 0, 'email verified');
  add('phone_verified', input.phoneVerified ? 5 : 0, 'phone verified');
  add('kyc_verified', input.kycVerified ? 10 : 0, 'identity verified (flag row)');
  if (ratingAvg !== null && ratingCount > 0) {
    const confidence = Math.min(ratingCount, 10) / 10;
    add('ratings', (ratingAvg / 5) * 25 * confidence,
      `${ratingAvg.toFixed(1)} average over ${ratingCount} rating(s)`);
  }
  add('sold_listings', Math.min(15, Math.trunc(nonNeg(input.soldCount)) * 3),
    `${Math.trunc(nonNeg(input.soldCount))} sold listing(s)`);
  add('active_listings', Math.min(5, Math.trunc(nonNeg(input.activeCount))),
    `${Math.trunc(nonNeg(input.activeCount))} active listing(s)`);
  add('vouches', Math.min(10, Math.trunc(nonNeg(input.vouchesReceived)) * 2),
    `${Math.trunc(nonNeg(input.vouchesReceived))} trust-circle vouch(es)`);
  add('open_reports', -Math.min(30, Math.trunc(nonNeg(input.openReports)) * 10),
    `${Math.trunc(nonNeg(input.openReports))} open report(s)`);
  add('actioned_reports', -Math.min(30, Math.trunc(nonNeg(input.actionedReports)) * 15),
    `${Math.trunc(nonNeg(input.actionedReports))} actioned report(s)`);
  add('guard_blocks', -Math.min(20, Math.trunc(nonNeg(input.guardBlocks30d)) * 5),
    `${Math.trunc(nonNeg(input.guardBlocks30d))} chat guard block(s) in 30d`);
  const score = Math.max(0, Math.min(100,
    factors.reduce((sum, f) => sum + f.impact, 0)));
  return {
    score,
    tier: score >= 75 ? 'highly_trusted' : score >= 50 ? 'trusted'
      : score >= 25 ? 'building' : 'new',
    factors,
  };
}

// --- Shared plumbing (conventions copied from chat/phase4-assist) ------------

interface UserRow {
  id: string; country_code: string; display_name: string; status: string; role: string;
  email_verified_at: number | null; phone_verified_at: number | null;
  created_at: number; deleted_at: number | null;
}
interface Actor { user: UserRow; db: D1Database }
type CountryResult = { country: string; explicit: boolean } | { error: Response };

const dbNotConfigured = (): Response =>
  errorJson(503, 'db_not_configured', 'db_not_configured');
const notFound = (what: string): Response =>
  errorJson(404, `${what}_not_found`, `${what}_not_found`);
const invalid = (field: string): Response =>
  errorJson(422, `${field}_invalid`, `${field}_invalid`, { field });
const iso = (ms: number): string => new Date(ms).toISOString();
const isActor = (v: Actor | { error: Response }): v is Actor => !('error' in v);

function resolveRequestCountry(request: Request, url: URL, env: Env): CountryResult {
  const explicitValues: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    for (const value of url.searchParams.getAll(name)) {
      if (value.trim() !== '') explicitValues.push(value);
    }
  }
  const distinct = [...new Set(explicitValues.map((v) => v.trim().toUpperCase()))];
  if (distinct.length > 1) {
    return { error: errorJson(400, 'country_conflict', 'country_conflict', { countries: distinct }) };
  }
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  const resolved = resolveCountry({
    explicit: distinct[0],
    detected: typeof cf?.country === 'string' ? cf.country : undefined,
    fallback: env.DEFAULT_COUNTRY ?? 'EG',
  });
  if (resolved.country === null) {
    return { error: errorJson(400, 'country_unsupported', 'country_unsupported', { country: distinct[0] ?? null }) };
  }
  return { country: resolved.country, explicit: resolved.source === 'explicit' };
}

/** Body reader distinguishing empty ({} when allowEmpty) from malformed. */
async function readBody(
  request: Request, allowEmpty = false,
): Promise<Record<string, unknown> | null> {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(length) && length > 131072) return null;
  try {
    const text = await request.text();
    if (text.length > 131072) return null;
    if (text.trim() === '') return allowEmpty ? {} : null;
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>) : null;
  } catch { return null; }
}

async function loadActor(
  request: Request, env: Env, action: string, pathname: string,
): Promise<Actor | null | { error: Response }> {
  const auth = await authenticateRequest(request, env);
  if (auth.state === 'none') return null;
  if (auth.state === 'invalid') {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (auth.state === 'unverifiable') {
    return { error: errorJson(503, 'provider_not_configured', 'provider_not_configured') };
  }
  const claimsCountry = parseCountryCode(auth.claims.country);
  const db = claimsCountry !== null && isSupportedCountry(claimsCountry)
    ? dbForCountry(env, claimsCountry) : env.DB;
  if (!db) return { error: dbNotConfigured() };
  const user = await db.prepare(
    'SELECT id, country_code, display_name, status, role, email_verified_at, ' +
    'phone_verified_at, created_at, deleted_at FROM users WHERE id = ?',
  ).bind(auth.claims.sub).first<UserRow>();
  if (!user || user.deleted_at !== null) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (user.status !== 'active') {
    return { error: errorJson(403, 'account_not_active', 'account_not_active') };
  }
  if (!isSupportedCountry(user.country_code)) {
    return { error: errorJson(403, 'account_country_unsupported', 'account_country_unsupported') };
  }
  return { user, db: dbForCountry(env, user.country_code) ?? db };
}

async function requireActor(
  request: Request, env: Env, action: string, pathname: string,
): Promise<Actor | { error: Response }> {
  const actor = await loadActor(request, env, action, pathname);
  if (actor === null) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  return actor;
}

function countrySwitchError(actor: Actor, raw: unknown): Response | null {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const cc = String(raw).trim().toUpperCase();
  if (!isSupportedCountry(cc)) {
    return errorJson(400, 'country_unsupported', 'country_unsupported', { country: cc });
  }
  if (cc !== actor.user.country_code) {
    return errorJson(409, 'country_switch_required', 'country_switch_required', {
      country: cc, account_country: actor.user.country_code,
    });
  }
  return null;
}

/** Public-read country: explicit wins; signed-in with none explicit
 *  reads their account market; guests fall back cf > default. */
function publicCountry(
  request: Request, url: URL, env: Env, actor: Actor | null,
): CountryResult {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved;
  if (!resolved.explicit && actor !== null) {
    return { country: actor.user.country_code, explicit: false };
  }
  return resolved;
}

const safeDecode = (segment: string): string | null => {
  try { return decodeURIComponent(segment); } catch { return null; }
};
const validId = (raw: string | null): string | null =>
  raw !== null && raw.trim() !== '' && raw.length <= 128 && !raw.includes('/')
    ? raw.trim() : null;

function strField(
  body: Record<string, unknown>, field: string, max: number, min = 0,
): string | null {
  const v = body[field];
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length >= min && t.length <= max ? t : null;
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const validEmail = (v: string): boolean => v.length <= 254 && EMAIL_RE.test(v);

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** Rate-limit bucket: only Cloudflare's own header is trustworthy. */
async function ipHash(request: Request, country: string): Promise<string> {
  return sha256Hex(`${country}:${request.headers.get('cf-connecting-ip') ?? 'no-ip'}`);
}

async function audit(
  db: D1Database, country: string, actorId: string | null, action: string,
  targetType: string, targetId: string, details: Record<string, unknown>,
): Promise<void> {
  try {
    await db.prepare(
      'INSERT INTO audit_log (id, country_code, actor_id, actor_kind, action, ' +
      'target_type, target_id, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(crypto.randomUUID(), country, actorId, actorId ? 'user' : 'system',
      action, targetType, targetId, JSON.stringify(details), Date.now()).run();
  } catch { /* audit must never break the user action */ }
}

function paging(url: URL, defaultLimit = 50, maxLimit = 100):
  { limit: number; offset: number } | { error: Response } {
  const rawLimit = url.searchParams.get('limit');
  const rawOffset = url.searchParams.get('offset');
  let limit = defaultLimit;
  let offset = 0;
  if (rawLimit !== null && rawLimit.trim() !== '') {
    if (!/^\d+$/.test(rawLimit.trim())) return { error: invalid('limit') };
    limit = Math.max(1, Math.min(Number(rawLimit), maxLimit));
  }
  if (rawOffset !== null && rawOffset.trim() !== '') {
    if (!/^\d+$/.test(rawOffset.trim())) return { error: invalid('offset') };
    offset = Math.min(Number(rawOffset), 100000);
  }
  return { limit, offset };
}

// --- Fraud signal gathering + alert queue (human decides) --------------------

interface SignalRow {
  created_at: number; open_reports: number; actioned_reports: number;
  distinct_reporters: number; guard_blocks: number; listings_24h: number;
  listings_1h: number; duplicate_listings: number; blocks_received: number;
}

async function gatherSignals(
  db: D1Database, country: string, userId: string, now: number,
): Promise<FraudSignals | null> {
  const row = await db.prepare(
    'SELECT u.created_at AS created_at, ' +
    '(SELECT COUNT(*) FROM reports r WHERE r.country_code = ? AND ' +
    "  r.status IN ('open','reviewing') AND (" +
    "   (r.target_type = 'user' AND r.target_id = u.id) OR " +
    "   (r.target_type = 'listing' AND r.target_id IN " +
    '     (SELECT id FROM listings WHERE seller_id = u.id AND country_code = ?)) OR ' +
    "   (r.target_type = 'comment' AND r.target_id IN " +
    '     (SELECT id FROM listing_comments WHERE author_id = u.id AND country_code = ?)) OR ' +
    "   (r.target_type = 'question' AND r.target_id IN " +
    '     (SELECT id FROM listing_questions WHERE asker_id = u.id AND country_code = ?)) OR ' +
    "   (r.target_type = 'message' AND r.target_id IN " +
    '     (SELECT id FROM messages WHERE sender_id = u.id AND country_code = ?))' +
    '  )) AS open_reports, ' +
    '(SELECT COUNT(*) FROM reports r WHERE r.country_code = ? AND ' +
    "  r.status = 'actioned' AND (" +
    "   (r.target_type = 'user' AND r.target_id = u.id) OR " +
    "   (r.target_type = 'listing' AND r.target_id IN " +
    '     (SELECT id FROM listings WHERE seller_id = u.id AND country_code = ?))' +
    '  )) AS actioned_reports, ' +
    '(SELECT COUNT(DISTINCT r.reporter_id) FROM reports r WHERE r.country_code = ? AND (' +
    "   (r.target_type = 'user' AND r.target_id = u.id) OR " +
    "   (r.target_type = 'listing' AND r.target_id IN " +
    '     (SELECT id FROM listings WHERE seller_id = u.id AND country_code = ?))' +
    '  )) AS distinct_reporters, ' +
    '(SELECT COUNT(*) FROM chat_block_events g WHERE g.country_code = ? ' +
    '  AND g.sender_id = u.id AND g.created_at >= ?) AS guard_blocks, ' +
    '(SELECT COUNT(*) FROM listings l WHERE l.country_code = ? AND l.seller_id = u.id ' +
    '  AND l.deleted_at IS NULL AND l.created_at >= ?) AS listings_24h, ' +
    '(SELECT COUNT(*) FROM listings l WHERE l.country_code = ? AND l.seller_id = u.id ' +
    '  AND l.deleted_at IS NULL AND l.created_at >= ?) AS listings_1h, ' +
    '(SELECT COALESCE(SUM(c - 1), 0) FROM (SELECT COUNT(*) AS c FROM listings l ' +
    '  WHERE l.country_code = ? AND l.seller_id = u.id AND l.deleted_at IS NULL ' +
    "  AND l.status <> 'deleted' GROUP BY l.title_norm HAVING COUNT(*) > 1)) " +
    '  AS duplicate_listings, ' +
    '(SELECT COUNT(*) FROM blocks b WHERE b.country_code = ? AND b.blocked_id = u.id) ' +
    '  AS blocks_received ' +
    'FROM users u WHERE u.id = ? AND u.country_code = ? AND u.deleted_at IS NULL',
  ).bind(
    country, country, country, country, country,
    country, country, country, country,
    country, now - 30 * 86400_000,
    country, now - 86400_000, country, now - 3600_000,
    country, country, userId, country,
  ).first<SignalRow>();
  if (!row) return null;
  return {
    accountAgeDays: Math.max(0, (now - row.created_at) / 86400_000),
    openReports: row.open_reports,
    actionedReports: row.actioned_reports,
    distinctReporters: row.distinct_reporters,
    guardBlocks30d: row.guard_blocks,
    listingsLast24h: row.listings_24h,
    listingsLastHour: row.listings_1h,
    duplicateListings: row.duplicate_listings,
    blocksReceived: row.blocks_received,
  };
}

/** Evaluate one account; queue/update a human-review alert at/above
 *  threshold. NEVER touches users.status or listings.status. */
async function evaluateFraud(
  db: D1Database, country: string, userId: string,
): Promise<FraudScore | null> {
  const now = Date.now();
  const signals = await gatherSignals(db, country, userId, now);
  if (!signals) return null;
  const result = fraudScore(signals);
  if (result.alert) {
    await db.prepare(
      'INSERT INTO fraud_alerts (id, country_code, user_id, kind, severity, score, ' +
      'threshold, level, details_json, reasons_json, signals_json, status, ' +
      'occurrences, first_seen_at, last_seen_at, created_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ' +
      "'open', 1, ?, ?, ?, ?) " +
      "ON CONFLICT(country_code, user_id) WHERE status IN ('open', 'reviewing') " +
      'DO UPDATE SET score = excluded.score, severity = excluded.severity, ' +
      'level = excluded.level, details_json = excluded.details_json, ' +
      'reasons_json = excluded.reasons_json, signals_json = excluded.signals_json, ' +
      'occurrences = fraud_alerts.occurrences + 1, ' +
      'last_seen_at = excluded.last_seen_at, updated_at = excluded.updated_at',
    ).bind(
      crypto.randomUUID(), country, userId, 'fraud_score',
      result.level === 'high' ? 'high' : 'medium',
      result.score, result.threshold,
      result.level === 'high' ? 'high' : 'medium',
      JSON.stringify({ reasons: result.reasons, signals, auto_action: 'none' }),
      JSON.stringify(result.reasons), JSON.stringify(signals), now, now, now, now,
    ).run();
    await audit(db, country, null, 'fraud_alert_queued', 'user', userId,
      { score: result.score, threshold: result.threshold, auto_action: 'none' });
  }
  return result;
}

// --- Reports -----------------------------------------------------------------

const REPORT_REASONS = new Set([
  'spam', 'scam', 'prohibited_item', 'wrong_category', 'offensive', 'duplicate', 'other',
]);
const REPORT_TARGETS = new Set(['listing', 'user', 'comment', 'question', 'message']);
const severityFor = (reason: string): 'low' | 'medium' | 'high' =>
  reason === 'scam' || reason === 'prohibited_item' ? 'high'
    : reason === 'wrong_category' ? 'low' : 'medium';
const slaMs = (severity: string): number =>
  severity === 'high' ? 24 * 3600_000 : severity === 'medium' ? 72 * 3600_000 : 168 * 3600_000;
/** Legacy client status vocabulary over the DB status. */
const reportStatusView = (status: string): string =>
  status === 'open' ? 'received' : status === 'reviewing' ? 'under_review'
    : status === 'actioned' ? 'action_taken' : status === 'dismissed' ? 'no_violation' : status;

interface ReportRow {
  id: string; target_type: string; target_id: string; reason: string;
  details: string; status: string; severity: string; sla_due_at: number | null;
  created_at: number;
}
const reportView = (r: ReportRow, country: string): Record<string, unknown> => ({
  id: r.id, country_code: country, target_type: r.target_type, target_id: r.target_id,
  reason: r.reason, details: r.details, status: reportStatusView(r.status),
  severity: r.severity,
  sla_due_at: r.sla_due_at === null ? null : iso(r.sla_due_at),
  created_at: iso(r.created_at),
});

/** Resolve report target owner in-country; null = indistinguishable 404. */
async function reportTargetOwner(
  actor: Actor, targetType: string, targetId: string,
): Promise<string | null> {
  const country = actor.user.country_code;
  const sql = targetType === 'listing'
    ? 'SELECT seller_id AS owner FROM listings WHERE id = ? AND country_code = ? AND deleted_at IS NULL'
    : targetType === 'user'
      ? 'SELECT id AS owner FROM users WHERE id = ? AND country_code = ? AND deleted_at IS NULL'
      : targetType === 'comment'
        ? 'SELECT author_id AS owner FROM listing_comments WHERE id = ? AND country_code = ? AND deleted_at IS NULL'
        : targetType === 'question'
          ? 'SELECT asker_id AS owner FROM listing_questions WHERE id = ? AND country_code = ?'
          : 'SELECT sender_id AS owner FROM messages WHERE id = ? AND country_code = ?';
  const row = await actor.db.prepare(sql).bind(targetId, country)
    .first<{ owner: string }>();
  return row?.owner ?? null;
}

async function createReport(
  actor: Actor, targetType: string, targetId: string,
  reason: string, details: string,
): Promise<Response> {
  const country = actor.user.country_code;
  const owner = await reportTargetOwner(actor, targetType, targetId);
  if (owner === null) return notFound(targetType);
  if (owner === actor.user.id) {
    return errorJson(400, 'cannot_report_own_content', 'cannot_report_own_content');
  }
  const existing = await actor.db.prepare(
    'SELECT id, target_type, target_id, reason, details, status, severity, ' +
    'sla_due_at, created_at FROM reports WHERE reporter_id = ? AND target_type = ? AND target_id = ?',
  ).bind(actor.user.id, targetType, targetId).first<ReportRow>();
  if (existing) {
    // Dedupe: one report per reporter+target, returned unchanged.
    return jsonNoStore({
      success: true, deduplicated: true, ...reportView(existing, country),
    });
  }
  const now = Date.now();
  const recent = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM reports WHERE reporter_id = ? AND country_code = ? AND created_at >= ?',
  ).bind(actor.user.id, country, now - 86400_000).first<{ n: number }>();
  if ((recent?.n ?? 0) >= 30) {
    return errorJson(429, 'report_rate_limited', 'report_rate_limited');
  }
  const severity = severityFor(reason);
  const id = crypto.randomUUID();
  const inserted = await actor.db.prepare(
    'INSERT OR IGNORE INTO reports (id, country_code, reporter_id, target_type, ' +
    'target_id, reason, details, status, severity, sla_due_at, created_at, updated_at) ' +
    "VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)",
  ).bind(id, country, actor.user.id, targetType, targetId, reason, details,
    severity, now + slaMs(severity), now, now).run();
  const row = await actor.db.prepare(
    'SELECT id, target_type, target_id, reason, details, status, severity, ' +
    'sla_due_at, created_at FROM reports WHERE reporter_id = ? AND target_type = ? AND target_id = ?',
  ).bind(actor.user.id, targetType, targetId).first<ReportRow>();
  if (!row) return errorJson(500, 'internal_error', 'internal_error');
  const deduplicated = (inserted.meta.changes ?? 0) === 0;
  if (!deduplicated) {
    await audit(actor.db, country, actor.user.id, 'report_created', targetType, targetId,
      { report_id: row.id, reason, severity });
    // Alert-only fraud evaluation of the reported account.
    await evaluateFraud(actor.db, country, owner);
  }
  return jsonNoStore({
    success: true, deduplicated, ...reportView(row, country),
  });
}

function parseReportBody(body: Record<string, unknown>):
  { reason: string; details: string } | { error: Response } {
  const reason = body.reason === undefined || body.reason === null
    ? 'other' : body.reason;
  if (typeof reason !== 'string' || !REPORT_REASONS.has(reason)) {
    return { error: invalid('reason') };
  }
  const details = body.details === undefined || body.details === null ? '' : body.details;
  if (typeof details !== 'string' || details.length > 1000) {
    return { error: invalid('details') };
  }
  return { reason, details: details.trim() };
}

async function handleCreateReport(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'report', '/api/reports');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const targetType = body.target_type;
  if (typeof targetType !== 'string' || !REPORT_TARGETS.has(targetType)) {
    return invalid('target_type');
  }
  const targetId = typeof body.target_id === 'string' ? validId(body.target_id) : null;
  if (!targetId) return invalid('target_id');
  const parsed = parseReportBody(body);
  if ('error' in parsed) return parsed.error;
  return createReport(actor, targetType, targetId, parsed.reason, parsed.details);
}

async function handleTargetReport(
  request: Request, env: Env, targetType: 'comment' | 'question', targetId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'report', `/api/listing-${targetType}s/${targetId}/report`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request, true);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const parsed = parseReportBody(body);
  if ('error' in parsed) return parsed.error;
  return createReport(actor, targetType, targetId, parsed.reason, parsed.details);
}

async function handleMyReports(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'report', '/api/reports/mine');
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, url.searchParams.get('country_code') ?? undefined);
  if (guard) return guard;
  const page = paging(url);
  if ('error' in page) return page.error;
  const country = actor.user.country_code;
  const total = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM reports WHERE reporter_id = ? AND country_code = ?',
  ).bind(actor.user.id, country).first<{ n: number }>();
  const { results } = await actor.db.prepare(
    'SELECT id, target_type, target_id, reason, details, status, severity, ' +
    'sla_due_at, created_at FROM reports WHERE reporter_id = ? AND country_code = ? ' +
    'ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?',
  ).bind(actor.user.id, country, page.limit, page.offset).all<ReportRow>();
  return jsonNoStore({
    country_code: country,
    items: results.map((r) => reportView(r, country)),
    total: total?.n ?? 0, limit: page.limit, offset: page.offset,
  });
}

// --- Listing appeal ------------------------------------------------------------

async function handleAppeal(
  request: Request, env: Env, listingId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/listings/${listingId}/appeal`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const reason = strField(body, 'reason', 2000, 1)
    ?? strField(body, 'message', 2000, 1);
  if (reason === null) return invalid('reason');
  const country = actor.user.country_code;
  const listing = await actor.db.prepare(
    'SELECT id, status FROM listings WHERE id = ? AND seller_id = ? ' +
    'AND country_code = ? AND deleted_at IS NULL',
  ).bind(listingId, actor.user.id, country)
    .first<{ id: string; status: string }>();
  if (!listing) return notFound('listing');
  if (listing.status !== 'rejected' && listing.status !== 'hidden') {
    return errorJson(409, 'appeal_not_available', 'appeal_not_available',
      { listing_status: listing.status });
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  const inserted = await actor.db.prepare(
    'INSERT OR IGNORE INTO listing_appeals (id, country_code, listing_id, user_id, ' +
    "reason, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)",
  ).bind(id, country, listingId, actor.user.id, reason, now, now).run();
  const row = await actor.db.prepare(
    'SELECT id, status, created_at FROM listing_appeals WHERE listing_id = ? ' +
    "AND user_id = ? AND country_code = ? AND status = 'pending' " +
    'ORDER BY created_at DESC LIMIT 1',
  ).bind(listingId, actor.user.id, country)
    .first<{ id: string; status: string; created_at: number }>();
  if (!row) return errorJson(500, 'internal_error', 'internal_error');
  const deduplicated = (inserted.meta.changes ?? 0) === 0;
  if (!deduplicated) {
    await audit(actor.db, country, actor.user.id, 'listing_appeal_created',
      'listing', listingId, { appeal_id: row.id });
    try {
      // Admin group decides appeals from admin_appeals (0020); mirror
      // the same id there when present so its queue sees this appeal.
      await actor.db.prepare(
        'INSERT OR IGNORE INTO admin_appeals (id, country_code, kind, user_id, ' +
        "listing_id, status, reason, created_at, updated_at) " +
        "VALUES (?, ?, 'listing', ?, ?, 'pending', ?, ?, ?)",
      ).bind(row.id, country, actor.user.id, listingId, reason, now, now).run();
    } catch { /* admin_appeals not migrated yet */ }
  }
  return jsonNoStore({
    success: true, deduplicated, id: row.id, appeal_id: row.id,
    listing_id: listingId, status: row.status, country_code: country,
    created_at: iso(row.created_at),
  });
}

// --- Trust circle + seller trust ----------------------------------------------

async function kycVerified(
  db: D1Database, country: string, userId: string, now: number,
): Promise<boolean> {
  // Badge only from an existing verified flag row; KYC activation OFF.
  const row = await db.prepare(
    'SELECT 1 AS x FROM trust_identity_verifications WHERE country_code = ? ' +
    "AND user_id = ? AND kind = 'identity' AND status = 'verified' " +
    'AND verified_at IS NOT NULL AND (expires_at IS NULL OR expires_at > ?) LIMIT 1',
  ).bind(country, userId, now).first<{ x: number }>();
  if (row !== null) return true;
  try {
    // Admin group (0020) records reviews separately; badge only when
    // it explicitly marked the row badge_visible (KYC on + approved).
    const review = await db.prepare(
      'SELECT 1 AS x FROM verification_reviews WHERE country_code = ? ' +
      "AND user_id = ? AND kind = 'identity' AND status = 'approved' " +
      'AND badge_visible = 1 LIMIT 1',
    ).bind(country, userId).first<{ x: number }>();
    return review !== null;
  } catch { return false; }
}

interface SellerTrustRow {
  id: string; display_name: string; created_at: number;
  email_verified_at: number | null; phone_verified_at: number | null;
  rating_avg: number | null; rating_count: number;
  active_count: number; sold_count: number; vouches: number;
}

async function sellerTrustPayload(
  db: D1Database, country: string, sellerId: string,
): Promise<Record<string, unknown> | null> {
  const now = Date.now();
  const seller = await db.prepare(
    'SELECT u.id AS id, u.display_name AS display_name, u.created_at AS created_at, ' +
    'u.email_verified_at AS email_verified_at, u.phone_verified_at AS phone_verified_at, ' +
    '(SELECT AVG(stars) FROM seller_ratings r WHERE r.country_code = ? ' +
    "  AND r.seller_id = u.id AND r.status = 'visible') AS rating_avg, " +
    '(SELECT COUNT(*) FROM seller_ratings r WHERE r.country_code = ? ' +
    "  AND r.seller_id = u.id AND r.status = 'visible') AS rating_count, " +
    '(SELECT COUNT(*) FROM listings l WHERE l.country_code = ? AND l.seller_id = u.id ' +
    "  AND l.status = 'active' AND l.deleted_at IS NULL " +
    '  AND (l.expires_at IS NULL OR l.expires_at > ?)) AS active_count, ' +
    '(SELECT COUNT(*) FROM listings l WHERE l.country_code = ? AND l.seller_id = u.id ' +
    "  AND l.status = 'sold' AND l.deleted_at IS NULL) AS sold_count, " +
    '(SELECT COUNT(*) FROM trust_vouches v WHERE v.country_code = ? ' +
    '  AND v.vouched_id = u.id) AS vouches ' +
    "FROM users u WHERE u.id = ? AND u.country_code = ? AND u.status = 'active' " +
    'AND u.deleted_at IS NULL',
  ).bind(country, country, country, now, country, country, sellerId, country)
    .first<SellerTrustRow>();
  if (!seller) return null;
  const signals = await gatherSignals(db, country, sellerId, now);
  const kyc = await kycVerified(db, country, sellerId, now);
  const scored = trustScore({
    accountAgeDays: Math.max(0, (now - seller.created_at) / 86400_000),
    emailVerified: seller.email_verified_at !== null,
    phoneVerified: seller.phone_verified_at !== null,
    kycVerified: kyc,
    ratingAvg: seller.rating_avg,
    ratingCount: seller.rating_count,
    soldCount: seller.sold_count,
    activeCount: seller.active_count,
    vouchesReceived: seller.vouches,
    openReports: signals?.openReports ?? 0,
    actionedReports: signals?.actionedReports ?? 0,
    guardBlocks30d: signals?.guardBlocks30d ?? 0,
  });
  const earned: string[] = [];
  if (kyc) earned.push('kyc_verified');
  if (seller.email_verified_at !== null) earned.push('email_verified');
  if (seller.phone_verified_at !== null) earned.push('phone_verified');
  if (seller.vouches >= 3) earned.push('vouched');
  if (seller.sold_count >= 5) earned.push('experienced_seller');
  // No phone/email values ever leave this payload -- booleans only.
  return {
    seller_id: seller.id,
    display_name: seller.display_name,
    country_code: country,
    score: scored.score,
    tier: scored.tier,
    badge: kyc,
    kyc_verified: kyc,
    kyc_activation: 'off',
    earned,
    factors: scored.factors,
    rating_avg: seller.rating_avg === null
      ? 0 : Math.round(seller.rating_avg * 10) / 10,
    rating_count: seller.rating_count,
    active_count: seller.active_count,
    sold_count: seller.sold_count,
    vouches_received: seller.vouches,
    email_verified: seller.email_verified_at !== null,
    phone_verified: seller.phone_verified_at !== null,
    member_since: iso(seller.created_at),
    signals_available: signals !== null,
  };
}

async function handleSellerTrust(
  request: Request, env: Env, url: URL, sellerId: string,
): Promise<Response> {
  const actor = await loadActor(request, env, 'personal', `/api/sellers/${sellerId}/trust`);
  if (actor !== null && !isActor(actor)) return actor.error;
  const resolved = publicCountry(request, url, env, actor);
  if ('error' in resolved) return resolved.error;
  const db = dbForCountry(env, resolved.country);
  if (!db) return dbNotConfigured();
  const payload = await sellerTrustPayload(db, resolved.country, sellerId);
  if (!payload) return notFound('seller');
  return json(payload, 200, { 'cache-control': 'private, no-store' });
}

async function handleListingTrustCircle(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const actor = await loadActor(request, env, 'personal', `/api/listings/${listingId}/trust-circle`);
  if (actor !== null && !isActor(actor)) return actor.error;
  const resolved = publicCountry(request, url, env, actor);
  if ('error' in resolved) return resolved.error;
  const country = resolved.country;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const listing = await db.prepare(
    'SELECT id, seller_id FROM listings WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(listingId, country).first<{ id: string; seller_id: string }>();
  if (!listing) return notFound('listing');
  const vouches = await db.prepare(
    'SELECT COUNT(*) AS n FROM trust_vouches WHERE country_code = ? AND vouched_id = ?',
  ).bind(country, listing.seller_id).first<{ n: number }>();
  let inYourCircle = false;
  let mutualVouches = 0;
  if (actor !== null && actor.user.country_code === country) {
    const mine = await db.prepare(
      'SELECT 1 AS x FROM trust_vouches WHERE country_code = ? AND voucher_id = ? AND vouched_id = ?',
    ).bind(country, actor.user.id, listing.seller_id).first<{ x: number }>();
    inYourCircle = mine !== null;
    // People I vouched for who also vouched for this seller.
    const mutual = await db.prepare(
      'SELECT COUNT(*) AS n FROM trust_vouches a JOIN trust_vouches b ' +
      'ON b.voucher_id = a.vouched_id AND b.country_code = a.country_code ' +
      'WHERE a.country_code = ? AND a.voucher_id = ? AND b.vouched_id = ?',
    ).bind(country, actor.user.id, listing.seller_id).first<{ n: number }>();
    mutualVouches = mutual?.n ?? 0;
  }
  const trust = await sellerTrustPayload(db, country, listing.seller_id);
  return jsonNoStore({
    listing_id: listingId,
    seller_id: listing.seller_id,
    country_code: country,
    in_your_circle: inYourCircle,
    vouched_by_me: inYourCircle,
    mutual_vouches: mutualVouches,
    vouches_received: vouches?.n ?? 0,
    seller_seriousness: trust === null ? null
      : { score: trust.score, tier: trust.tier },
    seller_trust: trust,
  });
}

async function handleVouch(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/trust-circle/vouch');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const rawTarget = body.vouched_id ?? body.user_id ?? body.target_id;
  const targetId = typeof rawTarget === 'string' ? validId(rawTarget) : null;
  if (!targetId) return invalid('vouched_id');
  if (targetId === actor.user.id) {
    return errorJson(400, 'cannot_vouch_self', 'cannot_vouch_self');
  }
  const country = actor.user.country_code;
  const target = await actor.db.prepare(
    "SELECT id FROM users WHERE id = ? AND country_code = ? AND status = 'active' AND deleted_at IS NULL",
  ).bind(targetId, country).first<{ id: string }>();
  if (!target) return notFound('user');
  const blocked = await actor.db.prepare(
    'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
    '((blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)) LIMIT 1',
  ).bind(country, actor.user.id, targetId, targetId, actor.user.id)
    .first<{ x: number }>();
  if (blocked) return errorJson(403, 'vouch_not_allowed', 'vouch_not_allowed');
  const given = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM trust_vouches WHERE country_code = ? AND voucher_id = ?',
  ).bind(country, actor.user.id).first<{ n: number }>();
  const existing = await actor.db.prepare(
    'SELECT 1 AS x FROM trust_vouches WHERE voucher_id = ? AND vouched_id = ?',
  ).bind(actor.user.id, targetId).first<{ x: number }>();
  if (!existing && (given?.n ?? 0) >= 200) {
    return errorJson(429, 'vouch_limit_reached', 'vouch_limit_reached');
  }
  const inserted = await actor.db.prepare(
    'INSERT OR IGNORE INTO trust_vouches (voucher_id, vouched_id, country_code, created_at) VALUES (?, ?, ?, ?)',
  ).bind(actor.user.id, targetId, country, Date.now()).run();
  return jsonNoStore({
    success: true, vouched: true, user_id: targetId, vouched_id: targetId,
    country_code: country, deduplicated: (inserted.meta.changes ?? 0) === 0,
  });
}

async function handleUnvouch(
  request: Request, env: Env, vouchedId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/trust-circle/vouch/${vouchedId}`);
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  const target = await actor.db.prepare(
    'SELECT id FROM users WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(vouchedId, country).first<{ id: string }>();
  if (!target) return notFound('user');
  const deleted = await actor.db.prepare(
    'DELETE FROM trust_vouches WHERE voucher_id = ? AND vouched_id = ? AND country_code = ?',
  ).bind(actor.user.id, vouchedId, country).run();
  return jsonNoStore({
    success: true, vouched: false, user_id: vouchedId, vouched_id: vouchedId,
    country_code: country, removed: (deleted.meta.changes ?? 0) > 0,
  });
}

// --- Transparency (aggregate only, no PII) --------------------------------------

async function handleTransparency(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await loadActor(request, env, 'personal', '/api/trust/transparency');
  if (actor !== null && !isActor(actor)) return actor.error;
  const resolved = publicCountry(request, url, env, actor);
  if ('error' in resolved) return resolved.error;
  const country = resolved.country;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const count = async (sql: string): Promise<number> => {
    const row = await db.prepare(sql).bind(country).first<{ n: number }>();
    return row?.n ?? 0;
  };
  const [reportsTotal, reportsOpen, reportsActioned, reportsDismissed,
    appealsPending, appealsDecided, alertsOpen, vouches] = await Promise.all([
    count('SELECT COUNT(*) AS n FROM reports WHERE country_code = ?'),
    count("SELECT COUNT(*) AS n FROM reports WHERE country_code = ? AND status IN ('open','reviewing')"),
    count("SELECT COUNT(*) AS n FROM reports WHERE country_code = ? AND status = 'actioned'"),
    count("SELECT COUNT(*) AS n FROM reports WHERE country_code = ? AND status = 'dismissed'"),
    count("SELECT COUNT(*) AS n FROM listing_appeals WHERE country_code = ? AND status = 'pending'"),
    count("SELECT COUNT(*) AS n FROM listing_appeals WHERE country_code = ? AND status <> 'pending'"),
    count("SELECT COUNT(*) AS n FROM fraud_alerts WHERE country_code = ? AND status IN ('open','reviewing')"),
    count('SELECT COUNT(*) AS n FROM trust_vouches WHERE country_code = ?'),
  ]);
  const decided = reportsActioned + reportsDismissed;
  return json({
    country_code: country,
    generated_at: iso(Date.now()),
    reports: {
      total: reportsTotal, open: reportsOpen,
      action_taken: reportsActioned, no_violation: reportsDismissed,
      action_rate: decided === 0 ? null
        : Math.round((reportsActioned / decided) * 1000) / 1000,
    },
    appeals: { pending: appealsPending, decided: appealsDecided },
    fraud_alerts_open: alertsOpen,
    trust_vouches: vouches,
    methodology: {
      fraud_threshold: FRAUD_ALERT_THRESHOLD,
      fraud_signals: [
        'account_age', 'open_reports', 'actioned_reports', 'distinct_reporters',
        'guard_blocks', 'listing_velocity', 'duplicate_listings', 'blocks_received',
      ],
      auto_ban: false,
      human_decides: true,
      kyc_activation: 'off',
      note: 'Scores queue human review only; no account or listing is ' +
        'actioned automatically. Aggregates are country-scoped counts.',
    },
  }, 200, { 'cache-control': 'private, no-store' });
}

// --- Contact (guest ok, rate-bounded) -------------------------------------------

const CONTACT_CATEGORIES = new Set(['general', 'support', 'report', 'business', 'other']);

async function handleContact(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await loadActor(request, env, 'personal', '/api/contact');
  if (actor !== null && !isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  let country: string;
  let db: D1Database | undefined;
  if (actor !== null) {
    const guard = countrySwitchError(actor, body.country_code);
    if (guard) return guard;
    country = actor.user.country_code;
    db = actor.db;
  } else {
    const rawCountry = body.country_code ?? url.searchParams.get('country_code') ?? undefined;
    if (rawCountry !== undefined && rawCountry !== null && String(rawCountry).trim() !== '' &&
        !isSupportedCountry(String(rawCountry).trim().toUpperCase())) {
      return errorJson(400, 'country_unsupported', 'country_unsupported');
    }
    const resolved = resolveRequestCountry(request,
      rawCountry ? new URL(`${url.origin}${url.pathname}?country_code=${encodeURIComponent(String(rawCountry))}`) : url, env);
    if ('error' in resolved) return resolved.error;
    country = resolved.country;
    db = dbForCountry(env, country);
  }
  if (!db) return dbNotConfigured();
  const name = strField(body, 'name', 100, 1);
  if (name === null) return invalid('name');
  const emailRaw = strField(body, 'email', 254, 3);
  if (emailRaw === null || !validEmail(emailRaw)) return invalid('email');
  const email = emailRaw.toLowerCase();
  const message = strField(body, 'message', 4000, 1);
  if (message === null) return invalid('message');
  const subject = body.subject === undefined || body.subject === null
    ? '' : strField(body, 'subject', 200);
  if (subject === null) return invalid('subject');
  const category = body.category === undefined || body.category === null
    ? 'general' : body.category;
  if (typeof category !== 'string' || !CONTACT_CATEGORIES.has(category)) {
    return invalid('category');
  }
  const now = Date.now();
  const ip = await ipHash(request, country);
  const emailHash = await sha256Hex(email);
  const [byIp, byEmail] = await Promise.all([
    db.prepare('SELECT COUNT(*) AS n FROM contact_messages WHERE ip_hash = ? AND created_at >= ?')
      .bind(ip, now - 3600_000).first<{ n: number }>(),
    db.prepare('SELECT COUNT(*) AS n FROM contact_messages WHERE email_hash = ? AND created_at >= ?')
      .bind(emailHash, now - 3600_000).first<{ n: number }>(),
  ]);
  if ((byIp?.n ?? 0) >= 5 || (byEmail?.n ?? 0) >= 5) {
    return errorJson(429, 'contact_rate_limited', 'contact_rate_limited');
  }
  const id = crypto.randomUUID();
  await db.prepare(
    'INSERT INTO contact_messages (id, country_code, user_id, name, email, ' +
    'email_hash, subject, category, message, status, ip_hash, created_at, updated_at) ' +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)",
  ).bind(id, country, actor?.user.id ?? null, name, email, emailHash, subject,
    category, message, ip, now, now).run();
  return jsonNoStore({ success: true, id, country_code: country, status: 'open' });
}

// --- Support tickets (auth, owner-scoped) ----------------------------------------

const TICKET_CATEGORIES = new Set([
  'general', 'account', 'listing', 'chat', 'safety', 'technical', 'other',
]);
const TICKET_PRIORITIES = new Set(['low', 'normal', 'high']);

interface TicketRow {
  id: string; country_code: string; user_id: string; listing_id: string | null;
  subject: string; category: string; priority: string; status: string;
  created_at: number; updated_at: number;
}
interface TicketMessageRow {
  id: string; author_id: string; author_role: string; message: string;
  created_at: number;
}

async function ticketView(
  db: D1Database, ticket: TicketRow,
): Promise<Record<string, unknown>> {
  const { results } = await db.prepare(
    'SELECT id, author_id, author_role, message, created_at ' +
    'FROM support_ticket_messages WHERE ticket_id = ? AND country_code = ? ' +
    'ORDER BY created_at ASC, id ASC LIMIT 200',
  ).bind(ticket.id, ticket.country_code).all<TicketMessageRow>();
  const messages = results.map((m) => ({
    id: m.id, author_id: m.author_id, author_role: m.author_role,
    message: m.message, created_at: iso(m.created_at),
  }));
  return {
    id: ticket.id, country_code: ticket.country_code, user_id: ticket.user_id,
    listing_id: ticket.listing_id, subject: ticket.subject,
    category: ticket.category, priority: ticket.priority, status: ticket.status,
    message: messages[0]?.message ?? '', messages,
    created_at: iso(ticket.created_at), updated_at: iso(ticket.updated_at),
  };
}

const TICKET_COLUMNS =
  'id, country_code, user_id, listing_id, subject, category, priority, status, ' +
  'created_at, updated_at';

async function handleCreateTicket(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/support/tickets');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const subject = strField(body, 'subject', 200, 1);
  if (subject === null) return invalid('subject');
  const message = strField(body, 'message', 4000, 1);
  if (message === null) return invalid('message');
  const category = body.category === undefined || body.category === null
    ? 'general' : body.category;
  if (typeof category !== 'string' || !TICKET_CATEGORIES.has(category)) {
    return invalid('category');
  }
  const priority = body.priority === undefined || body.priority === null
    ? 'normal' : body.priority;
  if (typeof priority !== 'string' || !TICKET_PRIORITIES.has(priority)) {
    return invalid('priority');
  }
  const clientId = body.client_id === undefined || body.client_id === null
    ? null : strField(body, 'client_id', 128, 1);
  if (body.client_id !== undefined && body.client_id !== null && clientId === null) {
    return invalid('client_id');
  }
  const country = actor.user.country_code;
  let listingId: string | null = null;
  if (body.listing_id !== undefined && body.listing_id !== null) {
    listingId = typeof body.listing_id === 'string' ? validId(body.listing_id) : null;
    if (!listingId) return invalid('listing_id');
    const listing = await actor.db.prepare(
      'SELECT id FROM listings WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
    ).bind(listingId, country).first<{ id: string }>();
    if (!listing) return notFound('listing');
  }
  if (clientId !== null) {
    const existing = await actor.db.prepare(
      `SELECT ${TICKET_COLUMNS} FROM support_tickets WHERE user_id = ? AND country_code = ? AND client_id = ?`,
    ).bind(actor.user.id, country, clientId).first<TicketRow>();
    if (existing) {
      return jsonNoStore({ ...(await ticketView(actor.db, existing)), deduplicated: true });
    }
  }
  const now = Date.now();
  const recent = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM support_tickets WHERE user_id = ? AND country_code = ? AND created_at >= ?',
  ).bind(actor.user.id, country, now - 86400_000).first<{ n: number }>();
  if ((recent?.n ?? 0) >= 10) {
    return errorJson(429, 'support_rate_limited', 'support_rate_limited');
  }
  const id = crypto.randomUUID();
  const inserted = await actor.db.prepare(
    'INSERT OR IGNORE INTO support_tickets (id, country_code, user_id, listing_id, ' +
    'subject, category, priority, status, client_id, created_at, updated_at) ' +
    "VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)",
  ).bind(id, country, actor.user.id, listingId, subject, category, priority,
    clientId, now, now).run();
  const ticket = clientId !== null
    ? await actor.db.prepare(
      `SELECT ${TICKET_COLUMNS} FROM support_tickets WHERE user_id = ? AND country_code = ? AND client_id = ?`,
    ).bind(actor.user.id, country, clientId).first<TicketRow>()
    : await actor.db.prepare(
      `SELECT ${TICKET_COLUMNS} FROM support_tickets WHERE id = ?`,
    ).bind(id).first<TicketRow>();
  if (!ticket) return errorJson(500, 'internal_error', 'internal_error');
  if ((inserted.meta.changes ?? 0) > 0) {
    await actor.db.prepare(
      'INSERT INTO support_ticket_messages (id, country_code, ticket_id, author_id, ' +
      "author_role, message, created_at) VALUES (?, ?, ?, ?, 'user', ?, ?)",
    ).bind(crypto.randomUUID(), country, ticket.id, actor.user.id, message, now).run();
  }
  return jsonNoStore({
    ...(await ticketView(actor.db, ticket)),
    deduplicated: (inserted.meta.changes ?? 0) === 0,
  });
}

async function handleListTickets(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/support/tickets');
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, url.searchParams.get('country_code') ?? undefined);
  if (guard) return guard;
  const page = paging(url);
  if ('error' in page) return page.error;
  const country = actor.user.country_code;
  const { results } = await actor.db.prepare(
    `SELECT ${TICKET_COLUMNS} FROM support_tickets WHERE user_id = ? AND country_code = ? ` +
    'ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?',
  ).bind(actor.user.id, country, page.limit, page.offset).all<TicketRow>();
  const items = await Promise.all(results.map((t) => ticketView(actor.db, t)));
  return jsonNoStore({ country_code: country, items, limit: page.limit, offset: page.offset });
}

async function ownTicket(actor: Actor, ticketId: string): Promise<TicketRow | null> {
  return actor.db.prepare(
    `SELECT ${TICKET_COLUMNS} FROM support_tickets WHERE id = ? AND user_id = ? AND country_code = ?`,
  ).bind(ticketId, actor.user.id, actor.user.country_code).first<TicketRow>();
}

async function handleGetTicket(
  request: Request, env: Env, ticketId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/support/tickets/${ticketId}`);
  if (!isActor(actor)) return actor.error;
  const ticket = await ownTicket(actor, ticketId);
  if (!ticket) return notFound('ticket');
  return jsonNoStore(await ticketView(actor.db, ticket));
}

async function handleTicketReply(
  request: Request, env: Env, ticketId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/support/tickets/${ticketId}/replies`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const message = strField(body, 'message', 4000, 1);
  if (message === null) return invalid('message');
  const ticket = await ownTicket(actor, ticketId);
  if (!ticket) return notFound('ticket');
  if (ticket.status === 'closed') {
    return errorJson(409, 'ticket_closed', 'ticket_closed');
  }
  const now = Date.now();
  const recent = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM support_ticket_messages WHERE author_id = ? AND country_code = ? AND created_at >= ?',
  ).bind(actor.user.id, actor.user.country_code, now - 3600_000).first<{ n: number }>();
  if ((recent?.n ?? 0) >= 60) {
    return errorJson(429, 'support_rate_limited', 'support_rate_limited');
  }
  const id = crypto.randomUUID();
  await actor.db.prepare(
    'INSERT INTO support_ticket_messages (id, country_code, ticket_id, author_id, ' +
    "author_role, message, created_at) VALUES (?, ?, ?, ?, 'user', ?, ?)",
  ).bind(id, actor.user.country_code, ticketId, actor.user.id, message, now).run();
  await actor.db.prepare(
    "UPDATE support_tickets SET status = 'waiting_support', updated_at = ? WHERE id = ? AND country_code = ?",
  ).bind(now, ticketId, actor.user.country_code).run();
  return jsonNoStore({
    success: true, ticket_id: ticketId, status: 'waiting_support',
    message: {
      id, author_id: actor.user.id, author_role: 'user', message,
      created_at: iso(now),
    },
  });
}

// --- Waitlist (guest ok, banded demand) -------------------------------------------

interface WaitlistRow {
  id: string; country_code: string; user_id: string | null; category: string;
  city: string; keywords_json: string; max_price_minor: number | null;
  status: string; created_at: number;
}
const WAITLIST_COLUMNS =
  'id, country_code, user_id, category, city, keywords_json, max_price_minor, status, created_at';
const waitlistView = (r: WaitlistRow): Record<string, unknown> => {
  let keywords: unknown = [];
  try { keywords = JSON.parse(r.keywords_json); } catch { keywords = []; }
  return {
    id: r.id, country_code: r.country_code, user_id: r.user_id,
    category: r.category, city: r.city,
    keywords: Array.isArray(keywords) ? keywords : [],
    max_price: r.max_price_minor === null ? null : r.max_price_minor / 100,
    max_price_minor: r.max_price_minor,
    status: r.status, created_at: iso(r.created_at),
  };
};

function parseKeywords(raw: unknown): string[] | null {
  let list: unknown[];
  if (raw === undefined || raw === null) list = [];
  else if (typeof raw === 'string') list = raw.split(/[,،]/);
  else if (Array.isArray(raw)) list = raw;
  else return null;
  if (list.length > 10) return null;
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') return null;
    const t = item.trim();
    if (t === '') continue;
    if (t.length > 80) return null;
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

async function handleCreateWaitlist(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await loadActor(request, env, 'personal', '/api/waitlist');
  if (actor !== null && !isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  let country: string;
  let db: D1Database | undefined;
  if (actor !== null) {
    const guard = countrySwitchError(actor, body.country_code);
    if (guard) return guard;
    country = actor.user.country_code;
    db = actor.db;
  } else {
    const rawCountry = body.country_code ?? url.searchParams.get('country_code') ?? undefined;
    if (rawCountry !== undefined && rawCountry !== null && String(rawCountry).trim() !== '' &&
        !isSupportedCountry(String(rawCountry).trim().toUpperCase())) {
      return errorJson(400, 'country_unsupported', 'country_unsupported');
    }
    const resolved = resolveRequestCountry(request,
      rawCountry ? new URL(`${url.origin}${url.pathname}?country_code=${encodeURIComponent(String(rawCountry))}`) : url, env);
    if ('error' in resolved) return resolved.error;
    country = resolved.country;
    db = dbForCountry(env, country);
  }
  if (!db) return dbNotConfigured();
  const categoryRaw = strField(body, 'category', 80, 1);
  if (categoryRaw === null) return invalid('category');
  const category = categoryRaw.toLowerCase();
  const city = body.city === undefined || body.city === null
    ? '' : strField(body, 'city', 120);
  if (city === null) return invalid('city');
  const keywords = parseKeywords(body.keywords);
  if (keywords === null) return invalid('keywords');
  let maxPriceMinor: number | null = null;
  if (body.max_price_minor !== undefined && body.max_price_minor !== null) {
    if (typeof body.max_price_minor !== 'number' ||
        !Number.isInteger(body.max_price_minor) || body.max_price_minor < 0 ||
        body.max_price_minor > 1_000_000_000_00) return invalid('max_price');
    maxPriceMinor = body.max_price_minor;
  } else if (body.max_price !== undefined && body.max_price !== null) {
    if (typeof body.max_price !== 'number' || !Number.isFinite(body.max_price) ||
        body.max_price < 0 || body.max_price > 1_000_000_000) return invalid('max_price');
    maxPriceMinor = Math.round(body.max_price * 100);
  }
  let emailHash: string | null = null;
  if (body.email !== undefined && body.email !== null) {
    const email = strField(body, 'email', 254, 3);
    if (email === null || !validEmail(email)) return invalid('email');
    emailHash = await sha256Hex(email.toLowerCase());
  }
  const keywordsKey = keywords.map((k) => normalizeArabic(k).toLowerCase()).sort().join('|');
  // Dedupe an identical open entry for the same account / guest email.
  const existing = actor !== null
    ? await db.prepare(
      `SELECT ${WAITLIST_COLUMNS} FROM waitlist_entries WHERE country_code = ? AND user_id = ? ` +
      "AND category = ? AND city = ? AND keywords_key = ? AND status = 'open' LIMIT 1",
    ).bind(country, actor.user.id, category, city, keywordsKey).first<WaitlistRow>()
    : emailHash !== null
      ? await db.prepare(
        `SELECT ${WAITLIST_COLUMNS} FROM waitlist_entries WHERE country_code = ? AND user_id IS NULL ` +
        "AND email_hash = ? AND category = ? AND city = ? AND keywords_key = ? AND status = 'open' LIMIT 1",
      ).bind(country, emailHash, category, city, keywordsKey).first<WaitlistRow>()
      : null;
  if (existing) return jsonNoStore({ ...waitlistView(existing), deduplicated: true });
  const now = Date.now();
  const ip = await ipHash(request, country);
  const byIp = await db.prepare(
    'SELECT COUNT(*) AS n FROM waitlist_entries WHERE ip_hash = ? AND created_at >= ?',
  ).bind(ip, now - 3600_000).first<{ n: number }>();
  if ((byIp?.n ?? 0) >= 10) {
    return errorJson(429, 'waitlist_rate_limited', 'waitlist_rate_limited');
  }
  if (actor !== null) {
    const mine = await db.prepare(
      "SELECT COUNT(*) AS n FROM waitlist_entries WHERE country_code = ? AND user_id = ? AND status = 'open'",
    ).bind(country, actor.user.id).first<{ n: number }>();
    if ((mine?.n ?? 0) >= 50) {
      return errorJson(429, 'waitlist_limit_reached', 'waitlist_limit_reached');
    }
  }
  const id = crypto.randomUUID();
  // Guest capability: raw delete token shown once, only its hash stored.
  const deleteToken = actor === null ? crypto.randomUUID() + crypto.randomUUID() : null;
  await db.prepare(
    'INSERT INTO waitlist_entries (id, country_code, user_id, email_hash, ' +
    'delete_token_hash, category, city, keywords_json, keywords_key, ' +
    "max_price_minor, status, ip_hash, created_at, updated_at) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)",
  ).bind(id, country, actor?.user.id ?? null, emailHash,
    deleteToken === null ? null : await sha256Hex(deleteToken),
    category, city, JSON.stringify(keywords), keywordsKey, maxPriceMinor,
    ip, now, now).run();
  const row = await db.prepare(
    `SELECT ${WAITLIST_COLUMNS} FROM waitlist_entries WHERE id = ?`,
  ).bind(id).first<WaitlistRow>();
  if (!row) return errorJson(500, 'internal_error', 'internal_error');
  return jsonNoStore({
    ...waitlistView(row), deduplicated: false,
    ...(deleteToken !== null ? { delete_token: deleteToken } : {}),
  });
}

async function handleListWaitlist(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await loadActor(request, env, 'personal', '/api/waitlist');
  if (actor !== null && !isActor(actor)) return actor.error;
  if (actor !== null) {
    const guard = countrySwitchError(actor, url.searchParams.get('country_code') ?? undefined);
    if (guard) return guard;
    const { results } = await actor.db.prepare(
      `SELECT ${WAITLIST_COLUMNS} FROM waitlist_entries WHERE country_code = ? AND user_id = ? ` +
      'ORDER BY created_at DESC, id DESC LIMIT 100',
    ).bind(actor.user.country_code, actor.user.id).all<WaitlistRow>();
    return jsonNoStore({
      country_code: actor.user.country_code, items: results.map(waitlistView),
    });
  }
  const token = request.headers.get('x-waitlist-token') ?? '';
  if (!token || token.length > 256) {
    return jsonNoStore(authRequiredBody('personal', '/api/waitlist'), 401);
  }
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const db = dbForCountry(env, resolved.country);
  if (!db) return dbNotConfigured();
  const { results } = await db.prepare(
    `SELECT ${WAITLIST_COLUMNS} FROM waitlist_entries WHERE country_code = ? AND delete_token_hash = ? ` +
    'ORDER BY created_at DESC LIMIT 100',
  ).bind(resolved.country, await sha256Hex(token)).all<WaitlistRow>();
  return jsonNoStore({ country_code: resolved.country, items: results.map(waitlistView) });
}

async function handleWaitlistDemand(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await loadActor(request, env, 'personal', '/api/waitlist/demand');
  if (actor !== null && !isActor(actor)) return actor.error;
  const resolved = publicCountry(request, url, env, actor);
  if ('error' in resolved) return resolved.error;
  const categoryRaw = url.searchParams.get('category') ?? '';
  if (categoryRaw.trim() === '' || categoryRaw.length > 80) return invalid('category');
  const category = categoryRaw.trim().toLowerCase();
  const city = (url.searchParams.get('city') ?? '').trim();
  if (city.length > 120) return invalid('city');
  const db = dbForCountry(env, resolved.country);
  if (!db) return dbNotConfigured();
  const binds: unknown[] = [resolved.country, category];
  let where = "country_code = ? AND category = ? AND status = 'open'";
  if (city !== '') { where += ' AND city = ?'; binds.push(city); }
  const agg = await db.prepare(
    `SELECT COUNT(*) AS n FROM waitlist_entries WHERE ${where}`,
  ).bind(...binds).first<{ n: number }>();
  const n = agg?.n ?? 0;
  // Banded: exact counts only at >=10, median only at >=5 priced rows,
  // so a thin market never exposes an individual's demand.
  let median: number | null = null;
  if (n >= 5) {
    const { results } = await db.prepare(
      `SELECT max_price_minor FROM waitlist_entries WHERE ${where} ` +
      'AND max_price_minor IS NOT NULL ORDER BY max_price_minor ASC LIMIT 1000',
    ).bind(...binds).all<{ max_price_minor: number }>();
    if (results.length >= 5) {
      const mid = results[Math.floor(results.length / 2)] as { max_price_minor: number };
      median = mid.max_price_minor / 100;
    }
  }
  const band = n < 5 ? '0-4' : n < 10 ? '5-9' : n < 25 ? '10-24'
    : n < 50 ? '25-49' : n < 100 ? '50-99' : '100+';
  return jsonNoStore({
    country_code: resolved.country, category, city: city === '' ? null : city,
    band, exact: n >= 10 ? n : null, median_max_price: median,
  });
}

async function handleDeleteWaitlist(
  request: Request, env: Env, url: URL, entryId: string,
): Promise<Response> {
  const actor = await loadActor(request, env, 'personal', `/api/waitlist/${entryId}`);
  if (actor !== null && !isActor(actor)) return actor.error;
  if (actor !== null) {
    const deleted = await actor.db.prepare(
      'DELETE FROM waitlist_entries WHERE id = ? AND user_id = ? AND country_code = ?',
    ).bind(entryId, actor.user.id, actor.user.country_code).run();
    if ((deleted.meta.changes ?? 0) === 0) return notFound('waitlist_entry');
    return jsonNoStore({ success: true, deleted: true, id: entryId });
  }
  const token = request.headers.get('x-waitlist-token') ?? '';
  if (!token || token.length > 256) {
    return jsonNoStore(authRequiredBody('personal', `/api/waitlist/${entryId}`), 401);
  }
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const db = dbForCountry(env, resolved.country);
  if (!db) return dbNotConfigured();
  const deleted = await db.prepare(
    'DELETE FROM waitlist_entries WHERE id = ? AND country_code = ? AND delete_token_hash = ?',
  ).bind(entryId, resolved.country, await sha256Hex(token)).run();
  if ((deleted.meta.changes ?? 0) === 0) return notFound('waitlist_entry');
  return jsonNoStore({ success: true, deleted: true, id: entryId });
}

// --- Dispatcher ---------------------------------------------------------------------
// Null for everything not owned here, including blocks (chat-routes),
// /api/cars/{id}/report and /api/seller/analytics (groupc-routes).


async function handleAdminKyc(request: Request, env: Env, url: URL): Promise<Response | null> {
  const { pathname } = url;
  if (!pathname.startsWith('/api/admin/kyc')) return null;
  const method = request.method.toUpperCase();
  const actor = await requireActor(request, env, 'admin', pathname);
  if ('error' in actor) return actor.error;
  if (actor.user.role !== 'admin') return errorJson(403, 'admin_required', 'admin_required');
  const country = actor.user.country_code;
  const explicit = url.searchParams.get('country');
  if (explicit && explicit.toUpperCase() !== country) {
    return errorJson(404, 'not_found', 'not_found');
  }
  const db = actor.db; const now = Date.now(); const DAY = 86400000;
  const enabled = env.KYC_ENABLED === 'true';
  if (pathname === '/api/admin/kyc/queue' && method === 'GET') {
    const { results } = await db.prepare(
      "SELECT id,user_id,country_code,document_type,status,created_at FROM kyc_submissions WHERE country_code = ? AND status = 'pending' ORDER BY created_at LIMIT 100",
    ).bind(country).all().catch(() => ({ results: [] }));
    return jsonNoStore({ enabled, items: results });
  }
  if (pathname === '/api/admin/kyc/purge-expired' && method === 'POST') {
    const res = await db.prepare(
      "UPDATE kyc_submissions SET status = 'purged', front_key = NULL, back_key = NULL, selfie_key = NULL, purged_at = ?, updated_at = ? WHERE country_code = ? AND decided_at IS NOT NULL AND decided_at < ? AND status IN ('approved','rejected')",
    ).bind(now, now, country, now - 30 * DAY).run().catch(() => null);
    return jsonNoStore({ purged: res?.meta?.changes ?? 0 });
  }
  const doc = pathname.match(/^\/api\/admin\/kyc\/([^/]+)\/document\/(front|back|selfie)$/);
  if (doc && method === 'GET') {
    const row = await db.prepare(
      'SELECT front_key,back_key,selfie_key FROM kyc_submissions WHERE id = ? AND country_code = ?',
    ).bind(safeDecode(doc[1]!) ?? '', country).first<Record<string, unknown>>().catch(() => null);
    const key = row?.[`${doc[2]}_key`];
    if (!row || typeof key !== 'string') return errorJson(404, 'document_not_found', 'document_not_found');
    return jsonNoStore({ key, country_code: country, note: 'fetch via signed R2 URL route' });
  }
  const decision = pathname.match(/^\/api\/admin\/kyc\/([^/]+)\/decision$/);
  if (decision && method === 'POST') {
    if (!enabled) return errorJson(403, 'kyc_disabled', 'kyc_disabled');
    let body: Record<string, unknown> | null = null;
    try { body = await request.json(); } catch { body = null; }
    if (body?.decision !== 'approved' && body?.decision !== 'rejected') {
      return errorJson(400, 'decision_invalid', 'decision_invalid');
    }
    const res = await db.prepare(
      "UPDATE kyc_submissions SET status = ?, reviewer_id = ?, decision_reason = ?, decided_at = ?, badge_expires_at = ?, updated_at = ? WHERE id = ? AND country_code = ? AND status = 'pending'",
    ).bind(body.decision, actor.user.id,
      typeof body.reason === 'string' ? body.reason.slice(0, 500) : null, now,
      body.decision === 'approved' ? now + 365 * DAY : null, now,
      safeDecode(decision[1]!) ?? '', country).run().catch(() => null);
    if (!res || (res.meta?.changes ?? 0) !== 1) return errorJson(404, 'submission_not_found', 'submission_not_found');
    return jsonNoStore({ success: true, status: body.decision });
  }
  const revoke = pathname.match(/^\/api\/admin\/kyc\/users\/([^/]+)\/revoke$/);
  if (revoke && method === 'POST') {
    const res = await db.prepare(
      "UPDATE kyc_submissions SET status = 'withdrawn', badge_expires_at = NULL, updated_at = ? WHERE user_id = ? AND country_code = ? AND status = 'approved'",
    ).bind(now, safeDecode(revoke[1]!) ?? '', country).run().catch(() => null);
    return jsonNoStore({ user_id: safeDecode(revoke[1]!), badge_active: false, revoked: res?.meta?.changes ?? 0 });
  }
  const get = pathname.match(/^\/api\/admin\/kyc\/([^/]+)$/);
  if (get && method === 'GET') {
    const row = await db.prepare(
      'SELECT id,user_id,country_code,document_type,status,consent_version,created_at,decided_at,badge_expires_at FROM kyc_submissions WHERE id = ? AND country_code = ?',
    ).bind(safeDecode(get[1]!) ?? '', country).first().catch(() => null);
    return row ? jsonNoStore(row) : errorJson(404, 'submission_not_found', 'submission_not_found');
  }
  return errorJson(404, 'not_found', 'not_found');
}

export async function handlePhase5TrustRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const method = request.method.toUpperCase();
  const seg = (re: RegExp): string | null => {
    const m = pathname.match(re);
    if (!m) return null;
    const decoded = safeDecode(m[1] as string);
    return decoded === null ? '' : validId(decoded) ?? '';
  };

  const kycAdmin = await handleAdminKyc(request, env, url);
  if (kycAdmin) return kycAdmin;
  if (pathname === '/api/reports') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return handleCreateReport(request, env);
  }
  if (pathname === '/api/reports/mine') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return handleMyReports(request, env, url);
  }
  let id = seg(/^\/api\/listing-comments\/([^/]+)\/report$/);
  if (id !== null) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (id === '') return notFound('comment');
    return handleTargetReport(request, env, 'comment', id);
  }
  id = seg(/^\/api\/listing-questions\/([^/]+)\/report$/);
  if (id !== null) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (id === '') return notFound('question');
    return handleTargetReport(request, env, 'question', id);
  }
  id = seg(/^\/api\/listings\/([^/]+)\/appeal$/);
  if (id !== null) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (id === '') return notFound('listing');
    return handleAppeal(request, env, id);
  }
  id = seg(/^\/api\/listings\/([^/]+)\/trust-circle$/);
  if (id !== null) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    if (id === '') return notFound('listing');
    return handleListingTrustCircle(request, env, url, id);
  }
  if (pathname === '/api/trust-circle/vouch') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return handleVouch(request, env);
  }
  id = seg(/^\/api\/trust-circle\/vouch\/([^/]+)$/);
  if (id !== null) {
    if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
    if (id === '') return notFound('user');
    return handleUnvouch(request, env, id);
  }
  id = seg(/^\/api\/sellers\/([^/]+)\/trust$/);
  if (id !== null) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    if (id === '') return notFound('seller');
    return handleSellerTrust(request, env, url, id);
  }
  if (pathname === '/api/trust/transparency') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return handleTransparency(request, env, url);
  }
  if (pathname === '/api/contact') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return handleContact(request, env, url);
  }
  if (pathname === '/api/support/tickets') {
    if (method === 'POST') return handleCreateTicket(request, env);
    if (method === 'GET') return handleListTickets(request, env, url);
    return methodNotAllowed(['GET', 'POST']);
  }
  id = seg(/^\/api\/support\/tickets\/([^/]+)\/replies$/);
  if (id !== null) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (id === '') return notFound('ticket');
    return handleTicketReply(request, env, id);
  }
  id = seg(/^\/api\/support\/tickets\/([^/]+)$/);
  if (id !== null) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    if (id === '') return notFound('ticket');
    return handleGetTicket(request, env, id);
  }
  if (pathname === '/api/waitlist') {
    if (method === 'POST') return handleCreateWaitlist(request, env, url);
    if (method === 'GET') return handleListWaitlist(request, env, url);
    return methodNotAllowed(['GET', 'POST']);
  }
  if (pathname === '/api/waitlist/demand') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return handleWaitlistDemand(request, env, url);
  }
  id = seg(/^\/api\/waitlist\/([^/]+)$/);
  if (id !== null) {
    if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
    if (id === '') return notFound('waitlist_entry');
    return handleDeleteWaitlist(request, env, url, id);
  }
  return null;
}
