// S06 — the coins/wallet/boost/missions/referral/ads economy is REMOVED.
//
// Owner policy (2026-12-29): Shaary has no payments at all and every
// feature is free — no coin balances, wallet, top-up, spend-on-boost/
// feature, missions-for-coins, referral rewards or paid ads/banners,
// earned or otherwise. All of those routes answer an explicit 410
// (see no-payments.ts) for guests and members alike, and nothing in
// this module credits, debits, grants or burns anything any more.
//
// Legacy rows (coins_ledger, referral_*, ads, economy_config) are NOT
// deleted or rewritten: balances stay frozen in D1 for audit, coin
// expiry no longer debits them, and the only remaining ledger writes
// in Workers are idempotent meetup-stake refunds (phase4-offers.ts /
// remaining-routes.ts) returning a held stake to its owner.
//
// The one live route kept here is POST /api/analytics/events, which
// never was an economy surface; economy event names/props are refused
// so no client can resurrect a coin funnel through analytics.
import type { Env } from './env.ts';
import { jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import {
  dbNotConfigured, isActor, requireActor, resolveRequestCountry,
  type Actor,
} from './listings-routes.ts';
import { dbForCountry, isSupportedCountry } from './logic.mjs';
import { economyGate } from './no-payments.ts';

export const PHASE5_COINS_ROUTES = [
  'POST /api/analytics/events',
] as const;

type Body = Record<string, unknown>;
const err = (status: number, code: string, extra: Body = {}): Response =>
  errorJson(status, code, code, extra);
const newId = (): string => crypto.randomUUID();

const UNSAFE_TEXT_RE =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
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
  // S06: no economy funnel through analytics either.
  if (/(coin|wallet|boost|showcase|stake|wager|affiliate|topup|checkout|payment|subscription)/.test(name)) {
    return err(422, 'event_name_invalid');
  }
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
    if (/(coin|wallet|boost|showcase|stake|wager|affiliate|topup|checkout|payment|subscription|balance)/.test(key)) {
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

/**
 * Publish hook kept as an explicit no-op for callers that still wire
 * it: publishing a listing awards nothing, ever (S06). The signature
 * is preserved so the publish transition can never fail on economy
 * code, and the reason says honestly that the economy is removed.
 */
export async function awardPublishCoins(
  _db: D1Database, _env: Env,
  _opts: { sellerId: string; country: string; listingId: string },
): Promise<{ awarded: number; replayed: boolean; reason: string }> {
  return { awarded: 0, replayed: false, reason: 'feature_removed' };
}

export async function handlePhase5CoinsRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  try {
    const gated = economyGate(url.pathname);
    if (gated) return gated;
    if (url.pathname !== '/api/analytics/events') return null;
    if (request.method.toUpperCase() !== 'POST') {
      return methodNotAllowed(['POST']);
    }
    return await analyticsEvents(request, env, url);
  } catch {
    // Containment: auth/DB/driver failures are a generic 500, never a
    // thrown error or a leaked internal message.
    return err(500, 'internal_error');
  }
}
