// Post-750 audit (2027-01-02): static-asset routing, standalone
// voice-call signaling, Maestro resolver backend parity, and the
// Playwright static server. Each assertion names its denominator.
import fs from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("Pages _routes excludes exactly the real static assets", () => {
  const routes = JSON.parse(read("frontend/public/_routes.json"));
  const exclude = new Set(routes.exclude);

  test("prebuild-generated maskable icon + fonts bypass the Function", () => {
    // manifest.webmanifest references /favicon-maskable-512.png,
    // materialised by tools/generate-logo-assets.mjs at prebuild;
    // without the exclude every install-icon fetch burned a Pages
    // Function invocation and lost its _headers cache rule.
    expect(exclude.has("/favicon-maskable-512.png")).toBe(true);
    expect(exclude.has("/fonts/*")).toBe(true);
  });

  test("no exclude points at a file that does not exist (0 stale)", () => {
    // /logo-shaary*.png never reached the repo; excluding them made
    // Pages answer the SPA shell (soft-200 HTML) for a dead asset
    // instead of the middleware's true 404.
    const generated = new Set(["/favicon-maskable-512.png",
      "/asset-manifest.json"]); // CRA build output, not a public/ file
    for (const entry of exclude) {
      if (entry.endsWith("/*") || generated.has(entry)) continue;
      expect(
        fs.existsSync(path.join(ROOT, "frontend/public", entry))
      ).toBe(true);
    }
    expect(read("frontend/public/_headers")).not.toContain(
      "/logo-shaary.png"
    );
  });

  test("vercel chat-bg cache parity with _headers (1/1)", () => {
    const vercel = JSON.parse(read("vercel.json"));
    const chatBg = vercel.headers.find((h) => h.source === "/chat-bg.svg");
    expect(chatBg).toBeTruthy();
    expect(chatBg.headers[0].value).toContain("max-age=86400");
  });
});

describe("standalone voice-call signaling matches the server contract", () => {
  const js = read("frontend/public/voice-call.js");

  test("socket carries conversation_id (server 400s without it)", () => {
    expect(js).toContain("/api/ws/chat?conversation_id=");
    expect(js).toContain("missing_conversation");
  });

  test("scoped 60s ticket first, legacy token only as fallback", () => {
    expect(js).toContain("/api/ws/ticket");
    expect(js).toContain('scope:"chat"');
    expect(js).toContain("&ticket=");
  });

  test("cross-origin postMessage cannot inject a voice config", () => {
    expect(js).toContain("event.origin!==location.origin");
  });
});

describe("Maestro phone-listing resolver uses the app backend (2/2)", () => {
  for (const rel of [
    "mobile/scripts/run-maestro-android.sh",
    "mobile/scripts/run-maestro-ios.sh",
  ]) {
    test(rel, () => {
      const sh = read(rel);
      expect(sh).toContain("EXPO_PUBLIC_BACKEND_URL");
      expect(sh).toContain('E2E_API_BASE="$E2E_API_BASE" node');
      // Retired Render fallback mirrors mobile/src/api.js rejection.
      expect(sh).toContain("*onrender.com*");
    });
  }
});

describe("e2e static server guards", () => {
  const serve = read("e2e/serve.js");
  test("traversal prefix needs the separator; bad % encoding is 400", () => {
    expect(serve).toContain("root+path.sep");
    expect(serve).toContain("writeHead(400)");
  });
});
