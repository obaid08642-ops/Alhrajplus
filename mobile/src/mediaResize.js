// Phase 3 mobile image resize/WebP/thumbnail (1600px main + 400px
// thumb, q0.8, EXIF stripped by re-encode) mirroring web
// mediaCompression.js. JS-only honesty: React Native cannot decode /
// re-encode JPEG/WebP in pure JS at production quality, so the encode
// step needs the native expo-image-manipulator module. This file is
// the safe path either way:
//  - manipulator present (expo-image-manipulator ~14.0.8, the SDK 54
//    bundled version, is in package.json + yarn.lock): full
//    resize/WebP/thumb in any binary rebuilt with the dependency.
//  - manipulator absent (older dev-client/store binary that predates
//    the dependency — JS alone cannot add a native module): NEVER
//    fakes compression; returns
//    { ok:false, error:"manipulator_unavailable", degraded:true } and
//    the caller falls back to existing picker quality-0.8 + caps in
//    mediaCompression.js, flagged in UI/analytics as unresized.
// The manipulator is injected/lazily required so unit tests run in
// plain Node and an older binary without the native module degrades
// honestly instead of hard-failing (static require in try/catch).
import { planImage, MAX_IMAGE_DIM, THUMB_DIM, IMAGE_QUALITY,
    AI_IMAGE_MAX_BYTES } from "./mediaCompression.js";
import { qualityFromPngBase64 } from "./pngGray.js";
import { normalizeCountry } from "./chatClientState.js";

let cachedManipulator;
export function loadManipulator() {
    if (cachedManipulator !== undefined) return cachedManipulator;
    try {
        // eslint-disable-next-line global-require
        cachedManipulator = require("expo-image-manipulator");
    } catch (_) { cachedManipulator = null; }
    return cachedManipulator;
}

function safeGet(obj, key) {
    try { return obj ? obj[key] : undefined; } catch (_) { return undefined; }
}

export function manipulatorAvailable(mod = loadManipulator()) {
    // A throwing getter on a foreign/partial native module must degrade
    // to "unavailable", not crash the publish flow.
    try {
        const ctx = safeGet(mod, "ImageManipulator");
        return Boolean(mod && (typeof safeGet(ctx, "manipulate") === "function"
            || typeof safeGet(mod, "manipulateAsync") === "function"));
    } catch (_) { return false; }
}

/** Country-prefixed R2 keys (plan phase 3/4 isolation). Null when the
 *  country is unsupported: upload must not proceed unprefixed. */
export function mediaKeys(countryCode, scope, id) {
    let cc;
    try { cc = normalizeCountry(countryCode); } catch (_) { return null; }
    if (typeof cc !== "string" || !/^[A-Za-z]{2}$/.test(cc) ||
        !["listings", "chat", "avatars"].includes(scope)) return null;
    // The id becomes a path segment of the R2 key: an unsanitised id
    // ("../../chat/x", "a/b", an object stringifying to "[object
    // Object]", or a megabyte-long string) escaped the country/scope
    // prefix or polluted the bucket. Only a bounded slug id may proceed.
    const idText = typeof id === "string" ? id.trim()
        : (typeof id === "number" && Number.isFinite(id) ? String(id) : "");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(idText) || idText.includes("..")) return null;
    const base = `${cc.toLowerCase()}/${scope}/${idText}`;
    return { main: `${base}/main.webp`, thumb: `${base}/thumb.webp` };
}

