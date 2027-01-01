// Post-753 audit: (1) cross-tab badge leader election wiring,
// (2) runtime + Workers og:image edge-cache stamping (the one
// unstamped reference #753 documented as left behind).
import fs from "fs";
import crypto from "crypto";
import path from "path";

const ROOT = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("badge leader election wiring (web)", () => {
    test("client routes subscribe/refresh through the coordinator", () => {
        const client = read("frontend/src/lib/badgeSummaryClient.js");
        expect(client).toContain("createBadgeLeaderCoordinator");
        expect(client).toContain("baseIntervalMs: 30000");
        expect(client).toContain("coordinator.subscribe(userKey, listener)");
        expect(client).toContain("coordinator.refresh()");
        // Hidden/closing leader yields so a visible tab polls.
        expect(client).toContain("coordinator.yieldLeadership()");
        expect(client).toContain('"pagehide"');
        // Pass-through fallback when channel/storage unavailable.
        expect(client).toContain("BroadcastChannel");
        const leader = read("frontend/src/lib/badgeLeader.js");
        expect(leader).toContain("shaary:badge-leader:v1");
        expect(leader).toContain("parseRemoteSummary");
    });

    test("mobile parity note: single instance, core unchanged", () => {
        const web = read("frontend/src/lib/badgeSummary.js");
        const mobile = read("mobile/src/badgeSummary.js");
        const core = (s) => s.slice(s.indexOf("const ID_RE"));
        expect(core(web)).toBe(core(mobile));
        expect(read("mobile/src/badgeSummaryClient.js"))
            .toContain("baseIntervalMs: 30000");
    });
});

describe("og:image stamping everywhere", () => {
    test("stamp script rewrites runtime bundle references", () => {
        const script = read("frontend/scripts/stamp-static-assets.mjs");
        expect(script).toContain("ogRefs");
        expect(script).toContain("no \"/og-image.png\" runtime reference");
        // Template-literal form `${SITE}/og-image.png` covered.
        expect(script).toContain("(?=[\"'`])");
    });

    test("Workers pinned stamp equals the real image content hash", () => {
        const png = fs.readFileSync(
            path.join(ROOT, "frontend/public/og-image.png"));
        const hash = crypto.createHash("sha256")
            .update(png).digest("hex").slice(0, 12);
        const workers = read("workers/src/og-image.ts");
        expect(workers).toContain(`/og-image.png?v=${hash}`);
        for (const file of ["workers/src/phase7-seo.ts",
            "workers/src/remaining-routes.ts"]) {
            const src = read(file);
            expect(src).toContain("OG_IMAGE_PATH");
            expect(src).not.toContain("/og-image.png`");
            expect(src).not.toContain("'/og-image.png'");
        }
    });
});
