// Phase 5 Group C: admin / cron / meta / health routes.
//
// Rules encoded here (plan Phase 5 + owner orders):
//  * admin role required; moderators get only listings/reports/questions.
//  * Country isolation: staff act on their own country by default. An admin
//    may name another supported country explicitly (validated); a moderator
//    naming/ touching another country gets the same 404 as a missing row.
//  * Every mutation writes audit_log with actor + reason (sensitive actions
//    require an explicit reason; others record the action as the reason).
//  * Coins are earned-only: admin grant is audited + idempotent, finance is
//    coins only, no money fields anywhere. Fraud never auto-bans.
//  * KYC flag OFF by default: verification endpoints record the review only;
//    the badge stays invisible unless env KYC_ENABLED === 'true'.
//  * Meta routes already owned by earlier groups return null (see
//    OWNED_META below) so their handlers keep them.
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { requireActor, isActor, resolveRequestCountry, publicCacheHeaders, type Actor } from './listings-routes.ts';
import { dbForCountry, isSupportedCountry, normalizeArabic, SUPPORTED_COUNTRIES } from './logic.mjs';

// Already owned: listings-routes (countries, categories), groupc-routes
// (car-models, car-trims, phone-models, phone-variants, lifecycle,
// taxonomy-legacy-map). /api/health is owned by index.ts.
const OWNED_META = new Set([
  '/api/meta/car-models', '/api/meta/car-trims', '/api/meta/categories',
  '/api/meta/countries', '/api/meta/lifecycle', '/api/meta/phone-models',
  '/api/meta/phone-variants', '/api/meta/taxonomy-legacy-map',
]);

const DAY = 86_400_000;
type Row = Record<string, unknown>;

interface Ctx {
  actor: Actor;
  db: D1Database;
  country: string;
  role: 'admin' | 'moderator';
}

function envFlag(env: Env, name: string): boolean {
  return (env as unknown as Record<string, unknown>)[name] === 'true';
}
function bad(code: string, extra: Row = {}): Response {
  return errorJson(400, code, code, extra);
}
function notFoundRow(what = 'not_found'): Response {
  return errorJson(404, what, what);
}
function safeDecode(s: string): string | null {
  try { return decodeURIComponent(s); } catch { return null; }
}

async function readBody(request: Request): Promise<Row | null> {
  try {
    const text = await request.text();
    if (text.length > 65_536) return null;
    if (text.trim() === '') return {};
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Row) : null;
  } catch { return null; }
}

function str(v: unknown, max = 1000): string | null {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= max ? v.trim() : null;
}
function intIn(v: unknown, min: number, max: number): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null;
}

/** Bounded pagination; malformed values are 400, never silently clamped. */
function paging(url: URL): { limit: number; offset: number } | { error: Response } {
  const rawLimit = url.searchParams.get('limit');
  const rawOffset = url.searchParams.get('offset');
  const rawPage = url.searchParams.get('page');
  let limit = 50;
  let offset = 0;
  if (rawLimit !== null) {
    const n = Number(rawLimit);
    if (!Number.isInteger(n) || n < 1) return { error: bad('limit_invalid') };
    limit = Math.min(n, 100);
  }
  if (rawOffset !== null) {
    const n = Number(rawOffset);
    if (!Number.isInteger(n) || n < 0 || n > 100_000) return { error: bad('offset_invalid') };
    offset = n;
  } else if (rawPage !== null) {
    const n = Number(rawPage);
    if (!Number.isInteger(n) || n < 1 || n > 10_000) return { error: bad('page_invalid') };
    offset = (n - 1) * limit;
  }
  return { limit, offset };
}

function explicitCountry(url: URL, body?: Row): string | null | 'invalid' {
  const values: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    for (const v of url.searchParams.getAll(name)) if (v.trim()) values.push(v.trim().toUpperCase());
  }
  if (body) {
    for (const name of ['country', 'country_code']) {
      const v = body[name];
      if (typeof v === 'string' && v.trim()) values.push(v.trim().toUpperCase());
      else if (v !== undefined && v !== null && typeof v !== 'string') return 'invalid';
    }
  }
  const distinct = [...new Set(values)];
  if (distinct.length === 0) return null;
  if (distinct.length > 1) return 'invalid';
  return isSupportedCountry(distinct[0]) ? distinct[0]! : 'invalid';
}

/**
 * Staff gate. level 'moderator' = moderator or admin; 'admin' = admin only
 * (a moderator on an admin-only route gets 403; a moderator naming another
 * country gets 404 so foreign data is indistinguishable from missing).
 */
async function requireStaff(
  request: Request, env: Env, url: URL,
  level: 'admin' | 'moderator', body?: Row,
): Promise<Ctx | { error: Response }> {
  const actor = await requireActor(request, env, 'admin', url.pathname);
  if (!isActor(actor)) return actor;
  const role = actor.user.role;
  if (role !== 'admin' && role !== 'moderator') {
    return { error: errorJson(403, 'admin_required', 'admin_required') };
  }
  if (level === 'admin' && role !== 'admin') {
    return { error: errorJson(403, 'admin_required', 'admin_required') };
  }
  const explicit = explicitCountry(url, body);
  if (explicit === 'invalid') return { error: bad('country_unsupported') };
  if (explicit && explicit !== actor.user.country_code && role !== 'admin') {
    return { error: notFoundRow() };
  }
  const country = explicit ?? actor.user.country_code;
  const db = dbForCountry(env, country) ?? actor.db;
  return { actor, db, country, role };
}
function isCtx(v: Ctx | { error: Response }): v is Ctx { return !('error' in v); }

async function audit(
  ctx: Ctx, action: string, targetType: string, targetId: string | null,
  reason: string, details: Row = {},
): Promise<void> {
  await ctx.db.prepare(
    'INSERT INTO audit_log (id, country_code, actor_id, actor_kind, action, target_type, target_id, details_json, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    crypto.randomUUID(), ctx.country, ctx.actor.user.id,
    ctx.role === 'admin' ? 'admin' : 'user', action, targetType, targetId,
    JSON.stringify({ reason, ...details }), Date.now(),
  ).run();
}

async function count(db: D1Database, sql: string, ...binds: unknown[]): Promise<number> {
  const row = await db.prepare(sql).bind(...binds).first<{ n: number }>();
  return row?.n ?? 0;
}
async function tableExists(db: D1Database, name: string): Promise<boolean> {
  const row = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name = ?",
  ).bind(name).first<{ name: string }>();
  return row !== null;
}
async function listRows(
  ctx: Ctx, url: URL, sql: string, binds: unknown[],
): Promise<Response> {
  const page = paging(url);
  if ('error' in page) return page.error;
  const { results } = await ctx.db.prepare(`${sql} LIMIT ? OFFSET ?`)
    .bind(...binds, page.limit, page.offset).all<Row>();
  return jsonNoStore({
    items: results, country: ctx.country, limit: page.limit, offset: page.offset,
  });
}

async function getControl(db: D1Database, country: string, key: string): Promise<unknown> {
  try {
    const row = await db.prepare(
      'SELECT value_json FROM admin_controls WHERE country_code = ? AND key = ?',
    ).bind(country, key).first<{ value_json: string }>();
    return row ? JSON.parse(row.value_json) as unknown : null;
  } catch { return null; }
}
async function putControl(ctx: Ctx, key: string, value: unknown): Promise<void> {
  await ctx.db.prepare(
    'INSERT INTO admin_controls (country_code, key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ' +
    'ON CONFLICT(country_code, key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at',
  ).bind(ctx.country, key, JSON.stringify(value), ctx.actor.user.id, Date.now()).run();
}

const DEFAULT_FLAGS: Record<string, boolean> = {
  kyc: false, auctions: true, chat: true, coins: true, referrals: true,
  meetup_stakes: true, ai_assist: true, ads: true,
};
async function featureFlags(env: Env, db: D1Database, country: string): Promise<Record<string, boolean>> {
  const stored = await getControl(db, country, 'feature_flags');
  const flags = { ...DEFAULT_FLAGS };
  if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
    for (const [k, v] of Object.entries(stored as Row)) {
      if (typeof v === 'boolean' && /^[a-z0-9_]{1,60}$/.test(k)) flags[k] = v;
    }
  }
  // KYC can only be turned on by the env flag, never by a stored control.
  flags.kyc = envFlag(env, 'KYC_ENABLED');
  return flags;
}

// ---------------------------------------------------------------------------
// Read-only aggregates
// ---------------------------------------------------------------------------
async function countryCounts(db: D1Database, country: string, now: number): Promise<Row> {
  const [users, listings, active, pending, reportsOpen, coinsOut, questionsPending] =
    await Promise.all([
      count(db, 'SELECT COUNT(*) n FROM users WHERE country_code = ? AND deleted_at IS NULL', country),
      count(db, 'SELECT COUNT(*) n FROM listings WHERE country_code = ? AND deleted_at IS NULL', country),
      count(db, "SELECT COUNT(*) n FROM listings WHERE country_code = ? AND status = 'active' AND deleted_at IS NULL", country),
      count(db, "SELECT COUNT(*) n FROM listings WHERE country_code = ? AND status = 'pending_review' AND deleted_at IS NULL", country),
      count(db, "SELECT COUNT(*) n FROM reports WHERE country_code = ? AND status IN ('open','reviewing')", country),
      count(db, 'SELECT COALESCE(SUM(delta),0) n FROM coins_ledger WHERE country_code = ?', country),
      count(db, "SELECT COUNT(*) n FROM listing_questions WHERE country_code = ? AND moderation_state = 'pending'", country),
    ]);
  void now;
  return {
    country, users, listings, listings_active: active, listings_pending: pending,
    reports_open: reportsOpen, coins_outstanding: coinsOut,
    questions_pending: questionsPending,
  };
}

async function overview(ctx: Ctx): Promise<Response> {
  return jsonNoStore({ ...(await countryCounts(ctx.db, ctx.country, Date.now())), generated_at: Date.now() });
}

async function countryOverview(request: Request, env: Env, url: URL): Promise<Response> {
  const ctx = await requireStaff(request, env, url, 'admin');
  if (!isCtx(ctx)) return ctx.error;
  const explicit = explicitCountry(url);
  const countries = explicit && explicit !== 'invalid' ? [explicit] : [...SUPPORTED_COUNTRIES];
  const items: Row[] = [];
  for (const cc of countries) {
    const db = dbForCountry(env, cc);
    if (!db) { items.push({ country: cc, db_configured: false }); continue; }
    try { items.push({ ...(await countryCounts(db, cc, Date.now())), db_configured: true }); }
    catch { items.push({ country: cc, db_configured: true, error: 'query_failed' }); }
  }
  return jsonNoStore({ items, generated_at: Date.now() });
}

async function stats(ctx: Ctx): Promise<Response> {
  const now = Date.now();
  const base = await countryCounts(ctx.db, ctx.country, now);
  const [newUsers7d, newListings7d, banned, moderators, admins] = await Promise.all([
    count(ctx.db, 'SELECT COUNT(*) n FROM users WHERE country_code = ? AND created_at >= ?', ctx.country, now - 7 * DAY),
    count(ctx.db, 'SELECT COUNT(*) n FROM listings WHERE country_code = ? AND created_at >= ?', ctx.country, now - 7 * DAY),
    count(ctx.db, "SELECT COUNT(*) n FROM users WHERE country_code = ? AND status = 'banned'", ctx.country),
    count(ctx.db, "SELECT COUNT(*) n FROM users WHERE country_code = ? AND role = 'moderator' AND deleted_at IS NULL", ctx.country),
    count(ctx.db, "SELECT COUNT(*) n FROM users WHERE country_code = ? AND role = 'admin' AND deleted_at IS NULL", ctx.country),
  ]);
  return jsonNoStore({
    ...base, new_users_7d: newUsers7d, new_listings_7d: newListings7d,
    users_banned: banned, team: { moderators, admins }, generated_at: now,
  });
}

function daysParam(url: URL): number | null {
  const raw = url.searchParams.get('days');
  if (raw === null) return 30;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 90 ? n : null;
}

