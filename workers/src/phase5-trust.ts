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
import { majorToMinor, minorToMajor } from './currency.mjs';
import { authenticateRequest } from './auth-routes.ts';
import { verifySessionJwt, bearerToken } from './auth.mjs';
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
import {
  parseReportContext, reportContextJson,
} from './report-context.mjs';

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
  'POST /api/support/tickets/{id}/close',
  'POST /api/support/tickets/{id}/reopen',
  'GET /api/support/tickets/{id}/attachments/{attachment_id}',
  'GET /api/admin/support/tickets',
  'GET /api/admin/support/tickets/{id}',
  'POST /api/admin/support/tickets/{id}/replies',
  'PATCH /api/admin/support/tickets/{id}',
  'POST /api/admin/support/tickets/{id}/escalate',
  'POST /api/admin/support/escalate-overdue',
  'POST /api/account/ban-appeal',
  'GET /api/account/ban-appeal',
  'GET /api/admin/ban-appeals',
  'POST /api/admin/ban-appeals/{id}/decision',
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
  context_snapshot_json?: string | null;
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
  // U-017: server-captured context snapshot (null on pre-0071 rows).
  context_snapshot: parseReportContext(r.context_snapshot_json),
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

/** U-017: capture the reported context from server rows only.
 *  Message capture re-checks participation (no existence leak);
 *  every other target was already owner-resolved in-country.
 *  Returns storage JSON or null (report still proceeds). */
export async function captureReportContext(
  db: D1Database, country: string, reporterId: string,
  targetType: string, targetId: string, subTarget = '', now = Date.now(),
): Promise<string | null> {
  try {
    let raw: Record<string, unknown> | null = null;
    if (targetType === 'message') {
      const row = await db.prepare(
        'SELECT m.id, m.conversation_id, m.sender_id, m.kind, m.body, ' +
        'm.created_at, m.deleted_for_all_at, c.listing_id, ' +
        'u.display_name AS author_name, l.title AS listing_title ' +
        'FROM messages m ' +
        'JOIN conversation_participants cp ' +
        'ON cp.conversation_id = m.conversation_id AND cp.user_id = ? ' +
        'LEFT JOIN conversations c ON c.id = m.conversation_id ' +
        'AND c.country_code = m.country_code ' +
        'LEFT JOIN users u ON u.id = m.sender_id ' +
        'AND u.country_code = m.country_code ' +
        'LEFT JOIN listings l ON l.id = c.listing_id ' +
        'AND l.country_code = m.country_code ' +
        'WHERE m.id = ? AND m.country_code = ?',
      ).bind(reporterId, targetId, country)
        .first<Record<string, unknown>>();
      if (!isPlainObj(row) || row.id !== targetId) return null;
      raw = { kind: 'message', target_id: targetId,
        conversation_id: row.conversation_id, author_id: row.sender_id,
        author_name: row.author_name, message_kind: row.kind,
        text: typeof row.body === 'string' && row.body
          ? row.body : `[${String(row.kind ?? 'message')}]`,
        listing_id: row.listing_id, listing_title: row.listing_title,
        status: row.deleted_for_all_at ? 'deleted_for_all' : 'visible',
        target_created_at: row.created_at };
    } else if (targetType === 'listing') {
      const row = await db.prepare(
        'SELECT l.id, l.seller_id, l.title, l.description, l.status, ' +
        'l.price_minor, l.currency_code, l.category_id, l.city_id, ' +
        'l.created_at, u.display_name AS author_name FROM listings l ' +
        'LEFT JOIN users u ON u.id = l.seller_id ' +
        'AND u.country_code = l.country_code ' +
        'WHERE l.id = ? AND l.country_code = ? AND l.deleted_at IS NULL',
      ).bind(targetId, country).first<Record<string, unknown>>();
      if (!isPlainObj(row) || row.id !== targetId) return null;
      raw = { kind: 'listing', target_id: targetId,
        listing_id: targetId, listing_title: row.title,
        title: row.title, text: row.description,
        author_id: row.seller_id, author_name: row.author_name,
        status: row.status, price_minor: row.price_minor,
        currency_code: row.currency_code, category_id: row.category_id,
        city_id: row.city_id, target_created_at: row.created_at };
    } else if (targetType === 'user') {
      const row = await db.prepare(
        'SELECT id, display_name, status, created_at FROM users ' +
        'WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
      ).bind(targetId, country).first<Record<string, unknown>>();
      if (!isPlainObj(row) || row.id !== targetId) return null;
      raw = { kind: 'user', target_id: targetId, author_id: targetId,
        author_name: row.display_name, title: row.display_name,
        status: row.status, target_created_at: row.created_at };
    } else if (targetType === 'comment') {
      const row = await db.prepare(
        'SELECT c.id, c.listing_id, c.author_id, c.body, c.status, ' +
        'c.created_at, u.display_name AS author_name, ' +
        'l.title AS listing_title FROM listing_comments c ' +
        'LEFT JOIN users u ON u.id = c.author_id ' +
        'AND u.country_code = c.country_code ' +
        'LEFT JOIN listings l ON l.id = c.listing_id ' +
        'AND l.country_code = c.country_code ' +
        'WHERE c.id = ? AND c.country_code = ? AND c.deleted_at IS NULL',
      ).bind(targetId, country).first<Record<string, unknown>>();
      if (!isPlainObj(row) || row.id !== targetId) return null;
      raw = { kind: 'comment', target_id: targetId, text: row.body,
        listing_id: row.listing_id, listing_title: row.listing_title,
        author_id: row.author_id, author_name: row.author_name,
        status: row.status, target_created_at: row.created_at };
    } else if (targetType === 'question') {
      const row = await db.prepare(
        'SELECT q.id, q.listing_id, q.asker_id, q.question, q.answer, ' +
        'q.status, q.created_at, l.seller_id, l.title AS listing_title ' +
        'FROM listing_questions q ' +
        'LEFT JOIN listings l ON l.id = q.listing_id ' +
        'AND l.country_code = q.country_code ' +
        'WHERE q.id = ? AND q.country_code = ?',
      ).bind(targetId, country).first<Record<string, unknown>>();
      if (!isPlainObj(row) || row.id !== targetId) return null;
      const answer = subTarget === 'answer';
      raw = { kind: answer ? 'answer' : 'question', target_id: targetId,
        question: row.question, answer: row.answer,
        text: answer ? row.answer : row.question,
        listing_id: row.listing_id, listing_title: row.listing_title,
        author_id: answer ? row.seller_id : row.asker_id,
        status: row.status, target_created_at: row.created_at };
    }
    return raw ? reportContextJson(raw, now) : null;
  } catch { return null; }
}

