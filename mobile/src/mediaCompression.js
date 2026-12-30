// Client-side media compression before upload (owner directive
// 2026-12-21): shrink photos on the user's device so the free R2
// 10GB tier lasts as long as possible, and NEVER use Cloudflare
// Image Transformations (per-unique-image pricing trap). Sizes are
// pre-generated here instead: main image max 1600px WebP q0.8 plus
// a ~400px thumbnail, JPEG fallback when WebP encode is unsupported.
// Re-encoding through canvas strips EXIF/GPS metadata. Pure
// decision logic is exported for tests; browser encode functions
// fail safe to the original file (existing upload flow behaviour).
// Mobile mirror of frontend/src/lib/mediaCompression.js pure logic.
// expo-image-manipulator ~14.0.8 is in package.json + yarn.lock
// (#397); mediaResize.js performs the 1600px WebP + thumbnail
// encode in any binary rebuilt with it, and degrades honestly
// (picker quality 0.8, caps below) in older binaries.

export const MAX_IMAGE_DIM = 1600;
export const THUMB_DIM = 400;
export const IMAGE_QUALITY = 0.8;
export const SKIP_BYTES = 300 * 1024;
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 60 * 1024 * 1024;
export const MAX_VIDEO_SECONDS = 60;
// Decode bounds: a tiny file claiming enormous dimensions is a
// decompression bomb for the canvas/manipulator, never a photo.
export const MAX_SOURCE_DIM = 65535;
export const MAX_SOURCE_PIXELS = 268435456; // 16384 x 16384

function _pos(value) {
    return typeof value === "number" && Number.isFinite(value)
        && value > 0 ? value : null;
}

// Array.isArray itself throws on a revoked proxy: a poisoned
// asset/input object must fail closed as malformed, not crash
// the publish flow before any field is even read.
function _isRecord(value) {
    try {
        return Boolean(value) && typeof value === "object"
            && !Array.isArray(value);
    } catch (_) { return false; }
}

// Pixel dimensions are integers. A fractional/sub-pixel dimension
// (0.4 x 100) used to plan a 1px-wide encode claiming scaled:false;
// present-but-fractional is malformed metadata, not a photo size.
function _dim(value) {
    const n = _pos(value);
    return n !== null && Number.isInteger(n) ? n : null;
}

// Normalised mime base ("image/jpeg" from "IMAGE/JPEG;charset=.."),
// null when absent/empty (unknown: encoder re-plans), "" when a
// present value is malformed/huge/control-bearing (fail closed).
// Length is capped before any copy/normalisation work.
function _mime(type) {
    if (type === undefined || type === null || type === "") return null;
    if (typeof type !== "string" || type.length > 128) return "";
    const base = type.split(";")[0].trim().toLowerCase();
    return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(base)
        ? base : "";
}

function _kind(kind) {
    if (kind === undefined || kind === null || kind === "") return "image";
    if (typeof kind !== "string" || kind.length > 32) return null;
    const k = kind.trim().toLowerCase();
    return k === "image" || k === "video" ? k : null;
}

/** Fit w×h inside maxDim, never upscale. Null on malformed input. */
export function fitDimensions(width, height, maxDim) {
    const w = _dim(width), h = _dim(height);
    const rawMax = _dim(maxDim);
    // An absurd maxDim must not plan an absurd encode size.
    const max = rawMax ? Math.min(rawMax, MAX_SOURCE_DIM) : null;
    if (!w || !h || !max) return null;
    const scale = Math.min(1, max / Math.max(w, h));
    return {
        width: Math.max(1, Math.round(w * scale)),
        height: Math.max(1, Math.round(h * scale)),
        scaled: scale < 1,
    };
}

