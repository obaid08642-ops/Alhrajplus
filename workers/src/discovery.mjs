// Phase 2 slice B pure logic: map bounds, collections input, share-pack,
// honest-unconfigured AI helpers, honest geo, seed-pack validation.
// No invented data anywhere: unconfigured providers return nulls, geo
// answers only from Cloudflare cf.country, reverse geocoding is null
// until a real provider is wired.
import { isSupportedCountry, normalizeArabic } from './logic.mjs';
import { formatMinor as formatIsoMinor } from './currency.mjs';
import { maskAiText } from './ai-listing.mjs';

export const COLLECTION_MAX_ITEMS = 100;
export const COLLECTION_MAX_MEMBERS = 50;
export const MAP_MAX_LIMIT = 200;

// Fold Arabic-Indic (U+0660-0669), Eastern Arabic (U+06F0-06F9) and
// fullwidth (U+FF10-FF19) digits 1:1 to ASCII: Egypt/Gulf clients may
// send coordinates/limits typed with local digits.
function foldDigits(str) {
  return str.replace(/[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]/g, (c) => {
    const cp = c.codePointAt(0);
    const zero = cp >= 0xff10 ? 0xff10 : cp >= 0x06f0 ? 0x06f0 : 0x0660;
    return String(cp - zero);
  });
}

const DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

// Strict decimal only: Number() also accepts hex (0x10), booleans and
// single-element arrays, none of which are coordinates or limits.
function parseDecimal(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 'invalid';
  if (typeof raw !== 'string') return 'invalid';
  const folded = foldDigits(raw.trim());
  if (!DECIMAL_RE.test(folded)) return 'invalid';
  const n = Number(folded);
  return Number.isFinite(n) ? n : 'invalid';
}

function parseCoord(raw, bound) {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return null;
  const n = parseDecimal(raw);
  if (n === 'invalid' || Math.abs(n) > bound) return 'invalid';
  return n;
}

/** Validate a map viewport as a whole. Half-supplied pairs, NaN/inf,
 *  out-of-range and swapped bounds are errors, never silently ignored
 *  (ignoring would widen the query). Bounds may cross a border; the
 *  country predicate in SQL is what isolates, not the bbox. */
export function parseMapBounds(params) {
  const get = (k) => (!params ? null : typeof params.get === 'function' ? params.get(k) : params[k] ?? null);
  const out = {};
  for (const [name, bound] of [['lat', 90], ['lng', 180]]) {
    const lo = parseCoord(get(`min_${name}`), bound);
    const hi = parseCoord(get(`max_${name}`), bound);
    if ((lo === null) !== (hi === null)) {
      return { error: `min_${name}_and_max_${name}_must_be_given_together` };
    }
    if (lo === 'invalid' || hi === 'invalid') return { error: `${name}_bounds_out_of_range` };
    if (lo !== null && lo > hi) return { error: `min_${name}_must_not_exceed_max_${name}` };
    out[`min_${name}`] = lo;
    out[`max_${name}`] = hi;
  }
  return { bounds: out };
}

export function parseMapLimit(raw) {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return 200;
  const n = parseDecimal(raw);
  if (n === 'invalid' || !Number.isInteger(n) || n < 1) return null;
  return Math.min(n, MAP_MAX_LIMIT);
}

/** Map pins are rounded to ~110m: exact seller coordinates never leave
 *  through the map surface. */
export function roundCoord(n) {
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null;
}

// --- S19 discovery map ------------------------------------------------------
// Default basemap: OpenFreeMap public instance (production vector
// tiles, free, no API key, no view limits; attribution is added by
// MapLibre from the style). The OSM Foundation tile servers
// (tile.openstreetmap.org) are NOT a production tile provider and
// must never be pointed at by the app, so that host is rejected even
// if an operator configures it. MAP_STYLE_URL overrides the style
// (e.g. a self-hosted OpenFreeMap instance) with no code change.
export const MAP_STYLE_DEFAULT_URL =
  'https://tiles.openfreemap.org/styles/liberty';
