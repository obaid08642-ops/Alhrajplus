// Privacy/policies slice (2027-01-01): every legal/static button on
// mobile must open the COMPLETE policy. The Worker DB only ever held
// the refunds row, so terms/privacy/safety/about/contact 404'd and
// mobile rendered a one-line summary. The full ar+en text now ships
// in code (generated from the web pages); a country DB row wins for
// Arabic only when at least as complete, never truncates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handlePhase7Route } from '../src/phase7-seo.ts';
import { STATIC_PAGES_CONTENT } from '../src/static-pages-content.ts';

function fakeDb(staticRow = null) {
  return {
    prepare(sql) {
      const stmt = {
        args: [],
        bind(...a) { stmt.args = a; return stmt; },
        async first() {
          return sql.includes('FROM seo_static_pages') ? staticRow : null;
        },
        async all() { return { results: [] }; },
        async run() { return { meta: { changes: 1 } }; },
      };
      return stmt;
    },
  };
}
const makeEnv = (db) => ({
  DB: db, DEFAULT_COUNTRY: 'EG',
  PUBLIC_SITE_URL: 'https://example.test',
});
async function call(env, path) {
  const url = new URL(`https://example.test${path}`);
  const req = new Request(url, { method: 'GET' });
  return handlePhase7Route(req, env, url);
}

const SLUGS = ['terms', 'privacy', 'refunds', 'safety', 'about', 'contact'];

test('all six static pages serve complete Arabic text per country', async () => {
  for (const cc of ['EG', 'SA', 'KW']) {
    for (const slug of SLUGS) {
      const res = await call(makeEnv(fakeDb()),
        `/api/static-pages/${slug}?country=${cc}`);
      assert.equal(res.status, 200, `${cc}/${slug}`);
      const body = await res.json();
      assert.equal(body.country_code, cc);
      assert.equal(body.lang, 'ar');
      assert.equal(body.body, STATIC_PAGES_CONTENT[slug].body);
      assert.ok(body.body.length > 100, `${slug} not a summary`);
    }
  }
  // The two policies are thousands of chars, with their real sections.
  const privacy = await (await call(makeEnv(fakeDb()),
    '/api/static-pages/privacy?country=EG')).json();
  assert.ok(privacy.body.length > 4000);
  assert.ok(privacy.body.includes('الاحتفاظ بالبيانات وحذف الحساب'));
  const terms = await (await call(makeEnv(fakeDb()),
    '/api/static-pages/terms?country=SA')).json();
  assert.ok(terms.body.length > 3000);
  assert.ok(terms.body.includes('دور المنصة وعدم الاحتفاظ بالأموال'));
});

test('lang=en serves the English rendering; other langs fall back to Arabic', async () => {
  const en = await (await call(makeEnv(fakeDb()),
    '/api/static-pages/privacy?country=EG&lang=en')).json();
  assert.equal(en.lang, 'en');
  assert.equal(en.title, 'Privacy Policy');
  assert.equal(en.body, STATIC_PAGES_CONTENT.privacy.body_en);
  const ur = await (await call(makeEnv(fakeDb()),
    '/api/static-pages/privacy?country=EG&lang=ur')).json();
  assert.equal(ur.lang, 'ar');
  assert.equal(ur.body, STATIC_PAGES_CONTENT.privacy.body);
});

test('short/stale/foreign DB row never truncates; longer country row wins', async () => {
  const short = { country_code: 'EG', slug: 'privacy',
    title: 'x', body: 'short', updated_at: 1 };
  const res = await call(makeEnv(fakeDb(short)),
    '/api/static-pages/privacy?country=EG');
  assert.equal((await res.json()).body,
    STATIC_PAGES_CONTENT.privacy.body);
  const foreign = { country_code: 'SA', slug: 'privacy',
    title: 'saudi', body: 'y'.repeat(9000), updated_at: 1 };
  const res2 = await call(makeEnv(fakeDb(foreign)),
    '/api/static-pages/privacy?country=EG');
  assert.equal((await res2.json()).body,
    STATIC_PAGES_CONTENT.privacy.body);
  const longer = { country_code: 'EG', slug: 'privacy',
    title: 'سياسة الخصوصية', updated_at: 2,
    body: `${STATIC_PAGES_CONTENT.privacy.body}\n\nملحق الدولة` };
  const res3 = await call(makeEnv(fakeDb(longer)),
    '/api/static-pages/privacy?country=EG');
  assert.ok((await res3.json()).body.endsWith('ملحق الدولة'));
});

test('unknown slug is a true 404, not a soft page', async () => {
  const res = await call(makeEnv(fakeDb()),
    '/api/static-pages/no-such-page?country=EG');
  assert.equal(res.status, 404);
});

test('static sitemap lists the country legal pages', async () => {
  const res = await call(makeEnv(fakeDb()), '/eg/sitemaps/static.xml');
  assert.equal(res.status, 200);
  const xml = await res.text();
  for (const slug of SLUGS) {
    assert.ok(xml.includes(`https://example.test/eg/${slug}`), slug);
  }
});
