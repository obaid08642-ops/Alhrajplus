// Phase 4 routes: chat, auctions, WebRTC calls (first slices; offers/
// viewings/deals/inspections/buy-requests remain later Phase 4 slices).
//
// Isolation contract (same as Phase 2): private surfaces use the
// ACCOUNT country; a differing client country is 409
// country_switch_required, never a silent move; foreign-country or
// non-participant entities are indistinguishable 404s. Public auction
// reads resolve explicit > cf > default and filter by that country.
// Guest-first: auction state/bids/room reads need no account; every
// chat/call/bid action answers 401 auth_required for guests (account
// required to message -- plan Phase 1 gate + chat spec).
//
// Writes that need serialization (send/edit/delete/react/receipts/
// typing/calls/bids/room) forward to the conversation/auction Durable
// Object; this file never writes those tables directly. List/search/
// star/block/privacy reads+writes are single-row and stay here.
import { applyAdminMfaDowngrade } from './admin-gate.ts';
import { DEMO_LISTING_CODE, isDemoListing } from './demo-guard.ts';
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { minorToMajor } from './currency.mjs';
import { authenticateRequest } from './auth-routes.ts';
import { signSessionJwt, verifySessionJwt } from './auth.mjs';
import {
  authRequiredBody,
  dbForCountry,
  doName,
  isSupportedCountry,
  normalizeArabic,
} from './logic.mjs';
import {
  checkChatBlock,
  detectSafetyWarnings,
  guardianCheck,
  presenceView,
  validateClientMsgId,
  validateReaction,
  validateSend,
  validateSignal,
} from './chat.mjs';
import { resolveIceServers } from './turn.mjs';
import { mediaPublicUrl } from './media.mjs';
import { verifyChatMediaSignature } from './chat-media.mjs';
import {
  maskedBidderName, parseAuctionTerms,
} from './auction-terms.mjs';
import {
  allowlistPeekForText,
  allowlistTextHashes,
  auctionView,
  callView,
  chatMediaViews,
  messageView,
  sweepAuction,
  sweepCall,
  type AuctionRow,
  type CallRow,
  type MessageRow,
} from './chat-engine.ts';
import {
  captureReportContext, normalizeReportReason, reportSeverityFor,
  reportSlaMs,
} from './phase5-trust.ts';
import {
  parseReportContext, reportContextJson,
} from './report-context.mjs';

interface UserRow {
  id: string; country_code: string; display_name: string;
  role: string; status: string; deleted_at: number | null;
  presence_visibility: string; read_receipts_enabled: number;
  last_seen_at: number | null;
}
interface Actor { user: UserRow; db: D1Database }
type CountryResult = { country: string; explicit: boolean } | { error: Response };


// --- Malformed-input containment helpers (2026-12-22 hardening) ---
// DB rows, write results, env/DO bindings, auth claims and DO replies
// are untrusted shapes at runtime: a garbage shape must fail closed
// (400/401/404/500 generic), never leak another country's data, fake a
// success, or throw out of the handler with an internal message.
const MAX_BODY_BYTES = 131072;
const CONTROL_OR_BIDI_RE =
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const TEXT_CONTROL_RE =
  /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const COUNTRY_RE = /^[A-Za-z]{2}$/;
const ROLES = ['user', 'moderator', 'admin'];
const MESSAGE_KINDS = ['text', 'image', 'video', 'audio', 'document', 'location', 'system'];
const CALL_STATES = ['ringing', 'accepted', 'rejected', 'missed', 'cancelled', 'ended', 'failed'];

// Message views with ready chat-media descriptors (recipient render).
async function messageViewsWithMedia(
  actor: Actor, env: Env, rows: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  const media = await chatMediaViews(
    actor.db, actor.user.country_code,
    rows.map((r) => typeof r.media_id === 'string' ? r.media_id : null),
    env.SESSION_SIGNING_KEY);
  return rows.map((r) => messageView(
    r as unknown as MessageRow, [], null,
    typeof r.media_id === 'string'
      ? media.get(r.media_id) ?? null : null));
}
function avatarUrlOf(profileJson: unknown): string | null {
  try {
    const profile: unknown = JSON.parse(
      typeof profileJson === 'string' ? profileJson : '{}');
    if (isRow(profile) && cleanText(profile.avatar_url, 1, 2048)
        && /^https:\/\//.test(profile.avatar_url)) {
      return profile.avatar_url;
    }
  } catch { /* malformed profile = no avatar, never fabricated */ }
  return null;
}
const AUCTION_STATUSES = ['scheduled', 'live', 'ended', 'sold', 'cancelled'];
const MAX_TS = 4102444800000; // 2100-01-01
const MAX_SEQ = 1000000000000;
const MAX_MONEY = 1000000000000;

class RouteError extends Error {
  status: number; code: string; extra: Record<string, unknown>;
  constructor(status: number, code: string, extra: Record<string, unknown> = {}) {
    super(code); this.status = status; this.code = code; this.extra = extra;
  }
}
function fail(status: number, code: string, extra?: Record<string, unknown>): never {
  throw new RouteError(status, code, extra);
}
function isRow(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function cleanId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v) && !/^\.+$/.test(v) && !v.includes('..');
}
function cleanIdOrNull(v: unknown): v is string | null {
  return v === null || cleanId(v);
}
function cleanText(v: unknown, min: number, max: number, allowNewline = false): v is string {
  return typeof v === 'string' && v.length >= min && v.length <= max &&
    !(allowNewline ? TEXT_CONTROL_RE : CONTROL_OR_BIDI_RE).test(v);
}
function cleanTextOrNull(v: unknown, max: number, allowNewline = false): v is string | null {
  return v === null || cleanText(v, 0, max, allowNewline);
}
function cleanInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
}
const cleanTs = (v: unknown): v is number => cleanInt(v, 0, MAX_TS);
const cleanTsOrNull = (v: unknown): v is number | null => v === null || cleanTs(v);
const cleanSeq = (v: unknown): v is number => cleanInt(v, 0, MAX_SEQ);
function metaChanges(result: unknown): number | null {
  if (!isRow(result) || !isRow(result.meta)) return null;
  return cleanInt(result.meta.changes, 0, 1000000000) ? result.meta.changes : null;
}
function expectChanges(result: unknown, allowed: number[]): void {
  const changes = metaChanges(result);
  if (changes === null || !allowed.includes(changes)) fail(500, 'internal_error');
}
function dbOk(db: unknown): db is D1Database {
  return !!db && typeof (db as D1Database).prepare === 'function' &&
    typeof (db as D1Database).batch === 'function';
}
function dbFor(env: Env, country: string): D1Database | null {
  try {
    const db = dbForCountry(env, country);
    return dbOk(db) ? db : null;
  } catch { return null; }
}
function internalError(): Response {
  return errorJson(500, 'internal_error', 'internal_error');
}
function rowsOf(result: unknown, cap: number): Record<string, unknown>[] {
  if (!isRow(result) || !Array.isArray(result.results)) fail(500, 'internal_error');
  return (result.results as unknown[]).slice(0, cap)
    .filter((r): r is Record<string, unknown> => isRow(r));
}
function firstRow(result: unknown): Record<string, unknown> | null {
  if (result === null || result === undefined) return null;
  return isRow(result) ? result : null;
}
function singleParam(url: URL, name: string, code: string): string | null {
  const values = url.searchParams.getAll(name);
  if (values.length > 1) fail(400, code);
  return values[0] ?? null;
}
function exactCountry(raw: unknown): string | null {
  return typeof raw === 'string' && COUNTRY_RE.test(raw) ? raw.toUpperCase() : null;
}
function queryCountries(url: URL): string[] {
  const out: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    const values = url.searchParams.getAll(name);
    if (values.length > 1) fail(400, 'country_conflict');
    if (values.length === 1) {
      const cc = exactCountry(values[0]);
      if (cc === null) fail(400, 'country_unsupported', { country: null });
      out.push(cc);
    }
  }
  return out;
}
function bodyCountries(body: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    if (name in body) {
      const cc = exactCountry(body[name]);
      if (cc === null) fail(400, 'country_unsupported', { country: null });
      out.push(cc);
    }
  }
  return out;
}
/** Private surfaces: every country alias present (body and/or query)
 *  must be an exact supported code equal to the account country. An
 *  ignored alias was a silent isolation bypass. */
function countryGuard(
  actor: Actor, body?: Record<string, unknown>, url?: URL,
): Response | null {
  const values = [
    ...(body ? bodyCountries(body) : []),
    ...(url ? queryCountries(url) : []),
  ];
  const distinct = [...new Set(values)];
  if (distinct.length > 1) {
    return errorJson(400, 'country_conflict', 'country_conflict', { countries: distinct });
  }
  const cc = distinct[0];
  if (cc === undefined) return null;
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
function foldDigits(raw: string): string {
  return raw
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/[\uff10-\uff19]/g, (d) => String(d.charCodeAt(0) - 0xff10));
}
function intQuery(
  url: URL, name: string, fallback: number, min: number, max: number,
  code: string, clampMax = false,
): number {
  const raw = singleParam(url, name, code);
  if (raw === null) return fallback;
  const folded = foldDigits(raw);
  if (!/^[0-9]{1,13}$/.test(folded)) fail(400, code);
  const n = Number(folded);
  if (!Number.isSafeInteger(n) || n < min) fail(400, code);
  if (n > max) {
    if (clampMax) return max;
    fail(400, code);
  }
  return n;
}
function aliasValue(
  body: Record<string, unknown>, names: string[], code: string,
): unknown {
  const present = names.filter((n) => n in body && body[n] !== undefined);
  if (present.length === 0) return undefined;
  const first = body[present[0] as string];
  for (const name of present.slice(1)) {
    if (body[name] !== first) fail(400, code);
  }
  return first;
}
function optionalIdField(
  body: Record<string, unknown>, name: string, code: string,
): string | null {
  const raw = body[name];
  if (raw === undefined || raw === null) return null;
  if (!cleanId(raw)) fail(400, code);
  return raw;
}
function parseJsonObject(raw: unknown, maxChars: number): Record<string, unknown> {
  if (typeof raw !== 'string' || raw.length > maxChars) fail(500, 'internal_error');
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { fail(500, 'internal_error'); }
  if (!isRow(parsed)) fail(500, 'internal_error');
  return parsed as Record<string, unknown>;
}
function safetyWarnings(raw: unknown): string[] {
  if (typeof raw !== 'string' || raw.length > 4096) fail(500, 'internal_error');
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { fail(500, 'internal_error'); }
  if (!Array.isArray(parsed) || parsed.length > 20 ||
      !parsed.every((w) => cleanText(w, 1, 64))) fail(500, 'internal_error');
  return parsed as string[];
}
function messageRowOk(r: Record<string, unknown>, country: string): boolean {
  return cleanId(r.id) && cleanId(r.conversation_id) && r.country_code === country &&
    cleanId(r.sender_id) && cleanId(r.client_msg_id) && cleanSeq(r.seq) &&
    typeof r.kind === 'string' && MESSAGE_KINDS.includes(r.kind) &&
    cleanText(r.body, 0, 4000, true) && cleanIdOrNull(r.media_id) &&
    cleanIdOrNull(r.reply_to_id) && cleanIdOrNull(r.forwarded_from_id) &&
    typeof r.payload_json === 'string' && r.payload_json.length <= 65536 &&
    typeof r.safety_warnings_json === 'string' && r.safety_warnings_json.length <= 4096 &&
    cleanTsOrNull(r.edited_at) && cleanTsOrNull(r.deleted_for_all_at) && cleanTs(r.created_at);
}
function callRowOk(r: Record<string, unknown>, country: string): boolean {
  return cleanId(r.id) && r.country_code === country && cleanId(r.conversation_id) &&
    cleanIdOrNull(r.listing_id) && cleanId(r.caller_id) && cleanId(r.callee_id) &&
    (r.kind === 'audio' || r.kind === 'video') &&
    typeof r.state === 'string' && CALL_STATES.includes(r.state) &&
    cleanId(r.client_call_id) && cleanSeq(r.last_signal_seq) &&
    cleanTextOrNull(r.end_reason, 64) && cleanTs(r.created_at) &&
    cleanTsOrNull(r.answered_at) && cleanTsOrNull(r.ended_at);
}
function auctionRowOk(r: Record<string, unknown>, country: string): boolean {
  const money = (v: unknown, zero: boolean): boolean =>
    cleanInt(v, zero ? 0 : 1, MAX_MONEY);
  const moneyOrNull = (v: unknown): boolean => v === null || money(v, true);
  return cleanId(r.id) && cleanId(r.listing_id) && r.country_code === country &&
    cleanId(r.seller_id) && money(r.start_price_minor, true) &&
    money(r.min_increment_minor, false) && moneyOrNull(r.buy_now_price_minor) &&
    moneyOrNull(r.reserve_price_minor) &&
    typeof r.currency_code === 'string' && CURRENCY_RE.test(r.currency_code) &&
    moneyOrNull(r.current_price_minor) && cleanIdOrNull(r.current_winner_id) &&
    cleanInt(r.bid_count, 0, 1000000000) &&
    typeof r.status === 'string' && AUCTION_STATUSES.includes(r.status) &&
    cleanTs(r.starts_at) && cleanTs(r.ends_at) && cleanTsOrNull(r.extended_until) &&
    cleanInt(r.extension_count, 0, 1000) &&
    (r.room_live === 0 || r.room_live === 1) && cleanSeq(r.last_room_seq) &&
    cleanTs(r.created_at) && cleanTs(r.updated_at);
}
function shareRowOk(r: Record<string, unknown>, country: string): boolean {
  return cleanId(r.id) && r.country_code === country && cleanId(r.conversation_id) &&
    cleanIdOrNull(r.message_id) && cleanId(r.sender_id) &&
    typeof r.lat === 'number' && Number.isFinite(r.lat) && r.lat >= -90 && r.lat <= 90 &&
    typeof r.lng === 'number' && Number.isFinite(r.lng) && r.lng >= -180 && r.lng <= 180 &&
    cleanTextOrNull(r.label, 200) && (r.live === 0 || r.live === 1) &&
    cleanTs(r.expires_at) && cleanTsOrNull(r.stopped_at) &&
    cleanTs(r.created_at) && cleanTs(r.updated_at);
}
function shareView(r: Record<string, unknown>): Record<string, unknown> {
  return {
    id: r.id, country_code: r.country_code, conversation_id: r.conversation_id,
    message_id: r.message_id, sender_id: r.sender_id, lat: r.lat, lng: r.lng,
    label: r.label, live: r.live, expires_at: r.expires_at,
    stopped_at: r.stopped_at, created_at: r.created_at, updated_at: r.updated_at,
  };
}

const dbNotConfigured = (): Response =>
  errorJson(503, 'db_not_configured', 'db_not_configured');
const notFound = (what: string): Response =>
  errorJson(404, `${what}_not_found`, `${what}_not_found`);

function resolveRequestCountry(request: Request, url: URL, env: Env): CountryResult {
  const values = queryCountries(url);
  const distinct = [...new Set(values)];
  if (distinct.length > 1) {
    return { error: errorJson(400, 'country_conflict', 'country_conflict', { countries: distinct }) };
  }
  const explicit = distinct[0];
  if (explicit !== undefined) {
    if (!isSupportedCountry(explicit)) {
      return { error: errorJson(400, 'country_unsupported', 'country_unsupported', { country: explicit }) };
    }
    return { country: explicit, explicit: true };
  }
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  const detected = typeof cf?.country === 'string' && /^[A-Z]{2}$/.test(cf.country)
    ? cf.country : null;
  if (detected !== null && isSupportedCountry(detected)) {
    return { country: detected, explicit: false };
  }
  const fallback = (env as unknown as Record<string, unknown> | null)?.DEFAULT_COUNTRY;
  if (fallback === undefined) return { country: 'EG', explicit: false };
  const cc = exactCountry(fallback);
  if (cc === null || !isSupportedCountry(cc)) {
    return { error: errorJson(400, 'country_unsupported', 'country_unsupported', { country: null }) };
  }
  return { country: cc, explicit: false };
}

function hasDuplicateTopLevelKeys(text: string): boolean {
  const seen = new Set<string>();
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') j += 2;
        else if (text[j] === '"') break;
        else j++;
      }
      if (depth === 1) {
        let k = j + 1;
        while (k < text.length && ' \t\n\r'.includes(text[k] ?? '')) k++;
        if (text[k] === ':') {
          let key: unknown;
          try { key = JSON.parse(text.slice(i, j + 1)); } catch { return true; }
          if (typeof key !== 'string' || seen.has(key)) return true;
          seen.add(key);
        }
      }
      i = j + 1;
      continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    i++;
  }
  return false;
}

async function readBodyText(request: Request): Promise<string | null> {
  const contentType = request.headers.get('content-type');
  const media = contentType?.split(';')[0]?.trim().toLowerCase();
  if (media !== 'application/json' && !(media ?? '').endsWith('+json')) return null;
  // Stream with a hard byte cap: text.length counts UTF-16 code units,
  // so a multibyte body could exceed the cap while passing a character
  // check, and an unbounded read buffers the whole upload.
  const stream = request.body;
  if (stream && typeof stream.getReader === 'function') {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
    const buf = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  }
  const text = await request.text();
  return new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES ? null : text;
}

function parseBodyText(text: string): Record<string, unknown> | null {
  if (hasDuplicateTopLevelKeys(text)) return null;
  const parsed: unknown = JSON.parse(text);
  if (!isRow(parsed)) return null;
  const keys = Object.keys(parsed);
  if (keys.length > 100) return null;
  if (keys.some((k) => k === '__proto__' || k === 'constructor' || k === 'prototype')) return null;
  return parsed;
}

async function readBody(
  request: Request,
): Promise<Record<string, unknown> | null> {
  try {
    const text = await readBodyText(request);
    return text === null ? null : parseBodyText(text);
  } catch { return null; }
}

/** Optional body: absent/empty = {}, present but malformed = null.
 *  Never decided by content-length, which chunked bodies do not carry.
 *  Treating malformed as {} let buy-now/block/appeal/confirm proceed. */
async function readBodyOptional(
  request: Request,
): Promise<Record<string, unknown> | null> {
  try {
    if (!request.body) return {};
    const text = await readBodyText(request);
    if (text === null) return null;
    return text.trim() === '' ? {} : parseBodyText(text);
  } catch { return null; }
}

