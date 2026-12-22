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
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { authenticateRequest } from './auth-routes.ts';
import {
  authRequiredBody,
  dbForCountry,
  doName,
  isSupportedCountry,
  normalizeArabic,
  parseCountryCode,
  resolveCountry,
} from './logic.mjs';
import {
  checkChatBlock,
  detectSafetyWarnings,
  guardianCheck,
  parseIceServers,
  presenceView,
  validateClientMsgId,
  validateSend,
  validateSignal,
} from './chat.mjs';
import {
  auctionView,
  callView,
  messageView,
  sweepAuction,
  sweepCall,
  type AuctionRow,
  type CallRow,
  type MessageRow,
} from './chat-engine.ts';

interface UserRow {
  id: string; country_code: string; display_name: string;
  role: string; status: string; deleted_at: number | null;
  presence_visibility: string; read_receipts_enabled: number;
  last_seen_at: number | null;
}
interface Actor { user: UserRow; db: D1Database }
type CountryResult = { country: string; explicit: boolean } | { error: Response };

const dbNotConfigured = (): Response =>
  errorJson(503, 'db_not_configured', 'db_not_configured');
const notFound = (what: string): Response =>
  errorJson(404, `${what}_not_found`, `${what}_not_found`);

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

async function readBody(
  request: Request, maxBytes = 131072,
): Promise<Record<string, unknown> | null> {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(length) && length > maxBytes) return null;
  try {
    const text = await request.text();
    if (text.length > maxBytes) return null;
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>) : null;
  } catch { return null; }
}

