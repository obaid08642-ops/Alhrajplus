// Trust core UI (competitor-gap batch 4, slice B): shared label maps
// + pure helpers for defect disclosure, masked identifiers, the
// pre-publish risk preview, price percentile and safe-meeting
// viewings. Codes mirror backend/trust_core.py exactly (contract:
// docs/GAP-BATCH4-CONTRACT.md); Arabic values are tr() keys.
// Honesty law: everything here is seller-declared, never verified;
// unknown codes resolve to null so callers render nothing invented.

export const VEHICLE_SUBCATEGORIES = new Set([
    "cars_used", "cars_new", "motorcycles", "boats", "trucks",
    "tuk_tuk", "damaged_scrap", "classic_cars", "caravans_trailers",
]);
export const PHONE_DEVICE_SUBCATEGORIES = new Set([
    "smartphones", "tablets", "smart_watches",
]);
// Only these subcategories are exempt; a missing/unknown subcategory
// fails closed (required), mirroring trust_core.py.
export const VEHICLE_EXEMPT_SUBCATEGORIES = new Set([
    "spare_parts", "accessories", "car_services", "plates",
    "car_rental", "tires_batteries",
]);
export const PHONE_EXEMPT_SUBCATEGORIES = new Set([
    "phone_accessories", "phone_numbers",
]);

// Codes are short strings; anything else (null-prototype objects,
// throwing toString, huge strings) normalizes to "" instead of
// crashing String(...) or scanning megabytes on the publish form.
function _code(value) {
    return typeof value === "string"
        ? value.slice(0, 128).trim().toLowerCase() : "";
}

// Guarded field read: declaration/item objects with throwing
// getters degrade to undefined (fail closed) instead of crashing.
function _field(obj, key) {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
}

// Mirror of trust_core.disclosure_required: request posts never owe
// the declaration; electronics always does.
export function disclosureRequired(category, subcategory, postType) {
    if (_code(postType) === "request") {
        return false;
    }
    const cat = _code(category);
    const sub = _code(subcategory);
    if (cat === "cars") return !VEHICLE_EXEMPT_SUBCATEGORIES.has(sub);
    if (cat === "phones") return !PHONE_EXEMPT_SUBCATEGORIES.has(sub);
    return cat === "electronics";
}

// Which identifier field a category may declare (optional, masked,
// seller-declared). VIN rides the cars taxonomy field too; the
// top-level publish-time field is the canonical write path.
export function identifierKindFor(category) {
    const cat = _code(category);
    if (cat === "phones") return "imei";
    if (cat === "cars") return "vin";
    return null;
}

export const DEFECT_LABELS = {
    accident_damage: "حادث سابق", // i18n-data: tr() key
    engine_issue: "مشكلة في المحرك", // i18n-data: tr() key
    gearbox_issue: "مشكلة في القير", // i18n-data: tr() key
    mechanical_issue: "عطل ميكانيكي", // i18n-data: tr() key
    electrical_issue: "عطل كهربائي", // i18n-data: tr() key
    body_damage: "ضرر في الهيكل", // i18n-data: tr() key
    screen_damage: "كسر أو خدش في الشاشة", // i18n-data: tr() key
    battery_issue: "مشكلة في البطارية", // i18n-data: tr() key
    water_damage: "ضرر ماء", // i18n-data: tr() key
    repaired_before: "سبق إصلاحه", // i18n-data: tr() key
    missing_parts: "قطع مفقودة", // i18n-data: tr() key
    not_working: "لا يعمل", // i18n-data: tr() key
    other: "عيب آخر", // i18n-data: tr() key
};
export const DEFECT_CODES = Object.keys(DEFECT_LABELS);

