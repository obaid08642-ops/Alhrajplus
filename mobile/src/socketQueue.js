// Pure outbound-queue policy for useChatSocket. Call signalling replayed
// after a long offline gap resurrects dead calls (stale offer/ICE), so
// queued events expire: call_* after 45s, read receipts after 5min.
export const REPLAYABLE_SOCKET_EVENTS = new Set([
  "read", "call_invite", "call_offer", "call_answer", "call_ice", "call_reject", "call_hangup",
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
