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
import { planImage, MAX_IMAGE_DIM, THUMB_DIM, IMAGE_QUALITY } from "./mediaCompression.js";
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
    const cc = normalizeCountry(countryCode);
    if (!cc || !["listings", "chat", "avatars"].includes(scope)) return null;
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

async function encodeOne(mod, uri, dims) {
    const SaveFormat = safeGet(mod, "SaveFormat") || {};
    const format = safeGet(SaveFormat, "WEBP") || safeGet(SaveFormat, "JPEG") || "webp";
    // SDK 54 contextual API first; legacy manipulateAsync fallback.
    const imageManipulator = safeGet(mod, "ImageManipulator");
    if (typeof safeGet(imageManipulator, "manipulate") === "function") {
        const ctx = imageManipulator.manipulate(uri);
        try {
            ctx.resize({ width: dims.width, height: dims.height });
            const ref = await ctx.renderAsync();
            try {
                return await ref.saveAsync({ compress: IMAGE_QUALITY, format });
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
        { compress: IMAGE_QUALITY, format });
}

// Encoded results come from a native module: validate before trusting.
// A non-string/huge uri or NaN/huge/string dimensions must not flow into
// upload state; dimensions fall back to the plan.
function cleanEncoded(result, dims) {
    const uri = safeGet(result, "uri");
    if (typeof uri !== "string" || !uri || uri.length > 8192) return null;
    const dim = (value, fallback) => (typeof value === "number"
        && Number.isFinite(value) && value > 0 && value <= 100000
        ? Math.floor(value) : fallback);
    return { uri, width: dim(safeGet(result, "width"), dims.width),
        height: dim(safeGet(result, "height"), dims.height) };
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
    if (plan.action === "reject") {
        return { ok: false, main: null, thumb: null, degraded: false, error: plan.reason };
    }
    if (typeof uri !== "string" || !uri || uri.length > 8192 || !plan.main) {
        return { ok: false, main: null, thumb: null, degraded: false,
            error: "image_unreadable" };
    }
    const mod = manipulator !== undefined ? manipulator : loadManipulator();
    if (!manipulatorAvailable(mod)) {
        return { ok: false, main: null, thumb: null, degraded: true,
            error: "manipulator_unavailable",
            planned: { main: plan.main, thumb: plan.thumb,
                maxDim: MAX_IMAGE_DIM, thumbDim: THUMB_DIM } };
    }
    try {
        const main = cleanEncoded(await encodeOne(mod, uri, plan.main), plan.main);
        if (!main) throw new Error("encode_failed");
        // A thumb failure must not discard the successful main encode
        // (that forced a full re-upload / unresized fallback).
        let thumb = null;
        if (plan.thumb) {
            try { thumb = cleanEncoded(await encodeOne(mod, uri, plan.thumb), plan.thumb); }
            catch (_) { thumb = null; }
        }
        return { ok: true, degraded: false, error: null, main, thumb };
    } catch (_) {
        return { ok: false, main: null, thumb: null, degraded: false,
            error: "image_unreadable" };
    }
}
