// Seller operations (competitor-gap batch 3, slice C mobile mirror of web lib/sellerOps.js): shared label
// maps + pure helpers for the seller dashboard, quality score,
// rejection/appeal, closed report loop and still-available
// reconfirmation. Codes mirror backend/seller_ops.py exactly; the
// Arabic values are t() keys (canonical table carries x5).
// Unknown codes resolve to null so callers render nothing invented.

import { isDemoListing } from "./demoListing";

export const QUALITY_GRADE_LABELS = {
    excellent: "جودة ممتازة", // i18n-data: t() key
    good: "جودة جيدة", // i18n-data: t() key
    fair: "جودة متوسطة", // i18n-data: t() key
    weak: "جودة ضعيفة", // i18n-data: t() key
};

export const QUALITY_COMPONENT_LABELS = {
    photos: "الصور", // i18n-data: t() key
    title: "العنوان", // i18n-data: t() key
    description: "الوصف", // i18n-data: t() key
    price: "السعر", // i18n-data: t() key
    category_fields: "حقول الفئة", // i18n-data: t() key
    location: "الموقع", // i18n-data: t() key
    condition: "حالة السلعة المعلنة", // i18n-data: t() key
};

export const QUALITY_TIP_LABELS = {
    add_first_photo: "أضف صورة أولى واضحة", // i18n-data: t() key
    add_more_photos: "أضف صورًا أكثر — 5 صور أو أكثر أفضل", // i18n-data: t() key
    lengthen_title: "اجعل العنوان أطول وأوضح", // i18n-data: t() key
    lengthen_description: "اكتب وصفًا أطول يشرح الحالة والتفاصيل", // i18n-data: t() key
    set_real_price: "ضع سعرًا حقيقيًا بدل السعر الرمزي أو عند التواصل", // i18n-data: t() key
    add_salary_range: "أضف نطاق الراتب", // i18n-data: t() key
    choose_category: "اختر الفئة أولًا", // i18n-data: t() key
    complete_category_fields: "أكمل حقول الفئة الأساسية", // i18n-data: t() key
    add_district: "أضف الحي", // i18n-data: t() key
    add_city: "أضف المدينة", // i18n-data: t() key
    declare_condition: "صرّح بحالة السلعة", // i18n-data: t() key
};

// Closed enum, backend REJECTION_REASON_CODES order.
export const REJECTION_REASON_LABELS = {
    prohibited_content: "محتوى محظور", // i18n-data: t() key
    stolen_or_counterfeit: "مسروق أو مقلّد", // i18n-data: t() key
    fraud_suspected: "اشتباه احتيال", // i18n-data: t() key
    misleading_info: "معلومات مضللة", // i18n-data: t() key
    duplicate_listing: "إعلان مكرر", // i18n-data: t() key
    wrong_category: "فئة غير صحيحة", // i18n-data: t() key
    missing_required_info: "معلومات مطلوبة ناقصة", // i18n-data: t() key
    contact_info_in_listing: "بيانات تواصل داخل الإعلان", // i18n-data: t() key
    price_manipulation: "تلاعب بالسعر", // i18n-data: t() key
    license_missing: "ترخيص مفقود", // i18n-data: t() key
    spam: "إزعاج / سبام", // i18n-data: t() key
    other: "سبب آخر", // i18n-data: t() key
};
export const REJECTION_REASON_CODES = Object.keys(REJECTION_REASON_LABELS);

export const APPEAL_DENY_LABELS = {
    rejection_upheld: "الرفض قائم", // i18n-data: t() key
    insufficient_evidence: "أدلة غير كافية", // i18n-data: t() key
    policy_violation_confirmed: "مخالفة مؤكدة للسياسة", // i18n-data: t() key
    other: "سبب آخر", // i18n-data: t() key
};
export const APPEAL_DENY_CODES = Object.keys(APPEAL_DENY_LABELS);

