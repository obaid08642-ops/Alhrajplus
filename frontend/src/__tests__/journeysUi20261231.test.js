// Journey/UI wiring gaps (post-#726 base): in-store search +
// facets, unlink re-auth screen, deal-confirm resume after
// sign-in, mobile register OTP auto-submit, mobile AI human
// escalation, compact mobile register country picker.
import fs from "fs";
import path from "path";
import {
    guestGate, createPendingAction, resolvePendingAction,
    buildReturnTo, GUEST_GATED_ACTIONS,
} from "../lib/guestGate";

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");
const readRoot = (rel) => fs.readFileSync(
    path.join(__dirname, "../../..", rel), "utf8");

describe("journeys UI gaps", () => {
    test("deal_confirm is a gated action that resumes", () => {
        expect(GUEST_GATED_ACTIONS).toContain("deal_confirm");
        const gate = guestGate("deal_confirm", null, { listingId: "L1" });
        expect(gate.requiresAuth).toBe(true);
        expect(gate.returnTo).toBe("/listing/L1?resume=deal_confirm");
        expect(buildReturnTo("deal_confirmation", { listingId: "L1" }))
            .toBe("/listing/L1?resume=deal_confirm");
        const pending = createPendingAction("deal_confirm",
            { listingId: "L1" });
        const resolved = resolvePendingAction(pending, { id: "u1" });
        expect(resolved.action).toBe("deal_confirm");
        expect(resolved.returnTo).toBe("/listing/L1?resume=deal_confirm");
    });

    test("web + mobile listing detail wire deal-confirm resume", () => {
        const web = read("../pages/ListingDetail.js");
        expect(web).toContain('goLoginForAction("deal_confirm")');
        expect(web).toContain('data-testid="deal-confirm-btn"');
        expect(web).toContain("deal_confirm: () =>");
        const mobile = readRoot("mobile/src/screens/ListingDetailScreen.js");
        expect(mobile).toContain('gateGuest("deal_confirm")');
        expect(mobile).toContain('resumeIntent === "deal_confirm"');
        const bits = readRoot("mobile/src/components/AdjacentBitsMobile.js");
        expect(bits).toContain("Resume-after-login reopens this exact modal (deal_confirm)");
        const gate = readRoot("mobile/src/guestGate.js");
        expect(gate).toContain('"deal_confirm"');
        expect(gate).toContain('case "deal_confirm":');
    });

    test("in-store search + facets wired web and mobile", () => {
        const web = read("../pages/SellerStorefrontPage.js");
        expect(web).toContain('data-testid="seller-store-search-input"');
        expect(web).toContain('data-testid="seller-store-facets"');
        expect(web).toContain("params.q = q");
        expect(web).toContain("params.category_id = categoryId");
        expect(web).toContain("cleanFacets(data?.facets)");
        expect(web).toContain('data-testid="seller-store-empty"');
        const mobile = readRoot("mobile/src/screens/SellerProfile.js");
        expect(mobile).toContain('testID="seller-store-search-input"');
        expect(mobile).toContain('testID="seller-store-facets"');
        expect(mobile).toContain("params.q=q");
        expect(mobile).toContain("params.category_id=categoryId");
        expect(mobile).toContain('testID="seller-store-empty"');
    });

    test("unlink re-auth form web and mobile over server contract", () => {
        const web = read("../components/account/AccountSettingsPanels.js");
        expect(web).toContain('data-testid="unlink-reauth-panel"');
        expect(web).toContain('"reauth_required"');
        expect(web).toContain("body.current_password = reauthPw");
        expect(web).toContain("body.code = reauthCode.trim()");
        expect(web).toContain("body.mfa_code = reauthMfa.trim()");
        expect(web).toContain('purpose: "verify_contact"');
        const mobile = readRoot("mobile/src/screens/AccountSettingsScreen.js");
        expect(mobile).toContain('testID="unlink-reauth-panel"');
        expect(mobile).toContain('"reauth_required"');
        expect(mobile).toContain("body.current_password = reauthPw");
        expect(mobile).toContain("body.mfa_code = reauthMfa.trim()");
    });

    test("mobile register OTP auto-submits; country picker compact", () => {
        const auth = readRoot("mobile/src/screens/AuthScreens.js");
        expect(auth).toContain("registerOtpAutoRef");
        expect(auth).toContain('testID="register-country-summary"');
        expect(auth).toContain('testID="register-country-change"');
        expect(auth).toContain("setCountryOpen(false)");
    });

    test("mobile AI escalates to a prefilled human ticket", () => {
        const ai = readRoot("mobile/src/screens/AIAssistantScreen.js");
        expect(ai).toContain('testID="ai-support-link"');
        expect(ai).toContain("prefillMessage:transcript");
        const flow = readRoot("mobile/src/screens/WorkflowScreens.js");
        expect(flow).toContain("prefillMessage");
        expect(flow).toContain('route={safeGet(p, "route")}');
    });

    test("new store-search strings translated in all catalogs", () => {
        for (const lang of ["en", "fr", "bn", "hi", "ur"]) {
            const web = JSON.parse(read(`../i18n/auto_${lang}.json`));
            expect(web["ابحث في إعلانات هذا البائع"]).toBeTruthy();
            expect(web["مسح البحث"]).toBeTruthy();
            const mobile = readRoot(`mobile/src/i18n/${lang}.js`);
            expect(mobile).toContain('"ابحث في إعلانات هذا البائع"');
            expect(mobile).toContain('"مسح البحث"');
        }
    });
});
