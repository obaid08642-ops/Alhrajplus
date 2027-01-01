// Phase 1 slice A: auth core (OTP + session JWT + guest-first gate).
//
// Pure, dependency-free logic shared by the Worker (src/auth-routes.ts,
// src/index.ts) and the node test suite. Only WebCrypto (globalThis.crypto)
// is used, which exists identically in Workers and Node >= 19, so the exact
// code that runs on the edge is the code under test. Zero runtime deps.
//
// Product rules encoded here (migration plan Phase 1, owner decisions):
//   * Login is social (Google/Apple/Snapchat/X, later slice) OR OTP over
//     email OR Telegram -- ONE channel is enough, never both required.
//   * Password is optional and is NOT hashed/verified here: strong password
//     hashing cannot fit the Workers free 10ms CPU budget, and weakening it
//     is refused. Password verification is external-or-deferred.
//   * Guest-first: home/browse/search/detail need no account. An account is
//     required only to publish, message, comment/ask, reveal seller contact,
//     make offers/viewings/buy-requests/bids, or touch personal data.
//   * MFA/KYC stay gated off in this slice (no enrollment, no fake flags).
//
// Time convention: every `nowMs` argument is epoch MILLISECONDS, matching
// the D1 schema (workers/migrations/0001_core.sql). JWT iat/exp claims are
// epoch SECONDS per RFC 7519 and are converted inside sign/verify only.
// ASCII-only file (repo guards); user-facing copy lives in the clients.

export const OTP_CODE_LENGTH = 6;
export const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
export const OTP_MAX_PER_IDENTIFIER_PER_HOUR = 5;
export const OTP_MAX_PER_IP_PER_HOUR = 20;
export const SESSION_ACCESS_TTL_SECONDS = 60 * 60; // legacy access token: 60 min
export const SESSION_REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60; // legacy refresh: 30 days
export const OTP_CHANNELS = ['email', 'telegram'];
// Closed country allowlist (plan: strict country isolation). An explicitly
// requested unsupported country is rejected, never silently substituted.
export const SUPPORTED_COUNTRIES = ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG'];

// ---------------------------------------------------------------------------
// Identifier normalization. The normalized form is the ONLY form stored in
// otp_challenges.destination / identities.provider_subject / users.email, so
// rate limits and identity lookups cannot be dodged by case/whitespace or
// phone-format variants.
// ---------------------------------------------------------------------------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(raw) {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  if (email.length < 3 || email.length > 254 || !EMAIL_RE.test(email)) return null;
  const local = email.slice(0, email.indexOf('@'));
  if (local.length === 0 || local.length > 64 || local.startsWith('.') || local.endsWith('.')) {
    return null;
  }
  return email;
}

// Phone -> E.164 (+<country code><subscriber>). Accepts international input
// with +, 00 prefix, spaces/dashes/parentheses, and Arabic-Indic digits.
// A bare national number is accepted only when defaultCallingCode is given
// (e.g. '20' for EG, '966' for SA); otherwise it is rejected rather than
// guessed, because a wrong-country guess is a country-isolation leak.
export function normalizePhoneE164(raw, defaultCallingCode) {
  if (typeof raw !== 'string') return null;
  let s = raw
    .trim()
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/[\s\-().]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (!s.startsWith('+')) {
    const cc = typeof defaultCallingCode === 'string' ? defaultCallingCode.replace(/\D/g, '') : '';
    if (!cc) return null;
    s = '+' + cc + s.replace(/^0+/, '');
  }
  // E.164: 7..15 digits after +, first digit non-zero.
  if (!/^\+[1-9]\d{6,14}$/.test(s)) return null;
  return s;
}

// Telegram destination is the numeric chat id, obtained bot-first: the user
// opens the bot and presses Start (/start), the bot learns the chat id, and
// the client passes that id as the identifier. A phone number or @username
// cannot receive a bot message, so both are rejected here instead of
// pretending delivery is possible. Group chat ids are negative.
export function normalizeTelegramChatId(raw) {
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw !== 0) return String(raw);
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!/^-?\d{5,20}$/.test(s) || s === '0' || s === '-0') return null;
  return s.replace(/^(-?)0+(?=\d)/, '$1');
}

