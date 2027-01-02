// Earned-only referral coins (owner decision 2026-12-30, amending
// S06). Routes (the whole coin surface; see no-payments.ts):
//   GET    /api/coins/me | /api/coins/ledger
//   POST   /api/coins/spend
//   GET    /api/economy/config
//   GET    /api/referral/me, POST /api/referral/open
//   POST   /api/listings/{id}/boost, GET .../boost/quote,
//   DELETE /api/listings/{id}/boost (cancel, no refund)
//   POST   /api/analytics/events (never an economy surface)
//
// Product rules, hard:
//  * No payments/wallet/top-up/purchase/subscription/ads/affiliate/
//    stake/showcase, and no welcome/mission/publish/share rewards.
//    Coins are earned ONLY by inviting others: a fixed configured
//    amount to the referrer per QUALIFIED referral. The invitee
//    earns nothing for being invited.
//  * Spend only on upgrading/featuring the earner's OWN active
//    listing (server-priced packages). No transfer, no cash-out.
//  * Legacy ledger rows are frozen: the spendable balance counts
//    only post-epoch (migration 0051) referral credits minus
//    boost/feature spends and expiry debits, per account country.
//  * Ledger integrity: coins_ledger is the truth (no balance
//    column). Every credit/spend/expiry is ONE D1 batch whose
//    INSERT ... SELECT computes balance_after from the epoch SUM
//    and is gated (monthly caps for credits, balance >= cost and
//    listing still own+active for spends), so the balance can
//    never go negative and a partial write cannot land. Audit +
//    notification rows land in the same batch, gated on the
//    ledger row. Idempotency keys are namespaced per user+purpose;
//    replay with the same payload returns the original row, a
//    different payload is 409 idempotency_conflict.
//  * Qualification (anti-fake): invitee linked within the signup
//    window, account age >= qualify_days, BOTH accounts verified
//    (email/phone/identity) and active, invitee published >= 1
//    approved listing, monthly caps (coins + qualified count).
//    Suspicious patterns flag the event for HUMAN review
//    (review_status='flagged'): no credit, no auto-ban, admin
//    approve/reject in phase5-admin. Self/duplicate/foreign-country
//    referrals are rejected outright. Risk signals also cover
//    shared session IP hash, an invitee IP cluster under one
//    referrer, email-alias duplicates (+tag / Gmail dots) and
//    disposable invitee domains; both accounts must be at
//    least qualify_days old, and a lifetime earn cap bounds
//    a slow-drip farm that stays under every monthly cap.
//  * Coin lots expire after coins_expiry_days: the sweep (cron +
//    lazy on balance reads) debits only each lot's unspent FIFO
//    remainder and notifies; expiring-soon is reported + notified
//    inside the warning window.
//  * Isolation: private surfaces use the ACCOUNT country (a
//    differing client country is 409 country_switch_required);
//    foreign entities are plain 404s. Guests get 401 on private
//    routes; a supplied-but-invalid token never downgrades to
//    guest on public routes.
import { DEMO_LISTING_CODE, isDemoListing } from './demo-guard.ts';
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import {
  dbNotConfigured, isActor, requireActor, resolveRequestCountry,
  type Actor,
} from './listings-routes.ts';
import { dbForCountry, isSupportedCountry } from './logic.mjs';
import { economyGate } from './no-payments.ts';

export const PHASE5_COINS_ROUTES = [
  'GET /api/coins/me',
  'GET /api/coins/ledger',
  'POST /api/coins/spend',
  'GET /api/economy/config',
  'GET /api/referral/me',
  'POST /api/referral/open',
  'POST /api/listings/{id}/boost',
  'GET /api/listings/{id}/boost/quote',
  'DELETE /api/listings/{id}/boost',
  'POST /api/analytics/events',
] as const;

type Body = Record<string, unknown>;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Earned-upgrade stacking ceiling: boosted_until may reach at
 *  most 30 days past the spend moment (see spendOnListing). */
export const MAX_BOOST_STACK_MS = 30 * DAY_MS;
const err = (status: number, code: string, extra: Body = {}): Response =>
  errorJson(status, code, code, extra);
const iso = (ms: number): string => new Date(ms).toISOString();
const newId = (): string => crypto.randomUUID();

// --- config -----------------------------------------------------------------

export interface BoostProduct {
  id: string;
  kind: 'boost' | 'feature';
  cost: number;
  duration_hours: number;
  strength: number;
}
export interface CoinsConfig {
  referral_coins: number;
  referral_qualify_days: number;
  referral_link_window_days: number;
  referral_monthly_cap: number;
  referral_monthly_qualified_cap: number;
  monthly_earn_cap: number;
  referral_lifetime_cap: number;
  coins_expiry_days: number;
  coins_expiry_warning_days: number;
  referral_enabled: boolean;
  concurrent_featured_limit: number;
  boost_products: BoostProduct[];
  /** Spendable-balance epoch (migration 0051); 0 = not stamped. */
  epoch_ms: number;
}
const DEFAULT_CONFIG: CoinsConfig = {
  referral_coins: 20,
  referral_qualify_days: 7,
  referral_link_window_days: 30,
  referral_monthly_cap: 200,
  referral_monthly_qualified_cap: 10,
  monthly_earn_cap: 600,
  referral_lifetime_cap: 600,
  coins_expiry_days: 180,
  coins_expiry_warning_days: 14,
  referral_enabled: true,
  concurrent_featured_limit: 3,
  boost_products: [
    { id: 'boost_24h', kind: 'boost', cost: 10, duration_hours: 24, strength: 1 },
    { id: 'feature_1h', kind: 'feature', cost: 15, duration_hours: 1, strength: 1 },
    { id: 'feature_24h', kind: 'feature', cost: 30, duration_hours: 24, strength: 2 },
  ],
  epoch_ms: 0,
};
const INT_CONFIG_RANGES: Record<string, [number, number]> = {
  referral_coins: [0, 10000],
  referral_qualify_days: [0, 365],
  referral_link_window_days: [1, 365],
  referral_monthly_cap: [0, 1000000],
  referral_monthly_qualified_cap: [0, 100000],
  monthly_earn_cap: [1, 1000000],
  referral_lifetime_cap: [0, 1000000],
  coins_expiry_days: [1, 3650],
  coins_expiry_warning_days: [0, 90],
  concurrent_featured_limit: [1, 50],
};
/** Admin-writable keys. Everything else (welcome/publish/share/
 *  milestone/money/epoch keys) is rejected, never stored. */
export const COINS_CONFIG_KEYS = [
  ...Object.keys(INT_CONFIG_RANGES), 'referral_enabled', 'boost_products',
] as const;

function isStrictInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) &&
    v >= min && v <= max;
}

function validBoostProducts(raw: unknown): BoostProduct[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 20) return null;
  const out: BoostProduct[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const p = item as Body;
    if (Object.keys(p).some((k) =>
      !['id', 'kind', 'cost', 'cost_coins', 'duration_hours', 'strength']
        .includes(k))) return null;
    if (typeof p.id !== 'string' || !/^[a-z0-9_]{2,64}$/.test(p.id)) return null;
    if (seen.has(p.id)) return null;
    seen.add(p.id);
    if (p.kind !== 'boost' && p.kind !== 'feature') return null;
    const cost = p.cost ?? p.cost_coins;
    if (p.cost !== undefined && p.cost_coins !== undefined &&
        p.cost !== p.cost_coins) return null;
    if (!isStrictInt(cost, 1, 100000)) return null;
    if (!isStrictInt(p.duration_hours, 1, 24 * 30)) return null;
    const strength = p.strength === undefined ? 1 : p.strength;
    if (!isStrictInt(strength, 1, 10)) return null;
    out.push({
      id: p.id, kind: p.kind, cost,
      duration_hours: p.duration_hours, strength,
    });
  }
  return out;
}

/** Validate an admin config patch; returns clean entries or null.
 *  Shared with phase5-admin so write/read rules can never drift. */
export function validateCoinsConfigPatch(
  raw: unknown,
): [string, unknown][] | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entries: [string, unknown][] = [];
  for (const [k, v] of Object.entries(raw as Body)) {
    if (['reason', 'country', 'country_code', 'cc'].includes(k)) continue;
    if (k === 'boost_products' || k === 'packages') {
      const products = validBoostProducts(v);
      if (!products) return null;
      entries.push(['boost_products', products]);
      continue;
    }
    if (k === 'referral_enabled') {
      if (typeof v !== 'boolean') return null;
      entries.push([k, v]);
      continue;
    }
    const range = INT_CONFIG_RANGES[k];
    if (!range || !isStrictInt(v, range[0], range[1])) return null;
    entries.push([k, v]);
  }
  return entries.length ? entries : null;
}

/** Code defaults <- per-country economy_config overrides (0018).
 *  Invalid stored values fall back to the default, never break reads.
 *  The epoch key is read here but is not admin-writable. */
export async function loadCoinsConfig(
  db: D1Database | null, country: string,
): Promise<CoinsConfig> {
  const cfg: CoinsConfig = {
    ...DEFAULT_CONFIG,
    boost_products: DEFAULT_CONFIG.boost_products.map((p) => ({ ...p })),
  };
  if (!db) return cfg;
  let results: { key: string; value_json: string }[] = [];
  try {
    const out = await db.prepare(
      'SELECT key, value_json FROM economy_config WHERE country_code = ?',
    ).bind(country).all<{ key: string; value_json: string }>();
    if (Array.isArray(out.results)) results = out.results;
  } catch {
    return cfg; // economy_config not migrated yet: code defaults
  }
  for (const row of results) {
    if (!row || typeof row !== 'object' || typeof row.key !== 'string' ||
        typeof row.value_json !== 'string' || row.value_json.length > 65536) {
      continue;
    }
    let value: unknown;
    try { value = JSON.parse(row.value_json); } catch { continue; }
    if (row.key === 'referral_coins_epoch_ms') {
      if (isStrictInt(value, 0, Number.MAX_SAFE_INTEGER)) {
        cfg.epoch_ms = value;
      }
      continue;
    }
    if (row.key === 'boost_products') {
      const products = validBoostProducts(value);
      if (products) cfg.boost_products = products;
      continue;
    }
    if (row.key === 'referral_enabled') {
      if (typeof value === 'boolean') cfg.referral_enabled = value;
      continue;
    }
    const range = INT_CONFIG_RANGES[row.key];
    if (range && isStrictInt(value, range[0], range[1])) {
      (cfg as unknown as Record<string, unknown>)[row.key] = value;
    }
  }
  return cfg;
}

function publicPackages(cfg: CoinsConfig): Body[] {
  return cfg.boost_products.map((p) => ({
    id: p.id, kind: p.kind, cost: p.cost, cost_coins: p.cost,
    duration_hours: p.duration_hours, strength: p.strength,
  }));
}

// --- input validation -------------------------------------------------------

const UNSAFE_TEXT_RE =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
function strictString(
  v: unknown, min: number, max: number, pattern?: RegExp,
): string | null {
  if (typeof v !== 'string') return null;
  if (v !== v.trim() || UNSAFE_TEXT_RE.test(v)) return null;
  if (v.length < min || v.length > max) return null;
  if (pattern && !pattern.test(v)) return null;
  return v;
}
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const safeId = (v: unknown, min = 1, max = 128): string | null =>
  strictString(v, min, max, ID_RE);
function echoSafe(v: unknown): string {
  return typeof v === 'string'
    ? v.replace(new RegExp(UNSAFE_TEXT_RE.source, 'g'), '').slice(0, 64)
    : '';
}
const MAX_TS = 253402300799999;
const safeTs = (v: unknown): v is number => isStrictInt(v, 0, MAX_TS);
const safeCount = (v: unknown): number =>
  isStrictInt(v, 0, Number.MAX_SAFE_INTEGER) ? v : 0;
const safeSigned = (v: unknown): number =>
  isStrictInt(v, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) ? v : 0;
function changesOf(result: unknown): number {
  if (!result || typeof result !== 'object') return 0;
  const meta = (result as Body).meta;
  if (!meta || typeof meta !== 'object') return 0;
  const changes = (meta as Body).changes;
  return isStrictInt(changes, 0, Number.MAX_SAFE_INTEGER) ? changes : 0;
}
const batchChanges = (results: unknown, index: number): number =>
  Array.isArray(results) ? changesOf(results[index]) : 0;
const IDEMPOTENCY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

async function readOptionalBody(request: Request): Promise<Body | null> {
  try {
    let text: string;
    if (request.body) {
      const reader = request.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > 65536) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
      const buf = new Uint8Array(total);
      let off = 0;
      for (const chunk of chunks) { buf.set(chunk, off); off += chunk.length; }
      text = new TextDecoder().decode(buf);
    } else {
      text = await request.text();
      if (new TextEncoder().encode(text).length > 65536) return null;
    }
    if (text.trim() === '') return {};
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Body) : null;
  } catch {
    return null;
  }
}

function unknownFields(body: Body, allowed: string[]): string[] {
  const ok = new Set([...allowed, 'country', 'country_code', 'cc']);
  return Object.keys(body).filter((k) => !ok.has(k))
    .slice(0, 20).map(echoSafe);
}

const COUNTRY_FIELDS = ['country', 'country_code', 'cc'] as const;
function collectCountries(url: URL | null, body: Body | null): unknown[] {
  const values: unknown[] = [];
  if (url) {
    for (const name of COUNTRY_FIELDS) {
      for (const value of url.searchParams.getAll(name)) values.push(value);
    }
  }
  if (body) {
    for (const name of COUNTRY_FIELDS) {
      if (body[name] !== undefined) values.push(body[name]);
    }
  }
  return values;
}
function validateCountries(
  values: unknown[], expected: string | null,
): Response | null {
  const seen = new Set<string>();
  for (const raw of values) {
    if (raw === undefined || raw === null || raw === '') continue;
    if (typeof raw !== 'string' || raw !== raw.trim() ||
        UNSAFE_TEXT_RE.test(raw) || raw.length > 8) {
      return err(400, 'country_unsupported', { country: echoSafe(raw) });
    }
    const cc = raw.toUpperCase();
    if (!isSupportedCountry(cc)) {
      return err(400, 'country_unsupported', { country: echoSafe(cc) });
    }
    seen.add(cc);
  }
  if (seen.size > 1) {
    return err(400, 'country_conflict', { countries: [...seen] });
  }
  const [only] = [...seen];
  if (expected !== null && only !== undefined && only !== expected) {
    return err(409, 'country_switch_required', {
      country: only, account_country: expected,
    });
  }
  return null;
}
const queryCountryMismatch = (actor: Actor, url: URL): Response | null =>
  validateCountries(collectCountries(url, null), actor.user.country_code);
