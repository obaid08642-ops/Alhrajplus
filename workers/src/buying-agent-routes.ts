// S32c buying agent + free sector depth (U-084/U-085).
// Deterministic Arabic rules only: no LLM call, no AI key, works
// fully without one and says so. Guest-usable (free), country-fenced
// on every read, draft messages are never sent, no seller
// impersonation, no availability/price promise, earned referral
// coins untouched. Search itself stays the real GET /api/listings;
// this surface only parses, compares real rows, drafts, and serves
// sector panels (cars checklist + seller-declared history labelled
// not officially verified, jobs screening templates for the existing
// max-2 screening route, real estate with SA staying blocked).
import type { Env } from './env.ts';
import { jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { dbForCountry } from './logic.mjs';
import { minorToMajor } from './currency.mjs';
import { readBody, resolveRequestCountry } from './listings-routes.ts';
import {
  BUYING_AGENT_DISCLOSURE, cleanEditedFilters, compareListings,
  draftSellerMessage, parseBuyingIntent, searchParamsFor, sectorPanel,
} from './buying-agent.mjs';

type Row = Record<string, unknown>;
const isObj = (v: unknown): v is Row =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const cleanId = (v: unknown): string | null =>
  typeof v === 'string' && ID_RE.test(v) ? v : null;
const cleanStr = (v: unknown, max: number): string =>
  typeof v === 'string'
    ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '')
      .slice(0, max)
    : '';

/** Body country must agree with the resolved request country. */
function bodyCountryGuard(body: Row, country: string): Response | null {
  for (const raw of [body.country, body.country_code, body.cc]) {
    if (raw === undefined || raw === '') continue;
    if (typeof raw !== 'string' || !/^[A-Za-z]{2}$/.test(raw)) {
      return errorJson(400, 'country_unsupported', 'country_unsupported');
    }
    if (raw.toUpperCase() !== country) {
      return errorJson(409, 'country_switch_required',
        'country_switch_required', {
          country: raw.toUpperCase(), account_country: country,
        });
    }
  }
  return null;
}

async function compareRoute(
  request: Request, env: Env, country: string,
): Promise<Response> {
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = bodyCountryGuard(body, country);
  if (guard) return guard;
  const rawIds = Array.isArray(body.listing_ids) ? body.listing_ids : [];
  const ids: string[] = [];
  for (const raw of rawIds.slice(0, 8)) {
    const id = cleanId(raw);
    if (id && !ids.includes(id)) ids.push(id);
  }
  if (ids.length < 2 || ids.length > 4) {
    return errorJson(422, 'compare_ids_invalid', 'compare_ids_invalid',
      { min: 2, max: 4 });
  }
  const db = dbForCountry(env, country);
  if (!db) {
    return errorJson(503, 'db_not_configured', 'db_not_configured', {
      disclosure: BUYING_AGENT_DISCLOSURE,
    });
  }
  const marks = ids.map(() => '?').join(',');
  const now = Date.now();
  let rows: Row[] = [];
  try {
    const found = await db.prepare(
      'SELECT l.id, l.country_code, l.title, l.price_minor, ' +
      'l.currency_code, l.status, l.attrs_json, c.slug AS category_slug, ' +
      'city.name_ar AS city_name FROM listings l ' +
      'JOIN users u ON u.id = l.seller_id ' +
      'LEFT JOIN categories c ON c.id = l.category_id ' +
      'AND c.country_code = l.country_code ' +
      'LEFT JOIN locations city ON city.id = l.city_id ' +
      'AND city.country_code = l.country_code ' +
      'WHERE l.country_code = ? AND l.id IN (' + marks + ') ' +
      "AND l.deleted_at IS NULL AND l.status = 'active' " +
      'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
      "AND u.status = 'active' AND u.deleted_at IS NULL",
    ).bind(country, ...ids, now).all<Row>();
    rows = isObj(found) && Array.isArray(found.results)
      ? (found.results as Row[]).filter(isObj) : [];
  } catch {
    return errorJson(500, 'internal_error', 'internal_error');
  }
  const byId = new Map<string, Row>();
  for (const r of rows) {
    if (cleanId(r.id) !== null && r.country_code === country) {
      byId.set(r.id as string, r);
    }
  }
  const items = ids.filter((id) => byId.has(id)).map((id) => {
    const r = byId.get(id)!;
    let attrs: Row = {};
    try {
      const parsed: unknown = typeof r.attrs_json === 'string'
        && r.attrs_json.length <= 65536 ? JSON.parse(r.attrs_json) : null;
      if (isObj(parsed)) attrs = parsed;
    } catch { attrs = {}; }
    return {
      id, title: cleanStr(r.title, 200),
      price: minorToMajor(
        typeof r.price_minor === 'number' ? r.price_minor : null,
        typeof r.currency_code === 'string' ? r.currency_code : country),
      currency_code: cleanStr(r.currency_code, 8) || null,
      city: cleanStr(r.city_name, 100) || null,
      status: cleanStr(r.status, 32) || null,
      category: cleanStr(r.category_slug, 64) || null,
      attrs,
    };
  });
  const filters = cleanEditedFilters(body.filters);
  return jsonNoStore({
    disclosure: BUYING_AGENT_DISCLOSURE,
    country_code: country,
    free: true,
    items: compareListings(items, filters),
    missing_ids: ids.filter((id) => !byId.has(id)),
    note_ar: 'مقارنة بقواعد معلنة على إعلانات حقيقية في دولتك؛ النقاط ليست حكمًا بأن إعلانًا آمن أو الأفضل.',
    note_en: 'Rule-based comparison over real listings in your country; points are not a verdict that a listing is safe or best.',
  });
}