export const MAP_STYLE_ATTRIBUTION =
  'OpenFreeMap © OpenMapTiles Data from OpenStreetMap';

export function mapStyleConfig(env = {}) {
  const raw = env && typeof env === 'object' ? env.MAP_STYLE_URL : null;
  const providerRaw = env && typeof env === 'object'
    ? env.MAP_TILE_PROVIDER : null;
  const provider = typeof providerRaw === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(providerRaw.trim())
    ? providerRaw.trim() : 'OpenFreeMap';
  if (raw === null || raw === undefined || raw === '') {
    return {
      provider, style_url: MAP_STYLE_DEFAULT_URL,
      attribution: MAP_STYLE_ATTRIBUTION, configured: true,
      self_hostable: true,
    };
  }
  let parsed = null;
  try { parsed = new URL(String(raw)); } catch { parsed = null; }
  const host = parsed ? parsed.hostname.toLowerCase() : '';
  const ok = parsed && parsed.protocol === 'https:' &&
    !parsed.username && !parsed.password && !parsed.search &&
    !parsed.hash && host.includes('.') &&
    host !== 'tile.openstreetmap.org' &&
    !host.endsWith('.tile.openstreetmap.org');
  if (!ok) {
    // Explicitly unconfigured: clients must show a blocked-map state
    // (pins list still works), never a silent OSM-tile fallback.
    return {
      provider, style_url: null, attribution: MAP_STYLE_ATTRIBUTION,
      configured: false, reason: 'map_style_url_invalid',
      self_hostable: true,
    };
  }
  return {
    provider, style_url: parsed.href,
    attribution: MAP_STYLE_ATTRIBUTION, configured: true,
    self_hostable: true,
  };
}

// Country map centers (capital-area viewports) for the seven markets.
// Used only as the initial camera when neither the viewer position
// nor a selected city nor any pin is known -- never as a fake
// "near you" claim.
export const COUNTRY_CENTERS = Object.freeze({
  SA: { lat: 24.7136, lng: 46.6753, zoom: 6, city_ar: 'الرياض' },
  AE: { lat: 24.4539, lng: 54.3773, zoom: 7, city_ar: 'أبوظبي' },
  KW: { lat: 29.3759, lng: 47.9774, zoom: 9, city_ar: 'مدينة الكويت' },
  QA: { lat: 25.2854, lng: 51.531, zoom: 9, city_ar: 'الدوحة' },
  BH: { lat: 26.2285, lng: 50.586, zoom: 10, city_ar: 'المنامة' },
  OM: { lat: 23.588, lng: 58.3829, zoom: 8, city_ar: 'مسقط' },
  EG: { lat: 30.0444, lng: 31.2357, zoom: 7, city_ar: 'القاهرة' },
});

export function countryCenter(country) {
  const c = COUNTRY_CENTERS[String(country || '').toUpperCase()];
  return c ? { ...c, source: 'country' } : null;
}

export function haversineKm(lat1, lng1, lat2, lng2) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Near-me filter: lat+lng+radius_km arrive together or not at all.
 *  A partial trio is an error, never a silently widened country map. */
export function parseNearParams(get) {
  const latRaw = get('lat');
  const lngRaw = get('lng');
  const radiusRaw = get('radius_km');
  const present = [latRaw, lngRaw, radiusRaw]
    .filter((v) => v !== null && v !== undefined && v !== '').length;
  if (present === 0) return { near: null };
  if (present !== 3) return { error: 'near_params_incomplete' };
  const lat = parseCoord(latRaw, 90);
  const lng = parseCoord(lngRaw, 180);
  const radius = parseDecimal(radiusRaw);
  if (lat === null || lat === 'invalid' || lng === null ||
      lng === 'invalid' || radius === 'invalid' ||
      radius < 0.1 || radius > 500) {
    return { error: 'near_params_invalid' };
  }
  return { near: { lat, lng, radius_km: radius } };
}

