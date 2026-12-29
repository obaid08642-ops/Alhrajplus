// Phase 5 group A: coins/economy (19 routes).
//   GET  /api/coins/me | /api/coins/ledger
//   POST /api/coins/claim-welcome-bonus | /api/coins/spend
//   GET  /api/wallet/me | /api/wallet/transactions        (coins aliases)
//   POST /api/wallet/claim-welcome-bonus | /api/wallet/spend (aliases)
//   POST /api/wallet/topup   -> always refused, coins_not_for_sale
//   GET  /api/economy/config
//   GET  /api/missions, POST /api/missions/{key}/claim
//   GET  /api/referral/me, POST /api/referral/open,
//   GET  /api/referral/leaderboard
//   GET  /api/ads, POST /api/ads/{aid}/impression | /click
//   POST /api/analytics/events
//
// Product rules: direct classifieds only — NO payments, escrow, shipping
// or money wallet. Coins are earned only (welcome bonus, publish-tier
// missions, qualified referral) and spent only on listing boost/feature.
// There is no purchase path: topup refuses for guests and members alike
// and never credits. Wallet routes are read/spend aliases over the same
// coins_ledger (legacy answered 410; the Phase 5 plan re-lists them as
// the coins surface, so they serve coins data, never cash).
//
// Ledger integrity: coins_ledger is the truth (no balance column).
// Every credit/spend is ONE D1 batch whose INSERT ... SELECT computes
// balance_after from SUM(delta) and is gated on the monthly earn cap
// (credits) or balance >= cost (spends), so the balance can never go
// negative and a partial write cannot land. Idempotency keys are
// namespaced per user+purpose in the ledger: replaying the same key with
// the same payload returns the original row; the same key with a
// different payload is 409 idempotency_conflict. Spends/credits also
// write audit_log in the same batch.
//
// Isolation: private surfaces use the ACCOUNT country (a differing
// client country is 409 country_switch_required); public surfaces
// (economy config, ads, leaderboard, analytics, referral open) resolve
// explicit > cf > default. Foreign-country entities are plain 404s.
// Guests get 401 auth_required on private routes; a supplied-but-invalid
// token never silently downgrades to guest on public routes either.
//
// Economy config: code defaults below (legacy snapshot values), with
// per-country overrides read from economy_config (migration 0018; the
// admin write surface is Phase 5 group C). Invalid override values are
// ignored in favour of the default. WELCOME_COINS_BONUS env sits between
// the two. Spend prices are server-side only — a client amount that
// disagrees with the product price is rejected, never honoured.
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import {
  dbNotConfigured, isActor, requireActor, resolveRequestCountry,
  type Actor,
} from './listings-routes.ts';
import { dbForCountry, isSupportedCountry } from './logic.mjs';

export const PHASE5_COINS_ROUTES = [
  'GET /api/coins/me',
  'GET /api/coins/ledger',
  'POST /api/coins/claim-welcome-bonus',
  'POST /api/coins/spend',
  'GET /api/wallet/me',
  'GET /api/wallet/transactions',
  'POST /api/wallet/claim-welcome-bonus',
  'POST /api/wallet/spend',
  'POST /api/wallet/topup',
  'GET /api/economy/config',
  'GET /api/missions',
  'POST /api/missions/{key}/claim',
  'GET /api/referral/me',
  'POST /api/referral/open',
  'GET /api/referral/leaderboard',
  'GET /api/ads',
  'POST /api/ads/{aid}/impression',
  'POST /api/ads/{aid}/click',
  'POST /api/analytics/events',
] as const;

type Body = Record<string, unknown>;
const DAY_MS = 24 * 60 * 60 * 1000;
const err = (status: number, code: string, extra: Body = {}): Response =>
  errorJson(status, code, code, extra);
const iso = (ms: number): string => new Date(ms).toISOString();
const newId = (): string => crypto.randomUUID();

// --- economy config ---------------------------------------------------------

export interface BoostProduct {
  id: string;
  kind: 'boost' | 'feature';
  cost: number;
  duration_hours: number;
  strength: number;
}
export interface EconomyConfig {
  welcome_coins: number;
  publish_coins: number;
  referral_coins: number;
  referral_invitee_coins: number;
  referral_qualify_days: number;
  monthly_earn_cap: number;
  coins_expiry_days: number;
  boost_products: BoostProduct[];
  // Remaining ECONOMY_PUBLIC_KEYS (backend/coins_economy.py): the public
  // config route must carry every key FastAPI returns, or clients that
  // read caps/milestones/discounts silently fall back to stale defaults.
  share_open_coins: number;
  referral_enabled: boolean;
  share_rewards_enabled: boolean;
  concurrent_featured_limit: number;
  level_concurrent_limits: Record<string, number>;
  inventory_cap_pct: number;
  scarcity_threshold_pct: number;
  scarcity_markup_pct: number;
  coins_expiry_warning_days: number;
  publish_daily_cap: number;
  publish_hold_hours: number;
  publish_clawback_days: number;
  publish_milestones: Record<string, number>;
  referral_milestones: Record<string, number>;
  referral_monthly_cap: number;
  share_daily_cap: number;
  publish_network_daily_cap: number;
  share_network_daily_cap: number;
  share_visitor_daily_cap: number;
  referral_network_monthly_cap: number;
  welcome_network_daily_cap: number;
  level_discounts: Record<string, number>;
}
const DEFAULT_CONFIG: EconomyConfig = {
  welcome_coins: 30,
  publish_coins: 5,
  referral_coins: 20,
  referral_invitee_coins: 20,
  referral_qualify_days: 7,
  monthly_earn_cap: 600,
  coins_expiry_days: 180,
  share_open_coins: 1,
  referral_enabled: true,
  share_rewards_enabled: true,
  concurrent_featured_limit: 1,
  level_concurrent_limits: { '1': 1, '2': 2, '3': 3, '4': 3 },
  inventory_cap_pct: 20,
  scarcity_threshold_pct: 15,
  scarcity_markup_pct: 50,
  coins_expiry_warning_days: 14,
  publish_daily_cap: 30,
  publish_hold_hours: 48,
  publish_clawback_days: 7,
  publish_milestones: { '5': 25, '10': 50, '25': 100, '50': 200, '100': 400, '250': 800 },
  referral_milestones: { '5': 50, '10': 120, '25': 300, '50': 700 },
  referral_monthly_cap: 200,
  share_daily_cap: 10,
  publish_network_daily_cap: 90,
  share_network_daily_cap: 20,
  share_visitor_daily_cap: 3,
  referral_network_monthly_cap: 200,
  welcome_network_daily_cap: 300,
  level_discounts: { '3': 10, '4': 15 },
  boost_products: [
    { id: 'boost_24h', kind: 'boost', cost: 10, duration_hours: 24, strength: 1 },
    { id: 'feature_1h', kind: 'feature', cost: 15, duration_hours: 1, strength: 1 },
    { id: 'feature_24h', kind: 'feature', cost: 30, duration_hours: 24, strength: 2 },
  ],
};
const INT_CONFIG_RANGES: Record<string, [number, number]> = {
  welcome_coins: [0, 10000],
  publish_coins: [0, 1000],
  referral_coins: [0, 10000],
  referral_invitee_coins: [0, 10000],
  referral_qualify_days: [0, 365],
  monthly_earn_cap: [1, 1000000],
  coins_expiry_days: [1, 3650],
  share_open_coins: [0, 10000],
  concurrent_featured_limit: [1, 50],
  inventory_cap_pct: [1, 100],
  scarcity_threshold_pct: [0, 100],
  scarcity_markup_pct: [0, 500],
  coins_expiry_warning_days: [0, 90],
  publish_daily_cap: [0, 100000],
  publish_hold_hours: [0, 24 * 30],
  publish_clawback_days: [0, 90],
  referral_monthly_cap: [0, 1000000],
  share_daily_cap: [0, 10000],
  publish_network_daily_cap: [0, 1000000],
  share_network_daily_cap: [0, 1000000],
  share_visitor_daily_cap: [0, 10000],
  referral_network_monthly_cap: [0, 1000000],
  welcome_network_daily_cap: [0, 1000000],
};
const BOOL_CONFIG_KEYS = ['referral_enabled', 'share_rewards_enabled'] as const;
/** Dict config keys -> [keyMin, keyMax, valueMin, valueMax], mirroring
 * normalize_level_limits / normalize_level_discounts /
 * normalize_milestones in backend/coins_economy.py. */
const DICT_CONFIG_RANGES: Record<string, [number, number, number, number]> = {
  level_concurrent_limits: [1, 10, 1, 50],
  level_discounts: [1, 10, 0, 90],
  publish_milestones: [1, 1000000, 0, 1000000],
  referral_milestones: [1, 1000000, 0, 1000000],
};
function validDictConfig(
  raw: unknown, range: [number, number, number, number],
): Record<string, number> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length < 1 || entries.length > 64) return null;
  const out: Record<string, number> = {};
  for (const [k, v] of entries) {
    if (!/^(0|[1-9]\d*)$/.test(k)) return null;
    const key = Number(k);
    if (!isStrictInt(key, range[0], range[1]) ||
        !isStrictInt(v, range[2], range[3])) return null;
    out[String(key)] = v;
  }
  return out;
}

function validBoostProducts(raw: unknown): BoostProduct[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 20) return null;
  const out: BoostProduct[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const p = item as Body;
    if (typeof p.id !== 'string' || !/^[a-z0-9_]{2,64}$/.test(p.id)) return null;
    if (seen.has(p.id)) return null;
    seen.add(p.id);
    if (p.kind !== 'boost' && p.kind !== 'feature') return null;
    if (!isStrictInt(p.cost, 1, 100000)) return null;
    if (!isStrictInt(p.duration_hours, 1, 24 * 30)) return null;
    const strength = p.strength === undefined ? 1 : p.strength;
    if (!isStrictInt(strength, 1, 10)) return null;
    out.push({
      id: p.id, kind: p.kind, cost: p.cost,
      duration_hours: p.duration_hours, strength,
    });
  }
  return out;
}

