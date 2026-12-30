#!/usr/bin/env node
// S31 market counts + liquidity gate (U-079/U-080).
//
// Counts REAL market only, on a LOCAL SQLite copy (plain file path;
// no connection string handling, so it cannot be pointed at a live
// database by accident -- same law as s25/data-quality.mjs):
// active, unexpired, non-deleted listings with is_demo=0 whose
// seller is active, non-deleted and not a seed/demo account.
// Demo/seed rows are counted separately and NEVER toward liquidity:
// no fake sellers, no demo presented as real.
//
//   node market-liquidity.mjs --db copy.sqlite \
//     [--thresholds thresholds.json --owner-agreed]
//
// Thresholds below are PROPOSED, not agreed: without
// --owner-agreed (owner + thresholds file he approved) the verdict
// is BLOCKED_OWNER_THRESHOLD even if counts look sufficient.
// Marketing spend is allowed only on verdict PASS.
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export const PROPOSED_THRESHOLDS = {
  EG: { real_sellers: 50, real_listings: 200, cities: 3,
    categories: 4, photo_coverage: 0.8 },
  SA: { real_sellers: 50, real_listings: 200, cities: 3,
    categories: 4, photo_coverage: 0.8 },
};

const SEED_SELLER = `(
  lower(COALESCE(u.email,'')) LIKE '%@seed.%' OR
  lower(u.id) LIKE 'seed-%' OR
  COALESCE(u.profile_json,'') LIKE '%"is_seed":true%' OR
  COALESCE(u.profile_json,'') LIKE '%"is_seed": true%')`;

function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all()
    .some((r) => r.name === column);
}

export function marketReport(db, now = Date.now()) {
  const demoCol = hasColumn(db, 'listings', 'is_demo');
  const demoPred = demoCol ? 'AND COALESCE(l.is_demo,0) = 0' : '';
  const realWhere = `
    l.status = 'active' AND l.deleted_at IS NULL
    AND (l.expires_at IS NULL OR l.expires_at > ?)
    ${demoPred}
    AND u.status = 'active' AND u.deleted_at IS NULL
    AND NOT ${SEED_SELLER}`;
  const countries = db.prepare(
    'SELECT DISTINCT country_code AS cc FROM listings ' +
    'UNION SELECT DISTINCT country_code FROM users ORDER BY 1',
  ).all().map((r) => r.cc);
  const byCountry = {};
  for (const cc of countries) {
    const one = (sql, ...binds) => db.prepare(sql).get(...binds).n;
    const realListings = one(
      `SELECT COUNT(*) n FROM listings l JOIN users u
       ON u.id = l.seller_id WHERE l.country_code = ? AND ${realWhere}`,
      cc, now);
    const withPhotos = one(
      `SELECT COUNT(DISTINCT l.id) n FROM listings l
       JOIN users u ON u.id = l.seller_id
       JOIN media_assets m ON m.listing_id = l.id
         AND m.kind = 'image' AND m.deleted_at IS NULL
         AND m.status = 'ready'
       WHERE l.country_code = ? AND ${realWhere}`, cc, now);
    byCountry[cc] = {
      real_sellers: one(
        `SELECT COUNT(DISTINCT l.seller_id) n FROM listings l
         JOIN users u ON u.id = l.seller_id
         WHERE l.country_code = ? AND ${realWhere}`, cc, now),
      real_listings: realListings,
      listings_with_photos: withPhotos,
      photo_coverage: realListings === 0 ? 0
        : Math.round((withPhotos / realListings) * 1000) / 1000,
      photos: one(
        `SELECT COUNT(*) n FROM media_assets m
         JOIN listings l ON l.id = m.listing_id
         JOIN users u ON u.id = l.seller_id
         WHERE l.country_code = ? AND m.kind = 'image'
           AND m.deleted_at IS NULL AND m.status = 'ready'
           AND ${realWhere}`, cc, now),
      cities: one(
        `SELECT COUNT(DISTINCT l.city_id) n FROM listings l
         JOIN users u ON u.id = l.seller_id
         WHERE l.country_code = ? AND ${realWhere}`, cc, now),
      categories: one(
        `SELECT COUNT(DISTINCT l.category_id) n FROM listings l
         JOIN users u ON u.id = l.seller_id
         WHERE l.country_code = ? AND ${realWhere}`, cc, now),
      registered_users_real: one(
        `SELECT COUNT(*) n FROM users u WHERE u.country_code = ?
         AND u.deleted_at IS NULL AND NOT ${SEED_SELLER}`, cc),
      demo_or_seed_listings_excluded: demoCol ? one(
        `SELECT COUNT(*) n FROM listings l JOIN users u
         ON u.id = l.seller_id WHERE l.country_code = ?
         AND l.deleted_at IS NULL
         AND (COALESCE(l.is_demo,0) = 1 OR ${SEED_SELLER})`, cc)
        : null,
      by_city: db.prepare(
        `SELECT l.city_id AS city_id, COUNT(*) AS listings
         FROM listings l JOIN users u ON u.id = l.seller_id
         WHERE l.country_code = ? AND ${realWhere}
         GROUP BY l.city_id ORDER BY listings DESC LIMIT 20`,
      ).all(cc, now),
      by_category: db.prepare(
        `SELECT l.category_id AS category_id, COUNT(*) AS listings
         FROM listings l JOIN users u ON u.id = l.seller_id
         WHERE l.country_code = ? AND ${realWhere}
         GROUP BY l.category_id ORDER BY listings DESC LIMIT 20`,
      ).all(cc, now),
    };
  }
  return {
    generated_at: new Date(now).toISOString(),
    demo_column_present: demoCol,
    counts_are_provisional_without_demo_column: !demoCol,
    by_country: byCountry,
  };
}

export function evaluateLiquidity(report, thresholds, agreed) {
  const checks = {};
  let allPass = true;
  for (const [cc, t] of Object.entries(thresholds)) {
    const c = report.by_country[cc] ?? {
      real_sellers: 0, real_listings: 0, cities: 0,
      categories: 0, photo_coverage: 0 };
    checks[cc] = {};
    for (const key of ['real_sellers', 'real_listings', 'cities',
      'categories', 'photo_coverage']) {
      const pass = typeof c[key] === 'number' &&
        typeof t[key] === 'number' && c[key] >= t[key];
      checks[cc][key] = { actual: c[key] ?? 0,
        required: t[key], pass };
      if (!pass) allPass = false;
    }
  }
  const verdict = !agreed ? 'BLOCKED_OWNER_THRESHOLD'
    : allPass ? 'PASS' : 'FAIL_MARKET_NOT_LIQUID';
  return {
    verdict,
    marketing_spend_allowed: verdict === 'PASS',
    thresholds_agreed_by_owner: agreed === true,
    checks,
  };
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
  if (!args.db || !existsSync(args.db)) {
    console.error('usage: market-liquidity.mjs --db <local-copy.sqlite> ' +
      '[--thresholds file.json --owner-agreed]');
    process.exit(2);
  }
  const thresholds = args.thresholds
    ? JSON.parse(readFileSync(args.thresholds, 'utf8'))
    : PROPOSED_THRESHOLDS;
  const db = new DatabaseSync(args.db, { readOnly: true });
  const report = marketReport(db);
  console.log(JSON.stringify({
    report,
    liquidity: evaluateLiquidity(
      report, thresholds, args['owner-agreed'] === true),
    thresholds_used: thresholds,
    thresholds_are_proposed_not_agreed: !args.thresholds,
  }, null, 2));
}