/** Price filter in minor units (the stored truth): integers only,
 *  min <= max, either side may stand alone. */
export function parsePriceRange(get) {
  const parse = (raw) => {
    if (raw === null || raw === undefined || raw === '') return null;
    const n = parseDecimal(raw);
    if (n === 'invalid' || !Number.isSafeInteger(n) || n < 0 ||
        n > 1000000000000) return 'invalid';
    return n;
  };
  const min = parse(get('min_price_minor'));
  const max = parse(get('max_price_minor'));
  if (min === 'invalid' || max === 'invalid') {
    return { error: 'price_range_invalid' };
  }
  if (min !== null && max !== null && min > max) {
    return { error: 'price_range_inverted' };
  }
  return { min_price_minor: min, max_price_minor: max };
}

export function validateCollectionInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'body_invalid' };
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (title.length < 2 || title.length > 80) return { error: 'title_invalid' };
  let listingIds = [];
  if (body.listing_ids !== undefined) {
    if (!Array.isArray(body.listing_ids) || body.listing_ids.length > COLLECTION_MAX_ITEMS) {
      return { error: 'listing_ids_invalid' };
    }
    for (const id of body.listing_ids) {
      if (typeof id !== 'string' || id.trim() === '' || id.length > 128) {
        return { error: 'listing_ids_invalid' };
      }
      const trimmed = id.trim();
      if (!listingIds.includes(trimmed)) listingIds.push(trimmed);
    }
  }
  return { title, listingIds };
}

export function validateListingIdInput(body) {
  const id = body && typeof body === 'object' ? body.listing_id : null;
  if (typeof id !== 'string' || id.trim() === '' || id.length > 128) return null;
  return id.trim();
}

/** Canonical share URL always carries the listing country in the path
 *  (/<cc>/listings/<slug|id>) so a shared link can never resolve in a
 *  different market. OG image is null until media (Phase 3) exists. */
export function sharePack({ siteUrl, listing }) {
  const base = String(siteUrl || '').replace(/\/+$/, '');
  const cc = String(listing.country_code).toLowerCase();
  const key = listing.slug || listing.id;
  // encodeURIComponent leaves '.'/'..' bare: a dot-segment key would
  // normalize out of /listings/ when a browser resolves the share URL.
  const keySegment = key === '.' || key === '..'
    ? encodeURIComponent(key).replace(/\./g, '%2E')
    : encodeURIComponent(key);
  const url = `${base}/${cc}/listings/${keySegment}`;
  const priceValid = Number.isInteger(listing.price_minor) && listing.price_minor >= 0;
  const priceText = !priceValid
    ? ''
    : `${formatMinor(listing.price_minor, listing.currency_code)} ${listing.currency_code}`.trim();
  const description = [priceText, listing.city_name_ar, listing.category_name_ar]
    .filter(Boolean).join(' · ');
  return {
    url,
    canonical_url: url,
    country_code: listing.country_code,
    title: listing.title,
    price_text: priceText,
    text: [listing.title, priceText, url].filter(Boolean).join('\n'),
    og: {
      'og:type': 'product',
      'og:title': listing.title,
      'og:description': description || listing.title,
      'og:url': url,
      'og:image': null,
      'og:locale': 'ar',
      'product:price:amount': priceValid ? formatMinor(listing.price_minor, listing.currency_code) : null,
      'product:price:currency': listing.currency_code,
    },
  };
}

export function formatMinor(minor, currency) {
  return formatIsoMinor(minor, currency ?? 'SAR');
}

