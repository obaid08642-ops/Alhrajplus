#!/usr/bin/env node
// S25 data-quality scan + quarantine (U-067).
//
// Scans a LOCAL SQLite copy (plain file path only; no connection
// string handling exists here, so it cannot be pointed at a live
// database by accident) for the pollution classes the register names:
// demo/test accounts and listings, country pollution (unsupported
// country, city/category of another country), currency pollution
// (not the country's currency), and FK orphans grouped by table.
//
// Default is report-only JSON. `--apply` moves flagged listings, then
// demo/bad-country users left with no listings, into `s25_quarantine`
// (created by this tool; payload preserved as JSON; original deleted
// in the same transaction) -- nothing is silently destroyed and every
// decision is auditable/reversible by hand. Staff accounts are
// reported but never auto-quarantined. Run on a backup copy first;
// the production run is an owner-window operation (runbook).
//
// Node (node:sqlite) for the same reason as backup-restore.mjs:
// system SQLite 3.45 cannot parse the migration-0060 FTS trigger.
import { existsSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export const COUNTRY_CURRENCY = {
  SA: 'SAR', AE: 'AED', KW: 'KWD', QA: 'QAR',
  BH: 'BHD', OM: 'OMR', EG: 'EGP',
};
const DEMO_MARKERS = ['demo', 'test', 'example', 'sample', 'seed',
  'تجريبي', 'اختبار'];
const demoSql = (column) => '(' + DEMO_MARKERS.map(
  (m) => `lower(COALESCE(${column},'')) LIKE '%${m}%'`).join(' OR ') + ')';

export function scan(db) {
  const findings = {};
  const counts = {};
  const collect = (key, sql) => {
    findings[key] = db.prepare(sql).all().map((r) => r.id);
    counts[key] = findings[key].length;
  };
  collect('demo_users',
    `SELECT id FROM users WHERE ${demoSql('email')} OR ` +
    `${demoSql('display_name')} ORDER BY id`);
  collect('demo_listings',
    `SELECT id FROM listings WHERE ${demoSql('title')} OR ` +
    `${demoSql('slug')} ORDER BY id`);
  const supported = Object.keys(COUNTRY_CURRENCY)
    .map((c) => `'${c}'`).join(',');
  collect('users_bad_country',
    `SELECT id FROM users WHERE country_code NOT IN (${supported}) ORDER BY id`);
  collect('listings_bad_country',
    `SELECT id FROM listings WHERE country_code NOT IN (${supported}) ORDER BY id`);
  const currencyCase = Object.entries(COUNTRY_CURRENCY)
    .map(([c, cur]) => `WHEN '${c}' THEN '${cur}'`).join(' ');
  collect('listings_bad_currency',
    `SELECT id FROM listings WHERE country_code IN (${supported}) ` +
    `AND currency_code <> CASE country_code ${currencyCase} END ORDER BY id`);
  collect('listings_city_country_mismatch',
    'SELECT l.id FROM listings l JOIN locations lo ON lo.id = l.city_id ' +
    'WHERE lo.country_code <> l.country_code ORDER BY l.id');
  collect('listings_category_country_mismatch',
    'SELECT l.id FROM listings l JOIN categories c ON c.id = l.category_id ' +
    'WHERE c.country_code <> l.country_code ORDER BY l.id');
  const fkByTable = {};
  for (const row of db.prepare('PRAGMA foreign_key_check').all()) {
    fkByTable[row.table] = (fkByTable[row.table] || 0) + 1;
  }
  findings.foreign_key_violations_by_table = fkByTable;
  counts.foreign_key_violations =
    Object.values(fkByTable).reduce((a, b) => a + b, 0);
  const one = (sql) => db.prepare(sql).get().n;
  return {
    findings,
    counts,
    totals: {
      users: one('SELECT COUNT(*) n FROM users'),
      listings: one('SELECT COUNT(*) n FROM listings'),
      listings_active:
        one("SELECT COUNT(*) n FROM listings WHERE status='active'"),
    },
  };
}

const QUARANTINE_DDL = `CREATE TABLE IF NOT EXISTS s25_quarantine (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_table TEXT NOT NULL,
  source_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  quarantined_at INTEGER NOT NULL,
  UNIQUE (source_table, source_id)
)`;

export function applyQuarantine(db, report, nowMs) {
  db.exec(QUARANTINE_DDL);
  const moved = {
    listings: 0, users: 0, skipped_staff: 0,
    skipped_users_with_listings: 0,
  };
  const listingReasons = new Map();
  for (const key of ['demo_listings', 'listings_bad_country',
    'listings_bad_currency', 'listings_city_country_mismatch',
    'listings_category_country_mismatch']) {
    for (const id of report.findings[key]) {
      if (!listingReasons.has(id)) listingReasons.set(id, key);
    }
  }
  const insert = db.prepare(
    'INSERT OR IGNORE INTO s25_quarantine ' +
    '(source_table, source_id, reason, payload_json, quarantined_at) ' +
    'VALUES (?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  try {
    for (const [id, reason] of [...listingReasons].sort()) {
      const row = db.prepare('SELECT * FROM listings WHERE id=?').get(id);
      if (!row) continue;
      insert.run('listings', id, reason, JSON.stringify(row), nowMs);
      db.prepare('DELETE FROM listings WHERE id=?').run(id);
      moved.listings += 1;
    }
    const userReasons = new Map();
    for (const key of ['demo_users', 'users_bad_country']) {
      for (const id of report.findings[key]) {
        if (!userReasons.has(id)) userReasons.set(id, key);
      }
    }
    for (const [id, reason] of [...userReasons].sort()) {
      const row = db.prepare('SELECT * FROM users WHERE id=?').get(id);
      if (!row) continue;
      if (row.role === 'admin' || row.role === 'moderator') {
        moved.skipped_staff += 1;
        continue;
      }
      const remaining = db.prepare(
        'SELECT COUNT(*) n FROM listings WHERE seller_id=?').get(id).n;
      if (remaining) {
        moved.skipped_users_with_listings += 1;
        continue;
      }
      insert.run('users', id, reason, JSON.stringify(row), nowMs);
      db.prepare('DELETE FROM users WHERE id=?').run(id);
      moved.users += 1;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return moved;
}

function main() {
  const argv = process.argv.slice(2);
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--apply') args.apply = true;
    else if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[++i];
  }
  if (!args.db || !existsSync(args.db)) {
    console.error(`data-quality: not a file: ${args.db}`);
    process.exit(2);
  }
  const db = new DatabaseSync(args.db);
  let result;
  try {
    const before = scan(db);
    result = { before };
    if (args.apply) {
      result.quarantined = applyQuarantine(
        db, before, Number(args['now-ms'] || 0));
      result.after = scan(db);
    }
  } finally { db.close(); }
  const text = JSON.stringify(result, null, 2);
  if (args.report) writeFileSync(args.report, text + '\n');
  console.log(text);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
