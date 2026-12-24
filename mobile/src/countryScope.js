// Shared country-isolation UI guard (web + mobile identical logic).
//
// Complements the existing CountryContext providers (web + mobile):
// they own selection/persistence, this module owns cache namespacing
// and switch hygiene so data cached under one country can never leak
// into another country's UI.
//
// Rules:
// - Cache keys are namespaced per country: `hp:<CC>:<key>`.
// - Switching country clears every scoped key that is not for the new
//   country (residue), keeping only the new country's entries.
// - An unsupported country is REJECTED, never silently substituted
//   with a default (the web context's `setCountry` SA fallback is the
//   behaviour this guard exists to prevent at the cache layer).

// Marketplace countries, matching frontend CountryContext COUNTRIES
// and mobile CountryContext FALLBACK_COUNTRY_CODES.
export const SUPPORTED_COUNTRIES = Object.freeze(["SA", "AE", "KW", "QA", "BH", "OM", "EG"]);

export const COUNTRY_KEY_PREFIX = "hp";

// Field/element reads on caller objects must never crash the guard: a
// throwing getter is treated as an absent value (fail closed).
const safeGet = (obj, key) => {
    try { return obj == null ? undefined : obj[key]; } catch { return undefined; }
};

// Array.isArray throws on a revoked proxy; an uninspectable container
// is malformed input, never a reason to crash the switch/read guard.
const safeIsArray = (value) => {
    try { return Array.isArray(value); } catch { return false; }
};

// The supported list is a handful of countries. Scan is capped so a
// corrupt/huge list cannot make every key parse O(list) (plan/filter
// used to rebuild this set per key), and element reads are guarded.
const MAX_SUPPORTED_SCAN = 64;
function supportedSet(supported) {
    let list = SUPPORTED_COUNTRIES;
    try {
        if (Array.isArray(supported) && supported.length) list = supported;
    } catch { list = SUPPORTED_COUNTRIES; }
    const out = new Set();
    const scan = Math.min(safeGet(list, "length") || 0, MAX_SUPPORTED_SCAN);
    for (let i = 0; i < scan; i++) {
        const c = safeGet(list, i);
        if (typeof c !== "string" || c.length > 16) continue;
        const code = c.trim().toUpperCase();
        if (/^[A-Z]{2}$/.test(code)) out.add(code);
    }
    return out;
}

function normalizeWithSet(value, set) {
    if (typeof value !== "string" || value.length > 16) return null;
    const code = value.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) return null;
    return set.has(code) ? code : null;
}

// Normalise a country code, or return null when malformed/unsupported.
// Never substitutes another country.
export function normalizeCountryCode(value, supported) {
    // Length is checked before trim/upper-case so a huge corrupt value
    // is rejected without copying it.
    return normalizeWithSet(value, supportedSet(supported));
}

export function isSupportedCountry(value, supported) {
    return normalizeCountryCode(value, supported) !== null;
}

