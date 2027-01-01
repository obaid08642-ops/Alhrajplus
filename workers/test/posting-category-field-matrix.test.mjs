// Exhaustive category-field matrix (owner report 2027-01-01):
// a car listing asked boat_type / truck_type / rental_period /
// service_kind. Denominator: EVERY main category and EVERY
// subcategory in the taxonomy contract (21 / 205 at writing).
// For each subcategory, the fields a seller is asked (posting),
// the required subset, and the attrs that survive publish must
// belong to that subcategory only — even when the DB schema row
// is the stale pre-scoping union snapshot.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TAXONOMY_SCOPE, applyTaxonomyScope, fieldBelongsToSubcategory,
} from '../src/taxonomy-scope.mjs';
import {
  pruneInapplicableAttrs, validateAttrsAgainstSchema,
} from '../src/listings.mjs';
import { sanitizeDraftPayload } from '../src/groupa.mjs';

const categories = Object.entries(TAXONOMY_SCOPE);
const subCount = categories.reduce(
  (n, [, c]) => n + c.subcategories.length, 0);

// Stale DB snapshot: every field present, no scoping, nothing
// required, wrong type — exactly the union that shipped.
const staleFields = (cat) => cat.fields.map((f) => ({
  key: f.key, type: 'text', field_type: 'text', required: false,
  label_ar: f.key, options_detail: [],
}));

function visibleKeys(fields, sub, cf = {}) {
  const seen = new Set();
  const out = [];
  for (const f of fields) {
    if (!fieldBelongsToSubcategory(f, sub)) continue;
    const vw = f.visible_when;
    if (vw && typeof vw.field === 'string') {
      const wanted = Array.isArray(vw.in) ? vw.in : [];
      if (!wanted.some((w) => String(w) === String(cf[vw.field]))) continue;
    }
    if (seen.has(f.key)) continue;
    seen.add(f.key);
    out.push(f);
  }
  return out;
}

test('matrix denominator: all main + sub categories', () => {
  assert.equal(categories.length, 21);
  assert.equal(subCount, 205);
});

test('every subcategory: only its own fields, correct required', () => {
  let cells = 0;
  for (const [catKey, cat] of categories) {
    const rootFields = applyTaxonomyScope(staleFields(cat), catKey, '');
    // Root keeps every contract field row (variants included).
    assert.equal(rootFields.length, cat.fields.length, catKey);
    for (const sub of cat.subcategories) {
      cells += 1;
      const visible = visibleKeys(rootFields, sub);
      const keys = visible.map((f) => f.key);
      assert.equal(new Set(keys).size, keys.length,
        `${catKey}/${sub} duplicate field keys`);
      for (const f of visible) {
        const scopes = f.subcategories || [];
        assert.ok(!scopes.length || scopes.includes(sub),
          `${catKey}/${sub} asks ${f.key} scoped to ${scopes}`);
      }
      // Required visible = contract required + applicable +
      // visible_when satisfied by an empty form (conditional
      // required fields like salary_min need post_type=offer).
      const expectedRequired = cat.fields
        .filter((f) => f.required
          && fieldBelongsToSubcategory(f, sub)
          && !(f.visible_when && typeof f.visible_when.field === 'string'))
        .map((f) => f.key);
      assert.deepEqual(
        visible.filter((f) => f.required).map((f) => f.key),
        [...new Set(expectedRequired)],
        `${catKey}/${sub} required set`);
      // Subcategory node schema (stale union) is cleaned to the
      // applicable rows only.
      const subFields = applyTaxonomyScope(staleFields(cat), catKey, sub);
      for (const f of subFields) {
        assert.ok(fieldBelongsToSubcategory(f, sub),
          `${catKey}/${sub} node keeps ${f.key}`);
      }
      // Publish prune: attrs for every field of the category go
      // in; only applicable keys survive.
      const attrs = {};
      for (const f of cat.fields) attrs[f.key] = 'x';
      pruneInapplicableAttrs(rootFields, attrs, sub);
      for (const key of Object.keys(attrs)) {
        const rows = cat.fields.filter((f) => f.key === key);
        assert.ok(rows.some((f) => fieldBelongsToSubcategory(f, sub)),
          `${catKey}/${sub} stored inapplicable ${key}`);
      }
    }
    // No subcategory chosen: never the union.
    const noSub = visibleKeys(rootFields, '');
    for (const f of noSub) {
      assert.ok(!(f.subcategories || []).length,
        `${catKey} with no subcategory asks scoped ${f.key}`);
    }
  }
  assert.equal(cells, 205);
});

