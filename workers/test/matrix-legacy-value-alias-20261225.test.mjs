// Matrix 2026-12-25 watch-2012: full legacy value-alias table
// (generated legacy-value-aliases.mjs, 214 fields / 1565 values
// incl. manual 678/127) + OPTION_LABELS keys (621) wired into
// saved-search matching and save-time select/multi acceptance.
// Real SQLite + every real migration (0036-0040 staged in the
// overlay) + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import {
  customFieldMatchValues, isOptionLabelKey,
  legacyValueAliasTarget, savedSearchMatches,
} from '../src/listings.mjs';
import {
  LEGACY_ALIAS_FIELD_COUNT, LEGACY_ALIAS_VALUE_COUNT,
  LEGACY_VALUE_ALIASES, OPTION_LABEL_KEY_COUNT, OPTION_LABEL_KEYS,
} from '../src/legacy-value-aliases.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-legacy-alias-2012';
const DAY = 86_400_000;
let currentDb = null;

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) };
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

const CARS_SCHEMA = JSON.stringify({ fields: [
  { key: 'brand', type: 'catalog', filterable: true },
  { key: 'year', type: 'number', filterable: true },
  { key: 'transmission', type: 'select', filterable: true,
    options: [
      { key: 'automatic', label_ar: 'أوتوماتيك', label_en: 'Automatic' },
      { key: 'manual', label_ar: 'عادي', label_en: 'Manual' },
    ] },
  { key: 'condition', type: 'select', filterable: true,
    options: [
      { key: 'new', label_ar: 'جديد', label_en: 'New' },
    ] },
  { key: 'drive_type', type: 'multi', filterable: true,
    options: [
      { key: 'fwd', label_ar: 'دفع أمامي', label_en: 'FWD' },
    ] },
  { key: 'negotiable', type: 'boolean', filterable: true },
  { key: 'event_date', type: 'date', filterable: true },
  { key: 'internal_note', type: 'text', filterable: false },
] });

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
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,attrs_schema_json,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?,?)',
    'eg-cat-cars', 'EG', 'cars', 'سيارات', CARS_SCHEMA, now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,attrs_schema_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'eg-cat-spare_parts', 'EG', 'eg-cat-cars', 'spare_parts', 'قطع غيار', CARS_SCHEMA, now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
    'eg-cat-furniture', 'EG', 'furniture', 'أثاث', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region-eg', 'region-eg', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-cairo', 'EG', 'region-eg', 'cairo', 'القاهرة', now, now);
  let seq = 0;
  for (const [id, role, ageDays] of [
    ['admin-eg', 'admin', 90], ['u-new', 'user', 1],
    ['u-old', 'user', 90], ['u-old2', 'user', 90],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, 'EG', id, `+2011000000${seq++}`, role,
      now - ageDays * DAY, now);
  }
  return db;
}

function env(db) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
}

async function token(sub, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + DAY);
  return tok;
}

async function call(db, path, { method = 'GET', tok = null, body = null } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-country-code': 'EG',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handleRequest(req, env(db));
  return { status: res.status, json: await res.json().catch(() => null) };
}


test('generated table: counts + auto/manual/boolean rows', () => {
  assert.equal(LEGACY_ALIAS_FIELD_COUNT, 214);
  assert.equal(LEGACY_ALIAS_VALUE_COUNT, 1565);
  assert.equal(OPTION_LABEL_KEY_COUNT, 621);
  assert.equal(Object.keys(LEGACY_VALUE_ALIASES).length, 214);
  assert.equal(
    Object.values(LEGACY_VALUE_ALIASES)
      .reduce((n, t) => n + Object.keys(t).length, 0), 1565);
  assert.equal(OPTION_LABEL_KEYS.length, 621);
  // Auto-built option label, manual variant, car-make name,
  // boolean row -- all from backend/taxonomy.py.
  assert.equal(legacyValueAliasTarget('transmission', 'أوتوماتيك'),
    'automatic');
  assert.equal(legacyValueAliasTarget('transmission', 'عادي (يدوي)'),
    'manual');
  assert.equal(legacyValueAliasTarget('condition', 'جديدة'), 'new');
  assert.equal(legacyValueAliasTarget('brand', 'تويوتا'), 'Toyota');
  assert.equal(legacyValueAliasTarget('negotiable', 'نعم'), true);
  assert.equal(legacyValueAliasTarget('negotiable', 'لا'), false);
  assert.equal(legacyValueAliasTarget('transmission', 'cvt'), null);
  assert.equal(legacyValueAliasTarget('transmission', 42), null);
  assert.equal(isOptionLabelKey('used'), true);
  assert.equal(isOptionLabelKey('cvt'), false);
  // custom_field_match_values expansion both directions.
  const stable = customFieldMatchValues('transmission', 'automatic');
  assert.ok(stable.includes('automatic'));
  assert.ok(stable.includes('أوتوماتيك'));
  const legacy = customFieldMatchValues('condition', 'جديدة');
  assert.ok(legacy.includes('جديدة'));
  assert.ok(legacy.includes('new'));
  assert.ok(legacy.includes('جديد')); // sibling legacy of new
});

