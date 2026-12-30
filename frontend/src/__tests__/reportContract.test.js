import fs from "fs";
import path from "path";
import {
    REPORT_REASONS, normalizeReportReason, reportReasonLabelKey,
    reportStatusLabelKey, reportOutcomeLabelKey, isReportTerminalStatus,
    parseChatBlockedError, chatAppealPayload, blockedByMeOf, blockedMeOf,
    cleanReportContext, reportContextPreview,
} from "../lib/reportReasons";

// S08-C client contract: canonical report reasons, flat chat-block
// error parsing, block status, and no legacy reason literals left in
// web/mobile report entry points.
describe("canonical report reasons", () => {
    test("exact server enum", () => {
        expect(REPORT_REASONS).toEqual([
            "spam", "scam", "prohibited_item", "wrong_category",
            "offensive", "duplicate", "other",
        ]);
    });
    test("legacy aliases normalize, unknown falls back", () => {
        expect(normalizeReportReason("fraud")).toBe("scam");
        expect(normalizeReportReason("inappropriate_content")).toBe("offensive");
        expect(normalizeReportReason("prohibited")).toBe("prohibited_item");
        expect(normalizeReportReason("nonsense")).toBe("other");
        expect(reportReasonLabelKey("scam")).toBeTruthy();
        expect(reportReasonLabelKey("scam")).not.toBe("scam");
    });
});

describe("report status/outcome labels are readable, never raw codes", () => {
    test.each([
        ["open", "تم الاستلام"], ["reviewing", "قيد المراجعة"], // i18n-data: test fixture, label key translated at render via tr()
        ["actioned", "تم اتخاذ إجراء"], ["dismissed", "لا مخالفة"], // i18n-data: test fixture, label key translated at render via tr()
        ["received", "تم الاستلام"], ["under_review", "قيد المراجعة"], // i18n-data: test fixture, label key translated at render via tr()
        ["action_taken", "تم اتخاذ إجراء"], ["no_violation", "لا مخالفة"], // i18n-data: test fixture, label key translated at render via tr()
    ])("%s -> %s", (status, label) => {
        expect(reportStatusLabelKey(status)).toBe(label);
    });
    test("outcome from terminal status and outcome_code", () => {
        expect(reportOutcomeLabelKey({ status: "actioned" })).toBe("تم اتخاذ إجراء"); // i18n-data: test fixture, label key translated at render via tr()
        expect(reportOutcomeLabelKey({ status: "dismissed" })).toBe("لا مخالفة"); // i18n-data: test fixture, label key translated at render via tr()
        expect(reportOutcomeLabelKey(
            { status: "actioned", outcome_code: "listing_removed" }))
            .toBe("أُزيل الإعلان"); // i18n-data: test fixture, label key translated at render via tr()
        expect(reportOutcomeLabelKey({ status: "open" })).toBeNull();
        expect(isReportTerminalStatus("actioned")).toBe(true);
        expect(isReportTerminalStatus("reviewing")).toBe(false);
    });
});

describe("chat blocked error parsing", () => {
    test("flat production body", () => {
        const err = { response: { data: {
            detail: "chat_message_blocked", code: "chat_message_blocked",
            blocked_codes: ["external_link", "bogus"],
            reason_ar: "سبب", block_event_id: "evt1", // i18n-data: test fixture, label key translated at render via tr()
        } } };
        const parsed = parseChatBlockedError(err);
        expect(parsed.blocked_codes).toEqual(["external_link"]);
        expect(parsed.reason_ar).toBe("سبب"); // i18n-data: test fixture, label key translated at render via tr()
        expect(parsed.block_event_id).toBe("evt1");
    });
    test("nested legacy body", () => {
        const err = { response: { data: { detail: {
            code: "chat_message_blocked", blocked_codes: ["otp_code"],
        } } } };
        expect(parseChatBlockedError(err).blocked_codes).toEqual(["otp_code"]);
    });
    test("other errors are not blocks", () => {
        expect(parseChatBlockedError(
            { response: { data: { detail: "nope", code: "nope" } } })).toBeNull();
        expect(parseChatBlockedError(null)).toBeNull();
    });
    test("appeal payload carries event + text", () => {
        const payload = chatAppealPayload(
            { block_event_id: "evt1" }, "draft text", "u2");
        expect(payload.block_event_id).toBe("evt1");
        expect(payload.text).toBe("draft text");
        expect(payload.note).toBe("draft text");
        expect(payload.receiver_id).toBe("u2");
    });
});

describe("block status", () => {
    test("canonical fields", () => {
        expect(blockedByMeOf({ blocked_by_me: true, blocked_me: false })).toBe(true);
        expect(blockedByMeOf({ blocked_by_me: false, blocked_me: true })).toBe(false);
        expect(blockedMeOf({ blocked_by_me: false, blocked_me: true })).toBe(true);
        expect(blockedByMeOf({ blocked: true })).toBe(true);
        expect(blockedByMeOf(null)).toBe(false);
    });
});

