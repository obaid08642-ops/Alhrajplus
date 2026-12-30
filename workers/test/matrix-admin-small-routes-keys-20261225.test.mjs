// Matrix parity (2026-12-25 watch-1742): phase5-admin small routes
// report backend keys alongside the Workers-native ones: licence
// skip/status/total, meetup-stake-disputes total, pending questions
// has_more/total, listings/seriousness appeals skip/total, admin
// listings skip/total, fraud alerts country_code/min_score/total,
// team admins/count, team role changed/success/user_id.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-admin-small-routes-20261225';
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
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt-ar','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'vehicles-ar', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-EG', 'EG', 'region', 'region-ar', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-EG', 'capital', 'capital-ar', now, now);
  let seq = 0;
  for (const [id, role] of [['admin-eg', 'admin'], ['admin2-eg', 'admin'],
    ['mod-eg', 'moderator'], ['u-eg', 'user'], ['u-eg2', 'user']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@eg.test`, `+2010000000${seq++}`, role, now, now);
  }
  for (const id of ['l-eg-1', 'l-eg-2']) {
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
      'price_minor,currency_code,status,sort_at,published_at,expires_at,is_demo,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, 'EG', 'u-eg', 'cat-eg', 'city-eg', id, 'car', 'desc here',
      normalizeArabic('car'), normalizeArabic('desc'), 100000, 'EGP', 'active',
      now, now, now + 3600000, 0, now, now);
  }
  return db;
}

async function adminTok() {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub: 'admin-eg', country: 'EG', role: 'admin', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, 'admin-eg', await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + 86400000);
  return tok;
}

async function call(db, tok, path, { method = 'GET', body = null } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
  const res = await handlePhase5AdminRoute(req, env, new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('list routes: total/skip/has_more/status are real queue depths', async () => {
  const db = makeDb();
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins('INSERT INTO verification_reviews (id,country_code,user_id,kind,status,badge_visible,reviewer_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'vr1', 'EG', 'u-eg', 'licence', 'pending', 0, 'admin-eg', now, now);
  ins('INSERT INTO verification_reviews (id,country_code,user_id,kind,status,badge_visible,reviewer_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'vr2', 'EG', 'u-eg2', 'licence', 'approved', 0, 'admin-eg', now, now + 1);
  ins('INSERT INTO viewing_appointments (id,country_code,listing_id,buyer_id,seller_id,proposer_id,proposed_at,place_name,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    'va1', 'EG', 'l-eg-1', 'u-eg2', 'u-eg', 'u-eg2', now, 'some place', 'proposed', now, now);
  ins('INSERT INTO viewing_stakes (viewing_id,role,country_code,user_id,amount,status,placed_at) VALUES (?,?,?,?,?,?,?)',
    'va1', 'buyer', 'EG', 'u-eg2', 5, 'disputed', now);
  ins('INSERT INTO listing_questions (id,listing_id,country_code,asker_id,question,moderation_state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'q1', 'l-eg-1', 'EG', 'u-eg2', 'available?', 'pending', now, now);
  ins('INSERT INTO admin_appeals (id,country_code,kind,user_id,listing_id,status,reason,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'ap1', 'EG', 'listing', 'u-eg', 'l-eg-1', 'pending', 'please', now, now);
  ins('INSERT INTO admin_appeals (id,country_code,kind,user_id,status,reason,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'ap2', 'EG', 'seriousness', 'u-eg', 'pending', 'please', now, now);
  const tok = await adminTok();

  const licence = await call(db, tok, '/api/admin/licence-verifications');
  assert.equal(licence.status, 200);
  assert.equal(licence.json.total, 2);
  assert.equal(licence.json.skip, 0);
  assert.equal(licence.json.status, 'all');
  assert.equal(licence.json.has_more, false);
  const pending = await call(db, tok, '/api/admin/licence-verifications?status=pending');
  assert.equal(pending.json.total, 1);
  assert.equal(pending.json.status, 'pending');
  assert.deepEqual(pending.json.items.map((i) => i.id), ['vr1']);
  assert.equal((await call(db, tok, '/api/admin/licence-verifications?status=bogus')).status, 400);
  const paged = await call(db, tok, '/api/admin/licence-verifications?limit=1&skip=1');
  assert.equal(paged.json.items.length, 1);
  assert.equal(paged.json.skip, 1);
  assert.equal(paged.json.offset, 1);
  assert.equal(paged.json.total, 2);

  const meetup = await call(db, tok, '/api/admin/meetup-stake-disputes');
  assert.equal(meetup.json.total, 1);
  assert.equal(meetup.json.items.length, 1);

  const questions = await call(db, tok, '/api/admin/listing-questions/pending?limit=1');
  assert.equal(questions.json.total, 1);
  assert.equal(questions.json.has_more, false);

  const appeals = await call(db, tok, '/api/admin/listings/appeals');
  assert.equal(appeals.json.total, 1);
  assert.equal(appeals.json.skip, 0);
  const serious = await call(db, tok, '/api/admin/seriousness-appeals');
  assert.equal(serious.json.total, 1);

  const listings = await call(db, tok, '/api/admin/listings?limit=1');
  assert.equal(listings.json.total, 2);
  assert.equal(listings.json.skip, 0);
  assert.equal(listings.json.has_more, true);
  const listings2 = await call(db, tok, '/api/admin/listings?limit=1&skip=1');
  assert.equal(listings2.json.has_more, false);
  assert.notEqual(listings.json.items[0].id, listings2.json.items[0].id);
});

test('fraud alerts: country_code/min_score/total filter the stored queue', async () => {
  const db = makeDb();
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  for (const [id, user, score] of [['fa1', 'u-eg', 80], ['fa2', 'u-eg2', 10]]) {
    ins('INSERT INTO fraud_alerts (id,country_code,user_id,kind,severity,score,status,first_seen_at,last_seen_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      id, 'EG', user, 'fraud_score', 'high', score, 'open', now, now, now, now);
  }
  const tok = await adminTok();
  const alerts = await call(db, tok, '/api/admin/fraud/alerts');
  assert.equal(alerts.status, 200);
  assert.equal(alerts.json.country_code, 'EG');
  assert.equal(alerts.json.min_score, 25);
  assert.equal(alerts.json.total, 1);
  assert.deepEqual(alerts.json.items.map((i) => i.id), ['fa1']);
  const low = await call(db, tok, '/api/admin/fraud/alerts?min_score=5');
  assert.equal(low.json.min_score, 5);
  assert.equal(low.json.total, 2);
  assert.equal((await call(db, tok, '/api/admin/fraud/alerts?min_score=abc')).status, 400);
  assert.equal((await call(db, tok, '/api/admin/fraud/alerts?min_score=101')).status, 400);
});

test('team: admins/count plus role changed/success/user_id, replay is a no-op', async () => {
  const db = makeDb();
  const tok = await adminTok();
  const team = await call(db, tok, '/api/admin/team');
  assert.equal(team.status, 200);
  assert.equal(team.json.count, 2);
  assert.deepEqual(team.json.admins.map((a) => a.id).sort(), ['admin-eg', 'admin2-eg']);
  assert.equal(team.json.total, 3); // native items: 2 admins + 1 moderator

  const replay = await call(db, tok, '/api/admin/team/mod-eg/role',
    { method: 'POST', body: { role: 'moderator' } });
  assert.equal(replay.status, 200);
  assert.equal(replay.json.success, true);
  assert.equal(replay.json.user_id, 'mod-eg');
  assert.equal(replay.json.changed, false);
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM audit_log WHERE action='admin.team.role'").get().n, 0);

  const grant = await call(db, tok, '/api/admin/team/u-eg/role',
    { method: 'POST', body: { role: 'moderator', confirm: true, reason: 'trusted reviewer' } });
  assert.equal(grant.json.success, true);
  assert.equal(grant.json.user_id, 'u-eg');
  assert.equal(grant.json.changed, true);
  assert.equal(grant.json.role, 'moderator');
  assert.equal(db.prepare("SELECT role FROM users WHERE id='u-eg'").get().role, 'moderator');
});