// --- Honest AI helpers: provider not wired in this slice. -------------
const AI_REASON = 'ai_provider_not_wired';
export function aiPriceSuggestBody(country, currencyCode) {
  return {
    configured: false, reason: AI_REASON, country_code: country,
    currency_code: currencyCode ?? null, suggested: null, p25: null,
    median: null, p75: null, sample_size: null, confidence: null,
    method: null,
  };
}
export function aiValuationBody(country, currencyCode, listingId = null) {
  return {
    configured: false, reason: AI_REASON, country_code: country,
    currency_code: currencyCode ?? null, listing_id: listingId,
    estimate: null, estimate_reason: AI_REASON, reason_detail: null,
    expected_days_to_sell: null, position: null, sample_size: null,
    confidence: null,
  };
}
export function aiDescriptionBody(country) {
  return {
    configured: false, reason: AI_REASON, country_code: country,
    title: null, description: null, category_id: null, subcategory_id: null,
    attributes: null, price_suggestion: null,
    // Client contract keys (web PostListing / mobile PostScreen
    // cleanAiReview): present as honest nulls when no provider runs,
    // filled only from a validated provider answer.
    category_key: null, subcategory_key: null, confidence: null,
    price_confidence: null, suggested_price_min: null,
    suggested_price_max: null, sample_size: 0,
    suggested_price_range: {
      min: null, max: null, mid: null, confidence: null, sample_size: 0,
    },
    field_suggestions: [],
  };
}

const AUTOFILL_CONTROL_RE =
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;
function autofillText(value, max) {
  if (typeof value !== 'string') return null;
  const clean = value.replace(AUTOFILL_CONTROL_RE, ' ')
    .replace(/[ \t]{2,}/g, ' ').trim();
  return clean === '' ? null : clean.slice(0, max);
}
function autofillConfidence(value) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value)) : null;
}

/** Strictly clean a provider autofill answer. `categories` is the
 *  in-country taxonomy [{slug, children:[slug]}]; a category or
 *  subcategory the model invents (or one from another country, whose
 *  slugs simply are not in this list) becomes null, never a guess the
 *  seller did not make. Text is control/bidi-stripped and capped;
 *  field suggestions keep only slug-shaped keys with scalar values. */
export function cleanAutofillResult(raw, categories) {
  const out = {
    category_key: null, subcategory_key: null, title: null,
    description: null, confidence: null, field_suggestions: [],
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const cats = Array.isArray(categories) ? categories : [];
  const cat = cats.find((c) => c && c.slug === raw.category_key);
  if (cat) {
    out.category_key = cat.slug;
    const children = Array.isArray(cat.children) ? cat.children : [];
    if (children.includes(raw.subcategory_key)) {
      out.subcategory_key = raw.subcategory_key;
    }
  }
  out.title = maskAiText(autofillText(raw.title, 120) ?? '');
  out.description = maskAiText(autofillText(raw.description, 2000) ?? '');
  out.confidence = autofillConfidence(raw.confidence);
  const sugg = Array.isArray(raw.field_suggestions)
    ? raw.field_suggestions.slice(0, 20) : [];
  for (const item of sugg) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (typeof item.key !== 'string' ||
        !/^[a-z][a-z0-9_]{0,63}$/.test(item.key) ||
        item.key === 'vin' || item.key === 'imei') continue;
    let value = null;
    if (typeof item.value === 'string') value = maskAiText(autofillText(item.value, 200) ?? '');
    else if (typeof item.value === 'number' && Number.isFinite(item.value)) {
      value = item.value;
    } else if (typeof item.value === 'boolean') value = item.value;
    if (value === null) continue;
    out.field_suggestions.push({
      key: item.key, value,
      confidence: autofillConfidence(item.confidence),
    });
  }
  return out;
}

/** Bounded AI-helper input: country/category/city ids and free text are
 *  shape-checked even though no provider runs, so wiring one later
 *  cannot inherit an unbounded surface. */
