// S10 (U-119/U-120): server auth/account errors are machine codes
// (snake_case English). They must never reach the user raw: every code
// maps to an Arabic source string that the caller passes through tr(),
// so all seven UI languages get a readable message with a next step.
// Unknown codes and unknown English sentences fail closed to a generic
// translated message; an Arabic detail from the server passes through.

export const AUTH_ERROR_KEYS = Object.freeze({
    invalid_credentials: "بيانات الدخول غير صحيحة. تحقق من البريد وكلمة المرور أو ادخل برمز يصلك على البريد.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_email: "أدخل بريداً إلكترونياً صحيحاً", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_identifier: "أدخل بريداً إلكترونياً صحيحاً", // i18n-data: Arabic source key, translated via t()/tr() at render
    email_already_registered: "هذا البريد مسجل بالفعل. سجّل دخولك بدلاً من إنشاء حساب جديد.", // i18n-data: Arabic source key, translated via t()/tr() at render
    phone_already_registered: "رقم الجوال مسجل بالفعل في حساب آخر.", // i18n-data: Arabic source key, translated via t()/tr() at render
    contact_already_linked: "وسيلة التواصل هذه مرتبطة بحساب آخر بالفعل.", // i18n-data: Arabic source key, translated via t()/tr() at render
    identity_already_linked: "طريقة الدخول هذه مرتبطة بحساب آخر بالفعل.", // i18n-data: Arabic source key, translated via t()/tr() at render
    rate_limited: "محاولات كثيرة. انتظر قليلاً ثم حاول مرة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    otp_channel_required: "لا توجد قناة لإرسال رمز توثيق الجوال. وثّق بريدك أولاً أو اربط حساب تيليجرام ثم حاول مجدداً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    otp_channel_invalid: "قناة إرسال الرمز غير متاحة حالياً. جرّب وسيلة دخول أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    phone_country_mismatch: "رقم الجوال لا ينتمي إلى الدولة المختارة. تحقق من الدولة والرقم.", // i18n-data: Arabic source key, translated via t()/tr() at render
    country_mismatch: "رقم الجوال لا ينتمي إلى الدولة المختارة. تحقق من الدولة والرقم.", // i18n-data: Arabic source key, translated via t()/tr() at render
    country_required: "اختر دولة الحساب أولاً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    country_unsupported: "هذه الدولة غير مدعومة حالياً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    unsupported_country: "هذه الدولة غير مدعومة حالياً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    country_not_configured: "هذه الدولة غير مهيأة بعد. اختر دولة أخرى أو حاول لاحقاً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    password_auth_not_enabled: "الدخول بكلمة المرور غير مفعّل حالياً. ادخل برمز يصلك على بريدك.", // i18n-data: Arabic source key, translated via t()/tr() at render
    password_optional_use_otp: "ادخل برمز يصلك على بريدك؛ كلمة المرور غير مطلوبة.", // i18n-data: Arabic source key, translated via t()/tr() at render
    provider_not_configured: "وسيلة الدخول هذه غير مهيأة على الخادم حالياً. جرّب وسيلة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    provider_send_failed: "تعذر إرسال الرمز حالياً. حاول مرة أخرى بعد قليل.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_token: "الرابط غير صالح أو منتهٍ أو مستخدم من قبل. اطلب رابطاً جديداً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    token_already_used: "الرابط غير صالح أو منتهٍ أو مستخدم من قبل. اطلب رابطاً جديداً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_code: "رمز التحقق غير صحيح أو منتهٍ. تحقق منه أو اطلب رمزاً جديداً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    code_required: "أدخل رمز التحقق أولاً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    code_replayed: "هذا الرمز استُخدم من قبل. اطلب رمزاً جديداً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    unauthorized: "انتهت جلستك. سجّل دخولك من جديد.", // i18n-data: Arabic source key, translated via t()/tr() at render
    session_expired: "انتهت جلستك. سجّل دخولك من جديد.", // i18n-data: Arabic source key, translated via t()/tr() at render
    session_revoked: "انتهت جلستك. سجّل دخولك من جديد.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_refresh_token: "انتهت جلستك. سجّل دخولك من جديد.", // i18n-data: Arabic source key, translated via t()/tr() at render
    refresh_token_expired: "انتهت جلستك. سجّل دخولك من جديد.", // i18n-data: Arabic source key, translated via t()/tr() at render
    refresh_reuse_detected: "تم إنهاء الجلسة لأسباب أمنية. سجّل دخولك من جديد.", // i18n-data: Arabic source key, translated via t()/tr() at render
    banned: "هذا الحساب محظور. تواصل مع الدعم إن كنت ترى أن هذا خطأ.", // i18n-data: Arabic source key, translated via t()/tr() at render
    account_not_active: "هذا الحساب غير نشط حالياً. يمكنك تقديم استئناف من صفحة استئناف حظر الحساب.", // i18n-data: Arabic source key, translated via t()/tr() at render
    account_not_found: "الحساب غير موجود.", // i18n-data: Arabic source key, translated via t()/tr() at render
    last_login_method: "لا يمكنك فصل آخر طريقة دخول في حسابك. اربط طريقة أخرى أولاً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    identity_not_found: "طريقة الدخول هذه غير مرتبطة بحسابك.", // i18n-data: Arabic source key, translated via t()/tr() at render
    identity_required: "اختر طريقة الدخول أولاً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    step_up_required: "يلزم تأكيد هويتك قبل هذا التغيير.", // i18n-data: Arabic source key, translated via t()/tr() at render
    reauth_required: "يلزم تأكيد هويتك قبل هذا التغيير.", // i18n-data: Arabic source key, translated via t()/tr() at render
    reauth_failed: "إعادة تأكيد الهوية غير صحيحة. تحقق وحاول مرة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    reauth_no_method: "لا توجد وسيلة لإعادة تأكيد هويتك. وثّق بريدك أو اربط وسيلة دخول أولاً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    password_reproof_required: "يلزم تأكيد هويتك قبل هذا التغيير.", // i18n-data: Arabic source key, translated via t()/tr() at render
    confirmation_required: "يلزم تأكيد صريح قبل تنفيذ هذا الإجراء.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_display_name: "أدخل اسماً صحيحاً لا يتجاوز 80 حرفاً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_name: "أدخل اسماً صحيحاً لا يتجاوز 80 حرفاً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    name_conflict: "الاسم المرسل غير متطابق. حدّث الصفحة وحاول مجدداً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    password_conflict: "كلمتا المرور غير متطابقتين", // i18n-data: Arabic source key, translated via t()/tr() at render
    password_too_short: "كلمة المرور يجب أن تكون 8 أحرف على الأقل", // i18n-data: Arabic source key, translated via t()/tr() at render
    password_too_long: "كلمة المرور يجب ألا تتجاوز 128 حرفاً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    weak_password: "كلمة المرور ضعيفة. استخدم أحرفاً كبيرة وصغيرة وأرقاماً ورموزاً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_password: "كلمة المرور غير مقبولة. استخدم 8 أحرف على الأقل وبحد أقصى 128 حرفاً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_avatar_url: "رابط الصورة غير صالح.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_show_phone: "تعذر تحديث إظهار الجوال. حاول مرة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_presence_visibility: "اختيار ظهور الحضور غير صالح.", // i18n-data: Arabic source key, translated via t()/tr() at render
    unsupported_language: "هذه اللغة غير مدعومة حالياً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_locale: "هذه اللغة غير مدعومة حالياً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    unsupported_field: "هذا الحقل غير قابل للتعديل من هنا.", // i18n-data: Arabic source key, translated via t()/tr() at render
    forbidden_field: "هذا الحقل غير قابل للتعديل من هنا.", // i18n-data: Arabic source key, translated via t()/tr() at render
    no_changes: "لا توجد تغييرات لحفظها.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_phone: "أدخل رقم هاتف صالحًا", // i18n-data: Arabic source key, translated via t()/tr() at render
    phone_invalid: "أدخل رقم هاتف صالحًا", // i18n-data: Arabic source key, translated via t()/tr() at render
    location_not_found: "الموقع غير موجود في الدولة المختارة", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_city: "اسم المدينة غير صالح.", // i18n-data: Arabic source key, translated via t()/tr() at render
    session_not_found: "هذه الجلسة غير موجودة أو منتهية بالفعل.", // i18n-data: Arabic source key, translated via t()/tr() at render
    already_enabled: "التحقق بخطوتين مفعّل بالفعل.", // i18n-data: Arabic source key, translated via t()/tr() at render
    admin_mfa_required: "يلزم تفعيل التحقق بخطوتين أولاً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    internal_error: "حدث خطأ في الخادم. حاول مرة أخرى بعد قليل.", // i18n-data: Arabic source key, translated via t()/tr() at render
    service_busy: "الخدمة مشغولة مؤقتًا. حاول مرة أخرى بعد قليل.", // i18n-data: Arabic source key, translated via t()/tr() at render
    state_store_unavailable: "الخدمة مشغولة مؤقتًا. حاول مرة أخرى بعد قليل.", // i18n-data: Arabic source key, translated via t()/tr() at render
    staging_test_login_forbidden: "حساب الاختبار غير متاح بهذه البيانات.", // i18n-data: Arabic source key, translated via t()/tr() at render
    db_not_configured: "الخدمة غير مهيأة حالياً. حاول لاحقاً أو تواصل مع الدعم.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_body: "بيانات غير صالحة. حدّث الصفحة وحاول مجدداً.", // i18n-data: Arabic source key, translated via t()/tr() at render
    network: "تعذر الاتصال بالخادم. تحقق من اتصالك وحاول مرة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    timeout: "تعذر الاتصال بالخادم. تحقق من اتصالك وحاول مرة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    upload_failed: "تعذر رفع الملف. حاول مرة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    x: "تعذر إتمام الدخول عبر X. حاول مرة أخرى أو جرّب وسيلة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    snap: "تعذر إتمام الدخول عبر Snapchat. حاول مرة أخرى أو جرّب وسيلة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    snapchat: "تعذر إتمام الدخول عبر Snapchat. حاول مرة أخرى أو جرّب وسيلة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    google: "تعذر إتمام الدخول عبر Google. حاول مرة أخرى أو جرّب وسيلة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    apple: "تعذر إتمام الدخول عبر Apple. حاول مرة أخرى أو جرّب وسيلة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    telegram: "تعذر إتمام الدخول عبر تيليجرام. حاول مرة أخرى أو جرّب وسيلة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    access_denied: "أُلغي الدخول عند المزوّد. يمكنك المحاولة مجدداً أو اختيار وسيلة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    user_cancelled: "أُلغي الدخول عند المزوّد. يمكنك المحاولة مجدداً أو اختيار وسيلة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    invalid_state: "انتهت صلاحية جلسة الدخول. حاول مرة أخرى.", // i18n-data: Arabic source key, translated via t()/tr() at render
    no_tokens: "لم نستلم رمز الدخول من الخادم", // i18n-data: Arabic source key, translated via t()/tr() at render
});

