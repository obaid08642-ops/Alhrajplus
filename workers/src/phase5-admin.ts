// Phase 5 Group C: admin / cron / meta / health routes.
//
// Rules encoded here (plan Phase 5 + owner orders):
//  * admin role required; moderators get only listings/reports/questions.
//  * Country isolation: staff act on their own country by default. An admin
//    may name another supported country explicitly (validated); a moderator
//    naming/ touching another country gets the same 404 as a missing row.
//  * Every mutation writes audit_log with actor + reason (sensitive actions
//    require an explicit reason; others record the action as the reason).
//  * No payments: no coin grants (admin can never mint), finance
//    dashboards, ads/banners — those routes answer 410. Earned
//    referral coins (2026-12-30): admin reads balances/ledgers,
//    reviews suspicious referrals (approve/reject, never auto-ban)
//    and tunes referral/package config within hard ranges.
//  * KYC flag OFF by default: verification endpoints record the review only;
//    the badge stays invisible unless env KYC_ENABLED === 'true'.
//  * Meta routes already owned by earlier groups return null (see
//    OWNED_META below) so their handlers keep them.
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { requireActor, isActor, resolveRequestCountry, publicCacheHeaders, dispatchSavedSearchAlerts, type Actor } from './listings-routes.ts';
import { dbForCountry, isSupportedCountry, normalizeArabic, SUPPORTED_COUNTRIES } from './logic.mjs';
import { handleRemainingRoute } from './remaining-routes.ts';
import { scoreGaps } from './market-gap.mjs';
import { turnGuardStatus } from './turn.mjs';
import { monitoringAlertStatus, sendMonitoringTestAlert } from './monitoring-alerts.mjs';
import { eraseAccount, listPendingErasures } from './account-erasure.mjs';
import { economyGate, removedEconomyResponse } from './no-payments.ts';
import {
  isDeterministicContentFlag, sanitizeStoredFlags,
} from './content-flags.mjs';
import { parseReportContext } from './report-context.mjs';
import {
  loadCoinsConfig, validateCoinsConfigPatch, qualifyReferrals,
  expireReferralCoins, clawbackReferralCoins, coinsBalance,
} from './phase5-coins.ts';
import {
  linkAccounts, enqueueLinkReviews, listLinkReviews, decideLinkReview,
} from './fraud-linkage.mjs';
import { SITE_CONTROL_KEYS, validateSiteControl } from './site-controls.mjs';

// Already owned: listings-routes (countries, categories), groupc-routes
// (car-models, car-trims, phone-models, phone-variants, lifecycle,
// taxonomy-legacy-map). /api/health is owned by index.ts.
const OWNED_META = new Set([
  '/api/meta/car-models', '/api/meta/car-trims', '/api/meta/categories',
  '/api/meta/countries', '/api/meta/lifecycle', '/api/meta/phone-models',
  '/api/meta/phone-variants', '/api/meta/taxonomy-legacy-map',
]);

const DAY = 86_400_000;

// IndexNow bulk hook for admin mass visibility transitions (bulk
// delete, demo delete, integrity expire/restore): ping canonical
// URLs so Bing/Yandex recrawl removals/returns. Fail-open: never
// fails the admin operation itself.
async function indexNowBulkHook(
  env: Env, db: D1Database, country: string,
  rows: Array<{ slug?: unknown; id?: unknown }>,
): Promise<void> {
  if (!rows.length) return;
  try {
    const { submitListingsIndexNowBulk } = await import('./phase7-seo.ts');
    await submitListingsIndexNowBulk(env, db, country, rows);
  } catch { /* queued rows/drain remain the fallback */ }
}
// A listing was public (worth a removal ping) if it ever published or
// sits in a once-public status; draft/pending/rejected never indexed.
function wasPublicListing(row: Row): boolean {
  return (typeof row.published_at === 'number' && row.published_at > 0) ||
    ['active', 'paused', 'sold', 'expired', 'hidden']
      .includes(String(row.status));
}
type Row = Record<string, unknown>;

interface Ctx {
  actor: Actor;
  env: Env;
  db: D1Database;
  country: string;
  role: 'admin' | 'moderator';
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

// Malformed-input guards (2026-12-22 audit): actor/helper results, path
// ids, body country, DB row shapes and counts are never trusted verbatim.
// Admin actions fail closed: validation completes before any write, and
// wrong-id / wrong-country rows are indistinguishable from missing rows.
const CTRL_RE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const INVISIBLE_RE =
  /[\u0000-\u0020\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const cleanId = (raw: unknown, max = 128): string | null =>
  typeof raw === 'string' && raw.length >= 1 && raw.length <= max &&
  !INVISIBLE_RE.test(raw) && !raw.includes('/') && !raw.includes('\\')
    ? raw : null;
const isPlainObj = (raw: unknown): raw is Row =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw);
const boundedStr = (raw: unknown, max: number): raw is string =>
  typeof raw === 'string' && raw.length <= max && !CTRL_RE.test(raw);
const optBoundedStr = (raw: unknown, max: number): boolean =>
  raw === null || raw === undefined || boundedStr(raw, max);
const optFinite = (raw: unknown): boolean =>
  raw === null || raw === undefined ||
  (typeof raw === 'number' && Number.isFinite(raw));
const internalError = (): Response =>
  errorJson(500, 'internal_error', 'internal_error');
const dbSane = (raw: unknown): raw is D1Database =>
  isPlainObj(raw) && typeof (raw as Row).prepare === 'function';
function supportedList(): string[] {
  const raw: unknown = SUPPORTED_COUNTRIES;
  const list = Array.isArray(raw)
    ? [...new Set(raw.filter((c): c is string =>
        typeof c === 'string' && /^[A-Z]{2}$/.test(c)))] : [];
  if (list.length === 0) throw new Error('supported_countries_malformed');
  return list;
}
/** meta.changes is a non-negative integer or the write is unproven. */
function changesOf(run: unknown): number {
  const changes = isPlainObj(run) && isPlainObj(run.meta)
    ? run.meta.changes : undefined;
  const n = typeof changes === 'bigint' ? Number(changes) : changes;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) {
    throw new Error('changes_malformed');
  }
  return n;
}
/** Flat DB rows only: bounded primitives, clean *_id fields, and (when a
 *  scope country is given) no foreign-country row is ever echoed. */
function safeRows(raw: unknown, country?: string): Row[] {
  if (!Array.isArray(raw)) throw new Error('rows_malformed');
  return raw.filter((r): r is Row => {
    if (!isPlainObj(r)) return false;
    for (const [k, v] of Object.entries(r)) {
      if (v === null || typeof v === 'boolean') continue;
      if (typeof v === 'number') { if (!Number.isFinite(v)) return false; continue; }
      if (typeof v === 'string') {
        if (v.length > 4096 || CTRL_RE.test(v.replace(/[\n\t]/g, ''))) return false;
        if (k === 'id' || k.endsWith('_id')) { if (cleanId(v) === null) return false; }
        continue;
      }
      return false;
    }
    if (country !== undefined && 'country_code' in r &&
        r.country_code !== country) return false;
    return true;
  });
}
const escapeLike = (v: string): string =>
  v.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
function normText(v: string): string {
  const out: unknown = normalizeArabic(v);
  if (typeof out !== 'string' || out.length > 4096 || CTRL_RE.test(out)) {
    throw new Error('normalize_malformed');
  }
  return out;
}
function actorSane(actor: unknown): actor is Actor {
  if (!isPlainObj(actor) || !isPlainObj(actor.user)) return false;
  const u = actor.user as Row;
  return cleanId(u.id) !== null &&
    typeof u.country_code === 'string' &&
    supportedList().includes(u.country_code) &&
    boundedStr(u.display_name, 200) &&
    u.status === 'active' &&
    (u.deleted_at === null || u.deleted_at === undefined) &&
    dbSane(actor.db);
}

async function readBody(request: Request): Promise<Row | null> {
  try {
    const declared = request.headers.get('content-length');
    if (declared !== null && (!/^\d+$/.test(declared.trim()) ||
        Number(declared) > 65_536)) return null;
    const text = await request.text();
    if (new TextEncoder().encode(text).length > 65_536) return null;
    if (text.trim() === '') return {};
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Row) : null;
  } catch { return null; }
}

function str(v: unknown, max = 1000): string | null {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= max &&
    !CTRL_RE.test(v) ? v.trim() : null;
}
function intIn(v: unknown, min: number, max: number): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null;
}

/** Bounded pagination; malformed values are 400, never silently clamped. */
function decimalParam(url: URL, name: string): number | null | 'invalid' {
  const values = url.searchParams.getAll(name);
  if (values.length === 0) return null;
  if (values.length > 1 || !/^\d+$/.test(values[0]!)) return 'invalid';
  const n = Number(values[0]);
  return Number.isSafeInteger(n) ? n : 'invalid';
}
function paging(url: URL): { limit: number; offset: number } | { error: Response } {
  const rawLimit = decimalParam(url, 'limit');
  const rawOffset = decimalParam(url, 'offset');
  const rawSkip = decimalParam(url, 'skip');
  const rawPage = decimalParam(url, 'page');
  let limit = 50;
  let offset = 0;
  if (rawLimit !== null) {
    if (rawLimit === 'invalid' || rawLimit < 1) return { error: bad('limit_invalid') };
    limit = Math.min(rawLimit, 100);
  }
  if (rawOffset !== null) {
    if (rawOffset === 'invalid' || rawOffset > 100_000) return { error: bad('offset_invalid') };
    offset = rawOffset;
  } else if (rawSkip !== null) {
    if (rawSkip === 'invalid' || rawSkip > 100_000) return { error: bad('skip_invalid') };
    offset = rawSkip;
  } else if (rawPage !== null) {
    if (rawPage === 'invalid' || rawPage < 1 || rawPage > 10_000) return { error: bad('page_invalid') };
    offset = (rawPage - 1) * limit;
  }
  return { limit, offset };
}

function explicitCountry(url: URL, body?: Row): string | null | 'invalid' {
  const values: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    for (const v of url.searchParams.getAll(name)) {
      if (!v.trim() || v.trim().length > 8 || CTRL_RE.test(v)) return 'invalid';
      values.push(v.trim().toUpperCase());
    }
  }
  if (body) {
    for (const name of ['country', 'country_code', 'cc']) {
      const v = body[name];
      if (v === undefined || v === null) continue;
      if (typeof v !== 'string' || !v.trim() || v.trim().length > 8 ||
          CTRL_RE.test(v)) return 'invalid';
      values.push(v.trim().toUpperCase());
    }
  }
  const distinct = [...new Set(values)];
  if (distinct.length === 0) return null;
  if (distinct.length > 1) return 'invalid';
  return supportedList().includes(distinct[0]!) &&
    isSupportedCountry(distinct[0]) === true ? distinct[0]! : 'invalid';
}

/** A mutation body naming another country never silently applies to the
 *  staff scope: admin gets 400, moderator the same 404 as a missing row. */
function bodyCountryError(ctx: Ctx, url: URL, body: Row): Response | null {
  const explicit = explicitCountry(url, body);
  if (explicit === 'invalid') return bad('country_unsupported');
  if (explicit && explicit !== ctx.country) {
    return ctx.role === 'admin' ? bad('country_unsupported') : notFoundRow();
  }
  return null;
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
  let is = false;
  try { is = isActor(actor); } catch { is = false; }
  if (!is) {
    const err = isPlainObj(actor) ? actor.error : undefined;
    return { error: err instanceof Response ? err : internalError() };
  }
  if (!actorSane(actor)) return { error: internalError() };
  const role = actor.user.role;
  if (actor.adminMfaBlocked) {
    return { error: errorJson(403, 'admin_mfa_required', 'admin_mfa_required') };
  }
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
  const routed: unknown = dbForCountry(env, country);
  const db = routed === undefined || routed === null ? actor.db : routed;
  if (!dbSane(db)) return { error: internalError() };
  return { actor, env, db, country, role };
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
    ctx.role, action, targetType, targetId,
    (() => { try {
      const text = JSON.stringify({ reason, ...details });
      return text.length <= 8192 ? text : JSON.stringify({ reason });
    } catch { return JSON.stringify({ reason }); } })(), Date.now(),
  ).run();
}

// Silent-decision hook (2026-12-29): every admin decision that
// changes what a user sees/owns must reach that user through the
// unified Phase 6 path (inbox + phone/web push, prefs/mutes
// honored), like listingDecide already does. Best-effort: a
// notification failure never fails the decision after its write.
async function notifyDecision(
  ctx: Ctx,
  input: { userId: unknown; kind: string; params?: Row;
    deepLink: string; dedupeKey: string },
): Promise<void> {
  try {
    if (cleanId(input.userId) === null) return;
    const { notifyUser } = await import('./phase6-notifications.ts');
    await notifyUser(ctx.env, ctx.db, {
      userId: input.userId as string, country: ctx.country,
      kind: input.kind, category: 'transactional',
      params: input.params ?? {}, deepLink: input.deepLink,
      dedupeKey: input.dedupeKey,
    });
  } catch (err) {
    console.error(JSON.stringify({
      event: 'notify.admin_decision_failed', country: ctx.country,
      kind: input.kind,
      error: String((err as Error)?.message ?? err).slice(0, 200) }));
  }
}

async function count(db: D1Database, sql: string, ...binds: unknown[]): Promise<number> {
  const row: unknown = await db.prepare(sql).bind(...binds).first();
  if (row === null || row === undefined) return 0;
  if (!isPlainObj(row)) throw new Error('count_malformed');
  const n = typeof row.n === 'bigint' ? Number(row.n) : row.n;
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new Error('count_malformed');
  }
  return n;
}
// Schema probes (usage audit 2027-01-02): sqlite_master has no
// index, so every probe scans all ~1,151 schema rows (100,107
// rows / 87 exec that day from health + counter-flush + admin
// counts). Schema changes only via migration, so cache per DB
// binding in-isolate: positive 1h, negative 60s (a just-applied
// migration surfaces within a minute; a dropped table is not a
// runtime event). Counts share the same cache.
const SCHEMA_CACHE_POSITIVE_MS = 3600_000;
const SCHEMA_CACHE_NEGATIVE_MS = 60_000;
const schemaCache = new WeakMap<object,
  Map<string, { storedAt: number; value: number }>>();
function schemaCacheGet(db: D1Database, key: string): number | null {
  const hit = schemaCache.get(db)?.get(key);
  if (!hit) return null;
  const ttl = hit.value > 0
    ? SCHEMA_CACHE_POSITIVE_MS : SCHEMA_CACHE_NEGATIVE_MS;
  return Date.now() - hit.storedAt <= ttl ? hit.value : null;
}
function schemaCacheSet(db: D1Database, key: string, value: number): void {
  let perDb = schemaCache.get(db);
  if (!perDb) { perDb = new Map(); schemaCache.set(db, perDb); }
  if (perDb.size >= 64) perDb.clear();
  perDb.set(key, { storedAt: Date.now(), value });
}
async function tableExists(db: D1Database, name: string): Promise<boolean> {
  const cached = schemaCacheGet(db, `table:${name}`);
  if (cached !== null) return cached > 0;
  const row: unknown = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name = ?",
  ).bind(name).first();
  const exists = isPlainObj(row) && row.name === name;
  schemaCacheSet(db, `table:${name}`, exists ? 1 : 0);
  return exists;
}
async function schemaObjectCount(
  db: D1Database, type: 'index' | 'table',
): Promise<number> {
  const cached = schemaCacheGet(db, `count:${type}`);
  if (cached !== null) return cached;
  const n = await count(db,
    'SELECT COUNT(*) n FROM sqlite_master WHERE type = ? ' +
    "AND name NOT LIKE 'sqlite_%'", type);
  schemaCacheSet(db, `count:${type}`, n);
  return n;
}
async function listRows(
  ctx: Ctx, url: URL, sql: string, binds: unknown[], extra: Row = {},
  mapRows: (rows: Row[]) => Row[] = (rows) => rows,
): Promise<Response> {
  const page = paging(url);
  if ('error' in page) return page.error;
  const { results } = await ctx.db.prepare(`${sql} LIMIT ? OFFSET ?`)
    .bind(...binds, page.limit, page.offset).all<Row>();
  const total = await count(ctx.db,
    `SELECT COUNT(*) n FROM (${sql})`, ...binds);
  return jsonNoStore({
    items: mapRows(safeRows(results, ctx.country)), country: ctx.country,
    country_code: ctx.country,
    limit: page.limit, offset: page.offset, skip: page.offset,
    total, has_more: page.offset + results.length < total,
    ...extra,
  });
}

async function getControl(db: D1Database, country: string, key: string): Promise<unknown> {
  try {
    const row: unknown = await db.prepare(
      'SELECT value_json FROM admin_controls WHERE country_code = ? AND key = ?',
    ).bind(country, key).first();
    if (!isPlainObj(row) || typeof row.value_json !== 'string' ||
        row.value_json.length > 65_536) return null;
    return JSON.parse(row.value_json) as unknown;
  } catch { return null; }
}
async function putControl(ctx: Ctx, key: string, value: unknown): Promise<void> {
  const text = JSON.stringify(value);
  if (typeof text !== 'string' || text.length > 16_384) {
    throw new Error('control_value_too_large');
  }
  await ctx.db.prepare(
    'INSERT INTO admin_controls (country_code, key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ' +
    'ON CONFLICT(country_code, key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at',
  ).bind(ctx.country, key, text, ctx.actor.user.id, Date.now()).run();
}

const DEFAULT_FLAGS: Record<string, boolean> = {
  kyc: false, auctions: true, chat: true, coins: true, referrals: true,
  meetup_stakes: false, ai_assist: true, ads: false,
};
// Removed-economy flags can never be turned back on by a stored
// control. coins/referrals mean the earned-referral system only.
const REMOVED_FLAGS = ['meetup_stakes', 'ads'] as const;
async function featureFlags(_env: Env, db: D1Database, country: string): Promise<Record<string, boolean>> {
  const stored = await getControl(db, country, 'feature_flags');
  const flags = { ...DEFAULT_FLAGS };
  if (isPlainObj(stored) && Object.keys(stored).length <= 128) {
    for (const [k, v] of Object.entries(stored)) {
      if (typeof v === 'boolean' && /^[a-z0-9_]{1,60}$/.test(k)) flags[k] = v;
    }
  }
  // KYC can only be turned on by the env flag, never by a stored control.
  flags.kyc = false; // S09 legally blocked; env flag cannot lift it
  for (const k of REMOVED_FLAGS) flags[k] = false;
  return flags;
}

// --- Backend meta/theme/flags/health parity (matrix 2026-12-25) ----------
// FastAPI also serves, on these same routes: the flat 13-key theme
// (seed_data.DEFAULT_THEME via server.py get_theme/admin_set_theme),
// rollout flags + version + updated_at (server.py
// ROLLOUT_FEATURE_FLAG_DEFAULTS/_resolved_feature_flags), the client
// contract payload (server.py _client_contract), and health
// service/version/time/checks (observability.health_payload). The
// Workers-native keys stay alongside; stored admin_controls rows are
// the real source for theme/flags values and updated_at.
const CLIENT_CONTRACT_VERSION = '2026.08.19.1';
const ROLLOUT_FLAG_DEFAULTS: Record<string, boolean> = {
  image_search: false, voice_search: true, pwa_install: true,
  // S06: no premium tier exists; navigation is the same free nav for all.
  premium_navigation: false,
  // KYC identity-document badge: OFF pending owner legal sign-off.
  kyc_identity_verification: false,
};
function flagBool(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const n = v.trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(n)) return true;
    if (['0', 'false', 'no', 'off'].includes(n)) return false;
  }
  return null;
}
function envText(env: Env, name: string): string {
  const v = (env as unknown as Record<string, unknown>)[name];
  return typeof v === 'string' ? v : '';
}
// server.py _resolved_feature_flags: stored value, then FEATURE_FLAG_*
// env kill switch wins. Only the 5 rollout names are resolved here;
// the wider Workers flag set stays in feature_flags above.
// S09 legal lock (legacy ENV_ONLY_FEATURE_FLAGS): KYC stays off
// until a deployment-environment decision; a stored admin value --
// including one saved from the panel toggle -- is ignored entirely.
// Workers had lost this guard, so PUT {kyc_identity_verification:
// true} was served to every client (post-767 audit).
const ENV_ONLY_ROLLOUT_FLAGS = new Set(['kyc_identity_verification']);
function rolloutFlags(env: Env, stored: unknown): Record<string, boolean> {
  const flags = { ...ROLLOUT_FLAG_DEFAULTS };
  for (const name of Object.keys(flags)) {
    const fromStored = ENV_ONLY_ROLLOUT_FLAGS.has(name) ? null
      : isPlainObj(stored) ? flagBool(stored[name]) : null;
    if (fromStored !== null) flags[name] = fromStored;
    const fromEnv = flagBool(envText(env, `FEATURE_FLAG_${name.toUpperCase()}`));
    if (fromEnv !== null) flags[name] = fromEnv;
  }
  flags.premium_navigation = false; // S06: no premium tier, ever
  return flags;
}
function flagEnvOverrides(env: Env): string[] {
  return Object.keys(ROLLOUT_FLAG_DEFAULTS)
    .filter((name) =>
      flagBool(envText(env, `FEATURE_FLAG_${name.toUpperCase()}`)) !== null)
    .sort();
}
async function getControlMeta(
  db: D1Database, country: string, key: string,
): Promise<{ value: unknown; updated_at: string | null }> {
  try {
    const row: unknown = await db.prepare(
      'SELECT value_json, updated_at FROM admin_controls WHERE country_code = ? AND key = ?',
    ).bind(country, key).first();
    if (!isPlainObj(row)) return { value: null, updated_at: null };
    let value: unknown = null;
    if (typeof row.value_json === 'string' && row.value_json.length <= 65_536) {
      try { value = JSON.parse(row.value_json) as unknown; } catch { value = null; }
    }
    const ms = typeof row.updated_at === 'number' &&
      Number.isSafeInteger(row.updated_at) && row.updated_at > 0
      ? row.updated_at : null;
    return {
      value,
      // Backend updated_at is an ISO-8601 string; D1 stores epoch ms.
      updated_at: ms === null ? null
        : new Date(ms).toISOString().replace('Z', '+00:00'),
    };
  } catch { return { value: null, updated_at: null }; }
}
// seed_data.DEFAULT_THEME verbatim (Arabic values unicode-escaped).
// Shaary identity defaults (batch 1, documented limited backend
// exception to the brief's frontend-only rule): stored legacy values
// must never overwrite the identity, so validatedThemeValue rejects
// the pre-identity palette/fonts/names and reads fall back here.
const THEME_DEFAULTS: Record<string, string> = {
  primary_color: '#FF6A00',
  primary_hover: '#E65F00',
  secondary_color: '#161616',
  accent_color: '#C6F432',
  font_arabic_heading: "-apple-system, BlinkMacSystemFont, system-ui, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans Arabic', sans-serif",
  font_arabic_body: "-apple-system, BlinkMacSystemFont, system-ui, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans Arabic', sans-serif",
  font_latin_heading: "-apple-system, BlinkMacSystemFont, system-ui, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans Arabic', sans-serif",
  font_latin_body: "-apple-system, BlinkMacSystemFont, system-ui, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans Arabic', sans-serif",
  logo_text: '\u0634\u0627\u0631\u064a',
  logo_suffix: '.net',
  site_name: '\u0634\u0627\u0631\u064a',
  tagline_ar: '\u0628\u0646\u0642\u0631\u0628 \u0627\u0644\u0628\u0627\u064a\u0639 \u0628\u0627\u0644\u0634\u0627\u0631\u064a',
  tagline_en: 'We bring the seller closer to the buyer',
};
const LEGACY_THEME_COLORS = new Set([
  '#89cff0', '#6daee0', '#0a1128', '#d4af37', '#4fb6e6', '#2196d9',
  '#0f1b3a', '#0f1a35', '#151e32', '#1e293b', '#6cc2ee', '#a8d8ea',
  '#e8c547', '#b8941f', '#0b6fa4', '#095a86', '#8a6d1f', '#f1f6fa',
  '#e8f2fa', '#0f172a', '#475569', '#64748b', '#cbd5e1', '#e2e8f0',
  '#94a3b8', '#334155', '#f8fafc', '#f1f5f9', '#2563eb', '#60a5fa',
  '#10b981', '#ef4444', '#f59e0b', '#0f766e', '#01c9ff',
]);
const LEGACY_THEME_FONTS = new Set([
  'alexandria', 'tajawal', 'outfit', 'plus jakarta sans', 'inter',
]);
const LEGACY_THEME_NAMES = new Set([
  '\u0627\u0644\u062d\u0631\u0627\u062c',
  '\u0627\u0644\u062d\u0631\u0627\u062c \u0628\u0644\u0633',
  '\u0627\u0644\u062d\u0631\u0627\u062c \u0627\u0644\u062c\u062f\u064a\u062f',
  '\u0628\u0644\u0633',
]);
const THEME_FIELDS = Object.keys(THEME_DEFAULTS);
// server.py _validated_theme_value + the admin_set_theme stored-value
// cleanup rule for the remaining fields. Null = invalid, caller falls
// back to the default (read) or rejects (write).
function validatedThemeValue(field: string, value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (['primary_color', 'nav_color', 'primary_hover', 'secondary_color',
    'accent_color', 'background_color'].includes(field)) {
    if (LEGACY_THEME_COLORS.has(v.toLowerCase())) return null;
    return /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3}([0-9a-fA-F]{2})?)?$/.test(v)
      ? v : null;
  }
  if (field.startsWith('font_')) {
    if (LEGACY_THEME_FONTS.has(v.toLowerCase())) return null;
    return /^[A-Za-z0-9][A-Za-z0-9 \-]{0,59}$/.test(v) ? v : null;
  }
  if (field === 'logo_text' || field === 'logo_suffix') {
    if (LEGACY_THEME_NAMES.has(v)) return null;
  }
  if (field === 'site_name' || field === 'tagline_ar') {
    const limit = field === 'site_name' ? 80 : 160;
    if (v.length > limit || CTRL_RE.test(v) || /[<>]/.test(v)) return null;
    if (field === 'site_name' && (v.length === 0 || LEGACY_THEME_NAMES.has(v))) return null;
    return v;
  }
  return v.length <= 200 && !CTRL_RE.test(v) && !/[<>]/.test(v) ? v : null;
}
function flatTheme(stored: unknown): Row {
  const out: Row = {};
  for (const k of THEME_FIELDS) {
    out[k] = (isPlainObj(stored) ? validatedThemeValue(k, stored[k]) : null)
      ?? THEME_DEFAULTS[k];
  }
  return out;
}
// observability.health_payload/build_version: service is the Workers
// identity (index.ts /health), version only from fixed build-metadata
// env names, checks report the real D1 state (no mongo/redis here).
function healthParity(env: Env, checks: Row): Row {
  let version = 'unknown';
  for (const name of ['GIT_SHA', 'RENDER_GIT_COMMIT', 'SOURCE_VERSION',
    'APP_VERSION', 'BUILD_SHA']) {
    const v = envText(env, name).trim();
    if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v)) {
      version = v.length > 12 && /^[0-9a-fA-F]+$/.test(v) ? v.slice(0, 12) : v;
      break;
    }
  }
  return {
    service: 'shaary-workers', version,
    time: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    checks,
  };
}

// ---------------------------------------------------------------------------
// Read-only aggregates
// ---------------------------------------------------------------------------
async function countryCounts(db: D1Database, country: string, now: number): Promise<Row> {
  // Liquidity KPIs count REAL listings only; demo/sample rows are
  // reported separately as listings_demo, never mixed into the
  // market numbers the owner reads.
  // One conditional-aggregate scan of the country's listings
  // instead of four separate COUNT(*) scans (each re-read every
  // listing index entry of the country; this runs per country on
  // the monitoring snapshot + admin overview/metrics paths).
  const listingCounts = async (): Promise<{
    listings: number; active: number; pending: number; demo: number;
  }> => {
    const row: unknown = await db.prepare(
      'SELECT ' +
      'COALESCE(SUM(CASE WHEN COALESCE(is_demo, 0) = 0 THEN 1 ELSE 0 END), 0) AS listings, ' +
      "COALESCE(SUM(CASE WHEN COALESCE(is_demo, 0) = 0 AND status = 'active' THEN 1 ELSE 0 END), 0) AS active, " +
      "COALESCE(SUM(CASE WHEN COALESCE(is_demo, 0) = 0 AND status = 'pending_review' THEN 1 ELSE 0 END), 0) AS pending, " +
      'COALESCE(SUM(CASE WHEN is_demo = 1 THEN 1 ELSE 0 END), 0) AS demo ' +
      'FROM listings WHERE country_code = ? AND deleted_at IS NULL',
    ).bind(country).first();
    const num = (v: unknown): number => {
      const n = typeof v === 'bigint' ? Number(v) : v;
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
        throw new Error('count_malformed');
      }
      return n;
    };
    if (!isPlainObj(row)) throw new Error('count_malformed');
    return {
      listings: num(row.listings), active: num(row.active),
      pending: num(row.pending), demo: num(row.demo),
    };
  };
  const listingCountsSafe = async () => {
    try { return await listingCounts(); } catch (err) {
      // Pre-0020 D1 (no is_demo): demo reads 0, real counts still
      // answer -- the old per-count shape had the same fallback.
      if (!/no such column.*is_demo|has no column named.*is_demo/i
        .test(String(err))) throw err;
      const [listings, active, pending] = await Promise.all([
        count(db, 'SELECT COUNT(*) n FROM listings WHERE country_code = ? AND deleted_at IS NULL', country),
        count(db, "SELECT COUNT(*) n FROM listings WHERE country_code = ? AND status = 'active' AND deleted_at IS NULL", country),
        count(db, "SELECT COUNT(*) n FROM listings WHERE country_code = ? AND status = 'pending_review' AND deleted_at IS NULL", country),
      ]);
      return { listings, active, pending, demo: 0 };
    }
  };
  const [users, lc, reportsOpen, questionsPending] =
    await Promise.all([
      count(db, 'SELECT COUNT(*) n FROM users WHERE country_code = ? AND deleted_at IS NULL', country),
      listingCountsSafe(),
      count(db, "SELECT COUNT(*) n FROM reports WHERE country_code = ? AND status IN ('open','reviewing')", country),
      count(db, "SELECT COUNT(*) n FROM listing_questions WHERE country_code = ? AND moderation_state = 'pending'", country),
    ]);
  const { listings, active, pending, demo } = lc;
  void now;
  return {
    country, users, listings, listings_active: active, listings_pending: pending,
    listings_demo: demo,
    reports_open: reportsOpen,
    questions_pending: questionsPending,
  };
}

