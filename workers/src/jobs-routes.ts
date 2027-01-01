// Phase 2 jobs routes: employer public card + own employer profile
// CRUD-lite, compound/developer entities, job applications
// (apply/list/withdraw/status), screening questions, saved resume and
// the \u00ab\u0648\u0638\u064a\u0641\u0629 \u0628\u0644\u0627 \u0631\u0633\u0648\u0645\u00bb (no-fee job) check. Parent wires
// handleJobsRoute into index.ts; this module is self-contained.
//
// Isolation contract (same as listings/discovery routes): one resolved
// country per request; public surfaces resolve explicit > cf > default
// and foreign-country entities are indistinguishable 404s; private
// surfaces use the ACCOUNT country and a client country override that
// differs is 409 country_switch_required, never a silent move. Every
// SQL statement carries country_code = ?. Guest apply/personal routes
// answer 401 auth_required (sign-in sheet + return to action); browsing
// employers/entities needs no account. Applying is always free: no fee
// field is read, stored or charged anywhere in this module.
import { applyAdminMfaDowngrade } from './admin-gate.ts';
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { authenticateRequest } from './auth-routes.ts';
import {
  authRequiredBody,
  dbForCountry,
  filterCountryRows,
  isSupportedCountry,
  parseCountryCode,
  resolveCountry,
} from './logic.mjs';
import {
  ENTITY_KINDS,
  applicationDeadlinePassed,
  canTransitionStatus,
  canWithdrawStatus,
  cleanScreeningQuestions,
  employerProfileBody,
  encodeApplicationCursor,
  entityCapsule,
  entitySlug,
  isJobOffer,
  normalizeApplicationStatus,
  parseApplicationPage,
  parseApplicationStatus,
  parseAttrs,
  publicApplication,
  safeResumeUrl,
  screeningQuestionsOf,
  validateApplicationInput,
  validateEmployerProfileInput,
  validateNoFeeJob,
  validateResumeInput,
  type EmployerJobRow,
  type EmployerProfileRow,
  type JobApplicationRow,
} from './jobs.mjs';

// --- Malformed-input containment helpers (2026-12-22 hardening) ---
// Path/query/body inputs, auth claims, DB rows and write results are
// untrusted shapes at runtime: garbage must fail closed (400/404/409 or
// a generic 500), never fake a success, leak extra/foreign columns, or
// throw out of the handler with an internal message.
const CONTROL_OR_BIDI_RE =
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const TEXT_CONTROL_RE =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const SUPPORTED = ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG'];
const ROLES = ['user', 'moderator', 'admin'];
const USER_STATUSES = ['active', 'suspended', 'banned', 'deleted'];
const LISTING_STATUSES = ['draft', 'pending_review', 'active', 'paused',
  'sold', 'expired', 'hidden', 'rejected', 'deleted'];
const APP_STATUSES = ['submitted', 'viewed', 'shortlisted', 'rejected',
  'hired', 'withdrawn'];
const LEGACY_APP_STATUSES = ['reviewing', 'accepted', 'interview'];
const EPOCH_MAX = 4102444800000; // 2100-01-01

// Job applications were silent both ways (employer never learned of
// an application; applicant never learned of a status change).
// Route through Phase 6 notifyUser like offers; best-effort.
async function notifyJobEvent(
  env: Env, actor: Actor,
  input: { userId: string; kind: string; listingId: string;
    applicationId: string; dedupeKey: string },
): Promise<void> {
  try {
    const { notifyUser } = await import('./phase6-notifications.ts');
    await notifyUser(env, actor.db, {
      userId: input.userId, country: actor.user.country_code,
      kind: input.kind, category: 'transactional',
      params: { listing_id: input.listingId,
        application_id: input.applicationId,
        from_user_id: actor.user.id },
      deepLink: `/listing/${input.listingId}`,
      dedupeKey: input.dedupeKey,
    });
  } catch { /* application write already landed */ }
}

function isRow(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function cleanId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v) && !/^\.+$/.test(v);
}
function cleanInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
}
function cleanText(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max && !CONTROL_OR_BIDI_RE.test(v);
}
function cleanBodyText(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max && !TEXT_CONTROL_RE.test(v);
}
function cleanNullableText(v: unknown, max: number): v is string | null {
  return v === null || cleanText(v, max);
}
function epochMs(v: unknown): v is number { return cleanInt(v, 0, EPOCH_MAX); }
function cleanNullableEpoch(v: unknown): v is number | null {
  return v === null || epochMs(v);
}
function internalError(): Response {
  return errorJson(500, 'internal_error', 'internal_error');
}
function dbSane(db: unknown): db is D1Database {
  return isRow(db) && typeof (db as unknown as D1Database).prepare === 'function';
}
function metaChanges(result: unknown): number | null {
  if (!isRow(result) || !isRow(result.meta)) return null;
  return cleanInt(result.meta.changes, 0, 1000000000) ? result.meta.changes : null;
}
function rowsOf<T>(result: unknown): T[] | null {
  if (!isRow(result) || !Array.isArray(result.results)) return null;
  return result.results as T[];
}
function dupQuery(url: URL, names: string[]): boolean {
  return names.some((name) => url.searchParams.getAll(name).length > 1);
}
// Duplicate top-level JSON keys: JSON.parse silently keeps the last
// value, smuggling a second conflicting instruction past validation.
// Prototype-chain keys are rejected outright.
function hasDuplicateTopLevelKeys(text: string): boolean {
  const seen = new Set<string>();
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') j += 2;
        else if (text[j] === '"') break;
        else j++;
      }
      if (depth === 1) {
        let k = j + 1;
        while (k < text.length && ' \t\n\r'.includes(text[k] ?? '')) k++;
        if (text[k] === ':') {
          let key: unknown;
          try { key = JSON.parse(text.slice(i, j + 1)); } catch { return true; }
          if (typeof key !== 'string' || seen.has(key) ||
              key === '__proto__' || key === 'constructor' || key === 'prototype') {
            return true;
          }
          seen.add(key);
        }
      }
      i = j + 1;
      continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    i++;
  }
  return false;
}
async function readBodyText(
  request: Request, maxBytes: number,
): Promise<string | null> {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(length) && length > maxBytes) return null;
  try {
    // Stream with a hard byte cap: text.length counts UTF-16 code
    // units, so a multibyte body could exceed the byte cap while
    // passing a character check. Invalid UTF-8 is rejected, never
    // replacement-char laundered into stored text.
    const stream = request.body;
    if (stream && typeof stream.getReader === 'function') {
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
      const buf = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
      return new TextDecoder('utf-8', { fatal: true }).decode(buf);
    }
    const text = await request.text();
    return new TextEncoder().encode(text).byteLength > maxBytes ? null : text;
  } catch { return null; }
}
function parseBodyText(text: string): Record<string, unknown> | null {
  if (hasDuplicateTopLevelKeys(text)) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRow(parsed) ? parsed : null;
  } catch { return null; }
}
/** Every client country spelling (country/country_code/cc), in query
 *  or body, must be an exact 2-letter code agreeing with the stamped
 *  country; null/array/padded/empty-alias values are malformed, never
 *  coerced or silently treated as absent. */