async function analytics(ctx: Ctx, url: URL, kind: string): Promise<Response> {
  const days = daysParam(url);
  if (days === null) return bad('days_invalid');
  const since = Date.now() - days * DAY;
  if (kind === 'overview') {
    const [users, listings, searches, views, clicks] = await Promise.all([
      count(ctx.db, 'SELECT COUNT(*) n FROM users WHERE country_code = ? AND created_at >= ?', ctx.country, since),
      count(ctx.db, 'SELECT COUNT(*) n FROM listings WHERE country_code = ? AND created_at >= ?', ctx.country, since),
      count(ctx.db, 'SELECT COUNT(*) n FROM search_events WHERE country_code = ? AND created_at >= ?', ctx.country, since),
      count(ctx.db, "SELECT COUNT(*) n FROM listing_counter_events WHERE country_code = ? AND kind = 'view' AND created_at >= ?", ctx.country, since),
      count(ctx.db, "SELECT COUNT(*) n FROM listing_counter_events WHERE country_code = ? AND kind = 'click' AND created_at >= ?", ctx.country, since),
    ]);
    const { results: daily } = await ctx.db.prepare(
      'SELECT CAST(created_at / 86400000 AS INTEGER) AS day, COUNT(*) AS listings FROM listings ' +
      'WHERE country_code = ? AND created_at >= ? GROUP BY day ORDER BY day ASC LIMIT 92',
    ).bind(ctx.country, since).all<Row>();
    return jsonNoStore({
      country: ctx.country, days, new_users: users, new_listings: listings,
      searches, listing_views: views, listing_clicks: clicks, daily_listings: daily,
    });
  }
  if (kind === 'visitors') {
    const [sessions, activeUsers, visitors, pageViews] = await Promise.all([
      count(ctx.db, 'SELECT COUNT(*) n FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.country_code = ? AND s.revoked_at IS NULL AND s.expires_at > ?', ctx.country, Date.now()),
      count(ctx.db, 'SELECT COUNT(DISTINCT s.user_id) n FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.country_code = ? AND s.last_used_at >= ?', ctx.country, since),
      count(ctx.db, 'SELECT COUNT(DISTINCT visitor_hash) n FROM phase5_visitor_events WHERE country_code = ? AND created_at >= ?', ctx.country, since),
      count(ctx.db, 'SELECT COUNT(*) n FROM analytics_events WHERE country_code = ? AND created_at >= ?', ctx.country, since),
    ]);
    return jsonNoStore({
      country: ctx.country, days, active_sessions: sessions,
      active_users: activeUsers, unique_visitors: visitors, analytics_events: pageViews,
      source: 'analytics_events + phase5_visitor_events + sessions',
    });
  }
  // breakdown
  const group = async (sql: string): Promise<Row[]> => {
    const { results } = await ctx.db.prepare(sql).bind(ctx.country).all<Row>();
    return results;
  };
  const [byStatus, byCategory, usersByRole, reportsByReason] = await Promise.all([
    group('SELECT status, COUNT(*) n FROM listings WHERE country_code = ? AND deleted_at IS NULL GROUP BY status ORDER BY n DESC LIMIT 20'),
    group('SELECT category_id, COUNT(*) n FROM listings WHERE country_code = ? AND deleted_at IS NULL GROUP BY category_id ORDER BY n DESC LIMIT 20'),
    group('SELECT role, status, COUNT(*) n FROM users WHERE country_code = ? AND deleted_at IS NULL GROUP BY role, status ORDER BY n DESC LIMIT 20'),
    group('SELECT reason, status, COUNT(*) n FROM reports WHERE country_code = ? GROUP BY reason, status ORDER BY n DESC LIMIT 40'),
  ]);
  return jsonNoStore({
    country: ctx.country, listings_by_status: byStatus, listings_by_category: byCategory,
    users_by_role_status: usersByRole, reports_by_reason_status: reportsByReason,
  });
}

async function financeSummary(ctx: Ctx): Promise<Response> {
  // Coins only — there is no money wallet, top-up or payment path to report.
  const { results: byReason } = await ctx.db.prepare(
    'SELECT reason, COUNT(*) entries, SUM(delta) net, ' +
    'SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END) issued, ' +
    'SUM(CASE WHEN delta < 0 THEN -delta ELSE 0 END) spent ' +
    'FROM coins_ledger WHERE country_code = ? GROUP BY reason ORDER BY entries DESC LIMIT 30',
  ).bind(ctx.country).all<Row>();
  const outstanding = await count(ctx.db,
    'SELECT COALESCE(SUM(delta),0) n FROM coins_ledger WHERE country_code = ?', ctx.country);
  const holders = await count(ctx.db,
    'SELECT COUNT(*) n FROM (SELECT user_id FROM coins_ledger WHERE country_code = ? GROUP BY user_id HAVING SUM(delta) > 0)',
    ctx.country);
  return jsonNoStore({
    country: ctx.country, currency: 'coins', money: null,
    coins_outstanding: outstanding, coin_holders: holders, by_reason: byReason,
  });
}

async function liveInfra(ctx: Ctx, env: Env): Promise<Response> {
  const present = (v: unknown): boolean => v !== undefined && v !== null && v !== '';
  const countryDbs: Record<string, boolean> = {};
  for (const cc of SUPPORTED_COUNTRIES) {
    countryDbs[cc] = present((env as unknown as Row)[`DB_${cc}`]);
  }
  let dbOk = false;
  try { dbOk = (await count(ctx.db, 'SELECT 1 n')) === 1; } catch { dbOk = false; }
  return jsonNoStore({
    country: ctx.country, environment: env.ENVIRONMENT ?? null,
    db_ok: dbOk, shared_db: present(env.DB), country_dbs: countryDbs,
    media_r2: present(env.MEDIA), chat_do: present(env.CHAT_DO),
    auction_do: present(env.AUCTION_DO), cron_secret_configured: present(env.CRON_SECRET),
    kyc_enabled: envFlag(env, 'KYC_ENABLED'),
  });
}

async function monitoringSnapshot(db: D1Database, country: string, now: number, id?: string): Promise<Row> {
  const metrics = await countryCounts(db, country, now);
  const snapId = id ?? `mon:${country}:${Math.floor(now / 3_600_000)}`;
  await db.prepare(
    'INSERT OR IGNORE INTO monitoring_snapshots (id, country_code, ok, metrics_json, checked_at) VALUES (?, ?, 1, ?, ?)',
  ).bind(snapId, country, JSON.stringify(metrics), now).run();
  return { id: snapId, country, ok: true, checked_at: now, metrics };
}

async function monitoring(ctx: Ctx, run: boolean): Promise<Response> {
  if (run) {
    const snap = await monitoringSnapshot(ctx.db, ctx.country, Date.now(), crypto.randomUUID());
    await audit(ctx, 'admin.monitoring.run', 'monitoring', String(snap.id), 'admin_monitoring_run');
    return jsonNoStore(snap);
  }
  const { results } = await ctx.db.prepare(
    'SELECT id, country_code, ok, metrics_json, checked_at FROM monitoring_snapshots ' +
    'WHERE country_code = ? ORDER BY checked_at DESC LIMIT 20',
  ).bind(ctx.country).all<Row>();
  return jsonNoStore({
    country: ctx.country,
    items: results.map((r) => ({
      id: r.id, country: r.country_code, ok: r.ok === 1, checked_at: r.checked_at,
      metrics: JSON.parse(String(r.metrics_json)) as unknown,
    })),
  });
}

// ---------------------------------------------------------------------------
// Config: controls / feature flags / theme / AI / economy / referrals
// ---------------------------------------------------------------------------
async function configGet(ctx: Ctx, env: Env, key: string): Promise<Response> {
  if (key === 'feature_flags') {
    return jsonNoStore({ country: ctx.country, feature_flags: await featureFlags(env, ctx.db, ctx.country) });
  }
  const stored = await getControl(ctx.db, ctx.country, key);
  return jsonNoStore({ country: ctx.country, key, value: stored, configured: stored !== null });
}

async function configPut(
  ctx: Ctx, env: Env, key: string, body: Row, action: string,
): Promise<Response> {
  let value: unknown = body.value ?? body.config ?? body;
  if (key === 'feature_flags') {
    const raw = (body.feature_flags ?? body.value ?? body) as Row;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('feature_flags_invalid');
    const flags: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k === 'reason' || k === 'country' || k === 'country_code') continue;
      if (!/^[a-z0-9_]{1,60}$/.test(k) || typeof v !== 'boolean') return bad('feature_flags_invalid');
      flags[k] = v;
    }
    if (Object.keys(flags).length > 64) return bad('feature_flags_invalid');
    value = flags;
  } else if (key === 'ai_config') {
    const raw = (body.config ?? body.value ?? body) as Row;
    if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') return bad('ai_config_invalid');
    if (raw.provider_order !== undefined &&
        (!Array.isArray(raw.provider_order) || raw.provider_order.length > 8 ||
         raw.provider_order.some((p) => typeof p !== 'string' || p.length > 60))) {
      return bad('ai_config_invalid');
    }
    value = {
      enabled: raw.enabled !== false,
      provider_order: Array.isArray(raw.provider_order) ? raw.provider_order : [],
    };
  } else if (key === 'economy_config' || key === 'referrals_config') {
    // Written to the 0018 economy_config table the coins routes read, with
    // the same key whitelist + ranges. Earned-only: no money knobs exist.
    const ranges: Record<string, [number, number]> = {
      welcome_coins: [0, 10000], publish_coins: [0, 1000],
      referral_coins: [0, 10000], referral_invitee_coins: [0, 10000],
      referral_qualify_days: [0, 365], monthly_earn_cap: [1, 1000000],
      coins_expiry_days: [1, 3650],
    };
    const raw = (body.config ?? body.value ?? body) as Row;
    const clean: Row = {};
    for (const [k, v] of Object.entries(raw)) {
      if (['reason', 'country', 'country_code'].includes(k)) continue;
      if (/(price|money|purchase|topup|payment|wallet)/.test(k)) {
        return bad('config_money_forbidden', { key: k });
      }
      if (k === 'boost_products') {
        if (!Array.isArray(v) || v.length < 1 || v.length > 20) return bad('config_invalid');
        clean[k] = v;
        continue;
      }
      const range = ranges[k];
      if (!range || typeof v !== 'number' || !Number.isInteger(v) ||
          v < range[0] || v > range[1]) return bad('config_invalid', { key: k });
      clean[k] = v;
    }
    if (Object.keys(clean).length === 0) return bad('config_invalid');
    for (const [k, v] of Object.entries(clean)) {
      await ctx.db.prepare(
        'INSERT INTO economy_config (country_code, key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ' +
        'ON CONFLICT(country_code, key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at',
      ).bind(ctx.country, k, JSON.stringify(v), ctx.actor.user.id, Date.now()).run();
    }
    value = clean;
  } else if (key === 'theme') {
    const raw = (body.theme ?? body.value ?? body) as Row;
    const clean: Row = {};
    for (const k of ['primary_color', 'accent_color', 'background_color', 'mode', 'logo_url']) {
      if (raw[k] === undefined) continue;
      const v = str(raw[k], 300);
      if (!v) return bad('theme_invalid');
      if (k.endsWith('_color') && !/^#[0-9a-fA-F]{3,8}$/.test(v)) return bad('theme_invalid');
      if (k === 'mode' && !['light', 'dark', 'auto'].includes(v)) return bad('theme_invalid');
      clean[k] = v;
    }
    value = clean;
  }
  if (JSON.stringify(value).length > 16_384) return bad('value_too_large');
  await putControl(ctx, key, value);
  await audit(ctx, action, 'admin_control', key, str(body.reason, 500) ?? action);
  if (key === 'feature_flags') {
    return jsonNoStore({ country: ctx.country, feature_flags: await featureFlags(env, ctx.db, ctx.country) });
  }
  return jsonNoStore({ country: ctx.country, key, value });
}