async function requireActor(
  request: Request, env: Env, action: string, pathname: string,
): Promise<Actor | { error: Response }> {
  // WebSocket clients cannot set Authorization headers; accept an
  // access_token query parameter for the two WS routes only. The web
  // and mobile clients have always sent it as ?token= (legacy backend
  // name), so both names are accepted — but exactly one clean token
  // across both: duplicates/conflicts/padding/control never resolve.
  // Cookie-authenticated web sockets arrive with Authorization already
  // injected by the router and skip this entirely.
  let effective = request;
  if (!request.headers.get('authorization')) {
    const params = new URL(request.url).searchParams;
    const values = [...params.getAll('access_token'), ...params.getAll('token')];
    // Exact upgrade routes only: a query access token must never
    // authenticate any other /api/ws/* surface (ticket minting
    // included). WS_LEGACY_QUERY_TOKEN=off closes the legacy
    // full-token-in-URL path once clients send scoped tickets.
    const legacyQueryToken =
      (env as unknown as Record<string, unknown>)
        .WS_LEGACY_QUERY_TOKEN !== 'off';
    const isUpgradeRoute = pathname === '/api/ws/chat' ||
      pathname.startsWith('/api/ws/auctions/');
    if (values.length > 0 && isUpgradeRoute && legacyQueryToken) {
      const token = values[0] as string;
      if (values.length > 1 || token.length < 1 || token.length > 4096 ||
          /[\s\u0000-\u001f\u007f]/.test(token)) {
        return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
      }
      const headers = new Headers(request.headers);
      headers.set('authorization', `Bearer ${token}`);
      effective = new Request(request.url, { method: request.method, headers });
    }
  }
  const auth: unknown = await authenticateRequest(effective, env);
  if (!isRow(auth)) return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  if (auth.state === 'none' || auth.state === 'invalid') {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (auth.state === 'unverifiable') {
    return { error: errorJson(503, 'provider_not_configured', 'provider_not_configured') };
  }
  if (auth.state !== 'valid' || !isRow(auth.claims) ||
      !cleanId(auth.claims.sub) ||
      typeof auth.claims.country !== 'string' ||
      !isSupportedCountry(auth.claims.country) ||
      exactCountry(auth.claims.country) !== auth.claims.country ||
      typeof auth.claims.role !== 'string' || !ROLES.includes(auth.claims.role)) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  const claims = auth.claims as { sub: string; country: string; role: string };
  return actorFromClaims(env, claims, action, pathname, auth);
}

/** User-row validation shared by session auth and WS tickets:
 *  the row is authoritative for country/role/status. */
async function actorFromClaims(
  env: Env,
  claims: { sub: string; country: string; role: string },
  action: string, pathname: string, auth?: unknown,
): Promise<Actor | { error: Response }> {
  const db = dbFor(env, claims.country);
  if (!db) return { error: dbNotConfigured() };
  const row = firstRow(await db.prepare(
    'SELECT id, country_code, display_name, role, status, deleted_at, ' +
    'presence_visibility, read_receipts_enabled, last_seen_at ' +
    'FROM users WHERE id = ?',
  ).bind(claims.sub).first());
  if (!row || row.id !== claims.sub || row.deleted_at !== null) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (row.status !== 'active') {
    return { error: errorJson(403, 'account_not_active', 'account_not_active') };
  }
  if (typeof row.country_code !== 'string' || !isSupportedCountry(row.country_code) ||
      exactCountry(row.country_code) !== row.country_code) {
    return { error: errorJson(403, 'account_country_unsupported', 'account_country_unsupported') };
  }
  // The session was minted for one country/role; a row that disagrees
  // is not this session's actor in this market.
  if (row.country_code !== claims.country || row.role !== claims.role ||
      !cleanText(row.display_name, 1, 500) ||
      !['everyone', 'contacts', 'nobody'].includes(String(row.presence_visibility)) ||
      (row.read_receipts_enabled !== 0 && row.read_receipts_enabled !== 1) ||
      !cleanTsOrNull(row.last_seen_at)) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  const user = row as unknown as UserRow;
  const userDb = dbFor(env, user.country_code);
  if (!userDb) return { error: dbNotConfigured() };
  if (auth !== undefined) applyAdminMfaDowngrade(env, auth, user);
  return { user, db: userDb };
}
const isActor = (v: Actor | { error: Response }): v is Actor => !('error' in v);

function countrySwitchError(
  actor: Actor, body: Record<string, unknown>,
): Response | null {
  return countryGuard(actor, body);
}

/** Own-platform hosts exempt from the external-link guard. The domain
 *  is owner-deferred; until PUBLIC_SITE_URL is set there is no exempt
 *  host and every absolute link blocks (relative in-app links pass). */
function allowedHosts(env: Env): string[] {
  const raw = (env as unknown as Record<string, unknown> | null)?.PUBLIC_SITE_URL;
  if (typeof raw !== 'string' || raw.length < 1 || raw.length > 2048) return [];
  try {
    const url = new URL(raw);
    // Bare http(s) origin only: javascript:/credential/query URLs must
    // never mint an exempt host for the external-link guard.
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') ||
        url.username || url.password || url.search || url.hash ||
        (url.pathname !== '' && url.pathname !== '/') ||
        !/^[A-Za-z0-9.-]+$/.test(url.hostname)) return [];
    return [url.hostname];
  } catch { return []; }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

interface ChatTarget {
  conversationId: string;
  otherId: string;
  listingId: string | null;
  create: {
    otherId: string; listingId: string | null;
    actorRole: string; otherRole: string; dedupeKey: string;
  } | null;
}

/** Resolve (and validate) the conversation a send/call targets.
 *  Deterministic conversation id from the dedupe key, so the DO name is
 *  known before the row exists and first-send creation is serialized. */
async function resolveChatTarget(
  actor: Actor,
  body: Record<string, unknown>,
): Promise<ChatTarget | { error: Response }> {
  const country = actor.user.country_code;
  const conversationId = optionalIdField(body, 'conversation_id', 'conversation_invalid');
  const listingId = optionalIdField(body, 'listing_id', 'listing_invalid');
  let receiverId = optionalIdField(body, 'receiver_id', 'receiver_invalid');
  if (conversationId && (listingId || receiverId)) {
    return { error: errorJson(400, 'target_conflict', 'target_conflict') };
  }
  if (conversationId) {
    const convo = firstRow(await actor.db.prepare(
      'SELECT id, listing_id, country_code FROM conversations WHERE id = ? AND country_code = ?',
    ).bind(conversationId, country).first());
    if (!convo || convo.id !== conversationId || convo.country_code !== country ||
        !cleanIdOrNull(convo.listing_id)) {
      return { error: notFound('conversation') };
    }
    const participants = rowsOf(await actor.db.prepare(
      'SELECT user_id FROM conversation_participants ' +
      'WHERE conversation_id = ? AND left_at IS NULL',
    ).bind(conversationId).all(), 100);
    const ids = participants.map((p) => p.user_id);
    if (!ids.every((id) => cleanId(id)) || new Set(ids).size !== ids.length ||
        !ids.includes(actor.user.id)) {
      return { error: notFound('conversation') };
    }
    const others = ids.filter((id) => id !== actor.user.id) as string[];
    if (others.length !== 1) return { error: notFound('conversation') };
    return {
      conversationId, otherId: others[0] as string,
      listingId: convo.listing_id as string | null, create: null,
    };
  }

  if (listingId) {
    const listing = firstRow(await actor.db.prepare(
      'SELECT id, seller_id, status, country_code, deleted_at FROM listings ' +
      'WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
    ).bind(listingId, country).first());
    if (!listing || listing.id !== listingId || listing.country_code !== country ||
        !cleanId(listing.seller_id) || !cleanText(listing.status, 1, 32) ||
        listing.deleted_at !== null) {
      return { error: notFound('listing') };
    }
    const sellerId = listing.seller_id as string;
    if (!receiverId) receiverId = sellerId;
    if (receiverId === actor.user.id) {
      return { error: errorJson(400, 'cannot_message_self', 'cannot_message_self') };
    }
    const actorIsSeller = sellerId === actor.user.id;
    if (!actorIsSeller && receiverId !== sellerId) {
      return { error: errorJson(400, 'receiver_not_listing_seller', 'receiver_not_listing_seller') };
    }
    const buyerId = actorIsSeller ? receiverId : actor.user.id;
    const dedupeKey = `${country}:${listingId}:${buyerId}`;
    return {
      conversationId: `cv_${(await sha256Hex(dedupeKey)).slice(0, 32)}`,
      otherId: receiverId,
      listingId,
      create: {
        otherId: receiverId, listingId,
        actorRole: actorIsSeller ? 'seller' : 'buyer',
        otherRole: actorIsSeller ? 'buyer' : 'seller',
        dedupeKey,
      },
    };
  }

  if (!receiverId) {
    return { error: errorJson(400, 'receiver_required', 'receiver_required') };
  }
  if (receiverId === actor.user.id) {
    return { error: errorJson(400, 'cannot_message_self', 'cannot_message_self') };
  }
  // Direct (no listing) chat stays inside one market: a receiver whose
  // account country differs is indistinguishable from nonexistent.
  const receiver = firstRow(await actor.db.prepare(
    'SELECT id, country_code, status, deleted_at FROM users WHERE id = ? AND country_code = ? AND deleted_at IS NULL ' +
    "AND status = 'active'",
  ).bind(receiverId, country).first());
  if (!receiver || receiver.id !== receiverId || receiver.country_code !== country ||
      receiver.status !== 'active' || receiver.deleted_at !== null) {
    return { error: notFound('user') };
  }
  const [a, b] = [actor.user.id, receiverId].sort();
  const dedupeKey = `${country}:pair:${a}:${b}`;
  return {
    conversationId: `cv_${(await sha256Hex(dedupeKey)).slice(0, 32)}`,
    otherId: receiverId,
    listingId: null,
    create: {
      otherId: receiverId, listingId: null,
      actorRole: 'member', otherRole: 'member', dedupeKey,
    },
  };
}

interface DoStub { fetch: (request: Request) => Promise<Response> }
function doStub(env: Env, kind: 'chat' | 'auction', name: string): DoStub | null {
  const ns = (env as unknown as Record<string, unknown> | null)?.[
    kind === 'chat' ? 'CHAT_DO' : 'AUCTION_DO'] as
    { idFromName?: unknown; get?: unknown } | undefined;
  if (!ns || typeof ns.idFromName !== 'function' || typeof ns.get !== 'function') {
    return null;
  }
  const stub = (ns.get as (id: unknown) => unknown).call(
    ns, (ns.idFromName as (n: string) => unknown).call(ns, name));
  if (!stub || typeof (stub as DoStub).fetch !== 'function') return null;
  return stub as DoStub;
}
async function doFetch(stub: DoStub, request: Request): Promise<Response> {
  const response: unknown = await stub.fetch(request);
  if (!(response instanceof Response)) fail(500, 'internal_error');
  return response as Response;
}

async function chatOp(
  env: Env, actor: Actor, conversationId: string,
  op: Record<string, unknown>,
): Promise<Response> {
  const stub = doStub(env, 'chat',
    doName(actor.user.country_code, 'chat', conversationId));
  if (!stub) return errorJson(503, 'chat_not_configured', 'chat_not_configured');
  return doFetch(stub, new Request('https://do/__op', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-actor-id': actor.user.id,
      'x-country': actor.user.country_code,
      'x-conversation-id': conversationId,
      'x-allowed-hosts': allowedHosts(env).join(','),
    },
    body: JSON.stringify(op),
  }));
}

async function auctionOp(
  env: Env, actor: Actor, listingId: string,
  op: Record<string, unknown>,
): Promise<Response> {
  const stub = doStub(env, 'auction',
    doName(actor.user.country_code, 'auction', listingId));
  if (!stub) return errorJson(503, 'auction_not_configured', 'auction_not_configured');
  return doFetch(stub, new Request('https://do/__op', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-actor-id': actor.user.id,
      'x-country': actor.user.country_code,
      'x-listing-id': listingId,
      'x-allowed-hosts': allowedHosts(env).join(','),
    },
    body: JSON.stringify(op),
  }));
}

const safeDecode = (segment: string): string | null => {
  try { return decodeURIComponent(segment); } catch { return null; }
};
// --- Chat handlers ------------------------------------------------------------
async function handleSend(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/send');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body);
  if (guard) return guard;
  const parsed: unknown = validateSend(body);
  if (!isRow(parsed)) fail(500, 'internal_error');
  if ('error' in parsed) {
    if (!cleanText(parsed.error, 1, 64)) fail(500, 'internal_error');
    return errorJson(400, parsed.error, parsed.error);
  }
  const target = await resolveChatTarget(actor, body);
  if ('error' in target) return target.error;
  return chatOp(env, actor, target.conversationId, {
    op: 'send', send: body, create: target.create,
  });
}

async function handleOpenConversation(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/conversations');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body);
  if (guard) return guard;
  const target = await resolveChatTarget(actor, body);
  if ('error' in target) return target.error;
  const response = await chatOp(env, actor, target.conversationId, {
    op: 'ensure', create: target.create,
  });
  if (response.status >= 400) return response;
  // S11: clients seed the thread header from this response, so carry
  // the peer name/avatar + listing title (same country fence).
  const peer = firstRow(await actor.db.prepare(
    'SELECT display_name, profile_json FROM users WHERE id = ? AND country_code = ?',
  ).bind(target.otherId, actor.user.country_code).first());
  const listing = target.listingId ? firstRow(await actor.db.prepare(
    'SELECT title FROM listings WHERE id = ? AND country_code = ?',
  ).bind(target.listingId, actor.user.country_code).first()) : null;
  return jsonNoStore({
    conversation_id: target.conversationId,
    country_code: actor.user.country_code,
    listing_id: target.listingId,
    listing_title: listing && cleanTextOrNull(listing.title, 500)
      ? listing.title : null,
    other_user_id: target.otherId,
    other_name: peer && cleanTextOrNull(peer.display_name, 500)
      ? peer.display_name : null,
    other_avatar_url: peer ? avatarUrlOf(peer.profile_json) : null,
  });
}

async function handleListConversations(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/conversations');
  if (!isActor(actor)) return actor.error;
  const guard = countryGuard(actor, undefined, url);
  if (guard) return guard;
  const limit = intQuery(url, 'limit', 50, 1, 100, 'limit_invalid', true);
  const archivedRaw = singleParam(url, 'archived', 'archived_invalid');
  if (archivedRaw !== null && archivedRaw !== '0' && archivedRaw !== '1') {
    fail(400, 'archived_invalid');
  }
  const includeArchived = archivedRaw === '1';
  // Deep-link single-conversation lookup (?convo=<id>): a missed-call
  // or offer notification can name a thread that is archived or past
  // the first page of the inbox; without this the clients searched
  // only the loaded list and silently opened nothing. Participant +
  // country fences below still apply, so a foreign id is just empty.
  const convoRaw = singleParam(url, 'convo', 'convo_invalid');
  if (convoRaw !== null && !cleanId(convoRaw)) fail(400, 'convo_invalid');
  const results = rowsOf(await actor.db.prepare(
    'SELECT c.id, c.country_code, c.listing_id, c.last_seq, c.last_message_at, ' +
    'c.safety_warnings_json, p.last_read_seq, p.last_delivered_seq, ' +
    'p.muted_until, p.archived_at, p.pinned_at, ' +
    'o.user_id AS other_id, u.display_name AS other_name, ' +
    'u.profile_json AS other_profile_json, ' +
    'l.title AS listing_title, ' +
    '(SELECT body FROM messages m WHERE m.conversation_id = c.id ' +
    ' AND m.seq = c.last_seq) AS last_body, ' +
    '(SELECT kind FROM messages m WHERE m.conversation_id = c.id ' +
    ' AND m.seq = c.last_seq) AS last_kind, ' +
    '(SELECT sender_id FROM messages m WHERE m.conversation_id = c.id ' +
    ' AND m.seq = c.last_seq) AS last_sender_id ' +
    'FROM conversations c ' +
    'JOIN conversation_participants p ON p.conversation_id = c.id AND p.user_id = ? ' +
    'LEFT JOIN conversation_participants o ON o.conversation_id = c.id AND o.user_id <> ? ' +
    'LEFT JOIN users u ON u.id = o.user_id ' +
    'LEFT JOIN listings l ON l.id = c.listing_id AND l.country_code = c.country_code ' +
    'WHERE c.country_code = ? AND p.left_at IS NULL ' +
    (convoRaw !== null ? 'AND c.id = ? '
      : includeArchived ? '' : 'AND p.archived_at IS NULL ') +
    'ORDER BY (p.pinned_at IS NOT NULL) DESC, c.last_message_at DESC, c.created_at DESC ' +
    'LIMIT ?',
  ).bind(actor.user.id, actor.user.id, actor.user.country_code,
    ...(convoRaw !== null ? [convoRaw] : []), limit).all(), limit);
  const now = Date.now();
  const conversations: Record<string, unknown>[] = [];
  for (const r of results) {
    if (!cleanId(r.id) || r.country_code !== actor.user.country_code ||
        !cleanIdOrNull(r.listing_id) || !cleanSeq(r.last_seq) ||
        !cleanTsOrNull(r.last_message_at) || !cleanSeq(r.last_read_seq) ||
        !cleanSeq(r.last_delivered_seq) || !cleanTsOrNull(r.muted_until) ||
        !cleanTsOrNull(r.archived_at) || !cleanTsOrNull(r.pinned_at) ||
        !cleanIdOrNull(r.other_id) || !cleanTextOrNull(r.other_name, 500) ||
        !cleanTextOrNull(r.listing_title, 500) ||
        !cleanTextOrNull(r.last_body, 4000, true) ||
        !(r.last_kind === null ||
          (typeof r.last_kind === 'string' && MESSAGE_KINDS.includes(r.last_kind))) ||
        !cleanIdOrNull(r.last_sender_id)) continue;
    conversations.push({
      id: r.id,
      country_code: r.country_code,
      listing_id: r.listing_id,
      listing_title: r.listing_title,
      other_user_id: r.other_id,
      other_name: r.other_name,
      other_avatar_url: avatarUrlOf(r.other_profile_json),
      last_seq: r.last_seq,
      last_message_at: r.last_message_at,
      last_message: r.last_seq === 0 ? null : {
        kind: r.last_kind, text: r.last_body, sender_id: r.last_sender_id,
      },
      unread_count: Math.max(0, (r.last_seq as number) - (r.last_read_seq as number)),
      muted: typeof r.muted_until === 'number' && r.muted_until > now,
      muted_until: r.muted_until,
      archived: r.archived_at !== null,
      pinned: r.pinned_at !== null,
      safety_warnings: safetyWarnings(r.safety_warnings_json),
    });
  }
  return jsonNoStore({
    country_code: actor.user.country_code,
    conversations,
  });
}

// Badge summary (batch-realtime 2027-01-01): the web bottom bar, the
// web bell and the mobile tab bar each polled a full list endpoint
// (conversations with last-message subqueries, notifications list +
// a second unread-count request) just to render two badge numbers.
// One authenticated request + ONE SQL statement (three scalar
// subqueries over existing indexes) now carries both counts and any
// currently-ringing incoming call, so a single shared client poller
// replaces three independent pollers: clients poll every 30s
// (post-746 audit; push/WS instant, focus refresh immediate), the
// bell improves 60s -> 30s. Semantics mirror the list endpoints exactly: chat
// unread sums max(0, last_seq - last_read_seq) over non-archived,
// not-left conversations in the ACCOUNT country; notifications count
// read_at IS NULL in the account country. No caching: a revoked or
// banned session fails requireActor on every poll, exactly as the
// list endpoints did.
const BADGE_RING_WINDOW_MS = 45_000; // CALL_RING_TIMEOUT_MS in chat.mjs
async function handleBadgeSummary(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/badge-summary');
  if (!isActor(actor)) return actor.error;
  const guard = countryGuard(actor, undefined, url);
  if (guard) return guard;
  const now = Date.now();
  const uid = actor.user.id;
  const cc = actor.user.country_code;
  const row = firstRow(await actor.db.prepare(
    'SELECT ' +
    '(SELECT COALESCE(SUM(MAX(0, c.last_seq - p.last_read_seq)), 0) ' +
    ' FROM conversation_participants p ' +
    ' JOIN conversations c ON c.id = p.conversation_id ' +
    ' WHERE p.user_id = ? AND c.country_code = ? ' +
    ' AND p.left_at IS NULL AND p.archived_at IS NULL) AS chat_unread, ' +
    '(SELECT COUNT(*) FROM notifications ' +
    ' WHERE user_id = ? AND country_code = ? AND read_at IS NULL) ' +
    'AS notifications_unread, ' +
    "(SELECT json_object('call_id', id, 'conversation_id', conversation_id, " +
    "'caller_id', caller_id, 'kind', kind, 'created_at', created_at) " +
    ' FROM calls WHERE callee_id = ? AND country_code = ? ' +
    " AND state = 'ringing' AND created_at > ? " +
    ' ORDER BY created_at DESC LIMIT 1) AS incoming_json',
  ).bind(uid, cc, uid, cc, uid, cc, now - BADGE_RING_WINDOW_MS).first());
  const count = (v: unknown): number => {
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) {
      fail(500, 'internal_error');
    }
    return v as number;
  };
  let incoming: Record<string, unknown> | null = null;
  if (row && typeof row.incoming_json === 'string') {
    const parsed = parseJsonObject(row.incoming_json, 4096);
    if (isRow(parsed) && cleanId(parsed.call_id) &&
        cleanId(parsed.conversation_id) && cleanId(parsed.caller_id) &&
        (parsed.kind === 'audio' || parsed.kind === 'video') &&
        cleanTs(parsed.created_at)) {
      incoming = {
        call_id: parsed.call_id,
        conversation_id: parsed.conversation_id,
        caller_id: parsed.caller_id,
        kind: parsed.kind,
        created_at: parsed.created_at,
      };
    }
  } else if (row && row.incoming_json !== null) {
    fail(500, 'internal_error');
  }
  return jsonNoStore({
    country_code: cc,
    chat_unread: count(row?.chat_unread),
    notifications_unread: count(row?.notifications_unread),
    incoming_call: incoming,
    server_time: now,
  });
}

async function myParticipant(
  actor: Actor, conversationId: string,
): Promise<{ last_seq: number } | null> {
  if (!cleanId(conversationId)) return null;
  const row = firstRow(await actor.db.prepare(
    'SELECT c.id, c.country_code, c.last_seq FROM conversations c ' +
    'JOIN conversation_participants p ON p.conversation_id = c.id AND p.user_id = ? ' +
    'WHERE c.id = ? AND c.country_code = ? AND p.left_at IS NULL',
  ).bind(actor.user.id, conversationId, actor.user.country_code).first());
  if (!row) return null;
  if (row.id !== conversationId || row.country_code !== actor.user.country_code ||
      !cleanSeq(row.last_seq)) fail(500, 'internal_error');
  return { last_seq: row.last_seq };
}

async function handleDeleteConversation(
  request: Request, env: Env, conversationId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/conversations');
  if (!isActor(actor)) return actor.error;
  const mine = await myParticipant(actor, conversationId);
  if (!mine) return notFound('conversation');
  // Delete-for-me: clear history up to the current tail + archive. The
  // other side keeps their copy; a new message un-archives (engine).
  expectChanges(await actor.db.prepare(
    'UPDATE conversation_participants SET cleared_before_seq = ?, archived_at = ? ' +
    'WHERE conversation_id = ? AND user_id = ?',
  ).bind(mine.last_seq, Date.now(), conversationId, actor.user.id).run(), [1]);
  return jsonNoStore({ deleted: true, conversation_id: conversationId });
}

