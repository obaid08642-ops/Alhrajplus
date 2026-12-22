// Alhrajplus Workers entry point — Phase 0 skeleton + Phase 2 batch.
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
// B (listing adjuncts: trending/quality/boost state/price-drop/
// reserve/trade-in/translate) and C (seller/AI/meta/locations/search/
// car report/short videos). Guest browse is an
// honest empty stub until the DB binding is wired. Phase 1 auth routes
// (social/native/sessions/me/MFA, phase1-routes.ts) run before Phase 2.
// Everything else answers an honest 404 not_found (unbuilt /api/* routes
// included); the only 501 is session_verification for gated routes carrying
// an Authorization header, until Phase 1 verifies sessions for real — no
// fake data, no placeholder success. Phases land route groups per the migration
// plan (1 auth, 2 listings/search, 3 media, 4 chat/auctions/calls,
// 5 coins/trust/admin, 6 notifications, 7 SEO/snapshots). All 166
// Phase 2 contract routes are wired (see ../README-RAISE.md for the
// recount proof); honest boundaries remain inside some routes (boost
// purchase is Phase 5 coins, AI/translate/OCR providers answer 501
// until configured, cron sweepers are not enabled yet).
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, notFound, methodNotAllowed, notImplemented } from './http.ts';
import { classifyGuestGate } from './auth.mjs';
import { handleOtpRequest, handleOtpVerify, authenticateRequest } from './auth-routes.ts';
import { providerFlags, authRequiredBody, healthBody } from './logic.mjs';
import { handlePhase1Request } from './phase1-routes.ts';
import { handleListingsRoute } from './listings-routes.ts';
import { handleEngagementRoute } from './engagement-routes.ts';
import { handleDiscoveryRoute } from './discovery-routes.ts';
import { handleSocialRoute } from './social-routes.ts';
import { handleJobsRoute } from './jobs-routes.ts';
import { handleGroupARoute } from './groupa-routes.ts';
import { handleGroupBRoute } from './groupb-routes.ts';
import { handleGroupCRoute } from './groupc-routes.ts';
import { handleMediaRoute } from './media-routes.ts';
import { handlePhase4Route } from './chat-routes.ts';
import { handlePhase4OffersRoute } from './phase4-offers.ts';
import { handlePhase4TradeRoute } from './phase4-trade.ts';
import { handlePhase4AssistRoute } from './phase4-assist.ts';
import { handlePhase5CoinsRoute } from './phase5-coins.ts';
import { handlePhase5TrustRoute } from './phase5-trust.ts';
import { handlePhase5AdminRoute, runPhase5Cron } from './phase5-admin.ts';
import { handlePhase6Route, runPhase6Cron } from './phase6-notifications.ts';
import { handlePhase7Route, runPhase7Cron } from './phase7-seo.ts';
import { rateLimitResponse } from './rate-limit.ts';
import {
  TokenBucketLimiter, bodyTooLarge, cacheableRequest, cacheableResponse,
  corsAllowHeaders, rateClass, rateLimitFor,
} from './scale-guard.mjs';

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
const inflightPublic = new Map<string, Promise<{
  status: number; statusText: string; headers: Headers; body: string;
}>>();

export { ChatDO, AuctionDO } from './chat-do.ts';