export async function handleBuyingAgentRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const pathname = url.pathname;
  if (!/^\/api\/ai\/buying-agent(\/|$)/.test(pathname)) return null;
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country } = resolved;
  const method = request.method.toUpperCase();

  if (pathname === '/api/ai/buying-agent/parse') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const body = await readBody(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const guard = bodyCountryGuard(body, country);
    if (guard) return guard;
    const text = cleanStr(body.text, 500);
    if (!text.trim()) {
      return errorJson(422, 'text_required', 'text_required', {
        disclosure: BUYING_AGENT_DISCLOSURE,
      });
    }
    // Edited filters round-trip: client may send filters back to get
    // fresh search_params without re-parsing (still deterministic).
    if (isObj(body.filters) && body.reparse !== true) {
      const filters = cleanEditedFilters(body.filters);
      return jsonNoStore({
        disclosure: BUYING_AGENT_DISCLOSURE, country_code: country,
        filters, search_params: searchParamsFor(filters, country),
        editable: true, free: true,
      });
    }
    return jsonNoStore(parseBuyingIntent(text, country));
  }

  if (pathname === '/api/ai/buying-agent/compare') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return compareRoute(request, env, country);
  }

  if (pathname === '/api/ai/buying-agent/draft-message') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const body = await readBody(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const guard = bodyCountryGuard(body, country);
    if (guard) return guard;
    return jsonNoStore({
      country_code: country, free: true,
      ...draftSellerMessage({
        listing_title: cleanStr(body.listing_title, 160),
        sector: cleanStr(body.sector, 32) || null,
        filters: isObj(body.filters) ? body.filters : {},
      }),
    });
  }

  const sectorMatch = pathname.match(
    /^\/api\/ai\/buying-agent\/sectors\/(cars|jobs|realestate)$/);
  if (sectorMatch) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const panel = sectorPanel(sectorMatch[1], country,
      env as unknown as Record<string, unknown>);
    if (!panel) return errorJson(404, 'sector_not_found', 'sector_not_found');
    return jsonNoStore({
      disclosure: BUYING_AGENT_DISCLOSURE, ...panel,
    });
  }

  return errorJson(404, 'not_found', 'not_found', { path: pathname });
}
