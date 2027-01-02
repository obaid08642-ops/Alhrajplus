// Remaining contract routes (2026-12-22 broken-routes audit, second slice).
//
// The 60 truly-broken contract routes split three ways: 41 in the staged
// broken-routes slice, 10 of the remaining 19 in open PR #405
// (licence/trust/verification/seriousness/risk-preview/locations-import/
// seller-seriousness), and the 9 left over, which live here:
//   PUT  /api/admin/meetup-stake-disputes/{viewing_id}
//   GET  /api/admin/seo/deal-post/{listing_id}
//   POST /api/admin/users/{uid}/verify
//   POST /api/cron/scheduled-renews
//   GET  /api/auth/{snapchat,x}/callback-redirect (phase1-routes.ts,
//        before its authenticated fallthrough 401s guests)
//   GET  /api/listings/{listing_id}/why-we-warn
//   GET  /api/sold-prices/history
//   (GET /api/admin/kyc/{id}/document/{side} is fixed in phase5-trust.ts,
//    where its handler already lived but leaked the raw R2 key.)
// Plus the broken-routes routes #405 does not cover, so that stage can be
// dropped instead of raised as a duplicate of #405:
//   POST /api/tools/finance-calculator, POST /api/push/register,
//   POST|DELETE /api/push/unregister, GET /api/admin/contact-messages,
//   PATCH /api/admin/contact-messages/{id}, GET /api/admin/logs.
//
// Dispatch: handlePhase5AdminRoute calls this first (that dispatcher is
// admin/cron/meta and sits before Phase 6/7/listings), which avoids
// touching workers/src/index.ts while #405 also edits it. Move the call
// into index.ts once #405 merges. Returns null for everything not owned.
//
// Semantics notes (reviewed against contracts/snapshots + schema):
// - Meetup stake dispute (S06 legacy settlement only): the stake
//   economy is removed; this queue exists solely to REFUND old stakes
//   via the same idempotency key phase4-offers uses. A burn decision
//   is refused — nothing is ever forfeited. No money/escrow/guarantee.
// - Admin verify records an identity verification review (same table and
//   KYC-flag badge rule as PUT identity-verification); it never invents a
//   badge while KYC_ENABLED is off.
// - Sold prices: aggregate only, both-parties-confirmed deals, gated at
//   >=5 deals from >=3 distinct sellers in 180 days; below the gate the
//   answer is available=false with aggregate=null, never raw deals.
// - Why-we-warn: factual seller/listing signals with a no-accusation
//   note; report counts only surface at >=3 non-dismissed reports.
// - Callback-redirect: same-origin 302 to /auth/callback carrying only
//   provider + bounded code/state/error; any caller-supplied redirect
//   target is ignored (no open redirect).
// - Finance calculator: illustrative arithmetic on the caller's numbers.
import { applyAdminMfaDowngrade } from './admin-gate.ts';
import { OG_IMAGE_PATH } from './og-image.ts';
import type { Env } from './env.ts';
import { jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { formatMinor } from './currency.mjs';
import { authenticateRequest } from './auth-routes.ts';
import {
  authRequiredBody, dbForCountry, isSupportedCountry, SUPPORTED_COUNTRIES,
} from './logic.mjs';
import { hasRiskHoldFlag, nextExpiryMs, renewGate } from './listings.mjs';

type Row = Record<string, unknown>;
const DAY = 86_400_000;

const OWNED_EXACT: Record<string, string[]> = {
  '/api/tools/finance-calculator': ['POST'],
  '/api/push/register': ['POST'],
  '/api/push/unregister': ['POST', 'DELETE'],
  '/api/admin/contact-messages': ['GET'],
  '/api/admin/logs': ['GET'],
  '/api/cron/scheduled-renews': ['POST'],
  '/api/sold-prices/history': ['GET'],
};
const OWNED_PATTERNS: Array<{ re: RegExp; methods: string[]; kind: string }> = [
  { re: /^\/api\/admin\/meetup-stake-disputes\/([^/]+)$/, methods: ['PUT'], kind: 'meetup-dispute' },
  { re: /^\/api\/admin\/seo\/deal-post\/([^/]+)$/, methods: ['GET'], kind: 'deal-post' },
  { re: /^\/api\/admin\/users\/([^/]+)\/verify$/, methods: ['POST'], kind: 'admin-verify' },
  { re: /^\/api\/admin\/contact-messages\/([^/]+)$/, methods: ['PATCH'], kind: 'contact-item' },
  { re: /^\/api\/listings\/([^/]+)\/why-we-warn$/, methods: ['GET'], kind: 'why-we-warn' },
];

const INVISIBLE_RE =
  /[\u0000-\u0020\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const CTRL_RE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const cleanId = (raw: unknown, max = 128): string | null => {
  if (typeof raw !== 'string') return null;
  let v = raw;
  try { v = decodeURIComponent(raw); } catch { return null; }
  return v.length >= 1 && v.length <= max && !INVISIBLE_RE.test(v) &&
    !v.includes('/') && !v.includes('\\') ? v : null;
};
const isRow = (v: unknown): v is Row =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (code: string, status = 400): Response => errorJson(status, code, code);
const notFoundRow = (what = 'not_found'): Response => errorJson(404, what, what);
const safeCount = (raw: unknown): number => {
  const n = typeof raw === 'bigint' ? Number(raw)
    : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0
    ? Math.trunc(n) : 0;
};
const changesOf = (run: unknown): number =>
  safeCount(isRow(run) && isRow(run.meta) ? run.meta.changes : null);
const rowsOf = (res: unknown): Row[] =>
  isRow(res) && Array.isArray(res.results)
    ? res.results.filter(isRow) as Row[] : [];
const str = (v: unknown, max = 500): string | null =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max &&
  !CTRL_RE.test(v) ? v.trim() : null;

async function readBody(request: Request): Promise<Row | null> {
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).length > 65_536) return null;
    if (text.trim() === '') return {};
    const parsed: unknown = JSON.parse(text);
    return isRow(parsed) ? parsed : null;
  } catch { return null; }
}

