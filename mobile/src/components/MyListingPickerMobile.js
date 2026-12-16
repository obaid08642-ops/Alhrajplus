import { useEffect, useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import api from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
import { useAuth } from "../AuthContext";

// Mobile mirror of web MyListingPicker: choose from my listings
// instead of typing a listing_id.
export default function MyListingPickerMobile({ value, onChange, countryCode }) {
    const { t } = useI18n();
    const { user } = useAuth();
    const [mine, setMine] = useState([]);
    useEffect(() => {
        if (!user) { setMine([]); return undefined; }
        let alive = true;
        api.get("/listings/me/mine", {
            params: countryCode ? { country_code: countryCode } : {},
        }).then(({ data }) => {
            if (!alive) return;
            const rows = Array.isArray(data) ? data
                : Array.isArray(data?.items) ? data.items : [];
            setMine(rows.map((r) => r.listing || r).filter((r) => r?.id));
        }).catch(() => { if (alive) setMine([]); });
        return () => { alive = false; };
    }, [countryCode, user]);
    if (!mine.length) return null;
    return (
        <View testID="my-listing-picker">
            <Text style={s.label}>{t("اختر من إعلاناتك")}</Text>
            <View style={s.row}>
                {mine.slice(0, 12).map((l) => (
                    <TouchableOpacity key={l.id}
                        accessibilityRole="button"
                        accessibilityLabel={l.title || l.id}
                        onPress={() => onChange(l.id)}
                        style={[s.chip, value === l.id && s.chipActive]}>
                        <Text style={[s.chipText,
                            value === l.id && s.chipTextActive]}
                            numberOfLines={1}>
                            {l.title || l.id}
                        </Text>
                    </TouchableOpacity>
                ))}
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
