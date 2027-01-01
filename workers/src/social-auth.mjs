// Phase 1 slice: social OAuth (Google / Apple / Snapchat / X).
//
// Pure + handler logic, dependency-free, WebCrypto only (identical in
// Workers and Node >= 19), mirroring src/auth.mjs conventions: nowMs is
// epoch milliseconds, errors are { detail, code }, ASCII-only file.
//
// Honesty rules:
//   * A provider whose env vars are absent answers 503
//     provider_not_configured. Nothing is faked, no placeholder client id.
//   * SESSION_SIGNING_KEY absent -> 503 state_signing_not_configured.
//   * Persistence/session issuance are injected callbacks; when a callback
//     needed for the resolved action is not wired, the handler answers 501
//     persistence_not_wired instead of pretending an account was created.
//
// State token design (CSRF + PKCE round-trip without server storage):
//   state = b64url(payloadJson) "." b64url(HMAC-SHA256(macKey, payloadB64))
//   payload = { v, purpose, provider, nonce, country, returnTo, iat, exp,
//               cv } where cv is the PKCE code_verifier AES-256-GCM
//   encrypted under encKey (random 12-byte IV prepended, b64url).
//   macKey/encKey are domain-separated SHA-256 derivations of
//   SESSION_SIGNING_KEY, so the session JWT key is never used raw here.
//   The verifier is therefore both integrity-protected (HMAC) and secret
//   (AES-GCM): someone who intercepts the authorization code + state still
//   cannot read the verifier, and every provider here is also a
//   confidential client (client_secret / Apple client-secret JWT stays
//   server-side), so a leaked code alone cannot be exchanged.
//   State is single-purpose, provider-bound and expires (default 10 min).
//   Since migration 0075 it is also single-use: the callback claims
//   SHA-256(provider:nonce) in oauth_state_nonces (injected
//   deps.consumeStateNonce) before the code exchange, so replaying
//   the same state inside its TTL fails closed even with a fresh
//   provider code. Without the injected store (unit harnesses) the
//   claim is skipped; the routed worker always wires it.
//
// Account resolution (resolveAccountPlan, pure):
//   1. Existing (provider, subject) identity -> that user, always. The
//      identity is global; the user's home country is fixed at creation
//      and never moved by a later login from another country.
//   2. Else a VERIFIED provider email matching an existing user whose
//      own email is verified -> link the identity to that user (home
//      country = that user's). Matching an UNVERIFIED existing email
//      is a conflict (pre-hijack guard, U-100).
//   3. An UNVERIFIED email matching an existing user NEVER auto-links:
//      conflict (account-takeover guard).
//   4. Else a new user, which requires an explicitly supported country
//      (SA AE KW QA BH OM EG). Unsupported/missing country is rejected /
//      asked for, never silently substituted (country isolation).
//   The caller persists with the D1 unique indexes (identities
//   UNIQUE(provider, provider_subject), users partial UNIQUE(email)) as
//   the race backstop: on a uniqueness conflict, re-run resolution.
//
// Apple notes: scope "name email" requires response_mode=form_post;
// Apple sends the user's name only on the FIRST authorization, in the
// form field `user` (JSON). The client secret is an ES256 JWT signed
// with the .p8 key (APPLE_PRIVATE_KEY, PKCS#8 PEM) -- implemented here
// with WebCrypto ECDSA P-256; no signing stub.

import {
  SUPPORTED_COUNTRIES,
  normalizeEmail,
  parseSupportedCountry,
  timingSafeEqualBytes,
} from './auth.mjs';
import { legacyHostOnlyClearCookies } from './auth-cookies.mjs';
import {
  isDbUnavailableError, SERVICE_BUSY_CODE, SERVICE_BUSY_MESSAGE_AR,
  SERVICE_BUSY_MESSAGE_EN, SERVICE_BUSY_RETRY_AFTER_SECONDS,
} from './service-busy.mjs';

export const SOCIAL_PROVIDERS = Object.freeze(['google', 'apple', 'snapchat', 'x']);
// Snapchat Login Kit canonical registration (docs/SNAPCHAT-LOGIN-KIT-AR.md):
// ONE confidential-client redirect serves web AND mobile; the mobile
// app only differs in the final shaary:// return after the server
// callback. The legacy frontend page (/auth/snapchat/callback) and
// the callback-redirect bridge are NOT sent as redirect_uri, so
// registering only those in the Snap portal strands login with
// redirect_uri_mismatch. Fail closed on any other value instead of
// sending a doomed authorization request.
export const SNAPCHAT_APP_DISPLAY_NAME = 'Shaary';
export const SNAPCHAT_APP_DOMAIN = 'shaary.net';
export const SNAPCHAT_CANONICAL_REDIRECT_URI =
  'https://api.shaary.net/api/auth/snapchat/callback';
export function isCanonicalSnapchatRedirectUri(raw) {
  if (typeof raw !== 'string') return false;
  const t = raw.trim();
  if (t === SNAPCHAT_CANONICAL_REDIRECT_URI) return true;
  // Local development only; never a public/legacy/foreign host.
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/api\/auth\/snapchat\/callback$/.test(t);
}
export const STATE_TTL_MS = 10 * 60 * 1000;
export const JWKS_CACHE_TTL_MS = 60 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 60;

// Static provider endpoints/scopes. Env var names match src/env.ts and
// providerFlags() in src/logic.mjs exactly.
export const PROVIDER_META = {
  google: {
    authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenEndpoint: 'https://oauth2.googleapis.com/token',
    jwksUri: 'https://www.googleapis.com/oauth2/v3/certs',
    issuers: ['https://accounts.google.com', 'accounts.google.com'],
    scope: 'openid email profile',
    pkce: true,
    nonce: true,
    envVars: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI'],
  },
  apple: {
    authorizationEndpoint: 'https://appleid.apple.com/auth/authorize',
    tokenEndpoint: 'https://appleid.apple.com/auth/token',
    jwksUri: 'https://appleid.apple.com/auth/keys',
    issuers: ['https://appleid.apple.com'],
    scope: 'name email',
    pkce: false, // Apple does not support PKCE; form_post + nonce instead.
    nonce: true,
    envVars: [
      'APPLE_CLIENT_ID',
      'APPLE_TEAM_ID',
      'APPLE_KEY_ID',
      'APPLE_PRIVATE_KEY',
      'APPLE_REDIRECT_URI',
    ],
  },
  snapchat: {
    authorizationEndpoint: 'https://accounts.snapchat.com/accounts/oauth2/auth',
    tokenEndpoint: 'https://accounts.snapchat.com/accounts/oauth2/token',
    userinfoEndpoint:
      'https://kit.snapchat.com/v1/me?query=' +
      encodeURIComponent('{me{externalId,displayName,bitmoji{avatar}}}'),
    // user.external_id is REQUIRED here: the userinfo query below
    // asks for externalId and normalizeProfile uses it as the
    // identity subject. Without this scope Snapchat returns no
    // externalId, so every Snapchat login died as
    // userinfo_no_subject (the legacy backend requested all three;
    // the Workers port dropped external_id).
    scope:
      'https://auth.snapchat.com/oauth2/api/user.external_id ' +
      'https://auth.snapchat.com/oauth2/api/user.display_name ' +
      'https://auth.snapchat.com/oauth2/api/user.bitmoji.avatar',
    pkce: true,
    nonce: false,
    displayName: SNAPCHAT_APP_DISPLAY_NAME,
    domain: SNAPCHAT_APP_DOMAIN,
    canonicalRedirectUri: SNAPCHAT_CANONICAL_REDIRECT_URI,
    envVars: ['SNAPCHAT_CLIENT_ID', 'SNAPCHAT_CLIENT_SECRET', 'SNAPCHAT_REDIRECT_URI'],
  },
  x: {
    authorizationEndpoint: 'https://x.com/i/oauth2/authorize',
    tokenEndpoint: 'https://api.twitter.com/2/oauth2/token',
    userinfoEndpoint:
      'https://api.twitter.com/2/users/me?user.fields=profile_image_url,name,username',
    // X does not return an email to ordinary apps; profile.email is null.
    scope: 'tweet.read users.read',
    pkce: true,
    nonce: false,
    envVars: ['X_CLIENT_ID', 'X_CLIENT_SECRET', 'X_REDIRECT_URI'],
  },
};

for (const meta of Object.values(PROVIDER_META)) {
  for (const v of Object.values(meta)) if (Array.isArray(v)) Object.freeze(v);
  Object.freeze(meta);
}
Object.freeze(PROVIDER_META);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Malformed-input hardening helpers. Every public entry point treats its
// arguments as untrusted: throwing getters/proxies fail closed, numbers
// must be finite and in range (NaN comparisons are always false, which
// previously let expired state/ID tokens through), and identity-bearing
// strings reject control / zero-width / bidi characters so visually
// identical duplicates cannot mint separate identities.
const MAX_NOW_MS = 4102444800000; // 2100-01-01T00:00:00Z
const BAD_TEXT_RE =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
const VERIFIER_RE = /^[A-Za-z0-9\-._~]+$/;

