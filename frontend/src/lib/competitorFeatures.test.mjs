// Pure-helper tests for competitor free features (facets, interests
// picker, keyboard shortcuts). Run:
// node --test frontend/src/lib/competitorFeatures.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanFacets, conditionLabelAr, facetCategoryTarget,
} from './searchFacets.js';
import {
  cleanInterestSlugs, readGuestInterests, writeGuestInterests,
  markInterestsPickerDone, shouldShowInterestsPicker,
} from './interests.js';
import { resolveShortcut, isTypingTarget } from './keyboardShortcuts.js';

test('cleanFacets keeps valid counts, drops malformed rows', () => {
  const facets = cleanFacets({
    facets: {
      categories: [
        { id: 'c1', slug: 'cars', name_ar: 'عربيات', count: 5 },
        { id: 'c2', slug: 'BAD SLUG', count: 3 },
        { id: 'c3', slug: 'phones', count: 0 },
        { id: 'c4', slug: 'cars', count: 2 },
        'junk',
      ],
      cities: [{ id: 'l1', slug: 'capital', name_en: 'Capital', count: 7 }],
      conditions: [
        { value: 'used', count: 4 }, { value: 'bogus', count: 9 },
      ],
      price: { total: 9, priced: 8, min_minor: 100, max_minor: -5 },
    },
  });
  assert.deepEqual(facets.categories.map((c) => [c.slug, c.count]),
    [['cars', 5]]);
  assert.deepEqual(facets.cities.map((c) => c.slug), ['capital']);
  assert.deepEqual(facets.conditions, [{ value: 'used', count: 4 }]);
  assert.deepEqual(facets.price,
    { total: 9, priced: 8, min_minor: 100, max_minor: null });
  assert.equal(cleanFacets(null), null);
  assert.equal(cleanFacets({ facets: null }), null);
  assert.equal(conditionLabelAr('refurbished'), 'مجدّد');
  assert.equal(conditionLabelAr('bogus'), '');
});

test('facetCategoryTarget resolves top, sub, and unknown slugs', () => {
  const cats = [
    { key: 'cars', subcategories: [{ key: 'suv' }] },
    { key: 'phones', subcategories: [] },
  ];
  assert.deepEqual(facetCategoryTarget({ slug: 'cars' }, cats),
    { category: 'cars', subcategory: '' });
  assert.deepEqual(facetCategoryTarget({ slug: 'suv' }, cats),
    { category: 'cars', subcategory: 'suv' });
  assert.deepEqual(facetCategoryTarget({ slug: 'jobs' }, cats),
    { category: 'jobs', subcategory: '' });
  assert.equal(facetCategoryTarget(null, cats), null);
});

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

test('guest interests are per-country, capped, deduped', () => {
  const storage = fakeStorage();
  writeGuestInterests(storage, 'EG', ['cars', 'cars', 'phones', 'BAD!']);
  assert.deepEqual(readGuestInterests(storage, 'EG'), ['cars', 'phones']);
  assert.deepEqual(readGuestInterests(storage, 'SA'), []);
  assert.equal(cleanInterestSlugs(
    Array.from({ length: 20 }, (_, i) => `c${i}`)).length, 12);
});

test('picker shows once: skip, guest picks, account picks all stop it', () => {
  const storage = fakeStorage();
  assert.equal(shouldShowInterestsPicker(
    { storage, country: 'EG', user: null, accountSlugs: null }), true);
  writeGuestInterests(storage, 'EG', ['cars']);
  assert.equal(shouldShowInterestsPicker(
    { storage, country: 'EG', user: null, accountSlugs: null }), false);

  const s2 = fakeStorage();
  assert.equal(shouldShowInterestsPicker(
    { storage: s2, country: 'EG', user: { id: 'u' }, accountSlugs: null }),
  false); // not loaded yet: never flash
  assert.equal(shouldShowInterestsPicker(
    { storage: s2, country: 'EG', user: { id: 'u' }, accountSlugs: [] }),
  true);
  assert.equal(shouldShowInterestsPicker(
    { storage: s2, country: 'EG', user: { id: 'u' },
      accountSlugs: ['cars'] }), false);
  markInterestsPickerDone(s2, 'EG');
  assert.equal(shouldShowInterestsPicker(
    { storage: s2, country: 'EG', user: null, accountSlugs: null }), false);
  assert.equal(shouldShowInterestsPicker(
    { storage: s2, country: '', user: null, accountSlugs: null }), false);
});

test('shortcuts: actions, typing guard, dialog guard, modifiers', () => {
  const body = { tagName: 'BODY' };
  assert.equal(resolveShortcut({ key: '/', target: body }), 'search');
  assert.equal(resolveShortcut(
    { key: 'k', ctrlKey: true, target: { tagName: 'INPUT' } }), 'search');
  assert.equal(resolveShortcut({ key: 'n', target: body }), 'post');
  assert.equal(resolveShortcut({ key: 'H', target: body }), 'home');
  assert.equal(resolveShortcut({ key: '?', shiftKey: true, target: body }),
    'help');
  // Disabled while typing, in dialogs, with Alt, on repeat, Shift+letter.
  assert.equal(resolveShortcut(
    { key: 'n', target: { tagName: 'TEXTAREA' } }), null);
  assert.equal(resolveShortcut(
    { key: 'n', target: { isContentEditable: true } }), null);
  assert.equal(resolveShortcut({ key: 'n', target: body },
    { dialogOpen: true }), null);
  assert.equal(resolveShortcut(
    { key: 'n', altKey: true, target: body }), null);
  assert.equal(resolveShortcut(
    { key: 'n', repeat: true, target: body }), null);
  assert.equal(resolveShortcut(
    { key: 'N', shiftKey: true, target: body }), null);
  assert.equal(resolveShortcut(
    { key: 'c', ctrlKey: true, target: body }), null);
  assert.equal(isTypingTarget({ tagName: 'SELECT' }), true);
  assert.equal(isTypingTarget(null), false);
});