export const GENERIC_AUTH_ERROR_KEY = "حدث خطأ. حاول مرة أخرى."; // i18n-data: Arabic source key, translated via t()/tr() at render

const get = (o, k) => { try { return o == null ? undefined : o[k]; } catch (_) { return undefined; } };
const cleanCode = (v) => (typeof v === "string"
    && /^[a-z][a-z0-9_]{0,63}$/.test(v.trim().toLowerCase())
    ? v.trim().toLowerCase() : "");
const hasArabic = (v) => typeof v === "string" && /[\u0600-\u06ff]/.test(v);
const cleanText = (v) => (typeof v === "string"
    ? v.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
        .trim().slice(0, 300)
    : "");

// Extract { code, retryAfterSeconds, arabicDetail } from an axios-like
// error, a raw code string, or an Error whose message is a code.
export function parseAuthError(err) {
    const data = get(get(err, "response"), "data");
    const retryRaw = get(data, "retry_after_seconds")
        ?? get(data, "retryAfterSeconds")
        ?? get(get(get(err, "response"), "headers"), "retry-after");
    const retryNum = typeof retryRaw === "number" ? retryRaw
        : (typeof retryRaw === "string" && /^\d{1,7}$/.test(retryRaw.trim())
            ? Number(retryRaw.trim()) : NaN);
    const retryAfterSeconds = Number.isFinite(retryNum) && retryNum > 0
        ? Math.min(86400, Math.round(retryNum)) : null;
    const candidates = [
        get(data, "code"), get(data, "detail"), get(data, "message"),
        get(err, "code"), typeof err === "string" ? err : get(err, "message"),
    ];
    let arabicDetail = "";
    for (const c of candidates) {
        const code = cleanCode(c);
        if (code && AUTH_ERROR_KEYS[code]) {
            return { code, retryAfterSeconds, arabicDetail: "" };
        }
        if (!arabicDetail && hasArabic(c)) arabicDetail = cleanText(c);
    }
    // No response at all = network/offline, not a server verdict.
    const status = get(get(err, "response"), "status");
    if (err && typeof err === "object" && !get(err, "response")
        && (get(err, "request") || cleanCode(get(err, "code")) === "err_network"
            || /network|timeout|offline/i.test(String(get(err, "message") || "")))) {
        return { code: "network", retryAfterSeconds, arabicDetail: "" };
    }
    if (status === 429) return { code: "rate_limited", retryAfterSeconds, arabicDetail: "" };
    // Unknown 503 on a sign-in surface is a temporary busy state,
    // never a wrong-credentials verdict (known 503 codes above win).
    if (status === 503) return { code: "service_busy", retryAfterSeconds, arabicDetail: "" };
    if (status === 401) return { code: "unauthorized", retryAfterSeconds, arabicDetail: "" };
    return { code: "", retryAfterSeconds, arabicDetail };
}