const requestCountryMismatch = (
  actor: Actor, url: URL, body: Body,
): Response | null => validateCountries(
  collectCountries(url, body), actor.user.country_code,
);

function intParam(
  url: URL, name: string, fallback: number, min: number, max: number,
): number | 'invalid' {
  const all = url.searchParams.getAll(name);
  if (all.length > 1) return 'invalid';
  const raw = all[0] ?? null;
  if (raw === null || raw === '') return fallback;
  if (!/^-?\d+$/.test(raw)) return 'invalid';
  return Math.max(min, Math.min(max, Number(raw)));
}

async function optionalPrivate(
  request: Request, env: Env, pathname: string,
): Promise<Actor | null | { error: Response }> {
  if (!request.headers.get('authorization')) return null;
  const actor = await requireActor(request, env, 'personal', pathname);
  if (isActor(actor) && (!actor.user || safeId(actor.user.id) === null ||
      typeof actor.user.country_code !== 'string' ||
      !isSupportedCountry(actor.user.country_code) || !actor.db)) {
    return { error: err(500, 'internal_error') };
  }
  return isActor(actor) ? actor : actor;
}

// --- ledger core ------------------------------------------------------------

/** Reasons that make up the spendable referral-era balance. Every
 *  other legacy reason (welcome/mission/publish/admin/stake/...) is
 *  frozen audit history and can never fund a spend. */
export const SPENDABLE_REASONS = [
  'referral', 'boost_spend', 'feature_spend', 'expiry',
  'referral_clawback', 'referral_clawback_reversal',
] as const;
const SPENDABLE_SQL =
  "reason IN ('referral', 'boost_spend', 'feature_spend', 'expiry', " +
  "'referral_clawback', 'referral_clawback_reversal')";

interface LedgerRow {
  id: string;
  user_id: string;
  country_code: string;
  delta: number;
  balance_after: number;
  reason: string;
  ref_type: string | null;
  ref_id: string | null;
  idempotency_key: string;
  created_at: number;
  expires_at: number | null;
  meta_json: string;
}
const LEDGER_COLUMNS =
  'id, user_id, country_code, delta, balance_after, reason, ref_type, ' +
  'ref_id, idempotency_key, created_at, expires_at, meta_json';

function validLedgerRow(
  row: unknown, userId?: string, country?: string,
): row is LedgerRow {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  const r = row as LedgerRow;
  return safeId(r.id) !== null &&
    safeId(r.user_id) !== null &&
    (userId === undefined || r.user_id === userId) &&
    typeof r.country_code === 'string' && isSupportedCountry(r.country_code) &&
    (country === undefined || r.country_code === country) &&
    isStrictInt(r.delta, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) &&
    r.delta !== 0 &&
    isStrictInt(r.balance_after, 0, Number.MAX_SAFE_INTEGER) &&
    typeof r.reason === 'string' && /^[a-z_]{1,64}$/.test(r.reason) &&
    (r.ref_type === null || safeId(r.ref_type, 1, 64) !== null) &&
    (r.ref_id === null || safeId(r.ref_id) !== null) &&
    typeof r.idempotency_key === 'string' &&
    r.idempotency_key.length >= 1 && r.idempotency_key.length <= 256 &&
    !UNSAFE_TEXT_RE.test(r.idempotency_key) &&
    safeTs(r.created_at) &&
    (r.expires_at === null || r.expires_at === undefined ||
      safeTs(r.expires_at)) &&
    (r.meta_json === undefined ||
      (typeof r.meta_json === 'string' && r.meta_json.length <= 4096));
}
function ledgerMeta(row: LedgerRow): Body {
  try {
    const parsed: unknown = JSON.parse(row.meta_json ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Body) : {};
  } catch {
    return {};
  }
}
function publicLedgerRow(row: LedgerRow): Body {
  const meta = ledgerMeta(row);
  return {
    id: row.id,
    delta: row.delta,
    amount: row.delta,
    balance_after: row.balance_after,
    after_balance: row.balance_after,
    reason: row.reason,
    purpose: row.reason,
    type: row.delta > 0 ? 'earn' : 'spend',
    status: 'completed',
    ref_type: row.ref_type,
    ref_id: row.ref_id,
    country_code: row.country_code,
    ...(typeof meta.product_id === 'string'
      ? { product_id: meta.product_id } : {}),
    ...(row.expires_at ? { expires_at: iso(row.expires_at) } : {}),
    created_at: iso(row.created_at),
    created_at_ms: row.created_at,
  };
}

/** Spendable balance: post-epoch referral credits minus upgrade
 *  spends/expiry, in the account country only. Never negative in
 *  any write path; a corrupt negative sum reads as 0. */
export async function coinsBalance(
  db: D1Database, userId: string, country: string, epochMs: number,
): Promise<number> {
  const row = await db.prepare(
    'SELECT COALESCE(SUM(delta), 0) AS balance FROM coins_ledger ' +
    `WHERE user_id = ? AND country_code = ? AND ${SPENDABLE_SQL} ` +
    'AND created_at >= ?',
  ).bind(userId, country, epochMs).first<{ balance: number }>();
  return Math.max(0, safeSigned(row?.balance));
}

async function ledgerByKey(
  db: D1Database, idempotencyKey: string,
): Promise<LedgerRow | null> {
  return db.prepare(
    `SELECT ${LEDGER_COLUMNS} FROM coins_ledger WHERE idempotency_key = ?`,
  ).bind(idempotencyKey).first<LedgerRow>();
}

