// Recommendation ranking (free, no paid priority): pure logic, no I/O.
// Personalized home is built ONLY from the viewer's own signals
// (favorites, recently viewed, saved searches, category/seller/location
// follows, profile city) blended with recency, quality and trust, and
// every item carries explainable reason codes the clients localize.
// Earned-coins featuring (boost) gets only a small capped weight and an
// honest 'featured' reason; money can never buy rank here because no
// purchasable boost exists. Similar-listing scoring keeps the caller's
// tier ladder primary and blends geo/price/recency/quality/trust inside
// a tier instead of a brittle lexicographic chain.

const DAY_MS = 24 * 60 * 60 * 1000;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function safeGet(obj, key) {
  try { return obj[key]; } catch { return undefined; }
}
function cleanId(v) {
  return typeof v === 'string' && v.length >= 1 && v.length <= 128 &&
    !/[\u0000-\u0020\u007f]/.test(v) ? v : null;
}
function finite(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
function nonNeg(v) {
  const n = finite(v);
  return n === null ? 0 : Math.max(0, n);
}
// Exponential decay with a half-life in days; future timestamps clamp
// to full weight, missing timestamps get a neutral half weight.
export function decayWeight(ts, now, halfLifeDays) {
  const t = finite(ts);
  const n = finite(now);
  if (t === null || n === null || !(halfLifeDays > 0)) return 0.5;
  const ageDays = Math.max(0, (n - t) / DAY_MS);
  return Math.pow(0.5, ageDays / halfLifeDays);
}
function addTo(map, key, weight) {
  if (key === null || !(weight > 0)) return;
  map.set(key, (map.get(key) ?? 0) + weight);
}
function normToken(v) {
  if (typeof v !== 'string') return '';
  return v.trim().toLowerCase().slice(0, 80);
}

/** Build an affinity profile from the viewer's own signal rows.
 * Listing-like rows: {category_id, city_id, region_id, seller_id,
 * brand, model, ts}. Saved searches: {category_id, city_id,
 * min_price_minor, max_price_minor, q_norm, ts}. Follows are id lists.
 * Malformed rows are skipped, never thrown on. */
export function buildAffinityProfile(signals, now) {
  const s = isPlainObject(signals) ? signals : {};
  const profile = {
    categories: new Map(), cities: new Map(), regions: new Map(),
    sellers: new Map(), brands: new Map(), models: new Map(),
    followedCategories: new Set(), interestCategories: new Set(),
    followedSellers: new Set(),
    followedLocations: new Set(), savedSearches: [],
    seenListingIds: new Set(), favoriteListingIds: new Set(),
    homeCityId: cleanId(safeGet(s, 'homeCityId')),
    signalCount: 0,
  };
  const ingest = (rows, baseWeight, halfLifeDays, kind) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows.slice(0, 200)) {
      if (!isPlainObject(row)) continue;
      const w = baseWeight * decayWeight(safeGet(row, 'ts'), now, halfLifeDays);
      const category = cleanId(safeGet(row, 'category_id'));
      const city = cleanId(safeGet(row, 'city_id'));
      const region = cleanId(safeGet(row, 'region_id'));
      const seller = cleanId(safeGet(row, 'seller_id'));
      if (!category && !city && !seller) continue;
      profile.signalCount += 1;
      addTo(profile.categories, category, w);
      addTo(profile.cities, city, w * 0.7);
      addTo(profile.regions, region, w * 0.35);
      // A favorite's seller is a weak signal; merely viewing one is not.
      if (kind === 'favorite') addTo(profile.sellers, seller, w * 0.4);
      addTo(profile.brands, normToken(safeGet(row, 'brand')) || null, w * 0.8);
      addTo(profile.models, normToken(safeGet(row, 'model')) || null, w);
      const listingId = cleanId(safeGet(row, 'listing_id') ?? safeGet(row, 'id'));
      if (listingId) {
        profile.seenListingIds.add(listingId);
        if (kind === 'favorite') profile.favoriteListingIds.add(listingId);
      }
    }
  };
  ingest(safeGet(s, 'favorites'), 3, 90, 'favorite');
  ingest(safeGet(s, 'recent'), 2, 30, 'recent');
  const saved = safeGet(s, 'savedSearches');
  if (Array.isArray(saved)) {
    for (const row of saved.slice(0, 50)) {
      if (!isPlainObject(row)) continue;
      const category = cleanId(safeGet(row, 'category_id'));
      const city = cleanId(safeGet(row, 'city_id'));
      const qNorm = normToken(safeGet(row, 'q_norm'));
      if (!category && !city && !qNorm) continue;
      profile.signalCount += 1;
      const w = 2.5 * decayWeight(safeGet(row, 'ts'), now, 120);
      addTo(profile.categories, category, w);
      addTo(profile.cities, city, w * 0.7);
      profile.savedSearches.push({
        categoryId: category, cityId: city,
        minPrice: finite(safeGet(row, 'min_price_minor')),
        maxPrice: finite(safeGet(row, 'max_price_minor')),
        tokens: qNorm.split(/\s+/).filter((t) => t.length >= 3).slice(0, 6),
      });
    }
  }
  const followList = (rows, set, map, weight) => {
    if (!Array.isArray(rows)) return;
    for (const raw of rows.slice(0, 200)) {
      const id = cleanId(isPlainObject(raw) ? safeGet(raw, 'id') : raw);
      if (!id || set.has(id)) continue;
      set.add(id);
      profile.signalCount += 1;
      if (map) addTo(map, id, weight);
    }
  };
  followList(safeGet(s, 'categoryFollows'), profile.followedCategories,
    profile.categories, 2);
  // Onboarding interests: explicit taste, slightly stronger than a
  // follow, but NOT a follow (no alert subscription, reason stays
  // 'your_interests').
  followList(safeGet(s, 'interestCategories'), profile.interestCategories,
    profile.categories, 2.2);
  followList(safeGet(s, 'sellerFollows'), profile.followedSellers,
    profile.sellers, 2.5);
  followList(safeGet(s, 'locationFollows'), profile.followedLocations,
    profile.cities, 1.5);
  if (profile.homeCityId) addTo(profile.cities, profile.homeCityId, 1.2);
  return profile;
}

