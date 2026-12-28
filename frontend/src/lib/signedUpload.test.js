import {
    normalizeSignedMime, signedIntentBody, uploadSignedFile,
} from "./signedUpload";

test("normalizeSignedMime strips codec params and folds aliases", () => {
    expect(normalizeSignedMime("audio/webm;codecs=opus")).toBe("audio/webm");
    expect(normalizeSignedMime("audio/x-m4a")).toBe("audio/mp4");
    expect(normalizeSignedMime("IMAGE/JPG")).toBe("image/jpeg");
    expect(normalizeSignedMime(null)).toBe("");
    expect(normalizeSignedMime(42)).toBe("");
});

test("signedIntentBody builds image intent with thumb and dimensions", () => {
    const body = signedIntentBody({
        kind: "image", scope: "listing", mimeType: "image/webp",
        sizeBytes: 240000, width: 1600, height: 1200,
        thumbMimeType: "image/webp", thumbSizeBytes: 18000,
        thumbWidth: 400, thumbHeight: 300,
        idempotencyKey: "up-test-1",
    });
    expect(body).toEqual({
        kind: "image", scope: "listing", mime_type: "image/webp",
        size_bytes: 240000, idempotency_key: "up-test-1",
        width: 1600, height: 1200,
        thumb: {
            mime_type: "image/webp", size_bytes: 18000,
            width: 400, height: 300,
        },
    });
});

test("signedIntentBody drops over-cap thumb, keeps voice/document lean", () => {
    const image = signedIntentBody({
        kind: "image", scope: "chat", mimeType: "image/jpeg",
        sizeBytes: 1000, thumbMimeType: "image/jpeg",
        thumbSizeBytes: 2 * 1024 * 1024,
    });
    expect(image.thumb).toBeUndefined();
    const voice = signedIntentBody({
        kind: "audio", scope: "chat",
        mimeType: "audio/webm;codecs=opus", sizeBytes: 5000,
        width: 100, thumbMimeType: "image/webp", thumbSizeBytes: 100,
    });
    expect(voice).toEqual({
        kind: "audio", scope: "chat", mime_type: "audio/webm",
        size_bytes: 5000, idempotency_key: undefined,
    });
    const cv = signedIntentBody({
        kind: "document", scope: "listing",
        mimeType: "application/pdf", sizeBytes: 5000, durationMs: 10,
    });
    expect(cv.duration_ms).toBeUndefined();
});

test("signedIntentBody fails closed on unsignable shapes", () => {
    expect(signedIntentBody(null)).toBeNull();
    expect(signedIntentBody({
        kind: "raw", scope: "listing",
        mimeType: "application/pdf", sizeBytes: 10,
    })).toBeNull();
    expect(signedIntentBody({
        kind: "image", scope: "listing", mimeType: "", sizeBytes: 10,
    })).toBeNull();
    expect(signedIntentBody({
        kind: "image", scope: "listing",
        mimeType: "image/webp", sizeBytes: 0,
    })).toBeNull();
});

test("uploadSignedFile runs intent -> PUT -> complete", async () => {
    const calls = [];
    const api = {
        post: jest.fn(async (path, body) => {
            calls.push([path, body]);
            if (path === "/media/upload/intent") {
                return {
                    data: {
                        media: { id: "m1", status: "uploading" },
                        upload: {
                            url: "https://example.r2.cloudflarestorage.com/k?sig=1",
                            method: "PUT",
                            headers: { "content-type": "image/webp" },
                        },
                        thumb_upload: null,
                    },
                };
            }
            return {
                data: {
                    media: {
                        id: "m1", status: "ready",
                        url: "https://media.shaary.net/eg/media/listing/u/m1-main.webp",
                        thumb_url: null,
                    },
                },
            };
        }),
    };
    const xhrInstances = [];
    global.XMLHttpRequest = class {
        constructor() { xhrInstances.push(this); this.upload = {}; }
        open(method, url) { this.method = method; this.url = url; }
        setRequestHeader(k, v) { this[k] = v; }
        send(file) {
            this.file = file;
            this.status = 200;
            this.onload();
        }
    };
    const file = { size: 1234, type: "image/webp", name: "a.webp" };
    const out = await uploadSignedFile({
        api, file, kind: "image", scope: "listing",
        width: 1600, height: 1200, dhash: "0123456789abcdef",
    });
    expect(out.url).toContain("media.shaary.net");
    expect(calls[0][0]).toBe("/media/upload/intent");
    expect(calls[0][1].size_bytes).toBe(1234);
    expect(xhrInstances[0].method).toBe("PUT");
    expect(xhrInstances[0].file).toBe(file);
    expect(calls[1]).toEqual([
        "/media/upload/complete",
        { media_id: "m1", dhash: "0123456789abcdef" },
    ]);
    delete global.XMLHttpRequest;
});
