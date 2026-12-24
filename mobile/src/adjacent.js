// Final sweep Phase A adjacent features: shared label maps + pure
// helpers. Codes mirror backend/adjacent_features.py exactly; Arabic
// values are tr() keys. Honesty law: no payments/escrow anywhere —
// every flow records an agreement for the offline deal only, and a
// sold price is public only when both parties confirmed + consented.

export const MODE_LABELS = Object.freeze({
    standard: "بيع عادي", // i18n-data: tr() key
    barter: "مقايضة — عندي / أريد بدلًا", // i18n-data: tr() key
    rental: "إيجار باليوم", // i18n-data: tr() key
});

export const CASH_DIFFERENCE_LABELS = Object.freeze({
    none: "بدلًا ببدل دون فرق نقدي", // i18n-data: tr() key
    pay: "أدفع فرقًا نقديًا عند الحاجة", // i18n-data: tr() key
    receive: "آخذ فرقًا نقديًا عند الحاجة", // i18n-data: tr() key
    either: "الفرق النقدي قابل للتفاوض", // i18n-data: tr() key
});

export const BUNDLE_STATUS_LABELS = Object.freeze({
    pending: "بانتظار رد البائع", // i18n-data: tr() key
    countered: "عرض مضاد من البائع", // i18n-data: tr() key
    accepted: "مقبول — اتفقا على الحزمة", // i18n-data: tr() key
    rejected: "مرفوض", // i18n-data: tr() key
    cancelled: "ملغي", // i18n-data: tr() key
    expired: "انتهى دون رد", // i18n-data: tr() key
});

export const RESERVATION_STATUS_LABELS = Object.freeze({
    requested: "بانتظار قبول البائع", // i18n-data: tr() key
    reserved: "محجوز", // i18n-data: tr() key
    rejected: "رفض البائع الحجز", // i18n-data: tr() key
    cancelled: "أُلغي الحجز", // i18n-data: tr() key
    released: "حرّر البائع الحجز", // i18n-data: tr() key
    expired: "انتهى الحجز", // i18n-data: tr() key
    completed: "اكتملت الصفقة", // i18n-data: tr() key
});

export const RENTAL_STATUS_LABELS = Object.freeze({
    requested: "بانتظار رد المالك", // i18n-data: tr() key
    accepted: "مقبول — بانتظار التسليم", // i18n-data: tr() key
    rejected: "مرفوض", // i18n-data: tr() key
    cancelled: "ملغي", // i18n-data: tr() key
    handover_pending: "تأكيد التسليم بالصور جارٍ", // i18n-data: tr() key
    active: "الإيجار جارٍ", // i18n-data: tr() key
    return_pending: "تأكيد الإرجاع بالصور جارٍ", // i18n-data: tr() key
    completed: "اكتمل الإيجار والإرجاع", // i18n-data: tr() key
    expired: "انتهى دون رد", // i18n-data: tr() key
});

export const DEAL_STATUS_LABELS = Object.freeze({
    pending: "بانتظار تأكيد الطرف الآخر", // i18n-data: tr() key
    confirmed: "مؤكد من الطرفين", // i18n-data: tr() key
    rejected: "رفض الطرف الآخر", // i18n-data: tr() key
    cancelled: "ملغي", // i18n-data: tr() key
    expired: "انتهى دون تأكيد", // i18n-data: tr() key
});

export const MATCH_REASON_LABELS = Object.freeze({
    category_swap: "تبادل فئات متطابق", // i18n-data: tr() key
    want_subcategory_match: "نفس الفئة الفرعية المطلوبة", // i18n-data: tr() key
    have_subcategory_match: "يريد نفس فئتك الفرعية", // i18n-data: tr() key
    same_city: "نفس المدينة", // i18n-data: tr() key
});

const INVISIBLE_CONTROLS = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;

export function labelOf(map, code) {
    // Own keys only: "toString"/"constructor"/"__proto__" must resolve
    // to null like any unknown code, never an inherited function/object.
    // Guarded single read: a throwing getter or a huge/control-bearing
    // code/value from stored data is null, never a crash or a wall of
    // text rendered as a status label.
    try {
        if (!map || typeof code !== "string" || code.length > 128
            || INVISIBLE_CONTROLS.test(code)
            || !Object.prototype.hasOwnProperty.call(map, code)) {
            return null;
        }
        const value = map[code];
        // The value is rendered as a status label: a stored value carrying
        // bidi/zero-width controls or newlines is a display spoof, not a
        // label, even when the code itself is clean. ZWNJ/ZWJ stay legal.
        return typeof value === "string" && value.length <= 512
            && !INVISIBLE_CONTROLS.test(value) ? value : null;
    } catch {
        return null;
    }
}