export function normalizeIdentifier(channel, raw) {
  if (channel === 'email') return normalizeEmail(raw);
  if (channel === 'telegram') return normalizeTelegramChatId(raw);
  return null;
}

// Masked destination for API responses/logs: enough for the user to confirm
// where the code went, never the full identifier.
export function maskDestination(channel, destination) {
  const d = String(destination ?? '');
  if (channel === 'email') {
    const at = d.indexOf('@');
    if (at <= 0) return '***';
    const local = d.slice(0, at);
    const head = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
    return head + '***' + d.slice(at);
  }
  if (d.length <= 4) return '***';
  return '***' + d.slice(-4);
}

export function parseSupportedCountry(raw) {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  return SUPPORTED_COUNTRIES.includes(code) ? code : null;
}

// ---------------------------------------------------------------------------
// OTP codes. Only a salted SHA-256 hash is ever stored (otp_challenges.
// code_hash = "v1:<salt b64url>:<hash b64url>"); the plaintext code exists
// only in memory and in the provider message. The hash input binds channel
// + destination + code, so a hash lifted from one challenge cannot be
// replayed against another destination.
// ---------------------------------------------------------------------------

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToB64Url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function b64UrlToBytes(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) return null;
  const b64 = s.replaceAll('-', '+').replaceAll('_', '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  try {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

// Constant-time equality over byte arrays. Length mismatch still walks the
// longer input so timing does not reveal the stored length position.
export function timingSafeEqualBytes(a, b) {
  const x = a instanceof Uint8Array ? a : new Uint8Array(0);
  const y = b instanceof Uint8Array ? b : new Uint8Array(0);
  const len = Math.max(x.length, y.length);
  let diff = x.length ^ y.length;
  for (let i = 0; i < len; i++) {
    diff |= (x[i % Math.max(x.length, 1)] ?? 0) ^ (y[i % Math.max(y.length, 1)] ?? 0);
  }
  return diff === 0;
}

// Uniform 6-digit code via rejection sampling (no modulo bias). Leading
// zeros are significant: "001234" is a valid, distinct code.
export function generateOtpCode() {
  const limit = Math.floor(0x100000000 / 1000000) * 1000000;
  const buf = new Uint32Array(1);
  let n;
  do {
    crypto.getRandomValues(buf);
    n = buf[0];
  } while (n >= limit);
  return String(n % 1000000).padStart(OTP_CODE_LENGTH, '0');
}

// Arabic keyboards type Arabic-Indic (U+0660-0669), Eastern Arabic
// (U+06F0-06F9) or fullwidth digits for the same code the email
// shows in Latin digits; fold them before shape/hash checks so a
// correctly-read code is never rejected for its digit script.
export function foldOtpDigits(raw) {
  return typeof raw === 'string'
    ? raw.replace(/[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]/g, (c) => {
        const cp = c.codePointAt(0);
        const zero = cp >= 0xff10 ? 0xff10 : cp >= 0x06f0 ? 0x06f0 : 0x0660;
        return String(cp - zero);
      })
    : raw;
}

export function isOtpCodeShape(raw) {
  return typeof raw === 'string' && /^\d{6}$/.test(foldOtpDigits(raw).trim());
}

async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

export async function sha256Hex(text) {
  const digest = await sha256(encoder.encode(String(text)));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hashOtpCode(channel, destination, code, saltBytes) {
  const material = encoder.encode(channel + ':' + destination + ':' + code);
  const joined = new Uint8Array(saltBytes.length + material.length);
  joined.set(saltBytes, 0);
  joined.set(material, saltBytes.length);
  return sha256(joined);
}

// Creates a fresh challenge. Returns the plaintext `code` exactly once for
// the provider send; callers must persist only `codeHash` and must never
// return the code in an API response or log it.
export async function createOtpChallenge({ channel, destination, nowMs, purpose = 'login' }) {
  const code = generateOtpCode();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await hashOtpCode(channel, destination, code, salt);
  return {
    id: crypto.randomUUID(),
    channel,
    destination,
    purpose,
    code,
    codeHash: 'v1:' + bytesToB64Url(salt) + ':' + bytesToB64Url(hash),
    attempts: 0,
    maxAttempts: OTP_MAX_ATTEMPTS,
    createdAtMs: nowMs,
    expiresAtMs: nowMs + OTP_TTL_MS,
  };
}

// Verifies a submitted code against a stored challenge row (camelCase shape;
// the route layer maps D1 columns). Pure decision: the caller persists the
// outcome (increment attempts on mismatch, set consumed_at on success).
// Reasons are internal; the API answers one generic invalid_code so an
// attacker cannot distinguish expired vs locked vs wrong.
export async function verifyOtpChallenge(challenge, submittedCode, nowMs) {
  const maxAttempts = challenge?.maxAttempts ?? OTP_MAX_ATTEMPTS;
  const attempts = challenge?.attempts ?? 0;
  const base = { attempts, maxAttempts, attemptsRemaining: Math.max(0, maxAttempts - attempts) };
  if (!challenge || typeof challenge.codeHash !== 'string') {
    return { ok: false, reason: 'not_found', ...base };
  }
  if (challenge.consumedAtMs != null) return { ok: false, reason: 'consumed', ...base };
  if (attempts >= maxAttempts) return { ok: false, reason: 'locked', ...base };
  if (nowMs >= challenge.expiresAtMs) return { ok: false, reason: 'expired', ...base };
  const code = typeof submittedCode === 'string'
    ? foldOtpDigits(submittedCode).trim() : '';
  const parts = challenge.codeHash.split(':');
  const salt = parts.length === 3 && parts[0] === 'v1' ? b64UrlToBytes(parts[1]) : null;
  const expected = parts.length === 3 && parts[0] === 'v1' ? b64UrlToBytes(parts[2]) : null;
  // Malformed stored hash or malformed submitted code: still run one hash +
  // constant-time compare so the path length does not leak which check failed.
  const actual = await hashOtpCode(
    challenge.channel,
    challenge.destination,
    isOtpCodeShape(code) ? code : '000000',
    salt ?? new Uint8Array(16),
  );
  const match =
    isOtpCodeShape(code) &&
    expected !== null &&
    timingSafeEqualBytes(actual, expected);
  if (!match) {
    const after = attempts + 1;
    return {
      ok: false,
      reason: after >= maxAttempts ? 'locked' : 'mismatch',
      attempts: after,
      maxAttempts,
      attemptsRemaining: Math.max(0, maxAttempts - after),
    };
  }
  return { ok: true, reason: 'ok', ...base };
}

// Rate-limit decision for a new OTP request, from otp_challenges counts the
// route layer reads (per identifier + per hashed IP). Cooldown first, then
// hourly ceilings. retryAfterSeconds is exact for cooldown, an upper bound
// (full window) for hourly ceilings.
export function otpRequestDecision({
  nowMs,
  lastCreatedAtMs = null,
  countLastHourForIdentifier = 0,
  countLastHourForIp = 0,
}) {
  if (lastCreatedAtMs != null && nowMs - lastCreatedAtMs < OTP_RESEND_COOLDOWN_MS) {
    return {
      allowed: false,
      reason: 'resend_cooldown',
      retryAfterSeconds: Math.ceil((OTP_RESEND_COOLDOWN_MS - (nowMs - lastCreatedAtMs)) / 1000),
    };
  }
  if (countLastHourForIdentifier >= OTP_MAX_PER_IDENTIFIER_PER_HOUR) {
    return { allowed: false, reason: 'identifier_rate_limited', retryAfterSeconds: 3600 };
  }
  if (countLastHourForIp >= OTP_MAX_PER_IP_PER_HOUR) {
    return { allowed: false, reason: 'ip_rate_limited', retryAfterSeconds: 3600 };
  }
  return { allowed: true, reason: 'ok', retryAfterSeconds: 0 };
}

// ---------------------------------------------------------------------------
// Session JWT, HS256 via WebCrypto. Claims: sub (user id), country (home
// country claim), role, sid (sessions.id), type ('access' | 'refresh'),
// iat, exp, jti. Verification pins alg=HS256 exactly (no alg confusion, no
// 'none'), requires exp + sub, rejects expired/not-yet-valid, and compares
// the signature in constant time. The raw token is never stored; D1 keeps
// SHA-256 hashes (sessions.token_hash / refresh_hash).
// ---------------------------------------------------------------------------

async function hmacKey(signingKey) {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(String(signingKey)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

function encodeJsonSegment(obj) {
  return bytesToB64Url(encoder.encode(JSON.stringify(obj)));
}

export async function signSessionJwt(
  { sub, country, role = 'user', sid = null, type = 'access',
    scope = null },
  signingKey,
  { nowMs, ttlSeconds = SESSION_ACCESS_TTL_SECONDS } = {},
) {
  const iat = Math.floor(nowMs / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    sub,
    country,
    role,
    type,
    iat,
    exp: iat + ttlSeconds,
    jti: crypto.randomUUID(),
    ...(sid ? { sid } : {}),
    // WS tickets (type 'ws') carry one bound scope, e.g.
    // 'chat:<conversation_id>' / 'auction:<listing_id>', so a
    // ticket leaked from a socket URL opens nothing else and
    // expires in a minute; it is never an access/refresh token
    // (expectedType checks reject it on every API surface).
    ...(scope ? { scope } : {}),
  };
  const signingInput = encodeJsonSegment(header) + '.' + encodeJsonSegment(payload);
  const key = await hmacKey(signingKey);
  const sig = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, encoder.encode(signingInput)),
  );
  return signingInput + '.' + bytesToB64Url(sig);
}

export async function verifySessionJwt(token, signingKey, { nowMs, expectedType = 'access' } = {}) {
  const fail = (reason) => ({ ok: false, reason, claims: null });
  if (typeof token !== 'string' || token.length === 0 || token.length > 8192 || !signingKey) return fail('malformed');
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) return fail('malformed');
  const headerBytes = b64UrlToBytes(parts[0]);
  const payloadBytes = b64UrlToBytes(parts[1]);
  const sigBytes = b64UrlToBytes(parts[2]);
  if (!headerBytes || !payloadBytes || !sigBytes) return fail('malformed');
  let header;
  let payload;
  try {
    header = JSON.parse(decoder.decode(headerBytes));
    payload = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return fail('malformed');
  }
  // Alg pinning before any signature work: anything but HS256 (including
  // 'none' and RS256-confusion) is rejected outright.
  if (!header || header.alg !== 'HS256') return fail('alg_rejected');
  if (header.typ !== undefined && header.typ !== 'JWT') return fail('alg_rejected');
  const key = await hmacKey(signingKey);
  const expectedSig = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, encoder.encode(parts[0] + '.' + parts[1])),
  );
  if (!timingSafeEqualBytes(sigBytes, expectedSig)) return fail('bad_signature');
  if (!payload || typeof payload.sub !== 'string' || payload.sub.length === 0) {
    return fail('malformed');
  }
  if (expectedType && payload.type !== expectedType) return fail('wrong_type');
  const nowSec = Math.floor(nowMs / 1000);
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return fail('malformed');
  if (nowSec >= payload.exp) return fail('expired');
  if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat)) return fail('malformed');
  if (payload.iat > nowSec + 60) return fail('not_yet_valid');
  if (payload.nbf !== undefined &&
      (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf) || nowSec + 60 < payload.nbf)) {
    return fail('not_yet_valid');
  }
  if (payload.sid !== undefined && (typeof payload.sid !== 'string' || payload.sid.length > 128)) return fail('malformed');
  if (payload.scope !== undefined && (typeof payload.scope !== 'string' || payload.scope.length > 256)) return fail('malformed');
  if (payload.country !== undefined && !SUPPORTED_COUNTRIES.includes(payload.country)) return fail('malformed');
  if (payload.role !== undefined && !['user', 'moderator', 'admin'].includes(payload.role)) return fail('malformed');
  return { ok: true, reason: 'ok', claims: payload };
}

