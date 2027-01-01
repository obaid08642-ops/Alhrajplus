// Post-754 audit: (1) design-consistency ratchet — the web/mobile
// direct-lucide file counts had grown past baseline (70>69 web,
// 63>59 mobile) and mobile icon size 23 sat off the token scale;
// the migrated surfaces go through ui/Icon on both platforms.
// (2) mobile i18n dictionaries had drifted from the canonical web
// table (46 values across 5 languages); tools/i18n_mobile.py check
// is the guard, this test pins the synced state in the JS suite.
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("design ratchet: migrated surfaces use ui/Icon", () => {
    test("web LocationPicker goes through ui/Icon, no direct lucide", () => {
        const src = read("frontend/src/components/LocationPicker.jsx");
        expect(src).not.toContain("lucide-react");
        expect(src).toContain('import { Icon } from "@/components/ui"');
        for (const name of ["pin", "chevronDown", "close", "search",
            "check"]) {
            expect(src).toContain(`name="${name}"`);
        }
    });

    test("mobile single-icon files go through ui/Icon", () => {
        const cases = [
            ["mobile/src/components/DemoListingBadgeMobile.js", "eye"],
            ["mobile/src/components/MyTrustDataPanelMobile.js", "shield"],
            ["mobile/src/components/SafetyNoticeMobile.js", "shieldAlert"],
            ["mobile/src/components/SellerResponseTimeMobile.js", "chat"],
        ];
        for (const [file, name] of cases) {
            const src = read(file);
            expect(src).not.toContain("lucide-react-native");
            expect(src).toContain('import { Icon } from "./ui/Icon"');
            expect(src).toContain(`name="${name}"`);
        }
    });

    test("mobile icon size 23 (off-scale) is gone", () => {
        for (const file of [
            "mobile/src/screens/JourneyScreens.js",
            "mobile/src/components/AdminMonitoringPanel.js",
            "mobile/src/screens/MoreScreens.js",
            "mobile/src/screens/OtherScreens.js",
        ]) {
            expect(read(file)).not.toContain("size={23}");
        }
    });
});

describe("mobile i18n dictionaries match the canonical web table", () => {
    const canonical = JSON.parse(
        read("frontend/src/auto_translations.json"));
    const placeholders = (s) =>
        [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

    for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
        test(`${lang}: zero drifted shared values`, () => {
            const body = read(`mobile/src/i18n/${lang}.js`);
            let shared = 0;
            const drifted = [];
            for (const line of body.split("\n")) {
                const trimmed = line.trim().replace(/,$/, "");
                if (!trimmed.startsWith('"')) continue;
                let parsed;
                try { parsed = JSON.parse(`{${trimmed}}`); }
                catch (_) { continue; }
                for (const [key, value] of Object.entries(parsed)) {
                    const canon = canonical[key]?.[lang];
                    if (canon === undefined) continue;
                    shared += 1;
                    if (canon !== value
                        && placeholders(canon).join()
                            === placeholders(value).join()) {
                        drifted.push(key);
                    }
                }
            }
            expect(shared).toBeGreaterThan(2000);
            expect(drifted).toEqual([]);
        });
    }
});
