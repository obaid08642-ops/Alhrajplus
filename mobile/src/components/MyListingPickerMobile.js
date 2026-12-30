import { useEffect, useRef, useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import api from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
import { useAuth } from "../AuthContext";
import { useThemeMode } from "../ThemeContext";

// Mobile mirror of web MyListingPicker: choose from my listings
// instead of typing a listing_id.

const PICKER_MAX_ROWS = 12;
const PICKER_MAX_SCAN = 200;

function pickerIdOf(value) {
    if (typeof value === "string") {
        const id = value.trim();
        return id && id.length <= 128 && !/[\s\u0000-\u001f\u007f]/.test(id) ? id : null;
    }
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
        return String(value);
    }
    return null;
}

function field(obj, key) {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
}
function safeT(useI18nFn, cap) {
    // A missing/throwing i18n context (provider not yet mounted,
    // malformed value) degrades to the source Arabic label, never a
    // crash of the host screen. t throwing / returning a non-string
    // or a huge value likewise falls back instead of handing <Text>
    // an object child or an unbounded string.
    let i18n = null;
    try { i18n = useI18nFn(); } catch (_) { i18n = null; }
    const tRaw = field(i18n, "t");
    return (key) => {
        try {
            const value = typeof tRaw === "function" ? tRaw(key) : null;
            return typeof value === "string" && value ? value.slice(0, cap) : key;
        } catch (_) {
            return key;
        }
    };
}
export function listingPickerRowsOf(data) {
    // Throwing getters on the payload or its rows are malformed data
    // to skip/fall back from, never a crash of the host screen.
    const items = field(data, "items");
    const rows = Array.isArray(data) ? data
        : (Array.isArray(items) ? items : []);
    const out = [];
    const seen = new Set();
    const scan = Math.min(rows.length, PICKER_MAX_SCAN);
    for (let i = 0; i < scan && out.length < PICKER_MAX_ROWS; i += 1) {
        const row = field(rows, i);
        if (!row || typeof row !== "object" || Array.isArray(row)) continue;
        const nested = field(row, "listing");
        const listing = nested && typeof nested === "object"
            && !Array.isArray(nested) ? nested : row;
        const id = pickerIdOf(field(listing, "id"));
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const rawTitle = field(listing, "title");
        const title = typeof rawTitle === "string" && rawTitle.trim()
            ? rawTitle.trim().slice(0, 200) : id;
        out.push({ id, title });
    }
    return out;
}

export function listingPickerCountryOf(countryCode) {
    return typeof countryCode === "string" && /^[A-Za-z]{2}$/.test(countryCode.trim())
        ? countryCode.trim().toUpperCase() : null;
}

export function listingPickerSelectedOf(value, id) {
    const selected = pickerIdOf(value);
    return selected !== null && selected === id;
}

export default function MyListingPickerMobile(props = {}) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    // Omitted/null props, throwing prop getters, and a missing or
    // throwing i18n/auth context are a malformed payload (picker
    // still renders its rows / stays hidden), not a crash.
    const value = field(props, "value");
    const onChange = field(props, "onChange");
    const countryCode = field(props, "countryCode");
    const t = safeT(useI18n, 500);
    let auth = null;
    try { auth = useAuth(); } catch (_) { auth = null; }
    const user = field(auth, "user");
    const [mine, setMine] = useState([]);
    const pressRef = useRef({ id: null, at: 0 });
    useEffect(() => {
        if (!user) { setMine([]); return undefined; }
        let alive = true;
        const country = listingPickerCountryOf(countryCode);
        let request;
        try {
            request = api.get("/listings/me/mine", {
                params: country ? { country_code: country } : {},
            });
        } catch (_) {
            setMine([]);
            return undefined;
        }
        Promise.resolve(request).then((response) => {
            if (!alive) return;
            setMine(listingPickerRowsOf(field(response, "data")));
        }).catch(() => { if (alive) setMine([]); });
        return () => { alive = false; };
    }, [countryCode, user]);
    const pressListing = (id) => {
        const now = Date.now();
        const last = pressRef.current;
        if (last.id === id && now - last.at < 600) return; // double-tap guard
        pressRef.current = { id, at: now };
        try {
            if (typeof onChange === "function") onChange(id);
        } catch (_) {}
    };
    if (!mine.length) return null;
    return (
        <View testID="my-listing-picker">
            <Text style={s.label}>{t("اختر من إعلاناتك")}</Text>
            <View style={s.row}>
                {mine.map((l) => {
                    const selected = listingPickerSelectedOf(value, l.id);
                    return (
                    <TouchableOpacity key={l.id}
                        accessibilityRole="button"
                        accessibilityLabel={l.title}
                        accessibilityState={{ selected }}
                        onPress={() => pressListing(l.id)}
                        style={[s.chip, selected && s.chipActive]}>
                        <Text style={[s.chipText,
                            selected && s.chipTextActive]}
                            numberOfLines={1}>
                            {l.title}
                        </Text>
                    </TouchableOpacity>
                    );
                })}
            </View>
        </View>
    );
}

const colorOf = (key, fallback) =>
    typeof colors?.[key] === "string" && colors[key] ? colors[key] : fallback;
const pillRadius = typeof radius?.pill === "number"
    && Number.isFinite(radius.pill) && radius.pill > 0 ? radius.pill : 999;

const makeStyles_s = (palette) => StyleSheet.create({
    label: { fontSize: 12, fontWeight: "800", color: colorOf("textMuted", palette.textMuted), marginBottom: 6 },
    row: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 8 },
    chip: {
        minHeight: 44, justifyContent: "center", paddingHorizontal: 12,
        borderRadius: pillRadius, borderWidth: 1,
        borderColor: colorOf("border", palette.border), backgroundColor: colorOf("surfaceElevated", colorOf("surface", palette.surface)),
        maxWidth: "100%",
    },
    chipActive: { backgroundColor: palette.primary, borderColor: palette.primary },
    chipText: { fontSize: 12, fontWeight: "700", color: colorOf("text", palette.brandBlack) },
    chipTextActive: { color: colorOf("primaryFg", palette.surface) },
});
