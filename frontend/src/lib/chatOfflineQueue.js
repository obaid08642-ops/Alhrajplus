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
//
// Hardening: every externally supplied value is read once through a
// guarded read (throwing getters / revoked proxies degrade to
// "absent", never crash), numbers must be safe integers inside
// explicit ranges, and every scan / string / stored payload is
// bounded before it is walked, so malformed input or a corrupted
// stored outbox can neither crash the queue nor make it allocate or
// scan without limit at paid-plan scale.

export const CHAT_QUEUE_MAX = 50;
export const CHAT_RETRY_BASE_MS = 1000;
export const CHAT_RETRY_CAP_MS = 30000;
export const CHAT_QUEUE_STORAGE_KEY = "hp_chat_outbox";

const MAX_TEXT_LEN = 4000;
const MAX_RAW_TEXT_LEN = MAX_TEXT_LEN + 1024;
const MAX_ID_RAW_LEN = 512;
const MAX_DEDUPE_SCAN = 1000;
const MAX_QUEUE_CAP = 1000;
const MAX_STORAGE_KEY_LEN = 256;
const MAX_STORED_RAW_LEN = 1000000;
const MAX_RETRY_DELAY_MS = 86400000;
const MAX_EPOCH_MS = 4102444800000; // 2100-01-01T00:00:00Z

function safeGet(obj, key) {
    try { return obj == null ? undefined : obj[key]; } catch (_) { return undefined; }
}

function safeEpochMs(value, fallback) {
    return Number.isSafeInteger(value) && value >= 0 && value <= MAX_EPOCH_MS
        ? value : fallback;
}

// Backend accepts client_message_id of length 8..100.
export function isValidClientMsgId(id) {
    return typeof id === "string" && id.length >= 8 && id.length <= 100
        && /^[A-Za-z0-9_-]+$/.test(id);
}

let idCounter = 0;
export function makeClientMsgId(now = Date.now(), random = Math.random) {
    const t = safeEpochMs(
        Number.isFinite(now) ? Math.floor(now) : NaN, Date.now());
    let rand = "";
    try {
        const raw = random();
        const text = typeof raw === "string" ? raw : String(raw);
        rand = text.slice(0, 64).replace(/[^a-z0-9]/gi, "").slice(0, 10);
    } catch (_) { rand = ""; }
    if (rand.length < 6) rand = (rand + "000000").slice(0, 6);
    // Same-millisecond calls with a weak/repeating random source must
    // still mint distinct ids, or dedupe silently eats a message.
    idCounter = (idCounter + 1) % 1679616;
    return `cm_${t.toString(36)}_${rand}${idCounter.toString(36)}`;
}

// Exponential backoff with a hard cap. Malformed attempt counts fall
// back to the base delay; the result never exceeds the cap.
export function retryDelayMs(attempt, options) {
    const base = safeGet(options, "base") ?? CHAT_RETRY_BASE_MS;
    const cap = safeGet(options, "cap") ?? CHAT_RETRY_CAP_MS;
    const safeBase = Number.isFinite(base) && base > 0 && base <= MAX_RETRY_DELAY_MS
        ? base : CHAT_RETRY_BASE_MS;
    const safeCap = Number.isFinite(cap) && cap > 0 && cap <= MAX_RETRY_DELAY_MS
        ? cap : CHAT_RETRY_CAP_MS;
    const n = Number.isFinite(attempt) ? Math.min(Math.max(Math.floor(attempt), 0), 30) : 0;
    return Math.min(safeCap, safeBase * 2 ** n);
}