/** Code defaults <- WELCOME_COINS_BONUS env <- economy_config rows. */
async function loadConfig(
  db: D1Database | null, country: string, env: Env,
): Promise<EconomyConfig> {
  const cfg: EconomyConfig = {
    ...DEFAULT_CONFIG,
    boost_products: DEFAULT_CONFIG.boost_products.map((p) => ({ ...p })),
    level_concurrent_limits: { ...DEFAULT_CONFIG.level_concurrent_limits },
    publish_milestones: { ...DEFAULT_CONFIG.publish_milestones },
    referral_milestones: { ...DEFAULT_CONFIG.referral_milestones },
    level_discounts: { ...DEFAULT_CONFIG.level_discounts },
  };
  const envWelcome = env.WELCOME_COINS_BONUS;
  if (typeof envWelcome === 'string' && /^\d+$/.test(envWelcome.trim())) {
    const n = Number(envWelcome.trim());
    if (n <= 10000) cfg.welcome_coins = n;
  }
  if (!db) return cfg;
  const { results } = await db.prepare(
    'SELECT key, value_json FROM economy_config WHERE country_code = ?',
  ).bind(country).all<{ key: string; value_json: string }>();
  if (!Array.isArray(results)) return cfg;
  for (const row of results) {
    if (!row || typeof row !== 'object' || typeof row.key !== 'string' ||
        typeof row.value_json !== 'string' || row.value_json.length > 65536) {
      continue;
    }
    let value: unknown;
    try { value = JSON.parse(row.value_json); } catch { continue; }
    if (row.key === 'boost_products') {
      const products = validBoostProducts(value);
      if (products) cfg.boost_products = products;
      continue;
    }
    if ((BOOL_CONFIG_KEYS as readonly string[]).includes(row.key)) {
      if (typeof value === 'boolean') {
        (cfg as unknown as Record<string, unknown>)[row.key] = value;
      }
      continue;
    }
    const dictRange = DICT_CONFIG_RANGES[row.key];
    if (dictRange) {
      const dict = validDictConfig(value, dictRange);
      if (dict) {
        // Level maps merge over defaults (normalize_level_*); milestone
        // maps replace wholesale when non-empty (normalize_milestones).
        const merged = row.key.endsWith('_milestones')
          ? dict
          : { ...(cfg as unknown as Record<string, Record<string, number>>)[row.key], ...dict };
        (cfg as unknown as Record<string, unknown>)[row.key] = merged;
      }
      continue;
    }
    const range = INT_CONFIG_RANGES[row.key];
    if (range && isStrictInt(value, range[0], range[1])) {
      (cfg as unknown as Record<string, unknown>)[row.key] = value;
    }
  }
  return cfg;
}

// --- input validation -------------------------------------------------------

/** Strict JSON integer: booleans, floats, strings and huge values fail. */
function isStrictInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) &&
    v >= min && v <= max;
}
const UNSAFE_TEXT_RE =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const DISPLAY_UNSAFE_RE =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
function strictString(
  v: unknown, min: number, max: number, pattern?: RegExp,
): string | null {
  if (typeof v !== 'string') return null;
  // Padded or control/bidi-carrying values are malformed, never trimmed
  // into a different identifier than the client sent.
  if (v !== v.trim() || UNSAFE_TEXT_RE.test(v)) return null;
  if (v.length < min || v.length > max) return null;
  if (pattern && !pattern.test(v)) return null;
  return v;
}
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const safeId = (v: unknown, min = 1, max = 128): string | null =>
  strictString(v, min, max, ID_RE);
/** Bounded, control/bidi-free echo of untrusted input in error bodies. */
function echoSafe(v: unknown): string {
  return typeof v === 'string'
    ? v.replace(new RegExp(UNSAFE_TEXT_RE.source, 'g'), '').slice(0, 64)
    : '';
}
const MAX_TS = 253402300799999;
const safeTs = (v: unknown): v is number =>
  isStrictInt(v, 0, MAX_TS);
const safeCount = (v: unknown): number =>
  isStrictInt(v, 0, Number.MAX_SAFE_INTEGER) ? v : 0;
const safeSigned = (v: unknown): number =>
  isStrictInt(v, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) ? v : 0;
/** Strict D1 changes: string/BigInt/missing meta is never a success. */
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

/** Empty body -> {}; malformed / oversized / non-object -> null. */
async function readOptionalBody(request: Request): Promise<Body | null> {
  try {
    // Cap in BYTES while streaming: a char cap lets multibyte bodies
    // through at multiples of the limit, and text() reads unbounded.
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

/** Reject fields outside the route's allowlist (country fields always
 *  allowed so the mismatch check below can see them). */
function unknownFields(body: Body, allowed: string[]): string[] {
  const ok = new Set([...allowed, 'country', 'country_code', 'cc']);
  return Object.keys(body).filter((k) => !ok.has(k))
    .slice(0, 20).map(echoSafe);
}

const COUNTRY_FIELDS = ['country', 'country_code', 'cc'] as const;
/** Every country value the client sent (query duplicates and all body
 *  field aliases). A second, differing value is never silently ignored:
 *  country isolation is absolute, so conflicts are rejected outright. */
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

/** Strict integer query param: absent -> fallback, garbage -> 'invalid',
 *  out of range clamps (house convention). */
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

async function requirePrivate(
  request: Request, env: Env, action: string, pathname: string,
): Promise<Actor | { error: Response }> {
  return requireActor(request, env, action, pathname);
}

/** Public route actor: guest when no token, error when a token was
 *  supplied but is invalid/unverifiable (never silent downgrade). */
async function optionalPrivate(
  request: Request, env: Env, pathname: string,
): Promise<Actor | null | { error: Response }> {
  if (!request.headers.get('authorization')) return null;
  const actor = await requireActor(request, env, 'coins', pathname);
  if (isActor(actor) && (!actor.user || safeId(actor.user.id) === null ||
      typeof actor.user.country_code !== 'string' ||
      !isSupportedCountry(actor.user.country_code) || !actor.db)) {
    return { error: err(500, 'internal_error') };
  }
  return isActor(actor) ? actor : actor;
}

// --- ledger core ------------------------------------------------------------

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
}
const LEDGER_COLUMNS =
  'id, user_id, country_code, delta, balance_after, reason, ref_type, ' +
  'ref_id, idempotency_key, created_at';

/** A ledger row is only ever echoed/acted on when every field is
 *  well-formed and it belongs to the expected user+country. Garbage or
 *  foreign rows (BigInt deltas, string timestamps, cross-country rows)
 *  are dropped/conflict, never serialized. */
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
    isStrictInt(r.balance_after, -Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER) &&
    typeof r.reason === 'string' && /^[a-z_]{1,64}$/.test(r.reason) &&
    (r.ref_type === null || safeId(r.ref_type, 1, 64) !== null) &&
    (r.ref_id === null || safeId(r.ref_id) !== null) &&
    typeof r.idempotency_key === 'string' &&
    r.idempotency_key.length >= 1 && r.idempotency_key.length <= 256 &&
    !UNSAFE_TEXT_RE.test(r.idempotency_key) &&
    safeTs(r.created_at);
}

function publicLedgerRow(row: LedgerRow): Body {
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
    created_at: iso(row.created_at),
    created_at_ms: row.created_at,
  };
}

// Balance is PER COUNTRY: a user who switches account country keeps the
// old country's ledger frozen there; it must never fund spends (or inflate
// balance_after) in the new country. Every SUM(delta) in this module is
// therefore country-filtered.
async function balanceOf(
  db: D1Database, userId: string, country: string,
): Promise<number> {
  const row = await db.prepare(
    'SELECT COALESCE(SUM(delta), 0) AS balance FROM coins_ledger ' +
    'WHERE user_id = ? AND country_code = ?',
  ).bind(userId, country).first<{ balance: number }>();
  return safeSigned(row?.balance);
}

async function ledgerByKey(
  db: D1Database, idempotencyKey: string,
): Promise<LedgerRow | null> {
  return db.prepare(
    `SELECT ${LEDGER_COLUMNS} FROM coins_ledger WHERE idempotency_key = ?`,
  ).bind(idempotencyKey).first<LedgerRow>();
}

function auditStmt(
  db: D1Database, actor: Actor, action: string,
  targetType: string, targetId: string, details: Body, now: number,
  gateLedgerId?: string,
): D1PreparedStatement {
  const sql =
    'INSERT INTO audit_log (id, country_code, actor_id, actor_kind, action, ' +
    'target_type, target_id, details_json, created_at) ' +
    (gateLedgerId
      ? 'SELECT ?, ?, ?, \'user\', ?, ?, ?, ?, ? WHERE EXISTS ' +
        '(SELECT 1 FROM coins_ledger WHERE id = ?)'
      : 'VALUES (?, ?, ?, \'user\', ?, ?, ?, ?, ?)');
  const values: unknown[] = [
    newId(), actor.user.country_code, actor.user.id, action,
    targetType, targetId, JSON.stringify(details), now,
  ];
  if (gateLedgerId) values.push(gateLedgerId);
  return db.prepare(sql).bind(...values);
}

type CreditResult =
  | { row: LedgerRow; replayed: boolean }
  | { error: Response };

/**
 * Credit earned coins exactly once per idempotency key. The INSERT is
 * gated on the monthly earn cap inside the same statement that computes
 * balance_after; audit lands in the same batch, gated on the ledger row.
 * `extra` statements (e.g. mission claim) join the batch, each expected
 * to gate itself on the ledger id so a capped credit writes nothing.
 */
