import { buildSrcSet, optimizeImage } from "./imageOptimizer";

const PLAIN = "https://res.cloudinary.com/demo/image/upload/sample.jpg";

test("buildSrcSet resizes a plain Cloudinary URL per width", () => {
    const srcset = buildSrcSet(PLAIN, [320, 480]);
    expect(srcset).toContain("w_320");
    expect(srcset).toContain(" 320w");
    expect(srcset).toContain("w_480");
    expect(srcset).toContain(" 480w");
});

test("buildSrcSet never mislabels an already-transformed URL", () => {
    // optimizeImage leaves transformed URLs untouched, so a srcset
    // built from one would repeat the same fixed-size image under
    // fake width descriptors the browser would trust.
    const transformed =
        "https://res.cloudinary.com/demo/image/upload/w_100/sample.jpg";
    expect(optimizeImage(transformed, { w: 320 })).toBe(transformed);
    expect(buildSrcSet(transformed, [320, 480])).toBeUndefined();
    const chained =
        "https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/sample.jpg";
    expect(buildSrcSet(chained, [320, 480])).toBeUndefined();
});

test("buildSrcSet rejects non-Cloudinary and malformed input", () => {
    expect(buildSrcSet("https://example.test/sample.jpg", [320]))
        .toBeUndefined();
    expect(buildSrcSet(null, [320])).toBeUndefined();
    expect(buildSrcSet(123, [320])).toBeUndefined();
    expect(buildSrcSet(PLAIN, [0, -5, "320", NaN])).toBeUndefined();
});
