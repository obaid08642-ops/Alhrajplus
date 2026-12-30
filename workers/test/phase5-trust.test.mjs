// Phase 5 group B gate tests: trust/fraud/reports/support.
// Real SQLite + real migrations (0001->0019) + D1 shim. Adversarial
// EG+SA isolation, guest rules, dedupe, no-auto-ban throughout.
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

const KEY = 'test-signing-key-phase5-trust-trust-suite';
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
    '0011_phase2_groupc.sql', '0012_gap_review.sql', '0026_locations_completeness.sql', '0013_phase3_media.sql',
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
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, slug, now, now);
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

test('route list is 22 unique; blocks/cars-report/seller-analytics pass through', async () => {
  assert.equal(PHASE5_TRUST_ROUTES.length, 22);
  assert.equal(new Set(PHASE5_TRUST_ROUTES).size, 22);
  const { db } = makeDb();
  const env = makeEnv(db);
  for (const [path, init] of [
    ['/api/blocks/seller-eg', jsonInit({}, {})],
    ['/api/blocks/seller-eg/status', {}],
    ['/api/cars/car-1/report', {}],
    ['/api/seller/analytics', {}],
    ['/api/admin/reports', {}],
    ['/api/coins/me', {}],
  ]) assert.equal(await call(env, path, init), null, path);
});

test('fraudScore/trustScore pure: explained, capped, never auto-bans', () => {
  const clean = fraudScore({ accountAgeDays: 400 });
  assert.equal(clean.score, 0);
  assert.equal(clean.alert, false);
  assert.deepEqual(clean.reasons, []);
  const dirty = fraudScore({
    accountAgeDays: 0, openReports: 9, actionedReports: 9, distinctReporters: 5,
    guardBlocks30d: 9, listingsLast24h: 30, listingsLastHour: 9,
    duplicateListings: 9, blocksReceived: 9,
  });
  assert.equal(dirty.score, 100);
  assert.equal(dirty.level, 'high');
  assert.equal(dirty.alert, true);
  assert.equal(dirty.threshold, FRAUD_ALERT_THRESHOLD);
  assert.equal(dirty.auto_action, 'none');
  assert.ok(dirty.reasons.length >= 8);
  assert.ok(dirty.reasons.every((r) => r.points > 0 && r.detail.length > 0));
  assert.equal(fraudScore({ accountAgeDays: -5, openReports: NaN }).score, 20);
  const trust = trustScore({
    accountAgeDays: 400, emailVerified: true, phoneVerified: true,
    kycVerified: false, ratingAvg: 5, ratingCount: 10, soldCount: 5,
    activeCount: 5, vouchesReceived: 5, openReports: 1,
  });
  assert.ok(trust.score > 50 && trust.score <= 100);
  assert.ok(trust.factors.some((f) => f.key === 'open_reports' && f.impact === -10));
  assert.ok(!trust.factors.some((f) => f.key === 'kyc_verified'));
  const withKyc = trustScore({ kycVerified: true });
  assert.equal(withKyc.score, 0); // S09 identity legally blocked, no points
});