function allowedOrigin(request: Request, env: Env): string | null {
  const origin = request.headers.get('origin');
  if (!origin) return null;
  const exact = (env.CORS_ORIGINS ?? '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (exact.includes(origin)) return origin;
  if (env.CORS_ORIGIN_REGEX) {
    try {
      if (new RegExp(env.CORS_ORIGIN_REGEX).test(origin)) return origin;
    } catch { /* invalid owner regex: fail closed */ }
  }
  return null;
}

function url_isHttps(request: Request): boolean {
  try { return new URL(request.url).protocol === 'https:'; } catch { return false; }
}
function withSecurityHeaders(request: Request, env: Env, res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  headers.set('content-security-policy', "default-src 'none'; sandbox");
  headers.set('x-frame-options', 'DENY');
  headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  headers.set('cross-origin-opener-policy', 'same-origin');
  if (url_isHttps(request)) {
    headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
  }
  const origin = allowedOrigin(request, env);
  if (origin) {
    headers.set('access-control-allow-origin', origin);
    headers.set('access-control-allow-credentials', 'true');
    headers.append('vary', 'Origin');
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export async function handleRequest(
  request: Request, env: Env, ctx?: ExecutionContext,
): Promise<Response> {
  const url0 = new URL(request.url);
  const ip = request.headers.get('cf-connecting-ip');
  if (ip && url0.pathname !== '/health' && url0.pathname !== '/api/health') {
    const cls = rateClass(request.method, url0.pathname);
    const verdict = limiter.take(`${cls}:${ip}`, rateLimitFor(env, cls), Date.now());
    if (!verdict.allowed) {
      const limited = errorJson(429, 'rate_limited', 'rate_limited');
      const headers = new Headers(limited.headers);
      headers.set('retry-after', String(verdict.retryAfterSeconds));
      return withSecurityHeaders(request, env, new Response(limited.body, {
        status: 429, headers,
      }));
    }
  }
  if (bodyTooLarge(url0.pathname, request.headers)) {
    return withSecurityHeaders(request, env, errorJson(413, 'body_too_large', 'body_too_large'));
  }
  // Edge cache: anonymous public GETs only (country explicit in URL =
  // country-scoped key). A HIT never touches D1, which is what makes
  // mass browsing survivable on the free request/read caps.
  const cache = cacheableRequest(request.method, request.headers)
    ? (globalThis as { caches?: CacheStorage }).caches?.default
    : undefined;
  if (cache) {
    try {
      const hit = await cache.match(request);
      if (hit) {
        const headers = new Headers(hit.headers);
        headers.set('x-cache', 'HIT');
        return withSecurityHeaders(request, env, new Response(hit.body, {
          status: hit.status, statusText: hit.statusText, headers,
        }));
      }
    } catch { /* cache unavailable: fall through to origin */ }
  }
  let res: Response;
  // Coalesce only when the country is explicit in the URL: an implicit
  // (IP/header) country variant must never be shared across visitors.
  const explicitCountry = url0.searchParams.has('country')
    || url0.searchParams.has('country_code') || url0.searchParams.has('cc');
  if (cache && explicitCountry) {
    const key = request.url;
    const pending = inflightPublic.get(key);
    if (pending) {
      const shared = await pending;
      const headers = new Headers(shared.headers);
      headers.set('x-cache', 'COALESCED');
      return withSecurityHeaders(request, env, new Response(shared.body, {
        status: shared.status, statusText: shared.statusText, headers,
      }));
    }
    const origin = handleRequestRouted(request, env);
    inflightPublic.set(key, origin.then(async (r) => ({
      status: r.status, statusText: r.statusText,
      headers: new Headers(r.headers), body: await r.clone().text(),
    })));
    try {
      res = await origin;
    } finally {
      inflightPublic.delete(key);
    }
  } else {
    res = await handleRequestRouted(request, env);
  }
  if (cache && cacheableResponse(res.status, res.headers)) {
    try {
      const stored = res.clone();
      if (ctx) ctx.waitUntil(cache.put(request, stored));
      else await cache.put(request, stored);
    } catch { /* best-effort: serving must not fail on cache write */ }
    const headers = new Headers(res.headers);
    headers.set('x-cache', 'MISS');
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
  return res;
}

async function handleRequestRouted(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() === 'OPTIONS') {
    const origin = allowedOrigin(request, env);
    if (!origin) return withSecurityHeaders(request, env, errorJson(403, 'origin_not_allowed', 'origin_not_allowed'));
    return withSecurityHeaders(request, env, new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        // Intersect, never echo: arbitrary requested headers must not
        // be reflected back alongside allow-credentials.
        'access-control-allow-headers':
          corsAllowHeaders(request.headers.get('access-control-request-headers')),
        'access-control-max-age': '600',
        'cache-control': 'no-store',
      },
    }));
  }
  return withSecurityHeaders(request, env, await handleRequestInner(request, env));
}