function auditStmt(
  db: D1Database, country: string, actorId: string,
  actorKind: 'user' | 'admin' | 'system', action: string,
  targetType: string, targetId: string, details: Body, now: number,
  gateLedgerId?: string,
): D1PreparedStatement {
  const sql =
    'INSERT INTO audit_log (id, country_code, actor_id, actor_kind, action, ' +
    'target_type, target_id, details_json, created_at) ' +
    (gateLedgerId
      ? 'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS ' +
        '(SELECT 1 FROM coins_ledger WHERE id = ?)'
      : 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const values: unknown[] = [
    newId(), country, actorId, actorKind, action,
    targetType, targetId, JSON.stringify(details), now,
  ];
  if (gateLedgerId) values.push(gateLedgerId);
  return db.prepare(sql).bind(...values);
}

function notifyStmt(
  db: D1Database,
  opts: {
    userId: string; country: string; kind: string; params: Body;
    deepLink: string; dedupeKey: string; now: number;
    gateLedgerId?: string;
  },
): D1PreparedStatement {
  // Vacation pause (post-770 audit): coins kinds are non-essential,
  // so this direct insert honors pause_notifications like
  // notifyUser does instead of landing during vacation.
  const sql =
    'INSERT OR IGNORE INTO notifications (id, user_id, country_code, kind, ' +
    'title_key, body_key, params_json, deep_link, dedupe_key, created_at) ' +
    'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (' +
    'SELECT 1 FROM user_vacation_modes v WHERE v.user_id = ? ' +
    'AND v.country_code = ? AND v.active = 1 ' +
    'AND v.pause_notifications = 1 AND v.ends_at > ?)' +
    (opts.gateLedgerId
      ? ' AND EXISTS (SELECT 1 FROM coins_ledger WHERE id = ?)'
      : '');
  const values: unknown[] = [
    newId(), opts.userId, opts.country, opts.kind,
    `notifications.${opts.kind}.title`, `notifications.${opts.kind}.body`,
    JSON.stringify(opts.params), opts.deepLink, opts.dedupeKey, opts.now,
    opts.userId, opts.country, opts.now,
  ];
  if (opts.gateLedgerId) values.push(opts.gateLedgerId);
  return db.prepare(sql).bind(...values);
}

// --- coin lot expiry (FIFO) -------------------------------------------------

interface LotRow {
  id: string; delta: number; reason: string;
  created_at: number; expires_at: number | null;
}

/** FIFO lot state for one user: referral credits are lots, spends
 *  and expiry debits consume the oldest lots first. Returns the
 *  unspent remainder of lots already expired at `now` (to debit)
 *  and of lots expiring inside the warning window (to report). */
async function lotState(
  db: D1Database, userId: string, country: string,
  cfg: CoinsConfig, now: number,
): Promise<{
  expired: { lotId: string; amount: number }[];
  expiringSoon: number; expiringSoonEarliest: number | null;
}> {
  const { results } = await db.prepare(
    'SELECT id, delta, reason, created_at, expires_at FROM coins_ledger ' +
    `WHERE user_id = ? AND country_code = ? AND ${SPENDABLE_SQL} ` +
    'AND created_at >= ? ORDER BY created_at ASC, id ASC LIMIT 5000',
  ).bind(userId, country, cfg.epoch_ms).all<LotRow>();
  const lots: { id: string; remaining: number; expiresAt: number }[] = [];
  for (const row of (Array.isArray(results) ? results : [])) {
    if (!row || typeof row !== 'object' || safeId(row.id) === null ||
        !isStrictInt(row.delta, -Number.MAX_SAFE_INTEGER,
          Number.MAX_SAFE_INTEGER) || row.delta === 0 ||
        !safeTs(row.created_at)) {
      continue; // garbage rows never move lots
    }
    if (row.delta > 0) {
      const expiresAt = safeTs(row.expires_at)
        ? row.expires_at
        : row.created_at + cfg.coins_expiry_days * DAY_MS;
      lots.push({ id: row.id, remaining: row.delta, expiresAt });
    } else {
      let consume = -row.delta;
      for (const lot of lots) {
        if (consume <= 0) break;
        const take = Math.min(lot.remaining, consume);
        lot.remaining -= take;
        consume -= take;
      }
    }
  }
  const warnUntil = now + cfg.coins_expiry_warning_days * DAY_MS;
  const expired: { lotId: string; amount: number }[] = [];
  let expiringSoon = 0;
  let expiringSoonEarliest: number | null = null;
  for (const lot of lots) {
    if (lot.remaining <= 0) continue;
    if (lot.expiresAt <= now) {
      expired.push({ lotId: lot.id, amount: lot.remaining });
    } else if (lot.expiresAt <= warnUntil) {
      expiringSoon += lot.remaining;
      if (expiringSoonEarliest === null ||
          lot.expiresAt < expiringSoonEarliest) {
        expiringSoonEarliest = lot.expiresAt;
      }
    }
  }
  return { expired, expiringSoon, expiringSoonEarliest };
}

/** Debit every expired lot remainder for one user, idempotently
 *  (key expiry:{lotId}), each gated on the live balance so the
 *  balance can never go negative; notify once per lot. */
export async function expireCoinsForUser(
  db: D1Database, userId: string, country: string,
  cfg: CoinsConfig, now: number = Date.now(),
): Promise<number> {
  const { expired } = await lotState(db, userId, country, cfg, now);
  let debited = 0;
  for (const lot of expired) {
    const key = `expiry:${lot.lotId}`;
    const ledgerId = newId();
    const results = await db.batch([
      db.prepare(
        'INSERT INTO coins_ledger (id, user_id, country_code, delta, ' +
        'balance_after, reason, ref_type, ref_id, idempotency_key, ' +
        'created_at, expires_at, meta_json) ' +
        'SELECT ?, ?, ?, ?, ' +
        '(SELECT COALESCE(SUM(delta), 0) FROM coins_ledger ' +
        `WHERE user_id = ? AND country_code = ? AND ${SPENDABLE_SQL} ` +
        'AND created_at >= ?) - ?, ' +
        "'expiry', 'coins_ledger', ?, ?, ?, NULL, ? " +
        'WHERE (SELECT COALESCE(SUM(delta), 0) FROM coins_ledger ' +
        `WHERE user_id = ? AND country_code = ? AND ${SPENDABLE_SQL} ` +
        'AND created_at >= ?) >= ? ' +
        'AND NOT EXISTS (SELECT 1 FROM coins_ledger ' +
        'WHERE idempotency_key = ?)',
      ).bind(
        ledgerId, userId, country, -lot.amount,
        userId, country, cfg.epoch_ms, lot.amount,
        lot.lotId, key, now, JSON.stringify({ lot_id: lot.lotId }),
        userId, country, cfg.epoch_ms, lot.amount, key,
      ),
      auditStmt(db, country, userId, 'system', 'coins.expired',
        'coins_ledger', ledgerId, { amount: lot.amount, lot_id: lot.lotId },
        now, ledgerId),
      notifyStmt(db, {
        userId, country, kind: 'coins_expired',
        params: { amount: lot.amount },
        deepLink: '/coins', dedupeKey: `coins_expired:${lot.lotId}`,
        now, gateLedgerId: ledgerId,
      }),
    ]);
    if (batchChanges(results, 0) > 0) debited += lot.amount;
  }
  return debited;
}

/** Country sweep for cron: expire lots + warn inside the window.
 *  Bounded; every write is idempotent, so re-runs are no-ops. */
export async function expireReferralCoins(
  db: D1Database, country: string, cfg: CoinsConfig,
  now: number = Date.now(),
): Promise<{ coins_expired: number; warnings_sent: number }> {
  let coinsExpired = 0;
  let warningsSent = 0;
  const { results } = await db.prepare(
    'SELECT DISTINCT user_id FROM coins_ledger ' +
    "WHERE country_code = ? AND reason = 'referral' AND delta > 0 " +
    'AND created_at >= ? AND COALESCE(expires_at, created_at + ?) <= ? ' +
    'LIMIT 200',
  ).bind(
    country, cfg.epoch_ms, cfg.coins_expiry_days * DAY_MS,
    now + cfg.coins_expiry_warning_days * DAY_MS,
  ).all<{ user_id: string }>();
  for (const row of (Array.isArray(results) ? results : [])) {
    if (!row || safeId(row.user_id) === null) continue;
    try {
      coinsExpired += await expireCoinsForUser(
        db, row.user_id, country, cfg, now);
      const state = await lotState(db, row.user_id, country, cfg, now);
      if (state.expiringSoon > 0 && state.expiringSoonEarliest !== null) {
        const res = await notifyStmt(db, {
          userId: row.user_id, country, kind: 'coins_expiring_soon',
          params: {
            amount: state.expiringSoon,
            expires_at: iso(state.expiringSoonEarliest),
          },
          deepLink: '/coins',
          dedupeKey:
            `coins_expiring:${row.user_id}:${state.expiringSoonEarliest}`,
          now,
        }).run();
        warningsSent += changesOf(res);
      }
    } catch {
      continue; // one bad user retries next sweep
    }
  }
  return { coins_expired: coinsExpired, warnings_sent: warningsSent };
}


// --- referral clawback (2026-12-31) ------------------------------------------

/** A credited invitee who is later banned/deleted by a HUMAN
 *  decision (never an automatic ban -- this sweep only reacts to a
 *  status a human/admin or the account owner already set) loses
 *  the referrer their credit, inside 180 days of qualification
 *  (the coin-lot lifetime). Suspended invitees are NOT clawed
 *  back: suspension is temporary and reviewable. The debit is the
 *  credit minus any portion that already expired unused (that
 *  portion gave no benefit; debiting it again would double-count).
 *  If the coins were already spent, the balance goes negative as
 *  a debt future referral credits repay first (spend gate sums the
 *  ledger, display clamps at 0); balance_after stays >= 0 per the
 *  ledger CHECK. A human unban reverses a ban-caused clawback
 *  exactly once; a deleted invitee never reverses. Idempotent via
 *  clawback:{eventId} / clawback-reversal:{eventId} keys and the
 *  referral_events.clawed_back_at stamp (migration 0075); a
 *  pre-0075 database simply has nothing to sweep yet. */
export const CLAWBACK_WINDOW_MS = 180 * DAY_MS;
export async function clawbackReferralCoins(
  db: D1Database, country: string, cfg: CoinsConfig,
  now: number = Date.now(),
): Promise<{ clawed_back: number; coins_clawed: number; reversed: number }> {
  const out = { clawed_back: 0, coins_clawed: 0, reversed: 0 };
  interface Cand {
    id: string; referrer_id: string; invitee_id: string;
    invitee_status: string; invitee_deleted_at: number | null;
    credit_id: string; credit_delta: number; expired_portion: number;
  }
  let candidates: Cand[] = [];
  try {
    const { results } = await db.prepare(
      'SELECT e.id, e.referrer_id, e.invitee_id, ' +
      'inv.status AS invitee_status, ' +
      'inv.deleted_at AS invitee_deleted_at, ' +
      'c.id AS credit_id, c.delta AS credit_delta, ' +
      'COALESCE((SELECT SUM(-x.delta) FROM coins_ledger x ' +
      "WHERE x.user_id = e.referrer_id AND x.country_code = e.country_code " +
      "AND x.reason = 'expiry' " +
      "AND json_extract(x.meta_json, '$.lot_id') = c.id), 0) " +
      'AS expired_portion ' +
      'FROM referral_events e ' +
      'JOIN users inv ON inv.id = e.invitee_id ' +
      'JOIN coins_ledger c ON c.idempotency_key = ' +
      "'referral:' || e.id || ':referrer' " +
      "WHERE e.country_code = ? AND e.status = 'qualified' " +
      'AND e.clawed_back_at IS NULL ' +
      'AND e.qualified_at IS NOT NULL AND e.qualified_at >= ? ' +
      'AND c.created_at >= ? AND c.delta > 0 ' +
      "AND (inv.status IN ('banned', 'deleted') " +
      'OR inv.deleted_at IS NOT NULL) ' +
      'ORDER BY e.qualified_at ASC LIMIT 50',
    ).bind(country, now - CLAWBACK_WINDOW_MS, cfg.epoch_ms)
      .all<Cand>();
    if (Array.isArray(results)) candidates = results;
  } catch {
    return out; // pre-0075 schema: nothing to claw back yet
  }
  for (const ev of candidates) {
    if (!ev || safeId(ev.id) === null ||
        safeId(ev.referrer_id) === null ||
        safeId(ev.credit_id) === null ||
        !isStrictInt(ev.credit_delta, 1, 1000000)) continue;
    const reason = ev.invitee_status === 'banned' &&
        ev.invitee_deleted_at === null
      ? 'invitee_banned' : 'invitee_deleted';
    const expired = Math.max(0, Math.min(ev.credit_delta,
      Math.trunc(Number(ev.expired_portion) || 0)));
    const debit = ev.credit_delta - expired;
    try {
      if (debit <= 0) {
        // Whole credit already expired unused: stamp only, no
        // ledger movement (delta <> 0 law).
        const res = await db.prepare(
          'UPDATE referral_events SET clawed_back_at = ?, ' +
          'clawback_reason = ? WHERE id = ? AND country_code = ? ' +
          'AND clawed_back_at IS NULL',
        ).bind(now, reason, ev.id, country).run();
        if (changesOf(res) > 0) out.clawed_back += 1;
        continue;
      }
      const key = `clawback:${ev.id}`;
      const ledgerId = newId();
      const batch = await db.batch([
        db.prepare(
          'INSERT INTO coins_ledger (id, user_id, country_code, delta, ' +
          'balance_after, reason, ref_type, ref_id, idempotency_key, ' +
          'created_at, expires_at, meta_json) ' +
          'SELECT ?, ?, ?, ?, ' +
          'MAX((SELECT COALESCE(SUM(delta), 0) FROM coins_ledger ' +
          `WHERE user_id = ? AND country_code = ? AND ${SPENDABLE_SQL} ` +
          'AND created_at >= ?) - ?, 0), ' +
          "'referral_clawback', 'referral_event', ?, ?, ?, NULL, ? " +
          'WHERE NOT EXISTS (SELECT 1 FROM coins_ledger ' +
          'WHERE idempotency_key = ?) ' +
          'AND EXISTS (SELECT 1 FROM referral_events ' +
          'WHERE id = ? AND country_code = ? ' +
          'AND clawed_back_at IS NULL)',
        ).bind(
          ledgerId, ev.referrer_id, country, -debit,
          ev.referrer_id, country, cfg.epoch_ms, debit,
          ev.id, key, now,
          JSON.stringify({
            referral_event_id: ev.id, credit_ledger_id: ev.credit_id,
            expired_portion: expired, reason,
          }),
          key, ev.id, country,
        ),
        db.prepare(
          'UPDATE referral_events SET clawed_back_at = ?, ' +
          'clawback_reason = ? WHERE id = ? AND country_code = ? ' +
          'AND clawed_back_at IS NULL AND EXISTS ' +
          '(SELECT 1 FROM coins_ledger WHERE id = ?)',
        ).bind(now, reason, ev.id, country, ledgerId),
        auditStmt(db, country, ev.referrer_id, 'system',
          'coins.referral_clawback', 'referral_event', ev.id,
          { amount: debit, reason, expired_portion: expired },
          now, ledgerId),
        notifyStmt(db, {
          userId: ev.referrer_id, country, kind: 'coins_clawback',
          params: { amount: debit },
          deepLink: '/coins', dedupeKey: `coins_clawback:${ev.id}`,
          now, gateLedgerId: ledgerId,
        }),
      ]);
      if (batchChanges(batch, 0) > 0) {
        out.clawed_back += 1;
        out.coins_clawed += debit;
      }
    } catch { continue; }
  }
  // Human unban reverses a ban-caused clawback exactly once.
  interface Rev {
    id: string; referrer_id: string; claw_delta: number;
  }
  let reversals: Rev[] = [];
  try {
    const { results } = await db.prepare(
      'SELECT e.id, e.referrer_id, c.delta AS claw_delta ' +
      'FROM referral_events e ' +
      'JOIN users inv ON inv.id = e.invitee_id ' +
      'JOIN coins_ledger c ON c.idempotency_key = ' +
      "'clawback:' || e.id " +
      "WHERE e.country_code = ? AND e.status = 'qualified' " +
      "AND e.clawback_reason = 'invitee_banned' " +
      "AND inv.status = 'active' AND inv.deleted_at IS NULL " +
      'AND c.delta < 0 ORDER BY e.clawed_back_at ASC LIMIT 50',
    ).bind(country).all<Rev>();
    if (Array.isArray(results)) reversals = results;
  } catch { return out; }
  for (const ev of reversals) {
    if (!ev || safeId(ev.id) === null ||
        safeId(ev.referrer_id) === null ||
        !isStrictInt(ev.claw_delta, -1000000, -1)) continue;
    const amount = -ev.claw_delta;
    const key = `clawback-reversal:${ev.id}`;
    const ledgerId = newId();
    try {
      const batch = await db.batch([
        db.prepare(
          'INSERT INTO coins_ledger (id, user_id, country_code, delta, ' +
          'balance_after, reason, ref_type, ref_id, idempotency_key, ' +
          'created_at, expires_at, meta_json) ' +
          'SELECT ?, ?, ?, ?, ' +
          'MAX((SELECT COALESCE(SUM(delta), 0) FROM coins_ledger ' +
          `WHERE user_id = ? AND country_code = ? AND ${SPENDABLE_SQL} ` +
          'AND created_at >= ?) + ?, 0), ' +
          "'referral_clawback_reversal', 'referral_event', ?, ?, ?, ?, ? " +
          'WHERE NOT EXISTS (SELECT 1 FROM coins_ledger ' +
          'WHERE idempotency_key = ?)',
        ).bind(
          ledgerId, ev.referrer_id, country, amount,
          ev.referrer_id, country, cfg.epoch_ms, amount,
          ev.id, key, now, now + cfg.coins_expiry_days * DAY_MS,
          JSON.stringify({ referral_event_id: ev.id }),
          key,
        ),
        db.prepare(
          'UPDATE referral_events SET clawed_back_at = NULL, ' +
          'clawback_reason = NULL WHERE id = ? AND country_code = ? ' +
          "AND clawback_reason = 'invitee_banned' AND EXISTS " +
          '(SELECT 1 FROM coins_ledger WHERE id = ?)',
        ).bind(ev.id, country, ledgerId),
        auditStmt(db, country, ev.referrer_id, 'system',
          'coins.referral_clawback_reversed', 'referral_event', ev.id,
          { amount }, now, ledgerId),
        notifyStmt(db, {
          userId: ev.referrer_id, country,
          kind: 'coins_clawback_reversed',
          params: { amount },
          deepLink: '/coins',
          dedupeKey: `coins_clawback_reversed:${ev.id}`,
          now, gateLedgerId: ledgerId,
        }),
      ]);
      if (batchChanges(batch, 0) > 0) out.reversed += 1;
    } catch { continue; }
  }
  return out;
}

// --- referral qualification -------------------------------------------------

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newReferralCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

async function ensureReferralProfile(actor: Actor): Promise<string> {
  const existing = await actor.db.prepare(
    'SELECT code FROM referral_profiles WHERE user_id = ? AND country_code = ?',
  ).bind(actor.user.id, actor.user.country_code).first<{ code: string }>();
  if (existing && typeof existing.code === 'string' &&
      /^[A-Z0-9]{6,32}$/.test(existing.code)) return existing.code;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = newReferralCode();
    const res = await actor.db.prepare(
      'INSERT OR IGNORE INTO referral_profiles ' +
      '(user_id, country_code, code, created_at) VALUES (?, ?, ?, ?)',
    ).bind(actor.user.id, actor.user.country_code, code, Date.now()).run();
    if (changesOf(res) > 0) return code;
    const raced = await actor.db.prepare(
      'SELECT code FROM referral_profiles WHERE user_id = ? ' +
      'AND country_code = ?',
    ).bind(actor.user.id, actor.user.country_code).first<{ code: string }>();
    if (raced && typeof raced.code === 'string' &&
        /^[A-Z0-9]{6,32}$/.test(raced.code)) return raced.code;
  }
  throw new Error('referral_code_unavailable');
}

interface PendingReferral {
  id: string;
  referrer_id: string;
  invitee_id: string;
  created_at: number;
  review_status: string;
}

async function countOf(
  db: D1Database, sql: string, binds: unknown[],
): Promise<number> {
  try {
    const row = await db.prepare(sql).bind(...binds)
      .first<{ n: number }>();
    return safeCount(row?.n);
  } catch {
    return 0;
  }
}

/** Disposable-mail domains: an invitee verified only through one
 *  of these is not proof of a distinct human. Flag for review,
 *  never reject outright (lists are never complete/perfect). */
const DISPOSABLE_EMAIL_DOMAINS = new Set([
  '10minutemail.com', 'guerrillamail.com', 'mailinator.com',
  'tempmail.com', 'temp-mail.org', 'throwawaymail.com',
  'yopmail.com', 'sharklasers.com', 'getnada.com', 'dispostable.com',
  'fakeinbox.com', 'maildrop.cc', 'trashmail.com', 'mintemail.com',
  'mohmal.com', 'emailondeck.com', 'tempinbox.com', 'burnermail.io',
]);

/** Canonical mailbox identity for alias-duplicate detection:
 *  plus-tags are stripped everywhere; dots are stripped for
 *  Gmail/Googlemail (where they are insignificant). Returns null
 *  for anything that is not a plain address. */
export function canonicalEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  const at = email.lastIndexOf('@');
  if (at < 1 || at === email.length - 1 || email.length > 254) return null;
  let local = email.slice(0, at);
  let domain = email.slice(at + 1);
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) ||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return null;
  local = local.split('+')[0] ?? '';
  if (!local) return null;
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.replace(/\./g, '');
    domain = 'gmail.com';
  }
  return `${local}@${domain}`;
}

