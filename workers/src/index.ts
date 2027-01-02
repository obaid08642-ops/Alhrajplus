// Shaary Workers entry point — production backend (all phases wired).
//
// Malformed-input hardening (2026-12-22): the router is the containment
// boundary for every route group, so garbage env/request/handler/auth/
// cache/cron shapes must never throw past it, never reflect an
// unvalidated Origin/claims/path, and never let a cached or coalesced
// response carry another origin's CORS headers or another country's
// variant. Valid inputs keep their existing behavior.
//
// Live now: health, auth provider flags (all false until the owner wires
// credentials), OTP request/verify, and the Phase 2 route groups wired
// below in order: listings (CRUD, Arabic FTS5 search with per-country
// synonym/stem expansion, country-isolated browse/detail, sort +
// cursor/offset paging, reveal-number, moderation), social (seller/
// category follows, following, recommended/stories, comment edit —
// registered BEFORE engagement, which 405s comment PUT/PATCH),
// engagement (favorites/hidden, comments/questions, ratings, saved
// searches), discovery (map/nearby, seller profile, collections,
// share-pack, geo, honest AI helpers) and jobs (employer/entities,
// applications, screening, resume, no-fee check), then the Phase 2
// remainder groups A (users/me cars/drafts/vacation/storefront),
// B (listing adjuncts: trending/quality/price-drop/
// reserve/trade-in/translate) and C (seller/AI/meta/locations/search/
// car report/short videos). A missing DB binding answers
// 503 db_not_configured on every route group, browse included.
// Phase 1 auth routes
// (social/native/sessions/me/MFA, phase1-routes.ts) run before Phase 2.
// Everything else answers an honest 404 not_found (unbuilt /api/* routes
// included); the only 501 is session_verification for gated routes carrying
// an Authorization header, until Phase 1 verifies sessions for real — no
// fake data, no placeholder success. Honest boundaries remain inside
// some routes (AI/translate/OCR providers answer 501 until the owner
// configures them). No payments/wallet ever: removed economy surfaces
// answer an explicit 410 gate; the only coins are earned by referral
// and spent on the earner's own listing upgrades; everything else
// is free.
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, notFound, methodNotAllowed, notImplemented, d1LimitOrInternal } from './http.ts';
import { classifyGuestGate } from './auth.mjs';
import { handleOtpRequest, handleOtpVerify, handleTelegramWebhook, handleTelegramLoginStart, handleTelegramLoginStatus, handleStagingTestLogin, stagingTestLoginEnabled, authenticateRequest } from './auth-routes.ts';
import {
  providerFlags, telegramOtpReady, normalizeTelegramBotUsername,
  authRequiredBody, healthBody,
} from './logic.mjs';
import {
  resolveTelegramBotIdentity, ensureTelegramWebhook,
} from './telegram-username.mjs';
import { handlePhase1Request } from './phase1-routes.ts';
import {
  handleListingsRoute, sweepListingRetention, sweepSavedSearchAlerts,
} from './listings-routes.ts';
import { handleEngagementRoute } from './engagement-routes.ts';
import { handleS15Route, sweepS15AlertQueue } from './s15-engagement.ts';
import { handleS20Route } from './s20-seller-routes.ts';
import { handleS32bRoute } from './s32b-free-routes.ts';
import { handleBuyingAgentRoute } from './buying-agent-routes.ts';
import { handleDiscoveryRoute } from './discovery-routes.ts';
import { handleSocialRoute } from './social-routes.ts';
import { handleJobsRoute } from './jobs-routes.ts';
import {
  handleGroupARoute, sweepCarDocumentReminders, sweepVacationAutoResume,
} from './groupa-routes.ts';
import { handleGroupBRoute } from './groupb-routes.ts';
import { handleGroupCRoute } from './groupc-routes.ts';
import { handleMediaRoute } from './media-routes.ts';
import { handlePhase4Route } from './chat-routes.ts';
import {
  handlePhase4OffersRoute, sweepOfferExpiry, sweepViewingExpiry,
} from './phase4-offers.ts';
import { handlePhase4TradeRoute } from './phase4-trade.ts';
import { handlePhase4AssistRoute } from './phase4-assist.ts';
import { handlePhase5CoinsRoute } from './phase5-coins.ts';
import { economyGate } from './no-payments.ts';
import { handlePhase5TrustRoute, sweepSupportEscalations } from './phase5-trust.ts';
import { handlePhase5AdminRoute, runPhase5Cron } from './phase5-admin.ts';
import {
  handlePhase6Route, notifyUser, runPhase6Cron,
  sweepListingExpiryNotifications, sweepStaleListingNotifications,
} from './phase6-notifications.ts';
import {
  DEMAND_WINDOW_DAYS, aggregateDemandSignals, sellerDemandDigest,
} from './demand-signal.mjs';
import { runPriceDropDigest } from './price-drop-digest.mjs';
import { runPriceDropSweep } from './price-drop-sweep.mjs';
import { runAccountErasureSweep } from './account-erasure.mjs';
import { handlePhase7Route, runPhase7Cron, submitListingsIndexNowBulk } from './phase7-seo.ts';
import { handleQueueBatch } from './queue-consumer.ts';
import { handleGapRoute } from './gap-routes.ts';
import { sweepScheduledRenews } from './remaining-routes.ts';
import { abuseRateLimitFor, rateLimitResponse } from './rate-limit.ts';
import {
  TokenBucketLimiter, bodyTooLarge, cacheableRequest, cacheableResponse,
  corsAllowHeaders, rateClass, rateLimitFor,
} from './scale-guard.mjs';
import {
  ACCESS_COOKIE, REFRESH_COOKIE, clearSessionCookies, cookieAuthAllowed,
  cookieDuplicated, cookieValue, isWebClient, jwtExpired,
  legacyHostOnlyClearCookies, sessionCookies,
} from './auth-cookies.mjs';
import {
  CACHE_TIERS, cacheTagsFor, etagMatches, isPreciseGeoSearch,
  isPrivateCachePath, localInvalidationKeys, normalizeCacheKey,
  purgeTagsForMutation, semiStaticCacheKey, seoLocalInvalidationKeys,
  seoPathCountry, semiStaticInvalidationPrefixes, semiStaticPolicy,
  type SemiStaticPolicy,
} from './public-cache.mjs';
import { readReplicaEnabled, replicaEnv } from './read-replica.mjs';
import { createD1Meter, wrapD1 } from './d1-meter.mjs';
import { dispatchMonitoringAlert } from './monitoring-alerts.mjs';