// Bearer token extraction; returns null for anything that is not exactly
// "Bearer <token>" (case-insensitive scheme per RFC 7235).
export function bearerToken(authorizationHeader) {
  if (typeof authorizationHeader !== 'string') return null;
  const m = /^Bearer[ \t]+([^\s]+)$/i.exec(authorizationHeader.trim());
  return m ? m[1] : null;
}

// ---------------------------------------------------------------------------
// Guest-first gate classifier (expansion of logic.mjs classifyRoute; that
// function stays for Phase 0 compatibility, this is the Phase 1 authority
// the router uses). Public: home, health, providers, browse/search/detail
// and other read-only discovery, plus the sign-in endpoints themselves.
// Auth-required actions, checked BEFORE public rules so a protected
// sub-route can never slip through a public prefix: publish, message,
// comment, reveal_contact, offers, viewings, buy_requests, bids, personal.
// Unknown mutations fail closed (auth/personal); unknown reads stay guest
// so new public discovery routes do not break guest browsing, and the
// router still 404s anything unbuilt -- classification is not routing.
// ---------------------------------------------------------------------------

const AUTH_GATE_RULES = [
  // Sign-in management + personal data (before public auth endpoints below).
  ['*', /^\/api\/auth\/(me|sessions|mfa|logout|request-account-deletion|phone-verification)\b/, 'personal'],
  ['*', /^\/api\/(users\/me|favorites|hidden-listings|following|notifications|coins|referral\/me|reports|blocks|watches|price-alerts|push|collections\/mine|seller|deal-confirmations|deal-ratings|deal-receipts|inspections|rental-requests|reservations)\b/, 'personal'],
  ['*', /^\/api\/admin\b/, 'personal'],
  // Publish / manage own listings.
  ['POST', /^\/api\/listings\/?$/, 'publish'],
  ['PUT', /^\/api\/listings\/[^/]+\/?$/, 'publish'],
  ['DELETE', /^\/api\/listings\/[^/]+\/?$/, 'publish'],
  ['POST', /^\/api\/listings\/[^/]+\/(renew|republish|pause|resume|mark-sold|boost|confirm-availability|possession-challenge|price-drop-schedule|screening-questions|car-timeline|moving-mode|trade-in|follower-offer|offer-to-interested|haggle-rule|deal-confirmation|deal-receipt|applications|quality-score|risk-preview|suggest-price)\b/, 'publish'],
  ['PUT', /^\/api\/listings\/[^/]+\/(price-drop-schedule|screening-questions|car-timeline|moving-mode|haggle-rule)\b/, 'publish'],
  ['DELETE', /^\/api\/listings\/[^/]+\/(boost|possession-challenge|price-drop-schedule|moving-mode|haggle-rule)\b/, 'publish'],
  ['POST', /^\/api\/listings\/(quality-score|duplicate-check|risk-preview|suggest-price)\/?$/, 'publish'],
  ['*', /^\/api\/listings\/me\b/, 'personal'],
  ['POST', /^\/api\/ai\/listing-autofill\b/, 'publish'],
  // Message / contact a seller (chat, masked call, voice).
  ['*', /^\/api\/chat\b/, 'message'],
  ['*', /^\/api\/voice\b/, 'message'],
  ['POST', /^\/api\/listings\/[^/]+\/masked-call\/?$/, 'message'],
  // Comment / ask on a listing (reads stay public below).
  ['POST', /^\/api\/listings\/[^/]+\/(comments|questions)\/?$/, 'comment'],
  ['DELETE', /^\/api\/listing-(comments|questions)\/[^/]+\/?$/, 'comment'],
  ['POST', /^\/api\/listing-questions\/[^/]+\/(hide|unhide)\/?$/, 'comment'],
  ['POST', /^\/api\/sellers\/[^/]+\/ratings\/?$/, 'comment'],
  // Reveal seller contact details.
  ['GET', /^\/api\/listings\/[^/]+\/contact\/?$/, 'reveal_contact'],
  ['POST', /^\/api\/listings\/[^/]+\/reveal-contact\/?$/, 'reveal_contact'],
  // Offers / haggling.
  ['POST', /^\/api\/listings\/[^/]+\/offers\/?$/, 'offers'],
  ['GET', /^\/api\/listings\/[^/]+\/offers\/?$/, 'offers'],
  ['*', /^\/api\/(listing-offers|bundle-offers|seller-offers|offers)\b/, 'offers'],
  // Viewings / inspections scheduling (safety-tips is a public read,
  // carved out in PUBLIC_GATE_RULES but checked after auth rules, so
  // it is excluded here by exact-shape patterns).
  ['POST', /^\/api\/viewings\/?$/, 'viewings'],
  ['GET', /^\/api\/viewings\/mine\/?$/, 'viewings'],
  ['POST', /^\/api\/viewings\/[^/]+\/(cancel|check-in|complete|report-no-show|respond)\b/, 'viewings'],
  ['POST', /^\/api\/listings\/[^/]+\/inspections\/?$/, 'viewings'],
  ['POST', /^\/api\/listings\/[^/]+\/reserve-request\/?$/, 'viewings'],
  ['POST', /^\/api\/listings\/[^/]+\/rental-requests\/?$/, 'viewings'],
  // Buy requests.
  ['*', /^\/api\/buy-requests\b/, 'buy_requests'],
  // Bids / auctions participation (state/bids reads stay public below).
  ['POST', /^\/api\/auctions\/[^/]+\/(bid|buy-now)\/?$/, 'bids'],
  ['POST', /^\/api\/auctions\/[^/]+\/room\/(live|messages|presence)\/?$/, 'bids'],
  ['*', /^\/api\/ws\b/, 'bids'],
  // Follow a seller.
  ['POST', /^\/api\/sellers\/[^/]+\/follow\/?$/, 'personal'],
  ['DELETE', /^\/api\/sellers\/[^/]+\/follow\/?$/, 'personal'],
  // Saved search is personal; search itself is public below.
  ['POST', /^\/api\/search\/save\/?$/, 'personal'],
  ['*', /^\/api\/search\/(saved|history)\b/, 'personal'],
  // S15: real recently-viewed, saved compare set, follow targets
  // are personal; compare of public listings stays a guest read.
  ['*', /^\/api\/listings\/recent\b/, 'personal'],
  ['*', /^\/api\/compare\/set\b/, 'personal'],
  ['*', /^\/api\/follow\/(category|location)\b/, 'personal'],
];

