// locationSelection — Phase 2 (2C-web) shared helpers for the canonical
// location picker. A "selection" is { adm1, adm2, adm3, city } where each
// value is a node from /api/locations/* ({ id, level, kind, name, name_ar,
// name_en, name_short_ar, lat, lng, parent_id, path_ids, country }) or
// absent. Listings/buy-requests/profile send the derived stable IDs
// (region_id/city_id/district_id/location_id); legacy name snapshots ride
// along for display/drafts and are re-derived server-side anyway.
import api from "@/lib/api";

export const LOCATION_LEVELS = Object.freeze(["adm1", "adm2", "adm3", "city"]);

// Malformed-input guards: API/draft payloads are not always well-typed, and
// a non-string name, object id or NaN coordinate must degrade to the next
// fallback instead of reaching React, the map, or the submit payload.
function isNode(value) {
    try {
        return Boolean(value) && typeof value === "object" && !Array.isArray(value);
    } catch (_) {
        return false;
    }
}

// Guarded field read: API/draft objects with throwing getters must
// degrade to the next fallback, never crash rendering or submit.
function field(obj, key) {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
}

function textOf(value) {
    if (typeof value !== "string" || !value.trim()) return "";
    // Bounded, control/bidi-stripped: a huge or spoofing name from the
    // API must not reach React, the map, or a submit payload whole.
    const cleaned = value
        .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
        .slice(0, 200);
    return cleaned.trim() ? cleaned : "";
}

function validId(value) {
    if (typeof value === "number") {
        return Number.isSafeInteger(value) && value > 0 ? value : null;
    }
    if (typeof value === "string") {
        const trimmed = value.trim();
        // Canonical location ids are slugs (sa-ruh, eg-c-01, lux-...),
        // not numbers: a numeric-only guard silently dropped every
        // picked city/district from the publish/profile/search payload
        // (city_id_required at publish). Accept the same bounded slug
        // shape the workers cleanId enforces; legacy numeric ids keep
        // working as strings.
        return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(trimmed)
            && trimmed !== "__proto__" && trimmed !== "constructor"
            && trimmed !== "prototype"
            ? trimmed : null;
    }
    return null;
}

function validCoord(value, min, max) {
    // Decimal strings only: "0x10"/"1e2"/"Infinity" are not coordinates.
    const num = typeof value === "number" ? value
        : typeof value === "string"
            && /^[+-]?[0-9]+(\.[0-9]+)?$/.test(value.trim())
            ? Number(value.trim()) : NaN;
    return Number.isFinite(num) && num >= min && num <= max ? num : null;
}

function countryCode(country) {
    return typeof country === "string" && /^[A-Za-z]{2}$/.test(country.trim())
        ? country.trim().toUpperCase() : "";
}

function langCode(lang) {
    return typeof lang === "string"
        && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(lang.trim())
        ? lang.trim() : "ar";
}

function queryOf(value) {
    if (typeof value !== "string") return "";
    const query = value.trim();
    return query.length <= 80
        && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(query)
        ? query : "";
}

export function levelsForCountry(country) {
    // Copy, so a caller mutating the result cannot corrupt LOCATION_LEVELS.
    return countryCode(country) === "EG" ? [...LOCATION_LEVELS] : ["adm1", "adm2", "adm3"];
}

export function nodeLabel(node, lang) {
    if (!isNode(node)) return "";
    if (lang === "ar") {
        return textOf(field(node, "name_short_ar")) || textOf(field(node, "name_ar"))
            || textOf(field(node, "name")) || textOf(field(node, "name_en"));
    }
    return textOf(field(node, "name_en")) || textOf(field(node, "name"))
        || textOf(field(node, "name_short_ar")) || textOf(field(node, "name_ar"));
}

export function nodeArabicName(node) {
    if (!isNode(node)) return "";
    return textOf(field(node, "name_short_ar")) || textOf(field(node, "name_ar"))
        || textOf(field(node, "name"));
}

export function selectionLeaf(selection) {
    if (!isNode(selection)) return null;
    for (const level of ["city", "adm3", "adm2", "adm1"]) {
        const node = field(selection, level);
        if (isNode(node)) return node;
    }
    return null;
}

export function selectionToIds(selection) {
    const sel = isNode(selection) ? selection : {};
    const leaf = selectionLeaf(sel);
    const adm1 = field(sel, "adm1");
    const adm2 = field(sel, "adm2");
    const adm3 = field(sel, "adm3");
    const city = field(sel, "city");
    return {
        region_id: validId(isNode(adm1) ? field(adm1, "id") : null),
        city_id: validId(isNode(adm2) ? field(adm2, "id") : null),
        // district_id may point at adm3 or the EG village level ("city").
        district_id: validId(isNode(city) ? field(city, "id") : null)
            || validId(isNode(adm3) ? field(adm3, "id") : null),
        location_id: validId(leaf ? field(leaf, "id") : null),
    };
}

