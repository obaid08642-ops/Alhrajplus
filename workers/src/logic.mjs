// Pure, dependency-free logic shared by the Worker (src/index.ts) and the
// node test suite. No Cloudflare APIs here: everything is unit-testable with
// plain `node --test`. Arabic handling uses unicode escapes only, so this
// file stays ASCII-clean for repo guards.

// ---------------------------------------------------------------------------
// Arabic normalization for FTS5 (ported from workers-pilot/src/normalize.js,
// itself a port of backend chat_safety/search folding). The app layer writes
// listings.title_norm/desc_norm with this; SQL triggers mirror them to FTS5.
// ---------------------------------------------------------------------------
const INVISIBLE = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;
const DIACRITICS = /[\u064b-\u065f\u0670\u0640]/g; // harakat + superscript alef + tatweel

export function normalizeArabic(text) {
  let s = String(text ?? '').normalize('NFKC').replace(INVISIBLE, '').replace(DIACRITICS, '');
  // Arabic-Indic and Extended Arabic-Indic digits -> ASCII digits.
  s = s.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660));
  s = s.replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
  s = s
    .replace(/[\u0623\u0625\u0622]/g, '\u0627') // hamza/madda alefs -> bare alef
    .replace(/\u0649/g, '\u064a') // alef maksura -> yaa
    .replace(/\u0629/g, '\u0647') // taa marbuta -> haa
    .replace(/\u0624/g, '\u0648') // waw hamza -> waw
    .replace(/\u0626/g, '\u064a'); // yaa hamza -> yaa
  return s.toLowerCase();
}