async function aiUsage(ctx: Ctx, env: Env, url: URL): Promise<Response> {
  const days = daysParam(url);
  if (days === null) return bad('days_invalid');
  const since = Date.now() - days * DAY;
  const { results: byProvider } = await ctx.db.prepare(
    'SELECT provider, model, feature, COUNT(*) events, SUM(units) units FROM ai_usage_events ' +
    'WHERE country_code = ? AND created_at >= ? GROUP BY provider, model, feature ORDER BY events DESC LIMIT 50',
  ).bind(ctx.country, since).all<Row>();
  const assistantMessages = await count(ctx.db,
    'SELECT COUNT(*) n FROM ai_assistant_messages WHERE country_code = ? AND created_at >= ?',
    ctx.country, since).catch(() => 0);
  // Cost is only reported when the owner configured prices; never invented.
  let pricesConfigured = false;
  if (env.AI_USAGE_PRICES_JSON) {
    try { JSON.parse(env.AI_USAGE_PRICES_JSON); pricesConfigured = true; } catch { pricesConfigured = false; }
  }
  return jsonNoStore({
    country: ctx.country, days, by_provider: byProvider,
    assistant_messages: assistantMessages,
    prices_configured: pricesConfigured,
    estimated_cost: null,
    note: pricesConfigured ? 'unit prices configured; cost rollup not computed here' : 'AI_USAGE_PRICES_JSON not configured',
  });
}

// ---------------------------------------------------------------------------
// Ads + banned words
// ---------------------------------------------------------------------------
const PLACEMENTS = ['home', 'browse', 'listing', 'search', 'banner'];
function validUrl(v: unknown): string | null | 'invalid' {
  if (v === undefined || v === null) return null;
  const s = str(v, 1000);
  if (!s) return 'invalid';
  if (s.startsWith('/')) return s;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? s : 'invalid';
  } catch { return 'invalid'; }
}

async function adsRoute(ctx: Ctx, request: Request, url: URL, aid: string | null): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === 'GET' && aid === null) {
    return listRows(ctx, url,
      'SELECT id, country_code, title, body, ad_type, image_url, link_url, placement, priority, is_active, starts_at, ends_at, impression_count, click_count, created_at, updated_at ' +
      'FROM ads WHERE country_code = ? ORDER BY priority DESC, created_at DESC', [ctx.country]);
  }
  if (method === 'POST' && aid === null) {
    const body = await readBody(request);
    if (!body) return bad('body_invalid');
    const title = str(body.title, 160);
    const placement = typeof body.placement === 'string' ? body.placement : 'home';
    const image = validUrl(body.image_url);
    const link = validUrl(body.link_url);
    if (!title || !PLACEMENTS.includes(placement) || image === 'invalid' || link === 'invalid') {
      return bad('ad_invalid');
    }
    const starts = body.starts_at === undefined || body.starts_at === null ? null : intIn(body.starts_at, 0, 4_102_444_800_000);
    const ends = body.ends_at === undefined || body.ends_at === null ? null : intIn(body.ends_at, 0, 4_102_444_800_000);
    if ((body.starts_at != null && starts === null) || (body.ends_at != null && ends === null) ||
        (starts !== null && ends !== null && ends <= starts)) return bad('ad_invalid');
    const id = crypto.randomUUID();
    const now = Date.now();
    await ctx.db.prepare(
      'INSERT INTO ads (id, country_code, title, body, image_url, link_url, placement, is_active, starts_at, ends_at, created_by, created_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, ctx.country, title, str(body.body, 1000) ?? '', image ?? '', link ?? '', placement,
      body.is_active === false ? 0 : 1, starts, ends, ctx.actor.user.id, now, now).run();
    await audit(ctx, 'admin.ads.create', 'admin_ad', id, str(body.reason, 500) ?? 'admin.ads.create');
    return jsonNoStore({ id, country: ctx.country, title, placement }, 201);
  }
  if (aid !== null && (method === 'PUT' || method === 'DELETE')) {
    const existing = await ctx.db.prepare(
      'SELECT id FROM ads WHERE id = ? AND country_code = ?',
    ).bind(aid, ctx.country).first<Row>();
    if (!existing) return notFoundRow('ad_not_found');
    if (method === 'DELETE') {
      await ctx.db.prepare('DELETE FROM ads WHERE id = ? AND country_code = ?')
        .bind(aid, ctx.country).run();
      await audit(ctx, 'admin.ads.delete', 'admin_ad', aid, url.searchParams.get('reason') ?? 'admin.ads.delete');
      return jsonNoStore({ id: aid, deleted: true });
    }
    const body = await readBody(request);
    if (!body) return bad('body_invalid');
    const sets: string[] = [];
    const binds: unknown[] = [];
    if (body.title !== undefined) {
      const t = str(body.title, 160); if (!t) return bad('ad_invalid');
      sets.push('title = ?'); binds.push(t);
    }
    if (body.body !== undefined) { sets.push('body = ?'); binds.push(str(body.body, 1000) ?? ''); }
    if (body.placement !== undefined) {
      if (typeof body.placement !== 'string' || !PLACEMENTS.includes(body.placement)) return bad('ad_invalid');
      sets.push('placement = ?'); binds.push(body.placement);
    }
    if (body.is_active !== undefined) {
      if (typeof body.is_active !== 'boolean') return bad('ad_invalid');
      sets.push('is_active = ?'); binds.push(body.is_active ? 1 : 0);
    }
    for (const k of ['image_url', 'link_url'] as const) {
      if (body[k] !== undefined) {
        const v = validUrl(body[k]); if (v === 'invalid') return bad('ad_invalid');
        sets.push(`${k} = ?`); binds.push(v ?? '');
      }
    }
    if (sets.length === 0) return bad('ad_invalid');
    sets.push('updated_at = ?'); binds.push(Date.now(), aid, ctx.country);
    await ctx.db.prepare(`UPDATE ads SET ${sets.join(', ')} WHERE id = ? AND country_code = ?`)
      .bind(...binds).run();
    await audit(ctx, 'admin.ads.update', 'admin_ad', aid, str(body.reason, 500) ?? 'admin.ads.update');
    return jsonNoStore({ id: aid, updated: true });
  }
  return methodNotAllowed(aid === null ? ['GET', 'POST'] : ['PUT', 'DELETE']);
}

async function bannedWordsRoute(ctx: Ctx, request: Request, url: URL, wordPath: string | null): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === 'GET') {
    return listRows(ctx, url,
      'SELECT word, created_at FROM banned_words WHERE country_code = ? ORDER BY word ASC',
      [ctx.country]);
  }
  if (method === 'POST') {
    const body = await readBody(request);
    if (!body) return bad('body_invalid');
    const word = str(body.word, 80);
    if (!word) return bad('word_invalid');
    const res = await ctx.db.prepare(
      'INSERT OR IGNORE INTO banned_words (country_code, word, word_norm, created_by, created_at) VALUES (?, ?, ?, ?, ?)',
    ).bind(ctx.country, word, normalizeArabic(word), ctx.actor.user.id, Date.now()).run();
    await audit(ctx, 'admin.banned_words.add', 'banned_word', word, str(body.reason, 500) ?? 'admin.banned_words.add');
    return jsonNoStore({ word, country: ctx.country, created: (res.meta?.changes ?? 0) > 0 }, 201);
  }
  if (method === 'DELETE') {
    let word = wordPath ?? url.searchParams.get('word');
    if (!word) {
      const body = await readBody(request);
      word = body ? str(body.word, 80) : null;
    }
    if (!word || word.length > 80) return bad('word_invalid');
    const res = await ctx.db.prepare(
      'DELETE FROM banned_words WHERE country_code = ? AND word_norm = ?',
    ).bind(ctx.country, normalizeArabic(word)).run();
    if ((res.meta?.changes ?? 0) === 0) return notFoundRow('word_not_found');
    await audit(ctx, 'admin.banned_words.delete', 'banned_word', word, 'admin.banned_words.delete');
    return jsonNoStore({ word, deleted: true });
  }
  return methodNotAllowed(['GET', 'POST', 'DELETE']);
}

// ---------------------------------------------------------------------------
// Coins grant (earned-economy admin grant: audited + idempotent)
// ---------------------------------------------------------------------------
async function coinsGrant(ctx: Ctx, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const userId = str(body.user_id ?? body.target_id, 128);
  const amount = intIn(body.amount, 1, 100_000);
  const reason = str(body.reason, 500);
  const idem = str(body.idempotency_key, 200) ?? request.headers.get('idempotency-key');
  if (!userId || amount === null) return bad('grant_invalid');
  if (!reason) return bad('reason_required');
  if (!idem || idem.length > 200) return bad('idempotency_key_required');
  const target = await ctx.db.prepare(
    'SELECT id, country_code, status, deleted_at FROM users WHERE id = ?',
  ).bind(userId).first<Row>();
  if (!target || target.country_code !== ctx.country || target.deleted_at !== null) {
    return notFoundRow('user_not_found');
  }
  const existing = await ctx.db.prepare(
    'SELECT id, user_id, delta, balance_after, created_at FROM coins_ledger WHERE idempotency_key = ?',
  ).bind(`admin_grant:${idem}`).first<Row>();
  if (existing) {
    if (existing.user_id !== userId || existing.delta !== amount) {
      return errorJson(409, 'idempotency_conflict', 'idempotency_conflict');
    }
    return jsonNoStore({ ...existing, idempotent_replay: true });
  }
  const id = crypto.randomUUID();
  const now = Date.now();
  // Atomic balance chain: balance_after computed inside the INSERT so a
  // concurrent grant cannot fork the ledger.
  const res = await ctx.db.prepare(
    'INSERT INTO coins_ledger (id, user_id, country_code, delta, balance_after, reason, ref_type, ref_id, idempotency_key, created_at) ' +
    'SELECT ?, ?, ?, ?, COALESCE((SELECT SUM(delta) FROM coins_ledger WHERE user_id = ? AND country_code = ?), 0) + ?, ' +
    "'admin_grant', 'admin', ?, ?, ? " +
    'WHERE NOT EXISTS (SELECT 1 FROM coins_ledger WHERE idempotency_key = ?)',
  ).bind(id, userId, ctx.country, amount, userId, ctx.country, amount, ctx.actor.user.id,
    `admin_grant:${idem}`, now, `admin_grant:${idem}`).run();
  if ((res.meta?.changes ?? 0) === 0) {
    const replay = await ctx.db.prepare(
      'SELECT id, user_id, delta, balance_after, created_at FROM coins_ledger WHERE idempotency_key = ?',
    ).bind(`admin_grant:${idem}`).first<Row>();
    return jsonNoStore({ ...replay, idempotent_replay: true });
  }
  const row = await ctx.db.prepare(
    'SELECT id, user_id, delta, balance_after, created_at FROM coins_ledger WHERE id = ?',
  ).bind(id).first<Row>();
  await audit(ctx, 'admin.coins.grant', 'user', userId, reason, { amount, ledger_id: id });
  return jsonNoStore({ ...row, idempotent_replay: false }, 201);
}

// ---------------------------------------------------------------------------
// Users / team / verification
// ---------------------------------------------------------------------------
function maskEmail(email: unknown): string | null {
  if (typeof email !== 'string' || !email.includes('@')) return null;
  const [local, domain] = email.split('@');
  return `${(local ?? '').slice(0, 1)}***@${domain}`;
}

async function usersList(ctx: Ctx, url: URL): Promise<Response> {
  const page = paging(url);
  if ('error' in page) return page.error;
  const binds: unknown[] = [ctx.country];
  let sql = 'SELECT id, country_code, display_name, email, role, status, last_seen_at, created_at ' +
    'FROM users WHERE country_code = ? AND deleted_at IS NULL';
  const status = url.searchParams.get('status');
  const role = url.searchParams.get('role');
  const q = url.searchParams.get('q');
  if (status) {
    if (!['active', 'suspended', 'banned'].includes(status)) return bad('status_invalid');
    sql += ' AND status = ?'; binds.push(status);
  }
  if (role) {
    if (!['user', 'moderator', 'admin'].includes(role)) return bad('role_invalid');
    sql += ' AND role = ?'; binds.push(role);
  }
  if (q) {
    if (q.length > 100) return bad('q_too_long');
    sql += ' AND (display_name LIKE ? OR email LIKE ? OR id = ?)';
    binds.push(`%${q}%`, `%${q}%`, q);
  }
  sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
  const { results } = await ctx.db.prepare(sql).bind(...binds, page.limit, page.offset).all<Row>();
  return jsonNoStore({
    items: results.map((r) => ({ ...r, email: maskEmail(r.email) })),
    country: ctx.country, limit: page.limit, offset: page.offset,
  });
}