async function requireActor(
  request: Request, env: Env, action: string, pathname: string,
): Promise<Actor | { error: Response }> {
  // WebSocket clients cannot set Authorization headers; accept an
  // access_token query parameter for the two WS routes only.
  let effective = request;
  if (!request.headers.get('authorization')) {
    const token = new URL(request.url).searchParams.get('access_token');
    if (token && pathname.startsWith('/api/ws/')) {
      const headers = new Headers(request.headers);
      headers.set('authorization', `Bearer ${token}`);
      effective = new Request(request.url, { method: request.method, headers });
    }
  }
  const auth = await authenticateRequest(effective, env);
  if (auth.state === 'none' || auth.state === 'invalid') {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (auth.state === 'unverifiable') {
    return { error: errorJson(503, 'provider_not_configured', 'provider_not_configured') };
  }
  const claimsCountry = parseCountryCode(auth.claims.country);
  const db = claimsCountry !== null && isSupportedCountry(claimsCountry)
    ? dbForCountry(env, claimsCountry) : env.DB;
  if (!db) return { error: dbNotConfigured() };
  const user = await db.prepare(
    'SELECT id, country_code, display_name, role, status, deleted_at, ' +
    'presence_visibility, read_receipts_enabled, last_seen_at ' +
    'FROM users WHERE id = ?',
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

/** Own-platform hosts exempt from the external-link guard. The domain
 *  is owner-deferred; until PUBLIC_SITE_URL is set there is no exempt
 *  host and every absolute link blocks (relative in-app links pass). */
function allowedHosts(env: Env): string[] {
  const hosts: string[] = [];
  for (const raw of [env.PUBLIC_SITE_URL]) {
    if (!raw) continue;
    try { hosts.push(new URL(raw).hostname); } catch { /* ignore malformed */ }
  }
  return hosts;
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
  const conversationId = typeof body.conversation_id === 'string'
    ? body.conversation_id.trim() : '';
  if (conversationId) {
    const convo = await actor.db.prepare(
      'SELECT id, listing_id FROM conversations WHERE id = ? AND country_code = ?',
    ).bind(conversationId, country).first<{ id: string; listing_id: string | null }>();
    if (!convo) return { error: notFound('conversation') };
    const { results } = await actor.db.prepare(
      'SELECT user_id FROM conversation_participants ' +
      'WHERE conversation_id = ? AND left_at IS NULL',
    ).bind(conversationId).all<{ user_id: string }>();
    if (!results.some((p) => p.user_id === actor.user.id)) {
      return { error: notFound('conversation') };
    }
    const other = results.find((p) => p.user_id !== actor.user.id);
    return {
      conversationId, otherId: other?.user_id ?? '',
      listingId: convo.listing_id, create: null,
    };
  }

  const listingId = typeof body.listing_id === 'string' && body.listing_id.trim()
    ? body.listing_id.trim() : null;
  let receiverId = typeof body.receiver_id === 'string' && body.receiver_id.trim()
    ? body.receiver_id.trim() : null;

  if (listingId) {
    const listing = await actor.db.prepare(
      'SELECT id, seller_id, status FROM listings ' +
      'WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
    ).bind(listingId, country)
      .first<{ id: string; seller_id: string; status: string }>();
    if (!listing) return { error: notFound('listing') };
    if (!receiverId) receiverId = listing.seller_id;
    if (receiverId === actor.user.id) {
      return { error: errorJson(400, 'cannot_message_self', 'cannot_message_self') };
    }
    const actorIsSeller = listing.seller_id === actor.user.id;
    if (!actorIsSeller && receiverId !== listing.seller_id) {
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
  const receiver = await actor.db.prepare(
    'SELECT id FROM users WHERE id = ? AND country_code = ? AND deleted_at IS NULL ' +
    "AND status = 'active'",
  ).bind(receiverId, country).first<{ id: string }>();
  if (!receiver) return { error: notFound('user') };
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

async function chatOp(
  env: Env, actor: Actor, conversationId: string,
  op: Record<string, unknown>,
): Promise<Response> {
  if (!env.CHAT_DO) {
    return errorJson(503, 'chat_not_configured', 'chat_not_configured');
  }
  const stub = env.CHAT_DO.get(
    env.CHAT_DO.idFromName(doName(actor.user.country_code, 'chat', conversationId)),
  );
  return stub.fetch(new Request('https://do/__op', {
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
  if (!env.AUCTION_DO) {
    return errorJson(503, 'auction_not_configured', 'auction_not_configured');
  }
  const stub = env.AUCTION_DO.get(
    env.AUCTION_DO.idFromName(doName(actor.user.country_code, 'auction', listingId)),
  );
  return stub.fetch(new Request('https://do/__op', {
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
const intParam = (raw: string | null, fallback: number): number => {
  const n = Number.parseInt(String(raw ?? ''), 10);
  return Number.isFinite(n) ? n : fallback;
};

// --- Chat handlers ------------------------------------------------------------
async function handleSend(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/send');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const parsed = validateSend(body);
  if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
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
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const target = await resolveChatTarget(actor, body);
  if ('error' in target) return target.error;
  const response = await chatOp(env, actor, target.conversationId, {
    op: 'ensure', create: target.create,
  });
  if (response.status >= 400) return response;
  return jsonNoStore({
    conversation_id: target.conversationId,
    country_code: actor.user.country_code,
    listing_id: target.listingId,
    other_user_id: target.otherId,
  });
}

async function handleListConversations(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/conversations');
  if (!isActor(actor)) return actor.error;
  const guard = countrySwitchError(actor, url.searchParams.get('country_code'));
  if (guard) return guard;
  const limit = Math.min(100, Math.max(1, intParam(url.searchParams.get('limit'), 50)));
  const includeArchived = url.searchParams.get('archived') === '1';
  const { results } = await actor.db.prepare(
    'SELECT c.id, c.country_code, c.listing_id, c.last_seq, c.last_message_at, ' +
    'c.safety_warnings_json, p.last_read_seq, p.last_delivered_seq, ' +
    'p.muted_until, p.archived_at, p.pinned_at, ' +
    'o.user_id AS other_id, u.display_name AS other_name, ' +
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
    (includeArchived ? '' : 'AND p.archived_at IS NULL ') +
    'ORDER BY (p.pinned_at IS NOT NULL) DESC, c.last_message_at DESC, c.created_at DESC ' +
    'LIMIT ?',
  ).bind(actor.user.id, actor.user.id, actor.user.country_code, limit)
    .all<Record<string, unknown>>();
  const now = Date.now();
  return jsonNoStore({
    country_code: actor.user.country_code,
    conversations: results.map((r) => ({
      id: r.id,
      country_code: r.country_code,
      listing_id: r.listing_id,
      listing_title: r.listing_title,
      other_user_id: r.other_id,
      other_name: r.other_name,
      last_seq: r.last_seq,
      last_message_at: r.last_message_at,
      last_message: r.last_seq === 0 ? null : {
        kind: r.last_kind, text: r.last_body, sender_id: r.last_sender_id,
      },
      unread_count: Math.max(0, Number(r.last_seq) - Number(r.last_read_seq)),
      muted: typeof r.muted_until === 'number' && r.muted_until > now,
      muted_until: r.muted_until,
      archived: r.archived_at !== null,
      pinned: r.pinned_at !== null,
      safety_warnings: JSON.parse(String(r.safety_warnings_json ?? '[]')) as unknown,
    })),
  });
}

async function myParticipant(
  actor: Actor, conversationId: string,
): Promise<{ last_seq: number } | null> {
  return actor.db.prepare(
    'SELECT c.last_seq FROM conversations c ' +
    'JOIN conversation_participants p ON p.conversation_id = c.id AND p.user_id = ? ' +
    'WHERE c.id = ? AND c.country_code = ? AND p.left_at IS NULL',
  ).bind(actor.user.id, conversationId, actor.user.country_code)
    .first<{ last_seq: number }>();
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
  await actor.db.prepare(
    'UPDATE conversation_participants SET cleared_before_seq = ?, archived_at = ? ' +
    'WHERE conversation_id = ? AND user_id = ?',
  ).bind(mine.last_seq, Date.now(), conversationId, actor.user.id).run();
  return jsonNoStore({ deleted: true, conversation_id: conversationId });
}

async function handleConversationState(
  request: Request, env: Env, conversationId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/conversations');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const mine = await myParticipant(actor, conversationId);
  if (!mine) return notFound('conversation');
  const now = Date.now();
  const sets: string[] = [];
  const values: unknown[] = [];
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
  if (sets.length) {
    await actor.db.prepare(
      `UPDATE conversation_participants SET ${sets.join(', ')} ` +
      'WHERE conversation_id = ? AND user_id = ?',
    ).bind(...values, conversationId, actor.user.id).run();
  }
  if (typeof body.read_seq === 'number' || typeof body.delivered_seq === 'number') {
    return chatOp(env, actor, conversationId, {
      op: 'receipts',
      ...(typeof body.delivered_seq === 'number'
        ? { delivered_seq: body.delivered_seq } : {}),
      ...(typeof body.read_seq === 'number' ? { read_seq: body.read_seq } : {}),
    });
  }
  return jsonNoStore({ updated: true, conversation_id: conversationId });
}

async function handleSearchConversation(
  request: Request, env: Env, url: URL, conversationId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/conversations');
  if (!isActor(actor)) return actor.error;
  const mine = await myParticipant(actor, conversationId);
  if (!mine) return notFound('conversation');
  const q = normalizeArabic(url.searchParams.get('q') ?? '').trim();
  if (!q) return errorJson(400, 'query_required', 'query_required');
  const { results } = await actor.db.prepare(
    'SELECT * FROM messages WHERE conversation_id = ? AND country_code = ? ' +
    'AND deleted_for_all_at IS NULL AND body <> \'\' ' +
    'AND NOT EXISTS (SELECT 1 FROM message_hidden h ' +
    'WHERE h.message_id = messages.id AND h.user_id = ?) ' +
    'ORDER BY seq DESC LIMIT 200',
  ).bind(conversationId, actor.user.country_code, actor.user.id)
    .all<MessageRow>();
  const hits = results
    .filter((r) => normalizeArabic(r.body).includes(q))
    .slice(0, 50)
    .map((r) => messageView(r));
  return jsonNoStore({ conversation_id: conversationId, query: q, messages: hits });
}

async function handleGuardian(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/guardian/check');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body || typeof body.text !== 'string') {
    return errorJson(400, 'text_required', 'text_required');
  }
  const prior = typeof body.prior_message_count === 'number'
    ? body.prior_message_count : 0;
  return jsonNoStore({
    ...guardianCheck(body.text),
    block: checkChatBlock(body.text, allowedHosts(env)),
    safety_warnings: detectSafetyWarnings(body.text, prior),
  });
}

async function handleSafetyAppeal(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/safety/appeal');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request) ?? {};
  const eventId = typeof body.block_event_id === 'string' ? body.block_event_id : null;
  const event = eventId
    ? await actor.db.prepare(
      'SELECT id, appeal_status FROM chat_block_events ' +
      'WHERE id = ? AND sender_id = ? AND country_code = ?',
    ).bind(eventId, actor.user.id, actor.user.country_code)
      .first<{ id: string; appeal_status: string }>()
    : await actor.db.prepare(
      'SELECT id, appeal_status FROM chat_block_events ' +
      'WHERE sender_id = ? AND country_code = ? ORDER BY created_at DESC LIMIT 1',
    ).bind(actor.user.id, actor.user.country_code)
      .first<{ id: string; appeal_status: string }>();
  if (!event) return notFound('block_event');
  if (event.appeal_status === 'pending') {
    return jsonNoStore({ appeal_status: 'pending', block_event_id: event.id, already: true });
  }
  await actor.db.prepare(
    "UPDATE chat_block_events SET appeal_status = 'pending', appeal_note = ?, " +
    'appealed_at = ? WHERE id = ?',
  ).bind(
    typeof body.note === 'string' ? body.note.slice(0, 500) : null,
    Date.now(), event.id,
  ).run();
  return jsonNoStore({ appeal_status: 'pending', block_event_id: event.id });
}

async function handlePrivacy(
  request: Request, env: Env, method: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/privacy');
  if (!isActor(actor)) return actor.error;
  if (method === 'GET') {
    return jsonNoStore({
      presence_visibility: actor.user.presence_visibility,
      read_receipts_enabled: actor.user.read_receipts_enabled === 1,
    });
  }
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const visibility = body.presence_visibility;
  if (visibility !== undefined
    && !['everyone', 'contacts', 'nobody'].includes(String(visibility))) {
    return errorJson(400, 'presence_visibility_invalid', 'presence_visibility_invalid');
  }
  await actor.db.prepare(
    'UPDATE users SET presence_visibility = ?, read_receipts_enabled = ?, ' +
    'updated_at = ? WHERE id = ?',
  ).bind(
    visibility ?? actor.user.presence_visibility,
    body.read_receipts_enabled === undefined
      ? actor.user.read_receipts_enabled
      : (body.read_receipts_enabled === true ? 1 : 0),
    Date.now(), actor.user.id,
  ).run();
  const updated = await actor.db.prepare(
    'SELECT presence_visibility, read_receipts_enabled FROM users WHERE id = ?',
  ).bind(actor.user.id)
    .first<{ presence_visibility: string; read_receipts_enabled: number }>();
  return jsonNoStore({
    presence_visibility: updated?.presence_visibility,
    read_receipts_enabled: updated?.read_receipts_enabled === 1,
  });
}

async function handlePresence(
  request: Request, env: Env, userId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/presence');
  if (!isActor(actor)) return actor.error;
  const target = await actor.db.prepare(
    'SELECT id, country_code, presence_visibility, last_seen_at FROM users ' +
    'WHERE id = ? AND deleted_at IS NULL',
  ).bind(userId).first<{
    id: string; country_code: string;
    presence_visibility: string; last_seen_at: number | null;
  }>();
  // A user from another market is not visible here at all.
  if (!target || target.country_code !== actor.user.country_code) {
    return notFound('user');
  }
  const presence = await actor.db.prepare(
    'SELECT online_until, last_seen_at FROM user_presence WHERE user_id = ?',
  ).bind(userId).first<{ online_until: number; last_seen_at: number | null }>();
  const contact = await actor.db.prepare(
    'SELECT 1 AS x FROM conversation_participants p1 ' +
    'JOIN conversation_participants p2 ON p2.conversation_id = p1.conversation_id ' +
    'JOIN conversations c ON c.id = p1.conversation_id AND c.country_code = ? ' +
    'WHERE p1.user_id = ? AND p2.user_id = ? LIMIT 1',
  ).bind(actor.user.country_code, actor.user.id, userId).first<{ x: number }>();
  const now = Date.now();
  const view = presenceView({
    visibility: target.presence_visibility,
    isContact: contact !== null,
    online: (presence?.online_until ?? 0) > now,
    lastSeenAt: presence?.last_seen_at ?? target.last_seen_at,
  }, userId === actor.user.id);
  return jsonNoStore({ user_id: userId, ...view });
}

async function handlePresenceHeartbeat(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/presence');
  if (!isActor(actor)) return actor.error;
  const now = Date.now();
  await actor.db.batch([
    actor.db.prepare(
      'INSERT INTO user_presence (user_id, country_code, online_until, last_seen_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET ' +
      'country_code = excluded.country_code, online_until = excluded.online_until, ' +
      'last_seen_at = excluded.last_seen_at, updated_at = excluded.updated_at',
    ).bind(actor.user.id, actor.user.country_code, now + 60_000, now, now),
    actor.db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?')
      .bind(now, actor.user.id),
  ]);
  return jsonNoStore({ online: true, online_until: now + 60_000 });
}

async function messageConversation(
  actor: Actor, messageId: string,
): Promise<{ conversation_id: string } | null> {
  return actor.db.prepare(
    'SELECT m.conversation_id FROM messages m ' +
    'JOIN conversation_participants p ON p.conversation_id = m.conversation_id ' +
    'AND p.user_id = ? AND p.left_at IS NULL ' +
    'WHERE m.id = ? AND m.country_code = ?',
  ).bind(actor.user.id, messageId, actor.user.country_code)
    .first<{ conversation_id: string }>();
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
    await actor.db.prepare(
      'INSERT OR IGNORE INTO message_hidden (message_id, user_id, country_code, created_at) ' +
      'VALUES (?, ?, ?, ?)',
    ).bind(messageId, actor.user.id, actor.user.country_code, Date.now()).run();
    return jsonNoStore({ deleted_for_me: true, message_id: messageId });
  }
  if (action === 'star') {
    const body = await readBody(request) ?? {};
    const existing = await actor.db.prepare(
      'SELECT 1 AS x FROM message_stars WHERE message_id = ? AND user_id = ?',
    ).bind(messageId, actor.user.id).first<{ x: number }>();
    const starred = typeof body.starred === 'boolean' ? body.starred : existing === null;
    if (starred) {
      await actor.db.prepare(
        'INSERT OR IGNORE INTO message_stars (message_id, user_id, country_code, created_at) ' +
        'VALUES (?, ?, ?, ?)',
      ).bind(messageId, actor.user.id, actor.user.country_code, Date.now()).run();
    } else {
      await actor.db.prepare(
        'DELETE FROM message_stars WHERE message_id = ? AND user_id = ?',
      ).bind(messageId, actor.user.id).run();
    }
    return jsonNoStore({ message_id: messageId, starred });
  }
  if (action === 'pin') {
    // Message pin (group B client togglePinned): per-conversation,
    // shared by participants, cap 5 newest-first. Participant + country
    // already enforced by messageConversation above; a foreign-country
    // or non-participant message is an indistinguishable 404.
    const body = await readBody(request) ?? {};
    const existing = await actor.db.prepare(
      'SELECT 1 AS x FROM message_pins WHERE message_id = ? AND conversation_id = ?',
    ).bind(messageId, conversationId).first<{ x: number }>();
    const pinned = typeof body.pinned === 'boolean' ? body.pinned : existing === null;
    if (pinned && existing === null) {
      const msg = await actor.db.prepare(
        'SELECT deleted_for_all_at FROM messages WHERE id = ? AND country_code = ?',
      ).bind(messageId, actor.user.country_code)
        .first<{ deleted_for_all_at: number | null }>();
      if (!msg || msg.deleted_for_all_at !== null) return notFound('message');
      // Atomic cap: insert only while under 5 pins in this conversation.
      const inserted = await actor.db.prepare(
        'INSERT OR IGNORE INTO message_pins ' +
        '(message_id, conversation_id, country_code, pinned_by, created_at) ' +
        'SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM message_pins ' +
        'WHERE conversation_id = ? AND country_code = ?) < 5',
      ).bind(messageId, conversationId, actor.user.country_code,
        actor.user.id, Date.now(), conversationId, actor.user.country_code).run();
      if ((inserted.meta?.changes ?? 0) === 0) {
        return errorJson(409, 'pin_limit', 'pin_limit');
      }
    } else if (!pinned) {
      await actor.db.prepare(
        'DELETE FROM message_pins WHERE message_id = ? AND conversation_id = ? ' +
        'AND country_code = ?',
      ).bind(messageId, conversationId, actor.user.country_code).run();
    }
    const ids = await pinnedMessageIds(actor, conversationId);
    return jsonNoStore({
      message_id: messageId, conversation_id: conversationId, pinned,
      pinned_message_ids: ids,
    });
  }
  if (action === 'report') {
    const body = await readBody(request) ?? {};
    const reason = typeof body.reason === 'string' ? body.reason : 'other';
    if (!['spam', 'scam', 'prohibited_item', 'wrong_category', 'offensive', 'duplicate', 'other'].includes(reason)) {
      return errorJson(400, 'reason_invalid', 'reason_invalid');
    }
    const msg = await actor.db.prepare(
      'SELECT sender_id FROM messages WHERE id = ?',
    ).bind(messageId).first<{ sender_id: string }>();
    if (msg?.sender_id === actor.user.id) {
      return errorJson(400, 'cannot_report_own_message', 'cannot_report_own_message');
    }
    await actor.db.prepare(
      'INSERT INTO reports (id, country_code, reporter_id, target_type, target_id, ' +
      'reason, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(reporter_id, target_type, target_id) DO UPDATE SET ' +
      'reason = excluded.reason, details = excluded.details',
    ).bind(
      crypto.randomUUID(), actor.user.country_code, actor.user.id, 'message',
      messageId, reason,
      typeof body.details === 'string' ? body.details.slice(0, 1000) : '',
      Date.now(),
    ).run();
    return jsonNoStore({ reported: true, message_id: messageId });
  }
  if (action === 'react') {
    const body = await readBody(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    return chatOp(env, actor, conversationId, {
      op: 'react', message_id: messageId, emoji: body.emoji ?? null,
    });
  }
  if (method === 'PATCH') {
    const body = await readBody(request);
    if (!body || typeof (body.text ?? body.body) !== 'string') {
      return errorJson(400, 'text_required', 'text_required');
    }
    return chatOp(env, actor, conversationId, {
      op: 'edit', message_id: messageId, text: body.text ?? body.body,
    });
  }
  if (method === 'DELETE') {
    return chatOp(env, actor, conversationId, {
      op: 'delete_for_all', message_id: messageId,
    });
  }
  return methodNotAllowed(['PATCH', 'DELETE', 'POST']);
}

async function pinnedMessageIds(
  actor: Actor, conversationId: string,
): Promise<string[]> {
  const { results } = await actor.db.prepare(
    'SELECT p.message_id AS message_id FROM message_pins p ' +
    'JOIN messages m ON m.id = p.message_id AND m.country_code = p.country_code ' +
    'WHERE p.conversation_id = ? AND p.country_code = ? ' +
    'AND m.deleted_for_all_at IS NULL ORDER BY p.created_at DESC, p.message_id DESC LIMIT 5',
  ).bind(conversationId, actor.user.country_code)
    .all<{ message_id: string }>();
  return results.map((r) => r.message_id);
}

async function handlePinnedMessages(
  request: Request, env: Env, conversationId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/conversations');
  if (!isActor(actor)) return actor.error;
  const mine = await myParticipant(actor, conversationId);
  if (!mine) return notFound('conversation');
  const { results } = await actor.db.prepare(
    'SELECT m.* FROM message_pins p JOIN messages m ON m.id = p.message_id ' +
    'WHERE p.conversation_id = ? AND p.country_code = ? AND m.country_code = ? ' +
    'AND m.deleted_for_all_at IS NULL ' +
    'AND NOT EXISTS (SELECT 1 FROM message_hidden h ' +
    'WHERE h.message_id = m.id AND h.user_id = ?) ' +
    'ORDER BY p.created_at DESC, p.message_id DESC LIMIT 5',
  ).bind(conversationId, actor.user.country_code, actor.user.country_code,
    actor.user.id).all<MessageRow>();
  return jsonNoStore({
    conversation_id: conversationId,
    pinned_message_ids: results.map((r) => r.id),
    messages: results.map((r) => messageView(r)),
  });
}

async function handleStarred(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/starred');
  if (!isActor(actor)) return actor.error;
  const { results } = await actor.db.prepare(
    'SELECT m.* FROM message_stars s JOIN messages m ON m.id = s.message_id ' +
    'WHERE s.user_id = ? AND s.country_code = ? AND m.country_code = ? ' +
    'AND m.deleted_for_all_at IS NULL ORDER BY s.created_at DESC LIMIT 100',
  ).bind(actor.user.id, actor.user.country_code, actor.user.country_code)
    .all<MessageRow>();
  return jsonNoStore({ messages: results.map((r) => messageView(r)) });
}

async function handleBlocks(
  request: Request, env: Env, method: string, targetId: string,
  action: string | null,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/blocks');
  if (!isActor(actor)) return actor.error;
  if (targetId === actor.user.id) {
    return errorJson(400, 'cannot_block_self', 'cannot_block_self');
  }
  const target = await actor.db.prepare(
    'SELECT id FROM users WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(targetId, actor.user.country_code).first<{ id: string }>();
  if (!target) return notFound('user');
  if (action === 'status') {
    const row = await actor.db.prepare(
      'SELECT blocker_id FROM blocks WHERE country_code = ? AND ' +
      '((blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?))',
    ).bind(
      actor.user.country_code, actor.user.id, targetId, targetId, actor.user.id,
    ).all<{ blocker_id: string }>();
    return jsonNoStore({
      user_id: targetId,
      blocked_by_me: row.results.some((r) => r.blocker_id === actor.user.id),
      blocked_me: row.results.some((r) => r.blocker_id === targetId),
    });
  }
  if (method === 'POST') {
    const body = await readBody(request) ?? {};
    await actor.db.prepare(
      'INSERT INTO blocks (blocker_id, blocked_id, country_code, reason, created_at) ' +
      'VALUES (?, ?, ?, ?, ?) ON CONFLICT(blocker_id, blocked_id) DO UPDATE SET ' +
      'reason = excluded.reason',
    ).bind(
      actor.user.id, targetId, actor.user.country_code,
      typeof body.reason === 'string' ? body.reason.slice(0, 200) : null,
      Date.now(),
    ).run();
    return jsonNoStore({ blocked: true, user_id: targetId });
  }
  await actor.db.prepare(
    'DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ? AND country_code = ?',
  ).bind(actor.user.id, targetId, actor.user.country_code).run();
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
    const sendBody = {
      ...body, kind: 'location',
      client_msg_id: body.client_msg_id ?? body.client_message_id,
    };
    const parsed = validateSend(sendBody);
    if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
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
    const { results } = await actor.db.prepare(
      'SELECT s.* FROM location_shares s ' +
      'JOIN conversation_participants p ON p.conversation_id = s.conversation_id ' +
      'AND p.user_id = ? WHERE s.country_code = ? AND s.stopped_at IS NULL ' +
      'AND s.expires_at > ? ORDER BY s.created_at DESC LIMIT 50',
    ).bind(actor.user.id, country, Date.now()).all<Record<string, unknown>>();
    return jsonNoStore({ shares: results });
  }
  if (!shareId) return methodNotAllowed(['GET', 'POST', 'PATCH']);
  const share = await actor.db.prepare(
    'SELECT s.*, p.user_id AS participant FROM location_shares s ' +
    'LEFT JOIN conversation_participants p ON p.conversation_id = s.conversation_id ' +
    'AND p.user_id = ? WHERE s.id = ? AND s.country_code = ?',
  ).bind(actor.user.id, shareId, country)
    .first<Record<string, unknown> & { conversation_id: string; participant: string | null }>();
  if (!share || !share.participant) return notFound('location_share');
  if (method === 'GET') return jsonNoStore({ share });
  const body = await readBody(request) ?? {};
  return chatOp(env, actor, share.conversation_id, {
    op: 'update_location_share', share_id: shareId,
    ...(typeof body.lat === 'number' ? { lat: body.lat } : {}),
    ...(typeof body.lng === 'number' ? { lng: body.lng } : {}),
    ...(action === 'stop' ? { stop: true } : {}),
  });
}

async function handleAgreementSummary(
  request: Request, env: Env, url: URL, method: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/chat/agreement-summary');
  if (!isActor(actor)) return actor.error;
  const body = method === 'POST' ? (await readBody(request) ?? {}) : {};
  const conversationId = String(
    body.conversation_id ?? url.searchParams.get('conversation_id') ?? '',
  );
  if (!conversationId) return errorJson(400, 'conversation_required', 'conversation_required');
  const mine = await myParticipant(actor, conversationId);
  if (!mine) return notFound('conversation');
  if (method === 'POST') {
    await actor.db.prepare(
      'INSERT INTO audit_log (id, country_code, actor_id, actor_kind, action, ' +
      'target_type, target_id, details_json, created_at) ' +
      "VALUES (?, ?, ?, 'user', 'agreement_confirm', 'conversation', ?, '{}', ?)",
    ).bind(crypto.randomUUID(), actor.user.country_code, actor.user.id, conversationId, Date.now()).run();
  }
  const { results } = await actor.db.prepare(
    'SELECT body, sender_id, seq FROM messages WHERE conversation_id = ? ' +
    "AND country_code = ? AND kind = 'text' AND deleted_for_all_at IS NULL " +
    'ORDER BY seq DESC LIMIT 100',
  ).bind(conversationId, actor.user.country_code)
    .all<{ body: string; sender_id: string; seq: number }>();
  const chronological = [...results].reverse();
  let price: number | null = null;
  let place: string | null = null;
  let timeHint: string | null = null;
  for (const m of chronological) {
    const priceMatch = /(\d[\d,]{2,})/.exec(m.body.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)));
    if (priceMatch?.[1]) price = Number(priceMatch[1].replaceAll(',', ''));
    if (/(مترو|مول|كوبري|محطه|محطة|ميدان|جامع|مسجد|كنيسه|موقف|station|mall)/.test(normalizeArabic(m.body))) {
      place = m.body.slice(0, 120);
    }
    if (/(بكره|بكرة|النهارده|النهاردة|اليوم|غدا|غدًا|الساعه|الساعة|\d{1,2}\s*:\s*\d{2})/.test(m.body)) {
      timeHint = m.body.slice(0, 120);
    }
  }
  const { results: confirms } = await actor.db.prepare(
    "SELECT DISTINCT actor_id FROM audit_log WHERE action = 'agreement_confirm' " +
    'AND target_id = ? AND country_code = ?',
  ).bind(conversationId, actor.user.country_code).all<{ actor_id: string }>();
  return jsonNoStore({
    conversation_id: conversationId,
    last_price_mentioned: price,
    place_hints: place ? [place] : [],
    time_hints: timeHint ? [timeHint] : [],
    basis: 'extracted_from_your_messages',
    is_contract: false,
    confirmed_by: confirms.map((c) => c.actor_id),
    confirmed_by_me: confirms.some((c) => c.actor_id === actor.user.id),
  });
}

async function handleInboxIntents(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/inbox/intents');
  if (!isActor(actor)) return actor.error;
  const { results } = await actor.db.prepare(
    'SELECT c.id AS conversation_id, c.listing_id, c.last_message_at, ' +
    'o.user_id AS other_id, ' +
    '(SELECT body FROM messages m WHERE m.conversation_id = c.id ' +
    ' AND m.sender_id <> ? AND m.kind = \'text\' ORDER BY m.seq DESC LIMIT 1) AS last_incoming, ' +
    '(c.last_seq - p.last_read_seq) AS unread_count ' +
    'FROM conversations c ' +
    'JOIN conversation_participants p ON p.conversation_id = c.id AND p.user_id = ? ' +
    'LEFT JOIN conversation_participants o ON o.conversation_id = c.id AND o.user_id <> ? ' +
    'WHERE c.country_code = ? ORDER BY c.last_message_at DESC LIMIT 100',
  ).bind(actor.user.id, actor.user.id, actor.user.id, actor.user.country_code)
    .all<Record<string, unknown>>();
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
  const items = results.map((r) => ({
    conversation_id: r.conversation_id,
    listing_id: r.listing_id,
    other_user_id: r.other_id,
    intent: classify(String(r.last_incoming ?? '')),
    last_incoming: r.last_incoming,
    unread_count: Math.max(0, Number(r.unread_count ?? 0)),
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
  const db = dbForCountry(env, resolved.country);
  if (!db) return { error: dbNotConfigured() };
  const auction = await db.prepare(
    'SELECT * FROM auctions WHERE listing_id = ? AND country_code = ?',
  ).bind(listingId, resolved.country).first<AuctionRow>();
  if (!auction) return { error: notFound('auction') };
  return { auction: await sweepAuction(db, auction, Date.now()), db, country: resolved.country };
}

async function handleAuctionsActive(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const db = dbForCountry(env, resolved.country);
  if (!db) return dbNotConfigured();
  const now = Date.now();
  const limit = Math.min(100, Math.max(1, intParam(url.searchParams.get('limit'), 50)));
  const { results } = await db.prepare(
    'SELECT a.*, l.title AS listing_title, l.slug AS listing_slug ' +
    'FROM auctions a JOIN listings l ON l.id = a.listing_id ' +
    'AND l.country_code = a.country_code ' +
    "WHERE a.country_code = ? AND a.status IN ('live', 'scheduled') " +
    'AND a.ends_at > ? AND l.deleted_at IS NULL ' +
    'ORDER BY a.ends_at ASC LIMIT ?',
  ).bind(resolved.country, now, limit)
    .all<AuctionRow & { listing_title: string; listing_slug: string | null }>();
  return json({
    country_code: resolved.country,
    auctions: results.map((r) => ({
      ...auctionView(r, now),
      listing_title: r.listing_title,
      listing_slug: r.listing_slug,
    })),
  }, 200, {
    'cache-control': resolved.explicit
      ? 'public, max-age=15, stale-while-revalidate=60' : 'private, max-age=15',
    'x-country-code': resolved.country,
  });
}

async function handleAuctionRead(
  request: Request, env: Env, url: URL, listingId: string, what: string,
): Promise<Response> {
  const found = await publicAuction(request, env, url, listingId);
  if ('error' in found) return found.error;
  const { auction, db, country } = found;
  const now = Date.now();
  if (what === 'state') {
    return jsonNoStore({ auction: auctionView(auction, now) });
  }
  if (what === 'bids') {
    const { results } = await db.prepare(
      'SELECT id, bidder_id, seq, amount_minor, kind, created_at FROM bids ' +
      'WHERE auction_id = ? AND country_code = ? ORDER BY seq DESC LIMIT 100',
    ).bind(auction.id, country).all<Record<string, unknown>>();
    return jsonNoStore({
      listing_id: listingId, country_code: country,
      auction: auctionView(auction, now), bids: results,
    });
  }
  // room
  const afterSeq = intParam(url.searchParams.get('after_seq'), 0);
  const { results: messages } = await db.prepare(
    'SELECT id, seq, sender_id, client_msg_id, body, created_at ' +
    'FROM auction_room_messages WHERE auction_id = ? AND country_code = ? ' +
    'AND seq > ? ORDER BY seq ASC LIMIT 100',
  ).bind(auction.id, country, afterSeq).all<Record<string, unknown>>();
  const presence = await db.prepare(
    'SELECT COUNT(*) AS n FROM auction_room_presence ' +
    'WHERE auction_id = ? AND country_code = ? AND last_seen_at > ?',
  ).bind(auction.id, country, now - 30_000).first<{ n: number }>();
  return jsonNoStore({
    listing_id: listingId, country_code: country,
    auction: auctionView(auction, now),
    messages, online_count: presence?.n ?? 0,
  });
}

async function handleCreateAuction(
  request: Request, env: Env, listingId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'bids', '/api/auctions');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const listing = await actor.db.prepare(
    'SELECT id, seller_id, currency_code, status, expires_at FROM listings ' +
    'WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(listingId, actor.user.country_code)
    .first<{ id: string; seller_id: string; currency_code: string; status: string; expires_at: number | null }>();
  if (!listing) return notFound('listing');
  if (listing.seller_id !== actor.user.id) {
    return errorJson(403, 'not_listing_seller', 'not_listing_seller');
  }
  // Only a live listing can be auctioned: draft/paused/sold/expired/
  // hidden/rejected (or past expires_at) must not open bidding, or a
  // sold item collects bids and the room outlives the ad.
  if (listing.status !== 'active'
    || (listing.expires_at !== null && listing.expires_at <= Date.now())) {
    return errorJson(409, 'listing_not_active', 'listing_not_active');
  }
  const existing = await actor.db.prepare(
    'SELECT * FROM auctions WHERE listing_id = ? AND country_code = ?',
  ).bind(listingId, actor.user.country_code).first<AuctionRow>();
  if (existing) {
    return errorJson(409, 'auction_exists', 'auction_exists', {
      auction: auctionView(existing, Date.now()),
    });
  }
  const start = body.start_price_minor;
  const increment = body.min_increment_minor ?? 100;
  const buyNowPrice = body.buy_now_price_minor ?? null;
  const reserve = body.reserve_price_minor ?? null;
  const now = Date.now();
  const startsAt = typeof body.starts_at === 'number' ? body.starts_at : now;
  const endsAt = typeof body.ends_at === 'number' ? body.ends_at : now + 3 * 86400_000;
  // Bounded schedule: integer ms, start within [now-5m, now+30d],
  // duration at most 30d. Unbounded ends_at (year 9999 / float /
  // NaN-adjacent values) would pin a room + DO state forever.
  const MAX_AUCTION_MS = 30 * 86400_000;
  const scheduleOk = Number.isSafeInteger(startsAt) && Number.isSafeInteger(endsAt)
    && startsAt >= now - 5 * 60_000 && startsAt <= now + MAX_AUCTION_MS
    && endsAt - startsAt <= MAX_AUCTION_MS;
  const moneyOk = (v: unknown, allowZero: boolean): boolean =>
    typeof v === 'number' && Number.isSafeInteger(v) && (allowZero ? v >= 0 : v > 0);
  if (!moneyOk(start, true) || !moneyOk(increment, false)
    || (buyNowPrice !== null && !moneyOk(buyNowPrice, false))
    || (reserve !== null && !moneyOk(reserve, true))
    || !scheduleOk || !(endsAt > startsAt) || endsAt <= now) {
    return errorJson(400, 'auction_terms_invalid', 'auction_terms_invalid');
  }
  if (buyNowPrice !== null && (buyNowPrice as number) <= (start as number)) {
    return errorJson(400, 'auction_terms_invalid', 'auction_terms_invalid');
  }
  const id = crypto.randomUUID();
  await actor.db.batch([
    actor.db.prepare(
      'INSERT INTO auctions (id, listing_id, country_code, seller_id, ' +
      'start_price_minor, min_increment_minor, buy_now_price_minor, ' +
      'reserve_price_minor, currency_code, status, starts_at, ends_at, ' +
      'created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      id, listingId, actor.user.country_code, actor.user.id, start, increment,
      buyNowPrice, reserve, listing.currency_code,
      startsAt <= now ? 'live' : 'scheduled', startsAt, endsAt, now, now,
    ),
    actor.db.prepare(
      "UPDATE listings SET price_type = 'auction', updated_at = ? WHERE id = ? AND country_code = ?",
    ).bind(now, listingId, actor.user.country_code),
  ]);
  const row = await actor.db.prepare('SELECT * FROM auctions WHERE id = ?')
    .bind(id).first<AuctionRow>();
  return jsonNoStore({ auction: auctionView(row as AuctionRow, now) }, 201);
}

async function handleAuctionAction(
  request: Request, env: Env, listingId: string, action: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'bids', '/api/auctions');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request) ?? {};
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  // Foreign-country auction is a 404 before the DO is ever addressed
  // (the DO name itself carries the account country).
  const auction = await actor.db.prepare(
    'SELECT id FROM auctions WHERE listing_id = ? AND country_code = ?',
  ).bind(listingId, actor.user.country_code).first<{ id: string }>();
  if (!auction) return notFound('auction');
  if (action === 'bid') {
    if (typeof body.amount_minor !== 'number') {
      return errorJson(400, 'amount_invalid', 'amount_invalid');
    }
    return auctionOp(env, actor, listingId, {
      op: 'bid', amount_minor: body.amount_minor,
      client_bid_id: body.client_bid_id ?? body.client_message_id,
    });
  }
  if (action === 'buy-now') {
    return auctionOp(env, actor, listingId, {
      op: 'buy_now', client_bid_id: body.client_bid_id ?? body.client_message_id,
    });
  }
  if (action === 'room/messages') {
    return auctionOp(env, actor, listingId, {
      op: 'room_message',
      client_msg_id: body.client_msg_id ?? body.client_message_id,
      body: body.body ?? body.text,
    });
  }
  if (action === 'room/presence') {
    return auctionOp(env, actor, listingId, { op: 'room_presence' });
  }
  return auctionOp(env, actor, listingId, {
    op: 'room_live', live: body.live !== false,
  });
}

// --- Voice / calls ---------------------------------------------------------------
async function handleIceServers(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/voice/ice-servers');
  if (!isActor(actor)) return actor.error;
  const parsed = parseIceServers(env.TURN_ICE_SERVERS_JSON);
  return jsonNoStore({
    iceServers: parsed.iceServers,
    turn_configured: parsed.turn_configured,
    // Honest limit: without TURN, calls on strict-NAT networks may fail
    // to connect media even though signaling works.
    note: parsed.turn_configured ? null : 'stun_only_turn_unproven',
  });
}

async function startCallForTarget(
  env: Env, actor: Actor, body: Record<string, unknown>,
): Promise<Response> {
  const guard = countrySwitchError(actor, body.country_code);
  if (guard) return guard;
  const clientCallId = validateClientMsgId(body.client_call_id);
  if (!clientCallId) {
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
  const body = await readBody(request) ?? {};
  const listing = await actor.db.prepare(
    'SELECT id, seller_id, status, contact_hidden, show_phone FROM listings ' +
    'WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(listingId, actor.user.country_code)
    .first<{
      id: string; seller_id: string; status: string;
      contact_hidden: number; show_phone: number;
    }>();
  if (!listing || listing.status !== 'active') return notFound('listing');
  if (listing.seller_id === actor.user.id) {
    return errorJson(400, 'cannot_call_self', 'cannot_call_self');
  }
  if (listing.contact_hidden === 1 || listing.show_phone === 0) {
    return errorJson(403, 'seller_contact_hidden', 'seller_contact_hidden');
  }
  const blocked = await actor.db.prepare(
    'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
    '((blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?))',
  ).bind(
    actor.user.country_code, actor.user.id, listing.seller_id,
    listing.seller_id, actor.user.id,
  ).first<{ x: number }>();
  if (blocked) return errorJson(403, 'messaging_unavailable', 'messaging_unavailable');
  // In-app WebRTC call: no phone number is ever revealed (masked by
  // construction), replacing the legacy telephony stub.
  const response = await startCallForTarget(env, actor, {
    ...body, listing_id: listingId, receiver_id: listing.seller_id,
  });
  if (response.status >= 400) return response;
  const payload = await response.json() as Record<string, unknown>;
  return jsonNoStore({ ...payload, masked: true, phone_revealed: false }, response.status);
}

async function loadMyCall(
  actor: Actor, callId: string,
): Promise<CallRow | null> {
  const call = await actor.db.prepare(
    'SELECT * FROM calls WHERE id = ? AND country_code = ? ' +
    'AND (caller_id = ? OR callee_id = ?)',
  ).bind(callId, actor.user.country_code, actor.user.id, actor.user.id)
    .first<CallRow>();
  if (!call) return null;
  return sweepCall(actor.db, call, Date.now());
}

async function handleVoice(
  request: Request, env: Env, url: URL, method: string,
  callId: string | null, action: string | null,
): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/voice/calls');
  if (!isActor(actor)) return actor.error;
  if (callId === null && method === 'GET') {
    const { results } = await actor.db.prepare(
      'SELECT * FROM calls WHERE country_code = ? AND (caller_id = ? OR callee_id = ?) ' +
      'ORDER BY created_at DESC LIMIT 100',
    ).bind(actor.user.country_code, actor.user.id, actor.user.id).all<CallRow>();
    const now = Date.now();
    const swept: CallRow[] = [];
    for (const call of results) swept.push(await sweepCall(actor.db, call, now));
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
  const call = await loadMyCall(actor, callId);
  if (!call) return notFound('call');
  if (action === null && method === 'GET') {
    return jsonNoStore({ call: callView(call, actor.user.id) });
  }
  if (action === 'signals' && method === 'GET') {
    const afterSeq = intParam(url.searchParams.get('after_seq'), 0);
    const { results } = await actor.db.prepare(
      'SELECT seq, from_user_id, type, payload_json, created_at FROM call_signals ' +
      'WHERE call_id = ? AND country_code = ? AND seq > ? ORDER BY seq ASC LIMIT 200',
    ).bind(callId, actor.user.country_code, afterSeq)
      .all<Record<string, unknown>>();
    return jsonNoStore({
      call_id: callId,
      signals: results.map((r) => ({
        seq: r.seq, from_user_id: r.from_user_id, type: r.type,
        payload: JSON.parse(String(r.payload_json ?? '{}')) as unknown,
        created_at: r.created_at,
      })),
    });
  }
  if (method !== 'POST') return methodNotAllowed(['GET', 'POST']);
  const body = await readBody(request) ?? {};
  if (action === 'signal') {
    const parsed = validateSignal(body);
    if ('error' in parsed) return errorJson(400, parsed.error, parsed.error);
    return chatOp(env, actor, call.conversation_id, {
      op: 'call_signal', call_id: callId, signal: body,
    });
  }
  if (action === 'respond' || action === 'end') {
    const act = action === 'end'
      ? (call.state === 'ringing' && call.caller_id === actor.user.id ? 'cancel' : 'end')
      : String(body.action ?? '');
    if (!['accept', 'reject', 'cancel', 'end', 'fail'].includes(act)) {
      return errorJson(400, 'call_action_invalid', 'call_action_invalid');
    }
    return chatOp(env, actor, call.conversation_id, {
      op: 'call_respond', call_id: callId, action: act,
    });
  }
  return notFound('call');
}

// --- WebSocket entry --------------------------------------------------------------
async function handleWsChat(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'message', '/api/ws/chat');
  if (!isActor(actor)) return actor.error;
  const conversationId = url.searchParams.get('conversation_id') ?? '';
  if (!conversationId) {
    return errorJson(400, 'conversation_required', 'conversation_required');
  }
  const mine = await myParticipant(actor, conversationId);
  if (!mine) return notFound('conversation');
  if (!env.CHAT_DO) return errorJson(503, 'chat_not_configured', 'chat_not_configured');
  const stub = env.CHAT_DO.get(
    env.CHAT_DO.idFromName(doName(actor.user.country_code, 'chat', conversationId)),
  );
  return stub.fetch(new Request('https://do/__ws', {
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
  request: Request, env: Env, listingId: string,
): Promise<Response> {
  const actor = await requireActor(request, env, 'bids', '/api/ws/auctions');
  if (!isActor(actor)) return actor.error;
  const auction = await actor.db.prepare(
    'SELECT id FROM auctions WHERE listing_id = ? AND country_code = ?',
  ).bind(listingId, actor.user.country_code).first<{ id: string }>();
  if (!auction) return notFound('auction');
  if (!env.AUCTION_DO) {
    return errorJson(503, 'auction_not_configured', 'auction_not_configured');
  }
  const stub = env.AUCTION_DO.get(
    env.AUCTION_DO.idFromName(doName(actor.user.country_code, 'auction', listingId)),
  );
  return stub.fetch(new Request('https://do/__ws', {
    headers: {
      upgrade: request.headers.get('upgrade') ?? '',
      'x-actor-id': actor.user.id,
      'x-country': actor.user.country_code,
      'x-listing-id': listingId,
      'x-allowed-hosts': allowedHosts(env).join(','),
    },
  }));
}

// --- Dispatcher ---------------------------------------------------------------------
export async function handlePhase4Route(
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
        ? handlePinnedMessages(request, env, rest[1] as string)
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
      const body = await readBody(request) ?? {};
      return chatOp(env, actor, rest[1] as string, rest[2] === 'typing'
        ? { op: 'typing', typing: body.typing !== false }
        : {
          op: 'receipts',
          ...(typeof body.delivered_seq === 'number'
            ? { delivered_seq: body.delivered_seq } : {}),
          ...(typeof body.read_seq === 'number' ? { read_seq: body.read_seq } : {}),
        });
    }
    if (rest.length === 2 && rest[0] === 'messages' && method === 'GET') {
      const actor = await requireActor(request, env, 'message', pathname);
      if (!isActor(actor)) return actor.error;
      const mine = await myParticipant(actor, rest[1] as string);
      if (!mine) return notFound('conversation');
      return chatOp(env, actor, rest[1] as string, {
        op: 'sync',
        after_seq: intParam(url.searchParams.get('after_seq'), 0),
        ...(url.searchParams.get('before_seq')
          ? { before_seq: intParam(url.searchParams.get('before_seq'), 0) } : {}),
        limit: intParam(url.searchParams.get('limit'), 100),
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
      return method === 'GET' ? handleIceServers(request, env) : methodNotAllowed(['GET']);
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

  if (pathname === '/api/ws/chat') {
    return handleWsChat(request, env, url);
  }
  if (parts[0] === 'api' && parts[1] === 'ws' && parts[2] === 'auctions'
    && parts.length === 4) {
    return handleWsAuction(request, env, parts[3] as string);
  }

  return null;
}