function cleanCacheKey(key) {
    if (typeof key !== "string" || key.length > 1024) return null;
    const cleaned = key.trim().replace(/^:+/, "");
    if (!cleaned || cleaned.length > 256
        || /[\s\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(cleaned)
        || cleaned === "__proto__" || cleaned === "constructor"
        || cleaned === "prototype") return null;
    return cleaned;
}

function parseWithSet(scopedKey, set) {
    if (typeof scopedKey !== "string" || scopedKey.length > 512) return null;
    const match = scopedKey.match(/^hp:([A-Za-z]{2}):(.+)$/);
    if (!match) return null;
    const code = normalizeWithSet(match[1], set);
    const key = cleanCacheKey(match[2]);
    // Canonical form only: hp:eg:x, hp:EG::x and hp:EG: x used to alias
    // hp:EG:x, so two stored keys collided on read/switch.
    if (!code || !key || match[1] !== code || match[2] !== key) return null;
    return { country: code, key };
}

// Namespaced cache key for a country, or null when the country is
// unsupported/malformed or the key is unusable.
export function scopedCacheKey(country, key, supported) {
    const code = normalizeCountryCode(country, supported);
    const cleaned = cleanCacheKey(key);
    if (!code || !cleaned) return null;
    return `${COUNTRY_KEY_PREFIX}:${code}:${cleaned}`;
}

// Parse a namespaced key back into { country, key }, or null when the
// key is unscoped, malformed, or scoped to an unsupported country.
export function parseScopedCacheKey(scopedKey, supported) {
    return parseWithSet(scopedKey, supportedSet(supported));
}

export function isKeyForCountry(scopedKey, country, supported) {
    const set = supportedSet(supported);
    const code = normalizeWithSet(country, set);
    if (!code) return false;
    const parsed = parseWithSet(scopedKey, set);
    return Boolean(parsed && parsed.country === code);
}

// Plan a country switch over the current cache keys.
// - Unsupported target: { ok:false, reason:"unsupported_country" },
//   nothing cleared, nothing substituted.
// - Supported target: clear every scoped key not belonging to the new
//   country (including the previous country's residue); unscoped keys
//   are reported separately as `unscoped` and kept, since they may be
//   country-independent (auth, theme) — callers decide.
export function planCountrySwitch(input = {}, supported) {
    const from = safeGet(input, "from");
    const to = safeGet(input, "to");
    const rawKeys = safeGet(input, "keys");
    const allKeys = [];
    let truncated = false;
    if (safeIsArray(rawKeys)) {
        const rawLen = safeGet(rawKeys, "length");
        const len = typeof rawLen === "number" && Number.isFinite(rawLen) && rawLen > 0
            ? Math.floor(rawLen) : 0;
        const scan = Math.min(len, 20000);
        truncated = len > scan;
        const seen = new Set();
        for (let i = 0; i < scan; i++) {
            const k = safeGet(rawKeys, i);
            if (typeof k === "string" && !seen.has(k)) { seen.add(k); allKeys.push(k); }
        }
    }
    const set = supportedSet(supported);
    const target = normalizeWithSet(to, set);
    if (!target) {
        return {
            ok: false,
            reason: "unsupported_country",
            from: normalizeWithSet(from, set),
            to: null,
            clear: [],
            keep: [...allKeys],
            unscoped: [],
            truncated,
        };
    }
    const clear = [];
    const keep = [];
    const unscoped = [];
    for (const key of allKeys) {
        const parsed = parseWithSet(key, set);
        if (!parsed) {
            // Keys that look scoped but carry an unsupported country are
            // residue too and must not survive a switch.
            // Leading-space / upper-case-prefix / colon-less variants
            // (" hp:EG:x", "HP:EG:x", "hp:EG") are residue too: they
            // parse as unscoped, so they used to survive every switch.
            if (/^\s*hp:[A-Za-z]{2}(:|\s*$)/i.test(key)) clear.push(key);
            else { unscoped.push(key); keep.push(key); }
        } else if (parsed.country === target) {
            keep.push(key);
        } else {
            clear.push(key);
        }
    }
    return {
        ok: true,
        reason: "ok",
        from: normalizeWithSet(from, set),
        to: target,
        clear,
        keep,
        unscoped,
        truncated,
    };
}

// Leak guard for reading a cache snapshot: returns only entries scoped
// to the given country, re-keyed by their unscoped key. Entries from
// any other country (or unscoped/malformed) are dropped.
export function filterScopedEntries(entries, country, supported) {
    const set = supportedSet(supported);
    const code = normalizeWithSet(country, set);
    if (!code || !entries || typeof entries !== "object" || safeIsArray(entries)) return {};
    const out = {};
    let scopedKeys;
    try { scopedKeys = Object.keys(entries); } catch { return {}; }
    for (const scopedKey of scopedKeys.slice(0, 20000)) {
        const parsed = parseWithSet(scopedKey, set);
        if (!parsed || parsed.country !== code) continue;
        // A cached key named __proto__/constructor/prototype must never
        // be assigned onto a plain object (prototype mutation/loss).
        if (parsed.key === "__proto__" || parsed.key === "constructor"
            || parsed.key === "prototype") continue;
        const value = safeGet(entries, scopedKey);
        let present = true;
        try { present = scopedKey in entries; } catch { present = false; }
        if (value === undefined && !present) continue;
        out[parsed.key] = value;
    }
    return out;
}

// True only when both sides resolve to the same supported country.
export function sameCountryScope(a, b, supported) {
    const set = supportedSet(supported);
    const left = normalizeWithSet(a, set);
    const right = normalizeWithSet(b, set);
    return Boolean(left && right && left === right);
}
