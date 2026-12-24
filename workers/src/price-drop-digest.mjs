// Aggregated price-drop alerts for Workers/D1 (parity with backend
// price_drop_digest.py, PR #532). Pure aggregation + one bounded
// sweep with the notify function injected, so wiring stays a
// one-line call from the cron handler:
//   await runPriceDropDigest(db, (input) => notifyUser(env, db, input), now)
// and the template a one-line spread into BUILTIN_TEMPLATES:
//   price_drop_digest: PRICE_DROP_DIGEST_TEMPLATES,
// Gap this closes: on D1 every price_drop / price_alert row is its
// own immediate push; a user watching many listings in a repricing
// wave gets a burst and no summary. When >= MIN_DROPS distinct
// listings dropped in 24 hours for one (user, country), send ONE
// summary (kind price_drop_digest, category digest so the 2/day +
// 5/week digest caps and prefs apply, dedupe per user/country/day).
// Immediate per-drop pushes are unchanged: aggregation is the
// summary layer, never a replacement that could delay a
// target-price alert the user explicitly asked for.
// Country isolation: rows group by their stamped country_code;
// rows without a valid 2-letter stamp are ignored, never guessed
// into a market. Direct classifieds only: information + link to
// /notifications; no payment/escrow/shipping/guarantee.
export const PRICE_DROP_MIN_DROPS = 3;
export const PRICE_DROP_WINDOW_HOURS = 24;
export const PRICE_DROP_MAX_ROWS = 20000;
export const PRICE_DROP_MAX_USERS_PER_SWEEP = 200;
export const PRICE_DROP_KINDS = ['price_drop', 'price_alert'];
const FUTURE_SKEW_MS = 300_000;
const HOUR_MS = 3_600_000;

// Wording identical to backend notification_i18n.py (#532), 6
// locales. i18n-data: template table, rendered via BUILTIN_TEMPLATES
// {param} substitution, never raw UI copy.
export const PRICE_DROP_DIGEST_TEMPLATES = { // i18n-data
  ar: ['💸 {count} من إعلاناتك المتابَعة انخفض سعرها', 'أكبر تخفيض -{top_pct}% خلال آخر ٢٤ ساعة — راجعها قبل أن تُباع'],
  en: ['💸 {count} of your watched listings dropped in price', 'Biggest drop -{top_pct}% in the last 24 hours — check them before they sell'],
  ur: ['💸 آپ کے دیکھے گئے {count} اشتہارات کی قیمت کم ہوئی', 'پچھلے 24 گھنٹوں میں سب سے بڑی کمی -{top_pct}% — بکنے سے پہلے دیکھ لیں'],
  hi: ['💸 आपके देखे गए {count} विज्ञापनों की कीमत घटी', 'पिछले 24 घंटों में सबसे बड़ी गिरावट -{top_pct}% — बिकने से पहले देखें'],
  bn: ['💸 আপনার দেখা {count}টি বিজ্ঞাপনের দাম কমেছে', 'গত ২৪ ঘণ্টায় সবচেয়ে বড় কমতি -{top_pct}% — বিক্রি হওয়ার আগে দেখুন'],
  fr: ['💸 {count} de vos annonces suivies ont baissé de prix', "Plus forte baisse -{top_pct} % sur 24 h — consultez-les avant qu'elles ne partent"],
};

function paramsOf(row) {
  if (row.params && typeof row.params === 'object' &&
      !Array.isArray(row.params)) return row.params;
  if (row.data && typeof row.data === 'object' &&
      !Array.isArray(row.data)) return row.data;
  if (typeof row.params_json === 'string' &&
      row.params_json.length <= 8192) {
    try {
      const parsed = JSON.parse(row.params_json);
      if (parsed && typeof parsed === 'object' &&
          !Array.isArray(parsed)) return parsed;
    } catch { /* malformed params: row still counts, pct unknown */ }
  }
  return {};
}

function listingOf(row, params) {
  const direct = params.listing_id ?? row.entity_id;
  if (typeof direct === 'string' && direct.trim()) {
    return direct.trim().slice(0, 200);
  }
  if (typeof direct === 'number' && Number.isFinite(direct)) {
    return String(direct);
  }
  // D1 rows may carry the listing only in the deep link.
  if (typeof row.deep_link === 'string') {
    const m = row.deep_link.match(/\/listings?\/([A-Za-z0-9_-]{1,200})/);
    if (m) return m[1];
  }
  return '';
}

function pctOf(params) {
  const oldRaw = params.old_price;
  const newRaw = params.new_price;
  if (typeof oldRaw === 'boolean' || typeof newRaw === 'boolean' ||
      oldRaw == null || newRaw == null) return null;
  const oldPrice = Number(oldRaw);
  const newPrice = Number(newRaw);
  if (!Number.isFinite(oldPrice) || !Number.isFinite(newPrice) ||
      oldPrice <= 0 || newPrice <= 0 || newPrice >= oldPrice) {
    return null;
  }
  return Math.round((1 - newPrice / oldPrice) * 100);
}

