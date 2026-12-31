// Mobile mirror of frontend/src/lib/passwordPolicy.js (S10/U-119):
// one password rule for register / reset / change, matching the
// server bounds (8-128). Keep the two files in lockstep; the
// contract test asserts identical verdicts on shared samples.
// Login is exempt: existing passwords must always be submittable.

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

// Returns an Arabic source key for t(), or "" when acceptable.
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
