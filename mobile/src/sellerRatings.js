// Seller ratings contract helpers (mobile parity with web lib/sellerRatings).
//
// Backend (workers engagement-routes): GET /sellers/:id/ratings returns
// { seller, aggregate: {count, average|null, distribution{1..5}},
//   items: [{id, seller_id, listing_id, stars, body, status,
//            buyer: {id, display_name}, created_at, updated_at}] }.
// POST /sellers/:id/ratings requires {listing_id, stars 1..5, body<=1000}
// (re-rating the same listing edits the buyer's own row).
// DELETE /seller-ratings/:id removes the buyer's own rating.
//
// The storefront/profile UIs previously read a bare array with
// comment/author.name and posted {stars, comment} with no listing_id,
// so the list was always empty and every submit failed validation.
// These helpers are the single place that knows the real shape; all
// payloads are untrusted, so malformed rows are dropped, never faked.

const isRecord = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

export function ratingIdOf(v) {
    if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
    if (typeof v !== "string") return null;
    const id = v.trim();
    return id && id.length <= 128 && !/[\s\u0000-\u001f\u007f]/.test(id) ? id : null;
}

const textOf = (v, cap) => (typeof v === "string" ? v.slice(0, cap) : "");
const countOf = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0
    ? Math.min(1000000000, Math.floor(v)) : 0);

export function normRating(row) {
    if (!isRecord(row)) return null;
    const id = ratingIdOf(row.id);
    if (!id) return null;
    const stars = typeof row.stars === "number" && Number.isInteger(row.stars)
        && row.stars >= 1 && row.stars <= 5 ? row.stars : null;
    if (stars === null) return null;
    const buyer = isRecord(row.buyer) ? row.buyer : {};
    return {
        id,
        seller_id: ratingIdOf(row.seller_id),
        listing_id: ratingIdOf(row.listing_id),
        stars,
        body: textOf(row.body, 1000),
        buyer: { id: ratingIdOf(buyer.id), display_name: textOf(buyer.display_name, 200) },
        created_at: typeof row.created_at === "number" && Number.isFinite(row.created_at)
            ? row.created_at : null,
        updated_at: typeof row.updated_at === "number" && Number.isFinite(row.updated_at)
            ? row.updated_at : null,
        edited: typeof row.created_at === "number"
            && typeof row.updated_at === "number"
            && row.updated_at > row.created_at,
    };
}

export function normRatingsPage(data) {
    const rec = isRecord(data) ? data : {};
    const seen = new Set();
    const items = [];
    if (Array.isArray(rec.items)) {
        for (const raw of rec.items.slice(0, 200)) {
            const row = normRating(raw);
            if (!row || seen.has(row.id)) continue;
            seen.add(row.id);
            items.push(row);
            if (items.length >= 100) break;
        }
    }
    const agg = isRecord(rec.aggregate) ? rec.aggregate : {};
    const count = countOf(agg.count);
    const average = count > 0 && typeof agg.average === "number"
        && Number.isFinite(agg.average) && agg.average >= 1 && agg.average <= 5
        ? Math.round(agg.average * 100) / 100 : null;
    const distRaw = isRecord(agg.distribution) ? agg.distribution : {};
    const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const star of [1, 2, 3, 4, 5]) distribution[star] = countOf(distRaw[star]);
    // P12: pagination truth from the backend (items_total/has_more);
    // aggregate.count is confirmed-deal only and must not drive
    // load-more. Fallback for older backends: a full page may have more.
    const itemsTotal = countOf(rec.items_total) || items.length;
    const hasMore = typeof rec.has_more === "boolean" ? rec.has_more
        : items.length >= 20;
    return { items, aggregate: { count, average, distribution },
        items_total: itemsTotal, has_more: hasMore };
}

// Returns the POST body, or null when the draft cannot succeed:
// no listing context, stars outside 1..5, or an over-long body.
export function ratingPayload({ listingId, stars, body } = {}) {
    const listing_id = ratingIdOf(listingId);
    if (!listing_id) return null;
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) return null;
    const text = typeof body === "string" ? body.trim() : "";
    if (text.length > 1000) return null;
    return { listing_id, stars, body: text };
}

// The signed-in buyer's own rating for this listing, if already listed.
export function ownRatingFor(items, userId, listingId) {
    const uid = ratingIdOf(userId);
    const lid = ratingIdOf(listingId);
    if (!uid || !lid || !Array.isArray(items)) return null;
    return items.find((r) => isRecord(r)
        && ratingIdOf(r.buyer && r.buyer.id) === uid
        && ratingIdOf(r.listing_id) === lid) || null;
}

export function mergeRatingItems(prev, page) {
    const seen = new Set();
    const out = [];
    for (const raw of [...(Array.isArray(prev) ? prev : []),
                       ...(Array.isArray(page) ? page : [])]) {
        const row = normRating(raw);
        if (!row || seen.has(row.id)) continue;
        seen.add(row.id);
        out.push(row);
        if (out.length >= 1000) break;
    }
    return out;
}
