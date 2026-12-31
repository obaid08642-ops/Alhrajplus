// HttpOnly web session cookies (2026-12-24, Nayf complete-everything
// order). Web clients (X-Shaary-Client: web) no longer receive session
// tokens in JSON bodies to park in localStorage (XSS-readable): the
// router moves them into HttpOnly cookies and strips them from the
// body. Mobile/native clients keep the Bearer body contract unchanged.
//
// Cookie scope is least-privilege: the access cookie rides /api (every
// authenticated surface), the 30-day refresh cookie only /api/auth
// (refresh/logout), so a stray /api request never carries the long
// credential. SameSite=Lax when the web origin is same-site with the
// API; SameSite=None; Secure only when the login Origin is cross-site
// (separate API domain), otherwise the browser would withhold it.
//
// CSRF: cookie authentication is ambient, so mutations authenticated
// by cookie (no Authorization header) additionally require either the
// custom X-Shaary-Client header (a cross-site simple request cannot
// set it; setting it forces a CORS preflight) or an Origin that is
// same-host / explicitly CORS-allowed. WebSocket upgrades (GET, no
// CORS) require same-host or CORS-allowed Origin for cookie auth.
export const ACCESS_COOKIE = 'hp_access';
export const REFRESH_COOKIE = 'hp_refresh';
export const ACCESS_COOKIE_MAX_AGE = 60 * 60; // = SESSION_ACCESS_TTL_SECONDS
export const REFRESH_COOKIE_MAX_AGE = 30 * 24 * 60 * 60; // = SESSION_REFRESH_TTL_SECONDS

const TOKEN_RE = /^[A-Za-z0-9._~+/=-]{1,8192}$/;

export function isWebClient(headers) {
  try {
    const v = headers?.get?.('x-shaary-client');
    return typeof v === 'string' && v.trim().toLowerCase() === 'web';
  } catch { return false; }
}

/** Exactly one well-formed cookie value, else null (duplicates are a
 *  planting/smuggling signal, never first-wins). */
export function cookieValue(cookieHeader, name) {
  if (typeof cookieHeader !== 'string' || cookieHeader.length > 16384
      || typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
    return null;
  }
  const found = [];
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) found.push(part.slice(eq + 1).trim());
  }
  if (found.length !== 1) return null;
  return TOKEN_RE.test(found[0]) ? found[0] : null;
}

/** True when the jar carries the same cookie name more than once.
 *  Legitimate cause: a legacy host-only cookie (planted before the
 *  Domain=.shaary.net widening) sitting next to the shared-domain
 *  one. cookieValue() rightly refuses to guess which is live, so
 *  the router heals the jar instead (host-only clears, below). */
export function cookieDuplicated(cookieHeader, name) {
  if (typeof cookieHeader !== 'string' || cookieHeader.length > 16384
      || typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
    return false;
  }
  let count = 0;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) count += 1;
    if (count > 1) return true;
  }
  return false;
}

function hostOf(urlText) {
  try { return new URL(urlText).hostname.toLowerCase(); } catch { return null; }
}

/** Same-site approximation without a public-suffix list: equal host,
 *  one host a subdomain of the other, or sibling subdomains sharing a
 *  registrable domain (app.example.com vs api.example.com). Common
 *  two-level public suffixes (example.co.uk) take three labels. A
 *  false negative only costs SameSite=None; unrelated hosts are
 *  cross-site. */
