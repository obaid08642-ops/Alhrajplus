// Matrix parity keys for media routes (2026-12-25): storage/status
// mode/primary_provider/dual_folders/providers and admin
// media-cleanup/log count/total/limit/offset/has_more, traced to
// backend media_storage.py public_status/load_config and server.py
// admin_media_cleanup_log. Workers-native keys must stay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleMediaRoute } from '../src/media-routes.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const NOW = Date.now();
const KEY = 'test-signing-key-media-keys-0123456789abcdef';
const userRow = (p = {}) => ({ id: 'u-eg', country_code: 'EG', role: 'user',
  status: 'active', deleted_at: null, ...p });
const logRow = (id) => ({ id, country_code: 'EG', actor_id: 'u-admin',
  action: 'scan', dry_run: 1, expired_intents: 1, orphan_keys: 1,
  deleted_objects: 0, freed_bytes: 0, created_at: NOW - 1000 });

let userT = null; let adminT = null;
async function mint(admin = false) {
  if (admin && adminT) return adminT;
  if (!admin && userT) return userT;
  const t = await signSessionJwt(
    { sub: admin ? 'u-admin' : 'u-eg', country: 'EG',
      role: admin ? 'admin' : 'user', sid: admin ? 'sess-admin' : 'sess-1' },
    KEY, { nowMs: NOW });
  if (admin) adminT = t; else userT = t;
  return t;
}

async function harness(envPatch = {}, logTotal = 7) {
  const binds = [];
  const ut = await mint(); const at = await mint(true);
  const db = { prepare(sql) { const stmt = { a: [],
    bind(...a) { stmt.a = a; binds.push([sql, a]); return stmt; },
    async run() { return { meta: { changes: 1 } }; },
    async first() {
      if (sql.includes('FROM sessions WHERE id = ?')) return {
        user_id: stmt.a[0] === 'sess-admin' ? 'u-admin' : 'u-eg',
        token_hash: await sha256Hex(stmt.a[0] === 'sess-admin' ? at : ut),
        expires_at: NOW + 3600000, revoked_at: null };
      if (sql.includes('FROM users WHERE id = ?')) return stmt.a[0] === 'u-admin'
        ? userRow({ id: 'u-admin', role: 'admin' }) : userRow({ id: stmt.a[0] });
      if (sql.includes('COUNT(*) AS objects')) return { objects: 3, bytes: 500000 };
      if (sql.includes('COUNT(*) AS total')) return { total: logTotal };
      return null;
    },
    async all() {
      if (sql.includes('FROM media_cleanup_log')) {
        const [, limit, offset] = stmt.a;
        const page = Array.from(
          { length: Math.max(0, Math.min(limit, logTotal - offset)) },
          (_, i) => logRow(`log-${offset + i}`));
        return { results: page };
      }
      return { results: [] };
    } };
    return stmt; } };
  const bucket = { async head() { return { size: 1, etag: 'e' }; },
    async delete() {}, async list() { return { objects: [], truncated: false }; } };
  const env = { DB: db, DEFAULT_COUNTRY: 'EG', SESSION_SIGNING_KEY: KEY,
    MEDIA: bucket, R2_ACCOUNT_ID: 'a'.repeat(32), R2_BUCKET: 'alhrajplus-media',
    R2_ACCESS_KEY_ID: 'AKIDEXAMPLE', R2_SECRET_ACCESS_KEY: 'secret-example',
    R2_PUBLIC_BASE_URL: 'https://cdn.example.test',
    CLOUDINARY_CLOUD_NAME: 'demo-cloud', CLOUDINARY_API_KEY: '123456789',
    CLOUDINARY_API_SECRET: 'cloudinary-secret-example', ...envPatch };
  const call = async (method, path, opts = {}) => {
    const url = new URL(`https://example.test${path}`);
    const headers = { 'content-type': 'application/json' };
    if (!opts.guest) headers.authorization =
      `Bearer ${opts.admin ? at : ut}`;
    const res = await handleMediaRoute(
      new Request(url, { method, headers }), env, url);
    if (res === null) return { status: null, body: null };
    return { status: res.status, body: JSON.parse(await res.text()) };
  };
  return { call, binds };
}