interface Actor { db: D1Database; user: Row; country: string; role: string; adminMfaBlocked?: boolean }

async function requireActor(
  request: Request, env: Env, pathname: string,
): Promise<Actor | Response> {
  const auth = await authenticateRequest(request, env);
  if (auth.state === 'unverifiable') {
    return errorJson(503, 'provider_not_configured', 'provider_not_configured');
  }
  if (auth.state !== 'valid') {
    return jsonNoStore(authRequiredBody('personal', pathname), 401);
  }
  const claims = auth.claims as unknown as Row;
  const sub = cleanId(claims.sub);
  const country = typeof claims.country === 'string' &&
    isSupportedCountry(claims.country) ? claims.country : null;
  const role = typeof claims.role === 'string' ? claims.role : '';
  if (!sub || !country || !['user', 'moderator', 'admin'].includes(role)) {
    return jsonNoStore(authRequiredBody('personal', pathname), 401);
  }
  const db = dbForCountry(env, country);
  if (!db || typeof db.prepare !== 'function') {
    return errorJson(503, 'db_not_configured', 'db_not_configured');
  }
  const user: unknown = await db.prepare(
    'SELECT id, country_code, display_name, role, status, created_at, ' +
    'email_verified_at, phone_verified_at, identity_verified_at ' +
    'FROM users WHERE id = ? AND deleted_at IS NULL',
  ).bind(sub).first<Row>();
  if (!isRow(user) || user.id !== sub || user.country_code !== country ||
      user.status !== 'active' || user.role !== role) {
    return jsonNoStore(authRequiredBody('personal', pathname), 401);
  }
  const adminMfaBlocked = applyAdminMfaDowngrade(env, auth, user as { role?: unknown });
  return { db, user, country, role: adminMfaBlocked ? 'user' : role, adminMfaBlocked };
}

async function requireAdmin(
  request: Request, env: Env, pathname: string,
): Promise<Actor | Response> {
  const actor = await requireActor(request, env, pathname);
  if (actor instanceof Response) return actor;
  if (actor.adminMfaBlocked) return bad('admin_mfa_required', 403);
  if (actor.role !== 'admin') return bad('admin_required', 403);
  return actor;
}

/** Explicit country in query/body must equal the account country. */
function countryConflict(url: URL, body: Row | null, country: string): boolean {
  // Every alias and every repeat must agree with the account
  // country; checking only the first country_code let a second
  // ?cc=EG (or body cc) slip past the conflict fence.
  for (const name of ['country_code', 'country', 'cc']) {
    for (const q of url.searchParams.getAll(name)) {
      if (q.trim() !== '' && q.trim().toUpperCase() !== country) return true;
    }
    const b = body?.[name];
    if (b !== undefined && b !== null && b !== '' &&
        (typeof b !== 'string' || b.trim().toUpperCase() !== country)) {
      return true;
    }
  }
  return false;
}

async function audit(
  actor: Actor, action: string, targetType: string, targetId: string,
  reason: string, details: Row = {},
): Promise<void> {
  await actor.db.prepare(
    'INSERT INTO audit_log (id, country_code, actor_id, actor_kind, action, ' +
    'target_type, target_id, details_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).bind(crypto.randomUUID(), actor.country, actor.user.id, 'admin', action,
    targetType, targetId, JSON.stringify({ reason, ...details }).slice(0, 8192),
    Date.now()).run();
}

// ---------------------------------------------------------------------------
// Public / user routes
// ---------------------------------------------------------------------------
function financeCalculator(body: Row): Response {
  const num = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v
    : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))
      ? Number(v) : null;
  const price = num(body.price);
  const down = num(body.down_payment) ?? 0;
  const rate = num(body.annual_rate_pct);
  const fees = num(body.fees) ?? 0;
  const monthsRaw = num(body.months);
  const months = monthsRaw === null ? 0 : Math.trunc(monthsRaw);
  if (price === null || price <= 0) return bad('price_invalid', 422);
  if (down < 0 || down >= price) return bad('down_payment_invalid', 422);
  if (months < 1 || months > 360) return bad('months_invalid', 422);
  if (rate === null || rate < 0 || rate > 100) return bad('annual_rate_invalid', 422);
  if (fees < 0 || fees > price) return bad('fees_invalid', 422);
  const principal = price - down;
  const monthlyRate = rate / 100 / 12;
  const monthly = monthlyRate === 0 ? principal / months
    : principal * monthlyRate / (1 - (1 + monthlyRate) ** -months);
  const round2 = (n: number): number => Math.round(n * 100) / 100;
  return jsonNoStore({
    illustrative: true,
    label: 'حساب توضيحي بأرقام أدخلتها بنفسك — ليس عرض تمويل ولا موافقة من أي جهة',
    price: round2(price),
    down_payment: round2(down),
    financed_amount: round2(principal),
    months,
    annual_rate_pct: rate,
    fees: round2(fees),
    monthly_payment: round2(monthly),
    total_cost: round2(down + fees + monthly * months),
    total_interest: round2(monthly * months - principal),
  });
}

function pushTokenOf(body: Row | null, url: URL): string | null {
  const raw = body?.expo_token ?? body?.token ?? body?.endpoint ??
    url.searchParams.get('expo_token') ?? url.searchParams.get('token');
  return typeof raw === 'string' && raw.length >= 8 && raw.length <= 2048 &&
    !INVISIBLE_RE.test(raw) ? raw : null;
}