async function selectReportRow(
  db: D1Database, reporterId: string, targetType: string, targetId: string,
  country: string,
): Promise<ReportRow | null> {
  const base = 'SELECT id, target_type, target_id, reason, details, status, ' +
    'severity, sla_due_at, created_at';
  const tail = ' FROM reports WHERE reporter_id = ? AND target_type = ? ' +
    'AND target_id = ? AND country_code = ?';
  try {
    return await db.prepare(`${base}, context_snapshot_json${tail}`)
      .bind(reporterId, targetType, targetId, country).first<ReportRow>();
  } catch {
    return db.prepare(base + tail)
      .bind(reporterId, targetType, targetId, country).first<ReportRow>();
  }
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
  const existing = await selectReportRow(
    actor.db, actor.user.id, targetType, targetId, country);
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
  const contextJson = await captureReportContext(
    actor.db, country, actor.user.id, targetType, targetId, subTarget, now);
  let inserted: unknown;
  try {
    inserted = await actor.db.prepare(
      'INSERT OR IGNORE INTO reports (id, country_code, reporter_id, target_type, ' +
      'target_id, reason, details, status, severity, sla_due_at, created_at, ' +
      'updated_at, context_snapshot_json) ' +
      "VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)",
    ).bind(id, country, actor.user.id, targetType, targetId, reason, details,
      severity, now + slaMs(severity), now, now, contextJson).run();
  } catch (err) {
    if (!/no such column|has no column/i.test(String(err))) throw err;
    inserted = await actor.db.prepare(
      'INSERT OR IGNORE INTO reports (id, country_code, reporter_id, target_type, ' +
      'target_id, reason, details, status, severity, sla_due_at, created_at, updated_at) ' +
      "VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)",
    ).bind(id, country, actor.user.id, targetType, targetId, reason, details,
      severity, now + slaMs(severity), now, now).run();
  }
  const row = await selectReportRow(
    actor.db, actor.user.id, targetType, targetId, country);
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
      'sla_due_at, created_at, outcome_code, context_snapshot_json FROM reports ' +
      'WHERE reporter_id = ? AND country_code = ? ' +
      'ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?',
    ).bind(actor.user.id, country, page.limit, page.offset).all<ReportRow>()).results;
  } catch {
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
  // Rejected/hidden AND admin-removed (deleted, not yet purged)
  // listings are appealable: the listing_removed notification
  // routes here, so a removed listing must have a real appeal.
  // purged_at arrives with migration 0062; pre-0062 DBs fall back
  // to the unfiltered read rather than breaking every appeal.
  let listing: { id: string; status: string } | null = null;
  try {
    listing = await actor.db.prepare(
      'SELECT id, status FROM listings WHERE id = ? AND seller_id = ? ' +
      'AND country_code = ? AND purged_at IS NULL',
    ).bind(listingId, actor.user.id, country)
      .first<{ id: string; status: string }>();
  } catch {
    listing = await actor.db.prepare(
      'SELECT id, status FROM listings WHERE id = ? AND seller_id = ? ' +
      'AND country_code = ?',
    ).bind(listingId, actor.user.id, country)
      .first<{ id: string; status: string }>();
  }
  if (!isPlainObj(listing) || listing.id !== listingId ||
      !boundedStr(listing.status, 32) || !STATUS_RE.test(listing.status)) {
    return notFound('listing');
  }
  if (!['rejected', 'hidden', 'deleted'].includes(listing.status)) {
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
  // Count only vouches to live, unblocked targets -- the same rows
  // that can surface as a trust signal. A vouch to a since-banned,
  // deleted or blocked user is invisible and (for a deleted target)
  // could not even be withdrawn, so counting it filled the cap
  // forever. Existing-row lookup is country-scoped like every
  // other vouch query: a row from before a country transfer must
  // not masquerade as this country's vouch.
  const given = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM trust_vouches v ' +
    'JOIN users u ON u.id = v.vouched_id ' +
    'AND u.country_code = v.country_code ' +
    "AND u.status = 'active' AND u.deleted_at IS NULL " +
    'WHERE v.country_code = ? AND v.voucher_id = ? ' +
    'AND NOT EXISTS (SELECT 1 FROM blocks b ' +
    'WHERE b.country_code = v.country_code ' +
    'AND ((b.blocker_id = v.voucher_id AND b.blocked_id = v.vouched_id) ' +
    'OR (b.blocker_id = v.vouched_id AND b.blocked_id = v.voucher_id)))',
  ).bind(country, actor.user.id).first<{ n: number }>();
  const existing = await actor.db.prepare(
    'SELECT 1 AS x FROM trust_vouches WHERE voucher_id = ? ' +
    'AND vouched_id = ? AND country_code = ?',
  ).bind(actor.user.id, targetId, country).first<{ x: number }>();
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
  // Withdrawing your own vouch must work even after the target was
  // deleted/banned: the old existence check made those rows
  // unremovable while they still counted against the vouch cap.
  // The delete is scoped to the actor's own row in their country,
  // so no target lookup is needed (removed:false when none).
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
  // Atomic cap: the count predicates are re-checked inside the
  // INSERT, so concurrent guest posts that all passed the read-side
  // check above cannot all mint rows past the 5/hour IP+email caps
  // (the OTP/contact race class). A race loser gets the same 429.
  const contactInserted = await db.prepare(
    'INSERT INTO contact_messages (id, country_code, user_id, name, email, ' +
    'email_hash, subject, category, message, status, ip_hash, created_at, updated_at) ' +
    "SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ? " +
    'WHERE (SELECT COUNT(*) FROM contact_messages ' +
    'WHERE ip_hash = ? AND created_at >= ?) < 5 ' +
    'AND (SELECT COUNT(*) FROM contact_messages ' +
    'WHERE email_hash = ? AND created_at >= ?) < 5',
  ).bind(id, country, actor?.user.id ?? null, name, email, emailHash, subject,
    category, message, ip, now, now, ip, now - 3600_000,
    emailHash, now - 3600_000).run();
  if (changesOf(contactInserted) === 0) {
    return errorJson(429, 'contact_rate_limited', 'contact_rate_limited');
  }
  return jsonNoStore({ success: true, id, country_code: country, status: 'open' });
}

// --- Support tickets (auth, owner-scoped) ----------------------------------------

const TICKET_CATEGORIES = new Set([
  'general', 'account', 'listing', 'chat', 'safety', 'technical', 'other',
]);
const TICKET_PRIORITIES = new Set(['low', 'normal', 'high']);
// S13 unified support contract (Workers + Python + Web + Mobile):
// categories general/account/listing/chat/safety/technical/other
// (NO payment category — the platform has no payments), priorities
// low/normal/high ('urgent' from legacy clients is stored as 'high'),
// statuses open/waiting_user/waiting_support/closed (resolved =
// closed with resolved_at set). SLA clocks by priority, free for
// everyone; escalation is by breach/level, never paid.
export const SUPPORT_SLA_MS: Record<string, { first: number; resolution: number }> = {
  high: { first: 4 * 3600_000, resolution: 24 * 3600_000 },
  normal: { first: 24 * 3600_000, resolution: 72 * 3600_000 },
  low: { first: 48 * 3600_000, resolution: 120 * 3600_000 },
};
export const SUPPORT_CATEGORIES = [...TICKET_CATEGORIES];
export const SUPPORT_STATUSES = ['open', 'waiting_user', 'waiting_support', 'closed'];

