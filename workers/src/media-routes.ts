// Phase 3 media routes (R2 presigned direct upload).
//
// Owned here: POST /api/media/upload/intent, POST /api/media/upload/complete
// (presigned flow — bytes never transit the Worker),
// GET /api/media/storage/status, GET|DELETE /api/media/{id},
// admin media-cleanup scan/delete/log (one
// explicitly named country per run), GET /api/og/listing/{id} (302 to the
// ready thumbnail; OG HTML itself is Phase 7).
//
// NOT owned here (plan Phase 3 list recount): short-videos, ai/image-search,
// meta/catalog and search/log already landed with Phase 2 group C;
// ai-catalog/api-catalog are Phase 7, admin/logs is Phase 5. This handler
// returns null for them so no dispatcher shadows another.
//
// Honesty: unconfigured R2 (binding, bucket, S3 credentials, or a spoofed
// endpoint) answers 503 media_not_configured with the missing variable
// NAMES only — never a fake upload URL, never secret values. Device
// compression/thumbnails/posters are #303; no Cloudflare image transforms.
//
// Malformed-input hardening (2026-12-22): every client value, stored row,
// binding and upstream result is shape-checked before use; nothing is
// String()/trim()/case coerced into a different country, id or state, a
// write only reports success on the exact expected change count, and any
// unexpected throw inside an owned route is a generic 500.
import { applyAdminMfaDowngrade } from './admin-gate.ts';
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { authenticateRequest } from './auth-routes.ts';
import {
  authRequiredBody,
  dbForCountry,
  isSupportedCountry,
} from './logic.mjs';
import {
  MEDIA_CAPS,
  countryMediaPrefix,
  freedBytes,
  intentFingerprint,
  mediaAccessDecision,
  mediaObjectKey,
  mediaPublicUrl,
  mediaView,
  parseMediaKey,
  planCleanup,
  presignR2Put,
  publicBaseUrl,
  r2PresignConfig,
  sniffMediaBytes,
  validateUploadIntent,
  verifyLandedObject,
  type MediaRowLike,
} from './media.mjs';
import { dhashFromPixels, hashBands, validDhash } from './dhash.mjs';
import { decodeImagePixels } from './image-decode.mjs';
import { detectPrivacyRegions } from './privacy-detect.mjs';

interface UserRow {
  id: string; country_code: string; role: string; status: string;
  deleted_at: number | null;
}
interface Actor { user: UserRow; db: D1Database; adminMfaBlocked?: boolean }
type MediaRow = MediaRowLike & {
  thumb_mime_type: string | null;
  intent_fingerprint: string | null;
  idempotency_key: string | null;
};

const MEDIA_COLUMNS =
  'id, country_code, owner_id, listing_id, kind, scope, r2_key, thumb_r2_key, ' +
  'mime_type, thumb_mime_type, size_bytes, thumb_size_bytes, width, height, ' +
  'duration_ms, sort_order, status, created_at, deleted_at, intent_expires_at, ' +
  'intent_fingerprint, idempotency_key';

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const IDEMPOTENCY_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const ROLES = new Set(['user', 'moderator', 'admin']);
const SCOPES = new Set(['listing', 'chat', 'avatar', 'story', 'store']);
const STATUSES = new Set(['uploading', 'ready', 'failed', 'deleted']);
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VIDEO_MIMES = new Set(['video/mp4', 'video/webm', 'video/quicktime']);
const AUDIO_MIMES = new Set(['audio/mp4', 'audio/mpeg', 'audio/webm']);
const DOCUMENT_MIMES = new Set([
  'application/pdf', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'model/gltf-binary',
]);
const KIND_MIMES: Record<string, Set<string>> = {
  image: IMAGE_MIMES, video: VIDEO_MIMES,
  audio: AUDIO_MIMES, document: DOCUMENT_MIMES,
};
const KIND_CAPS: Record<string, number> = {
  image: MEDIA_CAPS.imageMaxBytes, video: MEDIA_CAPS.videoMaxBytes,
  audio: MEDIA_CAPS.audioMaxBytes, document: MEDIA_CAPS.documentMaxBytes,
};
const MAX_TS = 4102444800000; // 2100-01-01 epoch ms

const dbNotConfigured = (): Response => errorJson(503, 'db_not_configured', 'db_not_configured');
const mediaNotConfigured = (missing: string[]): Response =>
  errorJson(503, 'media_not_configured', 'media_not_configured', { missing });
const mediaNotFound = (): Response => errorJson(404, 'media_not_found', 'media_not_found');
const internalError = (): Response => errorJson(500, 'internal_error', 'internal_error');

function isPlain(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function isInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
}
function isTs(v: unknown): v is number { return isInt(v, 0, MAX_TS); }
function isExactCountry(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Z]{2}$/.test(v) && isSupportedCountry(v);
}
function cleanText(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max &&
    !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(v);
}
function envRecord(env: Env): Record<string, unknown> {
  return env as unknown as Record<string, unknown>;
}

/** A binding is usable only with the exact methods this module calls. */
function usableDb(v: unknown): D1Database | null {
  return isPlain(v) && typeof (v as { prepare?: unknown }).prepare === 'function'
    ? (v as unknown as D1Database) : null;
}
function dbFor(env: Env, country: string): D1Database | null {
  // dbForCountry falls back to env.DB only when DB_<CC> is absent; a present
  // but garbage per-country binding must fail closed, never fall back.
  return usableDb(dbForCountry(env, country));
}
function mediaBinding(env: Env, need: Array<'head' | 'delete' | 'list' | 'get'>): R2Bucket | null {
  const binding = (env as { MEDIA?: unknown }).MEDIA;
  if (!isPlain(binding)) return null;
  for (const m of need) {
    if (typeof (binding as Record<string, unknown>)[m] !== 'function') return null;
  }
  return binding as unknown as R2Bucket;
}

/** Strict write result: success only on the exact expected change count. */
function expectChanges(result: unknown, expected: number): void {
  if (!isPlain(result) || !isPlain(result.meta) || result.meta.changes !== expected) {
    throw new Error('unexpected write result');
  }
}
function allResults(result: unknown, cap: number): Record<string, unknown>[] {
  if (!isPlain(result) || !Array.isArray(result.results) || result.results.length > cap ||
      !result.results.every(isPlain)) {
    throw new Error('unexpected all() result');
  }
  return result.results as Record<string, unknown>[];
}

// --- Strict JSON body ---------------------------------------------------------
/** Reject duplicate keys and prototype-polluting keys at any depth. */
function hasBadKeys(text: string): boolean {
  const stack: Array<{ obj: boolean; keys: Set<string>; expectKey: boolean }> = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') j += 2;
        else if (text[j] === '"') break;
        else j++;
      }
      const top = stack[stack.length - 1];
      if (top?.obj && top.expectKey) {
        let key: unknown;
        try { key = JSON.parse(text.slice(i, j + 1)); } catch { return true; }
        if (typeof key !== 'string' || key === '__proto__' || key === 'constructor' ||
            key === 'prototype' || top.keys.has(key)) return true;
        top.keys.add(key);
        top.expectKey = false;
      }
      i = j + 1;
      continue;
    }
    if (c === '{') stack.push({ obj: true, keys: new Set(), expectKey: true });
    else if (c === '[') stack.push({ obj: false, keys: new Set(), expectKey: false });
    else if (c === '}' || c === ']') stack.pop();
    else if (c === ',') {
      const top = stack[stack.length - 1];
      if (top?.obj) top.expectKey = true;
    }
    i++;
  }
  return false;
}

async function readBody(
  request: Request, maxBytes = 65536,
): Promise<Record<string, unknown> | null> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!/^application\/json\s*(;.*)?$/i.test(contentType)) return null;
  const rawLength = request.headers.get('content-length');
  if (rawLength !== null) {
    if (!/^\d{1,10}$/.test(rawLength)) return null; // exact digits, no padding
    if (Number(rawLength) > maxBytes) return null;
  }
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength; // streaming BYTE cap, not chars
    if (total > maxBytes) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const chunk of chunks) { bytes.set(chunk, off); off += chunk.byteLength; }
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return null; }
  if (hasBadKeys(text)) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isPlain(parsed) ? parsed : null;
  } catch { return null; }
}

