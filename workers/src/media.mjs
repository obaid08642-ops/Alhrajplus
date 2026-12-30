// Phase 3 media (R2) pure logic: upload-intent validation, country-scoped
// keys, SigV4 presigning for direct device -> R2 PUT, public-URL and
// endpoint hostname guards, delete/cleanup planning.
//
// Device compression already shipped in #303 (main image <=1600px WebP q0.8
// + ~400px thumbnail/poster, JPEG fallback; raw caps 15MB image / 60MB /
// 60s video). This module is the server half: the Worker never receives
// media bytes and never transforms images (no Cloudflare image transforms,
// ever). It issues a short-lived presigned PUT bound to ONE country-scoped
// key, ONE content type and ONE exact content length, records metadata in
// D1 (media_assets), and verifies the landed object before marking ready.
//
// Country isolation (owner order 2026-12-21): every key starts with the
// lowercase country prefix '<cc>/media/...'. A key that cannot be proven
// country-scoped is never built, signed, read or deleted. SUPPORTED_COUNTRIES
// below MUST stay identical to logic.mjs SUPPORTED_COUNTRIES and the seeded
// countries table; media.test.mjs pins the list.

// Keep in sync with logic.mjs SUPPORTED_COUNTRIES (closed allowlist).
export const SUPPORTED_COUNTRIES = Object.freeze(['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG']);

export function parseCountryCode(raw) {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}
export function isSupportedCountry(raw) {
  const code = parseCountryCode(raw);
  return code !== null && SUPPORTED_COUNTRIES.includes(code);
}

// Caps mirror #303 device limits. The uploaded (post-compression) image is
// normally far below the raw cap, but mobile has no on-device resize yet,
// so the server cap stays at the #303 raw cap instead of breaking mobile.
export const MEDIA_CAPS = Object.freeze({
  imageMaxBytes: 15 * 1024 * 1024,
  videoMaxBytes: 60 * 1024 * 1024,
  videoMaxDurationMs: 60_000,
  // Chat voice notes (audio) and raw documents (CV pdf/doc/docx,
  // listing 3D model .glb). Per-mime document caps live in
  // DOCUMENT_MIME_CAPS; documentMaxBytes is the GLB ceiling.
  audioMaxBytes: 20 * 1024 * 1024,
  audioMaxDurationMs: 600_000,
  documentMaxBytes: 80 * 1024 * 1024,
  thumbMaxBytes: 1024 * 1024, // ~400px thumb/poster from #303
  thumbMaxDim: 800,
  maxDim: 12_000,
  presignTtlSeconds: 900,
  intentTtlMs: 60 * 60 * 1000,
  cleanupBatchMax: 100,
});

// mime -> extension, per kind. Anything else (svg, gif, heic, exe renamed,
// text/html, ...) is rejected at intent time; the presigned PUT also binds
// content-type, and completion re-checks the stored content type, so a
// renamed payload cannot become a served object of another type.
export const IMAGE_MIME_EXT = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
});
export const VIDEO_MIME_EXT = Object.freeze({
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
});
// Audio: chat voice notes. Web MediaRecorder yields audio/webm
// (extension 'weba' so ext->mime stays one-to-one against video
// webm); mobile records m4a (audio/mp4). No generic octet-stream.
export const AUDIO_MIME_EXT = Object.freeze({
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/webm': 'weba',
});
// Documents: job CVs and chat documents (10MB, the client cap) and
// listing 3D models (80MB .glb, listing scope only).
export const DOCUMENT_MIME_EXT = Object.freeze({
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'model/gltf-binary': 'glb',
});
export const DOCUMENT_MIME_CAPS = Object.freeze({
  'application/pdf': 10 * 1024 * 1024,
  'application/msword': 10 * 1024 * 1024,
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 10 * 1024 * 1024,
  'model/gltf-binary': 80 * 1024 * 1024,
});
export const KIND_MIME_EXT = Object.freeze({
  image: IMAGE_MIME_EXT,
  video: VIDEO_MIME_EXT,
  audio: AUDIO_MIME_EXT,
  document: DOCUMENT_MIME_EXT,
});
export const MEDIA_SCOPES = Object.freeze(['listing', 'chat', 'avatar', 'story', 'store']);
export const MEDIA_KINDS = Object.freeze(['image', 'video', 'audio', 'document']);

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const IDEMPOTENCY_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
// Strict integer: rejects booleans, numeric strings, floats, NaN, Infinity.
function strictInt(v) {
  return typeof v === 'number' && Number.isSafeInteger(v) ? v : null;
}
function fail(code, field) {
  return { ok: false, code, field: field ?? null };
}
// Malformed-input hardening (2026-12-22): prototype keys ('constructor',
// '__proto__') must never resolve through Object.prototype, extensions are
// a closed allowlist, and throwing getters fail closed instead of 500s.
const ALLOWED_EXTS = new Set(Object.values(KIND_MIME_EXT)
  .flatMap((map) => Object.values(map)));
