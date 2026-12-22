// Group B phase 4 client state (web + mobile identical pure logic).
// Covers: message delivery states, dedupe merge, reply quote, typing
// expiry, pinned messages, upload preview lifecycle, video-call
// state machine, honest TURN status, and country isolation guard.
// No I/O here: screens own sockets/storage and feed events in.

export const SUPPORTED_COUNTRIES = ["SA", "AE", "KW", "QA", "BH", "OM", "EG"];
export const MAX_PINNED_MESSAGES = 5;
export const TYPING_TTL_MS = 4000;

export function normalizeCountry(code) {
    if (typeof code !== "string") return null;
    const cc = code.trim().toUpperCase();
    return SUPPORTED_COUNTRIES.includes(cc) ? cc : null;
}

/** Country isolation: an event/message for another country is dropped,
 *  never rendered. Missing country on either side = drop (fail closed)
 *  unless the caller explicitly marks legacy payloads. */
export function belongsToCountry(item, selectedCountry, { allowLegacy = false } = {}) {
    const selected = normalizeCountry(selectedCountry);
    if (!selected || !item || typeof item !== "object") return false;
    const itemCountry = normalizeCountry(item.country_code ?? item.countryCode);
    if (!itemCountry) return allowLegacy === true;
    return itemCountry === selected;
}

export function filterByCountry(items, selectedCountry, opts) {
    if (!Array.isArray(items)) return [];
    return items.filter((i) => belongsToCountry(i, selectedCountry, opts));
}

// --- Message states -------------------------------------------------
// queued -> sending -> sent -> delivered -> seen ; sending -> failed
// -> queued (manual retry). Terminal seen never regresses.
const STATE_RANK = { queued: 0, sending: 1, failed: 1, sent: 2, delivered: 3, seen: 4 };

export function deriveMessageState(m, myId) {
    if (!m || typeof m !== "object") return "queued";
    if (m.failed) return "failed";
    if (m.pending || m.queued) return m.sending ? "sending" : "queued";
    if (m.read_at || m.seen_at || m.read === true) return "seen";
    if (m.delivered_at || m.delivered === true) return "delivered";
    return "sent";
}

export function advanceState(current, next) {
    const a = STATE_RANK[current] ?? 0;
    const b = STATE_RANK[next] ?? 0;
    if (current === "failed" && next === "queued") return "queued";
    return b >= a ? next : current;
}

/** Merge server + local copies deduping by id OR client_message_id.
 *  Server copy wins for fields, local pending flags clear on match,
 *  state never regresses. Order: server seq, then created_at. */
export function mergeMessages(local, server) {
    const byKey = new Map();
    const keyOf = (m) => m?.client_message_id || m?.client_msg_id || m?.id || null;
    for (const m of Array.isArray(local) ? local : []) {
        const k = keyOf(m);
        if (k) byKey.set(String(k), { ...m });
        if (m?.id && m?.client_message_id) byKey.set(String(m.id), byKey.get(String(k)));
    }
    for (const m of Array.isArray(server) ? server : []) {
        const k = keyOf(m);
        if (!k) continue;
        const prev = byKey.get(String(k))
            || (m.id ? byKey.get(String(m.id)) : null);
        const merged = { ...(prev || {}), ...m, pending: false, queued: false, failed: false };
        if (prev) {
            merged.state = advanceState(
                deriveMessageState(prev), deriveMessageState(m));
        }
        if (prev) for (const [key, val] of byKey) if (val === prev) byKey.delete(key);
        byKey.set(String(k), merged);
        if (m.id) byKey.set(String(m.id), merged);
        if (m.client_message_id) byKey.set(String(m.client_message_id), merged);
    }
    const unique = [...new Set(byKey.values())];
    return unique.sort((a, b) => {
        const sa = Number.isFinite(a.seq) ? a.seq : Number.MAX_SAFE_INTEGER;
        const sb = Number.isFinite(b.seq) ? b.seq : Number.MAX_SAFE_INTEGER;
        if (sa !== sb) return sa - sb;
        return String(a.created_at || a.ts || "").localeCompare(
            String(b.created_at || b.ts || ""));
    });
}

/** Reply quote snapshot stored on the outgoing message. */
export function replyQuote(message) {
    if (!message || typeof message !== "object" || !message.id) return null;
    const text = typeof message.text === "string" ? message.text.slice(0, 200) : null;
    const kind = message.image ? "image" : message.voice ? "voice"
        : message.location ? "location" : "text";
    return { reply_to: String(message.id), quote_text: text, quote_kind: kind,
        quote_sender_id: message.sender_id ? String(message.sender_id) : null };
}

// --- Typing ----------------------------------------------------------
export function typingUsers(events, now = Date.now(), myId = null) {
    const out = new Map();
    for (const e of Array.isArray(events) ? events : []) {
        if (!e?.user_id || e.user_id === myId) continue;
        const expires = Number.isFinite(e.expires_at) ? e.expires_at
            : (Number.isFinite(e.at) ? e.at + TYPING_TTL_MS : 0);
        if (e.typing !== false && expires > now) out.set(String(e.user_id), expires);
        else out.delete(String(e.user_id));
    }
    return [...out.keys()];
}