function sget(o, k) {
  try {
    return o == null ? undefined : o[k];
  } catch {
    return undefined;
  }
}
function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function argObj(v) {
  return isObj(v) ? v : {};
}
function validNowMs(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_NOW_MS;
}
function validSigningKey(v) {
  return typeof v === 'string' && v.trim().length >= 16 && v.length <= 4096 && !BAD_TEXT_RE.test(v);
}
function visibleText(v, max) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length > 0 && t.length <= max && !BAD_TEXT_RE.test(t) ? t : null;
}
function tokenText(v, max) {
  const t = visibleText(v, max);
  return t && !/\s/.test(t) ? t : null;
}
function subjectText(v) {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) return String(v);
  return tokenText(v, 255);
}
function userIdValue(v) {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v !== 0) return v;
  return tokenText(v, 128);
}
function cleanEmail(v) {
  const e = normalizeEmail(v);
  return e && !BAD_TEXT_RE.test(e) ? e : null;
}
function validHttpsUrl(v, { max = 2048, allowLocalHttp = false, noFragment = false } = {}) {
  const t = visibleText(v, max);
  if (!t || /\s/.test(t)) return null;
  let u;
  try {
    u = new URL(t);
  } catch {
    return null;
  }
  if (u.username || u.password || !u.hostname) return null;
  if (noFragment && u.hash) return null;
  if (u.protocol === 'https:') return t;
  if (
    allowLocalHttp && u.protocol === 'http:' &&
    (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]')
  ) return t;
  return null;
}
function sanitizeTtlMs(v, fallback, cap) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(v, cap) : fallback;
}

export function isSocialProvider(raw) {
  if (typeof raw !== 'string' || raw.length > 32) return null;
  const p = raw.toLowerCase();
  return SOCIAL_PROVIDERS.includes(p) ? p : null;
}

// Config view for one provider. `missing` lists env var NAMES only (never
// values) so a 503 can say exactly what the owner still has to set.
// The returned object contains secrets: internal use only, never serialize.
// A present-but-malformed value (javascript: redirect URI, control chars
// in a client id, unbounded secret) counts as missing: fail closed.
export function providerConfig(env = {}, provider) {
  const e = argObj(env);
  const p = isSocialProvider(provider);
  if (!p) return { provider: null, configured: false, missing: [], unknown: true };
  const meta = PROVIDER_META[p];
  const prefix = p.toUpperCase();
  const valueFor = (name) => {
    const v = sget(e, name);
    if (name === 'SNAPCHAT_REDIRECT_URI') {
      return isCanonicalSnapchatRedirectUri(v) ? v.trim() : null;
    }
    if (name.endsWith('_REDIRECT_URI')) {
      return validHttpsUrl(v, { allowLocalHttp: true, noFragment: true });
    }
    if (name === 'APPLE_PRIVATE_KEY') {
      return typeof v === 'string' && v.trim().length > 0 && v.length <= 16384 &&
        !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(v)
        ? v
        : null;
    }
    if (name.endsWith('_CLIENT_SECRET')) return visibleText(v, 4096);
    return tokenText(v, 512);
  };
  const missing = meta.envVars.filter((name) => valueFor(name) === null);
  return {
    provider: p,
    configured: missing.length === 0,
    missing,
    clientId: valueFor(prefix + '_CLIENT_ID'),
    clientSecret: valueFor(prefix + '_CLIENT_SECRET'),
    redirectUri: valueFor(prefix + '_REDIRECT_URI'),
    teamId: p === 'apple' ? valueFor('APPLE_TEAM_ID') : null,
    keyId: p === 'apple' ? valueFor('APPLE_KEY_ID') : null,
    privateKey: p === 'apple' ? valueFor('APPLE_PRIVATE_KEY') : null,
    meta,
  };
}

export function socialProviderFlags(env = {}) {
  const flags = {};
  for (const p of SOCIAL_PROVIDERS) flags[p] = providerConfig(env, p).configured;
  return flags;
}

// ---------------------------------------------------------------------------
// Encoding helpers (same shapes as auth.mjs).
// ---------------------------------------------------------------------------

function bytesToB64Url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function b64UrlToBytes(s) {
  if (typeof s !== 'string' || s.length > 32768 || !/^[A-Za-z0-9_-]*$/.test(s)) return null;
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

function b64UrlJson(obj) {
  return bytesToB64Url(encoder.encode(JSON.stringify(obj)));
}

function randomB64Url(byteLength) {
  return bytesToB64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

// Only same-site absolute paths may round-trip as returnTo (open-redirect
// guard): must start with single '/', no scheme, no backslash, no controls.
export function sanitizeReturnTo(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (s.length === 0 || s.length > 512) return null;
  if (!s.startsWith('/') || s.startsWith('//') || s.includes('\\')) return null;
  if (/[\u0000-\u0020\u007f]/.test(s) || BAD_TEXT_RE.test(s)) return null;
  // Encoded slash/backslash right after the leading slash can be
  // re-interpreted as a protocol-relative URL by downstream layers.
  if (/^\/%(2f|5c)/i.test(s)) return null;
  return s;
}

// Mobile deep-link return (legacy Python parity, lost in the Workers
// port: mobile sent mobile_redirect, Workers ignored it, and the
// callback stranded the app on the web origin). Only the app's own
// schemes may receive tokens; exp:// only outside production.
export function sanitizeMobileRedirect(raw, env = {}) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (s === 'shaary://auth/callback') return s;
  const environment = sget(argObj(env), 'ENVIRONMENT');
  if (environment !== 'production' &&
      /^exp:\/\/[A-Za-z0-9.\-_:]+\/--\/auth\/callback$/.test(s)) return s;
  return null;
}

// ---------------------------------------------------------------------------
// PKCE (RFC 7636, S256 only -- plain is refused).
// ---------------------------------------------------------------------------

export function generateCodeVerifier() {
  return randomB64Url(32); // 43 chars, within the 43..128 RFC range
}

export async function computeCodeChallenge(codeVerifier) {
  const v = tokenText(codeVerifier, 128);
  if (!v || !VERIFIER_RE.test(v)) return null;
  return bytesToB64Url(await sha256(encoder.encode(v)));
}

// ---------------------------------------------------------------------------
// Signed + encrypted state token (see header for the design).
// ---------------------------------------------------------------------------

async function deriveKeys(signingKey) {
  const macRaw = await sha256(encoder.encode('shaary:social-state-mac:v1:' + signingKey));
  const encRaw = await sha256(encoder.encode('shaary:social-state-enc:v1:' + signingKey));
  const macKey = await crypto.subtle.importKey(
    'raw', macRaw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'],
  );
  const encKey = await crypto.subtle.importKey(
    'raw', encRaw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'],
  );
  return { macKey, encKey };
}

export async function createStateToken(input) {
  const args = argObj(input);
  const signingKey = sget(args, 'signingKey');
  if (!validSigningKey(signingKey)) return { ok: false, code: 'state_signing_not_configured' };
  const provider = isSocialProvider(sget(args, 'provider'));
  if (!provider) return { ok: false, code: 'unknown_provider' };
  const nonce = tokenText(sget(args, 'nonce'), 128);
  if (!nonce) return { ok: false, code: 'invalid_nonce' };
  const nowMs = sget(args, 'nowMs');
  if (!validNowMs(nowMs)) return { ok: false, code: 'invalid_now_ms' };
  const countryRaw = sget(args, 'country');
  let country = null;
  if (countryRaw != null) {
    country = parseSupportedCountry(countryRaw);
    if (!country) return { ok: false, code: 'invalid_country' };
  }
  const verifierRaw = sget(args, 'codeVerifier');
  let codeVerifier = null;
  if (verifierRaw != null) {
    codeVerifier = tokenText(verifierRaw, 128);
    if (!codeVerifier || !VERIFIER_RE.test(codeVerifier)) {
      return { ok: false, code: 'invalid_code_verifier' };
    }
  }
  const ttlMs = sanitizeTtlMs(sget(args, 'ttlMs'), STATE_TTL_MS, 30 * 60 * 1000);
  const { macKey, encKey } = await deriveKeys(signingKey);
  let cv = null;
  if (codeVerifier) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, encKey, encoder.encode(codeVerifier)),
    );
    const joined = new Uint8Array(iv.length + ct.length);
    joined.set(iv, 0);
    joined.set(ct, iv.length);
    cv = bytesToB64Url(joined);
  }
  const payload = {
    v: 1,
    purpose: 'social_oauth',
    provider,
    nonce,
    country,
    returnTo: sanitizeReturnTo(sget(args, 'returnTo')),
    mr: sanitizeMobileRedirect(sget(args, 'mobileRedirect'), sget(args, 'env') ?? {}),
    cv,
    iat: nowMs,
    exp: nowMs + ttlMs,
  };
  const payloadB64 = b64UrlJson(payload);
  const sig = new Uint8Array(
    await crypto.subtle.sign('HMAC', macKey, encoder.encode(payloadB64)),
  );
  return { ok: true, state: payloadB64 + '.' + bytesToB64Url(sig), payload };
}

