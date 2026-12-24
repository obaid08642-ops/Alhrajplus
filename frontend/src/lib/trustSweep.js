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
        // A label is display text: blank, control/bidi/tag spoofing, or a
        // lone surrogate must render nothing, never a forged trust label.
        // ZWNJ/ZWJ stay (legitimate in Arabic/Persian joining).
        if (typeof value !== "string" || value.trim().length === 0
            || value.length > 512
            || /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/u.test(value)
            || /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(value)) {
            return null;
        }
        return value;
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
        || /[\u0000-\u001f\u007f-\u009f]/.test(raw)) return false;
    // Strict ISO only: Date.parse also accepts free text ("Jan 1, 9999")
    // and silently rolls impossible dates forward (Feb 31 -> Mar 3), and
    // a zone-less value would be read in the device timezone, so moving
    // the device clock/zone could stretch a badge. Zone-less is read as
    // UTC here; a possession badge is short-lived, so a far-future
    // expiry is malformed, not fresh for years.
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?\s*(Z|z|[+-]\d{2}:?\d{2})?)?$/
        .exec(raw.trim());
    if (!m) return false;
    const [, y, mo, d, hh = "0", mm = "0", ss = "0", frac = "", zone] = m;
    const ms = Number((frac + "000").slice(0, 3));
    let expires = Date.UTC(+y, +mo - 1, +d, +hh, +mm, +ss, ms);
    const check = new Date(expires);
    if (check.getUTCFullYear() !== +y || check.getUTCMonth() !== +mo - 1
        || check.getUTCDate() !== +d || check.getUTCHours() !== +hh
        || check.getUTCMinutes() !== +mm || check.getUTCSeconds() !== +ss) {
        return false;
    }
    if (zone && zone !== "Z" && zone !== "z") {
        const sign = zone[0] === "-" ? -1 : 1;
        const digits = zone.slice(1).replace(":", "");
        const offH = +digits.slice(0, 2), offM = +digits.slice(2);
        if (offH > 14 || offM > 59 || (offH === 14 && offM !== 0)) return false;
        expires -= sign * (offH * 60 + offM) * 60000;
    }
    return Number.isFinite(expires) && expires > now
        && expires - now <= 366 * 24 * 60 * 60 * 1000;
}