interface TicketRow {
  id: string; country_code: string; user_id: string; listing_id: string | null;
  subject: string; category: string; priority: string; status: string;
  created_at: number; updated_at: number;
  assigned_to?: string | null; first_response_due_at?: number | null;
  resolution_due_at?: number | null; first_responded_at?: number | null;
  resolved_at?: number | null; escalated_at?: number | null;
  escalation_level?: number | null; internal_note?: string | null;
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
async function ticketAttachments(
  db: D1Database, ticket: TicketRow,
): Promise<Record<string, unknown>[]> {
  try {
    const { results } = await db.prepare(
      'SELECT a.id, a.message_id, a.uploader_id, a.media_id, a.file_name, ' +
      'a.created_at, m.kind, m.mime_type, m.size_bytes ' +
      'FROM support_ticket_attachments a ' +
      'JOIN media_assets m ON m.id = a.media_id ' +
      'WHERE a.ticket_id = ? AND a.country_code = ? ' +
      'ORDER BY a.created_at ASC, a.id ASC LIMIT 50',
    ).bind(ticket.id, ticket.country_code).all<Record<string, unknown>>();
    return safeRows<Record<string, unknown>>(results, 50)
      .filter((a) => isPlainObj(a) && cleanId(a.id) !== null &&
        cleanId(a.media_id) !== null && boundedStr(a.file_name, 180) &&
        tsOk(a.created_at))
      .map((a) => ({
        id: a.id, message_id: cleanId(a.message_id), media_id: a.media_id,
        uploader_id: cleanId(a.uploader_id),
        file_name: stripInvisible(a.file_name as string),
        kind: boundedStr(a.kind, 32) ? a.kind : null,
        mime_type: boundedStr(a.mime_type, 100) ? a.mime_type : null,
        size_bytes: countField(a.size_bytes),
        created_at: iso(a.created_at as number),
        download_path: `/support/tickets/${ticket.id}/attachments/${a.id}`,
      }));
  } catch { return []; /* pre-0058 schema in legacy unit fixtures */ }
}

async function ticketView(
  db: D1Database, ticket: TicketRow, opts: { admin?: boolean } = {},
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
  const now = Date.now();
  const sla = SUPPORT_SLA_MS[ticket.priority] ?? SUPPORT_SLA_MS.normal!;
  const firstDue = tsOk(ticket.first_response_due_at)
    ? ticket.first_response_due_at : ticket.created_at + sla.first;
  const resolutionDue = tsOk(ticket.resolution_due_at)
    ? ticket.resolution_due_at : ticket.created_at + sla.resolution;
  const open = ticket.status !== 'closed';
  return {
    id: ticket.id, country_code: ticket.country_code, user_id: ticket.user_id,
    listing_id: ticket.listing_id, subject: stripInvisible(ticket.subject),
    category: ticket.category, priority: ticket.priority, status: ticket.status,
    message: messages[0]?.message ?? '', messages,
    attachments: await ticketAttachments(db, ticket),
    assigned_to: cleanId(ticket.assigned_to),
    escalation_level: typeof ticket.escalation_level === 'number' &&
      Number.isInteger(ticket.escalation_level)
      ? Math.min(3, Math.max(0, ticket.escalation_level)) : 0,
    escalated_at: tsOk(ticket.escalated_at) ? iso(ticket.escalated_at) : null,
    first_responded_at: tsOk(ticket.first_responded_at)
      ? iso(ticket.first_responded_at) : null,
    resolved_at: tsOk(ticket.resolved_at) ? iso(ticket.resolved_at) : null,
    sla: {
      first_response_due_at: iso(firstDue),
      resolution_due_at: iso(resolutionDue),
      first_response_breached: open && !tsOk(ticket.first_responded_at) &&
        now > firstDue,
      resolution_breached: open && now > resolutionDue,
    },
    ...(opts.admin ? {
      internal_note: typeof ticket.internal_note === 'string'
        ? stripInvisible(ticket.internal_note).slice(0, 2000) : null,
    } : {}),
    deep_link: `/support/${ticket.id}`,
    created_at: iso(ticket.created_at), updated_at: iso(ticket.updated_at),
  };
}

const TICKET_COLUMNS = '*';

// --- S13 support helpers -------------------------------------------------------

/** Best-effort notification through phase6 (inbox + push + opt-in
 *  email, prefs/mutes/quiet/caps honored there). Dynamic import keeps
 *  the module graph acyclic, same pattern as offers/trade hooks. */
async function notifySupport(
  env: Env, db: D1Database, userId: string, country: string,
  kind: string, deepLink: string, params: Record<string, unknown>,
  dedupeKey: string,
): Promise<void> {
  try {
    const { notifyUser } = await import('./phase6-notifications.ts');
    await notifyUser(env, db, {
      userId, country, kind, category: 'support', deepLink,
      params, dedupeKey, priority: 'high',
    });
  } catch { /* notification must never break the ticket action */ }
}

async function notifySupportAdmins(
  env: Env, db: D1Database, country: string, kind: string,
  ticket: TicketRow, dedupeSuffix: string,
): Promise<void> {
  try {
    const { results } = await db.prepare(
      "SELECT id FROM users WHERE country_code = ? AND role = 'admin' " +
      "AND status = 'active' AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 50",
    ).bind(country).all<{ id: string }>();
    for (const row of safeRows<{ id: string }>(results, 50)) {
      if (!isPlainObj(row) || cleanId(row.id) === null) continue;
      await notifySupport(env, db, row.id, country, kind,
        `/admin?tab=support&ticket=${encodeURIComponent(ticket.id)}`,
        { ticket_id: ticket.id, subject: ticket.subject },
        `${kind}:${ticket.id}:${dedupeSuffix}:${row.id}`);
    }
  } catch { /* best-effort */ }
}

/** Validate + link attachment media ids (ready, private 'chat' scope,
 *  owned by the uploader, same country). Returns error field or null. */
async function attachTicketMedia(
  db: D1Database, country: string, ticketId: string,
  messageId: string | null, uploaderId: string, raw: unknown,
  dryRun = false,
): Promise<string | null> {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length > 5) return 'attachments';
  const ids: string[] = [];
  for (const item of raw) {
    const rec = isPlainObj(item) ? item : null;
    const mediaId = cleanId(rec ? rec.media_id : item);
    if (mediaId === null || ids.includes(mediaId)) return 'attachments';
    ids.push(mediaId);
    const fileName = rec && typeof rec.file_name === 'string'
      ? stripInvisible(rec.file_name).slice(0, 180) : '';
    const media = await db.prepare(
      'SELECT id, owner_id, country_code, status, scope FROM media_assets WHERE id = ?',
    ).bind(mediaId).first<Record<string, unknown>>().catch(() => null);
    if (!isPlainObj(media) || media.id !== mediaId ||
        media.owner_id !== uploaderId || media.country_code !== country ||
        media.status !== 'ready' || media.scope !== 'chat') {
      return 'attachments';
    }
    if (dryRun) continue;
    const inserted = await db.prepare(
      'INSERT OR IGNORE INTO support_ticket_attachments ' +
      '(id, country_code, ticket_id, message_id, uploader_id, media_id, file_name, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(crypto.randomUUID(), country, ticketId, messageId,
      uploaderId, mediaId, fileName, Date.now()).run().catch(() => null);
    if (inserted === null) return 'attachments';
  }
  return null;
}

/** Admin actor for support/ban-appeal queues: admin role in the
 *  account country only (S07 MFA downgrade already applied in
 *  loadActor: a non-MFA admin session arrives as role 'user'). */
async function requireSupportAdmin(
  request: Request, env: Env, pathname: string,
): Promise<Actor | { error: Response }> {
  const actor = await requireActor(request, env, 'admin', pathname);
  if (!isActor(actor)) return actor;
  if (actor.user.role !== 'admin') {
    return { error: errorJson(403, 'admin_required', 'admin_required') };
  }
  return actor;
}