export async function verifyStateToken(state, opts) {
  const fail = (reason) => ({ ok: false, reason, payload: null });
  const o = argObj(opts);
  const signingKey = sget(o, 'signingKey');
  if (!validSigningKey(signingKey)) return fail('state_signing_not_configured');
  const nowMs = sget(o, 'nowMs');
  if (!validNowMs(nowMs)) return fail('invalid_now_ms');
  const expectedProvider = sget(o, 'expectedProvider');
  if (typeof state !== 'string' || state.length > 8192 || BAD_TEXT_RE.test(state) || /\s/.test(state)) {
    return fail('malformed');
  }
  const dot = state.lastIndexOf('.');
  if (dot <= 0) return fail('malformed');
  const payloadB64 = state.slice(0, dot);
  const sig = b64UrlToBytes(state.slice(dot + 1));
  const payloadBytes = b64UrlToBytes(payloadB64);
  if (!sig || !payloadBytes) return fail('malformed');
  const { macKey, encKey } = await deriveKeys(signingKey);
  const expectedSig = new Uint8Array(
    await crypto.subtle.sign('HMAC', macKey, encoder.encode(payloadB64)),
  );
  if (!timingSafeEqualBytes(sig, expectedSig)) return fail('bad_signature');
  let payload;
  try {
    payload = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return fail('malformed');
  }
  if (!isObj(payload) || payload.v !== 1 || payload.purpose !== 'social_oauth') {
    return fail('bad_purpose');
  }
  // Exact lowercase provider only: 'GOOGLE' previously passed the
  // allowlist check but was returned verbatim to downstream lookups.
  if (!SOCIAL_PROVIDERS.includes(payload.provider)) return fail('bad_provider');
  if (expectedProvider != null && payload.provider !== expectedProvider) {
    return fail('provider_mismatch');
  }
  // Finite, ordered, short-lived: exp=1e999 parses to Infinity and
  // previously never expired; NaN nowMs made every comparison false.
  if (
    typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) ||
    typeof payload.iat !== 'number' || !Number.isFinite(payload.iat) ||
    payload.exp <= payload.iat || payload.exp - payload.iat > 31 * 60 * 1000
  ) return fail('malformed');
  if (nowMs >= payload.exp) return fail('expired');
  if (payload.iat > nowMs + CLOCK_SKEW_SECONDS * 1000) return fail('not_yet_valid');
  const nonce = tokenText(payload.nonce, 128);
  if (!nonce) return fail('malformed');
  let country = null;
  if (payload.country != null) {
    country = parseSupportedCountry(payload.country);
    if (!country) return fail('malformed');
  }
  let codeVerifier = null;
  if (payload.cv != null) {
    const joined = typeof payload.cv === 'string' && payload.cv.length <= 512
      ? b64UrlToBytes(payload.cv)
      : null;
    if (!joined || joined.length <= 12) return fail('malformed');
    try {
      const pt = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: joined.slice(0, 12) }, encKey, joined.slice(12),
      );
      codeVerifier = tokenText(decoder.decode(pt), 128);
    } catch {
      return fail('verifier_decrypt_failed');
    }
    if (!codeVerifier || !VERIFIER_RE.test(codeVerifier)) return fail('malformed');
  }
  return {
    ok: true,
    reason: 'ok',
    payload: {
      provider: payload.provider,
      nonce,
      country,
      returnTo: sanitizeReturnTo(payload.returnTo),
      mobileRedirect: sanitizeMobileRedirect(payload.mr, { ENVIRONMENT: 'development' }),
      codeVerifier,
      iat: payload.iat,
      exp: payload.exp,
    },
  };
}

// ---------------------------------------------------------------------------
// Authorization URL.
// ---------------------------------------------------------------------------

export async function buildAuthorizationUrl(input) {
  const args = argObj(input);
  const env = argObj(sget(args, 'env'));
  const p = isSocialProvider(sget(args, 'provider'));
  if (!p) return { ok: false, status: 404, code: 'unknown_provider', provider: null };
  const cfg = providerConfig(env, p);
  if (!cfg.configured) {
    return { ok: false, status: 503, code: 'provider_not_configured', provider: p, missing: cfg.missing };
  }
  if (!validSigningKey(sget(env, 'SESSION_SIGNING_KEY'))) {
    return { ok: false, status: 503, code: 'state_signing_not_configured', provider: p };
  }
  const nowMs = sget(args, 'nowMs');
  if (!validNowMs(nowMs)) return { ok: false, status: 400, code: 'invalid_now_ms', provider: p };
  const countryRaw = sget(args, 'country');
  let parsedCountry = null;
  if (countryRaw != null && !(typeof countryRaw === 'string' && countryRaw.trim() === '')) {
    parsedCountry = parseSupportedCountry(countryRaw);
    if (!parsedCountry) {
      return { ok: false, status: 400, code: 'unsupported_country', provider: p };
    }
  }
  const mobileRaw = sget(args, 'mobileRedirect');
  const mobileRedirect = sanitizeMobileRedirect(mobileRaw, env);
  if (mobileRaw != null && mobileRaw !== '' && !mobileRedirect) {
    return { ok: false, status: 400, code: 'invalid_mobile_redirect', provider: p };
  }
  const meta = cfg.meta;
  const nonceRaw = sget(args, 'nonce');
  const useNonce = nonceRaw == null ? randomB64Url(16) : tokenText(nonceRaw, 128);
  if (!useNonce) return { ok: false, status: 400, code: 'invalid_nonce', provider: p };
  let verifier = null;
  if (meta.pkce) {
    const verifierRaw = sget(args, 'codeVerifier');
    if (verifierRaw == null) {
      verifier = generateCodeVerifier();
    } else {
      // An empty/short injected verifier previously produced a challenge
      // in the URL with no verifier in state (callback always failed),
      // or a guessable verifier. RFC 7636 range is 43..128.
      verifier = tokenText(verifierRaw, 128);
      if (!verifier || verifier.length < 43 || !VERIFIER_RE.test(verifier)) {
        return { ok: false, status: 400, code: 'invalid_code_verifier', provider: p };
      }
    }
  }
  const stateResult = await createStateToken({
    provider: p,
    nonce: useNonce,
    codeVerifier: verifier,
    country: parsedCountry,
    returnTo: sget(args, 'returnTo'),
    mobileRedirect,
    env,
    signingKey: sget(env, 'SESSION_SIGNING_KEY'),
    nowMs,
  });
  if (!stateResult.ok) {
    const status = stateResult.code.startsWith('invalid_') ? 400 : 503;
    return { ok: false, status, code: stateResult.code, provider: p };
  }

  const url = new URL(meta.authorizationEndpoint);
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('redirect_uri', cfg.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', meta.scope);
  url.searchParams.set('state', stateResult.state);
  if (meta.nonce) url.searchParams.set('nonce', useNonce);
  if (meta.pkce) {
    url.searchParams.set('code_challenge', await computeCodeChallenge(verifier));
    url.searchParams.set('code_challenge_method', 'S256');
  }
  if (p === 'apple') url.searchParams.set('response_mode', 'form_post');
  return {
    ok: true,
    provider: p,
    url: url.toString(),
    state: stateResult.state,
    nonce: useNonce,
    country: parsedCountry,
    expiresAtMs: stateResult.payload.exp,
  };
}

// ---------------------------------------------------------------------------
// Apple client-secret JWT (ES256, WebCrypto ECDSA P-256).
// ---------------------------------------------------------------------------

function pemToDer(pem) {
  if (typeof pem !== 'string' || pem.length > 16384) throw new Error('apple_key_invalid');
  const body = pem
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  if (!body || body.length > 8192 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) {
    throw new Error('apple_key_invalid');
  }
  const bin = atob(body); // throws on garbage; caller converts to error
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function createAppleClientSecret(env = {}, opts) {
  const cfg = providerConfig(env, 'apple');
  if (!cfg.configured) return { ok: false, status: 503, code: 'provider_not_configured', missing: cfg.missing };
  const o = argObj(opts);
  const nowMs = sget(o, 'nowMs');
  if (!validNowMs(nowMs)) return { ok: false, status: 400, code: 'invalid_now_ms' };
  const ttlRaw = sget(o, 'ttlSeconds');
  const ttlSeconds =
    typeof ttlRaw === 'number' && Number.isFinite(ttlRaw) && ttlRaw >= 1
      ? Math.min(Math.floor(ttlRaw), 15777000) // Apple cap: 6 months
      : 3600;
  let key;
  try {
    key = await crypto.subtle.importKey(
      'pkcs8',
      pemToDer(cfg.privateKey),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );
  } catch {
    // Key present but unusable (wrong format/curve): honest config error,
    // never a fake secret. Owner must supply the .p8 PKCS#8 PEM contents.
    return { ok: false, status: 503, code: 'apple_key_invalid' };
  }
  const iat = Math.floor(nowMs / 1000);
  const header = { alg: 'ES256', kid: cfg.keyId, typ: 'JWT' };
  const claims = {
    iss: cfg.teamId,
    iat,
    exp: iat + ttlSeconds,
    aud: 'https://appleid.apple.com',
    sub: cfg.clientId,
  };
  const signingInput = b64UrlJson(header) + '.' + b64UrlJson(claims);
  // WebCrypto ECDSA returns raw r||s, which is exactly the JWS ES256 form.
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(signingInput),
    ),
  );
  return { ok: true, clientSecret: signingInput + '.' + bytesToB64Url(sig), claims };
}

// ---------------------------------------------------------------------------
// Code exchange (injectable fetch). Provider error bodies are never echoed
// verbatim; only a sanitized provider error code is surfaced.
// ---------------------------------------------------------------------------

function sanitizedProviderError(body) {
  const raw = sget(argObj(body), 'error');
  const code = typeof raw === 'string' ? raw : tokenText(sget(argObj(raw), 'code'), 64);
  return code && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? code : null;
}

function providerStatusOf(res) {
  const status = sget(res, 'status');
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
    ? status
    : null;
}
async function readJsonBody(res) {
  const json = sget(res, 'json');
  if (typeof json !== 'function') return null;
  try {
    const body = await json.call(res);
    return isObj(body) ? body : null;
  } catch {
    return null;
  }
}

