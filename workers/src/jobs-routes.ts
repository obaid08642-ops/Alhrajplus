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

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    // Read-then-cap: content-length alone is bypassed by chunked bodies.
    const text = await request.text();
    if (text.length > 65536) return null;
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>) : null;
  } catch { return null; }
}

async function requireActor(
  request: Request, env: Env, action: string, pathname: string,
): Promise<Actor | { error: Response }> {
  const auth = await authenticateRequest(request, env);
  if (auth.state === 'none' || auth.state === 'invalid') {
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
    'SELECT id, country_code, display_name, role, status, deleted_at, ' +
    'created_at, email_verified_at, phone_verified_at FROM users WHERE id = ?',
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
const isActor = (v: Actor | { error: Response }): v is Actor => !('error' in v);

/** Private surfaces: a client-supplied country may echo the account
 *  country but never move the action to another market. */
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

async function blockedBetween(
  db: D1Database, a: string, b: string, country: string,
): Promise<boolean> {
  const row = await db.prepare(
    'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
    '((blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?))',
  ).bind(country, a, b, b, a).first<{ x: number }>();
  return row !== null;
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
  return (publicOnly
    ? stmt.bind(id, country, Date.now())
    : stmt.bind(id, country)).first<JobListingRow>();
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
  // A blocked viewer (either direction) gets the same 404 as a missing
  // employer; guests have no identity to block-check.
  const auth = await authenticateRequest(request, env);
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
  const profile = await db.prepare(
    'SELECT user_id, country_code, company_name, about, employer_type, ' +
    'company_size, sector, logo_url, city_id FROM employer_profiles ' +
    'WHERE user_id = ? AND country_code = ?',
  ).bind(employerId, country).first<EmployerProfileRow>();
  const { results } = await db.prepare(
    `SELECT ${JOB_LISTING_COLUMNS} FROM listings l ` +
    'JOIN categories c ON c.id = l.category_id AND c.country_code = l.country_code ' +
    "WHERE l.seller_id = ? AND l.country_code = ? AND c.slug = 'jobs' " +
    "AND l.status = 'active' AND l.deleted_at IS NULL " +
    'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
    'ORDER BY l.created_at DESC, l.id DESC LIMIT 50',
  ).bind(employerId, country, Date.now()).all<JobListingRow>();
  const jobs = filterCountryRows<JobListingRow>(results, country)
    .filter((job) => isJobOffer(job));
  return json(employerProfileBody({ user, profile: profile ?? null, jobs }), 200, {
    'cache-control': explicit
      ? 'public, max-age=60, stale-while-revalidate=300' : 'private, max-age=60',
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
  const field = kind === 'compound' ? 'compound_name' : 'developer_name';
  const { results } = await db.prepare(
    'SELECT l.id, l.slug, l.title, l.price_minor, l.currency_code, ' +
    'l.city_id, l.country_code, l.seller_id, l.attrs_json FROM listings l ' +
    "WHERE l.country_code = ? AND l.status = 'active' AND l.deleted_at IS NULL " +
    'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
    `AND json_extract(l.attrs_json, '$.${field}') IS NOT NULL ` +
    `AND json_extract(l.attrs_json, '$.${field}') <> '' ` +
    'ORDER BY l.created_at DESC, l.id DESC LIMIT 500',
  ).bind(country, Date.now()).all<EntityListingRow>();
  const matched = filterCountryRows<EntityListingRow>(results, country).filter(
    (row) => entitySlug(String(parseAttrs(row)[field] ?? '')) === slug);
  if (!matched.length) {
    return errorJson(404, 'entity_not_found', 'entity_not_found');
  }
  const capsule = entityCapsule(matched);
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
      ? 'public, max-age=60, stale-while-revalidate=300' : 'private, max-age=60',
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
    return jsonNoStore(profile ?? null);
  }
  if (request.method === 'DELETE') {
    const res = await actor.db.prepare(
      'DELETE FROM employer_profiles WHERE user_id = ? AND country_code = ?',
    ).bind(actor.user.id, country).run();
    return jsonNoStore({ success: true, deleted: res.meta.changes > 0 });
  }
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const switchError = countrySwitchError(actor, body.country_code);
  if (switchError) return switchError;
  const valid = validateEmployerProfileInput(body);
  if (!valid.ok || !valid.value) {
    return errorJson(422, 'employer_profile_invalid', 'employer_profile_invalid',
      { errors: valid.errors });
  }
  if (valid.value.city_id) {
    const city = await actor.db.prepare(
      'SELECT id FROM locations WHERE id = ? AND country_code = ? AND is_active = 1',
    ).bind(valid.value.city_id, country).first();
    if (!city) return errorJson(400, 'city_not_in_country', 'city_not_in_country');
  }
  const now = Date.now();
  await actor.db.prepare(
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
  const profile = await actor.db.prepare(
    'SELECT user_id, country_code, company_name, about, employer_type, ' +
    'company_size, sector, logo_url, city_id, created_at, updated_at ' +
    'FROM employer_profiles WHERE user_id = ? AND country_code = ?',
  ).bind(actor.user.id, country).first();
  return jsonNoStore({ success: true, employer: profile });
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
    if (!row || !safeResumeUrl(row.url)) return jsonNoStore(null);
    return jsonNoStore({ ...row, url: safeResumeUrl(row.url) });
  }
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const switchError = countrySwitchError(actor, body.country_code);
  if (switchError) return switchError;
  const valid = validateResumeInput(body);
  if (!valid.ok || !valid.value) {
    return errorJson(422, 'resume_invalid', 'resume_invalid', { errors: valid.errors });
  }
  const now = Date.now();
  await actor.db.prepare(
    'INSERT INTO user_resumes (user_id, country_code, url, file_name, ' +
    'mime_type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(user_id) DO UPDATE SET url = excluded.url, ' +
    'file_name = excluded.file_name, mime_type = excluded.mime_type, ' +
    'updated_at = excluded.updated_at ' +
    'WHERE user_resumes.country_code = excluded.country_code',
  ).bind(actor.user.id, country, valid.value.url, valid.value.file_name,
    valid.value.mime_type, now, now).run();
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
  const length = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(length) && length > 65536) {
    return errorJson(400, 'body_invalid', 'body_invalid');
  }
  const text = await request.text().catch(() => '');
  let body: Record<string, unknown> = {};
  if (text.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return errorJson(400, 'body_invalid', 'body_invalid');
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return errorJson(400, 'body_invalid', 'body_invalid');
    }
  }
  const valid = validateApplicationInput(body);
  if (!valid.ok || !valid.value) {
    return errorJson(422, 'application_invalid', 'application_invalid',
      { errors: valid.errors });
  }
  const switchError = countrySwitchError(actor, valid.value.country_code);
  if (switchError) return switchError;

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
    resumeUrl = safeResumeUrl(saved?.url);
    resumeName = resumeName || saved?.file_name || '';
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
    if ((applied.meta?.changes ?? 0) === 0) {
      return errorJson(429, 'application_limit', 'application_limit');
    }
  } catch (err) {
    // Concurrent duplicate lost the UNIQUE race: replay the winner.
    if (!/unique|constraint/i.test(String((err as Error)?.message ?? err))) throw err;
    const winner = await actor.db.prepare(
      `SELECT ${APPLICATION_COLUMNS} FROM job_applications ` +
      'WHERE listing_id = ? AND applicant_id = ? AND country_code = ?',
    ).bind(listingId, actor.user.id, country).first<JobApplicationRow>();
    if (!winner) throw err;
    return jsonNoStore(publicApplication(winner, { already_applied: true }));
  }
  if (valid.value.resume_url) {
    // A freshly uploaded CV becomes the saved resume for next time.
    await actor.db.prepare(
      'INSERT INTO user_resumes (user_id, country_code, url, file_name, ' +
      'mime_type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(user_id) DO UPDATE SET url = excluded.url, ' +
      'file_name = excluded.file_name, updated_at = excluded.updated_at ' +
      'WHERE user_resumes.country_code = excluded.country_code',
    ).bind(actor.user.id, country, valid.value.resume_url,
      resumeName || 'resume', 'application/pdf', now, now).run();
  }
  const created = await actor.db.prepare(
    `SELECT ${APPLICATION_COLUMNS} FROM job_applications WHERE id = ? AND country_code = ?`,
  ).bind(id, country).first<JobApplicationRow>();
  return jsonNoStore(publicApplication(created!), 201);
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
  const page = parseApplicationPage(url.searchParams, { kind, country, cap });
  if ('error' in page) {
    return { error: errorJson(422, page.error, page.error) };
  }
  const cursorMode = page.cursor !== null;
  const allBinds: unknown[] = [country, ...binds];
  let sql =
    `SELECT ${APPLICATION_COLUMNS} FROM job_applications ` +
    `WHERE country_code = ? AND ${where}`;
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
  const { results } = await db.prepare(sql).bind(...allBinds)
    .all<JobApplicationRow>();
  const rows = filterCountryRows<JobApplicationRow>(results, country);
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
        })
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
  const placeholders = ids.map(() => '?').join(', ');
  const { results } = await db.prepare(
    'SELECT id, title, city_id, status, attrs_json FROM listings ' +
    `WHERE country_code = ? AND id IN (${placeholders})`,
  ).bind(country, ...ids).all<{
    id: string; title: string; city_id: string; status: string; attrs_json: string;
  }>();
  for (const row of results) out.set(row.id, row);
  return out;
}

