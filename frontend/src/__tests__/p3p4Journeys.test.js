// P3/P4 journey contracts (2026-12-31):
// P3 — web Viewings/MyApplications/Company/Entities/BuyingAgent/
// Trust/Workflow show a real error + retry (never a false empty
// state) and an empty-state CTA; mobile gets the blocked-users
// list (web parity, GET/DELETE /blocks).
// P4 — every bid (web+mobile, dialog + panel) confirms a summary
// first and re-confirms at >=10x the current price; accepting an
// offer (listing offers + seller offers, web+mobile) confirms the
// amount before reserving.
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const readMobile = (rel) => fs.readFileSync(
    path.join(SRC, "..", "..", "mobile", "src", rel), "utf8");

describe("P3 web error/retry/empty-CTA", () => {
    const cases = [
        ["pages/ViewingsPage.js", "viewings-error", "viewings-retry", "viewings-empty-cta"],
        ["pages/MyApplicationsPage.js", "applications-error", "applications-retry", "applications-empty-cta"],
        ["pages/CompanyPage.js", "company-error", "company-retry", "company-jobs-empty-cta"],
        ["pages/EntitiesPage.js", "entities-error", "entities-retry", "entities-empty-cta"],
        ["pages/BuyingAgentPage.js", "buying-agent-error", "buying-agent-retry", "buying-agent-empty-cta"],
        ["pages/TrustPage.js", "trust-error", "trust-retry", "trust-offers-empty-cta"],
        ["pages/WorkflowPage.js", "workflow-error", "workflow-retry", "workflow-empty-cta"],
    ];
    test.each(cases)("%s has error, retry and empty CTA", (file, err, retry, cta) => {
        const src = read(file);
        expect(src).toContain(err); // testid may be conditional (Company)
        expect(src).toContain(`data-testid="${retry}"`);
        expect(src).toContain(`data-testid="${cta}"`);
        expect(src).toContain("إعادة المحاولة");
    });

    test("failed loads no longer masquerade as empty states", () => {
        expect(read("pages/ViewingsPage.js")).toContain("!loadError && items?.length === 0");
        expect(read("pages/MyApplicationsPage.js")).toContain("!loading && !error && rows.length === 0");
        expect(read("pages/WorkflowPage.js")).toContain("!loading && !loadError && rows.length === 0");
        expect(read("pages/CompanyPage.js")).toContain("setLoadFailed(emp.status");
        expect(read("pages/EntitiesPage.js")).toContain('data-testid="entity-retry"');
        expect(read("pages/BuyingAgentPage.js")).toContain("setFailedAction");
        expect(read("pages/TrustPage.js")).toContain("setLoadError(true)");
    });
});

describe("P3 mobile blocked-users parity", () => {
    const settings = readMobile("screens/AccountSettingsScreen.js");
    test("list, unblock, empty, error and retry wired to /blocks", () => {
        expect(settings).toContain('api.get("/blocks")');
        expect(settings).toContain("api.delete(`/blocks/${encodeURIComponent(row.id)}`)");
        for (const id of ["blocked-loading", "blocked-error", "blocked-retry", "blocked-empty"]) {
            expect(settings).toContain(`testID="${id}"`);
        }
        expect(settings).toContain("المستخدمون المحظورون");
        expect(settings).toContain("إلغاء الحظر");
    });
});

describe("P4 bid summary confirmation + tenfold guard", () => {
    const web = [
        read("pages/AuctionsPage.js"),
        read("components/listings/AuctionPanel.js"),
    ];
    const mobile = [
        readMobile("screens/AuctionsScreen.js"),
        readMobile("components/AuctionPanelMobile.js"),
    ];
    test("all four bid surfaces confirm summary, then tenfold", () => {
        for (const src of [...web, ...mobile]) {
            expect(src).toContain("bidSummary({ amount: val");
            expect(src).toContain("summary.tenfold");
            expect(src).toContain("عشرة أضعاف السعر الحالي");
            // Confirmation happens before the bid POST.
            expect(src.indexOf("summary.tenfold"))
                .toBeLessThan(src.indexOf("/bid`, {"));
        }
        for (const src of web) expect(src).toContain("confirmDialog(summaryText)");
        for (const src of mobile) expect(src).toContain("confirmWith(showFeedback");
    });

    test("web and mobile guards share the tenfold contract", () => {
        for (const src of [read("lib/bidGuard.js"), readMobile("bidGuard.js")]) {
            expect(src).toContain("TENFOLD_FACTOR = 10");
            expect(src).toContain("a >= r * TENFOLD_FACTOR");
        }
    });
});

describe("P4 offer-accept confirmation", () => {
    test("web listing offers + seller offers confirm before accept", () => {
        const collection = read("pages/AccountCollectionPage.js");
        expect(collection).toContain('if (action === "accept")');
        expect(collection).toContain("قبول هذا العرض؟");
        expect(collection.indexOf("قبول هذا العرض؟"))
            .toBeLessThan(collection.indexOf("api.patch(`/listing-offers/"));
        const trust = read("pages/TrustPage.js");
        expect(trust).toContain("قبول هذا العرض؟");
        expect(trust.indexOf("قبول هذا العرض؟"))
            .toBeLessThan(trust.indexOf('{ action: "accept" }'));
    });

    test("mobile listing offers + seller offers confirm before accept", () => {
        const offers = readMobile("screens/OffersScreen.js");
        expect(offers).toContain('cleanAction === "accept"');
        expect(offers).toContain("قبول هذا العرض؟");
        expect(offers.indexOf("قبول هذا العرض؟"))
            .toBeLessThan(offers.indexOf("api.patch(`/listing-offers/"));
        const trust = readMobile("screens/TrustSweepScreens.js");
        expect(trust).toContain("قبول هذا العرض؟");
        expect(trust.indexOf("قبول هذا العرض؟"))
            .toBeLessThan(trust.indexOf("/respond`,"));
    });
});
