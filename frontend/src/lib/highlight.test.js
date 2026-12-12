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
