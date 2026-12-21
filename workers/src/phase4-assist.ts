// Phase 4 remainder group C, integrated: AI assistant only (3
// contract routes). The 7 routes group C originally duplicated
// (follower-offer, offer-to-interested, deal-confirmation,
// deal-receipt -> group A; bundle-preset x2, inspection-template ->
// group B) were removed here so exactly one dispatcher owns each;
// this dispatcher returns null for them. Wired in index.ts after
// offers/trade, before listings.
//
// Isolation contract (same as Phase 2/4): private surfaces use the
// ACCOUNT country; a differing client country is 409
// country_switch_required; foreign-country / non-owner /
// non-participant entities are indistinguishable 404s. Guest-first:
// the AI assistant surface needs no account (legacy parity).
// Credentials supplied but invalid never silently downgrade to
// guest (legacy assistant rule).
//
// AI honesty: no LLM provider is wired in Workers yet, so POST
// /api/ai/assistant validates input, then answers 501
// provider_not_configured with configured:false -- never invented
// output, and nothing is written to history. History read/delete
// operate on ai_assistant_messages (rows only a future configured
// provider may write), owner-scoped exactly like legacy: account
// rows only for that account, anon rows only via the unguessable
// session id, plus country scoping the legacy lacked.
import type { Env } from './env.ts';
import { jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { authenticateRequest } from './auth-routes.ts';
import {
  authRequiredBody,
  dbForCountry,
  isSupportedCountry,
  parseCountryCode,
  resolveCountry,
} from './logic.mjs';

export const PHASE4_ASSIST_ROUTES = [
  'POST /api/ai/assistant',
  'GET /api/ai/assistant/history',
  'DELETE /api/ai/assistant/history',
] as const;

interface UserRow {
  id: string; country_code: string; status: string;
  deleted_at: number | null;
}
interface Actor { user: UserRow; db: D1Database }
type CountryResult = { country: string; explicit: boolean } | { error: Response };

const dbNotConfigured = (): Response =>
  errorJson(503, 'db_not_configured', 'db_not_configured');
const invalid = (field: string): Response =>
  errorJson(422, `${field}_invalid`, `${field}_invalid`, { field });
const iso = (ms: number): string => new Date(ms).toISOString();

function resolveRequestCountry(request: Request, url: URL, env: Env): CountryResult {
  const explicitValues: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    for (const value of url.searchParams.getAll(name)) {
      if (value.trim() !== '') explicitValues.push(value);
    }
  }
  const distinct = [...new Set(explicitValues.map((v) => v.trim().toUpperCase()))];
  if (distinct.length > 1) {
    return { error: errorJson(400, 'country_conflict', 'country_conflict', { countries: distinct }) };
  }
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  const resolved = resolveCountry({
    explicit: distinct[0],
    detected: typeof cf?.country === 'string' ? cf.country : undefined,
    fallback: env.DEFAULT_COUNTRY ?? 'EG',
  });
  if (resolved.country === null) {
    return { error: errorJson(400, 'country_unsupported', 'country_unsupported', { country: distinct[0] ?? null }) };
  }
  return { country: resolved.country, explicit: resolved.source === 'explicit' };
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(length) && length > 131072) return null;
  try {
    const text = await request.text();
    if (text.length > 131072) return null;
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>) : null;
  } catch { return null; }
}

