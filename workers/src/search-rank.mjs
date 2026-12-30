// Search/similar ranking helpers (free, deterministic, no paid priority).
// Model-family ladder: exact model > drop one trim suffix (Pro Max ->
// Pro) > base model (15) > adjacent generation (14/16 same trim) >
// same brand. Used by similar-listings tiers and zero-result query
// relaxation, so "iPhone 15 Pro Max" in a city with none still finds
// 15 Pro, then 15, instead of an empty page. Pure logic, node-tested.
import { normalizeArabic, tokenize } from './logic.mjs';

const TRIM_SUFFIXES = new Set([
  'max', 'ultra', 'plus', 'pro', 'mini', 'lite', 'fe', 'se', 'air',
  'note', 'edge', 'prime', 'neo', 'xl', 'xs', 'xr',
  'ماكس', 'الترا', 'بلس', 'برو', 'ميني', 'لايت', 'اير', 'نوت',
]);

function modelTokens(raw) {
  return tokenize(normalizeArabic(String(raw ?? ''))).slice(0, 8);
}

/** Strip trailing trim suffixes one at a time: ladder of weaker models. */
export function modelLadder(raw) {
  const toks = modelTokens(raw);
  if (!toks.length) return [];
  const out = [toks.join(' ')];
  let cur = [...toks];
  while (cur.length > 1 && TRIM_SUFFIXES.has(cur[cur.length - 1])) {
    cur = cur.slice(0, -1);
    out.push(cur.join(' '));
  }
  return out;
}

/**
 * Tier for a candidate model vs base model (lower = closer):
 * 0 exact, 1 one trim dropped, 2 base family, 3 adjacent generation
 * (same non-numeric tokens, number differs by 1), null unrelated.
 */
export function modelFamilyTier(baseModel, candidateModel) {
  const base = modelTokens(baseModel);
  const cand = modelTokens(candidateModel);
  if (!base.length || !cand.length) return null;
  const candStr = cand.join(' ');
  const ladder = modelLadder(baseModel);
  const idx = ladder.indexOf(candStr);
  if (idx === 0) return 0;
  if (idx === 1) return 1;
  if (idx > 1) return 2;
  // Candidate is a stronger trim of the base (base 15, cand 15 Pro):
  // same family, tier 2.
  if (modelLadder(candidateModel).includes(base.join(' '))) return 2;
  // Adjacent generation: identical except one numeric token ±1.
  if (base.length === cand.length) {
    let diffs = 0;
    for (let i = 0; i < base.length; i += 1) {
      if (base[i] === cand[i]) continue;
      const a = Number(base[i]); const b = Number(cand[i]);
      if (Number.isFinite(a) && Number.isFinite(b) &&
          Math.abs(a - b) === 1 && /^\d+$/.test(base[i]) &&
          /^\d+$/.test(cand[i])) diffs += 1;
      else return null;
    }
    if (diffs === 1) return 3;
  }
  return null;
}

/**
 * Zero-result relaxation queries for a free-text search, strongest
 * first: drop trailing trim suffixes one at a time
 * ("iphone 15 pro max" -> "iphone 15 pro" -> "iphone 15").
 * Never drops the last remaining token, never invents terms.
 */
export function relaxedModelQueries(query) {
  const toks = tokenize(query).slice(0, 8);
  if (toks.length < 2) return [];
  const out = [];
  let cur = [...toks];
  while (cur.length > 1 && TRIM_SUFFIXES.has(cur[cur.length - 1])) {
    cur = cur.slice(0, -1);
    out.push(cur.join(' '));
  }
  return out;
}

/**
 * Seller-diversity re-rank for a scored similar list: a seller's
 * first item keeps its place, later items from the same seller are
 * deferred behind other sellers (maxPerSeller in the visible page),
 * then fill remaining slots in original order so the page is never
 * half-empty. Reorder only; nothing is dropped.
 */
export function diversifyBySeller(items, limit, maxPerSeller = 2) {
  const cap = Number.isInteger(limit) && limit > 0 ? limit : items.length;
  const per = Number.isInteger(maxPerSeller) && maxPerSeller > 0
    ? maxPerSeller : 2;
  const counts = new Map();
  const first = []; const deferred = [];
  for (const item of items) {
    const seller = item?.row?.seller_id ?? item?.seller_id ?? null;
    const n = seller === null ? 0 : (counts.get(seller) ?? 0);
    if (seller === null || n < per) {
      first.push(item);
      if (seller !== null) counts.set(seller, n + 1);
    } else deferred.push(item);
  }
  return [...first, ...deferred].slice(0, cap);
}

/** Freshness bucket (days) for tie-breaking: newer wins, bounded. */
export function freshnessBucket(sortAt, now) {
  const t = typeof sortAt === 'number' && Number.isFinite(sortAt)
    ? sortAt : 0;
  if (!t || !now) return 4;
  const days = (now - t) / 86400000;
  if (days <= 1) return 0;
  if (days <= 7) return 1;
  if (days <= 30) return 2;
  if (days <= 90) return 3;
  return 4;
}
