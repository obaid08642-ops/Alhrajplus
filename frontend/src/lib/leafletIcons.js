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
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({ iconRetinaUrl, iconUrl, shadowUrl });

export default L;
