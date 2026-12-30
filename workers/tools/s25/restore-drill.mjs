#!/usr/bin/env node
// S25 full local restore drill (U-066/U-067/U-069 evidence).
//
// Builds a database from EVERY migration, seeds two countries of
// realistic rows plus deliberate pollution (demo user/listing, wrong
// currency, cross-country city), then proves end to end:
//   1. backup -> manifest (counts/checksums/objects)
//   2. restore into a fresh file -> zero diff, integrity ok, FK clean,
//      FTS MATCH finds the seeded listing, a trigger still fires
//   3. tampered dump is refused by hash
//   4. data-quality scan finds exactly the planted pollution and
//      quarantine moves it (staff + seller-with-listings protected)
//   5. R2 mirror manifest -> delete one object (erasure) -> verify
//      diff names exactly that key; restore the bytes -> verify ok
// Prints one JSON summary; exit 1 on any failed assertion. Workdir is
// a temp dir unless --workdir is given. Never touches a live system.
import { execFileSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');
const workdir = process.argv.includes('--workdir')
  ? process.argv[process.argv.indexOf('--workdir') + 1]
  : mkdtempSync(join(tmpdir(), 's25-drill-'));
mkdirSync(workdir, { recursive: true });
const now = 1_767_000_000_000;
const assert = (cond, label) => {
  if (!cond) throw new Error(`drill assertion failed: ${label}`);
};
const run = (script, args, opts = {}) => execFileSync(
  opts.python ? 'python3' : process.execPath,
  [join(here, script), ...args],
  { encoding: 'utf8' });

// ---- build source DB from all migrations + sample data
const srcPath = join(workdir, 'source.sqlite');
if (existsSync(srcPath)) rmSync(srcPath);
const db = new DatabaseSync(srcPath);
db.exec('PRAGMA foreign_keys=ON');
const migrations = readdirSync(join(repo, 'workers', 'migrations'))
  .filter((f) => f.endsWith('.sql')).sort();
for (const file of migrations) {
  db.exec(readFileSync(join(repo, 'workers', 'migrations', file), 'utf8'));
}
const ins = (sql, ...v) => db.prepare(sql).run(...v);
ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,2,?,?)", now, now);
ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
  'cat-eg-cars', 'EG', 'cars', 'سيارات', now, now);
ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
  'cat-sa-cars', 'SA', 'cars', 'سيارات', now, now);
ins('INSERT INTO locations (id,country_code,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
  'loc-eg-cairo', 'EG', 'city', 'cairo', 'القاهرة', now, now);
ins('INSERT INTO locations (id,country_code,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
  'loc-sa-riyadh', 'SA', 'city', 'riyadh', 'الرياض', now, now);
ins('INSERT INTO users (id,country_code,display_name,email,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
  'user-eg-1', 'EG', 'بائع حقيقي', 'seller@shaary.net', 'user', now, now);
ins('INSERT INTO users (id,country_code,display_name,email,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
  'user-sa-1', 'SA', 'بائع سعودي', 'sa-seller@shaary.net', 'user', now, now);
ins('INSERT INTO users (id,country_code,display_name,email,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
  'user-demo', 'EG', 'Demo Seller', 'demo@example.com', 'user', now, now);
ins('INSERT INTO users (id,country_code,display_name,email,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
  'user-admin-test', 'EG', 'Test Admin', 'test-admin@example.com', 'admin', now, now);
const listing = (id, cc, seller, cat, city, title, currency) => ins(
  'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,' +
  'slug,title,description,title_norm,desc_norm,price_minor,currency_code,' +
  'status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  id, cc, seller, cat, city, id, title, 'وصف', title, 'وصف',
  100000, currency, 'active', now, now);
listing('lst-eg-good', 'EG', 'user-eg-1', 'cat-eg-cars', 'loc-eg-cairo',
  'سيارة هيونداي النترا', 'EGP');
listing('lst-sa-good', 'SA', 'user-sa-1', 'cat-sa-cars', 'loc-sa-riyadh',
  'تويوتا كامري', 'SAR');
listing('lst-demo', 'EG', 'user-demo', 'cat-eg-cars', 'loc-eg-cairo',
  'Demo listing test', 'EGP');
listing('lst-bad-currency', 'EG', 'user-eg-1', 'cat-eg-cars', 'loc-eg-cairo',
  'عربية بسعر غلط', 'SAR');
// Legacy pollution predates the composite FK (category/city must share
// the listing country): plant it the way a pre-FK import would have.
db.exec('PRAGMA foreign_keys=OFF');
listing('lst-cross-city', 'EG', 'user-eg-1', 'cat-eg-cars', 'loc-sa-riyadh',
  'عربية مدينة غلط', 'EGP');
db.exec('PRAGMA foreign_keys=ON');
db.close();

// ---- media mirror (R2 stand-in)
const mediaDir = join(workdir, 'media');
mkdirSync(join(mediaDir, 'eg', 'lst-eg-good'), { recursive: true });
mkdirSync(join(mediaDir, 'sa', 'lst-sa-good'), { recursive: true });
writeFileSync(join(mediaDir, 'eg', 'lst-eg-good', '1.jpg'),
  Buffer.alloc(4096, 7));
writeFileSync(join(mediaDir, 'eg', 'lst-eg-good', '2.jpg'),
  Buffer.alloc(2048, 9));
writeFileSync(join(mediaDir, 'sa', 'lst-sa-good', '1.jpg'),
  Buffer.alloc(8192, 3));

