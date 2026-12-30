// S15: one check-batch request per card grid instead of one
// /check per card. Cards register their id; a microtask flush
// coalesces everything mounted in the same tick.
import api from "@/lib/api";

let pending = new Map();
let scheduled = false;
const cache = new Map();

function flush() {
    scheduled = false;
    const batch = pending;
    pending = new Map();
    const ids = [...batch.keys()].slice(0, 100);
    if (!ids.length) return;
    api.get("/favorites/check-batch", { params: { ids: ids.join(",") } })
        .then(({ data }) => {
            const checks = data && typeof data.checks === "object" && data.checks
                ? data.checks : {};
            const favorited = new Set(Array.isArray(data?.favorited_ids)
                ? data.favorited_ids : []);
            for (const id of ids) {
                const value = Boolean(checks[id] ?? favorited.has(id));
                cache.set(id, value);
                for (const resolve of batch.get(id) || []) resolve(value);
            }
        })
        .catch(() => {
            for (const id of ids) {
                for (const resolve of batch.get(id) || []) resolve(false);
            }
        });
}

export function checkFavoriteBatched(id) {
    const clean = typeof id === "string" ? id.trim().slice(0, 128) : "";
    if (!clean) return Promise.resolve(false);
    if (cache.has(clean)) return Promise.resolve(cache.get(clean));
    return new Promise((resolve) => {
        const list = pending.get(clean) || [];
        list.push(resolve);
        pending.set(clean, list);
        if (!scheduled) {
            scheduled = true;
            setTimeout(flush, 0);
        }
    });
}

export function setFavoriteCached(id, value) {
    if (typeof id === "string" && id) cache.set(id, Boolean(value));
}

export function clearFavoriteCache() {
    cache.clear();
}
