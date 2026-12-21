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
    const list = Array.isArray(supported) && supported.length ? supported : SUPPORTED_COUNTRIES;
    return new Set(list
        .filter((c) => typeof c === "string")
        .map((c) => c.trim().toUpperCase())
        .filter((c) => /^[A-Z]{2}$/.test(c)));
}

// Normalise a country code, or return null when malformed/unsupported.
// Never substitutes another country.
export function normalizeCountryCode(value, supported) {
    if (typeof value !== "string") return null;
    const code = value.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) return null;
    return supportedSet(supported).has(code) ? code : null;
}

export function isSupportedCountry(value, supported) {
    return normalizeCountryCode(value, supported) !== null;
}

function cleanCacheKey(key) {
    if (typeof key !== "string") return null;
    const cleaned = key.trim().replace(/^:+/, "");
    if (!cleaned || cleaned.length > 256 || /[\s]/.test(cleaned)) return null;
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
export function parseScopedCacheKey(scopedKey, supported) {
    if (typeof scopedKey !== "string") return null;
    const match = scopedKey.match(/^hp:([A-Za-z]{2}):(.+)$/);
    if (!match) return null;
    const code = normalizeCountryCode(match[1], supported);
    const key = cleanCacheKey(match[2]);
    if (!code || !key) return null;
    return { country: code, key };
}

export function isKeyForCountry(scopedKey, country, supported) {
    const code = normalizeCountryCode(country, supported);
    if (!code) return false;
    const parsed = parseScopedCacheKey(scopedKey, supported);
    return Boolean(parsed && parsed.country === code);
}

// Plan a country switch over the current cache keys.
// - Unsupported target: { ok:false, reason:"unsupported_country" },
//   nothing cleared, nothing substituted.
// - Supported target: clear every scoped key not belonging to the new
//   country (including the previous country's residue); unscoped keys
//   are reported separately as `unscoped` and kept, since they may be
//   country-independent (auth, theme) — callers decide.
export function planCountrySwitch({ from, to, keys } = {}, supported) {
    const allKeys = Array.isArray(keys)
        ? keys.filter((k) => typeof k === "string") : [];
    const target = normalizeCountryCode(to, supported);
    if (!target) {
        return {
            ok: false,
            reason: "unsupported_country",
            from: normalizeCountryCode(from, supported),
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
        const parsed = parseScopedCacheKey(key, supported);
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
        from: normalizeCountryCode(from, supported),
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
    const code = normalizeCountryCode(country, supported);
    if (!code || !entries || typeof entries !== "object" || Array.isArray(entries)) return {};
    const out = {};
    for (const [scopedKey, value] of Object.entries(entries)) {
        const parsed = parseScopedCacheKey(scopedKey, supported);
        if (parsed && parsed.country === code) out[parsed.key] = value;
    }
    return out;
}

// True only when both sides resolve to the same supported country.
export function sameCountryScope(a, b, supported) {
    const left = normalizeCountryCode(a, supported);
    const right = normalizeCountryCode(b, supported);
    return Boolean(left && right && left === right);
}
