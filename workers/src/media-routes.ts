// Phase 3 media routes (R2 presigned direct upload).
//
// Owned here: POST /api/media/upload/intent, POST /api/media/upload/complete,
// POST /api/media/upload (legacy alias: JSON intent; multipart is refused
// with a pointer to the presigned flow — bytes never transit the Worker),
// GET /api/media/storage/status, GET|DELETE /api/media/{id},
// GET /api/cloudinary/signature (transitional, folder forced into the
// account-country prefix), admin media-cleanup scan/delete/log (one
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
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { authenticateRequest } from './auth-routes.ts';
import {
  authRequiredBody,
  dbForCountry,
  isSupportedCountry,
  parseCountryCode,
  resolveCountry,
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
  validateUploadIntent,
  verifyLandedObject,
  type MediaRowLike,
} from './media.mjs';

interface UserRow {
  id: string; country_code: string; role: string; status: string;
  deleted_at: number | null;
}
interface Actor { user: UserRow; db: D1Database }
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

const dbNotConfigured = (): Response => errorJson(503, 'db_not_configured', 'db_not_configured');
const mediaNotConfigured = (missing: string[]): Response =>
  errorJson(503, 'media_not_configured', 'media_not_configured', { missing });
const mediaNotFound = (): Response => errorJson(404, 'media_not_found', 'media_not_found');

function mediaBinding(env: Env): R2Bucket | null {
  const binding = (env as { MEDIA?: R2Bucket }).MEDIA;
  return binding && typeof binding.head === 'function' ? binding : null;
}
function envRecord(env: Env): Record<string, unknown> {
  return env as unknown as Record<string, unknown>;
}
function present(v: string | undefined): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

async function readBody(request: Request, maxBytes = 65536): Promise<Record<string, unknown> | null> {
  const rawLength = request.headers.get('content-length');
  if (rawLength !== null) {
    if (!/^\d+$/.test(rawLength.trim())) return null; // malformed length: fail closed
    if (Number(rawLength) > maxBytes) return null;
  }
  try {
    const text = await request.text();
    if (text.length > maxBytes) return null;
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>) : null;
  } catch { return null; }
}

async function requireActor(
  request: Request, env: Env, action: string, pathname: string,
): Promise<Actor | { error: Response }> {
  const auth = await authenticateRequest(request, env);
  if (auth.state === 'none' || auth.state === 'invalid') {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (auth.state === 'unverifiable') return { error: errorJson(503, 'provider_not_configured', 'provider_not_configured') };
  const claimsCountry = parseCountryCode(auth.claims.country);
  const db = claimsCountry !== null && isSupportedCountry(claimsCountry)
    ? dbForCountry(env, claimsCountry) : env.DB;
  if (!db) return { error: dbNotConfigured() };
  const user = await db.prepare(
    'SELECT id, country_code, role, status, deleted_at FROM users WHERE id = ?',
  ).bind(auth.claims.sub).first<UserRow>();
  if (!user || user.deleted_at !== null) {
    return { error: jsonNoStore(authRequiredBody(action, pathname), 401) };
  }
  if (user.status !== 'active') return { error: errorJson(403, 'account_not_active', 'account_not_active') };
  if (!isSupportedCountry(user.country_code)) {
    return { error: errorJson(403, 'account_country_unsupported', 'account_country_unsupported') };
  }
  return { user, db: dbForCountry(env, user.country_code) ?? db };
}
const isActor = (v: Actor | { error: Response }): v is Actor => !('error' in v);

/** A client country may echo the account country, never move the action. */
function countrySwitchError(actor: Actor, raw: unknown): Response | null {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const cc = String(raw).trim().toUpperCase();
  if (!isSupportedCountry(cc)) return errorJson(400, 'country_unsupported', 'country_unsupported', { country: cc });
  if (cc !== actor.user.country_code) {
    return errorJson(409, 'country_switch_required', 'country_switch_required', {
      country: cc, account_country: actor.user.country_code,
    });
  }
  return null;
}

/** Explicit country from query (country|country_code|cc); conflict = 400. */
function explicitQueryCountry(url: URL): { country: string | null } | { error: Response } {
  const values: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    for (const value of url.searchParams.getAll(name)) {
      if (value.trim() !== '') values.push(value.trim().toUpperCase());
    }
  }
  const distinct = [...new Set(values)];
  if (distinct.length > 1) {
    return { error: errorJson(400, 'country_conflict', 'country_conflict', { countries: distinct }) };
  }
  const country = distinct[0] ?? null;
  if (country !== null && !isSupportedCountry(country)) {
    return { error: errorJson(400, 'country_unsupported', 'country_unsupported', { country }) };
  }
  return { country };
}

