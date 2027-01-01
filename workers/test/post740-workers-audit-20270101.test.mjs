// Post-#740 Workers audit (2027-01-01): demo guard fail-closed
// alignment, guest-write/OTP abuse caps, taxonomy parent law
// (posting = search = filters), atomic guest contact cap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { isDemoListing, anyDemoListing } from '../src/demo-guard.ts';
import { abuseRateLimitFor } from '../src/rate-limit.ts';
import { validateCategoryAttrs } from '../src/listings-routes.ts';
import { handlePhase5TrustRoute } from '../src/phase5-trust.ts';

test('demo guard: named listing fails closed, no listing is not demo', async () => {
  const row = (v) => ({
    prepare: () => ({ bind: () => ({ first: async () => v }) }),
  });
  assert.equal(await isDemoListing(row({ is_demo: 1 }), 'EG', 'l-1'), true);
  assert.equal(await isDemoListing(row({ is_demo: 0 }), 'EG', 'l-1'), false);
  // Garbage flag / broken wiring must not read as "not demo".
  assert.equal(await isDemoListing(row({ is_demo: 2 }), 'EG', 'l-1'), true);
  assert.equal(await isDemoListing(row({ is_demo: null }), 'EG', 'l-1'), true);
  assert.equal(await isDemoListing(row('garbage'), 'EG', 'l-1'), true);
  assert.equal(await isDemoListing(null, 'EG', 'l-1'), true);
  assert.equal(await isDemoListing(row({ is_demo: 0 }), '', 'l-1'), true);
  // No listing context (call between participants) and a missing
  // row (caller's 404 job) are not samples.
  assert.equal(await isDemoListing(null, 'EG', null), false);
  assert.equal(await isDemoListing(row(null), 'EG', 'l-1'), false);
  assert.equal(await anyDemoListing(null, 'EG', ['l-1']), true);
});

test('abuse caps cover guest writes and OTP surfaces, slash-safe', () => {
  assert.equal(abuseRateLimitFor('POST', '/api/contact')?.scope, 'guest-write');
  assert.equal(abuseRateLimitFor('POST', '/api/waitlist/')?.scope, 'guest-write');
  assert.equal(abuseRateLimitFor('POST', '/api/auth/otp/request')?.scope, 'auth-otp');
  assert.equal(abuseRateLimitFor('POST', '//api/auth/otp/verify')?.scope, 'auth-otp');
  assert.equal(abuseRateLimitFor('POST', '/api/auth/telegram/start')?.scope, 'auth-otp');
  assert.equal(abuseRateLimitFor('GET', '/api/contact'), null);
});

function taxonomyDb() {
  const schema = JSON.stringify({ fields: [
    { key: 'brand', type: 'catalog', catalog: 'cars', required: true },
    { key: 'model', type: 'catalog', catalog: 'cars', required: true },
  ] });
  const options = [
    { country_code: '*', set_key: 'cars.brand', subcategory_key: '',
      parent_value: '', value_key: 'Toyota', label_ar: 'تويوتا',
      label_en: 'Toyota', is_active: 1 },
    { country_code: '*', set_key: 'cars.brand', subcategory_key: '',
      parent_value: '', value_key: 'Honda', label_ar: 'هوندا',
      label_en: 'Honda', is_active: 1 },
    { country_code: '*', set_key: 'cars.model', subcategory_key: '',
      parent_value: 'Toyota', value_key: 'Camry', label_ar: 'كامري',
      label_en: 'Camry', is_active: 1 },
    { country_code: '*', set_key: 'cars.model', subcategory_key: '',
      parent_value: 'Honda', value_key: 'Civic', label_ar: 'سيفيك',
      label_en: 'Civic', is_active: 1 },
  ];
  return {
    prepare(sql) {
      return {
        bind: (...values) => ({
          async first() {
            if (sql.includes('FROM categories') && values[0] === 'sub-1') {
              return { id: 'sub-1', parent_id: 'root-1',
                slug: 'cars_used', attrs_schema_json: schema };
            }
            if (sql.includes('FROM categories') && values[0] === 'root-1') {
              return { slug: 'cars', attrs_schema_json: schema };
            }
            return null;
          },
          async all() {
            if (!sql.includes('taxonomy_options')) return { results: [] };
            const wanted = new Set(values.slice(1).map(String));
            return { results: options.filter((o) =>
              [o.value_key, o.label_ar, o.label_en]
                .some((a) => wanted.has(a.toLowerCase()))) };
          },
        }),
      };
    },
  };
}

