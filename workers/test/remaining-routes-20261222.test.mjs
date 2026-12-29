// Remaining-routes gate (2026-12-22): the 9 contract routes left after
// broken-routes (41) + PR #405 (10), plus finance/push/contact/logs.
// Real SQLite + every real migration + D1 shim, through the real router.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-remaining-routes-20261222';
let currentDb = null;

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const row = stmt.get(...values.map((v) => v ?? null)); return row ? { ...row } : null; },
        async run() { const info = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(info.changes) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'cars', 'سيارات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-EG', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-EG', 'cairo', 'القاهرة', now, now);
  let seq = 0;
  for (const [id, role] of [['admin-eg', 'admin'], ['u-eg', 'user'], ['seller-eg', 'user'], ['buyer-eg', 'user']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@eg.test`, `+2010000000${seq++}`, role, now, now);
  }
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'l-eg-1', 'EG', 'seller-eg', 'cat-eg', 'city-eg', 'l-eg-1', 'سيارة للبيع', 'وصف كافٍ للإعلان هنا',
    normalizeArabic('سيارة للبيع'), normalizeArabic('وصف'), 10000000, 'EGP', 'active',
    // sort_at 25h old: the scheduled renew below is due under the
    // 24h renew gate (a fresh sort_at would be a completed no-op).
    now - 25 * 3600000, now - 25 * 3600000, now + 3600000, now, now);
  ins('INSERT INTO contact_messages (id,country_code,user_id,name,email,email_hash,subject,category,message,status,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    'cm-1', 'EG', null, 'زائر', 'v@eg.test', 'h1', 'استفسار', 'general', 'رسالة اختبار', 'open', now, now);
  // Disputed meetup stake: buyer held 10, dispute open.
  ins('INSERT INTO viewing_appointments (id,country_code,listing_id,listing_title,buyer_id,seller_id,proposer_id,' +
    'proposed_at,place_name,status,stake_tier,stake_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'v-1', 'EG', 'l-eg-1', 'سيارة', 'buyer-eg', 'seller-eg', 'buyer-eg', now, 'مكان عام', 'accepted', 10, 'disputed', now, now);
  ins('INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,reason,ref_type,ref_id,idempotency_key,created_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?)',
    'cl-1', 'buyer-eg', 'EG', 50, 50, 'welcome_bonus', null, null, 'welcome:buyer-eg', now);
  ins('INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,reason,ref_type,ref_id,idempotency_key,created_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?)',
    'cl-2', 'buyer-eg', 'EG', -10, 40, 'meetup_stake_hold', 'viewing', 'v-1', 'meetup_stake_hold:v-1:buyer-eg', now);
  ins("INSERT INTO viewing_stakes (viewing_id,role,country_code,user_id,amount,status,placed_at) VALUES (?,?,?,?,?,'disputed',?)",
    'v-1', 'buyer', 'EG', 'buyer-eg', 10, now);
  // KYC submission with a front document key.
  ins('INSERT INTO kyc_submissions (id,user_id,country_code,document_type,front_key,status,consent_version,created_at,updated_at) ' +
    "VALUES ('kyc-1','seller-eg','EG','national_id','kyc/secret-front.jpg','pending','v1',?,?)", now, now);
  // Due scheduled renew for the active listing.
  ins("INSERT INTO scheduled_renews (id,user_id,country_code,listing_id,run_at,status,created_at) VALUES ('sr-1','seller-eg','EG','l-eg-1',?,'scheduled',?)",
    now - 1000, now);
  return db;
}

async function token(sub, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country: 'EG', role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86400000);
  return tok;
}

const mediaStore = new Map([
  ['kyc/secret-front.jpg', { body: 'JPEGDATA', httpMetadata: { contentType: 'image/jpeg' } }],
]);

async function call(db, path, { method = 'GET', tok = null, body = null, headers = {} } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
      ...headers,
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  return handleRequest(req, {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
    CRON_SECRET: 'cron-secret-test', PUBLIC_SITE_URL: 'https://example.test',
    MEDIA: { get: async (k) => mediaStore.get(k) ?? null },
  });
}

test('legacy stake dispute: burn refused, refund once, replay 409 (S06)', async () => {
  const db = makeDb();
  const tok = await token('admin-eg', 'admin');
  const userTok = await token('u-eg');
  assert.equal((await call(db, '/api/admin/meetup-stake-disputes/v-1', {
    method: 'PUT', tok: userTok, body: { decision: 'refund', reason: 'x' },
  })).status, 403);
  // S06: burn is never an option again — refund is the only decision.
  const burn = await call(db, '/api/admin/meetup-stake-disputes/v-1', {
    method: 'PUT', tok, body: { decision: 'burn', reason: 'x' },
  });
  assert.equal(burn.status, 422);
  const res = await call(db, '/api/admin/meetup-stake-disputes/v-1', {
    method: 'PUT', tok, body: { decision: 'refund', reason: 'ثبت الحضور' },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.stake_status, 'settled');
  assert.deepEqual(body.settled, [{ role: 'buyer', user_id: 'buyer-eg', amount: 10, status: 'refunded' }]);
  const bal = db.prepare("SELECT COALESCE(SUM(delta),0) n FROM coins_ledger WHERE user_id='buyer-eg'").get();
  assert.equal(bal.n, 50);
  assert.equal((await call(db, '/api/admin/meetup-stake-disputes/v-1', {
    method: 'PUT', tok, body: { decision: 'refund', reason: 'again' },
  })).status, 409);
});

test('deal-post manual-only share pack; admin verify records review', async () => {
  const db = makeDb();
  const tok = await token('admin-eg', 'admin');
  const res = await call(db, '/api/admin/seo/deal-post/l-eg-1', { tok });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.manual_only, true);
  assert.equal(body.auto_posting, false);
  assert.match(body.share_intents.whatsapp, /^https:\/\/wa\.me\/\?text=/);
  assert.equal((await call(db, '/api/admin/seo/deal-post/nope', { tok })).status, 404);
  const ver = await call(db, '/api/admin/users/seller-eg/verify', {
    method: 'POST', tok, body: { verified: true, reason: 'راجع المستند' },
  });
  assert.equal(ver.status, 200);
  const vbody = await ver.json();
  assert.equal(vbody.updated, 1);
  assert.equal(vbody.verified, false); // KYC_ENABLED off: no badge invented
  const review = db.prepare("SELECT status,badge_visible FROM verification_reviews WHERE user_id='seller-eg' AND kind='identity'").get();
  assert.equal(review.status, 'approved');
  assert.equal(review.badge_visible, 0);
});

test('cron scheduled-renews renews due listing; wrong secret 401', async () => {
  const db = makeDb();
  assert.equal((await call(db, '/api/cron/scheduled-renews', {
    method: 'POST', headers: { 'x-cron-secret': 'wrong' },
  })).status, 401);
  const res = await call(db, '/api/cron/scheduled-renews', {
    method: 'POST', headers: { 'x-cron-secret': 'cron-secret-test' },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json().then(({ due, done, failed }) => ({ due, done, failed })),
    { due: 1, done: 1, failed: 0 });
  const job = db.prepare("SELECT status FROM scheduled_renews WHERE id='sr-1'").get();
  assert.equal(job.status, 'done');
  const listing = db.prepare("SELECT renewed_at,expires_at FROM listings WHERE id='l-eg-1'").get();
  assert.ok(listing.expires_at > Date.now() + 23 * 3600000);
});

test('callback-redirect same-origin only; why-we-warn factual reasons', async () => {
  const db = makeDb();
  const res = await call(db, '/api/auth/x/callback-redirect?code=abc&state=s1&redirect_uri=https://evil.test/');
  assert.equal(res.status, 302);
  const loc = res.headers.get('location');
  assert.match(loc, /^https:\/\/api\.invalid\/auth\/callback\?/);
  assert.doesNotMatch(loc, /evil/);
  const tok = await token('buyer-eg');
  const warn = await call(db, '/api/listings/l-eg-1/why-we-warn', { tok });
  assert.equal(warn.status, 200);
  const wbody = await warn.json();
  assert.equal(wbody.listing_id, 'l-eg-1');
  assert.ok(wbody.reasons.some((r) => r.code === 'new_seller_account'));
  assert.match(wbody.note, /لا اتهام/);
  assert.equal((await call(db, '/api/listings/l-eg-1/why-we-warn')).status, 401);
});

test('sold-prices gate: below threshold unavailable, above aggregate only', async () => {
  const db = makeDb();
  const res = await call(db, '/api/sold-prices/history?category=cars&city=القاهرة&country_code=EG');
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.available, false);
  assert.equal(body.aggregate, null);
  assert.equal(body.gate.min_deals, 5);
  const now = Date.now();
  const sellers = ['seller-eg', 'u-eg', 'admin-eg'];
  for (let i = 0; i < 6; i += 1) {
    const seller = sellers[i % 3];
    db.prepare('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
      'price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(`l-sold-${i}`, 'EG', seller, 'cat-eg', 'city-eg', `l-sold-${i}`, 'سيارة للبيع', 'وصف كافٍ',
        'سياره', 'وصف', 10000000, 'EGP', 'sold', now, now, now + 3600000, now, now);
    db.prepare('INSERT INTO deal_confirmations (id,country_code,listing_id,listing_title,category_id,city_id,' +
      'seller_id,buyer_id,initiator_id,final_price_minor,currency_code,status,confirmed_at,created_at,updated_at) ' +
      "VALUES (?,?,?,?,?,?,?,?,?,?,?,'confirmed',?,?,?)")
      .run(`deal-${i}`, 'EG', `l-sold-${i}`, 'سيارة', 'cat-eg', 'city-eg',
        seller, 'buyer-eg', 'buyer-eg',
        9000000 + i * 100000, 'EGP', now, now, now);
  }
  body = await (await call(db, '/api/sold-prices/history?category=cars&city=القاهرة&country_code=EG')).json();
  assert.equal(body.available, true);
  assert.equal(body.aggregate.currency_code, 'EGP');
  assert.ok(body.aggregate.median_price_minor > 0);
});

test('kyc document served to admin without leaking R2 key', async () => {
  const db = makeDb();
  const tok = await token('admin-eg', 'admin');
  const res = await call(db, '/api/admin/kyc/kyc-1/document/front', { tok });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/jpeg');
  assert.equal(await res.text(), 'JPEGDATA');
  const missing = await call(db, '/api/admin/kyc/kyc-1/document/back', { tok });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).detail, 'kyc_document_not_found');
});

test('finance + push + contact + logs; phase6 admin not swallowed', async () => {
  const db = makeDb();
  const fin = await call(db, '/api/tools/finance-calculator', {
    method: 'POST', body: { price: 120000, down_payment: 20000, months: 10, annual_rate_pct: 0 },
  });
  assert.equal(fin.status, 200);
  assert.equal((await fin.json()).monthly_payment, 10000);
  const tok = await token('u-eg');
  const reg = await call(db, '/api/push/register', {
    method: 'POST', tok, body: { token: 'ExponentPushToken[abc123]', platform: 'android' },
  });
  assert.equal(reg.status, 200);
  const unreg = await call(db, '/api/push/unregister', {
    method: 'POST', tok, body: { token: 'ExponentPushToken[abc123]' },
  });
  assert.equal((await unreg.json()).unregistered, true);
  const adminTok = await token('admin-eg', 'admin');
  const contact = await call(db, '/api/admin/contact-messages', { tok: adminTok });
  assert.equal(contact.status, 200);
  assert.equal((await contact.json()).total, 1);
  const patch = await call(db, '/api/admin/contact-messages/cm-1', {
    method: 'PATCH', tok: adminTok, body: { status: 'answered' },
  });
  assert.equal(patch.status, 200);
  const logs = await call(db, '/api/admin/logs', { tok: adminTok });
  assert.equal(logs.status, 200);
  assert.ok(Array.isArray(await logs.json()));
  const templates = await call(db, '/api/admin/notifications/templates', { tok: adminTok });
  assert.equal(templates.status, 200);
});