async function pushRegister(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, url.pathname);
  if (actor instanceof Response) return actor;
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  if (countryConflict(url, body, actor.country)) return bad('country_conflict', 409);
  const token = pushTokenOf(body, url);
  if (!token) return bad('token_invalid', 422);
  const platformRaw = typeof body.platform === 'string'
    ? body.platform.trim().toLowerCase() : '';
  if (platformRaw !== '' && !['android', 'ios', 'web'].includes(platformRaw)) {
    return bad('platform_invalid', 422);
  }
  const platform = platformRaw === '' ? 'android' : platformRaw;
  // S26: token transport. VoIP PushKit tokens exist only on iOS and
  // FCM tokens only on Android; a mismatched kind would poison the
  // sender, so it is rejected instead of stored-and-misrouted.
  const kindRaw = typeof body.token_kind === 'string'
    ? body.token_kind.trim().toLowerCase() : '';
  const tokenKind = kindRaw === '' ? (platform === 'web' ? 'web' : 'expo') : kindRaw;
  const kindOk = (tokenKind === 'expo' && platform !== 'web')
    || (tokenKind === 'voip' && platform === 'ios')
    || (tokenKind === 'fcm' && platform === 'android')
    || (tokenKind === 'web' && platform === 'web');
  if (!kindOk) return bad('token_kind_invalid', 422);
  const now = Date.now();
  await actor.db.prepare(
    'INSERT INTO push_subscriptions (id, user_id, country_code, platform, endpoint, token_kind, created_at, last_seen_at) ' +
    'VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(platform, endpoint) DO UPDATE SET user_id = excluded.user_id, ' +
    'country_code = excluded.country_code, token_kind = excluded.token_kind, last_seen_at = excluded.last_seen_at, revoked_at = NULL',
  ).bind(crypto.randomUUID(), actor.user.id, actor.country, platform, token, tokenKind, now, now).run();
  return jsonNoStore({ ok: true, registered: true, platform, token_kind: tokenKind });
}

async function pushUnregister(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, url.pathname);
  if (actor instanceof Response) return actor;
  const body = request.method.toUpperCase() === 'DELETE' ? null : await readBody(request);
  const token = pushTokenOf(body, url);
  if (!token) return bad('token_invalid', 422);
  const run: unknown = await actor.db.prepare(
    'UPDATE push_subscriptions SET revoked_at = ? WHERE user_id = ? AND endpoint = ? AND revoked_at IS NULL',
  ).bind(Date.now(), actor.user.id, token).run();
  return jsonNoStore({ ok: true, unregistered: changesOf(run) > 0 });
}

