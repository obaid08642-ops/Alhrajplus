#!/usr/bin/env node
// S25 seller-seed generator -- PREPARED, NOT EXECUTED on any live DB.
//
// The seed-vs-migrate decision is the owner's (U-067): either real
// EG/SA sellers are seeded fresh, or legacy sellers/listings migrate
// via workers/tools/migration/migrate.py. This tool prepares the seed
// side so the decision is a choice between two ready artifacts:
// S31 law: seed is NEVER real market -- listings land draft +
// is_demo=1, excluded from public surfaces and liquidity counts.
// deterministic, clearly-labelled seed sellers (is_seed marker in
// profile_json, seed-* ids, @seed.shaary.net emails that the
// data-quality scan will always find) with one listing each, emitted
// as reviewable SQL + a counts/sample report. It never connects to a
// database; applying the SQL is an owner-window step, and removing
// the seed later is one quarantine run (demo markers match).
//
//   node seed-sellers.mjs --country EG --count 20 --out seed-eg.sql
// Categories/cities are referenced by slug via subqueries so the SQL
// fails loudly (NOT NULL / FK) instead of seeding orphans if the
// taxonomy pack for that country is not loaded yet.
import { writeFileSync } from 'node:fs';

const COUNTRIES = {
  EG: { currency: 'EGP', cities: ['cairo', 'giza', 'alexandria'],
    names: ['معرض النيل للسيارات', 'أثاث البيت المصري', 'موبايلات العتبة'] },
  SA: { currency: 'SAR', cities: ['riyadh', 'jeddah', 'dammam'],
    names: ['معرض الرياض للسيارات', 'أثاث الدار', 'جوالات الخليج'] },
};
const CATEGORIES = ['cars', 'electronics', 'furniture'];

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[++i];
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const country = String(args.country || '').toUpperCase();
const count = Math.min(500, Math.max(1, Number(args.count || 20) || 20));
const now = Number(args['now-ms'] || 0);
if (!COUNTRIES[country] || !args.out || !now) {
  console.error('usage: seed-sellers.mjs --country EG|SA --count N ' +
    '--now-ms <epoch> --out file.sql');
  process.exit(2);
}
const spec = COUNTRIES[country];
const esc = (s) => "'" + String(s).replaceAll("'", "''") + "'";
const lines = [
  `-- Shaary S25 seller seed (${country}, ${count} sellers) -- ` +
    'owner-applied only, see docs/runbooks/cutover-rollback-s25.md',
  'BEGIN TRANSACTION;',
];
const sample = [];
for (let i = 1; i <= count; i += 1) {
  const sellerId = `seed-${country.toLowerCase()}-seller-${i}`;
  const name = spec.names[(i - 1) % spec.names.length] + ` ${i}`;
  const city = spec.cities[(i - 1) % spec.cities.length];
  const category = CATEGORIES[(i - 1) % CATEGORIES.length];
  lines.push(
    'INSERT INTO users (id, country_code, display_name, email, role, ' +
    'status, profile_json, created_at, updated_at) VALUES (' +
    `${esc(sellerId)}, ${esc(country)}, ${esc(name)}, ` +
    `${esc(`seed-${country.toLowerCase()}-${i}@seed.shaary.net`)}, ` +
    `'user', 'active', '{"is_seed":true,"seed_batch":"s25"}', ` +
    `${now}, ${now}) ON CONFLICT(id) DO NOTHING;`);
  lines.push(
    'INSERT INTO listings (id, country_code, seller_id, category_id, ' +
    'city_id, slug, title, description, title_norm, desc_norm, ' +
    'price_minor, currency_code, status, is_demo, created_at, ' +
    'updated_at) ' +
    `VALUES (${esc(`seed-${country.toLowerCase()}-listing-${i}`)}, ` +
    `${esc(country)}, ${esc(sellerId)}, ` +
    `(SELECT id FROM categories WHERE country_code=${esc(country)} ` +
    `AND slug=${esc(category)}), ` +
    `(SELECT id FROM locations WHERE country_code=${esc(country)} ` +
    `AND slug=${esc(city)}), ` +
    `${esc(`seed-${country.toLowerCase()}-listing-${i}`)}, ` +
    `${esc('إعلان بذرة ' + name)}, 'بذرة إطلاق — يُستبدل بإعلانات حقيقية', ` +
    `${esc('إعلان بذرة ' + name)}, 'بذرة إطلاق', 100000, ` +
    `${esc(spec.currency)}, 'draft', 1, ${now}, ${now}) ` +
    'ON CONFLICT(id) DO NOTHING;');
  if (sample.length < 3) {
    sample.push({ seller_id: sellerId, name, city, category });
  }
}
lines.push('COMMIT;');
writeFileSync(args.out, lines.join('\n') + '\n');
console.log(JSON.stringify({
  country, sellers: count, listings: count,
  currency: spec.currency, sample, out: args.out,
  executed: false,
}));
