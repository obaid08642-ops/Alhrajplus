// Phase 3 media (R2) unit + country-isolation adversarial tests.
// Pure logic only (media.mjs): no Cloudflare APIs, plain node --test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SUPPORTED_COUNTRIES,
  MEDIA_CAPS,
  validateUploadIntent,
  intentFingerprint,
  mediaObjectKey,
  countryMediaPrefix,
  parseMediaKey,
  r2PresignConfig,
  publicBaseUrl,
  mediaPublicUrl,
  presignR2Put,
  verifyLandedObject,
  freedBytes,
  mediaAccessDecision,
  planCleanup,
  mediaView,
} from '../src/media.mjs';

const EG_IMAGE = {
  kind: 'image', scope: 'listing', mime_type: 'image/webp',
  size_bytes: 240_000, width: 1600, height: 1200,
  thumb: { mime_type: 'image/webp', size_bytes: 18_000, width: 400, height: 300 },
};
const ACCOUNT = 'a'.repeat(32);
const GOOD_ENV = {
  R2_ACCOUNT_ID: ACCOUNT, R2_BUCKET: 'alhrajplus-media',
  R2_ACCESS_KEY_ID: 'AKIDEXAMPLE', R2_SECRET_ACCESS_KEY: 'secret-example',
};

test('supported countries pinned to the closed allowlist', () => {
  assert.deepEqual([...SUPPORTED_COUNTRIES], ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG']);
});

test('valid image intent with thumb passes; fingerprint stable', () => {
  const v = validateUploadIntent(EG_IMAGE, 'EG');
  assert.equal(v.ok, true);
  assert.equal(v.intent.country_code, 'EG');
  assert.equal(v.intent.ext, 'webp');
  assert.equal(v.intent.thumb.role, 'thumb');
  assert.equal(intentFingerprint(v.intent), intentFingerprint(validateUploadIntent(EG_IMAGE, 'EG').intent));
  assert.notEqual(intentFingerprint(v.intent),
    intentFingerprint(validateUploadIntent({ ...EG_IMAGE, size_bytes: 1 }, 'EG').intent));
});

test('valid video intent with poster passes', () => {
  const v = validateUploadIntent({
    kind: 'video', mime_type: 'video/mp4', size_bytes: 8_000_000,
    duration_ms: 30_000, width: 720, height: 1280,
    thumb: { mime_type: 'image/jpeg', size_bytes: 40_000, width: 400, height: 711 },
  }, 'SA');
  assert.equal(v.ok, true);
  assert.equal(v.intent.thumb.role, 'poster');
});

test('type/size/duration caps enforced (image, video, thumb)', () => {
  const bad = [
    [{ ...EG_IMAGE, mime_type: 'image/svg+xml' }, 'type_unsupported'],
    [{ ...EG_IMAGE, mime_type: 'image/gif' }, 'type_unsupported'],
    [{ ...EG_IMAGE, mime_type: 'text/html' }, 'type_unsupported'],
    [{ ...EG_IMAGE, kind: 'video', mime_type: 'image/webp', duration_ms: 1000 }, 'type_unsupported'],
    [{ ...EG_IMAGE, size_bytes: MEDIA_CAPS.imageMaxBytes + 1 }, 'image_too_large'],
    [{ kind: 'video', mime_type: 'video/mp4', size_bytes: MEDIA_CAPS.videoMaxBytes + 1, duration_ms: 1000 }, 'video_too_large'],
    [{ kind: 'video', mime_type: 'video/mp4', size_bytes: 1000, duration_ms: 60_001 }, 'video_too_long'],
    [{ kind: 'video', mime_type: 'video/mp4', size_bytes: 1000 }, 'duration_invalid'],
    [{ ...EG_IMAGE, duration_ms: 1000 }, 'duration_not_allowed'],
    [{ ...EG_IMAGE, thumb: { mime_type: 'image/webp', size_bytes: MEDIA_CAPS.thumbMaxBytes + 1 } }, 'thumb_too_large'],
    [{ ...EG_IMAGE, thumb: { mime_type: 'video/mp4', size_bytes: 100 } }, 'thumb_type_unsupported'],
    [{ ...EG_IMAGE, scope: 'avatar', kind: 'video', mime_type: 'video/mp4', duration_ms: 5 }, 'scope_kind_mismatch'],
    [{ ...EG_IMAGE, scope: 'chat', listing_id: 'lst1' }, 'listing_scope_mismatch'],
  ];
  for (const [body, code] of bad) {
    const v = validateUploadIntent(body, 'EG');
    assert.equal(v.ok, false, JSON.stringify(body));
    assert.equal(v.code, code, JSON.stringify(body));
  }
});

test('malformed intents fail closed (types are never coerced)', () => {
  const bad = [
    null, [], 'x', 42, true,
    { ...EG_IMAGE, size_bytes: '240000' },
    { ...EG_IMAGE, size_bytes: 240_000.5 },
    { ...EG_IMAGE, size_bytes: true },
    { ...EG_IMAGE, size_bytes: 0 },
    { ...EG_IMAGE, size_bytes: -5 },
    { ...EG_IMAGE, size_bytes: NaN },
    { ...EG_IMAGE, size_bytes: Infinity },
    { ...EG_IMAGE, width: '1600' },
    { ...EG_IMAGE, width: 0 },
    { ...EG_IMAGE, kind: ['image'] },
    { ...EG_IMAGE, listing_id: '../sa/listing' },
    { ...EG_IMAGE, listing_id: 'a/b' },
    { ...EG_IMAGE, idempotency_key: 'has space' },
    { ...EG_IMAGE, sort_order: -1 },
    { ...EG_IMAGE, thumb: 'yes' },
    { ...EG_IMAGE, thumb: { mime_type: 'image/webp', size_bytes: '18000' } },
  ];
  for (const body of bad) assert.equal(validateUploadIntent(body, 'EG').ok, false, JSON.stringify(body));
  for (const cc of ['XX', 'EGY', '', null, 12, 'e g', '../EG']) {
    assert.equal(validateUploadIntent(EG_IMAGE, cc).ok, false, String(cc));
    assert.equal(validateUploadIntent(EG_IMAGE, cc).code, 'country_unsupported');
  }
});

test('keys are country-scoped and round-trip through parseMediaKey', () => {
  const key = mediaObjectKey('EG', 'listing', 'user1', 'media-1', 'main', 'webp');
  assert.equal(key, 'eg/media/listing/user1/media-1-main.webp');
  assert.deepEqual(parseMediaKey(key, 'EG'), {
    country_code: 'EG', scope: 'listing', owner_id: 'user1',
    media_id: 'media-1', role: 'main', ext: 'webp',
  });
  assert.equal(countryMediaPrefix('SA'), 'sa/media/');
  assert.throws(() => mediaObjectKey('XX', 'listing', 'u', 'm', 'main', 'webp'));
  assert.throws(() => mediaObjectKey('EG', 'listing', '../sa', 'm', 'main', 'webp'));
  assert.throws(() => mediaObjectKey('EG', 'listing', 'u', 'a/b', 'main', 'webp'));
  assert.throws(() => mediaObjectKey('EG', 'evil', 'u', 'm', 'main', 'webp'));
});

test('adversarial keys rejected: foreign country, traversal, encoding, case', () => {
  const egKey = 'eg/media/listing/user1/media-1-main.webp';
  assert.equal(parseMediaKey(egKey, 'SA'), null); // EG key in an SA action
  assert.equal(parseMediaKey('sa/media/listing/user1/media-1-main.webp', 'EG'), null);
  const bad = [
    'EG/media/listing/user1/media-1-main.webp', // uppercase prefix
    'eg/media/listing/user1/../sa/media-1-main.webp',
    'eg/media/listing/user1/%2e%2e%2fsa-main.webp',
    'eg%2fmedia/listing/user1/media-1-main.webp',
    'eg//media/listing/user1/media-1-main.webp',
    'eg/media/listing/user1/media-1-main.webp/extra',
    'eg/media/listing/user1/media-1-main',
    'eg/media/evil/user1/media-1-main.webp',
    'xx/media/listing/user1/media-1-main.webp',
    'eg/media/listing/user 1/media-1-main.webp',
    'eg\\media\\listing\\user1\\media-1-main.webp',
    '/eg/media/listing/user1/media-1-main.webp',
    '', null, 42, {},
  ];
  for (const key of bad) assert.equal(parseMediaKey(key), null, JSON.stringify(key));
});

test('r2 config: honest missing list, hostname spoof rejected', () => {
  assert.deepEqual(r2PresignConfig({}).missing,
    ['R2_ACCOUNT_ID', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']);
  const good = r2PresignConfig(GOOD_ENV);
  assert.equal(good.ok, true);
  assert.equal(good.endpoint, `https://${ACCOUNT}.r2.cloudflarestorage.com`);
  assert.equal(r2PresignConfig({ ...GOOD_ENV, R2_ENDPOINT_URL: good.endpoint }).ok, true);
  const spoofs = [
    `https://${ACCOUNT}.r2.cloudflarestorage.com.attacker.example`,
    `https://attacker.example@${ACCOUNT}.r2.cloudflarestorage.com`,
    `https://${ACCOUNT}.r2.cloudflarestorage.com:8443`,
    `https://${ACCOUNT}.r2.cloudflarestorage.com/bucket`,
    `http://${ACCOUNT}.r2.cloudflarestorage.com`,
    `https://${'b'.repeat(32)}.r2.cloudflarestorage.com`, // other account
    'not a url',
  ];
  for (const endpoint of spoofs) {
    assert.equal(r2PresignConfig({ ...GOOD_ENV, R2_ENDPOINT_URL: endpoint }).ok, false, endpoint);
  }
  assert.equal(r2PresignConfig({ ...GOOD_ENV, R2_ACCOUNT_ID: 'xyz' }).ok, false);
  assert.equal(r2PresignConfig({ ...GOOD_ENV, R2_BUCKET: 'Bad_Bucket' }).ok, false);
});

test('public base URL guards: no fabrication, no spoofed/private hosts', () => {
  assert.equal(publicBaseUrl({}), null);
  assert.equal(publicBaseUrl({ R2_PUBLIC_BASE_URL: 'https://media.example.com' }), 'https://media.example.com');
  assert.equal(publicBaseUrl({ R2_PUBLIC_BASE_URL: 'https://pub-abc.r2.dev/' }), 'https://pub-abc.r2.dev');
  const bad = [
    'http://media.example.com',
    'https://user:pass@media.example.com',
    `https://${ACCOUNT}.r2.cloudflarestorage.com`,
    'https://127.0.0.1',
    'https://media_example.com',
    'https://media.example.com/?x=1',
    'javascript:alert(1)',
  ];
  for (const url of bad) assert.equal(publicBaseUrl({ R2_PUBLIC_BASE_URL: url }), null, url);
  const key = 'eg/media/listing/user1/media-1-main.webp';
  assert.equal(mediaPublicUrl({}, key), null);
  assert.equal(mediaPublicUrl({ R2_PUBLIC_BASE_URL: 'https://media.example.com' }, key),
    `https://media.example.com/${key}`);
  assert.equal(mediaPublicUrl({ R2_PUBLIC_BASE_URL: 'https://media.example.com' }, 'evil/key'), null);
});

test('presigned PUT binds key, type, length, expiry; refuses foreign keys', async () => {
  const config = r2PresignConfig(GOOD_ENV);
  const key = mediaObjectKey('EG', 'listing', 'user1', 'media-1', 'main', 'webp');
  const signed = await presignR2Put(config, key, {
    contentType: 'image/webp', contentLength: 240_000, nowMs: Date.UTC(2026, 11, 21, 12, 0, 0),
  });
  const url = new URL(signed.url);
  assert.equal(url.origin, `https://${ACCOUNT}.r2.cloudflarestorage.com`);
  assert.equal(url.pathname, `/alhrajplus-media/${key}`);
  assert.equal(url.searchParams.get('X-Amz-Expires'), '900');
  assert.equal(url.searchParams.get('X-Amz-SignedHeaders'), 'content-length;content-type;host');
  assert.match(url.searchParams.get('X-Amz-Signature'), /^[a-f0-9]{64}$/);
  assert.deepEqual(signed.headers, { 'content-type': 'image/webp', 'content-length': '240000' });
  assert.ok(!signed.url.includes(GOOD_ENV.R2_SECRET_ACCESS_KEY));
  // Deterministic for fixed time; different size => different signature.
  const again = await presignR2Put(config, key, {
    contentType: 'image/webp', contentLength: 240_000, nowMs: Date.UTC(2026, 11, 21, 12, 0, 0),
  });
  assert.equal(again.url, signed.url);
  const other = await presignR2Put(config, key, {
    contentType: 'image/webp', contentLength: 240_001, nowMs: Date.UTC(2026, 11, 21, 12, 0, 0),
  });
  assert.notEqual(other.url, signed.url);
  await assert.rejects(() => presignR2Put(config, 'sa/../../etc/passwd',
    { contentType: 'image/webp', contentLength: 1 }));
  await assert.rejects(() => presignR2Put({ ok: false, missing: [] }, key,
    { contentType: 'image/webp', contentLength: 1 }));
});

test('completion verification: missing vs size vs type mismatch', () => {
  const declared = { size_bytes: 100, mime_type: 'image/webp' };
  assert.deepEqual(verifyLandedObject(declared, null), { ok: false, code: 'upload_not_found' });
  assert.equal(verifyLandedObject(declared,
    { size: 99, httpMetadata: { contentType: 'image/webp' } }).code, 'size_mismatch');
  assert.equal(verifyLandedObject(declared,
    { size: 100, httpMetadata: { contentType: 'text/html' } }).code, 'type_mismatch');
  assert.equal(verifyLandedObject(declared, { size: 100 }).code, 'type_mismatch');
  assert.deepEqual(verifyLandedObject(declared,
    { size: 100, etag: 'abc', httpMetadata: { contentType: 'image/webp' } }),
    { ok: true, size_bytes: 100, etag: 'abc' });
});

const EG_ROW = {
  id: 'media-1', country_code: 'EG', owner_id: 'user1', listing_id: 'lst1',
  kind: 'image', scope: 'listing', r2_key: 'eg/media/listing/user1/media-1-main.webp',
  thumb_r2_key: 'eg/media/listing/user1/media-1-thumb.webp',
  mime_type: 'image/webp', size_bytes: 240_000, thumb_size_bytes: 18_000,
  width: 1600, height: 1200, duration_ms: null, sort_order: 0,
  status: 'ready', created_at: 1, deleted_at: null, intent_expires_at: null,
};

test('ownership + country isolation decisions (EG row, SA actor)', () => {
  const decide = (over) => mediaAccessDecision({
    row: EG_ROW, actorId: 'user1', actorCountry: 'EG', actorRole: 'user',
    action: 'delete', ...over,
  });
  assert.deepEqual(decide({}), { allow: true, as: 'owner' });
  // Same user id, Saudi account country: indistinguishable 404, never 403 leak.
  assert.deepEqual(decide({ actorCountry: 'SA' }),
    { allow: false, status: 404, code: 'media_not_found' });
  assert.deepEqual(decide({ actorId: 'other' }),
    { allow: false, status: 403, code: 'media_not_owned' });
  // Public read: ready listing media inside its own country only.
  assert.equal(decide({ actorId: null, action: 'read' }).allow, true);
  assert.equal(decide({ actorId: null, actorCountry: 'SA', action: 'read' }).allow, false);
  assert.equal(decide({ actorId: null, action: 'read', row: { ...EG_ROW, status: 'uploading' } }).allow, false);
  assert.equal(decide({ actorId: null, action: 'read', row: { ...EG_ROW, scope: 'chat' } }).allow, false);
  // Admin must explicitly name the row country.
  assert.equal(decide({ actorId: 'admin1', actorCountry: 'SA', actorRole: 'admin' }).allow, false);
  assert.equal(decide({ actorId: 'admin1', actorCountry: 'SA', actorRole: 'admin', explicitCountry: 'SA' }).allow, false);
  assert.deepEqual(decide({ actorId: 'admin1', actorCountry: 'SA', actorRole: 'admin', explicitCountry: 'EG' }),
    { allow: true, as: 'admin' });
  assert.equal(decide({ row: null }).status, 404);
});

test('delete frees main + thumb bytes, malformed sizes never negative', () => {
  assert.equal(freedBytes(EG_ROW), 258_000);
  assert.equal(freedBytes({ size_bytes: 100, thumb_size_bytes: null }), 100);
  assert.equal(freedBytes({ size_bytes: '100', thumb_size_bytes: -5 }), 0);
  assert.equal(freedBytes(null), 0);
});

test('cleanup plan touches one country only (adversarial seed EG+SA)', () => {
  const now = 1_000_000;
  const rows = [
    { id: 'eg-expired', country_code: 'EG', status: 'uploading', intent_expires_at: now - 1,
      r2_key: 'eg/media/listing/u1/eg-expired-main.webp', thumb_r2_key: null },
    { id: 'eg-live', country_code: 'EG', status: 'ready', intent_expires_at: null,
      r2_key: 'eg/media/listing/u1/eg-live-main.webp',
      thumb_r2_key: 'eg/media/listing/u1/eg-live-thumb.webp' },
    { id: 'sa-expired', country_code: 'SA', status: 'uploading', intent_expires_at: now - 1,
      r2_key: 'sa/media/listing/u2/sa-expired-main.webp', thumb_r2_key: null },
  ];
  const listed = [
    'eg/media/listing/u1/eg-live-main.webp',
    'eg/media/listing/u1/eg-live-thumb.webp',
    'eg/media/listing/u1/eg-orphan-main.webp',
    'sa/media/listing/u2/sa-orphan-main.webp', // foreign: never planned
    'eg/media/listing/u1/../../sa-main.webp', // malformed: never planned
    'eg/browse/snapshot.json', // other surface: never planned
  ];
  const plan = planCleanup({ country: 'EG', nowMs: now, rows, listedKeys: listed });
  assert.deepEqual(plan.expired_intent_ids, ['eg-expired']);
  assert.deepEqual(plan.orphan_keys, ['eg/media/listing/u1/eg-orphan-main.webp']);
  assert.equal(plan.prefix, 'eg/media/');
  assert.throws(() => planCleanup({ country: 'XX', nowMs: now, rows, listedKeys: listed }));
});

test('media view exposes urls only when ready and public base configured', () => {
  const env = { R2_PUBLIC_BASE_URL: 'https://media.example.com' };
  const view = mediaView(env, EG_ROW);
  assert.equal(view.url, 'https://media.example.com/eg/media/listing/user1/media-1-main.webp');
  assert.equal(view.thumb_url, 'https://media.example.com/eg/media/listing/user1/media-1-thumb.webp');
  assert.equal('owner_id' in view, false);
  assert.equal(mediaView(env, { ...EG_ROW, status: 'uploading' }).url, null);
  assert.equal(mediaView({}, EG_ROW).url, null);
});
