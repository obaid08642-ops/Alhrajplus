// Trust core (competitor-gap batch 4, slice B): mobile mirror of
// frontend/src/lib/trust.js — shared label maps
// + pure helpers for defect disclosure, masked identifiers, the
// pre-publish risk preview, price percentile and safe-meeting
// viewings. Codes mirror backend/trust_core.py exactly (contract:
// docs/GAP-BATCH4-CONTRACT.md); Arabic values are t() keys.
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

// Only a real string is a code: String() coercion let arrays/objects
// mint valid-looking codes (["request"] bypassed the disclosure duty,
// ["cars"] matched a category), so malformed values normalise to "".
function normCode(value) {
    // Bounded, separator-folded code: a huge padded value is no code
    // at all (never scanned whole), and "spare-parts" / "has defects"
    // spellings resolve to the canonical snake_case key instead of
    // silently missing an exemption / status / defect code.
    return typeof value === "string" && value.length <= 256
        ? value.replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u0000-\u001f\u007f]/g, "")
            .trim().toLowerCase().replace(/[\s-]+/g, "_") : "";
}
// Guarded field read: payload objects with throwing getters degrade
// to undefined instead of crashing the publish/detail flow.
const field = (obj, key) => {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
};
// Private copies for the logic below: the exported sets stay readable
// for callers, but mutating them (e.g. adding "cars_used" to the
// exempt set) must never switch off a disclosure duty app-wide.
const VEHICLE_SUBS = new Set(VEHICLE_SUBCATEGORIES);
const PHONE_SUBS = new Set(PHONE_DEVICE_SUBCATEGORIES);
const VEHICLE_EXEMPT = new Set(VEHICLE_EXEMPT_SUBCATEGORIES);
const PHONE_EXEMPT = new Set(PHONE_EXEMPT_SUBCATEGORIES);

// Mirror of trust_core.disclosure_required: request posts never owe
// the declaration; electronics always does.
export function disclosureRequired(category, subcategory, postType) {
    if (normCode(postType) === "request") {
        return false;
    }
    const cat = normCode(category);
    const sub = normCode(subcategory);
    // Fail closed on the subcategory itself: a vehicle/phone-device
    // subcategory owes the declaration even when the category is
    // missing or malformed ("" / unknown used to bypass it entirely).
    if (VEHICLE_SUBS.has(sub) || PHONE_SUBS.has(sub)) return true;
    if (cat === "cars") return !VEHICLE_EXEMPT.has(sub);
    if (cat === "phones") return !PHONE_EXEMPT.has(sub);
    return cat === "electronics";
}

// Which identifier field a category may declare (optional, masked,
// seller-declared). VIN rides the cars taxonomy field too; the
// top-level publish-time field is the canonical write path.
export function identifierKindFor(category) {
    const cat = normCode(category);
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
export const DEFECT_CODES = Object.freeze(Object.keys(DEFECT_LABELS));

// Defect chips relevant per category family, most useful first; the
// full coded list stays available (backend accepts any code).
export function defectCodesFor(category) {
    const cat = normCode(category);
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
    // A copy: returning the shared array let one caller push/sort it
    // and corrupt the coded list (and declaration validation) for all.
    return [...DEFECT_CODES];
}

// Client mirror of validate_defects_declaration for inline errors.
// Returns an Arabic tr() key or null when publishable / not owed.
export function declarationError(declaration, required) {
    const mustAnswer = "يجب الإجابة عن سؤال العيوب قبل النشر"; // i18n-data: tr() key
    const chooseOne = "اختر عيبًا واحدًا على الأقل أو غيّر إجابتك"; // i18n-data: tr() key
    const writeNote = "اكتب وصف العيب الآخر"; // i18n-data: tr() key
    if (!declaration || typeof declaration !== "object"
            || Array.isArray(declaration)) {
        return required ? mustAnswer : null;
    }
    // Mirror validate_defects_declaration: only the two real statuses
    // publish; any other truthy status used to fall through to null
    // here and only fail at the backend (or worse, read as answered).
    const status = normCode(field(declaration, "status"));
    if (status !== "none_declared" && status !== "has_defects") {
        return mustAnswer;
    }
    try {
    const items = field(declaration, "items");
    if (items !== undefined && !Array.isArray(items)) {
        return status === "has_defects"
            ? chooseOne
            : mustAnswer;
    }
    const list = items || [];
    if (list.length > 10) return mustAnswer; // backend MAX_DEFECT_ITEMS
    if (status === "none_declared") {
        return list.length ? mustAnswer : null;
    }
    if (!list.length) {
        return chooseOne;
    }
    const seenCodes = new Set();
    for (const item of list) {
        const code = item && typeof item === "object" && !Array.isArray(item)
            ? normCode(field(item, "code")) : "";
        if (!code || !DEFECT_CODES.includes(code) || seenCodes.has(code)) {
            // Unknown, unreadable (throwing getter), or duplicated
            // defect codes are not a publishable declaration.
            return chooseOne;
        }
        seenCodes.add(code);
        if (code === "other") {
            const rawNote = field(item, "note");
            // Bounded before trimming: a 5000-space padded note is
            // malformed, not a valid short note after a huge scan.
            const note = typeof rawNote === "string" && rawNote.length <= 2000
                ? rawNote.trim() : "";
            if (!note || note.length > 300) { // backend MAX_DEFECT_NOTE
                return writeNote;
            }
        }
    }
    return null;
    } catch (_) {
        return mustAnswer; // hostile items proxy: never crash publish
    }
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

// Frozen: one caller mutating a shared label map must not rewrite
// trust copy (or invent a code) for every other screen.
Object.freeze(DEFECT_LABELS);
Object.freeze(RISK_LEVEL_LABELS);
Object.freeze(RISK_REASON_LABELS);
Object.freeze(VIEWING_STATUS_LABELS);
Object.freeze(SAFETY_TIP_LABELS);

export function labelOf(map, code) {
    // Own string values only: inherited members ("constructor",
    // "__proto__", "toString") are not labels, and a non-string value
    // must never reach a <Text> child.
    if (!map || typeof map !== "object" || typeof code !== "string"
            || code.length > 256) {
        return null;
    }
    try {
        // Exact own key first, then the normalized code so disguised
        // spellings (" Engine-Issue ") still resolve their label.
        const key = Object.prototype.hasOwnProperty.call(map, code)
            ? code : normCode(code);
        if (!key || !Object.prototype.hasOwnProperty.call(map, key)) return null;
        const value = map[key];
        return typeof value === "string" && value && value.length <= 2000
            ? value : null;
    } catch (_) {
        return null; // throwing getter / proxy map: no label invented
    }
}

// Price-percentile honesty: render only a real gated block.
export function percentileScopeKey(scope) {
    const norm = normCode(scope);
    return norm === "city" || /^city(_[a-z0-9]+)+$/.test(norm)
        ? "مدينتك" : "دولتك"; // i18n-data: tr() key
}