async function overview(ctx: Ctx): Promise<Response> {
  // Backend admin_overview parity (server.py 27685, stats 28018):
  // kpis/daily_7d/top_categories/top_keywords/queues/recent_actions/
  // security_indexes beside the native country counts. Country-scoped
  // (backend platform-wide). Deviations: category is category_id and
  // top_keywords q is q_norm (Workers has no slug/q_lower columns);
  // queue created_at stays epoch ms; report listing_id/
  // reported_user_id derive from target_type/target_id (D1 reports
  // has no such columns); recent_actions read audit_log (backend
  // admin_logs) with ip null (D1 stores only ip_hash, never echoed)
  // and ts ISO from created_at; security_indexes counts the real
  // migration-defined D1 indexes/tables in sqlite_master (no runtime
  // ensure step exists in Workers, so attempted = ok = existing).
  const now = Date.now();
  const base = await countryCounts(ctx.db, ctx.country, now);
  const [newUsers24h, messages24h, openReports, totalViews,
    coinsIssued7d, coinsSpent7d, totalClicks,
    indexCount, tableCount] = await Promise.all([
    count(ctx.db, 'SELECT COUNT(*) n FROM users WHERE country_code = ? AND created_at > ?', ctx.country, now - DAY),
    count(ctx.db, 'SELECT COUNT(*) n FROM messages WHERE country_code = ? AND created_at > ?', ctx.country, now - DAY),
    count(ctx.db, "SELECT COUNT(*) n FROM reports WHERE country_code = ? AND status = 'open'", ctx.country),
    count(ctx.db, 'SELECT COALESCE(SUM(view_count),0) n FROM listings WHERE country_code = ? AND deleted_at IS NULL', ctx.country),
    count(ctx.db, "SELECT COALESCE(SUM(delta),0) n FROM coins_ledger WHERE country_code = ? AND reason = 'referral' AND delta > 0 AND created_at >= ?", ctx.country, now - 7 * DAY).catch(() => 0),
    count(ctx.db, "SELECT COALESCE(SUM(-delta),0) n FROM coins_ledger WHERE country_code = ? AND reason IN ('boost_spend','feature_spend') AND created_at >= ?", ctx.country, now - 7 * DAY).catch(() => 0),
    count(ctx.db, 'SELECT COALESCE(SUM(click_count),0) n FROM listings WHERE country_code = ? AND deleted_at IS NULL', ctx.country),
    schemaObjectCount(ctx.db, 'index'),
    schemaObjectCount(ctx.db, 'table'),
  ]);
  const { results: topCats } = await ctx.db.prepare(
    "SELECT category_id AS category, COUNT(*) AS count FROM listings WHERE country_code = ? AND status = 'active' AND deleted_at IS NULL AND COALESCE(is_demo, 0) = 0 " +
    'GROUP BY category_id ORDER BY count DESC LIMIT 5',
  ).bind(ctx.country).all<Row>();
  const { results: topKw } = await ctx.db.prepare(
    'SELECT q_norm AS q, count FROM search_terms WHERE country_code = ? ORDER BY count DESC LIMIT 5',
  ).bind(ctx.country).all<Row>();
  const day0 = Math.floor(now / DAY) * DAY - 6 * DAY;
  const dailyGroup = async (sql: string): Promise<Map<number, number>> => {
    const { results } = await ctx.db.prepare(sql).bind(ctx.country, day0).all<Row>();
    const map = new Map<number, number>();
    for (const r of safeRows(results)) {
      if (typeof r.d === 'number' && typeof r.n === 'number') map.set(r.d, r.n);
    }
    return map;
  };
  const [dailyUsers, dailyListings, dailyViews] = await Promise.all([
    dailyGroup('SELECT CAST((created_at - ?2) / 86400000 AS INTEGER) AS d, COUNT(*) AS n FROM users WHERE country_code = ?1 AND created_at >= ?2 GROUP BY d'),
    dailyGroup('SELECT CAST((created_at - ?2) / 86400000 AS INTEGER) AS d, COUNT(*) AS n FROM listings WHERE country_code = ?1 AND created_at >= ?2 GROUP BY d'),
    dailyGroup('SELECT CAST((created_at - ?2) / 86400000 AS INTEGER) AS d, COALESCE(SUM(view_count),0) AS n FROM listings WHERE country_code = ?1 AND created_at >= ?2 GROUP BY d'),
  ]);
  const daily7d = Array.from({ length: 7 }, (_, i) => ({
    date: new Date(day0 + i * DAY).toISOString().slice(0, 10),
    users: dailyUsers.get(i) ?? 0,
    listings: dailyListings.get(i) ?? 0,
    views: dailyViews.get(i) ?? 0,
  }));
  const { results: pendingRows } = await ctx.db.prepare(
    'SELECT id, title, category_id AS category, country_code, created_at, seller_id AS user_id ' +
    "FROM listings WHERE country_code = ? AND status = 'pending_review' AND deleted_at IS NULL " +
    'ORDER BY created_at DESC LIMIT 5',
  ).bind(ctx.country).all<Row>();
  const { results: reportRows } = await ctx.db.prepare(
    'SELECT id, reason, target_type, target_id, reporter_id, country_code, status, created_at ' +
    "FROM reports WHERE country_code = ? AND status = 'open' ORDER BY created_at DESC LIMIT 5",
  ).bind(ctx.country).all<Row>();
  const { results: actionRows } = await ctx.db.prepare(
    'SELECT id, actor_id, action, target_id, details_json, created_at FROM audit_log ' +
    'WHERE country_code = ? ORDER BY created_at DESC LIMIT 10',
  ).bind(ctx.country).all<Row>();
  return jsonNoStore({
    ...base, generated_at: now,
    kpis: {
      users: base.users, new_users_24h: newUsers24h,
      active_listings: base.listings_active,
      pending_moderation: base.listings_pending,
      open_reports: openReports, messages_24h: messages24h,
      total_views: totalViews, total_clicks: totalClicks,
      coins_issued_7d: coinsIssued7d, coins_spent_7d: coinsSpent7d,
    },
    daily_7d: daily7d,
    top_categories: safeRows(topCats).filter((r) =>
      boundedStr(r.category, 64) && r.category.length > 0),
    top_keywords: safeRows(topKw).filter((r) =>
      boundedStr(r.q, 200) && r.q.length > 0),
    queues: {
      pending_listings: safeRows(pendingRows, ctx.country).filter((r) =>
        boundedStr(r.title, 500)),
      open_reports: safeRows(reportRows, ctx.country).map((r) => ({
        ...r,
        listing_id: r.target_type === 'listing' ? r.target_id : null,
        reported_user_id: r.target_type === 'user' ? r.target_id : null,
      })),
    },
    recent_actions: safeRows(actionRows).map((r) => {
      let meta: unknown = {};
      if (typeof r.details_json === 'string' && r.details_json.length <= 8192) {
        try {
          const parsed: unknown = JSON.parse(r.details_json);
          if (isPlainObj(parsed)) meta = parsed;
        } catch { meta = {}; }
      }
      return {
        id: r.id, admin_id: r.actor_id, action: r.action,
        target_id: r.target_id, meta, ip: null,
        ts: typeof r.created_at === 'number'
          ? new Date(r.created_at).toISOString().replace('Z', '+00:00')
          : null,
      };
    }),
    security_indexes: {
      attempted: indexCount, ok: indexCount, failed: 0,
      collections: tableCount, failures: [],
    },
  });
}

async function countryOverview(request: Request, env: Env, url: URL): Promise<Response> {
  const ctx = await requireStaff(request, env, url, 'admin');
  if (!isCtx(ctx)) return ctx.error;
  // No silent all-countries aggregate: default is the admin's own
  // country; another country only when explicitly named (the
  // overview selector always names one). There is no ALL scope.
  const countries = [ctx.country];
  const items: Row[] = [];
  for (const cc of countries) {
    let db: unknown;
    try { db = dbForCountry(env, cc); } catch { db = undefined; }
    if (!db) { items.push({ country: cc, db_configured: false }); continue; }
    if (!dbSane(db)) {
      items.push({ country: cc, db_configured: true, error: 'query_failed' });
      continue;
    }
    try { items.push({ ...(await countryCounts(db, cc, Date.now())), db_configured: true }); }
    catch { items.push({ country: cc, db_configured: true, error: 'query_failed' }); }
  }
  return jsonNoStore({ items, generated_at: Date.now() });
}

// Backend _group_counts shape: {value: count} object, null keys dropped.
async function groupCounts(db: D1Database, sql: string, ...binds: unknown[]): Promise<Row> {
  const { results } = await db.prepare(sql).bind(...binds).all<Row>();
  const out: Row = {};
  for (const r of safeRows(results)) {
    if (boundedStr(r.k, 64) && r.k.length > 0 && typeof r.n === 'number' &&
        Number.isSafeInteger(r.n) && r.n >= 0) out[r.k] = r.n;
  }
  return out;
}
function pct1(n: number, total: number): number | null {
  return total ? Math.round((1000 * n) / total) / 10 : null;
}
function sumCounts(obj: Row): number {
  return Object.values(obj).reduce((a: number, v) => a + (v as number), 0);
}

async function stats(ctx: Ctx): Promise<Response> {
  const now = Date.now();
  const base = await countryCounts(ctx.db, ctx.country, now);
  const [newUsers7d, newListings7d, banned, moderators, admins,
    openReports, messages24h, newUsers24h, adsActive, totals] = await Promise.all([
    count(ctx.db, 'SELECT COUNT(*) n FROM users WHERE country_code = ? AND created_at >= ?', ctx.country, now - 7 * DAY),
    count(ctx.db, 'SELECT COUNT(*) n FROM listings WHERE country_code = ? AND created_at >= ?', ctx.country, now - 7 * DAY),
    count(ctx.db, "SELECT COUNT(*) n FROM users WHERE country_code = ? AND status = 'banned'", ctx.country),
    count(ctx.db, "SELECT COUNT(*) n FROM users WHERE country_code = ? AND role = 'moderator' AND deleted_at IS NULL", ctx.country),
    count(ctx.db, "SELECT COUNT(*) n FROM users WHERE country_code = ? AND role = 'admin' AND deleted_at IS NULL", ctx.country),
    // Backend admin_stats parity keys (country-scoped Workers mapping).
    count(ctx.db, "SELECT COUNT(*) n FROM reports WHERE country_code = ? AND status = 'open'", ctx.country),
    count(ctx.db, 'SELECT COUNT(*) n FROM messages WHERE country_code = ? AND created_at > ?', ctx.country, now - DAY),
    count(ctx.db, 'SELECT COUNT(*) n FROM users WHERE country_code = ? AND created_at > ?', ctx.country, now - DAY),
    count(ctx.db, 'SELECT COUNT(*) n FROM ads WHERE country_code = ? AND is_active = 1', ctx.country),
    count(ctx.db, 'SELECT COALESCE(SUM(view_count),0) n FROM listings WHERE country_code = ? AND deleted_at IS NULL', ctx.country),
    count(ctx.db, "SELECT COALESCE(SUM(delta),0) n FROM coins_ledger WHERE country_code = ? AND reason = 'referral' AND delta > 0 AND created_at >= ?", ctx.country, now - 7 * DAY).catch(() => 0),
    count(ctx.db, "SELECT COALESCE(SUM(-delta),0) n FROM coins_ledger WHERE country_code = ? AND reason IN ('boost_spend','feature_spend') AND created_at >= ?", ctx.country, now - 7 * DAY).catch(() => 0),
  ]);
  const totalClicks = await count(ctx.db,
    'SELECT COALESCE(SUM(click_count),0) n FROM listings WHERE country_code = ? AND deleted_at IS NULL', ctx.country);
  const { results: topCats } = await ctx.db.prepare(
    "SELECT category_id AS category, COUNT(*) AS count FROM listings WHERE country_code = ? AND status = 'active' AND deleted_at IS NULL AND COALESCE(is_demo, 0) = 0 " +
    'GROUP BY category_id ORDER BY count DESC LIMIT 5',
  ).bind(ctx.country).all<Row>();
  const { results: topKw } = await ctx.db.prepare(
    'SELECT q_norm AS q, count FROM search_terms WHERE country_code = ? ORDER BY count DESC LIMIT 5',
  ).bind(ctx.country).all<Row>();
  // Daily 7d (UTC days, backend admin_stats): users/listings created
  // that day; views = view_count sum of listings created that day
  // (the backend approximation, kept as-is).
  const day0 = Math.floor(now / DAY) * DAY - 6 * DAY;
  const dailyGroup = async (sql: string): Promise<Map<number, number>> => {
    const { results } = await ctx.db.prepare(sql).bind(ctx.country, day0).all<Row>();
    const map = new Map<number, number>();
    for (const r of safeRows(results)) {
      if (typeof r.d === 'number' && typeof r.n === 'number') map.set(r.d, r.n);
    }
    return map;
  };
  const [dailyUsers, dailyListings, dailyViews] = await Promise.all([
    dailyGroup('SELECT CAST((created_at - ?2) / 86400000 AS INTEGER) AS d, COUNT(*) AS n FROM users WHERE country_code = ?1 AND created_at >= ?2 GROUP BY d'),
    dailyGroup('SELECT CAST((created_at - ?2) / 86400000 AS INTEGER) AS d, COUNT(*) AS n FROM listings WHERE country_code = ?1 AND created_at >= ?2 GROUP BY d'),
    dailyGroup('SELECT CAST((created_at - ?2) / 86400000 AS INTEGER) AS d, COALESCE(SUM(view_count),0) AS n FROM listings WHERE country_code = ?1 AND created_at >= ?2 GROUP BY d'),
  ]);
  const daily7d = Array.from({ length: 7 }, (_, i) => ({
    date: new Date(day0 + i * DAY).toISOString().slice(0, 10),
    users: dailyUsers.get(i) ?? 0,
    listings: dailyListings.get(i) ?? 0,
    views: dailyViews.get(i) ?? 0,
  }));
  return jsonNoStore({
    ...base, new_users_7d: newUsers7d, new_listings_7d: newListings7d,
    users_banned: banned, team: { moderators, admins }, generated_at: now,
    active_listings: base.listings_active,
    pending_moderation: base.listings_pending,
    open_reports: openReports, messages_24h: messages24h,
    new_users_24h: newUsers24h, ads: adsActive,
    total_views: totals, total_clicks: totalClicks,
    top_categories: safeRows(topCats).filter((r) => boundedStr(r.category, 64) && r.category.length > 0),
    top_keywords: safeRows(topKw).filter((r) => boundedStr(r.q, 200) && r.q.length > 0),
    daily_7d: daily7d,
  });
}

function daysParam(url: URL): number | null {
  const n = decimalParam(url, 'days');
  if (n === null) return 30;
  return n !== 'invalid' && n >= 1 && n <= 90 ? n : null;
}

async function analytics(ctx: Ctx, url: URL, kind: string): Promise<Response> {
  if (kind === 'overview') {
    // Backend admin_analytics_overview parity: days default 7, clamped
    // 1..90 (invalid -> 400 days_invalid, backend 422). Workers stays
    // country-scoped (backend aggregates platform-wide), so
    // top_countries can only ever carry this country. D1
    // analytics_events has no visitor/session/category/listing
    // columns: unique_visitors reads phase5_visitor_events
    // visitor_hash, unique_sessions reads real auth sessions active
    // in the window, and top_categories/top_listings read the real
    // listing_counter_events view ledger joined to listings
    // (category = category_id, backend slug) instead of client-
    // supplied props. events_total is the true COUNT (backend sums
    // its LIMIT-100 event_counts, truncating past 100 event names).
    const rawDays = decimalParam(url, 'days');
    if (rawDays === 'invalid') return bad('days_invalid');
    const days = Math.max(1, Math.min(90, rawDays ?? 7));
    const since = Date.now() - days * DAY;
    const [users, listings, searches, views, clicks, eventsTotal,
      uniqueVisitors, uniqueSessions] = await Promise.all([
      count(ctx.db, 'SELECT COUNT(*) n FROM users WHERE country_code = ? AND created_at >= ?', ctx.country, since),
      count(ctx.db, 'SELECT COUNT(*) n FROM listings WHERE country_code = ? AND created_at >= ?', ctx.country, since),
      count(ctx.db, 'SELECT COUNT(*) n FROM search_events WHERE country_code = ? AND created_at >= ?', ctx.country, since),
      count(ctx.db, "SELECT COUNT(*) n FROM listing_counter_events WHERE country_code = ? AND kind = 'view' AND created_at >= ?", ctx.country, since),
      count(ctx.db, "SELECT COUNT(*) n FROM listing_counter_events WHERE country_code = ? AND kind = 'click' AND created_at >= ?", ctx.country, since),
      count(ctx.db, 'SELECT COUNT(*) n FROM analytics_events WHERE country_code = ? AND created_at >= ?', ctx.country, since),
      count(ctx.db, 'SELECT COUNT(DISTINCT visitor_hash) n FROM phase5_visitor_events WHERE country_code = ? AND created_at >= ?', ctx.country, since),
      count(ctx.db, 'SELECT COUNT(*) n FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.country_code = ? AND COALESCE(s.last_used_at, s.created_at) >= ?', ctx.country, since),
    ]);
    const { results: dailyListings } = await ctx.db.prepare(
      'SELECT CAST(created_at / 86400000 AS INTEGER) AS day, COUNT(*) AS listings FROM listings ' +
      'WHERE country_code = ? AND created_at >= ? GROUP BY day ORDER BY day ASC LIMIT 92',
    ).bind(ctx.country, since).all<Row>();
    const { results: eventCountRows } = await ctx.db.prepare(
      'SELECT event_name AS event, COUNT(*) AS count FROM analytics_events ' +
      'WHERE country_code = ? AND created_at >= ? GROUP BY event_name ' +
      'ORDER BY count DESC, event ASC LIMIT 100',
    ).bind(ctx.country, since).all<Row>();
    const eventCounts = safeRows(eventCountRows).filter((r) =>
      boundedStr(r.event, 64) && r.event.length > 0 &&
      typeof r.count === 'number' && Number.isSafeInteger(r.count) && r.count >= 0);
    const { results: dailyRows } = await ctx.db.prepare(
      "SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') AS date, " +
      'event_name AS event, COUNT(*) AS count FROM analytics_events ' +
      'WHERE country_code = ? AND created_at >= ? GROUP BY date, event ' +
      'ORDER BY date ASC, event ASC LIMIT 1000',
    ).bind(ctx.country, since).all<Row>();
    const daily = safeRows(dailyRows).filter((r) =>
      boundedStr(r.date, 10) && boundedStr(r.event, 64) &&
      typeof r.count === 'number' && Number.isSafeInteger(r.count) && r.count >= 0);
    const funnel: Row = {
      page_view: 0, search: 0, listing_view: 0, contact_seller: 0,
      chat_started: 0, listing_created: 0, listing_published: 0,
    };
    for (const r of eventCounts) {
      if (typeof r.event === 'string' && r.event in funnel) funnel[r.event] = r.count;
    }
    const { results: topCatRows } = await ctx.db.prepare(
      'SELECT l.category_id AS key, COUNT(*) AS count ' +
      'FROM listing_counter_events e JOIN listings l ON l.id = e.listing_id ' +
      "WHERE e.country_code = ? AND e.kind = 'view' AND e.created_at >= ? " +
      'GROUP BY l.category_id ORDER BY count DESC, key ASC LIMIT 10',
    ).bind(ctx.country, since).all<Row>();
    const topCategories = safeRows(topCatRows).filter((r) =>
      boundedStr(r.key, 128) && r.key.length > 0 &&
      typeof r.count === 'number' && Number.isSafeInteger(r.count) && r.count >= 0);
    const { results: topListingRows } = await ctx.db.prepare(
      'SELECT l.id AS id, COUNT(*) AS views, l.title AS title, ' +
      'l.category_id AS category FROM listing_counter_events e ' +
      'JOIN listings l ON l.id = e.listing_id ' +
      "WHERE e.country_code = ? AND e.kind = 'view' AND e.created_at >= ? " +
      'GROUP BY l.id ORDER BY views DESC, l.id ASC LIMIT 10',
    ).bind(ctx.country, since).all<Row>();
    const topListings = safeRows(topListingRows).filter((r) =>
      boundedStr(r.title, 200) && boundedStr(r.category, 128) &&
      typeof r.views === 'number' && Number.isSafeInteger(r.views) && r.views >= 0);
    return jsonNoStore({
      country: ctx.country, days, new_users: users, new_listings: listings,
      searches, listing_views: views, listing_clicks: clicks,
      daily_listings: safeRows(dailyListings),
      since: new Date(since).toISOString().replace('Z', '+00:00'),
      events_total: eventsTotal,
      unique_visitors: uniqueVisitors, unique_sessions: uniqueSessions,
      event_counts: eventCounts, daily, funnel,
      top_categories: topCategories,
      top_countries: eventsTotal > 0
        ? [{ key: ctx.country, count: eventsTotal }] : [],
      top_listings: topListings,
    });
  }
  const days = daysParam(url);
  if (days === null) return bad('days_invalid');
  const since = Date.now() - days * DAY;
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
    return safeRows(results);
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

async function liveInfra(ctx: Ctx, env: Env): Promise<Response> {
  const present = (v: unknown): boolean => v !== undefined && v !== null && v !== '';
  const countryDbs: Record<string, boolean> = {};
  for (const cc of supportedList()) {
    countryDbs[cc] = present((env as unknown as Row)[`DB_${cc}`]);
  }
  let dbOk = false;
  try { dbOk = (await count(ctx.db, 'SELECT 1 n')) === 1; } catch { dbOk = false; }
  return jsonNoStore({
    country: ctx.country,
    environment: boundedStr(env.ENVIRONMENT, 64) ? env.ENVIRONMENT : null,
    db_ok: dbOk, shared_db: present(env.DB), country_dbs: countryDbs,
    media_r2: present(env.MEDIA), chat_do: present(env.CHAT_DO),
    auction_do: present(env.AUCTION_DO), cron_secret_configured: present(env.CRON_SECRET),
    kyc_enabled: false, kyc_legally_blocked: true,
  });
}

// Monitoring contract (2026-12-29): the web/mobile admin panels read
// latest/history/metrics/indexnow/email_alerts_configured, but this
// handler only returned {country, items} -- so both panels rendered
// "pending" forever and claimed email alerts were unconfigured even
// with MONITORING_ALERT_EMAIL planted. The response now carries the
// panel contract derived from the real snapshots (items kept for
// existing consumers), real IndexNow queue counts, and the booleans-
// only alert-channel status. No latency is fabricated: Workers has
// no measured p95 here, so metrics.latency_ms stays empty.
async function indexnowCounts(db: D1Database, country: string): Promise<Row> {
  try {
    const row: unknown = await db.prepare(
      "SELECT COALESCE(SUM(status IN ('queued','unconfigured')), 0) AS pending, " +
      "COALESCE(SUM(status = 'failed'), 0) AS failed " +
      'FROM indexnow_submissions WHERE country_code = ?',
    ).bind(country).first();
    const num = (v: unknown): number =>
      typeof v === 'number' && Number.isFinite(v) && v >= 0
        ? Math.trunc(v) : 0;
    return isPlainObj(row)
      ? { pending: num(row.pending), failed: num(row.failed) }
      : { pending: 0, failed: 0 };
  } catch {
    return { pending: 0, failed: 0 };
  }
}

function monitoringChecks(metrics: Row, indexnow: Row, alert: Row): Row[] {
  const num = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0;
  const emailOk = alert.email_configured === true;
  const failed = num(indexnow.failed);
  const pending = num(indexnow.pending);
  return [
    { name: 'database', ok: true, warning: false,
      detail: `users: ${num(metrics.users)} · listings: ${num(metrics.listings)} · reports_open: ${num(metrics.reports_open)}` },
    { name: 'indexnow', ok: failed === 0, warning: pending > 0,
      detail: `pending: ${pending} · failed: ${failed}` },
    { name: 'email_alerts', ok: true, warning: !emailOk,
      detail: emailOk ? 'configured' : 'not_configured' },
    { name: 'sentry_alerts', ok: true, warning: false,
      detail: alert.sentry_configured === true ? 'configured' : 'not_configured' },
  ];
}

function monitoringLatest(item: Row, indexnow: Row, alert: Row): Row {
  const metrics = isPlainObj(item.metrics) ? item.metrics : {};
  const stored = Array.isArray(metrics.checks)
    ? metrics.checks.filter((c: unknown) => isPlainObj(c) &&
        typeof c.name === 'string').slice(0, 20)
    : [];
  const checks = stored.length ? stored : monitoringChecks(metrics, indexnow, alert);
  const failedCount = checks.filter((c: Row) => c.ok !== true).length;
  const warningCount = checks.filter((c: Row) => c.ok === true && c.warning === true).length;
  const checkedAt = typeof item.checked_at === 'number' ? item.checked_at : 0;
  return {
    id: item.id,
    status: failedCount > 0 ? 'down' : warningCount > 0 ? 'degraded' : 'healthy',
    checked_at: checkedAt ? new Date(checkedAt).toISOString() : null,
    failed_count: failedCount,
    warning_count: warningCount,
    checks,
  };
}

async function monitoringSnapshot(db: D1Database, country: string, now: number, id?: string, env?: Env): Promise<Row> {
  // Cron snapshots are bucketed by hour and INSERT OR IGNOREd, so
  // a duplicate tick in the same hour (hourly + daily at 03:00
  // UTC, or a manual rerun) used to pay the full country recount
  // and then discard it. Probe the bucket first; explicit-id
  // admin runs always recount.
  if (id === undefined) {
    const snapId = `mon:${country}:${Math.floor(now / 3_600_000)}`;
    const existing: unknown = await db.prepare(
      'SELECT id, ok, checked_at FROM monitoring_snapshots WHERE id = ?',
    ).bind(snapId).first().catch(() => null);
    if (isPlainObj(existing) && existing.id === snapId) {
      return { id: snapId, country,
        ok: existing.ok === 1,
        checked_at: typeof existing.checked_at === 'number'
          ? existing.checked_at : now,
        metrics: {}, existing: true };
    }
  }
  const metrics = await countryCounts(db, country, now);
  const indexnow = await indexnowCounts(db, country);
  const alert = env ? monitoringAlertStatus(env)
    : { email_configured: false, sentry_configured: false, configured: false };
  const checks = monitoringChecks(metrics, indexnow, alert);
  const ok = checks.every((c) => c.ok === true);
  const full: Row = { ...metrics, indexnow, checks };
  const snapId = id ?? `mon:${country}:${Math.floor(now / 3_600_000)}`;
  await db.prepare(
    'INSERT OR IGNORE INTO monitoring_snapshots (id, country_code, ok, metrics_json, checked_at) VALUES (?, ?, ?, ?, ?)',
  ).bind(snapId, country, ok ? 1 : 0, JSON.stringify(full), now).run();
  return { id: snapId, country, ok, checked_at: now, metrics: full };
}

async function monitoring(ctx: Ctx, env: Env, run: boolean): Promise<Response> {
  const alert = monitoringAlertStatus(env);
  const indexnow = await indexnowCounts(ctx.db, ctx.country);
  if (run) {
    const snap = await monitoringSnapshot(ctx.db, ctx.country, Date.now(), crypto.randomUUID(), env);
    await audit(ctx, 'admin.monitoring.run', 'monitoring', String(snap.id), 'admin_monitoring_run');
    const latest = monitoringLatest(snap, indexnow, alert);
    return jsonNoStore({
      ...snap, latest, history: [latest],
      metrics: { latency_ms: {}, errors_total: latest.failed_count },
      indexnow, email_alerts_configured: alert.email_configured,
      alert_channels: alert,
    });
  }
  const { results } = await ctx.db.prepare(
    'SELECT id, country_code, ok, metrics_json, checked_at FROM monitoring_snapshots ' +
    'WHERE country_code = ? ORDER BY checked_at DESC LIMIT 20',
  ).bind(ctx.country).all<Row>();
  const items: Row[] = [];
  for (const r of safeRows(results, ctx.country)) {
    if (cleanId(r.id) === null || (r.ok !== 0 && r.ok !== 1) ||
        typeof r.checked_at !== 'number' ||
        typeof r.metrics_json !== 'string' || r.metrics_json.length > 65_536) continue;
    let metrics: unknown;
    try { metrics = JSON.parse(r.metrics_json); } catch { continue; }
    if (!isPlainObj(metrics)) continue;
    items.push({ id: r.id, country: r.country_code, ok: r.ok === 1,
      checked_at: r.checked_at, metrics });
  }
  const history = items.slice(0, 10).map((item) => monitoringLatest(item, indexnow, alert));
  const latest = history[0] ?? null;
  return jsonNoStore({
    country: ctx.country, items, latest, history,
    metrics: { latency_ms: {}, errors_total: latest?.failed_count ?? 0 },
    indexnow, email_alerts_configured: alert.email_configured,
    alert_channels: alert,
  });
}

// ---------------------------------------------------------------------------
// Config: controls / feature flags / theme / AI (economy removed, S06)
// ---------------------------------------------------------------------------
// Backend get/update_ai_config parity (server.py 26083/26099): the flat
// 9-key view over the stored ai_config control. Defaults are the
// backend's (mode automatic, rotation/fallback on, max_attempts 3,
// quota_threshold_pct 90, cooldown_seconds 60, order from the stored
// value, else AI_PROVIDER_ORDER, else ['gemini']). The Workers-native
// enabled/provider_order keys ride along and stay in sync with order.
// Deviation: Workers has no provider registry to filter order/primary/
// providers against (backend ai_orchestrator.status), so names are
// bounded-pattern validated instead of allowlisted; a stored 0 for
// quota/cooldown is preserved (backend GET's `or` default would
// resurrect 90/60 after a PUT of 0).
function aiName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9_.-]{0,59}$/.test(s) ? s : null;
}
function aiOrder(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    const name = aiName(item);
    if (name !== null && !out.includes(name)) out.push(name);
    if (out.length >= 20) break;
  }
  return out;
}
function aiNum(v: unknown, fallback: number, min: number, max: number,
    integer: boolean): number {
  // Backend int()/float() coercion incl. numeric strings, then clamp;
  // unconvertible input falls back (backend except-branch defaults).
  let n: number;
  if (typeof v === 'boolean') n = v ? 1 : 0;
  else if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && v.trim() !== '') n = Number(v);
  else return fallback;
  if (!Number.isFinite(n)) return fallback;
  if (integer) n = Math.trunc(n);
  return Math.max(min, Math.min(max, n));
}
function aiProviders(v: unknown): Row {
  // Backend providers patch shape: enabled bool, weight 1..100,
  // daily/monthly/rpm/rpd/tpm limits 0..10_000_000; invalid numeric
  // fields are dropped, never stored.
  const out: Row = {};
  if (!isPlainObj(v)) return out;
  for (const [rawName, patch] of Object.entries(v).slice(0, 20)) {
    const name = aiName(rawName);
    if (name === null || !isPlainObj(patch)) continue;
    const item: Row = {};
    if (patch.enabled !== undefined) item.enabled = Boolean(patch.enabled);
    if (patch.weight !== undefined &&
        typeof patch.weight !== 'boolean' &&
        Number.isFinite(Number(patch.weight)) &&
        String(patch.weight).trim() !== '') {
      item.weight = aiNum(patch.weight, 1, 1, 100, true);
    }
    for (const field of ['daily_limit', 'monthly_limit', 'rpm_limit',
        'rpd_limit', 'tpm_limit']) {
      const raw = patch[field];
      if (raw !== undefined && typeof raw !== 'boolean' &&
          Number.isFinite(Number(raw)) && String(raw).trim() !== '') {
        item[field] = aiNum(raw, 0, 0, 10_000_000, true);
      }
    }
    out[name] = item;
  }
  return out;
}
function aiConfigView(env: Env, stored: unknown): Row {
  const doc: Row = isPlainObj(stored) ? stored : {};
  let order = aiOrder(doc.order);
  if (order.length === 0) order = aiOrder(doc.provider_order);
  if (order.length === 0) {
    order = aiOrder(envText(env, 'AI_PROVIDER_ORDER').split(','));
  }
  if (order.length === 0) order = ['gemini'];
  const mode = typeof doc.mode === 'string' &&
    ['automatic', 'priority', 'manual'].includes(doc.mode.toLowerCase())
    ? doc.mode.toLowerCase() : 'automatic';
  return {
    mode,
    primary: aiName(doc.primary) ?? '',
    rotation_enabled: doc.rotation_enabled === undefined
      ? true : Boolean(doc.rotation_enabled),
    fallback_enabled: doc.fallback_enabled === undefined
      ? true : Boolean(doc.fallback_enabled),
    max_attempts: aiNum(doc.max_attempts, 3, 1, 20, true),
    quota_threshold_pct: aiNum(doc.quota_threshold_pct, 90, 0, 100, false),
    cooldown_seconds: aiNum(doc.cooldown_seconds, 60, 0, 86_400, true),
    order,
    providers: aiProviders(doc.providers),
    enabled: doc.enabled !== false,
    provider_order: order,
  };
}

// Site banner: ONE canonical control. The admin panel saves key
// 'banner' with {enabled,text_ar,text_en,url,level}; the legacy
// Workers key is 'site_banner' with {text,is_active,link_url,
// starts_at,ends_at}; the public clients render the flat admin
// shape. Before this unification the three shapes never met: an
// admin-saved banner was stored under a key/shape no public reader
// consumed, so the maintenance banner could never appear on web or
// mobile. Stored value now carries both alias sets; reads accept
// either legacy row ('site_banner' wins) in one indexed query.
const BANNER_LEVELS = ['info', 'warning', 'success', 'danger', 'error'];
function normalizeBannerControl(raw: unknown): Row | null {
  if (!isPlainObj(raw)) return null;
  if (raw.is_active !== undefined && typeof raw.is_active !== 'boolean') return null;
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') return null;
  const enabled = raw.enabled !== undefined ? raw.enabled
    : raw.is_active !== undefined ? raw.is_active : true;
  const textAr = str(raw.text_ar, 300) ?? str(raw.text, 500) ?? '';
  const textEn = str(raw.text_en, 300) ?? '';
  // An enabled banner with no copy is a save error; a disabled one
  // may be cleared to empty (the admin panel's off switch).
  if (enabled && !textAr && !textEn) return null;
  if ((raw.text_ar !== undefined && raw.text_ar !== '' && raw.text_ar !== null && !str(raw.text_ar, 300))
      || (raw.text_en !== undefined && raw.text_en !== '' && raw.text_en !== null && !str(raw.text_en, 300))
      || (raw.text !== undefined && raw.text !== '' && raw.text !== null && !str(raw.text, 500))) {
    return null;
  }
  const level = typeof raw.level === 'string' && BANNER_LEVELS.includes(raw.level)
    ? raw.level : 'info';
  if (raw.level !== undefined && raw.level !== null
      && !(typeof raw.level === 'string' && BANNER_LEVELS.includes(raw.level))) return null;
  const linkRaw = raw.url !== undefined && raw.url !== '' ? raw.url : raw.link_url;
  let link = '';
  if (linkRaw !== undefined && linkRaw !== null && linkRaw !== '') {
    const v = validUrl(linkRaw);
    // Operational notice only: never an affiliate/payment banner.
    if (v === 'invalid' || v === null
        || /(affiliate|checkout|payment|wallet|showcase|topup)/i.test(v)) return null;
    link = v;
  }
  const clean: Row = {
    text: textAr || textEn, text_ar: textAr, text_en: textEn,
    is_active: enabled, enabled, level, link_url: link, url: link,
  };
  for (const k of ['starts_at', 'ends_at'] as const) {
    if (raw[k] === undefined || raw[k] === null) continue;
    const n = intIn(raw[k], 0, 4_102_444_800_000);
    if (n === null) return null;
    clean[k] = n;
  }
  // An inverted/empty window can never show: reject the save instead
  // of storing a banner the admin believes is scheduled.
  if (typeof clean.starts_at === 'number' && typeof clean.ends_at === 'number'
      && clean.ends_at <= clean.starts_at) return null;
  return clean;
}
async function getBannerControl(db: D1Database, country: string): Promise<Row | null> {
  try {
    const res: unknown = await db.prepare(
      "SELECT key, value_json FROM admin_controls WHERE country_code = ? AND key IN ('site_banner', 'banner')",
    ).bind(country).all();
    const rows = isPlainObj(res) && Array.isArray(res.results) ? res.results : [];
    let legacy: Row | null = null;
    for (const row of rows) {
      if (!isPlainObj(row) || typeof row.value_json !== 'string'
          || row.value_json.length > 65_536) continue;
      let parsed: unknown = null;
      try { parsed = JSON.parse(row.value_json) as unknown; } catch { continue; }
      const clean = normalizeBannerControl(parsed);
      if (!clean) continue;
      if (row.key === 'site_banner') return clean;
      legacy = clean;
    }
    return legacy;
  } catch { return null; }
}

