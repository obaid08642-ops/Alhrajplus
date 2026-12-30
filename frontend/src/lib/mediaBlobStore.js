// S21 — durable media blobs (web): a picked photo/voice/video that
// could not upload yet must survive tab close / app kill. Blobs live
// in IndexedDB (localStorage cannot hold Files); the sync outbox
// task references the blob id. Logout purge clears the whole store.
const DB_NAME = "shaary-media-blobs";
const STORE = "blobs";
export const MAX_BLOB_BYTES = 80 * 1024 * 1024;

function openDb() {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === "undefined") { reject(new Error("idb_unavailable")); return; }
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error("idb_error"));
    });
}
async function tx(mode, run) {
    const db = await openDb();
    try {
        return await new Promise((resolve, reject) => {
            const t = db.transaction(STORE, mode);
            const store = t.objectStore(STORE);
            let out;
            try { out = run(store); } catch (e) { reject(e); return; }
            t.oncomplete = () => resolve(out && out.result !== undefined ? out.result : out);
            t.onerror = () => reject(t.error || new Error("idb_error"));
            t.onabort = () => reject(t.error || new Error("idb_aborted"));
        });
    } finally { try { db.close(); } catch (_) {} }
}
export async function putMediaBlob(id, blob, meta = {}) {
    if (typeof id !== "string" || !id || id.length > 200) return { ok: false, reason: "invalid" };
    if (!blob || typeof blob.size !== "number" || blob.size <= 0) return { ok: false, reason: "invalid" };
    if (blob.size > MAX_BLOB_BYTES) return { ok: false, reason: "too_large" };
    try {
        await tx("readwrite", (s) => s.put({
            blob, type: typeof blob.type === "string" ? blob.type : "",
            name: typeof meta.name === "string" ? meta.name.slice(0, 200) : "",
            saved_at: Date.now(),
        }, id));
        // Ask the browser not to evict under storage pressure.
        try { await navigator.storage?.persist?.(); } catch (_) {}
        return { ok: true };
    } catch (_) { return { ok: false, reason: "storage" }; }
}
export async function getMediaBlob(id) {
    try {
        const rec = await tx("readonly", (s) => s.get(id));
        if (!rec || !rec.blob) return null;
        return { blob: rec.blob, type: rec.type || rec.blob.type || "", name: rec.name || "" };
    } catch (_) { return null; }
}
export async function deleteMediaBlob(id) {
    try { await tx("readwrite", (s) => s.delete(id)); return true; } catch (_) { return false; }
}
export async function clearMediaBlobs() {
    try { await tx("readwrite", (s) => s.clear()); return true; } catch (_) { return false; }
}
export async function listMediaBlobIds() {
    try {
        const keys = await tx("readonly", (s) => s.getAllKeys());
        return Array.isArray(keys) ? keys.filter((k) => typeof k === "string") : [];
    } catch (_) { return []; }
}
