// Scheduled price-drop execution + favoriter price-drop alerts
// (2026-12-29 lane B). Gap this closes: web + mobile let a seller
// schedule an automatic price drop (PUT /listings/:id/
// price-drop-schedule) and the store, label, notification template,
// price_alerts preference, notification icons and the price-drop
// digest all existed -- but nothing ever executed a due schedule
// and nothing ever emitted a price_drop notification, so the
// feature silently did nothing and the digest aggregated zero rows
// forever. This sweep is the missing producer, wired hourly from
// the cron handler next to runPriceDropDigest, and the same
// notifyPriceDrop helper is called from the manual listing-edit
// path when a seller lowers a price by >= 1%.
//
// Rules: one drop per interval (no catch-up burst after downtime:
// next_drop_at advances from now, mirroring resume semantics);
// never below the seller floor; reaching the floor completes the
// schedule; a sold/deleted/rejected/hidden listing pauses it; an
// expired/paused listing (24h renewal cycle) defers 6h instead of
// pausing, so a renewed listing still gets its drop the same day.
// Country isolation: schedule, listing, favorites and recipients
// must all share one country_code; blocked (either direction),
// hidden-listing and seller recipients are excluded, and
// notifyUser still applies prefs/mutes/caps. Direct classifieds
// only: information + link, no payment/escrow/shipping/guarantee.
import { minorToMajor } from './currency.mjs';
export const PRICE_DROP_SWEEP_LIMIT = 200;
export const PRICE_DROP_NOTIFY_LIMIT = 500;
export const PRICE_DROP_DEFER_MS = 6 * 3_600_000;
const DAY_MS = 86_400_000;

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function cleanId(v) {
  return typeof v === 'string' && v.trim() && v.length <= 200 &&
    !/[\s\u0000-\u001f\u007f]/.test(v) ? v : null;
}
function intIn(v, lo, hi) {
  return typeof v === 'number' && Number.isInteger(v) &&
    v >= lo && v <= hi ? v : null;
}
function changesOf(res) {
  const n = isObj(res) && isObj(res.meta) ? res.meta.changes : null;
  return typeof n === 'number' && Number.isFinite(n) ? n : -1;
}
function rowsOf(res) {
  return isObj(res) && Array.isArray(res.results)
    ? res.results.filter(isObj) : [];
}

/** Next price for one scheduled step, or null when no drop is due
 *  (already at/below floor). Pure; minor units throughout. */
export function nextScheduledPrice(priceMinor, pct, floorMinor) {
  const price = intIn(priceMinor, 1, 100000000000000);
  const p = intIn(pct, 1, 30);
  const floor = intIn(floorMinor, 1, 100000000000000);
  if (price === null || p === null || floor === null) return null;
  if (price <= floor) return null;
  let next = Math.max(floor, Math.floor(price * (100 - p) / 100));
  // Tiny prices can round back to themselves; one minor unit down
  // (still >= floor) keeps the schedule honest instead of spinning.
  if (next >= price) next = Math.max(floor, price - 1);
  return next < price ? next : null;
}

/** Whole-percent drop, 0 when the move is not a real >=1% drop. */
export function priceDropPct(oldMinor, newMinor) {
  const oldP = intIn(oldMinor, 1, 100000000000000);
  const newP = intIn(newMinor, 1, 100000000000000);
  if (oldP === null || newP === null || newP >= oldP) return 0;
  if ((oldP - newP) * 100 < oldP) return 0; // under 1%: edit noise
  return Math.max(1, Math.round((1 - newP / oldP) * 100));
}

