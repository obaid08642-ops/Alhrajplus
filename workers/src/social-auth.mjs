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
//   It is NOT single-use (no server store in this slice): replay inside
//   the TTL still needs a fresh provider code, which providers make
//   single-use; document-and-accept, revisit if a KV/D1 nonce store lands.
//
// Account resolution (resolveAccountPlan, pure):
//   1. Existing (provider, subject) identity -> that user, always. The
//      identity is global; the user's home country is fixed at creation
//      and never moved by a later login from another country.
//   2. Else a VERIFIED provider email matching an existing user -> link
//      the identity to that user (home country = that user's).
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

export const SOCIAL_PROVIDERS = ['google', 'apple', 'snapchat', 'x'];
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
    scope:
      'https://auth.snapchat.com/oauth2/api/user.display_name ' +
      'https://auth.snapchat.com/oauth2/api/user.bitmoji.avatar',
    pkce: true,
    nonce: false,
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

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function present(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

export function isSocialProvider(raw) {
  return typeof raw === 'string' && SOCIAL_PROVIDERS.includes(raw.toLowerCase())
    ? raw.toLowerCase()
    : null;
}

// Config view for one provider. `missing` lists env var NAMES only (never
// values) so a 503 can say exactly what the owner still has to set.
// The returned object contains secrets: internal use only, never serialize.
export function providerConfig(env = {}, provider) {
  const p = isSocialProvider(provider);
  if (!p) return { provider: null, configured: false, missing: [], unknown: true };
  const meta = PROVIDER_META[p];
  const missing = meta.envVars.filter((name) => !present(env[name]));
  const prefix = p.toUpperCase();
  return {
    provider: p,
    configured: missing.length === 0,
    missing,
    clientId: present(env[prefix + '_CLIENT_ID']) ? env[prefix + '_CLIENT_ID'].trim() : null,
    clientSecret: present(env[prefix + '_CLIENT_SECRET'])
      ? env[prefix + '_CLIENT_SECRET'].trim()
      : null,
    redirectUri: present(env[prefix + '_REDIRECT_URI'])
      ? env[prefix + '_REDIRECT_URI'].trim()
      : null,
    teamId: p === 'apple' && present(env.APPLE_TEAM_ID) ? env.APPLE_TEAM_ID.trim() : null,
    keyId: p === 'apple' && present(env.APPLE_KEY_ID) ? env.APPLE_KEY_ID.trim() : null,
    privateKey:
      p === 'apple' && present(env.APPLE_PRIVATE_KEY) ? env.APPLE_PRIVATE_KEY : null,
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
  if (/[\u0000-\u0020\u007f]/.test(s)) return null;
  return s;
}

// ---------------------------------------------------------------------------
// PKCE (RFC 7636, S256 only -- plain is refused).
// ---------------------------------------------------------------------------

export function generateCodeVerifier() {
  return randomB64Url(32); // 43 chars, within the 43..128 RFC range
}

export async function computeCodeChallenge(codeVerifier) {
  return bytesToB64Url(await sha256(encoder.encode(String(codeVerifier))));
}

// ---------------------------------------------------------------------------
// Signed + encrypted state token (see header for the design).
// ---------------------------------------------------------------------------

async function deriveKeys(signingKey) {
  const macRaw = await sha256(encoder.encode('alhrajplus:social-state-mac:v1:' + signingKey));
  const encRaw = await sha256(encoder.encode('alhrajplus:social-state-enc:v1:' + signingKey));
  const macKey = await crypto.subtle.importKey(
    'raw', macRaw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'],
  );
  const encKey = await crypto.subtle.importKey(
    'raw', encRaw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'],
  );
  return { macKey, encKey };
}

export async function createStateToken({
  provider,
  nonce,
  codeVerifier = null,
  country = null,
  returnTo = null,
  signingKey,
  nowMs,
  ttlMs = STATE_TTL_MS,
}) {
  if (!present(signingKey)) return { ok: false, code: 'state_signing_not_configured' };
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
    country: country ?? null,
    returnTo: sanitizeReturnTo(returnTo),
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

export async function verifyStateToken(state, { signingKey, nowMs, expectedProvider = null }) {
  const fail = (reason) => ({ ok: false, reason, payload: null });
  if (!present(signingKey)) return fail('state_signing_not_configured');
  if (typeof state !== 'string') return fail('malformed');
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
  if (payload?.v !== 1 || payload?.purpose !== 'social_oauth') return fail('bad_purpose');
  if (!isSocialProvider(payload.provider)) return fail('bad_provider');
  if (expectedProvider && payload.provider !== expectedProvider) return fail('provider_mismatch');
  if (typeof payload.exp !== 'number' || nowMs >= payload.exp) return fail('expired');
  if (typeof payload.iat !== 'number' || payload.iat > nowMs + CLOCK_SKEW_SECONDS * 1000) {
    return fail('not_yet_valid');
  }
  let codeVerifier = null;
  if (payload.cv != null) {
    const joined = b64UrlToBytes(payload.cv);
    if (!joined || joined.length <= 12) return fail('malformed');
    try {
      const pt = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: joined.slice(0, 12) }, encKey, joined.slice(12),
      );
      codeVerifier = decoder.decode(pt);
    } catch {
      return fail('verifier_decrypt_failed');
    }
  }
  return {
    ok: true,
    reason: 'ok',
    payload: {
      provider: payload.provider,
      nonce: typeof payload.nonce === 'string' ? payload.nonce : null,
      country: payload.country ?? null,
      returnTo: sanitizeReturnTo(payload.returnTo),
      codeVerifier,
      iat: payload.iat,
      exp: payload.exp,
    },
  };
}

// ---------------------------------------------------------------------------
// Authorization URL.
// ---------------------------------------------------------------------------

export async function buildAuthorizationUrl({
  env = {},
  provider,
  country = null,
  returnTo = null,
  nowMs,
  // Injectable for tests only; production leaves these undefined.
  nonce = null,
  codeVerifier = null,
}) {
  const p = isSocialProvider(provider);
  if (!p) return { ok: false, status: 404, code: 'unknown_provider', provider: null };
  const cfg = providerConfig(env, p);
  if (!cfg.configured) {
    return { ok: false, status: 503, code: 'provider_not_configured', provider: p, missing: cfg.missing };
  }
  if (!present(env.SESSION_SIGNING_KEY)) {
    return { ok: false, status: 503, code: 'state_signing_not_configured', provider: p };
  }
  let parsedCountry = null;
  if (country != null && String(country).trim() !== '') {
    parsedCountry = parseSupportedCountry(String(country));
    if (!parsedCountry) {
      return { ok: false, status: 400, code: 'unsupported_country', provider: p };
    }
  }
  const meta = cfg.meta;
  const useNonce = nonce ?? randomB64Url(16);
  const verifier = meta.pkce ? (codeVerifier ?? generateCodeVerifier()) : null;
  const stateResult = await createStateToken({
    provider: p,
    nonce: useNonce,
    codeVerifier: verifier,
    country: parsedCountry,
    returnTo,
    signingKey: env.SESSION_SIGNING_KEY,
    nowMs,
  });
  if (!stateResult.ok) return { ok: false, status: 503, code: stateResult.code, provider: p };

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
  const body = String(pem)
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  const bin = atob(body); // throws on garbage; caller converts to error
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function createAppleClientSecret(env = {}, { nowMs, ttlSeconds = 3600 } = {}) {
  const cfg = providerConfig(env, 'apple');
  if (!cfg.configured) return { ok: false, status: 503, code: 'provider_not_configured', missing: cfg.missing };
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
    exp: iat + Math.min(ttlSeconds, 15777000), // Apple cap: 6 months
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
  const raw = body?.error;
  const code = typeof raw === 'string' ? raw : typeof raw?.code === 'string' ? raw.code : null;
  return code && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? code : null;
}

export async function exchangeCode({
  env = {},
  provider,
  code,
  codeVerifier = null,
  nowMs,
  fetchImpl = fetch,
}) {
  const p = isSocialProvider(provider);
  if (!p) return { ok: false, status: 404, code: 'unknown_provider' };
  const cfg = providerConfig(env, p);
  if (!cfg.configured) {
    return { ok: false, status: 503, code: 'provider_not_configured', provider: p, missing: cfg.missing };
  }
  if (!present(code)) return { ok: false, status: 400, code: 'missing_code', provider: p };
  if (cfg.meta.pkce && !present(codeVerifier)) {
    return { ok: false, status: 400, code: 'missing_code_verifier', provider: p };
  }
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: String(code),
    redirect_uri: cfg.redirectUri,
    client_id: cfg.clientId,
  });
  if (cfg.meta.pkce) form.set('code_verifier', codeVerifier);
  const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
  if (p === 'x') {
    // X confidential clients authenticate with HTTP Basic.
    headers.authorization =
      'Basic ' + btoa(cfg.clientId + ':' + cfg.clientSecret);
  } else if (p === 'apple') {
    const secret = await createAppleClientSecret(env, { nowMs });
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
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok || !body || !present(body.access_token)) {
    return {
      ok: false,
      status: 502,
      code: 'token_exchange_failed',
      provider: p,
      providerStatus: res.status,
      providerError: sanitizedProviderError(body),
    };
  }
  return {
    ok: true,
    provider: p,
    tokens: {
      accessToken: body.access_token,
      idToken: present(body.id_token) ? body.id_token : null,
      refreshToken: present(body.refresh_token) ? body.refresh_token : null,
      expiresIn: typeof body.expires_in === 'number' ? body.expires_in : null,
      scope: typeof body.scope === 'string' ? body.scope : null,
    },
  };
}

