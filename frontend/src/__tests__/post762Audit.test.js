// Post-762 audit (2027-01-02): the speed guard was red — entry JS
// 208.2 KB gzip > 205 KB cap. Two eager imports caused it:
// 1. HomePage (eager) imported PageSEO from components/SEO, pulling
//    ListingSEO (~15 KB source, lazy listing pages only) into entry.
// 2. App mounted sonner's <Toaster> eagerly and TopBar imported
//    toast(), putting all of sonner (~62 KB source) in entry for a
//    surface that is empty at first paint.
// Fixes: PageSEO split to components/PageSEO.js (SEO.js re-exports
// it for lazy pages), LazyToaster chunk + lib/toast queue bridge.
// These tests pin the import shape so neither regresses silently;
// tools/check_speed_budget.py on a fresh build is the size proof.
import fs from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

jest.mock("sonner", () => ({
  toast: { error: jest.fn() },
  Toaster: () => null,
}));

describe("entry chunk code-splitting (post-762)", () => {
  test("eager HomePage imports PageSEO directly, never components/SEO", () => {
    const home = read("frontend/src/pages/HomePage.js");
    expect(home).toContain('from "@/components/PageSEO"');
    expect(home).not.toContain('from "@/components/SEO"');
  });

  test("PageSEO module carries no ListingSEO; SEO.js re-exports PageSEO", () => {
    const pageSeo = read("frontend/src/components/PageSEO.js");
    expect(pageSeo).toContain("export function PageSEO");
    expect(pageSeo).not.toContain("ListingSEO({");
    const seo = read("frontend/src/components/SEO.js");
    expect(seo).toContain('export { PageSEO } from "./PageSEO"');
    expect(seo).toContain("export function ListingSEO");
    // Shared helpers imported back, not duplicated definitions.
    expect(seo).not.toContain("const jsonLdText =");
    expect(seo).not.toContain("const textVal =");
  });

  test("no eager entry file imports sonner directly", () => {
    for (const rel of [
      "frontend/src/App.js",
      "frontend/src/index.js",
      "frontend/src/pages/HomePage.js",
      "frontend/src/components/layout/TopBar.js",
      "frontend/src/components/layout/BackBar.js",
      "frontend/src/components/SplashScreen.js",
    ]) {
      expect(read(rel)).not.toMatch(/from "sonner"/);
    }
    const app = read("frontend/src/App.js");
    expect(app).toContain('lazy(() => import("@/components/LazyToaster"))');
    const topBar = read("frontend/src/components/layout/TopBar.js");
    expect(topBar).toContain('from "@/lib/toast"');
  });

  test("toastError queues before the Toaster mounts and flushes on ready", async () => {
    const { toastError, markToasterReady } = await import("@/lib/toast");
    const sonner = await import("sonner");
    toastError("queued-before-ready");
    expect(sonner.toast.error).not.toHaveBeenCalled();
    markToasterReady();
    await new Promise((r) => setTimeout(r, 0));
    expect(sonner.toast.error).toHaveBeenCalledWith("queued-before-ready");
    toastError("after-ready");
    await new Promise((r) => setTimeout(r, 0));
    expect(sonner.toast.error).toHaveBeenCalledWith("after-ready");
    // Empty/non-string messages never reach the surface.
    toastError("");
    toastError(null);
    await new Promise((r) => setTimeout(r, 0));
    expect(sonner.toast.error).toHaveBeenCalledTimes(2);
  });
});
