// Phase 2 jobs pure logic: employer/entity projection, job-application
// validation + status machine, screening questions, resume URL safety,
// and the \u00ab\u0648\u0638\u064a\u0641\u0629 \u0628\u0644\u0627 \u0631\u0633\u0648\u0645\u00bb (no-fee job) rule. Ported from the legacy
// backend (job_applications.py, novel3.validate_no_fee_job,
// server.py _enforce_no_fee_job + ResumeIn/JobApplicationIn contracts).
// No Cloudflare APIs: shared by jobs-routes.ts and node tests.
//
// Product rules encoded here:
//   * applying is always free for the seeker; an employer offer must
//     disclose salary + work place + work type and must never ask the
//     seeker for money (fee-request text is a hard problem, not a hint);
//   * duplicate apply returns the existing application (DB unique key
//     on (listing_id, applicant_id) in migration 0008 backs this);
//   * status moves submitted -> viewed -> shortlisted -> hired, with
//     rejected reachable from any open state; the applicant may withdraw
//     from any open state; terminal states never move again;
//   * contact info (phone/email/links/handles) is masked out of cover
//     notes, screening Q&A and employer about text before storage, and
//     resume URLs are revalidated on every read (legacy rows can carry
//     javascript:/userinfo shapes that predate validation).
import { normalizeArabic } from './logic.mjs';

export const MAX_SCREENING_QUESTIONS = 2;
export const APPLICATION_STATUSES = Object.freeze([
  'submitted', 'viewed', 'shortlisted', 'rejected', 'hired', 'withdrawn',
]);
const LEGACY_STATUS = Object.freeze({
  reviewing: 'viewed', accepted: 'hired', interview: 'shortlisted',
});
export const STATUS_LABELS_AR = Object.freeze({
  submitted: '\u062a\u0645 \u0625\u0631\u0633\u0627\u0644 \u0637\u0644\u0628\u0643',
  viewed: '\u0627\u0637\u0651\u0644\u0639 \u0635\u0627\u062d\u0628 \u0627\u0644\u0639\u0645\u0644 \u0639\u0644\u0649 \u0637\u0644\u0628\u0643',
  shortlisted: '\u0623\u0646\u062a \u0641\u064a \u0627\u0644\u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u0645\u062e\u062a\u0635\u0631\u0629',
  rejected: '\u0644\u0645 \u064a\u062a\u0645 \u0627\u062e\u062a\u064a\u0627\u0631\u0643 \u0644\u0647\u0630\u0647 \u0627\u0644\u0648\u0638\u064a\u0641\u0629',
  hired: '\u062a\u0645 \u0642\u0628\u0648\u0644\u0643 \u0641\u064a \u0627\u0644\u0648\u0638\u064a\u0641\u0629',
  withdrawn: '\u0633\u062d\u0628\u062a \u0637\u0644\u0628\u0643',
});
const TRANSITIONS = Object.freeze({
  submitted: Object.freeze(['viewed', 'shortlisted', 'rejected', 'hired']),
  viewed: Object.freeze(['shortlisted', 'rejected', 'hired']),
  shortlisted: Object.freeze(['rejected', 'hired']),
  rejected: Object.freeze([]),
  hired: Object.freeze([]),
  withdrawn: Object.freeze([]),
});
export const OPEN_STATUSES = Object.freeze(['submitted', 'viewed', 'shortlisted']);

/** Read-side normalization: legacy names map forward, unknown stored
 *  values read as 'submitted' (legacy behaviour for old rows). */
export function normalizeApplicationStatus(raw) {
  const s = String(raw ?? 'submitted').trim().toLowerCase();
  return LEGACY_STATUS[s] ?? (APPLICATION_STATUSES.includes(s) ? s : 'submitted');
}

/** Write-side (PATCH) parsing: garbage is null, never a silent no-op
 *  success. 'withdrawn' is applicant-only and rejected here by caller. */
export function parseApplicationStatus(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (LEGACY_STATUS[s]) return LEGACY_STATUS[s];
  return APPLICATION_STATUSES.includes(s) ? s : null;
}

export function canTransitionStatus(current, next) {
  return (TRANSITIONS[normalizeApplicationStatus(current)] ?? []).includes(next);
}
export function canWithdrawStatus(current) {
  return OPEN_STATUSES.includes(normalizeApplicationStatus(current));
}

// ---------------------------------------------------------------------------
// Contact masking (legacy public_replies.mask_contact_info, destructive:
// the stored text is the masked text).
// ---------------------------------------------------------------------------
const MASK = '***';
const LINK_RE = /(https?:\/\/|www\.)[^\s]+/gi;
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/g;
const PHONE_RE = /\+?\d[\d\s\-()]{6,}\d/g;
const HANDLE_RE = /@[A-Za-z0-9_]{3,}/g;

