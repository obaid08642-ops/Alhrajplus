#!/usr/bin/env node
// S25 D1/SQLite backup + restore with a verifiable manifest (U-066).
//
// Why this exists: a plain D1 export fails on this database (FTS5
// virtual tables) and a table-scoped export silently omits triggers,
// named indexes and the FTS tables (proven in the 2026-12-29 staging
// drill, workers/docs/staging-backup-restore-2026-12-29.md). This tool
// produces one self-contained SQL dump carrying, in restore-safe
// order: regular tables (schema+data), FTS5 virtual tables
// (schema+rows; shadow tables are rebuilt by SQLite itself and never
// dumped row-by-row), named indexes, triggers, views -- plus a JSON
// manifest with per-table row counts and SHA-256 checksums over
// canonical row serialisation, object counts, the dump's own SHA-256
// and byte size, and integrity/FK verdicts. `restore` refuses a dump
// whose hash does not match its manifest, restores into a NEW file
// only, then re-derives the manifest and diffs it: any count,
// checksum or object difference fails loudly.
//
// Node (node:sqlite) on purpose: the system Python/SQLite 3.45 cannot
// even parse the migration-0060 FTS trigger ("parser stack overflow"
// / "malformed database schema"), while node:sqlite 3.53 and D1 can.
// A backup tool that cannot read the real schema is not a backup tool.
//
// Local use (drill / staging copy):
//   node backup-restore.mjs backup  --db copy.sqlite --out backups/x/
//   node backup-restore.mjs restore --dump backups/x/dump.sql \
//       --manifest backups/x/manifest.json --db restored.sqlite
//   node backup-restore.mjs verify  --db restored.sqlite \
//       --manifest backups/x/manifest.json
// Production D1 runs through the owner recipe in
// docs/runbooks/backup-restore-s25.md; nothing here connects anywhere
// or reads secrets.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const FTS_SHADOW_SUFFIXES = ['_data', '_idx', '_content', '_docsize', '_config'];
const qident = (name) => '"' + String(name).replaceAll('"', '""') + '"';
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

function sqlLiteral(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return String(value);
  if (value instanceof Uint8Array) {
    return "X'" + Buffer.from(value).toString('hex') + "'";
  }
  return "'" + String(value).replaceAll("'", "''") + "'";
}

