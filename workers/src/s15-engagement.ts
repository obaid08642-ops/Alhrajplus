// S15: buy-request match alerts, follow (seller/category/location)
// new-listing alerts, private favorite folders, real recently
// viewed, and listing compare (2-4, images/attrs, saved set).
//
// Fan-out law (no silent loss): every matched recipient is
// enqueued ONCE in s15_alert_queue (dedupe_key UNIQUE) by paging
// the full candidate set -- there is no 200-recipient slice and
// no 5000-candidate cliff on these paths. The queue drains in
// bounded batches at dispatch time and again from the cron sweep
// until every row is sent or honestly skipped (recipient/listing
// stopped qualifying). Re-activation/edit re-scans safely: the
// dedupe key makes a second alert for the same (ref, listing)
// impossible, while an edit that makes a listing match for the
// first time still alerts exactly once.
//
// All free: budget/price are match criteria only; no paid
// priority anywhere in buy/follow/compare/similar.
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { dbForCountry, normalizeArabic } from './logic.mjs';
import { publicListing } from './listings.mjs';
import { mediaPublicUrl } from './media.mjs';
import { isDemoListing } from './demo-guard.ts';
import {
  LISTING_COLUMNS, dbNotConfigured, isActor,
  listingNotFound, optionalActor, readBody, requireActor,
  resolveRequestCountry, type Actor,
} from './listings-routes.ts';

type Row = Record<string, unknown>;
const isPlainObj = (v: unknown): v is Row =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const BAD_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/;
const cleanId = (v: unknown): string | null =>
  typeof v === 'string' && v.length >= 1 && v.length <= 128 &&
  v !== '.' && v !== '..' && !/[\s/\\]/.test(v) && !BAD_CHARS.test(v)
    ? v : null;

// Malformed percent-encoding in a path id is the same family 404 as
// a missing id, never a URIError into the containment 500.
const safeDecodeId = (segment: string): string | null => {
  try { return cleanId(decodeURIComponent(segment)); } catch { return null; }
};
const safeRows = <T,>(v: unknown, cap = 10000): T[] =>
  Array.isArray(v) ? v.slice(0, cap) as T[] : [];
const changesOf = (res: unknown): number => {
  const meta = isPlainObj(res) ? res.meta : null;
  const n = isPlainObj(meta) ? meta.changes : null;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
};
const stripInvisible = (v: string): string =>
  v.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '');
const iso = (ms: number): string => new Date(ms).toISOString();
const validationError = (fields: string[]): Response =>
  errorJson(422, 'validation_error', 'validation_error', { fields });
const notFound = (what: string): Response =>
  errorJson(404, `${what}_not_found`, `${what}_not_found`);
const internalError = (): Response =>
  errorJson(500, 'internal_error', 'internal_error');

function paging(url: URL, defLimit = 24, maxLimit = 60):
  { limit: number; offset: number } | { error: Response } {
  const rawLimit = url.searchParams.get('limit');
  const rawOffset = url.searchParams.get('offset');
  const limit = rawLimit === null ? defLimit : Number(rawLimit);
  const offset = rawOffset === null ? 0 : Number(rawOffset);
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit ||
      !Number.isInteger(offset) || offset < 0 || offset > 100000) {
    return { error: validationError(['limit_offset']) };
  }
  return { limit, offset };
}

async function personalActor(
  request: Request, env: Env, url: URL, path: string,
): Promise<Actor | { error: Response }> {
  const actor = await requireActor(request, env, 'personal', path);
  if (!isActor(actor)) return actor;
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return { error: resolved.error };
  if (resolved.explicit && resolved.country !== actor.user.country_code) {
    return { error: errorJson(409, 'country_switch_required',
      'country_switch_required', {
        home_country: actor.user.country_code,
        requested_country: resolved.country,
      }) };
  }
  return actor;
}

// ---------------------------------------------------------------------------
// Full cards: publicListing + images + category/city names, batched.
// Similar/compare/recent/folders/favorites must never render a
// photo-less, city-less card when the data exists (06c P1).
// ---------------------------------------------------------------------------
export async function attachFullCards(
  env: Env, db: D1Database, country: string,
  cards: Array<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
  const ids = [...new Set(cards.map((c) => cleanId(c.id))
    .filter((v): v is string => v !== null))].slice(0, 100);
  if (!ids.length) return cards;
  // json_each: 100 ids + country = 101 binds > D1 cap; both reads
  // fail-soft, so a full 100-card page silently lost images/taxonomy.
  const idsJson = JSON.stringify(ids);
  const images = new Map<string, string[]>();
  const taxonomy = new Map<string, Row>();
  // Media + taxonomy are independent: run both batched queries in
  // parallel (browse now pays this on every page; sequential awaits
  // doubled the added latency). Each side stays fail-soft alone.
  // LIMIT bounds DB->Worker transfer to the 20-images-per-card cap
  // the loop below already enforces (ids <= 100).
  await Promise.all([
    (async () => {
      try {
        const media = await db.prepare(
          'SELECT listing_id, r2_key FROM media_assets ' +
          'WHERE country_code = ? AND listing_id IN (SELECT value FROM json_each(?)) ' +
          "AND kind = 'image' AND status = 'ready' AND deleted_at IS NULL " +
          'ORDER BY listing_id, sort_order ASC, created_at ASC LIMIT 2000',
        ).bind(country, idsJson).all<Row>();
        for (const m of safeRows<Row>(media?.results, 2000)) {
          if (!isPlainObj(m) || cleanId(m.listing_id) === null) continue;
          const url = mediaPublicUrl(
            env as unknown as Record<string, unknown>,
            typeof m.r2_key === 'string' ? m.r2_key : '', country);
          if (typeof url !== 'string' || !url) continue;
          const list = images.get(m.listing_id as string) ?? [];
          if (list.length < 20) list.push(url);
          images.set(m.listing_id as string, list);
        }
      } catch { /* pre-media D1: honest empty images */ }
    })(),
    (async () => {
      try {
        const rows = await db.prepare(
          'SELECT l.id, c.slug AS category_slug, c.name_ar AS category_name, ' +
          'pc.slug AS parent_slug, pc.name_ar AS parent_name, ' +
          'city.name_ar AS city_name, reg.name_ar AS region_name, ' +
          'dist.name_ar AS district_name ' +
          // CROSS JOIN json_each first: country+IN let the planner
          // scan the country partition for one card page instead of
          // probing the listings PK per id (see stampDemoFlags).
          'FROM json_each(?) j CROSS JOIN listings l ON l.id = j.value ' +
          'LEFT JOIN categories c ON c.id = l.category_id ' +
          'AND c.country_code = l.country_code ' +
          'LEFT JOIN categories pc ON pc.id = c.parent_id ' +
          'AND pc.country_code = l.country_code ' +
          'LEFT JOIN locations city ON city.id = l.city_id ' +
          'AND city.country_code = l.country_code ' +
          'LEFT JOIN locations reg ON reg.id = l.region_id ' +
          'AND reg.country_code = l.country_code ' +
          'LEFT JOIN locations dist ON dist.id = l.district_id ' +
          'AND dist.country_code = l.country_code ' +
          'WHERE l.country_code = ?',
        ).bind(idsJson, country).all<Row>();
        for (const r of safeRows<Row>(rows?.results)) {
          if (isPlainObj(r) && cleanId(r.id) !== null) {
            taxonomy.set(r.id as string, r);
          }
        }
      } catch { /* taxonomy names stay null, never fabricated */ }
    })(),
  ]);
  for (const card of cards) {
    const id = cleanId(card.id);
    if (id === null) continue;
    const imgs = images.get(id) ?? [];
    card.images = imgs;
    card.image_count = imgs.length;
    const tax = taxonomy.get(id);
    if (tax) {
      const parent = typeof tax.parent_slug === 'string'
        ? tax.parent_slug : null;
      card.category = parent ??
        (typeof tax.category_slug === 'string' ? tax.category_slug
          : card.category ?? null);
      card.subcategory = parent
        ? (typeof tax.category_slug === 'string' ? tax.category_slug : null)
        : (card.subcategory ?? null);
      card.category_name = typeof tax.parent_name === 'string'
        ? tax.parent_name
        : (typeof tax.category_name === 'string' ? tax.category_name : null);
      card.city = typeof tax.city_name === 'string'
        ? tax.city_name : (card.city ?? null);
      card.region = typeof tax.region_name === 'string'
        ? tax.region_name : (card.region ?? null);
      card.district = typeof tax.district_name === 'string'
        ? tax.district_name : (card.district ?? null);
    }
  }
  return cards;
}