// trFn translates the Arabic source key (i18n tr). The wait hint is a
// separate translated fragment so numbers stay exact.
export function formatAuthError(err, trFn, fallbackKey) {
    const tr = typeof trFn === "function" ? trFn : (s) => s;
    const { code, retryAfterSeconds, arabicDetail } = parseAuthError(err);
    let text = "";
    if (code && AUTH_ERROR_KEYS[code]) text = tr(AUTH_ERROR_KEYS[code]);
    else if (arabicDetail) text = arabicDetail;
    else text = tr(fallbackKey && typeof fallbackKey === "string"
        ? fallbackKey : GENERIC_AUTH_ERROR_KEY);
    if ((code === "rate_limited" || code === "service_busy"
        || code === "state_store_unavailable") && retryAfterSeconds) {
        const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
        text = `${text} ${tr("حاول بعد")} ${minutes} ${tr("دقيقة تقريباً.")}`;
    }
    return typeof text === "string" && text.trim() ? text : tr(GENERIC_AUTH_ERROR_KEY);
}

// Callback ?error= values (x/snap/google/...) share the same map.
export function callbackErrorKey(raw) {
    const code = cleanCode(raw);
    return (code && AUTH_ERROR_KEYS[code]) || GENERIC_AUTH_ERROR_KEY;
}