// Only local picker/manipulator URIs may reach the native encoder or
// upload state: a remote/script URI in an asset must fail closed.
function cleanUri(uri) {
    if (typeof uri !== "string" || !uri || uri.length > 8192 ||
        /[\s\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(uri)) {
        return null;
    }
    if (/^(file|content|ph|assets-library|blob):/i.test(uri)) return uri;
    if (/^data:image\//i.test(uri)) return uri;
    if (uri.startsWith("/") || uri.startsWith("./")) return uri;
    return null;
}
function cleanDims(dims) {
    const w = safeGet(dims, "width");
    const h = safeGet(dims, "height");
    const cap = typeof MAX_IMAGE_DIM === "number" && MAX_IMAGE_DIM > 0
        ? MAX_IMAGE_DIM : 1600;
    const dim = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0
        ? Math.min(cap, Math.max(1, Math.floor(v))) : null);
    const width = dim(w);
    const height = dim(h);
    return width && height ? { width, height } : null;
}

async function encodeOne(mod, uri, rawDims, opts = {}) {
    const dims = cleanDims(rawDims);
    if (!dims) throw new Error("encode_failed");
    const SaveFormat = safeGet(mod, "SaveFormat") || {};
    const rawFormat = opts.format === "png"
        ? safeGet(SaveFormat, "PNG")
        : safeGet(SaveFormat, "WEBP") || safeGet(SaveFormat, "JPEG");
    const format = (typeof rawFormat === "string" && /^[A-Za-z0-9_-]{1,16}$/.test(rawFormat))
        || (typeof rawFormat === "number" && Number.isFinite(rawFormat))
        ? rawFormat : "webp";
    // SDK 54 contextual API first; legacy manipulateAsync fallback.
    const imageManipulator = safeGet(mod, "ImageManipulator");
    if (typeof safeGet(imageManipulator, "manipulate") === "function") {
        const ctx = imageManipulator.manipulate(uri);
        try {
            ctx.resize({ width: dims.width, height: dims.height });
            const ref = await ctx.renderAsync();
            try {
                return await ref.saveAsync({ compress: IMAGE_QUALITY, format, base64: opts.base64 === true });
            } finally {
                // A throwing release() must not discard a successful encode.
                try { ref.release?.(); } catch (_) {}
            }
        } finally {
            try { ctx.release?.(); } catch (_) {}
        }
    }
    return mod.manipulateAsync(uri,
        [{ resize: { width: dims.width, height: dims.height } }],
        { compress: IMAGE_QUALITY, format, base64: opts.base64 === true });
}

// Encoded results come from a native module: validate before trusting.
// A non-string/huge uri or NaN/huge/string dimensions must not flow into
// upload state; dimensions fall back to the plan.
function cleanEncoded(result, dims) {
    const uri = cleanUri(safeGet(result, "uri"));
    if (!uri) return null;
    const dim = (value, fallback) => (typeof value === "number"
        && Number.isFinite(value) && value > 0 && value <= 100000
        ? Math.max(1, Math.floor(value)) : fallback);
    const base64 = safeGet(result, "base64");
    return { uri, width: dim(safeGet(result, "width"), dims.width),
        height: dim(safeGet(result, "height"), dims.height),
        base64: typeof base64 === "string" && base64.length <= 4_000_000
            ? base64 : null };
}

/**
 * resizeImageAsset(asset, { manipulator } = {})
 * asset: expo-image-picker asset { uri, width, height, fileSize, mimeType }
 * -> { ok, main:{uri,width,height}|null, thumb, degraded, error }
 * Fail closed on reject plans (oversize/SVG); degraded (not ok) when
 * the native module is absent so callers cannot claim WebP happened.
 */
export async function resizeImageAsset(asset, options) {
    // No destructuring / direct field reads: a throwing getter on the
    // asset or options object crashed publish instead of failing closed.
    const a = asset && typeof asset === "object" ? asset : {};
    const manipulator = safeGet(options, "manipulator");
    const uri = safeGet(a, "uri");
    let plan;
    try {
        plan = planImage({ width: safeGet(a, "width"), height: safeGet(a, "height"),
            size: safeGet(a, "fileSize"), type: safeGet(a, "mimeType") });
    } catch (_) {
        return { ok: false, main: null, thumb: null, degraded: false,
            error: "image_unreadable" };
    }
    if (!plan || typeof plan !== "object") {
        return { ok: false, main: null, thumb: null, degraded: false,
            error: "image_unreadable" };
    }
    const mainPlan = safeGet(plan, "main");
    const thumbPlan = safeGet(plan, "thumb");
    if (safeGet(plan, "action") === "reject") {
        const reason = safeGet(plan, "reason");
        return { ok: false, main: null, thumb: null, degraded: false,
            error: typeof reason === "string" && /^[a-z0-9_-]{1,64}$/i.test(reason)
                ? reason : "image_unreadable" };
    }
    const cleanAssetUri = cleanUri(uri);
    if (!cleanAssetUri || !mainPlan) {
        return { ok: false, main: null, thumb: null, degraded: false,
            error: "image_unreadable" };
    }
    const mod = manipulator !== undefined ? manipulator : loadManipulator();
    if (!manipulatorAvailable(mod)) {
        return { ok: false, main: null, thumb: null, degraded: true,
            error: "manipulator_unavailable",
            planned: { main: mainPlan, thumb: thumbPlan,
                maxDim: MAX_IMAGE_DIM, thumbDim: THUMB_DIM } };
    }
    try {
        const main = cleanEncoded(await encodeOne(mod, cleanAssetUri, mainPlan), mainPlan);
        if (!main) throw new Error("encode_failed");
        // A thumb failure must not discard the successful main encode
        // (that forced a full re-upload / unresized fallback).
        let thumb = null;
        if (thumbPlan) {
            try { thumb = cleanEncoded(await encodeOne(mod, cleanAssetUri, thumbPlan), thumbPlan); }
            catch (_) { thumb = null; }
        }
        return { ok: true, degraded: false, error: null, main, thumb };
    } catch (_) {
        return { ok: false, main: null, thumb: null, degraded: false,
            error: "image_unreadable" };
    }
}


/**
 * S16 AI image: ONE re-encoded (EXIF-stripped) <=1600px image as a
 * data URL under the unified 2MiB contract, plus on-device quality
 * (blur/brightness/dHash from a 64x64 PNG sample). Fail closed when
 * the manipulator is absent: the original is NEVER sent to AI.
 * -> { ok, dataUrl, width, height, quality, error }
 */
export async function aiImageAsset(asset, options) {
    const resized = await resizeImageAsset(asset, options);
    if (!resized.ok || !resized.main?.uri) {
        return { ok: false, imageBase64: null, quality: null,
            error: resized.error || "image_unreadable" };
    }
    const mod = safeGet(options, "manipulator") !== undefined
        ? safeGet(options, "manipulator") : loadManipulator();
    try {
        const main = cleanEncoded(await encodeOne(mod, resized.main.uri,
            { width: resized.main.width, height: resized.main.height },
            { base64: true }),
            { width: resized.main.width, height: resized.main.height });
        if (!main?.base64) throw new Error("encode_failed");
        const sizeBytes = Math.floor(main.base64.length * 3 / 4);
        if (sizeBytes > AI_IMAGE_MAX_BYTES) {
            return { ok: false, imageBase64: null, quality: null,
                error: "image_too_large" };
        }
        // Raw base64: the server sniffs magic bytes, so a wrong
        // declared mime can never reject a valid re-encode.
        let quality = { brightness: null, blur_score: null,
            warnings: [], dhash: null };
        try {
            const sample = await encodeOne(mod, resized.main.uri,
                { width: 64, height: 64 }, { format: "png", base64: true });
            if (typeof sample?.base64 === "string") {
                quality = qualityFromPngBase64(sample.base64);
            }
        } catch (_) { /* quality is advisory */ }
        return { ok: true, error: null,
            imageBase64: main.base64,
            width: main.width, height: main.height, quality,
            mainUri: resized.main.uri };
    } catch (_) {
        return { ok: false, imageBase64: null, quality: null,
            error: "image_unreadable" };
    }
}
