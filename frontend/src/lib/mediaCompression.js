// Client-side media compression before upload (owner directive
// 2026-12-21): shrink photos on the user's device so the free R2
// 10GB tier lasts as long as possible, and NEVER use Cloudflare
// Image Transformations (per-unique-image pricing trap). Sizes are
// pre-generated here instead: main image max 1600px WebP q0.8 plus
// a ~400px thumbnail, JPEG fallback when WebP encode is unsupported.
// Re-encoding through canvas strips EXIF/GPS metadata. Pure
// decision logic is exported for tests; browser encode functions
// fail CLOSED ({ file: null, error }) — the original is never
// uploaded, so EXIF/GPS cannot leak through a decode failure.
// Mirror: mobile/src/mediaCompression.js (pure logic identical).

export const MAX_IMAGE_DIM = 1600;
export const THUMB_DIM = 400;
export const IMAGE_QUALITY = 0.8;
export const SKIP_BYTES = 300 * 1024;
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 60 * 1024 * 1024;
export const MAX_VIDEO_SECONDS = 60;

function _pos(value) {
    return typeof value === "number" && Number.isFinite(value)
        && value > 0 ? value : null;
}

// Guarded field read: caller/file objects with throwing getters
// degrade to undefined instead of crashing the publish flow.
function _field(obj, key) {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
}

// Sizes/durations sometimes arrive as numeric strings (form/API
// shaped); parse those (bounded) so a "99999999" size cannot sail
// past the byte caps just by being a string.
function _measure(value) {
    const n = _pos(value);
    if (n) return n;
    if (typeof value === "string" && value.length <= 32) {
        return _pos(Number(value.trim()));
    }
    return null;
}

// MIME types are case-insensitive and may carry parameters:
// "IMAGE/SVG+XML; charset=utf-8" is still script-bearing SVG.
function _mime(value) {
    if (typeof value !== "string") return null;
    return value.slice(0, 128).trim().toLowerCase()
        .split(";")[0].trim();
}

/** Fit w×h inside maxDim, never upscale. Null on malformed input. */
export function fitDimensions(width, height, maxDim) {
    const w = _pos(width), h = _pos(height), max = _pos(maxDim);
    if (!w || !h || !max) return null;
    const scale = Math.min(1, max / Math.max(w, h));
    return {
        width: Math.max(1, Math.round(w * scale)),
        height: Math.max(1, Math.round(h * scale)),
        scaled: scale < 1,
    };
}

export function pickFormat(webpSupported) {
    return webpSupported ? "image/webp" : "image/jpeg";
}

/**
 * Decide what to do with a picked image.
 * input: { width, height, size, type } (any may be malformed)
 * -> { action: "compress"|"skip"|"reject", reason, main, thumb }
 * EVERY raster re-encodes: WebP can carry EXIF/XMP and GIF carries
 * metadata too, so there is no skip path. GIF re-encodes its first
 * frame (animation is dropped deliberately, privacy over motion).
 * SVG is rejected outright (script-bearing format).
 */
export function planImage(input) {
    const width = _field(input, "width");
    const height = _field(input, "height");
    const bytes = _measure(_field(input, "size"));
    const rawType = _field(input, "type");
    const type = _mime(rawType);
    if (bytes && bytes > MAX_IMAGE_BYTES) {
        return { action: "reject", reason: "image_too_large" };
    }
    if (type === "image/svg+xml") {
        return { action: "reject", reason: "svg_not_allowed" };
    }
    // A present-but-non-string type is malformed, not "unknown":
    // fail closed instead of waving it into the encoder.
    if ((rawType !== undefined && rawType !== null && rawType !== ""
            && type === null)
        || (type && !type.startsWith("image/"))) {
        return { action: "reject", reason: "unsupported_type" };
    }
    const main = fitDimensions(width, height, MAX_IMAGE_DIM);
    const thumb = fitDimensions(width, height, THUMB_DIM);
    if (!main) {
        // Unknown dimensions: the browser encoder decodes first and
        // re-plans; if decode fails it rejects, never uploads raw.
        return { action: "compress", reason: "unknown_dims",
            main: null, thumb: null };
    }
    return { action: "compress",
        reason: type === "image/gif" ? "gif_first_frame"
            : main.scaled ? "resize" : "reencode",
        main, thumb };
}