function countryGuard(
  values: unknown[], stamped: string,
): Response | null {
  const codes: string[] = [];
  for (const raw of values) {
    if (raw === undefined) continue;
    if (typeof raw !== 'string' || !/^[A-Za-z]{2}$/.test(raw)) {
      return errorJson(400, 'country_unsupported', 'country_unsupported', {
        country: typeof raw === 'string' && raw.length <= 8 ? raw : null,
      });
    }
    codes.push(raw.toUpperCase());
  }
  const distinct = [...new Set(codes)];
  if (distinct.length > 1) {
    return errorJson(400, 'country_conflict', 'country_conflict', { countries: distinct });
  }
  const cc = distinct[0];
  if (!cc) return null;
  if (!SUPPORTED.includes(cc)) {
    return errorJson(400, 'country_unsupported', 'country_unsupported', { country: cc });
  }
  if (cc !== stamped) {
    return errorJson(409, 'country_switch_required', 'country_switch_required', {
      country: cc, account_country: stamped,
    });
  }
  return null;
}
function bodyCountryGuard(
  body: Record<string, unknown>, stamped: string,
): Response | null {
  return countryGuard([body.country, body.country_code, body.cc], stamped);
}
function queryCountryGuard(url: URL, stamped: string): Response | null {
  if (dupQuery(url, ['country', 'country_code', 'cc'])) {
    return errorJson(400, 'country_conflict', 'country_conflict', { countries: [] });
  }
  const values: unknown[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    const v = url.searchParams.get(name);
    if (v !== null) values.push(v);
  }
  return countryGuard(values, stamped);
}
function userSane(r: unknown): r is UserRow {
  if (!isRow(r)) return false;
  return cleanId(r.id) && typeof r.country_code === 'string' &&
    SUPPORTED.includes(r.country_code) && cleanText(r.display_name, 500) &&
    typeof r.role === 'string' && ROLES.includes(r.role) &&
    typeof r.status === 'string' && USER_STATUSES.includes(r.status) &&
    cleanNullableEpoch(r.deleted_at) && epochMs(r.created_at) &&
    cleanNullableEpoch(r.email_verified_at) &&
    cleanNullableEpoch(r.phone_verified_at);
}
function profileSane(r: unknown, userId: string, country: string): boolean {
  if (!isRow(r)) return false;
  return r.user_id === userId && r.country_code === country &&
    cleanText(r.company_name, 500) && cleanBodyText(r.about ?? '', 10000) &&
    cleanNullableText(r.employer_type ?? null, 200) &&
    cleanNullableText(r.company_size ?? null, 200) &&
    cleanNullableText(r.sector ?? null, 200) &&
    cleanNullableText(r.logo_url ?? null, 2000) &&
    (r.city_id === null || r.city_id === undefined || cleanId(r.city_id)) &&
    (r.created_at === undefined || epochMs(r.created_at)) &&
    (r.updated_at === undefined || epochMs(r.updated_at));
}
function projectProfile(r: Record<string, unknown>): Record<string, unknown> {
  return {
    user_id: r.user_id, country_code: r.country_code,
    company_name: r.company_name, about: r.about ?? '',
    employer_type: r.employer_type ?? null,
    company_size: r.company_size ?? null, sector: r.sector ?? null,
    logo_url: r.logo_url ?? null, city_id: r.city_id ?? null,
    created_at: r.created_at, updated_at: r.updated_at,
  };
}
function jobSane(r: unknown, country: string): r is JobListingRow {
  if (!isRow(r)) return false;
  return cleanId(r.id) && r.country_code === country && cleanId(r.seller_id) &&
    cleanId(r.city_id) && cleanNullableText(r.slug ?? null, 200) &&
    cleanText(r.title, 500) && cleanBodyText(r.description, 10000) &&
    (r.price_minor === null || cleanInt(r.price_minor, 0, 1000000000000)) &&
    typeof r.currency_code === 'string' && /^[A-Z]{3}$/.test(r.currency_code) &&
    typeof r.status === 'string' && LISTING_STATUSES.includes(r.status) &&
    r.category_slug === 'jobs' &&
    typeof r.attrs_json === 'string' && r.attrs_json.length <= 100000 &&
    typeof r.screening_questions_json === 'string' &&
    r.screening_questions_json.length <= 100000 &&
    cleanNullableEpoch(r.expires_at) && cleanNullableEpoch(r.deleted_at) &&
    epochMs(r.created_at);
}
function appSane(r: unknown, country: string): r is JobApplicationRow {
  if (!isRow(r)) return false;
  return cleanId(r.id) && cleanId(r.listing_id) && cleanId(r.applicant_id) &&
    cleanId(r.owner_id) && r.country_code === country &&
    cleanNullableText(r.resume_url ?? null, 2000) &&
    cleanText(r.resume_file_name, 500) && cleanBodyText(r.cover_note, 10000) &&
    typeof r.screening_questions_json === 'string' &&
    r.screening_questions_json.length <= 100000 &&
    typeof r.screening_answers_json === 'string' &&
    r.screening_answers_json.length <= 100000 &&
    typeof r.status === 'string' &&
    (APP_STATUSES.includes(r.status) || LEGACY_APP_STATUSES.includes(r.status)) &&
    typeof r.status_history_json === 'string' &&
    r.status_history_json.length <= 100000 &&
    epochMs(r.created_at) && epochMs(r.updated_at);
}
function historySane(raw: unknown): { status: string; at: number }[] | null {
  if (typeof raw !== 'string' || raw.length > 100000) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(parsed) || parsed.length > 100) return null;
  const out: { status: string; at: number }[] = [];
  for (const e of parsed) {
    if (!isRow(e) || typeof e.status !== 'string' ||
        !(APP_STATUSES.includes(e.status) || LEGACY_APP_STATUSES.includes(e.status)) ||
        !epochMs(e.at) || Object.keys(e).length !== 2) return null;
    out.push({ status: e.status, at: e.at });
  }
  return out;
}

interface UserRow {
  id: string; country_code: string; display_name: string;
  role: string; status: string; deleted_at: number | null;
  created_at: number; email_verified_at: number | null;
  phone_verified_at: number | null;
}
interface Actor { user: UserRow; db: D1Database }
type CountryResult = { country: string; explicit: boolean } | { error: Response };

interface EntityListingRow {
  id: string; slug: string | null; title: string;
  price_minor: number | null; currency_code: string; city_id: string;
  country_code: string; seller_id: string; attrs_json: string;
}
interface JobListingRow extends EmployerJobRow {
  seller_id: string;
  description: string;
  status: string;
  category_slug: string;
  screening_questions_json: string;
  expires_at: number | null;
  deleted_at: number | null;
}

const dbNotConfigured = (): Response =>
  errorJson(503, 'db_not_configured', 'db_not_configured');
const employerNotFound = (): Response =>
  errorJson(404, 'employer_not_found', 'employer_not_found');
const listingNotFound = (): Response =>
  errorJson(404, 'listing_not_found', 'listing_not_found');
const applicationNotFound = (): Response =>
  errorJson(404, 'application_not_found', 'application_not_found');

function resolveRequestCountry(request: Request, url: URL, env: Env): CountryResult {
  if (dupQuery(url, ['country', 'country_code', 'cc'])) {
    return { error: errorJson(400, 'country_conflict', 'country_conflict', { countries: [] }) };
  }
  const explicitValues: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    for (const value of url.searchParams.getAll(name)) {
      if (!/^[A-Za-z]{2}$/.test(value)) {
        return { error: errorJson(400, 'country_unsupported', 'country_unsupported', { country: null }) };
      }
      explicitValues.push(value);
    }
  }
  const distinct = [...new Set(explicitValues.map((v) => v.toUpperCase()))];
  if (distinct.length > 1) {
    return { error: errorJson(400, 'country_conflict', 'country_conflict', { countries: distinct }) };
  }
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  const resolved = resolveCountry({
    explicit: distinct[0],
    detected: typeof cf?.country === 'string' ? cf.country : undefined,
    fallback: typeof env?.DEFAULT_COUNTRY === 'string' ? env.DEFAULT_COUNTRY : 'EG',
  });
  if (!isRow(resolved) || (resolved.country !== null &&
      (typeof resolved.country !== 'string' ||
       !SUPPORTED.includes(resolved.country)))) {
    return { error: internalError() };
  }
  if (resolved.country === null) {
    return { error: errorJson(400, 'country_unsupported', 'country_unsupported', { country: distinct[0] ?? null }) };
  }
  return { country: resolved.country, explicit: resolved.source === 'explicit' };
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const text = await readBodyText(request, 65536);
  return text === null ? null : parseBodyText(text);
}

