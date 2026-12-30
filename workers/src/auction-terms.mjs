// Shared auction contract (S04): one parser for every publish path
// (direct create, draft publish, explicit auction create, relist) so a
// listing flagged as an auction can never be published without its
// auction row, and clients speak exactly one set of fields.
//
// Canonical terms (money is integer minor units, times epoch ms):
//   { start_price_minor, min_increment_minor, buy_now_price_minor,
//     reserve_price_minor, starts_at, ends_at }
// Legacy client aliases are accepted on input only (major-unit
// starting_bid/min_increment/buy_now_price/reserve_price, duration
// strings like "7_days", ISO end_date/end_time); output is always
// canonical plus display aliases added by auctionView.
//
// No money moves through the platform: an auction records bids and a
// winner; the parties agree and settle directly, off-platform.

import { majorToMinor as isoMajorToMinor } from './currency.mjs';

const MAX_MONEY = 9_000_000_000_000;
const MAX_AUCTION_MS = 30 * 86400_000;
const DAY_MS = 86400_000;

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function cleanInt(v, min, max) {
  return Number.isSafeInteger(v) && v >= min && v <= max;
}
/** Major-unit client amount -> integer minor, or null when malformed. */
function majorToMinor(v, currency) {
  if (typeof v === 'string' && v.trim() !== '') v = Number(v);
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null;
  const minor = isoMajorToMinor(v, currency ?? 'SAR');
  return minor !== null && cleanInt(minor, 0, MAX_MONEY) ? minor : null;
}
function parseTimeMs(v) {
  if (Number.isSafeInteger(v) && v > 0) return v;
  if (typeof v === 'string' && v.trim()) {
    const t = Date.parse(v);
    if (Number.isSafeInteger(t) && t > 0) return t;
  }
  return null;
}
function durationMs(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
    // Bare numbers are days in the legacy forms (1/3/7/14/30).
    return Math.round(v * DAY_MS);
  }
  if (typeof v === 'string') {
    const m = /^(\d{1,3})[ _-]?(day|days|d)?$/i.exec(v.trim());
    if (m) return Number(m[1]) * DAY_MS;
    if (v.trim() === 'custom_date') return null;
  }
  return null;
}

/**
 * Is this publish payload an auction? Explicit `auction` object,
 * legacy attrs/custom_fields is_auction, listing_format/format
 * 'auction', category 'auctions', or price_type 'auction'.
 */
export function isAuctionPayload(body, attrs) {
  const b = isObj(body) ? body : {};
  const a = isObj(attrs) ? attrs : {};
  const cf = isObj(b.custom_fields) ? b.custom_fields : {};
  return isObj(b.auction)
    || a.is_auction === true || cf.is_auction === true
    || b.listing_format === 'auction' || b.format === 'auction'
    || a.listing_format === 'auction'
    || b.category === 'auctions' || b.price_type === 'auction';
}

/**
 * Parse + validate auction terms from a publish/create payload.
 * Returns null when the payload is not an auction at all,
 * { error: 'auction_terms_invalid' } when it claims to be one but the
 * terms are malformed (never silently downgraded to a fixed listing),
 * or { terms } with canonical fields. `priceMinor` is the listing
 * price used as the default start price.
 */
export function parseAuctionTerms(body, attrs, now, priceMinor, currency) {
  if (!isAuctionPayload(body, attrs)) return null;
  const b = isObj(body) ? body : {};
  const a = isObj(attrs) ? attrs : {};
  const cf = isObj(b.custom_fields) ? b.custom_fields : {};
  const src = { ...cf, ...a, ...(isObj(b.auction) ? b.auction : {}) };
  const pickMinor = (minorKey, majorKeys) => {
    if (src[minorKey] !== undefined && src[minorKey] !== null) {
      return cleanInt(src[minorKey], 0, MAX_MONEY) ? src[minorKey] : 'bad';
    }
    for (const k of majorKeys) {
      if (src[k] !== undefined && src[k] !== null && src[k] !== '') {
        const v = majorToMinor(src[k], currency);
        return v === null ? 'bad' : v;
      }
    }
    return undefined;
  };
  let start = pickMinor('start_price_minor',
    ['starting_bid', 'starting_price', 'start_price']);
  if (start === undefined) {
    start = cleanInt(priceMinor, 0, MAX_MONEY) ? priceMinor : 0;
  }
  let increment = pickMinor('min_increment_minor',
    ['min_increment', 'bid_increment', 'increment']);
  if (increment === undefined) {
    increment = Math.max(100, Math.round((start || 0) * 0.01));
  }
  const buyNow = pickMinor('buy_now_price_minor', ['buy_now_price']);
  const reserve = pickMinor('reserve_price_minor', ['reserve_price']);
  if ([start, increment, buyNow, reserve].includes('bad')
      || !cleanInt(start, 0, MAX_MONEY)
      || !cleanInt(increment, 1, MAX_MONEY)
      || (buyNow !== undefined && !cleanInt(buyNow, 1, MAX_MONEY))
      || (reserve !== undefined && !cleanInt(reserve, 0, MAX_MONEY))) {
    return { error: 'auction_terms_invalid' };
  }
  if (buyNow !== undefined && buyNow <= start) {
    return { error: 'auction_terms_invalid' };
  }
  if (buyNow !== undefined && reserve !== undefined && reserve > buyNow) {
    return { error: 'auction_terms_invalid' };
  }
  const startsRaw = src.starts_at ?? src.start_at;
  const startsAt = startsRaw === undefined || startsRaw === null
    ? now : parseTimeMs(startsRaw);
  const endsRaw = src.ends_at ?? src.end_at ?? src.end_date
    ?? src.end_time ?? src.auction_end_at;
  let endsAt = parseTimeMs(endsRaw);
  // Present-but-malformed schedule fields are invalid, never silently
  // replaced with defaults (float ends_at, garbage date strings).
  if ((startsRaw !== undefined && startsRaw !== null && startsAt === null)
      || (endsRaw !== undefined && endsRaw !== null && endsRaw !== ''
        && endsAt === null)) {
    return { error: 'auction_terms_invalid' };
  }
  if (endsAt === null) {
    const dur = durationMs(src.auction_duration ?? src.duration_days
      ?? src.duration) ?? 7 * DAY_MS;
    endsAt = (startsAt ?? now) + dur;
  }
  if (startsAt === null || endsAt === null
      || startsAt < now - 5 * 60_000
      || startsAt > now + MAX_AUCTION_MS
      || endsAt <= startsAt
      || endsAt <= now
      || endsAt - startsAt > MAX_AUCTION_MS) {
    return { error: 'auction_terms_invalid' };
  }
  return {
    terms: {
      start_price_minor: start,
      min_increment_minor: increment,
      buy_now_price_minor: buyNow ?? null,
      reserve_price_minor: reserve ?? null,
      starts_at: startsAt,
      ends_at: endsAt,
    },
  };
}

/** Public bidder label: first visible character + mask, never the id. */
export function maskedBidderName(name) {
  const clean = typeof name === 'string'
    ? name.replace(/[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff]/g, '')
      .trim().slice(0, 80)
    : '';
  if (!clean) return 'مزايد';
  const first = [...clean][0];
  return `${first}***`;
}
