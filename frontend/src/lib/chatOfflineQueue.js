// Shared chat offline queue (web + mobile identical logic).
//
// Extracts the ad-hoc outbox previously inlined in mobile ChatScreen
// (AsyncStorage `hp_chat_outbox_<convoId>`, cap 50, dedupe by
// client_message_id) into one reusable module so web gains the same
// behaviour and both platforms share ordering/retry semantics.
//
// Idempotency: every queued message carries a stable `client_msg_id`.
// The backend already dedupes on (sender_id, client_message_id) with a
// unique partial index, so `toWirePayload` maps client_msg_id onto the
// existing `client_message_id` field — retries after a lost ack are
// safe and never create a duplicate message server-side.
//
// Storage is an injected adapter { getItem(key), setItem(key, value) }
// whose methods may be sync (localStorage) or async (AsyncStorage).

export const CHAT_QUEUE_MAX = 50;
export const CHAT_RETRY_BASE_MS = 1000;
export const CHAT_RETRY_CAP_MS = 30000;
export const CHAT_QUEUE_STORAGE_KEY = "hp_chat_outbox";

const MAX_TEXT_LEN = 4000;

// Backend accepts client_message_id of length 8..100.
export function isValidClientMsgId(id) {
    return typeof id === "string" && id.length >= 8 && id.length <= 100
        && /^[A-Za-z0-9_-]+$/.test(id);
}

export function makeClientMsgId(now = Date.now(), random = Math.random) {
    const t = Number.isFinite(now) ? Math.max(0, Math.floor(now)) : Date.now();
    let rand = "";
    try {
        rand = String(random()).replace(/[^a-z0-9]/gi, "").slice(0, 10);
    } catch (_) { rand = ""; }
    if (rand.length < 6) rand = (rand + "000000").slice(0, 6);
    return `cm_${t.toString(36)}_${rand}`;
}

// Exponential backoff with a hard cap. Malformed attempt counts fall
// back to the base delay; the result never exceeds the cap.
export function retryDelayMs(attempt, { base = CHAT_RETRY_BASE_MS, cap = CHAT_RETRY_CAP_MS } = {}) {
    const safeBase = Number.isFinite(base) && base > 0 ? base : CHAT_RETRY_BASE_MS;
    const safeCap = Number.isFinite(cap) && cap >= safeBase ? cap : CHAT_RETRY_CAP_MS;
    const n = Number.isFinite(attempt) ? Math.min(Math.max(Math.floor(attempt), 0), 30) : 0;
    return Math.min(safeCap, safeBase * 2 ** n);
}

function cleanId(value) {
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 128);
    return null;
}

// Normalise one candidate message, or return null when malformed.
// Accepts the legacy `client_message_id` alias used by existing screens.
export function normalizeQueuedMessage(input, { now = Date.now(), random } = {}) {
    if (!input || typeof input !== "object" || Array.isArray(input)) return null;
    const receiverId = cleanId(input.receiver_id ?? input.receiverId);
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (!receiverId || !text || text.length > MAX_TEXT_LEN) return null;
    const rawId = input.client_msg_id ?? input.client_message_id ?? input.clientMsgId;
    const clientMsgId = isValidClientMsgId(rawId) ? rawId : makeClientMsgId(now, random);
    const createdAt = Number.isFinite(input.created_at) ? input.created_at : now;
    const attempts = Number.isFinite(input.attempts)
        ? Math.min(Math.max(Math.floor(input.attempts), 0), 1000) : 0;
    return {
        client_msg_id: clientMsgId,
        receiver_id: receiverId,
        listing_id: cleanId(input.listing_id ?? input.listingId),
        reply_to: cleanId(input.reply_to ?? input.replyTo),
        text,
        created_at: createdAt,
        attempts,
        next_retry_at: Number.isFinite(input.next_retry_at) ? input.next_retry_at : 0,
        seq: Number.isFinite(input.seq) ? input.seq : null,
    };
}

// Payload for POST /chat/send, reusing the backend's existing
// client_message_id idempotency field.
export function toWirePayload(item) {
    const msg = normalizeQueuedMessage(item);
    if (!msg) return null;
    return {
        receiver_id: msg.receiver_id,
        listing_id: msg.listing_id,
        text: msg.text,
        reply_to: msg.reply_to,
        client_message_id: msg.client_msg_id,
    };
}

// In-memory storage adapter (tests, SSR, storage-unavailable fallback).
export function memoryStorage() {
    const map = new Map();
    return {
        getItem: (key) => (map.has(key) ? map.get(key) : null),
        setItem: (key, value) => { map.set(key, String(value)); },
        removeItem: (key) => { map.delete(key); },
    };
}