async function handleConversationState(
  request: Request, env: Env, conversationId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/conversations');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body);
  if (guard) return guard;
  const mine = await myParticipant(actor, conversationId);
  if (!mine) return notFound('conversation');
  const now = Date.now();
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const field of ['muted', 'archived', 'pinned']) {
    if (field in body && typeof body[field] !== 'boolean') {
      return errorJson(400, 'state_invalid', 'state_invalid');
    }
  }
  if ('muted_until' in body) {
    if (body.muted !== true || !cleanTs(body.muted_until) ||
        body.muted_until <= now || body.muted_until > now + 365 * 86400_000) {
      return errorJson(400, 'muted_until_invalid', 'muted_until_invalid');
    }
  }
  if ('muted' in body || 'muted_until' in body) {
    const until = body.muted === true
      ? (typeof body.muted_until === 'number' ? body.muted_until : now + 8 * 3600_000)
      : null;
    sets.push('muted_until = ?'); values.push(until);
  }
  if ('archived' in body) {
    sets.push('archived_at = ?'); values.push(body.archived === true ? now : null);
  }
  if ('pinned' in body) {
    sets.push('pinned_at = ?'); values.push(body.pinned === true ? now : null);
  }
  const hasReceipts = 'read_seq' in body || 'delivered_seq' in body;
  if (hasReceipts &&
      (('read_seq' in body && !cleanSeq(body.read_seq)) ||
       ('delivered_seq' in body && !cleanSeq(body.delivered_seq)))) {
    return errorJson(400, 'seq_invalid', 'seq_invalid');
  }
  if (sets.length === 0 && !hasReceipts) {
    return errorJson(400, 'state_invalid', 'state_invalid');
  }
  if (sets.length) {
    expectChanges(await actor.db.prepare(
      `UPDATE conversation_participants SET ${sets.join(', ')} ` +
      'WHERE conversation_id = ? AND user_id = ?',
    ).bind(...values, conversationId, actor.user.id).run(), [1]);
  }
  if (hasReceipts) {
    return chatOp(env, actor, conversationId, {
      op: 'receipts',
      ...('delivered_seq' in body ? { delivered_seq: body.delivered_seq } : {}),
      ...('read_seq' in body ? { read_seq: body.read_seq } : {}),
    });
  }
  return jsonNoStore({ updated: true, conversation_id: conversationId });
}

async function handleSearchConversation(
  request: Request, env: Env, url: URL, conversationId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/conversations');
  if (!isActor(actor)) return actor.error;
  const guard = countryGuard(actor, undefined, url);
  if (guard) return guard;
  const mine = await myParticipant(actor, conversationId);
  if (!mine) return notFound('conversation');
  const rawQ = singleParam(url, 'q', 'query_invalid');
  if (rawQ === null || rawQ.length > 200 || CONTROL_OR_BIDI_RE.test(rawQ)) {
    return errorJson(400, 'query_invalid', 'query_invalid');
  }
  const q = normalizeArabic(rawQ).trim();
  if (!q) return errorJson(400, 'query_required', 'query_required');
  // Batched scan: Arabic-normalized matching happens in JS, so a plain
  // SQL LIKE would miss normalized variants. Scan newest-first in
  // 200-row batches until 50 hits or a 4,000-row ceiling (was: only the
  // newest 200 messages were searchable at all). truncated=true tells
  // the client older history exists beyond the ceiling.
  const hits: Record<string, unknown>[] = [];
  let scanned = 0;
  let truncated = false;
  let beforeSeq: number | null = null;
  for (let batch = 0; batch < 20 && hits.length < 50; batch += 1) {
    const results = rowsOf(await actor.db.prepare(
      'SELECT * FROM messages WHERE conversation_id = ? AND country_code = ? ' +
      'AND deleted_for_all_at IS NULL AND body <> \'\' ' +
      (beforeSeq === null ? '' : 'AND seq < ? ') +
      'AND NOT EXISTS (SELECT 1 FROM message_hidden h ' +
      'WHERE h.message_id = messages.id AND h.user_id = ?) ' +
      'ORDER BY seq DESC LIMIT 200',
    ).bind(...(beforeSeq === null
      ? [conversationId, actor.user.country_code, actor.user.id]
      : [conversationId, actor.user.country_code, beforeSeq, actor.user.id]),
    ).all(), 200);
    if (results.length === 0) break;
    scanned += results.length;
    for (const r of results) {
      if (messageRowOk(r, actor.user.country_code) &&
          r.conversation_id === conversationId &&
          normalizeArabic(r.body as string).includes(q)) {
        hits.push(messageView(r as unknown as MessageRow));
        if (hits.length >= 50) break;
      }
    }
    const last = results[results.length - 1];
    beforeSeq = typeof last?.seq === 'number' && Number.isFinite(last.seq)
      ? last.seq : null;
    if (results.length < 200 || beforeSeq === null) break;
    if (batch === 19 && hits.length < 50) truncated = true;
  }
  return jsonNoStore({
    conversation_id: conversationId, query: q, messages: hits,
    scanned, truncated,
  });
}

// Global chat search (2026-12-29): same normalized matching and
// ceilings as per-conversation search, across every conversation
// the actor still participates in (country-isolated, left/hidden/
// deleted excluded; mute only silences notifications, so muted
// conversations stay searchable like per-conversation search).
// Bounded pagination: limit 1..50 hits (default 50), newest-first
// batches of 200, 4,000 scanned max per page. next_cursor
// ({before_at, before_id}) resumes strictly older than the last
// examined row, so pages never repeat or skip examined rows;
// truncated=true exactly when next_cursor is present. The GET
// read rate class in index.ts plus the scan ceiling bound abuse.
async function handleSearchAllConversations(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message',
    '/api/chat/search');
  if (!isActor(actor)) return actor.error;
  const guard = countryGuard(actor, undefined, url);
  if (guard) return guard;
  const rawQ = singleParam(url, 'q', 'query_invalid');
  if (rawQ === null || rawQ.length > 200 ||
      CONTROL_OR_BIDI_RE.test(rawQ)) {
    return errorJson(400, 'query_invalid', 'query_invalid');
  }
  const q = normalizeArabic(rawQ).trim();
  if (!q) return errorJson(400, 'query_required', 'query_required');
  const limit = intQuery(url, 'limit', 50, 1, 50, 'limit_invalid', true);
  const rawBeforeAt = singleParam(url, 'before_at', 'cursor_invalid');
  const rawBeforeId = singleParam(url, 'before_id', 'cursor_invalid');
  if ((rawBeforeAt === null) !== (rawBeforeId === null)) {
    return errorJson(400, 'cursor_invalid', 'cursor_invalid');
  }
  let beforeAt: number | null = null;
  let beforeId: string | null = null;
  if (rawBeforeAt !== null && rawBeforeId !== null) {
    if (!/^[0-9]{1,13}$/.test(foldDigits(rawBeforeAt)) ||
        !cleanId(rawBeforeId)) {
      return errorJson(400, 'cursor_invalid', 'cursor_invalid');
    }
    beforeAt = Number(foldDigits(rawBeforeAt));
    beforeId = rawBeforeId;
    if (!Number.isSafeInteger(beforeAt) || beforeAt < 0) {
      return errorJson(400, 'cursor_invalid', 'cursor_invalid');
    }
  }
  const hits: Record<string, unknown>[] = [];
  let scanned = 0;
  let truncated = false;
  let lastAt: number | null = null;
  let lastId: string | null = null;
  for (let batch = 0; batch < 20 && hits.length < limit; batch += 1) {
    const cursor = beforeAt === null ? '' :
      'AND (messages.created_at < ? OR ' +
      '(messages.created_at = ? AND messages.id < ?)) ';
    const binds: unknown[] = [actor.user.id, actor.user.id,
      actor.user.id, actor.user.country_code, actor.user.id];
    if (beforeAt !== null) binds.push(beforeAt, beforeAt, beforeId);
    const results = rowsOf(await actor.db.prepare(
      'SELECT messages.*, ' +
      '(SELECT o.user_id FROM conversation_participants o ' +
      'WHERE o.conversation_id = messages.conversation_id ' +
      'AND o.user_id <> ? ORDER BY o.joined_at ASC LIMIT 1) ' +
      'AS other_id, ' +
      '(SELECT u.display_name FROM conversation_participants o ' +
      'JOIN users u ON u.id = o.user_id ' +
      'WHERE o.conversation_id = messages.conversation_id ' +
      'AND o.user_id <> ? ORDER BY o.joined_at ASC LIMIT 1) ' +
      'AS other_name FROM messages ' +
      'JOIN conversation_participants cp ' +
      'ON cp.conversation_id = messages.conversation_id ' +
      'AND cp.user_id = ? AND cp.left_at IS NULL ' +
      'WHERE messages.country_code = ? ' +
      'AND messages.deleted_for_all_at IS NULL ' +
      "AND messages.body <> '' " +
      'AND NOT EXISTS (SELECT 1 FROM message_hidden h ' +
      'WHERE h.message_id = messages.id AND h.user_id = ?) ' +
      cursor +
      'ORDER BY messages.created_at DESC, messages.id DESC ' +
      'LIMIT 200',
    ).bind(...binds).all(), 200);
    if (results.length === 0) break;
    let examined = 0;
    for (const r of results) {
      examined += 1;
      scanned += 1;
      if (typeof r.created_at === 'number' &&
          Number.isFinite(r.created_at) && typeof r.id === 'string') {
        lastAt = r.created_at;
        lastId = r.id;
      }
      if (messageRowOk(r, actor.user.country_code) &&
          normalizeArabic(r.body as string).includes(q)) {
        hits.push({
          ...messageView(r as unknown as MessageRow),
          other_id: cleanIdOrNull(r.other_id) ? r.other_id : null,
          other_name: cleanTextOrNull(r.other_name, 500)
            ? r.other_name : null,
        });
        if (hits.length >= limit) break;
      }
    }
    beforeAt = lastAt;
    beforeId = lastId;
    if (hits.length >= limit) {
      // More may exist when rows were left unexamined in this batch
      // or the batch was full; the cursor resumes after lastAt.
      truncated = examined < results.length || results.length >= 200;
      break;
    }
    if (results.length < 200 || beforeAt === null ||
        beforeId === null) break;
    if (batch === 19) truncated = true;
  }
  return jsonNoStore({ query: q, messages: hits, scanned,
    truncated,
    next_cursor: truncated && lastAt !== null && lastId !== null
      ? { before_at: lastAt, before_id: lastId } : null });
}

/** Report insert tolerant of pre-0019 DBs (no severity/sla columns):
 *  full shape first, legacy shape only on a missing-column error. */
async function insertReportRow(
  db: D1Database, values: {
    country: string; reporterId: string; targetType: string;
    targetId: string; reason: string; details: string;
    severity: string; slaDueAt: number; now: number;
    contextJson?: string | null;
  },
): Promise<number | null> {
  try {
    const inserted: unknown = await db.prepare(
      'INSERT OR IGNORE INTO reports (id, country_code, reporter_id, target_type, ' +
      'target_id, reason, details, status, severity, sla_due_at, created_at, ' +
      'updated_at, context_snapshot_json) ' +
      "VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)",
    ).bind(crypto.randomUUID(), values.country, values.reporterId,
      values.targetType, values.targetId, values.reason, values.details,
      values.severity, values.slaDueAt, values.now, values.now,
      values.contextJson ?? null).run();
    return metaChanges(inserted);
  } catch (err) {
    if (/no such column|has no column/i.test(String(err))) {
      try {
        const inserted: unknown = await db.prepare(
          'INSERT OR IGNORE INTO reports (id, country_code, reporter_id, target_type, ' +
          'target_id, reason, details, status, severity, sla_due_at, created_at, updated_at) ' +
          "VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)",
        ).bind(crypto.randomUUID(), values.country, values.reporterId,
          values.targetType, values.targetId, values.reason, values.details,
          values.severity, values.slaDueAt, values.now, values.now).run();
        return metaChanges(inserted);
      } catch (err2) {
        if (!/no such column|has no column/i.test(String(err2))) throw err2;
      }
    } else throw err;
    if (!/no such column|has no column/i.test(String(err))) throw err;
    const inserted: unknown = await db.prepare(
      'INSERT OR IGNORE INTO reports (id, country_code, reporter_id, target_type, ' +
      "target_id, reason, details, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)",
    ).bind(crypto.randomUUID(), values.country, values.reporterId,
      values.targetType, values.targetId, values.reason, values.details,
      values.now).run();
    return metaChanges(inserted);
  }
}

async function handleGuardian(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/guardian/check');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body || !cleanText(body.text, 1, 4000, true)) {
    return errorJson(400, 'text_required', 'text_required');
  }
  const guard = countrySwitchError(actor, body);
  if (guard) return guard;
  if ('prior_message_count' in body &&
      !cleanInt(body.prior_message_count, 0, 1000000)) {
    return errorJson(400, 'prior_message_count_invalid', 'prior_message_count_invalid');
  }
  const prior = typeof body.prior_message_count === 'number'
    ? body.prior_message_count : 0;
  const verdict: unknown = guardianCheck(body.text);
  let block: unknown = checkChatBlock(body.text, allowedHosts(env));
  const warnings: unknown = detectSafetyWarnings(body.text, prior);
  if (!isRow(verdict) || !isRow(block) || !Array.isArray(warnings)) {
    fail(500, 'internal_error');
  }
  // S08: a valid approved-appeal allowlist for this exact text
  // (unified strip+trim hash, legacy forms included) means the
  // send will NOT be blocked, so the pre-check must not report
  // blocked either. Peek only: checking never consumes the
  // bounded allowance -- the actual send/edit/forward/room
  // write spends it atomically. The advisory guardian risk
  // verdict above is a separate law and stays as computed.
  if ((block as Record<string, unknown>).blocked === true) {
    const allowlistId = await allowlistPeekForText(
      actor.db, actor.user.country_code, actor.user.id,
      body.text as string, Date.now());
    if (allowlistId !== null) {
      block = {
        ...(block as Record<string, unknown>),
        blocked: false, codes: [], reasons: { ar: '', en: '' },
        allowlisted: true,
      };
    }
  }
  return jsonNoStore({
    ...verdict,
    block,
    safety_warnings: warnings,
  });
}

async function handleSafetyAppeal(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/safety/appeal');
  if (!isActor(actor)) return actor.error;
  const body = await readBodyOptional(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body);
  if (guard) return guard;
  // The appeal must name the block event it disputes: by id
  // (block_event_id / event_id), by exact-text hash (text_hash), or
  // by the draft text itself ({text, receiver_id} -- what both
  // clients send), whose SHA-256 must match the event's stored hash.
  // A bare appeal with none of these keeps the legacy latest-event
  // behaviour only when it is unambiguous (exactly one appealable
  // event); otherwise it is a 400, never a guess at the wrong event.
  const eventId = optionalIdField(body, 'block_event_id', 'block_event_invalid')
    ?? optionalIdField(body, 'event_id', 'block_event_invalid');
  if ('note' in body && body.note !== null && !cleanText(body.note, 0, 500, true)) {
    return errorJson(400, 'note_invalid', 'note_invalid');
  }
  // Candidate hashes under the unified strip+trim
  // normalization plus legacy forms (chat-engine
  // allowlistTextHashes): the draft text the client sends may
  // carry padding/control characters the stored block-event
  // hash no longer (or did not yet) include.
  let textHashes: string[] | null = null;
  if (body.text_hash !== undefined && body.text_hash !== null) {
    if (typeof body.text_hash !== 'string' ||
        !/^[0-9a-f]{64}$/.test(body.text_hash)) {
      return errorJson(400, 'text_hash_invalid', 'text_hash_invalid');
    }
    textHashes = [body.text_hash];
  }
  if (body.text !== undefined && body.text !== null) {
    if (!cleanText(body.text, 1, 8000, true)) {
      return errorJson(400, 'text_invalid', 'text_invalid');
    }
    const candidates = await allowlistTextHashes(body.text);
    const providedHash = textHashes?.[0];
    if (providedHash !== undefined && !candidates.includes(providedHash)) {
      return errorJson(400, 'text_hash_mismatch', 'text_hash_mismatch');
    }
    textHashes = candidates;
  }
  const receiverId = optionalIdField(body, 'receiver_id', 'receiver_invalid');
  const country = actor.user.country_code;
  let event: Record<string, unknown> | null = null;
  if (eventId !== null) {
    event = firstRow(await actor.db.prepare(
      'SELECT id, appeal_status, sender_id, country_code, text_hash, receiver_id ' +
      'FROM chat_block_events WHERE id = ? AND sender_id = ? AND country_code = ?',
    ).bind(eventId, actor.user.id, country).first());
    if (event && textHashes !== null &&
        !textHashes.includes(String(event.text_hash))) {
      return notFound('block_event');
    }
  } else if (textHashes !== null) {
    event = firstRow(await actor.db.prepare(
      'SELECT id, appeal_status, sender_id, country_code, text_hash, receiver_id ' +
      'FROM chat_block_events WHERE sender_id = ? AND country_code = ? ' +
      `AND text_hash IN (${textHashes.map(() => '?').join(', ')}) ` +
      'AND (? IS NULL OR receiver_id = ?) ' +
      'ORDER BY created_at DESC LIMIT 1',
    ).bind(actor.user.id, country, ...textHashes,
      receiverId, receiverId).first());
  } else {
    const { results } = await actor.db.prepare(
      "SELECT id, appeal_status, sender_id, country_code, text_hash, receiver_id " +
      "FROM chat_block_events WHERE sender_id = ? AND country_code = ? " +
      "AND appeal_status IN ('none', 'rejected') ORDER BY created_at DESC LIMIT 2",
    ).bind(actor.user.id, country).all();
    const rows = Array.isArray(results) ? results : [];
    if (rows.length > 1) {
      return errorJson(400, 'block_event_required', 'block_event_required');
    }
    event = firstRow(rows[0]);
  }
  if (!event || !cleanId(event.id) ||
      (eventId !== null && event.id !== eventId) ||
      event.sender_id !== actor.user.id ||
      event.country_code !== country ||
      !['none', 'pending', 'approved', 'rejected'].includes(String(event.appeal_status))) {
    return notFound('block_event');
  }
  if (event.appeal_status === 'pending') {
    return jsonNoStore({ appeal_status: 'pending', block_event_id: event.id, already: true });
  }
  if (event.appeal_status === 'approved') {
    return jsonNoStore({ appeal_status: 'approved', block_event_id: event.id, already: true });
  }
  expectChanges(await actor.db.prepare(
    "UPDATE chat_block_events SET appeal_status = 'pending', appeal_note = ?, " +
    'appealed_at = ? WHERE id = ? AND sender_id = ? AND country_code = ?',
  ).bind(
    typeof body.note === 'string' ? body.note : null,
    Date.now(), event.id, actor.user.id, country,
  ).run(), [1]);
  return jsonNoStore({ appeal_status: 'pending', block_event_id: event.id });
}

