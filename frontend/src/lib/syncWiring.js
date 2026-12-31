// S21 — global sync coordinator (web). One engine per signed-in
// (country, user); drains the unified outbox AND every legacy
// per-conversation chat queue for that account, on app start,
// `online`, tab foreground, and a backoff timer — not only when the
// owning screen happens to be open (audit 06h gap 1).
import api from "./api";
import { uploadSignedFile } from "./signedUpload";
import { getMediaBlob, deleteMediaBlob, clearMediaBlobs } from "./mediaBlobStore";
import { createChatOfflineQueue } from "./chatOfflineQueue";
import {
    createSyncEngine, classifyNetwork, deriveSyncBanner,
    purgePrivateKeys, syncStorageKey,
} from "./syncEngine";

const storageAdapter = {
    getItem: (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } },
    setItem: (k, v) => { localStorage.setItem(k, v); },
    removeItem: (k) => { try { localStorage.removeItem(k); } catch (_) {} },
    keys: () => {
        const out = [];
        try { for (let i = 0; i < localStorage.length; i += 1) out.push(localStorage.key(i)); } catch (_) {}
        return out.filter(Boolean);
    },
};

let engine = null;
let identity = null; // { userId, countryCode }
let timer = null;
let bound = false;
let manualDataSaver = false;
try { manualDataSaver = localStorage.getItem("hp_data_saver") === "1"; } catch (_) {}
const listeners = new Set();
let lastSnapshot = { state: "online", pending: 0, dead: 0, network: "online", dataSaver: manualDataSaver };

export function currentNetwork() {
    let conn = null;
    try { conn = navigator.connection || null; } catch (_) {}
    return classifyNetwork({
        online: typeof navigator === "undefined" ? null : navigator.onLine,
        effectiveType: conn?.effectiveType,
        saveData: conn?.saveData === true,
        rtt: conn?.rtt,
        downlink: conn?.downlink,
        manualDataSaver,
    });
}
export function setManualDataSaver(on) {
    manualDataSaver = on === true;
    try { localStorage.setItem("hp_data_saver", manualDataSaver ? "1" : "0"); } catch (_) {}
    refreshSnapshot();
    if (!manualDataSaver) flushSyncNow();
}
export function isDataSaverOn() { return currentNetwork().dataSaver; }

async function refreshSnapshot() {
    const net = currentNetwork();
    let pending = 0; let dead = 0; let syncing = false; let storageError = false;
    if (engine) {
        const s = await engine.snapshot();
        pending = s.pending; dead = s.dead; syncing = s.syncing; storageError = s.storageError;
    }
    // Legacy chat queues count toward pending/dead too.
    if (identity) {
        for (const key of legacyChatKeys()) {
            try {
                const raw = JSON.parse(localStorage.getItem(key) || "[]");
                if (Array.isArray(raw)) pending += raw.length;
                const rawDead = JSON.parse(localStorage.getItem(`${key}:dead`) || "[]");
                if (Array.isArray(rawDead)) dead += rawDead.length;
            } catch (_) {}
        }
    }
    const banner = deriveSyncBanner({ network: net.state, pending, dead, syncing, storageError });
    lastSnapshot = { ...banner, network: net.state, dataSaver: net.dataSaver };
    for (const fn of [...listeners]) { try { fn(lastSnapshot); } catch (_) {} }
    return lastSnapshot;
}
export function subscribeSync(fn) {
    if (typeof fn !== "function") return () => {};
    listeners.add(fn);
    try { fn(lastSnapshot); } catch (_) {}
    return () => listeners.delete(fn);
}
export function getSyncSnapshot() { return lastSnapshot; }

function legacyChatKeys() {
    if (!identity) return [];
    const enc = encodeURIComponent(String(identity.userId)).replace(/_/g, "%5F");
    // Every country segment for THIS user: queues minted while the
    // key carried the browsing country must still drain under the
    // account (the user id in the key is the ownership fence; the
    // server scopes chat by account country regardless).
    const re = new RegExp(`^hp_chat_outbox_[a-z]{2}_u${enc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}_`);
    return storageAdapter.keys().filter((k) => re.test(k) && !k.endsWith(":dead") && !k.endsWith("_fallback"));
}