export function inventory(db) {
  const rows = db.prepare(
    "SELECT type, name, tbl_name, sql FROM sqlite_master " +
    "WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
  const virtual = new Set(rows
    .filter((r) => r.type === 'table' && r.sql &&
      r.sql.toUpperCase().startsWith('CREATE VIRTUAL TABLE'))
    .map((r) => r.name));
  const shadow = new Set(rows
    .filter((r) => r.type === 'table' && [...virtual].some(
      (v) => FTS_SHADOW_SUFFIXES.some((s) => r.name === v + s)))
    .map((r) => r.name));
  return {
    rows,
    virtual,
    shadow,
    tables: rows.filter((r) => r.type === 'table' &&
      !virtual.has(r.name) && !shadow.has(r.name)).map((r) => r.name),
    indexes: rows.filter((r) => r.type === 'index' && r.sql).map((r) => r.name),
    triggers: rows.filter((r) => r.type === 'trigger').map((r) => r.name),
    views: rows.filter((r) => r.type === 'view').map((r) => r.name),
    sqlByName: new Map(rows.filter((r) => r.sql).map((r) => [r.name, r.sql])),
  };
}

function tableColumns(db, table) {
  const cols = db.prepare(`PRAGMA table_info(${qident(table)})`).all()
    .map((r) => r.name);
  if (cols.length) return cols;
  const stmt = db.prepare(`SELECT * FROM ${qident(table)} LIMIT 0`);
  return stmt.columns().map((c) => c.name);
}

function tableChecksum(db, table) {
  const cols = tableColumns(db, table);
  const collist = cols.map(qident).join(', ');
  const hash = createHash('sha256');
  let count = 0;
  for (const row of db.prepare(
    `SELECT ${collist} FROM ${qident(table)} ORDER BY ${collist}`).iterate()) {
    const canonical = cols.map((c) => {
      const v = row[c];
      if (v instanceof Uint8Array) return Buffer.from(v).toString('hex');
      if (typeof v === 'bigint') return v.toString();
      return v;
    });
    hash.update(JSON.stringify(canonical));
    hash.update('\n');
    count += 1;
  }
  return { rows: count, sha256: hash.digest('hex') };
}

export function buildManifest(db) {
  const inv = inventory(db);
  const dataVirtual = [...inv.virtual].filter(
    (name) => !(inv.sqlByName.get(name) || '').includes('fts5vocab'));
  const tables = {};
  for (const name of [...inv.tables, ...dataVirtual].sort()) {
    tables[name] = tableChecksum(db, name);
  }
  return {
    format: 1,
    tables,
    objects: {
      tables: inv.tables.length,
      virtual_tables: [...inv.virtual].sort(),
      indexes: inv.indexes.length,
      triggers: inv.triggers.length,
      views: inv.views.length,
    },
    integrity_check: db.prepare('PRAGMA integrity_check').get().integrity_check,
    foreign_key_violations:
      db.prepare('PRAGMA foreign_key_check').all().length,
    total_rows: Object.values(tables).reduce((sum, t) => sum + t.rows, 0),
  };
}

export function dumpSql(db) {
  const inv = inventory(db);
  const out = [
    '-- Shaary S25 backup dump (schema+data+FTS+indexes+triggers+views)',
    'PRAGMA foreign_keys=OFF;',
    'BEGIN TRANSACTION;',
  ];
  const pushData = (name) => {
    const cols = tableColumns(db, name);
    const collist = cols.map(qident).join(', ');
    for (const row of db.prepare(
      `SELECT ${collist} FROM ${qident(name)}`).iterate()) {
      const values = cols.map((c) => sqlLiteral(row[c])).join(', ');
      out.push(`INSERT INTO ${qident(name)} (${collist}) VALUES (${values});`);
    }
  };
  for (const name of inv.tables) out.push(inv.sqlByName.get(name).replace(/;$/, '') + ';');
  for (const name of inv.tables) pushData(name);
  const virtualSorted = [...inv.virtual].sort((a, b) => {
    const av = (inv.sqlByName.get(a) || '').includes('fts5vocab') ? 1 : 0;
    const bv = (inv.sqlByName.get(b) || '').includes('fts5vocab') ? 1 : 0;
    return av - bv || a.localeCompare(b);
  });
  for (const name of virtualSorted) {
    out.push(inv.sqlByName.get(name).replace(/;$/, '') + ';');
    if (!(inv.sqlByName.get(name) || '').includes('fts5vocab')) pushData(name);
  }
  for (const name of inv.indexes) out.push(inv.sqlByName.get(name).replace(/;$/, '') + ';');
  for (const name of inv.triggers) out.push(inv.sqlByName.get(name).replace(/;$/, '') + ';');
  for (const name of inv.views) out.push(inv.sqlByName.get(name).replace(/;$/, '') + ';');
  out.push('COMMIT;', 'PRAGMA foreign_keys=ON;');
  return out.join('\n') + '\n';
}

export function diffManifests(expected, actual) {
  const diffs = [];
  const names = new Set([
    ...Object.keys(expected.tables || {}),
    ...Object.keys(actual.tables || {}),
  ]);
  for (const name of [...names].sort()) {
    const exp = expected.tables?.[name];
    const act = actual.tables?.[name];
    if (!act) diffs.push(`table missing after restore: ${name}`);
    else if (!exp) diffs.push(`unexpected table after restore: ${name}`);
    else if (exp.rows !== act.rows || exp.sha256 !== act.sha256) {
      diffs.push(`table ${name}: expected ${JSON.stringify(exp)} ` +
        `got ${JSON.stringify(act)}`);
    }
  }
  for (const key of ['tables', 'indexes', 'triggers', 'views']) {
    if (expected.objects?.[key] !== actual.objects?.[key]) {
      diffs.push(`objects.${key}: expected ${expected.objects?.[key]} ` +
        `got ${actual.objects?.[key]}`);
    }
  }
  if (JSON.stringify(expected.objects?.virtual_tables) !==
      JSON.stringify(actual.objects?.virtual_tables)) {
    diffs.push('virtual_tables differ');
  }
  if (actual.integrity_check !== 'ok') {
    diffs.push(`integrity_check: ${actual.integrity_check}`);
  }
  if (actual.foreign_key_violations !== expected.foreign_key_violations) {
    diffs.push(`foreign_key_violations: expected ` +
      `${expected.foreign_key_violations} got ${actual.foreign_key_violations}`);
  }
  return diffs;
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[++i];
    else args._.push(argv[i]);
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (cmd === 'backup') {
    if (!existsSync(args.db)) {
      console.error(`backup: source not found: ${args.db}`);
      process.exit(2);
    }
    mkdirSync(args.out, { recursive: true });
    const db = new DatabaseSync(args.db, { readOnly: true });
    let manifest; let dump;
    try {
      manifest = buildManifest(db);
      dump = dumpSql(db);
    } finally { db.close(); }
    writeFileSync(join(args.out, 'dump.sql'), dump);
    manifest.dump = {
      file: 'dump.sql',
      bytes: Buffer.byteLength(dump),
      sha256: sha256(dump),
    };
    writeFileSync(join(args.out, 'manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n');
    console.log(JSON.stringify({
      tables: manifest.objects.tables,
      virtual_tables: manifest.objects.virtual_tables,
      indexes: manifest.objects.indexes,
      triggers: manifest.objects.triggers,
      views: manifest.objects.views,
      total_rows: manifest.total_rows,
      integrity_check: manifest.integrity_check,
      foreign_key_violations: manifest.foreign_key_violations,
      dump_bytes: manifest.dump.bytes,
      dump_sha256: manifest.dump.sha256,
    }));
    process.exit(manifest.integrity_check === 'ok' ? 0 : 1);
  }
  if (cmd === 'restore') {
    if (existsSync(args.db)) {
      console.error(`restore: target exists, refusing to overwrite: ${args.db}`);
      process.exit(2);
    }
    const manifest = JSON.parse(readFileSync(args.manifest, 'utf8'));
    const dump = readFileSync(args.dump);
    if (manifest.dump?.sha256 !== sha256(dump)) {
      console.error('restore: dump sha256 does not match manifest, refusing');
      process.exit(1);
    }
    const db = new DatabaseSync(args.db);
    let restored;
    try {
      db.exec(dump.toString('utf8'));
      restored = buildManifest(db);
    } finally { db.close(); }
    const diffs = diffManifests(manifest, restored);
    console.log(JSON.stringify({
      restored_tables: restored.objects.tables,
      restored_total_rows: restored.total_rows,
      integrity_check: restored.integrity_check,
      foreign_key_violations: restored.foreign_key_violations,
      diffs,
    }));
    process.exit(diffs.length ? 1 : 0);
  }
  if (cmd === 'verify') {
    const manifest = JSON.parse(readFileSync(args.manifest, 'utf8'));
    const db = new DatabaseSync(args.db, { readOnly: true });
    let actual;
    try { actual = buildManifest(db); } finally { db.close(); }
    const diffs = diffManifests(manifest, actual);
    console.log(JSON.stringify({ diffs, total_rows: actual.total_rows }));
    process.exit(diffs.length ? 1 : 0);
  }
  console.error('usage: backup-restore.mjs backup|restore|verify ...');
  process.exit(2);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
