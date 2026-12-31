// Country isolation: admin/roles/jobs/reports/export surfaces.
// Negative matrix across the seven countries and roles for the
// defects fixed 2026-12-31: panel broadcast target widening,
// media-cleanup own-country + selected-only delete, silent
// all-countries country-overview, fraud-trace foreign audit rows,
// moderator aggregate reports, foreign staff listing preview,
// locations audit country, support/ban-appeal explicit-country
// guard, queue wake country filter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase6Route, enqueueBroadcastJob, processBroadcastJobs }
  from '../src/phase6-notifications.ts';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { handleMediaRoute } from '../src/media-routes.ts';
import { handleGapRoute } from '../src/gap-routes.ts';
import { handlePhase5TrustRoute } from '../src/phase5-trust.ts';
import { handleListingsRoute } from '../src/listings-routes.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { normalizeArabic } from '../src/logic.mjs';

const KEY = 'test-signing-key-country-isolation-admin';
const COUNTRIES = ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG'];
const CUR = { SA: 'SAR', AE: 'AED', KW: 'KWD', QA: 'QAR', BH: 'BHD', OM: 'OMR', EG: 'EGP' };
let db = null;
const deletedKeys = [];
const bucketObjects = [
  { key: 'eg/media/listing/owner1/orphan1-main.jpg', size: 100 },
  { key: 'eg/media/listing/owner1/orphan2-main.jpg', size: 200 },
  { key: 'sa/media/listing/owner1/orphan1-main.jpg', size: 300 },
];
const bucket = {
  async list({ prefix }) {
    return {
      objects: bucketObjects.filter((o) => o.key.startsWith(prefix)),
      truncated: false,
    };
  },
  async delete(keys) { deletedKeys.push(...[].concat(keys)); },
  async head() { return null; },
};

function d1Shim(database) {
  return {
    prepare(sql) {
      const stmt = database.prepare(sql);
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
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

function makeDb() {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    database.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => database.prepare(sql).run(...v);
  let seq = 0;
  for (const cc of COUNTRIES) {
    const lc = cc.toLowerCase();
    ins('INSERT OR IGNORE INTO countries VALUES (?,?,?,?,?,1,?,?,?)',
      cc, cc, cc, CUR[cc], '+1', seq, now, now);
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `cat-${lc}`, cc, 'cars', 'سيارات', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${cc}`, cc, 'region', 'المنطقة', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${lc}`, cc, `region-${cc}`, 'capital', 'العاصمة', now, now);
    for (const [suffix, role, verified, lastSeen] of [
      ['admin', 'admin', null, now],
      ['mod', 'moderator', null, now],
      ['a', 'user', now, now],
      ['b', 'user', null, now - 40 * 86_400_000],
    ]) {
      const id = `${suffix}-${lc}`;
      ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,status,identity_verified_at,last_seen_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        id, cc, id, `${id}@test.invalid`, `+1000000${String(seq++).padStart(4, '0')}`,
        role, 'active', verified, lastSeen, now - 90 * 86_400_000, now);
    }
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      `l-${lc}-1`, cc, `a-${lc}`, `cat-${lc}`, `city-${lc}`, `l-${lc}-1`,
      'سيارة', 'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة'),
      normalizeArabic('وصف'), 100000, CUR[cc], 'hidden', now, now,
      now + 3_600_000, now, now);
    ins('INSERT INTO follows (follower_id,target_type,target_id,country_code,created_at) VALUES (?,?,?,?,?)',
      `b-${lc}`, 'category', `cat-${lc}`, cc, now);
  }
  return database;
}