test('reports: auth, dedupe, own/cross-country/invalid, mine isolation', async () => {
  const { db } = makeDb();
  const env = makeEnv(db);
  const guest = await bodyOf(await call(env, '/api/reports',
    jsonInit({ 'content-type': 'application/json' },
      { target_type: 'listing', target_id: 'lst-eg-1', reason: 'scam' })));
  assert.equal(guest.status, 401);
  const buyer = await auth('buyer-eg', 'EG');
  const created = await bodyOf(await call(env, '/api/reports',
    jsonInit(buyer, { target_type: 'listing', target_id: 'lst-eg-1', reason: 'scam', details: 'نصب' })));
  assert.equal(created.status, 200);
  assert.equal(created.body.success, true);
  assert.equal(created.body.status, 'received');
  assert.equal(created.body.severity, 'high');
  assert.ok(created.body.sla_due_at);
  const dupe = await bodyOf(await call(env, '/api/reports',
    jsonInit(buyer, { target_type: 'listing', target_id: 'lst-eg-1', reason: 'spam' })));
  assert.equal(dupe.body.id, created.body.id);
  assert.equal(dupe.body.deduplicated, true);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM reports'), 1);
  const own = await bodyOf(await call(env, '/api/reports',
    jsonInit(await auth('seller-eg', 'EG'),
      { target_type: 'listing', target_id: 'lst-eg-1', reason: 'spam' })));
  assert.equal(own.status, 400);
  const cross = await bodyOf(await call(env, '/api/reports',
    jsonInit(buyer, { target_type: 'listing', target_id: 'lst-sa-1', reason: 'spam' })));
  assert.equal(cross.status, 404);
  const badReason = await bodyOf(await call(env, '/api/reports',
    jsonInit(buyer, { target_type: 'listing', target_id: 'lst-eg-sold', reason: 'nope' })));
  assert.equal(badReason.status, 422);
  const badTarget = await bodyOf(await call(env, '/api/reports',
    jsonInit(buyer, { target_type: 'planet', target_id: 'x', reason: 'spam' })));
  assert.equal(badTarget.status, 422);
  const switchCc = await bodyOf(await call(env, '/api/reports',
    jsonInit(buyer, { target_type: 'listing', target_id: 'lst-eg-sold', reason: 'spam', country_code: 'SA' })));
  assert.equal(switchCc.status, 409);
  const malformed = await bodyOf(await call(env, '/api/reports',
    { method: 'POST', headers: buyer, body: '{nope' }));
  assert.equal(malformed.status, 400);
  const mine = await bodyOf(await call(env, '/api/reports/mine', { headers: buyer }));
  assert.equal(mine.body.total, 1);
  assert.equal(mine.body.items[0].id, created.body.id);
  const otherMine = await bodyOf(await call(env, '/api/reports/mine',
    { headers: await auth('buyer-eg2', 'EG') }));
  assert.equal(otherMine.body.total, 0);
  // Comment + question report routes.
  const cmt = await bodyOf(await call(env, '/api/listing-comments/cmt-1/report',
    jsonInit(buyer, { reason: 'offensive' })));
  assert.equal(cmt.status, 200);
  assert.equal(cmt.body.target_type, 'comment');
  const q = await bodyOf(await call(env, '/api/listing-questions/q-1/report',
    jsonInit(buyer, {})));
  assert.equal(q.status, 200);
  assert.equal(q.body.reason, 'other');
  const qMissing = await bodyOf(await call(env, '/api/listing-questions/nope/report',
    jsonInit(buyer, {})));
  assert.equal(qMissing.status, 404);
});

test('fraud alert queue: threshold queues human review, NO auto-ban/hide', async () => {
  const { db } = makeDb();
  const env = makeEnv(db);
  for (const reporter of ['buyer-eg', 'buyer-eg2', 'buyer-eg3']) {
    const res = await bodyOf(await call(env, '/api/reports',
      jsonInit(await auth(reporter, 'EG'),
        { target_type: 'user', target_id: 'bad-eg', reason: 'scam' })));
    assert.equal(res.status, 200);
  }
  const alerts = db.prepare('SELECT * FROM fraud_alerts WHERE user_id = ?').all('bad-eg');
  assert.equal(alerts.length, 1);
  assert.ok(alerts[0].score >= FRAUD_ALERT_THRESHOLD, `score=${alerts[0].score}`);
  assert.equal(alerts[0].kind, 'fraud_score');
  assert.equal(alerts[0].status, 'open');
  assert.ok(JSON.parse(alerts[0].reasons_json).length >= 3);
  assert.ok(alerts[0].occurrences >= 1);
  // Human decides: account + listings untouched by scoring.
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?').get('bad-eg').status, 'active');
  assert.equal(count(db, "SELECT COUNT(*) n FROM listings WHERE seller_id='bad-eg' AND status='active'"), 6);
});

test('appeal: owner+rejected only, dedupe, active 409, other 404', async () => {
  const { db } = makeDb();
  const env = makeEnv(db);
  const seller = await auth('seller-eg', 'EG');
  const ok = await bodyOf(await call(env, '/api/listings/lst-eg-rejected/appeal',
    jsonInit(seller, { reason: 'الإعلان سليم' })));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.status, 'pending');
  const dupe = await bodyOf(await call(env, '/api/listings/lst-eg-rejected/appeal',
    jsonInit(seller, { reason: 'تاني' })));
  assert.equal(dupe.body.id, ok.body.id);
  assert.equal(dupe.body.deduplicated, true);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM listing_appeals'), 1);
  const active = await bodyOf(await call(env, '/api/listings/lst-eg-1/appeal',
    jsonInit(seller, { reason: 'ليه' })));
  assert.equal(active.status, 409);
  const other = await bodyOf(await call(env, '/api/listings/lst-eg-rejected/appeal',
    jsonInit(await auth('buyer-eg', 'EG'), { reason: 'مش بتاعي' })));
  assert.equal(other.status, 404);
  const guest = await bodyOf(await call(env, '/api/listings/lst-eg-rejected/appeal',
    jsonInit({ 'content-type': 'application/json' }, { reason: 'x' })));
  assert.equal(guest.status, 401);
  // Listing status unchanged until a human decides.
  assert.equal(db.prepare('SELECT status FROM listings WHERE id=?').get('lst-eg-rejected').status, 'rejected');
});