/** Notification rows -> per-(user, country) summaries. Pure.
 *  Distinct listings only (same listing dropping twice counts once,
 *  keeping its biggest drop); malformed rows, foreign kinds, rows
 *  without a country stamp, and rows outside the 24-hour window
 *  (when now + a numeric epoch-ms created_at are present) drop. */
export function aggregatePriceDrops(rows, now, minDrops) {
  const min = Math.max(1, Math.trunc(minDrops) || PRICE_DROP_MIN_DROPS);
  const windowMs = PRICE_DROP_WINDOW_HOURS * HOUR_MS;
  const groups = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const kind = row.kind ?? row.type;
    if (!PRICE_DROP_KINDS.includes(kind)) continue;
    const uid = String(row.user_id ?? '').trim();
    const cc = String(row.country_code ?? '').trim().toUpperCase();
    if (!uid || uid.length > 200 || !/^[A-Z]{2}$/.test(cc)) continue;
    if (typeof now === 'number' && Number.isFinite(now) &&
        typeof row.created_at === 'number' &&
        Number.isFinite(row.created_at) &&
        (row.created_at < now - windowMs ||
         row.created_at > now + FUTURE_SKEW_MS)) continue;
    const params = paramsOf(row);
    const listing = listingOf(row, params);
    if (!listing) continue;
    const key = `${uid}|${cc}`;
    if (!groups.has(key)) groups.set(key, new Map());
    const bucket = groups.get(key);
    const pct = pctOf(params);
    const prev = bucket.get(listing);
    if (prev === undefined || (pct ?? 0) > (prev ?? 0)) {
      bucket.set(listing, pct);
    }
  }
  const out = [];
  for (const [key, listings] of groups) {
    if (listings.size < min) continue;
    const [userId, countryCode] = key.split('|');
    const pcts = [...listings.values()].filter((p) => p !== null);
    out.push({
      user_id: userId, country_code: countryCode,
      count: listings.size,
      top_pct: pcts.length ? Math.max(...pcts) : 0,
      listing_ids: [...listings.keys()].sort(),
    });
  }
  out.sort((a, b) => b.count - a.count || b.top_pct - a.top_pct ||
    (a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0) ||
    (a.country_code < b.country_code ? -1 : 1));
  return out;
}

/** UTC day key, backend parity (price_drop_digest.py uses the UTC
 *  date); one digest per user/country/day. */
export function priceDropDigestDedupeKey(userId, countryCode, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  return `price_drop_digest:${userId}:${countryCode}:${day}`;
}

/** Hourly sweep over one D1 database. notify(input) is injected
 *  (notifyUser in production) and must resolve to {status} or a
 *  status string; only 'sent' counts. Bounded: <= 20000 rows read,
 *  <= 200 digests per sweep. Fail-soft: a missing table/index on a
 *  partial deploy returns 0 instead of throwing into the cron. */
export async function runPriceDropDigest(db, notify, now, options) {
  const at = typeof now === 'number' && Number.isFinite(now)
    ? now : Date.now();
  const limit = Math.max(0, Math.trunc(options?.limit) ||
    PRICE_DROP_MAX_USERS_PER_SWEEP);
  if (!db || typeof db.prepare !== 'function' ||
      typeof notify !== 'function' || limit === 0) return 0;
  let rows;
  try {
    const res = await db.prepare(
      'SELECT user_id, country_code, kind, params_json, deep_link, ' +
      'created_at FROM notifications WHERE kind IN (?, ?) ' +
      'AND created_at >= ? ORDER BY created_at DESC LIMIT ?',
    ).bind(PRICE_DROP_KINDS[0], PRICE_DROP_KINDS[1],
      at - PRICE_DROP_WINDOW_HOURS * HOUR_MS,
      PRICE_DROP_MAX_ROWS).all();
    rows = res && Array.isArray(res.results) ? res.results : [];
  } catch {
    return 0; // partial deploy: never break the cron tick
  }
  let sent = 0;
  for (const summary of aggregatePriceDrops(rows, at)) {
    if (sent >= limit) break;
    const dedupeKey = priceDropDigestDedupeKey(
      summary.user_id, summary.country_code, at);
    try {
      const existing = await db.prepare(
        'SELECT 1 AS x FROM notifications WHERE user_id = ? ' +
        'AND dedupe_key = ? LIMIT 1',
      ).bind(summary.user_id, dedupeKey).first();
      if (existing) continue;
      const result = await notify({
        userId: summary.user_id, country: summary.country_code,
        kind: 'price_drop_digest', category: 'digest',
        params: {
          count: summary.count, top_pct: summary.top_pct,
          listing_ids: summary.listing_ids.slice(0, 20),
        },
        deepLink: '/notifications', dedupeKey,
      });
      const status = typeof result === 'string' ? result
        : result?.status;
      if (status === 'sent') sent += 1;
    } catch { /* one user failing never blocks the rest */ }
  }
  return sent;
}
