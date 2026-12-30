// Pure outbound-queue policy for useChatSocket. Call signalling replayed
// after a long offline gap resurrects dead calls (stale offer/ICE), so
// queued events expire: call_* after 45s, read receipts after 5min.
export const REPLAYABLE_SOCKET_EVENTS = new Set([
  "read", "call_invite", "call_offer", "call_answer", "call_ice", "call_reject", "call_hangup",
  "call_mute", "call_video_toggle", "call_renegotiate", "call_accept",
]);
// Private copy for the policy below: mutating the exported set must
// never make a non-replayable event (e.g. a message body) replayable.
const REPLAYABLE = new Set(REPLAYABLE_SOCKET_EVENTS);
export const SOCKET_QUEUE_TTL_MS = Object.freeze({ call: 45000, read: 300000 });
export const SOCKET_QUEUE_MAX = 128;
const MAX_QUEUE_SCAN = 512;
const MAX_ID_CHARS = 256;
const MAX_FUTURE_SKEW_MS = 60000;

const fieldOf = (obj, key) => {
  try { return obj !== null && typeof obj === "object" ? obj[key] : undefined; }
  catch (_) { return undefined; }
};
const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
// Ids are short strings (or finite numbers from legacy payloads). A
// bool/object/array must never mint a dedupe key via String() coercion
// ("true", "[object Object]") that collides unrelated calls.
const idOf = (value) => {
  if (typeof value === "string") return value.length <= MAX_ID_CHARS ? value : "";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
};
const typeOf = (event) => {
  const type = fieldOf(event, "type");
  return typeof type === "string" && REPLAYABLE.has(type) ? type : null;
};
const nowOf = (now) => (typeof now === "number" && Number.isFinite(now) && now > 0
  ? now : Date.now());
const rowsOf = (queue) => (Array.isArray(queue) ? queue.slice(-MAX_QUEUE_SCAN) : []);

export function isReplayableSocketEvent(event) {
  return isRecord(event) && typeOf(event) !== null;
}

export function queuedEventKey(event) {
  if (!isRecord(event)) return null;
  const type = typeOf(event);
  if (type === null || type === "call_ice") return null;
  // An id-less event has no dedupe identity: keying it "read:" /
  // "call_invite::" made every unrelated id-less event evict the
  // previous one from the queue.
  if (type === "read") {
    const convo = idOf(fieldOf(event, "convo_id"));
    return convo ? `read:${convo}` : null;
  }
  const callId = idOf(fieldOf(event, "call_id"));
  return callId ? `${type}:${callId}:${idOf(fieldOf(event, "to"))}` : null;
}

export function enqueueSocketEvent(queue, obj, now = Date.now()) {
  const base = rowsOf(queue);
  if (!isReplayableSocketEvent(obj)) return Array.isArray(queue) ? queue : base;
  const key = queuedEventKey(obj);
  const retained = key
    ? base.filter((i) => queuedEventKey(fieldOf(i, "event")) !== key)
    : base;
  // Entry frozen; the queue array itself stays mutable because the
  // caller splices it on reconnect (useChatSocket onopen).
  return [...retained, Object.freeze({ event: obj, at: nowOf(now) })]
    .slice(-SOCKET_QUEUE_MAX);
}

export function drainFreshSocketEvents(queue, now = Date.now()) {
  const at = nowOf(now);
  const out = [];
  for (const entry of rowsOf(queue)) {
    const event = fieldOf(entry, "event");
    const queuedAt = fieldOf(entry, "at");
    const type = isRecord(event) ? typeOf(event) : null;
    // Malformed entries (throwing getters, non-replayable type,
    // non-finite/far-future stamp) are dropped, never replayed: a
    // future stamp used to satisfy now-at<=TTL for its whole offset.
    if (type === null || typeof queuedAt !== "number"
        || !Number.isFinite(queuedAt) || queuedAt > at + MAX_FUTURE_SKEW_MS) {
      continue;
    }
    const ttl = type === "read" ? SOCKET_QUEUE_TTL_MS.read : SOCKET_QUEUE_TTL_MS.call;
    if (at - queuedAt <= ttl) out.push(event);
  }
  // A restored/duplicated queue replayed the same keyed event twice
  // (enqueue dedupes, drain did not): last occurrence wins, matching
  // enqueue semantics. Keyless events (ICE, id-less) all replay.
  const seen = new Set();
  const deduped = [];
  for (let i = out.length - 1; i >= 0; i -= 1) {
    const key = queuedEventKey(out[i]);
    if (key !== null) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    deduped.push(out[i]);
  }
  return deduped.reverse().slice(-SOCKET_QUEUE_MAX);
}