export const APPEAL_STATUS_LABELS = {
    pending: "الاستئناف قيد المراجعة", // i18n-data: t() key
    approved: "قُبل الاستئناف — الإعلان قيد إعادة المراجعة", // i18n-data: t() key
    denied: "رُفض الاستئناف",
    rejected: "رُفض الاستئناف", // backend listing_appeals status (0019); same i18n key as denied // i18n-data: t() key
    superseded: "استئناف تجاوزه قرار أحدث", // i18n-data: t() key
};

export const REPORT_STATUS_LABELS = {
    open: "تم الاستلام", // i18n-data: t() key
    received: "تم الاستلام", // i18n-data: t() key
    reviewing: "قيد المراجعة", // i18n-data: t() key
    under_review: "قيد المراجعة", // i18n-data: t() key
    actioned: "تم اتخاذ إجراء", // i18n-data: t() key
    action_taken: "تم اتخاذ إجراء", // i18n-data: t() key
    dismissed: "لا مخالفة", // i18n-data: t() key
    no_violation: "لا مخالفة", // i18n-data: t() key
    closed: "مغلق", // i18n-data: t() key
};

export const REPORT_OUTCOME_LABELS = {
    listing_removed: "أُزيل الإعلان", // i18n-data: t() key
    seller_warned: "تم تحذير البائع", // i18n-data: t() key
    account_action: "إجراء على الحساب", // i18n-data: t() key
    content_removed: "أُزيل المحتوى", // i18n-data: t() key
    no_violation_found: "لم تُوجد مخالفة", // i18n-data: t() key
    insufficient_evidence: "أدلة غير كافية", // i18n-data: t() key
    duplicate: "بلاغ مكرر", // i18n-data: t() key
};
export const REPORT_OUTCOME_CODES = Object.keys(REPORT_OUTCOME_LABELS);
// Backend _report_transition outcome compatibility per terminal status.
export const REPORT_OUTCOMES_FOR = {
    actioned: ["listing_removed", "seller_warned", "account_action",
        "content_removed", "duplicate"],
    action_taken: ["listing_removed", "seller_warned", "account_action",
        "content_removed", "duplicate"],
    dismissed: ["no_violation_found", "insufficient_evidence", "duplicate"],
    no_violation: ["no_violation_found", "insufficient_evidence", "duplicate"],
    reviewing: [],
    under_review: [],
};

export const REPORT_SEVERITY_LABELS = {
    critical: "حرجة", // i18n-data: t() key
    high: "عالية", // i18n-data: t() key
    medium: "متوسطة", // i18n-data: t() key
    low: "منخفضة", // i18n-data: t() key
};

export const REPORT_CATEGORY_LABELS = {
    safety: "سلامة", // i18n-data: t() key
    fraud: "احتيال", // i18n-data: t() key
    prohibited: "محظور", // i18n-data: t() key
    misleading: "مضلل", // i18n-data: t() key
    spam: "إزعاج / سبام", // i18n-data: t() key
    other: "أخرى", // i18n-data: t() key
};

export const RECONFIRM_REASON_LABELS = {
    stale_confirmation: "لم تؤكد التوفر منذ فترة", // i18n-data: t() key
    expiring_soon: "ينتهي قريبًا", // i18n-data: t() key
};

export const DASHBOARD_BUCKET_LABELS = {
    active: "نشط", // i18n-data: t() key
    pending: "قيد المراجعة", // i18n-data: t() key
    paused: "موقوف مؤقتاً", // i18n-data: t() key
    sold: "تم البيع", // i18n-data: t() key
    expired: "منتهي", // i18n-data: t() key
    rejected: "مرفوض", // i18n-data: t() key
    other: "أخرى", // i18n-data: t() key
};

