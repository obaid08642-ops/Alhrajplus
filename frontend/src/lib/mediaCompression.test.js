import {
    assessImageQuality, dhashFromGray, fitDimensions, pickFormat, planImage,
    validateVideo,
    MAX_IMAGE_BYTES, MAX_VIDEO_BYTES,
} from "./mediaCompression";

test("fitDimensions resizes to 1600 max and never upscales", () => {
    expect(fitDimensions(4000, 3000, 1600))
        .toEqual({ width: 1600, height: 1200, scaled: true });
    expect(fitDimensions(800, 600, 1600))
        .toEqual({ width: 800, height: 600, scaled: false });
    expect(fitDimensions(3000, 4000, 400))
        .toEqual({ width: 300, height: 400, scaled: true });
});

test("fitDimensions rejects malformed input", () => {
    for (const bad of [null, undefined, NaN, Infinity, -5, 0,
        "4000", true, {}]) {
        expect(fitDimensions(bad, 100, 1600)).toBeNull();
        expect(fitDimensions(100, bad, 1600)).toBeNull();
    }
});

test("pickFormat falls back to JPEG without WebP", () => {
    expect(pickFormat(true)).toBe("image/webp");
    expect(pickFormat(false)).toBe("image/jpeg");
    expect(pickFormat(undefined)).toBe("image/jpeg");
});

test("planImage compresses big photos with a 400px thumb", () => {
    const plan = planImage({ width: 4032, height: 3024,
        size: 12 * 1024 * 1024, type: "image/jpeg" });
    expect(plan.action).toBe("compress");
    expect(plan.main).toEqual({ width: 1600, height: 1200,
        scaled: true });
    expect(plan.thumb.width).toBe(400);
});

test("planImage re-encodes small WebP too (WebP carries EXIF/XMP)", () => {
    expect(planImage({ width: 1200, height: 900, size: 200 * 1024,
        type: "image/webp" }).action).toBe("compress");
    expect(planImage({ width: 1200, height: 900, size: 200 * 1024,
        type: "image/jpeg" }).action).toBe("compress");
    expect(planImage({ width: 1200, height: 900, size: 900 * 1024,
        type: "image/webp" }).action).toBe("compress");
});

test("planImage re-encodes GIF first frame, rejects SVG/oversize", () => {
    expect(planImage({ width: 500, height: 500, size: 1000,
        type: "image/gif" }).action).toBe("compress");
    expect(planImage({ width: 500, height: 500, size: 1000,
        type: "image/svg+xml" }))
        .toEqual({ action: "reject", reason: "svg_not_allowed" });
    expect(planImage({ width: 500, height: 500,
        size: MAX_IMAGE_BYTES + 1, type: "image/jpeg" }))
        .toEqual({ action: "reject", reason: "image_too_large" });
});

test("planImage survives malformed input", () => {
    expect(planImage(null).action).toBe("compress");
    expect(planImage({ width: "x", size: NaN }).action)
        .toBe("compress");
    expect(planImage({ width: Infinity, height: 10 }).action)
        .toBe("compress");
});

test("validateVideo enforces size and duration caps", () => {
    expect(validateVideo({ size: 10 * 1024 * 1024, duration: 30 }).ok)
        .toBe(true);
    expect(validateVideo({ size: MAX_VIDEO_BYTES + 1, duration: 30 }))
        .toEqual({ ok: false, reason: "video_too_large" });
    expect(validateVideo({ size: 1000, duration: 61 }))
        .toEqual({ ok: false, reason: "video_too_long" });
    expect(validateVideo(null).ok).toBe(false);
    expect(validateVideo({ size: NaN, duration: Infinity }).ok)
        .toBe(false);
});

test("dhashFromGray mirrors backend/workers dHash law", () => {
    const alternating = Array.from({ length: 72 },
        (_, i) => ((i % 9) % 2 === 0 ? 200 : 50));
    expect(dhashFromGray(alternating)).toBe("aaaaaaaaaaaaaaaa");
    // Near-uniform / monotonic rows are degenerate: no identity.
    const decreasing = Array.from({ length: 72 },
        (_, i) => 255 - (i % 9) * 20);
    expect(dhashFromGray(decreasing)).toBeNull();
    expect(dhashFromGray(new Array(72).fill(128))).toBeNull();
    expect(dhashFromGray([1, 2, 3])).toBeNull();
    expect(dhashFromGray(null)).toBeNull();
    expect(dhashFromGray(new Array(72).fill("x"))).toBeNull();
});


test("assessImageQuality flags blurry/dark and passes sharp", () => {
    const flat = new Array(64 * 64).fill(20);
    const dark = assessImageQuality(flat, 64, 64);
    expect(dark.warnings).toContain("too_dark");
    expect(dark.warnings).toContain("blurry");
    const checker = Array.from({ length: 64 * 64 },
        (_, i) => ((Math.floor(i / 64) + i) % 2 ? 255 : 0));
    const sharp = assessImageQuality(checker, 64, 64);
    expect(sharp.warnings).toEqual([]);
    expect(sharp.blur_score).toBeGreaterThan(60);
    expect(assessImageQuality([1, 2], 64, 64).brightness).toBeNull();
});
