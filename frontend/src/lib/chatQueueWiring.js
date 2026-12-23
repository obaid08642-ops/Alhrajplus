// Wiring between chat screens and chatOfflineQueue (phase 4).
// Country-scoped storage key: switching EG<->SA can never surface or
// flush another country's queued messages. Dedupe/idempotency live in
// chatOfflineQueue (client_message_id); this layer only binds storage,
// online flush, and send-failure enqueue. Web + mobile identical;
// mobile copy imports from "./chatOfflineQueue.js".
import { createChatOfflineQueue } from "./chatOfflineQueue.js";
import { normalizeCountry } from "./chatClientState.js";

// Hardening bounds: a malformed/huge convo id must never become a giant
// storage key, and a malformed/huge message must never reach send/queue.
const MAX_CONVO_ID_CHARS = 128;
const MAX_TEXT_CHARS = 8000;

export function queueStorageKey(countryCode, convoId) {
    let cc;
    try { cc = normalizeCountry(countryCode); } catch (_) { return null; }
    if (typeof cc !== "string" || !/^[A-Za-z]{2}$/.test(cc)) return null;
    if (typeof convoId !== "string" && typeof convoId !== "number") return null;
    if (typeof convoId === "number" && !Number.isFinite(convoId)) return null;
    const id = String(convoId).trim();
    if (!id || id.length > MAX_CONVO_ID_CHARS || /[\s\u0000-\u001f\u007f]/.test(id)) return null;
    return `hp_chat_outbox_${cc.toLowerCase()}_${id}`;
}

/**
 * createScreenQueue({ storage, countryCode, convoId, send, isOnline })
 * send(payload) -> Promise<boolean> performs POST /chat/send.
 * Returns null when country/convo invalid (fail closed, no queue).
 */
export function createScreenQueue(opts = {}) {
    let storage, countryCode, convoId, send, isOnline;
    try {
        ({ storage, countryCode, convoId, send, isOnline } = opts || {});
    } catch (_) { return null; }
    const key = queueStorageKey(countryCode, convoId);
    if (!key || typeof send !== "function") return null;
    let queue;
    try { queue = createChatOfflineQueue({ storage, storageKey: key }); }
    catch (_) { return null; }
    if (!queue || typeof queue.flush !== "function" ||
        typeof queue.enqueue !== "function") return null;
    let flushing = false;

    // A throwing connectivity probe means "treat as offline": the message
    // is queued, never lost, and flush reports offline instead of rejecting.
    function onlineNow() {
        if (typeof isOnline !== "function") return true;
        try { return Boolean(isOnline()); } catch (_) { return false; }
    }
    // remaining: -1 means the queue size could not be read (storage error).
    async function safeSize() {
        try {
            const n = await queue.size();
            return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : -1;
        } catch (_) { return -1; }
    }

    async function flush() {
        if (flushing) return { sent: 0, remaining: await safeSize(), skipped: "busy" };
        if (!onlineNow()) {
            return { sent: 0, remaining: await safeSize(), skipped: "offline" };
        }
        flushing = true;
        try { return await queue.flush(send); }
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
            if (typeof fields.text !== "string" || fields.text.length > MAX_TEXT_CHARS ||
                fields.client_message_id == null || fields.receiver_id == null) {
                return { delivered: false, queued: false, item: null, invalid: true };
            }
            if (onlineNow()) {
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