test('vouch + trust-circle + seller trust + transparency, no PII, KYC flag only', async () => {
  const { db, now } = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const vouch = await bodyOf(await call(env, '/api/trust-circle/vouch',
    jsonInit(buyer, { vouched_id: 'seller-eg' })));
  assert.equal(vouch.body.vouched, true);
  const dupe = await bodyOf(await call(env, '/api/trust-circle/vouch',
    jsonInit(buyer, { vouched_id: 'seller-eg' })));
  assert.equal(dupe.body.deduplicated, true);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM trust_vouches'), 1);
  const self = await bodyOf(await call(env, '/api/trust-circle/vouch',
    jsonInit(buyer, { vouched_id: 'buyer-eg' })));
  assert.equal(self.status, 400);
  const cross = await bodyOf(await call(env, '/api/trust-circle/vouch',
    jsonInit(buyer, { vouched_id: 'seller-sa' })));
  assert.equal(cross.status, 404);
  const circle = await bodyOf(await call(env, '/api/listings/lst-eg-1/trust-circle',
    { headers: buyer }));
  assert.equal(circle.body.in_your_circle, true);
  assert.equal(circle.body.seller_id, 'seller-eg');
  assert.ok(circle.body.seller_seriousness.score > 0);
  const guestCircle = await bodyOf(await call(env,
    '/api/listings/lst-eg-1/trust-circle?country_code=EG'));
  assert.equal(guestCircle.body.in_your_circle, false);
  const crossCircle = await bodyOf(await call(env,
    '/api/listings/lst-eg-1/trust-circle?country_code=SA'));
  assert.equal(crossCircle.status, 404);

  const trust = await bodyOf(await call(env, '/api/sellers/seller-eg/trust?country_code=EG'));
  assert.equal(trust.status, 200);
  assert.equal(trust.body.kyc_verified, false);
  assert.equal(trust.body.badge, false);
  assert.equal(trust.body.kyc_activation, 'legally_blocked');
  assert.ok(Array.isArray(trust.body.factors) && trust.body.factors.length > 0);
  const serialized = JSON.stringify(trust.body);
  assert.ok(!serialized.includes('@example.invalid'));
  assert.ok(!serialized.includes('+20100000050'));
  const crossTrust = await bodyOf(await call(env, '/api/sellers/seller-eg/trust?country_code=SA'));
  assert.equal(crossTrust.status, 404);
  // S09: even a verified flag row never activates identity.
  db.prepare('INSERT INTO trust_identity_verifications (id,country_code,user_id,kind,status,verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('kyc-1', 'EG', 'seller-eg', 'identity', 'verified', now, now, now);
  const trust2 = await bodyOf(await call(env, '/api/sellers/seller-eg/trust?country_code=EG'));
  assert.equal(trust2.body.kyc_verified, false);
  assert.ok(!trust2.body.earned.includes('kyc_verified'));

  const unvouch = await bodyOf(await call(env, '/api/trust-circle/vouch/seller-eg',
    { method: 'DELETE', headers: buyer }));
  assert.equal(unvouch.body.vouched, false);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM trust_vouches'), 0);

  const transparency = await bodyOf(await call(env, '/api/trust/transparency?country_code=EG'));
  assert.equal(transparency.status, 200);
  assert.equal(transparency.body.methodology.auto_ban, false);
  assert.equal(transparency.body.methodology.human_decides, true);
  assert.equal(transparency.body.methodology.kyc_activation, 'legally_blocked');
});

test('contact: guest ok, invalid rejected, rate-bounded, bad creds 401', async () => {
  const { db } = makeDb();
  const env = makeEnv(db);
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.9' };
  const ok = await bodyOf(await call(env, '/api/contact',
    jsonInit(headers, { name: 'زائر', email: 'a@b.co', message: 'ازيكم', country_code: 'EG' })));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.success, true);
  const badEmail = await bodyOf(await call(env, '/api/contact',
    jsonInit(headers, { name: 'x', email: 'nope', message: 'hi', country_code: 'EG' })));
  assert.equal(badEmail.status, 422);
  const badCountry = await bodyOf(await call(env, '/api/contact',
    jsonInit(headers, { name: 'x', email: 'a@b.co', message: 'hi', country_code: 'XX' })));
  assert.equal(badCountry.status, 400);
  const badCreds = await bodyOf(await call(env, '/api/contact',
    jsonInit({ ...headers, authorization: 'Bearer junk' },
      { name: 'x', email: 'a@b.co', message: 'hi', country_code: 'EG' })));
  assert.equal(badCreds.status, 401);
  for (let i = 0; i < 4; i += 1) {
    const res = await bodyOf(await call(env, '/api/contact',
      jsonInit(headers, { name: 'x', email: `u${i}@b.co`, message: 'hi', country_code: 'EG' })));
    assert.equal(res.status, 200);
  }
  const limited = await bodyOf(await call(env, '/api/contact',
    jsonInit(headers, { name: 'x', email: 'zz@b.co', message: 'hi', country_code: 'EG' })));
  assert.equal(limited.status, 429);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM contact_messages'), 5);
});