function resolvePublicCountry(request: Request, url: URL, env: Env): { country: string } | { error: Response } {
  const explicit = explicitQueryCountry(url);
  if ('error' in explicit) return explicit;
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  const resolved = resolveCountry({
    explicit: explicit.country ?? undefined,
    detected: typeof cf?.country === 'string' ? cf.country : undefined,
    fallback: env.DEFAULT_COUNTRY ?? 'EG',
  });
  if (resolved.country === null) {
    return { error: errorJson(400, 'country_unsupported', 'country_unsupported', { country: explicit.country }) };
  }
  return { country: resolved.country };
}

async function loadMedia(db: D1Database, id: string): Promise<MediaRow | null> {
  return db.prepare(`SELECT ${MEDIA_COLUMNS} FROM media_assets WHERE id = ?`)
    .bind(id).first<MediaRow>();
}

function safeDecode(segment: string): string | null {
  try { return decodeURIComponent(segment); } catch { return null; }
}

// --- Presigned upload intent -------------------------------------------------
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
  for (const field of ['country', 'country_code', 'cc']) {
    const switched = countrySwitchError(actor, body[field]);
    if (switched) return switched;
  }
  const config = r2PresignConfig(envRecord(env));
  if (!config.ok) return mediaNotConfigured(config.missing);
  if (!mediaBinding(env)) return mediaNotConfigured(['MEDIA_binding']);

  const verdict = validateUploadIntent(body, actor.user.country_code);
  if (!verdict.ok) return errorJson(400, verdict.code, verdict.code, { field: verdict.field });
  const intent = verdict.intent;

  if (intent.listing_id !== null) {
    const listing = await actor.db.prepare(
      'SELECT id FROM listings WHERE id = ? AND country_code = ? AND seller_id = ? AND deleted_at IS NULL',
    ).bind(intent.listing_id, actor.user.country_code, actor.user.id).first<{ id: string }>();
    if (!listing) return errorJson(404, 'listing_not_found', 'listing_not_found');
  }

  const now = Date.now();
  const fingerprint = intentFingerprint(intent);
  let row: MediaRow | null = null;
  if (intent.idempotency_key !== null) {
    row = await actor.db.prepare(
      `SELECT ${MEDIA_COLUMNS} FROM media_assets
       WHERE country_code = ? AND owner_id = ? AND idempotency_key = ?`,
    ).bind(actor.user.country_code, actor.user.id, intent.idempotency_key).first<MediaRow>();
    if (row && row.intent_fingerprint !== fingerprint) {
      return errorJson(409, 'idempotency_conflict', 'idempotency_conflict');
    }
    if (row && row.status === 'ready') {
      return jsonNoStore({ media: mediaView(envRecord(env), row), upload: null, thumb_upload: null, replayed: true });
    }
    if (row && (row.status === 'deleted' || row.status === 'failed')) {
      return errorJson(409, 'intent_not_replayable', 'intent_not_replayable', { status: row.status });
    }
  }

  if (!row) {
    const mediaId = crypto.randomUUID();
    const r2Key = mediaObjectKey(intent.country_code, intent.scope, actor.user.id, mediaId, 'main', intent.ext);
    const thumbKey = intent.thumb
      ? mediaObjectKey(intent.country_code, intent.scope, actor.user.id, mediaId, 'thumb', intent.thumb.ext)
      : null;
    await actor.db.prepare(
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
    ).run();
    row = await loadMedia(actor.db, mediaId);
    if (!row) return errorJson(500, 'media_intent_failed', 'media_intent_failed');
  }

  // Refresh the expiry on replay so a slow device is not swept mid-upload.
  await actor.db.prepare(
    "UPDATE media_assets SET intent_expires_at = ? WHERE id = ? AND country_code = ? AND status = 'uploading'",
  ).bind(now + MEDIA_CAPS.intentTtlMs, row.id, row.country_code).run();

  const upload = await presignR2Put(config, row.r2_key, {
    contentType: row.mime_type, contentLength: row.size_bytes, nowMs: now,
  });
  const thumbUpload = row.thumb_r2_key && row.thumb_mime_type && row.thumb_size_bytes
    ? await presignR2Put(config, row.thumb_r2_key, {
        contentType: row.thumb_mime_type, contentLength: row.thumb_size_bytes, nowMs: now,
      })
    : null;
  return jsonNoStore({
    media: mediaView(envRecord(env), row),
    upload,
    thumb_upload: thumbUpload,
    complete_endpoint: '/api/media/upload/complete',
  }, 201);
}

