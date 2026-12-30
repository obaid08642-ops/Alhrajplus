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
const CTRL_RE=/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const CTRL_TEST=/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069\uFEFF]/;
const str=(v,max)=>typeof v==="string"?v.slice(0,max).replace(CTRL_RE,""):"";
const idVal=(v)=>{if(typeof v==="number"&&Number.isSafeInteger(v)&&v>=0)return v;if(typeof v==="string"&&v.length<=160){const id=v.trim();if(id&&id!=="."&&id!==".."&&!/\s/.test(id)&&!CTRL_TEST.test(id))return id.slice(0,128);}return null;};
const paletteOf=(ctx)=>{const raw=asObj(safeGet(ctx,"palette"))||{};const out={};for(const k of ["bg","text","muted","surface","border","primary"])out[k]=str(safeGet(raw,k),64)||undefined;return Object.freeze(out);};
const primFields=(o)=>{const out={};let keys=[];try{keys=Object.keys(o).slice(0,60);}catch(_){return out;}for(const k of keys){if(k==="__proto__"||k==="constructor"||k==="prototype")continue;const v=safeGet(o,k);if(typeof v==="string")out[k]=str(v,2000);else if(typeof v==="number"&&Number.isFinite(v))out[k]=v;else if(typeof v==="boolean"||v===null)out[k]=v;}return out;};
const tryCall=(fn,fb)=>{try{const v=fn();return v===undefined?fb:v;}catch(_){return fb;}};

const detailText=(e,fb)=>{const d=str(safeGet(safeGet(safeGet(e,"response"),"data"),"detail"),300);return d||fb;};
const cleanRow=(raw)=>{const o=asObj(raw);if(!o)return null;const id=idVal(safeGet(o,"id"));return Object.freeze({...primFields(o),id:id===null?"":id,title:str(safeGet(o,"title"),300),subject:str(safeGet(o,"subject"),300),description:str(safeGet(o,"description"),2000),message:str(safeGet(o,"message"),2000),status:str(safeGet(o,"status"),60).trim().toLowerCase()});};
const cleanRows=(v)=>{if(!Array.isArray(v))return Object.freeze([]);const out=[];const seen=new Set();for(let i=0;i<Math.min(v.length,500)&&out.length<100;i++){let raw;try{raw=v[i];}catch(_){continue;}const r=cleanRow(raw);if(r&&(r.id===""||!seen.has(String(r.id)))){if(r.id!=="")seen.add(String(r.id));out.push(r);}}return Object.freeze(out);};
const FORM_KEYS=Object.freeze(["title","category","city","description","budget_min","budget_max","subject","message","priority"]);
const cleanForm=(v,buy)=>{const o=asObj(v)||{};const base=buy?{title:"",category:"",city:"",location:{},region_id:null,city_id:null,district_id:null,location_id:null,description:"",budget_min:"",budget_max:""}:{subject:"",message:"",category:"general",priority:"normal"};for(const k of FORM_KEYS){if(k in base){const max=k==="description"||k==="message"?2000:300;base[k]=str(safeGet(o,k),max)||base[k];}}if(!buy){if(base.priority==="urgent")base.priority="high";if(!["low","normal","high"].includes(base.priority))base.priority="normal";if(!["general","account","listing","chat","safety","technical","other"].includes(base.category))base.category="general";}if(buy){base.location=primFields(asObj(safeGet(o,"location"))||{});for(const k of ["region_id","city_id","district_id","location_id"])base[k]=idVal(safeGet(o,k));}return base;};
const budgetVal=(v)=>{if(typeof v==="number")return Number.isFinite(v)&&v>=0?Math.min(1000000000000,v):null;const s=str(v,32).trim();if(!/^\d+(\.\d+)?$/.test(s))return null;const n=Number(s);return Number.isFinite(n)?Math.min(1000000000000,n):null;};

// FlatList perf defaults — defined once at module scope (same values as
// MoreScreens/OtherScreens FLAT_PERF).
const FLAT_PERF = Object.freeze({
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
});