test('examples: car / phone / job / real estate', () => {
  const keysFor = (catKey, sub, cf) => visibleKeys(
    applyTaxonomyScope(staleFields(TAXONOMY_SCOPE[catKey]), catKey, ''),
    sub, cf).map((f) => f.key);
  const car = keysFor('cars', 'cars_used');
  for (const bad of ['boat_type', 'truck_type', 'rental_period',
    'service_kind', 'motorcycle_type', 'part_type', 'plate_number']) {
    assert.ok(!car.includes(bad), `car must not ask ${bad}`);
  }
  for (const good of ['brand', 'model', 'trim', 'year', 'transmission',
    'fuel_type', 'condition', 'seller_type']) {
    assert.ok(car.includes(good), `car asks ${good}`);
  }
  assert.ok(keysFor('cars', 'boats').includes('boat_type'));
  assert.ok(keysFor('cars', 'boats').includes('model'),
    'boat keeps its own model variant');
  assert.ok(keysFor('cars', 'motorcycles').includes('model'));
  assert.ok(keysFor('cars', 'trucks').includes('truck_type'));
  assert.ok(keysFor('cars', 'car_rental').includes('rental_period'));
  assert.ok(keysFor('cars', 'car_services').includes('service_kind'));

  const phone = keysFor('phones', 'smartphones');
  for (const good of ['brand', 'model', 'storage', 'condition']) {
    assert.ok(phone.includes(good), `phone asks ${good}`);
  }
  assert.ok(!phone.includes('number_pattern'));
  assert.ok(keysFor('phones', 'phone_numbers').includes('number_pattern'));
  assert.ok(!keysFor('phones', 'phone_numbers').includes('storage'));
  assert.ok(keysFor('phones', 'phone_accessories').includes('brand'),
    'accessory keeps its own brand variant');

  const jobOffer = keysFor('jobs', 'it_software', { post_type: 'offer' });
  assert.ok(jobOffer.includes('salary_min'));
  assert.ok(!jobOffer.includes('expected_salary_min'));
  const jobSeeker = keysFor('jobs', 'it_software', { post_type: 'seeker' });
  assert.ok(jobSeeker.includes('expected_salary_min'));
  assert.ok(!jobSeeker.includes('salary_min'));

  const land = keysFor('realestate', 'land');
  for (const bad of ['rooms', 'bathrooms', 'furnished', 'floor',
    'elevator', 'amenities']) {
    assert.ok(!land.includes(bad), `land must not ask ${bad}`);
  }
  assert.ok(land.includes('land_use') && land.includes('area_m2'));
  const flat = keysFor('realestate', 'apartment');
  assert.ok(flat.includes('rooms') && flat.includes('bathrooms'));
});

test('server validation: required per subcategory, variants', () => {
  const carFields = applyTaxonomyScope(
    staleFields(TAXONOMY_SCOPE.cars), 'cars', '');
  const boat = validateAttrsAgainstSchema(
    carFields, { condition: 'used' }, 'boats');
  assert.ok(boat.errors.includes('attrs.boat_type_required'));
  assert.ok(!boat.errors.some((e) => e.includes('brand')),
    'boat is not asked car brand');
  const car = validateAttrsAgainstSchema(carFields, {}, 'cars_used');
  // seller_type is a system key validated elsewhere.
  for (const k of ['brand', 'model', 'year', 'transmission',
    'fuel_type', 'condition']) {
    assert.ok(car.errors.includes(`attrs.${k}_required`), k);
  }
  assert.ok(!car.errors.some((e) => e.includes('boat')));
  const noSub = validateAttrsAgainstSchema(carFields, {}, null);
  assert.ok(!noSub.errors.some((e) => e.includes('boat')
    || e.includes('brand')), 'no subcategory: no union required');
});

