// Signed direct-to-R2 upload (mobile): intent -> presigned PUT ->
// complete. Mirror of frontend/src/lib/signedUpload.js for React
// Native: the Workers API refuses multipart bytes (415
// media_upload_requires_presigned), so the device PUTs straight to
// R2 with a short-lived signed URL binding content-type and
// content-length, then /complete verifies the landed object.
//
// The declared size must match the PUT byte-for-byte, so the file is
// read as a Blob first and its real size is declared (picker
// fileSize metadata is not trusted for the signature). Kinds mirror
// workers/src/media.mjs: image | video | audio | document.

const THUMB_MAX_BYTES = 1024 * 1024; // workers MEDIA_CAPS.thumbMaxBytes

const MIME_ALIASES = {
    "image/jpg": "image/jpeg",
    "audio/m4a": "audio/mp4",
    "audio/x-m4a": "audio/mp4",
};

export function normalizeSignedMime(raw) {
    if (typeof raw !== "string") return "";
    const base = raw.split(";")[0].trim().toLowerCase();
    return MIME_ALIASES[base] || base;
}

function positiveInt(v) {
    return typeof v === "number" && Number.isFinite(v) && v > 0
        ? Math.floor(v) : null;
}

/** Pure intent body builder; null = cannot sign, fail closed. */
export function signedIntentBody(opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const kind = ["image", "video", "audio", "document"].includes(o.kind)
        ? o.kind : null;
    const scope = ["listing", "chat", "avatar", "story", "store"].includes(o.scope)
        ? o.scope : null;
    const size = positiveInt(o.sizeBytes);
    const mime = normalizeSignedMime(o.mimeType);
    if (!kind || !scope || !size || !mime) return null;
    const body = {
        kind,
        scope,
        mime_type: mime,
        size_bytes: size,
        idempotency_key: typeof o.idempotencyKey === "string"
            && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(o.idempotencyKey)
            ? o.idempotencyKey : undefined,
    };
    if (kind === "image" || kind === "video") {
        const width = positiveInt(o.width);
        const height = positiveInt(o.height);
        if (width) body.width = width;
        if (height) body.height = height;
    }
    if (kind === "video" || kind === "audio") {
        const duration = positiveInt(o.durationMs);
        if (duration) body.duration_ms = duration;
    }
    const thumbSize = positiveInt(o.thumbSizeBytes);
    const thumbMime = normalizeSignedMime(o.thumbMimeType);
    if ((kind === "image" || kind === "video") && thumbSize
        && thumbSize <= THUMB_MAX_BYTES
        && ["image/jpeg", "image/png", "image/webp"].includes(thumbMime)) {
        body.thumb = { mime_type: thumbMime, size_bytes: thumbSize };
        const tw = positiveInt(o.thumbWidth);
        const th = positiveInt(o.thumbHeight);
        if (tw && tw <= 800) body.thumb.width = tw;
        if (th && th <= 800) body.thumb.height = th;
    }
    return body;
}

function newIdempotencyKey() {
    return `up-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

async function blobOf(uri) {
    const res = await fetch(uri);
    if (!res || typeof res.blob !== "function") {
        throw new Error("upload_failed");
    }
    const blob = await res.blob();
    if (!blob || !(typeof blob.size === "number" && blob.size > 0)) {
        throw new Error("upload_failed");
    }
    return blob;
}

async function putSigned(upload, blob, mimeType) {
    if (!upload || typeof upload.url !== "string"
        || !upload.url.startsWith("https://")) {
        throw new Error("upload_failed");
    }
    const type = upload.headers
        && typeof upload.headers["content-type"] === "string"
        ? upload.headers["content-type"] : mimeType;
    const res = await fetch(upload.url, {
        method: "PUT",
        headers: type ? { "Content-Type": type } : {},
        body: blob,
    });
    if (!res || !(res.status >= 200 && res.status < 300)) {
        throw new Error("upload_failed");
    }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Upload one local file through the signed flow.
 * opts: { api, uri, kind, scope, mimeType, thumbUri?, thumbMimeType?,
 *         width?, height?, thumbWidth?, thumbHeight?, durationMs?,
 *         dhash? }
 * Resolves { url, thumb_url, media }; throws on any failure.
 */
export async function uploadSignedUri(opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const { api, uri } = o;
    if (!api || typeof api.post !== "function"
        || typeof uri !== "string" || !uri) {
        throw new Error("upload_failed");
    }
    const blob = await blobOf(uri);
    let thumbBlob = null;
    if (typeof o.thumbUri === "string" && o.thumbUri) {
        try { thumbBlob = await blobOf(o.thumbUri); } catch (_) {
            thumbBlob = null; // thumbnail is best-effort
        }
    }
    const body = signedIntentBody({
        kind: o.kind,
        scope: o.scope,
        mimeType: o.mimeType,
        sizeBytes: blob.size,
        width: o.width,
        height: o.height,
        durationMs: o.durationMs,
        thumbMimeType: o.thumbMimeType || "image/webp",
        thumbSizeBytes: thumbBlob ? thumbBlob.size : null,
        thumbWidth: o.thumbWidth,
        thumbHeight: o.thumbHeight,
        idempotencyKey: newIdempotencyKey(),
    });
    if (!body) throw new Error("upload_failed");
    const { data: intent } = await api.post("/media/upload/intent", body,
        { timeout: 60000 });
    const media = intent && typeof intent === "object" ? intent.media : null;
    if (!media || typeof media.id !== "string") {
        throw new Error("upload_failed");
    }
    if (!intent.upload && typeof media.url === "string" && media.url) {
        return { url: media.url, thumb_url: media.thumb_url || null, media };
    }
    await putSigned(intent.upload, blob, body.mime_type);
    if (body.thumb && thumbBlob && intent.thumb_upload) {
        await putSigned(intent.thumb_upload, thumbBlob, body.thumb.mime_type);
    }
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            const completeBody = { media_id: media.id };
            if (typeof o.dhash === "string" && o.dhash) {
                completeBody.dhash = o.dhash;
            }
            const { data } = await api.post(
                "/media/upload/complete", completeBody, { timeout: 60000 });
            const ready = data && typeof data === "object" ? data.media : null;
            if (ready && typeof ready.url === "string" && ready.url) {
                return {
                    url: ready.url,
                    thumb_url: ready.thumb_url || null,
                    media: ready,
                };
            }
            throw new Error("upload_failed");
        } catch (err) {
            lastError = err;
            const status = err && err.response ? err.response.status : null;
            const code = err && err.response && err.response.data
                ? err.response.data.code : null;
            if (status !== 409 || code !== "upload_not_found"
                || attempt === 2) throw err;
            await sleep(600 * (attempt + 1));
        }
    }
    throw lastError || new Error("upload_failed");
}