// Per-isolate flood guard (scale audit 2026-12-22): blunts one source
// before it burns D1 reads/writes. NOT a global quota -- see
// scale-guard.mjs header. Keyed only on Cloudflare's own
// cf-connecting-ip (client-spoofable headers are never trusted);
// absent header (local tests) = no bucket, per-feature D1 limits and
// the account free-tier caps still apply.
const limiter = new TokenBucketLimiter();
// In-flight coalescing for cacheable anonymous GETs: a cold-cache
// stampede (50 concurrent misses measured in the local load probe)
// collapses to one origin render per isolate; waiters get a clone.
interface SharedResponse {
  status: number; statusText: string; headers: Headers;
  body: ArrayBuffer | null; tooLarge: boolean;
}
const inflightPublic = new Map<string, Promise<SharedResponse>>();
const MAX_INFLIGHT = 1000;
// 5MB: the full categories body is ~4.15MB (SA seed); at the old
// 2MB cap anonymous stampedes on it never coalesced either.
const MAX_SHARED_BYTES = 5 * 1024 * 1024;
const MAX_URL_LENGTH = 8192;
const BAD_TEXT = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const ROLES = new Set(['user', 'moderator', 'admin']);
const AUTH_STATES = new Set(['valid', 'invalid', 'none', 'unverifiable']);
const NULL_BODY_STATUSES = new Set([204, 205, 304]);
// Headers a route response must not smuggle past the router: CORS is
// recomputed here from the validated Origin, framing/hop-by-hop headers
// would desync the re-wrapped body.
const DROP_RESPONSE_HEADERS = new Set([
  'content-length', 'transfer-encoding', 'connection', 'keep-alive',
  'te', 'trailer', 'upgrade', 'host',
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function safeGet(obj: unknown, key: string): unknown {
  try {
    return (typeof obj === 'object' && obj !== null)
      ? (obj as Record<string, unknown>)[key] : undefined;
  } catch { return undefined; }
}
function safeEnv(env: unknown): Env {
  return (typeof env === 'object' && env !== null ? env : {}) as Env;
}
function envString(env: Env, key: string, max: number): string | undefined {
  const v = safeGet(env, key);
  return typeof v === 'string' && v.length <= max ? v : undefined;
}
function headerGet(request: Request, name: string): string | null {
  try {
    const v = request.headers.get(name);
    return typeof v === 'string' ? v : null;
  } catch { return null; }
}
function internalErrorResponse(): Response {
  return errorJson(500, 'internal_error', 'internal_error');
}
/** One route-group call: a throw or a non-Response/non-null return is a
 *  contained generic 500, never a fallthrough to another owner and never
 *  an uncaught throw leaking internals. */
async function dispatch(
  fn: () => Promise<Response | null> | Response | null,
): Promise<Response | null> {
  let res: unknown;
  // D1 daily-limit throws become a clean 503 + Retry-After, never a
  // raw internal_error (login included); other throws stay 500.
  try { res = await fn(); } catch (err) { return d1LimitOrInternal(err); }
  if (res === null) return null;
  return res instanceof Response ? res : internalErrorResponse();
}
async function dispatchRequired(
  fn: () => Promise<Response> | Response,
): Promise<Response> {
  const res = await dispatch(fn);
  return res ?? internalErrorResponse();
}
interface SafeClaims {
  sub: string; country: string; role: string;
  sid: string | null; exp: number | null;
}
function safeClaims(claims: unknown): SafeClaims | null {
  if (!isRecord(claims)) return null;
  const sub = safeGet(claims, 'sub');
  const country = safeGet(claims, 'country');
  const role = safeGet(claims, 'role');
  const sid = safeGet(claims, 'sid');
  const exp = safeGet(claims, 'exp');
  if (typeof sub !== 'string' || !ID_RE.test(sub)) return null;
  if (typeof country !== 'string' || !/^[A-Z]{2}$/.test(country)) return null;
  if (typeof role !== 'string' || !ROLES.has(role)) return null;
  if (sid !== undefined && sid !== null
      && (typeof sid !== 'string' || !ID_RE.test(sid))) return null;
  if (exp !== undefined && exp !== null
      && (typeof exp !== 'number' || !Number.isInteger(exp)
        || exp <= 0 || exp > 4102444800)) return null;
  return {
    sub, country, role,
    sid: typeof sid === 'string' ? sid : null,
    exp: typeof exp === 'number' ? exp : null,
  };
}
type SafeAuth =
  | { state: 'valid'; claims: SafeClaims }
  | { state: 'invalid' | 'none' | 'unverifiable' }
  | { state: 'malformed' };
async function safeAuthenticate(request: Request, env: Env): Promise<SafeAuth> {
  let auth: unknown;
  try { auth = await authenticateRequest(request, env); }
  catch { return { state: 'malformed' }; }
  if (!isRecord(auth)) return { state: 'malformed' };
  const state = safeGet(auth, 'state');
  if (typeof state !== 'string' || !AUTH_STATES.has(state)) {
    return { state: 'malformed' };
  }
  if (state !== 'valid') {
    return { state: state as 'invalid' | 'none' | 'unverifiable' };
  }
  const claims = safeClaims(safeGet(auth, 'claims'));
  return claims ? { state: 'valid', claims } : { state: 'malformed' };
}
function safeRateLimit(
  request: Request, scope: string, limit: number, windowMs: number,
): Response | null {
  try {
    const res: unknown = rateLimitResponse(request, scope, limit, windowMs);
    if (res === null) return null;
    return res instanceof Response ? res : internalErrorResponse();
  } catch { return internalErrorResponse(); }
}
function copyHeaders(from: Headers, drop: Set<string>): Headers {
  const out = new Headers();
  try {
    for (const [name, value] of from.entries()) {
      const lower = name.toLowerCase();
      if (drop.has(lower) || lower.startsWith('access-control-')) continue;
      if (lower === 'set-cookie') continue; // handled below, uncombined
      out.append(name, value);
    }
    const cookies = (from as { getSetCookie?: () => string[] }).getSetCookie?.();
    if (Array.isArray(cookies)) {
      for (const cookie of cookies.slice(0, 16)) {
        if (typeof cookie === 'string' && cookie.length <= 8192
            && !BAD_TEXT.test(cookie)) out.append('set-cookie', cookie);
      }
    } else {
      const single = from.get('set-cookie');
      if (single && !drop.has('set-cookie')) out.append('set-cookie', single);
    }
  } catch { /* a garbage header set degrades to no copied headers */ }
  return out;
}
function safeStatusText(statusText: unknown): string {
  return typeof statusText === 'string' && statusText.length <= 128
    && /^[\u0020-\u007e]*$/.test(statusText) ? statusText : '';
}
/** Re-wrap a response with new headers; null-body statuses and garbage
 *  status/statusText can never make the constructor throw. */
function rewrapResponse(
  res: Response, headers: Headers, body?: BodyInit | null,
): Response {
  const status = Number.isInteger(res.status) && res.status >= 200
    && res.status <= 599 ? res.status : 500;
  const useBody = body !== undefined ? body
    : (NULL_BODY_STATUSES.has(status) || status !== res.status ? null : res.body);
  try {
    return new Response(useBody, {
      status, statusText: safeStatusText(res.statusText), headers,
    });
  } catch {
    return new Response(
      JSON.stringify({ detail: 'internal_error', code: 'internal_error' }),
      { status: 500, headers: { 'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store' } },
    );
  }
}

export { ChatDO, AuctionDO } from './chat-do.ts';

function validOrigin(origin: unknown): origin is string {
  // Only a canonical serialized origin (what browsers actually send):
  // no 'null', path, credentials, trailing slash or default-port forms
  // can ever be reflected back with allow-credentials.
  if (typeof origin !== 'string' || !origin || origin.length > 2048
      || BAD_TEXT.test(origin) || origin.includes(' ')) return false;
  try {
    const u = new URL(origin);
    return (u.protocol === 'https:' || u.protocol === 'http:')
      && !u.username && !u.password && u.origin === origin;
  } catch { return false; }
}
function allowedOrigin(request: Request, env: Env): string | null {
  const origin = headerGet(request, 'origin');
  if (!validOrigin(origin)) return null;
  const exact = (envString(env, 'CORS_ORIGINS', 8192) ?? '')
    .split(',').map((v) => v.trim()).filter(validOrigin);
  if (exact.includes(origin)) return origin;
  const pattern = envString(env, 'CORS_ORIGIN_REGEX', 512);
  if (pattern) {
    try {
      // Anchored: an owner pattern is a full-origin match, never a
      // substring that an attacker host can contain.
      if (new RegExp(`^(?:${pattern})$`).test(origin)) return origin;
    } catch { /* invalid owner regex: fail closed */ }
  }
  return null;
}

function url_isHttps(request: Request): boolean {
  try {
    const u = safeGet(request, 'url');
    return typeof u === 'string' && new URL(u).protocol === 'https:';
  } catch { return false; }
}
function withSecurityHeaders(request: Request, env: Env, res: Response): Response {
  if (!(res instanceof Response)) res = internalErrorResponse();
  // WebSocket upgrade: the 101 response carries the socket and cannot be
  // re-wrapped (constructing one without it throws / drops the upgrade).
  if (res.status === 101 && safeGet(res, 'webSocket')) return res;
  const headers = copyHeaders(res.headers, DROP_RESPONSE_HEADERS);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  headers.set('content-security-policy', "default-src 'none'; sandbox");
  headers.set('x-frame-options', 'DENY');
  headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  headers.set('cross-origin-opener-policy', 'same-origin');
  if (url_isHttps(request)) {
    headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
  }
  // CDN cache safety (2026-12-28): with Workers Cache enabled in front
  // of this Worker, the response returned here is exactly what the
  // shared edge cache may store. Three router-level guarantees make
  // that safe for every route, present and future:
  // 1. No Cache-Control from the route = no-store. Heuristic freshness
  //    must never shared-cache (or browser-cache) an unmarked body,
  //    which is how private GETs used to leave this router.
  // 2. A credentialed request (Authorization, or the session cookies)
  //    never produces a storable public response: RFC 9111 lets shared
  //    caches store public/s-maxage answers to authorized requests, so
  //    a personalized variant must be downgraded here, centrally.
  // 3. Public answers always Vary on the request headers that can
  //    change the variant (Origin for CORS, language/country headers),
  //    even when this request did not send them, and carry Cache-Tag
  //    for mutation purge. Anonymous variants may still be served to
  //    credentialed readers of public endpoints (no leak: the stored
  //    body was generated anonymously); Bearer clients bypass anyway.
  if (!headers.get('cache-control')) headers.set('cache-control', 'no-store');
  const cookieHeader = headerGet(request, 'cookie') ?? '';
  const credentialed = headerGet(request, 'authorization') !== null
    || cookieValue(cookieHeader, ACCESS_COOKIE) !== null
    || cookieValue(cookieHeader, REFRESH_COOKIE) !== null;
  let isPublic = false;
  try {
    isPublic = res.status === 200
      && cacheableResponse(res.status, headers) === true;
  } catch { isPublic = false; }
  if (isPublic && credentialed) {
    headers.set('cache-control', 'private, no-store');
    headers.delete('cache-tag');
    isPublic = false;
  }
  if (isPublic) {
    try {
      const url = new URL(request.url);
      if (isPrivateCachePath(url.pathname)) {
        headers.set('cache-control', 'private, no-store');
        headers.delete('cache-tag');
        isPublic = false;
      } else if (isPreciseGeoSearch(url.pathname, url.searchParams)) {
        // Precise viewer coordinates: distance_km is computed from
        // that exact point and the URL is personal location. The
        // front Workers Cache keys by raw URL, so only downgrading
        // the response keeps it out of every shared layer; the
        // viewer's own browser may still reuse it briefly.
        headers.set('cache-control', 'private, max-age=60');
        headers.delete('cache-tag');
        isPublic = false;
      } else if (!headers.get('cache-tag')) {
        const tags = cacheTagsFor(url.pathname, explicitCountry(url));
        if (tags.length > 0) headers.set('cache-tag', tags.join(','));
      }
    } catch { /* unparseable URL: keep route headers, store nothing new */ }
  }
  // Route/cache/coalesced CORS headers were stripped in copyHeaders;
  // only a validated allowed Origin earns them back, for THIS request.
  const origin = allowedOrigin(request, env);
  if (origin) {
    headers.set('access-control-allow-origin', origin);
    headers.set('access-control-allow-credentials', 'true');
  }
  if (isPublic || origin) {
    const vary = (headers.get('vary') ?? '').split(',')
      .map((v) => v.trim()).filter((v) => v && v !== '*');
    const wanted = isPublic
      ? ['Origin', 'X-Shaary-Language', 'X-Country-Code'] : ['Origin'];
    for (const name of wanted) {
      if (!vary.some((v) => v.toLowerCase() === name.toLowerCase())) {
        vary.push(name);
      }
    }
    headers.set('vary', vary.join(', '));
  }
  return rewrapResponse(res, headers);
}
function containedError(request: unknown, env: Env, res: Response): Response {
  try {
    return withSecurityHeaders(request as Request, env, res);
  } catch { return res; }
}

/**
 * Conditional revalidation for public reads (perf audit 2026-12-30):
 * public JSON carried Cache-Control but no ETag, so a client whose
 * copy went stale re-downloaded the whole body (a 24-card browse
 * page is tens of KB) instead of a bodyless 304. Stamp a strong
 * content-hash ETag on public cacheable GET/HEAD 200s and answer
 * If-None-Match with 304. Credentialed/private/no-store responses
 * never reach here as `public` (withSecurityHeaders downgrades
 * them), private paths are excluded again, and any failure falls
 * back to the untouched response.
 */
async function withConditionalRevalidation(
  request: Request, res: Response,
): Promise<Response> {
  try {
    const method = request.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') return res;
    if (res.status !== 200 || res.headers.get('etag')) return res;
    if (headerGet(request, 'range') !== null) return res;
    if (cacheableResponse(res.status, res.headers) !== true) return res;
    const url = new URL(request.url);
    if (isPrivateCachePath(url.pathname)) return res;
    const encoding = res.headers.get('content-encoding');
    if (encoding && encoding !== 'identity') return res;
    const body = await res.clone().arrayBuffer();
    if (body.byteLength > MAX_SHARED_BYTES) return res;
    const digest = await crypto.subtle.digest('SHA-256', body);
    const hex = [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, '0')).join('');
    const etag = `"sha256-${hex.slice(0, 32)}"`;
    const headers = copyHeaders(res.headers, DROP_RESPONSE_HEADERS);
    // copyHeaders strips CORS for cache storage; this response is
    // for THIS request, whose validated Origin already earned it.
    for (const name of ['access-control-allow-origin',
      'access-control-allow-credentials']) {
      const value = res.headers.get(name);
      if (value) headers.set(name, value);
    }
    headers.set('etag', etag);
    if (etagMatches(headerGet(request, 'if-none-match'), etag)) {
      headers.delete('content-type');
      return new Response(null, { status: 304, headers });
    }
    return rewrapResponse(res, headers);
  } catch {
    return res;
  }
}

export async function handleRequest(
  request: Request, env: Env, ctx?: ExecutionContext,
): Promise<Response> {
  const safe = safeEnv(env);
  try {
    const res = await handleRequestChecked(request, safe, ctx);
    return await withConditionalRevalidation(request, res);
  } catch {
    return containedError(request, safe, internalErrorResponse());
  }
}

function explicitCountry(url: URL): string | null {
  // Exactly one country alias, exactly a 2-letter code: duplicate or
  // conflicting aliases must never make a response shareable, because
  // the downstream owner may resolve them differently than the cache key.
  const found: string[] = [];
  for (const [key, value] of url.searchParams.entries()) {
    if (key === 'country' || key === 'country_code' || key === 'cc') {
      found.push(value);
    }
  }
  return found.length === 1 && /^[A-Za-z]{2}$/.test(found[0] ?? '')
    ? (found[0] as string).toUpperCase() : null;
}
function varyIsShareable(headers: Headers): boolean {
  const vary = headers.get('vary');
  if (!vary) return true;
  // The Cache-API key already folds country (URL param) and language
  // (param or folded header) in, and credentialed requests never reach
  // it, so these Vary names are satisfied by construction here. The
  // front Workers Cache honors the same Vary per variant.
  return vary.split(',').map((v) => v.trim().toLowerCase())
    .every((v) => v === 'origin' || v === 'accept-encoding'
      || v === 'x-shaary-language' || v === 'x-country-code');
}
function shareableResponse(res: Response): boolean {
  try {
    return res.status === 200
      && cacheableResponse(res.status, res.headers) === true
      && varyIsShareable(res.headers)
      && !res.headers.get('set-cookie')
      && !(res.headers.get('content-encoding')
        && res.headers.get('content-encoding') !== 'identity');
  } catch { return false; }
}

// --- Semi-static shared cache (D1 daily-limit slice 2027-01-01) ---
// Edge layers above serve anonymous requests only; credentialed
// readers (web session cookie, mobile Bearer) re-read taxonomy /
// locations / catalogs from D1 on every load (categories alone
// scanned ~20,100 taxonomy_options rows pre-0082), which is how the 5M
// rows-read/day free cap burned. semiStaticPolicy() lists the
// audited user-independent GETs; those get one shared copy keyed
// by country+lang+variant in isolate memory (fresh) backed by the
// existing CACHE KV namespace (stale-if-error across isolates and
// deploys). Stored only from an origin 200 with no set-cookie;
// served through withSecurityHeaders, which still downgrades the
// HTTP cache headers for credentialed readers so no shared HTTP
// cache ever stores their copy. KV writes are throttled to at
// most one per variant per write interval (KV free tier allows
// only 1,000 writes/day); memory carries the fresh window.
interface SemiStaticEntry {
  storedAt: number; body: string; contentType: string;
  country: string | null;
}
interface SharedSemiStatic {
  status: number; headers: Array<[string, string]>; body: string;
}
const semiStaticMemory = new Map<string, SemiStaticEntry>();
const inflightSemiStatic = new Map<string, Promise<SharedSemiStatic | null>>();
// Last failed revalidation per semi-static key: while D1 is down /
// capped, every request past the fresh window used to re-render
// the origin (coalescing only helps concurrent bursts), hammering
// the exact resource that just failed. Serve stale for 60s between
// revalidation attempts instead.
const semiStaleAttemptAt = new Map<string, number>();
const SEMI_STALE_RETRY_MS = 60_000;
const SEMI_STATIC_MAX_ENTRIES = 256;
// Body cap measured, not guessed (usage audit 2027-01-02): the
// full /api/meta/categories body is 3.40M chars / 3.96MB (EG) and
// 3.55M chars / 4.15MB (SA) with the real seed, so the old 2MiB
// cap meant it was NEVER stored in memory or KV -- every request
// re-ran the categories + taxonomy_options queries (263,255 rows
// / 31 exec on 2027-01-02; KV miss 72-92%) while view=summary
// (61k chars) cached fine. 5M chars admits the full tree with
// headroom for seed growth; the total-chars budget below is the
// memory bound (JS strings are UTF-16, so 24M chars ~= 48MB worst
// case, inside the 128MB isolate limit alongside request work).
// ~6 full country/lang variants fit; LRU keeps the hot ones and
// KV (25MB value limit) backs cold isolates.
const SEMI_STATIC_MAX_BODY = 5 * 1024 * 1024;
const SEMI_STATIC_MAX_BYTES = 24 * 1024 * 1024;
// Per-isolate KV write budget (UTC day): KV free tier allows 1,000
// writes/day account-wide and many isolates share it, so one hot
// isolate must not spend the whole budget minting variants. Memory
// + edge cache carry serving once the budget is spent; KV is only
// the cross-isolate stale-if-error layer. This bounds one isolate,
// it is not a global guarantee.
const SEMI_STATIC_KV_WRITE_BUDGET = 200;
let semiKvWriteDay = '';
let semiKvWritesToday = 0;
function semiKvWriteAllowed(): boolean {
  const day = new Date().toISOString().slice(0, 10);
  if (day !== semiKvWriteDay) {
    semiKvWriteDay = day;
    semiKvWritesToday = 0;
  }
  if (semiKvWritesToday >= SEMI_STATIC_KV_WRITE_BUDGET) return false;
  semiKvWritesToday += 1;
  return true;
}
/** Test/ops hook: drop the isolate semi-static cache. */
export function resetSemiStaticCache(): void {
  semiStaticMemory.clear();
  inflightSemiStatic.clear();
  semiStaleAttemptAt.clear();
  semiKvWriteDay = '';
  semiKvWritesToday = 0;
}
function semiMemoryGet(key: string): SemiStaticEntry | null {
  const entry = semiStaticMemory.get(key);
  if (!entry) return null;
  semiStaticMemory.delete(key);
  semiStaticMemory.set(key, entry); // LRU touch
  return entry;
}
function semiMemorySet(key: string, entry: SemiStaticEntry): void {
  if (entry.body.length > SEMI_STATIC_MAX_BODY) return;
  semiStaticMemory.delete(key);
  semiStaticMemory.set(key, entry);
  let bytes = 0;
  for (const e of semiStaticMemory.values()) bytes += e.body.length;
  while (semiStaticMemory.size > SEMI_STATIC_MAX_ENTRIES
      || bytes > SEMI_STATIC_MAX_BYTES) {
    const oldest = semiStaticMemory.keys().next().value as string;
    bytes -= semiStaticMemory.get(oldest)?.body.length ?? 0;
    semiStaticMemory.delete(oldest);
  }
}
function semiKv(env: Env): KVNamespace | null {
  try {
    const kv = safeGet(env, 'CACHE');
    return kv && typeof safeGet(kv, 'get') === 'function'
      && typeof safeGet(kv, 'put') === 'function'
      ? kv as KVNamespace : null;
  } catch { return null; }
}
async function semiKvGet(
  env: Env, key: string,
): Promise<SemiStaticEntry | null> {
  const kv = semiKv(env);
  if (!kv) return null;
  try {
    const raw: unknown = await kv.get(key);
    if (typeof raw !== 'string' || raw.length > SEMI_STATIC_MAX_BODY + 4096) {
      return null;
    }
    const data: unknown = JSON.parse(raw);
    if (!isRecord(data)) return null;
    const storedAt = safeGet(data, 'stored_at');
    const body = safeGet(data, 'body');
    const contentType = safeGet(data, 'content_type');
    const country = safeGet(data, 'country');
    if (typeof storedAt !== 'number' || !Number.isFinite(storedAt)
        || storedAt <= 0 || storedAt > Date.now() + 60_000
        || typeof body !== 'string' || body.length > SEMI_STATIC_MAX_BODY
        || typeof contentType !== 'string'
        || !contentType.includes('application/json')) return null;
    return {
      storedAt, body, contentType,
      country: typeof country === 'string' && /^[A-Z]{2}$/.test(country)
        ? country : null,
    };
  } catch { return null; } // KV down/poisoned: origin still serves
}
function semiKvPut(
  env: Env, ctx: ExecutionContext | undefined, key: string,
  entry: SemiStaticEntry, policy: SemiStaticPolicy,
): void {
  const kv = semiKv(env);
  if (!kv || !semiKvWriteAllowed()) return;
  const writeInterval = Math.max(policy.freshSeconds, 3600);
  const put = Promise.resolve(kv.put(key, JSON.stringify({
    v: 1, stored_at: entry.storedAt, body: entry.body,
    content_type: entry.contentType, country: entry.country,
  }), {
    expirationTtl: Math.max(60, policy.staleSeconds + writeInterval),
  })).catch(() => undefined);
  if (ctx && typeof safeGet(ctx, 'waitUntil') === 'function') {
    ctx.waitUntil(put);
  }
}
function semiTier(policy: SemiStaticPolicy): string {
  return policy.freshSeconds >= 21600 ? CACHE_TIERS.taxonomy
    : policy.freshSeconds >= 300 ? CACHE_TIERS.meta
    : CACHE_TIERS.listings;
}
function semiShared(
  entry: SemiStaticEntry, policy: SemiStaticPolicy, stale: boolean,
): SharedSemiStatic {
  const age = Math.max(0, Math.floor((Date.now() - entry.storedAt) / 1000));
  const headers: Array<[string, string]> = [
    ['content-type', entry.contentType],
    // Stale copies are private + short-lived at the HTTP layer so a
    // shared edge cache can never pin pre-outage data as fresh.
    ['cache-control', stale ? 'private, max-age=60' : semiTier(policy)],
    ['x-cache', stale ? 'STALE' : 'HIT'],
    ['age', String(age)],
  ];
  if (stale) headers.push(['warning', '110 - "Response is Stale"']);
  if (entry.country) headers.push(['x-country-code', entry.country]);
  return { status: 200, headers, body: entry.body };
}
function semiServe(
  request: Request, env: Env, shared: SharedSemiStatic,
): Response {
  const headers = new Headers();
  for (const [name, value] of shared.headers) headers.set(name, value);
  return withSecurityHeaders(request, env, new Response(shared.body, {
    status: shared.status, headers,
  }));
}

async function handleRequestChecked(
  request: Request, env: Env, ctx?: ExecutionContext,
): Promise<Response> {
  const rawUrl = safeGet(request, 'url');
  const rawMethod = safeGet(request, 'method');
  const headersObj = safeGet(request, 'headers');
  if (typeof rawUrl !== 'string' || typeof rawMethod !== 'string'
      || !/^[A-Za-z]{1,16}$/.test(rawMethod)
      || !headersObj || typeof safeGet(headersObj, 'get') !== 'function') {
    return containedError(request, env,
      errorJson(400, 'bad_request', 'bad_request'));
  }
  if (rawUrl.length > MAX_URL_LENGTH) {
    return containedError(request, env,
      errorJson(414, 'uri_too_long', 'uri_too_long'));
  }
  let url0: URL;
  try { url0 = new URL(rawUrl); } catch {
    return containedError(request, env,
      errorJson(400, 'bad_request', 'bad_request'));
  }
  if (url0.protocol !== 'https:' && url0.protocol !== 'http:') {
    return containedError(request, env,
      errorJson(400, 'bad_request', 'bad_request'));
  }
  const method = rawMethod.toUpperCase();
  const ipRaw = headerGet(request, 'cf-connecting-ip');
  // In staging/production Cloudflare always sets cf-connecting-ip;
  // its absence there means the request did not arrive through the
  // edge, and skipping the limiter entirely (the old behaviour)
  // made every class cap optional for such callers. They share
  // one fail-closed bucket instead, like rate-limit.ts clientKey.
  // Dev/test (no ENVIRONMENT) keeps the unthrottled local path.
  const deployed = envString(env, 'ENVIRONMENT', 32) === 'production'
    || envString(env, 'ENVIRONMENT', 32) === 'staging';
  if ((ipRaw || deployed)
      && url0.pathname !== '/health' && url0.pathname !== '/api/health') {
    // A garbage IP header shares one fail-closed bucket instead of
    // minting unbounded limiter keys (or bypassing by rotation).
    const ip = ipRaw && ipRaw.length <= 64
      && /^[0-9A-Fa-f:.%]+$/.test(ipRaw.trim())
      ? ipRaw.trim() : 'invalid-ip';
    try {
      const cls = rateClass(method, url0.pathname);
      const verdict: unknown = limiter.take(
        `${cls}:${ip}`, rateLimitFor(env, cls), Date.now());
      if (isRecord(verdict) && verdict.allowed === false) {
        const retry = typeof verdict.retryAfterSeconds === 'number'
          && Number.isFinite(verdict.retryAfterSeconds)
          ? Math.min(3600, Math.max(1, Math.ceil(verdict.retryAfterSeconds)))
          : 60;
        const limited = errorJson(429, 'rate_limited', 'rate_limited');
        const headers = new Headers(limited.headers);
        headers.set('retry-after', String(retry));
        return withSecurityHeaders(request, env, new Response(limited.body, {
          status: 429, headers,
        }));
      }
    } catch { /* limiter failure must not take routing down */ }
  }
  if (headerGet(request, 'content-length') !== null
      && headerGet(request, 'transfer-encoding') !== null) {
    return containedError(request, env,
      errorJson(400, 'bad_request', 'bad_request'));
  }
  let tooLarge: unknown;
  try { tooLarge = bodyTooLarge(url0.pathname, request.headers); }
  catch {
    return containedError(request, env,
      errorJson(400, 'bad_request', 'bad_request'));
  }
  if (tooLarge === true) {
    return withSecurityHeaders(request, env, errorJson(413, 'body_too_large', 'body_too_large'));
  }
  // Edge cache + coalescing: anonymous GETs only (HEAD/range/conditional
  // variants are never shared), country explicit and unambiguous in the
  // URL and uncontradicted by country headers, so the URL is a safe
  // country-scoped key. Stored/shared copies carry no CORS or cookie
  // headers; each request recomputes its own in withSecurityHeaders.
  // Canonical SEO surfaces scope the country in the path (/{cc}/...)
  // with no query param; seoPathCountry resolves exactly those
  // audited shapes so sitemap/SEO HTML get the same Cache-API +
  // coalescing treatment as explicit-country API reads. A query
  // country that contradicts the path country is phase7's 400 and
  // must never share: explicitCountry wins only when it agrees.
  const queryCountry = explicitCountry(url0);
  const pathCountry = seoPathCountry(url0.pathname);
  const country = pathCountry !== null
    ? (queryCountry === null || queryCountry === pathCountry
      ? pathCountry : null)
    : queryCountry;
  // Only an explicit X-Country-Code header can contradict the URL
  // country. cf-ipcountry must NOT: no handler reads it to select a
  // variant (explicit URL country wins), so treating IP country as
  // a contradiction only disabled the shared cache for every
  // cross-country reader (VPN/diaspora/expat browse of EG from a
  // US IP never hit x-cache, verified live 2026-12-28).
  const countryHeader = headerGet(request, 'x-country-code');
  let cacheable = false;
  try {
    // Country-independent public meta (handler takes no country input)
    // is shareable without a country param; every other route still
    // requires one explicit country so variants never cross countries.
    // Bare robots/global-sitemap bodies are likewise proven
    // country-independent (phase7 forcePublic) yet were never
    // Cache-API eligible, so every crawler re-fetch re-ran the
    // handler; a ?country= variant still keys separately via the
    // canonical key. HEAD may serve a warm GET entry (body stripped
    // below) but never stores/coalesces: crawler/uptime HEAD probes
    // previously re-ran full D1 renders past a warm cache.
    const countryIndependent = url0.pathname === '/api/meta/countries'
      || /^\/(api\/)?(robots\.txt|sitemap\.xml)$/.test(url0.pathname)
      || /^\/(api\/)?sitemaps\/global\.xml$/.test(url0.pathname);
    cacheable = (method === 'GET' || method === 'HEAD')
      && rawUrl.length <= 4096
      && !isPrivateCachePath(url0.pathname)
      && (countryIndependent || country !== null)
      && (countryIndependent || countryHeader === null
        || countryHeader.trim().toUpperCase() === country)
      && headerGet(request, 'range') === null
      && cacheableRequest(method, request.headers) === true;
  } catch { cacheable = false; }
  // Canonical key: param order/tracking params/country case must not
  // fragment the cache, and a header-only language folds into the key.
  // Ambiguous shapes (duplicate params, lang param vs header conflict)
  // return null and are never shared.
  const cacheKey = cacheable
    ? normalizeCacheKey(rawUrl, headerGet(request, 'x-shaary-language'))
    : null;
  if (cacheKey === null) cacheable = false;
  // D1 read-replica sessions (layer 4, off unless D1_READ_REPLICA=on):
  // only the same anonymous cacheable public GETs may read from a
  // replica; everything else keeps the primary binding (see
  // read-replica.mjs). replicaEnv returns env itself when disabled.
  const routedEnv = cacheable
    ? replicaEnv(env, readReplicaEnabled(env)) : env;
  const cacheKeyRequest = cacheKey ? new Request(cacheKey) : null;
  let cache: Cache | undefined;
  if (cacheable) {
    try {
      const candidate = (globalThis as { caches?: CacheStorage }).caches?.default;
      if (candidate && typeof candidate.match === 'function'
          && typeof candidate.put === 'function') cache = candidate;
    } catch { cache = undefined; }
  }
  if (cache && cacheKeyRequest) {
    try {
      const hit: unknown = await cache.match(cacheKeyRequest);
      if (hit instanceof Response && shareableResponse(hit)) {
        const headers = copyHeaders(hit.headers,
          new Set([...DROP_RESPONSE_HEADERS, 'set-cookie', 'x-cache']));
        headers.set('x-cache', 'HIT');
        return withSecurityHeaders(request, env,
          method === 'HEAD'
            ? rewrapResponse(hit, headers, null)
            : rewrapResponse(hit, headers));
      }
      // A poisoned/garbage cache entry is ignored, never served.
    } catch { /* cache unavailable: fall through to origin */ }
  }
  // Semi-static shared cache: audited user-independent GETs serve
  // one country+lang copy to anonymous AND credentialed readers
  // (see semiStaticPolicy). Explicit country is still required
  // (except country-independent meta) so variants never cross
  // countries; a contradicting country header disables sharing.
  const semiPolicy = method === 'GET' ? semiStaticPolicy(url0.pathname) : null;
  let semiKey: string | null = null;
  if (semiPolicy && rawUrl.length <= 4096
      && headerGet(request, 'range') === null
      && (semiPolicy.countryIndependent || country !== null)
      && (semiPolicy.countryIndependent || countryHeader === null
        || countryHeader.trim().toUpperCase() === country)) {
    const canonical = normalizeCacheKey(
      rawUrl, headerGet(request, 'x-shaary-language'));
    semiKey = canonical
      ? semiStaticCacheKey(url0.pathname, canonical) : null;
  }
  if (semiKey && semiPolicy) {
    const key = semiKey;
    const policy = semiPolicy;
    const pending = inflightSemiStatic.get(key);
    if (pending) {
      const shared = await pending.catch(() => null);
      if (shared) return semiServe(request, env, shared);
      // Leader produced an unshareable body: render our own below.
    } else if (inflightSemiStatic.size < SEMI_STATIC_MAX_ENTRIES) {
      let leaderRes: Response | null = null;
      const render = (async (): Promise<SharedSemiStatic | null> => {
        const now = Date.now();
        // KV only for bounded variants: per-parent/per-cursor/
        // per-query location pages and per-brand/model catalog
        // pages are memory-only (like locations get/path), so
        // cycling real ids/brands cannot mint KV writes.
        const kvAllowed = policy.kv
          && !(url0.pathname === '/api/locations/children'
            && ((url0.searchParams.get('q') ?? '').trim() !== ''
              || (url0.searchParams.get('parent_id') ?? '') !== ''
              || url0.searchParams.get('cursor') !== null))
          && !(url0.pathname === '/api/meta/categories'
            && (url0.searchParams.get('parent_id') ?? '') !== '')
          && !((url0.pathname.startsWith('/api/meta/catalog/')
              || /^\/api\/meta\/(car-models|car-trims|phone-models|phone-variants)$/
                .test(url0.pathname))
            && ((url0.searchParams.get('brand') ?? '') !== ''
              || (url0.searchParams.get('model') ?? '') !== ''));
        let existing = semiMemoryGet(key);
        if (!existing && kvAllowed) {
          existing = await semiKvGet(env, key);
          if (existing) semiMemorySet(key, existing);
        }
        if (existing
            && now - existing.storedAt <= policy.freshSeconds * 1000) {
          return semiShared(existing, policy, false);
        }
        const stale = existing
          && now - existing.storedAt <= policy.staleSeconds * 1000
          ? existing : null;
        if (stale) {
          const lastAttempt = semiStaleAttemptAt.get(key) ?? 0;
          if (now - lastAttempt < SEMI_STALE_RETRY_MS) {
            return semiShared(stale, policy, true);
          }
        }
        const originRes = await handleRequestRouted(request, routedEnv);
        if (originRes.status === 200
            && !originRes.headers.get('set-cookie')
            && (originRes.headers.get('content-type') ?? '')
              .includes('application/json')) {
          const body = await originRes.clone().text().catch(() => null);
          const resCountry = originRes.headers.get('x-country-code');
          let storable = body !== null
            && body.length <= SEMI_STATIC_MAX_BODY
            && (resCountry === null || country === null
              || resCountry === country);
          if (storable && body !== null) {
            try {
              const parsed: unknown = JSON.parse(body);
              if (isRecord(parsed)
                  && (safeGet(parsed, 'access_token') !== undefined
                    || safeGet(parsed, 'refresh_token') !== undefined)) {
                storable = false;
              }
              // Embedded-fallback payloads (catalog/categories when
              // the D1 read failed or is unseeded) must never be
              // pinned as fresh for hours: prefer the stale DB copy,
              // else serve uncached so recovery is immediate.
              if (isRecord(parsed)
                  && (safeGet(parsed, 'source') === 'fallback'
                    || safeGet(parsed, 'options_source') === 'fallback')) {
                if (stale) return semiShared(stale, policy, true);
                storable = false;
              }
            } catch { storable = false; }
          }
          if (storable && body !== null) {
            const entry: SemiStaticEntry = {
              storedAt: Date.now(), body,
              contentType: 'application/json; charset=utf-8',
              country: resCountry && /^[A-Z]{2}$/.test(resCountry)
                ? resCountry : country,
            };
            semiMemorySet(key, entry);
            semiStaleAttemptAt.delete(key);
            const writeIntervalMs = Math.max(policy.freshSeconds, 3600) * 1000;
            if (kvAllowed && (!existing
                || entry.storedAt - existing.storedAt >= writeIntervalMs)) {
              semiKvPut(env, ctx, key, entry, policy);
            }
            // Anonymous readers also populate the Cache API layer.
            if (cache && cacheKeyRequest && shareableResponse(originRes)) {
              try {
                const storedHeaders = copyHeaders(originRes.headers,
                  new Set([...DROP_RESPONSE_HEADERS, 'set-cookie', 'x-cache']));
                const put = cache.put(cacheKeyRequest,
                  rewrapResponse(originRes.clone(), storedHeaders));
                if (ctx && typeof safeGet(ctx, 'waitUntil') === 'function') {
                  ctx.waitUntil(Promise.resolve(put).catch(() => undefined));
                } else {
                  await put;
                }
              } catch { /* best-effort */ }
            }
            const shared = semiShared(entry, policy, false);
            shared.headers = shared.headers.map(([n, v]) =>
              n === 'x-cache' ? [n, 'MISS'] as [string, string] : [n, v]);
            return shared;
          }
        }
        if (originRes.status >= 500 && stale) {
          // Stale-if-error: D1 cap/outage serves the last good
          // taxonomy instead of a 500 that blanks browse/posting.
          if (semiStaleAttemptAt.size >= SEMI_STATIC_MAX_ENTRIES) {
            semiStaleAttemptAt.clear();
          }
          semiStaleAttemptAt.set(key, Date.now());
          return semiShared(stale, policy, true);
        }
        const errBody = await originRes.clone().text().catch(() => null);
        if (errBody !== null && errBody.length <= 65536) {
          const headers: Array<[string, string]> = [
            ['content-type',
              originRes.headers.get('content-type')
                ?? 'application/json; charset=utf-8'],
            ['cache-control', 'no-store'],
            ['x-cache', 'MISS'],
          ];
          const retry = originRes.headers.get('retry-after');
          if (retry) headers.push(['retry-after', retry]);
          return { status: originRes.status, headers, body: errBody };
        }
        leaderRes = originRes;
        return null;
      })();
      render.catch(() => undefined);
      inflightSemiStatic.set(key, render);
      try {
        const shared = await render;
        if (shared) return semiServe(request, env, shared);
        if (leaderRes) return leaderRes;
      } catch (err) {
        return containedError(request, env, d1LimitOrInternal(err));
      } finally {
        if (inflightSemiStatic.get(key) === render) {
          inflightSemiStatic.delete(key);
        }
      }
    }
    // Inflight table full: fall through to the ordinary origin path.
  }
  let res: Response;
  const acceptLanguage = headerGet(request, 'accept-language') ?? '';
  const accept = headerGet(request, 'accept') ?? '';
  const acceptEncoding = headerGet(request, 'accept-encoding') ?? '';
  // Coalescing does not need the Cache API: on deploys without
  // caches.default (or a cold datacenter) identical anonymous search
  // bursts still collapse to one D1 render. Waiters only ever
  // receive a shareable public 200 or a 5xx (one origin failure
  // answers the burst instead of stampeding a sick D1); anything
  // private/personalized makes the waiter render its own.
  const coalesceKey = method === 'GET' && cacheKey && acceptLanguage.length <= 512
    && accept.length <= 512 && acceptEncoding.length <= 256
    ? `${cacheKey}\n${acceptLanguage}\n${accept}\n${acceptEncoding}` : null;
  if (coalesceKey) {
    const pending = inflightPublic.get(coalesceKey);
    if (pending) {
      let shared: SharedResponse | null = null;
      try { shared = await pending; } catch { shared = null; }
      const shareable = shared !== null && !shared.tooLarge
        && Number.isInteger(shared.status)
        && (shared.status >= 500
          || (shared.status === 200
            && cacheableResponse(shared.status, shared.headers) === true
            && !shared.headers.get('set-cookie')));
      if (shared && shareable) {
        const headers = copyHeaders(shared.headers,
          new Set([...DROP_RESPONSE_HEADERS, 'set-cookie', 'x-cache']));
        headers.set('x-cache', 'COALESCED');
        const sharedRes = new Response(
          NULL_BODY_STATUSES.has(shared.status) ? null : shared.body,
          { status: shared.status,
            statusText: safeStatusText(shared.statusText), headers });
        return withSecurityHeaders(request, env, sharedRes);
      }
      // Oversized/failed shared render: this waiter renders its own.
      res = await handleRequestRouted(request, routedEnv);
    } else if (inflightPublic.size < MAX_INFLIGHT) {
      const origin = handleRequestRouted(request, routedEnv);
      const sharedPromise: Promise<SharedResponse> = origin.then(async (r) => {
        const headers = copyHeaders(r.headers,
          new Set([...DROP_RESPONSE_HEADERS, 'set-cookie', 'x-cache']));
        let body: ArrayBuffer | null = null;
        let tooLargeBody = false;
        try {
          body = await r.clone().arrayBuffer();
          if (body.byteLength > MAX_SHARED_BYTES) {
            tooLargeBody = true; body = null;
          }
        } catch { tooLargeBody = true; }
        return {
          status: r.status, statusText: r.statusText, headers,
          body, tooLarge: tooLargeBody,
        };
      });
      // Waiters observe failures themselves; no unhandled rejection
      // when nobody coalesced onto this render.
      sharedPromise.catch(() => undefined);
      inflightPublic.set(coalesceKey, sharedPromise);
      try {
        res = await origin;
      } finally {
        if (inflightPublic.get(coalesceKey) === sharedPromise) {
          inflightPublic.delete(coalesceKey);
        }
      }
    } else {
      res = await handleRequestRouted(request, routedEnv);
    }
  } else {
    res = await handleRequestRouted(request, routedEnv);
  }
  if (method === 'GET' && cache && cacheKeyRequest && shareableResponse(res)) {
    try {
      const storedHeaders = copyHeaders(res.headers,
        new Set([...DROP_RESPONSE_HEADERS, 'set-cookie', 'x-cache']));
      const stored = rewrapResponse(res.clone(), storedHeaders);
      const put = cache.put(cacheKeyRequest, stored);
      if (ctx && typeof safeGet(ctx, 'waitUntil') === 'function') {
        ctx.waitUntil(Promise.resolve(put).catch(() => undefined));
      } else {
        await put;
      }
    } catch { /* best-effort: serving must not fail on cache write */ }
    const headers = copyHeaders(res.headers, DROP_RESPONSE_HEADERS);
    headers.set('x-cache', 'MISS');
    return withSecurityHeaders(request, env, rewrapResponse(res, headers));
  }
  // Mutation invalidation: a successful listing/taxonomy write purges
  // its Cache-Tags from the front Workers Cache (global, by tag) and
  // deletes the nameable detail variants from this datacenter's Cache
  // API. Best-effort and off the response path; the short listings TTL
  // bounds whatever a purge cannot name (list/search variants in other
  // datacenters' Cache API, untagged public reads).
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS'
      && res.status >= 200 && res.status < 300) {
    try {
      let known: { country: string | null; id: string | null } = {
        country: explicitCountry(url0), id: null,
      };
      const semiPrefixes = semiStaticInvalidationPrefixes(
        method, url0.pathname);
      if (purgeTagsForMutation(method, url0.pathname, known).length > 0
          || semiPrefixes.length > 0) {
        try {
          const declared = Number(res.headers.get('content-length'));
          const text = Number.isFinite(declared) && declared > 65536
            ? '' : await res.clone().text();
          if (text.length > 0 && text.length <= 65536) {
            const data: unknown = JSON.parse(text);
            if (isRecord(data)) {
              const cc = safeGet(data, 'country_code') ?? safeGet(data, 'country');
              const id = safeGet(data, 'id');
              known = {
                country: typeof cc === 'string' && /^[A-Z]{2}$/.test(cc)
                  ? cc : known.country,
                id: typeof id === 'string' ? id : null,
              };
            }
          }
        } catch { /* body shape unknown: purge the wider tag set */ }
        const tags = purgeTagsForMutation(method, url0.pathname, known);
        const listingTag = tags.find((t) => t.startsWith('listing-'));
        const jobs: Array<Promise<unknown>> = [];
        // Semi-static memory/KV invalidation on admin edits: drop
        // every country/lang variant of the affected pathname.
        // Other isolates keep their memory copy until fresh TTL;
        // KV (the cross-isolate layer) is cleared immediately.
        if (semiPrefixes.length > 0) {
          for (const key of [...semiStaticMemory.keys()]) {
            if (semiPrefixes.some((prefix) => key.startsWith(prefix))) {
              semiStaticMemory.delete(key);
            }
          }
          const kv = semiKv(env);
          if (kv && typeof safeGet(kv, 'list') === 'function'
              && typeof safeGet(kv, 'delete') === 'function') {
            for (const prefix of semiPrefixes) {
              jobs.push((async () => {
                // Follow the list cursor: one page (1,000 keys)
                // silently left later variants stale after an
                // admin edit once a prefix grew past a page.
                // Page cap bounds a pathological prefix; TTL is
                // the backstop beyond it.
                let cursor: string | undefined;
                for (let page = 0; page < 10; page += 1) {
                  const listed: unknown = await kv.list(
                    { prefix, limit: 1000,
                      ...(cursor ? { cursor } : {}) });
                  const keys = isRecord(listed)
                    && Array.isArray(safeGet(listed, 'keys'))
                    ? safeGet(listed, 'keys') as unknown[] : [];
                  await Promise.all(keys.slice(0, 1000).map((k) => {
                    const name = isRecord(k) ? safeGet(k, 'name') : null;
                    return typeof name === 'string'
                      ? Promise.resolve(kv.delete(name))
                        .catch(() => undefined)
                      : Promise.resolve(undefined);
                  }));
                  const next = isRecord(listed)
                    ? safeGet(listed, 'cursor') : null;
                  const complete = isRecord(listed)
                    ? safeGet(listed, 'list_complete') : null;
                  if (complete === true || typeof next !== 'string'
                      || next === '' || next === cursor) break;
                  cursor = next;
                }
              })().catch(() => undefined));
            }
          }
        }
        const purge = safeGet(safeGet(ctx, 'cache'), 'purge');
        if (tags.length > 0 && typeof purge === 'function') {
          jobs.push(Promise.resolve(
            (purge as (o: { tags: string[] }) => unknown)
              .call(safeGet(ctx, 'cache'), { tags }),
          ).catch(() => undefined));
        }
        if (listingTag) {
          try {
            const candidate = (globalThis as { caches?: CacheStorage })
              .caches?.default;
            if (candidate && typeof candidate.delete === 'function') {
              for (const key of localInvalidationKeys(
                url0.origin, listingTag.slice('listing-'.length))) {
                jobs.push(Promise.resolve(candidate.delete(key))
                  .catch(() => undefined));
              }
            }
          } catch { /* local delete is best-effort */ }
        }
        // Nameable SEO surfaces (sitemap index/static/page-1, feed,
        // llms) of every purged country: the tag purge reaches the
        // front cache, these deletes reach this datacenter's
        // Cache API, so a publish is in the sitemap immediately
        // despite the longer SEO edge TTL.
        const seoCountries = tags
          .filter((t) => t.startsWith('listings-'))
          .map((t) => t.slice('listings-'.length));
        if (seoCountries.length > 0) {
          try {
            const candidate = (globalThis as { caches?: CacheStorage })
              .caches?.default;
            if (candidate && typeof candidate.delete === 'function') {
              for (const key of seoLocalInvalidationKeys(
                url0.origin, seoCountries)) {
                jobs.push(Promise.resolve(candidate.delete(key))
                  .catch(() => undefined));
              }
            }
          } catch { /* local delete is best-effort */ }
        }
        if (jobs.length > 0) {
          const all = Promise.all(jobs).then(() => undefined);
          if (ctx && typeof safeGet(ctx, 'waitUntil') === 'function') {
            ctx.waitUntil(all);
          } else {
            await all;
          }
        }
      }
    } catch { /* invalidation must never fail the mutation response */ }
  }
  return res;
}

