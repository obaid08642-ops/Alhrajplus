// S32b (U-082/U-083) pure helpers: card decision stats labels,
// giveaway/entity kinds. Honesty rules mirror backend free_growth:
// a missing counter renders nothing, response time only with its
// measured sample size, intentional zero only when labelled.
const isRecord = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const count = (v) => {
    if (typeof v === "boolean" || v == null) return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
};

export const RESPONSE_BUCKET_LABELS = {
    within_hour: "يرد عادة خلال ساعة", // i18n-data: tr() key
    same_day: "يرد عادة في نفس اليوم", // i18n-data: tr() key
    within_day: "يرد عادة خلال يوم", // i18n-data: tr() key
    slower: "يرد عادة بعد أكثر من يوم", // i18n-data: tr() key
};

export const GIVEAWAY_KIND_LABELS = {
    giveaway: "عطاء مجاني", // i18n-data: tr() key
    reuse: "إعادة استخدام", // i18n-data: tr() key
    donation: "تبرع", // i18n-data: tr() key
};

export const ENTITY_KIND_LABELS = {
    showroom: "معرض", // i18n-data: tr() key
    agency: "وكالة", // i18n-data: tr() key
    store: "متجر", // i18n-data: tr() key
};

export const CLAIM_STATUS_LABELS = {
    pending: "معلّق", // i18n-data: tr() key
    accepted: "مقبول", // i18n-data: tr() key
    declined: "مرفوض", // i18n-data: tr() key
    cancelled: "ملغي", // i18n-data: tr() key
};

/** Normalized card stats or null when nothing honest to show. */
export function cardStatsOf(listing) {
    const raw = isRecord(listing?.card_stats) ? listing.card_stats : null;
    if (!raw) return null;
    const resp = isRecord(raw.response) ? raw.response : null;
    const samples = resp ? count(resp.samples) : null;
    const bucket = resp && RESPONSE_BUCKET_LABELS[resp.bucket]
        && samples != null && samples >= 3 ? resp.bucket : null;
    const stats = {
        views: count(raw.views),
        favorites: count(raw.favorites),
        ageDays: count(raw.age_days),
        responseBucket: bucket,
        responseSamples: bucket ? samples : null,
    };
    return Object.values(stats).some((v) => v != null) ? stats : null;
}

export function giveawayBlockOf(listing) {
    const raw = isRecord(listing?.giveaway_block)
        ? listing.giveaway_block
        : isRecord(listing?.giveaway) ? listing.giveaway : null;
    if (!raw || !GIVEAWAY_KIND_LABELS[raw.kind]) return null;
    return {
        kind: raw.kind,
        condition: typeof raw.condition === "string" ? raw.condition : null,
        pickupOnly: raw.pickup_only !== false,
        claimed: raw.state === "claimed",
    };
}
