// Post-#738 web audit regressions (2027-01-01):
// - /map crashed: MapPage used state declared only in SearchPage
// - admin licence panel crashed on duplicated undefined inputs
// - lint gate had no no-undef, so both shipped
// - stories upload /post?video=1 ignored (normal listing, not story)
// - search/category price filters hardcoded x100 (KW/BH/OM are x1000)
// - back buttons used history.length (exits site on deep links)
// - map pin map mounted hidden with no container resize
// - phone normalize misread EG local numbers as US +1; posting
//   phone input rendered stored no-space numbers as empty
// - last contact/category leaked across accounts/markets
import fs from "fs";
import path from "path";
import { normalizePhone } from "../lib/phone";
import { majorToMinor, minorToMajor } from "../lib/currency";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const searchMap = read("pages/SearchAndMap.js");
const category = read("pages/CategoryPage.js");
const post = read("pages/PostListing.js");
const reels = read("pages/ReelsPage.js");
const listing = read("pages/ListingDetail.js");
const licence = read("components/admin/LicenceReviewPanel.js");
const mapCanvas = read("components/MapCanvas.jsx");
const eslintConfig = fs.readFileSync(
    path.join(SRC, "..", "eslint.config.mjs"), "utf8");

describe("undefined-state crashes", () => {
    test("MapPage declares its own selected/filters/strip state", () => {
        const mapPage = searchMap.slice(searchMap.indexOf("export function MapPage"));
        expect(mapPage).toContain("const [selectedId, setSelectedId] = useState");
        expect(mapPage).toContain("const [filtersOpen, setFiltersOpen] = useState");
        expect(mapPage).toContain("const cardStripRef = useRef(null)");
        const searchPage = searchMap.slice(
            searchMap.indexOf("export function SearchPage"),
            searchMap.indexOf("export function MapPage"));
        expect(searchPage).not.toContain("cardStripRef");
    });
    test("licence evidence inputs live only on the row", () => {
        expect(licence.match(/value=\{evidenceRef\}/g)).toHaveLength(1);
        expect(licence.match(/value=\{secondReviewer\}/g)).toHaveLength(1);
        expect(licence).toContain('onRetry={load} testId="licence-load-error"');
    });
    test("lint gate enforces no-undef with browser globals", () => {
        expect(eslintConfig).toContain('"no-undef": "error"');
        expect(eslintConfig).toContain("globals.browser");
    });
});

describe("stories upload intent", () => {
    test("/post?video=1 sets is_story from first render", () => {
        expect(post).toContain('searchParams.get("video") === "1"');
        expect(post).toContain("custom_fields: videoIntent ? { is_story: true } : {}");
        expect(post).toContain("if (videoIntent) setWizardStep(0)");
    });
    test("reels back uses router idx, arrow rotates in RTL", () => {
        expect(reels).toContain("window.history?.state?.idx");
        expect(reels).not.toContain("window.history.length > 1");
        expect(reels).toContain('className="w-5 h-5 rtl:rotate-180"');
        expect(listing).not.toContain("window.history.length > 1");
    });
    test("one broken reel does not kill the feed; filters reset scroll", () => {
        expect(reels).not.toContain('setLoadError(tr("تعذر تشغيل الفيديو"))');
        expect(reels).toContain("scrollerRef.current?.scrollTo({ top: 0 })");
    });
});

describe("price minor units by country", () => {
    test("KWD/BHD/OMR convert x1000, SAR x100", () => {
        expect(majorToMinor(10, "KW")).toBe(10000);
        expect(majorToMinor(10, "BH")).toBe(10000);
        expect(majorToMinor(10, "OM")).toBe(10000);
        expect(majorToMinor(10, "SA")).toBe(1000);
        expect(minorToMajor(10000, "KW")).toBe(10);
    });
    test("search and category use country-aware conversion + swap", () => {
        expect(searchMap).not.toContain("Math.round(Number(safeMinPrice) * 100)");
        expect(searchMap).toContain("rawMajorToMinor(loMajor, safeCountry(country))");
        expect(searchMap).toContain("rawMinorToMajor(facets.price.min_minor");
        expect(category).not.toContain("Math.round(Number(minPrice) * 100)");
        expect(category).toContain("rawMajorToMinor(loMajor, effectiveCountry)");
    });
    test("map radius without position locates; clear-all clears all", () => {
        expect(searchMap).toContain("if (km > 0 && !safeMyPos) locate()");
        expect(searchMap).toContain('setCategoryId(""); setSubcategoryId(""); setQuery("")');
    });
});

describe("map canvas hidden mount", () => {
    test("container ResizeObserver resizes the map when revealed", () => {
        expect(mapCanvas).toContain("new ResizeObserver");
        expect(mapCanvas).toContain("map.resize()");
        expect(mapCanvas).toContain("resizeObserver?.disconnect()");
    });
});

describe("phone", () => {
    test("explicit market wins over foreign dial-code lookalikes", () => {
        expect(normalizePhone("1006979399", "EG")).toBe("+201006979399");
        expect(normalizePhone("01006979399", "EG")).toBe("+201006979399");
        expect(normalizePhone("+14155552671", "EG")).toBe("+14155552671");
        expect(normalizePhone("510510455", "SA")).toBe("+966510510455");
        expect(normalizePhone("966510510455", "SA")).toBe("+966510510455");
    });
    test("posting phone parses stored forms, keeps Arabic digits", () => {
        expect(post).toContain("parseContactPhone");
        expect(post).toContain("value={parsedPhone.rest}");
        expect(post).not.toContain('split(" ").slice(1).join(" ")');
    });
    test("last contact/category scoped by user+country", () => {
        expect(post).toContain("hp_last_contact:${user.id}:${activeCountryCode");
        expect(post).toContain("hp_last_category:${user.id}:");
        expect(post).not.toContain('getItem("hp_last_contact")');
        expect(post).not.toContain('getItem("hp_last_category")');
    });
});