const PUBLIC_GATE_RULES = [
  ['*', /^\/?$/, null], // home
  ['GET', /^\/(health|api\/health)\/?$/, null],
  ['GET', /^\/api\/auth\/providers\/?$/, null],
  // Sign-in endpoints themselves are guest-reachable by definition.
  ['*', /^\/api\/auth\/(otp|google|apple|snapchat|x|login|register|forgot-password|reset-password|resend-verification|verify-email|refresh)\b/, null],
  ['GET', /^\/api\/listings(\/[^/]+)?\/?$/, null], // browse + detail
  ['GET', /^\/api\/listings\/(recommended|trending|stories|by-slug\/[^/]+|map\/nearby)\/?$/, null],
  ['GET', /^\/api\/listings\/[^/]+\/(comments|questions|similar|neighbors|share-pack|price-position|price-history|valuation|why-we-warn|car-timeline|moving-mode|price-vote|inspection-template)\/?$/, null],
  ['GET', /^\/api\/search\/(suggest|trending|multi-location)\/?$/, null],
  ['POST', /^\/api\/search\/empty\/?$/, null],
  ['GET', /^\/api\/(meta|categories|locations|entities|employers|geo|sold-prices|real-estate|barter|deals|deal-stories)\b/, null],
  ['GET', /^\/api\/sellers\/[^/]+(\/(listings|ratings|response-time|seriousness|follow-status|bundle-preset))?\/?$/, null],
  ['GET', /^\/api\/auctions\/(active|[^/]+\/(state|bids|room))\/?$/, null],
  ['GET', /^\/api\/viewings\/safety-tips\/?$/, null],
  ['GET', /^\/api\/economy\/config\/?$/, null],
  ['POST', /^\/api\/referral\/open\/?$/, null],
  ['POST', /^\/api\/(valuation|tools\/finance-calculator)\/?$/, null],
  ['GET', /^\/api\/ai\/(providers\/status|price-badge\/[^/]+)\/?$/, null],
  ['GET', /^\/api\/compare\/listings\/?$/, null],
];

