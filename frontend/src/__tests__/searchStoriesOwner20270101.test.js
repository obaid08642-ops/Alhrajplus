// Owner report 2027-01-01: duplicated search fields, flicker/pulse
// while typing/voice, stories empty state (no back, huge void, grey
// pills, dialect word), bottom bar + AI FAB overlapping content.
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const top = read("components/layout/TopBar.js");
const search = read("pages/SearchAndMap.js");
const reels = read("pages/ReelsPage.js");
const fab = read("components/AIAssistantWidget.js");
const app = read("App.js");

describe("single search field per screen", () => {
    test("header search hidden on /search and /map", () => {
        expect(top).toContain("ownSearchPage");
        expect(top).toContain("{!ownSearchPage && (");
    });
    test("page field carries suggestions (header parity)", () => {
        expect(search).toContain('data-testid="search-page-suggestions"');
        // Suggest rides fetchSuggestions (abort + prefix cache +
        // retry:false); the helper owns the /search/suggest call.
        expect(search).toContain("fetchSuggestions(api");
        expect(search).toContain("search-page-suggest-");
    });
});

describe("no flicker/pulse while typing or voice", () => {
    test("previous results stay while refetching", () => {
        expect(search).toContain("safeLoading && !hasLoaded && safeResults.length === 0");
        expect(search).toContain('data-testid="search-refreshing"');
    });
    test("suggestions are not cleared per keystroke", () => {
        expect(search).toContain("Keep the previous list visible while fetching");
    });
    test("voice: no pulse animation, reentry guard, cleanup", () => {
        expect(search).not.toContain("animate-pulse");
        expect(search).toContain("voiceRef.current");
        expect(search).toContain("voiceRef.current?.stop?.()");
    });
    test("header voice only commits the final transcript", () => {
        const voice = top.slice(top.indexOf("r.onresult"));
        expect(voice.indexOf("isFinal")).toBeLessThan(voice.indexOf("setSearchVal(text)"));
    });
    test("filter pills are one scrollable row, not a tall card", () => {
        expect(search).toContain("flex flex-nowrap gap-2 items-center overflow-x-auto");
    });
});

describe("stories states", () => {
    test("back + title + upload in loading/error/empty", () => {
        expect(reels).toContain("stateShell");
        expect(reels).toContain('data-testid="reels-back-btn"');
        expect(reels).toContain('data-testid="reels-upload-btn"');
        expect(reels).toContain('data-testid="reels-empty-post-btn"');
    });
    test("neutral empty wording, no dialect time word, كل الفئات kept", () => {
        expect(reels).toContain("لا توجد قصص فيديو بعد"); // i18n-data: source string under test
        expect(reels).not.toContain("متاحة الآن"); // i18n-data: banned source string
        expect(reels).toContain("كل الفئات"); // i18n-data: source string under test
    });
    test("filter pills are premium surface pills, not grey overlay", () => {
        expect(reels).not.toContain("bg-[var(--media-overlay)] text-[var(--on-media)] border");
        expect(reels).toContain("min-h-11 bg-[var(--surface)]");
    });
    test("no huge empty void", () => {
        expect(reels).not.toContain("min-h-[60vh]");
        expect(reels).toContain("min-h-[100dvh]");
    });
});

describe("bottom bar / AI FAB overlap", () => {
    test("layout reserves bar space only when the bar mounts", () => {
        // Post-740: reserve is route-aware (post/listing carry their
        // own sticky bar instead of the glass bar).
        expect(app).toContain("const bottomReserve = hideNav ? \"\"");
        expect(app).toContain("pb-[calc(124px+env(safe-area-inset-bottom,0px))] lg:pb-0");
    });
    test("FAB clamp and default share the bar reserve; hidden on reels", () => {
        expect(fab).toContain("fabBottomReserve");
        expect(fab).toContain("h - FAB_SIZE - fabBottomReserve()");
        expect(fab).not.toContain("h - SIZE - 90");
        expect(fab).toContain("if (onReels && !open) return null;");
    });
    test("compact search empty state", () => {
        expect(search).toContain('style={{ padding: "20px 12px 4px" }}');
        expect(search).not.toContain("py-4 pb-28");
    });
});