/** Optional body: absent/empty = {}, present-but-malformed = null. */
async function readOptionalBody(request: Request): Promise<Record<string, unknown> | null> {
  const rawLength = request.headers.get('content-length');
  if (rawLength === '0' || (!request.body && rawLength === null)) return {};
  if (rawLength === null && !request.headers.get('content-type')) {
    // No length and no type: only an actually-empty stream counts as absent.
    const text = await request.clone().text().catch(() => null);
    if (text === '') return {};
    if (text === null) return null;
  }
  return readBody(request);
}

// --- Country / query strictness ----------------------------------------------
type CountryResult = { country: string | null } | { error: Response };
function countryError(raw: unknown): Response {
  const extra = typeof raw === 'string' && /^[A-Za-z]{2}$/.test(raw) ? { country: raw } : {};
  return errorJson(400, 'country_unsupported', 'country_unsupported', extra);
}
/** All present aliases (body) must be exact codes agreeing with each other. */
function bodyCountry(body: Record<string, unknown>): CountryResult {
  const values: string[] = [];
  for (const field of ['country', 'country_code', 'cc']) {
    if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
    const raw = body[field];
    if (!isExactCountry(raw)) return { error: countryError(raw) };
    values.push(raw);
  }
  if (new Set(values).size > 1) {
    return { error: errorJson(400, 'country_conflict', 'country_conflict',
      { countries: [...new Set(values)] }) };
  }
  return { country: values[0] ?? null };
}
/** Explicit country from query (country|country_code|cc); strict, no dupes. */
function explicitQueryCountry(url: URL): CountryResult {
  const values: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    for (const value of url.searchParams.getAll(name)) {
      if (!isExactCountry(value)) return { error: countryError(value) };
      values.push(value);
    }
  }
  if (values.length !== new Set(values).size) {
    return { error: errorJson(400, 'country_conflict', 'country_conflict',
      { countries: [...new Set(values)] }) };
  }
  if (new Set(values).size > 1) {
    return { error: errorJson(400, 'country_conflict', 'country_conflict',
      { countries: [...new Set(values)] }) };
  }
  return { country: values[0] ?? null };
}
/** A client country may echo the account country, never move the action. */
function countrySwitchError(actor: Actor, country: string | null): Response | null {
  if (country === null || country === actor.user.country_code) return null;
  return errorJson(409, 'country_switch_required', 'country_switch_required', {
    country, account_country: actor.user.country_code,
  });
}
function singleParam(url: URL, name: string): string | null | 'duplicate' {
  const all = url.searchParams.getAll(name);
  if (all.length > 1) return 'duplicate';
  return all[0] ?? null;
}

function resolvePublicCountry(
  request: Request, url: URL, env: Env,
): { country: string } | { error: Response } {
  const explicit = explicitQueryCountry(url);
  if ('error' in explicit) return explicit;
  if (explicit.country !== null) return { country: explicit.country };
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  // IP detection is a hint, not an explicit choice: an unsupported
  // detected country (guest browsing from outside the seven markets)
  // falls through to the declared default, exactly like canonical
  // resolveCountry -- only an EXPLICIT unsupported country is a 400.
  const detected = cf?.country;
  if (isExactCountry(detected)) return { country: detected };
  const fallback = env.DEFAULT_COUNTRY;
  if (fallback === undefined) return { country: 'EG' };
  if (!isExactCountry(fallback)) return { error: countryError(fallback) };
  return { country: fallback };
}

// --- Actor --------------------------------------------------------------------
type AuthShape =
  | { state: 'none' }
  | { state: 'invalid' }
  | { state: 'unverifiable' }
  | { state: 'valid'; claims: { sub: string; country: string; role: string }; mfaVerifiedAt: number | null };
function authShape(raw: unknown): AuthShape | null {
  if (!isPlain(raw)) return null;
  if (raw.state === 'none' || raw.state === 'invalid' || raw.state === 'unverifiable') {
    return { state: raw.state };
  }
  if (raw.state !== 'valid' || !isPlain(raw.claims)) return null;
  const { sub, country, role } = raw.claims;
  if (typeof sub !== 'string' || !ID_RE.test(sub)) return { state: 'invalid' };
  if (!isExactCountry(country)) return { state: 'invalid' };
  if (typeof role !== 'string' || !ROLES.has(role)) return { state: 'invalid' };
  const stamp = (raw as Record<string, unknown>).mfaVerifiedAt;
  return { state: 'valid', claims: { sub, country, role },
    mfaVerifiedAt: typeof stamp === 'number' ? stamp : null };
}