export function sameSiteHosts(a, b) {
  if (!a || !b) return false;
  if (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`)) return true;
  const registrable = (host) => {
    const labels = host.split('.').filter(Boolean);
    if (labels.length < 2) return host;
    const twoLevel = labels.length >= 3
      && /^[a-z]{2}$/.test(labels[labels.length - 1])
      && ['co', 'com', 'org', 'net', 'ac', 'gov', 'edu']
        .includes(labels[labels.length - 2]);
    return labels.slice(twoLevel ? -3 : -2).join('.');
  };
  return registrable(a) === registrable(b);
}

function cookieAttrs({ secure, sameSite, path, maxAge, domain }) {
  const parts = [`Path=${path}`, `Max-Age=${maxAge}`, 'HttpOnly',
    `SameSite=${sameSite}`];
  if (domain) parts.push(`Domain=${domain}`);
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/** Session cookies must ride BOTH www.shaary.net (Pages proxy) and
 *  api.shaary.net (OAuth callback host): host-only cookies planted by
 *  the social callback never reached the site, so the session died
 *  on reload and Messages errored/reconnected forever (owner report
 *  2026-12-31). Scope to the registrable Shaary domain only — never
 *  widen for any other host. */
function sessionCookieDomain(requestUrl) {
  const host = hostOf(requestUrl);
  return host && (host === 'shaary.net' || host.endsWith('.shaary.net'))
    ? '.shaary.net' : null;
}

function cookieSecurity(requestUrl, origin) {
  let secure = false;
  try { secure = new URL(requestUrl).protocol === 'https:'; } catch { /* keep false */ }
  const crossSite = !!origin && !sameSiteHosts(hostOf(origin), hostOf(requestUrl));
  // SameSite=None is only honoured with Secure; on plain-http dev the
  // cross-site case cannot work anyway, so stay Lax there.
  return { secure, sameSite: crossSite && secure ? 'None' : 'Lax' };
}

/** Max-Age=0 clears for the legacy HOST-ONLY variants (no Domain
 *  attribute, so the browser applies them to the host it actually
 *  talked to -- www through the Pages proxy, api direct). Only
 *  meaningful on Shaary hosts, where the live cookies are
 *  Domain-scoped; empty elsewhere. Without these, a pre-widening
 *  host-only cookie (refresh lives 30 days) rides next to the
 *  shared one, cookieValue() rejects the duplicate pair, and the
 *  session reads as logged-out right after a successful login and
 *  dies at the 1h access expiry (owner report 2026-12-31). The same
 *  clears, emitted by a response served from the cookie's own host
 *  (the api.* OAuth callback), are also the only way to expire an
 *  api.* host-only cookie a www.* response cannot reach -- one
 *  mechanism for both call sites. */
export function legacyHostOnlyClearCookies(requestUrl, origin) {
  if (!sessionCookieDomain(requestUrl)) return [];
  const { secure, sameSite } = cookieSecurity(requestUrl, origin);
  return [
    `${ACCESS_COOKIE}=; ` + cookieAttrs({ secure, sameSite, path: '/api', maxAge: 0 }),
    `${REFRESH_COOKIE}=; ` + cookieAttrs({ secure, sameSite, path: '/api/auth', maxAge: 0 }),
  ];
}

/** Set-Cookie values for a fresh web session. `origin` is the login
 *  request Origin (may be null for same-origin non-CORS posts). */
export function sessionCookies(accessToken, refreshToken, requestUrl, origin) {
  const out = [];
  const { secure, sameSite } = cookieSecurity(requestUrl, origin);
  const domain = sessionCookieDomain(requestUrl);
  let planted = false;
  if (typeof accessToken === 'string' && TOKEN_RE.test(accessToken)) {
    planted = true;
    out.push(`${ACCESS_COOKIE}=${accessToken}; ` + cookieAttrs({
      secure, sameSite, path: '/api', maxAge: ACCESS_COOKIE_MAX_AGE,
      domain,
    }));
  }
  if (typeof refreshToken === 'string' && TOKEN_RE.test(refreshToken)) {
    planted = true;
    out.push(`${REFRESH_COOKIE}=${refreshToken}; ` + cookieAttrs({
      secure, sameSite, path: '/api/auth', maxAge: REFRESH_COOKIE_MAX_AGE,
      domain,
    }));
  }
  // Planting the shared-domain cookie must retire any legacy
  // host-only twin in the same response, or the pair duplicates
  // and every later cookie read is refused (see above).
  if (planted && domain) {
    out.push(...legacyHostOnlyClearCookies(requestUrl, origin));
  }
  return out;
}

/** True only when `token` is a JWT whose exp claim is already past.
 *  Unverified by design: callers use it solely to CHOOSE which
 *  credential to present for full verification downstream (an expired
 *  in-memory Bearer from the social fragment must not shadow the
 *  fresh HttpOnly access cookie after rotation). */
export function jwtExpired(token, nowMs = Date.now()) {
  if (typeof token !== 'string' || token.length > 8192) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded));
    return typeof payload?.exp === 'number' && Number.isFinite(payload.exp)
      && payload.exp * 1000 <= nowMs;
  } catch { return false; }
}

export function clearSessionCookies(requestUrl, origin) {
  const { secure, sameSite } = cookieSecurity(requestUrl, origin);
  const domain = sessionCookieDomain(requestUrl);
  return [
    `${ACCESS_COOKIE}=; ` + cookieAttrs({ secure, sameSite, path: '/api', maxAge: 0, domain }),
    `${REFRESH_COOKIE}=; ` + cookieAttrs({ secure, sameSite, path: '/api/auth', maxAge: 0, domain }),
    // Also clear legacy host-only cookies planted before the domain
    // widening, or a stale one shadows the shared cookie.
    ...legacyHostOnlyClearCookies(requestUrl, origin),
  ];
}

/** May this request authenticate from the access cookie? `originAllowed`
 *  is the router's CORS-allowlist verdict for the Origin header. */
export function cookieAuthAllowed({ method, headers, requestUrl, originAllowed }) {
  const m = typeof method === 'string' ? method.toUpperCase() : 'GET';
  let origin = null;
  let upgrade = null;
  try {
    origin = headers?.get?.('origin') ?? null;
    upgrade = headers?.get?.('upgrade') ?? null;
  } catch { return false; }
  const originOk = originAllowed === true
    || (!!origin && hostOf(origin) !== null
      && hostOf(origin) === hostOf(requestUrl));
  if (typeof upgrade === 'string' && upgrade.toLowerCase() === 'websocket') {
    // Browsers always send Origin on WS; cookie auth without a
    // same-host/allowed Origin is cross-site WS hijacking.
    return originOk;
  }
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return true;
  if (isWebClient(headers)) return true;
  // No custom header: only a same-host or CORS-allowed Origin proves
  // this mutation was not a cross-site simple request. No Origin at
  // all (non-browser) never earns ambient cookie auth on mutations.
  return originOk;
}
