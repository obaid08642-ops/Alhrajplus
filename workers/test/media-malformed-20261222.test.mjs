import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateUploadIntent, intentFingerprint, mediaObjectKey, parseMediaKey,
  r2PresignConfig, publicBaseUrl, mediaPublicUrl, presignR2Put,
  verifyLandedObject, freedBytes, mediaAccessDecision, planCleanup, mediaView,
} from '../src/media.mjs';

const good = { kind: 'image', scope: 'listing', mime_type: 'image/jpeg', size_bytes: 100 };
const env = { R2_ACCOUNT_ID: 'a'.repeat(32), R2_BUCKET: 'my-bucket', R2_ACCESS_KEY_ID: 'AK', R2_SECRET_ACCESS_KEY: 'secret' };
const key = 'eg/media/listing/o1/m1-main.jpg';

test('intent: prototype mime and malformed scope rejected, getters safe', () => {
  for (const mime_type of ['constructor', '__proto__']) {
    assert.equal(validateUploadIntent({ ...good, mime_type }, 'EG').ok, false);
    assert.equal(validateUploadIntent({ ...good, thumb: { mime_type, size_bytes: 10 } }, 'EG').ok, false);
  }
  for (const scope of [null, 123, {}, ['chat']]) {
    assert.equal(validateUploadIntent({ ...good, scope }, 'EG').ok, false);
  }
  const evil = { ...good };
  Object.defineProperty(evil, 'kind', { enumerable: true, get() { throw new Error('x'); } });
  assert.equal(validateUploadIntent(evil, 'EG').ok, false);
  const ok = validateUploadIntent({ kind: 'image', mime_type: 'image/jpeg', size_bytes: 100 }, 'EG');
  assert.equal(ok.ok, true);
  assert.equal(ok.intent.scope, 'listing');
  assert.equal(ok.intent.ext, 'jpg');
});

test('fingerprint malformed returns null, valid format stable', () => {
  assert.equal(intentFingerprint(null), null);
  assert.equal(intentFingerprint({ size_bytes: 1n }), null);
  assert.equal(intentFingerprint('x'), null);
  const intent = validateUploadIntent(good, 'EG').intent;
  assert.equal(intentFingerprint(intent),
    JSON.stringify(['EG', 'image', 'listing', 'image/jpeg', 100, null, null, null, null, 0, null]));
});

test('keys: extension allowlist and string-only', () => {
  for (const ext of [['jpg'], { toString: () => 'jpg' }, 123, 'exe', 'html']) {
    assert.throws(() => mediaObjectKey('EG', 'listing', 'o1', 'm1', 'main', ext));
  }
  assert.equal(mediaObjectKey('EG', 'listing', 'o1', 'm1', 'main', 'jpg'), key);
  assert.equal(parseMediaKey('eg/media/listing/o1/m1-main.exe'), null);
  assert.equal(parseMediaKey('eg/media/listing/o1/m1-main.html'), null);
  assert.equal(parseMediaKey(key, 'EG').ext, 'jpg');
  assert.equal(parseMediaKey(key, 'SA'), null);
});

test('r2 config and public base fail closed on malformed env/hosts', () => {
  assert.equal(r2PresignConfig(null).ok, false);
  assert.equal(r2PresignConfig({ ...env, R2_ACCESS_KEY_ID: 'AK ID\nX' }).ok, false);
  assert.equal(r2PresignConfig({ ...env, R2_SECRET_ACCESS_KEY: '  secret\n' }).secretAccessKey, 'secret');
  assert.equal(r2PresignConfig(env).ok, true);
  assert.equal(publicBaseUrl(null), null);
  for (const u of ['https://a..b.com/', 'https://cdn.example.com./', 'https://foo.localhost/',
    'https://cdn.example.com/a\\b', 'https://cdn.example.com/%0d%0a', 'javascript:alert(1)']) {
    assert.equal(publicBaseUrl({ R2_PUBLIC_BASE_URL: u }), null, u);
  }
  assert.equal(publicBaseUrl({ R2_PUBLIC_BASE_URL: 'https://cdn.example.com/media/' }),
    'https://cdn.example.com/media');
  assert.equal(mediaPublicUrl({ R2_PUBLIC_BASE_URL: 'https://cdn.example.com' }, key, 'SA'), null);
});

