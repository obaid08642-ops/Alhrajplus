import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Platform, SafeAreaView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import api, { formatApiError } from "../api";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { useAuth } from "../AuthContext";
import { useThemeMode } from "../ThemeContext";
import LocationPicker, { selectionIds } from "../components/LocationPicker";
import { WantedMatchesMobile } from "../components/NovelBitsMobile";

const safeGet=(o,k)=>{try{return o&&typeof o==="object"?o[k]:undefined;}catch(_){return undefined;}};
const asObj=(v)=>v&&typeof v==="object"&&!Array.isArray(v)?v:null;
const str=(v,max)=>typeof v==="string"?v.slice(0,max):"";
const idVal=(v)=>{if(typeof v==="number"&&Number.isFinite(v))return v;if(typeof v==="string"&&v.trim())return v.trim().slice(0,128);return null;};
const tryCall=(fn,fb)=>{try{const v=fn();return v===undefined?fb:v;}catch(_){return fb;}};

const detailText=(e,fb)=>{const d=str(safeGet(safeGet(safeGet(e,"response"),"data"),"detail"),300);return d||fb;};
const cleanRow=(raw)=>{const o=asObj(raw);if(!o)return null;const id=idVal(safeGet(o,"id"));return {...tryCall(()=>({...o}),{}),id:id===null?"":id,title:str(safeGet(o,"title"),300),subject:str(safeGet(o,"subject"),300),description:str(safeGet(o,"description"),2000),message:str(safeGet(o,"message"),2000),status:str(safeGet(o,"status"),60)};};
const cleanRows=(v)=>{if(!Array.isArray(v))return[];const out=[];for(let i=0;i<v.length&&out.length<100;i++){let raw;try{raw=v[i];}catch(_){continue;}const r=cleanRow(raw);if(r)out.push(r);}return out;};
const FORM_KEYS=["title","category","city","description","budget_min","budget_max","subject","message","priority"];
const cleanForm=(v,buy)=>{const o=asObj(v)||{};const base=buy?{title:"",category:"",city:"",location:{},region_id:null,city_id:null,district_id:null,location_id:null,description:"",budget_min:"",budget_max:""}:{subject:"",message:"",category:"general",priority:"normal"};for(const k of FORM_KEYS){if(k in base){const max=k==="description"||k==="message"?2000:300;base[k]=str(safeGet(o,k),max)||base[k];}}if(buy){base.location=asObj(safeGet(o,"location"))||{};for(const k of ["region_id","city_id","district_id","location_id"])base[k]=idVal(safeGet(o,k));}return base;};
const budgetVal=(v)=>{const s=str(v,32).trim();if(!s)return null;const n=Number(s);return Number.isFinite(n)?Math.min(1000000000000,Math.max(0,n)):null;};

// FlatList perf defaults — defined once at module scope (same values as
// MoreScreens/OtherScreens FLAT_PERF).
const FLAT_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
};

function Field(props) {
  const p = asObj(props) || {};
  const themeCtx = asObj(tryCall(() => useThemeMode(), null));
  const palette = asObj(safeGet(themeCtx, "palette")) || {};
  const valueClean = str(safeGet(p, "value"), 2000);
  const placeholderClean = str(safeGet(p, "placeholder"), 300);
  const multilineClean = safeGet(p, "multiline") === true;
  const kb = safeGet(p, "keyboardType");
  const onChange = safeGet(p, "onChangeText");
  const handle = (v) => { if (typeof onChange === "function") tryCall(() => onChange(str(v, 2000)), undefined); };
  return <TextInput accessibilityLabel={placeholderClean} value={valueClean} onChangeText={handle} placeholder={placeholderClean} placeholderTextColor={palette.muted} keyboardType={typeof kb === "string" ? kb : undefined} multiline={multilineClean} style={[s.field, { color: palette.text, backgroundColor: palette.surface, borderColor: palette.border }, multilineClean && s.multiline]} />;
}

