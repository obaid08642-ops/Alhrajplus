// Retention completeness round 3 (2026-12-29, backend/db/security lane):
// the remaining append-only ledgers/caches whose readers are all
// time-bounded had NO cron retention, so they grew forever:
//   listing_contact_reveals  1h reveal cap + seller analytics <=90d
//                            (also privacy: who revealed whose phone)
//   share_opens              guest-insertable dedupe ledger, no reader
//   haggle_events            7d counter cap only
//   possession_challenges    1d daily-limit ledger only
//   seller_events            seller analytics <=90d
//   ai_usage_events          admin usage report days <=90
//   translation_cache        cache rows never expired (stale forever)
// Windows are >=2x the longest reader lookback (180d vs 90d; 90d vs
// 7d/1d caps). Real SQLite, all real migrations, real cron handler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleScheduled } from '../src/index.ts';

const DAY = 86_400_000;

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
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      return out;
    },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  ins(`INSERT INTO users (id,country_code,display_name,role,status,created_at,updated_at)
       VALUES ('seller-eg','EG','Seller','user','active',?,?),
              ('buyer-eg','EG','Buyer','user','active',?,?)`,
    now, now, now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'مركبات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'capital', 'العاصمة', now, now);
  ins(`INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,
         title,description,title_norm,desc_norm,price_minor,currency_code,
         status,sort_at,published_at,expires_at,created_at,updated_at)
       VALUES ('l1','EG','seller-eg','cat-eg','city-eg','l1','سيارة','وصف',
         'سياره','وصف',100000,'EGP','active',?,?,?,?,?)`,
    now, now, now + DAY, now, now);
  return db;
}

test('cron retention bounds remaining ledgers, keeps in-window rows', async () => {
  const db = makeDb();
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  // 180d window tables: old = 200d (gone), edge = 100d (kept, inside
  // the 90d reader lookback + margin), new = now (kept).
  ins(`INSERT INTO listing_contact_reveals (id,country_code,listing_id,viewer_id,created_at)
       VALUES ('cr-old','EG','l1','buyer-eg',?),('cr-edge','EG','l1','buyer-eg',?),
              ('cr-new','EG','l1','buyer-eg',?)`,
    now - 200 * DAY, now - 100 * DAY, now);
  ins(`INSERT INTO listing_shares (id,country_code,listing_id,sharer_id,channel,client_share_id,created_at)
       VALUES ('sh1','EG','l1','seller-eg','whatsapp','client-share-1',?)`, now);
  ins(`INSERT INTO share_opens (id,country_code,share_id,opened_at,visitor_hash)
       VALUES ('so-old','EG','sh1',?,'vh-old'),('so-edge','EG','sh1',?,'vh-edge'),
              ('so-new','EG','sh1',?,'vh-new')`,
    now - 200 * DAY, now - 100 * DAY, now);
  ins(`INSERT INTO seller_events (id,country_code,seller_id,listing_id,kind,count,created_at)
       VALUES ('se-old','EG','seller-eg','l1','views',3,?),
              ('se-edge','EG','seller-eg','l1','views',2,?),
              ('se-new','EG','seller-eg','l1','views',1,?)`,
    now - 200 * DAY, now - 100 * DAY, now);
  ins(`INSERT INTO ai_usage_events (id,country_code,provider,model,feature,units,created_at)
       VALUES ('ai-old','EG','gemini','m','autofill',5,?),
              ('ai-edge','EG','gemini','m','autofill',4,?),
              ('ai-new','EG','gemini','m','autofill',3,?)`,
    now - 200 * DAY, now - 100 * DAY, now);
  ins(`INSERT INTO translation_cache (cache_key,country_code,target_lang,translated,created_at)
       VALUES ('tc-old','EG','en','old',?),('tc-edge','EG','en','edge',?),
              ('tc-new','EG','en','new',?)`,
    now - 200 * DAY, now - 100 * DAY, now);
  // 90d window tables: old = 120d (gone), edge = 30d (kept, far beyond
  // the 7d/1d cap readers), new = now (kept).
  ins(`INSERT INTO haggle_events (id,country_code,listing_id,buyer_id,seller_id,
         outcome,offer_amount_minor,counter_amount_minor,created_at)
       VALUES ('hg-old','EG','l1','buyer-eg','seller-eg','counter',50000,75000,?),
              ('hg-edge','EG','l1','buyer-eg','seller-eg','counter',50000,75000,?),
              ('hg-new','EG','l1','buyer-eg','seller-eg','decline',40000,NULL,?)`,
    now - 120 * DAY, now - 30 * DAY, now);
  ins(`INSERT INTO possession_challenges (id,country_code,listing_id,user_id,created_at)
       VALUES ('pc-old','EG','l1','seller-eg',?),('pc-edge','EG','l1','seller-eg',?),
              ('pc-new','EG','l1','seller-eg',?)`,
    now - 120 * DAY, now - 30 * DAY, now);

  // Daily tier since 2027-01-02 (usage reduction).
  await handleScheduled(
    { DB: d1Shim(db), SESSION_SIGNING_KEY: 'test-key', DEFAULT_COUNTRY: 'EG' },
    '0 3 * * *');

  const ids = (t, col = 'id') => db.prepare(
    `SELECT ${col} AS v FROM ${t} ORDER BY ${col}`).all().map((r) => r.v);
  assert.deepEqual(ids('listing_contact_reveals'), ['cr-edge', 'cr-new']);
  assert.deepEqual(ids('share_opens'), ['so-edge', 'so-new']);
  assert.deepEqual(ids('seller_events'), ['se-edge', 'se-new']);
  assert.deepEqual(ids('ai_usage_events'), ['ai-edge', 'ai-new']);
  assert.deepEqual(ids('translation_cache', 'cache_key'),
    ['tc-edge', 'tc-new']);
  assert.deepEqual(ids('haggle_events'), ['hg-edge', 'hg-new']);
  assert.deepEqual(ids('possession_challenges'), ['pc-edge', 'pc-new']);
  // The share link itself is never aged out by the opens sweep.
  assert.deepEqual(ids('listing_shares'), ['sh1']);
});

test('retention sweep indexes exist for the aged-out ledgers', () => {
  const db = makeDb();
  const names = new Set(db.prepare(
    "SELECT name FROM sqlite_master WHERE type='index'").all()
    .map((r) => r.name));
  for (const name of [
    'idx_contact_reveals_created', 'idx_share_opens_opened',
    'idx_seller_events_created', 'idx_ai_usage_created',
    'idx_translation_cache_created', 'idx_haggle_events_created',
    'idx_possession_challenges_created',
  ]) {
    assert.ok(names.has(name), `missing index ${name}`);
  }
});