const EXT_MIME = Object.freeze(Object.fromEntries(
  Object.values(KIND_MIME_EXT)
    .flatMap((map) => Object.entries(map)).map(([m, e]) => [e, m])));
function ownExt(map, mime) {
  return Object.prototype.hasOwnProperty.call(map, mime) ? map[mime] : undefined;
}
function safeField(obj, key) {
  try { return obj === null || obj === undefined ? undefined : obj[key]; } catch { return undefined; }
}
function strOrNull(v) { return typeof v === 'string' ? v : null; }
function intOrNull(v) { return strictInt(v); }
function describe(v) {
  try { const j = JSON.stringify(v); return j === undefined ? typeof v : j; } catch { return typeof v; }
}

function validateThumb(raw, kind) {
  // Thumbnail (image) / poster (video) is device-generated (#303). Optional
  // because older mobile builds may not produce one yet; when present it is
  // validated as strictly as the main object and gets its own presigned PUT.
  if (raw === undefined || raw === null) return { ok: true, thumb: null };
  if (!isPlainObject(raw)) return fail('thumb_malformed', 'thumb');
  const mime = typeof raw.mime_type === 'string' ? raw.mime_type.trim().toLowerCase() : '';
  const ext = ownExt(IMAGE_MIME_EXT, mime);
  if (!ext) return fail('thumb_type_unsupported', 'thumb.mime_type');
  const size = strictInt(raw.size_bytes);
  if (size === null || size <= 0) return fail('thumb_size_invalid', 'thumb.size_bytes');
  if (size > MEDIA_CAPS.thumbMaxBytes) return fail('thumb_too_large', 'thumb.size_bytes');
  const width = raw.width === undefined || raw.width === null ? null : strictInt(raw.width);
  const height = raw.height === undefined || raw.height === null ? null : strictInt(raw.height);
  if ((raw.width != null && (width === null || width <= 0 || width > MEDIA_CAPS.thumbMaxDim)) ||
      (raw.height != null && (height === null || height <= 0 || height > MEDIA_CAPS.thumbMaxDim))) {
    return fail('thumb_dimensions_invalid', 'thumb.width');
  }
  return {
    ok: true,
    thumb: { mime_type: mime, ext, size_bytes: size, width, height, role: kind === 'video' ? 'poster' : 'thumb' },
  };
}

/**
 * Validate a presigned-upload intent body. Country is NOT taken from the
 * body as authority: the route resolves the account country and passes it
 * in; a body country that differs is a 409 country_switch_required there.
 * Here `country` must already be a supported code.
 * Returns { ok:true, intent } or { ok:false, code, field } (HTTP 400).
 */