test('presign validates config, type/length/ttl/now binding', async () => {
  const cfg = r2PresignConfig(env);
  const ok = await presignR2Put(cfg, key, { contentType: 'image/jpeg', contentLength: 10, nowMs: 0 });
  assert.match(ok.url, /^https:\/\/a{32}\.r2\.cloudflarestorage\.com\/my-bucket\/eg\//);
  await assert.rejects(presignR2Put(cfg, key, undefined));
  await assert.rejects(presignR2Put(cfg, key, { contentType: 'text/html\r\nx:1', contentLength: 10, nowMs: 0 }));
  await assert.rejects(presignR2Put(cfg, key, { contentType: 'video/mp4', contentLength: 10, nowMs: 0 }));
  await assert.rejects(presignR2Put(cfg, key, { contentType: 'image/jpeg', contentLength: -5, nowMs: 0 }));
  await assert.rejects(presignR2Put(cfg, key, { contentType: 'image/jpeg', contentLength: NaN, nowMs: 0 }));
  await assert.rejects(presignR2Put(cfg, key, { contentType: 'image/jpeg', contentLength: 10 ** 12, nowMs: 0 }));
  await assert.rejects(presignR2Put(cfg, key, { contentType: 'image/jpeg', contentLength: 10, expiresSeconds: '60', nowMs: 0 }));
  await assert.rejects(presignR2Put(cfg, key, { contentType: 'image/jpeg', contentLength: 10, nowMs: NaN }));
  await assert.rejects(presignR2Put(
    { ok: true, endpoint: 'https://evil.example.com', bucket: '../../x', accessKeyId: 'AK', secretAccessKey: 's' },
    key, { contentType: 'image/jpeg', contentLength: 10, nowMs: 0 }));
  await assert.rejects(presignR2Put(cfg, 'eg/media/listing/o1/m1-main.exe',
    { contentType: 'image/jpeg', contentLength: 10, nowMs: 0 }));
});

test('verify/freedBytes malformed never pass or throw', () => {
  assert.equal(verifyLandedObject({ mime_type: '' }, {}).ok, false);
  assert.equal(verifyLandedObject(null, { size: 1 }).ok, false);
  assert.equal(verifyLandedObject({ size_bytes: 5, mime_type: 'image/jpeg' },
    { size: 5, httpMetadata: { contentType: 'image/jpeg' }, etag: 'e1' }).ok, true);
  const evil = {};
  Object.defineProperty(evil, 'size_bytes', { get() { throw new Error('x'); } });
  assert.equal(freedBytes(evil), 0);
  assert.equal(freedBytes({ size_bytes: 10, thumb_size_bytes: 3 }), 13);
  assert.equal(freedBytes(null), 0);
});

test('access decision: null-safe, country normalized, actor/action typed', () => {
  assert.equal(mediaAccessDecision(null).allow, false);
  const row = { country_code: 'eg', owner_id: 'u1', status: 'ready', scope: 'listing' };
  assert.equal(mediaAccessDecision({ row, actorId: 'u1', actorCountry: 'EG', action: 'read' }).allow, true);
  const id = {};
  assert.equal(mediaAccessDecision({
    row: { ...row, country_code: 'EG', owner_id: id }, actorId: id, actorCountry: 'EG', action: 'delete',
  }).allow, false);
  assert.equal(mediaAccessDecision({ row, actorId: 'u1', actorCountry: 'EG', action: 'bogus' }).allow, false);
  assert.equal(mediaAccessDecision({
    row: { ...row, country_code: 'EG' }, actorId: 'u2', actorCountry: 'SA', action: 'read',
  }).status, 404);
});

test('cleanup: cap, dedupe, malformed rows/keys fail closed', () => {
  assert.throws(() => planCleanup(null));
  const rows = [{ country_code: 'EG', status: 'uploading', intent_expires_at: 1, id: 'a' },
    { country_code: 'EG', status: 'uploading', intent_expires_at: 1, id: 'a' }, null,
    { country_code: 'EG', status: 'uploading', intent_expires_at: 1 }];
  for (const limit of [0, -5, '10', NaN]) {
    const plan = planCleanup({ country: 'EG', nowMs: 10, rows, listedKeys: [key], limit });
    assert.deepEqual(plan.orphan_keys, []);
    assert.deepEqual(plan.expired_intent_ids, []);
  }
  const plan = planCleanup({ country: 'EG', nowMs: 10, rows, listedKeys: [key, key] });
  assert.deepEqual(plan.expired_intent_ids, ['a']);
  assert.deepEqual(plan.orphan_keys, [key]);
  assert.deepEqual(planCleanup({ country: 'EG', nowMs: '10', rows: 'abc', listedKeys: key }).orphan_keys, []);
});

test('mediaView: null-safe, typed fields, foreign key gets no URL', () => {
  assert.equal(mediaView({}, null), null);
  const base = { R2_PUBLIC_BASE_URL: 'https://cdn.example.com' };
  const view = mediaView(base, {
    id: 'm1', country_code: 'EG', kind: 'image', scope: 'listing', status: 'ready',
    mime_type: 'image/jpeg', size_bytes: 100, r2_key: 'sa/media/listing/o1/m1-main.jpg', created_at: 1,
  });
  assert.equal(view.url, null);
  assert.equal(mediaView(null, { id: 'm1', country_code: 'EG', status: 'ready', r2_key: key }).url, null);
  const malformed = mediaView({}, {
    id: { x: 1 }, country_code: 'EG', kind: [], status: 'ready', mime_type: 123,
    size_bytes: NaN, width: 'x', sort_order: '9', r2_key: key, created_at: {},
  });
  assert.deepEqual([malformed.id, malformed.kind, malformed.mime_type, malformed.size_bytes,
    malformed.width, malformed.sort_order, malformed.created_at],
  [null, null, null, null, null, 0, null]);
  const ok = mediaView(base, {
    id: 'm1', country_code: 'EG', kind: 'image', scope: 'listing', status: 'ready',
    mime_type: 'image/jpeg', size_bytes: 100, sort_order: 2, r2_key: key, created_at: 123,
  });
  assert.equal(ok.url, `https://cdn.example.com/${key}`);
  assert.equal(ok.created_at, 123);
});