async function loadScopedUser(ctx: Ctx, uid: string): Promise<Row | null> {
  const user = await ctx.db.prepare(
    'SELECT id, country_code, display_name, email, phone_e164, role, status, locale, ' +
    'email_verified_at, phone_verified_at, last_seen_at, created_at, updated_at, deleted_at, ' +
    'banned_reason, banned_at, identity_verified_at, licence_verified_at FROM users WHERE id = ?',
  ).bind(uid).first<Row>();
  if (!user || user.country_code !== ctx.country || user.deleted_at !== null) return null;
  return user;
}

async function userGet(ctx: Ctx, uid: string): Promise<Response> {
  const user = await loadScopedUser(ctx, uid);
  if (!user) return notFoundRow('user_not_found');
  const [listings, reportsAgainst, coinBalance] = await Promise.all([
    count(ctx.db, 'SELECT COUNT(*) n FROM listings WHERE seller_id = ? AND country_code = ? AND deleted_at IS NULL', uid, ctx.country),
    count(ctx.db, "SELECT COUNT(*) n FROM reports WHERE target_type = 'user' AND target_id = ? AND country_code = ?", uid, ctx.country),
    count(ctx.db, 'SELECT COALESCE(SUM(delta),0) n FROM coins_ledger WHERE user_id = ? AND country_code = ?', uid, ctx.country),
  ]);
  const { deleted_at: _d, ...pub } = user;
  void _d;
  return jsonNoStore({ ...pub, listings, reports_against: reportsAgainst, coin_balance: coinBalance });
}

async function userBan(ctx: Ctx, request: Request, uid: string, ban: boolean): Promise<Response> {
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const reason = str(body.reason, 500);
  if (ban && !reason) return bad('reason_required');
  if (uid === ctx.actor.user.id) return bad('cannot_ban_self');
  const user = await loadScopedUser(ctx, uid);
  if (!user) return notFoundRow('user_not_found');
  if (ban && user.role === 'admin') return errorJson(403, 'cannot_ban_admin', 'cannot_ban_admin');
  const now = Date.now();
  if (ban) {
    await ctx.db.prepare(
      "UPDATE users SET status = 'banned', banned_reason = ?, banned_at = ?, banned_by = ?, updated_at = ? WHERE id = ? AND country_code = ?",
    ).bind(reason, now, ctx.actor.user.id, now, uid, ctx.country).run();
    await ctx.db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
      .bind(now, uid).run();
  } else {
    await ctx.db.prepare(
      "UPDATE users SET status = 'active', banned_reason = NULL, banned_at = NULL, banned_by = NULL, updated_at = ? WHERE id = ? AND country_code = ?",
    ).bind(now, uid, ctx.country).run();
  }
  await audit(ctx, ban ? 'admin.users.ban' : 'admin.users.unban', 'user', uid,
    reason ?? 'admin.users.unban');
  return jsonNoStore({ id: uid, status: ban ? 'banned' : 'active' });
}

async function verificationPut(
  ctx: Ctx, env: Env, request: Request, uid: string, kind: 'identity' | 'licence',
): Promise<Response> {
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const status = typeof body.status === 'string' ? body.status : '';
  if (!['pending', 'approved', 'rejected'].includes(status)) return bad('status_invalid');
  const reason = str(body.reason, 500);
  const user = await loadScopedUser(ctx, uid);
  if (!user) return notFoundRow('user_not_found');
  const kycOn = envFlag(env, 'KYC_ENABLED');
  const badgeVisible = status === 'approved' && kycOn ? 1 : 0;
  const now = Date.now();
  await ctx.db.prepare(
    'INSERT INTO verification_reviews (id, country_code, user_id, kind, status, badge_visible, reviewer_id, reason, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(user_id, kind) DO UPDATE SET status = excluded.status, badge_visible = excluded.badge_visible, ' +
    'reviewer_id = excluded.reviewer_id, reason = excluded.reason, updated_at = excluded.updated_at',
  ).bind(crypto.randomUUID(), ctx.country, uid, kind, status, badgeVisible,
    ctx.actor.user.id, reason, now, now).run();
  const col = kind === 'identity' ? 'identity_verified_at' : 'licence_verified_at';
  await ctx.db.prepare(`UPDATE users SET ${col} = ?, updated_at = ? WHERE id = ? AND country_code = ?`)
    .bind(badgeVisible ? now : null, now, uid, ctx.country).run();
  await audit(ctx, `admin.users.${kind}_verification`, 'user', uid,
    reason ?? `admin.users.${kind}_verification`, { status, badge_visible: badgeVisible === 1 });
  return jsonNoStore({
    user_id: uid, kind, status, badge_visible: badgeVisible === 1, kyc_enabled: kycOn,
  });
}

async function teamRoute(ctx: Ctx, request: Request, url: URL, uid: string | null, grantByEmail: boolean): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === 'GET' && uid === null && !grantByEmail) {
    return listRows(ctx, url,
      "SELECT id, country_code, display_name, role, status, last_seen_at, created_at FROM users " +
      "WHERE country_code = ? AND role IN ('moderator','admin') AND deleted_at IS NULL ORDER BY role ASC, created_at ASC",
      [ctx.country]);
  }
  if (method !== 'POST') return methodNotAllowed(uid === null && !grantByEmail ? ['GET', 'POST'] : ['POST']);
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const role = typeof body.role === 'string' ? body.role : '';
  if (!['user', 'moderator', 'admin'].includes(role)) return bad('role_invalid');
  let targetId = uid;
  if (grantByEmail) {
    const email = str(body.email, 254)?.toLowerCase();
    if (!email || !email.includes('@')) return bad('email_invalid');
    const found = await ctx.db.prepare(
      'SELECT id FROM users WHERE email = ? AND country_code = ? AND deleted_at IS NULL',
    ).bind(email, ctx.country).first<Row>();
    if (!found) return notFoundRow('user_not_found');
    targetId = String(found.id);
  }
  if (!targetId) return bad('user_required');
  const user = await loadScopedUser(ctx, targetId);
  if (!user) return notFoundRow('user_not_found');
  if (targetId === ctx.actor.user.id && role !== 'admin') return bad('cannot_demote_self');
  if (user.role === 'admin' && role !== 'admin') {
    const admins = await count(ctx.db,
      "SELECT COUNT(*) n FROM users WHERE country_code = ? AND role = 'admin' AND deleted_at IS NULL AND status = 'active'",
      ctx.country);
    if (admins <= 1) return errorJson(409, 'last_admin', 'last_admin');
  }
  await ctx.db.prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ? AND country_code = ?')
    .bind(role, Date.now(), targetId, ctx.country).run();
  await audit(ctx, 'admin.team.role', 'user', targetId,
    str(body.reason, 500) ?? 'admin.team.role', { from: user.role, to: role });
  return jsonNoStore({ id: targetId, role });
}

// ---------------------------------------------------------------------------
// Listings moderation (moderator subset) + questions + reports
// ---------------------------------------------------------------------------
const LISTING_ADMIN_COLS =
  'id, country_code, seller_id, category_id, city_id, title, price_minor, currency_code, ' +
  'status, view_count, favorite_count, comment_count, click_count, boosted_until, is_demo, ' +
  'published_at, expires_at, created_at, updated_at, version';

async function adminListings(ctx: Ctx, url: URL, pendingOnly: boolean): Promise<Response> {
  const page = paging(url);
  if ('error' in page) return page.error;
  const binds: unknown[] = [ctx.country];
  let sql = `SELECT ${LISTING_ADMIN_COLS} FROM listings WHERE country_code = ? AND deleted_at IS NULL`;
  if (pendingOnly) sql += " AND status = 'pending_review'";
  const status = url.searchParams.get('status');
  if (status && !pendingOnly) {
    if (!['draft', 'pending_review', 'active', 'paused', 'sold', 'expired', 'hidden', 'rejected'].includes(status)) {
      return bad('status_invalid');
    }
    sql += ' AND status = ?'; binds.push(status);
  }
  const seller = url.searchParams.get('seller_id');
  if (seller) { sql += ' AND seller_id = ?'; binds.push(seller); }
  const q = url.searchParams.get('q');
  if (q) {
    if (q.length > 100) return bad('q_too_long');
    sql += ' AND title_norm LIKE ?'; binds.push(`%${normalizeArabic(q)}%`);
  }
  sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
  const { results } = await ctx.db.prepare(sql).bind(...binds, page.limit, page.offset).all<Row>();
  return jsonNoStore({ items: results, country: ctx.country, limit: page.limit, offset: page.offset });
}

async function listingLifecycle(ctx: Ctx): Promise<Response> {
  const now = Date.now();
  const { results: byStatus } = await ctx.db.prepare(
    'SELECT status, COUNT(*) n FROM listings WHERE country_code = ? AND deleted_at IS NULL GROUP BY status ORDER BY n DESC',
  ).bind(ctx.country).all<Row>();
  const [expiring24h, boosted, demo] = await Promise.all([
    count(ctx.db, "SELECT COUNT(*) n FROM listings WHERE country_code = ? AND status = 'active' AND expires_at IS NOT NULL AND expires_at > ? AND expires_at <= ?", ctx.country, now, now + DAY),
    count(ctx.db, 'SELECT COUNT(*) n FROM listings WHERE country_code = ? AND boosted_until IS NOT NULL AND boosted_until > ?', ctx.country, now),
    count(ctx.db, 'SELECT COUNT(*) n FROM listings WHERE country_code = ? AND is_demo = 1 AND deleted_at IS NULL', ctx.country),
  ]);
  return jsonNoStore({
    country: ctx.country, by_status: byStatus, expiring_24h: expiring24h,
    boosted_active: boosted, demo_listings: demo,
  });
}

async function loadScopedListing(ctx: Ctx, lid: string): Promise<Row | null> {
  const row = await ctx.db.prepare(
    `SELECT ${LISTING_ADMIN_COLS}, deleted_at FROM listings WHERE id = ?`,
  ).bind(lid).first<Row>();
  if (!row || row.country_code !== ctx.country || row.deleted_at !== null) return null;
  return row;
}

async function listingDecide(ctx: Ctx, request: Request, lid: string, decision: 'approve' | 'reject' | 'delete'): Promise<Response> {
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const reason = str(body.reason, 500);
  const row = await loadScopedListing(ctx, lid);
  if (!row || row.seller_id === ctx.actor.user.id) return notFoundRow('listing_not_found');
  const now = Date.now();
  if (decision === 'delete') {
    await ctx.db.prepare(
      "UPDATE listings SET status = 'deleted', deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ? AND country_code = ?",
    ).bind(now, now, lid, ctx.country).run();
  } else if (decision === 'approve') {
    if (!['pending_review', 'hidden', 'rejected'].includes(String(row.status))) {
      return errorJson(409, 'invalid_transition', 'invalid_transition', { status: row.status });
    }
    await ctx.db.prepare(
      "UPDATE listings SET status = 'active', moderation_reason = ?, moderated_at = ?, moderated_by = ?, " +
      'published_at = COALESCE(published_at, ?), expires_at = ?, sort_at = ?, version = version + 1, updated_at = ? ' +
      'WHERE id = ? AND country_code = ?',
    ).bind(reason, now, ctx.actor.user.id, now, now + 30 * DAY, now, now, lid, ctx.country).run();
  } else {
    if (!['pending_review', 'active', 'hidden'].includes(String(row.status))) {
      return errorJson(409, 'invalid_transition', 'invalid_transition', { status: row.status });
    }
    await ctx.db.prepare(
      "UPDATE listings SET status = 'rejected', moderation_reason = ?, moderated_at = ?, moderated_by = ?, " +
      'version = version + 1, updated_at = ? WHERE id = ? AND country_code = ?',
    ).bind(reason, now, ctx.actor.user.id, now, lid, ctx.country).run();
  }
  await audit(ctx, `admin.listings.${decision}`, 'listing', lid,
    reason ?? `admin.listings.${decision}`, { from_status: row.status });
  return jsonNoStore({ id: lid, decision, status: decision === 'approve' ? 'active' : decision === 'reject' ? 'rejected' : 'deleted' });
}