// --- Backend call-event translation (mirror of web chatSocketQueue) ---
// Workers emits call_incoming / call_signal / call_state and accepts
// signals over REST; the call UI speaks legacy call_invite /
// call_offer / ... Before this, neither side understood the other.
const SIGNAL_TYPE_MAP = {
  offer: "call_offer", answer: "call_answer", ice: "call_ice",
  hangup: "call_hangup", mute: "call_mute",
  video_toggle: "call_video_toggle", renegotiate: "call_renegotiate",
};
const cleanCallId = (value) => (
  typeof value === "string" && value.length >= 1 && value.length <= 256
    && !/[\s\u0000-\u001f\u007f]/.test(value) ? value : ""
);
export function translateServerCallEvent(event) {
  if (!isRecord(event)) return null;
  if (event.type === "call_incoming") {
    const call = isRecord(event.call) ? event.call : {};
    const callId = cleanCallId(call.id);
    const from = cleanCallId(call.caller_id);
    if (!callId || !from) return null;
    return { type: "call_invite", from, call_id: callId,
      convo_id: cleanCallId(call.conversation_id),
      data: { caller_name: "", video: call.kind === "video" } };
  }
  if (event.type === "call_signal") {
    const mapped = SIGNAL_TYPE_MAP[event.signal_type];
    const callId = cleanCallId(event.call_id);
    const from = cleanCallId(event.from_user_id);
    if (!mapped || !callId || !from) return null;
    const payload = isRecord(event.payload) ? event.payload : {};
    return { type: mapped, from, call_id: callId,
      convo_id: cleanCallId(event.conversation_id),
      data: isRecord(payload.data) ? payload.data : payload };
  }
  if (event.type === "call_state") {
    const call = isRecord(event.call) ? event.call : {};
    const callId = cleanCallId(call.id);
    if (!callId) return null;
    const base = { from: cleanCallId(call.caller_id), call_id: callId,
      convo_id: cleanCallId(call.conversation_id), data: {} };
    if (call.state === "accepted") return { ...base, type: "call_accept" };
    if (call.state === "rejected") return { ...base, type: "call_reject" };
    if (["cancelled", "ended", "failed", "missed"].includes(call.state)) {
      return { ...base, type: "call_hangup" };
    }
    return null;
  }
  return null;
}
export function callSignalRestRequest(event, clientSignalId) {
  if (!isRecord(event)) return null;
  const callId = cleanCallId(event.call_id);
  if (!callId) return null;
  const signalTypes = { call_offer: "offer", call_answer: "answer",
    call_ice: "ice", call_mute: "mute",
    call_video_toggle: "video_toggle",
    call_renegotiate: "renegotiate" };
  if (signalTypes[event.type]) {
    if (!cleanCallId(clientSignalId)) return null;
    const data = isRecord(event.data) ? event.data : {};
    return { method: "post", path: `/voice/calls/${callId}/signal`,
      body: { type: signalTypes[event.type],
        client_signal_id: clientSignalId, payload: { data } } };
  }
  if (event.type === "call_accept") {
    // S12: without this the server kept every answered call in
    // "ringing", swept it to missed at 45s mid-conversation, and
    // the callee could never end it server-side.
    return { method: "post", path: `/voice/calls/${callId}/respond`,
      body: { action: "accept" } };
  }
  if (event.type === "call_reject") {
    return { method: "post", path: `/voice/calls/${callId}/respond`,
      body: { action: "reject" } };
  }
  if (event.type === "call_hangup") {
    return { method: "post", path: `/voice/calls/${callId}/end`, body: {} };
  }
  return null;
}
