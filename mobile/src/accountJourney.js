// S10 account journey — pure, testable logic shared by the auth,
// settings and guest-gate surfaces. No React Native imports here so
// node contract tests can load this module directly.
//
// Laws encoded here:
// - A provider/capability renders only when the server says it is
//   configured (true). Unknown/absent = not configured = no dead
//   button or form (U-119). `password_optional` is NOT a capability:
//   the server has always sent it true while password routes answer
//   503 in otp_only mode, so password capability is the explicit
//   `password: true` flag the S10 server contract must send.
// - Session state is three-way: authenticated / guest / unverified.
//   A network or 5xx failure with a stored credential is unverified,
//   never a false guest (U-119/U-023). Only a real 401/403 ends it.
// - Server error codes map to Arabic source strings (i18n keys);
//   raw English detail never reaches the user.

export const SUPPORTED_COUNTRIES = Object.freeze([
    "SA", "AE", "KW", "QA", "BH", "OM", "EG",
]);

export const COUNTRY_NAMES_AR = Object.freeze({
    SA: "السعودية", AE: "الإمارات", KW: "الكويت", QA: "قطر", // i18n-data: Arabic source key, translated via t()/tr() at render
    BH: "البحرين", OM: "عُمان", EG: "مصر", // i18n-data: Arabic source key, translated via t()/tr() at render
});

export const SUPPORTED_LANGUAGES = Object.freeze(
    ["ar", "en", "ur", "hi", "bn", "fr"]);

const rec = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const field = (o, k) => { try { return o?.[k]; } catch (_) { return undefined; } };
const str = (v, max = 300) => (typeof v === "string" ? v.slice(0, max) : "");

export function normalizeCountryCode(value) {
    if (typeof value !== "string") return "";
    const code = value.trim().toUpperCase();
    return SUPPORTED_COUNTRIES.includes(code) ? code : "";
}

export function normalizeLanguage(value) {
    const lang = str(value, 35).trim().toLowerCase().split(/[-_]/)[0];
    return SUPPORTED_LANGUAGES.includes(lang) ? lang : "ar";
}

// --- Provider capabilities -------------------------------------------
function pickPassword(d, keys) {
    for (const k of keys) {
        const v = field(d, k);
        if (v !== undefined && v !== null) return v === true;
    }
    return false;
}
export function normalizeProviders(data) {
    const d = rec(data);
    return {
        google: field(d, "google") === true,
        apple: field(d, "apple") === true,
        // Native iOS Sign in with Apple needs only the bundle-id
        // audience, not the web Services ID/.p8/redirect trio, so it
        // is its own capability (apple_native) and must not wait
        // for the web OAuth configuration to exist.
        appleNative: field(d, "apple_native") === true,
        x: field(d, "x") === true,
        snapchat: field(d, "snapchat") === true,
        telegram: field(d, "telegram_otp") === true,
        emailOtp: field(d, "email_otp") === true,
        // Unified S10 keys: password/password_auth/password_login
        // (sign-in), password_register (signup), password_reset
        // (forgot/reset). First present alias decides; a present
        // false is a real "disabled". password_optional is NOT a
        // capability and never resurrects a dead password form.
        password: pickPassword(d, ["password_login", "password_auth",
            "password"]),
        passwordLogin: pickPassword(d, ["password_login",
            "password_auth", "password"]),
        passwordRegister: pickPassword(d, ["password_register",
            "password_login", "password_auth", "password"]),
        passwordReset: pickPassword(d, ["password_reset"]),
        // Staging-only test sign-in: true only behind the server's
        // hard staging environment guard; never in production.
        stagingTestLogin: field(d, "staging_test_login") === true,
    };
}

export function anySignInMethod(providers) {
    const p = rec(providers);
    return ["google", "apple", "appleNative", "x", "snapchat", "telegram", "emailOtp", "password", "stagingTestLogin"]
        .some((k) => field(p, k) === true);
}