async function listingsBulkDelete(ctx: Ctx, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const ids = body.ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100 ||
      ids.some((i) => typeof i !== 'string' || i.length > 128)) return bad('ids_invalid');
  if (body.confirm !== true) return bad('confirm_required');
  const reason = str(body.reason, 500);
  if (!reason) return bad('reason_required');
  const unique = [...new Set(ids as string[])];
  const now = Date.now();
  let deleted = 0;
  for (const id of unique) {
    const res = await ctx.db.prepare(
      "UPDATE listings SET status = 'deleted', deleted_at = ?, version = version + 1, updated_at = ? " +
      'WHERE id = ? AND country_code = ? AND deleted_at IS NULL AND seller_id != ?',
    ).bind(now, now, id, ctx.country, ctx.actor.user.id).run();
    deleted += res.meta?.changes ?? 0;
  }
  await audit(ctx, 'admin.listings.bulk_delete', 'listing', null, reason,
    { requested: unique.length, deleted, ids: unique.slice(0, 100) });
  return jsonNoStore({ requested: unique.length, deleted, country: ctx.country });
}

async function demoListingsDelete(ctx: Ctx, request: Request, url: URL): Promise<Response> {
  const body = request.method.toUpperCase() === 'DELETE' ? await readBody(request) : {};
  const confirm = url.searchParams.get('confirm') === 'true' || body?.confirm === true;
  if (!confirm) return bad('confirm_required');
  const now = Date.now();
  const res = await ctx.db.prepare(
    "UPDATE listings SET status = 'deleted', deleted_at = ?, version = version + 1, updated_at = ? " +
    'WHERE country_code = ? AND is_demo = 1 AND deleted_at IS NULL',
  ).bind(now, now, ctx.country).run();
  const deleted = res.meta?.changes ?? 0;
  await audit(ctx, 'admin.demo_listings.delete', 'listing', null,
    (body ? str(body.reason, 500) : null) ?? 'admin.demo_listings.delete', { deleted });
  return jsonNoStore({ deleted, country: ctx.country });
}

async function questionsRoute(ctx: Ctx, request: Request, url: URL, qid: string | null, decision: string | null): Promise<Response> {
  if (qid === null) {
    return listRows(ctx, url,
      'SELECT id, listing_id, country_code, asker_id, question, status, moderation_state, created_at ' +
      "FROM listing_questions WHERE country_code = ? AND moderation_state = 'pending' ORDER BY created_at ASC",
      [ctx.country]);
  }
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const row = await ctx.db.prepare(
    'SELECT id, country_code, asker_id FROM listing_questions WHERE id = ?',
  ).bind(qid).first<Row>();
  if (!row || row.country_code !== ctx.country) return notFoundRow('question_not_found');
  const approve = decision === 'approve';
  const now = Date.now();
  await ctx.db.prepare(
    'UPDATE listing_questions SET moderation_state = ?, status = ?, moderated_by = ?, moderated_at = ?, moderation_reason = ?, updated_at = ? ' +
    'WHERE id = ? AND country_code = ?',
  ).bind(approve ? 'approved' : 'rejected', approve ? 'visible' : 'hidden',
    ctx.actor.user.id, now, str(body.reason, 500), now, qid, ctx.country).run();
  await audit(ctx, `admin.listing_questions.${decision}`, 'listing_question', qid,
    str(body.reason, 500) ?? `admin.listing_questions.${decision}`);
  return jsonNoStore({ id: qid, moderation_state: approve ? 'approved' : 'rejected' });
}

async function reportsRoute(ctx: Ctx, request: Request, url: URL, sub: string | null, rid: string | null, action: string | null): Promise<Response> {
  if (rid !== null && action !== null) {
    const body = await readBody(request);
    if (!body) return bad('body_invalid');
    let status = 'actioned';
    if (action === 'status') {
      status = typeof body.status === 'string' ? body.status : '';
      if (!['open', 'reviewing', 'actioned', 'dismissed'].includes(status)) return bad('status_invalid');
    } else if (body.status !== undefined) {
      if (body.status !== 'actioned' && body.status !== 'dismissed') return bad('status_invalid');
      status = body.status;
    }
    const row = await ctx.db.prepare(
      'SELECT id, country_code, status FROM reports WHERE id = ?',
    ).bind(rid).first<Row>();
    if (!row || row.country_code !== ctx.country) return notFoundRow('report_not_found');
    const now = Date.now();
    const resolved = status === 'actioned' || status === 'dismissed';
    await ctx.db.prepare(
      'UPDATE reports SET status = ?, resolved_by = ?, resolved_at = ? WHERE id = ? AND country_code = ?',
    ).bind(status, resolved ? ctx.actor.user.id : null, resolved ? now : null, rid, ctx.country).run();
    await audit(ctx, `admin.reports.${action}`, 'report', rid,
      str(body.reason, 500) ?? `admin.reports.${action}`, { from: row.status, to: status });
    return jsonNoStore({ id: rid, status });
  }
  if (sub === null) {
    const page = paging(url);
    if ('error' in page) return page.error;
    const binds: unknown[] = [ctx.country];
    let sql = 'SELECT id, country_code, reporter_id, target_type, target_id, reason, details, status, resolved_by, resolved_at, created_at ' +
      'FROM reports WHERE country_code = ?';
    const status = url.searchParams.get('status');
    if (status) {
      if (!['open', 'reviewing', 'actioned', 'dismissed'].includes(status)) return bad('status_invalid');
      sql += ' AND status = ?'; binds.push(status);
    }
    const targetType = url.searchParams.get('target_type');
    if (targetType) { sql += ' AND target_type = ?'; binds.push(targetType); }
    sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
    const { results } = await ctx.db.prepare(sql).bind(...binds, page.limit, page.offset).all<Row>();
    return jsonNoStore({ items: results, country: ctx.country, limit: page.limit, offset: page.offset });
  }
  if (sub === 'center' || sub === 'funnel') {
    const { results: byStatus } = await ctx.db.prepare(
      'SELECT status, COUNT(*) n FROM reports WHERE country_code = ? GROUP BY status',
    ).bind(ctx.country).all<Row>();
    const { results: byReason } = await ctx.db.prepare(
      'SELECT reason, COUNT(*) n FROM reports WHERE country_code = ? GROUP BY reason ORDER BY n DESC LIMIT 10',
    ).bind(ctx.country).all<Row>();
    const total = byStatus.reduce((a, r) => a + Number(r.n), 0);
    const resolved = byStatus
      .filter((r) => r.status === 'actioned' || r.status === 'dismissed')
      .reduce((a, r) => a + Number(r.n), 0);
    return jsonNoStore({
      country: ctx.country, total, by_status: byStatus, by_reason: byReason,
      resolution_rate: total ? Math.round((resolved / total) * 1000) / 1000 : null,
    });
  }
  if (sub === 'search' || sub === 'keyword-evidence') {
    const days = daysParam(url);
    if (days === null) return bad('days_invalid');
    const since = Date.now() - days * DAY;
    const { results: top } = await ctx.db.prepare(
      'SELECT q_norm, COUNT(*) searches FROM search_events WHERE country_code = ? AND created_at >= ? ' +
      'GROUP BY q_norm ORDER BY searches DESC LIMIT 50',
    ).bind(ctx.country, since).all<Row>();
    const out: Row = { country: ctx.country, days, top_searches: top };
    if (sub === 'keyword-evidence') {
      const { results: words } = await ctx.db.prepare(
        'SELECT word, word_norm FROM banned_words WHERE country_code = ? LIMIT 100',
      ).bind(ctx.country).all<Row>();
      const hits: Row[] = [];
      for (const w of words) {
        const n = await count(ctx.db,
          "SELECT COUNT(*) n FROM listings WHERE country_code = ? AND deleted_at IS NULL AND (title_norm LIKE ? OR desc_norm LIKE ?)",
          ctx.country, `%${w.word_norm}%`, `%${w.word_norm}%`);
        hits.push({ word: w.word, listing_hits: n });
      }
      out.banned_word_hits = hits;
    }
    return jsonNoStore(out);
  }
  if (sub === 'listing-quality') {
    const [total, noDesc, noPrice, noPhoto] = await Promise.all([
      count(ctx.db, "SELECT COUNT(*) n FROM listings WHERE country_code = ? AND status = 'active' AND deleted_at IS NULL", ctx.country),
      count(ctx.db, "SELECT COUNT(*) n FROM listings WHERE country_code = ? AND status = 'active' AND deleted_at IS NULL AND length(trim(description)) < 20", ctx.country),
      count(ctx.db, "SELECT COUNT(*) n FROM listings WHERE country_code = ? AND status = 'active' AND deleted_at IS NULL AND price_minor IS NULL AND price_type = 'fixed'", ctx.country),
      count(ctx.db, "SELECT COUNT(*) n FROM listings l WHERE l.country_code = ? AND l.status = 'active' AND l.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM media_assets m WHERE m.listing_id = l.id AND m.deleted_at IS NULL)", ctx.country),
    ]);
    const { results: sample } = await ctx.db.prepare(
      "SELECT id, title, status, created_at FROM listings WHERE country_code = ? AND status = 'active' AND deleted_at IS NULL " +
      'AND (length(trim(description)) < 20 OR (price_minor IS NULL AND price_type = \'fixed\')) ORDER BY created_at DESC LIMIT 50',
    ).bind(ctx.country).all<Row>();
    return jsonNoStore({
      country: ctx.country, active_total: total, short_description: noDesc,
      missing_price: noPrice, missing_photo: noPhoto, sample,
    });
  }
  return notFoundRow();
}

// ---------------------------------------------------------------------------
// Fraud / appeals / trace / disputes / referrals
// ---------------------------------------------------------------------------
async function fraudAlerts(ctx: Ctx, url: URL): Promise<Response> {
  const page = paging(url);
  if ('error' in page) return page.error;
  const { results: stored } = await ctx.db.prepare(
    'SELECT id, country_code, user_id, kind, severity, score, status, created_at FROM fraud_alerts ' +
    'WHERE country_code = ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
  ).bind(ctx.country, page.limit, page.offset).all<Row>();
  // Derived signals (advisory only — a human decides; nothing auto-bans).
  const { results: derived } = await ctx.db.prepare(
    "SELECT target_id AS user_id, COUNT(*) AS open_reports FROM reports " +
    "WHERE country_code = ? AND target_type = 'user' AND status IN ('open','reviewing') " +
    'GROUP BY target_id HAVING COUNT(*) >= 3 ORDER BY open_reports DESC LIMIT 50',
  ).bind(ctx.country).all<Row>();
  return jsonNoStore({
    country: ctx.country, limit: page.limit, offset: page.offset,
    items: stored.map((r) => ({ ...r, source: 'stored' })),
    derived_signals: derived.map((r) => ({
      user_id: r.user_id, kind: 'repeated_reports', open_reports: r.open_reports,
      source: 'derived', auto_action: 'none',
    })),
  });
}

async function appealsList(ctx: Ctx, url: URL, kind: string): Promise<Response> {
  const page = paging(url);
  if ('error' in page) return page.error;
  const binds: unknown[] = [ctx.country, kind];
  let sql = 'SELECT id, country_code, kind, user_id, listing_id, status, reason, decision_reason, decided_by, decided_at, created_at ' +
    'FROM admin_appeals WHERE country_code = ? AND kind = ?';
  const status = url.searchParams.get('status');
  if (status) {
    if (!['pending', 'approved', 'rejected'].includes(status)) return bad('status_invalid');
    sql += ' AND status = ?'; binds.push(status);
  }
  sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
  const { results } = await ctx.db.prepare(sql).bind(...binds, page.limit, page.offset).all<Row>();
  return jsonNoStore({ items: results, country: ctx.country, limit: page.limit, offset: page.offset });
}