export async function exchangeCode(input) {
  const args = argObj(input);
  const env = argObj(sget(args, 'env'));
  const p = isSocialProvider(sget(args, 'provider'));
  if (!p) return { ok: false, status: 404, code: 'unknown_provider' };
  const cfg = providerConfig(env, p);
  if (!cfg.configured) {
    return { ok: false, status: 503, code: 'provider_not_configured', provider: p, missing: cfg.missing };
  }
  const code = tokenText(sget(args, 'code'), 4096);
  if (!code) return { ok: false, status: 400, code: 'missing_code', provider: p };
  let codeVerifier = null;
  if (cfg.meta.pkce) {
    codeVerifier = tokenText(sget(args, 'codeVerifier'), 128);
    if (!codeVerifier || !VERIFIER_RE.test(codeVerifier)) {
      return { ok: false, status: 400, code: 'missing_code_verifier', provider: p };
    }
  }
  const fetchRaw = sget(args, 'fetchImpl');
  const fetchImpl = fetchRaw === undefined ? fetch : fetchRaw;
  if (typeof fetchImpl !== 'function') {
    return { ok: false, status: 502, code: 'provider_unreachable', provider: p };
  }
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: cfg.redirectUri,
    client_id: cfg.clientId,
  });
  if (cfg.meta.pkce) form.set('code_verifier', codeVerifier);
  const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
  if (p === 'x') {
    // X confidential clients authenticate with HTTP Basic. Encode as
    // UTF-8 first: btoa() throws on non-Latin1 secrets.
    const basic = bytesToB64Url(encoder.encode(cfg.clientId + ':' + cfg.clientSecret))
      .replaceAll('-', '+')
      .replaceAll('_', '/');
    headers.authorization = 'Basic ' + basic + '='.repeat((4 - (basic.length % 4)) % 4);
  } else if (p === 'apple') {
    const secret = await createAppleClientSecret(env, { nowMs: sget(args, 'nowMs') });
    if (!secret.ok) return { ...secret, provider: p };
    form.set('client_secret', secret.clientSecret);
  } else {
    form.set('client_secret', cfg.clientSecret);
  }
  let res;
  try {
    res = await fetchImpl(cfg.meta.tokenEndpoint, { method: 'POST', headers, body: form.toString(), signal: AbortSignal.timeout(10000) });
  } catch {
    return { ok: false, status: 502, code: 'provider_unreachable', provider: p };
  }
  const body = await readJsonBody(res);
  const accessToken = body ? tokenText(sget(body, 'access_token'), 8192) : null;
  if (sget(res, 'ok') !== true || !body || !accessToken) {
    return {
      ok: false,
      status: 502,
      code: 'token_exchange_failed',
      provider: p,
      providerStatus: providerStatusOf(res),
      providerError: sanitizedProviderError(body),
    };
  }
  const expiresIn = sget(body, 'expires_in');
  return {
    ok: true,
    provider: p,
    tokens: {
      accessToken,
      idToken: tokenText(sget(body, 'id_token'), 16384),
      refreshToken: tokenText(sget(body, 'refresh_token'), 8192),
      expiresIn:
        typeof expiresIn === 'number' && Number.isFinite(expiresIn) &&
        expiresIn >= 0 && expiresIn <= 315576000
          ? Math.floor(expiresIn)
          : null,
      scope: visibleText(sget(body, 'scope'), 1024),
    },
  };
}

// ---------------------------------------------------------------------------
// JWKS fetching with cache + one forced refresh on unknown kid (key
// rotation). Injectable fetch; a fresh cache per test, one module-level
// cache for the Worker (module state survives across requests in an
// isolate; TTL bounds staleness).
// ---------------------------------------------------------------------------

export function createJwksCache(input) {
  const args = argObj(input);
  const fetchRaw = sget(args, 'fetchImpl');
  const fetchImpl = fetchRaw === undefined ? fetch : fetchRaw;
  // NaN ttl previously made the freshness comparison always false, so a
  // cached (possibly revoked) key set was served forever.
  const ttlMs = sanitizeTtlMs(sget(args, 'ttlMs'), JWKS_CACHE_TTL_MS, 24 * 60 * 60 * 1000);
  const entries = new Map(); // uri -> { keys: Map(kid->jwk), fetchedAtMs }
  async function load(uri, nowMs) {
    if (typeof fetchImpl !== 'function') throw new Error('jwks_fetch_failed:0');
    const res = await fetchImpl(uri, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    if (sget(res, 'ok') !== true) throw new Error('jwks_fetch_failed:' + providerStatusOf(res));
    const body = await readJsonBody(res);
    const rawKeys = body ? sget(body, 'keys') : null;
    const keys = new Map();
    for (const jwk of (Array.isArray(rawKeys) ? rawKeys.slice(0, 100) : [])) {
      if (!isObj(jwk)) continue;
      const kid = tokenText(sget(jwk, 'kid'), 256);
      if (!kid || keys.has(kid)) continue; // first key for a kid wins
      // Snapshot primitive fields so a getter cannot change the key
      // between the kid check and importKey.
      const snapshot = {};
      let bad = false;
      for (const k of Object.keys(jwk).slice(0, 32)) {
        const v = sget(jwk, k);
        if (v === undefined) { bad = true; break; }
        if (typeof v === 'string' && v.length <= 8192) snapshot[k] = v;
        else if (Array.isArray(v) && v.length <= 8 && v.every((x) => typeof x === 'string' && x.length <= 8192)) snapshot[k] = [...v];
        else if (typeof v === 'boolean') snapshot[k] = v;
      }
      if (!bad && snapshot.kid === kid) keys.set(kid, snapshot);
    }
    if (!entries.has(uri) && entries.size >= 32) {
      entries.delete(entries.keys().next().value);
    }
    entries.set(uri, { keys, fetchedAtMs: nowMs });
    return keys;
  }
  return {
    async getKey(uri, kid, nowMs) {
      const cleanUri = validHttpsUrl(uri, { allowLocalHttp: true });
      const cleanKid = tokenText(kid, 256);
      if (!cleanUri || !cleanKid || !validNowMs(nowMs)) return null;
      let entry = entries.get(cleanUri);
      if (!entry || nowMs - entry.fetchedAtMs >= ttlMs) {
        await load(cleanUri, nowMs);
        entry = entries.get(cleanUri);
      }
      if (!entry.keys.has(cleanKid)) {
        // Unknown kid: providers rotate keys; refresh once, then
        // negative-cache the miss for 60s so forged kids cannot force
        // a JWKS fetch per request (amplification).
        if (entry.missAtMs && nowMs - entry.missAtMs < 60000) return null;
        await load(cleanUri, nowMs);
        entry = entries.get(cleanUri);
        if (!entry.keys.has(cleanKid)) {
          entry.missAtMs = nowMs;
          return null;
        }
      }
      return entry.keys.get(cleanKid) ?? null;
    },
    _size: () => entries.size,
  };
}

const defaultJwksCache = createJwksCache();

// ---------------------------------------------------------------------------
// ID token verification (Google/Apple): RS256 only, JWKS signature,
// iss allowlist, aud == our client id, exp/iat with small skew, nonce
// bound to the state token, sub required. alg confusion (none/HS256)
// is rejected before any key use.
// ---------------------------------------------------------------------------

export async function verifyIdToken(input) {
  const fail = (reason) => ({ ok: false, reason, claims: null });
  const args = argObj(input);
  const p = isSocialProvider(sget(args, 'provider'));
  if (!p || !PROVIDER_META[p].jwksUri) return fail('provider_has_no_id_token');
  // NaN nowMs previously made exp/iat comparisons false, accepting
  // expired ID tokens. Fail closed before any claim is trusted.
  const nowMs = sget(args, 'nowMs');
  if (!validNowMs(nowMs)) return fail('invalid_now_ms');
  const clientId = tokenText(sget(args, 'clientId'), 512);
  if (!clientId) return fail('missing_client_id');
  const nonceRaw = sget(args, 'nonce');
  const nonce = nonceRaw == null ? null : tokenText(nonceRaw, 128);
  if (nonceRaw != null && !nonce) return fail('bad_nonce');
  const idToken = sget(args, 'idToken');
  if (typeof idToken !== 'string' || idToken.length === 0 || idToken.length > 16384 ||
      BAD_TEXT_RE.test(idToken) || /\s/.test(idToken)) {
    return fail('missing_id_token');
  }
  const parts = idToken.split('.');
  if (parts.length !== 3) return fail('malformed');
  let header;
  let claims;
  try {
    header = JSON.parse(decoder.decode(b64UrlToBytes(parts[0]) ?? new Uint8Array(0)));
    claims = JSON.parse(decoder.decode(b64UrlToBytes(parts[1]) ?? new Uint8Array(0)));
  } catch {
    return fail('malformed');
  }
  if (!isObj(header) || !isObj(claims)) return fail('malformed');
  if (header.alg !== 'RS256') return fail('bad_alg');
  if (header.typ != null && header.typ !== 'JWT') return fail('bad_typ');
  const kid = tokenText(header.kid, 256);
  if (!kid) return fail('missing_kid');
  const signature = b64UrlToBytes(parts[2]);
  if (!signature || signature.length < 128 || signature.length > 1024) return fail('malformed');

  const jwksCacheRaw = sget(args, 'jwksCache');
  const fetchRaw = sget(args, 'fetchImpl');
  const fetchImpl = fetchRaw === undefined ? fetch : fetchRaw;
  let cache;
  if (jwksCacheRaw != null) {
    if (typeof sget(jwksCacheRaw, 'getKey') !== 'function') return fail('jwks_unavailable');
    cache = jwksCacheRaw;
  } else {
    cache = fetchImpl === fetch ? defaultJwksCache : createJwksCache({ fetchImpl });
  }
  const jwksUriRaw = sget(args, 'jwksUri');
  const jwksUri = jwksUriRaw == null
    ? PROVIDER_META[p].jwksUri
    : validHttpsUrl(jwksUriRaw, { allowLocalHttp: true });
  if (!jwksUri) return fail('jwks_unavailable');
  let jwk;
  try {
    jwk = await cache.getKey(jwksUri, kid, nowMs);
  } catch {
    return fail('jwks_unavailable');
  }
  if (!jwk) return fail('unknown_kid');
  let key;
  try {
    key = await crypto.subtle.importKey(
      'jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'],
    );
  } catch {
    return fail('bad_jwk');
  }
  let valid;
  try {
    valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5', key, signature, encoder.encode(parts[0] + '.' + parts[1]),
    );
  } catch {
    return fail('bad_signature');
  }
  if (!valid) return fail('bad_signature');

  if (!PROVIDER_META[p].issuers.includes(claims.iss)) return fail('bad_iss');
  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (auds.length > 10 || !auds.every((a) => typeof a === 'string') || !auds.includes(clientId)) {
    return fail('bad_aud');
  }
  if (auds.length > 1 && claims.azp !== clientId) return fail('bad_azp');
  const nowSec = Math.floor(nowMs / 1000);
  // exp=1e999 parses to Infinity and previously never expired.
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) ||
      nowSec >= claims.exp + CLOCK_SKEW_SECONDS) {
    return fail('expired');
  }
  if (typeof claims.iat !== 'number' || !Number.isFinite(claims.iat)) return fail('missing_iat');
  if (claims.iat > nowSec + CLOCK_SKEW_SECONDS) return fail('not_yet_valid');
  if (claims.exp - claims.iat > 7 * 24 * 3600) return fail('bad_exp');
  if (claims.nbf != null &&
      (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf) ||
       claims.nbf > nowSec + CLOCK_SKEW_SECONDS)) {
    return fail('not_yet_valid');
  }
  if (nonce != null && claims.nonce !== nonce) return fail('bad_nonce');
  if (!subjectText(claims.sub)) return fail('missing_sub');
  return { ok: true, reason: 'ok', claims };
}

