// Final sweep Phase B trust-core labels. Codes mirror
// backend/trust_sweep.py exactly; Arabic values are tr() keys.
// Honesty law: declared != verified, a possession photo is not
// OCR-verified, hidden ratings show no stars until reveal.

export const VERIFICATION_LEVEL_LABELS = {
    phone: "الجوال", // i18n-data: tr() key
    email: "البريد الإلكتروني", // i18n-data: tr() key
    identity: "الهوية", // i18n-data: tr() key
    licence: "الترخيص التجاري/المهني", // i18n-data: tr() key
};

export const VERIFICATION_STATUS_LABELS = {
    verified: "موثّق", // i18n-data: tr() key
    declared: "مُعلن من البائع — غير موثّق", // i18n-data: tr() key
    expired: "منتهٍ — يحتاج تجديدًا", // i18n-data: tr() key
    missing: "غير مكتمل", // i18n-data: tr() key
};

export const VERIFICATION_TIER_LABELS = {
    none: "بدون توثيق", // i18n-data: tr() key
    contact: "تواصل موثّق", // i18n-data: tr() key
    identity: "هوية موثّقة", // i18n-data: tr() key
    licence: "ترخيص موثّق", // i18n-data: tr() key
};

export const LICENCE_TYPE_LABELS = {
    commercial: "سجل تجاري", // i18n-data: tr() key
    real_estate: "ترخيص عقاري", // i18n-data: tr() key
    dealer: "ترخيص معرض/وكيل", // i18n-data: tr() key
    other: "ترخيص آخر", // i18n-data: tr() key
};

export const SERIOUSNESS_EVENT_LABELS = {
    deal_confirmed: "صفقة مؤكدة من الطرفين", // i18n-data: tr() key
    viewing_completed: "معاينة تمت", // i18n-data: tr() key
    reservation_completed: "حجز اكتمل بصفقة", // i18n-data: tr() key
    rental_completed: "إيجار اكتمل وأُعيد", // i18n-data: tr() key
    offer_accepted: "عرض مقبول", // i18n-data: tr() key
    viewing_no_show: "عدم حضور معاينة أبلغ عنه الطرف الآخر", // i18n-data: tr() key
    reservation_expired_hold: "حجز مقبول انتهى دون إتمام", // i18n-data: tr() key
    reservation_cancelled_after_accept: "إلغاء حجز بعد قبوله", // i18n-data: tr() key
    viewing_cancelled_late: "إلغاء معاينة قبل موعدها بقليل", // i18n-data: tr() key
    rental_no_show: "إيجار مقبول لم يُستلم", // i18n-data: tr() key
};

export const SERIOUSNESS_LEVEL_LABELS = {
    high: "جدية عالية", // i18n-data: tr() key
    good: "جدية جيدة", // i18n-data: tr() key
    mixed: "جدية متذبذبة", // i18n-data: tr() key
    low: "جدية منخفضة", // i18n-data: tr() key
};

export const BLIND_RATING_STATUS_LABELS = {
    hidden: "مخفي حتى يقيّم الطرف الآخر أو تنتهي النافذة", // i18n-data: tr() key
    revealed: "ظاهر", // i18n-data: tr() key
};

export const SELLER_OFFER_STATUS_LABELS = {
    pending: "بانتظار الرد", // i18n-data: tr() key
    accepted: "مقبول", // i18n-data: tr() key
    rejected: "مرفوض", // i18n-data: tr() key
    cancelled: "ملغي", // i18n-data: tr() key
    expired: "انتهى دون رد", // i18n-data: tr() key
};

export const TRANSPARENCY_METRIC_LABELS = {
    blind_rating_avg: "متوسط التقييم الأعمى بعد الصفقات المؤكدة", // i18n-data: tr() key
    no_show_rate: "نسبة عدم حضور المعاينات", // i18n-data: tr() key
    verified_seller_share: "نسبة البائعين النشطين موثّقي الهوية", // i18n-data: tr() key
    offer_acceptance_rate: "نسبة قبول عروض الأسعار", // i18n-data: tr() key
    report_resolution: "بلاغات أُغلقت في الفترة", // i18n-data: tr() key
};

export function labelOf(map, code) {
    if (!map || typeof map !== "object" || typeof code !== "string") {
        return null;
    }
    return Object.prototype.hasOwnProperty.call(map, code)
        ? map[code] : null;
}

// A possession badge is fresh only while the server block exists
// and its expiry is ahead; stale renders nothing.
export function possessionFresh(listing, now = Date.now()) {
    const block = listing?.possession;
    if (!block || typeof block !== "object"
        || typeof block.badge_expires_at !== "string"
        || typeof now !== "number" || !Number.isFinite(now)) return false;
    const expires = new Date(block.badge_expires_at).getTime();
    return Number.isFinite(expires) && expires > now;
}