async function requireActor(
  request: Request, env: Env, action: string, pathname: string,
): Promise<Actor | { error: Response }> {
  const auth = authShape(await authenticateRequest(request, env));
  if (auth === null) return { error: errorJson(503, 'provider_not_configured', 'provider_not_configured') };
  if (auth.state === 'none' || auth.state === 'invalid') {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (auth.state === 'unverifiable') {
    return { error: errorJson(503, 'provider_not_configured', 'provider_not_configured') };
  }
  const db = dbFor(env, auth.claims.country);
  if (!db) return { error: dbNotConfigured() };
  const raw: unknown = await db.prepare(
    'SELECT id, country_code, role, status, deleted_at FROM users WHERE id = ?',
  ).bind(auth.claims.sub).first();
  if (raw === null || raw === undefined) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (!isPlain(raw) || raw.id !== auth.claims.sub ||
      raw.country_code !== auth.claims.country || raw.role !== auth.claims.role ||
      typeof raw.status !== 'string' ||
      !(raw.deleted_at === null || isTs(raw.deleted_at))) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  const user = raw as unknown as UserRow;
  if (user.deleted_at !== null) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (user.status !== 'active') {
    return { error: errorJson(403, 'account_not_active', 'account_not_active') };
  }
  const adminMfaBlocked = applyAdminMfaDowngrade(env, auth, user);
  return { user, db, adminMfaBlocked };
}
const isActor = (v: Actor | { error: Response }): v is Actor => !('error' in v);

// --- Stored media row validation ----------------------------------------------
function validMediaRow(raw: unknown): MediaRow | null {
  if (!isPlain(raw)) return null;
  const r = raw;
  if (typeof r.id !== 'string' || !ID_RE.test(r.id)) return null;
  if (!isExactCountry(r.country_code)) return null;
  if (typeof r.owner_id !== 'string' || !ID_RE.test(r.owner_id)) return null;
  if (!(r.listing_id === null ||
        (typeof r.listing_id === 'string' && ID_RE.test(r.listing_id)))) return null;
  if (typeof r.kind !== 'string' || !(r.kind in KIND_MIMES)) return null;
  if (typeof r.scope !== 'string' || !SCOPES.has(r.scope)) return null;
  const mainKey = parseMediaKey(r.r2_key, r.country_code);
  if (!mainKey || mainKey.role !== 'main' || mainKey.scope !== r.scope ||
      mainKey.owner_id !== r.owner_id || mainKey.media_id !== r.id) return null;
  const mimes = KIND_MIMES[r.kind];
  if (!mimes || typeof r.mime_type !== 'string' || !mimes.has(r.mime_type)) return null;
  const cap = KIND_CAPS[r.kind];
  if (cap === undefined || !isInt(r.size_bytes, 1, cap)) return null;
  const thumbParts = [r.thumb_r2_key, r.thumb_mime_type, r.thumb_size_bytes];
  if (thumbParts.some((v) => v !== null)) {
    const thumbKey = parseMediaKey(r.thumb_r2_key, r.country_code);
    if (!thumbKey || thumbKey.role !== 'thumb' || thumbKey.scope !== r.scope ||
        thumbKey.owner_id !== r.owner_id || thumbKey.media_id !== r.id) return null;
    if (typeof r.thumb_mime_type !== 'string' || !IMAGE_MIMES.has(r.thumb_mime_type)) return null;
    if (!isInt(r.thumb_size_bytes, 1, MEDIA_CAPS.thumbMaxBytes)) return null;
  }
  if (!(r.width === null || isInt(r.width, 1, MEDIA_CAPS.maxDim))) return null;
  if (!(r.height === null || isInt(r.height, 1, MEDIA_CAPS.maxDim))) return null;
  if (r.kind === 'video') {
    if (!isInt(r.duration_ms, 1, MEDIA_CAPS.videoMaxDurationMs)) return null;
  } else if (r.kind === 'audio') {
    if (!(r.duration_ms === null
      || isInt(r.duration_ms, 1, MEDIA_CAPS.audioMaxDurationMs))) return null;
  } else if (r.duration_ms !== null) return null;
  if (!isInt(r.sort_order, 0, 999)) return null;
  if (typeof r.status !== 'string' || !STATUSES.has(r.status)) return null;
  if (!isTs(r.created_at)) return null;
  if (!(r.deleted_at === null || isTs(r.deleted_at))) return null;
  if (!(r.intent_expires_at === null || isTs(r.intent_expires_at))) return null;
  if (!(r.intent_fingerprint === null || cleanText(r.intent_fingerprint, 512))) return null;
  if (!(r.idempotency_key === null ||
        (typeof r.idempotency_key === 'string' && IDEMPOTENCY_RE.test(r.idempotency_key)))) {
    return null;
  }
  return r as unknown as MediaRow;
}

async function loadMediaRaw(db: D1Database, id: string): Promise<unknown> {
  return db.prepare(`SELECT ${MEDIA_COLUMNS} FROM media_assets WHERE id = ?`)
    .bind(id).first();
}

function safeDecode(segment: string): string | null {
  try { return decodeURIComponent(segment); } catch { return null; }
}
function validPathId(segment: string): string | null {
  const id = safeDecode(segment);
  return id !== null && ID_RE.test(id) ? id : null;
}

// --- Presigned upload intent ---------------------------------------------------
/** Reject values media.mjs would trim/case-coerce or null-default. */
function intentCoercionError(body: Record<string, unknown>): Response | null {
  const exact = (v: unknown, set: Set<string>): boolean =>
    v === undefined || (typeof v === 'string' && set.has(v));
  if (!exact(body.kind, new Set(['image', 'video', 'audio', 'document']))) {
    return errorJson(400, 'kind_unsupported', 'kind_unsupported', { field: 'kind' });
  }
  if (!exact(body.scope, SCOPES)) {
    return errorJson(400, 'scope_unsupported', 'scope_unsupported', { field: 'scope' });
  }
  if (!exact(body.mime_type, new Set([
    ...IMAGE_MIMES, ...VIDEO_MIMES, ...AUDIO_MIMES, ...DOCUMENT_MIMES]))) {
    return errorJson(400, 'type_unsupported', 'type_unsupported', { field: 'mime_type' });
  }
  for (const field of ['width', 'height', 'duration_ms', 'sort_order', 'idempotency_key']) {
    if (body[field] === null) {
      return errorJson(400, 'body_malformed', 'body_malformed', { field });
    }
  }
  if (isPlain(body.thumb)) {
    if (!exact(body.thumb.mime_type, IMAGE_MIMES)) {
      return errorJson(400, 'thumb_type_unsupported', 'thumb_type_unsupported',
        { field: 'thumb.mime_type' });
    }
    for (const field of ['width', 'height']) {
      if (body.thumb[field] === null) {
        return errorJson(400, 'body_malformed', 'body_malformed', { field: `thumb.${field}` });
      }
    }
  } else if (body.thumb === null) {
    return errorJson(400, 'body_malformed', 'body_malformed', { field: 'thumb' });
  }
  return null;
}

function presignShape(v: unknown): boolean {
  return isPlain(v) && typeof v.url === 'string' && v.url.startsWith('https://') &&
    v.method === 'PUT' && isPlain(v.headers) && isTs(v.expires_at);
}

async function createIntent(request: Request, env: Env, pathname: string): Promise<Response> {
  const actor = await requireActor(request, env, 'publish', pathname);
  if (!isActor(actor)) return actor.error;
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  if (contentType.startsWith('multipart/')) {
    return errorJson(415, 'media_upload_requires_presigned', 'media_upload_requires_presigned', {
      intent_endpoint: '/api/media/upload/intent',
    });
  }
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_malformed', 'body_malformed');
  const named = bodyCountry(body);
  if ('error' in named) return named.error;
  const switched = countrySwitchError(actor, named.country);
  if (switched) return switched;
  const coercion = intentCoercionError(body);
  if (coercion) return coercion;
  const config = r2PresignConfig(envRecord(env));
  if (!config.ok) return mediaNotConfigured(config.missing);
  if (!mediaBinding(env, ['head', 'delete'])) return mediaNotConfigured(['MEDIA_binding']);

  const verdict = validateUploadIntent(body, actor.user.country_code);
  if (!verdict.ok) return errorJson(400, verdict.code, verdict.code, { field: verdict.field });
  const intent = verdict.intent;

  if (intent.listing_id !== null) {
    const listing: unknown = await actor.db.prepare(
      'SELECT id FROM listings WHERE id = ? AND country_code = ? AND seller_id = ? AND deleted_at IS NULL',
    ).bind(intent.listing_id, actor.user.country_code, actor.user.id).first();
    if (listing === null || listing === undefined) {
      return errorJson(404, 'listing_not_found', 'listing_not_found');
    }
    if (!isPlain(listing) || listing.id !== intent.listing_id) return internalError();
  }

  const now = Date.now();
  const fingerprint = intentFingerprint(intent);
  let row: MediaRow | null = null;
  if (intent.idempotency_key !== null) {
    const raw: unknown = await actor.db.prepare(
      `SELECT ${MEDIA_COLUMNS} FROM media_assets
       WHERE country_code = ? AND owner_id = ? AND idempotency_key = ?`,
    ).bind(actor.user.country_code, actor.user.id, intent.idempotency_key).first();
    if (raw !== null && raw !== undefined) {
      row = validMediaRow(raw);
      if (!row || row.country_code !== actor.user.country_code ||
          row.owner_id !== actor.user.id ||
          row.idempotency_key !== intent.idempotency_key) return internalError();
      if (row.intent_fingerprint !== fingerprint) {
        return errorJson(409, 'idempotency_conflict', 'idempotency_conflict');
      }
      if (row.status === 'ready') {
        return jsonNoStore({ media: mediaView(envRecord(env), row), upload: null,
          thumb_upload: null, replayed: true });
      }
      if (row.status === 'deleted' || row.status === 'failed') {
        return errorJson(409, 'intent_not_replayable', 'intent_not_replayable',
          { status: row.status });
      }
    }
  }

  if (!row) {
    const mediaId = crypto.randomUUID();
    const r2Key = mediaObjectKey(intent.country_code, intent.scope, actor.user.id, mediaId,
      'main', intent.ext);
    const thumbKey = intent.thumb
      ? mediaObjectKey(intent.country_code, intent.scope, actor.user.id, mediaId, 'thumb',
          intent.thumb.ext)
      : null;
    expectChanges(await actor.db.prepare(
      `INSERT INTO media_assets (
         id, country_code, owner_id, listing_id, kind, scope, r2_key, thumb_r2_key,
         mime_type, thumb_mime_type, size_bytes, thumb_size_bytes, width, height,
         thumb_width, thumb_height, duration_ms, sort_order, status, created_at,
         idempotency_key, intent_fingerprint, intent_expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?, ?, ?, ?)`,
    ).bind(
      mediaId, intent.country_code, actor.user.id, intent.listing_id, intent.kind,
      intent.scope, r2Key, thumbKey, intent.mime_type, intent.thumb?.mime_type ?? null,
      intent.size_bytes, intent.thumb?.size_bytes ?? null, intent.width, intent.height,
      intent.thumb?.width ?? null, intent.thumb?.height ?? null, intent.duration_ms,
      intent.sort_order, now, intent.idempotency_key, fingerprint,
      now + MEDIA_CAPS.intentTtlMs,
    ).run(), 1);
    row = validMediaRow(await loadMediaRaw(actor.db, mediaId));
    if (!row || row.id !== mediaId || row.country_code !== actor.user.country_code ||
        row.owner_id !== actor.user.id || row.status !== 'uploading' ||
        row.r2_key !== r2Key || row.thumb_r2_key !== thumbKey ||
        row.intent_fingerprint !== fingerprint) return internalError();
  }

  // Refresh the expiry on replay so a slow device is not swept mid-upload.
  expectChanges(await actor.db.prepare(
    "UPDATE media_assets SET intent_expires_at = ? WHERE id = ? AND country_code = ? AND status = 'uploading'",
  ).bind(now + MEDIA_CAPS.intentTtlMs, row.id, row.country_code).run(), 1);

  const upload: unknown = await presignR2Put(config, row.r2_key, {
    contentType: row.mime_type, contentLength: row.size_bytes, nowMs: now,
  });
  if (!presignShape(upload)) return internalError();
  let thumbUpload: unknown = null;
  if (row.thumb_r2_key && row.thumb_mime_type && row.thumb_size_bytes) {
    thumbUpload = await presignR2Put(config, row.thumb_r2_key, {
      contentType: row.thumb_mime_type, contentLength: row.thumb_size_bytes, nowMs: now,
    });
    if (!presignShape(thumbUpload)) return internalError();
  }
  return jsonNoStore({
    media: mediaView(envRecord(env), row),
    upload,
    thumb_upload: thumbUpload,
    complete_endpoint: '/api/media/upload/complete',
  }, 201);
}

// --- Completion: verify landed objects before ready -----------------------------
function headShape(head: unknown, kind?: string): boolean {
  if (head === null || head === undefined) return true;
  const cap = kind === 'document' ? MEDIA_CAPS.documentMaxBytes
    : MEDIA_CAPS.videoMaxBytes;
  if (!isPlain(head) || !isInt(head.size, 0, cap)) return false;
  if (!(head.etag === undefined || head.etag === null || cleanText(head.etag, 512))) return false;
  if (head.httpMetadata !== undefined && head.httpMetadata !== null) {
    if (!isPlain(head.httpMetadata)) return false;
    const ct = head.httpMetadata.contentType;
    if (!(ct === undefined || cleanText(ct, 128))) return false;
  }
  return true;
}

async function completeUpload(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'publish', '/api/media/upload/complete');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body || typeof body.media_id !== 'string' || !ID_RE.test(body.media_id)) {
    return errorJson(400, 'media_id_invalid', 'media_id_invalid');
  }
  const named = bodyCountry(body);
  if ('error' in named) return named.error;
  const explicitCountry = named.country;
  if (actor.user.role !== 'admin') {
    const switched = countrySwitchError(actor, explicitCountry);
    if (switched) return switched;
  }
  const db = actor.user.role === 'admin' && explicitCountry !== null
    ? dbFor(env, explicitCountry) : actor.db;
  if (!db) return dbNotConfigured();
  const raw = await loadMediaRaw(db, body.media_id);
  const decision = mediaAccessDecision({
    row: isPlain(raw) ? (raw as unknown as MediaRow) : null,
    actorId: actor.user.id, actorCountry: actor.user.country_code,
    actorRole: actor.user.role, action: 'complete',
    explicitCountry: actor.user.role === 'admin' ? explicitCountry : actor.user.country_code,
  });
  if (!decision.allow) return errorJson(decision.status, decision.code, decision.code);
  const row = validMediaRow(raw);
  if (!row || row.id !== body.media_id) return internalError();
  if (row.status === 'ready') {
    return jsonNoStore({ media: mediaView(envRecord(env), row), replayed: true });
  }
  if (row.status !== 'uploading') {
    return errorJson(409, 'media_not_uploading', 'media_not_uploading', { status: row.status });
  }
  if (row.intent_expires_at !== null && row.intent_expires_at < Date.now()) {
    return errorJson(410, 'intent_expired', 'intent_expired');
  }
  const bucket = mediaBinding(env, ['head', 'delete']);
  if (!bucket) return mediaNotConfigured(['MEDIA_binding']);
  const head: unknown = await bucket.head(row.r2_key);
  if (!headShape(head, row.kind)) return internalError();
  const main = verifyLandedObject(
    { size_bytes: row.size_bytes, mime_type: row.mime_type },
    head as Parameters<typeof verifyLandedObject>[1]);
  let thumbEtag: string | null = null;
  let thumbVerdict: ReturnType<typeof verifyLandedObject> = { ok: true, size_bytes: 0, etag: null };
  if (main.ok && row.thumb_r2_key && row.thumb_mime_type && row.thumb_size_bytes) {
    const thumbHead: unknown = await bucket.head(row.thumb_r2_key);
    if (!headShape(thumbHead)) return internalError();
    thumbVerdict = verifyLandedObject(
      { size_bytes: row.thumb_size_bytes, mime_type: row.thumb_mime_type },
      thumbHead as Parameters<typeof verifyLandedObject>[1]);
    if (thumbVerdict.ok) thumbEtag = thumbVerdict.etag;
  }
  // S17 magic-byte + EXIF verification on the landed bytes (head
  // window). A binding with no get cannot verify: that shape only
  // exists in legacy fakes, real R2 bindings always expose get --
  // but a get that throws/returns nothing fails CLOSED retryable,
  // never marks unverified bytes ready.
  let sniffVerdict: { ok: boolean; code: string | null } =
    { ok: true, code: null };
  const bucketGet = (bucket as unknown as Record<string, unknown>).get;
  if (main.ok && typeof bucketGet === 'function') {
    let headBytes: Uint8Array | null = null;
    try {
      const obj: unknown = await (bucketGet as (
        key: string, opts?: unknown) => Promise<unknown>)
        .call(bucket, row.r2_key,
          { range: { offset: 0, length: 65536 } });
      if (isPlain(obj) && typeof obj.arrayBuffer === 'function') {
        const buf: unknown =
          await (obj.arrayBuffer as () => Promise<unknown>)();
        if (buf instanceof ArrayBuffer) {
          headBytes = new Uint8Array(buf).slice(0, 65536);
        }
      }
    } catch { headBytes = null; }
    if (headBytes === null || headBytes.length === 0) {
      return errorJson(409, 'upload_unverifiable',
        'upload_unverifiable');
    }
    sniffVerdict = sniffMediaBytes(headBytes, row.mime_type);
  }
  const verdict = !main.ok ? main
    : !sniffVerdict.ok
      ? { ok: false as const, code: sniffVerdict.code ?? 'media_magic_mismatch' }
      : thumbVerdict;
  if (!verdict.ok) {
    if (verdict.code === 'upload_not_found') {
      // Retryable: device PUT has not landed (or failed); intent stays open
      // until expiry, then cleanup sweeps it — no orphan row is marked ready.
      return errorJson(409, 'upload_not_found', 'upload_not_found');
    }
    // Landed bytes do not match the signed declaration: remove them so a
    // mismatched object is never served, and close the intent as failed.
    await bucket.delete([row.r2_key, ...(row.thumb_r2_key ? [row.thumb_r2_key] : [])]);
    expectChanges(await db.prepare(
      "UPDATE media_assets SET status = 'failed' WHERE id = ? AND country_code = ? AND status = 'uploading'",
    ).bind(row.id, row.country_code).run(), 1);
    return errorJson(422, verdict.code, verdict.code);
  }
  // Content fingerprint for duplicate-photo risk observation
  // (0040): SHA-256 of the landed image bytes, read back from
  // R2 here because the presigned flow means bytes never
  // transit the Worker at intent time. Fail-open exactly like
  // backend _media_fingerprints url_only: a binding without
  // get, a failed/short read, or a digest failure leaves
  // content_sha256 null = unobserved, never a fabricated hash,
  // and never blocks the upload. Videos are not fingerprinted
  // (backend duplicate-photo law is photos only); the hash is
  // never selected into MEDIA_COLUMNS, so it cannot leak into
  // mediaView or any public surface.
  let contentSha256: string | null = null;
  let landedBytes: Uint8Array | null = null;
  if (row.kind === 'image' &&
      typeof (bucket as unknown as Record<string, unknown>).get ===
        'function') {
    try {
      const obj: unknown = await bucket.get(row.r2_key);
      if (isPlain(obj) && typeof obj.arrayBuffer === 'function') {
        const bytes: unknown =
          await (obj.arrayBuffer as () => Promise<unknown>)();
        if (bytes instanceof ArrayBuffer &&
            bytes.byteLength === row.size_bytes) {
          const digest = await crypto.subtle.digest(
            'SHA-256', bytes);
          contentSha256 = [...new Uint8Array(digest)]
            .map((b) => b.toString(16).padStart(2, '0')).join('');
          landedBytes = new Uint8Array(bytes);
        }
      }
    } catch { contentSha256 = null; }
  }
  // Perceptual dHash (0044 + U-018): the Worker now decodes the
  // landed PNG/JPEG bytes itself (pure-JS decoder, no paid
  // service) and computes the hash server-side, overriding any
  // client-sent value -- an uploader can no longer omit or fake
  // it to evade cross-seller duplicate detection. WebP /
  // progressive / undecodable bytes fall back to the validated
  // client hash, recorded as the weaker 'client' source (0071).
  // Privacy face/plate heuristic counts (U-038) run on the same
  // decoded pixels: warning/review signal only, never a block.
  // Absent/undecodable = unobserved, never a blocked upload.
  let dhash: string | null = null;
  let dhashSource: 'server' | 'client' | null = null;
  let privacyFaces: number | null = null;
  let privacyPlates: number | null = null;
  if (row.kind === 'image' && landedBytes !== null) {
    try {
      const decoded = await decodeImagePixels(
        landedBytes, row.mime_type);
      if (decoded !== null) {
        dhash = dhashFromPixels(
          decoded.gray, decoded.width, decoded.height);
        if (dhash !== null) dhashSource = 'server';
        const privacy = detectPrivacyRegions(decoded);
        privacyFaces = privacy.faces.length;
        privacyPlates = privacy.plates.length;
      }
    } catch { /* decode is fail-open: unobserved */ }
  }
  if (dhash === null && row.kind === 'image') {
    dhash = validDhash(body.dhash);
    if (dhash !== null) dhashSource = 'client';
  }
  const now = Date.now();
  try {
    expectChanges(await db.prepare(
      `UPDATE media_assets SET status = 'ready', etag = ?, thumb_etag = ?, completed_at = ?, content_sha256 = ?, dhash = ?, dhash_source = ?, privacy_faces = ?, privacy_plates = ?
       WHERE id = ? AND country_code = ? AND status = 'uploading'`,
    ).bind(main.ok ? main.etag : null, thumbEtag, now,
      contentSha256, dhash, dhashSource, privacyFaces,
      privacyPlates, row.id, row.country_code).run(), 1);
  } catch (err) {
    // Pre-0071 D1: retry with the 0044 column set.
    if (/no such column|has no column/i.test(
      String((err as Error)?.message ?? err))) {
      try {
        expectChanges(await db.prepare(
          `UPDATE media_assets SET status = 'ready', etag = ?, thumb_etag = ?, completed_at = ?, content_sha256 = ?, dhash = ?
           WHERE id = ? AND country_code = ? AND status = 'uploading'`,
        ).bind(main.ok ? main.etag : null, thumbEtag, now,
          contentSha256, dhash, row.id, row.country_code).run(), 1);
        err = null;
      } catch (err0071) { err = err0071; }
    }
    if (err !== null) {
    // Pre-0044/pre-0040 D1 has no hash column(s): complete the
    // upload exactly as before (hash unobserved), never fail it.
    if (!/no such column|has no column/i.test(
      String((err as Error)?.message ?? err))) throw err;
    try {
      expectChanges(await db.prepare(
        `UPDATE media_assets SET status = 'ready', etag = ?, thumb_etag = ?, completed_at = ?, content_sha256 = ?
         WHERE id = ? AND country_code = ? AND status = 'uploading'`,
      ).bind(main.ok ? main.etag : null, thumbEtag, now,
        contentSha256, row.id, row.country_code).run(), 1);
    } catch (err2) {
      if (!/no such column|has no column/i.test(
        String((err2 as Error)?.message ?? err2))) throw err2;
      expectChanges(await db.prepare(
        `UPDATE media_assets SET status = 'ready', etag = ?, thumb_etag = ?, completed_at = ?
         WHERE id = ? AND country_code = ? AND status = 'uploading'`,
      ).bind(main.ok ? main.etag : null, thumbEtag, now,
        row.id, row.country_code).run(), 1);
    }
    }
  }
  if (dhash !== null) {
    // LSH bands for indexed near-duplicate candidate lookup.
    // Fail-open: a pre-0044 D1 (or a failed band write) leaves
    // the dHash stored but unfindable, never a failed upload.
    try {
      for (const band of hashBands(dhash)) {
        await db.prepare(
          'INSERT OR IGNORE INTO media_dhash_bands ' +
          '(country_code, band, media_id) VALUES (?, ?, ?)',
        ).bind(row.country_code, band, row.id).run();
      }
    } catch { /* pre-0044: bands unobserved */ }
  }
  const ready = validMediaRow(await loadMediaRaw(db, row.id));
  if (!ready || ready.id !== row.id || ready.status !== 'ready' ||
      ready.country_code !== row.country_code || ready.owner_id !== row.owner_id) {
    return internalError();
  }
  return jsonNoStore({
    media: mediaView(envRecord(env), ready),
    // U-038 owner-facing warning only (counts, heuristic): the
    // uploader may blur faces/plates before publishing. Never a
    // block; null counts = not observed (undecodable format).
    privacy: {
      faces_detected: privacyFaces,
      plates_detected: privacyPlates,
      method: privacyFaces === null
        ? 'unobserved' : 'classical_heuristic',
    },
    dhash_source: dhashSource,
  });
}

