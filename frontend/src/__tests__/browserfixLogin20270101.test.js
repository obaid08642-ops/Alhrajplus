// Browser-fix slice 2 (2027-01-01): login back loop + login page.
// Root causes pinned here: Auth.js re-accepted returnTo values the
// guest gate had rejected (nested encoding grew per hop), gated
// pages pushed /login so Back re-gated forever, post-login pushed
// so Back landed on the login form, OAuth accepted country-prefixed
// auth pages, and social buttons had inconsistent shapes.
import fs from "fs";
import path from "path";
import { sanitizeReturnTo, loginUrlFor } from "../lib/guestGate";
import { sanitizeOAuthReturnTo } from "../lib/oauthPending";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("returnTo loop / nested encoding", () => {
    test("auth pages are never return targets, any prefix or slash", () => {
        for (const bad of ["/login", "/login/", "/login?returnTo=/post",
            "/sa/login", "/eg/register/", "/forgot-password",
            "/kw/reset-password", "/auth/callback", "/%6cogin",
            "/login?returnTo=%2Flogin%3FreturnTo%3D%252Fpost"]) {
            expect(sanitizeReturnTo(bad)).toBeNull();
            expect(sanitizeOAuthReturnTo(bad)).toBeNull();
        }
    });

    test("nested returnTo is stripped, so re-gating cannot grow it", () => {
        expect(sanitizeReturnTo("/post?returnTo=/login%3FreturnTo%3D/post&video=1"))
            .toBe("/post?video=1");
        expect(sanitizeReturnTo("/post?video=1&returnTo=/post")).toBe("/post?video=1");
        expect(sanitizeOAuthReturnTo("/reels?returnTo=/login")).toBe("/reels");
        // Idempotent: sanitizing twice changes nothing (reload-safe).
        const once = sanitizeReturnTo("/sa/post?video=1&token=x&returnTo=/login");
        expect(sanitizeReturnTo(once)).toBe(once);
    });

    test("open redirect forms stay rejected", () => {
        for (const bad of ["//evil.example", "https://evil.example",
            "/\\evil.example", "/%2fevil.example", "/%252fevil.example",
            "javascript:alert(1)", "/post/../login"]) {
            expect(sanitizeReturnTo(bad)).toBeNull();
            expect(loginUrlFor(bad)).toBe("/login");
        }
    });

    test("country prefix survives on the sign-in URL", () => {
        expect(loginUrlFor("/sa/post?video=1"))
            .toBe("/sa/login?returnTo=%2Fsa%2Fpost%3Fvideo%3D1");
        expect(loginUrlFor("/post")).toBe("/login?returnTo=%2Fpost");
        expect(loginUrlFor("/login?returnTo=/post")).toBe("/login");
    });

    test("Auth.js has no fallback re-accepting rejected targets", () => {
        const s = read("pages/Auth.js");
        expect(s).not.toContain("|| safeInternalPath(x)");
        expect(s).toContain("const safeExplicit = sanitizeReturnTo(explicitReturnTo);");
    });
});

describe("history: no back loop", () => {
    test("auto guest redirects replace the gated page", () => {
        for (const rel of ["pages/PostListing.js", "pages/AdjacentPage.js",
            "pages/MyReportsPage.js", "pages/SellerDashboardPage.js",
            "pages/ViewingsPage.js", "pages/TrustPage.js"]) {
            const s = read(rel);
            expect(s).toMatch(/nav\(.*login.*\{ replace: true \}\)/);
        }
    });

    test("post-login navigation replaces the login form", () => {
        const s = read("pages/Auth.js");
        const pushes = s.match(/nav\(postAuthDestination\([^)]*\)\)/g) || [];
        expect(pushes).toEqual([]);
        expect(s).toContain("nav(postAuthDestination(returnTo, result), { replace: true })");
    });

    test("current-location producers sanitize centrally", () => {
        expect(read("components/FollowTargetButton.js"))
            .toContain("loginUrlFor(window.location.pathname + window.location.search)");
        expect(read("pages/SellerStorefrontPage.js"))
            .toContain("loginUrlFor(window.location.pathname)");
        expect(read("pages/PostListing.js"))
            .toContain("loginUrlFor(`${here}${search}`)");
        expect(read("components/AuthCallback.js"))
            .toContain("const safeDestination = (v) => sanitizeReturnTo(v) || \"/\";");
    });
});

describe("login page validation and shapes", () => {
    const s = read("pages/Auth.js");
    test("field errors are local, labelled and clear on edit", () => {
        expect(s).toContain('fieldErr("email"');
        expect(s).toContain('fieldErr("password"');
        expect(s).toContain('fieldErr("otp"');
        expect(s).toContain('fieldErr("mfa"');
        expect(s).toContain('aria-describedby={errField === "otp" ? "login-error" : undefined}');
        expect(s).toContain('invalid={errField === "email"}');
    });

    test("OTP is digits-only 6, MFA needs 6 digits or a recovery code", () => {
        expect(s).toContain('.replace(/\\D/g, "").slice(0, 6)');
        expect(s).toContain("/^[A-Za-z0-9-]{8,64}$/.test(safeMfaCode)");
        expect(s).toContain("if (!safePassword.trim())");
    });

    test("every social button shares one shape and a translated label", () => {
        for (const id of ["google-login-btn", "apple-login-btn", "x-login-btn",
            "snapchat-login-btn", "telegram-login-btn"]) {
            const at = s.indexOf(`data-testid="${id}"`);
            expect(at).toBeGreaterThan(-1);
            expect(s.slice(at, at + 700)).toContain("min-h-[48px]");
            expect(s.slice(at, at + 700)).toContain("rounded-full");
            expect(s.slice(at, at + 700)).toContain("text-sm");
        }
        expect(s).toContain('tr("متابعة بـ Snapchat")');
        expect(s).not.toContain("grid-cols-2 gap-2");
    });

    test("AI FAB does not cover auth cards", () => {
        const fab = read("components/AIAssistantWidget.js");
        expect(fab).toContain('"/login", "/register", "/forgot-password"');
        expect(fab).toContain('bare.startsWith("/auth/")');
    });

    test("auth links keep the country prefix", () => {
        expect(s).toContain("`${authBase(returnTo)}/forgot-password?returnTo=${encodeURIComponent(returnTo)}`");
        expect(s).toContain("`${authBase(returnTo)}/register?returnTo=${encodeURIComponent(returnTo)}`");
        expect(s).toContain("`${authBase(returnTo)}/login?returnTo=${encodeURIComponent(returnTo)}`");
    });
});
