import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Platform, SafeAreaView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import api, { formatApiError } from "../api";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { useAuth } from "../AuthContext";
import { useThemeMode } from "../ThemeContext";
import LocationPicker, { selectionIds } from "../components/LocationPicker";
import { WantedMatchesMobile } from "../components/NovelBitsMobile";

// FlatList perf defaults — defined once at module scope (same values as
// MoreScreens/OtherScreens FLAT_PERF).
const FLAT_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
};

function Field({ value, onChangeText, placeholder, multiline = false, keyboardType }) {
  const { palette } = useThemeMode();
  return <TextInput value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={palette.muted} keyboardType={keyboardType} multiline={multiline} style={[s.field, { color: palette.text, backgroundColor: palette.surface, borderColor: palette.border }, multiline && s.multiline]} />;
}

function WorkflowScreen({ kind, navigation }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const { country } = useCountry();
  const { palette } = useThemeMode();
  const buy = kind === "buy";
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState(buy ? { title: "", category: "", city: "", location: {}, region_id: null, city_id: null, district_id: null, location_id: null, description: "", budget_min: "", budget_max: "" } : { subject: "", message: "", category: "general", priority: "normal" });
  const set = (key, value) => setForm((x) => ({ ...x, [key]: value }));
  const load = useCallback(async () => { if (!user) { setRows([]); setLoading(false); return; } setLoading(true); setLoadError(""); try { const { data } = await api.get(buy ? "/buy-requests/mine" : "/support/tickets", { params: { country_code: country } }); setRows(Array.isArray(data) ? data : []); } catch (e) { setRows([]); setLoadError(formatApiError(e)); } finally { setLoading(false); } }, [buy, country, user]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (buy) setForm((x) => ({ ...x, location: {}, city: "", region_id: null, city_id: null, district_id: null, location_id: null })); }, [country, buy]);
  const submit = async () => { setBusy(true); setNotice(""); try { const { location: _locSel, ...formRest } = form; await api.post(buy ? "/buy-requests" : "/support/tickets", { ...formRest, ...(buy ? { country_code: country, budget_min: form.budget_min === "" ? null : Number(form.budget_min), budget_max: form.budget_max === "" ? null : Number(form.budget_max) } : {}) }); setNotice(t("تم الحفظ بنجاح")); setForm(buy ? { title: "", category: "", city: "", location: {}, region_id: null, city_id: null, district_id: null, location_id: null, description: "", budget_min: "", budget_max: "" } : { subject: "", message: "", category: "general", priority: "normal" }); await load(); } catch (e) { setNotice(e?.response?.data?.detail || t("تعذر حفظ البيانات")); } finally { setBusy(false); } };
  if (!user) return <SafeAreaView style={[s.root, { backgroundColor: palette.bg }]} testID={buy ? "buy-requests-screen" : "support-screen"}><View style={s.gate} testID={buy ? "buy-requests-guest" : "support-guest"}><Text style={[s.caption, { color: palette.muted, textAlign: "center" }]}>{t("يجب تسجيل الدخول أولاً")}</Text><TouchableOpacity onPress={() => navigation?.navigate?.("Login")} style={[s.button, { backgroundColor: palette.primary, paddingHorizontal: 28 }]} testID={buy ? "buy-requests-guest-login-btn" : "support-guest-login-btn"}><Text style={s.buttonText}>{t("تسجيل الدخول")}</Text></TouchableOpacity></View></SafeAreaView>;
  return <SafeAreaView style={[s.root, { backgroundColor: palette.bg }]} testID={buy ? "buy-requests-screen" : "support-screen"}><KeyboardAvoidingView style={s.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}><FlatList data={rows} keyExtractor={(x) => String(x.id)} {...FLAT_PERF} refreshing={loading} onRefresh={load} contentContainerStyle={s.content} ListHeaderComponent={<View><Text style={[s.title, { color: palette.text }]}>{t(buy ? "طلبات الشراء" : "الدعم والمساعدة")}</Text><Text style={[s.caption, { color: palette.muted }]}>{t(buy ? "اطلب منتجًا أو خدمة في الدولة المختارة" : "أنشئ تذكرة وتابع حالتها")}</Text>{buy ? <><Field value={form.title} onChangeText={(v) => set("title", v)} placeholder={t("عنوان الطلب")} /><Field value={form.category} onChangeText={(v) => set("category", v)} placeholder={t("الفئة")} /><Text style={[s.section, { color: palette.text, marginTop: 4 }]}>{t("الموقع")}</Text><LocationPicker country={country || "SA"} value={form.location || {}} onChange={(next) => { const ids = selectionIds(next); setForm((x) => ({ ...x, location: next, city: ids.city, region_id: ids.region_id, city_id: ids.city_id, district_id: ids.district_id, location_id: ids.location_id })); }} /><View style={s.row}><Field value={form.budget_min} onChangeText={(v) => set("budget_min", v)} placeholder={t("الميزانية من")} keyboardType="numeric" /><Field value={form.budget_max} onChangeText={(v) => set("budget_max", v)} placeholder={t("الميزانية إلى")} keyboardType="numeric" /></View><Field value={form.description} onChangeText={(v) => set("description", v)} placeholder={t("وصف الطلب")} multiline /></> : <><Field value={form.subject} onChangeText={(v) => set("subject", v)} placeholder={t("موضوع التذكرة")} /><Field value={form.message} onChangeText={(v) => set("message", v)} placeholder={t("اكتب رسالتك")} multiline /></>}<TouchableOpacity disabled={busy} onPress={submit} style={[s.button, { backgroundColor: palette.primary }]}><Text style={s.buttonText}>{busy ? t("جاري الحفظ...") : t(buy ? "نشر طلب الشراء" : "إرسال التذكرة")}</Text></TouchableOpacity>{notice ? <Text style={[s.notice, { color: palette.text }]}>{notice}</Text> : null}<Text style={[s.section, { color: palette.text }]}>{t("السجلات السابقة")}</Text></View>} renderItem={({ item }) => { const card = <><View style={s.cardHeader}><Text style={[s.cardTitle, { color: palette.text }]}>{item.title || item.subject}</Text><Text style={[s.status, { color: palette.primary }]}>{item.status}</Text></View><Text style={[s.cardBody, { color: palette.muted }]}>{item.description || item.message}</Text>{!buy && <Text style={[s.cardBody, { color: palette.primary, fontWeight: "800" }]}>{t("عرض التفاصيل والردود")}</Text>}</>; return buy ? <View style={[s.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>{card}<WantedMatchesMobile request={item} navigation={navigation} onChanged={load} /></View> : <TouchableOpacity onPress={() => navigation?.navigate?.("SupportTicketDetail", { ticketId: item.id })} style={[s.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID={`support-ticket-${item.id}`}>{card}</TouchableOpacity>; }} ListEmptyComponent={loading ? <ActivityIndicator color={palette.primary} /> : loadError ? <View><Text style={[s.empty, { color: "#DC2626" }]}>{loadError}</Text><TouchableOpacity onPress={load} testID="workflow-retry"><Text style={[s.empty, { color: palette.primary, fontWeight: "900", paddingTop: 0 }]}>{t("إعادة المحاولة")}</Text></TouchableOpacity></View> : <Text style={[s.empty, { color: palette.muted }]}>{t("لا توجد بيانات بعد")}</Text>} /></KeyboardAvoidingView></SafeAreaView>;
}
export function BuyRequestsScreen({ navigation }) { return <WorkflowScreen kind="buy" navigation={navigation} />; }
export function SupportTicketsScreen({ navigation }) { return <WorkflowScreen kind="support" navigation={navigation} />; }
const s = StyleSheet.create({ root: { flex: 1 }, flex: { flex: 1 }, content: { padding: 16, paddingBottom: 40 }, title: { fontSize: 25, fontWeight: "900", marginBottom: 4 }, caption: { fontSize: 13, marginBottom: 14 }, field: { flex: 1, minHeight: 46, borderWidth: 1, borderRadius: 14, paddingHorizontal: 13, marginBottom: 10, fontSize: 15 }, multiline: { minHeight: 92, paddingTop: 12, textAlignVertical: "top" }, row: { flexDirection: "row", gap: 8 }, button: { borderRadius: 15, paddingVertical: 14, alignItems: "center", marginTop: 3 }, buttonText: { color: "#fff", fontWeight: "800", fontSize: 15 }, notice: { marginTop: 10, textAlign: "center" }, section: { marginTop: 24, marginBottom: 10, fontSize: 17, fontWeight: "800" }, card: { borderWidth: 1, borderRadius: 16, padding: 14, marginBottom: 10 }, cardHeader: { flexDirection: "row", justifyContent: "space-between", gap: 10 }, cardTitle: { flex: 1, fontSize: 16, fontWeight: "800" }, status: { fontSize: 12, fontWeight: "800" }, cardBody: { marginTop: 7, lineHeight: 20 }, empty: { textAlign: "center", padding: 30 }, gate: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 } });
