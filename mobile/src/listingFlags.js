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
const ID_MAX_LEN = 128;
// Comma would split one id into several ids= params, ?#%&+=/\
// would corrupt the query, whitespace/control/bidi spoof logs/UI.
const ID_BAD_RE = /[\u0000-\u0020\u007F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF,/?#%&+=\\]/;
function normalizeId(value) {
  if (typeof value === "string") {
    if (value.length > 512) return null;
    const trimmed = value.trim();
    return trimmed && trimmed.length <= ID_MAX_LEN
      && !ID_BAD_RE.test(trimmed) ? trimmed : null;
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
  // Throwing option getters must not crash construction.
  const safeOpt = (key) => { try { return opts[key]; } catch (_) { return undefined; } };
  const fetchFn = typeof fetchBatch === "function" ? fetchBatch
    : async () => { throw new Error("malformed flag fetcher"); };
  const windowMs = saneMs(safeOpt("windowMs"), FLAG_BATCH_WINDOW_MS, 5000);
  // A fetch that never settles must not hang every waiter (and,
  // via clear(), an account switch) forever: bound it like the
  // other mobile storage/network paths. 0 is malformed, not
  // "time out instantly".
  const rawFetchTimeout = safeOpt("fetchTimeoutMs");
  const fetchTimeoutMs = typeof rawFetchTimeout === "number"
    && Number.isFinite(rawFetchTimeout) && rawFetchTimeout > 0
    && rawFetchTimeout <= 60000 ? rawFetchTimeout : 10000;
  const ttlMs = saneMs(safeOpt("ttlMs"), FLAG_CACHE_TTL_MS, 3600000);
  const rawMaxIds = safeOpt("maxIds");
  const maxIds = Number.isSafeInteger(rawMaxIds) && rawMaxIds > 0
    ? Math.min(rawMaxIds, 1000) : FLAG_BATCH_MAX_IDS;
  const rawNow = safeOpt("now");
  const nowFn = typeof rawNow === "function" ? rawNow : () => Date.now();
  const rawSchedule = safeOpt("schedule");
  const scheduleFn = typeof rawSchedule === "function"
    ? rawSchedule : (fn, ms) => setTimeout(fn, ms);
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

  const cache = new Map(); // id -> { value, expiresAt, local? }
  // One shared promise per id, pending and in flight: duplicate
  // cards used to each add a resolver (unbounded waiter list for
  // one id) and a check during the flight started a second fetch
  // for the same id that could resolve inconsistently.
  const pending = new Map(); // id -> entry { promise, resolve, ... }
  const inFlight = new Map(); // id -> entry
  const MAX_CACHE_ENTRIES = 1000;
  const MAX_PENDING_IDS = 10000;
  // Bound memory in a long scrolling session: expired first,
  // then oldest-inserted (Map order; writes refresh recency).
  const pruneCache = () => {
    if (cache.size <= MAX_CACHE_ENTRIES) return;
    const t = now();
    for (const [id, entry] of cache) {
      if (cache.size <= MAX_CACHE_ENTRIES) return;
      if (!(entry.expiresAt > t)) cache.delete(id);
    }
    for (const id of cache.keys()) {
      if (cache.size <= MAX_CACHE_ENTRIES) return;
      cache.delete(id);
    }
  };
  let timer = null;
  // Bumped by clear(): a flush/fetch started before an account
  // switch must neither fetch under the new account's auth nor
  // cache the old account's flags where the new account reads them.
  let generation = 0;

  const settle = (id, entry, value) => {
    if (!entry || entry.settled) return;
    entry.settled = true;
    if (entry.timer !== null && entry.timer !== undefined) {
      try { clearTimeout(entry.timer); } catch (_) {}
      entry.timer = null;
    }
    if (inFlight.get(id) === entry) inFlight.delete(id);
    entry.resolve(value);
  };

  const flush = (gen) => {
    if (gen !== generation) return; // stale timer from before clear()
    timer = null;
    const entries = new Map(pending);
    pending.clear();
    const ids = [...entries.keys()];
    for (let i = 0; i < ids.length; i += maxIds) {
      const chunk = ids.slice(i, i + maxIds);
      for (const id of chunk) inFlight.set(id, entries.get(id));
      // Timeout = error semantics: false, uncached, next mount
      // retries; a late result for a settled chunk is ignored and
      // must not populate the cache after the waiters gave up.
      const timeout = setTimeout(() => {
        for (const id of chunk) settle(id, entries.get(id), false);
      }, fetchTimeoutMs);
      if (timeout && typeof timeout.unref === "function") timeout.unref();
      for (const id of chunk) entries.get(id).timer = timeout;
      Promise.resolve()
        .then(() => fetchFn(chunk))
        .then((onIds) => {
          // Only an array/Set of ids is a result. A string result
          // ("a") used to become a Set of characters and report a
          // false favorite; anything else is an error: false,
          // uncached, next mount retries.
          if (!Array.isArray(onIds) && !(onIds instanceof Set)) {
            throw new Error("malformed flag batch result");
          }
          // Account switched while in flight: previous owner's
          // flags must not resolve into the new account's cards.
          if (gen !== generation) {
            for (const id of chunk) settle(id, entries.get(id), false);
            return;
          }
          const chunkSet = new Set(chunk);
          const on = new Set();
          let scanned = 0;
          for (const raw of onIds) {
            if (++scanned > 10000) break;
            const id = normalizeId(raw);
            if (id && chunkSet.has(id)) on.add(id);
          }
          for (const id of chunk) {
            const entry = entries.get(id);
            if (entry.settled) continue; // timed out: late result ignored
            // A toggle during the window/flight wins over the
            // stale batch result (cache never contradicts the
            // user), even if its cache entry already expired.
            if ("localValue" in entry) {
              settle(id, entry, entry.localValue);
              continue;
            }
            const local = cache.get(id);
            if (local && local.local && local.expiresAt > now()) {
              settle(id, entry, local.value);
              continue;
            }
            const value = on.has(id);
            cache.delete(id);
            cache.set(id, { value, expiresAt: now() + ttlMs });
            settle(id, entry, value);
          }
          pruneCache();
        })
        .catch(() => {
          // Error = false, uncached (next mount retries).
          for (const id of chunk) settle(id, entries.get(id), false);
        });
    }
  };

  return {
    check(rawId) {
      const id = normalizeId(rawId);
      if (!id) return Promise.resolve(false);
      const hit = cache.get(id);
      if (hit && hit.expiresAt > now()) return Promise.resolve(hit.value);
      if (hit) cache.delete(id);
      const flying = inFlight.get(id);
      if (flying && !flying.settled) return flying.promise;
      const queued = pending.get(id);
      if (queued) return queued.promise;
      if (pending.size >= MAX_PENDING_IDS) {
        return Promise.resolve(false);
      }
      let resolveEntry;
      const entry = {
        settled: false,
        timer: null,
        promise: new Promise((resolve) => { resolveEntry = resolve; }),
        resolve: (value) => resolveEntry(value),
      };
      pending.set(id, entry);
      if (timer === null) {
        const gen = generation;
        try {
          let fired = false;
          const handle = scheduleFn(() => { fired = true; flush(gen); }, windowMs);
          // A synchronous scheduler already flushed (timer was
          // reset inside flush); a null/undefined handle still
          // counts as scheduled so no second timer is armed.
          timer = fired ? null : (handle === null || handle === undefined ? true : handle);
        } catch (_) {
          // No working timer: flush now instead of rejecting a
          // check callers treat as never-throwing.
          timer = null;
          flush(gen);
        }
      }
      return entry.promise;
    },
    setCached(rawId, value) {
      const id = normalizeId(rawId);
      if (id) {
        cache.delete(id);
        cache.set(id, { value: !!value, expiresAt: now() + ttlMs, local: true });
        const entry = inFlight.get(id) || pending.get(id);
        if (entry && !entry.settled) entry.localValue = !!value;
        pruneCache();
      }
    },
    clear() {
      generation += 1;
      cache.clear();
      // Pending AND in-flight checks belong to the previous
      // owner: resolve them false (guest/error semantics) now
      // instead of leaving in-flight waiters hanging until the
      // old fetch settles (or forever, if it never does), and
      // never fetch/cache them under whoever owns the cache next.
      const queued = [...pending.entries()];
      pending.clear();
      const flying = [...inFlight.entries()];
      inFlight.clear();
      timer = null;
      for (const [id, entry] of queued) settle(id, entry, false);
      for (const [id, entry] of flying) settle(id, entry, false);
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