async function handleRequestInner(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method.toUpperCase();

  if (pathname === '/health' || pathname === '/api/health') {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD']);
    return jsonNoStore(healthBody());
  }


  if (pathname === '/auth.md') {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD']);
    const md = '# Alhrajplus authentication\n\n' +
      'Guest-first browsing; an account is required only to publish, ' +
      'contact a seller, comment, or reveal a seller number.\n\n' +
      '- Social: Google, Apple, Snapchat, X\n' +
      '- OTP: email or Telegram (one is enough; no SMS)\n' +
      '- Password: optional, never required\n' +
      '- Country isolation is strict: one country per request.\n';
    return new Response(method === 'HEAD' ? null : md, {
      status: 200,
      headers: { 'content-type': 'text/markdown; charset=utf-8',
        'cache-control': 'public, max-age=3600' } });
  }
  if (pathname === '/.well-known/oauth-authorization-server' ||
      pathname === '/.well-known/openid-configuration' ||
      pathname === '/.well-known/oauth-protected-resource' ||
      pathname === '/.well-known/ai-catalog.json' ||
      pathname === '/.well-known/api-catalog') {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD']);
    let site = '';
    try {
      const u = new URL(env.PUBLIC_SITE_URL ?? '');
      if (u.protocol === 'https:') site = u.origin;
    } catch { site = ''; } // malformed owner URL must not 500 discovery
    const cache = { 'cache-control': 'public, max-age=3600' };
    if (pathname.endsWith('ai-catalog.json') || pathname.endsWith('api-catalog')) {
      return json({ name: 'alhrajplus', ...(site ? { url: site } : {}), apis: [
        { name: 'public-listing-search', path: '/api/listings',
          auth: 'guest_browse_account_to_publish_or_contact' }] }, 200, cache);
    }
    if (pathname.endsWith('oauth-protected-resource')) {
      return json({ ...(site ? { resource: site } : {}), authorization_servers: [],
        scopes_supported: [] }, 200, cache);
    }
    return json({ ...(site ? { issuer: site } : {}), grant_types_supported: [],
      response_types_supported: [], scopes_supported: [],
      registration_status: 'not_available',
      notice: 'OAuth authorization grants are not issued by this deployment.' }, 200, cache);
  }

  if (pathname === '/api/auth/providers') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return jsonNoStore(providerFlags(env));
  }

  if (pathname === '/api/auth/otp/request' || pathname === '/api/auth/otp/verify') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return pathname.endsWith('/request')
      ? handleOtpRequest(request, env)
      : handleOtpVerify(request, env);
  }

  // Session verify (Phase 5 gap): cheap, explicit validity probe for
  // clients/workers. Honest states only — valid / 401 invalid-or-none /
  // 501 when the signing key or DB is unconfigured (never fake-valid).
  if (pathname === '/api/auth/session/verify') {
    if (method !== 'GET' && method !== 'POST') return methodNotAllowed(['GET', 'POST']);
    const limited = rateLimitResponse(request, 'session-verify', 60, 60_000);
    if (limited) return limited;
    const auth = await authenticateRequest(request, env);
    if (auth.state === 'unverifiable') {
      return notImplemented(1, 'session_verification');
    }
    if (auth.state !== 'valid' || !auth.claims) {
      return jsonNoStore({ valid: false, error: 'session_invalid' }, 401);
    }
    const claims = auth.claims as unknown as Record<string, unknown>;
    return jsonNoStore({
      valid: true,
      user_id: claims.sub ?? null,
      country_code: claims.country ?? null,
      role: claims.role ?? null,
      session_id: claims.sid ?? null,
      expires_at: typeof claims.exp === 'number'
        ? new Date(claims.exp * 1000).toISOString() : null,
    });
  }

  // Abuse-prone surfaces: per-isolate burst caps (see rate-limit.ts for
  // the honest scope). Durable caps in D1 remain the real quota.
  if (method === 'POST' && (
    pathname === '/api/mcp' || pathname === '/api/listings/discovery-preview' ||
    /^\/api\/shares\/[^/]+\/open$/.test(pathname)
  )) {
    const limited = rateLimitResponse(request, 'public-write', 60, 60_000);
    if (limited) return limited;
  }
  if (method === 'GET' && (pathname === '/api/agent/search' || pathname === '/api/discovery/listings')) {
    const limited = rateLimitResponse(request, 'agent-search', 120, 60_000);
    if (limited) return limited;
  }
  if (method === 'POST' && (
    pathname.startsWith('/api/coins/') || pathname.startsWith('/api/wallet/') ||
    /^\/api\/missions\/[^/]+\/claim$/.test(pathname) ||
    pathname === '/api/seo/indexnow/resubmit-all'
  )) {
    const limited = rateLimitResponse(request, 'coins-write', 30, 60_000);
    if (limited) return limited;
  }

  const phase1 = await handlePhase1Request(request, env);
  if (phase1) return phase1;

  // Phase 3 media (R2): owns /api/media/*, /api/cloudinary/signature,
  // /api/admin/media-cleanup/*, /api/og/listing/*; returns null for
  // short-videos/image-search/meta/search-log (group C keeps them).
  const mediaResponse = await handleMediaRoute(request, env, url);
  if (mediaResponse !== null) return mediaResponse;

  // Phase 4 (114/114 contract routes) before listings: chat/auctions/
  // calls (44), offers/viewings/deals (36, single owner of
  // follower-offer/offer-to-interested/deal-confirmation/deal-receipt),
  // trade (31, single owner of inspection-template + bundle-preset x2),
  // assist (AI only, 3). Per-listing sub-resources listings does not know.
  const phase4Response = await handlePhase4Route(request, env, url);
  if (phase4Response !== null) return phase4Response;

  const offersResponse = await handlePhase4OffersRoute(request, env, url);
  if (offersResponse !== null) return offersResponse;

  const tradeResponse = await handlePhase4TradeRoute(request, env, url);
  if (tradeResponse !== null) return tradeResponse;

  const assistResponse = await handlePhase4AssistRoute(request, env, url);
  if (assistResponse !== null) return assistResponse;

  // Phase 5 (137 plan routes): coins earned-only/wallet aliases/missions/
  // referral/ads/analytics, trust/fraud/reports/support/waitlist, and
  // admin/cron/meta. Each returns null outside its routes; already-owned
  // meta/blocks/car-report paths fall through to their earlier owners.
  const phase5Coins = await handlePhase5CoinsRoute(request, env, url);
  if (phase5Coins !== null) return phase5Coins;
  const phase5Trust = await handlePhase5TrustRoute(request, env, url);
  if (phase5Trust !== null) return phase5Trust;
  const phase5Admin = await handlePhase5AdminRoute(request, env, url);
  if (phase5Admin !== null) return phase5Admin;

  // Phase 6 notifications (30 plan routes): inbox/mutes/preferences/push,
  // admin broadcast/schedule/templates, cron daily digest.
  const phase6 = await handlePhase6Route(request, env, url);
  if (phase6 !== null) return phase6;

  // Phase 7 SEO/snapshots/cache (74 plan routes; 68 owned here, the 6
  // Phase-2-owned return null). After Phase 6, before listings so the
  // HTML /listing/{ref} page cannot be swallowed by API listing routes.
  const phase7 = await handlePhase7Route(request, env, url);
  if (phase7 !== null) return phase7;

  const listingsResponse = await handleListingsRoute(request, env, url);
  if (listingsResponse !== null) return listingsResponse;

  // Social before engagement: engagement 405s PUT/PATCH on
  // /api/listing-comments/{id}, which social owns (comment edit).
  const socialResponse = await handleSocialRoute(request, env, url);
  if (socialResponse !== null) return socialResponse;

  const engagementResponse = await handleEngagementRoute(request, env, url);
  if (engagementResponse !== null) return engagementResponse;
  const discoveryResponse = await handleDiscoveryRoute(request, env, url);
  if (discoveryResponse !== null) return discoveryResponse;

  const jobsResponse = await handleJobsRoute(request, env, url);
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
  const groupAResponse = await handleGroupARoute(request, env, url);
  if (groupAResponse !== null) return groupAResponse;

  const groupBResponse = await handleGroupBRoute(request, env, url);
  if (groupBResponse !== null) return groupBResponse;

  const groupCResponse = await handleGroupCRoute(request, env, url);
  if (groupCResponse !== null) return groupCResponse;

  // Guest-first gate: protected actions without a session get a machine-
  // readable 401 the client turns into a sign-in sheet + return-to-action.
  const gate = classifyGuestGate(method, pathname);
  if (gate.access === 'auth') {
    const auth = await authenticateRequest(request, env);
    if (auth.state === 'none' || auth.state === 'invalid') {
      return jsonNoStore(authRequiredBody(gate.action, pathname), 401);
    }
    if (auth.state === 'unverifiable') {
      // Bearer present but no signing key configured: do not fake-verify.
      return errorJson(503, 'provider_not_configured', 'provider_not_configured');
    }
    // Authenticated, but the route itself lands in a later phase slice.
    return notImplemented(1, 'route_not_migrated');
  }

  if (pathname.startsWith('/api/')) {
    return errorJson(404, 'not_found', 'not_found', { path: pathname });
  }
  return notFound(pathname);
}

