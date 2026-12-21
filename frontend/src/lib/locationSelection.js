// locationSelection — Phase 2 (2C-web) shared helpers for the canonical
// location picker. A "selection" is { adm1, adm2, adm3, city } where each
// value is a node from /api/locations/* ({ id, level, kind, name, name_ar,
// name_en, name_short_ar, lat, lng, parent_id, path_ids, country }) or
// absent. Listings/buy-requests/profile send the derived stable IDs
// (region_id/city_id/district_id/location_id); legacy name snapshots ride
// along for display/drafts and are re-derived server-side anyway.
import api from "@/lib/api";

export const LOCATION_LEVELS = ["adm1", "adm2", "adm3", "city"];

// Malformed-input guards: API/draft payloads are not always well-typed, and
// a non-string name, object id or NaN coordinate must degrade to the next
// fallback instead of reaching React, the map, or the submit payload.
function isNode(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function textOf(value) {
    return typeof value === "string" && value.trim() ? value : "";
}

function validId(value) {
    if (typeof value === "number") {
        return Number.isInteger(value) && value > 0 ? value : null;
    }
    if (typeof value === "string") {
        const trimmed = value.trim();
        return /^[0-9]+$/.test(trimmed) && Number(trimmed) > 0 ? trimmed : null;
    }
    return null;
}

function validCoord(value, min, max) {
    const num = typeof value === "number" ? value
        : typeof value === "string" && value.trim() ? Number(value) : NaN;
    return Number.isFinite(num) && num >= min && num <= max ? num : null;
}

function countryCode(country) {
    return typeof country === "string" ? country.trim().toUpperCase() : "";
}

function langCode(lang) {
    return typeof lang === "string" && lang.trim() ? lang.trim() : "ar";
}

export function levelsForCountry(country) {
    // Copy, so a caller mutating the result cannot corrupt LOCATION_LEVELS.
    return countryCode(country) === "EG" ? [...LOCATION_LEVELS] : ["adm1", "adm2", "adm3"];
}

export function nodeLabel(node, lang) {
    if (!isNode(node)) return "";
    if (lang === "ar") {
        return textOf(node.name_short_ar) || textOf(node.name_ar)
            || textOf(node.name) || textOf(node.name_en);
    }
    return textOf(node.name_en) || textOf(node.name)
        || textOf(node.name_short_ar) || textOf(node.name_ar);
}

export function nodeArabicName(node) {
    if (!isNode(node)) return "";
    return textOf(node.name_short_ar) || textOf(node.name_ar) || textOf(node.name);
}

export function selectionLeaf(selection) {
    if (!isNode(selection)) return null;
    for (const level of ["city", "adm3", "adm2", "adm1"]) {
        if (isNode(selection[level])) return selection[level];
    }
    return null;
}

export function selectionToIds(selection) {
    const sel = isNode(selection) ? selection : {};
    const leaf = selectionLeaf(sel);
    return {
        region_id: validId(isNode(sel.adm1) ? sel.adm1.id : null),
        city_id: validId(isNode(sel.adm2) ? sel.adm2.id : null),
        // district_id may point at adm3 or the EG village level ("city").
        district_id: validId(isNode(sel.city) ? sel.city.id : null)
            || validId(isNode(sel.adm3) ? sel.adm3.id : null),
        location_id: validId(leaf ? leaf.id : null),
    };
}

export function selectionNames(selection) {
    const sel = isNode(selection) ? selection : {};
    return {
        city: nodeArabicName(isNode(sel.adm2) ? sel.adm2 : sel.adm1),
        district: nodeArabicName(sel.adm3),
    };
}

export function selectionPathLabel(selection, lang) {
    if (!isNode(selection)) return "";
    return LOCATION_LEVELS
        .map((level) => nodeLabel(selection[level], lang))
        .filter(Boolean)
        .join(" ← ");
}

// Deepest selected node (or an ancestor) carrying coordinates — the map
// pin default. Manual pin placement always overrides this.
export function selectionCoords(selection) {
    if (!isNode(selection)) return null;
    for (const level of ["city", "adm3", "adm2", "adm1"]) {
        const node = selection[level];
        if (!isNode(node)) continue;
        const lat = validCoord(node.lat, -90, 90);
        const lng = validCoord(node.lng, -180, 180);
        if (lat !== null && lng !== null) return { lat, lng };
    }
    return null;
}

export function selectionFromPath(pathNodes) {
    const selection = {};
    if (!Array.isArray(pathNodes)) return selection;
    for (const node of pathNodes) {
        if (isNode(node)
            && Object.prototype.hasOwnProperty.call(node, "level")
            && LOCATION_LEVELS.includes(node.level)) {
            selection[node.level] = node;
        }
    }
    return selection;
}

export async function fetchSelectionById(locationId, country, lang) {
    const id = validId(locationId);
    if (id === null) return {};
    const { data } = await api.get(`/locations/path/${encodeURIComponent(id)}`, {
        params: { country: countryCode(country) || undefined, lang: langCode(lang) },
    });
    return selectionFromPath(Array.isArray(data) ? data : []);
}

function exactNameMatch(rows, name) {
    const wanted = typeof name === "string" ? name.trim() : "";
    if (!wanted || !Array.isArray(rows)) return null;
    return rows.find((row) => isNode(row)
        && [row.name_ar, row.name_short_ar, row.name_en, row.name]
            .some((candidate) => typeof candidate === "string"
                && candidate.trim() === wanted)) || null;
}

// Resolve legacy name-only data (old listings, profile city, ?city= links)
// to a canonical selection via alias-aware server search. Returns {} when
// nothing resolves — callers keep the legacy name payload as fallback.
export async function resolveLegacySelection(country, cityName, districtName, lang) {
    const code = countryCode(country);
    const cityQuery = typeof cityName === "string" ? cityName.trim() : "";
    const districtQuery = typeof districtName === "string" ? districtName.trim() : "";
    if (!code || !cityQuery) return {};
    try {
        const { data } = await api.get("/locations/children", {
            params: { country: code, level: "adm2", q: cityQuery, lang: langCode(lang), limit: 50 },
        });
        const city = exactNameMatch(data, cityQuery)
            || (Array.isArray(data) ? data.find(isNode) : null);
        if (!city || validId(city.id) === null) return {};
        let selection = await fetchSelectionById(city.id, code, lang);
        if (districtQuery) {
            const { data: districts } = await api.get("/locations/children", {
                params: {
                    country: code, parent_id: validId(city.id), level: "adm3,city",
                    q: districtQuery, lang: langCode(lang), limit: 50,
                },
            });
            const district = exactNameMatch(districts, districtQuery)
                || (Array.isArray(districts) ? districts.find(isNode) : null);
            if (district && validId(district.id) !== null) {
                selection = await fetchSelectionById(district.id, code, lang);
            }
        }
        return selection;
    } catch (_) {
        return {};
    }
}
