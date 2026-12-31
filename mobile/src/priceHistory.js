// Listing price-history contract + chart geometry (web/mobile twin:
// frontend/src/lib/priceHistory.js and mobile/src/priceHistory.js must
// stay byte-identical; both test suites assert it).
//
// Consumes GET /api/listings/:id/price-history:
//   { points: [{ price_minor, recorded_at }], first_minor,
//     lowest_minor, current_minor, change_pct, currency_code }
// The panel renders ONLY with >= 2 valid points; a failed request, a
// malformed payload or a single point hides it entirely (no skeleton,
// no error copy on the detail page). Amounts stay in minor units here;
// components convert with the currency exponent (KWD/BHD/OMR = 3).

export const PRICE_HISTORY_LABEL_KEYS = Object.freeze([
    "سجل سعر الإعلان", // i18n-data: tr()/t() key, translated in dictionary
    "أول سعر معلن", // i18n-data: tr()/t() key
    "أدنى سعر وصل إليه الإعلان", // i18n-data: tr()/t() key
    "السعر الحالي", // i18n-data: tr()/t() key
    "انخفض السعر بنسبة {pct} منذ أول سعر معلن", // i18n-data: tr()/t() key
    "ارتفع السعر بنسبة {pct} منذ أول سعر معلن", // i18n-data: tr()/t() key
    "لم يتغيّر السعر منذ أول سعر معلن", // i18n-data: tr()/t() key
    "رسم بياني يوضح تغيّر سعر الإعلان عبر الزمن", // i18n-data: tr()/t() key
    "بدأ السعر بـ {first}، وأدنى سعر {lowest}، والسعر الحالي {current}", // i18n-data: tr()/t() key
]);

// Display symbols for the supported markets (mirror of web
// lib/currency.js CODE_TO_SYMBOL; unknown codes display as the code
// itself, never as another country's currency).
const CODE_TO_SYMBOL = Object.freeze({
    SAR: "ر.س", // i18n-data: currency symbol
    AED: "د.إ", // i18n-data: currency symbol
    KWD: "د.ك", // i18n-data: currency symbol
    QAR: "ر.ق", // i18n-data: currency symbol
    BHD: "د.ب", // i18n-data: currency symbol
    OMR: "ر.ع", // i18n-data: currency symbol
    EGP: "ج.م", // i18n-data: currency symbol
});

export function currencySymbolFor(code) {
    if (typeof code !== "string") return "";
    const upper = code.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(upper)) return "";
    return Object.prototype.hasOwnProperty.call(CODE_TO_SYMBOL, upper)
        ? CODE_TO_SYMBOL[upper] : upper;
}

const MAX_POINTS = 240;
const MAX_MINOR = 1e15;

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeGet = (o, k) => { try { return o?.[k]; } catch { return undefined; } };

// Minor amount: a finite number or plain digit string, 0..1e15.
// Booleans/objects/hex strings never coerce into a price.
function minorOf(v) {
    let n = null;
    if (typeof v === "number") n = v;
    else if (typeof v === "string" && /^\d{1,15}$/.test(v.trim())) n = Number(v.trim());
    if (n === null || !Number.isFinite(n) || n < 0 || n > MAX_MINOR) return null;
    return Math.round(n);
}

function timeOf(v) {
    if (typeof v !== "string" || v.length > 64) return null;
    const t = Date.parse(v.trim());
    if (!Number.isFinite(t)) return null;
    const year = new Date(t).getUTCFullYear();
    return year >= 2000 && year <= 2100 ? t : null;
}

function pctOf(v) {
    const n = typeof v === "number" ? v
        : typeof v === "string" && /^-?\d{1,7}(\.\d{1,4})?$/.test(v.trim())
            ? Number(v.trim()) : null;
    if (n === null || !Number.isFinite(n) || Math.abs(n) > 100000) return null;
    return Math.round(n * 10) / 10;
}

// Evenly sample an over-long series, always keeping first, last and
// the lowest point so the chart and the "lowest" stat stay honest.
function downsample(points) {
    if (points.length <= MAX_POINTS) return points;
    const keep = new Set([0, points.length - 1]);
    let lowestIdx = 0;
    points.forEach((p, i) => { if (p.priceMinor < points[lowestIdx].priceMinor) lowestIdx = i; });
    keep.add(lowestIdx);
    const step = (points.length - 1) / (MAX_POINTS - 1);
    for (let i = 0; i < MAX_POINTS; i += 1) keep.add(Math.round(i * step));
    return [...keep].sort((a, b) => a - b).map((i) => points[i]);
}

/**
 * Normalize the endpoint payload, or null when the panel must hide
 * (malformed payload, < 2 valid points, all-zero prices).
 * Server summary fields win when valid; points are the fallback and
 * always bound the lowest stat from above.
 */