function cleanId(value) {
    if (typeof value === "number") {
        return Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
    }
    if (typeof value !== "string" || value.length > MAX_ID_RAW_LEN) return null;
    const trimmed = value.trim();
    // Never truncate an id: a >128-char id sliced to 128 can collide
    // with (or impersonate) a different receiver/listing.
    if (!trimmed || trimmed.length > 128
            || /[\s\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/.test(trimmed)) {
        return null;
    }
    return trimmed;
}

// Normalise one candidate message, or return null when malformed.
// Accepts the legacy `client_message_id` alias used by existing screens.
export function normalizeQueuedMessage(input, options) {
    let isObject = false;
    try {
        isObject = Boolean(input) && typeof input === "object" && !Array.isArray(input);
    } catch (_) { isObject = false; }
    if (!isObject) return null;
    const nowOption = safeGet(options, "now");
    const now = safeEpochMs(
        Number.isFinite(nowOption) ? Math.floor(nowOption) : NaN, Date.now());
    const random = safeGet(options, "random");
    const receiverId = cleanId(safeGet(input, "receiver_id") ?? safeGet(input, "receiverId"));
    const rawText = safeGet(input, "text");
    const text = typeof rawText === "string" && rawText.length <= MAX_RAW_TEXT_LEN
        ? rawText.replace(/[\u202a-\u202e\u2066-\u2069\ufeff]/g, "").trim() : "";
    if (!receiverId || !text || text.length > MAX_TEXT_LEN) return null;
    const rawId = safeGet(input, "client_msg_id")
        ?? safeGet(input, "client_message_id") ?? safeGet(input, "clientMsgId");
    const clientMsgId = isValidClientMsgId(rawId) ? rawId : makeClientMsgId(now, random);
    const createdRaw = safeGet(input, "created_at");
    const createdAt = safeEpochMs(
        Number.isFinite(createdRaw) ? Math.floor(createdRaw) : NaN, now);
    const attemptsRaw = safeGet(input, "attempts");
    const attempts = Number.isFinite(attemptsRaw)
        ? Math.min(Math.max(Math.floor(attemptsRaw), 0), 1000) : 0;
    const nextRetryRaw = safeGet(input, "next_retry_at");
    const seqRaw = safeGet(input, "seq");
    return {
        client_msg_id: clientMsgId,
        receiver_id: receiverId,
        listing_id: cleanId(safeGet(input, "listing_id") ?? safeGet(input, "listingId")),
        reply_to: cleanId(safeGet(input, "reply_to") ?? safeGet(input, "replyTo")),
        text,
        created_at: createdAt,
        attempts,
        next_retry_at: safeEpochMs(
            Number.isFinite(nextRetryRaw) ? Math.floor(nextRetryRaw) : NaN, 0),
        seq: Number.isSafeInteger(seqRaw) && seqRaw >= 0
            && seqRaw <= Number.MAX_SAFE_INTEGER - 1000 ? seqRaw : null,
    };
}

// Payload for POST /chat/send, reusing the backend's existing
// client_message_id idempotency field.
export function toWirePayload(item) {
    // Idempotency needs the queued item's stable id: minting a fresh
    // one per call made every retry a new server-side message.
    const rawId = safeGet(item, "client_msg_id")
        ?? safeGet(item, "client_message_id") ?? safeGet(item, "clientMsgId");
    if (!isValidClientMsgId(rawId)) return null;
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
    const validKey = (key) => typeof key === "string" && key.length <= MAX_STORAGE_KEY_LEN;
    return {
        getItem: (key) => (validKey(key) && map.has(key) ? map.get(key) : null),
        setItem: (key, value) => {
            if (!validKey(key)) return;
            let text = "";
            try { text = typeof value === "string" ? value : String(value); }
            catch (_) { return; }
            if (text.length > MAX_STORED_RAW_LEN) return;
            map.set(key, text);
        },
        removeItem: (key) => { if (validKey(key)) map.delete(key); },
    };
}

function sortQueue(items) {
    return [...items].sort((a, b) => {
        const sa = a.seq ?? Number.MAX_SAFE_INTEGER;
        const sb = b.seq ?? Number.MAX_SAFE_INTEGER;
        if (sa !== sb) return sa < sb ? -1 : 1;
        if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
        return String(a.client_msg_id).localeCompare(String(b.client_msg_id));
    });
}

// Dedupe by client_msg_id, keeping the earliest copy (first write wins,
// so a re-enqueue of the same id can never rewrite a queued message).
export function dedupeQueue(items) {
    let list = null;
    try { list = Array.isArray(items) ? items.slice(0, MAX_DEDUPE_SCAN) : null; }
    catch (_) { list = null; }
    if (!list) return [];
    const seen = new Set();
    const out = [];
    for (const raw of list) {
        const rawId = safeGet(raw, "client_msg_id")
            ?? safeGet(raw, "client_message_id") ?? safeGet(raw, "clientMsgId");
        if (!isValidClientMsgId(rawId)) continue;
        const msg = normalizeQueuedMessage(raw);
        if (!msg || seen.has(msg.client_msg_id)) continue;
        seen.add(msg.client_msg_id);
        out.push(msg);
    }
    return sortQueue(out);
}

export function createChatOfflineQueue(options) {
    const storage = safeGet(options, "storage");
    const storageKey = safeGet(options, "storageKey") ?? CHAT_QUEUE_STORAGE_KEY;
    const maxSize = safeGet(options, "maxSize") ?? CHAT_QUEUE_MAX;
    const nowOption = safeGet(options, "now");
    const random = safeGet(options, "random");
    const getItem = safeGet(storage, "getItem");
    const setItem = safeGet(storage, "setItem");
    const store = typeof getItem === "function" && typeof setItem === "function"
        ? storage : memoryStorage();
    const key = typeof storageKey === "string" && storageKey
        && storageKey.length <= MAX_STORAGE_KEY_LEN
        ? storageKey : CHAT_QUEUE_STORAGE_KEY;
    const cap = Number.isFinite(maxSize) && maxSize > 0
        ? Math.min(Math.floor(maxSize), MAX_QUEUE_CAP) : CHAT_QUEUE_MAX;
    const nowFn = typeof nowOption === "function" ? nowOption : () => Date.now();
    const safeNow = () => {
        let value = NaN;
        try { value = nowFn(); } catch (_) { value = NaN; }
        return safeEpochMs(Number.isFinite(value) ? Math.floor(value) : NaN, Date.now());
    };
    let cache = null;
    let deadCache = null;
    let storageError = false;
    let nextSeq = 1;
    let loadPromise = null;
    let writeChain = Promise.resolve();
    let flushPromise = null;
    // Corruption (main or dead list): quarantined + flagged, never
    // silently parsed-or-emptied and overwritten by the next write.
    let corruptMain = null;
    let corruptDead = null;

    async function quarantine(slot) {
        const c = slot === "dead" ? corruptDead : corruptMain;
        if (!c || c.quarantined) return true;
        const raw = typeof c.raw === "string" ? c.raw : "";
        try {
            await store.setItem(c.storeKey + ":corrupt", JSON.stringify({
                at: safeNow(), reason: c.reason,
                truncated: raw.length > 262144, raw: raw.slice(0, 262144),
            }));
            c.quarantined = true;
            return true;
        } catch (_) { storageError = true; return false; }
    }
    async function parseStored(storeKey) {
        let raw = null;
        let parsed = [];
        let reason = null;
        try {
            raw = await store.getItem(storeKey);
            if (typeof raw === "string" && raw) {
                if (raw.length > MAX_STORED_RAW_LEN) reason = "oversized";
                else {
                    try { parsed = JSON.parse(raw); }
                    catch (_) { reason = "unparseable"; }
                }
            }
        } catch (_) { reason = "read_failed"; }
        if (!reason && raw && !Array.isArray(parsed)) reason = "wrong_shape";
        const list = Array.isArray(parsed) ? parsed : [];
        if (!reason && list.some((i) => {
            const id = safeGet(i, "client_msg_id")
                ?? safeGet(i, "client_message_id") ?? safeGet(i, "clientMsgId");
            return !isValidClientMsgId(id) || !normalizeQueuedMessage(i);
        })) reason = "invalid_entries";
        return {
            items: dedupeQueue(list),
            corrupt: reason
                ? { reason, raw: typeof raw === "string" ? raw : null, storeKey, quarantined: false }
                : null,
        };
    }

    async function load() {
        if (cache) return cache;
        // Single-flight: two concurrent loads used to resolve in any
        // order, the later one overwriting an enqueue made meanwhile.
        if (!loadPromise) {
            loadPromise = (async () => {
                const { items, corrupt } = await parseStored(key);
                corruptMain = corrupt;
                // S21: never slice(-cap) here — that silently deleted the
                // oldest unsent messages. An over-cap legacy queue is
                // kept whole and drains; new enqueues refuse until then.
                cache = items;
                nextSeq = cache.reduce((m, i) => Math.max(m, (i.seq ?? 0) + 1), 1);
                if (corruptMain) await quarantine("main");
                return cache;
            })();
        }
        return loadPromise;
    }

    // Serialised writes: a slow older write must never land after
    // a newer one and resurrect acked/cleared messages. Resolves
    // true only when bytes landed — quota failure is surfaced to
    // the caller (S21), never swallowed behind a false "queued".
    function persist() {
        const snapshot = JSON.stringify(cache);
        const run = writeChain.then(async () => {
            if (corruptMain && !corruptMain.quarantined
                && !(await quarantine("main"))) return false;
            try { await store.setItem(key, snapshot); storageError = false; return true; }
            catch (_) { storageError = true; return false; }
        });
        writeChain = run.then(() => {}, () => {});
        return run;
    }
    async function loadDead() {
        if (deadCache) return deadCache;
        const { items, corrupt } = await parseStored(key + ":dead");
        corruptDead = corrupt;
        deadCache = items;
        if (corruptDead) await quarantine("dead");
        return deadCache;
    }
    function persistDead() {
        const snapshot = JSON.stringify(deadCache || []);
        const run = writeChain.then(async () => {
            if (corruptDead && !corruptDead.quarantined
                && !(await quarantine("dead"))) return false;
            try { await store.setItem(key + ":dead", snapshot); return true; }
            catch (_) { storageError = true; return false; }
        });
        writeChain = run.then(() => {}, () => {});
        return run;
    }

    // Remove after server ack. Duplicate/unknown acks are a no-op
    // returning false, so double-ack can never drop another message.
    async function ack(clientMsgId) {
        if (!isValidClientMsgId(clientMsgId)) return false;
        await load();
        const items = cache;
        const next = items.filter((i) => i.client_msg_id !== clientMsgId);
        if (next.length === items.length) return false;
        cache = next;
        await persist();
        return true;
    }

    async function flushOnce(send) {
        if (typeof send !== "function") return { sent: 0, remaining: (await load()).length, deadLettered: 0 };
        let sent = 0;
        let deadLettered = 0;
        for (const item of [...(await load())]) {
            if (!(await load()).some((i) => i.client_msg_id === item.client_msg_id)) break;
            // Respect the recorded backoff: a flush triggered early
            // (screen reopen) must not hammer a weak network.
            const current0 = cache.find((i) => i.client_msg_id === item.client_msg_id);
            if (current0 && current0.next_retry_at > safeNow()) break;
            let outcome;
            try { outcome = await send(toWirePayload(item), { ...item }); }
            catch (err) { outcome = { ok: false, error: err }; }
            const ok = outcome === true
                || (outcome && typeof outcome === "object" && outcome.ok === true);
            if (ok) { await ack(item.client_msg_id); sent += 1; continue; }
            const err = outcome && typeof outcome === "object"
                ? (outcome.error ?? outcome) : null;
            const status = err && typeof err === "object"
                ? (err.response?.status ?? err.status) : null;
            const permanent = (outcome && outcome.permanent === true)
                || (err && err.permanent === true)
                || [400, 403, 404, 410, 422, 409].includes(status);
            await load();
            const current = cache.find((i) => i.client_msg_id === item.client_msg_id);
            if (!current) continue;
            current.attempts = Math.min(current.attempts + 1, 1000);
            if (permanent || current.attempts >= 12) {
                // Poison head (S21): dead-letter this one message and
                // keep sending the rest — it no longer jams the lane.
                cache = cache.filter((i) => i.client_msg_id !== item.client_msg_id);
                const dead = await loadDead();
                if (!dead.some((i) => i.client_msg_id === item.client_msg_id)) {
                    deadCache = [...dead, { ...current }];
                }
                await persist();
                await persistDead();
                deadLettered += 1;
                continue;
            }
            cache = cache.map((i) => (i.client_msg_id === item.client_msg_id
                ? { ...i, attempts: current.attempts,
                    next_retry_at: safeNow() + retryDelayMs(current.attempts - 1) }
                : i));
            await persist();
            break; // transient: preserve per-conversation order
        }
        return { sent, remaining: (await load()).length, deadLettered, storageError };
    }

    async function enqueueDetailed(input) {
        const msg = normalizeQueuedMessage(input, { now: safeNow(), random });
        if (!msg) return { ok: false, reason: "invalid", item: null };
        await load();
        const existing = cache.find((i) => i.client_msg_id === msg.client_msg_id);
        if (existing) return { ok: true, item: { ...existing }, deduped: true };
        if (cache.length >= cap) return { ok: false, reason: "full", item: null };
        msg.seq = nextSeq;
        nextSeq += 1;
        cache = sortQueue([...cache, msg]);
        if (!(await persist())) {
            cache = cache.filter((i) => i.client_msg_id !== msg.client_msg_id);
            return { ok: false, reason: "storage", item: null };
        }
        return { ok: true, item: { ...msg } };
    }

    return {
        // Returns the queued item, the pre-existing item when the
        // client_msg_id is already queued (dedupe), or null if malformed.
        // Returned items are copies: mutating one can never rewrite
        // the queued message, its id, or its ordering inside the cache.
        enqueue(input) { return enqueueDetailed(input).then((r) => (r.ok ? r.item : null)); },
        enqueueDetailed,
        async listDead() {
            return (await loadDead()).map((i) => ({ ...i }));
        },
        async retryDead(clientMsgId) {
            await load();
            const dead = await loadDead();
            const item = dead.find((i) => i.client_msg_id === clientMsgId);
            if (!item) return { ok: false, reason: "not_found" };
            if (cache.length >= cap) return { ok: false, reason: "full" };
            deadCache = dead.filter((i) => i.client_msg_id !== clientMsgId);
            const revived = { ...item, attempts: 0, next_retry_at: 0, seq: nextSeq };
            nextSeq += 1;
            cache = sortQueue([...cache, revived]);
            await persistDead();
            if (!(await persist())) return { ok: false, reason: "storage" };
            return { ok: true, item: { ...revived } };
        },
        async discardDead(clientMsgId) {
            const dead = await loadDead();
            deadCache = dead.filter((i) => i.client_msg_id !== clientMsgId);
            if (deadCache.length === dead.length) return false;
            await persistDead();
            return true;
        },
        storageError() { return storageError; },
        corruption() {
            const c = corruptMain || corruptDead;
            return c
                ? { corrupt: true, reason: c.reason, quarantined: c.quarantined }
                : { corrupt: false, reason: null, quarantined: false };
        },
        async checkCorruption() {
            await load();
            await loadDead();
            const c = corruptMain || corruptDead;
            return c
                ? { corrupt: true, reason: c.reason, quarantined: c.quarantined }
                : { corrupt: false, reason: null, quarantined: false };
        },
        async recoverCorruption() {
            await load();
            await loadDead();
            if (!corruptMain && !corruptDead) return { ok: true, recovered: false };
            if (!(await quarantine("main")) || !(await quarantine("dead"))) {
                return { ok: false, reason: "storage" };
            }
            if (corruptMain && !(await persist())) return { ok: false, reason: "storage" };
            if (corruptDead && !(await persistDead())) return { ok: false, reason: "storage" };
            corruptMain = null;
            corruptDead = null;
            return { ok: true, recovered: true };
        },

        async list() {
            return (await load()).map((i) => ({ ...i }));
        },

        async size() {
            return (await load()).length;
        },

        ack,

        async clear() {
            await load();
            cache = [];
            await persist();
        },
        async purge() {
            await load();
            cache = [];
            deadCache = [];
            corruptMain = null;
            corruptDead = null;
            try { await store.removeItem(key); } catch (_) { await persist(); }
            try { await store.removeItem(key + ":dead"); } catch (_) { await persistDead(); }
            try { await store.removeItem(key + ":corrupt"); } catch (_) {}
            try { await store.removeItem(key + ":dead:corrupt"); } catch (_) {}
        },

        // Send queued messages strictly in enqueue order. Stops at the
        // first failure (preserving per-conversation ordering), records
        // the attempt + capped backoff deadline, and leaves the rest
        // queued. Messages acked by the sender are removed (dedupe on
        // ack); a sender resolving falsy counts as failure.
        flush(send) {
            // Single-flight: concurrent flushes sent every message twice.
            if (flushPromise) return flushPromise;
            flushPromise = flushOnce(send)
                .finally(() => { flushPromise = null; });
            return flushPromise;
        },

        // Earliest time a retry is due (0 when the queue is empty/due).
        async nextRetryAt() {
            await load();
            const items = cache;
            if (!items.length) return 0;
            return Math.min(...items.map((i) => i.next_retry_at || 0));
        },
    };
}