/** Suspicion signals for one pending event. A flag only routes the
 *  event to human review: it never credits, never bans, and an
 *  admin approval clears it permanently for that event. Shared-IP
 *  signals use the peppered session ip_hash only (no raw IP is
 *  stored); carrier CGNAT households can share one, which is
 *  exactly why this flags for a human instead of rejecting. */
async function riskSignals(
  db: D1Database, country: string, event: PendingReferral, now: number,
): Promise<string[]> {
  const reasons: string[] = [];
  const [burst, reciprocal, sameFingerprint, sharedPhone,
    sharedIp, inviteeIpCluster, parties] = await Promise.all([
      countOf(db,
        'SELECT COUNT(*) AS n FROM referral_events ' +
        'WHERE country_code = ? AND referrer_id = ? AND created_at >= ?',
        [country, event.referrer_id, now - DAY_MS]),
      countOf(db,
        'SELECT COUNT(*) AS n FROM referral_events ' +
        'WHERE country_code = ? AND referrer_id = ? AND invitee_id = ?',
        [country, event.invitee_id, event.referrer_id]),
      countOf(db,
        'SELECT COUNT(*) AS n FROM listings a JOIN listings b ' +
        'ON a.title_norm = b.title_norm AND a.desc_norm = b.desc_norm ' +
        'AND a.category_id = b.category_id ' +
        'WHERE a.seller_id = ? AND b.seller_id = ? ' +
        'AND a.country_code = ? AND b.country_code = ? ' +
        'AND a.deleted_at IS NULL AND b.deleted_at IS NULL',
        [event.referrer_id, event.invitee_id, country, country]),
      countOf(db,
        'SELECT COUNT(*) AS n FROM users a JOIN users b ' +
        'ON a.phone_e164 IS NOT NULL AND a.phone_e164 = b.phone_e164 ' +
        'WHERE a.id = ? AND b.id = ?',
        [event.referrer_id, event.invitee_id]),
      // Same network identity on both accounts (any session).
      countOf(db,
        'SELECT COUNT(*) AS n FROM sessions a JOIN sessions b ' +
        'ON a.ip_hash IS NOT NULL AND a.ip_hash = b.ip_hash ' +
        'WHERE a.user_id = ? AND b.user_id = ?',
        [event.referrer_id, event.invitee_id]),
      // Farm cluster: this invitee shares a session IP with other
      // invitees of the same referrer, even if the referrer itself
      // sits behind a different (e.g. VPN) address.
      countOf(db,
        'SELECT COUNT(DISTINCT e.invitee_id) AS n ' +
        'FROM referral_events e ' +
        'JOIN sessions mine ON mine.user_id = ? ' +
        'AND mine.ip_hash IS NOT NULL ' +
        'JOIN sessions theirs ON theirs.user_id = e.invitee_id ' +
        'AND theirs.ip_hash = mine.ip_hash ' +
        'WHERE e.country_code = ? AND e.referrer_id = ? ' +
        'AND e.invitee_id <> ?',
        [event.invitee_id, country, event.referrer_id, event.invitee_id]),
      (async () => {
        try {
          const out = await db.prepare(
            'SELECT id, email FROM users WHERE id IN (?, ?)',
          ).bind(event.referrer_id, event.invitee_id)
            .all<{ id: string; email: string | null }>();
          return Array.isArray(out.results) ? out.results : [];
        } catch { return []; }
      })(),
    ]);
  if (burst > 5) reasons.push('invite_burst_24h');
  if (reciprocal > 0) reasons.push('reciprocal_referral');
  if (sameFingerprint > 0) reasons.push('identical_listing_fingerprint');
  if (sharedPhone > 0) reasons.push('shared_phone');
  if (sharedIp > 0) reasons.push('shared_ip');
  if (inviteeIpCluster > 0) reasons.push('invitee_ip_cluster');
  const refEmail = canonicalEmail(
    parties.find((r) => r.id === event.referrer_id)?.email);
  const invEmail = canonicalEmail(
    parties.find((r) => r.id === event.invitee_id)?.email);
  if (refEmail && invEmail && refEmail === invEmail) {
    reasons.push('email_alias_duplicate');
  }
  if (invEmail &&
      DISPOSABLE_EMAIL_DOMAINS.has(invEmail.split('@')[1] ?? '')) {
    reasons.push('disposable_invitee_email');
  }
  return reasons;
}

/**
 * Crash-leftover reconciliation, run before the pending scan:
 * (a) pending event whose ledger credit already landed (partial
 *     write / older code) flips to qualified with the credit's own
 *     timestamp, even if the invitee was banned since -- otherwise
 *     clawback (which requires status='qualified') could never see
 *     it and the event stayed stuck pending forever;
 * (b) qualified event with NO ledger credit (status flip landed,
 *     credit did not) is credited exactly once under the same
 *     idempotency key + coin/lifetime caps, provided the referrer
 *     is still an active account in this country. The qualified-
 *     count cap is not re-applied: the event already counted when
 *     it qualified. A capped recovery simply retries next pass.
 * Returns how many events were reconciled.
 */
async function reconcileReferralCrashLeftovers(
  db: D1Database, country: string, cfg: CoinsConfig, now: number,
): Promise<number> {
  let reconciled = 0;
  try {
    const flipped = await db.prepare(
      "UPDATE referral_events SET status = 'qualified', " +
      'qualified_at = COALESCE(qualified_at, (SELECT c.created_at ' +
      'FROM coins_ledger c WHERE c.idempotency_key = ' +
      "'referral:' || referral_events.id || ':referrer')) " +
      "WHERE country_code = ? AND status = 'pending' AND EXISTS (" +
      'SELECT 1 FROM coins_ledger c WHERE c.idempotency_key = ' +
      "'referral:' || referral_events.id || ':referrer')",
    ).bind(country).run();
    reconciled += changesOf(flipped);
  } catch { /* pre-0051 schema: nothing to reconcile yet */ }
  interface Stuck { id: string; referrer_id: string; invitee_id: string }
  let stuck: Stuck[] = [];
  const stuckQuery = async (clawbackCol: boolean) => db.prepare(
    'SELECT e.id, e.referrer_id, e.invitee_id FROM referral_events e ' +
    'JOIN users ref ON ref.id = e.referrer_id ' +
    "WHERE e.country_code = ? AND e.status = 'qualified' " +
    (clawbackCol ? 'AND e.clawed_back_at IS NULL ' : '') +
    "AND ref.status = 'active' AND ref.deleted_at IS NULL " +
    'AND ref.country_code = e.country_code ' +
    'AND NOT EXISTS (SELECT 1 FROM coins_ledger c ' +
    "WHERE c.idempotency_key = 'referral:' || e.id || ':referrer') " +
    'ORDER BY e.qualified_at ASC LIMIT 50',
  ).bind(country).all<Stuck>();
  try {
    const out = await stuckQuery(true);
    if (Array.isArray(out.results)) stuck = out.results;
  } catch {
    try {
      const out = await stuckQuery(false);
      if (Array.isArray(out.results)) stuck = out.results;
    } catch { return reconciled; }
  }
  const monthStart = Date.UTC(
    new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1,
  );
  const coinCap = Math.min(cfg.referral_monthly_cap, cfg.monthly_earn_cap);
  for (const event of stuck) {
    if (!event || typeof event !== 'object' ||
        safeId(event.id) === null ||
        safeId(event.referrer_id) === null ||
        safeId(event.invitee_id) === null ||
        event.referrer_id === event.invitee_id) {
      continue;
    }
    try {
      const key = `referral:${event.id}:referrer`;
      const ledgerId = newId();
      const expiresAt = now + cfg.coins_expiry_days * DAY_MS;
      const batch = await db.batch([
        db.prepare(
          'INSERT INTO coins_ledger (id, user_id, country_code, delta, ' +
          'balance_after, reason, ref_type, ref_id, idempotency_key, ' +
          'created_at, expires_at, meta_json) ' +
          'SELECT ?, ?, ?, ?, ' +
          '(SELECT COALESCE(SUM(delta), 0) FROM coins_ledger ' +
          `WHERE user_id = ? AND country_code = ? AND ${SPENDABLE_SQL} ` +
          'AND created_at >= ?) + ?, ' +
          "'referral', 'referral_event', ?, ?, ?, ?, ? " +
          'WHERE (SELECT COALESCE(SUM(delta), 0) FROM coins_ledger ' +
          "WHERE user_id = ? AND country_code = ? AND reason = 'referral' " +
          'AND delta > 0 AND created_at >= ?) + ? <= ? ' +
          'AND (? <= 0 OR (SELECT COALESCE(SUM(delta), 0) ' +
          'FROM coins_ledger WHERE user_id = ? AND country_code = ? ' +
          "AND reason = 'referral' AND delta > 0 " +
          'AND created_at >= ?) + ? <= ?) ' +
          'AND NOT EXISTS (SELECT 1 FROM coins_ledger ' +
          'WHERE idempotency_key = ?)',
        ).bind(
          ledgerId, event.referrer_id, country, cfg.referral_coins,
          event.referrer_id, country, cfg.epoch_ms, cfg.referral_coins,
          event.id, key, now, expiresAt,
          JSON.stringify({ referral_event_id: event.id, recovered: true }),
          event.referrer_id, country, monthStart,
          cfg.referral_coins, coinCap,
          cfg.referral_lifetime_cap,
          event.referrer_id, country, cfg.epoch_ms,
          cfg.referral_coins, cfg.referral_lifetime_cap,
          key,
        ),
        auditStmt(db, country, event.referrer_id, 'system',
          'coins.referral_qualified', 'referral_event', event.id,
          { referrer_coins: cfg.referral_coins, recovered: true },
          now, ledgerId),
        notifyStmt(db, {
          userId: event.referrer_id, country,
          kind: 'coins_earned_referral',
          params: { amount: cfg.referral_coins },
          deepLink: '/coins',
          dedupeKey: `coins_earned:${event.id}`,
          now, gateLedgerId: ledgerId,
        }),
      ]);
      if (batchChanges(batch, 0) > 0) reconciled += 1;
    } catch {
      continue; // one bad event retries on a later pass
    }
  }
  return reconciled;
}

/**
 * Lazily qualify pending referrals in one country (bounded scan).
 * Credit = cfg.referral_coins to the REFERRER only, in one batch
 * gated on the monthly coin cap + qualified-count cap inside the
 * INSERT itself; the event flips to qualified only when the ledger
 * row exists, so a capped/flagged event simply retries later
 * instead of losing or duplicating the reward. Returns how many
 * events qualified in this pass.
 */
