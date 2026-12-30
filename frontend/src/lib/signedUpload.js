// Signed direct-to-R2 upload (web): intent -> presigned PUT -> complete.
//
// The Workers API refuses multipart bytes (415
// media_upload_requires_presigned): bytes go from the browser straight
// to R2 with a short-lived signed PUT that binds content-type and
// content-length, then /complete verifies the landed object before
// the media row turns ready. Every web upload site (listing photos /
// video / 3D model, chat image / voice, CV, possession photo) goes
// through here so the flow cannot drift per page.
//
// Kinds mirror workers/src/media.mjs: image | video | audio |
// document. The declared size/type must match the PUT exactly, so
// they are read from the File itself, never from caller guesses.

const THUMB_MAX_BYTES = 1024 * 1024; // workers MEDIA_CAPS.thumbMaxBytes

const MIME_ALIASES = {
    "image/jpg": "image/jpeg",
    "audio/m4a": "audio/mp4",
    "audio/x-m4a": "audio/mp4",
};

/** Strip codec parameters and fold known aliases to the signed type. */
export function normalizeSignedMime(raw) {
    if (typeof raw !== "string") return "";
    const base = raw.split(";")[0].trim().toLowerCase();
    return MIME_ALIASES[base] || base;
}

function positiveInt(v) {
    return typeof v === "number" && Number.isFinite(v) && v > 0
        ? Math.floor(v) : null;
}

/**
 * Pure intent body builder (unit-tested). Returns null when the file
 * shape cannot be signed (no size / no type) so callers fail closed
 * instead of posting a malformed intent. An over-cap or non-image
 * thumbnail is dropped, never allowed to sink the main upload.
 */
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
    try {
        if (typeof crypto !== "undefined"
            && typeof crypto.randomUUID === "function") {
            return crypto.randomUUID();
        }
    } catch (_) { /* fall through */ }
    return `up-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function putSigned(upload, file, onProgress) {
    return new Promise((resolve, reject) => {
        if (!upload || typeof upload.url !== "string"
            || !upload.url.startsWith("https://")) {
            reject(new Error("upload_failed"));
            return;
        }
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", upload.url);
        // content-length is a forbidden header: the browser sends the
        // File's real length, which is exactly the signed length.
        const type = upload.headers
            && typeof upload.headers["content-type"] === "string"
            ? upload.headers["content-type"] : file.type;
        if (type) xhr.setRequestHeader("Content-Type", type);
        xhr.timeout = 300000;
        if (typeof onProgress === "function" && xhr.upload) {
            xhr.upload.onprogress = (e) => {
                try {
                    if (e.lengthComputable && e.total > 0) {
                        onProgress(Math.min(100, Math.max(0,
                            Math.round((e.loaded / e.total) * 100))));
                    }
                } catch (_) { /* progress is best-effort */ }
            };
        }
        xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) resolve();
            else reject(new Error("upload_failed"));
        };
        xhr.onerror = () => reject(new Error("network"));
        xhr.ontimeout = () => reject(new Error("network"));
        xhr.send(file);
    });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Upload one File through the signed flow.
 * opts: { api, file, kind, scope, mimeType?, thumbFile?, width?,
 *         height?, thumbWidth?, thumbHeight?, durationMs?, dhash?,
 *         onProgress? }
 * Resolves { url, thumb_url, media }; throws Error("upload_failed")
 * (or the API error) on any failure — never a fabricated URL.
 */
export async function uploadSignedFile(opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const { api, file } = o;
    if (!api || typeof api.post !== "function" || !file
        || typeof file !== "object"
        || !(typeof file.size === "number" && file.size > 0)) {
        throw new Error("upload_failed");
    }
    const thumbFile = o.thumbFile && typeof o.thumbFile === "object"
        && typeof o.thumbFile.size === "number" && o.thumbFile.size > 0
        ? o.thumbFile : null;
    const body = signedIntentBody({
        kind: o.kind,
        scope: o.scope,
        mimeType: o.mimeType || file.type,
        sizeBytes: file.size,
        width: o.width,
        height: o.height,
        durationMs: o.durationMs,
        thumbMimeType: thumbFile ? thumbFile.type : "",
        thumbSizeBytes: thumbFile ? thumbFile.size : null,
        thumbWidth: o.thumbWidth,
        thumbHeight: o.thumbHeight,
        idempotencyKey: newIdempotencyKey(),
    });
    if (!body) throw new Error("upload_failed");
    const { data: intent } = await api.post("/media/upload/intent", body);
    const media = intent && typeof intent === "object" ? intent.media : null;
    if (!media || typeof media.id !== "string") {
        throw new Error("upload_failed");
    }
    // Idempotent replay of an already-ready upload.
    if (!intent.upload && typeof media.url === "string" && media.url) {
        return { url: media.url, thumb_url: media.thumb_url || null, media };
    }
    await putSigned(intent.upload, file, o.onProgress);
    if (body.thumb && thumbFile && intent.thumb_upload) {
        await putSigned(intent.thumb_upload, thumbFile, null);
    }
    // Completion verifies landed size/type server-side; a 409
    // upload_not_found right after the PUT is retryable (the object
    // may not be visible to head() yet), anything else surfaces.
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            const completeBody = { media_id: media.id };
            if (typeof o.dhash === "string" && o.dhash) {
                completeBody.dhash = o.dhash;
            }
            const { data } = await api.post(
                "/media/upload/complete", completeBody);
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