// --- Completion: verify landed objects before ready --------------------------
async function completeUpload(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'publish', '/api/media/upload/complete');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body || typeof body.media_id !== 'string' || !body.media_id) {
    return errorJson(400, 'media_id_invalid', 'media_id_invalid');
  }
  const explicitCountry = typeof body.country === 'string' ? body.country
    : typeof body.country_code === 'string' ? body.country_code : null;
  if (actor.user.role !== 'admin') {
    const switched = countrySwitchError(actor, explicitCountry);
    if (switched) return switched;
  } else if (explicitCountry !== null && !isSupportedCountry(explicitCountry)) {
    return errorJson(400, 'country_unsupported', 'country_unsupported', { country: explicitCountry });
  }
  const db = actor.user.role === 'admin' && explicitCountry !== null
    ? dbForCountry(env, explicitCountry) ?? actor.db : actor.db;
  const row = await loadMedia(db, body.media_id);
  const decision = mediaAccessDecision({
    row, actorId: actor.user.id, actorCountry: actor.user.country_code,
    actorRole: actor.user.role, action: 'complete',
    explicitCountry: actor.user.role === 'admin' ? explicitCountry : actor.user.country_code,
  });
  if (!decision.allow) return errorJson(decision.status, decision.code, decision.code);
  if (!row) return mediaNotFound();
  if (row.status === 'ready') return jsonNoStore({ media: mediaView(envRecord(env), row), replayed: true });
  if (row.status !== 'uploading') {
    return errorJson(409, 'media_not_uploading', 'media_not_uploading', { status: row.status });
  }
  if (row.intent_expires_at !== null && row.intent_expires_at < Date.now()) {
    return errorJson(410, 'intent_expired', 'intent_expired');
  }
  const bucket = mediaBinding(env);
  if (!bucket) return mediaNotConfigured(['MEDIA_binding']);
  if (!parseMediaKey(row.r2_key, row.country_code) ||
      (row.thumb_r2_key && !parseMediaKey(row.thumb_r2_key, row.country_code))) {
    return errorJson(409, 'media_key_invalid', 'media_key_invalid');
  }
  const head = await bucket.head(row.r2_key);
  const main = verifyLandedObject({ size_bytes: row.size_bytes, mime_type: row.mime_type }, head);
  let thumbEtag: string | null = null;
  let thumbVerdict: ReturnType<typeof verifyLandedObject> = { ok: true, size_bytes: 0, etag: null };
  if (main.ok && row.thumb_r2_key && row.thumb_mime_type && row.thumb_size_bytes) {
    thumbVerdict = verifyLandedObject(
      { size_bytes: row.thumb_size_bytes, mime_type: row.thumb_mime_type },
      await bucket.head(row.thumb_r2_key),
    );
    if (thumbVerdict.ok) thumbEtag = thumbVerdict.etag;
  }
  const verdict = !main.ok ? main : thumbVerdict;
  if (!verdict.ok) {
    if (verdict.code === 'upload_not_found') {
      // Retryable: device PUT has not landed (or failed); intent stays open
      // until expiry, then cleanup sweeps it — no orphan row is marked ready.
      return errorJson(409, 'upload_not_found', 'upload_not_found');
    }
    // Landed bytes do not match the signed declaration: remove them so a
    // mismatched object is never served, and close the intent as failed.
    await bucket.delete([row.r2_key, ...(row.thumb_r2_key ? [row.thumb_r2_key] : [])]);
    await db.prepare(
      "UPDATE media_assets SET status = 'failed' WHERE id = ? AND country_code = ? AND status = 'uploading'",
    ).bind(row.id, row.country_code).run();
    return errorJson(422, verdict.code, verdict.code);
  }
  const now = Date.now();
  await db.prepare(
    `UPDATE media_assets SET status = 'ready', etag = ?, thumb_etag = ?, completed_at = ?
     WHERE id = ? AND country_code = ? AND status = 'uploading'`,
  ).bind(main.ok ? main.etag : null, thumbEtag, now, row.id, row.country_code).run();
  const ready = await loadMedia(db, row.id);
  return jsonNoStore({ media: mediaView(envRecord(env), ready ?? { ...row, status: 'ready' }) });
}