async function anyTicket(
  db: D1Database, ticketId: string, country: string,
): Promise<TicketRow | null> {
  const row = await db.prepare(
    `SELECT ${TICKET_COLUMNS} FROM support_tickets WHERE id = ? AND country_code = ?`,
  ).bind(ticketId, country).first<TicketRow>();
  return ticketSane(row) && row.id === ticketId &&
    row.country_code === country ? row : null;
}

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
  const priorityRaw = body.priority === undefined || body.priority === null
    ? 'normal' : body.priority;
  const priority = priorityRaw === 'urgent' ? 'high' : priorityRaw;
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
  if (await attachTicketMedia(actor.db, country, 'pending', null,
      actor.user.id, body.attachments, true) !== null) {
    return invalid('attachments');
  }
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
    const firstMessageId = crypto.randomUUID();
    await actor.db.prepare(
      'INSERT INTO support_ticket_messages (id, country_code, ticket_id, author_id, ' +
      "author_role, message, created_at) VALUES (?, ?, ?, ?, 'user', ?, ?)",
    ).bind(firstMessageId, country, ticket.id, actor.user.id, message, now).run();
    const sla = SUPPORT_SLA_MS[priority] ?? SUPPORT_SLA_MS.normal!;
    try {
      await actor.db.prepare(
        'UPDATE support_tickets SET first_response_due_at = ?, ' +
        'resolution_due_at = ? WHERE id = ? AND country_code = ?',
      ).bind(now + sla.first, now + sla.resolution, ticket.id, country).run();
    } catch { /* pre-0058 schema: SLA derived in ticketView */ }
    await attachTicketMedia(actor.db, country, ticket.id, firstMessageId,
      actor.user.id, body.attachments);
    await notifySupportAdmins(env, actor.db, country,
      'support_ticket_new', ticket, 'created');
    await audit(actor.db, country, actor.user.id, 'support.ticket_create',
      'support_ticket', ticket.id, { category, priority });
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
  if (await attachTicketMedia(actor.db, actor.user.country_code,
      ticketId, null, actor.user.id, body.attachments, true) !== null) {
    return invalid('attachments');
  }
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
  await attachTicketMedia(actor.db, actor.user.country_code, ticketId,
    id, actor.user.id, body.attachments);
  if (cleanId(ticket.assigned_to)) {
    await notifySupport(env, actor.db, ticket.assigned_to as string,
      actor.user.country_code, 'support_user_reply',
      `/admin?tab=support&ticket=${encodeURIComponent(ticketId)}`,
      { ticket_id: ticketId, subject: ticket.subject },
      `support_user_reply:${id}`);
  } else {
    await notifySupportAdmins(env, actor.db, actor.user.country_code,
      'support_user_reply', ticket, id);
  }
  return jsonNoStore({
    success: true, ticket_id: ticketId, status: 'waiting_support',
    message: {
      id, author_id: actor.user.id, author_role: 'user', message,
      created_at: iso(now),
    },
  });
}

// --- S13 owner close/reopen + attachment download ------------------------------

async function handleTicketCloseReopen(
  request: Request, env: Env, url: URL, ticketId: string, close: boolean,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    `/api/support/tickets/${ticketId}/${close ? 'close' : 'reopen'}`);
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, ...countryRaws(null, url));
  if (guard) return guard;
  const ticket = await ownTicket(actor, ticketId);
  if (!ticket) return notFound('ticket');
  const now = Date.now();
  if (close) {
    if (ticket.status === 'closed') {
      return jsonNoStore({ success: true, ticket_id: ticketId,
        status: 'closed', already_closed: true });
    }
    try {
      await actor.db.prepare(
        "UPDATE support_tickets SET status = 'closed', " +
        'resolved_at = COALESCE(resolved_at, ?), updated_at = ? ' +
        'WHERE id = ? AND country_code = ?',
      ).bind(now, now, ticketId, actor.user.country_code).run();
    } catch {
      await actor.db.prepare(
        "UPDATE support_tickets SET status = 'closed', updated_at = ? " +
        'WHERE id = ? AND country_code = ?',
      ).bind(now, ticketId, actor.user.country_code).run();
    }
    return jsonNoStore({ success: true, ticket_id: ticketId, status: 'closed' });
  }
  if (ticket.status !== 'closed') {
    return jsonNoStore({ success: true, ticket_id: ticketId,
      status: ticket.status, already_open: true });
  }
  // Reopen restarts the resolution clock from now (first-response
  // history is kept); a ticket closed >30d ago stays closed.
  if (tsOk(ticket.resolved_at) && now - ticket.resolved_at > 30 * 86400_000) {
    return errorJson(409, 'ticket_reopen_window_closed',
      'ticket_reopen_window_closed');
  }
  const sla = SUPPORT_SLA_MS[ticket.priority] ?? SUPPORT_SLA_MS.normal!;
  try {
    await actor.db.prepare(
      "UPDATE support_tickets SET status = 'waiting_support', " +
      'resolved_at = NULL, resolution_due_at = ?, updated_at = ? ' +
      'WHERE id = ? AND country_code = ?',
    ).bind(now + sla.resolution, now, ticketId, actor.user.country_code).run();
  } catch {
    await actor.db.prepare(
      "UPDATE support_tickets SET status = 'waiting_support', updated_at = ? " +
      'WHERE id = ? AND country_code = ?',
    ).bind(now, ticketId, actor.user.country_code).run();
  }
  await notifySupportAdmins(env, actor.db, actor.user.country_code,
    'support_user_reply', ticket, `reopen:${now}`);
  return jsonNoStore({ success: true, ticket_id: ticketId,
    status: 'waiting_support' });
}

async function handleTicketAttachment(
  request: Request, env: Env, _url: URL, ticketId: string,
  attachmentId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal',
    `/api/support/tickets/${ticketId}/attachments/${attachmentId}`);
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  const ticket = actor.user.role === 'admin'
    ? await anyTicket(actor.db, ticketId, country)
    : await ownTicket(actor, ticketId);
  if (!ticket) return notFound('ticket');
  const row = await actor.db.prepare(
    'SELECT a.id, a.media_id, a.file_name, m.r2_key, m.mime_type, ' +
    'm.size_bytes, m.kind FROM support_ticket_attachments a ' +
    'JOIN media_assets m ON m.id = a.media_id ' +
    'WHERE a.id = ? AND a.ticket_id = ? AND a.country_code = ? ' +
    "AND m.status = 'ready'",
  ).bind(attachmentId, ticketId, country).first<Record<string, unknown>>()
    .catch(() => null);
  if (!isPlainObj(row) || row.id !== attachmentId ||
      cleanId(row.media_id) === null || typeof row.r2_key !== 'string' ||
      !/^[a-z]{2}\/media\/chat\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(row.r2_key)) {
    return notFound('attachment');
  }
  const base = typeof env.R2_PUBLIC_BASE_URL === 'string'
    ? env.R2_PUBLIC_BASE_URL.replace(/\/+$/, '') : '';
  if (!base.startsWith('https://')) {
    return errorJson(503, 'media_not_configured', 'media_not_configured');
  }
  return jsonNoStore({
    id: row.id, media_id: row.media_id,
    file_name: boundedStr(row.file_name, 180)
      ? stripInvisible(row.file_name) : '',
    kind: boundedStr(row.kind, 32) ? row.kind : null,
    mime_type: boundedStr(row.mime_type, 100) ? row.mime_type : null,
    size_bytes: countField(row.size_bytes),
    url: `${base}/${row.r2_key}`,
  });
}

