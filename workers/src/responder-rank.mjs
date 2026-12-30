// Fastest-responder ordering (workers/D1 parity with backend
// responder_rank.py). Pure ranking over listing rows whose sellers'
// first-reply medians were measured from real chat history in the
// listing's own country (groupc.mjs firstResponseMinutes +
// responseTimeSummary, the same >=3-sample gate as
// GET /api/sellers/{id}/response-time).
// Honesty rules: a seller ranks only with >= MIN_SAMPLES samples;
// unmeasured sellers sort AFTER every measured seller (absence of
// evidence is not speed); newest (sort_at, then id) breaks ties.
// A live earned upgrade (referral coins, badge visible) ranks
// first, exactly as in browse; it expires with boosted_until.
export const FASTEST_RESPONSE_SORT = 'fastest_response';
export const RESPONDER_MIN_SAMPLES = 3;
// Bounded candidate pool, same bound as the backend sort: medians are
// computed on demand, so the pool is the honest limit of the sort.
export const RESPONDER_POOL_LIMIT = 500;

export function cleanMedian(value, samples) {
  if (!Number.isInteger(samples) || samples < RESPONDER_MIN_SAMPLES) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) ||
      value < 0 || value > 90 * 24 * 60) {
    return null;
  }
  return value;
}

// rows: listing rows with seller_id / sort_at / id / boost fields.
// medians: Map seller_id -> { median_minutes, samples } (or null).
// Returns a new array; inputs are not mutated.
export function rankFastestResponse(rows, medians) {
  const list = Array.isArray(rows) ? rows.filter(
    (r) => r && typeof r === 'object') : [];
  const medianOf = (row) => {
    let raw = null;
    try {
      raw = medians && typeof medians.get === 'function'
        ? medians.get(row.seller_id) : null;
    } catch { raw = null; }
    if (!raw || typeof raw !== 'object') return null;
    return cleanMedian(raw.median_minutes, raw.samples);
  };
  const decorated = list.map((row) => ({ row, median: medianOf(row) }));
  const boostStrength = (row) => {
    const live = typeof row.boost_live_strength === 'number'
      ? row.boost_live_strength
      : (row.boost_kind === 'boost' || row.boost_kind === 'feature') &&
          typeof row.boosted_until === 'number' &&
          row.boosted_until > Date.now()
        ? Math.max(1, row.boost_strength ?? 1)
        : 0;
    return Number.isFinite(live) ? Math.max(0, Math.min(10, live)) : 0;
  };
  decorated.sort((a, b) => {
    const boostDiff = boostStrength(b.row) - boostStrength(a.row);
    if (boostDiff !== 0) return boostDiff;
    const knownA = a.median === null ? 1 : 0;
    const knownB = b.median === null ? 1 : 0;
    if (knownA !== knownB) return knownA - knownB;
    if (a.median !== null && b.median !== null && a.median !== b.median) {
      return a.median - b.median;
    }
    const sortA = typeof a.row.sort_at === 'number' ? a.row.sort_at : 0;
    const sortB = typeof b.row.sort_at === 'number' ? b.row.sort_at : 0;
    if (sortA !== sortB) return sortB - sortA;
    const idA = typeof a.row.id === 'string' ? a.row.id : '';
    const idB = typeof b.row.id === 'string' ? b.row.id : '';
    return idA < idB ? 1 : idA > idB ? -1 : 0;
  });
  return decorated.map((d) => d.row);
}