async function loadActor(
  request: Request, env: Env, action: string, pathname: string,
): Promise<Actor | null | { error: Response }> {
  const auth = await authenticateRequest(request, env);
  if (auth.state === 'none') return null;
  if (auth.state === 'invalid') {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (auth.state === 'unverifiable') {
    return { error: errorJson(501, 'not_implemented', 'not_implemented', { phase: 1, feature: 'session_verification' }) };
  }
  const claimsCountry = parseCountryCode(auth.claims.country);
  const db = claimsCountry !== null && isSupportedCountry(claimsCountry)
    ? dbForCountry(env, claimsCountry) : env.DB;
  if (!db) return { error: dbNotConfigured() };
  const user = await db.prepare(
    'SELECT id, country_code, status, deleted_at FROM users WHERE id = ?',
  ).bind(auth.claims.sub).first<UserRow>();
  if (!user || user.deleted_at !== null) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (user.status !== 'active') {
    return { error: errorJson(403, 'account_not_active', 'account_not_active') };
  }
  if (!isSupportedCountry(user.country_code)) {
    return { error: errorJson(403, 'account_country_unsupported', 'account_country_unsupported') };
  }
  return { user, db: dbForCountry(env, user.country_code) ?? db };
}

const isActor = (v: Actor | { error: Response }): v is Actor => !('error' in v);

function countrySwitchError(actor: Actor, raw: unknown): Response | null {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const cc = String(raw).trim().toUpperCase();
  if (!isSupportedCountry(cc)) {
    return errorJson(400, 'country_unsupported', 'country_unsupported', { country: cc });
  }
  if (cc !== actor.user.country_code) {
    return errorJson(409, 'country_switch_required', 'country_switch_required', {
      country: cc, account_country: actor.user.country_code,
    });
  }
  return null;
}

// --- AI assistant (honest 501; history owner-scoped) -------------------------

const ASSISTANT_LANGS = new Set(['ar', 'en', 'ur', 'hi', 'bn', 'fr']);

async function aiAssistant(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const message = body.message;
  if (typeof message !== 'string' || message.trim().length < 1 || message.length > 2000) {
    return invalid('message');
  }
  if (body.session_id !== undefined && body.session_id !== null &&
      (typeof body.session_id !== 'string' || body.session_id.length > 120)) {
    return invalid('session_id');
  }
  if (body.lang !== undefined && body.lang !== null &&
      (typeof body.lang !== 'string' ||
       !ASSISTANT_LANGS.has(body.lang.toLowerCase().trim()))) {
    return invalid('lang');
  }
  // Guest allowed (legacy), but supplied credentials must be valid.
  const actor = await loadActor(request, env, 'ai_assistant', url.pathname);
  if (actor !== null && !isActor(actor)) return actor.error;
  if (actor !== null) {
    const guard = countrySwitchError(actor, body.country_code);
    if (guard) return guard;
  } else if (body.country_code !== undefined && body.country_code !== null &&
             !isSupportedCountry(String(body.country_code).trim().toUpperCase())) {
    return errorJson(400, 'country_unsupported', 'country_unsupported');
  }
  // No provider wired in Workers: honest 501, no invented reply,
  // nothing persisted. configured stays false even if a key env var
  // exists, until a real provider call path lands and is tested.
  return errorJson(501, 'provider_not_configured', 'provider_not_configured', {
    feature: 'ai_assistant', configured: false,
  });
}

async function aiHistory(
  request: Request, env: Env, url: URL, method: string,
): Promise<Response> {
  const sessionId = url.searchParams.get('session_id') ?? '';
  if (sessionId.length > 120) return invalid('session_id');
  if (!sessionId) {
    return method === 'GET' ? jsonNoStore([])
      : invalid('session_id');
  }
  const actor = await loadActor(request, env, 'ai_assistant', url.pathname);
  if (actor !== null && !isActor(actor)) return actor.error;
  let db: D1Database | undefined;
  let country: string;
  if (actor !== null) {
    db = actor.db;
    country = actor.user.country_code;
    const guard = countrySwitchError(
      actor, url.searchParams.get('country_code') ?? undefined);
    if (guard) return guard;
  } else {
    const resolved = resolveRequestCountry(request, url, env);
    if ('error' in resolved) return resolved.error;
    country = resolved.country;
    db = dbForCountry(env, country);
  }
  if (!db) return dbNotConfigured();
  // Rows bound to an account are only readable/deletable by it.
  const bound = await db.prepare(
    'SELECT user_id FROM ai_assistant_messages WHERE country_code = ? ' +
    'AND session_id = ? AND user_id IS NOT NULL LIMIT 1',
  ).bind(country, sessionId).first<{ user_id: string }>();
  if (bound && (actor === null || actor.user.id !== bound.user_id)) {
    return errorJson(403, 'forbidden', 'forbidden');
  }
  const ownerClause = actor !== null ? 'user_id = ?' : 'user_id IS NULL';
  const ownerBind = actor !== null ? [actor.user.id] : [];
  if (method === 'DELETE') {
    const result = await db.prepare(
      `DELETE FROM ai_assistant_messages WHERE country_code = ? AND session_id = ? AND ${ownerClause}`,
    ).bind(country, sessionId, ...ownerBind).run();
    return jsonNoStore({
      success: true, deleted: result.meta.changes, session_id: sessionId,
    });
  }
  const rawLimit = Number(url.searchParams.get('limit') ?? 30);
  const limit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(100, Math.trunc(rawLimit))) : 30;
  const { results } = await db.prepare(
    'SELECT id, role, text, created_at, seq FROM ai_assistant_messages ' +
    `WHERE country_code = ? AND session_id = ? AND ${ownerClause} ` +
    'AND (expires_at IS NULL OR expires_at > ?) ' +
    'ORDER BY created_at DESC, seq DESC LIMIT ?',
  ).bind(country, sessionId, ...ownerBind, Date.now(), limit)
    .all<{ id: string; role: string; text: string; created_at: number; seq: number }>();
  const items = results.reverse().map((m) => ({
    id: m.id,
    role: m.role === 'assistant' ? 'assistant' : 'user',
    text: m.text,
    created_at: iso(m.created_at),
  }));
  return jsonNoStore(items);
}


// --- dispatcher (AI only; duplicated routes return null) ---------------------

export async function handlePhase4AssistRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const method = request.method.toUpperCase();
  if (pathname === '/api/ai/assistant') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return aiAssistant(request, env, url);
  }
  if (pathname === '/api/ai/assistant/history') {
    if (method !== 'GET' && method !== 'DELETE') {
      return methodNotAllowed(['GET', 'DELETE']);
    }
    return aiHistory(request, env, url, method);
  }
  return null;
}