async function whyWeWarn(
  request: Request, env: Env, url: URL, idRaw: string,
): Promise<Response> {
  const actor = await requireActor(request, env, url.pathname);
  if (actor instanceof Response) return actor;
  const id = cleanId(idRaw);
  if (!id) return notFoundRow('listing_not_found');
  const listing: unknown = await actor.db.prepare(
    'SELECT id, seller_id, country_code, status FROM listings ' +
    'WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(id, actor.country).first<Row>();
  if (!isRow(listing) || listing.id !== id) return notFoundRow('listing_not_found');
  const seller: unknown = await actor.db.prepare(
    'SELECT id, created_at, email_verified_at, phone_verified_at, ' +
    'identity_verified_at FROM users WHERE id = ? AND country_code = ? ' +
    'AND deleted_at IS NULL',
  ).bind(listing.seller_id, actor.country).first<Row>();
  if (!isRow(seller)) return notFoundRow('listing_not_found');
  const now = Date.now();
  const action = 'قابل في مكان عام وافحص قبل أي دفع';
  const reasons: Row[] = [];
  const createdAt = typeof seller.created_at === 'number' ? seller.created_at : now;
  if (now - createdAt < 7 * DAY) {
    reasons.push({ code: 'new_seller_account', label_ar: 'حساب البائع جديد (أقل من أسبوع)', action_ar: action });
  }
  if (!seller.email_verified_at && !seller.phone_verified_at) {
    reasons.push({ code: 'contact_unverified', label_ar: 'بيانات تواصل البائع غير موثّقة', action_ar: action });
  }
  // Identity badge is legally blocked for everyone (S09); warning
  // about its absence would mislead, so it is never a reason.
  const reportRow: unknown = await actor.db.prepare(
    "SELECT COUNT(*) AS n FROM reports WHERE country_code = ? AND status != 'dismissed' " +
    "AND ((target_type = 'user' AND target_id = ?) OR " +
    "(target_type = 'listing' AND target_id IN " +
    '(SELECT id FROM listings WHERE seller_id = ? AND country_code = ?)))',
  ).bind(actor.country, seller.id, seller.id, actor.country).first<Row>();
  if (isRow(reportRow) && safeCount(reportRow.n) >= 3) {
    reasons.push({ code: 'repeated_reports', label_ar: 'بلاغات متكررة على هذا البائع أو إعلاناته', action_ar: action });
  }
  const dealRow: unknown = await actor.db.prepare(
    "SELECT COUNT(*) AS n FROM deal_confirmations WHERE country_code = ? " +
    "AND seller_id = ? AND status = 'confirmed'",
  ).bind(actor.country, seller.id).first<Row>();
  if (!isRow(dealRow) || safeCount(dealRow.n) === 0) {
    reasons.push({ code: 'no_confirmed_deals', label_ar: 'لا صفقات مؤكدة سابقة لهذا البائع على المنصة', action_ar: action });
  }
  return jsonNoStore({
    listing_id: id,
    reasons,
    note: 'تحذير وتوثيق فقط — لا اتهام لشخص ولا ضمان لأحد',
  });
}

async function soldPrices(env: Env, url: URL): Promise<Response> {
  const category = str(url.searchParams.get('category'), 80);
  const subcategory = str(url.searchParams.get('subcategory'), 80);
  const city = str(url.searchParams.get('city'), 120);
  // All country aliases must agree (canonical semantics): the old
  // first-alias-wins read silently served EG for
  // ?country_code=EG&country=SA and ?country=EG&country=SA.
  const ccValues: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    for (const v of url.searchParams.getAll(name)) {
      if (v.trim() !== '') ccValues.push(v.trim().toUpperCase());
    }
  }
  if (new Set(ccValues).size > 1) return bad('country_conflict', 400);
  const ccRaw = ccValues[0] ?? '';
  const fallback = typeof env.DEFAULT_COUNTRY === 'string' &&
    isSupportedCountry(env.DEFAULT_COUNTRY) ? env.DEFAULT_COUNTRY : 'EG';
  const country = ccRaw === '' ? fallback : ccRaw;
  if (!isSupportedCountry(country)) return bad('country_unsupported', 422);
  const gate = {
    basis: 'both_parties_confirmed', min_deals: 5,
    min_distinct_sellers: 3, window_days: 180,
  };
  const base = {
    available: false, aggregate: null, category, subcategory, city,
    country_code: country, gate,
  };
  const db = dbForCountry(env, country);
  if (!db || typeof db.prepare !== 'function') {
    return errorJson(503, 'db_not_configured', 'db_not_configured');
  }
  const resolveCategory = async (value: string | null): Promise<string | null> => {
    if (!value) return null;
    const row: unknown = await db.prepare(
      'SELECT id FROM categories WHERE country_code = ? AND (id = ? OR slug = ?) LIMIT 1',
    ).bind(country, value, value).first<Row>();
    return isRow(row) && typeof row.id === 'string' ? row.id : null;
  };
  const categoryId = await resolveCategory(subcategory ?? category);
  if ((subcategory ?? category) && !categoryId) return jsonNoStore(base);
  let cityId: string | null = null;
  if (city) {
    const row: unknown = await db.prepare(
      'SELECT id FROM locations WHERE country_code = ? AND (id = ? OR slug = ? OR name_ar = ?) LIMIT 1',
    ).bind(country, city, city, city).first<Row>();
    cityId = isRow(row) && typeof row.id === 'string' ? row.id : null;
    if (!cityId) return jsonNoStore(base);
  }
  const clauses = [
    'country_code = ?', "status = 'confirmed'", 'confirmed_at IS NOT NULL',
    'confirmed_at >= ?', 'final_price_minor > 0',
  ];
  const binds: unknown[] = [country, Date.now() - gate.window_days * DAY];
  if (categoryId) { clauses.push('category_id = ?'); binds.push(categoryId); }
  if (cityId) { clauses.push('city_id = ?'); binds.push(cityId); }
  const res: unknown = await db.prepare(
    'SELECT seller_id, final_price_minor, currency_code FROM deal_confirmations ' +
    `WHERE ${clauses.join(' AND ')} ORDER BY final_price_minor ASC LIMIT 5000`,
  ).bind(...binds).all<Row>();
  const deals = rowsOf(res).filter((r) =>
    typeof r.final_price_minor === 'number' && r.final_price_minor > 0 &&
    typeof r.seller_id === 'string');
  const sellers = new Set(deals.map((r) => r.seller_id as string));
  if (deals.length < gate.min_deals || sellers.size < gate.min_distinct_sellers) {
    return jsonNoStore({ ...base, deals: deals.length, distinct_sellers: sellers.size });
  }
  const prices = deals.map((r) => r.final_price_minor as number).sort((a, b) => a - b);
  const mid = Math.floor(prices.length / 2);
  const median = prices.length % 2 === 1 ? prices[mid]!
    : Math.round((prices[mid - 1]! + prices[mid]!) / 2);
  const currency = typeof deals[0]?.currency_code === 'string'
    ? deals[0].currency_code : null;
  return jsonNoStore({
    ...base,
    available: true,
    deals: deals.length,
    distinct_sellers: sellers.size,
    aggregate: {
      median_price_minor: median,
      avg_price_minor: Math.round(prices.reduce((a, b) => a + b, 0) / prices.length),
      min_price_minor: prices[0],
      max_price_minor: prices[prices.length - 1],
      currency_code: currency,
    },
  });
}

// ---------------------------------------------------------------------------
// Admin / cron routes
// ---------------------------------------------------------------------------
async function adminContactMessages(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireAdmin(request, env, url.pathname);
  if (actor instanceof Response) return actor;
  if (countryConflict(url, null, actor.country)) return bad('country_conflict', 409);
  const status = url.searchParams.get('status');
  if (status !== null && !['open', 'answered', 'closed'].includes(status)) {
    return bad('status_invalid', 422);
  }
  const offsetRaw = url.searchParams.get('offset');
  if (offsetRaw !== null && !/^\d{1,9}$/.test(offsetRaw)) return bad('offset_invalid', 422);
  const offset = offsetRaw === null ? 0 : Math.min(Number(offsetRaw), 100_000);
  const where = status ? 'country_code = ? AND status = ?' : 'country_code = ?';
  const binds = status ? [actor.country, status] : [actor.country];
  const res: unknown = await actor.db.prepare(
    'SELECT id, country_code, user_id, name, email, subject, category, message, status, created_at, updated_at ' +
    `FROM contact_messages WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT 50 OFFSET ?`,
  ).bind(...binds, offset).all<Row>();
  const items = rowsOf(res).filter((r) => r.country_code === actor.country);
  const countsRes: unknown = await actor.db.prepare(
    'SELECT status, COUNT(*) AS n FROM contact_messages WHERE country_code = ? GROUP BY status',
  ).bind(actor.country).all<Row>();
  const counts: Row = { open: 0, answered: 0, closed: 0 };
  let total = 0;
  for (const r of rowsOf(countsRes)) {
    if (typeof r.status === 'string' && r.status in counts) {
      counts[r.status] = safeCount(r.n);
      total += safeCount(r.n);
    }
  }
  return jsonNoStore({ items, counts, total: status ? safeCount(counts[status]) : total });
}

