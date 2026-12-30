// S19 MapLibre canvas (lazy-loaded): OpenFreeMap vector basemap
// (production, free, no key; attribution auto-added by MapLibre).
// Replaces Leaflet + tile.openstreetmap.org, which is not a
// production tile provider. Modes:
//  - discovery: clustered price pins + bounds callback on moveend
//  - single pin (listing detail)
//  - click-to-pin (post listing)
// An unconfigured/invalid style (tiles.configured=false from the
// API) renders an explicit blocked state, never a silent fallback.
import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { tr } from "@/contexts/I18nContext";
import { cleanMapPins, tileStyleUrl } from "@/lib/reelsMap";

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
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const markersRef = useRef([]);
  const [mapError, setMapError] = useState("");
  const boundsCbRef = useRef(p.onBoundsChange);
  boundsCbRef.current = p.onBoundsChange;
  const clickCbRef = useRef(p.onMapClick);
  clickCbRef.current = p.onMapClick;
  const centerKey = `${centerIn[0]},${centerIn[1]},${zoom},${styleUrl || ""}`;

  useEffect(() => {
    if (!styleUrl || !containerRef.current) return undefined;
    let map = null;
    try {
      map = new maplibregl.Map({
        container: containerRef.current,
        style: styleUrl,
        center: centerIn,
        zoom,
        attributionControl: { compact: false },
        scrollZoom: p.scrollWheelZoom !== false,
      });
    } catch (_) {
      setMapError("init");
      return undefined;
    }
    mapRef.current = map;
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
      window.clearTimeout(moveTimer);
      markersRef.current.forEach((m) => { try { m.remove(); } catch (_) {} });
      markersRef.current = [];
      try { map.remove(); } catch (_) {}
      mapRef.current = null;
    };
    // Rebuild only when center/style identity changes; pins update below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [centerKey]);

  // Price pins (DOM markers; count is capped at 200 by the API).
  const itemsKey = JSON.stringify(items.map((i) => [i.id, i.lat, i.lng, i.price, i.distance_km]));
  const myPosKey = myPos ? myPos.join(",") : "";
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleUrl) return undefined;
    const render = () => {
      markersRef.current.forEach((m) => { try { m.remove(); } catch (_) {} });
      markersRef.current = [];
      for (const it of items) {
        const el = document.createElement("button");
        el.type = "button";
        el.setAttribute("data-testid", `map-pin-${it.id}`);
        el.setAttribute("aria-label", it.title || tr("إعلان"));
        const priceText = it.price !== null && it.price > 0
          ? `${it.price.toLocaleString()} ${it.currency_code}` : "•";
        el.textContent = priceText;
        el.style.cssText =
          "background:var(--primary);color:var(--on-primary);border:2px solid var(--surface);" +
          "border-radius:9999px;padding:4px 10px;font-weight:800;" +
          "font-size:12px;box-shadow:0 4px 14px var(--media-overlay);cursor:pointer";
        const dist = it.distance_km !== null
          ? `<div>${escapeHtml(it.distance_km)} ${escapeHtml(tr("كم"))}</div>` : "";
        const popup = new maplibregl.Popup({ offset: 18 }).setHTML(
          `<div dir="auto"><div style="font-weight:700">${escapeHtml(it.title)}</div>` +
          (it.price !== null && it.price > 0
            ? `<div style="color:var(--primary-text);font-weight:800">${escapeHtml(it.price.toLocaleString())} ${escapeHtml(it.currency_code)}</div>` : "") +
          (it.city ? `<div>${escapeHtml(it.city)}</div>` : "") + dist +
          `<a href="/listing/${encodeURIComponent(it.id)}">${escapeHtml(tr("عرض الإعلان"))}</a></div>`);
        const marker = new maplibregl.Marker({ element: el })
          .setLngLat([it.lng, it.lat]).setPopup(popup).addTo(map);
        markersRef.current.push(marker);
      }
      if (myPos) {
        const el = document.createElement("div");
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
      if (p.singlePin && items.length === 1) {
        // detail mode: pin already centered by props
      }
    };
    if (map.loaded()) render();
    else map.once("load", render);
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsKey, myPosKey, styleUrl]);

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
    <div className="relative w-full h-full">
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