// Mirror of adjacent_features.bundle_totals for live preview; the
// server recomputes and is the source of truth.
export function bundleTotals(prices, discountPercent) {
    // Mirror backend bundle_totals exactly: a real list of real
    // numbers (never bool/string, which the server 422s) and a real
    // numeric percent; anything else is no preview, never a crash
    // or an invented total the server would reject.
    // Snapshot each price exactly once: a sparse array must not slip
    // holes past some()/reduce() into a zero total, a throwing getter
    // must not crash the preview, and a flipping getter must not pass
    // the check with one value and total with another.
    let clean;
    try {
        if (!Array.isArray(prices)) return null;
        const count = prices.length;
        if (count < 2 || count > 10) return null;
        clean = [];
        for (let i = 0; i < count; i += 1) clean.push(prices[i]);
    } catch {
        return null;
    }
    if (clean.some((p) => typeof p !== "number"
            || !Number.isFinite(p) || p <= 1 || p > 1e12)
        || typeof discountPercent !== "number"
        || !Number.isFinite(discountPercent)
        || discountPercent < 1 || discountPercent > 90) {
        return null;
    }
    const pct = discountPercent;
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
    // Strict YYYY-MM-DD calendar dates only: Date silently rolls
    // 2026-02-30 over to March, inventing a rental window the
    // backend (fromisoformat) rejects.
    const parseDay = (value) => {
        if (typeof value !== "string"
            || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
        const year = Number(value.slice(0, 4));
        if (year < 1970 || year > 2100) return null;
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime())
            && date.toISOString().slice(0, 10) === value ? date : null;
    };
    const start = parseDay(startDate);
    const end = parseDay(endDate);
    if (!start || !end) {
        return null;
    }
    const days = Math.round((end - start) / 86400000) + 1;
    // A rental window is days, not millennia: cap the preview at
    // 3660 days so stored far-future dates invent no absurd term.
    return days >= 1 && days <= 3660 ? days : null;
}

export function isReserved(listing) {
    let res;
    let status;
    try {
        res = listing?.reservation;
        status = res?.status;
    } catch {
        // Unreadable reservation/status is unknown, not "not reserved":
        // freeing the listing here contradicted the unreadable-expiry
        // rule below and could double-book a held listing.
        return true;
    }
    if (!res || status !== "reserved") return false;
    let raw;
    try {
        raw = res.expires_at;
    } catch {
        // Unreadable expiry on a reserved listing: still held, never
        // freed by malformed stored data.
        return true;
    }
    if (!raw) return true;
    if (raw instanceof Date) {
        // A Date subclass / proxy with a throwing or lying getTime()
        // is an unreadable expiry: still held, never a crash and
        // never freed by malformed stored data.
        let t;
        try { t = raw.getTime(); } catch { return true; }
        if (typeof t !== "number" || Number.isNaN(t)) return true;
        const nowD = Date.now();
        return t > nowD && t - nowD <= 366 * 86400000;
    }
    if ((typeof raw !== "string" && typeof raw !== "number")
        || (typeof raw === "string" && raw.length > 64)) {
        return true;
    }
    // Epoch expiry from another endpoint shape: a 10-digit seconds value
    // read as milliseconds lands in 1970 and frees a held listing, and a
    // numeric string is an invalid Date that held the listing forever.
    // Current-era milliseconds are 13 digits, seconds are 10.
    let expiry;
    if (typeof raw === "number" && raw >= 1e9 && raw < 1e11) {
        expiry = raw * 1000;
    } else if (typeof raw === "string" && /^\d{10,13}$/.test(raw.trim())) {
        const n = Number(raw.trim());
        expiry = n < 1e11 ? n * 1000 : n;
    } else {
        expiry = new Date(raw).getTime();
    }
    // An unparseable expiry is unknown, not expired: never free a
    // held listing on malformed stored data. A parseable expiry more
    // than 366 days out is not a plausible reservation hold either,
    // so it must not lock the listing for millennia.
    const now = Date.now();
    // Infinity is not a parseable hold expiry either: it used to
    // fall through the 366-day cap and free a held listing.
    return !Number.isFinite(expiry)
        || (expiry > now && expiry - now <= 366 * 86400000);
}

export function modeOf(listing) {
    // Guarded single read of a short real string only: a throwing
    // getter must not crash rendering, an object whose toString()
    // says "barter" is not a mode, and a huge stored string is never
    // lower-cased whole. Case/space variants of a real mode count.
    let raw;
    try {
        raw = listing?.listing_mode;
    } catch {
        return "standard";
    }
    if (typeof raw !== "string" || raw.length > 32) return "standard";
    const mode = raw.trim().toLowerCase();
    return ["barter", "rental"].includes(mode) ? mode : "standard";
}
