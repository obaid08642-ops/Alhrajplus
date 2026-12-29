// Mobile zero-result recovery parity: the pure action derivation
// behind SearchScreen's recovery buttons (web lib/searchRecovery is
// the reference behaviour). Direct classifieds only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  broadenQueryMobile, zeroResultActionsMobile,
} from '../../mobile/src/searchRecovery.js';

test('mobile zero-result actions mirror web order', () => {
  const actions = zeroResultActionsMobile({
    query: 'كامري 2020 فل كامل', activeFilters: 2,
  });
  assert.deepEqual(actions.map((a) => a.id), [
    'clear_filters', 'broaden', 'save_alert', 'buy_request',
    'browse_all',
  ]);
  assert.equal(actions[1].query, 'كامري 2020 فل');
  assert.equal(actions[3].query, 'كامري 2020 فل كامل');
});

test('no filters and single token: demand actions still offered', () => {
  const actions = zeroResultActionsMobile({
    query: 'iphone15', activeFilters: 0,
  });
  assert.deepEqual(actions.map((a) => a.id), [
    'broaden', 'save_alert', 'buy_request', 'browse_all',
  ]);
  assert.equal(broadenQueryMobile('iphone15'), 'iphone');
});

test('malformed input degrades to browse_all only', () => {
  assert.deepEqual(zeroResultActionsMobile().map((a) => a.id),
    ['browse_all']);
  assert.deepEqual(
    zeroResultActionsMobile({ query: 42, activeFilters: 'x' })
      .map((a) => a.id),
    ['browse_all']);
  assert.equal(broadenQueryMobile(null), '');
  assert.equal(broadenQueryMobile('ab'), '');
});