export async function fullCardsForRows(
  env: Env, db: D1Database, country: string, rows: unknown[],
): Promise<Array<Record<string, unknown>>> {
  const cards: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    if (!isPlainObj(row) || row.country_code !== country) continue;
    try {
      const card = publicListing(row as never) as unknown;
      if (isPlainObj(card) && cleanId(card.id) !== null) cards.push(card);
    } catch { /* one malformed row never kills the page */ }
  }
  return attachFullCards(env, db, country, cards);
}

// ---------------------------------------------------------------------------
// Alert fan-out: buy matches + follow new-listing, via durable queue
// ---------------------------------------------------------------------------
export interface S15ListingRef {
  id: string; country_code: string; seller_id: string;
  category_id: string; city_id: string; title: string;
  price_minor: number | null;
}
export interface S15Counts {
  matched: number; enqueued: number; sent: number;
  duplicates: number; skipped: number; pending: number;
}
const emptyCounts = (): S15Counts => ({
  matched: 0, enqueued: 0, sent: 0, duplicates: 0, skipped: 0, pending: 0,
});

async function enqueueAlert(
  db: D1Database, input: {
    country: string; kind: string; recipientId: string;
    listingId: string; refId: string | null; dedupeKey: string;
    deepLink: string; title: string; now: number;
  },
): Promise<boolean> {
  const res = await db.prepare(
    'INSERT OR IGNORE INTO s15_alert_queue (id, country_code, kind, ' +
    'recipient_id, listing_id, ref_id, dedupe_key, deep_link, title, ' +
    "status, attempts, created_at) VALUES (?,?,?,?,?,?,?,?,?,'pending',0,?)",
  ).bind(crypto.randomUUID(), input.country, input.kind,
    input.recipientId, input.listingId, input.refId, input.dedupeKey,
    input.deepLink, stripInvisible(input.title).slice(0, 120), input.now,
  ).run();
  return changesOf(res) > 0;
}

/** Drain pending queue rows for one country (or all rows in this
 *  DB when country is null). Bounded per call; the rest stay
 *  pending for the next dispatch/sweep -- never dropped. */
export async function drainS15AlertQueue(
  env: Env, db: D1Database, country: string | null, limit = 200,
): Promise<S15Counts> {
  const counts = emptyCounts();
  let rows: Row[] = [];
  try {
    const found = country
      ? await db.prepare(
        'SELECT * FROM s15_alert_queue WHERE country_code = ? ' +
        "AND status = 'pending' ORDER BY created_at ASC, id ASC LIMIT ?",
      ).bind(country, limit).all<Row>()
      : await db.prepare(
        "SELECT * FROM s15_alert_queue WHERE status = 'pending' " +
        'ORDER BY created_at ASC, id ASC LIMIT ?',
      ).bind(limit).all<Row>();
    rows = safeRows<Row>(found?.results, limit);
  } catch { return counts; } // pre-0058: no queue exists yet
  if (!rows.length) return counts;
  const { notifyUser } = await import('./phase6-notifications.ts');
  for (const row of rows) {
    if (!isPlainObj(row) || cleanId(row.id) === null ||
        cleanId(row.recipient_id) === null ||
        cleanId(row.listing_id) === null ||
        typeof row.country_code !== 'string' ||
        typeof row.dedupe_key !== 'string' ||
        typeof row.deep_link !== 'string') {
      counts.skipped += 1;
      continue;
    }
    const kind = row.kind === 'buy_match' ? 'buy_request_match'
      : row.kind === 'follow_listing' ? 'follow_new_listing'
      : 'saved_search';
    // Re-qualify at drain time: a listing sold/deleted/hidden or a
    // buy request closed since enqueue must not alert late.
    let qualifies = true;
    try {
      const listing: unknown = await db.prepare(
        'SELECT status, deleted_at, expires_at FROM listings ' +
        'WHERE id = ? AND country_code = ?',
      ).bind(row.listing_id, row.country_code).first();
      qualifies = isPlainObj(listing) && listing.status === 'active' &&
        listing.deleted_at === null &&
        (listing.expires_at === null ||
          (typeof listing.expires_at === 'number' &&
            listing.expires_at > Date.now()));
      if (qualifies && row.kind === 'saved_search' &&
          cleanId(row.ref_id) !== null) {
        // S32a: muting after enqueue must stop the queued alert;
        // buy_match already re-qualified, saved_search did not
        // (notifyUser only consulted the legacy mute table).
        try {
          const saved: unknown = await db.prepare(
            'SELECT alerts_enabled FROM saved_searches ' +
            'WHERE id = ? AND user_id = ? AND country_code = ?',
          ).bind(row.ref_id, row.recipient_id, row.country_code).first();
          qualifies = isPlainObj(saved) &&
            saved.alerts_enabled !== 0 &&
            saved.alerts_enabled !== false;
        } catch { /* pre-0038: no opt-out store, counts as on */ }
      }
      if (qualifies && row.kind === 'buy_match' &&
          cleanId(row.ref_id) !== null) {
        const req: unknown = await db.prepare(
          'SELECT status, expires_at, alerts_enabled FROM buy_requests ' +
          'WHERE id = ? AND country_code = ?',
        ).bind(row.ref_id, row.country_code).first();
        qualifies = isPlainObj(req) && req.status === 'open' &&
          req.alerts_enabled === 1 &&
          typeof req.expires_at === 'number' &&
          req.expires_at > Date.now();
      }
    } catch { qualifies = false; }
    if (!qualifies) {
      await db.prepare(
        "UPDATE s15_alert_queue SET status = 'skipped', sent_at = ? " +
        "WHERE id = ? AND status = 'pending'",
      ).bind(Date.now(), row.id).run().catch(() => null);
      counts.skipped += 1;
      continue;
    }
    const result: unknown = await notifyUser(env, db, {
      userId: row.recipient_id as string,
      country: row.country_code,
      kind,
      category: 'saved_search',
      params: {
        listing_id: row.listing_id,
        buy_request_id: row.kind === 'buy_match' ? row.ref_id : null,
        saved_search_id: row.kind === 'saved_search' ? row.ref_id : null,
        title: typeof row.title === 'string' ? row.title.slice(0, 80) : '',
      },
      deepLink: row.deep_link,
      dedupeKey: row.dedupe_key,
    }).catch(() => null);
    const status = isPlainObj(result) ? result.status : null;
    if (status === 'sent' || status === 'duplicate') {
      await db.prepare(
        "UPDATE s15_alert_queue SET status = 'sent', sent_at = ?, " +
        'attempts = attempts + 1 WHERE id = ?',
      ).bind(Date.now(), row.id).run().catch(() => null);
      if (row.kind === 'buy_match' && cleanId(row.ref_id) !== null) {
        await db.prepare(
          'UPDATE buy_request_matches SET notified_at = ? ' +
          'WHERE request_id = ? AND listing_id = ? ' +
          'AND notified_at IS NULL',
        ).bind(Date.now(), row.ref_id, row.listing_id)
          .run().catch(() => null);
      }
      if (status === 'sent') counts.sent += 1;
      else counts.duplicates += 1;
    } else if (status === 'skipped_pref' || status === 'skipped_mute') {
      // The recipient opted out: terminal, recorded, not retried.
      await db.prepare(
        "UPDATE s15_alert_queue SET status = 'skipped', sent_at = ?, " +
        'attempts = attempts + 1 WHERE id = ?',
      ).bind(Date.now(), row.id).run().catch(() => null);
      counts.skipped += 1;
    } else {
      // Cap/transient: stay pending for the sweep (no loss).
      await db.prepare(
        'UPDATE s15_alert_queue SET attempts = attempts + 1 WHERE id = ?',
      ).bind(row.id).run().catch(() => null);
      counts.pending += 1;
    }
  }
  return counts;
}