// --- S13 admin support queue ----------------------------------------------------

async function handleAdminListTickets(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireSupportAdmin(request, env,
    '/api/admin/support/tickets');
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, ...countryRaws(null, url));
  if (guard) return guard;
  const country = actor.user.country_code;
  const page = paging(url);
  if ('error' in page) return page.error;
  const q = (name: string): string | null => {
    const v = url.searchParams.get(name);
    return v === null || v.trim() === '' ? null : v.trim();
  };
  const status = q('status'); const category = q('category');
  const priority = q('priority'); const assignee = q('assigned_to');
  const search = q('q');
  if (status !== null && !SUPPORT_STATUSES.includes(status)) {
    return invalid('status');
  }
  if (category !== null && !TICKET_CATEGORIES.has(category)) {
    return invalid('category');
  }
  if (priority !== null && !TICKET_PRIORITIES.has(priority)) {
    return invalid('priority');
  }
  if (assignee !== null && assignee !== 'unassigned' &&
      cleanId(assignee) === null) return invalid('assigned_to');
  if (search !== null && (search.length > 100 || CTRL_RE.test(search))) {
    return invalid('q');
  }
  const where: string[] = ['t.country_code = ?'];
  const binds: unknown[] = [country];
  if (status) { where.push('t.status = ?'); binds.push(status); }
  if (category) { where.push('t.category = ?'); binds.push(category); }
  if (priority) { where.push('t.priority = ?'); binds.push(priority); }
  if (assignee === 'unassigned') where.push('t.assigned_to IS NULL');
  else if (assignee) { where.push('t.assigned_to = ?'); binds.push(assignee); }
  if (search) {
    const like = `%${search.replace(/[%_\\]/g, '\\$&')}%`;
    where.push("(t.subject LIKE ? ESCAPE '\\' OR t.id LIKE ? ESCAPE '\\' " +
      "OR t.user_id LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM " +
      'support_ticket_messages m WHERE m.ticket_id = t.id AND ' +
      "m.country_code = t.country_code AND m.message LIKE ? ESCAPE '\\'))");
    binds.push(like, like, like, like);
  }
  const overdueOnly = ['1', 'true'].includes(q('overdue') ?? '');
  if (overdueOnly) {
    where.push("t.status <> 'closed' AND (" +
      '(t.first_responded_at IS NULL AND t.first_response_due_at IS NOT NULL ' +
      'AND t.first_response_due_at < ?) OR ' +
      '(t.resolution_due_at IS NOT NULL AND t.resolution_due_at < ?))');
    binds.push(Date.now(), Date.now());
  }
  const { results } = await actor.db.prepare(
    `SELECT t.* FROM support_tickets t WHERE ${where.join(' AND ')} ` +
    'ORDER BY CASE t.priority WHEN \'high\' THEN 0 WHEN \'normal\' THEN 1 ' +
    'ELSE 2 END, t.updated_at DESC, t.id DESC LIMIT ? OFFSET ?',
  ).bind(...binds, page.limit, page.offset).all<TicketRow>();
  const items = await Promise.all(safeRows<TicketRow>(results, page.limit)
    .filter((t) => ticketSane(t) && t.country_code === country)
    .map((t) => ticketView(actor.db, t, { admin: true })));
  const counts = await actor.db.prepare(
    'SELECT status, COUNT(*) AS n FROM support_tickets ' +
    'WHERE country_code = ? GROUP BY status',
  ).bind(country).all<{ status: string; n: number }>().catch(() => ({ results: [] }));
  const byStatus: Record<string, number> = {};
  for (const row of safeRows<{ status: string; n: number }>(counts.results, 10)) {
    if (isPlainObj(row) && SUPPORT_STATUSES.includes(row.status)) {
      byStatus[row.status] = countDisplay(row.n);
    }
  }
  await audit(actor.db, country, actor.user.id, 'support.admin_list',
    'support_ticket', country, { count: items.length, search: Boolean(search) });
  return jsonNoStore({ country_code: country, items, counts: byStatus,
    limit: page.limit, offset: page.offset });
}

async function handleAdminGetTicket(
  request: Request, env: Env, ticketId: string, url: URL,
): Promise<Response> {
  const actor = await requireSupportAdmin(request, env,
    `/api/admin/support/tickets/${ticketId}`);
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, ...countryRaws(null, url));
  if (guard) return guard;
  const ticket = await anyTicket(actor.db, ticketId, actor.user.country_code);
  if (!ticket) return notFound('ticket');
  return jsonNoStore(await ticketView(actor.db, ticket, { admin: true }));
}

