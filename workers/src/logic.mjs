// Pure, dependency-free logic shared by the Worker (src/index.ts) and the
// node test suite. No Cloudflare APIs here: everything is unit-testable with
// plain `node --test`. Arabic handling uses unicode escapes only, so this
// file stays ASCII-clean for repo guards.

// ---------------------------------------------------------------------------
// Arabic normalization for FTS5 (ported from workers-pilot/src/normalize.js,
// itself a port of backend chat_safety/search folding). The app layer writes
// listings.title_norm/desc_norm with this; SQL triggers mirror them to FTS5.
// ---------------------------------------------------------------------------
// Invisible/format chars that must never survive into a search norm or a
// scoped key: soft hyphen, Arabic letter mark, Mongolian vowel separator,
// zero-width/bidi controls, word joiner + invisible operators, BOM,
// combining grapheme joiner, variation selectors (incl. supplementary),
// Hangul/Khmer fillers, braille blank, and C0/C1 controls except the real
// whitespace \t \n \r. Left in, they split one word into two FTS tokens
// (search evasion) or spoof displayed text.
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0]|\udb40[\udd00-\uddef]/g;
// Harakat + superscript alef + tatweel + Quranic annotation marks.
const DIACRITICS = /[\u0610-\u061a\u0640\u064b-\u065f\u0670\u06d6-\u06dc\u06df-\u06e4\u06e7\u06e8\u06ea-\u06ed\u08e2]/g;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
// Raw-length cap before any scanning: titles/descriptions/queries are far
// below this; it only bounds work on hostile megabyte inputs.
const MAX_TEXT_CHARS = 100_000;