export function pickFormat(webpSupported) {
    // Strict: the string "false"/an object is not support proof.
    return webpSupported === true ? "image/webp" : "image/jpeg";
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
const _present = (v) => v !== undefined && v !== null;
export function planImage(input) {
    if (!_isRecord(input)) {
        return { action: "reject", reason: "malformed_input" };
    }
    let width, height, size, type;
    try {
        ({ width, height, size, type } = input);
    } catch (e) {
        return { action: "reject", reason: "malformed_input" };
    }
    // Present-but-malformed numbers (string/0/negative/NaN) fail
    // closed; only genuinely absent metadata may re-plan later.
    if ((_present(size) && !_pos(size))
        || (_present(width) && !_dim(width))
        || (_present(height) && !_dim(height))) {
        return { action: "reject", reason: "malformed_input" };
    }
    const bytes = _pos(size);
    if (bytes && bytes > MAX_IMAGE_BYTES) {
        return { action: "reject", reason: "image_too_large" };
    }
    const mime = _mime(type);
    if (mime === "image/svg+xml" || mime === "image/svg") {
        return { action: "reject", reason: "svg_not_allowed" };
    }
    if (mime === "" || (mime && !mime.startsWith("image/"))) {
        return { action: "reject", reason: "unsupported_type" };
    }
    const w = _dim(width), h = _dim(height);
    // One reported bomb dimension rejects even if the other is
    // absent (previously unknown_dims sailed past the bound).
    if ((w && w > MAX_SOURCE_DIM) || (h && h > MAX_SOURCE_DIM)
        || (w && h && w * h > MAX_SOURCE_PIXELS)) {
        return { action: "reject", reason: "image_dimensions_too_large" };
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
        reason: mime === "image/gif" ? "gif_first_frame"
            : main.scaled ? "resize" : "reencode",
        main, thumb };
}

/** Validate a picked video. -> { ok, reason } */
export function validateVideo(input) {
    if (!_isRecord(input)) {
        return { ok: false, reason: "malformed_input" };
    }
    let size, duration;
    try {
        ({ size, duration } = input);
    } catch (e) {
        return { ok: false, reason: "malformed_input" };
    }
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


/** expo-image-picker options: quality re-encode, 60s video cap. */
export function pickerOptions(kind) {
    return Object.freeze(_kind(kind) === "video"
        ? { quality: IMAGE_QUALITY, videoMaxDuration: MAX_VIDEO_SECONDS }
        : { quality: IMAGE_QUALITY });
}

/**
 * Validate a picked asset before queueing its upload.
 * asset: { fileSize, duration (ms, expo), width, height, type }
 * -> { ok, reason } using the same caps as web.
 */
export function validateAsset(asset, kind) {
    const k = _kind(kind);
    if (!k) return { ok: false, reason: "unsupported_kind" };
    if (!_isRecord(asset)) {
        return { ok: false, reason: "malformed_asset" };
    }
    let fileSize, durationMs, width, height, mimeType;
    try {
        // Each field read exactly once: a flipping getter must not
        // pass the check with one value and upload with another.
        const a = asset;
        fileSize = a.fileSize; durationMs = a.duration;
        width = a.width; height = a.height; mimeType = a.mimeType;
    } catch (e) {
        return { ok: false, reason: "malformed_asset" };
    }
    if (k === "video") {
        // A present mime must actually be video/* (an SVG/HTML
        // payload with plausible size/duration is not a video).
        const mime = _mime(mimeType);
        if (mime === "" || (mime && !mime.startsWith("video/"))) {
            return { ok: false, reason: "unsupported_type" };
        }
        const ms = _pos(durationMs);
        return validateVideo({ size: fileSize,
            duration: ms ? ms / 1000 : null });
    }
    const plan = planImage({ width, height,
        size: fileSize, type: mimeType });
    return plan.action === "reject"
        ? { ok: false, reason: plan.reason }
        : { ok: true, reason: null };
}

/** S16 unified AI image contract (mirrors workers ai-listing.mjs). */
export const AI_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const AI_IMAGE_MAX_DIM = 1600;

/** dHash from 72 grayscale samples (9x8) — same law as web/workers. */
export function dhashFromGray(gray) {
    if (!gray || typeof gray.length !== "number" || gray.length !== 72) return null;
    let bits = 0n;
    for (let row = 0; row < 8; row += 1) {
        const base = row * 9;
        for (let col = 0; col < 8; col += 1) {
            const left = gray[base + col], right = gray[base + col + 1];
            if (typeof left !== "number" || typeof right !== "number" ||
                !Number.isFinite(left) || !Number.isFinite(right)) return null;
            bits = (bits << 1n) | (left > right ? 1n : 0n);
        }
    }
    let ones = 0;
    for (let v = bits; v !== 0n; v &= v - 1n) ones += 1;
    if (ones <= 3 || ones >= 61) return null;
    return bits.toString(16).padStart(16, "0");
}

/** Downsample a gray grid to 9x8 (box average) for dHash. */
export function grayTo9x8(gray, width, height) {
    if (!gray || gray.length !== width * height || width < 9 || height < 8) return null;
    const out = new Array(72);
    for (let y = 0; y < 8; y += 1) {
        for (let x = 0; x < 9; x += 1) {
            const x0 = Math.floor(x * width / 9), x1 = Math.max(x0 + 1, Math.floor((x + 1) * width / 9));
            const y0 = Math.floor(y * height / 8), y1 = Math.max(y0 + 1, Math.floor((y + 1) * height / 8));
            let sum = 0, n = 0;
            for (let yy = y0; yy < y1; yy += 1) {
                for (let xx = x0; xx < x1; xx += 1) { sum += gray[yy * width + xx]; n += 1; }
            }
            out[y * 9 + x] = n ? sum / n : 0;
        }
    }
    return out;
}

/** Blur (Laplacian variance) + brightness from a gray grid. Mirror of web. */
export function assessImageQuality(gray, width, height) {
    const empty = { brightness: null, blur_score: null, warnings: [] };
    if (!gray || typeof gray.length !== "number" ||
        !Number.isInteger(width) || !Number.isInteger(height) ||
        width < 3 || height < 3 || gray.length !== width * height) return empty;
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
