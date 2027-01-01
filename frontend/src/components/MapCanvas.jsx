// S19 MapLibre canvas (lazy-loaded): OpenFreeMap vector basemap
// (production, free, no key; attribution auto-added by MapLibre).
// Replaces Leaflet + tile.openstreetmap.org, which is not a
// production tile provider. Modes:
//  - discovery: category-icon price markers + bounds callback on
//    moveend + onPinSelect (the page shows the bottom listing card;
//    no popup in this mode)
//  - single pin (listing detail)
//  - click-to-pin (post listing)
// An unconfigured/invalid style (tiles.configured=false from the
// API) renders an explicit blocked state, never a silent fallback.
//
// Arabic basemap labels: MapLibre GL JS does not shape or
// bidi-order Arabic text itself, so without the RTL text plugin
// place names render reversed/unjoined (الرياض mirrored). The
// plugin is self-hosted (CSP script-src 'self') and registered
// once, lazily, before the first map is created; it downloads only
// when the style first contains RTL text.
import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { tr } from "@/contexts/I18nContext";
import {
  categoryMarkerKind, cleanMapPins, tileStyleUrl,
  MAP_RTL_TEXT_PLUGIN_URL,
} from "@/lib/reelsMap";

let rtlPluginRegistered = false;
function registerRtlTextPlugin() {
  if (rtlPluginRegistered) return;
  rtlPluginRegistered = true;
  try {
    if (typeof maplibregl.setRTLTextPlugin === "function" &&
        maplibregl.getRTLTextPluginStatus?.() === "unavailable") {
      maplibregl.setRTLTextPlugin(MAP_RTL_TEXT_PLUGIN_URL, null, true);
    }
  } catch (_) { /* labels degrade, map still renders */ }
}

