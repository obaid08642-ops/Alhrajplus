/**
 * Owner report 2026-12-31: Messages showed error + "جاري إعادة
 * الاتصال" forever, and screens had neither bottom navigation nor a
 * back button. Root causes pinned here:
 *  1. Inbox connection badge rendered with no thread open, while the
 *     socket is per-conversation and intentionally unconnected.
 *  2. Social-login cookies were host-only on api.shaary.net and the
 *     fragment refresh token was discarded (server domain fix is in
 *     workers auth-cookies tests; client exchange pinned here).
 *  3. No navigate(-1) anywhere on web — BackBar is now universal.
 */
import fs from "fs";
import path from "path";
import { websocketOriginFromApiBase } from "@/lib/useChatSocket";

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

test("ws origin: production site connects straight to api host", () => {
    expect(websocketOriginFromApiBase("/api", "https://www.shaary.net"))
        .toBe("wss://api.shaary.net");
    expect(websocketOriginFromApiBase("/api", "https://shaary.net"))
        .toBe("wss://api.shaary.net");
    expect(websocketOriginFromApiBase("/api", "http://localhost:3000"))
        .toBe("ws://localhost:3000");
    expect(websocketOriginFromApiBase("https://api.example.com/api", "https://www.shaary.net"))
        .toBe("wss://api.example.com");
});

test("inbox badge only renders with an open thread", () => {
    const chat = read("pages/ChatPage.js");
    expect(chat).toContain("{activeConvoId ? (");
    expect(chat).toContain('data-testid="chat-connection-badge"');
});

test("oauth callback exchanges refresh token on this origin", () => {
    const cb = read("components/AuthCallback.js");
    expect(cb).toContain('api.post("/auth/refresh", { refresh_token: rt })');
});

test("session store is not self-recursive", () => {
    const auth = read("contexts/AuthContext.js");
    expect(auth).toContain("return window.sessionStorage");
    expect(auth).not.toContain("return sessionStore()");
});

test("every web route has Layout, BackBar, or a redirect", () => {
    const app = read("App.js");
    const routes = app.match(/<Route [^>]*element=\{[^}]*\}/g) || [];
    expect(routes.length).toBeGreaterThan(50);
    const bare = routes.filter((r) =>
        !r.includes("<Layout") && !r.includes("<BackBar")
        && !r.includes("<Navigate"));
    expect(bare).toEqual([]);
    const back = read("components/layout/BackBar.js");
    expect(back).toContain("navigate(-1)");
    expect(back).toContain('navigate("/")');
    expect(back).toContain('data-testid="global-back-btn"');
});
