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
import { applyAdminMfaDowngrade } from './admin-gate.ts';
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
import {
  computeTrust, grantIsValid, SAFE_MEETING_ITEMS,
  SAFE_MEETING_MEANINGS_AR,
} from './trust-truth.ts';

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
  'GET /api/trust/safe-meeting-checklist',
  'PUT /api/trust/safe-meeting-checklist',
  'GET /api/trust/badges/me',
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
  return Math.min(1_000_000, Math.max(0, n));
};
const ageDays = (v: unknown): number => Math.min(36500, nonNeg(v));
const plainInput = <T,>(v: unknown): Partial<T> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Partial<T>) : {};

/** Explained fraud score 0..100. Pure: same signals, same score.
 *  `alert` only means "queue for a human" -- auto_action is always
 *  'none'; this function cannot ban anyone. */
export function fraudScore(rawInput: Partial<FraudSignals>): FraudScore {
  const input = plainInput<FraudSignals>(rawInput);
  const s: FraudSignals = {
    accountAgeDays: ageDays(input.accountAgeDays),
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

/** Explained trust score 0..100. S09: delegates to the single
 *  truth in trust-truth.ts. soldCount is interpreted as CONFIRMED
 *  deals only (callers must pass deal_confirmations, never
 *  self-marked sold) and kycVerified contributes nothing: official
 *  identity is legally blocked. */
export function trustScore(rawInput: Partial<TrustSignals>): TrustScore {
  const input = plainInput<TrustSignals>(rawInput);
  const result = computeTrust({
    accountAgeDays: ageDays(input.accountAgeDays),
    emailVerified: input.emailVerified === true,
    phoneProven: input.phoneVerified === true,
    phoneVerifiedAt: null,
    identityVerified: false,
    identityExpiresAt: null,
    licenceVerified: false,
    licenceExpiresAt: null,
    confirmedDeals: Math.trunc(nonNeg(input.soldCount)),
    dealRatingAvg: typeof input.ratingAvg === 'number' ? input.ratingAvg : null,
    dealRatingCount: Math.trunc(nonNeg(input.ratingCount)),
    activeListings: Math.trunc(nonNeg(input.activeCount)),
    vouchesReceived: Math.trunc(nonNeg(input.vouchesReceived)),
    openReports: Math.trunc(nonNeg(input.openReports)),
  });
  const tier = result.tier === 'trusted' ? 'highly_trusted'
    : result.tier === 'established' ? 'trusted'
    : result.tier === 'contact_verified' ? 'building' : 'new';
  return {
    score: result.score,
    tier,
    factors: result.criteria
      .filter((c) => c.points !== 0)
      .map((c) => ({ key: c.key, impact: c.points, detail: c.key })),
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
const iso = (ms: number): string =>
  new Date(Math.min(4102444800000, Math.max(0, ms))).toISOString();
const isActor = (v: Actor | { error: Response } | null): v is Actor =>
  v !== null && typeof v === 'object' && !('error' in v);
const internalError = (): Response =>
  errorJson(500, 'internal_error', 'internal_error');
const isPlainObj = (raw: unknown): raw is Record<string, unknown> =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw);
const INVISIBLE_RE =
  /[\u0000-\u0020\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const CTRL_RE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const CTRL_RE_G =
  /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;
const stripInvisible = (text: string): string => text.replace(CTRL_RE_G, '');
const cleanId = (raw: unknown, max = 128): string | null =>
  typeof raw === 'string' && raw.length >= 1 && raw.length <= max &&
  !INVISIBLE_RE.test(raw) && !raw.includes('/') && !raw.includes('\\')
    ? raw : null;
const COUNTRY_RE = /^[A-Z]{2}$/;
const STATUS_RE = /^[a-z_]{1,32}$/;
const boundedStr = (raw: unknown, max: number): raw is string =>
  typeof raw === 'string' && raw.length <= max;
const tsOk = (raw: unknown): raw is number =>
  typeof raw === 'number' && Number.isFinite(raw) &&
  raw >= 0 && raw <= 4102444800000;
const optTsOk = (raw: unknown): boolean => raw === null || tsOk(raw);
const numOf = (raw: unknown): number | null => {
  const n = typeof raw === 'bigint' ? Number(raw)
    : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
/** COUNT(*) for limit checks: malformed counts fail closed. */
function countLimit(row: unknown): number {
  const n = isPlainObj(row) ? numOf(row.n) : null;
  return n !== null && n >= 0 ? Math.trunc(n) : Number.POSITIVE_INFINITY;
}
/** COUNT(*) for display: malformed counts show as 0, never echo raw. */
function countDisplay(row: unknown): number {
  const n = isPlainObj(row) ? numOf(row.n) : null;
  return n !== null && n >= 0 ? Math.min(1_000_000_000, Math.trunc(n)) : 0;
}
const countField = (raw: unknown): number => {
  const n = typeof raw === 'string' ? null : numOf(raw);
  return n !== null && n >= 0 ? Math.min(1_000_000_000, Math.trunc(n)) : 0;
};
/** D1 run() changes: BigInt/string/garbage zero is still zero. */
function changesOf(run: unknown): number {
  const raw = isPlainObj(run) && isPlainObj(run.meta)
    ? run.meta.changes : undefined;
  const n = numOf(raw);
  return n !== null && n > 0 ? Math.trunc(n) : 0;
}
const safeRows = <T,>(raw: unknown, max: number): T[] =>
  Array.isArray(raw) ? (raw as T[]).slice(0, max) : [];
const countryEcho = (cc: string): string | null =>
  /^[A-Z0-9_-]{1,16}$/.test(cc) ? cc : null;
function safeSupported(cc: string): boolean {
  return COUNTRY_RE.test(cc) && isSupportedCountry(cc) === true;
}
function safeDb(env: Env, country: string): D1Database | undefined {
  const db: unknown = dbForCountry(env, country);
  return isPlainObj(db) &&
    typeof (db as { prepare?: unknown }).prepare === 'function'
    ? (db as unknown as D1Database) : undefined;
}
function safeAuthBody(action: string, pathname: string): Record<string, unknown> {
  try {
    const body: unknown = authRequiredBody(action, pathname);
    if (isPlainObj(body)) return body;
  } catch { /* fall through to the local shape */ }
  return { detail: 'auth_required', code: 'auth_required',
    action, return_to: pathname };
}
function safeNormalize(text: string): string {
  try {
    const out: unknown = normalizeArabic(text);
    if (typeof out === 'string' && out.length <= text.length + 16) {
      return stripInvisible(out);
    }
  } catch { /* fall through */ }
  return stripInvisible(text).toLowerCase();
}
const countryRaws = (
  body: Record<string, unknown> | null, url: URL | null,
): unknown[] => [
  ...(body ? [body.country_code, body.country, body.cc] : []),
  ...(url ? ['country_code', 'country', 'cc']
    .flatMap((n) => url.searchParams.getAll(n)) : []),
];

function resolveRequestCountry(request: Request, url: URL, env: Env): CountryResult {
  const explicitValues: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    for (const value of url.searchParams.getAll(name)) {
      if (value.trim() !== '') explicitValues.push(value);
    }
  }
  const distinct = [...new Set(explicitValues.map((v) => v.trim().toUpperCase()))];
  if (distinct.length > 1) {
    return { error: errorJson(400, 'country_conflict', 'country_conflict',
      { countries: distinct.slice(0, 8).map(countryEcho) }) };
  }
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  const resolved = resolveCountry({
    explicit: distinct[0],
    detected: typeof cf?.country === 'string' ? cf.country : undefined,
    fallback: env.DEFAULT_COUNTRY ?? 'EG',
  });
  if (!isPlainObj(resolved) || typeof resolved.country !== 'string' ||
      !safeSupported(resolved.country)) {
    return { error: errorJson(400, 'country_unsupported', 'country_unsupported',
      { country: distinct[0] ? countryEcho(distinct[0]) : null }) };
  }
  return { country: resolved.country, explicit: resolved.source === 'explicit' };
}

/** Body reader distinguishing empty ({} when allowEmpty) from malformed. */
async function readBody(
  request: Request, allowEmpty = false,
): Promise<Record<string, unknown> | null> {
  const rawLength = request.headers.get('content-length');
  if (rawLength !== null && /^\d+$/.test(rawLength.trim()) &&
      Number(rawLength) > 131072) return null;
  try {
    let text: string;
    if (request.body) {
      const reader = request.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > 131072) { await reader.cancel(); return null; }
        chunks.push(value);
      }
      const buf = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
      text = new TextDecoder().decode(buf);
    } else {
      text = await request.text();
      if (new TextEncoder().encode(text).byteLength > 131072) return null;
    }
    if (text.trim() === '') return allowEmpty ? {} : null;
    const parsed: unknown = JSON.parse(text);
    return isPlainObj(parsed)
      ? Object.assign(Object.create(null) as Record<string, unknown>, parsed)
      : null;
  } catch { return null; }
}

async function loadActor(
  request: Request, env: Env, action: string, pathname: string,
): Promise<Actor | null | { error: Response }> {
  const auth: unknown = await authenticateRequest(request, env);
  if (!isPlainObj(auth)) return { error: internalError() };
  if (auth.state === 'none') return null;
  if (auth.state === 'invalid') {
    return { error: jsonNoStore(safeAuthBody(action, pathname), 401) };
  }
  if (auth.state === 'unverifiable') {
    return { error: errorJson(503, 'provider_not_configured', 'provider_not_configured') };
  }
  if (auth.state !== 'valid' || !isPlainObj(auth.claims)) {
    return { error: internalError() };
  }
  const sub = cleanId(auth.claims.sub);
  if (sub === null) {
    return { error: jsonNoStore(safeAuthBody(action, pathname), 401) };
  }
  const parsedCountry: unknown = parseCountryCode(
    typeof auth.claims.country === 'string' ? auth.claims.country : null);
  const claimsCountry = typeof parsedCountry === 'string' &&
    safeSupported(parsedCountry) ? parsedCountry : null;
  const envDb: unknown = env.DB;
  const db = claimsCountry !== null
    ? safeDb(env, claimsCountry)
    : isPlainObj(envDb) &&
        typeof (envDb as { prepare?: unknown }).prepare === 'function'
      ? (envDb as unknown as D1Database) : undefined;
  if (!db) return { error: dbNotConfigured() };
  const user = await db.prepare(
    'SELECT id, country_code, display_name, status, role, email_verified_at, ' +
    'phone_verified_at, created_at, deleted_at FROM users WHERE id = ?',
  ).bind(sub).first<UserRow>();
  if (!isPlainObj(user) || user.id !== sub || user.deleted_at !== null ||
      !boundedStr(user.display_name, 200) || !boundedStr(user.role, 32)) {
    return { error: jsonNoStore(safeAuthBody(action, pathname), 401) };
  }
  if (user.status !== 'active') {
    return { error: errorJson(403, 'account_not_active', 'account_not_active') };
  }
  if (typeof user.country_code !== 'string' ||
      !safeSupported(user.country_code)) {
    return { error: errorJson(403, 'account_country_unsupported', 'account_country_unsupported') };
  }
  applyAdminMfaDowngrade(env, auth, user);
  return { user, db: safeDb(env, user.country_code) ?? db };
}

async function requireActor(
  request: Request, env: Env, action: string, pathname: string,
): Promise<Actor | { error: Response }> {
  const actor = await loadActor(request, env, action, pathname);
  if (actor === null) {
    return { error: jsonNoStore(safeAuthBody(action, pathname), 401) };
  }
  return actor;
}

function countrySwitchError(actor: Actor, ...raws: unknown[]): Response | null {
  for (const raw of raws) {
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string') {
      return errorJson(400, 'country_unsupported', 'country_unsupported',
        { country: null });
    }
    if (raw.trim() === '') continue;
    const cc = raw.trim().toUpperCase();
    if (!safeSupported(cc)) {
      return errorJson(400, 'country_unsupported', 'country_unsupported',
        { country: countryEcho(cc) });
    }
    if (cc !== actor.user.country_code) {
      return errorJson(409, 'country_switch_required', 'country_switch_required', {
        country: cc, account_country: actor.user.country_code,
      });
    }
  }
  return null;
}

/** Guest country: body aliases + query must agree; no silent winner. */
function guestCountry(
  request: Request, url: URL, env: Env, body: Record<string, unknown>,
): CountryResult {
  const raws = countryRaws(body, url);
  const distinct: string[] = [];
  for (const raw of raws) {
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string') {
      return { error: errorJson(400, 'country_unsupported',
        'country_unsupported', { country: null }) };
    }
    if (raw.trim() === '') continue;
    const cc = raw.trim().toUpperCase();
    if (!distinct.includes(cc)) distinct.push(cc);
  }
  if (distinct.length > 1) {
    return { error: errorJson(400, 'country_conflict', 'country_conflict',
      { countries: distinct.slice(0, 8).map(countryEcho) }) };
  }
  if (distinct.length === 1 && !safeSupported(distinct[0] as string)) {
    return { error: errorJson(400, 'country_unsupported',
      'country_unsupported', { country: countryEcho(distinct[0] as string) }) };
  }
  const effective = distinct.length === 1
    ? new URL(`${url.origin}${url.pathname}?country_code=${distinct[0]}`)
    : url;
  return resolveRequestCountry(request, effective, env);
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
const validId = (raw: string | null): string | null => cleanId(raw);

function strField(
  body: Record<string, unknown>, field: string, max: number, min = 0,
): string | null {
  const v = body[field];
  if (typeof v !== 'string') return null;
  const t = stripInvisible(v).trim();
  return t.length >= min && t.length <= max ? t : null;
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const validEmail = (v: string): boolean =>
  v.length <= 254 && !CTRL_RE.test(v) && EMAIL_RE.test(v);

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
  for (const name of ['limit', 'offset']) {
    for (const v of url.searchParams.getAll(name)) {
      if (v.trim() !== '' && !/^\d+$/.test(v.trim())) {
        return { error: invalid(name) };
      }
    }
  }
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
  if (!isPlainObj(row) || !tsOk(row.created_at)) return null;
  return {
    accountAgeDays: Math.min(36500,
      Math.max(0, (now - row.created_at) / 86400_000)),
    openReports: countField(row.open_reports),
    actionedReports: countField(row.actioned_reports),
    distinctReporters: countField(row.distinct_reporters),
    guardBlocks30d: countField(row.guard_blocks),
    listingsLast24h: countField(row.listings_24h),
    listingsLastHour: countField(row.listings_1h),
    duplicateListings: countField(row.duplicate_listings),
    blocksReceived: countField(row.blocks_received),
  };
}

/** Evaluate one account; queue/update a human-review alert at/above
 *  threshold. NEVER touches users.status or listings.status. */
export async function evaluateFraud(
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
/** Client vocabulary -> canonical DB reason (S08-B unified contract).
 *  Every reason the web/mobile clients actually send is accepted and
 *  stored canonical; the original alias/codes ride in details. */
const REPORT_REASON_ALIASES: Record<string, string> = {
  fraud: 'scam',
  fraud_suspected: 'scam',
  prohibited: 'prohibited_item',
  prohibited_content: 'prohibited_item',
  inappropriate: 'offensive',
  inappropriate_content: 'offensive',
};
export function normalizeReportReason(
  raw: unknown, details: string, allowFreeText = false,
): { reason: string; details: string } | null {
  if (raw === undefined || raw === null) return { reason: 'other', details };
  if (typeof raw !== 'string') return null;
  const text = stripInvisible(raw).trim();
  if (text === '') return allowFreeText ? null : { reason: 'other', details };
  if (text.length > 1000) return null;
  const merge = (extra: string): string =>
    [extra, details].filter((x) => x !== '').join(' — ').slice(0, 2000);
  if (REPORT_REASONS.has(text)) return { reason: text, details };
  const alias = REPORT_REASON_ALIASES[text];
  if (alias) return { reason: alias, details: merge(`[${text}]`) };
  const safety = text.match(/^scam_safety_warning:([a-z0-9_,]{1,200})$/);
  if (safety) {
    return { reason: 'scam', details: merge(`[scam_safety_warning:${safety[1]}]`) };
  }
  if (text === 'scam_safety_warning') {
    return { reason: 'scam', details: merge('[scam_safety_warning]') };
  }
  // Web comment report sends the reporter's own words (prompt): keep
  // them as details under canonical 'other', never reject the report.
  if (allowFreeText) return { reason: 'other', details: merge(text) };
  return null;
}
export const reportSeverityFor = (reason: string): 'low' | 'medium' | 'high' =>
  reason === 'scam' || reason === 'prohibited_item' ? 'high'
    : reason === 'wrong_category' ? 'low' : 'medium';
export const reportSlaMs = (severity: string): number =>
  severity === 'high' ? 24 * 3600_000 : severity === 'medium' ? 72 * 3600_000 : 168 * 3600_000;
const REPORT_TARGETS = new Set(['listing', 'user', 'comment', 'question', 'message']);
const severityFor = reportSeverityFor;
const slaMs = reportSlaMs;
/** Legacy client status vocabulary over the DB status. */
const reportStatusView = (status: string): string =>
  status === 'open' ? 'received' : status === 'reviewing' ? 'under_review'
    : status === 'actioned' ? 'action_taken' : status === 'dismissed' ? 'no_violation' : status;

interface ReportRow {
  id: string; target_type: string; target_id: string; reason: string;
  details: string; status: string; severity: string; sla_due_at: number | null;
  created_at: number; outcome_code?: string | null;
}
const REPORT_STATUSES = new Set(['open', 'reviewing', 'actioned', 'dismissed']);
const REPORT_SEVERITIES = new Set(['low', 'medium', 'high']);
function reportSane(row: unknown): row is ReportRow {
  if (!isPlainObj(row)) return false;
  const r = row as unknown as ReportRow;
  return cleanId(r.id) !== null && REPORT_TARGETS.has(r.target_type) &&
    cleanId(r.target_id) !== null && REPORT_REASONS.has(r.reason) &&
    boundedStr(r.details, 4000) && REPORT_STATUSES.has(r.status) &&
    REPORT_SEVERITIES.has(r.severity) && optTsOk(r.sla_due_at) &&
    tsOk(r.created_at);
}
const reportView = (r: ReportRow, country: string): Record<string, unknown> => ({
  id: r.id, country_code: country, target_type: r.target_type, target_id: r.target_id,
  reason: r.reason, details: stripInvisible(r.details),
  status: reportStatusView(r.status),
  review_status: reportStatusView(r.status),
  outcome_code: typeof r.outcome_code === 'string' ? r.outcome_code : null,
  severity: r.severity,
  sla_due_at: r.sla_due_at === null ? null : iso(r.sla_due_at),
  created_at: iso(r.created_at),
});

/** Resolve report target owner in-country; null = indistinguishable 404. */
async function reportTargetOwner(
  actor: Actor, targetType: string, targetId: string, subTarget = '',
): Promise<string | null> {
  const country = actor.user.country_code;
  if (targetType === 'message') {
    // Only a conversation participant may report a message; anyone
    // else gets the same 404 as a missing message (no existence leak).
    const row = await actor.db.prepare(
      'SELECT m.sender_id AS owner FROM messages m ' +
      'JOIN conversation_participants cp ON cp.conversation_id = m.conversation_id ' +
      'AND cp.user_id = ? WHERE m.id = ? AND m.country_code = ?',
    ).bind(actor.user.id, targetId, country).first<{ owner: string }>();
    return isPlainObj(row) ? cleanId(row.owner) : null;
  }
  if (targetType === 'question' && subTarget === 'answer') {
    // The answer is the seller's words, not the asker's: the accused
    // owner is the listing seller, and a question with no answer yet
    // has no answer to report (404).
    const row = await actor.db.prepare(
      'SELECT l.seller_id AS owner FROM listing_questions q ' +
      'JOIN listings l ON l.id = q.listing_id AND l.country_code = q.country_code ' +
      'WHERE q.id = ? AND q.country_code = ? AND q.answer IS NOT NULL',
    ).bind(targetId, country).first<{ owner: string }>();
    return isPlainObj(row) ? cleanId(row.owner) : null;
  }
  const sql = targetType === 'listing'
    ? 'SELECT seller_id AS owner FROM listings WHERE id = ? AND country_code = ? AND deleted_at IS NULL'
    : targetType === 'user'
      ? 'SELECT id AS owner FROM users WHERE id = ? AND country_code = ? AND deleted_at IS NULL'
      : targetType === 'comment'
        ? 'SELECT author_id AS owner FROM listing_comments WHERE id = ? AND country_code = ? AND deleted_at IS NULL'
        : 'SELECT asker_id AS owner FROM listing_questions WHERE id = ? AND country_code = ?';
  const row = await actor.db.prepare(sql).bind(targetId, country)
    .first<{ owner: string }>();
  return isPlainObj(row) ? cleanId(row.owner) : null;
}

async function createReport(
  actor: Actor, targetType: string, targetId: string,
  reason: string, details: string, subTarget = '',
): Promise<Response> {
  const country = actor.user.country_code;
  const owner = await reportTargetOwner(actor, targetType, targetId, subTarget);
  if (owner === null) return notFound(targetType);
  if (owner === actor.user.id) {
    return errorJson(400, 'cannot_report_own_content', 'cannot_report_own_content');
  }
  const existing = await actor.db.prepare(
    'SELECT id, target_type, target_id, reason, details, status, severity, ' +
    'sla_due_at, created_at FROM reports WHERE reporter_id = ? AND target_type = ? AND target_id = ?',
  ).bind(actor.user.id, targetType, targetId).first<ReportRow>();
  if (existing) {
    if (!reportSane(existing) || existing.target_type !== targetType ||
        existing.target_id !== targetId) return internalError();
    // Dedupe: one report per reporter+target, returned unchanged.
    return jsonNoStore({
      success: true, deduplicated: true, ...reportView(existing, country),
    });
  }
  const now = Date.now();
  const recent = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM reports WHERE reporter_id = ? AND country_code = ? AND created_at >= ?',
  ).bind(actor.user.id, country, now - 86400_000).first<{ n: number }>();
  if (countLimit(recent) >= 30) {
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
  if (!reportSane(row) || row.target_type !== targetType ||
      row.target_id !== targetId) return internalError();
  const deduplicated = changesOf(inserted) === 0;
  if (!deduplicated) {
    await audit(actor.db, country, actor.user.id, 'report_created', targetType, targetId,
      { report_id: row.id, reason, severity });
    // Alert-only fraud evaluation of the reported account; a queue
    // failure must never fail the report itself.
    try { await evaluateFraud(actor.db, country, owner); } catch { /* human queue retry */ }
  }
  return jsonNoStore({
    success: true, deduplicated, ...reportView(row, country),
  });
}

function parseReportBody(
  body: Record<string, unknown>, allowFreeText = false,
): { reason: string; details: string; subTarget: string } | { error: Response } {
  const details = body.details === undefined || body.details === null ? '' : body.details;
  if (typeof details !== 'string' || details.length > 1000) {
    return { error: invalid('details') };
  }
  const normalized = normalizeReportReason(
    body.reason, stripInvisible(details).trim(), allowFreeText);
  if (!normalized) return { error: invalid('reason') };
  // Question reports name the accused part: {target:'question'|'answer'}.
  let subTarget = '';
  if (body.target !== undefined && body.target !== null) {
    if (body.target !== 'question' && body.target !== 'answer') {
      return { error: invalid('target') };
    }
    subTarget = body.target;
    if (subTarget === 'answer' &&
        !normalized.details.includes('[target:answer]')) {
      normalized.details = `[target:answer] ${normalized.details}`.trim().slice(0, 2000);
    }
  }
  return { ...normalized, subTarget };
}

async function handleCreateReport(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'report', '/api/reports');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, ...countryRaws(body, url));
  if (guard) return guard;
  const targetType = body.target_type;
  if (typeof targetType !== 'string' || !REPORT_TARGETS.has(targetType)) {
    return invalid('target_type');
  }
  const targetId = typeof body.target_id === 'string' ? validId(body.target_id) : null;
  if (!targetId) return invalid('target_id');
  const parsed = parseReportBody(body);
  if ('error' in parsed) return parsed.error;
  return createReport(actor, targetType, targetId, parsed.reason, parsed.details, parsed.subTarget);
}