async function requireActor(
  request: Request, env: Env, action: string, pathname: string,
): Promise<Actor | { error: Response }> {
  const auth = await authenticateRequest(request, env);
  if (!isRow(auth) || typeof auth.state !== 'string') {
    return { error: internalError() };
  }
  if (auth.state === 'none' || auth.state === 'invalid') {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (auth.state === 'unverifiable') {
    return { error: errorJson(503, 'provider_not_configured', 'provider_not_configured') };
  }
  if (auth.state !== 'valid' || !isRow(auth.claims) ||
      !cleanId(auth.claims.sub)) {
    return { error: internalError() };
  }
  const claimsCountry = parseCountryCode(auth.claims.country);
  const db = claimsCountry !== null && isSupportedCountry(claimsCountry)
    ? dbForCountry(env, claimsCountry) : env?.DB;
  if (!db) return { error: dbNotConfigured() };
  if (!dbSane(db)) return { error: internalError() };
  const user = await db.prepare(
    'SELECT id, country_code, display_name, role, status, deleted_at, ' +
    'created_at, email_verified_at, phone_verified_at FROM users WHERE id = ?',
  ).bind(auth.claims.sub).first<UserRow>();
  if (!user) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (!userSane(user) || user.id !== auth.claims.sub ||
      (claimsCountry !== null && isSupportedCountry(claimsCountry) &&
       user.country_code !== claimsCountry)) {
    return { error: internalError() };
  }
  if (user.deleted_at !== null) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (user.status !== 'active') {
    return { error: errorJson(403, 'account_not_active', 'account_not_active') };
  }
  if (!isSupportedCountry(user.country_code)) {
    return { error: errorJson(403, 'account_country_unsupported', 'account_country_unsupported') };
  }
  const routed = dbForCountry(env, user.country_code) ?? db;
  if (!dbSane(routed)) return { error: internalError() };
  applyAdminMfaDowngrade(env, auth, user);
  return { user, db: routed };
}
const isActor = (v: Actor | { error: Response }): v is Actor => !('error' in v);

/** Private surfaces: a client-supplied country may echo the account
 *  country but never move the action to another market. */

async function blockedBetween(
  db: D1Database, a: string, b: string, country: string,
): Promise<boolean> {
  const row = await db.prepare(
    'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
    '((blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?))',
  ).bind(country, a, b, b, a).first<{ x: number }>();
  if (row === null || row === undefined) return false;
  if (!isRow(row) || row.x !== 1) throw new Error('block_row_malformed');
  return true;
}

const JOB_LISTING_COLUMNS =
  'l.id, l.slug, l.title, l.description, l.city_id, l.country_code, ' +
  'l.seller_id, l.price_minor, l.currency_code, l.status, l.attrs_json, ' +
  'l.screening_questions_json, l.expires_at, l.deleted_at, l.created_at, ' +
  'c.slug AS category_slug';

async function loadJobListing(
  db: D1Database, country: string, id: string, publicOnly: boolean,
): Promise<JobListingRow | null> {
  const publicPredicate = publicOnly
    ? " AND l.status = 'active' AND l.deleted_at IS NULL " +
      'AND (l.expires_at IS NULL OR l.expires_at > ?)'
    : '';
  const stmt = db.prepare(
    `SELECT ${JOB_LISTING_COLUMNS} FROM listings l ` +
    'JOIN categories c ON c.id = l.category_id AND c.country_code = l.country_code ' +
    `WHERE l.id = ? AND l.country_code = ?${publicPredicate}`,
  );
  const row = await (publicOnly
    ? stmt.bind(id, country, Date.now())
    : stmt.bind(id, country)).first<JobListingRow>();
  if (row === null || row === undefined) return null;
  if (!jobSane(row, country) || row.id !== id) return null;
  if (publicOnly && (row.status !== 'active' || row.deleted_at !== null ||
      (row.expires_at !== null && row.expires_at <= Date.now()))) return null;
  return row;
}

const APPLICATION_COLUMNS =
  'id, listing_id, applicant_id, owner_id, country_code, resume_url, ' +
  'resume_file_name, cover_note, screening_questions_json, ' +
  'screening_answers_json, status, status_history_json, created_at, updated_at';

// --- Employers / entities (public) ---------------------------------------

async function employerProfile(
  request: Request, env: Env, url: URL, employerId: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  if (!dbSane(db)) return internalError();
  // A blocked viewer (either direction) gets the same 404 as a missing
  // employer; guests have no identity to block-check.
  const auth = await authenticateRequest(request, env);
  if (!isRow(auth) || typeof auth.state !== 'string' ||
      !['valid', 'none', 'invalid', 'unverifiable'].includes(auth.state)) {
    return internalError();
  }
  if (auth.state === 'valid' && (!isRow(auth.claims) || !cleanId(auth.claims.sub))) {
    return internalError();
  }
  if (auth.state === 'valid' && auth.claims.sub !== employerId &&
      await blockedBetween(db, auth.claims.sub, employerId, country)) {
    return employerNotFound();
  }
  const user = await db.prepare(
    'SELECT id, country_code, display_name, role, status, deleted_at, ' +
    'created_at, email_verified_at, phone_verified_at FROM users ' +
    "WHERE id = ? AND country_code = ? AND status = 'active' AND deleted_at IS NULL",
  ).bind(employerId, country).first<UserRow>();
  if (!user) return employerNotFound();
  if (!userSane(user) || user.id !== employerId ||
      user.country_code !== country || user.status !== 'active' ||
      user.deleted_at !== null) return employerNotFound();
  const profile = await db.prepare(
    'SELECT user_id, country_code, company_name, about, employer_type, ' +
    'company_size, sector, logo_url, city_id FROM employer_profiles ' +
    'WHERE user_id = ? AND country_code = ?',
  ).bind(employerId, country).first<EmployerProfileRow>();
  if (profile !== null && profile !== undefined &&
      !profileSane(profile, employerId, country)) return internalError();
  const rawJobsLimit = Number(url.searchParams.get('limit') ?? 50);
  const jobsLimit = Number.isInteger(rawJobsLimit) && rawJobsLimit > 0
    ? Math.min(rawJobsLimit, 50) : 50;
  const rawJobsOffset = url.searchParams.get('offset');
  const jobsOffset = rawJobsOffset === null || rawJobsOffset === ''
    ? 0 : Number(rawJobsOffset);
  if (!Number.isInteger(jobsOffset) || jobsOffset < 0 ||
      jobsOffset > 100000) {
    return errorJson(422, 'pagination_invalid', 'pagination_invalid');
  }
  const jobsSort = url.searchParams.get('sort') || 'newest';
  if (jobsSort !== 'newest' && jobsSort !== 'oldest') {
    return errorJson(422, 'sort_invalid', 'sort_invalid');
  }
  const jobsWhere =
    "WHERE l.seller_id = ? AND l.country_code = ? AND c.slug = 'jobs' " +
    "AND l.status = 'active' AND l.deleted_at IS NULL " +
    'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
    // Job-seeker posts are not open jobs (isJobOffer, in SQL so the
    // count and every page agree).
    "AND COALESCE(json_extract(l.attrs_json, '$.post_type'), '') " +
    "NOT IN ('seeker') " +
    "AND COALESCE(json_extract(l.attrs_json, '$.subcategory'), '') " +
    "<> 'job_seeker'";
  const jobsFrom =
    'FROM listings l ' +
    'JOIN categories c ON c.id = l.category_id ' +
    'AND c.country_code = l.country_code ';
  const jobsNow = Date.now();
  const jobsTotalRow = await db.prepare(
    `SELECT COUNT(*) AS n ${jobsFrom}${jobsWhere}`,
  ).bind(employerId, country, jobsNow).first<{ n: number }>();
  const jobsTotal = jobsTotalRow && cleanInt(jobsTotalRow.n, 0, 1000000000)
    ? jobsTotalRow.n : 0;
  const jobsResult = await db.prepare(
    `SELECT ${JOB_LISTING_COLUMNS}, city.name_ar AS city_name ` +
    `${jobsFrom}` +
    'LEFT JOIN locations city ON city.id = l.city_id ' +
    'AND city.country_code = l.country_code ' +
    jobsWhere +
    (jobsSort === 'oldest'
      ? ' ORDER BY l.created_at ASC, l.id ASC LIMIT ? OFFSET ?'
      : ' ORDER BY l.created_at DESC, l.id DESC LIMIT ? OFFSET ?'),
  ).bind(employerId, country, jobsNow, jobsLimit, jobsOffset)
    .all<JobListingRow>();
  const results = rowsOf<JobListingRow>(jobsResult);
  if (results === null) return internalError();
  const seenJobIds = new Set<string>();
  const jobs = filterCountryRows<JobListingRow>(results, country)
    .filter((job) => jobSane(job, country) && job.seller_id === employerId &&
      job.status === 'active' && job.deleted_at === null &&
      (job.expires_at === null || job.expires_at > Date.now()) &&
      !seenJobIds.has(job.id) && (seenJobIds.add(job.id), true))
    .filter((job) => isJobOffer(job));
  const profileCity = profile?.city_id
    ? await db.prepare(
      'SELECT name_ar FROM locations WHERE id = ? AND country_code = ?',
    ).bind(profile.city_id, country).first<{ name_ar: string }>()
    : null;
  return json(employerProfileBody({
    user, profile: profile ?? null, jobs,
    jobs_total: jobsTotal, jobs_limit: jobsLimit,
    jobs_offset: jobsOffset,
    jobs_has_more: jobsOffset + jobs.length < jobsTotal,
    city_name: profileCity?.name_ar ?? null,
  }), 200, {
    'cache-control': explicit
      ? 'public, max-age=60, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600' : 'private, max-age=60',
    'x-country-code': country,
  });
}

async function entityPage(
  request: Request, env: Env, url: URL, kind: string, slug: string,
): Promise<Response> {
  if (!ENTITY_KINDS.includes(kind)) {
    return errorJson(404, 'entity_not_found', 'entity_not_found');
  }
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  if (!dbSane(db)) return internalError();
  const field = kind === 'compound' ? 'compound_name' : 'developer_name';
  const entityResult = await db.prepare(
    'SELECT l.id, l.slug, l.title, l.price_minor, l.currency_code, ' +
    'l.city_id, l.country_code, l.seller_id, l.attrs_json FROM listings l ' +
    "WHERE l.country_code = ? AND l.status = 'active' AND l.deleted_at IS NULL " +
    'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
    `AND json_extract(l.attrs_json, '$.${field}') IS NOT NULL ` +
    `AND json_extract(l.attrs_json, '$.${field}') <> '' ` +
    'ORDER BY l.created_at DESC, l.id DESC LIMIT 500',
  ).bind(country, Date.now()).all<EntityListingRow>();
  const results = rowsOf<EntityListingRow>(entityResult);
  if (results === null) return internalError();
  const seenEntityIds = new Set<string>();
  const matched = filterCountryRows<EntityListingRow>(results, country).filter(
    (row) => isRow(row) && cleanId(row.id) && !seenEntityIds.has(row.id) &&
      (seenEntityIds.add(row.id), true) &&
      cleanNullableText(row.slug ?? null, 200) && cleanText(row.title, 500) &&
      (row.price_minor === null || cleanInt(row.price_minor, 0, 1000000000000)) &&
      typeof row.currency_code === 'string' && /^[A-Z]{3}$/.test(row.currency_code) &&
      cleanId(row.city_id) && cleanId(row.seller_id) &&
      typeof row.attrs_json === 'string' && row.attrs_json.length <= 100000 &&
      cleanText(parseAttrs(row)[field], 500) &&
      entitySlug(String(parseAttrs(row)[field] ?? '')) === slug);
  if (!matched.length) {
    return errorJson(404, 'entity_not_found', 'entity_not_found');
  }
  const capsule = entityCapsule(matched);
  if (!isRow(capsule) || !cleanInt(capsule.listing_count, 0, 500) ||
      capsule.listing_count !== matched.length ||
      typeof capsule.gated !== 'boolean') return internalError();
  const indexable = !capsule.gated;
  return json({
    kind,
    slug,
    name: String(parseAttrs(matched[0]!)[field] ?? ''),
    country_code: country,
    capsule,
    indexable,
    robots: indexable ? 'index,follow' : 'noindex,follow',
    listings: matched.slice(0, 50).map((row) => ({
      id: row.id, slug: row.slug, title: row.title,
      price_minor: row.price_minor, currency_code: row.currency_code,
      city_id: row.city_id, country_code: row.country_code,
    })),
  }, 200, {
    'cache-control': explicit
      ? 'public, max-age=60, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600' : 'private, max-age=60',
    'x-country-code': country,
  });
}

// --- Own employer profile CRUD-lite ---------------------------------------

async function myEmployerProfile(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/users/me/employer');
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  if (request.method === 'GET') {
    const profile = await actor.db.prepare(
      'SELECT user_id, country_code, company_name, about, employer_type, ' +
      'company_size, sector, logo_url, city_id, created_at, updated_at ' +
      'FROM employer_profiles WHERE user_id = ? AND country_code = ?',
    ).bind(actor.user.id, country).first();
    if (profile === null || profile === undefined) return jsonNoStore(null);
    if (!profileSane(profile, actor.user.id, country) ||
        !epochMs((profile as Record<string, unknown>).created_at) ||
        !epochMs((profile as Record<string, unknown>).updated_at)) {
      return internalError();
    }
    return jsonNoStore(projectProfile(profile as Record<string, unknown>));
  }
  if (request.method === 'DELETE') {
    const res = await actor.db.prepare(
      'DELETE FROM employer_profiles WHERE user_id = ? AND country_code = ?',
    ).bind(actor.user.id, country).run();
    const changes = metaChanges(res);
    if (changes === null || changes > 1) return internalError();
    return jsonNoStore({ success: true, deleted: changes > 0 });
  }
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const switchError = bodyCountryGuard(body, country);
  if (switchError) return switchError;
  const valid = validateEmployerProfileInput(body);
  if (!isRow(valid) || typeof valid.ok !== 'boolean' || !Array.isArray(valid.errors)) {
    return internalError();
  }
  if (!valid.ok || !valid.value) {
    return errorJson(422, 'employer_profile_invalid', 'employer_profile_invalid',
      { errors: valid.errors });
  }
  if (valid.value.city_id) {
    const city = await actor.db.prepare(
      'SELECT id, country_code, is_active FROM locations WHERE id = ? AND country_code = ? AND is_active = 1',
    ).bind(valid.value.city_id, country).first();
    if (!city) return errorJson(400, 'city_not_in_country', 'city_not_in_country');
    if (!isRow(city) || city.id !== valid.value.city_id ||
        (city.country_code !== undefined && city.country_code !== country) ||
        (city.is_active !== undefined && city.is_active !== 1)) {
      return errorJson(400, 'city_not_in_country', 'city_not_in_country');
    }
  }
  const now = Date.now();
  const upserted = await actor.db.prepare(
    'INSERT INTO employer_profiles (user_id, country_code, company_name, ' +
    'about, employer_type, company_size, sector, logo_url, city_id, ' +
    'created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(user_id) DO UPDATE SET company_name = excluded.company_name, ' +
    'about = excluded.about, employer_type = excluded.employer_type, ' +
    'company_size = excluded.company_size, sector = excluded.sector, ' +
    'logo_url = excluded.logo_url, city_id = excluded.city_id, ' +
    'updated_at = excluded.updated_at ' +
    'WHERE employer_profiles.country_code = excluded.country_code',
  ).bind(
    actor.user.id, country, valid.value.company_name, valid.value.about,
    valid.value.employer_type, valid.value.company_size, valid.value.sector,
    valid.value.logo_url, valid.value.city_id, now, now,
  ).run();
  if (metaChanges(upserted) !== 1) return internalError();
  const profile = await actor.db.prepare(
    'SELECT user_id, country_code, company_name, about, employer_type, ' +
    'company_size, sector, logo_url, city_id, created_at, updated_at ' +
    'FROM employer_profiles WHERE user_id = ? AND country_code = ?',
  ).bind(actor.user.id, country).first();
  if (!profileSane(profile, actor.user.id, country) ||
      !epochMs((profile as Record<string, unknown>).created_at) ||
      !epochMs((profile as Record<string, unknown>).updated_at)) {
    return internalError();
  }
  return jsonNoStore({
    success: true,
    employer: projectProfile(profile as Record<string, unknown>),
  });
}

// --- Saved resume ----------------------------------------------------------

async function myResume(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/users/me/resume');
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  if (request.method === 'GET') {
    const row = await actor.db.prepare(
      'SELECT url, file_name, mime_type, updated_at FROM user_resumes ' +
      'WHERE user_id = ? AND country_code = ?',
    ).bind(actor.user.id, country).first<{
      url: string; file_name: string; mime_type: string; updated_at: number;
    }>();
    if (!row) return jsonNoStore(null);
    if (!isRow(row) || !cleanText(row.file_name, 500) ||
        !cleanText(row.mime_type, 200) || !epochMs(row.updated_at)) {
      return internalError();
    }
    if (!safeResumeUrl(row.url)) return jsonNoStore(null);
    return jsonNoStore({
      url: safeResumeUrl(row.url), file_name: row.file_name,
      mime_type: row.mime_type, updated_at: row.updated_at,
    });
  }
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const switchError = bodyCountryGuard(body, country);
  if (switchError) return switchError;
  const valid = validateResumeInput(body);
  if (!isRow(valid) || typeof valid.ok !== 'boolean' || !Array.isArray(valid.errors)) {
    return internalError();
  }
  if (!valid.ok || !valid.value) {
    return errorJson(422, 'resume_invalid', 'resume_invalid', { errors: valid.errors });
  }
  const now = Date.now();
  const savedResume = await actor.db.prepare(
    'INSERT INTO user_resumes (user_id, country_code, url, file_name, ' +
    'mime_type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(user_id) DO UPDATE SET url = excluded.url, ' +
    'file_name = excluded.file_name, mime_type = excluded.mime_type, ' +
    'updated_at = excluded.updated_at ' +
    'WHERE user_resumes.country_code = excluded.country_code',
  ).bind(actor.user.id, country, valid.value.url, valid.value.file_name,
    valid.value.mime_type, now, now).run();
  if (metaChanges(savedResume) !== 1) return internalError();
  return jsonNoStore({
    success: true,
    resume: { ...valid.value, updated_at: now },
  });
}

// --- Applications ----------------------------------------------------------

async function applyToJob(
  request: Request, env: Env, listingId: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/listings/${listingId}/applications`);
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  // Empty body is a valid apply (saved resume, no questions); a
  // malformed non-empty body is not. Read text once to tell them apart.
  const text = await readBodyText(request, 65536);
  if (text === null) return errorJson(400, 'body_invalid', 'body_invalid');
  let body: Record<string, unknown> = {};
  if (text.trim() !== '') {
    const parsed = parseBodyText(text);
    if (parsed === null) return errorJson(400, 'body_invalid', 'body_invalid');
    body = parsed;
  }
  const bodyGuard = bodyCountryGuard(body, country);
  if (bodyGuard) return bodyGuard;
  const valid = validateApplicationInput(body);
  if (!isRow(valid) || typeof valid.ok !== 'boolean' || !Array.isArray(valid.errors)) {
    return internalError();
  }
  if (!valid.ok || !valid.value) {
    return errorJson(422, 'application_invalid', 'application_invalid',
      { errors: valid.errors });
  }

  const listing = await loadJobListing(actor.db, country, listingId, true);
  if (!listing) return listingNotFound();
  if (!isJobOffer(listing)) {
    return errorJson(400, 'job_offer_only', 'job_offer_only');
  }
  if (listing.seller_id === actor.user.id) {
    return errorJson(400, 'cannot_apply_own_listing', 'cannot_apply_own_listing');
  }
  if (await blockedBetween(actor.db, actor.user.id, listing.seller_id, country)) {
    return errorJson(403, 'apply_not_available', 'apply_not_available');
  }
  // Duplicate apply: return the existing row (idempotent, free, never a
  // second application) \u2014 checked before deadline/CV gates like legacy.
  const existing = await actor.db.prepare(
    `SELECT ${APPLICATION_COLUMNS} FROM job_applications ` +
    'WHERE listing_id = ? AND applicant_id = ? AND country_code = ?',
  ).bind(listingId, actor.user.id, country).first<JobApplicationRow>();
  if (existing) {
    if (!appSane(existing, country) || existing.listing_id !== listingId ||
        existing.applicant_id !== actor.user.id ||
        existing.owner_id !== listing.seller_id) return internalError();
    return jsonNoStore(publicApplication(existing, { already_applied: true }));
  }
  if (applicationDeadlinePassed(listing)) {
    return errorJson(400, 'application_deadline_passed', 'application_deadline_passed');
  }
  const questions = screeningQuestionsOf(listing);
  const answers = valid.value.screening_answers;
  if (answers.length !== questions.length || answers.some((a) => !a)) {
    return errorJson(422, 'screening_answers_required', 'screening_answers_required',
      { screening_questions: questions });
  }
  let resumeUrl = valid.value.resume_url;
  let resumeName = valid.value.resume_file_name;
  if (!resumeUrl) {
    const saved = await actor.db.prepare(
      'SELECT url, file_name FROM user_resumes WHERE user_id = ? AND country_code = ?',
    ).bind(actor.user.id, country).first<{ url: string; file_name: string }>();
    if (saved !== null && saved !== undefined &&
        (!isRow(saved) || !cleanText(saved.file_name, 500))) {
      return internalError();
    }
    resumeUrl = safeResumeUrl(saved?.url);
    resumeName = resumeName || (saved?.file_name as string | undefined) || '';
  }
  if (!resumeUrl && parseAttrs(listing).cv_required !== false) {
    return errorJson(400, 'resume_required', 'resume_required');
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  try {
    const applied = await actor.db.prepare(
      'INSERT INTO job_applications (id, country_code, listing_id, ' +
      'applicant_id, owner_id, resume_url, resume_file_name, cover_note, ' +
      'screening_questions_json, screening_answers_json, status, ' +
      'status_history_json, created_at, updated_at) ' +
      'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ' +
      '(SELECT COUNT(*) FROM job_applications WHERE applicant_id = ? AND created_at > ?) < 50',
    ).bind(
      id, country, listingId, actor.user.id, listing.seller_id, resumeUrl,
      resumeName, valid.value.cover_note, JSON.stringify(questions),
      JSON.stringify(answers), 'submitted',
      JSON.stringify([{ status: 'submitted', at: now }]), now, now,
      actor.user.id, now - 24 * 60 * 60 * 1000,
    ).run();
    const appliedChanges = metaChanges(applied);
    if (appliedChanges === 0) {
      return errorJson(429, 'application_limit', 'application_limit');
    }
    if (appliedChanges !== 1) return internalError();
  } catch (err) {
    // Concurrent duplicate lost the UNIQUE race: replay the winner.
    const errMsg = isRow(err) && typeof err.message === 'string' ? err.message : '';
    if (!/unique|constraint/i.test(errMsg)) throw err;
    const winner = await actor.db.prepare(
      `SELECT ${APPLICATION_COLUMNS} FROM job_applications ` +
      'WHERE listing_id = ? AND applicant_id = ? AND country_code = ?',
    ).bind(listingId, actor.user.id, country).first<JobApplicationRow>();
    if (!winner) throw err;
    if (!appSane(winner, country) || winner.listing_id !== listingId ||
        winner.applicant_id !== actor.user.id ||
        winner.owner_id !== listing.seller_id) return internalError();
    return jsonNoStore(publicApplication(winner, { already_applied: true }));
  }
  if (valid.value.resume_url) {
    // A freshly uploaded CV becomes the saved resume for next time.
    const resumeUpsert = await actor.db.prepare(
      'INSERT INTO user_resumes (user_id, country_code, url, file_name, ' +
      'mime_type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(user_id) DO UPDATE SET url = excluded.url, ' +
      'file_name = excluded.file_name, updated_at = excluded.updated_at ' +
      'WHERE user_resumes.country_code = excluded.country_code',
    ).bind(actor.user.id, country, valid.value.resume_url,
      resumeName || 'resume', 'application/pdf', now, now).run();
    if (metaChanges(resumeUpsert) !== 1) return internalError();
  }
  const created = await actor.db.prepare(
    `SELECT ${APPLICATION_COLUMNS} FROM job_applications WHERE id = ? AND country_code = ?`,
  ).bind(id, country).first<JobApplicationRow>();
  if (!appSane(created, country) || created.id !== id ||
      created.listing_id !== listingId ||
      created.applicant_id !== actor.user.id ||
      created.owner_id !== listing.seller_id) return internalError();
  await notifyJobEvent(env, actor, {
    userId: listing.seller_id, kind: 'job_application',
    listingId, applicationId: id,
    dedupeKey: `job-application:${id}:owner`,
  });
  return jsonNoStore(publicApplication(created), 201);
}

interface ApplicationPage {
  rows: JobApplicationRow[];
  nextCursor: string | null;
  cursorMode: boolean;
}

async function applicationPage(
  db: D1Database, country: string, kind: string,
  where: string, binds: unknown[], url: URL, cap: number,
): Promise<ApplicationPage | { error: Response }> {
  if (dupQuery(url, ['limit', 'offset', 'cursor'])) {
    return { error: errorJson(422, 'page_invalid', 'page_invalid') };
  }
  const page = parseApplicationPage(url.searchParams, { kind, country, cap });
  if (!isRow(page)) return { error: internalError() };
  if ('error' in page) {
    return { error: errorJson(422, page.error, page.error) };
  }
  const cursorMode = page.cursor !== null;
  const allBinds: unknown[] = [country, ...binds];
  let sql =
    `SELECT ${APPLICATION_COLUMNS} FROM job_applications ` +
    `WHERE country_code = ? AND ${where}`;
  const rawStatus = url.searchParams.get('status');
  if (rawStatus !== null && rawStatus !== '') {
    const status = parseApplicationStatus(rawStatus);
    if (!status) {
      return { error: errorJson(422, 'status_invalid', 'status_invalid') };
    }
    const legacy = { viewed: 'reviewing', hired: 'accepted',
      shortlisted: 'interview' }[status];
    if (legacy) {
      sql += ' AND status IN (?, ?)';
      allBinds.push(status, legacy);
    } else {
      sql += ' AND status = ?';
      allBinds.push(status);
    }
  }
  if (page.cursor && typeof page.cursor === 'object') {
    sql += ' AND (created_at < ? OR (created_at = ? AND id < ?))';
    allBinds.push(page.cursor.created_at, page.cursor.created_at, page.cursor.id);
  }
  sql += ' ORDER BY created_at DESC, id DESC LIMIT ?';
  allBinds.push(cursorMode ? page.limit + 1 : page.limit);
  if (!cursorMode && page.offset > 0) {
    sql += ' OFFSET ?';
    allBinds.push(page.offset);
  }
  const pageResult = await db.prepare(sql).bind(...allBinds)
    .all<JobApplicationRow>();
  const results = rowsOf<JobApplicationRow>(pageResult);
  if (results === null) return { error: internalError() };
  const seenAppIds = new Set<string>();
  const rows = filterCountryRows<JobApplicationRow>(results, country)
    .filter((row) => appSane(row, country) && !seenAppIds.has(row.id) &&
      (seenAppIds.add(row.id), true));
  const hasNext = cursorMode && rows.length > page.limit;
  const trimmed = hasNext ? rows.slice(0, page.limit) : rows;
  return {
    rows: trimmed,
    cursorMode,
    nextCursor: hasNext && trimmed.length
      ? encodeApplicationCursor({
          kind, country,
          created_at: trimmed[trimmed.length - 1]!.created_at,
          id: trimmed[trimmed.length - 1]!.id,
        }) as string | null
      : null,
  };
}

function pageResponse(
  page: ApplicationPage, items: Record<string, unknown>[],
): Response {
  return jsonNoStore(page.cursorMode
    ? { items, next_cursor: page.nextCursor }
    : items);
}

async function listingSummaries(
  db: D1Database, country: string, rows: JobApplicationRow[],
): Promise<Map<string, { title: string; city_id: string; status: string; attrs_json: string }>> {
  const ids = [...new Set(rows.map((r) => r.listing_id))];
  const out = new Map<string, { title: string; city_id: string; status: string; attrs_json: string }>();
  if (!ids.length) return out;
  const summaryResult = await db.prepare(
    'SELECT id, title, city_id, status, attrs_json, country_code FROM listings ' +
    'WHERE country_code = ? AND id IN (SELECT value FROM json_each(?))',
  ).bind(country, JSON.stringify(ids)).all<{
    id: string; title: string; city_id: string; status: string;
    attrs_json: string; country_code: string;
  }>();
  const results = rowsOf<Record<string, unknown>>(summaryResult);
  if (results === null) throw new Error('summary_rows_malformed');
  for (const row of results) {
    if (!isRow(row) || !cleanId(row.id) || !ids.includes(row.id) ||
        row.country_code !== country || !cleanText(row.title, 500) ||
        !cleanId(row.city_id) || typeof row.status !== 'string' ||
        !LISTING_STATUSES.includes(row.status) ||
        typeof row.attrs_json !== 'string' || row.attrs_json.length > 100000 ||
        out.has(row.id)) continue;
    const company = parseAttrs(row as { attrs_json: string }).company_name;
    if (company !== undefined && company !== null && !cleanText(company, 500)) {
      out.set(row.id, {
        title: row.title, city_id: row.city_id, status: row.status,
        attrs_json: '{}',
      });
      continue;
    }
    out.set(row.id, row as {
      title: string; city_id: string; status: string; attrs_json: string;
    });
  }
  return out;
}

async function myApplications(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', '/api/users/me/job-applications');
  if (!isActor(actor)) return actor.error;
  const switchError = queryCountryGuard(url, actor.user.country_code);
  if (switchError) return switchError;
  const country = actor.user.country_code;
  const page = await applicationPage(
    actor.db, country, 'my-applications', 'applicant_id = ?',
    [actor.user.id], url, 200);
  if ('error' in page) return page.error;
  page.rows = page.rows.filter((row) => row.applicant_id === actor.user.id);
  const listings = await listingSummaries(actor.db, country, page.rows);
  const items = page.rows.map((row) => {
    const listing = listings.get(row.listing_id);
    return publicApplication(row, {
      listing: {
        id: row.listing_id,
        title: listing?.title ?? null,
        city_id: listing?.city_id ?? null,
        company_name: listing
          ? (parseAttrs(listing).company_name as string | undefined) ?? null
          : null,
        status: listing?.status ?? null,
      },
    });
  });
  return pageResponse(page, items);
}

async function applicantCards(
  actor: Actor, rows: JobApplicationRow[],
): Promise<Record<string, unknown>[]> {
  const country = actor.user.country_code;
  const ids = [...new Set(rows.map((r) => r.applicant_id))];
  const users = new Map<string, Record<string, unknown>>();
  if (ids.length) {
    const usersResult = await actor.db.prepare(
      'SELECT id, display_name, status, email_verified_at, ' +
      'phone_verified_at, country_code FROM users ' +
      'WHERE country_code = ? AND id IN (SELECT value FROM json_each(?))',
    ).bind(country, JSON.stringify(ids)).all<{
      id: string; display_name: string; status: string;
      email_verified_at: number | null; phone_verified_at: number | null;
      country_code: string;
    }>();
    const results = rowsOf<Record<string, unknown>>(usersResult);
    if (results === null) throw new Error('applicant_rows_malformed');
    for (const u of results) {
      if (!isRow(u) || !cleanId(u.id) || !ids.includes(u.id) ||
          u.country_code !== country || !cleanText(u.display_name, 500) ||
          typeof u.status !== 'string' || !USER_STATUSES.includes(u.status) ||
          !cleanNullableEpoch(u.email_verified_at) ||
          !cleanNullableEpoch(u.phone_verified_at) || users.has(u.id)) continue;
      // Banned/suspended applicant: no name/verified disclosure.
      users.set(u.id as string, u.status !== 'active'
        ? { id: u.id, name: '\u0645\u0633\u062a\u062e\u062f\u0645', verified: false }
        : {
            id: u.id, name: u.display_name,
            verified: Boolean(u.email_verified_at || u.phone_verified_at),
          });
    }
  }
  const items: Record<string, unknown>[] = [];
  for (const row of rows) {
    const blocked = await blockedBetween(
      actor.db, actor.user.id, row.applicant_id, country);
    if (blocked) {
      // Blocking must not leave the CV reachable.
      items.push(publicApplication(
        { ...row, resume_url: null },
        { applicant: { id: row.applicant_id, name: '\u0645\u0633\u062a\u062e\u062f\u0645' } }));
    } else {
      items.push(publicApplication(row, {
        applicant: users.get(row.applicant_id) ??
          { id: row.applicant_id, name: '\u0645\u0633\u062a\u062e\u062f\u0645' },
      }));
    }
  }
  return items;
}

async function listingApplicants(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/listings/${listingId}/applications`);
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  const listing = await loadJobListing(actor.db, country, listingId, false);
  if (!listing || listing.seller_id !== actor.user.id) {
    return errorJson(403, 'owner_only', 'owner_only');
  }
  const page = await applicationPage(
    actor.db, country, 'listing-applicants', 'listing_id = ?',
    [listingId], url, 500);
  if ('error' in page) return page.error;
  page.rows = page.rows.filter(
    (row) => row.listing_id === listingId && row.owner_id === actor.user.id);
  return pageResponse(page, await applicantCards(actor, page.rows));
}

