// Demo/sample listing guard (is_demo, migration 0020).
//
// Owner law (2027-01-01): a labeled sample listing may receive chat
// messages, but it is not for sale -- phone reveal / masked call,
// offers and bids are refused server-side, and samples never enter
// SEO/sitemap, liquidity counts, saved-search alerts or coins.
// This helper is the one read every such path shares.
//
// Pre-0020 D1 has no is_demo column and therefore no demo marking:
// only that exact missing-column error fails open to "not demo"
// (same optional-column pattern as stampDemoFlags /
// dispatchS15Alerts), never a 500 on old schemas. Any OTHER read
// failure fails CLOSED (treated as demo): callers have usually
// already loaded the listing (phone included on reveal), so a
// transient D1 hiccup on this one read must not become a sample
// phone/offer/bid disclosure. Production is migrated past 0020,
// so the guard is live there.
export const DEMO_LISTING_CODE = 'demo_listing_not_for_sale';

interface DemoDb {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      first<T>(): Promise<T | null>;
      all<T>(): Promise<{ results?: T[] }>;
    };
  };
}

const isPlainObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Only a pre-0020 schema (no is_demo column) may fail open.
 *  Every optional-is_demo fallback in the codebase must gate on
 *  this exact error; any other failure fails closed. */
export function isMissingDemoColumn(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /(no such column|has no column named)[^\n]*is_demo/i.test(msg);
}

/** True only when the row exists in this country with is_demo = 1. */
export async function isDemoListing(
  db: DemoDb, country: string, listingId: string | null | undefined,
): Promise<boolean> {
  if (!db || typeof db.prepare !== 'function' ||
      typeof country !== 'string' || !country ||
      typeof listingId !== 'string' || !listingId) return false;
  try {
    const row: unknown = await db.prepare(
      'SELECT is_demo FROM listings WHERE id = ? AND country_code = ?',
    ).bind(listingId, country).first();
    return isPlainObj(row) && row.is_demo === 1;
  } catch (err) {
    // pre-0020: no demo marking exists; anything else fails closed.
    return !isMissingDemoColumn(err);
  }
}

/** True when any of the ids is a demo listing in this country. */
export async function anyDemoListing(
  db: DemoDb, country: string, listingIds: readonly string[],
): Promise<boolean> {
  const ids = [...new Set(listingIds.filter(
    (id) => typeof id === 'string' && id.length > 0))].slice(0, 100);
  if (!ids.length) return false;
  if (!db || typeof db.prepare !== 'function' ||
      typeof country !== 'string' || !country) return false;
  try {
    const marks = ids.map(() => '?').join(',');
    const found = await db.prepare(
      'SELECT id FROM listings WHERE country_code = ? AND is_demo = 1 ' +
      `AND id IN (${marks}) LIMIT 1`,
    ).bind(country, ...ids).all<{ id: string }>();
    return Array.isArray(found?.results) && found.results.length > 0;
  } catch (err) {
    // pre-0020: no demo marking exists; anything else fails closed.
    return !isMissingDemoColumn(err);
  }
}