export function classifyGuestGate(method, pathname) {
  const m = String(method || 'GET').toUpperCase();
  const path = String(pathname || '/');
  for (const [ruleMethod, pattern, action] of AUTH_GATE_RULES) {
    if ((ruleMethod === '*' || ruleMethod === m) && pattern.test(path)) {
      return { access: 'auth', action };
    }
  }
  for (const [ruleMethod, pattern] of PUBLIC_GATE_RULES) {
    if ((ruleMethod === '*' || ruleMethod === m) && pattern.test(path)) {
      return { access: 'guest', action: null };
    }
  }
  // Fail closed for unknown mutations; unknown reads stay guest (router
  // 404s unbuilt routes, so this never exposes data by itself).
  if (m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS') {
    return { access: 'auth', action: 'personal' };
  }
  return { access: 'guest', action: null };
}

// ---------------------------------------------------------------------------
// Optional password (never required). PBKDF2-HMAC-SHA256 via WebCrypto,
// 100k iterations (the Workers WebCrypto deriveBits ceiling -- 210k
// throws on the platform, it does not merely run slow), 16-byte random
// salt, constant-time compare. Honest limits: 100k is below the OWASP
// 600k recommendation and still exceeds the Workers Free 10ms CPU
// budget, so local mode is opt-in (PASSWORD_AUTH_MODE=local_pbkdf2 on
// Paid) and the default is OTP/social, with 'external' delegating to a
// verifier service. It is never weakened below 100k to fit a budget.
// Stored format: pbkdf2-sha256$iter$saltB64$hashB64.
// ---------------------------------------------------------------------------
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
export const PASSWORD_PBKDF2_ITERATIONS = 100000;
// Fixed dummy stored-hash for timing-equalized unknown-account logins.
export const DUMMY_PASSWORD_HASH =
  'pbkdf2-sha256$100000$AAAAAAAAAAAAAAAAAAAAAA==$' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