test('draft save: partial phone + private min-offer visibility', () => {
  for (const payload of [
    { contact_phone: '+966', contact_phone_source: 'custom' },
    { contact_phone: '+966 5', contact_phone_source: 'custom' },
    { min_offer_visibility: 'private' },
    { min_offer_visibility: 'hidden' },
  ]) {
    const clean = sanitizeDraftPayload(payload);
    assert.equal(clean.ok, true, JSON.stringify(payload));
  }
  assert.equal(
    sanitizeDraftPayload({ min_offer_visibility: 'private' })
      .value.min_offer_visibility,
    'hidden');
});

test('missing contract field appended; country fields fenced', () => {
  // DB row predating boats brand/model: appended for boats only.
  const old = staleFields(TAXONOMY_SCOPE.cars)
    .filter((f) => !(f.key === 'brand' && false));
  const boats = applyTaxonomyScope(
    old.slice(0, 3), 'cars', 'boats', 'SA').map((f) => f.key);
  assert.ok(boats.includes('boat_type') && boats.includes('brand')
    && boats.includes('model'));
  const eg = applyTaxonomyScope([], 'realestate', 'land', 'EG')
    .map((f) => f.key);
  const sa = applyTaxonomyScope([], 'realestate', 'land', 'SA')
    .map((f) => f.key);
  assert.ok(eg.includes('ownership_document_eg'));
  assert.ok(!sa.includes('ownership_document_eg'),
    'Egypt field never leaks to Saudi schema');
});

test('append missing variant by identity, not key count (boats brand)', () => {
  // DB schema predating the boats brand variant: one brand row.
  const out = applyTaxonomyScope(
    [{ key: 'brand', type: 'catalog', label_ar: 'الماركة' }],
    'cars', '', 'SA');
  const brands = out.filter((f) => f.key === 'brand');
  assert.equal(brands.length, 2);
  assert.ok(brands.some((f) => (f.subcategories || []).includes('boats')),
    'boats keep their own brand variant');
  assert.equal(brands.filter((f) =>
    (f.subcategories || []).includes('cars_used')).length, 1,
    'car brand is not duplicated');
  const boatBrand = brands.find((f) =>
    (f.subcategories || []).includes('boats'));
  assert.equal(boatBrand.label_ar, 'الماركة',
    'appended field carries its Arabic label, not the key');
  // Generic matrix: dropping the last variant of every duplicated
  // key in every category, the scope applier restores exactly the
  // contract variant scopes (multiset), never a duplicate of the
  // first variant. Denominator: all 21 categories.
  let checked = 0;
  for (const [catKey, cat] of categories) {
    const stale = staleFields(cat);
    const counts = {};
    for (const f of stale) counts[f.key] = (counts[f.key] || 0) + 1;
    const dropped = new Set();
    const trimmed = [];
    for (let i = stale.length - 1; i >= 0; i -= 1) {
      const f = stale[i];
      if (counts[f.key] > 1 && !dropped.has(f.key)) {
        dropped.add(f.key); continue;
      }
      trimmed.unshift(f);
    }
    const restored = applyTaxonomyScope(trimmed, catKey, '', 'SA');
    const scopeOf = (rows) => rows
      .map((f) => `${f.key}|${(f.subcategories || []).join(',')}`)
      .sort();
    const want = scopeOf(cat.fields.filter((f) =>
      !f.countries || f.countries.includes('SA')));
    assert.deepEqual(scopeOf(restored), want, catKey);
    checked += 1;
  }
  assert.equal(checked, 21);
});
