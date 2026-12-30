// Pure helpers for useChatSocket, kept alias-free so jest can import them.
//
// Hardening: field reads are isolated from throwing getters, event
// types/ids/serialized frames are bounded, the retained queue is a
// frozen snapshot (later caller mutation cannot rewrite a queued
// replay), and the replayable-type set cannot be widened by a
// consumer to start queueing chat messages for socket replay.

const REPLAYABLE_TYPES = [
    "read", "call_invite", "call_offer", "call_answer", "call_ice", "call_reject", "call_hangup",
    "call_mute", "call_video_toggle", "call_renegotiate", "call_accept",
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
const MAX_BIGINT_ID = 10n ** 256n;
const MAX_FREEZE_NODES = 10000;

function safeIsArray(value) {
    try { return Array.isArray(value); } catch (_) { return false; }
}

// Iterative deep freeze: a shallow freeze left nested payloads (ICE
// candidates, call metadata) mutable after enqueue, so a caller could
// still rewrite the queued replay. Bounded so a huge frame cannot
// turn freezing into an unbounded walk.
function deepFreeze(root) {
    const stack = [root];
    const seen = new Set();
    let nodes = 0;
    while (stack.length && nodes < MAX_FREEZE_NODES) {
        const node = stack.pop();
        if (!node || typeof node !== "object" || seen.has(node)) continue;
        seen.add(node);
        nodes += 1;
        try {
            for (const key of Object.keys(node)) stack.push(node[key]);
            Object.freeze(node);
        } catch (_) { /* a frozen snapshot is best-effort per node */ }
    }
    return root;
}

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
        if (value.length > MAX_EVENT_ID_LENGTH || CONTROL_CHARS.test(value)) return "";
        // Escape the key separator and bidi/zero-width/tag marks: a raw
        // ":" made call_id "a:b"+to "c" collide with "a"+"b:c" (one
        // distinct call event silently deduped away), and bidi marks
        // let two different ids render as the same key. Plain ids
        // (the healthy case) pass through byte-identical.
        return value
            .replace(/[%:\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g,
                (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`)
            .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "%FFFD");
    }
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    // BigInt ids used to collapse to "" and dedupe against id-less
    // events; keep them, bounded so String() cannot allocate hugely.
    if (typeof value === "bigint" && value < MAX_BIGINT_ID && value > -MAX_BIGINT_ID) {
        return String(value);
    }
    return "";
}

/** A socket frame / outbound event must be a plain object with a string type. */
export function isSocketEvent(value) {
    // Array.isArray throws on a revoked Proxy; a malformed frame must
    // be rejected, not crash the socket handler.
    return Boolean(value) && typeof value === "object" && !safeIsArray(value)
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
    const current = safeIsArray(queue) ? queue : [];
    const type = isSocketEvent(event) ? eventType(event) : null;
    // Check the private list, not the exported Set: Set.prototype.add
    // .call() bypasses the locked own `add`, so a consumer could
    // widen the exported set to "message" and start queueing chat
    // text for socket replay (duplicate messages on reconnect).
    if (type === null || !REPLAYABLE_TYPES.includes(type)) return current;
    const serialized = serializeSocketEvent(event);
    if (serialized === null) return current; // never queue poison
    // The snapshot that will actually replay must carry the exact
    // type that passed the replayable check above (getter TOCTOU).
    let snapshot;
    try { snapshot = JSON.parse(serialized); } catch (_) { return current; }
    if (!snapshot || snapshot.type !== type) return current;
    // Bound the scan: anything older than the last MAX entries would
    // be sliced away by the cap below anyway.
    let recent;
    try {
        recent = current.length > MAX_QUEUED_SOCKET_EVENTS
            ? current.slice(-MAX_QUEUED_SOCKET_EVENTS) : current;
    } catch (_) {
        recent = [];
    }
    const key = queuedEventKey(event);
    // Indexed, per-item guarded reads: an array with a throwing
    // element getter (or a hostile Proxy) must drop that entry only,
    // and retained entries are re-snapshotted deep-frozen instead of
    // passing the caller's still-mutable objects through.
    const retained = [];
    let recentLength = 0;
    try { recentLength = Math.min(recent.length, MAX_QUEUED_SOCKET_EVENTS); } catch (_) {}
    for (let i = 0; i < recentLength; i += 1) {
        let item;
        try { item = recent[i]; } catch (_) { continue; }
        const itemType = isSocketEvent(item) ? eventType(item) : null;
        if (itemType === null || !REPLAYABLE_TYPES.includes(itemType)) continue;
        const itemSerialized = serializeSocketEvent(item);
        if (itemSerialized === null) continue;
        if (key !== null && queuedEventKey(item) === key) continue;
        try {
            const itemSnapshot = JSON.parse(itemSerialized);
            if (itemSnapshot && itemSnapshot.type === itemType) {
                retained.push(deepFreeze(itemSnapshot));
            }
        } catch (_) {}
    }
    // Deep-frozen snapshot: mutating the caller's object (including
    // nested payloads) after enqueue must not rewrite the replay.
    return [...retained, deepFreeze(snapshot)].slice(-MAX_QUEUED_SOCKET_EVENTS);
}

/** JSON string for a valid event, or null instead of throwing. */
export function serializeSocketEvent(event) {
    if (!event || typeof event !== "object" || safeIsArray(event)) return null;
    const expectedType = eventType(event);
    if (expectedType === null) return null;
    try {
        const serialized = JSON.stringify(event);
        if (typeof serialized !== "string"
            || serialized.length > MAX_SOCKET_EVENT_BYTES
            || serialized.charAt(0) !== "{") return null;
        // The cap is bytes, not UTF-16 code units: a frame of Arabic
        // or emoji text passed the char check at up to ~4x the byte
        // budget the socket layer budgeted for.
        if (/[^\u0000-\u007f]/.test(serialized)
            && typeof TextEncoder !== "undefined"
            && new TextEncoder().encode(serialized).length > MAX_SOCKET_EVENT_BYTES) {
            return null;
        }
        // TOCTOU: a type getter (or toJSON) that answers "read" to
        // the checks and "message" to JSON.stringify must not smuggle
        // a chat message into the replay queue.
        const parsed = JSON.parse(serialized);
        if (!parsed || typeof parsed !== "object" || parsed.type !== expectedType) return null;
        return serialized;
    } catch (_) {
        return null;
    }
}

// --- Backend call-event translation -------------------------------------
// The Workers backend emits call_incoming / call_signal / call_state
// (chat-engine) and accepts signals over REST; the web/mobile call UI
// speaks the legacy call_invite / call_offer / ... vocabulary. Before
// this translation neither side understood the other, so no call ever
// rang or connected through the real backend. Pure + bounded so jest
// can pin the contract.
const SIGNAL_TYPE_MAP = {
    offer: "call_offer", answer: "call_answer", ice: "call_ice",
    hangup: "call_hangup", mute: "call_mute",
    video_toggle: "call_video_toggle", renegotiate: "call_renegotiate",
};
function cleanCallId(value) {
    return typeof value === "string" && value.length >= 1
        && value.length <= 256 && !/[\s\u0000-\u001f\u007f]/.test(value)
        ? value : "";
}
export function translateServerCallEvent(event) {
    if (!event || typeof event !== "object" || Array.isArray(event)) return null;
    if (event.type === "call_incoming") {
        const call = event.call && typeof event.call === "object" ? event.call : {};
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
        const payload = event.payload && typeof event.payload === "object"
            ? event.payload : {};
        return { type: mapped, from, call_id: callId,
            convo_id: cleanCallId(event.conversation_id),
            data: payload.data && typeof payload.data === "object"
                ? payload.data : payload };
    }
    if (event.type === "call_state") {
        const call = event.call && typeof event.call === "object" ? event.call : {};
        const callId = cleanCallId(call.id);
        if (!callId) return null;
        const base = { from: cleanCallId(call.caller_id), call_id: callId,
            convo_id: cleanCallId(call.conversation_id), data: {} };
        if (call.state === "accepted") return { ...base, type: "call_accept" };
        if (call.state === "rejected") return { ...base, type: "call_reject" };
        if (["cancelled", "ended", "failed", "missed"].includes(call.state)) {
            return { ...base, type: "call_hangup" };
        }
        return null; // accepted/ringing need no legacy event
    }
    return null;
}
// Legacy outbound call event -> REST descriptor for the Workers API,
// or null when it must not leave the client (call_invite: the call is
// created by POST /voice/calls before the UI opens, which is also
// what rings the callee's closed devices via push).
export function callSignalRestRequest(event, clientSignalId) {
    if (!event || typeof event !== "object" || Array.isArray(event)) return null;
    const callId = cleanCallId(event.call_id);
    if (!callId) return null;
    const signalTypes = { call_offer: "offer", call_answer: "answer",
        call_ice: "ice", call_mute: "mute",
        call_video_toggle: "video_toggle",
        call_renegotiate: "renegotiate" };
    if (signalTypes[event.type]) {
        if (!cleanCallId(clientSignalId)) return null;
        const data = event.data && typeof event.data === "object"
            ? event.data : {};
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