const executors = {
    async chat_text(task) {
        const p = task.payload;
        await api.post("/chat/send", {
            receiver_id: p.receiver_id,
            listing_id: p.listing_id || null,
            kind: "text",
            text: p.text || "",
            reply_to: p.reply_to ? { id: p.reply_to } : null,
            client_message_id: task.idempotency_key,
        });
        return { ok: true };
    },
    async chat_media(task) {
        const p = task.payload;
        let mediaId = p.media_id || null;
        let kind = p.kind || "image";
        if (!mediaId && task.blob_ref) {
            const rec = await getMediaBlob(task.blob_ref);
            if (!rec) { const e = new Error("media_blob_missing"); e.permanent = true; throw e; }
            const file = new File([rec.blob], rec.name || "media", { type: rec.type || rec.blob.type });
            const out = await uploadSignedFile({
                api, file, kind, scope: "chat",
                durationMs: p.duration_ms || undefined,
            });
            mediaId = out.media?.id || null;
            if (!mediaId) throw new Error("upload_failed");
            await deleteMediaBlob(task.blob_ref);
        }
        await api.post("/chat/send", {
            receiver_id: p.receiver_id,
            listing_id: p.listing_id || null,
            kind: p.location ? "location" : kind,
            text: p.text || "",
            media_id: mediaId,
            location: p.location || null,
            reply_to: p.reply_to ? { id: p.reply_to } : null,
            client_message_id: task.idempotency_key,
        });
        return { ok: true };
    },
    async media_upload(task) {
        const p = task.payload;
        const rec = task.blob_ref ? await getMediaBlob(task.blob_ref) : null;
        if (!rec) { const e = new Error("media_blob_missing"); e.permanent = true; throw e; }
        const file = new File([rec.blob], rec.name || "media", { type: rec.type || rec.blob.type });
        const out = await uploadSignedFile({
            api, file, kind: p.kind || "image", scope: p.scope || "listing",
            width: p.width || undefined, height: p.height || undefined,
            durationMs: p.duration_ms || undefined,
        });
        await deleteMediaBlob(task.blob_ref);
        // Attach the landed URL to the local draft snapshot so the
        // resumed draft shows the photo even before a server save.
        if (p.local_draft_key && out.url) {
            try {
                const snap = JSON.parse(localStorage.getItem(p.local_draft_key) || "null");
                if (snap && snap.form) {
                    const field = (p.kind === "video") ? "videos" : "images";
                    const arr = Array.isArray(snap.form[field]) ? snap.form[field] : [];
                    if (!arr.includes(out.url)) snap.form[field] = [...arr, out.url];
                    localStorage.setItem(p.local_draft_key, JSON.stringify(snap));
                }
            } catch (_) {}
        }
        try { window.dispatchEvent(new CustomEvent("shaary:media-uploaded", { detail: { url: out.url, taskId: task.id } })); } catch (_) {}
        return { ok: true };
    },
    async draft_save(task) {
        const p = task.payload;
        let meta = null;
        if (p.draft_id) {
            const { data } = await api.put(`/users/me/listing-drafts/${p.draft_id}`, {
                payload: p.draft_payload, base_version: p.base_version,
                country_code: p.country_code || undefined,
            });
            meta = { id: p.draft_id, version: data?.version };
        } else {
            const { data } = await api.post("/users/me/listing-drafts", {
                kind: p.kind || "create", listing_id: p.listing_id || undefined,
                country_code: p.country_code || undefined, payload: p.draft_payload,
            });
            meta = { id: data?.id, version: data?.version };
        }
        if (p.local_draft_key && meta?.id) {
            try {
                const snap = JSON.parse(localStorage.getItem(p.local_draft_key) || "null");
                if (snap) { snap.meta = meta; localStorage.setItem(p.local_draft_key, JSON.stringify(snap)); }
            } catch (_) {}
        }
        return { ok: true };
    },
    async publish(task) {
        const p = task.payload;
        let draftId = p.draft_id;
        if (!draftId && p.local_draft_key) {
            try {
                const snap = JSON.parse(localStorage.getItem(p.local_draft_key) || "null");
                draftId = snap?.meta?.id || null;
            } catch (_) {}
        }
        if (!draftId) throw new Error("draft_not_saved_yet"); // transient: draft_save lane-mate may still land
        await api.post(`/users/me/listing-drafts/${draftId}/publish`, {
            idempotency_key: task.idempotency_key,
            ...(p.auction ? { auction: p.auction } : {}),
            ...(p.defects_declaration ? { defects_declaration: p.defects_declaration } : {}),
        });
        if (p.local_draft_key) { try { localStorage.removeItem(p.local_draft_key); } catch (_) {} }
        try { window.dispatchEvent(new CustomEvent("shaary:published", { detail: { taskId: task.id } })); } catch (_) {}
        return { ok: true };
    },
};