test('support tickets: auth, client dedupe, owner scope, reply, closed 409', async () => {
  const { db } = makeDb();
  const env = makeEnv(db);
  const guest = await bodyOf(await call(env, '/api/support/tickets',
    jsonInit({ 'content-type': 'application/json' }, { subject: 's', message: 'm' })));
  assert.equal(guest.status, 401);
  const buyer = await auth('buyer-eg', 'EG');
  const created = await bodyOf(await call(env, '/api/support/tickets',
    jsonInit(buyer, { subject: 'مشكلة', message: 'التفاصيل', client_id: 'c-1', listing_id: 'lst-eg-1' })));
  assert.equal(created.status, 200);
  assert.equal(created.body.messages.length, 1);
  const dupe = await bodyOf(await call(env, '/api/support/tickets',
    jsonInit(buyer, { subject: 'مشكلة', message: 'التفاصيل', client_id: 'c-1' })));
  assert.equal(dupe.body.id, created.body.id);
  assert.equal(dupe.body.deduplicated, true);
  const crossListing = await bodyOf(await call(env, '/api/support/tickets',
    jsonInit(buyer, { subject: 's', message: 'm', listing_id: 'lst-sa-1' })));
  assert.equal(crossListing.status, 404);
  const badCategory = await bodyOf(await call(env, '/api/support/tickets',
    jsonInit(buyer, { subject: 's', message: 'm', category: 'nope' })));
  assert.equal(badCategory.status, 422);
  const list = await bodyOf(await call(env, '/api/support/tickets', { headers: buyer }));
  assert.equal(list.body.items.length, 1);
  const otherGet = await bodyOf(await call(env, `/api/support/tickets/${created.body.id}`,
    { headers: await auth('buyer-eg2', 'EG') }));
  assert.equal(otherGet.status, 404);
  const reply = await bodyOf(await call(env, `/api/support/tickets/${created.body.id}/replies`,
    jsonInit(buyer, { message: 'متابعة' })));
  assert.equal(reply.status, 200);
  assert.equal(reply.body.status, 'waiting_support');
  const got = await bodyOf(await call(env, `/api/support/tickets/${created.body.id}`,
    { headers: buyer }));
  assert.equal(got.body.messages.length, 2);
  db.prepare("UPDATE support_tickets SET status='closed' WHERE id=?").run(created.body.id);
  const closedReply = await bodyOf(await call(env, `/api/support/tickets/${created.body.id}/replies`,
    jsonInit(buyer, { message: 'لسه' })));
  assert.equal(closedReply.status, 409);
});