async function employerInbox(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', '/api/users/me/job-applicants');
  if (!isActor(actor)) return actor.error;
  const switchError = queryCountryGuard(url, actor.user.country_code);
  if (switchError) return switchError;
  const country = actor.user.country_code;
  const page = await applicationPage(
    actor.db, country, 'employer-inbox', 'owner_id = ?',
    [actor.user.id], url, 500);
  if ('error' in page) return page.error;
  page.rows = page.rows.filter((row) => row.owner_id === actor.user.id);
  const listings = await listingSummaries(actor.db, country, page.rows);
  const cards = await applicantCards(actor, page.rows);
  const items = cards.map((card, i) => ({
    ...card,
    listing: {
      id: page.rows[i]!.listing_id,
      title: listings.get(page.rows[i]!.listing_id)?.title ?? null,
    },
  }));
  return pageResponse(page, items);
}

async function updateApplicationStatus(
  request: Request, env: Env, url: URL, applicationId: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/job-applications/${applicationId}`);
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  if (dupQuery(url, ['status'])) {
    return errorJson(400, 'status_invalid', 'status_invalid');
  }
  const queryGuard = queryCountryGuard(url, country);
  if (queryGuard) return queryGuard;
  const rawStatus = url.searchParams.get('status');
  let status = parseApplicationStatus(rawStatus);
  if (status === null) {
    const body = await readBody(request);
    if (body !== null) {
      const switchError = bodyCountryGuard(body, country);
      if (switchError) return switchError;
    }
    status = parseApplicationStatus(body?.status);
  }
  if (status === null || status === 'withdrawn') {
    return errorJson(400, 'status_invalid', 'status_invalid');
  }
  const app = await actor.db.prepare(
    `SELECT ${APPLICATION_COLUMNS} FROM job_applications ` +
    'WHERE id = ? AND owner_id = ? AND country_code = ?',
  ).bind(applicationId, actor.user.id, country).first<JobApplicationRow>();
  if (!app) return applicationNotFound();
  if (!isRow(app) || app.id !== applicationId ||
      app.owner_id !== actor.user.id || app.country_code !== country) {
    return applicationNotFound();
  }
  if (!appSane(app, country)) return internalError();
  const current = normalizeApplicationStatus(app.status);
  if (status === current) {
    return jsonNoStore({
      success: true, id: applicationId, status, unchanged: true,
    });
  }
  if (!canTransitionStatus(current, status)) {
    return errorJson(409, 'status_transition_invalid', 'status_transition_invalid',
      { from: current, to: status });
  }
  const now = Date.now();
  const history = historySane(app.status_history_json);
  if (history === null) return internalError();
  history.push({ status, at: now });
  // Atomic claim on the exact stored status: a concurrent transition
  // wins once; the loser gets 409, no double history entry.
  const claimed = await actor.db.prepare(
    'UPDATE job_applications SET status = ?, status_history_json = ?, ' +
    'updated_at = ? WHERE id = ? AND owner_id = ? AND country_code = ? ' +
    'AND status = ?',
  ).bind(status, JSON.stringify(history), now, applicationId,
    actor.user.id, country, app.status).run();
  const claimedChanges = metaChanges(claimed);
  if (claimedChanges === 0) {
    return errorJson(409, 'status_changed', 'status_changed');
  }
  if (claimedChanges !== 1) return internalError();
  await notifyJobEvent(env, actor, {
    userId: app.applicant_id, kind: 'job_application_update',
    listingId: app.listing_id, applicationId,
    dedupeKey: `job-application:${applicationId}:${status}`,
  });
  return jsonNoStore({ success: true, id: applicationId, status });
}

async function withdrawApplication(
  request: Request, env: Env, applicationId: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/job-applications/${applicationId}`);
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  // Optional body: empty is fine, a present body must parse and any
  // country spelling in it must agree with the account country.
  const withdrawText = await readBodyText(request, 65536);
  if (withdrawText === null) return errorJson(400, 'body_invalid', 'body_invalid');
  if (withdrawText.trim() !== '') {
    const withdrawBody = parseBodyText(withdrawText);
    if (withdrawBody === null) {
      return errorJson(400, 'body_invalid', 'body_invalid');
    }
    const switchError = bodyCountryGuard(withdrawBody, country);
    if (switchError) return switchError;
  }
  const app = await actor.db.prepare(
    `SELECT ${APPLICATION_COLUMNS} FROM job_applications ` +
    'WHERE id = ? AND applicant_id = ? AND country_code = ?',
  ).bind(applicationId, actor.user.id, country).first<JobApplicationRow>();
  if (!app) return applicationNotFound();
  if (!isRow(app) || app.id !== applicationId ||
      app.applicant_id !== actor.user.id || app.country_code !== country) {
    return applicationNotFound();
  }
  if (!appSane(app, country)) return internalError();
  const current = normalizeApplicationStatus(app.status);
  if (current === 'withdrawn') {
    return jsonNoStore({
      success: true, id: applicationId, status: 'withdrawn', unchanged: true,
    });
  }
  if (!canWithdrawStatus(current)) {
    return errorJson(409, 'status_transition_invalid', 'status_transition_invalid',
      { from: current, to: 'withdrawn' });
  }
  const now = Date.now();
  const history = historySane(app.status_history_json);
  if (history === null) return internalError();
  history.push({ status: 'withdrawn', at: now });
  const claimed = await actor.db.prepare(
    'UPDATE job_applications SET status = ?, status_history_json = ?, ' +
    'updated_at = ? WHERE id = ? AND applicant_id = ? AND country_code = ? ' +
    'AND status = ?',
  ).bind('withdrawn', JSON.stringify(history), now, applicationId,
    actor.user.id, country, app.status).run();
  const claimedChanges = metaChanges(claimed);
  if (claimedChanges === 0) {
    return errorJson(409, 'status_changed', 'status_changed');
  }
  if (claimedChanges !== 1) return internalError();
  return jsonNoStore({ success: true, id: applicationId, status: 'withdrawn' });
}

