// Alhrajplus Workers entry point.
//
// Live now: health, auth provider flags (all false until the owner wires
// credentials), OTP, Phase 1 routes (social start/callback, native
// google/apple, sessions/me/profile/link-contact/identities/unlink/delete,
// MFA — see phase1-routes.ts), guest browse stub (real D1 query when DB is
// bound, empty page when it is not), and the guest-first gate (401
// auth_required for publish/message/comment/reveal-contact/personal routes
// without a session). Everything else answers an honest 404 not_found
// (unbuilt /api/* routes included); the only 501s are session_verification
// for gated routes carrying an Authorization header while no signing key is
// configured, and route_not_migrated for authenticated later-phase routes —
// no fake data, no placeholder success. Phases land route groups per the
// migration plan (1 auth, 2 listings/search, 3 media, 4 chat/auctions/calls,
// 5 coins/trust/admin, 6 notifications, 7 SEO/snapshots).
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, notFound, methodNotAllowed, notImplemented } from './http.ts';
import { classifyGuestGate } from './auth.mjs';
import { handleOtpRequest, handleOtpVerify, authenticateRequest } from './auth-routes.ts';
import { handlePhase1Request } from './phase1-routes.ts';
import {
  providerFlags,
  authRequiredBody,
  healthBody,
  resolveCountry,
  dbForCountry,
  filterCountryRows,
  clampLimit,
} from './logic.mjs';

export { ChatDO } from './chat-do.ts';

interface ListingRow {
  id: string;
  country_code: string;
  title: string;
  price_minor: number | null;
  currency_code: string;
  city_id: string;
  category_id: string;
  created_at: number;
}

async function guestBrowse(url: URL, env: Env): Promise<Response> {
  // Total country isolation: an explicit country choice is honored exactly
  // or rejected (400) -- never silently substituted with another country.
  // Absent choice falls back to the declared default only.
  const resolved = resolveCountry({
    explicit: url.searchParams.get('country'),
    fallback: env.DEFAULT_COUNTRY ?? 'EG',
  });
  if (resolved.country === null) {
    return errorJson(400, 'country_unsupported', 'country_unsupported', {
      country: url.searchParams.get('country'),
    });
  }
  const country = resolved.country;
  const limit = clampLimit(url.searchParams.get('limit'));
  // Routing layer: per-country D1 binding when wired, shared DB otherwise.
  const db = dbForCountry(env, country);
  // Public browse is edge-cacheable ONLY because the country is explicit in
  // the URL query (part of the cache key). If country ever moves to a
  // header/cookie, this must gain Vary or lose shared caching.
  const cacheHeaders = {
    'cache-control': 'public, max-age=60, stale-while-revalidate=300',
    'x-country-code': country,
  };
  if (!db) {
    // Binding not wired yet (OWNER_STEP): empty page, clearly marked stub.
    return json({ items: [], country, limit, source: 'stub_no_db' }, 200, cacheHeaders);
  }
  // Country isolation: country_code is a mandatory predicate, status pinned
  // to active, newest first -- served by idx_listings_country_created.
  const { results } = await db
    .prepare(
      `SELECT id, country_code, title, price_minor, currency_code,
              city_id, category_id, created_at
         FROM listings
        WHERE country_code = ? AND status = 'active' AND deleted_at IS NULL
        ORDER BY created_at DESC, id DESC
        LIMIT ?`,
    )
    .bind(country, limit)
    .all<ListingRow>();
  // Defense in depth: even if a query/cache bug returned another country's
  // row, it is dropped here instead of shown to this country's user.
  const items = filterCountryRows(results, country);
  return json({ items, country, limit, source: 'd1' }, 200, cacheHeaders);
}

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

  if (pathname === '/api/listings' && method === 'GET') {
    return guestBrowse(url, env);
  }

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