// --- Three-way session state ------------------------------------------
// outcome: { hasStoredCredential, status } where status is the HTTP
// status of /auth/me (null = network failure / no response).
export function classifySession(outcome) {
    const o = rec(outcome);
    if (field(o, "hasStoredCredential") !== true) return "guest";
    const status = field(o, "status");
    if (status === 200) return "authenticated";
    if (status === 401 || status === 403) return "guest";
    // Network failure, timeout, 429, 5xx, malformed: we hold a
    // credential we could not verify — not a guest.
    return "unverified";
}

export function isAuthRejection(status) {
    return status === 401 || status === 403;
}

// --- Arabic error mapping ----------------------------------------------
// Keys are Arabic source strings passed through tr()/t() by callers.
export const ERROR_MESSAGES_AR = Object.freeze({
    invalid_credentials: "البريد أو كلمة المرور غير صحيحة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_email: "أدخل بريدًا إلكترونيًا صحيحًا.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_otp_code: "رمز التحقق غير صحيح أو منتهٍ. اطلب رمزًا جديدًا.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_code: "رمز التحقق غير صحيح أو منتهٍ. اطلب رمزًا جديدًا.", // i18n-data: Arabic source key, translated via t()/tr() at render
    code_required: "أدخل رمز التحقق.", // i18n-data: Arabic source key, translated via t()/tr() at render
    otp_channel_required: "لا توجد قناة تحقق مرتبطة بحسابك. اربط تيليجرام أو وثّق بريدك أولًا.", // i18n-data: Arabic source key, translated via t()/tr() at render
    otp_channel_invalid: "قناة التحقق غير صالحة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    otp_identifier_invalid: "وجهة إرسال الرمز غير صالحة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    rate_limited: "تمت محاولات كثيرة. أعد المحاولة بعد قليل.", // i18n-data: Arabic source key, translated via t()/tr() at render
    email_already_registered: "هذا البريد مسجل بالفعل. سجّل الدخول بدلًا من إنشاء حساب.", // i18n-data: Arabic source key, translated via t()/tr() at render
    phone_already_registered: "رقم الجوال مسجل بالفعل لحساب آخر.", // i18n-data: Arabic source key, translated via t()/tr() at render
    phone_country_mismatch: "رقم الجوال لا ينتمي إلى الدولة المختارة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    country_required: "اختر دولة الحساب.", // i18n-data: Arabic source key, translated via t()/tr() at render
    country_not_configured: "هذه الدولة غير مهيأة بعد. اختر دولة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    country_mismatch: "الدولة لا تطابق دولة حسابك.", // i18n-data: Arabic source key, translated via t()/tr() at render
    unsupported_country: "يرجى اختيار دولة مدعومة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_name: "أدخل اسمًا صحيحًا.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_display_name: "أدخل اسمًا صحيحًا.", // i18n-data: Arabic source key, translated via t()/tr() at render
    name_conflict: "تعارض في الاسم المرسل. أعد المحاولة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    password_auth_not_enabled: "الدخول بكلمة المرور غير مفعّل. استخدم رمز البريد أو إحدى طرق الدخول المتاحة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    password_optional_use_otp: "كلمة المرور اختيارية. أكمل الدخول برمز البريد أو إحدى الطرق المتاحة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    provider_not_configured: "طريقة الدخول هذه غير مهيأة حاليًا. جرّب طريقة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_token: "الرابط غير صالح أو منتهٍ. اطلب رابطًا جديدًا.", // i18n-data: Arabic source key, translated via t()/tr() at render
    confirmation_required: "يلزم تأكيد صريح لإتمام هذا الإجراء.", // i18n-data: Arabic source key, translated via t()/tr() at render
    step_up_required: "يلزم تأكيد هويتك قبل تغيير البريد أو رقم الجوال.", // i18n-data: Arabic source key, translated via t()/tr() at render
    reauth_required: "يلزم تأكيد هويتك قبل هذا الإجراء.", // i18n-data: Arabic source key, translated via t()/tr() at render
    reauth_failed: "إعادة تأكيد الهوية غير صحيحة. تحقق وحاول مرة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    reauth_no_method: "لا توجد وسيلة لإعادة تأكيد هويتك. وثّق بريدك أو اربط وسيلة دخول أولاً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    forbidden_field: "لا يمكن تغيير هذا الحقل مباشرة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    unsupported_field: "هذا الحقل غير مدعوم بعد.", // i18n-data: Arabic source key, translated via t()/tr() at render
    no_changes: "لا توجد تغييرات لحفظها.", // i18n-data: Arabic source key, translated via t()/tr() at render
    last_login_method: "لا يمكن فك آخر طريقة دخول لحسابك.", // i18n-data: Arabic source key, translated via t()/tr() at render
    identity_not_found: "طريقة الدخول هذه غير موجودة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    identity_required: "اختر طريقة الدخول المراد فكها.", // i18n-data: Arabic source key, translated via t()/tr() at render
    identity_already_linked: "طريقة الدخول هذه مرتبطة بحساب آخر.", // i18n-data: Arabic source key, translated via t()/tr() at render
    contact_already_linked: "هذا البريد أو الرقم مرتبط بحساب آخر.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_password: "كلمة المرور لا تحقق الشروط. استخدم 8 أحرف على الأقل.", // i18n-data: Arabic source key, translated via t()/tr() at render
    password_too_short: "كلمة المرور قصيرة. استخدم 8 أحرف على الأقل.", // i18n-data: Arabic source key, translated via t()/tr() at render
    password_too_long: "كلمة المرور طويلة جدًا. الحد الأقصى 128 حرفًا.", // i18n-data: Arabic source key, translated via t()/tr() at render
    password_conflict: "كلمتا المرور غير متطابقتين.", // i18n-data: Arabic source key, translated via t()/tr() at render
    unauthorized: "انتهت جلسة الدخول. سجل الدخول ثم أعد المحاولة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    account_not_found: "الحساب غير موجود.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_body: "بيانات غير صالحة. تحقق ثم أعد المحاولة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    internal_error: "حدث خطأ في الخدمة. أعد المحاولة لاحقًا.", // i18n-data: Arabic source key, translated via t()/tr() at render
    upload_failed: "تعذر رفع الصورة. تحقق من الاتصال ثم أعد المحاولة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    contact_unavailable: "رقم التواصل غير متاح حاليًا.", // i18n-data: Arabic source key, translated via t()/tr() at render
    network_unavailable: "تعذر الاتصال بالخدمة. تحقق من الإنترنت ثم أعد المحاولة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    service_unavailable: "الخدمة غير متاحة مؤقتًا. أعد المحاولة لاحقًا.", // i18n-data: Arabic source key, translated via t()/tr() at render
    service_busy: "الخدمة مشغولة مؤقتًا. حاول مرة أخرى بعد قليل.", // i18n-data: Arabic source key, translated via t()/tr() at render
    state_store_unavailable: "الخدمة مشغولة مؤقتًا. حاول مرة أخرى بعد قليل.", // i18n-data: Arabic source key, translated via t()/tr() at render
    staging_test_login_forbidden: "حساب الاختبار غير متاح بهذه البيانات.", // i18n-data: Arabic source key, translated via t()/tr() at render
    validation_failed: "تحقق من البيانات المدخلة ثم أعد المحاولة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    authorization_denied: "ليس لديك صلاحية لإتمام هذه العملية.", // i18n-data: Arabic source key, translated via t()/tr() at render
    authentication_required: "انتهت جلسة الدخول. سجل الدخول ثم أعد المحاولة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    request_failed: "حدث خطأ. حاول مرة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
});