// Array.isArray throws on a revoked proxy; an uninspectable payload
// is malformed (null/false below), never a screen crash.
const isRecord = (v) => {
    try {
        return v !== null && typeof v === "object" && !Array.isArray(v);
    } catch (_) { return false; }
};
const INVISIBLE_CONTROLS = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
const fieldOf = (obj, key) => {
    try { return obj == null ? undefined : obj[key]; } catch (_) { return undefined; }
};
for (const map of [QUALITY_GRADE_LABELS, QUALITY_COMPONENT_LABELS,
    QUALITY_TIP_LABELS, REJECTION_REASON_LABELS, APPEAL_DENY_LABELS,
    APPEAL_STATUS_LABELS, REPORT_STATUS_LABELS, REPORT_OUTCOME_LABELS,
    REPORT_SEVERITY_LABELS, REPORT_CATEGORY_LABELS,
    RECONFIRM_REASON_LABELS, DASHBOARD_BUCKET_LABELS, REPORT_OUTCOMES_FOR]) {
    Object.freeze(map);
}
Object.values(REPORT_OUTCOMES_FOR).forEach((rows) => Object.freeze(rows));
Object.freeze(REJECTION_REASON_CODES);
Object.freeze(APPEAL_DENY_CODES);
Object.freeze(REPORT_OUTCOME_CODES);

export function labelKey(map, code) {
    // A malformed map/code must resolve to null, never throw (null map)
    // or leak a non-string (string/array "length", object values)
    // toward a text renderer.
    if (!isRecord(map) || !code || typeof code !== "string" || code.length > 128
        || INVISIBLE_CONTROLS.test(code)) return null;
    let own = false;
    try { own = Object.prototype.hasOwnProperty.call(map, code); } catch (_) { return null; }
    if (!own) return null;
    const value = fieldOf(map, code);
    // Bidi/zero-width/control-bearing values are display spoofs, not
    // labels (same rule as adjacent.js labelOf).
    return typeof value === "string" && value.length <= 1000
        && !INVISIBLE_CONTROLS.test(value) ? value : null;
}

export function allSellerOpsLabelKeys() {
    const maps = [QUALITY_GRADE_LABELS, QUALITY_COMPONENT_LABELS,
        QUALITY_TIP_LABELS, REJECTION_REASON_LABELS, APPEAL_DENY_LABELS,
        APPEAL_STATUS_LABELS, REPORT_STATUS_LABELS, REPORT_OUTCOME_LABELS,
        REPORT_SEVERITY_LABELS, REPORT_CATEGORY_LABELS,
        RECONFIRM_REASON_LABELS, DASHBOARD_BUCKET_LABELS,
        DUPLICATE_REASON_LABELS, PROFILE_ITEM_LABELS,
        ATTENTION_REASON_LABELS];
    return Object.freeze([...new Set(maps.flatMap((m) => Object.values(m)))]);
}

/** Grade from a 0-100 score when the payload carries score only
 *  (mirrors backend QUALITY_GRADES floors). */
export function gradeForScore(score) {
    if (typeof score !== "number" || !Number.isFinite(score)
        || score < 0 || score > 100) return null;
    if (score >= 85) return "excellent";
    if (score >= 70) return "good";
    if (score >= 50) return "fair";
    return "weak";
}

export function isRejectedListing(listing) {
    return isRecord(listing) && (fieldOf(listing, "moderation") === "rejected"
        || fieldOf(listing, "status") === "rejected");
}

/** Appeal is once per rejection: offered only on a rejected listing
 *  with no appeal recorded yet. */
export function isAppealable(listing) {
    // Only a genuinely absent appeal status offers the appeal; a
    // malformed recorded value (0/false/{}) must not re-offer it.
    const appealStatus = fieldOf(listing, "appeal_status");
    return isRejectedListing(listing)
        && (appealStatus == null || appealStatus === "");
}

export function isReportTerminal(status) {
    return typeof status === "string"
        && ["actioned", "action_taken", "dismissed", "no_violation", "closed"].includes(status);
}

/** SLA display state from the server payload (overdue is computed
 *  server-side; the client only formats). */