/** Validate a picked video. -> { ok, reason } */
export function validateVideo(input) {
    const bytes = _measure(_field(input, "size"));
    if (bytes && bytes > MAX_VIDEO_BYTES) {
        return { ok: false, reason: "video_too_large" };
    }
    const secs = _measure(_field(input, "duration"));
    if (secs && secs > MAX_VIDEO_SECONDS) {
        return { ok: false, reason: "video_too_long" };
    }
    if (!bytes || !secs) {
        // Unknown size/duration must not sail past the caps.
        return { ok: false, reason: "video_metadata_unknown" };
    }
    return { ok: true, reason: null };
}

/**
 * Perceptual dHash from 72 grayscale samples (9x8, row-major):
 * bit = left brighter than right, 16 lowercase hex chars.
 * Mirrors backend trust_core.dhash_bytes and workers
 * src/dhash.mjs exactly, including the degenerate rule
 * (near-uniform <=3 or >=61 ones carries no identity -> null).
 * Pure; exported for tests.
 */
export function dhashFromGray(gray) {
    if (!gray || typeof gray.length !== "number"
        || gray.length !== 72) return null;
    let bits = 0n;
    for (let row = 0; row < 8; row += 1) {
        const base = row * 9;
        for (let col = 0; col < 8; col += 1) {
            const left = gray[base + col];
            const right = gray[base + col + 1];
            if (typeof left !== "number"
                || typeof right !== "number"
                || !Number.isFinite(left)
                || !Number.isFinite(right)) return null;
            bits = (bits << 1n) | (left > right ? 1n : 0n);
        }
    }
    let ones = 0;
    for (let v = bits; v !== 0n; v &= v - 1n) ones += 1;
    if (ones <= 3 || ones >= 61) return null;
    return bits.toString(16).padStart(16, "0");
}

/**
 * dHash of a decoded bitmap via a 9x8 canvas (the device
 * already decoded the photo for compression; the Workers API
 * cannot decode images server-side). Luminance weights match
 * Pillow convert("L") (ITU-R 601-2). Fail-open null: a missing
 * dHash is unobserved duplicate evidence, never a blocked
 * upload. Sent as body.dhash to /api/media/upload/complete.
 */
export function dhashFromBitmap(bitmap) {
    try {
        const canvas = document.createElement("canvas");
        canvas.width = 9;
        canvas.height = 8;
        const ctx = canvas.getContext("2d", {
            willReadFrequently: true,
        });
        if (!ctx) return null;
        ctx.drawImage(bitmap, 0, 0, 9, 8);
        const { data } = ctx.getImageData(0, 0, 9, 8);
        const gray = new Array(72);
        for (let i = 0; i < 72; i += 1) {
            gray[i] = (data[i * 4] * 299 + data[i * 4 + 1] * 587
                + data[i * 4 + 2] * 114) / 1000;
        }
        return dhashFromGray(gray);
    } catch (_) {
        return null;
    }
}

function _canvasBlob(canvas, type, quality) {
    return new Promise((resolve) => {
        try {
            canvas.toBlob((blob) => resolve(blob || null),
                type, quality);
        } catch (_) { resolve(null); }
    });
}

async function _encode(bitmap, dims, quality) {
    const canvas = document.createElement("canvas");
    canvas.width = dims.width;
    canvas.height = dims.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, dims.width, dims.height);
    let blob = await _canvasBlob(canvas, "image/webp", quality);
    if (!blob || blob.type !== "image/webp") {
        blob = await _canvasBlob(canvas, "image/jpeg", quality);
    }
    return blob;
}

