// Malformed-input regression tests for media-routes (2026-12-22).
// Fake D1-shaped DB + R2 bucket: handlers matched by SQL substring.
// Country isolation is structural: no foreign/garbage row is served or
// deleted, no write-result/count/head/list shape fakes a success, and no
// internal error message leaves the handler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleMediaRoute } from '../src/media-routes.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { validateUploadIntent, intentFingerprint } from '../src/media.mjs';

const NOW = Date.now();
const KEY = 'test-signing-key-media-routes-0123456789abcdef';
const intentBody = (p = {}) => ({ kind: 'image', scope: 'listing',
  mime_type: 'image/webp', size_bytes: 240000, width: 1600, height: 1200,
  listing_id: 'l-eg-1',
  thumb: { mime_type: 'image/webp', size_bytes: 18000, width: 400, height: 300 }, ...p });
const FP = intentFingerprint(validateUploadIntent(intentBody(), 'EG').intent);
const userRow = (p = {}) => ({ id: 'u-eg', country_code: 'EG', role: 'user',
  status: 'active', deleted_at: null, ...p });
const mediaRow = (p = {}) => ({ id: 'm-1', country_code: 'EG', owner_id: 'u-eg',
  listing_id: 'l-eg-1', kind: 'image', scope: 'listing',
  r2_key: 'eg/media/listing/u-eg/m-1-main.webp',
  thumb_r2_key: 'eg/media/listing/u-eg/m-1-thumb.webp', mime_type: 'image/webp',
  thumb_mime_type: 'image/webp', size_bytes: 240000, thumb_size_bytes: 18000,
  width: 1600, height: 1200, duration_ms: null, sort_order: 0, status: 'ready',
  created_at: NOW - 1000, deleted_at: null, intent_expires_at: NOW + 3600000,
  intent_fingerprint: FP, idempotency_key: null, ...p });

let token = null; let adminToken = null;
async function mint(admin = false) {
  if (admin && adminToken) return adminToken;
  if (!admin && token) return token;
  const t = await signSessionJwt(
    { sub: admin ? 'u-admin' : 'u-eg', country: 'EG',
      role: admin ? 'admin' : 'user', sid: admin ? 'sess-admin' : 'sess-1' },
    KEY, { nowMs: NOW });
  if (admin) adminToken = t; else token = t;
  return t;
}