interface ListingFacts {
  categorySlug: string; subcategorySlug: string | null;
  categoryIds: string[]; locationIds: string[];
  condition: string | null; titleNorm: string; descNorm: string;
  regionId: string | null; districtId: string | null;
}

async function listingFacts(
  db: D1Database, listing: S15ListingRef,
): Promise<ListingFacts | null> {
  const row: unknown = await db.prepare(
    'SELECT l.condition, l.title_norm, l.desc_norm, l.region_id, ' +
    'l.district_id, l.attrs_json, c.slug AS category_slug, ' +
    'pc.slug AS parent_slug, pc.id AS parent_id ' +
    'FROM listings l LEFT JOIN categories c ON c.id = l.category_id ' +
    'AND c.country_code = l.country_code ' +
    'LEFT JOIN categories pc ON pc.id = c.parent_id ' +
    'AND pc.country_code = l.country_code ' +
    'WHERE l.id = ? AND l.country_code = ?',
  ).bind(listing.id, listing.country_code).first();
  if (!isPlainObj(row) || typeof row.category_slug !== 'string') {
    return null;
  }
  const parentSlug = typeof row.parent_slug === 'string'
    ? row.parent_slug : null;
  let subcategory = parentSlug ? row.category_slug : null;
  if (!subcategory && typeof row.attrs_json === 'string') {
    try {
      const attrs: unknown = JSON.parse(row.attrs_json);
      if (isPlainObj(attrs) && typeof attrs.subcategory === 'string' &&
          /^[a-z0-9_-]{1,64}$/.test(attrs.subcategory)) {
        subcategory = attrs.subcategory;
      }
    } catch { /* corrupt attrs: no subcategory */ }
  }
  const categoryIds = [listing.category_id];
  if (cleanId(row.parent_id) !== null &&
      !categoryIds.includes(row.parent_id as string)) {
    categoryIds.push(row.parent_id as string);
  }
  const locationIds = [listing.city_id,
    cleanId(row.region_id), cleanId(row.district_id)]
    .filter((v): v is string => v !== null);
  return {
    categorySlug: parentSlug ?? row.category_slug,
    subcategorySlug: subcategory,
    categoryIds,
    locationIds: [...new Set(locationIds)],
    condition: typeof row.condition === 'string' ? row.condition : null,
    titleNorm: typeof row.title_norm === 'string' ? row.title_norm : '',
    descNorm: typeof row.desc_norm === 'string' ? row.desc_norm : '',
    regionId: cleanId(row.region_id),
    districtId: cleanId(row.district_id),
  };
}

const RECIPIENT_GUARD =
  'AND u.country_code = ? AND u.status = \'active\' ' +
  'AND u.deleted_at IS NULL ' +
  'AND NOT EXISTS (SELECT 1 FROM hidden_listings h ' +
  'WHERE h.user_id = u.id AND h.listing_id = ? ' +
  'AND h.country_code = ?) ' +
  'AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.country_code = ? ' +
  'AND ((b.blocker_id = u.id AND b.blocked_id = ?) ' +
  'OR (b.blocker_id = ? AND b.blocked_id = u.id))) ';

/** Buy-match + follow fan-out for a listing that just became (or
 *  stayed) public. Pages the FULL candidate set; enqueues each
 *  match once; drains a first batch inline. Never throws. */
