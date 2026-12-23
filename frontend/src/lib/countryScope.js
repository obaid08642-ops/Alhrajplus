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

function supportedSet(supported) {
    // Bounded, guarded scan: an oversized/throwing custom list fails
    // closed (no country accepted), never an unbounded walk and never
    // a silently substituted default list.
    if (supported === undefined || supported === null
        || (Array.isArray(supported) && supported.length === 0)) {
        supported = SUPPORTED_COUNTRIES;
    }
    if (!Array.isArray(supported) || supported.length > 64) return new Set();
    try {
        return new Set(supported
            .filter((c) => typeof c === "string" && c.length <= 16)
            .map((c) => c.trim().toUpperCase())
            .filter((c) => /^[A-Z]{2}$/.test(c)));
    } catch {
        return new Set();
    }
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
    return normalizeWithSet(value, supportedSet(supported));
}

export function isSupportedCountry(value, supported) {
    return normalizeCountryCode(value, supported) !== null;
}

function cleanCacheKey(key) {
    if (typeof key !== "string" || key.length > 260) return null;
    const cleaned = key.trim().replace(/^:+/, "");
    if (!cleaned || cleaned.length > 256 || /[\s\u0000-\u001f\u007f]/.test(cleaned)) return null;
    // Prototype-polluting names are never legitimate cache keys.
    if (cleaned === "__proto__" || cleaned === "constructor"
        || cleaned === "prototype") return null;
    return cleaned;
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
function parseWithSet(scopedKey, set) {
    if (typeof scopedKey !== "string" || scopedKey.length > 264) return null;
    const match = scopedKey.match(/^hp:([A-Za-z]{2}):(.+)$/);
    if (!match || match[2].startsWith(":")) return null;
    const code = normalizeWithSet(match[1], set);
    const key = cleanCacheKey(match[2]);
    if (!code || !key) return null;
    return { country: code, key };
}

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
    let from; let to; let keys;
    try {
        if (!input || typeof input !== "object") input = {};
        ({ from, to, keys } = input);
    } catch {
        return { ok: false, reason: "invalid_input", from: null, to: null,
            clear: [], keep: [], unscoped: [] };
    }
    let allKeys;
    try {
        // Fail closed rather than truncate: a truncated plan would leave
        // another country's residue in the cache.
        if (Array.isArray(keys) && keys.length > 10000) {
            return { ok: false, reason: "too_many_keys",
                from: normalizeCountryCode(from, supported), to: null,
                clear: [], keep: [], unscoped: [] };
        }
        allKeys = Array.isArray(keys)
            ? keys.filter((k) => typeof k === "string") : [];
    } catch {
        return { ok: false, reason: "invalid_input", from: null, to: null,
            clear: [], keep: [], unscoped: [] };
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
            if (/^hp:[A-Za-z]{2}:/.test(key)) clear.push(key);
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
    };
}

// Leak guard for reading a cache snapshot: returns only entries scoped
// to the given country, re-keyed by their unscoped key. Entries from
// any other country (or unscoped/malformed) are dropped.
export function filterScopedEntries(entries, country, supported) {
    const set = supportedSet(supported);
    const code = normalizeWithSet(country, set);
    if (!code || !entries || typeof entries !== "object" || Array.isArray(entries)) return {};
    let names;
    try {
        names = Object.keys(entries);
    } catch {
        return {};
    }
    if (names.length > 5000) return {};
    const out = {};
    for (const scopedKey of names) {
        const parsed = parseWithSet(scopedKey, set);
        if (parsed && parsed.country === code) {
            try {
                out[parsed.key] = entries[scopedKey];
            } catch {
                // A throwing getter entry is dropped, never a crash.
            }
        }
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