async function myApplications(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', '/api/users/me/job-applications');
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(
    actor, url.searchParams.get('country_code') ?? url.searchParams.get('country'));
  if (switchError) return switchError;
  const country = actor.user.country_code;
  const page = await applicationPage(
    actor.db, country, 'my-applications', 'applicant_id = ?',
    [actor.user.id], url, 200);
  if ('error' in page) return page.error;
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
    const placeholders = ids.map(() => '?').join(', ');
    const { results } = await actor.db.prepare(
      'SELECT id, display_name, status, email_verified_at, ' +
      'phone_verified_at FROM users ' +
      `WHERE country_code = ? AND id IN (${placeholders})`,
    ).bind(country, ...ids).all<{
      id: string; display_name: string; status: string;
      email_verified_at: number | null; phone_verified_at: number | null;
    }>();
    for (const u of results) {
      // Banned/suspended applicant: no name/verified disclosure.
      users.set(u.id, u.status !== 'active'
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
  return pageResponse(page, await applicantCards(actor, page.rows));
}

async function employerInbox(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', '/api/users/me/job-applicants');
  if (!isActor(actor)) return actor.error;
  const switchError = countrySwitchError(
    actor, url.searchParams.get('country_code') ?? url.searchParams.get('country'));
  if (switchError) return switchError;
  const country = actor.user.country_code;
  const page = await applicationPage(
    actor.db, country, 'employer-inbox', 'owner_id = ?',
    [actor.user.id], url, 500);
  if ('error' in page) return page.error;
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
  const rawStatus = url.searchParams.get('status');
  let status = parseApplicationStatus(rawStatus);
  if (status === null) {
    const body = await readBody(request);
    status = parseApplicationStatus(body?.status);
    const switchError = countrySwitchError(actor, body?.country_code);
    if (switchError) return switchError;
  }
  if (status === null || status === 'withdrawn') {
    return errorJson(400, 'status_invalid', 'status_invalid');
  }
  const app = await actor.db.prepare(
    `SELECT ${APPLICATION_COLUMNS} FROM job_applications ` +
    'WHERE id = ? AND owner_id = ? AND country_code = ?',
  ).bind(applicationId, actor.user.id, country).first<JobApplicationRow>();
  if (!app) return applicationNotFound();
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
  const history = (() => {
    try {
      const parsed: unknown = JSON.parse(app.status_history_json);
      return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
  })();
  history.push({ status, at: now });
  // Atomic claim on the exact stored status: a concurrent transition
  // wins once; the loser gets 409, no double history entry.
  const claimed = await actor.db.prepare(
    'UPDATE job_applications SET status = ?, status_history_json = ?, ' +
    'updated_at = ? WHERE id = ? AND owner_id = ? AND country_code = ? ' +
    'AND status = ?',
  ).bind(status, JSON.stringify(history), now, applicationId,
    actor.user.id, country, app.status).run();
  if (claimed.meta.changes === 0) {
    return errorJson(409, 'status_changed', 'status_changed');
  }
  // Notification delivery is Phase 6; the status change itself is the
  // durable record the applicant list reads (no silent employer).
  return jsonNoStore({ success: true, id: applicationId, status });
}

async function withdrawApplication(
  request: Request, env: Env, applicationId: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/job-applications/${applicationId}`);
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  const app = await actor.db.prepare(
    `SELECT ${APPLICATION_COLUMNS} FROM job_applications ` +
    'WHERE id = ? AND applicant_id = ? AND country_code = ?',
  ).bind(applicationId, actor.user.id, country).first<JobApplicationRow>();
  if (!app) return applicationNotFound();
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
  const history = (() => {
    try {
      const parsed: unknown = JSON.parse(app.status_history_json);
      return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
  })();
  history.push({ status: 'withdrawn', at: now });
  const claimed = await actor.db.prepare(
    'UPDATE job_applications SET status = ?, status_history_json = ?, ' +
    'updated_at = ? WHERE id = ? AND applicant_id = ? AND country_code = ? ' +
    'AND status = ?',
  ).bind('withdrawn', JSON.stringify(history), now, applicationId,
    actor.user.id, country, app.status).run();
  if (claimed.meta.changes === 0) {
    return errorJson(409, 'status_changed', 'status_changed');
  }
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
  const switchError = countrySwitchError(actor, body.country_code);
  if (switchError) return switchError;
  const clean = cleanScreeningQuestions(body.questions);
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
  const oldQuestions = screeningQuestionsOf(listing);
  const changed = JSON.stringify(clean.questions) !== JSON.stringify(oldQuestions);
  if (changed) {
    const existing = await actor.db.prepare(
      'SELECT id FROM job_applications WHERE listing_id = ? AND country_code = ? LIMIT 1',
    ).bind(listingId, country).first();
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
  if (claimed.meta.changes === 0) {
    return errorJson(409, 'screening_questions_changed', 'screening_questions_changed');
  }
  if (changed) {
    const existing = await actor.db.prepare(
      'SELECT id FROM job_applications WHERE listing_id = ? AND country_code = ? LIMIT 1',
    ).bind(listingId, country).first();
    if (existing) {
      await actor.db.prepare(
        'UPDATE listings SET screening_questions_json = ?, updated_at = ? ' +
        'WHERE id = ? AND country_code = ? AND screening_questions_json = ?',
      ).bind(JSON.stringify(oldQuestions), Date.now(), listingId, country,
        JSON.stringify(clean.questions)).run();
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
  const switchError = countrySwitchError(
    actor, url.searchParams.get('country_code') ?? url.searchParams.get('country'));
  if (switchError) return switchError;
  const listing = await loadJobListing(
    actor.db, actor.user.country_code, listingId, true);
  if (!listing) return listingNotFound();
  return jsonNoStore({ listing_id: listingId, ...validateNoFeeJob(listing) });
}

// --- Router ------------------------------------------------------------------

function safeDecode(segment: string): string | null {
  try { return decodeURIComponent(segment); } catch { return null; }
}

/** Returns a Response for jobs routes, or null when not ours. */
export async function handleJobsRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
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
    const id = safeDecode(employerMatch[1]!);
    if (id === null) return employerNotFound();
    return employerProfile(request, env, url, id);
  }
  const entityMatch = pathname.match(/^\/api\/entities\/([^/]+)\/([^/]+)$/);
  if (entityMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const kind = safeDecode(entityMatch[1]!);
    const slug = safeDecode(entityMatch[2]!);
    if (kind === null || slug === null) {
      return errorJson(404, 'entity_not_found', 'entity_not_found');
    }
    return entityPage(request, env, url, kind, slug);
  }
  const applicationsMatch = pathname.match(
    /^\/api\/listings\/([^/]+)\/applications$/);
  if (applicationsMatch) {
    const id = safeDecode(applicationsMatch[1]!);
    if (id === null) return listingNotFound();
    if (method === 'POST') return applyToJob(request, env, id);
    if (method === 'GET') return listingApplicants(request, env, url, id);
    return methodNotAllowed(['GET', 'POST']);
  }
  const screeningMatch = pathname.match(
    /^\/api\/listings\/([^/]+)\/screening-questions$/);
  if (screeningMatch) {
    if (method !== 'PUT') return methodNotAllowed(['PUT']);
    const id = safeDecode(screeningMatch[1]!);
    if (id === null) return listingNotFound();
    return setScreeningQuestions(request, env, id);
  }
  const noFeeMatch = pathname.match(/^\/api\/listings\/([^/]+)\/no-fee-job$/);
  if (noFeeMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = safeDecode(noFeeMatch[1]!);
    if (id === null) return listingNotFound();
    return noFeeJob(request, env, url, id);
  }
  const applicationMatch = pathname.match(/^\/api\/job-applications\/([^/]+)$/);
  if (applicationMatch) {
    const id = safeDecode(applicationMatch[1]!);
    if (id === null) return applicationNotFound();
    if (method === 'PATCH') return updateApplicationStatus(request, env, url, id);
    if (method === 'DELETE') return withdrawApplication(request, env, id);
    return methodNotAllowed(['PATCH', 'DELETE']);
  }
  const withdrawMatch = pathname.match(
    /^\/api\/job-applications\/([^/]+)\/withdraw$/);
  if (withdrawMatch) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const id = safeDecode(withdrawMatch[1]!);
    if (id === null) return applicationNotFound();
    return withdrawApplication(request, env, id);
  }
  return null;
}
