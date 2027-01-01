// Labeled sample-listing seed generator (2027-01-01).
//
// This script NEVER connects to a database and NEVER executes SQL.
// It only writes a reviewed .sql file. Production use additionally
// requires the owner's explicit final approval phrase in the env,
// and even then a human runs the file through the normal deploy
// path (staging first). Sample rows are is_demo=1, owned by one
// clearly named sample account per country, with no phone, no
// trust badges, illustrative prices, and original text only.
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const FINAL_APPROVAL_PHRASE = 'أوافق على زرع العينات في الإنتاج';
export const COUNTRIES = {
  SA: 'SAR', AE: 'AED', KW: 'KWD', QA: 'QAR', BH: 'BHD', OM: 'OMR', EG: 'EGP',
};

// Original sample content (no copied listings, no photos claimed).
// priceMinor is illustrative only and the description says so.
export const SAMPLES = [
  ['cars', 'sample-car', 'عيّنة: سيارة عائلية للعرض', 4500000, 'used'],
  ['phones', 'sample-phone', 'عيّنة: هاتف ذكي للعرض', 180000, 'used'],
  ['realestate', 'sample-flat', 'عيّنة: شقة للعرض', 120000, 'used'],
  ['furniture', 'sample-sofa', 'عيّنة: كنبة مجلس للعرض', 90000, 'used'],
  ['electronics', 'sample-laptop', 'عيّنة: لابتوب للعرض', 220000, 'used'],
  ['jobs', 'sample-job', 'عيّنة: وظيفة للعرض', null, null],
  ['services', 'sample-service', 'عيّنة: خدمة صيانة للعرض', 15000, null],
  ['personal', 'sample-fashion', 'عيّنة: قطعة أزياء للعرض', 12000, 'new'],
  ['kids', 'sample-kids', 'عيّنة: مستلزمات أطفال للعرض', 8000, 'new'],
  ['games', 'sample-game', 'عيّنة: لعبة إلكترونية للعرض', 20000, 'used'],
  ['sports', 'sample-bike', 'عيّنة: دراجة رياضية للعرض', 60000, 'used'],
  ['all', 'sample-misc', 'عيّنة: غرض متنوع للعرض', 5000, 'used'],
];

const q = (s) => `'${String(s).replaceAll("'", "''")}'`;

export function assertTargetAllowed(target, env = process.env) {
  if (target === 'local' || target === 'staging') return target;
  if (target === 'production') {
    if (env.SAMPLE_SEED_FINAL_APPROVAL !== FINAL_APPROVAL_PHRASE) {
      throw new Error(
        'refusing production sample seed without explicit final owner approval ' +
        '(SAMPLE_SEED_FINAL_APPROVAL must equal the exact approval phrase)');
    }
    return target;
  }
  throw new Error(`unknown target ${target}; use local|staging|production`);
}

export function seedSql(country, now = Date.now()) {
  const cc = String(country || '').toUpperCase();
  if (!COUNTRIES[cc]) throw new Error(`unsupported country ${country}`);
  const seller = `sample-seller-${cc.toLowerCase()}`;
  const expires = now + 30 * 24 * 3600 * 1000;
  const lines = [
    `-- Shaary labeled samples for ${cc}; is_demo=1; no phone; not for sale.`,
    `INSERT OR IGNORE INTO users (id, country_code, display_name, email, phone_e164, locale, role, status, profile_json, created_at, updated_at)`,
    `VALUES (${q(seller)}, ${q(cc)}, 'شاري — إعلانات عيّنة', NULL, NULL, 'ar', 'user', 'active', '{"sample":true,"not_for_sale":true}', ${now}, ${now});`,
  ];
  for (const [cat, slug, title, price, condition] of SAMPLES) {
    const desc = 'إعلان عيّنة للعرض فقط — ليست للبيع ولا يوجد بائع أو رقم تواصل. السعر توضيحي. انشر إعلانك الحقيقي مجانًا.';
    lines.push(
      `INSERT OR IGNORE INTO listings (id, country_code, seller_id, category_id, city_id, slug, title, description, title_norm, desc_norm, price_minor, currency_code, price_type, condition, status, attrs_json, is_demo, published_at, expires_at, created_at, updated_at)`,
      `SELECT ${q(`sample-${cc.toLowerCase()}-${slug}`)}, ${q(cc)}, ${q(seller)}, c.id,`,
      `  (SELECT id FROM locations WHERE country_code=${q(cc)} AND level='adm2' AND is_active=1 ORDER BY sort_order LIMIT 1),`,
      `  ${q(slug)}, ${q(title)}, ${q(desc)}, ${q(title)}, ${q(desc)},`,
      `  ${price === null ? 'NULL' : price}, ${q(COUNTRIES[cc])}, 'fixed', ${condition ? q(condition) : 'NULL'}, 'active', '{"sample":true}', 1, ${now}, ${expires}, ${now}, ${now}`,
      `FROM categories c WHERE c.country_code=${q(cc)} AND c.slug=${q(cat)} AND c.is_active=1;`,
    );
  }
  return lines.join('\n') + '\n';
}

// Retire samples once real supply exists. The UPDATE is inert until
// the real (is_demo=0) active count in the country reaches the
// threshold, so it is safe to schedule/run repeatedly.
export function retireSql(country, threshold = 10, now = Date.now()) {
  const cc = String(country || '').toUpperCase();
  if (!COUNTRIES[cc]) throw new Error(`unsupported country ${country}`);
  const n = Number(threshold);
  if (!Number.isInteger(n) || n < 1) throw new Error('threshold must be a positive integer');
  return [
    `-- Retire ${cc} samples once >= ${n} real active listings exist.`,
    `UPDATE listings SET status='deleted', deleted_at=${now}, version=version+1, updated_at=${now}`,
    `WHERE country_code=${q(cc)} AND is_demo=1 AND deleted_at IS NULL`,
    `  AND (SELECT COUNT(*) FROM listings r WHERE r.country_code=${q(cc)}`,
    `       AND r.is_demo=0 AND r.status='active' AND r.deleted_at IS NULL) >= ${n};`,
    '',
  ].join('\n');
}

function main(argv) {
  const args = Object.fromEntries(argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }));
  const target = assertTargetAllowed(args.target || 'local');
  const country = args.country || 'SA';
  const sql = args.mode === 'retire'
    ? retireSql(country, Number(args.threshold || 10))
    : seedSql(country);
  const out = args.out || `sample-seed-${target}-${country.toLowerCase()}.sql`;
  writeFileSync(out, sql);
  console.log(`wrote ${out} (target=${target}, country=${country}); nothing was executed`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv);
