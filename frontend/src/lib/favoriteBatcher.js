// S15: one check-batch request per card grid instead of one
// /check per card. Cards register their id; a microtask flush
// coalesces everything mounted in the same tick.
import api from "@/lib/api";

let pending = new Map();
let scheduled = false;
const cache = new Map();
// Cache is per-account (mobile listingFlags parity): the first call
// under a different user id drops everything cached before, so one
// account's favorite hearts never render for the next account on a
// shared device. Guest (no id) is its own owner.
let cacheOwnerId = null;
function claimCache(userId) {
    const owner = userId == null ? "" : String(userId);
    if (cacheOwnerId !== owner) {
        cacheOwnerId = owner;
        cache.clear();
        const queued = pending;
        pending = new Map();
        for (const resolvers of queued.values()) {
            for (const resolve of resolvers) resolve(false);
        }
    }
}

function flush() {
    scheduled = false;
    const batch = pending;
    pending = new Map();
    const allIds = [...batch.keys()];
    if (!allIds.length) return;
    // Discover audit: slicing to the server cap (100) dropped every
    // waiter past it -- their promises never settled, so hearts on
    // a long home/search grid (100+ mounted cards) hung forever.
    // Chunk like the mobile batcher instead of truncating.
    for (let i = 0; i < allIds.length; i += 100) {
        flushChunk(batch, allIds.slice(i, i + 100));
    }
}

function flushChunk(batch, ids) {
    const ownerAtFlush = cacheOwnerId;
    api.get("/favorites/check-batch", { params: { ids: ids.join(",") } })
        .then(({ data }) => {
            const checks = data && typeof data.checks === "object" && data.checks
                ? data.checks : {};
            const favorited = new Set(Array.isArray(data?.favorited_ids)
                ? data.favorited_ids : []);
            for (const id of ids) {
                const value = Boolean(checks[id] ?? favorited.has(id));
                // Account switched mid-flight: never cache the old
                // account's hearts under the new owner.
                if (cacheOwnerId === ownerAtFlush) cache.set(id, value);
                for (const resolve of batch.get(id) || []) resolve(value);
            }
        })
        .catch(() => {
            for (const id of ids) {
                for (const resolve of batch.get(id) || []) resolve(false);
            }
        });
}

export function checkFavoriteBatched(id, userId) {
    claimCache(userId);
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

export function setFavoriteCached(id, value, userId) {
    claimCache(userId);
    if (typeof id === "string" && id) cache.set(id, Boolean(value));
}

export function clearFavoriteCache() {
    cacheOwnerId = null;
    cache.clear();
    const queued = pending;
    pending = new Map();
    for (const resolvers of queued.values()) {
        for (const resolve of resolvers) resolve(false);
    }
}
