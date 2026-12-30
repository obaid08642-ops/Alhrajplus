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

// ---- S09: honest badge meanings, phone proof, KYC lock, safe meeting ----
// Every badge/level carries a written meaning beside it. A confirmed
// phone proves possession of that number only, never official
// identity; confirmed deals are a past record, never a guarantee;
// official-identity document verification is legally blocked while
// the KYC flag is off, so no document/selfie may be requested.
export const TRUST_TIER_MEANINGS = {
    trusted: "مستوى بائع موثوق: هاتف مؤكد وتقييمات وصفقات مكتملة مسجلة دون بلاغات مفتوحة، وليس ضمانًا من المنصة لأي صفقة", // i18n-data: tr() key
    established: "مستوى بائع راسخ: هاتف مؤكد وإشارات نشاط متراكمة على المنصة، وليس ضمانًا من المنصة لأي صفقة", // i18n-data: tr() key
    contact_verified: "مستوى تواصل مؤكد: أثبت البائع امتلاك رقم هاتفه، ولا يثبت هويته الرسمية ولا يضمن أي صفقة", // i18n-data: tr() key
    new: "بائع جديد: لم تكتمل إشارات الثقة بعد، فلا شارة له — تعامل بحذر وقابل في مكان عام", // i18n-data: tr() key
};
export const TRUST_CRITERION_MEANINGS = {
    phone_verified: "هاتف مؤكد: أثبت صاحب الحساب امتلاك الرقم نفسه وقت التأكيد — لا يثبت هويته الرسمية", // i18n-data: tr() key
    email_verified: "بريد مؤكد: أثبت صاحب الحساب الوصول إلى بريده — لا يثبت هويته الرسمية", // i18n-data: tr() key
    identity_verified: "هوية رسمية رُوجعت مستنداتها وقت المراجعة — ليست ضمانًا للبائع أو لأي صفقة", // i18n-data: tr() key
    account_age: "عمر الحساب محسوب من تاريخ إنشائه على المنصة", // i18n-data: tr() key
    completed_listings: "صفقات مؤكدة: {n} صفقة مكتملة مسجلة على المنصة — سجل سابق، لا ضمان لصفقتك القادمة", // i18n-data: tr() key
    ratings: "تقييمات مشترين سابقين مسجلة على المنصة — آراء مستخدمين، ليست ضمانًا", // i18n-data: tr() key
};
export const IDENTITY_BLOCKED_MEANING_KEY = "الهوية الرسمية: غير مؤكدة — توثيق المستندات الرسمية محجوب قانونيًا حاليًا، فلا تُطلب منك وثيقة ولا صورة سيلفي"; // i18n-data: tr() key
export const KYC_LOCKED_TITLE_KEY = "توثيق الهوية بالمستند مقفل حاليًا"; // i18n-data: tr() key
export const KYC_LOCKED_REASON_KEY = "سبب الإغلاق: لم تكتمل المتطلبات القانونية والتراخيص اللازمة لمعالجة مستندات الهوية الرسمية، لذلك لا نطلب ولا نقبل أي وثيقة أو صورة سيلفي الآن. أي موقع أو شخص يطلبها باسم المنصة فهو لا يمثلنا — بلّغ عنه."; // i18n-data: tr() key
export const PHONE_PROOF_KEY = "إثبات الرقم نفسه: التأكيد يكون برمز يصل إلى الرقم نفسه أو بمشاركة جهة اتصالك عبر تيليجرام من الرقم نفسه — لا يكفي كتابة الرقم أو إرسال صورة له."; // i18n-data: tr() key
export const PHONE_TELEGRAM_UNAVAILABLE_KEY = "اربط تيليجرام أولًا ثم شارك جهة اتصالك من بوت شاري، أو استخدم رمزًا يصل إلى الرقم نفسه إن كانت خدمة الرسائل مهيأة."; // i18n-data: tr() key
export const PHONE_TELEGRAM_PENDING_KEY = "أرسلنا طلب مشاركة جهة الاتصال إلى بوت شاري في تيليجرام. شارك رقمك نفسه من هناك ثم اضغط تأكيد هنا."; // i18n-data: tr() key
export const PHONE_NO_CHANNEL_REFUSAL_KEY = "لا توجد قناة إثبات متاحة حاليًا، لذلك رُفض التأكيد: لن يُعتبر الرقم مؤكدًا ولن تظهر أي شارة حتى تتوفر قناة تصل إلى الرقم نفسه."; // i18n-data: tr() key
export const PHONE_MEANING_KEY = "تأكيد الهاتف يثبت امتلاك الرقم فقط، ولا يثبت هويتك الرسمية."; // i18n-data: tr() key

const _EARNED_TIERS = new Set(["trusted", "established", "contact_verified"]);
const _count = (v) => (typeof v === "number" && Number.isFinite(v)
    ? Math.min(1000000000, Math.max(0, Math.floor(v))) : 0);

// Server contract (trust_lifecycle.public_trust): badge is a boolean,
// never a string. A string "true"/"false", a badge on the "new" tier,
// or an unknown tier all fail closed to no badge.
export function normalizeSellerTrust(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const tierRaw = _field(raw, "tier");
    const tier = typeof tierRaw === "string"
        && Object.prototype.hasOwnProperty.call(TRUST_TIER_MEANINGS, tierRaw)
        ? tierRaw : null;
    const earnedRaw = _field(raw, "earned");
    const criteriaRaw = _field(raw, "criteria");
    let earned = [];
    if (Array.isArray(earnedRaw)) {
        earned = earnedRaw.filter((k) => typeof k === "string"
            && Object.prototype.hasOwnProperty.call(
                TRUST_CRITERION_MEANINGS, k));
    } else if (Array.isArray(criteriaRaw)) {
        earned = criteriaRaw
            .filter((c) => c && typeof c === "object"
                && _field(c, "earned") === true)
            .map((c) => _field(c, "key"))
            .filter((k) => typeof k === "string"
                && Object.prototype.hasOwnProperty.call(
                    TRUST_CRITERION_MEANINGS, k));
    }
    const signals = _field(raw, "signals");
    const sold = _count(_field(raw, "sold_count")
        ?? (signals && typeof signals === "object"
            ? _field(signals, "sold_count") : undefined));
    const scoreRaw = _field(raw, "score");
    return {
        tier,
        badge: _field(raw, "badge") === true && _EARNED_TIERS.has(tier),
        score: typeof scoreRaw === "number" && Number.isFinite(scoreRaw)
            ? Math.min(100, Math.max(0, Math.round(scoreRaw))) : null,
        earned: [...new Set(earned)].slice(0, 6),
        sold_count: sold,
        rating_count: _count(_field(raw, "rating_count")),
    };
}

// Written meaning lines beside a badge/level: [{id, key, n}] where key
// is an Arabic tr() key and {n} in it is replaced by n when present.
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
    const enabled = _field(status, "enabled") === true;
    const name = _field(status, "status");
    return {
        known: true,
        locked: !enabled,
        canUpload: enabled && _field(status, "badge_active") !== true
            && name !== "pending",
    };
}

// Explicit refusal when no proof channel reaches the number itself
// (provider unconfigured = HTTP 503 from the start endpoint).
export function phoneChannelRefusal(errorLike) {
    if (!errorLike || typeof errorLike !== "object") return false;
    const status = _field(errorLike, "status")
        ?? _field(_field(errorLike, "response"), "status");
    if (status === 503) return true;
    const detail = _field(errorLike, "detail");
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
        rows = _field(rows, "checked");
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
