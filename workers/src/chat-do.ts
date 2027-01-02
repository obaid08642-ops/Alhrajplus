// Phase 4 Durable Objects: one ChatDO per conversation, one AuctionDO
// per auction (instance names '<cc>:chat:<id>' / '<cc>:auction:<id>'
// via logic.mjs doName -- country is part of the identity, so a room
// can never span countries). The DO is the single writer for its
// conversation/auction: every mutation runs through an in-instance
// mutex into chat-engine.ts, which assigns server sequence numbers and
// dedupes client ids against D1. WebSockets use hibernation
// (acceptWebSocket with the user id as tag) so idle connections cost
// ~nothing on the free tier; typing state is ephemeral DO memory with
// a TTL, presence heartbeats land in user_presence.
//
// Trust boundary: DOs are only reachable through the Worker stub.
// chat-routes.ts authenticates the user, resolves the one country, and
// forwards actor/country/conversation as internal headers; the engine
// still re-checks participation + country in D1 on every operation.
import type { Env } from './env.ts';
import { errorJson, jsonNoStore } from './http.ts';
import { dbForCountry, isSupportedCountry } from './logic.mjs';
import {
  TYPING_TTL_MS,
  isTyping,
  validateClientMsgId,
  validateReaction,
  validateSend,
  validateSignal,
} from './chat.mjs';
import {
  advanceReceipts,
  blockedWithPeer,
  buyNow,
  deleteMessageForAll,
  editMessage,
  placeBid,
  reactToMessage,
  respondCall,
  roomLive,
  roomMessage,
  roomPresence,
  sendMessage,
  shareLocation,
  signalCall,
  startCall,
  openConversation,
  syncMessages,
  typingEvent,
  updateLocationShare,
  type AuctionCtx,
  type ChatCtx,
  type CreateConvoSpec,
  type EngineEvent,
  type EngineResult,
} from './chat-engine.ts';
import { pushChatMessage, pushIncomingCall, pushCallCancelled } from './phase6-notifications.ts';
import { DO_QUEUE_MAX_PENDING, WS_MESSAGE_MAX_BYTES } from './scale-guard.mjs';

interface SocketEntry { socket: WebSocket; userId: string }

// Malformed-input bounds (2026-12-22 audits): the DO trust boundary is
// internal, but every header/body/socket field is still validated
// fail-closed so a buggy or hostile caller cannot smuggle unbounded
// ids/hosts, arbitrary participant roles, non-finite numbers, or
// oversized frames into the engine/D1. Caps preserve valid traffic:
// signal payloads may reach 65,536 chars, so the frame cap is 131,072
// BYTES -- which is why the socket cap is the max of the scale-guard
// 65,536-byte default and the frame cap (a 65,536 cap silently drops
// every maximal valid call_signal frame, envelope included).
const MAX_FRAME_BYTES = 131_072;
const WS_FRAME_CAP = Math.max(
  Number.isSafeInteger(WS_MESSAGE_MAX_BYTES) && WS_MESSAGE_MAX_BYTES > 0
    ? WS_MESSAGE_MAX_BYTES : 0,
  MAX_FRAME_BYTES,
);
const QUEUE_CAP = Number.isSafeInteger(DO_QUEUE_MAX_PENDING)
  && DO_QUEUE_MAX_PENDING > 0 ? DO_QUEUE_MAX_PENDING : 100;
const MAX_ID_CHARS = 128;
const MAX_DEDUPE_CHARS = 256;
const MAX_HOSTS = 16;
const MAX_EDIT_CHARS = 4_000;
const MAX_SOCKETS = 1_024;
const MAX_TYPING_ACTORS = 512;
const MAX_EVENTS = 128;
const MAX_RESULT_BODY_CHARS = 1_048_576;
const INVISIBLE_RE =
  /[\u0000-\u0020\u007f-\u009f\u00a0\u00ad\u061c\u1680\u180e\u2000-\u200f\u2028\u2029\u202a-\u202e\u202f\u205f\u2060-\u2064\u2066-\u206f\u3000\ufeff]/;
const INVISIBLE_ALL_RE = new RegExp(INVISIBLE_RE.source, 'g');
// Ids are opaque tokens: no whitespace/invisible, no URL/header
// separators (a comma is how duplicate headers combine), and no lone
// surrogates (which D1/JSON round-trips mangle or reject downstream).
const cleanId = (raw: unknown, max = MAX_ID_CHARS): string | null => {
  if (typeof raw !== 'string') return null;
  if (raw.length < 1 || raw.length > max || INVISIBLE_RE.test(raw)
    || /[,/?#\\]/.test(raw)) return null;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = raw.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return null;
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) return null;
  }
  return raw;
};
const HOST_RE =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const sanitizeHosts = (raw: unknown): string[] => {
  // Bounded scan: an oversized header/meta value fails closed empty
  // instead of splitting/iterating unbounded attacker-controlled data.
  // 16 hosts of <=253 chars need <4,100 chars; 8,192 is generous.
  if (typeof raw === 'string' && raw.length > 8_192) return [];
  const parts = typeof raw === 'string' ? raw.split(',')
    : Array.isArray(raw) ? raw.slice(0, 64) : [];
  const out: string[] = [];
  for (const part of parts) {
    if (typeof part !== 'string') continue;
    const host = part.trim().toLowerCase();
    // Public DNS names only: no IP literals (127.0.0.1, metadata IPs),
    // no .local/.internal suffixes, no all-numeric TLD.
    if (host.length > 253 || !HOST_RE.test(host)) continue;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)
      || host.endsWith('.local') || host.endsWith('.internal')
      || host.endsWith('.home.arpa')
      || /\.\d+$/.test(host)) continue;
    if (!out.includes(host)) {
      out.push(host);
      if (out.length >= MAX_HOSTS) break;
    }
  }
  return out;
};
const safeSeq = (raw: unknown): number | null =>
  typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0
    ? raw : null;
