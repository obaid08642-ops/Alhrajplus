// App-link parity (2026-12-29 lane D): Android intentFilters
// (mobile/app.config.deeplinks.js) and the iOS AASA served here
// must claim the same public sections. Before this, market-report
// links were claimed on neither platform and guides/search/map/
// compare/trust/static/verify-email + model/jobs were Android-only,
// while iOS explicitly excluded city market/model/jobs routes the
// mobile deep-link parser handles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handlePhase7Route } from '../src/phase7-seo.ts';

const deeplinksSrc = readFileSync(
  new URL('../../mobile/app.config.deeplinks.js', import.meta.url), 'utf8');
const listOf = (name) => {
  const m = deeplinksSrc.match(new RegExp(`const ${name} = \\[([^\\]]*)\\]`));
  assert.ok(m, `${name} list present in deeplinks generator`);
  return [...m[1].matchAll(/"([a-z-]+)"/g)].map((x) => x[1]);
};

async function aasaPaths() {
  const req = new Request(
    'https://www.shaary.net/.well-known/apple-app-site-association');
  const res = await handlePhase7Route(
    req, { IOS_UNIVERSAL_LINK_APP_IDS: 'TEAM123456.com.harajplus.app' },
    new URL(req.url));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.configured, true);
  return body.applinks.details[0].paths;
}

test('AASA claims every Android public section, bare + country', async () => {
  const paths = await aasaPaths();
  for (const section of listOf('SECTIONS')) {
    assert.ok(paths.includes(`/${section}/*`), `missing /${section}/*`);
    assert.ok(paths.includes(`/*/${section}/*`),
      `missing /*/${section}/*`);
  }
  for (const section of listOf('EXACT_SECTIONS')) {
    assert.ok(paths.includes(`/${section}`), `missing /${section}`);
  }
  for (const section of listOf('COUNTRY_EXACT_SECTIONS')) {
    assert.ok(paths.includes(`/*/${section}`), `missing /*/${section}`);
  }
  // Market reports are a claimed public section on both platforms.
  assert.ok(listOf('SECTIONS').includes('market'));
});

test('AASA no longer excludes city intent routes mobile parses', async () => {
  const paths = await aasaPaths();
  assert.ok(!paths.some((p) => p.startsWith('NOT ')),
    `unexpected NOT exclusion in ${paths.join(',')}`);
});

test('account/auth pages stay unclaimed on iOS', async () => {
  const paths = await aasaPaths();
  for (const section of ['login', 'register', 'post', 'wallet',
    'notifications', 'chat', 'profile', 'admin']) {
    assert.ok(!paths.some((p) => p === `/${section}` ||
      p.startsWith(`/${section}/`) || p.startsWith(`/*/${section}`)),
      `must not claim ${section}`);
  }
});

test('AASA stays honestly unconfigured without app ids', async () => {
  const req = new Request(
    'https://www.shaary.net/.well-known/apple-app-site-association');
  const res = await handlePhase7Route(req, {}, new URL(req.url));
  const body = await res.json();
  assert.equal(body.configured, false);
  assert.deepEqual(body.applinks.details, []);
});
