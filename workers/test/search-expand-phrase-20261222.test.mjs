import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSynonymMap, mergeSynonymMaps, loadSynonymMap, expandToken,
  expandQueryTerms, escapeFtsTerm, expandedFtsQuery,
} from '../src/search-expand.mjs';

const egMap = () => buildSynonymMap(
  [{ country_code: 'EG', term_norm: 'سياكل', expansion_norm: 'دراجة هوائية' }], 'EG');

test('forward single-token expansion to a phrase still works', () => {
  assert.ok(expandToken('سياكل', { synonyms: egMap() }).includes('دراجه هواييه'));
  assert.ok(expandedFtsQuery('سياكل', { synonyms: egMap() }).includes('"دراجه هواييه"'));
});

test('reverse phrase query recalls the single-token synonym', () => {
  const q = expandedFtsQuery('دراجة هوائية', { synonyms: egMap() });
  // Each phrase token group also carries the reverse term, so a listing
  // titled only with the single-token synonym matches both groups,
  // while the original tokens still match the phrase itself.
  assert.equal(q, '("دراجه" OR "سياكل") AND ("هواييه" OR "سياكل")');
  const terms = expandQueryTerms('دراجة هوائية', { synonyms: egMap() });
  assert.ok(terms.every((t) => t.alternatives.includes('سياكل')));
});

test('built-in phrase group reverses too, per country', () => {
  const q = expandedFtsQuery('دراجة نارية', { country: 'SA' });
  assert.ok(q.includes('"دباب"'), q);
  assert.ok(q.includes('"موتوسيكل"'), q);
});

test('null options do not throw', async () => {
  assert.ok(expandToken('سيارة', null).includes('سياره'));
  assert.ok(expandedFtsQuery('سيارة', null).includes('"سياره"'));
  assert.equal(expandQueryTerms('سيارة', null).length, 1);
  const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) };
  assert.ok((await loadSynonymMap(db, 'EG', null)) instanceof Map);
});

test('mergeSynonymMaps ignores non-string values instead of splitting/throwing', () => {
  const out = mergeSynonymMaps(
    new Map([['a', 'xyz'], ['b', 5], ['c', ['ok', 7, null, '']]]));
  assert.deepEqual([...out.entries()], [['c', ['ok']]]);
});

test('escapeFtsTerm never stringifies non-strings into the MATCH', () => {
  assert.equal(escapeFtsTerm(null), '""');
  assert.equal(escapeFtsTerm(undefined), '""');
  assert.equal(escapeFtsTerm({}), '""');
  assert.equal(escapeFtsTerm('a"b'), '"a""b"');
});

test('over-long user token yields no MATCH instead of a huge one', () => {
  assert.equal(expandedFtsQuery('ا'.repeat(1000), { country: 'EG' }), null);
  assert.deepEqual(expandToken('ا'.repeat(1000), { country: 'EG' }), []);
  assert.ok(expandedFtsQuery('سيارة', { country: 'EG' }).includes('"سياره"'));
});

test('synonym phrases over the word cap are dropped, not truncated', () => {
  const m = buildSynonymMap([{
    country_code: 'EG',
    term_norm: 'one two three four five',
    expansion_norm: 'six seven eight nine ten',
  }], 'EG');
  assert.equal(m.size, 0);
});

test('non-string synonym row fields are dropped, not coerced', () => {
  const m = buildSynonymMap(
    [{ country_code: 'EG', term_norm: 123, expansion_norm: true }], 'EG');
  assert.equal(m.size, 0);
});

test('singular query hits a plural synonym term', () => {
  const m = buildSynonymMap(
    [{ country_code: 'EG', term_norm: 'سيارات', expansion_norm: 'عربيات' }], 'EG');
  assert.ok(expandToken('سيارة', { synonyms: m }).includes('عربيات'));
});

test('empty synonym table caches 60s only (seeding visible within a minute)', async () => {
  let calls = 0;
  const db = { prepare: () => ({ bind: () => ({ all: async () => {
    calls += 1; return { results: [] };
  } }) }) };
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    await loadSynonymMap(db, 'EG');
    await loadSynonymMap(db, 'EG');
    assert.equal(calls, 1); // quota: no D1 probe per search while unseeded
    now += 61 * 1000;
    await loadSynonymMap(db, 'EG');
    assert.equal(calls, 2); // fresh seed visible after the 60s TTL
  } finally {
    Date.now = realNow;
  }
});

test('mutating a returned synonym map does not poison the cache', async () => {
  const db = { prepare: () => ({ bind: () => ({ all: async () => ({
    results: [{ country_code: 'EG', term_norm: 'aaa', expansion_norm: 'bbb' }],
  }) }) }) };
  const first = await loadSynonymMap(db, 'EG');
  first.set('poison', ['x']);
  const second = await loadSynonymMap(db, 'EG');
  assert.equal(second.has('poison'), false);
  assert.deepEqual(second.get('aaa'), ['bbb']);
});