export function validateAiInput(body) {
  if (body === null || body === undefined) return { value: {} };
  if (typeof body !== 'object' || Array.isArray(body)) return { error: 'body_invalid' };
  const value = {};
  for (const key of ['category', 'category_id', 'subcategory', 'subcategory_id', 'city', 'city_id']) {
    if (body[key] !== undefined && body[key] !== null) {
      if (typeof body[key] !== 'string' || body[key].trim() === '' || body[key].length > 128) {
        return { error: `${key}_invalid` };
      }
      value[key] = body[key].trim();
    }
  }
  for (const key of ['title', 'description', 'text']) {
    if (body[key] !== undefined && body[key] !== null) {
      if (typeof body[key] !== 'string' || body[key].length > 4000) {
        return { error: `${key}_invalid` };
      }
      value[key] = body[key];
    }
  }
  if (body.price !== undefined && body.price !== null) {
    if (typeof body.price !== 'number' || !Number.isFinite(body.price) || body.price < 0) {
      return { error: 'price_invalid' };
    }
    value.price = body.price;
  }
  // S16: custom_fields actually narrow the comparable-price sample
  // (brand/model/condition/year). Bounded scalar map only; unknown
  // keys are kept out of the value so they cannot widen the surface.
  const cf = {};
  const cfSource = body.custom_fields && typeof body.custom_fields === 'object' &&
      !Array.isArray(body.custom_fields) ? body.custom_fields : null;
  if (body.custom_fields !== undefined && body.custom_fields !== null && !cfSource) {
    return { error: 'custom_fields_invalid' };
  }
  for (const key of ['brand', 'make', 'car_brand', 'phone_brand', 'model',
      'car_model', 'phone_model', 'condition', 'year', 'model_year']) {
    const v = cfSource?.[key] ?? body[key];
    if (v === undefined || v === null) continue;
    if ((typeof v !== 'string' && typeof v !== 'number') ||
        String(v).length > 80) return { error: 'custom_fields_invalid' };
    cf[key] = v;
  }
  if (Object.keys(cf).length) value.custom_fields = cf;
  if (body.lang !== undefined && body.lang !== null) {
    if (typeof body.lang !== 'string' ||
        !['ar', 'en', 'ur', 'hi', 'bn', 'fr'].includes(body.lang.toLowerCase())) {
      return { error: 'lang_invalid' };
    }
    value.lang = body.lang.toLowerCase();
  }
  return { value };
}

// --- Honest geo --------------------------------------------------------
/** Country detection from Cloudflare cf.country ONLY. No external IP
 *  lookup, no silent default substitution: absent cf = detected:false
 *  with country null (the client then asks / uses its stored choice). */
export function geoDetectBody(cfCountry) {
  const raw = typeof cfCountry === 'string' ? cfCountry.trim().toUpperCase() : '';
  if (!raw) {
    return { country: null, detected: false, raw_country: null, reason: 'cf_country_unavailable', source: 'cloudflare_cf' };
  }
  if (!isSupportedCountry(raw)) {
    return { country: null, detected: false, raw_country: raw, reason: 'outside_supported_area', source: 'cloudflare_cf' };
  }
  return { country: raw, detected: true, raw_country: raw, reason: null, source: 'cloudflare_cf' };
}

export function parseReverseParams(params) {
  const get = (k) => (!params ? null : typeof params.get === 'function' ? params.get(k) : params[k] ?? null);
  const lat = parseCoord(get('lat'), 90);
  const lng = parseCoord(get('lng'), 180);
  if (lat === null || lng === null || lat === 'invalid' || lng === 'invalid') {
    return { error: 'lat_lng_invalid' };
  }
  const lang = get('lang') ?? 'ar';
  if (lang !== 'ar' && lang !== 'en') return { error: 'lang_invalid' };
  return { lat, lng, lang };
}

/** No reverse geocoder is wired: nulls, never a guessed city. */
export function geoReverseBody() {
  return {
    configured: false, reason: 'reverse_geocoder_not_configured',
    country: null, country_name: null, city: null, district: null,
    display_name: null,
  };
}

