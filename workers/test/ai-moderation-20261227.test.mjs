// AI moderation slice (2026-12-27, migration 0045): workers
// mirror of backend ai_moderate_listing. Fail-closed: no key,
// provider error, or malformed reply writes/flags/pings
// nothing. Risky (score >= 0.6 + known category) stores the
// score, merges ai:<category> flags, holds pending_review,
// and pings admins with ai_moderation_flagged.
// Real SQLite + every real migration + D1 shim, same harness
// as dhash-20261227. Provider is a fake fetch; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { aiModerateListing } from '../src/listings-routes.ts';
import {
  aiModerationBlob, parseAiModerationResult,
} from '../src/ai-moderation.mjs';
import { normalizeArabic } from '../src/logic.mjs';

const DAY = 86_400_000;

test('pure AI moderation law mirrors backend', () => {
  assert.equal(aiModerationBlob('t'.repeat(400), 'd'.repeat(2000))
    .length, 300 + 1 + 1500);
  const risky = parseAiModerationResult(
    '{"score":0.9,"categories":["scam","scam","invented"],' +
    '"reason":"نصب واضح"}');
  assert.equal(risky.risky, true);
  assert.deepEqual(risky.categories, ['scam']);
  assert.equal(parseAiModerationResult(
    '{"score":0.59,"categories":["scam"],"reason":""}').risky,
  false);
  assert.equal(parseAiModerationResult(
    '{"score":0.9,"categories":[],"reason":""}').risky, false);
  assert.equal(parseAiModerationResult(
    '{"score":0.9,"categories":["invented"],"reason":""}').risky,
  false);
  assert.equal(parseAiModerationResult('no json'), null);
  assert.equal(parseAiModerationResult(
    '{"score":2,"categories":["scam"]}'), null);
  assert.equal(parseAiModerationResult(
    '{"score":"0.9","categories":["scam"]}'), null);
  assert.equal(parseAiModerationResult(null), null);
});

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(
            ...values.map((v) => v ?? null)).map((r) => ({ ...r })) };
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
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
    'eg-cat-furniture', 'EG', 'furniture', 'أثاث', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region-eg', 'region-eg', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-cairo', 'EG', 'region-eg', 'cairo', 'القاهرة', now, now);
  let seq = 0;
  for (const [id, role] of [['admin-eg', 'admin'], ['u-a', 'user']]) {
    ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, 'EG', id, `+2011000003${seq++}`, role, now - 90 * DAY, now);
  }
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,' +
    'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  'lst-a', 'EG', 'u-a', 'eg-cat-furniture', 'city-cairo', 'lst-a',
  'كنبة للبيع', 'وصف كافٍ للإعلان', normalizeArabic('كنبة للبيع'),
  normalizeArabic('وصف كافٍ للإعلان'), 1_000_000, 'EGP', 'fixed',
  'active', now, now + 3_600_000, now, now);
  return db;
}

function geminiFetch(text, ok = true) {
  return async () => ({
    ok,
    async json() {
      return { candidates: [{ content: { parts: [{ text }] } }] };
    },
  });
}

const INPUT = { country: 'EG', listingId: 'lst-a',
  title: 'كنبة للبيع', description: 'وصف كافٍ للإعلان' };

test('no key / provider error / malformed = fail-closed no-op',
  async () => {
    const db = makeDb();
    const shim = d1Shim(db);
    let r = await aiModerateListing({}, shim, INPUT,
      geminiFetch('{"score":0.99,"categories":["scam"]}'));
    assert.equal(r.status, 'skipped');
    r = await aiModerateListing({ GEMINI_API_KEY: 'k' }, shim,
      INPUT, geminiFetch('x', false));
    assert.equal(r.status, 'skipped');
    r = await aiModerateListing({ GEMINI_API_KEY: 'k' }, shim,
      INPUT, geminiFetch('not json at all'));
    assert.equal(r.status, 'skipped');
    const row = db.prepare(
      'SELECT status, ai_moderation_score s, ' +
      'moderation_flags_json f FROM listings WHERE id = ?',
    ).get('lst-a');
    assert.equal(row.status, 'active');
    assert.equal(row.s, null);
    assert.equal(row.f, null);
    assert.equal(db.prepare(
      'SELECT COUNT(*) c FROM notifications').get().c, 0);
  });

test('risky stores score, flags ai:<cat>, holds, pings admin',
  async () => {
    const db = makeDb();
    const r = await aiModerateListing(
      { GEMINI_API_KEY: 'k' }, d1Shim(db), INPUT,
      geminiFetch('{"score":0.9,"categories":["scam","fraud"],' +
        '"reason":"نصب"}'));
    assert.equal(r.status, 'flagged');
    assert.equal(r.sent, 1);
    const row = db.prepare(
      'SELECT status, ai_moderation_score s, ' +
      'ai_moderation_categories_json c, moderation_flags_json f ' +
      'FROM listings WHERE id = ?').get('lst-a');
    assert.equal(row.status, 'pending_review');
    assert.equal(row.s, 0.9);
    assert.deepEqual(JSON.parse(row.c), ['scam', 'fraud']);
    assert.deepEqual(JSON.parse(row.f), ['ai:scam', 'ai:fraud']);
    const notes = db.prepare(
      'SELECT kind, user_id FROM notifications').all();
    assert.equal(notes.length, 1);
    assert.equal(notes[0].kind, 'ai_moderation_flagged');
    assert.equal(notes[0].user_id, 'admin-eg');
  });

test('clean score stores without flag, hold, or ping', async () => {
  const db = makeDb();
  const r = await aiModerateListing(
    { GEMINI_API_KEY: 'k' }, d1Shim(db), INPUT,
    geminiFetch('{"score":0.1,"categories":[],"reason":"آمن"}'));
  assert.equal(r.status, 'clean');
  const row = db.prepare(
    'SELECT status, ai_moderation_score s, ' +
    'moderation_flags_json f FROM listings WHERE id = ?',
  ).get('lst-a');
  assert.equal(row.status, 'active');
  assert.equal(row.s, 0.1);
  assert.equal(row.f, null);
  assert.equal(db.prepare(
    'SELECT COUNT(*) c FROM notifications').get().c, 0);
});
