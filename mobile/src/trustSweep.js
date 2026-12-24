// Final sweep Phase B trust-core labels. Codes mirror
// backend/trust_sweep.py exactly; Arabic values are tr() keys.
// Honesty law: declared != verified, a possession photo is not
// OCR-verified, hidden ratings show no stars until reveal.
// Label maps are frozen: no consumer may rewrite declared into
// verified (or drop the hidden-rating label) at runtime.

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

// Includes the Arabic letter mark (U+061C), deprecated bidi
// controls (U+206A-206F), Mongolian vowel separator (U+180E) and
// tag characters (U+E0000-E01FF): all invisible/spoofing in a
// rendered trust label. ZWJ/ZWNJ stay allowed (real Arabic text).
const UNSAFE_LABEL_TEXT = /[\u0000-\u001f\u007f-\u009f\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2066-\u206f\ufeff\u{e0000}-\u{e01ff}]/u;
// A lone surrogate renders as a replacement glyph and can smuggle
// a split code point past the checks above.
function hasLoneSurrogate(text) {
    for (let i = 0; i < text.length; i += 1) {
        const c = text.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) {
            const next = text.charCodeAt(i + 1);
            if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
            i += 1;
        } else if (c >= 0xdc00 && c <= 0xdfff) return true;
    }
    return false;
}
const isUnsafeLabelText = (text) => UNSAFE_LABEL_TEXT.test(text)
    || hasLoneSurrogate(text);
export function labelOf(map, code) {
    let value;
    try {
        // Array.isArray itself throws on a revoked proxy, so the
        // whole shape check belongs inside the guard.
        if (!map || typeof map !== "object" || Array.isArray(map)
            || typeof code !== "string" || code.length === 0
            || code.length > 128 || isUnsafeLabelText(code)
            || /\s/.test(code)) {
            return null;
        }
        value = Object.prototype.hasOwnProperty.call(map, code)
            ? map[code] : null;
    } catch (e) {
        return null;
    }
    // Labels are short strings; anything else is malformed server
    // data and must render as no label, never as an object/number.
    // Bidi/control characters in the value would spoof the rendered
    // trust label (declared dressed as verified), so reject them too.
    if (typeof value !== "string" || value.length > 512
        || isUnsafeLabelText(value)) return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

// A possession badge is fresh only while the server block exists
// and its expiry is ahead; stale renders nothing.
// A possession badge is a short-lived proof; an expiry years out
// is malformed server data, not a fresh badge.
export const MAX_POSSESSION_HORIZON_MS = 366 * 24 * 60 * 60 * 1000;

// Strict ISO-8601 instant only. Date.parse leniency accepted
// "Dec 25, 2026", "2026/12/25", date-only and timezone-less
// strings (read in device-local time, so the same badge was fresh
// longer on some phones), and some engines roll impossible dates
// (Feb 30) into March instead of rejecting them. Components are
// range-checked and round-tripped through Date.UTC so a rollover
// can never extend a badge.
const ISO_INSTANT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;
function parseIsoInstant(text) {
    const m = ISO_INSTANT_RE.exec(text);
    if (!m) return null;
    const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
    if (month < 1 || month > 12 || day < 1 || day > 31
        || hour > 23 || minute > 59 || second > 59) return null;
    const ms = m[7] ? Number((m[7] + "000").slice(0, 3)) : 0;
    let offsetMs = 0;
    if (m[8] !== "Z") {
        const offHour = Number(m[8].slice(1, 3));
        const offMinute = Number(m[8].slice(4, 6));
        if (offHour > 14 || offMinute > 59
            || (offHour === 14 && offMinute !== 0)) return null;
        offsetMs = (offHour * 60 + offMinute) * 60000
            * (m[8][0] === "-" ? -1 : 1);
    }
    const utc = Date.UTC(year, month - 1, day, hour, minute, second, ms);
    const check = new Date(utc);
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1
        || check.getUTCDate() !== day || check.getUTCHours() !== hour
        || check.getUTCMinutes() !== minute
        || check.getUTCSeconds() !== second) return null;
    return utc - offsetMs;
}

export function possessionFresh(listing, now = Date.now()) {
    let expiresAt;
    try {
        const block = listing?.possession;
        if (!block || typeof block !== "object" || Array.isArray(block)) {
            return false;
        }
        expiresAt = block.badge_expires_at;
    } catch (e) {
        return false;
    }
    if (typeof expiresAt !== "string" || expiresAt.length === 0
        || expiresAt.length > 64 || expiresAt !== expiresAt.trim()
        || isUnsafeLabelText(expiresAt)
        || typeof now !== "number" || !Number.isFinite(now)
        || now <= 0) return false;
    const expires = parseIsoInstant(expiresAt);
    return expires !== null && expires > now
        && expires - now <= MAX_POSSESSION_HORIZON_MS;
}