test('waitlist: guest token flow, dedupe, banded demand per country, delete', async () => {
  const { db, now } = makeDb();
  const env = makeEnv(db);
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' };
  const created = await bodyOf(await call(env, '/api/waitlist',
    jsonInit(headers, {
      category: 'Cars', city: 'القاهرة', keywords: ['كامري'], max_price: 90000,
      email: 'w@b.co', country_code: 'EG',
    })));
  assert.equal(created.status, 200);
  assert.equal(created.body.category, 'cars');
  assert.equal(created.body.max_price, 90000);
  assert.ok(created.body.delete_token);
  const dupe = await bodyOf(await call(env, '/api/waitlist',
    jsonInit(headers, {
      category: 'cars', city: 'القاهرة', keywords: ['كامري'],
      email: 'w@b.co', country_code: 'EG',
    })));
  assert.equal(dupe.body.id, created.body.id);
  assert.equal(dupe.body.deduplicated, true);
  const invalidPrice = await bodyOf(await call(env, '/api/waitlist',
    jsonInit(headers, { category: 'cars', max_price: -1, country_code: 'EG' })));
  assert.equal(invalidPrice.status, 422);
  const demandSmall = await bodyOf(await call(env,
    '/api/waitlist/demand?category=cars&city=' + encodeURIComponent('القاهرة') + '&country_code=EG'));
  assert.equal(demandSmall.body.band, '0-4');
  assert.equal(demandSmall.body.exact, null);
  assert.equal(demandSmall.body.median_max_price, null);
  // Grow EG demand to 12 priced rows; SA stays empty (isolation).
  for (let i = 0; i < 11; i += 1) {
    db.prepare('INSERT INTO waitlist_entries (id,country_code,category,city,keywords_json,keywords_key,max_price_minor,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(`wl-${i}`, 'EG', 'cars', 'القاهرة', '[]', '', (80000 + i) * 100, 'open', now, now);
  }
  const demand = await bodyOf(await call(env,
    '/api/waitlist/demand?category=cars&city=' + encodeURIComponent('القاهرة') + '&country_code=EG'));
  assert.equal(demand.body.exact, 12);
  assert.equal(demand.body.band, '10-24');
  assert.ok(demand.body.median_max_price > 0);
  const demandSa = await bodyOf(await call(env,
    '/api/waitlist/demand?category=cars&country_code=SA'));
  assert.equal(demandSa.body.band, '0-4');
  assert.equal(demandSa.body.exact, null);
  // Guest list/delete only with the one-time token.
  const guestList = await bodyOf(await call(env, '/api/waitlist?country_code=EG',
    { headers: { 'x-waitlist-token': created.body.delete_token } }));
  assert.equal(guestList.body.items.length, 1);
  const wrongDelete = await bodyOf(await call(env, `/api/waitlist/${created.body.id}?country_code=EG`,
    { method: 'DELETE', headers: { 'x-waitlist-token': 'wrong' } }));
  assert.equal(wrongDelete.status, 404);
  const crossDelete = await bodyOf(await call(env, `/api/waitlist/${created.body.id}?country_code=SA`,
    { method: 'DELETE', headers: { 'x-waitlist-token': created.body.delete_token } }));
  assert.equal(crossDelete.status, 404);
  const deleted = await bodyOf(await call(env, `/api/waitlist/${created.body.id}?country_code=EG`,
    { method: 'DELETE', headers: { 'x-waitlist-token': created.body.delete_token } }));
  assert.equal(deleted.body.deleted, true);
  // Auth flow: own list/delete, other user 404.
  const buyer = await auth('buyer-eg', 'EG');
  const mine = await bodyOf(await call(env, '/api/waitlist',
    jsonInit(buyer, { category: 'phones', keywords: 'ايفون, سامسونج' })));
  assert.equal(mine.status, 200);
  assert.equal(mine.body.keywords.length, 2);
  const list = await bodyOf(await call(env, '/api/waitlist', { headers: buyer }));
  assert.equal(list.body.items.length, 1);
  const otherDelete = await bodyOf(await call(env, `/api/waitlist/${mine.body.id}`,
    { method: 'DELETE', headers: await auth('buyer-eg2', 'EG') }));
  assert.equal(otherDelete.status, 404);
  const myDelete = await bodyOf(await call(env, `/api/waitlist/${mine.body.id}`,
    { method: 'DELETE', headers: buyer }));
  assert.equal(myDelete.body.deleted, true);
});

test('method not allowed + DB trigger refuses cross-country vouch row', async () => {
  const { db, now } = makeDb();
  const env = makeEnv(db);
  const res = await call(env, '/api/reports', { method: 'GET' });
  assert.equal(res.status, 405);
  assert.throws(() => db.prepare(
    'INSERT INTO trust_vouches (voucher_id,vouched_id,country_code,created_at) VALUES (?,?,?,?)',
  ).run('buyer-eg', 'seller-sa', 'EG', now), /country_isolation/);
  assert.throws(() => db.prepare(
    'INSERT INTO waitlist_entries (id,country_code,user_id,category,created_at,updated_at) VALUES (?,?,?,?,?,?)',
  ).run('wl-x', 'SA', 'buyer-eg', 'cars', now, now), /country_isolation/);
});