async function adminContactItem(
  request: Request, env: Env, url: URL, idRaw: string,
): Promise<Response> {
  const actor = await requireAdmin(request, env, url.pathname);
  if (actor instanceof Response) return actor;
  const id = cleanId(idRaw);
  if (!id) return notFoundRow();
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  if (countryConflict(url, body, actor.country)) return bad('country_conflict', 409);
  const status = body.status;
  if (typeof status !== 'string' || !['open', 'answered', 'closed'].includes(status)) {
    return bad('status_invalid', 422);
  }
  const run: unknown = await actor.db.prepare(
    'UPDATE contact_messages SET status = ?, updated_at = ? WHERE id = ? AND country_code = ?',
  ).bind(status, Date.now(), id, actor.country).run();
  if (changesOf(run) !== 1) return notFoundRow();
  await audit(actor, 'admin.contact_message.status', 'contact_message', id,
    'admin.contact_message.status', { status });
  return jsonNoStore({ ok: true, id, status });
}

async function adminLogs(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireAdmin(request, env, url.pathname);
  if (actor instanceof Response) return actor;
  if (countryConflict(url, null, actor.country)) return bad('country_conflict', 409);
  const limitRaw = url.searchParams.get('limit');
  if (limitRaw !== null && !/^\d{1,9}$/.test(limitRaw)) return bad('limit_invalid', 422);
  const limit = limitRaw === null ? 200
    : Math.max(1, Math.min(Number(limitRaw), 500));
  const offsetRaw = url.searchParams.get('offset');
  if (offsetRaw !== null && !/^\d{1,9}$/.test(offsetRaw)) return bad('offset_invalid', 422);
  const offset = offsetRaw === null ? 0 : Number(offsetRaw);
  const q = url.searchParams.get('q');
  if (q !== null && (q.length > 100 || /[\u0000-\u001f\u007f]/.test(q))) {
    return bad('q_invalid', 422);
  }
  // Country isolation is exact (S07): NULL-country rows are not a
  // wildcard into every admin's log. Reason + actor_kind are exposed;
  // search is server-side over action/target/actor.
  const binds: unknown[] = [actor.country];
  let sql =
    'SELECT id, country_code, actor_id, actor_kind, action, target_type, ' +
    'target_id, details_json, created_at FROM audit_log WHERE country_code = ?';
  if (q) {
    sql += " AND (action LIKE ? ESCAPE '\\' OR target_id = ? OR actor_id = ?)";
    binds.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`, q, q);
  }
  sql += ' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?';
  const res: unknown = await actor.db.prepare(sql)
    .bind(...binds, limit, offset).all<Row>();
  const items = rowsOf(res)
    .filter((r) => r.country_code === actor.country)
    .map((r) => {
      let reason: string | null = null;
      if (typeof r.details_json === 'string' && r.details_json.length <= 8192) {
        try {
          const parsed: unknown = JSON.parse(r.details_json);
          if (isRow(parsed) && typeof parsed.reason === 'string') {
            reason = parsed.reason.slice(0, 500);
          }
        } catch { reason = null; }
      }
      return {
        id: r.id, action: r.action, admin_id: r.actor_id ?? null,
        actor_id: r.actor_id ?? null, actor_kind: r.actor_kind ?? null,
        reason,
        target_type: r.target_type ?? null, target_id: r.target_id ?? null,
        country_code: r.country_code ?? null, ts: r.created_at,
        created_at: r.created_at,
      };
    });
  return jsonNoStore(items);
}

async function adminVerify(
  request: Request, env: Env, url: URL, idRaw: string,
): Promise<Response> {
  const actor = await requireAdmin(request, env, url.pathname);
  if (actor instanceof Response) return actor;
  const uid = cleanId(idRaw);
  if (!uid) return notFoundRow('user_not_found');
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  if (countryConflict(url, body, actor.country)) return bad('country_conflict', 409);
  if (body.verified !== undefined && typeof body.verified !== 'boolean') {
    return bad('verified_invalid', 422);
  }
  const verified = body.verified !== false;
  const reason = str(body.reason, 500);
  const user: unknown = await actor.db.prepare(
    'SELECT id FROM users WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(uid, actor.country).first<Row>();
  if (!isRow(user) || user.id !== uid) return notFoundRow('user_not_found');
  if (verified) {
    return errorJson(403, 'identity_badge_legally_blocked',
      'identity_badge_legally_blocked');
  }
  const kycOn = false;
  const badgeVisible: number = 0;
  const now = Date.now();
  await actor.db.prepare(
    'INSERT INTO verification_reviews (id, country_code, user_id, kind, status, badge_visible, reviewer_id, reason, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(user_id, kind) DO UPDATE SET status = excluded.status, badge_visible = excluded.badge_visible, ' +
    'reviewer_id = excluded.reviewer_id, reason = excluded.reason, updated_at = excluded.updated_at',
  ).bind(crypto.randomUUID(), actor.country, uid, 'identity',
    verified ? 'approved' : 'rejected', badgeVisible, actor.user.id,
    reason, now, now).run();
  const run: unknown = await actor.db.prepare(
    'UPDATE users SET identity_verified_at = ?, updated_at = ? WHERE id = ? AND country_code = ?',
  ).bind(badgeVisible ? now : null, now, uid, actor.country).run();
  await audit(actor, 'admin.users.verify', 'user', uid,
    reason ?? 'admin.users.verify', { verified, badge_visible: badgeVisible === 1 });
  return jsonNoStore({
    updated: changesOf(run), user_id: uid,
    verified: badgeVisible === 1, kyc_enabled: kycOn,
  });
}

async function meetupDispute(
  request: Request, env: Env, url: URL, idRaw: string,
): Promise<Response> {
  const actor = await requireAdmin(request, env, url.pathname);
  if (actor instanceof Response) return actor;
  const viewingId = cleanId(idRaw);
  if (!viewingId) return notFoundRow('viewing_not_found');
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  if (countryConflict(url, body, actor.country)) return bad('country_conflict', 409);
  const decision = body.decision;
  // S06: refund is the only settlement; burn/forfeit is removed.
  if (decision !== 'refund') return bad('decision_invalid', 422);
  const role = body.role;
  if (role !== undefined && role !== 'buyer' && role !== 'seller') {
    return bad('role_invalid', 422);
  }
  const reason = str(body.reason, 500);
  if (!reason) return bad('reason_required', 422);
  const viewing: unknown = await actor.db.prepare(
    'SELECT id, buyer_id, seller_id, stake_status, no_show_json ' +
    'FROM viewing_appointments WHERE id = ? AND country_code = ?',
  ).bind(viewingId, actor.country).first<Row>();
  if (!isRow(viewing) || viewing.id !== viewingId) {
    return errorJson(409, 'dispute_not_found_or_resolved', 'الاعتراض غير موجود أو حُسم');
  }
  const stakeRes: unknown = await actor.db.prepare(
    "SELECT viewing_id, role, user_id, amount, status FROM viewing_stakes " +
    "WHERE viewing_id = ? AND country_code = ? AND status <> 'refunded'" +
    (role ? ' AND role = ?' : ''),
  ).bind(...(role ? [viewingId, actor.country, role] : [viewingId, actor.country]))
    .all<Row>();
  const stakes = rowsOf(stakeRes).filter((s) =>
    (s.role === 'buyer' || s.role === 'seller') &&
    typeof s.user_id === 'string' && typeof s.amount === 'number' &&
    [5, 10, 20].includes(s.amount));
  if (stakes.length === 0) {
    return errorJson(409, 'dispute_not_found_or_resolved', 'الاعتراض غير موجود أو حُسم');
  }
  const now = Date.now();
  const settled: Row[] = [];
  for (const stake of stakes) {
    const userId = stake.user_id as string;
    const amount = stake.amount as number;
    {
      const hold: unknown = await actor.db.prepare(
        'SELECT id FROM coins_ledger WHERE idempotency_key = ?',
      ).bind(`meetup_stake_hold:${viewingId}:${userId}`).first<Row>();
      if (isRow(hold)) {
        const balRow: unknown = await actor.db.prepare(
          'SELECT COALESCE(SUM(delta), 0) AS balance FROM coins_ledger ' +
          'WHERE user_id = ? AND country_code = ?',
        ).bind(userId, actor.country).first<Row>();
        const balance = isRow(balRow) && typeof balRow.balance === 'number'
          ? balRow.balance : 0;
        await actor.db.prepare(
          'INSERT OR IGNORE INTO coins_ledger (id, user_id, country_code, delta, ' +
          'balance_after, reason, ref_type, ref_id, idempotency_key, created_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ).bind(crypto.randomUUID(), userId, actor.country, amount,
          balance + amount, 'meetup_stake_refund', 'viewing', viewingId,
          `meetup_stake_refund:${viewingId}:${userId}`, now).run();
      }
      await actor.db.prepare(
        "UPDATE viewing_stakes SET status = 'refunded', settled_at = ? " +
        "WHERE viewing_id = ? AND role = ? AND status <> 'refunded'",
      ).bind(now, viewingId, stake.role).run();
    }
    settled.push({ role: stake.role, user_id: userId, amount, status: 'refunded' });
  }
  const remainRow: unknown = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM viewing_stakes WHERE viewing_id = ? ' +
    "AND status <> 'refunded'",
  ).bind(viewingId).first<Row>();
  const remaining = isRow(remainRow) ? safeCount(remainRow.n) : 1;
  const stakeStatus = remaining === 0 ? 'settled' : 'disputed';
  await actor.db.prepare(
    'UPDATE viewing_appointments SET stake_status = ?, updated_at = ? WHERE id = ?',
  ).bind(stakeStatus, now, viewingId).run();
  await audit(actor, 'admin.meetup_stake_dispute.decide', 'viewing', viewingId,
    reason, { decision, settled: settled.length });
  return jsonNoStore({
    viewing_id: viewingId, decision, settled, stake_status: stakeStatus,
  });
}

async function dealPost(
  request: Request, env: Env, url: URL, idRaw: string,
): Promise<Response> {
  const actor = await requireAdmin(request, env, url.pathname);
  if (actor instanceof Response) return actor;
  if (countryConflict(url, null, actor.country)) return bad('country_conflict', 409);
  const id = cleanId(idRaw);
  if (!id) return notFoundRow('listing_not_found');
  const channelRaw = (url.searchParams.get('channel') ?? 'whatsapp').toLowerCase();
  if (!['whatsapp', 'facebook', 'telegram', 'x'].includes(channelRaw)) {
    return bad('channel_invalid', 422);
  }
  const langRaw = (url.searchParams.get('lang') ?? 'ar').toLowerCase();
  if (!['ar', 'en'].includes(langRaw)) return bad('lang_invalid', 422);
  const listing: unknown = await actor.db.prepare(
    'SELECT id, slug, title, price_minor, currency_code, status, country_code ' +
    'FROM listings WHERE (id = ? OR slug = ?) AND country_code = ? AND deleted_at IS NULL',
  ).bind(id, id, actor.country).first<Row>();
  if (!isRow(listing) || typeof listing.title !== 'string') {
    return notFoundRow('listing_not_found');
  }
  const base = (env.PUBLIC_SITE_URL ?? '').trim().replace(/\/+$/, '');
  const configured = /^https?:\/\/[^\s/]+/.test(base);
  const slug = typeof listing.slug === 'string' && listing.slug !== ''
    ? listing.slug : String(listing.id);
  const listingUrl = configured
    ? `${base}/listing/${encodeURIComponent(slug)}?utm_source=deal_post&utm_medium=${channelRaw}`
    : `/listing/${encodeURIComponent(slug)}`;
  const priceText = typeof listing.price_minor === 'number'
    ? ` — ${formatMinor(listing.price_minor, String(listing.currency_code ?? ''))} ${String(listing.currency_code ?? '')}`
    : '';
  const text = langRaw === 'ar'
    ? `${listing.title}${priceText}\n${listingUrl}`
    : `${listing.title}${priceText}\n${listingUrl}`;
  const enc = encodeURIComponent(text);
  const encUrl = encodeURIComponent(listingUrl);
  return jsonNoStore({
    listing_id: listing.id,
    channel: channelRaw,
    lang: langRaw,
    manual_only: true,
    auto_posting: false,
    configured,
    text,
    url: listingUrl,
    image: configured ? `${base}${OG_IMAGE_PATH}` : null,
    share_intents: {
      whatsapp: `https://wa.me/?text=${enc}`,
      facebook: `https://www.facebook.com/sharer/sharer.php?u=${encUrl}`,
      telegram: `https://t.me/share/url?url=${encUrl}&text=${encodeURIComponent(String(listing.title))}`,
      x: `https://twitter.com/intent/tweet?text=${enc}`,
    },
    note: 'نشر يدوي فقط — المنصة لا تنشر تلقائيًا لأي قناة',
  });
}