export async function dispatchS15Alerts(
  env: Env, db: D1Database, listing: S15ListingRef,
): Promise<S15Counts> {
  const counts = emptyCounts();
  const now = Date.now();
  const country = listing.country_code;
  try {
    // Demo listings never alert (same law as saved-search sweep).
    // Shared guard: only a pre-0020 missing column fails open; a
    // transient read failure fails closed instead of alerting on
    // a sample.
    if (await isDemoListing(db, country, listing.id)) return counts;
    const facts = await listingFacts(db, listing);
    if (!facts) return counts;

    // --- buy requests -------------------------------------------------
    let cursor = '';
    for (;;) {
      const found = await db.prepare(
        'SELECT r.id, r.user_id, r.subcategory_slug, r.keywords_json, ' +
        'r.condition, r.budget_min_minor, r.budget_max_minor, ' +
        'r.city_id, r.region_id, r.district_id, r.title ' +
        'FROM buy_requests r JOIN users u ON u.id = r.user_id ' +
        'WHERE r.country_code = ? AND r.category_slug = ? ' +
        "AND r.status = 'open' AND r.alerts_enabled = 1 " +
        'AND r.expires_at > ? AND r.user_id <> ? AND r.id > ? ' +
        RECIPIENT_GUARD +
        'ORDER BY r.id ASC LIMIT 500',
      ).bind(country, facts.categorySlug, now, listing.seller_id, cursor,
        country, listing.id, country, country, listing.seller_id,
        listing.seller_id).all<Row>();
      const rows = safeRows<Row>(found?.results, 500);
      if (!rows.length) break;
      // Advance past the whole page even if trailing rows are
      // malformed, else the same page repeats forever.
      const lastRaw = rows[rows.length - 1];
      const pageCursor = isPlainObj(lastRaw) &&
        typeof lastRaw.id === 'string' ? lastRaw.id : '';
      if (!pageCursor || pageCursor <= cursor) break;
      for (const req of rows) {
        if (!isPlainObj(req) || cleanId(req.id) === null ||
            cleanId(req.user_id) === null) continue;
        cursor = req.id as string;
        if (typeof req.subcategory_slug === 'string' &&
            req.subcategory_slug &&
            req.subcategory_slug !== facts.subcategorySlug) continue;
        if (cleanId(req.city_id) !== null &&
            req.city_id !== listing.city_id) continue;
        if (cleanId(req.region_id) !== null &&
            req.region_id !== facts.regionId) continue;
        if (cleanId(req.district_id) !== null &&
            req.district_id !== facts.districtId) continue;
        const budgetMax = typeof req.budget_max_minor === 'number'
          ? req.budget_max_minor : null;
        const budgetMin = typeof req.budget_min_minor === 'number'
          ? req.budget_min_minor : null;
        if (budgetMax !== null &&
            (listing.price_minor === null ||
              listing.price_minor > budgetMax)) continue;
        if (budgetMin !== null && listing.price_minor !== null &&
            listing.price_minor < budgetMin) continue;
        if (req.condition === 'new' || req.condition === 'used') {
          const known: Record<string, string> = {
            new: 'new', used: 'used', refurbished: 'used',
          };
          const mapped = facts.condition &&
            Object.hasOwn(known, facts.condition)
            ? known[facts.condition] : undefined;
          // Unknown listing condition does NOT pass a pinned
          // condition (06c: it used to, silently widening alerts).
          if (mapped !== req.condition) continue;
        }
        let keywords: string[] = [];
        if (typeof req.keywords_json === 'string') {
          try {
            const parsed: unknown = JSON.parse(req.keywords_json);
            if (Array.isArray(parsed)) {
              keywords = parsed.filter((k): k is string =>
                typeof k === 'string' && k.length <= 60).slice(0, 16);
            }
          } catch { keywords = []; }
        }
        const haystack = `${facts.titleNorm} ${facts.descNorm}`;
        const hits = keywords.filter((k) => {
          const needle: unknown = normalizeArabic(k);
          return typeof needle === 'string' && needle.length >= 2 &&
            needle.length <= 128 && haystack.includes(needle);
        });
        if (keywords.length > 0 && hits.length === 0) continue;
        counts.matched += 1;
        const score = 50 + hits.length * 10 +
          (req.subcategory_slug ? 10 : 0) + (req.city_id ? 10 : 0);
        const inserted = await db.prepare(
          'INSERT OR IGNORE INTO buy_request_matches (id, country_code, ' +
          'request_id, owner_id, listing_id, listing_title, price_minor, ' +
          'score, keyword_hits_json, status, created_at, notified_at) ' +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, NULL)",
        ).bind(crypto.randomUUID(), country, req.id, req.user_id,
          listing.id, stripInvisible(listing.title).slice(0, 120),
          listing.price_minor, score, JSON.stringify(hits), now,
        ).run().catch(() => null);
        if (changesOf(inserted) === 0) {
          // Match already recorded: alert only if it is still
          // un-notified (backfill rows are stamped silent).
          const existing: unknown = await db.prepare(
            'SELECT notified_at FROM buy_request_matches ' +
            'WHERE request_id = ? AND listing_id = ?',
          ).bind(req.id, listing.id).first().catch(() => null);
          if (!isPlainObj(existing) || existing.notified_at !== null) {
            counts.duplicates += 1;
            continue;
          }
        }
        const enqueued = await enqueueAlert(db, {
          country, kind: 'buy_match',
          recipientId: req.user_id as string,
          listingId: listing.id, refId: req.id as string,
          dedupeKey: `buy_match:${req.id}:${listing.id}`,
          deepLink: `/buy-requests?request=${req.id}`,
          title: listing.title, now,
        }).catch(() => false);
        if (enqueued) counts.enqueued += 1;
        else counts.duplicates += 1;
      }
      cursor = pageCursor;
      if (rows.length < 500) break;
    }

    // --- follows: seller + category (incl. parent) + location -------
    const followScans: Array<{ sql: string; binds: unknown[] }> = [
      {
        sql: 'SELECT f.follower_id AS uid FROM follows f ' +
          'JOIN users u ON u.id = f.follower_id ' +
          "WHERE f.country_code = ? AND f.target_type = 'seller' " +
          'AND f.target_id = ? AND f.follower_id <> ? AND f.follower_id > ? ',
        binds: [country, listing.seller_id, listing.seller_id],
      },
      {
        sql: 'SELECT f.follower_id AS uid FROM follows f ' +
          'JOIN users u ON u.id = f.follower_id ' +
          "WHERE f.country_code = ? AND f.target_type = 'category' " +
          `AND f.target_id IN (${facts.categoryIds.map(() => '?').join(',')}) ` +
          'AND f.follower_id <> ? AND f.follower_id > ? ',
        binds: [country, ...facts.categoryIds, listing.seller_id],
      },
    ];
    if (facts.locationIds.length) {
      followScans.push({
        sql: 'SELECT f.follower_id AS uid FROM location_follows f ' +
          'JOIN users u ON u.id = f.follower_id ' +
          'WHERE f.country_code = ? ' +
          `AND f.location_id IN (${facts.locationIds.map(() => '?').join(',')}) ` +
          'AND f.follower_id <> ? AND f.follower_id > ? ',
        binds: [country, ...facts.locationIds, listing.seller_id],
      });
    }
    const followRecipients = new Set<string>();
    for (const scan of followScans) {
      let followCursor = '';
      for (;;) {
        const found = await db.prepare(
          scan.sql + RECIPIENT_GUARD +
          'ORDER BY f.follower_id ASC LIMIT 500',
        ).bind(...scan.binds, followCursor,
          country, listing.id, country, country, listing.seller_id,
          listing.seller_id).all<Row>().catch(() => null);
        const rows = safeRows<Row>(found?.results, 500);
        if (!rows.length) break;
        const lastRaw = rows[rows.length - 1];
        const pageCursor = isPlainObj(lastRaw) &&
          typeof lastRaw.uid === 'string' ? lastRaw.uid : '';
        if (!pageCursor || pageCursor <= followCursor) break;
        for (const row of rows) {
          if (!isPlainObj(row) || cleanId(row.uid) === null) continue;
          followCursor = row.uid as string;
          followRecipients.add(row.uid as string);
        }
        followCursor = pageCursor;
        if (rows.length < 500) break;
      }
    }
    for (const uid of followRecipients) {
      counts.matched += 1;
      const enqueued = await enqueueAlert(db, {
        country, kind: 'follow_listing', recipientId: uid,
        listingId: listing.id, refId: listing.seller_id,
        dedupeKey: `follow_listing:${uid}:${listing.id}`,
        deepLink: `/listing/${listing.id}`,
        title: listing.title, now,
      }).catch(() => false);
      if (enqueued) counts.enqueued += 1;
      else counts.duplicates += 1;
    }

    const drained = await drainS15AlertQueue(env, db, country, 200);
    counts.sent += drained.sent;
    counts.skipped += drained.skipped;
    counts.pending += drained.pending;
    counts.duplicates += drained.duplicates;
  } catch { counts.skipped += 1; }
  return counts;
}

