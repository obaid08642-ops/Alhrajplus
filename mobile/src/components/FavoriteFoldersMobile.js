// S15 private favorite folders (mobile): owner-only CRUD, add
// current favorites, view/remove items. Mirrors web folders.
import { useCallback, useEffect, useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
    View, Text, TextInput, TouchableOpacity, StyleSheet, } from "react-native";
import api, { formatApiError } from "../api";
import { useI18n } from "../I18nContext";
import { colors } from "../theme";
import ListingCard from "./ListingCard";
import { useThemeMode } from "../ThemeContext";

export default function FavoriteFoldersMobile({ favorites }) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const { t } = useI18n();
    const [folders, setFolders] = useState([]);
    const [name, setName] = useState("");
    const [openId, setOpenId] = useState(null);
    const [items, setItems] = useState([]);
    const [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        try {
            const { data } = await api.get("/favorites/folders");
            setFolders(Array.isArray(data?.items) ? data.items : []);
        } catch (_) {}
    }, []);
    useEffect(() => { load(); }, [load]);

    const run = async (fn) => {
        if (busy) return;
        setBusy(true);
        try { await fn(); await load(); }
        catch (e) { showFeedback(formatApiError(e) || t("تعذر تنفيذ الإجراء")); }
        finally { setBusy(false); }
    };
    const create = () => {
        if (!name.trim()) return;
        run(async () => {
            await api.post("/favorites/folders", { name: name.trim() });
            setName("");
        });
    };
    const open = async (id) => {
        if (openId === id) { setOpenId(null); return; }
        setOpenId(id);
        try {
            const { data } = await api.get(
                `/favorites/folders/${encodeURIComponent(id)}/items`,
                { params: { limit: 50 } });
            setItems(Array.isArray(data?.items) ? data.items : []);
        } catch (_) { setItems([]); }
    };
    const addAll = (id) => run(async () => {
        for (const f of (favorites || []).slice(0, 50)) {
            const lid = f.id || f.listing_id;
            if (lid) {
                await api.post(
                    `/favorites/folders/${encodeURIComponent(id)}/items/${encodeURIComponent(lid)}`);
            }
        }
        if (openId === id) await open(id);
    });

    return (
        <View testID="favorite-folders" style={s.box}>
            <Text style={s.title}>{t("مجلداتي الخاصة")}</Text>
            <View style={s.row}>
                <TextInput placeholderTextColor={palette.textMuted} value={name} onChangeText={setName} maxLength={80}
                    placeholder={t("اسم مجلد جديد")} accessibilityLabel={t("اسم مجلد جديد")} style={s.input}
                    testID="folder-name-input" />
                <TouchableOpacity onPress={create} disabled={busy || !name.trim()}
                    style={s.btn} accessibilityRole="button" testID="folder-create">
                    <Text style={s.btnText}>{t("إنشاء")}</Text>
                </TouchableOpacity>
            </View>
            {folders.map((f) => (
                <View key={f.id} style={s.folder}>
                    <View style={s.row}>
                        <TouchableOpacity onPress={() => open(f.id)}
                            accessibilityRole="button" style={s.flex}
                            accessibilityLabel={f.name || t("مجلداتي الخاصة")}
                            accessibilityState={{ expanded: openId === f.id }}
                            testID={`folder-open-${f.id}`}>
                            <Text style={s.folderName} numberOfLines={2}>
                                {f.name} ({f.item_count ?? 0})
                            </Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={() => addAll(f.id)} style={s.action}
                            accessibilityRole="button" accessibilityLabel={t("أضف مفضلتي الحالية")} testID={`folder-add-${f.id}`}>
                            <Text style={s.link}>{t("أضف مفضلتي الحالية")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity accessibilityRole="button" style={s.action}
                            accessibilityLabel={t("إعادة تسمية")}
                            testID={`folder-rename-${f.id}`}
                            onPress={() => {
                                if (!name.trim()) { showFeedback(t("اكتب الاسم الجديد في حقل اسم المجلد أولًا")); return; }
                                run(async () => {
                                    await api.put(`/favorites/folders/${encodeURIComponent(f.id)}`, { name: name.trim() });
                                    setName("");
                                });
                            }}>
                            <Text style={s.link}>{t("إعادة تسمية")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity accessibilityRole="button" style={s.action}
                            accessibilityLabel={t("حذف")}
                            testID={`folder-delete-${f.id}`}
                            onPress={() => run(() => api.delete(
                                `/favorites/folders/${encodeURIComponent(f.id)}`))}>
                            <Text style={s.danger}>{t("حذف")}</Text>
                        </TouchableOpacity>
                    </View>
                    {openId === f.id && items.map((item) => (
                        <View key={item.id} style={s.itemRow}>
                            <View style={s.flex}><ListingCard listing={item} wide /></View>
                            <TouchableOpacity accessibilityRole="button" style={s.action}
                                accessibilityLabel={t("إزالة")}
                                testID={`folder-item-remove-${item.id}`}
                                onPress={() => run(async () => {
                                    await api.delete(
                                        `/favorites/folders/${encodeURIComponent(f.id)}/items/${encodeURIComponent(item.id)}`);
                                    setItems((rows) => rows.filter((r) => r.id !== item.id));
                                })}>
                                <Text style={s.danger}>{t("إزالة")}</Text>
                            </TouchableOpacity>
                        </View>
                    ))}
                </View>
            ))}
        </View>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    box: { paddingHorizontal: 14, paddingBottom: 8 },
    title: { fontSize: 16, fontWeight: "900", color: palette.text, marginBottom: 8 },
    row: { flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" },
    action: { minHeight: 48, justifyContent: "center", paddingHorizontal: 6 },
    flex: { flex: 1, minHeight: 48, justifyContent: "center" },
    input: { flex: 1, minHeight: 48, borderWidth: 1, borderColor: palette.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, color: palette.text, fontSize: 16 },
    btn: { minHeight: 48, justifyContent: "center", backgroundColor: palette.primary, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10 },
    btnText: { color: palette.onPrimary, fontWeight: "800" },
    folder: { borderWidth: 1, borderColor: palette.border, borderRadius: 14, padding: 12, marginTop: 10 },
    folderName: { fontSize: 14, fontWeight: "700", color: palette.text },
    link: { color: palette.primaryText, fontWeight: "700", fontSize: 12 },
    danger: { color: palette.danger, fontWeight: "700", fontSize: 12 },
    itemRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8 },
});