async function handlePrivacy(
  request: Request, env: Env, method: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/privacy');
  if (!isActor(actor)) return actor.error;
  // Legacy FastAPI shape {last_seen, online, read_receipts, typing}
  // is what web ChatPage + mobile ChatScreen read/write; the Workers
  // names stay additive. last_seen partners <-> contacts; online /
  // typing persist in migration 0035 columns (defaults true, the
  // legacy DEFAULT_PRIVACY values, when a row predates them).
  const shape = (row: Record<string, unknown>): Record<string, unknown> => {
    const vis = String(row.presence_visibility);
    return {
      presence_visibility: vis,
      read_receipts_enabled: row.read_receipts_enabled === 1,
      last_seen: vis === 'contacts' ? 'partners' : vis,
      online: row.online_visible !== 0,
      read_receipts: row.read_receipts_enabled === 1,
      typing: row.typing_visible !== 0,
    };
  };
  const load = async (): Promise<Record<string, unknown> | null> => {
    // Pre-0035 databases lack online/typing columns: fall back to the
    // legacy defaults instead of 500ing the whole privacy surface.
    let row: Record<string, unknown> | null;
    try {
      row = firstRow(await actor.db.prepare(
        'SELECT id, country_code, presence_visibility, ' +
        'read_receipts_enabled, online_visible, typing_visible ' +
        'FROM users WHERE id = ?',
      ).bind(actor.user.id).first());
    } catch {
      row = firstRow(await actor.db.prepare(
        'SELECT id, country_code, presence_visibility, ' +
        'read_receipts_enabled FROM users WHERE id = ?',
      ).bind(actor.user.id).first());
      if (row) { row.online_visible = 1; row.typing_visible = 1; }
    }
    if (!row || row.id !== actor.user.id ||
        row.country_code !== actor.user.country_code ||
        !['everyone', 'contacts', 'nobody'].includes(String(row.presence_visibility)) ||
        (row.read_receipts_enabled !== 0 && row.read_receipts_enabled !== 1) ||
        (row.online_visible !== 0 && row.online_visible !== 1) ||
        (row.typing_visible !== 0 && row.typing_visible !== 1)) return null;
    return row;
  };
  if (method === 'GET') {
    const row = await load();
    if (!row) fail(500, 'internal_error');
    return jsonNoStore(shape(row as Record<string, unknown>));
  }
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body);
  if (guard) return guard;
  // Accept both spellings; conflicting duplicates are refused, never
  // silently resolved (same rule as aliasValue elsewhere).
  let visibility = body.presence_visibility;
  if (body.last_seen !== undefined) {
    if (!['everyone', 'partners', 'nobody'].includes(String(body.last_seen))) {
      return errorJson(400, 'last_seen_invalid', 'last_seen_invalid');
    }
    const mapped = body.last_seen === 'partners' ? 'contacts' : body.last_seen;
    if (visibility !== undefined && visibility !== mapped) {
      return errorJson(400, 'privacy_conflict', 'privacy_conflict');
    }
    visibility = mapped;
  }
  if (visibility !== undefined &&
      !['everyone', 'contacts', 'nobody'].includes(String(visibility))) {
    return errorJson(400, 'presence_visibility_invalid', 'presence_visibility_invalid');
  }
  let receipts = body.read_receipts_enabled;
  if (body.read_receipts !== undefined) {
    if (typeof body.read_receipts !== 'boolean') {
      return errorJson(400, 'read_receipts_invalid', 'read_receipts_invalid');
    }
    if (receipts !== undefined && receipts !== body.read_receipts) {
      return errorJson(400, 'privacy_conflict', 'privacy_conflict');
    }
    receipts = body.read_receipts;
  }
  if (receipts !== undefined && typeof receipts !== 'boolean') {
    return errorJson(400, 'read_receipts_invalid', 'read_receipts_invalid');
  }
  for (const key of ['online', 'typing'] as const) {
    if (key in body && typeof body[key] !== 'boolean') {
      return errorJson(400, `${key}_invalid`, `${key}_invalid`);
    }
  }
  if (visibility === undefined && receipts === undefined &&
      !('online' in body) && !('typing' in body)) {
    return errorJson(400, 'privacy_invalid', 'privacy_invalid');
  }
  const current = await load();
  if (!current) fail(500, 'internal_error');
  const cur = current as Record<string, unknown>;
  try {
    expectChanges(await actor.db.prepare(
      'UPDATE users SET presence_visibility = ?, read_receipts_enabled = ?, ' +
      'online_visible = ?, typing_visible = ?, updated_at = ? ' +
      'WHERE id = ? AND country_code = ?',
    ).bind(
      visibility ?? cur.presence_visibility,
      receipts === undefined ? cur.read_receipts_enabled : (receipts === true ? 1 : 0),
      body.online === undefined ? cur.online_visible : (body.online === true ? 1 : 0),
      body.typing === undefined ? cur.typing_visible : (body.typing === true ? 1 : 0),
      Date.now(), actor.user.id, actor.user.country_code,
    ).run(), [1]);
  } catch (e) {
    // Pre-0035 DB: online/typing cannot persist yet -- refuse those
    // two honestly, still serve visibility/receipts writes.
    if ('online' in body || 'typing' in body) {
      return errorJson(503, 'privacy_migration_pending', 'privacy_migration_pending');
    }
    expectChanges(await actor.db.prepare(
      'UPDATE users SET presence_visibility = ?, read_receipts_enabled = ?, ' +
      'updated_at = ? WHERE id = ? AND country_code = ?',
    ).bind(
      visibility ?? cur.presence_visibility,
      receipts === undefined ? cur.read_receipts_enabled : (receipts === true ? 1 : 0),
      Date.now(), actor.user.id, actor.user.country_code,
    ).run(), [1]);
    void e;
  }
  const updated = await load();
  if (!updated) fail(500, 'internal_error');
  return jsonNoStore(shape(updated as Record<string, unknown>));
}

async function handlePresence(
  request: Request, env: Env, userId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/presence');
  if (!isActor(actor)) return actor.error;
  if (!cleanId(userId)) return notFound('user');
  let target: Record<string, unknown> | null = null;
  try {
    target = firstRow(await actor.db.prepare(
      'SELECT id, country_code, presence_visibility, last_seen_at, ' +
      'online_visible FROM users WHERE id = ? AND deleted_at IS NULL',
    ).bind(userId).first());
  } catch {
    // Pre-0035 DB: no online_visible column yet.
    target = firstRow(await actor.db.prepare(
      'SELECT id, country_code, presence_visibility, last_seen_at ' +
      'FROM users WHERE id = ? AND deleted_at IS NULL',
    ).bind(userId).first());
    if (target) target.online_visible = 1;
  }
  // A user from another market is not visible here at all.
  if (!target || target.id !== userId ||
      target.country_code !== actor.user.country_code ||
      !['everyone', 'contacts', 'nobody'].includes(String(target.presence_visibility)) ||
      !cleanTsOrNull(target.last_seen_at)) {
    return notFound('user');
  }
  const presence = firstRow(await actor.db.prepare(
    'SELECT user_id, country_code, online_until, last_seen_at FROM user_presence WHERE user_id = ?',
  ).bind(userId).first());
  const presenceOk = presence !== null && presence.user_id === userId &&
    presence.country_code === actor.user.country_code &&
    cleanTs(presence.online_until) && cleanTsOrNull(presence.last_seen_at);
  const contact = firstRow(await actor.db.prepare(
    'SELECT 1 AS x FROM conversation_participants p1 ' +
    'JOIN conversation_participants p2 ON p2.conversation_id = p1.conversation_id ' +
    'JOIN conversations c ON c.id = p1.conversation_id AND c.country_code = ? ' +
    'WHERE p1.user_id = ? AND p2.user_id = ? LIMIT 1',
  ).bind(actor.user.country_code, actor.user.id, userId).first());
  const now = Date.now();
  // Post-772 audit: a block either way hides presence completely,
  // exactly like online_visible=0 (send/call already refuse).
  const pairBlocked = userId !== actor.user.id
    && (await actor.db.prepare(
      'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
      '((blocker_id = ? AND blocked_id = ?) OR ' +
      '(blocker_id = ? AND blocked_id = ?)) LIMIT 1',
    ).bind(actor.user.country_code, actor.user.id, userId,
      userId, actor.user.id).first()) != null;
  // S11: online_visible=0 hides online + last-seen from everyone else.
  const onlineHidden = (target.online_visible === 0 || pairBlocked)
    && userId !== actor.user.id;
  const view: unknown = presenceView({
    visibility: onlineHidden ? 'nobody'
      : target.presence_visibility as string,
    isContact: contact !== null && contact.x === 1,
    online: !onlineHidden && presenceOk
      && (presence.online_until as number) > now,
    lastSeenAt: (presenceOk ? presence.last_seen_at : target.last_seen_at) as number | null,
  }, userId === actor.user.id);
  if (!isRow(view)) fail(500, 'internal_error');
  // Backend get_presence reports last_seen (ISO) alongside online;
  // native last_seen_at (ms) stays. Visibility already gated by
  // presenceView, so a hidden view reports null, never a timestamp.
  const lastSeen = view.visible === true &&
      typeof view.last_seen_at === 'number'
    ? new Date(view.last_seen_at).toISOString() : null;
  return jsonNoStore({ user_id: userId, ...view, last_seen: lastSeen });
}

async function handlePresenceHeartbeat(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/presence');
  if (!isActor(actor)) return actor.error;
  const now = Date.now();
  // Throttled writes (quota audit 2027-01-02): heartbeats land
  // every ~25s but the online window is 60s, so rewriting both
  // rows each beat paid 2 row writes (+ indexes) for no fresher
  // state. Write only when the stored window is inside 30s of
  // expiry / last_seen is 30s stale; 0 changes is success here
  // (actor existence was already proven by requireActor).
  const results: unknown = await actor.db.batch([
    actor.db.prepare(
      'INSERT INTO user_presence (user_id, country_code, online_until, last_seen_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET ' +
      'country_code = excluded.country_code, online_until = excluded.online_until, ' +
      'last_seen_at = excluded.last_seen_at, updated_at = excluded.updated_at ' +
      'WHERE user_presence.online_until <= excluded.online_until - 30000',
    ).bind(actor.user.id, actor.user.country_code, now + 60_000, now, now),
    actor.db.prepare(
      'UPDATE users SET last_seen_at = ? WHERE id = ? AND country_code = ? ' +
      'AND (last_seen_at IS NULL OR last_seen_at <= ? - 30000)',
    ).bind(now, actor.user.id, actor.user.country_code, now),
  ]);
  if (!Array.isArray(results) || results.length !== 2) fail(500, 'internal_error');
  expectChanges(results[0], [0, 1]);
  expectChanges(results[1], [0, 1]);
  return jsonNoStore({ online: true, online_until: now + 60_000 });
}

async function messageConversation(
  actor: Actor, messageId: string,
): Promise<{ conversation_id: string } | null> {
  if (!cleanId(messageId)) return null;
  const row = firstRow(await actor.db.prepare(
    'SELECT m.id, m.conversation_id, m.country_code, m.sender_id FROM messages m ' +
    'JOIN conversation_participants p ON p.conversation_id = m.conversation_id ' +
    'AND p.user_id = ? AND p.left_at IS NULL ' +
    'WHERE m.id = ? AND m.country_code = ?',
  ).bind(actor.user.id, messageId, actor.user.country_code).first());
  if (!row) return null;
  if (row.id !== messageId || row.country_code !== actor.user.country_code ||
      !cleanId(row.conversation_id) || !cleanId(row.sender_id)) {
    fail(500, 'internal_error');
  }
  return { conversation_id: row.conversation_id };
}

