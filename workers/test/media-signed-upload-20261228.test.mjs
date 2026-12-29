// Signed-upload completion (2026-12-28): audio voice notes and raw
// documents (CV / 3D model) join image/video in the presigned flow,
// so web + mobile clients no longer need the refused multipart path
// for any upload site. Pure logic only (media.mjs), plain node --test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MEDIA_CAPS,
  validateUploadIntent,
  mediaObjectKey,
  parseMediaKey,
  mediaPublicUrl,
  presignR2Put,
  r2PresignConfig,
  verifyLandedObject,
} from '../src/media.mjs';

const ENV = {
  R2_ACCOUNT_ID: 'a'.repeat(32), R2_BUCKET: 'shaary-media',
  R2_ACCESS_KEY_ID: 'AKIDEXAMPLE', R2_SECRET_ACCESS_KEY: 'secret-example',
  R2_PUBLIC_BASE_URL: 'https://media.shaary.net',
};

test('chat voice note intents pass (web webm, mobile m4a, mp3)', () => {
  for (const [mime, ext] of [
    ['audio/webm', 'weba'], ['audio/mp4', 'm4a'], ['audio/mpeg', 'mp3'],
  ]) {
    const v = validateUploadIntent({
      kind: 'audio', scope: 'chat', mime_type: mime, size_bytes: 120_000,
    }, 'EG');
    assert.equal(v.ok, true, mime);
    assert.equal(v.intent.ext, ext);
    assert.equal(v.intent.duration_ms, null); // web does not track it
  }
  const withDuration = validateUploadIntent({
    kind: 'audio', scope: 'chat', mime_type: 'audio/mp4',
    size_bytes: 120_000, duration_ms: 45_000,
  }, 'SA');
  assert.equal(withDuration.ok, true);
  assert.equal(withDuration.intent.duration_ms, 45_000);
});

test('document intents pass with per-mime caps (CV 10MB, GLB 80MB)', () => {
  for (const mime of [
    'application/pdf', 'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ]) {
    const v = validateUploadIntent({
      kind: 'document', scope: 'listing', mime_type: mime,
      size_bytes: 10 * 1024 * 1024,
    }, 'EG');
    assert.equal(v.ok, true, mime);
    const over = validateUploadIntent({
      kind: 'document', scope: 'listing', mime_type: mime,
      size_bytes: 10 * 1024 * 1024 + 1,
    }, 'EG');
    assert.equal(over.ok, false, mime);
    assert.equal(over.code, 'document_too_large');
  }
  const glb = validateUploadIntent({
    kind: 'document', scope: 'listing', mime_type: 'model/gltf-binary',
    size_bytes: 80 * 1024 * 1024,
  }, 'EG');
  assert.equal(glb.ok, true);
  assert.equal(glb.intent.ext, 'glb');
});

test('audio/document misuse fails closed', () => {
  const bad = [
    [{ kind: 'audio', scope: 'listing', mime_type: 'audio/mp4', size_bytes: 10 }, 'scope_kind_mismatch'],
    [{ kind: 'document', scope: 'chat', mime_type: 'model/gltf-binary', size_bytes: 10 }, 'scope_kind_mismatch'],
    [{ kind: 'audio', scope: 'chat', mime_type: 'audio/ogg', size_bytes: 10 }, 'type_unsupported'],
    [{ kind: 'document', scope: 'listing', mime_type: 'application/octet-stream', size_bytes: 10 }, 'type_unsupported'],
    [{ kind: 'document', scope: 'listing', mime_type: 'text/html', size_bytes: 10 }, 'type_unsupported'],
    [{ kind: 'audio', scope: 'chat', mime_type: 'audio/mp4', size_bytes: MEDIA_CAPS.audioMaxBytes + 1 }, 'audio_too_large'],
    [{ kind: 'audio', scope: 'chat', mime_type: 'audio/mp4', size_bytes: 10, duration_ms: MEDIA_CAPS.audioMaxDurationMs + 1 }, 'audio_too_long'],
    [{ kind: 'audio', scope: 'chat', mime_type: 'audio/mp4', size_bytes: 10, width: 100 }, 'dimensions_not_allowed'],
    [{ kind: 'document', scope: 'listing', mime_type: 'application/pdf', size_bytes: 10, duration_ms: 5 }, 'duration_not_allowed'],
    [{ kind: 'document', scope: 'listing', mime_type: 'application/pdf', size_bytes: 10, thumb: { mime_type: 'image/webp', size_bytes: 100 } }, 'thumb_not_allowed'],
  ];
  for (const [body, code] of bad) {
    const v = validateUploadIntent(body, 'EG');
    assert.equal(v.ok, false, JSON.stringify(body));
    assert.equal(v.code, code, JSON.stringify(body));
  }
});

test('audio/document keys parse and yield country-fenced public URLs', () => {
  const voiceKey = mediaObjectKey('EG', 'chat', 'user_1', 'media_1', 'main', 'weba');
  assert.equal(voiceKey, 'eg/media/chat/user_1/media_1-main.weba');
  assert.equal(parseMediaKey(voiceKey, 'EG').ext, 'weba');
  assert.equal(mediaPublicUrl(ENV, voiceKey, 'EG'),
    'https://media.shaary.net/eg/media/chat/user_1/media_1-main.weba');
  assert.equal(mediaPublicUrl(ENV, voiceKey, 'SA'), null);
  const glbKey = mediaObjectKey('SA', 'listing', 'user_2', 'media_2', 'main', 'glb');
  assert.equal(parseMediaKey(glbKey, 'SA').ext, 'glb');
});

test('presign binds audio/document type+length (incl. 80MB GLB)', async () => {
  const config = r2PresignConfig(ENV);
  assert.equal(config.ok, true);
  const voice = await presignR2Put(config,
    'eg/media/chat/user_1/media_1-main.weba',
    { contentType: 'audio/webm', contentLength: 120_000, nowMs: 1_700_000_000_000 });
  assert.equal(voice.method, 'PUT');
  assert.equal(voice.headers['content-type'], 'audio/webm');
  const glb = await presignR2Put(config,
    'eg/media/listing/user_1/media_2-main.glb',
    { contentType: 'model/gltf-binary', contentLength: 80 * 1024 * 1024, nowMs: 1_700_000_000_000 });
  assert.equal(glb.headers['content-length'], String(80 * 1024 * 1024));
  await assert.rejects(presignR2Put(config,
    'eg/media/chat/user_1/media_1-main.weba',
    { contentType: 'video/webm', contentLength: 10, nowMs: 1_700_000_000_000 }));
});

test('landed-object verification accepts audio/document declarations', () => {
  assert.equal(verifyLandedObject(
    { size_bytes: 10, mime_type: 'application/pdf' },
    { size: 10, etag: 'x', httpMetadata: { contentType: 'application/pdf' } },
  ).ok, true);
  assert.equal(verifyLandedObject(
    { size_bytes: 10, mime_type: 'audio/webm' },
    { size: 10, etag: 'x', httpMetadata: { contentType: 'video/webm' } },
  ).ok, false);
});
