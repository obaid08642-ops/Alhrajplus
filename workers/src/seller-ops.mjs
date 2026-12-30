// Seller trust/ops pure helpers (mirror backend/seller_ops.py):
// pre-publish duplicate warning against the seller's OWN live
// listings, honest profile completeness, stale-listing attention
// reasons. Advisory only; no payments, no ranking input.
const STOP = new Set(['للبيع', 'للايجار', 'للإيجار', 'بيع', 'جديد',
  'مستعمل', 'for', 'sale', 'the', 'a', 'an']);
const FOLD = { 'ة': 'ه', 'ى': 'ي', 'إ': 'ا', 'أ': 'ا', 'آ': 'ا',
  'ؤ': 'و', 'ئ': 'ي', 'ـ': '' };

export function duplicateTokens(text) {
  if (typeof text !== 'string') return new Set();
  const folded = text.slice(0, 300).normalize('NFKD').toLowerCase()
    .replace(/[ً-ٰٟ]/g, '')
    .replace(/[٠-٩۰-۹]/g, (d) => String(
      '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹'.indexOf(d) % 10))
    .replace(/[ةىإأآؤئـ]/g, (c) => FOLD[c] ?? c);
  return new Set((folded.match(/[0-9a-z؀-ۿ]+/g) ?? [])
    .filter((t) => t.length > 1 && !STOP.has(t)));
}

const amount = (v) => (typeof v === 'number' && Number.isFinite(v)
  && v > 0 ? v : null);

export function duplicateCandidates(draft, ownListings, limit = 5) {
  const d = draft && typeof draft === 'object' ? draft : {};
  const tokens = duplicateTokens(d.title);
  if (tokens.size < 2) return [];
  const category = typeof d.category === 'string'
    ? d.category.trim().toLowerCase() : '';
  const city = typeof d.city === 'string' ? d.city.trim().toLowerCase() : '';
  const price = amount(d.price);
  const exclude = typeof d.listing_id === 'string' ? d.listing_id : '';
  const out = [];
  for (const row of (Array.isArray(ownListings) ? ownListings : []).slice(0, 500)) {
    if (!row || typeof row !== 'object') continue;
    const id = typeof row.id === 'string' ? row.id : '';
    if (!id || id === exclude) continue;
    const status = typeof row.status === 'string'
      ? row.status.toLowerCase() : 'active';
    if (status !== 'active' && status !== 'pending'
        && status !== 'pending_review') continue;
    const rowCat = typeof row.category === 'string'
      ? row.category.trim().toLowerCase() : '';
    if (category && rowCat && category !== rowCat) continue;
    const other = duplicateTokens(row.title);
    if (other.size < 2) continue;
    const inter = [...tokens].filter((t) => other.has(t)).length;
    const sim = inter / (tokens.size + other.size - inter);
    if (sim < 0.45) continue;
    const rowPrice = amount(row.price);
    const closePrice = !!(price && rowPrice
      && Math.abs(price - rowPrice) <= 0.10 * Math.max(price, rowPrice));
    const sameCity = !!(city && typeof row.city === 'string'
      && city === row.city.trim().toLowerCase());
    if (sim < 0.6 && !closePrice && !sameCity) continue;
    const reasons = [sim >= 0.999 ? 'same_title' : 'similar_title'];
    if (category && rowCat) reasons.push('same_category');
    if (closePrice) reasons.push('close_price');
    if (sameCity) reasons.push('same_city');
    out.push({ id, title: String(row.title ?? '').slice(0, 200),
      similarity: Math.round(sim * 100), reasons, status });
  }
  out.sort((a, b) => b.similarity - a.similarity
    || a.id.localeCompare(b.id));
  return out.slice(0, Math.max(1, Math.min(10, limit || 5)));
}

const PROFILE_ITEMS = [['avatar', 20], ['display_name', 15],
  ['city', 15], ['phone_verified', 25], ['bio', 15],
  ['email_verified', 10]];

export function profileCompleteness(user) {
  const u = user && typeof user === 'object' ? user : {};
  const text = (k) => (typeof u[k] === 'string' ? u[k].trim() : '');
  const done = {
    avatar: !!(text('avatar_url') || text('avatar_media_id')),
    display_name: (text('name') || text('display_name')).length >= 2,
    city: !!(text('city') || text('city_id') || text('location_id')),
    phone_verified: u.phone_verified === true
      || (typeof u.phone_verified_at === 'number'
        && u.phone_verified_at > 0),
    bio: text('bio').length >= 20,
    email_verified: u.email_verified === true
      || (typeof u.email_verified_at === 'number'
        && u.email_verified_at > 0),
  };
  const items = PROFILE_ITEMS.map(([key, points]) => (
    { key, points, done: !!done[key] }));
  return { score: items.reduce((s, i) => s + (i.done ? i.points : 0), 0),
    max_score: 100, items,
    missing: items.filter((i) => !i.done).map((i) => i.key) };
}

export function attentionReasons(listing, nowMs) {
  const l = listing && typeof listing === 'object' ? listing : {};
  const now = typeof nowMs === 'number' && Number.isFinite(nowMs)
    ? nowMs : Date.now();
  if (l.status !== undefined && l.status !== 'active') return [];
  if (typeof l.expires_at === 'number' && l.expires_at <= now) return [];
  if (typeof l.created_at !== 'number' || l.created_at > now) return [];
  const ageDays = Math.floor((now - l.created_at) / 86400000);
  const views = typeof l.views === 'number' && Number.isFinite(l.views)
    && l.views >= 0 ? l.views : 0;
  const reasons = [];
  if (ageDays >= 14 && views < 20) reasons.push('stale_low_views');
  if (typeof l.quality_score === 'number'
      && Number.isFinite(l.quality_score) && l.quality_score < 50) {
    reasons.push('low_quality');
  }
  if (ageDays >= 7 && typeof l.media_count === 'number'
      && l.media_count < 3) reasons.push('few_photos');
  return reasons;
}
