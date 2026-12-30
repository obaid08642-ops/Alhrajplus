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

// ---- S09: honest badge meanings, phone proof, KYC lock, safe meeting ----
// Every badge/level carries a written meaning beside it. A confirmed
// phone proves possession of that number only, never official
// identity; confirmed deals are a past record, never a guarantee;
// official-identity document verification is legally blocked while
// the KYC flag is off, so no document/selfie may be requested.
export const TRUST_TIER_MEANINGS = {
    trusted: "مستوى بائع موثوق: هاتف مؤكد وتقييمات وصفقات مكتملة مسجلة دون بلاغات مفتوحة، وليس ضمانًا من المنصة لأي صفقة", // i18n-data: t() key
    established: "مستوى بائع راسخ: هاتف مؤكد وإشارات نشاط متراكمة على المنصة، وليس ضمانًا من المنصة لأي صفقة", // i18n-data: t() key
    contact_verified: "مستوى تواصل مؤكد: أثبت البائع امتلاك رقم هاتفه، ولا يثبت هويته الرسمية ولا يضمن أي صفقة", // i18n-data: t() key
    new: "بائع جديد: لم تكتمل إشارات الثقة بعد، فلا شارة له — تعامل بحذر وقابل في مكان عام", // i18n-data: t() key
};
export const TRUST_CRITERION_MEANINGS = {
    phone_verified: "هاتف مؤكد: أثبت صاحب الحساب امتلاك الرقم نفسه وقت التأكيد — لا يثبت هويته الرسمية", // i18n-data: t() key
    email_verified: "بريد مؤكد: أثبت صاحب الحساب الوصول إلى بريده — لا يثبت هويته الرسمية", // i18n-data: t() key
    identity_verified: "هوية رسمية رُوجعت مستنداتها وقت المراجعة — ليست ضمانًا للبائع أو لأي صفقة", // i18n-data: t() key
    account_age: "عمر الحساب محسوب من تاريخ إنشائه على المنصة", // i18n-data: t() key
    completed_listings: "صفقات مؤكدة: {n} صفقة مكتملة مسجلة على المنصة — سجل سابق، لا ضمان لصفقتك القادمة", // i18n-data: t() key
    ratings: "تقييمات مشترين سابقين مسجلة على المنصة — آراء مستخدمين، ليست ضمانًا", // i18n-data: t() key
};
export const IDENTITY_BLOCKED_MEANING_KEY = "الهوية الرسمية: غير مؤكدة — توثيق المستندات الرسمية محجوب قانونيًا حاليًا، فلا تُطلب منك وثيقة ولا صورة سيلفي"; // i18n-data: t() key
export const KYC_LOCKED_TITLE_KEY = "توثيق الهوية بالمستند مقفل حاليًا"; // i18n-data: t() key
export const KYC_LOCKED_REASON_KEY = "سبب الإغلاق: لم تكتمل المتطلبات القانونية والتراخيص اللازمة لمعالجة مستندات الهوية الرسمية، لذلك لا نطلب ولا نقبل أي وثيقة أو صورة سيلفي الآن. أي موقع أو شخص يطلبها باسم المنصة فهو لا يمثلنا — بلّغ عنه."; // i18n-data: t() key
export const PHONE_PROOF_KEY = "إثبات الرقم نفسه: التأكيد يكون برمز يصل إلى الرقم نفسه أو بمشاركة جهة اتصالك عبر تيليجرام من الرقم نفسه — لا يكفي كتابة الرقم أو إرسال صورة له."; // i18n-data: t() key
export const PHONE_TELEGRAM_UNAVAILABLE_KEY = "اربط تيليجرام أولًا ثم شارك جهة اتصالك من بوت شاري، أو استخدم رمزًا يصل إلى الرقم نفسه إن كانت خدمة الرسائل مهيأة."; // i18n-data: t() key
export const PHONE_TELEGRAM_PENDING_KEY = "أرسلنا طلب مشاركة جهة الاتصال إلى بوت شاري في تيليجرام. شارك رقمك نفسه من هناك ثم اضغط تأكيد هنا."; // i18n-data: t() key
export const PHONE_NO_CHANNEL_REFUSAL_KEY = "لا توجد قناة إثبات متاحة حاليًا، لذلك رُفض التأكيد: لن يُعتبر الرقم مؤكدًا ولن تظهر أي شارة حتى تتوفر قناة تصل إلى الرقم نفسه."; // i18n-data: t() key
export const PHONE_MEANING_KEY = "تأكيد الهاتف يثبت امتلاك الرقم فقط، ولا يثبت هويتك الرسمية."; // i18n-data: t() key

const _EARNED_TIERS = new Set(["trusted", "established", "contact_verified"]);
const _count = (v) => (typeof v === "number" && Number.isFinite(v)
    ? Math.min(1000000000, Math.max(0, Math.floor(v))) : 0);

