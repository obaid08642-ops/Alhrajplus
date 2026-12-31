// Public read snapshot for home/search (mobile): the last successful
// first page, country-scoped, shown offline with an honest age label
// instead of an error/empty market. Built on syncEngine's public
// cache (private paths refused, TTL stamp, LRU caps, corruption
// quarantine). Cleared on logout and on country switch — a snapshot
// from one country must never render under another (strict 7), and
// nothing account-shaped is ever stored here (public listing cards).
import { createPublicCache } from "./syncEngine.js";

const COUNTRIES = ["SA", "AE", "KW", "QA", "BH", "OM", "EG"];
const SURFACES = ["home", "search"];
const MAX_ITEMS = 40;
const MAX_BODY_CHARS = 512 * 1024;

function cleanCountry(v) {
  const cc = typeof v === "string" ? v.trim().toUpperCase() : "";
  return COUNTRIES.includes(cc) ? cc : null;
}
// Snapshot path doubles as the cache key: country prefix (isolation),
// surface, and a bounded sorted scalar-param suffix so different
// searches never share a snapshot. Param values are length-capped
// and percent-encoded; non-scalar params are dropped, not stringified.
function snapshotPath(country, surface, params) {
  const cc = cleanCountry(country);
  if (!cc || !SURFACES.includes(surface)) return null;
  const pairs = [];
  if (params && typeof params === "object" && !Array.isArray(params)) {
    for (const key of Object.keys(params).sort().slice(0, 24)) {
      if (!/^[a-z0-9_]{1,40}$/i.test(key)) continue;
      const v = params[key];
      if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") continue;
      const text = String(v).slice(0, 200);
      if (!text) continue;
      pairs.push(`${key}=${encodeURIComponent(text)}`);
    }
  }
  const query = pairs.length ? `?${pairs.join("&")}` : "";
  const path = `/${cc.toLowerCase()}/listings?surface=${surface}${query ? `&${query.slice(1)}` : ""}`;
  return path.length <= 512 ? path : null;
}

function cleanItems(items) {
  if (!Array.isArray(items)) return [];
  const out = [];
  for (const row of items.slice(0, MAX_ITEMS)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const id = row.id;
    if ((typeof id !== "string" && typeof id !== "number") || !String(id).trim()) continue;
    try {
      const copy = JSON.parse(JSON.stringify(row));
      if (copy && typeof copy === "object") out.push(copy);
    } catch (_) { /* non-JSON row dropped, never stored half-shaped */ }
  }
  return out;
}

export function createPublicSnapshotStore(options = {}) {
  // Storage injected (tests) or lazily bound to AsyncStorage so
  // this module stays importable by plain-node contract tests.
  let storage = options.storage || null;
  if (!storage) {
    const AsyncStorage = require("@react-native-async-storage/async-storage").default;
    storage = {
      getItem: (k) => AsyncStorage.getItem(k),
      setItem: (k, v) => AsyncStorage.setItem(k, v),
      removeItem: (k) => AsyncStorage.removeItem(k),
    };
  }
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  // createPublicCache is country-bound and fails closed without a
  // valid countryCode (country isolation): one cache per country,
  // created from the per-call country — never a country-less cache,
  // which would silently refuse every save.
  const caches = new Map();
  function cacheFor(country) {
    const cc = cleanCountry(country);
    if (!cc) return null;
    if (!caches.has(cc)) {
      caches.set(cc, createPublicCache({ storage, now, countryCode: cc }));
    }
    return caches.get(cc);
  }
  return {
    async save({ country, surface, params, items } = {}) {
      const path = snapshotPath(country, surface, params);
      const cache = cacheFor(country);
      const clean = cleanItems(items);
      if (!path || !cache || !clean.length) return { ok: false, reason: "invalid" };
      let body = "";
      try { body = JSON.stringify({ items: clean }); } catch (_) { return { ok: false, reason: "invalid" }; }
      if (body.length > MAX_BODY_CHARS) return { ok: false, reason: "too_large" };
      const r = await cache.put(path, body);
      return { ok: r.ok === true, updated_at: r.updated_at || null };
    },
    async load({ country, surface, params } = {}) {
      const path = snapshotPath(country, surface, params);
      const cache = cacheFor(country);
      if (!path || !cache) return null;
      const hit = await cache.get(path);
      if (!hit) return null;
      let items = [];
      try { items = cleanItems(JSON.parse(hit.body)?.items); } catch (_) { items = []; }
      if (!items.length) return null;
      return {
        items,
        updated_at: hit.updated_at,
        age_ms: Math.max(0, hit.age_ms || 0),
        stale: hit.stale === true,
      };
    },
    async clear() {
      // Clear every per-country cache AND the shared storage key
      // directly: logout/country-switch may run before any save/load
      // created a cache instance this session, and stale entries from
      // a previous session must still go.
      const live = [...caches.values()];
      caches.clear();
      for (const cache of live) await cache.clear();
      try { await storage.removeItem("hp_public_cache_v1"); } catch (_) {}
      try { await storage.removeItem("hp_public_cache_v1:corrupt"); } catch (_) {}
    },
    corruption() {
      for (const cache of caches.values()) {
        const c = cache.corruption();
        if (c.corrupt) return c;
      }
      return { corrupt: false, reason: null };
    },
  };
}

let shared = null;
function sharedStore() {
  if (!shared) shared = createPublicSnapshotStore();
  return shared;
}
export function savePublicSnapshot(input) { return sharedStore().save(input); }
export function loadPublicSnapshot(input) { return sharedStore().load(input); }
export function clearPublicSnapshots() { return sharedStore().clear(); }

// Age bucket for the staleness label; screens render it through t()
// so every locale gets the same honest "saved data, may be stale".
export function snapshotAgeParts(ageMs) {
  const ms = Number.isFinite(ageMs) && ageMs > 0 ? ageMs : 0;
  if (ms < 90_000) return { unit: "now", value: 0 };
  if (ms < 90 * 60_000) return { unit: "minutes", value: Math.max(1, Math.round(ms / 60_000)) };
  if (ms < 36 * 3600_000) return { unit: "hours", value: Math.max(1, Math.round(ms / 3600_000)) };
  return { unit: "days", value: Math.max(1, Math.round(ms / 86400_000)) };
}
export function snapshotAgeLabel(ageMs, t) {
  const tr = typeof t === "function" ? t : (s) => s;
  const { unit, value } = snapshotAgeParts(ageMs);
  if (unit === "now") return tr("بيانات محفوظة قبل قليل — قد لا تكون محدثة");
  if (unit === "minutes") return tr("بيانات محفوظة من {n} دقيقة — قد لا تكون محدثة").replace("{n}", String(value));
  if (unit === "hours") return tr("بيانات محفوظة من {n} ساعة — قد لا تكون محدثة").replace("{n}", String(value));
  return tr("بيانات محفوظة من {n} يوم — قد لا تكون محدثة").replace("{n}", String(value));
}