// --- Read / delete ---------------------------------------------------------------
async function readMedia(request: Request, env: Env, url: URL, id: string): Promise<Response> {
  const auth = authShape(await authenticateRequest(request, env));
  if (auth === null || auth.state === 'unverifiable') {
    return errorJson(503, 'provider_not_configured', 'provider_not_configured');
  }
  if (auth.state === 'invalid') {
    return jsonNoStore(authRequiredBody('personal', url.pathname), 401);
  }
  if (auth.state === 'valid') {
    const actor = await requireActor(request, env, 'personal', url.pathname);
    if (!isActor(actor)) return actor.error;
    const explicit = explicitQueryCountry(url);
    if ('error' in explicit) return explicit.error;
    if (actor.user.role !== 'admin') {
      const switched = countrySwitchError(actor, explicit.country);
      if (switched) return switched;
    }
    const db = actor.user.role === 'admin' && explicit.country !== null
      ? dbFor(env, explicit.country) : actor.db;
    if (!db) return dbNotConfigured();
    const raw = await loadMediaRaw(db, id);
    const decision = mediaAccessDecision({
      row: isPlain(raw) ? (raw as unknown as MediaRow) : null,
      actorId: actor.user.id, actorCountry: actor.user.country_code,
      actorRole: actor.user.role, action: 'read',
      explicitCountry: actor.user.role === 'admin' ? explicit.country : actor.user.country_code,
    });
    if (!decision.allow) return mediaNotFound();
    const row = validMediaRow(raw);
    if (!row || row.id !== id) return internalError();
    return jsonNoStore({ media: mediaView(envRecord(env), row) });
  }
  // Guest: ready listing media only, inside the resolved country.
  const resolved = resolvePublicCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const db = dbFor(env, resolved.country);
  if (!db) return dbNotConfigured();
  const raw = await loadMediaRaw(db, id);
  const decision = mediaAccessDecision({
    row: isPlain(raw) ? (raw as unknown as MediaRow) : null,
    actorId: null, actorCountry: resolved.country, actorRole: null, action: 'read',
  });
  if (!decision.allow) return mediaNotFound();
  const row = validMediaRow(raw);
  if (!row || row.id !== id) return internalError();
  return json(
    { media: mediaView(envRecord(env), row) }, 200,
    { 'cache-control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600',
      'x-country-code': resolved.country },
  );
}

