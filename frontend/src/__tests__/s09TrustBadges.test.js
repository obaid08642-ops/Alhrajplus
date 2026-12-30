// S09 (frontend slice): boolean badge contract, honest written
// meanings, KYC legal lock with no upload, phone proof for the number
// itself with explicit no-channel refusal, local safe-meeting
// checklist, and the my-data/badges/privacy section.
import fs from "fs";
import path from "path";
import {
    normalizeSellerTrust, trustMeaningLines, kycLockState,
    phoneChannelRefusal, safeMeetingChecked, safeMeetingToggle,
    TRUST_TIER_MEANINGS, TRUST_CRITERION_MEANINGS,
    IDENTITY_BLOCKED_MEANING_KEY, KYC_LOCKED_TITLE_KEY,
    KYC_LOCKED_REASON_KEY, PHONE_PROOF_KEY,
    PHONE_TELEGRAM_UNAVAILABLE_KEY, PHONE_NO_CHANNEL_REFUSAL_KEY,
    PHONE_MEANING_KEY, SAFE_MEETING_CHECKLIST_CODES,
} from "../lib/trust";
import translations from "../auto_translations.json";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const readMobile = (rel) => fs.readFileSync(
    path.join(SRC, "..", "..", "mobile", "src", rel), "utf8");

describe("S09 badge boolean contract", () => {
    test("boolean true badge on an earned tier normalizes", () => {
        const t = normalizeSellerTrust({ tier: "trusted", badge: true,
            earned: ["phone_verified", "completed_listings"],
            sold_count: 7, score: 82 });
        expect(t.badge).toBe(true);
        expect(t.sold_count).toBe(7);
    });
    test("string badge never renders (the old card bug)", () => {
        for (const badge of ["true", "trusted", "false", 1]) {
            expect(normalizeSellerTrust(
                { tier: "trusted", badge }).badge).toBe(false);
        }
    });
    test("badge on new/unknown tier fails closed", () => {
        expect(normalizeSellerTrust({ tier: "new", badge: true }).badge)
            .toBe(false);
        expect(normalizeSellerTrust({ tier: "vip", badge: true }).badge)
            .toBe(false);
        expect(normalizeSellerTrust(null)).toBeNull();
        expect(normalizeSellerTrust("trusted")).toBeNull();
    });
    test("web card no longer requires a string badge", () => {
        const card = read("components/listings/ListingCard.js");
        expect(card).not.toContain('typeof r.seller_trust.badge==="string"');
        expect(card).toContain("normalizeSellerTrust(r.seller_trust)");
        expect(card).toContain("TrustMeaning");
    });
});

describe("S09 honest written meanings", () => {
    test("phone confirmed does not prove identity; deals N no guarantee", () => {
        const lines = trustMeaningLines({ tier: "established",
            badge: true,
            earned: ["phone_verified", "completed_listings"],
            sold_count: 12 });
        const byId = Object.fromEntries(lines.map((l) => [l.id, l]));
        expect(byId.phone_verified.key).toContain("لا يثبت هويته الرسمية"); // i18n-allow: S09 assertion/matcher/comment
        expect(byId.completed_listings.n).toBe(12);
        expect(byId.completed_listings.key).toContain("لا ضمان"); // i18n-allow: S09 assertion/matcher/comment
        expect(byId.identity_blocked.key).toContain("محجوب قانونيًا"); // i18n-allow: S09 assertion/matcher/comment
        expect(byId["tier-established"].key).toContain("ليس ضمانًا"); // i18n-allow: S09 assertion/matcher/comment
    });
    test("identity earned replaces the blocked line", () => {
        const lines = trustMeaningLines({ tier: "trusted", badge: true,
            earned: ["phone_verified", "identity_verified"] });
        expect(lines.some((l) => l.id === "identity_verified")).toBe(true);
        expect(lines.some((l) => l.id === "identity_blocked")).toBe(false);
    });
    test("meaning renders beside badge on card/detail/storefront/mobile", () => {
        expect(read("pages/ListingDetail.js")).toContain("TrustMeaning");
        expect(read("pages/SellerStorefrontPage.js"))
            .toContain("TrustMeaning");
        expect(readMobile("components/ListingCard.js"))
            .toContain("TrustMeaningMobile");
        expect(readMobile("screens/ListingDetailScreen.js"))
            .toContain("TrustMeaningMobile");
        expect(readMobile("screens/ListingDetailScreen.js"))
            .toContain("seller_trust?.badge === true");
    });
});