export function validateUploadIntent(body, country) {
  try { return validateUploadIntentInner(body, country); }
  catch { return fail('body_malformed', null); }
}
function validateUploadIntentInner(body, country) {
  if (!isSupportedCountry(country)) return fail('country_unsupported', 'country');
  if (!isPlainObject(body)) return fail('body_malformed', null);
  const kind = typeof body.kind === 'string' ? body.kind.trim().toLowerCase() : '';
  if (!MEDIA_KINDS.includes(kind)) return fail('kind_unsupported', 'kind');
  const scope = body.scope === undefined ? 'listing'
    : typeof body.scope === 'string' ? body.scope.trim().toLowerCase() : '';
  if (!MEDIA_SCOPES.includes(scope)) return fail('scope_unsupported', 'scope');
  if ((scope === 'avatar' || scope === 'store') && kind !== 'image') return fail('scope_kind_mismatch', 'scope');
  // Voice notes live in chat; documents attach to a listing context
  // (CV / 3D model) or a chat thread (pdf/doc/docx only, capped at
  // 10 MiB by DOCUMENT_MIME_CAPS; the 80 MiB GLB model stays
  // listing-only). Anything else is a client bug, fail closed.
  if (kind === 'audio' && scope !== 'chat') return fail('scope_kind_mismatch', 'scope');
  if (kind === 'document' && scope !== 'listing' && scope !== 'chat') {
    return fail('scope_kind_mismatch', 'scope');
  }
  const mime = typeof body.mime_type === 'string' ? body.mime_type.trim().toLowerCase() : '';
  if (kind === 'document' && scope === 'chat' && mime === 'model/gltf-binary') {
    return fail('scope_kind_mismatch', 'scope');
  }
  const ext = ownExt(KIND_MIME_EXT[kind], mime);
  if (!ext) return fail('type_unsupported', 'mime_type');
  const size = strictInt(body.size_bytes);
  if (size === null || size <= 0) return fail('size_invalid', 'size_bytes');
  const cap = kind === 'image' ? MEDIA_CAPS.imageMaxBytes
    : kind === 'video' ? MEDIA_CAPS.videoMaxBytes
    : kind === 'audio' ? MEDIA_CAPS.audioMaxBytes
    : DOCUMENT_MIME_CAPS[mime];
  if (size > cap) return fail(`${kind}_too_large`, 'size_bytes');
  const width = body.width === undefined || body.width === null ? null : strictInt(body.width);
  const height = body.height === undefined || body.height === null ? null : strictInt(body.height);
  if ((body.width != null && (width === null || width <= 0 || width > MEDIA_CAPS.maxDim)) ||
      (body.height != null && (height === null || height <= 0 || height > MEDIA_CAPS.maxDim))) {
    return fail('dimensions_invalid', 'width');
  }
  let durationMs = null;
  if (kind === 'video') {
    durationMs = strictInt(body.duration_ms);
    if (durationMs === null || durationMs <= 0) return fail('duration_invalid', 'duration_ms');
    if (durationMs > MEDIA_CAPS.videoMaxDurationMs) return fail('video_too_long', 'duration_ms');
  } else if (kind === 'audio') {
    // Optional: web voice notes do not track duration at upload.
    if (body.duration_ms !== undefined && body.duration_ms !== null) {
      durationMs = strictInt(body.duration_ms);
      if (durationMs === null || durationMs <= 0) return fail('duration_invalid', 'duration_ms');
      if (durationMs > MEDIA_CAPS.audioMaxDurationMs) return fail('audio_too_long', 'duration_ms');
    }
  } else if (body.duration_ms !== undefined && body.duration_ms !== null) {
    return fail('duration_not_allowed', 'duration_ms');
  }
  if ((kind === 'audio' || kind === 'document')
      && (width !== null || height !== null)) {
    return fail('dimensions_not_allowed', 'width');
  }
  let listingId = null;
  if (body.listing_id !== undefined && body.listing_id !== null) {
    if (typeof body.listing_id !== 'string' || !ID_RE.test(body.listing_id)) {
      return fail('listing_id_invalid', 'listing_id');
    }
    listingId = body.listing_id;
  }
  if (scope !== 'listing' && listingId !== null) return fail('listing_scope_mismatch', 'listing_id');
  let idempotencyKey = null;
  if (body.idempotency_key !== undefined && body.idempotency_key !== null) {
    if (typeof body.idempotency_key !== 'string' || !IDEMPOTENCY_RE.test(body.idempotency_key)) {
      return fail('idempotency_key_invalid', 'idempotency_key');
    }
    idempotencyKey = body.idempotency_key;
  }
  let sortOrder = 0;
  if (body.sort_order !== undefined && body.sort_order !== null) {
    sortOrder = strictInt(body.sort_order);
    if (sortOrder === null || sortOrder < 0 || sortOrder > 999) return fail('sort_order_invalid', 'sort_order');
  }
  if ((kind === 'audio' || kind === 'document')
      && body.thumb !== undefined && body.thumb !== null) {
    return fail('thumb_not_allowed', 'thumb');
  }
  const thumb = validateThumb(body.thumb, kind);
  if (!thumb.ok) return thumb;
  return {
    ok: true,
    intent: {
      country_code: parseCountryCode(country),
      kind, scope, mime_type: mime, ext, size_bytes: size,
      width, height, duration_ms: durationMs,
      listing_id: listingId, idempotency_key: idempotencyKey,
      sort_order: sortOrder, thumb: thumb.thumb,
    },
  };
}

/** Same-payload check for idempotent intent replay. */
export function intentFingerprint(intent) {
  // Returns null on malformed intent (never throws on null/BigInt/getters);
  // the valid-intent fingerprint format is unchanged (stored in D1).
  try {
    if (!isPlainObject(intent)) return null;
    const scalars = [intent.country_code, intent.kind, intent.scope, intent.mime_type, intent.listing_id];
    if (!scalars.every((v) => v === null || v === undefined || typeof v === 'string')) return null;
    const ints = [intent.size_bytes, intent.width, intent.height, intent.duration_ms, intent.sort_order];
    if (!ints.every((v) => v === null || v === undefined || strictInt(v) !== null)) return null;
    let thumb = null;
    if (intent.thumb !== null && intent.thumb !== undefined) {
      if (!isPlainObject(intent.thumb) || typeof intent.thumb.mime_type !== 'string' ||
          strictInt(intent.thumb.size_bytes) === null) return null;
      thumb = [intent.thumb.mime_type, intent.thumb.size_bytes];
    }
    return JSON.stringify([
      intent.country_code ?? null, intent.kind ?? null, intent.scope ?? null,
      intent.mime_type ?? null, intent.size_bytes ?? null, intent.width ?? null,
      intent.height ?? null, intent.duration_ms ?? null,
      intent.listing_id ?? null, intent.sort_order ?? null, thumb,
    ]);
  } catch { return null; }
}