// --- HttpOnly web session (auth-cookies.mjs) ---------------------------
// One router-level seam covers every token-issuing surface (OTP,
// password, social, MFA, refresh): web clients get cookies + a
// token-free body; native clients keep Bearer bodies. Cookie auth is
// translated to the Authorization header the route owners already
// verify (session row, revocation, country), after the CSRF gate.
async function withCookieAuth(request: Request, env: Env): Promise<Request> {
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  const cookieHeader = headerGet(request, 'cookie');
  if (!cookieHeader) return request;
  const originAllowed = allowedOrigin(request, env) !== null;
  const csrfOk = cookieAuthAllowed({
    method, headers: request.headers,
    requestUrl: request.url, originAllowed,
  });
  if (!csrfOk) return request;
  // Refresh: the long credential arrives only as the /api/auth-scoped
  // cookie when the web client sends no body token.
  if (method === 'POST' && url.pathname === '/api/auth/refresh') {
    const refresh = cookieValue(cookieHeader, REFRESH_COOKIE);
    if (refresh) {
      let body: Record<string, unknown> = {};
      try {
        const text = await request.clone().text();
        if (text.length > 65536) return request;
        const parsed: unknown = text ? JSON.parse(text) : {};
        if (!isRecord(parsed)) return request;
        body = parsed;
      } catch { return request; }
      // An expired body refresh token (stale fragment replay) must not
      // shadow a live refresh cookie planted by a later rotation.
      if (typeof body.refresh_token !== 'string' || !body.refresh_token
          || jwtExpired(body.refresh_token)) {
        const headers = new Headers(request.headers);
        headers.set('content-type', 'application/json');
        return new Request(request.url, {
          method, headers,
          body: JSON.stringify({ ...body, refresh_token: refresh }),
        });
      }
    }
    return request;
  }
  const access = cookieValue(cookieHeader, ACCESS_COOKIE);
  const authorization = headerGet(request, 'authorization');
  if (authorization) {
    // Social logins park the fragment access token in page memory;
    // after its 1h expiry that stale Bearer shadowed the fresh
    // HttpOnly cookie on every request (cookie auth was skipped
    // whenever Authorization existed), so the session died at ~1h
    // even though refresh had rotated successfully. An expired
    // Bearer yields to the cookie; a live Bearer still wins.
    const bearer = /^Bearer\s+(\S+)$/i.exec(authorization.trim())?.[1];
    if (!access || !bearer || !jwtExpired(bearer)) return request;
  }
  if (!access) return request;
  const headers = new Headers(request.headers);
  headers.set('authorization', `Bearer ${access}`);
  // GET/HEAD/WS carry no body; mutations keep theirs via the original
  // request as init (body stream is passed through, not re-read).
  return new Request(request, { headers });
}