async function handleTargetReport(
  request: Request, env: Env, url: URL,
  targetType: 'comment' | 'question', targetId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'report', `/api/listing-${targetType}s/${targetId}/report`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request, true);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, ...countryRaws(body, url));
  if (guard) return guard;
  const parsed = parseReportBody(body, targetType === 'comment');
  if ('error' in parsed) return parsed.error;
  return createReport(actor, targetType, targetId, parsed.reason, parsed.details, parsed.subTarget);
}

async function handleMyReports(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'report', '/api/reports/mine');
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, ...countryRaws(null, url));
  if (guard) return guard;
  const page = paging(url);
  if ('error' in page) return page.error;
  const country = actor.user.country_code;
  const total = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM reports WHERE reporter_id = ? AND country_code = ?',
  ).bind(actor.user.id, country).first<{ n: number }>();
  let results: ReportRow[];
  try {
    results = (await actor.db.prepare(
      'SELECT id, target_type, target_id, reason, details, status, severity, ' +
      'sla_due_at, created_at, outcome_code FROM reports ' +
      'WHERE reporter_id = ? AND country_code = ? ' +
      'ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?',
    ).bind(actor.user.id, country, page.limit, page.offset).all<ReportRow>()).results;
  } catch {
    results = (await actor.db.prepare(
      'SELECT id, target_type, target_id, reason, details, status, severity, ' +
      'sla_due_at, created_at FROM reports WHERE reporter_id = ? AND country_code = ? ' +
      'ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?',
    ).bind(actor.user.id, country, page.limit, page.offset).all<ReportRow>()).results;
  }
  return jsonNoStore({
    country_code: country,
    items: safeRows<ReportRow>(results, page.limit)
      .filter(reportSane).map((r) => reportView(r, country)),
    total: countDisplay(total), limit: page.limit, offset: page.offset,
  });
}

