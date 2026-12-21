// Seller operations (competitor-gap batch 3, slice B): shared label
// maps + pure helpers for the seller dashboard, quality score,
// rejection/appeal, closed report loop and still-available
// reconfirmation. Codes mirror backend/seller_ops.py exactly; the
// Arabic values are tr() keys (canonical table carries x5).
// Unknown codes resolve to null so callers render nothing invented.

export const QUALITY_GRADE_LABELS = {
    excellent: "جودة ممتازة", // i18n-data: tr() key
    good: "جودة جيدة", // i18n-data: tr() key
    fair: "جودة متوسطة", // i18n-data: tr() key
    weak: "جودة ضعيفة", // i18n-data: tr() key
};

export const QUALITY_COMPONENT_LABELS = {
    photos: "الصور", // i18n-data: tr() key
    title: "العنوان", // i18n-data: tr() key
    description: "الوصف", // i18n-data: tr() key
    price: "السعر", // i18n-data: tr() key
    category_fields: "حقول الفئة", // i18n-data: tr() key
    location: "الموقع", // i18n-data: tr() key
    condition: "حالة السلعة المعلنة", // i18n-data: tr() key
};

export const QUALITY_TIP_LABELS = {
    add_first_photo: "أضف صورة أولى واضحة", // i18n-data: tr() key
    add_more_photos: "أضف صورًا أكثر — 5 صور أو أكثر أفضل", // i18n-data: tr() key
    lengthen_title: "اجعل العنوان أطول وأوضح", // i18n-data: tr() key
    lengthen_description: "اكتب وصفًا أطول يشرح الحالة والتفاصيل", // i18n-data: tr() key
    set_real_price: "ضع سعرًا حقيقيًا بدل السعر الرمزي أو عند التواصل", // i18n-data: tr() key
    add_salary_range: "أضف نطاق الراتب", // i18n-data: tr() key
    choose_category: "اختر الفئة أولًا", // i18n-data: tr() key
    complete_category_fields: "أكمل حقول الفئة الأساسية", // i18n-data: tr() key
    add_district: "أضف الحي", // i18n-data: tr() key
    add_city: "أضف المدينة", // i18n-data: tr() key
    declare_condition: "صرّح بحالة السلعة", // i18n-data: tr() key
};

// Closed enum, backend REJECTION_REASON_CODES order.
export const REJECTION_REASON_LABELS = {
    prohibited_content: "محتوى محظور", // i18n-data: tr() key
    stolen_or_counterfeit: "مسروق أو مقلّد", // i18n-data: tr() key
    fraud_suspected: "اشتباه احتيال", // i18n-data: tr() key
    misleading_info: "معلومات مضللة", // i18n-data: tr() key
    duplicate_listing: "إعلان مكرر", // i18n-data: tr() key
    wrong_category: "فئة غير صحيحة", // i18n-data: tr() key
    missing_required_info: "معلومات مطلوبة ناقصة", // i18n-data: tr() key
    contact_info_in_listing: "بيانات تواصل داخل الإعلان", // i18n-data: tr() key
    price_manipulation: "تلاعب بالسعر", // i18n-data: tr() key
    license_missing: "ترخيص مفقود", // i18n-data: tr() key
    spam: "إزعاج / سبام", // i18n-data: tr() key
    other: "سبب آخر", // i18n-data: tr() key
};
export const REJECTION_REASON_CODES = Object.keys(REJECTION_REASON_LABELS);

export const APPEAL_DENY_LABELS = {
    rejection_upheld: "الرفض قائم", // i18n-data: tr() key
    insufficient_evidence: "أدلة غير كافية", // i18n-data: tr() key
    policy_violation_confirmed: "مخالفة مؤكدة للسياسة", // i18n-data: tr() key
    other: "سبب آخر", // i18n-data: tr() key
};
export const APPEAL_DENY_CODES = Object.keys(APPEAL_DENY_LABELS);

export const APPEAL_STATUS_LABELS = {
    pending: "الاستئناف قيد المراجعة", // i18n-data: tr() key
    approved: "قُبل الاستئناف — الإعلان قيد إعادة المراجعة", // i18n-data: tr() key
    denied: "رُفض الاستئناف", // i18n-data: tr() key
    superseded: "استئناف تجاوزه قرار أحدث", // i18n-data: tr() key
};

export const REPORT_STATUS_LABELS = {
    received: "تم الاستلام", // i18n-data: tr() key
    under_review: "قيد المراجعة", // i18n-data: tr() key
    action_taken: "تم اتخاذ إجراء", // i18n-data: tr() key
    no_violation: "لا مخالفة", // i18n-data: tr() key
    closed: "مغلق", // i18n-data: tr() key
};

export const REPORT_OUTCOME_LABELS = {
    listing_removed: "أُزيل الإعلان", // i18n-data: tr() key
    seller_warned: "تم تحذير البائع", // i18n-data: tr() key
    account_action: "إجراء على الحساب", // i18n-data: tr() key
    content_removed: "أُزيل المحتوى", // i18n-data: tr() key
    no_violation_found: "لم تُوجد مخالفة", // i18n-data: tr() key
    insufficient_evidence: "أدلة غير كافية", // i18n-data: tr() key
    duplicate: "بلاغ مكرر", // i18n-data: tr() key
};
export const REPORT_OUTCOME_CODES = Object.keys(REPORT_OUTCOME_LABELS);
// Backend _report_transition outcome compatibility per terminal status.
export const REPORT_OUTCOMES_FOR = {
    action_taken: ["listing_removed", "seller_warned", "account_action",
        "content_removed", "duplicate"],
    no_violation: ["no_violation_found", "insufficient_evidence", "duplicate"],
    under_review: [],
};

