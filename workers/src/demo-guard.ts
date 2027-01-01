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

/** True when the row exists in this country with is_demo = 1.
 *  No listing id at all (a call with no listing context) is not a
 *  sample; but a named listing whose check cannot run (missing
 *  DB/country) or whose stored flag is garbage (anything but the
 *  schema's 0/1) fails CLOSED, exactly like anyDemoListing -- the
 *  old code returned "not demo" for both, so a broken actor/country
 *  wiring silently disabled the guard on phone/offer/bid paths.
 *  A missing row stays false: existence in this country is the
 *  caller's own 404 job, and a foreign/missing id is not a sample. */
export async function isDemoListing(
  db: DemoDb, country: string, listingId: string | null | undefined,
): Promise<boolean> {
  if (typeof listingId !== 'string' || !listingId) return false;
  if (!db || typeof db.prepare !== 'function' ||
      typeof country !== 'string' || !country) return true;
  try {
    const row: unknown = await db.prepare(
      'SELECT is_demo FROM listings WHERE id = ? AND country_code = ?',
    ).bind(listingId, country).first();
    if (row === null || row === undefined) return false;
    if (!isPlainObj(row)) return true;
    return row.is_demo !== 0;
  } catch (err) {
    // pre-0020: no demo marking exists; anything else fails closed.
    return !isMissingDemoColumn(err);
  }
}

/** True when any of the ids is a demo listing in this country. */
export async function anyDemoListing(
  db: DemoDb, country: string, listingIds: readonly string[],
): Promise<boolean> {
  const ids = [...new Set((Array.isArray(listingIds) ? listingIds : [])
    .filter((id) => typeof id === 'string' && id.length > 0))];
  if (!ids.length) return false;
  // Fail closed when the check cannot run at all: the old
  // fail-open returned "not demo" for a missing DB/country, and
  // silently truncated to the first 100 ids, so a sample past
  // position 100 in a bundle was never checked.
  if (!db || typeof db.prepare !== 'function' ||
      typeof country !== 'string' || !country) return true;
  if (ids.length > 1000) return true;
  try {
    // Chunk 90, not 100: country_code binds too, and D1 caps a
    // statement at 100 bound parameters (100 ids + country = 101
    // would fail the whole guard query on a full chunk).
    for (let i = 0; i < ids.length; i += 90) {
      const chunk = ids.slice(i, i + 90);
      const marks = chunk.map(() => '?').join(',');
      const found = await db.prepare(
        'SELECT id FROM listings WHERE country_code = ? AND is_demo <> 0 ' +
        `AND id IN (${marks}) LIMIT 1`,
      ).bind(country, ...chunk).all<{ id: string }>();
      if (!found || !Array.isArray(found.results)) return true;
      if (found.results.length > 0) return true;
    }
    return false;
  } catch (err) {
    // pre-0020: no demo marking exists; anything else fails closed.
    return !isMissingDemoColumn(err);
  }
}
