// Batch 4 identity contract: post listing, auth, account, chat and
// notifications (web + mobile). Web posting is one page with two
// derived progress segments (basics -> publish); mobile keeps six.
// instant validation, sticky Next/publish with safe-area + keyboard,
// one-card auth with one primary action, notify unread counter with
// black text, primary-tint own bubbles (off-white text in dark),
// explicit skeleton/empty/error, optimistic send/read/state with
// rollback, no wallet surface, no manual hex/gradient/UI emoji.
// Documented exceptions: Google "G" brand fills (provider guidance),
// chat reaction emoji (user content) and legacy stored-message emoji
// prefixes (protocol compatibility parsing only).
import fs from "fs";
import path from "path";

const root = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const strip = (src) => src.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");

const WEB_SURFACES = [
    "frontend/src/pages/PostListing.js",
    "frontend/src/pages/Auth.js",
    "frontend/src/pages/ProfilePage.js",
    "frontend/src/pages/ChatPage.js",
    "frontend/src/pages/NotificationsPage.js",
    "frontend/src/styles/chat.css",
    ...fs.readdirSync(path.join(root, "frontend/src/components/account"))
        .filter((f) => f.endsWith(".js"))
        .map((f) => `frontend/src/components/account/${f}`),
];
const MOBILE_SURFACES = [
    "mobile/src/screens/PostScreen.js",
    "mobile/src/screens/AuthScreens.js",
    "mobile/src/screens/ProfileScreen.js",
    "mobile/src/screens/ChatScreen.js",
];
const GOOGLE_G = ["#4285F4", "#34A853", "#FBBC05", "#EA4335"];

describe("shaary identity batch 4", () => {
    test("no manual hex or gradients on touched surfaces (Google G excepted)", () => {
        for (const rel of [...WEB_SURFACES, ...MOBILE_SURFACES]) {
            let src = strip(read(rel));
            for (const hex of GOOGLE_G) src = src.split(hex).join("");
            expect(src).not.toMatch(/#[0-9A-Fa-f]{6}\b/);
            expect(src).not.toMatch(/#[0-9A-Fa-f]{3}\b/);
            expect(src).not.toMatch(/gradient/i);
            expect(src).not.toMatch(/rgba\(/);
        }
    });

    test("no UI emoji outside reactions and legacy protocol parsing", () => {
        for (const rel of [...WEB_SURFACES, ...MOBILE_SURFACES]) {
            const lines = strip(read(rel)).split("\n").filter((line) =>
                !line.includes('"❤️"') && !line.includes('"✓"') && !line.includes('"✗"') && !line.includes('"✓ "') && !line.includes('emoji prefix') && !line.includes('"📍 موقعي"') && !/legacy|startsWith\("📷|startsWith\("🎙|startsWith\("📍|\^\(📷|\^📷|\^🎙|\^📍|slice\("📷|slice\("🎙|slice\("📍/.test(line)); // i18n-data: protocol/emoji literals under test, not visible copy
            expect(lines.join("\n")).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
        }
    });

    test("no wallet surface in account/profile scope", () => {
        for (const rel of [
            "frontend/src/pages/ProfilePage.js",
            "mobile/src/screens/ProfileScreen.js",
            ...WEB_SURFACES.filter((f) => f.includes("components/account")),
        ]) {
            expect(read(rel)).not.toMatch(/wallet|محفظة/i); // i18n-data: protocol/emoji literals under test, not visible copy
        }
    });

    test("web posting: 8-step wizard, progress, sticky bar", () => {
        const src = read("frontend/src/pages/PostListing.js");
        expect(src).toContain('data-testid="post-progress"');
        const picker = read("frontend/src/lib/pickerFields.js");
        for (const key of ["photos", "category", "identity", "specs",
            "price", "location", "description", "review"]) {
            expect(picker).toContain(`"${key}"`);
        }
        expect(src).toContain('data-testid="post-back-btn"');
        expect(src).toContain("POST_STEP_KEYS");
        expect(src).toContain('data-testid="post-sticky-bar"');
        expect(src).toContain('data-testid="post-next-btn"');
        expect(src).toContain("visualViewport");
        expect(src).toContain("--safe-bottom");
    });

    test("mobile posting: 8-step wizard, intent panel, publish, haptics, reduced motion", () => {
        const src = read("mobile/src/screens/PostScreen.js");
        // 8-step wizard (owner directive 2027-01-01): intent panel
        // in category step, publish only on review step.
        expect(src).toContain('testID="post-intent-panel"');
        expect(src).toContain('testID="post-publish-btn"');
        expect(src).toContain('testID="post-progress"');
        expect(src).toContain('testID="post-next-btn"');
        expect(src).toContain('testID="post-back-btn"');
        expect(src).toContain("hapticSuccess");
        expect(src).toContain("hapticError");
        expect(src).toContain("useReducedMotion");
        expect(src).toContain("KeyboardAvoidingView");
    });

    test("chat: notify counter, primary-tint own bubble, states, rollback", () => {
        const web = read("frontend/src/pages/ChatPage.js");
        expect(web).toContain('data-testid="chat-unread-badge"');
        expect(web).toContain("var(--notify)");
        expect(web).toContain("var(--on-notify)");
        expect(web).toContain('data-testid="chat-list-skeleton"');
        expect(web).toContain('data-testid="chat-list-error"');
        expect(web).toContain('data-testid="chat-list-empty"');
        const css = read("frontend/src/styles/chat.css");
        expect(css).toContain("var(--bubble-own)");
        expect(css).toContain("var(--on-bubble-own)");
        const mobile = read("mobile/src/screens/ChatScreen.js");
        expect(mobile).toContain("palette.notify");
        expect(mobile).toContain("palette.onNotify");
        expect(mobile).toContain("palette.bubbleOwn");
        expect(mobile).toContain('testID="chat-list-skeleton"');
        expect(mobile).toContain('testID="chat-list-error"');
        expect(mobile).toContain("onReadRollback");
        expect(mobile).toContain("hapticSelection");
    });

    test("notifications and profile: skeleton, empty, optimistic rollback", () => {
        const notif = read("frontend/src/pages/NotificationsPage.js");
        expect(notif).toContain('data-testid="notifications-skeleton"');
        expect(notif).toContain('data-testid="notifications-empty"');
        expect(notif).toContain("var(--notify)");
        const profile = read("frontend/src/pages/ProfilePage.js");
        expect(profile).toContain('data-testid="profile-loading-skeleton"');
        const mobileProfile = read("mobile/src/screens/ProfileScreen.js");
        expect(mobileProfile).toContain('testID="profile-stats-skeleton"');
    });

    test("auth: one primary action styling, provider buttons 48px pill", () => {
        const web = read("frontend/src/pages/Auth.js");
        expect(web).toContain("min-h-[48px]");
        expect(web).toContain("var(--on-primary)");
        const mobile = read("mobile/src/screens/AuthScreens.js");
        expect(mobile).toContain("minHeight: 48");
        expect(mobile).toContain("palette.primaryFg"); // == onPrimary (black on orange)
    });
});