export function passwordAuthMode(env) {
  const mode = typeof env?.PASSWORD_AUTH_MODE === 'string'
    ? env.PASSWORD_AUTH_MODE.trim().toLowerCase() : '';
  if (mode === 'local_pbkdf2' || mode === 'external') return mode;
  return 'otp_only';
}
const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
// One strength rule everywhere a password is set (register, reset,
// change): 8..128 chars with at least one letter and one digit -- the
// same floor the clients' strength meter calls not-very-weak, enforced
// server-side so a direct API caller cannot set 'aaaaaaaa'.
export function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < PASSWORD_MIN_LENGTH) return 'password_too_short';
  if (pw.length > PASSWORD_MAX_LENGTH) return 'password_too_long';
  if (!/\p{L}/u.test(pw) || !/\d/.test(pw)) return 'password_weak';
  return null;
}
export const PASSWORD_POLICY = {
  min_length: PASSWORD_MIN_LENGTH,
  max_length: PASSWORD_MAX_LENGTH,
  requires_letter: true,
  requires_digit: true,
};
async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return new Uint8Array(bits);
}
export async function hashPassword(password, iterations = PASSWORD_PBKDF2_ITERATIONS) {
  // Workers WebCrypto ceiling is 100k deriveBits iterations:
  // anything else throws on the platform. Never mint a hash this
  // runtime cannot verify; a caller asking for another count
  // gets the one supported count, stated in the stored format.
  if (iterations !== PASSWORD_PBKDF2_ITERATIONS) {
    iterations = PASSWORD_PBKDF2_ITERATIONS;
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, iterations);
  return `pbkdf2-sha256$${iterations}$${b64(salt)}$${b64(hash)}`;
}
export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2-sha256') return false;
  const iterations = Number(parts[1]);
  // Above the Workers 100k ceiling deriveBits throws; a stored
  // hash from an external verifier at a higher count cannot be
  // verified here and must fail as a clean mismatch, never a
  // 500 (and never silently weakened).
  if (!Number.isInteger(iterations) ||
      iterations !== PASSWORD_PBKDF2_ITERATIONS) return false;
  let salt; let expected;
  try { salt = unb64(parts[2]); expected = unb64(parts[3]); } catch { return false; }
  if (salt.length < 16 || expected.length !== 32) return false;
  let actual;
  try { actual = await pbkdf2(password, salt, iterations); }
  catch { return false; }
  let diff = 0;
  for (let i = 0; i < 32; i += 1) diff |= actual[i] ^ expected[i];
  return diff === 0;
}
