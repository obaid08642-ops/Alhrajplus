// S21 — global offline sync engine (web + mobile identical logic).
//
// One durable outbox per (country, user) for every deferred mutation:
// chat text, chat media, draft saves, media uploads and publishes.
// Each task carries a stable idempotency key that is sent to the
// server verbatim on every retry, so a lost ack can never create a
// duplicate message / upload / listing.
//
// Guarantees (audit 06h):
//  - No silent loss: at the cap a NEW task is refused with
//    { ok:false, reason:"full" } — the oldest is never dropped.
//  - No poison head: a permanent server rejection (400/403/404/410/
//    422, or an executor marking { permanent:true }) moves that one
//    task to the dead-letter list and the lane continues; other
//    lanes are never blocked by one lane's transient failure.
//  - Honest durability: enqueue only reports ok after the storage
//    write succeeds; a quota/storage failure rolls back and returns
//    { ok:false, reason:"storage" } instead of a false "queued".
//  - Kill survival: state is one JSON document written through a
//    serialised write chain; a fresh engine over the same storage
//    (app kill / tab close) resumes exactly where the old one left.
//  - Shared device: keys are country+user scoped, fail closed with
//    no user, and purgePrivateKeys() wipes every private residue
//    (outbox, dead letters, chat queues, draft snapshots, contact)
//    on logout.
//
// Storage adapter: { getItem, setItem, removeItem, keys? } sync or
// async (localStorage / AsyncStorage wrappers).

export const SYNC_TASK_KINDS = ["chat_text", "chat_media", "draft_save", "media_upload", "publish"];
export const SYNC_MAX_TASKS = 200;
export const SYNC_MAX_DEAD = 100;
export const SYNC_MAX_ATTEMPTS = 12;
export const SYNC_RETRY_BASE_MS = 1000;
export const SYNC_RETRY_CAP_MS = 120000;
export const PUBLIC_CACHE_TTL_MS = 15 * 60 * 1000;
export const PUBLIC_CACHE_MAX_ENTRIES = 60;
export const PUBLIC_CACHE_MAX_BYTES = 2 * 1024 * 1024;

const MAX_RAW_LEN = 2 * 1024 * 1024;
const MAX_PAYLOAD_BYTES = 512 * 1024;
const PERMANENT_STATUSES = new Set([400, 403, 404, 410, 422]);
const PRIVATE_KEY_PREFIXES = [
    "hp_sync_outbox_", "hp_chat_outbox_", "hp_post_draft:",
    "hp_last_contact", "hp_pending_action", "hp_media_blob_",
    // Actual keys written by the screens (the two legacy spellings
    // above never matched them, so these survived logout):
    // guest pending action, post last-contact, per-conversation
    // chat drafts, AI assistant history.
    "hp_pending_guest_action", "hp_post_last_contact",
    "hp_chat_draft_", "hp_ai_history", "hp_ai_session_id",
    // Compare set + admin selector/favorites/recents + last
    // category belong to the previous account/market: they must
    // never merge into or scope the next account on this device.
    "shaary_compare_ids", "hp_admin_", "hp_last_category",
    "hp_cached_user",
];