async function withSessionCookies(
  request: Request, res: Response,
): Promise<Response> {
  if (!isWebClient(request.headers)) return res;
  const url = new URL(request.url);
  const origin = headerGet(request, 'origin');
  const method = request.method.toUpperCase();
  if (method === 'POST' && res.status >= 200 && res.status < 300
      && (url.pathname === '/api/auth/logout'
        || url.pathname === '/api/auth/sessions/logout-all')) {
    const headers = copyHeaders(res.headers, DROP_RESPONSE_HEADERS);
    for (const cookie of clearSessionCookies(request.url, origin)) {
      headers.append('set-cookie', cookie);
    }
    return rewrapResponse(res, headers);
  }
  // Duplicate-jar heal: a legacy host-only refresh cookie next to
  // the Domain=.shaary.net one makes cookieValue() refuse both, so
  // this refresh arrived with no token at all (400) or a stale one
  // (401). Retire ONLY the host-only twins; the shared-domain
  // cookie (always the newer planting) survives, and the web
  // client retries the refresh once against the healed jar --
  // no re-login needed for a session that was never actually dead.
  if (method === 'POST' && url.pathname === '/api/auth/refresh'
      && (res.status === 400 || res.status === 401)
      && cookieDuplicated(headerGet(request, 'cookie'), REFRESH_COOKIE)) {
    const clears = legacyHostOnlyClearCookies(request.url, origin);
    if (clears.length > 0) {
      const headers = copyHeaders(res.headers, DROP_RESPONSE_HEADERS);
      headers.set('cache-control', 'no-store');
      headers.set('x-shaary-cookie-heal', '1');
      for (const cookie of clears) headers.append('set-cookie', cookie);
      return rewrapResponse(res, headers);
    }
  }
  if (!url.pathname.startsWith('/api/auth/') || res.status !== 200) return res;
  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) return res;
  let text: string;
  try { text = await res.clone().text(); } catch { return res; }
  if (text.length > 262144) return res;
  let data: unknown;
  try { data = JSON.parse(text); } catch { return res; }
  if (!isRecord(data)) return res;
  const nested = safeGet(data, 'session');
  const access = safeGet(data, 'access_token')
    ?? (isRecord(nested) ? safeGet(nested, 'access_token') : undefined);
  const refresh = safeGet(data, 'refresh_token')
    ?? (isRecord(nested) ? safeGet(nested, 'refresh_token') : undefined);
  if (typeof access !== 'string' && typeof refresh !== 'string') return res;
  const cookies = sessionCookies(access, refresh, request.url, origin);
  if (cookies.length === 0) return res;
  // Tokens move to HttpOnly cookies; the body the web app (and any
  // XSS in it) can read no longer carries them.
  const { access_token: _a, refresh_token: _r, ...rest } = data;
  // Social completion mirrors tokens inside `session` too; stripping
  // only the top level left the long refresh credential readable by
  // page JS, defeating the HttpOnly move.
  if (isRecord(rest.session)) {
    const { access_token: _sa, refresh_token: _sr, ...sessionRest } = rest.session;
    rest.session = sessionRest;
  }
  const headers = copyHeaders(res.headers, DROP_RESPONSE_HEADERS);
  headers.set('cache-control', 'no-store');
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return rewrapResponse(res, headers,
    JSON.stringify({ ...rest, token_type: 'cookie' }));
}

