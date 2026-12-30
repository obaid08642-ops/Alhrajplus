#!/usr/bin/env node
// Local-only perf evidence for slice/imp-perf-backend (2026-12-30).
// Never touches production: synthetic rows + the pure projection /
// router helpers. Run: node scripts/bench-perf-ux.mjs
// SQLite index timings live in docs/perf-ux-audit-20261230.md
// (python3 sqlite3, synthetic 100k listings / 200k media).
import { publicListing, slimCardListing } from '../src/listings.mjs';
import { etagMatches } from '../src/public-cache.mjs';

const row = {
  id: 'lst_1', country_code: 'EG', seller_id: 'u1', category_id: 'c1',
  city_id: 'city1', region_id: 'r1', district_id: null,
  slug: 'iphone-15', title: 'iPhone 15 Pro Max 256GB',
  description: 'x'.repeat(1200), price_minor: 4500000,
  currency_code: 'EGP', price_type: 'fixed', condition: 'used',
  status: 'active',
  attrs_json: JSON.stringify({
    brand: 'Apple', model: 'iPhone 15', storage: '256', color: 'black',
    post_type: 'offer',
    images: Array.from({ length: 10 },
      (_, i) => `https://media.example/EG/lst_1/img${i}.jpg`),
    videos: ['https://media.example/EG/lst_1/v.mp4'],
    specs: { ram: '8GB', battery: '92%' },
  }),
  lat: 30.044, lng: 31.236, view_count: 120, favorite_count: 9,
  comment_count: 2, click_count: 30, contact_hidden: 0, show_phone: 1,
  seller_has_phone: 1, sort_at: 1, published_at: 1, renewed_at: null,
  expires_at: 9999999999999, created_at: 1, updated_at: 1,
  deleted_at: null, version: 1, availability_confirmed_at: null,
  boosted_until: null, boost_kind: null,
};

// Browse before this slice: publicListing alone (no images/category/
// city). After: attachFullCards adds cover+count+names, view=card
// slims. Compare the two payloads a 24-card grid actually downloads.
const beforeItem = publicListing(row);
const afterItem = slimCardListing({
  ...publicListing(row),
  images: JSON.parse(row.attrs_json).images,
  image_count: 10, category: 'phones', city: 'Cairo',
});
const page = (item) => Buffer.byteLength(
  JSON.stringify({ items: Array.from({ length: 24 }, () => item) }));
const before = page(beforeItem);
const after = page(afterItem);
console.log(`browse page (24 cards): before=${before}B after(view=card,`
  + ` with cover+names)=${after}B `
  + `(${(100 * (1 - after / before)).toFixed(1)}% smaller, `
  + `images before=${'images' in beforeItem} after=${afterItem.images.length})`);

// Conditional revalidation: hash cost + bytes saved on a 304.
const body = JSON.stringify({ items: Array.from({ length: 24 }, () => afterItem) });
const bytes = new TextEncoder().encode(body);
const t0 = performance.now();
let etag = '';
for (let i = 0; i < 200; i += 1) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  etag = `"sha256-${hex.slice(0, 32)}"`;
}
const hashMs = (performance.now() - t0) / 200;
console.log(`etag: body=${bytes.length}B hash=${hashMs.toFixed(3)}ms/op `
  + `match=${etagMatches(etag, etag)} revalidation 200->304 saves `
  + `${bytes.length}B body (100% of body)`);
