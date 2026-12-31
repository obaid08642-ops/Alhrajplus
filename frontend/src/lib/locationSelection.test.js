jest.mock("@/lib/api", () => ({ __esModule: true, default: { get: jest.fn() } }));

import api from "@/lib/api";
import {
    levelsForCountry,
    nodeLabel,
    selectionCoords,
    selectionFromPath,
    selectionLeaf,
    selectionNames,
    selectionPathLabel,
    selectionToIds,
    fetchSelectionById,
    resolveLegacySelection,
} from "./locationSelection";

describe("locationSelection malformed inputs", () => {
    test("country code is string-only, trimmed and uppercased", () => {
        expect(levelsForCountry("EG")).toEqual(["adm1", "adm2", "adm3", "city"]);
        expect(levelsForCountry("eg")).toEqual(["adm1", "adm2", "adm3", "city"]);
        expect(levelsForCountry(" EG ")).toEqual(["adm1", "adm2", "adm3", "city"]);
        expect(levelsForCountry(["EG"])).toEqual(["adm1", "adm2", "adm3"]);
        expect(levelsForCountry("SA")).toEqual(["adm1", "adm2", "adm3"]);
        const levels = levelsForCountry("EG");
        levels.push("junk");
        expect(levelsForCountry("EG")).toEqual(["adm1", "adm2", "adm3", "city"]);
    });

    test("non-string names fall through instead of reaching the UI", () => {
        expect(nodeLabel({ name_en: { x: 1 }, name: "Fallback" }, "en")).toBe("Fallback");
        expect(nodeLabel({ name_ar: 123, name: "Fallback" }, "ar")).toBe("Fallback");
        expect(nodeLabel({ name_en: true }, "en")).toBe("");
        expect(nodeLabel("Cairo", "en")).toBe("");
        expect(selectionNames({ adm2: { name_ar: { x: 1 } } })).toEqual({ city: "", district: "" });
        expect(selectionPathLabel(
            { adm1: { name_en: { x: 1 } }, adm2: {}, adm3: { name_en: "Giza" } }, "en",
        )).toBe("Giza");
    });

    test("canonical slug ids reach the submit payload (sa-ruh regression)", () => {
        expect(selectionToIds({
            adm1: { id: "sa-central" }, adm2: { id: "sa-ruh" },
            adm3: { id: "sa-ruh-narjis" },
        })).toEqual({
            region_id: "sa-central", city_id: "sa-ruh",
            district_id: "sa-ruh-narjis", location_id: "sa-ruh-narjis",
        });
        expect(selectionToIds({
            adm2: { id: "eg-c-01" }, city: { id: "lux-village_1" },
        }).district_id).toBe("lux-village_1");
        for (const bad of ["", " ", "a b", "a/b", "../x", "__proto__",
            "constructor", "x".repeat(129), "-lead", "_lead"]) {
            expect(selectionToIds({ adm2: { id: bad } }).city_id).toBeNull();
        }
    });

    test("only valid positive integer ids reach the submit payload", () => {
        expect(selectionToIds({
            adm1: { id: { x: 1 } }, adm2: { id: true }, adm3: { id: [5] },
        })).toEqual({ region_id: null, city_id: null, district_id: null, location_id: null });
        expect(selectionToIds({
            adm1: { id: NaN }, adm2: { id: Infinity }, adm3: { id: -1 }, city: { id: 1.5 },
        }).district_id).toBeNull();
        expect(selectionToIds({ adm1: { id: " 12 " }, adm2: { id: 34 } })).toEqual({
            region_id: "12", city_id: 34, district_id: null, location_id: 34,
        });
        expect(selectionLeaf({ city: "Cairo", adm1: { id: 1 } })).toEqual({ id: 1 });
    });

    test("coordinates must be finite and in range, else fall to ancestor", () => {
        expect(selectionCoords({ adm1: { lat: NaN, lng: 31 } })).toBeNull();
        expect(selectionCoords({ adm1: { lat: Infinity, lng: 31 } })).toBeNull();
        expect(selectionCoords({ adm1: { lat: 999, lng: -999 } })).toBeNull();
        expect(selectionCoords({ adm1: { lat: "30", lng: true } })).toBeNull();
        expect(selectionCoords({
            adm2: { lat: "", lng: "" }, adm1: { lat: 30.05, lng: 31.25 },
        })).toEqual({ lat: 30.05, lng: 31.25 });
        expect(selectionCoords({ adm1: { lat: "30.05", lng: "31.25" } }))
            .toEqual({ lat: 30.05, lng: 31.25 });
    });

    test("path building needs an array of own-level nodes", () => {
        expect(selectionFromPath({ adm1: { level: "adm1" } })).toEqual({});
        expect(selectionFromPath("adm1")).toEqual({});
        const inherited = Object.create({ level: "adm1" });
        inherited.id = 9;
        expect(selectionFromPath([inherited])).toEqual({});
        expect(selectionFromPath([{ level: "adm1", id: 1 }, null, { level: "city", id: 2 }]))
            .toEqual({ adm1: { level: "adm1", id: 1 }, city: { level: "city", id: 2 } });
    });

    test("async helpers reject coerced ids and non-string queries", async () => {
        api.get.mockClear();
        await expect(fetchSelectionById({ x: 1 }, "EG", "ar")).resolves.toEqual({});
        await expect(fetchSelectionById(true, "EG", "ar")).resolves.toEqual({});
        await expect(resolveLegacySelection(["EG"], "Cairo", "", "ar")).resolves.toEqual({});
        await expect(resolveLegacySelection("EG", { x: 1 }, "", "ar")).resolves.toEqual({});
        expect(api.get).not.toHaveBeenCalled();
    });
});
