// Cloudinary image transform injector.
// Adds f_auto,q_auto,dpr_auto + optional width/height so the CDN serves the
// smallest modern format (AVIF/WebP) at the right size for the device.
// Non-Cloudinary URLs are returned untouched, so external/static images keep working.

const CLOUDINARY_HOST = "res.cloudinary.com";

// Mirror mobile/src/imageUrl.js: only the exact https Cloudinary host
// is transformed. A substring host check also matched spoofed hosts
// (res.cloudinary.com.evil.example, notres.cloudinary.com) and plain
// http, rewriting URLs this module does not own. Malformed option
// values (bool/string/NaN/Infinity/negative/huge dims, free-form
// crop/dpr) must never reach the transform segment: w_Infinity,
// w_-5, w_1 (from true) and c_fill/w_9999 (slash injection) all
// produced broken or attacker-shaped Cloudinary URLs.
const _TRANSFORM_SEG = /^[a-z]{1,3}_[^/]+$/;
const _CROP_MODES = new Set([
    "fill", "fit", "limit", "scale", "crop", "thumb", "pad",
    "lfill", "lpad", "mfit", "mpad", "fill_pad",
    "imagga_crop", "imagga_scale",
]);
const _MAX_DIM = 4000;
// A delivery URL longer than this is not a real asset URL; never
// parse/transform/re-emit it into src/srcset. Width lists are
// caller-shaped, so their scan is bounded too.
const _MAX_URL = 4096;
const _MAX_WIDTH_SCAN = 64;

// Guarded option read: opts/widths with throwing getters degrade to
// defaults instead of crashing image rendering.
function _field(obj, key) {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
}

function _cloudinaryUrl(url) {
    if (typeof url !== "string" || url.length > _MAX_URL) return null;
    try {
        const u = new URL(url);
        // Exact https host only; a nonstandard port is not the CDN.
        // Embedded credentials are stripped in _splice so they never
        // reach a transformed src/srcset.
        return u.protocol === "https:" && u.hostname === CLOUDINARY_HOST
            && !u.port
            ? u : null;
    } catch {
        return null;
    }
}

// Locate the delivery "/upload/" segment by position, not by first
// substring: a cloud literally named "upload"
// (/upload/image/upload/sample.jpg) used to get the transform spliced
// after the cloud name, and a signed segment (s--...--) must never be
// preceded by a transform or the signature stops matching.
function _uploadInfo(u) {
    const parts = u.pathname.split("/");
    let offset = 0;
    const segments = parts.map((part) => {
        const seg = { part, start: offset };
        offset += part.length + 1;
        return seg;
    }).filter((seg) => seg.part);
    // Prefer the canonical /<cloud>/<resource>/upload/ position; fall
    // back to /<cloud>/upload/ only when no canonical segment exists.
    const order = segments.map((_, i) => i)
        .sort((a, b) => (a >= 2 ? 0 : 1) - (b >= 2 ? 0 : 1) || a - b);
    for (const i of order) {
        if (i >= segments.length - 1) continue;
        if (segments[i].part !== "upload" || i < 1) continue;
        const next = segments[i + 1];
        return {
            next: next.part,
            insertAt: segments[i].start + "upload/".length,
            signed: /^s--[^/]+--$/.test(next.part),
        };
    }
    return null;
}

function _uploadSegment(u) {
    const info = _uploadInfo(u);
    return info ? info.next : null;
}

// Credentials embedded in a Cloudinary URL must not reach src/srcset
// even when the URL is returned untransformed (already transformed,
// signed, or no upload segment); ordinary URLs stay byte-identical.
function _stripCreds(u, url) {
    if (!u.username && !u.password) return url;
    u.username = "";
    u.password = "";
    return u.toString();
}

function _alreadyTransformed(u) {
    const next = _uploadSegment(u);
    return Boolean(next && (next.includes(",")
        || _TRANSFORM_SEG.test(next)));
}

function _cleanDim(value) {
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    const dim = Math.round(value);
    return dim >= 1 ? Math.min(_MAX_DIM, dim) : null;
}

function _cleanDpr(value) {
    // Round to 2dp: raw values produced dpr_1e-7 / dpr_2.555555555,
    // which Cloudinary rejects, breaking the image.
    if (typeof value === "number" && Number.isFinite(value)) {
        const dpr = Math.round(value * 100) / 100;
        if (dpr >= 0.1 && dpr <= 4) return `dpr_${dpr}`;
    }
    return "dpr_auto";
}

function _splice(url, transform) {
    const u = _cloudinaryUrl(url);
    if (!u) return url;
    u.username = "";
    u.password = "";
    const info = _uploadInfo(u);
    if (info && !info.signed) {
        u.pathname = u.pathname.slice(0, info.insertAt)
            + transform + "/" + u.pathname.slice(info.insertAt);
    }
    return u.toString();
}

function _cleanQuality(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
        const q = Math.round(value);
        if (q >= 1 && q <= 100) return `q_${q}`;
    }
    if (typeof value === "string"
        && /^auto(?::(?:low|eco|good|best))?$/.test(value)) {
        return `q_${value}`;
    }
    return "q_auto";
}