// Minimal stroke vector glyphs per marker kind (24 grid, stroke 2,
// round caps — same visual language as the category icon set).
// Static strings only; no listing data ever enters this markup.
const MARKER_GLYPHS = {
  car: '<path d="M5 16l1.6-5.2A2 2 0 0 1 8.5 9.5h7a2 2 0 0 1 1.9 1.3L19 16"/><path d="M4 16h16v3.5h-2.2M4 19.5h2.2M9.5 19.5h5"/><circle cx="7.5" cy="19" r="1.6"/><circle cx="16.5" cy="19" r="1.6"/>',
  phone: '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/>',
  home: '<path d="M4 11l8-7 8 7"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5h4v5"/>',
  laptop: '<rect x="5" y="5" width="14" height="10" rx="1.5"/><path d="M3.5 19h17"/>',
  sofa: '<path d="M6 11V8a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3v3"/><path d="M4 13a2 2 0 0 1 4 0v1h8v-1a2 2 0 0 1 4 0v3a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M6 20v-2M18 20v-2"/>',
  shirt: '<path d="M9 4L4 7l2 3 2-1v11h8V9l2 1 2-3-5-3a3 3 0 0 1-6 0z"/>',
  briefcase: '<rect x="3.5" y="8" width="17" height="11" rx="2"/><path d="M9 8V6a3 3 0 0 1 3-3v0a3 3 0 0 1 3 3v2"/><path d="M3.5 13h17"/>',
  paw: '<circle cx="7" cy="8" r="1.8"/><circle cx="12" cy="6" r="1.8"/><circle cx="17" cy="8" r="1.8"/><path d="M12 11c3 0 5.5 2.2 5.5 4.8 0 1.9-1.5 3.2-3.4 3.2-1.3 0-2.9-.7-4.2 0C8 19.8 6.5 18.5 6.5 16.6 6.5 13.2 9 11 12 11z"/>',
  wrench: '<path d="M14.5 6.5a4 4 0 0 1 5.3-3.8l-2.6 2.6 1.2 2.4 2.9-.7a4 4 0 0 1-5 4.3L8 19.5a2.1 2.1 0 0 1-3-3l8.2-8.3a4 4 0 0 1 1.3-1.7z"/>',
  forklift: '<path d="M3 17V9h7l3 5h4v3"/><path d="M18 4v13M18 17h3.5"/><circle cx="7" cy="19" r="1.8"/><circle cx="14.5" cy="19" r="1.8"/>',
  gamepad: '<path d="M7 8h10a5 5 0 0 1 4.9 6.2l-.7 2.6a2.5 2.5 0 0 1-4.3 1.2L15 16.5H9L7.1 18a2.5 2.5 0 0 1-4.3-1.2L2.1 14.2A5 5 0 0 1 7 8z"/><path d="M7.5 11v4M5.5 13h4"/><circle cx="16" cy="11.5" r="0.6"/><circle cx="18" cy="13.5" r="0.6"/>',
  baby: '<circle cx="12" cy="8" r="4"/><path d="M5 20c1-3.5 3.8-5 7-5s6 1.5 7 5"/>',
  book: '<path d="M5 4h13a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5z"/><path d="M5 17.5A1.5 1.5 0 0 1 6.5 16H19"/>',
  dumbbell: '<path d="M7 8v8M17 8v8M4 10v4M20 10v4M7 12h10"/>',
  leaf: '<path d="M5 19C5 11 11 5 20 4c0 9-5 15-13 15"/><path d="M5 19c2-5 5-8 9-10"/>',
  utensils: '<path d="M7 3v7M4.5 3v4a2.5 2.5 0 0 0 5 0V3M7 12.5V21"/><path d="M17 3c1.8 2 2.5 5 2.5 8H17v10"/>',
  heart: '<path d="M12 20S4 14.5 4 9.3A4.4 4.4 0 0 1 12 6a4.4 4.4 0 0 1 8 3.3C20 14.5 12 20 12 20z"/>',
  building: '<path d="M5 21V5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v16"/><path d="M15 10h3a1 1 0 0 1 1 1v10"/><path d="M3.5 21h17"/><path d="M8.5 8h3M8.5 12h3M8.5 16h3"/>',
  ticket: '<path d="M4 8a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2.5a2.5 2.5 0 0 0 0 5V18a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-2.5a2.5 2.5 0 0 0 0-5z"/><path d="M14 7v2M14 11v2M14 15v2"/>',
  gavel: '<path d="M13 6l5 5M11 4l6 6-2.5 2.5-6-6z"/><path d="M12.5 12.5L5 20"/><path d="M3 21h8"/>',
  pin: '<path d="M12 21s-6.5-5.4-6.5-10.5a6.5 6.5 0 0 1 13 0C18.5 15.6 12 21 12 21z"/><circle cx="12" cy="10.5" r="2.3"/>',
};
export function markerGlyphSvg(kind) {
  const glyph = MARKER_GLYPHS[kind] || MARKER_GLYPHS.pin;
  return '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${glyph}</svg>`;
}

function isObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
function coord(v, bound) {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && Math.abs(n) <= bound ? n : null;
}
function escapeHtml(v) {
  return String(v ?? "").slice(0, 200)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export default function MapCanvas(props) {
  const p = isObj(props) ? props : {};
  const items = cleanMapPins(Array.isArray(p.items) ? p.items : []);
  const myPos = Array.isArray(p.myPos) &&
    coord(p.myPos[0], 90) !== null && coord(p.myPos[1], 180) !== null
    ? [coord(p.myPos[1], 180), coord(p.myPos[0], 90)] : null;
  const centerIn = Array.isArray(p.center) &&
    coord(p.center[0], 90) !== null && coord(p.center[1], 180) !== null
    ? [coord(p.center[1], 180), coord(p.center[0], 90)] : [46.6753, 24.7136];
  const zoom = typeof p.zoom === "number" && Number.isFinite(p.zoom)
    ? Math.min(18, Math.max(2, p.zoom)) : 6;
  const styleUrl = tileStyleUrl(p.tiles);
  const selectedId = typeof p.selectedId === "string" ? p.selectedId : "";
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const markersRef = useRef([]);
  const [mapError, setMapError] = useState("");
  const boundsCbRef = useRef(p.onBoundsChange);
  boundsCbRef.current = p.onBoundsChange;
  const clickCbRef = useRef(p.onMapClick);
  clickCbRef.current = p.onMapClick;
  const selectCbRef = useRef(p.onPinSelect);
  selectCbRef.current = p.onPinSelect;
  // The map is built once per style. Center/zoom prop changes move
  // the camera (easeTo) instead of destroying the map — the old
  // rebuild-on-center-change reset zoom/tiles on every pin click
  // in the post-listing picker and every locate on discovery.
  const initialRef = useRef({ center: centerIn, zoom });
  const centerKey = `${centerIn[0]},${centerIn[1]},${zoom}`;

  useEffect(() => {
    if (!styleUrl || !containerRef.current) return undefined;
    registerRtlTextPlugin();
    let map = null;
    try {
      map = new maplibregl.Map({
        container: containerRef.current,
        style: styleUrl,
        center: initialRef.current.center,
        zoom: initialRef.current.zoom,
        attributionControl: { compact: true },
        scrollZoom: p.scrollWheelZoom !== false,
      });
    } catch (_) {
      setMapError("init");
      return undefined;
    }
    mapRef.current = map;
    // Mounted inside hidden wizard steps / closed <details>, the
    // container starts at 0x0 and MapLibre only tracks window
    // resize: without this the pin map stayed blank/small when
    // revealed. Observe the container itself.
    let resizeObserver = null;
    try {
      if (typeof ResizeObserver === "function" && containerRef.current) {
        resizeObserver = new ResizeObserver(() => {
          try { map.resize(); } catch (_) {}
        });
        resizeObserver.observe(containerRef.current);
      }
    } catch (_) { resizeObserver = null; }
    map.on("error", () => setMapError("tiles"));
    map.on("load", () => setMapError(""));
    let moveTimer = null;
    map.on("moveend", () => {
      if (typeof boundsCbRef.current !== "function") return;
      window.clearTimeout(moveTimer);
      moveTimer = window.setTimeout(() => {
        try {
          const b = map.getBounds();
          boundsCbRef.current({
            min_lat: b.getSouth(), max_lat: b.getNorth(),
            min_lng: b.getWest(), max_lng: b.getEast(),
          });
        } catch (_) {}
      }, 400);
    });
    map.on("click", (e) => {
      if (typeof clickCbRef.current === "function" && e?.lngLat) {
        clickCbRef.current({ lat: e.lngLat.lat, lng: e.lngLat.lng });
      }
    });
    return () => {
      try { resizeObserver?.disconnect(); } catch (_) {}
      window.clearTimeout(moveTimer);
      markersRef.current.forEach((m) => { try { m.remove(); } catch (_) {} });
      markersRef.current = [];
      try { map.remove(); } catch (_) {}
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [styleUrl]);

  const firstCenterRef = useRef(true);
  useEffect(() => {
    if (firstCenterRef.current) { firstCenterRef.current = false; return; }
    const map = mapRef.current;
    if (!map) return;
    try {
      map.easeTo({ center: centerIn, zoom, duration: 550 });
    } catch (_) {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [centerKey]);

  // Category-icon price markers (DOM markers; count capped by API).
  const itemsKey = JSON.stringify(items.map((i) =>
    [i.id, i.lat, i.lng, i.price, i.distance_km, i.category, i.is_demo]));
  const myPosKey = myPos ? myPos.join(",") : "";
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleUrl) return undefined;
    const render = () => {
      markersRef.current.forEach((m) => { try { m.remove(); } catch (_) {} });
      markersRef.current = [];
      for (const it of items) {
        const selected = selectedId !== "" && it.id === selectedId;
        const el = document.createElement("button");
        el.type = "button";
        el.setAttribute("data-testid", `map-pin-${it.id}`);
        el.setAttribute("data-category-kind", categoryMarkerKind(it.category));
        el.setAttribute("aria-label",
          `${it.title || tr("إعلان")}${it.is_demo ? ` — ${tr("عيّنة للعرض — ليست للبيع")}` : ""}`);
        el.setAttribute("aria-pressed", selected ? "true" : "false");
        const priceText = it.price !== null && it.price > 0
          ? `${it.price.toLocaleString()} ${it.currency_code}` : "";
        el.innerHTML =
          markerGlyphSvg(categoryMarkerKind(it.category)) +
          (priceText ? `<span dir="auto">${escapeHtml(priceText)}</span>` : "");
        el.style.cssText =
          "display:inline-flex;align-items:center;gap:5px;direction:ltr;" +
          (selected
            ? "background:var(--brand-black);color:var(--on-media);transform:scale(1.12);z-index:3;"
            : "background:var(--surface);color:var(--primary-text);") +
          "border:1.5px solid var(--surface);outline:1px solid var(--border-strong);" +
          "border-radius:9999px;padding:5px 10px 5px 8px;font-weight:800;" +
          "font-size:12px;line-height:1;box-shadow:0 6px 18px var(--media-overlay);" +
          "cursor:pointer;transition:transform 160ms ease";
        const marker = new maplibregl.Marker({ element: el, anchor: "bottom" })
          .setLngLat([it.lng, it.lat]);
        if (typeof selectCbRef.current === "function") {
          el.addEventListener("click", (ev) => {
            ev.stopPropagation();
            selectCbRef.current(it);
          });
        } else {
          const dist = it.distance_km !== null
            ? `<div>${escapeHtml(it.distance_km)} ${escapeHtml(tr("كم"))}</div>` : "";
          const popup = new maplibregl.Popup({ offset: 18 }).setHTML(
            `<div dir="auto"><div style="font-weight:700">${escapeHtml(it.title)}</div>` +
            (it.is_demo
              ? `<div style="font-weight:800">${escapeHtml(tr("عيّنة للعرض — ليست للبيع"))}</div>` : "") +
            (priceText
              ? `<div style="color:var(--primary-text);font-weight:800">${escapeHtml(priceText)}</div>` : "") +
            (it.city ? `<div>${escapeHtml(it.city)}</div>` : "") + dist +
            `<a href="/listing/${encodeURIComponent(it.id)}">${escapeHtml(tr("عرض الإعلان"))}</a></div>`);
          marker.setPopup(popup);
        }
        marker.addTo(map);
        markersRef.current.push(marker);
      }
      if (myPos) {
        const el = document.createElement("div");
        el.setAttribute("aria-label", tr("موقعك الحالي"));
        el.style.cssText =
          "width:16px;height:16px;border-radius:9999px;background:var(--primary);" +
          "border:3px solid var(--surface);box-shadow:0 0 0 6px var(--primary-tint)";
        const marker = new maplibregl.Marker({ element: el })
          .setLngLat(myPos)
          .setPopup(new maplibregl.Popup({ offset: 14 })
            .setText(tr("موقعك الحالي")))
          .addTo(map);
        markersRef.current.push(marker);
      }
    };
    if (map.loaded()) render();
    else map.once("load", render);
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsKey, myPosKey, styleUrl, selectedId]);

  if (!styleUrl) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-[var(--surface-elevated)] p-6 text-center"
        data-testid="map-tiles-blocked" role="alert">
        <p className="font-arabic text-sm text-[var(--text)]">
          {tr("مزود بلاطات الخريطة غير مهيأ حاليًا")}
        </p>
      </div>
    );
  }
  return (
    <div className="relative w-full h-full" dir="ltr">
      <div ref={containerRef} className="w-full h-full" data-testid="map-canvas" />
      {mapError && (
        <div className="absolute top-3 inset-x-0 flex justify-center pointer-events-none">
          <span className="rounded-full bg-[var(--danger)]/90 text-[var(--on-danger)] px-3 py-1.5 text-xs font-arabic shadow" role="alert">
            {tr("تعذر تحميل بلاطات الخريطة")}
          </span>
        </div>
      )}
    </div>
  );
}