async function configGet(ctx: Ctx, env: Env, key: string): Promise<Response> {
  if (key === 'referrals_config') return removedEconomyResponse();
  if (key === 'economy_config') {
    const cfg = await loadCoinsConfig(ctx.db, ctx.country);
    const { epoch_ms: _epoch, ...view } = cfg;
    return jsonNoStore({
      country: ctx.country, key, value: view, ...view,
      packages: cfg.boost_products,
      purchasable: false, earn_via: ['referral_invite'],
      spend_on: ['listing_upgrade'],
    });
  }
  if (key === 'ai_config') {
    const stored = await getControl(ctx.db, ctx.country, key);
    const view = aiConfigView(env, stored);
    return jsonNoStore({
      country: ctx.country, key, value: view,
      configured: stored !== null, ...view,
    });
  }
  if (key === 'feature_flags') {
    const meta = await getControlMeta(ctx.db, ctx.country, key);
    return jsonNoStore({
      country: ctx.country,
      feature_flags: await featureFlags(env, ctx.db, ctx.country),
      flags: rolloutFlags(env, meta.value),
      env_overrides: flagEnvOverrides(env),
      updated_at: meta.updated_at,
    });
  }
  if (key === 'banner' || key === 'site_banner') {
    const banner = await getBannerControl(ctx.db, ctx.country);
    return jsonNoStore({
      country: ctx.country, key, value: banner, configured: banner !== null,
    });
  }
  const stored = await getControl(ctx.db, ctx.country, key);
  return jsonNoStore({ country: ctx.country, key, value: stored, configured: stored !== null });
}

async function configPut(
  ctx: Ctx, env: Env, key: string, body: Row, action: string,
): Promise<Response> {
  if (key === 'referrals_config') return removedEconomyResponse();
  if (key === 'economy_config') {
    // Referral/package config only: validateCoinsConfigPatch is the
    // single allowlist (no welcome/publish/share/milestone/money/
    // epoch keys can ever be stored). Writes go to economy_config,
    // the table the coins routes read, in one batch + audit.
    const raw: unknown = body.config ?? body.value ?? body;
    const entries = validateCoinsConfigPatch(raw);
    if (!entries) return bad('config_invalid');
    const now = Date.now();
    await ctx.db.batch(entries.map(([k, v]) => ctx.db.prepare(
      'INSERT INTO economy_config (country_code, key, value_json, ' +
      'updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ' +
      'ON CONFLICT(country_code, key) DO UPDATE SET ' +
      'value_json = excluded.value_json, ' +
      'updated_by = excluded.updated_by, ' +
      'updated_at = excluded.updated_at',
    ).bind(ctx.country, k, JSON.stringify(v), ctx.actor.user.id, now)));
    await audit(ctx, action, 'admin_control', key,
      str(body.reason, 500) ?? action,
      { keys: entries.map(([k]) => k) });
    const cfg = await loadCoinsConfig(ctx.db, ctx.country);
    const { epoch_ms: _epoch, ...view } = cfg;
    return jsonNoStore({
      country: ctx.country, key, value: view, ...view,
      packages: cfg.boost_products, purchasable: false,
    });
  }
  let value: unknown = body.value ?? body.config ?? body;
  if (key === 'feature_flags') {
    const raw: unknown = body.feature_flags ?? body.flags ?? body.value ?? body;
    if (!isPlainObj(raw)) return bad('feature_flags_invalid');
    const flags: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k === 'reason' || k === 'country' || k === 'country_code' || k === 'cc') continue;
      if (!/^[a-z0-9_]{1,60}$/.test(k) || typeof v !== 'boolean') return bad('feature_flags_invalid');
      flags[k] = v;
    }
    if (Object.keys(flags).length > 64) return bad('feature_flags_invalid');
    // Partial merge: the panel toggles ONE flag per PUT, so replacing
    // the stored document wiped every other stored flag (a stored
    // auctions=false silently came back on). Merge over stored,
    // keeping only valid boolean entries.
    const storedFlags = await getControl(ctx.db, ctx.country, key);
    const merged: Record<string, boolean> = {};
    if (isPlainObj(storedFlags)) {
      for (const [k, v] of Object.entries(storedFlags)) {
        if (/^[a-z0-9_]{1,60}$/.test(k) && typeof v === 'boolean') merged[k] = v;
      }
    }
    Object.assign(merged, flags);
    for (const k of REMOVED_FLAGS) merged[k] = false;
    value = merged;
  } else if (key === 'ai_config') {
    const raw: unknown = body.config ?? body.value ?? body;
    if (!isPlainObj(raw)) return bad('ai_config_invalid');
    // Write gate (post-766): unknown fields and unknown provider
    // names used to save "successfully" and do nothing -- only
    // gemini/emergent exist on Workers and only the keys below
    // are read (ai-provider.mjs) or round-tripped legacy values.
    const AI_CONFIG_KEYS = new Set(['enabled', 'provider_order',
      'order', 'mode', 'primary', 'rotation_enabled',
      'fallback_enabled', 'max_attempts', 'quota_threshold_pct',
      'cooldown_seconds', 'providers', 'reason', 'country',
      'country_code', 'cc']);
    if (Object.keys(raw).some((k) => !AI_CONFIG_KEYS.has(k))) {
      return bad('ai_config_invalid');
    }
    const knownProvider = (v: unknown): boolean =>
      typeof v === 'string' &&
      ['gemini', 'emergent'].includes(v.trim().toLowerCase());
    for (const listKey of ['order', 'provider_order'] as const) {
      const list = raw[listKey];
      if (list !== undefined &&
          (!Array.isArray(list) || list.some((x) => !knownProvider(x)))) {
        return bad('ai_config_invalid');
      }
    }
    if (raw.primary !== undefined && raw.primary !== '' &&
        raw.primary !== null && !knownProvider(raw.primary)) {
      return bad('ai_config_invalid');
    }
    if (raw.providers !== undefined &&
        (!isPlainObj(raw.providers) ||
         Object.keys(raw.providers).some((k) => !knownProvider(k)))) {
      return bad('ai_config_invalid');
    }
    if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') return bad('ai_config_invalid');
    if (raw.provider_order !== undefined &&
        (!Array.isArray(raw.provider_order) || raw.provider_order.length > 20 ||
         raw.provider_order.some((p) => !boundedStr(p, 60) || p.length === 0))) {
      return bad('ai_config_invalid');
    }
    if (raw.order !== undefined && !Array.isArray(raw.order)) {
      return bad('ai_config_invalid');
    }
    // Backend update_ai_config partial merge: only supplied keys change;
    // a save omitting providers/order/toggles never resets them. Native
    // enabled/provider_order merge the same way and sync with order.
    const next = aiConfigView(env, await getControl(ctx.db, ctx.country, key));
    if (raw.enabled !== undefined) next.enabled = raw.enabled;
    const orderRaw = raw.order !== undefined ? raw.order : raw.provider_order;
    if (orderRaw !== undefined) {
      next.order = aiOrder(orderRaw);
      next.provider_order = next.order;
    }
    if (raw.mode !== undefined) {
      const mode = typeof raw.mode === 'string'
        ? raw.mode.toLowerCase() : 'automatic';
      next.mode = ['automatic', 'priority', 'manual'].includes(mode)
        ? mode : 'automatic';
    }
    if (raw.primary !== undefined) next.primary = aiName(raw.primary) ?? '';
    if (raw.rotation_enabled !== undefined) {
      next.rotation_enabled = Boolean(raw.rotation_enabled);
    }
    if (raw.fallback_enabled !== undefined) {
      next.fallback_enabled = Boolean(raw.fallback_enabled);
    }
    if (raw.max_attempts !== undefined && raw.max_attempts !== null) {
      next.max_attempts = aiNum(raw.max_attempts, 3, 1, 20, true);
    }
    if (raw.quota_threshold_pct !== undefined &&
        raw.quota_threshold_pct !== null) {
      next.quota_threshold_pct =
        aiNum(raw.quota_threshold_pct, 90, 0, 100, false);
    }
    if (raw.cooldown_seconds !== undefined && raw.cooldown_seconds !== null) {
      next.cooldown_seconds = aiNum(raw.cooldown_seconds, 60, 0, 86_400, true);
    }
    if (raw.providers !== undefined) {
      next.providers = {
        ...(next.providers as Row),
        ...aiProviders(raw.providers),
      };
      // Provider patches merge per provider, not replace (backend).
      const merged = next.providers as Row;
      const before = aiConfigView(env,
        await getControl(ctx.db, ctx.country, key)).providers as Row;
      for (const [name, patch] of Object.entries(aiProviders(raw.providers))) {
        merged[name] = { ...(isPlainObj(before[name]) ? before[name] : {}),
          ...(patch as Row) };
      }
    }
    value = next;
  } else if (key === 'theme') {
    const raw: unknown = body.theme ?? body.value ?? body;
    if (!isPlainObj(raw)) return bad('theme_invalid');
    // Merge over the stored control like backend admin_set_theme: a
    // partial update never drops previously set fields, and stored
    // values that fail today's validation are pruned, not re-served.
    const existing = await getControl(ctx.db, ctx.country, 'theme');
    const clean: Row = {};
    if (isPlainObj(existing)) {
      for (const k of [...THEME_FIELDS, 'nav_color']) {
        const v = validatedThemeValue(k, existing[k]);
        if (v !== null) clean[k] = v;
      }
      if (typeof existing.background_color === 'string' &&
          validatedThemeValue('background_color', existing.background_color) !== null) {
        clean.background_color = existing.background_color;
      }
      if (typeof existing.mode === 'string' &&
          ['light', 'dark', 'auto'].includes(existing.mode)) {
        clean.mode = existing.mode;
      }
      if (typeof existing.logo_url === 'string' &&
          validUrl(existing.logo_url) !== 'invalid') {
        clean.logo_url = existing.logo_url;
      }
    }
    for (const k of [...THEME_FIELDS, 'nav_color',
      'background_color', 'mode', 'logo_url']) {
      if (raw[k] === undefined) continue;
      if (k !== 'background_color' && k !== 'mode' && k !== 'logo_url') {
        const v = validatedThemeValue(k, raw[k]);
        if (v === null) return bad('theme_invalid');
        clean[k] = v;
        continue;
      }
      const v = str(raw[k], 300);
      if (!v) return bad('theme_invalid');
      if (k === 'background_color' &&
          validatedThemeValue('background_color', v) === null) {
        return bad('theme_invalid');
      }
      if (k === 'mode' && !['light', 'dark', 'auto'].includes(v)) {
        return bad('theme_invalid');
      }
      if (k === 'logo_url' && validUrl(v) === 'invalid') {
        return bad('theme_invalid');
      }
      clean[k] = v;
    }
    value = clean;
  } else if (key === 'site_banner' || key === 'banner') {
    const raw: unknown = body.value ?? body;
    const clean = normalizeBannerControl(raw);
    if (!clean) return bad('banner_invalid');
    value = clean;
  } else if (SITE_CONTROL_KEYS.includes(key)) {
    // Per-key schema (legacy Smoke15-C): the generic path stored ANY
    // shape, so a typo'd field saved "successfully" and did nothing.
    // Normalized document is what stores; readers apply it
    // (site-controls.mjs).
    const raw: unknown = body.value ?? body;
    const clean = validateSiteControl(key, raw);
    if (!clean) return bad(`${key}_invalid`);
    value = clean;
  }
  if (JSON.stringify(value).length > 16_384) return bad('value_too_large');
  const previousFlags = key === 'feature_flags'
    ? await getControl(ctx.db, ctx.country, key) : null;
  // Banner aliases share the canonical row (see normalizeBannerControl).
  await putControl(ctx, key === 'banner' ? 'site_banner' : key, value);
  await audit(ctx, action, 'admin_control', key, str(body.reason, 500) ?? action);
  if (key === 'feature_flags') {
    const meta = await getControlMeta(ctx.db, ctx.country, key);
    return jsonNoStore({
      country: ctx.country,
      feature_flags: await featureFlags(env, ctx.db, ctx.country),
      flags: rolloutFlags(env, meta.value),
      env_overrides: flagEnvOverrides(env),
      updated_at: meta.updated_at,
      changed: JSON.stringify(previousFlags) !== JSON.stringify(value),
    });
  }
  if (key === 'theme') {
    return jsonNoStore({ country: ctx.country, key, value, ...flatTheme(value) });
  }
  if (key === 'ai_config') {
    // Backend update_ai_config returns the flat 9-key view.
    return jsonNoStore({ country: ctx.country, key, value,
      ...aiConfigView(env, value) });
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
  // Backend ai_usage_report.load_prices: an entry counts only when it is
  // an object whose rates coerce to finite non-negative numbers (bools
  // are not rates). Cost is never invented: D1 ai_usage_events carries
  // provider/model/feature/units only (no prompt/completion token split,
  // status, duration, request_id or error_type columns), so token/cost/
  // success/duration figures report null instead of a fabricated split
  // of units, and error_types is the real empty list.
  let pricesConfigured = false;
  if (typeof env.AI_USAGE_PRICES_JSON === 'string' &&
      env.AI_USAGE_PRICES_JSON.length <= 65_536) {
    try {
      const parsed: unknown = JSON.parse(env.AI_USAGE_PRICES_JSON);
      if (isPlainObj(parsed)) {
        pricesConfigured = Object.values(parsed).some((entry) =>
          isPlainObj(entry) &&
          typeof entry.input_per_1m !== 'boolean' &&
          typeof entry.output_per_1m !== 'boolean' &&
          Number.isFinite(Math.max(0, Number(entry.input_per_1m ?? 0))) &&
          Number.isFinite(Math.max(0, Number(entry.output_per_1m ?? 0))));
      }
    } catch { pricesConfigured = false; }
  }
  // Backend usage_report parity keys, aggregated in SQL over the whole
  // window (backend scans at most 50_000 events and flags truncated;
  // the SQL aggregate is never truncated, so truncated stays false and
  // events_scanned is the true window count). Country-scoped like the
  // native keys (backend platform-wide). feature is the operation
  // analogue; empty feature/model labels report 'unknown' (backend
  // _label). Bucket rows are capped at 500 groups.
  const bucket = (r: Row): Row => {
    const requests = typeof r.requests === 'number' &&
      Number.isSafeInteger(r.requests) && r.requests >= 0 ? r.requests : 0;
    const units = typeof r.units === 'number' &&
      Number.isSafeInteger(r.units) && r.units >= 0 ? r.units : 0;
    return {
      requests, units,
      success: null, errors: null, success_rate: null,
      prompt_tokens: null, completion_tokens: null, total_tokens: null,
      avg_duration_ms: null, cost_usd: null,
      priced_requests: 0, unpriced_requests: requests,
      pricing_coverage: requests ? 0 : null, partial_pricing: false,
    };
  };
  const grouped = async (labelSql: string, keyName: string,
      orderSql: string): Promise<Row[]> => {
    const { results } = await ctx.db.prepare(
      `SELECT ${labelSql} AS label, COUNT(*) AS requests, ` +
      'COALESCE(SUM(units), 0) AS units FROM ai_usage_events ' +
      `WHERE country_code = ? AND created_at >= ? GROUP BY label ${orderSql} LIMIT 500`,
    ).bind(ctx.country, since).all<Row>();
    return safeRows(results)
      .filter((r) => boundedStr(r.label, 200) && r.label.length > 0)
      .map((r) => ({ [keyName]: r.label, ...bucket(r) }));
  };
  const totalsRow: unknown = await ctx.db.prepare(
    'SELECT COUNT(*) AS requests, COALESCE(SUM(units), 0) AS units, ' +
    'COALESCE(SUM(CASE WHEN units = 0 THEN 1 ELSE 0 END), 0) AS zero_units ' +
    'FROM ai_usage_events WHERE country_code = ? AND created_at >= ?',
  ).bind(ctx.country, since).first();
  if (!isPlainObj(totalsRow)) return internalError();
  const [byOperation, byDay, byModel] = await Promise.all([
    grouped("CASE WHEN feature = '' THEN 'unknown' ELSE feature END",
      'operation', 'ORDER BY requests DESC, label ASC'),
    grouped("strftime('%Y-%m-%d', created_at / 1000, 'unixepoch')",
      'day', 'ORDER BY label ASC'),
    grouped("provider || '/' || CASE WHEN model = '' THEN 'unknown' ELSE model END",
      'provider_model', 'ORDER BY requests DESC, label ASC'),
  ]);
  const totals: Row = {
    ...bucket(totalsRow),
    // No request_id/duration columns in D1: null, never invented.
    // zero_token_events counts units = 0 rows (the D1 analogue);
    // malformed_events is 0 because the D1 CHECK constraints
    // (units >= 0, bounded labels) reject malformed rows at write.
    unique_requests: null, p95_duration_ms: null,
    zero_token_events: typeof totalsRow.zero_units === 'number' &&
      Number.isSafeInteger(totalsRow.zero_units) && totalsRow.zero_units >= 0
      ? totalsRow.zero_units : 0,
    malformed_events: 0,
  };
  return jsonNoStore({
    country: ctx.country, days, by_provider: safeRows(byProvider),
    assistant_messages: assistantMessages,
    prices_configured: pricesConfigured,
    estimated_cost: null,
    note: pricesConfigured
      ? 'unit prices configured; D1 units carry no token split, cost not computed'
      : 'AI_USAGE_PRICES_JSON not configured',
    generated_at: new Date().toISOString().replace('Z', '+00:00'),
    events_scanned: totals.requests,
    truncated: false,
    pricing_configured: pricesConfigured,
    totals,
    by_operation: byOperation,
    by_day: byDay,
    by_model: byModel,
    error_types: [],
  });
}

// ---------------------------------------------------------------------------
// Ads + banned words
// ---------------------------------------------------------------------------
function validUrl(v: unknown): string | null | 'invalid' {
  if (v === undefined || v === null) return null;
  const s = str(v, 1000);
  if (!s || INVISIBLE_RE.test(s) || s.includes('\\')) return 'invalid';
  if (s.startsWith('/')) return s.startsWith('//') ? 'invalid' : s;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? s : 'invalid';
  } catch { return 'invalid'; }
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
    const countryError = bodyCountryError(ctx, url, body);
    if (countryError) return countryError;
    const word = str(body.word, 80);
    if (!word) return bad('word_invalid');
    const res = await ctx.db.prepare(
      'INSERT OR IGNORE INTO banned_words (country_code, word, word_norm, created_by, created_at) VALUES (?, ?, ?, ?, ?)',
    ).bind(ctx.country, word, normText(word), ctx.actor.user.id, Date.now()).run();
    await audit(ctx, 'admin.banned_words.add', 'banned_word', word, str(body.reason, 500) ?? 'admin.banned_words.add');
    return jsonNoStore({ word, country: ctx.country, created: changesOf(res) > 0 }, 201);
  }
  if (method === 'DELETE') {
    let word = wordPath ?? url.searchParams.get('word');
    if (!word) {
      const body = await readBody(request);
      if (body) {
        const countryError = bodyCountryError(ctx, url, body);
        if (countryError) return countryError;
      }
      word = body ? str(body.word, 80) : null;
    }
    if (!word || word.trim().length === 0 || word.length > 80 ||
        CTRL_RE.test(word)) return bad('word_invalid');
    word = word.trim();
    const res = await ctx.db.prepare(
      'DELETE FROM banned_words WHERE country_code = ? AND word_norm = ?',
    ).bind(ctx.country, normText(word)).run();
    if (changesOf(res) === 0) return notFoundRow('word_not_found');
    await audit(ctx, 'admin.banned_words.delete', 'banned_word', word, 'admin.banned_words.delete');
    return jsonNoStore({ word, deleted: true });
  }
  return methodNotAllowed(['GET', 'POST', 'DELETE']);
}

function maskEmail(email: unknown): string | null {
  if (typeof email !== 'string' || email.length > 254 ||
      CTRL_RE.test(email) || email.includes(' ')) return null;
  const parts = email.split('@');
  if (parts.length !== 2 || !parts[0] || parts[0].length > 64 ||
      !/^[A-Za-z0-9.-]+$/.test(parts[1] ?? '')) return null;
  return `${parts[0].slice(0, 1)}***@${parts[1]}`;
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
    if (q.length > 100 || CTRL_RE.test(q)) return bad('q_too_long');
    sql += " AND (display_name LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' OR id = ?)";
    binds.push(`%${escapeLike(q)}%`, `%${escapeLike(q)}%`, q);
  }
  sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
  const { results } = await ctx.db.prepare(sql).bind(...binds, page.limit, page.offset).all<Row>();
  return jsonNoStore({
    items: safeRows(results, ctx.country)
      .filter((r) => boundedStr(r.display_name, 200) &&
        ['user', 'moderator', 'admin'].includes(String(r.role)) &&
        boundedStr(r.status, 32))
      .map((r) => ({ ...r, email: maskEmail(r.email) })),
    country: ctx.country, limit: page.limit, offset: page.offset,
  });
}

function userRowSane(row: unknown, uid: string, country: string): row is Row {
  return isPlainObj(row) && row.id === uid && row.country_code === country &&
    row.deleted_at === null && boundedStr(row.display_name, 200) &&
    optBoundedStr(row.email, 254) && optBoundedStr(row.phone_e164, 32) &&
    ['user', 'moderator', 'admin'].includes(String(row.role)) &&
    ['active', 'suspended', 'banned'].includes(String(row.status)) &&
    optBoundedStr(row.locale, 32) && optFinite(row.email_verified_at) &&
    optFinite(row.phone_verified_at) && optFinite(row.last_seen_at) &&
    optFinite(row.created_at) && optFinite(row.updated_at) &&
    optBoundedStr(row.banned_reason, 500) && optFinite(row.banned_at) &&
    optFinite(row.identity_verified_at) && optFinite(row.licence_verified_at);
}
async function loadScopedUser(ctx: Ctx, uid: string): Promise<Row | null> {
  const user: unknown = await ctx.db.prepare(
    'SELECT id, country_code, display_name, email, phone_e164, role, status, locale, ' +
    'email_verified_at, phone_verified_at, last_seen_at, created_at, updated_at, deleted_at, ' +
    'banned_reason, banned_at, identity_verified_at, licence_verified_at FROM users WHERE id = ?',
  ).bind(uid).first();
  return userRowSane(user, uid, ctx.country) ? user : null;
}

async function userGet(ctx: Ctx, uid: string): Promise<Response> {
  const user = await loadScopedUser(ctx, uid);
  if (!user) return notFoundRow('user_not_found');
  const [listings, reportsAgainst] = await Promise.all([
    count(ctx.db, 'SELECT COUNT(*) n FROM listings WHERE seller_id = ? AND country_code = ? AND deleted_at IS NULL', uid, ctx.country),
    count(ctx.db, "SELECT COUNT(*) n FROM reports WHERE target_type = 'user' AND target_id = ? AND country_code = ?", uid, ctx.country),
  ]);
  const { deleted_at: _d, ...pub } = user;
  void _d;
  // Full email/phone leave the server here: the view itself is audited
  // with actor + country (S07), like every staff mutation.
  await audit(ctx, 'admin.users.view_pii', 'user', uid, 'admin.users.view_pii');
  return jsonNoStore({ ...pub, listings, reports_against: reportsAgainst });
}

async function userBan(ctx: Ctx, request: Request, url: URL, uid: string, ban: boolean): Promise<Response> {
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const countryError = bodyCountryError(ctx, url, body);
  if (countryError) return countryError;
  const reason = str(body.reason, 500);
  if (ban && !reason) return bad('reason_required');
  if (uid === ctx.actor.user.id) return bad('cannot_ban_self');
  const user = await loadScopedUser(ctx, uid);
  if (!user) return notFoundRow('user_not_found');
  if (ban && user.role === 'admin') return errorJson(403, 'cannot_ban_admin', 'cannot_ban_admin');
  const now = Date.now();
  // Backend idempotency keys (admin_ban/admin_unban): repeat unban
  // is updated 0 / already_unbanned with no false audit row.
  // listings_updated is honestly 0: Workers has no seller_banned
  // stamp column -- banned sellers' listings leave discovery via
  // the seller-status predicate at read time, so zero listing rows
  // are written here (backend stamps seller_banned instead).
  if (!ban && user.status !== 'banned') {
    return jsonNoStore({
      id: uid, status: 'active', updated: 0,
      already_unbanned: true, listings_updated: 0,
    });
  }
  if (ban) {
    // One batch transaction: status flip + session revocation land
    // together or not at all. Sequential writes left a banned
    // account with live sessions (access token up to 1h, refresh
    // rotation minting fresh ones) whenever the revoke write
    // failed after the status write had already landed, and the
    // unchecked changes meant a no-op update still audited a ban.
    const results = await ctx.db.batch([
      ctx.db.prepare(
        "UPDATE users SET status = 'banned', banned_reason = ?, banned_at = ?, banned_by = ?, updated_at = ? WHERE id = ? AND country_code = ?",
      ).bind(reason, now, ctx.actor.user.id, now, uid, ctx.country),
      ctx.db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
        .bind(now, uid),
    ]);
    if (!Array.isArray(results) || changesOf(results[0]) !== 1) {
      return notFoundRow('user_not_found');
    }
  } else {
    const res = await ctx.db.prepare(
      "UPDATE users SET status = 'active', banned_reason = NULL, banned_at = NULL, banned_by = NULL, updated_at = ? WHERE id = ? AND country_code = ?",
    ).bind(now, uid, ctx.country).run();
    if (changesOf(res) !== 1) return notFoundRow('user_not_found');
  }
  await audit(ctx, ban ? 'admin.users.ban' : 'admin.users.unban', 'user', uid,
    reason ?? 'admin.users.unban');
  if (!ban) {
    await notifyDecision(ctx, {
      userId: uid, kind: 'account_unbanned', deepLink: '/profile',
      dedupeKey: `account_unbanned:${uid}:${now}`,
    });
  }
  return jsonNoStore({
    id: uid, status: ban ? 'banned' : 'active', updated: 1,
    ...(ban ? {} : { already_unbanned: false }),
    listings_updated: 0,
  });
}

async function verificationPut(
  ctx: Ctx, _env: Env, request: Request, url: URL, uid: string, kind: 'identity' | 'licence',
): Promise<Response> {
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const countryError = bodyCountryError(ctx, url, body);
  if (countryError) return countryError;
  const status = typeof body.status === 'string' ? body.status : '';
  if (!['pending', 'approved', 'rejected'].includes(status)) return bad('status_invalid');
  const reason = str(body.reason, 500);
  const user = await loadScopedUser(ctx, uid);
  if (!user) return notFoundRow('user_not_found');
  // S09: official identity is legally BLOCKED. No admin action can
  // grant or activate an identity badge until an official provider
  // plus legal review exist; env flags do not lift this.
  if (kind === 'identity' && status === 'approved') {
    return errorJson(403, 'identity_badge_legally_blocked',
      'identity_badge_legally_blocked',
      { note_ar: 'شارة الهوية الرسمية محجوبة قانونيًا حتى مزود رسمي معتمد ومراجعة قانونية.' });
  }
  const now = Date.now();
  let evidenceRef: string | null = null;
  let secondReviewerId: string | null = null;
  let expiresAt: number | null = null;
  if (status === 'approved') {
    // Licence grant: evidence reference + second reviewer (a
    // different admin) + expiry capped at one year and at the
    // declared licence expiry. No evidence = no grant, ever.
    evidenceRef = str(body.evidence_ref, 200);
    secondReviewerId = str(body.second_reviewer_id, 128);
    const rawExpiry = typeof body.expires_at === 'number'
      ? body.expires_at
      : typeof body.expires_at === 'string' ? Date.parse(body.expires_at) : NaN;
    if (!evidenceRef || evidenceRef.trim().length < 4) {
      return bad('evidence_ref_required');
    }
    if (!secondReviewerId || secondReviewerId === ctx.actor.user.id ||
        secondReviewerId === uid) {
      return bad('second_reviewer_required');
    }
    if (!Number.isFinite(rawExpiry) || rawExpiry <= now ||
        rawExpiry > now + 366 * 86_400_000) {
      return bad('expires_at_invalid');
    }
    expiresAt = Math.trunc(rawExpiry);
    const second: unknown = await ctx.db.prepare(
      "SELECT id FROM users WHERE id = ? AND country_code = ? AND role = 'admin' " +
      "AND status = 'active' AND deleted_at IS NULL",
    ).bind(secondReviewerId, ctx.country).first().catch(() => null);
    if (!isPlainObj(second) || second.id !== secondReviewerId) {
      return bad('second_reviewer_required');
    }
    const declared: unknown = await ctx.db.prepare(
      'SELECT declared_expires_at FROM licence_declarations ' +
      'WHERE user_id = ? AND country_code = ?',
    ).bind(uid, ctx.country).first().catch(() => null);
    if (!isPlainObj(declared)) return bad('licence_declaration_required');
    if (typeof declared.declared_expires_at === 'number' &&
        expiresAt > declared.declared_expires_at) {
      return bad('expires_at_after_licence_expiry');
    }
    if (!reason) return bad('reason_required');
  }
  const priorReview: unknown = await ctx.db.prepare(
    'SELECT status FROM verification_reviews WHERE user_id = ? AND kind = ?',
  ).bind(uid, kind).first().catch(() => null);
  const priorStatus = isPlainObj(priorReview) &&
    typeof priorReview.status === 'string' ? priorReview.status : null;
  const badgeVisible = status === 'approved' && kind === 'licence' ? 1 : 0;
  await ctx.db.batch([
    ctx.db.prepare(
      'INSERT INTO verification_reviews (id, country_code, user_id, kind, status, badge_visible, reviewer_id, reason, evidence_ref, second_reviewer_id, expires_at, created_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(user_id, kind) DO UPDATE SET status = excluded.status, badge_visible = excluded.badge_visible, ' +
      'reviewer_id = excluded.reviewer_id, reason = excluded.reason, evidence_ref = excluded.evidence_ref, ' +
      'second_reviewer_id = excluded.second_reviewer_id, expires_at = excluded.expires_at, updated_at = excluded.updated_at',
    ).bind(crypto.randomUUID(), ctx.country, uid, kind, status, badgeVisible,
      ctx.actor.user.id, reason, evidenceRef, secondReviewerId, expiresAt, now, now),
    // Single truth: trust_identity_verifications mirrors the grant.
    ctx.db.prepare(
      'INSERT INTO trust_identity_verifications (id, country_code, user_id, kind, status, verified_at, expires_at, evidence_ref, reviewer_id, second_reviewer_id, created_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(user_id, kind) DO UPDATE SET status = excluded.status, verified_at = excluded.verified_at, ' +
      'expires_at = excluded.expires_at, evidence_ref = excluded.evidence_ref, reviewer_id = excluded.reviewer_id, ' +
      'second_reviewer_id = excluded.second_reviewer_id, updated_at = excluded.updated_at',
    ).bind(crypto.randomUUID(), ctx.country, uid, kind,
      status === 'approved' ? 'verified' : status === 'rejected' ? 'rejected' : 'pending',
      status === 'approved' ? now : null, expiresAt, evidenceRef,
      ctx.actor.user.id, secondReviewerId, now, now),
  ]);
  const col = kind === 'identity' ? 'identity_verified_at' : 'licence_verified_at';
  await ctx.db.prepare(`UPDATE users SET ${col} = ?, updated_at = ? WHERE id = ? AND country_code = ?`)
    .bind(badgeVisible ? now : null, now, uid, ctx.country).run();
  if (kind === 'licence') {
    await ctx.db.prepare(
      'UPDATE licence_declarations SET verified_at = ?, verified_by = ?, ' +
      'review_status = ?, updated_at = ? WHERE user_id = ? AND country_code = ?',
    ).bind(status === 'approved' ? now : null,
      status === 'approved' ? ctx.actor.user.id : null,
      status === 'approved' ? 'approved' : status === 'rejected' ? 'rejected' : 'pending',
      now, uid, ctx.country).run().catch(() => undefined);
  }
  await audit(ctx, `admin.users.${kind}_verification`, 'user', uid,
    reason ?? `admin.users.${kind}_verification`,
    { status, badge_visible: badgeVisible === 1,
      evidence_ref: evidenceRef, second_reviewer_id: secondReviewerId,
      expires_at: expiresAt });
  if ((status === 'approved' || status === 'rejected') &&
      priorStatus !== status) {
    await notifyDecision(ctx, {
      userId: uid,
      kind: status === 'approved'
        ? 'verification_approved' : 'verification_rejected',
      params: { verification_kind: kind },
      deepLink: '/profile',
      dedupeKey: `verification:${uid}:${kind}:${status}:${now}`,
    });
  }
  return jsonNoStore({
    user_id: uid, kind, status, badge_visible: badgeVisible === 1,
    kyc_enabled: false, legally_blocked: kind === 'identity',
    evidence_ref: evidenceRef, second_reviewer_id: secondReviewerId,
    expires_at: expiresAt,
  });
}

// Account hard-delete finalization (2026-12-29 lane B): the deletion
// request only soft-deletes; this queue + erase endpoint are the
// admin-review half the clients promise ("within 48 hours"). The
// queue returns no name/email/phone -- finalizing needs only the id
// and the request age. Erase is admin-only (never moderator, never
// bulk, never self), requires explicit confirm + reason, and is
// country-isolated: another country's user is a plain 404. The
// erasure module writes its own audit_log row inside the same
// transaction, so no separate audit() call here.
async function deletionQueue(ctx: Ctx): Promise<Response> {
  if (ctx.role !== 'admin') return errorJson(403, 'admin_required', 'admin_required');
  try {
    const items = await listPendingErasures(ctx.db, ctx.country, Date.now());
    return jsonNoStore({ items, country: ctx.country, total: items.length });
  } catch {
    return errorJson(503, 'erasure_not_ready', 'erasure_not_ready');
  }
}

async function userErase(
  ctx: Ctx, env: Env, request: Request, url: URL, uid: string,
): Promise<Response> {
  if (ctx.role !== 'admin') return errorJson(403, 'admin_required', 'admin_required');
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const countryError = bodyCountryError(ctx, url, body);
  if (countryError) return countryError;
  if (body.confirm !== true) return bad('confirmation_required');
  const reason = str(body.reason, 500);
  if (!reason) return bad('reason_required');
  if (uid === ctx.actor.user.id) return bad('cannot_erase_self');
  const result = await eraseAccount(ctx.db, env.MEDIA ?? null, {
    userId: uid, country: ctx.country, nowMs: Date.now(), force: true,
    actorId: ctx.actor.user.id, actorKind: 'admin',
  });
  if (result.ok) {
    return jsonNoStore({
      id: uid, erased: true, media_keys: result.media_keys ?? 0,
      deleted_rows: result.deleted_rows ?? 0,
      scrubbed_rows: result.scrubbed_rows ?? 0,
    });
  }
  switch (result.code) {
    case 'not_found': return notFoundRow('user_not_found');
    case 'already_erased':
      return jsonNoStore({ id: uid, erased: true, already_erased: true });
    case 'not_deleted': return errorJson(409, 'not_deleted', 'not_deleted');
    case 'media_bucket_missing':
    case 'media_delete_failed':
    case 'erasure_not_ready':
      return errorJson(503, result.code, result.code);
    default: return bad(result.code ?? 'erase_failed');
  }
}

