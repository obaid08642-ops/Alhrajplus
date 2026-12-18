// Batched per-user listing flags (favorite / hidden) for card grids.
//
// Before: every mounted ListingCard fired its own
// GET /favorites/{id}/check (20-card grid = 20 requests for a
// logged-in user). Now checks that arrive within a short window
// are coalesced into one GET /favorites/check-batch?ids=... (same
// for /hidden-listings/check-batch), and results are cached
// briefly so duplicate cards / quick remounts do not refetch.
//
// Behaviour preserved from the per-card checks:
// - guest (no user id): resolves false, no request is made;
// - any request error: resolves false and is NOT cached, so the
//   next mount retries exactly like the old per-card check;
// - toggles call setFavoriteCached/setHiddenCached so the cache
//   never contradicts a change the user just made in this app.
// The short TTL bounds staleness from changes made elsewhere
// (web, another device) that do not update this cache; the
// detail screen shares this cache and updates it on toggle.
import api from "./api";

export const FLAG_BATCH_WINDOW_MS = 30;
export const FLAG_BATCH_MAX_IDS = 100;
export const FLAG_CACHE_TTL_MS = 15000;

/**
 * Pure coalescing batcher (injectable fetch + clock for tests).
 * fetchBatch(ids) must resolve to an iterable of the ids that are
 * "on" (favorited/hidden); ids not returned resolve false.
 */
export function createFlagBatcher(fetchBatch, {
  windowMs = FLAG_BATCH_WINDOW_MS,
  maxIds = FLAG_BATCH_MAX_IDS,
  ttlMs = FLAG_CACHE_TTL_MS,
  now = () => Date.now(),
  schedule = (fn, ms) => setTimeout(fn, ms),
} = {}) {
  const cache = new Map(); // id -> { value, expiresAt }
  const pending = new Map(); // id -> [resolve]
  let timer = null;

  const flush = () => {
    timer = null;
    const ids = [...pending.keys()];
    const waiters = new Map(pending);
    pending.clear();
    for (let i = 0; i < ids.length; i += maxIds) {
      const chunk = ids.slice(i, i + maxIds);
      Promise.resolve()
        .then(() => fetchBatch(chunk))
        .then((onIds) => {
          const on = new Set(onIds || []);
          for (const id of chunk) {
            const value = on.has(id);
            cache.set(id, { value, expiresAt: now() + ttlMs });
            for (const resolve of waiters.get(id)) resolve(value);
          }
        })
        .catch(() => {
          // Error = false, uncached (next mount retries).
          for (const id of chunk) {
            for (const resolve of waiters.get(id)) resolve(false);
          }
        });
    }
  };

  return {
    check(id) {
      if (!id) return Promise.resolve(false);
      const hit = cache.get(id);
      if (hit && hit.expiresAt > now()) return Promise.resolve(hit.value);
      return new Promise((resolve) => {
        const list = pending.get(id);
        if (list) list.push(resolve);
        else pending.set(id, [resolve]);
        if (timer === null) timer = schedule(flush, windowMs);
      });
    },
    setCached(id, value) {
      if (id) cache.set(id, { value: !!value, expiresAt: now() + ttlMs });
    },
    clear() {
      cache.clear();
    },
  };
}

const favoriteBatcher = createFlagBatcher(async (ids) => {
  const { data } = await api.get("/favorites/check-batch", {
    params: { ids: ids.join(",") },
  });
  return data?.favorited_ids || [];
});

const hiddenBatcher = createFlagBatcher(async (ids) => {
  const { data } = await api.get("/hidden-listings/check-batch", {
    params: { ids: ids.join(",") },
  });
  return data?.hidden_ids || [];
});

// Cache is per-account: the first call under a different user id
// (login/logout/account switch) drops everything cached before.
let cacheOwnerId = null;
function claimCache(userId) {
  if (cacheOwnerId !== userId) {
    cacheOwnerId = userId;
    favoriteBatcher.clear();
    hiddenBatcher.clear();
  }
}

export function checkFavorite(userId, listingId) {
  if (!userId || !listingId) return Promise.resolve(false);
  claimCache(userId);
  return favoriteBatcher.check(listingId);
}

export function setFavoriteCached(userId, listingId, value) {
  if (!userId || !listingId) return;
  claimCache(userId);
  favoriteBatcher.setCached(listingId, value);
}

export function checkHidden(userId, listingId) {
  if (!userId || !listingId) return Promise.resolve(false);
  claimCache(userId);
  return hiddenBatcher.check(listingId);
}

export function setHiddenCached(userId, listingId, value) {
  if (!userId || !listingId) return;
  claimCache(userId);
  hiddenBatcher.setCached(listingId, value);
}