async function deleteMedia(request: Request, env: Env, url: URL, id: string): Promise<Response> {
  const actor = await requireActor(request, env, 'publish', url.pathname);
  if (!isActor(actor)) return actor.error;
  const explicit = explicitQueryCountry(url);
  if ('error' in explicit) return explicit.error;
  if (actor.user.role !== 'admin') {
    const switched = countrySwitchError(actor, explicit.country);
    if (switched) return switched;
  }
  const db = actor.user.role === 'admin' && explicit.country !== null
    ? dbFor(env, explicit.country) : actor.db;
  if (!db) return dbNotConfigured();
  const raw = await loadMediaRaw(db, id);
  const decision = mediaAccessDecision({
    row: isPlain(raw) ? (raw as unknown as MediaRow) : null,
    actorId: actor.user.id, actorCountry: actor.user.country_code,
    actorRole: actor.user.role, action: 'delete',
    explicitCountry: actor.user.role === 'admin' ? explicit.country : actor.user.country_code,
  });
  if (!decision.allow) return errorJson(decision.status, decision.code, decision.code);
  const row = validMediaRow(raw);
  if (!row || row.id !== id) return internalError();
  if (row.status === 'deleted') {
    return jsonNoStore({ id: row.id, deleted: true, already_deleted: true, freed_bytes: 0 });
  }
  const bucket = mediaBinding(env, ['delete']);
  if (!bucket) return mediaNotConfigured(['MEDIA_binding']); // bytes remain: do not fake deletion
  await bucket.delete([row.r2_key, ...(row.thumb_r2_key ? [row.thumb_r2_key] : [])]);
  const freed = freedBytes(row);
  expectChanges(await db.prepare(
    "UPDATE media_assets SET status = 'deleted', deleted_at = ? WHERE id = ? AND country_code = ?",
  ).bind(Date.now(), row.id, row.country_code).run(), 1);
  return jsonNoStore({ id: row.id, deleted: true, already_deleted: false, freed_bytes: freed });
}