// ---- 1+2 backup / restore / verify
const backupDir = join(workdir, 'backup');
const backup = JSON.parse(run('backup-restore.mjs',
  ['backup', '--db', srcPath, '--out', backupDir]));
const restoredPath = join(workdir, 'restored.sqlite');
if (existsSync(restoredPath)) rmSync(restoredPath);
const restore = JSON.parse(run('backup-restore.mjs', [
  'restore', '--dump', join(backupDir, 'dump.sql'),
  '--manifest', join(backupDir, 'manifest.json'), '--db', restoredPath,
]));
assert(restore.diffs.length === 0, 'restore diff empty');
assert(restore.integrity_check === 'ok', 'integrity ok');
assert(restore.foreign_key_violations === 1, 'planted FK violation preserved');
const verify = JSON.parse(run('backup-restore.mjs', [
  'verify', '--db', restoredPath,
  '--manifest', join(backupDir, 'manifest.json'),
]));
assert(verify.diffs.length === 0, 'verify diff empty');

// FTS + trigger proof on the restored copy
const rdb = new DatabaseSync(restoredPath);
const ftsHits = rdb.prepare(
  "SELECT listing_id FROM listings_fts WHERE listings_fts MATCH 'هيونداي'"
).all().map((r) => r.listing_id);
assert(ftsHits.includes('lst-eg-good'), 'FTS MATCH finds seeded listing');
const ftsBefore = rdb.prepare('SELECT COUNT(*) n FROM listings_fts').get().n;
rdb.prepare(
  'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,' +
  'slug,title,title_norm,currency_code,status,created_at,updated_at) ' +
  "VALUES ('lst-post-restore','EG','user-eg-1','cat-eg-cars'," +
  "'loc-eg-cairo','lst-post-restore','كيا سيراتو','كيا سيراتو','EGP'," +
  "'active',?,?)").run(now, now);
const ftsAfter = rdb.prepare('SELECT COUNT(*) n FROM listings_fts').get().n;
assert(ftsAfter === ftsBefore + 1, 'FTS insert trigger fires after restore');
rdb.close();

// ---- 3 tampered dump refused
const tampered = join(workdir, 'tampered.sql');
writeFileSync(tampered,
  readFileSync(join(backupDir, 'dump.sql'), 'utf8') + '\n-- tamper\n');
let tamperRefused = false;
try {
  run('backup-restore.mjs', [
    'restore', '--dump', tampered,
    '--manifest', join(backupDir, 'manifest.json'),
    '--db', join(workdir, 'tampered.sqlite'),
  ]);
} catch { tamperRefused = true; }
assert(tamperRefused, 'tampered dump refused');

// ---- 4 data quality + quarantine on a copy
const dqPath = join(workdir, 'dq.sqlite');
cpSync(srcPath, dqPath);
const dq = JSON.parse(run('data-quality.mjs', [
  '--db', dqPath, '--apply', '--now-ms', String(now),
]));
assert(dq.before.counts.demo_users === 2, 'demo users found');
assert(dq.before.counts.demo_listings === 1, 'demo listing found');
assert(dq.before.counts.listings_bad_currency === 1, 'bad currency found');
assert(dq.before.counts.listings_city_country_mismatch === 1,
  'cross-country city found');
assert(dq.quarantined.listings === 3, '3 listings quarantined');
assert(dq.quarantined.users === 1, 'demo user quarantined');
assert(dq.quarantined.skipped_staff === 1, 'staff never quarantined');
assert(dq.after.totals.listings === 2, 'only clean listings remain');
assert(dq.after.totals.users === 3, 'clean users + staff remain');

// ---- 5 R2 manifest / erasure diff / byte restore
const r2Manifest = join(workdir, 'r2-manifest.json');
const r2 = JSON.parse(run('r2_manifest.py',
  ['manifest', '--dir', mediaDir, '--out', r2Manifest], { python: true }));
assert(r2.total_objects === 3, 'r2 manifest objects');
const erasedKey = join(mediaDir, 'eg', 'lst-eg-good', '1.jpg');
const erasedBytes = readFileSync(erasedKey);
rmSync(erasedKey);
let erasureDiff;
try {
  run('r2_manifest.py',
    ['verify', '--dir', mediaDir, '--manifest', r2Manifest],
    { python: true });
  throw new Error('verify should have failed after erasure');
} catch (err) {
  erasureDiff = JSON.parse(err.stdout.toString());
}
assert(erasureDiff.missing.length === 1 &&
  erasureDiff.missing[0] === 'eg/lst-eg-good/1.jpg',
  'erasure diff names exactly the deleted key');
writeFileSync(erasedKey, erasedBytes);
const r2Verify = JSON.parse(run('r2_manifest.py',
  ['verify', '--dir', mediaDir, '--manifest', r2Manifest], { python: true }));
assert(r2Verify.ok === true, 'r2 verify ok after byte restore');

console.log(JSON.stringify({
  workdir,
  migrations_applied: migrations.length,
  backup,
  restore,
  fts_hits: ftsHits,
  fts_rows_before_trigger_test: ftsBefore,
  tamper_refused: tamperRefused,
  data_quality_counts: dq.before.counts,
  quarantined: dq.quarantined,
  after_totals: dq.after.totals,
  r2,
  erasure_missing: erasureDiff.missing,
  r2_verify_ok: r2Verify.ok,
}, null, 2));