// ---------------------------------------------------------------------------
// Userinfo (X / Snapchat) + profile normalization.
// Normalized profile: { provider, subject, email, emailVerified, name,
// avatar } -- email normalized lower-case or null, emailVerified boolean
// (true only on an explicit provider assertion), name/avatar null when
// the provider did not supply them. Never invent a field.
// ---------------------------------------------------------------------------

function cleanString(v, max = 256) {
  return visibleText(v, max);
}

function cleanAvatar(v) {
  return validHttpsUrl(v, { max: 1024 });
}

function truthyClaim(v) {
  return v === true || v === 'true';
}

export function normalizeProfile(provider, source = {}, extra = {}) {
  const p = isSocialProvider(provider);
  if (!p || !isObj(source)) return null;
  const ex = argObj(extra);
  let subject = null;
  let email = null;
  let emailVerified = false;
  let name = null;
  let avatar = null;
  if (p === 'google' || p === 'apple') {
    subject = subjectText(sget(source, 'sub'));
    email = cleanEmail(sget(source, 'email'));
    emailVerified = email !== null && truthyClaim(sget(source, 'email_verified'));
    name = cleanString(sget(source, 'name'));
    avatar = cleanAvatar(sget(source, 'picture'));
    if (p === 'apple' && !name) {
      const appleName = sget(argObj(sget(ex, 'appleUser')), 'name');
      if (isObj(appleName)) {
        const first = cleanString(sget(appleName, 'firstName'), 128);
        const last = cleanString(sget(appleName, 'lastName'), 128);
        name = [first, last].filter(Boolean).join(' ') || null;
      }
    }
  } else if (p === 'x') {
    const dataRaw = sget(source, 'data');
    const data = isObj(dataRaw) ? dataRaw : source;
    subject = subjectText(sget(data, 'id'));
    name = cleanString(sget(data, 'name')) ?? cleanString(sget(data, 'username'));
    avatar = cleanAvatar(sget(data, 'profile_image_url'));
    // X returns no email to ordinary apps: email stays null, unverified.
  } else if (p === 'snapchat') {
    const dataRaw = sget(source, 'data');
    const meRaw = isObj(dataRaw) ? sget(dataRaw, 'me') : sget(source, 'me');
    const me = isObj(meRaw) ? meRaw : source;
    subject = subjectText(sget(me, 'externalId'));
    name = cleanString(sget(me, 'displayName'));
    avatar = cleanAvatar(sget(argObj(sget(me, 'bitmoji')), 'avatar'));
    // Snapchat Login Kit returns no email in these scopes: stays null.
  }
  if (!subject) return null;
  return { provider: p, subject, email, emailVerified, name, avatar };
}

