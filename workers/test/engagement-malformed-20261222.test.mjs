// Malformed-input regression tests for workers/src/engagement.mjs
// (full audit 2026-12-22, cumulative on the phone-fold stage).
// Every export must fail closed: no throws on junk types / throwing
// getters, no coercion-fabricated stats or buckets, no invisible-only
// required fields, no prototype-chain lookups, bounded work.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  counterWindowBucket,
  moderationStateForText,
  normalizeSearchQuery,
  parseClientId,
  parseIdBatch,
  parseOffset,
  ratingAggregate,
  savedSearchSignature,
  validateAnswerInput,
  validateCommentInput,
  validateQuestionInput,
  validateRatingInput,
  validateSavedSearchInput,
} from '../src/engagement.mjs';

const ZW = '\u200b\u200b';
const BIDI = '\u202e';
const getter = (obj, key) => Object.defineProperty(obj, key, {
  enumerable: true,
  get() { throw new Error('boom'); },
});

test('throws: throwing getters, inherited fields, non-plain bodies fail closed', () => {
  assert.deepEqual(validateCommentInput(getter({ client_id: 'abcd1234' }, 'body')),
    { ok: false, errors: ['body_invalid'] });
  assert.deepEqual(validateRatingInput(getter({ stars: 5 }, 'listing_id')),
    { ok: false, errors: ['body_invalid'] });
  assert.deepEqual(validateSavedSearchInput(getter({}, 'q')),
    { ok: false, errors: ['body_invalid'] });
  const inherited = Object.create({ body: 'hello there', client_id: 'abcd1234' });
  assert.equal(validateCommentInput(inherited).ok, false);
  const dated = new Date();
  dated.body = 'hello there';
  dated.client_id = 'abcd1234';
  assert.equal(validateCommentInput(dated).ok, false);
  assert.equal(validateCommentInput(new Proxy({}, { get() { throw new Error('x'); } })).ok, false);
  assert.equal(savedSearchSignature(null), '||||');
  assert.equal(savedSearchSignature(getter({}, 'q_norm')), '||||');
  assert.equal(moderationStateForText(Symbol('x')), 'pending');
  assert.equal(parseOffset(Symbol('x')), null);
});

test('parseClientId / parseIdBatch: caps, prototype keys, invisible ids', () => {
  assert.equal(parseClientId(' '.repeat(5000) + 'abcd1234'), null);
  assert.equal(parseIdBatch('a,'.repeat(20000) + 'b'), null);
  assert.equal(parseIdBatch('__proto__,ok-id'), null);
  assert.equal(parseIdBatch('constructor,ok-id'), null);
  assert.equal(parseIdBatch(ZW + ',ok-id'), null);
  assert.equal(parseIdBatch('a\u007fb,ok-id'), null);
  assert.equal(parseIdBatch('a' + BIDI + 'b,ok-id'), null);
  assert.equal(parseIdBatch('a|b,ok-id'), null);
  assert.deepEqual(parseIdBatch('ok-id, other_1'), ['ok-id', 'other_1']);
});

test('moderation: non-string/huge fail closed, phone separators widened', () => {
  assert.equal(moderationStateForText(null), 'approved');
  assert.equal(moderationStateForText(['call 01001234567']), 'pending');
  assert.equal(moderationStateForText({ toString: () => 'hello' }), 'pending');
  assert.equal(moderationStateForText('x'.repeat(20000)), 'pending');
  assert.equal(moderationStateForText('call 010,0123,4567'), 'pending');
  assert.equal(moderationStateForText('call 010:0123:4567'), 'pending');
  assert.equal(moderationStateForText('call 010;0123;4567'), 'pending');
  assert.equal(moderationStateForText('call 010\u060c0123\u060c4567'), 'pending');
  assert.equal(moderationStateForText('call 010|0123|4567'), 'pending');
  assert.equal(moderationStateForText('nice car, is it available?'), 'approved');
});