export async function qualifyReferrals(
  db: D1Database, country: string, cfg: CoinsConfig,
  now: number = Date.now(),
): Promise<number> {
  if (!cfg.referral_enabled || cfg.referral_coins <= 0) return 0;
  const reconciled = await reconcileReferralCrashLeftovers(
    db, country, cfg, now);
  let results: PendingReferral[] = [];
  const runQuery = async (phoneProof: boolean) => db.prepare(
      'SELECT e.id, e.referrer_id, e.invitee_id, e.created_at, ' +
      'e.review_status FROM referral_events e ' +
      'JOIN users inv ON inv.id = e.invitee_id ' +
      'JOIN users ref ON ref.id = e.referrer_id ' +
      "WHERE e.country_code = ? AND e.status = 'pending' " +
      "AND e.review_status IN ('none', 'approved') " +
      "AND inv.status = 'active' AND inv.deleted_at IS NULL " +
      "AND ref.status = 'active' AND ref.deleted_at IS NULL " +
      'AND inv.country_code = e.country_code ' +
      'AND ref.country_code = e.country_code ' +
      // Both verified: a farm of unverified throwaway accounts can
      // never mint coins, and the earner is a real account too.
      'AND (inv.email_verified_at IS NOT NULL ' +
      (phoneProof
        ? "OR (inv.phone_verified_at IS NOT NULL AND inv.phone_proof_method IN ('telegram_contact','sms_otp'))) "
        : ') ') +
      'AND (ref.email_verified_at IS NOT NULL ' +
      (phoneProof
        ? "OR (ref.phone_verified_at IS NOT NULL AND ref.phone_proof_method IN ('telegram_contact','sms_otp'))) "
        : ') ') +
      'AND inv.created_at <= ? AND ref.created_at <= ? ' +
      // Linked at signup, not farmed from old accounts later
      // (admin-approved events bypass the window: a human decided).
      "AND (e.review_status = 'approved' " +
      'OR e.created_at - inv.created_at <= ?) ' +
      'AND EXISTS (SELECT 1 FROM listings l ' +
      'WHERE l.seller_id = e.invitee_id ' +
      'AND l.country_code = e.country_code ' +
      'AND l.published_at IS NOT NULL AND l.deleted_at IS NULL ' +
      'AND COALESCE(l.is_demo, 0) = 0 ' +
      "AND l.status IN ('active', 'paused', 'sold', 'expired')) " +
      'ORDER BY e.created_at ASC LIMIT 50',
    ).bind(
      country, now - cfg.referral_qualify_days * DAY_MS,
      now - cfg.referral_qualify_days * DAY_MS,
      cfg.referral_link_window_days * DAY_MS,
    ).all<PendingReferral>();
  try {
    const out = await runQuery(true);
    if (Array.isArray(out.results)) results = out.results;
  } catch {
    // Pre-0055 schema: email proof still qualifies; defective phone
    // verifications never do.
    try {
      const out = await runQuery(false);
      if (Array.isArray(out.results)) results = out.results;
    } catch {
      return reconciled; // pre-0051 schema: nothing qualifies until migrated
    }
  }
  const monthStart = Date.UTC(
    new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1,
  );
  const coinCap = Math.min(cfg.referral_monthly_cap, cfg.monthly_earn_cap);
  let qualified = 0;
  for (const event of results) {
    if (!event || typeof event !== 'object' ||
        safeId(event.id) === null ||
        safeId(event.referrer_id) === null ||
        safeId(event.invitee_id) === null ||
        event.referrer_id === event.invitee_id) {
      continue;
    }
    try {
      if (event.review_status !== 'approved') {
        const reasons = await riskSignals(db, country, event, now);
        if (reasons.length) {
          await db.prepare(
            "UPDATE referral_events SET review_status = 'flagged', " +
            'risk_score = ?, risk_reasons_json = ? ' +
            "WHERE id = ? AND country_code = ? AND status = 'pending' " +
            "AND review_status = 'none'",
          ).bind(
            reasons.length * 25, JSON.stringify(reasons),
            event.id, country,
          ).run();
          continue;
        }
      }
      const key = `referral:${event.id}:referrer`;
      const ledgerId = newId();
      const expiresAt = now + cfg.coins_expiry_days * DAY_MS;
      const batch = await db.batch([
        db.prepare(
          'INSERT INTO coins_ledger (id, user_id, country_code, delta, ' +
          'balance_after, reason, ref_type, ref_id, idempotency_key, ' +
          'created_at, expires_at, meta_json) ' +
          'SELECT ?, ?, ?, ?, ' +
          '(SELECT COALESCE(SUM(delta), 0) FROM coins_ledger ' +
          `WHERE user_id = ? AND country_code = ? AND ${SPENDABLE_SQL} ` +
          'AND created_at >= ?) + ?, ' +
          "'referral', 'referral_event', ?, ?, ?, ?, ? " +
          // Monthly coin cap (referral cap and earn cap, min wins).
          'WHERE (SELECT COALESCE(SUM(delta), 0) FROM coins_ledger ' +
          "WHERE user_id = ? AND country_code = ? AND reason = 'referral' " +
          'AND delta > 0 AND created_at >= ?) + ? <= ? ' +
          // Monthly qualified-count cap.
          'AND (SELECT COUNT(*) FROM referral_events ' +
          "WHERE country_code = ? AND referrer_id = ? " +
          "AND status = 'qualified' AND qualified_at >= ?) < ? " +
          // Lifetime earn cap (0 = admin-disabled): bounds a
          // slow-drip farm that never trips a monthly cap.
          'AND (? <= 0 OR (SELECT COALESCE(SUM(delta), 0) ' +
          'FROM coins_ledger WHERE user_id = ? AND country_code = ? ' +
          "AND reason = 'referral' AND delta > 0 " +
          'AND created_at >= ?) + ? <= ?) ' +
          'AND NOT EXISTS (SELECT 1 FROM coins_ledger ' +
          'WHERE idempotency_key = ?)',
        ).bind(
          ledgerId, event.referrer_id, country, cfg.referral_coins,
          event.referrer_id, country, cfg.epoch_ms, cfg.referral_coins,
          event.id, key, now, expiresAt,
          JSON.stringify({ referral_event_id: event.id }),
          event.referrer_id, country, monthStart,
          cfg.referral_coins, coinCap,
          country, event.referrer_id, monthStart,
          cfg.referral_monthly_qualified_cap,
          cfg.referral_lifetime_cap,
          event.referrer_id, country, cfg.epoch_ms,
          cfg.referral_coins, cfg.referral_lifetime_cap,
          key,
        ),
        db.prepare(
          "UPDATE referral_events SET status = 'qualified', " +
          'qualified_at = ? WHERE id = ? AND country_code = ? ' +
          "AND status = 'pending' AND EXISTS (SELECT 1 FROM coins_ledger " +
          'WHERE idempotency_key = ?)',
        ).bind(now, event.id, country, key),
        auditStmt(db, country, event.referrer_id, 'system',
          'coins.referral_qualified', 'referral_event', event.id,
          { referrer_coins: cfg.referral_coins }, now, ledgerId),
        notifyStmt(db, {
          userId: event.referrer_id, country,
          kind: 'coins_earned_referral',
          params: { amount: cfg.referral_coins },
          deepLink: '/coins',
          dedupeKey: `coins_earned:${event.id}`,
          now, gateLedgerId: ledgerId,
        }),
      ]);
      if (batchChanges(batch, 0) > 0) qualified += 1;
    } catch {
      continue; // one bad event retries on a later read
    }
  }
  return qualified + reconciled;
}

// --- coins/me, ledger, config ----------------------------------------------

/** Level from real signals (approved listings / qualified invites);
 *  only used for display + concurrent-limit context, never to mint. */
export function computeLevel(signals: {
  approvedListings: number; qualifiedInvites: number;
  ratingAvg: number; ratingCount: number; openReports: number;
}): number {
  if (signals.qualifiedInvites >= 25) return 4;
  if (signals.approvedListings >= 50 && signals.ratingCount >= 3 &&
      signals.ratingAvg >= 4.0 && signals.openReports <= 0) return 3;
  if (signals.approvedListings >= 10 || signals.qualifiedInvites >= 5) {
    return 2;
  }
  return 1;
}

async function tryFirst<T>(
  db: D1Database, sql: string, binds: unknown[],
): Promise<T | null> {
  try {
    return await db.prepare(sql).bind(...binds).first<T>() ?? null;
  } catch {
    return null;
  }
}

async function isVerified(
  db: D1Database, userId: string, country: string, now: number,
): Promise<boolean> {
  const row = await tryFirst<{
    email_verified_at: number | null; phone_verified_at: number | null;
  }>(db,
    'SELECT email_verified_at, phone_verified_at FROM users ' +
    'WHERE id = ? AND country_code = ?',
    [userId, country]);
  if (safeTs(row?.email_verified_at) || safeTs(row?.phone_verified_at)) {
    return true;
  }
  const identity = await tryFirst<{ n: number }>(db,
    'SELECT COUNT(*) AS n FROM trust_identity_verifications ' +
    "WHERE user_id = ? AND country_code = ? AND status = 'verified' " +
    'AND (expires_at IS NULL OR expires_at > ?)',
    [userId, country, now]);
  return safeCount(identity?.n) > 0;
}

async function refreshActorCoins(
  actor: Actor, cfg: CoinsConfig, now: number,
): Promise<void> {
  // Lazy qualification + expiry so balances are right even between
  // cron sweeps. Both are idempotent and bounded.
  await qualifyReferrals(actor.db, actor.user.country_code, cfg, now);
  await clawbackReferralCoins(actor.db, actor.user.country_code, cfg, now);
  await expireCoinsForUser(
    actor.db, actor.user.id, actor.user.country_code, cfg, now);
}

async function coinsMe(actor: Actor): Promise<Response> {
  const cfg = await loadCoinsConfig(actor.db, actor.user.country_code);
  const now = Date.now();
  await refreshActorCoins(actor, cfg, now);
  const uid = actor.user.id;
  const cc = actor.user.country_code;
  const monthStart = Date.UTC(
    new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1,
  );
  const agg = await actor.db.prepare(
    'SELECT COALESCE(SUM(delta), 0) AS balance, ' +
    "COALESCE(SUM(CASE WHEN reason = 'referral' AND delta > 0 " +
    'THEN delta ELSE 0 END), 0) AS earned, ' +
    "COALESCE(SUM(CASE WHEN reason = 'referral' AND delta > 0 " +
    'AND created_at >= ? THEN delta ELSE 0 END), 0) AS monthly_earned ' +
    `FROM coins_ledger WHERE user_id = ? AND country_code = ? ` +
    `AND ${SPENDABLE_SQL} AND created_at >= ?`,
  ).bind(monthStart, uid, cc, cfg.epoch_ms).first<{
    balance: number; earned: number; monthly_earned: number;
  }>();
  const { results } = await actor.db.prepare(
    `SELECT ${LEDGER_COLUMNS} FROM coins_ledger ` +
    `WHERE user_id = ? AND country_code = ? AND ${SPENDABLE_SQL} ` +
    'AND created_at >= ? ORDER BY created_at DESC, id DESC LIMIT 10',
  ).bind(uid, cc, cfg.epoch_ms).all<LedgerRow>();
  const balance = Math.max(0, safeSigned(agg?.balance));
  const monthlyEarned = safeCount(agg?.monthly_earned);
  const coinCap = Math.min(cfg.referral_monthly_cap, cfg.monthly_earn_cap);
  const lots = await lotState(actor.db, uid, cc, cfg, now);
  const approvedRow = await tryFirst<{ n: number }>(actor.db,
    'SELECT COUNT(*) AS n FROM listings WHERE seller_id = ? ' +
    'AND country_code = ? AND deleted_at IS NULL ' +
    'AND COALESCE(is_demo, 0) = 0 ' +
    "AND status IN ('active', 'paused', 'sold', 'expired')",
    [uid, cc]);
  const approvedListings = safeCount(approvedRow?.n);
  const invitesRow = await tryFirst<{ n: number }>(actor.db,
    'SELECT COUNT(*) AS n FROM referral_events ' +
    "WHERE referrer_id = ? AND country_code = ? AND status = 'qualified'",
    [uid, cc]);
  const qualifiedInvites = safeCount(invitesRow?.n);
  const verified = await isVerified(actor.db, uid, cc, now);
  const featuredRow = await tryFirst<{ n: number }>(actor.db,
    'SELECT COUNT(*) AS n FROM listings WHERE seller_id = ? ' +
    'AND country_code = ? AND COALESCE(is_demo, 0) = 0 ' +
    'AND status = \'active\' ' +
    'AND deleted_at IS NULL AND boost_kind IS NOT NULL ' +
    'AND boosted_until IS NOT NULL AND boosted_until > ? ' +
    'AND (expires_at IS NULL OR expires_at > ?)',
    [uid, cc, now, now]);
  const spendReasons: string[] = [];
  if (!verified) spendReasons.push('not_verified');
  if (approvedListings < 1) spendReasons.push('no_approved_listing');
  return jsonNoStore({
    balance,
    coins_balance: balance,
    country_code: cc,
    spend_gate: {
      allowed: spendReasons.length === 0,
      verified,
      approved_listings: approvedListings,
      reasons: spendReasons,
    },
    concurrent_featured_limit: cfg.concurrent_featured_limit,
    concurrent_featured_current: safeCount(featuredRow?.n),
    lifetime_earned: safeCount(agg?.earned),
    qualified_invites: qualifiedInvites,
    referral_coins: cfg.referral_coins,
    monthly_earn_cap: coinCap,
    monthly_earned: monthlyEarned,
    monthly_earn_remaining: Math.max(0, coinCap - monthlyEarned),
    referral_lifetime_cap: cfg.referral_lifetime_cap,
    lifetime_earn_remaining: cfg.referral_lifetime_cap > 0
      ? Math.max(0, cfg.referral_lifetime_cap - safeCount(agg?.earned))
      : null,
    expiry_days: cfg.coins_expiry_days,
    expiring_soon_amount: lots.expiringSoon,
    expiring_soon_earliest_at: lots.expiringSoonEarliest
      ? iso(lots.expiringSoonEarliest) : null,
    warning_days: cfg.coins_expiry_warning_days,
    packages: publicPackages(cfg),
    boost_products: publicPackages(cfg),
    purchasable: false,
    coins: 'earned_only_never_money',
    earn_via: ['referral_invite'],
    spend_on: ['listing_upgrade'],
    ledger: (Array.isArray(results) ? results : [])
      .filter((r) => validLedgerRow(r, uid, cc))
      .map(publicLedgerRow),
  });
}

async function coinsLedger(actor: Actor, url: URL): Promise<Response> {
  const limit = intParam(url, 'limit', 50, 1, 100);
  const offset = intParam(url, 'offset', 0, 0, 100000);
  if (limit === 'invalid' || offset === 'invalid') {
    return err(422, 'pagination_invalid');
  }
  const reasonRaw = url.searchParams.get('reason');
  if (reasonRaw !== null && reasonRaw !== '' &&
      !(SPENDABLE_REASONS as readonly string[]).includes(reasonRaw)) {
    return err(422, 'reason_invalid', {
      reason: echoSafe(reasonRaw), allowed: [...SPENDABLE_REASONS],
    });
  }
  const cfg = await loadCoinsConfig(actor.db, actor.user.country_code);
  await refreshActorCoins(actor, cfg, Date.now());
  const filter = reasonRaw ? ' AND reason = ?' : '';
  const binds: unknown[] = [
    actor.user.id, actor.user.country_code, cfg.epoch_ms,
  ];
  if (reasonRaw) binds.push(reasonRaw);
  const total = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM coins_ledger WHERE user_id = ? ' +
    `AND country_code = ? AND ${SPENDABLE_SQL} AND created_at >= ?${filter}`,
  ).bind(...binds).first<{ n: number }>();
  const { results } = await actor.db.prepare(
    `SELECT ${LEDGER_COLUMNS} FROM coins_ledger ` +
    `WHERE user_id = ? AND country_code = ? AND ${SPENDABLE_SQL} ` +
    `AND created_at >= ?${filter} ` +
    'ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?',
  ).bind(...binds, limit, offset).all<LedgerRow>();
  const items = (Array.isArray(results) ? results : [])
    .filter((r) => validLedgerRow(r, actor.user.id, actor.user.country_code))
    .map(publicLedgerRow);
  return jsonNoStore({
    items,
    transactions: items,
    balance: await coinsBalance(
      actor.db, actor.user.id, actor.user.country_code, cfg.epoch_ms),
    total: safeCount(total?.n),
    limit,
    offset,
  });
}