// --- Storage status ----------------------------------------------------------------
// --- Backend storage-status parity (matrix 2026-12-25) ----------------------
// FastAPI GET /media/storage/status returns media_storage.py
// StorageConfig.public_status(): mode/primary_provider/dual_folders/
// providers{cloudinary,r2}. load_config() semantics are mirrored from
// the same env names; a provider counts as configured only when its
// Workers credentials are actually usable (Cloudinary: the signature
// route's shape checks; R2: presign config + public base, matching
// backend r2_configured). used_bytes is the backend *_USED_BYTES
// baseline fallback -- Workers has no media_storage_usage counter
// table, so no live total is invented.
const STORAGE_FOLDERS = ['listings', 'stories', 'avatars', 'ads', 'chat', 'resumes'];
function storageEnvText(env: Env, name: string): string {
  const v = envRecord(env)[name];
  return typeof v === 'string' ? v.trim() : '';
}
function storageEnvBytes(env: Env, names: string[]): number {
  // Backend _env_int: first non-empty value, max(0, int(float(raw))),
  // malformed degrades to 0 (unset), never a crash.
  for (const name of names) {
    const raw = storageEnvText(env, name);
    if (!raw) continue;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
  }
  return 0;
}
function storageParity(env: Env, r2Configured: boolean): Record<string, unknown> {
  const cloudName = storageEnvText(env, 'CLOUDINARY_CLOUD_NAME');
  const cloudKey = storageEnvText(env, 'CLOUDINARY_API_KEY');
  const cloudSecret = storageEnvText(env, 'CLOUDINARY_API_SECRET');
  const cloudinaryConfigured =
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(cloudName) &&
    /^[A-Za-z0-9]{1,64}$/.test(cloudKey) &&
    cloudSecret.length >= 8 && cloudSecret.length <= 256 &&
    !/[\s\u0000-\u001f\u007f]/.test(cloudSecret);
  const configured: Record<string, boolean> = {
    cloudinary: cloudinaryConfigured, r2: r2Configured };
  const configuredList = ['cloudinary', 'r2'].filter((p) => configured[p]);
  let mode = storageEnvText(env, 'MEDIA_STORAGE_MODE').toLowerCase();
  if (mode !== 'dual' && mode !== 'cloudinary' && mode !== 'r2') {
    mode = configuredList.length === 2 ? 'dual'
      : (configuredList[0] ?? 'cloudinary');
  }
  let primary = storageEnvText(env, 'MEDIA_PRIMARY_PROVIDER').toLowerCase();
  if (primary !== 'cloudinary' && primary !== 'r2') primary = 'cloudinary';
  // Honesty gate: MEDIA_* may be preset to r2 in wrangler.toml before
  // the owner plants the R2 S3 presign keys. Until R2 is actually
  // configured the status must not claim it as primary/mode; it
  // flips automatically once the keys land, no redeploy needed.
  if (primary === 'r2' && !configured.r2) {
    primary = configured.cloudinary ? 'cloudinary' : 'r2';
  }
  if ((mode === 'r2' && !configured.r2)
      || (mode === 'dual' && configuredList.length !== 2)) {
    mode = configuredList.length === 2 ? 'dual'
      : (configuredList[0] ?? 'cloudinary');
  }
  const dualRaw = storageEnvText(env, 'MEDIA_DUAL_FOLDERS') ||
    'listings,stories,avatars,ads';
  const dualFolders = [...new Set(dualRaw.split(',').map((f) => f.trim())
    .filter((f) => STORAGE_FOLDERS.includes(f)))].sort();
  const providerInfo = (provider: string, quotaNames: string[],
      usedName: string) => {
    const quota = storageEnvBytes(env, quotaNames);
    const used = storageEnvBytes(env, [usedName]);
    return {
      configured: configured[provider],
      quota_bytes: quota || null,
      used_bytes: used,
      remaining_bytes: quota ? Math.max(0, quota - used) : null,
    };
  };
  return {
    mode,
    primary_provider: primary,
    dual_folders: dualFolders,
    providers: {
      cloudinary: providerInfo('cloudinary',
        ['CLOUDINARY_QUOTA_BYTES', 'MEDIA_CLOUDINARY_QUOTA_BYTES'],
        'CLOUDINARY_USED_BYTES'),
      r2: providerInfo('r2',
        ['R2_QUOTA_BYTES', 'MEDIA_R2_QUOTA_BYTES'], 'R2_USED_BYTES'),
    },
  };
}

async function storageStatus(request: Request, env: Env, url: URL): Promise<Response> {
  // An explicitly named country is validated even for guests: an
  // unsupported/conflicting country is a 400, never silently ignored.
  const explicitGuest = explicitQueryCountry(url);
  if ('error' in explicitGuest) return explicitGuest.error;
  const config = r2PresignConfig(envRecord(env));
  const publicBaseConfigured = publicBaseUrl(envRecord(env)) !== null;
  const body: Record<string, unknown> = {
    configured: config.ok && mediaBinding(env, ['head', 'delete', 'list']) !== null,
    presign_configured: config.ok,
    binding_configured: mediaBinding(env, ['head', 'delete', 'list']) !== null,
    public_base_configured: publicBaseConfigured,
    provider: 'r2',
    caps: {
      image_max_bytes: MEDIA_CAPS.imageMaxBytes,
      video_max_bytes: MEDIA_CAPS.videoMaxBytes,
      video_max_duration_ms: MEDIA_CAPS.videoMaxDurationMs,
      audio_max_bytes: MEDIA_CAPS.audioMaxBytes,
      audio_max_duration_ms: MEDIA_CAPS.audioMaxDurationMs,
      document_max_bytes: MEDIA_CAPS.documentMaxBytes,
      thumb_max_bytes: MEDIA_CAPS.thumbMaxBytes,
    },
    ...storageParity(env, config.ok && publicBaseConfigured),
  };
  const auth = authShape(await authenticateRequest(request, env));
  if (auth === null || auth.state === 'unverifiable') {
    return errorJson(503, 'provider_not_configured', 'provider_not_configured');
  }
  if (auth.state === 'invalid') {
    return jsonNoStore(authRequiredBody('personal', url.pathname), 401);
  }
  if (auth.state === 'valid') {
    const actor = await requireActor(request, env, 'personal', url.pathname);
    if (!isActor(actor)) return actor.error;
    let country = actor.user.country_code;
    if (explicitGuest.country !== null && explicitGuest.country !== country) {
      if (actor.user.role !== 'admin') {
        return errorJson(409, 'country_switch_required', 'country_switch_required', {
          country: explicitGuest.country, account_country: country,
        });
      }
      country = explicitGuest.country;
    }
    const db = dbFor(env, country);
    if (!db) return dbNotConfigured();
    const usage: unknown = await db.prepare(
      `SELECT COUNT(*) AS objects,
              COALESCE(SUM(size_bytes + COALESCE(thumb_size_bytes, 0)), 0) AS bytes
       FROM media_assets
       WHERE country_code = ? AND status = 'ready' AND deleted_at IS NULL`,
    ).bind(country).first();
    if (!isPlain(usage) || !isInt(usage.objects, 0, 1e12) ||
        !isInt(usage.bytes, 0, Number.MAX_SAFE_INTEGER)) return internalError();
    body.country_code = country;
    body.usage = { ready_objects: usage.objects, ready_bytes: usage.bytes };
  }
  return jsonNoStore(body);
}

