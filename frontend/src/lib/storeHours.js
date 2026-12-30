// U-005 unified store hours + store image crop (web/mobile twin —
// keep byte-identical: frontend/src/lib/storeHours.js =
// mobile/src/storeHours.js).
// One schema everywhere (Workers groupa.mjs normalizeBusinessHours,
// legacy backend _normalize_business_hours, mobile storeHours.js):
// flat sat..fri days {closed, open, close} strict HH:MM, close <=
// open = overnight, open === close invalid, optional note <=200.
// Legacy {text} reads as the note. Editor state keeps a `configured`
// flag per day so untouched days are never serialized as fake
// closed/open days.

export const STORE_DAYS = [
    { key: "sat", label: "السبت" }, // i18n-data: t()/tr() key
    { key: "sun", label: "الأحد" }, // i18n-data: t()/tr() key
    { key: "mon", label: "الاثنين" }, // i18n-data: t()/tr() key
    { key: "tue", label: "الثلاثاء" }, // i18n-data: t()/tr() key
    { key: "wed", label: "الأربعاء" }, // i18n-data: t()/tr() key
    { key: "thu", label: "الخميس" }, // i18n-data: t()/tr() key
    { key: "fri", label: "الجمعة" }, // i18n-data: t()/tr() key
];
const DAY_KEYS = STORE_DAYS.map((d) => d.key);
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isStoreTime = (v) => typeof v === "string" && TIME_RE.test(v);
// Legacy H:MM reads padded; writes stay strict HH:MM.
const padTime = (v) => (typeof v === "string"
    && /^([01]?\d|2[0-3]):[0-5]\d$/.test(v) ? v.padStart(5, "0") : null);

const isRecord = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const safeNote = (v) => (typeof v === "string" ? v.trim().slice(0, 200) : "");

function emptyDay() {
    return { configured: false, closed: false, open: "09:00", close: "22:00" };
}

/** Raw API business_hours -> editor state {days:{sat..fri}, note}. */
export function normalizeStoreHours(raw) {
    const days = {};
    for (const key of DAY_KEYS) days[key] = emptyDay();
    let note = "";
    if (isRecord(raw)) {
        for (const key of DAY_KEYS) {
            const entry = raw[key];
            if (!isRecord(entry)) continue;
            if (entry.closed === true) {
                days[key] = { ...emptyDay(), configured: true, closed: true };
            } else if (padTime(entry.open) && padTime(entry.close)
                && padTime(entry.open) !== padTime(entry.close)) {
                days[key] = {
                    configured: true, closed: false,
                    open: padTime(entry.open), close: padTime(entry.close),
                };
            }
        }
        note = safeNote(raw.note) || safeNote(raw.text);
    } else if (typeof raw === "string") {
        note = safeNote(raw);
    }
    return { days, note };
}

/** Editor state -> API payload (configured days + note only). */
export function serializeStoreHours(state) {
    const out = {};
    const days = isRecord(state) && isRecord(state.days) ? state.days : {};
    for (const key of DAY_KEYS) {
        const day = days[key];
        if (!isRecord(day) || day.configured !== true) continue;
        if (day.closed === true) out[key] = { closed: true };
        else if (isStoreTime(day.open) && isStoreTime(day.close)
            && day.open !== day.close) {
            out[key] = { closed: false, open: day.open, close: day.close };
        }
    }
    const note = safeNote(isRecord(state) ? state.note : "");
    if (note) out.note = note;
    return out;
}

/** Day keys whose configured open/close cannot be saved. */
export function invalidStoreDays(state) {
    const bad = [];
    const days = isRecord(state) && isRecord(state.days) ? state.days : {};
    for (const key of DAY_KEYS) {
        const day = days[key];
        if (!isRecord(day) || day.configured !== true || day.closed === true) {
            continue;
        }
        if (!isStoreTime(day.open) || !isStoreTime(day.close)
            || day.open === day.close) bad.push(key);
    }
    return bad;
}

/** Display rows for configured days only, sat..fri order. */
export function storeHoursRows(raw) {
    const { days, note } = normalizeStoreHours(raw);
    const rows = STORE_DAYS
        .filter(({ key }) => days[key].configured)
        .map(({ key, label }) => ({ key, label, ...days[key] }));
    return { rows, note };
}

const JS_DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const toMinutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/**
 * Open-now from the unified schema, overnight aware (yesterday's
 * 18:00-02:00 still covers 01:00 today). Returns null when no day
 * is configured (unknown — never a fabricated closed/open claim).
 */
export function isStoreOpenNow(raw, now = new Date()) {
    const { days } = normalizeStoreHours(raw);
    if (!DAY_KEYS.some((k) => days[k].configured)) return null;
    const date = now instanceof Date && !Number.isNaN(now.getTime())
        ? now : new Date();
    const mins = date.getHours() * 60 + date.getMinutes();
    const today = days[JS_DAY_KEYS[date.getDay()]];
    if (today.configured && !today.closed) {
        const open = toMinutes(today.open);
        const close = toMinutes(today.close);
        if (close > open && mins >= open && mins < close) return true;
        if (close < open && mins >= open) return true; // into tomorrow
    }
    const yesterday = days[JS_DAY_KEYS[(date.getDay() + 6) % 7]];
    if (yesterday.configured && !yesterday.closed) {
        const open = toMinutes(yesterday.open);
        const close = toMinutes(yesterday.close);
        if (close < open && mins < close) return true;
    }
    return false;
}

// --- Store logo/cover crop -------------------------------------------------
// Logo renders square (96px, rounded-3xl); cover is a wide banner
// (~1024x208). Crop to those aspects on-device before the signed
// upload so the stored asset is already framed, EXIF-free (canvas
// re-encode), and bounded.
export const STORE_IMAGE_SPECS = {
    logo: { aspect: 1, outWidth: 512, outHeight: 512 },
    cover: { aspect: 3, outWidth: 1500, outHeight: 500 },
};

/**
 * Source crop rectangle for aspect + zoom (>=1) + pan (0..1 focal
 * point). Pure/clamped: always inside the source, exact aspect.
 */
export function cropRect(srcWidth, srcHeight, aspect, zoom = 1,
    panX = 0.5, panY = 0.5) {
    const w = Number(srcWidth);
    const h = Number(srcHeight);
    const a = Number(aspect);
    if (!Number.isFinite(w) || !Number.isFinite(h) || !Number.isFinite(a)
        || w <= 0 || h <= 0 || a <= 0) return null;
    const z = Number.isFinite(Number(zoom))
        ? Math.min(4, Math.max(1, Number(zoom))) : 1;
    const px = Number.isFinite(Number(panX))
        ? Math.min(1, Math.max(0, Number(panX))) : 0.5;
    const py = Number.isFinite(Number(panY))
        ? Math.min(1, Math.max(0, Number(panY))) : 0.5;
    let sw = w;
    let sh = w / a;
    if (sh > h) { sh = h; sw = h * a; }
    sw /= z;
    sh /= z;
    const sx = Math.min(w - sw, Math.max(0, px * w - sw / 2));
    const sy = Math.min(h - sh, Math.max(0, py * h - sh / 2));
    return {
        sx: Math.round(sx), sy: Math.round(sy),
        sw: Math.max(1, Math.round(sw)), sh: Math.max(1, Math.round(sh)),
    };
}
