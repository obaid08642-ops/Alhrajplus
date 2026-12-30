// S10 (U-119): one password rule for register / reset / change,
// matching the server bounds (8–128). Register previously accepted
// "weak" while reset rejected it, and fields allowed 1024 chars that
// the server then refused. Login is exempt: existing passwords must
// always be submittable.

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

export function passwordScore(pw) {
    const s = typeof pw === "string" ? pw : "";
    let score = 0;
    if (s.length >= PASSWORD_MIN) score += 1;
    if (s.length >= 12) score += 1;
    if (/[a-z]/.test(s) && /[A-Z]/.test(s)) score += 1;
    if (/\d/.test(s)) score += 1;
    if (/[^A-Za-z0-9]/.test(s)) score += 1;
    return score;
}

const LEVELS = [
    { label: "ضعيفة جداً", color: "bg-[var(--danger)]", width: "w-1/5" }, // i18n-data: Arabic source key, translated via t()/tr() at render
    { label: "ضعيفة", color: "bg-[var(--primary)]", width: "w-2/5" }, // i18n-data: Arabic source key, translated via t()/tr() at render
    { label: "متوسطة", color: "bg-[var(--warning)]", width: "w-3/5" }, // i18n-data: Arabic source key, translated via t()/tr() at render
    { label: "قوية", color: "bg-[var(--success)]", width: "w-4/5" }, // i18n-data: Arabic source key, translated via t()/tr() at render
    { label: "قوية جداً", color: "bg-[var(--success)]", width: "w-full" }, // i18n-data: Arabic source key, translated via t()/tr() at render
];

export function passwordStrength(pw) {
    const score = passwordScore(pw);
    return LEVELS[Math.max(0, Math.min(score - 1, LEVELS.length - 1))];
}

// Returns an Arabic source key for tr(), or "" when acceptable.
export function validateNewPassword(pw) {
    const s = typeof pw === "string" ? pw : "";
    if (s.length < PASSWORD_MIN) {
        return "كلمة المرور يجب أن تكون 8 أحرف على الأقل"; // i18n-data: Arabic source key, translated via t()/tr() at render
    }
    if (s.length > PASSWORD_MAX) {
        return "كلمة المرور يجب ألا تتجاوز 128 حرفاً."; // i18n-data: Arabic source key, translated via t()/tr() at render
    }
    if (passwordScore(s) <= 2) {
        return "كلمة المرور ضعيفة. استخدم أحرفاً كبيرة وصغيرة وأرقاماً ورموزاً."; // i18n-data: Arabic source key, translated via t()/tr() at render
    }
    return "";
}