async function token(sub, country, role) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY,
    { nowMs: now });
  db.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + 86_400_000);
  return tok;
}
const env = () => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  MEDIA: bucket,
});
async function call(handler, path, { method = 'GET', tok = null, body = null } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handler(req, env(), new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('setup: seven-country fixture', () => {
  db = makeDb();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 28);
});

test('broadcast panel target never widens (preview, all targets)', async () => {
  const admin = await token('admin-eg', 'EG', 'admin');
  const preview = (body, tok = admin) => call(handlePhase6Route,
    '/api/admin/notifications/audience-preview',
    { method: 'POST', tok, body });
  // target=user: exactly one, never the whole country (2 EG users).
  let r = await preview({ target: 'user', user_id: 'a-eg' });
  assert.equal(r.status, 200); assert.equal(r.json.audience, 1);
  assert.equal(r.json.country_code, 'EG');
  // Foreign user id inside EG scope: zero, not widened.
  r = await preview({ target: 'user', user_id: 'a-sa' });
  assert.equal(r.json.audience, 0);
  // Explicit foreign country + user: that one user in that country.
  r = await preview({ target: 'user', user_id: 'a-sa', country_code: 'SA' });
  assert.equal(r.json.audience, 1); assert.equal(r.json.country_code, 'SA');
  // Every other country as explicit scope: one verified user each.
  for (const cc of COUNTRIES) {
    r = await preview({ target: 'verified', country_code: cc });
    assert.equal(r.json.audience, 1, cc);
    assert.equal(r.json.country_code, cc);
    assert.deepEqual(Object.keys(r.json.by_country), [cc]);
  }
  r = await preview({ target: 'unverified' });
  assert.equal(r.json.audience, 1);
  r = await preview({ target: 'inactive', inactive_days: 14 });
  assert.equal(r.json.audience, 1);
  r = await preview({ target: 'category', category: 'cars', country_code: 'EG' });
  assert.equal(r.json.audience, 2); // poster a-eg + follower b-eg
  r = await preview({ target: 'country', country_code: 'KW' });
  assert.equal(r.json.audience, 2); assert.equal(r.json.country_code, 'KW');
  r = await preview({ target: 'all' });
  assert.equal(r.json.audience, 2); assert.equal(r.json.country_code, 'EG');
  // Fail-closed specs.
  for (const badBody of [
    { target: 'everyone' },
    { target: 'user' },
    { target: 'country' },
    { target: 'category', category: 'cars' },
    { target: 'category', country_code: 'EG' },
    { target: 'inactive' },
    { target: 'inactive', inactive_days: 0 },
    { target: 'all', user_id: 'a-eg' },
    { user_id: 'a-eg' },
    { segment: {}, target: 'user', user_id: 'a-eg' },
    { segment: { verified: 'yes' } },
    { segment: { unknown_key: 1 } },
  ]) {
    r = await preview(badBody);
    assert.equal(r.status, 400, JSON.stringify(badBody));
  }
  // Roles: moderator and user cannot broadcast/preview.
  const mod = await token('mod-eg', 'EG', 'moderator');
  const user = await token('a-eg', 'EG', 'user');
  assert.equal((await preview({ target: 'all' }, mod)).status, 403);
  assert.equal((await preview({ target: 'all' }, user)).status, 403);
});

test('broadcast target=user sends to one; schedule edit moves segment', async () => {
  const admin = await token('admin-eg', 'EG', 'admin');
  const before = db.prepare('SELECT COUNT(*) n FROM notifications').get().n;
  const r = await call(handlePhase6Route, '/api/admin/notifications/broadcast', {
    method: 'POST', tok: admin,
    body: { title: 't', body: 'b', target: 'user', user_id: 'b-eg',
      client_key: 'iso-user-1' },
  });
  assert.equal(r.status, 200);
  const rows = db.prepare(
    'SELECT user_id, country_code FROM notifications ORDER BY created_at DESC LIMIT 5',
  ).all();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM notifications').get().n,
    before + 1);
  assert.equal(rows[0].user_id, 'b-eg');
  assert.equal(rows[0].country_code, 'EG');
  // Category target: body.category is the audience slug, not the
  // capped notification category.
  const cat = await call(handlePhase6Route,
    '/api/admin/notifications/broadcast', {
      method: 'POST', tok: admin,
      body: { title: 't', body: 'b', target: 'category', category: 'cars',
        country_code: 'EG', client_key: 'iso-cat-1' },
    });
  assert.equal(cat.status, 200);
  // Schedule create + PATCH target change moves stored segment.
  const sched = await call(handlePhase6Route,
    '/api/admin/notifications/schedule', {
      method: 'POST', tok: admin,
      body: { title: 't', body: 'b', target: 'user', user_id: 'a-eg',
        send_at: Date.now() + 3_600_000 },
    });
  assert.equal(sched.status, 200);
  const sid = sched.json.id;
  assert.deepEqual(JSON.parse(db.prepare(
    'SELECT segment_json FROM notification_schedules WHERE id = ?',
  ).get(sid).segment_json), { user_ids: ['a-eg'] });
  const patch = await call(handlePhase6Route,
    `/api/admin/notifications/schedule/${sid}`, {
      method: 'PATCH', tok: admin,
      body: { target: 'verified', send_at: Date.now() + 7_200_000 },
    });
  assert.equal(patch.status, 200);
  assert.deepEqual(JSON.parse(db.prepare(
    'SELECT segment_json FROM notification_schedules WHERE id = ?',
  ).get(sid).segment_json), { verified: true });
});

