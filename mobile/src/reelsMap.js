// S19 shared Reels + discovery-map contract (web copy; mobile copy
// at mobile/src/reelsMap.js must stay identical in behaviour).
// One duration law: 60s, mirroring workers MEDIA_CAPS.
// One basemap law: OpenFreeMap style (production, free, no key);
// tile.openstreetmap.org is never a valid tile source here.

export const REEL_MAX_DURATION_MS = 60000;
export const MAP_STYLE_DEFAULT_URL =
  "https://tiles.openfreemap.org/styles/liberty";

/** MapLibre GL JS cannot shape/bidi-order Arabic (or Hebrew) basemap
 *  labels by itself: without the RTL text plugin every Arabic place
 *  name renders reversed and unjoined (الرياض mirrored). The plugin
 *  is self-hosted (CSP script-src is 'self' only) and registered
 *  lazily by the web map canvas before the first map is created.
 *  Native MapLibre (Android/iOS) shapes text in the SDK and needs
 *  no plugin. */
export const MAP_RTL_TEXT_PLUGIN_URL = "/mapbox-gl-rtl-text.min.js";

/** Bottom boundary law (web + native): the floating bottom bar is
 *  12 margin + 72 tall with the add capsule protruding 24 above it,
 *  so map content ends 12 + 72 + 24 + 12 gap = 120 above the safe
 *  area bottom and never scrolls/pans under the bar. */
export const MAP_BOTTOM_RESERVE = 120;

/** Category slug -> marker icon kind. One vector icon per listing
 *  category on the map (car, phone, home, ...); unknown slugs fall
 *  back to the generic pin kind, never an emoji. */
const MARKER_KINDS = {
  cars: "car", phones: "phone", realestate: "home",
  electronics: "laptop", furniture: "sofa", personal: "shirt",
  jobs: "briefcase", pets: "paw", livestock: "paw",
  services: "wrench", equipment: "forklift", games: "gamepad",
  kids: "baby", books: "book", books_courses: "book",
  sports: "dumbbell", garden: "leaf", food: "utensils",
  beauty_health: "heart", business: "building",
  tickets_events: "ticket", auctions: "gavel",
};
export function categoryMarkerKind(slug) {
  const key = typeof slug === "string" ? slug.trim().toLowerCase() : "";
  return MARKER_KINDS[key] || "pin";
}

export const COUNTRY_CENTERS = {
  SA: { lat: 24.7136, lng: 46.6753, zoom: 6 },
  AE: { lat: 24.4539, lng: 54.3773, zoom: 7 },
  KW: { lat: 29.3759, lng: 47.9774, zoom: 9 },
  QA: { lat: 25.2854, lng: 51.531, zoom: 9 },
  BH: { lat: 26.2285, lng: 50.586, zoom: 10 },
  OM: { lat: 23.588, lng: 58.3829, zoom: 8 },
  EG: { lat: 30.0444, lng: 31.2357, zoom: 7 },
};

export function countryCenter(cc) {
  const c = COUNTRY_CENTERS[String(cc || "").toUpperCase()];
  return c ? { ...c, source: "country" } : null;
}