function dedupeKey(userId, listingId, newMinor) {
  const raw = `price_drop:${userId}:${listingId}:${newMinor}`;
  if (raw.length <= 190) return raw;
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= BigInt(raw.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return `price_drop:${h.toString(16).padStart(16, '0')}:${newMinor}`;
}

/** Notify same-country favoriters of a real price drop. The notify
 *  function is injected (notifyUser in production) so prefs, mutes,
 *  caps, push and the opt-in email channel all apply unchanged.
 *  Returns honest counts; never throws. */
export async function notifyPriceDrop(db, notify, input) {
  const out = { sent: 0, duplicates: 0, skipped: 0,
    target_sent: 0, target_duplicates: 0, target_skipped: 0 };
  try {
    if (!db || typeof notify !== 'function' || !isObj(input)) return out;
    const listingId = cleanId(input.listingId);
    const sellerId = cleanId(input.sellerId);
    const country = typeof input.country === 'string' &&
      /^[A-Z]{2}$/.test(input.country) ? input.country : null;
    const pct = priceDropPct(input.oldMinor, input.newMinor);
    const isDrop = Number.isInteger(input.oldMinor) &&
      Number.isInteger(input.newMinor) &&
      input.newMinor > 0 && input.newMinor < input.oldMinor;
    if (!listingId || !sellerId || !country || !isDrop) return out;
    const title = typeof input.title === 'string'
      ? input.title.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80)
      : '';
    const currency = typeof input.currency === 'string' &&
      /^[A-Z]{3}$/.test(input.currency) ? input.currency : null;
    // Target-price alerts fire on ANY crossing drop (even <1%);
    // favoriter price_drop notices keep the >=1% law below.
    await notifyTargetPriceAlerts(db, notify, {
      listingId, sellerId, country, title, currency,
      oldMinor: input.oldMinor, newMinor: input.newMinor,
    }, out);
    if (pct === 0) return out;
    const found = await db.prepare(
      'SELECT f.user_id AS user_id FROM favorites f ' +
      'JOIN users u ON u.id = f.user_id AND u.country_code = f.country_code ' +
      "WHERE f.listing_id = ? AND f.country_code = ? AND f.user_id <> ? " +
      "AND u.status = 'active' AND u.deleted_at IS NULL " +
      'AND NOT EXISTS (SELECT 1 FROM hidden_listings h ' +
      'WHERE h.user_id = f.user_id AND h.listing_id = f.listing_id ' +
      'AND h.country_code = f.country_code) ' +
      'AND NOT EXISTS (SELECT 1 FROM blocks b ' +
      'WHERE b.country_code = f.country_code AND ' +
      '((b.blocker_id = f.user_id AND b.blocked_id = ?) OR ' +
      '(b.blocker_id = ? AND b.blocked_id = f.user_id))) ' +
      'ORDER BY f.created_at ASC, f.user_id ASC LIMIT ?',
    ).bind(listingId, country, sellerId, sellerId, sellerId,
      PRICE_DROP_NOTIFY_LIMIT).all();
    for (const row of rowsOf(found)) {
      const userId = cleanId(row.user_id);
      if (!userId) { out.skipped += 1; continue; }
      const result = await notify({
        userId,
        country,
        kind: 'price_drop',
        category: 'price_alerts',
        params: {
          listing_id: listingId,
          seller_id: sellerId,
          title,
          pct,
          old_price: minorToMajor(input.oldMinor, currency ?? country),
          new_price: minorToMajor(input.newMinor, currency ?? country),
          ...(currency ? { currency_code: currency } : {}),
        },
        deepLink: `/listing/${listingId}`,
        dedupeKey: dedupeKey(userId, listingId, input.newMinor),
      }).catch(() => null);
      const status = isObj(result) ? result.status : null;
      if (status === 'sent') out.sent += 1;
      else if (status === 'duplicate') out.duplicates += 1;
      else out.skipped += 1;
    }
  } catch { out.skipped += 1; }
  return out;
}


/** One-shot target-price alerts (S14): price_alerts + watches with a
 *  target at/above the new price (and below the old price, i.e. this
 *  drop crossed it) notify exactly once. The claim is atomic
 *  (triggered_at NULL -> now, migration 0059); a transient cap skip
 *  releases the claim so a later drop retries, while pref/mute skips
 *  are the user's own choice and consume the alert. Pre-0059 rows
 *  fall back to the dedupe key alone. Same country/block/hidden/
 *  seller exclusions as favoriter notices. Never throws. */