// --- Read / delete ------------------------------------------------------------
async function readMedia(request: Request, env: Env, url: URL, id: string): Promise<Response> {
  const auth = await authenticateRequest(request, env);
  if (auth.state === 'valid') {
    const actor = await requireActor(request, env, 'personal', url.pathname);
    if (!isActor(actor)) return actor.error;
    const explicit = explicitQueryCountry(url);
    if ('error' in explicit) return explicit.error;
    const db = actor.user.role === 'admin' && explicit.country !== null
      ? dbForCountry(env, explicit.country) ?? actor.db : actor.db;
    const row = await loadMedia(db, id);
    const decision = mediaAccessDecision({
      row, actorId: actor.user.id, actorCountry: actor.user.country_code,
      actorRole: actor.user.role, action: 'read',
      explicitCountry: actor.user.role === 'admin' ? explicit.country : actor.user.country_code,
    });
    if (!decision.allow || !row) return mediaNotFound();
    return jsonNoStore({ media: mediaView(envRecord(env), row) });
  }
  // Guest: ready listing media only, inside the resolved country.
  const resolved = resolvePublicCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const db = dbForCountry(env, resolved.country) ?? env.DB;
  if (!db) return dbNotConfigured();
  const row = await loadMedia(db, id);
  const decision = mediaAccessDecision({
    row, actorId: null, actorCountry: resolved.country, actorRole: null, action: 'read',
  });
  if (!decision.allow || !row) return mediaNotFound();
  return json(
    { media: mediaView(envRecord(env), row) }, 200,
    { 'cache-control': 'public, max-age=60, stale-while-revalidate=300', 'x-country-code': resolved.country },
  );
}

