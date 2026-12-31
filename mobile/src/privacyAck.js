// U-038 privacy_ack client contract (mobile mirror of
// frontend/src/lib/privacyAck.js). The server runs a classical face/plate
// heuristic on the decoded autofill photo BEFORE any external AI
// provider call; detected regions answer 422
// privacy_regions_detected with privacy_check {faces, plates} and
// the photo is NOT sent. The seller may blur/crop, post manually
// for free, or explicitly acknowledge and resend the same payload
// with privacy_ack: true. Heuristic warning, never a guarantee
// that a photo without a warning contains no face/plate.

function recOf(v) {
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}

function countOf(v) {
    return Array.isArray(v) ? Math.min(v.length, 999) : 0;
}

// Parse an axios-style error (or a bare response body) into
// { faces, plates } when it is the privacy gate, else null.
// Fail-closed: anything malformed is not treated as an ack prompt,
// and counts are derived from array lengths only -- region
// coordinates from the server are never rendered or trusted.
export function privacyRegionsOf(error) {
    try {
        const response = recOf(recOf(error).response);
        const body = Object.keys(recOf(response.data)).length
            ? recOf(response.data) : recOf(error);
        const status = typeof response.status === "number"
            ? response.status : null;
        const code = typeof body.code === "string" ? body.code
            : typeof recOf(body.error).code === "string"
                ? recOf(body.error).code
                : typeof body.detail === "string" ? body.detail : "";
        if (code !== "privacy_regions_detected") return null;
        if (status !== null && status !== 422) return null;
        const check = recOf(body.privacy_check);
        const faces = countOf(check.faces);
        const plates = countOf(check.plates);
        if (!faces && !plates) return null;
        return { faces, plates };
    } catch (_) {
        return null;
    }
}

// OCR possession gate: when the owner requires OCR the server
// answers an honest 501 possession_ocr_provider until a provider
// is wired server-side. The client cannot OCR the photo itself
// and must say so instead of a generic failure or a fake badge.
export function isOcrProviderUnavailable(error) {
    try {
        const response = recOf(recOf(error).response);
        const body = recOf(response.data);
        const code = typeof body.code === "string" ? body.code
            : typeof recOf(body.error).code === "string"
                ? recOf(body.error).code
                : typeof body.detail === "string" ? body.detail : "";
        const feature = typeof body.feature === "string"
            ? body.feature : "";
        return response.status === 501
            && (code === "possession_ocr_provider"
                || feature === "possession_ocr_provider"
                || code === "not_implemented"
                    && feature === "possession_ocr_provider");
    } catch (_) {
        return false;
    }
}
