// S08-C: canonical report contract shared by every web report entry
// point. The server accepts exactly these reasons (+ optional
// details); legacy aliases are only mapped defensively if old state
// somehow carries them, never offered in the UI.
export const REPORT_REASONS = [
    "spam", "scam", "prohibited_item", "wrong_category",
    "offensive", "duplicate", "other",
];

export const REPORT_REASON_LABELS = {
    spam: "إزعاج / سبام", // i18n-data: tr() key
    scam: "احتيال أو نصب", // i18n-data: tr() key
    prohibited_item: "محتوى محظور", // i18n-data: tr() key
    wrong_category: "تصنيف غير صحيح", // i18n-data: tr() key
    offensive: "محتوى غير لائق", // i18n-data: tr() key
    duplicate: "بلاغ مكرر", // i18n-data: tr() key
    other: "سبب آخر", // i18n-data: tr() key
};

const REASON_ALIASES = {
    fraud: "scam",
    prohibited: "prohibited_item",
    inappropriate: "offensive",
    inappropriate_content: "offensive",
};

export function normalizeReportReason(value, fallback = "other") {
    if (typeof value === "string") {
        const key = value.trim().toLowerCase();
        if (REPORT_REASONS.includes(key)) return key;
        if (Object.prototype.hasOwnProperty.call(REASON_ALIASES, key)) {
            return REASON_ALIASES[key];
        }
    }
    return REPORT_REASONS.includes(fallback) ? fallback : "other";
}

export function reportReasonLabelKey(reason) {
    const key = normalizeReportReason(reason, "");
    return key ? REPORT_REASON_LABELS[key] : null;
}

// Server DB statuses (open/reviewing/actioned/dismissed) and the
// legacy public view (received/under_review/action_taken/
// no_violation) both resolve to one readable Arabic label key.
const STATUS_LABELS = {
    open: "تم الاستلام", // i18n-data: tr() key
    received: "تم الاستلام", // i18n-data: tr() key
    reviewing: "قيد المراجعة", // i18n-data: tr() key
    under_review: "قيد المراجعة", // i18n-data: tr() key
    actioned: "تم اتخاذ إجراء", // i18n-data: tr() key
    action_taken: "تم اتخاذ إجراء", // i18n-data: tr() key
    dismissed: "لا مخالفة", // i18n-data: tr() key
    no_violation: "لا مخالفة", // i18n-data: tr() key
    closed: "مغلق", // i18n-data: tr() key
};

export function reportStatusLabelKey(status) {
    if (typeof status !== "string") return null;
    const key = status.trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(STATUS_LABELS, key)
        ? STATUS_LABELS[key] : null;
}

export function isReportTerminalStatus(status) {
    return typeof status === "string"
        && ["actioned", "action_taken", "dismissed", "no_violation", "closed"]
            .includes(status.trim().toLowerCase());
}

const OUTCOME_LABELS = {
    listing_removed: "أُزيل الإعلان", // i18n-data: tr() key
    seller_warned: "تم تحذير البائع", // i18n-data: tr() key
    account_action: "إجراء على الحساب", // i18n-data: tr() key
    content_removed: "أُزيل المحتوى", // i18n-data: tr() key
    no_violation_found: "لم تُوجد مخالفة", // i18n-data: tr() key
    insufficient_evidence: "أدلة غير كافية", // i18n-data: tr() key
    duplicate: "بلاغ مكرر", // i18n-data: tr() key
};

/** Readable outcome: explicit outcome_code wins, otherwise the
 *  terminal status itself is the outcome (actioned/dismissed). */
export function reportOutcomeLabelKey(report) {
    if (!report || typeof report !== "object" || Array.isArray(report)) return null;
    const code = typeof report.outcome_code === "string"
        ? report.outcome_code.trim().toLowerCase() : "";
    if (Object.prototype.hasOwnProperty.call(OUTCOME_LABELS, code)) {
        return OUTCOME_LABELS[code];
    }
    const outcome = typeof report.outcome === "string"
        ? report.outcome.trim().toLowerCase() : "";
    if (Object.prototype.hasOwnProperty.call(OUTCOME_LABELS, outcome)) {
        return OUTCOME_LABELS[outcome];
    }
    return isReportTerminalStatus(report.status)
        ? reportStatusLabelKey(report.status) : null;
}

