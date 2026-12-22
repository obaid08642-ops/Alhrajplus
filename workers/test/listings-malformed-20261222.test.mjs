import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  expandTokenForCountry, encodeCursor, decodeCursor, filterSignature,
  validateListingInput, ownerTransition, moderatorTransition,
  statusAfterEdit, nextExpiryMs, isExpiredAt, isPubliclyVisible,
  publicListing,
} from '../src/listings.mjs';

const good = { title: 'abc', category_id: 'c1', city_id: 'x1', price_minor: 100 };

test('transitions never throw on prototype action names', () => {
  for (const a of ['constructor', 'toString', '__proto__', 'hasOwnProperty', null, 1]) {
    assert.equal(ownerTransition('active', a), null);
    assert.equal(moderatorTransition('pending_review', a), null);
  }
  assert.equal(ownerTransition('active', 'pause'), 'paused');
  assert.equal(moderatorTransition('pending_review', 'approve'), 'active');
  assert.equal(statusAfterEdit('active', null), 'pending_review');
  assert.equal(statusAfterEdit('active', 'title'), 'pending_review');
  assert.equal(statusAfterEdit('active', ['price_minor']), 'active');
});

test('validate: circular/BigInt/dangerous attrs fail closed, never throw', () => {
  const circ = {}; circ.self = circ;
  for (const attrs of [circ, { n: 1n }, JSON.parse('{"__proto__":{"x":1}}'), { constructor: 1 }]) {
    const r = validateListingInput({ ...good, attrs });
    assert.equal(r.ok, false);
    assert.ok(r.errors.includes('attrs_invalid'));
  }
  const ok = validateListingInput({ ...good, attrs: { color: 'red' } });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.attrs, { color: 'red' });
});

test('validate: zero-width-only title rejected, getters/options never throw', () => {
  const zw = validateListingInput({ ...good, title: '\u200b\u200c\u200d\ufeff' });
  assert.equal(zw.ok, false);
  assert.ok(zw.errors.includes('title_length'));
  const evil = { ...good };
  Object.defineProperty(evil, 'title', { enumerable: true, get() { throw new Error('x'); } });
  assert.equal(validateListingInput(evil).ok, false);
  assert.equal(validateListingInput(good, null).ok, true);
});

test('cursor encode validates, decode bounds', () => {
  assert.equal(encodeCursor(null), null);
  assert.equal(encodeCursor({ kind: 'k', country: 'EG', sig: 's', key: NaN, id: 'a' }), null);
  assert.equal(encodeCursor({ kind: 'k', country: 'EG', sig: 's', key: 1, id: {} }), null);
  assert.equal(encodeCursor({ kind: 'k', country: 'EG', sig: 's', key: 1, id: 'a', sort: Infinity }), null);
  const c = encodeCursor({ kind: 'k', country: 'EG', sig: 's', key: 5, id: 'a1', boost: 1 });
  assert.equal(decodeCursor(c, { kind: 'k', country: 'EG', sig: 's' }).id, 'a1');
  assert.equal(decodeCursor(c, { kind: 'k', country: 'SA', sig: 's' }), null);
});

test('filterSignature and expandToken tolerate malformed input', () => {
  assert.equal(typeof filterSignature(null), 'string');
  assert.equal(filterSignature('ab'), filterSignature([]));
  assert.equal(filterSignature([Symbol('x'), {}, null]), filterSignature(['', '', '']));
  assert.deepEqual(expandTokenForCountry(123, 'EG'), []);
  assert.deepEqual(expandTokenForCountry('   ', 'EG'), []);
  assert.ok(expandTokenForCountry('abc', 'XX').includes('abc'));
});

test('expiry fails closed on malformed timestamps', () => {
  assert.equal(nextExpiryMs('1000'), NaN);
  assert.equal(nextExpiryMs(1000), 1000 + 24 * 60 * 60 * 1000);
  assert.equal(isExpiredAt({ expires_at: NaN }, Date.now()), true);
  assert.equal(isExpiredAt({ expires_at: '9999999999999' }, Date.now()), true);
  assert.equal(isExpiredAt({ expires_at: null }, Date.now()), false);
  assert.equal(isExpiredAt(null, Date.now()), true);
  assert.equal(isPubliclyVisible({ status: 'active', expires_at: NaN }, Date.now()), false);
  assert.equal(isPubliclyVisible(null, Date.now()), false);
  assert.equal(isPubliclyVisible({ status: 'active', expires_at: Date.now() + 1000 }, Date.now()), true);
});

test('publicListing sanitizes coords, counts, flags, attrs', () => {
  assert.equal(publicListing(null), null);
  const p = publicListing({
    id: '1', title: { x: 1 }, lat: '30.123456', lng: Infinity,
    view_count: {}, favorite_count: -3, comment_count: 2.9, click_count: '7',
    contact_hidden: 'false', seller_has_phone: 'false',
    attrs_json: '{"__proto__":{"x":1},"color":"red"}',
  });
  assert.equal(p.title, null);
  assert.equal(p.lat, null);
  assert.equal(p.lng, null);
  assert.equal(p.view_count, 0);
  assert.equal(p.favorite_count, 0);
  assert.equal(p.comment_count, 2);
  assert.equal(p.click_count, 0);
  assert.equal(p.contact_hidden, false);
  assert.equal(p.has_phone, false);
  assert.deepEqual(p.attrs, { color: 'red' });
  const q = publicListing({ id: '2', lat: 30.123456, lng: 31.1, contact_hidden: 1, seller_has_phone: 1 });
  assert.equal(q.lat, 30.123);
  assert.equal(q.contact_hidden, true);
  assert.equal(q.has_phone, true);
});