async function harness(extra = [], envPatch = {}, bucketPatch = {}) {
  const binds = []; const deletes = []; const handlers = [];
  const on = (m, patch) => handlers.unshift({ m, ...patch });
  const userT = await mint(); const adminT = await mint(true);
  on('FROM sessions WHERE id = ?', { first: async (sql, a) => ({
    user_id: a[0] === 'sess-admin' ? 'u-admin' : 'u-eg',
    token_hash: await sha256Hex(a[0] === 'sess-admin' ? adminT : userT),
    expires_at: NOW + 3600000, revoked_at: null }) });
  on('FROM users WHERE id = ?', { first: (sql, a) =>
    a[0] === 'u-admin' ? userRow({ id: 'u-admin', role: 'admin' }) : userRow({ id: a[0] }) });
  on('FROM listings WHERE id = ?', { first: (sql, a) => ({ id: a[0] }) });
  on('idempotency_key = ?', { first: null });
  let inserted = null;
  on('INSERT INTO media_assets', { run: (sql, a) => {
    inserted = mediaRow({ id: a[0], listing_id: a[3], kind: a[4], scope: a[5],
      r2_key: a[6], thumb_r2_key: a[7], mime_type: a[8], thumb_mime_type: a[9],
      size_bytes: a[10], thumb_size_bytes: a[11], width: a[12], height: a[13],
      duration_ms: a[16], sort_order: a[17], status: 'uploading', created_at: a[18],
      idempotency_key: a[19], intent_fingerprint: a[20], intent_expires_at: a[21] });
    return { meta: { changes: 1 } }; } });
  on('FROM media_assets WHERE id = ?', { first: (sql, a) =>
    inserted && a[0] === inserted.id ? inserted : mediaRow({ id: a[0] }) });
  on('COUNT(*) AS objects', { first: { objects: 3, bytes: 500000 } });
  on("status = 'uploading' AND intent_expires_at < ?", { all: { results: [
    mediaRow({ id: 'm-exp', status: 'uploading', intent_expires_at: NOW - 1000,
      r2_key: 'eg/media/listing/u-eg/m-exp-main.webp', thumb_r2_key: null,
      thumb_mime_type: null, thumb_size_bytes: null })] } });
  on("status <> 'deleted'", { all: { results: [mediaRow()] } });
  on('FROM media_cleanup_log', { all: { results: [{ id: 'log-1', country_code: 'EG',
    actor_id: 'u-admin', action: 'scan', dry_run: 1, expired_intents: 1,
    orphan_keys: 1, deleted_objects: 0, freed_bytes: 0, created_at: NOW - 1000 }] } });
  on('JOIN listings l', { first: { r2_key: 'eg/media/listing/u-eg/m-1-main.webp',
    thumb_r2_key: 'eg/media/listing/u-eg/m-1-thumb.webp' } });
  for (const h of extra) handlers.unshift(h);
  const db = { prepare(sql) { const stmt = { a: [], sql,
    bind(...a) { stmt.a = a; binds.push([sql, a]); return stmt; },
    async run() { const h = handlers.find((x) => sql.includes(x.m) && 'run' in x);
      const out = h ? (typeof h.run === 'function' ? h.run(sql, stmt.a) : h.run)
        : { meta: { changes: 1 } };
      if (out instanceof Error) throw out; return out; },
    async first() { const h = handlers.find((x) => sql.includes(x.m) && 'first' in x);
      const out = h ? (typeof h.first === 'function' ? await h.first(sql, stmt.a) : h.first) : null;
      if (out instanceof Error) throw out; return out; },
    async all() { const h = handlers.find((x) => sql.includes(x.m) && 'all' in x);
      const out = h ? (typeof h.all === 'function' ? h.all(sql, stmt.a) : h.all)
        : { results: [] };
      if (out instanceof Error) throw out; return out; } };
    return stmt; } };
  const bucket = {
    async head(key) { if (bucketPatch.head !== undefined) return bucketPatch.head;
      const thumb = key.includes('-thumb.');
      return { size: thumb ? 18000 : 240000, etag: 'etag-1',
        httpMetadata: { contentType: 'image/webp' } }; },
    async delete(keys) { deletes.push(keys);
      if (bucketPatch.deleteError) throw new Error('r2 boom secret'); },
    async list() { if (bucketPatch.list !== undefined) return bucketPatch.list;
      return { objects: [{ key: 'eg/media/listing/u-eg/orphan-1-main.webp', size: 1234 },
        { key: 'eg/media/listing/u-eg/m-1-main.webp', size: 240000 }], truncated: false }; },
  };
  const env = { DB: db, DEFAULT_COUNTRY: 'EG', SESSION_SIGNING_KEY: KEY, MEDIA: bucket,
    R2_ACCOUNT_ID: 'a'.repeat(32), R2_BUCKET: 'shaary-media',
    R2_ACCESS_KEY_ID: 'AKIDEXAMPLE', R2_SECRET_ACCESS_KEY: 'secret-example',
    R2_PUBLIC_BASE_URL: 'https://cdn.example.test',
    CLOUDINARY_CLOUD_NAME: 'demo-cloud', CLOUDINARY_API_KEY: '123456789',
    CLOUDINARY_API_SECRET: 'cloud-secret', ...envPatch };
  const call = async (method, path, body, opts = {}) => {
    const url = new URL(`https://example.test${path}`);
    const headers = { 'content-type': 'application/json', ...(opts.headers ?? {}) };
    if (!opts.guest) headers.authorization =
      `Bearer ${opts.admin ? adminT : (opts.token ?? userT)}`;
    const init = { method, headers };
    if (body !== undefined) init.body =
      typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body);
    const req = new Request(url, init);
    if (opts.cf) Object.defineProperty(req, 'cf', { value: opts.cf });
    const res = await handleMediaRoute(req, env, url);
    if (res === null) return { status: null, body: null, text: '' };
    const text = await res.text();
    let parsed = null; try { parsed = JSON.parse(text); } catch { /* 302 */ }
    return { status: res.status, body: parsed, text,
      headers: Object.fromEntries(res.headers) };
  };
  return { call, binds, deletes };
}

