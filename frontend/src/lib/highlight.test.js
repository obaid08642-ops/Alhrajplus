import { highlightParts, normalizeForHighlight } from "./highlight";

test("normalizes Arabic variants like the backend", () => {
    expect(normalizeForHighlight("مَدْرَسَةٌ")).toBe("مدرسه"); // i18n-data: test fixture
    expect(normalizeForHighlight("على ٢٠٢٠")).toBe("علي 2020"); // i18n-data: test fixture
    expect(normalizeForHighlight("Toyota")).toBe("toyota");
});

test("highlights prefix and variant matches as plain parts", () => {
    expect(highlightParts("مرسيدس C200", "مرس")).toEqual([ // i18n-data: test fixture
        { text: "مرس", match: true }, // i18n-data: test fixture
        { text: "يدس C200", match: false }, // i18n-data: test fixture
    ]);
    const parts = highlightParts("مدرسة كبيرة", "مدرسه"); // i18n-data: test fixture
    expect(parts[0]).toEqual({ text: "مدرسة", match: true }); // i18n-data: test fixture
});

test("never produces HTML from listing text", () => {
    const parts = highlightParts("<script>alert(1)</script> كامري", "كامري"); // i18n-data: test fixture
    expect(parts.map((p) => p.text).join("")).toBe(
        "<script>alert(1)</script> كامري"); // i18n-data: test fixture
    expect(parts.filter((p) => p.match)).toEqual([
        { text: "كامري", match: true }, // i18n-data: test fixture
    ]);
});

test("surrogate pairs keep highlight spans aligned", () => {
    expect(highlightParts("\u{1F600}ab cd", "ab")).toEqual([
        { text: "\u{1F600}", match: false },
        { text: "ab", match: true },
        { text: " cd", match: false },
    ]);
});

test("non-string text/query is never stringified into copy", () => {
    expect(highlightParts({}, "ab")).toEqual([{ text: "", match: false }]);
    expect(highlightParts("ab 12", 12)).toEqual([
        { text: "ab 12", match: false },
    ]);
    expect(normalizeForHighlight(null)).toBe("");
    expect(normalizeForHighlight(2020)).toBe("");
});

test("overlapping tokens merge instead of dropping the tail", () => {
    expect(highlightParts("abcdef", "abcd cdef")).toEqual([
        { text: "abcdef", match: true },
    ]);
});