async function deleteMedia(request: Request, env: Env, url: URL, id: string): Promise<Response> {
  const actor = await requireActor(request, env, 'publish', url.pathname);
  if (!isActor(actor)) return actor.error;
  const explicit = explicitQueryCountry(url);
  if ('error' in explicit) return explicit.error;
  const db = actor.user.role === 'admin' && explicit.country !== null
    ? dbForCountry(env, explicit.country) ?? actor.db : actor.db;
  const row = await loadMedia(db, id);
  const decision = mediaAccessDecision({
    row, actorId: actor.user.id, actorCountry: actor.user.country_code,
    actorRole: actor.user.role, action: 'delete',
    explicitCountry: actor.user.role === 'admin' ? explicit.country : actor.user.country_code,
  });
  if (!decision.allow) return errorJson(decision.status, decision.code, decision.code);
  if (!row) return mediaNotFound();
  if (row.status === 'deleted') {
    return jsonNoStore({ id: row.id, deleted: true, already_deleted: true, freed_bytes: 0 });
  }
  if (!parseMediaKey(row.r2_key, row.country_code) ||
      (row.thumb_r2_key && !parseMediaKey(row.thumb_r2_key, row.country_code))) {
    return errorJson(409, 'media_key_invalid', 'media_key_invalid');
  }
  const bucket = mediaBinding(env);
  if (!bucket) return mediaNotConfigured(['MEDIA_binding']); // bytes remain: do not fake deletion
  await bucket.delete([row.r2_key, ...(row.thumb_r2_key ? [row.thumb_r2_key] : [])]);
  const freed = freedBytes(row);
  await db.prepare(
    "UPDATE media_assets SET status = 'deleted', deleted_at = ? WHERE id = ? AND country_code = ?",
  ).bind(Date.now(), row.id, row.country_code).run();
  return jsonNoStore({ id: row.id, deleted: true, already_deleted: false, freed_bytes: freed });
}

// --- Storage status -----------------------------------------------------------
async function storageStatus(request: Request, env: Env, url: URL): Promise<Response> {
  // An explicitly named country is validated even for guests: an
  // unsupported/conflicting country is a 400, never silently ignored.
  const explicitGuest = explicitQueryCountry(url);
  if ('error' in explicitGuest) return explicitGuest.error;
  const config = r2PresignConfig(envRecord(env));
  const body: Record<string, unknown> = {
    configured: config.ok && mediaBinding(env) !== null,
    presign_configured: config.ok,
    binding_configured: mediaBinding(env) !== null,
    public_base_configured: publicBaseUrl(envRecord(env)) !== null,
    provider: 'r2',
    caps: {
      image_max_bytes: MEDIA_CAPS.imageMaxBytes,
      video_max_bytes: MEDIA_CAPS.videoMaxBytes,
      video_max_duration_ms: MEDIA_CAPS.videoMaxDurationMs,
      thumb_max_bytes: MEDIA_CAPS.thumbMaxBytes,
    },
  };
  const auth = await authenticateRequest(request, env);
  if (auth.state === 'valid') {
    const actor = await requireActor(request, env, 'personal', url.pathname);
    if (!isActor(actor)) return actor.error;
    const explicit = explicitQueryCountry(url);
    if ('error' in explicit) return explicit.error;
    let country = actor.user.country_code;
    if (explicit.country !== null && explicit.country !== country) {
      if (actor.user.role !== 'admin') {
        return errorJson(409, 'country_switch_required', 'country_switch_required', {
          country: explicit.country, account_country: country,
        });
      }
      country = explicit.country;
    }
    const db = dbForCountry(env, country) ?? actor.db;
    const usage = await db.prepare(
      `SELECT COUNT(*) AS objects,
              COALESCE(SUM(size_bytes + COALESCE(thumb_size_bytes, 0)), 0) AS bytes
       FROM media_assets
       WHERE country_code = ? AND status = 'ready' AND deleted_at IS NULL`,
    ).bind(country).first<{ objects: number; bytes: number }>();
    body.country_code = country;
    body.usage = { ready_objects: usage?.objects ?? 0, ready_bytes: usage?.bytes ?? 0 };
  }
  return jsonNoStore(body);
}