// ---------------------------------------------------------------------------
// JWKS fetching with cache + one forced refresh on unknown kid (key
// rotation). Injectable fetch; a fresh cache per test, one module-level
// cache for the Worker (module state survives across requests in an
// isolate; TTL bounds staleness).
// ---------------------------------------------------------------------------

export function createJwksCache({ fetchImpl = fetch, ttlMs = JWKS_CACHE_TTL_MS } = {}) {
  const entries = new Map(); // uri -> { keys: Map(kid->jwk), fetchedAtMs }
  async function load(uri, nowMs) {
    const res = await fetchImpl(uri, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error('jwks_fetch_failed:' + res.status);
    const body = await res.json();
    const keys = new Map();
    for (const jwk of Array.isArray(body?.keys) ? body.keys : []) {
      if (jwk && typeof jwk.kid === 'string') keys.set(jwk.kid, jwk);
    }
    entries.set(uri, { keys, fetchedAtMs: nowMs });
    return keys;
  }
  return {
    async getKey(uri, kid, nowMs) {
      let entry = entries.get(uri);
      if (!entry || nowMs - entry.fetchedAtMs >= ttlMs) {
        entry = { keys: await load(uri, nowMs), fetchedAtMs: nowMs };
      }
      if (!entry.keys.has(kid)) {
        // Unknown kid: providers rotate keys; refresh once, then
        // negative-cache the miss for 60s so forged kids cannot force
        // a JWKS fetch per request (amplification).
        if (entry.missAtMs && nowMs - entry.missAtMs < 60000) return null;
        const keys = await load(uri, nowMs);
        if (!keys.has(kid)) {
          const e = entries.get(uri);
          if (e) e.missAtMs = nowMs;
          return null;
        }
        return keys.get(kid);
      }
      return entry.keys.get(kid);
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

export async function verifyIdToken({
  provider,
  idToken,
  clientId,
  nonce = null,
  nowMs,
  fetchImpl = fetch,
  jwksCache = null,
  jwksUri = null, // test override; production uses PROVIDER_META
}) {
  const fail = (reason) => ({ ok: false, reason, claims: null });
  const p = isSocialProvider(provider);
  if (!p || !PROVIDER_META[p].jwksUri) return fail('provider_has_no_id_token');
  if (!present(idToken) || String(idToken).length > 16384) return fail('missing_id_token');
  const parts = String(idToken).split('.');
  if (parts.length !== 3) return fail('malformed');
  let header;
  let claims;
  try {
    header = JSON.parse(decoder.decode(b64UrlToBytes(parts[0]) ?? new Uint8Array(0)));
    claims = JSON.parse(decoder.decode(b64UrlToBytes(parts[1]) ?? new Uint8Array(0)));
  } catch {
    return fail('malformed');
  }
  if (header?.alg !== 'RS256') return fail('bad_alg');
  if (!present(header?.kid)) return fail('missing_kid');
  const signature = b64UrlToBytes(parts[2]);
  if (!signature) return fail('malformed');

  const cache = jwksCache ?? (fetchImpl === fetch ? defaultJwksCache : createJwksCache({ fetchImpl }));
  let jwk;
  try {
    jwk = await cache.getKey(jwksUri ?? PROVIDER_META[p].jwksUri, header.kid, nowMs);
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
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5', key, signature, encoder.encode(parts[0] + '.' + parts[1]),
  );
  if (!valid) return fail('bad_signature');

  if (!PROVIDER_META[p].issuers.includes(claims?.iss)) return fail('bad_iss');
  const auds = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud];
  if (!auds.includes(clientId)) return fail('bad_aud');
  if (auds.length > 1 && claims?.azp !== clientId) return fail('bad_azp');
  const nowSec = Math.floor(nowMs / 1000);
  if (typeof claims?.exp !== 'number' || nowSec >= claims.exp + CLOCK_SKEW_SECONDS) {
    return fail('expired');
  }
  if (typeof claims?.iat === 'number' && claims.iat > nowSec + CLOCK_SKEW_SECONDS) {
    return fail('not_yet_valid');
  }
  if (nonce != null && claims?.nonce !== nonce) return fail('bad_nonce');
  if (!present(claims?.sub)) return fail('missing_sub');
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
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s.length > 0 && s.length <= max ? s : null;
}

function cleanAvatar(v) {
  const s = cleanString(v, 1024);
  return s && /^https:\/\//.test(s) ? s : null;
}

function truthyClaim(v) {
  return v === true || v === 'true';
}

export function normalizeProfile(provider, source = {}, extra = {}) {
  const p = isSocialProvider(provider);
  if (!p || !source || typeof source !== 'object') return null;
  let subject = null;
  let email = null;
  let emailVerified = false;
  let name = null;
  let avatar = null;
  if (p === 'google' || p === 'apple') {
    subject = cleanString(source.sub, 255);
    email = normalizeEmail(source.email ?? null);
    emailVerified = email !== null && truthyClaim(source.email_verified);
    name = cleanString(source.name);
    avatar = cleanAvatar(source.picture);
    if (p === 'apple' && !name && extra.appleUser?.name) {
      const first = cleanString(extra.appleUser.name.firstName, 128);
      const last = cleanString(extra.appleUser.name.lastName, 128);
      name = [first, last].filter(Boolean).join(' ') || null;
    }
  } else if (p === 'x') {
    const data = source.data ?? source;
    subject = cleanString(data.id, 255);
    name = cleanString(data.name) ?? cleanString(data.username);
    avatar = cleanAvatar(data.profile_image_url);
    // X returns no email to ordinary apps: email stays null, unverified.
  } else if (p === 'snapchat') {
    const me = source.data?.me ?? source.me ?? source;
    subject = cleanString(me.externalId, 255);
    name = cleanString(me.displayName);
    avatar = cleanAvatar(me.bitmoji?.avatar);
    // Snapchat Login Kit returns no email in these scopes: stays null.
  }
  if (!subject) return null;
  return { provider: p, subject, email, emailVerified, name, avatar };
}

export async function fetchUserProfile({
  env = {},
  provider,
  accessToken,
  fetchImpl = fetch,
}) {
  const p = isSocialProvider(provider);
  if (!p || !PROVIDER_META[p].userinfoEndpoint) {
    return { ok: false, status: 400, code: 'provider_has_no_userinfo', provider: p };
  }
  if (!present(accessToken)) return { ok: false, status: 400, code: 'missing_access_token', provider: p };
  let res;
  try {
    res = await fetchImpl(PROVIDER_META[p].userinfoEndpoint, {
      headers: { authorization: 'Bearer ' + accessToken, accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    return { ok: false, status: 502, code: 'provider_unreachable', provider: p };
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok || !body) {
    return {
      ok: false, status: 502, code: 'userinfo_failed', provider: p,
      providerStatus: res.status, providerError: sanitizedProviderError(body),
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
  return parseSupportedCountry(user?.countryCode ?? user?.country_code ?? '');
}

function userActive(user) {
  const status = user?.status ?? 'active';
  return status === 'active';
}

export function resolveAccountPlan({ profile, identityUser = null, emailUser = null, requestedCountry = null }) {
  if (!profile?.provider || !profile?.subject) {
    return { action: 'reject', code: 'invalid_profile' };
  }
  if (identityUser) {
    if (!userActive(identityUser)) return { action: 'reject', code: 'account_not_active' };
    const homeCountry = userCountry(identityUser);
    const requested = requestedCountry ? parseSupportedCountry(requestedCountry) : null;
    return {
      action: 'login',
      userId: identityUser.id,
      homeCountry,
      // Identity is global, home country fixed: a login "from" another
      // supported country is noted, never applied as a move.
      countryMismatch: Boolean(requested && homeCountry && requested !== homeCountry),
      profile,
    };
  }
  if (profile.email && emailUser) {
    if (!profile.emailVerified) {
      // Unverified provider email must never take over / link an account.
      return { action: 'conflict', code: 'email_conflict_unverified', profile };
    }
    if (!userActive(emailUser)) return { action: 'reject', code: 'account_not_active' };
    return {
      action: 'link_and_login',
      userId: emailUser.id,
      homeCountry: userCountry(emailUser),
      profile,
    };
  }
  if (requestedCountry == null || String(requestedCountry).trim() === '') {
    return { action: 'needs_country', code: 'country_required', supportedCountries: [...SUPPORTED_COUNTRIES], profile };
  }
  const country = parseSupportedCountry(String(requestedCountry));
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
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

function errorResponse(status, code, extra = {}) {
  return jsonResponse({ detail: code, code, ...extra }, status);
}

function resolveNowMs(deps) {
  if (typeof deps.nowMs === 'function') return deps.nowMs();
  if (typeof deps.nowMs === 'number') return deps.nowMs;
  return Date.now();
}

export async function handleSocialAuthStart(request, env = {}, provider, deps = {}) {
  const url = new URL(request.url);
  const result = await buildAuthorizationUrl({
    env,
    provider,
    country: url.searchParams.get('country'),
    returnTo: url.searchParams.get('return_to'),
    nowMs: resolveNowMs(deps),
  });
  if (!result.ok) {
    return errorResponse(result.status, result.code, {
      provider: result.provider,
      ...(result.missing ? { missing: result.missing } : {}),
      ...(result.code === 'unsupported_country' ? { supported_countries: [...SUPPORTED_COUNTRIES] } : {}),
    });
  }
  // Bind the state to THIS browser (login-CSRF guard): the callback
  // must present the same state in an HttpOnly cookie set here. An
  // attacker who initiates a flow cannot plant this cookie in a
  // victim's browser, so their code+state cannot log the victim in.
  const stateCookie =
    'oauth_state=' + result.state +
    '; HttpOnly; Secure; SameSite=Lax; Path=/api/auth; Max-Age=600';
  if (url.searchParams.get('format') === 'json') {
    return jsonResponse({
      provider: result.provider,
      authorization_url: result.url,
      expires_at: result.expiresAtMs,
    }, 200, { 'set-cookie': stateCookie });
  }
  return new Response(null, {
    status: 302,
    headers: { location: result.url, 'cache-control': 'no-store', 'set-cookie': stateCookie },
  });
}

async function readCallbackParams(request) {
  const url = new URL(request.url);
  const params = new Map(url.searchParams);
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(declared) && declared > 65536) return null;
  if (request.method === 'POST') {
    const contentType = request.headers.get('content-type') ?? '';
    try {
      if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
        const form = await request.formData();
        for (const [k, v] of form.entries()) if (typeof v === 'string') params.set(k, v);
      } else if (contentType.includes('application/json')) {
        const body = await request.json();
        for (const [k, v] of Object.entries(body ?? {})) {
          if (typeof v === 'string') params.set(k, v);
        }
      }
    } catch {
      return null; // malformed body: caller answers invalid_callback
    }
  }
  return params;
}

export async function handleSocialAuthCallback(request, env = {}, provider, deps = {}) {
  const p = isSocialProvider(provider);
  if (!p) return errorResponse(404, 'unknown_provider');
  const cfg = providerConfig(env, p);
  if (!cfg.configured) {
    return errorResponse(503, 'provider_not_configured', { provider: p, missing: cfg.missing });
  }
  if (!present(env.SESSION_SIGNING_KEY)) {
    return errorResponse(503, 'state_signing_not_configured', { provider: p });
  }
  const params = await readCallbackParams(request);
  if (!params) return errorResponse(400, 'invalid_callback', { provider: p });
  const cookieState = /(?:^|;\s*)oauth_state=([^;]+)/.exec(
    request.headers.get('cookie') ?? '',
  )?.[1];
  if (!cookieState || !params.get('state') ||
      !timingSafeEqualBytes(encoder.encode(cookieState), encoder.encode(params.get('state')))) {
    return errorResponse(400, 'invalid_state', { provider: p, reason: 'state_cookie_mismatch' });
  }
  if (params.has('error')) {
    const providerError = sanitizedProviderError({ error: params.get('error') });
    return errorResponse(400, 'provider_error', { provider: p, provider_error: providerError });
  }
  const nowMs = resolveNowMs(deps);
  const stateResult = await verifyStateToken(params.get('state'), {
    signingKey: env.SESSION_SIGNING_KEY,
    nowMs,
    expectedProvider: p,
  });
  if (!stateResult.ok) {
    return errorResponse(400, 'invalid_state', { provider: p, reason: stateResult.reason });
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  const exchanged = await exchangeCode({
    env,
    provider: p,
    code: params.get('code'),
    codeVerifier: stateResult.payload.codeVerifier,
    nowMs,
    fetchImpl,
  });
  if (!exchanged.ok) {
    return errorResponse(exchanged.status, exchanged.code, {
      provider: p,
      ...(exchanged.providerError ? { provider_error: exchanged.providerError } : {}),
      ...(exchanged.missing ? { missing: exchanged.missing } : {}),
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
      jwksCache: deps.jwksCache ?? null,
    });
    if (!verified.ok) {
      return errorResponse(401, 'invalid_id_token', { provider: p, reason: verified.reason });
    }
    let appleUser = null;
    if (p === 'apple' && params.has('user')) {
      try {
        appleUser = JSON.parse(params.get('user'));
      } catch {
        appleUser = null; // name is best-effort; identity comes from id_token
      }
    }
    profile = normalizeProfile(p, verified.claims, { appleUser });
  } else {
    const userinfo = await fetchUserProfile({
      env, provider: p, accessToken: exchanged.tokens.accessToken, fetchImpl,
    });
    if (!userinfo.ok) {
      return errorResponse(userinfo.status, userinfo.code, { provider: p });
    }
    profile = userinfo.profile;
  }
  if (!profile) return errorResponse(502, 'profile_unavailable', { provider: p });

  const identityUser = deps.findIdentityUser
    ? await deps.findIdentityUser(p, profile.subject)
    : null;
  const emailUser =
    !identityUser && profile.email && deps.findUserByEmail
      ? await deps.findUserByEmail(profile.email)
      : null;
  // Without lookup callbacks we cannot honestly claim login/link/create:
  // resolution would be guessing against an empty database.
  if (!deps.findIdentityUser || (profile.email && !identityUser && !deps.findUserByEmail)) {
    return errorResponse(501, 'persistence_not_wired', { provider: p });
  }
  const plan = resolveAccountPlan({
    profile,
    identityUser,
    emailUser,
    requestedCountry: stateResult.payload.country,
  });

  if (plan.action === 'conflict') {
    return errorResponse(409, plan.code, { provider: p });
  }
  if (plan.action === 'needs_country') {
    return errorResponse(400, plan.code, {
      provider: p, supported_countries: plan.supportedCountries,
    });
  }
  if (plan.action === 'reject') {
    return errorResponse(plan.code === 'account_not_active' ? 403 : 400, plan.code, { provider: p });
  }

  let user = null;
  try {
    if (plan.action === 'login') {
      user = identityUser;
    } else if (plan.action === 'link_and_login') {
      if (!deps.linkIdentity) return errorResponse(501, 'persistence_not_wired', { provider: p });
      await deps.linkIdentity(plan.userId, profile);
      user = emailUser;
    } else if (plan.action === 'create_user') {
      if (!deps.createUser) return errorResponse(501, 'persistence_not_wired', { provider: p });
      user = await deps.createUser(plan);
    }
  } catch (err) {
    // Unique-index race (concurrent first login): re-resolve once
    // against the winner instead of 500ing or forking an account.
    if (!/unique|constraint/i.test(String(err?.message ?? err))) throw err;
    const winner = await deps.findIdentityUser(p, profile.subject);
    if (!winner) return errorResponse(409, 'identity_conflict', { provider: p });
    if (!userActive(winner)) return errorResponse(403, 'account_not_active', { provider: p });
    user = winner;
    plan.action = 'login';
    plan.userId = winner.id;
    plan.homeCountry = userCountry(winner);
  }
  const session = deps.issueSession ? await deps.issueSession(user, plan) : null;
  if (deps.issueSession && !session) {
    // Inactive/deleted between resolution and issuance: never 200 ok
    // without a session.
    return errorResponse(403, 'account_not_active', { provider: p });
  }
  return jsonResponse({
    ok: true,
    provider: p,
    action: plan.action,
    user_id: user?.id ?? plan.userId ?? null,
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
    ...(session ? { session } : {}),
  });
}

// Router helper for the contract routes:
//   GET  /api/auth/{google|apple|snapchat|x}/start
//   GET|POST /api/auth/{provider}/callback   (Apple: POST form_post)
// Returns null when the path is not a social-auth route, so index.ts can
// fall through. Native endpoints (/api/auth/apple/native, POST
// /api/auth/google) are a later slice and intentionally not matched.
export async function handleSocialAuthRequest(request, env = {}, deps = {}) {
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/api\/auth\/(google|apple|snapchat|x)\/(start|callback)$/);
  if (!match) return null;
  const [, provider, action] = match;
  if (action === 'start') {
    if (request.method !== 'GET') return errorResponse(405, 'method_not_allowed');
    return handleSocialAuthStart(request, env, provider, deps);
  }
  if (request.method !== 'GET' && request.method !== 'POST') {
    return errorResponse(405, 'method_not_allowed');
  }
  return handleSocialAuthCallback(request, env, provider, deps);
}