test('queue wake drains only its country jobs', async () => {
  const shim = d1Shim(db);
  for (const cc of ['EG', 'SA']) {
    const job = await enqueueBroadcastJob(shim, cc, {
      title: 't', body: 'b', category: 'broadcast',
      segment: { user_ids: [`a-${cc.toLowerCase()}`] },
      dedupePrefix: `iso-queue-${cc}`,
    });
    assert.ok(!('error' in job), cc);
  }
  const r = await processBroadcastJobs(env(), shim, Date.now(), 50, 'EG');
  assert.ok(r.processed >= 1);
  const sa = db.prepare(
    "SELECT status, processed FROM notification_broadcast_jobs WHERE dedupe_prefix = 'iso-queue-SA'",
  ).get();
  assert.equal(sa.status, 'pending');
  assert.equal(sa.processed, 0);
});

test('country-overview default own; moderator reports aggregates 403', async () => {
  const admin = await token('admin-eg', 'EG', 'admin');
  const mod = await token('mod-eg', 'EG', 'moderator');
  let r = await call(handlePhase5AdminRoute, '/api/admin/country-overview',
    { tok: admin });
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 1);
  assert.equal(r.json.items[0].country, 'EG');
  r = await call(handlePhase5AdminRoute,
    '/api/admin/country-overview?country_code=SA', { tok: admin });
  assert.equal(r.json.items.length, 1);
  assert.equal(r.json.items[0].country, 'SA');
  assert.equal((await call(handlePhase5AdminRoute,
    '/api/admin/country-overview', { tok: mod })).status, 403);
  // Moderator keeps the reports queue, not aggregate report families.
  assert.equal((await call(handlePhase5AdminRoute, '/api/admin/reports',
    { tok: mod })).status, 200);
  for (const sub of ['center', 'funnel', 'search', 'keyword-evidence',
    'listing-quality', 'market-gap']) {
    assert.equal((await call(handlePhase5AdminRoute,
      `/api/admin/reports/${sub}`, { tok: mod })).status, 403, sub);
    assert.equal((await call(handlePhase5AdminRoute,
      `/api/admin/reports/${sub}`, { tok: admin })).status, 200, sub);
  }
  // Moderator explicit foreign country on own queue: 404.
  assert.equal((await call(handlePhase5AdminRoute,
    '/api/admin/reports?country=SA', { tok: mod })).status, 404);
});

test('fraud trace audit history is country-scoped', async () => {
  const admin = await token('admin-eg', 'EG', 'admin');
  const now = Date.now();
  for (const [cc, action] of [['EG', 'eg.action'], ['SA', 'sa.action']]) {
    db.prepare(
      'INSERT INTO audit_log (id,country_code,actor_id,actor_kind,action,target_type,target_id,created_at) VALUES (?,?,?,?,?,?,?,?)',
    ).run(crypto.randomUUID(), cc, `admin-${cc.toLowerCase()}`, 'admin',
      action, 'user', 'a-eg', now);
  }
  const r = await call(handlePhase5AdminRoute,
    '/api/admin/fraud/users/a-eg/trace?access_reason=review', { tok: admin });
  assert.equal(r.status, 200);
  const actions = r.json.recent_admin_actions.map((x) => x.action);
  assert.ok(actions.includes('eg.action'));
  assert.ok(!actions.includes('sa.action'));
});

