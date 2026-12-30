// Phase 4 remainder group C gate tests, integrated: AI assistant
// only (honest 501). The 7 duplicated routes belong to groups A/B
// and are tested there; here they must pass through (null).
// Real SQLite + real migrations (0001->0013 + 0016) + D1 shim.
// Adversarial EG+SA isolation, guest rules and dedupe throughout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { handlePhase4AssistRoute, PHASE4_ASSIST_ROUTES } from '../src/phase4-assist.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-phase4-assist-assist';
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
      _sql: sql,
      _values: values,
    });
    return wrap([]);
  };
  return {
    prepare: wrapStmt,
    async batch(statements) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const stmt of statements) out.push(await stmt.run());
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return out;
    },
  };
}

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
    '0011_phase2_groupc.sql', '0012_gap_review.sql', '0026_locations_completeness.sql', '0013_phase3_media.sql',
    '0014_phase4_chat_auctions_calls.sql',
    '0015_phase4_offers_viewings_deals.sql', '0016_phase4_trade.sql',
    '0017_phase4_assist.sql', '0020_phase5_admin.sql',
    '0061_ai_usage_quota_idempotency.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc] of [['cat-eg-cars', 'EG'], ['cat-sa-cars', 'SA']]) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, 'cars', 'سيارات', now, now);
  }
  for (const [id, cc, slug, name] of [
    ['city-cairo', 'EG', 'cairo', 'القاهرة'], ['city-riyadh', 'SA', 'riyadh', 'الرياض'],
  ]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, name, now, now);
  }
  const users = [
    ['seller-eg', 'EG'], ['buyer-eg', 'EG'], ['buyer-eg2', 'EG'],
    ['follower-eg', 'EG'], ['seller-sa', 'SA'], ['buyer-sa', 'SA'],
  ];
  users.forEach(([id, cc], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@example.invalid`, `+20100000040${i}`, now, now, now);
  });
  const listing = (id, cc, seller, cat, city, title, currency) => {
    ins(
      'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,' +
      'description,title_norm,desc_norm,price_minor,currency_code,price_type,status,' +
      'attrs_json,sort_at,published_at,expires_at,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, cc, seller, cat, city, id, title, 'وصف', normalizeArabic(title), 'وصف',
      50000000, currency, 'fixed', 'active', '{}', now, now,
      now + 86400_000, now, now,
    );
  };
  listing('lst-eg-1', 'EG', 'seller-eg', 'cat-eg-cars', 'city-cairo', 'النترا مصرية', 'EGP');
  listing('lst-eg-2', 'EG', 'seller-eg', 'cat-eg-cars', 'city-cairo', 'سيراتو مصرية', 'EGP');
  listing('lst-sa-1', 'SA', 'seller-sa', 'cat-sa-cars', 'city-riyadh', 'كامري سعودية', 'SAR');
  return { db, now };
}

function makeEnv(db) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
}
// Real sessions only (main #337): sid claim backed by a live
// sessions row, exactly like login; ghost users fail closed.
let currentDb = null;
async function mintSession(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country, role: 'user', sid }, KEY, { nowMs: now });
  try {
    currentDb?.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok),
      await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  } catch { /* ghost user: no session row, auth must fail closed */ }
  return tok;
}
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
  'content-type': 'application/json',
});
const jsonInit = (headers, body, method = 'POST') => ({
  method, headers, body: JSON.stringify(body),
});
const call = (env, path, init) =>
  handlePhase4AssistRoute(req(path, init), env, new URL(`https://api.invalid${path}`));
const bodyOf = async (res) => ({ status: res.status, body: await res.json() });
const count = (db, sql, ...v) => db.prepare(sql).get(...v).n;

test('route list is exactly the 3 AI contract routes', () => {
  assert.equal(PHASE4_ASSIST_ROUTES.length, 3);
  assert.equal(new Set(PHASE4_ASSIST_ROUTES).size, 3);
});

test('AI assistant: honest 501 configured:false, guest ok, bad creds 401, nothing written', async () => {
  const { db } = makeDb();
  const env = makeEnv(db);
  const guest = await bodyOf(await call(env, '/api/ai/assistant',
    jsonInit({ 'content-type': 'application/json' }, { message: 'ازيك؟', lang: 'ar' })));
  assert.equal(guest.status, 501);
  assert.equal(guest.body.code, 'provider_not_configured');
  assert.equal(guest.body.configured, false);
  assert.equal(guest.body.feature, 'ai_assistant');
  assert.equal('reply' in guest.body, false);
  const authed = await bodyOf(await call(env, '/api/ai/assistant',
    jsonInit(await auth('buyer-eg', 'EG'), { message: 'hello' })));
  assert.equal(authed.status, 501);
  assert.equal(authed.body.configured, false);
  const badCreds = await bodyOf(await call(env, '/api/ai/assistant',
    jsonInit({ authorization: 'Bearer junk', 'content-type': 'application/json' },
      { message: 'hello' })));
  assert.equal(badCreds.status, 401);
  const invalidMsg = await bodyOf(await call(env, '/api/ai/assistant',
    jsonInit({ 'content-type': 'application/json' }, { message: '  ' })));
  assert.equal(invalidMsg.status, 422);
  const switchCc = await bodyOf(await call(env, '/api/ai/assistant',
    jsonInit(await auth('buyer-eg', 'EG'), { message: 'hi', country_code: 'SA' })));
  assert.equal(switchCc.status, 409);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM ai_assistant_messages'), 0);
});

test('AI history: owner-scoped, anon capability, country isolation, delete', async () => {
  const { db, now } = makeDb();
  const env = makeEnv(db);
  const ins = (id, cc, sid, uid, role, text, seq) => db.prepare(
    'INSERT INTO ai_assistant_messages (id,country_code,session_id,user_id,role,text,seq,created_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(id, cc, sid, uid, role, text, seq, now + seq);
  ins('m1', 'EG', 'anon-sess', null, 'user', 'سؤال', 1);
  ins('m2', 'EG', 'anon-sess', null, 'assistant', 'جواب', 2);
  ins('m3', 'EG', 'acct-sess', 'buyer-eg', 'user', 'خاص', 1);
  const anon = await bodyOf(await call(env,
    '/api/ai/assistant/history?session_id=anon-sess&country_code=EG'));
  assert.equal(anon.status, 200);
  assert.deepEqual(anon.body.map((m) => m.text), ['سؤال', 'جواب']);
  const foreign = await bodyOf(await call(env,
    '/api/ai/assistant/history?session_id=anon-sess&country_code=SA'));
  assert.deepEqual(foreign.body, []);
  const guestBound = await bodyOf(await call(env,
    '/api/ai/assistant/history?session_id=acct-sess&country_code=EG'));
  assert.equal(guestBound.status, 403);
  const otherBound = await bodyOf(await call(env,
    '/api/ai/assistant/history?session_id=acct-sess',
    { headers: await auth('buyer-eg2', 'EG') }));
  assert.equal(otherBound.status, 403);
  const owner = await bodyOf(await call(env,
    '/api/ai/assistant/history?session_id=acct-sess',
    { headers: await auth('buyer-eg', 'EG') }));
  assert.equal(owner.body.length, 1);
  const missing = await bodyOf(await call(env, '/api/ai/assistant/history'));
  assert.deepEqual(missing.body, []);
  const delMissing = await bodyOf(await call(env, '/api/ai/assistant/history',
    { method: 'DELETE' }));
  assert.equal(delMissing.status, 422);
  const del = await bodyOf(await call(env,
    '/api/ai/assistant/history?session_id=acct-sess',
    { method: 'DELETE', headers: await auth('buyer-eg', 'EG') }));
  assert.deepEqual(del.body, { success: true, deleted: 1, session_id: 'acct-sess' });
});

test('duplicated routes pass through to their single owners (A/B)', async () => {
  const { db } = makeDb();
  const env = makeEnv(db);
  const seller = await auth('seller-eg', 'EG');
  for (const [path, init] of [
    ['/api/listings/lst-eg-1/follower-offer', jsonInit(seller, {})],
    ['/api/listings/lst-eg-1/offer-to-interested', jsonInit(seller, {})],
    ['/api/listings/lst-eg-1/deal-confirmation', jsonInit(seller, {})],
    ['/api/listings/lst-eg-1/deal-receipt', jsonInit(seller, {})],
    ['/api/seller/bundle-preset', jsonInit(seller, {}, 'PUT')],
    ['/api/sellers/seller-eg/bundle-preset', { method: 'GET' }],
    ['/api/listings/lst-eg-1/inspection-template',
      { method: 'GET', headers: seller }],
  ]) {
    assert.equal(await call(env, path, init), null, path);
  }
});

test('AI assistant: Gemini wired when key configured, turn persisted owner-scoped', async () => {
  const { db } = makeDb();
  const env = { ...makeEnv(db), GEMINI_API_KEY: 'test-gemini-key' };
  const realFetch = globalThis.fetch;
  let seenUrl = ''; let seenKey = '';
  globalThis.fetch = async (url, init) => {
    seenUrl = String(url);
    seenKey = init.headers['x-goog-api-key'];
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'أهلًا بك، كيف أساعدك؟' }] } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    // Client-invented session id with no rows is replaced server-side.
    const guest = await bodyOf(await call(env, '/api/ai/assistant',
      jsonInit({ 'content-type': 'application/json' },
        { message: 'مرحبا', lang: 'ar', session_id: 'invented-id' })));
    assert.equal(guest.status, 200);
    assert.equal(guest.body.reply, 'أهلًا بك، كيف أساعدك؟');
    assert.match(guest.body.session_id, /^srv-/);
    assert.match(seenUrl, /gemini-2\.5-flash:generateContent$/);
    assert.equal(seenKey, 'test-gemini-key');
    assert.equal(count(db, 'SELECT COUNT(*) n FROM ai_assistant_messages'), 2);
    // Same session continues; history is readable via the issued id.
    const again = await bodyOf(await call(env, '/api/ai/assistant',
      jsonInit({ 'content-type': 'application/json' },
        { message: 'شكرا لك', session_id: guest.body.session_id })));
    assert.equal(again.status, 200);
    assert.equal(again.body.session_id, guest.body.session_id);
    const hist = await bodyOf(await call(env,
      `/api/ai/assistant/history?session_id=${guest.body.session_id}&country_code=EG`));
    assert.equal(hist.body.length, 4);
    // Authed caller never claims the anon session: it forks.
    const authed = await bodyOf(await call(env, '/api/ai/assistant',
      jsonInit(await auth('buyer-eg', 'EG'),
        { message: 'hi', session_id: guest.body.session_id })));
    assert.equal(authed.status, 200);
    assert.notEqual(authed.body.session_id, guest.body.session_id);
    // Provider failure is an honest 502 and writes nothing.
    globalThis.fetch = async () => new Response('nope', { status: 500 });
    const before = count(db, 'SELECT COUNT(*) n FROM ai_assistant_messages');
    const failed = await bodyOf(await call(env, '/api/ai/assistant',
      jsonInit({ 'content-type': 'application/json' }, { message: 'مرحبا مجددا' })));
    assert.equal(failed.status, 502);
    assert.equal(count(db, 'SELECT COUNT(*) n FROM ai_assistant_messages'), before);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('AI assistant: guest paid-provider quota is 5/min per IP', async () => {
  const { db } = makeDb();
  const env = { ...makeEnv(db), GEMINI_API_KEY: 'test-gemini-key' };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text: 'ok' }] } }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    const headers = {
      'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.9',
    };
    for (let i = 0; i < 5; i++) {
      const res = await bodyOf(await call(env, '/api/ai/assistant',
        jsonInit(headers, { message: `سؤال ${i}` })));
      assert.equal(res.status, 200);
    }
    const sixth = await bodyOf(await call(env, '/api/ai/assistant',
      jsonInit(headers, { message: 'سؤال زيادة' })));
    assert.equal(sixth.status, 429);
  } finally {
    globalThis.fetch = realFetch;
  }
});