/** Cron sweep: drain every country's pending queue in this DB. */
export async function sweepS15AlertQueue(
  env: Env, db: D1Database,
): Promise<S15Counts> {
  const totals = emptyCounts();
  for (let round = 0; round < 10; round += 1) {
    const drained = await drainS15AlertQueue(env, db, null, 200);
    totals.sent += drained.sent;
    totals.skipped += drained.skipped;
    totals.duplicates += drained.duplicates;
    totals.pending = drained.pending;
    if (drained.sent + drained.skipped + drained.duplicates === 0) break;
  }
  return totals;
}

// ---------------------------------------------------------------------------
// Recently viewed (real, per-account, private)
// ---------------------------------------------------------------------------
export async function recordRecentView(
  db: D1Database, userId: string, country: string, listingId: string,
): Promise<void> {
  try {
    const pref: unknown = await db.prepare(
      'SELECT enabled FROM recent_view_prefs ' +
      'WHERE user_id = ? AND country_code = ?',
    ).bind(userId, country).first();
    if (isPlainObj(pref) && pref.enabled === 0) return;
    const now = Date.now();
    // Repeat views inside a minute need no rewrite, and the
    // prune-to-100 scan only matters when a NEW row landed --
    // both used to run on every signed-in listing view (quota
    // audit 2027-01-02). The existence probe is one PK read.
    const existing: unknown = await db.prepare(
      'SELECT viewed_at FROM recent_views WHERE user_id = ? AND listing_id = ?',
    ).bind(userId, listingId).first();
    const isNew = !(isPlainObj(existing)
      && typeof existing.viewed_at === 'number');
    if (!isNew && (existing.viewed_at as number) > now - 60_000) return;
    await db.prepare(
      'INSERT INTO recent_views (user_id, listing_id, country_code, ' +
      'viewed_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, listing_id) ' +
      'DO UPDATE SET viewed_at = excluded.viewed_at, ' +
      'country_code = excluded.country_code',
    ).bind(userId, listingId, country, now).run();
    if (!isNew) return;
    // Prune to newest 100 for this user/country.
    await db.prepare(
      'DELETE FROM recent_views WHERE user_id = ? AND country_code = ? ' +
      'AND listing_id NOT IN (SELECT listing_id FROM recent_views ' +
      'WHERE user_id = ? AND country_code = ? ' +
      'ORDER BY viewed_at DESC, listing_id DESC LIMIT 100)',
    ).bind(userId, country, userId, country).run();
  } catch { /* pre-0058 or transient: view counting still stands */ }
}

async function recentListRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await personalActor(request, env, url, '/api/listings/recent');
  if (!isActor(actor)) return actor.error;
  const page = paging(url, 24, 60);
  if ('error' in page) return page.error;
  const country = actor.user.country_code;
  const now = Date.now();
  const where = 'rv.user_id = ? AND rv.country_code = ? ' +
    'AND l.country_code = ? AND l.deleted_at IS NULL ' +
    "AND l.status = 'active' " +
    'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
    "AND u.status = 'active' AND u.deleted_at IS NULL";
  const totalRow: unknown = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM recent_views rv ' +
    'JOIN listings l ON l.id = rv.listing_id ' +
    'JOIN users u ON u.id = l.seller_id WHERE ' + where,
  ).bind(actor.user.id, country, country, now).first();
  const found = await actor.db.prepare(
    `SELECT ${LISTING_COLUMNS}, rv.viewed_at AS viewed_at ` +
    'FROM recent_views rv JOIN listings l ON l.id = rv.listing_id ' +
    'JOIN users u ON u.id = l.seller_id WHERE ' + where +
    ' ORDER BY rv.viewed_at DESC, l.id DESC LIMIT ? OFFSET ?',
  ).bind(actor.user.id, country, country, now, page.limit, page.offset)
    .all<Row>();
  const rows = safeRows<Row>(found?.results, page.limit);
  const viewedAt = new Map<string, number>();
  for (const r of rows) {
    if (isPlainObj(r) && cleanId(r.id) !== null &&
        typeof r.viewed_at === 'number') {
      viewedAt.set(r.id as string, r.viewed_at);
    }
  }
  const items = await fullCardsForRows(env, actor.db, country, rows);
  for (const item of items) {
    const at = viewedAt.get(item.id as string);
    item.viewed_at = at !== undefined ? iso(at) : null;
  }
  const pref: unknown = await actor.db.prepare(
    'SELECT enabled FROM recent_view_prefs ' +
    'WHERE user_id = ? AND country_code = ?',
  ).bind(actor.user.id, country).first().catch(() => null);
  return jsonNoStore({
    items, country, country_code: country,
    limit: page.limit, offset: page.offset,
    total: isPlainObj(totalRow) && typeof totalRow.n === 'number'
      ? totalRow.n : items.length,
    recording_enabled: !(isPlainObj(pref) && pref.enabled === 0),
  });
}

async function recentDeleteRoute(
  request: Request, env: Env, url: URL, listingId: string | null,
): Promise<Response> {
  const actor = await personalActor(request, env, url, '/api/listings/recent');
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  const res = listingId
    ? await actor.db.prepare(
      'DELETE FROM recent_views WHERE user_id = ? AND country_code = ? ' +
      'AND listing_id = ?',
    ).bind(actor.user.id, country, listingId).run()
    : await actor.db.prepare(
      'DELETE FROM recent_views WHERE user_id = ? AND country_code = ?',
    ).bind(actor.user.id, country).run();
  return jsonNoStore({ ok: true, removed: changesOf(res) });
}

async function recentPrefRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await personalActor(
    request, env, url, '/api/listings/recent/preference');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body || typeof body.enabled !== 'boolean') {
    return validationError(['enabled']);
  }
  const country = actor.user.country_code;
  const now = Date.now();
  await actor.db.prepare(
    'INSERT INTO recent_view_prefs (user_id, country_code, enabled, ' +
    'updated_at) VALUES (?, ?, ?, ?) ' +
    'ON CONFLICT(user_id, country_code) DO UPDATE SET ' +
    'enabled = excluded.enabled, updated_at = excluded.updated_at',
  ).bind(actor.user.id, country, body.enabled ? 1 : 0, now).run();
  if (!body.enabled) {
    // Turning recording off also clears the existing history.
    await actor.db.prepare(
      'DELETE FROM recent_views WHERE user_id = ? AND country_code = ?',
    ).bind(actor.user.id, country).run();
  }
  return jsonNoStore({ ok: true, recording_enabled: body.enabled });
}

