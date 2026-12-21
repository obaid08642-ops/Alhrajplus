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
import { errorBody } from './logic.mjs';
import {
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
  type SafetyWarning,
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
}
export interface AuctionCtx {
  db: D1Database;
  country: string;
  actorId: string;
  listingId: string;
  now: number;
  allowedHosts: string[];
}

const ok = (body: Record<string, unknown>, events: EngineEvent[] = [], status = 200): EngineResult =>
  ({ status, body, events });
const err = (
  status: number, code: string, extra: Record<string, unknown> = {},
): EngineResult => ({ status, body: errorBody(code, code, extra), events: [] });
const notFound = (what: string): EngineResult => err(404, `${what}_not_found`);

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const parseJson = <T>(raw: string | null, fallback: T): T => {
  try { return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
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

export function messageView(
  row: MessageRow,
  reactions: { user_id: string; emoji: string }[] = [],
  status: string | null = null,
): Record<string, unknown> {
  const deleted = row.deleted_for_all_at !== null;
  return {
    id: row.id,
    conversation_id: row.conversation_id,
    country_code: row.country_code,
    sender_id: row.sender_id,
    client_msg_id: row.client_msg_id,
    seq: row.seq,
    kind: row.kind,
    text: deleted ? '' : row.body,
    media_id: deleted ? null : row.media_id,
    reply_to_id: row.reply_to_id,
    forwarded_from_id: row.forwarded_from_id,
    payload: deleted ? {} : parseJson(row.payload_json, {}),
    safety_warnings: parseJson(row.safety_warnings_json, []),
    reactions,
    edited_at: row.edited_at,
    deleted_for_all: deleted,
    status,
    created_at: row.created_at,
  };
}

export function callView(row: CallRow, viewerId: string): Record<string, unknown> {
  return {
    id: row.id,
    country_code: row.country_code,
    conversation_id: row.conversation_id,
    listing_id: row.listing_id,
    caller_id: row.caller_id,
    callee_id: row.callee_id,
    direction: row.caller_id === viewerId ? 'outgoing' : 'incoming',
    kind: row.kind,
    state: row.state,
    missed: row.state === 'missed' && row.callee_id === viewerId,
    end_reason: row.end_reason,
    created_at: row.created_at,
    answered_at: row.answered_at,
    ended_at: row.ended_at,
    duration_ms: row.answered_at !== null && row.ended_at !== null
      ? row.ended_at - row.answered_at : null,
  };
}

export function auctionView(row: AuctionRow, now: number): Record<string, unknown> {
  const state = auctionViewState(row, now);
  return {
    id: row.id,
    listing_id: row.listing_id,
    country_code: row.country_code,
    seller_id: row.seller_id,
    status: state?.status ?? row.status,
    ended: state?.ended ?? false,
    reserve_met: state?.reserve_met ?? true,
    seconds_left: state?.seconds_left ?? 0,
    currency_code: row.currency_code,
    start_price_minor: row.start_price_minor,
    min_increment_minor: row.min_increment_minor,
    buy_now_price_minor: row.buy_now_price_minor,
    current_price_minor: row.current_price_minor,
    current_winner_id: row.current_winner_id,
    bid_count: row.bid_count,
    room_live: row.room_live === 1,
    starts_at: row.starts_at,
    ends_at: row.ends_at,
    extended_until: row.extended_until,
    extension_count: row.extension_count,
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
  const { results } = await db.prepare(
    'SELECT * FROM conversation_participants WHERE conversation_id = ?',
  ).bind(conversationId).all<ParticipantRow>();
  return { convo, participants: results };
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
  return row !== null;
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
async function ensureConversation(
  ctx: ChatCtx, create: CreateConvoSpec | null,
): Promise<{ convo: ConversationRow; participants: ParticipantRow[] } | null> {
  const existing = await loadConversation(ctx.db, ctx.country, ctx.conversationId);
  if (existing) return existing;
  if (!create) return null;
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
  return loadConversation(ctx.db, ctx.country, ctx.conversationId);
}

// --- Send -------------------------------------------------------------------
export async function sendMessage(
  ctx: ChatCtx,
  send: SendValue,
  create: CreateConvoSpec | null,
): Promise<EngineResult> {
  const loaded = await ensureConversation(ctx, create);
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
    const same = existing.conversation_id === ctx.conversationId
      && existing.country_code === ctx.country
      && existing.kind === send.kind
      && existing.body === send.text
      && existing.media_id === send.media_id;
    if (!same) return err(409, 'client_msg_id_conflict');
    return ok({ message: messageView(existing), deduped: true });
  }

  if (other && await blockedBetween(ctx.db, ctx.country, ctx.actorId, other.user_id)) {
    return err(403, 'messaging_unavailable');
  }

  // Hard guard: external links / phone numbers / OTP never persist.
  if (send.text) {
    const verdict = checkChatBlock(send.text, ctx.allowedHosts);
    if (verdict.blocked) {
      await ctx.db.prepare(
        'INSERT INTO chat_block_events (id, country_code, sender_id, receiver_id, ' +
        'conversation_id, codes_json, text_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(
        crypto.randomUUID(), ctx.country, ctx.actorId, other?.user_id ?? null,
        ctx.conversationId, JSON.stringify(verdict.codes),
        await sha256Hex(send.text), ctx.now,
      ).run();
      return {
        status: 422,
        body: errorBody('chat_message_blocked', 'chat_message_blocked', {
          ...blockErrorDetail(verdict),
        }),
        events: [],
      };
    }
  }

  // Media must be mine, this country, chat scope, ready, matching kind.
  if (send.media_id) {
    const media = await ctx.db.prepare(
      'SELECT id, kind, scope, status FROM media_assets ' +
      'WHERE id = ? AND country_code = ? AND owner_id = ? AND deleted_at IS NULL',
    ).bind(send.media_id, ctx.country, ctx.actorId)
      .first<{ id: string; kind: string; scope: string; status: string }>();
    if (!media) return notFound('media');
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
    if (!target || target.deleted_for_all_at !== null) return notFound('reply_target');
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
    if (!source) return notFound('forward_source');
    forwardedName = source.sender_name;
    if (!send.text && source.body) {
      const verdict = checkChatBlock(source.body, ctx.allowedHosts);
      if (verdict.blocked) return err(422, 'forward_blocked_content');
    }
  }

  const warnings: SafetyWarning[] = send.text
    ? detectSafetyWarnings(send.text, convo.last_seq) : [];
  const seq = convo.last_seq + 1;
  const id = crypto.randomUUID();
  const payload = {
    ...send.payload,
    ...(replyQuote ? { reply_quote: replyQuote } : {}),
    ...(forwardedName !== null ? { forwarded_from_name: forwardedName } : {}),
  };
  const mergedWarnings = mergeSafetyWarnings(
    parseJson(convo.safety_warnings_json, []), warnings,
  );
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
    ctx.db.prepare(
      'UPDATE conversation_participants SET archived_at = NULL ' +
      'WHERE conversation_id = ? AND user_id <> ?',
    ).bind(ctx.conversationId, ctx.actorId),
    // Phase 6 hook: durable inbox notification for the other participant
    // (dedupe per message, columns pre-0021 compatible; ChatDO then calls
    // phase6 pushChatMessage for push transport honoring
    // preferences/mutes/quiet hours, idempotent per message).
    ...loaded.participants.filter((pt) => pt.user_id !== ctx.actorId).map((pt) =>
      ctx.db.prepare(
        'INSERT OR IGNORE INTO notifications (id, user_id, country_code, kind, ' +
        'title_key, body_key, params_json, deep_link, dedupe_key, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(
        crypto.randomUUID(), pt.user_id, ctx.country, 'chat_message',
        'notifications.chat_message.title', 'notifications.chat_message.body',
        JSON.stringify({ conversation_id: ctx.conversationId, from_user_id: ctx.actorId, message_id: id }),
        `/chat/${ctx.conversationId}`, `chat-msg:${id}:${pt.user_id}`, ctx.now,
      )),
  ]);
  const row = await ctx.db.prepare('SELECT * FROM messages WHERE id = ?')
    .bind(id).first<MessageRow>();
  const view = messageView(row as MessageRow, [], 'sent');
  return ok({ message: view, deduped: false }, [
    { to: 'all', event: { type: 'message', message: view } },
  ], 201);
}

// --- Sync / receipts --------------------------------------------------------
export async function syncMessages(
  ctx: ChatCtx,
  input: { afterSeq: number; beforeSeq: number | null; limit: number },
  typingUserIds: string[],
): Promise<EngineResult> {
  const loaded = await loadConversation(ctx.db, ctx.country, ctx.conversationId);
  if (!loaded) return notFound('conversation');
  const me = participantOf(loaded.participants, ctx.actorId);
  if (!me) return notFound('conversation');
  const other = loaded.participants.find((p) => p.user_id !== ctx.actorId);
  const limit = Math.min(200, Math.max(1, input.limit || 100));
  const floor = Math.max(input.afterSeq || 0, me.cleared_before_seq);
  const rows = input.beforeSeq !== null
    ? (await ctx.db.prepare(
      'SELECT * FROM messages WHERE conversation_id = ? AND country_code = ? ' +
      'AND seq > ? AND seq < ? AND NOT EXISTS (SELECT 1 FROM message_hidden h ' +
      'WHERE h.message_id = messages.id AND h.user_id = ?) ' +
      'ORDER BY seq DESC LIMIT ?',
    ).bind(ctx.conversationId, ctx.country, me.cleared_before_seq,
      input.beforeSeq, ctx.actorId, limit).all<MessageRow>()).results.reverse()
    : (await ctx.db.prepare(
      'SELECT * FROM messages WHERE conversation_id = ? AND country_code = ? ' +
      'AND seq > ? AND NOT EXISTS (SELECT 1 FROM message_hidden h ' +
      'WHERE h.message_id = messages.id AND h.user_id = ?) ' +
      'ORDER BY seq ASC LIMIT ?',
    ).bind(ctx.conversationId, ctx.country, floor, ctx.actorId, limit)
      .all<MessageRow>()).results;

  const reactions = new Map<string, { user_id: string; emoji: string }[]>();
  if (rows.length) {
    const placeholders = rows.map(() => '?').join(',');
    const { results } = await ctx.db.prepare(
      `SELECT message_id, user_id, emoji FROM message_reactions ` +
      `WHERE message_id IN (${placeholders})`,
    ).bind(...rows.map((r) => r.id))
      .all<{ message_id: string; user_id: string; emoji: string }>();
    for (const r of results) {
      const list = reactions.get(r.message_id) ?? [];
      list.push({ user_id: r.user_id, emoji: r.emoji });
      reactions.set(r.message_id, list);
    }
  }

  // Seen receipts honour the other side's privacy toggle.
  let otherRead = other?.last_read_seq ?? 0;
  if (other) {
    const privacy = await ctx.db.prepare(
      'SELECT read_receipts_enabled FROM users WHERE id = ?',
    ).bind(other.user_id).first<{ read_receipts_enabled: number }>();
    if (privacy && privacy.read_receipts_enabled === 0) otherRead = 0;
  }
  const plan = syncPlan(floor, loaded.convo.last_seq, limit);
  return ok({
    conversation_id: ctx.conversationId,
    country_code: ctx.country,
    messages: rows.map((r) => messageView(
      r, reactions.get(r.id) ?? [],
      r.sender_id === ctx.actorId
        ? messageStatus(r.seq, other?.last_delivered_seq ?? 0, otherRead)
        : null,
    )),
    last_seq: loaded.convo.last_seq,
    my_delivered_seq: me.last_delivered_seq,
    my_read_seq: me.last_read_seq,
    other_delivered_seq: other?.last_delivered_seq ?? 0,
    other_read_seq: otherRead,
    unread_count: Math.max(0, loaded.convo.last_seq - me.last_read_seq),
    typing_user_ids: typingUserIds.filter((u) => u !== ctx.actorId),
    has_more: input.beforeSeq !== null ? rows.length === limit : plan.hasMore,
    sync: plan,
  });
}

export async function advanceReceipts(
  ctx: ChatCtx,
  input: { deliveredSeq?: number; readSeq?: number },
): Promise<EngineResult> {
  const loaded = await loadConversation(ctx.db, ctx.country, ctx.conversationId);
  if (!loaded) return notFound('conversation');
  const me = participantOf(loaded.participants, ctx.actorId);
  if (!me) return notFound('conversation');
  const last = loaded.convo.last_seq;
  let delivered = advanceWatermark(
    me.last_delivered_seq, input.deliveredSeq ?? me.last_delivered_seq, last,
  );
  const read = advanceWatermark(
    me.last_read_seq, input.readSeq ?? me.last_read_seq, last,
  );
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
  const shownRead = privacy?.read_receipts_enabled === 0 ? 0 : read;
  return ok(
    { delivered_seq: delivered, read_seq: read, last_seq: last },
    [{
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
  const row = await ctx.db.prepare(
    'SELECT * FROM messages WHERE id = ? AND conversation_id = ? AND country_code = ?',
  ).bind(messageId, ctx.conversationId, ctx.country).first<MessageRow>();
  if (!row) return { error: notFound('message') };
  const loaded = await loadConversation(ctx.db, ctx.country, ctx.conversationId);
  if (!loaded || !participantOf(loaded.participants, ctx.actorId)) {
    return { error: notFound('message') };
  }
  return { row };
}

export async function editMessage(
  ctx: ChatCtx, messageId: string, text: string,
): Promise<EngineResult> {
  const loaded = await loadOwnMessage(ctx, messageId);
  if ('error' in loaded) return loaded.error;
  const { row } = loaded;
  if (row.sender_id !== ctx.actorId) return err(403, 'not_message_sender');
  if (row.deleted_for_all_at !== null) return err(409, 'message_deleted');
  if (row.kind !== 'text') return err(422, 'message_not_editable');
  if (!canEditMessage(row.created_at, ctx.now)) return err(409, 'edit_window_expired');
  if (!text.trim()) return err(400, 'text_required');
  if (text.length > 4000) return err(400, 'text_too_long');
  const verdict = checkChatBlock(text, ctx.allowedHosts);
  if (verdict.blocked) {
    return {
      status: 422,
      body: errorBody('chat_message_blocked', 'chat_message_blocked', {
        ...blockErrorDetail(verdict),
      }),
      events: [],
    };
  }
  const warnings = detectSafetyWarnings(text, row.seq - 1);
  await ctx.db.prepare(
    'UPDATE messages SET body = ?, edited_at = ?, safety_warnings_json = ? WHERE id = ?',
  ).bind(text.trim(), ctx.now, JSON.stringify(warnings), messageId).run();
  const updated = await ctx.db.prepare('SELECT * FROM messages WHERE id = ?')
    .bind(messageId).first<MessageRow>();
  const view = messageView(updated as MessageRow);
  return ok({ message: view }, [
    { to: 'all', event: { type: 'message_edited', message: view } },
  ]);
}

export async function deleteMessageForAll(
  ctx: ChatCtx, messageId: string,
): Promise<EngineResult> {
  const loaded = await loadOwnMessage(ctx, messageId);
  if ('error' in loaded) return loaded.error;
  const { row } = loaded;
  if (row.sender_id !== ctx.actorId) return err(403, 'not_message_sender');
  if (row.deleted_for_all_at !== null) return ok({ deleted: true, already: true });
  if (!canDeleteForAll(row.created_at, ctx.now)) {
    return err(409, 'delete_window_expired');
  }
  await ctx.db.prepare(
    "UPDATE messages SET deleted_for_all_at = ?, body = '', media_id = NULL, " +
    "payload_json = '{}' WHERE id = ?",
  ).bind(ctx.now, messageId).run();
  return ok({ deleted: true }, [{
    to: 'all',
    event: {
      type: 'message_deleted', conversation_id: ctx.conversationId,
      message_id: messageId, seq: row.seq,
    },
  }]);
}

export async function reactToMessage(
  ctx: ChatCtx, messageId: string, emoji: string | null,
): Promise<EngineResult> {
  const loaded = await loadOwnMessage(ctx, messageId);
  if ('error' in loaded) return loaded.error;
  if (loaded.row.deleted_for_all_at !== null) return err(409, 'message_deleted');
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
  const { results } = await ctx.db.prepare(
    'SELECT user_id, emoji FROM message_reactions WHERE message_id = ? ORDER BY created_at',
  ).bind(messageId).all<{ user_id: string; emoji: string }>();
  return ok({ message_id: messageId, reactions: results }, [{
    to: 'all',
    event: {
      type: 'reaction', conversation_id: ctx.conversationId,
      message_id: messageId, user_id: ctx.actorId, emoji, reactions: results,
    },
  }]);
}

export const typingEvent = (ctx: ChatCtx, isTypingNow: boolean): EngineEvent => ({
  to: 'others',
  event: {
    type: 'typing', conversation_id: ctx.conversationId,
    user_id: ctx.actorId, typing: isTypingNow,
    expires_at: isTypingNow ? ctx.now + TYPING_TTL_MS : ctx.now,
  },
});

// --- Location shares ----------------------------------------------------------
export async function shareLocation(
  ctx: ChatCtx,
  send: SendValue,
  create: CreateConvoSpec | null,
  input: { live: boolean; durationMs: number },
): Promise<EngineResult> {
  const sent = await sendMessage(ctx, send, create);
  if (sent.status >= 400) return sent;
  const message = sent.body.message as { id: string };
  const existing = await ctx.db.prepare(
    'SELECT * FROM location_shares WHERE message_id = ?',
  ).bind(message.id).first<{ id: string }>();
  if (existing) return ok({ share_id: existing.id, message, deduped: true });
  const shareId = crypto.randomUUID();
  const lat = Number(send.payload.lat);
  const lng = Number(send.payload.lng);
  await ctx.db.prepare(
    'INSERT INTO location_shares (id, country_code, conversation_id, message_id, ' +
    'sender_id, lat, lng, label, live, expires_at, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    shareId, ctx.country, ctx.conversationId, message.id, ctx.actorId, lat, lng,
    typeof send.payload.label === 'string' ? send.payload.label : null,
    input.live ? 1 : 0, ctx.now + input.durationMs, ctx.now, ctx.now,
  ).run();
  return ok(
    { share_id: shareId, message, deduped: false },
    sent.events, 201,
  );
}

export async function updateLocationShare(
  ctx: ChatCtx,
  shareId: string,
  input: { lat?: number; lng?: number; stop?: boolean },
): Promise<EngineResult> {
  const share = await ctx.db.prepare(
    'SELECT * FROM location_shares WHERE id = ? AND country_code = ? AND conversation_id = ?',
  ).bind(shareId, ctx.country, ctx.conversationId)
    .first<{ id: string; sender_id: string; stopped_at: number | null; expires_at: number }>();
  if (!share) return notFound('location_share');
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
    ).bind(input.lat ?? 0, input.lng ?? 0, ctx.now, shareId).run();
  }
  const updated = await ctx.db.prepare('SELECT * FROM location_shares WHERE id = ?')
    .bind(shareId).first<Record<string, unknown>>();
  return ok({ share: updated }, [{
    to: 'others',
    event: { type: 'location_share', share: updated },
  }]);
}

// --- Calls --------------------------------------------------------------------
/** Lazy ring timeout: a ringing call older than the timeout is missed.
 *  Returns the (possibly updated) row; inserts the missed-call inbox
 *  notification once (dedupe_key). */
export async function sweepCall(
  db: D1Database, call: CallRow, now: number,
): Promise<CallRow> {
  if (call.state !== 'ringing' || now - call.created_at <= CALL_RING_TIMEOUT_MS) {
    return call;
  }
  await db.batch([
    db.prepare(
      "UPDATE calls SET state = 'missed', ended_at = ?, end_reason = 'ring_timeout' " +
      "WHERE id = ? AND state = 'ringing'",
    ).bind(now, call.id),
    db.prepare(
      'INSERT OR IGNORE INTO notifications (id, user_id, country_code, kind, ' +
      'title_key, body_key, params_json, deep_link, dedupe_key, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      crypto.randomUUID(), call.callee_id, call.country_code, 'missed_call',
      'notifications.missed_call.title', 'notifications.missed_call.body',
      JSON.stringify({ call_id: call.id, caller_id: call.caller_id, kind: call.kind }),
      `/chat/${call.conversation_id}`, `call:${call.id}:missed`, now,
    ),
  ]);
  const updated = await db.prepare('SELECT * FROM calls WHERE id = ?')
    .bind(call.id).first<CallRow>();
  return updated ?? call;
}

export async function startCall(
  ctx: ChatCtx,
  input: { kind: string; clientCallId: string; listingId: string | null },
  create: CreateConvoSpec | null,
): Promise<EngineResult> {
  const loaded = await ensureConversation(ctx, create);
  if (!loaded) return notFound('conversation');
  if (!participantOf(loaded.participants, ctx.actorId)) return notFound('conversation');
  const other = loaded.participants.find((p) => p.user_id !== ctx.actorId);
  if (!other) return err(409, 'no_call_peer');

  const deduped = await ctx.db.prepare(
    'SELECT * FROM calls WHERE caller_id = ? AND client_call_id = ?',
  ).bind(ctx.actorId, input.clientCallId).first<CallRow>();
  if (deduped) {
    if (deduped.conversation_id !== ctx.conversationId
      || deduped.country_code !== ctx.country || deduped.kind !== input.kind) {
      return err(409, 'client_call_id_conflict');
    }
    const swept = await sweepCall(ctx.db, deduped, ctx.now);
    return ok({ call: callView(swept, ctx.actorId), deduped: true });
  }

  if (await blockedBetween(ctx.db, ctx.country, ctx.actorId, other.user_id)) {
    return err(403, 'messaging_unavailable');
  }
  // Glare / busy: one ringing call per conversation.
  const ringing = await ctx.db.prepare(
    "SELECT * FROM calls WHERE conversation_id = ? AND country_code = ? AND state = 'ringing'",
  ).bind(ctx.conversationId, ctx.country).first<CallRow>();
  if (ringing) {
    const swept = await sweepCall(ctx.db, ringing, ctx.now);
    if (swept.state === 'ringing') {
      return err(409, 'call_already_ringing', { call_id: swept.id });
    }
  }
  const id = crypto.randomUUID();
  await ctx.db.prepare(
    'INSERT INTO calls (id, country_code, conversation_id, listing_id, caller_id, ' +
    'callee_id, kind, state, client_call_id, created_at) ' +
    "VALUES (?, ?, ?, ?, ?, ?, ?, 'ringing', ?, ?)",
  ).bind(
    id, ctx.country, ctx.conversationId, input.listingId ?? loaded.convo.listing_id,
    ctx.actorId, other.user_id, input.kind, input.clientCallId, ctx.now,
  ).run();
  const row = await ctx.db.prepare('SELECT * FROM calls WHERE id = ?')
    .bind(id).first<CallRow>();
  const view = callView(row as CallRow, ctx.actorId);
  return ok({ call: view, deduped: false }, [{
    to: other.user_id,
    event: { type: 'call_incoming', call: callView(row as CallRow, other.user_id) },
  }], 201);
}

async function loadCallForActor(
  ctx: ChatCtx, callId: string,
): Promise<{ call: CallRow } | { error: EngineResult }> {
  const call = await ctx.db.prepare(
    'SELECT * FROM calls WHERE id = ? AND country_code = ? AND conversation_id = ?',
  ).bind(callId, ctx.country, ctx.conversationId).first<CallRow>();
  if (!call || (call.caller_id !== ctx.actorId && call.callee_id !== ctx.actorId)) {
    return { error: notFound('call') };
  }
  return { call: await sweepCall(ctx.db, call, ctx.now) };
}

export async function respondCall(
  ctx: ChatCtx, callId: string, action: string,
): Promise<EngineResult> {
  const loaded = await loadCallForActor(ctx, callId);
  if ('error' in loaded) return loaded.error;
  const { call } = loaded;
  const actor = call.caller_id === ctx.actorId ? 'caller' : 'callee';
  const next = nextCallState(call.state, action, actor);
  if (!next) {
    return err(409, 'call_state_conflict', { state: call.state, action });
  }
  const answeredAt = next === 'accepted' ? ctx.now : call.answered_at;
  const endedAt = ['rejected', 'cancelled', 'ended', 'failed'].includes(next)
    ? ctx.now : call.ended_at;
  await ctx.db.prepare(
    'UPDATE calls SET state = ?, answered_at = ?, ended_at = ?, end_reason = ? WHERE id = ?',
  ).bind(next, answeredAt, endedAt, action, callId).run();
  const updated = await ctx.db.prepare('SELECT * FROM calls WHERE id = ?')
    .bind(callId).first<CallRow>();
  const otherId = actor === 'caller' ? call.callee_id : call.caller_id;
  return ok({ call: callView(updated as CallRow, ctx.actorId) }, [{
    to: otherId,
    event: {
      type: 'call_state', call: callView(updated as CallRow, otherId),
    },
  }]);
}

export async function signalCall(
  ctx: ChatCtx, callId: string, signal: SignalValue,
): Promise<EngineResult> {
  const loaded = await loadCallForActor(ctx, callId);
  if ('error' in loaded) return loaded.error;
  const { call } = loaded;
  const existing = await ctx.db.prepare(
    'SELECT * FROM call_signals WHERE call_id = ? AND client_signal_id = ?',
  ).bind(callId, signal.client_signal_id)
    .first<{ id: string; seq: number; from_user_id: string; type: string }>();
  if (existing) {
    if (existing.from_user_id !== ctx.actorId || existing.type !== signal.type) {
      return err(409, 'client_signal_id_conflict');
    }
    return ok({ signal_id: existing.id, seq: existing.seq, deduped: true });
  }
  if (!['ringing', 'accepted'].includes(call.state)) {
    return err(409, 'call_not_active', { state: call.state });
  }
  const seq = call.last_signal_seq + 1;
  const id = crypto.randomUUID();
  await ctx.db.batch([
    ctx.db.prepare(
      'INSERT INTO call_signals (id, call_id, country_code, from_user_id, ' +
      'client_signal_id, seq, type, payload_json, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      id, callId, ctx.country, ctx.actorId, signal.client_signal_id, seq,
      signal.type, JSON.stringify(signal.payload), ctx.now,
    ),
    ctx.db.prepare('UPDATE calls SET last_signal_seq = ? WHERE id = ?')
      .bind(seq, callId),
  ]);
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
  return ctx.db.prepare(
    'SELECT * FROM auctions WHERE listing_id = ? AND country_code = ?',
  ).bind(ctx.listingId, ctx.country).first<AuctionRow>();
}

/** Lazy end: a live auction past ends_at is ended (winner stands). */
export async function sweepAuction(
  db: D1Database, auction: AuctionRow, now: number,
): Promise<AuctionRow> {
  if (auction.status !== 'live' || now < auction.ends_at) return auction;
  await db.prepare(
    "UPDATE auctions SET status = 'ended', updated_at = ? WHERE id = ? AND status = 'live'",
  ).bind(now, auction.id).run();
  const updated = await db.prepare('SELECT * FROM auctions WHERE id = ?')
    .bind(auction.id).first<AuctionRow>();
  return updated ?? auction;
}

async function recordBid(
  ctx: AuctionCtx,
  auction: AuctionRow,
  input: { amountMinor: number; clientBidId: string; kind: 'bid' | 'buy_now' },
): Promise<EngineResult> {
  const existing = await ctx.db.prepare(
    'SELECT * FROM bids WHERE bidder_id = ? AND client_bid_id = ?',
  ).bind(ctx.actorId, input.clientBidId)
    .first<{ id: string; auction_id: string; amount_minor: number; seq: number; kind: string }>();
  if (existing) {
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
  const previousWinner = auction.current_winner_id;
  const seq = auction.bid_count + 1;
  const bidId = crypto.randomUUID();
  const isBuyNow = input.kind === 'buy_now';
  const newEnds = isBuyNow
    ? ctx.now
    : extendedEndsAt(auction.ends_at, ctx.now, auction.extension_count);
  const extended = newEnds !== auction.ends_at;
  const statements = [
    ctx.db.prepare(
      'INSERT INTO bids (id, auction_id, country_code, bidder_id, client_bid_id, ' +
      'seq, amount_minor, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      bidId, auction.id, ctx.country, ctx.actorId, input.clientBidId, seq,
      input.amountMinor, input.kind, ctx.now,
    ),
    ctx.db.prepare(
      'UPDATE auctions SET current_price_minor = ?, current_winner_id = ?, ' +
      'bid_count = ?, ends_at = ?, extended_until = ?, extension_count = ?, ' +
      'status = ?, updated_at = ? WHERE id = ? AND country_code = ?',
    ).bind(
      input.amountMinor, ctx.actorId, seq, newEnds,
      extended || isBuyNow ? newEnds : auction.extended_until,
      auction.extension_count + (extended && !isBuyNow ? 1 : 0),
      isBuyNow ? 'sold' : auction.status, ctx.now, auction.id, ctx.country,
    ),
  ];
  if (previousWinner && previousWinner !== ctx.actorId) {
    statements.push(ctx.db.prepare(
      'INSERT OR IGNORE INTO notifications (id, user_id, country_code, kind, ' +
      'title_key, body_key, params_json, deep_link, dedupe_key, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      crypto.randomUUID(), previousWinner, ctx.country, 'auction_outbid',
      'notifications.auction_outbid.title', 'notifications.auction_outbid.body',
      JSON.stringify({ listing_id: ctx.listingId, amount_minor: input.amountMinor }),
      `/listing/${ctx.listingId}`, `bid:${bidId}:outbid`, ctx.now,
    ));
  }
  await ctx.db.batch(statements);
  const updated = await loadAuction(ctx);
  const view = auctionView(updated as AuctionRow, ctx.now);
  return ok({
    bid: { id: bidId, seq, amount_minor: input.amountMinor, kind: input.kind },
    auction: view, deduped: false, extended,
  }, [{
    to: 'all',
    event: {
      type: isBuyNow ? 'auction_sold' : 'bid',
      listing_id: ctx.listingId, auction: view,
      bid: { seq, amount_minor: input.amountMinor, bidder_id: ctx.actorId },
    },
  }], 201);
}

export async function placeBid(
  ctx: AuctionCtx,
  input: { amountMinor: number; clientBidId: string },
): Promise<EngineResult> {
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
  if (auction.seller_id === ctx.actorId) return err(403, 'seller_cannot_bid');
  if (auction.status === 'scheduled' && ctx.now >= auction.starts_at
    && ctx.now < auction.ends_at) {
    await ctx.db.prepare(
      "UPDATE auctions SET status = 'live', updated_at = ? WHERE id = ?",
    ).bind(ctx.now, auction.id).run();
    auction = { ...auction, status: 'live' };
  }
  const verdict = validateBid({
    amountMinor: input.amountMinor,
    currentPriceMinor: auction.current_price_minor,
    startPriceMinor: auction.start_price_minor,
    minIncrementMinor: auction.min_increment_minor,
    endsAt: auction.ends_at, nowMs: ctx.now, status: auction.status,
  });
  if ('error' in verdict) {
    return err(422, verdict.error, {
      ...(verdict.minimum_minor !== undefined
        ? { minimum_minor: verdict.minimum_minor } : {}),
      auction: auctionView(auction, ctx.now),
    });
  }
  return recordBid(ctx, auction, { ...input, kind: 'bid' });
}

export async function buyNow(
  ctx: AuctionCtx,
  input: { clientBidId: string },
): Promise<EngineResult> {
  let auction = await loadAuction(ctx);
  if (!auction) return notFound('auction');
  auction = await sweepAuction(ctx.db, auction, ctx.now);
  if (auction.buy_now_price_minor === null) return err(422, 'buy_now_unavailable');
  const replay = await ctx.db.prepare(
    'SELECT id FROM bids WHERE bidder_id = ? AND client_bid_id = ?',
  ).bind(ctx.actorId, input.clientBidId).first<{ id: string }>();
  if (!replay) {
    if (auction.seller_id === ctx.actorId) return err(403, 'seller_cannot_bid');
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

export async function roomMessage(
  ctx: AuctionCtx,
  input: { clientMsgId: string; body: string },
): Promise<EngineResult> {
  const auction = await loadAuction(ctx);
  if (!auction) return notFound('auction');
  const existing = await ctx.db.prepare(
    'SELECT * FROM auction_room_messages WHERE auction_id = ? AND client_msg_id = ?',
  ).bind(auction.id, input.clientMsgId)
    .first<{ id: string; seq: number; sender_id: string; body: string }>();
  if (existing) {
    if (existing.sender_id !== ctx.actorId || existing.body !== input.body) {
      return err(409, 'client_msg_id_conflict');
    }
    return ok({ message: existing, deduped: true });
  }
  const verdict = checkChatBlock(input.body, ctx.allowedHosts);
  if (verdict.blocked) {
    return {
      status: 422,
      body: errorBody('chat_message_blocked', 'chat_message_blocked', {
        ...blockErrorDetail(verdict),
      }),
      events: [],
    };
  }
  const seq = auction.last_room_seq + 1;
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

export async function roomPresence(ctx: AuctionCtx): Promise<EngineResult> {
  const auction = await loadAuction(ctx);
  if (!auction) return notFound('auction');
  await ctx.db.prepare(
    'INSERT INTO auction_room_presence (auction_id, user_id, country_code, last_seen_at) ' +
    'VALUES (?, ?, ?, ?) ON CONFLICT(auction_id, user_id) DO UPDATE SET ' +
    'last_seen_at = excluded.last_seen_at',
  ).bind(auction.id, ctx.actorId, ctx.country, ctx.now).run();
  const row = await ctx.db.prepare(
    'SELECT COUNT(*) AS n FROM auction_room_presence ' +
    'WHERE auction_id = ? AND country_code = ? AND last_seen_at > ?',
  ).bind(auction.id, ctx.country, ctx.now - 30_000).first<{ n: number }>();
  return ok({ listing_id: ctx.listingId, online_count: row?.n ?? 0 }, [{
    to: 'all',
    event: {
      type: 'room_presence', listing_id: ctx.listingId,
      online_count: row?.n ?? 0,
    },
  }]);
}

export async function roomLive(
  ctx: AuctionCtx, live: boolean,
): Promise<EngineResult> {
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
  const view = auctionView(updated as AuctionRow, ctx.now);
  return ok({ auction: view }, [
    { to: 'all', event: { type: 'room_live', listing_id: ctx.listingId, auction: view } },
  ]);
}

/** Open (create if needed) a conversation without sending. */
export async function openConversation(
  ctx: ChatCtx, create: CreateConvoSpec | null,
): Promise<EngineResult> {
  const loaded = await ensureConversation(ctx, create);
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
