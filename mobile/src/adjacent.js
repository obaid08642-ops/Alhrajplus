// Final sweep Phase A adjacent features: shared label maps + pure
// helpers. Codes mirror backend/adjacent_features.py exactly; Arabic
// values are tr() keys. Honesty law: no payments/escrow anywhere —
// every flow records an agreement for the offline deal only, and a
// sold price is public only when both parties confirmed + consented.

export const MODE_LABELS = {
    standard: "بيع عادي", // i18n-data: tr() key
    barter: "مقايضة — عندي / أريد بدلًا", // i18n-data: tr() key
    rental: "إيجار باليوم", // i18n-data: tr() key
};

export const CASH_DIFFERENCE_LABELS = {
    none: "بدلًا ببدل دون فرق نقدي", // i18n-data: tr() key
    pay: "أدفع فرقًا نقديًا عند الحاجة", // i18n-data: tr() key
    receive: "آخذ فرقًا نقديًا عند الحاجة", // i18n-data: tr() key
    either: "الفرق النقدي قابل للتفاوض", // i18n-data: tr() key
};

export const BUNDLE_STATUS_LABELS = {
    pending: "بانتظار رد البائع", // i18n-data: tr() key
    countered: "عرض مضاد من البائع", // i18n-data: tr() key
    accepted: "مقبول — اتفقا على الحزمة", // i18n-data: tr() key
    rejected: "مرفوض", // i18n-data: tr() key
    cancelled: "ملغي", // i18n-data: tr() key
    expired: "انتهى دون رد", // i18n-data: tr() key
};

export const RESERVATION_STATUS_LABELS = {
    requested: "بانتظار قبول البائع", // i18n-data: tr() key
    reserved: "محجوز", // i18n-data: tr() key
    rejected: "رفض البائع الحجز", // i18n-data: tr() key
    cancelled: "أُلغي الحجز", // i18n-data: tr() key
    released: "حرّر البائع الحجز", // i18n-data: tr() key
    expired: "انتهى الحجز", // i18n-data: tr() key
    completed: "اكتملت الصفقة", // i18n-data: tr() key
};

export const RENTAL_STATUS_LABELS = {
    requested: "بانتظار رد المالك", // i18n-data: tr() key
    accepted: "مقبول — بانتظار التسليم", // i18n-data: tr() key
    rejected: "مرفوض", // i18n-data: tr() key
    cancelled: "ملغي", // i18n-data: tr() key
    handover_pending: "تأكيد التسليم بالصور جارٍ", // i18n-data: tr() key
    active: "الإيجار جارٍ", // i18n-data: tr() key
    return_pending: "تأكيد الإرجاع بالصور جارٍ", // i18n-data: tr() key
    completed: "اكتمل الإيجار والإرجاع", // i18n-data: tr() key
    expired: "انتهى دون رد", // i18n-data: tr() key
};

export const DEAL_STATUS_LABELS = {
    pending: "بانتظار تأكيد الطرف الآخر", // i18n-data: tr() key
    confirmed: "مؤكد من الطرفين", // i18n-data: tr() key
    rejected: "رفض الطرف الآخر", // i18n-data: tr() key
    cancelled: "ملغي", // i18n-data: tr() key
    expired: "انتهى دون تأكيد", // i18n-data: tr() key
};

export const MATCH_REASON_LABELS = {
    category_swap: "تبادل فئات متطابق", // i18n-data: tr() key
    want_subcategory_match: "نفس الفئة الفرعية المطلوبة", // i18n-data: tr() key
    have_subcategory_match: "يريد نفس فئتك الفرعية", // i18n-data: tr() key
    same_city: "نفس المدينة", // i18n-data: tr() key
};

export function labelOf(map, code) {
    return (code && map[code]) || null;
}

// Mirror of adjacent_features.bundle_totals for live preview; the
// server recomputes and is the source of truth.
export function bundleTotals(prices, discountPercent) {
    const clean = (prices || []).map(Number);
    const pct = Number(discountPercent);
    if (clean.length < 2 || clean.length > 10
        || clean.some((p) => !Number.isFinite(p) || p <= 1)
        || !Number.isFinite(pct) || pct < 1 || pct > 90) {
        return null;
    }
    const subtotal = Math.round(
        clean.reduce((a, b) => a + b, 0) * 100) / 100;
    const total = Math.round(subtotal * (100 - pct)) / 100;
    return {
        subtotal,
        discountAmount: Math.round((subtotal - total) * 100) / 100,
        total,
    };
}

export function rentalDays(startDate, endDate) {
    const start = new Date(`${startDate}T00:00:00Z`);
    const end = new Date(`${endDate}T00:00:00Z`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        return null;
    }
    const days = Math.round((end - start) / 86400000) + 1;
    return days >= 1 ? days : null;
}

export function isReserved(listing) {
    const res = listing?.reservation;
    if (!res || res.status !== "reserved") return false;
    if (!res.expires_at) return true;
    return new Date(res.expires_at).getTime() > Date.now();
}

export function modeOf(listing) {
    const mode = String(listing?.listing_mode || "standard")
        .toLowerCase();
    return ["barter", "rental"].includes(mode) ? mode : "standard";
}
