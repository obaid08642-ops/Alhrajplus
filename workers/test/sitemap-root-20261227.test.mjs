// Root sitemap (2026-12-27): bare /sitemap.xml must index every
// country sitemap, not silently serve the default country (EG) only.
// Explicit /{cc}/sitemap.xml and ?country= stay single-country.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase7Route } from '../src/phase7-seo.ts';
import { SUPPORTED_COUNTRIES } from '../src/logic.mjs';

function d1Shim(db) {
  return { prepare(sql) { const stmt = db.prepare(sql);
    const wrap = (v) => ({ bind: (...m) => wrap([...v, ...m]),
      async all() { return { results: stmt.all(...v.map((x) => x ?? null)).map((r) => ({ ...r })) }; },
      async first() { const r = stmt.get(...v.map((x) => x ?? null)); return r ? { ...r } : null; },
      async run() { const i = stmt.run(...v.map((x) => x ?? null)); return { meta: { changes: Number(i.changes) } }; } });
    return wrap([]); },
    async batch(s) { const o = []; for (const x of s) o.push(await x.run()); return o; } };
}
function makeEnv() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url)).filter((x) => x.endsWith('.sql')).sort())
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  return { DB: d1Shim(db), PUBLIC_SITE_URL: 'https://example.test', DEFAULT_COUNTRY: 'EG' };
}
const call = (env, path) => {
  const req = new Request(`https://example.test${path}`);
  return handlePhase7Route(req, env, new URL(req.url));
};

test('bare /sitemap.xml indexes all country sitemaps', async () => {
  const env = makeEnv();
  const body = await (await call(env, '/sitemap.xml')).text();
  for (const cc of SUPPORTED_COUNTRIES)
    assert.ok(body.includes(`https://example.test/${cc.toLowerCase()}/sitemap.xml`), cc);
  assert.ok(!body.includes('/sitemaps/static.xml'));
});

test('explicit country sitemaps stay single-country', async () => {
  const env = makeEnv();
  const sa = await (await call(env, '/sa/sitemap.xml')).text();
  assert.ok(sa.includes('/sa/sitemaps/static.xml'));
  assert.ok(!sa.includes('/eg/'));
  const q = await (await call(env, '/sitemap.xml?country=SA')).text();
  assert.ok(q.includes('/sa/sitemaps/static.xml'));
  assert.ok(!q.includes('/eg/sitemap.xml'));
});