async function notifyTargetPriceAlerts(db, notify, input, out) {
  const { listingId, sellerId, country, title, currency,
    oldMinor, newMinor } = input;
  for (const table of ['price_alerts', 'watches']) {
    let rows = [];
    const activeClause = table === 'watches' ? 'AND a.active = 1 ' : '';
    const baseSql =
      `SELECT a.id AS alert_id, a.user_id AS user_id, ` +
      `a.target_price_minor AS target_minor FROM ${table} a ` +
      'JOIN users u ON u.id = a.user_id AND u.country_code = a.country_code ' +
      'WHERE a.listing_id = ? AND a.country_code = ? AND a.user_id <> ? ' +
      activeClause +
      'AND a.target_price_minor IS NOT NULL ' +
      'AND a.target_price_minor >= ? AND a.target_price_minor < ? ' +
      "AND u.status = 'active' AND u.deleted_at IS NULL " +
      'AND NOT EXISTS (SELECT 1 FROM hidden_listings h ' +
      'WHERE h.user_id = a.user_id AND h.listing_id = a.listing_id ' +
      'AND h.country_code = a.country_code) ' +
      'AND NOT EXISTS (SELECT 1 FROM blocks b ' +
      'WHERE b.country_code = a.country_code AND ' +
      '((b.blocker_id = a.user_id AND b.blocked_id = ?) OR ' +
      '(b.blocker_id = ? AND b.blocked_id = a.user_id))) ' +
      'ORDER BY a.created_at ASC, a.id ASC LIMIT ?';
    try {
      const found = await db.prepare(
        baseSql.replace('ORDER BY',
          'AND a.triggered_at IS NULL ORDER BY'),
      ).bind(listingId, country, sellerId, newMinor, oldMinor,
        sellerId, sellerId, PRICE_DROP_NOTIFY_LIMIT).all();
      rows = rowsOf(found);
    } catch {
      try {
        const found = await db.prepare(baseSql)
          .bind(listingId, country, sellerId, newMinor, oldMinor,
            sellerId, sellerId, PRICE_DROP_NOTIFY_LIMIT).all();
        rows = rowsOf(found);
      } catch { continue; }
    }
    for (const row of rows) {
      const userId = cleanId(row.user_id);
      const alertId = cleanId(row.alert_id);
      const target = intIn(row.target_minor, 1, 100000000000000);
      if (!userId || !alertId || target === null) {
        out.target_skipped += 1;
        continue;
      }
      // Atomic one-shot claim; a lost race means another drop path
      // already notified this alert.
      let claimed = true;
      try {
        const res = await db.prepare(
          `UPDATE ${table} SET triggered_at = ?, updated_at = ? ` +
          'WHERE id = ? AND country_code = ? AND triggered_at IS NULL',
        ).bind(Date.now(), Date.now(), alertId, country).run();
        claimed = changesOf(res) > 0;
      } catch { claimed = true; /* pre-0059: dedupe key guards */ }
      if (!claimed) { out.target_duplicates += 1; continue; }
      const result = await notify({
        userId,
        country,
        kind: 'price_alert',
        category: 'price_alerts',
        params: {
          listing_id: listingId,
          seller_id: sellerId,
          title,
          pct: Math.max(1, Math.round((1 - newMinor / oldMinor) * 100)),
          old_price: minorToMajor(oldMinor, currency ?? country),
          new_price: minorToMajor(newMinor, currency ?? country),
          target_price: minorToMajor(target, currency ?? country),
          ...(currency ? { currency_code: currency } : {}),
        },
        deepLink: `/listing/${listingId}`,
        dedupeKey: `price_alert:${table}:${alertId}:${target}`,
      }).catch(() => null);
      const status = isObj(result) ? result.status : null;
      if (status === 'sent') out.target_sent += 1;
      else if (status === 'duplicate') out.target_duplicates += 1;
      else {
        out.target_skipped += 1;
        if (status === 'skipped_cap') {
          // Transient: release the claim for a later retry.
          try {
            await db.prepare(
              `UPDATE ${table} SET triggered_at = NULL ` +
              'WHERE id = ? AND country_code = ?',
            ).bind(alertId, country).run();
          } catch { /* pre-0059 */ }
        }
      }
    }
  }
}