async function setScreeningQuestions(
  request: Request, env: Env, listingId: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/listings/${listingId}/screening-questions`);
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const switchError = bodyCountryGuard(body, country);
  if (switchError) return switchError;
  const clean = cleanScreeningQuestions(body.questions);
  if (!isRow(clean) || typeof clean.ok !== 'boolean' ||
      !Array.isArray(clean.questions) || !Array.isArray(clean.errors)) {
    return internalError();
  }
  if (!clean.ok) {
    return errorJson(422, 'screening_questions_invalid',
      'screening_questions_invalid', { errors: clean.errors });
  }
  const listing = await loadJobListing(actor.db, country, listingId, false);
  if (!listing || listing.seller_id !== actor.user.id) {
    return errorJson(403, 'owner_only', 'owner_only');
  }
  if (!isJobOffer(listing)) {
    return errorJson(400, 'job_offer_only', 'job_offer_only');
  }
  // Stored questions must be exactly the clean shape; a garbage legacy
  // value must not be silently rewritten/locked against.
  let storedQuestions: unknown;
  try { storedQuestions = JSON.parse(listing.screening_questions_json); }
  catch { return internalError(); }
  if (!Array.isArray(storedQuestions) || storedQuestions.length > 2 ||
      storedQuestions.some((q) => !cleanText(q, 300) || q === '')) {
    return internalError();
  }
  const oldQuestions = screeningQuestionsOf(listing);
  const changed = JSON.stringify(clean.questions) !== JSON.stringify(oldQuestions);
  if (changed) {
    const existing = await actor.db.prepare(
      'SELECT id, listing_id, country_code FROM job_applications WHERE listing_id = ? AND country_code = ? LIMIT 1',
    ).bind(listingId, country).first();
    if (existing !== null && existing !== undefined &&
        (!isRow(existing) || !cleanId(existing.id) ||
         (existing.listing_id !== undefined && existing.listing_id !== listingId) ||
         (existing.country_code !== undefined && existing.country_code !== country))) {
      return internalError();
    }
    if (existing) {
      return errorJson(409, 'screening_questions_locked', 'screening_questions_locked');
    }
  }
  // Conditional claim on the exact stored value: a concurrent rewrite
  // wins once, then applications are re-checked and rolled back if an
  // apply landed during the rewrite.
  const claimed = await actor.db.prepare(
    'UPDATE listings SET screening_questions_json = ?, updated_at = ? ' +
    'WHERE id = ? AND seller_id = ? AND country_code = ? ' +
    'AND screening_questions_json = ?',
  ).bind(JSON.stringify(clean.questions), Date.now(), listingId,
    actor.user.id, country, listing.screening_questions_json).run();
  const claimedChanges = metaChanges(claimed);
  if (claimedChanges === 0) {
    return errorJson(409, 'screening_questions_changed', 'screening_questions_changed');
  }
  if (claimedChanges !== 1) return internalError();
  if (changed) {
    const existing = await actor.db.prepare(
      'SELECT id, listing_id, country_code FROM job_applications WHERE listing_id = ? AND country_code = ? LIMIT 1',
    ).bind(listingId, country).first();
    if (existing !== null && existing !== undefined &&
        (!isRow(existing) || !cleanId(existing.id) ||
         (existing.listing_id !== undefined && existing.listing_id !== listingId) ||
         (existing.country_code !== undefined && existing.country_code !== country))) {
      return internalError();
    }
    if (existing) {
      const rolledBack = await actor.db.prepare(
        'UPDATE listings SET screening_questions_json = ?, updated_at = ? ' +
        'WHERE id = ? AND country_code = ? AND screening_questions_json = ?',
      ).bind(JSON.stringify(oldQuestions), Date.now(), listingId, country,
        JSON.stringify(clean.questions)).run();
      if (metaChanges(rolledBack) !== 1) return internalError();
      return errorJson(409, 'screening_questions_locked', 'screening_questions_locked');
    }
  }
  return jsonNoStore({ success: true, screening_questions: clean.questions });
}

async function noFeeJob(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/listings/${listingId}/no-fee-job`);
  if (!isActor(actor)) return actor.error;
  const switchError = queryCountryGuard(url, actor.user.country_code);
  if (switchError) return switchError;
  const listing = await loadJobListing(
    actor.db, actor.user.country_code, listingId, true);
  if (!listing) return listingNotFound();
  const noFee = validateNoFeeJob(listing);
  if (!isRow(noFee) || typeof noFee.ok !== 'boolean' ||
      !Array.isArray(noFee.problems) ||
      noFee.problems.some((p) => !cleanText(p, 100))) return internalError();
  return jsonNoStore({ listing_id: listingId, ...noFee });
}