const hasArabic = (s) => /[\u0600-\u06FF]/.test(s);

// Resolve one server/local error to an Arabic source string.
// code/detail come from the response body; kind from transport.
// Arabic detail from the server is shown as-is; English detail is
// never shown raw (it is usually a snake_case code or untranslated).
export function arabicErrorKey(input) {
    const o = rec(input);
    const code = str(field(o, "code"), 80).trim();
    if (code && Object.prototype.hasOwnProperty.call(ERROR_MESSAGES_AR, code)) {
        return ERROR_MESSAGES_AR[code];
    }
    const detail = str(field(o, "detail"), 512).trim();
    if (detail && hasArabic(detail)) return detail;
    if (detail && Object.prototype.hasOwnProperty.call(ERROR_MESSAGES_AR, detail)) {
        return ERROR_MESSAGES_AR[detail];
    }
    const kind = str(field(o, "kind"), 80).trim();
    if (kind && Object.prototype.hasOwnProperty.call(ERROR_MESSAGES_AR, kind)) {
        return ERROR_MESSAGES_AR[kind];
    }
    return ERROR_MESSAGES_AR.request_failed;
}

// --- Registration payload ----------------------------------------------
// Every field the form shows must reach the server: country, city,
// referral and language included (U-119: none may be silently dropped).
export function buildRegisterPayload(form) {
    const f = rec(form);
    const country = normalizeCountryCode(str(field(f, "country_code"), 10));
    const language = normalizeLanguage(str(field(f, "language"), 35));
    const referral = str(field(f, "referral_code"), 64).trim();
    const city = str(field(f, "city"), 100).trim();
    const phone = str(field(f, "phone"), 32).trim();
    const payload = {
        name: str(field(f, "name"), 100).trim(),
        email: str(field(f, "email"), 254).trim().toLowerCase(),
        country_code: country || "SA",
        language,
        locale: language,
    };
    const password = str(field(f, "password"), 256);
    if (password) payload.password = password;
    if (phone) payload.phone = phone;
    if (city) payload.city = city;
    if (/^[A-Za-z0-9_-]{6,32}$/.test(referral)) payload.referral_code = referral;
    return payload;
}

