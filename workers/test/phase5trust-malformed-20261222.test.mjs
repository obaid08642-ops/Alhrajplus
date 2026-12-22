// Malformed-input regression tests for workers/src/phase5-trust.ts
// (2026-12-22). Malformed path/body ids and country switches fail
// closed; bidi/control text is never stored; valid flows keep
// working. Direct classifieds only; no payment/escrow surface.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  handlePhase5TrustRoute, PHASE5_TRUST_ROUTES, fraudScore, trustScore,
  FRAUD_ALERT_THRESHOLD,
} from '../src/phase5-trust.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-phase5trust-malformed';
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
      _sql: sql, _values: values,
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
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      return out;
    },
  };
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
    '0017_phase4_assist.sql', '0018_phase5_coins.sql', '0019_phase5_trust.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc] of [['cat-eg', 'EG'], ['cat-sa', 'SA']]) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, 'cars', 'سيارات', now, now);
  }
  for (const [id, cc, slug] of [['city-cairo', 'EG', 'cairo'], ['city-riyadh', 'SA', 'riyadh']]) {
    ins("INSERT INTO locations (id,country_code,level,slug,name_ar,created_at,updated_at) VALUES (?,?,'adm2',?,?,?,?)",
      id, cc, slug, slug, now, now);
  }
  const old = now - 400 * 86400_000;
  const users = [
    ['seller-eg', 'EG', old], ['buyer-eg', 'EG', old], ['buyer-eg2', 'EG', old],
    ['buyer-eg3', 'EG', old], ['bad-eg', 'EG', now],
    ['seller-sa', 'SA', old], ['buyer-sa', 'SA', old],
  ];
  users.forEach(([id, cc, created], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,phone_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@example.invalid`, `+20100000050${i}`, now, now, created, now);
  });
  const listing = (id, cc, seller, title, status = 'active', created = old) => {
    ins(
      'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,' +
      'description,title_norm,desc_norm,price_minor,currency_code,price_type,status,' +
      'attrs_json,sort_at,published_at,expires_at,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, cc, seller, cc === 'EG' ? 'cat-eg' : 'cat-sa',
      cc === 'EG' ? 'city-cairo' : 'city-riyadh', id, title, 'وصف',
      normalizeArabic(title), 'وصف', 50000000, cc === 'EG' ? 'EGP' : 'SAR',
      'fixed', status, '{}', now, now, now + 86400_000, created, now,
    );
  };
  listing('lst-eg-1', 'EG', 'seller-eg', 'النترا مصرية');
  listing('lst-eg-sold', 'EG', 'seller-eg', 'سيراتو مباعة', 'sold');
  listing('lst-eg-rejected', 'EG', 'seller-eg', 'إعلان مرفوض', 'rejected');
  listing('lst-sa-1', 'SA', 'seller-sa', 'كامري سعودية');
  for (let i = 0; i < 6; i += 1) listing(`lst-bad-${i}`, 'EG', 'bad-eg', 'ايفون رخيص جدا', 'active', now);
  ins('INSERT INTO listing_comments (id,listing_id,country_code,author_id,body,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'cmt-1', 'lst-eg-1', 'EG', 'buyer-eg2', 'تعليق', 'visible', now, now);
  ins('INSERT INTO listing_questions (id,listing_id,country_code,asker_id,question,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'q-1', 'lst-eg-1', 'EG', 'buyer-eg2', 'سؤال؟', 'visible', now, now);
  ins('INSERT INTO seller_ratings (id,country_code,seller_id,buyer_id,listing_id,stars,body,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'rate-1', 'EG', 'seller-eg', 'buyer-eg', 'lst-eg-sold', 5, 'تمام', 'visible', now, now);
  for (let i = 0; i < 5; i += 1) {
    ins('INSERT INTO chat_block_events (id,country_code,sender_id,receiver_id,codes_json,text_hash,created_at) VALUES (?,?,?,?,?,?,?)',
      `guard-${i}`, 'EG', 'bad-eg', 'buyer-eg', '["phone"]', `hash-${i}`, now);
  }
  return { db, now };
}

function makeEnv(db) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
}
async function mintSession(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role: 'user', sid }, KEY, { nowMs: now });
  try {
    currentDb?.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'),
      now, now, now + 86400000);
  } catch { /* ghost user fails closed */ }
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
  handlePhase5TrustRoute(req(path, init), env, new URL(`https://api.invalid${path}`));
const bodyOf = async (res) => ({ status: res.status, body: await res.json() });
const count = (db, sql, ...v) => db.prepare(sql).get(...v).n;

test('malformed path/body ids fail closed, valid seller trust works', async () => {
  const { db } = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  for (const [path, method] of [
    ['/api/sellers/%20seller-eg%20/trust', 'GET'],
    [`/api/support/tickets/ab${encodeURIComponent(BIDI)}cd`, 'GET'],
    ['/api/waitlist/wl%201', 'DELETE'],
  ]) {
    const res = await call(env, path, { method, headers: buyer });
    assert.equal(res.status, 404, path);
  }
  const badTarget = await bodyOf(await call(env, '/api/reports',
    jsonInit(buyer, { target_type: 'listing', target_id: `lst${BIDI}1` })));
  assert.equal(badTarget.status, 422);
  const badClient = await bodyOf(await call(env, '/api/support/tickets',
    jsonInit(buyer, { subject: 's', message: 'm', client_id: '../x' })));
  assert.equal(badClient.status, 422);
  const ok = await bodyOf(await call(env, '/api/sellers/seller-eg/trust?country=EG'));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.seller_id, 'seller-eg');
});

test('country aliases/query/repeated mismatch is 409, huge not echoed', async () => {
  const { db } = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const alias = await bodyOf(await call(env, '/api/reports',
    jsonInit(buyer, { target_type: 'listing', target_id: 'lst-eg-1', country: 'SA' })));
  assert.equal(alias.status, 409);
  const query = await bodyOf(await call(env,
    '/api/listings/lst-eg-rejected/appeal?country_code=SA',
    jsonInit(buyer, { reason: 'please' })));
  assert.equal(query.status, 409);
  const repeated = await bodyOf(await call(env,
    '/api/reports/mine?country_code=EG&country_code=SA', { headers: buyer }));
  assert.equal(repeated.status, 409);
  const huge = await call(env, '/api/reports',
    jsonInit(buyer, { target_type: 'listing', target_id: 'lst-eg-1',
      country_code: 'x'.repeat(5000) }));
  assert.equal(huge.status, 400);
  assert.ok((await huge.text()).length < 500);
  const guestConflict = await bodyOf(await call(env, '/api/contact?country_code=EG',
    jsonInit({ 'content-type': 'application/json' },
      { name: 'N', email: 'a@b.co', message: 'hi', country_code: 'SA' })));
  assert.equal(guestConflict.status, 400);
});

test('bidi/control text never stored; email bidi rejected', async () => {
  const { db } = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const report = await bodyOf(await call(env, '/api/reports',
    jsonInit(buyer, { target_type: 'listing', target_id: 'lst-eg-1',
      reason: 'spam', details: `bad${BIDI}thing` })));
  assert.equal(report.status, 200);
  assert.ok(!report.body.details.includes(BIDI));
  const stored = db.prepare('SELECT details FROM reports').get();
  assert.ok(!stored.details.includes(BIDI));
  const contact = await bodyOf(await call(env, '/api/contact',
    jsonInit({ 'content-type': 'application/json' },
      { name: 'N', email: `a${BIDI}@b.co`, message: 'hi' })));
  assert.equal(contact.status, 422);
});

test('valid report/ticket/waitlist flows still work end to end', async () => {
  const { db } = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const ticket = await bodyOf(await call(env, '/api/support/tickets',
    jsonInit(buyer, { subject: 'Help', message: 'hi there', client_id: 'client-1' })));
  assert.equal(ticket.status, 200);
  assert.equal(ticket.body.deduplicated, false);
  const reply = await bodyOf(await call(env,
    `/api/support/tickets/${ticket.body.id}/replies`,
    jsonInit(buyer, { message: 'more' })));
  assert.equal(reply.status, 200);
  const waitlist = await bodyOf(await call(env, '/api/waitlist',
    jsonInit(buyer, { category: 'cars', city: 'Cairo', keywords: ['car'] })));
  assert.equal(waitlist.status, 200);
  const del = await bodyOf(await call(env, `/api/waitlist/${waitlist.body.id}`,
    { method: 'DELETE', headers: buyer }));
  assert.equal(del.status, 200);
  const delAgain = await bodyOf(await call(env, `/api/waitlist/${waitlist.body.id}`,
    { method: 'DELETE', headers: buyer }));
  assert.equal(delAgain.status, 404);
});

test('pure scoring null/huge contained and bounded', () => {
  assert.equal(fraudScore(null).score, fraudScore({}).score);
  assert.equal(trustScore(null).score, 0);
  const huge = fraudScore({ accountAgeDays: 1e308, openReports: 1e308 });
  assert.ok(huge.score <= 100);
  assert.ok(!JSON.stringify(huge).includes('e+308'));
});

test('body byte cap and repeated paging params fail closed', async () => {
  const { db } = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const big = await call(env, '/api/contact', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'N', email: 'a@b.co', message: 'hi',
      pad: '\u0639'.repeat(70000) }),
  });
  assert.equal(big.status, 400);
  const paging = await bodyOf(await call(env,
    '/api/reports/mine?limit=5&limit=garbage', { headers: buyer }));
  assert.equal(paging.status, 422);
});