function isObj(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function safeId(v) {
  const s = typeof v === "number" && Number.isFinite(v) ? String(v)
    : typeof v === "string" ? v.trim() : "";
  return /^[A-Za-z0-9_-]{1,128}$/.test(s) &&
    s !== "__proto__" && s !== "constructor" ? s : null;
}
export function safeMediaUrl(v) {
  if (typeof v !== "string") return "";
  const s = v.trim();
  if (!s || s.length > 2048 || /[\s\\]/.test(s)) return "";
  if (s.startsWith("/")) return s.startsWith("//") ? "" : s;
  try {
    const u = new URL(s);
    if ((u.protocol !== "https:" && u.protocol !== "http:") ||
        u.username || u.password) return "";
    return u.href;
  } catch (_) { return ""; }
}
function safeCount(v) {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}
function safeCoord(v, bound) {
  const n = typeof v === "number" ? v
    : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && Math.abs(n) <= bound ? n : null;
}

/** Normalize one reel from the short-videos contract (videos[] +
 *  poster + reel_view_count). Returns null when unplayable so the
 *  feed never renders a dead player. */
export function cleanReel(raw) {
  if (!isObj(raw)) return null;
  const id = safeId(raw.id);
  if (!id) return null;
  const videoObj = isObj(raw.video) ? raw.video : {};
  const candidates = [
    ...(Array.isArray(raw.videos) ? raw.videos : []),
    raw.video_url, videoObj.url,
    typeof raw.video === "string" ? raw.video : null,
  ];
  const videos = [...new Set(candidates.map(safeMediaUrl).filter(Boolean))]
    .slice(0, 5);
  if (!videos.length) return null;
  const poster = safeMediaUrl(raw.poster_url) || safeMediaUrl(raw.poster) ||
    safeMediaUrl(videoObj.poster_url) ||
    (Array.isArray(raw.images) ? safeMediaUrl(raw.images[0]) : "");
  const durationMs = safeCount(videoObj.duration_ms ?? raw.duration_ms);
  return {
    ...raw,
    id,
    videos,
    video_url: videos[0],
    poster: poster || null,
    poster_url: poster || null,
    images: poster ? [poster] : [],
    user_id: safeId(raw.user_id) || safeId(raw.seller_id),
    seller_id: safeId(raw.seller_id) || safeId(raw.user_id),
    category_id: safeId(raw.category_id),
    city_id: safeId(raw.city_id),
    reel_view_count: safeCount(raw.reel_view_count),
    captions_url: safeMediaUrl(raw.captions_url) || safeMediaUrl(videoObj.captions_url) || null,
    duration_ms: durationMs || null,
  };
}

export function cleanReels(raw) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(raw)) return out;
  for (const item of raw.slice(0, 200)) {
    const reel = cleanReel(item);
    if (reel && !seen.has(reel.id)) { seen.add(reel.id); out.push(reel); }
  }
  return out;
}

/** Normalize one map pin: price + distance ride along, coordinates
 *  are required, no invented "featured" flag ever. */
export function cleanMapPin(raw) {
  if (!isObj(raw)) return null;
  const id = safeId(raw.id);
  const lat = safeCoord(raw.lat, 90);
  const lng = safeCoord(raw.lng, 180);
  if (!id || lat === null || lng === null) return null;
  const priceMinor = raw.price_minor === null || raw.price_minor === undefined
    ? null : safeCount(raw.price_minor);
  const price = typeof raw.price === "number" && Number.isFinite(raw.price)
    ? raw.price : null;
  const distance = typeof raw.distance_km === "number" &&
    Number.isFinite(raw.distance_km) && raw.distance_km >= 0
    ? Math.round(raw.distance_km * 10) / 10 : null;
  return {
    ...raw,
    id, lat, lng,
    title: typeof raw.title === "string" ? raw.title.slice(0, 300) : "",
    price_minor: priceMinor,
    price,
    currency: typeof (raw.currency_code || raw.currency) === "string"
      ? String(raw.currency_code || raw.currency).slice(0, 8) : "",
    currency_code: typeof (raw.currency_code || raw.currency) === "string"
      ? String(raw.currency_code || raw.currency).slice(0, 8) : "",
    category_id: safeId(raw.category_id),
    category: typeof raw.category === "string" ? raw.category.slice(0, 64) : "",
    category_name_ar: typeof raw.category_name_ar === "string"
      ? raw.category_name_ar.slice(0, 100) : "",
    // Sample listings must stay labeled on the map too (strict 1/true).
    is_demo: raw.is_demo === 1 || raw.is_demo === true ? 1 : 0,
    image: safeMediaUrl(raw.image) ||
      safeMediaUrl(Array.isArray(raw.images) ? raw.images[0] : ""),
    city_id: safeId(raw.city_id),
    city: typeof raw.city === "string" ? raw.city.slice(0, 100) : "",
    distance_km: distance,
    images: (Array.isArray(raw.images) ? raw.images : [])
      .map(safeMediaUrl).filter(Boolean).slice(0, 5),
  };
}