function capped(map, key, cap) {
  if (!key) return 0;
  return Math.min(cap, map.get(key) ?? 0);
}

/** Quality/trust/recency blend shared by recommended + similar.
 * Engagement is log-capped so view farming cannot dominate affinity;
 * trust uses only stamps already on the row (phone present, identity
 * verified when selected, recent availability confirmation). */
export function qualityScore(row, now) {
  if (!isPlainObject(row)) return 0;
  const created = finite(safeGet(row, 'sort_at')) ??
    finite(safeGet(row, 'created_at'));
  let score = 1.6 * decayWeight(created, now, 14); // recency
  score += Math.min(1.2, Math.log1p(nonNeg(safeGet(row, 'favorite_count'))) * 0.35);
  score += Math.min(0.6, Math.log1p(nonNeg(safeGet(row, 'comment_count'))) * 0.2);
  score += Math.min(0.5, Math.log1p(nonNeg(safeGet(row, 'view_count'))) * 0.07);
  if (safeGet(row, 'seller_has_phone')) score += 0.35;
  if (safeGet(row, 'seller_identity_verified')) score += 0.5;
  const confirmed = finite(safeGet(row, 'availability_confirmed_at'));
  if (confirmed !== null) score += 0.4 * decayWeight(confirmed, now, 7);
  const price = finite(safeGet(row, 'price_minor'));
  if (price !== null && price > 0) score += 0.15;
  const desc = safeGet(row, 'description');
  if (typeof desc === 'string' && desc.trim().length >= 40) score += 0.15;
  return score;
}

export function isBoostLive(row, now) {
  if (!isPlainObject(row)) return false;
  const until = finite(safeGet(row, 'boosted_until'));
  const kind = safeGet(row, 'boost_kind');
  return until !== null && finite(now) !== null && until > now &&
    typeof kind === 'string' && kind.length > 0;
}