function _toFile(blob, name) {
    const ext = blob.type === "image/webp" ? "webp" : "jpg";
    // The picked file's name is untrusted-shaped: strip path
    // separators, control/bidi characters and leading dots, and
    // cap the length, so the uploaded name is never a huge,
    // hidden (".jpg") or spoofed string.
    let base = (typeof name === "string" ? name.slice(0, 512) : "")
        .replace(/\.[^.]*$/, "")
        .replace(/[\\/\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, " ")
        .replace(/\s+/g, " ").trim()
        .replace(/^\.+/, "").slice(0, 80).trim();
    if (!base) base = "image";
    return new File([blob], `${base}.${ext}`, { type: blob.type });
}

function _closeQuietly(bitmap) {
    try {
        if (bitmap && typeof bitmap.close === "function") bitmap.close();
    } catch (_) { /* a throwing close must not lose the encode */ }
}

async function _decode(file) {
    if (typeof createImageBitmap === "function") {
        try {
            return await createImageBitmap(file);
        } catch (_) {
            // Some browsers reject createImageBitmap for formats the
            // <img> decoder handles; fall through instead of failing
            // closed on a perfectly readable photo.
        }
    }
    const url = URL.createObjectURL(file);
    try {
        const img = new Image();
        await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = reject;
            img.src = url;
        });
        return img;
    } finally {
        URL.revokeObjectURL(url);
    }
}

/**
 * Compress an image File in the browser.
 * -> { file, thumbFile, compressed, width, height, error }
 * On any failure file is null and error is set (fail closed, never
 * throws, never returns the original with its metadata).
 */
export async function compressImageFile(file) {
    const fallback = { file: null, thumbFile: null, compressed: false,
        width: null, height: null, dhash: null,
        error: "image_unreadable" };
    if (!file || typeof file !== "object") return fallback;
    try {
        const bitmap = await _decode(file);
        const width = bitmap.width, height = bitmap.height;
        const plan = planImage({ width, height,
            size: _field(file, "size"), type: _field(file, "type") });
        if (plan.action !== "compress" || !plan.main) {
            _closeQuietly(bitmap);
            return { ...fallback, width, height,
                error: plan.reason || "image_unreadable" };
        }
        const mainBlob = await _encode(bitmap, plan.main,
            IMAGE_QUALITY);
        const thumbBlob = plan.thumb
            ? await _encode(bitmap, plan.thumb, IMAGE_QUALITY)
            : null;
        const dhash = dhashFromBitmap(bitmap);
        const quality = qualityFromBitmap(bitmap);
        _closeQuietly(bitmap);
        if (!mainBlob || mainBlob.size > MAX_IMAGE_BYTES) {
            return { ...fallback, width, height };
        }
        // An over-cap thumbnail is dropped, never uploaded as-is.
        const thumbOk = thumbBlob
            && thumbBlob.size <= MAX_IMAGE_BYTES ? thumbBlob : null;
        // A re-encoded blob larger than the original is still used:
        // metadata stripping wins over a few saved bytes.
        return {
            file: _toFile(mainBlob, _field(file, "name")),
            thumbFile: thumbOk
                ? _toFile(thumbOk,
                    `${_field(file, "name") || "image"}-thumb`)
                : null,
            compressed: true,
            dhash, quality,
            width: plan.main.width,
            height: plan.main.height,
            error: null,
        };
    } catch (_) {
        return fallback;
    }
}

/**
 * Capture a compressed poster frame + metadata from a video File.
 * -> { posterFile, duration, width, height } (posterFile may be
 * null; never throws). No client transcode: caps are enforced by
 * validateVideo and the original file uploads as-is.
 */