export const REPORT_SEVERITY_LABELS = {
    critical: "حرجة", // i18n-data: tr() key
    high: "عالية", // i18n-data: tr() key
    medium: "متوسطة", // i18n-data: tr() key
    low: "منخفضة", // i18n-data: tr() key
};

export const REPORT_CATEGORY_LABELS = {
    safety: "سلامة", // i18n-data: tr() key
    fraud: "احتيال", // i18n-data: tr() key
    prohibited: "محظور", // i18n-data: tr() key
    misleading: "مضلل", // i18n-data: tr() key
    spam: "إزعاج / سبام", // i18n-data: tr() key
    other: "أخرى", // i18n-data: tr() key
};

export const RECONFIRM_REASON_LABELS = {
    stale_confirmation: "لم تؤكد التوفر منذ فترة", // i18n-data: tr() key
    expiring_soon: "ينتهي قريبًا", // i18n-data: tr() key
};

export const DASHBOARD_BUCKET_LABELS = {
    active: "نشط", // i18n-data: tr() key
    pending: "قيد المراجعة", // i18n-data: tr() key
    paused: "موقوف مؤقتاً", // i18n-data: tr() key
    sold: "تم البيع", // i18n-data: tr() key
    expired: "منتهي", // i18n-data: tr() key
    rejected: "مرفوض", // i18n-data: tr() key
    other: "أخرى", // i18n-data: tr() key
};

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export function labelKey(map, code) {
    // A malformed map/code must resolve to null, never throw (null map)
    // or leak a non-string (string/array "length", object values)
    // toward a text renderer.
    if (!isRecord(map) || !code || typeof code !== "string") return null;
    if (!Object.prototype.hasOwnProperty.call(map, code)) return null;
    return typeof map[code] === "string" ? map[code] : null;
}

export function allSellerOpsLabelKeys() {
    const maps = [QUALITY_GRADE_LABELS, QUALITY_COMPONENT_LABELS,
        QUALITY_TIP_LABELS, REJECTION_REASON_LABELS, APPEAL_DENY_LABELS,
        APPEAL_STATUS_LABELS, REPORT_STATUS_LABELS, REPORT_OUTCOME_LABELS,
        REPORT_SEVERITY_LABELS, REPORT_CATEGORY_LABELS,
        RECONFIRM_REASON_LABELS, DASHBOARD_BUCKET_LABELS];
    return [...new Set(maps.flatMap((m) => Object.values(m)))];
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
    return isRecord(listing) && (listing.moderation === "rejected"
        || listing.status === "rejected");
}

/** Appeal is once per rejection: offered only on a rejected listing
 *  with no appeal recorded yet. */
export function isAppealable(listing) {
    // Only a genuinely absent appeal status offers the appeal; a
    // malformed recorded value (0/false/{}) must not re-offer it.
    return isRejectedListing(listing)
        && (listing.appeal_status == null || listing.appeal_status === "");
}

export function isReportTerminal(status) {
    return ["action_taken", "no_violation", "closed"].includes(status);
}

/** SLA display state from the server payload (overdue is computed
 *  server-side; the client only formats). */
export function reportSlaState(report) {
    if (!isRecord(report)) return null;
    return {
        targetHours: typeof report.sla_target_hours === "number"
            && Number.isFinite(report.sla_target_hours)
            && report.sla_target_hours >= 0
            && report.sla_target_hours <= 24 * 366
            ? report.sla_target_hours : null,
        dueAt: typeof report.sla_due_at === "string"
            && Number.isFinite(new Date(report.sla_due_at).getTime())
            ? report.sla_due_at : null,
        // Only a real boolean true is overdue: "false"/1/{} from a
        // malformed payload must not badge a report as breached.
        overdue: report.overdue === true && !isReportTerminal(report.status),
        terminal: isReportTerminal(report.status),
    };
}

/** Buyer freshness: the server stamps confirmed_available_at only
 *  while fresh (<=14d). Payloads without that field (owner cards)
 *  fall back to the same 14-day rule on availability_confirmed_at. */
export function confirmedAvailableAt(listing, now = Date.now()) {
    if (!isRecord(listing)) return null;
    // Never badge a sold/paused/rejected/expired listing as available,
    // even on raw-stamp fallback payloads (mirrors backend rule). A
    // present-but-malformed status/moderation ("" / ["active"]) fails
    // closed; only a real boolean true bans/demos the seller, so a
    // string "false" cannot hide a genuinely available listing.
    if (listing.status != null && listing.status !== "active") return null;
    if (listing.moderation != null && listing.moderation !== "approved") return null;
    if (listing.seller_banned === true || listing.is_demo === true) return null;
    if (typeof now !== "number" || !Number.isFinite(now)) return null;
    if ("confirmed_available_at" in listing) {
        // Server stamp wins only while it is a real, fresh stamp:
        // garbage/future/stale values must not badge availability
        // (mirrors backend confirmed_available_at), and an explicit
        // null means stale with no fallback revival.
        const stamp = listing.confirmed_available_at;
        if (typeof stamp !== "string") return null;
        const t = new Date(stamp).getTime();
        if (!Number.isFinite(t) || t > now) return null;
        return now - t <= 14 * 24 * 3600 * 1000 ? stamp : null;
    }
    const raw = listing.availability_confirmed_at;
    if (typeof raw !== "string" || !raw) return null;
    const t = new Date(raw).getTime();
    if (!Number.isFinite(t) || t > now) return null;
    return now - t <= 14 * 24 * 3600 * 1000 ? raw : null;
}
