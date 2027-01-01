// Shared taxonomy catalog cache (mobile).
//
// TaxonomyFieldsMobile (posting) and TaxonomyFiltersMobile (search)
// each kept a private catalogCache Map, so the same
// /meta/catalog/{name} payload was fetched once per surface per
// session. One module now: in-flight dedupe + session cache keyed
// by catalog+lang+country (dialect labels are country-scoped).
// The underlying GET also rides the semi-static cache in api.js
// (persisted stale-while-revalidate), so a cold start usually
// costs no network either. A failed catalog is evicted, never
// cached for the session (that left its pickers permanently dead).
import api from "./api";

const catalogCache = new Map();
const MAX_ENTRIES = 64;

export function fetchCatalog(rawName, rawLang, rawCountry) {
    const name = typeof rawName === "string"
        && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(rawName.trim())
        ? rawName.trim() : "";
    if (!name) return Promise.resolve(null);
    const lang = typeof rawLang === "string"
        && /^[a-z]{2}(-[A-Za-z]{2})?$/.test(rawLang.trim())
        ? rawLang.trim() : "ar";
    const country = typeof rawCountry === "string"
        && /^[A-Za-z]{2}$/.test(rawCountry.trim())
        ? rawCountry.trim().toUpperCase() : "";
    const cacheKey = `${name}:${lang}:${country}`;
    if (!catalogCache.has(cacheKey)) {
        if (catalogCache.size >= MAX_ENTRIES) {
            catalogCache.delete(catalogCache.keys().next().value);
        }
        let request;
        try {
            request = Promise.resolve(
                api.get(`/meta/catalog/${encodeURIComponent(name)}`,
                    { params: { lang } }))
                .then((res) => {
                    const data = res && typeof res === "object" ? res.data : null;
                    return data && typeof data === "object" && !Array.isArray(data)
                        ? data : null;
                })
                .catch(() => null);
        } catch (_) {
            return Promise.resolve(null);
        }
        catalogCache.set(cacheKey, request);
        request.then((data) => {
            if (!data && catalogCache.get(cacheKey) === request) {
                catalogCache.delete(cacheKey);
            }
        });
    }
    return catalogCache.get(cacheKey);
}
