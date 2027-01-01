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

// Malformed-input hardening (2026-12-22): stored/legacy rows and request
// bodies are untrusted shapes. Throwing getters, prototype keys
// ('constructor'/'__proto__'), coerced numbers and Arabic-Indic digit
// contact info must fail closed, never throw or leak.
const THREW = Symbol('threw');
function get(obj, key) {
  try { return obj?.[key]; } catch { return THREW; }
}
function foldDigits(text) {
  return text.replace(/[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]/g, (c) => {
    const code = c.codePointAt(0);
    const base = code >= 0xff10 ? 0xff10 : code >= 0x06f0 ? 0x06f0 : 0x0660;
    return String(code - base);
  });
}
const ZERO_WIDTH_RE = /[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g;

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
  if (typeof raw !== 'string') return 'submitted';
  const s = raw.trim().toLowerCase();
  if (Object.hasOwn(LEGACY_STATUS, s)) return LEGACY_STATUS[s];
  return APPLICATION_STATUSES.includes(s) ? s : 'submitted';
}

/** Write-side (PATCH) parsing: garbage is null, never a silent no-op
 *  success. 'withdrawn' is applicant-only and rejected here by caller. */
export function parseApplicationStatus(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (Object.hasOwn(LEGACY_STATUS, s)) return LEGACY_STATUS[s];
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
const PHONE_RE = /\+?\d[\d\s\-().]{6,}\d/g;
const HANDLE_RE = /@[A-Za-z0-9_]{3,}/g;

export function maskContactInfo(text) {
  const raw = typeof text === 'string' ? text
    : (typeof text === 'number' && Number.isFinite(text)) ? String(text) : '';
  return foldDigits(raw.replace(ZERO_WIDTH_RE, ''))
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
  if (!url || url.length > 2000 || /[\u0000-\u0020\u007f\\]/.test(url)) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' ||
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
  const url = validateResumeUrl(get(body, 'resume_url') ?? get(body, 'url'));
  if (!url) errors.push('resume_url_invalid');
  const rawFileName = get(body, 'file_name');
  const fileName = cleanText(rawFileName ?? 'resume', 180) || 'resume';
  if (rawFileName !== undefined && typeof rawFileName !== 'string') {
    errors.push('file_name_invalid');
  }
  const rawMime = get(body, 'mime_type');
  const mimeType = cleanText(rawMime ?? 'application/pdf', 120) ||
    'application/pdf';
  if (rawMime !== undefined && typeof rawMime !== 'string') {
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
  const coverNote = get(body, 'cover_note');
  if (coverNote !== undefined &&
      (typeof coverNote !== 'string' || coverNote.length > 5000)) {
    errors.push('cover_note_invalid');
  }
  let resumeUrl = null;
  const rawResumeUrl = get(body, 'resume_url');
  if (rawResumeUrl !== undefined && rawResumeUrl !== null &&
      !(typeof rawResumeUrl === 'string' && rawResumeUrl.trim() === '')) {
    resumeUrl = validateResumeUrl(rawResumeUrl);
    if (!resumeUrl) errors.push('resume_url_invalid');
  }
  const resumeFileName = get(body, 'resume_file_name');
  if (resumeFileName !== undefined &&
      (typeof resumeFileName !== 'string' || resumeFileName.length > 180)) {
    errors.push('resume_file_name_invalid');
  }
  let answers = [];
  const rawAnswers = get(body, 'screening_answers');
  if (rawAnswers !== undefined) {
    let list = null;
    try {
      if (Array.isArray(rawAnswers) &&
          rawAnswers.length <= MAX_SCREENING_QUESTIONS &&
          rawAnswers.every((a) => typeof a === 'string')) list = rawAnswers;
    } catch { list = null; }
    if (!list) errors.push('screening_answers_invalid');
    else answers = list.map((a) => maskContactInfo(a).slice(0, 1000));
  }
  if (errors.length) return { ok: false, errors };
  const countryCode = get(body, 'country_code');
  return {
    ok: true,
    errors,
    value: {
      cover_note: maskContactInfo(coverNote ?? '').slice(0, 5000),
      resume_url: resumeUrl,
      resume_file_name: cleanText(resumeFileName ?? '', 180),
      screening_answers: answers,
      country_code: typeof countryCode === 'string'
        ? countryCode.trim().toUpperCase() : null,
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
  let items;
  try { items = [...raw]; } catch {
    return { ok: false, errors: ['screening_question_invalid'], questions: [] };
  }
  for (const q of items) {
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
  let raw = get(row, 'screening_questions');
  const rawJson = get(row, 'screening_questions_json');
  if (raw === undefined && typeof rawJson === 'string') {
    try { raw = JSON.parse(rawJson); } catch { raw = null; }
  }
  if (!Array.isArray(raw)) return [];
  let items;
  try { items = [...raw]; } catch { return []; }
  return items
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
  const attrs = get(row, 'attrs');
  if (isPlainObject(attrs)) return attrs;
  const custom = get(row, 'custom_fields');
  if (isPlainObject(custom)) return custom;
  const attrsJson = get(row, 'attrs_json');
  if (typeof attrsJson === 'string') {
    try {
      const parsed = JSON.parse(attrsJson);
      return isPlainObject(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

export function isJobOffer(listing) {
  const slug = get(listing, 'category_slug') ?? get(listing, 'category');
  if (slug !== 'jobs') return false;
  if (get(listing, 'subcategory') === 'job_seeker') return false;
  return get(parseAttrs(listing), 'post_type') !== 'seeker';
}
export function isJobSeeker(listing) {
  const slug = get(listing, 'category_slug') ?? get(listing, 'category');
  if (slug !== 'jobs') return false;
  return get(parseAttrs(listing), 'post_type') === 'seeker' ||
    get(listing, 'subcategory') === 'job_seeker';
}

// Legacy novel3._FEE_PAT, run over normalizeArabic output (\u0629->\u0647 etc.).
const FEE_RE = /(\u0631\u0633\u0648\u0645\s*(\u062a\u0648\u0638\u064a\u0641|\u062a\u0642\u062f\u064a\u0645|\u062a\u0633\u062c\u064a\u0644|\u0645\u0642\u0627\u0628\u0644\u0647)|\u0627\u062f\u0641\u0639.{0,20}(\u0644\u0644\u062a\u0642\u062f\u064a\u0645|\u0644\u0644\u062d\u0635\u0648\u0644 \u0639\u0644\u0649 \u0627\u0644\u0648\u0638\u064a\u0641\u0647)|application fee|registration fee|pay.{0,20}to apply|\u062d\u0648\u0644.{0,20}(\u0631\u0633\u0648\u0645|\u0645\u0628\u0644\u063a).{0,20}(\u062a\u0648\u0638\u064a\u0641|\u0648\u0638\u064a\u0641\u0647))/;

export function jobFeeRequest(text) {
  if (typeof text !== 'string') return false;
  return FEE_RE.test(normalizeArabic(text.replace(ZERO_WIDTH_RE, '')));
}

function positiveNumber(v) {
  // Decimal only: hex/exponent/boolean/array shapes are not salaries
  // or prices; Arabic-Indic digits fold to ASCII first.
  let n = v;
  if (typeof v === 'string') {
    const folded = foldDigits(v.trim());
    if (!/^\d+(\.\d+)?$/.test(folded)) return null;
    n = Number(folded);
  }
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}
function presentText(v) {
  return (typeof v === 'string' && v.replace(ZERO_WIDTH_RE, '').trim() !== '') ||
    (typeof v === 'number' && Number.isFinite(v) && v !== 0);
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
  const salary = positiveNumber(get(attrs, 'salary_min')) ??
    positiveNumber(get(attrs, 'expected_salary_min')) ??
    positiveNumber(get(attrs, 'salary_max')) ??
    positiveNumber(get(listing, 'price_minor')) ??
    positiveNumber(get(listing, 'price'));
  if (!salary && !isJobSeeker(listing)) problems.push('salary_range_missing');
  const place = [get(listing, 'city_id'), get(listing, 'city'),
    get(attrs, 'work_location'), get(attrs, 'location')].find(presentText);
  if (!place) problems.push('work_place_missing');
  if (![get(attrs, 'work_type'), get(attrs, 'job_type'),
    get(attrs, 'employment_type')].some(presentText)) {
    problems.push('work_type_missing');
  }
  const title = get(listing, 'title');
  const description = get(listing, 'description');
  if (jobFeeRequest(`${typeof title === 'string' ? title : ''} ` +
      `${typeof description === 'string' ? description : ''}`)) {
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
  const raw = get(parseAttrs(listing), 'application_deadline');
  if (typeof raw !== 'string' || !raw) return false;
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return false;
  const day = new Date(raw);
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
  'post_type', 'company_name', 'employer_type', 'company_size', 'subcategory',
  'job_title', 'industry', 'experience_level', 'application_deadline',
  'cv_required', 'salary', 'salary_min', 'salary_max', 'work_type',
  'gender_preference', 'nationality_preference',
]);

export function publicJobAttrs(attrs) {
  const out = {};
  if (!isPlainObject(attrs)) return out;
  for (const key of PUBLIC_JOB_ATTRS) {
    const v = get(attrs, key);
    if (typeof v === 'string') out[key] = maskContactInfo(v).slice(0, 300);
    else if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
    else if (typeof v === 'boolean') out[key] = v;
  }
  return out;
}

export function validateEmployerProfileInput(body) {
  if (!isPlainObject(body)) return { ok: false, errors: ['body_not_object'] };
  const errors = [];
  const value = {};
  const companyName = cleanText(get(body, 'company_name'), 120)
    .replace(ZERO_WIDTH_RE, '').trim();
  if (companyName.length < 2) errors.push('company_name_invalid');
  else value.company_name = maskContactInfo(companyName);
  const about = get(body, 'about') ?? get(body, 'description') ?? '';
  if (typeof about !== 'string' || about.length > 2000) errors.push('about_invalid');
  else value.about = maskContactInfo(about).slice(0, 2000);
  for (const [field, max] of [['employer_type', 40], ['company_size', 40], ['sector', 80]]) {
    const v = get(body, field);
    if (v === undefined || v === null || v === '') value[field] = null;
    else if (typeof v !== 'string' || v.trim().length > max) errors.push(field + '_invalid');
    else value[field] = v.trim();
  }
  const logoUrl = get(body, 'logo_url');
  if (logoUrl === undefined || logoUrl === null || logoUrl === '') {
    value.logo_url = null;
  } else {
    value.logo_url = validateResumeUrl(logoUrl);
    if (!value.logo_url) errors.push('logo_url_invalid');
  }
  const cityId = get(body, 'city_id');
  if (cityId === undefined || cityId === null || cityId === '') {
    value.city_id = null;
  } else if (typeof cityId !== 'string' || cityId.length > 128) {
    errors.push('city_id_invalid');
  } else value.city_id = cityId.trim();
  return errors.length ? { ok: false, errors } : { ok: true, errors, value };
}

/** Public employer card. No phone/email ever; account_verified is the
 *  account's own verification only, never an invented company badge. */
export function employerProfileBody(input) {
  const user = isPlainObject(get(input, 'user')) ? get(input, 'user') : {};
  const profile = isPlainObject(get(input, 'profile')) ? get(input, 'profile') : {};
  const rawJobs = get(input, 'jobs');
  let jobList = [];
  try { if (Array.isArray(rawJobs)) jobList = [...rawJobs]; } catch { jobList = []; }
  const offers = jobList.filter(isPlainObject).map((job) => ({
    id: get(job, 'id') ?? null,
    slug: get(job, 'slug') ?? null,
    title: get(job, 'title') ?? null,
    subcategory: publicJobAttrs(parseAttrs(job)).subcategory ?? null,
    city: typeof get(job, 'city_name') === 'string'
      ? maskContactInfo(get(job, 'city_name')) : null,
    city_id: get(job, 'city_id') ?? null,
    country_code: get(job, 'country_code') ?? null,
    price_minor: get(job, 'price_minor') ?? null,
    currency_code: get(job, 'currency_code') ?? null,
    created_at: get(job, 'created_at') ?? null,
    attrs: publicJobAttrs(parseAttrs(job)),
    no_fee_job: validateNoFeeJob(job),
  }));
  const latestAttrs = offers.length ? offers[0].attrs : {};
  const masked = (v) => (typeof v === 'string' ? maskContactInfo(v) : null);
  return {
    id: get(user, 'id') ?? null,
    name: masked(get(profile, 'company_name')) ?? latestAttrs.company_name ??
      masked(get(user, 'display_name')),
    account_name: masked(get(user, 'display_name')),
    // Revalidate on read: legacy rows can carry javascript:/userinfo.
    avatar_url: safeResumeUrl(get(profile, 'logo_url')),
    about: masked(get(profile, 'about')),
    employer_type: get(profile, 'employer_type') ?? latestAttrs.employer_type ?? null,
    company_size: get(profile, 'company_size') ?? latestAttrs.company_size ?? null,
    sector: get(profile, 'sector') ?? null,
    city: typeof get(input, 'city_name') === 'string'
      ? masked(get(input, 'city_name')) : null,
    city_id: get(profile, 'city_id') ?? null,
    country_code: get(user, 'country_code') ?? null,
    account_verified: Boolean(get(user, 'email_verified_at') ||
      get(user, 'phone_verified_at')),
    member_since: get(user, 'created_at') ?? null,
    active_jobs: offers,
    // Real total across every page, never just this page's length.
    active_jobs_count: Number.isSafeInteger(get(input, 'jobs_total')) &&
        get(input, 'jobs_total') >= offers.length
      ? get(input, 'jobs_total') : offers.length,
    jobs_limit: Number.isSafeInteger(get(input, 'jobs_limit'))
      ? get(input, 'jobs_limit') : offers.length,
    jobs_offset: Number.isSafeInteger(get(input, 'jobs_offset'))
      ? get(input, 'jobs_offset') : 0,
    jobs_has_more: get(input, 'jobs_has_more') === true,
  };
}

// ---------------------------------------------------------------------------
// Compound/developer entities (legacy GET /api/entities/{kind}/{slug}).
// ---------------------------------------------------------------------------
export const ENTITY_KINDS = Object.freeze(['compound', 'developer']);
export const ENTITY_MIN_LISTINGS = 5;
export const ENTITY_MIN_SELLERS = 2;

export function entitySlug(name) {
  const raw = typeof name === 'string' ? name
    : (typeof name === 'number' && Number.isFinite(name)) ? String(name) : '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/** Price capsule, sample-gated: thin entities show counts, not medians. */
export function entityCapsule(rows) {
  let list = [];
  try { if (Array.isArray(rows)) list = [...rows]; } catch { list = []; }
  const prices = list
    .map((r) => positiveNumber(get(r, 'price_minor') ?? get(r, 'price')))
    .filter((p) => p !== null)
    .sort((a, b) => a - b);
  const sellers = new Set(list
    .map((r) => get(r, 'seller_id') ?? get(r, 'user_id'))
    .filter((v) => (typeof v === 'string' && v.trim() !== '') ||
      (typeof v === 'number' && Number.isFinite(v))));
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
  if (Array.isArray(raw)) { try { return [...raw]; } catch { return []; } }
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function publicApplication(row, extra = {}) {
  const safeRow = isPlainObject(row) ? row : {};
  const status = normalizeApplicationStatus(get(safeRow, 'status'));
  const history = parseJsonArray(
    get(safeRow, 'status_history') ?? get(safeRow, 'status_history_json'))
    .filter(isPlainObject)
    .map((entry) => {
      const out = {};
      for (const key of Object.keys(entry)) {
        if (key === '__proto__' || key === 'constructor') continue;
        const v = get(entry, key);
        if (typeof v === 'string') out[key] = maskContactInfo(v).slice(0, 300);
        else if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
        else if (typeof v === 'boolean' || v === null) out[key] = v;
      }
      return out;
    });
  // extra adds fields; it must never override the projection itself.
  const safeExtra = isPlainObject(extra) ? extra : {};
  return {
    ...safeExtra,
    id: get(safeRow, 'id') ?? null,
    listing_id: get(safeRow, 'listing_id') ?? null,
    applicant_id: get(safeRow, 'applicant_id') ?? null,
    owner_id: get(safeRow, 'owner_id') ?? null,
    country_code: get(safeRow, 'country_code') ?? null,
    resume_url: safeResumeUrl(get(safeRow, 'resume_url')),
    resume_file_name: typeof get(safeRow, 'resume_file_name') === 'string'
      ? get(safeRow, 'resume_file_name') : '',
    cover_note: maskContactInfo(get(safeRow, 'cover_note')).slice(0, 5000),
    screening_questions: screeningQuestionsOf(safeRow),
    screening_answers: parseJsonArray(
      get(safeRow, 'screening_answers') ?? get(safeRow, 'screening_answers_json'))
      .filter((a) => typeof a === 'string')
      .map((a) => maskContactInfo(a).slice(0, 1000)),
    status,
    status_label_ar: STATUS_LABELS_AR[status],
    status_history: history,
    created_at: get(safeRow, 'created_at') ?? null,
    updated_at: get(safeRow, 'updated_at') ?? null,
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
export function encodeApplicationCursor(input) {
  const kind = get(input, 'kind');
  const country = get(input, 'country');
  const createdAt = get(input, 'created_at');
  const id = get(input, 'id');
  if (typeof kind !== 'string' || !kind || kind.length > 64 ||
      typeof country !== 'string' || !country || country.length > 8 ||
      typeof createdAt !== 'number' || !Number.isFinite(createdAt) ||
      typeof id !== 'string' || !id || id.length > 128) return null;
  return b64urlEncode(JSON.stringify(
    { v: 1, kind, country, created_at: createdAt, id }));
}
export function decodeApplicationCursor(raw, options) {
  const kind = get(options, 'kind');
  const country = get(options, 'country');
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
export function parseApplicationPage(params, options = {}) {
  const kind = get(options, 'kind');
  const country = get(options, 'country');
  const rawCap = get(options, 'cap');
  const cap = (typeof rawCap === 'number' && Number.isInteger(rawCap) && rawCap >= 1)
    ? Math.min(rawCap, 500) : 500;
  const read = (k) => {
    try {
      const getter = get(params, 'get');
      return typeof getter === 'function' ? getter.call(params, k)
        : get(params, k) ?? null;
    } catch { return THREW; }
  };
  const parseCount = (raw) => {
    if (typeof raw === 'number') return raw;
    if (typeof raw !== 'string') return NaN;
    const folded = foldDigits(raw.trim());
    return /^\d+$/.test(folded) ? Number(folded) : NaN;
  };
  const rawLimit = read('limit');
  const rawOffset = read('offset');
  let limit = 100;
  let offset = 0;
  if (rawLimit !== null && rawLimit !== undefined &&
      !(typeof rawLimit === 'string' && rawLimit.trim() === '')) {
    limit = parseCount(rawLimit);
    if (!Number.isInteger(limit) || limit < 1) return { error: 'limit_invalid' };
    limit = Math.min(limit, cap);
  }
  if (rawOffset !== null && rawOffset !== undefined &&
      !(typeof rawOffset === 'string' && rawOffset.trim() === '')) {
    offset = parseCount(rawOffset);
    if (!Number.isInteger(offset) || offset < 0 || offset > 10000) {
      return { error: 'offset_invalid' };
    }
  }
  const rawCursor = read('cursor');
  if (rawCursor === null || rawCursor === undefined) {
    return { limit, offset, cursor: null };
  }
  if (rawCursor === '') return { limit, offset: 0, cursor: '' };
  const decoded = decodeApplicationCursor(rawCursor, { kind, country });
  if (!decoded) return { error: 'cursor_invalid' };
  return { limit, offset: 0, cursor: decoded };
}