// Own-property read that never throws: inherited fields are not client
// input, and a throwing getter/proxy reads as absent.
function ownValue(obj, key) {
  try {
    return Object.hasOwn(obj, key) ? obj[key] : undefined;
  } catch {
    return undefined;
  }
}
function isRecord(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
// Safe short label for error messages: JSON.stringify throws on circular
// structures and BigInt, and returns undefined for Symbol/function.
function safeLabel(v) {
  if (typeof v === 'string') return JSON.stringify(v.slice(0, 64));
  return `<${typeof v}>`;
}

export function normalizeArabic(text) {
  // Only real strings normalize. Coercing Symbol/number/boolean/array/
  // object fabricated search terms ('symbol(x)', '[object object]') and a
  // throwing toString crashed the caller; absent and junk both fold to ''.
  if (typeof text !== 'string') return '';
  let s = text
    .slice(0, MAX_TEXT_CHARS)
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .replace(DIACRITICS, '')
    .replace(LONE_SURROGATE, '');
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
  // Callers slice to <= 8 tokens; 1,000 bounds hostile token floods.
  return normalizeArabic(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 1_000);
}

// Dialect synonyms are taxonomy DATA, not code: Phase 2 loads them from the
// seeded taxonomy (legacy dialect_candidates) and passes an expander in.
// Default expander is identity so Phase 0 ships no invented synonym list.
export function ftsQuery(query, expandToken = (t) => [t]) {
  const toks = tokenize(query).slice(0, 32);
  if (!toks.length) return null;
  const expand = typeof expandToken === 'function' ? expandToken : (t) => [t];
  return toks
    .map((t) => {
      let terms = [];
      try {
        const out = expand(t);
        if (Array.isArray(out)) {
          // Only real, non-empty normalized terms may enter the MATCH
          // expression; junk/empty expansions used to throw or emit the
          // invalid '()' / '""' phrases. Cap bounds a hostile expander.
          terms = out
            .slice(0, 16)
            .filter((x) => typeof x === 'string')
            .map((x) => normalizeArabic(x).replace(/[^\p{L}\p{N}]+/gu, ' ').trim())
            .filter(Boolean);
        }
      } catch {
        terms = [];
      }
      if (!terms.length) terms = [t];
      return '(' + terms.map((x) => '"' + x.replaceAll('"', '""') + '"').join(' OR ') + ')';
    })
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
  ['*', /^\/api\/chat\b/, 'message'],
  ['GET', /^\/api\/listings\/[^/]+\/contact\/?$/, 'reveal_contact'],
  ['POST', /^\/api\/listings\/[^/]+\/reveal-contact\/?$/, 'reveal_contact'],
  ['*', /^\/api\/(favorites|following|notifications|auth\/me|users\/me|coins|referral\/me|reports|blocks)\b/, 'personal'],
  ['POST', /^\/api\/sellers\/[^/]+\/follow\/?$/, 'personal'],
  ['DELETE', /^\/api\/sellers\/[^/]+\/follow\/?$/, 'personal'],
];

// Public mutations that stay guest (sign-in endpoints themselves, guest
// search, valuation tools) -- mirrors the auth.mjs gate carve-outs so the
// unknown-mutation fail-closed rule below never blocks them.
const PUBLIC_MUTATIONS = [
  /^\/api\/auth\/(otp|google|apple|snapchat|x|login|register|forgot-password|reset-password|resend-verification|verify-email|refresh)\b/,
  /^\/api\/search\/empty\/?$/,
  /^\/api\/(valuation|tools\/finance-calculator)\/?$/,
  /^\/api\/referral\/open\/?$/,
];

// Canonical form for CLASSIFICATION ONLY (never routing): spelling variants
// of a protected route must not fail open to guest just because a proxy or
// downstream layer decodes/collapses them differently. Percent-decodes
// iteratively, unifies backslashes, drops query/fragment, invisible/control
// chars and whitespace, collapses duplicate slashes, resolves dot
// segments, and lowercases (route action segments are lowercase).
function canonicalPath(pathname) {
  if (typeof pathname !== 'string') return null;
  let path = pathname.slice(0, 8_192).split(/[?#]/, 1)[0].replace(/\\/g, '/');
  for (let round = 0; round < 3 && path.includes('%'); round++) {
    try {
      path = decodeURIComponent(path);
    } catch {
      break; // malformed encoding: match what we have, mutation rule covers it
    }
  }
  path = path.replace(INVISIBLE, '').replace(/\s+/g, '').toLowerCase();
  const segments = [];
  for (const seg of path.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') segments.pop();
    else segments.push(seg);
  }
  return '/' + segments.join('/');
}

export function classifyRoute(method, pathname) {
  const m =
    typeof method === 'string'
      ? method.replace(INVISIBLE, '').trim().toUpperCase()
      : '';
  const path = canonicalPath(pathname);
  if (path !== null) {
    for (const [ruleMethod, pattern, action] of AUTH_RULES) {
      if ((ruleMethod === '*' || ruleMethod === m) && pattern.test(path)) {
        return { access: 'auth', action };
      }
    }
    if (PUBLIC_MUTATIONS.some((pattern) => pattern.test(path))) {
      return { access: 'guest', action: null };
    }
  }
  // Fail closed like the auth.mjs authority gate: an unknown mutation
  // (PATCH on a listing, POST on a detail, junk method/path) is personal,
  // never guest. Unknown reads stay guest; the router 404s unbuilt routes.
  const isRead = m === 'GET' || m === 'HEAD' || m === 'OPTIONS';
  if (!isRead && (path === null || path === '/api' || path.startsWith('/api/'))) {
    return { access: 'auth', action: 'personal' };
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
  // A secret made only of whitespace/invisible/bidi chars is not configured.
  // Bounded scan: real keys/ids/URLs are far below 16k chars.
  return typeof v === 'string' && v.slice(0, 16_384).replace(INVISIBLE, '').trim().length > 0;
}

// Telegram bot usernames are 5-32 chars, start with a letter, contain
// only letters/digits/underscores, and always end in "bot" (any case).
// The owner may plant TELEGRAM_BOT_USERNAME with or without a leading @;
// returns the public username without "@", or null when malformed.
function normalizeTelegramUsername(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/^@/, '');
  // Shape only. A keyword heuristic here was wrong in production
  // (2026-12-28): the owner's real bot is literally named
  // TELE_BOT_TOKENOTP_BOT (display name Shaary_Otp, confirmed from
  // the owner's BotFather screenshot and t.me), and rejecting
  // planted names containing token/secret/... forced providers to
  // telegram_otp=false / username=null. Whether the planted token
  // actually belongs to that bot is a separate question, answered
  // by getMe verification in telegram-username.mjs -- readiness
  // requires that verification, the public username does not.
  return /^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(name) && /bot$/i.test(name)
    ? name
    : null;
}

export function normalizeTelegramBotUsername(value) {
  return normalizeTelegramUsername(value);
}

// Kept for callers that distinguish a getMe-returned name; the
// shape rule is now identical for planted and derived names.
export function normalizeTrustedTelegramBotUsername(value) {
  return normalizeTelegramUsername(value);
}

// Bot-first Telegram OTP is usable only when all three pieces exist: the
// bot token (sendMessage), the webhook secret (the /start webhook that
// tells the user their chat id, >= 16 chars, no whitespace/controls --
// same rule handleTelegramWebhook enforces), and a known public bot
// username (planted, or derived from getMe by telegram-username.mjs and
// passed in as usernameOverride). A token alone must never read as ready.
export function telegramOtpReady(env = {}, usernameOverride) {
  const e = isRecord(env) ? env : {};
  const get = (key) => ownValue(e, key);
  const secret = get('TELEGRAM_WEBHOOK_SECRET');
  // An explicit override (including null) is the getMe-verified
  // verdict from telegram-username.mjs and must NOT fall back to
  // the planted Variable: a planted name with an unverified/invalid
  // token is not ready. Only an absent override (sync providerFlags
  // view) reads the planted Variable.
  const username = usernameOverride === undefined
    ? normalizeTelegramBotUsername(get('TELEGRAM_BOT_USERNAME'))
    : normalizeTrustedTelegramBotUsername(usernameOverride);
  const botToken = get('TELEGRAM_BOT_TOKEN');
  return present(botToken) && !/[\s\u0000-\u001f\u007f/?#\\]/.test(botToken) &&
    typeof secret === 'string' && secret.length >= 16 &&
    !/[\s\u0000-\u001f\u007f]/.test(secret) &&
    username !== null;
}

// Snapchat is stricter than the generic shape check below: exactly
// the canonical Shaary callback (or localhost dev). Keep in sync
// with SNAPCHAT_CANONICAL_REDIRECT_URI in src/social-auth.mjs; a
// regression test cross-checks both. A foreign/legacy redirect must
// read not-configured so the button hides instead of dead-ending at
// Snapchat with redirect_uri_mismatch.
function canonicalSnapchatRedirect(raw) {
  if (!present(raw) || typeof raw !== 'string' || raw.length > 2048) return false;
  const t = raw.trim();
  return t === 'https://api.shaary.net/api/auth/snapchat/callback' ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/api\/auth\/snapchat\/callback$/.test(t);
}
// A redirect URI only counts when the official callback can actually
// land on it: https (http only for localhost dev), no credentials, and
// the path is that provider's own callback route. A planted typo'd or
// foreign redirect must read not-configured, not strand the user at
// the provider with a redirect_uri_mismatch.
function officialRedirect(raw, provider) {
  if (!present(raw) || typeof raw !== 'string' || raw.length > 2048) return false;
  try {
    const u = new URL(raw.trim());
    if (u.username || u.password) return false;
    if (u.protocol !== 'https:' &&
        !(u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))) {
      return false;
    }
    return u.pathname === `/api/auth/${provider}/callback` ||
      u.pathname === `/auth/${provider}/callback` ||
      u.pathname === `/api/auth/${provider}/callback-redirect`;
  } catch { return false; }
}

export function providerFlags(env = {}) {
  const e = isRecord(env) ? env : {};
  const get = (key) => ownValue(e, key);
  // Same malformed-deployment rule the OTP route enforces
  // (providerConfigured): a key/from with whitespace or controls
  // answers 503 there, so it must not read ready here and render a
  // dead sign-in form.
  const cleanSecret = (v) => present(v) && !/[\s\u0000-\u001f\u007f]/.test(v);
  const emailFrom = get('EMAIL_OTP_FROM');
  const emailReady = present(emailFrom) &&
    !/[\u0000-\u001f\u007f]/.test(emailFrom) &&
    (cleanSecret(get('RESEND_API_KEY')) || cleanSecret(get('EMAIL_API_KEY')));
  // Password capability is honest (S10/U-119): the default otp_only
  // mode answers register/login/reset with 503, so no client may show
  // a password form from these flags in that mode. External mode
  // counts only with a verifier URL + key planted.
  const pwMode = typeof get('PASSWORD_AUTH_MODE') === 'string'
    ? get('PASSWORD_AUTH_MODE').trim().toLowerCase() : '';
  const passwordAuth = pwMode === 'local_pbkdf2' ||
    (pwMode === 'external' && present(get('PASSWORD_VERIFIER_URL')) &&
     present(get('PASSWORD_VERIFIER_KEY')));
  return {
    google: present(get('GOOGLE_CLIENT_ID')) && present(get('GOOGLE_CLIENT_SECRET')) && officialRedirect(get('GOOGLE_REDIRECT_URI'), 'google'),
    // Native iOS Sign in with Apple: bundle-id audience only; the
    // web trio (Services ID/.p8/redirect) is not required for the
    // native sheet to complete, so it gates separately.
    apple_native: typeof get('APPLE_BUNDLE_ID') === 'string' &&
      /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(get('APPLE_BUNDLE_ID').trim()),
    apple: present(get('APPLE_CLIENT_ID')) && present(get('APPLE_TEAM_ID')) && present(get('APPLE_KEY_ID')) && present(get('APPLE_PRIVATE_KEY')) && officialRedirect(get('APPLE_REDIRECT_URI'), 'apple'),
    x: present(get('X_CLIENT_ID')) && present(get('X_CLIENT_SECRET')) && officialRedirect(get('X_REDIRECT_URI'), 'x'),
    snapchat: present(get('SNAPCHAT_CLIENT_ID')) && present(get('SNAPCHAT_CLIENT_SECRET')) && canonicalSnapchatRedirect(get('SNAPCHAT_REDIRECT_URI')),
    email_otp: emailReady,
    // Sync/planted view only: index.ts may upgrade this after deriving
    // the username from getMe when TELEGRAM_BOT_USERNAME is not planted.
    telegram_otp: telegramOtpReady(e),
    // Public (not a secret): clients link to https://t.me/<username>.
    telegram_bot_username: normalizeTelegramBotUsername(get('TELEGRAM_BOT_USERNAME')),
    // True only when a password form can actually complete; clients
    // hide password login/register/forgot when false (OTP/social are
    // the honest alternatives, named in the 503 bodies).
    password_optional: passwordAuth,
    // Unified capability keys (S10 contract): every client reads the
    // same names -- password/password_auth/password_login for sign-in,
    // password_register for signup, password_reset for forgot/reset.
    password: passwordAuth,
    password_auth: passwordAuth,
    password_login: passwordAuth,
    password_register: passwordAuth,
    // Forgot/reset additionally needs mail delivery for the link.
    password_reset: passwordAuth && emailReady,
    email_verification: emailReady,
    // User MFA (TOTP) enrolls only with its encryption key planted.
    mfa_user: present(get('MFA_ENCRYPTION_KEY')),
    // No SMS/WhatsApp channel exists by owner decision; say so in the
    // contract instead of letting clients guess.
    sms_otp: false,
    whatsapp_otp: false,
  };
}

// ---------------------------------------------------------------------------
// Response envelope. Legacy backend returns plain JSON payloads on success
// (no wrapper) and FastAPI-style { detail: ... } on error. We keep that
// shape so existing clients keep working, adding a machine-readable `code`
// alongside `detail` on errors (additive, clients may ignore it).
// ---------------------------------------------------------------------------
export function errorBody(detail, code, extra = {}) {
  const body = { detail: typeof detail === 'string' && detail ? detail : 'error' };
  if (typeof code === 'string' && code) body.code = code;
  if (isRecord(extra)) {
    // Extra fields are additive only: they must never override the real
    // detail/code, and prototype-chain keys are dropped. A throwing
    // getter skips its field instead of crashing the error path itself.
    let keys = [];
    try {
      keys = Object.keys(extra).slice(0, 64);
    } catch {
      keys = [];
    }
    for (const key of keys) {
      if (key === 'detail' || key === 'code' || key === '__proto__' ||
          key === 'constructor' || key === 'prototype') continue;
      try {
        body[key] = extra[key];
      } catch {
        // skip unreadable field
      }
    }
  }
  return body;
}

export function authRequiredBody(action, returnTo) {
  // return_to is handed back to the client for post-login navigation, so
  // only a same-site absolute path survives: no scheme, no protocol-
  // relative '//host', no backslash/control/bidi spoofing.
  INVISIBLE.lastIndex = 0;
  const safeReturn =
    typeof returnTo === 'string' &&
    returnTo.length <= 2_048 &&
    returnTo.startsWith('/') &&
    !returnTo.startsWith('//') &&
    !/[\\\u0000-\u0020\u007f-\u009f]/.test(returnTo) &&
    !INVISIBLE.test(returnTo)
      ? returnTo
      : null;
  INVISIBLE.lastIndex = 0;
  return errorBody('auth_required', 'auth_required', {
    action: typeof action === 'string' && /^[a-z][a-z_]{0,63}$/.test(action) ? action : null,
    return_to: safeReturn,
  });
}

// Build identity for /health: the deploy step plants the merged-main
// commit SHA as the plain var BUILD_SHA, so anyone can prove which code
// is live instead of guessing from merge receipts (merged != live).
// Only a hex git SHA (7-40 chars) is echoed; anything else (absent,
// env-var-like garbage, oversized) reports 'unknown' honestly rather
// than leaking or fabricating a version.
export function sanitizeBuildSha(raw) {
  if (typeof raw !== 'string') return 'unknown';
  const v = raw.trim().toLowerCase();
  return /^[0-9a-f]{7,40}$/.test(v) ? v : 'unknown';
}

export function healthBody(now = new Date(), buildSha = undefined) {
  // Same keys as legacy observability.health_payload (status/service/time),
  // plus build (see sanitizeBuildSha).
  // A junk/invalid clock falls back to real now instead of throwing on the
  // health endpoint or reporting a fabricated time string.
  const valid = now instanceof Date && Number.isFinite(now.getTime());
  return {
    status: 'ok',
    service: 'shaary-workers',
    time: (valid ? now : new Date()).toISOString(),
    build: sanitizeBuildSha(buildSha),
  };
}

// Country isolation helper: browse queries must always carry a country.
// Accepts only a 2-letter code; returns null when absent/invalid so callers
// fail closed instead of silently browsing across countries.
export function parseCountryCode(raw) {
  // Strict ASCII: only space/tab padding is tolerated (a BOM/NBSP-padded
  // code is malformed, not a country), and padding length is bounded
  // before any scanning.
  if (typeof raw !== 'string' || raw.length > 64) return null;
  const code = raw.replace(/^[ \t]+|[ \t]+$/g, '').toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

function saneBound(v, dflt) {
  return Number.isSafeInteger(v) && v > 0 && v <= 100_000 ? v : dflt;
}

export function clampLimit(raw, fallback = 24, max = 60) {
  const fb = saneBound(fallback, 24);
  const cap = saneBound(max, 60);
  let n = null;
  if (typeof raw === 'number' && Number.isSafeInteger(raw)) {
    n = raw;
  } else if (typeof raw === 'string' && raw.length <= 32) {
    // Decimal digits only (Arabic-Indic/fullwidth folded, as users type
    // them): '10abc', '1e2', '0x10', '+10', '10.9' used to fabricate a
    // limit via parseInt prefix parsing.
    const folded = raw
      .replace(/^[ \t]+|[ \t]+$/g, '')
      .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660))
      .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
      .replace(/[\uff10-\uff19]/g, (d) => String(d.charCodeAt(0) - 0xff10));
    if (/^[0-9]{1,10}$/.test(folded)) n = Number.parseInt(folded, 10);
  }
  if (n === null || n <= 0) return fb;
  return Math.min(n, cap);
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
export function resolveCountry(input = {}) {
  const src = isRecord(input) ? input : {};
  // An explicit field that cannot even be read fails closed (rejected),
  // never falls through to a stored/detected country. Inherited fields
  // are not a user choice and are ignored.
  let explicit;
  try {
    explicit = Object.hasOwn(src, 'explicit') ? src.explicit : undefined;
  } catch {
    return { country: null, source: 'rejected' };
  }
  const explicitPresent =
    explicit !== undefined &&
    explicit !== null &&
    !(typeof explicit === 'string' && /^[ \t]*$/.test(explicit));
  if (explicitPresent) {
    const code = parseCountryCode(explicit);
    if (code === null || !SUPPORTED_COUNTRIES.includes(code)) {
      return { country: null, source: 'rejected' };
    }
    return { country: code, source: 'explicit' };
  }
  for (const [value, source] of [
    [ownValue(src, 'stored'), 'stored'],
    [ownValue(src, 'detected'), 'detected'],
    [ownValue(src, 'fallback'), 'default'],
  ]) {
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
 * country prefix. Percent-encoded forms are validated too (iteratively,
 * so double-encoding cannot smuggle a separator): downstream URL/R2/cache
 * layers decode %2f/%5c/%2e before use, so '..%2f..%2fsa%2f...' would
 * otherwise decode to a traversal out of the country prefix. Malformed
 * percent-encoding fails closed. Throws on unsupported country/kind/part:
 * a key that cannot be proven country-scoped must not be built at all.
 */
function unsafeKeyPart(p) {
  return (
    !p ||
    p.length > 512 ||
    /[/\\?#\s\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]/.test(p) ||
    p === '.' ||
    p === '..'
  );
}

export function scopedKey(country, kind, ...parts) {
  const code = parseCountryCode(country);
  if (code === null || !SUPPORTED_COUNTRIES.includes(code)) {
    throw new Error(`scopedKey: unsupported country ${safeLabel(country)}`);
  }
  if (!KEY_KINDS.has(kind)) throw new Error(`scopedKey: unknown kind ${safeLabel(kind)}`);
  if (parts.length > 16) throw new Error('scopedKey: unsafe part <too many parts>');
  const normalized = [];
  for (const part of parts) {
    // Only real strings and non-negative integer numbers (page numbers)
    // may enter a key. Coercing Symbol/boolean/array/object fabricated
    // key segments ('Symbol(x)', 'true', 'a,b') and a throwing toString
    // crashed key building.
    if (typeof part === 'number' && Number.isSafeInteger(part) && part >= 0) {
      normalized.push(String(part));
      continue;
    }
    if (typeof part !== 'string') {
      throw new Error(`scopedKey: unsafe part ${safeLabel(part)}`);
    }
    const p = part;
    let decoded = p;
    let unsafe = unsafeKeyPart(decoded);
    for (let round = 0; !unsafe && decoded.includes('%') && round < 4; round++) {
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        unsafe = true; // malformed percent-encoding: fail closed
        break;
      }
      unsafe = unsafeKeyPart(decoded);
    }
    // Still encoded after 4 rounds: cannot prove it safe, reject.
    if (unsafe || decoded.includes('%')) {
      throw new Error(`scopedKey: unsafe part ${safeLabel(part)}`);
    }
    normalized.push(p);
  }
  return [code.toLowerCase(), kind, ...normalized].join('/');
}

export const browseCacheKey = (country, category, city, page) =>
  scopedKey(country, 'browse', category ?? 'all', city ?? 'all', page ?? 1);
export const snapshotKey = (country, name) => scopedKey(country, 'snapshot', name);
export const searchCacheKey = (country, queryHash) => scopedKey(country, 'search', queryHash);
export const mediaKey = (country, scope, ownerId, fileName) =>
  scopedKey(country, 'media', scope, ownerId, fileName);

/** Durable Object instance name: '<cc>:chat:<id>' / '<cc>:auction:<id>'. */
export function doName(country, kind, id) {
  if (kind !== 'chat' && kind !== 'auction') throw new Error(`doName: unknown kind ${safeLabel(kind)}`);
  // ':' is the DO-name field separator: an id carrying one could forge
  // another country's '<cc>:chat:<id>' shape in logs/parsers.
  if (typeof id === 'string' && id.includes(':')) {
    throw new Error(`scopedKey: unsafe part ${safeLabel(id)}`);
  }
  const key = scopedKey(country, kind, id); // validates country + id
  const [cc, , ...rest] = key.split('/');
  return `${cc}:${kind}:${rest.join('/')}`;
}

/** Per-country D1 binding name, e.g. DB_EG. Split threshold: see docs. */
export function dbBindingName(country) {
  const code = parseCountryCode(country);
  if (code === null || !SUPPORTED_COUNTRIES.includes(code)) {
    throw new Error(`dbBindingName: unsupported country ${safeLabel(country)}`);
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
  if (!isRecord(env)) return undefined;
  // Own bindings only: an inherited DB_<CC> must never route a country's
  // queries to a database it was not wired to. Unreadable binding = absent.
  return ownValue(env, dbBindingName(country)) ?? ownValue(env, 'DB');
}

/**
 * Defense in depth for list responses: drop any row whose country_code is
 * not exactly the resolved country. The SQL predicate is the primary
 * isolation; this guarantees a query/cache bug can never surface another
 * country's listing to the user (it becomes an empty/short page instead).
 */
export function filterCountryRows(rows, country) {
  const code = parseCountryCode(country);
  // Supported countries only: rows matching an unsupported code ('XX')
  // must not surface either. Bounded scan; a row whose country_code
  // cannot be read, or only inherits it, is dropped, never thrown on.
  if (!Array.isArray(rows) || code === null || !SUPPORTED_COUNTRIES.includes(code)) {
    return [];
  }
  const out = [];
  try {
    for (const row of rows.slice(0, 100_000)) {
      if (isRecord(row) && ownValue(row, 'country_code') === code) out.push(row);
    }
  } catch {
    return out;
  }
  return out;
}
