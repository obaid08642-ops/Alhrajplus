// Pure helpers for useChatSocket, kept alias-free so jest can import them.

export const REPLAYABLE_SOCKET_EVENTS = new Set([
    "read", "call_invite", "call_offer", "call_answer", "call_ice", "call_reject", "call_hangup",
]);

export const MAX_QUEUED_SOCKET_EVENTS = 128;

/** A socket frame / outbound event must be a plain object with a string type. */
export function isSocketEvent(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value)
        && typeof value.type === "string" && value.type.length > 0;
}

export function queuedEventKey(event) {
    if (!isSocketEvent(event)) return null;
    if (event.type === "call_ice") return null; // every ICE candidate is distinct
    if (event.type === "read") return `read:${event.convo_id || ""}`;
    return `${event.type}:${event.call_id || ""}:${event.to || ""}`;
}

/**
 * Return the next outbound queue after retaining `event` for replay, or the
 * unchanged queue when the event is malformed / not replayable. Text and
 * media messages are never queued here: they use the idempotent REST path,
 * so a socket replay can never duplicate a chat message.
 */
export function enqueueReplayable(queue, event) {
    const current = Array.isArray(queue) ? queue : [];
    if (!isSocketEvent(event) || !REPLAYABLE_SOCKET_EVENTS.has(event.type)) return current;
    if (serializeSocketEvent(event) === null) return current; // never queue poison
    const key = queuedEventKey(event);
    const retained = key ? current.filter((item) => queuedEventKey(item) !== key) : current;
    return [...retained, event].slice(-MAX_QUEUED_SOCKET_EVENTS);
}

/** JSON string for a valid event, or null instead of throwing. */
export function serializeSocketEvent(event) {
    if (!isSocketEvent(event)) return null;
    try {
        return JSON.stringify(event);
    } catch (_) {
        return null;
    }
}