test('valid intent/complete/read/delete/storage/cleanup/og flows', async () => {
  const { call } = await harness();
  const intent = await call('POST', '/api/media/upload/intent', intentBody());
  assert.equal(intent.status, 201);
  assert.match(intent.body.upload.url, /X-Amz-Signature=/);
  assert.equal((await call('GET', '/api/media/m-1')).status, 200);
  assert.equal((await call('GET', '/api/media/m-1', undefined, { guest: true })).status, 200);
  assert.equal((await call('DELETE', '/api/media/m-1')).body.freed_bytes, 258000);
  assert.equal((await call('GET', '/api/media/storage/status')).body.usage.ready_objects, 3);
  // final-routes: legacy cloudinary signature route deleted.
  assert.ok([404, null].includes(
    (await call('GET', '/api/cloudinary/signature')).status));
  const scan = await call('POST', '/api/admin/media-cleanup/scan?country=EG', {},
    { admin: true });
  assert.deepEqual(scan.body.orphan_keys, ['eg/media/listing/u-eg/orphan-1-main.webp']);
  assert.equal((await call('GET', '/api/og/listing/l-eg-1', undefined,
    { guest: true })).status, 302);
  const up = await harness([{ m: 'FROM media_assets WHERE id = ?',
    first: (() => { let n = 0; return () =>
      mediaRow({ status: ++n === 1 ? 'uploading' : 'ready' }); })() }]);
  assert.equal((await up.call('POST', '/api/media/upload/complete',
    { media_id: 'm-1' })).body.media.status, 'ready');
});

test('containment: throws and garbage shapes never leak or fake success', async () => {
  const dbBoom = await harness([{ m: 'FROM users WHERE id = ?',
    first: new Error('db boom secret') }]);
  const r = await dbBoom.call('POST', '/api/media/upload/intent', intentBody());
  assert.equal(r.status, 500); assert.equal(r.body.code, 'internal_error');
  assert.ok(!r.text.includes('secret'));
  // Garbage per-country binding: auth-routes containment (landed on main
  // after this slice was staged) now answers unverifiable, so this
  // module returns a generic 503 provider_not_configured, no leak.
  const garbageDb = await harness([], { DB_EG: { prepare: 42 } });
  const gr = await garbageDb.call('POST', '/api/media/upload/intent', intentBody());
  assert.equal(gr.status, 503); assert.ok(!gr.text.includes('secret'));
  const listGarbage = await harness([], {}, { list: { objects: 'nope' } });
  assert.equal((await listGarbage.call('POST',
    '/api/admin/media-cleanup/scan?country=EG', {}, { admin: true })).status, 500);
  const { call } = await harness();
  assert.equal((await call('GET', '/api/media/m-1', undefined,
    { token: 'garbage.token.value' })).status, 401);
  assert.equal((await call('GET', '/api/nope')).status, null);
});

test('actor row must match claims exactly', async () => {
  for (const patch of [{ id: 'u-other' }, { country_code: 'SA' }, { role: 'admin' },
                       { deleted_at: 'never' }]) {
    const { call } = await harness([{ m: 'FROM users WHERE id = ?',
      first: userRow(patch) }]);
    assert.equal((await call('POST', '/api/media/upload/intent',
      intentBody())).status, 401, JSON.stringify(patch));
  }
});

test('strict body: duplicate/proto keys, utf8, content-type, byte cap, coercions', async () => {
  const { call } = await harness();
  assert.equal((await call('POST', '/api/media/upload/intent',
    '{"kind":"image","kind":"image","mime_type":"image/webp","size_bytes":10}')).status, 400);
  assert.equal((await call('POST', '/api/media/upload/intent',
    '{"__proto__":{"x":1},' + JSON.stringify(intentBody()).slice(1))).status, 400);
  const badUtf8 = new Uint8Array([...new TextEncoder().encode('{"x":"'), 0xff,
    ...new TextEncoder().encode('"}')]);
  assert.equal((await call('POST', '/api/media/upload/intent', badUtf8)).status, 400);
  assert.equal((await call('POST', '/api/media/upload/intent', intentBody(),
    { headers: { 'content-type': 'text/plain' } })).status, 400);
  assert.equal((await call('POST', '/api/media/upload/intent',
    intentBody({ pad: 'é'.repeat(40000) }))).status, 400);
  assert.equal((await call('POST', '/api/media/upload/intent',
    intentBody({ kind: ' IMAGE ' }))).status, 400);
  assert.equal((await call('POST', '/api/media/upload/intent',
    intentBody({ width: null }))).status, 400);
});