/**
 * The only media key builder. Shape (matches logic.mjs mediaKey):
 * '<cc>/media/<scope>/<owner_id>/<media_id>-main.<ext>' and
 * '<cc>/media/<scope>/<owner_id>/<media_id>-thumb.<ext>'.
 * Throws on anything that could escape the country prefix.
 */
export function mediaObjectKey(country, scope, ownerId, mediaId, role, ext) {
  if (!isSupportedCountry(country)) throw new Error(`mediaObjectKey: unsupported country ${describe(country)}`);
  if (!MEDIA_SCOPES.includes(scope)) throw new Error(`mediaObjectKey: unknown scope ${describe(scope)}`);
  if (typeof ownerId !== 'string' || !ID_RE.test(ownerId)) throw new Error('mediaObjectKey: unsafe owner id');
  if (typeof mediaId !== 'string' || !ID_RE.test(mediaId)) throw new Error('mediaObjectKey: unsafe media id');
  if (role !== 'main' && role !== 'thumb') throw new Error(`mediaObjectKey: unknown role ${describe(role)}`);
  if (typeof ext !== 'string' || !ALLOWED_EXTS.has(ext)) throw new Error('mediaObjectKey: unsafe extension');
  return `${parseCountryCode(country).toLowerCase()}/media/${scope}/${ownerId}/${mediaId}-${role}.${ext}`;
}

/** Prefix every key of one country must carry; cleanup/delete fence. */
export function countryMediaPrefix(country) {
  if (!isSupportedCountry(country)) throw new Error(`countryMediaPrefix: unsupported country ${describe(country)}`);
  return `${parseCountryCode(country).toLowerCase()}/media/`;
}

/**
 * Adversarial key check used before ANY read/delete/sign of a stored or
 * client-supplied key: exact shape, supported country, and (when given)
 * the expected country. Rejects '..', '//', backslashes, encoded slashes,
 * uppercase country, foreign country, and scope/owner escapes.
 */
export function parseMediaKey(key, expectedCountry) {
  if (typeof key !== 'string' || key.length === 0 || key.length > 512) return null;
  if (/[\\\s\u0000-\u001f%]/.test(key) || key.includes('..') || key.includes('//')) return null;
  const parts = key.split('/');
  if (parts.length !== 5) return null;
  const [cc, media, scope, ownerId, file] = parts;
  if (media !== 'media' || !MEDIA_SCOPES.includes(scope)) return null;
  if (!/^[a-z]{2}$/.test(cc) || !isSupportedCountry(cc)) return null;
  if (expectedCountry !== undefined && parseCountryCode(expectedCountry) !== cc.toUpperCase()) return null;
  if (!ID_RE.test(ownerId)) return null;
  const m = /^([A-Za-z0-9][A-Za-z0-9_-]{0,127})-(main|thumb)\.([a-z0-9]{2,5})$/.exec(file);
  if (!m || !ALLOWED_EXTS.has(m[3])) return null;
  return { country_code: cc.toUpperCase(), scope, owner_id: ownerId, media_id: m[1], role: m[2], ext: m[3] };
}

// ---------------------------------------------------------------------------
// R2 configuration + hostname-spoof guards. Presigning needs the S3 API
// credentials (R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_ACCOUNT_ID /
// R2_BUCKET). The endpoint is DERIVED from the account id; a configured
// R2_ENDPOINT_URL is accepted only if it is exactly that derived origin --
// a lookalike host (evil-r2.cloudflarestorage.com.attacker.example,
// userinfo tricks, ports, paths) makes the config invalid, never signed.
// ---------------------------------------------------------------------------
const ACCOUNT_ID_RE = /^[a-f0-9]{32}$/i;
const BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

