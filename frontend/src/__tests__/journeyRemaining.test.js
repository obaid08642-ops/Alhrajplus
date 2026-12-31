// Journey-remaining friction fixes (post-#724): login no longer
// blanks while capabilities load, OTP country folds + code
// auto-submits, register/buy/support optional fields fold,
// account menu groups, settings anchors, seller dashboard/tools
// one hub, notifications paginate past 100, reserve/bundle/rental
// intent resumes after sign-in, one support home.
import fs from "fs";
import path from "path";
import {
    guestGate, createPendingAction, resolvePendingAction,
    buildReturnTo, GUEST_GATED_ACTIONS,
} from "../lib/guestGate";

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");
const readRoot = (rel) => fs.readFileSync(path.join(__dirname, "../../..", rel), "utf8");

describe("journey-remaining", () => {
    test("reserve/bundle/rental are gated actions that resume", () => {
        for (const action of ["reserve", "bundle", "rental"]) {
            expect(GUEST_GATED_ACTIONS).toContain(action);
            const gate = guestGate(action, null, { listingId: "L1" });
            expect(gate.requiresAuth).toBe(true);
            expect(gate.returnTo).toBe(`/listing/L1?resume=${action}`);
            expect(buildReturnTo(action, { listingId: "L1" }))
                .toBe(`/listing/L1?resume=${action}`);
            const pending = createPendingAction(action, { listingId: "L1" });
            const resolved = resolvePendingAction(pending, { id: "u1" });
            expect(resolved.action).toBe(action);
            expect(resolved.returnTo).toBe(`/listing/L1?resume=${action}`);
        }
    });

    test("web listing detail wires reserve/bundle/rental resume", () => {
        const src = read("../pages/ListingDetail.js");
        for (const action of ["reserve", "bundle", "rental"]) {
            expect(src).toContain(`goLoginForAction("${action}")`);
            expect(src).toContain(`data-testid="${action}-btn"`);
        }
    });

    test("mobile listing detail wires reserve/bundle/rental resume", () => {
        const src = readRoot("mobile/src/screens/ListingDetailScreen.js");
        for (const action of ["reserve", "bundle", "rental"]) {
            expect(src).toContain(`gateGuest("${action}")`);
            expect(src).toContain(`resumeIntent === "${action}"`);
        }
        const bits = readRoot("mobile/src/components/AdjacentBitsMobile.js");
        expect(bits).toContain("autoOpenedRef");
        expect(bits).toContain('safeGet(p, "onLogin")');
        const gate = readRoot("mobile/src/guestGate.js");
        expect(gate).toContain('"reserve"');
        expect(gate).toContain('case "rental":');
    });

    test("login keeps email typable while capabilities load; OTP folds country and auto-submits", () => {
        const src = read("../pages/Auth.js");
        expect(src).toContain('data-testid="providers-loading"');
        expect(src).toContain('data-testid="otp-country-summary"');
        expect(src).toContain('data-testid="otp-country-change"');
        expect(src).toContain("otpAutoSubmittedRef");
        expect(src).toContain('data-testid="reg-optional-toggle"');
        const mobile = readRoot("mobile/src/screens/AuthScreens.js");
        expect(mobile).toContain("otpAutoRef");
        expect(mobile).toContain('testID="register-optional-toggle"');
    });

    test("buy and support forms fold optional fields, keywords derive from title", () => {
        const web = read("../pages/WorkflowPage.js");
        expect(web).toContain('data-testid="buy-optional-toggle"');
        expect(web).toContain('data-testid="support-optional-toggle"');
        expect(web).toContain("cleanKeywords(cleanText(form.title, 200)");
        const mobile = readRoot("mobile/src/screens/WorkflowScreens.js");
        expect(mobile).toContain('testID="buy-optional-toggle"');
        expect(mobile).toContain("formClean.title.split");
    });

    test("account menu groups, one seller hub, settings anchors", () => {
        const profile = read("../pages/ProfilePage.js");
        for (const group of ["نشاطي", "البيع والمكافآت", "التنبيهات والثقة", "المساعدة والإعدادات"]) {
            expect(profile).toContain(`menu-group-${group}`);
        }
        expect(profile).toContain('data-testid="menu-support"');
        expect(profile).not.toContain('data-testid="menu-seller-tools"');
        expect(read("../pages/SellerDashboardPage.js")).toContain('data-testid="seller-tools-tab"');
        expect(read("../pages/ReauditGapsPage.js")).toContain('data-testid="seller-dashboard-tab"');
        const settings = read("../pages/StaticPages.js");
        expect(settings).toContain('data-testid="settings-anchors"');
        expect(settings).toContain('id="settings-security"');
        expect(settings).toContain('security === "mfa"');
        const mobileProfile = readRoot("mobile/src/screens/ProfileScreen.js");
        // Mobile groups its menu into three sections (activity /
        // account / help) rather than the web's four menu-group-*
        // headers; integration dedupe kept the mobile grouping.
        expect(mobileProfile).toContain('testID="profile-menu-section-activity"');
        expect(mobileProfile).toContain('testID="profile-menu-section-account"');
        expect(mobileProfile).toContain('testID="profile-menu-section-help"');
        expect(mobileProfile).not.toContain('testID="menu-seller-tools"');
    });

    test("notifications paginate past 100 on web, mobile and worker", () => {
        const web = read("../pages/NotificationsPage.js");
        expect(web).toContain('data-testid="notifications-load-more"');
        expect(web).toContain("cursor: nextCursor");
        const mobile = readRoot("mobile/src/screens/MoreScreens.js");
        expect(mobile).toContain('testID="notifications-load-more"');
        expect(mobile).toContain("cursor: nextCursor");
        const worker = readRoot("workers/src/phase6-notifications.ts");
        expect(worker).toContain("next_cursor");
        expect(worker).toContain("cursor_invalid");
        expect(worker).toContain("created_at < ? OR (created_at = ? AND id < ?)");
    });

    test("one support home: tickets for signed-in, contact for guests, AI escalates", () => {
        const settings = read("../pages/StaticPages.js");
        expect(settings).toContain('to: user ? "/support" : "/contact"');
        expect(settings).toContain('data-testid="contact-support-tickets"');
        expect(read("../components/AIAssistantWidget.js"))
            .toContain('data-testid="ai-support-link"');
    });
});