export function maskContactInfo(text) {
  return String(text ?? '')
    .replace(LINK_RE, MASK)
    .replace(EMAIL_RE, MASK)
    .replace(PHONE_RE, MASK)
    .replace(HANDLE_RE, MASK)
    .trim();
}

// ---------------------------------------------------------------------------
// Resume URL safety (legacy validate_resume_url / safe_resume_url).
// ---------------------------------------------------------------------------
export function validateResumeUrl(raw) {
  const url = typeof raw === 'string' ? raw.trim() : '';
  if (!url || url.length > 2000 || /[\u0000-\u0020\u007f]/.test(url)) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      !parsed.hostname || parsed.username || parsed.password) return null;
  return url;
}
export const safeResumeUrl = validateResumeUrl;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function cleanText(raw, max) {
  return typeof raw === 'string' ? raw.trim().slice(0, max) : '';
}

/** PUT /api/users/me/resume body (legacy ResumeIn). */
export function validateResumeInput(body) {
  if (!isPlainObject(body)) return { ok: false, errors: ['body_not_object'] };
  const errors = [];
  const url = validateResumeUrl(body.resume_url ?? body.url);
  if (!url) errors.push('resume_url_invalid');
  const fileName = cleanText(body.file_name ?? 'resume', 180) || 'resume';
  if (body.file_name !== undefined && typeof body.file_name !== 'string') {
    errors.push('file_name_invalid');
  }
  const mimeType = cleanText(body.mime_type ?? 'application/pdf', 120) ||
    'application/pdf';
  if (body.mime_type !== undefined && typeof body.mime_type !== 'string') {
    errors.push('mime_type_invalid');
  }
  return errors.length
    ? { ok: false, errors }
    : { ok: true, errors, value: { url, file_name: fileName, mime_type: mimeType } };
}

/** POST /api/listings/{id}/applications body (legacy JobApplicationIn).
 *  country_code is echoed back for the route's switch check only; it is
 *  never trusted as the application's country. */
export function validateApplicationInput(body) {
  if (body === undefined || body === null) body = {};
  if (!isPlainObject(body)) return { ok: false, errors: ['body_not_object'] };
  const errors = [];
  if (body.cover_note !== undefined &&
      (typeof body.cover_note !== 'string' || body.cover_note.length > 5000)) {
    errors.push('cover_note_invalid');
  }
  let resumeUrl = null;
  if (body.resume_url !== undefined && body.resume_url !== null &&
      String(body.resume_url).trim() !== '') {
    resumeUrl = validateResumeUrl(body.resume_url);
    if (!resumeUrl) errors.push('resume_url_invalid');
  }
  if (body.resume_file_name !== undefined &&
      (typeof body.resume_file_name !== 'string' ||
       body.resume_file_name.length > 180)) {
    errors.push('resume_file_name_invalid');
  }
  let answers = [];
  if (body.screening_answers !== undefined) {
    if (!Array.isArray(body.screening_answers) ||
        body.screening_answers.length > MAX_SCREENING_QUESTIONS ||
        body.screening_answers.some((a) => typeof a !== 'string')) {
      errors.push('screening_answers_invalid');
    } else {
      answers = body.screening_answers.map(
        (a) => maskContactInfo(a).slice(0, 1000));
    }
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    errors,
    value: {
      cover_note: maskContactInfo(body.cover_note ?? '').slice(0, 5000),
      resume_url: resumeUrl,
      resume_file_name: cleanText(body.resume_file_name ?? '', 180),
      screening_answers: answers,
      country_code: typeof body.country_code === 'string'
        ? body.country_code.trim().toUpperCase() : null,
    },
  };
}

// ---------------------------------------------------------------------------
// Screening questions: at most 2, each 1-300 chars, contact-masked both
// on write (clean) and on read (legacy rows may predate masking).
// ---------------------------------------------------------------------------
export function cleanScreeningQuestions(raw) {
  if (raw === undefined || raw === null) return { ok: true, errors: [], questions: [] };
  if (!Array.isArray(raw) || raw.length > MAX_SCREENING_QUESTIONS) {
    return { ok: false, errors: ['screening_questions_max_2'], questions: [] };
  }
  const questions = [];
  for (const q of raw) {
    if (typeof q !== 'string') {
      return { ok: false, errors: ['screening_question_invalid'], questions: [] };
    }
    const text = maskContactInfo(q);
    if (!text || text.length > 300) {
      return { ok: false, errors: ['screening_question_invalid'], questions: [] };
    }
    questions.push(text);
  }
  return { ok: true, errors: [], questions };
}