async function handleAdminReplyTicket(
  request: Request, env: Env, ticketId: string, url: URL,
): Promise<Response> {
  const actor = await requireSupportAdmin(request, env,
    `/api/admin/support/tickets/${ticketId}/replies`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, ...countryRaws(body, url));
  if (guard) return guard;
  const message = strField(body, 'message', 4000, 1);
  if (message === null) return invalid('message');
  const country = actor.user.country_code;
  const ticket = await anyTicket(actor.db, ticketId, country);
  if (!ticket) return notFound('ticket');
  if (ticket.status === 'closed') {
    return errorJson(409, 'ticket_closed', 'ticket_closed');
  }
  if (await attachTicketMedia(actor.db, country, ticketId, null,
      actor.user.id, body.attachments, true) !== null) {
    return invalid('attachments');
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  const inserted = await actor.db.prepare(
    'INSERT INTO support_ticket_messages (id, country_code, ticket_id, author_id, ' +
    "author_role, message, created_at) VALUES (?, ?, ?, ?, 'support', ?, ?)",
  ).bind(id, country, ticketId, actor.user.id, message, now).run();
  if (changesOf(inserted) === 0) return internalError();
  await actor.db.prepare(
    "UPDATE support_tickets SET status = 'waiting_user', updated_at = ?, " +
    'first_responded_at = COALESCE(first_responded_at, ?), ' +
    'assigned_to = COALESCE(assigned_to, ?) ' +
    'WHERE id = ? AND country_code = ?',
  ).bind(now, now, actor.user.id, ticketId, country).run()
    .catch(async () => actor.db.prepare(
      "UPDATE support_tickets SET status = 'waiting_user', updated_at = ? " +
      'WHERE id = ? AND country_code = ?',
    ).bind(now, ticketId, country).run());
  await attachTicketMedia(actor.db, country, ticketId, id,
    actor.user.id, body.attachments);
  await audit(actor.db, country, actor.user.id, 'support.admin_reply',
    'support_ticket', ticketId, { owner_id: ticket.user_id });
  // The owner learns support answered, deep-linked to THIS ticket.
  await notifySupport(env, actor.db, ticket.user_id, country,
    'support_reply', `/support/${encodeURIComponent(ticketId)}`,
    { ticket_id: ticketId, subject: ticket.subject, text: message.slice(0, 120) },
    `support_reply:${id}`);
  return jsonNoStore({
    success: true, ticket_id: ticketId, status: 'waiting_user',
    message: { id, author_id: actor.user.id, author_role: 'support',
      message, created_at: iso(now) },
  });
}

async function handleAdminPatchTicket(
  request: Request, env: Env, ticketId: string, url: URL,
): Promise<Response> {
  const actor = await requireSupportAdmin(request, env,
    `/api/admin/support/tickets/${ticketId}`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, ...countryRaws(body, url));
  if (guard) return guard;
  const country = actor.user.country_code;
  const ticket = await anyTicket(actor.db, ticketId, country);
  if (!ticket) return notFound('ticket');
  const sets: string[] = []; const binds: unknown[] = [];
  const now = Date.now();
  let newAssignee: string | null = null;
  if (body.assigned_to !== undefined) {
    if (body.assigned_to === null || body.assigned_to === '') {
      sets.push('assigned_to = NULL');
    } else {
      const assigneeId = cleanId(body.assigned_to);
      if (assigneeId === null) return invalid('assigned_to');
      const assignee = await actor.db.prepare(
        "SELECT id, role, status, country_code FROM users WHERE id = ?",
      ).bind(assigneeId).first<Record<string, unknown>>();
      if (!isPlainObj(assignee) || assignee.id !== assigneeId ||
          assignee.role !== 'admin' || assignee.status !== 'active' ||
          assignee.country_code !== country) return invalid('assigned_to');
      sets.push('assigned_to = ?'); binds.push(assigneeId);
      newAssignee = assigneeId;
    }
  }
  if (body.priority !== undefined) {
    const priority = body.priority === 'urgent' ? 'high' : body.priority;
    if (typeof priority !== 'string' || !TICKET_PRIORITIES.has(priority)) {
      return invalid('priority');
    }
    sets.push('priority = ?'); binds.push(priority);
    const sla = SUPPORT_SLA_MS[priority] ?? SUPPORT_SLA_MS.normal!;
    sets.push('first_response_due_at = ?', 'resolution_due_at = ?');
    binds.push(ticket.created_at + sla.first,
      ticket.created_at + sla.resolution);
  }
  if (body.category !== undefined) {
    if (typeof body.category !== 'string' ||
        !TICKET_CATEGORIES.has(body.category)) return invalid('category');
    sets.push('category = ?'); binds.push(body.category);
  }
  if (body.status !== undefined) {
    const status = body.status === 'resolved' ? 'closed' : body.status;
    if (typeof status !== 'string' || !SUPPORT_STATUSES.includes(status)) {
      return invalid('status');
    }
    sets.push('status = ?'); binds.push(status);
    if (status === 'closed') {
      sets.push('resolved_at = COALESCE(resolved_at, ?)'); binds.push(now);
    } else {
      sets.push('resolved_at = NULL');
    }
  }
  if (body.internal_note !== undefined) {
    if (body.internal_note !== null &&
        (typeof body.internal_note !== 'string' ||
         body.internal_note.length > 2000 || CTRL_RE.test(body.internal_note))) {
      return invalid('internal_note');
    }
    sets.push('internal_note = ?');
    binds.push(body.internal_note === null
      ? null : stripInvisible(body.internal_note));
  }
  if (sets.length === 0) return invalid('patch');
  sets.push('updated_at = ?'); binds.push(now, ticketId, country);
  const updated = await actor.db.prepare(
    `UPDATE support_tickets SET ${sets.join(', ')} WHERE id = ? AND country_code = ?`,
  ).bind(...binds).run().catch(() => null);
  if (updated === null || changesOf(updated) === 0) return internalError();
  await audit(actor.db, country, actor.user.id, 'support.admin_patch',
    'support_ticket', ticketId,
    { fields: sets.map((x) => x.split(' ')[0]) });
  if (newAssignee && newAssignee !== actor.user.id &&
      newAssignee !== ticket.assigned_to) {
    await notifySupport(env, actor.db, newAssignee, country,
      'support_ticket_assigned',
      `/admin?tab=support&ticket=${encodeURIComponent(ticketId)}`,
      { ticket_id: ticketId, subject: ticket.subject },
      `support_assigned:${ticketId}:${newAssignee}:${now}`);
  }
  const fresh = await anyTicket(actor.db, ticketId, country);
  if (!fresh) return internalError();
  return jsonNoStore(await ticketView(actor.db, fresh, { admin: true }));
}

async function escalateTicket(
  env: Env, db: D1Database, country: string, ticket: TicketRow,
  actorId: string | null,
): Promise<number> {
  const level = Math.min(3,
    (typeof ticket.escalation_level === 'number'
      ? ticket.escalation_level : 0) + 1);
  const now = Date.now();
  const priority = level >= 2 ? 'high' : ticket.priority;
  await db.prepare(
    'UPDATE support_tickets SET escalation_level = ?, escalated_at = ?, ' +
    'priority = ?, updated_at = ? WHERE id = ? AND country_code = ?',
  ).bind(level, now, priority, now, ticket.id, country).run();
  await audit(db, country, actorId, 'support.ticket_escalate',
    'support_ticket', ticket.id, { level });
  await notifySupportAdmins(env, db, country, 'support_ticket_escalated',
    { ...ticket, priority }, `level${level}:${now}`);
  return level;
}

async function handleAdminEscalateTicket(
  request: Request, env: Env, ticketId: string, url: URL,
): Promise<Response> {
  const actor = await requireSupportAdmin(request, env,
    `/api/admin/support/tickets/${ticketId}/escalate`);
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, ...countryRaws(null, url));
  if (guard) return guard;
  const ticket = await anyTicket(actor.db, ticketId, actor.user.country_code);
  if (!ticket) return notFound('ticket');
  if (ticket.status === 'closed') {
    return errorJson(409, 'ticket_closed', 'ticket_closed');
  }
  const level = await escalateTicket(env, actor.db,
    actor.user.country_code, ticket, actor.user.id);
  return jsonNoStore({ success: true, ticket_id: ticketId,
    escalation_level: level });
}

/** SLA sweep: escalate every open ticket past its first-response or
 *  resolution deadline that has not been escalated in the last 24h.
 *  Callable by admin or by cron secret (index cron wiring). */
export async function sweepSupportEscalations(
  env: Env, db: D1Database, country: string, now: number = Date.now(),
): Promise<{ escalated: number }> {
  let escalated = 0;
  try {
    const { results } = await db.prepare(
      'SELECT * FROM support_tickets WHERE country_code = ? ' +
      "AND status <> 'closed' AND escalation_level < 3 AND (" +
      '(first_responded_at IS NULL AND first_response_due_at IS NOT NULL ' +
      'AND first_response_due_at < ?) OR ' +
      '(resolution_due_at IS NOT NULL AND resolution_due_at < ?)) AND ' +
      '(escalated_at IS NULL OR escalated_at < ?) ' +
      'ORDER BY created_at ASC LIMIT 50',
    ).bind(country, now, now, now - 86400_000).all<TicketRow>();
    for (const ticket of safeRows<TicketRow>(results, 50)) {
      if (!ticketSane(ticket) || ticket.country_code !== country) continue;
      await escalateTicket(env, db, country, ticket, null);
      escalated += 1;
    }
  } catch { /* pre-0058 schema: nothing to sweep */ }
  return { escalated };
}