describe("S09 KYC legal lock", () => {
    test("locked state forbids upload; enabled allows it", () => {
        expect(kycLockState({ enabled: false, status: "none" }))
            .toEqual({ known: true, locked: true, canUpload: false });
        expect(kycLockState({ enabled: "true", status: "none" }).locked)
            .toBe(true);
        expect(kycLockState({ enabled: true, status: "none",
            badge_active: false }).canUpload).toBe(true);
        expect(kycLockState({ enabled: true, status: "pending",
            badge_active: false }).canUpload).toBe(false);
        expect(kycLockState(null).canUpload).toBe(false);
    });
    test("panels show the legal closure and guard upload (web+mobile)", () => {
        const web = read("components/account/KycPanel.js");
        expect(web).toContain("kyc-locked");
        expect(web).toContain("KYC_LOCKED_REASON_KEY");
        expect(web).not.toContain("flag off: feature is invisible");
        const mobile = readMobile("components/KycPanelMobile.js");
        expect(mobile).toContain("kyc-locked");
        expect(mobile).toContain("KYC_LOCKED_REASON_KEY");
        expect(mobile).toContain("!kycLockState(status).canUpload");
    });
});

describe("S09 phone proof for the number itself", () => {
    test("no-channel refusal detection", () => {
        expect(phoneChannelRefusal({ response: { status: 503 } }))
            .toBe(true);
        expect(phoneChannelRefusal({ status: 503 })).toBe(true);
        expect(phoneChannelRefusal({ response: { status: 400 } }))
            .toBe(false);
        expect(phoneChannelRefusal(null)).toBe(false);
    });
    test("screens state telegram-or-code proof and explicit refusal", () => {
        const web = read("pages/ProfilePage.js");
        expect(web).toContain("PHONE_PROOF_KEY");
        expect(web).toContain("PHONE_NO_CHANNEL_REFUSAL_KEY");
        const mobile = readMobile("screens/PhoneVerificationScreen.js");
        expect(mobile).toContain("phone-proof-note");
        expect(mobile).toContain("PHONE_TELEGRAM_UNAVAILABLE_KEY");
        expect(mobile).toContain("PHONE_NO_CHANNEL_REFUSAL_KEY");
    });
});

describe("S09 safe-meeting checklist (local only)", () => {
    test("checked state parses, filters unknown codes, toggles", () => {
        expect(safeMeetingChecked('["meet_public_place","nope"]'))
            .toEqual(["meet_public_place"]);
        expect(safeMeetingChecked("not json")).toEqual([]);
        expect(safeMeetingChecked({ checked: ["bring_companion"] }))
            .toEqual(["bring_companion"]);
        expect(safeMeetingToggle([], "meet_public_place"))
            .toEqual(["meet_public_place"]);
        expect(safeMeetingToggle(["meet_public_place"], "meet_public_place"))
            .toEqual([]);
        expect(safeMeetingToggle([], "constructor")).toEqual([]);
        expect(SAFE_MEETING_CHECKLIST_CODES).toHaveLength(8);
    });
    test("checklist is interactive, local, shareable (web+mobile)", () => {
        const web = read("components/listings/TrustBits.js");
        expect(web).toContain("safe-meeting-checklist");
        expect(web).toContain("localStorage.setItem(storageKey");
        expect(web).toContain("navigator.share");
        expect(read("pages/ViewingsPage.js"))
            .toContain("SafeMeetingChecklist");
        const mobile = readMobile("components/TrustBitsMobile.js");
        expect(mobile).toContain("safe-meeting-checklist");
        expect(mobile).toContain("AsyncStorage");
        expect(mobile).toContain("Share.share");
        expect(readMobile("screens/TrustScreens.js"))
            .toContain("SafeMeetingChecklistMobile");
    });
});

describe("S09 my data, badges & privacy section", () => {
    test("section exists on web profile and mobile profile", () => {
        expect(read("pages/ProfilePage.js")).toContain("MyTrustDataPanel");
        const web = read("components/account/MyTrustDataPanel.js");
        expect(web).toContain("my-trust-data-panel");
        expect(web).toContain("my-data-phone");
        expect(web).toContain("my-data-identity");
        expect(web).toContain("my-data-privacy");
        expect(readMobile("screens/ProfileScreen.js"))
            .toContain("MyTrustDataPanelMobile");
        expect(readMobile("components/MyTrustDataPanelMobile.js"))
            .toContain("my-trust-data-panel");
    });
});

describe("S09 translations", () => {
    test("every new key carries x5 translations", () => {
        const keys = [
            ...Object.values(TRUST_TIER_MEANINGS),
            ...Object.values(TRUST_CRITERION_MEANINGS),
            IDENTITY_BLOCKED_MEANING_KEY, KYC_LOCKED_TITLE_KEY,
            KYC_LOCKED_REASON_KEY, PHONE_PROOF_KEY,
            PHONE_TELEGRAM_UNAVAILABLE_KEY, PHONE_NO_CHANNEL_REFUSAL_KEY,
            PHONE_MEANING_KEY,
            "بياناتي وشاراتي وخصوصيتي", "قائمة اللقاء الآمن", // i18n-allow: S09 assertion/matcher/comment
            "مشاركة تفاصيل اللقاء", "غير مؤكد بعد", // i18n-allow: S09 assertion/matcher/comment
        ];
        for (const key of keys) {
            expect(translations[key]).toBeDefined();
            for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
                expect(translations[key][lang]).toBeTruthy();
            }
        }
    });
});
