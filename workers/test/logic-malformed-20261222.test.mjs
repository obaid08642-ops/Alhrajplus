// Malformed-input hardening for logic.mjs (2026-12-22 audit, cumulative on
// the scopedKey percent-escape stage). Every case here was proven against
// the pre-fix code: hostile types threw or were coerced into fabricated
// results, invisible/bidi chars passed through, classifyRoute failed open
// on spelling variants of protected routes, and country helpers accepted
// inherited/unsupported values. Valid-input behaviour is unchanged (see
// the differential harness in the audit log).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeArabic,
  tokenize,
  ftsQuery,
  classifyRoute,
  providerFlags,
  errorBody,
  authRequiredBody,
  healthBody,
  parseCountryCode,
  clampLimit,
  isSupportedCountry,
  resolveCountry,
  scopedKey,
  browseCacheKey,
  mediaKey,
  doName,
  dbBindingName,
  dbForCountry,
  filterCountryRows,
} from '../src/logic.mjs';

const SYM = Symbol('x');
const evilToString = { toString() { throw new Error('boom'); } };
const withThrowingGetter = (obj, key) =>
  Object.defineProperty(obj, key, {
    enumerable: true,
    get() { throw new Error('getter boom'); },
  });

test('normalizeArabic/tokenize: non-strings never coerce or throw', () => {
  for (const junk of [SYM, 10n, 2024, true, ['car', 'x'], {}, evilToString, new Date(0)]) {
    assert.equal(normalizeArabic(junk), '', String(typeof junk));
    assert.deepEqual(tokenize(junk), []);
  }
  assert.equal(normalizeArabic(null), '');
  assert.equal(normalizeArabic(undefined), '');
  assert.equal(ftsQuery(SYM), null);
});

test('normalizeArabic strips invisible joiners, variation selectors, controls, lone surrogates', () => {
  // Each of these used to split one Arabic word into two FTS tokens.
  assert.deepEqual(tokenize('سي\u034fارة'), ['سياره']); // combining grapheme joiner
  assert.deepEqual(tokenize('سي\ufe0fارة'), ['سياره']); // variation selector
  assert.deepEqual(tokenize('سي\udb40\udd00ارة'), ['سياره']); // supplementary VS
  assert.deepEqual(tokenize('س\u0610ي\u06d6ارة'), ['سياره']); // Quranic marks
  assert.equal(normalizeArabic('a\u0000b\u0085c\u007fd'), 'abcd');
  assert.equal(normalizeArabic('a\ud800b\udc00c'), 'abc');
  assert.equal(normalizeArabic('a\tb\nc'), 'a\tb\nc'); // real whitespace kept
});

test('normalizeArabic/tokenize/ftsQuery work is bounded before caps', () => {
  assert.ok(normalizeArabic('a'.repeat(1_000_000)).length <= 100_000);
  assert.ok(tokenize('word '.repeat(100_000)).length <= 1_000);
  const q = ftsQuery('word '.repeat(100_000));
  assert.ok(q.length < 5_000, `ftsQuery length ${q.length}`);
});

test('ftsQuery: hostile expander never throws, never emits invalid FTS', () => {
  assert.equal(ftsQuery('car', 'nope'), '("car")');
  assert.equal(ftsQuery('car', () => 'car OR secret'), '("car")');
  assert.equal(ftsQuery('car', () => []), '("car")'); // was '()' invalid MATCH
  assert.equal(ftsQuery('car', () => [123, null, SYM, '!!!', '']), '("car")');
  assert.equal(ftsQuery('car', () => { throw new Error('boom'); }), '("car")');
  const many = ftsQuery('car', () => Array(100_000).fill('x'));
  assert.ok(many.length < 1_000, `expansion length ${many.length}`);
  // Expansion terms are normalized + quoted: quotes/operators cannot break out.
  assert.equal(ftsQuery('car', () => ['a" OR "b']), '("a or b")');
});