/** Reject duplicate keys and prototype-polluting keys at any depth. */
const hasBadKeys = (text: string): boolean => {
  const stack: Array<{ obj: boolean; keys: Set<string>; expectKey: boolean }> = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') j += 2;
        else if (text[j] === '"') break;
        else j++;
      }
      const top = stack[stack.length - 1];
      if (top?.obj && top.expectKey) {
        let key: unknown;
        try { key = JSON.parse(text.slice(i, j + 1)); } catch { return true; }
        if (typeof key !== 'string' || key === '__proto__'
          || key === 'constructor' || key === 'prototype'
          || top.keys.has(key)) return true;
        top.keys.add(key);
        top.expectKey = false;
      }
      i = j + 1;
      continue;
    }
    if (c === '{') stack.push({ obj: true, keys: new Set(), expectKey: true });
    else if (c === '[') stack.push({ obj: false, keys: new Set(), expectKey: false });
    else if (c === '}' || c === ']') stack.pop();
    else if (c === ',') {
      const top = stack[stack.length - 1];
      if (top?.obj) top.expectKey = true;
    }
    i++;
  }
  return false;
};
const parseOpText = (text: string): Record<string, unknown> | null => {
  if (hasBadKeys(text)) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>) : null;
  } catch { return null; }
};
// A malformed engine result is an internal error, never a fake
// success: bad status/body drops the events too (nothing is
// broadcast for a mutation the caller is told failed). Counts and
// payload sizes are capped so one result cannot amplify into an
// unbounded broadcast. Getter/toJSON throws are contained.
const safeResult = (result: EngineResult): EngineResult => {
  const internal: EngineResult = {
    status: 500,
    body: { detail: 'internal_error', code: 'internal_error' },
    events: [],
  };
  try {
    const r = result as unknown as Record<string, unknown> | null;
    if (!r || typeof r !== 'object') return internal;
    const status = r.status;
    if (typeof status !== 'number' || !Number.isInteger(status)
      || status < 200 || status > 599
      || status === 204 || status === 205 || status === 304) {
      return internal;
    }
    if (!r.body || typeof r.body !== 'object' || Array.isArray(r.body)) {
      return internal;
    }
    const bodyText = JSON.stringify(r.body);
    if (bodyText.length > MAX_RESULT_BODY_CHARS) return internal;
    const rawEvents = Array.isArray(r.events) ? r.events : [];
    const events: EngineEvent[] = [];
    for (const e of rawEvents.slice(0, MAX_EVENTS)) {
      if (!e || typeof e !== 'object') continue;
      const ev = e as Record<string, unknown>;
      const to = ev.to;
      if (to !== 'all' && to !== 'others' && !cleanId(to)) continue;
      if (!ev.event || typeof ev.event !== 'object') continue;
      try {
        if (JSON.stringify(ev.event).length > MAX_FRAME_BYTES) continue;
      } catch { continue; }
      events.push(e as EngineEvent);
    }
    return { status, body: r.body as Record<string, unknown>, events };
  } catch { return internal; }
};
// Only the queue itself may raise this; an engine error whose message
// happens to be 'room_busy' must not be mislabelled as backpressure.
class RoomBusyError extends Error {
  constructor() { super('room_busy'); this.name = 'RoomBusyError'; }
}