test('storage/status: backend parity keys, both providers configured', async () => {
  const { call } = await harness();
  const r = await call('GET', '/api/media/storage/status');
  assert.equal(r.status, 200);
  assert.equal(r.body.mode, 'dual');
  assert.equal(r.body.primary_provider, 'cloudinary');
  assert.deepEqual(r.body.dual_folders, ['ads', 'avatars', 'listings', 'stories']);
  assert.deepEqual(r.body.providers, {
    cloudinary: { configured: true, quota_bytes: null, used_bytes: 0,
      remaining_bytes: null },
    r2: { configured: true, quota_bytes: null, used_bytes: 0,
      remaining_bytes: null },
  });
  // Workers-native keys kept.
  assert.equal(r.body.provider, 'r2');
  assert.equal(r.body.configured, true);
  assert.equal(r.body.country_code, 'EG');
  assert.equal(r.body.usage.ready_objects, 3);
  assert.ok(r.body.caps.image_max_bytes > 0);
});

test('storage/status: env overrides, quota math, single-provider mode', async () => {
  const { call } = await harness({
    MEDIA_STORAGE_MODE: 'bogus', MEDIA_PRIMARY_PROVIDER: 'R2',
    MEDIA_DUAL_FOLDERS: 'listings, chat ,evil,listings',
    CLOUDINARY_API_SECRET: '', R2_QUOTA_BYTES: '1000', R2_USED_BYTES: '250',
    CLOUDINARY_QUOTA_BYTES: 'not-a-number',
  });
  const r = await call('GET', '/api/media/storage/status');
  assert.equal(r.status, 200);
  assert.equal(r.body.mode, 'r2'); // invalid mode -> only configured provider
  assert.equal(r.body.primary_provider, 'r2');
  assert.deepEqual(r.body.dual_folders, ['chat', 'listings']);
  assert.equal(r.body.providers.cloudinary.configured, false);
  assert.equal(r.body.providers.cloudinary.quota_bytes, null);
  assert.deepEqual(r.body.providers.r2, { configured: true, quota_bytes: 1000,
    used_bytes: 250, remaining_bytes: 750 });
  const explicit = await harness({ MEDIA_STORAGE_MODE: 'cloudinary' });
  const r2 = await explicit.call('GET', '/api/media/storage/status');
  assert.equal(r2.body.mode, 'cloudinary');
});

test('storage/status: guest keeps native shape plus parity keys', async () => {
  const { call } = await harness();
  const r = await call('GET', '/api/media/storage/status', { guest: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.mode, 'dual');
  assert.equal(r.body.providers.r2.configured, true);
  assert.equal(r.body.usage, undefined);
});

test('admin media-cleanup/log: pagination keys and strict offset', async () => {
  const { call, binds } = await harness({}, 7);
  const page = await call('GET',
    '/api/admin/media-cleanup/log?country=EG&limit=3&offset=3', { admin: true });
  assert.equal(page.status, 200);
  assert.equal(page.body.country_code, 'EG');
  assert.equal(page.body.count, 3);
  assert.equal(page.body.total, 7);
  assert.equal(page.body.limit, 3);
  assert.equal(page.body.offset, 3);
  assert.equal(page.body.has_more, true);
  assert.equal(page.body.items[0].id, 'log-3');
  const last = await call('GET',
    '/api/admin/media-cleanup/log?country=EG&limit=3&offset=6', { admin: true });
  assert.equal(last.body.count, 1);
  assert.equal(last.body.has_more, false);
  const clamped = await call('GET',
    '/api/admin/media-cleanup/log?country=EG&limit=999&offset=999999',
    { admin: true });
  assert.equal(clamped.body.limit, 200);
  assert.equal(clamped.body.offset, 100000);
  assert.equal(clamped.body.count, 0);
  assert.equal(clamped.body.has_more, false);
  for (const bad of ['offset=-1', 'offset=1.5', 'offset=1&offset=2']) {
    const r = await call('GET',
      `/api/admin/media-cleanup/log?country=EG&${bad}`, { admin: true });
    assert.equal(r.status, 400, bad);
    assert.equal(r.body.code, 'offset_invalid');
  }
  assert.ok(binds.some(([sql, a]) =>
    sql.includes('LIMIT ? OFFSET ?') && a[1] === 3 && a[2] === 3));
});
