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
import { jsonNoStore, errorJson, notFound, methodNotAllowed, notImplemented } from './http.ts';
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

export { ChatDO } from './chat-do.ts';

export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method.toUpperCase();

  if (pathname === '/health' || pathname === '/api/health') {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD']);
    return jsonNoStore(healthBody());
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

  const phase1 = await handlePhase1Request(request, env);
  if (phase1) return phase1;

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
      return notImplemented(1, 'session_verification');
    }
    // Authenticated, but the route itself lands in a later phase slice.
    return notImplemented(1, 'route_not_migrated');
  }

  if (pathname.startsWith('/api/')) {
    return errorJson(404, 'not_found', 'not_found', { path: pathname });
  }
  return notFound(pathname);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handleRequest(request, env);
    } catch {
      // Never leak stack traces or binding errors to clients.
      return errorJson(500, 'internal_error', 'internal_error');
    }
  },
} satisfies ExportedHandler<Env>;