function sortQueue(items) {
    return [...items].sort((a, b) => {
        const sa = a.seq ?? Number.MAX_SAFE_INTEGER;
        const sb = b.seq ?? Number.MAX_SAFE_INTEGER;
        if (sa !== sb) return sa - sb;
        return (a.created_at - b.created_at)
            || String(a.client_msg_id).localeCompare(String(b.client_msg_id));
    });
}

// Dedupe by client_msg_id, keeping the earliest copy (first write wins,
// so a re-enqueue of the same id can never rewrite a queued message).
export function dedupeQueue(items) {
    if (!Array.isArray(items)) return [];
    const seen = new Set();
    const out = [];
    for (const raw of items) {
        const msg = normalizeQueuedMessage(raw);
        if (!msg || seen.has(msg.client_msg_id)) continue;
        seen.add(msg.client_msg_id);
        out.push(msg);
    }
    return sortQueue(out);
}

export function createChatOfflineQueue({
    storage,
    storageKey = CHAT_QUEUE_STORAGE_KEY,
    maxSize = CHAT_QUEUE_MAX,
    now = () => Date.now(),
    random,
} = {}) {
    const store = storage && typeof storage.getItem === "function"
        && typeof storage.setItem === "function" ? storage : memoryStorage();
    const key = typeof storageKey === "string" && storageKey ? storageKey : CHAT_QUEUE_STORAGE_KEY;
    const cap = Number.isFinite(maxSize) && maxSize > 0
        ? Math.floor(maxSize) : CHAT_QUEUE_MAX;
    let cache = null;
    let nextSeq = 1;

    async function load() {
        if (cache) return cache;
        let parsed = [];
        try {
            const raw = await store.getItem(key);
            parsed = typeof raw === "string" && raw ? JSON.parse(raw) : [];
        } catch (_) { parsed = []; }
        cache = dedupeQueue(Array.isArray(parsed) ? parsed : []).slice(-cap);
        nextSeq = cache.reduce((m, i) => Math.max(m, (i.seq ?? 0) + 1), 1);
        return cache;
    }

    async function persist() {
        try { await store.setItem(key, JSON.stringify(cache)); } catch (_) { /* queue stays in memory */ }
    }

    return {
        // Returns the queued item, the pre-existing item when the
        // client_msg_id is already queued (dedupe), or null if malformed.
        async enqueue(input) {
            const msg = normalizeQueuedMessage(input, { now: now(), random });
            if (!msg) return null;
            const items = await load();
            const existing = items.find((i) => i.client_msg_id === msg.client_msg_id);
            if (existing) return existing;
            msg.seq = nextSeq;
            nextSeq += 1;
            cache = sortQueue([...items, msg]).slice(-cap);
            await persist();
            return msg;
        },

        async list() {
            return [...(await load())];
        },

        async size() {
            return (await load()).length;
        },

        // Remove after server ack. Duplicate/unknown acks are a no-op
        // returning false, so double-ack can never drop another message.
        async ack(clientMsgId) {
            if (!isValidClientMsgId(clientMsgId)) return false;
            const items = await load();
            const next = items.filter((i) => i.client_msg_id !== clientMsgId);
            if (next.length === items.length) return false;
            cache = next;
            await persist();
            return true;
        },

        async clear() {
            cache = [];
            await persist();
        },

        // Send queued messages strictly in enqueue order. Stops at the
        // first failure (preserving per-conversation ordering), records
        // the attempt + capped backoff deadline, and leaves the rest
        // queued. Messages acked by the sender are removed (dedupe on
        // ack); a sender resolving falsy counts as failure.
        async flush(send) {
            if (typeof send !== "function") return { sent: 0, remaining: (await load()).length };
            let sent = 0;
            for (const item of [...(await load())]) {
                let ok = false;
                try { ok = Boolean(await send(toWirePayload(item), item)); } catch (_) { ok = false; }
                if (!ok) {
                    const items = await load();
                    cache = items.map((i) => (i.client_msg_id === item.client_msg_id
                        ? { ...i, attempts: i.attempts + 1, next_retry_at: now() + retryDelayMs(i.attempts) }
                        : i));
                    await persist();
                    break;
                }
                await this.ack(item.client_msg_id);
                sent += 1;
            }
            return { sent, remaining: (await load()).length };
        },

        // Earliest time a retry is due (0 when the queue is empty/due).
        async nextRetryAt() {
            const items = await load();
            if (!items.length) return 0;
            return Math.min(...items.map((i) => i.next_retry_at || 0));
        },
    };
}
