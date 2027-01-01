// Map root redesign (owner screenshot 2027-01-01): Arabic basemap
// labels reversed, cluttered header above a small map, content
// scrolling under the floating bottom bar. Contracts: RTL text
// plugin registered + self-hosted, CSP allows the basemap host,
// fixed search/chips over a full-height map with a hard bottom
// boundary, category-icon markers, clean filter sheet, bottom
// listing card strip, sample labeling on the map.
import fs from "fs";
import path from "path";
import {
  categoryMarkerKind, cleanMapPins,
  MAP_BOTTOM_RESERVE, MAP_RTL_TEXT_PLUGIN_URL,
} from "../lib/reelsMap";

const root = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

describe("map redesign 2027-01-01 (web)", () => {
  test("RTL plugin: shared URL, registered before map creation, self-hosted file exists", () => {
    expect(MAP_RTL_TEXT_PLUGIN_URL).toBe("/mapbox-gl-rtl-text.min.js");
    const canvas = read("frontend/src/components/MapCanvas.jsx");
    expect(canvas).toContain("setRTLTextPlugin(MAP_RTL_TEXT_PLUGIN_URL, null, true)");
    expect(canvas.indexOf("registerRtlTextPlugin()"))
      .toBeLessThan(canvas.indexOf("new maplibregl.Map"));
    const plugin = read("frontend/public/mapbox-gl-rtl-text.min.js");
    expect(plugin.length).toBeGreaterThan(100000);
    expect(read("frontend/public/mapbox-gl-rtl-text.LICENSE.md"))
      .toContain("Mapbox");
    const routes = JSON.parse(read("frontend/public/_routes.json"));
    expect(routes.exclude).toContain("/mapbox-gl-rtl-text.min.js");
  });

  test("CSP allows the basemap host in connect-src and img-src", () => {
    const headers = read("frontend/public/_headers");
    const csp = headers.split("\n").find((l) => l.includes("Content-Security-Policy:"));
    expect(csp).toContain("connect-src 'self' https://tiles.openfreemap.org");
    expect(csp).toMatch(/img-src[^;]*https:\/\/tiles\.openfreemap\.org/);
    expect(csp).not.toContain("tile.openstreetmap.org");
  });

  test("category marker kinds: car/phone/home..., unknown falls back to pin", () => {
    expect(categoryMarkerKind("cars")).toBe("car");
    expect(categoryMarkerKind("phones")).toBe("phone");
    expect(categoryMarkerKind("realestate")).toBe("home");
    expect(categoryMarkerKind("furniture")).toBe("sofa");
    expect(categoryMarkerKind("nope")).toBe("pin");
    expect(categoryMarkerKind(null)).toBe("pin");
    const canvas = read("frontend/src/components/MapCanvas.jsx");
    expect(canvas).toContain("markerGlyphSvg(categoryMarkerKind(it.category))");
    expect(canvas).toContain("data-category-kind");
  });

  test("pins keep cover image + strict demo flag for the bottom card", () => {
    const [pin] = cleanMapPins([{
      id: "a", lat: 24.7, lng: 46.7, category: "cars", is_demo: 1,
      image: "https://media.shaary.net/x.jpg",
    }]);
    expect(pin.image).toBe("https://media.shaary.net/x.jpg");
    expect(pin.is_demo).toBe(1);
    const [real] = cleanMapPins([{
      id: "b", lat: 24.7, lng: 46.7, is_demo: "1",
      images: ["https://media.shaary.net/y.jpg"],
    }]);
    expect(real.is_demo).toBe(0);
    expect(real.image).toBe("https://media.shaary.net/y.jpg");
  });

  test("bottom boundary reserve covers bar + capsule protrusion + gap", () => {
    // 12 margin + 72 bar + 24 capsule protrusion + 12 gap.
    expect(MAP_BOTTOM_RESERVE).toBe(120);
    const page = read("frontend/src/pages/SearchAndMap.js");
    expect(page).toContain("MAP_BOTTOM_RESERVE");
    expect(page).toContain('data-testid="map-frame"');
  });

  test("MapPage: fixed search pill, chips, filter sheet, bottom card strip", () => {
    const page = read("frontend/src/pages/SearchAndMap.js");
    for (const id of [
      "map-search-input", "map-filters-btn", "map-category-chips",
      "map-category-all", "map-filters-sheet", "map-city-filter",
      "map-min-price", "map-max-price", "map-radius-filter",
      "map-locate-btn", "map-count", "map-pin-list", "map-empty",
      "map-error", "map-retry-btn", "map-coverage",
    ]) {
      expect(page).toContain(`data-testid="${id}"`);
    }
    expect(page).toContain("onPinSelect={selectPin}");
    expect(page).toContain("selectedId={selectedId}");
    // Old cluttered header row is gone.
    expect(page).not.toContain('className="max-w-7xl mx-auto px-3 sm:px-6 py-4 pb-24"');
    expect(page).not.toContain("h-[70dvh]");
  });

  test("MapCanvas: no rebuild on center change, selection instead of popup in discovery", () => {
    const canvas = read("frontend/src/components/MapCanvas.jsx");
    expect(canvas).toContain("map.easeTo({ center: centerIn, zoom, duration: 550 })");
    expect(canvas).toContain("selectCbRef.current(it)");
    expect(canvas).toContain('attributionControl: { compact: true }');
  });

  test("detail + post journeys pass the listing category to the pin", () => {
    expect(read("frontend/src/pages/ListingDetail.js"))
      .toContain("category: listing.category, is_demo: listing.is_demo");
    expect(read("frontend/src/pages/PostListing.js"))
      .toContain("category: form.category");
  });

  test("workers map API returns cover image + is_demo, country-scoped", () => {
    const workers = read("workers/src/discovery-routes.ts");
    expect(workers).toContain("coverById");
    expect(workers).toContain("demoById");
    expect(workers).toContain("is_demo: demoById.get");
    expect(workers).toContain("mediaPublicUrl(");
  });
});