test('classifyRoute: spelling variants of protected routes stay auth', () => {
  const auth = [
    [' POST ', '/api/listings'],
    ['post', '/api/listings'],
    ['POST', '//api/listings'],
    ['POST', '/api//listings'],
    ['POST', '/API/LISTINGS'],
    ['POST', '/api/listings%2f..'],
    ['POST', '/api/listings/.'],
    ['POST', '/api/listings//renew'],
    ['POST', '/api/listings/abc/renew/extra'],
    ['PATCH', '/api/listings/abc'],
    ['POST', '/api/listings/abc'],
    ['POST', '/api/chat'],
    ['GET', '/api/chat'],
    ['POST', '/api/listings/abc%2fcomments'],
    ['POST', '/api/listings/abc/comments/extra'],
    ['POST', '\\api\\listings'],
    ['POST', '/api/listings?x=1'],
    ['POST', '/api/listings\u0000'],
    ['POST', '/api/listings '],
    ['\u200bPOST', '/api/listings'],
    ['POST', '/api/%6cistings'],
    ['POST', '/api/listings/%2e%2e/listings'],
    ['DELETE', '/api/unknown-thing'],
    ['POST', '/api/unknown-thing'],
  ];
  for (const [m, p] of auth) {
    assert.equal(classifyRoute(m, p).access, 'auth', `${m} ${p}`);
  }
});

test('classifyRoute: guest routes and public mutations stay guest; junk never throws', () => {
  for (const [m, p] of [
    ['GET', '/api/listings'],
    ['GET', '/api/listings/abc123'],
    ['GET', '/api/search/suggest'],
    ['POST', '/api/search/empty'],
    ['POST', '/api/auth/otp/request'],
    ['POST', '/api/valuation'],
    ['GET', '/health'],
    ['GET', '/api/favoritesx'],
    ['GET', '/api/users/me2'],
  ]) {
    assert.equal(classifyRoute(m, p).access, 'guest', `${m} ${p}`);
  }
  assert.equal(classifyRoute(SYM, '/api/favorites').access, 'auth');
  assert.equal(classifyRoute('POST', SYM).access, 'auth');
  assert.equal(classifyRoute('GET', null).access, 'guest');
  assert.equal(classifyRoute(['POST'], '/api/listings').access, 'auth');
  assert.equal(classifyRoute('POST', { toString: () => '/api/listings' }).access, 'auth');
});

test('providerFlags: junk env, inherited keys, throwing getters, invisible-only secrets', () => {
  const allFalse = {
    google: false, apple_native: false, apple: false, x: false, snapchat: false,
    email_otp: false, telegram_otp: false, telegram_bot_username: null, password_optional: false,
    password: false, password_auth: false, password_login: false,
    password_register: false, password_reset: false, email_verification: false,
    mfa_user: false, sms_otp: false, whatsapp_otp: false,
  };
  assert.deepEqual(providerFlags(null), allFalse);
  assert.deepEqual(providerFlags(SYM), allFalse);
  assert.deepEqual(providerFlags('x'), allFalse);
  assert.deepEqual(providerFlags([]), allFalse);
  assert.equal(providerFlags(Object.create({ TELEGRAM_BOT_TOKEN: 't' })).telegram_otp, false);
  assert.equal(providerFlags(withThrowingGetter({}, 'TELEGRAM_BOT_TOKEN')).telegram_otp, false);
  assert.equal(providerFlags({ TELEGRAM_BOT_TOKEN: '\u200b\ufeff\u202e' }).telegram_otp, false);
  assert.equal(providerFlags({ TELEGRAM_BOT_TOKEN: 123 }).telegram_otp, false);
});

