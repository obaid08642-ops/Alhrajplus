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
    if (!id || id.length > MAX_CONVO_ID_CHARS || /[\s\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/u.test(id)) return null;
    return id;
}

export function queueStorageKey(countryCode, convoId, userId) {
    let cc;
    try { cc = normalizeCountry(countryCode); } catch (_) { return null; }
    if (typeof cc !== "string" || !/^[A-Za-z]{2}$/.test(cc)) return null;
    if (typeof convoId !== "string" && typeof convoId !== "number") return null;
    if (typeof convoId === "number" && !Number.isFinite(convoId)) return null;
    // A fractional/negative/exponential number is not a convo id; its
    // String() form ("1e+21") would mint a key no other screen shares.
    if (typeof convoId === "number"
        && (!Number.isSafeInteger(convoId) || convoId <= 0)) return null;
    const id = String(convoId).trim();
    // Bidi/tag/zero-width/C1 in an id mints a look-alike storage key
    // that splits one conversation's outbox across two keys.
    if (!id || id.length > MAX_CONVO_ID_CHARS
        || /[\s\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/u.test(id)) return null;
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
    try {
        if (!queue || typeof queue.flush !== "function" ||
            typeof queue.enqueue !== "function") return null;
    } catch (_) { return null; } // throwing getters on the queue object
    let flushing = false;

    // A throwing connectivity probe means "treat as offline": the message
    // is queued, never lost, and flush reports offline instead of rejecting.
    async function onlineNow() {
        if (typeof isOnline !== "function") return true;
        // Await the probe: an async probe's Promise is always truthy,
        // so Boolean() would call an offline device online and the
        // message would be attempted live instead of queued first.
        try { return Boolean(await isOnline()); } catch (_) { return false; }
    }
    // Ids reach send + durable storage: an object/NaN/huge/blank id is
    // a poison queue entry retried forever, never a real message.
    function validId(v) {
        if (typeof v === "number") return Number.isSafeInteger(v) && v > 0;
        return typeof v === "string" && v.length >= 1 && v.length <= 128
            && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(v);
    }
    const inflight = new Map();
    // remaining: -1 means the queue size could not be read (storage error).
    async function safeSize() {
        try {
            const n = await queue.size();
            return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : -1;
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
            // Normalize a malformed result: NaN/negative counts or a
            // throwing getter must not reach the screen's counters.
            let sent = 0, remaining = -1;
            try {
                if (r && typeof r === "object") {
                    if (Number.isSafeInteger(r.sent) && r.sent >= 0) sent = r.sent;
                    if (Number.isSafeInteger(r.remaining) && r.remaining >= 0) {
                        remaining = r.remaining;
                    }
                }
            } catch (_) { /* fall through to safeSize */ }
            if (remaining < 0) remaining = await safeSize();
            return { sent, remaining };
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
            if (typeof fields.text !== "string" || fields.text.length > MAX_TEXT_CHARS ||
                !validId(fields.client_message_id) || !validId(fields.receiver_id) ||
                (fields.listing_id !== null && !validId(fields.listing_id)) ||
                (fields.reply_to !== null && !validId(fields.reply_to))) {
                return { delivered: false, queued: false, item: null, invalid: true };
            }
            // Strip display-spoofing marks (keep newline/tab, ZWNJ/ZWJ
            // for joining/emoji); a message that is only marks/spaces
            // is blank and must not be sent or queued.
            fields.text = fields.text.replace(
                /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/gu, "");
            if (!fields.text.trim()) {
                return { delivered: false, queued: false, item: null, invalid: true };
            }
            // Double-tap / retry while the first attempt is in flight:
            // join it instead of live-sending the same
            // client_message_id twice (queue dedupe only sees enqueues).
            const dedupeKey = String(fields.client_message_id);
            if (inflight.has(dedupeKey)) return inflight.get(dedupeKey);
            const attempt = (async () => {
            if (await onlineNow()) {
                try {
                    const ok = await send({ ...fields });
                    if (ok === true) return { delivered: true, queued: false };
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
            inflight.set(dedupeKey, attempt);
            try { return await attempt; }
            finally { inflight.delete(dedupeKey); }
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
