// Post-747 continuity audit (2027-01-01): splash plugin, logo
// materialisation on every entrypoint, WS ticket migration, search
// log helper naming. Static pins only (no browser/device claim).
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "..");
const ROOT = path.join(SRC, "..", "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const readRoot = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("post-747 continuity", () => {
    test("chat socket mints a scoped ticket, token is fallback only", () => {
        const sock = read("lib/useChatSocket.js");
        expect(sock).toContain('api.post("/ws/ticket"');
        expect(sock).toContain("scope: \"chat\"");
        expect(sock).toContain("&ticket=${encodeURIComponent(ticket)}");
        // Ticket preferred: legacy token only when no ticket.
        expect(sock).toContain("const token = ticket ? null");
        const mobile = readRoot("mobile/src/useChatSocket.js");
        expect(mobile).toContain('api.post("/ws/ticket"');
        expect(mobile).toContain("&ticket=${encodeURIComponent(ticket)}");
    });

    test("mobile splash is the SDK54 plugin with a dark variant", () => {
        const app = JSON.parse(readRoot("mobile/app.json"));
        expect(app.expo.splash).toBeUndefined();
        const plugin = app.expo.plugins.find(
            (pl) => Array.isArray(pl) && pl[0] === "expo-splash-screen");
        expect(plugin).toBeTruthy();
        expect(plugin[1].dark.backgroundColor).toBe("#0F0F10");
        const appJs = readRoot("mobile/App.js");
        expect(appJs).toContain('require("expo-splash-screen")');
        expect(appJs).toContain("preventAutoHideAsync");
        expect(appJs).toContain("hideNativeSplash");
        // Hard cap so a hung storage read never traps the splash.
        expect(appJs).toContain("setTimeout(hideNativeSplash, 3000)");
    });

    test("search log copies stay identical and use apiPost", () => {
        const web = read("lib/searchLog.js");
        const mobile = readRoot("mobile/src/searchLog.js");
        expect(web).toBe(mobile);
        expect(web).toContain('apiPost("/users/me/search-event"');
    });

    test("badge poller cores stay identical web/mobile", () => {
        const web = read("lib/badgeSummary.js");
        const mobile = readRoot("mobile/src/badgeSummary.js");
        const core = (s) => s.slice(s.indexOf("const ID_RE"));
        expect(core(web)).toBe(core(mobile));
        expect(web).toContain("Focus/visibility spam");
    });
});
