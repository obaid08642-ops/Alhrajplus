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

// Ids are strings on the wire. A malformed id (object, boolean,
// blank/padded string) used to be sent verbatim ("[object Object]"
// in the ids param) and cached under a key no later check could
// hit, while a numeric id never matched the string id the backend
// returns. Normalize once: trimmed non-blank string, or a positive
// safe-integer number as its string form; anything else is no id.
function normalizeId(value) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    return String(value);
  }
  return null;
}

// Option values outside their sane range are malformed config, not
// intent: maxIds 0/negative looped forever in flush, a fractional
// maxIds fetched empty chunks and never resolved, a huge windowMs
// hung every check, and ttlMs Infinity cached flags forever,
// defeating the TTL bound above. Fall back to the defaults.
function saneMs(value, fallback, max) {
  return typeof value === "number" && Number.isFinite(value)
    && value >= 0 && value <= max ? value : fallback;
}

/**
 * Pure coalescing batcher (injectable fetch + clock for tests).
 * fetchBatch(ids) must resolve to an array (or Set) of the ids that
 * are "on" (favorited/hidden); ids not returned resolve false.
 */
export function createFlagBatcher(fetchBatch, options) {
  const opts = options && typeof options === "object" ? options : {};
  const windowMs = saneMs(opts.windowMs, FLAG_BATCH_WINDOW_MS, 5000);
  const ttlMs = saneMs(opts.ttlMs, FLAG_CACHE_TTL_MS, 3600000);
  const maxIds = Number.isSafeInteger(opts.maxIds) && opts.maxIds > 0
    ? Math.min(opts.maxIds, 1000) : FLAG_BATCH_MAX_IDS;
  const nowFn = typeof opts.now === "function" ? opts.now : () => Date.now();
  const scheduleFn = typeof opts.schedule === "function"
    ? opts.schedule : (fn, ms) => setTimeout(fn, ms);
  // A throwing/NaN clock must not reject or uncache every check.
  const now = () => {
    try {
      const value = nowFn();
      return typeof value === "number" && Number.isFinite(value)
        ? value : Date.now();
    } catch (_) {
      return Date.now();
    }
  };

  const cache = new Map(); // id -> { value, expiresAt }
  const pending = new Map(); // id -> [resolve]
  let timer = null;
  // Bumped by clear(): a flush/fetch started before an account
  // switch must neither fetch under the new account's auth nor
  // cache the old account's flags where the new account reads them.
  let generation = 0;

  const flush = (gen) => {
    if (gen !== generation) return; // stale timer from before clear()
    timer = null;
    const ids = [...pending.keys()];
    const waiters = new Map(pending);
    pending.clear();
    for (let i = 0; i < ids.length; i += maxIds) {
      const chunk = ids.slice(i, i + maxIds);
      Promise.resolve()
        .then(() => fetchBatch(chunk))
        .then((onIds) => {
          // Only an array/Set of ids is a result. A string result
          // ("a") used to become a Set of characters and report a
          // false favorite; anything else is an error: false,
          // uncached, next mount retries.
          if (!Array.isArray(onIds) && !(onIds instanceof Set)) {
            throw new Error("malformed flag batch result");
          }
          const on = new Set();
          for (const raw of onIds) {
            const id = normalizeId(raw);
            if (id) on.add(id);
          }
          for (const id of chunk) {
            const value = on.has(id);
            if (gen === generation) {
              cache.set(id, { value, expiresAt: now() + ttlMs });
            }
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
    check(rawId) {
      const id = normalizeId(rawId);
      if (!id) return Promise.resolve(false);
      const hit = cache.get(id);
      if (hit && hit.expiresAt > now()) return Promise.resolve(hit.value);
      return new Promise((resolve) => {
        const list = pending.get(id);
        if (list) list.push(resolve);
        else pending.set(id, [resolve]);
        if (timer === null) {
          const gen = generation;
          try {
            timer = scheduleFn(() => flush(gen), windowMs);
          } catch (_) {
            // No working timer: flush now instead of rejecting a
            // check callers treat as never-throwing.
            timer = null;
            flush(gen);
          }
        }
      });
    },
    setCached(rawId, value) {
      const id = normalizeId(rawId);
      if (id) cache.set(id, { value: !!value, expiresAt: now() + ttlMs });
    },
    clear() {
      generation += 1;
      cache.clear();
      // Pending checks belong to the previous owner: resolve them
      // false (guest/error semantics) instead of fetching them
      // under whoever owns the cache next.
      const waiters = [...pending.values()];
      pending.clear();
      timer = null;
      for (const list of waiters) {
        for (const resolve of list) resolve(false);
      }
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
// The owner id is normalized like listing ids, so 7 and "7" are the
// same owner and an object user id is a guest, not a new owner on
// every call clearing the cache each time.
let cacheOwnerId = null;
function claimCache(userId) {
  if (cacheOwnerId !== userId) {
    cacheOwnerId = userId;
    favoriteBatcher.clear();
    hiddenBatcher.clear();
  }
}

export function checkFavorite(userId, listingId) {
  const owner = normalizeId(userId);
  if (!owner || !normalizeId(listingId)) return Promise.resolve(false);
  claimCache(owner);
  return favoriteBatcher.check(listingId);
}

export function setFavoriteCached(userId, listingId, value) {
  const owner = normalizeId(userId);
  if (!owner || !normalizeId(listingId)) return;
  claimCache(owner);
  favoriteBatcher.setCached(listingId, value);
}

export function checkHidden(userId, listingId) {
  const owner = normalizeId(userId);
  if (!owner || !normalizeId(listingId)) return Promise.resolve(false);
  claimCache(owner);
  return hiddenBatcher.check(listingId);
}

export function setHiddenCached(userId, listingId, value) {
  const owner = normalizeId(userId);
  if (!owner || !normalizeId(listingId)) return;
  claimCache(owner);
  hiddenBatcher.setCached(listingId, value);
}