const COUNTRY_DB_KEYS = ['DB_SA', 'DB_AE', 'DB_KW', 'DB_QA', 'DB_BH', 'DB_OM', 'DB_EG'] as const;

async function cleanupDb(db: D1Database, now: number): Promise<void> {
  const day = 24 * 60 * 60 * 1000;
  const statements: Array<[string, unknown[]]> = [
    ['DELETE FROM otp_challenges WHERE id IN (SELECT id FROM otp_challenges WHERE expires_at < ? LIMIT 500)', [now - day]],
    ['DELETE FROM sessions WHERE id IN (SELECT id FROM sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?) LIMIT 500)', [now, now - 30 * day]],
    ['DELETE FROM mfa_challenges WHERE jti_hash IN (SELECT jti_hash FROM mfa_challenges WHERE expires_at < ? LIMIT 500)', [now]],
    ['DELETE FROM native_token_replays WHERE token_hash IN (SELECT token_hash FROM native_token_replays WHERE expires_at < ? LIMIT 500)', [now]],
    ['DELETE FROM apple_native_replays WHERE token_hash IN (SELECT token_hash FROM apple_native_replays WHERE expires_at < ? LIMIT 500)', [now]],
    ['DELETE FROM listing_counter_events WHERE id IN (SELECT id FROM listing_counter_events WHERE created_at < ? LIMIT 1000)', [now - 90 * day]],
    ['DELETE FROM search_events WHERE id IN (SELECT id FROM search_events WHERE created_at < ? LIMIT 1000)', [now - 90 * day]],
    ["UPDATE listings SET status = 'expired', version = version + 1, updated_at = ? WHERE id IN (SELECT id FROM listings WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ? LIMIT 500)", [now, now]],
  ];
  for (const [sql, binds] of statements) {
    try {
      // Bounded batches; a missing table in a partial deploy must not
      // abort the rest of the retention pass.
      for (let i = 0; i < 20; i += 1) {
        const res = await db.prepare(sql).bind(...binds).run();
        if ((res.meta?.changes ?? 0) === 0) break;
      }
    } catch (err) {
      // Partial deploy (table unmigrated) must not abort the pass, but it
      // must be visible in logs — silent cron failure hid real breakage.
      console.error(JSON.stringify({
        event: 'cron.cleanup_failed',
        sql: sql.slice(0, 80),
        error: String((err as Error)?.message ?? err),
      }));
    }
  }
}