// --- Listing appeal ------------------------------------------------------------

async function handleAppeal(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/listings/${listingId}/appeal`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, ...countryRaws(body, url));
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
  if (!isPlainObj(listing) || listing.id !== listingId ||
      !boundedStr(listing.status, 32) || !STATUS_RE.test(listing.status)) {
    return notFound('listing');
  }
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
  if (!isPlainObj(row) || cleanId(row.id) === null ||
      row.status !== 'pending' || !tsOk(row.created_at)) {
    return internalError();
  }
  const deduplicated = changesOf(inserted) === 0;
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

async function licenceGrant(
  db: D1Database, country: string, userId: string, now: number,
): Promise<{ verified: boolean; expiresAt: number | null }> {
  try {
    const row = await db.prepare(
      'SELECT status, expires_at, evidence_ref, reviewer_id, ' +
      'second_reviewer_id FROM trust_identity_verifications ' +
      "WHERE country_code = ? AND user_id = ? AND kind = 'licence'",
    ).bind(country, userId).first<Record<string, unknown>>();
    if (!isPlainObj(row) || row.status !== 'verified' ||
        !grantIsValid(row, now)) return { verified: false, expiresAt: null };
    return { verified: true,
      expiresAt: typeof row.expires_at === 'number' ? row.expires_at : null };
  } catch { return { verified: false, expiresAt: null }; }
}

interface SellerTrustRow {
  id: string; display_name: string; created_at: number;
  email_verified_at: number | null; phone_verified_at: number | null;
  rating_avg: number | null; rating_count: number;
  active_count: number; sold_count: number; vouches: number;
}

async function sellerTrustQuery(
  db: D1Database, country: string, sellerId: string, now: number,
  full: boolean,
): Promise<SellerTrustRow | null> {
  const row = await db.prepare(
    'SELECT u.id AS id, u.display_name AS display_name, u.created_at AS created_at, ' +
    'u.email_verified_at AS email_verified_at, u.phone_verified_at AS phone_verified_at, ' +
    (full ? 'u.phone_proof_method AS phone_proof_method, ' : 'NULL AS phone_proof_method, ') +
    (full
      ? '(SELECT AVG(stars) FROM deal_ratings r WHERE r.country_code = ? ' +
        "  AND r.subject_id = u.id AND r.status = 'revealed') AS rating_avg, " +
        '(SELECT COUNT(*) FROM deal_ratings r WHERE r.country_code = ? ' +
        "  AND r.subject_id = u.id AND r.status = 'revealed') AS rating_count, "
      : 'NULL AS rating_avg, 0 AS rating_count, ') +
    '(SELECT COUNT(*) FROM listings l WHERE l.country_code = ? AND l.seller_id = u.id ' +
    "  AND l.status = 'active' AND l.deleted_at IS NULL " +
    '  AND (l.expires_at IS NULL OR l.expires_at > ?)) AS active_count, ' +
    (full
      ? '(SELECT COUNT(*) FROM deal_confirmations d WHERE d.country_code = ? ' +
        "  AND d.seller_id = u.id AND d.status = 'confirmed') AS sold_count, "
      : '0 AS sold_count, ') +
    '(SELECT COUNT(*) FROM trust_vouches v WHERE v.country_code = ? ' +
    '  AND v.vouched_id = u.id) AS vouches ' +
    "FROM users u WHERE u.id = ? AND u.country_code = ? AND u.status = 'active' " +
    'AND u.deleted_at IS NULL',
  ).bind(...(full
    ? [country, country, country, now, country, country, sellerId, country]
    : [country, now, country, sellerId, country]))
    .first<SellerTrustRow>();
  return isPlainObj(row) ? row : null;
}

async function sellerTrustPayload(
  db: D1Database, country: string, sellerId: string,
): Promise<Record<string, unknown> | null> {
  const now = Date.now();
  let seller: SellerTrustRow | null;
  try {
    seller = await sellerTrustQuery(db, country, sellerId, now, true);
  } catch {
    try {
      seller = await sellerTrustQuery(db, country, sellerId, now, false);
    } catch { return null; }
  }
  if (!isPlainObj(seller) || seller.id !== sellerId ||
      !boundedStr(seller.display_name, 200) || !tsOk(seller.created_at) ||
      !optTsOk(seller.email_verified_at) ||
      !optTsOk(seller.phone_verified_at) ||
      !(seller.rating_avg === null ||
        typeof seller.rating_avg === 'number')) return null;
  const ratingCount = countField(seller.rating_count);
  const activeCount = countField(seller.active_count);
  const soldCount = countField(seller.sold_count);
  const vouchesReceived = countField(seller.vouches);
  const ratingAvg = seller.rating_avg === null ||
      !Number.isFinite(seller.rating_avg) ? null
    : Math.min(5, Math.max(0, seller.rating_avg));
  const signals = await gatherSignals(db, country, sellerId, now);
  const licence = await licenceGrant(db, country, sellerId, now);
  const sellerRow = seller as unknown as Record<string, unknown>;
  const phoneProven = seller.phone_verified_at !== null &&
    (sellerRow.phone_proof_method === 'telegram_contact' ||
     sellerRow.phone_proof_method === 'sms_otp');
  const trust = computeTrust({
    accountAgeDays: Math.max(0, (now - seller.created_at) / 86400_000),
    emailVerified: seller.email_verified_at !== null,
    phoneProven,
    phoneVerifiedAt: seller.phone_verified_at,
    identityVerified: false,
    identityExpiresAt: null,
    licenceVerified: licence.verified,
    licenceExpiresAt: licence.expiresAt,
    confirmedDeals: soldCount,
    dealRatingAvg: ratingAvg,
    dealRatingCount: ratingCount,
    activeListings: activeCount,
    vouchesReceived,
    openReports: signals?.openReports ?? 0,
  });
  const scored = { score: trust.score, tier: trust.tier,
    factors: trust.criteria.map((c) => ({
      key: c.key, impact: c.points, detail: c.key })) };
  const earned = trust.earned;
  // No phone/email values ever leave this payload -- booleans only.
  return {
    seller_id: seller.id,
    display_name: stripInvisible(seller.display_name),
    country_code: country,
    score: scored.score,
    tier: scored.tier,
    badge: trust.badge,
    badges: trust.badges,
    kyc_verified: false,
    kyc_activation: 'legally_blocked',
    licence_verified: licence.verified,
    licence_expires_at: licence.expiresAt ? iso(licence.expiresAt) : null,
    earned,
    factors: scored.factors,
    rating_avg: ratingAvg === null ? null : Math.round(ratingAvg * 10) / 10,
    rating_count: ratingCount,
    active_count: activeCount,
    confirmed_deals: soldCount,
    sold_count: soldCount,
    vouches_received: vouchesReceived,
    email_verified: seller.email_verified_at !== null,
    phone_verified: phoneProven,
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
  const db = safeDb(env, resolved.country);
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
  const db = safeDb(env, country);
  if (!db) return dbNotConfigured();
  const listing = await db.prepare(
    'SELECT id, seller_id FROM listings WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(listingId, country).first<{ id: string; seller_id: string }>();
  if (!isPlainObj(listing) || listing.id !== listingId ||
      cleanId(listing.seller_id) === null) return notFound('listing');
  const vouches = await db.prepare(
    'SELECT COUNT(*) AS n FROM trust_vouches WHERE country_code = ? AND vouched_id = ?',
  ).bind(country, listing.seller_id).first<{ n: number }>();
  let inYourCircle = false;
  let mutualVouches = 0;
  if (actor !== null && actor.user.country_code === country) {
    const mine = await db.prepare(
      'SELECT 1 AS x FROM trust_vouches WHERE country_code = ? AND voucher_id = ? AND vouched_id = ?',
    ).bind(country, actor.user.id, listing.seller_id).first<{ x: number }>();
    inYourCircle = isPlainObj(mine) && mine.x === 1;
    // People I vouched for who also vouched for this seller.
    const mutual = await db.prepare(
      'SELECT COUNT(*) AS n FROM trust_vouches a JOIN trust_vouches b ' +
      'ON b.voucher_id = a.vouched_id AND b.country_code = a.country_code ' +
      'WHERE a.country_code = ? AND a.voucher_id = ? AND b.vouched_id = ?',
    ).bind(country, actor.user.id, listing.seller_id).first<{ n: number }>();
    mutualVouches = countDisplay(mutual);
  }
  const trust = await sellerTrustPayload(db, country, listing.seller_id);
  return jsonNoStore({
    listing_id: listingId,
    seller_id: listing.seller_id,
    country_code: country,
    in_your_circle: inYourCircle,
    vouched_by_me: inYourCircle,
    mutual_vouches: mutualVouches,
    vouches_received: countDisplay(vouches),
    seller_seriousness: trust === null ? null
      : { score: trust.score, tier: trust.tier },
    seller_trust: trust,
  });
}

async function handleVouch(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/trust-circle/vouch');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, ...countryRaws(body, url));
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
  if (!isPlainObj(target) || target.id !== targetId) return notFound('user');
  const blocked = await actor.db.prepare(
    'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
    '((blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)) LIMIT 1',
  ).bind(country, actor.user.id, targetId, targetId, actor.user.id)
    .first<{ x: number }>();
  if (isPlainObj(blocked) && blocked.x === 1) {
    return errorJson(403, 'vouch_not_allowed', 'vouch_not_allowed');
  }
  const given = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM trust_vouches WHERE country_code = ? AND voucher_id = ?',
  ).bind(country, actor.user.id).first<{ n: number }>();
  const existing = await actor.db.prepare(
    'SELECT 1 AS x FROM trust_vouches WHERE voucher_id = ? AND vouched_id = ?',
  ).bind(actor.user.id, targetId).first<{ x: number }>();
  const hasExisting = isPlainObj(existing) && existing.x === 1;
  if (!hasExisting && countLimit(given) >= 200) {
    return errorJson(429, 'vouch_limit_reached', 'vouch_limit_reached');
  }
  const inserted = await actor.db.prepare(
    'INSERT OR IGNORE INTO trust_vouches (voucher_id, vouched_id, country_code, created_at) VALUES (?, ?, ?, ?)',
  ).bind(actor.user.id, targetId, country, Date.now()).run();
  return jsonNoStore({
    success: true, vouched: true, user_id: targetId, vouched_id: targetId,
    country_code: country, deduplicated: changesOf(inserted) === 0,
  });
}

async function handleUnvouch(
  request: Request, env: Env, url: URL, vouchedId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/trust-circle/vouch/${vouchedId}`);
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, ...countryRaws(null, url));
  if (guard) return guard;
  const country = actor.user.country_code;
  const target = await actor.db.prepare(
    'SELECT id FROM users WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(vouchedId, country).first<{ id: string }>();
  if (!isPlainObj(target) || target.id !== vouchedId) return notFound('user');
  const deleted = await actor.db.prepare(
    'DELETE FROM trust_vouches WHERE voucher_id = ? AND vouched_id = ? AND country_code = ?',
  ).bind(actor.user.id, vouchedId, country).run();
  return jsonNoStore({
    success: true, vouched: false, user_id: vouchedId, vouched_id: vouchedId,
    country_code: country, removed: changesOf(deleted) > 0,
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
  const db = safeDb(env, country);
  if (!db) return dbNotConfigured();
  const count = async (sql: string): Promise<number> => {
    const row = await db.prepare(sql).bind(country).first<{ n: number }>();
    return countDisplay(row);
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
      kyc_activation: 'legally_blocked',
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
    const guard = countrySwitchError(actor, ...countryRaws(body, url));
    if (guard) return guard;
    country = actor.user.country_code;
    db = actor.db;
  } else {
    const resolved = guestCountry(request, url, env, body);
    if ('error' in resolved) return resolved.error;
    country = resolved.country;
    db = safeDb(env, country);
  }
  if (!db) return dbNotConfigured();
  const name = strField(body, 'name', 100, 1);
  if (name === null) return invalid('name');
  if (typeof body.email === 'string' && CTRL_RE.test(body.email)) {
    return invalid('email');
  }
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
  if (countLimit(byIp) >= 5 || countLimit(byEmail) >= 5) {
    return errorJson(429, 'contact_rate_limited', 'contact_rate_limited');
  }
  const id = crypto.randomUUID();
  const contactInserted = await db.prepare(
    'INSERT INTO contact_messages (id, country_code, user_id, name, email, ' +
    'email_hash, subject, category, message, status, ip_hash, created_at, updated_at) ' +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)",
  ).bind(id, country, actor?.user.id ?? null, name, email, emailHash, subject,
    category, message, ip, now, now).run();
  if (changesOf(contactInserted) === 0) return internalError();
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

function ticketSane(row: unknown): row is TicketRow {
  if (!isPlainObj(row)) return false;
  const t = row as unknown as TicketRow;
  return cleanId(t.id) !== null && COUNTRY_RE.test(t.country_code ?? '') &&
    cleanId(t.user_id) !== null &&
    (t.listing_id === null || cleanId(t.listing_id) !== null) &&
    boundedStr(t.subject, 500) && boundedStr(t.category, 80) &&
    boundedStr(t.priority, 32) && STATUS_RE.test(t.status ?? '') &&
    tsOk(t.created_at) && tsOk(t.updated_at);
}
function messageSane(row: unknown): row is TicketMessageRow {
  if (!isPlainObj(row)) return false;
  const m = row as unknown as TicketMessageRow;
  return cleanId(m.id) !== null && cleanId(m.author_id) !== null &&
    boundedStr(m.author_role, 32) && !CTRL_RE.test(m.author_role) &&
    boundedStr(m.message, 8000) && tsOk(m.created_at);
}
async function ticketView(
  db: D1Database, ticket: TicketRow,
): Promise<Record<string, unknown>> {
  const { results } = await db.prepare(
    'SELECT id, author_id, author_role, message, created_at ' +
    'FROM support_ticket_messages WHERE ticket_id = ? AND country_code = ? ' +
    'ORDER BY created_at ASC, id ASC LIMIT 200',
  ).bind(ticket.id, ticket.country_code).all<TicketMessageRow>();
  const messages = safeRows<TicketMessageRow>(results, 200)
    .filter(messageSane).map((m) => ({
      id: m.id, author_id: m.author_id, author_role: m.author_role,
      message: stripInvisible(m.message), created_at: iso(m.created_at),
    }));
  return {
    id: ticket.id, country_code: ticket.country_code, user_id: ticket.user_id,
    listing_id: ticket.listing_id, subject: stripInvisible(ticket.subject),
    category: ticket.category, priority: ticket.priority, status: ticket.status,
    message: messages[0]?.message ?? '', messages,
    created_at: iso(ticket.created_at), updated_at: iso(ticket.updated_at),
  };
}

const TICKET_COLUMNS =
  'id, country_code, user_id, listing_id, subject, category, priority, status, ' +
  'created_at, updated_at';

async function handleCreateTicket(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/support/tickets');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, ...countryRaws(body, url));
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
  if (typeof body.client_id === 'string' &&
      (CTRL_RE.test(body.client_id) || body.client_id.includes('/') ||
       body.client_id.includes('\\') ||
       body.client_id.trim() !== body.client_id)) {
    return invalid('client_id');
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
    if (!isPlainObj(listing) || listing.id !== listingId) {
      return notFound('listing');
    }
  }
  if (clientId !== null) {
    const existing = await actor.db.prepare(
      `SELECT ${TICKET_COLUMNS} FROM support_tickets WHERE user_id = ? AND country_code = ? AND client_id = ?`,
    ).bind(actor.user.id, country, clientId).first<TicketRow>();
    if (existing) {
      if (!ticketSane(existing) || existing.user_id !== actor.user.id ||
          existing.country_code !== country) return internalError();
      return jsonNoStore({ ...(await ticketView(actor.db, existing)), deduplicated: true });
    }
  }
  const now = Date.now();
  const recent = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM support_tickets WHERE user_id = ? AND country_code = ? AND created_at >= ?',
  ).bind(actor.user.id, country, now - 86400_000).first<{ n: number }>();
  if (countLimit(recent) >= 10) {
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
  if (!ticketSane(ticket) || ticket.user_id !== actor.user.id ||
      ticket.country_code !== country ||
      (clientId === null && ticket.id !== id)) return internalError();
  if (changesOf(inserted) > 0) {
    await actor.db.prepare(
      'INSERT INTO support_ticket_messages (id, country_code, ticket_id, author_id, ' +
      "author_role, message, created_at) VALUES (?, ?, ?, ?, 'user', ?, ?)",
    ).bind(crypto.randomUUID(), country, ticket.id, actor.user.id, message, now).run();
  }
  return jsonNoStore({
    ...(await ticketView(actor.db, ticket)),
    deduplicated: changesOf(inserted) === 0,
  });
}

async function handleListTickets(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/support/tickets');
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, ...countryRaws(null, url));
  if (guard) return guard;
  const page = paging(url);
  if ('error' in page) return page.error;
  const country = actor.user.country_code;
  const { results } = await actor.db.prepare(
    `SELECT ${TICKET_COLUMNS} FROM support_tickets WHERE user_id = ? AND country_code = ? ` +
    'ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?',
  ).bind(actor.user.id, country, page.limit, page.offset).all<TicketRow>();
  const items = await Promise.all(safeRows<TicketRow>(results, page.limit)
    .filter((t) => ticketSane(t) && t.user_id === actor.user.id &&
      t.country_code === country)
    .map((t) => ticketView(actor.db, t)));
  return jsonNoStore({ country_code: country, items, limit: page.limit, offset: page.offset });
}

async function ownTicket(actor: Actor, ticketId: string): Promise<TicketRow | null> {
  const row = await actor.db.prepare(
    `SELECT ${TICKET_COLUMNS} FROM support_tickets WHERE id = ? AND user_id = ? AND country_code = ?`,
  ).bind(ticketId, actor.user.id, actor.user.country_code).first<TicketRow>();
  return ticketSane(row) && row.id === ticketId &&
    row.user_id === actor.user.id &&
    row.country_code === actor.user.country_code ? row : null;
}

async function handleGetTicket(
  request: Request, env: Env, url: URL, ticketId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/support/tickets/${ticketId}`);
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, ...countryRaws(null, url));
  if (guard) return guard;
  const ticket = await ownTicket(actor, ticketId);
  if (!ticket) return notFound('ticket');
  return jsonNoStore(await ticketView(actor.db, ticket));
}

async function handleTicketReply(
  request: Request, env: Env, url: URL, ticketId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', `/api/support/tickets/${ticketId}/replies`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, ...countryRaws(body, url));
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
  if (countLimit(recent) >= 60) {
    return errorJson(429, 'support_rate_limited', 'support_rate_limited');
  }
  const id = crypto.randomUUID();
  const msgInserted = await actor.db.prepare(
    'INSERT INTO support_ticket_messages (id, country_code, ticket_id, author_id, ' +
    "author_role, message, created_at) VALUES (?, ?, ?, ?, 'user', ?, ?)",
  ).bind(id, actor.user.country_code, ticketId, actor.user.id, message, now).run();
  if (changesOf(msgInserted) === 0) return internalError();
  const updated = await actor.db.prepare(
    "UPDATE support_tickets SET status = 'waiting_support', updated_at = ? WHERE id = ? AND country_code = ?",
  ).bind(now, ticketId, actor.user.country_code).run();
  if (changesOf(updated) === 0) return internalError();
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
function waitlistSane(row: unknown): row is WaitlistRow {
  if (!isPlainObj(row)) return false;
  const r = row as unknown as WaitlistRow;
  return cleanId(r.id) !== null && COUNTRY_RE.test(r.country_code ?? '') &&
    (r.user_id === null || cleanId(r.user_id) !== null) &&
    boundedStr(r.category, 80) && boundedStr(r.city, 120) &&
    boundedStr(r.keywords_json, 8192) &&
    (r.max_price_minor === null ||
      (typeof r.max_price_minor === 'number' &&
       Number.isInteger(r.max_price_minor) && r.max_price_minor >= 0 &&
       r.max_price_minor <= 1_000_000_000_00)) &&
    STATUS_RE.test(r.status ?? '') && tsOk(r.created_at);
}
const waitlistView = (r: WaitlistRow): Record<string, unknown> => {
  let keywords: unknown = [];
  try { keywords = JSON.parse(r.keywords_json); } catch { keywords = []; }
  const cleanKeywords = Array.isArray(keywords)
    ? keywords.slice(0, 10)
        .filter((k): k is string => typeof k === 'string')
        .map((k) => stripInvisible(k).trim())
        .filter((k) => k !== '' && k.length <= 80)
    : [];
  return {
    id: r.id, country_code: r.country_code, user_id: r.user_id,
    category: stripInvisible(r.category), city: stripInvisible(r.city),
    keywords: cleanKeywords,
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
    const t = stripInvisible(item).trim();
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
    const guard = countrySwitchError(actor, ...countryRaws(body, url));
    if (guard) return guard;
    country = actor.user.country_code;
    db = actor.db;
  } else {
    const resolved = guestCountry(request, url, env, body);
    if ('error' in resolved) return resolved.error;
    country = resolved.country;
    db = safeDb(env, country);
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
    if (typeof body.email === 'string' && CTRL_RE.test(body.email)) {
      return invalid('email');
    }
    const email = strField(body, 'email', 254, 3);
    if (email === null || !validEmail(email)) return invalid('email');
    emailHash = await sha256Hex(email.toLowerCase());
  }
  const keywordsKey = keywords.map((k) => safeNormalize(k).toLowerCase()).sort().join('|');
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
  if (existing) {
    if (!waitlistSane(existing) || existing.country_code !== country ||
        existing.status !== 'open' ||
        (actor !== null ? existing.user_id !== actor.user.id
          : existing.user_id !== null)) return internalError();
    return jsonNoStore({ ...waitlistView(existing), deduplicated: true });
  }
  const now = Date.now();
  const ip = await ipHash(request, country);
  const byIp = await db.prepare(
    'SELECT COUNT(*) AS n FROM waitlist_entries WHERE ip_hash = ? AND created_at >= ?',
  ).bind(ip, now - 3600_000).first<{ n: number }>();
  if (countLimit(byIp) >= 10) {
    return errorJson(429, 'waitlist_rate_limited', 'waitlist_rate_limited');
  }
  if (actor !== null) {
    const mine = await db.prepare(
      "SELECT COUNT(*) AS n FROM waitlist_entries WHERE country_code = ? AND user_id = ? AND status = 'open'",
    ).bind(country, actor.user.id).first<{ n: number }>();
    if (countLimit(mine) >= 50) {
      return errorJson(429, 'waitlist_limit_reached', 'waitlist_limit_reached');
    }
  }
  const id = crypto.randomUUID();
  // Guest capability: raw delete token shown once, only its hash stored.
  const deleteToken = actor === null ? crypto.randomUUID() + crypto.randomUUID() : null;
  const wlInserted = await db.prepare(
    'INSERT INTO waitlist_entries (id, country_code, user_id, email_hash, ' +
    'delete_token_hash, category, city, keywords_json, keywords_key, ' +
    "max_price_minor, status, ip_hash, created_at, updated_at) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)",
  ).bind(id, country, actor?.user.id ?? null, emailHash,
    deleteToken === null ? null : await sha256Hex(deleteToken),
    category, city, JSON.stringify(keywords), keywordsKey, maxPriceMinor,
    ip, now, now).run();
  if (changesOf(wlInserted) === 0) return internalError();
  const row = await db.prepare(
    `SELECT ${WAITLIST_COLUMNS} FROM waitlist_entries WHERE id = ?`,
  ).bind(id).first<WaitlistRow>();
  if (!waitlistSane(row) || row.id !== id ||
      row.country_code !== country) return internalError();
  return jsonNoStore({
    ...waitlistView(row), deduplicated: false,
    ...(deleteToken !== null ? { delete_token: deleteToken } : {}),
  });
}

async function handleListWaitlist(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await loadActor(request, env, 'personal', '/api/waitlist');
  if (actor !== null && !isActor(actor)) return actor.error;
  if (actor !== null) {
    const guard = countrySwitchError(actor, ...countryRaws(null, url));
    if (guard) return guard;
    const { results } = await actor.db.prepare(
      `SELECT ${WAITLIST_COLUMNS} FROM waitlist_entries WHERE country_code = ? AND user_id = ? ` +
      'ORDER BY created_at DESC, id DESC LIMIT 100',
    ).bind(actor.user.country_code, actor.user.id).all<WaitlistRow>();
    return jsonNoStore({
      country_code: actor.user.country_code,
      items: safeRows<WaitlistRow>(results, 100)
        .filter((r) => waitlistSane(r) &&
          r.country_code === actor.user.country_code &&
          r.user_id === actor.user.id)
        .map(waitlistView),
    });
  }
  const token = request.headers.get('x-waitlist-token') ?? '';
  if (!token || token.length > 256 || CTRL_RE.test(token)) {
    return jsonNoStore(safeAuthBody('personal', '/api/waitlist'), 401);
  }
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const db = safeDb(env, resolved.country);
  if (!db) return dbNotConfigured();
  const { results } = await db.prepare(
    `SELECT ${WAITLIST_COLUMNS} FROM waitlist_entries WHERE country_code = ? AND delete_token_hash = ? ` +
    'ORDER BY created_at DESC LIMIT 100',
  ).bind(resolved.country, await sha256Hex(token)).all<WaitlistRow>();
  return jsonNoStore({
    country_code: resolved.country,
    items: safeRows<WaitlistRow>(results, 100)
      .filter((r) => waitlistSane(r) && r.country_code === resolved.country)
      .map(waitlistView),
  });
}

async function handleWaitlistDemand(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await loadActor(request, env, 'personal', '/api/waitlist/demand');
  if (actor !== null && !isActor(actor)) return actor.error;
  const resolved = publicCountry(request, url, env, actor);
  if ('error' in resolved) return resolved.error;
  const categoryValues = url.searchParams.getAll('category');
  const cityValues = url.searchParams.getAll('city');
  if (new Set(categoryValues.map((v) => v.trim())).size > 1 ||
      categoryValues.some((v) => CTRL_RE.test(v))) return invalid('category');
  if (new Set(cityValues.map((v) => v.trim())).size > 1 ||
      cityValues.some((v) => CTRL_RE.test(v))) return invalid('city');
  const categoryRaw = categoryValues[0] ?? '';
  if (categoryRaw.trim() === '' || categoryRaw.length > 80) return invalid('category');
  const category = categoryRaw.trim().toLowerCase();
  const city = (cityValues[0] ?? '').trim();
  if (city.length > 120) return invalid('city');
  const db = safeDb(env, resolved.country);
  if (!db) return dbNotConfigured();
  const binds: unknown[] = [resolved.country, category];
  let where = "country_code = ? AND category = ? AND status = 'open'";
  if (city !== '') { where += ' AND city = ?'; binds.push(city); }
  const agg = await db.prepare(
    `SELECT COUNT(*) AS n FROM waitlist_entries WHERE ${where}`,
  ).bind(...binds).first<{ n: number }>();
  const n = countDisplay(agg);
  // Banded: exact counts only at >=10, median only at >=5 priced rows,
  // so a thin market never exposes an individual's demand.
  let median: number | null = null;
  if (n >= 5) {
    const { results } = await db.prepare(
      `SELECT max_price_minor FROM waitlist_entries WHERE ${where} ` +
      'AND max_price_minor IS NOT NULL ORDER BY max_price_minor ASC LIMIT 1000',
    ).bind(...binds).all<{ max_price_minor: number }>();
    const prices = safeRows<{ max_price_minor: number }>(results, 1000)
      .map((r) => (isPlainObj(r) ? r.max_price_minor : null))
      .filter((p): p is number => typeof p === 'number' &&
        Number.isInteger(p) && p >= 0 && p <= 1_000_000_000_00)
      .sort((a, b) => a - b);
    if (prices.length >= 5) {
      median = (prices[Math.floor(prices.length / 2)] as number) / 100;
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
    const guard = countrySwitchError(actor, ...countryRaws(null, url));
    if (guard) return guard;
    const deleted = await actor.db.prepare(
      'DELETE FROM waitlist_entries WHERE id = ? AND user_id = ? AND country_code = ?',
    ).bind(entryId, actor.user.id, actor.user.country_code).run();
    if (changesOf(deleted) === 0) return notFound('waitlist_entry');
    return jsonNoStore({ success: true, deleted: true, id: entryId });
  }
  const token = request.headers.get('x-waitlist-token') ?? '';
  if (!token || token.length > 256 || CTRL_RE.test(token)) {
    return jsonNoStore(safeAuthBody('personal', `/api/waitlist/${entryId}`), 401);
  }
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const db = safeDb(env, resolved.country);
  if (!db) return dbNotConfigured();
  const deleted = await db.prepare(
    'DELETE FROM waitlist_entries WHERE id = ? AND country_code = ? AND delete_token_hash = ?',
  ).bind(entryId, resolved.country, await sha256Hex(token)).run();
  if (changesOf(deleted) === 0) return notFound('waitlist_entry');
  return jsonNoStore({ success: true, deleted: true, id: entryId });
}


// --- Safe meeting checklist + my badges (S09) --------------------------------
// Interactive, saved per user (optionally per listing). Sharing
// details with a trusted person is recorded by the user; the
// platform never claims the place is verified safe.
async function handleSafeMeeting(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/trust/safe-meeting-checklist');
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  const listingId = url.searchParams.get('listing_id');
  if (listingId !== null && cleanId(listingId) === null) {
    return invalid('listing_id');
  }
  const itemsShape = (raw: unknown): Record<string, boolean> => {
    let parsed: unknown = raw;
    if (typeof raw === 'string') {
      try { parsed = JSON.parse(raw); } catch { parsed = {}; }
    }
    const out: Record<string, boolean> = {};
    for (const key of SAFE_MEETING_ITEMS) {
      out[key] = isPlainObj(parsed) && parsed[key] === true;
    }
    return out;
  };
  if (request.method === 'GET') {
    const row = await actor.db.prepare(
      'SELECT items_json, meeting_place, meeting_at, shared_with_name, ' +
      'updated_at FROM safe_meeting_checklists WHERE country_code = ? ' +
      'AND user_id = ? AND listing_id IS ?',
    ).bind(country, actor.user.id, listingId).first<Record<string, unknown>>()
      .catch(() => null);
    const items = itemsShape(isPlainObj(row) ? row.items_json : {});
    return jsonNoStore({
      listing_id: listingId,
      items,
      meanings_ar: SAFE_MEETING_MEANINGS_AR,
      completed: SAFE_MEETING_ITEMS.filter((k) => items[k]).length,
      total: SAFE_MEETING_ITEMS.length,
      meeting_place: isPlainObj(row) && boundedStr(row.meeting_place, 200)
        ? row.meeting_place : null,
      meeting_at: isPlainObj(row) && tsOk(row.meeting_at)
        ? iso(row.meeting_at) : null,
      shared_with_name: isPlainObj(row) &&
          boundedStr(row.shared_with_name, 100) ? row.shared_with_name : null,
      note_ar: 'قائمة مساعدة فقط؛ شاري لا تتحقق أن المكان آمن ولا تضمن الصفقة.',
    });
  }
  const body = await readBody(request);
  if (!body) return invalid('body');
  const gate = countrySwitchError(actor, body.country_code, body.country);
  if (gate) return gate;
  const bodyListing = typeof body.listing_id === 'string'
    ? body.listing_id : listingId;
  if (bodyListing !== null && cleanId(bodyListing) === null) {
    return invalid('listing_id');
  }
  if (bodyListing) {
    const listing = await actor.db.prepare(
      'SELECT id FROM listings WHERE id = ? AND country_code = ? ' +
      'AND deleted_at IS NULL',
    ).bind(bodyListing, country).first().catch(() => null);
    if (!isPlainObj(listing)) return notFound('listing');
  }
  const items = itemsShape(body.items);
  const place = typeof body.meeting_place === 'string'
    ? stripInvisible(body.meeting_place).trim().slice(0, 200) || null : null;
  const shared = typeof body.shared_with_name === 'string'
    ? stripInvisible(body.shared_with_name).trim().slice(0, 100) || null : null;
  const meetingAt = typeof body.meeting_at === 'number' && tsOk(body.meeting_at)
    ? body.meeting_at
    : typeof body.meeting_at === 'string' &&
        Number.isFinite(Date.parse(body.meeting_at))
      ? Date.parse(body.meeting_at) : null;
  const now = Date.now();
  await actor.db.prepare(
    'INSERT INTO safe_meeting_checklists (id, country_code, user_id, ' +
    'listing_id, items_json, meeting_place, meeting_at, shared_with_name, ' +
    'created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(user_id, listing_id) DO UPDATE SET ' +
    'items_json = excluded.items_json, meeting_place = excluded.meeting_place, ' +
    'meeting_at = excluded.meeting_at, ' +
    'shared_with_name = excluded.shared_with_name, ' +
    'updated_at = excluded.updated_at',
  ).bind(crypto.randomUUID(), country, actor.user.id, bodyListing,
    JSON.stringify(items), place, meetingAt, shared, now, now).run();
  return jsonNoStore({
    listing_id: bodyListing, items,
    meanings_ar: SAFE_MEETING_MEANINGS_AR,
    completed: SAFE_MEETING_ITEMS.filter((k) => items[k]).length,
    total: SAFE_MEETING_ITEMS.length,
    meeting_place: place,
    meeting_at: meetingAt ? iso(meetingAt) : null,
    shared_with_name: shared,
    saved: true,
  });
}

async function handleMyBadges(
  request: Request, env: Env,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    '/api/trust/badges/me');
  if (!isActor(actor)) return actor.error;
  const payload = await sellerTrustPayload(
    actor.db, actor.user.country_code, actor.user.id);
  if (!payload) return notFound('seller');
  return jsonNoStore({
    badges: payload.badges,
    tier: payload.tier,
    score: payload.score,
    identity_legally_blocked: true,
    privacy_ar: 'تُعرض الشارات بمعناها وحدودها وتاريخ انتهائها؛ لا يُعرض رقم هاتف أو هوية كامل علنًا، ويمكنك سحب إثبات الهاتف أو طلب حذف بياناتك من إعدادات الحساب.',
  });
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
  for (const raw of countryRaws(null, url)) {
    if (typeof raw === 'string' && raw.trim() !== '' &&
        raw.trim().toUpperCase() !== country) {
      return errorJson(404, 'not_found', 'not_found');
    }
  }
  const db = actor.db; const now = Date.now(); const DAY = 86400000;
  const enabled = false; // S09 legally blocked in every environment
  if (pathname === '/api/admin/kyc/queue' && method === 'GET') {
    const { results } = await db.prepare(
      "SELECT id,user_id,country_code,document_type,status,created_at FROM kyc_submissions WHERE country_code = ? AND status = 'pending' ORDER BY created_at LIMIT 100",
    ).bind(country).all().catch(() => ({ results: [] }));
    const items = safeRows<Record<string, unknown>>(results, 100)
      .filter((r) => isPlainObj(r) && cleanId(r.id) !== null &&
        cleanId(r.user_id) !== null && r.country_code === country &&
        boundedStr(r.document_type, 64) &&
        typeof r.status === 'string' && STATUS_RE.test(r.status) &&
        tsOk(r.created_at))
      .map((r) => ({
        id: r.id, user_id: r.user_id, country_code: r.country_code,
        document_type: r.document_type, status: r.status,
        created_at: r.created_at,
      }));
    return jsonNoStore({ enabled, items });
  }
  if (pathname === '/api/admin/kyc/purge-expired' && method === 'POST') {
    const res = await db.prepare(
      "UPDATE kyc_submissions SET status = 'purged', front_key = NULL, back_key = NULL, selfie_key = NULL, purged_at = ?, updated_at = ? WHERE country_code = ? AND decided_at IS NOT NULL AND decided_at < ? AND status IN ('approved','rejected')",
    ).bind(now, now, country, now - 30 * DAY).run().catch(() => null);
    return jsonNoStore({ purged: changesOf(res) });
  }
  if (/^\/api\/admin\/kyc\/[^/]+\/(document\/(front|back|selfie)|decision)$/.test(pathname)) {
    // Legally blocked: no document viewing or approval, ever.
    return errorJson(403, 'kyc_legally_blocked', 'kyc_legally_blocked');
  }
  const revoke = pathname.match(/^\/api\/admin\/kyc\/users\/([^/]+)\/revoke$/);
  if (revoke && method === 'POST') {
    const revokeId = cleanId(safeDecode(revoke[1]!));
    if (revokeId === null) return errorJson(404, 'not_found', 'not_found');
    const res = await db.prepare(
      "UPDATE kyc_submissions SET status = 'withdrawn', badge_expires_at = NULL, updated_at = ? WHERE user_id = ? AND country_code = ? AND status = 'approved'",
    ).bind(now, revokeId, country).run().catch(() => null);
    return jsonNoStore({ user_id: revokeId, badge_active: false, revoked: changesOf(res) });
  }
  const get = pathname.match(/^\/api\/admin\/kyc\/([^/]+)$/);
  if (get && method === 'GET') {
    const getId = cleanId(safeDecode(get[1]!));
    if (getId === null) return errorJson(404, 'submission_not_found', 'submission_not_found');
    const row = await db.prepare(
      'SELECT id,user_id,country_code,document_type,status,consent_version,created_at,decided_at,badge_expires_at FROM kyc_submissions WHERE id = ? AND country_code = ?',
    ).bind(getId, country).first<Record<string, unknown>>().catch(() => null);
    if (!isPlainObj(row) || row.id !== getId ||
        cleanId(row.user_id) === null || row.country_code !== country ||
        !boundedStr(row.document_type, 64) ||
        typeof row.status !== 'string' || !STATUS_RE.test(row.status) ||
        !(row.consent_version === null || boundedStr(row.consent_version, 64)) ||
        !tsOk(row.created_at) || !optTsOk(row.decided_at) ||
        !optTsOk(row.badge_expires_at)) {
      return errorJson(404, 'submission_not_found', 'submission_not_found');
    }
    return jsonNoStore({
      id: row.id, user_id: row.user_id, country_code: row.country_code,
      document_type: row.document_type, status: row.status,
      consent_version: row.consent_version, created_at: row.created_at,
      decided_at: row.decided_at, badge_expires_at: row.badge_expires_at,
    });
  }
  return errorJson(404, 'not_found', 'not_found');
}

export async function handlePhase5TrustRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  try {
    return await dispatchPhase5TrustRoute(request, env, url);
  } catch {
    return internalError();
  }
}

async function dispatchPhase5TrustRoute(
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
    return handleCreateReport(request, env, url);
  }
  if (pathname === '/api/reports/mine') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return handleMyReports(request, env, url);
  }
  let id = seg(/^\/api\/listing-comments\/([^/]+)\/report$/);
  if (id !== null) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (id === '') return notFound('comment');
    return handleTargetReport(request, env, url, 'comment', id);
  }
  id = seg(/^\/api\/listing-questions\/([^/]+)\/report$/);
  if (id !== null) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (id === '') return notFound('question');
    return handleTargetReport(request, env, url, 'question', id);
  }
  id = seg(/^\/api\/listings\/([^/]+)\/appeal$/);
  if (id !== null) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (id === '') return notFound('listing');
    return handleAppeal(request, env, url, id);
  }
  id = seg(/^\/api\/listings\/([^/]+)\/trust-circle$/);
  if (id !== null) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    if (id === '') return notFound('listing');
    return handleListingTrustCircle(request, env, url, id);
  }
  if (pathname === '/api/trust-circle/vouch') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return handleVouch(request, env, url);
  }
  id = seg(/^\/api\/trust-circle\/vouch\/([^/]+)$/);
  if (id !== null) {
    if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
    if (id === '') return notFound('user');
    return handleUnvouch(request, env, url, id);
  }
  id = seg(/^\/api\/sellers\/([^/]+)\/trust$/);
  if (id !== null) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    if (id === '') return notFound('seller');
    return handleSellerTrust(request, env, url, id);
  }
  if (pathname === '/api/trust/safe-meeting-checklist') {
    if (method !== 'GET' && method !== 'PUT' && method !== 'POST') {
      return methodNotAllowed(['GET', 'PUT']);
    }
    return handleSafeMeeting(request, env, url);
  }
  if (pathname === '/api/trust/badges/me') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return handleMyBadges(request, env);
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
    if (method === 'POST') return handleCreateTicket(request, env, url);
    if (method === 'GET') return handleListTickets(request, env, url);
    return methodNotAllowed(['GET', 'POST']);
  }
  id = seg(/^\/api\/support\/tickets\/([^/]+)\/replies$/);
  if (id !== null) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (id === '') return notFound('ticket');
    return handleTicketReply(request, env, url, id);
  }
  id = seg(/^\/api\/support\/tickets\/([^/]+)$/);
  if (id !== null) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    if (id === '') return notFound('ticket');
    return handleGetTicket(request, env, url, id);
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