export function tokenize(text) {
  return normalizeArabic(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

// Dialect synonyms are taxonomy DATA, not code: Phase 2 loads them from the
// seeded taxonomy (legacy dialect_candidates) and passes an expander in.
// Default expander is identity so Phase 0 ships no invented synonym list.
export function ftsQuery(query, expandToken = (t) => [t]) {
  const toks = tokenize(query);
  if (!toks.length) return null;
  return toks
    .map((t) => '(' + expandToken(t).map((x) => '"' + x.replaceAll('"', '""') + '"').join(' OR ') + ')')
    .join(' AND ');
}

// ---------------------------------------------------------------------------
// Guest-first gate (product rule, plan Phase 1): browsing, search and listing
// details need NO account. An account is required only to publish, message a
// seller, comment/ask, reveal seller contact, or touch personal data
// (favorites/follows/notifications/profile). The client opens a sign-in sheet
// on `auth_required` and returns the user to the same action afterwards.
// ---------------------------------------------------------------------------
const AUTH_RULES = [
  // [method, pattern, action]
  ['POST', /^\/api\/listings\/?$/, 'publish'],
  ['PUT', /^\/api\/listings\/[^/]+\/?$/, 'publish'],
  ['DELETE', /^\/api\/listings\/[^/]+\/?$/, 'publish'],
  ['POST', /^\/api\/listings\/[^/]+\/(renew|republish|pause|resume|mark-sold|boost)\/?$/, 'publish'],
  ['POST', /^\/api\/listings\/[^/]+\/(comments|questions)\/?$/, 'comment'],
  ['POST', /^\/api\/chat\//, 'message'],
  ['GET', /^\/api\/chat\//, 'message'],
  ['GET', /^\/api\/listings\/[^/]+\/contact\/?$/, 'reveal_contact'],
  ['POST', /^\/api\/listings\/[^/]+\/reveal-contact\/?$/, 'reveal_contact'],
  ['*', /^\/api\/(favorites|following|notifications|auth\/me|users\/me|coins|reports|blocks)\b/, 'personal'],
  ['POST', /^\/api\/sellers\/[^/]+\/follow\/?$/, 'personal'],
  ['DELETE', /^\/api\/sellers\/[^/]+\/follow\/?$/, 'personal'],
];

export function classifyRoute(method, pathname) {
  const m = String(method || 'GET').toUpperCase();
  for (const [ruleMethod, pattern, action] of AUTH_RULES) {
    if ((ruleMethod === '*' || ruleMethod === m) && pattern.test(pathname)) {
      return { access: 'auth', action };
    }
  }
  return { access: 'guest', action: null };
}

// ---------------------------------------------------------------------------
// Auth provider flags. Mirrors the legacy /api/auth/providers contract
// (backend/server.py get_auth_providers): a provider is reported configured
// only when its callback can actually complete (id + secret + redirect),
// never just because one env var exists. email_otp / telegram_otp /
// password_optional are additive keys for the new OTP-first model; the four
// legacy keys keep their exact names and boolean shape.
// ---------------------------------------------------------------------------
function present(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

export function providerFlags(env = {}) {
  return {
    google: present(env.GOOGLE_CLIENT_ID) && present(env.GOOGLE_CLIENT_SECRET) && present(env.GOOGLE_REDIRECT_URI),
    apple: present(env.APPLE_CLIENT_ID) && present(env.APPLE_TEAM_ID) && present(env.APPLE_KEY_ID) && present(env.APPLE_PRIVATE_KEY) && present(env.APPLE_REDIRECT_URI),
    x: present(env.X_CLIENT_ID) && present(env.X_CLIENT_SECRET) && present(env.X_REDIRECT_URI),
    snapchat: present(env.SNAPCHAT_CLIENT_ID) && present(env.SNAPCHAT_CLIENT_SECRET) && present(env.SNAPCHAT_REDIRECT_URI),
    email_otp: present(env.EMAIL_OTP_FROM) && (present(env.RESEND_API_KEY) || present(env.EMAIL_API_KEY)),
    telegram_otp: present(env.TELEGRAM_BOT_TOKEN),
    // Password is optional by product rule; flag only says the option exists.
    password_optional: true,
  };
}

// ---------------------------------------------------------------------------
// Response envelope. Legacy backend returns plain JSON payloads on success
// (no wrapper) and FastAPI-style { detail: ... } on error. We keep that
// shape so existing clients keep working, adding a machine-readable `code`
// alongside `detail` on errors (additive, clients may ignore it).
// ---------------------------------------------------------------------------
export function errorBody(detail, code, extra = {}) {
  return { detail, ...(code ? { code } : {}), ...extra };
}

export function authRequiredBody(action, returnTo) {
  return errorBody('auth_required', 'auth_required', {
    action: action ?? null,
    return_to: returnTo ?? null,
  });
}

export function healthBody(now = new Date()) {
  // Same keys as legacy observability.health_payload (status/service/time).
  return { status: 'ok', service: 'alhrajplus-workers', time: now.toISOString() };
}

// Country isolation helper: browse queries must always carry a country.
// Accepts only a 2-letter code; returns null when absent/invalid so callers
// fail closed instead of silently browsing across countries.
export function parseCountryCode(raw) {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

export function clampLimit(raw, fallback = 24, max = 60) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, max);
}

// ---------------------------------------------------------------------------
// Country partition + total isolation (owner order 2026-12-21 ~15:28 Riyadh).
// Country is THE partition key in every layer from day one: DB rows/indexes,
// search, cache/snapshot keys, R2 prefixes, Durable Object names, queues.
// A user who chose Egypt (EG) must never see a Saudi (SA) listing on any
// surface; any cross-country leak fails the phase gate. Rules enforced here:
//   * closed allowlist matching production (backend locations_core
//     SUPPORTED_COUNTRIES) and the seeded countries table (is_active=1);
//   * an explicit but unsupported/malformed country is REJECTED, never
//     silently substituted with another country (substitution is a leak of
//     the user's choice);
//   * every scoped key is built by scopedKey() and starts with the country;
//     hand-built keys without the country prefix are a gate failure;
//   * DB access goes through dbForCountry(): per-country D1 binding
//     DB_<CC> when present, shared DB otherwise, so splitting one country
//     onto its own D1 database later is a binding change, not a rewrite.
// ---------------------------------------------------------------------------
export const SUPPORTED_COUNTRIES = Object.freeze(['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG']);

export function isSupportedCountry(raw) {
  const code = parseCountryCode(raw);
  return code !== null && SUPPORTED_COUNTRIES.includes(code);
}

/**
 * Resolve the one country for a request. Precedence: explicit user choice >
 * stored account/device choice > IP-detected (guest first visit) > declared
 * default. Returns { country, source } or { country: null, source: 'rejected' }
 * when an explicit choice is present but unsupported/malformed (fail closed,
 * HTTP 400 country_unsupported), or source 'none' when nothing resolves.
 * Non-explicit hints that are unsupported are ignored, never substituted
 * into a different explicit choice.
 */
export function resolveCountry({ explicit, stored, detected, fallback } = {}) {
  if (explicit !== undefined && explicit !== null && String(explicit).trim() !== '') {
    const code = parseCountryCode(explicit);
    if (code === null || !SUPPORTED_COUNTRIES.includes(code)) {
      return { country: null, source: 'rejected' };
    }
    return { country: code, source: 'explicit' };
  }
  for (const [value, source] of [[stored, 'stored'], [detected, 'detected'], [fallback, 'default']]) {
    const code = parseCountryCode(value);
    if (code !== null && SUPPORTED_COUNTRIES.includes(code)) {
      return { country: code, source };
    }
  }
  return { country: null, source: 'none' };
}

const KEY_KINDS = new Set(['browse', 'search', 'snapshot', 'cache', 'media', 'chat', 'auction', 'queue', 'seo']);

/**
 * The only sanctioned scoped-key builder. Shape: '<cc>/<kind>/<part>/...'
 * (lowercase country prefix). Parts must be non-empty and contain no '/',
 * '\\', '..', whitespace or control chars, so a part can never escape its
 * country prefix. Throws on unsupported country/kind/part: a key that
 * cannot be proven country-scoped must not be built at all.
 */
export function scopedKey(country, kind, ...parts) {
  const code = parseCountryCode(country);
  if (code === null || !SUPPORTED_COUNTRIES.includes(code)) {
    throw new Error(`scopedKey: unsupported country ${JSON.stringify(country)}`);
  }
  if (!KEY_KINDS.has(kind)) throw new Error(`scopedKey: unknown kind ${JSON.stringify(kind)}`);
  for (const part of parts) {
    const p = String(part ?? '');
    if (!p || /[/\\\s\u0000-\u001f]/.test(p) || p === '.' || p === '..') {
      throw new Error(`scopedKey: unsafe part ${JSON.stringify(part)}`);
    }
  }
  return [code.toLowerCase(), kind, ...parts.map(String)].join('/');
}

export const browseCacheKey = (country, category, city, page) =>
  scopedKey(country, 'browse', category ?? 'all', city ?? 'all', page ?? 1);
export const snapshotKey = (country, name) => scopedKey(country, 'snapshot', name);
export const searchCacheKey = (country, queryHash) => scopedKey(country, 'search', queryHash);
export const mediaKey = (country, scope, ownerId, fileName) =>
  scopedKey(country, 'media', scope, ownerId, fileName);

/** Durable Object instance name: '<cc>:chat:<id>' / '<cc>:auction:<id>'. */
export function doName(country, kind, id) {
  if (kind !== 'chat' && kind !== 'auction') throw new Error(`doName: unknown kind ${JSON.stringify(kind)}`);
  const key = scopedKey(country, kind, id); // validates country + id
  const [cc, , ...rest] = key.split('/');
  return `${cc}:${kind}:${rest.join('/')}`;
}

/** Per-country D1 binding name, e.g. DB_EG. Split threshold: see docs. */
export function dbBindingName(country) {
  const code = parseCountryCode(country);
  if (code === null || !SUPPORTED_COUNTRIES.includes(code)) {
    throw new Error(`dbBindingName: unsupported country ${JSON.stringify(country)}`);
  }
  return `DB_${code}`;
}

/**
 * Routing layer: the ONLY way handlers get a database. Returns the
 * per-country D1 binding when wired (DB_<CC>), else the shared DB, else
 * undefined (Phase 0 stub). Handlers must never read env.DB directly, so a
 * country can move to its own D1 database by adding one binding.
 */
export function dbForCountry(env, country) {
  if (!env || typeof env !== 'object') return undefined;
  return env[dbBindingName(country)] ?? env.DB;
}

/**
 * Defense in depth for list responses: drop any row whose country_code is
 * not exactly the resolved country. The SQL predicate is the primary
 * isolation; this guarantees a query/cache bug can never surface another
 * country's listing to the user (it becomes an empty/short page instead).
 */
export function filterCountryRows(rows, country) {
  const code = parseCountryCode(country);
  if (!Array.isArray(rows) || code === null) return [];
  return rows.filter((r) => r && r.country_code === code);
}
