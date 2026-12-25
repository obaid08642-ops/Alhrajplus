// Market-gap scorer — Workers port of backend/market_gap.py score_gaps.
// Pure + fail-closed: malformed rows/counts contribute 0, small samples
// are suppressed (min_demand), output is an admin action queue only.
// Direct classifieds: no payments/escrow/shipping/guarantee anywhere.
const num = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0;
const str = (v, max = 120) =>
  typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v)
    ? v : null;

export function scoreGaps(demandRows, supplyRows, minDemand = 5, limit = 50) {
  const min = Number.isInteger(minDemand) && minDemand >= 1 && minDemand <= 1000
    ? minDemand : 5;
  const lim = Number.isInteger(limit) && limit >= 1 ? Math.min(limit, 200) : 50;
  const supply = new Map();
  for (const r of Array.isArray(supplyRows) ? supplyRows.slice(0, 2000) : []) {
    if (!r || typeof r !== 'object') continue;
    const cc = str(r.country_code, 2), cat = str(r.category), city = str(r.city) ?? '';
    if (!cc || !cat) continue;
    const key = `${cc}|${cat}|${city}`;
    supply.set(key, (supply.get(key) ?? 0) + num(r.active_listings));
  }
  const out = [];
  for (const r of Array.isArray(demandRows) ? demandRows.slice(0, 2000) : []) {
    if (!r || typeof r !== 'object') continue;
    const cc = str(r.country_code, 2), cat = str(r.category), city = str(r.city) ?? '';
    if (!cc || !cat) continue;
    const zero = num(r.zero_searches), wanted = num(r.buy_requests);
    const demand = zero + 3 * wanted; // a buy request is explicit intent
    if (demand < min) continue;
    const active = supply.get(`${cc}|${cat}|${city}`) ?? 0;
    const score = Math.round(
      (Math.log1p(demand) * 10 / (1 + Math.log1p(active))) * 100) / 100;
    const action = active === 0 ? 'seed_supply'
      : zero >= 3 * Math.max(1, wanted) ? 'fix_synonyms' : 'grow_supply';
    out.push({ country_code: cc, category: cat, city, zero_searches: zero,
      buy_requests: wanted, demand, active_listings: active,
      gap_score: score, action });
  }
  out.sort((a, b) => b.gap_score - a.gap_score || b.demand - a.demand);
  return out.slice(0, lim);
}