test('moderation: link bypasses (spaced/defanged dot, more TLDs, hxxp, IP)', () => {
  assert.equal(moderationStateForText('see example . com'), 'pending');
  assert.equal(moderationStateForText('see example[.]com'), 'pending');
  assert.equal(moderationStateForText('see example(.)com'), 'pending');
  assert.equal(moderationStateForText('see bit.ly/abc'), 'pending');
  assert.equal(moderationStateForText('see shop.example.xyz'), 'pending');
  assert.equal(moderationStateForText('see deals.example.online'), 'pending');
  assert.equal(moderationStateForText('hxxp://example.com'), 'pending');
  assert.equal(moderationStateForText('visit 192.168.001.001 now'), 'pending');
  assert.equal(moderationStateForText('meet at 5. Come early please'), 'approved');
});

test('text bodies: invisible/bidi/control-only rejected, bidi stripped', () => {
  assert.equal(validateCommentInput({ body: ZW, client_id: 'abcd1234' }).ok, false);
  assert.equal(validateCommentInput({ body: BIDI + '\u2066', client_id: 'abcd1234' }).ok, false);
  assert.equal(validateQuestionInput({ question: '\u0001\u0002', client_id: 'abcd1234' }).ok, false);
  assert.equal(validateAnswerInput({ answer: '\u200c\u200d' }).ok, false);
  const ok = validateCommentInput({ body: 'hi ' + BIDI + 'there\u0007', client_id: 'abcd1234' });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.body, 'hi there');
  assert.equal(validateCommentInput({ body: ' '.repeat(100000) + 'hi', client_id: 'abcd1234' }).ok, false);
});

test('comment parent_id: junk ids rejected', () => {
  const base = { body: 'hello there', client_id: 'abcd1234' };
  for (const parent_id of ['__proto__', ZW, 'a\u007fb', 'a|b', 'a' + BIDI + 'b']) {
    assert.deepEqual(validateCommentInput({ ...base, parent_id }).errors, ['parent_id_invalid']);
  }
  assert.equal(validateCommentInput({ ...base, parent_id: 'cmt-1' }).value.parent_id, 'cmt-1');
});

test('rating input: junk listing id, invisible body becomes empty', () => {
  assert.equal(validateRatingInput({ listing_id: '__proto__', stars: 5 }).ok, false);
  assert.equal(validateRatingInput({ listing_id: ZW, stars: 5 }).ok, false);
  assert.equal(validateRatingInput({ listing_id: 'a|b', stars: 5 }).ok, false);
  const r = validateRatingInput({ listing_id: 'lst-1', stars: 5, body: ZW + BIDI });
  assert.equal(r.ok, true);
  assert.equal(r.value.body, '');
  const r2 = validateRatingInput({ listing_id: 'lst-1', stars: 4, body: 'good ' + BIDI + 'seller' });
  assert.equal(r2.value.body, 'good seller');
});

test('ratingAggregate: no coercion-fabricated stats, arrays only, capped', () => {
  const agg = ratingAggregate([
    { stars: 5 }, { stars: '5' }, { stars: true }, { stars: [4] },
    { stars: '0x5' }, { stars: 5n }, { stars: { valueOf: () => 5 } },
    null, 'junk', { stars: 4 },
  ]);
  assert.deepEqual(agg, { count: 2, average: 4.5, distribution: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 1 } });
  assert.equal(ratingAggregate('555').count, 0);
  assert.equal(ratingAggregate(42).count, 0);
  assert.equal(ratingAggregate(Symbol('x')).count, 0);
  assert.equal(ratingAggregate(new Set([{ stars: 5 }])).count, 0);
  const rows = Array.from({ length: 100001 }, () => ({ stars: 5 }));
  getter(rows, '100000');
  assert.equal(ratingAggregate(rows).count, 100000);
  const throwing = [{ stars: 5 }, getter({}, 'stars')];
  assert.equal(ratingAggregate(throwing).count, 1);
});

test('saved search: invisible q/name, junk ids, punctuation-only q', () => {
  assert.equal(validateSavedSearchInput({ q: ZW }).ok, false);
  assert.equal(validateSavedSearchInput({ q: '!!' }).ok, false);
  assert.equal(validateSavedSearchInput({ category_id: '__proto__' }).ok, false);
  assert.equal(validateSavedSearchInput({ city_id: ZW }).ok, false);
  assert.equal(validateSavedSearchInput({ category_id: 'a|b' }).ok, false);
  const ok = validateSavedSearchInput({ name: ZW + BIDI, q: '  toyota   corolla ' });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.name, '');
  assert.equal(ok.value.q, 'toyota corolla');
  assert.equal(ok.value.q_norm, 'toyota corolla');
});