async function handleRequestRouted(request: Request, env: Env): Promise<Response> {
  try {
    const method = request.method.toUpperCase();
    const originRaw = headerGet(request, 'origin');
    const requestMethod = headerGet(request, 'access-control-request-method');
    const requestedHeadersRaw = headerGet(request, 'access-control-request-headers');
    if (method === 'OPTIONS' && originRaw && (requestMethod || requestedHeadersRaw)) {
      // A CORS preflight (browsers send access-control-request-method;
      // some clients send only the requested-headers list): plain
      // OPTIONS without either falls through to the route owners / 405
      // instead of a fake 204 or a blanket 403.
      const origin = allowedOrigin(request, env);
      const allowedMethods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
      const requestedHeaders = headerGet(request, 'access-control-request-headers');
      if (!origin || (requestMethod !== null && (requestMethod.length > 16
          || !allowedMethods.includes(requestMethod.toUpperCase())))
          || (requestedHeaders !== null && requestedHeaders.length > 2048)) {
        return withSecurityHeaders(request, env, errorJson(403, 'origin_not_allowed', 'origin_not_allowed'));
      }
      let allowHeaders = 'authorization, content-type';
      try {
        const computed: unknown = corsAllowHeaders(requestedHeaders);
        if (typeof computed === 'string' && computed.length <= 512
            && !BAD_TEXT.test(computed)) allowHeaders = computed;
      } catch { /* keep the safe default */ }
      const preflight = withSecurityHeaders(request, env, new Response(null, {
        status: 204,
        headers: { 'cache-control': 'no-store' },
      }));
      const headers = new Headers(preflight.headers);
      headers.set('access-control-allow-methods', allowedMethods.join(', '));
      // Intersect, never echo: arbitrary requested headers must not
      // be reflected back alongside allow-credentials.
      headers.set('access-control-allow-headers', allowHeaders);
      headers.set('access-control-max-age', '600');
      return rewrapResponse(preflight, headers, null);
    }
    const effective = await withCookieAuth(request, env);
    const inner = await handleRequestInner(effective, env);
    const sessioned = inner instanceof Response
      ? await withSessionCookies(request, inner) : inner;
    return withSecurityHeaders(request, env,
      sessioned instanceof Response ? sessioned : internalErrorResponse());
  } catch {
    return containedError(request, env, internalErrorResponse());
  }
}

async function handleRequestInner(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method.toUpperCase();

  // No-payments gate: every wallet/purchase/showcase/stake/
  // affiliate/paid-banner surface (and admin grants) is an explicit
  // 410 before any dispatcher, auth or rate-limit bucket sees it.
  // Earned referral coins pass through the exact allowlist.
  const gated = economyGate(pathname);
  if (gated) return gated;

  // Abuse-prone surfaces: per-isolate burst caps (see rate-limit.ts
  // for the honest scope). Durable caps in D1 remain the real quota.
  // Applied here, before EVERY dispatcher: the table used to run
  // after the early OTP/Telegram/session dispatches below, so any
  // cap naming those credential surfaces could never bind.
  const abuseCap = abuseRateLimitFor(method, pathname, env);
  if (abuseCap) {
    const limited = safeRateLimit(
      request, abuseCap.scope, abuseCap.limit, abuseCap.windowMs);
    if (limited) return limited;
  }

  // Backend root parity (GET/HEAD / and GET /api/): honest service
  // identity only, no-store so a pinned contract version never misleads.
  if (pathname === '/' || pathname === '/api/') {
    if (method !== 'GET' && method !== 'HEAD') {
      return methodNotAllowed(['GET', 'HEAD']);
    }
    const root = jsonNoStore(pathname === '/'
      ? { status: 'ok', service: 'shaary-workers', docs: '/docs/api' }
      : { app: 'shaary', status: 'ok', version: '1.0',
          client_contract_version: '2026.08.19.1' });
    return method === 'HEAD'
      ? rewrapResponse(root, new Headers(root.headers), null) : root;
  }

  if (pathname === '/health' || pathname === '/api/health') {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD']);
    const health = jsonNoStore(healthBody(new Date(), envString(env, 'BUILD_SHA', 64)));
    return method === 'HEAD'
      ? rewrapResponse(health, new Headers(health.headers), null) : health;
  }


  if (pathname === '/auth.md') {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD']);
    const md = '# Shaary authentication\n\n' +
      'Guest-first browsing; an account is required only to publish, ' +
      'contact a seller, comment, or reveal a seller number.\n\n' +
      '- Social: Google, Apple, Snapchat, X\n' +
      '- OTP: email or Telegram (one is enough; no SMS)\n' +
      '- Password: optional, never required\n' +
      '- Country isolation is strict: one country per request.\n';
    return new Response(method === 'HEAD' ? null : md, {
      status: 200,
      headers: { 'content-type': 'text/markdown; charset=utf-8',
        'cache-control': 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400' } });
  }
  if (pathname === '/.well-known/oauth-authorization-server' ||
      pathname === '/.well-known/openid-configuration' ||
      pathname === '/.well-known/oauth-protected-resource' ||
      pathname === '/.well-known/ai-catalog.json' ||
      pathname === '/.well-known/api-catalog') {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD']);
    let site = '';
    try {
      const rawSite = envString(env, 'PUBLIC_SITE_URL', 2048);
      const u = new URL(rawSite ?? '');
      if (u.protocol === 'https:' && !u.username && !u.password) site = u.origin;
    } catch { site = ''; } // malformed owner URL must not 500 discovery
    const cache = { 'cache-control': 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400' };
    let discovery: Response;
    // Matrix parity (2026-12-25): emit the backend discovery keys
    // (server.py _oauth_discovery_metadata /
    // _oauth_protected_resource_metadata / _ard_manifest /
    // _api_catalog_document) alongside the Workers-native keys.
    // Unconfigured site => honest null/relative values, never a
    // fabricated absolute origin (name/domain still deferred).
    const host = site ? new URL(site).host : '';
    const abs = (p: string) => (site ? site + p : p);
    if (pathname.endsWith('ai-catalog.json')) {
      const entry = (kind: string, displayName: string, type: string,
          path: string, representativeQueries: string[]) => ({
        id: host ? `urn:air:${host}:${kind}` : null,
        identifier: host ? `urn:air:${host}:${kind}` : null,
        displayName, type, url: abs(path), representativeQueries });
      discovery = json({ specVersion: '1.0',
        host: { displayName: 'Shaary',
          identifier: host ? `did:web:${host}` : null },
        entries: [
          entry('api:public-listings', 'Shaary public listings API',
            'application/linkset+json', '/.well-known/api-catalog',
            ['Search public used cars in Riyadh',
             'Find public property listings',
             'Browse marketplace categories']),
          entry('mcp:public-listings', 'Shaary read-only MCP tools',
            'application/mcp-server-card+json',
            '/.well-known/mcp/server-card.json',
            ['Find approved public listings',
             'Get details of a public listing',
             'Search Shaary inventory']),
          entry('skills:public-listing-search',
            'Public listing search agent skill', 'application/json',
            '/.well-known/agent-skills/index.json',
            ['Discover Shaary agent skills',
             'Use the public listing search skill']),
        ],
        name: 'shaary', ...(site ? { url: site } : {}), apis: [
          { name: 'public-listing-search', path: '/api/listings',
            auth: 'guest_browse_account_to_publish_or_contact' }] },
        200, cache);
    } else if (pathname.endsWith('api-catalog')) {
      const item = (path: string, title: string) =>
        ({ href: abs(path), title, type: 'application/json' });
      discovery = new Response(JSON.stringify({
        linkset: [{
          anchor: abs('/.well-known/api-catalog'),
          item: [
            item('/api/agent/search',
              'Agent search (read-only, ends in listing links)'),
            item('/api/listings', 'Public listing discovery'),
            item('/api/listings/{listing_id}', 'Public listing detail'),
            item('/api/meta/categories', 'Public categories'),
            item('/api/meta/countries', 'Supported marketplaces'),
          ],
          'service-desc': [{ href: abs('/openapi.json'),
            type: 'application/vnd.oai.openapi+json;version=3.1',
            title: 'Public OpenAPI description' }],
          'service-doc': [{ href: abs('/docs/api'),
            type: 'text/markdown',
            title: 'Public API documentation' }],
          status: [item('/api/health', 'Service health')],
        }],
        name: 'shaary', ...(site ? { url: site } : {}), apis: [
          { name: 'public-listing-search', path: '/api/listings',
            auth: 'guest_browse_account_to_publish_or_contact' }],
      }), { status: 200, headers: { ...cache,
        'content-type': 'application/linkset+json; charset=utf-8' } });
    } else if (pathname.endsWith('openid-configuration')) {
      // Legacy parity: not an OIDC provider, so discovery must 404
      // honestly instead of serving an OAuth stub that cannot complete.
      discovery = json({ error: 'openid_not_supported',
        notice: 'Shaary does not issue OIDC/OAuth grants; ' +
          'public discovery needs no credentials. See ' +
          '/.well-known/oauth-authorization-server and /auth.md.' },
        404, { 'cache-control': 'no-store' });
    } else if (pathname.endsWith('oauth-protected-resource')) {
      discovery = json({ resource: site ? `${site}/api/mcp` : null,
        resource_name: 'Shaary public listing discovery',
        resource_documentation: abs('/docs/api'),
        authorization_servers: [], bearer_methods_supported: [],
        scopes_supported: [] }, 200, cache);
    } else {
      discovery = json({ issuer: site || null, grant_types_supported: [],
        response_types_supported: [], scopes_supported: [],
        service_documentation: abs('/auth.md'),
        agent_auth: { registration_status: 'not_available',
          supported_identity_types: [], credential_types: [],
          notice: 'OAuth authorization grants are not issued by this ' +
            'deployment. Public MCP and public discovery APIs do not ' +
            'require credentials.' },
        registration_status: 'not_available',
        notice: 'OAuth authorization grants are not issued by this deployment.' }, 200, cache);
    }
    return method === 'HEAD'
      ? rewrapResponse(discovery, new Headers(discovery.headers), null)
      : discovery;
  }

  if (pathname === '/api/auth/providers') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    let flags: unknown;
    try { flags = providerFlags(env); } catch { return internalErrorResponse(); }
    if (!isRecord(flags)) return internalErrorResponse();
    // The public username comes from the planted Variable and/or
    // getMe derivation from the planted token (cached per isolate);
    // only the public username is exposed, the token never leaves
    // the Worker. telegram_otp additionally requires getMe to have
    // verified the token (identity.verified): a correct planted
    // username with a wrong/invalid token must read not-ready, not
    // ready -- and not username=null either (2026-12-28 live bug).
    let telegramUsername: string | null = null;
    let telegramVerified = false;
    try {
      const identity = await resolveTelegramBotIdentity(env);
      telegramUsername = normalizeTelegramBotUsername(identity?.username);
      telegramVerified = identity?.verified === true
        && telegramUsername !== null;
    } catch { telegramUsername = null; telegramVerified = false; }
    // Rebuilt from known keys only: a garbage flags object can never
    // smuggle extra fields (or secrets) into this public answer.
    return jsonNoStore({
      google: safeGet(flags, 'google') === true,
      apple: safeGet(flags, 'apple') === true,
      apple_native: safeGet(flags, 'apple_native') === true,
      x: safeGet(flags, 'x') === true,
      snapchat: safeGet(flags, 'snapchat') === true,
      email_otp: safeGet(flags, 'email_otp') === true,
      telegram_otp: telegramOtpReady(
        env, telegramVerified ? telegramUsername : null),
      telegram_bot_username: telegramUsername,
      password_optional: safeGet(flags, 'password_optional') === true,
      password: safeGet(flags, 'password') === true,
      password_auth: safeGet(flags, 'password_auth') === true,
      password_login: safeGet(flags, 'password_login') === true,
      password_register: safeGet(flags, 'password_register') === true,
      password_reset: safeGet(flags, 'password_reset') === true,
      email_verification: safeGet(flags, 'email_verification') === true,
      mfa_user: safeGet(flags, 'mfa_user') === true,
      sms_otp: false,
      whatsapp_otp: false,
      // Staging-only test sign-in (D1-c): true ONLY when the hard
      // environment guard + explicit enable + owner-planted staging
      // values all pass. Always false in production, so clients
      // never render the test form there.
      staging_test_login: stagingTestLoginEnabled(env),
    });
  }

  if (pathname === '/api/telegram/webhook') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return dispatchRequired(() => handleTelegramWebhook(request, env));
  }

  if (pathname === '/api/auth/telegram/start' ||
      pathname === '/api/auth/telegram/status') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return dispatchRequired(() => pathname.endsWith('/start')
      ? handleTelegramLoginStart(request, env)
      : handleTelegramLoginStatus(request, env));
  }

  if (pathname === '/api/auth/otp/request' || pathname === '/api/auth/otp/verify') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return dispatchRequired(() => pathname.endsWith('/request')
      ? handleOtpRequest(request, env)
      : handleOtpVerify(request, env));
  }

  // Staging-only test sign-in: the handler itself enforces the
  // hard ENVIRONMENT === 'staging' guard + explicit enable flag;
  // everywhere else (production included) it answers plain 404.
  if (pathname === '/api/auth/staging/login') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return dispatchRequired(() => handleStagingTestLogin(request, env));
  }

  // Session verify (Phase 5 gap): cheap, explicit validity probe for
  // clients/workers. Honest states only — valid / 401 invalid-or-none /
  // 501 when the signing key or DB is unconfigured (never fake-valid).
  if (pathname === '/api/auth/session/verify') {
    if (method !== 'GET' && method !== 'POST') return methodNotAllowed(['GET', 'POST']);
    const limited = safeRateLimit(request, 'session-verify', 60, 60_000);
    if (limited) return limited;
    const auth = await safeAuthenticate(request, env);
    if (auth.state === 'malformed') return internalErrorResponse();
    if (auth.state === 'unverifiable') {
      return notImplemented(1, 'session_verification');
    }
    if (auth.state !== 'valid') {
      return jsonNoStore({ valid: false, error: 'session_invalid' }, 401);
    }
    return jsonNoStore({
      valid: true,
      user_id: auth.claims.sub,
      country_code: auth.claims.country,
      role: auth.claims.role,
      session_id: auth.claims.sid,
      expires_at: auth.claims.exp !== null
        ? new Date(auth.claims.exp * 1000).toISOString() : null,
    });
  }

  const phase1 = await dispatch(() => handlePhase1Request(request, env));
  if (phase1) return phase1;

  // Phase 3 media (R2): owns /api/media/*, /api/cloudinary/signature,
  // /api/admin/media-cleanup/*, /api/og/listing/*; returns null for
  // short-videos/image-search/meta/search-log (group C keeps them).
  const mediaResponse = await dispatch(() => handleMediaRoute(request, env, url));
  if (mediaResponse !== null) return mediaResponse;

  // Phase 4 (114/114 contract routes) before listings: chat/auctions/
  // calls (44), offers/viewings/deals (36, single owner of
  // follower-offer/offer-to-interested/deal-confirmation/deal-receipt),
  // trade (31, single owner of inspection-template + bundle-preset x2),
  // assist (AI only, 3). Per-listing sub-resources listings does not know.
  const phase4Response = await dispatch(() => handlePhase4Route(request, env, url));
  if (phase4Response !== null) return phase4Response;

  const offersResponse = await dispatch(() => handlePhase4OffersRoute(request, env, url));
  if (offersResponse !== null) return offersResponse;

  const tradeResponse = await dispatch(() => handlePhase4TradeRoute(request, env, url));
  if (tradeResponse !== null) return tradeResponse;

  const assistResponse = await dispatch(() => handlePhase4AssistRoute(request, env, url));
  if (assistResponse !== null) return assistResponse;

  // Phase 5: earned referral coins + analytics (wallet/missions/
  // ads stay behind the 410 gate above),
  // trust/fraud/reports/support/waitlist, and
  // admin/cron/meta. Each returns null outside its routes; already-owned
  // meta/blocks/car-report paths fall through to their earlier owners.
  const phase5Coins = await dispatch(() => handlePhase5CoinsRoute(request, env, url));
  if (phase5Coins !== null) return phase5Coins;
  const phase5Trust = await dispatch(() => handlePhase5TrustRoute(request, env, url));
  if (phase5Trust !== null) return phase5Trust;
  const phase5Admin = await dispatch(() => handlePhase5AdminRoute(request, env, url));
  if (phase5Admin !== null) return phase5Admin;

  // Phase 6 notifications (30 plan routes): inbox/mutes/preferences/push,
  // admin broadcast/schedule/templates, cron daily digest.
  const phase6 = await dispatch(() => handlePhase6Route(request, env, url));
  if (phase6 !== null) return phase6;

  // Phase 7 SEO/snapshots/cache (76 routes; 70 owned here, the 6
  // Phase-2-owned return null). After Phase 6, before listings so the
  // HTML /listing/{ref} page cannot be swallowed by API listing routes.
  const phase7 = await dispatch(() => handlePhase7Route(request, env, url));
  if (phase7 !== null) return phase7;

  // Gap routes (2026-12-22 re-audit): users/me update, price-alerts,
  // watches, licence/trust/verification/seriousness, risk-preview,
  // notification settings, locations admin. Before listings so
  // /api/listings/risk-preview is never read as a listing id.
  const gapResponse = await dispatch(() => handleGapRoute(request, env, url));
  if (gapResponse !== null) return gapResponse;

  // S15 (recent/folders/compare) before listings+engagement so
  // /api/listings/recent is the real per-user history, never the
  // old public-browse alias, and folders are not read as listing ids.
  const s15Response = await dispatch(() => handleS15Route(request, env, url));
  if (s15Response !== null) return s15Response;

  // S32b free entities / giveaway section / meetup checklist before
  // listings so /api/listings/{id}/giveaway/claim and
  // /api/listings/{id}/meetup-checklist are never read as generic
  // listing sub-resources.
  const s32bResponse = await dispatch(() => handleS32bRoute(request, env, url));
  if (s32bResponse !== null) return s32bResponse;

  const listingsResponse = await dispatch(() => handleListingsRoute(request, env, url));
  if (listingsResponse !== null) return listingsResponse;

  // Social before engagement: engagement 405s PUT/PATCH on
  // /api/listing-comments/{id}, which social owns (comment edit).
  const socialResponse = await dispatch(() => handleSocialRoute(request, env, url));
  if (socialResponse !== null) return socialResponse;

  const engagementResponse = await dispatch(() => handleEngagementRoute(request, env, url));
  if (engagementResponse !== null) return engagementResponse;
  const discoveryResponse = await dispatch(() => handleDiscoveryRoute(request, env, url));
  if (discoveryResponse !== null) return discoveryResponse;

  const jobsResponse = await dispatch(() => handleJobsRoute(request, env, url));
  if (jobsResponse !== null) return jobsResponse;

  // Phase 2 remainder, in group order. No dispatcher swallows another's
  // routes: listings keeps trending/quality-score/reconfirm-due/
  // short-videos in RESERVED_SEGMENTS and returns null for them, the
  // listing sub-resource names are disjoint across listings/engagement/
  // discovery/jobs/group B, A owns /api/users/me/{cars,listing-drafts,
  // possession-renewals,price-drop-schedules,search-event,storefront,
  // vacation} (jobs owns employer/resume/job-*), B owns the per-listing
  // price-drop-schedule while A owns the per-user list, and C's
  // /api/cars/{id}/report is distinct from A's /api/users/me/cars.
  // Engagement (above) passes DELETE listing-questions/{id}/answer
  // through to group C instead of 405ing it.
  const groupAResponse = await dispatch(() => handleGroupARoute(request, env, url));
  if (groupAResponse !== null) return groupAResponse;

  const groupBResponse = await dispatch(() => handleGroupBRoute(request, env, url));
  if (groupBResponse !== null) return groupBResponse;

  const groupCResponse = await dispatch(() => handleGroupCRoute(request, env, url));
  if (groupCResponse !== null) return groupCResponse;

  // S20 seller leads/conversion/quality/team/bulk-renew/store slug.
  const s20Response = await dispatch(() => handleS20Route(request, env, url));
  if (s20Response !== null) return s20Response;

  // S32c buying agent + free sector depth (U-084/U-085): deterministic
  // Arabic rules, guest-usable, draft-only messages, SA real estate
  // stays regulated-blocked inside the sector panel.
  const buyingAgentResponse = await dispatch(
    () => handleBuyingAgentRoute(request, env, url));
  if (buyingAgentResponse !== null) return buyingAgentResponse;

  // Guest-first gate: protected actions without a session get a machine-
  // readable 401 the client turns into a sign-in sheet + return-to-action.
  let gate: unknown;
  try { gate = classifyGuestGate(method, pathname); }
  catch { return internalErrorResponse(); }
  if (!isRecord(gate)
      || (safeGet(gate, 'access') !== 'auth' && safeGet(gate, 'access') !== 'guest')) {
    return internalErrorResponse();
  }
  if (safeGet(gate, 'access') === 'auth') {
    const action = safeGet(gate, 'action');
    if (typeof action !== 'string' || !/^[a-z][a-z_]{0,63}$/.test(action)) {
      return internalErrorResponse();
    }
    const auth = await safeAuthenticate(request, env);
    if (auth.state === 'malformed') return internalErrorResponse();
    if (auth.state === 'none' || auth.state === 'invalid') {
      return jsonNoStore(authRequiredBody(action, pathname), 401);
    }
    if (auth.state === 'unverifiable') {
      // Bearer present but no signing key configured: do not fake-verify.
      return errorJson(503, 'provider_not_configured', 'provider_not_configured');
    }
    // Authenticated, but the route itself lands in a later phase slice.
    return notImplemented(1, 'route_not_migrated');
  }

  if (pathname.startsWith('/api/')) {
    const path = pathname.length <= 2048 && !BAD_TEXT.test(pathname)
      ? pathname : '';
    return errorJson(404, 'not_found', 'not_found', { path });
  }
  return notFound(pathname);
}