abstract class SerializedRoom {
  protected state: DurableObjectState;
  protected env: Env;
  protected sockets = new Map<WebSocket, string>();
  private queue: Promise<unknown> = Promise.resolve();
  private pending = 0;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  /** Single-writer mutex: operations run one at a time, in arrival
   *  order, even across await points inside the engine. */
  protected runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    // Backpressure: a hot room/auction is single-threaded by design;
    // past the cap, fail fast (429-shaped for EngineResult callers via
    // queueFullResult) instead of queueing unbounded work/memory.
    if (this.pending >= QUEUE_CAP) {
      return Promise.reject(new RoomBusyError());
    }
    this.pending += 1;
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => { this.pending -= 1; },
      () => { this.pending -= 1; },
    );
    return run;
  }

  registerSocket(socket: WebSocket, userId: string): void {
    if (!socket || !cleanId(userId)) return;
    if (!this.sockets.has(socket) && this.sockets.size >= MAX_SOCKETS) return;
    this.sockets.set(socket, userId);
  }
  unregisterSocket(socket: WebSocket): void {
    this.sockets.delete(socket);
  }
  socketCount(): number {
    return this.allSockets().length;
  }

  protected allSockets(): SocketEntry[] {
    const seen = new Set<WebSocket>();
    const out: SocketEntry[] = [];
    for (const [socket, userId] of this.sockets) {
      if (!cleanId(userId)) continue;
      seen.add(socket);
      out.push({ socket, userId });
      if (out.length >= MAX_SOCKETS) return out;
    }
    // Hibernated sockets survive DO eviction; recover them (with their
    // user-id tags) so broadcasts after a wake still reach everyone.
    // A socket whose tag is missing/garbage is never a broadcast
    // recipient ('all' must not reach an unidentified socket), and a
    // throwing runtime accessor must not break the mutation response.
    try {
      const getWebSockets = (this.state as {
        getWebSockets?: (tag?: string) => WebSocket[];
      }).getWebSockets;
      if (typeof getWebSockets === 'function') {
        const recovered = getWebSockets.call(this.state);
        if (Array.isArray(recovered)) {
          for (const socket of recovered.slice(0, MAX_SOCKETS)) {
            if (!socket || seen.has(socket)) continue;
            let tags: unknown;
            try {
              tags = (this.state as {
                getTags?: (ws: WebSocket) => string[];
              }).getTags?.(socket);
            } catch { continue; }
            const userId = cleanId(Array.isArray(tags) ? tags[0] : null);
            if (!userId) continue;
            seen.add(socket);
            out.push({ socket, userId });
            if (out.length >= MAX_SOCKETS) break;
          }
        }
      }
    } catch { /* non-hibernation runtime (tests): registry only */ }
    return out;
  }

  protected broadcast(events: EngineEvent[], actorId: string): void {
    if (!Array.isArray(events) || !events.length) return;
    const entries = this.allSockets();
    for (const entry of events.slice(0, MAX_EVENTS)) {
      if (!entry || typeof entry !== 'object') continue;
      const { to, event } = entry;
      if ((to !== 'all' && to !== 'others' && !cleanId(to))
        || !event || typeof event !== 'object') continue;
      let payload: string;
      try { payload = JSON.stringify(event); } catch { continue; }
      if (payload.length > MAX_FRAME_BYTES) continue;
      for (const { socket, userId } of entries) {
        if (to === 'others' && userId === actorId) continue;
        if (to !== 'all' && to !== 'others' && userId !== to) continue;
        try {
          if (socket.readyState === undefined || socket.readyState === 1) {
            socket.send(payload);
          }
        } catch { this.sockets.delete(socket); }
      }
    }
  }

  protected upgrade(
    request: Request, actorId: string, roomTags: string[] = [],
  ): Response {
    if (request.method !== 'GET') {
      return errorJson(405, 'method_not_allowed', 'method_not_allowed');
    }
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return errorJson(426, 'websocket_upgrade_required', 'websocket_upgrade_required');
    }
    if (this.socketCount() >= MAX_SOCKETS) {
      return errorJson(503, 'room_full', 'room_full');
    }
    const Pair = (globalThis as { WebSocketPair?: unknown }).WebSocketPair as
      (new () => { 0: WebSocket; 1: WebSocket }) | undefined;
    if (!Pair) return errorJson(501, 'websocket_unavailable', 'websocket_unavailable');
    try {
      const pair = new Pair();
      const [client, server] = [pair[0], pair[1]];
      if (!client || !server) throw new Error('pair_invalid');
      const accept = (this.state as {
        acceptWebSocket?: (ws: WebSocket, tags?: string[]) => void;
      }).acceptWebSocket;
      // Tags bind the socket to its actor AND room (country + room id)
      // so a hibernated message can be checked against stored meta
      // instead of trusting whichever meta was written last.
      if (typeof accept === 'function') {
        accept.call(this.state, server, [actorId, ...roomTags]);
      }
      else (server as { accept?: () => void }).accept?.();
      this.registerSocket(server, actorId);
      return new Response(null, { status: 101, webSocket: client });
    } catch {
      return errorJson(501, 'websocket_unavailable', 'websocket_unavailable');
    }
  }

  // Strict op body: JSON content type, exact-digit content-length,
  // streaming BYTE cap (never buffer-then-measure), fatal UTF-8, and
  // no duplicate/prototype keys -- same contract as the route layer.
  protected async readOp(request: Request): Promise<Record<string, unknown> | null> {
    try {
      const contentType = request.headers.get('content-type') ?? '';
      if (!/^application\/json\s*(;.*)?$/i.test(contentType)) return null;
      const rawLength = request.headers.get('content-length');
      if (rawLength !== null) {
        if (!/^\d{1,10}$/.test(rawLength)) return null;
        if (Number(rawLength) > MAX_FRAME_BYTES) return null;
      }
      if (!request.body) return null;
      const reader = request.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_FRAME_BYTES) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
      const bytes = new Uint8Array(total);
      let off = 0;
      for (const chunk of chunks) { bytes.set(chunk, off); off += chunk.byteLength; }
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { return null; }
      return parseOpText(text);
    } catch { return null; }
  }

  protected finish(result: EngineResult, actorId: string): Response {
    const safe = safeResult(result);
    this.broadcast(safe.events, actorId);
    try {
      return jsonNoStore(safe.body, safe.status);
    } catch {
      return errorJson(500, 'internal_error', 'internal_error');
    }
  }
}

function internalCtx(request: Request): {
  actorId: string; country: string; allowedHosts: string[];
} | null {
  try {
    const actorId = cleanId(request.headers.get('x-actor-id'));
    const rawCountry = request.headers.get('x-country') ?? '';
    if (!/^[A-Za-z]{2}$/.test(rawCountry)) return null;
    const country = rawCountry.toUpperCase();
    if (!actorId || !isSupportedCountry(country)) return null;
    const allowedHosts = sanitizeHosts(request.headers.get('x-allowed-hosts') ?? '');
    return { actorId, country, allowedHosts };
  } catch { return null; }
}