test('taxonomy: model under wrong brand is 422, right brand canonicalizes', async () => {
  const db = taxonomyDb();
  const bad = { brand: 'Toyota', model: 'Civic' };
  const badRes = await validateCategoryAttrs(db, 'EG', 'sub-1', bad);
  assert.equal(badRes?.status, 422);
  const badBody = await badRes.json();
  assert.deepEqual(badBody.errors, ['attrs.model_parent_mismatch']);

  const good = { brand: 'تويوتا', model: 'كامري', year: 2022,
    transmission: 'automatic', fuel_type: 'petrol', condition: 'used' };
  const goodRes = await validateCategoryAttrs(db, 'EG', 'sub-1', good);
  assert.equal(goodRes, null);
  assert.equal(good.brand, 'Toyota');
  assert.equal(good.model, 'Camry');

  // pruneOnly copy of a legacy mismatch: not held hostage, and the
  // model is NOT canonicalized into the wrong parent's vocabulary.
  const legacy = { brand: 'Toyota', model: 'سيفيك', year: 2022,
    transmission: 'automatic', fuel_type: 'petrol', condition: 'used' };
  const copyRes = await validateCategoryAttrs(
    db, 'EG', 'sub-1', legacy, { pruneOnly: true });
  assert.equal(copyRes, null);
  assert.equal(legacy.model, 'سيفيك');
});

function d1Shim(db) {
  const wrapStmt = (sql) => {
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
  };
  return { prepare: wrapStmt,
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    } };
}

test('guest contact: hourly cap is atomic in the INSERT', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE contact_messages (
    id TEXT PRIMARY KEY, country_code TEXT, user_id TEXT, name TEXT,
    email TEXT, email_hash TEXT, subject TEXT, category TEXT,
    message TEXT, status TEXT, ip_hash TEXT,
    created_at INTEGER, updated_at INTEGER)`);
  const env = { DB: d1Shim(db), DEFAULT_COUNTRY: 'EG' };
  const call = (email) => handlePhase5TrustRoute(new Request(
    'https://api.invalid/api/contact', {
      method: 'POST',
      headers: { 'content-type': 'application/json',
        'cf-connecting-ip': '203.0.113.7' },
      body: JSON.stringify({ name: 'x', email, message: 'hi',
        country_code: 'EG' }),
    }), env, new URL('https://api.invalid/api/contact'));
  // Ten concurrent guest posts from one IP: exactly the 5/hour
  // durable cap may land, the rest are 429 -- no race past it.
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) => call(`u${i}@b.co`)));
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 200, 200, 200, 200,
    429, 429, 429, 429, 429]);
  const n = db.prepare('SELECT COUNT(*) AS n FROM contact_messages').get();
  assert.equal(Number(n.n), 5);
});

test('D1 bind budget: demo chunks and taxonomy values stay <=100', async () => {
  // anyDemoListing: country + chunk must fit D1's 100 binds.
  const demoBinds = [];
  const demoDb = { prepare: () => ({ bind: (...v) => {
    demoBinds.push(v.length);
    return { all: async () => ({ results: [] }) };
  } }) };
  const ids = Array.from({ length: 200 }, (_, i) => `l-${i}`);
  assert.equal(await anyDemoListing(demoDb, 'EG', ids), false);
  assert.ok(demoBinds.length >= 3, 'chunked, not truncated');
  assert.ok(Math.max(...demoBinds) <= 100,
    `demo binds ${demoBinds} exceed D1 ceiling`);
  // Taxonomy: a multi-value field with >32 values binds each value
  // 3x; chunking must keep every statement <=100 binds.
  const base = taxonomyDb();
  const taxBinds = [];
  const db = { prepare(sql) {
    const inner = base.prepare(sql);
    return { bind: (...v) => {
      if (sql.includes('taxonomy_options')) taxBinds.push(v.length);
      return inner.bind(...v);
    } };
  } };
  const attrs = { brand: 'Toyota',
    model: ['Camry', ...Array.from({ length: 39 }, (_, i) => `Trim${i}`)] };
  await validateCategoryAttrs(db, 'EG', 'sub-1', attrs);
  assert.ok(taxBinds.length >= 2, 'taxonomy query chunked');
  assert.ok(Math.max(...taxBinds) <= 100,
    `taxonomy binds ${taxBinds} exceed D1 ceiling`);
});
