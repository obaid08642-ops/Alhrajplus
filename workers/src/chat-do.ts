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
import { pushChatMessage } from './phase6-notifications.ts';
import { DO_QUEUE_MAX_PENDING, WS_MESSAGE_MAX_BYTES } from './scale-guard.mjs';

interface SocketEntry { socket: WebSocket; userId: string }

// Malformed-input bounds (2026-12-22 audit): the DO trust boundary is
// internal, but every header/body/socket field is still validated
// fail-closed so a buggy or hostile caller cannot smuggle unbounded
// ids/hosts, arbitrary participant roles, non-finite numbers, or
// oversized frames into the engine/D1. Caps preserve valid traffic:
// signal payloads may reach 65,536 chars, so the frame cap is 131,072.
const MAX_FRAME_CHARS = 131_072;
const MAX_ID_CHARS = 128;
const MAX_DEDUPE_CHARS = 256;
const MAX_HOSTS = 16;
const MAX_EDIT_CHARS = 4_000;
const INVISIBLE_RE =
  /[\u0000-\u0020\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const cleanId = (raw: unknown, max = MAX_ID_CHARS): string | null => {
  if (typeof raw !== 'string') return null;
  return raw.length >= 1 && raw.length <= max && !INVISIBLE_RE.test(raw)
    ? raw : null;
};
const HOST_RE =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const sanitizeHosts = (raw: unknown): string[] => {
  const parts = typeof raw === 'string' ? raw.split(',')
    : Array.isArray(raw) ? raw : [];
  const out: string[] = [];
  for (const part of parts) {
    if (typeof part !== 'string') continue;
    const host = part.trim().toLowerCase();
    if (host.length <= 253 && HOST_RE.test(host) && !out.includes(host)) {
      out.push(host);
      if (out.length >= MAX_HOSTS) break;
    }
  }
  return out;
};
const safeSeq = (raw: unknown): number | null =>
  typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0
    ? raw : null;
const safeResult = (result: EngineResult): EngineResult => {
  const r = result as unknown as Record<string, unknown> | null;
  const status = r && typeof r.status === 'number'
    && Number.isInteger(r.status) && r.status >= 100 && r.status <= 599
    ? r.status : 500;
  let body: Record<string, unknown> = { detail: 'internal_error', code: 'internal_error' };
  if (r && r.body && typeof r.body === 'object' && !Array.isArray(r.body)) {
    try {
      JSON.stringify(r.body);
      body = r.body as Record<string, unknown>;
    } catch { /* keep internal_error body */ }
  }
  const events = r && Array.isArray(r.events) ? r.events.filter((e) => {
    if (!e || typeof e !== 'object') return false;
    const ev = e as Record<string, unknown>;
    if (typeof ev.to !== 'string' || !ev.event
      || typeof ev.event !== 'object') return false;
    try { JSON.stringify(ev.event); return true; } catch { return false; }
  }) as EngineEvent[] : [];
  return { status, body, events };
};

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
    if (this.pending >= DO_QUEUE_MAX_PENDING) {
      return Promise.reject(new Error('room_busy'));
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
    this.sockets.set(socket, userId);
  }
  unregisterSocket(socket: WebSocket): void {
    this.sockets.delete(socket);
  }
  socketCount(): number {
    return this.allSockets().length;
  }

  private allSockets(): SocketEntry[] {
    const seen = new Set<WebSocket>();
    const out: SocketEntry[] = [];
    for (const [socket, userId] of this.sockets) {
      seen.add(socket);
      out.push({ socket, userId });
    }
    // Hibernated sockets survive DO eviction; recover them (with their
    // user-id tags) so broadcasts after a wake still reach everyone.
    const getWebSockets = (this.state as {
      getWebSockets?: (tag?: string) => WebSocket[];
    }).getWebSockets;
    if (typeof getWebSockets === 'function') {
      try {
        for (const socket of getWebSockets.call(this.state)) {
          if (seen.has(socket)) continue;
          const tags = (this.state as {
            getTags?: (ws: WebSocket) => string[];
          }).getTags?.(socket) ?? [];
          out.push({ socket, userId: tags[0] ?? '' });
        }
      } catch { /* non-hibernation runtime (tests): registry only */ }
    }
    return out;
  }

  protected broadcast(events: EngineEvent[], actorId: string): void {
    if (!Array.isArray(events) || !events.length) return;
    const entries = this.allSockets();
    for (const entry of events) {
      if (!entry || typeof entry !== 'object') continue;
      const { to, event } = entry;
      if (typeof to !== 'string' || !event || typeof event !== 'object') continue;
      let payload: string;
      try { payload = JSON.stringify(event); } catch { continue; }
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

  protected upgrade(request: Request, actorId: string): Response {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return errorJson(426, 'websocket_upgrade_required', 'websocket_upgrade_required');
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
      if (typeof accept === 'function') accept.call(this.state, server, [actorId]);
      else (server as { accept?: () => void }).accept?.();
      this.registerSocket(server, actorId);
      return new Response(null, { status: 101, webSocket: client });
    } catch {
      return errorJson(501, 'websocket_unavailable', 'websocket_unavailable');
    }
  }

  protected async readOp(request: Request): Promise<Record<string, unknown> | null> {
    try {
      const declared = Number(request.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > MAX_FRAME_CHARS) return null;
      const text = await request.text();
      if (text.length > MAX_FRAME_CHARS) return null;
      const parsed: unknown = JSON.parse(text);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>) : null;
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
  const actorId = cleanId(request.headers.get('x-actor-id'));
  const country = (request.headers.get('x-country') ?? '').toUpperCase();
  if (!actorId || !isSupportedCountry(country)) return null;
  const allowedHosts = sanitizeHosts(request.headers.get('x-allowed-hosts') ?? '');
  return { actorId, country, allowedHosts };
}

const CREATE_ROLES = new Set(['buyer', 'seller', 'member']);
const asCreate = (raw: unknown): CreateConvoSpec | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const otherId = cleanId(r.otherId);
  const dedupeKey = cleanId(r.dedupeKey, MAX_DEDUPE_CHARS);
  if (!otherId || !dedupeKey) return null;
  let listingId: string | null = null;
  if (r.listingId !== undefined && r.listingId !== null) {
    listingId = cleanId(r.listingId);
    if (!listingId) return null;
  }
  const role = (v: unknown): string | null =>
    v === undefined ? 'member'
      : typeof v === 'string' && CREATE_ROLES.has(v) ? v : null;
  const actorRole = role(r.actorRole);
  const otherRole = role(r.otherRole);
  if (!actorRole || !otherRole) return null;
  return { otherId, listingId, actorRole, otherRole, dedupeKey };
};

const badOp = (code: string): EngineResult => ({
  status: 400, body: { detail: code, code }, events: [],
});

export class ChatDO extends SerializedRoom {
  private typing = new Map<string, number>();

  private typingUserIds(now: number): string[] {
    const out: string[] = [];
    for (const [userId, expires] of this.typing) {
      if (isTyping(expires, now)) out.push(userId);
      else this.typing.delete(userId);
    }
    return out;
  }

  async fetch(request: Request): Promise<Response> {
    const base = internalCtx(request);
    const conversationId = cleanId(request.headers.get('x-conversation-id')) ?? '';
    if (!base || !conversationId) {
      return errorJson(400, 'internal_context_invalid', 'internal_context_invalid');
    }
    const db = dbForCountry(this.env, base.country);
    if (!db) return errorJson(503, 'db_not_configured', 'db_not_configured');
    const url = new URL(request.url);
    const ctx: ChatCtx = {
      db, country: base.country, actorId: base.actorId, conversationId,
      now: Date.now(), allowedHosts: base.allowedHosts,
    };

    // Persist room meta so hibernated socket messages (which arrive
    // without the internal headers) still know their country/room.
    try {
      await this.state.storage.put('meta', {
        country: base.country, conversationId,
        allowedHosts: base.allowedHosts,
      });
    } catch { /* storage unavailable in some test harnesses */ }
    if (url.pathname === '/__ws') {
      const upgraded = this.upgrade(request, base.actorId);
      if (upgraded.status === 101) {
        await this.heartbeat(ctx);
        this.broadcast([{
          to: 'others',
          event: {
            type: 'presence', conversation_id: conversationId,
            user_id: base.actorId, online: true,
          },
        }], base.actorId);
      }
      return upgraded;
    }

    const body = await this.readOp(request);
    if (!body || typeof body.op !== 'string') {
      return errorJson(400, 'op_invalid', 'op_invalid');
    }
    try {
      return await this.runExclusive(async () => {
        ctx.now = Date.now();
        try {
          const result = await this.dispatch(ctx, body);
          return this.finish(result, base.actorId);
        } catch {
          return errorJson(500, 'internal_error', 'internal_error');
        }
      });
    } catch {
      return errorJson(429, 'room_busy', 'room_busy');
    }
  }

  private async heartbeat(ctx: ChatCtx): Promise<void> {
    try {
      await ctx.db.prepare(
        'INSERT INTO user_presence (user_id, country_code, online_until, last_seen_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET ' +
        'country_code = excluded.country_code, online_until = excluded.online_until, ' +
        'last_seen_at = excluded.last_seen_at, updated_at = excluded.updated_at',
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
      if (!message || typeof message.id !== 'string') return;
      await pushChatMessage(this.env, ctx.db, {
        messageId: message.id, conversationId: ctx.conversationId,
        fromUserId: ctx.actorId, country: ctx.country,
      });
    } catch { /* inbox row is durable; push is best-effort */ }
  }

  private async dispatch(
    ctx: ChatCtx, body: Record<string, unknown>,
  ): Promise<EngineResult> {
    switch (body.op) {
      case 'ensure':
        return openConversation(ctx, asCreate(body.create));
      case 'send': {
        const parsed = validateSend(body.send);
        if ('error' in parsed) return badOp(parsed.error);
        const result = await sendMessage(ctx, parsed.value, asCreate(body.create));
        await this.pushChatHook(ctx, result);
        return result;
      }
      case 'share_location': {
        const parsed = validateSend(body.send);
        if ('error' in parsed) return badOp(parsed.error);
        const result = await shareLocation(ctx, parsed.value, asCreate(body.create), {
          live: body.live === true,
          durationMs: typeof body.duration_ms === 'number'
            && Number.isFinite(body.duration_ms)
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
        return updateLocationShare(ctx, shareId, {
          ...(typeof body.lat === 'number' ? { lat: body.lat } : {}),
          ...(typeof body.lng === 'number' ? { lng: body.lng } : {}),
          ...(body.stop === true ? { stop: true } : {}),
        });
      }
      case 'sync': {
        const limitRaw = safeSeq(body.limit);
        return syncMessages(ctx, {
          afterSeq: safeSeq(body.after_seq) ?? 0,
          beforeSeq: safeSeq(body.before_seq),
          limit: limitRaw === null ? 100 : Math.min(200, Math.max(1, limitRaw)),
        }, this.typingUserIds(ctx.now));
      }
      case 'receipts': {
        const deliveredSeq = safeSeq(body.delivered_seq);
        const readSeq = safeSeq(body.read_seq);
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
        if (isTypingNow) this.typing.set(ctx.actorId, ctx.now + TYPING_TTL_MS);
        else this.typing.delete(ctx.actorId);
        return {
          status: 200,
          body: { typing: isTypingNow, expires_at: ctx.now + TYPING_TTL_MS },
          events: [typingEvent(ctx, isTypingNow)],
        };
      }
      case 'edit': {
        const messageId = cleanId(body.message_id);
        if (!messageId || typeof body.text !== 'string'
          || body.text.length > MAX_EDIT_CHARS) {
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
        return startCall(ctx, {
          kind, clientCallId, listingId,
        }, asCreate(body.create));
      }
      case 'call_respond': {
        const callId = cleanId(body.call_id);
        const actions = ['accept', 'reject', 'cancel', 'end', 'fail'];
        if (!callId || typeof body.action !== 'string'
          || !actions.includes(body.action)) {
          return badOp('call_respond_invalid');
        }
        return respondCall(ctx, callId, body.action);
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
    let tags: string[] = [];
    try {
      tags = (this.state as { getTags?: (s: WebSocket) => string[] })
        .getTags?.(ws) ?? [];
    } catch { tags = []; }
    const actorId = cleanId(Array.isArray(tags) ? tags[0] : null)
      ?? cleanId(this.sockets.get(ws)) ?? '';
    let rawMeta: unknown;
    try {
      rawMeta = await this.state.storage.get('meta');
    } catch { rawMeta = undefined; }
    const metaRec = rawMeta && typeof rawMeta === 'object'
      && !Array.isArray(rawMeta)
      ? rawMeta as Record<string, unknown> : null;
    const metaCountry = typeof metaRec?.country === 'string'
      ? metaRec.country.toUpperCase() : '';
    const metaConversation = cleanId(metaRec?.conversationId);
    if (!actorId || !metaRec || !metaConversation
      || !isSupportedCountry(metaCountry)) return;
    if (typeof message !== 'string' && message.byteLength > WS_MESSAGE_MAX_BYTES) return;
    if (typeof message === 'string' && message.length > WS_MESSAGE_MAX_BYTES) return;
    const meta = {
      country: metaCountry, conversationId: metaConversation,
      allowedHosts: sanitizeHosts(metaRec.allowedHosts),
    };
    let parsed: Record<string, unknown> | null = null;
    try {
      if (typeof message !== 'string'
        && message.byteLength > MAX_FRAME_CHARS) return;
      const raw = typeof message === 'string'
        ? message : new TextDecoder().decode(message);
      if (raw.length > MAX_FRAME_CHARS) return;
      const value: unknown = JSON.parse(raw);
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        parsed = value as Record<string, unknown>;
      }
    } catch { parsed = null; }
    if (!parsed || typeof parsed.op !== 'string') return;
    // Documented socket ops only; destructive/call-start ops stay on
    // the authenticated HTTP path.
    if (!['typing', 'receipts', 'send', 'call_signal'].includes(parsed.op)) {
      try {
        ws.send(JSON.stringify({
          type: 'ack', op: parsed.op, status: 400,
          body: { detail: 'op_invalid', code: 'op_invalid' },
        }));
      } catch { /* socket gone */ }
      return;
    }
    const db = dbForCountry(this.env, meta.country);
    if (!db) return;
    const ctx: ChatCtx = {
      db, country: meta.country, actorId,
      conversationId: meta.conversationId, now: Date.now(),
      allowedHosts: meta.allowedHosts,
    };
    const opBody = parsed;
    let result: EngineResult;
    try {
      result = safeResult(await this.runExclusive(async () => {
        ctx.now = Date.now();
        return this.dispatch(ctx, opBody);
      }));
    } catch (err) {
      if (err instanceof Error && err.message === 'room_busy') {
        try {
          ws.send(JSON.stringify({
            type: 'ack', op: opBody.op, status: 429,
            body: { detail: 'room_busy', code: 'room_busy' },
          }));
        } catch { /* socket gone */ }
        return;
      }
      result = {
        status: 500,
        body: { detail: 'internal_error', code: 'internal_error' },
        events: [],
      };
    }
    this.broadcast(result.events, actorId);
    try {
      ws.send(JSON.stringify({
        type: 'ack', op: opBody.op, status: result.status, body: result.body,
      }));
    } catch { /* socket gone; ack is best-effort, state is in D1 */ }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.unregisterSocket(ws);
  }
  async webSocketError(ws: WebSocket): Promise<void> {
    this.unregisterSocket(ws);
  }
}

export class AuctionDO extends SerializedRoom {
  async fetch(request: Request): Promise<Response> {
    const base = internalCtx(request);
    const listingId = cleanId(request.headers.get('x-listing-id')) ?? '';
    if (!base || !listingId) {
      return errorJson(400, 'internal_context_invalid', 'internal_context_invalid');
    }
    const db = dbForCountry(this.env, base.country);
    if (!db) return errorJson(503, 'db_not_configured', 'db_not_configured');
    const url = new URL(request.url);
    if (url.pathname === '/__ws') {
      return this.upgrade(request, base.actorId);
    }
    const body = await this.readOp(request);
    if (!body || typeof body.op !== 'string') {
      return errorJson(400, 'op_invalid', 'op_invalid');
    }
    const ctx: AuctionCtx = {
      db, country: base.country, actorId: base.actorId, listingId,
      now: Date.now(), allowedHosts: base.allowedHosts,
    };
    try {
      return await this.runExclusive(async () => {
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
          if (typeof body.body !== 'string' || !body.body.trim()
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
        case 'room_live':
          result = await roomLive(ctx, body.live === true);
          break;
        default:
          result = badOp('op_unknown');
      }
      } catch {
        return errorJson(500, 'internal_error', 'internal_error');
      }
      return this.finish(result, base.actorId);
      });
    } catch {
      return errorJson(429, 'room_busy', 'room_busy');
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.unregisterSocket(ws);
  }
  async webSocketError(ws: WebSocket): Promise<void> {
    this.unregisterSocket(ws);
  }
}
