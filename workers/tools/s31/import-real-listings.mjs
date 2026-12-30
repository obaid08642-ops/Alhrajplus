#!/usr/bin/env node
// S31 safe import of REAL seller listings (U-079). Dry-run validator
// by default; never connects to a database, never creates sellers.
//
// Law: no fake sellers, no demo as real. Every row must name an
// EXISTING seller (by email subquery in emitted SQL -- the insert
// fails loudly if the seller does not exist), carry a consent
// source + date from the seller, at least one real https photo URL,
// and pass demo/seed marker rejection. Saudi real estate is
// rejected here too (S30 REGA gate). Emitted SQL lands listings as
// pending_review, is_demo=0 -- moderation still applies.
//
//   node import-real-listings.mjs --in rows.json
//   node import-real-listings.mjs --in rows.json \
//     --owner-confirmed-real --out-sql import.sql
import { readFileSync, writeFileSync } from 'node:fs';

const COUNTRIES = { SA: 'SAR', AE: 'AED', KW: 'KWD', QA: 'QAR',
  BH: 'BHD', OM: 'OMR', EG: 'EGP' };
const DEMO_MARKERS = ['demo', 'test', 'example', 'sample', 'seed',
  'placeholder', 'lorem', 'تجريبي', 'اختبار', 'بذرة'];
const REAL_ESTATE = new Set(['realestate', 'real_estate',
  'properties', 'property']);
const PLACEHOLDER_HOSTS = ['placehold.co', 'via.placeholder.com',
  'picsum.photos', 'dummyimage.com'];

export function validateImportRows(rows) {
  const errors = [];
  if (!Array.isArray(rows)) {
    return { valid: [], errors: [{ index: -1,
      errors: ['rows_not_array'] }] };
  }
  const seenExternal = new Set();
  const valid = [];
  rows.forEach((row, index) => {
    const e = [];
    const r = row && typeof row === 'object' ? row : {};
    const str = (k) => typeof r[k] === 'string' ? r[k].trim() : '';
    if (!COUNTRIES[str('country_code').toUpperCase()]) {
      e.push('country_unsupported');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str('seller_email')) ||
        /@(seed|demo|test|example)\./i.test(str('seller_email'))) {
      e.push('seller_email_invalid_or_fake');
    }
    if (!str('consent_source') || !str('consent_at') ||
        Number.isNaN(Date.parse(str('consent_at')))) {
      e.push('seller_consent_missing');
    }
    if (!str('external_id') || seenExternal.has(str('external_id'))) {
      e.push('external_id_missing_or_duplicate');
    }
    seenExternal.add(str('external_id'));
    if (!str('category_slug') || !str('city_slug')) {
      e.push('category_or_city_missing');
    }
    if (str('country_code').toUpperCase() === 'SA' &&
        REAL_ESTATE.has(str('category_slug').toLowerCase())) {
      e.push('regulated_category_blocked');
    }
    if (str('title').length < 3 || str('title').length > 200) {
      e.push('title_invalid');
    }
    if (!Number.isInteger(r.price_minor) || r.price_minor < 0) {
      e.push('price_minor_invalid');
    }
    const photos = Array.isArray(r.photo_urls) ? r.photo_urls : [];
    if (photos.length === 0 || photos.some((u) => {
      try {
        const url = new URL(u);
        return url.protocol !== 'https:' ||
          PLACEHOLDER_HOSTS.includes(url.hostname);
      } catch { return true; }
    })) e.push('real_https_photos_required');
    const haystack = `${str('title')} ${str('seller_email')} ` +
      `${str('external_id')}`.toLowerCase();
    if (DEMO_MARKERS.some((m) => haystack.includes(m))) {
      e.push('demo_or_seed_marker');
    }
    if (e.length) errors.push({ index,
      external_id: str('external_id') || null, errors: e });
    else valid.push(r);
  });
  return { valid, errors };
}

const esc = (s) => "'" + String(s).replaceAll("'", "''") + "'";

export function importSql(validRows, now) {
  const lines = [
    '-- Shaary S31 real-listing import: owner-applied only.',
    '-- Sellers must already exist (email subquery fails loudly);',
    '-- listings land pending_review, is_demo=0.',
    'BEGIN TRANSACTION;',
  ];
  for (const r of validRows) {
    const cc = r.country_code.toUpperCase();
    const id = `import-${r.external_id}`;
    lines.push(
      'INSERT INTO listings (id, country_code, seller_id, ' +
      'category_id, city_id, slug, title, description, title_norm, ' +
      'desc_norm, price_minor, currency_code, status, is_demo, ' +
      'attrs_json, created_at, updated_at) VALUES (' +
      `${esc(id)}, ${esc(cc)}, ` +
      `(SELECT id FROM users WHERE lower(email) = ` +
      `${esc(r.seller_email.toLowerCase())} AND country_code = ` +
      `${esc(cc)} AND deleted_at IS NULL), ` +
      `(SELECT id FROM categories WHERE country_code = ${esc(cc)} ` +
      `AND slug = ${esc(r.category_slug)}), ` +
      `(SELECT id FROM locations WHERE country_code = ${esc(cc)} ` +
      `AND slug = ${esc(r.city_slug)}), ` +
      `${esc(id)}, ${esc(r.title)}, ${esc(r.description ?? '')}, ` +
      `${esc(r.title)}, ${esc(r.description ?? '')}, ` +
      `${r.price_minor}, ${esc(COUNTRIES[cc])}, ` +
      `'pending_review', 0, ` +
      `${esc(JSON.stringify({ images: r.photo_urls,
        import_consent_source: r.consent_source,
        import_consent_at: r.consent_at }))}, ${now}, ${now}) ` +
      'ON CONFLICT(id) DO NOTHING;');
  }
  lines.push('COMMIT;');
  return lines.join('\n') + '\n';
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = {};
  for (let i = 2; i < process.argv.length; i += 1) {
    if (process.argv[i].startsWith('--')) {
      const k = process.argv[i].slice(2);
      args[k] = process.argv[i + 1]?.startsWith('--')
        ? true : process.argv[++i];
    }
  }
  if (!args.in) {
    console.error('usage: import-real-listings.mjs --in rows.json ' +
      '[--owner-confirmed-real --out-sql file.sql]');
    process.exit(2);
  }
  const rows = JSON.parse(readFileSync(args.in, 'utf8'));
  const { valid, errors } = validateImportRows(rows);
  let sqlWritten = null;
  if (args['out-sql']) {
    if (args['owner-confirmed-real'] !== true) {
      console.error('refusing SQL without --owner-confirmed-real: ' +
        'owner must confirm these are real sellers who consented');
      process.exit(3);
    }
    if (errors.length) {
      console.error('refusing SQL: fix invalid rows first');
      process.exit(3);
    }
    writeFileSync(args['out-sql'], importSql(valid, Date.now()));
    sqlWritten = args['out-sql'];
  }
  console.log(JSON.stringify({
    total: Array.isArray(rows) ? rows.length : 0,
    valid: valid.length, invalid: errors.length, errors,
    sql_written: sqlWritten, executed: false,
  }, null, 2));
  if (errors.length) process.exitCode = 1;
}