async function appealDecide(
  ctx: Ctx, request: Request, appealId: string, kind: string,
): Promise<Response> {
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const decision = typeof body.decision === 'string' ? body.decision
    : typeof body.status === 'string' ? body.status : '';
  const status = decision === 'approve' || decision === 'approved' ? 'approved'
    : decision === 'reject' || decision === 'rejected' ? 'rejected' : null;
  if (!status) return bad('decision_invalid');
  const reason = str(body.reason, 500);
  if (!reason) return bad('reason_required');
  const appeal = await ctx.db.prepare(
    'SELECT id, country_code, kind, user_id, listing_id, status FROM admin_appeals WHERE id = ?',
  ).bind(appealId).first<Row>();
  if (!appeal || appeal.country_code !== ctx.country || appeal.kind !== kind) {
    return notFoundRow('appeal_not_found');
  }
  if (appeal.status !== 'pending') {
    return errorJson(409, 'already_decided', 'already_decided', { status: appeal.status });
  }
  const now = Date.now();
  const res = await ctx.db.prepare(
    "UPDATE admin_appeals SET status = ?, decision_reason = ?, decided_by = ?, decided_at = ?, updated_at = ? " +
    "WHERE id = ? AND country_code = ? AND status = 'pending'",
  ).bind(status, reason, ctx.actor.user.id, now, now, appealId, ctx.country).run();
  if ((res.meta?.changes ?? 0) === 0) return errorJson(409, 'already_decided', 'already_decided');
  if (kind === 'listing') {
    // Mirror the decision into the trust group's listing_appeals row.
    await ctx.db.prepare(
      'UPDATE listing_appeals SET status = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ? AND country_code = ?',
    ).bind(status, ctx.actor.user.id, now, now, appealId, ctx.country).run().catch(() => undefined);
  }
  // Human-only side effects, each explicit in the request:
  if (status === 'approved' && kind === 'listing' && appeal.listing_id) {
    await ctx.db.prepare(
      "UPDATE listings SET status = 'pending_review', version = version + 1, updated_at = ? " +
      "WHERE id = ? AND country_code = ? AND status IN ('rejected','hidden')",
    ).bind(now, appeal.listing_id, ctx.country).run();
  }
  if (status === 'approved' && kind === 'fraud' && body.lift_ban === true) {
    await ctx.db.prepare(
      "UPDATE users SET status = 'active', banned_reason = NULL, banned_at = NULL, banned_by = NULL, updated_at = ? " +
      "WHERE id = ? AND country_code = ? AND status = 'banned'",
    ).bind(now, appeal.user_id, ctx.country).run();
  }
  await audit(ctx, `admin.${kind}_appeals.decide`, 'admin_appeal', appealId, reason, { status });
  return jsonNoStore({ id: appealId, kind, status });
}

async function fraudTrace(ctx: Ctx, url: URL, uid: string): Promise<Response> {
  const accessReason = str(url.searchParams.get('access_reason') ?? url.searchParams.get('reason'), 500);
  if (!accessReason) return bad('access_reason_required');
  const user = await loadScopedUser(ctx, uid);
  if (!user) return notFoundRow('user_not_found');
  // Metadata only: no email/phone, no message bodies, no bulk export.
  const [listings, reportsBy, reportsAgainst, blocksBy, blocksAgainst, sessions, coinBalance, alerts] =
    await Promise.all([
      count(ctx.db, 'SELECT COUNT(*) n FROM listings WHERE seller_id = ? AND country_code = ?', uid, ctx.country),
      count(ctx.db, 'SELECT COUNT(*) n FROM reports WHERE reporter_id = ? AND country_code = ?', uid, ctx.country),
      count(ctx.db, "SELECT COUNT(*) n FROM reports WHERE target_type = 'user' AND target_id = ? AND country_code = ?", uid, ctx.country),
      count(ctx.db, 'SELECT COUNT(*) n FROM blocks WHERE blocker_id = ? AND country_code = ?', uid, ctx.country),
      count(ctx.db, 'SELECT COUNT(*) n FROM blocks WHERE blocked_id = ? AND country_code = ?', uid, ctx.country),
      count(ctx.db, 'SELECT COUNT(*) n FROM sessions WHERE user_id = ? AND revoked_at IS NULL', uid),
      count(ctx.db, 'SELECT COALESCE(SUM(delta),0) n FROM coins_ledger WHERE user_id = ? AND country_code = ?', uid, ctx.country),
      count(ctx.db, 'SELECT COUNT(*) n FROM fraud_alerts WHERE user_id = ? AND country_code = ?', uid, ctx.country),
    ]);
  const { results: recentAudit } = await ctx.db.prepare(
    'SELECT action, actor_kind, created_at FROM audit_log WHERE target_type = ? AND target_id = ? ORDER BY created_at DESC LIMIT 20',
  ).bind('user', uid).all<Row>();
  await audit(ctx, 'admin.fraud.trace', 'user', uid, accessReason);
  return jsonNoStore({
    user_id: uid, country: ctx.country, role: user.role, status: user.status,
    created_at: user.created_at, last_seen_at: user.last_seen_at,
    listings, reports_by: reportsBy, reports_against: reportsAgainst,
    blocks_by: blocksBy, blocks_against: blocksAgainst,
    active_sessions: sessions, coin_balance: coinBalance, fraud_alerts: alerts,
    recent_admin_actions: recentAudit,
  });
}

async function referrals(ctx: Ctx, url: URL): Promise<Response> {
  const page = paging(url);
  if ('error' in page) return page.error;
  const { results } = await ctx.db.prepare(
    'SELECT id, country_code, referrer_id, invitee_id, code, status, created_at, qualified_at ' +
    'FROM referral_events WHERE country_code = ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
  ).bind(ctx.country, page.limit, page.offset).all<Row>();
  const [profiles, qualified] = await Promise.all([
    count(ctx.db, 'SELECT COUNT(*) n FROM referral_profiles WHERE country_code = ?', ctx.country),
    count(ctx.db, "SELECT COUNT(*) n FROM referral_events WHERE country_code = ? AND status = 'qualified'", ctx.country),
  ]);
  return jsonNoStore({
    items: results, country: ctx.country, source: 'referral_events',
    referral_profiles: profiles, qualified, limit: page.limit, offset: page.offset,
  });
}

// ---------------------------------------------------------------------------
// Data integrity (dry-run default, country-scoped, audited, confirm to apply)
// ---------------------------------------------------------------------------
async function integrityFindings(db: D1Database, country: string, now: number): Promise<Row> {
  const [expiredActive, staleBoosts, deletedSellerActive, counterDrift, coinChainMismatch, oldOpenReports] =
    await Promise.all([
      count(db, "SELECT COUNT(*) n FROM listings WHERE country_code = ? AND status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?", country, now),
      count(db, 'SELECT COUNT(*) n FROM listings WHERE country_code = ? AND boosted_until IS NOT NULL AND boosted_until <= ?', country, now),
      count(db, "SELECT COUNT(*) n FROM listings l JOIN users u ON u.id = l.seller_id WHERE l.country_code = ? AND l.status = 'active' AND (u.deleted_at IS NOT NULL OR u.status != 'active')", country),
      count(db, 'SELECT COUNT(*) n FROM listings l WHERE l.country_code = ? AND l.deleted_at IS NULL AND (' +
        'l.favorite_count != (SELECT COUNT(*) FROM favorites f WHERE f.listing_id = l.id) OR ' +
        "l.comment_count != (SELECT COUNT(*) FROM listing_comments c WHERE c.listing_id = l.id AND c.status = 'visible' AND c.deleted_at IS NULL))", country),
      count(db, 'SELECT COUNT(*) n FROM (SELECT user_id FROM coins_ledger WHERE country_code = ? GROUP BY user_id ' +
        'HAVING SUM(delta) != (SELECT balance_after FROM coins_ledger c2 WHERE c2.user_id = coins_ledger.user_id AND c2.country_code = coins_ledger.country_code ORDER BY created_at DESC, rowid DESC LIMIT 1))', country),
      count(db, "SELECT COUNT(*) n FROM reports WHERE country_code = ? AND status = 'open' AND created_at < ?", country, now - 30 * DAY),
    ]);
  return {
    expired_active_listings: expiredActive, stale_boosts: staleBoosts,
    active_listings_of_inactive_sellers: deletedSellerActive,
    counter_drift_listings: counterDrift, coin_chain_mismatch_users: coinChainMismatch,
    open_reports_over_30d: oldOpenReports,
  };
}

async function integrityRoute(ctx: Ctx, request: Request, kind: 'fix' | 'repair' | 'rollback' | null): Promise<Response> {
  const now = Date.now();
  if (kind === null) {
    return jsonNoStore({ country: ctx.country, findings: await integrityFindings(ctx.db, ctx.country, now), checked_at: now });
  }
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const dryRun = body.dry_run !== false;
  if (!dryRun && body.confirm !== true) return bad('confirm_required');
  const reason = str(body.reason, 500) ?? `admin.data_integrity.${kind}`;
  const findings = await integrityFindings(ctx.db, ctx.country, now);
  const applied: Row = {};
  let rollbackOf: string | null = null;

  if (!dryRun && kind === 'rollback') {
    const runId = str(body.run_id, 128);
    if (!runId) return bad('run_id_required');
    const run = await ctx.db.prepare(
      'SELECT id, country_code, applied_json FROM data_integrity_runs WHERE id = ?',
    ).bind(runId).first<Row>();
    if (!run || run.country_code !== ctx.country) return notFoundRow('run_not_found');
    rollbackOf = runId;
    const prev = JSON.parse(String(run.applied_json)) as Row;
    let restored = 0;
    const expiredIds = Array.isArray(prev.expired_ids) ? prev.expired_ids : [];
    for (const id of expiredIds.slice(0, 500)) {
      if (typeof id !== 'string') continue;
      const res = await ctx.db.prepare(
        "UPDATE listings SET status = 'active', version = version + 1, updated_at = ? " +
        "WHERE id = ? AND country_code = ? AND status = 'expired'",
      ).bind(now, id, ctx.country).run();
      restored += res.meta?.changes ?? 0;
    }
    applied.restored_listings = restored;
  } else if (!dryRun) {
    // Safe, reversible fixes only. Nothing is deleted here.
    const { results: expired } = await ctx.db.prepare(
      "SELECT id FROM listings WHERE country_code = ? AND status = 'active' AND expires_at IS NOT NULL AND expires_at <= ? LIMIT 500",
    ).bind(ctx.country, now).all<Row>();
    const expiredIds = expired.map((r) => String(r.id));
    for (const id of expiredIds) {
      await ctx.db.prepare(
        "UPDATE listings SET status = 'expired', version = version + 1, updated_at = ? WHERE id = ? AND country_code = ? AND status = 'active'",
      ).bind(now, id, ctx.country).run();
    }
    applied.expired_ids = expiredIds;
    const boostRes = await ctx.db.prepare(
      'UPDATE listings SET boosted_until = NULL, updated_at = ? WHERE country_code = ? AND boosted_until IS NOT NULL AND boosted_until <= ?',
    ).bind(now, ctx.country, now).run();
    applied.boosts_cleared = boostRes.meta?.changes ?? 0;
    const counterRes = await ctx.db.prepare(
      'UPDATE listings SET favorite_count = (SELECT COUNT(*) FROM favorites f WHERE f.listing_id = listings.id), ' +
      "comment_count = (SELECT COUNT(*) FROM listing_comments c WHERE c.listing_id = listings.id AND c.status = 'visible' AND c.deleted_at IS NULL), " +
      'updated_at = ? WHERE country_code = ? AND deleted_at IS NULL',
    ).bind(now, ctx.country).run();
    applied.counters_reconciled_rows = counterRes.meta?.changes ?? 0;
    if (kind === 'repair') {
      // Rebuild balance_after chains for mismatched users (bounded).
      const { results: users } = await ctx.db.prepare(
        'SELECT user_id FROM coins_ledger WHERE country_code = ? GROUP BY user_id ' +
        'HAVING SUM(delta) != (SELECT balance_after FROM coins_ledger c2 WHERE c2.user_id = coins_ledger.user_id AND c2.country_code = coins_ledger.country_code ORDER BY created_at DESC, rowid DESC LIMIT 1) LIMIT 50',
      ).bind(ctx.country).all<Row>();
      let repaired = 0;
      for (const u of users) {
        const { results: entries } = await ctx.db.prepare(
          'SELECT id, delta FROM coins_ledger WHERE user_id = ? AND country_code = ? ORDER BY created_at ASC, rowid ASC LIMIT 5000',
        ).bind(u.user_id, ctx.country).all<Row>();
        let balance = 0;
        for (const e of entries) {
          balance += Number(e.delta);
          await ctx.db.prepare('UPDATE coins_ledger SET balance_after = ? WHERE id = ?')
            .bind(Math.max(balance, 0), e.id).run();
        }
        repaired += 1;
      }
      applied.coin_chains_repaired = repaired;
    }
  }

  const runId = crypto.randomUUID();
  await ctx.db.prepare(
    'INSERT INTO data_integrity_runs (id, country_code, kind, dry_run, findings_json, applied_json, rollback_of, actor_id, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(runId, ctx.country, kind, dryRun ? 1 : 0, JSON.stringify(findings),
    JSON.stringify(applied), rollbackOf, ctx.actor.user.id, now).run();
  await audit(ctx, `admin.data_integrity.${kind}`, 'data_integrity_run', runId, reason,
    { dry_run: dryRun });
  return jsonNoStore({
    id: runId, country: ctx.country, kind, dry_run: dryRun, findings, applied,
  });
}