// Defect chips relevant per category family, most useful first; the
// full coded list stays available (backend accepts any code).
export function defectCodesFor(category) {
    const cat = _code(category);
    if (cat === "cars") {
        return ["accident_damage", "engine_issue", "gearbox_issue",
            "mechanical_issue", "electrical_issue", "body_damage",
            "battery_issue", "water_damage", "repaired_before",
            "missing_parts", "not_working", "other"];
    }
    if (cat === "phones") {
        return ["screen_damage", "battery_issue", "water_damage",
            "electrical_issue", "body_damage", "repaired_before",
            "missing_parts", "not_working", "other"];
    }
    return DEFECT_CODES;
}

// Client mirror of validate_defects_declaration for inline errors.
// Returns an Arabic tr() key or null when publishable / not owed.
// Fail closed like the backend: the only publishable statuses are
// "none_declared" (no items) and "has_defects" (known codes only);
// an unknown status, a malformed item or an unknown code must never
// read as publishable, and a null item must never crash the form.
export function declarationError(declaration, required) {
    const mustAnswer = "يجب الإجابة عن سؤال العيوب قبل النشر"; // i18n-data: tr() key
    const status = _field(declaration, "status");
    if (!declaration || typeof declaration !== "object"
        || Array.isArray(declaration) || !status) {
        return required ? mustAnswer : null;
    }
    if (status !== "none_declared" && status !== "has_defects") {
        return mustAnswer;
    }
    const rawItems = _field(declaration, "items");
    if (rawItems !== undefined && !Array.isArray(rawItems)) {
        return mustAnswer;
    }
    const items = rawItems || [];
    // Bounded scan: there are only 13 defect codes, so a huge items
    // array is malformed and fails closed without walking it whole.
    if (items.length > 64) return mustAnswer;
    if (status === "none_declared") {
        return items.length ? mustAnswer : null;
    }
    if (!items.length) {
        return "اختر عيبًا واحدًا على الأقل أو غيّر إجابتك"; // i18n-data: tr() key
    }
    let other = null;
    for (const item of items) {
        const code = _field(item, "code");
        if (!item || typeof item !== "object"
            || typeof code !== "string"
            || !Object.prototype.hasOwnProperty.call(
                DEFECT_LABELS, code)) {
            return mustAnswer;
        }
        if (code === "other" && !other) other = item;
    }
    if (other) {
        const note = _field(other, "note");
        // A note of only bidi/zero-width/control characters is
        // visibly empty and must not read as a written description.
        const visible = typeof note === "string"
            ? note.slice(0, 4096)
                .replace(/[\u0000-\u001f\u007f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
                .trim()
            : "";
        if (!visible) {
            return "اكتب وصف العيب الآخر"; // i18n-data: tr() key
        }
    }
    return null;
}

export const RISK_LEVEL_LABELS = {
    low: "منخفضة", // i18n-data: tr() key
    medium: "متوسطة", // i18n-data: tr() key
    high: "عالية — سيُراجع إعلانك قبل النشر", // i18n-data: tr() key
};

// Reason copy is helpful, never accusatory, and carries no invented
// per-signal points (contract §1).
export const RISK_REASON_LABELS = {
    price_far_below_market: "السعر أقل بكثير من أسعار مشابهات السوق — راجع السعر أو وضّح السبب في الوصف", // i18n-data: tr() key
    price_below_market: "السعر أقل من أسعار مشابهات السوق", // i18n-data: tr() key
    duplicate_photo_other_seller: "صورة مستخدمة في إعلان بائع آخر — استخدم صورك الخاصة بالسلعة", // i18n-data: tr() key
    duplicate_identifier_other_seller: "رقم IMEI/هيكل مُعلن في إعلان بائع آخر — تحقق من الرقم", // i18n-data: tr() key
    new_account_high_value: "حساب جديد في فئة عالية القيمة — أكمل ملفك وصورك لتسريع المراجعة", // i18n-data: tr() key
    contact_in_description: "بيانات تواصل داخل الوصف — احذفها واعتمد وسائل التواصل في الإعلان", // i18n-data: tr() key
    repeated_identical_listings: "إعلانات متطابقة مكررة — احذف المكرر أو ميّز كل إعلان", // i18n-data: tr() key
    missing_defect_disclosure: "لم تُجب عن سؤال العيوب", // i18n-data: tr() key
    reused_photo_within_listing: "نفس الصورة مكررة داخل الإعلان — احذف التكرار", // i18n-data: tr() key
};

export const VIEWING_STATUS_LABELS = {
    proposed: "بانتظار الرد", // i18n-data: tr() key
    accepted: "مقبول", // i18n-data: tr() key
    declined: "مرفوض", // i18n-data: tr() key
    cancelled: "ملغي", // i18n-data: tr() key
    expired: "انتهى دون رد", // i18n-data: tr() key
    completed: "تمت المعاينة", // i18n-data: tr() key
    no_show_reported: "أُبلغ عن عدم الحضور", // i18n-data: tr() key
};

// Arabic source mirrors trust_core.safety_tips_payload verbatim so
// the server text and the localized client text never diverge in
// meaning.
export const SAFETY_TIP_LABELS = {
    meet_public_place: "قابل الطرف الآخر في مكان عام ومضاء، ويفضل نهارًا", // i18n-data: tr() key
    bring_companion: "اصطحب شخصًا معك خاصة عند معاينة سيارة أو سلعة غالية", // i18n-data: tr() key
    inspect_before_paying: "عاين السلعة وجرّبها جيدًا قبل دفع أي مبلغ", // i18n-data: tr() key
    no_advance_transfer: "لا تحوّل أي مبلغ مقدمًا لشخص لا تعرفه، مهما كان السبب", // i18n-data: tr() key
    keep_chat_in_app: "أبقِ التواصل داخل المنصة حتى تتم المعاينة", // i18n-data: tr() key
    verify_documents: "تحقق من أوراق السلعة (استمارة/فاتورة) ومطابقتها للبائع", // i18n-data: tr() key
    share_meeting_details: "أخبر شخصًا تثق به بمكان وموعد المقابلة", // i18n-data: tr() key
    trust_your_instinct: "إذا شعرت بعدم الارتياح، ألغِ المقابلة وبلّغ من المنصة", // i18n-data: tr() key
};

export function labelOf(map, code) {
    // Own keys only: "toString"/"constructor"/"__proto__" are not
    // codes and must resolve to null, never an inherited function
    // or object the caller would try to render as a label.
    if (!map || typeof code !== "string" || code.length > 128) {
        return null;
    }
    if (!Object.prototype.hasOwnProperty.call(map, code)) return null;
    const value = _field(map, code);
    return typeof value === "string" ? value : null;
}

// Risk-preview honesty: only a consistent scored triple (integer
// score 0..100 units, level matching the 35/60 thresholds, known
// reason codes) may render as scored/clean. A null score means
// the check has not run (draft photo unobserved) -- unknown,
// never clean, and routes_to_review counts only when scored.
export function riskPreviewState(result) {
    if (!result || typeof result !== "object") return null;
    const score = result.score;
    const levelKey = labelOf(RISK_LEVEL_LABELS, result.level);
    const expected = typeof score !== "number" ? null
        : score < 35 ? "low" : score < 60 ? "medium" : "high";
    const scored = Number.isInteger(score) && score >= 0
        && score <= 100 && levelKey !== null
        && result.level === expected;
    const reasons = (Array.isArray(result.reasons)
        ? result.reasons : [])
        .map((r) => labelOf(RISK_REASON_LABELS, r?.code))
        .filter(Boolean);
    return {
        scored,
        unknown: !scored,
        levelKey: scored ? levelKey : null,
        reasons,
        clean: scored && reasons.length === 0,
        routesToReview: scored && result.routes_to_review === true,
    };
}

// Price-percentile honesty: render only a real gated block.
export function percentileScopeKey(scope) {
    // "city" must be a whole scope token ("city", "city:riyadh"),
    // not a prefix of some other word ("cityevil").
    const s = _code(scope);
    return s === "city" || /^city[_:\/-]/.test(s)
        ? "مدينتك" : "دولتك"; // i18n-data: tr() key
}
