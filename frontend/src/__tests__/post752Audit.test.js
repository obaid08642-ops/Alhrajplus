// Post-752 audit: edge-cache stamping for fixed-name root assets
// (zone rule caches js/css/png 30d override_origin, so no-cache in
// _headers never reached the edge: /sw.js and /og-image.png were
// served stale from some PoPs after the #752 deploy until a manual
// purge), admin-monitoring poll guards, live-location poll guards
// (web + mobile parity).
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";

const ROOT = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("stamp-static-assets postbuild step", () => {
  test("wired into postbuild before the CSP hash step", () => {
    const pkg = JSON.parse(read("frontend/package.json"));
    expect(pkg.scripts.postbuild).toBe(
      "node scripts/stamp-static-assets.mjs && node scripts/csp-inline-hashes.mjs");
  });

  test("stamps HTML/manifest refs and the SW registration, hash follows content", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stamp-test-"));
    const put = (rel, body) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), body);
    };
    for (const name of ["sw.js", "boot.js", "config.js", "posthog-loader.js",
      "voice-call.js", "voice-call.css", "og-image.png", "favicon.ico",
      "favicon-32.png", "favicon-192.png", "favicon-512.png",
      "favicon-maskable-512.png", "apple-touch-icon.png"]) put(name, `body-${name}`);
    put("manifest.webmanifest", '{"icons":[{"src":"/favicon-192.png"},{"src":"/favicon-512.png"}]}');
    put("index.html", [
      '<link rel="manifest" href="/manifest.webmanifest" />',
      '<link rel="icon" href="/favicon-192.png" />',
      '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
      '<meta property="og:image" content="https://www.shaary.net/og-image.png" />',
      '<script src="/boot.js"></script><script defer src="/config.js"></script>',
      '<script src="/posthog-loader.js"></script>',
    ].join("\n"));
    put("voice-call.html", '<link href="/voice-call.css" /><script src="/voice-call.js"></script>');
    put("static/js/main.abc.js", 'navigator.serviceWorker.register("/sw.js");const og="/og-image.png";');

    const script = path.join(ROOT, "frontend/scripts/stamp-static-assets.mjs");
    execFileSync("node", [script, dir], { stdio: "pipe" });
    const index = fs.readFileSync(path.join(dir, "index.html"), "utf8");
    for (const name of ["boot.js", "config.js", "posthog-loader.js", "og-image.png",
      "favicon-192.png", "apple-touch-icon.png", "manifest.webmanifest"]) {
      expect(index).toMatch(new RegExp(`/${name.replace(".", "\\.")}\\?v=[0-9a-f]{12}"`));
    }
    expect(fs.readFileSync(path.join(dir, "static/js/main.abc.js"), "utf8"))
      .toMatch(/"\/sw\.js\?v=[0-9a-f]{12}"/);
    expect(fs.readFileSync(path.join(dir, "voice-call.html"), "utf8"))
      .toMatch(/\/voice-call\.js\?v=[0-9a-f]{12}"/);
    const manifest = fs.readFileSync(path.join(dir, "manifest.webmanifest"), "utf8");
    expect(manifest).toMatch(/\/favicon-512\.png\?v=[0-9a-f]{12}"/);

    // Changed content -> different stamp (new edge cache key).
    const before = index.match(/\/boot\.js\?v=([0-9a-f]{12})/)[1];
    put("boot.js", "body-boot.js-CHANGED");
    put("index.html", '<script src="/boot.js"></script><script src="/config.js"></script>'
      + '<script src="/posthog-loader.js"></script><meta content="https://www.shaary.net/og-image.png" />'
      + '<link href="/favicon-192.png" /><link href="/apple-touch-icon.png" />'
      + '<link href="/manifest.webmanifest" />');
    execFileSync("node", [script, dir], { stdio: "pipe" });
    const after = fs.readFileSync(path.join(dir, "index.html"), "utf8")
      .match(/\/boot\.js\?v=([0-9a-f]{12})/)[1];
    expect(after).not.toBe(before);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("fails loudly when an expected reference is gone", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stamp-fail-"));
    for (const name of ["sw.js", "boot.js", "config.js", "posthog-loader.js",
      "voice-call.js", "voice-call.css", "og-image.png", "favicon.ico",
      "favicon-32.png", "favicon-192.png", "favicon-512.png",
      "favicon-maskable-512.png", "apple-touch-icon.png"]) {
      fs.writeFileSync(path.join(dir, name), "x");
    }
    fs.writeFileSync(path.join(dir, "manifest.webmanifest"),
      '{"icons":[{"src":"/favicon-192.png"},{"src":"/favicon-512.png"}]}');
    fs.writeFileSync(path.join(dir, "index.html"), "<html>no refs</html>");
    const script = path.join(ROOT, "frontend/scripts/stamp-static-assets.mjs");
    expect(() => execFileSync("node", [script, dir], { stdio: "pipe" })).toThrow();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("admin monitoring polls pause while hidden/backgrounded", () => {
  test("web: hidden guard + visibilitychange refresh + cleanup", () => {
    const web = read("frontend/src/components/admin/MonitoringPanel.js");
    expect(web).toContain("document.hidden)) load();");
    expect(web).toContain('addEventListener("visibilitychange", tick)');
    expect(web).toContain('removeEventListener("visibilitychange", tick)');
    expect(web).not.toContain("window.setInterval(load, 60000)");
  });
  test("mobile parity: AppState guard + change listener + cleanup", () => {
    const m = read("mobile/src/components/AdminMonitoringPanel.js");
    expect(m).toContain('AppState.currentState === "active"');
    expect(m).toContain('AppState.addEventListener("change"');
    expect(m).toContain("subState.remove()");
  });
});

describe("live-location polls pause while hidden/backgrounded", () => {
  test("web receiver poll guards document.hidden, resumes on visible", () => {
    const web = read("frontend/src/pages/ChatPage.js");
    const fn = web.slice(web.indexOf("const poll = () => {", web.indexOf("liveShareKey")));
    expect(fn.slice(0, 400)).toContain("document.hidden) return;");
    expect(web).toContain("__visibilityPoll");
    expect(web).toContain('removeEventListener("visibilitychange", id.__visibilityPoll)');
  });
  test("mobile parity: tick guards AppState (poll + GPS + PATCH)", () => {
    const m = read("mobile/src/screens/ChatScreen.js");
    expect(m).toContain('AppState.currentState !== "active") return;');
  });
});