// ---------------------------------------------------------------------------
// Cron: expire listings/boosts, coin expiry, counters flush, monitoring.
// Idempotent and country-looped; safe to run from Cron Triggers or the
// secret-guarded /api/cron/* endpoints.
// ---------------------------------------------------------------------------
export interface Phase5CronSummary {
  now: number;
  countries: Record<string, {
    listings_expired: number; boosts_cleared: number; coins_expired: number;
    counters_flushed: number; monitoring_snapshot: boolean; errors: string[];
  }>;
}

async function expireCoins(db: D1Database, country: string, now: number): Promise<number> {
  let days = 180;
  try {
    const row = await db.prepare(
      "SELECT value_json FROM economy_config WHERE country_code = ? AND key = 'coins_expiry_days'",
    ).bind(country).first<{ value_json: string }>();
    const v = row ? JSON.parse(row.value_json) as unknown : null;
    if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 3650) days = v;
  } catch { /* economy_config not migrated yet: code default */ }
  const cutoff = now - days * DAY;
  const { results: candidates } = await db.prepare(
    "SELECT id, user_id, delta FROM coins_ledger c WHERE c.country_code = ? AND c.delta > 0 AND c.reason != 'expiry' " +
    'AND c.created_at < ? AND NOT EXISTS (SELECT 1 FROM coins_ledger e WHERE e.idempotency_key = \'expiry:\' || c.id) ' +
    'ORDER BY c.created_at ASC LIMIT 200',
  ).bind(country, cutoff).all<Row>();
  let expired = 0;
  for (const grant of candidates) {
    const balance = await count(db,
      'SELECT COALESCE(SUM(delta),0) n FROM coins_ledger WHERE user_id = ? AND country_code = ?',
      grant.user_id, country);
    const amount = Math.min(Number(grant.delta), balance);
    if (amount <= 0) continue;
    const res = await db.prepare(
      'INSERT INTO coins_ledger (id, user_id, country_code, delta, balance_after, reason, ref_type, ref_id, idempotency_key, created_at) ' +
      'SELECT ?, ?, ?, ?, COALESCE((SELECT SUM(delta) FROM coins_ledger WHERE user_id = ? AND country_code = ?), 0) - ?, ' +
      "'expiry', 'coins_ledger', ?, ?, ? " +
      'WHERE NOT EXISTS (SELECT 1 FROM coins_ledger WHERE idempotency_key = ?)',
    ).bind(crypto.randomUUID(), grant.user_id, country, -amount, grant.user_id, country, amount,
      grant.id, `expiry:${grant.id}`, now, `expiry:${grant.id}`).run();
    expired += res.meta?.changes ?? 0;
  }
  return expired;
}

async function flushCounters(db: D1Database, country: string, now: number): Promise<number> {
  // Reconcile denormalized counters for listings touched in the last day,
  // then mark pending counter_flush outbox rows processed.
  const res = await db.prepare(
    'UPDATE listings SET favorite_count = (SELECT COUNT(*) FROM favorites f WHERE f.listing_id = listings.id), ' +
    "comment_count = (SELECT COUNT(*) FROM listing_comments c WHERE c.listing_id = listings.id AND c.status = 'visible' AND c.deleted_at IS NULL), " +
    'updated_at = ? WHERE country_code = ? AND deleted_at IS NULL AND id IN ' +
    '(SELECT listing_id FROM listing_counter_events WHERE country_code = ? AND created_at >= ?)',
  ).bind(now, country, country, now - DAY).run();
  let flushed = res.meta?.changes ?? 0;
  if (await tableExists(db, 'outbox')) {
    const out = await db.prepare(
      "UPDATE outbox SET processed_at = ? WHERE processed_at IS NULL AND kind = 'counter_flush' " +
      'AND (country_code = ? OR country_code IS NULL) AND available_at <= ?',
    ).bind(now, country, now).run();
    flushed += out.meta?.changes ?? 0;
  }
  return flushed;
}

export async function runPhase5Cron(env: Env, now: number = Date.now()): Promise<Phase5CronSummary> {
  const summary: Phase5CronSummary = { now, countries: {} };
  for (const country of SUPPORTED_COUNTRIES) {
    const entry = {
      listings_expired: 0, boosts_cleared: 0, coins_expired: 0,
      counters_flushed: 0, monitoring_snapshot: false, errors: [] as string[],
    };
    summary.countries[country] = entry;
    const db = dbForCountry(env, country);
    if (!db) { entry.errors.push('db_not_configured'); continue; }
    try {
      for (let i = 0; i < 20; i += 1) {
        const res = await db.prepare(
          "UPDATE listings SET status = 'expired', version = version + 1, updated_at = ? " +
          "WHERE id IN (SELECT id FROM listings WHERE country_code = ? AND status = 'active' " +
          'AND expires_at IS NOT NULL AND expires_at <= ? LIMIT 500)',
        ).bind(now, country, now).run();
        const changed = res.meta?.changes ?? 0;
        entry.listings_expired += changed;
        if (changed === 0) break;
      }
    } catch { entry.errors.push('listings_expire_failed'); }
    try {
      const res = await db.prepare(
        'UPDATE listings SET boosted_until = NULL, updated_at = ? WHERE country_code = ? ' +
        'AND boosted_until IS NOT NULL AND boosted_until <= ?',
      ).bind(now, country, now).run();
      entry.boosts_cleared = res.meta?.changes ?? 0;
    } catch { entry.errors.push('boosts_clear_failed'); }
    try { entry.coins_expired = await expireCoins(db, country, now); }
    catch { entry.errors.push('coin_expiry_failed'); }
    try { entry.counters_flushed = await flushCounters(db, country, now); }
    catch { entry.errors.push('counters_flush_failed'); }
    try {
      await monitoringSnapshot(db, country, now);
      entry.monitoring_snapshot = true;
    } catch { entry.errors.push('monitoring_failed'); }
  }
  return summary;
}

function cronAuthorized(request: Request, env: Env): Response | null {
  const secret = env.CRON_SECRET;
  if (!secret || secret.trim() === '') {
    return errorJson(503, 'cron_not_configured', 'cron_not_configured');
  }
  const header = request.headers.get('x-cron-secret')
    ?? (request.headers.get('authorization')?.startsWith('Bearer ')
      ? request.headers.get('authorization')!.slice(7) : null);
  if (!header || header.length !== secret.length) {
    return errorJson(401, 'cron_unauthorized', 'cron_unauthorized');
  }
  let diff = 0;
  for (let i = 0; i < secret.length; i += 1) diff |= header.charCodeAt(i) ^ secret.charCodeAt(i);
  return diff === 0 ? null : errorJson(401, 'cron_unauthorized', 'cron_unauthorized');
}

async function cronRoute(request: Request, env: Env, _url: URL, job: string): Promise<Response> {
  const denied = cronAuthorized(request, env);
  if (denied) return denied;
  const now = Date.now();
  if (job === 'monitoring' && request.method.toUpperCase() === 'GET') {
    const items: Row[] = [];
    for (const country of SUPPORTED_COUNTRIES) {
      const db = dbForCountry(env, country);
      if (!db) continue;
      const row = await db.prepare(
        'SELECT id, ok, checked_at FROM monitoring_snapshots WHERE country_code = ? ORDER BY checked_at DESC LIMIT 1',
      ).bind(country).first<Row>().catch(() => null);
      items.push({ country, latest: row });
    }
    return jsonNoStore({ items });
  }
  if (job === 'counters') {
    const out: Record<string, number> = {};
    for (const country of SUPPORTED_COUNTRIES) {
      const db = dbForCountry(env, country);
      if (db) out[country] = await flushCounters(db, country, now).catch(() => 0);
    }
    return jsonNoStore({ job, flushed: out, ran_at: now });
  }
  if (job === 'indexing-layers') {
    // Honest: no indexing provider is called from here. Report the pending
    // outbox depth so the owner/Phase 7 worker can drain it; never fake a
    // submission. Rows stay pending until a real submitter marks them.
    const out: Record<string, number> = {};
    for (const country of SUPPORTED_COUNTRIES) {
      const db = dbForCountry(env, country);
      if (!db) continue;
      out[country] = await count(db,
        "SELECT COUNT(*) n FROM outbox WHERE processed_at IS NULL AND kind IN ('indexnow','indexing','snapshot_rebuild') " +
        'AND (country_code = ? OR country_code IS NULL)', country).catch(() => 0);
    }
    return jsonNoStore({ job, pending: out, submitted: 0, note: 'no indexing submitter configured in this slice', ran_at: now });
  }
  const summary = await runPhase5Cron(env, now);
  return jsonNoStore({ job, ...summary });
}

// ---------------------------------------------------------------------------
// Health / metrics / debug / meta / banner
// ---------------------------------------------------------------------------
async function healthReady(env: Env): Promise<Response> {
  const db = env.DB ?? dbForCountry(env, env.DEFAULT_COUNTRY ?? 'EG');
  if (!db) {
    return jsonNoStore({ status: 'not_ready', db: false, reason: 'db_not_configured' }, 503);
  }
  try {
    await db.prepare('SELECT 1 AS n').first();
    const migrated = await tableExists(db, 'admin_controls');
    return jsonNoStore(
      { status: migrated ? 'ready' : 'not_ready', db: true, phase5_admin_migrated: migrated },
      migrated ? 200 : 503,
    );
  } catch {
    return jsonNoStore({ status: 'not_ready', db: false, reason: 'db_query_failed' }, 503);
  }
}

async function metrics(ctx: Ctx): Promise<Response> {
  const base = await countryCounts(ctx.db, ctx.country, Date.now());
  const latest = await ctx.db.prepare(
    'SELECT checked_at FROM monitoring_snapshots WHERE country_code = ? ORDER BY checked_at DESC LIMIT 1',
  ).bind(ctx.country).first<Row>().catch(() => null);
  const audit24h = await count(ctx.db,
    'SELECT COUNT(*) n FROM audit_log WHERE country_code = ? AND created_at >= ?',
    ctx.country, Date.now() - DAY);
  return jsonNoStore({ ...base, audit_events_24h: audit24h, last_monitoring_at: latest?.checked_at ?? null });
}

async function debugRoute(ctx: Ctx, url: URL, kind: string): Promise<Response> {
  if (kind === 'db-check') {
    const { results: tables } = await ctx.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name LIMIT 200",
    ).all<Row>();
    let integrity: string | null = null;
    try {
      const row = await ctx.db.prepare('PRAGMA integrity_check').first<Row>();
      integrity = row ? String(Object.values(row)[0]) : null;
    } catch { integrity = null; }
    return jsonNoStore({
      country: ctx.country, integrity_check: integrity,
      table_count: tables.length, tables: tables.map((t) => t.name),
    });
  }
  // listings-raw: bounded, structural fields only — no title/description/PII.
  const page = paging(url);
  if ('error' in page) return page.error;
  const limit = Math.min(page.limit, 50);
  const { results } = await ctx.db.prepare(
    'SELECT id, country_code, category_id, city_id, status, price_type, currency_code, ' +
    'view_count, click_count, version, created_at, updated_at, expires_at, deleted_at ' +
    'FROM listings WHERE country_code = ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
  ).bind(ctx.country, limit, page.offset).all<Row>();
  return jsonNoStore({ items: results, country: ctx.country, limit, offset: page.offset });
}