async function economyConfigRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await optionalPrivate(request, env, '/api/economy/config');
  if (actor && 'error' in actor) return actor.error;
  const explicit = ['country', 'country_code', 'cc'].some(
    (n) => (url.searchParams.get(n) ?? '').trim() !== '',
  );
  let country: string;
  let db: D1Database | undefined;
  if (actor && !explicit) {
    country = actor.user.country_code;
    db = actor.db;
  } else {
    const resolved = resolveRequestCountry(request, url, env);
    if ('error' in resolved) return resolved.error;
    country = resolved.country;
    db = dbForCountry(env, country) ?? env.DB;
  }
  const cfg = await loadCoinsConfig(db ?? null, country);
  return json({
    country_code: country,
    coins: 'earned_only_never_money',
    purchasable: false,
    earn_via: ['referral_invite'],
    spend_on: ['listing_upgrade'],
    // Removed reward families are explicit zeros, never omitted
    // ambiguity a client could fill with stale defaults.
    welcome_coins: 0,
    publish_coins: 0,
    share_open_coins: 0,
    referral_invitee_coins: 0,
    share_rewards_enabled: false,
    missions_enabled: false,
    referral_enabled: cfg.referral_enabled,
    referral_coins: cfg.referral_coins,
    referral_qualify_days: cfg.referral_qualify_days,
    referral_link_window_days: cfg.referral_link_window_days,
    referral_monthly_cap: cfg.referral_monthly_cap,
    referral_monthly_qualified_cap: cfg.referral_monthly_qualified_cap,
    monthly_earn_cap: cfg.monthly_earn_cap,
    referral_lifetime_cap: cfg.referral_lifetime_cap,
    coins_expiry_days: cfg.coins_expiry_days,
    coins_expiry_warning_days: cfg.coins_expiry_warning_days,
    concurrent_featured_limit: cfg.concurrent_featured_limit,
    packages: publicPackages(cfg),
    boost_products: publicPackages(cfg),
    qualify: {
      invitee_verified: true,
      referrer_verified: true,
      invitee_published_listing: true,
      account_age_days: cfg.referral_qualify_days,
      link_window_days: cfg.referral_link_window_days,
    },
    ranking_policy: {
      boosted_first: true,
      badge: 'earned_upgrade',
      transparent: true,
      note: 'Upgraded listings rank first and carry a visible ' +
        'earned-upgrade badge until the upgrade expires. ' +
        'Coins cannot be bought.',
    },
  }, 200, { 'cache-control': 'public, max-age=60', 'x-country-code': country });
}

// --- spend / listing boost --------------------------------------------------

interface ListingSpendRow {
  id: string;
  seller_id: string;
  status: string;
  boosted_until: number | null;
  boost_kind: string | null;
  deleted_at: number | null;
  expires_at: number | null;
}

function pickProduct(
  cfg: CoinsConfig, body: Body,
): BoostProduct | Response {
  if (body.purpose !== undefined && body.kind !== undefined &&
      body.purpose !== body.kind) {
    return err(422, 'purpose_invalid', { allowed: ['boost', 'feature'] });
  }
  const purpose = body.purpose ?? body.kind;
  if (body.product_id !== undefined) {
    const pid = strictString(body.product_id, 2, 64, /^[a-z0-9_]+$/);
    if (!pid) return err(422, 'product_id_invalid');
    const product = cfg.boost_products.find((p) => p.id === pid);
    if (!product) return err(422, 'product_not_found', { product_id: pid });
    if (purpose !== undefined && purpose !== product.kind &&
        purpose !== `${product.kind}_spend`) {
      return err(422, 'purpose_invalid', { allowed: ['boost', 'feature'] });
    }
    return product;
  }
  const kind = purpose === 'boost' || purpose === 'boost_spend'
    ? 'boost'
    : purpose === 'feature' || purpose === 'feature_spend'
      ? 'feature'
      : null;
  if (!kind) {
    return err(422, 'purpose_invalid', { allowed: ['boost', 'feature'] });
  }
  const product = cfg.boost_products
    .filter((p) => p.kind === kind)
    .sort((a, b) => a.duration_hours - b.duration_hours)[0];
  return product ?? err(422, 'product_not_found', { kind });
}

/** The one spend core behind POST /api/coins/spend and
 *  POST /api/listings/{id}/boost. Atomic: ledger debit gated on
 *  balance >= cost AND listing still own+active AND concurrent
 *  limit; listing upgrade + audit + notification gated on the
 *  debit landing, all in one D1 batch. */
async function spendOnListing(
  actor: Actor, listingId: string, product: BoostProduct,
  idem: string,
): Promise<Response> {
  const cfg = await loadCoinsConfig(actor.db, actor.user.country_code);
  const now = Date.now();
  await refreshActorCoins(actor, cfg, now);
  const idempotencyKey = `spend:${actor.user.id}:${idem}`;
  const existing = await ledgerByKey(actor.db, idempotencyKey);
  if (existing) {
    const meta = ledgerMeta(existing);
    if (!validLedgerRow(existing, actor.user.id, actor.user.country_code) ||
        existing.delta !== -product.cost ||
        existing.reason !== `${product.kind}_spend` ||
        existing.ref_id !== listingId ||
        (typeof meta.product_id === 'string' &&
          meta.product_id !== product.id)) {
      return err(409, 'idempotency_conflict');
    }
    const listing = await tryFirst<{ boosted_until: number | null }>(
      actor.db,
      'SELECT boosted_until FROM listings WHERE id = ? AND country_code = ?',
      [listingId, actor.user.country_code]);
    const until = safeTs(meta.boosted_until_ms)
      ? meta.boosted_until_ms
      : safeTs(listing?.boosted_until) ? listing.boosted_until : null;
    return jsonNoStore({
      ok: true,
      replayed: true,
      product_id: product.id,
      kind: product.kind,
      amount: product.cost,
      charged_coins: 0,
      balance: await coinsBalance(
        actor.db, actor.user.id, actor.user.country_code, cfg.epoch_ms),
      listing_id: listingId,
      is_boosted: until !== null && until > now,
      boosted_until: until ? iso(until) : null,
      boosted_until_ms: until,
      ledger: publicLedgerRow(existing),
    });
  }

  if (!await isVerified(
    actor.db, actor.user.id, actor.user.country_code, now)) {
    return err(403, 'coins_spend_locked', { reasons: ['not_verified'] });
  }
  const listing = await actor.db.prepare(
    'SELECT id, seller_id, status, boosted_until, boost_kind, ' +
    'deleted_at, expires_at FROM listings WHERE id = ? AND country_code = ?',
  ).bind(listingId, actor.user.country_code)
    .first<ListingSpendRow>();
  // Foreign-country, missing, non-owner and malformed rows are the
  // same 404 (garbage timestamps never reach the boost math).
  if (!listing || listing.id !== listingId ||
      listing.seller_id !== actor.user.id ||
      listing.deleted_at !== null ||
      typeof listing.status !== 'string' ||
      !/^[a-z_]{1,32}$/.test(listing.status) ||
      (listing.boosted_until !== null && !safeTs(listing.boosted_until)) ||
      (listing.expires_at !== null && !safeTs(listing.expires_at))) {
    return err(404, 'listing_not_found');
  }
  if (listing.status !== 'active' ||
      (listing.expires_at !== null && listing.expires_at <= now)) {
    return err(409, 'listing_not_active', { status: listing.status });
  }
  // Earned coins never upgrade a sample listing.
  if (await isDemoListing(actor.db, actor.user.country_code, listingId)) {
    return err(403, DEMO_LISTING_CODE);
  }

  const ledgerId = newId();
  const durationMs = product.duration_hours * 60 * 60 * 1000;
  const boostedUntil =
    Math.max(listing.boosted_until ?? 0, now) + durationMs;
  // Boost stacking cap (2026-12-31): earned upgrades may extend a
  // listing at most 30 days ahead of now, however many coins the
  // seller earned. Without a cap a coin-rich seller could pin a
  // listing for a year in one sitting; the cap keeps the earned
  // visibility window bounded and re-earn/re-spend meaningful.
  // Refused spends charge nothing (checked before the debit, and
  // gated again inside the debit statement against races).
  if (boostedUntil > now + MAX_BOOST_STACK_MS) {
    return err(409, 'boost_stack_cap', {
      boosted_until_ms: listing.boosted_until,
      max_boosted_until_ms: now + MAX_BOOST_STACK_MS,
      max_stack_days: MAX_BOOST_STACK_MS / DAY_MS,
    });
  }
  const results = await actor.db.batch([
    actor.db.prepare(
      'INSERT INTO coins_ledger (id, user_id, country_code, delta, ' +
      'balance_after, reason, ref_type, ref_id, idempotency_key, ' +
      'created_at, expires_at, meta_json) ' +
      'SELECT ?, ?, ?, ?, ' +
      '(SELECT COALESCE(SUM(delta), 0) FROM coins_ledger ' +
      `WHERE user_id = ? AND country_code = ? AND ${SPENDABLE_SQL} ` +
      'AND created_at >= ?) - ?, ' +
      '?, ?, ?, ?, ?, NULL, ? ' +
      'WHERE (SELECT COALESCE(SUM(delta), 0) FROM coins_ledger ' +
      `WHERE user_id = ? AND country_code = ? AND ${SPENDABLE_SQL} ` +
      'AND created_at >= ?) >= ? ' +
      'AND NOT EXISTS (SELECT 1 FROM coins_ledger ' +
      'WHERE idempotency_key = ?) ' +
      // Listing must still be own + active at write time, and the
      // extension must stay inside the stacking cap (race gate:
      // a concurrent spend that already extended past the cap
      // makes this debit land zero rows instead of over-stacking).
      'AND EXISTS (SELECT 1 FROM listings WHERE id = ? ' +
      'AND country_code = ? AND seller_id = ? ' +
      // Sample gate inside the debit itself, not only the earlier
      // read: a listing marked demo between check and batch must
      // not be upgraded with earned coins.
      'AND COALESCE(is_demo, 0) = 0 ' +
      "AND status = 'active' AND deleted_at IS NULL " +
      'AND (expires_at IS NULL OR expires_at > ?) ' +
      'AND COALESCE(boosted_until, 0) <= ?) ' +
      // Concurrent upgraded-listing limit (extending an already
      // upgraded listing never counts against itself). Count only
      // live featured listings -- the same predicate
      // concurrent_featured_current reports: a listing whose own
      // expiry passed (or marked demo after boosting) is invisible
      // in search on every client, so counting it blocked the cap
      // while the surface reported current below the limit.
      'AND ((SELECT COUNT(*) FROM listings WHERE seller_id = ? ' +
      'AND country_code = ? AND id <> ? ' +
      "AND status = 'active' AND deleted_at IS NULL " +
      'AND COALESCE(is_demo, 0) = 0 ' +
      'AND (expires_at IS NULL OR expires_at > ?) ' +
      'AND boost_kind IS NOT NULL AND boosted_until > ?) < ? ' +
      'OR EXISTS (SELECT 1 FROM listings WHERE id = ? ' +
      'AND boost_kind IS NOT NULL AND boosted_until > ?))',
    ).bind(
      ledgerId, actor.user.id, actor.user.country_code, -product.cost,
      actor.user.id, actor.user.country_code, cfg.epoch_ms, product.cost,
      `${product.kind}_spend`, 'listing', listingId, idempotencyKey, now,
      JSON.stringify({
        product_id: product.id, kind: product.kind,
        duration_hours: product.duration_hours,
        boosted_until_ms: boostedUntil,
      }),
      actor.user.id, actor.user.country_code, cfg.epoch_ms, product.cost,
      idempotencyKey,
      listingId, actor.user.country_code, actor.user.id, now,
      now + MAX_BOOST_STACK_MS - durationMs,
      actor.user.id, actor.user.country_code, listingId, now, now,
      cfg.concurrent_featured_limit,
      listingId, now,
    ),
    // Upgrade extends from the later of now / current boosted_until,
    // only when the debit actually landed in this batch.
    actor.db.prepare(
      'UPDATE listings SET boosted_until = ' +
      'MAX(COALESCE(boosted_until, 0), ?) + ?, boost_kind = ?, ' +
      'boost_product_id = ?, boost_strength = ?, updated_at = ? ' +
      'WHERE id = ? AND country_code = ? AND seller_id = ? ' +
      'AND EXISTS (SELECT 1 FROM coins_ledger WHERE id = ?)',
    ).bind(
      now, durationMs, product.kind, product.id, product.strength, now,
      listingId, actor.user.country_code, actor.user.id, ledgerId,
    ),
    auditStmt(actor.db, actor.user.country_code, actor.user.id, 'user',
      'coins.spend', 'listing', listingId, {
        product_id: product.id, kind: product.kind, amount: product.cost,
        duration_hours: product.duration_hours,
      }, now, ledgerId),
    notifyStmt(actor.db, {
      userId: actor.user.id, country: actor.user.country_code,
      kind: 'coins_spent_upgrade',
      params: { amount: product.cost, product_id: product.id },
      deepLink: '/coins',
      dedupeKey: `coins_spent:${ledgerId}`,
      now, gateLedgerId: ledgerId,
    }),
  ]);
  if (batchChanges(results, 0) === 0) {
    const raced = await ledgerByKey(actor.db, idempotencyKey);
    if (raced &&
        validLedgerRow(raced, actor.user.id, actor.user.country_code) &&
        raced.delta === -product.cost && raced.ref_id === listingId) {
      return jsonNoStore({
        ok: true, replayed: true, product_id: product.id,
        kind: product.kind, amount: product.cost, charged_coins: 0,
        balance: await coinsBalance(
          actor.db, actor.user.id, actor.user.country_code, cfg.epoch_ms),
        listing_id: listingId, ledger: publicLedgerRow(raced),
      });
    }
    const balance = await coinsBalance(
      actor.db, actor.user.id, actor.user.country_code, cfg.epoch_ms);
    if (balance < product.cost) {
      return err(403, 'insufficient_coins', {
        balance, required: product.cost,
        earn_via: ['referral_invite'], purchasable: false,
      });
    }
    return err(409, 'concurrent_featured_limit', {
      limit: cfg.concurrent_featured_limit,
    });
  }
  const row = await ledgerByKey(actor.db, idempotencyKey);
  const validRow = row &&
    validLedgerRow(row, actor.user.id, actor.user.country_code) ? row : null;
  return jsonNoStore({
    ok: true,
    replayed: false,
    product_id: product.id,
    kind: product.kind,
    amount: product.cost,
    charged_coins: product.cost,
    duration_hours: product.duration_hours,
    balance: validRow?.balance_after ?? await coinsBalance(
      actor.db, actor.user.id, actor.user.country_code, cfg.epoch_ms),
    listing_id: listingId,
    is_boosted: true,
    boost_kind: product.kind,
    badge: 'earned_upgrade',
    boosted_until: iso(boostedUntil),
    boosted_until_ms: boostedUntil,
    ledger: validRow ? publicLedgerRow(validRow) : null,
  });
}

