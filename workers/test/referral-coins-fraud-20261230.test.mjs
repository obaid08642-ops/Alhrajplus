// Referral-coins anti-fraud hardening tests (2026-12-30).
// Harness mirrors referral-coins-20261230.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { handlePhase5CoinsRoute } from '../src/phase5-coins.ts';
import { handlePhase5AdminRoute, runPhase5Cron } from '../src/phase5-admin.ts';
import { handleListingsRoute } from '../src/listings-routes.ts';
import { isRemovedEconomyPath, isEarnedCoinsPath } from '../src/no-payments.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-referral-coins-20261230';
const DAY = 86400_000;
const req = (path, init) => new Request(`https://api.invalid${path}`, init);

function d1Shim(db) {
  const wrapStmt = (sql) => {
    const stmt = db.prepare(sql);
    const wrap = (values) => ({
      bind: (...more) => wrap([...values, ...more]),
      async all() {
        return {
          results: stmt.all(...values.map((v) => v ?? null))
            .map((r) => ({ ...r })),
        };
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
const envWith = (db, extra = {}) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG', ...extra,
});
let currentDb = null;
async function mintSession(sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country, role, sid }, KEY, { nowMs: now });
  try {
    currentDb?.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'),
      now, now, now + DAY);
  } catch { /* ghost user */ }
  return tok;
}
const auth = async (sub, country, role) => ({
  authorization: `Bearer ${await mintSession(sub, country, role)}`,
  'content-type': 'application/json',
});
const jsonInit = async (method, sub, country, body, role) => ({
  method, headers: await auth(sub, country, role),
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const guestJson = (body) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const bodyOf = async (res) => JSON.parse(await res.text());
const call = (db, path, init) => handlePhase5CoinsRoute(
  req(path, init), envWith(db), new URL(`https://api.invalid${path}`));
const adminCall = (db, path, init) => handlePhase5AdminRoute(
  req(path, init), envWith(db), new URL(`https://api.invalid${path}`));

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
    '0011_phase2_groupc.sql', '0012_gap_review.sql',
    '0026_locations_completeness.sql', '0013_phase3_media.sql',
    '0014_phase4_chat_auctions_calls.sql',
    '0015_phase4_offers_viewings_deals.sql', '0016_phase4_trade.sql',
    '0017_phase4_assist.sql', '0018_phase5_coins.sql',
    '0019_phase5_trust.sql', '0020_phase5_admin.sql',
    '0031_boost_rank_scale.sql', '0051_referral_coins.sql',
  ]) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  // Epoch is stamped by 0051 for seeded countries; test countries
  // seed after migrations, so stamp the same epoch explicitly.
  for (const cc of ['EG', 'SA']) {
    ins('INSERT OR IGNORE INTO economy_config (country_code,key,value_json,updated_by,updated_at) VALUES (?,?,?,?,?)',
      cc, 'referral_coins_epoch_ms', String(now - 1000), null, now);
  }
  for (const [id, cc] of [['cat-eg-cars', 'EG'], ['cat-sa-cars', 'SA']]) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, 'cars', 'سيارات', now, now);
  }
  for (const [id, cc, slug, name] of [
    ['city-cairo', 'EG', 'cairo', 'القاهرة'],
    ['city-riyadh', 'SA', 'riyadh', 'الرياض'],
  ]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, name, now, now);
  }
  return { db, now };
}