test('errorBody: extra cannot override detail/code or pollute prototypes', () => {
  assert.deepEqual(errorBody('real', 'real_code', { detail: 'fake', code: 'fake2', path: '/x' }), {
    detail: 'real', code: 'real_code', path: '/x',
  });
  const body = errorBody('x', 'y', JSON.parse('{"__proto__":{"polluted":1},"constructor":2}'));
  assert.equal({}.polluted, undefined);
  assert.equal(Object.hasOwn(body, '__proto__'), false);
  assert.equal(Object.hasOwn(body, 'constructor'), false);
  assert.deepEqual(errorBody('x', 'y', null), { detail: 'x', code: 'y' });
  assert.deepEqual(errorBody('x', 'y', [1, 2]), { detail: 'x', code: 'y' });
  assert.deepEqual(errorBody('x', 'y', 'ab'), { detail: 'x', code: 'y' });
  assert.deepEqual(errorBody('x', 'y', withThrowingGetter({ ok: 1 }, 'a')), {
    detail: 'x', code: 'y', ok: 1,
  });
  assert.deepEqual(errorBody(SYM, SYM), { detail: 'error' });
  assert.deepEqual(errorBody('x', ''), { detail: 'x' });
});

test('authRequiredBody/healthBody: junk action, return_to and clock fail closed', () => {
  assert.deepEqual(authRequiredBody({ evil: 1 }, 'javascript:alert(1)'), {
    detail: 'auth_required', code: 'auth_required', action: null, return_to: null,
  });
  assert.equal(authRequiredBody('publish', '//evil.example/x').return_to, null);
  assert.equal(authRequiredBody('publish', '/x\u202eevil').return_to, null);
  assert.equal(authRequiredBody('publish', '/api/listings').return_to, '/api/listings');
  for (const junk of ['2026-01-01', null, SYM, { toISOString: () => 'fake' }, new Date(NaN)]) {
    const h = healthBody(junk);
    assert.equal(h.status, 'ok');
    assert.ok(!Number.isNaN(Date.parse(h.time)), h.time);
    assert.notEqual(h.time, 'fake');
  }
});

test('parseCountryCode/isSupportedCountry: strict ASCII, bounded padding', () => {
  assert.equal(parseCountryCode('eg'), 'EG');
  assert.equal(parseCountryCode(' EG\t'), 'EG');
  assert.equal(parseCountryCode('EG\ufeff'), null);
  assert.equal(parseCountryCode('\u00a0EG'), null);
  assert.equal(parseCountryCode(' '.repeat(100_000) + 'EG'), null);
  assert.equal(isSupportedCountry('EG'), true);
  assert.equal(isSupportedCountry('XX'), false);
});

test('clampLimit: decimal digits only, junk fallback/max sanitized', () => {
  assert.equal(clampLimit('10'), 10);
  assert.equal(clampLimit(' 10 '), 10);
  assert.equal(clampLimit('010'), 10);
  assert.equal(clampLimit(10), 10);
  assert.equal(clampLimit('\u0661\u0660'), 10); // Arabic-Indic digits users type
  assert.equal(clampLimit('\uff11\uff10'), 10); // fullwidth
  for (const junk of ['+10', '10.9', '10abc', '0x10', '1e2', '-5', true, [10], 10n, SYM, evilToString, '\u200b10', '']) {
    assert.equal(clampLimit(junk), 24, String(typeof junk));
  }
  assert.equal(clampLimit('9999'), 60);
  assert.equal(clampLimit('x', SYM), 24);
  assert.equal(clampLimit('x', '5'), 24);
  assert.equal(clampLimit('999', 24, '10'), 60);
  assert.equal(clampLimit('999', 24, -1), 60);
  assert.equal(clampLimit('5', 24, 2.5), 5);
  assert.equal(clampLimit('x', 50, 100), 50);
});

test('resolveCountry: junk container, inherited fields, throwing getters, invisible explicit', () => {
  assert.deepEqual(resolveCountry(null), { country: null, source: 'none' });
  assert.deepEqual(resolveCountry('EG'), { country: null, source: 'none' });
  assert.deepEqual(resolveCountry(Object.create({ explicit: 'EG' })), { country: null, source: 'none' });
  assert.deepEqual(resolveCountry(withThrowingGetter({}, 'explicit')), { country: null, source: 'rejected' });
  assert.deepEqual(resolveCountry({ explicit: evilToString, stored: 'SA' }), { country: null, source: 'rejected' });
  assert.deepEqual(resolveCountry({ explicit: '\u200b', stored: 'SA' }), { country: null, source: 'rejected' });
  assert.deepEqual(resolveCountry({ explicit: '\ufeff', stored: 'SA' }), { country: null, source: 'rejected' });
  assert.deepEqual(resolveCountry({ explicit: '  ', stored: 'SA' }), { country: 'SA', source: 'stored' });
  assert.deepEqual(resolveCountry({ stored: SYM, detected: 'EG' }), { country: 'EG', source: 'detected' });
});