/** Score one candidate for the personalized feed. `row` may carry
 * brand/model/title_norm stamps from the caller. Returns
 * {score, reasons[]} with reasons ordered strongest-first. */
export function scoreRecommended(row, profile, now) {
  const reasons = [];
  if (!isPlainObject(row) || !isPlainObject(profile)) {
    return { score: 0, reasons };
  }
  let score = qualityScore(row, now);
  const category = cleanId(safeGet(row, 'category_id'));
  const city = cleanId(safeGet(row, 'city_id'));
  const region = cleanId(safeGet(row, 'region_id'));
  const seller = cleanId(safeGet(row, 'seller_id'));
  const brand = normToken(safeGet(row, 'brand'));
  const model = normToken(safeGet(row, 'model'));

  const catW = capped(profile.categories, category, 6);
  if (catW > 0) {
    score += catW;
    reasons.push(profile.followedCategories.has(category)
      ? 'followed_category' : 'your_interests');
  }
  const modelW = capped(profile.models, model || null, 3);
  const brandW = capped(profile.brands, brand || null, 2);
  if (modelW > 0 || brandW > 0) {
    score += modelW + brandW;
    reasons.push('similar_to_saved');
  }
  if (seller && profile.followedSellers.has(seller)) {
    score += 3;
    reasons.push('followed_seller');
  } else {
    score += capped(profile.sellers, seller, 1.2);
  }
  // Saved-search fit: category/city/price-band/token agreement is the
  // strongest explicit intent a buyer can state for free.
  const price = finite(safeGet(row, 'price_minor'));
  const titleNorm = normToken(safeGet(row, 'title_norm'));
  let savedFit = 0;
  for (const search of profile.savedSearches ?? []) {
    let fit = 0;
    if (search.categoryId && search.categoryId === category) fit += 1.2;
    if (search.cityId && search.cityId === city) fit += 0.6;
    if (price !== null && price > 0 &&
        (search.minPrice === null || price >= search.minPrice) &&
        (search.maxPrice === null || price <= search.maxPrice) &&
        (search.minPrice !== null || search.maxPrice !== null)) fit += 0.6;
    if (titleNorm && search.tokens.some((t) => titleNorm.includes(t))) fit += 0.8;
    savedFit = Math.max(savedFit, fit);
  }
  if (savedFit >= 1.2) {
    score += savedFit;
    reasons.push('saved_search');
  }
  const cityW = capped(profile.cities, city, 2.5);
  if (cityW > 0) {
    score += cityW;
    reasons.push(city === profile.homeCityId ||
      profile.followedLocations.has(city) ? 'your_city' : 'near_you');
  } else {
    score += capped(profile.regions, region, 0.8);
  }
  if (isBoostLive(row, now)) {
    score += 0.8; // earned featuring: visible, never dominant
    reasons.push('featured');
  }
  const created = finite(safeGet(row, 'sort_at')) ??
    finite(safeGet(row, 'created_at'));
  if (created !== null && finite(now) !== null &&
      now - created <= DAY_MS && reasons.length === 0) {
    reasons.push('fresh');
  }
  if (reasons.length === 0) reasons.push('trending');
  return { score, reasons };
}

/** Two-pass diversification: first pass caps per-seller and
 * per-category concentration so one dealer/category cannot flood the
 * rail; second pass backfills in score order so the rail still fills. */
