import { barePathOf } from "./barePath";

describe("barePathOf (country-prefixed SPA routes)", () => {
    test("strips each country prefix", () => {
        for (const cc of ["sa", "ae", "kw", "qa", "bh", "om", "eg"]) {
            expect(barePathOf(`/${cc}/profile`)).toBe("/profile");
            expect(barePathOf(`/${cc}/settings`)).toBe("/settings");
            expect(barePathOf(`/${cc}`)).toBe("/");
        }
    });
    test("leaves unprefixed and lookalike paths alone", () => {
        expect(barePathOf("/")).toBe("/");
        expect(barePathOf("/profile")).toBe("/profile");
        expect(barePathOf("/egypt")).toBe("/egypt");
        expect(barePathOf("/seller/eg")).toBe("/seller/eg");
        expect(barePathOf("")).toBe("/");
        expect(barePathOf(null)).toBe("/");
        expect(barePathOf(undefined)).toBe("/");
    });
});
