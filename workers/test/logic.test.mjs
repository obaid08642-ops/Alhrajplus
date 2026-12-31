// Pure-logic tests: run with plain `node --test`, no dependencies.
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
} from '../src/logic.mjs';

test('normalizeArabic folds hamza alefs, taa marbuta, alef maksura', () => {
  assert.equal(normalizeArabic('سيارة'), 'سياره');
  assert.equal(normalizeArabic('إعلان'), 'اعلان');
  assert.equal(normalizeArabic('آيفون'), 'ايفون');
  assert.equal(normalizeArabic('مستشفى'), 'مستشفي');
  assert.equal(normalizeArabic('مؤمن'), 'مومن');
});

test('normalizeArabic strips diacritics, tatweel and invisible chars', () => {
  assert.equal(normalizeArabic('سَيَّارَة'), 'سياره');
  assert.equal(normalizeArabic('سيـــارة'), 'سياره');
  assert.equal(normalizeArabic('سي\u200bارة'), 'سياره');
});

test('normalizeArabic folds Arabic-Indic digits and lowercases Latin', () => {
  assert.equal(normalizeArabic('موديل ٢٠٢٤'), 'موديل 2024');
  assert.equal(normalizeArabic('iPhone ١٥'), 'iphone 15');
  assert.equal(normalizeArabic(null), '');
  assert.equal(normalizeArabic(undefined), '');
});

test('tokenize + ftsQuery build a safe FTS5 MATCH expression', () => {
  assert.deepEqual(tokenize('سيارة هيونداي 2024'), ['سياره', 'هيونداي', '2024']);
  assert.equal(ftsQuery('سيارة هيونداي'), '("سياره") AND ("هيونداي")');
  assert.equal(ftsQuery('   '), null);
  assert.equal(ftsQuery(''), null);
  // Quotes in user input are escaped, never break out of the phrase.
  assert.equal(ftsQuery('a"b'), '("a") AND ("b")');
});

test('ftsQuery supports an injected dialect-synonym expander', () => {
  const expand = (t) => (t === 'جوال' ? ['جوال', 'موبايل'] : [t]);
  assert.equal(ftsQuery('جوال', expand), '("جوال" OR "موبايل")');
});

test('guest-first: browse/search/details are guest routes', () => {
  for (const [m, p] of [
    ['GET', '/api/listings'],
    ['GET', '/api/listings/abc123'],
    ['GET', '/api/search/suggest'],
    ['GET', '/api/meta/categories'],
    ['GET', '/api/sellers/u1/listings'],
    ['GET', '/health'],
  ]) {
    assert.equal(classifyRoute(m, p).access, 'guest', `${m} ${p}`);
  }
});

test('guest-first: publish/message/comment/reveal/personal need an account', () => {
  const cases = [
    ['POST', '/api/listings', 'publish'],
    ['PUT', '/api/listings/abc', 'publish'],
    ['POST', '/api/listings/abc/renew', 'publish'],
    ['POST', '/api/listings/abc/comments', 'comment'],
    ['POST', '/api/listings/abc/questions', 'comment'],
    ['POST', '/api/chat/send', 'message'],
    ['GET', '/api/chat/conversations', 'message'],
    ['POST', '/api/listings/abc/reveal-contact', 'reveal_contact'],
    ['GET', '/api/favorites', 'personal'],
    ['GET', '/api/auth/me', 'personal'],
    ['POST', '/api/sellers/u1/follow', 'personal'],
  ];
  for (const [m, p, action] of cases) {
    assert.deepEqual(classifyRoute(m, p), { access: 'auth', action }, `${m} ${p}`);
  }
});

test('providerFlags: unconfigured env reports every provider false', () => {
  assert.deepEqual(providerFlags({}), {
    google: false,
    apple_native: false,
    apple: false,
    x: false,
    snapchat: false,
    email_otp: false,
    telegram_otp: false,
    telegram_bot_username: null,
    password_optional: false,
    password: false,
    password_auth: false,
    password_login: false,
    password_register: false,
    password_reset: false,
    email_verification: false,
    mfa_user: false,
    sms_otp: false,
    whatsapp_otp: false,
  });
  assert.deepEqual(providerFlags(), providerFlags({}));
});

test('providerFlags: partial config stays false (callback must complete)', () => {
  assert.equal(providerFlags({ GOOGLE_CLIENT_ID: 'x' }).google, false);
  assert.equal(
    providerFlags({ GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y' }).google,
    false,
  );
  assert.equal(
    providerFlags({
      GOOGLE_CLIENT_ID: 'x',
      GOOGLE_CLIENT_SECRET: 'y',
      GOOGLE_REDIRECT_URI: 'https://example.invalid/api/auth/google/callback',
    }).google,
    true,
  );
  assert.equal(providerFlags({ TELEGRAM_BOT_TOKEN: '  ' }).telegram_otp, false);
  // #612: token alone is NOT ready -- webhook secret + known username required.
  assert.equal(providerFlags({ TELEGRAM_BOT_TOKEN: 't' }).telegram_otp, false);
  assert.equal(providerFlags({ TELEGRAM_BOT_TOKEN: 't', TELEGRAM_WEBHOOK_SECRET: 's'.repeat(16) }).telegram_otp, false);
  assert.equal(providerFlags({ TELEGRAM_BOT_TOKEN: 't', TELEGRAM_WEBHOOK_SECRET: 's'.repeat(16), TELEGRAM_BOT_USERNAME: '@ShaaryTestBot' }).telegram_otp, true);
  assert.equal(providerFlags({ TELEGRAM_BOT_USERNAME: '@ShaaryTestBot' }).telegram_bot_username, 'ShaaryTestBot');
  assert.equal(providerFlags({ EMAIL_OTP_FROM: 'a@b.c' }).email_otp, false);
  assert.equal(
    providerFlags({ EMAIL_OTP_FROM: 'a@b.c', RESEND_API_KEY: 'k' }).email_otp,
    true,
  );
});

test('envelope: legacy {detail} shape plus additive machine code', () => {
  assert.deepEqual(errorBody('not_found', 'not_found'), {
    detail: 'not_found',
    code: 'not_found',
  });
  assert.deepEqual(authRequiredBody('publish', '/api/listings'), {
    detail: 'auth_required',
    code: 'auth_required',
    action: 'publish',
    return_to: '/api/listings',
  });
  const h = healthBody(new Date('2026-12-21T00:00:00Z'));
  assert.equal(h.status, 'ok');
  assert.equal(h.service, 'shaary-workers');
  assert.equal(h.time, '2026-12-21T00:00:00.000Z');
});

test('country code parsing fails closed; limit is clamped', () => {
  assert.equal(parseCountryCode('eg'), 'EG');
  assert.equal(parseCountryCode(' SA '), 'SA');
  assert.equal(parseCountryCode('EGY'), null);
  assert.equal(parseCountryCode(''), null);
  assert.equal(parseCountryCode(null), null);
  assert.equal(parseCountryCode('E1'), null);
  assert.equal(clampLimit('10'), 10);
  assert.equal(clampLimit('9999'), 60);
  assert.equal(clampLimit('0'), 24);
  assert.equal(clampLimit('abc'), 24);
  assert.equal(clampLimit(null), 24);
});