async function handleAdminEscalateOverdue(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireSupportAdmin(request, env,
    '/api/admin/support/escalate-overdue');
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, ...countryRaws(null, url));
  if (guard) return guard;
  const result = await sweepSupportEscalations(env, actor.db,
    actor.user.country_code);
  return jsonNoStore({ success: true, ...result });
}

// --- S13 account-ban appeals ------------------------------------------------------
// A banned account cannot log in, so identity login issues a
// short-lived appeal-scoped token (type 'ban_appeal', rejected by
// every access-token route) after proving identity. That token, or a
// still-valid session, may file/read exactly one pending appeal.

interface AppealActor { user: UserRow; db: D1Database }

async function loadAppealActor(
  request: Request, env: Env,
): Promise<AppealActor | { error: Response }> {
  const token = bearerToken(request.headers.get('authorization'));
  if (!token) {
    return { error: jsonNoStore(safeAuthBody('personal',
      '/api/account/ban-appeal'), 401) };
  }
  const key = (env as unknown as Record<string, unknown>)
    .SESSION_SIGNING_KEY;
  if (typeof key !== 'string' || key.length < 16) {
    return { error: errorJson(503, 'provider_not_configured',
      'provider_not_configured') };
  }
  let claims: Record<string, unknown> | null = null;
  for (const expectedType of ['ban_appeal', 'access']) {
    const verdict = await verifySessionJwt(token, key,
      { nowMs: Date.now(), expectedType }).catch(() => null);
    if (verdict && verdict.ok && isPlainObj(verdict.claims)) {
      claims = verdict.claims as Record<string, unknown>;
      break;
    }
  }
  const sub = claims ? cleanId(claims.sub) : null;
  if (sub === null) {
    return { error: jsonNoStore(safeAuthBody('personal',
      '/api/account/ban-appeal'), 401) };
  }
  const claimsCountry = typeof claims?.country === 'string' &&
    safeSupported(claims.country) ? claims.country : null;
  const db = claimsCountry ? safeDb(env, claimsCountry) : undefined;
  if (!db) return { error: dbNotConfigured() };
  const user = await db.prepare(
    'SELECT id, country_code, display_name, status, role, email_verified_at, ' +
    'phone_verified_at, created_at, deleted_at FROM users WHERE id = ?',
  ).bind(sub).first<UserRow>();
  if (!isPlainObj(user) || user.id !== sub || user.deleted_at !== null ||
      user.country_code !== claimsCountry ||
      !['banned', 'suspended', 'active'].includes(user.status)) {
    return { error: jsonNoStore(safeAuthBody('personal',
      '/api/account/ban-appeal'), 401) };
  }
  return { user, db };
}

function appealView(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row.id, country_code: row.country_code, user_id: row.user_id,
    reason: typeof row.reason === 'string'
      ? stripInvisible(row.reason) : '',
    status: row.status,
    decision_note: typeof row.decision_note === 'string'
      ? stripInvisible(row.decision_note) : null,
    created_at: tsOk(row.created_at) ? iso(row.created_at) : null,
    decided_at: tsOk(row.decided_at) ? iso(row.decided_at) : null,
  };
}

async function handleBanAppeal(
  request: Request, env: Env, _url: URL,
): Promise<Response> {
  const actor = await loadAppealActor(request, env);
  if ('error' in actor) return actor.error;
  const { user, db } = actor;
  const country = user.country_code;
  if (request.method === 'GET') {
    const { results } = await db.prepare(
      'SELECT * FROM account_ban_appeals WHERE user_id = ? AND country_code = ? ' +
      'ORDER BY created_at DESC LIMIT 20',
    ).bind(user.id, country).all<Record<string, unknown>>()
      .catch(() => ({ results: [] }));
    return jsonNoStore({
      account_status: user.status,
      items: safeRows<Record<string, unknown>>(results, 20)
        .filter((r) => isPlainObj(r) && cleanId(r.id) !== null &&
          r.user_id === user.id && r.country_code === country)
        .map(appealView),
    });
  }
  if (user.status === 'active') {
    return errorJson(409, 'account_not_banned', 'account_not_banned');
  }
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const reason = strField(body, 'reason', 2000, 10);
  if (reason === null) return invalid('reason');
  const pending = await db.prepare(
    "SELECT id FROM account_ban_appeals WHERE user_id = ? AND status = 'pending'",
  ).bind(user.id).first<{ id: string }>().catch(() => null);
  if (isPlainObj(pending) && cleanId(pending.id) !== null) {
    return errorJson(409, 'appeal_already_pending', 'appeal_already_pending',
      { appeal_id: pending.id });
  }
  const recent = await db.prepare(
    'SELECT COUNT(*) AS n FROM account_ban_appeals WHERE user_id = ? AND created_at >= ?',
  ).bind(user.id, Date.now() - 30 * 86400_000).first<{ n: number }>()
    .catch(() => null);
  if (countLimit(recent) >= 3) {
    return errorJson(429, 'appeal_rate_limited', 'appeal_rate_limited');
  }
  const id = crypto.randomUUID();
  const now = Date.now();
  const inserted = await db.prepare(
    'INSERT INTO account_ban_appeals (id, country_code, user_id, reason, ' +
    "status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
  ).bind(id, country, user.id, reason, now).run().catch(() => null);
  if (inserted === null || changesOf(inserted) === 0) {
    return errorJson(409, 'appeal_already_pending', 'appeal_already_pending');
  }
  await audit(db, country, user.id, 'account.ban_appeal_create',
    'account_ban_appeal', id, {});
  try {
    const { results } = await db.prepare(
      "SELECT id FROM users WHERE country_code = ? AND role = 'admin' " +
      "AND status = 'active' AND deleted_at IS NULL LIMIT 50",
    ).bind(country).all<{ id: string }>();
    for (const row of safeRows<{ id: string }>(results, 50)) {
      if (!isPlainObj(row) || cleanId(row.id) === null) continue;
      await notifySupport(env, db, row.id, country,
        'account_ban_appeal_new',
        `/admin?tab=support&appeal=${encodeURIComponent(id)}`,
        { appeal_id: id }, `ban_appeal_new:${id}:${row.id}`);
    }
  } catch { /* best-effort */ }
  return jsonNoStore({ success: true, id, status: 'pending',
    account_status: user.status });
}

async function handleAdminBanAppeals(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireSupportAdmin(request, env,
    '/api/admin/ban-appeals');
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, ...countryRaws(null, url));
  if (guard) return guard;
  const country = actor.user.country_code;
  const status = url.searchParams.get('status')?.trim() || 'pending';
  if (!['pending', 'approved', 'rejected', 'all'].includes(status)) {
    return invalid('status');
  }
  const page = paging(url);
  if ('error' in page) return page.error;
  const { results } = await actor.db.prepare(
    'SELECT * FROM account_ban_appeals WHERE country_code = ? ' +
    (status === 'all' ? '' : 'AND status = ? ') +
    'ORDER BY created_at ASC LIMIT ? OFFSET ?',
  ).bind(...(status === 'all'
    ? [country, page.limit, page.offset]
    : [country, status, page.limit, page.offset]))
    .all<Record<string, unknown>>().catch(() => ({ results: [] }));
  const items = safeRows<Record<string, unknown>>(results, page.limit)
    .filter((r) => isPlainObj(r) && cleanId(r.id) !== null &&
      cleanId(r.user_id) !== null && r.country_code === country)
    .map(appealView);
  await audit(actor.db, country, actor.user.id, 'account.ban_appeals_list',
    'account_ban_appeal', country, { count: items.length, status });
  return jsonNoStore({ country_code: country, items,
    limit: page.limit, offset: page.offset });
}

