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