test('matching: stable key <-> legacy Arabic stored value', () => {
  const match = (custom, attrs) =>
    savedSearchMatches({ custom_fields: custom }, { attrs });
  // Stable-key filter, listing stored under Arabic option label.
  assert.equal(match({ transmission: 'automatic' },
    { transmission: 'أوتوماتيك' }), true);
  assert.equal(match({ transmission: 'automatic' },
    { transmission: 'عادي' }), false);
  // Manual variant wanted, stable key stored (and sibling).
  assert.equal(match({ condition: 'جديدة' },
    { condition: 'new' }), true);
  assert.equal(match({ condition: 'new' },
    { condition: 'جديد بالكرتون' }), false); // new_sealed, not new
  assert.equal(match({ condition: 'new_sealed' },
    { condition: 'جديد بالكرتون' }), true);
  // Car-make Arabic name under the legacy make key.
  assert.equal(match({ brand: 'Toyota' }, { make: 'تويوتا' }), true);
  assert.equal(match({ brand: 'Toyota' }, { make: 'هيونداي' }), false);
  // List any-of with an alias member; stored list member alias.
  assert.equal(match({ fuel_type: ['diesel', 'petrol'] },
    { fuel_type: 'بنزين' }), true);
  assert.equal(match({ drive_type: '4wd' },
    { drive_type: ['دفع أمامي', 'دبل'] }), true);
  assert.equal(match({ drive_type: 'awd' },
    { drive_type: ['دفع أمامي', 'دبل'] }), false);
});

test('save acceptance: manual alias + OPTION_LABELS law', async () => {
  const db = makeDb();
  const tok = await token('u-old');
  const save = (body) => call(db, '/api/search/save',
    { method: 'POST', tok, body });
  // Manual alias whose target is a seeded option.
  const manual = await save({
    q: 'بحث يدوي', category_id: 'eg-cat-cars',
    custom_fields: { transmission: 'عادي (يدوي)' },
  });
  assert.equal(manual.status, 201, JSON.stringify(manual.json));
  // Manual alias whose target (used) is outside the seeded
  // condition subset but is an OPTION_LABELS key.
  const targetLabel = await save({
    q: 'بحث مستعمل', category_id: 'eg-cat-cars',
    custom_fields: { condition: 'مستعملة' },
  });
  assert.equal(targetLabel.status, 201,
    JSON.stringify(targetLabel.json));
  // OPTION_LABELS-only value (backend builder accepts it even
  // outside this field's options).
  const labelOnly = await save({
    q: 'بحث تسمية', category_id: 'eg-cat-cars',
    custom_fields: { transmission: 'used' },
  });
  assert.equal(labelOnly.status, 201, JSON.stringify(labelOnly.json));
  // Multi: alias member accepted, unknown member rejected.
  const multi = await save({
    q: 'بحث دفع', category_id: 'eg-cat-cars',
    custom_fields: { drive_type: ['دفع أمامي'] },
  });
  assert.equal(multi.status, 201, JSON.stringify(multi.json));
  for (const [name, custom] of [
    ['unknown select value', { transmission: 'cvt' }],
    ['unknown Arabic value', { condition: 'قيمة مجهولة تماما' }],
    ['unknown multi member', { drive_type: ['fwd', 'cvt'] }],
    ['non-string select value', { transmission: 42 }],
  ]) {
    const bad = await save({
      q: `بحث ${name}`, category_id: 'eg-cat-cars',
      custom_fields: custom,
    });
    assert.equal(bad.status, 400, `${name}: ${JSON.stringify(bad.json)}`);
    assert.deepEqual(bad.json.errors, ['custom_fields_invalid'], name);
  }
});