async function teamRoute(ctx: Ctx, request: Request, url: URL, uid: string | null, grantByEmail: boolean): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === 'GET' && uid === null && !grantByEmail) {
    const teamCols =
      'u.id, u.country_code, u.display_name, u.email, u.role, u.status, ' +
      'u.last_seen_at, u.created_at, ' +
      '(m.enabled_at IS NOT NULL) AS mfa_enabled';
    const teamFrom = 'FROM users u LEFT JOIN user_mfa m ON m.user_id = u.id ';
    const { results: adminRows } = await ctx.db.prepare(
      `SELECT ${teamCols} ${teamFrom}` +
      "WHERE u.country_code = ? AND u.role = 'admin' AND u.deleted_at IS NULL " +
      'ORDER BY u.created_at ASC LIMIT 200',
    ).bind(ctx.country).all<Row>();
    const adminCount = await count(ctx.db,
      "SELECT COUNT(*) n FROM users WHERE country_code = ? AND role = 'admin' AND deleted_at IS NULL",
      ctx.country);
    const shapeTeam = (rows: Row[]): Row[] => rows.map((r) => ({
      ...r, name: r.display_name, mfa_enabled: r.mfa_enabled === 1 || r.mfa_enabled === true,
    }));
    return listRows(ctx, url,
      `SELECT ${teamCols} ${teamFrom}` +
      "WHERE u.country_code = ? AND u.role IN ('moderator','admin') AND u.deleted_at IS NULL ORDER BY u.role ASC, u.created_at ASC",
      [ctx.country],
      { admins: shapeTeam(safeRows(adminRows, ctx.country)), count: adminCount },
      shapeTeam);
  }
  if (method !== 'POST') return methodNotAllowed(uid === null && !grantByEmail ? ['GET', 'POST'] : ['POST']);
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const countryError = bodyCountryError(ctx, url, body);
  if (countryError) return countryError;
  const role = typeof body.role === 'string' ? body.role : '';
  if (!['user', 'moderator', 'admin'].includes(role)) return bad('role_invalid');
  let targetId = uid;
  if (grantByEmail) {
    const email = str(body.email, 254)?.toLowerCase();
    if (!email || !email.includes('@')) return bad('email_invalid');
    const found: unknown = await ctx.db.prepare(
      'SELECT id FROM users WHERE email = ? AND country_code = ? AND deleted_at IS NULL',
    ).bind(email, ctx.country).first();
    if (!isPlainObj(found) || cleanId(found.id) === null) {
      return notFoundRow('user_not_found');
    }
    targetId = found.id as string;
  }
  if (!targetId) return bad('user_required');
  const user = await loadScopedUser(ctx, targetId);
  if (!user) return notFoundRow('user_not_found');
  if (user.role === role) {
    return jsonNoStore({ id: targetId, role, success: true,
      user_id: targetId, changed: false });
  }
  // Role change is a privilege grant/revoke: explicit confirm + reason,
  // audited below with actor + country (S07). No silent grants.
  if (body.confirm !== true) return bad('confirmation_required');
  const grantReason = str(body.reason, 500);
  if (!grantReason) return bad('reason_required');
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
    grantReason, { from: user.role, to: role });
  return jsonNoStore({ id: targetId, role, success: true,
    user_id: targetId, changed: true });
}

// ---------------------------------------------------------------------------
// Listings moderation (moderator subset) + questions + reports
// ---------------------------------------------------------------------------
const LISTING_ADMIN_COLS =
  'id, slug, country_code, seller_id, category_id, city_id, title, price_minor, currency_code, ' +
  'status, view_count, favorite_count, comment_count, click_count, is_demo, ' +
  'published_at, expires_at, created_at, updated_at, version';

// Backend admin_listings flag law (server.py): flagged=true
// keeps only listings with at least one moderation_flag;
// flag_kind narrows by flag token (banned_word:* /
// offsite_contact|bank_request|external_link / phone_spam /
// ai:* / risk_high|risk:*), and kind=risk ALSO matches
// risk_level medium/high (medium publishes but stays
// admin-visible). Bogus values are rejected, never a
// silently wider set. Flags live in 0042
// moderation_flags_json, risk_level in 0041; the json_type
// guard keeps a corrupt scalar flags value from matching.
const FLAG_KIND_SQL: Record<string, string> = {
  banned_words:
    "EXISTS (SELECT 1 FROM json_each(moderation_flags_json) " +
    "WHERE substr(value, 1, 12) = 'banned_word:')",
  suspicious:
    'EXISTS (SELECT 1 FROM json_each(moderation_flags_json) ' +
    "WHERE value IN ('offsite_contact', 'bank_request', " +
    "'external_link'))",
  phone_spam:
    'EXISTS (SELECT 1 FROM json_each(moderation_flags_json) ' +
    "WHERE value = 'phone_spam')",
  ai:
    'EXISTS (SELECT 1 FROM json_each(moderation_flags_json) ' +
    "WHERE substr(value, 1, 3) = 'ai:')",
  risk:
    "(EXISTS (SELECT 1 FROM json_each(moderation_flags_json) " +
    "WHERE value = 'risk_high' OR substr(value, 1, 5) = 'risk:') " +
    "OR risk_level IN ('medium', 'high'))",
};

// Backend admin_listings moderation law (server.py
// 28695/28781-28792): moderation in {pending, approved,
// rejected} exact, bogus value rejected, never a silently
// wider set. Workers folds moderation into status (the
// lifecycle/moderationOf derivation in this file):
// pending = pending_review, rejected = rejected, approved
// = any other status. Backend can hold active+pending at
// once; workers cannot, so that intersection is honestly
// empty here rather than widened.
const MODERATION_SQL: Record<string, string> = {
  pending: "status = 'pending_review'",
  rejected: "status = 'rejected'",
  approved: "status NOT IN ('pending_review', 'rejected')",
};

async function adminListings(ctx: Ctx, url: URL, pendingOnly: boolean): Promise<Response> {
  const page = paging(url);
  if ('error' in page) return page.error;
  const flagKind = url.searchParams.get('flag_kind');
  if (flagKind !== null && flagKind !== '' &&
      !(flagKind in FLAG_KIND_SQL)) {
    return bad('flag_kind_invalid');
  }
  const flaggedRaw = url.searchParams.get('flagged');
  if (flaggedRaw !== null && flaggedRaw !== '' &&
      !['true', 'false', '1', '0'].includes(flaggedRaw)) {
    return bad('flagged_invalid');
  }
  const flagged = flaggedRaw === 'true' || flaggedRaw === '1';
  const moderation = url.searchParams.get('moderation');
  if (moderation !== null && moderation !== '' &&
      !(moderation in MODERATION_SQL)) {
    return bad('moderation_invalid');
  }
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
  if (moderation) sql += ` AND ${MODERATION_SQL[moderation]}`;
  const seller = url.searchParams.get('seller_id');
  if (seller) {
    if (cleanId(seller) === null) return bad('seller_invalid');
    sql += ' AND seller_id = ?'; binds.push(seller);
  }
  const q = url.searchParams.get('q');
  if (q) {
    if (q.length > 100 || CTRL_RE.test(q)) return bad('q_too_long');
    sql += " AND title_norm LIKE ? ESCAPE '\\'";
    binds.push(`%${escapeLike(normText(q))}%`);
  }
  // Flag filter SQL is added only when requested, so the
  // unfiltered list keeps serving on pre-0041/0042 D1. A
  // filtered request before those migrations is an honest
  // 503, never the unfiltered (wider) set.
  const flagFiltered = flagged || (flagKind !== null && flagKind !== '');
  if (flagKind) {
    sql += ` AND (CASE WHEN json_type(moderation_flags_json) = 'array' ` +
      `THEN ${FLAG_KIND_SQL[flagKind]} ` +
      (flagKind === 'risk'
        ? "ELSE risk_level IN ('medium', 'high') END)"
        : 'ELSE 0 END)');
  } else if (flagged) {
    sql += " AND json_type(moderation_flags_json) = 'array' " +
      'AND EXISTS (SELECT 1 FROM json_each(moderation_flags_json))';
  }
  let total: number;
  let results: Row[];
  try {
    total = await count(ctx.db,
      `SELECT COUNT(*) n FROM (${sql})`, ...binds);
    sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
    results = (await ctx.db.prepare(sql)
      .bind(...binds, page.limit, page.offset).all<Row>()).results;
  } catch (err) {
    if (!flagFiltered) throw err;
    return errorJson(503, 'flag_filter_unavailable',
      'flag_filter_unavailable');
  }
  const items = safeRows(results, ctx.country).filter((r) =>
    cleanId(r.id) !== null && cleanId(r.seller_id) !== null &&
    boundedStr(r.title, 500) && boundedStr(r.status, 32));
  // Match reason on the item (admin-only, lifecycle
  // sanitization): moderation_flags null = never computed /
  // corrupt / pre-0042, [] = stored empty; risk_level null
  // when not derived / pre-0041, never fabricated clean.
  const flagsById = new Map<string, string[] | null>();
  const riskLevelById = new Map<string, string | null>();
  if (items.length) {
    // json_each: a 100-row page + country bind threw on production
    // D1 (cap 100) and flags/risk silently read as unobserved.
    const idsJson = JSON.stringify(items.map((r) => r.id as string));
    let found: { results?: unknown } | null = null;
    try {
      found = await ctx.db.prepare(
        'SELECT id, moderation_flags_json, risk_level ' +
        'FROM listings WHERE country_code = ? AND id IN (SELECT value FROM json_each(?))',
      ).bind(ctx.country, idsJson).all<Row>();
    } catch {
      try {
        found = await ctx.db.prepare(
          'SELECT id, risk_level FROM listings ' +
          'WHERE country_code = ? AND id IN (SELECT value FROM json_each(?))',
        ).bind(ctx.country, idsJson).all<Row>();
      } catch { /* pre-0041: neither observed */ }
    }
    for (const row of safeRows(found?.results, ctx.country)) {
      if (typeof row.id !== 'string') continue;
      riskLevelById.set(row.id,
        row.risk_level === 'low' || row.risk_level === 'medium' ||
        row.risk_level === 'high' ? row.risk_level : null);
      // sanitizeStoredFlags accepts banned_word:<Arabic>; the
      // old ASCII-only check read every Arabic content hold as
      // corrupt/unknown in the panel.
      const cleanFlags = sanitizeStoredFlags(
        row.moderation_flags_json);
      if (cleanFlags !== null) flagsById.set(row.id, cleanFlags);
    }
  }
  return jsonNoStore({
    items: items.map((r) => ({
      ...r,
      moderation: r.status === 'pending_review' ? 'pending'
        : r.status === 'rejected' ? 'rejected' : 'approved',
      moderation_flags: flagsById.get(r.id as string) ?? null,
      risk_level: riskLevelById.get(r.id as string) ?? null,
    })),
    country: ctx.country, country_code: ctx.country,
    limit: page.limit, offset: page.offset, skip: page.offset,
    total, has_more: page.offset + results.length < total,
  });
}

async function listingLifecycle(ctx: Ctx, url: URL): Promise<Response> {
  const now = Date.now();
  const { results: byStatus } = await ctx.db.prepare(
    'SELECT status, COUNT(*) n FROM listings WHERE country_code = ? AND deleted_at IS NULL GROUP BY status ORDER BY n DESC',
  ).bind(ctx.country).all<Row>();
  const [expiring24h, demo] = await Promise.all([
    count(ctx.db, "SELECT COUNT(*) n FROM listings WHERE country_code = ? AND status = 'active' AND expires_at IS NOT NULL AND expires_at > ? AND expires_at <= ?", ctx.country, now, now + DAY),
    count(ctx.db, 'SELECT COUNT(*) n FROM listings WHERE country_code = ? AND is_demo = 1 AND deleted_at IS NULL', ctx.country),
  ]);
  // Backend admin_listing_lifecycle parity (server.py 29409):
  // age_days/status/limit/skip review page, oldest first, beside the
  // native aggregates. limit clamps 1..500 (default 200), skip
  // 0..100000, age_days 0..3650 (invalid -> 400, backend 422).
  // Country-scoped (backend country optional). Deviations: status
  // accepts the Workers set plus backend 'ended' (mapped to
  // 'expired', echoed as given); soft-deleted rows are excluded
  // unless status='deleted'; moderation derives from status as in
  // reports/center; user_id is seller_id; images/videos carry the
  // first media r2_key (D1 media_assets, no URL column); created_at/
  // updated_at stay epoch ms; title truncates to 120 chars without
  // contact masking (no mask helper in Workers; admin-only route,
  // titles already visible in the admin listings list).
  const rawAge = decimalParam(url, 'age_days');
  if (rawAge === 'invalid' || (rawAge !== null && rawAge > 3650)) {
    return bad('age_days_invalid');
  }
  const ageDays = rawAge ?? 0;
  const status = url.searchParams.get('status') ?? '';
  if (status !== '' && !['draft', 'pending_review', 'active', 'paused',
      'sold', 'expired', 'ended', 'hidden', 'rejected', 'deleted']
      .includes(status)) return bad('status_invalid');
  const rawLimit = decimalParam(url, 'limit');
  if (rawLimit === 'invalid') return bad('limit_invalid');
  const limit = rawLimit === null ? 200 : Math.max(1, Math.min(500, rawLimit));
  const rawSkip = decimalParam(url, 'skip');
  if (rawSkip === 'invalid') return bad('skip_invalid');
  const skip = rawSkip === null ? 0 : Math.min(100_000, rawSkip);
  const binds: unknown[] = [ctx.country];
  let where = 'country_code = ?';
  if (status !== 'deleted') where += ' AND deleted_at IS NULL';
  if (status !== '') {
    where += ' AND status = ?';
    binds.push(status === 'ended' ? 'expired' : status);
  }
  if (ageDays > 0) {
    where += ' AND created_at <= ?';
    binds.push(now - ageDays * DAY);
  }
  const total = await count(ctx.db,
    `SELECT COUNT(*) n FROM listings WHERE ${where}`, ...binds);
  const { results: itemRows } = await ctx.db.prepare(
    'SELECT id, title, seller_id AS user_id, status, created_at, updated_at, country_code, ' +
    "(SELECT r2_key FROM media_assets WHERE listing_id = listings.id AND kind = 'image' " +
    'AND deleted_at IS NULL ORDER BY sort_order, created_at LIMIT 1) AS image_key, ' +
    "(SELECT r2_key FROM media_assets WHERE listing_id = listings.id AND kind = 'video' " +
    'AND deleted_at IS NULL ORDER BY sort_order, created_at LIMIT 1) AS video_key ' +
    `FROM listings WHERE ${where} ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?`,
  ).bind(...binds, limit, skip).all<Row>();
  const pageRows = safeRows(itemRows, ctx.country)
    .filter((r) => boundedStr(r.title, 500) && boundedStr(r.status, 32));
  // Duplicate-identifier signal (0038, admin-only): boolean when
  // observed, null when never computed / pre-0038. Observed risk
  // signals (0039, admin-only): sanitized known keys only, null
  // when never computed / pre-0039. Derived risk score/level/
  // reason codes (0041, admin-only): null when not derived
  // (partial signal set / pre-0041), never a fabricated clean
  // score; reason codes only, weights never exposed, no hash
  // or other listing id.
  const signalById = new Map<string, boolean | null>();
  const riskById = new Map<string, Record<string, unknown> | null>();
  const riskScoreById = new Map<string, {
    score: number; level: string;
    reasons: Array<{ code: string }>; computedAt: number | null;
  }>();
  // Moderation flags (0042, admin-only): sanitized tokens;
  // null = never computed / corrupt / pre-0042, [] = stored
  // empty. risk_high here is the routing record an admin
  // clears by approving (listingDecide below).
  const flagsById = new Map<string, string[] | null>();
  if (pageRows.length) {
    // json_each: a 500-row page + country bind threw on production
    // D1 (cap 100); every fallback then failed the same way and
    // risk/flag signals silently read as unobserved.
    const idsJson = JSON.stringify(pageRows.map((r) => r.id as string));
    let found: { results?: unknown } | null = null;
    try {
      found = await ctx.db.prepare(
        'SELECT id, duplicate_identifier_other_seller AS signal, ' +
        'risk_signals_json, risk_score, risk_level, ' +
        'risk_reasons_json, risk_computed_at, ' +
        'moderation_flags_json FROM listings ' +
        'WHERE country_code = ? ' +
        'AND id IN (SELECT value FROM json_each(?))',
      ).bind(ctx.country, idsJson).all<Row>();
    } catch {
      try {
        found = await ctx.db.prepare(
          'SELECT id, duplicate_identifier_other_seller AS signal, ' +
          'risk_signals_json, risk_score, risk_level, ' +
          'risk_reasons_json, risk_computed_at FROM listings ' +
          'WHERE country_code = ? ' +
          'AND id IN (SELECT value FROM json_each(?))',
        ).bind(ctx.country, idsJson).all<Row>();
      } catch {
      try {
        found = await ctx.db.prepare(
          'SELECT id, duplicate_identifier_other_seller AS signal, ' +
          'risk_signals_json FROM listings WHERE country_code = ? ' +
          'AND id IN (SELECT value FROM json_each(?))',
        ).bind(ctx.country, idsJson).all<Row>();
      } catch {
        try {
          found = await ctx.db.prepare(
            'SELECT id, duplicate_identifier_other_seller AS signal ' +
            'FROM listings WHERE country_code = ? ' +
            'AND id IN (SELECT value FROM json_each(?))',
          ).bind(ctx.country, idsJson).all<Row>();
        } catch { /* pre-0038: signals not observed */ }
      }
      }
    }
    for (const row of safeRows(found?.results, ctx.country)) {
      if (typeof row.id !== 'string') continue;
      // sanitizeStoredFlags accepts banned_word:<Arabic>; the
      // old ASCII-only check read every Arabic content hold as
      // corrupt/unknown in the panel.
      const cleanFlags = sanitizeStoredFlags(
        row.moderation_flags_json);
      if (cleanFlags !== null) flagsById.set(row.id, cleanFlags);
      signalById.set(row.id,
        row.signal === 1 ? true : row.signal === 0 ? false : null);
      if (typeof row.risk_signals_json === 'string' &&
          row.risk_signals_json.length <= 4096) {
        try {
          const parsed: unknown = JSON.parse(row.risk_signals_json);
          if (isPlainObj(parsed)) {
            const clean: Record<string, unknown> = {};
            if (typeof parsed.contact_in_description === 'boolean') {
              clean.contact_in_description =
                parsed.contact_in_description;
            }
            if (typeof parsed.repeated_identical_count === 'number' &&
                Number.isInteger(parsed.repeated_identical_count) &&
                parsed.repeated_identical_count >= 0 &&
                parsed.repeated_identical_count <= 100) {
              clean.repeated_identical_count =
                parsed.repeated_identical_count;
            }
            if (typeof parsed.price_ratio === 'number' &&
                Number.isFinite(parsed.price_ratio) &&
                parsed.price_ratio > 0) {
              clean.price_ratio = parsed.price_ratio;
            }
            if (typeof parsed.new_account_high_value ===
                'boolean') {
              clean.new_account_high_value =
                parsed.new_account_high_value;
            }
            if (typeof parsed.missing_defect_disclosure ===
                'boolean') {
              clean.missing_defect_disclosure =
                parsed.missing_defect_disclosure;
            }
            if (typeof parsed.duplicate_photo_other_seller ===
                'boolean') {
              clean.duplicate_photo_other_seller =
                parsed.duplicate_photo_other_seller;
            }
            if (typeof parsed.reused_photo_within_listing ===
                'boolean') {
              clean.reused_photo_within_listing =
                parsed.reused_photo_within_listing;
            }
            riskById.set(row.id, clean);
          }
        } catch { /* corrupt signals read as not observed */ }
      }
      // Derived score: expose only a consistent stored triple
      // (int score 0..100, known level, known reason codes);
      // anything else reads as not derived (nulls below).
      if (typeof row.risk_score === 'number' &&
          Number.isInteger(row.risk_score) &&
          row.risk_score >= 0 && row.risk_score <= 100 &&
          (row.risk_level === 'low' ||
           row.risk_level === 'medium' ||
           row.risk_level === 'high') &&
          typeof row.risk_reasons_json === 'string' &&
          row.risk_reasons_json.length <= 1024) {
        try {
          const codes: unknown = JSON.parse(row.risk_reasons_json);
          const known = new Set([
            'price_far_below_market', 'price_below_market',
            'duplicate_photo_other_seller',
            'duplicate_identifier_other_seller',
            'new_account_high_value', 'contact_in_description',
            'repeated_identical_listings',
            'missing_defect_disclosure',
            'reused_photo_within_listing',
          ]);
          if (Array.isArray(codes) && codes.length <= 9 &&
              codes.every((c) => typeof c === 'string' &&
                known.has(c))) {
            riskScoreById.set(row.id, {
              score: row.risk_score,
              level: row.risk_level,
              reasons: codes.map((code) => ({ code })),
              computedAt: typeof row.risk_computed_at ===
                  'number' &&
                Number.isInteger(row.risk_computed_at) &&
                row.risk_computed_at > 0
                ? row.risk_computed_at : null,
            });
          }
        } catch { /* corrupt reasons read as not derived */ }
      }
    }
  }
  const items = pageRows
    .map((r) => ({
      id: r.id, title: (r.title as string).slice(0, 120),
      user_id: r.user_id, status: r.status,
      duplicate_identifier_other_seller:
        signalById.get(r.id as string) ?? null,
      risk_signals: riskById.get(r.id as string) ?? null,
      risk_score: riskScoreById.get(r.id as string)?.score ?? null,
      risk_level: riskScoreById.get(r.id as string)?.level ?? null,
      risk_reasons:
        riskScoreById.get(r.id as string)?.reasons ?? [],
      routes_to_review: riskScoreById.has(r.id as string)
        ? riskScoreById.get(r.id as string)!.level === 'high'
        : null,
      risk_computed_at:
        riskScoreById.get(r.id as string)?.computedAt ?? null,
      moderation_flags: flagsById.get(r.id as string) ?? null,
      moderation: r.status === 'pending_review' ? 'pending'
        : r.status === 'rejected' ? 'rejected' : 'approved',
      created_at: r.created_at, updated_at: r.updated_at,
      images: boundedStr(r.image_key, 512) && r.image_key.length > 0
        ? [r.image_key] : [],
      videos: boundedStr(r.video_key, 512) && r.video_key.length > 0
        ? [r.video_key] : [],
      country_code: r.country_code,
    }));
  return jsonNoStore({
    country: ctx.country, by_status: safeRows(byStatus), expiring_24h: expiring24h,
    demo_listings: demo,
    items, total, age_days: ageDays, status,
    country_code: ctx.country, limit, skip,
  });
}

async function loadScopedListing(ctx: Ctx, lid: string): Promise<Row | null> {
  const row: unknown = await ctx.db.prepare(
    `SELECT ${LISTING_ADMIN_COLS}, deleted_at FROM listings WHERE id = ?`,
  ).bind(lid).first();
  if (!isPlainObj(row) || row.id !== lid ||
      row.country_code !== ctx.country || row.deleted_at !== null ||
      cleanId(row.seller_id) === null ||
      !(row.category_id === null || cleanId(row.category_id) !== null) ||
      !(row.city_id === null || cleanId(row.city_id) !== null) ||
      !boundedStr(row.title, 500) || !optBoundedStr(row.slug, 200) ||
      !optFinite(row.price_minor) ||
      !optBoundedStr(row.currency_code, 8) ||
      !['draft', 'pending_review', 'active', 'paused', 'sold', 'expired',
        'hidden', 'rejected', 'deleted'].includes(String(row.status)) ||
      !optFinite(row.view_count) || !optFinite(row.favorite_count) ||
      !optFinite(row.comment_count) || !optFinite(row.click_count) ||
      !(row.is_demo === 0 || row.is_demo === 1 || row.is_demo === null ||
        row.is_demo === undefined) ||
      !optFinite(row.published_at) || !optFinite(row.expires_at) ||
      !optFinite(row.created_at) || !optFinite(row.updated_at) ||
      !optFinite(row.version)) return null;
  return row;
}

async function listingDecide(ctx: Ctx, request: Request, url: URL, lid: string, decision: 'approve' | 'reject' | 'delete'): Promise<Response> {
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const countryError = bodyCountryError(ctx, url, body);
  if (countryError) return countryError;
  // Reject panel contract: {reason_code (12-code enum), reason_note}
  // -- both must reach the seller. Legacy {reason} keeps working.
  const REJECTION_CODES = [
    'prohibited_content', 'stolen_or_counterfeit', 'fraud_suspected',
    'misleading_info', 'duplicate_listing', 'wrong_category',
    'missing_required_info', 'contact_info_in_listing',
    'price_manipulation', 'license_missing', 'spam', 'other',
  ];
  let reasonCode: string | null = null;
  let reasonNote: string | null = null;
  if (body.reason_code !== undefined && body.reason_code !== null) {
    if (typeof body.reason_code !== 'string' ||
        !REJECTION_CODES.includes(body.reason_code)) {
      return bad('invalid_reason_code');
    }
    reasonCode = body.reason_code;
  }
  if (body.reason_note !== undefined && body.reason_note !== null) {
    reasonNote = str(body.reason_note, 500);
    if (reasonNote === null || reasonNote.length < 3) {
      return bad('invalid_reason_note');
    }
  }
  const legacyReason = str(body.reason, 500);
  const reason = reasonCode && reasonNote
    ? `${reasonCode}: ${reasonNote}`.slice(0, 500)
    : reasonCode ?? reasonNote ?? legacyReason;
  const row = await loadScopedListing(ctx, lid);
  if (!row || row.seller_id === ctx.actor.user.id) return notFoundRow('listing_not_found');
  const now = Date.now();
  if (decision === 'delete') {
    await ctx.db.prepare(
      "UPDATE listings SET status = 'deleted', deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ? AND country_code = ?",
    ).bind(now, now, lid, ctx.country).run();
  } else if (decision === 'approve') {
    // Backend admin_approve idempotency: approving an already
    // active (approved) listing is updated 0 / already_approved,
    // not a 409 the panel reads as failure.
    if (row.status === 'active') {
      return jsonNoStore({
        id: lid, decision, status: 'active',
        updated: 0, already_approved: true,
      });
    }
    if (!['pending_review', 'hidden', 'rejected'].includes(String(row.status))) {
      return errorJson(409, 'invalid_transition', 'invalid_transition', { status: row.status });
    }
    // Approving is the human release for BOTH holds: the risk
    // routing record (risk_high / risk:<code>) and the S08-A
    // deterministic content flags (banned_word:* /
    // external_link / bank_request / offsite_contact) clear
    // together -- otherwise the seller's next pause/resume
    // re-holds an approved listing on the stale content flag.
    // sanitizeStoredFlags accepts banned_word:<Arabic> (the
    // old ASCII-only parse read it corrupt and cleared
    // nothing). Other provenance flags preserved; corrupt
    // flags left untouched. Pre-0042 has no flag store.
    let clearedFlags: string[] | null = null;
    try {
      const flagRow = await ctx.db.prepare(
        'SELECT moderation_flags_json FROM listings ' +
        'WHERE id = ? AND country_code = ?',
      ).bind(lid, ctx.country).first<Row>();
      const stored = sanitizeStoredFlags(
        flagRow?.moderation_flags_json);
      if (stored !== null) {
        clearedFlags = stored.filter((f) =>
          f !== 'risk_high' && !f.startsWith('risk:') &&
          !isDeterministicContentFlag(f));
      } else if (flagRow &&
          flagRow.moderation_flags_json === null) {
        clearedFlags = [];
      }
    } catch { clearedFlags = null; }
    await ctx.db.prepare(
      "UPDATE listings SET status = 'active', moderation_reason = ?, moderated_at = ?, moderated_by = ?, " +
      'published_at = COALESCE(published_at, ?), expires_at = ?, sort_at = ?, ' +
      (clearedFlags !== null
        ? 'moderation_flags_json = ?, ' : '') +
      'version = version + 1, updated_at = ? ' +
      'WHERE id = ? AND country_code = ?',
    ).bind(reason, now, ctx.actor.user.id, now, now + 30 * DAY, now,
      ...(clearedFlags !== null
        ? [JSON.stringify(clearedFlags)] : []),
      now, lid, ctx.country).run();
  } else {
    if (!['pending_review', 'active', 'hidden'].includes(String(row.status))) {
      return errorJson(409, 'invalid_transition', 'invalid_transition', { status: row.status });
    }
    await ctx.db.prepare(
      "UPDATE listings SET status = 'rejected', moderation_reason = ?, moderated_at = ?, moderated_by = ?, " +
      'version = version + 1, updated_at = ? WHERE id = ? AND country_code = ?',
    ).bind(reason, now, ctx.actor.user.id, now, lid, ctx.country).run();
    try {
      await ctx.db.prepare(
        'UPDATE listings SET rejection_reason_code = ?, rejection_reason_note = ? ' +
        'WHERE id = ? AND country_code = ?',
      ).bind(reasonCode, reasonNote, lid, ctx.country).run();
    } catch { /* pre-0051: combined moderation_reason still carries both */ }
  }
  await audit(ctx, `admin.listings.${decision}`, 'listing', lid,
    reason ?? `admin.listings.${decision}`,
    { from_status: row.status, reason_code: reasonCode, reason_note: reasonNote });
  // The seller must hear the decision: before this hook an approved
  // listing went live silently and a rejected/removed one vanished
  // with no signal except a my-listings status card the seller may
  // never open. notifyUser gives inbox + push with prefs/mutes
  // honored; dedupe per listing+decision+pre-decision version makes
  // a retried request notify once, while a later real decision
  // (new version) notifies again. A repeat delete of an already
  // deleted row is not a new decision and stays silent.
  if (!(decision === 'delete' && row.status === 'deleted')) {
    try {
      const { notifyUser } = await import('./phase6-notifications.ts');
      const title = typeof row.title === 'string' && row.title.trim()
        ? row.title.trim().slice(0, 120) : lid;
      await notifyUser(ctx.env, ctx.db, {
        userId: row.seller_id as string,
        country: ctx.country,
        kind: decision === 'approve' ? 'listing_approved'
          : decision === 'reject' ? 'listing_rejected' : 'listing_removed',
        category: 'transactional',
        params: { listing_id: lid, title, decision, reason_code: reasonCode, reason_note: reasonNote, reason },
        deepLink: decision === 'approve' ? `/listing/${lid}` : '/my-listings',
        dedupeKey: `admin_decision:${lid}:${decision}:` +
          `${typeof row.version === 'number' ? row.version : now}`,
      });
    } catch (err) {
      console.error(JSON.stringify({ event: 'notify.admin_decision_failed',
        country: ctx.country, listing_id: lid,
        error: String((err as Error)?.message ?? err).slice(0, 200) }));
    }
  }
  // Every admin decision changes public visibility (approve makes it
  // public -- the main activation path, since owner publish lands in
  // pending_review; reject/delete remove it). Ping IndexNow with the
  // canonical slug URL; never fails the decision itself.
  try {
    const { submitListingIndexNow } = await import('./phase7-seo.ts');
    await submitListingIndexNow(ctx.env, ctx.db, ctx.country, {
      slug: typeof row.slug === 'string' ? row.slug : null, id: lid,
    });
  } catch (err) {
    console.error(JSON.stringify({ event: 'indexnow.admin_hook_failed',
      country: ctx.country, listing_id: lid,
      error: String((err as Error)?.message ?? err).slice(0, 200) }));
  }
  if (decision === 'approve') {
    // Listing just became public: saved-search fan-out + stamp
    // (alert_dispatch publish hook). Best-effort, never fails the
    // approval; dedupe keys make a retry safe.
    await dispatchSavedSearchAlerts(ctx.env, ctx.db, {
        id: lid, country_code: ctx.country,
        seller_id: row.seller_id as string,
        category_id: row.category_id as string,
        city_id: row.city_id as string,
        title: typeof row.title === 'string' ? row.title : '',
        price_minor: typeof row.price_minor === 'number'
          ? row.price_minor : null,
      }).catch(() => null);
  }
  // Backend keys: approve updated/already_approved; delete
  // deleted/media_queued/related_deleted. Workers soft-deletes
  // only -- no media queue or related-row cascade exists, so those
  // counts are honestly 0, never invented cleanup numbers.
  return jsonNoStore({
    id: lid, decision, reason_code: reasonCode, reason_note: reasonNote, reason,
    status: decision === 'approve' ? 'active'
      : decision === 'reject' ? 'rejected' : 'deleted',
    ...(decision === 'approve'
      ? { updated: 1, already_approved: false } : {}),
    ...(decision === 'delete'
      ? { deleted: 1, media_queued: 0, related_deleted: 0 } : {}),
  });
}

