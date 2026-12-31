// Wiring between chat screens and chatOfflineQueue (phase 4).
// Country+user-scoped storage key: switching EG<->SA or signing in
// as another account can never surface or flush queued messages
// that belong to a different country or a different user.
// Dedupe/idempotency live in chatOfflineQueue (client_message_id); this layer only binds storage,
// online flush, and send-failure enqueue. Web + mobile identical;
// mobile copy imports from "./chatOfflineQueue.js".
import { createChatOfflineQueue } from "./chatOfflineQueue.js";
import { normalizeCountry } from "./chatClientState.js";

// Hardening bounds: a malformed/huge convo id must never become a giant
// storage key, and a malformed/huge message must never reach send/queue.
const MAX_CONVO_ID_CHARS = 128;
const MAX_TEXT_CHARS = 8000;
const MAX_ID_CHARS = 128;
// Bidi/zero-width characters can spoof or silently split an id/key.
const UNSAFE_ID_RE = /[\s\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
function idOf(value) {
    if (typeof value === "number") {
        return Number.isFinite(value) ? String(value) : null;
    }
    if (typeof value !== "string") return null;
    const id = value.trim();
    return id && id.length <= MAX_ID_CHARS && !UNSAFE_ID_RE.test(id) ? id : null;
}

// The signed-in user is part of the key: on a shared device, account
// A's queued message must never flush under account B (cross-account
// leak). Missing/malformed user fails closed (no queue at all).
// Legacy unstamped keys are deliberately NOT migrated or drained:
// they are unattributable, so flushing them under whoever logs in
// next is exactly the leak. Unsent pre-upgrade text is lost rather
// than mis-sent.
function cleanUserId(userId) {
    if (typeof userId === "number") {
        if (!Number.isSafeInteger(userId) || userId <= 0) return null;
        userId = String(userId);
    }
    if (typeof userId !== "string") return null;
    const id = userId.trim();
    if (!id || id.length > MAX_CONVO_ID_CHARS || UNSAFE_ID_RE.test(id)) return null;
    return id;
}

export function queueStorageKey(countryCode, convoId, userId) {
    let cc;
    try { cc = normalizeCountry(countryCode); } catch (_) { return null; }
    if (typeof cc !== "string" || !/^[A-Za-z]{2}$/.test(cc)) return null;
    if (typeof convoId !== "string" && typeof convoId !== "number") return null;
    if (typeof convoId === "number" && !Number.isFinite(convoId)) return null;
    const id = String(convoId).trim();
    if (!id || id.length > MAX_CONVO_ID_CHARS || UNSAFE_ID_RE.test(id)) return null;
    const user = cleanUserId(userId);
    if (!user) return null; // fail closed: unattributed queue never flushes
    // Escape "_" so user "a_b"+convo "c" cannot collide with
    // user "a"+convo "b_c" across the separator.
    const enc = encodeURIComponent(user).replace(/_/g, "%5F");
    return `hp_chat_outbox_${cc.toLowerCase()}_u${enc}_${id}`;
}

/**
 * createScreenQueue({ storage, countryCode, convoId, userId, send, isOnline })
 * send(payload) -> Promise<boolean> performs POST /chat/send.
 * Returns null when country/convo/user invalid (fail closed, no queue).
 */
export function createScreenQueue(opts = {}) {
    let storage, countryCode, convoId, userId, send, isOnline;
    try {
        ({ storage, countryCode, convoId, userId, send, isOnline } = opts || {});
    } catch (_) { return null; }
    const key = queueStorageKey(countryCode, convoId, userId);
    if (!key || typeof send !== "function") return null;
    let queue;
    try { queue = createChatOfflineQueue({ storage, storageKey: key }); }
    catch (_) { return null; }
    if (!queue || typeof queue.flush !== "function" ||
        typeof queue.enqueue !== "function") return null;
    let flushing = false;
    const inflight = new Map();

    // A throwing connectivity probe means "treat as offline": the message
    // is queued, never lost, and flush reports offline instead of rejecting.
    async function onlineNow() {
        if (typeof isOnline !== "function") return true;
        // Await the probe: ChatScreen passes an async isOnline, and
        // Boolean(Promise) is always true — an offline device was
        // reported online and flush attempted live sends.
        try { return Boolean(await isOnline()); } catch (_) { return false; }
    }
    // remaining: -1 means the queue size could not be read (storage error).
    async function safeSize() {
        try {
            const n = await queue.size();
            return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : -1;
        } catch (_) { return -1; }
    }

    async function flush() {
        if (flushing) return { sent: 0, remaining: await safeSize(), skipped: "busy" };
        if (!(await onlineNow())) {
            return { sent: 0, remaining: await safeSize(), skipped: "offline" };
        }
        flushing = true;
        try {
            const r = await queue.flush(send);
            // Never pass a malformed queue result to the UI as counts.
            const count = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0
                ? Math.floor(v) : null);
            const remaining = count(r && r.remaining);
            return { sent: count(r && r.sent) ?? 0,
                remaining: remaining ?? await safeSize(),
                ...(r && typeof r.skipped === "string" && r.skipped.length <= 32
                    ? { skipped: r.skipped } : {}) };
        }
        catch (_) { return { sent: 0, remaining: await safeSize(), skipped: "error" }; }
        finally { flushing = false; }
    }

    return {
        queue,
        flush,
        /** Try live send; on failure/offline enqueue with the SAME
         *  client_message_id so a lost-ack retry cannot duplicate. */
        async sendOrQueue(message) {
            // Extract explicit fields only: a null record, a throwing
            // getter, or unbounded text is invalid, never a crash and
            // never an unbounded storage write via spread.
            let fields;
            try {
                if (!message || typeof message !== "object" || Array.isArray(message)) {
                    return { delivered: false, queued: false, item: null, invalid: true };
                }
                fields = {
                    receiver_id: message.receiver_id,
                    listing_id: message.listing_id ?? null,
                    text: message.text,
                    reply_to: message.reply_to ?? null,
                    client_message_id: message.client_message_id,
                };
            } catch (_) {
                return { delivered: false, queued: false, item: null, invalid: true };
            }
            // Ids must be bounded scalars: an object/huge/control-laden id
            // broke dedupe and polluted storage; blank text is not a message.
            const hadListing = fields.listing_id != null;
            const hadReply = fields.reply_to != null;
            fields.receiver_id = idOf(fields.receiver_id);
            fields.client_message_id = idOf(fields.client_message_id);
            if (fields.listing_id != null) fields.listing_id = idOf(fields.listing_id);
            if (fields.reply_to != null) fields.reply_to = idOf(fields.reply_to);
            if (typeof fields.text !== "string" || !fields.text.trim() ||
                fields.text.length > MAX_TEXT_CHARS || !fields.client_message_id ||
                !fields.receiver_id ||
                (hadListing && !fields.listing_id) ||
                (hadReply && !fields.reply_to)) {
                return { delivered: false, queued: false, item: null, invalid: true };
            }
            // Double-tap/retry with the same client id shares one attempt:
            // two live sends could duplicate before either ack landed.
            const prior = inflight.get(fields.client_message_id);
            if (prior) return prior;
            const attempt = (async () => {
                if (await onlineNow()) {
                    try {
                        const ok = await send({ ...fields });
                        if (ok) return { delivered: true, queued: false };
                    } catch (_) { /* fall through to queue */ }
                }
                let item = null;
                try {
                    item = await queue.enqueue({
                        ...fields, client_msg_id: fields.client_message_id,
                    });
                } catch (_) { item = null; }
                return { delivered: false, queued: Boolean(item), item };
            })();
            inflight.set(fields.client_message_id, attempt);
            try { return await attempt; }
            finally {
                if (inflight.get(fields.client_message_id) === attempt) {
                    inflight.delete(fields.client_message_id);
                }
            }
        },
        async pending() {
            try {
                const items = await queue.list();
                return Array.isArray(items) ? items : [];
            } catch (_) { return []; }
        },
        /** Bind to online/foreground events; returns unsubscribe. */
        bindOnline(target) {
            const noop = () => {};
            let add;
            try { add = target?.addEventListener; } catch (_) { return noop; }
            if (typeof add !== "function") return noop;
            const handler = () => { flush().catch(() => {}); };
            try { target.addEventListener("online", handler); }
            catch (_) { return noop; }
            let done = false;
            return () => {
                if (done) return;
                done = true;
                try { target.removeEventListener?.("online", handler); }
                catch (_) { /* already gone */ }
            };
        },
    };
}