// --- Seed pack validation (mirrors scripts/generate_seed.py) ----------
const LOCATION_LEVELS = new Set(['adm1', 'adm2', 'adm3', 'city', 'district']);
// Documented real-seed exception (counted 2026-12-22): 1174 EG nodes
// carry legacy governorate-head ids instead of eg-; all other countries
// are fully <cc>-prefixed. Explicit heads only -- a foreign prefix or
// a new head still fails. Mirror of generate_seed.py.
const LEGACY_EG_ID_HEADS = new Set([
  'ba', 'jsn', 'lux', 'luxor', 'mat', 'matrouh', 'new', 'north',
  'sharqiya', 'shr', 'sin', 'south', 'suez', 'suz', 'wad',
]);
const PARENT_LEVEL = { adm1: null, adm2: 'adm1', adm3: 'adm2', city: 'adm3', district: 'adm2' };
const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;

/** Validate one per-country seed pack (import format v1). Returns a
 *  list of error strings; empty = valid. Enforces: supported country,
 *  unique ids/slugs per country, parents exist in the same pack (hence
 *  same country), acyclic category/location trees, coordinate ranges,
 *  Arabic labels present (dialect label already resolved per country
 *  by the generator, e.g. bicycles = سياكل Gulf / دراجة (عجلة) EG),
 *  location hierarchy (adm1 root, adm2 city under adm1 or declared
 *  needs_parent orphan, adm3/district under adm2, EG village under
 *  adm3), country id prefix (documented EG legacy heads aside),
 *  slug == id, coords paired and never (0,0), is_active in {0,1},
 *  merged/former targets inside the pack, active child of an active
 *  parent. Mirror of validate_pack in scripts/generate_seed.py. */
