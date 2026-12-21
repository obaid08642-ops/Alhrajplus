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
    const { width, height, size, type } = input || {};
    const bytes = _pos(size);
    if (bytes && bytes > MAX_IMAGE_BYTES) {
        return { action: "reject", reason: "image_too_large" };
    }
    if (type === "image/svg+xml") {
        return { action: "reject", reason: "svg_not_allowed" };
    }
    if (typeof type === "string" && type !== ""
        && !type.startsWith("image/")) {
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
    const { size, duration } = input || {};
    const bytes = _pos(size);
    if (bytes && bytes > MAX_VIDEO_BYTES) {
        return { ok: false, reason: "video_too_large" };
    }
    const secs = _pos(duration);
    if (secs && secs > MAX_VIDEO_SECONDS) {
        return { ok: false, reason: "video_too_long" };
    }
    if (!bytes || !secs) {
        // Unknown size/duration must not sail past the caps.
        return { ok: false, reason: "video_metadata_unknown" };
    }
    return { ok: true, reason: null };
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
    const base = String(name || "image").replace(/\.[^.]*$/, "");
    return new File([blob], `${base}.${ext}`, { type: blob.type });
}

async function _decode(file) {
    if (typeof createImageBitmap === "function") {
        return createImageBitmap(file);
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
        width: null, height: null, error: "image_unreadable" };
    if (!file || typeof file !== "object") return fallback;
    try {
        const bitmap = await _decode(file);
        const width = bitmap.width, height = bitmap.height;
        const plan = planImage({ width, height, size: file.size,
            type: file.type });
        if (plan.action !== "compress" || !plan.main) {
            if (bitmap.close) bitmap.close();
            return { ...fallback, width, height,
                error: plan.reason || "image_unreadable" };
        }
        const mainBlob = await _encode(bitmap, plan.main,
            IMAGE_QUALITY);
        const thumbBlob = plan.thumb
            ? await _encode(bitmap, plan.thumb, IMAGE_QUALITY)
            : null;
        if (bitmap.close) bitmap.close();
        if (!mainBlob || mainBlob.size > MAX_IMAGE_BYTES) {
            return { ...fallback, width, height };
        }
        // A re-encoded blob larger than the original is still used:
        // metadata stripping wins over a few saved bytes.
        return {
            file: _toFile(mainBlob, file.name),
            thumbFile: thumbBlob
                ? _toFile(thumbBlob, `${file.name || "image"}-thumb`)
                : null,
            compressed: true,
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