// Server contract (trust_lifecycle.public_trust): badge is a boolean,
// never a string. A string "true"/"false", a badge on the "new" tier,
// or an unknown tier all fail closed to no badge.
export function normalizeSellerTrust(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const tierRaw = field(raw, "tier");
    const tier = typeof tierRaw === "string"
        && Object.prototype.hasOwnProperty.call(TRUST_TIER_MEANINGS, tierRaw)
        ? tierRaw : null;
    const earnedRaw = field(raw, "earned");
    const criteriaRaw = field(raw, "criteria");
    let earned = [];
    if (Array.isArray(earnedRaw)) {
        earned = earnedRaw.filter((k) => typeof k === "string"
            && Object.prototype.hasOwnProperty.call(
                TRUST_CRITERION_MEANINGS, k));
    } else if (Array.isArray(criteriaRaw)) {
        earned = criteriaRaw
            .filter((c) => c && typeof c === "object"
                && field(c, "earned") === true)
            .map((c) => field(c, "key"))
            .filter((k) => typeof k === "string"
                && Object.prototype.hasOwnProperty.call(
                    TRUST_CRITERION_MEANINGS, k));
    }
    const signals = field(raw, "signals");
    const sold = _count(field(raw, "sold_count")
        ?? (signals && typeof signals === "object"
            ? field(signals, "sold_count") : undefined));
    const scoreRaw = field(raw, "score");
    return {
        tier,
        badge: field(raw, "badge") === true && _EARNED_TIERS.has(tier),
        score: typeof scoreRaw === "number" && Number.isFinite(scoreRaw)
            ? Math.min(100, Math.max(0, Math.round(scoreRaw))) : null,
        earned: [...new Set(earned)].slice(0, 6),
        sold_count: sold,
        rating_count: _count(field(raw, "rating_count")),
    };
}

// Written meaning lines beside a badge/level: [{id, key, n}] where key
// is an Arabic t() key and {n} in it is replaced by n when present.
export function trustMeaningLines(rawTrust) {
    const trust = normalizeSellerTrust(rawTrust);
    if (!trust || !trust.tier) return [];
    const lines = [{ id: `tier-${trust.tier}`,
        key: TRUST_TIER_MEANINGS[trust.tier] }];
    const has = (k) => trust.earned.includes(k);
    if (has("phone_verified")) {
        lines.push({ id: "phone_verified",
            key: TRUST_CRITERION_MEANINGS.phone_verified });
    }
    if (has("email_verified")) {
        lines.push({ id: "email_verified",
            key: TRUST_CRITERION_MEANINGS.email_verified });
    }
    if (trust.sold_count > 0 || has("completed_listings")) {
        lines.push({ id: "completed_listings",
            key: TRUST_CRITERION_MEANINGS.completed_listings,
            n: trust.sold_count });
    }
    if (has("ratings")) {
        lines.push({ id: "ratings",
            key: TRUST_CRITERION_MEANINGS.ratings });
    }
    if (has("account_age")) {
        lines.push({ id: "account_age",
            key: TRUST_CRITERION_MEANINGS.account_age });
    }
    lines.push(has("identity_verified")
        ? { id: "identity_verified",
            key: TRUST_CRITERION_MEANINGS.identity_verified }
        : { id: "identity_blocked", key: IDENTITY_BLOCKED_MEANING_KEY });
    return lines;
}

// KYC lock: while enabled is not strictly true, no document/selfie
// upload may be offered at all; the panel explains the legal closure.
export function kycLockState(status) {
    if (!status || typeof status !== "object" || Array.isArray(status)) {
        return { known: false, locked: true, canUpload: false };
    }
    const enabled = field(status, "enabled") === true;
    const name = field(status, "status");
    return {
        known: true,
        locked: !enabled,
        canUpload: enabled && field(status, "badge_active") !== true
            && name !== "pending",
    };
}

// Explicit refusal when no proof channel reaches the number itself
// (provider unconfigured = HTTP 503 from the start endpoint).
export function phoneChannelRefusal(errorLike) {
    if (!errorLike || typeof errorLike !== "object") return false;
    const status = field(errorLike, "status")
        ?? field(field(errorLike, "response"), "status");
    if (status === 503) return true;
    const detail = field(errorLike, "detail");
    return typeof detail === "string"
        && (detail.includes("غير مهيأة") || detail.includes("غير متاحة")); // i18n-allow: S09 assertion/matcher/comment
}

// Safe-meeting checklist: interactive, stored locally only (no server
// contract exists for it), shareable details built from the same state.
export const SAFE_MEETING_CHECKLIST_CODES = Object.keys(SAFETY_TIP_LABELS);
export function safeMeetingChecked(raw) {
    let rows = raw;
    if (typeof raw === "string") {
        try { rows = JSON.parse(raw.slice(0, 4096)); } catch (_) { rows = []; }
    }
    if (rows && typeof rows === "object" && !Array.isArray(rows)) {
        rows = field(rows, "checked");
    }
    if (!Array.isArray(rows)) return [];
    return [...new Set(rows.filter((c) => typeof c === "string"
        && Object.prototype.hasOwnProperty.call(SAFETY_TIP_LABELS, c)))];
}
export function safeMeetingToggle(checked, code) {
    const current = safeMeetingChecked(checked);
    if (!Object.prototype.hasOwnProperty.call(SAFETY_TIP_LABELS, code)) {
        return current;
    }
    return current.includes(code)
        ? current.filter((c) => c !== code) : [...current, code];
}
