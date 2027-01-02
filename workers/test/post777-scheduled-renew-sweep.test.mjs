// Post-776 audit: sellers can create/list/cancel scheduled renews
// (groupc + s20, web + mobile, kept by U-096), but the only executor
// was POST /api/cron/scheduled-renews behind CRON_SECRET -- an external
// caller no Workers-era runbook configures, while every other sweep
// runs from the internal scheduled() cron. Due renews sat in
// 'scheduled' forever. sweepScheduledRenews is now the shared
// executor (hourly cron in index.ts; legacy endpoint delegates,
// claim-first so the two paths never renew one job twice).
// Real SQLite + real migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { sweepScheduledRenews } from '../src/remaining-routes.ts';
import { normalizeArabic } from '../src/logic.mjs';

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
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

const DAY = 86_400_000;

function makeDb() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'مركبات', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?,?)',
    'region-eg', 'EG', 'adm1', 'region', 'المنطقة', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'city-eg', 'EG', 'region-eg', 'adm2', 'cairo', 'القاهرة', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'u-seller', 'EG', 'u-seller', 'u-seller@test.invalid',
    '+201000000777', 'user', 'active', now, now);
  const listing = (id, status, expiresAt, sortAt) =>
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,expires_at,sort_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, 'EG', 'u-seller', 'cat-eg', 'city-eg', id, 'عربية للبيع',
      'وصف كافٍ للإعلان هنا', normalizeArabic('عربية للبيع'), 'وصف',
      50000000, 'EGP', status, expiresAt, sortAt, now, now);
  // Expired listing with a due schedule: must renew.
  listing('lst-expired', 'expired', now - DAY, now - 31 * DAY);
  // Fresh active listing with a due schedule: renew gate says not
  // due, so the job completes as a no-op without a sort_at restamp.
  listing('lst-fresh', 'active', now + 29 * DAY, now);
  // Expired listing whose schedule is in the future: untouched.
  listing('lst-future', 'expired', now - DAY, now - 31 * DAY);
  const job = (id, listingId, runAt) =>
    ins('INSERT INTO scheduled_renews (id,user_id,country_code,listing_id,run_at,status,created_at) VALUES (?,?,?,?,?,?,?)',
      id, 'u-seller', 'EG', listingId, runAt, 'scheduled', now);
  job('job-due', 'lst-expired', now - 60_000);
  job('job-notdue', 'lst-fresh', now - 60_000);
  job('job-future', 'lst-future', now + DAY);
  return { db, now };
}

const envFor = (db) => ({ DB: d1Shim(db), DEFAULT_COUNTRY: 'EG' });
const listingOf = (db, id) => db.prepare(
  'SELECT status, renew_count, sort_at FROM listings WHERE id = ?').get(id);
const jobOf = (db, id) => db.prepare(
  'SELECT status, error FROM scheduled_renews WHERE id = ?').get(id);

test('due scheduled renew renews the expired listing', async () => {
  const { db, now } = makeDb();
  const counts = await sweepScheduledRenews(envFor(db), d1Shim(db), now);
  assert.deepEqual(counts, { due: 2, done: 2, failed: 0,
    skipped_not_due: 1, skipped_risk_held: 0 });
  const renewed = listingOf(db, 'lst-expired');
  assert.equal(renewed.status, 'active');
  assert.equal(renewed.renew_count, 1);
  assert.equal(renewed.sort_at, now);
  assert.deepEqual({ ...jobOf(db, 'job-due') },
    { status: 'done', error: null });
});

test('not-due schedule completes as no-op, never restamps', async () => {
  const { db, now } = makeDb();
  await sweepScheduledRenews(envFor(db), d1Shim(db), now);
  const fresh = listingOf(db, 'lst-fresh');
  assert.equal(fresh.status, 'active');
  assert.equal(fresh.renew_count, 0);
  assert.equal(fresh.sort_at, now);
  assert.deepEqual({ ...jobOf(db, 'job-notdue') },
    { status: 'done', error: 'renew_not_due' });
});

test('future schedule and its listing are untouched', async () => {
  const { db, now } = makeDb();
  await sweepScheduledRenews(envFor(db), d1Shim(db), now);
  assert.equal(listingOf(db, 'lst-future').status, 'expired');
  assert.deepEqual({ ...jobOf(db, 'job-future') },
    { status: 'scheduled', error: null });
});

test('second sweep is a no-op (claim prevents double renew)', async () => {
  const { db, now } = makeDb();
  await sweepScheduledRenews(envFor(db), d1Shim(db), now);
  const counts = await sweepScheduledRenews(envFor(db), d1Shim(db), now);
  assert.deepEqual(counts, { due: 0, done: 0, failed: 0,
    skipped_not_due: 0, skipped_risk_held: 0 });
  assert.equal(listingOf(db, 'lst-expired').renew_count, 1);
});