// --- Router ------------------------------------------------------------------

function safeDecode(segment: string): string | null {
  try { return decodeURIComponent(segment); } catch { return null; }
}
function cleanPathId(segment: string): string | null {
  const id = safeDecode(segment);
  return id !== null && cleanId(id) ? id : null;
}

/** Returns a Response for jobs routes, or null when not ours. */
export async function handleJobsRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  try {
    return await handleJobsRouteInner(request, env, url);
  } catch {
    // Containment: a DB/auth/helper throw is a generic 500, never an
    // uncaught exception leaking internals to the client.
    return internalError();
  }
}
async function handleJobsRouteInner(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  if (!isRow(request) || typeof request.method !== 'string' ||
      !isRow(url) || typeof url.pathname !== 'string') return internalError();
  const { pathname } = url;
  const rawMethod = request.method.toUpperCase();
  const method = rawMethod === 'HEAD' ? 'GET' : rawMethod;

  if (pathname === '/api/users/me/employer') {
    if (!['GET', 'PUT', 'DELETE'].includes(method)) {
      return methodNotAllowed(['GET', 'PUT', 'DELETE']);
    }
    return myEmployerProfile(request, env);
  }
  if (pathname === '/api/users/me/resume') {
    if (!['GET', 'PUT'].includes(method)) return methodNotAllowed(['GET', 'PUT']);
    return myResume(request, env);
  }
  if (pathname === '/api/users/me/job-applications') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return myApplications(request, env, url);
  }
  if (pathname === '/api/users/me/job-applicants') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return employerInbox(request, env, url);
  }
  const employerMatch = pathname.match(/^\/api\/employers\/([^/]+)$/);
  if (employerMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = cleanPathId(employerMatch[1]!);
    if (id === null) return employerNotFound();
    return employerProfile(request, env, url, id);
  }
  const entityMatch = pathname.match(/^\/api\/entities\/([^/]+)\/([^/]+)$/);
  if (entityMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const kind = safeDecode(entityMatch[1]!);
    const slug = safeDecode(entityMatch[2]!);
    if (kind === null || slug === null || slug.length > 80 ||
        CONTROL_OR_BIDI_RE.test(slug) || slug.includes('/') ||
        slug.includes('\\') || slug.includes('..')) {
      return errorJson(404, 'entity_not_found', 'entity_not_found');
    }
    return entityPage(request, env, url, kind, slug);
  }
  const applicationsMatch = pathname.match(
    /^\/api\/listings\/([^/]+)\/applications$/);
  if (applicationsMatch) {
    const id = cleanPathId(applicationsMatch[1]!);
    if (id === null) return listingNotFound();
    if (method === 'POST') return applyToJob(request, env, id);
    if (method === 'GET') return listingApplicants(request, env, url, id);
    return methodNotAllowed(['GET', 'POST']);
  }
  const screeningMatch = pathname.match(
    /^\/api\/listings\/([^/]+)\/screening-questions$/);
  if (screeningMatch) {
    if (method !== 'PUT') return methodNotAllowed(['PUT']);
    const id = cleanPathId(screeningMatch[1]!);
    if (id === null) return listingNotFound();
    return setScreeningQuestions(request, env, id);
  }
  const noFeeMatch = pathname.match(/^\/api\/listings\/([^/]+)\/no-fee-job$/);
  if (noFeeMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = cleanPathId(noFeeMatch[1]!);
    if (id === null) return listingNotFound();
    return noFeeJob(request, env, url, id);
  }
  const applicationMatch = pathname.match(/^\/api\/job-applications\/([^/]+)$/);
  if (applicationMatch) {
    const id = cleanPathId(applicationMatch[1]!);
    if (id === null) return applicationNotFound();
    if (method === 'PATCH') return updateApplicationStatus(request, env, url, id);
    if (method === 'DELETE') return withdrawApplication(request, env, id);
    return methodNotAllowed(['PATCH', 'DELETE']);
  }
  const withdrawMatch = pathname.match(
    /^\/api\/job-applications\/([^/]+)\/withdraw$/);
  if (withdrawMatch) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const id = cleanPathId(withdrawMatch[1]!);
    if (id === null) return applicationNotFound();
    return withdrawApplication(request, env, id);
  }
  return null;
}