async function drainLegacyChatQueues() {
    let sent = 0;
    for (const key of legacyChatKeys()) {
        const q = createChatOfflineQueue({ storage: storageAdapter, storageKey: key });
        const r = await q.flush(async (payload) => {
            await api.post("/chat/send", {
                ...payload,
                reply_to: payload.reply_to ? { id: payload.reply_to } : null,
            });
            return true;
        });
        sent += r.sent || 0;
    }
    return sent;
}

export async function flushSyncNow() {
    if (!engine) return { sent: 0, remaining: 0 };
    const net = currentNetwork();
    if (net.state === "offline") { await refreshSnapshot(); return { sent: 0, remaining: lastSnapshot.pending, skipped: "offline" }; }
    const result = await engine.flush(executors, {
        online: true, deferHeavy: net.deferHeavyUpload,
    });
    try { await drainLegacyChatQueues(); } catch (_) {}
    await refreshSnapshot();
    scheduleRetry();
    return result;
}
function scheduleRetry() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!engine) return;
    engine.snapshot().then((s) => {
        if (!s.pending) return;
        const due = s.nextRetryAt && s.nextRetryAt > Date.now()
            ? s.nextRetryAt - Date.now() : 15000;
        timer = setTimeout(() => { flushSyncNow().catch(() => {}); },
            Math.min(Math.max(due, 1000), 120000));
    }).catch(() => {});
}

export function startSyncCoordinator({ userId, countryCode } = {}) {
    if (!userId || !countryCode) { stopSyncCoordinator(); return null; }
    if (identity && String(identity.userId) === String(userId)
        && String(identity.countryCode).toLowerCase() === String(countryCode).toLowerCase()
        && engine) return engine;
    identity = { userId, countryCode };
    engine = createSyncEngine({ storage: storageAdapter, countryCode, userId });
    engine.subscribe(() => { refreshSnapshot().catch(() => {}); });
    if (!bound && typeof window !== "undefined") {
        bound = true;
        window.addEventListener("online", () => { flushSyncNow().catch(() => {}); });
        window.addEventListener("offline", () => { refreshSnapshot().catch(() => {}); });
        document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "visible") flushSyncNow().catch(() => {});
        });
        window.addEventListener("focus", () => { flushSyncNow().catch(() => {}); });
        try {
            navigator.connection?.addEventListener?.("change", () => {
                refreshSnapshot().catch(() => {});
                flushSyncNow().catch(() => {});
            });
        } catch (_) {}
        // Background Sync where available: ask the SW to wake us.
        try {
            navigator.serviceWorker?.ready?.then((reg) => reg.sync?.register("shaary-sync")).catch(() => {});
            navigator.serviceWorker?.addEventListener?.("message", (e) => {
                if (e.data?.type === "shaary:sync-wake") flushSyncNow().catch(() => {});
            });
        } catch (_) {}
    }
    refreshSnapshot().catch(() => {});
    flushSyncNow().catch(() => {});
    return engine;
}
export function stopSyncCoordinator() {
    engine = null; identity = null;
    if (timer) { clearTimeout(timer); timer = null; }
}
export async function enqueueSyncTask(task) {
    if (!engine) return { ok: false, reason: "no_session" };
    const r = await engine.enqueue(task);
    await refreshSnapshot();
    if (r.ok) flushSyncNow().catch(() => {});
    return r;
}
export async function listDeadSyncTasks() {
    return engine ? engine.listDead() : [];
}
export async function retryDeadSyncTask(id) {
    if (!engine) return { ok: false, reason: "no_session" };
    const r = await engine.retryDead(id);
    await refreshSnapshot();
    if (r.ok) flushSyncNow().catch(() => {});
    return r;
}
export async function discardDeadSyncTask(id) {
    if (!engine) return false;
    const task = (await engine.listDead()).find((t) => t.id === id);
    const ok = await engine.discardDead(id);
    if (ok && task?.blob_ref) await deleteMediaBlob(task.blob_ref);
    await refreshSnapshot();
    return ok;
}
// Logout on a shared device: no private residue may survive —
// outbox, dead letters, chat queues, draft snapshots, contact,
// pending actions and media blobs, for every account.
export async function purgePrivateDataOnLogout() {
    stopSyncCoordinator();
    const removed = await purgePrivateKeys(storageAdapter);
    await clearMediaBlobs();
    try {
        navigator.serviceWorker?.controller?.postMessage({ type: "shaary:purge-private" });
    } catch (_) {}
    lastSnapshot = { state: "online", pending: 0, dead: 0, network: currentNetwork().state, dataSaver: manualDataSaver };
    for (const fn of [...listeners]) { try { fn(lastSnapshot); } catch (_) {} }
    return removed;
}
export { syncStorageKey };