export async function fetchUserProfile(input) {
  const args = argObj(input);
  const p = isSocialProvider(sget(args, 'provider'));
  if (!p || !PROVIDER_META[p].userinfoEndpoint) {
    return { ok: false, status: 400, code: 'provider_has_no_userinfo', provider: p };
  }
  const accessToken = tokenText(sget(args, 'accessToken'), 8192);
  if (!accessToken) return { ok: false, status: 400, code: 'missing_access_token', provider: p };
  const fetchRaw = sget(args, 'fetchImpl');
  const fetchImpl = fetchRaw === undefined ? fetch : fetchRaw;
  if (typeof fetchImpl !== 'function') {
    return { ok: false, status: 502, code: 'provider_unreachable', provider: p };
  }
  let res;
  try {
    res = await fetchImpl(PROVIDER_META[p].userinfoEndpoint, {
      headers: { authorization: 'Bearer ' + accessToken, accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    return { ok: false, status: 502, code: 'provider_unreachable', provider: p };
  }
  const body = await readJsonBody(res);
  if (sget(res, 'ok') !== true || !body) {
    return {
      ok: false, status: 502, code: 'userinfo_failed', provider: p,
      providerStatus: providerStatusOf(res), providerError: sanitizedProviderError(body),
    };
  }
  const profile = normalizeProfile(p, body);
  if (!profile) return { ok: false, status: 502, code: 'userinfo_no_subject', provider: p };
  return { ok: true, provider: p, profile };
}

// ---------------------------------------------------------------------------
// Account resolution plan (pure; see header for the rules).
// identityUser / emailUser: { id, countryCode|country_code, status } | null
// ---------------------------------------------------------------------------

function userCountry(user) {
  const u = argObj(user);
  return parseSupportedCountry(sget(u, 'countryCode') ?? sget(u, 'country_code') ?? '');
}

function userActive(user) {
  let status;
  try {
    status = argObj(user).status ?? 'active';
  } catch {
    return false; // throwing status getter must not read as active
  }
  return status === 'active';
}

export function resolveAccountPlan(input) {
  const args = argObj(input);
  const rawProfile = sget(args, 'profile');
  if (!isObj(rawProfile)) return { action: 'reject', code: 'invalid_profile' };
  let provider; let subjectRaw; let emailRaw0; let verifiedRaw; let nameRaw; let avatarRaw;
  try {
    provider = rawProfile.provider;
    subjectRaw = rawProfile.subject;
    emailRaw0 = rawProfile.email;
    verifiedRaw = rawProfile.emailVerified;
    nameRaw = rawProfile.name;
    avatarRaw = rawProfile.avatar;
  } catch {
    return { action: 'reject', code: 'invalid_profile' };
  }
  const subject = subjectText(subjectRaw);
  if (!SOCIAL_PROVIDERS.includes(provider) || !subject) {
    return { action: 'reject', code: 'invalid_profile' };
  }
  const emailRaw = emailRaw0;
  const email = emailRaw == null ? null : cleanEmail(emailRaw);
  if (emailRaw != null && !email) return { action: 'reject', code: 'invalid_profile' };
  // Strict boolean only: emailVerified 'false'/1 previously auto-linked
  // an existing account (truthy check) -- the takeover guard itself.
  // Return a clean profile copy, never echo caller-supplied extra fields.
  const profile = {
    provider,
    subject,
    email,
    emailVerified: email !== null && verifiedRaw === true,
    name: cleanString(nameRaw),
    avatar: cleanAvatar(avatarRaw),
  };
  const identityUser = sget(args, 'identityUser');
  const emailUser = sget(args, 'emailUser');
  const requestedCountry = sget(args, 'requestedCountry');
  if (identityUser != null) {
    const userId = isObj(identityUser) ? userIdValue(sget(identityUser, 'id')) : null;
    if (userId == null) return { action: 'reject', code: 'invalid_user' };
    if (!userActive(identityUser)) return { action: 'reject', code: 'account_not_active' };
    const homeCountry = userCountry(identityUser);
    const requested = typeof requestedCountry === 'string'
      ? parseSupportedCountry(requestedCountry)
      : null;
    return {
      action: 'login',
      userId,
      homeCountry,
      // Identity is global, home country fixed: a login "from" another
      // supported country is noted, never applied as a move.
      countryMismatch: Boolean(requested && homeCountry && requested !== homeCountry),
      profile,
    };
  }
  if (profile.email && emailUser != null) {
    if (!profile.emailVerified) {
      // Unverified provider email must never take over / link an account.
      return { action: 'conflict', code: 'email_conflict_unverified', profile };
    }
    const userId = isObj(emailUser) ? userIdValue(sget(emailUser, 'id')) : null;
    if (userId == null) return { action: 'reject', code: 'invalid_user' };
    if (!userActive(emailUser)) return { action: 'reject', code: 'account_not_active' };
    // Pre-hijack guard (U-100, mirrors the email-OTP path in
    // auth-routes.ts): a verified provider email may auto-link ONLY
    // to an existing account whose own email is verified. Otherwise
    // an attacker who password-registered the victim's email (never
    // verified) would keep password access after the victim's first
    // social login links into that account. Fail closed as conflict;
    // the owner signs in with the existing method and links manually.
    const existingVerifiedAt = sget(emailUser, 'email_verified_at');
    const existingEmailVerified =
      (typeof existingVerifiedAt === 'number' &&
        Number.isFinite(existingVerifiedAt) && existingVerifiedAt > 0) ||
      sget(emailUser, 'emailVerified') === true ||
      sget(emailUser, 'email_verified') === true;
    if (!existingEmailVerified) {
      return { action: 'conflict', code: 'email_conflict_unverified_existing', profile };
    }
    return {
      action: 'link_and_login',
      userId,
      homeCountry: userCountry(emailUser),
      profile,
    };
  }
  if (requestedCountry == null ||
      (typeof requestedCountry === 'string' && requestedCountry.trim() === '')) {
    return { action: 'needs_country', code: 'country_required', supportedCountries: [...SUPPORTED_COUNTRIES], profile };
  }
  const country = parseSupportedCountry(requestedCountry);
  if (!country) {
    return { action: 'reject', code: 'unsupported_country', supportedCountries: [...SUPPORTED_COUNTRIES], profile };
  }
  return {
    action: 'create_user',
    homeCountry: country,
    profile,
    // Store the email (unique index guards races) but only a verified
    // provider assertion may set email_verified_at.
    email: profile.email,
    emailVerified: profile.emailVerified === true,
  };
}

// ---------------------------------------------------------------------------
// HTTP handlers. deps: { fetchImpl, nowMs (number|fn), jwksCache,
//   findIdentityUser(provider, subject), findUserByEmail(email),
//   linkIdentity(userId, profile), createUser(plan) -> user,
//   issueSession(user, plan) -> opaque session object }
// All persistence callbacks may be async. Responses never contain provider
// tokens, client secrets, or the code verifier.
// ---------------------------------------------------------------------------

function jsonResponse(data, status = 200, headers = {}) {
  let text;
  try {
    text = JSON.stringify(data);
  } catch {
    text = null;
  }
  if (typeof text !== 'string' || text.length > 262144) {
    // Circular/BigInt/huge injected session objects must not throw out
    // of the handler or leak an unbounded body.
    return new Response('{"detail":"internal_error","code":"internal_error"}', {
      status: 500,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });
  }
  return new Response(text, {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

function errorResponse(status, code, extra = {}, headers = {}) {
  return jsonResponse({ detail: code, code, ...extra }, status, headers);
}

function resolveNowMs(deps) {
  const raw = sget(argObj(deps), 'nowMs');
  let value;
  try {
    value = typeof raw === 'function' ? raw() : raw;
  } catch {
    return null;
  }
  if (value === undefined) value = Date.now();
  return validNowMs(value) ? value : null;
}

function requestParts(request) {
  const urlRaw = sget(request, 'url');
  const method = sget(request, 'method');
  if (typeof urlRaw !== 'string' || urlRaw.length > 8192 || typeof method !== 'string') {
    return null;
  }
  let url;
  try {
    url = new URL(urlRaw);
  } catch {
    return null;
  }
  const headers = sget(request, 'headers');
  const getHeader = (name) => {
    const get = sget(headers, 'get');
    if (typeof get !== 'function') return null;
    try {
      const v = get.call(headers, name);
      return typeof v === 'string' ? v : null;
    } catch {
      return null;
    }
  };
  return { url, method, getHeader };
}

// Browser binder (2026-12-29 X-button fix): the web frontend starts X
// (and may start any provider) with an XHR, stores {state, binder} in
// sessionStorage, then navigates to the provider. The binder is an
// HMAC of provider+state under a key derived from the session signing
// key, so the callback can verify a presented binder without any
// server-side storage. It is the XHR-flow equivalent of the
// oauth_state cookie: an attacker who starts a flow learns the binder
// for THEIR state but cannot plant it in a victim tab's
// sessionStorage, so their code+state+binder cannot log a victim in.
async function browserBinderFor(signingKey, provider, state) {
  if (!validSigningKey(signingKey) || !isSocialProvider(provider) ||
      typeof state !== 'string' || state.length === 0 || state.length > 8192) {
    return null;
  }
  const keyRaw = await sha256(
    encoder.encode('shaary:oauth-browser-binder:v1:' + signingKey),
  );
  const key = await crypto.subtle.importKey(
    'raw', keyRaw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign(
    'HMAC', key, encoder.encode(provider + '.' + state),
  ));
  return bytesToB64Url(sig);
}

// Start response shape: a top-level browser navigation wants the 302
// (Google/Snapchat/Apple buttons navigate with browser_redirect=1 so
// the state cookie is first-party on this host). An XHR/fetch start
// (the X button) cannot follow a cross-origin 302 to the provider and
// needs JSON {auth_url, state, browser_binder} instead -- answering
// 302 there was the live X-button bug. Detection, in order:
// browser_redirect=1 forces 302; format=json forces JSON; otherwise
// XHR/fetch headers (X-Requested-With, Sec-Fetch-Mode other than
// navigate, or an Accept that asks for JSON without HTML) mean JSON.
function wantsJsonStart(parts) {
  const q = parts.url.searchParams;
  if (q.get('browser_redirect') === '1') return false;
  if (q.get('format') === 'json') return true;
  const xrw = (parts.getHeader('x-requested-with') ?? '').toLowerCase();
  if (xrw === 'xmlhttprequest') return true;
  const fetchMode = (parts.getHeader('sec-fetch-mode') ?? '').toLowerCase();
  if (fetchMode && fetchMode !== 'navigate') return true;
  const accept = (parts.getHeader('accept') ?? '').toLowerCase();
  return accept.includes('application/json') && !accept.includes('text/html');
}

function isBrowserNavigation(parts) {
  const fetchMode = (parts.getHeader('sec-fetch-mode') ?? '').toLowerCase();
  if (fetchMode === 'navigate') return true;
  if (fetchMode) return false;
  const accept = (parts.getHeader('accept') ?? '').toLowerCase();
  return accept.includes('text/html');
}

export async function handleSocialAuthStart(request, env = {}, provider, deps = {}) {
  const parts = requestParts(request);
  if (!parts) return errorResponse(400, 'invalid_request');
  const nowMs = resolveNowMs(deps);
  if (nowMs == null) return errorResponse(500, 'internal_error');
  const result = await buildAuthorizationUrl({
    env: argObj(env),
    provider,
    country: parts.url.searchParams.get('country'),
    returnTo: parts.url.searchParams.get('return_to'),
    mobileRedirect: parts.url.searchParams.get('mobile_redirect'),
    nowMs,
  });
  if (!result.ok) {
    return errorResponse(result.status, result.code, {
      provider: result.provider,
      // Security (2026-12-28 live audit): never list missing env var
      // names in a public response; cfg.missing stays internal.
      ...(result.code === 'unsupported_country' ? { supported_countries: [...SUPPORTED_COUNTRIES] } : {}),
    });
  }
  // Bind the state to THIS browser (login-CSRF guard): the callback
  // must present the same state in an HttpOnly cookie set here. An
  // attacker who initiates a flow cannot plant this cookie in a
  // victim's browser, so their code+state cannot log the victim in.
  // Apple returns via cross-site form_post: a SameSite=Lax cookie is
  // withheld on cross-site POSTs older than Chrome's ~2-minute
  // Lax+POST window, so a slow Apple sign-in lost its state cookie
  // and failed invalid_state. SameSite=None (Secure+HttpOnly) for
  // Apple only; the login-CSRF property is unchanged because the
  // cookie value must still equal the presented state and an
  // attacker cannot plant this cookie in a victim browser.
  // Per-provider cookie name: one shared oauth_state cookie meant
  // starting a second provider in another tab overwrote the first
  // flow's binding and its callback failed invalid_state.
  const stateCookie =
    'oauth_state_' + result.provider + '=' + result.state +
    '; HttpOnly; Secure; SameSite=' +
    (result.provider === 'apple' ? 'None' : 'Lax') +
    '; Path=/api/auth; Max-Age=600';
  if (wantsJsonStart(parts)) {
    const binder = await browserBinderFor(
      sget(argObj(env), 'SESSION_SIGNING_KEY'), result.provider, result.state,
    );
    if (!binder) return errorResponse(503, 'state_signing_not_configured', {
      provider: result.provider,
    });
    return jsonResponse({
      provider: result.provider,
      // auth_url/state/browser_binder are the exact fields the web
      // frontend consumes; authorization_url kept for older clients.
      auth_url: result.url,
      authorization_url: result.url,
      state: result.state,
      browser_binder: binder,
      expires_at: result.expiresAtMs,
    }, 200, { 'set-cookie': stateCookie });
  }
  return new Response(null, {
    status: 302,
    headers: { location: result.url, 'cache-control': 'no-store', 'set-cookie': stateCookie },
  });
}

async function readCallbackParams(request, parts) {
  const params = new Map();
  const bodyKeys = new Set();
  const put = (k, v, fromBody = false) => {
    if (typeof k !== 'string' || k.length > 64 || typeof v !== 'string' || v.length > 16384) {
      return false;
    }
    if (params.has(k) || params.size >= 50) return false; // duplicate keys rejected
    params.set(k, v);
    if (fromBody) bodyKeys.add(k);
    return true;
  };
  for (const [k, v] of parts.url.searchParams.entries()) {
    if (!put(k, v)) return null;
  }
  const declaredRaw = parts.getHeader('content-length');
  if (declaredRaw != null && (!/^\d+$/.test(declaredRaw.trim()) || Number(declaredRaw) > 65536)) {
    return null;
  }
  if (parts.method === 'POST') {
    const contentType = (parts.getHeader('content-type') ?? '').slice(0, 256);
    try {
      if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
        const formData = sget(request, 'formData');
        if (typeof formData !== 'function') return null;
        const form = await formData.call(request);
        for (const [k, v] of form.entries()) {
          if (typeof v === 'string' && !put(k, v, true)) return null;
        }
      } else if (contentType.includes('application/json')) {
        const json = sget(request, 'json');
        if (typeof json !== 'function') return null;
        const body = await json.call(request);
        if (!isObj(body)) return null;
        const entries = Object.entries(body);
        if (entries.length > 50) return null;
        for (const [k, v] of entries) {
          if (typeof v === 'string' && !put(k, v, true)) return null;
        }
      }
    } catch {
      return null; // malformed body: caller answers invalid_callback
    }
  }
  return { params, bodyKeys };
}

export async function handleSocialAuthCallback(request, env = {}, provider, deps = {}) {
  const parts = requestParts(request);
  if (!parts) return errorResponse(400, 'invalid_request');
  const e = argObj(env);
  const d = argObj(deps);
  const p = isSocialProvider(provider);
  if (!p) return errorResponse(404, 'unknown_provider');
  const cfg = providerConfig(e, p);
  if (!cfg.configured) {
    return errorResponse(503, 'provider_not_configured', { provider: p });
  }
  if (!validSigningKey(sget(e, 'SESSION_SIGNING_KEY'))) {
    return errorResponse(503, 'state_signing_not_configured', { provider: p });
  }
  const callbackParams = await readCallbackParams(request, parts);
  if (!callbackParams) return errorResponse(400, 'invalid_callback', { provider: p });
  const { params, bodyKeys } = callbackParams;
  const cookieHeader = parts.getHeader('cookie') ?? '';
  // Per-provider cookie (current) or the legacy shared oauth_state
  // (flows started before the rename, <=10 min). Either cookie was
  // planted by /start in this browser, so either matching the
  // presented state proves the binding; a duplicated name is
  // ambiguous and ignored.
  const cookieStates = [];
  if (cookieHeader.length <= 8192) {
    for (const name of ['oauth_state_' + p, 'oauth_state']) {
      const matches = [...cookieHeader.matchAll(
        new RegExp('(?:^|;\\s*)' + name + '=([^;]*)', 'g'))];
      if (matches.length === 1) {
        const v = tokenText(matches[0][1], 8192);
        if (v) cookieStates.push(v);
      }
    }
  }
  const presentedState = params.get('state');
  const cookieOk = Boolean(presentedState && cookieStates.some((cookieState) =>
    timingSafeEqualBytes(encoder.encode(cookieState), encoder.encode(presentedState))));
  // XHR-started flows (X button) present the browser_binder the start
  // response issued to that tab instead of relying on the cookie,
  // which may not survive every cross-host hop. Either proof binds
  // the state to the browser that started the flow; neither present
  // or mismatched fails closed exactly as before.
  let binderOk = false;
  // Binder is accepted ONLY from a POST body (the frontend callback
  // page POSTs it from sessionStorage). Accepting it in the query
  // string would let an attacker craft a top-level callback link
  // carrying their own code+state+binder (login CSRF) and rely
  // solely on the frontend pending marker to stop it.
  const presentedBinder = bodyKeys.has('browser_binder')
    ? tokenText(params.get('browser_binder'), 512)
    : null;
  if (!cookieOk && presentedBinder && presentedState) {
    const expectedBinder = await browserBinderFor(
      sget(e, 'SESSION_SIGNING_KEY'), p, presentedState,
    );
    binderOk = Boolean(expectedBinder &&
      timingSafeEqualBytes(encoder.encode(expectedBinder), encoder.encode(presentedBinder)));
  }
  let mobileState = null;
  if (!cookieOk && !binderOk) {
    // Mobile flow: start was an app XHR and consent ran in a separate
    // in-app browser, so no oauth_state cookie can reach this host.
    // The signed state itself carries the allowlisted deep link, and
    // the app only accepts the echoed state it initiated (pending
    // marker), which is the login-CSRF binding for this flow.
    const peek = await verifyStateToken(presentedState, {
      signingKey: sget(e, 'SESSION_SIGNING_KEY'),
      nowMs: resolveNowMs(d) ?? Date.now(),
      expectedProvider: p,
    });
    if (peek.ok && peek.payload.mobileRedirect) mobileState = peek;
    else return errorResponse(400, 'invalid_state', { provider: p, reason: 'state_cookie_mismatch' });
  }
  // Once the signed state proves this is a mobile flow, every
  // outcome (error included) must carry the deep link + echoed
  // state: the router below redirects browser navigations, and an
  // error body without mobile_redirect stranded the in-app browser
  // on the web /auth/callback error page, so openAuthSessionAsync
  // never returned to the app (cancel/conflict/banned all hung).
  const fail = (status, code, extra = {}) => errorResponse(status, code, {
    provider: p, ...extra,
    ...(mobileState
      ? { mobile_redirect: mobileState.payload.mobileRedirect,
          state: presentedState }
      : {}),
  });
  // D1 outage / daily read limit: temporary busy state with a
  // localized message + Retry-After, never a raw internal_error.
  // Browser navigations carry only the code to /auth/callback,
  // where the client maps it to the same localized message.
  const failBusy = () => errorResponse(503, SERVICE_BUSY_CODE, {
    provider: p,
    detail: SERVICE_BUSY_MESSAGE_AR,
    message_ar: SERVICE_BUSY_MESSAGE_AR,
    message_en: SERVICE_BUSY_MESSAGE_EN,
    retry_after_seconds: SERVICE_BUSY_RETRY_AFTER_SECONDS,
    ...(mobileState
      ? { mobile_redirect: mobileState.payload.mobileRedirect,
          state: presentedState }
      : {}),
  }, { 'retry-after': String(SERVICE_BUSY_RETRY_AFTER_SECONDS) });
  // Release the single-use state claim after a D1 outage so the
  // same state can complete once the service recovers (the
  // provider code is spent, but a fresh start is a new state --
  // releasing only avoids a misleading state_replayed verdict).
  let nonceClaimed = false;
  const releaseNonce = async () => {
    if (!nonceClaimed) return;
    nonceClaimed = false;
    const release = sget(d, 'releaseStateNonce');
    if (typeof release !== 'function') return;
    try {
      await release({ provider: p, nonce: stateResult.payload.nonce });
    } catch { /* best effort on a sick DB */ }
  };
  if (params.has('error')) {
    const providerError = sanitizedProviderError({ error: params.get('error') });
    return fail(400, 'provider_error', { provider_error: providerError });
  }
  const nowMs = resolveNowMs(d);
  if (nowMs == null) return fail(500, 'internal_error');
  const stateResult = mobileState ?? await verifyStateToken(params.get('state'), {
    signingKey: sget(e, 'SESSION_SIGNING_KEY'),
    nowMs,
    expectedProvider: p,
  });
  if (!stateResult.ok) {
    return fail(400, 'invalid_state', { reason: stateResult.reason });
  }
  // Fail fast when persistence is not wired: discovering it after
  // the nonce claim + code exchange burned both for a 501 the
  // caller could never retry.
  if (typeof sget(d, 'findIdentityUser') !== 'function') {
    return fail(501, 'persistence_not_wired');
  }
  // Single-use claim (0075): burn the state nonce BEFORE exchanging
  // the code, so a replayed state can never reach a second exchange
  // or session. A store error fails closed (503), never open.
  const consumeNonce = sget(d, 'consumeStateNonce');
  if (consumeNonce !== undefined) {
    if (typeof consumeNonce !== 'function') {
      return fail(503, 'state_store_unavailable');
    }
    let claimed = false;
    try {
      claimed = await consumeNonce({
        provider: p,
        nonce: stateResult.payload.nonce,
        expiresAtMs: stateResult.payload.exp,
        nowMs,
      }) === true;
    } catch (err) {
      if (isDbUnavailableError(err)) return failBusy();
      return fail(503, 'state_store_unavailable');
    }
    if (!claimed) {
      return fail(400, 'invalid_state', { reason: 'state_replayed' });
    }
    nonceClaimed = true;
  }
  const fetchRaw = sget(d, 'fetchImpl');
  const fetchImpl = fetchRaw === undefined ? fetch : fetchRaw;
  const exchanged = await exchangeCode({
    env: e,
    provider: p,
    code: params.get('code'),
    codeVerifier: stateResult.payload.codeVerifier,
    nowMs,
    fetchImpl,
  });
  if (!exchanged.ok) {
    return fail(exchanged.status, exchanged.code, {
      
      ...(exchanged.providerError ? { provider_error: exchanged.providerError } : {}),
    });
  }

  let profile = null;
  if (p === 'google' || p === 'apple') {
    const verified = await verifyIdToken({
      provider: p,
      idToken: exchanged.tokens.idToken,
      clientId: cfg.clientId,
      nonce: stateResult.payload.nonce,
      nowMs,
      fetchImpl,
      jwksCache: sget(d, 'jwksCache') ?? null,
    });
    if (!verified.ok) {
      return fail(401, 'invalid_id_token', { reason: verified.reason });
    }
    let appleUser = null;
    if (p === 'apple' && params.has('user')) {
      try {
        const parsed = JSON.parse(params.get('user'));
        appleUser = isObj(parsed) ? parsed : null;
      } catch {
        appleUser = null; // name is best-effort; identity comes from id_token
      }
    }
    profile = normalizeProfile(p, verified.claims, { appleUser });
  } else {
    const userinfo = await fetchUserProfile({
      env: e, provider: p, accessToken: exchanged.tokens.accessToken, fetchImpl,
    });
    if (!userinfo.ok) {
      return fail(userinfo.status, userinfo.code);
    }
    profile = userinfo.profile;
  }
  if (!profile) return fail(502, 'profile_unavailable');

  const callback = (name) => {
    const fn = sget(d, name);
    return typeof fn === 'function' ? fn : null;
  };
  const findIdentityUser = callback('findIdentityUser');
  const findUserByEmail = callback('findUserByEmail');
  const linkIdentity = callback('linkIdentity');
  const createUser = callback('createUser');
  const issueSession = callback('issueSession');
  let identityUser;
  let emailUser;
  try {
    identityUser = findIdentityUser ? await findIdentityUser(p, profile.subject) : null;
    emailUser =
      !identityUser && profile.email && findUserByEmail
        ? await findUserByEmail(profile.email)
        : null;
  } catch (err) {
    if (isDbUnavailableError(err)) {
      await releaseNonce();
      return failBusy();
    }
    return fail(500, 'internal_error');
  }
  // Without lookup callbacks we cannot honestly claim login/link/create:
  // resolution would be guessing against an empty database.
  if (!findIdentityUser || (profile.email && !identityUser && !findUserByEmail)) {
    return fail(501, 'persistence_not_wired');
  }
  const plan = resolveAccountPlan({
    profile,
    identityUser,
    emailUser,
    requestedCountry: stateResult.payload.country,
  });

  if (plan.action === 'conflict') {
    return fail(409, plan.code);
  }
  if (plan.action === 'needs_country') {
    return fail(400, plan.code, {
       supported_countries: plan.supportedCountries,
    });
  }
  if (plan.action === 'reject') {
    return fail(plan.code === 'account_not_active' ? 403 : 400, plan.code);
  }

  let user = null;
  try {
    if (plan.action === 'login') {
      user = identityUser;
    } else if (plan.action === 'link_and_login') {
      if (!linkIdentity) return fail(501, 'persistence_not_wired');
      await linkIdentity(plan.userId, profile);
      user = emailUser;
    } else if (plan.action === 'create_user') {
      if (!createUser) return fail(501, 'persistence_not_wired');
      user = await createUser(plan);
    }
  } catch (err) {
    if (isDbUnavailableError(err)) {
      await releaseNonce();
      return failBusy();
    }
    // Unique-index race (concurrent first login): re-resolve once
    // against the winner instead of 500ing or forking an account.
    if (!/unique|constraint/i.test(String(sget(err, 'message') ?? err))) {
      return fail(500, 'internal_error');
    }
    let winner;
    try {
      winner = await findIdentityUser(p, profile.subject);
    } catch (winnerErr) {
      if (isDbUnavailableError(winnerErr)) {
        await releaseNonce();
        return failBusy();
      }
      return fail(500, 'internal_error');
    }
    if (!winner || !isObj(winner) || userIdValue(sget(winner, 'id')) == null) {
      return fail(409, 'identity_conflict');
    }
    if (!userActive(winner)) return fail(403, 'account_not_active');
    user = winner;
    plan.action = 'login';
    plan.userId = userIdValue(sget(winner, 'id'));
    plan.homeCountry = userCountry(winner);
  }
  if (!isObj(user) || userIdValue(sget(user, 'id')) == null) {
    // Persistence returned no usable user: never 200 ok with a null id.
    return fail(500, 'internal_error');
  }
  let session = null;
  if (sget(d, 'issueSession') !== undefined) {
    if (!issueSession) return fail(500, 'internal_error');
    try {
      session = await issueSession(user, plan);
    } catch (err) {
      if (isDbUnavailableError(err)) {
        await releaseNonce();
        return failBusy();
      }
      return fail(500, 'internal_error');
    }
    if (!session) {
      // Inactive/deleted between resolution and issuance: never 200 ok
      // without a session.
      return fail(403, 'account_not_active');
    }
    if (isObj(session) && sget(session, 'ok') === false) {
      // In-band failure body (e.g. MFA gate 503 mfa_not_configured
      // embedded by the wiring): surface it as the error it is,
      // never 200 ok:true with no token and no challenge.
      const status = sget(session, 'status');
      if (tokenText(sget(session, 'code'), 80) === SERVICE_BUSY_CODE) {
        await releaseNonce();
        return failBusy();
      }
      return fail(
        typeof status === 'number' && Number.isInteger(status) &&
          status >= 400 && status <= 599 ? status : 503,
        tokenText(sget(session, 'code'), 80) ?? 'session_not_issued');
    }
  }
  // Frontend callback pages (X/Snapchat POST completion) read
  // top-level access_token/refresh_token or mfa_required/challenge_id;
  // nested-only session was another contract mismatch. Mirror the
  // bounded scalar fields at top level, keep `session` for existing
  // clients, but never echo the raw session row (token hashes).
  const sessionObj = isObj(session) ? session : null;
  const publicSession = sessionObj ? { ...sessionObj } : null;
  if (publicSession) delete publicSession.session;
  const topLevel = {};
  if (sessionObj) {
    for (const name of ['access_token', 'refresh_token', 'token_type', 'challenge_id']) {
      const v = tokenText(sget(sessionObj, name), 8192);
      if (v) topLevel[name] = v;
    }
    const expiresIn = sget(sessionObj, 'expires_in');
    if (typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn >= 0) {
      topLevel.expires_in = expiresIn;
    }
    if (sget(sessionObj, 'mfa_required') === true) topLevel.mfa_required = true;
  }
  return jsonResponse({
    ok: true,
    provider: p,
    action: plan.action,
    user_id: userIdValue(sget(user, 'id')) ?? plan.userId ?? null,
    home_country: plan.homeCountry ?? userCountry(user),
    country_mismatch: plan.countryMismatch === true,
    profile: {
      provider: profile.provider,
      subject: profile.subject,
      email: profile.email,
      email_verified: profile.emailVerified,
      name: profile.name,
      avatar: profile.avatar,
    },
    return_to: stateResult.payload.returnTo,
    mobile_redirect: stateResult.payload.mobileRedirect ?? null,
    state: presentedState,
    ...topLevel,
    ...(publicSession ? { session: publicSession } : {}),
  });
}

// Router helper for the contract routes:
//   GET  /api/auth/{google|apple|snapchat|x}/start
//   GET|POST /api/auth/{provider}/callback   (Apple: POST form_post)
// Returns null when the path is not a social-auth route, so index.ts can
// fall through. Native endpoints (/api/auth/apple/native, POST
// /api/auth/google) are a later slice and intentionally not matched.
export async function handleSocialAuthRequest(request, env = {}, deps = {}) {
  const parts = requestParts(request);
  if (!parts) return errorResponse(400, 'invalid_request');
  const match = parts.url.pathname.match(/^\/api\/auth\/(google|apple|snapchat|x)\/(start|callback)$/);
  if (!match) return null;
  const [, provider, action] = match;
  if (action === 'start') {
    if (parts.method !== 'GET') return errorResponse(405, 'method_not_allowed');
    return handleSocialAuthStart(request, env, provider, deps);
  }
  if (parts.method !== 'GET' && parts.method !== 'POST') {
    return errorResponse(405, 'method_not_allowed');
  }
  const res = await handleSocialAuthCallback(request, env, provider, deps);
  // A provider redirect lands here as a top-level browser navigation
  // (Google/Snapchat/X GET, Apple form_post). Answering JSON would
  // strand the user on an api-host JSON page, tokens in plain sight,
  // never signed in on the web origin. Send the browser to the web
  // /auth/callback instead: tokens/MFA challenge in the fragment
  // (never sent to a server, consumed only for a flow that tab
  // started -- see frontend AuthCallback), errors as a bounded code.
  // XHR/API callers (no HTML Accept) keep the JSON contract above.
  if (!isBrowserNavigation(parts)) return res;
  let body = null;
  try {
    body = await res.clone().json();
  } catch {
    body = null;
  }
  if (!isObj(body)) return res;
  const mobileRedirect = sanitizeMobileRedirect(sget(body, 'mobile_redirect'),
    { ENVIRONMENT: 'development' });
  const siteRaw = validHttpsUrl(sget(argObj(env), 'PUBLIC_SITE_URL'), {
    allowLocalHttp: true, noFragment: true,
  });
  // The mobile deep link needs no web origin: gating it on
  // PUBLIC_SITE_URL stranded app sign-in on a JSON page whenever
  // that var was absent/invalid. Only the web target needs it.
  if (!mobileRedirect && !siteRaw) return res;
  const target = mobileRedirect
    ? new URL(mobileRedirect)
    : new URL('/auth/callback', siteRaw);
  const clearCookie =
    'oauth_state_' + provider + '=; HttpOnly; Secure; SameSite=' +
    (provider === 'apple' ? 'None' : 'Lax') + '; Path=/api/auth; Max-Age=0';
  const accessToken = tokenText(sget(body, 'access_token'), 8192);
  const refreshToken = tokenText(sget(body, 'refresh_token'), 8192);
  const challengeId = tokenText(sget(body, 'challenge_id'), 512);
  if (res.status === 200 && sget(body, 'mfa_required') === true && challengeId) {
    target.hash = new URLSearchParams({
      mfa_required: '1', challenge_id: challengeId, login: provider,
      ...(mobileRedirect && tokenText(sget(body, 'state'), 8192)
        ? { state: tokenText(sget(body, 'state'), 8192) } : {}),
    }).toString();
  } else if (res.status === 200 && accessToken) {
    const frag = { access_token: accessToken, login: provider };
    const echoedState = tokenText(sget(body, 'state'), 8192);
    if (mobileRedirect && echoedState) frag.state = echoedState;
    if (refreshToken) frag.refresh_token = refreshToken;
    target.hash = new URLSearchParams(frag).toString();
  } else {
    const code = tokenText(sget(body, 'code'), 80) ??
      tokenText(sget(sget(body, 'session'), 'code'), 80) ??
      'social_login_failed';
    target.searchParams.set('error', code);
    target.searchParams.set('login', provider);
    const errState = tokenText(sget(body, 'state'), 8192);
    if (mobileRedirect && errState) target.searchParams.set('state', errState);
  }
  const headers = new Headers({
    location: target.toString(),
    'cache-control': 'no-store',
    'set-cookie': clearCookie,
  });
  // This response is served from the api.* callback host, the only
  // place a legacy api.* host-only session cookie can be expired.
  // Left alive it duplicates the Domain=.shaary.net cookie planted
  // by the fragment exchange, cookieValue() rejects the pair, and
  // direct api.* auth (chat WS) dies while www.* still works.
  if (res.status === 200 && accessToken && !mobileRedirect) {
    for (const cookie of legacyHostOnlyClearCookies(
      parts.url.toString(), null)) {
      headers.append('set-cookie', cookie);
    }
  }
  return new Response(null, { status: 302, headers });
}
