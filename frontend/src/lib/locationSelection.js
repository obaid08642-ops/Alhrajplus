// locationSelection — Phase 2 (2C-web) shared helpers for the canonical
// location picker. A "selection" is { adm1, adm2, adm3, city } where each
// value is a node from /api/locations/* ({ id, level, kind, name, name_ar,
// name_en, name_short_ar, lat, lng, parent_id, path_ids, country }) or
// absent. Listings/buy-requests/profile send the derived stable IDs
// (region_id/city_id/district_id/location_id); legacy name snapshots ride
// along for display/drafts and are re-derived server-side anyway.
import api from "@/lib/api";

export const LOCATION_LEVELS = ["adm1", "adm2", "adm3", "city"];

export function levelsForCountry(country) {
    return country === "EG" ? LOCATION_LEVELS : ["adm1", "adm2", "adm3"];
}

export function nodeLabel(node, lang) {
    if (!node) return "";
    if (lang === "ar") return node.name_short_ar || node.name_ar || node.name || node.name_en || "";
    return node.name_en || node.name || node.name_short_ar || node.name_ar || "";
}

export function nodeArabicName(node) {
    if (!node) return "";
    return node.name_short_ar || node.name_ar || node.name || "";
}

export function selectionLeaf(selection) {
    if (!selection) return null;
    return selection.city || selection.adm3 || selection.adm2 || selection.adm1 || null;
}

export function selectionToIds(selection) {
    const leaf = selectionLeaf(selection);
    return {
        region_id: selection?.adm1?.id || null,
        city_id: selection?.adm2?.id || null,
        // district_id may point at adm3 or the EG village level ("city").
        district_id: selection?.city?.id || selection?.adm3?.id || null,
        location_id: leaf?.id || null,
    };
}

export function selectionNames(selection) {
    return {
        city: nodeArabicName(selection?.adm2 || selection?.adm1) || "",
        district: nodeArabicName(selection?.adm3) || "",
    };
}

export function selectionPathLabel(selection, lang) {
    if (!selection) return "";
    return LOCATION_LEVELS
        .map((level) => selection[level])
        .filter(Boolean)
        .map((node) => nodeLabel(node, lang))
        .join(" ← ");
}

// Deepest selected node (or an ancestor) carrying coordinates — the map
// pin default. Manual pin placement always overrides this.
export function selectionCoords(selection) {
    if (!selection) return null;
    for (const level of ["city", "adm3", "adm2", "adm1"]) {
        const node = selection[level];
        if (node && node.lat != null && node.lng != null) {
            return { lat: node.lat, lng: node.lng };
        }
    }
    return null;
}

export function selectionFromPath(pathNodes) {
    const selection = {};
    for (const node of pathNodes || []) {
        if (node?.level && LOCATION_LEVELS.includes(node.level)) {
            selection[node.level] = node;
        }
    }
    return selection;
}

export async function fetchSelectionById(locationId, country, lang) {
    if (!locationId) return {};
    const { data } = await api.get(`/locations/path/${encodeURIComponent(locationId)}`, {
        params: { country, lang: lang || "ar" },
    });
    return selectionFromPath(Array.isArray(data) ? data : []);
}

function exactNameMatch(rows, name) {
    const wanted = String(name || "").trim();
    if (!wanted) return null;
    return (rows || []).find((row) =>
        [row.name_ar, row.name_short_ar, row.name_en, row.name]
            .some((candidate) => candidate && candidate.trim() === wanted)) || null;
}

// Resolve legacy name-only data (old listings, profile city, ?city= links)
// to a canonical selection via alias-aware server search. Returns {} when
// nothing resolves — callers keep the legacy name payload as fallback.
export async function resolveLegacySelection(country, cityName, districtName, lang) {
    if (!country || !cityName) return {};
    try {
        const { data } = await api.get("/locations/children", {
            params: { country, level: "adm2", q: cityName, lang: lang || "ar", limit: 50 },
        });
        const city = exactNameMatch(data, cityName) || (Array.isArray(data) ? data[0] : null);
        if (!city) return {};
        let selection = await fetchSelectionById(city.id, country, lang);
        if (districtName) {
            const { data: districts } = await api.get("/locations/children", {
                params: {
                    country, parent_id: city.id, level: "adm3,city",
                    q: districtName, lang: lang || "ar", limit: 50,
                },
            });
            const district = exactNameMatch(districts, districtName)
                || (Array.isArray(districts) ? districts[0] : null);
            if (district) selection = await fetchSelectionById(district.id, country, lang);
        }
        return selection;
    } catch (_) {
        return {};
    }
}