// ---------------------------------------------------------------------------
// Private favorite folders
// ---------------------------------------------------------------------------
const FOLDER_MAX = 50;
const FOLDER_ITEM_MAX = 500;

async function loadFolder(
  actor: Actor, folderId: string,
): Promise<Row | null> {
  const row: unknown = await actor.db.prepare(
    'SELECT * FROM favorite_folders WHERE id = ? AND user_id = ? ' +
    'AND country_code = ?',
  ).bind(folderId, actor.user.id, actor.user.country_code).first();
  return isPlainObj(row) && row.id === folderId ? row : null;
}
const folderView = (row: Row, itemCount: number): Row => ({
  id: row.id, name: typeof row.name === 'string' ? row.name : '',
  country_code: row.country_code, item_count: itemCount,
  private: true,
  created_at: typeof row.created_at === 'number' ? iso(row.created_at) : null,
  updated_at: typeof row.updated_at === 'number' ? iso(row.updated_at) : null,
});

async function foldersListRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await personalActor(request, env, url, '/api/favorites/folders');
  if (!isActor(actor)) return actor.error;
  const page = paging(url, 50, 50);
  if ('error' in page) return page.error;
  const country = actor.user.country_code;
  const totalRow: unknown = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM favorite_folders ' +
    'WHERE user_id = ? AND country_code = ?',
  ).bind(actor.user.id, country).first();
  const found = await actor.db.prepare(
    // item_count matches the folder-items surface: items whose
    // listing was deleted (or left the visible statuses and is not
    // the owner's own) are invisible there, so they must not inflate
    // the count the clients show next to the folder name.
    'SELECT f.*, (SELECT COUNT(*) FROM favorite_folder_items i ' +
    'JOIN listings l ON l.id = i.listing_id ' +
    'WHERE i.folder_id = f.id AND i.country_code = f.country_code ' +
    'AND l.country_code = f.country_code AND l.deleted_at IS NULL ' +
    "AND (l.status IN ('active','sold','paused','expired') " +
    'OR l.seller_id = f.user_id)) AS item_count ' +
    'FROM favorite_folders f ' +
    'WHERE f.user_id = ? AND f.country_code = ? ' +
    'ORDER BY f.created_at DESC, f.id DESC LIMIT ? OFFSET ?',
  ).bind(actor.user.id, country, page.limit, page.offset).all<Row>();
  const items = safeRows<Row>(found?.results, page.limit)
    .filter((r) => isPlainObj(r) && cleanId(r.id) !== null)
    .map((r) => folderView(r,
      typeof r.item_count === 'number' ? r.item_count : 0));
  return jsonNoStore({
    items, country_code: country, limit: page.limit,
    offset: page.offset,
    total: isPlainObj(totalRow) && typeof totalRow.n === 'number'
      ? totalRow.n : items.length,
  });
}

async function folderCreateRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await personalActor(request, env, url, '/api/favorites/folders');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  const name = body && typeof body.name === 'string'
    ? stripInvisible(body.name).trim().slice(0, 80) : '';
  if (name.length < 1) return validationError(['name']);
  const country = actor.user.country_code;
  const now = Date.now();
  const id = crypto.randomUUID();
  // Cap inside the insert (same pattern as collections/saved
  // searches): concurrent creates cannot race past FOLDER_MAX, and
  // a garbage count can never bypass it.
  let inserted: unknown;
  try {
    inserted = await actor.db.prepare(
      'INSERT INTO favorite_folders (id, user_id, country_code, name, ' +
      'created_at, updated_at) SELECT ?, ?, ?, ?, ?, ? ' +
      'WHERE (SELECT COUNT(*) FROM favorite_folders ' +
      'WHERE user_id = ? AND country_code = ?) < ?',
    ).bind(id, actor.user.id, country, name, now, now,
      actor.user.id, country, FOLDER_MAX).run();
  } catch {
    return errorJson(409, 'folder_name_exists', 'folder_name_exists');
  }
  if (changesOf(inserted) === 0) {
    return errorJson(422, 'folder_limit', 'folder_limit');
  }
  return jsonNoStore(folderView(
    { id, name, country_code: country, created_at: now, updated_at: now },
    0), 201);
}

async function folderRenameRoute(
  request: Request, env: Env, url: URL, folderId: string,
): Promise<Response> {
  const actor = await personalActor(request, env, url, '/api/favorites/folders');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  const name = body && typeof body.name === 'string'
    ? stripInvisible(body.name).trim().slice(0, 80) : '';
  if (name.length < 1) return validationError(['name']);
  try {
    const res = await actor.db.prepare(
      'UPDATE favorite_folders SET name = ?, updated_at = ? ' +
      'WHERE id = ? AND user_id = ? AND country_code = ?',
    ).bind(name, Date.now(), folderId, actor.user.id,
      actor.user.country_code).run();
    if (changesOf(res) === 0) return notFound('folder');
  } catch {
    return errorJson(409, 'folder_name_exists', 'folder_name_exists');
  }
  return jsonNoStore({ ok: true, id: folderId, name });
}

async function folderDeleteRoute(
  request: Request, env: Env, url: URL, folderId: string,
): Promise<Response> {
  const actor = await personalActor(request, env, url, '/api/favorites/folders');
  if (!isActor(actor)) return actor.error;
  const res = await actor.db.prepare(
    'DELETE FROM favorite_folders WHERE id = ? AND user_id = ? ' +
    'AND country_code = ?',
  ).bind(folderId, actor.user.id, actor.user.country_code).run();
  if (changesOf(res) === 0) return notFound('folder');
  return jsonNoStore({ ok: true, id: folderId });
}

async function folderItemsRoute(
  request: Request, env: Env, url: URL, folderId: string,
): Promise<Response> {
  const actor = await personalActor(request, env, url, '/api/favorites/folders');
  if (!isActor(actor)) return actor.error;
  const folder = await loadFolder(actor, folderId);
  if (!folder) return notFound('folder');
  const page = paging(url, 24, 60);
  if ('error' in page) return page.error;
  const country = actor.user.country_code;
  const where = 'i.folder_id = ? AND i.country_code = ? ' +
    'AND l.country_code = ? AND l.deleted_at IS NULL ' +
    "AND (l.status IN ('active','sold','paused','expired') " +
    'OR l.seller_id = ?)';
  const totalRow: unknown = await actor.db.prepare(
    'SELECT COUNT(*) AS n FROM favorite_folder_items i ' +
    'JOIN listings l ON l.id = i.listing_id WHERE ' + where,
  ).bind(folderId, country, country, actor.user.id).first();
  const found = await actor.db.prepare(
    `SELECT ${LISTING_COLUMNS}, i.added_at AS added_at ` +
    'FROM favorite_folder_items i ' +
    'JOIN listings l ON l.id = i.listing_id ' +
    'JOIN users u ON u.id = l.seller_id WHERE ' + where +
    ' ORDER BY i.added_at DESC, l.id DESC LIMIT ? OFFSET ?',
  ).bind(folderId, country, country, actor.user.id,
    page.limit, page.offset).all<Row>();
  const items = await fullCardsForRows(
    env, actor.db, country, safeRows<Row>(found?.results, page.limit));
  return jsonNoStore({
    folder: folderView(folder,
      isPlainObj(totalRow) && typeof totalRow.n === 'number'
        ? totalRow.n : items.length),
    items, country_code: country, limit: page.limit,
    offset: page.offset,
    total: isPlainObj(totalRow) && typeof totalRow.n === 'number'
      ? totalRow.n : items.length,
  });
}