const CREATE_ROLES = new Set(['buyer', 'seller', 'member']);
// Absent create (undefined/null) is a legitimate no-create op; a
// PRESENT but malformed create is a 400, never silently downgraded
// to no-create (which hid role/id smuggling behind a 404/no-op).
type CreateParse = { spec: CreateConvoSpec | null } | { invalid: true };
const asCreate = (raw: unknown, actorId: string): CreateParse => {
  if (raw === undefined || raw === null) return { spec: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { invalid: true };
  const r = raw as Record<string, unknown>;
  const otherId = cleanId(r.otherId);
  const dedupeKey = cleanId(r.dedupeKey, MAX_DEDUPE_CHARS);
  if (!otherId || !dedupeKey || otherId === actorId) return { invalid: true };
  let listingId: string | null = null;
  if (r.listingId !== undefined && r.listingId !== null) {
    listingId = cleanId(r.listingId);
    if (!listingId) return { invalid: true };
  }
  const role = (v: unknown): string | null =>
    v === undefined ? 'member'
      : typeof v === 'string' && CREATE_ROLES.has(v) ? v : null;
  const actorRole = role(r.actorRole);
  const otherRole = role(r.otherRole);
  if (!actorRole || !otherRole) return { invalid: true };
  return { spec: { otherId, listingId, actorRole, otherRole, dedupeKey } };
};

const badOp = (code: string): EngineResult => ({
  status: 400, body: { detail: code, code }, events: [],
});

/** Presence broadcasts (online on connect, offline+last_seen on
 *  disconnect) must honor BOTH privacy switches the clients expose:
 *  online_visible=0 and presence_visibility='nobody'. The connect
 *  path checked only online_visible and the disconnect path checked
 *  neither, so a hidden user still leaked exact last-seen to the
 *  conversation peer on every socket close (post-771 audit). The
 *  peer is a conversation contact, so 'contacts' still passes.
 *  Pre-0035 DBs (no online_visible column) fall back to the
 *  presence_visibility column alone; a read failure fails open to
 *  the old behaviour rather than stranding presence forever. */
export async function presenceBroadcastAllowed(
  db: D1Database, userId: string,
): Promise<boolean> {
  try {
    const row = await db.prepare(
      'SELECT online_visible AS ov, presence_visibility AS pv ' +
      'FROM users WHERE id = ?',
    ).bind(userId).first<{ ov: number; pv: string }>();
    if (!row) return true;
    return row.ov !== 0 && row.pv !== 'nobody';
  } catch {
    try {
      const row = await db.prepare(
        'SELECT presence_visibility AS pv FROM users WHERE id = ?',
      ).bind(userId).first<{ pv: string }>();
      return !row || row.pv !== 'nobody';
    } catch { return true; }
  }
}

export class ChatDO extends SerializedRoom {
  private typing = new Map<string, number>();
  // Last meta persisted by THIS instance: storage.put on every
  // op (typing included) billed a DO storage write per event.
  // Hibernation eviction clears the cache, so the first op after
  // a wake re-persists -- exactly when repair may be needed.
  private persistedMetaKey = '';

  private async persistMeta(
    country: string, conversationId: string, allowedHosts: string[],
  ): Promise<void> {
    const key = `${country}|${conversationId}|${allowedHosts.join(',')}`;
    if (key === this.persistedMetaKey) return;
    await this.state.storage.put('meta', {
      country, conversationId, allowedHosts,
    });
    this.persistedMetaKey = key;
  }

  private typingUserIds(now: number): string[] {
    const out: string[] = [];
    for (const [userId, expires] of this.typing) {
      if (isTyping(expires, now)) out.push(userId);
      else this.typing.delete(userId);
    }
    return out;
  }

  async fetch(request: Request): Promise<Response> {
    try {
      return await this.fetchInner(request);
    } catch (err) {
      if (err instanceof RoomBusyError) {
        return errorJson(429, 'room_busy', 'room_busy');
      }
      return errorJson(500, 'internal_error', 'internal_error');
    }
  }

  private async fetchInner(request: Request): Promise<Response> {
    const base = internalCtx(request);
    let conversationId = '';
    try {
      conversationId = cleanId(request.headers.get('x-conversation-id')) ?? '';
    } catch { conversationId = ''; }
    if (!base || !conversationId) {
      return errorJson(400, 'internal_context_invalid', 'internal_context_invalid');
    }
    const url = new URL(request.url);
    if (url.pathname !== '/__ws' && url.pathname !== '/__op') {
      return errorJson(404, 'not_found', 'not_found');
    }
    const db = dbForCountry(this.env, base.country);
    if (!db) return errorJson(503, 'db_not_configured', 'db_not_configured');
    const ctx: ChatCtx = {
      db, country: base.country, actorId: base.actorId, conversationId,
      now: Date.now(), allowedHosts: base.allowedHosts,
      env: this.env,
    };

    if (url.pathname === '/__ws') {
      if (request.method !== 'GET') {
        return errorJson(405, 'method_not_allowed', 'method_not_allowed');
      }
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
        return errorJson(426, 'websocket_upgrade_required', 'websocket_upgrade_required');
      }
      // Persist room meta so hibernated socket messages (which arrive
      // without the internal headers) still know their country/room.
      // On upgrade a storage failure fails closed instead of leaving
      // stale meta in place for the new socket.
      try {
        await this.persistMeta(
          base.country, conversationId, base.allowedHosts);
      } catch {
        return errorJson(503, 'storage_unavailable', 'storage_unavailable');
      }
      const upgraded = this.upgrade(
        request, base.actorId, [base.country, conversationId]);
      if (upgraded.status === 101) {
        ctx.now = Date.now();
        await this.heartbeat(ctx);
        if (await presenceBroadcastAllowed(ctx.db, base.actorId)
          && !(await blockedWithPeer(
            ctx.db, base.country, conversationId, base.actorId).catch(
            () => true))) this.broadcast([{
          to: 'others',
          event: {
            type: 'presence', conversation_id: conversationId,
            user_id: base.actorId, online: true,
          },
        }], base.actorId);
      }
      return upgraded;
    }

    if (request.method !== 'POST') {
      return errorJson(405, 'method_not_allowed', 'method_not_allowed');
    }
    const body = await this.readOp(request);
    if (!body || typeof body.op !== 'string') {
      return errorJson(400, 'op_invalid', 'op_invalid');
    }
    // Seed/repair room meta on a known op (a socket may exist without
    // a fresh upgrade in some flows); an unknown/malformed op must
    // not overwrite it. Existing tagged sockets are additionally
    // bound to their room by tag, so a meta rewrite cannot move them.
    if (['ensure', 'send', 'share_location', 'update_location_share',
      'sync', 'receipts', 'typing', 'edit', 'delete_for_all', 'react',
      'call_start', 'call_respond', 'call_signal'].includes(body.op)) {
      try {
        await this.persistMeta(
          base.country, conversationId, base.allowedHosts);
      } catch { /* op itself does not need meta; upgrade fails closed */ }
    }
    return this.runExclusive(async () => {
      ctx.now = Date.now();
      try {
        const result = await this.dispatch(ctx, body);
        return this.finish(result, base.actorId);
      } catch {
        return errorJson(500, 'internal_error', 'internal_error');
      }
    });
  }

  private async heartbeat(ctx: ChatCtx): Promise<void> {
    try {
      // Throttled like the REST heartbeat: 25s pings against a
      // 60s window rewrite only inside 30s of expiry.
      await ctx.db.prepare(
        'INSERT INTO user_presence (user_id, country_code, online_until, last_seen_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET ' +
        'country_code = excluded.country_code, online_until = excluded.online_until, ' +
        'last_seen_at = excluded.last_seen_at, updated_at = excluded.updated_at ' +
        'WHERE user_presence.online_until <= excluded.online_until - 30000',
      ).bind(ctx.actorId, ctx.country, ctx.now + 60_000, ctx.now, ctx.now).run();
    } catch { /* presence is best-effort; chat itself must not fail on it */ }
  }

  /** Phase 6: push transport for a newly stored chat message. The
   *  engine batch already wrote the durable inbox row; this honors
   *  preferences/mutes/quiet hours and is idempotent per message.
   *  Best-effort: a push failure (or unmigrated Phase 6 tables) must
   *  never fail the stored message. Deduped retries do not re-push. */
  private async pushChatHook(ctx: ChatCtx, result: EngineResult): Promise<void> {
    try {
      if (!result || result.status !== 201 || !result.body
        || result.body.deduped === true) return;
      const message = result.body.message as { id?: unknown } | undefined;
      const messageId = cleanId(message?.id);
      if (!messageId) return;
      await pushChatMessage(this.env, ctx.db, {
        messageId, conversationId: ctx.conversationId,
        fromUserId: ctx.actorId, country: ctx.country,
      });
      // Seller auto-reply (post-774 audit): its inbox row for the
      // buyer needs the same push transport, from the seller.
      const auto = result.body.auto_reply_message as
        { id?: unknown; sender_id?: unknown } | undefined;
      const autoId = cleanId(auto?.id);
      const autoFrom = cleanId(auto?.sender_id);
      if (autoId && autoFrom && autoFrom !== ctx.actorId) {
        await pushChatMessage(this.env, ctx.db, {
          messageId: autoId, conversationId: ctx.conversationId,
          fromUserId: autoFrom, country: ctx.country,
        });
      }
    } catch { /* inbox row is durable; push is best-effort */ }
  }

  /** S11 privacy: online_visible/typing_visible (0035) are enforced,
   *  not just stored. Pre-0035 DBs fail open to the old behaviour. */
  private async privacyFlag(
    ctx: ChatCtx, column: 'online_visible' | 'typing_visible',
  ): Promise<boolean> {
    try {
      const row = await ctx.db.prepare(
        `SELECT ${column} AS v FROM users WHERE id = ?`,
      ).bind(ctx.actorId).first<{ v: number }>();
      return !row || row.v !== 0;
    } catch { return true; }
  }

  private async dispatch(
    ctx: ChatCtx, body: Record<string, unknown>,
  ): Promise<EngineResult> {
    switch (body.op) {
      case 'ping': {
        // Client keep-alive (25s) renews presence instead of dying
        // as op_invalid after the 60s online window.
        await this.heartbeat(ctx);
        return { status: 200, body: { pong: true }, events: [] };
      }
      case 'ensure': {
        const create = asCreate(body.create, ctx.actorId);
        if ('invalid' in create) return badOp('create_invalid');
        return openConversation(ctx, create.spec);
      }
      case 'send': {
        const parsed = validateSend(body.send);
        if ('error' in parsed) return badOp(parsed.error);
        const create = asCreate(body.create, ctx.actorId);
        if ('invalid' in create) return badOp('create_invalid');
        const result = await sendMessage(ctx, parsed.value, create.spec);
        await this.pushChatHook(ctx, result);
        return result;
      }
      case 'share_location': {
        const parsed = validateSend(body.send);
        if ('error' in parsed) return badOp(parsed.error);
        const create = asCreate(body.create, ctx.actorId);
        if ('invalid' in create) return badOp('create_invalid');
        if (body.live !== undefined && typeof body.live !== 'boolean') {
          return badOp('live_invalid');
        }
        if (body.duration_ms !== undefined
          && (typeof body.duration_ms !== 'number'
            || !Number.isFinite(body.duration_ms)
            || body.duration_ms <= 0)) {
          return badOp('duration_invalid');
        }
        const result = await shareLocation(ctx, parsed.value, create.spec, {
          live: body.live === true,
          durationMs: typeof body.duration_ms === 'number'
            ? Math.min(24 * 3600_000, Math.max(60_000, Math.round(body.duration_ms)))
            : 3600_000,
        });
        await this.pushChatHook(ctx, result);
        return result;
      }
      case 'update_location_share': {
        const shareId = cleanId(body.share_id);
        if (!shareId) return badOp('share_id_invalid');
        const latOk = body.lat === undefined || (typeof body.lat === 'number'
          && Number.isFinite(body.lat) && body.lat >= -90 && body.lat <= 90);
        const lngOk = body.lng === undefined || (typeof body.lng === 'number'
          && Number.isFinite(body.lng) && body.lng >= -180 && body.lng <= 180);
        if (!latOk || !lngOk) return badOp('location_invalid');
        if (body.stop !== undefined && typeof body.stop !== 'boolean') {
          return badOp('stop_invalid');
        }
        if (body.lat === undefined && body.lng === undefined
          && body.stop !== true) {
          return badOp('location_update_empty');
        }
        return updateLocationShare(ctx, shareId, {
          ...(typeof body.lat === 'number' ? { lat: body.lat } : {}),
          ...(typeof body.lng === 'number' ? { lng: body.lng } : {}),
          ...(body.stop === true ? { stop: true } : {}),
        });
      }
      case 'sync': {
        // Present-but-wrong-type is malformed (400); negative integers
        // keep the historical clamp because the route layer forwards
        // intParam() query values verbatim.
        const seqField = (raw: unknown): number | null | 'invalid' => {
          if (raw === undefined) return null;
          if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) {
            return 'invalid';
          }
          return raw;
        };
        const after = seqField(body.after_seq);
        const before = seqField(body.before_seq);
        const limit = seqField(body.limit);
        if (after === 'invalid' || before === 'invalid'
          || limit === 'invalid') return badOp('sync_invalid');
        return syncMessages(ctx, {
          afterSeq: after === null || after < 0 ? 0 : after,
          beforeSeq: before === null || before < 0 ? null : before,
          limit: limit === null || limit < 0
            ? 100 : Math.min(200, Math.max(1, limit)),
        }, this.typingUserIds(ctx.now));
      }
      case 'receipts': {
        const seqField = (raw: unknown): number | null | 'invalid' => {
          if (raw === undefined) return null;
          const seq = safeSeq(raw);
          return seq === null ? 'invalid' : seq;
        };
        const deliveredSeq = seqField(body.delivered_seq);
        const readSeq = seqField(body.read_seq);
        if (deliveredSeq === 'invalid' || readSeq === 'invalid'
          || (deliveredSeq === null && readSeq === null)) {
          return badOp('receipts_invalid');
        }
        return advanceReceipts(ctx, {
          ...(deliveredSeq !== null ? { deliveredSeq } : {}),
          ...(readSeq !== null ? { readSeq } : {}),
        });
      }
      case 'typing': {
        if (body.typing !== undefined && typeof body.typing !== 'boolean') {
          return badOp('typing_invalid');
        }
        const isTypingNow = body.typing !== false;
        if (isTypingNow && await blockedWithPeer(
          ctx.db, ctx.country, ctx.conversationId, ctx.actorId)) {
          this.typing.delete(ctx.actorId);
          return {
            status: 200,
            body: { typing: false, hidden: true },
            events: [],
          };
        }
        if (isTypingNow && !(await this.privacyFlag(ctx, 'typing_visible'))) {
          return {
            status: 200,
            body: { typing: false, hidden: true },
            events: [],
          };
        }
        if (isTypingNow) {
          // Bounded ephemeral state: prune expired, evict oldest past
          // the cap so distinct-actor floods cannot grow the map.
          this.typingUserIds(ctx.now);
          if (!this.typing.has(ctx.actorId)
            && this.typing.size >= MAX_TYPING_ACTORS) {
            const oldest = this.typing.keys().next().value;
            if (oldest !== undefined) this.typing.delete(oldest);
          }
          this.typing.set(ctx.actorId, ctx.now + TYPING_TTL_MS);
        } else this.typing.delete(ctx.actorId);
        return {
          status: 200,
          body: { typing: isTypingNow, expires_at: ctx.now + TYPING_TTL_MS },
          events: [typingEvent(ctx, isTypingNow,
            body.kind === 'recording' ? 'recording' : 'typing')],
        };
      }
      case 'edit': {
        const messageId = cleanId(body.message_id);
        // Same visible-text rule as validateSend: an edit must not
        // blank a message with empty/invisible-only text.
        if (!messageId || typeof body.text !== 'string'
          || body.text.length > MAX_EDIT_CHARS
          || !body.text.replace(INVISIBLE_ALL_RE, '').trim()) {
          return badOp('edit_invalid');
        }
        return editMessage(ctx, messageId, body.text);
      }
      case 'delete_for_all': {
        const messageId = cleanId(body.message_id);
        if (!messageId) return badOp('message_id_invalid');
        return deleteMessageForAll(ctx, messageId);
      }
      case 'react': {
        const messageId = cleanId(body.message_id);
        if (!messageId) return badOp('message_id_invalid');
        const parsed = validateReaction(body.emoji ?? null);
        if ('error' in parsed) return badOp(parsed.error);
        return reactToMessage(ctx, messageId, parsed.value);
      }
      case 'call_start': {
        const clientCallId = validateClientMsgId(body.client_call_id);
        if (!clientCallId) return badOp('client_call_id_required');
        if (body.kind !== undefined && body.kind !== 'video'
          && body.kind !== 'audio') return badOp('call_kind_invalid');
        const kind = body.kind === 'video' ? 'video' : 'audio';
        let listingId: string | null = null;
        if (body.listing_id !== undefined && body.listing_id !== null) {
          listingId = cleanId(body.listing_id);
          if (!listingId) return badOp('listing_id_invalid');
        }
        const create = asCreate(body.create, ctx.actorId);
        if ('invalid' in create) return badOp('create_invalid');
        const result = await startCall(ctx, {
          kind, clientCallId, listingId,
        }, create.spec);
        // Ring closed/backgrounded devices too, not only open sockets.
        // Deduped retries (200) never re-ring.
        try {
          const call = result?.body?.call as
            { id?: unknown; callee_id?: unknown } | undefined;
          if (result?.status === 201 && call) {
            const callId = cleanId(call.id);
            const calleeId = cleanId(call.callee_id);
            if (callId && calleeId) {
              await pushIncomingCall(this.env, ctx.db, {
                callId, conversationId: ctx.conversationId,
                callerId: ctx.actorId, calleeId,
                country: ctx.country, kind,
              });
            }
          }
        } catch { /* ringing push is best-effort; WS event already sent */ }
        return result;
      }
      case 'call_respond': {
        const callId = cleanId(body.call_id);
        const actions = ['accept', 'reject', 'cancel', 'end', 'fail'];
        if (!callId || typeof body.action !== 'string'
          || !actions.includes(body.action)) {
          return badOp('call_respond_invalid');
        }
        const result = await respondCall(ctx, callId, body.action);
        // Ringing call cancelled/rejected: push call_cancelled so
        // the peer's native ringing UI dismisses even with the app
        // closed (WS call_state only reaches open sockets). A 200
        // here is the actual transition; conflicts are 409.
        try {
          const call = result?.body?.call as
            { id?: unknown; state?: unknown; kind?: unknown;
              caller_id?: unknown; callee_id?: unknown } | undefined;
          if (result?.status === 200 && call
            && (call.state === 'cancelled' || call.state === 'rejected')) {
            const toUserId = cleanId(call.caller_id) === ctx.actorId
              ? cleanId(call.callee_id) : cleanId(call.caller_id);
            if (toUserId) {
              await pushCallCancelled(this.env, ctx.db, {
                callId, conversationId: ctx.conversationId,
                fromUserId: ctx.actorId, toUserId,
                country: ctx.country,
                kind: call.kind === 'video' ? 'video' : 'audio',
                state: call.state,
              });
            }
          }
        } catch { /* cancel push is best-effort; WS event already sent */ }
        return result;
      }
      case 'call_signal': {
        const callId = cleanId(body.call_id);
        if (!callId) return badOp('call_id_invalid');
        const parsed = validateSignal(body.signal);
        if ('error' in parsed) return badOp(parsed.error);
        return signalCall(ctx, callId, parsed.value);
      }
      default:
        return badOp('op_unknown');
    }
  }

  /** Hibernation message handler: clients may send typing / receipts /
   *  send / call_signal over the socket; the same engine + guard runs,
   *  so WebSocket is never a guard bypass. Actor comes from the socket
   *  tag; country/room from the meta stored at upgrade time. */
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const ack = (op: unknown, status: number, code: string): void => {
      // Echo only a bounded op token; never reflect an unbounded
      // attacker-controlled string back into the socket.
      const safeOp = typeof op === 'string' && /^[a-z_]{1,64}$/.test(op)
        ? op : 'unknown';
      try {
        ws.send(JSON.stringify({
          type: 'ack', op: safeOp, status,
          body: { detail: code, code },
        }));
      } catch { /* socket gone */ }
    };
    // Type + size first, before any storage/DB work: only the two
    // documented frame types, capped in BYTES (a multibyte string
    // frame is measured by its encoded size, not char count).
    let raw: string;
    try {
      if (typeof message === 'string') {
        if (message.length > WS_FRAME_CAP
          || new TextEncoder().encode(message).byteLength > WS_FRAME_CAP) {
          ack(null, 400, 'frame_too_large');
          return;
        }
        raw = message;
      } else if (message instanceof ArrayBuffer) {
        if (message.byteLength > WS_FRAME_CAP) {
          ack(null, 400, 'frame_too_large');
          return;
        }
        raw = new TextDecoder('utf-8', { fatal: true }).decode(message);
      } else {
        ack(null, 400, 'frame_invalid');
        return;
      }
    } catch {
      ack(null, 400, 'frame_invalid');
      return;
    }
    const parsedRaw = parseOpText(raw);
    // Clients keep the socket alive with {type:"ping"}; normalize it
    // to the documented op vocabulary instead of rejecting it.
    const parsed = parsedRaw && parsedRaw.type === 'ping'
      && parsedRaw.op === undefined
      ? { ...parsedRaw, op: 'ping' } : parsedRaw;
    if (!parsed || typeof parsed.op !== 'string') {
      ack(null, 400, 'op_invalid');
      return;
    }
    // Documented socket ops only; destructive/call-start ops stay on
    // the authenticated HTTP path.
    if (!['typing', 'receipts', 'send', 'call_signal', 'ping'].includes(parsed.op)) {
      ack(parsed.op, 400, 'op_invalid');
      return;
    }
    let tags: unknown;
    try {
      tags = (this.state as { getTags?: (s: WebSocket) => string[] })
        .getTags?.(ws);
    } catch { tags = undefined; }
    const tagList = Array.isArray(tags) ? tags : [];
    const actorId = cleanId(tagList[0])
      ?? cleanId(this.sockets.get(ws)) ?? '';
    let rawMeta: unknown;
    try {
      rawMeta = await this.state.storage.get('meta');
    } catch {
      ack(parsed.op, 500, 'internal_error');
      return;
    }
    const metaRec = rawMeta && typeof rawMeta === 'object'
      && !Array.isArray(rawMeta)
      ? rawMeta as Record<string, unknown> : null;
    const metaCountry = typeof metaRec?.country === 'string'
      && /^[A-Za-z]{2}$/.test(metaRec.country)
      ? metaRec.country.toUpperCase() : '';
    const metaConversation = cleanId(metaRec?.conversationId);
    if (!actorId || !metaRec || !metaConversation
      || !isSupportedCountry(metaCountry)) {
      ack(parsed.op, 400, 'internal_context_invalid');
      return;
    }
    // Sockets upgraded by current code carry [actor, country, room]
    // tags; when present they must match the stored meta, so a meta
    // overwrite can never move an existing socket to another room.
    // (Pre-tag hibernated sockets have only the actor tag.)
    if (tagList.length >= 3
      && (tagList[1] !== metaCountry || tagList[2] !== metaConversation)) {
      ack(parsed.op, 400, 'internal_context_invalid');
      return;
    }
    const meta = {
      country: metaCountry, conversationId: metaConversation,
      allowedHosts: sanitizeHosts(metaRec.allowedHosts),
    };
    let db: ReturnType<typeof dbForCountry>;
    try {
      db = dbForCountry(this.env, meta.country);
    } catch {
      ack(parsed.op, 500, 'internal_error');
      return;
    }
    if (!db) {
      ack(parsed.op, 503, 'db_not_configured');
      return;
    }
    const ctx: ChatCtx = {
      db, country: meta.country, actorId,
      conversationId: meta.conversationId, now: Date.now(),
      allowedHosts: meta.allowedHosts,
      env: this.env,
    };
    const opBody = parsed;
    let result: EngineResult;
    try {
      result = safeResult(await this.runExclusive(async () => {
        ctx.now = Date.now();
        return this.dispatch(ctx, opBody);
      }));
    } catch (err) {
      if (err instanceof RoomBusyError) {
        ack(opBody.op, 429, 'room_busy');
        return;
      }
      result = {
        status: 500,
        body: { detail: 'internal_error', code: 'internal_error' },
        events: [],
      };
    }
    try {
      this.broadcast(result.events, actorId);
    } catch { /* broadcast is best-effort; ack still owed */ }
    try {
      ws.send(JSON.stringify({
        type: 'ack', op: opBody.op, status: result.status, body: result.body,
      }));
    } catch { /* socket gone; ack is best-effort, state is in D1 */ }
  }

  private async dropSocket(ws: WebSocket): Promise<void> {
    let actorId = cleanId(this.sockets.get(ws));
    let tags: string[] | null = null;
    try {
      const got = (this.state as { getTags?: (s: WebSocket) => string[] })
        .getTags?.(ws);
      tags = Array.isArray(got) ? got : null;
    } catch { tags = null; }
    if (!actorId) actorId = cleanId(tags?.[0] ?? null);
    this.unregisterSocket(ws);
    // Last socket for the actor gone: typing state must not linger,
    // and the peer hears offline now instead of after the TTL --
    // unless the actor hid presence, in which case neither the
    // offline flag nor the exact last-seen may leak (post-771).
    if (actorId
      && !this.allSockets().some((entry) => entry.userId === actorId)) {
      this.typing.delete(actorId);
      const conversationId = cleanId(tags?.[2] ?? null) ?? '';
      const country = typeof tags?.[1] === 'string'
        && /^[A-Za-z]{2}$/.test(tags[1])
        ? tags[1].toUpperCase() : '';
      const db = isSupportedCountry(country)
        ? dbForCountry(this.env, country) : null;
      if (db && !(await presenceBroadcastAllowed(db, actorId))) return;
      if (db && conversationId && await blockedWithPeer(
        db, country, conversationId, actorId).catch(() => true)) return;
      this.broadcast([{
        to: 'others',
        event: {
          type: 'presence', conversation_id: conversationId,
          user_id: actorId, online: false,
          last_seen: new Date().toISOString(),
        },
      }], actorId);
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.dropSocket(ws);
  }
  async webSocketError(ws: WebSocket): Promise<void> {
    await this.dropSocket(ws);
  }
}

