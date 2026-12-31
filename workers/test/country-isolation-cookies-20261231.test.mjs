// Session-cookie domain: social callback plants cookies on the API
// host; the site host must receive them or Messages dies on reload.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionCookies, clearSessionCookies } from '../src/auth-cookies.mjs';

test('shaary hosts share Domain=.shaary.net cookies', () => {
  for (const host of ['api.shaary.net', 'www.shaary.net', 'shaary.net']) {
    const cookies = sessionCookies('aaa.bbb', 'ccc.ddd',
      `https://${host}/api/auth/login`, 'https://www.shaary.net');
    // 2 shared-domain session cookies + 2 legacy host-only clears:
    // planting the shared cookie without retiring a pre-widening
    // host-only twin leaves a duplicate pair the server refuses,
    // so the session reads logged-out right after login.
    assert.equal(cookies.length, 4);
    const planted = cookies.filter((c) => !c.includes('Max-Age=0'));
    assert.equal(planted.length, 2);
    for (const c of planted) assert.match(c, /Domain=\.shaary\.net/);
    const clears = cookies.filter((c) => c.includes('Max-Age=0'));
    assert.equal(clears.length, 2);
    for (const c of clears) assert.doesNotMatch(c, /Domain=/);
    assert.match(clears[0], /^hp_access=; Path=\/api;/);
    assert.match(clears[1], /^hp_refresh=; Path=\/api\/auth;/);
    assert.ok(cookies.slice(0, 2).every(
      (c) => c.includes('Domain=.shaary.net')));
    assert.ok(cookies.slice(2).every((c) => c.includes('Max-Age=0')
      && !c.includes('Domain=')));
  }
});

test('non-shaary hosts never widen (host-only preserved)', () => {
  for (const host of ['api.example.com', 'shaary.net.evil.test', 'notshaary.net']) {
    const cookies = sessionCookies('aaa.bbb', 'ccc.ddd',
      `https://${host}/api/auth/login`, null);
    for (const c of cookies) assert.doesNotMatch(c, /Domain=/);
  }
});

test('clear removes shared and legacy host-only cookies', () => {
  const cleared = clearSessionCookies(
    'https://api.shaary.net/api/auth/logout', 'https://www.shaary.net');
  assert.equal(cleared.length, 4);
  assert.ok(cleared.every((c) => c.includes('Max-Age=0')));
  assert.equal(cleared.filter((c) => c.includes('Domain=.shaary.net')).length, 2);
  const other = clearSessionCookies('https://api.example.com/api/auth/logout', null);
  assert.equal(other.length, 2);
});
