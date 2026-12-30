// S16 unified AI-listing contract (web + mobile + Workers).
// One image contract for photo AND video frames: the client sends a
// re-encoded (EXIF-stripped) JPEG/PNG/WebP, max 1600px on the long
// side, max 2 MiB decoded, as a data URL (raw base64 is also accepted
// so older mobile builds stop failing, and is sniffed the same way).
// The server verifies magic bytes + declared mime + real dimensions
// before any provider call, so a disguised/oversized original never
// reaches the provider. Pure logic only; no content is persisted here.
import { validDhash } from './dhash.mjs';

export const AI_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const AI_IMAGE_MAX_DIM = 1600;
export const AI_IMAGE_MIN_DIM = 200; // below: quality warning, not reject
export const AI_AUTOFILL_DAILY_QUOTA = 30;
export const AI_ASSISTANT_DAILY_QUOTA_USER = 60;
export const AI_ASSISTANT_DAILY_QUOTA_GUEST = 20;
export const AI_MODEL = 'gemini-2.5-flash';

const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function decodeHead(b64, chars = 65536) {
  // Decode only a bounded head: magic + dimension headers live there.
  const slice = b64.slice(0, chars - (chars % 4));
  const bin = atob(slice);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function pngDims(b) {
  if (b.length < 24) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  // IHDR must be the first chunk.
  if (String.fromCharCode(b[12], b[13], b[14], b[15]) !== 'IHDR') return null;
  return { width: dv.getUint32(16), height: dv.getUint32(20) };
}
function jpegDims(b) {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xd8 || marker === 0x01 ||
        (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) return null;
    // SOF0/SOF1/SOF2 carry dimensions.
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      return { height: (b[i + 5] << 8) | b[i + 6],
        width: (b[i + 7] << 8) | b[i + 8] };
    }
    if (marker === 0xda) return null; // SOS before SOF: malformed
    i += 2 + len;
  }
  return null;
}
function webpDims(b) {
  if (b.length < 30) return null;
  const tag = String.fromCharCode(b[12], b[13], b[14], b[15]);
  if (tag === 'VP8X') {
    const w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16));
    const h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16));
    return { width: w, height: h };
  }
  if (tag === 'VP8 ') {
    // Lossy keyframe: 14-bit dims after the 3-byte frame tag + magic.
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    return { width: (b[26] | (b[27] << 8)) & 0x3fff,
      height: (b[28] | (b[29] << 8)) & 0x3fff };
  }
  if (tag === 'VP8L') {
    if (b[20] !== 0x2f) return null;
    const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
  }
  return null;
}

/** Parse + verify one AI image. -> {mime,data,width,height,sizeBytes}
 *  or {error:'image_base64_invalid'|'image_too_large'|'image_dimensions_too_large'} */
export function parseAiImage(raw) {
  if (typeof raw !== 'string' || raw.length === 0) {
    return { error: 'image_base64_invalid' };
  }
  // Encoded cap first (2 MiB decoded ~= 2.8M chars + data-url prefix).
  if (raw.length > 2_900_000) return { error: 'image_too_large' };
  let declared = null;
  let b64 = raw.trim();
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(b64);
  if (m) { declared = `image/${m[1]}`; b64 = m[2]; }
  else if (b64.startsWith('data:')) return { error: 'image_base64_invalid' };
  if (b64.length < 40 || b64.length % 4 === 1 || !B64_RE.test(b64)) {
    return { error: 'image_base64_invalid' };
  }
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  const sizeBytes = Math.floor((b64.length * 3) / 4) - padding;
  if (sizeBytes < 32) return { error: 'image_base64_invalid' };
  if (sizeBytes > AI_IMAGE_MAX_BYTES) return { error: 'image_too_large' };
  let head;
  try { head = decodeHead(b64); } catch { return { error: 'image_base64_invalid' }; }
  let mime = null; let dims = null;
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    mime = 'image/jpeg'; dims = jpegDims(head);
  } else if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e &&
      head[3] === 0x47 && head[4] === 0x0d && head[5] === 0x0a &&
      head[6] === 0x1a && head[7] === 0x0a) {
    mime = 'image/png'; dims = pngDims(head);
  } else if (String.fromCharCode(...head.slice(0, 4)) === 'RIFF' &&
      String.fromCharCode(...head.slice(8, 12)) === 'WEBP') {
    mime = 'image/webp'; dims = webpDims(head);
  }
  if (!mime || (declared && declared !== mime)) {
    return { error: 'image_base64_invalid' };
  }
  if (!dims || !Number.isInteger(dims.width) || !Number.isInteger(dims.height) ||
      dims.width < 1 || dims.height < 1) {
    return { error: 'image_base64_invalid' };
  }
  if (Math.max(dims.width, dims.height) > AI_IMAGE_MAX_DIM) {
    return { error: 'image_dimensions_too_large' };
  }
  return { mime, data: b64, width: dims.width, height: dims.height, sizeBytes };
}

