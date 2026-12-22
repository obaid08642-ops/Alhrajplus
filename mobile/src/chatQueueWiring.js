// Wiring between chat screens and chatOfflineQueue (phase 4).
// Country-scoped storage key: switching EG<->SA can never surface or
// flush another country's queued messages. Dedupe/idempotency live in
// chatOfflineQueue (client_message_id); this layer only binds storage,
// online flush, and send-failure enqueue. Web + mobile identical;
// mobile copy imports from "./chatOfflineQueue.js".
import { createChatOfflineQueue } from "./chatOfflineQueue.js";
import { normalizeCountry } from "./chatClientState.js";

export function queueStorageKey(countryCode, convoId) {
    const cc = normalizeCountry(countryCode);
    if (!cc || !convoId) return null;
    return `hp_chat_outbox_${cc.toLowerCase()}_${String(convoId)}`;
}

/**
 * createScreenQueue({ storage, countryCode, convoId, send, isOnline })
 * send(payload) -> Promise<boolean> performs POST /chat/send.
 * Returns null when country/convo invalid (fail closed, no queue).
 */
export function createScreenQueue({ storage, countryCode, convoId, send, isOnline } = {}) {
    const key = queueStorageKey(countryCode, convoId);
    if (!key || typeof send !== "function") return null;
    const queue = createChatOfflineQueue({ storage, storageKey: key });
    let flushing = false;

    async function flush() {
        if (flushing) return { sent: 0, remaining: await queue.size(), skipped: "busy" };
        if (typeof isOnline === "function" && !isOnline()) {
            return { sent: 0, remaining: await queue.size(), skipped: "offline" };
        }
        flushing = true;
        try { return await queue.flush(send); }
        finally { flushing = false; }
    }

    return {
        queue,
        flush,
        /** Try live send; on failure/offline enqueue with the SAME
         *  client_message_id so a lost-ack retry cannot duplicate. */
        async sendOrQueue(message) {
            const online = typeof isOnline !== "function" || isOnline();
            if (online) {
                try {
                    const ok = await send({
                        receiver_id: message.receiver_id,
                        listing_id: message.listing_id ?? null,
                        text: message.text,
                        reply_to: message.reply_to ?? null,
                        client_message_id: message.client_message_id,
                    });
                    if (ok) return { delivered: true, queued: false };
                } catch (_) { /* fall through to queue */ }
            }
            const item = await queue.enqueue({
                ...message, client_msg_id: message.client_message_id,
            });
            return { delivered: false, queued: Boolean(item), item };
        },
        async pending() { return queue.list(); },
        /** Bind to online/foreground events; returns unsubscribe. */
        bindOnline(target) {
            if (!target?.addEventListener) return () => {};
            const handler = () => { flush(); };
            target.addEventListener("online", handler);
            return () => target.removeEventListener?.("online", handler);
        },
    };
}
