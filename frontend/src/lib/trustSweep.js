// Final sweep Phase B trust-core labels. Codes mirror
// backend/trust_sweep.py exactly; Arabic values are tr() keys.
// Honesty law: declared != verified, a possession photo is not
// OCR-verified, hidden ratings show no stars until reveal.

export const VERIFICATION_LEVEL_LABELS = Object.freeze({
    phone: "الجوال", // i18n-data: tr() key
    email: "البريد الإلكتروني", // i18n-data: tr() key
    identity: "الهوية", // i18n-data: tr() key
    licence: "الترخيص التجاري/المهني", // i18n-data: tr() key
});

export const VERIFICATION_STATUS_LABELS = Object.freeze({
    verified: "موثّق", // i18n-data: tr() key
    declared: "مُعلن من البائع — غير موثّق", // i18n-data: tr() key
    expired: "منتهٍ — يحتاج تجديدًا", // i18n-data: tr() key
    missing: "غير مكتمل", // i18n-data: tr() key
});

export const VERIFICATION_TIER_LABELS = Object.freeze({
    none: "بدون توثيق", // i18n-data: tr() key
    contact: "تواصل موثّق", // i18n-data: tr() key
    identity: "هوية موثّقة", // i18n-data: tr() key
    licence: "ترخيص موثّق", // i18n-data: tr() key
});

export const LICENCE_TYPE_LABELS = Object.freeze({
    commercial: "سجل تجاري", // i18n-data: tr() key
    real_estate: "ترخيص عقاري", // i18n-data: tr() key
    dealer: "ترخيص معرض/وكيل", // i18n-data: tr() key
    other: "ترخيص آخر", // i18n-data: tr() key
});

export const SERIOUSNESS_EVENT_LABELS = Object.freeze({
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
});

export const SERIOUSNESS_LEVEL_LABELS = Object.freeze({
    high: "جدية عالية", // i18n-data: tr() key
    good: "جدية جيدة", // i18n-data: tr() key
    mixed: "جدية متذبذبة", // i18n-data: tr() key
    low: "جدية منخفضة", // i18n-data: tr() key
});

export const BLIND_RATING_STATUS_LABELS = Object.freeze({
    hidden: "مخفي حتى يقيّم الطرف الآخر أو تنتهي النافذة", // i18n-data: tr() key
    revealed: "ظاهر", // i18n-data: tr() key
});

export const SELLER_OFFER_STATUS_LABELS = Object.freeze({
    pending: "بانتظار الرد", // i18n-data: tr() key
    accepted: "مقبول", // i18n-data: tr() key
    rejected: "مرفوض", // i18n-data: tr() key
    cancelled: "ملغي", // i18n-data: tr() key
    expired: "انتهى دون رد", // i18n-data: tr() key
});

export const TRANSPARENCY_METRIC_LABELS = Object.freeze({
    blind_rating_avg: "متوسط التقييم الأعمى بعد الصفقات المؤكدة", // i18n-data: tr() key
    no_show_rate: "نسبة عدم حضور المعاينات", // i18n-data: tr() key
    verified_seller_share: "نسبة البائعين النشطين موثّقي الهوية", // i18n-data: tr() key
    offer_acceptance_rate: "نسبة قبول عروض الأسعار", // i18n-data: tr() key
    report_resolution: "بلاغات أُغلقت في الفترة", // i18n-data: tr() key
});

export function labelOf(map, code) {
    if (!map || typeof map !== "object" || Array.isArray(map)
        || typeof code !== "string" || code.length > 64
        || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(code)
        || code === "__proto__" || code === "constructor"
        || code === "prototype") {
        return null;
    }
    try {
        if (!Object.prototype.hasOwnProperty.call(map, code)) return null;
        const value = map[code];
        return typeof value === "string" && value.length > 0
            && value.length <= 512 ? value : null;
    } catch (_) { return null; }
}

// A possession badge is fresh only while the server block exists
// and its expiry is ahead; stale renders nothing.
export function possessionFresh(listing, now = Date.now()) {
    let block;
    try { block = listing?.possession; } catch (_) { return false; }
    if (!block || typeof block !== "object" || Array.isArray(block)
        || typeof now !== "number" || !Number.isFinite(now)) return false;
    let raw;
    try { raw = block.badge_expires_at; } catch (_) { return false; }
    if (typeof raw !== "string" || raw.length === 0 || raw.length > 64
        || /[\u0000-\u001f\u007f]/.test(raw)) return false;
    const expires = new Date(raw.trim()).getTime();
    return Number.isFinite(expires) && expires > now;
}
