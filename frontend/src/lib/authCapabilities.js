// S10 (U-119): honest sign-in capabilities from GET /auth/providers.
//
// A button/form renders only when the server confirms that path can
// actually complete. Social providers and email OTP are explicit
// booleans. Password paths need explicit confirmation too
// (password_login / password_register / password_reset): the legacy
// password_optional flag only says a password is not required, and it
// stayed true while the Worker ran otp_only (503 on every password
// route), so it must never be read as "password works". Absent or
// malformed confirmation fails closed — no dead form.

const get = (o, k) => { try { return o == null ? undefined : o[k]; } catch (_) { return undefined; } };
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const flag = (v) => v === true || v === 1
    || (typeof v === "string" && ["true", "yes", "1"].includes(v.trim().toLowerCase()));
// First present alias decides; a present false is a real "disabled",
// never overridden by a later alias.
const pickFlag = (raw, keys) => {
    for (const k of keys) {
        const v = get(raw, k);
        if (v !== undefined && v !== null) return flag(v);
    }
    return false;
};

export const EMPTY_CAPABILITIES = Object.freeze({
    loaded: false,
    google: false, apple: false, x: false, snapchat: false, telegram: false,
    emailOtp: false,
    passwordLogin: false, passwordRegister: false, passwordReset: false,
    stagingTestLogin: false,
});

export function cleanCapabilities(raw) {
    if (!isRecord(raw)) return { ...EMPTY_CAPABILITIES };
    const passwordAny = pickFlag(raw, [
        "password_login", "password_auth", "password_enabled",
        "password_auth_enabled",
    ]);
    const hasPasswordAny = ["password_login", "password_auth",
        "password_enabled", "password_auth_enabled"]
        .some((k) => get(raw, k) !== undefined && get(raw, k) !== null);
    return {
        loaded: true,
        google: flag(get(raw, "google")),
        apple: flag(get(raw, "apple")),
        x: flag(get(raw, "x")),
        snapchat: flag(get(raw, "snapchat")),
        telegram: flag(get(raw, "telegram_otp")) || flag(get(raw, "telegram")),
        emailOtp: pickFlag(raw, ["email_otp", "emailOtp"]),
        passwordLogin: hasPasswordAny ? passwordAny
            : pickFlag(raw, ["password_login_enabled"]),
        passwordRegister: pickFlag(raw, [
            "password_register", "password_registration",
        ]) || (hasPasswordAny && passwordAny
            && get(raw, "password_register") === undefined
            && get(raw, "password_registration") === undefined),
        passwordReset: pickFlag(raw, [
            "password_reset", "password_recovery",
        ]) || (hasPasswordAny && passwordAny
            && get(raw, "password_reset") === undefined
            && get(raw, "password_recovery") === undefined),
        // Staging-only test sign-in: server flag is true only
        // behind the hard staging environment guard, so this form
        // can never render in production.
        stagingTestLogin: flag(get(raw, "staging_test_login")),
    };
}

export function anySocial(cap) {
    return !!(cap && (cap.google || cap.apple || cap.x
        || cap.snapchat || cap.telegram));
}

export function anySignIn(cap) {
    return !!(cap && (cap.emailOtp || cap.passwordLogin
        || cap.stagingTestLogin || anySocial(cap)));
}