export async function captureVideoPoster(file) {
    const empty = { posterFile: null, duration: null,
        width: null, height: null };
    if (!file || typeof file !== "object"
        || typeof document === "undefined") return empty;
    const url = URL.createObjectURL(file);
    try {
        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.preload = "metadata";
        video.src = url;
        await new Promise((resolve, reject) => {
            const timer = setTimeout(
                () => reject(new Error("timeout")), 10000);
            video.onloadedmetadata = () => {
                clearTimeout(timer); resolve();
            };
            video.onerror = () => {
                clearTimeout(timer); reject(new Error("decode"));
            };
        });
        const duration = _pos(video.duration);
        const width = video.videoWidth || null;
        const height = video.videoHeight || null;
        const dims = fitDimensions(width, height, THUMB_DIM);
        if (!dims) return { ...empty, duration, width, height };
        video.currentTime = Math.min(1, (duration || 2) / 2);
        await new Promise((resolve) => {
            const timer = setTimeout(resolve, 5000);
            video.onseeked = () => { clearTimeout(timer); resolve(); };
            video.onerror = () => { clearTimeout(timer); resolve(); };
        });
        const blob = await _encode(video, dims, IMAGE_QUALITY);
        return {
            posterFile: blob ? _toFile(blob, "video-poster") : null,
            duration, width, height,
        };
    } catch (_) {
        return empty;
    } finally {
        URL.revokeObjectURL(url);
    }
}

/** S16 unified AI image contract (mirrors workers ai-listing.mjs):
 * one re-encoded EXIF-stripped image, <=1600px, <=2MiB decoded. */
export const AI_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const AI_IMAGE_MAX_DIM = 1600;

/**
 * Image quality from a grayscale sample grid (row-major, w*h).
 * blur_score = Laplacian variance (low = blurry), brightness = mean.
 * Warnings are advisory retake hints, never a publish block.
 * Pure; mirrored in mobile/src/mediaCompression.js.
 */
export function assessImageQuality(gray, width, height) {
    const empty = { brightness: null, blur_score: null, warnings: [] };
    if (!gray || typeof gray.length !== "number" ||
        !Number.isInteger(width) || !Number.isInteger(height) ||
        width < 3 || height < 3 || gray.length !== width * height) {
        return empty;
    }
    let sum = 0;
    for (let i = 0; i < gray.length; i += 1) {
        const v = gray[i];
        if (typeof v !== "number" || !Number.isFinite(v)) return empty;
        sum += v;
    }
    const brightness = Math.round((sum / gray.length) * 10) / 10;
    let lapSum = 0, lapSq = 0, n = 0;
    for (let y = 1; y < height - 1; y += 1) {
        for (let x = 1; x < width - 1; x += 1) {
            const i = y * width + x;
            const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1]
                - gray[i - width] - gray[i + width];
            lapSum += lap; lapSq += lap * lap; n += 1;
        }
    }
    const mean = n ? lapSum / n : 0;
    const blurScore = n ? Math.round((lapSq / n - mean * mean) * 10) / 10 : null;
    const warnings = [];
    if (brightness < 45) warnings.push("too_dark");
    if (brightness > 235) warnings.push("too_bright");
    if (blurScore !== null && blurScore < 60) warnings.push("blurry");
    return { brightness, blur_score: blurScore, warnings };
}

/** Quality + dHash of a decoded bitmap via a 64x64 canvas. */
export function qualityFromBitmap(bitmap) {
    try {
        const canvas = document.createElement("canvas");
        canvas.width = 64; canvas.height = 64;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return { brightness: null, blur_score: null, warnings: [], dhash: null };
        ctx.drawImage(bitmap, 0, 0, 64, 64);
        const { data } = ctx.getImageData(0, 0, 64, 64);
        const gray = new Array(64 * 64);
        for (let i = 0; i < gray.length; i += 1) {
            gray[i] = (data[i * 4] * 299 + data[i * 4 + 1] * 587
                + data[i * 4 + 2] * 114) / 1000;
        }
        return { ...assessImageQuality(gray, 64, 64),
            dhash: dhashFromBitmap(bitmap) };
    } catch (_) {
        return { brightness: null, blur_score: null, warnings: [], dhash: null };
    }
}