export class AuctionDO extends SerializedRoom {
  async fetch(request: Request): Promise<Response> {
    try {
      return await this.fetchInner(request);
    } catch (err) {
      if (err instanceof RoomBusyError) {
        return errorJson(429, 'room_busy', 'room_busy');
      }
      return errorJson(500, 'internal_error', 'internal_error');
    }
  }

  private async fetchInner(request: Request): Promise<Response> {
    const base = internalCtx(request);
    let listingId = '';
    try {
      listingId = cleanId(request.headers.get('x-listing-id')) ?? '';
    } catch { listingId = ''; }
    if (!base || !listingId) {
      return errorJson(400, 'internal_context_invalid', 'internal_context_invalid');
    }
    const url = new URL(request.url);
    if (url.pathname !== '/__ws' && url.pathname !== '/__op') {
      return errorJson(404, 'not_found', 'not_found');
    }
    const db = dbForCountry(this.env, base.country);
    if (!db) return errorJson(503, 'db_not_configured', 'db_not_configured');
    if (url.pathname === '/__ws') {
      return this.upgrade(
        request, base.actorId, [base.country, listingId]);
    }
    if (request.method !== 'POST') {
      return errorJson(405, 'method_not_allowed', 'method_not_allowed');
    }
    const body = await this.readOp(request);
    if (!body || typeof body.op !== 'string') {
      return errorJson(400, 'op_invalid', 'op_invalid');
    }
    const ctx: AuctionCtx = {
      db, country: base.country, actorId: base.actorId, listingId,
      now: Date.now(), allowedHosts: base.allowedHosts, env: this.env,
    };
    return this.runExclusive(async () => {
      ctx.now = Date.now();
      let result: EngineResult;
      try {
        switch (body.op) {
          case 'bid': {
            const clientBidId = validateClientMsgId(body.client_bid_id);
            if (!clientBidId) { result = badOp('client_bid_id_required'); break; }
            if (typeof body.amount_minor !== 'number'
              || !Number.isSafeInteger(body.amount_minor)
              || body.amount_minor <= 0) {
              result = badOp('amount_invalid'); break;
            }
            result = await placeBid(ctx, {
              amountMinor: body.amount_minor, clientBidId,
            });
            break;
          }
          case 'buy_now': {
            const clientBidId = validateClientMsgId(body.client_bid_id);
            if (!clientBidId) { result = badOp('client_bid_id_required'); break; }
            result = await buyNow(ctx, { clientBidId });
            break;
          }
          case 'room_message': {
            const clientMsgId = validateClientMsgId(body.client_msg_id);
            if (!clientMsgId) { result = badOp('client_msg_id_required'); break; }
            if (typeof body.body !== 'string'
              || !body.body.replace(INVISIBLE_ALL_RE, '').trim()
              || body.body.length > 1000) {
              result = badOp('room_message_invalid'); break;
            }
            result = await roomMessage(ctx, {
              clientMsgId, body: body.body.trim(),
            });
            break;
          }
          case 'room_presence':
            result = await roomPresence(ctx);
            break;
          case 'room_live': {
            if (typeof body.live !== 'boolean') {
              result = badOp('live_invalid'); break;
            }
            result = await roomLive(ctx, body.live);
            break;
          }
          default:
            result = badOp('op_unknown');
        }
      } catch {
        return errorJson(500, 'internal_error', 'internal_error');
      }
      try {
        return this.finish(result, base.actorId);
      } catch {
        return errorJson(500, 'internal_error', 'internal_error');
      }
    });
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.unregisterSocket(ws);
  }
  async webSocketError(ws: WebSocket): Promise<void> {
    this.unregisterSocket(ws);
  }
}
