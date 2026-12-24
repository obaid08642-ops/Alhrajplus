// Seller-demand signal from zero-result searches (workers/D1 parity
// with backend demand_signal.py; pure functions, no I/O, epoch-ms
// timestamps to match D1 created_at columns).
// Privacy contract: a signal is emitted only with >= MIN_DISTINCT
// distinct searchers (counted by salted hash only); below that
// nothing is emitted at all. Country is part of every grouping key:
// total country isolation. Direct classifieds only: a signal is
// information + a link to the normal publish flow, never payment,
// escrow, shipping or guarantee.
export const DEMAND_MIN_DISTINCT = 5;
export const DEMAND_WINDOW_DAYS = 7;
export const DEMAND_COOLDOWN_DAYS = 3;
export const DEMAND_MAX_SIGNALS = 50;
export const DEMAND_MAX_DIGEST_ITEMS = 3;
const FUTURE_SKEW_MS = 300_000;
const DAY_MS = 86_400_000;

export function normalizeDemandTerm(term) {
  const t = String(term ?? '').normalize('NFKC')
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/إ/g, 'ا').replace(/أ/g, 'ا').replace(/آ/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/[^\w\s؀-ۿ]/gu, ' ')
    .toLowerCase().replace(/\s+/g, ' ').trim();
  return t.slice(0, 60);
}

// Deterministic non-cryptographic key (FNV-1a 64-bit, hex): the key
// only dedupes/cools down within this database, it is not a secret
// and never leaves the server except inside dedupe keys.
export function demandSignalKey(country, category, city, term) {
  const raw = `${country}|${category}|${city || ''}|${term}`;
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= BigInt(raw.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

function cleanEvent(ev, now, windowMs) {
  if (!ev || typeof ev !== 'object') return null;
  const country = String(ev.country_code ?? '').trim().toUpperCase();
  const category = String(ev.category ?? '').trim().toLowerCase().slice(0, 80);
  const city = String(ev.city ?? '').trim().slice(0, 80) || null;
  const term = normalizeDemandTerm(ev.term);
  const searcher = String(ev.searcher_hash ?? '').trim();
  const ts = typeof ev.created_at === 'number' ? ev.created_at : NaN;
  if (!/^[A-Z]{2}$/.test(country) || !category || term.length < 2 ||
      !searcher || !Number.isFinite(ts) ||
      ts > now + FUTURE_SKEW_MS || ts < now - windowMs) {
    return null;
  }
  return { country_code: country, category, city, term, searcher, ts };
}

function strengthOf(distinct) {
  if (distinct >= 25) return 'hot';
  if (distinct >= 10) return 'strong';
  return 'emerging';
}

function summarise(groups, minDistinct) {
  const out = [];
  for (const rows of groups.values()) {
    const distinct = new Set(rows.map((r) => r.searcher)).size;
    if (distinct < minDistinct) continue;
    // One counted search per searcher per UTC day: refresh-spam by a
    // single buyer cannot manufacture a signal.
    const counted = new Set(
      rows.map((r) => `${r.searcher}|${Math.floor(r.ts / DAY_MS)}`));
    const first = rows[0];
    out.push({
      key: demandSignalKey(
        first.country_code, first.category, first.city, first.term),
      country_code: first.country_code,
      category: first.category,
      city: first.city,
      term: first.term,
      distinct_searchers: distinct,
      searches: counted.size,
      strength: strengthOf(distinct),
      first_seen: Math.min(...rows.map((r) => r.ts)),
      last_seen: Math.max(...rows.map((r) => r.ts)),
    });
  }
  return out;
}

// Zero-result events -> seller signals, strongest first. City-level
// signals win; a country/category/term rollup is emitted only when
// no city group for that term passed the threshold.
export function aggregateDemandSignals(events, now) {
  if (typeof now !== 'number' || !Number.isFinite(now)) return [];
  const windowMs = DEMAND_WINDOW_DAYS * DAY_MS;
  const clean = (Array.isArray(events) ? events : [])
    .map((e) => cleanEvent(e, now, windowMs)).filter(Boolean);
  const cityGroups = new Map();
  const rollupGroups = new Map();
  for (const c of clean) {
    const cityKey = [c.country_code, c.category, c.city || '', c.term].join('|');
    const rollKey = [c.country_code, c.category, '', c.term].join('|');
    if (!cityGroups.has(cityKey)) cityGroups.set(cityKey, []);
    cityGroups.get(cityKey).push(c);
    if (!rollupGroups.has(rollKey)) rollupGroups.set(rollKey, []);
    rollupGroups.get(rollKey).push(c);
  }
  const signals = summarise(cityGroups, DEMAND_MIN_DISTINCT);
  const covered = new Set(signals.filter((s) => s.city)
    .map((s) => `${s.country_code}|${s.category}|${s.term}`));
  for (const s of summarise(rollupGroups, DEMAND_MIN_DISTINCT)) {
    if (!covered.has(`${s.country_code}|${s.category}|${s.term}`)) {
      signals.push(s);
    }
  }
  const rank = { hot: 0, strong: 1, emerging: 2 };
  signals.sort((a, b) => rank[a.strength] - rank[b.strength] ||
    b.distinct_searchers - a.distinct_searchers ||
    b.last_seen - a.last_seen ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return signals.slice(0, DEMAND_MAX_SIGNALS);
}

// Pick at most DEMAND_MAX_DIGEST_ITEMS signals for one seller.
// lastSent: Map signal_key -> epoch ms of last send (cooldown).
export function sellerDemandDigest(signals, countryCode,
                                   followedCategories, lastSent, now) {
  const country = String(countryCode ?? '').trim().toUpperCase();
  const followed = new Set((Array.isArray(followedCategories)
    ? followedCategories : [])
    .map((c) => String(c ?? '').trim().toLowerCase()).filter(Boolean));
  if (!/^[A-Z]{2}$/.test(country) || followed.size === 0 ||
      typeof now !== 'number' || !Number.isFinite(now)) {
    return [];
  }
  const cooldownMs = DEMAND_COOLDOWN_DAYS * DAY_MS;
  const items = [];
  for (const s of Array.isArray(signals) ? signals : []) {
    if (!s || typeof s !== 'object') continue;
    if (s.country_code !== country || !followed.has(s.category)) continue;
    let last = null;
    try {
      last = lastSent && typeof lastSent.get === 'function'
        ? lastSent.get(s.key) : null;
    } catch { last = null; }
    if (typeof last === 'number' && Number.isFinite(last) &&
        now - last < cooldownMs) {
      continue;
    }
    items.push({
      key: s.key, category: s.category, city: s.city, term: s.term,
      distinct_searchers: s.distinct_searchers, searches: s.searches,
      strength: s.strength,
      cta_path: '/sell?category=' + encodeURIComponent(s.category) +
        '&city=' + encodeURIComponent(s.city || '') +
        '&q=' + encodeURIComponent(s.term),
    });
    if (items.length >= DEMAND_MAX_DIGEST_ITEMS) break;
  }
  return items;
}
