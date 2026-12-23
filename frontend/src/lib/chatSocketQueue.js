// Pure helpers for useChatSocket, kept alias-free so jest can import them.
//
// Hardening: field reads are isolated from throwing getters, event
// types/ids/serialized frames are bounded, the retained queue is a
// frozen snapshot (later caller mutation cannot rewrite a queued
// replay), and the replayable-type set cannot be widened by a
// consumer to start queueing chat messages for socket replay.

const REPLAYABLE_TYPES = [
    "read", "call_invite", "call_offer", "call_answer", "call_ice", "call_reject", "call_hangup",
];

export const REPLAYABLE_SOCKET_EVENTS = new Set(REPLAYABLE_TYPES);
// Lock the set: `has` keeps working for every consumer, but no
// consumer can add "message" (or delete a call type) process-wide.
Object.defineProperties(REPLAYABLE_SOCKET_EVENTS, {
    add: { value: function add() { return this; } },
    delete: { value: function remove() { return false; } },
    clear: { value: function clear() {} },
});

export const MAX_QUEUED_SOCKET_EVENTS = 128;
export const MAX_SOCKET_EVENT_BYTES = 262144;
const MAX_EVENT_TYPE_LENGTH = 128;
const MAX_EVENT_ID_LENGTH = 256;
const EVENT_TYPE_PATTERN = /^[A-Za-z0-9_.:-]+$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function safeGet(object, key) {
    try {
        return object === null || object === undefined ? undefined : object[key];
    } catch (_) {
        return undefined;
    }
}

function eventType(value) {
    const type = safeGet(value, "type");
    return typeof type === "string" && type.length > 0
        && type.length <= MAX_EVENT_TYPE_LENGTH
        && EVENT_TYPE_PATTERN.test(type) ? type : null;
}

function idPart(value) {
    if (typeof value === "string") {
        return value.length <= MAX_EVENT_ID_LENGTH && !CONTROL_CHARS.test(value)
            ? value : "";
    }
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    return "";
}

/** A socket frame / outbound event must be a plain object with a string type. */
export function isSocketEvent(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value)
        && eventType(value) !== null;
}

export function queuedEventKey(event) {
    const type = isSocketEvent(event) ? eventType(event) : null;
    if (type === null) return null;
    if (type === "call_ice") return null; // every ICE candidate is distinct
    if (type === "read") return `read:${idPart(safeGet(event, "convo_id"))}`;
    return `${type}:${idPart(safeGet(event, "call_id"))}:${idPart(safeGet(event, "to"))}`;
}

/**
 * Return the next outbound queue after retaining `event` for replay, or the
 * unchanged queue when the event is malformed / not replayable. Text and
 * media messages are never queued here: they use the idempotent REST path,
 * so a socket replay can never duplicate a chat message.
 */
export function enqueueReplayable(queue, event) {
    const current = Array.isArray(queue) ? queue : [];
    const type = isSocketEvent(event) ? eventType(event) : null;
    if (type === null || !REPLAYABLE_SOCKET_EVENTS.has(type)) return current;
    const serialized = serializeSocketEvent(event);
    if (serialized === null) return current; // never queue poison
    // Bound the scan: anything older than the last MAX entries would
    // be sliced away by the cap below anyway.
    const recent = current.length > MAX_QUEUED_SOCKET_EVENTS
        ? current.slice(-MAX_QUEUED_SOCKET_EVENTS) : current;
    const key = queuedEventKey(event);
    const retained = recent.filter((item) => {
        const itemType = isSocketEvent(item) ? eventType(item) : null;
        if (itemType === null || !REPLAYABLE_SOCKET_EVENTS.has(itemType)) return false;
        if (serializeSocketEvent(item) === null) return false;
        return key === null || queuedEventKey(item) !== key;
    });
    // Frozen snapshot: mutating the caller's object after enqueue
    // must not rewrite (or circular-poison) the queued replay.
    const snapshot = Object.freeze(JSON.parse(serialized));
    return [...retained, snapshot].slice(-MAX_QUEUED_SOCKET_EVENTS);
}

/** JSON string for a valid event, or null instead of throwing. */
export function serializeSocketEvent(event) {
    if (!isSocketEvent(event)) return null;
    try {
        const serialized = JSON.stringify(event);
        if (typeof serialized !== "string"
            || serialized.length > MAX_SOCKET_EVENT_BYTES
            || serialized.charAt(0) !== "{") return null;
        return serialized;
    } catch (_) {
        return null;
    }
}
