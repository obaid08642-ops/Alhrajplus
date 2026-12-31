// Post-#724 backend partials (2026-12-31): referral clawback +
// unban reversal, boost stacking cap, single-use OAuth state
// nonce, unlink re-auth, unified relist, aggregate moderation
// bulk-hide. Real SQLite + every migration (incl. 0075) + real
// route handlers. No payments, no auto-ban anywhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import {
  clawbackReferralCoins, coinsBalance, loadCoinsConfig,
} from '../src/phase5-coins.ts';
import {
  buildAuthorizationUrl, handleSocialAuthCallback,
} from '../src/social-auth.mjs';
import { signSessionJwt, sha256Hex, hashPassword } from '../src/auth.mjs';
import { normalizeArabic } from '../src/logic.mjs';

const KEY = 'test-signing-key-backend-partials';
const NOW = Date.now();
const DAY = 86_400_000;
let currentDb = null;

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(...values.map((v) => v ?? null))
            .map((r) => ({ ...r })) };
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
    },
    async batch(stmts) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return out;
    },
  };
}
const envFor = (db, extra = {}) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  ...extra,
});

async function mint(sub, country = 'EG', role = 'user') {
  const sid = crypto.randomUUID();
  const tok = await signSessionJwt(
    { sub, country, role, sid }, KEY, { nowMs: NOW });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,' +
    'created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok),
    await sha256Hex(tok + ':refresh'), NOW, NOW, NOW + DAY);
  return { authorization: `Bearer ${tok}`,
    'content-type': 'application/json' };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", NOW, NOW);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi','SAR','+966',1,1,?,?)", NOW, NOW);
  // 0051 stamps the epoch at migration-apply time (real now);
  // backdate it so seeded credits at NOW-DAY are post-epoch.
  ins('INSERT INTO economy_config (country_code,key,value_json,updated_by,updated_at) VALUES (?,?,?,?,?) ' +
    'ON CONFLICT(country_code,key) DO UPDATE SET value_json=excluded.value_json',
    'EG', 'referral_coins_epoch_ms', String(NOW - 30 * DAY), null, NOW);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'cars', 'سيارات', NOW, NOW);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region', 'المنطقة', NOW, NOW);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'capital', 'العاصمة', NOW, NOW);
  return db;
}