function addUser(db, id, cc, {
  createdAgoDays = 60, verified = true, role = 'user', phone = null,
} = {}) {
  const now = Date.now();
  const created = now - createdAgoDays * DAY;
  db.prepare(
    'INSERT INTO users (id,country_code,display_name,email,phone_e164,role,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(id, cc, id, `${id}@example.invalid`,
    phone ?? `+2010${String(Math.abs([...id].reduce((a, c) => a + c.charCodeAt(0), 0)) % 100000000).padStart(8, '0')}`,
    role, verified ? created : null, created, created);
}
function addListing(db, id, seller, cc, {
  status = 'active', sortAgoMs = 0, title = null,
} = {}) {
  const now = Date.now();
  const t = title ?? `Listing ${id}`;
  const cat = cc === 'EG' ? 'cat-eg-cars' : 'cat-sa-cars';
  const city = cc === 'EG' ? 'city-cairo' : 'city-riyadh';
  const cols = db.prepare(
    "SELECT name FROM pragma_table_info('listings')").all()
    .map((r) => r.name);
  const base = {
    id, country_code: cc, seller_id: seller, category_id: cat,
    city_id: city, slug: id, title: t, description: `Desc ${id}`,
    title_norm: t.toLowerCase(), desc_norm: `desc ${id}`,
    price_minor: 100000, currency_code: cc === 'EG' ? 'EGP' : 'SAR',
    status, attrs_json: '{}', sort_at: now - sortAgoMs,
    published_at: now - sortAgoMs, expires_at: now + 30 * DAY,
    created_at: now - sortAgoMs, updated_at: now,
  };
  const keys = Object.keys(base).filter((k) => cols.includes(k));
  db.prepare(
    `INSERT INTO listings (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
  ).run(...keys.map((k) => base[k]));
}
const balanceRows = (db, user) => db.prepare(
  'SELECT delta, reason FROM coins_ledger WHERE user_id = ? ORDER BY created_at, id',
).all(user);
const notifKinds = (db, user) => db.prepare(
  'SELECT kind FROM notifications WHERE user_id = ? ORDER BY created_at, id',
).all(user).map((r) => r.kind);

async function earn(db, referrer = 'ref-eg', invitee = 'inv-eg') {
  const me = await call(db, '/api/referral/me',
    await jsonInit('GET', referrer, 'EG'));
  assert.equal(me.status, 200);
  const { code } = await bodyOf(me);
  assert.ok(code);
  const open = await call(db, '/api/referral/open',
    await jsonInit('POST', invitee, 'EG', { code }));
  return { code, open };
}


// --- anti-fraud hardening (2026-12-30 review) ---------------------------
// Shared session IP, invitee IP cluster, email-alias duplicate and
// disposable invitee mail flag for HUMAN review (no credit, no ban);
// a too-young referrer does not qualify yet; the lifetime earn cap
// bounds slow-drip farming under the monthly caps.
import { canonicalEmail } from '../src/phase5-coins.ts';

function addSessionIp(db, userId, ipHash) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,ip_hash,' +
    'created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(crypto.randomUUID(), userId, crypto.randomUUID(),
    crypto.randomUUID(), ipHash, now, now, now + DAY);
}
const eventRow = (db, invitee) => db.prepare(
  'SELECT status, review_status, risk_reasons_json FROM referral_events ' +
  'WHERE invitee_id = ?',
).get(invitee);
const balanceOf = async (db, user) => (await bodyOf(await call(
  db, '/api/coins/me', await jsonInit('GET', user, 'EG')))).balance;

test('canonicalEmail: plus-tags and Gmail dots collapse, junk is null', () => {
  assert.equal(canonicalEmail('Ahmed.Shaary+farm1@GoogleMail.com'),
    'ahmedshaary@gmail.com');
  assert.equal(canonicalEmail('a.b+tag@example.com'), 'a.b@example.com');
  assert.equal(canonicalEmail('not-an-email'), null);
  assert.equal(canonicalEmail('+tag@example.com'), null);
  assert.equal(canonicalEmail(null), null);
});

test('shared session IP flags for review: no credit, no ban', async () => {
  const { db } = makeDb();
  addUser(db, 'ref-eg', 'EG');
  addUser(db, 'inv-eg', 'EG', { createdAgoDays: 10 });
  addListing(db, 'lst-inv', 'inv-eg', 'EG');
  addSessionIp(db, 'ref-eg', 'iphash-same-household');
  addSessionIp(db, 'inv-eg', 'iphash-same-household');
  const { open } = await earn(db);
  assert.equal((await bodyOf(open)).review_status, 'flagged');
  assert.ok(JSON.parse(eventRow(db, 'inv-eg').risk_reasons_json)
    .includes('shared_ip'));
  assert.equal(await balanceOf(db, 'ref-eg'), 0);
  assert.equal(db.prepare(
    "SELECT status FROM users WHERE id = 'inv-eg'").get().status, 'active');
});

test('invitee IP cluster under one referrer flags even if referrer differs', async () => {
  const { db } = makeDb();
  addUser(db, 'ref-eg', 'EG');
  addUser(db, 'inv1-eg', 'EG', { createdAgoDays: 10 });
  addUser(db, 'inv-eg', 'EG', { createdAgoDays: 10 });
  addListing(db, 'lst-inv1', 'inv1-eg', 'EG');
  addListing(db, 'lst-inv', 'inv-eg', 'EG');
  addSessionIp(db, 'ref-eg', 'iphash-referrer-vpn');
  addSessionIp(db, 'inv1-eg', 'iphash-farm');
  addSessionIp(db, 'inv-eg', 'iphash-farm');
  await earn(db, 'ref-eg', 'inv1-eg');
  const { open } = await earn(db, 'ref-eg', 'inv-eg');
  assert.equal((await bodyOf(open)).review_status, 'flagged');
  assert.ok(JSON.parse(eventRow(db, 'inv-eg').risk_reasons_json)
    .includes('invitee_ip_cluster'));
});

test('email-alias duplicate (Gmail dots + plus-tag) flags', async () => {
  const { db } = makeDb();
  addUser(db, 'ref-eg', 'EG');
  addUser(db, 'inv-eg', 'EG', { createdAgoDays: 10 });
  db.prepare("UPDATE users SET email = 'ahmed.shaary@gmail.com' " +
    "WHERE id = 'ref-eg'").run();
  db.prepare("UPDATE users SET email = 'ahmedshaary+inv1@googlemail.com' " +
    "WHERE id = 'inv-eg'").run();
  addListing(db, 'lst-inv', 'inv-eg', 'EG');
  const { open } = await earn(db);
  assert.equal((await bodyOf(open)).review_status, 'flagged');
  assert.ok(JSON.parse(eventRow(db, 'inv-eg').risk_reasons_json)
    .includes('email_alias_duplicate'));
  assert.equal(await balanceOf(db, 'ref-eg'), 0);
});

test('disposable invitee email flags for review', async () => {
  const { db } = makeDb();
  addUser(db, 'ref-eg', 'EG');
  addUser(db, 'inv-eg', 'EG', { createdAgoDays: 10 });
  db.prepare("UPDATE users SET email = 'throwaway1@mailinator.com' " +
    "WHERE id = 'inv-eg'").run();
  addListing(db, 'lst-inv', 'inv-eg', 'EG');
  const { open } = await earn(db);
  assert.equal((await bodyOf(open)).review_status, 'flagged');
  assert.ok(JSON.parse(eventRow(db, 'inv-eg').risk_reasons_json)
    .includes('disposable_invitee_email'));
  assert.equal(await balanceOf(db, 'ref-eg'), 0);
});

test('too-young referrer does not qualify until old enough', async () => {
  const { db } = makeDb();
  addUser(db, 'ref-eg', 'EG', { createdAgoDays: 2 });
  addUser(db, 'inv-eg', 'EG', { createdAgoDays: 10 });
  addListing(db, 'lst-inv', 'inv-eg', 'EG');
  const { open } = await earn(db);
  assert.equal((await bodyOf(open)).status, 'pending');
  assert.equal(await balanceOf(db, 'ref-eg'), 0);
  // Referrer ages past the gate: lazy qualification credits once.
  db.prepare('UPDATE users SET created_at = ? WHERE id = ?')
    .run(Date.now() - 30 * DAY, 'ref-eg');
  assert.equal(await balanceOf(db, 'ref-eg'), 20);
  assert.equal(eventRow(db, 'inv-eg').status, 'qualified');
});

test('lifetime earn cap blocks credit past the cap, config-exposed', async () => {
  const { db } = makeDb();
  addUser(db, 'ref-eg', 'EG');
  addUser(db, 'inv-eg', 'EG', { createdAgoDays: 10 });
  addListing(db, 'lst-inv', 'inv-eg', 'EG');
  const now = Date.now();
  // Epoch predates the prior earn so it counts toward lifetime.
  db.prepare("UPDATE economy_config SET value_json = ? WHERE " +
    "key = 'referral_coins_epoch_ms'").run(String(now - 90 * DAY));
  // 590 already earned post-epoch (last month, so monthly caps pass);
  // one more 20-coin referral would pass 600 lifetime.
  db.prepare(
    'INSERT INTO coins_ledger (id,user_id,country_code,delta,' +
    'balance_after,reason,idempotency_key,created_at,expires_at) ' +
    "VALUES ('prior-earn','ref-eg','EG',590,590,'referral'," +
    "'referral:prior:referrer',?,?)",
  ).run(now - 40 * DAY, now + 140 * DAY);
  const { open } = await earn(db);
  assert.equal((await bodyOf(open)).status, 'pending');
  const me = await bodyOf(await call(db, '/api/coins/me',
    await jsonInit('GET', 'ref-eg', 'EG')));
  assert.equal(me.balance, 590);
  assert.equal(me.referral_lifetime_cap, 600);
  assert.equal(me.lifetime_earn_remaining, 10);
  // Admin can raise the cap via economy_config; then it credits.
  db.prepare(
    'INSERT INTO economy_config (country_code,key,value_json,' +
    'updated_by,updated_at) VALUES (?,?,?,?,?)',
  ).run('EG', 'referral_lifetime_cap', '1000', null, now);
  assert.equal(await balanceOf(db, 'ref-eg'), 610);
});
