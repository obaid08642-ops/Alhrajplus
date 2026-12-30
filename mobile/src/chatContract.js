// S11 chat contract: the ONE translation layer between the Workers chat
// API shapes and what the web/mobile chat UI renders. Before this module
// both clients spoke the legacy FastAPI vocabulary (invented
// `userA_userB` conversation ids, `other{}`/`unread`/`last_ts` list
// fields, `{type:"read"}` socket frames, `{lat,lng,duration_minutes}`
// live-location bodies) while Workers speaks `cv_…` ids,
// `{other_user_id, other_name, last_message:{kind,text}, unread_count}`,
// `{op:"receipts", read_seq}` and `{share_id, message}` — so opening a
// thread 404'd, the inbox rendered blank, and ticks never advanced.
// Every shape decision lives here, unit-tested, mirrored byte-for-byte
// in mobile/src/chatContract.js.

export const CHAT_TEXT_MAX = 4000; // == workers TEXT_MAX (chat.mjs)
export const LIVE_LOCATION_MINUTES = 15;

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v, max = 500) => (typeof v === "string" ? v.slice(0, max) : "");
const idOf = (v) => {
  const s = typeof v === "number" && Number.isFinite(v) ? String(v) : str(v, 128);
  return /^[A-Za-z0-9_-]{1,128}$/.test(s) ? s : null;
};
const seqOf = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
const tsIso = (v) => {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof v === "string" && v) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
};

/** Workers conversation-list row -> UI row (name/text/unread always set). */
export function normalizeConversation(raw) {
  if (!isObj(raw)) return null;
  const id = idOf(raw.id) || idOf(raw.conversation_id);
  if (!id) return null;
  const otherRaw = isObj(raw.other) ? raw.other : {};
  const otherId = idOf(raw.other_user_id) || idOf(raw.other_id) || idOf(otherRaw.id);
  const otherName = str(raw.other_name, 200) || str(otherRaw.name, 200);
  const otherAvatar = str(raw.other_avatar_url, 2048)
    || str(raw.other_avatar, 2048) || str(otherRaw.avatar_url, 2048) || null;
  const lm = raw.last_message;
  const lastText = typeof lm === "string" ? lm.slice(0, 500)
    : isObj(lm) ? str(lm.text, 500) : "";
  const lastKind = isObj(lm) && typeof lm.kind === "string" ? lm.kind
    : str(raw.last_message_type, 32) || (lastText ? "text" : "");
  const lastTs = tsIso(raw.last_message_at) || tsIso(raw.last_ts);
  const unread = seqOf(raw.unread_count ?? raw.unread);
  return {
    ...raw,
    id,
    other: otherId ? { id: otherId, name: otherName, avatar_url: otherAvatar } : null,
    other_id: otherId,
    other_name: otherName,
    other_avatar: otherAvatar,
    other_avatar_url: otherAvatar,
    last_message: lastText,
    last_message_type: lastKind,
    last_message_at: lastTs,
    last_ts: lastTs,
    last_seq: seqOf(raw.last_seq),
    unread,
    unread_count: unread,
    pinned: raw.pinned === true,
    archived: raw.archived === true,
    muted: raw.muted === true,
  };
}
export const normalizeConversations = (list) =>
  (Array.isArray(list) ? list : []).map(normalizeConversation).filter(Boolean);

/** POST /chat/conversations body: real cv_ id comes from the server. */
export function openConversationBody({ receiverId, listingId } = {}) {
  const body = {};
  if (idOf(receiverId)) body.receiver_id = idOf(receiverId);
  if (idOf(listingId)) body.listing_id = idOf(listingId);
  return body;
}
export function parseOpenConversation(data) {
  if (!isObj(data)) return null;
  const id = idOf(data.conversation_id) || idOf(data.id);
  if (!id) return null;
  return {
    conversation_id: id,
    other_user_id: idOf(data.other_user_id),
    other_name: str(data.other_name, 200),
    other_avatar_url: str(data.other_avatar_url, 2048) || null,
    listing_id: idOf(data.listing_id),
    listing_title: str(data.listing_title, 500),
  };
}

/** Highest server seq in a message list (receipts watermark). */
export function maxSeq(messages) {
  let max = 0;
  for (const m of Array.isArray(messages) ? messages : []) {
    if (isObj(m)) max = Math.max(max, seqOf(m.seq));
  }
  return max;
}

/** REST receipts body for PUT state / POST receipts. */
export function receiptsBody(seq) {
  const s = seqOf(seq);
  return s > 0 ? { delivered_seq: s, read_seq: s } : null;
}

/**
 * Apply a server `receipts` event to my messages: delivered/read advance
 * by seq watermark, never backwards, never past the watermark.
 */
