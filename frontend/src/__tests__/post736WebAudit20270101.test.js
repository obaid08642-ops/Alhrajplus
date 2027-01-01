// Post-736 web audit (2027-01-01): defects found by walking every
// web surface after PR #736, pinned so they cannot regress.
// 1. Notification dropdown was dead code (setOpen(true) nowhere);
//    the bell bounced straight to /notifications.
// 2. SiteBanner warning level painted text in its own background
//    color (invisible announcement).
// 3. Coins balance card: warning-brown text on primary orange
//    measured 1.75:1 (light) / 1.44:1 (dark).
// 4. start-1/2 + -translate-x-1/2 without rtl:translate-x-1/2
//    mis-centers by a full element width in RTL.
// 5. Country-prefixed routes (/eg/profile, /eg/settings, /eg/post)
//    lost bottom-nav pill, back suppression, compare-bar hiding
//    and the AI restore button (raw pathname matching).
// 6. Bottom-nav shortcut sheet carried a div onClick (eslint
//    jsx-a11y errors + frontendHardening gate red at 736 head).
// 7. Liquid-glass sheen used a linear-gradient, breaking the
//    no-gradients identity gates (batch 1/2 red at 736 head).
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("post-736 web audit", () => {
    test("notification bell opens its dropdown, full page in footer", () => {
        const bell = read("components/NotificationBell.js");
        expect(bell).toContain("setOpen((v) => !v)");
        expect(bell).toContain('aria-expanded={open}');
        expect(bell).toContain('data-testid="notif-view-all"');
        expect(bell).not.toContain('nav("/notifications")');
        // Anchored to inline-end, no RTL-broken centering translate.
        expect(bell).toContain("absolute top-12 end-0");
        expect(bell).not.toContain("start-1/2 -translate-x-1/2");
    });

    test("site banner warning text is readable (on-warning)", () => {
        const banner = read("components/SiteBanner.js");
        expect(banner).toContain("bg-[var(--warning)] text-[var(--on-warning)]");
        expect(banner).not.toContain("bg-[var(--warning)] text-[var(--warning)]");
    });

    test("coins balance card text sits on primary with primary-fg", () => {
        const coins = read("pages/CoinsPage.js");
        const card = coins.slice(coins.indexOf("coins-balance-card"),
            coins.indexOf("referral-card"));
        expect(card).not.toContain("text-[var(--warning)]");
        expect(card).toContain("text-[var(--primary-fg)]");
    });

    test("no start-1/2 centering without the RTL translate flip", () => {
        const offenders = [];
        const walk = (dir) => {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                if (e.name === "__tests__" || e.name === "node_modules") continue;
                const full = path.join(dir, e.name);
                if (e.isDirectory()) walk(full);
                else if (/\.jsx?$/.test(e.name) && !e.name.includes(".test.")) {
                    const text = fs.readFileSync(full, "utf8");
                    for (const line of text.split("\n")) {
                        if (line.includes("start-1/2")
                            && line.includes("-translate-x-1/2")
                            && !line.includes("rtl:translate-x-1/2")) {
                            offenders.push(path.relative(SRC, full));
                        }
                    }
                }
            }
        };
        walk(SRC);
        expect(offenders).toEqual([]);
    });

    test("chrome matches bare paths so country routes keep behavior", () => {
        for (const rel of [
            "components/layout/BottomNav.js",
            "components/layout/BackBar.js",
            "components/CompareBar.js",
            "components/AIAssistantWidget.js",
        ]) {
            expect(read(rel)).toContain("barePathOf");
        }
        // /account is not a route; the restore button keyed on it.
        expect(read("components/AIAssistantWidget.js"))
            .not.toContain('startsWith("/account")');
    });

    test("bottom-nav sheet closes on backdrop self-click only", () => {
        const nav = read("components/layout/BottomNav.js");
        expect(nav).toContain("e.target === e.currentTarget");
        expect(nav).not.toContain("onClick={(e) => e.stopPropagation()}");
    });

    test("bottom bar sheen carries no gradient fill", () => {
        const css = read("index.css");
        expect(css).not.toContain("linear-gradient");
    });

    test("no hardcoded English aria-labels on icon buttons", () => {
        for (const rel of [
            "components/AIAssistantWidget.js",
            "components/SiteBanner.js",
            "components/ui/feedback.js",
        ]) {
            expect(read(rel)).not.toMatch(/aria-label="[A-Za-z]/);
        }
    });
});