// --- Transitional Cloudinary signature (folder forced country-scoped) --------
async function cloudinarySignature(request: Request, env: Env, url: URL): Promise<Response> {
  const actor = await requireActor(request, env, 'publish', url.pathname);
  if (!isActor(actor)) return actor.error;
  if (!present(env.CLOUDINARY_CLOUD_NAME) || !present(env.CLOUDINARY_API_KEY) ||
      !present(env.CLOUDINARY_API_SECRET)) {
    return errorJson(503, 'provider_not_configured', 'provider_not_configured', { provider: 'cloudinary' });
  }
  const scopeRaw = url.searchParams.get('scope') ?? 'listing';
  if (!['listing', 'chat', 'avatar', 'story'].includes(scopeRaw)) {
    return errorJson(400, 'scope_unsupported', 'scope_unsupported');
  }
  const folder = `${actor.user.country_code.toLowerCase()}/media/${scopeRaw}/${actor.user.id}`;
  const suppliedFolder = url.searchParams.get('folder');
  if (suppliedFolder !== null && suppliedFolder !== folder) {
    return errorJson(400, 'folder_country_mismatch', 'folder_country_mismatch');
  }
  const publicId = crypto.randomUUID();
  const timestamp = Math.floor(Date.now() / 1000);
  const toSign = `folder=${folder}&public_id=${publicId}&timestamp=${timestamp}${env.CLOUDINARY_API_SECRET}`;
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(toSign));
  const signature = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return jsonNoStore({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    timestamp, folder, public_id: publicId, signature,
    country_code: actor.user.country_code,
  });
}

// --- Admin cleanup (one explicit country per run) -----------------------------
async function requireAdminCountry(
  request: Request, env: Env, url: URL, bodyCountry: unknown,
): Promise<{ actor: Actor; country: string; db: D1Database } | { error: Response }> {
  const actor = await requireActor(request, env, 'personal', url.pathname);
  if (!isActor(actor)) return actor;
  if (actor.user.role !== 'admin') return { error: errorJson(403, 'admin_required', 'admin_required') };
  const explicit = explicitQueryCountry(url);
  if ('error' in explicit) return explicit;
  const raw = explicit.country ?? (typeof bodyCountry === 'string' ? bodyCountry.trim().toUpperCase() : null);
  if (raw === null || raw === '') {
    return { error: errorJson(400, 'country_required', 'country_required') };
  }
  if (!isSupportedCountry(raw)) {
    return { error: errorJson(400, 'country_unsupported', 'country_unsupported', { country: raw }) };
  }
  const db = dbForCountry(env, raw) ?? actor.db;
  return { actor, country: raw, db };
}

async function cleanupPlan(env: Env, db: D1Database, country: string, limit: number) {
  const bucket = mediaBinding(env);
  if (!bucket) return null;
  const prefix = countryMediaPrefix(country);
  const listed = await bucket.list({ prefix, limit: 1000 });
  const listedKeys = listed.objects.map((o) => o.key);
  const sizeByKey = new Map(listed.objects.map((o) => [o.key, o.size]));
  const expired = await db.prepare(
    `SELECT ${MEDIA_COLUMNS} FROM media_assets
     WHERE country_code = ? AND status = 'uploading' AND intent_expires_at < ?
     ORDER BY intent_expires_at ASC LIMIT ?`,
  ).bind(country, Date.now(), MEDIA_CAPS.cleanupBatchMax).all<MediaRow>();
  const rows: MediaRow[] = [...expired.results];
  // Live-key check only for listed keys, in bind-safe chunks.
  for (let i = 0; i < listedKeys.length; i += 40) {
    const chunk = listedKeys.slice(i, i + 40);
    const marks = chunk.map(() => '?').join(',');
    const found = await db.prepare(
      `SELECT ${MEDIA_COLUMNS} FROM media_assets
       WHERE country_code = ? AND status <> 'deleted'
         AND (r2_key IN (${marks}) OR thumb_r2_key IN (${marks}))`,
    ).bind(country, ...chunk, ...chunk).all<MediaRow>();
    rows.push(...found.results);
  }
  const plan = planCleanup({ country, nowMs: Date.now(), rows, listedKeys, limit });
  const expiredRows = expired.results.filter((r) => plan.expired_intent_ids.includes(r.id));
  return { bucket, plan, expiredRows, sizeByKey, truncated: listed.truncated };
}