function safeGet(obj, key) {
    try { return obj == null ? undefined : obj[key]; } catch (_) { return undefined; }
}
function cleanId(value, max = 128) {
    if (typeof value === "number") {
        return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
    }
    if (typeof value !== "string") return null;
    const t = value.trim();
    if (!t || t.length > max || /[\s\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/.test(t)) return null;
    return t;
}
export function cleanCountry(value) {
    return typeof value === "string" && /^[A-Za-z]{2}$/.test(value.trim())
        ? value.trim().toLowerCase() : null;
}
export function syncStorageKey(countryCode, userId) {
    const cc = cleanCountry(countryCode);
    const user = cleanId(userId);
    if (!cc || !user) return null; // fail closed: unattributed work never syncs
    const enc = encodeURIComponent(user).replace(/_/g, "%5F");
    return `hp_sync_outbox_${cc}_u${enc}`;
}
export function isPrivateStorageKey(key) {
    return typeof key === "string"
        && PRIVATE_KEY_PREFIXES.some((p) => key === p || key.startsWith(p));
}
// Wipe every private residue key (all accounts) from an enumerable
// storage. Public read cache and language/country prefs survive:
// they contain no account data. Returns the removed keys.
export async function purgePrivateKeys(storage) {
    const removed = [];
    const keysFn = safeGet(storage, "keys");
    if (typeof keysFn !== "function") return removed;
    let keys = [];
    try { keys = await keysFn.call(storage); } catch (_) { return removed; }
    if (!Array.isArray(keys)) return removed;
    for (const key of keys.slice(0, 5000)) {
        if (!isPrivateStorageKey(key)) continue;
        try { await storage.removeItem(key); removed.push(key); } catch (_) { /* keep going */ }
    }
    return removed;
}

let idCounter = 0;
export function makeIdempotencyKey(prefix = "sync", now = Date.now(), random = Math.random) {
    const t = Number.isFinite(now) ? Math.floor(now) : Date.now();
    let rand = "";
    try { rand = String(random()).replace(/[^a-z0-9]/gi, "").slice(0, 10); } catch (_) { rand = ""; }
    if (rand.length < 6) rand = (rand + "000000").slice(0, 6);
    idCounter = (idCounter + 1) % 1679616;
    const p = /^[A-Za-z0-9_-]{1,24}$/.test(prefix) ? prefix : "sync";
    return `${p}_${t.toString(36)}_${rand}${idCounter.toString(36)}`;
}
export function isValidIdempotencyKey(key) {
    return typeof key === "string" && key.length >= 8 && key.length <= 128
        && /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(key);
}
// Backoff with full jitter; Retry-After (executor-supplied) wins.
export function syncRetryDelayMs(attempt, options = {}) {
    const retryAfter = safeGet(options, "retryAfterMs");
    if (Number.isFinite(retryAfter) && retryAfter > 0) {
        return Math.min(Math.floor(retryAfter), 3600000);
    }
    const n = Number.isFinite(attempt) ? Math.min(Math.max(Math.floor(attempt), 0), 20) : 0;
    const ceiling = Math.min(SYNC_RETRY_CAP_MS, SYNC_RETRY_BASE_MS * 2 ** n);
    const random = safeGet(options, "random");
    let r = 0.5;
    try { const v = typeof random === "function" ? random() : Math.random(); if (Number.isFinite(v)) r = Math.min(1, Math.max(0, v)); } catch (_) { r = 0.5; }
    return Math.floor(ceiling / 2 + (ceiling / 2) * r);
}
export function classifySyncError(err) {
    const status = safeGet(safeGet(err, "response"), "status") ?? safeGet(err, "status");
    if (safeGet(err, "permanent") === true) return "permanent";
    if (typeof status === "number" && PERMANENT_STATUSES.has(status)) return "permanent";
    // 409 is a real conflict (draft base_version / idempotency clash):
    // retrying the same bytes forever cannot fix it -> dead-letter so
    // the user resolves it instead of the lane jamming silently.
    if (status === 409) return "permanent";
    return "transient"; // network, 401 (re-login may fix), 408, 429, 5xx
}

function normalizeTask(raw, now) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const kind = safeGet(raw, "kind");
    if (!SYNC_TASK_KINDS.includes(kind)) return null;
    const key = safeGet(raw, "idempotency_key") ?? safeGet(raw, "idempotencyKey");
    if (!isValidIdempotencyKey(key)) return null;
    const lane = cleanId(safeGet(raw, "lane") ?? kind, 160);
    if (!lane) return null;
    let payload = safeGet(raw, "payload");
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) payload = {};
    let payloadJson = "";
    try { payloadJson = JSON.stringify(payload); } catch (_) { return null; }
    if (payloadJson.length > MAX_PAYLOAD_BYTES) return null;
    const blobRef = cleanId(safeGet(raw, "blob_ref") ?? safeGet(raw, "blobRef"), 200);
    const createdRaw = safeGet(raw, "created_at");
    const attemptsRaw = safeGet(raw, "attempts");
    const nextRaw = safeGet(raw, "next_retry_at");
    const seqRaw = safeGet(raw, "seq");
    return {
        id: key,
        kind,
        lane,
        idempotency_key: key,
        payload: JSON.parse(payloadJson),
        blob_ref: blobRef,
        heavy: safeGet(raw, "heavy") === true || kind === "media_upload" || kind === "chat_media",
        created_at: Number.isFinite(createdRaw) ? Math.floor(createdRaw) : now,
        attempts: Number.isFinite(attemptsRaw) ? Math.min(Math.max(Math.floor(attemptsRaw), 0), 1000) : 0,
        next_retry_at: Number.isFinite(nextRaw) ? Math.max(0, Math.floor(nextRaw)) : 0,
        seq: Number.isSafeInteger(seqRaw) && seqRaw >= 0 ? seqRaw : null,
        last_error: typeof safeGet(raw, "last_error") === "string"
            ? safeGet(raw, "last_error").slice(0, 200) : null,
    };
}