async function creditOnce(
  actor: Actor,
  opts: {
    amount: number;
    reason: string;
    refType: string;
    refId: string;
    idempotencyKey: string;
    monthlyCap: number;
    action: string;
    extra?: (ledgerId: string, now: number) => D1PreparedStatement[];
  },
): Promise<CreditResult> {
  const { db, user } = actor;
  const existing = await ledgerByKey(db, opts.idempotencyKey);
  if (existing) {
    if (!validLedgerRow(existing, user.id, user.country_code) ||
        existing.delta !== opts.amount ||
        existing.reason !== opts.reason || existing.ref_id !== opts.refId) {
      return { error: err(409, 'idempotency_conflict') };
    }
    return { row: existing, replayed: true };
  }
  const now = Date.now();
  const monthStart = Date.UTC(
    new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1,
  );
  const ledgerId = newId();
  const statements: D1PreparedStatement[] = [
    db.prepare(
      'INSERT INTO coins_ledger (id, user_id, country_code, delta, ' +
      'balance_after, reason, ref_type, ref_id, idempotency_key, created_at) ' +
      'SELECT ?, ?, ?, ?, ' +
      '(SELECT COALESCE(SUM(delta), 0) FROM coins_ledger ' +
      'WHERE user_id = ? AND country_code = ?) + ?, ' +
      '?, ?, ?, ?, ? ' +
      'WHERE (SELECT COALESCE(SUM(delta), 0) FROM coins_ledger ' +
      'WHERE user_id = ? AND country_code = ? AND delta > 0 AND created_at >= ? ' +
      "AND reason NOT IN ('migration_opening', 'admin_grant', 'admin_adjust')) " +
      '+ ? <= ? ' +
      'AND NOT EXISTS (SELECT 1 FROM coins_ledger WHERE idempotency_key = ?)',
    ).bind(
      ledgerId, user.id, user.country_code, opts.amount,
      user.id, user.country_code, opts.amount,
      opts.reason, opts.refType, opts.refId, opts.idempotencyKey, now,
      user.id, user.country_code, monthStart, opts.amount, opts.monthlyCap,
      opts.idempotencyKey,
    ),
    auditStmt(db, actor, opts.action, 'coins_ledger', ledgerId, {
      amount: opts.amount, reason: opts.reason,
      ref_type: opts.refType, ref_id: opts.refId,
    }, now, ledgerId),
    ...(opts.extra ? opts.extra(ledgerId, now) : []),
  ];
  const results = await db.batch(statements);
  if (batchChanges(results, 0) === 0) {
    // Lost a race (replay) or hit the monthly earn cap.
    const raced = await ledgerByKey(db, opts.idempotencyKey);
    if (raced && validLedgerRow(raced, user.id, user.country_code) &&
        raced.delta === opts.amount && raced.reason === opts.reason &&
        raced.ref_id === opts.refId) {
      return { row: raced, replayed: true };
    }
    return {
      error: err(403, 'monthly_earn_cap_reached', {
        monthly_earn_cap: opts.monthlyCap,
      }),
    };
  }
  const row = await ledgerByKey(db, opts.idempotencyKey);
  if (!row || !validLedgerRow(row, user.id, user.country_code)) {
    return { error: err(500, 'ledger_write_failed') };
  }
  return { row, replayed: false };
}

// --- coins / wallet ---------------------------------------------------------

// Backend level model (coins_economy.compute_level, levels 1-4):
// L2 = 10 approved listings or 5 qualified invites; L3 = 50 approved
// + proven rating (>=3 ratings averaging >=4) + no open reports;
// L4 = 25 qualified invites. The old lifetime-earned ladder (1-5)
// disagreed with every client, which clamps level to 1-4.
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

/** coins_economy.concurrent_limit: per-level map, else never below the
 *  base limit and never above the highest configured level limit. */
function concurrentLimit(cfg: EconomyConfig, level: number): number {
  const limits = cfg.level_concurrent_limits;
  if (Object.prototype.hasOwnProperty.call(limits, String(level))) {
    return Math.max(1, Math.min(50, limits[String(level)] ?? 1));
  }
  const base = Math.max(1, Math.min(50, cfg.concurrent_featured_limit));
  const configured = Object.values(limits)
    .map((v) => Math.max(1, Math.min(50, v)));
  return level > 1 ? Math.max(base, ...configured) : base;
}

/** coins_economy.level_discount_pct: exact tier, else the best tier
 *  at or below the level (levels below the first tier get none). */
function levelDiscountPct(cfg: EconomyConfig, level: number): number {
  const discounts = cfg.level_discounts;
  if (Object.prototype.hasOwnProperty.call(discounts, String(level))) {
    return Math.max(0, Math.min(90, discounts[String(level)] ?? 0));
  }
  const eligible = Object.entries(discounts)
    .filter(([tier]) => level >= Number(tier))
    .map(([, pct]) => Math.max(0, Math.min(90, pct)));
  return eligible.length ? Math.max(...eligible) : 0;
}

/** Partial-deploy guard: a signal table/column that has not migrated
 *  yet reads as absent (backend defaults), never as a 500. */
async function tryFirst<T>(
  db: D1Database, sql: string, binds: unknown[],
): Promise<T | null> {
  try {
    return await db.prepare(sql).bind(...binds).first<T>() ?? null;
  } catch {
    return null;
  }
}