function cronAuthorized(request: Request, env: Env): Response | null {
  const secret: unknown = env.CRON_SECRET;
  if (typeof secret !== 'string' || secret.trim() === '' || secret.length > 4096) {
    return errorJson(503, 'cron_not_configured', 'cron_not_configured');
  }
  const header = request.headers.get('x-cron-secret')
    ?? (request.headers.get('authorization')?.startsWith('Bearer ')
      ? request.headers.get('authorization')!.slice(7) : null);
  if (!header || header.length !== secret.length) {
    return errorJson(401, 'cron_unauthorized', 'cron_unauthorized');
  }
  let diff = 0;
  for (let i = 0; i < secret.length; i += 1) {
    diff |= header.charCodeAt(i) ^ secret.charCodeAt(i);
  }
  return diff === 0 ? null : errorJson(401, 'cron_unauthorized', 'cron_unauthorized');
}

// Scheduled-renew executor. Sellers can create/list/cancel scheduled
// renews (groupc + s20, web + mobile), but until now the ONLY executor
// was POST /api/cron/scheduled-renews behind CRON_SECRET -- an external
// caller that no Workers-era runbook configures, while every other
// sweep runs from the internal scheduled() cron. Due renews therefore
// sat in 'scheduled' forever and listings were never renewed.
// sweepScheduledRenews is the shared executor: index.ts runs it hourly
// per DB, and the legacy cron endpoint delegates to it (claim-first,
// so the two paths can never renew the same job twice).
export async function sweepScheduledRenews(
  env: Env, db: D1Database, now = Date.now(),
): Promise<{ due: number; done: number; failed: number;
  skipped_not_due: number; skipped_risk_held: number }> {
  const counts = { due: 0, done: 0, failed: 0,
    skipped_not_due: 0, skipped_risk_held: 0 };
  const res: unknown = await db.prepare(
    'SELECT id, user_id, listing_id, country_code FROM scheduled_renews ' +
    "WHERE status = 'scheduled' AND run_at <= ? " +
    'ORDER BY run_at ASC LIMIT 200',
  ).bind(now).all<Row>().catch(() => null);
  const renewedByCountry =
    new Map<string, Array<{ id: string; slug?: unknown }>>();
  for (const job of rowsOf(res)) {
    const jobId = cleanId(job.id);
    const listingId = cleanId(job.listing_id);
    const userId = cleanId(job.user_id);
    const country = typeof job.country_code === 'string' &&
      isSupportedCountry(job.country_code) ? job.country_code : null;
    if (!jobId || !listingId || !userId || !country) {
      counts.failed += 1;
      continue;
    }
    // Atomic claim BEFORE renewing: whichever executor (internal
    // hourly sweep or legacy cron endpoint) flips the job out of
    // 'scheduled' owns it; the other sees 0 changes and skips, so a
    // listing can never be renewed twice for one schedule. Outcomes
    // below only rewrite the claimed row's status/error.
    const claim: unknown = await db.prepare(
      "UPDATE scheduled_renews SET status = 'done', done_at = ? " +
      "WHERE id = ? AND status = 'scheduled'",
    ).bind(now, jobId).run().catch(() => null);
    if (changesOf(claim) !== 1) continue;
    counts.due += 1;
    try {
      const listing: unknown = await db.prepare(
        'SELECT id, slug, status, sort_at, expires_at FROM listings ' +
        'WHERE id = ? AND seller_id = ? ' +
        'AND country_code = ? AND deleted_at IS NULL',
      ).bind(listingId, userId, country).first<Row>();
      const status = isRow(listing) ? listing.status : null;
      if (status !== 'active' && status !== 'expired' && status !== 'paused') {
        await db.prepare(
          "UPDATE scheduled_renews SET status = 'failed', error = ? " +
          'WHERE id = ?',
        ).bind('listing_not_renewable', jobId).run();
        counts.failed += 1;
        continue;
      }
      // Same gates as the owner renew action (2026-12-29): a
      // risk-held listing must never be reactivated by schedule,
      // and one free bump per 24h -- scheduling renews minutes
      // apart (or after a manual renew) is a completed no-op,
      // never a sort_at restamp. Flags read is optional-column
      // safe (pre-0042 DBs have no flag store).
      const flagsRow: unknown = await db.prepare(
        'SELECT moderation_flags_json FROM listings WHERE id = ? ' +
        'AND country_code = ? AND deleted_at IS NULL',
      ).bind(listingId, country).first<Row>().catch(() => null);
      const riskHeld = hasRiskHoldFlag(
        isRow(flagsRow) && typeof flagsRow.moderation_flags_json === 'string'
          ? flagsRow.moderation_flags_json : null);
      const gate = renewGate({
        status: status as string,
        sort_at: isRow(listing) && typeof listing.sort_at === 'number'
          ? listing.sort_at : null,
        expires_at: isRow(listing) && typeof listing.expires_at === 'number'
          ? listing.expires_at : null,
      }, now);
      if (riskHeld || !gate.due) {
        await db.prepare(
          'UPDATE scheduled_renews SET error = ? WHERE id = ?',
        ).bind(riskHeld ? 'risk_held' : 'renew_not_due', jobId).run();
        if (riskHeld) counts.skipped_risk_held += 1;
        else counts.skipped_not_due += 1;
        counts.done += 1;
        continue;
      }
      // Free 24h renew, same transition as the owner renew action.
      const renewed: unknown = await db.prepare(
        "UPDATE listings SET status = 'active', expires_at = ?, renewed_at = ?, " +
        'sort_at = ?, renew_count = renew_count + 1, ' +
        'version = version + 1, updated_at = ? ' +
        'WHERE id = ? AND seller_id = ? AND country_code = ? AND deleted_at IS NULL',
      ).bind(nextExpiryMs(now), now, now, now, listingId, userId, country).run();
      if (changesOf(renewed) !== 1) throw new Error('renew_no_change');
      await db.prepare(
        'UPDATE scheduled_renews SET error = NULL WHERE id = ?',
      ).bind(jobId).run();
      counts.done += 1;
      if (status !== 'active') {
        const rows = renewedByCountry.get(country) ?? [];
        rows.push({ id: listingId,
          slug: isRow(listing) ? listing.slug : null });
        renewedByCountry.set(country, rows);
      }
    } catch {
      counts.failed += 1;
      await db.prepare(
        "UPDATE scheduled_renews SET status = 'failed', error = ? " +
        'WHERE id = ?',
      ).bind('renew_failed', jobId).run().catch(() => null);
    }
  }
  // Scheduled renew returned listings to public view: one IndexNow
  // bulk ping per country (fail-open).
  for (const [country, renewedRows] of renewedByCountry) {
    try {
      const { submitListingsIndexNowBulk } =
        await import('./phase7-seo.ts');
      await submitListingsIndexNowBulk(env, db, country, renewedRows);
    } catch { /* queued rows/drain remain the fallback */ }
  }
  return counts;
}