test('media cleanup own-country default + selected-only delete', async () => {
  const admin = await token('admin-eg', 'EG', 'admin');
  const mod = await token('mod-eg', 'EG', 'moderator');
  const user = await token('a-eg', 'EG', 'user');
  let r = await call(handleMediaRoute, '/api/admin/media-cleanup/scan',
    { method: 'POST', tok: admin, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.json.country_code, 'EG');
  assert.equal(r.json.orphans.length, 2);
  assert.ok(r.json.orphans.every((o) => o.public_id.startsWith('eg/')));
  assert.equal((await call(handleMediaRoute,
    '/api/admin/media-cleanup/scan',
    { method: 'POST', tok: mod, body: {} })).status, 403);
  assert.equal((await call(handleMediaRoute,
    '/api/admin/media-cleanup/scan',
    { method: 'POST', tok: user, body: {} })).status, 403);
  // Selected subset only; foreign key in selection never deleted.
  r = await call(handleMediaRoute, '/api/admin/media-cleanup/delete', {
    method: 'POST', tok: admin,
    body: {
      orphan_keys: ['eg/media/listing/owner1/orphan1-main.jpg',
        'sa/media/listing/owner1/orphan1-main.jpg'],
      confirm: true,
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.deleted_objects, 1);
  assert.equal(r.json.skipped_not_in_plan, 1);
  assert.deepEqual(deletedKeys,
    ['eg/media/listing/owner1/orphan1-main.jpg']);
  // Log defaults to own country too.
  r = await call(handleMediaRoute, '/api/admin/media-cleanup/log',
    { tok: admin });
  assert.equal(r.status, 200);
  assert.equal(r.json.country_code, 'EG');
  assert.ok(r.json.items.every((i) => i.country_code === 'EG'));
});

test('foreign staff cannot preview non-public listing', async () => {
  const egMod = await token('mod-eg', 'EG', 'moderator');
  const saMod = await token('mod-sa', 'SA', 'moderator');
  const saAdmin = await token('admin-sa', 'SA', 'admin');
  const path = '/api/listings/l-eg-1?country=EG';
  assert.equal((await call(handleListingsRoute, path,
    { tok: saMod })).status, 404);
  assert.equal((await call(handleListingsRoute, path,
    { tok: saAdmin })).status, 404);
  assert.equal((await call(handleListingsRoute, path,
    { tok: egMod })).status, 200);
});

test('locations cross-country edit audits under target country', async () => {
  const admin = await token('admin-eg', 'EG', 'admin');
  const r = await call(handleGapRoute, '/api/locations/admin/nodes/city-sa', {
    method: 'PATCH', tok: admin, body: { name_ar: 'العاصمة المعدلة' },
  });
  assert.equal(r.status, 200);
  const row = db.prepare(
    "SELECT country_code FROM audit_log WHERE action = 'location_update' AND target_id = 'city-sa' ORDER BY created_at DESC LIMIT 1",
  ).get();
  assert.equal(row.country_code, 'SA');
  // Nodes default to actor country, not SA.
  const nodes = await call(handleGapRoute, '/api/locations/admin/nodes',
    { tok: admin });
  assert.equal(nodes.status, 200);
  assert.ok(nodes.json.items.every((i) => i.country === 'EG'));
});

test('support/ban-appeal explicit foreign country rejected, not ignored', async () => {
  const admin = await token('admin-eg', 'EG', 'admin');
  let r = await call(handlePhase5TrustRoute,
    '/api/admin/support/tickets?country_code=SA', { tok: admin });
  assert.equal(r.status, 409);
  r = await call(handlePhase5TrustRoute, '/api/admin/support/tickets',
    { tok: admin });
  assert.equal(r.status, 200);
  assert.equal(r.json.country_code, 'EG');
  r = await call(handlePhase5TrustRoute,
    '/api/admin/ban-appeals?cc=KW', { tok: admin });
  assert.equal(r.status, 409);
  r = await call(handlePhase5TrustRoute, '/api/admin/ban-appeals',
    { tok: admin });
  assert.equal(r.status, 200);
  // Moderator/user have no support-admin access.
  const mod = await token('mod-eg', 'EG', 'moderator');
  assert.equal((await call(handlePhase5TrustRoute,
    '/api/admin/support/tickets', { tok: mod })).status, 403);
});