async function listingsBulkDelete(ctx: Ctx, request: Request, url: URL): Promise<Response> {
  // Backend admin_bulk_delete_listings contract exactly, adapted to
  // workers country fencing + soft-delete: dry_run defaults TRUE
  // (a bare {ids:[...]} post previews, never deletes), a real
  // delete requires confirm="DELETE_LISTINGS" (the legacy workers
  // confirm=true + reason shape is still accepted so existing
  // panel calls keep working), ids deduped and capped at 500,
  // older_than_days whole days 0..3650, status validated, matched
  // is the true count, ids page is oldest-first capped at 500,
  // truncated = matched > page. dry_run writes nothing and audits
  // nothing. Deleted rows are soft-deleted (workers law): no media
  // queue / related cascade exists, so those counts are honestly
  // 0. The admin's own listings and other countries are fenced
  // out, exactly like the previous workers route.
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const countryError = bodyCountryError(ctx, url, body);
  if (countryError) return countryError;
  const rawIds = body.ids ?? [];
  if (!Array.isArray(rawIds) ||
      rawIds.some((i) => typeof i !== 'string' || i.trim() === '')) {
    return bad('ids_invalid');
  }
  if (rawIds.length > 500) return bad('ids_invalid');
  const ids = [...new Set((rawIds as string[]).map((i) => i.trim()))];
  if (ids.some((i) => cleanId(i) === null)) return bad('ids_invalid');
  const rawDays = body.older_than_days ?? 0;
  if (typeof rawDays !== 'number' || !Number.isFinite(rawDays) ||
      Math.trunc(rawDays) !== rawDays || rawDays < 0 || rawDays > 3650) {
    return bad('older_than_days_invalid');
  }
  const olderThanDays = rawDays;
  const status = body.status ?? '';
  if (typeof status !== 'string') return bad('status_invalid');
  const statusTrimmed = status.trim();
  if (statusTrimmed && !['draft', 'pending_review', 'active',
    'paused', 'sold', 'expired', 'hidden', 'rejected'].includes(
      statusTrimmed)) return bad('invalid_status');
  // Legacy workers shape {confirm:true, reason} meant a real
  // delete and never sent dry_run; keep it deleting. The backend
  // panel always sends dry_run explicitly.
  const legacyConfirm = body.confirm === true &&
    Boolean(str(body.reason, 500));
  const dryRun = body.dry_run ?? !legacyConfirm;
  if (typeof dryRun !== 'boolean') return bad('dry_run_invalid');
  if (!ids.length && olderThanDays <= 0) return bad('ids_invalid');
  if (!dryRun && body.confirm !== 'DELETE_LISTINGS' && !legacyConfirm) {
    return bad('confirm_required');
  }
  const binds: unknown[] = [ctx.country, ctx.actor.user.id];
  let where = 'country_code = ? AND seller_id <> ? ' +
    'AND deleted_at IS NULL';
  if (ids.length) {
    // json_each: 500 ids as ONE bind (per-id binds threw past
    // D1's 100-parameter cap, breaking bulk delete/hide waves).
    where += ' AND id IN (SELECT value FROM json_each(?))';
    binds.push(JSON.stringify(ids));
  }
  if (statusTrimmed) {
    where += ' AND status = ?';
    binds.push(statusTrimmed);
  }
  if (olderThanDays > 0) {
    where += ' AND created_at <= ?';
    binds.push(Date.now() - olderThanDays * DAY);
  }
  const countRow: unknown = await ctx.db.prepare(
    `SELECT COUNT(*) AS n FROM listings WHERE ${where}`,
  ).bind(...binds).first();
  const matched = isPlainObj(countRow) &&
    typeof countRow.n === 'number' && Number.isFinite(countRow.n)
    ? Math.max(0, Math.trunc(countRow.n)) : 0;
  const found = await ctx.db.prepare(
    `SELECT id, slug, status, published_at, seller_id, title, version FROM listings WHERE ${where} ` +
    'ORDER BY created_at ASC, id ASC LIMIT 500',
  ).bind(...binds).all<Row>();
  const pageRows = safeRows(found?.results)
    .filter((row) => typeof row.id === 'string' &&
      cleanId(row.id) !== null);
  const pageIds = pageRows.map((row) => row.id as string);
  if (dryRun) {
    return jsonNoStore({
      dry_run: true, matched, ids: pageIds,
      truncated: matched > pageIds.length, country: ctx.country,
    });
  }
  const now = Date.now();
  let deleted = 0;
  const deletedPublic: Row[] = [];
  const deletedRows: Row[] = [];
  for (const row of pageRows) {
    const res = await ctx.db.prepare(
      "UPDATE listings SET status = 'deleted', deleted_at = ?, " +
      'version = version + 1, updated_at = ? ' +
      'WHERE id = ? AND country_code = ? AND deleted_at IS NULL ' +
      'AND seller_id <> ?',
    ).bind(now, now, row.id, ctx.country, ctx.actor.user.id).run();
    if (changesOf(res) > 0) {
      deleted += changesOf(res);
      deletedRows.push(row);
      if (wasPublicListing(row)) deletedPublic.push(row);
    }
  }
  await indexNowBulkHook(ctx.env, ctx.db, ctx.country, deletedPublic);
  // Bulk removal was silent: sellers lost listings with no signal
  // (single delete already notifies listing_removed). Same kind +
  // dedupe shape as listingDecide, drained in parallel chunks so
  // a 500-row bulk never serializes 500 push fetches.
  for (let i = 0; i < deletedRows.length; i += 25) {
    await Promise.all(deletedRows.slice(i, i + 25).map((row) => {
      const lid = row.id as string;
      const title = typeof row.title === 'string' && row.title.trim()
        ? row.title.trim().slice(0, 120) : lid;
      return notifyDecision(ctx, {
        userId: row.seller_id, kind: 'listing_removed',
        params: { listing_id: lid, title, decision: 'delete' },
        deepLink: '/my-listings',
        dedupeKey: `admin_decision:${lid}:delete:` +
          `${typeof row.version === 'number' ? row.version : now}`,
      });
    }));
  }
  await audit(ctx, 'admin.listings.bulk_delete', 'listing', null,
    str(body.reason, 500) ?? 'admin.listings.bulk_delete',
    { requested: ids.length, matched, deleted,
      ids: pageIds.slice(0, 100) });
  return jsonNoStore({
    dry_run: false, deleted, media_queued: 0, related_deleted: 0,
    matched, truncated: matched > pageIds.length,
    requested: ids.length, country: ctx.country,
  });
}


async function listingsBulkHide(ctx: Ctx, request: Request, url: URL): Promise<Response> {
  // Aggregate moderation hide (2026-12-31), the reversible sibling
  // of bulk-delete: a human moderator hides many listings at once
  // (spam wave / fraud ring) without deleting anything. Same
  // safety shape as bulk-delete: dry_run defaults TRUE, a real
  // hide requires confirm="HIDE_LISTINGS" plus a reason the seller
  // sees in my-listings (moderation_reason) and can appeal, ids
  // deduped/capped at 500, country-fenced, and the moderator's
  // own listings are fenced out (never self-moderation). Only
  // active/pending_review rows transition (moderatorTransition
  // law); already-hidden/other rows are counted, never forced.
  // Sellers are notified per listing; IndexNow drops the URLs.
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const countryError = bodyCountryError(ctx, url, body);
  if (countryError) return countryError;
  const rawIds = body.ids ?? [];
  if (!Array.isArray(rawIds) ||
      rawIds.some((i) => typeof i !== 'string' || i.trim() === '')) {
    return bad('ids_invalid');
  }
  if (rawIds.length > 500) return bad('ids_invalid');
  const ids = [...new Set((rawIds as string[]).map((i) => i.trim()))];
  if (!ids.length || ids.some((i) => cleanId(i) === null)) {
    return bad('ids_invalid');
  }
  const reason = str(body.reason, 500);
  const dryRun = body.dry_run ?? true;
  if (typeof dryRun !== 'boolean') return bad('dry_run_invalid');
  if (!dryRun && body.confirm !== 'HIDE_LISTINGS') {
    return bad('confirm_required');
  }
  if (!dryRun && (!reason || reason.length < 3)) {
    return bad('reason_required');
  }
  const binds: unknown[] = [ctx.country, ctx.actor.user.id,
    JSON.stringify(ids)];
  const where = 'country_code = ? AND seller_id <> ? ' +
    'AND deleted_at IS NULL ' +
    'AND id IN (SELECT value FROM json_each(?))';
  const found = await ctx.db.prepare(
    'SELECT id, slug, status, published_at, seller_id, title, version ' +
    `FROM listings WHERE ${where} ORDER BY created_at ASC, id ASC LIMIT 500`,
  ).bind(...binds).all<Row>();
  const rows = safeRows(found?.results)
    .filter((row) => typeof row.id === 'string' &&
      cleanId(row.id) !== null);
  const hideable = rows.filter((row) =>
    ['active', 'pending_review'].includes(String(row.status)));
  if (dryRun) {
    return jsonNoStore({
      dry_run: true, matched: rows.length,
      hideable: hideable.length,
      ids: hideable.map((r) => r.id),
      skipped: rows.length - hideable.length,
      country: ctx.country,
    });
  }
  const now = Date.now();
  let hidden = 0;
  const hiddenRows: Row[] = [];
  for (const row of hideable) {
    const res = await ctx.db.prepare(
      "UPDATE listings SET status = 'hidden', moderation_reason = ?, " +
      'moderated_at = ?, moderated_by = ?, version = version + 1, ' +
      'updated_at = ? WHERE id = ? AND country_code = ? ' +
      'AND deleted_at IS NULL AND seller_id <> ? ' +
      "AND status IN ('active', 'pending_review')",
    ).bind(reason, now, ctx.actor.user.id, now, row.id, ctx.country,
      ctx.actor.user.id).run();
    if (changesOf(res) > 0) {
      hidden += changesOf(res);
      hiddenRows.push(row);
    }
  }
  await indexNowBulkHook(ctx.env, ctx.db, ctx.country,
    hiddenRows.filter(wasPublicListing));
  for (let i = 0; i < hiddenRows.length; i += 25) {
    await Promise.all(hiddenRows.slice(i, i + 25).map((row) => {
      const lid = row.id as string;
      const title = typeof row.title === 'string' && row.title.trim()
        ? row.title.trim().slice(0, 120) : lid;
      return notifyDecision(ctx, {
        userId: row.seller_id, kind: 'listing_hidden',
        params: { listing_id: lid, title, decision: 'hide', reason },
        deepLink: '/my-listings',
        dedupeKey: `admin_decision:${lid}:hide:` +
          `${typeof row.version === 'number' ? row.version : now}`,
      });
    }));
  }
  await audit(ctx, 'admin.listings.bulk_hide', 'listing', null,
    reason ?? 'admin.listings.bulk_hide',
    { requested: ids.length, matched: rows.length, hidden,
      ids: hiddenRows.map((r) => r.id).slice(0, 100) });
  return jsonNoStore({
    dry_run: false, hidden, matched: rows.length,
    skipped: rows.length - hidden,
    requested: ids.length, country: ctx.country,
  });
}

async function demoListingsDelete(ctx: Ctx, request: Request, url: URL): Promise<Response> {
  const body = request.method.toUpperCase() === 'DELETE'
    ? await readBody(request) : {};
  if (!body) return bad('body_invalid');
  const countryError = bodyCountryError(ctx, url, body);
  if (countryError) return countryError;
  // Panel sends confirm=DELETE_DEMO (explicit token, like
  // DELETE_LISTINGS); accepting only 'true' made the button dead.
  const confirm = url.searchParams.get('confirm') === 'true' ||
    url.searchParams.get('confirm') === 'DELETE_DEMO' ||
    body.confirm === true || body.confirm === 'DELETE_DEMO';
  if (!confirm) return bad('confirm_required');
  const now = Date.now();
  const demoPublic = safeRows((await ctx.db.prepare(
    'SELECT id, slug FROM listings WHERE country_code = ? ' +
    "AND is_demo = 1 AND deleted_at IS NULL AND status = 'active' LIMIT 500",
  ).bind(ctx.country).all<Row>())?.results);
  const res = await ctx.db.prepare(
    "UPDATE listings SET status = 'deleted', deleted_at = ?, version = version + 1, updated_at = ? " +
    'WHERE country_code = ? AND is_demo = 1 AND deleted_at IS NULL',
  ).bind(now, now, ctx.country).run();
  const deleted = changesOf(res);
  if (deleted > 0) {
    await indexNowBulkHook(ctx.env, ctx.db, ctx.country, demoPublic);
  }
  await audit(ctx, 'admin.demo_listings.delete', 'listing', null,
    str(body.reason, 500) ?? 'admin.demo_listings.delete', { deleted });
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
  const countryError = bodyCountryError(ctx, url, body);
  if (countryError) return countryError;
  const row: unknown = await ctx.db.prepare(
    'SELECT q.id, q.country_code, q.asker_id, q.listing_id, ' +
    'q.moderation_state, l.seller_id FROM listing_questions q ' +
    'JOIN listings l ON l.id = q.listing_id WHERE q.id = ?',
  ).bind(qid).first();
  if (!isPlainObj(row) || row.id !== qid ||
      row.country_code !== ctx.country ||
      cleanId(row.asker_id) === null ||
      cleanId(row.listing_id) === null) return notFoundRow('question_not_found');
  const approve = decision === 'approve';
  const now = Date.now();
  await ctx.db.prepare(
    'UPDATE listing_questions SET moderation_state = ?, status = ?, moderated_by = ?, moderated_at = ?, moderation_reason = ?, updated_at = ? ' +
    'WHERE id = ? AND country_code = ?',
  ).bind(approve ? 'approved' : 'rejected', approve ? 'visible' : 'hidden',
    ctx.actor.user.id, now, str(body.reason, 500), now, qid, ctx.country).run();
  await audit(ctx, `admin.listing_questions.${decision}`, 'listing_question', qid,
    str(body.reason, 500) ?? `admin.listing_questions.${decision}`);
  // Approving releases the question to the seller (who was never
  // told it exists); rejecting must reach the asker. Transition
  // guard: re-approving an approved question stays silent.
  if (approve && row.moderation_state !== 'approved') {
    await notifyDecision(ctx, {
      userId: row.seller_id, kind: 'listing_question',
      params: { listing_id: row.listing_id, question_id: qid,
        from_user_id: row.asker_id },
      deepLink: `/listing/${row.listing_id as string}`,
      dedupeKey: `listing_question:${qid}`,
    });
  } else if (!approve && row.moderation_state !== 'rejected') {
    await notifyDecision(ctx, {
      userId: row.asker_id, kind: 'question_rejected',
      params: { listing_id: row.listing_id, question_id: qid },
      deepLink: `/listing/${row.listing_id as string}`,
      dedupeKey: `question_moderation:${qid}:rejected:${now}`,
    });
  }
  return jsonNoStore({ id: qid, moderation_state: approve ? 'approved' : 'rejected' });
}

// Panel vocabulary <-> canonical DB status (S08-B). The panel sends
// under_review/action_taken/no_violation and filters open/closed;
// the DB stores reviewing/actioned/dismissed. Both spellings work.
const REPORT_STATUS_ALIASES: Record<string, string> = {
  open: 'open', received: 'open',
  reviewing: 'reviewing', under_review: 'reviewing',
  actioned: 'actioned', action_taken: 'actioned',
  dismissed: 'dismissed', no_violation: 'dismissed',
};
const reportReviewStatus = (status: unknown): string =>
  status === 'open' ? 'received' : status === 'reviewing' ? 'under_review'
    : status === 'actioned' ? 'action_taken'
      : status === 'dismissed' ? 'no_violation' : String(status ?? '');
const REPORT_OUTCOMES: Record<string, string[]> = {
  actioned: ['listing_removed', 'seller_warned', 'account_action',
    'content_removed', 'duplicate'],
  dismissed: ['no_violation_found', 'insufficient_evidence', 'duplicate'],
};
const reportCategory = (reason: unknown): string =>
  reason === 'scam' ? 'fraud' : reason === 'prohibited_item' ? 'prohibited'
    : reason === 'spam' ? 'spam' : reason === 'offensive' ? 'safety' : 'other';