test('scopedKey family: junk parts, invisible chars, URL delimiters, bounds', () => {
  for (const junk of [SYM, 10n, true, ['a', 'b'], { toString: () => 'x' }, evilToString, 1.5, -1, NaN]) {
    assert.throws(() => scopedKey('EG', 'browse', junk), /unsafe part/, String(typeof junk));
  }
  for (const bad of ['a\u200bb', 'a\u202eb', 'a\ufeffb', 'a\u00adb', 'a\u0085b', 'a?b', 'a#b', 'a'.repeat(513)]) {
    assert.throws(() => scopedKey('EG', 'browse', bad), /unsafe part/);
  }
  assert.throws(() => scopedKey('EG', 'browse', ...Array(17).fill('x')), /unsafe part/);
  const circular = {};
  circular.self = circular;
  assert.throws(() => scopedKey(circular, 'browse', 'x'), /unsupported country/);
  assert.throws(() => scopedKey('EG', circular, 'x'), /unknown kind/);
  assert.equal(scopedKey('EG', 'browse', 2), 'eg/browse/2');
  assert.equal(browseCacheKey('EG', 'cars', 'cairo', 2), 'eg/browse/cars/cairo/2');
  assert.throws(() => browseCacheKey('EG', 'cars', 'cairo', SYM), /unsafe part/);
  assert.throws(() => mediaKey('EG', 'listing', 'owner1', 'a\u200bb.jpg'), /unsafe part/);
});

test('doName/dbBindingName/dbForCountry: colon escape, inherited bindings, getters', () => {
  assert.throws(() => doName('EG', 'chat', 'sa:chat:evil'), /unsafe part/);
  assert.throws(() => doName('EG', 'chat', 'a\u200bb'), /unsafe part/);
  assert.equal(doName('EG', 'chat', 'conv_42'), 'eg:chat:conv_42');
  const circular = {};
  circular.self = circular;
  assert.throws(() => dbBindingName(circular), /unsupported country/);
  const shared = { name: 'shared' };
  assert.equal(dbForCountry(Object.create({ DB_EG: { name: 'inh' }, DB: shared }), 'EG'), undefined);
  assert.equal(dbForCountry(withThrowingGetter({ DB: shared }, 'DB_EG'), 'EG'), shared);
  assert.equal(dbForCountry({ DB: shared, DB_EG: null }, 'EG'), shared);
  assert.equal(dbForCountry([], 'EG'), undefined);
  assert.throws(() => dbForCountry({ DB: shared }, 'XX'), /unsupported country/);
});

test('filterCountryRows: unsupported country, inherited code, throwing rows, bounds', () => {
  assert.deepEqual(filterCountryRows([{ country_code: 'XX' }], 'XX'), []);
  assert.deepEqual(filterCountryRows([Object.create({ country_code: 'EG' })], 'EG'), []);
  const rows = [withThrowingGetter({}, 'country_code'), { country_code: 'EG' }, { country_code: 'SA' }];
  assert.deepEqual(filterCountryRows(rows, 'EG'), [{ country_code: 'EG' }]);
  assert.deepEqual(filterCountryRows([{ country_code: 'eg' }], 'EG'), []);
  const huge = Array(200_000).fill({ country_code: 'EG' });
  assert.ok(filterCountryRows(huge, 'EG').length <= 100_000);
  assert.deepEqual(filterCountryRows([{ country_code: 'EG' }], SYM), []);
});
