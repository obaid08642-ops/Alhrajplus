// Post-777 audit: a viewing proposal the seller never answered
// stayed 'proposed' forever after its proposed time -- accept,
// decline and cancel all answered already_passed, 'expired' was a
// schema/client status (انتهى دون رد) with no writer, and the
// one-pending unique index blocked the buyer from ever proposing
// another viewing for that listing. sweepViewingExpiry (hourly
// cron in index.ts, plus lazy expiry on list/propose/transition)
// now expires past unanswered proposals claim-first and notifies
// both parties once. Real SQLite + real migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { sweepViewingExpiry } from '../src/phase4-offers.ts';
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
  for (const [id, phone] of [['u-seller', '+201000000778'],
    ['u-buyer', '+201000000779']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@test.invalid`, phone, 'user', 'active',
      now, now);
  }
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,expires_at,sort_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'lst-1', 'EG', 'u-seller', 'cat-eg', 'city-eg', 'lst-1',
    'عربية للبيع', 'وصف كافٍ للإعلان هنا',
    normalizeArabic('عربية للبيع'), 'وصف', 50000000, 'EGP', 'active',
    now + 29 * DAY, now, now, now);
  const viewing = (id, status, proposedAt) =>
    ins('INSERT INTO viewing_appointments (id,country_code,listing_id,listing_title,buyer_id,seller_id,proposer_id,proposed_at,place_name,status,history_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, 'EG', 'lst-1', 'عربية للبيع', 'u-buyer', 'u-seller',
      'u-buyer', proposedAt, 'ميدان عام', status,
      JSON.stringify([{ action: 'propose', by: 'u-buyer', at: now - DAY }]),
      now - DAY, now - DAY);
  // Unanswered and past its time: must expire.
  viewing('view-past', 'proposed', now - 3600_000);
  // Accepted and past its time: untouched (complete/no-show own it).
  viewing('view-accepted', 'accepted', now - 3600_000);
  return { db, now, viewing };
}

const envFor = (db) => ({ DB: d1Shim(db), DEFAULT_COUNTRY: 'EG' });
const viewingOf = (db, id) => db.prepare(
  'SELECT status, history_json FROM viewing_appointments WHERE id = ?')
  .get(id);

test('past unanswered proposal expires, accepted untouched', async () => {
  const { db, now } = makeDb();
  const counts = await sweepViewingExpiry(envFor(db), d1Shim(db), now);
  assert.deepEqual(counts, { expired: 1, notified: 2 });
  const past = viewingOf(db, 'view-past');
  assert.equal(past.status, 'expired');
  assert.match(past.history_json, /"expire"/);
  assert.equal(viewingOf(db, 'view-accepted').status, 'accepted');
});

test('future proposal is untouched', async () => {
  const { db, now, viewing } = makeDb();
  await sweepViewingExpiry(envFor(db), d1Shim(db), now);
  viewing('view-future', 'proposed', now + DAY);
  const counts = await sweepViewingExpiry(envFor(db), d1Shim(db), now);
  assert.deepEqual(counts, { expired: 0, notified: 0 });
  assert.equal(viewingOf(db, 'view-future').status, 'proposed');
});

test('second sweep is a no-op (claim prevents double expiry)', async () => {
  const { db, now } = makeDb();
  await sweepViewingExpiry(envFor(db), d1Shim(db), now);
  const counts = await sweepViewingExpiry(envFor(db), d1Shim(db), now);
  assert.deepEqual(counts, { expired: 0, notified: 0 });
});

test('expiry unblocks a fresh proposal for the same listing+buyer',
  async () => {
    const { db, now, viewing } = makeDb();
    // Before expiry the one-pending unique index rejects a second
    // proposal -- the deadlock this sweep removes.
    assert.throws(() => viewing('view-blocked', 'proposed', now + DAY));
    await sweepViewingExpiry(envFor(db), d1Shim(db), now);
    viewing('view-fresh', 'proposed', now + DAY);
    assert.equal(viewingOf(db, 'view-fresh').status, 'proposed');
  });