export function validateSeedPack(pack) {
  const errors = [];
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) return ['pack_not_object'];
  if (pack.schema_version !== 1) errors.push('schema_version_must_be_1');
  if (!isSupportedCountry(pack.country)) errors.push('country_unsupported');
  for (const key of ['categories', 'locations']) {
    if (!Array.isArray(pack[key])) errors.push(`${key}_must_be_array`);
  }
  if (errors.length) return errors;

  const checkTree = (rows, kind) => {
    const ids = new Set();
    const slugs = new Set();
    for (const row of rows) {
      if (!row || typeof row.id !== 'string' || row.id === '') { errors.push(`${kind}_id_missing`); continue; }
      if (ids.has(row.id)) errors.push(`${kind}_duplicate_id:${row.id}`);
      ids.add(row.id);
      if (typeof row.slug !== 'string' || !SLUG_RE.test(row.slug)) errors.push(`${kind}_slug_invalid:${row.id}`);
      else if (slugs.has(row.slug)) errors.push(`${kind}_duplicate_slug:${row.slug}`);
      else slugs.add(row.slug);
      if (typeof row.name_ar !== 'string' || row.name_ar.trim() === '') errors.push(`${kind}_name_ar_missing:${row.id}`);
      if (row.country_code !== undefined && row.country_code !== pack.country) {
        errors.push(`${kind}_country_mismatch:${row.id}`);
      }
    }
    for (const row of rows) {
      if (!row || typeof row !== 'object' || typeof row.id !== 'string' || row.id === '') continue;
      if (row.parent_id !== null && row.parent_id !== undefined && !ids.has(row.parent_id)) {
        errors.push(`${kind}_parent_missing:${row.id}->${row.parent_id}`);
      }
    }
    // Cycle check via visited walk.
    const parentOf = new Map(rows.filter((r) => r && typeof r === 'object' && typeof r.id === 'string' && r.id !== '').map((r) => [r.id, r.parent_id ?? null]));
    for (const row of rows) {
      if (!row || typeof row !== 'object' || typeof row.id !== 'string' || row.id === '') continue;
      const seen = new Set();
      let cur = row.id;
      while (cur !== null && cur !== undefined) {
        if (seen.has(cur)) { errors.push(`${kind}_cycle:${row.id}`); break; }
        seen.add(cur);
        cur = parentOf.get(cur);
      }
    }
  };
  checkTree(pack.categories, 'category');
  checkTree(pack.locations, 'location');
  const byId = new Map(pack.locations.filter((r) => r && typeof r === 'object' && typeof r.id === 'string').map((r) => [r.id, r]));
  const cc = String(pack.country).toLowerCase();
  for (const loc of pack.locations) {
    if (!loc || typeof loc !== 'object' || typeof loc.id !== 'string') continue;
    const lid = loc.id;
    if (!LOCATION_LEVELS.has(loc.level)) errors.push(`location_level_invalid:${lid}`);
    if (!lid.startsWith(`${cc}-`) &&
        !(cc === 'eg' && LEGACY_EG_ID_HEADS.has(lid.split('-')[0]))) {
      errors.push(`location_id_country_prefix:${lid}`);
    }
    if (loc.slug !== lid) errors.push(`location_slug_id_mismatch:${lid}`);
    if (typeof loc.name_en !== 'string' || loc.name_en.trim() === '') {
      errors.push(`location_name_en_missing:${lid}`);
    }
    if (loc.is_active !== 0 && loc.is_active !== 1) {
      errors.push(`location_is_active_invalid:${lid}`);
    }
    if (!Number.isInteger(loc.sort_order)) {
      errors.push(`location_sort_order_invalid:${lid}`);
    }
    const needsParent = loc.needs_parent ?? 0;
    if (needsParent !== 0 && needsParent !== 1) {
      errors.push(`location_needs_parent_invalid:${lid}`);
    }
    if (loc.aliases !== undefined &&
        (!Array.isArray(loc.aliases) || loc.aliases.some((a) => typeof a !== 'string'))) {
      errors.push(`location_aliases_invalid:${lid}`);
    }
    const lat = loc.lat ?? null;
    const lng = loc.lng ?? null;
    if ((lat === null) !== (lng === null)) errors.push(`location_coords_pair:${lid}`);
    else if (lat === 0 && lng === 0) errors.push(`location_coords_zero:${lid}`);
    for (const [key, bound] of [['lat', 90], ['lng', 180]]) {
      const v = loc[key];
      if (v !== null && v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > bound)) {
        errors.push(`location_${key}_invalid:${lid}`);
      }
    }
    const parentId = loc.parent_id ?? null;
    const parent = parentId ? byId.get(parentId) : undefined;
    if (Object.hasOwn(PARENT_LEVEL, loc.level)) {
      const want = PARENT_LEVEL[loc.level];
      if (want === null) {
        if (parentId) errors.push(`location_parent_level:${lid}`);
      } else if (!parentId) {
        if (!(loc.level === 'adm2' && needsParent === 1)) {
          errors.push(`location_parent_level:${lid}`);
        }
      } else if (parent && parent.level !== want) {
        errors.push(`location_parent_level:${lid}`);
      }
    }
    if (loc.is_active === 1 && parent && parent.is_active === 0) {
      errors.push(`location_parent_inactive:${lid}`);
    }
    if (loc.merged_into_id) {
      const keeper = byId.get(loc.merged_into_id);
      if (!keeper || loc.merged_into_id === lid || loc.is_active !== 0 ||
          keeper.is_active !== 1 || keeper.merged_into_id) {
        errors.push(`location_merged_target:${lid}`);
      }
    }
    for (const field of ['former_parent_id', 'former_grandparent_id']) {
      const target = loc[field];
      if (target && (!byId.has(target) || target === lid)) {
        errors.push(`location_former_target:${lid}`);
        break;
      }
    }
  }
  if (pack.synonyms !== undefined) {
    if (!Array.isArray(pack.synonyms)) errors.push('synonyms_must_be_array');
    else {
      for (const s of pack.synonyms) {
        if (!s || typeof s.term !== 'string' || normalizeArabic(s.term) === '' ||
            !Array.isArray(s.expansions) || s.expansions.some((e) => typeof e !== 'string' || e.trim() === '')) {
          errors.push('synonym_invalid');
        }
      }
    }
  }
  return errors;
}
