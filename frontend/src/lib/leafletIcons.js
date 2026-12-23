import L from "leaflet";
import iconRetinaUrl from "leaflet/dist/images/marker-icon-2x.png";
import iconUrl from "leaflet/dist/images/marker-icon.png";
import shadowUrl from "leaflet/dist/images/marker-shadow.png";

// Leaflet's default marker icons are resolved relative to the CSS file at
// runtime, which breaks under webpack — the standard fix is to point the
// defaults at explicit URLs. Audit P1: both map pages did this by hotlinking
// unpkg.com, so every map view depended on a third-party CDN being up, fast,
// and unchanged. The icons now come from the installed leaflet package
// itself: bundled, versioned with the dependency, and served from our own
// origin. Importing this module once applies the fix app-wide.
function field(obj, key) {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
}
// A malformed/partial leaflet module (null export, missing Icon.Default,
// throwing getters, a frozen prototype whose _getIconUrl cannot be
// deleted in strict-mode modules, or a missing/throwing mergeOptions)
// must not crash the import itself and take the whole map page down:
// the icon fix is best-effort, and L is exported exactly as received.
function applyLeafletIconFix() {
    try {
        const def = field(field(L, "Icon"), "Default");
        const proto = field(def, "prototype");
        try {
            if (proto && (typeof proto === "object" || typeof proto === "function")) {
                delete proto._getIconUrl;
            }
        } catch (_) {}
        const mergeOptions = field(def, "mergeOptions");
        if (typeof mergeOptions === "function") {
            mergeOptions.call(def, { iconRetinaUrl, iconUrl, shadowUrl });
        }
    } catch (_) {}
}
applyLeafletIconFix();

export default L;