// --- Contact/link masking for model output -------------------------------
const ZERO_WIDTH_RE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;
function foldDigits(s) {
  return s.replace(/[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]/g, (c) => {
    const cp = c.codePointAt(0);
    const zero = cp >= 0xff10 ? 0xff10 : cp >= 0x06f0 ? 0x06f0 : 0x0660;
    return String(cp - zero);
  });
}
const MASK = '[محذوف]';
/** Strip links, emails, phone-like runs and @handles from AI text so a
 *  model (or OCR prompt-injection in a photo) cannot smuggle contact
 *  details into a draft. Ordinary numbers (year, size, price-less
 *  specs) survive: phone runs need 8+ digits allowing separators. */
export function maskAiText(text) {
  if (typeof text !== 'string') return null;
  const out = foldDigits(text.replace(ZERO_WIDTH_RE, ''))
    .replace(/\b(?:https?:\/\/|www\.)[^\s<>"']+/gi, MASK)
    .replace(/\b[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}\b/gi, MASK)
    .replace(/(?<![\w@])@[A-Za-z0-9_.]{3,30}\b/g, MASK)
    .replace(/\+?\d[\d\s().-]{6,}\d/g, (run) =>
      (run.replace(/\D/g, '').length >= 8 ? MASK : run))
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return out === '' ? null : out;
}

// --- Category field validation -------------------------------------------
function optionCanonical(field, value) {
  const wanted = String(value).trim().toLowerCase();
  for (const opt of Array.isArray(field.options) ? field.options : []) {
    if (!opt || typeof opt !== 'object') continue;
    const key = opt.key;
    if ((typeof key === 'string' || typeof key === 'number') &&
        String(key).trim().toLowerCase() === wanted) return key;
    const labels = opt.labels && typeof opt.labels === 'object'
      ? Object.values(opt.labels) : [opt.label, opt.label_ar, opt.label_en];
    for (const label of labels) {
      if ((typeof label === 'string' || typeof label === 'number') &&
          String(label).trim().toLowerCase() === wanted) return key;
    }
  }
  return undefined;
}

/** Keep only suggestions whose key exists in the chosen category's
 *  field schema and whose value fits the field type/options. Select
 *  values are canonicalised to the option key. Text values are
 *  contact-masked. No schema = no field suggestions (honest). */
export function validateFieldSuggestions(suggestions, fieldDefs) {
  const defs = new Map();
  for (const f of Array.isArray(fieldDefs) ? fieldDefs : []) {
    if (f && typeof f === 'object' && typeof f.key === 'string' &&
        /^[a-z][a-z0-9_]{0,63}$/.test(f.key) &&
        f.key !== 'vin' && f.key !== 'imei' && !defs.has(f.key)) {
      defs.set(f.key, f);
    }
  }
  const out = [];
  const seen = new Set();
  for (const item of (Array.isArray(suggestions) ? suggestions : []).slice(0, 20)) {
    if (!item || typeof item !== 'object' || seen.has(item.key)) continue;
    const def = defs.get(item.key);
    if (!def) continue;
    const type = String(def.type ?? 'text').trim().toLowerCase();
    let value;
    if (type === 'select' || type === 'catalog') {
      value = optionCanonical(def, item.value);
      if (value === undefined) {
        // Catalog fields may have no embedded options (server catalog);
        // accept a bounded slug only then, never free text with contact.
        const hasOptions = Array.isArray(def.options) && def.options.length > 0;
        if (hasOptions || typeof item.value !== 'string' ||
            !/^[A-Za-z0-9][A-Za-z0-9 _-]{0,79}$/.test(item.value.trim())) continue;
        value = maskAiText(item.value.trim());
        if (!value) continue;
      }
    } else if (type === 'multi') {
      const values = Array.isArray(item.value) ? item.value : [item.value];
      const canon = [];
      for (const v of values.slice(0, 10)) {
        const c = optionCanonical(def, v);
        if (c !== undefined && !canon.includes(c)) canon.push(c);
      }
      if (!canon.length) continue;
      value = canon;
    } else if (type === 'number') {
      const n = typeof item.value === 'number' ? item.value
        : typeof item.value === 'string' && item.value.trim() !== ''
          ? Number(item.value) : NaN;
      if (!Number.isFinite(n)) continue;
      if (typeof def.min === 'number' && n < def.min) continue;
      if (typeof def.max === 'number' && n > def.max) continue;
      value = n;
    } else if (type === 'boolean') {
      if (typeof item.value === 'boolean') value = item.value;
      else if (['true', '1', 'نعم', 'yes'].includes(String(item.value).trim().toLowerCase())) value = true;
      else if (['false', '0', 'لا', 'no'].includes(String(item.value).trim().toLowerCase())) value = false;
      else continue;
    } else if (type === 'date') {
      if (typeof item.value !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}$/.test(item.value.trim())) continue;
      value = item.value.trim();
    } else {
      if (typeof item.value !== 'string' && typeof item.value !== 'number') continue;
      value = maskAiText(String(item.value).slice(0, 200));
      if (!value) continue;
    }
    seen.add(item.key);
    out.push({
      key: item.key, value,
      confidence: typeof item.confidence === 'number' &&
          Number.isFinite(item.confidence)
        ? Math.min(1, Math.max(0, item.confidence)) : null,
    });
    if (out.length >= 8) break;
  }
  return out;
}

// --- Price narrowing attributes ------------------------------------------
const BRAND_KEYS = ['brand', 'make', 'car_brand', 'phone_brand', 'manufacturer'];
const MODEL_KEYS = ['model', 'car_model', 'phone_model'];
function normAttr(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v).trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 80);
  return s === '' ? null : s;
}
/** Extract brand/model/condition/year from custom_fields (or a flat
 *  suggestion list) for comparable-price narrowing. */