async function logCleanup(
  db: D1Database, country: string, actorId: string, action: 'scan' | 'delete',
  dryRun: boolean, expired: number, orphans: number, deletedObjects: number, freed: number,
): Promise<void> {
  await db.prepare(
    `INSERT INTO media_cleanup_log
       (id, country_code, actor_id, action, dry_run, expired_intents, orphan_keys,
        deleted_objects, freed_bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    crypto.randomUUID(), country, actorId, action, dryRun ? 1 : 0,
    expired, orphans, deletedObjects, freed, Date.now(),
  ).run();
}

async function cleanupScan(request: Request, env: Env, url: URL): Promise<Response> {
  const body = request.method === 'POST' ? await readBody(request).catch(() => null) : null;
  const gate = await requireAdminCountry(request, env, url, body?.country ?? body?.country_code);
  if ('error' in gate) return gate.error;
  const result = await cleanupPlan(env, gate.db, gate.country, MEDIA_CAPS.cleanupBatchMax);
  if (!result) return mediaNotConfigured(['MEDIA_binding']);
  await logCleanup(gate.db, gate.country, gate.actor.user.id, 'scan', true,
    result.plan.expired_intent_ids.length, result.plan.orphan_keys.length, 0, 0);
  return jsonNoStore({
    country_code: gate.country, dry_run: true, truncated: result.truncated,
    expired_intent_ids: result.plan.expired_intent_ids,
    orphan_keys: result.plan.orphan_keys,
  });
}

async function cleanupDelete(request: Request, env: Env, url: URL): Promise<Response> {
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_malformed', 'body_malformed');
  const gate = await requireAdminCountry(request, env, url, body.country ?? body.country_code);
  if ('error' in gate) return gate.error;
  const result = await cleanupPlan(env, gate.db, gate.country, MEDIA_CAPS.cleanupBatchMax);
  if (!result) return mediaNotConfigured(['MEDIA_binding']);
  const { bucket, plan, expiredRows, sizeByKey } = result;
  if (body.confirm !== true) {
    // No confirm flag = dry run. Deleting bytes is never the default.
    await logCleanup(gate.db, gate.country, gate.actor.user.id, 'delete', true,
      plan.expired_intent_ids.length, plan.orphan_keys.length, 0, 0);
    return jsonNoStore({
      country_code: gate.country, dry_run: true,
      expired_intent_ids: plan.expired_intent_ids, orphan_keys: plan.orphan_keys,
    });
  }
  const keys = new Set<string>(plan.orphan_keys);
  let freed = plan.orphan_keys.reduce((sum, k) => sum + (sizeByKey.get(k) ?? 0), 0);
  for (const row of expiredRows) {
    if (parseMediaKey(row.r2_key, gate.country)) keys.add(row.r2_key);
    if (row.thumb_r2_key && parseMediaKey(row.thumb_r2_key, gate.country)) keys.add(row.thumb_r2_key);
    freed += freedBytes(row);
  }
  const keyList = [...keys];
  if (keyList.length) await bucket.delete(keyList);
  for (const row of expiredRows) {
    await gate.db.prepare(
      "UPDATE media_assets SET status = 'failed' WHERE id = ? AND country_code = ? AND status = 'uploading'",
    ).bind(row.id, gate.country).run();
  }
  await logCleanup(gate.db, gate.country, gate.actor.user.id, 'delete', false,
    plan.expired_intent_ids.length, plan.orphan_keys.length, keyList.length, freed);
  return jsonNoStore({
    country_code: gate.country, dry_run: false,
    expired_intents: plan.expired_intent_ids.length,
    orphan_keys: plan.orphan_keys.length,
    deleted_objects: keyList.length, freed_bytes: freed,
  });
}

async function cleanupLog(request: Request, env: Env, url: URL): Promise<Response> {
  const gate = await requireAdminCountry(request, env, url, null);
  if ('error' in gate) return gate.error;
  const rawLimit = Number.parseInt(url.searchParams.get('limit') ?? '50', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 200) : 50;
  const rows = await gate.db.prepare(
    `SELECT id, country_code, actor_id, action, dry_run, expired_intents, orphan_keys,
            deleted_objects, freed_bytes, created_at
     FROM media_cleanup_log WHERE country_code = ?
     ORDER BY created_at DESC LIMIT ?`,
  ).bind(gate.country, limit).all<Record<string, unknown>>();
  return jsonNoStore({ country_code: gate.country, items: rows.results });
}

// --- OG image redirect ---------------------------------------------------------
async function ogListing(request: Request, env: Env, url: URL, listingId: string): Promise<Response> {
  const resolved = resolvePublicCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const db = dbForCountry(env, resolved.country) ?? env.DB;
  if (!db) return dbNotConfigured();
  const row = await db.prepare(
    `SELECT m.r2_key, m.thumb_r2_key FROM media_assets m
     JOIN listings l ON l.id = m.listing_id AND l.country_code = m.country_code
     WHERE m.listing_id = ? AND m.country_code = ? AND m.kind = 'image'
       AND m.status = 'ready' AND m.deleted_at IS NULL
       AND l.status = 'active' AND l.deleted_at IS NULL
     ORDER BY m.sort_order ASC, m.created_at ASC LIMIT 1`,
  ).bind(listingId, resolved.country).first<{ r2_key: string; thumb_r2_key: string | null }>();
  const target = row
    ? mediaPublicUrl(envRecord(env), row.thumb_r2_key ?? row.r2_key)
    : null;
  if (!target) return errorJson(404, 'og_not_found', 'og_not_found');
  return new Response(null, {
    status: 302,
    headers: {
      location: target,
      'cache-control': 'public, max-age=300, stale-while-revalidate=600',
      'x-country-code': resolved.country,
    },
  });
}

// --- Dispatcher ----------------------------------------------------------------
export async function handleMediaRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const method = request.method.toUpperCase();

  if (pathname === '/api/media/upload/intent' || pathname === '/api/media/upload') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return createIntent(request, env, pathname);
  }
  if (pathname === '/api/media/upload/complete') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return completeUpload(request, env);
  }
  if (pathname === '/api/media/storage/status') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return storageStatus(request, env, url);
  }
  if (pathname === '/api/cloudinary/signature') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return cloudinarySignature(request, env, url);
  }
  if (pathname === '/api/admin/media-cleanup/scan') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return cleanupScan(request, env, url);
  }
  if (pathname === '/api/admin/media-cleanup/delete') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return cleanupDelete(request, env, url);
  }
  if (pathname === '/api/admin/media-cleanup/log') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return cleanupLog(request, env, url);
  }
  const og = /^\/api\/og\/listing\/([^/]+)\/?$/.exec(pathname);
  if (og) {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD']);
    const id = safeDecode(og[1] ?? '');
    if (!id) return errorJson(400, 'listing_id_invalid', 'listing_id_invalid');
    return ogListing(request, env, url, id);
  }
  const media = /^\/api\/media\/([^/]+)\/?$/.exec(pathname);
  if (media) {
    const id = safeDecode(media[1] ?? '');
    if (!id || id === 'upload' || id === 'storage') return null;
    if (method === 'GET') return readMedia(request, env, url, id);
    if (method === 'DELETE') return deleteMedia(request, env, url, id);
    return methodNotAllowed(['GET', 'DELETE']);
  }
  return null;
}