function parseDrops(json) {
  if (typeof json !== 'string' || json.length > 65536) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter(isObj).slice(-99) : [];
  } catch { return []; }
}

/** Apply every due schedule once (bounded). Fail-soft: a missing
 *  table/column (pre-migration DB) reports zeros, never throws. */
export async function runPriceDropSweep(db, notify, now = Date.now()) {
  const out = {
    due: 0, dropped: 0, completed: 0, paused: 0, deferred: 0,
    notified: 0, skipped: 0,
  };
  try {
    if (!db || typeof notify !== 'function' ||
        typeof now !== 'number' || !Number.isFinite(now)) return out;
    const found = await db.prepare(
      'SELECT s.id AS schedule_id, s.country_code AS country_code, ' +
      's.listing_id AS listing_id, s.user_id AS user_id, s.pct AS pct, ' +
      's.interval_days AS interval_days, ' +
      's.floor_price_minor AS floor_price_minor, ' +
      's.next_drop_at AS next_drop_at, s.drops_json AS drops_json, ' +
      'l.seller_id AS seller_id, l.country_code AS listing_country, ' +
      'l.title AS title, l.price_minor AS price_minor, ' +
      'l.price_type AS price_type, l.currency_code AS currency_code, ' +
      'l.status AS listing_status, l.deleted_at AS deleted_at, ' +
      'l.expires_at AS expires_at ' +
      'FROM price_drop_schedules s ' +
      'LEFT JOIN listings l ON l.id = s.listing_id ' +
      "WHERE s.status = 'active' AND s.next_drop_at IS NOT NULL " +
      'AND s.next_drop_at <= ? ' +
      'ORDER BY s.next_drop_at ASC, s.id ASC LIMIT ?',
    ).bind(now, PRICE_DROP_SWEEP_LIMIT).all();
    const due = rowsOf(found);
    out.due = due.length;
    for (const row of due) {
      try {
        await applySchedule(db, notify, row, now, out);
      } catch { out.skipped += 1; }
    }
  } catch { /* pre-migration DB: zeros, cron stays healthy */ }
  return out;
}