describe("no legacy report reasons in entry points", () => {
    const root = path.join(__dirname, "..", "..", "..");
    const files = [
        "frontend/src/components/ChatSafetyBanner.js",
        "frontend/src/pages/ListingDetail.js",
        "frontend/src/pages/ChatPage.js",
        "frontend/src/components/listings/PublicReplies.js",
        "mobile/src/components/ChatSafetyBannerMobile.js",
        "mobile/src/screens/ListingDetailScreen.js",
        "mobile/src/screens/ChatScreen.js",
        "mobile/src/screens/SellerProfile.js",
        "mobile/src/components/PublicRepliesMobile.js",
        "mobile/src/components/AuctionPanelMobile.js",
    ];
    test.each(files)("%s", (rel) => {
        const text = fs.readFileSync(path.join(root, rel), "utf8");
        expect(text).not.toContain("inappropriate_content");
        expect(text).not.toContain("scam_safety_warning:");
        expect(text).not.toMatch(/reason:\s*"(fraud|inappropriate|prohibited)"/);
        expect(text).not.toMatch(/submitReport\("(fraud|inappropriate)"\)/);
    });
    test("guardian report creates a real report, no fake re-check", () => {
        for (const rel of ["frontend/src/pages/ChatPage.js",
            "mobile/src/screens/ChatScreen.js",
            "frontend/src/components/Novel3Bits.js",
            "mobile/src/components/Novel3Bits.js"]) {
            const text = fs.readFileSync(path.join(root, rel), "utf8");
            expect(text).not.toMatch(/guardian\/check", \{ text: [^}]*action: "report"/);
            expect(text).toContain('target_type: "user"');
        }
    });
    test("admin panels send canonical transitions/decisions", () => {
        const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
        const reports = read("frontend/src/components/admin/ReportsPanel.js");
        expect(reports).toContain('["reviewing", "actioned", "dismissed"]');
        expect(reports).not.toContain('"under_review", "action_taken"');
        const appeals = read("frontend/src/components/admin/AppealsPanel.js");
        expect(appeals).toContain("/admin/chat-appeals");
        expect(appeals).toContain('decide("reject")');
        expect(appeals).not.toContain('decide("deny")');
        const users = read("frontend/src/components/admin/UsersPanel.js");
        expect(users).toContain("{ reason: banReason }");
        const reject = read("frontend/src/components/admin/RejectListingForm.js");
        expect(reject).toContain("reason: `${tr(safeLabel(reasonCode))}");
    });
});

describe("U-017 report context snapshot (client renders, never supplies)", () => {
    test("preview picks evidence text, whitelist caps fields", () => {
        expect(reportContextPreview({
            kind: "message", text: "حول عربون", author_name: "x",
            evil: "y",
        })).toBe("حول عربون"); // i18n-data: test fixture
        expect(reportContextPreview({
            kind: "listing", title: "النترا", listing_title: "النترا",
        })).toBe("النترا"); // i18n-data: test fixture
        expect(reportContextPreview(null)).toBeNull();
        expect(reportContextPreview({ evil: "y" })).toBeNull();
        expect(cleanReportContext({ text: "a".repeat(5000) }).text)
            .toHaveLength(1000);
    });
    test("confirm dialog: snapshot preview + cancel sends nothing", () => {
        const root = path.join(__dirname, "..", "..", "..");
        const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
        for (const rel of ["frontend/src/components/ReportDialog.js",
            "mobile/src/components/ReportDialogMobile.js"]) {
            const text = read(rel);
            expect(text).toContain("report-context-snapshot");
            expect(text).toContain("report-cancel-btn");
            // Cancel path is onClose only — no request in the dialog.
            expect(text).not.toContain("api.post");
        }
        // Former one-tap surfaces now open the confirm dialog; the
        // only report POST lives inside the dialog submit handler.
        for (const rel of ["frontend/src/components/ChatSafetyBanner.js",
            "mobile/src/components/ChatSafetyBannerMobile.js",
            "frontend/src/pages/ReelsPage.js",
            "mobile/src/screens/ReelsScreen.js"]) {
            const text = read(rel);
            expect(text).toMatch(/ReportDialog(Mobile)?/);
            expect(text).toContain("contextPreview");
        }
        const safety = read("frontend/src/components/ChatSafetyBanner.js");
        expect(safety).not.toContain("onClick={report}");
        // Snapshot shown to reporter + reviewer.
        expect(read("frontend/src/pages/MyReportsPage.js"))
            .toContain("my-report-context-");
        expect(read("mobile/src/screens/SellerOpsScreens.js"))
            .toContain("my-report-context-");
        expect(read("frontend/src/components/admin/ReportsPanel.js"))
            .toContain("admin-report-context-");
    });
});