function parseSpendBody(
  body: Body, cfg: CoinsConfig, listingIdRaw: unknown,
): { listingId: string; product: BoostProduct; idem: string } | Response {
  if (body.idempotency_key !== undefined &&
      body.client_spend_id !== undefined &&
      body.idempotency_key !== body.client_spend_id) {
    return err(422, 'idempotency_key_conflict');
  }
  const idem = strictString(
    body.idempotency_key ?? body.client_spend_id, 8, 128, IDEMPOTENCY_RE);
  if (!idem) return err(422, 'idempotency_key_required');
  const listingId = safeId(listingIdRaw);
  if (!listingId) return err(422, 'listing_id_invalid');
  const product = pickProduct(cfg, body);
  if (product instanceof Response) return product;
  // Server-priced only: a client amount must match exactly or fail.
  for (const field of ['amount', 'coins', 'cost', 'cost_coins'] as const) {
    if (body[field] !== undefined &&
        (!isStrictInt(body[field], 1, 1000000) ||
         body[field] !== product.cost)) {
      return err(422, 'amount_mismatch', {
        field, expected: product.cost,
      });
    }
  }
  return { listingId, product, idem };
}

async function spendCoins(
  request: Request, actor: Actor, url: URL,
): Promise<Response> {
  const body = await readOptionalBody(request);
  if (!body) return err(400, 'invalid_body');
  const unknown = unknownFields(body, [
    'product_id', 'purpose', 'kind', 'listing_id', 'amount', 'coins',
    'cost', 'cost_coins', 'idempotency_key', 'client_spend_id',
  ]);
  if (unknown.length) return err(422, 'unknown_fields', { fields: unknown });
  const mismatch = requestCountryMismatch(actor, url, body);
  if (mismatch) return mismatch;
  const cfg = await loadCoinsConfig(actor.db, actor.user.country_code);
  const parsed = parseSpendBody(body, cfg, body.listing_id);
  if (parsed instanceof Response) return parsed;
  return spendOnListing(actor, parsed.listingId, parsed.product, parsed.idem);
}

async function listingBoost(
  request: Request, actor: Actor, url: URL, listingIdRaw: string,
): Promise<Response> {
  const body = await readOptionalBody(request);
  if (!body) return err(400, 'invalid_body');
  const unknown = unknownFields(body, [
    'product_id', 'purpose', 'kind', 'amount', 'coins', 'cost',
    'cost_coins', 'idempotency_key', 'client_spend_id',
  ]);
  if (unknown.length) return err(422, 'unknown_fields', { fields: unknown });
  const mismatch = requestCountryMismatch(actor, url, body);
  if (mismatch) return mismatch;
  const cfg = await loadCoinsConfig(actor.db, actor.user.country_code);
  // Default package: the shortest boost, so a bare boost call works
  // without inventing a price client-side.
  const withDefault = body.product_id === undefined &&
      body.purpose === undefined && body.kind === undefined
    ? { ...body, kind: 'boost' }
    : body;
  const parsed = parseSpendBody(withDefault, cfg, listingIdRaw);
  if (parsed instanceof Response) return parsed;
  return spendOnListing(actor, parsed.listingId, parsed.product, parsed.idem);
}

async function listingBoostQuote(
  actor: Actor, url: URL, listingIdRaw: string,
): Promise<Response> {
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  const listingId = safeId(listingIdRaw);
  if (!listingId) return err(422, 'listing_id_invalid');
  const cfg = await loadCoinsConfig(actor.db, actor.user.country_code);
  const now = Date.now();
  await refreshActorCoins(actor, cfg, now);
  const listing = await tryFirst<ListingSpendRow>(actor.db,
    'SELECT id, seller_id, status, boosted_until, boost_kind, ' +
    'deleted_at, expires_at FROM listings WHERE id = ? AND country_code = ?',
    [listingId, actor.user.country_code]);
  if (!listing || listing.seller_id !== actor.user.id ||
      listing.deleted_at !== null) {
    return err(404, 'listing_not_found');
  }
  if (await isDemoListing(actor.db, actor.user.country_code, listingId)) {
    return err(403, DEMO_LISTING_CODE);
  }
  const until = safeTs(listing.boosted_until) ? listing.boosted_until : null;
  const active = until !== null && until > now &&
    listing.boost_kind !== null;
  return jsonNoStore({
    ok: true,
    listing_id: listingId,
    balance: await coinsBalance(
      actor.db, actor.user.id, actor.user.country_code, cfg.epoch_ms),
    packages: publicPackages(cfg),
    boost_products: publicPackages(cfg),
    is_boosted: active,
    boost_kind: active ? listing.boost_kind : null,
    badge: active ? 'earned_upgrade' : null,
    boosted_until: active && until ? iso(until) : null,
    max_boosted_until_ms: now + MAX_BOOST_STACK_MS,
    max_stack_days: MAX_BOOST_STACK_MS / DAY_MS,
    purchasable: false,
    earn_via: ['referral_invite'],
  });
}

async function listingUnboost(
  actor: Actor, url: URL, listingIdRaw: string,
): Promise<Response> {
  const mismatch = queryCountryMismatch(actor, url);
  if (mismatch) return mismatch;
  const listingId = safeId(listingIdRaw);
  if (!listingId) return err(422, 'listing_id_invalid');
  const now = Date.now();
  const res = await actor.db.prepare(
    'UPDATE listings SET boosted_until = NULL, boost_kind = NULL, ' +
    'boost_product_id = NULL, boost_strength = 0, updated_at = ? ' +
    'WHERE id = ? AND country_code = ? AND seller_id = ?',
  ).bind(now, listingId, actor.user.country_code, actor.user.id).run();
  if (changesOf(res) === 0) return err(404, 'listing_not_found');
  await auditStmt(actor.db, actor.user.country_code, actor.user.id, 'user',
    'coins.boost_cancelled', 'listing', listingId,
    { refund_coins: 0 }, now).run();
  return jsonNoStore({
    ok: true, listing_id: listingId,
    is_boosted: false, boosted_until: null, refund_coins: 0,
  });
}

// --- referral/me + open -----------------------------------------------------