async function metaRoute(request: Request, env: Env, url: URL, pathname: string): Promise<Response> {
  if (pathname === '/api/meta/client-contract') {
    return json({
      contract_version: 5,
      countries: [...SUPPORTED_COUNTRIES],
      coins: { earned_only: true, money_wallet: false, topup: false },
      classifieds: { direct_only: true, payments: false, escrow: false, shipping: false },
      kyc_enabled: envFlag(env, 'KYC_ENABLED'),
    }, 200, { 'cache-control': 'public, max-age=300' });
  }
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return errorJson(503, 'db_not_configured', 'db_not_configured');
  const headers = publicCacheHeaders(country, explicit);
  if (pathname === '/api/meta/feature-flags') {
    return json({ country, feature_flags: await featureFlags(env, db, country) }, 200, headers);
  }
  if (pathname === '/api/meta/theme') {
    const theme = await getControl(db, country, 'theme');
    return json({
      country,
      theme: theme ?? { primary_color: '#0f766e', mode: 'auto' },
      configured: theme !== null,
    }, 200, headers);
  }
  // /api/site/banner
  const banner = await getControl(db, country, 'site_banner');
  const now = Date.now();
  let active: unknown = null;
  if (banner && typeof banner === 'object' && !Array.isArray(banner)) {
    const b = banner as Row;
    const startsOk = typeof b.starts_at !== 'number' || b.starts_at <= now;
    const endsOk = typeof b.ends_at !== 'number' || b.ends_at > now;
    if (b.is_active !== false && startsOk && endsOk && typeof b.text === 'string') active = b;
  }
  return json({ country, banner: active }, 200, headers);
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------
const MODERATOR_PREFIXES = ['/api/admin/listings', '/api/admin/reports', '/api/admin/listing-questions'];

export async function handlePhase5AdminRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const method = request.method.toUpperCase() === 'HEAD' ? 'GET' : request.method.toUpperCase();

  if (OWNED_META.has(pathname)) return null;
  if (pathname === '/api/meta/client-contract' || pathname === '/api/meta/feature-flags' ||
      pathname === '/api/meta/theme' || pathname === '/api/site/banner') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return metaRoute(request, env, url, pathname);
  }
  if (pathname === '/api/health/ready') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return healthReady(env);
  }
  const cron = pathname.match(/^\/api\/cron\/(counters|indexing-layers|monitoring)$/);
  if (cron) {
    const job = cron[1]!;
    if (job === 'monitoring' ? !['GET', 'POST'].includes(method) : method !== 'POST') {
      return methodNotAllowed(job === 'monitoring' ? ['GET', 'POST'] : ['POST']);
    }
    return cronRoute(request, env, url, job);
  }
  const isAdminPath = pathname.startsWith('/api/admin/') && pathname !== '/api/admin/media-cleanup/scan' &&
    !pathname.startsWith('/api/admin/media-cleanup/');
  if (!isAdminPath && pathname !== '/api/_metrics' && !pathname.startsWith('/api/debug/')) {
    return null;
  }
  const level: 'admin' | 'moderator' =
    MODERATOR_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))
      ? 'moderator' : 'admin';
  // Body country is validated inside handlers via query scope; mutations
  // additionally reject a body country that disagrees with the scope.
  const ctx = await requireStaff(request, env, url, level);
  if (!isCtx(ctx)) return ctx.error;

  if (pathname === '/api/_metrics') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return metrics(ctx);
  }
  const debug = pathname.match(/^\/api\/debug\/(db-check|listings-raw)$/);
  if (debug) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return debugRoute(ctx, url, debug[1]!);
  }
  if (pathname.startsWith('/api/debug/')) return null;

  const p = pathname.slice('/api/admin/'.length);
  const seg = p.split('/').map((s) => safeDecode(s));
  if (seg.some((s) => s === null)) return notFoundRow();
  const parts = seg as string[];

  const get = method === 'GET';
  // Simple GET aggregates.
  if (get && p === 'overview') return overview(ctx);
  if (get && p === 'stats') return stats(ctx);
  if (get && p === 'country-overview') return countryOverview(request, env, url);
  if (get && p === 'live-infra') return liveInfra(ctx, env);
  if (get && p === 'finance/summary') return financeSummary(ctx);
  if (get && p === 'monitoring') return monitoring(ctx, false);
  if (method === 'POST' && p === 'monitoring/run') return monitoring(ctx, true);
  if (get && p.startsWith('analytics/')) {
    const kind = parts[1]!;
    if (['overview', 'breakdown', 'visitors'].includes(kind)) return analytics(ctx, url, kind);
    return notFoundRow();
  }
  if (get && p === 'ai/usage-report') return aiUsage(ctx, env, url);
  if (get && p === 'fraud/alerts') return fraudAlerts(ctx, url);
  if (get && p === 'licence-verifications') {
    return listRows(ctx, url,
      "SELECT id, country_code, user_id, kind, status, badge_visible, reviewer_id, reason, created_at, updated_at " +
      "FROM verification_reviews WHERE country_code = ? AND kind = 'licence' ORDER BY updated_at DESC",
      [ctx.country]);
  }
  if (get && p === 'meetup-stake-disputes') {
    return listRows(ctx, url,
      'SELECT vs.viewing_id, vs.role, vs.country_code, vs.user_id, vs.amount, vs.status, vs.placed_at, ' +
      'va.listing_id, va.buyer_id, va.seller_id, va.status AS viewing_status ' +
      'FROM viewing_stakes vs JOIN viewing_appointments va ON va.id = vs.viewing_id ' +
      "WHERE vs.country_code = ? AND vs.status = 'disputed' ORDER BY vs.placed_at DESC",
      [ctx.country]);
  }
  if (get && p === 'referrals') return referrals(ctx, url);
  if (get && p === 'data-integrity') return integrityRoute(ctx, request, null);
  if (method === 'POST' && ['data-integrity/fix', 'data-integrity/repair', 'data-integrity/rollback'].includes(p)) {
    return integrityRoute(ctx, request, parts[1] as 'fix' | 'repair' | 'rollback');
  }
  if (method === 'DELETE' && p === 'demo-listings') return demoListingsDelete(ctx, request, url);
  if (method === 'POST' && p === 'coins/grant') return coinsGrant(ctx, request);
  if (method === 'POST' && p === 'theme') {
    const body = await readBody(request);
    if (!body) return bad('body_invalid');
    return configPut(ctx, env, 'theme', body, 'admin.theme.update');
  }

  // Config families.
  const configRoutes: Record<string, { key: string; methods: string[] }> = {
    'ai/config': { key: 'ai_config', methods: ['GET', 'PUT'] },
    'feature-flags': { key: 'feature_flags', methods: ['GET', 'PUT'] },
    'economy/config': { key: 'economy_config', methods: ['PUT'] },
    'referrals/config': { key: 'referrals_config', methods: ['GET', 'PUT'] },
  };
  if (configRoutes[p]) {
    const { key, methods } = configRoutes[p]!;
    if (!methods.includes(method)) return methodNotAllowed(methods);
    if (method === 'GET') return configGet(ctx, env, key);
    const body = await readBody(request);
    if (!body) return bad('body_invalid');
    return configPut(ctx, env, key, body, `admin.${key}.update`);
  }
  if (parts[0] === 'controls' && parts.length === 2) {
    const key = parts[1]!;
    if (!/^[a-z0-9_-]{1,80}$/.test(key)) return bad('key_invalid');
    if (method === 'GET') return configGet(ctx, env, key);
    if (method === 'PUT') {
      const body = await readBody(request);
      if (!body) return bad('body_invalid');
      return configPut(ctx, env, key, body, 'admin.controls.update');
    }
    return methodNotAllowed(['GET', 'PUT']);
  }

  if (parts[0] === 'ads' && parts.length <= 2) {
    return adsRoute(ctx, request, url, parts[1] ?? null);
  }
  if (parts[0] === 'banned-words') {
    const wordPath = parts.length > 1 ? parts.slice(1).join('/') : null;
    return bannedWordsRoute(ctx, request, url, wordPath);
  }

  // Appeals families.
  if (get && p === 'listings/appeals') return appealsList(ctx, url, 'listing');
  if (get && p === 'seriousness-appeals') return appealsList(ctx, url, 'seriousness');
  const appealDecideMatch = p.match(/^(fraud\/appeals|listings\/appeals)\/([^/]+)\/decide$/);
  if (method === 'POST' && appealDecideMatch) {
    return appealDecide(ctx, request, safeDecode(appealDecideMatch[2]!) ?? '',
      appealDecideMatch[1]!.startsWith('fraud') ? 'fraud' : 'listing');
  }
  const seriousnessPut = p.match(/^seriousness-appeals\/([^/]+)$/);
  if (method === 'PUT' && seriousnessPut) {
    return appealDecide(ctx, request, safeDecode(seriousnessPut[1]!) ?? '', 'seriousness');
  }
  const trace = p.match(/^fraud\/users\/([^/]+)\/trace$/);
  if (get && trace) return fraudTrace(ctx, url, safeDecode(trace[1]!) ?? '');

  // Listing questions (moderator subset).
  if (get && p === 'listing-questions/pending') return questionsRoute(ctx, request, url, null, null);
  const question = p.match(/^listing-questions\/([^/]+)\/(approve|reject)$/);
  if (method === 'POST' && question) {
    return questionsRoute(ctx, request, url, safeDecode(question[1]!) ?? '', question[2]!);
  }

  // Listings (moderator subset).
  if (get && p === 'listings') return adminListings(ctx, url, false);
  if (get && p === 'listings/pending') return adminListings(ctx, url, true);
  if (get && p === 'listings/lifecycle') return listingLifecycle(ctx);
  if (method === 'POST' && p === 'listings/bulk-delete') return listingsBulkDelete(ctx, request);
  const listingAction = p.match(/^listings\/([^/]+)\/(approve|reject)$/);
  if (method === 'POST' && listingAction) {
    return listingDecide(ctx, request, safeDecode(listingAction[1]!) ?? '',
      listingAction[2] as 'approve' | 'reject');
  }
  const listingDelete = p.match(/^listings\/([^/]+)$/);
  if (method === 'DELETE' && listingDelete) {
    return listingDecide(ctx, request, safeDecode(listingDelete[1]!) ?? '', 'delete');
  }

  // Reports (moderator subset).
  if (get && p === 'reports') return reportsRoute(ctx, request, url, null, null, null);
  const reportSub = p.match(/^reports\/(center|funnel|keyword-evidence|listing-quality|search)$/);
  if (get && reportSub) return reportsRoute(ctx, request, url, reportSub[1]!, null, null);
  const reportAction = p.match(/^reports\/([^/]+)\/(close|status)$/);
  if (method === 'POST' && reportAction) {
    return reportsRoute(ctx, request, url, null, safeDecode(reportAction[1]!) ?? '', reportAction[2]!);
  }

  // Team + users.
  if (p === 'team') return teamRoute(ctx, request, url, null, false);
  if (method === 'POST' && p === 'team/grant-by-email') return teamRoute(ctx, request, url, null, true);
  const teamRole = p.match(/^team\/([^/]+)\/role$/);
  if (method === 'POST' && teamRole) {
    return teamRoute(ctx, request, url, safeDecode(teamRole[1]!) ?? '', false);
  }
  if (get && p === 'users') return usersList(ctx, url);
  const userAction = p.match(/^users\/([^/]+)\/(ban|unban)$/);
  if (method === 'POST' && userAction) {
    return userBan(ctx, request, safeDecode(userAction[1]!) ?? '', userAction[2] === 'ban');
  }
  const userVerification = p.match(/^users\/([^/]+)\/(identity-verification|licence-verification)$/);
  if (method === 'PUT' && userVerification) {
    return verificationPut(ctx, env, request, safeDecode(userVerification[1]!) ?? '',
      userVerification[2]!.startsWith('identity') ? 'identity' : 'licence');
  }
  const userGetMatch = p.match(/^users\/([^/]+)$/);
  if (get && userGetMatch) return userGet(ctx, safeDecode(userGetMatch[1]!) ?? '');

  return notFoundRow();
}