export function cleanMapPins(raw) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(raw)) return out;
  for (const item of raw.slice(0, 500)) {
    const pin = cleanMapPin(item);
    if (pin && !seen.has(pin.id)) { seen.add(pin.id); out.push(pin); }
  }
  return out;
}

/** Build map/nearby params. category_id is the canonical filter --
 *  the pre-S19 clients sent category=<slug> and the server ignored
 *  it; that spelling is never emitted again. */
export function mapParams(input = {}) {
  const params = { limit: 200 };
  const cc = typeof input.country === "string" &&
    /^[A-Za-z]{2}$/.test(input.country) ? input.country.toUpperCase() : "";
  if (cc) params.country_code = cc;
  const categoryId = safeId(input.categoryId);
  if (categoryId) params.category_id = categoryId;
  const cityId = safeId(input.cityId);
  if (cityId) params.city_id = cityId;
  if (typeof input.q === "string" && input.q.trim()) {
    params.q = input.q.trim().slice(0, 200);
  }
  const b = isObj(input.bounds) ? input.bounds : null;
  if (b) {
    const minLat = safeCoord(b.min_lat, 90);
    const maxLat = safeCoord(b.max_lat, 90);
    const minLng = safeCoord(b.min_lng, 180);
    const maxLng = safeCoord(b.max_lng, 180);
    if (minLat !== null && maxLat !== null && minLat <= maxLat &&
        minLng !== null && maxLng !== null && minLng <= maxLng) {
      params.min_lat = minLat; params.max_lat = maxLat;
      params.min_lng = minLng; params.max_lng = maxLng;
    }
  }
  const near = isObj(input.near) ? input.near : null;
  if (near) {
    const lat = safeCoord(near.lat, 90);
    const lng = safeCoord(near.lng, 180);
    const radius = typeof near.radius_km === "number" ? near.radius_km
      : Number(near.radius_km);
    if (lat !== null && lng !== null && Number.isFinite(radius) &&
        radius >= 0.1 && radius <= 500) {
      params.lat = lat; params.lng = lng;
      params.radius_km = Math.round(radius * 10) / 10;
    }
  }
  for (const [key, name] of [
    ["minPriceMinor", "min_price_minor"],
    ["maxPriceMinor", "max_price_minor"],
  ]) {
    const v = input[key];
    if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) {
      params[name] = v;
    }
  }
  if (params.min_price_minor !== undefined &&
      params.max_price_minor !== undefined &&
      params.min_price_minor > params.max_price_minor) {
    delete params.min_price_minor;
    delete params.max_price_minor;
  }
  return params;
}

/** Resolve the basemap style from the server tiles config. An
 *  invalid/unconfigured provider returns null (explicit blocked
 *  state) -- never a silent OSM-tile fallback. */
export function tileStyleUrl(tiles) {
  if (tiles === undefined || tiles === null) return MAP_STYLE_DEFAULT_URL;
  if (!isObj(tiles) || tiles.configured === false) return null;
  const raw = typeof tiles.style_url === "string" ? tiles.style_url.trim() : "";
  if (!raw) return MAP_STYLE_DEFAULT_URL;
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    if (u.protocol !== "https:" || u.username || u.password ||
        host === "tile.openstreetmap.org" ||
        host.endsWith(".tile.openstreetmap.org")) return null;
    return u.href;
  } catch (_) { return null; }
}

export function isTimeoutError(err) {
  if (!err || typeof err !== "object") return false;
  const code = typeof err.code === "string" ? err.code : "";
  const message = typeof err.message === "string" ? err.message : "";
  return code === "ECONNABORTED" || code === "ETIMEDOUT" ||
    /timeout/i.test(message);
}

export const REEL_REPORT_REASONS = [
  "spam", "scam", "prohibited_item", "wrong_category",
  "offensive", "duplicate", "other",
];

export function reelReportPayload(listingId, reason) {
  const id = safeId(listingId);
  if (!id) return null;
  return {
    target_type: "listing",
    target_id: id,
    reason: REEL_REPORT_REASONS.includes(reason) ? reason : "other",
    details: "reel",
  };
}
