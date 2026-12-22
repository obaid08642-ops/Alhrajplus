// Guest phone secrecy: publicListing attrs stripping (2026-12-22).
// Structured phone already only leaves via authenticated reveal-contact;
// this pins the attrs side-channel, incl. camelCase/separator variants,
// while legitimate catalogue attrs (phone_brand/model/storage) survive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publicListing, stripContactAttrs } from '../src/listings.mjs';

const SECRET = '+201000000001';

function row(attrs) {
  return {
    id: 'l1', country_code: 'EG', seller_id: 's1', category_id: 'cars',
    city_id: 'cairo', title: 't', description: 'd', price_minor: 100,
    currency_code: 'EGP', price_type: 'fixed', status: 'active',
    attrs_json: JSON.stringify(attrs), contact_hidden: 0, show_phone: 1,
    seller_has_phone: 1, seller_phone: SECRET, phone_e164: SECRET,
  };
}

test('publicListing never carries structured phone fields', () => {
  const out = publicListing(row({}));
  assert.equal(out.has_phone, true);
  assert.ok(!('phone' in out));
  assert.ok(!('phone_e164' in out));
  assert.ok(!('seller_phone' in out));
  assert.ok(!JSON.stringify(out).includes(SECRET));
});

test('attrs contact keys stripped in every spelling, nested included', () => {
  const out = publicListing(row({
    contact_phone: SECRET, phoneNumber: SECRET, contactPhone: SECRET,
    whats_app: SECRET, whatsappNumber: SECRET, mobile_no: SECRET,
    contact: SECRET, seller: { phone: SECRET, name: 'x' },
    history: [{ email: 'a@b.c', note: 'ok' }],
  }));
  assert.ok(!JSON.stringify(out).includes(SECRET));
  assert.ok(!JSON.stringify(out).includes('a@b.c'));
  assert.equal(out.attrs.seller.name, 'x');
  assert.equal(out.attrs.history[0].note, 'ok');
});

test('legitimate phone catalogue attrs survive', () => {
  const out = publicListing(row({
    phone_brand: 'brand', phone_model: 'model', phone_storage: '128',
    phone_color: 'black', smartphones: true,
  }));
  assert.equal(out.attrs.phone_brand, 'brand');
  assert.equal(out.attrs.phone_model, 'model');
  assert.equal(out.attrs.phone_storage, '128');
  assert.equal(out.attrs.phone_color, 'black');
});

test('stripContactAttrs is exact-after-normalization, not substring', () => {
  const out = stripContactAttrs({
    ' Phone_Number ': SECRET, PHONE: SECRET, telephone: SECRET,
    headphones: 'yes', contact_hours: '9-5',
  });
  assert.deepEqual(out, { headphones: 'yes', contact_hours: '9-5' });
});
