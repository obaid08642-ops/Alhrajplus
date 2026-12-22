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

export function manipulatorAvailable(mod = loadManipulator()) {
    return Boolean(mod && (mod.ImageManipulator?.manipulate || mod.manipulateAsync));
}

/** Country-prefixed R2 keys (plan phase 3/4 isolation). Null when the
 *  country is unsupported: upload must not proceed unprefixed. */
export function mediaKeys(countryCode, scope, id) {
    const cc = normalizeCountry(countryCode);
    if (!cc || !id || !["listings", "chat", "avatars"].includes(scope)) return null;
    const base = `${cc.toLowerCase()}/${scope}/${String(id)}`;
    return { main: `${base}/main.webp`, thumb: `${base}/thumb.webp` };
}

async function encodeOne(mod, uri, dims) {
    const SaveFormat = mod.SaveFormat || { WEBP: "webp", JPEG: "jpeg" };
    // SDK 54 contextual API first; legacy manipulateAsync fallback.
    if (mod.ImageManipulator?.manipulate) {
        const ctx = mod.ImageManipulator.manipulate(uri);
        ctx.resize({ width: dims.width, height: dims.height });
        const ref = await ctx.renderAsync();
        try {
            return await ref.saveAsync({
                compress: IMAGE_QUALITY,
                format: SaveFormat.WEBP || SaveFormat.JPEG,
            });
        } finally { ref.release?.(); ctx.release?.(); }
    }
    return mod.manipulateAsync(uri,
        [{ resize: { width: dims.width, height: dims.height } }],
        { compress: IMAGE_QUALITY, format: SaveFormat.WEBP || SaveFormat.JPEG });
}

/**
 * resizeImageAsset(asset, { manipulator } = {})
 * asset: expo-image-picker asset { uri, width, height, fileSize, mimeType }
 * -> { ok, main:{uri,width,height}|null, thumb, degraded, error }
 * Fail closed on reject plans (oversize/SVG); degraded (not ok) when
 * the native module is absent so callers cannot claim WebP happened.
 */
export async function resizeImageAsset(asset, { manipulator } = {}) {
    const a = asset || {};
    const plan = planImage({ width: a.width, height: a.height,
        size: a.fileSize, type: a.mimeType });
    if (plan.action === "reject") {
        return { ok: false, main: null, thumb: null, degraded: false, error: plan.reason };
    }
    if (!a.uri || !plan.main) {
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
        const main = await encodeOne(mod, a.uri, plan.main);
        const thumb = plan.thumb ? await encodeOne(mod, a.uri, plan.thumb) : null;
        if (!main?.uri) throw new Error("encode_failed");
        return { ok: true, degraded: false, error: null,
            main: { uri: main.uri, width: main.width ?? plan.main.width,
                height: main.height ?? plan.main.height },
            thumb: thumb?.uri ? { uri: thumb.uri,
                width: thumb.width ?? plan.thumb.width,
                height: thumb.height ?? plan.thumb.height } : null };
    } catch (_) {
        return { ok: false, main: null, thumb: null, degraded: false,
            error: "image_unreadable" };
    }
}
