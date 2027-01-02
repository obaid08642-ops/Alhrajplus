// Phase 4 serialized operation engine. Every function here runs inside
// exactly one Durable Object instance (chat-do.ts): one DO per
// conversation serializes sends/receipts/calls and assigns message seq;
// one DO per auction serializes bids and assigns bid/room seq. That
// single-writer property is what makes dedupe + ordering + anti-snipe
// race-free without distributed locks; D1 unique constraints are the
// backstop. Routes (chat-routes.ts) authenticate + resolve country,
// then forward the operation to the DO -- they never write these tables
// directly. Cross-country or non-participant access is an
// indistinguishable 404 everywhere below.
//
// Malformed-input guards (2026-12-22 audit): ctx, operation inputs,
// helper results and DB row shapes are never trusted verbatim. Caps
// preserve valid traffic (ids are uuid/slug sized, text/room/payload
// caps mirror chat.mjs + migration CHECKs); anything malformed fails
// closed (400/404/409/422/500) instead of being bound, echoed, or
// acted on, and every exported operation is contained so a throwing
// DB/helper can never leak or crash the Durable Object. Direct
// classifieds only: chat, calls and auctions record intent between
// the two parties; no payment, escrow, shipping or guarantee is
// added or implied.
import { DEMO_LISTING_CODE, isDemoListing } from './demo-guard.ts';
import { errorBody } from './logic.mjs';
import { minorToMajor } from './currency.mjs';
import type { Env } from './env.ts';
import { signChatMediaUrl } from './chat-media.mjs';
import { renderAutoReply } from './groupc.mjs';
import {
  CALL_ACCEPTED_STALE_MS,
  CALL_RING_TIMEOUT_MS,
  TYPING_TTL_MS,
  advanceWatermark,
  auctionViewState,
  blockErrorDetail,
  canDeleteForAll,
  canEditMessage,
  checkChatBlock,
  detectSafetyWarnings,
  extendedEndsAt,
  mergeSafetyWarnings,
  messageStatus,
  nextCallState,
  syncPlan,
  validateBid,
  type SendValue,
  type SignalValue,
} from './chat.mjs';

export interface EngineEvent {
  to: string; // user id, 'all', or 'others' (everyone except the actor)
  event: Record<string, unknown>;
}
export interface EngineResult {
  status: number;
  body: Record<string, unknown>;
  events: EngineEvent[];
}
export interface ChatCtx {
  db: D1Database;
  country: string;
  actorId: string;
  conversationId: string;
  now: number;
  allowedHosts: string[];
  // S11: chat media URLs are short-lived HMAC-signed Worker URLs
  // (chat-media.mjs), never permanent public R2 links. The signing
  // key rides ctx.env.SESSION_SIGNING_KEY; absent = url:null.
  // Worker env for the unified Phase 6 notification path (inbox +
  // phone/web push). Absent in direct-engine tests: inbox-only
  // fallback below preserves the old durable row.
  env?: Env;
}
export interface AuctionCtx {
  db: D1Database;
  country: string;
  actorId: string;
  listingId: string;
  now: number;
  allowedHosts: string[];
  env?: Env;
}

// missed_call / auction_outbid used to INSERT the inbox row directly
// inside the engine batch, so neither ever produced a phone/web push
// and both ignored preferences, mutes, quiet hours and delivery
// logging (chat_message already pushes via ChatDO pushChatMessage).
// Route them through phase6 notifyUser like offers/trade; dynamic
// import mirrors phase4/phase5 cycle guards. Best-effort: a
// notification failure never fails the call sweep or the bid after
// its main write landed. Without env (direct-engine tests) keep the
// old durable inbox insert so the row is never lost.
async function notifyChatEvent(
  env: Env | undefined, db: D1Database,
  input: { userId: string; country: string; kind: string; category: string;
    params: Record<string, unknown>; deepLink: string; dedupeKey: string;
    now: number },
): Promise<void> {
  try {
    if (env) {
      const { notifyUser } = await import('./phase6-notifications.ts');
      await notifyUser(env, db, {
        userId: input.userId, country: input.country, kind: input.kind,
        category: input.category, params: input.params,
        deepLink: input.deepLink, dedupeKey: input.dedupeKey,
      });
      return;
    }
    // Vacation pause (post-770 audit): this direct-insert fallback
    // must honor pause_notifications like notifyUser does; every
    // kind routed here (missed_call/auction_*) is non-essential.
    await db.prepare(
      'INSERT OR IGNORE INTO notifications (id, user_id, country_code, kind, ' +
      'title_key, body_key, params_json, deep_link, dedupe_key, created_at) ' +
      'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (' +
      'SELECT 1 FROM user_vacation_modes v WHERE v.user_id = ? ' +
      'AND v.country_code = ? AND v.active = 1 ' +
      'AND v.pause_notifications = 1 AND v.ends_at > ?) ' +
      'AND NOT EXISTS (SELECT 1 FROM conversation_participants p ' +
      'WHERE p.conversation_id = ? AND p.user_id = ? ' +
      'AND p.muted_until > ?)',
    ).bind(
      crypto.randomUUID(), input.userId, input.country, input.kind,
      `notifications.${input.kind}.title`,
      `notifications.${input.kind}.body`,
      JSON.stringify(input.params), input.deepLink, input.dedupeKey,
      input.now, input.userId, input.country, input.now,
      typeof input.params.conversation_id === 'string'
        ? input.params.conversation_id : '', input.userId, input.now,
    ).run();
  } catch { /* best-effort; main write already landed */ }
}

const ok = (body: Record<string, unknown>, events: EngineEvent[] = [], status = 200): EngineResult =>
  ({ status, body, events });
const err = (
  status: number, code: string, extra: Record<string, unknown> = {},
): EngineResult => {
  let body: Record<string, unknown>;
  try {
    const raw: unknown = errorBody(code, code, extra);
    body = isPlainObj(raw) && typeof raw.detail === 'string'
      && raw.detail.length <= 128 ? raw : { detail: code, code, ...extra };
  } catch { body = { detail: code, code, ...extra }; }
  return { status, body, events: [] };
};
const notFound = (what: string): EngineResult => err(404, `${what}_not_found`);
const internalError = (): EngineResult => err(500, 'internal_error');

const INVISIBLE_RE =
  /[\u0000-\u0020\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
// Text keeps tab/newline/carriage-return; every other control,
// zero-width and bidi-override character is stripped before storage.
const TEXT_CTRL_RE =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;
const cleanId = (raw: unknown, max = 128): string | null =>
  typeof raw === 'string' && raw.length >= 1 && raw.length <= max &&
  !INVISIBLE_RE.test(raw) && !raw.includes('/') && !raw.includes('\\')
    ? raw : null;
const clientIdOk = (raw: unknown): raw is string =>
  typeof raw === 'string' && raw.length >= 8 && raw.length <= 128 &&
  cleanId(raw) !== null;
const COUNTRY_RE = /^[A-Z]{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const isPlainObj = (raw: unknown): raw is Record<string, unknown> =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw);
const boundedStr = (raw: unknown, max: number): raw is string =>
  typeof raw === 'string' && raw.length <= max;
const intRange = (raw: unknown, min: number, max: number): raw is number =>
  typeof raw === 'number' && Number.isInteger(raw) && raw >= min && raw <= max;
const tsOk = (raw: unknown): raw is number => intRange(raw, 0, 4102444800000);
const optTsOk = (raw: unknown): boolean =>
  raw === null || raw === undefined || tsOk(raw);
const seqOk = (raw: unknown): raw is number => intRange(raw, 0, 1e12);
const moneyOk = (raw: unknown): raw is number => intRange(raw, 0, 9e15);
const optMoneyOk = (raw: unknown): boolean =>
  raw === null || raw === undefined || moneyOk(raw);
const optCleanId = (raw: unknown): boolean =>
  raw === null || raw === undefined || cleanId(raw) !== null;
const stripText = (text: string): string => text.replace(TEXT_CTRL_RE, '');
const cleanText = (raw: unknown): string =>
  typeof raw === 'string' ? stripText(raw) : '';
const idOrEmpty = (raw: unknown): string => cleanId(raw) ?? '';
const optIdOrNull = (raw: unknown): string | null =>
  raw === null || raw === undefined ? null : cleanId(raw);
const tsOrNull = (raw: unknown): number | null => (tsOk(raw) ? raw : null);

/** Deep-clean a JSON-ish payload: bounded depth/width/strings, finite
 *  numbers only, control/bidi stripped. Returns null when the value
 *  cannot be represented safely (circular, BigInt, function, ...). */
function cleanValue(raw: unknown, depth = 0, maxStr = 1000): unknown {
  if (raw === null || typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string') {
    return raw.length <= maxStr ? stripText(raw) : null;
  }
  if (depth >= 5) return null;
  if (Array.isArray(raw)) {
    if (raw.length > 200) return null;
    const out: unknown[] = [];
    for (const v of raw) {
      const c = cleanValue(v, depth + 1, maxStr);
      if (c === null && v !== null) return null;
      out.push(c);
    }
    return out;
  }
  if (isPlainObj(raw)) {
    const entries = Object.entries(raw);
    if (entries.length > 64) return null;
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      if (k.length > 128 || INVISIBLE_RE.test(k)) return null;
      const c = cleanValue(v, depth + 1, maxStr);
      if (c === null && v !== null) return null;
      out[k] = c;
    }
    return out;
  }
  return null;
}
function payloadOf(raw: unknown, maxBytes = 16384): Record<string, unknown> | null {
  if (!isPlainObj(raw)) return null;
  const cleaned = cleanValue(raw);
  if (!isPlainObj(cleaned)) return null;
  try {
    return JSON.stringify(cleaned).length <= maxBytes ? cleaned : null;
  } catch { return null; }
}

const WARNING_CODES = new Set([
  'payment_link', 'qr_code', 'otp_code', 'advance_payment',
  'off_platform_early',
]);
function warningsSafe(raw: unknown): { code: string; severity: string }[] | null {
  if (!Array.isArray(raw) || raw.length > 10) return null;
  const out: { code: string; severity: string }[] = [];
  for (const w of raw) {
    if (!isPlainObj(w) || typeof w.code !== 'string'
      || !WARNING_CODES.has(w.code)) return null;
    out.push({ code: w.code,
      severity: boundedStr(w.severity, 32) ? w.severity : 'high' });
  }
  return out;
}
const reactionsSafe = (
  raw: unknown,
): { user_id: string; emoji: string }[] => {
  if (!Array.isArray(raw)) return [];
  const out: { user_id: string; emoji: string }[] = [];
  const seen = new Set<string>();
  for (const r of raw.slice(0, 200)) {
    if (!isPlainObj(r) || cleanId(r.user_id) === null
      || !boundedStr(r.emoji, 16) || r.emoji.length < 1
      || INVISIBLE_RE.test(r.emoji) || seen.has(r.user_id as string)) continue;
    seen.add(r.user_id as string);
    out.push({ user_id: r.user_id as string, emoji: r.emoji });
  }
  return out;
};

const dbShapeOk = (db: unknown): boolean =>
  isPlainObj(db) &&
  typeof (db as { prepare?: unknown }).prepare === 'function' &&
  typeof (db as { batch?: unknown }).batch === 'function';
const hostsOk = (raw: unknown): boolean =>
  Array.isArray(raw) && raw.length <= 32 && raw.every((h) =>
    boundedStr(h, 253) && h.length >= 1 && !INVISIBLE_RE.test(h));
type CtxVerdict = 'notfound' | 'internal' | null;
function chatCtxVerdict(ctx: ChatCtx): CtxVerdict {
  if (!isPlainObj(ctx)) return 'internal';
  if (cleanId(ctx.actorId) === null || cleanId(ctx.conversationId) === null
    || typeof ctx.country !== 'string' || !COUNTRY_RE.test(ctx.country)) {
    return 'notfound';
  }
  if (!dbShapeOk(ctx.db) || !tsOk(ctx.now) || ctx.now <= 0
    || !hostsOk(ctx.allowedHosts)) return 'internal';
  return null;
}
function auctionCtxVerdict(ctx: AuctionCtx): CtxVerdict {
  if (!isPlainObj(ctx)) return 'internal';
  if (cleanId(ctx.actorId) === null || cleanId(ctx.listingId) === null
    || typeof ctx.country !== 'string' || !COUNTRY_RE.test(ctx.country)) {
    return 'notfound';
  }
  if (!dbShapeOk(ctx.db) || !tsOk(ctx.now) || ctx.now <= 0
    || !hostsOk(ctx.allowedHosts)) return 'internal';
  return null;
}
/** Final containment: a malformed result shape or any throw becomes a
 *  clean 500 instead of leaking into the Durable Object / socket. */
function resultOk(r: unknown): r is EngineResult {
  if (!isPlainObj(r) || !intRange(r.status, 100, 599)
    || !isPlainObj(r.body) || !Array.isArray(r.events)
    || r.events.length > 1000) return false;
  for (const e of r.events as unknown[]) {
    if (!isPlainObj(e) || !isPlainObj(e.event)
      || !(e.to === 'all' || e.to === 'others' || cleanId(e.to) !== null)) {
      return false;
    }
  }
  try {
    return JSON.stringify(r.body).length <= 4_000_000
      && JSON.stringify(r.events).length <= 4_000_000;
  } catch { return false; }
}
function contain<A extends unknown[]>(
  fn: (...args: A) => Promise<EngineResult>,
): (...args: A) => Promise<EngineResult> {
  return async (...args: A) => {
    try {
      const r = await fn(...args);
      return resultOk(r) ? r : internalError();
    } catch { return internalError(); }
  };
}
/** checkChatBlock verdict with shape containment; null = helper lied. */
function blockVerdict(
  text: string, allowedHosts: string[],
): { blocked: boolean; codes: string[];
  raw: Parameters<typeof blockErrorDetail>[0] } | null {
  const raw: unknown = checkChatBlock(text, allowedHosts);
  if (!isPlainObj(raw) || typeof raw.blocked !== 'boolean'
    || !Array.isArray(raw.codes) || raw.codes.length > 3
    || !raw.codes.every((c) => typeof c === 'string'
      && ['external_link', 'phone_number', 'otp_code'].includes(c))) {
    return null;
  }
  if (raw.blocked && raw.codes.length === 0) return null;
  return { blocked: raw.blocked, codes: raw.codes as string[],
    raw: raw as unknown as Parameters<typeof blockErrorDetail>[0] };
}
function blockedResult(
  verdict: { blocked: boolean; codes: string[];
    raw: Parameters<typeof blockErrorDetail>[0] },
  blockEventId?: string,
): EngineResult {
  let detail: Record<string, unknown> = {};
  try {
    const raw: unknown = blockErrorDetail(verdict.raw);
    if (isPlainObj(raw)) {
      const cleaned = payloadOf(raw, 8192);
      if (cleaned) detail = cleaned;
    }
  } catch { detail = {}; }
  // Name the exact block event so the appeal binds to it, not to
  // whatever block happens to be latest when the user taps appeal.
  if (blockEventId) detail = { ...detail, block_event_id: blockEventId };
  return {
    status: 422,
    body: err(422, 'chat_message_blocked', detail).body,
    events: [],
  };
}

/** Approved-appeal allowlist: exact-text-hash only, bounded uses,
 *  expiring. Peek here; consume atomically just before the message
 *  insert so a later validation failure never burns the allowance.
 *  Pre-0051 DBs have no table: fail closed (still blocked). */