async function coinsMe(actor: Actor, env: Env): Promise<Response> {
  const cfg = await loadConfig(actor.db, actor.user.country_code, env);
  const now = Date.now();
  const monthStart = Date.UTC(
    new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1,
  );
  const agg = await actor.db.prepare(
    'SELECT COALESCE(SUM(delta), 0) AS balance, ' +
    'COALESCE(SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END), 0) AS earned, ' +
    'COALESCE(SUM(CASE WHEN delta > 0 AND created_at >= ? ' +
    "AND reason NOT IN ('migration_opening', 'admin_grant', 'admin_adjust') " +
    'THEN delta ELSE 0 END), 0) AS monthly_earned, ' +
    "COALESCE(SUM(CASE WHEN reason = 'welcome_bonus' THEN 1 ELSE 0 END), 0) " +
    'AS welcome_claimed FROM coins_ledger WHERE user_id = ? AND country_code = ?',
  ).bind(monthStart, actor.user.id, actor.user.country_code).first<{
    balance: number; earned: number; monthly_earned: number;
    welcome_claimed: number;
  }>();
  const { results } = await actor.db.prepare(
    `SELECT ${LEDGER_COLUMNS} FROM coins_ledger ` +
    'WHERE user_id = ? AND country_code = ? ' +
    'ORDER BY created_at DESC, id DESC LIMIT 10',
  ).bind(actor.user.id, actor.user.country_code).all<LedgerRow>();
  const balance = safeSigned(agg?.balance);
  const monthlyEarned = safeCount(agg?.monthly_earned);
  const earned = safeCount(agg?.earned);

  // Legacy level/spend signals, each from its real Workers table
  // (backend _coins_recompute_level / _coins_spend_gate). Approved =
  // listings that passed review (active/paused/sold/expired), exact
  // reposts collapsed on the fingerprint fields Workers stores
  // (title/desc norms + category + price; no image/subcategory
  // columns exist on the listing row).
  const uid = actor.user.id;
  const cc = actor.user.country_code;
  const approvedRow = await tryFirst<{ n: number }>(actor.db,
    'SELECT COUNT(*) AS n FROM (SELECT 1 FROM listings ' +
    'WHERE seller_id = ? AND country_code = ? AND deleted_at IS NULL ' +
    "AND status IN ('active', 'paused', 'sold', 'expired') " +
    'GROUP BY title_norm, desc_norm, category_id, price_minor)',
    [uid, cc]);
  const approvedListings = safeCount(approvedRow?.n);
  const invitesRow = await tryFirst<{ n: number }>(actor.db,
    'SELECT COUNT(*) AS n FROM referral_events ' +
    "WHERE referrer_id = ? AND country_code = ? AND status = 'qualified'",
    [uid, cc]);
  const qualifiedInvites = safeCount(invitesRow?.n);
  const ratingsRow = await tryFirst<{ avg_stars: number | null; n: number }>(
    actor.db,
    'SELECT AVG(stars) AS avg_stars, COUNT(*) AS n FROM seller_ratings ' +
    "WHERE seller_id = ? AND country_code = ? AND status = 'visible'",
    [uid, cc]);
  const ratingCount = safeCount(ratingsRow?.n);
  const ratingAvgRaw = ratingsRow?.avg_stars;
  const ratingAvg = ratingCount > 0 && typeof ratingAvgRaw === 'number' &&
      Number.isFinite(ratingAvgRaw) && ratingAvgRaw >= 0 && ratingAvgRaw <= 5
    ? Math.round(ratingAvgRaw * 100) / 100 : 0;
  const reportsRow = await tryFirst<{ n: number }>(actor.db,
    'SELECT COUNT(*) AS n FROM reports ' +
    "WHERE country_code = ? AND target_type = 'user' AND target_id = ? " +
    "AND status IN ('open', 'reviewing')",
    [cc, uid]);
  const openReports = safeCount(reportsRow?.n);
  // Verified = email OR phone OR identity (backend _coins_user_verified).
  const userRow = await tryFirst<{
    email_verified_at: number | null; phone_verified_at: number | null;
  }>(actor.db,
    'SELECT email_verified_at, phone_verified_at FROM users ' +
    'WHERE id = ? AND country_code = ?',
    [uid, cc]);
  let verified = safeTs(userRow?.email_verified_at) ||
    safeTs(userRow?.phone_verified_at);
  if (!verified) {
    const identityRow = await tryFirst<{ n: number }>(actor.db,
      'SELECT COUNT(*) AS n FROM trust_identity_verifications ' +
      "WHERE user_id = ? AND country_code = ? AND status = 'verified' " +
      'AND (expires_at IS NULL OR expires_at > ?)',
      [uid, cc, now]);
    verified = safeCount(identityRow?.n) > 0;
  }
  if (!verified) {
    const identityAtRow = await tryFirst<{
      identity_verified_at: number | null;
    }>(actor.db,
      'SELECT identity_verified_at FROM users ' +
      'WHERE id = ? AND country_code = ?',
      [uid, cc]);
    verified = safeTs(identityAtRow?.identity_verified_at);
  }
  const level = computeLevel({
    approvedListings, qualifiedInvites, ratingAvg, ratingCount, openReports,
  });
  // Publicly featured right now (backend _user_featured_count): active,
  // unexpired, boost still running; demo rows excluded when the
  // is_demo column has migrated.
  const featuredSql = (demo: string): string =>
    'SELECT COUNT(*) AS n FROM listings ' +
    'WHERE seller_id = ? AND country_code = ? ' +
    "AND status = 'active' AND deleted_at IS NULL " +
    'AND boosted_until IS NOT NULL AND boosted_until > ? ' +
    `AND (expires_at IS NULL OR expires_at > ?)${demo}`;
  const featuredRow =
    await tryFirst<{ n: number }>(
      actor.db, featuredSql(' AND is_demo = 0'), [uid, cc, now, now]) ??
    await tryFirst<{ n: number }>(
      actor.db, featuredSql(''), [uid, cc, now, now]);
  const spendReasons: string[] = [];
  if (!verified) spendReasons.push('not_verified');
  if (approvedListings < 1) spendReasons.push('no_approved_listing');
  return jsonNoStore({
    balance,
    coins_balance: balance,
    country_code: actor.user.country_code,
    welcome_claimed: safeCount(agg?.welcome_claimed) > 0,
    welcome_coins: cfg.welcome_coins,
    level,
    level_state: {
      level,
      approved_listings: approvedListings,
      qualified_invites: qualifiedInvites,
      rating_avg: ratingAvg,
      rating_count: ratingCount,
      open_reports: openReports,
      verified,
    },
    level_discount_pct: levelDiscountPct(cfg, level),
    spend_gate: {
      allowed: spendReasons.length === 0,
      verified,
      approved_listings: approvedListings,
      reasons: spendReasons,
    },
    concurrent_featured_limit: concurrentLimit(cfg, level),
    concurrent_featured_current: safeCount(featuredRow?.n),
    lifetime_earned: earned,
    monthly_earn_cap: cfg.monthly_earn_cap,
    monthly_earned: monthlyEarned,
    monthly_earn_remaining: Math.max(0, cfg.monthly_earn_cap - monthlyEarned),
    expiry_days: cfg.coins_expiry_days,
    // No per-row expiry is tracked in the ledger, so nothing is claimed
    // to be expiring; expiry enforcement is a later cron concern.
    // warning_days is the configured warning window (backend
    // expiring_summary), reported even while no lot can expire.
    expiring_soon_amount: 0,
    expiring_soon_earliest_at: null,
    warning_days: cfg.coins_expiry_warning_days,
    // No publish-hold / rollover queue exists in Workers: publish
    // coins land immediately and over-cap credits are refused, never
    // queued, so both pending lists are honestly empty.
    pending_coins: 0,
    pending_publish: [],
    pending_rollover: [],
    purchasable: false,
    coins: 'earned_only_never_money',
    ledger: (Array.isArray(results) ? results : [])
      .filter((r) => validLedgerRow(r, actor.user.id, actor.user.country_code))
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
  const reasons = [
    'welcome_bonus', 'daily_login', 'publish_listing', 'renew_listing',
    'mission', 'referral', 'community_pool', 'boost_spend', 'feature_spend',
    'admin_grant', 'admin_adjust', 'expiry', 'migration_opening',
    'meetup_stake_hold', 'meetup_stake_refund',
  ];
  if (reasonRaw !== null && reasonRaw !== '' && !reasons.includes(reasonRaw)) {
    return err(422, 'reason_invalid', { reason: echoSafe(reasonRaw) });
  }
  const filter = reasonRaw ? ' AND reason = ?' : '';
  const binds: unknown[] = [actor.user.id, actor.user.country_code];
  if (reasonRaw) binds.push(reasonRaw);
  const total = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM coins_ledger WHERE user_id = ? ' +
    `AND country_code = ?${filter}`,
  ).bind(...binds).first<{ n: number }>();
  const { results } = await actor.db.prepare(
    `SELECT ${LEDGER_COLUMNS} FROM coins_ledger ` +
    `WHERE user_id = ? AND country_code = ?${filter} ` +
    'ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?',
  ).bind(...binds, limit, offset).all<LedgerRow>();
  const items = (Array.isArray(results) ? results : [])
    .filter((r) => validLedgerRow(r, actor.user.id, actor.user.country_code))
    .map(publicLedgerRow);
  return jsonNoStore({
    items,
    transactions: items,
    balance: await balanceOf(actor.db, actor.user.id, actor.user.country_code),
    total: safeCount(total?.n),
    limit,
    offset,
  });
}

async function claimWelcome(
  request: Request, actor: Actor, env: Env, url: URL,
): Promise<Response> {
  const body = await readOptionalBody(request);
  if (!body) return err(400, 'invalid_body');
  const unknown = unknownFields(body, []);
  if (unknown.length) return err(422, 'unknown_fields', { fields: unknown });
  const mismatch = requestCountryMismatch(actor, url, body);
  if (mismatch) return mismatch;
  const cfg = await loadConfig(actor.db, actor.user.country_code, env);
  if (cfg.welcome_coins <= 0) return err(403, 'welcome_bonus_disabled');
  const result = await creditOnce(actor, {
    amount: cfg.welcome_coins,
    reason: 'welcome_bonus',
    refType: 'welcome_bonus',
    refId: actor.user.id,
    idempotencyKey: `welcome:${actor.user.id}`,
    monthlyCap: cfg.monthly_earn_cap,
    action: 'coins.welcome_bonus_claim',
  });
  if ('error' in result) return result.error;
  return jsonNoStore({
    ok: true,
    claimed: true,
    already_claimed: result.replayed,
    amount: result.row.delta,
    balance: result.row.balance_after,
    ledger: publicLedgerRow(result.row),
  });
}

interface ListingSpendRow {
  id: string;
  seller_id: string;
  status: string;
  boosted_until: number | null;
  deleted_at: number | null;
  expires_at: number | null;
}

async function spendCoins(
  request: Request, actor: Actor, env: Env, url: URL,
): Promise<Response> {
  const body = await readOptionalBody(request);
  if (!body) return err(400, 'invalid_body');
  const unknown = unknownFields(body, [
    'product_id', 'purpose', 'kind', 'listing_id', 'amount', 'coins',
    'idempotency_key', 'client_spend_id',
  ]);
  if (unknown.length) return err(422, 'unknown_fields', { fields: unknown });
  const mismatch = requestCountryMismatch(actor, url, body);
  if (mismatch) return mismatch;

  if (body.idempotency_key !== undefined &&
      body.client_spend_id !== undefined &&
      body.idempotency_key !== body.client_spend_id) {
    return err(422, 'idempotency_key_conflict');
  }
  const idemRaw = body.idempotency_key ?? body.client_spend_id;
  const idem = strictString(idemRaw, 8, 128, IDEMPOTENCY_RE);
  if (!idem) return err(422, 'idempotency_key_required');
  const listingId = safeId(body.listing_id);
  if (!listingId) return err(422, 'listing_id_invalid');

  const cfg = await loadConfig(actor.db, actor.user.country_code, env);
  if (body.purpose !== undefined && body.kind !== undefined &&
      body.purpose !== body.kind) {
    return err(422, 'purpose_invalid', { allowed: ['boost', 'feature'] });
  }
  let product: BoostProduct | undefined;
  if (body.product_id !== undefined) {
    const pid = strictString(body.product_id, 2, 64, /^[a-z0-9_]+$/);
    if (!pid) return err(422, 'product_id_invalid');
    product = cfg.boost_products.find((p) => p.id === pid);
    if (!product) return err(422, 'product_not_found', { product_id: pid });
    const purpose = body.purpose ?? body.kind;
    if (purpose !== undefined && purpose !== product.kind &&
        purpose !== `${product.kind}_spend`) {
      return err(422, 'purpose_invalid', { allowed: ['boost', 'feature'] });
    }
  } else {
    const purpose = body.purpose ?? body.kind;
    const kind = purpose === 'boost' || purpose === 'boost_spend'
      ? 'boost'
      : purpose === 'feature' || purpose === 'feature_spend'
        ? 'feature'
        : null;
    if (!kind) {
      return err(422, 'purpose_invalid', {
        allowed: ['boost', 'feature'],
      });
    }
    product = cfg.boost_products
      .filter((p) => p.kind === kind)
      .sort((a, b) => a.duration_hours - b.duration_hours)[0];
    if (!product) return err(422, 'product_not_found', { kind });
  }
  // Server-priced only: a client amount must match exactly or fail.
  for (const field of ['amount', 'coins'] as const) {
    if (body[field] !== undefined &&
        (!isStrictInt(body[field], 1, 1000000) ||
         body[field] !== product.cost)) {
      return err(422, 'amount_mismatch', {
        field, expected: product.cost,
      });
    }
  }

  const idempotencyKey = `spend:${actor.user.id}:${idem}`;
  const existing = await ledgerByKey(actor.db, idempotencyKey);
  if (existing) {
    if (!validLedgerRow(existing, actor.user.id, actor.user.country_code) ||
        existing.delta !== -product.cost ||
        existing.reason !== `${product.kind}_spend` ||
        existing.ref_id !== listingId) {
      return err(409, 'idempotency_conflict');
    }
    const listing = await actor.db.prepare(
      'SELECT boosted_until FROM listings WHERE id = ? AND country_code = ?',
    ).bind(listingId, actor.user.country_code)
      .first<{ boosted_until: number | null }>();
    return jsonNoStore({
      ok: true,
      replayed: true,
      product_id: product.id,
      kind: product.kind,
      amount: product.cost,
      balance: await balanceOf(actor.db, actor.user.id, actor.user.country_code),
      listing_id: listingId,
      boosted_until: safeTs(listing?.boosted_until) && listing.boosted_until > 0
        ? iso(listing.boosted_until) : null,
      ledger: publicLedgerRow(existing),
    });
  }

  const listing = await actor.db.prepare(
    'SELECT id, seller_id, status, boosted_until, deleted_at, expires_at ' +
    'FROM listings WHERE id = ? AND country_code = ?',
  ).bind(listingId, actor.user.country_code).first<ListingSpendRow>();
  // Foreign-country, missing, non-owner and malformed rows are the
  // same 404 (garbage timestamps must never reach the boost math).
  if (!listing || listing.id !== listingId ||
      listing.seller_id !== actor.user.id ||
      listing.deleted_at !== null ||
      typeof listing.status !== 'string' ||
      !/^[a-z_]{1,32}$/.test(listing.status) ||
      (listing.boosted_until !== null && !safeTs(listing.boosted_until)) ||
      (listing.expires_at !== null && !safeTs(listing.expires_at))) {
    return err(404, 'listing_not_found');
  }
  const now = Date.now();
  if (listing.status !== 'active' ||
      (listing.expires_at !== null && listing.expires_at <= now)) {
    return err(409, 'listing_not_active', { status: listing.status });
  }

  const ledgerId = newId();
  const durationMs = product.duration_hours * 60 * 60 * 1000;
  const results = await actor.db.batch([
    actor.db.prepare(
      'INSERT INTO coins_ledger (id, user_id, country_code, delta, ' +
      'balance_after, reason, ref_type, ref_id, idempotency_key, created_at) ' +
      'SELECT ?, ?, ?, ?, ' +
      '(SELECT COALESCE(SUM(delta), 0) FROM coins_ledger ' +
      'WHERE user_id = ? AND country_code = ?) - ?, ' +
      '?, ?, ?, ?, ? ' +
      'WHERE (SELECT COALESCE(SUM(delta), 0) FROM coins_ledger ' +
      'WHERE user_id = ? AND country_code = ?) >= ? ' +
      'AND NOT EXISTS (SELECT 1 FROM coins_ledger WHERE idempotency_key = ?)',
    ).bind(
      ledgerId, actor.user.id, actor.user.country_code, -product.cost,
      actor.user.id, actor.user.country_code, product.cost,
      `${product.kind}_spend`, 'listing', listingId, idempotencyKey, now,
      actor.user.id, actor.user.country_code, product.cost, idempotencyKey,
    ),
    // Boost extends from the later of now / current boosted_until, and
    // only when the spend row actually landed in this batch.
    actor.db.prepare(
      'UPDATE listings SET boosted_until = ' +
      'MAX(COALESCE(boosted_until, 0), ?) + ?, updated_at = ? ' +
      'WHERE id = ? AND country_code = ? AND seller_id = ? ' +
      'AND EXISTS (SELECT 1 FROM coins_ledger WHERE id = ?)',
    ).bind(
      now, durationMs, now, listingId, actor.user.country_code,
      actor.user.id, ledgerId,
    ),
    auditStmt(actor.db, actor, 'coins.spend', 'listing', listingId, {
      product_id: product.id, kind: product.kind, amount: product.cost,
      duration_hours: product.duration_hours,
    }, now, ledgerId),
  ]);
  if (batchChanges(results, 0) === 0) {
    const raced = await ledgerByKey(actor.db, idempotencyKey);
    if (raced &&
        validLedgerRow(raced, actor.user.id, actor.user.country_code) &&
        raced.delta === -product.cost && raced.ref_id === listingId) {
      return jsonNoStore({
        ok: true, replayed: true, product_id: product.id,
        kind: product.kind, amount: product.cost,
        balance: await balanceOf(actor.db, actor.user.id, actor.user.country_code),
        listing_id: listingId, ledger: publicLedgerRow(raced),
      });
    }
    return err(403, 'insufficient_coins', {
      balance: await balanceOf(actor.db, actor.user.id, actor.user.country_code),
      required: product.cost,
    });
  }
  const row = await ledgerByKey(actor.db, idempotencyKey);
  const validRow = row &&
    validLedgerRow(row, actor.user.id, actor.user.country_code) ? row : null;
  const boostedUntil = Math.max(listing.boosted_until ?? 0, now) + durationMs;
  return jsonNoStore({
    ok: true,
    replayed: false,
    product_id: product.id,
    kind: product.kind,
    amount: product.cost,
    duration_hours: product.duration_hours,
    balance: validRow?.balance_after ?? await balanceOf(actor.db, actor.user.id, actor.user.country_code),
    listing_id: listingId,
    is_boosted: true,
    boosted_until: iso(boostedUntil),
    boosted_until_ms: boostedUntil,
    ledger: validRow ? publicLedgerRow(validRow) : null,
  });
}

/** Coins are earned only — topup refuses for everyone and never credits.
 *  No auth gate first: the refusal itself is the honest answer, and a
 *  guest must not be funnelled into sign-up for a purchase that cannot
 *  exist. */
async function topupRefused(request: Request, url: URL): Promise<Response> {
  const body = await readOptionalBody(request);
  if (!body) return err(400, 'invalid_body');
  const countryError = validateCountries(collectCountries(url, body), null);
  if (countryError) return countryError;
  return err(403, 'coins_not_for_sale', {
    purchasable: false,
    coins: 'earned_only_never_money',
    earn_via: ['welcome_bonus', 'missions', 'qualified_referral'],
    spend_on: ['boost', 'feature'],
  });
}

// --- economy config / missions ----------------------------------------------

async function economyConfigRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const countryError = validateCountries(collectCountries(url, null), null);
  if (countryError) return countryError;
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const actor = await optionalPrivate(request, env, '/api/economy/config');
  if (actor && 'error' in actor) return actor.error;
  // Signed-in with no explicit country: their account country's config.
  const explicit = ['country', 'country_code', 'cc'].some(
    (n) => (url.searchParams.get(n) ?? '').trim() !== '',
  );
  const country = actor && !explicit
    ? actor.user.country_code : resolved.country;
  const db = actor ? actor.db : dbForCountry(env, country) ?? env.DB ?? null;
  const cfg = await loadConfig(db, country, env);
  return json({
    country_code: country,
    coins: 'earned_only_never_money',
    purchasable: false,
    welcome_coins: cfg.welcome_coins,
    publish_coins: cfg.publish_coins,
    referral_coins: cfg.referral_coins,
    referral_invitee_coins: cfg.referral_invitee_coins,
    referral_qualify_days: cfg.referral_qualify_days,
    monthly_earn_cap: cfg.monthly_earn_cap,
    coins_expiry_days: cfg.coins_expiry_days,
    share_open_coins: cfg.share_open_coins,
    referral_enabled: cfg.referral_enabled,
    share_rewards_enabled: cfg.share_rewards_enabled,
    concurrent_featured_limit: cfg.concurrent_featured_limit,
    level_concurrent_limits: cfg.level_concurrent_limits,
    inventory_cap_pct: cfg.inventory_cap_pct,
    scarcity_threshold_pct: cfg.scarcity_threshold_pct,
    scarcity_markup_pct: cfg.scarcity_markup_pct,
    coins_expiry_warning_days: cfg.coins_expiry_warning_days,
    publish_daily_cap: cfg.publish_daily_cap,
    publish_hold_hours: cfg.publish_hold_hours,
    publish_clawback_days: cfg.publish_clawback_days,
    publish_milestones: cfg.publish_milestones,
    referral_milestones: cfg.referral_milestones,
    referral_monthly_cap: cfg.referral_monthly_cap,
    share_daily_cap: cfg.share_daily_cap,
    publish_network_daily_cap: cfg.publish_network_daily_cap,
    share_network_daily_cap: cfg.share_network_daily_cap,
    share_visitor_daily_cap: cfg.share_visitor_daily_cap,
    referral_network_monthly_cap: cfg.referral_network_monthly_cap,
    welcome_network_daily_cap: cfg.welcome_network_daily_cap,
    level_discounts: cfg.level_discounts,
    boost_products: cfg.boost_products,
    spend_on: ['boost', 'feature'],
  }, 200, { 'cache-control': 'private, max-age=60', 'x-country-code': country });
}