async function handleAdminBanAppealDecision(
  request: Request, env: Env, appealId: string, url: URL,
): Promise<Response> {
  const actor = await requireSupportAdmin(request, env,
    `/api/admin/ban-appeals/${appealId}/decision`);
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, ...countryRaws(body, url));
  if (guard) return guard;
  const decision = body.decision;
  if (decision !== 'approved' && decision !== 'rejected') {
    return invalid('decision');
  }
  const note = body.decision_note === undefined || body.decision_note === null
    ? null : strField(body, 'decision_note', 1000);
  if (body.decision_note !== undefined && body.decision_note !== null &&
      note === null) return invalid('decision_note');
  const country = actor.user.country_code;
  const appeal = await actor.db.prepare(
    'SELECT * FROM account_ban_appeals WHERE id = ? AND country_code = ?',
  ).bind(appealId, country).first<Record<string, unknown>>()
    .catch(() => null);
  if (!isPlainObj(appeal) || appeal.id !== appealId ||
      cleanId(appeal.user_id) === null) return notFound('appeal');
  if (appeal.status !== 'pending') {
    return errorJson(409, 'appeal_already_decided', 'appeal_already_decided',
      { status: appeal.status });
  }
  const now = Date.now();
  const decided = await actor.db.prepare(
    'UPDATE account_ban_appeals SET status = ?, decided_by = ?, ' +
    'decision_note = ?, decided_at = ? WHERE id = ? AND country_code = ? ' +
    "AND status = 'pending'",
  ).bind(decision, actor.user.id, note, now, appealId, country).run();
  if (changesOf(decided) === 0) {
    return errorJson(409, 'appeal_already_decided', 'appeal_already_decided');
  }
  if (decision === 'approved') {
    await actor.db.prepare(
      "UPDATE users SET status = 'active', banned_reason = NULL, " +
      'banned_at = NULL, banned_by = NULL, updated_at = ? ' +
      "WHERE id = ? AND country_code = ? AND status IN ('banned', 'suspended')",
    ).bind(now, appeal.user_id, country).run().catch(async () =>
      actor.db.prepare(
        "UPDATE users SET status = 'active', updated_at = ? " +
        "WHERE id = ? AND country_code = ? AND status IN ('banned', 'suspended')",
      ).bind(now, appeal.user_id, country).run());
  }
  await audit(actor.db, country, actor.user.id, 'account.ban_appeal_decide',
    'account_ban_appeal', appealId,
    { decision, user_id: appeal.user_id });
  // Notify only when the account can receive it (approved = active
  // again); a rejected appellant reads the decision via the appeal
  // endpoint with a fresh appeal token from identity login.
  if (decision === 'approved') {
    await notifySupport(env, actor.db, appeal.user_id as string, country,
      'account_ban_appeal_decided', '/profile',
      { appeal_id: appealId, decision },
      `ban_appeal_decided:${appealId}`);
  }
  return jsonNoStore({ success: true, id: appealId, status: decision,
    user_id: appeal.user_id });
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
    max_price: minorToMajor(r.max_price_minor, r.country_code),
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
    maxPriceMinor = majorToMinor(body.max_price, country);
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
  // Atomic caps, same race class as contact above: IP 10/hour and
  // the account's 50 open entries are re-checked inside the INSERT
  // so concurrent creates cannot mint past either durable cap.
  const wlInserted = await db.prepare(
    'INSERT INTO waitlist_entries (id, country_code, user_id, email_hash, ' +
    'delete_token_hash, category, city, keywords_json, keywords_key, ' +
    "max_price_minor, status, ip_hash, created_at, updated_at) " +
    "SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ? " +
    'WHERE (SELECT COUNT(*) FROM waitlist_entries ' +
    'WHERE ip_hash = ? AND created_at >= ?) < 10 ' +
    'AND (? IS NULL OR (SELECT COUNT(*) FROM waitlist_entries ' +
    "WHERE country_code = ? AND user_id = ? AND status = 'open') < 50)",
  ).bind(id, country, actor?.user.id ?? null, emailHash,
    deleteToken === null ? null : await sha256Hex(deleteToken),
    category, city, JSON.stringify(keywords), keywordsKey, maxPriceMinor,
    ip, now, now, ip, now - 3600_000,
    actor?.user.id ?? null, country, actor?.user.id ?? null).run();
  if (changesOf(wlInserted) === 0) {
    return errorJson(429, 'waitlist_rate_limited', 'waitlist_rate_limited');
  }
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
      median = minorToMajor(
        prices[Math.floor(prices.length / 2)] as number,
        resolved.country);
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
  id = seg(/^\/api\/support\/tickets\/([^/]+)\/(close|reopen)$/);
  if (id !== null) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (id === '') return notFound('ticket');
    return handleTicketCloseReopen(request, env, url, id,
      pathname.endsWith('/close'));
  }
  {
    const att = pathname.match(
      /^\/api\/support\/tickets\/([^/]+)\/attachments\/([^/]+)$/);
    if (att) {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      const ticketId = validId(safeDecode(att[1] as string));
      const attachmentId = validId(safeDecode(att[2] as string));
      if (!ticketId || !attachmentId) return notFound('attachment');
      return handleTicketAttachment(request, env, url, ticketId,
        attachmentId);
    }
  }
  id = seg(/^\/api\/support\/tickets\/([^/]+)$/);
  if (id !== null) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    if (id === '') return notFound('ticket');
    return handleGetTicket(request, env, url, id);
  }
  if (pathname === '/api/admin/support/tickets') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return handleAdminListTickets(request, env, url);
  }
  if (pathname === '/api/admin/support/escalate-overdue') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return handleAdminEscalateOverdue(request, env, url);
  }
  id = seg(/^\/api\/admin\/support\/tickets\/([^/]+)\/replies$/);
  if (id !== null) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (id === '') return notFound('ticket');
    return handleAdminReplyTicket(request, env, id, url);
  }
  id = seg(/^\/api\/admin\/support\/tickets\/([^/]+)\/escalate$/);
  if (id !== null) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (id === '') return notFound('ticket');
    return handleAdminEscalateTicket(request, env, id, url);
  }
  id = seg(/^\/api\/admin\/support\/tickets\/([^/]+)$/);
  if (id !== null) {
    if (method === 'GET') return handleAdminGetTicket(request, env, id, url);
    if (method === 'PATCH' || method === 'PUT') {
      return handleAdminPatchTicket(request, env, id, url);
    }
    return methodNotAllowed(['GET', 'PATCH']);
  }
  if (pathname === '/api/account/ban-appeal') {
    if (method !== 'GET' && method !== 'POST') {
      return methodNotAllowed(['GET', 'POST']);
    }
    return handleBanAppeal(request, env, url);
  }
  if (pathname === '/api/admin/ban-appeals') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return handleAdminBanAppeals(request, env, url);
  }
  id = seg(/^\/api\/admin\/ban-appeals\/([^/]+)\/decision$/);
  if (id !== null) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    if (id === '') return notFound('appeal');
    return handleAdminBanAppealDecision(request, env, id, url);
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