let phoneSeq = 0;
function addUser(db, id, opts = {}) {
  const o = { role: 'user', status: 'active', verified: true, ...opts };
  db.prepare(
    'INSERT INTO users (id,country_code,display_name,email,phone_e164,' +
    'role,status,email_verified_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', id, `${id}@test.invalid`,
    `+2010000${String(phoneSeq += 1).padStart(4, '0')}`,
    o.role, o.status, o.verified ? NOW - DAY : null,
    NOW - 60 * DAY, NOW);
}
function addListing(db, id, seller, opts = {}) {
  const o = { status: 'active', boostedUntil: null, title: 'سيارة للبيع', ...opts };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,' +
    'region_id,slug,title,description,title_norm,desc_norm,price_minor,' +
    'currency_code,price_type,status,attrs_json,sort_at,published_at,' +
    'expires_at,created_at,updated_at,boost_kind,boosted_until,' +
    'boost_strength) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', seller, 'cat-eg', 'city-eg', 'region-eg', `slug-${id}`,
    o.title, 'وصف كافٍ وواضح للإعلان هنا', normalizeArabic(o.title),
    normalizeArabic('وصف كافٍ'), 100000, 'EGP', 'fixed', o.status, '{}',
    NOW, NOW, NOW + 30 * DAY, NOW, NOW,
    o.boostedUntil ? 'boost' : null, o.boostedUntil,
    o.boostedUntil ? 1 : 0);
}
function creditReferral(db, eventId, referrer, invitee, amount = 20) {
  db.prepare(
    'INSERT INTO referral_events (id,country_code,referrer_id,invitee_id,' +
    'code,status,created_at,qualified_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(eventId, 'EG', referrer, invitee, `code-${eventId}`, 'qualified',
    NOW - 10 * DAY, NOW - DAY);
  db.prepare(
    'INSERT INTO coins_ledger (id,user_id,country_code,delta,' +
    'balance_after,reason,ref_type,ref_id,idempotency_key,created_at,' +
    'expires_at,meta_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(`credit-${eventId}`, referrer, 'EG', amount, amount, 'referral',
    'referral_event', eventId, `referral:${eventId}:referrer`,
    NOW - DAY, NOW + 179 * DAY,
    JSON.stringify({ referral_event_id: eventId }));
}
async function call(db, path, { method = 'GET', headers = {}, body } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await handleRequest(req, envFor(db));
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

test('clawback: banned invitee debits, suspended does not, unban reverses, expiry portion excluded', async () => {
  const db = makeDb();
  const shim = d1Shim(db);
  const cfg = await loadCoinsConfig(shim, 'EG');
  addUser(db, 'u-ref');
  addUser(db, 'u-inv-ban');
  addUser(db, 'u-inv-susp', { status: 'suspended' });
  addUser(db, 'u-inv-exp');
  creditReferral(db, 'ev-ban', 'u-ref', 'u-inv-ban');
  creditReferral(db, 'ev-susp', 'u-ref', 'u-inv-susp');
  creditReferral(db, 'ev-exp', 'u-ref', 'u-inv-exp');
  // 5 of the ev-exp credit already expired unused.
  db.prepare(
    'INSERT INTO coins_ledger (id,user_id,country_code,delta,' +
    'balance_after,reason,ref_type,ref_id,idempotency_key,created_at,' +
    'meta_json) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  ).run('expiry-ev-exp', 'u-ref', 'EG', -5, 55, 'expiry', 'coins_ledger',
    'credit-ev-exp', 'expiry:credit-ev-exp', NOW,
    JSON.stringify({ lot_id: 'credit-ev-exp' }));
  assert.equal(await coinsBalance(shim, 'u-ref', 'EG', cfg.epoch_ms), 55);

  db.prepare("UPDATE users SET status='banned' WHERE id='u-inv-ban'").run();
  db.prepare("UPDATE users SET status='deleted', deleted_at=? WHERE id='u-inv-exp'")
    .run(NOW);
  const swept = await clawbackReferralCoins(shim, 'EG', cfg, NOW);
  assert.equal(swept.clawed_back, 2); // ban + deleted, not suspended
  assert.equal(swept.coins_clawed, 20 + 15); // expired 5 excluded
  assert.equal(await coinsBalance(shim, 'u-ref', 'EG', cfg.epoch_ms), 20);
  const kinds = db.prepare(
    'SELECT kind FROM notifications WHERE user_id=?').all('u-ref')
    .map((r) => r.kind);
  assert.equal(kinds.filter((k) => k === 'coins_clawback').length, 2);

  // Idempotent re-sweep: nothing moves twice.
  const again = await clawbackReferralCoins(shim, 'EG', cfg, NOW);
  assert.deepEqual(again, { clawed_back: 0, coins_clawed: 0, reversed: 0 });
  assert.equal(await coinsBalance(shim, 'u-ref', 'EG', cfg.epoch_ms), 20);

  // Human unban reverses the ban clawback exactly once; the
  // deleted invitee's clawback never reverses.
  db.prepare("UPDATE users SET status='active' WHERE id='u-inv-ban'").run();
  const rev = await clawbackReferralCoins(shim, 'EG', cfg, NOW);
  assert.equal(rev.reversed, 1);
  assert.equal(await coinsBalance(shim, 'u-ref', 'EG', cfg.epoch_ms), 40);
  const rev2 = await clawbackReferralCoins(shim, 'EG', cfg, NOW);
  assert.equal(rev2.reversed, 0);
});

test('boost stacking cap: beyond 30 days refused uncharged, inside cap spends', async () => {
  const db = makeDb();
  addUser(db, 'u-seller');
  addListing(db, 'l-boost', 'u-seller',
    { boostedUntil: NOW + 29.5 * DAY });
  db.prepare(
    'INSERT INTO coins_ledger (id,user_id,country_code,delta,' +
    'balance_after,reason,idempotency_key,created_at,expires_at,' +
    'meta_json) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run('credit-cap', 'u-seller', 'EG', 100, 100, 'referral',
    'referral:ev-cap:referrer', NOW - DAY, NOW + 179 * DAY, '{}');
  const headers = await mint('u-seller');
  const refused = await call(db, '/api/coins/spend', {
    method: 'POST', headers,
    body: { product_id: 'boost_24h', listing_id: 'l-boost',
      idempotency_key: 'cap-spend-0001' },
  });
  assert.equal(refused.status, 409);
  assert.equal(refused.json.code, 'boost_stack_cap');
  assert.equal(refused.json.max_stack_days, 30);
  const bal = db.prepare(
    'SELECT COALESCE(SUM(delta),0) AS b FROM coins_ledger ' +
    "WHERE user_id='u-seller'").get().b;
  assert.equal(bal, 100); // uncharged

  db.prepare('UPDATE listings SET boosted_until=? WHERE id=?')
    .run(NOW + 28 * DAY, 'l-boost');
  const ok = await call(db, '/api/coins/spend', {
    method: 'POST', headers,
    body: { product_id: 'boost_24h', listing_id: 'l-boost',
      idempotency_key: 'cap-spend-0002' },
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.ok(ok.json.boosted_until_ms <= NOW + 30 * DAY + 60_000);
});

test('oauth state nonce: second callback with same state is replay, store error fails closed', async () => {
  const env = {
    SESSION_SIGNING_KEY: KEY,
    X_CLIENT_ID: 'x-client-id', X_CLIENT_SECRET: 'x-secret',
    X_REDIRECT_URI: 'https://app.example.com/api/auth/x/callback',
  };
  const started = await buildAuthorizationUrl({
    env, provider: 'x', country: 'EG', nowMs: NOW,
  });
  assert.equal(started.ok, true);
  let tokenCalls = 0;
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('/token') || u.includes('oauth2/token')) {
      tokenCalls += 1;
      return new Response(JSON.stringify({
        access_token: 'at', token_type: 'bearer',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      data: { id: 'x-1', name: 'X User', username: 'xuser' },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const claimed = new Set();
  const deps = {
    nowMs: NOW, fetchImpl,
    consumeStateNonce: async ({ provider, nonce }) => {
      const k = `${provider}:${nonce}`;
      if (claimed.has(k)) return false;
      claimed.add(k);
      return true;
    },
    findIdentityUser: async () => null,
    findUserByEmail: async () => null,
    createUser: async () => ({ id: 'u-x', country_code: 'EG' }),
    issueSession: async () => ({ access_token: 'tok' }),
  };
  const mkReq = () => new Request(
    'https://app.example.com/api/auth/x/callback?code=c1&state=' +
    encodeURIComponent(started.state),
    { headers: { cookie: 'oauth_state=' + started.state } });
  const first = await handleSocialAuthCallback(mkReq(), env, 'x', deps);
  assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
  const replay = await handleSocialAuthCallback(mkReq(), env, 'x', deps);
  assert.equal(replay.status, 400);
  assert.equal((await replay.json()).reason, 'state_replayed');
  assert.equal(tokenCalls, 1); // replay never reaches code exchange

  const started2 = await buildAuthorizationUrl({
    env, provider: 'x', country: 'EG', nowMs: NOW,
  });
  const broken = await handleSocialAuthCallback(
    new Request(
      'https://app.example.com/api/auth/x/callback?code=c1&state=' +
      encodeURIComponent(started2.state),
      { headers: { cookie: 'oauth_state=' + started2.state } }),
    env, 'x',
    { ...deps, consumeStateNonce: async () => { throw new Error('no table'); } });
  assert.equal(broken.status, 503);
  assert.equal((await broken.json()).code, 'state_store_unavailable');
});

test('unlink re-auth, unified relist, bulk-hide moderation', async () => {
  const db = makeDb();
  addUser(db, 'u-owner');
  addUser(db, 'u-mod', { role: 'moderator' });
  addUser(db, 'u-spam');
  const pwHash = await hashPassword('correct horse 9');
  const insId = (id, provider, subject, hash = null) => db.prepare(
    'INSERT INTO identities (id,user_id,provider,provider_subject,email,' +
    'password_hash,linked_at,last_used_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(id, 'u-owner', provider, subject,
    provider === 'email_otp' ? subject : null, hash, NOW, NOW);
  insId('idn-pw', 'password', 'u-owner', pwHash);
  insId('idn-google', 'google', 'google-sub-1');
  const headers = await mint('u-owner');

  // Session alone never unlinks.
  let r = await call(db, '/api/auth/me/unlink-identity', {
    method: 'POST', headers, body: { identity_id: 'idn-google' },
  });
  assert.equal(r.status, 403);
  assert.equal(r.json.code, 'reauth_required');
  assert.ok(r.json.methods.includes('current_password'));
  // Wrong proof refused; right proof unlinks.
  r = await call(db, '/api/auth/me/unlink-identity', {
    method: 'POST', headers,
    body: { identity_id: 'idn-google', current_password: 'wrong pass 1' },
  });
  assert.equal(r.status, 403);
  assert.equal(r.json.code, 'reauth_failed');
  r = await call(db, '/api/auth/me/unlink-identity', {
    method: 'POST', headers,
    body: { identity_id: 'idn-google',
      current_password: 'correct horse 9' },
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  // Last method still refused before re-auth.
  r = await call(db, '/api/auth/me/unlink-identity', {
    method: 'POST', headers, body: { identity_id: 'idn-pw' },
  });
  assert.equal(r.status, 409);
  assert.equal(r.json.code, 'last_login_method');

  // Unified relist: expired -> pending_review via republish path;
  // active and hidden cannot relist.
  addListing(db, 'l-old', 'u-owner', { status: 'expired' });
  r = await call(db, '/api/listings/l-old/relist',
    { method: 'POST', headers, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(db.prepare('SELECT status FROM listings WHERE id=?')
    .get('l-old').status, 'pending_review');
  addListing(db, 'l-live', 'u-owner');
  r = await call(db, '/api/listings/l-live/relist',
    { method: 'POST', headers, body: {} });
  assert.equal(r.status, 409);

  // Bulk-hide: dry-run default, confirm+reason required, own
  // listings fenced, sellers notified, hidden visible to seller.
  addListing(db, 'l-spam1', 'u-spam');
  addListing(db, 'l-spam2', 'u-spam', { status: 'pending_review' });
  addListing(db, 'l-mod-own', 'u-mod');
  const modHeaders = await mint('u-mod', 'EG', 'moderator');
  const ids = ['l-spam1', 'l-spam2', 'l-mod-own', 'l-live'];
  r = await call(db, '/api/admin/listings/bulk-hide', {
    method: 'POST', headers: modHeaders, body: { ids },
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.dry_run, true);
  assert.equal(r.json.hideable, 3); // mod's own fenced out
  assert.equal(db.prepare('SELECT status FROM listings WHERE id=?')
    .get('l-spam1').status, 'active'); // dry-run wrote nothing
  r = await call(db, '/api/admin/listings/bulk-hide', {
    method: 'POST', headers: modHeaders,
    body: { ids, dry_run: false, reason: 'spam wave' },
  });
  assert.equal(r.status, 400); // confirm required
  r = await call(db, '/api/admin/listings/bulk-hide', {
    method: 'POST', headers: modHeaders,
    body: { ids, dry_run: false, confirm: 'HIDE_LISTINGS',
      reason: 'spam wave' },
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.hidden, 3);
  const spam1 = db.prepare(
    'SELECT status, moderation_reason FROM listings WHERE id=?')
    .get('l-spam1');
  assert.equal(spam1.status, 'hidden');
  assert.equal(spam1.moderation_reason, 'spam wave');
  assert.equal(db.prepare('SELECT status FROM listings WHERE id=?')
    .get('l-mod-own').status, 'active');
  const notif = db.prepare(
    "SELECT COUNT(*) AS n FROM notifications WHERE kind='listing_hidden'")
    .get().n;
  assert.equal(notif, 3);
  // Non-moderator cannot bulk-hide.
  r = await call(db, '/api/admin/listings/bulk-hide', {
    method: 'POST', headers,
    body: { ids: ['l-spam1'], dry_run: false,
      confirm: 'HIDE_LISTINGS', reason: 'spam wave' },
  });
  assert.ok([401, 403, 404].includes(r.status), `status ${r.status}`);
});
