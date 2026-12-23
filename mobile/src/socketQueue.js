// Pure outbound-queue policy for useChatSocket. Call signalling replayed
// after a long offline gap resurrects dead calls (stale offer/ICE), so
// queued events expire: call_* after 45s, read receipts after 5min.
export const REPLAYABLE_SOCKET_EVENTS = new Set([
  "read", "call_invite", "call_offer", "call_answer", "call_ice", "call_reject", "call_hangup",
]);
export const SOCKET_QUEUE_TTL_MS = { call: 45000, read: 300000 };
export function queuedEventKey(event) {
  if (event?.type === "call_ice") return null;
  if (event?.type === "read") return `read:${event.convo_id || ""}`;
  return `${event?.type || "event"}:${event?.call_id || ""}:${event?.to || ""}`;
}
export function enqueueSocketEvent(queue, obj, now = Date.now()) {
  if (!REPLAYABLE_SOCKET_EVENTS.has(obj?.type)) return queue;
  const key = queuedEventKey(obj);
  const retained = key ? queue.filter((i) => queuedEventKey(i.event) !== key) : queue;
  return [...retained, { event: obj, at: now }].slice(-128);
}
export function drainFreshSocketEvents(queue, now = Date.now()) {
  return queue
    .filter(({ event, at }) => now - at <= (event.type === "read" ? SOCKET_QUEUE_TTL_MS.read : SOCKET_QUEUE_TTL_MS.call))
    .map(({ event }) => event);
}