async function handleMessageAction(
  request: Request, env: Env, method: string,
  messageId: string, action: string | null,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/messages');
  if (!isActor(actor)) return actor.error;
  const found = await messageConversation(actor, messageId);
  if (!found) return notFound('message');
  const conversationId = found.conversation_id;

  if (action === 'delete-for-me') {
    expectChanges(await actor.db.prepare(
      'INSERT OR IGNORE INTO message_hidden (message_id, user_id, country_code, created_at) ' +
      'VALUES (?, ?, ?, ?)',
    ).bind(messageId, actor.user.id, actor.user.country_code, Date.now()).run(), [0, 1]);
    return jsonNoStore({ deleted_for_me: true, message_id: messageId });
  }
  if (action === 'star') {
    const body = await readBodyOptional(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const guard = countrySwitchError(actor, body);
    if (guard) return guard;
    if ('starred' in body && typeof body.starred !== 'boolean') {
      return errorJson(400, 'starred_invalid', 'starred_invalid');
    }
    const existing = firstRow(await actor.db.prepare(
      'SELECT 1 AS x FROM message_stars WHERE message_id = ? AND user_id = ? AND country_code = ?',
    ).bind(messageId, actor.user.id, actor.user.country_code).first());
    const starred = typeof body.starred === 'boolean'
      ? body.starred : !(existing !== null && existing.x === 1);
    if (starred) {
      expectChanges(await actor.db.prepare(
        'INSERT OR IGNORE INTO message_stars (message_id, user_id, country_code, created_at) ' +
        'VALUES (?, ?, ?, ?)',
      ).bind(messageId, actor.user.id, actor.user.country_code, Date.now()).run(), [0, 1]);
    } else {
      expectChanges(await actor.db.prepare(
        'DELETE FROM message_stars WHERE message_id = ? AND user_id = ? AND country_code = ?',
      ).bind(messageId, actor.user.id, actor.user.country_code).run(), [0, 1]);
    }
    return jsonNoStore({ message_id: messageId, starred });
  }
  if (action === 'pin') {
    // Message pin (group B client togglePinned): per-conversation,
    // shared by participants, cap 5 newest-first. Participant + country
    // already enforced by messageConversation above; a foreign-country
    // or non-participant message is an indistinguishable 404. Hardened
    // to the same standard as star: optional body absent = toggle, but
    // malformed body / non-boolean pinned / foreign country alias is a
    // 400, garbage rows and write results fail closed (never fake
    // success on meta.changes garbage).
    const body = await readBodyOptional(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const guard = countrySwitchError(actor, body);
    if (guard) return guard;
    if ('pinned' in body && typeof body.pinned !== 'boolean') {
      return errorJson(400, 'pinned_invalid', 'pinned_invalid');
    }
    const existing = firstRow(await actor.db.prepare(
      'SELECT 1 AS x FROM message_pins WHERE message_id = ? AND conversation_id = ? ' +
      'AND country_code = ?',
    ).bind(messageId, conversationId, actor.user.country_code).first());
    if (existing && existing.x !== 1) fail(500, 'internal_error');
    const pinned = typeof body.pinned === 'boolean' ? body.pinned : existing === null;
    if (pinned && existing === null) {
      const msg = firstRow(await actor.db.prepare(
        'SELECT id, conversation_id, country_code, deleted_for_all_at FROM messages ' +
        'WHERE id = ? AND country_code = ?',
      ).bind(messageId, actor.user.country_code).first());
      if (!msg || msg.id !== messageId ||
          msg.conversation_id !== conversationId ||
          msg.country_code !== actor.user.country_code ||
          !cleanTsOrNull(msg.deleted_for_all_at)) {
        return notFound('message');
      }
      if (msg.deleted_for_all_at !== null) return notFound('message');
      // Atomic cap: insert only while under 5 live pins in this
      // conversation. Count only pins whose message still exists for
      // everyone -- the same join pinnedMessageIds and the pinned
      // list use. Pins on deleted-for-all messages are invisible in
      // both clients and their ids never surface there to unpin, so
      // counting them filled the cap forever with an empty pin list.
      // changes 0 = cap reached (409); garbage/other counts fail closed.
      const inserted: unknown = await actor.db.prepare(
        'INSERT OR IGNORE INTO message_pins ' +
        '(message_id, conversation_id, country_code, pinned_by, created_at) ' +
        'SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM message_pins p ' +
        'JOIN messages m ON m.id = p.message_id ' +
        'AND m.country_code = p.country_code ' +
        'WHERE p.conversation_id = ? AND p.country_code = ? ' +
        'AND m.deleted_for_all_at IS NULL) < 5',
      ).bind(messageId, conversationId, actor.user.country_code,
        actor.user.id, Date.now(), conversationId, actor.user.country_code).run();
      const changes = metaChanges(inserted);
      if (changes === 0) {
        return errorJson(409, 'pin_limit', 'pin_limit');
      }
      if (changes !== 1) fail(500, 'internal_error');
    } else if (!pinned) {
      expectChanges(await actor.db.prepare(
        'DELETE FROM message_pins WHERE message_id = ? AND conversation_id = ? ' +
        'AND country_code = ?',
      ).bind(messageId, conversationId, actor.user.country_code).run(), [0, 1]);
    }
    const ids = await pinnedMessageIds(actor, conversationId);
    return jsonNoStore({
      message_id: messageId, conversation_id: conversationId, pinned,
      pinned_message_ids: ids,
    });
  }
  if (action === 'report') {
    const body = await readBodyOptional(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const guard = countrySwitchError(actor, body);
    if (guard) return guard;
    if ('details' in body && body.details !== null &&
        !cleanText(body.details, 0, 1000, true)) {
      return errorJson(400, 'details_invalid', 'details_invalid');
    }
    const normalized = normalizeReportReason(
      body.reason, typeof body.details === 'string' ? body.details.trim() : '');
    if (!normalized) return errorJson(400, 'reason_invalid', 'reason_invalid');
    // Participant-only: a non-participant gets the same 404 as a
    // missing message, so message existence never leaks.
    const msg = firstRow(await actor.db.prepare(
      'SELECT m.id, m.sender_id, m.country_code FROM messages m ' +
      'JOIN conversation_participants cp ' +
      'ON cp.conversation_id = m.conversation_id AND cp.user_id = ? ' +
      'WHERE m.id = ? AND m.country_code = ?',
    ).bind(actor.user.id, messageId, actor.user.country_code).first());
    if (!msg || msg.id !== messageId ||
        msg.country_code !== actor.user.country_code || !cleanId(msg.sender_id)) {
      return notFound('message');
    }
    if (msg.sender_id === actor.user.id) {
      return errorJson(400, 'cannot_report_own_message', 'cannot_report_own_message');
    }
    const now = Date.now();
    const severity = reportSeverityFor(normalized.reason);
    const contextJson = await captureReportContext(
      actor.db, actor.user.country_code, actor.user.id,
      'message', messageId, '', now);
    const changes = await insertReportRow(actor.db, {
      country: actor.user.country_code, reporterId: actor.user.id,
      targetType: 'message', targetId: messageId,
      reason: normalized.reason, details: normalized.details, severity,
      slaDueAt: now + reportSlaMs(severity), now, contextJson,
    });
    if (changes !== 0 && changes !== 1) fail(500, 'internal_error');
    let row: Record<string, unknown> | null = null;
    try {
      row = firstRow(await actor.db.prepare(
        'SELECT id, reason, status, severity, sla_due_at, ' +
        'context_snapshot_json FROM reports ' +
        "WHERE reporter_id = ? AND target_type = 'message' AND target_id = ?",
      ).bind(actor.user.id, messageId).first());
    } catch { row = null; }
    if (!row) {
      row = firstRow(await actor.db.prepare(
        'SELECT id, reason, status FROM reports ' +
        "WHERE reporter_id = ? AND target_type = 'message' AND target_id = ?",
      ).bind(actor.user.id, messageId).first());
    }
    if (!row || !cleanId(row.id)) fail(500, 'internal_error');
    return jsonNoStore({
      reported: true, message_id: messageId, report_id: row.id,
      reason: row.reason, status: row.status, severity: row.severity ?? severity,
      sla_due_at: typeof row.sla_due_at === 'number'
        ? new Date(row.sla_due_at).toISOString() : null,
      deduplicated: changes === 0,
      context_snapshot: parseReportContext(row.context_snapshot_json),
    });
  }
  if (action === 'react') {
    const body = await readBody(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const guard = countrySwitchError(actor, body);
    if (guard) return guard;
    const verdict: unknown = validateReaction(body.emoji ?? null);
    if (!isRow(verdict)) fail(500, 'internal_error');
    if ('error' in verdict) {
      return errorJson(400, 'reaction_invalid', 'reaction_invalid');
    }
    return chatOp(env, actor, conversationId, {
      op: 'react', message_id: messageId, emoji: verdict.value ?? null,
    });
  }
  if (method === 'PATCH' && action === null) {
    const body = await readBody(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const guard = countrySwitchError(actor, body);
    if (guard) return guard;
    const text = aliasValue(body, ['text', 'body'], 'text_conflict');
    if (!cleanText(text, 1, 4000, true)) {
      return errorJson(400, 'text_required', 'text_required');
    }
    return chatOp(env, actor, conversationId, {
      op: 'edit', message_id: messageId, text,
    });
  }
  if (method === 'DELETE' && action === null) {
    return chatOp(env, actor, conversationId, {
      op: 'delete_for_all', message_id: messageId,
    });
  }
  return methodNotAllowed(['PATCH', 'DELETE', 'POST']);
}

async function pinnedMessageIds(
  actor: Actor, conversationId: string,
): Promise<string[]> {
  const results = rowsOf(await actor.db.prepare(
    'SELECT p.message_id AS message_id, p.conversation_id AS conversation_id, ' +
    'p.country_code AS country_code FROM message_pins p ' +
    'JOIN messages m ON m.id = p.message_id AND m.country_code = p.country_code ' +
    'WHERE p.conversation_id = ? AND p.country_code = ? ' +
    'AND m.deleted_for_all_at IS NULL ORDER BY p.created_at DESC, p.message_id DESC LIMIT 5',
  ).bind(conversationId, actor.user.country_code).all(), 5);
  return results
    .filter((r) => cleanId(r.message_id) &&
      r.conversation_id === conversationId &&
      r.country_code === actor.user.country_code)
    .map((r) => r.message_id as string);
}

async function handlePinnedMessages(
  request: Request, env: Env, url: URL, conversationId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/conversations');
  if (!isActor(actor)) return actor.error;
  const guard = countryGuard(actor, undefined, url);
  if (guard) return guard;
  const mine = await myParticipant(actor, conversationId);
  if (!mine) return notFound('conversation');
  const results = rowsOf(await actor.db.prepare(
    'SELECT m.* FROM message_pins p JOIN messages m ON m.id = p.message_id ' +
    'WHERE p.conversation_id = ? AND p.country_code = ? AND m.country_code = ? ' +
    'AND m.deleted_for_all_at IS NULL ' +
    'AND NOT EXISTS (SELECT 1 FROM message_hidden h ' +
    'WHERE h.message_id = m.id AND h.user_id = ?) ' +
    'ORDER BY p.created_at DESC, p.message_id DESC LIMIT 5',
  ).bind(conversationId, actor.user.country_code, actor.user.country_code,
    actor.user.id).all(), 5);
  const valid = results.filter((r) =>
    messageRowOk(r, actor.user.country_code) &&
    r.conversation_id === conversationId && r.deleted_for_all_at === null);
  return jsonNoStore({
    conversation_id: conversationId,
    pinned_message_ids: valid.map((r) => r.id),
    messages: await messageViewsWithMedia(actor, env, valid),
  });
}

async function handleStarred(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/starred');
  if (!isActor(actor)) return actor.error;
  const results = rowsOf(await actor.db.prepare(
    'SELECT m.* FROM message_stars s JOIN messages m ON m.id = s.message_id ' +
    'WHERE s.user_id = ? AND s.country_code = ? AND m.country_code = ? ' +
    'AND m.deleted_for_all_at IS NULL ORDER BY s.created_at DESC LIMIT 100',
  ).bind(actor.user.id, actor.user.country_code, actor.user.country_code).all(), 100);
  return jsonNoStore({
    messages: await messageViewsWithMedia(actor, env, results
      .filter((r) => messageRowOk(r, actor.user.country_code))),
  });
}

// GET /api/blocks: my blocked list (privacy panel). Country-scoped,
// own rows only; display name/avatar of the blocked user, nothing else.
async function handleBlocksList(
  request: Request, env: Env,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/blocks');
  if (!isActor(actor)) return actor.error;
  const rows = rowsOf(await actor.db.prepare(
    'SELECT b.blocked_id AS user_id, b.created_at, u.display_name, ' +
    'u.profile_json FROM blocks b JOIN users u ON u.id = b.blocked_id ' +
    'WHERE b.blocker_id = ? AND b.country_code = ? ' +
    'AND u.country_code = ? ORDER BY b.created_at DESC LIMIT 200',
  ).bind(actor.user.id, actor.user.country_code,
    actor.user.country_code).all(), 200);
  const items = rows
    .filter((r) => cleanId(r.user_id))
    .map((r) => {
      let avatar: string | null = null;
      try {
        const profile: unknown = JSON.parse(
          typeof r.profile_json === 'string' ? r.profile_json : '{}');
        if (isRow(profile) && cleanText(profile.avatar_url, 1, 2048)) {
          avatar = profile.avatar_url;
        }
      } catch { avatar = null; }
      return {
        user_id: r.user_id, id: r.user_id, blocked_id: r.user_id,
        name: cleanText(r.display_name, 1, 120) ? r.display_name : null,
        display_name: cleanText(r.display_name, 1, 120)
          ? r.display_name : null,
        avatar_url: avatar,
        created_at: cleanTsOrNull(r.created_at) ? r.created_at : null,
      };
    });
  return jsonNoStore({ items, blocked: items });
}

async function handleBlocks(
  request: Request, env: Env, method: string, targetId: string,
  action: string | null,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/blocks');
  if (!isActor(actor)) return actor.error;
  if (!cleanId(targetId)) return notFound('user');
  if (targetId === actor.user.id) {
    return errorJson(400, 'cannot_block_self', 'cannot_block_self');
  }
  const target = firstRow(await actor.db.prepare(
    'SELECT id, country_code, deleted_at FROM users WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(targetId, actor.user.country_code).first());
  if (!target || target.id !== targetId ||
      target.country_code !== actor.user.country_code || target.deleted_at !== null) {
    return notFound('user');
  }
  if (action === 'status') {
    const rows = rowsOf(await actor.db.prepare(
      'SELECT blocker_id, blocked_id, country_code FROM blocks WHERE country_code = ? AND ' +
      '((blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?))',
    ).bind(
      actor.user.country_code, actor.user.id, targetId, targetId, actor.user.id,
    ).all(), 10);
    const valid = rows.filter((r) => r.country_code === actor.user.country_code &&
      ((r.blocker_id === actor.user.id && r.blocked_id === targetId) ||
       (r.blocker_id === targetId && r.blocked_id === actor.user.id)));
    return jsonNoStore({
      user_id: targetId,
      blocked_by_me: valid.some((r) => r.blocker_id === actor.user.id),
      blocked_me: valid.some((r) => r.blocker_id === targetId),
    });
  }
  if (method === 'POST') {
    const body = await readBodyOptional(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const guard = countrySwitchError(actor, body);
    if (guard) return guard;
    if ('reason' in body && body.reason !== null &&
        !cleanText(body.reason, 0, 200, true)) {
      return errorJson(400, 'reason_invalid', 'reason_invalid');
    }
    expectChanges(await actor.db.prepare(
      'INSERT INTO blocks (blocker_id, blocked_id, country_code, reason, created_at) ' +
      'VALUES (?, ?, ?, ?, ?) ON CONFLICT(blocker_id, blocked_id) DO UPDATE SET ' +
      'reason = excluded.reason',
    ).bind(
      actor.user.id, targetId, actor.user.country_code,
      typeof body.reason === 'string' ? body.reason : null,
      Date.now(),
    ).run(), [1]);
    return jsonNoStore({ blocked: true, user_id: targetId });
  }
  if (method !== 'DELETE') return methodNotAllowed(['GET', 'POST', 'DELETE']);
  expectChanges(await actor.db.prepare(
    'DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ? AND country_code = ?',
  ).bind(actor.user.id, targetId, actor.user.country_code).run(), [0, 1]);
  return jsonNoStore({ blocked: false, user_id: targetId });
}

async function handleLocationShare(
  request: Request, env: Env, method: string, shareId: string | null,
  action: string | null,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/location-share');
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;

  if (method === 'POST' && shareId === null) {
    const body = await readBody(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const guard = countrySwitchError(actor, body);
    if (guard) return guard;
    if ('kind' in body && body.kind !== 'location') {
      return errorJson(400, 'kind_invalid', 'kind_invalid');
    }
    if ('live' in body && typeof body.live !== 'boolean') {
      return errorJson(400, 'live_invalid', 'live_invalid');
    }
    if ('duration_ms' in body && !cleanInt(body.duration_ms, 1, 86400_000)) {
      return errorJson(400, 'duration_invalid', 'duration_invalid');
    }
    const clientMsgId = aliasValue(
      body, ['client_msg_id', 'client_message_id'], 'client_msg_id_conflict');
    const sendBody = { ...body, kind: 'location', client_msg_id: clientMsgId };
    const parsed: unknown = validateSend(sendBody);
    if (!isRow(parsed)) fail(500, 'internal_error');
    if ('error' in parsed) {
      if (!cleanText(parsed.error, 1, 64)) fail(500, 'internal_error');
      return errorJson(400, parsed.error, parsed.error);
    }
    const target = await resolveChatTarget(actor, body);
    if ('error' in target) return target.error;
    return chatOp(env, actor, target.conversationId, {
      op: 'share_location', send: sendBody, create: target.create,
      live: body.live === true,
      ...(typeof body.duration_ms === 'number'
        ? { duration_ms: body.duration_ms } : {}),
    });
  }
  if (method === 'GET' && shareId === null) {
    const results = rowsOf(await actor.db.prepare(
      'SELECT s.* FROM location_shares s ' +
      'JOIN conversation_participants p ON p.conversation_id = s.conversation_id ' +
      'AND p.user_id = ? WHERE s.country_code = ? AND s.stopped_at IS NULL ' +
      'AND s.expires_at > ? ORDER BY s.created_at DESC LIMIT 50',
    ).bind(actor.user.id, country, Date.now()).all(), 50);
    return jsonNoStore({
      shares: results.filter((r) => shareRowOk(r, country)).map(shareView),
    });
  }
  if (!shareId) return methodNotAllowed(['GET', 'POST', 'PATCH']);
  if (!cleanId(shareId)) return notFound('location_share');
  if (method !== 'GET' && method !== 'POST' && method !== 'PATCH') {
    return methodNotAllowed(['GET', 'POST', 'PATCH']);
  }
  const share = firstRow(await actor.db.prepare(
    'SELECT s.*, p.user_id AS participant FROM location_shares s ' +
    'LEFT JOIN conversation_participants p ON p.conversation_id = s.conversation_id ' +
    'AND p.user_id = ? WHERE s.id = ? AND s.country_code = ?',
  ).bind(actor.user.id, shareId, country).first());
  if (!share || share.id !== shareId || !shareRowOk(share, country) ||
      share.participant !== actor.user.id) {
    return notFound('location_share');
  }
  if (method === 'GET') return jsonNoStore({ share: shareView(share) });
  const body = await readBodyOptional(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body);
  if (guard) return guard;
  const hasLat = 'lat' in body;
  const hasLng = 'lng' in body;
  if ((hasLat && !(typeof body.lat === 'number' && Number.isFinite(body.lat) &&
        body.lat >= -90 && body.lat <= 90)) ||
      (hasLng && !(typeof body.lng === 'number' && Number.isFinite(body.lng) &&
        body.lng >= -180 && body.lng <= 180))) {
    return errorJson(400, 'location_invalid', 'location_invalid');
  }
  if (!hasLat && !hasLng && action !== 'stop') {
    return errorJson(400, 'location_invalid', 'location_invalid');
  }
  return chatOp(env, actor, share.conversation_id as string, {
    op: 'update_location_share', share_id: shareId,
    ...(hasLat ? { lat: body.lat } : {}),
    ...(hasLng ? { lng: body.lng } : {}),
    ...(action === 'stop' ? { stop: true } : {}),
  });
}

async function handleAgreementSummary(
  request: Request, env: Env, url: URL, method: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/agreement-summary');
  if (!isActor(actor)) return actor.error;
  const guard = countryGuard(actor, undefined, url);
  if (guard) return guard;
  const body = method === 'POST' ? await readBodyOptional(request) : {};
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const bodyGuard = countrySwitchError(actor, body);
  if (bodyGuard) return bodyGuard;
  const queryId = singleParam(url, 'conversation_id', 'conversation_invalid');
  const bodyId = optionalIdField(body, 'conversation_id', 'conversation_invalid');
  if (queryId !== null && !cleanId(queryId)) {
    return errorJson(400, 'conversation_invalid', 'conversation_invalid');
  }
  if (queryId !== null && bodyId !== null && queryId !== bodyId) {
    return errorJson(400, 'conversation_conflict', 'conversation_conflict');
  }
  const conversationId = bodyId ?? queryId;
  if (!conversationId) return errorJson(400, 'conversation_required', 'conversation_required');
  const mine = await myParticipant(actor, conversationId);
  if (!mine) return notFound('conversation');
  if (method === 'POST') {
    expectChanges(await actor.db.prepare(
      'INSERT INTO audit_log (id, country_code, actor_id, actor_kind, action, ' +
      'target_type, target_id, details_json, created_at) ' +
      "VALUES (?, ?, ?, 'user', 'agreement_confirm', 'conversation', ?, '{}', ?)",
    ).bind(crypto.randomUUID(), actor.user.country_code, actor.user.id, conversationId, Date.now()).run(), [1]);
  }
  const results = rowsOf(await actor.db.prepare(
    'SELECT body, sender_id, seq, country_code FROM messages WHERE conversation_id = ? ' +
    "AND country_code = ? AND kind = 'text' AND deleted_for_all_at IS NULL " +
    'ORDER BY seq DESC LIMIT 100',
  ).bind(conversationId, actor.user.country_code).all(), 100);
  const chronological = results
    .filter((r) => r.country_code === actor.user.country_code &&
      cleanText(r.body, 0, 4000, true) && cleanId(r.sender_id) && cleanSeq(r.seq))
    .reverse();
  let price: number | null = null;
  let place: string | null = null;
  let timeHint: string | null = null;
  for (const m of chronological) {
    const text = m.body as string;
    const priceMatch = /(\d[\d,]{2,})/.exec(text.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)));
    if (priceMatch?.[1]) {
      const digits = priceMatch[1].replaceAll(',', '');
      // A 100-digit "price" became Infinity (JSON null) before; only a
      // sane bounded amount is a price hint.
      if (digits.length <= 13) {
        const value = Number(digits);
        if (Number.isSafeInteger(value) && value <= MAX_MONEY) price = value;
      }
    }
    if (/(مترو|مول|كوبري|محطه|محطة|ميدان|جامع|مسجد|كنيسه|موقف|station|mall)/.test(normalizeArabic(text))) {
      place = text.slice(0, 120);
    }
    if (/(بكره|بكرة|النهارده|النهاردة|اليوم|غدا|غدًا|الساعه|الساعة|\d{1,2}\s*:\s*\d{2})/.test(text)) {
      timeHint = text.slice(0, 120);
    }
  }
  const confirms = rowsOf(await actor.db.prepare(
    "SELECT DISTINCT actor_id, country_code FROM audit_log WHERE action = 'agreement_confirm' " +
    'AND target_id = ? AND country_code = ? LIMIT 100',
  ).bind(conversationId, actor.user.country_code).all(), 100)
    .filter((c) => c.country_code === actor.user.country_code && cleanId(c.actor_id));
  const confirmedBy = [...new Set(confirms.map((c) => c.actor_id as string))];
  return jsonNoStore({
    conversation_id: conversationId,
    last_price_mentioned: price,
    place_hints: place ? [place] : [],
    time_hints: timeHint ? [timeHint] : [],
    basis: 'extracted_from_your_messages',
    is_contract: false,
    confirmed_by: confirmedBy,
    confirmed_by_me: confirmedBy.includes(actor.user.id),
  });
}

async function handleInboxIntents(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/inbox/intents');
  if (!isActor(actor)) return actor.error;
  const results = rowsOf(await actor.db.prepare(
    'SELECT c.id AS conversation_id, c.country_code, c.listing_id, c.last_message_at, ' +
    'o.user_id AS other_id, ' +
    '(SELECT body FROM messages m WHERE m.conversation_id = c.id ' +
    ' AND m.sender_id <> ? AND m.kind = \'text\' ORDER BY m.seq DESC LIMIT 1) AS last_incoming, ' +
    '(c.last_seq - p.last_read_seq) AS unread_count ' +
    'FROM conversations c ' +
    'JOIN conversation_participants p ON p.conversation_id = c.id AND p.user_id = ? ' +
    'LEFT JOIN conversation_participants o ON o.conversation_id = c.id AND o.user_id <> ? ' +
    'WHERE c.country_code = ? ORDER BY c.last_message_at DESC LIMIT 100',
  ).bind(actor.user.id, actor.user.id, actor.user.id, actor.user.country_code).all(), 100);
  const classify = (text: string): string => {
    const t = normalizeArabic(text);
    if (/(اقابل|نتقابل|اجي|اشوفها|اشوفه|معاينه|معاينة|meet|come|see it)/.test(t)) return 'ready_to_meet';
    if (/(سعر|بكام|كام|اخر|خصم|price|how much|discount)/.test(t)) return 'price';
    if (/(موجود|متاح|لسه|available|still)/.test(t)) return 'availability';
    if (text.includes('؟') || text.includes('?')) return 'question';
    return 'other';
  };
  const rank: Record<string, number> = {
    ready_to_meet: 0, price: 1, availability: 2, question: 3, other: 4,
  };
  const items = results
    .filter((r) => r.country_code === actor.user.country_code &&
      cleanId(r.conversation_id) && cleanIdOrNull(r.listing_id) &&
      cleanTsOrNull(r.last_message_at) && cleanIdOrNull(r.other_id) &&
      cleanTextOrNull(r.last_incoming, 4000, true) &&
      cleanInt(r.unread_count, -MAX_SEQ, MAX_SEQ))
    .map((r) => ({
      conversation_id: r.conversation_id,
      listing_id: r.listing_id,
      other_user_id: r.other_id,
      intent: classify((r.last_incoming as string | null) ?? ''),
      last_incoming: r.last_incoming,
      unread_count: Math.max(0, r.unread_count as number),
      last_message_at: r.last_message_at,
    })).sort((a, b) => (rank[a.intent] ?? 9) - (rank[b.intent] ?? 9));
  return jsonNoStore({
    country_code: actor.user.country_code,
    classification: 'keyword_based',
    items,
  });
}

// --- Auction handlers -----------------------------------------------------------
async function publicAuction(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<{ auction: AuctionRow; db: D1Database; country: string } | { error: Response }> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved;
  if (!cleanId(listingId)) return { error: notFound('auction') };
  const db = dbFor(env, resolved.country);
  if (!db) return { error: dbNotConfigured() };
  const row = firstRow(await db.prepare(
    'SELECT * FROM auctions WHERE listing_id = ? AND country_code = ?',
  ).bind(listingId, resolved.country).first());
  if (!row || !auctionRowOk(row, resolved.country) || row.listing_id !== listingId) {
    return { error: notFound('auction') };
  }
  const swept: unknown = await sweepAuction(
    db, row as unknown as AuctionRow, Date.now());
  if (!isRow(swept) || !auctionRowOk(swept, resolved.country) ||
      swept.id !== row.id || swept.listing_id !== listingId) {
    fail(500, 'internal_error');
  }
  return {
    auction: swept as unknown as AuctionRow, db, country: resolved.country,
  };
}

async function handleAuctionsActive(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const db = dbFor(env, resolved.country);
  if (!db) return dbNotConfigured();
  const now = Date.now();
  const limit = intQuery(url, 'limit', 50, 1, 100, 'limit_invalid', true);
  // Post-737 web audit: offset paging (auctions past the first
  // page were unreachable from the web list).
  const offset = intQuery(url, 'offset', 0, 0, 100000, 'offset_invalid', true);
  // Deep-link single-auction lookup (?listing_id=<id>): the
  // openBidFor tap names one auction that may sit past the first
  // page; clients fetch its card directly instead of silently
  // opening nothing. Country fence below still applies.
  const listingRaw = singleParam(url, 'listing_id', 'listing_id_invalid');
  if (listingRaw !== null && !cleanId(listingRaw)) {
    fail(400, 'listing_id_invalid');
  }
  const results = rowsOf(await db.prepare(
    'SELECT a.*, l.title AS listing_title, l.slug AS listing_slug, ' +
    'l.price_minor AS listing_price_minor, city.name_ar AS city_name, ' +
    '(SELECT m.r2_key FROM media_assets m WHERE m.listing_id = l.id ' +
    "AND m.country_code = l.country_code AND m.kind = 'image' " +
    "AND m.status = 'ready' AND m.deleted_at IS NULL " +
    'ORDER BY m.sort_order ASC, m.created_at ASC LIMIT 1) AS image_key ' +
    'FROM auctions a JOIN listings l ON l.id = a.listing_id ' +
    'AND l.country_code = a.country_code ' +
    'LEFT JOIN locations city ON city.id = l.city_id ' +
    'AND city.country_code = l.country_code ' +
    "WHERE a.country_code = ? AND a.status IN ('live', 'scheduled') " +
    "AND a.ends_at > ? AND l.deleted_at IS NULL AND l.status = 'active' " +
    (listingRaw !== null ? 'AND a.listing_id = ? ' : '') +
    'ORDER BY a.ends_at ASC, a.id ASC LIMIT ? OFFSET ?',
  ).bind(resolved.country, now,
    ...(listingRaw !== null ? [listingRaw] : []), limit, offset).all(), limit);
  const items = results
    .filter((r) => auctionRowOk(r, resolved.country) &&
      cleanTextOrNull(r.listing_title, 500))
    .map((r) => {
      const state = auctionView(r as unknown as AuctionRow, now);
      const imageUrl = typeof r.image_key === 'string'
        ? mediaPublicUrl(env as unknown as Record<string, unknown>,
          r.image_key, resolved.country)
        : null;
      const currentMinor = typeof state.current_price_minor === 'number'
        ? state.current_price_minor
        : (state.start_price_minor as number);
      return {
        // Card contract: id is the LISTING id (detail/bid routes key
        // on it); the auction row id rides as auction_id.
        listing_id: r.listing_id,
        auction_id: r.id,
        title: r.listing_title,
        slug: typeof r.listing_slug === 'string' ? r.listing_slug : null,
        city: typeof r.city_name === 'string' ? r.city_name : null,
        images: imageUrl ? [imageUrl] : [],
        price: minorToMajor(currentMinor, state.currency_code),
        currency_code: state.currency_code,
        currency: state.currency_code,
        country_code: resolved.country,
        bid_count: state.bid_count,
        status: state.status,
        ends_at: state.ends_at,
        auction_end_at: state.auction_end_at,
        auction_state: state,
        ...state,
        id: r.listing_id,
      };
    });
  return json({
    country_code: resolved.country,
    items,
    auctions: items,
  }, 200, {
    'cache-control': resolved.explicit
      ? 'public, max-age=15, s-maxage=15, stale-while-revalidate=60, stale-if-error=600' : 'private, max-age=15',
    'x-country-code': resolved.country,
  });
}

/** auctionView + masked winner name + seller reputation counts. */
async function auctionStateView(
  db: D1Database, auction: AuctionRow, now: number,
): Promise<Record<string, unknown>> {
  const view = auctionView(auction, now);
  try {
    if (auction.current_winner_id) {
      const winner = firstRow(await db.prepare(
        'SELECT display_name FROM users WHERE id = ? AND country_code = ?',
      ).bind(auction.current_winner_id, auction.country_code).first());
      view.winner_masked_name = maskedBidderName(
        winner?.display_name ?? null);
    }
    const rep = rowsOf(await db.prepare(
      'SELECT action, COUNT(*) AS n FROM audit_log WHERE actor_id = ? ' +
      "AND country_code = ? AND action LIKE 'auction_reputation.%' " +
      'GROUP BY action',
    ).bind(auction.seller_id, auction.country_code).all(), 10);
    const count = (action: string): number => {
      const row = rep.find((r) => r.action === action);
      return row && cleanInt(row.n, 0, 1000000) ? row.n : 0;
    };
    view.seller_reputation = {
      completed: count('auction_reputation.completed'),
      no_show: count('auction_reputation.seller_no_show'),
    };
  } catch { /* view stays canonical without enrichment */ }
  return view;
}

async function handleAuctionRead(
  request: Request, env: Env, url: URL, listingId: string, what: string,
): Promise<Response> {
  const found = await publicAuction(request, env, url, listingId);
  if ('error' in found) return found.error;
  const { auction, db, country } = found;
  const now = Date.now();
  if (what === 'state') {
    return jsonNoStore({ auction: await auctionStateView(db, auction, now) });
  }
  if (what === 'bids') {
    const results = rowsOf(await db.prepare(
      'SELECT b.id, b.auction_id, b.seq, b.amount_minor, b.kind, ' +
      'b.created_at, b.country_code, u.display_name AS bidder_name, ' +
      'u.phone_verified_at, u.email_verified_at FROM bids b ' +
      'JOIN users u ON u.id = b.bidder_id ' +
      'WHERE b.auction_id = ? AND b.country_code = ? ' +
      'ORDER BY b.seq DESC LIMIT 100',
    ).bind(auction.id, country).all(), 100);
    return jsonNoStore({
      listing_id: listingId, country_code: country,
      auction: await auctionStateView(db, auction, now),
      bids: results
        .filter((r) => cleanId(r.id) && r.auction_id === auction.id &&
          r.country_code === country && cleanSeq(r.seq) &&
          cleanInt(r.amount_minor, 0, MAX_MONEY) &&
          (r.kind === 'bid' || r.kind === 'buy_now') && cleanTs(r.created_at))
        .map((r) => ({
          id: r.id, seq: r.seq,
          amount_minor: r.amount_minor,
          amount: minorToMajor(r.amount_minor as number, country),
          // Masked label only: the raw bidder id never leaves.
          bidder_name: maskedBidderName(r.bidder_name),
          verified: cleanTs(r.phone_verified_at)
            || cleanTs(r.email_verified_at),
          kind: r.kind, created_at: r.created_at,
        })),
    });
  }
  // room
  const afterSeq = intQuery(url, 'after_seq', 0, 0, MAX_SEQ, 'after_seq_invalid');
  const messages = rowsOf(await db.prepare(
    'SELECT id, auction_id, seq, sender_id, client_msg_id, body, created_at, country_code ' +
    'FROM auction_room_messages WHERE auction_id = ? AND country_code = ? ' +
    'AND seq > ? ORDER BY seq ASC LIMIT 100',
  ).bind(auction.id, country, afterSeq).all(), 100);
  const presence = firstRow(await db.prepare(
    'SELECT COUNT(*) AS n FROM auction_room_presence ' +
    'WHERE auction_id = ? AND country_code = ? AND last_seen_at > ?',
  ).bind(auction.id, country, now - 30_000).first());
  if (!presence || !cleanInt(presence.n, 0, 1000000000)) {
    fail(500, 'internal_error');
  }
  return jsonNoStore({
    listing_id: listingId, country_code: country,
    auction: auctionView(auction, now),
    messages: messages
      .filter((r) => cleanId(r.id) && r.auction_id === auction.id &&
        r.country_code === country && cleanSeq(r.seq) && cleanId(r.sender_id) &&
        cleanId(r.client_msg_id) && cleanText(r.body, 0, 4000, true) &&
        cleanTs(r.created_at))
      .map((r) => ({
        id: r.id, seq: r.seq, sender_id: r.sender_id,
        client_msg_id: r.client_msg_id, body: r.body, created_at: r.created_at,
      })),
    online_count: presence.n,
  });
}

async function handleCreateAuction(
  request: Request, env: Env, listingId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'bids', '/api/auctions');
  if (!isActor(actor)) return actor.error;
  if (!cleanId(listingId)) return notFound('listing');
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body);
  if (guard) return guard;
  const listing = firstRow(await actor.db.prepare(
    'SELECT id, seller_id, currency_code, status, expires_at, country_code, deleted_at FROM listings ' +
    'WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(listingId, actor.user.country_code).first());
  if (!listing || listing.id !== listingId ||
      listing.country_code !== actor.user.country_code ||
      !cleanId(listing.seller_id) || !cleanText(listing.status, 1, 32) ||
      listing.deleted_at !== null || !cleanTsOrNull(listing.expires_at) ||
      typeof listing.currency_code !== 'string' ||
      !CURRENCY_RE.test(listing.currency_code)) {
    return notFound('listing');
  }
  if (listing.seller_id !== actor.user.id) {
    return errorJson(403, 'not_listing_seller', 'not_listing_seller');
  }
  // Sample listings never get an auction (no bidding on a demo).
  if (await isDemoListing(actor.db, actor.user.country_code, listingId)) {
    return errorJson(403, DEMO_LISTING_CODE, DEMO_LISTING_CODE);
  }
  // Active listings go live; pending_review listings get a scheduled
  // auction that sweepAuction activates on approval (window shifts,
  // so moderation never eats the duration). Anything else is refused.
  if (!['active', 'pending_review'].includes(listing.status as string) ||
      (listing.expires_at !== null &&
       (listing.expires_at as number) <= Date.now())) {
    return errorJson(409, 'listing_not_active', 'listing_not_active');
  }
  const existing = firstRow(await actor.db.prepare(
    'SELECT * FROM auctions WHERE listing_id = ? AND country_code = ?',
  ).bind(listingId, actor.user.country_code).first());
  if (existing) {
    if (!auctionRowOk(existing, actor.user.country_code) ||
        existing.listing_id !== listingId) fail(500, 'internal_error');
    return errorJson(409, 'auction_exists', 'auction_exists', {
      auction: auctionView(existing as unknown as AuctionRow, Date.now()),
    });
  }
  const now = Date.now();
  const parsed = parseAuctionTerms(
    { ...body, auction: body }, {}, now, null,
    actor.user.country_code);
  if (!parsed || 'error' in parsed) {
    return errorJson(400, 'auction_terms_invalid', 'auction_terms_invalid');
  }
  const { start_price_minor: start, min_increment_minor: increment,
    buy_now_price_minor: buyNowPrice, reserve_price_minor: reserve,
    starts_at: startsAt, ends_at: endsAt } = parsed.terms;
  const id = crypto.randomUUID();
  const batchResult: unknown = await actor.db.batch([
    actor.db.prepare(
      'INSERT INTO auctions (id, listing_id, country_code, seller_id, ' +
      'start_price_minor, min_increment_minor, buy_now_price_minor, ' +
      'reserve_price_minor, currency_code, status, starts_at, ends_at, ' +
      'created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      id, listingId, actor.user.country_code, actor.user.id, start, increment,
      buyNowPrice, reserve, listing.currency_code,
      listing.status === 'active' && startsAt <= now ? 'live' : 'scheduled', startsAt, endsAt, now, now,
    ),
    actor.db.prepare(
      "UPDATE listings SET price_type = 'auction', updated_at = ? WHERE id = ? AND country_code = ?",
    ).bind(now, listingId, actor.user.country_code),
  ]);
  if (!Array.isArray(batchResult) || batchResult.length !== 2) {
    fail(500, 'internal_error');
  }
  expectChanges(batchResult[0], [1]);
  expectChanges(batchResult[1], [1]);
  const row = firstRow(await actor.db.prepare(
    'SELECT * FROM auctions WHERE id = ? AND country_code = ?',
  ).bind(id, actor.user.country_code).first());
  if (!row || row.id !== id || row.listing_id !== listingId ||
      !auctionRowOk(row, actor.user.country_code)) {
    fail(500, 'internal_error');
  }
  return jsonNoStore(
    { auction: auctionView(row as unknown as AuctionRow, now) }, 201);
}

// --- Auction lifecycle: cancel / relist / report / outcome -------------------
// Cancel is seller-only and only before the first bid (after bids the
// auction must run or be reported; cancelling under bidders is the
// classic shill exit). Relist clones the archived listing + media
// links into a fresh pending_review listing with its own auction row
// in one batch, so the archived auction and its bid history stay
// intact. Report lands in the shared moderation queue. Outcome
// records completed/no-show reputation in audit_log (no money).
// Best-effort lifecycle notices (cancel/relist/report) through the
// Phase 6 notifyUser (inbox + push, prefs/mutes/quiet hours),
// mirroring the Python _auction_notify paths. A notice failure
// never fails the lifecycle write that already landed.
async function notifyAuctionLifecycle(
  env: Env, db: D1Database, country: string, kind: string,
  userIds: string[], listingId: string, dedupePrefix: string,
): Promise<void> {
  try {
    const { notifyUser } = await import('./phase6-notifications.ts');
    const seen = new Set<string>();
    for (const userId of userIds) {
      if (!cleanId(userId) || seen.has(userId)) continue;
      seen.add(userId);
      if (seen.size > 200) break;
      await notifyUser(env, db, {
        userId, country, kind, category: 'transactional',
        params: { listing_id: listingId },
        deepLink: `/listing/${listingId}`,
        dedupeKey: `${dedupePrefix}:${userId}`,
      });
    }
  } catch { /* best-effort; main write already landed */ }
}

async function auctionAudienceIds(
  db: D1Database, country: string, listingId: string,
  auctionId: string | null, excludeId: string,
): Promise<string[]> {
  const ids: string[] = [];
  try {
    const favs = rowsOf(await db.prepare(
      'SELECT user_id FROM favorites WHERE listing_id = ? ' +
      'AND country_code = ? AND user_id != ? LIMIT 200',
    ).bind(listingId, country, excludeId).all(), 200);
    for (const r of favs) {
      if (typeof r.user_id === 'string') ids.push(r.user_id);
    }
    if (auctionId) {
      const bidders = rowsOf(await db.prepare(
        'SELECT DISTINCT bidder_id FROM bids WHERE auction_id = ? ' +
        'AND country_code = ? AND bidder_id != ? LIMIT 200',
      ).bind(auctionId, country, excludeId).all(), 200);
      for (const r of bidders) {
        if (typeof r.bidder_id === 'string') ids.push(r.bidder_id);
      }
    }
  } catch { /* audience is best-effort */ }
  return ids;
}

async function handleAuctionLifecycle(
  request: Request, env: Env, listingId: string, action: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'bids', '/api/auctions');
  if (!isActor(actor)) return actor.error;
  if (!cleanId(listingId)) return notFound('auction');
  const body = await readBodyOptional(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body);
  if (guard) return guard;
  const country = actor.user.country_code;
  const now = Date.now();
  const found = firstRow(await actor.db.prepare(
    'SELECT * FROM auctions WHERE listing_id = ? AND country_code = ?',
  ).bind(listingId, country).first());
  if (!found || !auctionRowOk(found, country)
      || found.listing_id !== listingId) return notFound('auction');
  const auction = await sweepAuction(
    actor.db, found as unknown as AuctionRow, now);
  const isSeller = auction.seller_id === actor.user.id;

  if (action === 'cancel') {
    if (!isSeller) return errorJson(403, 'not_listing_seller', 'not_listing_seller');
    if (!['live', 'scheduled'].includes(auction.status)) {
      return errorJson(409, 'auction_not_cancellable', 'auction_not_cancellable',
        { auction: auctionView(auction, now) });
    }
    if (auction.bid_count > 0) {
      return errorJson(409, 'auction_has_bids', 'auction_has_bids',
        { auction: auctionView(auction, now) });
    }
    const batch: unknown = await actor.db.batch([
      actor.db.prepare(
        "UPDATE auctions SET status = 'cancelled', updated_at = ? " +
        "WHERE id = ? AND country_code = ? AND bid_count = 0 " +
        "AND status IN ('live', 'scheduled')",
      ).bind(now, auction.id, country),
      // Guarded on the cancel claim above: batch statements all
      // execute even when the first matches 0 rows (a bid landed
      // first), and expectChanges only throws AFTER commit — the
      // listing used to expire under a still-live auction.
      actor.db.prepare(
        "UPDATE listings SET status = 'expired', price_type = 'fixed', " +
        'updated_at = ? WHERE id = ? AND country_code = ? ' +
        "AND status IN ('active', 'paused', 'pending_review') " +
        'AND EXISTS (SELECT 1 FROM auctions WHERE id = ? ' +
        "AND country_code = ? AND status = 'cancelled' AND updated_at = ?)",
      ).bind(now, listingId, country, auction.id, country, now),
    ]);
    if (!Array.isArray(batch)) fail(500, 'internal_error');
    expectChanges(batch[0], [1]);
    const row = firstRow(await actor.db.prepare(
      'SELECT * FROM auctions WHERE id = ? AND country_code = ?',
    ).bind(auction.id, country).first());
    await notifyAuctionLifecycle(
      env, actor.db, country, 'auction_cancelled',
      await auctionAudienceIds(
        actor.db, country, listingId, null, actor.user.id),
      listingId, `auction-cancel:${auction.id}`);
    return jsonNoStore({
      auction: auctionView(row as unknown as AuctionRow, now),
    });
  }

  if (action === 'report') {
    if (isSeller) return errorJson(403, 'cannot_report_own', 'cannot_report_own');
    const normalized = normalizeReportReason(body.reason,
      typeof body.details === 'string' ? body.details.slice(0, 1000) : '');
    if (!normalized) return errorJson(400, 'reason_invalid', 'reason_invalid');
    const reason = normalized.reason;
    const details = normalized.details;
    const targetType = body.target === 'bidder' && auction.current_winner_id
      ? 'user' : 'listing';
    const targetId = targetType === 'user'
      ? auction.current_winner_id as string : listingId;
    const severity = reportSeverityFor(reason);
    const listingCtx = await captureReportContext(
      actor.db, country, actor.user.id, 'listing', listingId, '', now);
    const listingSnap = parseReportContext(listingCtx);
    const contextJson = reportContextJson({
      ...(listingSnap ?? {}), kind: 'auction', target_id: targetId,
      listing_id: listingId, auction_id: auction.id,
      status: auction.status,
      price_minor: auction.current_price_minor ?? undefined,
    }, now);
    const changes = await insertReportRow(actor.db, {
      country, reporterId: actor.user.id, targetType, targetId, reason,
      details: `[auction:${auction.id}] ${details}`.slice(0, 2000),
      severity, slaDueAt: now + reportSlaMs(severity), now, contextJson,
    });
    if (changes !== 0 && changes !== 1) fail(500, 'internal_error');
    if (changes === 1) {
      await notifyAuctionLifecycle(
        env, actor.db, country, 'report_received',
        [actor.user.id], listingId,
        `auction-report:${auction.id}`);
    }
    return jsonNoStore({
      ok: true, reported: true, reason, severity,
      deduplicated: changes === 0,
      context_snapshot: parseReportContext(contextJson),
    }, 201);
  }

  if (action === 'outcome') {
    const outcome = body.outcome;
    if (!['completed', 'winner_no_show', 'seller_no_show']
      .includes(outcome as string)) {
      return errorJson(400, 'outcome_invalid', 'outcome_invalid');
    }
    const reserveMet = auction.reserve_price_minor === null
      || (auction.current_price_minor !== null
        && auction.current_price_minor >= auction.reserve_price_minor);
    const winnerId = auction.current_winner_id;
    if (!winnerId || !reserveMet
        || !['ended', 'sold'].includes(auction.status)) {
      return errorJson(409, 'auction_no_winner', 'auction_no_winner');
    }
    const isWinner = winnerId === actor.user.id;
    if (!isSeller && !isWinner) {
      return errorJson(403, 'not_auction_party', 'not_auction_party');
    }
    // The accused party is recorded, never the reporter: a seller
    // reports winner_no_show against the winner and vice versa;
    // completed credits both parties once each.
    const subjects: { userId: string; action: string }[] =
      outcome === 'completed'
        ? [{ userId: auction.seller_id, action: 'auction_reputation.completed' },
           { userId: winnerId, action: 'auction_reputation.completed' }]
        : outcome === 'winner_no_show'
          ? (isSeller
            ? [{ userId: winnerId, action: 'auction_reputation.winner_no_show' }]
            : [])
          : (isWinner
            ? [{ userId: auction.seller_id, action: 'auction_reputation.seller_no_show' }]
            : []);
    if (!subjects.length) {
      return errorJson(403, 'outcome_not_yours', 'outcome_not_yours');
    }
    for (const subject of subjects) {
      // Atomic NOT EXISTS: check-then-insert let two concurrent
      // outcome reports double-count one no-show toward the
      // 3-in-90-days bidding hold.
      await actor.db.prepare(
        'INSERT INTO audit_log (id, country_code, actor_id, actor_kind, ' +
        'action, target_type, target_id, details_json, created_at) ' +
        "SELECT ?, ?, ?, 'system', ?, 'auction', ?, ?, ? WHERE NOT EXISTS (" +
        'SELECT 1 FROM audit_log WHERE actor_id = ? AND country_code = ? ' +
        'AND action = ? AND target_type = ? AND target_id = ?)',
      ).bind(crypto.randomUUID(), country, subject.userId, subject.action,
        auction.id,
        JSON.stringify({ listing_id: listingId,
          reported_by: actor.user.id }), now,
        subject.userId, country, subject.action, 'auction',
        auction.id).run();
    }
    return jsonNoStore({ ok: true, outcome });
  }

  // relist
  if (!isSeller) return errorJson(403, 'not_listing_seller', 'not_listing_seller');
  if (!['ended', 'sold', 'cancelled'].includes(auction.status)) {
    return errorJson(409, 'auction_still_live', 'auction_still_live',
      { auction: auctionView(auction, now) });
  }
  const listing = firstRow(await actor.db.prepare(
    'SELECT * FROM listings WHERE id = ? AND country_code = ? ' +
    'AND deleted_at IS NULL',
  ).bind(listingId, country).first());
  if (!listing || listing.seller_id !== actor.user.id) {
    return notFound('listing');
  }
  // Relist clones into a fresh real listing + auction; a demo must
  // not launder itself into a biddable real listing that way.
  if (await isDemoListing(actor.db, country, listingId)) {
    return errorJson(403, DEMO_LISTING_CODE, DEMO_LISTING_CODE);
  }
  const parsed = parseAuctionTerms(
    { auction: body }, {}, now, auction.start_price_minor,
    typeof listing.currency_code === 'string'
      ? listing.currency_code : country);
  if (!parsed || 'error' in parsed) {
    return errorJson(400, 'auction_terms_invalid', 'auction_terms_invalid');
  }
  const terms = parsed.terms;
  // S30: auction relist is publication -- same regulated gate
  // (dynamic import: listings-routes must not cycle into chat).
  let relistAttrs: Record<string, unknown> = {};
  {
    const { regulatedGateError, validateCategoryAttrs } =
      await import('./listings-routes.ts');
    try {
      const parsedAttrs: unknown = JSON.parse(
        typeof listing.attrs_json === 'string'
          ? listing.attrs_json : '{}');
      if (parsedAttrs && typeof parsedAttrs === 'object' &&
          !Array.isArray(parsedAttrs)) {
        relistAttrs = parsedAttrs as Record<string, unknown>;
      }
    } catch { relistAttrs = {}; }
    const gateError = await regulatedGateError(
      env, actor.db, country,
      typeof listing.category_id === 'string'
        ? listing.category_id : '', relistAttrs);
    if (gateError) return gateError;
    // Same taxonomy prune/canonicalize as copy: a legacy auction
    // listing must not carry union-form contamination (or stale
    // non-canonical values filters cannot match) into the relist.
    const attrsError = await validateCategoryAttrs(
      actor.db, country,
      typeof listing.category_id === 'string'
        ? listing.category_id : '', relistAttrs, { pruneOnly: true });
    if (attrsError) return attrsError;
  }
  const newListingId = crypto.randomUUID();
  const newAuctionId = crypto.randomUUID();
  const slugBase = typeof listing.slug === 'string' && listing.slug
    ? listing.slug.slice(0, 80) : newListingId.slice(0, 8);
  const statements = [
    actor.db.prepare(
      'INSERT INTO listings (id, country_code, seller_id, category_id, ' +
      'city_id, region_id, district_id, slug, title, description, ' +
      'title_norm, desc_norm, price_minor, currency_code, price_type, ' +
      'condition, status, attrs_json, lat, lng, contact_hidden, ' +
      'show_phone, sort_at, created_at, updated_at, price_updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ' +
      "'pending_review', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      newListingId, country, actor.user.id, listing.category_id,
      listing.city_id, listing.region_id ?? null,
      listing.district_id ?? null,
      `${slugBase}-r${newListingId.slice(0, 6)}`,
      listing.title, listing.description ?? '',
      listing.title_norm ?? '', listing.desc_norm ?? '',
      terms.start_price_minor, listing.currency_code, 'auction',
      listing.condition ?? null, JSON.stringify(relistAttrs),
      listing.lat ?? null, listing.lng ?? null,
      listing.contact_hidden ?? 0, listing.show_phone ?? 1,
      now, now, now, now,
    ),
    actor.db.prepare(
      'INSERT INTO auctions (id, listing_id, country_code, seller_id, ' +
      'start_price_minor, min_increment_minor, buy_now_price_minor, ' +
      'reserve_price_minor, currency_code, status, starts_at, ends_at, ' +
      "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, " +
      "'scheduled', ?, ?, ?, ?)",
    ).bind(
      newAuctionId, newListingId, country, actor.user.id,
      terms.start_price_minor, terms.min_increment_minor,
      terms.buy_now_price_minor, terms.reserve_price_minor,
      listing.currency_code, terms.starts_at, terms.ends_at, now, now,
    ),
  ];
  // Media rows cannot clone (r2_key is UNIQUE and the archive keeps
  // its photos); carry the public image URLs in attrs so the relisted
  // ad renders them until the seller re-uploads.
  const media = rowsOf(await actor.db.prepare(
    'SELECT r2_key FROM media_assets WHERE listing_id = ? ' +
    "AND country_code = ? AND kind = 'image' AND status = 'ready' " +
    'AND deleted_at IS NULL ORDER BY sort_order ASC, created_at ASC ' +
    'LIMIT 20',
  ).bind(listingId, country).all(), 20);
  const imageUrls = media
    .map((m) => typeof m.r2_key === 'string'
      ? mediaPublicUrl(env as unknown as Record<string, unknown>,
        m.r2_key, country)
      : null)
    .filter((u): u is string => typeof u === 'string' && !!u);
  {
    // Provenance always (not only when photos exist), on the
    // pruned/canonicalized attrs the INSERT carried.
    const attrs: Record<string, unknown> = { ...relistAttrs };
    if (imageUrls.length) attrs.images = imageUrls;
    attrs.relisted_from_listing_id = listingId;
    statements.push(actor.db.prepare(
      'UPDATE listings SET attrs_json = ? WHERE id = ? AND country_code = ?',
    ).bind(JSON.stringify(attrs), newListingId, country));
  }
  const batch: unknown = await actor.db.batch(statements);
  if (!Array.isArray(batch) || batch.length !== statements.length) {
    fail(500, 'internal_error');
  }
  expectChanges(batch[0], [1]);
  expectChanges(batch[1], [1]);
  // Unified relist pipeline (2026-12-31): an auction relist is a
  // publication like copy/republish, so it enters the same
  // moderation/AI/auto-approve pipeline instead of sitting in
  // pending_review untouched.
  {
    const { runPublishPipeline } = await import('./listings-routes.ts');
    await runPublishPipeline(env, actor.db, {
      id: newListingId, country, sellerId: actor.user.id,
      title: typeof listing.title === 'string' ? listing.title : '',
      description: typeof listing.description === 'string'
        ? listing.description : '',
      status: 'pending_review',
      riskLevel: null, flagsJson: null,
      contentChecked: false, priorFlagsJson: null,
    });
  }
  const row = firstRow(await actor.db.prepare(
    'SELECT * FROM auctions WHERE id = ? AND country_code = ?',
  ).bind(newAuctionId, country).first());
  await notifyAuctionLifecycle(
    env, actor.db, country, 'auction_relisted',
    await auctionAudienceIds(
      actor.db, country, listingId, auction.id, actor.user.id),
    newListingId, `auction-relist:${newAuctionId}`);
  return jsonNoStore({
    listing_id: newListingId,
    relisted_from_listing_id: listingId,
    auction: auctionView(row as unknown as AuctionRow, now),
  }, 201);
}

async function handleAuctionAction(
  request: Request, env: Env, listingId: string, action: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'bids', '/api/auctions');
  if (!isActor(actor)) return actor.error;
  if (!cleanId(listingId)) return notFound('auction');
  const body = await readBodyOptional(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body);
  if (guard) return guard;
  // Foreign-country auction is a 404 before the DO is ever addressed
  // (the DO name itself carries the account country).
  const auction = firstRow(await actor.db.prepare(
    'SELECT id, listing_id, country_code FROM auctions WHERE listing_id = ? AND country_code = ?',
  ).bind(listingId, actor.user.country_code).first());
  if (!auction || !cleanId(auction.id) || auction.listing_id !== listingId ||
      auction.country_code !== actor.user.country_code) {
    return notFound('auction');
  }
  const clientBidId = aliasValue(
    body, ['client_bid_id', 'client_message_id'], 'client_bid_id_conflict');
  if (clientBidId !== undefined && clientBidId !== null &&
      validateClientMsgId(clientBidId) !== clientBidId) {
    return errorJson(400, 'client_bid_id_invalid', 'client_bid_id_invalid');
  }
  if (action === 'bid') {
    if (!cleanInt(body.amount_minor, 1, MAX_MONEY)) {
      return errorJson(400, 'amount_invalid', 'amount_invalid');
    }
    return auctionOp(env, actor, listingId, {
      op: 'bid', amount_minor: body.amount_minor,
      client_bid_id: clientBidId,
    });
  }
  if (action === 'buy-now') {
    return auctionOp(env, actor, listingId, {
      op: 'buy_now', client_bid_id: clientBidId,
    });
  }
  if (action === 'room/messages') {
    const clientMsgId = aliasValue(
      body, ['client_msg_id', 'client_message_id'], 'client_msg_id_conflict');
    if (clientMsgId !== undefined && clientMsgId !== null &&
        validateClientMsgId(clientMsgId) !== clientMsgId) {
      return errorJson(400, 'client_msg_id_invalid', 'client_msg_id_invalid');
    }
    const text = aliasValue(body, ['body', 'text'], 'text_conflict');
    if (!cleanText(text, 1, 4000, true)) {
      return errorJson(400, 'text_required', 'text_required');
    }
    return auctionOp(env, actor, listingId, {
      op: 'room_message', client_msg_id: clientMsgId, body: text,
    });
  }
  if (action === 'room/presence') {
    return auctionOp(env, actor, listingId, { op: 'room_presence' });
  }
  if ('live' in body && typeof body.live !== 'boolean') {
    return errorJson(400, 'live_invalid', 'live_invalid');
  }
  return auctionOp(env, actor, listingId, {
    op: 'room_live', live: body.live !== false,
  });
}

// --- Voice / calls ---------------------------------------------------------------
async function handleIceServers(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/voice/ice-servers');
  if (!isActor(actor)) return actor.error;
  // S12 TURN-on-direct-failure-only: ?mode=direct (the default) never
  // mints/hands out TURN credentials -- clients start peer-to-peer
  // with STUN and only ask ?mode=relay after direct ICE fails, so
  // relay egress (and the 995GB cap) is spent only when needed.
  const mode = singleParam(url, 'mode', 'ice_mode_invalid') ?? 'direct';
  if (mode !== 'direct' && mode !== 'relay') {
    return errorJson(400, 'ice_mode_invalid', 'ice_mode_invalid');
  }
  if (mode === 'direct') {
    const stun = [{ urls: 'stun:stun.cloudflare.com:3478' }];
    return jsonNoStore({
      iceServers: stun, ice_servers: stun,
      relay_configured: false, turn_configured: false,
      turn_config_error: null, turn_usage_bytes: null,
      turn_limit_bytes: null, turn_source: 'direct',
      expires_at: null, ttl_seconds: null, mode,
      note: 'direct_first_relay_on_failure',
    });
  }
  // Dynamic first: mint short-lived Cloudflare TURN credentials
  // (ttl 3600s, cached briefly per isolate in turn.mjs); static
  // TURN_ICE_SERVERS_JSON is legacy fallback, then honest STUN-only.
  const parsed: unknown = await resolveIceServers(env);
  if (!isRow(parsed) || !Array.isArray(parsed.iceServers) ||
      typeof parsed.turn_configured !== 'boolean') fail(500, 'internal_error');
  return jsonNoStore({
    iceServers: parsed.iceServers,
    // Legacy FastAPI keys: web VoiceCallModal + mobile
    // NativeVoiceCall read data.ice_servers only, so without this
    // alias TURN servers never reach the peer connection.
    ice_servers: parsed.iceServers,
    relay_configured: parsed.turn_configured,
    // Set only when dynamic minting was configured but failed and we
    // fell back, or the monthly egress guard stopped TURN
    // (turn_monthly_limit_reached / turn_usage_guard_unavailable);
    // never carries upstream detail or secret material.
    turn_config_error: typeof parsed.error === 'string' ? parsed.error : null,
    turn_usage_bytes: typeof parsed.turn_usage_bytes === 'number'
      ? parsed.turn_usage_bytes : null,
    turn_limit_bytes: typeof parsed.turn_limit_bytes === 'number'
      ? parsed.turn_limit_bytes : null,
    turn_configured: parsed.turn_configured,
    turn_source: typeof parsed.source === 'string' ? parsed.source : null,
    expires_at: typeof parsed.expires_at === 'number' ? parsed.expires_at : null,
    ttl_seconds: typeof parsed.ttl_seconds === 'number' ? parsed.ttl_seconds : null,
    // Honest limit: without TURN, calls on strict-NAT networks may fail
    // to connect media even though signaling works. The guard's own
    // note (limit reached / meter unavailable) wins when present.
    mode,
    note: typeof parsed.note === 'string' ? parsed.note
      : (parsed.turn_configured ? null : 'stun_only_turn_unproven'),
  });
}

async function startCallForTarget(
  env: Env, actor: Actor, body: Record<string, unknown>,
): Promise<Response> {
  const guard = countrySwitchError(actor, body);
  if (guard) return guard;
  if ('kind' in body && body.kind !== 'audio' && body.kind !== 'video') {
    return errorJson(400, 'kind_invalid', 'kind_invalid');
  }
  const clientCallId = validateClientMsgId(body.client_call_id);
  if (!clientCallId || clientCallId !== body.client_call_id) {
    return errorJson(400, 'client_call_id_required', 'client_call_id_required');
  }
  const target = await resolveChatTarget(actor, body);
  if ('error' in target) return target.error;
  return chatOp(env, actor, target.conversationId, {
    op: 'call_start',
    kind: body.kind === 'video' ? 'video' : 'audio',
    client_call_id: clientCallId,
    listing_id: target.listingId,
    create: target.create,
  });
}

async function handleMaskedCall(
  request: Request, env: Env, listingId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/listings/masked-call');
  if (!isActor(actor)) return actor.error;
  if (!cleanId(listingId)) return notFound('listing');
  const body = await readBodyOptional(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body);
  if (guard) return guard;
  const listing = firstRow(await actor.db.prepare(
    'SELECT id, seller_id, status, contact_hidden, show_phone, country_code, deleted_at FROM listings ' +
    'WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(listingId, actor.user.country_code).first());
  if (!listing || listing.id !== listingId ||
      listing.country_code !== actor.user.country_code ||
      !cleanId(listing.seller_id) || listing.deleted_at !== null ||
      (listing.contact_hidden !== 0 && listing.contact_hidden !== 1) ||
      (listing.show_phone !== 0 && listing.show_phone !== 1) ||
      listing.status !== 'active') {
    return notFound('listing');
  }
  if (listing.seller_id === actor.user.id) {
    return errorJson(400, 'cannot_call_self', 'cannot_call_self');
  }
  // Sample listings: chat messages allowed, phone/call not.
  if (await isDemoListing(actor.db, actor.user.country_code, listingId)) {
    return errorJson(403, DEMO_LISTING_CODE, DEMO_LISTING_CODE);
  }
  if (listing.contact_hidden === 1 || listing.show_phone === 0) {
    return errorJson(403, 'seller_contact_hidden', 'seller_contact_hidden');
  }
  const blocked = firstRow(await actor.db.prepare(
    'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
    '((blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?))',
  ).bind(
    actor.user.country_code, actor.user.id, listing.seller_id,
    listing.seller_id, actor.user.id,
  ).first());
  if (blocked && blocked.x === 1) {
    return errorJson(403, 'messaging_unavailable', 'messaging_unavailable');
  }
  // In-app WebRTC call: no phone number is ever revealed (masked by
  // construction), replacing the legacy telephony stub.
  const response = await startCallForTarget(env, actor, {
    ...body, listing_id: listingId, receiver_id: listing.seller_id,
  });
  if (response.status >= 400) return response;
  const text = await response.text();
  if (text.length > 65536) fail(500, 'internal_error');
  let payload: unknown;
  try { payload = JSON.parse(text); } catch { fail(500, 'internal_error'); }
  if (!isRow(payload)) fail(500, 'internal_error');
  return jsonNoStore(
    { ...payload, masked: true, phone_revealed: false }, response.status);
}

async function loadMyCall(
  actor: Actor, callId: string, env?: Env,
): Promise<CallRow | null> {
  if (!cleanId(callId)) return null;
  const row = firstRow(await actor.db.prepare(
    'SELECT * FROM calls WHERE id = ? AND country_code = ? ' +
    'AND (caller_id = ? OR callee_id = ?)',
  ).bind(callId, actor.user.country_code, actor.user.id, actor.user.id).first());
  if (!row || row.id !== callId || !callRowOk(row, actor.user.country_code) ||
      (row.caller_id !== actor.user.id && row.callee_id !== actor.user.id)) {
    return null;
  }
  const swept: unknown = await sweepCall(
    actor.db, row as unknown as CallRow, Date.now(), env);
  if (!isRow(swept) || swept.id !== callId ||
      !callRowOk(swept, actor.user.country_code)) fail(500, 'internal_error');
  return swept as unknown as CallRow;
}

async function handleVoice(
  request: Request, env: Env, url: URL, method: string,
  callId: string | null, action: string | null,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/voice/calls');
  if (!isActor(actor)) return actor.error;
  if (callId === null && method === 'GET') {
    const guard = countryGuard(actor, undefined, url);
    if (guard) return guard;
    const limit = intQuery(url, 'limit', 50, 1, 100, 'limit_invalid');
    const results = rowsOf(await actor.db.prepare(
      'SELECT calls.*, peer.display_name AS peer_name FROM calls ' +
      'LEFT JOIN users peer ON peer.id = CASE WHEN calls.caller_id = ? ' +
      'THEN calls.callee_id ELSE calls.caller_id END ' +
      'AND peer.country_code = calls.country_code ' +
      'WHERE calls.country_code = ? ' +
      'AND (calls.caller_id = ? OR calls.callee_id = ?) ' +
      'ORDER BY calls.created_at DESC LIMIT ?',
    ).bind(actor.user.id, actor.user.country_code, actor.user.id,
      actor.user.id, limit).all(), 100)
      .filter((r) => callRowOk(r, actor.user.country_code) &&
        (r.caller_id === actor.user.id || r.callee_id === actor.user.id));
    const now = Date.now();
    const swept: CallRow[] = [];
    for (const call of results) {
      const out: unknown = await sweepCall(
        actor.db, call as unknown as CallRow, now, env);
      if (!isRow(out) || out.id !== call.id ||
          !callRowOk(out, actor.user.country_code)) fail(500, 'internal_error');
      // sweepCall re-reads the bare calls row; keep the joined name.
      swept.push({ ...(out as Record<string, unknown>),
        peer_name: (call as Record<string, unknown>).peer_name ?? null,
      } as unknown as CallRow);
    }
    return jsonNoStore({
      country_code: actor.user.country_code,
      calls: swept.map((c) => callView(c, actor.user.id)),
      missed_count: swept.filter(
        (c) => c.state === 'missed' && c.callee_id === actor.user.id,
      ).length,
    });
  }
  if (callId === null && method === 'POST') {
    const body = await readBody(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    return startCallForTarget(env, actor, body);
  }
  if (!callId) return methodNotAllowed(['GET', 'POST']);
  const call = await loadMyCall(actor, callId, env);
  if (!call) return notFound('call');
  if (action === null && method === 'GET') {
    return jsonNoStore({ call: callView(call, actor.user.id) });
  }
  if (action === 'signals' && method === 'GET') {
    const afterSeq = intQuery(url, 'after_seq', 0, 0, MAX_SEQ, 'after_seq_invalid');
    const results = rowsOf(await actor.db.prepare(
      'SELECT seq, call_id, from_user_id, type, payload_json, created_at, country_code FROM call_signals ' +
      'WHERE call_id = ? AND country_code = ? AND seq > ? ORDER BY seq ASC LIMIT 200',
    ).bind(callId, actor.user.country_code, afterSeq).all(), 200);
    // Batch-realtime: loadMyCall above already loaded + swept this
    // call row, so carrying its view here is free and lets both
    // clients drop the second GET /voice/calls/{id} they issued
    // every 1s poll tick just to read state (2 req/s -> 1 req/s
    // per call participant, same 1s cadence, no added latency).
    return jsonNoStore({
      call_id: callId,
      call: callView(call, actor.user.id),
      signals: results
        .filter((r) => r.call_id === callId &&
          r.country_code === actor.user.country_code && cleanSeq(r.seq) &&
          cleanId(r.from_user_id) && cleanText(r.type, 1, 32) &&
          cleanTs(r.created_at))
        .map((r) => ({
          seq: r.seq, from_user_id: r.from_user_id, type: r.type,
          payload: parseJsonObject(r.payload_json, 65536),
          created_at: r.created_at,
        })),
    });
  }
  if (method !== 'POST') return methodNotAllowed(['GET', 'POST']);
  const body = await readBodyOptional(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body);
  if (guard) return guard;
  if (action === 'signal') {
    const parsed: unknown = validateSignal(body);
    if (!isRow(parsed)) fail(500, 'internal_error');
    if ('error' in parsed) {
      if (!cleanText(parsed.error, 1, 64)) fail(500, 'internal_error');
      return errorJson(400, parsed.error, parsed.error);
    }
    return chatOp(env, actor, call.conversation_id, {
      op: 'call_signal', call_id: callId, signal: body,
    });
  }
  if (action === 'respond' || action === 'end') {
    const act = action === 'end'
      ? (call.state === 'ringing' && call.caller_id === actor.user.id ? 'cancel' : 'end')
      : body.action;
    if (!['accept', 'reject', 'cancel', 'end', 'fail'].includes(String(act))) {
      return errorJson(400, 'call_action_invalid', 'call_action_invalid');
    }
    return chatOp(env, actor, call.conversation_id, {
      op: 'call_respond', call_id: callId, action: act,
    });
  }
  return notFound('call');
}

// --- WebSocket entry --------------------------------------------------------------
// Scoped WS tickets: a full access token in a socket URL lands in
// logs/history and opens every API surface for its whole hour.
// Clients instead POST /api/ws/ticket with their normal auth and
// connect with ?ticket= -- a 60-second, single-scope credential
// (chat:<conversation_id> / auction:<listing_id>) that the API
// auth path rejects by type. Legacy ?token= stays until clients
// migrate; WS_LEGACY_QUERY_TOKEN=off then closes it server-side.
const WS_TICKET_TTL_SECONDS = 60;

async function actorForWs(
  request: Request, env: Env, url: URL,
  action: string, pathname: string, scope: string,
): Promise<Actor | { error: Response }> {
  const tickets = url.searchParams.getAll('ticket');
  if (!tickets.length) return requireActor(request, env, action, pathname);
  const deny = { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  if (tickets.length > 1 || request.headers.get('authorization') ||
      url.searchParams.has('token') ||
      url.searchParams.has('access_token')) return deny;
  const key = env.SESSION_SIGNING_KEY;
  if (typeof key !== 'string' || key.length < 16) {
    return { error: errorJson(503, 'provider_not_configured', 'provider_not_configured') };
  }
  const verdict = await verifySessionJwt(tickets[0] as string, key, {
    nowMs: Date.now(), expectedType: 'ws',
  });
  const claims = verdict.ok ? verdict.claims : null;
  if (!isRow(claims) || claims.scope !== scope ||
      !cleanId(claims.sub) ||
      typeof claims.country !== 'string' ||
      !isSupportedCountry(claims.country) ||
      exactCountry(claims.country) !== claims.country ||
      typeof claims.role !== 'string' ||
      !ROLES.includes(claims.role)) return deny;
  const actor = await actorFromClaims(env, claims as {
    sub: string; country: string; role: string;
  }, action, pathname);
  if (!isActor(actor)) return actor;
  // Session-bound: logout/revoke kills an outstanding ticket
  // inside its 60s life, same as the access token it came from.
  if (!cleanId(claims.sid)) return deny;
  const session = firstRow(await actor.db.prepare(
    'SELECT user_id, revoked_at, expires_at FROM sessions WHERE id = ?',
  ).bind(claims.sid).first());
  if (!session || session.user_id !== claims.sub ||
      session.revoked_at !== null ||
      typeof session.expires_at !== 'number' ||
      session.expires_at <= Date.now()) return deny;
  return actor;
}

async function handleWsTicket(
  request: Request, env: Env,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'message', '/api/ws/ticket');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body);
  if (guard) return guard;
  const kind = body.scope;
  let scope: string | null = null;
  if (kind === 'chat' && cleanId(body.conversation_id)) {
    const mine = await myParticipant(
      actor, body.conversation_id as string);
    if (!mine) return notFound('conversation');
    scope = `chat:${body.conversation_id as string}`;
  } else if (kind === 'auction' && cleanId(body.listing_id)) {
    const auction = firstRow(await actor.db.prepare(
      'SELECT id, listing_id, country_code FROM auctions ' +
      'WHERE listing_id = ? AND country_code = ?',
    ).bind(body.listing_id, actor.user.country_code).first());
    if (!auction || auction.listing_id !== body.listing_id ||
        auction.country_code !== actor.user.country_code) {
      return notFound('auction');
    }
    scope = `auction:${body.listing_id as string}`;
  }
  if (!scope) return errorJson(400, 'scope_invalid', 'scope_invalid');
  const key = env.SESSION_SIGNING_KEY;
  if (typeof key !== 'string' || key.length < 16) {
    return errorJson(503, 'provider_not_configured', 'provider_not_configured');
  }
  const auth: unknown = await authenticateRequest(request, env);
  const sid = isRow(auth) && isRow(auth.claims) &&
      cleanId(auth.claims.sid) ? auth.claims.sid : null;
  if (!sid) {
    return jsonNoStore(
      authRequiredBody('message', '/api/ws/ticket'), 401);
  }
  const ticket = await signSessionJwt({
    sub: actor.user.id, country: actor.user.country_code,
    role: actor.user.role, sid, type: 'ws', scope,
  }, key, { nowMs: Date.now(), ttlSeconds: WS_TICKET_TTL_SECONDS });
  return jsonNoStore({
    ticket, scope, expires_in: WS_TICKET_TTL_SECONDS,
  });
}

async function handleWsChat(request: Request, env: Env, url: URL): Promise<Response> {
  const conversationId0 = url.searchParams.get('conversation_id') ?? '';
  const actor = await actorForWs(request, env, url, 'message',
    '/api/ws/chat', `chat:${conversationId0}`);
  if (!isActor(actor)) return actor.error;
  const conversationId = singleParam(url, 'conversation_id', 'conversation_invalid');
  if (conversationId === null || conversationId === '') {
    return errorJson(400, 'conversation_required', 'conversation_required');
  }
  if (!cleanId(conversationId)) {
    return errorJson(400, 'conversation_invalid', 'conversation_invalid');
  }
  const mine = await myParticipant(actor, conversationId);
  if (!mine) return notFound('conversation');
  const stub = doStub(env, 'chat',
    doName(actor.user.country_code, 'chat', conversationId));
  if (!stub) return errorJson(503, 'chat_not_configured', 'chat_not_configured');
  return doFetch(stub, new Request('https://do/__ws', {
    headers: {
      upgrade: request.headers.get('upgrade') ?? '',
      'x-actor-id': actor.user.id,
      'x-country': actor.user.country_code,
      'x-conversation-id': conversationId,
      'x-allowed-hosts': allowedHosts(env).join(','),
    },
  }));
}

async function handleWsAuction(
  request: Request, env: Env, url: URL, listingId: string,
): Promise<Response> {
  const actor = await actorForWs(request, env, url, 'bids',
    '/api/ws/auctions/{}', `auction:${listingId}`);
  if (!isActor(actor)) return actor.error;
  if (!cleanId(listingId)) return notFound('auction');
  const auction = firstRow(await actor.db.prepare(
    'SELECT id, listing_id, country_code FROM auctions WHERE listing_id = ? AND country_code = ?',
  ).bind(listingId, actor.user.country_code).first());
  if (!auction || !cleanId(auction.id) || auction.listing_id !== listingId ||
      auction.country_code !== actor.user.country_code) {
    return notFound('auction');
  }
  const stub = doStub(env, 'auction',
    doName(actor.user.country_code, 'auction', listingId));
  if (!stub) return errorJson(503, 'auction_not_configured', 'auction_not_configured');
  return doFetch(stub, new Request('https://do/__ws', {
    headers: {
      upgrade: request.headers.get('upgrade') ?? '',
      'x-actor-id': actor.user.id,
      'x-country': actor.user.country_code,
      'x-listing-id': listingId,
      'x-allowed-hosts': allowedHosts(env).join(','),
    },
  }));
}


// GET /api/chat/media/{media_id}?v=main|thumb&c=CC&exp=…&sig=…
// S11 private chat media: the signed URL is a short-lived bearer
// (img/video tags cannot send auth headers), minted only inside
// participant message views. Serving re-checks scope/status AND that
// a non-deleted message still references the asset, so delete-for-all
// invalidates outstanding links at once. Bytes stream from the R2
// binding; no binding = honest 503, never a public fallback URL.
async function handleChatMedia(
  request: Request, env: Env, url: URL, mediaId: string,
): Promise<Response> {
  const variant = singleParam(url, 'v', 'media_variant_invalid') ?? 'main';
  const country = singleParam(url, 'c', 'media_country_invalid') ?? '';
  const expRaw = singleParam(url, 'exp', 'media_exp_invalid') ?? '';
  const sig = singleParam(url, 'sig', 'media_sig_invalid') ?? '';
  const exp = /^\d{1,16}$/.test(expRaw) ? Number(expRaw) : NaN;
  if (!cleanId(mediaId) || !isSupportedCountry(country)
      || !(await verifyChatMediaSignature(
        env.SESSION_SIGNING_KEY, mediaId, variant, exp, sig,
        Date.now(), country))) {
    return notFound('media');
  }
  const db = dbFor(env, country);
  if (!db) return errorJson(503, 'db_not_configured', 'db_not_configured');
  const row = firstRow(await db.prepare(
    'SELECT id, country_code, scope, status, kind, mime_type, size_bytes, ' +
    'r2_key, thumb_r2_key, deleted_at FROM media_assets ' +
    "WHERE id = ? AND country_code = ? AND scope = 'chat' " +
    "AND status = 'ready' AND deleted_at IS NULL",
  ).bind(mediaId, country).first());
  if (!row || row.id !== mediaId || row.country_code !== country
      || typeof row.r2_key !== 'string'
      || !row.r2_key.startsWith(`${country.toLowerCase()}/`)) {
    return notFound('media');
  }
  const ref = firstRow(await db.prepare(
    'SELECT id FROM messages WHERE media_id = ? AND country_code = ? ' +
    'AND deleted_for_all_at IS NULL LIMIT 1',
  ).bind(mediaId, country).first());
  if (!ref) return notFound('media');
  const bucket = env.MEDIA;
  if (!bucket || typeof bucket.get !== 'function') {
    return errorJson(503, 'media_not_configured', 'media_not_configured');
  }
  const key = variant === 'thumb'
    ? (typeof row.thumb_r2_key === 'string' ? row.thumb_r2_key : null)
    : row.r2_key;
  if (!key || !key.startsWith(`${country.toLowerCase()}/`)) {
    return notFound('media');
  }
  const size = typeof row.size_bytes === 'number'
    && Number.isSafeInteger(row.size_bytes) && row.size_bytes >= 0
    ? row.size_bytes : null;
  // Single-range support so video/audio seeking works on mobile.
  let range: { offset: number; length?: number } | null = null;
  const rangeHeader = request.headers.get('range');
  if (rangeHeader && size !== null && variant === 'main') {
    const m = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
    if (m) {
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      if (Number.isSafeInteger(start) && start < size && end >= start) {
        range = { offset: start, length: end - start + 1 };
      }
    }
  }
  const obj = range
    ? await bucket.get(key, { range })
    : await bucket.get(key);
  if (!obj || !obj.body) return notFound('media');
  const mime = cleanText(row.mime_type, 1, 128) ? row.mime_type
    : 'application/octet-stream';
  const headers: Record<string, string> = {
    'content-type': mime,
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'content-disposition': 'inline',
    'accept-ranges': 'bytes',
  };
  if (range && size !== null) {
    headers['content-range'] =
      `bytes ${range.offset}-${range.offset + (range.length ?? 1) - 1}/${size}`;
    headers['content-length'] = String(range.length);
    return new Response(obj.body, { status: 206, headers });
  }
  if (size !== null && variant === 'main') {
    headers['content-length'] = String(size);
  }
  return new Response(obj.body, { status: 200, headers });
}

// --- Dispatcher ---------------------------------------------------------------------
async function handlePhase4RouteInner(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const method = request.method.toUpperCase();
  const seg = pathname.split('/').filter(Boolean).map(safeDecode);
  if (seg.some((s) => s === null)) return null;
  const parts = seg as string[];

  // /api/chat/*
  if (parts[0] === 'api' && parts[1] === 'chat') {
    const rest = parts.slice(2);
    if (rest.length === 1 && rest[0] === 'send') {
      return method === 'POST' ? handleSend(request, env) : methodNotAllowed(['POST']);
    }
    if (rest.length === 2 && rest[0] === 'media') {
      return method === 'GET'
        ? handleChatMedia(request, env, url, rest[1] as string)
        : methodNotAllowed(['GET']);
    }
    if (rest.length === 1 && rest[0] === 'badge-summary') {
      return method === 'GET'
        ? handleBadgeSummary(request, env, url)
        : methodNotAllowed(['GET']);
    }
    if (rest.length === 1 && rest[0] === 'conversations') {
      if (method === 'GET') return handleListConversations(request, env, url);
      if (method === 'POST') return handleOpenConversation(request, env);
      return methodNotAllowed(['GET', 'POST']);
    }
    if (rest.length === 2 && rest[0] === 'conversations') {
      return method === 'DELETE'
        ? handleDeleteConversation(request, env, rest[1] as string)
        : methodNotAllowed(['DELETE']);
    }
    if (rest.length === 3 && rest[0] === 'conversations' && rest[2] === 'search') {
      return method === 'GET'
        ? handleSearchConversation(request, env, url, rest[1] as string)
        : methodNotAllowed(['GET']);
    }
    if (rest.length === 3 && rest[0] === 'conversations' && rest[2] === 'pinned') {
      return method === 'GET'
        ? handlePinnedMessages(request, env, url, rest[1] as string)
        : methodNotAllowed(['GET']);
    }
    if (rest.length === 3 && rest[0] === 'conversations' && rest[2] === 'state') {
      return method === 'PUT'
        ? handleConversationState(request, env, rest[1] as string)
        : methodNotAllowed(['PUT']);
    }
    if (rest.length === 3 && rest[0] === 'conversations'
      && (rest[2] === 'typing' || rest[2] === 'receipts')) {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      const actor = await requireActor(request, env, 'message', pathname);
      if (!isActor(actor)) return actor.error;
      const mine = await myParticipant(actor, rest[1] as string);
      if (!mine) return notFound('conversation');
      const body = await readBodyOptional(request);
      if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
      const guard = countrySwitchError(actor, body);
      if (guard) return guard;
      if (rest[2] === 'typing') {
        if ('typing' in body && typeof body.typing !== 'boolean') {
          return errorJson(400, 'typing_invalid', 'typing_invalid');
        }
        return chatOp(env, actor, rest[1] as string,
          { op: 'typing', typing: body.typing !== false });
      }
      if (('delivered_seq' in body && !cleanSeq(body.delivered_seq)) ||
          ('read_seq' in body && !cleanSeq(body.read_seq)) ||
          (!('delivered_seq' in body) && !('read_seq' in body))) {
        return errorJson(400, 'seq_invalid', 'seq_invalid');
      }
      return chatOp(env, actor, rest[1] as string, {
        op: 'receipts',
        ...('delivered_seq' in body ? { delivered_seq: body.delivered_seq } : {}),
        ...('read_seq' in body ? { read_seq: body.read_seq } : {}),
      });
    }
    if (rest.length === 2 && rest[0] === 'messages' && method === 'GET') {
      const actor = await requireActor(request, env, 'message', pathname);
      if (!isActor(actor)) return actor.error;
      const mine = await myParticipant(actor, rest[1] as string);
      if (!mine) return notFound('conversation');
      const beforeRaw = singleParam(url, 'before_seq', 'before_seq_invalid');
      const afterSeq = intQuery(url, 'after_seq', 0, 0, MAX_SEQ, 'after_seq_invalid');
      // S11: opening a thread loads the LATEST page (before_seq =
      // last_seq+1, engine returns it chronological + has_more);
      // explicit after_seq keeps forward-sync semantics, explicit
      // before_seq pages older history. Before this, a >100-message
      // thread opened on its oldest page and never showed the newest.
      const beforeSeq = beforeRaw !== null && beforeRaw !== ''
        ? intQuery(url, 'before_seq', 0, 0, MAX_SEQ, 'before_seq_invalid')
        : (afterSeq === 0 ? mine.last_seq + 1 : null);
      return chatOp(env, actor, rest[1] as string, {
        op: 'sync',
        after_seq: afterSeq,
        ...(beforeSeq !== null ? { before_seq: beforeSeq } : {}),
        limit: intQuery(url, 'limit', 100, 1, 200, 'limit_invalid', true),
      });
    }
    if (rest.length === 2 && rest[0] === 'guardian' && rest[1] === 'check') {
      return method === 'POST' ? handleGuardian(request, env) : methodNotAllowed(['POST']);
    }
    if (rest.length === 1 && rest[0] === 'location-share') {
      return handleLocationShare(request, env, method, null, null);
    }
    if (rest.length === 2 && rest[0] === 'location-share') {
      return handleLocationShare(request, env, method, rest[1] as string, null);
    }
    if (rest.length === 3 && rest[0] === 'location-share' && rest[2] === 'stop') {
      return method === 'POST'
        ? handleLocationShare(request, env, method, rest[1] as string, 'stop')
        : methodNotAllowed(['POST']);
    }
    if (rest[0] === 'messages' && rest.length >= 2) {
      // /api/chat/messages/{message_id}[/action] -- but the GET sync
      // route above owns /api/chat/messages/{convo_id}; message actions
      // are non-GET or carry an action segment.
      if (rest.length === 2 && (method === 'PATCH' || method === 'DELETE')) {
        return handleMessageAction(request, env, method, rest[1] as string, null);
      }
      if (rest.length === 3 && method === 'POST') {
        return handleMessageAction(request, env, method, rest[1] as string, rest[2] as string);
      }
      return methodNotAllowed(['PATCH', 'DELETE', 'POST']);
    }
    if (rest.length === 2 && rest[0] === 'presence') {
      return method === 'GET'
        ? handlePresence(request, env, rest[1] as string)
        : methodNotAllowed(['GET']);
    }
    if (rest.length === 1 && rest[0] === 'presence') {
      return method === 'POST'
        ? handlePresenceHeartbeat(request, env) : methodNotAllowed(['POST']);
    }
    if (rest.length === 1 && rest[0] === 'privacy') {
      return method === 'GET' || method === 'PUT'
        ? handlePrivacy(request, env, method) : methodNotAllowed(['GET', 'PUT']);
    }
    if (rest.length === 2 && rest[0] === 'safety' && rest[1] === 'appeal') {
      return method === 'POST'
        ? handleSafetyAppeal(request, env) : methodNotAllowed(['POST']);
    }
    if (rest.length === 1 && rest[0] === 'search') {
      return method === 'GET'
        ? handleSearchAllConversations(request, env, url)
        : methodNotAllowed(['GET']);
    }
    if (rest.length === 1 && rest[0] === 'starred') {
      return method === 'GET' ? handleStarred(request, env) : methodNotAllowed(['GET']);
    }
    if (rest.length === 1 && rest[0] === 'agreement-summary') {
      return method === 'GET'
        ? handleAgreementSummary(request, env, url, method)
        : methodNotAllowed(['GET']);
    }
    if (rest.length === 2 && rest[0] === 'agreement-summary' && rest[1] === 'confirm') {
      return method === 'POST'
        ? handleAgreementSummary(request, env, url, method)
        : methodNotAllowed(['POST']);
    }
    return null;
  }

  if (parts[0] === 'api' && parts[1] === 'blocks' && parts.length === 2) {
    return method === 'GET'
      ? handleBlocksList(request, env)
      : methodNotAllowed(['GET']);
  }
  if (parts[0] === 'api' && parts[1] === 'blocks' && parts.length >= 3) {
    const targetId = parts[2] as string;
    if (parts.length === 4 && parts[3] === 'status') {
      return method === 'GET'
        ? handleBlocks(request, env, method, targetId, 'status')
        : methodNotAllowed(['GET']);
    }
    if (parts.length === 3 && (method === 'POST' || method === 'DELETE')) {
      return handleBlocks(request, env, method, targetId, null);
    }
    return methodNotAllowed(['GET', 'POST', 'DELETE']);
  }

  if (pathname === '/api/inbox/intents') {
    return method === 'GET' ? handleInboxIntents(request, env) : methodNotAllowed(['GET']);
  }

  // /api/auctions/*
  if (parts[0] === 'api' && parts[1] === 'auctions') {
    if (parts.length === 3 && parts[2] === 'active') {
      return method === 'GET'
        ? handleAuctionsActive(request, env, url) : methodNotAllowed(['GET']);
    }
    if (parts.length === 3) {
      return method === 'POST'
        ? handleCreateAuction(request, env, parts[2] as string)
        : methodNotAllowed(['POST']);
    }
    if (parts.length === 4 && ['state', 'bids', 'room'].includes(parts[3] as string)) {
      return method === 'GET'
        ? handleAuctionRead(request, env, url, parts[2] as string, parts[3] as string)
        : methodNotAllowed(['GET']);
    }
    if (parts.length === 4 && ['bid', 'buy-now'].includes(parts[3] as string)) {
      return method === 'POST'
        ? handleAuctionAction(request, env, parts[2] as string, parts[3] as string)
        : methodNotAllowed(['POST']);
    }
    if (parts.length === 4
      && ['cancel', 'relist', 'report', 'outcome'].includes(parts[3] as string)) {
      return method === 'POST'
        ? handleAuctionLifecycle(request, env, parts[2] as string, parts[3] as string)
        : methodNotAllowed(['POST']);
    }
    if (parts.length === 5 && parts[3] === 'room'
      && ['live', 'messages', 'presence'].includes(parts[4] as string)) {
      return method === 'POST'
        ? handleAuctionAction(
          request, env, parts[2] as string, `room/${parts[4] as string}`,
        )
        : methodNotAllowed(['POST']);
    }
    return null;
  }

  // /api/voice/*
  if (parts[0] === 'api' && parts[1] === 'voice') {
    if (parts.length === 3 && parts[2] === 'ice-servers') {
      return method === 'GET' ? handleIceServers(request, env, url) : methodNotAllowed(['GET']);
    }
    if (parts.length === 3 && parts[2] === 'calls') {
      return handleVoice(request, env, url, method, null, null);
    }
    if (parts.length === 4 && parts[2] === 'calls') {
      return handleVoice(request, env, url, method, parts[3] as string, null);
    }
    if (parts.length === 5 && parts[2] === 'calls') {
      return handleVoice(request, env, url, method, parts[3] as string, parts[4] as string);
    }
    return null;
  }

  if (parts[0] === 'api' && parts[1] === 'listings' && parts.length === 4
    && parts[3] === 'masked-call') {
    return method === 'POST'
      ? handleMaskedCall(request, env, parts[2] as string)
      : methodNotAllowed(['POST']);
  }

  if (pathname === '/api/ws/ticket') {
    return method === 'POST'
      ? handleWsTicket(request, env)
      : methodNotAllowed(['POST']);
  }
  if (pathname === '/api/ws/chat') {
    return handleWsChat(request, env, url);
  }
  if (parts[0] === 'api' && parts[1] === 'ws' && parts[2] === 'auctions'
    && parts.length === 4) {
    return handleWsAuction(request, env, url, parts[3] as string);
  }

  return null;
}


const OWNED_PREFIXES = [
  '/api/chat', '/api/blocks', '/api/auctions', '/api/voice', '/api/ws',
];
export async function handlePhase4Route(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  try {
    return await handlePhase4RouteInner(request, env, url);
  } catch (err) {
    // Containment for our routes only: unknown routes still return
    // null so the router can fall through to the next module.
    const pathname = typeof url?.pathname === 'string' ? url.pathname : '';
    const owned = OWNED_PREFIXES.some(
      (p) => pathname === p || pathname.startsWith(`${p}/`)) ||
      pathname === '/api/inbox/intents' ||
      /^\/api\/listings\/[^/]+\/masked-call$/.test(pathname);
    if (!owned) return null;
    if (err instanceof RouteError) {
      return errorJson(err.status, err.code, err.code, err.extra);
    }
    return internalError();
  }
}