export function priceNarrowingAttrs(source) {
  const obj = {};
  if (Array.isArray(source)) {
    for (const item of source) {
      if (item && typeof item === 'object' && typeof item.key === 'string') {
        obj[item.key] = item.value;
      }
    }
  } else if (source && typeof source === 'object') {
    Object.assign(obj, source);
  }
  const pick = (keys) => {
    for (const k of keys) { const v = normAttr(obj[k]); if (v) return v; }
    return null;
  };
  const conditionRaw = pick(['condition']);
  const condition = ['new', 'used', 'refurbished'].includes(conditionRaw)
    ? conditionRaw : null;
  const yearNum = Number(obj.year ?? obj.model_year ?? obj.manufacture_year);
  const year = Number.isInteger(yearNum) && yearNum >= 1950 && yearNum <= 2100
    ? yearNum : null;
  return { brand: pick(BRAND_KEYS), model: pick(MODEL_KEYS), condition, year };
}
export function narrowingKeys(attrs) {
  if (!attrs) return [];
  return ['brand', 'model', 'condition', 'year']
    .filter((k) => attrs[k] !== null && attrs[k] !== undefined);
}

// --- Image quality (device-measured, server-validated) --------------------
/** Validate a client quality report; the server cannot decode pixels,
 *  so blur/brightness are device measurements bounded here, while
 *  resolution comes from the verified image header. Warnings are
 *  advisory (retake), never a publish block. */
export function cleanImageQuality(raw, dims) {
  const q = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const num = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) &&
    v >= lo && v <= hi ? v : null);
  const brightness = num(q.brightness, 0, 255);
  const blurScore = num(q.blur_score, 0, 1_000_000);
  const dhash = validDhash(typeof q.dhash === 'string' ? q.dhash : null);
  const warnings = [];
  const width = dims?.width ?? null;
  const height = dims?.height ?? null;
  if (width && height && Math.min(width, height) < AI_IMAGE_MIN_DIM) {
    warnings.push('low_resolution');
  }
  if (brightness !== null && brightness < 45) warnings.push('too_dark');
  if (brightness !== null && brightness > 235) warnings.push('too_bright');
  if (blurScore !== null && blurScore < 60) warnings.push('blurry');
  return {
    width, height, brightness, blur_score: blurScore, dhash,
    warnings, measured_on_device: brightness !== null || blurScore !== null,
  };
}