const COUNTRY_DB_KEYS = ['DB_SA', 'DB_AE', 'DB_KW', 'DB_QA', 'DB_BH', 'DB_OM', 'DB_EG'] as const;
// wrangler.toml triggers, plus '' for a direct/manual full pass. Any
// other cron value is malformed and runs nothing (fail closed, never a
// surprise full cleanup from a garbage controller).
const KNOWN_CRONS = new Set(['', '* * * * *', '0 * * * *', '0 3 * * *']);

function isDb(v: unknown): v is D1Database {
  return typeof v === 'object' && v !== null
    && typeof safeGet(v, 'prepare') === 'function';
}
function envWithDb(env: Env, db: D1Database): Env {
  try { return { ...env, DB: db }; } catch {
    const copy: Record<string, unknown> = {};
    try {
      for (const key of Object.keys(env).slice(0, 256)) {
        const value = safeGet(env, key);
        if (value !== undefined) copy[key] = value;
      }
    } catch { /* keep whatever copied cleanly */ }
    copy.DB = db;
    return copy as unknown as Env;
  }
}
function logCron(fields: Record<string, unknown>): void {
  try { console.error(JSON.stringify(fields)); } catch { /* logging is best-effort */ }
}

async function cleanupDb(
  env: Env, db: D1Database, now: number,
  opts: { retention?: boolean | 'hourly' } = {},
): Promise<void> {
  const day = 24 * 60 * 60 * 1000;
  // Periodic listing expiry: flip active-but-past-24h rows in bounded
  // batches and ping IndexNow per country so expired canonical URLs
  // leave Bing/Yandex instead of staying indexed stale. A row renewed
  // between select and update is guarded by the status/expiry
  // predicate; pinging a still-live URL is a harmless recrawl.
  try {
    for (let batch = 0; batch < 20; batch += 1) {
      const rowsRes: unknown = await db.prepare(
        "SELECT id, slug, country_code FROM listings WHERE status = 'active' " +
        'AND expires_at IS NOT NULL AND expires_at <= ? LIMIT 500',
      ).bind(now).all();
      const rows = isRecord(rowsRes) && Array.isArray(rowsRes.results)
        ? rowsRes.results.filter(isRecord) : [];
      if (!rows.length) break;
      const ids = rows.map((r) => safeGet(r, 'id'))
        .filter((v): v is string => typeof v === 'string' && v.length > 0);
      if (!ids.length) break;
      // json_each: a 500-row expiry batch bound 502 parameters >
      // D1 cap, so the sweep died whenever >98 listings expired.
      await db.prepare(
        "UPDATE listings SET status = 'expired', version = version + 1, " +
        'updated_at = ? WHERE id IN (SELECT value FROM json_each(?)) ' +
        "AND status = 'active' " +
        'AND expires_at IS NOT NULL AND expires_at <= ?',
      ).bind(now, JSON.stringify(ids), now).run();
      const byCountry = new Map<string, Array<{ slug?: unknown; id?: unknown }>>();
      for (const r of rows) {
        const cc = safeGet(r, 'country_code');
        if (typeof cc !== 'string') continue;
        const list = byCountry.get(cc) ?? [];
        list.push({ slug: safeGet(r, 'slug'), id: safeGet(r, 'id') });
        byCountry.set(cc, list);
      }
      for (const [cc, list] of byCountry) {
        await submitListingsIndexNowBulk(env, db, cc, list)
          .catch(() => undefined);
      }
      if (rows.length < 500) break;
    }
  } catch {
    logCron({ event: 'cron.expiry_sweep_failed' });
  }
  // Retention deletes with day-to-month age windows are daily
  // work: running ~35 bounded DELETE probes 25x/day bought
  // nothing (a row aging out at 10:00 is indistinguishable from
  // one deleted at 03:00). The hourly tick keeps only the
  // short-window security/privacy deletes (call SDP/ICE 1h,
  // expired MFA/replay/state nonces) and earned-upgrade expiry,
  // whose windows are hours, not days.
  if (opts.retention === false) return;
  const statements: Array<[string, unknown[]]> = [
    ['DELETE FROM otp_challenges WHERE id IN (SELECT id FROM otp_challenges WHERE expires_at < ? LIMIT 500)', [now - day]],
    ['DELETE FROM sessions WHERE id IN (SELECT id FROM sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?) LIMIT 500)', [now, now - 30 * day]],
    ['DELETE FROM mfa_challenges WHERE jti_hash IN (SELECT jti_hash FROM mfa_challenges WHERE expires_at < ? LIMIT 500)', [now]],
    // Auth-token / push retention (Lane A audit 2026-12-29): consumed
    // or expired reset/verify tokens, revoked push subscriptions and
    // old delivery rows otherwise accumulate forever. Windows keep
    // 30d of token forensics, 90d of revoked-device history and 180d
    // of delivery history (chat-push dedupe only ever reads recent
    // rows); live tokens/subscriptions are never touched.
    ['DELETE FROM auth_tokens WHERE id IN (SELECT id FROM auth_tokens WHERE expires_at < ? OR (consumed_at IS NOT NULL AND consumed_at < ?) LIMIT 500)', [now - 30 * day, now - 30 * day]],
    ['DELETE FROM push_subscriptions WHERE id IN (SELECT id FROM push_subscriptions WHERE revoked_at IS NOT NULL AND revoked_at < ? LIMIT 500)', [now - 90 * day]],
    ['DELETE FROM notification_deliveries WHERE id IN (SELECT id FROM notification_deliveries WHERE created_at < ? LIMIT 1000)', [now - 180 * day]],
    // S12 call-signal privacy: SDP/ICE payloads carry IP addresses
    // and are only needed while a call can still be recovered.
    // Delete signals of terminal calls 1h after they ended, and any
    // signal older than 24h regardless (ringing rows sweep to missed
    // at 45s; accepted rows stale-end at 12h, so 24h never cuts a
    // live call's recovery window). Bounded batches like the rest.
    ['DELETE FROM call_signals WHERE id IN (SELECT cs.id FROM call_signals cs JOIN calls c ON c.id = cs.call_id WHERE (c.state IN (\'rejected\', \'missed\', \'cancelled\', \'ended\', \'failed\') AND COALESCE(c.ended_at, cs.created_at) < ?) OR cs.created_at < ? LIMIT 1000)', [now - 3600_000, now - day]],
    ['DELETE FROM telegram_login_nonces WHERE id IN (SELECT id FROM telegram_login_nonces WHERE expires_at < ? LIMIT 500)', [now - day]],
    ['DELETE FROM native_token_replays WHERE token_hash IN (SELECT token_hash FROM native_token_replays WHERE expires_at < ? LIMIT 500)', [now]],
    ['DELETE FROM oauth_state_nonces WHERE nonce_hash IN (SELECT nonce_hash FROM oauth_state_nonces WHERE expires_at < ? LIMIT 500)', [now]],
    ['DELETE FROM apple_native_replays WHERE token_hash IN (SELECT token_hash FROM apple_native_replays WHERE expires_at < ? LIMIT 500)', [now]],
    ['DELETE FROM listing_counter_events WHERE id IN (SELECT id FROM listing_counter_events WHERE created_at < ? LIMIT 1000)', [now - 90 * day]],
    ['DELETE FROM search_events WHERE id IN (SELECT id FROM search_events WHERE created_at < ? LIMIT 1000)', [now - 90 * day]],
    // Seller-demand retention (migration 0032; D1 has no TTL index):
    // events 14 days (2x the 7-day aggregation window), cooldown
    // rows 30 days (10x the 3-day cooldown).
    ['DELETE FROM demand_events WHERE id IN (SELECT id FROM demand_events WHERE created_at < ? LIMIT 1000)', [now - 14 * day]],
    ['DELETE FROM demand_signal_sent WHERE (user_id, signal_key) IN (SELECT user_id, signal_key FROM demand_signal_sent WHERE created_at < ? LIMIT 1000)', [now - 30 * day]],
    // Guest-write ledger retention (lane B audit 2026-12-29): these
    // tables are insertable without an account (analytics batch, ad
    // impression/click, referral opens) or by auth attempts
    // (auth_rate_events) and had NO retention, so they grew forever
    // and every admin aggregate scanned more history. Windows are
    // >=2x the longest reader lookback: admin analytics/funnel clamp
    // days to 90, auth rate windows are <=1h (metrics read 1h), ad /
    // referral dedupe replay after 180d only re-counts a long-expired
    // campaign/open. IndexNow: only submitted rows age out (90d);
    // queued/failed/unconfigured stay for the drain. Visitor events
    // mirror analytics (admin lookback <=90d).
    ['DELETE FROM analytics_events WHERE id IN (SELECT id FROM analytics_events WHERE created_at < ? LIMIT 1000)', [now - 180 * day]],
    ['DELETE FROM phase5_visitor_events WHERE id IN (SELECT id FROM phase5_visitor_events WHERE created_at < ? LIMIT 1000)', [now - 180 * day]],
    ['DELETE FROM auth_rate_events WHERE id IN (SELECT id FROM auth_rate_events WHERE created_at < ? LIMIT 1000)', [now - 7 * day]],
    ['DELETE FROM ad_events WHERE rowid IN (SELECT rowid FROM ad_events WHERE created_at < ? LIMIT 1000)', [now - 180 * day]],
    ['DELETE FROM referral_opens WHERE id IN (SELECT id FROM referral_opens WHERE created_at < ? LIMIT 1000)', [now - 180 * day]],
    ["DELETE FROM indexnow_submissions WHERE id IN (SELECT id FROM indexnow_submissions WHERE status = 'submitted' AND COALESCE(submitted_at, created_at) < ? LIMIT 1000)", [now - 90 * day]],
    // Remaining append-only ledgers/caches (backend/db/security lane
    // 2026-12-29): every reader is time-bounded, yet none had
    // retention, so they grew forever. Windows are >=2x the longest
    // reader lookback: contact reveals feed the 1h reveal cap and
    // seller analytics (days clamp <=90) and are also a privacy
    // ledger (who revealed whose phone), so 180d; share opens are a
    // guest-insertable dedupe ledger with no reader (a replay after
    // 180d only re-counts a long-dead share; the share link row
    // itself is never aged out); seller events feed the same <=90d
    // analytics; ai usage feeds the admin report (days <=90);
    // translation cache rows otherwise stay stale forever (a miss
    // after 180d simply re-translates, or honestly 501s with no
    // provider, exactly like a never-cached text). Haggle events
    // feed only the 7d counter cap and possession challenges only
    // the 1d daily limit, so 90d is >12x their readers. Migration
    // 0050 adds created_at indexes so each sweep is an index range,
    // not a table scan (same pattern as idx_search_events_created).
    ['DELETE FROM listing_contact_reveals WHERE id IN (SELECT id FROM listing_contact_reveals WHERE created_at < ? LIMIT 1000)', [now - 180 * day]],
    ['DELETE FROM share_opens WHERE id IN (SELECT id FROM share_opens WHERE opened_at < ? LIMIT 1000)', [now - 180 * day]],
    ['DELETE FROM seller_events WHERE id IN (SELECT id FROM seller_events WHERE created_at < ? LIMIT 1000)', [now - 180 * day]],
    ['DELETE FROM listing_impressions WHERE id IN (SELECT id FROM listing_impressions WHERE created_at < ? LIMIT 1000)', [now - 180 * day]],
    ['DELETE FROM listing_impression_daily WHERE (country_code, listing_id, day) IN (SELECT country_code, listing_id, day FROM listing_impression_daily WHERE day < ? LIMIT 1000)', [new Date(now - 180 * day).toISOString().slice(0, 10)]],
    ['DELETE FROM ai_usage_events WHERE id IN (SELECT id FROM ai_usage_events WHERE created_at < ? LIMIT 1000)', [now - 180 * day]],
    ['DELETE FROM translation_cache WHERE cache_key IN (SELECT cache_key FROM translation_cache WHERE created_at < ? LIMIT 1000)', [now - 180 * day]],
    ['DELETE FROM haggle_events WHERE id IN (SELECT id FROM haggle_events WHERE created_at < ? LIMIT 1000)', [now - 90 * day]],
    ['DELETE FROM possession_challenges WHERE id IN (SELECT id FROM possession_challenges WHERE created_at < ? LIMIT 1000)', [now - 90 * day]],
    // Earned-upgrade expiry: clear elapsed upgrades and any legacy
    // boost/showcase marker in bounded batches. A live upgrade
    // (boost_kind set, boosted_until in the future) is never touched.
    // UNION of three partial-index probes (0085): the OR shape
    // full-scanned listings every hour. Each arm ranges only the
    // currently-boosted rows; semantics identical (same three
    // conditions, same 500 batch, loop above drains the rest).
    ['UPDATE listings SET boost_rank = 0, boosted_until = NULL, showcase_until = NULL, boost_kind = NULL, boost_product_id = NULL, boost_strength = 0 WHERE id IN (SELECT id FROM listings WHERE showcase_until IS NOT NULL UNION SELECT id FROM listings WHERE boosted_until IS NOT NULL AND (boost_kind IS NULL OR boosted_until <= ?) UNION SELECT id FROM listings WHERE boost_rank = 1 AND (boosted_until IS NULL OR boosted_until <= ?) LIMIT 500)', [now, now]],
    // Ledgers with no retention at all (usage audit 2027-01-02):
    // search_term_votes only dedupes within its UTC day (a vote
    // older than 7 days can never block a recount -- the day is
    // part of the PK); monitoring_snapshots appends a row per
    // country per snapshot run and only the latest + admin
    // history read it (90d is ample); processed outbox rows are
    // never re-read (pending-only readers) after 30d.
    ['DELETE FROM search_term_votes WHERE (identity_hash, country_code, q_norm, day) IN (SELECT identity_hash, country_code, q_norm, day FROM search_term_votes WHERE day < ? LIMIT 1000)', [new Date(now - 7 * day).toISOString().slice(0, 10)]],
    ['DELETE FROM monitoring_snapshots WHERE id IN (SELECT id FROM monitoring_snapshots WHERE checked_at < ? LIMIT 1000)', [now - 90 * day]],
    ['DELETE FROM outbox WHERE id IN (SELECT id FROM outbox WHERE processed_at IS NOT NULL AND processed_at < ? LIMIT 1000)', [now - 30 * day]],
  ];
  const HOURLY_RETENTION = /FROM (call_signals|mfa_challenges|native_token_replays|oauth_state_nonces|apple_native_replays) |^UPDATE listings SET boost_rank/;
  const due = opts.retention === 'hourly'
    ? statements.filter(([sql]) => HOURLY_RETENTION.test(sql))
    : statements;
  for (const [sql, binds] of due) {
    try {
      // Bounded batches; a missing table in a partial deploy must not
      // abort the rest of the retention pass.
      for (let i = 0; i < 20; i += 1) {
        const stmt: unknown = db.prepare(sql);
        if (!isRecord(stmt) && typeof stmt !== 'object') throw new Error('stmt');
        const bindFn = safeGet(stmt, 'bind');
        if (typeof bindFn !== 'function') throw new Error('stmt');
        const bound: unknown = (bindFn as (...a: unknown[]) => unknown)
          .call(stmt, ...binds);
        const runFn = safeGet(bound, 'run');
        if (typeof runFn !== 'function') throw new Error('stmt');
        const res: unknown = await (runFn as () => Promise<unknown>).call(bound);
        const changes = isRecord(res) && isRecord(safeGet(res, 'meta'))
          ? safeGet(safeGet(res, 'meta'), 'changes') : undefined;
        // A garbage changes value stops this statement: looping on it
        // would re-run the same delete 20 times on a fake signal.
        if (typeof changes !== 'number' || !Number.isSafeInteger(changes)
            || changes < 0) {
          logCron({ event: 'cron.cleanup_malformed_result', sql: sql.slice(0, 80) });
          break;
        }
        if (changes === 0) break;
      }
    } catch {
      // Partial deploy (table unmigrated) must not abort the pass, but it
      // must be visible in logs — silent cron failure hid real breakage.
      // Generic code only: raw DB error text can carry binding secrets.
      logCron({ event: 'cron.cleanup_failed', sql: sql.slice(0, 80) });
    }
  }
}

