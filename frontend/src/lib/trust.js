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

// Mirror of trust_core.disclosure_required: request posts never owe
// the declaration; electronics always does.
export function disclosureRequired(category, subcategory, postType) {
    if (String(postType || "").trim().toLowerCase() === "request") {
        return false;
    }
    const cat = String(category || "").trim().toLowerCase();
    const sub = String(subcategory || "").trim().toLowerCase();
    if (cat === "cars") return !VEHICLE_EXEMPT_SUBCATEGORIES.has(sub);
    if (cat === "phones") return !PHONE_EXEMPT_SUBCATEGORIES.has(sub);
    return cat === "electronics";
}

// Which identifier field a category may declare (optional, masked,
// seller-declared). VIN rides the cars taxonomy field too; the
// top-level publish-time field is the canonical write path.
export function identifierKindFor(category) {
    const cat = String(category || "").trim().toLowerCase();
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
    const cat = String(category || "").toLowerCase();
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
    if (!declaration || typeof declaration !== "object"
        || Array.isArray(declaration) || !declaration.status) {
        return required ? mustAnswer : null;
    }
    if (declaration.status !== "none_declared"
        && declaration.status !== "has_defects") {
        return mustAnswer;
    }
    if (declaration.items !== undefined
        && !Array.isArray(declaration.items)) {
        return mustAnswer;
    }
    const items = declaration.items || [];
    if (declaration.status === "none_declared") {
        return items.length ? mustAnswer : null;
    }
    if (!items.length) {
        return "اختر عيبًا واحدًا على الأقل أو غيّر إجابتك"; // i18n-data: tr() key
    }
    for (const item of items) {
        if (!item || typeof item !== "object"
            || !Object.prototype.hasOwnProperty.call(
                DEFECT_LABELS, item.code)) {
            return mustAnswer;
        }
    }
    const other = items.find((i) => i.code === "other");
    if (other && (typeof other.note !== "string" || !other.note.trim())) {
        return "اكتب وصف العيب الآخر"; // i18n-data: tr() key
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
    if (!map || typeof code !== "string") return null;
    if (!Object.prototype.hasOwnProperty.call(map, code)) return null;
    return typeof map[code] === "string" ? map[code] : null;
}

// Price-percentile honesty: render only a real gated block.
export function percentileScopeKey(scope) {
    return String(scope || "").startsWith("city")
        ? "مدينتك" : "دولتك"; // i18n-data: tr() key
}