function Field(props) {
  const p = asObj(props) || {};
  const themeCtx = asObj(tryCall(() => useThemeMode(), null));
  const palette = paletteOf(themeCtx);
  const valueClean = str(safeGet(p, "value"), 2000);
  const placeholderClean = str(safeGet(p, "placeholder"), 300);
  const multilineClean = safeGet(p, "multiline") === true;
  const kb = safeGet(p, "keyboardType");
  const onChange = safeGet(p, "onChangeText");
  const handle = (v) => { if (typeof onChange === "function") tryCall(() => onChange(str(v, 2000)), undefined); };
  return <TextInput accessibilityLabel={placeholderClean} value={valueClean} onChangeText={handle} placeholder={placeholderClean} placeholderTextColor={palette.muted} keyboardType={["default","numeric","decimal-pad","email-address","phone-pad"].includes(kb) ? kb : undefined} multiline={multilineClean} style={[s.field, { color: palette.text, backgroundColor: palette.surface, borderColor: palette.border }, multilineClean && s.multiline]} />;
}

function WorkflowScreen(props) {
  const p = asObj(props) || {};
  const kind = safeGet(p, "kind");
  const navigation = asObj(safeGet(p, "navigation"));
  const i18nCtx = asObj(tryCall(() => useI18n(), null));
  const tRaw = safeGet(i18nCtx, "t");
  const t = typeof tRaw === "function" ? (k) => { const v = tryCall(() => tRaw(k), k); return typeof v === "string" && v && !CTRL_TEST.test(v.slice(0, 300)) ? v.slice(0, 300) : k; } : (k) => k;
  const authCtx = asObj(tryCall(() => useAuth(), null));
  const user = asObj(safeGet(authCtx, "user"));
  const countryCtx = asObj(tryCall(() => useCountry(), null));
  const countryRaw = str(safeGet(countryCtx, "country"), 8).trim();
  const country = /^[A-Za-z]{2}$/.test(countryRaw) ? countryRaw.toUpperCase() : undefined;
  const themeCtx = asObj(tryCall(() => useThemeMode(), null));
  const palette = paletteOf(themeCtx);
  const buy = kind === "buy";
  const prefillTitle = buy ? str(safeGet(safeGet(safeGet(p, "route"), "params"), "prefillTitle"), 200).trim() : "";
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState(buy ? { title: prefillTitle, category: "", city: "", location: {}, region_id: null, city_id: null, district_id: null, location_id: null, description: "", budget_min: "", budget_max: "" } : { subject: "", message: "", category: "general", priority: "normal" });
  const busyRef = useRef(false);
  const loadRef = useRef(false);
  const navRef = useRef(0);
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
  const navigate = (route, params) => { const now = Date.now(); if (now - navRef.current < 800) return; navRef.current = now; tryCall(() => { const navFn = safeGet(navigation, "navigate"); if (typeof navFn !== "function") return; const r = params === undefined ? navFn.call(navigation, route) : navFn.call(navigation, route, params); const c = safeGet(r, "catch"); if (typeof c === "function") c.call(r, () => {}); }, undefined); };
  const guestLogin = () => navigate("Login", { returnTo: buy ? "BuyRequests" : "Support" });
  const openTicket = (item) => { const clean = cleanRow(item); if (!clean || clean.id === "") return; navigate("SupportTicketDetail", { ticketId: clean.id }); };
  const keyOf = (x, i) => { const clean = cleanRow(x); return clean && clean.id !== "" ? String(clean.id) : "row-" + (typeof i === "number" ? i : 0); };
  const set = (key, value) => { if (!FORM_KEYS.includes(key)) return; setForm((x) => ({ ...cleanForm(x, buy), [key]: str(value, key === "description" || key === "message" ? 2000 : 300) })); };
  const onLocationChange = (next) => { const loc = primFields(asObj(next) || {}); const ids = asObj(tryCall(() => selectionIds(loc), null)) || {}; setForm((x) => ({ ...cleanForm(x, buy), location: loc, city: str(safeGet(ids, "city"), 300), region_id: idVal(safeGet(ids, "region_id")), city_id: idVal(safeGet(ids, "city_id")), district_id: idVal(safeGet(ids, "district_id")), location_id: idVal(safeGet(ids, "location_id")) })); };
  const load = useCallback(async () => {
    if (loadRef.current === true) return false;
    if (!user) { setRows([]); setLoading(false); return true; }
    loadRef.current = true;
    setLoading(true); setLoadError("");
    try {
      const res = await api.get(buy ? "/buy-requests/mine" : "/support/tickets", { params: { country_code: country } });
      const _data = safeGet(res, "data"); setRows(cleanRows(Array.isArray(_data) ? _data : safeGet(_data, "items")));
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
    if (busyRef.current === true) return false;
    if (buy ? !formClean.title.trim() : (!formClean.subject.trim() || !formClean.message.trim())) { setNotice(saveFailText); return false; }
    busyRef.current = true;
    setBusy(true); setNotice("");
    try {
      const { location: _locSel, ...formRest } = formClean;
      const bMin = budgetVal(formClean.budget_min); const bMax = budgetVal(formClean.budget_max);
      await api.post(buy ? "/buy-requests" : "/support/tickets", { ...formRest, ...(buy ? { country_code: country, budget_min: bMin !== null && bMax !== null ? Math.min(bMin, bMax) : bMin, budget_max: bMin !== null && bMax !== null ? Math.max(bMin, bMax) : bMax } : {}) });
      setNotice(t("تم الحفظ بنجاح"));
      setForm(buy ? { title: "", category: "", city: "", location: {}, region_id: null, city_id: null, district_id: null, location_id: null, description: "", budget_min: "", budget_max: "" } : { subject: "", message: "", category: "general", priority: "normal" });
      await load();
      return true;
    } catch (e) { setNotice(detailText(e, saveFailText)); return false; } finally { busyRef.current = false; setBusy(false); }
  };
  if (!user) return <SafeAreaView style={[s.root, { backgroundColor: palette.bg }]} testID={buy ? "buy-requests-screen" : "support-screen"}><View style={s.gate} testID={buy ? "buy-requests-guest" : "support-guest"}><Text style={[s.caption, { color: palette.muted, textAlign: "center" }]}>{t("يجب تسجيل الدخول أولاً")}</Text><TouchableOpacity accessibilityRole="button" accessibilityLabel={loginText} onPress={guestLogin} style={[s.button, { backgroundColor: palette.primary, paddingHorizontal: 28 }]} testID={buy ? "buy-requests-guest-login-btn" : "support-guest-login-btn"}><Text style={s.buttonText}>{loginText}</Text></TouchableOpacity></View></SafeAreaView>;
  return <SafeAreaView style={[s.root, { backgroundColor: palette.bg }]} testID={buy ? "buy-requests-screen" : "support-screen"}><KeyboardAvoidingView style={s.flex} behavior={safeGet(Platform, "OS") === "ios" ? "padding" : undefined}><FlatList data={rowsClean} keyExtractor={keyOf} {...FLAT_PERF} refreshing={loadingClean} onRefresh={load} contentContainerStyle={s.content} ListHeaderComponent={<View><Text accessibilityRole="header" style={[s.title, { color: palette.text }]}>{t(buy ? "طلبات الشراء" : "الدعم والمساعدة")}</Text><Text style={[s.caption, { color: palette.muted }]}>{t(buy ? "اطلب منتجًا أو خدمة في الدولة المختارة" : "أنشئ تذكرة وتابع حالتها")}</Text>{buy ? <><Field value={formClean.title} onChangeText={(v) => set("title", v)} placeholder={t("عنوان الطلب")} /><Field value={formClean.category} onChangeText={(v) => set("category", v)} placeholder={t("الفئة")} /><Text style={[s.section, { color: palette.text, marginTop: 4 }]}>{t("الموقع")}</Text><LocationPicker country={country || "SA"} value={formClean.location || {}} onChange={onLocationChange} /><View style={s.row}><Field value={formClean.budget_min} onChangeText={(v) => set("budget_min", v)} placeholder={t("الميزانية من")} keyboardType="numeric" /><Field value={formClean.budget_max} onChangeText={(v) => set("budget_max", v)} placeholder={t("الميزانية إلى")} keyboardType="numeric" /></View><Field value={formClean.description} onChangeText={(v) => set("description", v)} placeholder={t("وصف الطلب")} multiline /></> : <><Field value={formClean.subject} onChangeText={(v) => set("subject", v)} placeholder={t("موضوع التذكرة")} /><Field value={formClean.message} onChangeText={(v) => set("message", v)} placeholder={t("اكتب رسالتك")} multiline /></>}<TouchableOpacity accessibilityRole="button" accessibilityLabel={submitText} accessibilityState={{ disabled: busyClean, busy: busyClean }} disabled={busyClean} onPress={submit} style={[s.button, { backgroundColor: palette.primary }]}><Text style={s.buttonText}>{busyClean ? t("جاري الحفظ...") : submitText}</Text></TouchableOpacity>{noticeClean ? <Text accessibilityRole="alert" style={[s.notice, { color: palette.text }]}>{noticeClean}</Text> : null}<Text style={[s.section, { color: palette.text }]}>{t("السجلات السابقة")}</Text></View>} renderItem={({ item: rawItem }) => { const item = cleanRow(rawItem) || { id: "", title: "", subject: "", description: "", message: "", status: "" }; const card = <><View style={s.cardHeader}><Text style={[s.cardTitle, { color: palette.text }]}>{item.title || item.subject}</Text><Text style={[s.status, { color: palette.primary }]}>{{ open: t("مفتوحة"), waiting_user: t("بانتظار ردك"), waiting_support: t("بانتظار الدعم"), closed: t("مغلقة") }[item.status] || item.status}</Text></View><Text style={[s.cardBody, { color: palette.muted }]}>{item.description || item.message}</Text>{!buy && <Text style={[s.cardBody, { color: palette.primary, fontWeight: "800" }]}>{t("عرض التفاصيل والردود")}</Text>}</>; return buy ? <View style={[s.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>{card}<WantedMatchesMobile request={item} navigation={navigation} onChanged={load} /></View> : <TouchableOpacity accessibilityRole="button" accessibilityLabel={item.title || item.subject} onPress={() => openTicket(item)} style={[s.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID={`support-ticket-${item.id}`}>{card}</TouchableOpacity>; }} ListEmptyComponent={loadingClean ? <ActivityIndicator color={palette.primary} /> : loadErrorClean ? <View><Text accessibilityRole="alert" style={[s.empty, { color: "#DC2626" }]}>{loadErrorClean}</Text><TouchableOpacity accessibilityRole="button" accessibilityLabel={retryText} onPress={load} testID="workflow-retry"><Text style={[s.empty, { color: palette.primary, fontWeight: "900", paddingTop: 0 }]}>{retryText}</Text></TouchableOpacity></View> : <Text style={[s.empty, { color: palette.muted }]}>{t("لا توجد بيانات بعد")}</Text>} /></KeyboardAvoidingView></SafeAreaView>;
}
export function BuyRequestsScreen(props) { const p = asObj(props) || {}; return <WorkflowScreen kind="buy" navigation={safeGet(p, "navigation")} route={safeGet(p, "route")} />; }
export function SupportTicketsScreen(props) { const p = asObj(props) || {}; return <WorkflowScreen kind="support" navigation={safeGet(p, "navigation")} />; }
const s = StyleSheet.create({ root: { flex: 1 }, flex: { flex: 1 }, content: { padding: 16, paddingBottom: 40 }, title: { fontSize: 25, fontWeight: "900", marginBottom: 4 }, caption: { fontSize: 13, marginBottom: 14 }, field: { flex: 1, minHeight: 46, borderWidth: 1, borderRadius: 14, paddingHorizontal: 13, marginBottom: 10, fontSize: 15 }, multiline: { minHeight: 92, paddingTop: 12, textAlignVertical: "top" }, row: { flexDirection: "row", gap: 8 }, button: { borderRadius: 15, paddingVertical: 14, alignItems: "center", marginTop: 3 }, buttonText: { color: "#fff", fontWeight: "800", fontSize: 15 }, notice: { marginTop: 10, textAlign: "center" }, section: { marginTop: 24, marginBottom: 10, fontSize: 17, fontWeight: "800" }, card: { borderWidth: 1, borderRadius: 16, padding: 14, marginBottom: 10 }, cardHeader: { flexDirection: "row", justifyContent: "space-between", gap: 10 }, cardTitle: { flex: 1, fontSize: 16, fontWeight: "800" }, status: { fontSize: 12, fontWeight: "800" }, cardBody: { marginTop: 7, lineHeight: 20 }, empty: { textAlign: "center", padding: 30 }, gate: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 } });
