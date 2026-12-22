// Malformed-input regression tests for workers/src/http.ts and
// workers/src/mfa-gate.ts (2026-12-22). env.ts is a pure type module
// (no runtime exports) and is covered by tsc only.
// Node >= 22 strips erasable TS types, so the .ts sources import directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  json, jsonNoStore, errorJson, notFound, methodNotAllowed, notImplemented,
} from '../src/http.ts';
import { mfaEnabledFor, mfaGateResponse, mfaGateBody, handleMfaLoginVerify }
  from '../src/mfa-gate.ts';

const KEY = 'k'.repeat(40);
const MFA_KEY = Buffer.alloc(32, 7).toString('base64');
const fakeDb = (first) => ({
  prepare: () => ({
    bind() { return this; },
    first: async () => first,
    all: async () => ({ results: [] }),
    run: async () => ({ meta: { changes: 1 } }),
  }),
});
const env = (db, over = {}) => ({
  DB: db, SESSION_SIGNING_KEY: KEY, MFA_ENCRYPTION_KEY: MFA_KEY, ...over,
});
const req = (body) => new Request('http://x/api/auth/mfa/login/verify', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

test('json malformed status answers generic 500, never throws', () => {
  for (const s of [NaN, 99, 600, 200.5, '200', null, Infinity]) {
    assert.equal(json({ a: 1 }, s).status, 500);
  }
});

test('json null-body statuses answer empty, never throw', async () => {
  assert.equal(await json({ a: 1 }, 204).text(), '');
  assert.equal(json({ a: 1 }, 304).status, 304);
});

test('json unserializable data answers 500 without leaking', async () => {
  const circ = {}; circ.self = circ;
  for (const d of [{ n: 1n }, circ, { toJSON() { throw new Error('secret'); } }]) {
    const r = json(d);
    assert.equal(r.status, 500);
    assert.ok(!(await r.text()).includes('secret'));
  }
  assert.equal(await json(undefined).text(), 'null');
});

test('json headers cannot override content-type or smuggle framing', () => {
  const r = json({ a: 1 }, 200, {
    'content-type': 'text/html', 'content-length': '1', 'set-cookie': 'x=y',
    'x-good': 'yes', 'x-bad': 'a\r\nInjected: 1',
  });
  assert.ok(r.headers.get('content-type').includes('application/json'));
  assert.equal(r.headers.get('content-length'), null);
  assert.equal(r.headers.get('set-cookie'), null);
  assert.equal(r.headers.get('x-good'), 'yes');
  assert.equal(r.headers.get('injected'), null);
});

test('json throwing header getter drops only its header', () => {
  const evil = { 'x-good': 'yes' };
  Object.defineProperty(evil, 'x-throw', {
    enumerable: true, get() { throw new Error('boom'); },
  });
  assert.equal(json({ a: 1 }, 200, evil).headers.get('x-good'), 'yes');
});

test('errorJson extra cannot override detail/code; status fails to 500', async () => {
  const body = await errorJson(400, 'real', 'real_code', { detail: 'fake', code: 'fake' }).json();
  assert.equal(body.detail, 'real');
  assert.equal(body.code, 'real_code');
  assert.equal(errorJson(200, 'x', 'x').status, 500);
  assert.equal(errorJson(NaN, 'x', 'x').status, 500);
});

test('notFound/methodNotAllowed/notImplemented sanitize reflection', async () => {
  const nf = await notFound('/' + 'a'.repeat(100000) + '\u202e').text();
  assert.ok(nf.length < 3000 && !nf.includes('\u202e'));
  assert.equal(methodNotAllowed(['GET', 'GET', 'POST\r\nInjected: 1']).headers.get('allow'), 'GET');
  assert.equal(methodNotAllowed('GET').status, 405);
  const ni = await notImplemented(NaN, 'x'.repeat(100000)).text();
  assert.ok(ni.length < 1000);
});

test('valid http behavior unchanged', async () => {
  assert.equal(await json({ a: 1 }, 201).text(), '{"a":1}');
  assert.equal(jsonNoStore({ a: 1 }).headers.get('cache-control'), 'no-store');
  assert.equal(methodNotAllowed(['GET', 'HEAD']).headers.get('allow'), 'GET, HEAD');
  assert.deepEqual(await notImplemented(1, 'route_not_migrated').json(),
    { detail: 'not_implemented', code: 'not_implemented', phase: 1, feature: 'route_not_migrated' });
});

test('mfaEnabledFor fails closed on malformed row/db/user', async () => {
  assert.equal(await mfaEnabledFor(fakeDb(null), 'user-1'), false);
  assert.equal(await mfaEnabledFor(fakeDb({ enabled_at: null }), 'user-1'), false);
  assert.equal(await mfaEnabledFor(fakeDb({ enabled_at: 123 }), 'user-1'), true);
  assert.equal(await mfaEnabledFor(fakeDb(undefined), 'user-1'), true);
  assert.equal(await mfaEnabledFor(fakeDb({}), 'user-1'), true);
  assert.equal(await mfaEnabledFor(null, 'user-1'), true);
  assert.equal(await mfaEnabledFor(fakeDb(null), ''), true);
});

test('mfaGateResponse malformed user answers 503, never null', async () => {
  const db = fakeDb(null);
  for (const u of [null, {}, { id: 42 }, { id: '' }, Object.create({ id: 'user-1' })]) {
    const r = await mfaGateResponse(env(db), db, u);
    assert.equal(r.status, 503);
  }
  assert.equal(await mfaGateResponse(env(db), db, { id: 'user-1' }), null);
});

test('mfaGateBody 503 is unambiguous in-band', async () => {
  const db = fakeDb({ enabled_at: 123 });
  const body = await mfaGateBody(env(db, { SESSION_SIGNING_KEY: 'short' }), db, { id: 'user-1' });
  assert.equal(body.ok, false);
  assert.equal(body.status, 503);
  assert.notEqual(body.mfa_required, true);
});

test('verify rejects short/padded signing key with 503', async () => {
  const db = fakeDb(null);
  for (const k of ['short', 'k'.repeat(31) + ' ']) {
    const r = await handleMfaLoginVerify(
      req({ challenge_token: 't', code: '123456' }),
      env(db, { SESSION_SIGNING_KEY: k }),
    );
    assert.equal(r.status, 503);
  }
});

test('verify rejects oversized and malformed bodies with 400', async () => {
  const db = fakeDb(null);
  const big = JSON.stringify({ challenge_token: 'x'.repeat(70000), code: '123456' });
  assert.equal((await handleMfaLoginVerify(req(big), env(db))).status, 400);
  assert.equal((await handleMfaLoginVerify(req('not json'), env(db))).status, 400);
  assert.equal((await handleMfaLoginVerify(req('[1,2]'), env(db))).status, 400);
});

test('verify invalid challenge token answers 401', async () => {
  const db = fakeDb(null);
  const r = await handleMfaLoginVerify(
    req({ challenge_token: 'mfa1.invalid.token', code: '123456' }), env(db));
  assert.equal(r.status, 401);
});