async function applySchedule(db, notify, row, now, out) {
  const scheduleId = cleanId(row.schedule_id);
  const listingId = cleanId(row.listing_id);
  const userId = cleanId(row.user_id);
  const country = typeof row.country_code === 'string' &&
    /^[A-Z]{2}$/.test(row.country_code) ? row.country_code : null;
  const pct = intIn(row.pct, 1, 30);
  const interval = intIn(row.interval_days, 1, 30);
  const floor = intIn(row.floor_price_minor, 1, 100000000000000);
  const nextDropAt = intIn(row.next_drop_at, 0, 8640000000000000);
  if (!scheduleId || !listingId || !userId || !country ||
      pct === null || interval === null || floor === null ||
      nextDropAt === null || nextDropAt > now) {
    out.skipped += 1;
    return;
  }
  const pause = async (reason) => {
    const res = await db.prepare(
      "UPDATE price_drop_schedules SET status = 'paused', " +
      'pause_reason = ?, updated_at = ? WHERE id = ? ' +
      "AND country_code = ? AND status = 'active' AND next_drop_at = ?",
    ).bind(reason, now, scheduleId, country, nextDropAt).run();
    if (changesOf(res) > 0) out.paused += 1;
    else out.skipped += 1;
  };
  // Identity/isolation first: a schedule whose listing moved country
  // or owner (or vanished) must never move a price.
  if (row.listing_country !== country || row.seller_id !== userId) {
    await pause('listing_missing');
    return;
  }
  const status = row.listing_status;
  if (row.deleted_at !== null || status === 'sold' ||
      status === 'deleted' || status === 'rejected' ||
      status === 'hidden' || status === 'draft' ||
      status === 'pending_review') {
    await pause('listing_not_active');
    return;
  }
  const expired = typeof row.expires_at === 'number' &&
    row.expires_at <= now;
  if (status !== 'active' || expired) {
    // 24h renewal cycle: defer, do not kill the seller's schedule.
    const res = await db.prepare(
      'UPDATE price_drop_schedules SET next_drop_at = ?, ' +
      'updated_at = ? WHERE id = ? AND country_code = ? ' +
      "AND status = 'active' AND next_drop_at = ?",
    ).bind(now + PRICE_DROP_DEFER_MS, now, scheduleId, country,
      nextDropAt).run();
    if (changesOf(res) > 0) out.deferred += 1;
    else out.skipped += 1;
    return;
  }
  if (row.price_type !== 'fixed' && row.price_type !== 'negotiable') {
    await pause('listing_not_active');
    return;
  }
  const oldMinor = intIn(row.price_minor, 1, 100000000000000);
  if (oldMinor === null) { await pause('listing_not_active'); return; }
  const newMinor = nextScheduledPrice(oldMinor, pct, floor);
  if (newMinor === null) {
    // Already at/below the floor (manual edit beat the schedule).
    const res = await db.prepare(
      "UPDATE price_drop_schedules SET status = 'completed', " +
      'next_drop_at = NULL, updated_at = ? WHERE id = ? ' +
      "AND country_code = ? AND status = 'active' AND next_drop_at = ?",
    ).bind(now, scheduleId, country, nextDropAt).run();
    if (changesOf(res) > 0) out.completed += 1;
    else out.skipped += 1;
    return;
  }
  const drops = [...parseDrops(row.drops_json), {
    at: now, old_price_minor: oldMinor, new_price_minor: newMinor, pct,
  }];
  const done = newMinor <= floor;
  const listingStmt = db.prepare(
    'UPDATE listings SET price_minor = ?, price_updated_at = ?, ' +
    'version = version + 1, updated_at = ? WHERE id = ? ' +
    'AND country_code = ? AND seller_id = ? AND price_minor = ? ' +
    "AND status = 'active' AND deleted_at IS NULL " +
    'AND (expires_at IS NULL OR expires_at > ?)',
  ).bind(newMinor, now, now, listingId, country, userId, oldMinor, now);
  const scheduleStmt = db.prepare(
    'UPDATE price_drop_schedules SET status = ?, next_drop_at = ?, ' +
    'drops_json = ?, updated_at = ? WHERE id = ? ' +
    "AND country_code = ? AND status = 'active' AND next_drop_at = ?",
  ).bind(done ? 'completed' : 'active',
    done ? null : now + interval * DAY_MS,
    JSON.stringify(drops), now, scheduleId, country, nextDropAt);
  let listingChanges = -1;
  if (typeof db.batch === 'function') {
    const results = await db.batch([listingStmt, scheduleStmt]);
    listingChanges = Array.isArray(results)
      ? changesOf(results[0]) : -1;
  } else {
    listingChanges = changesOf(await listingStmt.run());
    if (listingChanges > 0) await scheduleStmt.run();
  }
  if (listingChanges <= 0) { out.skipped += 1; return; }
  out.dropped += 1;
  if (done) out.completed += 1;
  const notified = await notifyPriceDrop(db, notify, {
    listingId, sellerId: userId, country,
    title: row.title, oldMinor, newMinor,
    currency: row.currency_code,
  });
  out.notified += notified.sent + (notified.target_sent ?? 0);
}