test('savedSearchSignature: no separator collisions, junk fields safe', () => {
  const a = validateSavedSearchInput({ q: 'xx|y' }).value.signature;
  const b = validateSavedSearchInput({ q: 'xx', category_id: 'y' }).value.signature;
  assert.notEqual(a, b);
  assert.notEqual(
    savedSearchSignature({ q_norm: 'x|y' }),
    savedSearchSignature({ q_norm: 'x', category_id: 'y|' }),
  );
  assert.equal(savedSearchSignature({ q_norm: Symbol('x'), category_id: { toString: () => 'c' },
    min_price_minor: '5', max_price_minor: -1 }), '||||');
  assert.equal(savedSearchSignature({ q_norm: 'car', category_id: 'cat-1',
    city_id: 'city-1', min_price_minor: 100, max_price_minor: 200 }),
  'car|cat-1|city-1|100|200');
});

test('normalizeSearchQuery: bidi/control/punctuation, collapse, phone comma', () => {
  assert.equal(normalizeSearchQuery('!!'), null);
  assert.equal(normalizeSearchQuery('a!'), null);
  assert.equal(normalizeSearchQuery('\u0001\u0002'), null);
  assert.equal(normalizeSearchQuery('010,0123,4567'), null);
  assert.equal(normalizeSearchQuery(' '.repeat(5000) + 'car'), null);
  const ok = normalizeSearchQuery('  toyota   corolla ' + BIDI);
  assert.deepEqual(ok, { q: 'toyota corolla', q_norm: 'toyota corolla' });
  assert.deepEqual(normalizeSearchQuery('x5'), { q: 'x5', q_norm: 'x5' });
});

test('counterWindowBucket: prototype kinds and junk time rejected', () => {
  for (const kind of ['constructor', '__proto__', 'toString', 'hasOwnProperty',
    { toString: () => 'view' }, Symbol('view'), 'VIEW', '']) {
    assert.equal(counterWindowBucket(kind, 1800000), null);
  }
  assert.equal(counterWindowBucket('view', -1), null);
  assert.equal(counterWindowBucket('view', 1.5), null);
  assert.equal(counterWindowBucket('view', 1e20), null);
  assert.equal(counterWindowBucket('view', '1800000'), null);
  assert.equal(counterWindowBucket('view', 1800000), 1);
  assert.equal(counterWindowBucket('click', 0), 0);
});

test('parseOffset: decimal only, no coercions, Arabic-Indic folded', () => {
  for (const raw of ['0x10', '1e2', true, [10], [], 10n, { valueOf: () => 10 },
    '10.0', '+10', '   ', '-0', '1_000', '9'.repeat(100)]) {
    assert.equal(parseOffset(raw), null, String(raw));
  }
  assert.equal(parseOffset('\u0661\u0660'), 10);
  assert.equal(parseOffset(' 10 '), 10);
  assert.equal(parseOffset('00010'), 10);
  assert.equal(parseOffset(''), 0);
  assert.equal(parseOffset(null), 0);
  assert.equal(parseOffset('10000'), 10000);
  assert.equal(parseOffset('10001'), null);
});

test('caps before work + no aliasing of returned aggregates', () => {
  assert.equal(parseIdBatch(Array.from({ length: 5000 }, (_, i) => 'id' + i).join(',')) , null);
  assert.equal(validateSavedSearchInput({ q: ' '.repeat(100000) + 'car' }).ok, false);
  assert.equal(validateRatingInput({ listing_id: 'lst-1', stars: 5,
    body: ' '.repeat(100000) + 'ok' }).ok, false);
  const first = ratingAggregate([{ stars: 5 }]);
  first.distribution[5] = 999;
  first.count = 999;
  assert.deepEqual(ratingAggregate([{ stars: 5 }]),
    { count: 1, average: 5, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 1 } });
});