// --- Admin cleanup (one explicit country per run) ----------------------------------
async function requireAdminCountry(
  request: Request, env: Env, url: URL, body: Record<string, unknown> | null,
): Promise<{ actor: Actor; country: string; db: D1Database } | { error: Response }> {
  const actor = await requireActor(request, env, 'personal', url.pathname);
  if (!isActor(actor)) return actor;
  if (actor.adminMfaBlocked) {
    return { error: errorJson(403, 'admin_mfa_required', 'admin_mfa_required') };
  }
  if (actor.user.role !== 'admin') {
    return { error: errorJson(403, 'admin_required', 'admin_required') };
  }
  const explicit = explicitQueryCountry(url);
  if ('error' in explicit) return explicit;
  const named = body === null ? { country: null } : bodyCountry(body);
  if ('error' in named) return named;
  if (explicit.country !== null && named.country !== null &&
      explicit.country !== named.country) {
    return { error: errorJson(400, 'country_conflict', 'country_conflict',
      { countries: [explicit.country, named.country] }) };
  }
  // Ops is an own-country panel: no named country means the admin's
  // OWN country (never all countries, never a hard failure). An
  // explicitly named country is the admin cross-country path.
  const country = explicit.country ?? named.country ??
    actor.user.country_code;
  const db = dbFor(env, country);
  if (!db) return { error: dbNotConfigured() };
  return { actor, country, db };
}

async function cleanupPlan(env: Env, db: D1Database, country: string, limit: number) {
  const bucket = mediaBinding(env, ['list', 'delete']);
  if (!bucket) return null;
  const prefix = countryMediaPrefix(country);
  const listed: unknown = await bucket.list({ prefix, limit: 1000 });
  if (!isPlain(listed) || !Array.isArray(listed.objects) || listed.objects.length > 1000 ||
      typeof listed.truncated !== 'boolean') throw new Error('unexpected list() result');
  const listedKeys: string[] = [];
  const sizeByKey = new Map<string, number>();
  for (const obj of listed.objects) {
    if (!isPlain(obj) || typeof obj.key !== 'string' ||
        !isInt(obj.size, 0, MEDIA_CAPS.documentMaxBytes) ||
        !obj.key.startsWith(prefix) || !parseMediaKey(obj.key, country) ||
        sizeByKey.has(obj.key)) {
      throw new Error('unexpected listed object');
    }
    listedKeys.push(obj.key);
    sizeByKey.set(obj.key, obj.size);
  }
  const expiredRaw = allResults(await db.prepare(
    `SELECT ${MEDIA_COLUMNS} FROM media_assets
     WHERE country_code = ? AND status = 'uploading' AND intent_expires_at < ?
     ORDER BY intent_expires_at ASC LIMIT ?`,
  ).bind(country, Date.now(), MEDIA_CAPS.cleanupBatchMax).all(), MEDIA_CAPS.cleanupBatchMax);
  const rows: MediaRow[] = [];
  for (const raw of expiredRaw) {
    const row = validMediaRow(raw);
    if (!row || row.country_code !== country || row.status !== 'uploading' ||
        row.intent_expires_at === null || row.intent_expires_at >= Date.now()) {
      throw new Error('unexpected expired row');
    }
    rows.push(row);
  }
  const expiredRowsAll = [...rows];
  // Live-key check only for listed keys, in bind-safe chunks.
  for (let i = 0; i < listedKeys.length; i += 40) {
    const chunk = listedKeys.slice(i, i + 40);
    const marks = chunk.map(() => '?').join(',');
    const found = allResults(await db.prepare(
      `SELECT ${MEDIA_COLUMNS} FROM media_assets
       WHERE country_code = ? AND status <> 'deleted'
         AND (r2_key IN (${marks}) OR thumb_r2_key IN (${marks}))`,
    ).bind(country, ...chunk, ...chunk).all(), chunk.length * 2);
    for (const raw of found) {
      const row = validMediaRow(raw);
      if (!row || row.country_code !== country || row.status === 'deleted' ||
          !(chunk.includes(row.r2_key) ||
            (row.thumb_r2_key !== null && chunk.includes(row.thumb_r2_key)))) {
        throw new Error('unexpected live row');
      }
      rows.push(row);
    }
  }
  const plan = planCleanup({ country, nowMs: Date.now(), rows, listedKeys, limit });
  if (!isPlain(plan) || !Array.isArray(plan.expired_intent_ids) ||
      !Array.isArray(plan.orphan_keys) ||
      !plan.expired_intent_ids.every((id) => expiredRowsAll.some((r) => r.id === id)) ||
      !plan.orphan_keys.every((k) => typeof k === 'string' && sizeByKey.has(k))) {
    throw new Error('unexpected cleanup plan');
  }
  const expiredRows = expiredRowsAll.filter((r) => plan.expired_intent_ids.includes(r.id));
  return { bucket, plan, expiredRows, sizeByKey, truncated: listed.truncated };
}

