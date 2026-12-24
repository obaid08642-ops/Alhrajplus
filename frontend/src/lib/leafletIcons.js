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
// A bundled asset URL is only merged when it is a usable image URL: a
// bundler misconfiguration yielding an empty/non-string value, a
// javascript: URL, or bidi/control characters would otherwise be merged
// verbatim and break (or spoof) every marker. data:image/ stays allowed
// for inlined assets.
function validIconUrl(value) {
    if (typeof value !== "string") return "";
    const url = value.trim();
    if (!url || url.length > 1048576) return "";
    if (/[\u0000-\u001F\u007F<>"'`\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/.test(url)) return "";
    const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url);
    if (scheme) {
        const name = scheme[1].toLowerCase();
        if (name === "data") return /^data:image\//i.test(url) ? url : "";
        if (name !== "http" && name !== "https" && name !== "blob") return "";
    }
    return url;
}

function applyLeafletIconFix() {
    try {
        const def = field(field(L, "Icon"), "Default");
        const proto = field(def, "prototype");
        const mergeOptions = field(def, "mergeOptions");
        // _getIconUrl is Leaflet's own relative-path resolver: deleting it
        // before a successful merge (missing/throwing/no-op mergeOptions,
        // or no valid URL to merge) leaves markers resolving the default
        // relative filenames against the page path, which is worse than
        // not applying the fix at all. Merge first, verify it landed,
        // and only then delete.
        if (typeof mergeOptions !== "function") return;
        const merged = {};
        const retina = validIconUrl(iconRetinaUrl);
        const icon = validIconUrl(iconUrl);
        const shadow = validIconUrl(shadowUrl);
        if (retina) merged.iconRetinaUrl = retina;
        if (icon) merged.iconUrl = icon;
        if (shadow) merged.shadowUrl = shadow;
        if (!Object.keys(merged).length) return;
        mergeOptions.call(def, merged);
        const options = field(proto, "options");
        if (options && typeof options === "object") {
            for (const key of Object.keys(merged)) {
                if (field(options, key) !== merged[key]) return;
            }
        }
        try {
            if (proto && (typeof proto === "object" || typeof proto === "function")) {
                delete proto._getIconUrl;
            }
        } catch (_) {}
    } catch (_) {}
}
applyLeafletIconFix();

export default L;