export function screeningQuestionsOf(row) {
  let raw = row?.screening_questions;
  if (raw === undefined && typeof row?.screening_questions_json === 'string') {
    try { raw = JSON.parse(row.screening_questions_json); } catch { raw = null; }
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, MAX_SCREENING_QUESTIONS)
    .filter((q) => typeof q === 'string')
    .map((q) => maskContactInfo(q).slice(0, 300))
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Job offer vs seeker + \u00ab\u0648\u0638\u064a\u0641\u0629 \u0628\u0644\u0627 \u0631\u0633\u0648\u0645\u00bb (no fees, ever).
// attrs is the listing attrs_json object (legacy custom_fields).
// ---------------------------------------------------------------------------
export function parseAttrs(row) {
  if (isPlainObject(row?.attrs)) return row.attrs;
  if (isPlainObject(row?.custom_fields)) return row.custom_fields;
  if (typeof row?.attrs_json === 'string') {
    try {
      const parsed = JSON.parse(row.attrs_json);
      return isPlainObject(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

export function isJobOffer(listing) {
  const slug = listing?.category_slug ?? listing?.category;
  if (slug !== 'jobs') return false;
  if (listing?.subcategory === 'job_seeker') return false;
  return parseAttrs(listing).post_type !== 'seeker';
}
export function isJobSeeker(listing) {
  const slug = listing?.category_slug ?? listing?.category;
  if (slug !== 'jobs') return false;
  return parseAttrs(listing).post_type === 'seeker' ||
    listing?.subcategory === 'job_seeker';
}

// Legacy novel3._FEE_PAT, run over normalizeArabic output (\u0629->\u0647 etc.).
const FEE_RE = /(\u0631\u0633\u0648\u0645\s*(\u062a\u0648\u0638\u064a\u0641|\u062a\u0642\u062f\u064a\u0645|\u062a\u0633\u062c\u064a\u0644|\u0645\u0642\u0627\u0628\u0644\u0647)|\u0627\u062f\u0641\u0639.{0,20}(\u0644\u0644\u062a\u0642\u062f\u064a\u0645|\u0644\u0644\u062d\u0635\u0648\u0644 \u0639\u0644\u0649 \u0627\u0644\u0648\u0638\u064a\u0641\u0647)|application fee|registration fee|pay.{0,20}to apply|\u062d\u0648\u0644.{0,20}(\u0631\u0633\u0648\u0645|\u0645\u0628\u0644\u063a).{0,20}(\u062a\u0648\u0638\u064a\u0641|\u0648\u0638\u064a\u0641\u0647))/;

export function jobFeeRequest(text) {
  return FEE_RE.test(normalizeArabic(String(text ?? '')));
}

function positiveNumber(v) {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * \u00ab\u0648\u0638\u064a\u0641\u0629 \u0628\u0644\u0627 \u0631\u0633\u0648\u0645\u00bb: an offer must disclose salary, work place and work
 * type, and must never ask the seeker for money. Returns the legacy
 * problem codes; badge only when clean. Seekers are exempt from the
 * salary disclosure but never from the fee ban.
 */
export function validateNoFeeJob(listing) {
  const attrs = parseAttrs(listing);
  const problems = [];
  const salary = positiveNumber(attrs.salary_min) ??
    positiveNumber(attrs.expected_salary_min) ??
    positiveNumber(attrs.salary_max) ??
    positiveNumber(listing?.price_minor) ??
    positiveNumber(listing?.price);
  if (!salary && !isJobSeeker(listing)) problems.push('salary_range_missing');
  const place = listing?.city_id || listing?.city ||
    attrs.work_location || attrs.location;
  if (!place) problems.push('work_place_missing');
  if (!(attrs.work_type || attrs.job_type || attrs.employment_type)) {
    problems.push('work_type_missing');
  }
  if (jobFeeRequest(`${listing?.title ?? ''} ${listing?.description ?? ''}`)) {
    problems.push('fee_request_forbidden');
  }
  const ok = problems.length === 0;
  return {
    ok,
    problems,
    badge: ok ? 'no_recruitment_fees_ever' : null,
    label_ar: '\u0648\u0638\u064a\u0641\u0629 \u0628\u0644\u0627 \u0631\u0633\u0648\u0645',
  };
}

/** Application deadline (attrs.application_deadline, ISO date/datetime).
 *  Date-only deadlines stay open through that day (UTC). Unparseable
 *  values never block applying (legacy behaviour). */
export function applicationDeadlinePassed(listing, nowMs = Date.now()) {
  const raw = parseAttrs(listing).application_deadline;
  if (!raw) return false;
  const day = new Date(String(raw));
  if (Number.isNaN(day.getTime())) return false;
  const now = new Date(nowMs);
  const dayUtc = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
  const nowUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return nowUtc > dayUtc;
}

// ---------------------------------------------------------------------------
// Employer profile (CRUD-lite) + public projection. Only allowlisted job
// attrs may leave the server: legacy/imported rows can carry contact
// keys (whatsapp/email/phone) in attrs and must never be echoed.
// ---------------------------------------------------------------------------
export const PUBLIC_JOB_ATTRS = Object.freeze([
  'post_type', 'company_name', 'employer_type', 'company_size',
  'job_title', 'industry', 'experience_level', 'application_deadline',
  'cv_required', 'salary', 'salary_min', 'salary_max', 'work_type',
  'gender_preference', 'nationality_preference',
]);

export function publicJobAttrs(attrs) {
  const out = {};
  if (!isPlainObject(attrs)) return out;
  for (const key of PUBLIC_JOB_ATTRS) {
    const v = attrs[key];
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[key] = v;
    }
  }
  return out;
}

export function validateEmployerProfileInput(body) {
  if (!isPlainObject(body)) return { ok: false, errors: ['body_not_object'] };
  const errors = [];
  const value = {};
  const companyName = cleanText(body.company_name, 120);
  if (companyName.length < 2) errors.push('company_name_invalid');
  else value.company_name = maskContactInfo(companyName);
  const about = body.about ?? body.description ?? '';
  if (typeof about !== 'string' || about.length > 2000) errors.push('about_invalid');
  else value.about = maskContactInfo(about).slice(0, 2000);
  for (const [field, max] of [['employer_type', 40], ['company_size', 40], ['sector', 80]]) {
    const v = body[field];
    if (v === undefined || v === null || v === '') value[field] = null;
    else if (typeof v !== 'string' || v.trim().length > max) errors.push(field + '_invalid');
    else value[field] = v.trim();
  }
  if (body.logo_url === undefined || body.logo_url === null || body.logo_url === '') {
    value.logo_url = null;
  } else {
    value.logo_url = validateResumeUrl(body.logo_url);
    if (!value.logo_url) errors.push('logo_url_invalid');
  }
  if (body.city_id === undefined || body.city_id === null || body.city_id === '') {
    value.city_id = null;
  } else if (typeof body.city_id !== 'string' || body.city_id.length > 128) {
    errors.push('city_id_invalid');
  } else value.city_id = body.city_id.trim();
  return errors.length ? { ok: false, errors } : { ok: true, errors, value };
}

/** Public employer card. No phone/email ever; account_verified is the
 *  account's own verification only, never an invented company badge. */
export function employerProfileBody({ user, profile, jobs }) {
  const offers = (jobs ?? []).map((job) => ({
    id: job.id,
    slug: job.slug ?? null,
    title: job.title,
    city_id: job.city_id,
    country_code: job.country_code,
    price_minor: job.price_minor ?? null,
    currency_code: job.currency_code,
    created_at: job.created_at,
    attrs: publicJobAttrs(parseAttrs(job)),
    no_fee_job: validateNoFeeJob(job),
  }));
  const latestAttrs = offers.length ? offers[0].attrs : {};
  return {
    id: user.id,
    name: profile?.company_name ?? latestAttrs.company_name ??
      user.display_name ?? null,
    account_name: user.display_name ?? null,
    avatar_url: profile?.logo_url ?? null,
    about: profile?.about ?? null,
    employer_type: profile?.employer_type ?? latestAttrs.employer_type ?? null,
    company_size: profile?.company_size ?? latestAttrs.company_size ?? null,
    sector: profile?.sector ?? null,
    city_id: profile?.city_id ?? null,
    country_code: user.country_code,
    account_verified: Boolean(user.email_verified_at || user.phone_verified_at),
    member_since: user.created_at,
    active_jobs: offers,
    active_jobs_count: offers.length,
  };
}

// ---------------------------------------------------------------------------
// Compound/developer entities (legacy GET /api/entities/{kind}/{slug}).
// ---------------------------------------------------------------------------
export const ENTITY_KINDS = Object.freeze(['compound', 'developer']);
export const ENTITY_MIN_LISTINGS = 5;
export const ENTITY_MIN_SELLERS = 2;

export function entitySlug(name) {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/** Price capsule, sample-gated: thin entities show counts, not medians. */
export function entityCapsule(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const prices = list
    .map((r) => positiveNumber(r?.price_minor ?? r?.price))
    .filter((p) => p !== null)
    .sort((a, b) => a - b);
  const sellers = new Set(list.map((r) => r?.seller_id ?? r?.user_id).filter(Boolean));
  const gated = list.length < ENTITY_MIN_LISTINGS ||
    sellers.size < ENTITY_MIN_SELLERS || prices.length < 3;
  let median = null;
  if (!gated) {
    const mid = Math.floor(prices.length / 2);
    median = prices.length % 2 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2;
  }
  return {
    listing_count: list.length,
    distinct_sellers: sellers.size,
    priced_count: prices.length,
    median_asking_price_minor: median,
    gated,
    label_ar: '\u0648\u0633\u064a\u0637 \u0623\u0633\u0639\u0627\u0631 \u0645\u0639\u0644\u0646\u0629 \u062f\u0627\u062e\u0644 \u0627\u0644\u0643\u064a\u0627\u0646 \u2014 \u0644\u064a\u0633\u062a \u0623\u0633\u0639\u0627\u0631 \u0628\u064a\u0639 \u0645\u0624\u0643\u062f\u0629',
  };
}

// ---------------------------------------------------------------------------
// Application projection + paging (legacy offset + opt-in cursor).
// ---------------------------------------------------------------------------
function parseJsonArray(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function publicApplication(row, extra = {}) {
  const status = normalizeApplicationStatus(row.status);
  return {
    id: row.id,
    listing_id: row.listing_id,
    applicant_id: row.applicant_id,
    owner_id: row.owner_id,
    country_code: row.country_code,
    resume_url: safeResumeUrl(row.resume_url),
    resume_file_name: row.resume_file_name ?? '',
    cover_note: row.cover_note ?? '',
    screening_questions: screeningQuestionsOf(row),
    screening_answers: parseJsonArray(
      row.screening_answers ?? row.screening_answers_json)
      .filter((a) => typeof a === 'string')
      .map((a) => maskContactInfo(a).slice(0, 1000)),
    status,
    status_label_ar: STATUS_LABELS_AR[status],
    status_history: parseJsonArray(row.status_history ?? row.status_history_json),
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...extra,
  };
}

function b64urlEncode(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}
function b64urlDecode(text) {
  const b64 = text.replaceAll('-', '+').replaceAll('_', '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  return new TextDecoder().decode(
    Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/** Cursor bound to country + list kind: replaying an EG cursor against
 *  SA (or another list) is an error, never a silent cross-country page. */
export function encodeApplicationCursor({ kind, country, created_at, id }) {
  return b64urlEncode(JSON.stringify(
    { v: 1, kind, country, created_at, id }));
}
export function decodeApplicationCursor(raw, { kind, country }) {
  if (typeof raw !== 'string' || !raw || raw.length > 512) return null;
  let parsed;
  try {
    parsed = JSON.parse(b64urlDecode(raw));
  } catch {
    return null;
  }
  if (!parsed || parsed.v !== 1 || parsed.kind !== kind ||
      parsed.country !== country || typeof parsed.id !== 'string' ||
      !parsed.id || typeof parsed.created_at !== 'number' ||
      !Number.isFinite(parsed.created_at)) return null;
  return parsed;
}

/**
 * Legacy paging contract: no cursor param -> offset page (bare list);
 * cursor="" -> first keyset page; cursor=<opaque> -> next page.
 * Malformed limit/offset/cursor are errors, never silently widened.
 */
export function parseApplicationPage(params, { kind, country, cap = 500 } = {}) {
  const get = (k) => (typeof params?.get === 'function'
    ? params.get(k) : params?.[k] ?? null);
  const rawLimit = get('limit');
  const rawOffset = get('offset');
  let limit = 100;
  let offset = 0;
  if (rawLimit !== null && rawLimit !== undefined && String(rawLimit).trim() !== '') {
    limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1) return { error: 'limit_invalid' };
    limit = Math.min(limit, cap);
  }
  if (rawOffset !== null && rawOffset !== undefined && String(rawOffset).trim() !== '') {
    offset = Number(rawOffset);
    if (!Number.isInteger(offset) || offset < 0 || offset > 10000) {
      return { error: 'offset_invalid' };
    }
  }
  const rawCursor = get('cursor');
  if (rawCursor === null || rawCursor === undefined) {
    return { limit, offset, cursor: null };
  }
  if (rawCursor === '') return { limit, offset: 0, cursor: '' };
  const decoded = decodeApplicationCursor(rawCursor, { kind, country });
  if (!decoded) return { error: 'cursor_invalid' };
  return { limit, offset: 0, cursor: decoded };
}
