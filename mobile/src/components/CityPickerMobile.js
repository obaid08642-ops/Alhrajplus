// CityPickerMobile — single-city searchable dropdown backed by the
// DB locations table (GET /api/locations/children, level=adm2), web
// CityPicker mirror. For surfaces storing/filtering by one city
// (entities, free section, register, market report). Free-typed
// city names never matched the canonical name_ar/id the backend
// filters on. Value is the canonical name_ar string; onChange also
// receives the picked node ({id, name_ar, name}) for id callers.
import { useEffect, useRef, useState } from "react";
import {
    View, Text, TextInput, Pressable, Modal,
    FlatList, ActivityIndicator, StyleSheet,
} from "react-native";
import { Icon } from "./ui/Icon";
import api from "../api";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";

const safeText = (v, max) => (typeof v === "string"
    ? v.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max) : "");
const safeCountry = (v) => (/^[A-Z]{2}$/.test(safeText(v, 2)) ? v : "SA");

function cleanNodes(data) {
    const rows = Array.isArray(data) ? data
        : data && Array.isArray(data.items) ? data.items : [];
    const out = [], seen = new Set();
    for (const raw of rows.slice(0, 50)) {
        if (!raw || typeof raw !== "object") continue;
        const id = safeText(raw.id, 128);
        const nameAr = safeText(raw.name_ar, 100).trim();
        const name = safeText(raw.name_short_ar, 100).trim() || nameAr;
        if (!id || !nameAr || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, name_ar: nameAr, name });
    }
    return out;
}

