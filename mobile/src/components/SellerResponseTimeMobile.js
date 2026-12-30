// Seller response time (competitor-gap batch 2, slice C).
//
// Mobile mirror of web components/listings/SellerResponseTime.js:
// median first-reply latency from real chat history via
// GET /sellers/{id}/response-time. Below the backend sample gate the
// bucket is null and this renders nothing — a new seller never gets
// an invented "usually replies within an hour".
//
// Presentational: ListingDetailScreen fetches once and shows it in
// the seller card.
import { View, Text, StyleSheet } from "react-native";
import { MessageCircle } from "lucide-react-native";
import { colors } from "../theme";
import { useI18n } from "../I18nContext";
import { useMoneyFormatter } from "./DecisionNumbersMobile";
import { useThemeMode } from "../ThemeContext";

export const RESPONSE_BUCKET_LABELS = Object.freeze({
    within_hour: "يرد عادة خلال ساعة", // i18n-data: t() key
    same_day: "يرد عادة في نفس اليوم", // i18n-data: t() key
    within_day: "يرد عادة خلال يوم", // i18n-data: t() key
    slower: "يرد عادة بعد أكثر من يوم", // i18n-data: t() key
});

function field(obj, key) {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
}
// Theme colors are read at module load (StyleSheet.create below) and in
// render: a null export or throwing getters must not crash the seller
// card (or the import itself, before any boundary could mount).
function colorOf(key, fallback) {
    const value = field(colors, key);
    return typeof value === "string" && value ? value.slice(0, 64) : fallback;
}

export function allResponseTimeLabelKeys() {
    return Object.values(RESPONSE_BUCKET_LABELS);
}


// Bucket/samples come from the API payload: only an own-key string
// bucket may render a label ("constructor"/"__proto__" previously
// resolved through the label map's prototype and handed t() a
// function/object; ["within_hour"] coerced into a real label), and
// only a positive integer sample count may be printed (true / ["5"]
// / 2.5 / -3 previously displayed as invented conversation counts).
export function responseTimeView(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    // Throwing bucket/samples getters are a malformed payload (render
    // nothing / no count), not a crash for direct callers.
    const rawBucket = field(data, "bucket");
    const bucket = typeof rawBucket === "string" ? rawBucket : "";
    if (!Object.prototype.hasOwnProperty.call(RESPONSE_BUCKET_LABELS, bucket)) return null;
    const raw = field(data, "samples");
    const n = typeof raw === "number" ? raw
        : (typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN);
    const labelKey = RESPONSE_BUCKET_LABELS[bucket];
    if (typeof labelKey !== "string" || !labelKey) return null;
    return {
        labelKey,
        samples: Number.isSafeInteger(n) && n > 0 ? n : null,
    };
}

export function SellerResponseTimeLineMobile({ data } = {}) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    // A missing/throwing i18n or formatter context (provider not yet
    // mounted, malformed value) degrades to the source label / plain
    // number, never a crash of the host listing screen. t/fmt returning
    // a non-string or huge value likewise falls back instead of handing
    // <Text> an object child or an unbounded string.
    let i18n = null;
    try { i18n = useI18n(); } catch (_) { i18n = null; }
    const tRaw = field(i18n, "t");
    const t = (key) => {
        try {
            const value = typeof tRaw === "function" ? tRaw(key) : null;
            return typeof value === "string" && value ? value.slice(0, 500) : key;
        } catch (_) {
            return key;
        }
    };
    let fmtRaw = null;
    try { fmtRaw = useMoneyFormatter(); } catch (_) { fmtRaw = null; }
    const fmt = (n) => {
        try {
            const value = typeof fmtRaw === "function" ? fmtRaw(n) : null;
            return typeof value === "string" && value ? value.slice(0, 64) : String(n);
        } catch (_) {
            return String(n);
        }
    };
    const view = responseTimeView(data);
    if (!view) return null;
    const { labelKey, samples } = view;
    const label = t(labelKey);
    const samplesLabel = samples !== null ? `(${fmt(samples)} ${t("محادثة")})` : "";
    return (
        <View testID="seller-response-time" style={s.row} accessible
            accessibilityLabel={samplesLabel ? `${label} ${samplesLabel}` : label}>
            <MessageCircle size={14} color={colorOf("primaryHover", palette.primary)} />
            <Text style={s.label}>{label}</Text>
            {samples !== null && (
                <Text style={s.samples}>{samplesLabel}</Text>
            )}
        </View>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    row: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 4 },
    label: { fontSize: 12, fontWeight: "800", color: colorOf("text", palette.text), flexShrink: 1 },
    samples: { fontSize: 12, color: colorOf("textMuted", palette.textMuted) },
});