/**
 * Insert Cloudinary transforms into an existing delivery URL.
 * @param {string} url  Original image URL.
 * @param {object} opts { w?: number, h?: number, q?: string|number, dpr?: number|"auto", crop?: string }
 */
// S21 data saver: manual toggle, Save-Data, or 2g/3g effective type
// caps width/quality so weak networks download thumbs, not originals.
export function dataSaverActive() {
    try {
        if (localStorage.getItem("hp_data_saver") === "1") return true;
        const c = navigator.connection;
        if (c && (c.saveData === true || ["slow-2g", "2g", "3g"].includes(c.effectiveType))) return true;
    } catch (_) {}
    return false;
}
export function optimizeImage(url, opts = {}) {
    if (!url || typeof url !== "string") return url;
    const u = _cloudinaryUrl(url);
    if (!u) return url;
    // Avoid double-transforming any already-transformed delivery URL,
    // not only f_auto/q_auto ones (w_100/... was transformed twice),
    // and never transform a signed URL.
    const info = _uploadInfo(u);
    if (_alreadyTransformed(u) || !info || info.signed) return _stripCreds(u, url);
    const options = opts && typeof opts === "object" ? opts : {};
    const saver = dataSaverActive();
    let w = _cleanDim(_field(options, "w"));
    if (saver) w = Math.min(w || 400, 400);
    const h = _cleanDim(_field(options, "h"));
    const crop = _field(options, "crop");
    // The documented q option was silently ignored (always q_auto).
    const parts = ["f_auto", saver && !_field(options, "q") ? "q_auto:low" : _cleanQuality(_field(options, "q"))];
    // dpr_auto lets Cloudinary pick the right resolution for retina/2x/3x displays.
    parts.push(saver ? "dpr_1" : _cleanDpr(_field(options, "dpr")));
    if (w) parts.push(`w_${w}`);
    if (h) parts.push(`h_${h}`);
    if (typeof crop === "string" && _CROP_MODES.has(crop)) {
        parts.push(`c_${crop}`);
    } else if (w || h) parts.push("c_fill");
    return _splice(url, parts.join(","));
}

/**
 * Tiny Low-Quality Image Placeholder (LQIP) for progressive loading.
 * Returns a ~20px wide, blurred, low-quality variant of the same Cloudinary asset.
 * Use as `style.backgroundImage` while the real image streams in.
 */
export function lqipUrl(url) {
    if (!url || typeof url !== "string") return url;
    const u = _cloudinaryUrl(url);
    if (!u) return url;
    const info = _uploadInfo(u);
    if (!info || info.signed) return _stripCreds(u, url);
    // Same no-double-transform rule as optimizeImage: splicing LQIP
    // before an existing w_100/... chained two transforms.
    if (_alreadyTransformed(u)) return _stripCreds(u, url);
    return _splice(url, "f_auto,q_10,w_24,e_blur:800");
}

/**
 * Build a `srcset` string for a Cloudinary image at multiple widths.
 * Lets the browser pick the smallest acceptable variant per viewport.
 *
 * Non-Cloudinary URLs cannot be resized, so they return undefined
 * (no srcset) instead of repeating the same URL with fake width
 * descriptors the browser would trust. Commas inside the Cloudinary
 * transform segment are safe unencoded: the srcset parser collects
 * each URL up to whitespace before looking for the descriptor, so
 * only a space (encoded below) could split a candidate early.
 */
export function buildSrcSet(url, widths = [320, 480, 768, 1024]) {
    if (!url || typeof url !== "string") return undefined;
    const u = _cloudinaryUrl(url);
    // Without an /upload/ segment optimizeImage cannot resize, so a
    // srcset would repeat one URL under fake width descriptors. The
    // same holds for an already-transformed URL: optimizeImage
    // returns it untouched, so every candidate would be that one
    // fixed-size image mislabelled with each requested width.
    if (!u) return undefined;
    const info = _uploadInfo(u);
    if (!info || info.signed || _alreadyTransformed(u)) return undefined;
    // Array.isArray throws on a revoked Proxy, and a Proxy length
    // getter can throw too; both degrade to the default widths.
    let isList = false;
    try { isList = Array.isArray(widths); } catch (_) { isList = false; }
    const list = isList ? widths : [320, 480, 768, 1024];
    const rawLength = _field(list, "length");
    const length = typeof rawLength === "number" && Number.isFinite(rawLength)
        ? Math.max(0, Math.floor(rawLength)) : 0;
    const scanned = [];
    for (let i = 0; i < Math.min(length, _MAX_WIDTH_SCAN); i++) {
        scanned.push(_cleanDim(_field(list, i)));
    }
    const clean = [...new Set(scanned.filter(Boolean))].slice(0, 12);
    if (!clean.length) return undefined;
    return clean
        .map((w) => `${optimizeImage(url, { w }).replace(/ /g, "%20")} ${w}w`)
        .join(", ");
}