export function applyReceipts(messages, event, myId) {
  const list = Array.isArray(messages) ? messages : [];
  if (!isObj(event)) return list;
  const delivered = seqOf(event.delivered_seq);
  const read = seqOf(event.read_seq);
  if (!delivered && !read) return list;
  return list.map((m) => {
    if (!isObj(m) || (myId && m.sender_id !== myId)) return m;
    const seq = seqOf(m.seq);
    if (!seq) return m;
    const next = { ...m };
    if (seq <= delivered) next.delivered = true;
    if (read && seq <= read) { next.delivered = true; next.read = true; }
    return next;
  });
}

/**
 * Translate a Workers socket event into the vocabulary the chat UI
 * subscribes to. Returns null for events that pass through unchanged
 * (message, presence, message_deleted, reaction, call_*).
 */
export function translateServerChatEvent(event) {
  if (!isObj(event) || typeof event.type !== "string") return null;
  const convoId = idOf(event.conversation_id) || idOf(event.convo_id);
  if (event.type === "typing" && (event.user_id || event.from)) {
    return {
      type: "typing",
      from: idOf(event.user_id) || idOf(event.from),
      convo_id: convoId,
      is_typing: event.typing === true || event.is_typing === true,
      kind: event.kind === "recording" ? "recording" : "typing",
    };
  }
  if (event.type === "message_edited" && isObj(event.message)) {
    const m = event.message;
    return {
      type: "message_edited",
      convo_id: convoId || idOf(m.conversation_id),
      message_id: idOf(m.id),
      text: str(m.text, CHAT_TEXT_MAX),
      edited_at: tsIso(m.edited_at),
      message: m,
    };
  }
  if (event.type === "receipts") {
    return {
      type: "receipts",
      convo_id: convoId,
      by: idOf(event.user_id),
      delivered_seq: seqOf(event.delivered_seq),
      read_seq: seqOf(event.read_seq),
    };
  }
  if (event.type === "presence" && event.user_id) {
    return {
      type: "presence",
      convo_id: convoId,
      user_id: idOf(event.user_id),
      online: event.online === true,
      last_seen: tsIso(event.last_seen),
    };
  }
  if (event.type === "location_share" && isObj(event.share)) {
    return { type: "location_share", convo_id: convoId, share: event.share };
  }
  return null;
}

/** Outbound read frame -> Workers DO op (null = nothing to send). */
export function receiptsSocketFrame(seq) {
  const body = receiptsBody(seq);
  return body ? { op: "receipts", ...body } : null;
}

/** Live-location POST body the Workers route actually accepts. */
export function liveLocationBody({ receiverId, listingId, lat, lng, clientMsgId } = {}) {
  if (!idOf(receiverId) || !idOf(clientMsgId)) return null;
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) return null;
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) return null;
  const body = {
    receiver_id: idOf(receiverId),
    kind: "location",
    live: true,
    lat, lng,
    duration_ms: LIVE_LOCATION_MINUTES * 60_000,
    client_msg_id: idOf(clientMsgId),
  };
  if (idOf(listingId)) body.listing_id = idOf(listingId);
  return body;
}

/** POST /chat/location-share -> {share_id, message} (legacy {id} tolerated). */
export function parseLiveShareCreated(data) {
  if (!isObj(data)) return null;
  const shareId = idOf(data.share_id) || idOf(data.id);
  if (!shareId) return null;
  const message = isObj(data.message) ? data.message : null;
  const payload = message && isObj(message.payload) ? message.payload : {};
  return {
    share_id: shareId,
    message,
    conversation_id: message ? idOf(message.conversation_id) : null,
    lat: Number.isFinite(payload.lat) ? payload.lat
      : Number.isFinite(data.lat) ? data.lat : null,
    lng: Number.isFinite(payload.lng) ? payload.lng
      : Number.isFinite(data.lng) ? data.lng : null,
    expires_at: tsIso(payload.expires_at) || tsIso(data.expires_at),
  };
}

/** GET /chat/location-share/{id} -> {share:{...}} with computed active. */
export function parseLiveShare(data, now = Date.now()) {
  const share = isObj(data) && isObj(data.share) ? data.share : data;
  if (!isObj(share) || !idOf(share.id)) return null;
  const expiresAt = tsIso(share.expires_at);
  const stopped = share.stopped_at != null;
  return {
    id: idOf(share.id),
    lat: Number.isFinite(share.lat) ? share.lat : null,
    lng: Number.isFinite(share.lng) ? share.lng : null,
    expires_at: expiresAt,
    active: !stopped && !!expiresAt && new Date(expiresAt).getTime() > now,
  };
}

/** Composer guard: text over the server cap is refused before send. */
export function chatTextVerdict(text) {
  const value = typeof text === "string" ? text : "";
  return { ok: value.length <= CHAT_TEXT_MAX, length: value.length, max: CHAT_TEXT_MAX };
}
