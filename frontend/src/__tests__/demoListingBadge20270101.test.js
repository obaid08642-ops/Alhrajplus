// Sample-listing badge (2027-01-01, web): is_demo=1 listings are
// labeled «عيّنة للعرض — ليست للبيع» on the card and the detail
// page. Owner amendment: messaging a sample is allowed; phone,
// price offers and bidding are disabled behind an explicit notice
// with a post-your-listing CTA. Real listings unchanged.
import React from "react";
import { renderToString } from "react-dom/server";
import fs from "fs";
import path from "path";
import {
    DemoListingBadge, DemoListingNotice, isDemoListing,
} from "../components/listings/DemoListingBadge";
import canon from "../auto_translations.json";
import en from "../i18n/auto_en.json";
import ur from "../i18n/auto_ur.json";
import hi from "../i18n/auto_hi.json";
import bn from "../i18n/auto_bn.json";
import fr from "../i18n/auto_fr.json";

// Jest's resolver cannot load react-router-dom's "react-router/dom"
// export; the notice only needs Link's href contract.
jest.mock("react-router-dom", () => {
    const ReactLocal = require("react");
    return {
        Link: ({ to, children, ...rest }) =>
            ReactLocal.createElement("a", { href: to, ...rest }, children),
    };
});

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const BADGE = "عيّنة للعرض — ليست للبيع";
const NOTICE = "هذا إعلان عيّنة لعرض شكل المنصة فقط وليس للبيع. يمكنك إرسال رسالة، لكن الهاتف وعروض الأسعار والمزايدة غير متاحة عليه.";

describe("isDemoListing strictness", () => {
    test("only 1/true mark a sample", () => {
        expect(isDemoListing({ is_demo: 1 })).toBe(true);
        expect(isDemoListing({ is_demo: true })).toBe(true);
        for (const v of [0, false, "1", "true", 2, null, undefined]) {
            expect(isDemoListing({ is_demo: v })).toBe(false);
        }
        expect(isDemoListing(null)).toBe(false);
        expect(isDemoListing("x")).toBe(false);
        expect(isDemoListing({})).toBe(false);
    });
});

describe("badge + notice render", () => {
    test("badge shows the exact label only for samples", () => {
        const html = renderToString(<DemoListingBadge listing={{ is_demo: 1 }} />);
        expect(html).toContain('data-testid="demo-listing-badge"');
        // tr() follows the ambient language (en under Jest, ar default)
        expect(html.includes(BADGE) || html.includes(en[BADGE])).toBe(true);
        expect(renderToString(<DemoListingBadge listing={{ is_demo: 0 }} />)).toBe("");
        expect(renderToString(<DemoListingBadge listing={{}} />)).toBe("");
    });

    test("notice states chat allowed, phone/offer/bid off, links to /post", () => {
        const html = renderToString(
            <DemoListingNotice listing={{ is_demo: 1 }} />);
        expect(html).toContain('data-testid="demo-listing-notice"');
        expect(html.includes(BADGE) || html.includes(en[BADGE])).toBe(true);
        expect(html.includes(NOTICE) || html.includes(en[NOTICE])).toBe(true);
        expect(html).toContain('data-testid="demo-post-listing-btn"');
        expect(html).toContain('href="/post"');
        expect(html.includes("انشر إعلانك مجاناً") || html.includes(en["انشر إعلانك مجاناً"])).toBe(true);
        expect(renderToString(
            <DemoListingNotice listing={{ is_demo: 0 }} />)).toBe("");
    });
});

describe("card wiring", () => {
    const card = read("components/listings/ListingCard.js");
    test("card normalizes is_demo and badges samples first", () => {
        expect(card).toContain("is_demo:(r.is_demo===1||r.is_demo===true)?1:0");
        expect(card).toContain("<DemoListingBadge listing={listing}");
        // demo outranks sold/paused/deal status badge (one badge max)
        expect(card).toMatch(/const badge = isDemo\s*\?\s*null/);
        // no trust/featured/price-alert signals on a sample
        expect(card).toContain("!isDemo && listing.seller_trust?.badge === true");
        expect(card).toContain("showPriceAlert && !isDemo");
        expect(card).toContain("!isDemo && featuredState(listing).featured");
    });
});

describe("detail wiring: phone/offer/bid disabled, chat allowed", () => {
    const detail = read("pages/ListingDetail.js");
    test("is_demo normalized and derived once", () => {
        expect(detail).toContain(
            "out.is_demo = (raw.is_demo === 1 || raw.is_demo === true) ? 1 : 0");
        expect(detail).toContain("const isDemo = isDemoListing(listing);");
    });
    test("offer/phone handlers refuse on samples (defense in depth)", () => {
        expect(detail).toContain("if (isDemo) { setShowOffer(false); return; }");
        expect(detail).toMatch(/const revealPhone = async \(\) => \{\s*if \(isDemo\) return "";/);
        expect(detail).toContain("const hasPhone = !isDemo && !isOwner");
    });
    test("chat stays available on samples (owner amendment)", () => {
        expect(detail).not.toMatch(/const startChat = \(\) => \{\s*if \(isDemo\) return;/);
        expect(detail).toContain('resume === "contact" && listing.user_id');
        expect(detail).not.toContain('resume === "contact" && !isDemoListing(listing)');
        // chat button rendered inside the demo seller block too
        const demoBlock = detail.slice(detail.indexOf("{isDemo ? ("),
            detail.indexOf(") : (", detail.indexOf("{isDemo ? (")));
        expect(demoBlock).toContain("chat-with-seller-btn");
        expect(demoBlock).toContain("onClick={startChat}");
        expect(demoBlock).not.toContain("call-link");
        expect(demoBlock).not.toContain("make-offer-btn");
        expect(demoBlock).not.toContain("whatsapp-link");
    });
    test("seller contact stack replaced by the explicit notice", () => {
        expect(detail).toContain(
            "<DemoListingNotice listing={listing} testId={`demo-listing-notice-${variant}`} />");
        expect(detail).toContain("<DemoListingNotice listing={listing} />");
        expect(detail).toContain("<DemoListingBadge listing={listing} />");
    });
    test("auction/offer/apply/viewing never render for samples", () => {
        expect(detail).toContain("{isAuction && !isDemo && (");
        expect(detail).toContain('testId="demo-listing-notice-auction"');
        expect(detail).toContain("{showOffer && !isDemo && (");
        expect(detail).toContain("{showApply && !isDemo &&");
        expect(detail).toContain("{showViewing && !isDemo && (");
    });
    test("sticky bar: samples get chat + posting, no call/bid", () => {
        expect(detail).toContain('data-testid="demo-sticky-post-btn"');
        expect(detail).toMatch(/isDemo && !keyboardOpen \? \(/);
    });
});

describe("translations: badge + notice in all 6 languages", () => {
    const chunks = { en, ur, hi, bn, fr };
    test.each([BADGE, NOTICE])("%s translated everywhere", (key) => {
        expect(canon[key]).toBeTruthy();
        for (const [lang, chunk] of Object.entries(chunks)) {
            expect(chunk[key]).toBeTruthy();
            expect(chunk[key]).not.toBe(key);
            expect(canon[key][lang]).toBe(chunk[key]);
        }
    });
    test("post CTA key already translated", () => {
        expect(canon["انشر إعلانك مجاناً"].en).toBeTruthy();
    });
});