const BLOCK_CODES = ["external_link", "phone_number", "otp_code"];

/** Chat hard-block error. Production body is FLAT:
 *  {detail:"chat_message_blocked", code:"chat_message_blocked",
 *   blocked_codes:[...], reason_ar, block_event_id?}
 *  Legacy/nested shape {detail:{code,blocked_codes}} still parses. */
export function parseChatBlockedError(error) {
    try {
        const data = error?.response?.data;
        if (!data || typeof data !== "object" || Array.isArray(data)) return null;
        const nested = data.detail && typeof data.detail === "object"
            && !Array.isArray(data.detail) ? data.detail : null;
        const code = data.code || nested?.code
            || (typeof data.detail === "string" ? data.detail : null);
        if (code !== "chat_message_blocked") return null;
        const rawCodes = Array.isArray(data.blocked_codes)
            ? data.blocked_codes : nested?.blocked_codes;
        const blocked_codes = Array.isArray(rawCodes)
            ? [...new Set(rawCodes.filter((c) => BLOCK_CODES.includes(c)))]
            : [];
        const pick = (key) => {
            const v = data[key] ?? nested?.[key];
            return typeof v === "string" && v.length <= 2000 ? v : undefined;
        };
        const eventId = data.block_event_id ?? nested?.block_event_id
            ?? data.event_id ?? nested?.event_id;
        return {
            code,
            blocked_codes,
            reason_ar: pick("reason_ar"),
            reason_en: pick("reason_en"),
            appeal_hint_ar: pick("appeal_hint_ar"),
            block_event_id: (typeof eventId === "string" && eventId
                && eventId.length <= 128) || (typeof eventId === "number"
                && Number.isSafeInteger(eventId)) ? eventId : undefined,
        };
    } catch (_) {
        return null;
    }
}

/** Appeal payload: the blocked event when the server named it, plus
 *  the draft text (note is the field the current server stores). */
export function chatAppealPayload(blocked, draftText, receiverId) {
    const text = typeof draftText === "string" ? draftText.slice(0, 4000) : "";
    const payload = { text, note: text.slice(0, 500), receiver_id: receiverId ?? null };
    const eventId = blocked && typeof blocked === "object"
        ? blocked.block_event_id : null;
    if (eventId !== null && eventId !== undefined && eventId !== "") {
        payload.block_event_id = eventId;
    }
    return payload;
}

/** Block status: canonical blocked_by_me/blocked_me, legacy blocked. */
export function blockedByMeOf(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return false;
    return data.blocked_by_me === true || data.blocked === true;
}
export function blockedMeOf(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return false;
    return data.blocked_me === true;
}

// U-017: server-captured report context snapshot. The client only
// renders it (whitelist + caps); it never supplies snapshot text.
const CONTEXT_TEXT_FIELDS = ["title", "text", "listing_title",
    "author_name", "question", "answer", "status", "message_kind"];
export function cleanReportContext(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const out = {};
    for (const field of CONTEXT_TEXT_FIELDS) {
        const v = raw[field];
        if (typeof v === "string" && v.trim()) {
            out[field] = v.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "").slice(0, 1000);
        }
    }
    if (typeof raw.kind === "string" && /^[a-z_]{1,30}$/.test(raw.kind)) {
        out.kind = raw.kind;
    }
    if (Number.isSafeInteger(raw.captured_at) && raw.captured_at > 0) {
        out.captured_at = raw.captured_at;
    }
    return Object.keys(out).length ? out : null;
}
export function reportContextPreview(raw) {
    const ctx = cleanReportContext(raw);
    if (!ctx) return null;
    return ctx.text || ctx.answer || ctx.question || ctx.title
        || ctx.listing_title || ctx.author_name || null;
}
