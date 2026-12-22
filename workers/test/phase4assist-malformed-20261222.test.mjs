// Malformed-input regression tests for workers/src/phase4-assist.ts
// (2026-12-22). Bad credentials never downgrade to guest on any
// route; country aliases (body + query) cannot bypass isolation;
// malformed ids/lang/limit/duplicate params fail closed; valid
// guest/owner flows keep working. Honest 501, nothing persisted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase4AssistRoute } from '../src/phase4-assist.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-phase4assist-malformed';
const BIDI = '\u202e';
const req = (path, init) => new Request(`https://api.invalid${path}`, init);

function d1Shim(db) {
  const wrapStmt = (sql) => {
    const stmt = db.prepare(sql);
    const wrap = (values) => ({
      bind: (...more) => wrap([...values, ...more]),
      async all() {
        return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) };
      },
      async first() {
        const row = stmt.get(...values.map((v) => v ?? null));
        return row ? { ...row } : null;
      },
      async run() {
        const info = stmt.run(...values.map((v) => v ?? null));
        return { meta: { changes: Number(info.changes) } };
      },
    });
    return wrap([]);
  };
  return { prepare: wrapStmt };
}

let currentDb = null;
function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0003_apple_native_replay.sql', '0004_phase2_listings.sql',
    '0005_phase2_engagement.sql', '0006_phase2_discovery.sql',
    '0007_phase2_social.sql', '0008_phase2_jobs.sql',
    '0009_phase2_groupa.sql', '0010_phase2_groupb.sql',
    '0011_phase2_groupc.sql', '0012_gap_review.sql', '0013_phase3_media.sql',
    '0014_phase4_chat_auctions_calls.sql',
    '0015_phase4_offers_viewings_deals.sql', '0016_phase4_trade.sql',
    '0017_phase4_assist.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc, phone] of [['buyer-eg', 'EG', '+201000000401'], ['buyer-sa', 'SA', '+966500000401']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@example.invalid`, phone, now, now, now);
  }
  ins('INSERT INTO ai_assistant_messages (id,country_code,session_id,user_id,role,text,seq,created_at) VALUES (?,?,?,?,?,?,?,?)',
    'm1', 'EG', 'anon-sess', null, 'user', 'سؤال', 1, now);
  ins('INSERT INTO ai_assistant_messages (id,country_code,session_id,user_id,role,text,seq,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'm2', 'EG', 'expired-bound', 'buyer-eg', 'user', 'قديم', 1, now, now - 1000);
  return { db, now };
}
const makeEnv = (db) => ({ DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' });
async function auth(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'),
    now, now, now + 86400000);
  return { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
}
const call = (env, path, init) =>
  handlePhase4AssistRoute(req(path, init), env, new URL(`https://api.invalid${path}`));
const bodyOf = async (res) => ({ status: res.status, body: await res.json() });
const jsonInit = (headers, body, method = 'POST') =>
  ({ method, headers, body: JSON.stringify(body) });
const BAD = { authorization: 'Bearer not-a-real-token', 'content-type': 'application/json' };

test('bad credentials never downgrade: invalid body / missing session still 401', async () => {
  const { db } = makeDb(); const env = makeEnv(db);
  assert.equal((await bodyOf(await call(env, '/api/ai/assistant',
    jsonInit(BAD, { message: '' })))).status, 401);
  assert.equal((await bodyOf(await call(env, '/api/ai/assistant/history',
    { headers: BAD }))).status, 401);
  assert.equal((await bodyOf(await call(env,
    '/api/ai/assistant/history?session_id=' + 'x'.repeat(121),
    { headers: BAD }))).status, 401);
  // Guest missing-session contract is unchanged.
  const guest = await bodyOf(await call(env, '/api/ai/assistant/history'));
  assert.deepEqual(guest.body, []);
});

test('country aliases in body and query cannot bypass isolation', async () => {
  const { db } = makeDb(); const env = makeEnv(db);
  const eg = await auth('buyer-eg', 'EG');
  for (const body of [
    { message: 'hi', country: 'SA' },
    { message: 'hi', cc: 'SA' },
    { message: 'hi', country_code: { x: 'EG' } },
  ]) {
    const r = await bodyOf(await call(env, '/api/ai/assistant', jsonInit(eg, body)));
    assert.ok(r.status === 409 || r.status === 400, JSON.stringify(body));
  }
  assert.equal((await bodyOf(await call(env, '/api/ai/assistant?country=SA',
    jsonInit(eg, { message: 'hi' })))).status, 409);
  assert.equal((await bodyOf(await call(env,
    '/api/ai/assistant/history?session_id=anon-sess&country=SA',
    { headers: eg }))).status, 409);
  // Guest conflict + unsupported query country fail closed, bounded echo.
  assert.equal((await bodyOf(await call(env, '/api/ai/assistant',
    jsonInit({ 'content-type': 'application/json' },
      { message: 'hi', country_code: 'EG', country: 'SA' })))).status, 400);
  const huge = await bodyOf(await call(env,
    '/api/ai/assistant/history?session_id=anon-sess&country=' + 'X'.repeat(400) + '&cc=SA'));
  assert.equal(huge.status, 400);
  assert.ok(JSON.stringify(huge.body).length < 250);
});

test('malformed message/session/lang/limit/duplicate params fail closed', async () => {
  const { db } = makeDb(); const env = makeEnv(db);
  const guest = { 'content-type': 'application/json' };
  for (const body of [
    { message: BIDI + BIDI },
    { message: 'hi', session_id: '' },
    { message: 'hi', session_id: ' sess-1 ' },
    { message: 'hi', session_id: 'a/b' },
    { message: 'hi', lang: ' ar ' },
  ]) {
    assert.equal((await bodyOf(await call(env, '/api/ai/assistant',
      jsonInit(guest, body)))).status, 422, JSON.stringify(body));
  }
  for (const qs of [
    '?session_id=%20anon-sess%20',
    '?session_id=a&session_id=b',
    '?session_id=anon-sess&limit=0x10',
    '?session_id=anon-sess&limit=1e2',
    '?session_id=anon-sess&limit=',
    '?session_id=anon-sess&limit=5&limit=6',
  ]) {
    assert.equal((await bodyOf(await call(env,
      `/api/ai/assistant/history${qs}`))).status, 422, qs);
  }
});

test('valid guest/owner flows unchanged; expired bound row binds nobody', async () => {
  const { db } = makeDb(); const env = makeEnv(db);
  const guest = await bodyOf(await call(env, '/api/ai/assistant',
    jsonInit({ 'content-type': 'application/json' },
      { message: 'ازيك؟', lang: 'ar', session_id: 'sess-1' })));
  assert.equal(guest.status, 501);
  assert.equal(guest.body.configured, false);
  const hist = await bodyOf(await call(env,
    '/api/ai/assistant/history?session_id=anon-sess&country_code=EG&limit=999'));
  assert.equal(hist.status, 200);
  assert.deepEqual(hist.body.map((m) => m.text), ['سؤال']);
  // Expired account-bound row: guest is no longer 403-blocked, and
  // the expired row itself stays invisible.
  const expired = await bodyOf(await call(env,
    '/api/ai/assistant/history?session_id=expired-bound&country_code=EG'));
  assert.equal(expired.status, 200);
  assert.deepEqual(expired.body, []);
  const del = await bodyOf(await call(env,
    '/api/ai/assistant/history?session_id=anon-sess&country_code=EG',
    { method: 'DELETE' }));
  assert.deepEqual(del.body, { success: true, deleted: 1, session_id: 'anon-sess' });
});