// Seller-demand sweep (migration 0032, backend demand_dispatch.py
// parity): aggregate the last DEMAND_WINDOW_DAYS of demand_events
// (>=5 distinct searchers, country-isolated), notify category
// followers in the signal's own country through notifyUser
// (template seller_demand), honouring the persisted cooldown.
// Bounded per DB; a partial deploy without 0032 logs and skips.
async function runDemandSweep(
  env: Env, db: D1Database, now: number,
): Promise<void> {
  const since = now - DEMAND_WINDOW_DAYS * 86_400_000;
  const eventsRes: unknown = await db.prepare(
    'SELECT country_code, category, city, term, searcher_hash, ' +
    'created_at FROM demand_events WHERE created_at >= ? ' +
    'ORDER BY created_at DESC LIMIT 20000',
  ).bind(since).all();
  const events = isRecord(eventsRes) && Array.isArray(eventsRes.results)
    ? eventsRes.results : [];
  const signals = aggregateDemandSignals(events, now);
  if (!signals.length) return;
  const wanted = new Set(signals.map((x) => `${x.country_code}|${x.category}`));
  const slugs = [...new Set(signals.map((x) => x.category))];
  const followsRes: unknown = await db.prepare(
    'SELECT f.follower_id, f.country_code, c.slug AS category ' +
    'FROM follows f JOIN categories c ON c.id = f.target_id ' +
    "AND c.country_code = f.country_code WHERE f.target_type = 'category' " +
    'AND c.slug IN (SELECT value FROM json_each(?)) LIMIT 5000',
  ).bind(JSON.stringify(slugs)).all();
  const follows = isRecord(followsRes) && Array.isArray(followsRes.results)
    ? followsRes.results : [];
  const bySeller = new Map<string, { country: string; categories: Set<string> }>();
  for (const row of follows) {
    if (!isRecord(row)) continue;
    const uid = safeGet(row, 'follower_id');
    const cc = safeGet(row, 'country_code');
    const cat = safeGet(row, 'category');
    if (typeof uid !== 'string' || typeof cc !== 'string' ||
        typeof cat !== 'string' || !wanted.has(`${cc}|${cat}`)) continue;
    const entry = bySeller.get(uid) ?? { country: cc, categories: new Set() };
    if (entry.country === cc) entry.categories.add(cat);
    bySeller.set(uid, entry);
  }
  let sent = 0;
  for (const uid of [...bySeller.keys()].sort()) {
    if (sent >= 200) break;
    const info = bySeller.get(uid)!;
    const sentRes: unknown = await db.prepare(
      'SELECT signal_key, created_at FROM demand_signal_sent ' +
      'WHERE user_id = ? LIMIT 200',
    ).bind(uid).all();
    const lastSent = new Map<string, number>();
    const sentRows = isRecord(sentRes) && Array.isArray(sentRes.results)
      ? sentRes.results : [];
    for (const row of sentRows) {
      if (!isRecord(row)) continue;
      const key = safeGet(row, 'signal_key');
      const ts = safeGet(row, 'created_at');
      if (typeof key === 'string' && typeof ts === 'number') {
        lastSent.set(key, ts);
      }
    }
    const items = sellerDemandDigest(
      signals, info.country, [...info.categories], lastSent, now);
    for (const item of items) {
      const result = await notifyUser(env, db, {
        userId: uid, country: info.country, kind: 'seller_demand',
        category: 'digest',
        params: {
          term: item.term, count: item.distinct_searchers,
          category: item.category,
        },
        deepLink: item.cta_path,
        dedupeKey: `seller_demand:${uid}:${item.key}:` +
          `${Math.floor(now / (3 * 86_400_000))}`,
      });
      if (result.status !== 'sent' && result.status !== 'duplicate') continue;
      await db.prepare(
        'INSERT INTO demand_signal_sent (user_id, signal_key, ' +
        'country_code, created_at) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(user_id, signal_key) DO UPDATE SET ' +
        'country_code = excluded.country_code, ' +
        'created_at = excluded.created_at',
      ).bind(uid, item.key, info.country, now).run();
      sent += 1;
    }
  }
  if (sent) logCron({ event: 'cron.demand_sent', sent });
}

export interface ScheduledSummary {
  cron: string;
  minute_tick: boolean;
  dbs: number;
  errors: string[];
  phase5_errors: string[];
  phase6_errors: string[];
  phase7: unknown;
  // Operational alert outcome for this tick (monitoring-alerts.mjs):
  // a log-safe status token only (healthy/sent/not_configured/...),
  // never an address, DSN or secret.
  monitoring_alert: string;
  // Account hard-delete sweep totals for this tick (counts only).
  erasures: { due: number; erased: number; failed: number };
  // Real D1 meta counters for this tick (rows SCANNED, the billed
  // unit; first()/raw() carry no meta and count as unmetered).
  // Added 2027-01-01 after the free-tier 5M rows/day allowance was
  // exhausted with no instrumentation anywhere in the codebase.
  d1: { statements: number; rows_read: number; rows_written: number; unmetered: number };
}