export interface ScheduledSummary {
  cron: string;
  minute_tick: boolean;
  dbs: number;
  phase5_errors: string[];
  phase6_errors: string[];
  phase7: unknown;
}

export async function handleScheduled(
  env: Env, cron = '',
): Promise<ScheduledSummary> {
  const started = Date.now();
  const now = started;
  // 1-minute tick (Phase 6): drain ONE bounded broadcast/digest chunk
  // budget + quiet-deferred pushes per DB only. Cleanup/Phase 5/digest
  // enqueue stay on the hourly/daily ticks so the minute tick stays
  // inside free-tier invocation budgets.
  const minuteTick = cron === '* * * * *';
  const seen = new Set<D1Database>();
  const dbs: D1Database[] = [];
  if (env.DB) dbs.push(env.DB);
  for (const key of COUNTRY_DB_KEYS) {
    const db = (env as unknown as Record<string, unknown>)[key] as D1Database | undefined;
    if (db) dbs.push(db);
  }
  const summary: ScheduledSummary = {
    cron, minute_tick: minuteTick, dbs: 0,
    phase5_errors: [], phase6_errors: [], phase7: null,
  };
  for (const db of dbs) {
    if (seen.has(db)) continue;
    seen.add(db);
    summary.dbs += 1;
    if (!minuteTick) {
      await cleanupDb(db, now);
      try {
        const phase5 = await runPhase5Cron({ ...env, DB: db }, now);
        for (const [cc, entry] of Object.entries(phase5.countries)) {
          for (const e of entry.errors) summary.phase5_errors.push(`${cc}:${e}`);
        }
      } catch (err) {
        const error = String((err as Error)?.message ?? err);
        summary.phase5_errors.push(error);
        console.error(JSON.stringify({ event: 'cron.phase5_failed', error }));
      }
    }
    try {
      await runPhase6Cron({ ...env, DB: db }, now, { digest: !minuteTick });
    } catch (err) {
      const error = String((err as Error)?.message ?? err);
      summary.phase6_errors.push(error);
      console.error(JSON.stringify({ event: 'cron.phase6_failed', error }));
    }
  }
  if (!minuteTick) {
    try {
      summary.phase7 = await runPhase7Cron(env);
    } catch (err) {
      const error = String((err as Error)?.message ?? err);
      summary.phase7 = { error };
      console.error(JSON.stringify({ event: 'cron.phase7_failed', error }));
    }
  }
  console.log(JSON.stringify({
    event: 'cron.completed', ...summary, duration_ms: Date.now() - started,
  }));
  return summary;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      return await handleRequest(request, env, ctx);
    } catch {
      // Never leak stack traces or binding errors to clients.
      return errorJson(500, 'internal_error', 'internal_error');
    }
  },
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    await handleScheduled(env, controller.cron);
  },
} satisfies ExportedHandler<Env>;