test('country aliases are exact, never coerced, echoed or switched silently', async () => {
  const { call } = await harness();
  assert.equal((await call('POST', '/api/media/upload/intent',
    intentBody({ country: ['EG'] }))).status, 400);
  assert.equal((await call('POST', '/api/media/upload/intent',
    intentBody({ country_code: ' eg ' }))).status, 400);
  assert.equal((await call('POST', '/api/media/upload/intent',
    intentBody({ cc: null }))).status, 400);
  assert.equal((await call('POST', '/api/media/upload/intent',
    intentBody({ country: 'SA' }))).status, 409);
  const huge = await call('POST', '/api/media/upload/intent',
    intentBody({ country: 'X'.repeat(5000) }));
  assert.equal(huge.status, 400); assert.ok(huge.text.length < 1000);
  assert.equal((await call('GET', '/api/media/m-1?country=EG&country=EG')).status, 400);
  assert.equal((await call('GET', '/api/media/m-1?country=SA')).status, 409);
  assert.equal((await call('DELETE', '/api/media/m-1?country=SA')).status, 409);
  // cf.country is a detection hint, not an explicit choice: a
  // malformed ('sa' lowercase -- never coerced to SA) or unsupported
  // ('US') hint is ignored and the declared default (EG) serves,
  // exactly like canonical resolveCountry; only explicit country
  // aliases above fail closed.
  const malformedHint = await call('GET', '/api/media/m-1', undefined,
    { guest: true, cf: { country: 'sa' } });
  assert.equal(malformedHint.status, 200);
  assert.equal(malformedHint.headers['x-country-code'], 'EG');
  const unsupportedHint = await call('GET', '/api/media/m-1', undefined,
    { guest: true, cf: { country: 'US' } });
  assert.equal(unsupportedHint.status, 200);
  assert.equal(unsupportedHint.headers['x-country-code'], 'EG');
});

test('intent: foreign/garbage idempotency rows and fake write success rejected', async () => {
  const foreign = await harness([{ m: 'idempotency_key = ?',
    first: mediaRow({ country_code: 'SA', owner_id: 'u-sa', idempotency_key: 'key-1',
      r2_key: 'sa/media/listing/u-sa/m-1-main.webp', thumb_r2_key: null,
      thumb_mime_type: null, thumb_size_bytes: null }) }]);
  const r = await foreign.call('POST', '/api/media/upload/intent',
    intentBody({ idempotency_key: 'key-1' }));
  assert.ok(r.status >= 400); assert.ok(!r.text.includes('"SA"'));
  const noInsert = await harness([{ m: 'INSERT INTO media_assets',
    run: { meta: { changes: 0 } } }]);
  assert.equal((await noInsert.call('POST', '/api/media/upload/intent',
    intentBody())).status, 500);
  const noRefresh = await harness([{ m: 'UPDATE media_assets SET intent_expires_at',
    run: { meta: { changes: 0 } } }]);
  assert.equal((await noRefresh.call('POST', '/api/media/upload/intent',
    intentBody())).status, 500);
});

test('complete: strict id/country/head/write-result/reload', async () => {
  const { call } = await harness();
  assert.equal((await call('POST', '/api/media/upload/complete',
    { media_id: ' m-1 ' })).status, 400);
  assert.equal((await call('POST', '/api/media/upload/complete',
    { media_id: 'm-1', cc: 'SA' })).status, 409);
  assert.equal((await call('POST', '/api/media/upload/complete',
    { media_id: 'm-1', country: 'EG', country_code: 'SA' })).status, 400);
  const garbageExpiry = await harness([{ m: 'FROM media_assets WHERE id = ?',
    first: mediaRow({ status: 'uploading', intent_expires_at: 'never' }) }]);
  assert.ok((await garbageExpiry.call('POST', '/api/media/upload/complete',
    { media_id: 'm-1' })).status >= 400);
  const noUpdate = await harness([
    { m: "SET status = 'ready'", run: { meta: { changes: 0 } } },
    { m: 'FROM media_assets WHERE id = ?', first: mediaRow({ status: 'uploading' }) }]);
  assert.equal((await noUpdate.call('POST', '/api/media/upload/complete',
    { media_id: 'm-1' })).status, 500);
});