export async function handleScheduled(
  env: Env, cron = '',
): Promise<ScheduledSummary> {
  const started = Date.now();
  const now = started;
  const safe = safeEnv(env);
  const summary: ScheduledSummary = {
    cron: typeof cron === 'string' && KNOWN_CRONS.has(cron) ? cron : '',
    minute_tick: cron === '* * * * *', dbs: 0, errors: [],
    phase5_errors: [], phase6_errors: [], phase7: null,
    monitoring_alert: 'not_evaluated',
    erasures: { due: 0, erased: 0, failed: 0 },
    d1: { statements: 0, rows_read: 0, rows_written: 0, unmetered: 0 },
  };
  const d1Meter = createD1Meter();
  if (typeof cron !== 'string' || !KNOWN_CRONS.has(cron)) {
    summary.errors.push('unknown_cron');
    // A misconfigured cron trigger is an operational failure too:
    // alert through the same deduped path (never throws).
    try {
      const alert = await dispatchMonitoringAlert(safe, summary);
      summary.monitoring_alert = alert.status;
    } catch { summary.monitoring_alert = 'send_failed'; }
    try {
      console.log(JSON.stringify({
        event: 'cron.completed', ...summary,
        duration_ms: Date.now() - started,
      }));
    } catch { /* summary is sanitized; logging stays best-effort */ }
    return summary;
  }
  // 1-minute tick (Phase 6): drain ONE bounded broadcast/digest chunk
  // budget + quiet-deferred pushes per DB only. Cleanup/Phase 5/digest
  // enqueue stay on the hourly/daily ticks so the minute tick stays
  // inside free-tier invocation budgets.
  const minuteTick = summary.minute_tick;
  // Cadence tiers (usage audit 2027-01-02): previously the daily
  // 03:00 tick repeated the ENTIRE hourly set in the same minute
  // as the 03:00 hourly tick, and day-scale work (retention
  // deletes, demand/price-drop digests, snapshot regeneration,
  // monitoring counts, coin clawback/expiry scans) ran 25x/day.
  // Each job now runs in exactly one tier: minute = chat/call/
  // broadcast drain; hourly = time-sensitive expiry/alerts;
  // daily = day-scale sweeps; '' (manual full pass) = everything.
  const tier = minuteTick ? 'minute'
    : cron === '0 * * * *' ? 'hourly'
    : cron === '0 3 * * *' ? 'daily' : 'full';
  const hourlyWork = tier === 'hourly' || tier === 'full';
  const dailyWork = tier === 'daily' || tier === 'full';
  // Hourly: (re)register the Telegram webhook from the planted
  // token+secret so the owner never calls setWebhook by hand --
  // replanting TELEGRAM_BOT_TOKEN is then the only owner step, and
  // a rotated token/secret self-heals within the hour. Best-effort:
  // failure (e.g. token not yet replanted) never breaks the tick,
  // and nothing secret is logged.
  if (cron === '0 * * * *') {
    try {
      const registered = await ensureTelegramWebhook(safe);
      logCron({ event: registered
        ? 'telegram.webhook_registered' : 'telegram.webhook_not_registered' });
    } catch { logCron({ event: 'telegram.webhook_not_registered' }); }
  }
  const seen = new Set<D1Database>();
  const dbs: D1Database[] = [];
  // Meter every distinct binding once; the same wrapped object is
  // what sweeps and (via meteredEnv) phase 7 receive, so the tick
  // summary carries real rows_read instead of a modelled guess.
  const wrappedByKey = new Map<string, D1Database>();
  const wrappedByDb = new Map<D1Database, D1Database>();
  for (const key of ['DB', ...COUNTRY_DB_KEYS]) {
    const db = safeGet(safe, key);
    if (db === undefined || db === null) continue;
    if (!isDb(db)) { summary.errors.push(`db_malformed:${key}`); continue; }
    let wrapped = wrappedByDb.get(db);
    if (!wrapped) {
      wrapped = wrapD1(db, d1Meter);
      wrappedByDb.set(db, wrapped);
    }
    wrappedByKey.set(key, wrapped);
    dbs.push(wrapped);
  }
  const meteredEnv = ((): Env => {
    try {
      const copy: Record<string, unknown> = { ...safe };
      for (const [key, wrapped] of wrappedByKey) copy[key] = wrapped;
      return copy as unknown as Env;
    } catch { return safe; }
  })();
  for (const db of dbs) {
    if (seen.has(db)) continue;
    seen.add(db);
    summary.dbs += 1;
    if (!minuteTick) {
      await cleanupDb(envWithDb(meteredEnv, db), db, now,
        { retention: dailyWork ? true : 'hourly' });
      if (dailyWork) try {
        await runDemandSweep(envWithDb(meteredEnv, db), db, now);
      } catch {
        logCron({ event: 'cron.demand_failed' });
      }
      // Scheduled price drops (2026-12-29 lane B): execute due
      // seller schedules + notify favoriters BEFORE the digest, so
      // a repricing wave is summarised in the same tick. Hourly,
      // bounded 200 schedules per DB inside the sweep.
      if (hourlyWork) try {
        const dropped = await runPriceDropSweep(
          db, (i) => notifyUser(envWithDb(meteredEnv, db), db, i), now);
        if (dropped.due) {
          logCron({ event: 'cron.price_drop_sweep', ...dropped });
        }
      } catch {
        logCron({ event: 'cron.price_drop_sweep_failed' });
      }
      // Account hard-delete finalization (2026-12-29 lane B):
      // erase soft-deleted accounts whose 48h admin-review window
      // has passed. Hourly/daily only, bounded 20 per DB inside
      // the sweep; pre-0049 D1 reports erasure_not_ready and the
      // tick continues. Media bytes are deleted before the DB
      // batch inside eraseAccount (fail-closed without MEDIA).
      if (hourlyWork) try {
        const bucket = safeGet(safe, 'MEDIA');
        const swept = await runAccountErasureSweep(
          db, bucket && typeof bucket === 'object' ? bucket : null, now);
        summary.erasures.due += swept.due;
        summary.erasures.erased += swept.erased;
        summary.erasures.failed += swept.failed;
        if (swept.due || swept.error) {
          logCron({ event: 'cron.account_erasure_sweep', ...swept });
        }
      } catch {
        summary.erasures.failed += 1;
        logCron({ event: 'cron.account_erasure_sweep_failed' });
      }
      // Price-drop digest (migration 0033): hourly only, per DB.
      // runPriceDropDigest is fail-soft internally; this guard keeps
      // any unexpected throw from breaking the rest of the tick.
      if (dailyWork) try {
        await runPriceDropDigest(
          db, (i) => notifyUser(envWithDb(meteredEnv, db), db, i), now);
      } catch {
        logCron({ event: 'cron.price_drop_digest_failed' });
      }
      // Saved-search sweep fallback (0037/0038): hourly, bounded
      // 48h/200 per DB inside the sweep; pre-0037 D1 reports zeros.
      if (hourlyWork) try {
        const swept = await sweepSavedSearchAlerts(
          envWithDb(meteredEnv, db), db, now);
        if (swept.listings) {
          logCron({ event: 'cron.saved_search_sweep', ...swept });
        }
      } catch {
        logCron({ event: 'cron.saved_search_sweep_failed' });
      }
      // S15 alert queue drain (0060): buy-match/follow/saved-search
      // overflow stays pending until sent -- hourly, bounded rounds
      // inside the sweep; pre-0060 D1 reports zeros.
      if (hourlyWork) try {
        const s15Swept = await sweepS15AlertQueue(envWithDb(meteredEnv, db), db);
        if (s15Swept.sent || s15Swept.skipped || s15Swept.pending) {
          logCron({ event: 'cron.s15_alert_sweep', ...s15Swept });
        }
      } catch {
        logCron({ event: 'cron.s15_alert_sweep_failed' });
      }
      // S17 listing retention (0062): expired listings archive
      // after 90 days; deleted listings purge (media bytes +
      // content) after the 30-day restore window. Hourly, bounded
      // inside the sweep; pre-0062 D1 reports zeros, and a missing
      // R2 binding blocks purge instead of claiming bytes deleted.
      if (dailyWork) try {
        const retention = await sweepListingRetention(
          envWithDb(meteredEnv, db), db, now);
        if (retention.archived || retention.purged ||
            retention.blockedNoR2) {
          logCron({ event: 'cron.listing_retention_sweep', ...retention });
        }
      } catch {
        logCron({ event: 'cron.listing_retention_sweep_failed' });
      }
      // Car-document expiry reminders (0039): hourly, bounded
      // 1000 cars per DB inside the sweep; pre-0039 reports zeros.
      if (dailyWork) try {
        const carSwept = await sweepCarDocumentReminders(
          envWithDb(meteredEnv, db), db, now);
        if (carSwept.sent || carSwept.duplicates) {
          logCron({ event: 'cron.car_document_sweep', ...carSwept });
        }
      } catch {
        logCron({ event: 'cron.car_document_sweep_failed' });
      }
      // Listing expiry warn/expired seller notifications: hourly,
      // bounded 500+500 per DB inside the sweep, deduped per cycle.
      if (hourlyWork) try {
        const expirySwept = await sweepListingExpiryNotifications(
          envWithDb(meteredEnv, db), db, now);
        if (expirySwept.expiring_sent || expirySwept.expired_sent) {
          logCron({ event: 'cron.listing_expiry_sweep', ...expirySwept });
        }
      } catch {
        logCron({ event: 'cron.listing_expiry_sweep_failed' });
      }
      // Stale-listing seller nudge: hourly, bounded 200 per DB
      // inside the sweep, 14-day per-listing cooldown + weekly
      // per-seller cap + marketing caps inside notifyUser.
      if (dailyWork) try {
        const staleSwept = await sweepStaleListingNotifications(
          envWithDb(meteredEnv, db), db, now);
        if (staleSwept.sent) {
          logCron({ event: 'cron.stale_listing_sweep', ...staleSwept });
        }
      } catch {
        logCron({ event: 'cron.stale_listing_sweep_failed' });
      }
      // S13 support SLA escalation sweep: hourly, bounded 50 per
      // country inside the sweep, 24h re-escalation cooldown.
      if (hourlyWork) try {
        let escalated = 0;
        for (const cc of ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG']) {
          const swept = await sweepSupportEscalations(
            envWithDb(meteredEnv, db), db, cc, now);
          escalated += swept.escalated;
        }
        if (escalated) {
          logCron({ event: 'cron.support_escalation_sweep', escalated });
        }
      } catch {
        logCron({ event: 'cron.support_escalation_sweep_failed' });
      }
      // Vacation auto-resume: hourly, bounded 100 expired vacations
      // per DB inside the sweep; without it a seller who never
      // revisits the vacation page kept listings paused forever.
      if (hourlyWork) try {
        const vacationSwept = await sweepVacationAutoResume(
          envWithDb(meteredEnv, db), db, now);
        if (vacationSwept.resumed) {
          logCron({ event: 'cron.vacation_resume_sweep', ...vacationSwept });
        }
      } catch {
        logCron({ event: 'cron.vacation_resume_sweep_failed' });
      }
      // Scheduled renews: hourly, bounded 200 due jobs per DB
      // inside the sweep. The only executor used to be the legacy
      // POST /api/cron/scheduled-renews behind CRON_SECRET, which no
      // Workers-era caller invokes, so due renews never ran.
      if (hourlyWork) try {
        const renewSwept = await sweepScheduledRenews(
          envWithDb(meteredEnv, db), db, now);
        if (renewSwept.due) {
          logCron({ event: 'cron.scheduled_renew_sweep', ...renewSwept });
        }
      } catch {
        logCron({ event: 'cron.scheduled_renew_sweep_failed' });
      }
      // Offer expiry (S18): hourly, bounded 500 per DB inside the
      // sweep; both parties notified once per expired offer.
      if (hourlyWork) try {
        const offerSwept = await sweepOfferExpiry(
          envWithDb(meteredEnv, db), db, now);
        if (offerSwept.expired) {
          logCron({ event: 'cron.offer_expiry_sweep', ...offerSwept });
        }
      } catch {
        logCron({ event: 'cron.offer_expiry_sweep_failed' });
      }
      // Viewing-proposal expiry: hourly, bounded 200 per DB inside
      // the sweep; an unanswered proposal past its time expires and
      // both parties are notified once, instead of staying
      // 'proposed' forever and blocking a fresh proposal.
      if (hourlyWork) try {
        const viewingSwept = await sweepViewingExpiry(
          envWithDb(meteredEnv, db), db, now);
        if (viewingSwept.expired) {
          logCron({ event: 'cron.viewing_expiry_sweep', ...viewingSwept });
        }
      } catch {
        logCron({ event: 'cron.viewing_expiry_sweep_failed' });
      }
      try {
        const phase5: unknown = await runPhase5Cron(envWithDb(meteredEnv, db), now,
          { tier: tier === 'full' ? 'full' : tier === 'daily' ? 'daily' : 'hourly' });
        const countries = isRecord(phase5) ? safeGet(phase5, 'countries') : undefined;
        if (!isRecord(countries)) {
          summary.phase5_errors.push('phase5_summary_malformed');
        } else {
          for (const [cc, entry] of Object.entries(countries).slice(0, 32)) {
            const errors = isRecord(entry) ? safeGet(entry, 'errors') : undefined;
            if (!/^[A-Z]{2}$/.test(cc) || !Array.isArray(errors)) {
              summary.phase5_errors.push('phase5_summary_malformed');
              continue;
            }
            for (const e of errors.slice(0, 50)) {
              if (summary.phase5_errors.length >= 200) break;
              summary.phase5_errors.push(
                typeof e === 'string' && /^[a-z0-9_:-]{1,128}$/i.test(e)
                  ? `${cc}:${e}` : `${cc}:phase5_error_malformed`);
            }
          }
        }
      } catch {
        summary.phase5_errors.push('phase5_failed');
        logCron({ event: 'cron.phase5_failed' });
      }
    }
    try {
      await runPhase6Cron(envWithDb(meteredEnv, db), now, {
        digest: minuteTick ? false : tier === 'hourly' ? 'window' : 'force',
      });
    } catch {
      summary.phase6_errors.push('phase6_failed');
      logCron({ event: 'cron.phase6_failed' });
    }
  }
  if (!minuteTick) {
    try {
      const phase7: unknown = await runPhase7Cron(meteredEnv,
        { snapshots: dailyWork });
      const serialized = isRecord(phase7) ? JSON.stringify(phase7) : null;
      summary.phase7 = serialized !== null && serialized.length <= 16384
        ? phase7 : { error: 'phase7_summary_malformed' };
    } catch {
      summary.phase7 = { error: 'phase7_failed' };
      logCron({ event: 'cron.phase7_failed' });
    }
  }
  summary.d1 = d1Meter.snapshot();
  // Operational monitoring (2026-12-29): wire the previously-unread
  // MONITORING_ALERT_EMAIL / SENTRY_DSN settings to this tick's
  // sanitized summary -- alert on failures (KV-deduped, cooldown),
  // one recovery email when healthy again, honest not_configured
  // when the owner has not planted the settings. Fail-soft: alerting
  // never breaks the tick it observes.
  try {
    const alert = await dispatchMonitoringAlert(safe, summary);
    summary.monitoring_alert = alert.status;
    if (alert.status !== 'healthy') {
      logCron({
        event: 'monitoring.alert', status: alert.status,
        issues: alert.issues, fingerprint: alert.fingerprint,
      });
    }
  } catch { summary.monitoring_alert = 'send_failed'; }
  try {
    console.log(JSON.stringify({
      event: 'cron.completed', ...summary, duration_ms: Date.now() - started,
    }));
  } catch { /* summary is sanitized; logging stays best-effort */ }
  return summary;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      return await handleRequest(request, env, ctx);
    } catch {
      // Never leak stack traces or binding errors to clients, and the
      // last-resort 500 still carries the security/CORS headers.
      return containedError(request, safeEnv(env), internalErrorResponse());
    }
  },
  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    // shaary-jobs consumer (wrangler.toml [[queues.consumers]]):
    // wake-up messages drain one bounded D1 job chunk each; see
    // queue-consumer.ts. handleQueueBatch never throws and settles
    // every message (ack/retry) itself.
    try {
      await handleQueueBatch(batch, env);
    } catch {
      logCron({ event: 'queue.consumer_failed' });
      try { batch.retryAll({ delaySeconds: 60 }); } catch { /* settled */ }
    }
  },
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    try {
      const cron = safeGet(controller, 'cron');
      await handleScheduled(env,
        typeof cron === 'string' ? cron : 'malformed-controller');
    } catch {
      logCron({ event: 'cron.scheduled_failed' });
    }
  },
} satisfies ExportedHandler<Env>;