async function logCleanup(
  db: D1Database, country: string, actorId: string, action: 'scan' | 'delete',
  dryRun: boolean, expired: number, orphans: number, deletedObjects: number, freed: number,
): Promise<void> {
  expectChanges(await db.prepare(
    `INSERT INTO media_cleanup_log
       (id, country_code, actor_id, action, dry_run, expired_intents, orphan_keys,
        deleted_objects, freed_bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    crypto.randomUUID(), country, actorId, action, dryRun ? 1 : 0,
    expired, orphans, deletedObjects, freed, Date.now(),
  ).run(), 1);
}

async function cleanupScan(request: Request, env: Env, url: URL): Promise<Response> {
  const body = await readOptionalBody(request);
  if (!body) return errorJson(400, 'body_malformed', 'body_malformed');
  const gate = await requireAdminCountry(request, env, url, body);
  if ('error' in gate) return gate.error;
  const result = await cleanupPlan(env, gate.db, gate.country, MEDIA_CAPS.cleanupBatchMax);
  if (!result) return mediaNotConfigured(['MEDIA_binding']);
  await logCleanup(gate.db, gate.country, gate.actor.user.id, 'scan', true,
    result.plan.expired_intent_ids.length, result.plan.orphan_keys.length, 0, 0);
  return jsonNoStore({
    country_code: gate.country, dry_run: true, truncated: result.truncated,
    expired_intent_ids: result.plan.expired_intent_ids,
    orphan_keys: result.plan.orphan_keys,
    // Panel shape (OpsPanels MediaCleanupPanel): selectable orphan
    // rows with sizes; public_id IS the R2 key the delete selection
    // is intersected against the recomputed plan.
    scanned: result.sizeByKey.size,
    orphans_count: result.plan.orphan_keys.length,
    orphans: result.plan.orphan_keys.map((key: string) => {
      const parsed = parseMediaKey(key, gate.country);
      const ext = parsed ? parsed.ext : '';
      return {
        public_id: key,
        resource_type: ['mp4', 'webm', 'mov'].includes(ext)
          ? 'video' : ['jpg', 'png', 'webp'].includes(ext)
            ? 'image' : 'raw',
        bytes: result.sizeByKey.get(key) ?? 0,
      };
    }),
  });
}

async function cleanupDelete(request: Request, env: Env, url: URL): Promise<Response> {
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_malformed', 'body_malformed');
  const gate = await requireAdminCountry(request, env, url, body);
  if ('error' in gate) return gate.error;
  const result = await cleanupPlan(env, gate.db, gate.country, MEDIA_CAPS.cleanupBatchMax);
  if (!result) return mediaNotConfigured(['MEDIA_binding']);
  const { bucket, plan, expiredRows, sizeByKey } = result;
  const confirmed = body.confirm === true || body.confirm === 'DELETE_MEDIA';
  // Selection (panel checkboxes): when items/orphan_keys are named,
  // ONLY the intersection with the recomputed plan may be deleted —
  // never the whole plan, never expired intents the admin did not
  // select, never a foreign-country key (it cannot be in the plan).
  const rawSelection = body.orphan_keys !== undefined
    ? body.orphan_keys : body.items;
  let selected: string[] | null = null;
  if (rawSelection !== undefined) {
    if (!Array.isArray(rawSelection) || rawSelection.length > 500) {
      return errorJson(400, 'selection_invalid', 'selection_invalid');
    }
    selected = [];
    for (const entry of rawSelection) {
      const key = typeof entry === 'string' ? entry
        : isPlain(entry) && typeof entry.public_id === 'string'
          ? entry.public_id
          : isPlain(entry) && typeof entry.key === 'string'
            ? entry.key : null;
      if (key === null || key.length > 512) {
        return errorJson(400, 'selection_invalid', 'selection_invalid');
      }
      if (!selected.includes(key)) selected.push(key);
    }
  }
  if (!confirmed) {
    // No confirm flag = dry run. Deleting bytes is never the default.
    await logCleanup(gate.db, gate.country, gate.actor.user.id, 'delete', true,
      plan.expired_intent_ids.length, plan.orphan_keys.length, 0, 0);
    return jsonNoStore({
      country_code: gate.country, dry_run: true,
      expired_intent_ids: plan.expired_intent_ids, orphan_keys: plan.orphan_keys,
    });
  }
  const planOrphans = new Set<string>(plan.orphan_keys);
  const chosenOrphans = selected === null
    ? plan.orphan_keys
    : selected.filter((k) => planOrphans.has(k));
  const chosenExpired = selected === null ? expiredRows : [];
  const keys = new Set<string>(chosenOrphans);
  let freed = chosenOrphans.reduce(
    (sum, k) => sum + (sizeByKey.get(k) ?? 0), 0);
  for (const row of chosenExpired) {
    keys.add(row.r2_key);
    if (row.thumb_r2_key) keys.add(row.thumb_r2_key);
    freed += freedBytes(row);
  }
  const keyList = [...keys];
  if (keyList.length) await bucket.delete(keyList);
  for (const row of chosenExpired) {
    expectChanges(await gate.db.prepare(
      "UPDATE media_assets SET status = 'failed' WHERE id = ? AND country_code = ? AND status = 'uploading'",
    ).bind(row.id, gate.country).run(), 1);
  }
  await logCleanup(gate.db, gate.country, gate.actor.user.id, 'delete', false,
    chosenExpired.length, chosenOrphans.length, keyList.length, freed);
  return jsonNoStore({
    country_code: gate.country, dry_run: false,
    expired_intents: chosenExpired.length,
    orphan_keys: chosenOrphans.length,
    deleted: keyList.length,
    deleted_objects: keyList.length, freed_bytes: freed,
    ...(selected === null ? {} : {
      selected: selected.length,
      skipped_not_in_plan: selected.length - chosenOrphans.length,
    }),
  });
}

async function cleanupLog(request: Request, env: Env, url: URL): Promise<Response> {
  const gate = await requireAdminCountry(request, env, url, null);
  if ('error' in gate) return gate.error;
  const rawLimit = singleParam(url, 'limit');
  if (rawLimit === 'duplicate' ||
      (rawLimit !== null && !/^\d{1,10}$/.test(rawLimit))) {
    return errorJson(400, 'limit_invalid', 'limit_invalid');
  }
  const parsed = rawLimit === null ? 50 : Number(rawLimit);
  if (parsed < 1) return errorJson(400, 'limit_invalid', 'limit_invalid');
  const limit = Math.min(parsed, 200);
  // Backend admin_media_cleanup_log pagination: offset defaults 0 and
  // clamps to 100000; malformed/duplicate offset is a strict 400 here,
  // matching the existing limit handling.
  const rawOffset = singleParam(url, 'offset');
  if (rawOffset === 'duplicate' ||
      (rawOffset !== null && !/^\d{1,10}$/.test(rawOffset))) {
    return errorJson(400, 'offset_invalid', 'offset_invalid');
  }
  const offset = Math.min(rawOffset === null ? 0 : Number(rawOffset), 100000);
  const rows = allResults(await gate.db.prepare(
    `SELECT id, country_code, actor_id, action, dry_run, expired_intents, orphan_keys,
            deleted_objects, freed_bytes, created_at
     FROM media_cleanup_log WHERE country_code = ?
     ORDER BY created_at DESC LIMIT ? OFFSET ?`,
  ).bind(gate.country, limit, offset).all(), limit);
  const items = rows.map((r) => {
    if (typeof r.id !== 'string' || !ID_RE.test(r.id) ||
        r.country_code !== gate.country ||
        typeof r.actor_id !== 'string' || !ID_RE.test(r.actor_id) ||
        (r.action !== 'scan' && r.action !== 'delete') ||
        (r.dry_run !== 0 && r.dry_run !== 1) ||
        !isInt(r.expired_intents, 0, 1e9) || !isInt(r.orphan_keys, 0, 1e9) ||
        !isInt(r.deleted_objects, 0, 1e9) ||
        !isInt(r.freed_bytes, 0, Number.MAX_SAFE_INTEGER) || !isTs(r.created_at)) {
      throw new Error('unexpected cleanup log row');
    }
    return {
      id: r.id, country_code: r.country_code, actor_id: r.actor_id, action: r.action,
      dry_run: r.dry_run, expired_intents: r.expired_intents, orphan_keys: r.orphan_keys,
      deleted_objects: r.deleted_objects, freed_bytes: r.freed_bytes,
      created_at: r.created_at,
    };
  });
  // Country-scoped total (per-country D1 behind the admin country
  // gate); backend counted its single global collection.
  const totalRow: unknown = await gate.db.prepare(
    'SELECT COUNT(*) AS total FROM media_cleanup_log WHERE country_code = ?',
  ).bind(gate.country).first();
  if (!isPlain(totalRow) || !isInt(totalRow.total, 0, 1e12)) {
    throw new Error('unexpected cleanup log total');
  }
  const total = totalRow.total;
  return jsonNoStore({
    country_code: gate.country, items,
    count: items.length, total, limit, offset,
    has_more: offset + items.length < total,
  });
}

// --- OG image redirect ---------------------------------------------------------------
async function ogListing(request: Request, env: Env, url: URL, listingId: string): Promise<Response> {
  const resolved = resolvePublicCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const db = dbFor(env, resolved.country);
  if (!db) return dbNotConfigured();
  const row: unknown = await db.prepare(
    `SELECT m.r2_key, m.thumb_r2_key FROM media_assets m
     JOIN listings l ON l.id = m.listing_id AND l.country_code = m.country_code
     WHERE m.listing_id = ? AND m.country_code = ? AND m.kind = 'image'
       AND m.status = 'ready' AND m.deleted_at IS NULL
       AND l.status = 'active' AND l.deleted_at IS NULL
     ORDER BY m.sort_order ASC, m.created_at ASC LIMIT 1`,
  ).bind(listingId, resolved.country).first();
  if (row !== null && row !== undefined && !isPlain(row)) return internalError();
  let target: string | null = null;
  if (isPlain(row)) {
    const mainKey = parseMediaKey(row.r2_key, resolved.country);
    const thumbKey = row.thumb_r2_key === null
      ? null : parseMediaKey(row.thumb_r2_key, resolved.country);
    if (mainKey && mainKey.role === 'main' &&
        (row.thumb_r2_key === null || (thumbKey && thumbKey.role === 'thumb'))) {
      target = mediaPublicUrl(envRecord(env),
        (row.thumb_r2_key as string | null) ?? (row.r2_key as string));
    }
  }
  if (!target) return errorJson(404, 'og_not_found', 'og_not_found');
  return new Response(null, {
    status: 302,
    headers: {
      location: target,
      'cache-control': 'public, max-age=300, s-maxage=300, stale-while-revalidate=600, stale-if-error=3600',
      'x-country-code': resolved.country,
    },
  });
}

// --- Dispatcher ------------------------------------------------------------------------
export async function handleMediaRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const method = request.method.toUpperCase();
  try {
    if (pathname === '/api/media/upload/intent') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return await createIntent(request, env, pathname);
    }
    if (pathname === '/api/media/upload/complete') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return await completeUpload(request, env);
    }
    if (pathname === '/api/media/storage/status') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return await storageStatus(request, env, url);
    }
    if (pathname === '/api/admin/media-cleanup/scan') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return await cleanupScan(request, env, url);
    }
    if (pathname === '/api/admin/media-cleanup/delete') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return await cleanupDelete(request, env, url);
    }
    if (pathname === '/api/admin/media-cleanup/log') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return await cleanupLog(request, env, url);
    }
    const og = /^\/api\/og\/listing\/([^/]+)\/?$/.exec(pathname);
    if (og) {
      if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD']);
      const id = validPathId(og[1] ?? '');
      if (!id) return errorJson(400, 'listing_id_invalid', 'listing_id_invalid');
      return await ogListing(request, env, url, id);
    }
    const media = /^\/api\/media\/([^/]+)\/?$/.exec(pathname);
    if (media) {
      const rawId = safeDecode(media[1] ?? '');
      if (rawId === 'upload' || rawId === 'storage') return null;
      const id = rawId !== null && ID_RE.test(rawId) ? rawId : null;
      if (!id) return errorJson(400, 'media_id_invalid', 'media_id_invalid');
      if (method === 'GET') return await readMedia(request, env, url, id);
      if (method === 'DELETE') return await deleteMedia(request, env, url, id);
      return methodNotAllowed(['GET', 'DELETE']);
    }
    return null;
  } catch {
    return internalError();
  }
}