test('read/delete: garbage rows, foreign keys, huge/traversal ids, fake delete', async () => {
  const big = await harness([{ m: 'FROM media_assets WHERE id = ?',
    first: mediaRow({ size_bytes: 10n }) }]);
  assert.ok((await big.call('GET', '/api/media/m-1')).status >= 400);
  const foreignThumb = await harness([{ m: 'FROM media_assets WHERE id = ?',
    first: mediaRow({ thumb_r2_key: 'sa/media/listing/u-eg/m-1-thumb.webp' }) }]);
  const r = await foreignThumb.call('GET', '/api/media/m-1');
  assert.ok(r.status >= 400 || !r.text.includes('sa/media'));
  const { call, binds } = await harness();
  assert.equal((await call('GET', '/api/media/' + 'x'.repeat(5000))).status, 400);
  assert.equal((await call('GET', '/api/media/..%2Fsa')).status, 400);
  assert.ok(!binds.some(([, a]) => a.some((v) => typeof v === 'string' && v.length > 1000)));
  const noDelete = await harness([{ m: "SET status = 'deleted'",
    run: { meta: { changes: 0 } } }]);
  assert.equal((await noDelete.call('DELETE', '/api/media/m-1')).status, 500);
});

test('storage garbage never fabricated; cloudinary route gone', async () => {
  const usage = await harness([{ m: 'COUNT(*) AS objects',
    first: { objects: '3', bytes: 10n } }]);
  assert.equal((await usage.call('GET', '/api/media/storage/status')).status, 500);
  const { call } = await harness();
  assert.ok([404, null].includes((await call('GET',
    '/api/cloudinary/signature?scope=listing&scope=chat')).status));
  assert.ok([404, null].includes(
    (await call('GET', '/api/cloudinary/signature?country=SA')).status));
});

test('cleanup: malformed body, aliases, foreign keys, confirm, log strictness', async () => {
  const { call, deletes } = await harness();
  assert.equal((await call('POST', '/api/admin/media-cleanup/scan?country=EG',
    '{bad json', { admin: true })).status, 400);
  assert.equal((await call('POST', '/api/admin/media-cleanup/delete',
    { country: ['EG'] }, { admin: true })).status, 400);
  assert.equal((await call('POST', '/api/admin/media-cleanup/delete',
    { cc: 'EG' }, { admin: true })).status, 200);
  assert.equal((await call('POST', '/api/admin/media-cleanup/delete?country=SA',
    { country: 'EG' }, { admin: true })).status, 400);
  const dry = await call('POST', '/api/admin/media-cleanup/delete?country=EG',
    { confirm: 'true' }, { admin: true });
  assert.equal(dry.body.dry_run, true); assert.equal(deletes.length, 0);
  assert.equal((await call('GET',
    '/api/admin/media-cleanup/log?country=EG&limit=10abc', undefined,
    { admin: true })).status, 400);
  const foreignLog = await harness([{ m: 'FROM media_cleanup_log', all: { results: [
    { id: 'l1', country_code: 'SA', actor_id: 'x', action: 'scan', dry_run: 1,
      expired_intents: 1, orphan_keys: 1, deleted_objects: 0, freed_bytes: 0,
      created_at: NOW }] } }]);
  assert.equal((await foreignLog.call('GET',
    '/api/admin/media-cleanup/log?country=EG', undefined, { admin: true })).status, 500);
  const noLog = await harness([{ m: 'INSERT INTO media_cleanup_log',
    run: { meta: { changes: 0 } } }]);
  assert.equal((await noLog.call('POST', '/api/admin/media-cleanup/scan?country=EG',
    {}, { admin: true })).status, 500);
});

test('og: huge id and foreign thumb never redirect', async () => {
  const { call } = await harness();
  assert.equal((await call('GET', '/api/og/listing/' + 'x'.repeat(5000),
    undefined, { guest: true })).status, 400);
  const foreign = await harness([{ m: 'JOIN listings l', first: {
    r2_key: 'eg/media/listing/u-eg/m-1-main.webp',
    thumb_r2_key: 'sa/media/listing/u-eg/m-1-thumb.webp' } }]);
  assert.equal((await foreign.call('GET', '/api/og/listing/l-eg-1', undefined,
    { guest: true })).status, 404);
});