async function cronScheduledRenews(request: Request, env: Env): Promise<Response> {
  const denied = cronAuthorized(request, env);
  if (denied) return denied;
  const now = Date.now();
  const totals = { due: 0, done: 0, failed: 0,
    skipped_not_due: 0, skipped_risk_held: 0 };
  const seen = new Set<D1Database>();
  for (const country of SUPPORTED_COUNTRIES) {
    let db: D1Database | null | undefined = null;
    try { db = dbForCountry(env, country); } catch { db = null; }
    if (!db || typeof db.prepare !== 'function' || seen.has(db)) continue;
    seen.add(db);
    const swept = await sweepScheduledRenews(env, db, now);
    totals.due += swept.due;
    totals.done += swept.done;
    totals.failed += swept.failed;
    totals.skipped_not_due += swept.skipped_not_due;
    totals.skipped_risk_held += swept.skipped_risk_held;
  }
  return jsonNoStore({ ...totals, ran_at: now });
}

// ---------------------------------------------------------------------------
export async function handleRemainingRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const pathname = url.pathname;
  const method = request.method.toUpperCase() === 'HEAD'
    ? 'GET' : request.method.toUpperCase();
  let kind: string | null = null;
  let idRaw = '';
  const exact = OWNED_EXACT[pathname];
  if (exact) {
    if (!exact.includes(method)) return methodNotAllowed(exact);
    kind = pathname;
  } else {
    for (const p of OWNED_PATTERNS) {
      const m = pathname.match(p.re);
      if (m) {
        if (!p.methods.includes(method)) return methodNotAllowed(p.methods);
        kind = p.kind;
        idRaw = m[1]!;
        break;
      }
    }
  }
  if (kind === null) return null;
  try {
    switch (kind) {
      case '/api/tools/finance-calculator': {
        const body = await readBody(request);
        return body ? financeCalculator(body) : bad('body_invalid');
      }
      case '/api/push/register': return await pushRegister(request, env, url);
      case '/api/push/unregister': return await pushUnregister(request, env, url);
      case '/api/admin/contact-messages': return await adminContactMessages(request, env, url);
      case '/api/admin/logs': return await adminLogs(request, env, url);
      case '/api/cron/scheduled-renews': return await cronScheduledRenews(request, env);
      case '/api/sold-prices/history': return await soldPrices(env, url);
      case 'meetup-dispute': return await meetupDispute(request, env, url, idRaw);
      case 'deal-post': return await dealPost(request, env, url, idRaw);
      case 'admin-verify': return await adminVerify(request, env, url, idRaw);
      case 'contact-item': return await adminContactItem(request, env, url, idRaw);
      case 'why-we-warn': return await whyWeWarn(request, env, url, idRaw);
      default: return null;
    }
  } catch {
    return errorJson(500, 'internal_error', 'internal_error');
  }
}