interface MissionDef {
  key: string;
  label_ar: string;
  label_en: string;
  target: number;
  coins: number;
  progress: (p: MissionProgress) => number;
}
interface MissionProgress {
  published: number;
  renewed: number;
  profile_complete: number;
}
const MISSIONS: MissionDef[] = [
  {
    key: 'publish_first_listing', target: 1, coins: 10,
    label_ar: 'انشر أول إعلان', label_en: 'Publish your first listing',
    progress: (p) => p.published,
  },
  {
    key: 'publish_5_listings', target: 5, coins: 25,
    label_ar: 'انشر ٥ إعلانات', label_en: 'Publish 5 listings',
    progress: (p) => p.published,
  },
  {
    key: 'publish_10_listings', target: 10, coins: 50,
    label_ar: 'انشر ١٠ إعلانات', label_en: 'Publish 10 listings',
    progress: (p) => p.published,
  },
  {
    key: 'renew_listing', target: 1, coins: 5,
    label_ar: 'جدّد إعلانًا', label_en: 'Renew a listing',
    progress: (p) => p.renewed,
  },
  {
    key: 'complete_profile', target: 1, coins: 5,
    label_ar: 'أكمل ملفك الشخصي', label_en: 'Complete your profile',
    progress: (p) => p.profile_complete,
  },
];

async function missionProgress(actor: Actor): Promise<MissionProgress> {
  const row = await actor.db.prepare(
    'SELECT ' +
    '(SELECT COUNT(*) FROM listings WHERE seller_id = ? AND country_code = ? ' +
    'AND published_at IS NOT NULL AND deleted_at IS NULL) AS published, ' +
    '(SELECT COUNT(*) FROM listings WHERE seller_id = ? AND country_code = ? ' +
    'AND renewed_at IS NOT NULL AND deleted_at IS NULL) AS renewed, ' +
    '(SELECT CASE WHEN length(trim(display_name)) > 0 ' +
    'AND phone_e164 IS NOT NULL THEN 1 ELSE 0 END FROM users WHERE id = ?) ' +
    'AS profile_complete',
  ).bind(
    actor.user.id, actor.user.country_code,
    actor.user.id, actor.user.country_code,
    actor.user.id,
  ).first<MissionProgress>();
  return {
    published: safeCount(row?.published),
    renewed: safeCount(row?.renewed),
    profile_complete: safeCount(row?.profile_complete) > 0 ? 1 : 0,
  };
}

async function missionsList(actor: Actor): Promise<Response> {
  const progress = await missionProgress(actor);
  const { results } = await actor.db.prepare(
    'SELECT mission_key, coins, claimed_at FROM mission_claims ' +
    'WHERE user_id = ? AND country_code = ?',
  ).bind(actor.user.id, actor.user.country_code).all<{
    mission_key: string; coins: number; claimed_at: number;
  }>();
  const claimed = new Map(
    (Array.isArray(results) ? results : [])
      .filter((r) => r && typeof r === 'object' &&
        MISSIONS.some((m) => m.key === r.mission_key) &&
        isStrictInt(r.coins, 0, 100000) && safeTs(r.claimed_at))
      .map((r) => [r.mission_key, r]),
  );
  return jsonNoStore({
    coins: 'earned_only_never_money',
    country_code: actor.user.country_code,
    balance: await balanceOf(actor.db, actor.user.id, actor.user.country_code),
    items: MISSIONS.map((m) => {
      const done = Math.min(m.progress(progress), m.target);
      const claim = claimed.get(m.key);
      return {
        key: m.key,
        label_ar: m.label_ar,
        label_en: m.label_en,
        coins: m.coins,
        target: m.target,
        progress: done,
        completed: done >= m.target,
        claimed: Boolean(claim),
        claimed_at: claim ? iso(claim.claimed_at) : null,
        available: done >= m.target && !claim,
      };
    }),
  });
}

