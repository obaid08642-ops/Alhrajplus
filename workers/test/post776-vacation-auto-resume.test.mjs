// Post-775 audit: vacation mode pauses the seller's listings until
// ends_at, but the only resume paths were the seller opening
// GET /users/me/vacation or ending it by hand -- a seller who never
// revisits that page kept every listing paused forever after the
// vacation ended, with no vacation_resumed notification. The legacy
// adjacent sweep (_process_adjacent_sweeps) resumed expired
// vacations and notified; it was lost in the Workers port.
// sweepVacationAutoResume restores it (hourly cron in index.ts).
// Real SQLite + real migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { sweepVacationAutoResume } from '../src/groupa-routes.ts';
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

function makeDb({ endsInMs = -DAY, pause = 1 } = {}) {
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
    '+201000000601', 'user', 'active', now, now);
  const listing = (id, status, vacationPaused, expiresAt = null) =>
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,vacation_paused,expires_at,sort_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, 'EG', 'u-seller', 'cat-eg', 'city-eg', id, 'عربية للبيع',
      'وصف كافٍ للإعلان هنا', normalizeArabic('عربية للبيع'), 'وصف',
      50000000, 'EGP', status, vacationPaused, expiresAt, now, now, now);
  listing('lst-vacation', 'paused', 1);
  listing('lst-hand', 'paused', 0);
  listing('lst-expired', 'paused', 1, now - DAY);
  ins('INSERT INTO user_vacation_modes (user_id,country_code,active,starts_at,ends_at,message,pause_notifications,paused_count,ended_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    'u-seller', 'EG', 1, now - 7 * DAY, now + endsInMs, '', pause, 2,
    null, now, now);
  return { db, now };
}

const envFor = (db) => ({ DB: d1Shim(db), DEFAULT_COUNTRY: 'EG' });
const statusOf = (db, id) => db.prepare(
  'SELECT status, vacation_paused FROM listings WHERE id = ?').get(id);
const vacationOf = (db) => db.prepare(
  'SELECT active, ended_at FROM user_vacation_modes WHERE user_id = ?')
  .get('u-seller');
const resumedInbox = (db) => db.prepare(
  "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND kind = 'vacation_resumed'")
  .get('u-seller').n;

test('expired vacation resumes vacation-paused listings and notifies', async () => {
  const { db, now } = makeDb();
  const counts = await sweepVacationAutoResume(envFor(db), d1Shim(db), now);
  assert.deepEqual(counts, { resumed: 1, listings: 1, notified: 1 });
  assert.deepEqual({ ...statusOf(db, 'lst-vacation') },
    { status: 'active', vacation_paused: 0 });
  // Hand-paused listings are never resumed by the sweep.
  assert.deepEqual({ ...statusOf(db, 'lst-hand') },
    { status: 'paused', vacation_paused: 0 });
  // Expired-while-away rows keep their pause but lose the flag.
  assert.deepEqual({ ...statusOf(db, 'lst-expired') },
    { status: 'paused', vacation_paused: 0 });
  const vacation = vacationOf(db);
  assert.equal(vacation.active, 0);
  assert.equal(typeof vacation.ended_at, 'number');
  assert.equal(resumedInbox(db), 1);
});

test('second sweep is a no-op (no double resume or notify)', async () => {
  const { db, now } = makeDb();
  await sweepVacationAutoResume(envFor(db), d1Shim(db), now);
  const counts = await sweepVacationAutoResume(envFor(db), d1Shim(db), now);
  assert.deepEqual(counts, { resumed: 0, listings: 0, notified: 0 });
  assert.equal(resumedInbox(db), 1);
});

test('still-active vacation is untouched', async () => {
  const { db, now } = makeDb({ endsInMs: 7 * DAY });
  const counts = await sweepVacationAutoResume(envFor(db), d1Shim(db), now);
  assert.deepEqual(counts, { resumed: 0, listings: 0, notified: 0 });
  assert.deepEqual({ ...statusOf(db, 'lst-vacation') },
    { status: 'paused', vacation_paused: 1 });
  assert.equal(vacationOf(db).active, 1);
  assert.equal(resumedInbox(db), 0);
});

test('pause_notifications does not suppress the resumed notice', async () => {
  // The claim flips active=0 before notifyUser, so the vacation
  // pause gate no longer applies to the end-of-vacation notice.
  const { db, now } = makeDb({ pause: 1 });
  const counts = await sweepVacationAutoResume(envFor(db), d1Shim(db), now);
  assert.equal(counts.notified, 1);
  assert.equal(resumedInbox(db), 1);
});