export default function CityPickerMobile({ country, value, onChange,
    testID = "city-picker", label, style }) {
    const { t, lang } = useI18n();
    const { palette } = useThemeMode();
    const cc = safeCountry(country);
    const selected = safeText(value, 100);
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [options, setOptions] = useState([]);
    const [state, setState] = useState("idle");
    const [retryNonce, setRetryNonce] = useState(0);

    const prevCc = useRef(cc);
    useEffect(() => {
        if (prevCc.current !== cc) {
            prevCc.current = cc;
            setOpen(false); setQuery(""); setOptions([]);
            if (selected && typeof onChange === "function") onChange("", null);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cc]);

    useEffect(() => {
        if (!open) return undefined;
        let cancelled = false;
        const timer = setTimeout(async () => {
            setState("loading");
            try {
                const { data } = await api.get("/locations/children", {
                    params: {
                        lang: /^[a-z]{2}$/.test(lang || "") ? lang : "ar",
                        country: cc, limit: 30, level: "adm2",
                        ...(query.trim() ? { q: query.trim() } : {}),
                    },
                });
                if (!cancelled) { setOptions(cleanNodes(data)); setState("ready"); }
            } catch (_) {
                if (!cancelled) { setOptions([]); setState("error"); }
            }
        }, query.trim() ? 300 : 0);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [open, query, cc, lang, retryNonce]);

    const pick = (node) => {
        if (typeof onChange === "function") onChange(node.name_ar, node);
        setOpen(false); setQuery("");
    };
    const close = () => { setOpen(false); setQuery(""); };

    return (
        <View style={style}>
            <View style={[styles.field, {
                borderColor: palette.border, backgroundColor: palette.surface,
            }]}>
                <Pressable testID={testID} accessibilityRole="button"
                    accessibilityLabel={`${label || t("المدينة")}: ${selected || t("اختر المدينة")}`}
                    accessibilityState={{ expanded: open }}
                    onPress={() => setOpen(true)}
                    style={({ pressed }) => [styles.press, pressed && { opacity: 0.7 }]}>
                    <Text numberOfLines={1} style={[styles.value, {
                        color: selected ? palette.text : palette.textMuted,
                    }]}>{selected || t("اختر المدينة")}</Text>
                    <Icon name="chevronDown" size={20} color={palette.textMuted} />
                </Pressable>
                {!!selected && (
                    <Pressable testID={`${testID}-clear`}
                        accessibilityRole="button" accessibilityLabel={t("مسح")}
                        onPress={() => { if (typeof onChange === "function") onChange("", null); }}
                        style={styles.clearBtn}>
                        <Icon name="close" size={18} color={palette.textMuted} />
                    </Pressable>
                )}
            </View>
            <Modal transparent visible={open} animationType="slide"
                onRequestClose={close}>
                <View style={[styles.backdrop, { backgroundColor: palette.mediaOverlay }]}>
                    <Pressable accessibilityRole="button"
                        accessibilityLabel={t("إغلاق")} onPress={close}
                        style={{ flex: 1 }} />
                    <View style={[styles.sheet, { backgroundColor: palette.surface }]}>
                        <Text accessibilityRole="header"
                            style={[styles.title, { color: palette.text }]}>
                            {label || t("المدينة")}
                        </Text>
                        <TextInput testID={`${testID}-search`} value={query}
                            onChangeText={(v) => setQuery(safeText(v, 100))}
                            maxLength={100} autoFocus returnKeyType="search"
                            placeholder={t("ابحث عن مدينة...")}
                            placeholderTextColor={palette.textMuted}
                            accessibilityLabel={t("ابحث عن مدينة...")}
                            style={[styles.search, {
                                borderColor: palette.border,
                                color: palette.text,
                                backgroundColor: palette.surface,
                            }]} />
                        {state === "loading" ? (
                            <View style={styles.stateRow}>
                                <ActivityIndicator color={palette.primary} />
                                <Text style={{ color: palette.textMuted, fontSize: 14 }}>
                                    {t("جاري التحميل...")}
                                </Text>
                            </View>
                        ) : state === "error" ? (
                            <View style={styles.stateRow}>
                                <Text style={{ color: palette.danger, fontSize: 14, flex: 1 }}>
                                    {t("خطأ في الاتصال")}
                                </Text>
                                <Pressable testID={`${testID}-retry`}
                                    accessibilityRole="button"
                                    accessibilityLabel={t("إعادة المحاولة")}
                                    onPress={() => setRetryNonce((n) => n + 1)}
                                    style={styles.retryBtn}>
                                    <Text style={{ color: palette.primaryText, fontWeight: "700", fontSize: 14 }}>
                                        {t("إعادة المحاولة")}
                                    </Text>
                                </Pressable>
                            </View>
                        ) : options.length === 0 ? (
                            <Text style={[styles.stateText, { color: palette.textMuted }]}>
                                {t("لا توجد نتائج")}
                            </Text>
                        ) : (
                            <FlatList data={options} keyExtractor={(n) => n.id}
                                keyboardShouldPersistTaps="handled"
                                renderItem={({ item }) => (
                                    <Pressable
                                        testID={`${testID}-opt-${item.id}`}
                                        accessibilityRole="button"
                                        accessibilityLabel={item.name}
                                        accessibilityState={{ selected: item.name_ar === selected }}
                                        onPress={() => pick(item)}
                                        style={[styles.row, { borderBottomColor: palette.border }]}>
                                        <Text style={{ color: palette.text, fontSize: 16 }}>
                                            {item.name}
                                        </Text>
                                    </Pressable>
                                )} />
                        )}
                    </View>
                </View>
            </Modal>
        </View>
    );
}

const styles = StyleSheet.create({
    field: {
        flexDirection: "row", alignItems: "center", minHeight: 52,
        borderWidth: 1, borderRadius: 16, paddingHorizontal: 12,
    },
    press: {
        flex: 1, minHeight: 52, flexDirection: "row",
        alignItems: "center", justifyContent: "space-between", gap: 8,
    },
    value: { flex: 1, fontSize: 16 },
    clearBtn: {
        minWidth: 44, minHeight: 44, alignItems: "center",
        justifyContent: "center",
    },
    backdrop: { flex: 1, justifyContent: "flex-end" },
    sheet: {
        borderTopStartRadius: 24, borderTopEndRadius: 24,
        paddingHorizontal: 16, paddingTop: 16, paddingBottom: 24,
        maxHeight: "82%",
    },
    title: { fontSize: 20, fontWeight: "700", marginBottom: 12 },
    search: {
        minHeight: 52, borderWidth: 1, borderRadius: 999,
        paddingHorizontal: 16, fontSize: 16, marginBottom: 8,
    },
    stateRow: {
        flexDirection: "row", alignItems: "center", gap: 10,
        minHeight: 52, paddingHorizontal: 4,
    },
    stateText: { fontSize: 14, paddingVertical: 16, paddingHorizontal: 4 },
    retryBtn: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
    row: {
        minHeight: 52, justifyContent: "center", paddingHorizontal: 4,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
});
