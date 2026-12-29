// Monitoring panel contract (2026-12-29): GET/run must carry the
// latest/history/indexnow/email_alerts_configured shape both admin
// panels read (previously only {country, items}, so panels rendered
// pending/unconfigured forever), with real IndexNow counts and
// booleans-only alert status. Harness mirrors phase5-admin.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute, runPhase5Cron } from '../src/phase5-admin.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-phase5-admin-admin-suite';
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
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const cc of ['EG', 'SA']) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?, ?,?,?)',
      `cat-${cc.toLowerCase()}`, cc, 'vehicles', 'مركبات', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${cc}`, cc, 'region', 'المنطقة', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${cc.toLowerCase()}`, cc, `region-${cc}`, 'capital', 'العاصمة', now, now);
  }
  let phoneSeq = 0;
  for (const [id, cc, email, role] of [
    ['admin-eg', 'EG', 'admin@eg.test', 'admin'],
    ['mod-eg', 'EG', 'mod@eg.test', 'moderator'],
    ['u-eg', 'EG', 'user@eg.test', 'user'],
    ['u-eg2', 'EG', 'user2@eg.test', 'user'],
    ['u-eg3', 'EG', 'user3@eg.test', 'user'],
    ['u-eg4', 'EG', 'user4@eg.test', 'user'],
    ['u-sa', 'SA', 'user@sa.test', 'user'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, email, `+2010000000${phoneSeq++}`, role, now, now);
  }
  return db;
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'l-eg-1', country_code: 'EG', seller_id: 'u-eg', status: 'active',
    expires_at: now + 3_600_000, boosted_until: null, is_demo: 0, ...over,
  };
  const cc = row.country_code.toLowerCase();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,sort_at,published_at,expires_at,boosted_until,is_demo,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(row.id, row.country_code, row.seller_id, `cat-${cc}`, `city-${cc}`, row.id,
    'سيارة للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة للبيع'), normalizeArabic('وصف'),
    100000, row.country_code === 'EG' ? 'EGP' : 'SAR', row.status, now, now,
    row.expires_at, row.boosted_until, row.is_demo, now, now);
  return row;
}

async function token(sub, country, role) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86_400_000);
  return tok;
}
const adminTok = () => token('admin-eg', 'EG', 'admin');
const modTok = () => token('mod-eg', 'EG', 'moderator');
const userTok = () => token('u-eg', 'EG', 'user');

function envWith(db, extra = {}) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG', ...extra };
}
async function call(db, path, { method = 'GET', tok = null, body = null, headers = {}, envExtra = {} } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
      ...headers,
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handlePhase5AdminRoute(req, envWith(db, envExtra), new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}


const ALERT_ENV = {
  MONITORING_ALERT_EMAIL: 'ops@example.com',
  EMAIL_OTP_FROM: 'no-reply@shaary.net',
  RESEND_API_KEY: 're_test_key_123456',
};

test('monitoring GET before any run: honest empty contract, alert configured', async () => {
  const db = makeDb();
  const admin = await adminTok();
  const res = await call(db, '/api/admin/monitoring', { tok: admin, envExtra: ALERT_ENV });
  assert.equal(res.status, 200);
  assert.equal(res.json.latest, null);
  assert.deepEqual(res.json.history, []);
  assert.deepEqual(res.json.items, []);
  assert.equal(res.json.email_alerts_configured, true);
  assert.equal(res.json.alert_channels.configured, true);
  assert.deepEqual(res.json.indexnow, { pending: 0, failed: 0 });
  assert.equal(JSON.stringify(res.json).includes('ops@example.com'), false);
  assert.equal(JSON.stringify(res.json).includes('re_test_key'), false);
});

test('monitoring run + GET: latest/history/checks from real snapshot + indexnow counts', async () => {
  const db = makeDb();
  const now = Date.now();
  db.prepare("INSERT INTO indexnow_submissions (id,country_code,url,url_hash,status,created_at) VALUES ('ix1','EG','https://www.shaary.net/eg/x','h1','queued',?)").run(now);
  db.prepare("INSERT INTO indexnow_submissions (id,country_code,url,url_hash,status,created_at) VALUES ('ix2','EG','https://www.shaary.net/eg/y','h2','failed',?)").run(now);
  db.prepare("INSERT INTO indexnow_submissions (id,country_code,url,url_hash,status,created_at) VALUES ('ix3','SA','https://www.shaary.net/sa/z','h3','failed',?)").run(now);
  const admin = await adminTok();
  const run = await call(db, '/api/admin/monitoring/run', { method: 'POST', tok: admin, envExtra: ALERT_ENV });
  assert.equal(run.status, 200);
  assert.equal(run.json.latest.status, 'down'); // failed indexnow check
  assert.equal(run.json.latest.failed_count, 1);
  assert.deepEqual(run.json.indexnow, { pending: 1, failed: 1 }); // EG only
  assert.equal(run.json.email_alerts_configured, true);
  const names = run.json.latest.checks.map((c) => c.name);
  assert.deepEqual(names, ['database', 'indexnow', 'email_alerts', 'sentry_alerts']);
  const get = await call(db, '/api/admin/monitoring', { tok: admin, envExtra: ALERT_ENV });
  assert.equal(get.json.items.length, 1);
  assert.equal(get.json.history.length, 1);
  assert.equal(get.json.latest.status, 'down');
  assert.ok(get.json.latest.checked_at.endsWith('Z'));
  assert.equal(get.json.metrics.errors_total, 1);
  assert.deepEqual(get.json.metrics.latency_ms, {}); // never fabricated
});

test('monitoring without alert env: degraded warning, not fake-healthy', async () => {
  const db = makeDb();
  const admin = await adminTok();
  const run = await call(db, '/api/admin/monitoring/run', { method: 'POST', tok: admin });
  assert.equal(run.json.email_alerts_configured, false);
  assert.equal(run.json.latest.status, 'degraded');
  assert.equal(run.json.latest.warning_count, 1);
  assert.equal(run.json.latest.failed_count, 0);
});

test('monitoring contract is admin-only', async () => {
  const db = makeDb();
  assert.equal((await call(db, '/api/admin/monitoring')).status, 401);
  assert.equal((await call(db, '/api/admin/monitoring', { tok: await userTok() })).status, 403);
  assert.equal((await call(db, '/api/admin/ops/monitoring-test-alert', { method: 'POST', tok: await userTok() })).status, 403);
});
