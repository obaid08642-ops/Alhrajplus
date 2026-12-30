// S10 web (U-119/U-120): honest capabilities, translated errors,
// unified password policy, tri-state session classification, and
// safe returnTo for guest gates.
import {
    formatAuthError, parseAuthError, callbackErrorKey, AUTH_ERROR_KEYS,
} from "./authErrors";
import { cleanCapabilities, anySignIn } from "./authCapabilities";
import { validateNewPassword, PASSWORD_MAX } from "./passwordPolicy";
import {
    classifySessionError, cacheableUser, readCachedUser, writeCachedUser,
} from "./authSession";
import { sanitizeReturnTo, loginUrlFor } from "./guestGate";

const tr = (s) => s;
const axiosErr = (status, data) => ({ response: { status, data } });

describe("auth errors are never raw English codes", () => {
    test.each([
        "invalid_credentials", "rate_limited", "email_already_registered",
        "phone_country_mismatch", "otp_channel_required",
        "password_auth_not_enabled", "last_login_method", "invalid_token",
    ])("%s maps to Arabic copy", (code) => {
        const out = formatAuthError(axiosErr(400, { detail: code, code }), tr);
        expect(out).toBe(AUTH_ERROR_KEYS[code]);
        expect(out).not.toContain(code);
        expect(/[\u0600-\u06ff]/.test(out)).toBe(true);
    });
    test("unknown code and unknown English sentence fail closed", () => {
        expect(formatAuthError(axiosErr(400, { detail: "some_new_code" }), tr))
            .toBe("حدث خطأ. حاول مرة أخرى."); // i18n-data: Arabic source key, translated via t()/tr() at render
        expect(formatAuthError(axiosErr(500, { detail: "Something broke badly" }), tr))
            .toBe("حدث خطأ. حاول مرة أخرى."); // i18n-data: Arabic source key, translated via t()/tr() at render
    });
    test("Arabic server detail passes through", () => {
        expect(formatAuthError(axiosErr(422, { detail: "يرجى اختيار دولة مدعومة" }), tr)) // i18n-data: Arabic source key, translated via t()/tr() at render
            .toBe("يرجى اختيار دولة مدعومة"); // i18n-data: Arabic source key, translated via t()/tr() at render
    });
    test("rate limit carries the wait", () => {
        const out = formatAuthError(
            axiosErr(429, { code: "rate_limited", retry_after_seconds: 900 }), tr);
        expect(out).toContain("15");
    });
    test("network failure is its own message", () => {
        expect(parseAuthError({ request: {}, message: "Network Error" }).code)
            .toBe("network");
    });
    test("callback errors map by provider", () => {
        expect(callbackErrorKey("x")).toContain("X");
        expect(callbackErrorKey("snap")).toContain("Snapchat");
        expect(callbackErrorKey("access_denied")).toContain("أُلغي"); // i18n-data: Arabic source key, translated via t()/tr() at render
        expect(callbackErrorKey("../../etc")).toBe("حدث خطأ. حاول مرة أخرى."); // i18n-data: Arabic source key, translated via t()/tr() at render
    });
});

describe("provider capabilities fail closed", () => {
    test("legacy password_optional alone never enables password forms", () => {
        const cap = cleanCapabilities({
            google: true, email_otp: true, password_optional: true,
        });
        expect(cap.loaded).toBe(true);
        expect(cap.emailOtp).toBe(true);
        expect(cap.passwordLogin).toBe(false);
        expect(cap.passwordRegister).toBe(false);
        expect(cap.passwordReset).toBe(false);
    });
    test("explicit password flags enable exactly those paths", () => {
        const cap = cleanCapabilities({
            email_otp: false, password_login: true,
            password_register: false, password_reset: true,
        });
        expect(cap.passwordLogin).toBe(true);
        expect(cap.passwordRegister).toBe(false);
        expect(cap.passwordReset).toBe(true);
    });
    test("unconfigured providers stay hidden; garbage is unloaded", () => {
        const cap = cleanCapabilities({ google: false, telegram_otp: false });
        expect(anySignIn(cap)).toBe(false);
        expect(cleanCapabilities(null).loaded).toBe(false);
        expect(cleanCapabilities("yes").loaded).toBe(false);
    });
});

describe("one password rule (8-128, not weak)", () => {
    test("bounds and strength", () => {
        expect(validateNewPassword("Ab1!xyz")).not.toBe("");
        expect(validateNewPassword("abcdefgh")).not.toBe("");
        expect(validateNewPassword("Abcdefg1")).toBe("");
        expect(validateNewPassword(`Aa1!${"x".repeat(PASSWORD_MAX)}`)).not.toBe("");
    });
});

describe("tri-state session classification", () => {
    test("only 401 is guest", () => {
        expect(classifySessionError(axiosErr(401, {}))).toBe("guest");
        expect(classifySessionError(axiosErr(500, {}))).toBe("unknown");
        expect(classifySessionError(axiosErr(403, {}))).toBe("unknown");
        expect(classifySessionError(new Error("Network Error"))).toBe("unknown");
        expect(classifySessionError(null)).toBe("unknown");
    });
    test("cached user keeps only display fields", () => {
        const store = {
            data: {},
            getItem(k) { return this.data[k] || null; },
            setItem(k, v) { this.data[k] = v; },
            removeItem(k) { delete this.data[k]; },
        };
        writeCachedUser(store, {
            id: "u1", name: "أحمد", email: "a@b.co", // i18n-data: Arabic source key, translated via t()/tr() at render
            access_token: "secret", role: "user",
        });
        const cached = readCachedUser(store);
        expect(cached.name).toBe("أحمد"); // i18n-data: Arabic source key, translated via t()/tr() at render
        expect(cached.access_token).toBeUndefined();
        expect(cacheableUser({ name: "no id" })).toBeNull();
    });
});

describe("returnTo safety", () => {
    test("same-app paths pass, hostile ones fail", () => {
        expect(sanitizeReturnTo("/listing/abc?resume=comment#comments"))
            .toBe("/listing/abc?resume=comment#comments");
        expect(sanitizeReturnTo("//evil.example")).toBeNull();
        expect(sanitizeReturnTo("https://evil.example")).toBeNull();
        expect(sanitizeReturnTo("/%2fevil.example")).toBeNull();
        expect(sanitizeReturnTo("/listing\\@evil")).toBeNull();
        expect(sanitizeReturnTo("/login")).toBeNull();
        expect(sanitizeReturnTo("/eg/register")).toBeNull();
        expect(sanitizeReturnTo("/auth/callback")).toBeNull();
    });
    test("sensitive params are stripped", () => {
        expect(sanitizeReturnTo("/listing/1?token=abc&resume=comment"))
            .toBe("/listing/1?resume=comment");
    });
    test("loginUrlFor carries the target", () => {
        expect(loginUrlFor("/listing/1?resume=comment"))
            .toBe("/login?returnTo=%2Flisting%2F1%3Fresume%3Dcomment");
        expect(loginUrlFor("/")).toBe("/login");
        expect(loginUrlFor("//evil.example")).toBe("/login");
    });
});
