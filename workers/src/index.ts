// Alhrajplus Workers entry point — Phase 0 skeleton.
//
// Live now: health, auth provider flags (all false until the owner wires
// credentials), guest browse stub (real D1 query when DB is bound, empty
// page when it is not), and the guest-first gate (401 auth_required for
// publish/message/comment/reveal-contact/personal routes without a session).
// Everything else answers an honest 404 not_found (unbuilt /api/* routes
// included); the only 501 is session_verification for gated routes carrying
// an Authorization header, until Phase 1 verifies sessions for real — no
// fake data, no placeholder success. Phases land route groups per the migration
// plan (1 auth, 2 listings/search, 3 media, 4 chat/auctions/calls,
// 5 coins/trust/admin, 6 notifications, 7 SEO/snapshots).
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, notFound, methodNotAllowed, notImplemented } from './http.ts';
import {
  classifyRoute,
  providerFlags,
  authRequiredBody,
  healthBody,
  parseCountryCode,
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
  const country =
    parseCountryCode(url.searchParams.get('country')) ??
    parseCountryCode(env.DEFAULT_COUNTRY) ??
    'EG';
  const limit = clampLimit(url.searchParams.get('limit'));
  if (!env.DB) {
    // Binding not wired yet (OWNER_STEP): empty page, clearly marked stub.
    return json({ items: [], country, limit, source: 'stub_no_db' });
  }
  // Country isolation: country_code is a mandatory predicate, status pinned
  // to active, newest first — served by idx_listings_browse.
  const { results } = await env.DB.prepare(
    `SELECT id, country_code, title, price_minor, currency_code,
            city_id, category_id, created_at
       FROM listings
      WHERE country_code = ? AND status = 'active' AND deleted_at IS NULL
      ORDER BY created_at DESC
      LIMIT ?`,
  )
    .bind(country, limit)
    .all<ListingRow>();
  return json({ items: results, country, limit, source: 'd1' });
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

  if (pathname === '/api/listings' && method === 'GET') {
    return guestBrowse(url, env);
  }

  // Guest-first gate: protected actions without a session get a machine-
  // readable 401 the client turns into a sign-in sheet + return-to-action.
  const gate = classifyRoute(method, pathname);
  if (gate.access === 'auth') {
    const hasSession = (request.headers.get('authorization') ?? '').trim().length > 0;
    if (!hasSession) {
      return jsonNoStore(authRequiredBody(gate.action, pathname), 401);
    }
    // Session verification itself is Phase 1; do not fake-authenticate.
    return notImplemented(1, 'session_verification');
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
