// Slice D1-c web: staging test sign-in renders only on the server
// flag (impossible in production), and a D1 outage during sign-in
// reads as localized «الخدمة مشغولة مؤقتًا», never raw/wrong-creds.
import fs from "fs";
import path from "path";
import { formatAuthError, parseAuthError, callbackErrorKey } from "../lib/authErrors";
import { cleanCapabilities, anySignIn, EMPTY_CAPABILITIES } from "../lib/authCapabilities";
import en from "../i18n/auto_en.json";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const BUSY_AR = "الخدمة مشغولة مؤقتًا. حاول مرة أخرى بعد قليل.";

describe("service_busy localization", () => {
    const busyErr = {
        response: {
            status: 503,
            data: { code: "service_busy", detail: BUSY_AR, retry_after_seconds: 300 },
            headers: { "retry-after": "300" },
        },
    };
    test("busy code maps to the localized message with wait hint", () => {
        const text = formatAuthError(busyErr, (s) => s);
        expect(text).toContain(BUSY_AR);
        expect(text).toContain("5");
        expect(text).not.toContain("service_busy");
        expect(parseAuthError(busyErr).code).toBe("service_busy");
    });
    test("unknown 503 is busy, known 503 code still wins", () => {
        expect(parseAuthError({ response: { status: 503, data: {} } }).code)
            .toBe("service_busy");
        expect(parseAuthError({
            response: { status: 503, data: { code: "provider_not_configured" } },
        }).code).toBe("provider_not_configured");
    });
    test("social callback error=service_busy localizes", () => {
        expect(callbackErrorKey("service_busy")).toBe(BUSY_AR);
    });
    test("english dictionary carries the busy message", () => {
        expect(en[BUSY_AR]).toMatch(/temporarily busy/i);
    });
});

describe("staging test login capability", () => {
    test("flag off by default and only exact server true enables", () => {
        expect(EMPTY_CAPABILITIES.stagingTestLogin).toBe(false);
        expect(cleanCapabilities({}).stagingTestLogin).toBe(false);
        expect(cleanCapabilities({ staging_test_login: false }).stagingTestLogin).toBe(false);
        expect(cleanCapabilities({ staging_test_login: true }).stagingTestLogin).toBe(true);
        expect(anySignIn(cleanCapabilities({ staging_test_login: true }))).toBe(true);
        expect(anySignIn(cleanCapabilities({}))).toBe(false);
    });
    test("form and context wiring are flag-gated", () => {
        const auth = read("pages/Auth.js");
        expect(auth).toContain("cap.stagingTestLogin");
        expect(auth).toContain('data-testid="staging-login-form"');
        const ctx = read("contexts/AuthContext.js");
        expect(ctx).toContain('"/auth/staging/login"');
        expect(ctx).toContain("stagingLogin");
    });
});