async function reportsRoute(ctx: Ctx, request: Request, url: URL, sub: string | null, rid: string | null, action: string | null): Promise<Response> {
  if (rid !== null && action !== null) {
    const body = await readBody(request);
    if (!body) return bad('body_invalid');
    const countryError = bodyCountryError(ctx, url, body);
    if (countryError) return countryError;
    let status = 'actioned';
    if (action === 'status') {
      const raw = typeof body.status === 'string' ? body.status : '';
      const mapped = REPORT_STATUS_ALIASES[raw];
      if (!mapped) return bad('status_invalid');
      status = mapped;
    } else if (body.status !== undefined) {
      const mapped = typeof body.status === 'string'
        ? REPORT_STATUS_ALIASES[body.status] : undefined;
      if (mapped !== 'actioned' && mapped !== 'dismissed') {
        return bad('status_invalid');
      }
      status = mapped;
    }
    // Panel transition extras: outcome_code (must fit the terminal
    // status), severity override, internal note (never to reporter).
    let outcomeCode: string | null = null;
    if (body.outcome_code !== undefined && body.outcome_code !== null &&
        body.outcome_code !== '') {
      const allowed = REPORT_OUTCOMES[status] ?? [];
      if (typeof body.outcome_code !== 'string' ||
          !allowed.includes(body.outcome_code)) {
        return bad('invalid_outcome_code');
      }
      outcomeCode = body.outcome_code;
    }
    let severity: string | null = null;
    if (body.severity !== undefined && body.severity !== null &&
        body.severity !== '') {
      if (!['low', 'medium', 'high', 'critical'].includes(String(body.severity))) {
        return bad('severity_invalid');
      }
      // DB severity tops out at 'high'; panel 'critical' maps to it
      // with a 12h SLA instead of the 24h high SLA.
      severity = body.severity === 'critical' ? 'high' : String(body.severity);
    }
    const note = body.note === undefined || body.note === null || body.note === ''
      ? null : str(body.note, 500);
    if (body.note !== undefined && body.note !== null && body.note !== '' &&
        note === null) return bad('note_invalid');
    const row: unknown = await ctx.db.prepare(
      'SELECT id, country_code, status, reporter_id, target_type, target_id, severity, sla_due_at FROM reports WHERE id = ?',
    ).bind(rid).first();
    if (!isPlainObj(row) || row.id !== rid ||
        row.country_code !== ctx.country ||
        !boundedStr(row.status, 32)) return notFoundRow('report_not_found');
    const now = Date.now();
    const resolved = status === 'actioned' || status === 'dismissed';
    // Backend report close/status idempotency: a terminal report
    // closed again is updated 0 / already_closed, no false audit.
    const alreadyClosed = row.status === 'actioned' ||
      row.status === 'dismissed';
    if (alreadyClosed && resolved) {
      return jsonNoStore({
        id: rid, status: row.status,
        review_status: reportReviewStatus(row.status),
        updated: 0, already_closed: true,
      });
    }
    const slaDue = severity === null ? row.sla_due_at
      : now + (body.severity === 'critical' ? 12 : severity === 'high' ? 24
        : severity === 'medium' ? 72 : 120) * 3600_000;
    const res = await ctx.db.prepare(
      'UPDATE reports SET status = ?, resolved_by = ?, resolved_at = ?, ' +
      'severity = COALESCE(?, severity), sla_due_at = ?, updated_at = ? ' +
      'WHERE id = ? AND country_code = ?',
    ).bind(status, resolved ? ctx.actor.user.id : null,
      resolved ? now : null, severity, slaDue, now, rid, ctx.country).run();
    try {
      await ctx.db.prepare(
        'UPDATE reports SET outcome_code = COALESCE(?, outcome_code), ' +
        'internal_note = COALESCE(?, internal_note) ' +
        'WHERE id = ? AND country_code = ?',
      ).bind(outcomeCode, note, rid, ctx.country).run();
    } catch { /* pre-0051: outcome/note live in the audit row below */ }
    const auditReason = str(body.reason, 500) ?? note ??
      outcomeCode ?? `admin.reports.${action}`;
    await audit(ctx, `admin.reports.${action}`, 'report', rid,
      auditReason, {
        from: row.status, to: status, outcome_code: outcomeCode,
        severity: severity ?? row.severity, note,
        target_type: row.target_type, target_id: row.target_id,
      });
    if (resolved && changesOf(res) > 0) {
      await notifyDecision(ctx, {
        userId: row.reporter_id, kind: 'report_resolved',
        params: {
          report_id: rid, status,
          review_status: reportReviewStatus(status),
          outcome_code: outcomeCode,
          outcome: reportReviewStatus(status),
        },
        deepLink: '/my-reports',
        dedupeKey: `report_resolved:${rid}:${status}`,
      });
    }
    return jsonNoStore({
      id: rid, status, review_status: reportReviewStatus(status),
      outcome_code: outcomeCode, severity: severity ?? row.severity,
      sla_due_at: typeof slaDue === 'number'
        ? new Date(slaDue).toISOString() : null,
      updated: changesOf(res), already_closed: false,
    });
  }
  if (sub === null) {
    const page = paging(url);
    if ('error' in page) return page.error;
    const binds: unknown[] = [ctx.country];
    let where = 'FROM reports WHERE country_code = ?';
    const status = url.searchParams.get('status');
    if (status) {
      if (status === 'closed') {
        where += " AND status IN ('actioned', 'dismissed')";
      } else if (status === 'open') {
        where += " AND status IN ('open', 'reviewing')";
      } else if (REPORT_STATUS_ALIASES[status]) {
        where += ' AND status = ?'; binds.push(REPORT_STATUS_ALIASES[status]);
      } else return bad('status_invalid');
    }
    const targetType = url.searchParams.get('target_type');
    if (targetType) {
      if (!/^[a-z0-9_-]{1,40}$/.test(targetType)) return bad('target_type_invalid');
      where += ' AND target_type = ?'; binds.push(targetType);
    }
    const total = await count(ctx.db,
      `SELECT COUNT(*) n ${where}`, ...binds);
    const cols = 'id, country_code, reporter_id, target_type, target_id, reason, ' +
      'details, status, severity, sla_due_at, resolved_by, resolved_at, created_at';
    let results: Row[];
    try {
      results = (await ctx.db.prepare(
        `SELECT ${cols}, outcome_code, internal_note, ` +
        `context_snapshot_json ${where} ` +
        'ORDER BY created_at DESC LIMIT ? OFFSET ?',
      ).bind(...binds, page.limit, page.offset).all<Row>()).results;
    } catch {
      try {
        results = (await ctx.db.prepare(
          `SELECT ${cols}, outcome_code, internal_note ${where} ` +
          'ORDER BY created_at DESC LIMIT ? OFFSET ?',
        ).bind(...binds, page.limit, page.offset).all<Row>()).results;
      } catch {
        results = (await ctx.db.prepare(
          `SELECT ${cols} ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
        ).bind(...binds, page.limit, page.offset).all<Row>()).results;
      }
    }
    const items = safeRows(results, ctx.country).map((r) => ({
      ...r,
      // U-017: reviewer sees the immutable captured context;
      // the raw stored JSON never leaves the server.
      context_snapshot: parseReportContext(r.context_snapshot_json),
      context_snapshot_json: undefined,
      review_status: reportReviewStatus(r.status),
      category: reportCategory(r.reason),
      outcome_code: typeof r.outcome_code === 'string' ? r.outcome_code : null,
      sla_due_at: typeof r.sla_due_at === 'number'
        ? new Date(r.sla_due_at).toISOString() : null,
      sla_target_hours: r.severity === 'high' ? 24
        : r.severity === 'medium' ? 72 : 120,
    }));
    return jsonNoStore({
      items, country: ctx.country, country_code: ctx.country,
      limit: page.limit, offset: page.offset, skip: page.offset, total,
      has_more: page.offset + items.length < total,
    });
  }
  if (sub === 'center' || sub === 'funnel') {
    const { results: byStatus } = await ctx.db.prepare(
      'SELECT status, COUNT(*) n FROM reports WHERE country_code = ? GROUP BY status',
    ).bind(ctx.country).all<Row>();
    const { results: byReason } = await ctx.db.prepare(
      'SELECT reason, COUNT(*) n FROM reports WHERE country_code = ? GROUP BY reason ORDER BY n DESC LIMIT 10',
    ).bind(ctx.country).all<Row>();
    const statusRows = safeRows(byStatus).filter((r) =>
      boundedStr(r.status, 32) && typeof r.n === 'number' &&
      Number.isSafeInteger(r.n) && r.n >= 0);
    const total = statusRows.reduce((a, r) => a + (r.n as number), 0);
    const resolved = statusRows
      .filter((r) => r.status === 'actioned' || r.status === 'dismissed')
      .reduce((a, r) => a + (r.n as number), 0);
    const native: Row = {
      country: ctx.country, total, by_status: statusRows,
      by_reason: safeRows(byReason),
      resolution_rate: total ? Math.round((resolved / total) * 1000) / 1000 : null,
    };
    // Backend admin_reports_center / admin_funnel_report parity.
    // Backend defaults: center days=14, funnel days=30, both clamped
    // 1..90; Workers stays country-scoped (backend country optional).
    const rawDays = decimalParam(url, 'days');
    if (rawDays === 'invalid') return bad('days_invalid');
    const days = Math.max(1, Math.min(90,
      Math.floor(rawDays ?? (sub === 'center' ? 14 : 30))));
    const since = Date.now() - days * DAY;
    if (sub === 'funnel') {
      const stepDefs: Array<[string, string]> = [
        ['searches', 'search'], ['listing_views', 'listing_view'],
        ['contact_seller', 'contact_seller'], ['chats_started', 'chat_started'],
        ['favorites', 'favorite_added'],
      ];
      const steps: Row[] = [];
      for (const [key, event] of stepDefs) {
        steps.push({ key, count: await count(ctx.db,
          'SELECT COUNT(*) n FROM analytics_events WHERE country_code = ? AND event_name = ? AND created_at >= ?',
          ctx.country, event, since) });
      }
      steps.push({ key: 'offers', count: await count(ctx.db,
        'SELECT COUNT(*) n FROM listing_offers WHERE country_code = ? AND created_at >= ?',
        ctx.country, since) });
      const baseCount = steps[0]!.count as number;
      steps.forEach((step, i) => {
        step.pct_of_searches = pct1(step.count as number, baseCount);
        if (i) step.pct_of_previous = pct1(step.count as number, steps[i - 1]!.count as number);
      });
      return jsonNoStore({ ...native, country_code: ctx.country, days, steps });
    }
    const [byEvent, supportBy, buyBy, moderationBy, reportsBy, reportsTarget] =
      await Promise.all([
        groupCounts(ctx.db, 'SELECT event_name AS k, COUNT(*) n FROM analytics_events WHERE country_code = ? AND created_at >= ? GROUP BY event_name', ctx.country, since),
        groupCounts(ctx.db, 'SELECT status AS k, COUNT(*) n FROM support_tickets WHERE country_code = ? GROUP BY status', ctx.country),
        groupCounts(ctx.db, 'SELECT status AS k, COUNT(*) n FROM buy_requests WHERE country_code = ? GROUP BY status', ctx.country),
        // Workers listing status -> backend moderation vocabulary.
        groupCounts(ctx.db, "SELECT CASE WHEN status = 'pending_review' THEN 'pending' WHEN status = 'rejected' THEN 'rejected' ELSE 'approved' END AS k, COUNT(*) n FROM listings WHERE country_code = ? AND deleted_at IS NULL GROUP BY k", ctx.country),
        groupCounts(ctx.db, 'SELECT status AS k, COUNT(*) n FROM reports WHERE country_code = ? GROUP BY status', ctx.country),
        groupCounts(ctx.db, "SELECT target_type AS k, COUNT(*) n FROM reports WHERE country_code = ? AND status = 'open' GROUP BY target_type", ctx.country),
      ]);
    const { results: dailyRows } = await ctx.db.prepare(
      "SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') AS date, COUNT(*) AS events " +
      'FROM analytics_events WHERE country_code = ? AND created_at >= ? GROUP BY date ORDER BY date ASC LIMIT 200',
    ).bind(ctx.country, since).all<Row>();
    const [msgTotal, msgPeriod, convTotal, notifSent, notifRead,
      approvals, rejections, pendingQ, openQReports, newUsers, verified,
      openReports] = await Promise.all([
      count(ctx.db, 'SELECT COUNT(*) n FROM messages WHERE country_code = ?', ctx.country),
      count(ctx.db, 'SELECT COUNT(*) n FROM messages WHERE country_code = ? AND created_at >= ?', ctx.country, since),
      count(ctx.db, 'SELECT COUNT(*) n FROM conversations WHERE country_code = ?', ctx.country),
      count(ctx.db, 'SELECT COUNT(*) n FROM notifications WHERE country_code = ?', ctx.country),
      count(ctx.db, 'SELECT COUNT(*) n FROM notifications WHERE country_code = ? AND read_at IS NOT NULL', ctx.country),
      count(ctx.db, "SELECT COUNT(*) n FROM audit_log WHERE country_code = ? AND action = 'admin.listings.approve' AND created_at >= ?", ctx.country, since),
      count(ctx.db, "SELECT COUNT(*) n FROM audit_log WHERE country_code = ? AND action = 'admin.listings.reject' AND created_at >= ?", ctx.country, since),
      count(ctx.db, "SELECT COUNT(*) n FROM listing_questions WHERE country_code = ? AND moderation_state = 'pending'", ctx.country),
      count(ctx.db, "SELECT COUNT(*) n FROM reports WHERE country_code = ? AND status = 'open' AND target_type IN ('question','listing_question','listing_question_answer')", ctx.country),
      count(ctx.db, 'SELECT COUNT(*) n FROM users WHERE country_code = ? AND created_at >= ?', ctx.country, since),
      count(ctx.db, 'SELECT COUNT(*) n FROM users WHERE country_code = ? AND identity_verified_at IS NOT NULL AND deleted_at IS NULL', ctx.country),
      count(ctx.db, "SELECT COUNT(*) n FROM reports WHERE country_code = ? AND status = 'open'", ctx.country),
    ]);
    return jsonNoStore({
      ...native, country_code: ctx.country, days,
      activity: {
        by_event: byEvent,
        daily: safeRows(dailyRows).filter((r) => boundedStr(r.date, 10)),
        total_events: sumCounts(byEvent),
      },
      messaging: {
        messages_total: msgTotal, messages_in_period: msgPeriod,
        conversations_total: convTotal,
      },
      support: { by_status: supportBy, total: sumCounts(supportBy) },
      buy_requests: { by_status: buyBy, total: sumCounts(buyBy) },
      notifications: {
        sent: notifSent, read: notifRead,
        read_rate: notifSent ? Math.round((notifRead / notifSent) * 1000) / 10 : 0.0,
      },
      moderation: {
        by_status: moderationBy,
        approvals_in_period: approvals, rejections_in_period: rejections,
      },
      public_replies: {
        pending_questions: pendingQ,
        // Workers has no pending-answer moderation queue (answers
        // publish directly), so the real queue depth is 0.
        pending_answers: 0,
        open_reports: openQReports,
      },
      reports: { open: openReports, by_status: reportsBy, by_target_type: reportsTarget },
      users: { new_in_period: newUsers, verified },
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
    const out: Row = { country: ctx.country, days, top_searches: safeRows(top) };
    if (sub === 'search') {
      // Backend admin_search_report parity: all-time search_terms
      // counters (count/zero_count/hit_count), real aggregate totals,
      // top/zero term lists from the top-500-by-count sample with the
      // backend scope labels. Country-scoped (backend country optional);
      // the native days/top_searches keys above stay as they were.
      const agg: unknown = await ctx.db.prepare(
        'SELECT COALESCE(SUM(count), 0) AS total, ' +
        'COALESCE(SUM(zero_count), 0) AS zero, ' +
        'COALESCE(SUM(hit_count), 0) AS hit, COUNT(*) AS distinct_terms ' +
        'FROM search_terms WHERE country_code = ?',
      ).bind(ctx.country).first();
      if (!isPlainObj(agg)) return internalError();
      const aggInt = (v: unknown): number =>
        typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
      const { results: sample } = await ctx.db.prepare(
        'SELECT q, count, zero_count FROM search_terms ' +
        'WHERE country_code = ? ORDER BY count DESC, q_norm ASC LIMIT 500',
      ).bind(ctx.country).all<Row>();
      const sampleRows = safeRows(sample).filter((r) =>
        boundedStr(r.q, 200) && r.q.length > 0);
      const totalSearches = aggInt(agg.total);
      const zeroTotal = aggInt(agg.zero);
      const hitTotal = aggInt(agg.hit);
      const distinctTerms = aggInt(agg.distinct_terms);
      const reported = zeroTotal + hitTotal;
      out.total_searches = totalSearches;
      out.distinct_terms = distinctTerms;
      out.sampled_terms = sampleRows.length;
      out.sample_limit = 500;
      out.sample_truncated = distinctTerms > sampleRows.length;
      out.top_terms_scope = 'top_500_by_count_sample';
      out.zero_terms_scope = 'top_500_by_count_sample';
      out.zero_result_searches = zeroTotal;
      out.zero_share_pct = reported
        ? Math.round((1000 * zeroTotal) / reported) / 10 : null;
      out.top_terms = sampleRows.slice(0, 20)
        .map((r) => ({ q: r.q, count: aggInt(r.count) }));
      out.zero_terms = sampleRows
        .filter((r) => aggInt(r.zero_count) > 0)
        .sort((a, b) => aggInt(b.zero_count) - aggInt(a.zero_count))
        .slice(0, 20)
        .map((r) => ({ q: r.q, zero_count: aggInt(r.zero_count),
          count: aggInt(r.count) }));
    }
    if (sub === 'keyword-evidence') {
      const { results: words } = await ctx.db.prepare(
        'SELECT word, word_norm FROM banned_words WHERE country_code = ? LIMIT 100',
      ).bind(ctx.country).all<Row>();
      const hits: Row[] = [];
      for (const w of safeRows(words)) {
        if (!boundedStr(w.word, 80) || !boundedStr(w.word_norm, 80) ||
            w.word_norm.length === 0) continue;
        const pattern = `%${escapeLike(w.word_norm)}%`;
        const n = await count(ctx.db,
          "SELECT COUNT(*) n FROM listings WHERE country_code = ? AND deleted_at IS NULL AND (title_norm LIKE ? ESCAPE '\\' OR desc_norm LIKE ? ESCAPE '\\')",
          ctx.country, pattern, pattern);
        hits.push({ word: w.word, listing_hits: n });
      }
      out.banned_word_hits = hits;
      // Backend admin_keyword_evidence_report parity (server.py
      // 28145, keywords.internal_search_evidence_rows): top
      // search_terms as unmapped candidate evidence rows beside the
      // native banned-word hits. limit 1..500 (default 100),
      // min_count 1..1000000 (default 1); invalid -> 400 (backend
      // 422). Country-scoped (backend country optional); the native
      // days validation above still applies. D1 q_norm is already the
      // normalized per-country key, so no spelling-variant grouping
      // is needed. PII-shaped queries (email/URL/phone-shaped digit
      // groups, keywords.looks_like_pii) are dropped even though
      // recording already filters them. distinct_terms is the
      // returned page size with the backend scope label;
      // sample_truncated is docs >= limit, as the backend computes.
      const rawLimit = decimalParam(url, 'limit');
      if (rawLimit === 'invalid' || (rawLimit !== null &&
          (rawLimit < 1 || rawLimit > 500))) return bad('limit_invalid');
      const limit = rawLimit ?? 100;
      const rawMin = decimalParam(url, 'min_count');
      if (rawMin === 'invalid' || (rawMin !== null &&
          (rawMin < 1 || rawMin > 1_000_000))) return bad('min_count_invalid');
      const minCount = rawMin ?? 1;
      const looksPii = (q: string): boolean => {
        if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(q)) return true;
        if (/https?:\/\/|www\./i.test(q)) return true;
        const digits = q
          .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x660))
          .replace(/[\u06f0-\u06f9]/g, (ch) => String(ch.charCodeAt(0) - 0x6f0));
        for (const seq of digits.match(/\+?\d[\d\s-]*\d|\d+/g) ?? []) {
          const groups = seq.match(/\d+/g) ?? [];
          const totalDigits = groups.reduce((a, g) => a + g.length, 0);
          if (groups.some((g) => g.length >= 7)) return true;
          if (totalDigits >= 10 && groups.length <= 4 &&
              groups.every((g) => g.length <= 4)) return true;
        }
        return false;
      };
      const { results: docs } = await ctx.db.prepare(
        'SELECT q, count, zero_count, hit_count, last_seen_at FROM search_terms ' +
        'WHERE country_code = ? AND count >= ? ORDER BY count DESC, q_norm ASC LIMIT ?',
      ).bind(ctx.country, minCount, limit).all<Row>();
      const docRows = safeRows(docs);
      const aggInt = (v: unknown): number =>
        typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
          ? Math.min(v, 1_000_000_000) : 0;
      const terms = docRows
        .filter((r) => boundedStr(r.q, 200) && r.q.trim().length > 0 &&
          !looksPii(r.q))
        .map((r) => {
          const seen = typeof r.last_seen_at === 'number' &&
            Number.isSafeInteger(r.last_seen_at) && r.last_seen_at > 0
            ? new Date(r.last_seen_at).toISOString().replace('Z', '+00:00')
            : null;
          const termCount = aggInt(r.count);
          return {
            keyword_ar: (r.q as string).trim(), keyword_en: null,
            country: ctx.country, category_key: null,
            subcategory_key: null, city: null, intent: 'transactional',
            evidence_class: 'internal-search',
            evidence_source: `search_terms:count=${termCount}`,
            evidence_date: seen ? seen.slice(0, 10) : null,
            target_page: null, status: 'candidate', dialect_of: null,
            page_type: null, dialect: null, count: termCount,
            zero_count: aggInt(r.zero_count), hit_count: aggInt(r.hit_count),
            last_seen: seen, needs_mapping: true,
          };
        })
        .filter((t) => t.count >= minCount)
        .slice(0, limit);
      out.evidence_class = 'internal-search';
      out.country_code = ctx.country;
      out.terms = terms;
      out.distinct_terms = terms.length;
      out.distinct_terms_scope = 'returned_page';
      out.limit = limit;
      out.sample_truncated = docRows.length >= limit;
    }
    return jsonNoStore(out);
  }
  if (sub === 'listing-quality') {
    const active = "country_code = ? AND status = 'active' AND deleted_at IS NULL";
    const [total, noDesc, noPrice, noPhoto, noImages, noPriceAll,
      neverViewed, withVideo, stale] = await Promise.all([
      count(ctx.db, `SELECT COUNT(*) n FROM listings WHERE ${active}`, ctx.country),
      count(ctx.db, `SELECT COUNT(*) n FROM listings WHERE ${active} AND length(trim(description)) < 20`, ctx.country),
      count(ctx.db, `SELECT COUNT(*) n FROM listings WHERE ${active} AND price_minor IS NULL AND price_type = 'fixed'`, ctx.country),
      count(ctx.db, "SELECT COUNT(*) n FROM listings l WHERE l.country_code = ? AND l.status = 'active' AND l.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM media_assets m WHERE m.listing_id = l.id AND m.deleted_at IS NULL)", ctx.country),
      // Backend admin_listing_quality_report parity keys.
      count(ctx.db, "SELECT COUNT(*) n FROM listings l WHERE l.country_code = ? AND l.status = 'active' AND l.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM media_assets m WHERE m.listing_id = l.id AND m.kind = 'image' AND m.deleted_at IS NULL)", ctx.country),
      count(ctx.db, `SELECT COUNT(*) n FROM listings WHERE ${active} AND (price_minor IS NULL OR price_minor <= 0)`, ctx.country),
      count(ctx.db, `SELECT COUNT(*) n FROM listings WHERE ${active} AND view_count <= 0`, ctx.country),
      count(ctx.db, "SELECT COUNT(*) n FROM listings l WHERE l.country_code = ? AND l.status = 'active' AND l.deleted_at IS NULL AND EXISTS (SELECT 1 FROM media_assets m WHERE m.listing_id = l.id AND m.kind = 'video' AND m.deleted_at IS NULL)", ctx.country),
      count(ctx.db, `SELECT COUNT(*) n FROM listings WHERE ${active} AND created_at < ? AND view_count < 5`, ctx.country, Date.now() - 60 * DAY),
    ]);
    const { results: sample } = await ctx.db.prepare(
      "SELECT id, title, status, created_at FROM listings WHERE country_code = ? AND status = 'active' AND deleted_at IS NULL " +
      'AND (length(trim(description)) < 20 OR (price_minor IS NULL AND price_type = \'fixed\')) ORDER BY created_at DESC LIMIT 50',
    ).bind(ctx.country).all<Row>();
    // avg_images over the newest-1000 active sample (backend scope).
    const { results: imgSample } = await ctx.db.prepare(
      'SELECT (SELECT COUNT(*) FROM media_assets m WHERE m.listing_id = l.id ' +
      "AND m.kind = 'image' AND m.deleted_at IS NULL) AS c FROM listings l " +
      "WHERE l.country_code = ? AND l.status = 'active' AND l.deleted_at IS NULL " +
      'ORDER BY l.created_at DESC LIMIT 1000',
    ).bind(ctx.country).all<Row>();
    const imgCounts = safeRows(imgSample)
      .map((r) => r.c)
      .filter((c): c is number => typeof c === 'number' && Number.isSafeInteger(c) && c >= 0);
    return jsonNoStore({
      country: ctx.country, active_total: total, short_description: noDesc,
      missing_price: noPrice, missing_photo: noPhoto, sample: safeRows(sample),
      country_code: ctx.country, active_listings: total,
      no_images: noImages, no_images_pct: pct1(noImages, total),
      no_price: noPriceAll, no_price_pct: pct1(noPriceAll, total),
      never_viewed: neverViewed, never_viewed_pct: pct1(neverViewed, total),
      with_video: withVideo, with_video_pct: pct1(withVideo, total),
      stale_60d_low_views: stale, stale_pct: pct1(stale, total),
      avg_images: imgCounts.length
        ? Math.round((imgCounts.reduce((a, c) => a + c, 0) / imgCounts.length) * 100) / 100
        : null,
      avg_images_sample_size: imgCounts.length,
      avg_images_sample_truncated: total > imgCounts.length,
      avg_images_scope: 'newest_1000_sample',
    });
  }
  return notFoundRow();
}

// ---------------------------------------------------------------------------
// Fraud / appeals / trace / disputes
// ---------------------------------------------------------------------------
async function fraudAlerts(ctx: Ctx, url: URL): Promise<Response> {
  const page = paging(url);
  if ('error' in page) return page.error;
  const rawMinScore = decimalParam(url, 'min_score');
  if (rawMinScore === 'invalid' ||
      (rawMinScore !== null && rawMinScore > 100)) {
    return bad('min_score_invalid');
  }
  const minScore = rawMinScore ? Math.max(1, rawMinScore) : 25;
  const { results: stored } = await ctx.db.prepare(
    'SELECT id, country_code, user_id, kind, severity, score, status, created_at FROM fraud_alerts ' +
    'WHERE country_code = ? AND score >= ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
  ).bind(ctx.country, minScore, page.limit, page.offset).all<Row>();
  const total = await count(ctx.db,
    'SELECT COUNT(*) n FROM fraud_alerts WHERE country_code = ? AND score >= ?',
    ctx.country, minScore);
  // Derived signals (advisory only — a human decides; nothing auto-bans).
  const { results: derived } = await ctx.db.prepare(
    "SELECT target_id AS user_id, COUNT(*) AS open_reports FROM reports " +
    "WHERE country_code = ? AND target_type = 'user' AND status IN ('open','reviewing') " +
    'GROUP BY target_id HAVING COUNT(*) >= 3 ORDER BY open_reports DESC LIMIT 50',
  ).bind(ctx.country).all<Row>();
  return jsonNoStore({
    country: ctx.country, country_code: ctx.country,
    limit: page.limit, offset: page.offset, skip: page.offset,
    total, min_score: minScore,
    has_more: page.offset + stored.length < total,
    items: safeRows(stored, ctx.country).map((r) => ({ ...r, source: 'stored' })),
    derived_signals: safeRows(derived).filter((r) =>
      cleanId(r.user_id) !== null && typeof r.open_reports === 'number')
      .map((r) => ({
      user_id: r.user_id, kind: 'repeated_reports', open_reports: r.open_reports,
      source: 'derived', auto_action: 'none',
    })),
  });
}

async function appealsList(ctx: Ctx, url: URL, kind: string): Promise<Response> {
  const page = paging(url);
  if ('error' in page) return page.error;
  const rawStatus = url.searchParams.get('status');
  // Panel vocabularies: listing denied/superseded, seriousness
  // accepted/all, '' = all. Canonical DB: pending/approved/rejected
  // (seriousness_appeals: pending/accepted/rejected).
  let status: string | null = null;
  if (rawStatus) {
    if (rawStatus === 'all') status = null;
    else if (rawStatus === 'denied') status = 'rejected';
    else if (rawStatus === 'superseded') status = 'superseded';
    else if (['pending', 'approved', 'rejected', 'accepted'].includes(rawStatus)) {
      status = rawStatus;
    } else return bad('status_invalid');
  }
  if (kind === 'seriousness') {
    // Creation writes seriousness_appeals (gap-routes); the queue
    // must read that same table or it is empty forever. Legacy
    // seriousness rows in admin_appeals stay visible too (the
    // decide path already falls through to them), status mapped
    // approved -> accepted, event_key honestly null.
    const binds: unknown[] = [ctx.country];
    let sql = 'SELECT id, country_code, user_id, event_key, reason, status, ' +
      'decision_note, decided_by, decided_at, created_at ' +
      'FROM seriousness_appeals WHERE country_code = ?';
    let legacy = 'SELECT id, country_code, user_id, NULL AS event_key, ' +
      'reason, CASE status WHEN \'approved\' THEN \'accepted\' ' +
      'ELSE status END AS status, decision_reason AS decision_note, ' +
      'decided_by, decided_at, created_at FROM admin_appeals ' +
      "WHERE country_code = ? AND kind = 'seriousness'";
    if (status) {
      const canonical = status === 'approved' ? 'accepted' : status;
      const legacyStatus = status === 'accepted' ? 'approved' : status;
      sql += ' AND status = ?';
      binds.push(canonical);
      legacy += ' AND status = ?';
      binds.push(ctx.country, legacyStatus);
    } else {
      binds.push(ctx.country);
    }
    sql = `${sql} UNION ALL ${legacy}`;
    const total = await count(ctx.db,
      `SELECT COUNT(*) n FROM (${sql})`, ...binds);
    sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
    const { results } = await ctx.db.prepare(sql)
      .bind(...binds, page.limit, page.offset).all<Row>();
    return jsonNoStore({
      items: safeRows(results, ctx.country).map((r) => ({
        ...r, kind: 'seriousness',
      })),
      country: ctx.country, country_code: ctx.country,
      limit: page.limit, offset: page.offset, skip: page.offset, total,
      has_more: page.offset + results.length < total,
    });
  }
  const binds: unknown[] = [ctx.country, kind];
  let sql = 'SELECT a.id, a.country_code, a.kind, a.user_id, a.listing_id, ' +
    'a.status, a.reason, a.decision_reason, a.decided_by, a.decided_at, ' +
    'a.created_at, l.title AS listing_title, l.moderation_reason AS listing_moderation_reason ' +
    'FROM admin_appeals a LEFT JOIN listings l ON l.id = a.listing_id ' +
    'AND l.country_code = a.country_code ' +
    'WHERE a.country_code = ? AND a.kind = ?';
  if (status === 'superseded') {
    sql += " AND a.status = 'superseded'";
  } else if (status) {
    sql += ' AND a.status = ?';
    binds.push(status === 'accepted' ? 'approved' : status);
  }
  const total = await count(ctx.db,
    `SELECT COUNT(*) n FROM (${sql})`, ...binds);
  sql += ' ORDER BY a.created_at DESC LIMIT ? OFFSET ?';
  const { results } = await ctx.db.prepare(sql)
    .bind(...binds, page.limit, page.offset).all<Row>();
  const items = safeRows(results, ctx.country).map((r) => {
    const { listing_title, listing_moderation_reason, ...rest } = r;
    const modReason = typeof listing_moderation_reason === 'string'
      ? listing_moderation_reason : null;
    const codeMatch = modReason?.match(/^([a-z_]{3,40}):\s/);
    return {
      ...rest,
      message: r.reason,
      decision_note: r.decision_reason,
      panel_status: r.status === 'rejected' ? 'denied' : r.status,
      listing: r.listing_id ? {
        title: typeof listing_title === 'string' ? listing_title : '',
        images: [], country_code: r.country_code,
        rejection_reason_code: codeMatch ? codeMatch[1] : null,
        rejection_reason_note: modReason,
      } : null,
    };
  });
  return jsonNoStore({
    items, country: ctx.country,
    country_code: ctx.country, limit: page.limit, offset: page.offset,
    skip: page.offset, total,
    has_more: page.offset + results.length < total,
  });
}

async function appealDecide(
  ctx: Ctx, request: Request, url: URL, appealId: string, kind: string,
): Promise<Response> {
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const countryError = bodyCountryError(ctx, url, body);
  if (countryError) return countryError;
  // Panel decisions: approve/deny (listing), approved/rejected
  // (fraud), accepted/rejected (seriousness). All map canonical.
  const decision = typeof body.decision === 'string' ? body.decision
    : typeof body.status === 'string' ? body.status : '';
  const status = ['approve', 'approved', 'accept', 'accepted'].includes(decision)
    ? 'approved'
    : ['deny', 'denied', 'reject', 'rejected'].includes(decision)
      ? 'rejected' : null;
  if (!status) return bad('decision_invalid');
  // Reason arrives as reason (fraud), note (listing/seriousness), or
  // reason_code (listing deny). Any one satisfies the audit reason;
  // approve with no note at all is a valid panel action.
  const reasonCode = str(body.reason_code, 64);
  if (body.reason_code !== undefined && body.reason_code !== null &&
      body.reason_code !== '' && reasonCode === null) {
    return bad('reason_code_invalid');
  }
  const note = str(body.note, 500) ?? str(body.decision_note, 500);
  const reason = str(body.reason, 500) ?? note ?? reasonCode ??
    `admin.${kind}_appeals.${status}`;
  const decisionReason = note ?? str(body.reason, 500) ?? reasonCode;
  const now = Date.now();

  if (kind === 'seriousness') {
    const row: unknown = await ctx.db.prepare(
      'SELECT id, country_code, user_id, event_key, status ' +
      'FROM seriousness_appeals WHERE id = ?',
    ).bind(appealId).first();
    if (isPlainObj(row) && row.id === appealId &&
        row.country_code === ctx.country && cleanId(row.user_id) !== null) {
      if (row.status !== 'pending') {
        return errorJson(409, 'already_decided', 'already_decided',
          { status: row.status });
      }
      const next = status === 'approved' ? 'accepted' : 'rejected';
      const res = await ctx.db.prepare(
        'UPDATE seriousness_appeals SET status = ?, decision_note = ?, ' +
        "decided_by = ?, decided_at = ?, updated_at = ? " +
        "WHERE id = ? AND country_code = ? AND status = 'pending'",
      ).bind(next, decisionReason, ctx.actor.user.id, now, now,
        appealId, ctx.country).run();
      if (changesOf(res) === 0) {
        return errorJson(409, 'already_decided', 'already_decided');
      }
      // Side effect: 'accepted' excludes event_key from the user's
      // seriousness score (gap-routes seriousnessFor reads this row).
      await audit(ctx, 'admin.seriousness_appeals.decide',
        'seriousness_appeal', appealId, reason,
        { status: next, event_key: row.event_key, reason_code: reasonCode });
      await notifyDecision(ctx, {
        userId: row.user_id,
        kind: status === 'approved' ? 'appeal_approved' : 'appeal_rejected',
        params: {
          appeal_id: appealId, appeal_kind: 'seriousness',
          event_key: row.event_key, decision: next, note: decisionReason,
        },
        deepLink: '/profile',
        dedupeKey: `appeal_decision:${appealId}:${next}`,
      });
      return jsonNoStore({
        id: appealId, kind, status: next, decision: next,
        event_key: row.event_key,
      });
    }
    // Fall through to admin_appeals for legacy seriousness rows.
  }

  const appeal: unknown = await ctx.db.prepare(
    'SELECT id, country_code, kind, user_id, listing_id, status FROM admin_appeals WHERE id = ?',
  ).bind(appealId).first();
  if (!isPlainObj(appeal) || appeal.id !== appealId ||
      appeal.country_code !== ctx.country || appeal.kind !== kind ||
      cleanId(appeal.user_id) === null ||
      !(appeal.listing_id === null || appeal.listing_id === undefined ||
        cleanId(appeal.listing_id) !== null) ||
      !boundedStr(appeal.status, 32)) {
    // Fraud panel decide also carries chat-block appeals (trace
    // appeals are block events): route those to the chat decider.
    if (kind === 'fraud') {
      return chatAppealDecide(ctx, appealId, status, reason, body);
    }
    return notFoundRow('appeal_not_found');
  }
  if (appeal.status !== 'pending') {
    return errorJson(409, 'already_decided', 'already_decided', { status: appeal.status });
  }
  const res = await ctx.db.prepare(
    "UPDATE admin_appeals SET status = ?, decision_reason = ?, decided_by = ?, decided_at = ?, updated_at = ? " +
    "WHERE id = ? AND country_code = ? AND status = 'pending'",
  ).bind(status, decisionReason, ctx.actor.user.id, now, now, appealId, ctx.country).run();
  if (changesOf(res) === 0) return errorJson(409, 'already_decided', 'already_decided');
  try {
    await ctx.db.prepare(
      'UPDATE admin_appeals SET decision_code = ? WHERE id = ? AND country_code = ?',
    ).bind(reasonCode, appealId, ctx.country).run();
  } catch { /* pre-0051: code is in decision_reason/audit */ }
  let sideEffect: string | null = null;
  if (kind === 'listing') {
    // Mirror the decision into the trust group's listing_appeals row.
    await ctx.db.prepare(
      'UPDATE listing_appeals SET status = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ? AND country_code = ?',
    ).bind(status, ctx.actor.user.id, now, now, appealId, ctx.country).run().catch(() => undefined);
  }
  // Human-only side effects, each explicit in the request:
  if (status === 'approved' && kind === 'listing' && appeal.listing_id) {
    const up = await ctx.db.prepare(
      "UPDATE listings SET status = 'pending_review', deleted_at = NULL, version = version + 1, updated_at = ? " +
      "WHERE id = ? AND country_code = ? AND status IN ('rejected','hidden','deleted')",
    ).bind(now, appeal.listing_id, ctx.country).run();
    sideEffect = changesOf(up) > 0 ? 'listing_pending_review' : 'listing_unchanged';
  }
  if (status === 'approved' && kind === 'fraud' && body.lift_ban === true) {
    const up = await ctx.db.prepare(
      "UPDATE users SET status = 'active', banned_reason = NULL, banned_at = NULL, banned_by = NULL, updated_at = ? " +
      "WHERE id = ? AND country_code = ? AND status = 'banned'",
    ).bind(now, appeal.user_id, ctx.country).run();
    sideEffect = changesOf(up) > 0 ? 'ban_lifted' : 'ban_unchanged';
  }
  await audit(ctx, `admin.${kind}_appeals.decide`, 'admin_appeal', appealId,
    reason, { status, reason_code: reasonCode, note, side_effect: sideEffect });
  await notifyDecision(ctx, {
    userId: appeal.user_id,
    kind: status === 'approved' ? 'appeal_approved' : 'appeal_rejected',
    params: {
      appeal_id: appealId, appeal_kind: kind, decision: status,
      reason_code: reasonCode, note: decisionReason,
      ...(appeal.listing_id ? { listing_id: appeal.listing_id } : {}),
    },
    deepLink: appeal.listing_id ? '/my-listings' : '/profile',
    dedupeKey: `appeal_decision:${appealId}:${status}`,
  });
  return jsonNoStore({
    id: appealId, kind, status,
    panel_status: status === 'rejected' ? 'denied' : status,
    reason_code: reasonCode, side_effect: sideEffect,
  });
}

// --- Chat-block appeals (admin queue + decide + allowlist) -------------------
// Approving grants re-sending the exact same text (unified strip+trim SHA-256 hash)
// once within 7 days; any different text stays blocked. Rejecting
// grants nothing. The user is notified either way; every decide is
// audited with actor + reason + country.
const CHAT_ALLOWLIST_MAX_USES = 1;
const CHAT_ALLOWLIST_TTL_MS = 7 * DAY;

async function chatAppealsList(ctx: Ctx, url: URL): Promise<Response> {
  const page = paging(url);
  if ('error' in page) return page.error;
  const rawStatus = url.searchParams.get('status') ?? 'pending';
  const statusMap: Record<string, string | null> = {
    pending: 'pending', open: 'pending', approved: 'approved',
    rejected: 'rejected', denied: 'rejected', all: null, '': null,
  };
  if (!(rawStatus in statusMap)) return bad('status_invalid');
  const status = statusMap[rawStatus];
  const binds: unknown[] = [ctx.country];
  let sql = 'SELECT id, country_code, sender_id, receiver_id, conversation_id, ' +
    'codes_json, text_hash, appeal_status, appeal_note, appealed_at, created_at ' +
    'FROM chat_block_events WHERE country_code = ?';
  if (status) { sql += ' AND appeal_status = ?'; binds.push(status); }
  else sql += " AND appeal_status <> 'none'";
  const total = await count(ctx.db,
    `SELECT COUNT(*) n FROM (${sql})`, ...binds);
  sql += ' ORDER BY appealed_at DESC, created_at DESC LIMIT ? OFFSET ?';
  const { results } = await ctx.db.prepare(sql)
    .bind(...binds, page.limit, page.offset).all<Row>();
  const items = safeRows(results, ctx.country).map((r) => {
    let codes: string[] = [];
    try {
      const parsed: unknown = JSON.parse(String(r.codes_json ?? '[]'));
      if (Array.isArray(parsed)) {
        codes = parsed.filter((c): c is string =>
          typeof c === 'string' && /^[a-z_]{1,40}$/.test(c)).slice(0, 10);
      }
    } catch { codes = []; }
    const { codes_json, ...rest } = r;
    return {
      ...rest, codes, status: r.appeal_status,
      user_id: r.sender_id,
    };
  });
  return jsonNoStore({
    items, country: ctx.country, country_code: ctx.country,
    limit: page.limit, offset: page.offset, skip: page.offset, total,
    has_more: page.offset + results.length < total,
  });
}

async function chatAppealDecide(
  ctx: Ctx, appealId: string, status: 'approved' | 'rejected',
  reason: string, body: Row,
): Promise<Response> {
  const event: unknown = await ctx.db.prepare(
    'SELECT id, country_code, sender_id, receiver_id, codes_json, text_hash, ' +
    'appeal_status FROM chat_block_events WHERE id = ?',
  ).bind(appealId).first();
  if (!isPlainObj(event) || event.id !== appealId ||
      event.country_code !== ctx.country ||
      cleanId(event.sender_id) === null ||
      typeof event.text_hash !== 'string' ||
      !/^[0-9a-f]{64}$/.test(event.text_hash) ||
      !boundedStr(event.appeal_status, 32)) {
    return notFoundRow('appeal_not_found');
  }
  if (event.appeal_status !== 'pending') {
    return errorJson(409, 'already_decided', 'already_decided',
      { status: event.appeal_status });
  }
  const now = Date.now();
  const res = await ctx.db.prepare(
    "UPDATE chat_block_events SET appeal_status = ? " +
    "WHERE id = ? AND country_code = ? AND appeal_status = 'pending'",
  ).bind(status, appealId, ctx.country).run();
  if (changesOf(res) === 0) {
    return errorJson(409, 'already_decided', 'already_decided');
  }
  try {
    await ctx.db.prepare(
      'UPDATE chat_block_events SET appeal_decided_by = ?, ' +
      'appeal_decided_at = ?, appeal_decision_reason = ? ' +
      'WHERE id = ? AND country_code = ?',
    ).bind(ctx.actor.user.id, now, reason.slice(0, 500),
      appealId, ctx.country).run();
  } catch { /* pre-0051 stamps */ }
  let allowlist: Row | null = null;
  if (status === 'approved') {
    const expiresAt = now + CHAT_ALLOWLIST_TTL_MS;
    try {
      await ctx.db.prepare(
        'INSERT OR IGNORE INTO chat_block_allowlist (id, country_code, user_id, ' +
        'block_event_id, text_hash, max_uses, uses, created_at, expires_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)',
      ).bind(crypto.randomUUID(), ctx.country, event.sender_id, appealId,
        event.text_hash, CHAT_ALLOWLIST_MAX_USES, now, expiresAt).run();
      allowlist = {
        max_uses: CHAT_ALLOWLIST_MAX_USES, uses: 0,
        expires_at: new Date(expiresAt).toISOString(),
        scope: 'exact_text_only',
      };
    } catch {
      // No allowlist table (pre-0051): approval must not silently
      // promise a re-send that will still block. Roll the decision
      // back to pending so it can be decided after migration.
      await ctx.db.prepare(
        "UPDATE chat_block_events SET appeal_status = 'pending' " +
        'WHERE id = ? AND country_code = ?',
      ).bind(appealId, ctx.country).run().catch(() => undefined);
      return errorJson(503, 'allowlist_not_migrated', 'allowlist_not_migrated');
    }
  }
  await audit(ctx, 'admin.chat_appeals.decide', 'chat_block_event', appealId,
    reason, {
      status, sender_id: event.sender_id,
      allowlist_max_uses: status === 'approved' ? CHAT_ALLOWLIST_MAX_USES : 0,
    });
  await notifyDecision(ctx, {
    userId: event.sender_id,
    kind: status === 'approved' ? 'chat_appeal_approved' : 'chat_appeal_rejected',
    params: {
      appeal_id: appealId, block_event_id: appealId, decision: status,
      max_uses: status === 'approved' ? CHAT_ALLOWLIST_MAX_USES : 0,
      note: str(body.note, 500),
    },
    deepLink: '/chat',
    dedupeKey: `chat_appeal_decision:${appealId}:${status}`,
  });
  return jsonNoStore({
    id: appealId, kind: 'chat', status, allowlist,
  });
}

// --- Fraud account linkage -> human review (0073) ---------------------
// Workers port of backend fraud_linkage routes the panel calls:
// POST fraud/users/{uid}/links/enqueue, GET fraud/link-reviews,
// POST fraud/link-reviews/{id}/decide. Law (Python parity): a
// written reason (5-500) on every access, audit FIRST and
// fail-closed -- if the audit insert fails the route answers 503
// and nothing is read, queued or decided. Linkage/decide never
// ban, restrict or hide any account; confirming a link is
// evidence for a separate, existing admin action only.
function fraudReason(raw: unknown): string | null {
  const reason = str(raw, 500);
  return reason && reason.length >= 5 ? reason : null;
}
async function auditFailClosed(
  ctx: Ctx, action: string, targetType: string,
  targetId: string | null, reason: string, details: Row = {},
): Promise<Response | null> {
  try {
    await audit(ctx, action, targetType, targetId, reason, details);
    return null;
  } catch {
    return errorJson(503, 'audit_unavailable', 'audit_unavailable');
  }
}
const linkReviewsNotMigrated = (): Response =>
  errorJson(503, 'fraud_link_reviews_not_migrated',
    'fraud_link_reviews_not_migrated');

async function fraudLinksEnqueue(
  ctx: Ctx, request: Request, url: URL, uid: string,
): Promise<Response> {
  if (cleanId(uid) === null) return bad('user_id_invalid');
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const countryError = bodyCountryError(ctx, url, body);
  if (countryError) return countryError;
  const reason = fraudReason(body.reason);
  if (!reason) return bad('access_reason_required');
  const auditError = await auditFailClosed(ctx,
    'admin.fraud.links_enqueue', 'user', uid, reason);
  if (auditError) return auditError;
  const linkage = await linkAccounts(ctx.db, {
    country: ctx.country, userId: uid,
    hashKey: ctx.env.FRAUD_LINKAGE_HASH_KEY ?? null,
  });
  if (!linkage) return notFoundRow('user_not_found');
  try {
    const result = await enqueueLinkReviews(ctx.db, linkage, {
      country: ctx.country, createdBy: ctx.actor.user.id,
    });
    return jsonNoStore({
      ...result, linked_total: linkage.total,
      country_code: ctx.country,
    });
  } catch {
    return linkReviewsNotMigrated();
  }
}

async function fraudLinkReviewsList(
  ctx: Ctx, url: URL,
): Promise<Response> {
  const reason = fraudReason(
    url.searchParams.get('reason') ??
    url.searchParams.get('access_reason'));
  if (!reason) return bad('access_reason_required');
  const status = url.searchParams.get('status') ?? 'open';
  if (!['open', 'needs_more_info', 'confirmed_link', 'dismissed', 'all']
    .includes(status)) return bad('status_invalid');
  const page = paging(url);
  if ('error' in page) return page.error;
  const auditError = await auditFailClosed(ctx,
    'admin.fraud.link_reviews_view', 'fraud_link_review', status, reason);
  if (auditError) return auditError;
  try {
    return jsonNoStore(await listLinkReviews(ctx.db, {
      country: ctx.country, status, limit: page.limit,
    }));
  } catch {
    return linkReviewsNotMigrated();
  }
}

async function fraudLinkReviewDecide(
  ctx: Ctx, request: Request, url: URL, reviewId: string,
): Promise<Response> {
  if (cleanId(reviewId) === null) return bad('review_id_invalid');
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const countryError = bodyCountryError(ctx, url, body);
  if (countryError) return countryError;
  const decision = typeof body.decision === 'string' ? body.decision : '';
  if (!['confirmed_link', 'dismissed', 'needs_more_info']
    .includes(decision)) return bad('decision_invalid');
  const reason = fraudReason(body.reason);
  if (!reason) return bad('access_reason_required');
  const auditError = await auditFailClosed(ctx,
    'admin.fraud.link_review_decide', 'fraud_link_review', reviewId,
    reason, { decision });
  if (auditError) return auditError;
  try {
    const decided = await decideLinkReview(ctx.db, reviewId, {
      country: ctx.country, decision, reason,
      adminId: ctx.actor.user.id,
    });
    if (!decided) return notFoundRow('link_review_not_found');
    return jsonNoStore(decided);
  } catch {
    return linkReviewsNotMigrated();
  }
}

async function fraudTrace(ctx: Ctx, url: URL, uid: string): Promise<Response> {
  const accessReason = fraudReason(url.searchParams.get('access_reason') ?? url.searchParams.get('reason'));
  if (!accessReason) return bad('access_reason_required');
  const user = await loadScopedUser(ctx, uid);
  if (!user) return notFoundRow('user_not_found');
  // Audit before any trace data is gathered, fail-closed: a failed
  // audit insert answers 503 with no trace payload at all.
  const auditError = await auditFailClosed(ctx,
    'admin.fraud.trace', 'user', uid, accessReason);
  if (auditError) return auditError;
  // Metadata only: no email/phone, no message bodies, no bulk export.
  const [listings, reportsBy, reportsAgainst, blocksBy, blocksAgainst, sessions, alerts] =
    await Promise.all([
      count(ctx.db, 'SELECT COUNT(*) n FROM listings WHERE seller_id = ? AND country_code = ?', uid, ctx.country),
      count(ctx.db, 'SELECT COUNT(*) n FROM reports WHERE reporter_id = ? AND country_code = ?', uid, ctx.country),
      count(ctx.db, "SELECT COUNT(*) n FROM reports WHERE target_type = 'user' AND target_id = ? AND country_code = ?", uid, ctx.country),
      count(ctx.db, 'SELECT COUNT(*) n FROM blocks WHERE blocker_id = ? AND country_code = ?', uid, ctx.country),
      count(ctx.db, 'SELECT COUNT(*) n FROM blocks WHERE blocked_id = ? AND country_code = ?', uid, ctx.country),
      count(ctx.db, 'SELECT COUNT(*) n FROM sessions WHERE user_id = ? AND revoked_at IS NULL', uid),
      count(ctx.db, 'SELECT COUNT(*) n FROM fraud_alerts WHERE user_id = ? AND country_code = ?', uid, ctx.country),
    ]);
  const { results: recentAudit } = await ctx.db.prepare(
    'SELECT action, actor_kind, created_at FROM audit_log WHERE target_type = ? AND target_id = ? AND country_code = ? ORDER BY created_at DESC LIMIT 20',
  ).bind('user', uid, ctx.country).all<Row>();
  // Panel shape (FraudPanel normTrace): nested user/score/activity,
  // block_events, listings, chat_metadata, appeals. Appeals are the
  // user's pending chat-block appeals (status 'open' is what the
  // panel renders decide buttons for; decide routes to
  // chatAppealDecide via fraud/appeals/{id}/decide) plus pending
  // fraud appeals. Metadata only throughout.
  const alertRow: unknown = await ctx.db.prepare(
    'SELECT score, level, reasons_json FROM fraud_alerts WHERE user_id = ? ' +
    'AND country_code = ? ORDER BY last_seen_at DESC LIMIT 1',
  ).bind(uid, ctx.country).first();
  let breakdown: Row[] = [];
  let scoreValue = 0;
  let scoreLevel = 'low';
  if (isPlainObj(alertRow) && typeof alertRow.score === 'number') {
    scoreValue = alertRow.score;
    scoreLevel = boundedStr(alertRow.level, 32) ? alertRow.level : 'low';
    try {
      const parsed: unknown = JSON.parse(String(alertRow.reasons_json ?? '[]'));
      if (Array.isArray(parsed)) {
        breakdown = parsed.slice(0, 20).filter(isPlainObj).map((r) => ({
          label_ar: boundedStr(r.key, 120) ? r.key : '',
          value: boundedStr(r.detail, 200) ? r.detail : '',
          points: typeof r.points === 'number' ? r.points : 0,
        }));
      }
    } catch { breakdown = []; }
  }
  const { results: blockEvents } = await ctx.db.prepare(
    'SELECT id, codes_json, appeal_status, created_at FROM chat_block_events ' +
    'WHERE sender_id = ? AND country_code = ? ORDER BY created_at DESC LIMIT 50',
  ).bind(uid, ctx.country).all<Row>();
  const parseCodes = (raw: unknown): string[] => {
    try {
      const parsed: unknown = JSON.parse(String(raw ?? '[]'));
      return Array.isArray(parsed)
        ? parsed.filter((c): c is string =>
          typeof c === 'string' && /^[a-z_]{1,40}$/.test(c)).slice(0, 10)
        : [];
    } catch { return []; }
  };
  const blockList = safeRows(blockEvents).map((r) => ({
    id: r.id, codes: parseCodes(r.codes_json),
    appeal_status: r.appeal_status, created_at: r.created_at,
  }));
  const { results: listingRows } = await ctx.db.prepare(
    'SELECT id, title, status FROM listings WHERE seller_id = ? ' +
    'AND country_code = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 10',
  ).bind(uid, ctx.country).all<Row>();
  const messagesSent = await count(ctx.db,
    'SELECT COUNT(*) n FROM messages WHERE sender_id = ? AND country_code = ?',
    uid, ctx.country);
  const chatAppeals = blockList
    .filter((b) => b.appeal_status === 'pending')
    .map((b) => ({ id: b.id, status: 'open', codes: b.codes, kind: 'chat' }));
  const { results: fraudAppealRows } = await ctx.db.prepare(
    "SELECT id, status FROM admin_appeals WHERE user_id = ? AND country_code = ? " +
    "AND kind = 'fraud' AND status = 'pending' ORDER BY created_at DESC LIMIT 20",
  ).bind(uid, ctx.country).all<Row>();
  const fraudAppeals = safeRows(fraudAppealRows).map((r) => ({
    id: r.id, status: 'open', codes: [], kind: 'fraud',
  }));
  // Linked accounts (fraud-linkage.mjs): the panel's enqueue button
  // renders only when this is non-empty, so trace is the read
  // surface for linkage. A linkage failure is named, never a
  // fabricated empty result presented as "no links".
  let linkedAccounts: Row;
  try {
    linkedAccounts = await linkAccounts(ctx.db, {
      country: ctx.country, userId: uid,
      hashKey: ctx.env.FRAUD_LINKAGE_HASH_KEY ?? null,
    }) ?? { items: [], total: 0, unavailable: true };
  } catch {
    linkedAccounts = { items: [], total: 0, unavailable: true };
  }
  return jsonNoStore({
    user_id: uid, country: ctx.country, role: user.role, status: user.status,
    created_at: user.created_at, last_seen_at: user.last_seen_at,
    listings, reports_by: reportsBy, reports_against: reportsAgainst,
    blocks_by: blocksBy, blocks_against: blocksAgainst,
    active_sessions: sessions, fraud_alerts: alerts,
    recent_admin_actions: safeRows(recentAudit),
    user: {
      id: uid,
      name: boundedStr(user.display_name, 200) ? user.display_name : '',
    },
    score: { score: scoreValue, level: scoreLevel, breakdown },
    activity: { listings_total: listings, messages_sent: messagesSent },
    block_events: blockList,
    chat_metadata: [],
    appeals: [...chatAppeals, ...fraudAppeals],
    linked_accounts: linkedAccounts,
    listings_detail: safeRows(listingRows).map((r) => ({
      id: r.id, title: r.title, status: r.status,
      moderation: r.status === 'pending_review' ? 'pending'
        : r.status === 'rejected' ? 'rejected' : 'approved',
      country_code: ctx.country,
    })),
  });
}

async function integrityFindings(db: D1Database, country: string, now: number): Promise<Row> {
  const [expiredActive, legacyBoostMarkers, deletedSellerActive, counterDrift, oldOpenReports] =
    await Promise.all([
      count(db, "SELECT COUNT(*) n FROM listings WHERE country_code = ? AND status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?", country, now),
      count(db, 'SELECT COUNT(*) n FROM listings WHERE country_code = ? AND (showcase_until IS NOT NULL OR (boosted_until IS NOT NULL AND (boost_kind IS NULL OR boosted_until <= ?)) OR (boost_rank <> 0 AND (boosted_until IS NULL OR boosted_until <= ?)))', country, now, now),
      count(db, "SELECT COUNT(*) n FROM listings l JOIN users u ON u.id = l.seller_id WHERE l.country_code = ? AND l.status = 'active' AND (u.deleted_at IS NOT NULL OR u.status != 'active')", country),
      count(db, 'SELECT COUNT(*) n FROM listings l WHERE l.country_code = ? AND l.deleted_at IS NULL AND (' +
        'l.favorite_count != (SELECT COUNT(*) FROM favorites f WHERE f.listing_id = l.id) OR ' +
        "l.comment_count != (SELECT COUNT(*) FROM listing_comments c WHERE c.listing_id = l.id AND c.status = 'visible' AND c.deleted_at IS NULL))", country),
      count(db, "SELECT COUNT(*) n FROM reports WHERE country_code = ? AND status = 'open' AND created_at < ?", country, now - 30 * DAY),
    ]);
  return {
    expired_active_listings: expiredActive,
    legacy_boost_markers: legacyBoostMarkers,
    active_listings_of_inactive_sellers: deletedSellerActive,
    counter_drift_listings: counterDrift,
    open_reports_over_30d: oldOpenReports,
  };
}

async function integrityRoute(ctx: Ctx, request: Request, url: URL, kind: 'repair' | 'rollback' | null): Promise<Response> {
  const now = Date.now();
  if (kind === null) {
    // Backend admin_data_integrity parity (server.py 29990,
    // _country_integrity_snapshot 29927): newest-limit scan with the
    // five issue kinds beside the native findings. limit 1..50000
    // (default 10000); invalid -> 400 (backend 422). Country-scoped
    // scan (backend platform-wide); listings/users_without_country
    // count empty-country rows in this DB (they carry no country to
    // scope by). D1 mappings: city is the locations row for city_id
    // (mismatch = its country differs, not-in-reference = no such
    // row), currency mismatch = a known countries currency that is
    // not this country's, unsupported = country outside the
    // supported list. Composite FKs make several kinds structurally
    // rare in D1; they are still measured, never assumed. Sample
    // rows carry seller_id as user_id, epoch-ms created_at, district/
    // location_needs_review null (no D1 columns).
    const rawLimit = decimalParam(url, 'limit');
    if (rawLimit === 'invalid' || (rawLimit !== null &&
        (rawLimit < 1 || rawLimit > 50_000))) return bad('limit_invalid');
    const limit = rawLimit ?? 10_000;
    const supported = supportedList();
    const placeholders = supported.map(() => '?').join(',');
    const issueExprs: Record<string, string> = {
      country_code_missing:
        "(s.country_code IS NULL OR trim(s.country_code) = '')",
      country_code_unsupported:
        `(s.country_code IS NOT NULL AND trim(s.country_code) <> '' ` +
        `AND s.country_code NOT IN (${placeholders}))`,
      city_country_mismatch:
        '(loc.id IS NOT NULL AND loc.country_code <> s.country_code)',
      city_not_in_reference:
        "(s.city_id IS NOT NULL AND trim(s.city_id) <> '' AND loc.id IS NULL)",
      currency_country_mismatch:
        '(ctry.currency_code IS NOT NULL AND s.currency_code <> ctry.currency_code ' +
        'AND s.currency_code IN (SELECT currency_code FROM countries))',
    };
    const anyIssue = Object.values(issueExprs).join(' OR ');
    const scannedCte =
      'WITH scanned AS (SELECT id, title, country_code, city_id, currency_code, ' +
      'seller_id, created_at FROM listings WHERE country_code = ? ' +
      'ORDER BY created_at DESC, id DESC LIMIT ?) ';
    const joins =
      'FROM scanned s LEFT JOIN locations loc ON loc.id = s.city_id ' +
      'LEFT JOIN countries ctry ON ctry.code = s.country_code';
    const summarySelect = Object.entries(issueExprs)
      .map(([kindName, expr]) =>
        `COALESCE(SUM(CASE WHEN ${expr} THEN 1 ELSE 0 END), 0) AS ${kindName}`)
      .join(', ');
    const agg: unknown = await ctx.db.prepare(
      `${scannedCte}SELECT COUNT(*) AS scanned, ` +
      `COALESCE(SUM(CASE WHEN ${anyIssue} THEN 1 ELSE 0 END), 0) AS issues_total, ` +
      `${summarySelect} ${joins}`,
    ).bind(ctx.country, limit, ...supported).first();
    if (!isPlainObj(agg)) return internalError();
    const aggInt = (v: unknown): number =>
      typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
    const flagSelect = Object.entries(issueExprs)
      .map(([kindName, expr]) =>
        `CASE WHEN ${expr} THEN 1 ELSE 0 END AS f_${kindName}`)
      .join(', ');
    const { results: sampleRows } = await ctx.db.prepare(
      `${scannedCte}SELECT s.id, s.title, s.country_code, loc.name_ar AS city, ` +
      's.currency_code, s.seller_id AS user_id, s.created_at, ' +
      `ctry.currency_code AS expected_currency_code, ${flagSelect} ${joins} ` +
      `WHERE ${anyIssue} ORDER BY s.created_at DESC, s.id DESC LIMIT 50`,
    ).bind(ctx.country, limit, ...supported).all<Row>();
    const sampleIssues = safeRows(sampleRows)
      .filter((r) => boundedStr(r.title, 500))
      .map((r) => ({
        id: r.id, title: r.title, country_code: r.country_code,
        city: boundedStr(r.city, 200) ? r.city : null, district: null,
        currency: r.currency_code, currency_code: r.currency_code,
        location_needs_review: null, user_id: r.user_id,
        created_at: r.created_at,
        issue_types: Object.keys(issueExprs)
          .filter((kindName) => r[`f_${kindName}`] === 1),
        expected_currency: boundedStr(r.expected_currency_code, 8)
          ? r.expected_currency_code : null,
        expected_currency_code: boundedStr(r.expected_currency_code, 8)
          ? r.expected_currency_code : null,
      }));
    const [listingsNoCountry, usersNoCountry] = await Promise.all([
      count(ctx.db, "SELECT COUNT(*) n FROM listings WHERE country_code IS NULL OR trim(country_code) = ''"),
      count(ctx.db, "SELECT COUNT(*) n FROM users WHERE country_code IS NULL OR trim(country_code) = ''"),
    ]);
    const scanned = aggInt(agg.scanned);
    // Recent runs from the SERVER ledger, so rollback stays possible
    // after a page reload (the panel previously kept the batch id
    // only in component state and lost it on refresh).
    let recentRuns: Row[] = [];
    try {
      const { results } = await ctx.db.prepare(
        'SELECT id, kind, dry_run, rollback_of, created_at ' +
        'FROM data_integrity_runs WHERE country_code = ? ' +
        'ORDER BY created_at DESC, id DESC LIMIT 10',
      ).bind(ctx.country).all<Row>();
      recentRuns = safeRows(results)
        .filter((r) => cleanId(r.id) !== null)
        .map((r) => ({
          id: r.id, kind: boundedStr(r.kind, 32) ? r.kind : null,
          dry_run: r.dry_run === 1 || r.dry_run === true,
          rollback_of: cleanId(r.rollback_of),
          created_at: typeof r.created_at === 'number' ? r.created_at : null,
        }));
    } catch { recentRuns = []; }
    return jsonNoStore({
      country: ctx.country,
      recent_runs: recentRuns,
      findings: await integrityFindings(ctx.db, ctx.country, now),
      checked_at: now,
      listings_without_country: listingsNoCountry,
      users_without_country: usersNoCountry,
      scanned_listings: scanned,
      issues_total: aggInt(agg.issues_total),
      summary: {
        country_code_missing: aggInt(agg.country_code_missing),
        country_code_unsupported: aggInt(agg.country_code_unsupported),
        city_country_mismatch: aggInt(agg.city_country_mismatch),
        city_not_in_reference: aggInt(agg.city_not_in_reference),
        currency_country_mismatch: aggInt(agg.currency_country_mismatch),
      },
      sample_issues: sampleIssues,
      truncated: scanned >= limit,
    });
  }
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const countryError = bodyCountryError(ctx, url, body);
  if (countryError) return countryError;
  const dryRun = body.dry_run !== false;
  if (!dryRun && body.confirm !== true) return bad('confirm_required');
  const reason = str(body.reason, 500) ?? `admin.data_integrity.${kind}`;
  const findings = await integrityFindings(ctx.db, ctx.country, now);
  const applied: Row = {};
  let rollbackOf: string | null = null;

  if (!dryRun && kind === 'rollback') {
    const runId = cleanId(body.run_id);
    if (!runId) return bad('run_id_required');
    const run: unknown = await ctx.db.prepare(
      'SELECT id, country_code, applied_json FROM data_integrity_runs WHERE id = ?',
    ).bind(runId).first();
    if (!isPlainObj(run) || run.id !== runId ||
        run.country_code !== ctx.country) return notFoundRow('run_not_found');
    if (typeof run.applied_json !== 'string' ||
        run.applied_json.length > 65_536) return internalError();
    let prev: unknown;
    try { prev = JSON.parse(run.applied_json); } catch { return internalError(); }
    if (!isPlainObj(prev)) return internalError();
    rollbackOf = runId;
    let restored = 0;
    const restoredRows: Array<{ id: unknown }> = [];
    const expiredIds = Array.isArray(prev.expired_ids) ? prev.expired_ids : [];
    for (const id of expiredIds.slice(0, 500)) {
      if (cleanId(id) === null) continue;
      const res = await ctx.db.prepare(
        "UPDATE listings SET status = 'active', version = version + 1, updated_at = ? " +
        "WHERE id = ? AND country_code = ? AND status = 'expired'",
      ).bind(now, id, ctx.country).run();
      if (changesOf(res) > 0) {
        restored += changesOf(res);
        restoredRows.push({ id });
      }
    }
    applied.restored_listings = restored;
    await indexNowBulkHook(ctx.env, ctx.db, ctx.country, restoredRows);
  } else if (!dryRun) {
    // Safe, reversible fixes only. Nothing is deleted here.
    const { results: expired } = await ctx.db.prepare(
      "SELECT id, slug FROM listings WHERE country_code = ? AND status = 'active' AND expires_at IS NOT NULL AND expires_at <= ? LIMIT 500",
    ).bind(ctx.country, now).all<Row>();
    const expiredRows = safeRows(expired)
      .filter((r) => cleanId(r.id) !== null);
    const expiredIds = expiredRows.map((r) => r.id as string);
    const flippedRows: Row[] = [];
    for (const row of expiredRows) {
      const res = await ctx.db.prepare(
        "UPDATE listings SET status = 'expired', version = version + 1, updated_at = ? WHERE id = ? AND country_code = ? AND status = 'active'",
      ).bind(now, row.id, ctx.country).run();
      if (changesOf(res) > 0) flippedRows.push(row);
    }
    applied.expired_ids = expiredIds;
    await indexNowBulkHook(ctx.env, ctx.db, ctx.country, flippedRows);
    const boostRes = await ctx.db.prepare(
      'UPDATE listings SET boosted_until = NULL, boost_rank = 0, ' +
      'showcase_until = NULL, boost_kind = NULL, ' +
      'boost_product_id = NULL, boost_strength = 0, updated_at = ? ' +
      'WHERE country_code = ? AND (showcase_until IS NOT NULL OR ' +
      '(boosted_until IS NOT NULL AND (boost_kind IS NULL OR ' +
      'boosted_until <= ?)) OR (boost_rank <> 0 AND ' +
      '(boosted_until IS NULL OR boosted_until <= ?)))',
    ).bind(now, ctx.country, now, now).run();
    applied.legacy_boost_markers_cleared = changesOf(boostRes);
    const counterRes = await ctx.db.prepare(
      'UPDATE listings SET favorite_count = (SELECT COUNT(*) FROM favorites f WHERE f.listing_id = listings.id), ' +
      "comment_count = (SELECT COUNT(*) FROM listing_comments c WHERE c.listing_id = listings.id AND c.status = 'visible' AND c.deleted_at IS NULL), " +
      'updated_at = ? WHERE country_code = ? AND deleted_at IS NULL',
    ).bind(now, ctx.country).run();
    applied.counters_reconciled_rows = changesOf(counterRes);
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
// Earned referral coins admin: READ balance/ledger, REVIEW suspicious
// referrals, tune config (above). There is deliberately NO grant/
// adjust/mint route: coins/grant stays 410 and no handler here writes
// coins_ledger except qualification after a human approval.
// ---------------------------------------------------------------------------
async function adminCoinsUser(
  ctx: Ctx, url: URL, userId: string,
): Promise<Response> {
  if (cleanId(userId) === null) return notFoundRow('user_not_found');
  const user: unknown = await ctx.db.prepare(
    'SELECT id, country_code, display_name, status, created_at ' +
    'FROM users WHERE id = ? AND country_code = ?',
  ).bind(userId, ctx.country).first();
  if (!isPlainObj(user) || user.id !== userId) {
    return notFoundRow('user_not_found');
  }
  const cfg = await loadCoinsConfig(ctx.db, ctx.country);
  const page = paging(url);
  if ('error' in page) return page.error;
  const balance = await coinsBalance(ctx.db, userId, ctx.country, cfg.epoch_ms);
  const { results } = await ctx.db.prepare(
    'SELECT id, delta, balance_after, reason, ref_type, ref_id, ' +
    'created_at, expires_at FROM coins_ledger ' +
    'WHERE user_id = ? AND country_code = ? ' +
    "AND reason IN ('referral','boost_spend','feature_spend','expiry') " +
    'AND created_at >= ? ORDER BY created_at DESC, id DESC ' +
    'LIMIT ? OFFSET ?',
  ).bind(userId, ctx.country, cfg.epoch_ms, page.limit, page.offset)
    .all<Row>();
  const total = await count(ctx.db,
    'SELECT COUNT(*) n FROM coins_ledger WHERE user_id = ? ' +
    'AND country_code = ? ' +
    "AND reason IN ('referral','boost_spend','feature_spend','expiry') " +
    'AND created_at >= ?', userId, ctx.country, cfg.epoch_ms);
  const referrals = await count(ctx.db,
    'SELECT COUNT(*) n FROM referral_events WHERE referrer_id = ? ' +
    "AND country_code = ? AND status = 'qualified'",
    userId, ctx.country).catch(() => 0);
  return jsonNoStore({
    country: ctx.country, country_code: ctx.country,
    user_id: userId,
    balance, coins_balance: balance,
    qualified_referrals: referrals,
    purchasable: false, earn_via: ['referral_invite'],
    ledger: safeRows(results, ctx.country),
    items: safeRows(results, ctx.country),
    total, limit: page.limit, offset: page.offset,
  });
}

async function adminReferrals(ctx: Ctx, url: URL): Promise<Response> {
  const status = url.searchParams.get('status') ?? 'all';
  const review = url.searchParams.get('review_status') ?? 'all';
  if (!['pending', 'qualified', 'rejected', 'all'].includes(status) ||
      !['none', 'flagged', 'approved', 'rejected', 'all'].includes(review)) {
    return bad('status_invalid');
  }
  const binds: unknown[] = [ctx.country];
  let sql =
    'SELECT e.id, e.country_code, e.referrer_id, e.invitee_id, e.code, ' +
    'e.status, e.review_status, e.risk_score, e.risk_reasons_json, ' +
    'e.reviewed_by, e.reviewed_at, e.review_reason, ' +
    'e.created_at, e.qualified_at FROM referral_events e ' +
    'WHERE e.country_code = ?';
  if (status !== 'all') { sql += ' AND e.status = ?'; binds.push(status); }
  if (review !== 'all') {
    sql += ' AND e.review_status = ?'; binds.push(review);
  }
  sql += ' ORDER BY e.created_at DESC, e.id DESC';
  return listRows(ctx, url, sql, binds, { status, review_status: review });
}

async function adminReferralReview(
  ctx: Ctx, request: Request, url: URL, eventId: string,
): Promise<Response> {
  if (cleanId(eventId) === null) return notFoundRow('referral_not_found');
  const body = await readBody(request);
  if (!body) return bad('body_invalid');
  const countryError = bodyCountryError(ctx, url, body);
  if (countryError) return countryError;
  const decision = body.decision;
  if (decision !== 'approve' && decision !== 'reject') {
    return bad('decision_invalid', { allowed: ['approve', 'reject'] });
  }
  const reason = str(body.reason, 500);
  if (!reason) return bad('reason_required');
  const event: unknown = await ctx.db.prepare(
    'SELECT id, referrer_id, invitee_id, status, review_status ' +
    'FROM referral_events WHERE id = ? AND country_code = ?',
  ).bind(eventId, ctx.country).first();
  if (!isPlainObj(event) || event.id !== eventId) {
    return notFoundRow('referral_not_found');
  }
  if (event.status !== 'pending') {
    return errorJson(409, 'referral_not_pending', 'referral_not_pending', {
      status: typeof event.status === 'string' ? event.status : null,
    });
  }
  const now = Date.now();
  if (decision === 'reject') {
    const res = await ctx.db.prepare(
      "UPDATE referral_events SET status = 'rejected', " +
      "review_status = 'rejected', reviewed_by = ?, reviewed_at = ?, " +
      "review_reason = ? WHERE id = ? AND country_code = ? " +
      "AND status = 'pending'",
    ).bind(ctx.actor.user.id, now, reason, eventId, ctx.country).run();
    if (changesOf(res) === 0) {
      return errorJson(409, 'referral_not_pending', 'referral_not_pending');
    }
    await audit(ctx, 'admin.referral.reject', 'referral_event', eventId,
      reason, { referrer_id: event.referrer_id });
    // Human decision, no ban: the referrer is told, account intact.
    await notifyDecision(ctx, {
      userId: event.referrer_id, kind: 'referral_review_rejected',
      deepLink: '/referral',
      dedupeKey: `referral_rejected:${eventId}`,
    });
    return jsonNoStore({
      ok: true, id: eventId, status: 'rejected',
      review_status: 'rejected', credited_coins: 0,
    });
  }
  const res = await ctx.db.prepare(
    "UPDATE referral_events SET review_status = 'approved', " +
    'reviewed_by = ?, reviewed_at = ?, review_reason = ? ' +
    "WHERE id = ? AND country_code = ? AND status = 'pending'",
  ).bind(ctx.actor.user.id, now, reason, eventId, ctx.country).run();
  if (changesOf(res) === 0) {
    return errorJson(409, 'referral_not_pending', 'referral_not_pending');
  }
  await audit(ctx, 'admin.referral.approve', 'referral_event', eventId,
    reason, { referrer_id: event.referrer_id });
  // Approval only unblocks qualification; the fixed configured
  // amount is credited by the same gated path as any referral.
  const cfg = await loadCoinsConfig(ctx.db, ctx.country);
  await qualifyReferrals(ctx.db, ctx.country, cfg, now);
  const after: unknown = await ctx.db.prepare(
    'SELECT status FROM referral_events WHERE id = ? AND country_code = ?',
  ).bind(eventId, ctx.country).first();
  const status = isPlainObj(after) && typeof after.status === 'string'
    ? after.status : 'pending';
  return jsonNoStore({
    ok: true, id: eventId, status, review_status: 'approved',
    credited_coins: status === 'qualified' ? cfg.referral_coins : 0,
  });
}

// ---------------------------------------------------------------------------
// Cron: expire listings, clear elapsed/legacy boost markers, qualify
// referrals, expire/warn coin lots, counters, monitoring. Legacy
// (pre-epoch) balances stay frozen; only referral-era lots expire.
// Idempotent and country-looped; safe to run from Cron Triggers or the
// secret-guarded /api/cron/* endpoints.
// ---------------------------------------------------------------------------
export interface Phase5CronSummary {
  now: number;
  countries: Record<string, {
    listings_expired: number; legacy_boost_markers_cleared: number;
    referrals_qualified: number; coins_expired: number;
    referrals_clawed_back: number; coins_clawed_back: number;
    clawbacks_reversed: number;
    coin_warnings_sent: number;
    counters_flushed: number; monitoring_snapshot: boolean; errors: string[];
  }>;
}

async function flushCounters(db: D1Database, country: string, now: number): Promise<number> {
  // Reconcile denormalized counters for listings touched in the last
  // day, then mark pending counter_flush outbox rows processed.
  // Write-amplification guard: the 24h window re-selected the same
  // listings on every hourly tick, and the unconditional UPDATE
  // rewrote each one (plus bumped updated_at, making a counter
  // reconcile look like a seller edit) up to 24 times per
  // view/click day. Only rows whose stored counts actually differ
  // are written now, and updated_at is left alone; the wide window
  // stays so a missed tick still self-heals within a day.
  const res = await db.prepare(
    'UPDATE listings SET favorite_count = (SELECT COUNT(*) FROM favorites f WHERE f.listing_id = listings.id), ' +
    "comment_count = (SELECT COUNT(*) FROM listing_comments c WHERE c.listing_id = listings.id AND c.status = 'visible' AND c.deleted_at IS NULL) " +
    'WHERE country_code = ? AND deleted_at IS NULL AND id IN ' +
    '(SELECT listing_id FROM listing_counter_events WHERE country_code = ? AND created_at >= ?) ' +
    'AND (favorite_count <> (SELECT COUNT(*) FROM favorites f WHERE f.listing_id = listings.id) ' +
    "OR comment_count <> (SELECT COUNT(*) FROM listing_comments c WHERE c.listing_id = listings.id AND c.status = 'visible' AND c.deleted_at IS NULL))",
  ).bind(country, country, now - DAY).run();
  let flushed = changesOf(res);
  if (await tableExists(db, 'outbox')) {
    const out = await db.prepare(
      "UPDATE outbox SET processed_at = ? WHERE processed_at IS NULL AND kind = 'counter_flush' " +
      'AND (country_code = ? OR country_code IS NULL) AND available_at <= ?',
    ).bind(now, country, now).run();
    flushed += changesOf(out);
  }
  return flushed;
}

export async function runPhase5Cron(
  env: Env, now: number = Date.now(),
  opts: { tier?: 'hourly' | 'daily' | 'full' } = {},
): Promise<Phase5CronSummary> {
  // Cadence tiers (usage audit 2027-01-02): expiry/boost-clear/
  // referral-qualify/counter-flush are time-sensitive (hourly);
  // clawback (180d window scan), coin expiry/warnings (day-scale
  // deadlines) and the monitoring snapshot (9 aggregate counts +
  // a snapshot row per country) are daily work that previously ran
  // 25x/day because the daily cron repeated the hourly set.
  // Default 'full' preserves manual cron-route behavior.
  const tier = opts.tier === 'hourly' || opts.tier === 'daily'
    ? opts.tier : 'full';
  const hourlyWork = tier !== 'daily';
  const dailyWork = tier !== 'hourly';
  if (typeof now !== 'number' || !Number.isSafeInteger(now) || now < 0) {
    throw new RangeError('cron_now_invalid');
  }
  const summary: Phase5CronSummary = { now, countries: {} };
  for (const country of supportedList()) {
    const entry = {
      listings_expired: 0, legacy_boost_markers_cleared: 0,
      referrals_qualified: 0, coins_expired: 0, coin_warnings_sent: 0,
      referrals_clawed_back: 0, coins_clawed_back: 0,
      clawbacks_reversed: 0,
      counters_flushed: 0, monitoring_snapshot: false, errors: [] as string[],
    };
    summary.countries[country] = entry;
    let db: unknown;
    try { db = dbForCountry(env, country); } catch { db = undefined; }
    if (!db) { entry.errors.push('db_not_configured'); continue; }
    if (!dbSane(db)) { entry.errors.push('db_malformed'); continue; }
    if (hourlyWork) try {
      for (let i = 0; i < 20; i += 1) {
        const rowsRes = await db.prepare(
          'SELECT id, slug FROM listings WHERE country_code = ? ' +
          "AND status = 'active' AND expires_at IS NOT NULL " +
          'AND expires_at <= ? LIMIT 500',
        ).bind(country, now).all<{ id: string; slug: string | null }>();
        const expiring = rowsRes.results ?? [];
        if (!expiring.length) break;
        const res = await db.prepare(
          "UPDATE listings SET status = 'expired', version = version + 1, updated_at = ? " +
          "WHERE id IN (SELECT id FROM listings WHERE country_code = ? AND status = 'active' " +
          'AND expires_at IS NOT NULL AND expires_at <= ? LIMIT 500)',
        ).bind(now, country, now).run();
        const changed = changesOf(res);
        entry.listings_expired += changed;
        if (changed > 0) {
          // Expired canonical URLs must leave the index, not linger
          // stale in Bing/Yandex (bulk IndexNow family).
          try {
            const { submitListingsIndexNowBulk } =
              await import('./phase7-seo.ts');
            await submitListingsIndexNowBulk(env, db, country,
              expiring.map((r) => ({ slug: r.slug, id: r.id })));
          } catch { /* drain/cron remain the fallback */ }
        }
        if (changed === 0) break;
      }
    } catch { entry.errors.push('listings_expire_failed'); }
    if (hourlyWork) try {
      // UNION of partial-index probes (0085), same conditions as
      // the old OR shape (boost_rank is CHECK-constrained to
      // {0,1}, so <> 0 and = 1 are the same set); the OR shape
      // scanned the country's whole listings partition hourly.
      const res = await db.prepare(
        'UPDATE listings SET boosted_until = NULL, boost_rank = 0, ' +
        'showcase_until = NULL, boost_kind = NULL, ' +
        'boost_product_id = NULL, boost_strength = 0, updated_at = ? ' +
        'WHERE id IN (' +
        'SELECT id FROM listings WHERE country_code = ? ' +
        'AND showcase_until IS NOT NULL ' +
        'UNION SELECT id FROM listings WHERE country_code = ? ' +
        'AND boosted_until IS NOT NULL AND (boost_kind IS NULL OR ' +
        'boosted_until <= ?) ' +
        'UNION SELECT id FROM listings WHERE country_code = ? ' +
        'AND boost_rank = 1 AND (boosted_until IS NULL OR ' +
        'boosted_until <= ?))',
      ).bind(now, country, country, now, country, now).run();
      entry.legacy_boost_markers_cleared = changesOf(res);
    } catch { entry.errors.push('legacy_boost_markers_clear_failed'); }
    try {
      const cfg = await loadCoinsConfig(db, country);
      if (hourlyWork) {
        entry.referrals_qualified =
          await qualifyReferrals(db, country, cfg, now);
      }
      if (dailyWork) {
        const claw = await clawbackReferralCoins(db, country, cfg, now);
        entry.referrals_clawed_back = claw.clawed_back;
        entry.coins_clawed_back = claw.coins_clawed;
        entry.clawbacks_reversed = claw.reversed;
        const expiry = await expireReferralCoins(db, country, cfg, now);
        entry.coins_expired = expiry.coins_expired;
        entry.coin_warnings_sent = expiry.warnings_sent;
      }
    } catch { entry.errors.push('referral_coins_cron_failed'); }
    if (hourlyWork) {
      try { entry.counters_flushed = await flushCounters(db, country, now); }
      catch { entry.errors.push('counters_flush_failed'); }
    }
    if (dailyWork) {
      try {
        await monitoringSnapshot(db, country, now);
        entry.monitoring_snapshot = true;
      } catch { entry.errors.push('monitoring_failed'); }
    }
  }
  return summary;
}

function cronAuthorized(request: Request, env: Env): Response | null {
  const secret: unknown = isPlainObj(env) ? env.CRON_SECRET : undefined;
  if (typeof secret !== 'string' || secret.trim() === '' ||
      secret.length > 4096) {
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
    for (const country of supportedList()) {
      let db: unknown;
      try { db = dbForCountry(env, country); } catch { db = undefined; }
      if (!dbSane(db)) continue;
      const row: unknown = await db.prepare(
        'SELECT id, ok, checked_at FROM monitoring_snapshots WHERE country_code = ? ORDER BY checked_at DESC LIMIT 1',
      ).bind(country).first().catch(() => null);
      items.push({ country, latest: isPlainObj(row) &&
        cleanId(row.id) !== null && (row.ok === 0 || row.ok === 1) &&
        typeof row.checked_at === 'number' && Number.isFinite(row.checked_at)
        ? { id: row.id, ok: row.ok, checked_at: row.checked_at } : null });
    }
    return jsonNoStore({ items });
  }
  if (job === 'counters') {
    const out: Record<string, number> = {};
    for (const country of supportedList()) {
      let db: unknown;
      try { db = dbForCountry(env, country); } catch { db = undefined; }
      if (dbSane(db)) out[country] = await flushCounters(db, country, now).catch(() => 0);
    }
    return jsonNoStore({ job, flushed: out, ran_at: now });
  }
  if (job === 'indexing-layers') {
    // Honest: no indexing provider is called from here. Report the pending
    // outbox depth so the owner/Phase 7 worker can drain it; never fake a
    // submission. Rows stay pending until a real submitter marks them.
    const out: Record<string, number> = {};
    for (const country of supportedList()) {
      let db: unknown;
      try { db = dbForCountry(env, country); } catch { db = undefined; }
      if (!dbSane(db)) continue;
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
  let db: unknown;
  try {
    const fallback = typeof env.DEFAULT_COUNTRY === 'string' &&
      supportedList().includes(env.DEFAULT_COUNTRY)
      ? env.DEFAULT_COUNTRY : 'EG';
    db = env.DB ?? dbForCountry(env, fallback);
  } catch { db = undefined; }
  if (!dbSane(db)) {
    return jsonNoStore({
      status: 'not_ready', db: false, reason: 'db_not_configured',
      ...healthParity(env, { db: 'down', admin_controls_table: 'unknown' }),
    }, 503);
  }
  try {
    await db.prepare('SELECT 1 AS n').first();
    const migrated = await tableExists(db, 'admin_controls');
    return jsonNoStore(
      {
        status: migrated ? 'ready' : 'not_ready', db: true,
        phase5_admin_migrated: migrated,
        ...healthParity(env, {
          db: 'ok',
          admin_controls_table: migrated ? 'ok' : 'missing',
        }),
      },
      migrated ? 200 : 503,
    );
  } catch {
    return jsonNoStore({
      status: 'not_ready', db: false, reason: 'db_query_failed',
      ...healthParity(env, { db: 'down', admin_controls_table: 'unknown' }),
    }, 503);
  }
}

// Backend _METRICS/_track_metric parity, Workers-isolate edition: a
// real rolling counter set for requests this dispatcher actually
// served (non-null responses), reset when the isolate recycles --
// exactly like the backend process counters reset on restart. It
// cannot see other route groups or other isolates, and Workers has
// no redis/memory listings cache, async cache, edge purger, counter
// batcher, dedupe gate or /proc RSS: those report their real
// off/empty/0 state below instead of invented numbers.
const METRICS_STARTED_AT = Date.now();
const LATENCY_BUCKETS_MS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000];
interface MetricsState {
  requests_total: number; errors_total: number; slow_total: number;
  durations_ms: number[]; in_flight: number;
  status_classes: Record<string, number>;
  methods: Record<string, number>;
  latency_histogram_ms: Record<string, number>;
  by_path: Map<string, { n: number; errs: number; sum_ms: number; max_ms: number }>;
}
const METRICS: MetricsState = {
  requests_total: 0, errors_total: 0, slow_total: 0, durations_ms: [],
  in_flight: 0, status_classes: {}, methods: {},
  latency_histogram_ms: Object.fromEntries(
    [...LATENCY_BUCKETS_MS.map((b) => [`le_${b}`, 0]), ['gt_5000', 0]]),
  by_path: new Map(),
};
function slowThresholdMs(env: Env): number {
  // server.py SLOW_REQUEST_MS: env int, floor 50, default 500.
  const raw = envText(env, 'SLOW_REQUEST_MS').trim();
  return /^\d+$/.test(raw) ? Math.max(50, Number(raw)) : 500;
}
// server.py _metric_path: ID/secret-bearing segments collapse to {id}
// so top_paths can never echo a token or the IndexNow key file.
function metricPath(path: string): string {
  const parts = String(path || '/').split('/').map((seg) => {
    const stem = seg.endsWith('.txt') ? seg.slice(0, -4) : seg;
    return /^[0-9a-fA-F]{16,}$/.test(stem) ||
        /^[A-Za-z0-9_-]{24,}$/.test(seg)
      ? `{id}${seg.endsWith('.txt') ? '.txt' : ''}` : seg;
  });
  return parts.join('/') || '/';
}
function trackMetric(
  path: string, status: number, durMs: number, method: string,
  slowMs: number,
): void {
  METRICS.requests_total += 1;
  const cls = status >= 100 && status <= 599
    ? `${Math.floor(status / 100)}xx` : 'unknown';
  METRICS.status_classes[cls] = (METRICS.status_classes[cls] ?? 0) + 1;
  const verb = String(method || 'GET').toUpperCase().slice(0, 10);
  METRICS.methods[verb] = (METRICS.methods[verb] ?? 0) + 1;
  const bucket = LATENCY_BUCKETS_MS.find((b) => durMs <= b);
  const bucketKey = bucket === undefined ? 'gt_5000' : `le_${bucket}`;
  METRICS.latency_histogram_ms[bucketKey] =
    (METRICS.latency_histogram_ms[bucketKey] ?? 0) + 1;
  if (status >= 500) METRICS.errors_total += 1;
  if (durMs > slowMs) METRICS.slow_total += 1;
  METRICS.durations_ms.push(durMs);
  if (METRICS.durations_ms.length > 500) {
    METRICS.durations_ms.splice(0, METRICS.durations_ms.length - 500);
  }
  const shaped = metricPath(path);
  const key = METRICS.by_path.has(shaped) || METRICS.by_path.size < 2000
    ? shaped : '__other__';
  const entry = METRICS.by_path.get(key) ??
    { n: 0, errs: 0, sum_ms: 0, max_ms: 0 };
  entry.n += 1;
  entry.sum_ms += durMs;
  if (durMs > entry.max_ms) entry.max_ms = durMs;
  if (status >= 500) entry.errs += 1;
  METRICS.by_path.set(key, entry);
}
const round1 = (n: number): number => Math.round(n * 10) / 10;
const round4 = (n: number): number => Math.round(n * 10000) / 10000;

async function metrics(ctx: Ctx, env: Env): Promise<Response> {
  const now = Date.now();
  const base = await countryCounts(ctx.db, ctx.country, now);
  const latest: unknown = await ctx.db.prepare(
    'SELECT checked_at FROM monitoring_snapshots WHERE country_code = ? ORDER BY checked_at DESC LIMIT 1',
  ).bind(ctx.country).first().catch(() => null);
  const audit24h = await count(ctx.db,
    'SELECT COUNT(*) n FROM audit_log WHERE country_code = ? AND created_at >= ?',
    ctx.country, now - DAY);
  // Real D1 state: live auth rate-limit buckets (distinct kind+key
  // with events in the last hour, this country) and the real index
  // count from sqlite_master. Missing tables report 0/null, never a
  // guessed registry result.
  let activeBuckets = 0;
  try {
    activeBuckets = await count(ctx.db,
      'SELECT COUNT(*) n FROM (SELECT 1 FROM auth_rate_events ' +
      'WHERE country_code = ? AND created_at >= ? GROUP BY kind, key_hash)',
      ctx.country, now - 3_600_000);
  } catch { activeBuckets = 0; }
  let securityIndexes: Row | null = null;
  try {
    const indexes = await schemaObjectCount(ctx.db, 'index');
    securityIndexes = { source: 'd1_sqlite_master', indexes };
  } catch { securityIndexes = null; }
  const dl = [...METRICS.durations_ms].sort((a, b) => a - b);
  const n = dl.length;
  const pct = (p: number): number =>
    n ? round1(dl[Math.min(n - 1, Math.floor(n * p))]!) : 0;
  const uptimeS = round1((now - METRICS_STARTED_AT) / 1000);
  const topPaths = [...METRICS.by_path.entries()]
    .map(([path, v]) => ({
      path, n: v.n, errs: v.errs,
      avg_ms: round1(v.sum_ms / Math.max(1, v.n)),
      max_ms: round1(v.max_ms),
    }))
    .sort((a, b) => b.n - a.n)
    .slice(0, 20);
  return jsonNoStore({
    ...base, audit_events_24h: audit24h,
    last_monitoring_at: isPlainObj(latest) &&
      typeof latest.checked_at === 'number' &&
      Number.isFinite(latest.checked_at) ? latest.checked_at : null,
    // Backend _metrics_endpoint 21 keys, same shapes/rounding.
    version: healthParity(env, {}).version,
    started_at: new Date(METRICS_STARTED_AT).toISOString()
      .replace(/\.\d{3}Z$/, 'Z'),
    in_flight: METRICS.in_flight,
    status_classes: { ...METRICS.status_classes },
    methods: { ...METRICS.methods },
    latency_histogram_ms: { ...METRICS.latency_histogram_ms },
    uptime_s: uptimeS,
    // No /proc in Workers: real value is unmeasurable, backend
    // itself falls back to 0 when the probe fails.
    memory_mb: 0,
    requests_total: METRICS.requests_total,
    requests_per_min: round1(
      METRICS.requests_total / Math.max(0.01, uptimeS) * 60),
    errors_total: METRICS.errors_total,
    slow_total: METRICS.slow_total,
    slow_total_gt_500ms: METRICS.slow_total,
    slow_threshold_ms: slowThresholdMs(env),
    error_rate: round4(
      METRICS.errors_total / Math.max(1, METRICS.requests_total)),
    avg_ms: round1(dl.reduce((a, b) => a + b, 0) / Math.max(1, n)),
    latency_ms: {
      p50: pct(0.50), p90: pct(0.90), p95: pct(0.95), p99: pct(0.99),
      samples: n,
    },
    cache: {
      redis: 'off', cache_layer: 'memory', listings_entries: 0,
      hits: 0, misses: 0, hit_rate: 0,
      async_cache: {}, edge_purge: { configured: false },
      counters: {}, dedupe: {},
    },
    rate_limit: { active_buckets: activeBuckets },
    top_paths: topPaths,
    security_indexes: securityIndexes,
  });
}

async function metaRoute(request: Request, env: Env, url: URL, pathname: string): Promise<Response> {
  if (pathname === '/api/meta/client-contract') {
    return json({
      contract_version: 5,
      countries: supportedList(),
      payments: false, wallet: false,
      coins: 'earned_referral_only', boost: 'earned_coins_only',
      showcase: false, affiliate: false, paid_banners: false,
      classifieds: { direct_only: true, payments: false, escrow: false, shipping: false },
      kyc_enabled: false, kyc_legally_blocked: true,
      // server.py _client_contract() verbatim.
      version: CLIENT_CONTRACT_VERSION,
      supported_languages: ['ar', 'en', 'ur', 'hi', 'bn', 'fr'],
      defaults: {
        language: 'ar', country_code: 'SA',
        calendar: 'gregory', numbering_system: 'latn',
      },
      request_context: {
        country_query: 'country_code',
        language_header: 'X-Shaary-Language',
        client_header: 'X-Shaary-Client',
        contract_header: 'X-Shaary-Contract-Version',
      },
      capabilities: {
        listing_detail: {
          path: '/listings/{id}', method: 'GET', query: ['lang'],
          localized_fields: ['title', 'description', 'seo_available_languages'],
        },
        public_discovery: {
          path: '/discovery/listings', method: 'GET', read_only: true,
        },
        admin_monitoring: {
          path: '/admin/monitoring/summary', method: 'GET', admin_only: true,
        },
      },
    }, 200, { 'cache-control': 'public, max-age=300, s-maxage=300, stale-while-revalidate=600, stale-if-error=3600' });
  }
  const resolved: unknown = resolveRequestCountry(request, url, env);
  if (!isPlainObj(resolved)) return internalError();
  if ('error' in resolved) {
    return resolved.error instanceof Response ? resolved.error : internalError();
  }
  const country = resolved.country;
  if (typeof country !== 'string' || !supportedList().includes(country) ||
      typeof resolved.explicit !== 'boolean') return internalError();
  const explicit = resolved.explicit;
  const routed: unknown = dbForCountry(env, country);
  if (!routed) return errorJson(503, 'db_not_configured', 'db_not_configured');
  if (!dbSane(routed)) return internalError();
  const db = routed;
  // Flags/theme are admin-control meta (300s edge); the banner is
  // time-windowed and keeps the short listings tier.
  const rawHeaders: unknown = publicCacheHeaders(country, explicit,
    pathname === '/api/site/banner' ? 'listings' : 'meta');
  if (!isPlainObj(rawHeaders) ||
      Object.entries(rawHeaders).some(([k, v]) =>
        !/^[a-z0-9-]{1,64}$/.test(k) || !boundedStr(v, 256))) {
    return internalError();
  }
  const headers = rawHeaders as Record<string, string>;
  if (pathname === '/api/meta/feature-flags') {
    const meta = await getControlMeta(db, country, 'feature_flags');
    return json({
      country,
      feature_flags: await featureFlags(env, db, country),
      version: CLIENT_CONTRACT_VERSION,
      flags: rolloutFlags(env, meta.value),
      updated_at: meta.updated_at,
    }, 200, headers);
  }
  if (pathname === '/api/meta/theme') {
    const stored = await getControl(db, country, 'theme');
    const clean: Row = {};
    if (isPlainObj(stored)) {
      for (const k of ['primary_color', 'accent_color', 'background_color']) {
        if (typeof stored[k] === 'string' &&
            /^#[0-9a-fA-F]{3,8}$/.test(stored[k] as string) &&
            validatedThemeValue(k, stored[k]) !== null) clean[k] = stored[k];
      }
      if (typeof stored.mode === 'string' &&
          ['light', 'dark', 'auto'].includes(stored.mode)) clean.mode = stored.mode;
      if (typeof stored.logo_url === 'string' &&
          validUrl(stored.logo_url) !== 'invalid') clean.logo_url = stored.logo_url;
    }
    const flat = flatTheme(stored);
    const flatConfigured = isPlainObj(stored) && THEME_FIELDS.some(
      (k) => validatedThemeValue(k, stored[k]) !== null);
    const configured = Object.keys(clean).length > 0 || flatConfigured;
    return json({
      country,
      theme: configured ? { ...flat, ...clean }
        : { primary_color: THEME_DEFAULTS.primary_color, mode: 'auto' },
      configured,
      ...flat,
    }, 200, headers);
  }
  // /api/site/banner: only the known, bounded banner shape is
  // public. Flat text_ar/text_en/level/url are what the web and
  // mobile banners render; the nested banner object stays for
  // older readers. Disabled/expired answers the empty flat shape.
  const storedBanner = await getBannerControl(db, country);
  const now = Date.now();
  const startsOk = storedBanner === null || storedBanner.starts_at === undefined
    || (typeof storedBanner.starts_at === 'number' && storedBanner.starts_at <= now);
  const endsOk = storedBanner === null || storedBanner.ends_at === undefined
    || (typeof storedBanner.ends_at === 'number' && storedBanner.ends_at > now);
  const active = storedBanner !== null && storedBanner.enabled === true
    && startsOk && endsOk
    && (storedBanner.text_ar !== '' || storedBanner.text_en !== '')
    ? storedBanner : null;
  return json({
    country,
    banner: active,
    enabled: active !== null,
    text_ar: active ? active.text_ar : '',
    text_en: active ? active.text_en : '',
    level: active ? active.level : 'info',
    url: active ? active.url : '',
  }, 200, headers);
}


// Market-gap radar (backend GET /api/admin/reports/market-gap parity):
// unmet demand vs active supply per category/city, THIS country only
// (ctx.country; an admin naming another country is re-scoped by
// requireStaff, a moderator never reaches here — admin-only below).
// Workers demand source is demand_events (zero-result searches, 14-day
// retention) because search_terms carries no category/city; buy_requests
// are open+unexpired. Aggregates only, min_demand suppresses small
// samples. Direct classifieds: admin action queue, no money movement.
async function marketGap(ctx: Ctx, url: URL): Promise<Response> {
  const intParam = (name: string, def: number, lo: number, hi: number) => {
    const raw = url.searchParams.getAll(name);
    if (raw.length === 0) return def;
    if (raw.length > 1 || !/^\d{1,6}$/.test(raw[0]!)) return null;
    const n = Number(raw[0]);
    return n >= lo && n <= hi ? n : null;
  };
  const minDemand = intParam('min_demand', 5, 1, 1000);
  const limit = intParam('limit', 50, 1, 200);
  if (minDemand === null || limit === null) return bad('query_invalid');
  const now = Date.now();
  const rowsOf = async (sql: string, ...binds: unknown[]) => {
    const res: unknown = await ctx.db.prepare(sql).bind(...binds).all<Row>();
    const results = isPlainObj(res) && Array.isArray(res.results)
      ? res.results : null;
    if (!results || results.some((r) => !isPlainObj(r))) {
      throw new Error('market_gap_malformed');
    }
    return results as Row[];
  };
  const zero = await rowsOf(
    'SELECT country_code, category, COALESCE(city, \'\') city, ' +
    'COUNT(*) zero_searches FROM demand_events ' +
    'WHERE country_code = ? GROUP BY category, city ' +
    'ORDER BY zero_searches DESC LIMIT 500', ctx.country);
  const wanted = await rowsOf(
    'SELECT country_code, category_slug category, city_name city, ' +
    'COUNT(*) buy_requests FROM buy_requests ' +
    "WHERE country_code = ? AND status = 'open' AND expires_at > ? " +
    'GROUP BY category_slug, city_name LIMIT 500', ctx.country, now);
  const supply = await rowsOf(
    'SELECT l.country_code, c.slug category, COALESCE(loc.slug, \'\') city, ' +
    'COUNT(*) active_listings FROM listings l ' +
    'JOIN categories c ON c.id = l.category_id ' +
    'AND c.country_code = l.country_code ' +
    'LEFT JOIN locations loc ON loc.id = l.city_id ' +
    'AND loc.country_code = l.country_code ' +
    "WHERE l.country_code = ? AND l.status = 'active' " +
    'AND l.deleted_at IS NULL GROUP BY c.slug, loc.slug LIMIT 1000',
    ctx.country);
  const demand = new Map<string, Row>();
  for (const r of [...zero, ...wanted]) {
    const key = `${ctx.country}|${String(r.category)}|${String(r.city ?? '')}`;
    const cur = demand.get(key) ?? { country_code: ctx.country,
      category: r.category, city: r.city ?? '',
      zero_searches: 0, buy_requests: 0 };
    if (typeof r.zero_searches === 'number') {
      cur.zero_searches = (cur.zero_searches as number) + r.zero_searches;
    }
    if (typeof r.buy_requests === 'number') {
      cur.buy_requests = (cur.buy_requests as number) + r.buy_requests;
    }
    demand.set(key, cur);
  }
  return jsonNoStore({ country_code: ctx.country, min_demand: minDemand,
    rows: scoreGaps([...demand.values()], supply, minDemand, limit),
    scope: 'demand_events_14d_plus_open_buy_requests_vs_active_listings' });
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------
// Chat-appeals ride the moderator appeals tab: the handler is
// country-pinned (ctx.country) and every decide is audit-logged,
// so it belongs inside the moderator fence, not admin-only 403
// behind a tab moderators can open (P12 matrix audit).
const MODERATOR_PREFIXES = ['/api/admin/listings', '/api/admin/reports', '/api/admin/listing-questions', '/api/admin/chat-appeals'];

export async function handlePhase5AdminRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const started = Date.now();
  METRICS.in_flight += 1;
  try {
    const res = await handlePhase5AdminRouteInner(request, env, url);
    // Only routes this dispatcher actually served are counted;
    // null fall-throughs belong to other route groups.
    if (res !== null) {
      trackMetric(
        isPlainObj(url) && typeof url.pathname === 'string'
          ? url.pathname : '/',
        res.status, Date.now() - started,
        isPlainObj(request) && typeof request.method === 'string'
          ? request.method : 'GET',
        slowThresholdMs(env));
    }
    return res;
  } catch {
    // DB/auth/helper throws fail closed; internals never leak.
    const res = internalError();
    trackMetric(
      isPlainObj(url) && typeof url.pathname === 'string'
        ? url.pathname : '/',
      res.status, Date.now() - started,
      isPlainObj(request) && typeof request.method === 'string'
        ? request.method : 'GET',
      slowThresholdMs(env));
    return res;
  } finally {
    METRICS.in_flight = Math.max(0, METRICS.in_flight - 1);
  }
}

async function handlePhase5AdminRouteInner(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const pathname: unknown = isPlainObj(url) ? url.pathname : undefined;
  const rawMethod: unknown = isPlainObj(request) ? request.method : undefined;
  if (typeof pathname !== 'string' || typeof rawMethod !== 'string' ||
      !isPlainObj(env)) {
    return internalError();
  }
  // An overlong path is not an admin/meta route this group owns: pass it
  // through so the router answers its capped 404 (or 414) instead of a
  // misleading 500 for an unknown route.
  if (pathname.length > 2048) return null;
  const gate = economyGate(pathname);
  if (gate) return gate;
  const method = rawMethod.toUpperCase() === 'HEAD' ? 'GET' : rawMethod.toUpperCase();

  // Remaining contract routes (legacy meetup-stake refund decide,
  // deal-post, admin verify, scheduled-renews cron, sold-prices,
  // why-we-warn, OAuth callback-redirect, push/contact/logs) live in
  // remaining-routes.ts; this dispatcher sits before Phase 6/7/listings,
  // so the hook here avoids an index.ts edit while PR #405 edits it.
  const remaining = await handleRemainingRoute(request, env, url);
  if (remaining !== null) return remaining;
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
  if (!isAdminPath && pathname !== '/api/_metrics') {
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
    return metrics(ctx, env);
  }
  if (pathname === '/api/admin/ops/turn-status') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    // Admin-only TURN egress-guard proof: usage/limit/state,
    // never credentials (guardStatus does not mint).
    const status = await turnGuardStatus(env);
    return jsonNoStore({ country_code: ctx.country, ...status });
  }
  if (pathname === '/api/admin/ops/monitoring-status') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    // Admin-only alert-channel proof: configured booleans only,
    // never the alert address, key or DSN.
    return jsonNoStore({ country_code: ctx.country, ...monitoringAlertStatus(env) });
  }
  if (pathname === '/api/admin/ops/monitoring-test-alert') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    // Manual delivery proof through the real alert channels; the
    // result is booleans only and the send is audit-logged.
    const result = await sendMonitoringTestAlert(env);
    await audit(ctx, 'admin.monitoring.test_alert', 'monitoring', null,
      'admin_monitoring_test_alert', { status: result.status });
    return jsonNoStore({ country_code: ctx.country, ...result });
  }
  // S24/U-064: /api/debug/* endpoints removed (debug surface retired;
  // ops proof lives in /api/health/ready + /api/_metrics, admin-gated).

  const p = pathname.slice('/api/admin/'.length);
  const seg = p.split('/').map((s) => safeDecode(s));
  if (seg.some((s) => s === null)) return notFoundRow();
  const parts = seg as string[];
  // Decoded path segments: no empty/oversize/control segments anywhere;
  // ids additionally carry no whitespace, bidi or slash. Banned-word
  // phrases may contain spaces/slashes (length/control checked there).
  for (const part of parts) {
    if (part.length === 0 || part.length > 128 || CTRL_RE.test(part)) {
      return notFoundRow();
    }
    if (parts[0] !== 'banned-words' &&
        (INVISIBLE_RE.test(part) || part.includes('/') ||
         part.includes('\\'))) return notFoundRow();
  }

  const get = method === 'GET';
  // Simple GET aggregates.
  if (get && p === 'overview') return overview(ctx);
  if (p === 'reports/market-gap') {
    if (!get) return methodNotAllowed(['GET']);
    if (ctx.role !== 'admin') return errorJson(403, 'admin_required', 'admin_required');
    return marketGap(ctx, url);
  }
  if (get && p === 'stats') return stats(ctx);
  if (get && p === 'country-overview') return countryOverview(request, env, url);
  if (get && p === 'live-infra') return liveInfra(ctx, env);
  if (get && p === 'monitoring') return monitoring(ctx, env, false);
  if (method === 'POST' && p === 'monitoring/run') return monitoring(ctx, env, true);
  if (get && p.startsWith('analytics/')) {
    const kind = parts[1]!;
    if (['overview', 'breakdown', 'visitors'].includes(kind)) return analytics(ctx, url, kind);
    return notFoundRow();
  }
  if (get && p === 'ai/usage-report') return aiUsage(ctx, env, url);
  if (get && p === 'fraud/alerts') return fraudAlerts(ctx, url);
  if (get && p === 'licence-verifications') {
    const status = url.searchParams.get('status') ?? 'all';
    if (!['pending', 'approved', 'rejected', 'all'].includes(status)) {
      return bad('status_invalid');
    }
    const binds: unknown[] = [ctx.country];
    let sql = 'SELECT id, country_code, user_id, kind, status, badge_visible, reviewer_id, reason, created_at, updated_at ' +
      "FROM verification_reviews WHERE country_code = ? AND kind = 'licence'";
    if (status !== 'all') { sql += ' AND status = ?'; binds.push(status); }
    sql += ' ORDER BY updated_at DESC';
    return listRows(ctx, url, sql, binds, { status });
  }
  if (get && p === 'meetup-stake-disputes') {
    return listRows(ctx, url,
      'SELECT vs.viewing_id, vs.role, vs.country_code, vs.user_id, vs.amount, vs.status, vs.placed_at, ' +
      'va.listing_id, va.buyer_id, va.seller_id, va.status AS viewing_status ' +
      'FROM viewing_stakes vs JOIN viewing_appointments va ON va.id = vs.viewing_id ' +
      // Legacy settlement queue only: every unrefunded stake (held,
      // pending, disputed, even previously burned) is refunded.
      "WHERE vs.country_code = ? AND vs.status <> 'refunded' ORDER BY vs.placed_at DESC",
      [ctx.country]);
  }
  if (get && p === 'referrals') return adminReferrals(ctx, url);
  const referralReview = p.match(/^referrals\/([^/]+)\/review$/);
  if (referralReview) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return adminReferralReview(ctx, request, url, referralReview[1]!);
  }
  const coinsUser = p.match(/^coins\/users\/([^/]+)$/);
  if (coinsUser) {
    if (!get) return methodNotAllowed(['GET']);
    return adminCoinsUser(ctx, url, coinsUser[1]!);
  }
  if (get && p === 'data-integrity') return integrityRoute(ctx, request, url, null);
  if (method === 'POST' && ['data-integrity/repair', 'data-integrity/rollback'].includes(p)) {
    return integrityRoute(ctx, request, url, parts[1] as 'repair' | 'rollback');
  }
  if (method === 'DELETE' && p === 'demo-listings') return demoListingsDelete(ctx, request, url);
  if (method === 'POST' && p === 'theme') {
    const body = await readBody(request);
    if (!body) return bad('body_invalid');
    const countryError = bodyCountryError(ctx, url, body);
    if (countryError) return countryError;
    return configPut(ctx, env, 'theme', body, 'admin.theme.update');
  }

  // Config families.
  const configRoutes: Record<string, { key: string; methods: string[] }> = {
    'ai/config': { key: 'ai_config', methods: ['GET', 'PUT'] },
    'feature-flags': { key: 'feature_flags', methods: ['GET', 'PUT'] },
    'economy/config': { key: 'economy_config', methods: ['GET', 'PUT'] },
  };
  if (configRoutes[p]) {
    const { key, methods } = configRoutes[p]!;
    if (!methods.includes(method)) return methodNotAllowed(methods);
    if (method === 'GET') return configGet(ctx, env, key);
    const body = await readBody(request);
    if (!body) return bad('body_invalid');
    const countryError = bodyCountryError(ctx, url, body);
    if (countryError) return countryError;
    return configPut(ctx, env, key, body, `admin.${key}.update`);
  }
  if (parts[0] === 'controls' && parts.length === 2) {
    const key = parts[1]!;
    if (!/^[a-z0-9_-]{1,80}$/.test(key)) return bad('key_invalid');
    // Allowlist: an unknown key used to store an arbitrary
    // admin_controls row no reader would ever consume (legacy 404).
    if (![...SITE_CONTROL_KEYS, 'banner', 'site_banner', 'theme',
      'feature_flags', 'ai_config', 'economy_config',
      'referrals_config'].includes(key)) {
      return errorJson(404, 'control_unknown', 'control_unknown');
    }
    if (method === 'GET') return configGet(ctx, env, key);
    if (method === 'PUT') {
      const body = await readBody(request);
      if (!body) return bad('body_invalid');
      const countryError = bodyCountryError(ctx, url, body);
      if (countryError) return countryError;
      return configPut(ctx, env, key, body, 'admin.controls.update');
    }
    return methodNotAllowed(['GET', 'PUT']);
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
    return appealDecide(ctx, request, url, safeDecode(appealDecideMatch[2]!) ?? '',
      appealDecideMatch[1]!.startsWith('fraud') ? 'fraud' : 'listing');
  }
  const seriousnessPut = p.match(/^seriousness-appeals\/([^/]+)$/);
  if (method === 'PUT' && seriousnessPut) {
    return appealDecide(ctx, request, url, safeDecode(seriousnessPut[1]!) ?? '', 'seriousness');
  }
  if (get && p === 'chat-appeals') return chatAppealsList(ctx, url);
  const chatAppealDecideMatch =
    p.match(/^chat-appeals\/([^/]+)\/decide$/);
  if (method === 'POST' && chatAppealDecideMatch) {
    const body = await readBody(request);
    if (!body) return bad('body_invalid');
    const countryError = bodyCountryError(ctx, url, body);
    if (countryError) return countryError;
    const decision = typeof body.decision === 'string' ? body.decision
      : typeof body.status === 'string' ? body.status : '';
    const status = ['approve', 'approved', 'accept', 'accepted'].includes(decision)
      ? 'approved' as const
      : ['deny', 'denied', 'reject', 'rejected'].includes(decision)
        ? 'rejected' as const : null;
    if (!status) return bad('decision_invalid');
    const reason = str(body.reason, 500) ?? str(body.note, 500) ??
      str(body.reason_code, 64) ?? `admin.chat_appeals.${status}`;
    return chatAppealDecide(ctx,
      safeDecode(chatAppealDecideMatch[1]!) ?? '', status, reason, body);
  }
  const trace = p.match(/^fraud\/users\/([^/]+)\/trace$/);
  if (get && trace) return fraudTrace(ctx, url, safeDecode(trace[1]!) ?? '');
  const linksEnqueue = p.match(/^fraud\/users\/([^/]+)\/links\/enqueue$/);
  if (linksEnqueue) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return fraudLinksEnqueue(ctx, request, url,
      safeDecode(linksEnqueue[1]!) ?? '');
  }
  if (p === 'fraud/link-reviews') {
    if (!get) return methodNotAllowed(['GET']);
    return fraudLinkReviewsList(ctx, url);
  }
  const linkDecide = p.match(/^fraud\/link-reviews\/([^/]+)\/decide$/);
  if (linkDecide) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return fraudLinkReviewDecide(ctx, request, url,
      safeDecode(linkDecide[1]!) ?? '');
  }

  // Listing questions (moderator subset).
  if (get && p === 'listing-questions/pending') return questionsRoute(ctx, request, url, null, null);
  const question = p.match(/^listing-questions\/([^/]+)\/(approve|reject)$/);
  if (method === 'POST' && question) {
    return questionsRoute(ctx, request, url, safeDecode(question[1]!) ?? '', question[2]!);
  }

  // Listings (moderator subset).
  if (get && p === 'listings') return adminListings(ctx, url, false);
  if (get && p === 'listings/pending') return adminListings(ctx, url, true);
  if (get && p === 'listings/lifecycle') return listingLifecycle(ctx, url);
  if (method === 'POST' && p === 'listings/bulk-delete') return listingsBulkDelete(ctx, request, url);
  if (method === 'POST' && p === 'listings/bulk-hide') return listingsBulkHide(ctx, request, url);
  const listingAction = p.match(/^listings\/([^/]+)\/(approve|reject)$/);
  if (method === 'POST' && listingAction) {
    return listingDecide(ctx, request, url, safeDecode(listingAction[1]!) ?? '',
      listingAction[2] as 'approve' | 'reject');
  }
  const listingDelete = p.match(/^listings\/([^/]+)$/);
  if (method === 'DELETE' && listingDelete) {
    return listingDecide(ctx, request, url, safeDecode(listingDelete[1]!) ?? '', 'delete');
  }

  // Reports (moderator subset).
  if (get && p === 'reports') return reportsRoute(ctx, request, url, null, null, null);
  const reportSub = p.match(/^reports\/(center|funnel|keyword-evidence|listing-quality|search)$/);
  if (get && reportSub) {
    // Aggregate report families belong to admin-only tabs
    // (insights/reports_center/seo); moderators keep the reports
    // queue itself (list + status), not platform aggregates.
    if (ctx.role !== 'admin') {
      return errorJson(403, 'admin_required', 'admin_required');
    }
    return reportsRoute(ctx, request, url, reportSub[1]!, null, null);
  }
  const reportAction = p.match(/^reports\/([^/]+)\/status$/);
  if (method === 'POST' && reportAction) {
    return reportsRoute(ctx, request, url, null, safeDecode(reportAction[1]!) ?? '', 'status');
  }

  // Team + users.
  if (p === 'team') return teamRoute(ctx, request, url, null, false);
  if (method === 'POST' && p === 'team/grant-by-email') return teamRoute(ctx, request, url, null, true);
  const teamRole = p.match(/^team\/([^/]+)\/role$/);
  if (method === 'POST' && teamRole) {
    return teamRoute(ctx, request, url, safeDecode(teamRole[1]!) ?? '', false);
  }
  if (get && p === 'users') return usersList(ctx, url);
  if (get && p === 'users/deletion-queue') return deletionQueue(ctx);
  const userEraseMatch = p.match(/^users\/([^/]+)\/erase$/);
  if (method === 'POST' && userEraseMatch) {
    return userErase(ctx, env, request, url, safeDecode(userEraseMatch[1]!) ?? '');
  }
  const userAction = p.match(/^users\/([^/]+)\/(ban|unban)$/);
  if (method === 'POST' && userAction) {
    return userBan(ctx, request, url, safeDecode(userAction[1]!) ?? '', userAction[2] === 'ban');
  }
  const userVerification = p.match(/^users\/([^/]+)\/(identity-verification|licence-verification)$/);
  if (method === 'PUT' && userVerification) {
    return verificationPut(ctx, env, request, url, safeDecode(userVerification[1]!) ?? '',
      userVerification[2]!.startsWith('identity') ? 'identity' : 'licence');
  }
  const userGetMatch = p.match(/^users\/([^/]+)$/);
  if (get && userGetMatch) return userGet(ctx, safeDecode(userGetMatch[1]!) ?? '');

  // Not ours: later dispatchers own /api/admin/notifications/* and
  // /api/admin/seo (Phase 6/7). Returning notFoundRow() here swallowed
  // those 15 contract routes with a 404 before their handlers ran
  // (2026-12-22 broken-routes audit). Unknown admin paths fall through
  // to the guest gate / router tail like every other group.
  return null;
}
