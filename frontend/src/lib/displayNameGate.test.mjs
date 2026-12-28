// Pure-helper tests for the name onboarding gate + listing status
// labels. Run: node --test frontend/src/lib/displayNameGate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  needsDisplayName, validateDisplayName,
  listingStatusLabelAr, listingStatusTone,
} from './displayNameGate.js';

test('nameless logged-in user needs the gate', () => {
  assert.equal(needsDisplayName({ name: '' }), true);
  assert.equal(needsDisplayName({ display_name: '  ' }), true);
  assert.equal(needsDisplayName({}), true);
});
test('named user and guests do not', () => {
  assert.equal(needsDisplayName({ name: 'محمد' }), false);
  assert.equal(needsDisplayName(null), false);
  assert.equal(needsDisplayName(false), false);
});
test('validate mirrors server rules', () => {
  assert.deepEqual(validateDisplayName('  محمد   العتيبي '), { ok: true, name: 'محمد العتيبي' });
  assert.equal(validateDisplayName('').ok, false);
  assert.equal(validateDisplayName('x'.repeat(81)).ok, false);
  assert.equal(validateDisplayName('a\u202eb').ok, false);
});
test('rejected/hidden are never labelled under review', () => {
  assert.equal(listingStatusLabelAr('rejected', ''), 'مرفوض');
  assert.equal(listingStatusLabelAr('hidden', null), 'مخفي');
  assert.equal(listingStatusLabelAr('draft', ''), 'مسودة');
  assert.equal(listingStatusLabelAr('pending_review', ''), 'قيد المراجعة');
  assert.equal(listingStatusLabelAr('active', 'نشط الآن'), 'نشط الآن');
  assert.equal(listingStatusTone('rejected'), 'negative');
  assert.equal(listingStatusTone('active'), 'positive');
});
