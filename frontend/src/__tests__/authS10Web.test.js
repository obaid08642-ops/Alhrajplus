// S10 web source contracts (U-119/U-120): the surfaces that were
// broken in the account journey audit stay fixed. These pin wiring
// that unit tests cannot see (endpoint + body + state handling).
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("S10 session tri-state", () => {
    const ctx = read("contexts/AuthContext.js");
    test("only 401 becomes guest; network keeps the account", () => {
        expect(ctx).toContain("classifySessionError");
        expect(ctx).toContain('applyUser(false, "guest")');
        expect(ctx).toContain('"unknown"');
        expect(ctx).toContain('window.addEventListener("online"');
    });
    test("profile and settings render unknown, not guest", () => {
        expect(read("pages/ProfilePage.js")).toContain("SessionUnknownCard");
        expect(read("pages/StaticPages.js")).toContain("SessionUnknownCard");
    });
    test("signed-in users are redirected away from login/register", () => {
        const app = read("App.js");
        expect(app).toContain("function AuthRoute");
        expect(app).toContain("<AuthRoute><LoginPage /></AuthRoute>");
        expect(app).toContain("<AuthRoute><RegisterPage /></AuthRoute>");
        expect(app).toContain("`${cc}-profile`");
        expect(app).toContain("`${cc}-settings`");
    });
});

describe("S10 honest capabilities", () => {
    const auth = read("pages/Auth.js");
    test("login/register/forgot/reset gate on server capabilities", () => {
        expect(auth).toContain("useCapabilities");
        expect(auth).toContain("cap.passwordRegister");
        expect(auth).toContain("cap.passwordReset");
        expect(auth).toContain("providers-retry");
        expect(auth).toContain("no-signin-methods");
    });
    test("callback error is read and translated on login", () => {
        expect(auth).toContain('searchParams.get("error")');
        expect(auth).toContain("callbackErrorKey");
    });
    test("OTP resend has cooldown and masked destination", () => {
        expect(auth).toContain("otp-sent-to");
        expect(auth).toContain("otpCooldown");
        expect(auth).toContain("maskEmail");
    });
});

describe("S10 register fields all take effect", () => {
    const auth = read("pages/Auth.js");
    test("country/city/referral/locale/consent are sent", () => {
        expect(auth).toContain("country_code: countryCode");
        expect(auth).toContain("referral_code: referralCode");
        expect(auth).toContain("locale, language: locale");
        expect(auth).toContain("terms_accepted: true");
        expect(auth).toContain('testid="reg-referral"');
        expect(auth).toContain('data-testid="reg-consent"');
    });
    test("forgot keeps malformed email in the form", () => {
        expect(auth).not.toContain("if (!validEmail) { setSent(true)");
        expect(auth).toContain("forgot-correct-email");
        expect(auth).toContain("reset-no-token");
    });
});

describe("S10 verification resend + page", () => {
    test("resend sends the email body with cooldown", () => {
        const panels = read("components/account/AccountPanels.js");
        expect(panels).toContain('api.post("/auth/resend-verification", { email })');
        expect(panels).toContain("cooldown");
    });
    test("verify page confirms explicitly via POST and can resend", () => {
        const page = read("pages/VerifyEmailPage.js");
        expect(page).toContain('api.post("/auth/verify-email", { token })');
        expect(page).not.toContain("api.get(`/auth/verify-email");
        expect(page).toContain("verify-resend-btn");
        expect(page).toContain('api.post("/auth/resend-verification"');
    });
});

describe("S10 unified settings, no duplicates", () => {
    const settings = read("pages/StaticPages.js");
    const profile = read("pages/ProfilePage.js");
    const panels = read("components/account/AccountSettingsPanels.js");
    test("identity/email/password/identities/privacy/countries/export/delete panels exist", () => {
        for (const id of ["identity-panel", "email-change-panel",
            "identities-panel", "privacy-panel", "countries-panel",
            "export-panel", "delete-account-panel"]) {
            expect(panels).toContain(id);
        }
        expect(settings).toContain("AccountSettingsPanels");
    });
    test("profile no longer duplicates settings items or logout", () => {
        expect(profile).not.toContain('data-testid="menu-logout"');
        expect(profile).not.toContain('data-testid="profile-logout"');
        expect(profile).not.toContain('data-testid="menu-terms"');
        expect(profile).not.toContain("ResendVerificationButton");
        expect(settings).toContain('data-testid="settings-logout"');
    });
    test("phone visibility persists via /users/me from settings", () => {
        expect(panels).toContain('api.put("/users/me", { show_phone: next })');
        expect(profile).not.toContain('api.put("/auth/me", { show_phone');
        expect(profile).toContain('api.get("/users/me")');
    });
    test("browsing country never writes the account", () => {
        const country = read("contexts/CountryContext.js");
        expect(country).not.toContain('api.put("/users/me", { country_code: c })');
        expect(panels).toContain("account-country-transfer");
        expect(panels).toContain("browse-country-select");
    });
    test("deletion re-authenticates, single cancel path + export", () => {
        // Server re-auth proof fields: password / MFA / OTP-email code.
        expect(panels).toContain('data-testid="delete-password"');
        expect(panels).toContain('data-testid="delete-mfa-code"');
        expect(panels).toContain('data-testid="delete-otp-code"');
        expect(panels).toContain("body.current_password = password");
        expect(panels).toContain("body.mfa_code = mfaCode.trim()");
        expect(panels).toContain("body.code = code.trim()");
        expect(panels).toContain('purpose: "verify_contact"');
        // Social-only accounts confirm via the verified inbox (202).
        expect(panels).toContain("confirmation_required");
        expect(panels).toContain("email_code");
        expect(panels).toContain("/auth/request-account-deletion");
        expect(panels).toContain("/auth/me/cancel-deletion");
        expect(panels).toContain("/auth/me/deletion-status");
        expect(panels).not.toContain("/auth/cancel-account-deletion");
        expect(panels).toContain("/auth/me/export");
        expect(panels).toContain('api.post("/auth/me/password"');
        expect(panels).not.toContain("/auth/change-password");
    });
    test("MFA has QR, copy/download, confirm, error retry", () => {
        expect(settings).toContain("QRCodeSVG");
        expect(settings).toContain("mfa-codes-download");
        expect(settings).toContain("mfa-status-retry");
        expect(settings).toContain("mfa-disable");
    });
    test("last identity cannot be unlinked from the UI", () => {
        expect(panels).toContain("rows.length <= 1");
        expect(panels).toContain("/auth/me/unlink-identity");
    });
});

describe("S10 guest gates keep returnTo", () => {
    test.each([
        "components/listings/HideMuteButtons.js",
        "components/listings/PriceAlertButton.js",
        "components/listings/PublicReplies.js",
        "components/listings/SellerRatings.js",
        "components/jobs/JobSections.js",
        "pages/AuctionsPage.js",
        "pages/ReelsPage.js",
    ])("%s has no bare /login gate", (rel) => {
        const text = read(rel);
        expect(text).not.toContain('nav("/login")');
        expect(text).not.toContain('navigate("/login")');
        expect(text).toContain("loginUrlFor");
    });
    test("MFA after OAuth/Telegram keeps the destination", () => {
        expect(read("components/AuthCallback.js")).toContain("loginUrlFor(oauthReturnTo)");
        expect(read("pages/XAuthCallback.js")).toContain("loginUrlFor(mfaDest)");
        expect(read("pages/SnapAuthCallback.js")).toContain("loginUrlFor(mfaDest)");
    });
});