async function missionClaim(
  request: Request, actor: Actor, env: Env, key: string, url: URL,
): Promise<Response> {
  const mission = MISSIONS.find((m) => m.key === key);
  if (!mission) return err(404, 'mission_not_found', { key: echoSafe(key) });
  const body = await readOptionalBody(request);
  if (!body) return err(400, 'invalid_body');
  const unknown = unknownFields(body, []);
  if (unknown.length) return err(422, 'unknown_fields', { fields: unknown });
  const mismatch = requestCountryMismatch(actor, url, body);
  if (mismatch) return mismatch;
  const progress = await missionProgress(actor);
  const done = mission.progress(progress);
  if (done < mission.target) {
    return err(422, 'mission_not_completed', {
      key: mission.key, progress: done, target: mission.target,
    });
  }
  const cfg = await loadConfig(actor.db, actor.user.country_code, env);
  const result = await creditOnce(actor, {
    amount: mission.coins,
    reason: 'mission',
    refType: 'mission',
    refId: mission.key,
    idempotencyKey: `mission:${actor.user.id}:${mission.key}`,
    monthlyCap: cfg.monthly_earn_cap,
    action: 'coins.mission_claim',
    extra: (ledgerId, now) => [
      actor.db.prepare(
        'INSERT INTO mission_claims (user_id, mission_key, country_code, ' +
        'coins, ledger_id, claimed_at) ' +
        'SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS ' +
        '(SELECT 1 FROM coins_ledger WHERE id = ?) ' +
        'AND NOT EXISTS (SELECT 1 FROM mission_claims ' +
        'WHERE user_id = ? AND mission_key = ?)',
      ).bind(
        actor.user.id, mission.key, actor.user.country_code,
        mission.coins, ledgerId, now, ledgerId,
        actor.user.id, mission.key,
      ),
    ],
  });
  if ('error' in result) return result.error;
  return jsonNoStore({
    ok: true,
    key: mission.key,
    claimed: true,
    already_claimed: result.replayed,
    amount: result.row.delta,
    balance: result.row.balance_after,
    ledger: publicLedgerRow(result.row),
  });
}

// --- referral ---------------------------------------------------------------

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
}

/**
 * Lazily qualify pending referrals in one country (bounded scan):
 * invitee published >= 1 listing, account age >= qualify_days, both
 * accounts active. Both parties are credited in one batch per event,
 * gated on each party's monthly earn cap; the event flips to qualified
 * only when both ledger rows exist, so a capped party simply retries
 * on a later read instead of losing the reward.
 */
async function qualifyReferrals(
  db: D1Database, country: string, cfg: EconomyConfig,
): Promise<void> {
  const now = Date.now();
  const { results } = await db.prepare(
    'SELECT e.id, e.referrer_id, e.invitee_id FROM referral_events e ' +
    'JOIN users inv ON inv.id = e.invitee_id ' +
    'JOIN users ref ON ref.id = e.referrer_id ' +
    "WHERE e.country_code = ? AND e.status = 'pending' " +
    "AND inv.status = 'active' AND inv.deleted_at IS NULL " +
    "AND ref.status = 'active' AND ref.deleted_at IS NULL " +
    'AND inv.created_at <= ? ' +
    'AND EXISTS (SELECT 1 FROM listings l WHERE l.seller_id = e.invitee_id ' +
    'AND l.country_code = e.country_code AND l.published_at IS NOT NULL ' +
    'AND l.deleted_at IS NULL) ' +
    'ORDER BY e.created_at ASC LIMIT 50',
  ).bind(country, now - cfg.referral_qualify_days * DAY_MS)
    .all<PendingReferral>();
  const monthStart = Date.UTC(
    new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1,
  );
  const capGate =
    '(SELECT COALESCE(SUM(delta), 0) FROM coins_ledger WHERE user_id = ? ' +
    'AND country_code = ? AND delta > 0 AND created_at >= ? ' +
    "AND reason NOT IN ('migration_opening', 'admin_grant', 'admin_adjust')) " +
    '+ ? <= ?';
  const creditStmt = (
    userId: string, amount: number, key: string, eventId: string,
  ): D1PreparedStatement => db.prepare(
    'INSERT INTO coins_ledger (id, user_id, country_code, delta, ' +
    'balance_after, reason, ref_type, ref_id, idempotency_key, created_at) ' +
    'SELECT ?, ?, ?, ?, ' +
    '(SELECT COALESCE(SUM(delta), 0) FROM coins_ledger ' +
    'WHERE user_id = ? AND country_code = ?) + ?, ' +
    "'referral', 'referral_event', ?, ?, ? " +
    `WHERE ${capGate} ` +
    'AND NOT EXISTS (SELECT 1 FROM coins_ledger WHERE idempotency_key = ?)',
  ).bind(
    newId(), userId, country, amount, userId, country, amount,
    eventId, key, now, userId, country, monthStart, amount,
    cfg.monthly_earn_cap, key,
  );
  for (const event of (Array.isArray(results) ? results : [])) {
    // Garbage or self-referral rows never credit and never stop the
    // bounded scan for the remaining events.
    if (!event || typeof event !== 'object' ||
        safeId(event.id) === null ||
        safeId(event.referrer_id) === null ||
        safeId(event.invitee_id) === null ||
        event.referrer_id === event.invitee_id) {
      continue;
    }
    try {
    const referrerKey = `referral:${event.id}:referrer`;
    const inviteeKey = `referral:${event.id}:invitee`;
    const statements: D1PreparedStatement[] = [];
    if (cfg.referral_coins > 0) {
      statements.push(
        creditStmt(event.referrer_id, cfg.referral_coins, referrerKey, event.id),
      );
    }
    if (cfg.referral_invitee_coins > 0) {
      statements.push(
        creditStmt(event.invitee_id, cfg.referral_invitee_coins, inviteeKey, event.id),
      );
    }
    statements.push(
      db.prepare(
        "UPDATE referral_events SET status = 'qualified', qualified_at = ? " +
        "WHERE id = ? AND country_code = ? AND status = 'pending' " +
        'AND (? = 0 OR EXISTS (SELECT 1 FROM coins_ledger ' +
        'WHERE idempotency_key = ?)) ' +
        'AND (? = 0 OR EXISTS (SELECT 1 FROM coins_ledger ' +
        'WHERE idempotency_key = ?))',
      ).bind(
        now, event.id, country,
        cfg.referral_coins, referrerKey,
        cfg.referral_invitee_coins, inviteeKey,
      ),
      db.prepare(
        'INSERT INTO audit_log (id, country_code, actor_id, actor_kind, ' +
        'action, target_type, target_id, details_json, created_at) ' +
        "SELECT ?, ?, ?, 'system', 'coins.referral_qualified', " +
        "'referral_event', ?, ?, ? WHERE EXISTS (SELECT 1 FROM " +
        "referral_events WHERE id = ? AND status = 'qualified' " +
        'AND qualified_at = ?)',
      ).bind(
        newId(), country, event.referrer_id, event.id,
        JSON.stringify({
          referrer_coins: cfg.referral_coins,
          invitee_coins: cfg.referral_invitee_coins,
        }),
        now, event.id, now,
      ),
    );
    await db.batch(statements);
    } catch {
      // One bad event retries on a later read; others still qualify.
      continue;
    }
  }
}