async function folderItemWriteRoute(
  request: Request, env: Env, url: URL,
  folderId: string, listingId: string, add: boolean,
): Promise<Response> {
  const actor = await personalActor(request, env, url, '/api/favorites/folders');
  if (!isActor(actor)) return actor.error;
  const folder = await loadFolder(actor, folderId);
  if (!folder) return notFound('folder');
  const country = actor.user.country_code;
  if (!add) {
    const res = await actor.db.prepare(
      'DELETE FROM favorite_folder_items WHERE folder_id = ? ' +
      'AND listing_id = ? AND country_code = ?',
    ).bind(folderId, listingId, country).run();
    return jsonNoStore({ ok: true, removed: changesOf(res) > 0 });
  }
  const listing: unknown = await actor.db.prepare(
    'SELECT id FROM listings WHERE id = ? AND country_code = ? ' +
    'AND deleted_at IS NULL',
  ).bind(listingId, country).first();
  if (!isPlainObj(listing) || listing.id !== listingId) {
    return listingNotFound();
  }
  // Count only visible items -- the same join folderItemsRoute
  // uses. Items whose listing was deleted (or left the visible
  // statuses) never surface in either client, so counting them
  // filled the cap forever with an empty-looking folder.
  const visibleCount =
    'SELECT COUNT(*) AS n FROM favorite_folder_items i ' +
    'JOIN listings l ON l.id = i.listing_id ' +
    'WHERE i.folder_id = ? AND i.country_code = ? ' +
    'AND l.country_code = ? AND l.deleted_at IS NULL ' +
    "AND (l.status IN ('active','sold','paused','expired') " +
    'OR l.seller_id = ?)';
  const existing: unknown = await actor.db.prepare(
    'SELECT 1 AS x FROM favorite_folder_items ' +
    'WHERE folder_id = ? AND listing_id = ? AND country_code = ?',
  ).bind(folderId, listingId, country).first();
  if (!isPlainObj(existing)) {
    const countRow: unknown = await actor.db.prepare(visibleCount)
      .bind(folderId, country, country, actor.user.id).first();
    if (!isPlainObj(countRow) || typeof countRow.n !== 'number' ||
        countRow.n >= FOLDER_ITEM_MAX) {
      return errorJson(422, 'folder_item_limit', 'folder_item_limit');
    }
  }
  // Adding to a folder also favorites the listing (one mental model:
  // folders organize favorites, they are not a second save system).
  await actor.db.prepare(
    'INSERT OR IGNORE INTO favorites (user_id, listing_id, ' +
    'country_code, created_at) VALUES (?, ?, ?, ?)',
  ).bind(actor.user.id, listingId, country, Date.now()).run();
  // Atomic cap re-check inside the insert: concurrent adds cannot
  // race past FOLDER_ITEM_MAX visible items.
  const res = await actor.db.prepare(
    'INSERT OR IGNORE INTO favorite_folder_items (folder_id, ' +
    'listing_id, country_code, added_at) SELECT ?, ?, ?, ? ' +
    'WHERE EXISTS (SELECT 1 FROM favorite_folder_items ' +
    'WHERE folder_id = ? AND listing_id = ? AND country_code = ?) ' +
    'OR (' + visibleCount + ') < ?',
  ).bind(folderId, listingId, country, Date.now(),
    folderId, listingId, country,
    folderId, country, country, actor.user.id, FOLDER_ITEM_MAX).run();
  if (changesOf(res) === 0 && !isPlainObj(existing)) {
    return errorJson(422, 'folder_item_limit', 'folder_item_limit');
  }
  return jsonNoStore(
    { ok: true, added: changesOf(res) > 0, favorited: true },
    changesOf(res) > 0 ? 201 : 200);
}

// ---------------------------------------------------------------------------
// Compare listings (2-4): full cards + attribute table, saved set
// ---------------------------------------------------------------------------
const COMPARE_MAX = 4;
export function parseCompareIds(raw: string | null): string[] | null {
  if (raw === null || raw.trim() === '') return null;
  const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2 || parts.length > COMPARE_MAX) return null;
  const ids: string[] = [];
  for (const part of parts) {
    const id = cleanId(part);
    if (id === null) return null;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids.length >= 2 ? ids : null;
}

async function compareRoute(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return dbNotConfigured();
  const ids = parseCompareIds(url.searchParams.get('ids'));
  if (ids === null) {
    return errorJson(422, 'compare_ids_invalid', 'compare_ids_invalid',
      { min: 2, max: COMPARE_MAX });
  }
  const viewer = await optionalActor(request, env);
  const viewerId = viewer && viewer.user.country_code === country
    ? viewer.user.id : null;
  const marks = ids.map(() => '?').join(',');
  const found = await db.prepare(
    `SELECT ${LISTING_COLUMNS} FROM listings l ` +
    'JOIN users u ON u.id = l.seller_id ' +
    `WHERE l.country_code = ? AND l.id IN (${marks}) ` +
    'AND l.deleted_at IS NULL',
  ).bind(country, ...ids).all<Row>();
  const byId = new Map<string, Row>();
  for (const row of safeRows<Row>(found?.results, COMPARE_MAX)) {
    if (isPlainObj(row) && cleanId(row.id) !== null &&
        row.country_code === country) {
      byId.set(row.id as string, row);
    }
  }
  // Hidden/blocked for this viewer drop out as unavailable, same
  // as browse; sold/paused/expired stay with their honest status.
  const unavailable = new Set<string>();
  if (viewerId) {
    try {
      const hidden = await db.prepare(
        'SELECT listing_id FROM hidden_listings WHERE user_id = ? ' +
        `AND country_code = ? AND listing_id IN (${marks})`,
      ).bind(viewerId, country, ...ids).all<Row>();
      for (const r of safeRows<Row>(hidden?.results)) {
        if (isPlainObj(r) && cleanId(r.listing_id) !== null) {
          unavailable.add(r.listing_id as string);
        }
      }
      const blocked = await db.prepare(
        'SELECT l.id FROM listings l WHERE l.country_code = ? ' +
        `AND l.id IN (${marks}) AND EXISTS (SELECT 1 FROM blocks b ` +
        'WHERE b.country_code = ? AND ((b.blocker_id = ? AND ' +
        'b.blocked_id = l.seller_id) OR (b.blocker_id = l.seller_id ' +
        'AND b.blocked_id = ?)))',
      ).bind(country, ...ids, country, viewerId, viewerId).all<Row>();
      for (const r of safeRows<Row>(blocked?.results)) {
        if (isPlainObj(r) && cleanId(r.id) !== null) {
          unavailable.add(r.id as string);
        }
      }
    } catch { /* hide/block tables predate S15; absence = no drops */ }
  }
  const orderedRows = ids
    .filter((id) => byId.has(id) && !unavailable.has(id))
    .map((id) => byId.get(id)!);
  const items = await fullCardsForRows(env, db, country, orderedRows);
  // Attribute table: union of safe scalar attrs across the set.
  const attrKeys: string[] = [];
  for (const item of items) {
    const attrs = isPlainObj(item.attrs) ? item.attrs : {};
    for (const [key, value] of Object.entries(attrs)) {
      if (attrKeys.length >= 40) break;
      if (/^[a-z0-9_]{1,48}$/.test(key) && !attrKeys.includes(key) &&
          (typeof value === 'string' || typeof value === 'number' ||
            typeof value === 'boolean')) {
        attrKeys.push(key);
      }
    }
  }
  const missing = ids.filter(
    (id) => !items.some((item) => item.id === id));
  return json({
    items, missing_ids: missing, country, country_code: country,
    attribute_keys: attrKeys,
    share_path: `/compare?ids=${ids.join(',')}&country=${country}`,
    robots: 'noindex',
  }, 200, {
    'cache-control': viewerId
      ? 'private, no-store' : 'public, max-age=60',
    'x-robots-tag': 'noindex',
    'x-country-code': country,
  });
}