function WorkflowScreen(props) {
  const p = asObj(props) || {};
  const kind = safeGet(p, "kind");
  const navigation = asObj(safeGet(p, "navigation"));
  const i18nCtx = asObj(tryCall(() => useI18n(), null));
  const tRaw = safeGet(i18nCtx, "t");
  const t = typeof tRaw === "function" ? (k) => { const v = tryCall(() => tRaw(k), k); return typeof v === "string" && v ? v : k; } : (k) => k;
  const authCtx = asObj(tryCall(() => useAuth(), null));
  const user = asObj(safeGet(authCtx, "user"));
  const countryCtx = asObj(tryCall(() => useCountry(), null));
  const countryRaw = str(safeGet(countryCtx, "country"), 8);
  const country = countryRaw || undefined;
  const themeCtx = asObj(tryCall(() => useThemeMode(), null));
  const palette = asObj(safeGet(themeCtx, "palette")) || {};
  const buy = kind === "buy";
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState(buy ? { title: "", category: "", city: "", location: {}, region_id: null, city_id: null, district_id: null, location_id: null, description: "", budget_min: "", budget_max: "" } : { subject: "", message: "", category: "general", priority: "normal" });
  const busyRef = useRef(false);
  const loadRef = useRef(false);
  const rowsClean = cleanRows(rows);
  const formClean = cleanForm(form, buy);
  const loadingClean = loading === true;
  const busyClean = busy === true;
  const noticeClean = str(notice, 300);
  const loadErrorClean = str(loadError, 300);
  const saveFailText = t("تعذر حفظ البيانات");
  const submitText = t(buy ? "نشر طلب الشراء" : "إرسال التذكرة");
  const loginText = t("تسجيل الدخول");
  const retryText = t("إعادة المحاولة");
  const guestLogin = () => { tryCall(() => { const navFn = safeGet(navigation, "navigate"); if (typeof navFn === "function") navFn.call(navigation, "Login"); }, undefined); };
  const openTicket = (item) => { const clean = cleanRow(item); if (!clean || clean.id === "") return; tryCall(() => { const navFn = safeGet(navigation, "navigate"); if (typeof navFn === "function") navFn.call(navigation, "SupportTicketDetail", { ticketId: clean.id }); }, undefined); };
  const keyOf = (x, i) => { const clean = cleanRow(x); return clean && clean.id !== "" ? String(clean.id) : "row-" + (typeof i === "number" ? i : 0); };
  const set = (key, value) => { if (!FORM_KEYS.includes(key)) return; setForm((x) => ({ ...cleanForm(x, buy), [key]: str(value, key === "description" || key === "message" ? 2000 : 300) })); };
  const onLocationChange = (next) => { const loc = asObj(next) || {}; const ids = asObj(tryCall(() => selectionIds(loc), null)) || {}; setForm((x) => ({ ...cleanForm(x, buy), location: loc, city: str(safeGet(ids, "city"), 300), region_id: idVal(safeGet(ids, "region_id")), city_id: idVal(safeGet(ids, "city_id")), district_id: idVal(safeGet(ids, "district_id")), location_id: idVal(safeGet(ids, "location_id")) })); };
  const load = useCallback(async () => {
    if (loadRef.current) return false;
    if (!user) { setRows([]); setLoading(false); return true; }
    loadRef.current = true;
    setLoading(true); setLoadError("");
    try {
      const res = await api.get(buy ? "/buy-requests/mine" : "/support/tickets", { params: { country_code: country } });
      setRows(cleanRows(safeGet(res, "data")));
      return true;
    } catch (e) {
      setRows([]);
      const formatted = typeof formatApiError === "function" ? str(tryCall(() => formatApiError(e), ""), 300) : "";
      setLoadError(formatted || saveFailText);
      return false;
    } finally { loadRef.current = false; setLoading(false); }
  }, [buy, country, user]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (buy) setForm((x) => ({ ...cleanForm(x, buy), location: {}, city: "", region_id: null, city_id: null, district_id: null, location_id: null })); }, [country, buy]);
  const submit = async () => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true); setNotice("");
    try {
      const { location: _locSel, ...formRest } = formClean;
      await api.post(buy ? "/buy-requests" : "/support/tickets", { ...formRest, ...(buy ? { country_code: country, budget_min: budgetVal(formClean.budget_min), budget_max: budgetVal(formClean.budget_max) } : {}) });
      setNotice(t("تم الحفظ بنجاح"));
      setForm(buy ? { title: "", category: "", city: "", location: {}, region_id: null, city_id: null, district_id: null, location_id: null, description: "", budget_min: "", budget_max: "" } : { subject: "", message: "", category: "general", priority: "normal" });
      await load();
      return true;
    } catch (e) { setNotice(detailText(e, saveFailText)); return false; } finally { busyRef.current = false; setBusy(false); }
  };
  if (!user) return <SafeAreaView style={[s.root, { backgroundColor: palette.bg }]} testID={buy ? "buy-requests-screen" : "support-screen"}><View style={s.gate} testID={buy ? "buy-requests-guest" : "support-guest"}><Text style={[s.caption, { color: palette.muted, textAlign: "center" }]}>{t("يجب تسجيل الدخول أولاً")}</Text><TouchableOpacity accessibilityRole="button" accessibilityLabel={loginText} onPress={guestLogin} style={[s.button, { backgroundColor: palette.primary, paddingHorizontal: 28 }]} testID={buy ? "buy-requests-guest-login-btn" : "support-guest-login-btn"}><Text style={s.buttonText}>{loginText}</Text></TouchableOpacity></View></SafeAreaView>;
  return <SafeAreaView style={[s.root, { backgroundColor: palette.bg }]} testID={buy ? "buy-requests-screen" : "support-screen"}><KeyboardAvoidingView style={s.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}><FlatList data={rowsClean} keyExtractor={keyOf} {...FLAT_PERF} refreshing={loadingClean} onRefresh={load} contentContainerStyle={s.content} ListHeaderComponent={<View><Text accessibilityRole="header" style={[s.title, { color: palette.text }]}>{t(buy ? "طلبات الشراء" : "الدعم والمساعدة")}</Text><Text style={[s.caption, { color: palette.muted }]}>{t(buy ? "اطلب منتجًا أو خدمة في الدولة المختارة" : "أنشئ تذكرة وتابع حالتها")}</Text>{buy ? <><Field value={formClean.title} onChangeText={(v) => set("title", v)} placeholder={t("عنوان الطلب")} /><Field value={formClean.category} onChangeText={(v) => set("category", v)} placeholder={t("الفئة")} /><Text style={[s.section, { color: palette.text, marginTop: 4 }]}>{t("الموقع")}</Text><LocationPicker country={country || "SA"} value={formClean.location || {}} onChange={onLocationChange} /><View style={s.row}><Field value={formClean.budget_min} onChangeText={(v) => set("budget_min", v)} placeholder={t("الميزانية من")} keyboardType="numeric" /><Field value={formClean.budget_max} onChangeText={(v) => set("budget_max", v)} placeholder={t("الميزانية إلى")} keyboardType="numeric" /></View><Field value={formClean.description} onChangeText={(v) => set("description", v)} placeholder={t("وصف الطلب")} multiline /></> : <><Field value={formClean.subject} onChangeText={(v) => set("subject", v)} placeholder={t("موضوع التذكرة")} /><Field value={formClean.message} onChangeText={(v) => set("message", v)} placeholder={t("اكتب رسالتك")} multiline /></>}<TouchableOpacity accessibilityRole="button" accessibilityLabel={submitText} accessibilityState={{ disabled: busyClean, busy: busyClean }} disabled={busyClean} onPress={submit} style={[s.button, { backgroundColor: palette.primary }]}><Text style={s.buttonText}>{busyClean ? t("جاري الحفظ...") : submitText}</Text></TouchableOpacity>{noticeClean ? <Text accessibilityRole="alert" style={[s.notice, { color: palette.text }]}>{noticeClean}</Text> : null}<Text style={[s.section, { color: palette.text }]}>{t("السجلات السابقة")}</Text></View>} renderItem={({ item: rawItem }) => { const item = cleanRow(rawItem) || { id: "", title: "", subject: "", description: "", message: "", status: "" }; const card = <><View style={s.cardHeader}><Text style={[s.cardTitle, { color: palette.text }]}>{item.title || item.subject}</Text><Text style={[s.status, { color: palette.primary }]}>{item.status}</Text></View><Text style={[s.cardBody, { color: palette.muted }]}>{item.description || item.message}</Text>{!buy && <Text style={[s.cardBody, { color: palette.primary, fontWeight: "800" }]}>{t("عرض التفاصيل والردود")}</Text>}</>; return buy ? <View style={[s.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>{card}<WantedMatchesMobile request={item} navigation={navigation} onChanged={load} /></View> : <TouchableOpacity accessibilityRole="button" accessibilityLabel={item.title || item.subject} onPress={() => openTicket(item)} style={[s.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID={`support-ticket-${item.id}`}>{card}</TouchableOpacity>; }} ListEmptyComponent={loadingClean ? <ActivityIndicator color={palette.primary} /> : loadErrorClean ? <View><Text accessibilityRole="alert" style={[s.empty, { color: "#DC2626" }]}>{loadErrorClean}</Text><TouchableOpacity accessibilityRole="button" accessibilityLabel={retryText} onPress={load} testID="workflow-retry"><Text style={[s.empty, { color: palette.primary, fontWeight: "900", paddingTop: 0 }]}>{retryText}</Text></TouchableOpacity></View> : <Text style={[s.empty, { color: palette.muted }]}>{t("لا توجد بيانات بعد")}</Text>} /></KeyboardAvoidingView></SafeAreaView>;
}
export function BuyRequestsScreen(props) { const p = asObj(props) || {}; return <WorkflowScreen kind="buy" navigation={safeGet(p, "navigation")} />; }
export function SupportTicketsScreen(props) { const p = asObj(props) || {}; return <WorkflowScreen kind="support" navigation={safeGet(p, "navigation")} />; }
const s = StyleSheet.create({ root: { flex: 1 }, flex: { flex: 1 }, content: { padding: 16, paddingBottom: 40 }, title: { fontSize: 25, fontWeight: "900", marginBottom: 4 }, caption: { fontSize: 13, marginBottom: 14 }, field: { flex: 1, minHeight: 46, borderWidth: 1, borderRadius: 14, paddingHorizontal: 13, marginBottom: 10, fontSize: 15 }, multiline: { minHeight: 92, paddingTop: 12, textAlignVertical: "top" }, row: { flexDirection: "row", gap: 8 }, button: { borderRadius: 15, paddingVertical: 14, alignItems: "center", marginTop: 3 }, buttonText: { color: "#fff", fontWeight: "800", fontSize: 15 }, notice: { marginTop: 10, textAlign: "center" }, section: { marginTop: 24, marginBottom: 10, fontSize: 17, fontWeight: "800" }, card: { borderWidth: 1, borderRadius: 16, padding: 14, marginBottom: 10 }, cardHeader: { flexDirection: "row", justifyContent: "space-between", gap: 10 }, cardTitle: { flex: 1, fontSize: 16, fontWeight: "800" }, status: { fontSize: 12, fontWeight: "800" }, cardBody: { marginTop: 7, lineHeight: 20 }, empty: { textAlign: "center", padding: 30 }, gate: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 } });