async function allowlistPeek(
  db: D1Database, country: string, userId: string, textHash: string, now: number,
): Promise<string | null> {
  try {
    const row = await db.prepare(
      'SELECT id FROM chat_block_allowlist WHERE country_code = ? AND user_id = ? ' +
      'AND text_hash = ? AND uses < max_uses AND expires_at > ? ' +
      'ORDER BY created_at ASC LIMIT 1',
    ).bind(country, userId, textHash, now).first<{ id: string }>();
    return isPlainObj(row) && cleanId(row.id) !== null ? row.id : null;
  } catch { return null; }
}
async function allowlistConsume(
  db: D1Database, allowlistId: string, now: number,
): Promise<boolean> {
  try {
    const res: unknown = await db.prepare(
      'UPDATE chat_block_allowlist SET uses = uses + 1 ' +
      'WHERE id = ? AND uses < max_uses AND expires_at > ?',
    ).bind(allowlistId, now).run();
    const changes = isPlainObj(res) && isPlainObj(res.meta)
      ? res.meta.changes : undefined;
    return changes === 1;
  } catch { return false; }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** ONE allowlist text normalization for every surface (S08):
 *  strip control/bidi characters, then trim. Send/edit used to
 *  hash strip-only text while the auction room hashed
 *  strip+trim and forwards hashed the stored body, so the same
 *  approved text could spend its allowance on one surface and
 *  stay blocked on another. Block events now always store the
 *  normalized hash, so a newly approved appeal is spendable
 *  identically on send, edit, forward, auction room and the
 *  guardian pre-check. */
export const normalizeAllowlistText = (text: string): string =>
  stripText(text).trim();

/** The hash a NEW block event (and therefore a newly approved
 *  allowlist row) carries for this text. */
export async function allowlistTextHash(text: string): Promise<string> {
  return sha256Hex(normalizeAllowlistText(text));
}

/** Candidate hashes for matching an EXISTING allowlist/block
 *  row: the unified strip+trim hash first, then the legacy
 *  forms older rows may carry (strip-only from send/edit,
 *  raw as typed from the appeal-by-text path). A different
 *  text still matches none of them. */
export async function allowlistTextHashes(
  text: string,
): Promise<string[]> {
  const forms = [normalizeAllowlistText(text), stripText(text), text];
  const hashes: string[] = [];
  for (const form of forms) {
    const hash = await sha256Hex(form);
    if (!hashes.includes(hash)) hashes.push(hash);
  }
  return hashes;
}

/** Allowlist lookup for one exact text under the unified
 *  normalization, with legacy-hash fallback (see
 *  allowlistTextHashes). Shared by send, edit, forward,
 *  auction-room and guardian paths: every surface that runs
 *  the same hard block honors the same approved appeal.
 *  Peek only -- the allowance is consumed once, by row id,
 *  via allowlistConsume's conditional UPDATE (uses <
 *  max_uses) just before the write lands, so whichever
 *  candidate form matched is the row that gets spent. */
export async function allowlistPeekForText(
  db: D1Database, country: string, userId: string,
  text: string, now: number,
): Promise<string | null> {
  for (const hash of await allowlistTextHashes(text)) {
    const id = await allowlistPeek(db, country, userId, hash, now);
    if (id !== null) return id;
  }
  return null;
}

/** Record an appealable block event (edit / forward / room
 *  paths; send records its own inline). Returns the event id
 *  for the blocked response, or undefined when the insert
 *  itself fails -- the block still stands either way.
 *  Repeated blocks queue the human fraud review exactly like
 *  the send path (never an auto-ban). */
async function recordBlockEvent(
  db: D1Database, input: {
    country: string; senderId: string;
    receiverId: string | null; conversationId: string | null;
    codes: string[]; text: string; now: number;
  },
): Promise<string | undefined> {
  try {
    const blockEventId = crypto.randomUUID();
    await db.prepare(
      'INSERT INTO chat_block_events (id, country_code, sender_id, receiver_id, ' +
      'conversation_id, codes_json, text_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      blockEventId, input.country, input.senderId,
      input.receiverId, input.conversationId,
      JSON.stringify(input.codes),
      await allowlistTextHash(input.text), input.now,
    ).run();
    try {
      const recent = await db.prepare(
        'SELECT COUNT(*) AS n FROM chat_block_events WHERE country_code = ? ' +
        'AND sender_id = ? AND created_at >= ?',
      ).bind(input.country, input.senderId,
        input.now - 30 * 86400_000)
        .first<{ n: number }>();
      if (isPlainObj(recent) && typeof recent.n === 'number' &&
          recent.n >= 3) {
        const { evaluateFraud } = await import('./phase5-trust.ts');
        await evaluateFraud(db, input.country, input.senderId);
      }
    } catch { /* human queue retry on next event */ }
    return blockEventId;
  } catch { return undefined; }
}
const parseJson = <T>(raw: string | null, fallback: T): T => {
  if (typeof raw !== 'string' || raw.length > 131072) return fallback;
  try { return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
};
const payloadJsonSafe = (raw: unknown): Record<string, unknown> => {
  const parsed: unknown = parseJson(
    typeof raw === 'string' ? raw : null, {});
  return payloadOf(parsed) ?? {};
};
const warningsJsonSafe = (raw: unknown): { code: string; severity: string }[] => {
  const parsed: unknown = parseJson(
    typeof raw === 'string' ? raw : null, []);
  return warningsSafe(parsed) ?? [];
};

// --- Row shapes -------------------------------------------------------------
export interface ConversationRow {
  id: string; country_code: string; listing_id: string | null; kind: string;
  last_seq: number; last_message_at: number | null;
  safety_warnings_json: string; safety_warning_count: number;
  created_at: number; updated_at: number; dedupe_key: string | null;
}
export interface ParticipantRow {
  conversation_id: string; user_id: string; role: string;
  last_delivered_seq: number; last_read_seq: number;
  muted_until: number | null; archived_at: number | null;
  pinned_at: number | null; cleared_before_seq: number;
  joined_at: number; left_at: number | null;
}
export interface MessageRow {
  id: string; conversation_id: string; country_code: string;
  sender_id: string; client_msg_id: string; seq: number; kind: string;
  body: string; media_id: string | null; reply_to_id: string | null;
  forwarded_from_id: string | null; payload_json: string;
  safety_warnings_json: string; edited_at: number | null;
  deleted_for_all_at: number | null; created_at: number;
}
export interface CallRow {
  id: string; country_code: string; conversation_id: string;
  listing_id: string | null; caller_id: string; callee_id: string;
  kind: string; state: string; client_call_id: string;
  last_signal_seq: number; end_reason: string | null;
  created_at: number; answered_at: number | null; ended_at: number | null;
}
export interface AuctionRow {
  id: string; listing_id: string; country_code: string; seller_id: string;
  start_price_minor: number; min_increment_minor: number;
  buy_now_price_minor: number | null; reserve_price_minor: number | null;
  currency_code: string; current_price_minor: number | null;
  current_winner_id: string | null; bid_count: number; status: string;
  starts_at: number; ends_at: number; extended_until: number | null;
  extension_count: number; room_live: number; last_room_seq: number;
  created_at: number; updated_at: number;
}

const MESSAGE_KINDS = new Set([
  'text', 'image', 'video', 'audio', 'document', 'location', 'system',
]);
const CALL_STATES = new Set([
  'ringing', 'accepted', 'rejected', 'missed', 'cancelled', 'ended',
  'failed',
]);
const AUCTION_STATUSES = new Set([
  'scheduled', 'live', 'ended', 'sold', 'cancelled',
]);
function convoOk(r: unknown): r is ConversationRow {
  return isPlainObj(r) && cleanId(r.id) !== null
    && typeof r.country_code === 'string' && COUNTRY_RE.test(r.country_code)
    && optCleanId(r.listing_id)
    && boundedStr(r.kind, 32) && seqOk(r.last_seq)
    && optTsOk(r.last_message_at)
    && boundedStr(r.safety_warnings_json, 16384)
    && intRange(r.safety_warning_count, 0, 1e9)
    && tsOk(r.created_at) && tsOk(r.updated_at)
    && (r.dedupe_key === null || r.dedupe_key === undefined
      || boundedStr(r.dedupe_key, 256));
}
function participantOk(r: unknown): r is ParticipantRow {
  return isPlainObj(r) && cleanId(r.conversation_id) !== null
    && cleanId(r.user_id) !== null && boundedStr(r.role, 32)
    && seqOk(r.last_delivered_seq) && seqOk(r.last_read_seq)
    && optTsOk(r.muted_until) && optTsOk(r.archived_at)
    && optTsOk(r.pinned_at) && seqOk(r.cleared_before_seq)
    && tsOk(r.joined_at) && optTsOk(r.left_at);
}
function messageOk(r: unknown): r is MessageRow {
  return isPlainObj(r) && cleanId(r.id) !== null
    && cleanId(r.conversation_id) !== null
    && typeof r.country_code === 'string' && COUNTRY_RE.test(r.country_code)
    && cleanId(r.sender_id) !== null && cleanId(r.client_msg_id) !== null
    && intRange(r.seq, 1, 1e12)
    && typeof r.kind === 'string' && MESSAGE_KINDS.has(r.kind)
    && boundedStr(r.body, 4000)
    && optCleanId(r.media_id) && optCleanId(r.reply_to_id)
    && optCleanId(r.forwarded_from_id)
    && boundedStr(r.payload_json, 131072)
    && boundedStr(r.safety_warnings_json, 16384)
    && optTsOk(r.edited_at) && optTsOk(r.deleted_for_all_at)
    && tsOk(r.created_at);
}
function callOk(r: unknown): r is CallRow {
  return isPlainObj(r) && cleanId(r.id) !== null
    && typeof r.country_code === 'string' && COUNTRY_RE.test(r.country_code)
    && cleanId(r.conversation_id) !== null && optCleanId(r.listing_id)
    && cleanId(r.caller_id) !== null && cleanId(r.callee_id) !== null
    && (r.kind === 'audio' || r.kind === 'video')
    && typeof r.state === 'string' && CALL_STATES.has(r.state)
    && cleanId(r.client_call_id) !== null && seqOk(r.last_signal_seq)
    && (r.end_reason === null || r.end_reason === undefined
      || boundedStr(r.end_reason, 64))
    && tsOk(r.created_at) && optTsOk(r.answered_at) && optTsOk(r.ended_at);
}
function auctionOk(r: unknown): r is AuctionRow {
  return isPlainObj(r) && cleanId(r.id) !== null
    && cleanId(r.listing_id) !== null
    && typeof r.country_code === 'string' && COUNTRY_RE.test(r.country_code)
    && cleanId(r.seller_id) !== null
    && moneyOk(r.start_price_minor)
    && intRange(r.min_increment_minor, 1, 9e15)
    && optMoneyOk(r.buy_now_price_minor)
    && optMoneyOk(r.reserve_price_minor)
    && typeof r.currency_code === 'string'
    && CURRENCY_RE.test(r.currency_code)
    && optMoneyOk(r.current_price_minor) && optCleanId(r.current_winner_id)
    && seqOk(r.bid_count)
    && typeof r.status === 'string' && AUCTION_STATUSES.has(r.status)
    && tsOk(r.starts_at) && tsOk(r.ends_at) && optTsOk(r.extended_until)
    && intRange(r.extension_count, 0, 1000)
    && (r.room_live === 0 || r.room_live === 1)
    && seqOk(r.last_room_seq) && tsOk(r.created_at) && tsOk(r.updated_at);
}

export interface ChatMediaView {
  id: string; kind: string; url: string | null;
  thumb_url: string | null; mime_type: string | null;
  size_bytes: number | null; duration_ms: number | null;
  width: number | null; height: number | null;
}

export function messageView(
  row: MessageRow,
  reactions: { user_id: string; emoji: string }[] = [],
  status: string | null = null,
  media: ChatMediaView | null = null,
): Record<string, unknown> {
  const r: Record<string, unknown> = isPlainObj(row) ? row : {};
  const deleted = tsOk(r.deleted_for_all_at);
  return {
    id: idOrEmpty(r.id),
    conversation_id: idOrEmpty(r.conversation_id),
    country_code: typeof r.country_code === 'string'
      && COUNTRY_RE.test(r.country_code) ? r.country_code : '',
    sender_id: idOrEmpty(r.sender_id),
    client_msg_id: idOrEmpty(r.client_msg_id),
    seq: intRange(r.seq, 0, 1e12) ? r.seq : 0,
    kind: typeof r.kind === 'string' && MESSAGE_KINDS.has(r.kind)
      ? r.kind : 'text',
    text: deleted ? '' : cleanText(r.body).slice(0, 4000),
    media_id: deleted ? null : optIdOrNull(r.media_id),
    // Ready chat-scope media descriptor (url/thumb/mime/size) so the
    // recipient can render image/video/audio/document bubbles; the
    // media row itself stays owner-read-only via /api/media/{id}.
    media: deleted ? null : media,
    reply_to_id: optIdOrNull(r.reply_to_id),
    forwarded_from_id: optIdOrNull(r.forwarded_from_id),
    payload: deleted ? {} : payloadJsonSafe(r.payload_json),
    safety_warnings: warningsJsonSafe(r.safety_warnings_json),
    reactions: reactionsSafe(reactions),
    edited_at: tsOrNull(r.edited_at),
    deleted_for_all: deleted,
    status: status === 'sent' || status === 'delivered'
      || status === 'seen' ? status : null,
    created_at: tsOrNull(r.created_at) ?? 0,
  };
}

const CHAT_MEDIA_KINDS = new Set(['image', 'video', 'audio', 'document']);

/**
 * Batch-load ready chat-scope media descriptors for message views.
 * Country-fenced and scope-fenced: a listing/avatar/story row or a
 * foreign-country row never yields a descriptor here. URLs are
 * short-lived signed Worker URLs (S11); no signing key = url:null.
 */
export async function chatMediaViews(
  db: D1Database,
  country: string,
  mediaIds: (string | null | undefined)[],
  signingKey: string | null | undefined,
  now: number = Date.now(),
): Promise<Map<string, ChatMediaView>> {
  const out = new Map<string, ChatMediaView>();
  const ids = [...new Set(mediaIds.filter(
    (v): v is string => typeof v === 'string' && cleanId(v) !== null,
  ))].slice(0, 200);
  if (!ids.length || !COUNTRY_RE.test(country)) return out;
  // json_each: ids cap at 200; per-id binds + country exceed D1's
  // 100-parameter cap past 99 media ids in one page.
  const raw: unknown = await db.prepare(
    'SELECT id, kind, scope, status, mime_type, size_bytes, width, ' +
    'height, duration_ms, r2_key, thumb_r2_key FROM media_assets ' +
    'WHERE id IN (SELECT value FROM json_each(?)) AND country_code = ? ' +
    "AND scope = 'chat' AND status = 'ready' AND deleted_at IS NULL",
  ).bind(JSON.stringify(ids), country).all();
  if (!isPlainObj(raw) || !Array.isArray(raw.results)) return out;
  for (const r of (raw.results as unknown[]).slice(0, 200)) {
    if (!isPlainObj(r) || typeof r.id !== 'string' || !ids.includes(r.id)
      || typeof r.kind !== 'string' || !CHAT_MEDIA_KINDS.has(r.kind)
      || r.scope !== 'chat' || r.status !== 'ready') continue;
    const num = (v: unknown): number | null =>
      typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
    // Country fence: the R2 key itself must live under this country,
    // otherwise no signed URL is minted for a foreign asset.
    const keyOk = typeof r.r2_key === 'string'
      && r.r2_key.startsWith(`${country.toLowerCase()}/`);
    const thumbOk = typeof r.thumb_r2_key === 'string'
      && r.thumb_r2_key.startsWith(`${country.toLowerCase()}/`);
    out.set(r.id, {
      id: r.id,
      kind: r.kind,
      url: keyOk ? await signChatMediaUrl(signingKey, r.id, 'main', now, country) : null,
      thumb_url: thumbOk
        ? await signChatMediaUrl(signingKey, r.id, 'thumb', now, country) : null,
      mime_type: boundedStr(r.mime_type, 128) && r.mime_type
        ? r.mime_type : null,
      size_bytes: num(r.size_bytes),
      duration_ms: num(r.duration_ms),
      width: num(r.width),
      height: num(r.height),
    });
  }
  return out;
}

export function callView(row: CallRow, viewerId: string): Record<string, unknown> {
  const r: Record<string, unknown> = isPlainObj(row) ? row : {};
  const viewer = cleanId(viewerId);
  const answered = tsOrNull(r.answered_at);
  const ended = tsOrNull(r.ended_at);
  return {
    id: idOrEmpty(r.id),
    country_code: typeof r.country_code === 'string'
      && COUNTRY_RE.test(r.country_code) ? r.country_code : '',
    conversation_id: idOrEmpty(r.conversation_id),
    listing_id: optIdOrNull(r.listing_id),
    caller_id: idOrEmpty(r.caller_id),
    callee_id: idOrEmpty(r.callee_id),
    direction: viewer !== null && r.caller_id === viewer
      ? 'outgoing' : 'incoming',
    peer_id: viewer !== null && r.caller_id === viewer
      ? idOrEmpty(r.callee_id) : idOrEmpty(r.caller_id),
    peer_name: boundedStr(r.peer_name, 200)
      ? stripText(r.peer_name) : null,
    kind: r.kind === 'video' ? 'video' : 'audio',
    hasVideo: r.kind === 'video',
    state: typeof r.state === 'string' && CALL_STATES.has(r.state)
      ? r.state : 'failed',
    missed: r.state === 'missed' && viewer !== null
      && r.callee_id === viewer,
    end_reason: boundedStr(r.end_reason, 64)
      ? stripText(r.end_reason) : null,
    created_at: tsOrNull(r.created_at) ?? 0,
    answered_at: answered,
    ended_at: ended,
    duration_ms: answered !== null && ended !== null && ended >= answered
      ? ended - answered : null,
  };
}

export function auctionView(row: AuctionRow, now: number): Record<string, unknown> {
  const r: Record<string, unknown> = isPlainObj(row) ? row : {};
  const safeNow = tsOk(now) ? now : 0;
  let state: Record<string, unknown> | null = null;
  try {
    const raw: unknown = auctionViewState(row, safeNow);
    if (isPlainObj(raw)) state = raw;
  } catch { state = null; }
  const rowStatus = typeof r.status === 'string'
    && AUCTION_STATUSES.has(r.status) ? r.status : 'cancelled';
  const moneyOrNull = (v: unknown): number | null =>
    moneyOk(v) ? v : null;
  return {
    id: idOrEmpty(r.id),
    listing_id: idOrEmpty(r.listing_id),
    country_code: typeof r.country_code === 'string'
      && COUNTRY_RE.test(r.country_code) ? r.country_code : '',
    seller_id: idOrEmpty(r.seller_id),
    status: state && typeof state.status === 'string'
      && AUCTION_STATUSES.has(state.status) ? state.status : rowStatus,
    ended: state && typeof state.ended === 'boolean'
      ? state.ended : rowStatus === 'ended' || rowStatus === 'sold'
        || rowStatus === 'cancelled',
    reserve_met: state && typeof state.reserve_met === 'boolean'
      ? state.reserve_met : true,
    seconds_left: state && intRange(state.seconds_left, 0, 1e9)
      ? state.seconds_left : 0,
    currency_code: typeof r.currency_code === 'string'
      && CURRENCY_RE.test(r.currency_code) ? r.currency_code : '',
    start_price_minor: moneyOk(r.start_price_minor)
      ? r.start_price_minor : 0,
    min_increment_minor: intRange(r.min_increment_minor, 0, 9e15)
      ? r.min_increment_minor : 0,
    buy_now_price_minor: moneyOrNull(r.buy_now_price_minor),
    current_price_minor: moneyOrNull(r.current_price_minor),
    // S04 privacy: the raw winner/bidder id never leaves the server.
    // Clients get has_winner + a masked name (filled by routes that
    // can join users) and learn "is it me" from their own bid replay.
    has_winner: optIdOrNull(r.current_winner_id) !== null,
    winner_masked_name: null,
    has_reserve: moneyOrNull(r.reserve_price_minor) !== null,
    minimum_next_bid_minor: moneyOk(r.current_price_minor)
      ? (r.current_price_minor as number)
        + (intRange(r.min_increment_minor, 0, 9e15)
          ? (r.min_increment_minor as number) : 0)
      : (moneyOk(r.start_price_minor) ? r.start_price_minor : 0),
    // Display aliases (major units) the web/mobile panels read; the
    // *_minor fields above stay canonical for every write.
    starting_bid: minorToMajor(moneyOk(r.start_price_minor)
      ? (r.start_price_minor as number) : 0, r.currency_code as string),
    current_bid: moneyOrNull(r.current_price_minor) === null
      ? null : minorToMajor(r.current_price_minor as number,
          r.currency_code as string),
    min_increment: minorToMajor(intRange(r.min_increment_minor, 0, 9e15)
      ? (r.min_increment_minor as number) : 0, r.currency_code as string),
    buy_now_price: moneyOrNull(r.buy_now_price_minor) === null
      ? null : minorToMajor(r.buy_now_price_minor as number,
          r.currency_code as string),
    bid_count: seqOk(r.bid_count) ? r.bid_count : 0,
    room_live: r.room_live === 1,
    starts_at: tsOrNull(r.starts_at) ?? 0,
    ends_at: tsOrNull(r.ends_at) ?? 0,
    auction_end_at: tsOrNull(r.ends_at)
      ? new Date(r.ends_at as number).toISOString() : null,
    extended_until: tsOrNull(r.extended_until),
    extension_count: intRange(r.extension_count, 0, 1000)
      ? r.extension_count : 0,
  };
}

// --- Conversation loading ---------------------------------------------------
async function loadConversation(
  db: D1Database, country: string, conversationId: string,
): Promise<{ convo: ConversationRow; participants: ParticipantRow[] } | null> {
  const convo = await db.prepare(
    'SELECT * FROM conversations WHERE id = ? AND country_code = ?',
  ).bind(conversationId, country).first<ConversationRow>();
  if (!convo) return null;
  if (!convoOk(convo) || convo.id !== conversationId
    || convo.country_code !== country) return null;
  const raw: unknown = await db.prepare(
    'SELECT * FROM conversation_participants WHERE conversation_id = ?',
  ).bind(conversationId).all<ParticipantRow>();
  if (!isPlainObj(raw) || !Array.isArray(raw.results)) {
    throw new Error('internal_error');
  }
  const seen = new Set<string>();
  const participants = (raw.results as unknown[])
    .filter((p): p is ParticipantRow => participantOk(p)
      && p.conversation_id === conversationId
      && !seen.has(p.user_id) && (seen.add(p.user_id), true))
    .slice(0, 100);
  return { convo, participants };
}

const participantOf = (
  participants: ParticipantRow[], userId: string,
): ParticipantRow | undefined =>
  participants.find((p) => p.user_id === userId && p.left_at === null);

async function blockedBetween(
  db: D1Database, country: string, a: string, b: string,
): Promise<boolean> {
  const row = await db.prepare(
    'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
    '((blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?))',
  ).bind(country, a, b, b, a).first<{ x: number }>();
  // Fail closed: any non-null row (even a malformed one) means blocked.
  return row !== null && row !== undefined;
}

/** Post-772 audit: a user block was enforced on send + call only, so
 *  the blocked pair still exchanged live contact signals -- reactions,
 *  edits, typing, presence, read/delivered receipts. One gate for the
 *  conversation peer, shared by the engine and the DO. Fail closed on
 *  any matching row, exactly like blockedBetween. */
export async function blockedWithPeer(
  db: D1Database, country: string, conversationId: string,
  actorId: string,
): Promise<boolean> {
  const row = await db.prepare(
    'SELECT 1 AS x FROM conversation_participants p ' +
    'JOIN blocks b ON b.country_code = ? AND ' +
    '((b.blocker_id = ? AND b.blocked_id = p.user_id) OR ' +
    '(b.blocker_id = p.user_id AND b.blocked_id = ?)) ' +
    'WHERE p.conversation_id = ? AND p.user_id <> ? LIMIT 1',
  ).bind(country, actorId, actorId, conversationId, actorId)
    .first<{ x: number }>();
  return row !== null && row !== undefined;
}

export interface CreateConvoSpec {
  otherId: string;
  listingId: string | null;
  actorRole: string;
  otherRole: string;
  dedupeKey: string;
}

/** Create the conversation + participants if this DO's conversation does
 *  not exist yet (first send / first call). Idempotent: the id and the
 *  dedupe_key are both deterministic, and this runs serialized. */
type LoadedConvo = { convo: ConversationRow; participants: ParticipantRow[] };
function createSpecOk(ctx: ChatCtx, create: unknown): create is CreateConvoSpec {
  return isPlainObj(create) && cleanId(create.otherId) !== null
    && create.otherId !== ctx.actorId && optCleanId(create.listingId)
    && boundedStr(create.actorRole, 32) && create.actorRole.length >= 1
    && !INVISIBLE_RE.test(create.actorRole)
    && boundedStr(create.otherRole, 32) && create.otherRole.length >= 1
    && !INVISIBLE_RE.test(create.otherRole)
    && boundedStr(create.dedupeKey, 256) && create.dedupeKey.length >= 1
    && !INVISIBLE_RE.test(create.dedupeKey);
}
async function ensureConversation(
  ctx: ChatCtx, create: CreateConvoSpec | null,
): Promise<LoadedConvo | null | 'invalid_create'> {
  const existing = await loadConversation(ctx.db, ctx.country, ctx.conversationId);
  if (existing) return existing;
  if (!create) return null;
  if (!createSpecOk(ctx, create)) return 'invalid_create';
  await ctx.db.batch([
    ctx.db.prepare(
      'INSERT INTO conversations (id, country_code, listing_id, kind, last_seq, ' +
      'last_message_at, created_at, updated_at, dedupe_key) ' +
      "VALUES (?, ?, ?, 'direct', 0, NULL, ?, ?, ?)",
    ).bind(ctx.conversationId, ctx.country, create.listingId, ctx.now, ctx.now, create.dedupeKey),
    ctx.db.prepare(
      'INSERT INTO conversation_participants (conversation_id, user_id, role, joined_at) ' +
      'VALUES (?, ?, ?, ?)',
    ).bind(ctx.conversationId, ctx.actorId, create.actorRole, ctx.now),
    ctx.db.prepare(
      'INSERT INTO conversation_participants (conversation_id, user_id, role, joined_at) ' +
      'VALUES (?, ?, ?, ?)',
    ).bind(ctx.conversationId, create.otherId, create.otherRole, ctx.now),
  ]);
  const loaded = await loadConversation(ctx.db, ctx.country, ctx.conversationId);
  if (!loaded) throw new Error('internal_error');
  return loaded;
}

// --- Seller auto-reply ------------------------------------------------------
// Post-774 audit: the web+mobile "auto-reply on availability
// question" toggle saved seller_auto_replies (CRUD + preview in
// groupc-routes) but no send path ever read it, so an enabled seller
// never auto-replied -- the legacy _maybe_auto_reply hook was lost
// in the Workers port. Legacy semantics restored: buyer text that
// asks availability on a listing conversation, seller opt-in only,
// 24h cooldown per conversation, message marked auto_reply in its
// payload, best-effort (never fails the buyer's send). The rendered
// template passes the same hard link/phone guard as a manual send,
// so an auto-reply can never leak contact details the guard blocks.
const AVAILABILITY_RE =
  /(متاح|موجود|لسه|لسا|هل.*متوفر|متوفر|available|still\s+there|is\s+it\s+available|مباع|انباع)/i;
const AUTO_REPLY_COOLDOWN_MS = 24 * 3600_000;

async function maybeAutoReply(
  ctx: ChatCtx,
  convo: ConversationRow,
  participants: ParticipantRow[],
  send: SendValue,
  buyerSeq: number,
  buyerMessageId: string,
): Promise<Record<string, unknown> | null> {
  try {
    if (send.kind !== 'text' || !convo.listing_id) return null;
    if (!AVAILABILITY_RE.test(send.text.slice(0, 500))) return null;
    const seller = participants.find(
      (p) => p.user_id !== ctx.actorId && p.left_at === null);
    if (!seller) return null;
    const listing = await ctx.db.prepare(
      'SELECT l.seller_id, l.title, l.price_minor, ' +
      'loc.name_ar AS city_name FROM listings l ' +
      'LEFT JOIN locations loc ON loc.id = l.city_id ' +
      'AND loc.country_code = l.country_code ' +
      'WHERE l.id = ? AND l.country_code = ? AND l.deleted_at IS NULL',
    ).bind(convo.listing_id, ctx.country).first<{
      seller_id: string; title: string;
      price_minor: number | null; city_name: string | null;
    }>();
    // Only the listing's own seller auto-replies, in this country.
    if (!listing || !isPlainObj(listing)
      || listing.seller_id !== seller.user_id
      || !boundedStr(listing.title, 500)) return null;
    const config = await ctx.db.prepare(
      'SELECT enabled, template FROM seller_auto_replies ' +
      'WHERE user_id = ? AND country_code = ?',
    ).bind(seller.user_id, ctx.country)
      .first<{ enabled: number; template: string }>();
    if (!config || !isPlainObj(config) || config.enabled !== 1
      || !boundedStr(config.template, 500)
      || config.template.trim().length < 5) return null;
    const recent = await ctx.db.prepare(
      'SELECT 1 AS x FROM messages WHERE conversation_id = ? ' +
      'AND sender_id = ? AND created_at >= ? ' +
      "AND json_extract(payload_json, '$.auto_reply') = 1 LIMIT 1",
    ).bind(ctx.conversationId, seller.user_id,
      ctx.now - AUTO_REPLY_COOLDOWN_MS).first<{ x: number }>();
    if (recent !== null && recent !== undefined) return null;
    const rendered = stripText(renderAutoReply(config.template, {
      title: listing.title,
      price: minorToMajor(
        typeof listing.price_minor === 'number'
          ? listing.price_minor : null, ctx.country),
      city: typeof listing.city_name === 'string' ? listing.city_name : '',
    }));
    if (!rendered) return null;
    const verdict = blockVerdict(rendered, ctx.allowedHosts);
    if (!verdict || verdict.blocked) return null;
    const warnings = warningsSafe(
      detectSafetyWarnings(rendered, buyerSeq + 1));
    if (!warnings) return null;
    const seq = buyerSeq + 1;
    if (!seqOk(seq)) return null;
    const id = crypto.randomUUID();
    const buyer = participants.find((p) => p.user_id === ctx.actorId);
    const buyerMuted = typeof buyer?.muted_until === 'number'
      && buyer.muted_until > ctx.now;
    await ctx.db.batch([
      ctx.db.prepare(
        'INSERT INTO messages (id, conversation_id, country_code, sender_id, ' +
        'client_msg_id, seq, kind, body, media_id, reply_to_id, ' +
        'forwarded_from_id, payload_json, safety_warnings_json, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?)',
      ).bind(
        id, ctx.conversationId, ctx.country, seller.user_id,
        `auto-reply:${buyerMessageId}`, seq, 'text', rendered,
        JSON.stringify({ auto_reply: true }),
        JSON.stringify(warnings), ctx.now,
      ),
      ctx.db.prepare(
        'UPDATE conversations SET last_seq = ?, last_message_at = ?, ' +
        'updated_at = ? WHERE id = ? AND country_code = ?',
      ).bind(seq, ctx.now, ctx.now, ctx.conversationId, ctx.country),
      // The seller's own (auto) message is delivered+read for them;
      // the thread un-archives for the buyer like any new message.
      ctx.db.prepare(
        'UPDATE conversation_participants SET ' +
        'last_delivered_seq = MAX(last_delivered_seq, ?), ' +
        'last_read_seq = MAX(last_read_seq, ?), archived_at = NULL ' +
        'WHERE conversation_id = ? AND user_id = ?',
      ).bind(seq, seq, ctx.conversationId, seller.user_id),
      ctx.db.prepare(
        'UPDATE conversation_participants SET archived_at = NULL ' +
        'WHERE conversation_id = ? AND user_id = ? ' +
        'AND archived_at IS NOT NULL',
      ).bind(ctx.conversationId, ctx.actorId),
      // Buyer inbox notification, gated exactly like a manual chat
      // message (conversation mute + vacation pause in the insert).
      ...(buyerMuted ? [] : [ctx.db.prepare(
        'INSERT OR IGNORE INTO notifications (id, user_id, country_code, kind, ' +
        'title_key, body_key, params_json, deep_link, dedupe_key, created_at) ' +
        'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (' +
        'SELECT 1 FROM user_vacation_modes v WHERE v.user_id = ? ' +
        'AND v.country_code = ? AND v.active = 1 ' +
        'AND v.pause_notifications = 1 AND v.ends_at > ?)',
      ).bind(
        crypto.randomUUID(), ctx.actorId, ctx.country, 'chat_message',
        'notifications.chat_message.title', 'notifications.chat_message.body',
        JSON.stringify({
          conversation_id: ctx.conversationId,
          from_user_id: seller.user_id, message_id: id,
        }),
        `/chat?convo=${ctx.conversationId}`,
        `chat-msg:${id}:${ctx.actorId}`, ctx.now,
        ctx.actorId, ctx.country, ctx.now,
      )]),
    ]);
    const row = await ctx.db.prepare('SELECT * FROM messages WHERE id = ?')
      .bind(id).first<MessageRow>();
    if (!row || !messageOk(row) || row.id !== id
      || row.sender_id !== seller.user_id) return null;
    return messageView(row, [], 'sent', null);
  } catch { return null; }
}

// --- Send -------------------------------------------------------------------
async function sendMessageImpl(
  ctx: ChatCtx,
  sendRaw: SendValue,
  create: CreateConvoSpec | null,
): Promise<EngineResult> {
  const verdictCtx = chatCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('conversation');
  if (verdictCtx === 'internal') return internalError();
  if (!isPlainObj(sendRaw) || !clientIdOk(sendRaw.client_msg_id)
    || typeof sendRaw.kind !== 'string' || sendRaw.kind === 'system'
    || !MESSAGE_KINDS.has(sendRaw.kind)
    || typeof sendRaw.text !== 'string' || sendRaw.text.length > 4000
    || !optCleanId(sendRaw.media_id) || !optCleanId(sendRaw.reply_to_id)
    || !optCleanId(sendRaw.forwarded_from_id)) {
    return err(400, 'send_invalid');
  }
  const payloadClean = payloadOf(sendRaw.payload);
  if (!payloadClean) return err(400, 'send_invalid');
  // Server-derived payload keys can never be spoofed by the client.
  // auto_reply included: a buyer planting it would fake the label and
  // poison the seller auto-reply cooldown probe below.
  delete payloadClean.reply_quote;
  delete payloadClean.forwarded_from_name;
  delete payloadClean.auto_reply;
  const send: SendValue = {
    client_msg_id: sendRaw.client_msg_id,
    kind: sendRaw.kind,
    text: stripText(sendRaw.text),
    media_id: sendRaw.media_id ?? null,
    reply_to_id: sendRaw.reply_to_id ?? null,
    forwarded_from_id: sendRaw.forwarded_from_id ?? null,
    payload: payloadClean,
  } as SendValue;
  if (['image', 'video', 'audio', 'document'].includes(send.kind)
    && !send.media_id) return err(400, 'send_invalid');
  if (send.kind === 'text' && !send.text.trim()
    && !send.forwarded_from_id) return err(400, 'send_invalid');
  if (send.kind === 'location') {
    const lat = send.payload.lat;
    const lng = send.payload.lng;
    if (typeof lat !== 'number' || !Number.isFinite(lat)
      || lat < -90 || lat > 90 || typeof lng !== 'number'
      || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      return err(400, 'send_invalid');
    }
  }
  const loaded = await ensureConversation(ctx, create);
  if (loaded === 'invalid_create') return err(400, 'create_invalid');
  if (!loaded) return notFound('conversation');
  const { convo, participants } = loaded;
  const me = participantOf(participants, ctx.actorId);
  if (!me) return notFound('conversation');
  const other = participants.find((p) => p.user_id !== ctx.actorId);

  // Dedupe first: a retry of an already-stored send returns the same row
  // even if the pair has since blocked each other (it already landed).
  const existing = await ctx.db.prepare(
    'SELECT * FROM messages WHERE sender_id = ? AND client_msg_id = ?',
  ).bind(ctx.actorId, send.client_msg_id).first<MessageRow>();
  if (existing) {
    if (!messageOk(existing) || existing.sender_id !== ctx.actorId
      || existing.client_msg_id !== send.client_msg_id) {
      return err(409, 'client_msg_id_conflict');
    }
    // Full-content compare: reusing the key with a different media
    // payload (location coords, voice duration, ...), reply target
    // or forward source is a conflict, never a silent dedupe to the
    // first message. Server-derived payload keys (reply_quote /
    // forwarded_from_name, added at insert) are excluded.
    const storedPayload = ((): Record<string, unknown> | null => {
      try {
        const parsed: unknown = JSON.parse(existing.payload_json);
        if (!isPlainObj(parsed)) return null;
        const copy = { ...parsed };
        delete copy.reply_quote;
        delete copy.forwarded_from_name;
        return copy;
      } catch { return null; }
    })();
    const canonical = (v: unknown): string => {
      if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
      if (isPlainObj(v)) {
        return `{${Object.keys(v).sort()
          .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
          .join(',')}}`;
      }
      return JSON.stringify(v) ?? 'null';
    };
    const same = existing.conversation_id === ctx.conversationId
      && existing.country_code === ctx.country
      && existing.kind === send.kind
      && existing.body === send.text
      && (existing.media_id ?? null) === send.media_id
      && (existing.reply_to_id ?? null) === send.reply_to_id
      && (existing.forwarded_from_id ?? null) === send.forwarded_from_id
      && storedPayload !== null
      && canonical(storedPayload) === canonical(send.payload);
    if (!same) return err(409, 'client_msg_id_conflict');
    const dedupeMedia = await chatMediaViews(
      ctx.db, ctx.country, [existing.media_id], ctx.env?.SESSION_SIGNING_KEY, ctx.now);
    return ok({
      message: messageView(existing, [], null,
        existing.media_id ? dedupeMedia.get(existing.media_id) ?? null : null),
      deduped: true,
    });
  }

  if (other && await blockedBetween(ctx.db, ctx.country, ctx.actorId, other.user_id)) {
    return err(403, 'messaging_unavailable');
  }

  // Hard guard: external links / phone numbers / OTP never persist --
  // unless a human approved an appeal for this exact text (unified strip+trim hash),
  // which grants a bounded number of re-sends of that text only.
  let allowlistId: string | null = null;
  let blockedVerdict: ReturnType<typeof blockVerdict> = null;
  let forwardBlocked = false;
  if (send.text) {
    const verdict = blockVerdict(send.text, ctx.allowedHosts);
    if (!verdict) return internalError();
    if (verdict.blocked) {
      allowlistId = await allowlistPeekForText(
        ctx.db, ctx.country, ctx.actorId, send.text, ctx.now);
      if (allowlistId === null) {
        const blockEventId = crypto.randomUUID();
        await ctx.db.prepare(
          'INSERT INTO chat_block_events (id, country_code, sender_id, receiver_id, ' +
          'conversation_id, codes_json, text_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        ).bind(
          blockEventId, ctx.country, ctx.actorId, other?.user_id ?? null,
          ctx.conversationId, JSON.stringify(verdict.codes),
          await allowlistTextHash(send.text), ctx.now,
        ).run();
        // Proactive fraud queue (human review only, never auto-ban):
        // repeated guard blocks evaluate the account without waiting
        // for a report. Best-effort; never fails the block response.
        try {
          const recent = await ctx.db.prepare(
            'SELECT COUNT(*) AS n FROM chat_block_events WHERE country_code = ? ' +
            'AND sender_id = ? AND created_at >= ?',
          ).bind(ctx.country, ctx.actorId, ctx.now - 30 * 86400_000)
            .first<{ n: number }>();
          if (isPlainObj(recent) && typeof recent.n === 'number' &&
              recent.n >= 3) {
            const { evaluateFraud } = await import('./phase5-trust.ts');
            await evaluateFraud(ctx.db, ctx.country, ctx.actorId);
          }
        } catch { /* human queue retry on next event */ }
        return blockedResult(verdict, blockEventId);
      }
      blockedVerdict = verdict;
    }
  }

  // Media must be mine, this country, chat scope, ready, matching kind.
  if (send.media_id) {
    const media = await ctx.db.prepare(
      'SELECT id, kind, scope, status FROM media_assets ' +
      'WHERE id = ? AND country_code = ? AND owner_id = ? AND deleted_at IS NULL',
    ).bind(send.media_id, ctx.country, ctx.actorId)
      .first<{ id: string; kind: string; scope: string; status: string }>();
    if (!media || !isPlainObj(media) || media.id !== send.media_id
      || !boundedStr(media.kind, 32) || !boundedStr(media.scope, 32)
      || !boundedStr(media.status, 32)) return notFound('media');
    if (media.scope !== 'chat') return err(422, 'media_scope_invalid');
    if (media.status !== 'ready') return err(409, 'media_not_ready');
    if (media.kind !== send.kind) return err(422, 'media_kind_mismatch');
  }

  // Reply target must live in this conversation and not be deleted.
  let replyQuote: Record<string, unknown> | null = null;
  if (send.reply_to_id) {
    const target = await ctx.db.prepare(
      'SELECT * FROM messages WHERE id = ? AND conversation_id = ? AND country_code = ?',
    ).bind(send.reply_to_id, ctx.conversationId, ctx.country).first<MessageRow>();
    if (!target || !messageOk(target) || target.id !== send.reply_to_id
      || target.conversation_id !== ctx.conversationId
      || target.country_code !== ctx.country
      || target.deleted_for_all_at !== null) return notFound('reply_target');
    replyQuote = {
      id: target.id, seq: target.seq, sender_id: target.sender_id,
      kind: target.kind, text: target.body.slice(0, 200),
    };
  }

  // Forward source must be visible to me (I participate in its
  // conversation), same country, not deleted/hidden for me. The shown
  // origin is derived server-side, never from the client.
  let forwardedName: string | null = null;
  if (send.forwarded_from_id) {
    const source = await ctx.db.prepare(
      'SELECT m.*, u.display_name AS sender_name FROM messages m ' +
      'JOIN conversation_participants p ON p.conversation_id = m.conversation_id ' +
      'AND p.user_id = ? AND p.left_at IS NULL ' +
      'JOIN users u ON u.id = m.sender_id ' +
      'WHERE m.id = ? AND m.country_code = ? AND m.deleted_for_all_at IS NULL ' +
      'AND NOT EXISTS (SELECT 1 FROM message_hidden h ' +
      'WHERE h.message_id = m.id AND h.user_id = ?)',
    ).bind(ctx.actorId, send.forwarded_from_id, ctx.country, ctx.actorId)
      .first<MessageRow & { sender_name: string }>();
    if (!source || !messageOk(source) || source.id !== send.forwarded_from_id
      || source.country_code !== ctx.country
      || source.deleted_for_all_at !== null
      || !boundedStr(source.sender_name, 200)) {
      return notFound('forward_source');
    }
    forwardedName = stripText(source.sender_name);
    if (!send.text && source.body) {
      const verdict = blockVerdict(source.body, ctx.allowedHosts);
      if (!verdict) return internalError();
      if (verdict.blocked) {
        // Same hard block as send: an approved appeal for this
        // exact forwarded text spends its one allowance here
        // (consumed atomically below, just before insert).
        allowlistId = await allowlistPeekForText(
          ctx.db, ctx.country, ctx.actorId, source.body, ctx.now);
        if (allowlistId === null) {
          const blockEventId = await recordBlockEvent(ctx.db, {
            country: ctx.country, senderId: ctx.actorId,
            receiverId: other?.user_id ?? null,
            conversationId: ctx.conversationId,
            codes: verdict.codes, text: source.body, now: ctx.now,
          });
          return err(422, 'forward_blocked_content',
            blockEventId ? { block_event_id: blockEventId } : {});
        }
        blockedVerdict = verdict;
        forwardBlocked = true;
      }
    }
  }

  const warningsRaw: unknown = send.text
    ? detectSafetyWarnings(send.text, convo.last_seq) : [];
  const warnings = warningsSafe(warningsRaw);
  if (!warnings) return internalError();
  const seq = convo.last_seq + 1;
  if (!seqOk(seq)) return internalError();
  const id = crypto.randomUUID();
  const payload = {
    ...send.payload,
    ...(replyQuote ? { reply_quote: replyQuote } : {}),
    ...(forwardedName !== null ? { forwarded_from_name: forwardedName } : {}),
  };
  const mergedRaw: unknown = mergeSafetyWarnings(
    warningsJsonSafe(convo.safety_warnings_json), warnings,
  );
  const mergedWarnings = warningsSafe(mergedRaw);
  if (!mergedWarnings) return internalError();
  if (allowlistId !== null &&
      !(await allowlistConsume(ctx.db, allowlistId, ctx.now))) {
    // Allowance was spent/expired between peek and insert: the exact
    // text is blocked again, with a fresh appealable event.
    if (forwardBlocked) return err(422, 'forward_blocked_content');
    return blockedVerdict ? blockedResult(blockedVerdict) : internalError();
  }
  await ctx.db.batch([
    ctx.db.prepare(
      'INSERT INTO messages (id, conversation_id, country_code, sender_id, ' +
      'client_msg_id, seq, kind, body, media_id, reply_to_id, forwarded_from_id, ' +
      'payload_json, safety_warnings_json, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      id, ctx.conversationId, ctx.country, ctx.actorId, send.client_msg_id,
      seq, send.kind, send.text, send.media_id, send.reply_to_id,
      send.forwarded_from_id, JSON.stringify(payload),
      JSON.stringify(warnings), ctx.now,
    ),
    ctx.db.prepare(
      'UPDATE conversations SET last_seq = ?, last_message_at = ?, updated_at = ?, ' +
      'safety_warnings_json = ?, safety_warning_count = safety_warning_count + ? ' +
      'WHERE id = ? AND country_code = ?',
    ).bind(
      seq, ctx.now, ctx.now, JSON.stringify(mergedWarnings),
      warnings.length ? 1 : 0, ctx.conversationId, ctx.country,
    ),
    // Sender has by definition delivered+read their own message; a new
    // message also un-archives the thread for both sides.
    ctx.db.prepare(
      'UPDATE conversation_participants SET last_delivered_seq = MAX(last_delivered_seq, ?), ' +
      'last_read_seq = MAX(last_read_seq, ?), archived_at = NULL ' +
      'WHERE conversation_id = ? AND user_id = ?',
    ).bind(seq, seq, ctx.conversationId, ctx.actorId),
    // Guarded: un-archiving rewrote the other participant row
    // (row + indexes) on every message even when not archived.
    ctx.db.prepare(
      'UPDATE conversation_participants SET archived_at = NULL ' +
      'WHERE conversation_id = ? AND user_id <> ? ' +
      'AND archived_at IS NOT NULL',
    ).bind(ctx.conversationId, ctx.actorId),
    // Phase 6 hook: durable inbox notification for the other participant
    // (dedupe per message, columns pre-0021 compatible; ChatDO then calls
    // phase6 pushChatMessage for push transport honoring
    // preferences/mutes/quiet hours, idempotent per message).
    // Vacation pause (post-770 audit): a recipient who paused
    // non-essential notifications gets no chat inbox row either
    // (the message itself stays in the thread; pushChatMessage
    // then finds no row and sends no push).
    // Conversation mute (post-773 audit): the per-conversation
    // "mute notifications" toggle (muted_until, both clients) was
    // read by no delivery path, so muted threads still produced
    // inbox rows + pushes. The message itself stays in the thread
    // and unread counts still show; only the notification silences.
    ...loaded.participants.filter((pt) => pt.user_id !== ctx.actorId
      && !(typeof pt.muted_until === 'number' && pt.muted_until > ctx.now),
    ).map((pt) =>
      ctx.db.prepare(
        'INSERT OR IGNORE INTO notifications (id, user_id, country_code, kind, ' +
        'title_key, body_key, params_json, deep_link, dedupe_key, created_at) ' +
        'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (' +
        'SELECT 1 FROM user_vacation_modes v WHERE v.user_id = ? ' +
        'AND v.country_code = ? AND v.active = 1 ' +
        'AND v.pause_notifications = 1 AND v.ends_at > ?)',
      ).bind(
        crypto.randomUUID(), pt.user_id, ctx.country, 'chat_message',
        'notifications.chat_message.title', 'notifications.chat_message.body',
        JSON.stringify({ conversation_id: ctx.conversationId, from_user_id: ctx.actorId, message_id: id }),
        `/chat?convo=${ctx.conversationId}`, `chat-msg:${id}:${pt.user_id}`, ctx.now,
        pt.user_id, ctx.country, ctx.now,
      )),
  ]);
  const row = await ctx.db.prepare('SELECT * FROM messages WHERE id = ?')
    .bind(id).first<MessageRow>();
  if (!row || !messageOk(row) || row.id !== id
    || row.conversation_id !== ctx.conversationId
    || row.country_code !== ctx.country
    || row.sender_id !== ctx.actorId) return internalError();
  const sentMedia = await chatMediaViews(
    ctx.db, ctx.country, [row.media_id], ctx.env?.SESSION_SIGNING_KEY, ctx.now);
  const view = messageView(row, [], 'sent',
    row.media_id ? sentMedia.get(row.media_id) ?? null : null);
  // Seller auto-reply (post-774 audit): best-effort second message
  // in the same serialized op, so seq/order stay race-free. The DO
  // push hook reads auto_reply_message for push transport.
  const autoReply = await maybeAutoReply(
    ctx, convo, participants, send, seq, id);
  return ok({
    message: view, deduped: false,
    ...(autoReply ? { auto_reply_message: autoReply } : {}),
  }, [
    { to: 'all', event: { type: 'message', message: view } },
    ...(autoReply
      ? [{ to: 'all', event: { type: 'message', message: autoReply } }]
      : []),
  ], 201);
}

// --- Sync / receipts --------------------------------------------------------
async function syncMessagesImpl(
  ctx: ChatCtx,
  inputRaw: { afterSeq: number; beforeSeq: number | null; limit: number },
  typingUserIds: string[],
): Promise<EngineResult> {
  const verdictCtx = chatCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('conversation');
  if (verdictCtx === 'internal') return internalError();
  if (!isPlainObj(inputRaw)) return err(400, 'sync_invalid');
  const input = {
    afterSeq: seqOk(inputRaw.afterSeq) ? inputRaw.afterSeq : 0,
    beforeSeq: intRange(inputRaw.beforeSeq, 1, 1e12)
      ? inputRaw.beforeSeq : null,
    limit: typeof inputRaw.limit === 'number'
      && Number.isFinite(inputRaw.limit)
      ? Math.min(200, Math.max(1, Math.floor(inputRaw.limit)))
      : inputRaw.limit === Number.POSITIVE_INFINITY ? 200 : 100,
  };
  const loaded = await loadConversation(ctx.db, ctx.country, ctx.conversationId);
  if (!loaded) return notFound('conversation');
  const me = participantOf(loaded.participants, ctx.actorId);
  if (!me) return notFound('conversation');
  const other = loaded.participants.find((p) => p.user_id !== ctx.actorId);
  const limit = input.limit;
  const floor = Math.max(input.afterSeq, me.cleared_before_seq);
  const rawRows: unknown = input.beforeSeq !== null
    ? (await ctx.db.prepare(
      'SELECT * FROM messages WHERE conversation_id = ? AND country_code = ? ' +
      'AND seq > ? AND seq < ? AND NOT EXISTS (SELECT 1 FROM message_hidden h ' +
      'WHERE h.message_id = messages.id AND h.user_id = ?) ' +
      'ORDER BY seq DESC LIMIT ?',
    ).bind(ctx.conversationId, ctx.country, me.cleared_before_seq,
      input.beforeSeq, ctx.actorId, limit).all<MessageRow>())
    : (await ctx.db.prepare(
      'SELECT * FROM messages WHERE conversation_id = ? AND country_code = ? ' +
      'AND seq > ? AND NOT EXISTS (SELECT 1 FROM message_hidden h ' +
      'WHERE h.message_id = messages.id AND h.user_id = ?) ' +
      'ORDER BY seq ASC LIMIT ?',
    ).bind(ctx.conversationId, ctx.country, floor, ctx.actorId, limit)
      .all<MessageRow>());
  if (!isPlainObj(rawRows) || !Array.isArray(rawRows.results)) {
    return internalError();
  }
  const rowList = (rawRows.results as unknown[]).slice(0, 200);
  const rows = (input.beforeSeq !== null ? [...rowList].reverse() : rowList)
    .filter((r): r is MessageRow => messageOk(r)
      && r.conversation_id === ctx.conversationId
      && r.country_code === ctx.country);

  const reactions = new Map<string, { user_id: string; emoji: string }[]>();
  if (rows.length) {
    // json_each: a 200-message page bound 200 parameters > D1 cap.
    const rawReactions: unknown = await ctx.db.prepare(
      'SELECT message_id, user_id, emoji FROM message_reactions ' +
      'WHERE message_id IN (SELECT value FROM json_each(?))',
    ).bind(JSON.stringify(rows.map((r) => r.id)))
      .all<{ message_id: string; user_id: string; emoji: string }>();
    if (!isPlainObj(rawReactions) || !Array.isArray(rawReactions.results)) {
      return internalError();
    }
    const rowIds = new Set(rows.map((r) => r.id));
    for (const r of (rawReactions.results as unknown[]).slice(0, 2000)) {
      if (!isPlainObj(r) || typeof r.message_id !== 'string'
        || !rowIds.has(r.message_id)) continue;
      const clean = reactionsSafe([r])[0];
      if (!clean) continue;
      const list = reactions.get(r.message_id) ?? [];
      if (list.length < 100
        && !list.some((x) => x.user_id === clean.user_id)) {
        list.push(clean);
      }
      reactions.set(r.message_id, list);
    }
  }

  // Seen receipts honour the other side's privacy toggle -- and a
  // block either way silences delivered/read/typing signals too.
  const pairBlocked = other !== undefined && await blockedBetween(
    ctx.db, ctx.country, ctx.actorId, other.user_id);
  let otherRead = pairBlocked ? 0 : (other?.last_read_seq ?? 0);
  if (other && !pairBlocked) {
    const privacy = await ctx.db.prepare(
      'SELECT read_receipts_enabled FROM users WHERE id = ?',
    ).bind(other.user_id).first<{ read_receipts_enabled: number }>();
    // Fail closed on privacy: only an explicit 1 shows seen receipts.
    if (privacy && (!isPlainObj(privacy)
      || privacy.read_receipts_enabled !== 1)) otherRead = 0;
  }
  const planRaw: unknown = syncPlan(floor, loaded.convo.last_seq, limit);
  const plan = isPlainObj(planRaw) && seqOk(planRaw.from)
    && seqOk(planRaw.to) && typeof planRaw.hasMore === 'boolean'
    && seqOk(planRaw.missing)
    ? { from: planRaw.from, to: planRaw.to,
      hasMore: planRaw.hasMore, missing: planRaw.missing }
    : { from: floor, to: floor, hasMore: false, missing: 0 };
  const syncMedia = await chatMediaViews(
    ctx.db, ctx.country, rows.map((r) => r.media_id), ctx.env?.SESSION_SIGNING_KEY, ctx.now);
  return ok({
    conversation_id: ctx.conversationId,
    country_code: ctx.country,
    messages: rows.map((r) => messageView(
      r, reactions.get(r.id) ?? [],
      r.sender_id === ctx.actorId
        ? (() => {
          const s: unknown = messageStatus(
            r.seq, pairBlocked ? 0 : (other?.last_delivered_seq ?? 0), otherRead);
          return s === 'seen' || s === 'delivered' ? s : 'sent';
        })()
        : null,
      r.media_id ? syncMedia.get(r.media_id) ?? null : null,
    )),
    last_seq: loaded.convo.last_seq,
    my_delivered_seq: me.last_delivered_seq,
    my_read_seq: me.last_read_seq,
    other_delivered_seq: pairBlocked ? 0 : (other?.last_delivered_seq ?? 0),
    other_read_seq: otherRead,
    unread_count: Math.max(0, loaded.convo.last_seq - me.last_read_seq),
    typing_user_ids: [...new Set((Array.isArray(typingUserIds)
      ? typingUserIds : [])
      .filter((u): u is string => cleanId(u) !== null
        && u !== ctx.actorId
        && !(pairBlocked && other !== undefined
          && u === other.user_id)))].slice(0, 100),
    has_more: input.beforeSeq !== null ? rows.length === limit : plan.hasMore,
    sync: plan,
  });
}

async function advanceReceiptsImpl(
  ctx: ChatCtx,
  inputRaw: { deliveredSeq?: number; readSeq?: number },
): Promise<EngineResult> {
  const verdictCtx = chatCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('conversation');
  if (verdictCtx === 'internal') return internalError();
  if (!isPlainObj(inputRaw)) return err(400, 'receipts_invalid');
  const input = {
    deliveredSeq: seqOk(inputRaw.deliveredSeq)
      ? inputRaw.deliveredSeq : undefined,
    readSeq: seqOk(inputRaw.readSeq) ? inputRaw.readSeq : undefined,
  };
  const loaded = await loadConversation(ctx.db, ctx.country, ctx.conversationId);
  if (!loaded) return notFound('conversation');
  const me = participantOf(loaded.participants, ctx.actorId);
  if (!me) return notFound('conversation');
  const last = loaded.convo.last_seq;
  const deliveredRaw: unknown = advanceWatermark(
    me.last_delivered_seq, input.deliveredSeq ?? me.last_delivered_seq, last,
  );
  const readRaw: unknown = advanceWatermark(
    me.last_read_seq, input.readSeq ?? me.last_read_seq, last,
  );
  if (!seqOk(deliveredRaw) || !seqOk(readRaw)
    || deliveredRaw < me.last_delivered_seq || deliveredRaw > Math.max(last, me.last_delivered_seq)
    || readRaw < me.last_read_seq || readRaw > Math.max(last, me.last_read_seq)) {
    return internalError();
  }
  let delivered = deliveredRaw;
  const read = readRaw;
  delivered = Math.max(delivered, read); // seen implies delivered
  await ctx.db.prepare(
    'UPDATE conversation_participants SET last_delivered_seq = ?, last_read_seq = ? ' +
    'WHERE conversation_id = ? AND user_id = ?',
  ).bind(delivered, read, ctx.conversationId, ctx.actorId).run();
  await ctx.db.prepare(
    'INSERT INTO user_presence (user_id, country_code, online_until, last_seen_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET country_code = excluded.country_code, ' +
    'online_until = excluded.online_until, last_seen_at = excluded.last_seen_at, ' +
    'updated_at = excluded.updated_at',
  ).bind(ctx.actorId, ctx.country, ctx.now + 60_000, ctx.now, ctx.now).run();
  const privacy = await ctx.db.prepare(
    'SELECT read_receipts_enabled FROM users WHERE id = ?',
  ).bind(ctx.actorId).first<{ read_receipts_enabled: number }>();
  const shownRead = privacy && (!isPlainObj(privacy)
    || privacy.read_receipts_enabled !== 1) ? 0 : read;
  // Own watermarks still advance (inbox clears) but a blocked pair
  // hears no delivered/read signal.
  const pairBlocked = await blockedWithPeer(
    ctx.db, ctx.country, ctx.conversationId, ctx.actorId);
  return ok(
    { delivered_seq: delivered, read_seq: read, last_seq: last },
    pairBlocked ? [] : [{
      to: 'others',
      event: {
        type: 'receipts', conversation_id: ctx.conversationId,
        user_id: ctx.actorId, delivered_seq: delivered, read_seq: shownRead,
      },
    }],
  );
}

// --- Edit / delete-for-all / react ------------------------------------------
async function loadOwnMessage(
  ctx: ChatCtx, messageId: string,
): Promise<{ row: MessageRow } | { error: EngineResult }> {
  if (cleanId(messageId) === null) return { error: notFound('message') };
  const row = await ctx.db.prepare(
    'SELECT * FROM messages WHERE id = ? AND conversation_id = ? AND country_code = ?',
  ).bind(messageId, ctx.conversationId, ctx.country).first<MessageRow>();
  if (!row || !messageOk(row) || row.id !== messageId
    || row.conversation_id !== ctx.conversationId
    || row.country_code !== ctx.country) {
    return { error: notFound('message') };
  }
  const loaded = await loadConversation(ctx.db, ctx.country, ctx.conversationId);
  if (!loaded || !participantOf(loaded.participants, ctx.actorId)) {
    return { error: notFound('message') };
  }
  return { row };
}

async function editMessageImpl(
  ctx: ChatCtx, messageId: string, textRaw: string,
): Promise<EngineResult> {
  const verdictCtx = chatCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('message');
  if (verdictCtx === 'internal') return internalError();
  if (typeof textRaw !== 'string' || textRaw.length > 8000) {
    return err(400, 'text_invalid');
  }
  const text = stripText(textRaw);
  const loaded = await loadOwnMessage(ctx, messageId);
  if ('error' in loaded) return loaded.error;
  const { row } = loaded;
  if (row.sender_id !== ctx.actorId) return err(403, 'not_message_sender');
  if (await blockedWithPeer(
    ctx.db, ctx.country, ctx.conversationId, ctx.actorId)) {
    return err(403, 'messaging_unavailable');
  }
  if (row.deleted_for_all_at !== null) return err(409, 'message_deleted');
  if (row.kind !== 'text') return err(422, 'message_not_editable');
  const canEdit: unknown = canEditMessage(row.created_at, ctx.now);
  if (typeof canEdit !== 'boolean') return internalError();
  if (!canEdit) return err(409, 'edit_window_expired');
  if (!text.trim()) return err(400, 'text_required');
  if (text.length > 4000) return err(400, 'text_too_long');
  const verdict = blockVerdict(text, ctx.allowedHosts);
  if (!verdict) return internalError();
  // Same hard block as send: an approved appeal for this exact
  // text spends its one allowance on the edit (peek now,
  // consume atomically just before the UPDATE so a validation
  // failure never burns it; a spent allowance re-blocks).
  let allowlistId: string | null = null;
  if (verdict.blocked) {
    allowlistId = await allowlistPeekForText(
      ctx.db, ctx.country, ctx.actorId, text, ctx.now);
    if (allowlistId === null) {
      const blockEventId = await recordBlockEvent(ctx.db, {
        country: ctx.country, senderId: ctx.actorId,
        receiverId: null, conversationId: ctx.conversationId,
        codes: verdict.codes, text, now: ctx.now,
      });
      return blockedResult(verdict, blockEventId);
    }
  }
  const warnings = warningsSafe(detectSafetyWarnings(text, row.seq - 1));
  if (!warnings) return internalError();
  if (allowlistId !== null &&
      !(await allowlistConsume(ctx.db, allowlistId, ctx.now))) {
    return blockedResult(verdict);
  }
  await ctx.db.prepare(
    'UPDATE messages SET body = ?, edited_at = ?, safety_warnings_json = ? WHERE id = ?',
  ).bind(text.trim(), ctx.now, JSON.stringify(warnings), messageId).run();
  const updated = await ctx.db.prepare('SELECT * FROM messages WHERE id = ?')
    .bind(messageId).first<MessageRow>();
  if (!updated || !messageOk(updated) || updated.id !== messageId
    || updated.conversation_id !== ctx.conversationId
    || updated.country_code !== ctx.country) return internalError();
  const view = messageView(updated);
  return ok({ message: view }, [
    { to: 'all', event: { type: 'message_edited', message: view } },
  ]);
}

async function deleteMessageForAllImpl(
  ctx: ChatCtx, messageId: string,
): Promise<EngineResult> {
  const verdictCtx = chatCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('message');
  if (verdictCtx === 'internal') return internalError();
  const loaded = await loadOwnMessage(ctx, messageId);
  if ('error' in loaded) return loaded.error;
  const { row } = loaded;
  if (row.sender_id !== ctx.actorId) return err(403, 'not_message_sender');
  if (row.deleted_for_all_at !== null) return ok({ deleted: true, already: true });
  const canDelete: unknown = canDeleteForAll(row.created_at, ctx.now);
  if (typeof canDelete !== 'boolean') return internalError();
  if (!canDelete) return err(409, 'delete_window_expired');
  await ctx.db.prepare(
    "UPDATE messages SET deleted_for_all_at = ?, body = '', media_id = NULL, " +
    "payload_json = '{}' WHERE id = ?",
  ).bind(ctx.now, messageId).run();
  // S11: signed media links die with the tombstone (serving route
  // re-checks references). When no live message references the asset
  // anymore, retire the row and delete the R2 bytes best-effort so a
  // deleted private photo does not linger in storage.
  if (row.media_id) {
    try {
      const refs = await ctx.db.prepare(
        'SELECT id FROM messages WHERE media_id = ? ' +
        'AND deleted_for_all_at IS NULL LIMIT 1',
      ).bind(row.media_id).first();
      if (!refs) {
        const asset = await ctx.db.prepare(
          'SELECT r2_key, thumb_r2_key FROM media_assets ' +
          "WHERE id = ? AND country_code = ? AND scope = 'chat'",
        ).bind(row.media_id, ctx.country).first<{
          r2_key: string; thumb_r2_key: string | null;
        }>();
        await ctx.db.prepare(
          'UPDATE media_assets SET deleted_at = ? WHERE id = ? ' +
          "AND country_code = ? AND scope = 'chat' AND deleted_at IS NULL",
        ).bind(ctx.now, row.media_id, ctx.country).run();
        const bucket = ctx.env?.MEDIA;
        if (asset && bucket && typeof bucket.delete === 'function') {
          const keys = [asset.r2_key, asset.thumb_r2_key]
            .filter((k): k is string => typeof k === 'string'
              && k.startsWith(`${ctx.country.toLowerCase()}/`));
          if (keys.length) await bucket.delete(keys);
        }
      }
    } catch { /* tombstone already landed; byte cleanup is best-effort */ }
  }
  const pairBlocked = await blockedWithPeer(
    ctx.db, ctx.country, ctx.conversationId, ctx.actorId);
  return ok({ deleted: true }, pairBlocked ? [] : [{
    to: 'all',
    event: {
      type: 'message_deleted', conversation_id: ctx.conversationId,
      message_id: messageId, seq: row.seq,
    },
  }]);
}

async function reactToMessageImpl(
  ctx: ChatCtx, messageId: string, emojiRaw: string | null,
): Promise<EngineResult> {
  const verdictCtx = chatCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('message');
  if (verdictCtx === 'internal') return internalError();
  const emoji = emojiRaw === null ? null
    : typeof emojiRaw === 'string' ? emojiRaw.trim() : '';
  if (emoji !== null && (!emoji || emoji.length > 16
    || INVISIBLE_RE.test(emoji) || /[a-zA-Z0-9]/.test(emoji))) {
    return err(400, 'reaction_invalid');
  }
  const loaded = await loadOwnMessage(ctx, messageId);
  if ('error' in loaded) return loaded.error;
  if (loaded.row.deleted_for_all_at !== null) return err(409, 'message_deleted');
  const pairBlocked = await blockedWithPeer(
    ctx.db, ctx.country, ctx.conversationId, ctx.actorId);
  if (pairBlocked && emoji !== null) {
    return err(403, 'messaging_unavailable');
  }
  if (emoji === null) {
    await ctx.db.prepare(
      'DELETE FROM message_reactions WHERE message_id = ? AND user_id = ?',
    ).bind(messageId, ctx.actorId).run();
  } else {
    await ctx.db.prepare(
      'INSERT INTO message_reactions (message_id, user_id, emoji, created_at) ' +
      'VALUES (?, ?, ?, ?) ON CONFLICT(message_id, user_id) DO UPDATE SET ' +
      'emoji = excluded.emoji, created_at = excluded.created_at',
    ).bind(messageId, ctx.actorId, emoji, ctx.now).run();
  }
  const rawResults: unknown = await ctx.db.prepare(
    'SELECT user_id, emoji FROM message_reactions WHERE message_id = ? ORDER BY created_at',
  ).bind(messageId).all<{ user_id: string; emoji: string }>();
  if (!isPlainObj(rawResults) || !Array.isArray(rawResults.results)) {
    return internalError();
  }
  const results = reactionsSafe(rawResults.results);
  return ok({ message_id: messageId, reactions: results },
    pairBlocked ? [] : [{
    to: 'all',
    event: {
      type: 'reaction', conversation_id: ctx.conversationId,
      message_id: messageId, user_id: ctx.actorId, emoji, reactions: results,
    },
  }]);
}

export const typingEvent = (
  ctx: ChatCtx, isTypingNow: boolean, kind?: string,
): EngineEvent => {
  const typing = isTypingNow === true;
  const now = isPlainObj(ctx) && tsOk(ctx.now) ? ctx.now : 0;
  const ttl = intRange(TYPING_TTL_MS, 0, 60000) ? TYPING_TTL_MS : 4000;
  return {
    to: 'others',
    event: {
      type: 'typing',
      conversation_id: isPlainObj(ctx) ? idOrEmpty(ctx.conversationId) : '',
      user_id: isPlainObj(ctx) ? idOrEmpty(ctx.actorId) : '',
      typing,
      kind: kind === 'recording' ? 'recording' : 'typing',
      expires_at: typing ? now + ttl : now,
    },
  };
};

// --- Location shares ----------------------------------------------------------
async function shareLocationImpl(
  ctx: ChatCtx,
  send: SendValue,
  create: CreateConvoSpec | null,
  input: { live: boolean; durationMs: number },
): Promise<EngineResult> {
  const verdictCtx = chatCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('conversation');
  if (verdictCtx === 'internal') return internalError();
  if (!isPlainObj(input) || typeof input.live !== 'boolean'
    || !intRange(input.durationMs, 0, 24 * 3600_000)
    || !isPlainObj(send) || !isPlainObj(send.payload)) {
    return err(400, 'location_invalid');
  }
  const latIn = send.payload.lat;
  const lngIn = send.payload.lng;
  const labelIn = send.payload.label;
  if (typeof latIn !== 'number' || !Number.isFinite(latIn)
    || latIn < -90 || latIn > 90 || typeof lngIn !== 'number'
    || !Number.isFinite(lngIn) || lngIn < -180 || lngIn > 180
    || (labelIn !== undefined && labelIn !== null
      && !boundedStr(labelIn, 200))) {
    return err(400, 'location_invalid');
  }
  const sent = await sendMessage(ctx, send, create);
  if (sent.status >= 400) return sent;
  const messageRaw: unknown = sent.body.message;
  if (!isPlainObj(messageRaw) || cleanId(messageRaw.id) === null) {
    return internalError();
  }
  const message = messageRaw as { id: string };
  const existing = await ctx.db.prepare(
    'SELECT * FROM location_shares WHERE message_id = ?',
  ).bind(message.id).first<{ id: string; message_id?: string }>();
  if (existing) {
    if (!isPlainObj(existing) || cleanId(existing.id) === null
      || (existing.message_id !== undefined
        && existing.message_id !== message.id)) {
      return internalError();
    }
    return ok({ share_id: existing.id, message, deduped: true });
  }
  const shareId = crypto.randomUUID();
  const lat = latIn;
  const lng = lngIn;
  await ctx.db.prepare(
    'INSERT INTO location_shares (id, country_code, conversation_id, message_id, ' +
    'sender_id, lat, lng, label, live, expires_at, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    shareId, ctx.country, ctx.conversationId, message.id, ctx.actorId, lat, lng,
    typeof labelIn === 'string' ? stripText(labelIn) : null,
    input.live ? 1 : 0, ctx.now + input.durationMs, ctx.now, ctx.now,
  ).run();
  // S11: stamp the share id into the message payload so BOTH clients
  // can poll/stop the live share from history and from the socket
  // event (before this only the sender's local bubble knew the id).
  const expiresAt = ctx.now + input.durationMs;
  const payload = {
    ...(isPlainObj(messageRaw.payload) ? messageRaw.payload : {}),
    lat, lng, live: input.live, live_share_id: shareId,
    expires_at: expiresAt,
  };
  await ctx.db.prepare(
    'UPDATE messages SET payload_json = ? WHERE id = ? AND conversation_id = ?',
  ).bind(JSON.stringify(payload), message.id, ctx.conversationId).run();
  const enriched = { ...messageRaw, payload };
  return ok(
    { share_id: shareId, message: enriched, deduped: false },
    [{ to: 'all', event: { type: 'message', message: enriched } }], 201,
  );
}

function shareView(raw: unknown): Record<string, unknown> | null {
  if (!isPlainObj(raw) || cleanId(raw.id) === null
    || typeof raw.country_code !== 'string'
    || !COUNTRY_RE.test(raw.country_code)
    || cleanId(raw.conversation_id) === null
    || !optCleanId(raw.message_id) || cleanId(raw.sender_id) === null
    || typeof raw.lat !== 'number' || !Number.isFinite(raw.lat)
    || raw.lat < -90 || raw.lat > 90
    || typeof raw.lng !== 'number' || !Number.isFinite(raw.lng)
    || raw.lng < -180 || raw.lng > 180
    || (raw.label !== null && raw.label !== undefined
      && !boundedStr(raw.label, 200))
    || (raw.live !== 0 && raw.live !== 1)
    || !tsOk(raw.expires_at) || !optTsOk(raw.stopped_at)
    || !tsOk(raw.created_at) || !tsOk(raw.updated_at)) return null;
  return {
    id: raw.id, country_code: raw.country_code,
    conversation_id: raw.conversation_id,
    message_id: raw.message_id ?? null, sender_id: raw.sender_id,
    lat: raw.lat, lng: raw.lng,
    label: typeof raw.label === 'string' ? stripText(raw.label) : null,
    live: raw.live, expires_at: raw.expires_at,
    stopped_at: raw.stopped_at ?? null,
    created_at: raw.created_at, updated_at: raw.updated_at,
  };
}
async function updateLocationShareImpl(
  ctx: ChatCtx,
  shareId: string,
  input: { lat?: number; lng?: number; stop?: boolean },
): Promise<EngineResult> {
  const verdictCtx = chatCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('location_share');
  if (verdictCtx === 'internal') return internalError();
  if (cleanId(shareId) === null) return notFound('location_share');
  if (!isPlainObj(input)
    || (input.stop !== undefined && typeof input.stop !== 'boolean')) {
    return err(400, 'location_invalid');
  }
  if (!input.stop
    && (typeof input.lat !== 'number' || !Number.isFinite(input.lat)
      || input.lat < -90 || input.lat > 90
      || typeof input.lng !== 'number' || !Number.isFinite(input.lng)
      || input.lng < -180 || input.lng > 180)) {
    return err(400, 'location_invalid');
  }
  const share = await ctx.db.prepare(
    'SELECT * FROM location_shares WHERE id = ? AND country_code = ? AND conversation_id = ?',
  ).bind(shareId, ctx.country, ctx.conversationId)
    .first<{ id: string; sender_id: string; stopped_at: number | null; expires_at: number;
      country_code?: string; conversation_id?: string }>();
  if (!share || !isPlainObj(share) || share.id !== shareId
    || cleanId(share.sender_id) === null || !optTsOk(share.stopped_at)
    || !tsOk(share.expires_at)
    || (share.country_code !== undefined
      && share.country_code !== ctx.country)
    || (share.conversation_id !== undefined
      && share.conversation_id !== ctx.conversationId)) {
    return notFound('location_share');
  }
  const loaded = await loadConversation(ctx.db, ctx.country, ctx.conversationId);
  if (!loaded || !participantOf(loaded.participants, ctx.actorId)) {
    return notFound('location_share');
  }
  if (share.sender_id !== ctx.actorId) return err(403, 'not_share_sender');
  if (input.stop) {
    await ctx.db.prepare(
      'UPDATE location_shares SET stopped_at = ?, updated_at = ? WHERE id = ?',
    ).bind(ctx.now, ctx.now, shareId).run();
  } else {
    if (share.stopped_at !== null || share.expires_at <= ctx.now) {
      return err(409, 'share_not_live');
    }
    await ctx.db.prepare(
      'UPDATE location_shares SET lat = ?, lng = ?, updated_at = ? WHERE id = ?',
    ).bind(input.lat, input.lng, ctx.now, shareId).run();
  }
  const updatedRaw = await ctx.db.prepare('SELECT * FROM location_shares WHERE id = ?')
    .bind(shareId).first<Record<string, unknown>>();
  const updated = shareView(updatedRaw);
  if (!updated || updated.id !== shareId
    || updated.conversation_id !== ctx.conversationId
    || updated.country_code !== ctx.country) return internalError();
  return ok({ share: updated }, [{
    to: 'others',
    event: { type: 'location_share', share: updated },
  }]);
}

// --- Calls --------------------------------------------------------------------
function safeCallRow(raw: unknown): CallRow {
  const r: Record<string, unknown> = isPlainObj(raw) ? raw : {};
  return {
    id: idOrEmpty(r.id),
    country_code: typeof r.country_code === 'string'
      && COUNTRY_RE.test(r.country_code) ? r.country_code : '',
    conversation_id: idOrEmpty(r.conversation_id),
    listing_id: optIdOrNull(r.listing_id),
    caller_id: idOrEmpty(r.caller_id), callee_id: idOrEmpty(r.callee_id),
    kind: r.kind === 'video' ? 'video' : 'audio',
    state: typeof r.state === 'string' && CALL_STATES.has(r.state)
      ? r.state : 'failed',
    client_call_id: idOrEmpty(r.client_call_id),
    last_signal_seq: seqOk(r.last_signal_seq) ? r.last_signal_seq : 0,
    end_reason: boundedStr(r.end_reason, 64)
      ? stripText(r.end_reason) : null,
    created_at: tsOrNull(r.created_at) ?? 0,
    answered_at: tsOrNull(r.answered_at), ended_at: tsOrNull(r.ended_at),
  };
}
function safeAuctionRow(raw: unknown): AuctionRow {
  const r: Record<string, unknown> = isPlainObj(raw) ? raw : {};
  const moneyOrNull = (v: unknown): number | null =>
    moneyOk(v) ? v : null;
  return {
    id: idOrEmpty(r.id), listing_id: idOrEmpty(r.listing_id),
    country_code: typeof r.country_code === 'string'
      && COUNTRY_RE.test(r.country_code) ? r.country_code : '',
    seller_id: idOrEmpty(r.seller_id),
    start_price_minor: moneyOk(r.start_price_minor)
      ? r.start_price_minor : 0,
    min_increment_minor: intRange(r.min_increment_minor, 0, 9e15)
      ? r.min_increment_minor : 0,
    buy_now_price_minor: moneyOrNull(r.buy_now_price_minor),
    reserve_price_minor: moneyOrNull(r.reserve_price_minor),
    currency_code: typeof r.currency_code === 'string'
      && CURRENCY_RE.test(r.currency_code) ? r.currency_code : '',
    current_price_minor: moneyOrNull(r.current_price_minor),
    current_winner_id: optIdOrNull(r.current_winner_id),
    bid_count: seqOk(r.bid_count) ? r.bid_count : 0,
    status: typeof r.status === 'string'
      && AUCTION_STATUSES.has(r.status) ? r.status : 'cancelled',
    starts_at: tsOrNull(r.starts_at) ?? 0,
    ends_at: tsOrNull(r.ends_at) ?? 0,
    extended_until: tsOrNull(r.extended_until),
    extension_count: intRange(r.extension_count, 0, 1000)
      ? r.extension_count : 0,
    room_live: r.room_live === 1 ? 1 : 0,
    last_room_seq: seqOk(r.last_room_seq) ? r.last_room_seq : 0,
    created_at: tsOrNull(r.created_at) ?? 0,
    updated_at: tsOrNull(r.updated_at) ?? 0,
  };
}
/** Lazy ring timeout: a ringing call older than the timeout is missed.
 *  Returns the (possibly updated) row; inserts the missed-call inbox
 *  notification once (dedupe_key). */
export async function sweepCall(
  db: D1Database, call: CallRow, now: number, env?: Env,
): Promise<CallRow> {
  try {
    if (!callOk(call) || !tsOk(now) || !dbShapeOk(db)) return safeCallRow(call);
    const timeout = intRange(CALL_RING_TIMEOUT_MS, 0, 3600_000)
      ? CALL_RING_TIMEOUT_MS : 45000;
    if (call.state === 'accepted') {
      // A crashed client never sends end: without this sweep the row
      // stays accepted forever and the per-user busy guard below would
      // lock both parties out of every future call.
      const stale = intRange(CALL_ACCEPTED_STALE_MS, 0, 7 * 24 * 3600_000)
        ? CALL_ACCEPTED_STALE_MS : 12 * 3600_000;
      const since = tsOk(call.answered_at) ? call.answered_at : call.created_at;
      if (now - since <= stale) return call;
      await db.prepare(
        "UPDATE calls SET state = 'ended', ended_at = ?, " +
        "end_reason = 'stale_accepted' WHERE id = ? AND state = 'accepted'",
      ).bind(now, call.id).run();
      const updatedStale = await db.prepare('SELECT * FROM calls WHERE id = ?')
        .bind(call.id).first<CallRow>();
      return updatedStale && callOk(updatedStale) && updatedStale.id === call.id
        ? updatedStale : call;
    }
    if (call.state !== 'ringing' || now - call.created_at <= timeout) {
      return call;
    }
  } catch { return safeCallRow(call); }
  const swept = await db.prepare(
    "UPDATE calls SET state = 'missed', ended_at = ?, end_reason = 'ring_timeout' " +
    "WHERE id = ? AND state = 'ringing'",
  ).bind(now, call.id).run();
  // Only the sweep that actually flipped ringing->missed notifies;
  // dedupe_key is the backstop against a racing second sweep.
  const changes = (swept as { meta?: { changes?: unknown } })?.meta?.changes;
  if (changes === 1) {
    await notifyChatEvent(env, db, {
      userId: call.callee_id, country: call.country_code,
      kind: 'missed_call', category: 'call',
      params: { call_id: call.id, conversation_id: call.conversation_id,
        caller_id: call.caller_id,
        from_user_id: call.caller_id, hasVideo: call.kind === 'video',
        kind: call.kind },
      deepLink: `/chat?convo=${call.conversation_id}`,
      dedupeKey: `call:${call.id}:missed`, now,
    });
  }
  const updated = await db.prepare('SELECT * FROM calls WHERE id = ?')
    .bind(call.id).first<CallRow>();
  return updated && callOk(updated) && updated.id === call.id
    ? updated : call;
}

/**
 * Per-user busy guard: the first still-active (ringing within the ring
 * timeout, or accepted within the stale bound) call involving any of
 * `userIds` in this country, after sweeping timed-out ringing rows to
 * missed and stale accepted rows to ended. Busy used to be checked
 * only inside one conversation, so a call from another conversation
 * rang on top of a live call. The DB trigger in migration 0050 is the
 * atomic backstop for two starts racing in different conversation DOs;
 * this check is what produces the clean 409 in the normal path.
 */
async function activeCallForUsers(
  ctx: ChatCtx, userIds: string[], excludeCallId: string | null,
): Promise<CallRow | null> {
  const ids = [...new Set(userIds.filter((u) => cleanId(u) !== null))];
  if (!ids.length) return null;
  const marks = ids.map(() => '?').join(', ');
  const raw: unknown = await ctx.db.prepare(
    'SELECT * FROM calls WHERE country_code = ? ' +
    "AND state IN ('ringing', 'accepted') " +
    `AND (caller_id IN (${marks}) OR callee_id IN (${marks})) ` +
    'ORDER BY created_at ASC LIMIT 20',
  ).bind(ctx.country, ...ids, ...ids).all<CallRow>();
  if (!isPlainObj(raw) || !Array.isArray(raw.results)) {
    throw new Error('internal_error');
  }
  let selfBusy: CallRow | null = null;
  let peerBusy: CallRow | null = null;
  for (const row of raw.results as unknown[]) {
    if (!callOk(row) || row.country_code !== ctx.country
      || row.id === excludeCallId) continue;
    if (!ids.includes(row.caller_id) && !ids.includes(row.callee_id)) continue;
    const swept = await sweepCall(ctx.db, row, ctx.now, ctx.env);
    if (swept.state !== 'ringing' && swept.state !== 'accepted') continue;
    if (swept.caller_id === ctx.actorId || swept.callee_id === ctx.actorId) {
      selfBusy ??= swept;
    } else {
      peerBusy ??= swept;
    }
  }
  return selfBusy ?? peerBusy;
}

function busyResult(ctx: ChatCtx, active: CallRow): EngineResult {
  // Self-busy may name the caller's own call so the client can resume
  // it; peer-busy must never leak the peer's other call/conversation.
  if (active.caller_id === ctx.actorId || active.callee_id === ctx.actorId) {
    return err(409, 'call_self_busy', {
      call_id: active.id, conversation_id: active.conversation_id,
    });
  }
  return err(409, 'call_peer_busy');
}

async function startCallImpl(
  ctx: ChatCtx,
  input: { kind: string; clientCallId: string; listingId: string | null },
  create: CreateConvoSpec | null,
): Promise<EngineResult> {
  const verdictCtx = chatCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('conversation');
  if (verdictCtx === 'internal') return internalError();
  if (!isPlainObj(input)
    || (input.kind !== 'audio' && input.kind !== 'video')
    || !clientIdOk(input.clientCallId) || !optCleanId(input.listingId)) {
    return err(400, 'call_invalid');
  }
  const loaded = await ensureConversation(ctx, create);
  if (loaded === 'invalid_create') return err(400, 'create_invalid');
  if (!loaded) return notFound('conversation');
  if (!participantOf(loaded.participants, ctx.actorId)) return notFound('conversation');
  // Sample listings: chat allowed, phone/call refused (deepest
  // point, so HTTP voice + masked-call + WS all share the law).
  if (await isDemoListing(ctx.db, ctx.country,
    input.listingId ?? loaded.convo.listing_id)) {
    return err(403, DEMO_LISTING_CODE);
  }
  const other = loaded.participants.find((p) => p.user_id !== ctx.actorId);
  if (!other) return err(409, 'no_call_peer');

  const deduped = await ctx.db.prepare(
    'SELECT * FROM calls WHERE caller_id = ? AND client_call_id = ?',
  ).bind(ctx.actorId, input.clientCallId).first<CallRow>();
  if (deduped) {
    if (!callOk(deduped) || deduped.caller_id !== ctx.actorId
      || deduped.client_call_id !== input.clientCallId) {
      return err(409, 'client_call_id_conflict');
    }
    if (deduped.conversation_id !== ctx.conversationId
      || deduped.country_code !== ctx.country || deduped.kind !== input.kind) {
      return err(409, 'client_call_id_conflict');
    }
    const swept = await sweepCall(ctx.db, deduped, ctx.now, ctx.env);
    return ok({ call: callView(swept, ctx.actorId), deduped: true });
  }

  if (await blockedBetween(ctx.db, ctx.country, ctx.actorId, other.user_id)) {
    return err(403, 'messaging_unavailable');
  }
  // Glare / busy: one ringing call per conversation.
  const ringing = await ctx.db.prepare(
    "SELECT * FROM calls WHERE conversation_id = ? AND country_code = ? AND state = 'ringing'",
  ).bind(ctx.conversationId, ctx.country).first<CallRow>();
  if (ringing && callOk(ringing)
    && ringing.conversation_id === ctx.conversationId
    && ringing.country_code === ctx.country) {
    const swept = await sweepCall(ctx.db, ringing, ctx.now, ctx.env);
    if (swept.state === 'ringing') {
      return err(409, 'call_already_ringing', { call_id: swept.id });
    }
  }
  const busy = await activeCallForUsers(
    ctx, [ctx.actorId, other.user_id], null);
  if (busy) return busyResult(ctx, busy);
  const id = crypto.randomUUID();
  try {
    await ctx.db.prepare(
      'INSERT INTO calls (id, country_code, conversation_id, listing_id, caller_id, ' +
      'callee_id, kind, state, client_call_id, created_at) ' +
      "VALUES (?, ?, ?, ?, ?, ?, ?, 'ringing', ?, ?)",
    ).bind(
      id, ctx.country, ctx.conversationId, input.listingId ?? loaded.convo.listing_id,
      ctx.actorId, other.user_id, input.kind, input.clientCallId, ctx.now,
    ).run();
  } catch (e) {
    // Migration 0050 trigger aborted a racing insert (the peer or the
    // caller entered a call in another conversation between the check
    // above and this insert): answer the same clean busy 409.
    const raced = await activeCallForUsers(
      ctx, [ctx.actorId, other.user_id], null).catch(() => null);
    if (raced) return busyResult(ctx, raced);
    throw e;
  }
  const row = await ctx.db.prepare('SELECT * FROM calls WHERE id = ?')
    .bind(id).first<CallRow>();
  if (!row || !callOk(row) || row.id !== id
    || row.conversation_id !== ctx.conversationId
    || row.country_code !== ctx.country
    || row.caller_id !== ctx.actorId) return internalError();
  const view = callView(row, ctx.actorId);
  return ok({ call: view, deduped: false }, [{
    to: other.user_id,
    event: { type: 'call_incoming', call: callView(row, other.user_id) },
  }], 201);
}

async function loadCallForActor(
  ctx: ChatCtx, callId: string,
): Promise<{ call: CallRow } | { error: EngineResult }> {
  if (cleanId(callId) === null) return { error: notFound('call') };
  const call = await ctx.db.prepare(
    'SELECT * FROM calls WHERE id = ? AND country_code = ? AND conversation_id = ?',
  ).bind(callId, ctx.country, ctx.conversationId).first<CallRow>();
  if (!call || !callOk(call) || call.id !== callId
    || call.country_code !== ctx.country
    || call.conversation_id !== ctx.conversationId
    || (call.caller_id !== ctx.actorId && call.callee_id !== ctx.actorId)) {
    return { error: notFound('call') };
  }
  return { call: await sweepCall(ctx.db, call, ctx.now, ctx.env) };
}

async function respondCallImpl(
  ctx: ChatCtx, callId: string, action: string,
): Promise<EngineResult> {
  const verdictCtx = chatCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('call');
  if (verdictCtx === 'internal') return internalError();
  if (!['accept', 'reject', 'cancel', 'end', 'fail', 'timeout']
    .includes(action)) return err(400, 'call_action_invalid');
  const loaded = await loadCallForActor(ctx, callId);
  if ('error' in loaded) return loaded.error;
  const { call } = loaded;
  const actor = call.caller_id === ctx.actorId ? 'caller' : 'callee';
  const nextRaw: unknown = nextCallState(call.state, action, actor);
  if (nextRaw !== null
    && (typeof nextRaw !== 'string' || !CALL_STATES.has(nextRaw))) {
    return internalError();
  }
  const next = nextRaw as string | null;
  if (!next) {
    return err(409, 'call_state_conflict', { state: call.state, action });
  }
  if (next === 'accepted') {
    // Accepting a second call while already talking elsewhere (legacy
    // ringing rows, or a race the start guard could not see) is busy,
    // never a silent double-accept. Reject/cancel/end stay available.
    const busy = await activeCallForUsers(ctx, [ctx.actorId], call.id);
    if (busy) return busyResult(ctx, busy);
  }
  const answeredAt = next === 'accepted' ? ctx.now : call.answered_at;
  const endedAt = ['rejected', 'cancelled', 'ended', 'failed'].includes(next)
    ? ctx.now : call.ended_at;
  try {
    // State-guarded transition: a terminal state (cancelled/ended/…)
    // landing between the load above and this update must win -- an
    // ended session can never be answered back to accepted.
    const res = await ctx.db.prepare(
      'UPDATE calls SET state = ?, answered_at = ?, ended_at = ?, '
      + 'end_reason = ? WHERE id = ? AND state = ?',
    ).bind(next, answeredAt, endedAt, action, callId, call.state).run();
    const changes = (res as { meta?: { changes?: unknown } })?.meta?.changes;
    if (changes === 0) {
      const nowRow = await ctx.db.prepare(
        'SELECT * FROM calls WHERE id = ?',
      ).bind(callId).first<CallRow>();
      const state = nowRow && callOk(nowRow) && nowRow.id === callId
        ? nowRow.state : call.state;
      return err(409, 'call_state_conflict', { state, action });
    }
  } catch (e) {
    if (next === 'accepted') {
      const raced = await activeCallForUsers(ctx, [ctx.actorId], call.id)
        .catch(() => null);
      if (raced) return busyResult(ctx, raced);
    }
    throw e;
  }
  const updated = await ctx.db.prepare('SELECT * FROM calls WHERE id = ?')
    .bind(callId).first<CallRow>();
  if (!updated || !callOk(updated) || updated.id !== callId
    || updated.conversation_id !== ctx.conversationId
    || updated.country_code !== ctx.country) return internalError();
  const otherId = actor === 'caller' ? call.callee_id : call.caller_id;
  return ok({ call: callView(updated, ctx.actorId) }, [{
    to: otherId,
    event: {
      type: 'call_state', call: callView(updated, otherId),
    },
  }]);
}

const SIGNAL_TYPES = new Set([
  'offer', 'answer', 'ice', 'renegotiate', 'hangup', 'mute',
  'video_toggle',
]);
async function signalCallImpl(
  ctx: ChatCtx, callId: string, signalRaw: SignalValue,
): Promise<EngineResult> {
  const verdictCtx = chatCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('call');
  if (verdictCtx === 'internal') return internalError();
  if (!isPlainObj(signalRaw) || typeof signalRaw.type !== 'string'
    || !SIGNAL_TYPES.has(signalRaw.type)
    || !clientIdOk(signalRaw.client_signal_id)) {
    return err(400, 'signal_invalid');
  }
  const payloadClean = (() => {
    if (!isPlainObj(signalRaw.payload)) return null;
    const cleaned = cleanValue(signalRaw.payload, 0, 65536);
    if (!isPlainObj(cleaned)) return null;
    try {
      return JSON.stringify(cleaned).length <= 65536 ? cleaned : null;
    } catch { return null; }
  })();
  if (!payloadClean) return err(400, 'signal_invalid');
  const signal: SignalValue = {
    type: signalRaw.type,
    client_signal_id: signalRaw.client_signal_id,
    payload: payloadClean,
  };
  const loaded = await loadCallForActor(ctx, callId);
  if ('error' in loaded) return loaded.error;
  const { call } = loaded;
  const existing = await ctx.db.prepare(
    'SELECT * FROM call_signals WHERE call_id = ? AND client_signal_id = ?',
  ).bind(callId, signal.client_signal_id)
    .first<{ id: string; call_id?: string; seq: number;
      from_user_id: string; type: string }>();
  if (existing) {
    if (!isPlainObj(existing) || cleanId(existing.id) === null
      || !intRange(existing.seq, 1, 1e12)
      || (existing.call_id !== undefined && existing.call_id !== callId)) {
      return err(409, 'client_signal_id_conflict');
    }
    if (existing.from_user_id !== ctx.actorId || existing.type !== signal.type) {
      return err(409, 'client_signal_id_conflict');
    }
    return ok({ signal_id: existing.id, seq: existing.seq, deduped: true });
  }
  if (!['ringing', 'accepted'].includes(call.state)) {
    return err(409, 'call_not_active', { state: call.state });
  }
  // S12 direction guard: only the caller offers (incl. ICE-restart
  // offers), only the callee answers. A reversed SDP used to be
  // stored/broadcast and wedged both peers' signaling state.
  if (signal.type === 'offer' && ctx.actorId !== call.caller_id) {
    return err(409, 'call_signal_direction', { state: call.state });
  }
  if (signal.type === 'answer' && ctx.actorId !== call.callee_id) {
    return err(409, 'call_signal_direction', { state: call.state });
  }
  const seq = call.last_signal_seq + 1;
  const id = crypto.randomUUID();
  const batch = await ctx.db.batch([
    ctx.db.prepare(
      'INSERT INTO call_signals (id, call_id, country_code, from_user_id, ' +
      'client_signal_id, seq, type, payload_json, created_at) ' +
      'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (' +
      "SELECT 1 FROM calls WHERE id = ? AND state IN ('ringing', 'accepted'))",
    ).bind(
      id, callId, ctx.country, ctx.actorId, signal.client_signal_id, seq,
      signal.type, JSON.stringify(signal.payload), ctx.now, callId,
    ),
    ctx.db.prepare(
      'UPDATE calls SET last_signal_seq = ? WHERE id = ? '
      + "AND state IN ('ringing', 'accepted')",
    ).bind(seq, callId),
  ]);
  const sigChanges = (batch as { meta?: { changes?: unknown } }[])?.[0]
    ?.meta?.changes;
  if (sigChanges === 0) {
    return err(409, 'call_not_active', { state: call.state });
  }
  const otherId = call.caller_id === ctx.actorId ? call.callee_id : call.caller_id;
  return ok({ signal_id: id, seq, deduped: false }, [{
    to: otherId,
    event: {
      type: 'call_signal', call_id: callId, seq,
      from_user_id: ctx.actorId, signal_type: signal.type,
      payload: signal.payload,
    },
  }], 201);
}

// --- Auctions -------------------------------------------------------------------
async function loadAuction(ctx: AuctionCtx): Promise<AuctionRow | null> {
  const row = await ctx.db.prepare(
    'SELECT * FROM auctions WHERE listing_id = ? AND country_code = ?',
  ).bind(ctx.listingId, ctx.country).first<AuctionRow>();
  if (!row || !auctionOk(row) || row.listing_id !== ctx.listingId
    || row.country_code !== ctx.country) return null;
  return row;
}

/**
 * Archive the listing behind a terminal auction so it leaves every
 * public feed: sold when a winner met the reserve (or buy-now),
 * expired otherwise. The listing row stays readable as the archive
 * page (detail allows terminal-auction listings) and relist clones it.
 */
export async function archiveAuctionListing(
  db: D1Database, auction: AuctionRow, now: number,
): Promise<void> {
  try {
    const reserveMet = auction.reserve_price_minor === null
      || (auction.current_price_minor !== null
        && auction.current_price_minor >= auction.reserve_price_minor);
    const sold = auction.status === 'sold'
      || (auction.current_winner_id !== null && reserveMet
        && auction.status === 'ended');
    await db.prepare(
      'UPDATE listings SET status = ?, updated_at = ? WHERE id = ? ' +
      "AND country_code = ? AND status IN ('active', 'paused')",
    ).bind(sold ? 'sold' : 'expired', now, auction.listing_id,
      auction.country_code).run();
  } catch { /* archive is best-effort beside the auction flip */ }
}

/**
 * Lazy lifecycle, driven by reads/bids/cron alike:
 * - scheduled + listing approved (active) -> live. The whole window
 *   shifts by the moderation delay so approval time never eats the
 *   auction duration the seller chose.
 * - live + listing no longer active (paused/hidden) -> scheduled,
 *   bidding stops until it is active again.
 * - live past ends_at -> ended + listing archived.
 */
export async function sweepAuction(
  db: D1Database, auction: AuctionRow, now: number,
): Promise<AuctionRow> {
  if (!auctionOk(auction) || !tsOk(now) || !dbShapeOk(db)) return safeAuctionRow(auction);
  let listingStatus: string | null = null;
  try {
    const row = await db.prepare(
      'SELECT status FROM listings WHERE id = ? AND country_code = ?',
    ).bind(auction.listing_id, auction.country_code)
      .first<{ status: string }>();
    listingStatus = row && typeof row.status === 'string'
      ? row.status : null;
  } catch { listingStatus = null; }
  const reload = async (): Promise<AuctionRow> => {
    const updated = await db.prepare('SELECT * FROM auctions WHERE id = ?')
      .bind(auction.id).first<AuctionRow>();
    return updated && auctionOk(updated) && updated.id === auction.id
      ? updated : auction;
  };
  if (auction.status === 'scheduled' && listingStatus === 'active'
      && now >= auction.starts_at) {
    const shift = Math.max(0, now - auction.starts_at);
    // Guard on the exact window we read: a racing sweep/bid that
    // already shifted or extended the auction must not be shifted
    // a second time by this stale copy.
    await db.prepare(
      "UPDATE auctions SET status = 'live', starts_at = starts_at + ?, " +
      'ends_at = ends_at + ?, updated_at = ? WHERE id = ? ' +
      "AND status = 'scheduled' AND starts_at = ? AND ends_at = ?",
    ).bind(shift, shift, now, auction.id,
      auction.starts_at, auction.ends_at).run();
    return reload();
  }
  if (auction.status === 'live' && listingStatus !== null
      && listingStatus !== 'active' && now < auction.ends_at) {
    await db.prepare(
      "UPDATE auctions SET status = 'scheduled', starts_at = ?, " +
      "updated_at = ? WHERE id = ? AND status = 'live' AND ends_at = ?",
    ).bind(now, now, auction.id, auction.ends_at).run();
    return reload();
  }
  if (auction.status !== 'live' || now < auction.ends_at) return auction;
  // ends_at guard: an anti-snipe bid that extended the auction
  // after this row was loaded (sweeps run outside the auction DO:
  // REST reads, listings, cron) must never be ended early.
  const flip = await db.prepare(
    "UPDATE auctions SET status = 'ended', updated_at = ? WHERE id = ? " +
    "AND status = 'live' AND ends_at <= ?",
  ).bind(now, auction.id, now).run();
  const updated = await reload();
  if (flip && typeof flip === 'object'
      && (flip as { meta?: { changes?: number } }).meta?.changes === 1) {
    await archiveAuctionListing(db, updated, now);
  }
  return updated;
}

/**
 * Anti-shill + reputation gate (no money, no auto-ban): identity
 * overlap with the seller blocks the bid outright; softer signals
 * (brand-new account, bidding only on this seller, rapid-fire bids,
 * repeated alternation with one rival) raise a human-review fraud
 * alert while the bid still lands. Three winner/seller no-shows in
 * 90 days pause bidding until they age out.
 */
async function auctionBidGate(
  ctx: AuctionCtx, auction: AuctionRow,
): Promise<EngineResult | null> {
  try {
    const noShows = await ctx.db.prepare(
      'SELECT COUNT(*) AS n FROM audit_log WHERE actor_id = ? ' +
      "AND country_code = ? AND action IN " +
      "('auction_reputation.winner_no_show', " +
      "'auction_reputation.seller_no_show') AND created_at > ?",
    ).bind(ctx.actorId, ctx.country, ctx.now - 90 * 86400_000)
      .first<{ n: number }>();
    if (noShows && noShows.n >= 3) {
      return err(403, 'auction_reputation_hold');
    }
    // Identity subjects are globally unique, so overlap shows up as a
    // shared verified email/phone across the two accounts' identities.
    const shared = await ctx.db.prepare(
      'SELECT 1 AS x FROM identities a JOIN identities b ON ' +
      '((a.email IS NOT NULL AND a.email = b.email) OR ' +
      '(a.phone_e164 IS NOT NULL AND a.phone_e164 = b.phone_e164)) ' +
      'WHERE a.user_id = ? AND b.user_id = ? LIMIT 1',
    ).bind(ctx.actorId, auction.seller_id).first();
    const sharedContact = await ctx.db.prepare(
      'SELECT 1 AS x FROM users a JOIN users b ON ' +
      '((a.email IS NOT NULL AND a.email = b.email) OR ' +
      '(a.phone_e164 IS NOT NULL AND a.phone_e164 = b.phone_e164)) ' +
      'WHERE a.id = ? AND b.id = ? LIMIT 1',
    ).bind(ctx.actorId, auction.seller_id).first();
    if (shared || sharedContact) {
      await raiseShillAlert(ctx, auction, 100,
        ['identity_overlap_with_seller']);
      return err(403, 'shill_bid_blocked');
    }
    const reasons: string[] = [];
    let score = 0;
    const me = await ctx.db.prepare(
      'SELECT created_at, email_verified_at, phone_verified_at ' +
      'FROM users WHERE id = ? AND country_code = ?',
    ).bind(ctx.actorId, ctx.country).first<{
      created_at: number; email_verified_at: number | null;
      phone_verified_at: number | null }>();
    if (me && ctx.now - me.created_at < 3600_000
        && !me.email_verified_at && !me.phone_verified_at) {
      score += 30; reasons.push('new_unverified_account');
    }
    const rapid = await ctx.db.prepare(
      'SELECT COUNT(*) AS n FROM bids WHERE bidder_id = ? ' +
      'AND country_code = ? AND created_at > ?',
    ).bind(ctx.actorId, ctx.country, ctx.now - 60_000)
      .first<{ n: number }>();
    if (rapid && rapid.n >= 10) {
      return err(429, 'bid_rate_limited');
    }
    if (rapid && rapid.n >= 5) {
      score += 20; reasons.push('rapid_bidding');
    }
    const sellerOnly = await ctx.db.prepare(
      'SELECT COUNT(*) AS n, COUNT(DISTINCT a.seller_id) AS sellers ' +
      'FROM bids bd JOIN auctions a ON a.id = bd.auction_id ' +
      'WHERE bd.bidder_id = ? AND bd.country_code = ?',
    ).bind(ctx.actorId, ctx.country)
      .first<{ n: number; sellers: number }>();
    if (sellerOnly && sellerOnly.n >= 3 && sellerOnly.sellers === 1) {
      score += 30; reasons.push('bids_only_on_this_seller');
    }
    if (score >= 50) await raiseShillAlert(ctx, auction, score, reasons);
  } catch { /* gate failure never blocks a legitimate bid */ }
  return null;
}

async function raiseShillAlert(
  ctx: AuctionCtx, auction: AuctionRow, score: number,
  reasons: string[],
): Promise<void> {
  try {
    await ctx.db.prepare(
      'INSERT INTO fraud_alerts (id, country_code, user_id, kind, ' +
      'severity, score, threshold, level, details_json, reasons_json, ' +
      'signals_json, status, occurrences, first_seen_at, last_seen_at, ' +
      'created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 50, ?, ?, ?, ?, ' +
      "'open', 1, ?, ?, ?, ?) " +
      'ON CONFLICT(country_code, user_id) WHERE status IN ' +
      "('open', 'reviewing') DO UPDATE SET " +
      'score = MAX(fraud_alerts.score, excluded.score), ' +
      'reasons_json = excluded.reasons_json, ' +
      'details_json = excluded.details_json, ' +
      'occurrences = fraud_alerts.occurrences + 1, ' +
      'last_seen_at = excluded.last_seen_at, ' +
      'updated_at = excluded.updated_at',
    ).bind(
      crypto.randomUUID(), ctx.country, ctx.actorId, 'auction_shill',
      score >= 80 ? 'high' : 'medium', Math.min(100, score),
      score >= 60 ? 'high' : 'medium',
      JSON.stringify({ auction_id: auction.id,
        listing_id: auction.listing_id, seller_id: auction.seller_id }),
      JSON.stringify(reasons), JSON.stringify({ reasons }),
      ctx.now, ctx.now, ctx.now, ctx.now,
    ).run();
  } catch { /* alert queue is best-effort beside the bid */ }
}

async function recordBid(
  ctx: AuctionCtx,
  auction: AuctionRow,
  input: { amountMinor: number; clientBidId: string; kind: 'bid' | 'buy_now' },
): Promise<EngineResult> {
  const existing = await ctx.db.prepare(
    'SELECT * FROM bids WHERE bidder_id = ? AND client_bid_id = ?',
  ).bind(ctx.actorId, input.clientBidId)
    .first<{ id: string; auction_id: string; bidder_id?: string;
      amount_minor: number; seq: number; kind: string }>();
  if (existing) {
    if (!isPlainObj(existing) || cleanId(existing.id) === null
      || !intRange(existing.seq, 1, 1e12)
      || !moneyOk(existing.amount_minor)
      || (existing.bidder_id !== undefined
        && existing.bidder_id !== ctx.actorId)) {
      return err(409, 'client_bid_id_conflict');
    }
    if (existing.auction_id !== auction.id
      || existing.amount_minor !== input.amountMinor
      || existing.kind !== input.kind) {
      return err(409, 'client_bid_id_conflict');
    }
    return ok({
      bid: { id: existing.id, seq: existing.seq, amount_minor: existing.amount_minor },
      auction: auctionView(auction, ctx.now), deduped: true,
    });
  }
  const previousWinner = cleanId(auction.current_winner_id);
  const seq = auction.bid_count + 1;
  if (!seqOk(seq) || !moneyOk(input.amountMinor)
    || input.amountMinor <= 0 || !clientIdOk(input.clientBidId)) {
    return err(400, 'bid_invalid');
  }
  const bidId = crypto.randomUUID();
  const isBuyNow = input.kind === 'buy_now';
  const newEndsRaw: unknown = isBuyNow
    ? ctx.now
    : extendedEndsAt(auction.ends_at, ctx.now, auction.extension_count);
  if (!tsOk(newEndsRaw)
    || (!isBuyNow && newEndsRaw < auction.ends_at)
    || newEndsRaw > ctx.now + 7 * 24 * 3600_000) {
    return internalError();
  }
  const newEnds = newEndsRaw;
  const extended = newEnds !== auction.ends_at;
  // Atomic claim against writers OUTSIDE the auction DO (REST/cron
  // sweeps, seller cancel): the bid row only lands while the auction
  // is still exactly the live row we validated (same bid_count and
  // ends_at). Without this, a sweep flipping live->ended (or a
  // cancel) between load and batch was overwritten back to 'live'
  // by the unguarded UPDATE below, resurrecting a finished auction
  // with a bid recorded after its end.
  const stillLive = 'EXISTS (SELECT 1 FROM auctions WHERE id = ? ' +
    "AND country_code = ? AND status = 'live' AND bid_count = ? " +
    'AND ends_at = ?)';
  const statements = [
    ctx.db.prepare(
      'INSERT INTO bids (id, auction_id, country_code, bidder_id, client_bid_id, ' +
      'seq, amount_minor, kind, created_at) ' +
      `SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${stillLive}`,
    ).bind(
      bidId, auction.id, ctx.country, ctx.actorId, input.clientBidId, seq,
      input.amountMinor, input.kind, ctx.now,
      auction.id, ctx.country, auction.bid_count, auction.ends_at,
    ),
    ctx.db.prepare(
      'UPDATE auctions SET current_price_minor = ?, current_winner_id = ?, ' +
      'bid_count = ?, ends_at = ?, extended_until = ?, extension_count = ?, ' +
      'status = ?, updated_at = ? WHERE id = ? AND country_code = ? ' +
      "AND status = 'live' AND bid_count = ? AND ends_at = ?",
    ).bind(
      input.amountMinor, ctx.actorId, seq, newEnds,
      extended || isBuyNow ? newEnds : auction.extended_until,
      auction.extension_count + (extended && !isBuyNow ? 1 : 0),
      isBuyNow ? 'sold' : 'live', ctx.now, auction.id, ctx.country,
      auction.bid_count, auction.ends_at,
    ),
  ];
  const batch = await ctx.db.batch(statements);
  const inserted = (batch as { meta?: { changes?: unknown } }[])?.[0]
    ?.meta?.changes;
  if (inserted !== 1) {
    const fresh = await loadAuction(ctx);
    return err(422, fresh && fresh.status === 'live'
      ? 'bid_too_low' : 'auction_not_live', {
      ...(fresh ? { auction: auctionView(fresh, ctx.now) } : {}),
    });
  }
  if (previousWinner && previousWinner !== ctx.actorId) {
    await notifyChatEvent(ctx.env, ctx.db, {
      userId: previousWinner, country: ctx.country,
      kind: 'auction_outbid', category: 'offer',
      params: { listing_id: ctx.listingId,
        amount_minor: input.amountMinor, from_user_id: ctx.actorId },
      deepLink: `/listing/${ctx.listingId}`,
      dedupeKey: `bid:${bidId}:outbid`, now: ctx.now,
    });
  }
  // Seller side was silent: a new bid and especially a buy-now sale
  // only reached an already-open auction room socket.
  if (auction.seller_id && auction.seller_id !== ctx.actorId) {
    await notifyChatEvent(ctx.env, ctx.db, {
      userId: auction.seller_id, country: ctx.country,
      kind: isBuyNow ? 'auction_sold' : 'auction_bid', category: 'offer',
      params: { listing_id: ctx.listingId, auction_id: auction.id,
        amount_minor: input.amountMinor, from_user_id: ctx.actorId },
      deepLink: `/listing/${ctx.listingId}`,
      dedupeKey: `bid:${bidId}:seller`, now: ctx.now,
    });
  }
  if (isBuyNow) {
    await notifyChatEvent(ctx.env, ctx.db, {
      userId: ctx.actorId, country: ctx.country,
      kind: 'auction_won', category: 'offer',
      params: { listing_id: ctx.listingId, auction_id: auction.id,
        amount_minor: input.amountMinor,
        from_user_id: auction.seller_id },
      deepLink: `/listing/${ctx.listingId}`,
      dedupeKey: `auction:${auction.id}:ended:winner`, now: ctx.now,
    });
  }
  const updated = await loadAuction(ctx);
  if (!updated) return internalError();
  if (isBuyNow) await archiveAuctionListing(ctx.db, updated, ctx.now);
  const view = auctionView(updated, ctx.now);
  return ok({
    bid: { id: bidId, seq, amount_minor: input.amountMinor, kind: input.kind },
    auction: view, deduped: false, extended,
  }, [{
    to: 'all',
    event: {
      type: isBuyNow ? 'auction_sold' : 'bid',
      listing_id: ctx.listingId, auction: view,
      bid: { seq, amount_minor: input.amountMinor, kind: input.kind },
    },
  }], 201);
}

async function placeBidImpl(
  ctx: AuctionCtx,
  input: { amountMinor: number; clientBidId: string },
): Promise<EngineResult> {
  const verdictCtx = auctionCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('auction');
  if (verdictCtx === 'internal') return internalError();
  if (!isPlainObj(input) || !clientIdOk(input.clientBidId)) {
    return err(400, 'bid_invalid');
  }
  let auction = await loadAuction(ctx);
  if (!auction) return notFound('auction');
  auction = await sweepAuction(ctx.db, auction, ctx.now);
  // Dedupe replay wins over state checks (the bid already landed).
  const replay = await ctx.db.prepare(
    'SELECT id FROM bids WHERE bidder_id = ? AND client_bid_id = ?',
  ).bind(ctx.actorId, input.clientBidId).first<{ id: string }>();
  if (replay) {
    return recordBid(ctx, auction, { ...input, kind: 'bid' });
  }
  // No bidding on a sample listing, even if an auction row exists.
  if (await isDemoListing(ctx.db, ctx.country, ctx.listingId)) {
    return err(403, DEMO_LISTING_CODE);
  }
  if (auction.seller_id === ctx.actorId) return err(403, 'seller_cannot_bid');
  const gate = await auctionBidGate(ctx, auction);
  if (gate) return gate;
  const verdictRaw: unknown = validateBid({
    amountMinor: input.amountMinor,
    currentPriceMinor: auction.current_price_minor,
    startPriceMinor: auction.start_price_minor,
    minIncrementMinor: auction.min_increment_minor,
    endsAt: auction.ends_at, nowMs: ctx.now, status: auction.status,
  });
  if (!isPlainObj(verdictRaw)) return internalError();
  const verdict = verdictRaw as {
    error?: unknown; minimum_minor?: unknown; value?: unknown;
  };
  if (verdict.error !== undefined) {
    if (typeof verdict.error !== 'string'
      || !['amount_invalid', 'auction_not_live', 'auction_ended',
        'bid_too_low'].includes(verdict.error)) return internalError();
    return err(422, verdict.error, {
      ...(moneyOk(verdict.minimum_minor)
        ? { minimum_minor: verdict.minimum_minor } : {}),
      auction: auctionView(auction, ctx.now),
    });
  }
  return recordBid(ctx, auction, { ...input, kind: 'bid' });
}

async function buyNowImpl(
  ctx: AuctionCtx,
  input: { clientBidId: string },
): Promise<EngineResult> {
  const verdictCtx = auctionCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('auction');
  if (verdictCtx === 'internal') return internalError();
  if (!isPlainObj(input) || !clientIdOk(input.clientBidId)) {
    return err(400, 'bid_invalid');
  }
  let auction = await loadAuction(ctx);
  if (!auction) return notFound('auction');
  auction = await sweepAuction(ctx.db, auction, ctx.now);
  if (auction.buy_now_price_minor === null) return err(422, 'buy_now_unavailable');
  const replay = await ctx.db.prepare(
    'SELECT id FROM bids WHERE bidder_id = ? AND client_bid_id = ?',
  ).bind(ctx.actorId, input.clientBidId).first<{ id: string }>();
  if (!replay) {
    if (await isDemoListing(ctx.db, ctx.country, ctx.listingId)) {
      return err(403, DEMO_LISTING_CODE);
    }
    if (auction.seller_id === ctx.actorId) return err(403, 'seller_cannot_bid');
    const gate = await auctionBidGate(ctx, auction);
    if (gate) return gate;
    if (auction.status !== 'live' || ctx.now >= auction.ends_at) {
      return err(422, 'auction_not_live', { auction: auctionView(auction, ctx.now) });
    }
    if (auction.current_price_minor !== null
      && auction.current_price_minor >= auction.buy_now_price_minor) {
      return err(422, 'buy_now_unavailable', { auction: auctionView(auction, ctx.now) });
    }
  }
  return recordBid(ctx, auction, {
    amountMinor: auction.buy_now_price_minor,
    clientBidId: input.clientBidId, kind: 'buy_now',
  });
}

async function roomMessageImpl(
  ctx: AuctionCtx,
  inputRaw: { clientMsgId: string; body: string },
): Promise<EngineResult> {
  const verdictCtx = auctionCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('auction');
  if (verdictCtx === 'internal') return internalError();
  if (!isPlainObj(inputRaw) || !clientIdOk(inputRaw.clientMsgId)
    || typeof inputRaw.body !== 'string') {
    return err(400, 'room_message_invalid');
  }
  const body = stripText(inputRaw.body).trim();
  if (!body || body.length > 1000) {
    return err(400, 'room_message_invalid');
  }
  const input = { clientMsgId: inputRaw.clientMsgId, body };
  const auction = await loadAuction(ctx);
  if (!auction) return notFound('auction');
  const existing = await ctx.db.prepare(
    'SELECT * FROM auction_room_messages WHERE auction_id = ? AND client_msg_id = ?',
  ).bind(auction.id, input.clientMsgId)
    .first<{ id: string; auction_id?: string; seq: number;
      sender_id: string; client_msg_id?: string; body: string;
      created_at?: number }>();
  if (existing) {
    if (!isPlainObj(existing) || cleanId(existing.id) === null
      || !intRange(existing.seq, 1, 1e12)
      || (existing.auction_id !== undefined
        && existing.auction_id !== auction.id)
      || existing.sender_id !== ctx.actorId
      || existing.body !== input.body) {
      return err(409, 'client_msg_id_conflict');
    }
    return ok({ message: {
      id: existing.id, auction_id: auction.id, seq: existing.seq,
      sender_id: existing.sender_id,
      client_msg_id: input.clientMsgId, body: input.body,
      ...(tsOk(existing.created_at)
        ? { created_at: existing.created_at } : {}),
    }, deduped: true });
  }
  const verdict = blockVerdict(input.body, ctx.allowedHosts);
  if (!verdict) return internalError();
  // Same hard block as chat send: an approved appeal for this
  // exact room text spends its one allowance here (peek now,
  // consume atomically just before the insert batch).
  let allowlistId: string | null = null;
  if (verdict.blocked) {
    allowlistId = await allowlistPeekForText(
      ctx.db, ctx.country, ctx.actorId, input.body, ctx.now);
    if (allowlistId === null) {
      const blockEventId = await recordBlockEvent(ctx.db, {
        country: ctx.country, senderId: ctx.actorId,
        receiverId: null, conversationId: null,
        codes: verdict.codes, text: input.body, now: ctx.now,
      });
      return blockedResult(verdict, blockEventId);
    }
  }
  const seq = auction.last_room_seq + 1;
  if (!seqOk(seq)) return internalError();
  if (allowlistId !== null &&
      !(await allowlistConsume(ctx.db, allowlistId, ctx.now))) {
    return blockedResult(verdict);
  }
  const id = crypto.randomUUID();
  await ctx.db.batch([
    ctx.db.prepare(
      'INSERT INTO auction_room_messages (id, auction_id, country_code, sender_id, ' +
      'client_msg_id, seq, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, auction.id, ctx.country, ctx.actorId, input.clientMsgId, seq, input.body, ctx.now),
    ctx.db.prepare(
      'UPDATE auctions SET last_room_seq = ?, updated_at = ? WHERE id = ?',
    ).bind(seq, ctx.now, auction.id),
    ctx.db.prepare(
      'INSERT INTO auction_room_presence (auction_id, user_id, country_code, last_seen_at) ' +
      'VALUES (?, ?, ?, ?) ON CONFLICT(auction_id, user_id) DO UPDATE SET ' +
      'last_seen_at = excluded.last_seen_at',
    ).bind(auction.id, ctx.actorId, ctx.country, ctx.now),
  ]);
  const message = {
    id, auction_id: auction.id, seq, sender_id: ctx.actorId,
    client_msg_id: input.clientMsgId, body: input.body, created_at: ctx.now,
  };
  return ok({ message, deduped: false }, [
    { to: 'all', event: { type: 'room_message', message } },
  ], 201);
}

async function roomPresenceImpl(ctx: AuctionCtx): Promise<EngineResult> {
  const verdictCtx = auctionCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('auction');
  if (verdictCtx === 'internal') return internalError();
  const auction = await loadAuction(ctx);
  if (!auction) return notFound('auction');
  // Throttled: online window is 30s, so a heartbeat inside 10s
  // of the stored stamp needs no rewrite.
  await ctx.db.prepare(
    'INSERT INTO auction_room_presence (auction_id, user_id, country_code, last_seen_at) ' +
    'VALUES (?, ?, ?, ?) ON CONFLICT(auction_id, user_id) DO UPDATE SET ' +
    'last_seen_at = excluded.last_seen_at ' +
    'WHERE auction_room_presence.last_seen_at < excluded.last_seen_at - 10000',
  ).bind(auction.id, ctx.actorId, ctx.country, ctx.now).run();
  const row = await ctx.db.prepare(
    'SELECT COUNT(*) AS n FROM auction_room_presence ' +
    'WHERE auction_id = ? AND country_code = ? AND last_seen_at > ?',
  ).bind(auction.id, ctx.country, ctx.now - 30_000).first<{ n: number }>();
  const onlineCount = isPlainObj(row) && intRange(row.n, 0, 1e9)
    ? row.n : 0;
  return ok({ listing_id: ctx.listingId, online_count: onlineCount }, [{
    to: 'all',
    event: {
      type: 'room_presence', listing_id: ctx.listingId,
      online_count: onlineCount,
    },
  }]);
}

async function roomLiveImpl(
  ctx: AuctionCtx, live: boolean,
): Promise<EngineResult> {
  const verdictCtx = auctionCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('auction');
  if (verdictCtx === 'internal') return internalError();
  if (typeof live !== 'boolean') return err(400, 'room_live_invalid');
  let auction = await loadAuction(ctx);
  if (!auction) return notFound('auction');
  if (auction.seller_id !== ctx.actorId) return err(403, 'not_auction_seller');
  auction = await sweepAuction(ctx.db, auction, ctx.now);
  const status = live && auction.status === 'scheduled' && ctx.now < auction.ends_at
    ? 'live' : auction.status;
  await ctx.db.prepare(
    'UPDATE auctions SET room_live = ?, status = ?, updated_at = ? WHERE id = ?',
  ).bind(live ? 1 : 0, status, ctx.now, auction.id).run();
  const updated = await loadAuction(ctx);
  if (!updated) return internalError();
  const view = auctionView(updated, ctx.now);
  return ok({ auction: view }, [
    { to: 'all', event: { type: 'room_live', listing_id: ctx.listingId, auction: view } },
  ]);
}

/** Open (create if needed) a conversation without sending. */
async function openConversationImpl(
  ctx: ChatCtx, create: CreateConvoSpec | null,
): Promise<EngineResult> {
  const verdictCtx = chatCtxVerdict(ctx);
  if (verdictCtx === 'notfound') return notFound('conversation');
  if (verdictCtx === 'internal') return internalError();
  const loaded = await ensureConversation(ctx, create);
  if (loaded === 'invalid_create') return err(400, 'create_invalid');
  if (!loaded) return notFound('conversation');
  if (!participantOf(loaded.participants, ctx.actorId)) {
    return notFound('conversation');
  }
  return ok({
    conversation_id: ctx.conversationId,
    country_code: ctx.country,
    listing_id: loaded.convo.listing_id,
    last_seq: loaded.convo.last_seq,
  });
}

// Contained public surface: every operation above runs through
// contain(), so malformed inputs/rows/helpers and throwing DB calls
// surface as clean EngineResults, never as DO-crashing exceptions.
export const sendMessage = contain(sendMessageImpl);
export const syncMessages = contain(syncMessagesImpl);
export const advanceReceipts = contain(advanceReceiptsImpl);
export const editMessage = contain(editMessageImpl);
export const deleteMessageForAll = contain(deleteMessageForAllImpl);
export const reactToMessage = contain(reactToMessageImpl);
export const shareLocation = contain(shareLocationImpl);
export const updateLocationShare = contain(updateLocationShareImpl);
export const startCall = contain(startCallImpl);
export const respondCall = contain(respondCallImpl);
export const signalCall = contain(signalCallImpl);
export const placeBid = contain(placeBidImpl);
export const buyNow = contain(buyNowImpl);
export const roomMessage = contain(roomMessageImpl);
export const roomPresence = contain(roomPresenceImpl);
export const roomLive = contain(roomLiveImpl);
export const openConversation = contain(openConversationImpl);
