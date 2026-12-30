import { captionTrackSrc } from "./captions";

describe("captionTrackSrc", () => {
    test("returns a real http(s) caption URL", () => {
        expect(captionTrackSrc("https://cdn.example.com/a/caps.vtt"))
            .toBe("https://cdn.example.com/a/caps.vtt");
    });

    test("accepts a same-origin relative caption path", () => {
        expect(captionTrackSrc("/media/caps/1.vtt"))
            .toBe("/media/caps/1.vtt");
        expect(captionTrackSrc("//evil.example.com/c.vtt"))
            .toBeUndefined();
    });

    test("falls through unusable candidates to the first usable one", () => {
        expect(captionTrackSrc(null, "", "javascript:alert(1)",
            "https://user:pass@cdn.example.com/c.vtt",
            "https://cdn.example.com/c.vtt"))
            .toBe("https://cdn.example.com/c.vtt");
    });

    test("undefined (inert track) when no caption source exists", () => {
        expect(captionTrackSrc()).toBeUndefined();
        expect(captionTrackSrc(null, undefined, 42, {}, "not a url"))
            .toBeUndefined();
    });
});
