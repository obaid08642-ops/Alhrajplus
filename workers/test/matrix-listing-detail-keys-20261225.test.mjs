// Matrix 2026-12-25: listing detail/by-slug missed 24 snapshot
// keys/route after the 21 legacy aliases. This slice adds the 11
// keys derivable from the stored row + attrs alone, traced to the
// FastAPI backend (create doc defaults, trust_core disclosure,
// server._re_license_block, seller_filters declared trader,
// _listing_seo_languages). Keys needing other tables stay absent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publicListing } from '../src/listings.mjs';

const row = (attrs, extra = {}) => ({
  id: 'l1', country_code: 'SA', seller_id: 's1', category_id: 'c1',
  city_id: 'city1', region_id: null, district_id: null, slug: 'l1',
  title: 't', description: 'd', price_minor: 10000,
  currency_code: 'SAR', price_type: 'fixed', condition: 'used',
  status: 'active', attrs_json: JSON.stringify(attrs),
  lat: null, lng: null, view_count: 3, favorite_count: 1,
  comment_count: 0, click_count: 0, contact_hidden: 0,
  seller_has_phone: 1, published_at: 1, renewed_at: null,
  expires_at: null, created_at: 1, updated_at: 1, version: 1,
  category_slug: 'cars', subcategory_slug: 'cars_used',
  city_name: 'city', region_name: null, district_name: null,
  ...extra,
});

test('detail keys: absent modes/declaration are honest nulls', () => {
  const out = publicListing(row({ subcategory: 'cars_used' }));
  assert.equal(out.barter, null);
  assert.equal(out.rental_terms, null);
  assert.equal(out.short_video, null);
  assert.equal(out.defects_declaration, null);
  assert.equal(out.defects_declared_at, null);
  assert.equal(out.auction_end_at, null);
  assert.equal(out.re_license, null);
  assert.equal(out.seller_type_declared_trader, false);
  assert.deepEqual(out.seo_available_languages, ['ar']);
  // cars/cars_used owes a declaration (trust_core.disclosure_required)
  assert.equal(out.disclosure_incomplete, true);
  assert.equal(out.disclosure.status, 'not_declared');
  assert.equal(out.disclosure.required, true);
  assert.equal(out.disclosure.verified, false);
});

test('detail keys: stored attrs pass through, disclosure declared', () => {
  const out = publicListing(row({
    barter: { want_category: 'phones' },
    rental_terms: { price_per_day: 50 },
    short_video: { enabled: true },
    defects_declaration: {
      status: 'has_defects',
      items: [{ code: 'engine_issue', note: 'x' }, 'junk'],
    },
    defects_declared_at: '2026-12-25T00:00:00Z',
    auction_end_at: '2026-12-26T00:00:00Z',
    seller_type: 'dealer',
  }));
  assert.deepEqual(out.barter, { want_category: 'phones' });
  assert.deepEqual(out.rental_terms, { price_per_day: 50 });
  assert.deepEqual(out.short_video, { enabled: true });
  assert.equal(out.defects_declaration.status, 'has_defects');
  assert.equal(out.defects_declared_at, '2026-12-25T00:00:00Z');
  assert.equal(out.disclosure_incomplete, false);
  assert.equal(out.disclosure.status, 'has_defects');
  assert.deepEqual(out.disclosure.items,
    [{ code: 'engine_issue', note: 'x' }]);
  assert.equal(out.disclosure.declared_by_seller, true);
  assert.equal(out.auction_end_at, '2026-12-26T00:00:00Z');
  assert.equal(out.seller_type_declared_trader, true);
});

test('detail keys: re_license, exemptions, malformed attrs fail safe', () => {
  const re = publicListing(row(
    { agent_license: '12345', subcategory: 'apartments' },
    { category_slug: 'realestate', subcategory_slug: 'apartments' }));
  assert.equal(re.re_license.number, '12345');
  assert.equal(re.re_license.type, 'fal');
  assert.equal(re.re_license.verified, false);
  assert.equal(re.re_license.source, 'advertiser_declared');
  assert.equal(re.seller_type_declared_trader, true);
  assert.equal(re.disclosure.status, 'not_required');
  const exempt = publicListing(row(
    { subcategory: 'spare_parts', post_type: 'offer' },
    { subcategory_slug: 'spare_parts' }));
  assert.equal(exempt.disclosure_incomplete, false);
  const wanted = publicListing(row(
    { subcategory: 'cars_used', post_type: 'request' }));
  assert.equal(wanted.disclosure_incomplete, false);
  const bad = publicListing(row({
    barter: 'x', defects_declaration: [1], auction_end_at: 'junk',
    seller_type: { x: 1 }, company_name: true,
  }));
  assert.equal(bad.barter, null);
  assert.equal(bad.defects_declaration, null);
  assert.equal(bad.auction_end_at, null);
  assert.equal(bad.seller_type_declared_trader, false);
  const seeker = publicListing(row({
    post_type: 'seeker', employer_type: 'company',
    company_name: 'Acme',
  }));
  assert.equal(seeker.seller_type_declared_trader, false);
});
