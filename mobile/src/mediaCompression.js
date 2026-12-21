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
// Honest limit: no expo-image-manipulator in the bundle, so there is
// no on-device resize/re-encode yet; expo-image-picker quality 0.8
// re-encodes JPEG (stripping EXIF) at capture/pick time, and the
// caps below reject oversize media before upload. Adding the
// manipulator for 1600px WebP + thumbnails is a native-dep decision
// (package.json + yarn.lock together), owed, not faked here.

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
 * Skip only an already-small WebP (no EXIF risk, nothing to gain);
 * a small JPEG still re-encodes so GPS metadata never uploads.
 * GIF passes through untouched (canvas would kill animation).
 */
export function planImage(input) {
    const { width, height, size, type } = input || {};
    const bytes = _pos(size);
    if (bytes && bytes > MAX_IMAGE_BYTES) {
        return { action: "reject", reason: "image_too_large" };
    }
    if (type === "image/gif") return { action: "skip", reason: "gif" };
    const main = fitDimensions(width, height, MAX_IMAGE_DIM);
    const thumb = fitDimensions(width, height, THUMB_DIM);
    if (!main) {
        // Unknown dimensions: still try encode in the browser; the
        // encoder fail-safes to the original if decode fails.
        return { action: "compress", reason: "unknown_dims",
            main: null, thumb: null };
    }
    if (!main.scaled && bytes && bytes <= SKIP_BYTES
        && type === "image/webp") {
        return { action: "skip", reason: "already_small", main, thumb };
    }
    return { action: "compress", reason: main.scaled ? "resize"
        : "reencode", main, thumb };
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
    return { ok: true, reason: null };
}


/** expo-image-picker options: quality re-encode, 60s video cap. */
export function pickerOptions(kind) {
    return kind === "video"
        ? { quality: 0.8, videoMaxDuration: MAX_VIDEO_SECONDS }
        : { quality: 0.8 };
}

/**
 * Validate a picked asset before queueing its upload.
 * asset: { fileSize, duration (ms, expo), width, height, type }
 * -> { ok, reason } using the same caps as web.
 */
export function validateAsset(asset, kind) {
    const a = asset || {};
    if (kind === "video") {
        const secs = _pos(a.duration) ? a.duration / 1000 : null;
        return validateVideo({ size: a.fileSize, duration: secs });
    }
    const plan = planImage({ width: a.width, height: a.height,
        size: a.fileSize, type: a.mimeType });
    return plan.action === "reject"
        ? { ok: false, reason: plan.reason }
        : { ok: true, reason: null };
}