async function referralMe(actor: Actor, env: Env): Promise<Response> {
  const cfg = await loadConfig(actor.db, actor.user.country_code, env);
  await qualifyReferrals(actor.db, actor.user.country_code, cfg);
  const code = await ensureReferralProfile(actor);
  const agg = await actor.db.prepare(
    'SELECT COUNT(*) AS invited, ' +
    "COALESCE(SUM(CASE WHEN status = 'qualified' THEN 1 ELSE 0 END), 0) " +
    'AS qualified FROM referral_events ' +
    'WHERE referrer_id = ? AND country_code = ?',
  ).bind(actor.user.id, actor.user.country_code).first<{
    invited: number; qualified: number;
  }>();
  const earned = await actor.db.prepare(
    'SELECT COALESCE(SUM(delta), 0) AS coins FROM coins_ledger ' +
    "WHERE user_id = ? AND country_code = ? AND reason = 'referral'",
  ).bind(actor.user.id, actor.user.country_code).first<{ coins: number }>();
  const { results: events } = await actor.db.prepare(
    'SELECT id, status, created_at, qualified_at FROM referral_events ' +
    'WHERE referrer_id = ? AND country_code = ? ' +
    'ORDER BY created_at DESC LIMIT 20',
  ).bind(actor.user.id, actor.user.country_code).all<{
    id: string; status: string; created_at: number;
    qualified_at: number | null;
  }>();
  const qualified = safeCount(agg?.qualified);
  const rewardCoins = safeSigned(earned?.coins);
  const milestones = [1, 5, 10, 25, 50, 100];
  return jsonNoStore({
    code,
    country_code: actor.user.country_code,
    invited_count: safeCount(agg?.invited),
    qualified_count: qualified,
    reward_coins: rewardCoins,
    reward_points: rewardCoins,
    referral_coins: cfg.referral_coins,
    referral_invitee_coins: cfg.referral_invitee_coins,
    referral_qualify_days: cfg.referral_qualify_days,
    // Backend referral/me badge: qualified invites only, 5/10/25 tiers
    // (unicode-escaped Arabic labels, exact backend strings).
    badge: qualified >= 25
      ? '\u0645\u0648\u062b\u0651\u0642 \u0630\u0647\u0628\u064a \u2b50'
      : qualified >= 10
        ? '\u0645\u0648\u062b\u0651\u0642 \u0641\u0636\u064a \u{1f948}'
        : qualified >= 5
          ? '\u0645\u0648\u062b\u0651\u0642 \u0628\u0631\u0648\u0646\u0632\u064a \u{1f949}'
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

async function referralOpen(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const body = await readOptionalBody(request);
  if (!body) return err(400, 'invalid_body');
  const unknown = unknownFields(body, ['code', 'referral_code', 'visitor_id']);
  if (unknown.length) return err(422, 'unknown_fields', { fields: unknown });
  const code = strictString(
    body.code ?? body.referral_code, 6, 32, /^[A-Za-z0-9_-]+$/,
  )?.toUpperCase();
  if (!code) return err(422, 'code_invalid');
  const actor = await optionalPrivate(request, env, '/api/referral/open');
  if (actor && 'error' in actor) return actor.error;

  // The code's own country scopes the lookup; a signed-in invitee only
  // ever links inside their account country (foreign code = 404).
  const db = actor ? actor.db : env.DB;
  if (!db) return dbNotConfigured();
  let profile: { user_id: string; country_code: string } | null = null;
  if (actor) {
    profile = await db.prepare(
      'SELECT user_id, country_code FROM referral_profiles WHERE code = ? AND country_code = ?',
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

  const visitorRaw = body.visitor_id;
  let visitorHash: string;
  if (actor) {
    visitorHash = await sha256Hex(`user:${actor.user.id}`);
  } else {
    const visitorId = safeId(visitorRaw, 8, 128);
    if (!visitorId) return err(422, 'visitor_id_required');
    visitorHash = await sha256Hex(`visitor:${visitorId}`);
  }
  // Self-referral is rejected BEFORE recording the open: the old order
  // inserted a referral_opens row and only then answered 422, so a
  // refused self-open still inflated the referrer's open stats.
  if (actor && profile.user_id === actor.user.id) {
    return err(422, 'self_referral_not_allowed');
  }
  const openRes = await countryDb.prepare(
    'INSERT OR IGNORE INTO referral_opens (id, country_code, code, ' +
    'referrer_id, visitor_hash, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    newId(), country, code, profile.user_id, visitorHash,
    actor ? actor.user.id : null, Date.now(),
  ).run();
  const recorded = changesOf(openRes) > 0;

  if (!actor) {
    return jsonNoStore({ ok: true, recorded, country_code: country });
  }
  const existing = await actor.db.prepare(
    'SELECT id, referrer_id, status, country_code FROM referral_events ' +
    'WHERE invitee_id = ? AND country_code = ?',
  ).bind(actor.user.id, country).first<{
    id: string; referrer_id: string; status: string; country_code: string;
  }>();
  if (existing && existing.country_code !== country) {
    return err(409, 'already_referred');
  }
  if (existing) {
    if (existing.referrer_id !== profile.user_id) {
      return err(409, 'already_referred');
    }
    return jsonNoStore({
      ok: true, recorded, linked: true, replayed: true,
      status: typeof existing.status === 'string' &&
        /^[a-z_]{1,32}$/.test(existing.status) ? existing.status : 'pending',
      country_code: country,
    });
  }
  const eventId = newId();
  await actor.db.prepare(
    'INSERT INTO referral_events (id, country_code, referrer_id, ' +
    'invitee_id, code, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    eventId, country, profile.user_id, actor.user.id, code,
    'pending', Date.now(),
  ).run();
  const cfg = await loadConfig(actor.db, country, env);
  await qualifyReferrals(actor.db, country, cfg);
  const after = await actor.db.prepare(
    'SELECT status FROM referral_events WHERE id = ?',
  ).bind(eventId).first<{ status: string }>();
  return jsonNoStore({
    ok: true,
    recorded,
    linked: true,
    replayed: false,
    status: typeof after?.status === 'string' &&
      /^[a-z_]{1,32}$/.test(after.status) ? after.status : 'pending',
    country_code: country,
  }, 201);
}

async function referralLeaderboard(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const limit = intParam(url, 'limit', 20, 1, 50);
  if (limit === 'invalid') return err(422, 'pagination_invalid');
  const actor = await optionalPrivate(
    request, env, '/api/referral/leaderboard',
  );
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
  if (!db) return dbNotConfigured();
  const cfg = await loadConfig(db, country, env);
  await qualifyReferrals(db, country, cfg);
  const { results } = await db.prepare(
    'SELECT e.referrer_id AS user_id, u.display_name, ' +
    'COUNT(*) AS qualified_count, ' +
    '(SELECT COALESCE(SUM(delta), 0) FROM coins_ledger cl ' +
    'WHERE cl.user_id = e.referrer_id AND cl.country_code = e.country_code ' +
    "AND cl.reason = 'referral') AS reward_coins " +
    'FROM referral_events e JOIN users u ON u.id = e.referrer_id ' +
    "WHERE e.country_code = ? AND e.status = 'qualified' " +
    "AND u.status = 'active' AND u.deleted_at IS NULL " +
    'GROUP BY e.referrer_id, u.display_name ' +
    'ORDER BY qualified_count DESC, reward_coins DESC, e.referrer_id ASC ' +
    'LIMIT ?',
  ).bind(country, limit).all<{
    user_id: string; display_name: string;
    qualified_count: number; reward_coins: number;
  }>();
  return json({
    country_code: country,
    items: (Array.isArray(results) ? results : [])
      .filter((r) => r && typeof r === 'object' &&
        safeId(r.user_id) !== null &&
        typeof r.display_name === 'string' &&
        r.display_name.length >= 1 && r.display_name.length <= 128 &&
        !DISPLAY_UNSAFE_RE.test(r.display_name) &&
        isStrictInt(r.qualified_count, 0, Number.MAX_SAFE_INTEGER) &&
        isStrictInt(r.reward_coins, -Number.MAX_SAFE_INTEGER,
          Number.MAX_SAFE_INTEGER))
      .map((r, i) => ({
        rank: i + 1,
        user_id: r.user_id,
        display_name: r.display_name,
        qualified_count: r.qualified_count,
        reward_coins: r.reward_coins,
        reward_points: r.reward_coins,
      })),
  }, 200, { 'cache-control': 'private, max-age=60', 'x-country-code': country });
}

// --- house ads --------------------------------------------------------------

interface AdRow {
  id: string;
  country_code: string;
  title: string;
  body: string;
  ad_type: string;
  image_url: string;
  link_url: string;
  iframe_url: string;
  iframe_width: number | null;
  iframe_height: number | null;
  placement: string;
}
const AD_COLUMNS =
  'id, country_code, title, body, ad_type, image_url, link_url, ' +
  'iframe_url, iframe_width, iframe_height, placement';
function safeAdUrl(v: unknown): boolean {
  if (v === '') return true;
  if (typeof v !== 'string' || v.length > 2048 ||
      UNSAFE_TEXT_RE.test(v) || v !== v.trim()) return false;
  try {
    const parsed = new URL(v);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}
/** House-ad rows are admin-written but still untrusted at render time:
 *  javascript:/data: URLs, foreign-country rows and bidi/huge text are
 *  dropped, never served to clients. */
function validAdRow(row: unknown, country: string): row is AdRow {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  const r = row as AdRow;
  const text = (v: unknown, max: number): boolean =>
    typeof v === 'string' && v.length <= max && !DISPLAY_UNSAFE_RE.test(v);
  return safeId(r.id) !== null && r.country_code === country &&
    text(r.title, 200) && text(r.body, 1000) &&
    typeof r.ad_type === 'string' && /^[a-z0-9_-]{1,64}$/.test(r.ad_type) &&
    safeAdUrl(r.image_url) && safeAdUrl(r.link_url) &&
    safeAdUrl(r.iframe_url) &&
    (r.iframe_width === null || isStrictInt(r.iframe_width, 1, 10000)) &&
    (r.iframe_height === null || isStrictInt(r.iframe_height, 1, 10000)) &&
    typeof r.placement === 'string' &&
    /^[a-z0-9_-]{1,64}$/.test(r.placement);
}
const adLive = (): string =>
  'is_active = 1 AND (starts_at IS NULL OR starts_at <= ?) ' +
  'AND (ends_at IS NULL OR ends_at > ?)';

async function adsList(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const limit = intParam(url, 'limit', 10, 1, 20);
  if (limit === 'invalid') return err(422, 'pagination_invalid');
  const placementRaw = url.searchParams.get('placement');
  const placement = placementRaw === null || placementRaw.trim() === ''
    ? null
    : strictString(placementRaw, 1, 64, /^[a-z0-9_-]+$/);
  if (placementRaw !== null && placementRaw.trim() !== '' && !placement) {
    return err(422, 'placement_invalid');
  }
  const actor = await optionalPrivate(request, env, '/api/ads');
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
  if (!db) return dbNotConfigured();
  const now = Date.now();
  const binds: unknown[] = [country, now, now];
  let placementFilter = '';
  if (placement) {
    placementFilter = ' AND placement = ?';
    binds.push(placement);
  }
  const { results } = await db.prepare(
    `SELECT ${AD_COLUMNS} FROM ads WHERE country_code = ? AND ${adLive()}` +
    `${placementFilter} ORDER BY priority DESC, created_at DESC LIMIT ?`,
  ).bind(...binds, limit).all<AdRow>();
  return json({
    country_code: country,
    items: (Array.isArray(results) ? results : [])
      .filter((r) => validAdRow(r, country)),
  }, 200, { 'cache-control': 'private, max-age=60', 'x-country-code': country });
}

async function adEvent(
  request: Request, env: Env, url: URL,
  adId: string, kind: 'impression' | 'click',
): Promise<Response> {
  const body = await readOptionalBody(request);
  if (!body) return err(400, 'invalid_body');
  const unknown = unknownFields(body, [
    'client_event_id', 'idempotency_key', 'visitor_id', 'placement',
  ]);
  if (unknown.length) return err(422, 'unknown_fields', { fields: unknown });
  const actor = await optionalPrivate(request, env, url.pathname);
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
  if (!db) return dbNotConfigured();
  const now = Date.now();
  const ad = await db.prepare(
    `SELECT ${AD_COLUMNS} FROM ads WHERE id = ? AND country_code = ? ` +
    `AND ${adLive()}`,
  ).bind(adId, country, now, now).first<AdRow>();
  // Foreign-country, inactive, expired, malformed and missing are the
  // same 404; a client country that disagrees is rejected, not ignored.
  if (!ad || !validAdRow(ad, country)) return err(404, 'ad_not_found');
  const countryError = validateCountries(collectCountries(url, body), country);
  if (countryError) return countryError;

  const dedupeRaw = body.client_event_id ?? body.idempotency_key ??
    body.visitor_id;
  let dedupeKey: string;
  if (dedupeRaw === undefined) {
    dedupeKey = `srv:${newId()}`;
  } else {
    const parsed = strictString(dedupeRaw, 8, 128, IDEMPOTENCY_RE);
    if (!parsed) return err(422, 'client_event_id_invalid');
    dedupeKey = actor ? `u:${actor.user.id}:${parsed}` : `g:${parsed}`;
  }
  const counter = kind === 'impression' ? 'impression_count' : 'click_count';
  const results = await db.batch([
    db.prepare(
      'INSERT OR IGNORE INTO ad_events (ad_id, kind, dedupe_key, ' +
      'country_code, user_id, counted, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)',
    ).bind(adId, kind, dedupeKey, country, actor?.user.id ?? null, now),
    db.prepare(
      `UPDATE ads SET ${counter} = ${counter} + 1, updated_at = ? ` +
      'WHERE id = ? AND country_code = ? AND EXISTS (SELECT 1 FROM ad_events ' +
      'WHERE ad_id = ? AND kind = ? AND dedupe_key = ? AND counted = 0)',
    ).bind(now, adId, country, adId, kind, dedupeKey),
    db.prepare(
      'UPDATE ad_events SET counted = 1 WHERE ad_id = ? AND kind = ? ' +
      'AND dedupe_key = ? AND counted = 0',
    ).bind(adId, kind, dedupeKey),
  ]);
  const counted = batchChanges(results, 1) > 0;
  return jsonNoStore({
    ok: true,
    ad_id: adId,
    kind,
    counted,
    deduped: !counted,
    country_code: country,
    ...(kind === 'click' ? { link_url: ad.link_url } : {}),
  });
}

// --- analytics --------------------------------------------------------------

const PII_KEYS = new Set([
  'email', 'phone', 'phone_e164', 'name', 'display_name', 'password',
  'token', 'access_token', 'refresh_token', 'ip', 'ip_address', 'address',
  'latitude', 'longitude', 'lat', 'lng', 'device_id', 'advertising_id',
  'user_agent', 'cookie', 'session', 'session_id',
]);
const EVENT_NAME_RE = /^[a-z][a-z0-9_.-]{1,63}$/;
const EMAIL_LIKE_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;

function validateEvent(raw: unknown): { name: string; props: Body } | Response {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return err(422, 'event_invalid');
  }
  const event = raw as Body;
  const unknown = unknownFields(event, ['name', 'event', 'type', 'props', 'properties']);
  if (unknown.length) return err(422, 'unknown_fields', { fields: unknown });
  const name = strictString(
    event.name ?? event.event ?? event.type, 2, 64, EVENT_NAME_RE,
  );
  if (!name) return err(422, 'event_name_invalid');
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
  return { name, props };
}

async function analyticsEvents(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const body = await readOptionalBody(request);
  if (!body) return err(400, 'invalid_body');
  const unknown = unknownFields(body, [
    'events', 'name', 'event', 'type', 'props', 'properties',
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

const PRIVATE_GET = new Set([
  '/api/coins/me', '/api/wallet/me',
  '/api/coins/ledger', '/api/wallet/transactions',
  '/api/missions', '/api/referral/me',
]);
const PRIVATE_POST = new Set([
  '/api/coins/claim-welcome-bonus', '/api/wallet/claim-welcome-bonus',
  '/api/coins/spend', '/api/wallet/spend',
]);


/**
 * Publish coin hook (Phase 5 gap): award economy_config.publish_coins
 * exactly once per listing when it first becomes active. Idempotency key
 * is per listing, so moderate-approve + owner publish/republish races and
 * retries can never double-pay; the monthly earn cap still applies (a
 * capped award is skipped, never queued as a debt). Best-effort by design:
 * callers must not fail a moderation/publish transition because the coins
 * tables are unmigrated — the return value says honestly what happened.
 */
export async function awardPublishCoins(
  db: D1Database, env: Env,
  opts: { sellerId: string; country: string; listingId: string },
): Promise<{ awarded: number; replayed: boolean; reason: string }> {
  try {
    // Internal callers are still a boundary: garbage ids/countries must
    // never mint coins or bind malformed values.
    if (!db || typeof db !== 'object' || !env || typeof env !== 'object' ||
        !opts || typeof opts !== 'object' ||
        safeId(opts.sellerId) === null || safeId(opts.listingId) === null ||
        typeof opts.country !== 'string' ||
        !/^[A-Z]{2}$/.test(opts.country) ||
        !isSupportedCountry(opts.country)) {
      return { awarded: 0, replayed: false, reason: 'invalid_input' };
    }
    const cfg = await loadConfig(db, opts.country, env);
    if (cfg.publish_coins <= 0) return { awarded: 0, replayed: false, reason: 'disabled' };
    const actor = {
      db,
      user: { id: opts.sellerId, country_code: opts.country },
    } as unknown as Actor;
    const result = await creditOnce(actor, {
      amount: cfg.publish_coins,
      reason: 'publish_listing',
      refType: 'listing',
      refId: opts.listingId,
      idempotencyKey: `publish:${opts.listingId}`,
      monthlyCap: cfg.monthly_earn_cap,
      action: 'coins.publish_award',
    });
    if ('error' in result) {
      return {
        awarded: 0, replayed: false,
        reason: result.error.status === 409
          ? 'idempotency_conflict' : 'monthly_earn_cap_reached',
      };
    }
    return {
      awarded: result.replayed ? 0 : cfg.publish_coins,
      replayed: result.replayed,
      reason: result.replayed ? 'already_awarded' : 'awarded',
    };
  } catch (err) {
    console.error(JSON.stringify({
      event: 'coins.publish_award_failed',
      country: echoSafe(opts?.country),
      listing_id: echoSafe(opts?.listingId),
      error: String((err as Error)?.message ?? err),
    }));
    return { awarded: 0, replayed: false, reason: 'unavailable' };
  }
}

export async function handlePhase5CoinsRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  try {
    return await handlePhase5CoinsRouteInner(request, env, url);
  } catch {
    // Containment: auth/DB/driver failures are a generic 500, never a
    // thrown error or a leaked internal message.
    return err(500, 'internal_error');
  }
}

async function handlePhase5CoinsRouteInner(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const method = request.method.toUpperCase();

  const missionMatch = /^\/api\/missions\/([^/]+)\/claim$/.exec(pathname);
  const adMatch = /^\/api\/ads\/([^/]+)\/(impression|click)$/.exec(pathname);
  const known =
    PRIVATE_GET.has(pathname) || PRIVATE_POST.has(pathname) ||
    pathname === '/api/wallet/topup' ||
    pathname === '/api/economy/config' ||
    pathname === '/api/referral/open' ||
    pathname === '/api/referral/leaderboard' ||
    pathname === '/api/ads' ||
    pathname === '/api/analytics/events' ||
    missionMatch !== null || adMatch !== null;
  if (!known) return null;

  const decode = (raw: string): string | null => {
    try { return decodeURIComponent(raw); } catch { return null; }
  };

  if (pathname === '/api/wallet/topup') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return topupRefused(request, url);
  }
  if (pathname === '/api/economy/config') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return economyConfigRoute(request, env, url);
  }
  if (pathname === '/api/referral/open') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return referralOpen(request, env, url);
  }
  if (pathname === '/api/referral/leaderboard') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return referralLeaderboard(request, env, url);
  }
  if (pathname === '/api/ads') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return adsList(request, env, url);
  }
  if (adMatch) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    const adId = safeId(decode(adMatch[1] ?? ''));
    if (!adId) return err(404, 'ad_not_found');
    return adEvent(
      request, env, url, adId,
      adMatch[2] === 'click' ? 'click' : 'impression',
    );
  }
  if (pathname === '/api/analytics/events') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return analyticsEvents(request, env, url);
  }

  // Everything below needs an account.
  const isGet = PRIVATE_GET.has(pathname);
  if (isGet && method !== 'GET') return methodNotAllowed(['GET']);
  if (!isGet && method !== 'POST') return methodNotAllowed(['POST']);
  const actor = await requirePrivate(request, env, 'coins', pathname);
  if (!isActor(actor)) return actor.error;
  if (!actor.user || safeId(actor.user.id) === null ||
      typeof actor.user.country_code !== 'string' ||
      !isSupportedCountry(actor.user.country_code) || !actor.db) {
    return err(500, 'internal_error');
  }

  if (missionMatch) {
    const key = decode(missionMatch[1] ?? '');
    if (!key || key.length > 128 || UNSAFE_TEXT_RE.test(key) ||
        key !== key.trim()) {
      return err(404, 'mission_not_found');
    }
    return missionClaim(request, actor, env, key, url);
  }
  switch (pathname) {
    case '/api/coins/me':
    case '/api/wallet/me': {
      const mismatch = queryCountryMismatch(actor, url);
      if (mismatch) return mismatch;
      return coinsMe(actor, env);
    }
    case '/api/coins/ledger':
    case '/api/wallet/transactions': {
      const mismatch = queryCountryMismatch(actor, url);
      if (mismatch) return mismatch;
      return coinsLedger(actor, url);
    }
    case '/api/missions': {
      const mismatch = queryCountryMismatch(actor, url);
      if (mismatch) return mismatch;
      return missionsList(actor);
    }
    case '/api/referral/me': {
      const mismatch = queryCountryMismatch(actor, url);
      if (mismatch) return mismatch;
      return referralMe(actor, env);
    }
    case '/api/coins/claim-welcome-bonus':
    case '/api/wallet/claim-welcome-bonus':
      return claimWelcome(request, actor, env, url);
    case '/api/coins/spend':
    case '/api/wallet/spend':
      return spendCoins(request, actor, env, url);
    default:
      return null;
  }
}