async function referralMe(actor: Actor): Promise<Response> {
  const cfg = await loadCoinsConfig(actor.db, actor.user.country_code);
  const now = Date.now();
  await qualifyReferrals(actor.db, actor.user.country_code, cfg, now);
  const code = await ensureReferralProfile(actor);
  const agg = await actor.db.prepare(
    'SELECT COUNT(*) AS invited, ' +
    "COALESCE(SUM(CASE WHEN status = 'qualified' THEN 1 ELSE 0 END), 0) " +
    'AS qualified, ' +
    "COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) " +
    'AS pending, ' +
    "COALESCE(SUM(CASE WHEN review_status = 'flagged' THEN 1 ELSE 0 END), 0) " +
    'AS flagged FROM referral_events ' +
    'WHERE referrer_id = ? AND country_code = ?',
  ).bind(actor.user.id, actor.user.country_code).first<{
    invited: number; qualified: number; pending: number; flagged: number;
  }>();
  const earned = await actor.db.prepare(
    'SELECT COALESCE(SUM(delta), 0) AS coins FROM coins_ledger ' +
    "WHERE user_id = ? AND country_code = ? AND reason = 'referral' " +
    'AND delta > 0 AND created_at >= ?',
  ).bind(actor.user.id, actor.user.country_code, cfg.epoch_ms)
    .first<{ coins: number }>();
  const { results: events } = await actor.db.prepare(
    'SELECT id, status, review_status, created_at, qualified_at ' +
    'FROM referral_events WHERE referrer_id = ? AND country_code = ? ' +
    'ORDER BY created_at DESC LIMIT 20',
  ).bind(actor.user.id, actor.user.country_code).all<{
    id: string; status: string; review_status: string;
    created_at: number; qualified_at: number | null;
  }>();
  const qualified = safeCount(agg?.qualified);
  const rewardCoins = safeCount(earned?.coins);
  const milestones = [1, 5, 10, 25, 50, 100];
  return jsonNoStore({
    code,
    referral_code: code,
    country_code: actor.user.country_code,
    invited_count: safeCount(agg?.invited),
    qualified_count: qualified,
    pending_count: safeCount(agg?.pending),
    pending_review_count: safeCount(agg?.flagged),
    reward_coins: rewardCoins,
    referral_coins: cfg.referral_coins,
    referral_invitee_coins: 0,
    referral_qualify_days: cfg.referral_qualify_days,
    referral_link_window_days: cfg.referral_link_window_days,
    referral_monthly_cap: cfg.referral_monthly_cap,
    referral_monthly_qualified_cap: cfg.referral_monthly_qualified_cap,
    referral_lifetime_cap: cfg.referral_lifetime_cap,
    referral_enabled: cfg.referral_enabled,
    badge: qualified >= 25
      ? 'referrer_gold'
      : qualified >= 10
        ? 'referrer_silver'
        : qualified >= 5
          ? 'referrer_bronze'
          : null,
    next_milestone: milestones.find((m) => m > qualified) ?? null,
    events: (Array.isArray(events) ? events : [])
      .filter((e) => e && typeof e === 'object' && safeId(e.id) !== null &&
        typeof e.status === 'string' && /^[a-z_]{1,32}$/.test(e.status) &&
        safeTs(e.created_at) &&
        (e.qualified_at === null || safeTs(e.qualified_at)))
      .map((e) => ({
        id: e.id,
        status: e.status,
        review_status: typeof e.review_status === 'string' &&
          /^[a-z_]{1,32}$/.test(e.review_status)
          ? e.review_status : 'none',
        created_at: iso(e.created_at),
        qualified_at: e.qualified_at ? iso(e.qualified_at) : null,
      })),
  });
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Record an invite open (guest) and, for a signed-in NEW account,
 *  link it to the referrer. This is the signup binding mechanism:
 *  the client carries the code through registration and calls this
 *  right after signup; linking closes after the configured window
 *  so old accounts cannot be farmed into referrals later. */
async function referralOpen(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const body = await readOptionalBody(request);
  if (!body) return err(400, 'invalid_body');
  const unknown = unknownFields(body, ['code', 'referral_code', 'visitor_id']);
  if (unknown.length) return err(422, 'unknown_fields', { fields: unknown });
  if (body.code !== undefined && body.referral_code !== undefined &&
      body.code !== body.referral_code) {
    return err(422, 'code_conflict');
  }
  const code = strictString(
    body.code ?? body.referral_code, 6, 32, /^[A-Za-z0-9_-]+$/,
  )?.toUpperCase();
  if (!code) return err(422, 'code_invalid');
  const actor = await optionalPrivate(request, env, '/api/referral/open');
  if (actor && 'error' in actor) return actor.error;

  // The code's own country scopes the lookup; a signed-in invitee
  // only ever links inside their account country (foreign = 404).
  const db = actor ? actor.db : env.DB;
  if (!db) return dbNotConfigured();
  let profile: { user_id: string; country_code: string } | null = null;
  if (actor) {
    profile = await db.prepare(
      'SELECT user_id, country_code FROM referral_profiles ' +
      'WHERE code = ? AND country_code = ?',
    ).bind(code, actor.user.country_code)
      .first<{ user_id: string; country_code: string }>();
  } else {
    const seen = new Set<D1Database>();
    for (const cc of ['EG', 'SA', 'AE', 'KW', 'QA', 'BH', 'OM']) {
      const cdb = dbForCountry(env, cc) ?? db;
      if (seen.has(cdb)) continue;
      seen.add(cdb);
      profile = await cdb.prepare(
        'SELECT user_id, country_code FROM referral_profiles WHERE code = ?',
      ).bind(code).first<{ user_id: string; country_code: string }>();
      if (profile) break;
    }
  }
  if (!profile || safeId(profile.user_id) === null ||
      typeof profile.country_code !== 'string' ||
      !isSupportedCountry(profile.country_code)) {
    return err(404, 'referral_code_not_found');
  }
  const country = profile.country_code;
  const countryError = validateCountries(
    collectCountries(url, body), country,
  );
  if (countryError) return countryError;
  const countryDb = actor ? actor.db : dbForCountry(env, country) ?? db;
  const cfg = await loadCoinsConfig(countryDb, country);
  if (!cfg.referral_enabled) return err(403, 'referral_disabled');

  let visitorHash: string;
  if (actor) {
    visitorHash = await sha256Hex(`user:${actor.user.id}`);
  } else {
    const visitorId = safeId(body.visitor_id, 8, 128);
    if (!visitorId) return err(422, 'visitor_id_required');
    visitorHash = await sha256Hex(`visitor:${visitorId}`);
  }
  // Self-referral is rejected BEFORE recording the open, so a
  // refused self-open never inflates the referrer's open stats.
  if (actor && profile.user_id === actor.user.id) {
    return err(422, 'self_referral_not_allowed');
  }
  const now = Date.now();
  const openRes = await countryDb.prepare(
    'INSERT OR IGNORE INTO referral_opens (id, country_code, code, ' +
    'referrer_id, visitor_hash, user_id, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    newId(), country, code, profile.user_id, visitorHash,
    actor ? actor.user.id : null, now,
  ).run();
  const recorded = changesOf(openRes) > 0;

  if (!actor) {
    return jsonNoStore({ ok: true, recorded, country_code: country });
  }
  const existing = await actor.db.prepare(
    'SELECT id, referrer_id, status, country_code FROM referral_events ' +
    'WHERE invitee_id = ?',
  ).bind(actor.user.id).first<{
    id: string; referrer_id: string; status: string; country_code: string;
  }>();
  if (existing) {
    if (existing.country_code !== country ||
        existing.referrer_id !== profile.user_id) {
      return err(409, 'already_referred');
    }
    return jsonNoStore({
      ok: true, recorded, linked: true, replayed: true,
      status: typeof existing.status === 'string' &&
        /^[a-z_]{1,32}$/.test(existing.status) ? existing.status : 'pending',
      country_code: country,
    });
  }
  // Signup window: only a new account can be linked. The account
  // creation stamp comes from the DB row, never the client.
  const invitee = await tryFirst<{ created_at: number }>(actor.db,
    'SELECT created_at FROM users WHERE id = ? AND country_code = ?',
    [actor.user.id, country]);
  if (!invitee || !safeTs(invitee.created_at)) {
    return err(500, 'internal_error');
  }
  if (now - invitee.created_at >
      cfg.referral_link_window_days * DAY_MS) {
    return err(422, 'referral_link_window_closed', {
      link_window_days: cfg.referral_link_window_days,
    });
  }
  const eventId = newId();
  try {
    await actor.db.prepare(
      'INSERT INTO referral_events (id, country_code, referrer_id, ' +
      'invitee_id, code, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      eventId, country, profile.user_id, actor.user.id, code,
      'pending', now,
    ).run();
  } catch {
    // UNIQUE(invitee_id) race: the winner decides replay vs conflict.
    const raced = await actor.db.prepare(
      'SELECT referrer_id, status FROM referral_events WHERE invitee_id = ?',
    ).bind(actor.user.id).first<{ referrer_id: string; status: string }>();
    if (raced && raced.referrer_id === profile.user_id) {
      return jsonNoStore({
        ok: true, recorded, linked: true, replayed: true,
        status: raced.status, country_code: country,
      });
    }
    return err(409, 'already_referred');
  }
  await qualifyReferrals(actor.db, country, cfg, now);
  const after = await actor.db.prepare(
    'SELECT status, review_status FROM referral_events WHERE id = ?',
  ).bind(eventId).first<{ status: string; review_status: string }>();
  return jsonNoStore({
    ok: true,
    recorded,
    linked: true,
    replayed: false,
    status: typeof after?.status === 'string' &&
      /^[a-z_]{1,32}$/.test(after.status) ? after.status : 'pending',
    review_status: typeof after?.review_status === 'string'
      ? after.review_status : 'none',
    country_code: country,
  }, 201);
}

// --- analytics (not an economy surface) ------------------------------------

const PII_KEYS = new Set([
  'email', 'phone', 'phone_e164', 'name', 'display_name', 'password',
  'token', 'access_token', 'refresh_token', 'ip', 'ip_address', 'address',
  'latitude', 'longitude', 'lat', 'lng', 'device_id', 'advertising_id',
  'user_agent', 'cookie', 'session', 'session_id',
]);
const EVENT_NAME_RE = /^[a-z][a-z0-9_.-]{1,63}$/;
const EMAIL_LIKE_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;

// Flat client events (web lib/analytics.js + mobile analytics.js,
// batched {events:[...]} flush 10s/20/hide): dimensions ride at the
// top level of each event, not inside props. Accept exactly the
// fields those clients send, validate each with its own bound, and
// store them merged into props_json. Anything else stays refused:
// unknown fields 422, PII keys inside props stay banned, and the
// country is still stamped server-side (client country_code is
// shape-checked, never trusted, never stored as a dimension).
const FLAT_STRING_FIELDS: Record<string, number> = {
  path: 512, category: 128, device_type: 64, os: 64, browser: 64,
  source: 256, campaign: 256, referrer: 512,
};
const ANALYTICS_ID_RE = /^[vs]_[A-Za-z0-9_-]{1,128}$/;
const FLAT_FIELDS = [
  ...Object.keys(FLAT_STRING_FIELDS),
  'visitor_id', 'session_id', 'listing_id', 'duration_ms',
  'screen_width', 'screen_height',
];
const MAX_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

function validateEvent(raw: unknown): { name: string; props: Body } | Response {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return err(422, 'event_invalid');
  }
  const event = raw as Body;
  const unknown = unknownFields(event, [
    'name', 'event', 'type', 'props', 'properties', ...FLAT_FIELDS,
  ]);
  if (unknown.length) return err(422, 'unknown_fields', { fields: unknown });
  const name = strictString(
    event.name ?? event.event ?? event.type, 2, 64, EVENT_NAME_RE,
  );
  if (!name) return err(422, 'event_name_invalid');
  // Removed-economy funnels stay refused; earned referral/coin
  // events are legitimate product analytics (no PII, see below).
  if (/(wallet|showcase|stake|wager|affiliate|topup|checkout|payment|subscription|premium)/.test(name)) {
    return err(422, 'event_name_invalid');
  }
  // Client country claims: syntax/conflict checked like the
  // top-level fields; the stamped country is decided by the caller.
  const countryError = validateCountries(collectCountries(null, event), null);
  if (countryError) return countryError;
  const propsRaw = event.props ?? event.properties ?? {};
  if (!propsRaw || typeof propsRaw !== 'object' || Array.isArray(propsRaw)) {
    return err(422, 'props_invalid');
  }
  const entries = Object.entries(propsRaw as Body);
  if (entries.length > 10) return err(422, 'props_too_many');
  const props: Body = {};
  for (const [key, value] of entries) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(key)) {
      return err(422, 'prop_key_invalid', { key });
    }
    if (PII_KEYS.has(key)) return err(422, 'pii_not_allowed', { key });
    if (/(wallet|showcase|stake|wager|affiliate|topup|checkout|payment|subscription|premium)/.test(key)) {
      return err(422, 'prop_key_invalid', { key });
    }
    if (typeof value === 'string') {
      if (value.length > 128) return err(422, 'prop_value_too_long', { key });
      if (UNSAFE_TEXT_RE.test(value)) {
        return err(422, 'prop_value_invalid', { key });
      }
      if (EMAIL_LIKE_RE.test(value)) {
        return err(422, 'pii_not_allowed', { key });
      }
      props[key] = value;
    } else if (typeof value === 'boolean') {
      props[key] = value;
    } else if (typeof value === 'number' && Number.isFinite(value) &&
               Math.abs(value) <= 1e12) {
      props[key] = value;
    } else if (value === null) {
      props[key] = null;
    } else {
      return err(422, 'prop_value_invalid', { key });
    }
  }
  // Flat dimensions (validated, bounded; absent/null/'' = not sent,
  // matching the clients' undefined-omission). Flat wins over a
  // same-named prop: the client shape is authoritative.
  for (const [key, max] of Object.entries(FLAT_STRING_FIELDS)) {
    const value = event[key];
    if (value === undefined || value === null || value === '') continue;
    const clean = strictString(value, 1, max);
    if (!clean) return err(422, 'prop_value_invalid', { key });
    if (EMAIL_LIKE_RE.test(clean)) {
      return err(422, 'pii_not_allowed', { key });
    }
    props[key] = clean;
  }
  const idFields: Array<[string, string]> = [
    ['visitor_id', 'v_'], ['session_id', 's_'],
  ];
  for (const [key, prefix] of idFields) {
    const value = event[key];
    if (value === undefined || value === null || value === '') continue;
    // Pseudonymous consent-gated analytics ids only, in the exact
    // shape the clients mint -- never an auth session or device id.
    if (typeof value !== 'string' || !ANALYTICS_ID_RE.test(value)
        || !value.startsWith(prefix)) {
      return err(422, 'prop_value_invalid', { key });
    }
    props[key] = value;
  }
  const listingId = event.listing_id;
  if (listingId !== undefined && listingId !== null && listingId !== '') {
    if (typeof listingId === 'number') {
      if (!Number.isSafeInteger(listingId) || listingId <= 0) {
        return err(422, 'prop_value_invalid', { key: 'listing_id' });
      }
      props.listing_id = listingId;
    } else {
      const clean = strictString(listingId, 1, 128);
      if (!clean || EMAIL_LIKE_RE.test(clean)) {
        return err(422, 'prop_value_invalid', { key: 'listing_id' });
      }
      props.listing_id = clean;
    }
  }
  const duration = event.duration_ms;
  if (duration !== undefined && duration !== null) {
    if (typeof duration !== 'number' || !Number.isFinite(duration)
        || duration < 0 || duration > MAX_DURATION_MS) {
      return err(422, 'prop_value_invalid', { key: 'duration_ms' });
    }
    props.duration_ms = Math.floor(duration);
  }
  for (const key of ['screen_width', 'screen_height']) {
    const value = event[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)
        || value < 0 || value > 100000) {
      return err(422, 'prop_value_invalid', { key });
    }
    props[key] = Math.floor(value);
  }
  if (Object.keys(props).length > 24) return err(422, 'props_too_many');
  return { name, props };
}

async function analyticsEvents(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const body = await readOptionalBody(request);
  if (!body) return err(400, 'invalid_body');
  const unknown = unknownFields(body, [
    'events', 'name', 'event', 'type', 'props', 'properties',
    ...FLAT_FIELDS,
  ]);
  if (unknown.length) return err(422, 'unknown_fields', { fields: unknown });
  let rawEvents: unknown[];
  if (body.events !== undefined) {
    if (!Array.isArray(body.events) || body.events.length < 1 ||
        body.events.length > 20) {
      return err(422, 'events_invalid', { max: 20 });
    }
    rawEvents = body.events;
  } else {
    rawEvents = [body];
  }
  const events: { name: string; props: Body }[] = [];
  for (const raw of rawEvents) {
    const validated = validateEvent(raw);
    if (validated instanceof Response) return validated;
    events.push(validated);
  }
  const actor = await optionalPrivate(request, env, '/api/analytics/events');
  if (actor && 'error' in actor) return actor.error;
  // Country is stamped server-side: account country when signed in,
  // else the resolved browse country. Client country input is ignored.
  let country: string;
  let db: D1Database | undefined;
  if (actor) {
    country = actor.user.country_code;
    db = actor.db;
  } else {
    const resolved = resolveRequestCountry(request, url, env);
    if ('error' in resolved) return resolved.error;
    country = resolved.country;
    db = dbForCountry(env, country) ?? env.DB;
  }
  if (!db) return dbNotConfigured();
  // Syntax/conflicts are rejected; a well-formed client country is
  // still never trusted for stamping (account/resolved country wins,
  // per the documented analytics contract).
  const countryError = validateCountries(collectCountries(url, body), null);
  if (countryError) return countryError;
  const now = Date.now();
  await db.batch(events.map((event) => db.prepare(
    'INSERT INTO analytics_events (id, country_code, user_id, event_name, ' +
    'props_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).bind(
    newId(), country, actor?.user.id ?? null, event.name,
    JSON.stringify(event.props), now,
  )));
  return jsonNoStore({ ok: true, accepted: events.length, country_code: country }, 201);
}

// --- dispatcher -------------------------------------------------------------

/** Publish hook kept as an explicit no-op: publishing awards
 *  nothing — referral invites are the only way to earn. */
export async function awardPublishCoins(
  _db: D1Database, _env: Env,
  _opts: { sellerId: string; country: string; listingId: string },
): Promise<{ awarded: number; replayed: boolean; reason: string }> {
  return { awarded: 0, replayed: false, reason: 'referral_only' };
}

const BOOST_RE = /^\/api\/listings\/([^/]+)\/boost(\/quote)?$/;

export async function handlePhase5CoinsRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  try {
    const gated = economyGate(url.pathname);
    if (gated) return gated;
    const pathname = url.pathname.replace(/\/{2,}/g, '/')
      .replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase() === 'HEAD'
      ? 'GET' : request.method.toUpperCase();

    if (pathname === '/api/analytics/events') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return await analyticsEvents(request, env, url);
    }
    if (pathname === '/api/economy/config') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return await economyConfigRoute(request, env, url);
    }
    if (pathname === '/api/referral/open') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return await referralOpen(request, env, url);
    }
    const boostMatch = BOOST_RE.exec(pathname);
    const privatePaths = new Set([
      '/api/coins/me', '/api/coins/ledger', '/api/coins/spend',
      '/api/referral/me',
    ]);
    if (!privatePaths.has(pathname) && !boostMatch) return null;

    const actor = await requireActor(request, env, 'personal', pathname);
    if (!isActor(actor)) return actor.error;
    if (!actor.user || safeId(actor.user.id) === null ||
        typeof actor.user.country_code !== 'string' ||
        !isSupportedCountry(actor.user.country_code) || !actor.db) {
      return err(500, 'internal_error');
    }
    if (boostMatch) {
      const listingId = boostMatch[1]!;
      if (boostMatch[2]) {
        if (method !== 'GET') return methodNotAllowed(['GET']);
        return await listingBoostQuote(actor, url, listingId);
      }
      if (method === 'POST') {
        return await listingBoost(request, actor, url, listingId);
      }
      if (method === 'DELETE') {
        return await listingUnboost(actor, url, listingId);
      }
      return methodNotAllowed(['POST', 'DELETE']);
    }
    switch (pathname) {
      case '/api/coins/me': {
        if (method !== 'GET') return methodNotAllowed(['GET']);
        const mismatch = queryCountryMismatch(actor, url);
        if (mismatch) return mismatch;
        return await coinsMe(actor);
      }
      case '/api/coins/ledger': {
        if (method !== 'GET') return methodNotAllowed(['GET']);
        const mismatch = queryCountryMismatch(actor, url);
        if (mismatch) return mismatch;
        return await coinsLedger(actor, url);
      }
      case '/api/coins/spend': {
        if (method !== 'POST') return methodNotAllowed(['POST']);
        return await spendCoins(request, actor, url);
      }
      case '/api/referral/me': {
        if (method !== 'GET') return methodNotAllowed(['GET']);
        const mismatch = queryCountryMismatch(actor, url);
        if (mismatch) return mismatch;
        return await referralMe(actor);
      }
      default:
        return null;
    }
  } catch {
    return err(500, 'internal_error');
  }
}