export function selectionNames(selection) {
    const sel = isNode(selection) ? selection : {};
    const adm2 = field(sel, "adm2");
    return {
        city: nodeArabicName(isNode(adm2) ? adm2 : field(sel, "adm1")),
        district: nodeArabicName(field(sel, "adm3")),
    };
}

export function selectionPathLabel(selection, lang) {
    if (!isNode(selection)) return "";
    return LOCATION_LEVELS
        .map((level) => nodeLabel(field(selection, level), lang))
        .filter(Boolean)
        .join(" ← ");
}

// Deepest selected node (or an ancestor) carrying coordinates — the map
// pin default. Manual pin placement always overrides this.
export function selectionCoords(selection) {
    if (!isNode(selection)) return null;
    for (const level of ["city", "adm3", "adm2", "adm1"]) {
        const node = field(selection, level);
        if (!isNode(node)) continue;
        const lat = validCoord(field(node, "lat"), -90, 90);
        const lng = validCoord(field(node, "lng"), -180, 180);
        if (lat !== null && lng !== null) return { lat, lng };
    }
    return null;
}

export function selectionFromPath(pathNodes) {
    const selection = {};
    if (!Array.isArray(pathNodes)) return selection;
    // A real path has at most 4 nodes: cap the scan so a huge malformed
    // payload cannot force an unbounded walk on the client.
    for (const node of pathNodes.slice(0, 100)) {
        // Own level only: an inherited prototype level is not a real node.
        const level = isNode(node) && Object.prototype.hasOwnProperty.call(node, "level")
            ? field(node, "level") : undefined;
        if (isNode(node) && LOCATION_LEVELS.includes(level)) {
            selection[level] = node;
        }
    }
    return selection;
}

export async function fetchSelectionById(locationId, country, lang) {
    const id = validId(locationId);
    if (id === null) return {};
    try {
        const response = await api.get(`/locations/path/${encodeURIComponent(id)}`, {
            params: { country: countryCode(country) || undefined, lang: langCode(lang) },
            timeout: 10000,
        });
        const data = field(response, "data");
        return selectionFromPath(Array.isArray(data) ? data : []);
    } catch (_) {
        // Fail closed like resolveLegacySelection: callers keep their
        // legacy name payload instead of an unhandled rejection.
        return {};
    }
}

function exactNameMatch(rows, name) {
    const wanted = queryOf(name);
    if (!wanted || !Array.isArray(rows)) return null;
    // Server is asked for limit 50: never scan beyond a bounded window.
    return rows.slice(0, 100).find((row) => isNode(row)
        && ["name_ar", "name_short_ar", "name_en", "name"]
            .some((key) => {
                const candidate = field(row, key);
                return typeof candidate === "string"
                    && candidate.trim() === wanted;
            })) || null;
}

function firstNode(rows) {
    return Array.isArray(rows) ? rows.slice(0, 100).find(isNode) || null : null;
}

// Resolve legacy name-only data (old listings, profile city, ?city= links)
// to a canonical selection via alias-aware server search. Returns {} when
// nothing resolves — callers keep the legacy name payload as fallback.
export async function resolveLegacySelection(country, cityName, districtName, lang) {
    const code = countryCode(country);
    const cityQuery = queryOf(cityName);
    const districtQuery = queryOf(districtName);
    if (!code || !cityQuery) return {};
    try {
        const response = await api.get("/locations/children", {
            params: { country: code, level: "adm2", q: cityQuery, lang: langCode(lang), limit: 50 },
            timeout: 10000,
        });
        const data = field(response, "data");
        const city = exactNameMatch(data, cityQuery) || firstNode(data);
        if (!city || validId(field(city, "id")) === null) return {};
        let selection = await fetchSelectionById(field(city, "id"), code, lang);
        if (districtQuery) {
            const districtResponse = await api.get("/locations/children", {
                params: {
                    country: code, parent_id: validId(field(city, "id")), level: "adm3,city",
                    q: districtQuery, lang: langCode(lang), limit: 50,
                },
                timeout: 10000,
            });
            const districts = field(districtResponse, "data");
            const district = exactNameMatch(districts, districtQuery)
                || firstNode(districts);
            if (district && validId(field(district, "id")) !== null) {
                selection = await fetchSelectionById(field(district, "id"), code, lang);
            }
        }
        return selection;
    } catch (_) {
        return {};
    }
}