function present(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

export function r2PresignConfig(env = {}) {
  const rawAccount = safeField(env, 'R2_ACCOUNT_ID');
  const rawBucket = safeField(env, 'R2_BUCKET');
  const rawAccess = safeField(env, 'R2_ACCESS_KEY_ID');
  const rawSecret = safeField(env, 'R2_SECRET_ACCESS_KEY');
  const accountId = present(rawAccount) ? rawAccount.trim() : '';
  const bucket = present(rawBucket) ? rawBucket.trim() : '';
  const accessKeyId = present(rawAccess) ? rawAccess.trim() : '';
  // Secrets never legitimately carry surrounding whitespace/control chars;
  // a padded copy-paste must not silently sign with the wrong key.
  const secretAccessKey = present(rawSecret) ? rawSecret.trim() : '';
  const missing = [];
  if (!ACCOUNT_ID_RE.test(accountId)) missing.push('R2_ACCOUNT_ID');
  if (!BUCKET_RE.test(bucket)) missing.push('R2_BUCKET');
  if (!/^[!-~]{1,256}$/.test(accessKeyId)) missing.push('R2_ACCESS_KEY_ID');
  if (!secretAccessKey || /[\u0000-\u0020\u007f]/.test(secretAccessKey)) missing.push('R2_SECRET_ACCESS_KEY');
  if (missing.length) return { ok: false, missing };
  const endpoint = `https://${accountId.toLowerCase()}.r2.cloudflarestorage.com`;
  const rawEndpoint = safeField(env, 'R2_ENDPOINT_URL');
  if (present(rawEndpoint)) {
    let parsed;
    try { parsed = new URL(rawEndpoint.trim()); } catch { return { ok: false, missing: ['R2_ENDPOINT_URL_invalid'] }; }
    if (parsed.origin !== endpoint || parsed.username || parsed.password ||
        parsed.port || (parsed.pathname !== '/' && parsed.pathname !== '') ||
        parsed.search || parsed.hash) {
      return { ok: false, missing: ['R2_ENDPOINT_URL_mismatch'] };
    }
  }
  return { ok: true, accountId: accountId.toLowerCase(), bucket, accessKeyId, secretAccessKey, endpoint };
}

/**
 * Public base URL for serving ready media (custom domain or pub-*.r2.dev).
 * Returns null when unconfigured/invalid -- callers then return url:null,
 * never a fabricated URL. Rejects credentials, non-https, IP literals,
 * underscore hosts, and the private S3 endpoint host.
 */
export function publicBaseUrl(env = {}) {
  const rawBase = safeField(env, 'R2_PUBLIC_BASE_URL');
  if (!present(rawBase)) return null;
  const raw = rawBase.trim();
  if (/[\\\s\u0000-\u001f\u007f]/.test(raw)) return null;
  let parsed;
  try { parsed = new URL(raw); } catch { return null; }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  const labels = host.split('.');
  if (labels.length < 2 || labels.some((l) => !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(l)) ||
      /^\d+\.\d+\.\d+\.\d+$/.test(host) ||
      ['localhost', 'local', 'internal', 'home', 'arpa'].includes(labels[labels.length - 1]) ||
      host.endsWith('.r2.cloudflarestorage.com') ||
      host === 'r2.cloudflarestorage.com') return null;
  if (parsed.search || parsed.hash) return null;
  const path = parsed.pathname.replace(/\/+$/, '');
  if (path.includes('..') || /%(?:2e|2f|5c|0d|0a|00)/i.test(path)) return null;
  return `https://${host}${parsed.port ? `:${parsed.port}` : ''}${path}`;
}

export function mediaPublicUrl(env, key, expectedCountry) {
  const base = publicBaseUrl(env);
  if (!base || !parseMediaKey(key, expectedCountry)) return null;
  return `${base}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

// ---------------------------------------------------------------------------
// SigV4 presigned PUT (query-string auth) for R2's S3 API. Signed headers:
// content-length;content-type;host -- the device must PUT exactly the
// declared bytes with exactly the declared type to exactly this key, so a
// leaked URL cannot be repurposed for another object, size or type.
// ---------------------------------------------------------------------------
const enc = new TextEncoder();
async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function hmac(keyBytes, text) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}
function uriEncode(segment) {
  return encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export async function presignR2Put(config, key, options) {
  // Re-derive trust: a forged config object must not redirect signing to a
  // lookalike endpoint, and type/length are bound to the key's extension.
  const accountId = safeField(config, 'accountId');
  const bucket = safeField(config, 'bucket');
  const accessKeyId = safeField(config, 'accessKeyId');
  const secretAccessKey = safeField(config, 'secretAccessKey');
  const endpoint = safeField(config, 'endpoint');
  if (!config || safeField(config, 'ok') !== true ||
      typeof accountId !== 'string' || !ACCOUNT_ID_RE.test(accountId) ||
      typeof bucket !== 'string' || !BUCKET_RE.test(bucket) ||
      typeof accessKeyId !== 'string' || !/^[!-~]{1,256}$/.test(accessKeyId) ||
      typeof secretAccessKey !== 'string' || !secretAccessKey ||
      /[\u0000-\u0020\u007f]/.test(secretAccessKey) ||
      endpoint !== `https://${accountId.toLowerCase()}.r2.cloudflarestorage.com`) {
    throw new Error('presignR2Put: unconfigured');
  }
  const parsedKey = parseMediaKey(key);
  if (!parsedKey) throw new Error('presignR2Put: refusing to sign non-country-scoped key');
  if (!isPlainObject(options)) throw new Error('presignR2Put: options malformed');
  const contentType = safeField(options, 'contentType');
  const contentLength = strictInt(safeField(options, 'contentLength'));
  const expiresSeconds = safeField(options, 'expiresSeconds');
  const nowMs = safeField(options, 'nowMs');
  if (contentType !== EXT_MIME[parsedKey.ext]) {
    throw new Error('presignR2Put: content type does not match key extension');
  }
  if (contentLength === null || contentLength <= 0 || contentLength > MEDIA_CAPS.documentMaxBytes) {
    throw new Error('presignR2Put: content length out of range');
  }
  const ttl = expiresSeconds === undefined ? MEDIA_CAPS.presignTtlSeconds : strictInt(expiresSeconds);
  if (ttl === null || ttl <= 0 || ttl > 3600) throw new Error('presignR2Put: ttl out of range');
  const nowValue = nowMs === undefined ? Date.now() : strictInt(nowMs);
  if (nowValue === null || nowValue < 0) throw new Error('presignR2Put: now out of range');
  const now = new Date(nowValue);
  if (Number.isNaN(now.getTime())) throw new Error('presignR2Put: now out of range');
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = 'auto'; // R2 S3 API region is always "auto".
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const host = new URL(endpoint).host;
  const canonicalUri = `/${bucket}/${key.split('/').map(uriEncode).join('/')}`;
  const params = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(ttl),
    'X-Amz-SignedHeaders': 'content-length;content-type;host',
  });
  const canonicalQuery = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${uriEncode(k)}=${uriEncode(v)}`).join('&');
  const canonicalHeaders =
    `content-length:${contentLength}\ncontent-type:${contentType}\nhost:${host}\n`;
  const canonicalRequest = [
    'PUT', canonicalUri, canonicalQuery, canonicalHeaders,
    'content-length;content-type;host', 'UNSIGNED-PAYLOAD',
  ].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256Hex(canonicalRequest)].join('\n');
  let signingKey = await hmac(enc.encode(`AWS4${secretAccessKey}`), dateStamp);
  signingKey = await hmac(signingKey, region);
  signingKey = await hmac(signingKey, 's3');
  signingKey = await hmac(signingKey, 'aws4_request');
  const signature = [...await hmac(signingKey, stringToSign)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  return {
    url: `${endpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`,
    method: 'PUT',
    headers: { 'content-type': contentType, 'content-length': String(contentLength) },
    expires_at: now.getTime() + ttl * 1000,
  };
}

// ---------------------------------------------------------------------------
// Completion / delete / cleanup decisions (pure; routes do D1 + R2 I/O).
// ---------------------------------------------------------------------------

/** Verify a landed R2 object (head result) against the declared intent. */
export function verifyLandedObject(declared, head) {
  try {
    if (!isPlainObject(declared) || strictInt(declared.size_bytes) === null ||
        declared.size_bytes <= 0 || !Object.values(EXT_MIME).includes(declared.mime_type)) {
      return { ok: false, code: 'declared_invalid' };
    }
    if (!head || typeof head !== 'object') return { ok: false, code: 'upload_not_found' };
    if (head.size !== declared.size_bytes) return { ok: false, code: 'size_mismatch' };
    const storedType = typeof head.httpMetadata?.contentType === 'string'
      ? head.httpMetadata.contentType.trim().toLowerCase() : '';
    if (storedType !== declared.mime_type) return { ok: false, code: 'type_mismatch' };
    return { ok: true, size_bytes: head.size, etag: typeof head.etag === 'string' ? head.etag : null };
  } catch { return { ok: false, code: 'declared_invalid' }; }
}

/** Bytes a delete frees: main + thumb actually recorded, never negative. */
export function freedBytes(row) {
  const main = strictInt(safeField(row, 'size_bytes')) ?? 0;
  const thumb = strictInt(safeField(row, 'thumb_size_bytes')) ?? 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, main) + Math.max(0, thumb));
}

/**
 * Ownership + country decision for read/complete/delete of one media row.
 * Foreign-country rows are indistinguishable from missing (404), a
 * same-country non-owner gets 403 on writes and may read only ready
 * listing media, admins act only inside an explicitly named country.
 */
export function mediaAccessDecision(input) {
  if (!isPlainObject(input)) return { allow: false, status: 404, code: 'media_not_found' };
  const row = safeField(input, 'row');
  const actorId = safeField(input, 'actorId');
  const actorCountry = safeField(input, 'actorCountry');
  const actorRole = safeField(input, 'actorRole');
  const action = safeField(input, 'action');
  const explicitCountry = safeField(input, 'explicitCountry');
  const rowCountry = isPlainObject(row) ? parseCountryCode(safeField(row, 'country_code')) : null;
  if (!rowCountry || !isSupportedCountry(rowCountry)) {
    return { allow: false, status: 404, code: 'media_not_found' };
  }
  if (!['read', 'complete', 'delete'].includes(action)) {
    return { allow: false, status: 403, code: 'action_unknown' };
  }
  const isAdmin = actorRole === 'admin';
  if (isAdmin) {
    if (!explicitCountry || parseCountryCode(explicitCountry) !== rowCountry) {
      return { allow: false, status: 404, code: 'media_not_found' };
    }
    return { allow: true, as: 'admin' };
  }
  if (parseCountryCode(actorCountry) !== rowCountry) {
    return { allow: false, status: 404, code: 'media_not_found' };
  }
  if (typeof actorId === 'string' && actorId.length > 0 && safeField(row, 'owner_id') === actorId) {
    return { allow: true, as: 'owner' };
  }
  if (action === 'read' && safeField(row, 'status') === 'ready' && safeField(row, 'scope') === 'listing' && !safeField(row, 'deleted_at')) {
    return { allow: true, as: 'public' };
  }
  return action === 'read'
    ? { allow: false, status: 404, code: 'media_not_found' }
    : { allow: false, status: 403, code: 'media_not_owned' };
}

/**
 * Cleanup plan for one country: expired unfinished intents and orphan keys
 * under that country's prefix only. Keys outside the prefix, malformed
 * keys, and keys still referenced by a live row are never planned.
 */
export function planCleanup(input) {
  if (!isPlainObject(input)) throw new Error('planCleanup: input malformed');
  const country = safeField(input, 'country');
  const nowMs = strictInt(safeField(input, 'nowMs'));
  const rows = safeField(input, 'rows');
  const listedKeys = safeField(input, 'listedKeys');
  const limit = safeField(input, 'limit');
  const prefix = countryMediaPrefix(country);
  // Explicit malformed/non-positive limit plans nothing (fail closed);
  // only an omitted limit defaults to the batch max.
  const cap = limit === undefined ? MEDIA_CAPS.cleanupBatchMax
    : Math.max(0, Math.min(strictInt(limit) ?? 0, MEDIA_CAPS.cleanupBatchMax));
  const liveKeys = new Set();
  const expiredIntents = [];
  const seenExpired = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!isPlainObject(row)) continue;
    if (parseCountryCode(safeField(row, 'country_code')) !== parseCountryCode(country)) continue;
    const status = safeField(row, 'status');
    const expiresAt = safeField(row, 'intent_expires_at');
    const expired = status === 'uploading' && nowMs !== null &&
      typeof expiresAt === 'number' && Number.isFinite(expiresAt) && expiresAt < nowMs;
    if (expired) {
      const id = safeField(row, 'id');
      if ((typeof id === 'string' && id.length > 0 || strictInt(id) !== null) && !seenExpired.has(id)) {
        seenExpired.add(id);
        expiredIntents.push(id);
      }
    } else if (status !== 'deleted') {
      const r2Key = safeField(row, 'r2_key');
      const thumbKey = safeField(row, 'thumb_r2_key');
      if (typeof r2Key === 'string') liveKeys.add(r2Key);
      if (typeof thumbKey === 'string') liveKeys.add(thumbKey);
    }
  }
  const orphanKeys = [];
  const seenOrphan = new Set();
  for (const key of Array.isArray(listedKeys) ? listedKeys : []) {
    if (orphanKeys.length >= cap) break;
    if (typeof key !== 'string' || !key.startsWith(prefix) || seenOrphan.has(key)) continue;
    if (!parseMediaKey(key, country)) continue;
    if (liveKeys.has(key)) continue;
    seenOrphan.add(key);
    orphanKeys.push(key);
  }
  return { country_code: parseCountryCode(country), prefix, expired_intent_ids: expiredIntents.slice(0, cap), orphan_keys: orphanKeys };
}

/** Public metadata view: never leaks owner internals or presign material. */
export function mediaView(env, row) {
  if (!isPlainObject(row)) return null;
  const country = parseCountryCode(safeField(row, 'country_code'));
  const status = strOrNull(safeField(row, 'status'));
  const r2Key = safeField(row, 'r2_key');
  const thumbKey = safeField(row, 'thumb_r2_key');
  return {
    id: strOrNull(safeField(row, 'id')),
    country_code: country,
    kind: strOrNull(safeField(row, 'kind')),
    scope: strOrNull(safeField(row, 'scope')),
    listing_id: strOrNull(safeField(row, 'listing_id')),
    status,
    mime_type: strOrNull(safeField(row, 'mime_type')),
    size_bytes: intOrNull(safeField(row, 'size_bytes')),
    width: intOrNull(safeField(row, 'width')),
    height: intOrNull(safeField(row, 'height')),
    duration_ms: intOrNull(safeField(row, 'duration_ms')),
    sort_order: intOrNull(safeField(row, 'sort_order')) ?? 0,
    // Country fence: a foreign-country key never yields a public URL here.
    url: status === 'ready' && country ? mediaPublicUrl(env, r2Key, country) : null,
    thumb_url: status === 'ready' && country && thumbKey ? mediaPublicUrl(env, thumbKey, country) : null,
    created_at: intOrNull(safeField(row, 'created_at')) ?? strOrNull(safeField(row, 'created_at')),
  };
}

// ---------------------------------------------------------------------------
// Magic-byte + EXIF verification (S17). Declared mime/content-type is
// client-controlled; the landed bytes must actually be that type,
// and listing images must carry no EXIF segment (clients re-encode
// on device/web, which strips it; anything still carrying EXIF --
// GPS included -- is rejected whole rather than served). GLB must
// start with the glTF binary magic. Pure: callers pass head bytes.
// ---------------------------------------------------------------------------
function bytesStartWith(bytes, sig, offset = 0) {
  if (bytes.length < offset + sig.length) return false;
  return sig.every((b, i) => bytes[offset + i] === b);
}
function asciiAt(bytes, offset, text) {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}
function containsAscii(bytes, text, limit) {
  const end = Math.min(bytes.length, limit ?? bytes.length);
  outer: for (let i = 0; i + text.length <= end; i++) {
    for (let j = 0; j < text.length; j++) {
      if (bytes[i + j] !== text.charCodeAt(j)) continue outer;
    }
    return true;
  }
  return false;
}

export function sniffMediaBytes(rawBytes, mimeType) {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes
    : rawBytes instanceof ArrayBuffer ? new Uint8Array(rawBytes)
      : null;
  if (!bytes || bytes.length < 4 || typeof mimeType !== 'string') {
    return { ok: false, code: 'media_bytes_unverifiable' };
  }
  const mime = mimeType.trim().toLowerCase();
  let magicOk = false;
  if (mime === 'image/jpeg') {
    magicOk = bytesStartWith(bytes, [0xff, 0xd8, 0xff]);
  } else if (mime === 'image/png') {
    magicOk = bytesStartWith(bytes,
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  } else if (mime === 'image/webp' || mime === 'audio/webm') {
    magicOk = mime === 'image/webp'
      ? asciiAt(bytes, 0, 'RIFF') && asciiAt(bytes, 8, 'WEBP')
      : bytesStartWith(bytes, [0x1a, 0x45, 0xdf, 0xa3]);
  } else if (mime === 'video/webm') {
    magicOk = bytesStartWith(bytes, [0x1a, 0x45, 0xdf, 0xa3]);
  } else if (mime === 'video/mp4' || mime === 'video/quicktime' ||
      mime === 'audio/mp4') {
    magicOk = asciiAt(bytes, 4, 'ftyp');
  } else if (mime === 'audio/mpeg') {
    magicOk = asciiAt(bytes, 0, 'ID3') ||
      (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0);
  } else if (mime === 'application/pdf') {
    magicOk = asciiAt(bytes, 0, '%PDF-');
  } else if (mime === 'application/msword') {
    magicOk = bytesStartWith(bytes,
      [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  } else if (mime ===
      'application/vnd.openxmlformats-officedocument' +
      '.wordprocessingml.document') {
    magicOk = bytesStartWith(bytes, [0x50, 0x4b, 0x03, 0x04]);
  } else if (mime === 'model/gltf-binary') {
    magicOk = asciiAt(bytes, 0, 'glTF');
  } else {
    return { ok: false, code: 'media_type_unsupported' };
  }
  if (!magicOk) return { ok: false, code: 'media_magic_mismatch' };
  // EXIF: JPEG APP1 "Exif\0\0", PNG eXIf chunk, WebP EXIF chunk.
  // Scan the head window the caller read (64KB covers metadata
  // segments, which precede image data in all three formats).
  if (mime === 'image/jpeg' && containsAscii(bytes, 'Exif\0\0')) {
    return { ok: false, code: 'media_exif_present' };
  }
  if (mime === 'image/png' && containsAscii(bytes, 'eXIf')) {
    return { ok: false, code: 'media_exif_present' };
  }
  if (mime === 'image/webp' && containsAscii(bytes, 'EXIF')) {
    return { ok: false, code: 'media_exif_present' };
  }
  return { ok: true, code: null };
}