async function compareSetRoute(
  request: Request, env: Env, url: URL, method: string,
): Promise<Response> {
  const actor = await personalActor(request, env, url, '/api/compare/set');
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  if (method === 'GET') {
    const row: unknown = await actor.db.prepare(
      'SELECT listing_ids_json, updated_at FROM compare_sets ' +
      'WHERE user_id = ? AND country_code = ?',
    ).bind(actor.user.id, country).first().catch(() => null);
    let ids: string[] = [];
    if (isPlainObj(row) && typeof row.listing_ids_json === 'string') {
      try {
        const parsed: unknown = JSON.parse(row.listing_ids_json);
        if (Array.isArray(parsed)) {
          ids = parsed.map((v) => cleanId(v))
            .filter((v): v is string => v !== null)
            .slice(0, COMPARE_MAX);
        }
      } catch { ids = []; }
    }
    return jsonNoStore({ ids, country_code: country, max: COMPARE_MAX });
  }
  if (method === 'DELETE') {
    await actor.db.prepare(
      'DELETE FROM compare_sets WHERE user_id = ? AND country_code = ?',
    ).bind(actor.user.id, country).run();
    return jsonNoStore({ ok: true, ids: [] });
  }
  const body = await readBody(request);
  const rawIds = body && Array.isArray(body.ids) ? body.ids : null;
  if (rawIds === null || rawIds.length > COMPARE_MAX) {
    return validationError(['ids']);
  }
  const ids: string[] = [];
  for (const raw of rawIds) {
    const id = cleanId(raw);
    if (id === null) return validationError(['ids']);
    if (!ids.includes(id)) ids.push(id);
  }
  // Every saved id must be a real listing in the account country.
  for (const id of ids) {
    const listing: unknown = await actor.db.prepare(
      'SELECT id FROM listings WHERE id = ? AND country_code = ? ' +
      'AND deleted_at IS NULL',
    ).bind(id, country).first();
    if (!isPlainObj(listing) || listing.id !== id) {
      return errorJson(422, 'compare_listing_invalid',
        'compare_listing_invalid', { listing_id: id });
    }
  }
  await actor.db.prepare(
    'INSERT INTO compare_sets (user_id, country_code, ' +
    'listing_ids_json, updated_at) VALUES (?, ?, ?, ?) ' +
    'ON CONFLICT(user_id, country_code) DO UPDATE SET ' +
    'listing_ids_json = excluded.listing_ids_json, ' +
    'updated_at = excluded.updated_at',
  ).bind(actor.user.id, country, JSON.stringify(ids), Date.now()).run();
  return jsonNoStore({ ok: true, ids, country_code: country });
}

// ---------------------------------------------------------------------------
// Router (registered before listings/engagement in index.ts)
// ---------------------------------------------------------------------------
export async function handleS15Route(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  try {
    return await dispatchS15Route(request, env, url);
  } catch {
    return internalError();
  }
}

async function dispatchS15Route(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const rawMethod = request.method.toUpperCase();
  const method = rawMethod === 'HEAD' ? 'GET' : rawMethod;

  if (pathname === '/api/listings/recent') {
    if (method === 'GET') return recentListRoute(request, env, url);
    if (method === 'DELETE') return recentDeleteRoute(request, env, url, null);
    return methodNotAllowed(['GET', 'DELETE']);
  }
  if (pathname === '/api/listings/recent/preference') {
    if (method !== 'PUT') return methodNotAllowed(['PUT']);
    return recentPrefRoute(request, env, url);
  }
  const recentItem = pathname.match(/^\/api\/listings\/recent\/([^/]+)$/);
  if (recentItem) {
    if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
    const id = safeDecodeId(recentItem[1]!);
    return id === null ? listingNotFound()
      : recentDeleteRoute(request, env, url, id);
  }
  if (pathname === '/api/favorites/folders') {
    if (method === 'GET') return foldersListRoute(request, env, url);
    if (method === 'POST') return folderCreateRoute(request, env, url);
    return methodNotAllowed(['GET', 'POST']);
  }
  const folderItem = pathname.match(
    /^\/api\/favorites\/folders\/([^/]+)\/items\/([^/]+)$/);
  if (folderItem) {
    const folderId = safeDecodeId(folderItem[1]!);
    const listingId = safeDecodeId(folderItem[2]!);
    if (folderId === null) return notFound('folder');
    if (listingId === null) return listingNotFound();
    if (method === 'POST') {
      return folderItemWriteRoute(request, env, url, folderId, listingId, true);
    }
    if (method === 'DELETE') {
      return folderItemWriteRoute(request, env, url, folderId, listingId, false);
    }
    return methodNotAllowed(['POST', 'DELETE']);
  }
  const folderItems = pathname.match(
    /^\/api\/favorites\/folders\/([^/]+)\/items$/);
  if (folderItems) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const folderId = safeDecodeId(folderItems[1]!);
    return folderId === null ? notFound('folder')
      : folderItemsRoute(request, env, url, folderId);
  }
  const folder = pathname.match(/^\/api\/favorites\/folders\/([^/]+)$/);
  if (folder) {
    const folderId = safeDecodeId(folder[1]!);
    if (folderId === null) return notFound('folder');
    if (method === 'PUT') return folderRenameRoute(request, env, url, folderId);
    if (method === 'DELETE') return folderDeleteRoute(request, env, url, folderId);
    return methodNotAllowed(['PUT', 'DELETE']);
  }
  if (pathname === '/api/compare/listings') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return compareRoute(request, env, url);
  }
  if (pathname === '/api/compare/set') {
    if (method === 'GET' || method === 'PUT' || method === 'DELETE') {
      return compareSetRoute(request, env, url, method);
    }
    return methodNotAllowed(['GET', 'PUT', 'DELETE']);
  }
  return null;
}