// --- Resend-verification outcome ----------------------------------------
// Current server answers a generic success (no enumeration) and may
// add already_verified/sent. The UI must not claim "sent" when the
// server said already verified, and must not claim failure on the
// generic success shape.
export function resendOutcome(data) {
    const d = rec(data);
    if (field(d, "already_verified") === true) return "already_verified";
    if (field(d, "sent") === false) return "not_sent";
    if (field(d, "success") === true || field(d, "sent") === true) return "sent";
    return "unknown";
}

// --- Masked destination (OTP channel disclosure) -------------------------
export function maskEmail(email) {
    const v = str(email, 254).trim().toLowerCase();
    const at = v.indexOf("@");
    if (at < 1) return "";
    const local = v.slice(0, at);
    const domain = v.slice(at + 1);
    if (!domain) return "";
    const head = local.slice(0, Math.min(2, local.length));
    return `${head}•••@${domain}`;
}

// --- Deletion / export honesty -------------------------------------------
// The mobile UI may only promise what the server contract proves.
// Until the server exposes re-auth + cancel + export, these stay
// explicit capability flags the screen reads from the response of
// GET /auth/me/deletion-status (S10 server contract); absent = the
// screen shows the honest limited flow, never a dead button.
export function normalizeDeletionStatus(data) {
    const d = rec(data);
    const requestedAt = field(d, "requested_at");
    const cancelUntil = field(d, "cancel_until");
    return {
        requested: field(d, "requested") === true
            || (typeof requestedAt === "string" && requestedAt.length > 0),
        requestedAt: typeof requestedAt === "string" ? requestedAt.slice(0, 64) : null,
        cancelUntil: typeof cancelUntil === "string" ? cancelUntil.slice(0, 64) : null,
        canCancel: field(d, "can_cancel") === true,
        canExport: field(d, "can_export") === true,
    };
}