export function createSyncEngine(options = {}) {
    const storage = safeGet(options, "storage");
    const key = safeGet(options, "storageKey")
        || syncStorageKey(safeGet(options, "countryCode"), safeGet(options, "userId"));
    const maxTasks = Number.isFinite(safeGet(options, "maxTasks"))
        ? Math.min(Math.max(Math.floor(options.maxTasks), 1), 1000) : SYNC_MAX_TASKS;
    const nowFn = typeof safeGet(options, "now") === "function" ? options.now : () => Date.now();
    const random = safeGet(options, "random");
    const valid = Boolean(key && storage
        && typeof safeGet(storage, "getItem") === "function"
        && typeof safeGet(storage, "setItem") === "function");
    let state = null; // { tasks: [], dead: [], nextSeq }
    let loadPromise = null;
    let writeChain = Promise.resolve();
    let flushPromise = null;
    const listeners = new Set();
    const now = () => { try { const v = nowFn(); return Number.isFinite(v) ? Math.floor(v) : Date.now(); } catch (_) { return Date.now(); } };
    function emit() {
        const snap = snapshot();
        for (const fn of [...listeners]) { try { fn(snap); } catch (_) { /* listener fault isolated */ } }
    }
    function snapshot() {
        if (!state) return { pending: 0, dead: 0, syncing: false, storageError: false, corrupt: false };
        return {
            pending: state.tasks.length,
            dead: state.dead.length,
            syncing: Boolean(flushPromise),
            storageError: state.storageError === true,
            corrupt: Boolean(state.corrupt),
            nextRetryAt: state.tasks.length
                ? Math.min(...state.tasks.map((t) => t.next_retry_at || 0)) : 0,
        };
    }
    async function load() {
        if (!valid) { state = { tasks: [], dead: [], nextSeq: 1, storageError: true }; return state; }
        if (state) return state;
        if (!loadPromise) {
            loadPromise = (async () => {
                // Corruption is never silently erased: unparseable /
                // wrong-shaped / partially-invalid stored bytes are
                // quarantined verbatim under `<key>:corrupt`, valid
                // tasks are salvaged, snapshot().corrupt flags it for
                // the banner, and the original key is left untouched
                // until recoverCorruption() (or a persist that first
                // re-quarantines) — the old code parsed-or-emptied and
                // the next write destroyed the evidence and the work.
                let parsed = null;
                let rawStored = null;
                let corruptReason = null;
                try {
                    rawStored = await storage.getItem(key);
                    if (typeof rawStored === "string" && rawStored) {
                        if (rawStored.length > MAX_RAW_LEN) corruptReason = "oversized";
                        else {
                            try { parsed = JSON.parse(rawStored); }
                            catch (_) { corruptReason = "unparseable"; }
                        }
                    }
                } catch (_) { corruptReason = "read_failed"; }
                if (!corruptReason && parsed !== null
                    && (typeof parsed !== "object" || Array.isArray(parsed)
                        || (parsed.tasks !== undefined && !Array.isArray(parsed.tasks))
                        || (parsed.dead !== undefined && !Array.isArray(parsed.dead)))) {
                    corruptReason = "wrong_shape";
                }
                const tasksIn = parsed && Array.isArray(parsed.tasks) ? parsed.tasks : [];
                const deadIn = parsed && Array.isArray(parsed.dead) ? parsed.dead : [];
                const seen = new Set();
                const tasks = [];
                let droppedInvalid = 0;
                for (const raw of tasksIn.slice(0, 1000)) {
                    const t = normalizeTask(raw, now());
                    if (!t) { droppedInvalid += 1; continue; }
                    if (seen.has(t.id)) continue;
                    seen.add(t.id); tasks.push(t);
                }
                tasks.sort((a, b) => (a.seq ?? 1e15) - (b.seq ?? 1e15) || a.created_at - b.created_at);
                const dead = [];
                for (const raw of deadIn.slice(0, SYNC_MAX_DEAD)) {
                    const t = normalizeTask(raw, now());
                    if (!t) { droppedInvalid += 1; continue; }
                    if (!seen.has(t.id)) { seen.add(t.id); dead.push(t); }
                }
                if (!corruptReason && droppedInvalid > 0) corruptReason = "invalid_entries";
                state = {
                    tasks, dead,
                    nextSeq: tasks.reduce((m, t) => Math.max(m, (t.seq ?? 0) + 1), 1),
                    storageError: false,
                    corrupt: corruptReason
                        ? { reason: corruptReason, raw: typeof rawStored === "string" ? rawStored : null, quarantined: false }
                        : null,
                };
                if (state.corrupt) await quarantineCorrupt();
                return state;
            })();
        }
        return loadPromise;
    }
    // Quarantine corrupt bytes (bounded copy; truncation is noted,
    // never hidden). One slot per queue: the newest corruption wins,
    // the flag/banner keep it visible until recovery.
    async function quarantineCorrupt() {
        if (!state?.corrupt || state.corrupt.quarantined) return true;
        const raw = typeof state.corrupt.raw === "string" ? state.corrupt.raw : "";
        try {
            await storage.setItem(`${key}:corrupt`, JSON.stringify({
                at: now(), reason: state.corrupt.reason,
                truncated: raw.length > 262144,
                raw: raw.slice(0, 262144),
            }));
            state.corrupt.quarantined = true;
            return true;
        } catch (_) { state.storageError = true; return false; }
    }
    // Serialised durable write; resolves true only when the bytes
    // actually landed (quota failures are reported, never swallowed).
    // A corrupt original is only overwritten after its bytes are
    // quarantined — if quarantine cannot land, the write refuses
    // (visible storage error) instead of erasing silently.
    function persist() {
        const snapshotJson = JSON.stringify({ tasks: state.tasks, dead: state.dead });
        const run = writeChain.then(async () => {
            if (state.corrupt && !state.corrupt.quarantined
                && !(await quarantineCorrupt())) return false;
            try { await storage.setItem(key, snapshotJson); state.storageError = false; return true; }
            catch (_) { state.storageError = true; return false; }
        });
        writeChain = run.then(() => {}, () => {});
        return run;
    }

    async function enqueue(input) {
        if (!valid) return { ok: false, reason: "invalid" };
        await load();
        const raw = input && typeof input === "object" ? { ...input } : {};
        if (!isValidIdempotencyKey(raw.idempotency_key ?? raw.idempotencyKey)) {
            raw.idempotency_key = makeIdempotencyKey(
                typeof raw.kind === "string" ? raw.kind.replace(/_/g, "-") : "sync", now(), random);
        }
        const task = normalizeTask(raw, now());
        if (!task) return { ok: false, reason: "invalid" };
        const existing = state.tasks.find((t) => t.id === task.id)
            || state.dead.find((t) => t.id === task.id);
        if (existing) return { ok: true, task: { ...existing }, deduped: true };
        // Draft saves for the same lane coalesce: only the newest
        // snapshot matters, and replacing our own unsent snapshot is
        // not data loss (the user sees the newer text on screen).
        if (task.kind === "draft_save") {
            const idx = state.tasks.findIndex((t) => t.kind === "draft_save" && t.lane === task.lane);
            if (idx >= 0) {
                const before = state.tasks[idx];
                task.seq = before.seq;
                state.tasks[idx] = task;
                if (!(await persist())) { state.tasks[idx] = before; emit(); return { ok: false, reason: "storage" }; }
                emit();
                return { ok: true, task: { ...task }, coalesced: true };
            }
        }
        if (state.tasks.length >= maxTasks) return { ok: false, reason: "full" };
        task.seq = state.nextSeq;
        state.nextSeq += 1;
        state.tasks.push(task);
        if (!(await persist())) {
            state.tasks = state.tasks.filter((t) => t.id !== task.id);
            emit();
            return { ok: false, reason: "storage" };
        }
        emit();
        return { ok: true, task: { ...task } };
    }

    async function flushOnce(executors, opts = {}) {
        await load();
        const result = { sent: 0, deadLettered: 0, deferred: 0, remaining: state.tasks.length, storageError: false };
        if (!valid || safeGet(opts, "online") === false) { result.deferred = state.tasks.length; return result; }
        const deferHeavy = safeGet(opts, "deferHeavy") === true;
        const blockedLanes = new Set();
        for (const task of [...state.tasks]) {
            if (!state.tasks.some((t) => t.id === task.id)) continue; // purged mid-flush
            if (blockedLanes.has(task.lane)) { result.deferred += 1; continue; }
            if (task.next_retry_at > now()) { blockedLanes.add(task.lane); result.deferred += 1; continue; }
            if (deferHeavy && task.heavy) { blockedLanes.add(task.lane); result.deferred += 1; continue; }
            const exec = executors && safeGet(executors, task.kind);
            if (typeof exec !== "function") { blockedLanes.add(task.lane); result.deferred += 1; continue; }
            let outcome;
            try { outcome = await exec({ ...task, payload: { ...task.payload } }); }
            catch (err) { outcome = { ok: false, error: err }; }
            const ok = outcome === true || safeGet(outcome, "ok") === true;
            if (ok) {
                state.tasks = state.tasks.filter((t) => t.id !== task.id);
                result.sent += 1;
                if (!(await persist())) result.storageError = true;
                continue;
            }
            const err = safeGet(outcome, "error") ?? outcome;
            const permanent = classifySyncError(err) === "permanent"
                || safeGet(outcome, "permanent") === true;
            const current = state.tasks.find((t) => t.id === task.id);
            if (!current) continue;
            current.attempts += 1;
            current.last_error = String(safeGet(err, "code") || safeGet(err, "message") || "sync_failed").slice(0, 200);
            if (permanent || current.attempts >= SYNC_MAX_ATTEMPTS) {
                // Dead-letter: visible, manually retryable/discarded,
                // and the rest of the lane proceeds in this same flush.
                state.tasks = state.tasks.filter((t) => t.id !== task.id);
                if (state.dead.length < SYNC_MAX_DEAD) state.dead.push(current);
                else state.dead[state.dead.length - 1] = current; // cap: newest failure kept, count still shown
                result.deadLettered += 1;
            } else {
                const retryAfterMs = safeGet(outcome, "retryAfterMs") ?? safeGet(err, "retryAfterMs");
                current.next_retry_at = now() + syncRetryDelayMs(current.attempts, { retryAfterMs, random });
                blockedLanes.add(task.lane);
                result.deferred += 1;
            }
            if (!(await persist())) result.storageError = true;
        }
        result.remaining = state.tasks.length;
        emit();
        return result;
    }

    return {
        valid,
        storageKey: key,
        enqueue,
        // Persist executor progress (e.g. an uploaded media_id/url)
        // into the queued task itself, so a retry after a failed
        // send reuses the upload instead of re-uploading — and the
        // local blob is only deleted after the final send succeeds.
        // Merges plain JSON fields into payload; refuses unknown ids
        // and oversized/non-JSON patches. Returns true only when
        // the write landed.
        async updateTaskPayload(id, patch) {
            await load();
            if (!patch || typeof patch !== "object" || Array.isArray(patch)) return false;
            const task = state.tasks.find((t) => t.id === id);
            if (!task) return false;
            let merged;
            try {
                merged = JSON.parse(JSON.stringify({ ...task.payload, ...patch }));
            } catch (_) { return false; }
            if (JSON.stringify(merged).length > MAX_PAYLOAD_BYTES) return false;
            const before = task.payload;
            task.payload = merged;
            if (!(await persist())) { task.payload = before; return false; }
            emit();
            return true;
        },
        async list() { await load(); return state.tasks.map((t) => ({ ...t })); },
        async listDead() { await load(); return state.dead.map((t) => ({ ...t })); },
        async snapshot() { await load(); return snapshot(); },
        subscribe(fn) {
            if (typeof fn !== "function") return () => {};
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        flush(executors, opts) {
            if (flushPromise) return flushPromise;
            flushPromise = flushOnce(executors, opts).finally(() => { flushPromise = null; emit(); });
            emit();
            return flushPromise;
        },
        async retryDead(id) {
            await load();
            const idx = state.dead.findIndex((t) => t.id === id);
            if (idx < 0) return { ok: false, reason: "not_found" };
            if (state.tasks.length >= maxTasks) return { ok: false, reason: "full" };
            const [task] = state.dead.splice(idx, 1);
            task.attempts = 0; task.next_retry_at = 0; task.last_error = null;
            task.seq = state.nextSeq; state.nextSeq += 1;
            state.tasks.push(task);
            if (!(await persist())) return { ok: false, reason: "storage" };
            emit();
            return { ok: true, task: { ...task } };
        },
        async discardDead(id) {
            await load();
            const before = state.dead.length;
            state.dead = state.dead.filter((t) => t.id !== id);
            if (state.dead.length === before) return false;
            await persist(); emit();
            return true;
        },
        corruption() {
            return state?.corrupt
                ? { corrupt: true, reason: state.corrupt.reason, quarantined: state.corrupt.quarantined }
                : { corrupt: false, reason: null, quarantined: false };
        },
        // User-acknowledged recovery: salvaged state becomes the
        // stored state, the corrupt flag clears, and the quarantine
        // copy is RETAINED for inspection (logout purge removes it).
        async recoverCorruption() {
            await load();
            if (!state.corrupt) return { ok: true, recovered: false };
            if (!(await quarantineCorrupt())) return { ok: false, reason: "storage" };
            if (!(await persist())) return { ok: false, reason: "storage" };
            state.corrupt = null;
            emit();
            return { ok: true, recovered: true };
        },
        async purge() {
            await load();
            state.tasks = []; state.dead = []; state.corrupt = null;
            try { await storage.removeItem(key); } catch (_) { await persist(); }
            try { await storage.removeItem(`${key}:corrupt`); } catch (_) { /* purge best-effort */ }
            emit();
        },
    };
}

// ---- Public read cache (listings/search/detail snapshots) ----
// Public data only: private/auth paths are refused, entries carry an
// updated_at stamp, expire by TTL, and evict LRU past entry/byte caps.
const PRIVATE_PATH_RE = /^\/(admin|login|register|profile|chat|post|settings|notifications|notification-mutes|favorites|my-|seller|auth|verify|forgot|reset|offers|following|follow|watchlist|watches|saved|hidden-listings|buy-requests|viewings|price-alerts|support|compare\/set|users\/me|account|barter|blocks|bundle-offers|coins|deal-|economy|inbox|inspections|job-applications|listing-offers|media|push|referral|rental-requests|reports|reservations|ai\/(assistant|buying-agent)|listings\/(me|recent|reconfirm-due|drafts)|search\/(saved|history|save)|collections\/mine|trust\/badges|giveaway\/claims)/;
export function isPublicCacheablePath(path) {
    if (typeof path !== "string" || path.length > 512) return false;
    const p = path.replace(/^\/(sa|ae|kw|qa|bh|om|eg)(?=\/|$)/, "") || "/";
    if (!p.startsWith("/") || p.startsWith("//")) return false;
    if (/[?#].*(token|password|otp|secret)/i.test(p)) return false;
    return !PRIVATE_PATH_RE.test(p);
}
export function createPublicCache(options = {}) {
    const storage = safeGet(options, "storage");
    // Entries are stamped with the browsing country they were fetched
    // under: a snapshot cached in one market must never be served in
    // another. No valid country = fail closed (nothing cached).
    const rawCacheCountry = cleanCountry(safeGet(options, "countryCode"));
    const cacheCountry = ["sa", "ae", "kw", "qa", "bh", "om", "eg"]
        .includes(rawCacheCountry) ? rawCacheCountry : null;
    const ttlMs = Number.isFinite(safeGet(options, "ttlMs")) ? options.ttlMs : PUBLIC_CACHE_TTL_MS;
    const maxEntries = Number.isFinite(safeGet(options, "maxEntries")) ? options.maxEntries : PUBLIC_CACHE_MAX_ENTRIES;
    const maxBytes = Number.isFinite(safeGet(options, "maxBytes")) ? options.maxBytes : PUBLIC_CACHE_MAX_BYTES;
    const nowFn = typeof safeGet(options, "now") === "function" ? options.now : () => Date.now();
    const KEY = "hp_public_cache_v1";
    let entries = null;
    let corrupt = null;
    async function load() {
        if (entries) return entries;
        entries = [];
        let raw = null;
        try {
            raw = await storage.getItem(KEY);
            if (typeof raw === "string" && raw) {
                const parsed = raw.length <= MAX_RAW_LEN ? JSON.parse(raw) : null;
                if (Array.isArray(parsed)) {
                    const valid = parsed.filter((e) => e && isPublicCacheablePath(e.path)
                        && Number.isFinite(e.updated_at) && typeof e.body === "string");
                    if (valid.length !== parsed.length) corrupt = "invalid_entries";
                    entries = valid.filter((e) => e.country === cacheCountry);
                } else corrupt = "wrong_shape";
            }
        } catch (_) { entries = []; corrupt = "unparseable"; }
        if (corrupt && typeof raw === "string" && raw) {
            // Public data is re-fetchable, but the corrupt bytes are
            // still quarantined, not silently overwritten.
            try {
                await storage.setItem(`${KEY}:corrupt`, JSON.stringify({
                    at: nowFn(), reason: corrupt,
                    truncated: raw.length > 262144, raw: raw.slice(0, 262144),
                }));
            } catch (_) { /* quarantine best-effort for public cache */ }
        }
        return entries;
    }
    async function persist() {
        try { await storage.setItem(KEY, JSON.stringify(entries)); return true; }
        catch (_) { return false; }
    }
    return {
        async put(path, body) {
            if (!cacheCountry || !isPublicCacheablePath(path) || typeof body !== "string" || body.length > maxBytes) {
                return { ok: false, reason: "not_public" };
            }
            await load();
            const nowMs = nowFn();
            entries = entries.filter((e) => e.path !== path);
            entries.push({ path, country: cacheCountry, body, updated_at: nowMs, bytes: body.length });
            // LRU eviction is safe here: public snapshots are re-fetchable.
            while (entries.length > maxEntries
                || entries.reduce((s, e) => s + e.bytes, 0) > maxBytes) entries.shift();
            return { ok: await persist(), updated_at: nowMs };
        },
        async get(path) {
            if (!cacheCountry || !isPublicCacheablePath(path)) return null;
            await load();
            const idx = entries.findIndex((e) => e.path === path);
            if (idx < 0) return null;
            const [entry] = entries.splice(idx, 1);
            entries.push(entry); // LRU touch
            const age = nowFn() - entry.updated_at;
            return { body: entry.body, updated_at: entry.updated_at, stale: age > ttlMs, age_ms: age };
        },
        corruption() { return corrupt ? { corrupt: true, reason: corrupt } : { corrupt: false, reason: null }; },
        async clear() {
            entries = []; corrupt = null;
            try { await storage.removeItem(KEY); } catch (_) {}
            try { await storage.removeItem(`${KEY}:corrupt`); } catch (_) {}
        },
    };
}

// ---- Network quality / data saver ----
export function classifyNetwork(input = {}) {
    const online = safeGet(input, "online");
    const reachable = safeGet(input, "isInternetReachable");
    const effectiveType = safeGet(input, "effectiveType");
    const type = safeGet(input, "type");
    const saveData = safeGet(input, "saveData") === true;
    const manual = safeGet(input, "manualDataSaver") === true;
    const rtt = safeGet(input, "rtt");
    const downlink = safeGet(input, "downlink");
    let state = "online";
    if (online === false || reachable === false) state = "offline";
    else if (["slow-2g", "2g"].includes(effectiveType) || type === "cellular" && effectiveType === "3g"
        || (Number.isFinite(rtt) && rtt >= 1000)
        || (Number.isFinite(downlink) && downlink > 0 && downlink < 0.5)) state = "weak";
    else if (effectiveType === "3g") state = "weak";
    const dataSaver = saveData || manual || state === "weak";
    return {
        state,
        dataSaver,
        imageQuality: dataSaver ? "thumb" : "full",
        prefetch: !dataSaver && state === "online",
        autoplay: !dataSaver && state === "online",
        deferHeavyUpload: dataSaver,
    };
}

// Banner state derivation shared by web/mobile banners.
export function deriveSyncBanner(input = {}) {
    const network = safeGet(input, "network") || "online";
    const pending = Number.isFinite(safeGet(input, "pending")) ? input.pending : 0;
    const dead = Number.isFinite(safeGet(input, "dead")) ? input.dead : 0;
    if (safeGet(input, "corrupt") === true) return { state: "storage_corrupt", pending, dead };
    if (safeGet(input, "storageError") === true) return { state: "storage_error", pending, dead };
    if (dead > 0) return { state: "dead_letter", pending, dead };
    if (network === "offline") return { state: "offline", pending, dead };
    if (safeGet(input, "syncing") === true && pending > 0) return { state: "syncing", pending, dead };
    if (pending > 0) return { state: "pending", pending, dead };
    if (network === "weak") return { state: "weak", pending, dead };
    return { state: "online", pending, dead };
}
