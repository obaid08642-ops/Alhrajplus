// Chat video/document messages (2026-12-29): document uploads may use
// chat scope (pdf/doc/docx, 10 MiB cap; GLB stays listing-only), video
// chat intents keep the 60 MiB / 60 s caps, and message views carry a
// ready chat-media descriptor so the recipient can render the bubble.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateUploadIntent, MEDIA_CAPS } from '../src/media.mjs';
import { chatMediaViews, messageView } from '../src/chat-engine.ts';

test('chat document intents: pdf/doc/docx pass, GLB and oversize fail', () => {
  for (const mime of ['application/pdf', 'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document']) {
    const v = validateUploadIntent(
      { kind: 'document', scope: 'chat', mime_type: mime, size_bytes: 1024 }, 'EG');
    assert.equal(v.ok, true, mime);
    assert.equal(v.intent.scope, 'chat');
  }
  const glb = validateUploadIntent(
    { kind: 'document', scope: 'chat', mime_type: 'model/gltf-binary', size_bytes: 1024 }, 'EG');
  assert.equal(glb.ok, false);
  assert.equal(glb.code, 'scope_kind_mismatch');
  const big = validateUploadIntent(
    { kind: 'document', scope: 'chat', mime_type: 'application/pdf', size_bytes: 10 * 1024 * 1024 + 1 }, 'EG');
  assert.equal(big.ok, false);
  assert.equal(big.code, 'document_too_large');
  const avatar = validateUploadIntent(
    { kind: 'document', scope: 'avatar', mime_type: 'application/pdf', size_bytes: 10 }, 'EG');
  assert.equal(avatar.ok, false);
});

test('chat video intents keep server caps', () => {
  const ok = validateUploadIntent(
    { kind: 'video', scope: 'chat', mime_type: 'video/mp4', size_bytes: 1024, duration_ms: 60_000 }, 'EG');
  assert.equal(ok.ok, true);
  const long = validateUploadIntent(
    { kind: 'video', scope: 'chat', mime_type: 'video/mp4', size_bytes: 1024, duration_ms: 60_001 }, 'EG');
  assert.equal(long.code, 'video_too_long');
  const big = validateUploadIntent(
    { kind: 'video', scope: 'chat', mime_type: 'video/mp4', size_bytes: MEDIA_CAPS.videoMaxBytes + 1, duration_ms: 1000 }, 'EG');
  assert.equal(big.code, 'video_too_large');
});

const fakeDb = (rows) => ({
  prepare: () => ({
    bind: () => ({ all: async () => ({ results: rows }) }),
  }),
});
const mediaRow = (patch = {}) => ({
  id: 'med-1', kind: 'video', scope: 'chat', status: 'ready',
  mime_type: 'video/mp4', size_bytes: 2048, width: 720, height: 1280,
  duration_ms: 5000, r2_key: 'eg/media/chat/user-1/med-1-main.mp4',
  thumb_r2_key: null, ...patch,
});

const SIGNING_KEY = 'test-signing-key-chat-media-suite';
test('chatMediaViews: ready chat row yields signed private URL (S11)', async () => {
  const views = await chatMediaViews(
    fakeDb([mediaRow()]), 'EG', ['med-1'], SIGNING_KEY);
  const v = views.get('med-1');
  assert.equal(v.kind, 'video');
  assert.match(v.url, /^\/api\/chat\/media\/med-1\?v=main&c=EG&exp=\d+&sig=/);
  assert.ok(!v.url.includes('media.shaary.net'));
  assert.equal(v.size_bytes, 2048);
  assert.equal(v.duration_ms, 5000);
});

test('chatMediaViews: non-chat scope / foreign key / no key fail closed', async () => {
  const listing = await chatMediaViews(
    fakeDb([mediaRow({ scope: 'listing' })]), 'EG', ['med-1'], SIGNING_KEY);
  assert.equal(listing.size, 0);
  const foreign = await chatMediaViews(
    fakeDb([mediaRow({ r2_key: 'sa/media/chat/user-1/med-1-main.mp4' })]),
    'EG', ['med-1'], SIGNING_KEY);
  assert.equal(foreign.get('med-1').url, null);
  const noBase = await chatMediaViews(
    fakeDb([mediaRow()]), 'EG', ['med-1'], null);
  assert.equal(noBase.get('med-1').url, null);
  const none = await chatMediaViews(fakeDb([]), 'EG', [null], null);
  assert.equal(none.size, 0);
});

test('messageView carries media, deleted message hides it', () => {
  const row = {
    id: 'msg-1', conversation_id: 'conv-1', country_code: 'EG',
    sender_id: 'user-1', client_msg_id: 'client-msg-1', seq: 1,
    kind: 'document', body: '', media_id: 'med-1', reply_to_id: null,
    forwarded_from_id: null, payload_json: '{}',
    safety_warnings_json: '[]', edited_at: null,
    deleted_for_all_at: null, created_at: 1766400000000,
  };
  const media = { id: 'med-1', kind: 'document', url: 'https://media.shaary.net/x.pdf',
    thumb_url: null, mime_type: 'application/pdf', size_bytes: 10,
    duration_ms: null, width: null, height: null };
  assert.deepEqual(messageView(row, [], 'sent', media).media, media);
  const deleted = messageView(
    { ...row, deleted_for_all_at: 1766400001000 }, [], null, media);
  assert.equal(deleted.media, null);
  assert.equal(deleted.media_id, null);
});