export function normalizePriceHistory(data) {
    if (!isRecord(data)) return null;
    const rawPoints = safeGet(data, "points");
    if (!Array.isArray(rawPoints)) return null;
    const byTime = new Map();
    for (const raw of rawPoints.slice(0, 5000)) {
        if (!isRecord(raw)) continue;
        const priceMinor = minorOf(safeGet(raw, "price_minor"));
        const recordedAt = timeOf(safeGet(raw, "recorded_at"));
        if (priceMinor === null || recordedAt === null) continue;
        byTime.set(recordedAt, { priceMinor, recordedAt }); // last wins per instant
    }
    const sorted = [...byTime.values()].sort((a, b) => a.recordedAt - b.recordedAt);
    if (sorted.length < 2) return null;
    if (!sorted.some((p) => p.priceMinor > 0)) return null;
    const points = downsample(sorted);

    const pointsLowest = Math.min(...sorted.map((p) => p.priceMinor));
    const serverLowest = minorOf(safeGet(data, "lowest_minor")) ?? minorOf(safeGet(data, "lowest_price_minor"));
    const lowestMinor = serverLowest === null
        ? pointsLowest : Math.min(serverLowest, pointsLowest);
    const firstMinor = minorOf(safeGet(data, "first_minor")) ?? minorOf(safeGet(data, "first_price_minor")) ?? sorted[0].priceMinor;
    const currentMinor = minorOf(safeGet(data, "current_minor")) ?? minorOf(safeGet(data, "current_price_minor"))
        ?? sorted[sorted.length - 1].priceMinor;

    let changePct = pctOf(safeGet(data, "change_pct")) ?? pctOf(safeGet(data, "change_percent"));
    if (changePct === null && firstMinor > 0) {
        changePct = Math.round(((currentMinor - firstMinor) / firstMinor) * 1000) / 10;
    }
    const direction = changePct === null ? null
        : changePct < 0 ? "down" : changePct > 0 ? "up" : "flat";

    const rawCode = safeGet(data, "currency_code");
    const currencyCode = typeof rawCode === "string"
        && /^[A-Za-z]{3}$/.test(rawCode.trim())
        ? rawCode.trim().toUpperCase() : null;

    return {
        points,
        firstMinor,
        lowestMinor,
        currentMinor,
        changePct,
        direction,
        currencyCode,
        firstAt: sorted[0].recordedAt,
        lastAt: sorted[sorted.length - 1].recordedAt,
    };
}

/** "12.5" / "20" — absolute percent, Latin digits, no trailing .0. */
export function formatChangePct(changePct) {
    if (typeof changePct !== "number" || !Number.isFinite(changePct)) return "";
    const abs = Math.abs(Math.round(changePct * 10) / 10);
    return Number.isInteger(abs) ? String(abs) : abs.toFixed(1);
}

/** Fill {name} placeholders; unknown placeholders stay visible. */
export function fillTemplate(template, values) {
    if (typeof template !== "string") return "";
    if (!isRecord(values)) return template;
    return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (whole, key) => {
        const v = safeGet(values, key);
        return v === undefined || v === null ? whole : String(v);
    });
}

/**
 * SVG polyline geometry for the normalized points. X is time-scaled
 * (index-scaled when every instant is equal, which normalization
 * already prevents), Y is price-scaled with headroom; a flat series
 * draws at mid-height. `rtl` mirrors X so the oldest point sits at
 * the reading-start side.
 */
export function chartGeometry(points, width = 320, height = 96, pad = 6, rtl = false) {
    const list = Array.isArray(points) ? points.filter((p) => isRecord(p)
        && Number.isFinite(p.priceMinor) && Number.isFinite(p.recordedAt)) : [];
    const w = Number.isFinite(width) && width > 0 ? width : 320;
    const h = Number.isFinite(height) && height > 0 ? height : 96;
    const p = Number.isFinite(pad) && pad >= 0 && pad * 2 < Math.min(w, h) ? pad : 6;
    if (list.length < 2) return { coords: [], linePoints: "", areaPoints: "" };
    const prices = list.map((pt) => pt.priceMinor);
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    const span = max - min;
    const t0 = list[0].recordedAt;
    const tSpan = list[list.length - 1].recordedAt - t0;
    const round2 = (n) => Math.round(n * 100) / 100;
    const coords = list.map((pt, i) => {
        const xRatio = tSpan > 0 ? (pt.recordedAt - t0) / tSpan : i / (list.length - 1);
        let x = p + xRatio * (w - p * 2);
        if (rtl) x = w - x;
        const y = span > 0
            ? p + (1 - (pt.priceMinor - min) / span) * (h - p * 2)
            : h / 2;
        return { x: round2(x), y: round2(y), priceMinor: pt.priceMinor, recordedAt: pt.recordedAt };
    });
    const linePoints = coords.map((c) => `${c.x},${c.y}`).join(" ");
    const first = coords[0];
    const last = coords[coords.length - 1];
    const areaPoints = `${linePoints} ${last.x},${h - p} ${first.x},${h - p}`;
    let lowestCoord = coords[0];
    coords.forEach((c) => { if (c.priceMinor < lowestCoord.priceMinor) lowestCoord = c; });
    return { coords, linePoints, areaPoints, lowestCoord, width: w, height: h, pad: p };
}