export function reportSlaState(report) {
    if (!isRecord(report)) return null;
    const targetHours = fieldOf(report, "sla_target_hours");
    const dueAt = fieldOf(report, "sla_due_at");
    const status = fieldOf(report, "status");
    return Object.freeze({
        targetHours: typeof targetHours === "number"
            && Number.isFinite(targetHours)
            && targetHours >= 0
            && targetHours <= 24 * 366
            ? targetHours : null,
        dueAt: typeof dueAt === "string" && dueAt.length <= 64
            && Number.isFinite(new Date(dueAt).getTime())
            ? dueAt : null,
        // Only a real boolean true is overdue: "false"/1/{} from a
        // malformed payload must not badge a report as breached.
        overdue: fieldOf(report, "overdue") === true && !isReportTerminal(status),
        terminal: isReportTerminal(status),
    });
}

/** Buyer freshness: the server stamps confirmed_available_at only
 *  while fresh (<=14d). Payloads without that field (owner cards)
 *  fall back to the same 14-day rule on availability_confirmed_at. */
export function confirmedAvailableAt(listing, now = Date.now()) {
    if (!isRecord(listing)) return null;
    // Never badge a sold/paused/rejected/expired listing as available,
    // even on raw-stamp fallback payloads (mirrors backend rule). A
    // present-but-malformed status/moderation ("" / ["active"]) fails
    // closed; only a real boolean true bans the seller and only a
    // server-stamped is_demo 1/true demos it (demoListing.js), so a
    // string "false" cannot hide a genuinely available listing.
    const status = fieldOf(listing, "status");
    const moderation = fieldOf(listing, "moderation");
    if (status != null && status !== "active") return null;
    if (moderation != null && moderation !== "approved") return null;
    if (fieldOf(listing, "seller_banned") === true || isDemoListing(listing)) return null;
    if (typeof now !== "number" || !Number.isFinite(now)) return null;
    let hasStamp = false;
    try { hasStamp = "confirmed_available_at" in listing; } catch (_) { return null; }
    if (hasStamp) {
        // Server stamp wins only while it is a real, fresh stamp:
        // garbage/future/stale values must not badge availability
        // (mirrors backend confirmed_available_at), and an explicit
        // null means stale with no fallback revival.
        const stamp = fieldOf(listing, "confirmed_available_at");
        if (typeof stamp !== "string" || stamp.length > 64) return null;
        const t = new Date(stamp).getTime();
        if (!Number.isFinite(t) || t > now) return null;
        return now - t <= 14 * 24 * 3600 * 1000 ? stamp : null;
    }
    const raw = fieldOf(listing, "availability_confirmed_at");
    if (typeof raw !== "string" || !raw || raw.length > 64) return null;
    const t = new Date(raw).getTime();
    if (!Number.isFinite(t) || t > now) return null;
    return now - t <= 14 * 24 * 3600 * 1000 ? raw : null;
}

// Duplicate-warning / profile-completeness / needs-attention codes
// (mirror backend/seller_ops.py; Arabic values are tr()/t() keys).
export const DUPLICATE_REASON_LABELS = {
    same_title: "عنوان مطابق", // i18n-data: tr() key
    similar_title: "عنوان مشابه", // i18n-data: tr() key
    same_category: "نفس الفئة", // i18n-data: tr() key
    close_price: "سعر قريب", // i18n-data: tr() key
    same_city: "نفس المدينة", // i18n-data: tr() key
};
export const PROFILE_ITEM_LABELS = {
    avatar: "أضف صورة شخصية", // i18n-data: tr() key
    display_name: "اسم واضح", // i18n-data: tr() key
    city: "المدينة", // i18n-data: tr() key
    phone_verified: "جوال موثّق", // i18n-data: tr() key
    bio: "نبذة قصيرة عنك", // i18n-data: tr() key
    email_verified: "بريد موثّق", // i18n-data: tr() key
};
export const ATTENTION_REASON_LABELS = {
    stale_low_views: "قديم ومشاهداته قليلة — حدّث العنوان أو الصور أو السعر", // i18n-data: tr() key
    low_quality: "جودة الإعلان ضعيفة — أكمل صوره ووصفه", // i18n-data: tr() key
    few_photos: "صور قليلة — أضف صورًا أوضح", // i18n-data: tr() key
};
