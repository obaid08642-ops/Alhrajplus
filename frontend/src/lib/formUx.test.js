import {
    advanceToTestId, localizedNodeLabel, optionKeyOf, visibleFieldError,
} from "./formUx";

describe("optionKeyOf", () => {
    test("boolean and numeric option keys survive (taxonomy yes/no)", () => {
        expect(optionKeyOf(true)).toBe("true");
        expect(optionKeyOf(false)).toBe("false");
        expect(optionKeyOf(2024)).toBe("2024");
        expect(optionKeyOf(" toyota ")).toBe("toyota");
    });
    test("unusable keys are empty, never [object Object]", () => {
        expect(optionKeyOf({})).toBe("");
        expect(optionKeyOf(null)).toBe("");
        expect(optionKeyOf(NaN)).toBe("");
    });
});

describe("localizedNodeLabel", () => {
    const node = { key: "yes", label_ar: "نعم", label_en: "Yes",
        labels: { ar: "نعم", en: "Yes", ur: "ہاں" } };
    test("picks the UI language, not always Arabic", () => {
        expect(localizedNodeLabel(node, "en")).toBe("Yes");
        expect(localizedNodeLabel(node, "ur")).toBe("ہاں");
        expect(localizedNodeLabel(node, "ar")).toBe("نعم");
    });
    test("falls back to English then Arabic then key", () => {
        expect(localizedNodeLabel(node, "fr")).toBe("Yes");
        expect(localizedNodeLabel({ key: "x", label_ar: "س" }, "en")).toBe("س");
        expect(localizedNodeLabel({ key: "x" }, "en")).toBe("x");
        expect(localizedNodeLabel(null, "en")).toBe("");
    });
});

describe("visibleFieldError", () => {
    test("hidden before touch and before submit attempt", () => {
        expect(visibleFieldError("خطأ", {})).toBe("");
        expect(visibleFieldError("خطأ")).toBe("");
    });
    test("shown after touch or submit attempt", () => {
        expect(visibleFieldError("خطأ", { touched: true })).toBe("خطأ");
        expect(visibleFieldError("خطأ", { submitAttempted: true })).toBe("خطأ");
    });
});

describe("advanceToTestId", () => {
    test("scrolls to and focuses the next section", () => {
        document.body.innerHTML =
            '<div data-testid="next-section" tabindex="-1"></div>';
        const el = document.querySelector('[data-testid="next-section"]');
        el.scrollIntoView = jest.fn();
        expect(advanceToTestId("next-section", { delay: 0 })).toBe(true);
        expect(el.scrollIntoView).toHaveBeenCalled();
        expect(document.activeElement).toBe(el);
    });
    test("focuses first control inside a section without tabindex", () => {
        document.body.innerHTML =
            '<div data-testid="s"><input data-testid="i" /></div>';
        const el = document.querySelector('[data-testid="s"]');
        el.scrollIntoView = jest.fn();
        advanceToTestId("s", { delay: 0 });
        expect(document.activeElement.dataset.testid).toBe("i");
    });
    test("missing target is a safe no-op", () => {
        document.body.innerHTML = "";
        expect(advanceToTestId("nope", { delay: 0 })).toBe(false);
        expect(advanceToTestId("", { delay: 0 })).toBe(false);
    });
});