export function diversify(ranked, limit, options = {}) {
  const total = typeof limit === 'number' && Number.isFinite(limit)
    ? Math.max(0, Math.trunc(limit)) : 0;
  if (total === 0 || !Array.isArray(ranked)) return [];
  const maxPerSeller = Math.max(1, Math.trunc(options.maxPerSeller ?? 2) || 2);
  const maxPerCategory = Math.max(2,
    Math.trunc(options.maxPerCategory ?? Math.ceil(total * 0.6)) || 2);
  const picked = [];
  const pickedIds = new Set();
  const sellerCount = new Map();
  const categoryCount = new Map();
  for (const entry of ranked) {
    if (picked.length >= total) break;
    const row = isPlainObject(entry) ? safeGet(entry, 'row') : null;
    const id = cleanId(row && safeGet(row, 'id'));
    if (!id || pickedIds.has(id)) continue;
    const seller = cleanId(safeGet(row, 'seller_id')) ?? '';
    const category = cleanId(safeGet(row, 'category_id')) ?? '';
    if ((sellerCount.get(seller) ?? 0) >= maxPerSeller) continue;
    if ((categoryCount.get(category) ?? 0) >= maxPerCategory) continue;
    picked.push(entry);
    pickedIds.add(id);
    sellerCount.set(seller, (sellerCount.get(seller) ?? 0) + 1);
    categoryCount.set(category, (categoryCount.get(category) ?? 0) + 1);
  }
  if (picked.length < total) {
    for (const entry of ranked) {
      if (picked.length >= total) break;
      const row = isPlainObject(entry) ? safeGet(entry, 'row') : null;
      const id = cleanId(row && safeGet(row, 'id'));
      if (!id || pickedIds.has(id)) continue;
      picked.push(entry);
      pickedIds.add(id);
    }
  }
  return picked;
}

/** Great-circle distance in km, or null when either point is absent
 * or out of range. Coordinates are listing-level public stamps. */
export function haversineKm(lat1, lng1, lat2, lng2) {
  const a = finite(lat1); const b = finite(lng1);
  const c = finite(lat2); const d = finite(lng2);
  if (a === null || b === null || c === null || d === null) return null;
  if (Math.abs(a) > 90 || Math.abs(c) > 90 ||
      Math.abs(b) > 180 || Math.abs(d) > 180) return null;
  if (a === 0 && b === 0) return null; // unset sentinel, not Gulf of Guinea
  if (c === 0 && d === 0) return null;
  const rad = (deg) => (deg * Math.PI) / 180;
  const dLat = rad(c - a);
  const dLng = rad(d - b);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Within-tier similar blend. Tier stays the caller's primary key;
 * this score orders inside a tier: nearer (district/city/region or
 * real distance), closer price, fresher, higher quality/trust. */
export function scoreSimilarWithinTier(input, now) {
  const s = isPlainObject(input) ? input : {};
  const row = safeGet(s, 'row');
  const geo = finite(safeGet(s, 'geo')); // 0 district .. 3 elsewhere
  const priceGap = finite(safeGet(s, 'priceGap')); // relative, 9=unknown
  const distanceKm = finite(safeGet(s, 'distanceKm'));
  let score = qualityScore(row, now);
  if (distanceKm !== null) {
    score += 2.2 * Math.exp(-distanceKm / 60); // ~same city >> far
  } else if (geo !== null) {
    score += [2.2, 1.7, 0.8, 0][Math.max(0, Math.min(3, Math.trunc(geo)))] ?? 0;
  }
  if (priceGap !== null && priceGap < 9) {
    score += 1.4 * Math.exp(-priceGap * 2.5);
  }
  if (isBoostLive(row, now)) score += 0.5;
  return score;
}

/** Explainable similar reasons from the facts the caller verified. */
export function similarReasons(input) {
  const s = isPlainObject(input) ? input : {};
  const reasons = [];
  if (safeGet(s, 'sameModel')) reasons.push('same_model');
  else if (safeGet(s, 'sameBrand')) reasons.push('same_brand');
  if (safeGet(s, 'sameCategory')) reasons.push('same_category');
  else if (safeGet(s, 'sameParent')) reasons.push('related_category');
  const distanceKm = finite(safeGet(s, 'distanceKm'));
  if (distanceKm !== null && distanceKm <= 25) reasons.push('nearby');
  else if (safeGet(s, 'sameCity')) reasons.push('same_city');
  else if (safeGet(s, 'sameRegion')) reasons.push('same_region');
  const priceGap = finite(safeGet(s, 'priceGap'));
  if (priceGap !== null && priceGap <= 0.15) reasons.push('similar_price');
  if (safeGet(s, 'trustedSeller')) reasons.push('trusted_seller');
  return reasons;
}