// --- Pinned messages -------------------------------------------------
/** Toggle pin; returns { pinned, error }. Cap enforced, dedupe by id,
 *  newest pin first. Pinning is per-conversation UI state synced via
 *  conversation state endpoint (pinned_message_ids) when available. */
export function togglePinned(pinnedIds, messageId, max = MAX_PINNED_MESSAGES) {
    const list = Array.isArray(pinnedIds) ? [...new Set(pinnedIds.map(String))] : [];
    if (!messageId) return { pinned: list, error: "message_required" };
    const id = String(messageId);
    if (list.includes(id)) return { pinned: list.filter((x) => x !== id), error: null };
    if (list.length >= max) return { pinned: list, error: "pin_limit" };
    return { pinned: [id, ...list], error: null };
}

export function pinnedMessages(messages, pinnedIds) {
    const byId = new Map((Array.isArray(messages) ? messages : [])
        .map((m) => [String(m.id), m]));
    return (Array.isArray(pinnedIds) ? pinnedIds : [])
        .map((id) => byId.get(String(id))).filter(Boolean);
}

// --- Upload preview --------------------------------------------------
const PREVIEW_TRANSITIONS = {
    staged: ["uploading", "cancelled"],
    uploading: ["ready", "failed", "cancelled"],
    failed: ["uploading", "cancelled"],
    ready: [], cancelled: [],
};

export function createUploadPreview(file, kind = "image") {
    if (!file || typeof file !== "object") return null;
    const name = typeof file.name === "string" ? file.name : "attachment";
    const size = Number.isFinite(file.size) ? file.size : null;
    return { id: `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        kind, name, size, uri: file.uri || file.previewUrl || null,
        status: "staged", progress: 0, error: null, url: null };
}

export function advancePreview(preview, status, patch = {}) {
    if (!preview || !(PREVIEW_TRANSITIONS[preview.status] || []).includes(status)) {
        return preview;
    }
    const progress = status === "ready" ? 1
        : Number.isFinite(patch.progress)
            ? Math.min(1, Math.max(0, patch.progress)) : preview.progress;
    return { ...preview, ...patch, status, progress };
}

// --- Video / voice call state machine --------------------------------
export const CALL_STATES = ["idle", "outgoing", "incoming", "connecting",
    "connected", "reconnecting", "ended", "rejected", "missed", "failed"];
const CALL_TRANSITIONS = {
    idle: ["outgoing", "incoming"],
    outgoing: ["connecting", "ended", "rejected", "missed", "failed"],
    incoming: ["connecting", "rejected", "missed", "ended"],
    connecting: ["connected", "reconnecting", "ended", "failed"],
    connected: ["reconnecting", "ended", "failed"],
    reconnecting: ["connected", "ended", "failed"],
    ended: ["idle"], rejected: ["idle"], missed: ["idle"], failed: ["idle"],
};

export function createCallState({ video = false } = {}) {
    return { status: "idle", video: video === true, muted: false,
        cameraOn: video === true, facing: "user", speaker: false,
        startedAt: null, endedReason: null };
}

export function transitionCall(state, next, patch = {}) {
    if (!state || !(CALL_TRANSITIONS[state.status] || []).includes(next)) return state;
    const out = { ...state, ...patch, status: next };
    if (next === "connected" && !out.startedAt) out.startedAt = Date.now();
    if (["ended", "rejected", "missed", "failed"].includes(next)) {
        out.endedReason = patch.endedReason || next;
    }
    if (next === "idle") return createCallState({ video: state.video });
    return out;
}

export function toggleCallMedia(state, key) {
    if (!state || !["muted", "cameraOn", "speaker"].includes(key)) return state;
    if (key === "cameraOn" && !state.video) return state;
    return { ...state, [key]: !state[key] };
}

export function switchCamera(state) {
    if (!state?.video) return state;
    return { ...state, facing: state.facing === "user" ? "environment" : "user" };
}

/** Honest TURN status from GET /voice/ice-servers. Never claim TURN
 *  works unless a turn:/turns: server with credentials is present. */
export function turnStatus(iceResponse) {
    const servers = iceResponse?.ice_servers || iceResponse?.iceServers || [];
    const list = Array.isArray(servers) ? servers : [];
    const hasTurn = list.some((s) => {
        const urls = Array.isArray(s?.urls) ? s.urls : [s?.urls];
        return urls.some((u) => typeof u === "string"
            && (u.startsWith("turn:") || u.startsWith("turns:")))
            && Boolean(s.username) && Boolean(s.credential);
    });
    if (hasTurn) return { configured: true, label: "turn_configured" };
    return { configured: false, label: "stun_only_turn_unconfigured",
        note: iceResponse?.note || "stun_only_turn_unproven" };
}
