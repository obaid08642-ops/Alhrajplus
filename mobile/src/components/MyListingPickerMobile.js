import { useEffect, useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import api from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
import { useAuth } from "../AuthContext";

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

export function listingPickerRowsOf(data) {
    const rows = Array.isArray(data) ? data
        : (data && typeof data === "object" && Array.isArray(data.items) ? data.items : []);
    const out = [];
    const seen = new Set();
    const scan = Math.min(rows.length, PICKER_MAX_SCAN);
    for (let i = 0; i < scan && out.length < PICKER_MAX_ROWS; i += 1) {
        const row = rows[i];
        if (!row || typeof row !== "object" || Array.isArray(row)) continue;
        const listing = row.listing && typeof row.listing === "object"
            && !Array.isArray(row.listing) ? row.listing : row;
        const id = pickerIdOf(listing.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const title = typeof listing.title === "string" && listing.title.trim()
            ? listing.title.trim().slice(0, 200) : id;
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

export default function MyListingPickerMobile({ value, onChange, countryCode }) {
    const { t } = useI18n();
    const { user } = useAuth();
    const [mine, setMine] = useState([]);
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
            setMine(listingPickerRowsOf(response && response.data));
        }).catch(() => { if (alive) setMine([]); });
        return () => { alive = false; };
    }, [countryCode, user]);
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
                        onPress={() => {
                            if (typeof onChange === "function") onChange(l.id);
                        }}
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

const s = StyleSheet.create({
    label: { fontSize: 12, fontWeight: "800", color: colors.textMuted, marginBottom: 6 },
    row: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 8 },
    chip: {
        minHeight: 44, justifyContent: "center", paddingHorizontal: 12,
        borderRadius: radius.pill || 999, borderWidth: 1,
        borderColor: colors.border, backgroundColor: colors.surfaceElevated || colors.surface,
        maxWidth: "100%",
    },
    chipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
    chipText: { fontSize: 12, fontWeight: "700", color: colors.text },
    chipTextActive: { color: colors.primaryFg || "#fff" },
});
