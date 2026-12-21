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

interface SocketEntry { socket: WebSocket; userId: string }

abstract class SerializedRoom {
  protected state: DurableObjectState;
  protected env: Env;
  protected sockets = new Map<WebSocket, string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  /** Single-writer mutex: operations run one at a time, in arrival
   *  order, even across await points inside the engine. */
  protected runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(() => undefined, () => undefined);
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
    if (!events.length) return;
    const entries = this.allSockets();
    for (const { to, event } of events) {
      const payload = JSON.stringify(event);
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
    const pair = new Pair();
    const [client, server] = [pair[0], pair[1]];
    const accept = (this.state as {
      acceptWebSocket?: (ws: WebSocket, tags?: string[]) => void;
    }).acceptWebSocket;
    if (typeof accept === 'function') accept.call(this.state, server, [actorId]);
    else (server as { accept?: () => void }).accept?.();
    this.registerSocket(server, actorId);
    return new Response(null, { status: 101, webSocket: client });
  }

  protected async readOp(request: Request): Promise<Record<string, unknown> | null> {
    try {
      const parsed: unknown = await request.json();
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>) : null;
    } catch { return null; }
  }

  protected finish(result: EngineResult, actorId: string): Response {
    this.broadcast(result.events, actorId);
    return jsonNoStore(result.body, result.status);
  }
}

function internalCtx(request: Request): {
  actorId: string; country: string; allowedHosts: string[];
} | null {
  const actorId = request.headers.get('x-actor-id') ?? '';
  const country = (request.headers.get('x-country') ?? '').toUpperCase();
  if (!actorId || !isSupportedCountry(country)) return null;
  const allowedHosts = (request.headers.get('x-allowed-hosts') ?? '')
    .split(',').map((h) => h.trim()).filter(Boolean);
  return { actorId, country, allowedHosts };
}

const asCreate = (raw: unknown): CreateConvoSpec | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.otherId !== 'string' || typeof r.dedupeKey !== 'string') return null;
  return {
    otherId: r.otherId,
    listingId: typeof r.listingId === 'string' ? r.listingId : null,
    actorRole: typeof r.actorRole === 'string' ? r.actorRole : 'member',
    otherRole: typeof r.otherRole === 'string' ? r.otherRole : 'member',
    dedupeKey: r.dedupeKey,
  };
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
    const conversationId = request.headers.get('x-conversation-id') ?? '';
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
    return this.runExclusive(async () => {
      ctx.now = Date.now();
      const result = await this.dispatch(ctx, body);
      return this.finish(result, base.actorId);
    });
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
      if (result.status !== 201 || result.body.deduped === true) return;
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
            ? Math.min(24 * 3600_000, Math.max(60_000, body.duration_ms))
            : 3600_000,
        });
        await this.pushChatHook(ctx, result);
        return result;
      }
      case 'update_location_share': {
        if (typeof body.share_id !== 'string') return badOp('share_id_invalid');
        return updateLocationShare(ctx, body.share_id, {
          ...(typeof body.lat === 'number' ? { lat: body.lat } : {}),
          ...(typeof body.lng === 'number' ? { lng: body.lng } : {}),
          ...(body.stop === true ? { stop: true } : {}),
        });
      }
      case 'sync':
        return syncMessages(ctx, {
          afterSeq: typeof body.after_seq === 'number' ? body.after_seq : 0,
          beforeSeq: typeof body.before_seq === 'number' ? body.before_seq : null,
          limit: typeof body.limit === 'number' ? body.limit : 100,
        }, this.typingUserIds(ctx.now));
      case 'receipts':
        return advanceReceipts(ctx, {
          ...(typeof body.delivered_seq === 'number'
            ? { deliveredSeq: body.delivered_seq } : {}),
          ...(typeof body.read_seq === 'number' ? { readSeq: body.read_seq } : {}),
        });
      case 'typing': {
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
        if (typeof body.message_id !== 'string' || typeof body.text !== 'string') {
          return badOp('edit_invalid');
        }
        return editMessage(ctx, body.message_id, body.text);
      }
      case 'delete_for_all': {
        if (typeof body.message_id !== 'string') return badOp('message_id_invalid');
        return deleteMessageForAll(ctx, body.message_id);
      }
      case 'react': {
        if (typeof body.message_id !== 'string') return badOp('message_id_invalid');
        const parsed = validateReaction(body.emoji ?? null);
        if ('error' in parsed) return badOp(parsed.error);
        return reactToMessage(ctx, body.message_id, parsed.value);
      }
      case 'call_start': {
        const clientCallId = validateClientMsgId(body.client_call_id);
        if (!clientCallId) return badOp('client_call_id_required');
        const kind = body.kind === 'video' ? 'video' : 'audio';
        return startCall(ctx, {
          kind, clientCallId,
          listingId: typeof body.listing_id === 'string' ? body.listing_id : null,
        }, asCreate(body.create));
      }
      case 'call_respond': {
        if (typeof body.call_id !== 'string' || typeof body.action !== 'string') {
          return badOp('call_respond_invalid');
        }
        return respondCall(ctx, body.call_id, body.action);
      }
      case 'call_signal': {
        if (typeof body.call_id !== 'string') return badOp('call_id_invalid');
        const parsed = validateSignal(body.signal);
        if ('error' in parsed) return badOp(parsed.error);
        return signalCall(ctx, body.call_id, parsed.value);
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
    const tags = (this.state as { getTags?: (s: WebSocket) => string[] })
      .getTags?.(ws) ?? [];
    const actorId = tags[0] ?? this.sockets.get(ws) ?? '';
    let meta: {
      country: string; conversationId: string; allowedHosts: string[];
    } | undefined;
    try {
      meta = await this.state.storage.get('meta');
    } catch { meta = undefined; }
    if (!actorId || !meta) return;
    let parsed: Record<string, unknown> | null = null;
    try {
      const raw = typeof message === 'string'
        ? message : new TextDecoder().decode(message);
      const value: unknown = JSON.parse(raw);
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        parsed = value as Record<string, unknown>;
      }
    } catch { parsed = null; }
    if (!parsed || typeof parsed.op !== 'string') return;
    const db = dbForCountry(this.env, meta.country);
    if (!db) return;
    const ctx: ChatCtx = {
      db, country: meta.country, actorId,
      conversationId: meta.conversationId, now: Date.now(),
      allowedHosts: meta.allowedHosts,
    };
    const opBody = parsed;
    const result = await this.runExclusive(async () => {
      ctx.now = Date.now();
      return this.dispatch(ctx, opBody);
    });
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
    const listingId = request.headers.get('x-listing-id') ?? '';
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
    return this.runExclusive(async () => {
      ctx.now = Date.now();
      let result: EngineResult;
      switch (body.op) {
        case 'bid': {
          const clientBidId = validateClientMsgId(body.client_bid_id);
          if (!clientBidId) { result = badOp('client_bid_id_required'); break; }
          if (typeof body.amount_minor !== 'number') {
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
      return this.finish(result, base.actorId);
    });
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.unregisterSocket(ws);
  }
  async webSocketError(ws: WebSocket): Promise<void> {
    this.unregisterSocket(ws);
  }
}
