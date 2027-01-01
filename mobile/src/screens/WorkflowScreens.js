import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Platform, SafeAreaView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import api, { formatApiError } from "../api";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { useAuth } from "../AuthContext";
import { useThemeMode } from "../ThemeContext";
import LocationPicker, { selectionIds } from "../components/LocationPicker";
import { WantedMatchesMobile } from "../components/NovelBitsMobile";
import BuyMarketMobile from "../components/BuyMarketMobile";
import { colors } from "../theme";
import { toLatinDigits } from "../latinDigits";

const safeGet=(o,k)=>{try{return o&&typeof o==="object"?o[k]:undefined;}catch(_){return undefined;}};
const asObj=(v)=>v&&typeof v==="object"&&!Array.isArray(v)?v:null;
const CTRL_RE=/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const CTRL_TEST=/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069\uFEFF]/;
const str=(v,max)=>typeof v==="string"?v.slice(0,max).replace(CTRL_RE,""):"";
const idVal=(v)=>{if(typeof v==="number"&&Number.isSafeInteger(v)&&v>=0)return v;if(typeof v==="string"&&v.length<=160){const id=v.trim();if(id&&id!=="."&&id!==".."&&!/\s/.test(id)&&!CTRL_TEST.test(id))return id.slice(0,128);}return null;};
const paletteOf=(ctx)=>{const raw=asObj(safeGet(ctx,"palette"))||{};const out={};for(const k of ["bg","text","muted","surface","border","borderStrong","primary","onMedia","danger"])out[k]=str(safeGet(raw,k),64)||undefined;return Object.freeze(out);};
const primFields=(o)=>{const out={};let keys=[];try{keys=Object.keys(o).slice(0,60);}catch(_){return out;}for(const k of keys){if(k==="__proto__"||k==="constructor"||k==="prototype")continue;const v=safeGet(o,k);if(typeof v==="string")out[k]=str(v,2000);else if(typeof v==="number"&&Number.isFinite(v))out[k]=v;else if(typeof v==="boolean"||v===null)out[k]=v;}return out;};
const tryCall=(fn,fb)=>{try{const v=fn();return v===undefined?fb:v;}catch(_){return fb;}};

const detailText=(e,fb)=>{const d=str(safeGet(safeGet(safeGet(e,"response"),"data"),"detail"),300);return d||fb;};
const cleanRow=(raw)=>{const o=asObj(raw);if(!o)return null;const id=idVal(safeGet(o,"id"));return Object.freeze({...primFields(o),id:id===null?"":id,title:str(safeGet(o,"title"),300),subject:str(safeGet(o,"subject"),300),description:str(safeGet(o,"description"),2000),message:str(safeGet(o,"message"),2000),status:str(safeGet(o,"status"),60).trim().toLowerCase()});};
const cleanRows=(v)=>{if(!Array.isArray(v))return Object.freeze([]);const out=[];const seen=new Set();for(let i=0;i<Math.min(v.length,500)&&out.length<500;i++){let raw;try{raw=v[i];}catch(_){continue;}const r=cleanRow(raw);if(r&&(r.id===""||!seen.has(String(r.id)))){if(r.id!=="")seen.add(String(r.id));out.push(r);}}return Object.freeze(out);};
const FORM_KEYS=Object.freeze(["title","category","subcategory","keywords","condition","city","description","budget_min","budget_max","subject","message","priority"]);
const cleanForm=(v,buy)=>{const o=asObj(v)||{};const base=buy?{title:"",category:"",subcategory:"",keywords:"",condition:"",alerts_enabled:true,city:"",location:{},region_id:null,city_id:null,district_id:null,location_id:null,description:"",budget_min:"",budget_max:""}:{subject:"",message:"",category:"general",priority:"normal"};for(const k of FORM_KEYS){if(k in base){const max=k==="description"||k==="message"?2000:300;base[k]=str(safeGet(o,k),max)||base[k];}}if(!buy){if(base.priority==="urgent")base.priority="high";if(!["low","normal","high"].includes(base.priority))base.priority="normal";if(!["general","account","listing","chat","safety","technical","other"].includes(base.category))base.category="general";}if(buy){base.alerts_enabled=safeGet(o,"alerts_enabled")!==false;base.location=primFields(asObj(safeGet(o,"location"))||{});for(const k of ["region_id","city_id","district_id","location_id"])base[k]=idVal(safeGet(o,k));}return base;};
const budgetVal=(v)=>{if(typeof v==="number")return Number.isFinite(v)&&v>=0?Math.min(1000000000000,v):null;const s=toLatinDigits(str(v,32)).trim();if(!/^\d+(\.\d+)?$/.test(s))return null;const n=Number(s);return Number.isFinite(n)?Math.min(1000000000000,n):null;};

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
  const themeCtx = asObj(useThemeMode());
  const palette = paletteOf(themeCtx);
  const s = makeStyles_s(palette);
  const valueClean = str(safeGet(p, "value"), 2000);
  const placeholderClean = str(safeGet(p, "placeholder"), 300);
  const multilineClean = safeGet(p, "multiline") === true;
  const kb = safeGet(p, "keyboardType");
  const onChange = safeGet(p, "onChangeText");
  const handle = (v) => { if (typeof onChange === "function") tryCall(() => onChange(str(v, 2000)), undefined); };
  return <TextInput accessibilityLabel={placeholderClean} value={valueClean} onChangeText={handle} placeholder={placeholderClean} placeholderTextColor={palette.textMuted} keyboardType={["default","numeric","decimal-pad","email-address","phone-pad"].includes(kb) ? kb : undefined} multiline={multilineClean} style={[s.field, { color: palette.text, backgroundColor: palette.surface, borderColor: palette.border }, multilineClean && s.multiline]} />;
}

function WorkflowScreen(props) { 
  const p = asObj(props) || {};
  const kind = safeGet(p, "kind");
  const navigation = asObj(safeGet(p, "navigation"));
  const i18nCtx = asObj(useI18n());
  const tRaw = safeGet(i18nCtx, "t");
  const t = typeof tRaw === "function" ? (k) => { const v = tryCall(() => tRaw(k), k); return typeof v === "string" && v && !CTRL_TEST.test(v.slice(0, 300)) ? v.slice(0, 300) : k; } : (k) => k;
  const authCtx = asObj(useAuth());
  const user = asObj(safeGet(authCtx, "user"));
  const countryCtx = asObj(useCountry());
  const countryRaw = str(safeGet(countryCtx, "country"), 8).trim();
  const country = /^[A-Za-z]{2}$/.test(countryRaw) ? countryRaw.toUpperCase() : undefined;
  const themeCtx = asObj(useThemeMode());
  const palette = paletteOf(themeCtx);
  const s = makeStyles_s(palette);
  const buy = kind === "buy";
  const prefillTitle = buy ? str(safeGet(safeGet(safeGet(p, "route"), "params"), "prefillTitle"), 200).trim() : "";
  // AI-assistant escalation lands here with a transcript prefill;
  // the user reviews/edits and sends the ticket themselves.
  const prefillSubject = !buy ? str(safeGet(safeGet(safeGet(p, "route"), "params"), "prefillSubject"), 200).trim() : "";
  const prefillMessage = !buy ? str(safeGet(safeGet(safeGet(p, "route"), "params"), "prefillMessage"), 1800).trim() : "";
  const [rows, setRows] = useState([]);
  const [tab, setTab] = useState("mine");
  const [cats, setCats] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [loadError, setLoadError] = useState("");
  const [optionalOpen, setOptionalOpen] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [moreBusy, setMoreBusy] = useState(false);
  const [form, setForm] = useState(buy ? { title: prefillTitle, category: "", subcategory: "", keywords: "", condition: "", alerts_enabled: true, city: "", location: {}, region_id: null, city_id: null, district_id: null, location_id: null, description: "", budget_min: "", budget_max: "" } : { subject: prefillSubject, message: prefillMessage, category: "general", priority: "normal" });
  const prefillAppliedRef = useRef(prefillMessage);
  useEffect(() => {
    // Screen already mounted when escalation navigates to it:
    // apply a NEW prefill once, never clobber later typing.
    if (buy || !prefillMessage || prefillAppliedRef.current === prefillMessage) return;
    prefillAppliedRef.current = prefillMessage;
    setForm((x) => ({ ...cleanForm(x, buy), subject: prefillSubject || cleanForm(x, buy).subject, message: prefillMessage }));
  }, [buy, prefillSubject, prefillMessage]);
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
  const guestLogin = () => navigate("Login", { returnTo: buy ? "BuyRequests" : "Support", ...(!buy && prefillMessage ? { returnParams: { prefillSubject, prefillMessage } } : {}) });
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
      const res = await api.get(buy ? "/buy-requests/mine" : "/support/tickets", { params: buy ? { country_code: country, limit: 50, offset: 0 } : { country_code: country } });
      const _data = safeGet(res, "data"); const _items = Array.isArray(_data) ? _data : safeGet(_data, "items");
      setRows(cleanRows(_items));
      setHasMore(buy && Array.isArray(_items) && _items.length >= 50);
      return true;
    } catch (e) {
      setRows([]);
      const formatted = typeof formatApiError === "function" ? str(tryCall(() => formatApiError(e), ""), 300) : "";
      setLoadError(formatted || saveFailText);
      return false;
    } finally { loadRef.current = false; setLoading(false); }
  }, [buy, country, user]);
  useEffect(() => { load(); }, [load]);
  const loadMore = async () => {
    if (!buy || moreBusy || !hasMore) return false;
    setMoreBusy(true);
    try {
      const res = await api.get("/buy-requests/mine", { params: { country_code: country, limit: 50, offset: rowsClean.length } });
      const _data = safeGet(res, "data");
      const _items = Array.isArray(_data) ? _data : safeGet(_data, "items");
      setRows((prev) => cleanRows([...cleanRows(prev), ...(Array.isArray(_items) ? _items : [])]));
      setHasMore(Array.isArray(_items) && _items.length >= 50);
      return true;
    } catch (_) { return false; } finally { setMoreBusy(false); }
  };
  useEffect(() => {
    if (!buy) return undefined;
    let cancelled = false;
    api.get("/meta/categories", { params: { country_code: country, view: "summary" } })
      .then(({ data }) => { if (!cancelled) setCats(Array.isArray(data?.items) ? data.items : (Array.isArray(data) ? data : [])); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [buy, country]);
  useEffect(() => { if (buy) setForm((x) => ({ ...cleanForm(x, buy), location: {}, city: "", region_id: null, city_id: null, district_id: null, location_id: null })); }, [country, buy]);
  const submit = async () => {
    if (busyRef.current === true) return false;
    if (buy ? !formClean.title.trim() : (!formClean.subject.trim() || !formClean.message.trim())) { setNotice(saveFailText); return false; }
    busyRef.current = true;
    setBusy(true); setNotice("");
    try {
      const { location: _locSel, keywords: kwRaw, ...formRest } = formClean;
      const bMin = budgetVal(formClean.budget_min); const bMax = budgetVal(formClean.budget_max);
      if (buy && ((formClean.budget_min.trim() && bMin === null) || (formClean.budget_max.trim() && bMax === null))) { setNotice(t("الميزانية غير صالحة")); busyRef.current = false; setBusy(false); return false; }
      if (buy && bMin !== null && bMax !== null && bMin > bMax) { setNotice(t("الميزانية من أكبر من الميزانية إلى")); busyRef.current = false; setBusy(false); return false; }
      const keywords = buy ? (kwRaw.split(/[,،]/).map((x) => x.trim()).filter(Boolean).slice(0, 16).length ? kwRaw.split(/[,،]/).map((x) => x.trim()).filter(Boolean).slice(0, 16) : formClean.title.split(/\s+/).map((x) => x.trim()).filter(Boolean).slice(0, 16)) : undefined; // i18n-data: label/sample translated at render
      await api.post(buy ? "/buy-requests" : "/support/tickets", { ...formRest, ...(buy ? { country_code: country, budget_min: bMin, budget_max: bMax, keywords, condition: formClean.condition || undefined, subcategory: formClean.subcategory || undefined } : {}) });
      setNotice(t("تم الحفظ بنجاح"));
      setForm(buy ? { title: "", category: "", subcategory: "", keywords: "", condition: "", alerts_enabled: true, city: "", location: {}, region_id: null, city_id: null, district_id: null, location_id: null, description: "", budget_min: "", budget_max: "" } : { subject: "", message: "", category: "general", priority: "normal" });
      await load();
      return true;
    } catch (e) { setNotice(detailText(e, saveFailText)); return false; } finally { busyRef.current = false; setBusy(false); }
  };
  if (!user) return <SafeAreaView style={[s.root, { backgroundColor: palette.bg }]} testID={buy ? "buy-requests-screen" : "support-screen"}><View style={s.gate} testID={buy ? "buy-requests-guest" : "support-guest"}><Text style={[s.caption, { color: palette.textMuted, textAlign: "center" }]}>{t("يجب تسجيل الدخول أولاً")}</Text><TouchableOpacity accessibilityRole="button" accessibilityLabel={loginText} onPress={guestLogin} style={[s.button, { backgroundColor: palette.primary, paddingHorizontal: 28 }]} testID={buy ? "buy-requests-guest-login-btn" : "support-guest-login-btn"}><Text style={s.buttonText}>{loginText}</Text></TouchableOpacity></View></SafeAreaView>;
  return <SafeAreaView style={[s.root, { backgroundColor: palette.bg }]} testID={buy ? "buy-requests-screen" : "support-screen"}><KeyboardAvoidingView style={s.flex} behavior={safeGet(Platform, "OS") === "ios" ? "padding" : undefined}><FlatList data={buy && tab === "market" ? [] : rowsClean} keyExtractor={keyOf} {...FLAT_PERF} refreshing={loadingClean} onRefresh={load} contentContainerStyle={s.content} ListHeaderComponent={<View><Text accessibilityRole="header" style={[s.title, { color: palette.text }]}>{t(buy ? "طلبات الشراء" : "الدعم والمساعدة")}</Text><Text style={[s.caption, { color: palette.textMuted }]}>{t(buy ? "اطلب منتجًا أو خدمة في الدولة المختارة" : "أنشئ تذكرة وتابع حالتها")}</Text>{buy ? <View style={s.row}>
            <TouchableOpacity accessibilityRole="button" testID="buy-tab-mine" onPress={() => setTab("mine")} style={[s.chip, tab === "mine" && { backgroundColor: palette.primary }]}><Text style={[s.chipText, tab === "mine" && { color: palette.onMedia }]}>{t("طلباتي")}</Text></TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" testID="buy-tab-market" onPress={() => setTab("market")} style={[s.chip, tab === "market" && { backgroundColor: palette.primary }]}><Text style={[s.chipText, tab === "market" && { color: palette.onMedia }]}>{t("سوق الطلبات")}</Text></TouchableOpacity>
          </View> : null}
          {buy && tab === "market" ? <BuyMarketMobile navigation={navigation} /> : buy ? <><Field value={formClean.title} onChangeText={(v) => set("title", v)} placeholder={t("عنوان الطلب")} /><Text style={[s.section, { color: palette.text, marginTop: 4 }]}>{t("الفئة")}</Text>
          <View style={s.chips}>{cats.map((c) => {  const key = str(c.key || c.slug, 64); const name = str(c.name_ar || c.name || key, 80); return key ? <TouchableOpacity key={key} accessibilityRole="button" testID={`buy-cat-${key}`} accessibilityState={{ selected: formClean.category === key }} onPress={() => { set("category", key); set("subcategory", ""); }} style={[s.chip, formClean.category === key && { backgroundColor: palette.primary }]}><Text style={[s.chipText, formClean.category === key && { color: palette.onMedia }]}>{name}</Text></TouchableOpacity> : null; })}</View>
          <TouchableOpacity accessibilityRole="button" testID="buy-optional-toggle" accessibilityState={{ expanded: optionalOpen }} onPress={() => setOptionalOpen(!optionalOpen)} style={[s.chip, { alignSelf: "flex-start" }]}><Text style={[s.chipText, { color: palette.primaryText }]}>{optionalOpen ? t("إخفاء التفاصيل الاختيارية") : t("تفاصيل اختيارية (الميزانية، الموقع، الحالة، الكلمات المفتاحية)")}</Text></TouchableOpacity>
          {optionalOpen && <>{(() => { const cat = cats.find((c) => str(c.key || c.slug, 64) === formClean.category); const subs = Array.isArray(cat?.subcategories) ? cat.subcategories : []; return subs.length ? <View style={s.chips}>{subs.map((sub) => {  const key = str(sub.key || sub.slug, 64); const name = str(sub.name_ar || sub.name || key, 80); return key ? <TouchableOpacity key={key} accessibilityRole="button" testID={`buy-sub-${key}`} accessibilityState={{ selected: formClean.subcategory === key }} onPress={() => set("subcategory", formClean.subcategory === key ? "" : key)} style={[s.chip, formClean.subcategory === key && { backgroundColor: palette.primary }]}><Text style={[s.chipText, formClean.subcategory === key && { color: palette.onMedia }]}>{name}</Text></TouchableOpacity> : null; })}</View> : null; })()}<Text style={[s.section, { color: palette.text, marginTop: 4 }]}>{t("الموقع")}</Text><LocationPicker country={country || "SA"} value={formClean.location || {}} onChange={onLocationChange} /><View style={s.row}><Field value={formClean.budget_min} onChangeText={(v) => set("budget_min", v)} placeholder={t("الميزانية من")} keyboardType="numeric" /><Field value={formClean.budget_max} onChangeText={(v) => set("budget_max", v)} placeholder={t("الميزانية إلى")} keyboardType="numeric" /></View></>}<Field value={formClean.description} onChangeText={(v) => set("description", v)} placeholder={t("وصف الطلب")} multiline />
          {optionalOpen && <><Field value={formClean.keywords} onChangeText={(v) => set("keywords", v)} placeholder={t("كلمات مفتاحية مفصولة بفواصل")} />
          <View style={s.chips}>{[["", "أي حالة"], ["new", "جديد"], ["used", "مستعمل"]].map(([v, label]) => <TouchableOpacity key={v || "any"} accessibilityRole="button" testID={`buy-cond-${v || "any"}`} accessibilityState={{ selected: formClean.condition === v }} onPress={() => set("condition", v)} style={[s.chip, formClean.condition === v && { backgroundColor: palette.primary }]}><Text style={[s.chipText, formClean.condition === v && { color: colors.onMedia }]}>{t(label)}</Text></TouchableOpacity>)}</View>
          </>}<TouchableOpacity accessibilityRole="button" testID="buy-alerts-toggle" accessibilityState={{ selected: formClean.alerts_enabled }} onPress={() => setForm((x) => ({ ...cleanForm(x, buy), alerts_enabled: !cleanForm(x, buy).alerts_enabled }))} style={[s.chip, formClean.alerts_enabled && { backgroundColor: palette.primary }]}><Text style={[s.chipText, formClean.alerts_enabled && { color: palette.onMedia }]}>{t("تنبيهي عند ظهور إعلان مطابق")}</Text></TouchableOpacity>
          </> : <><Field value={formClean.subject} onChangeText={(v) => set("subject", v)} placeholder={t("موضوع التذكرة")} /><Field value={formClean.message} onChangeText={(v) => set("message", v)} placeholder={t("اكتب رسالتك")} multiline /></>}{!(buy && tab === "market") && <TouchableOpacity accessibilityRole="button" accessibilityLabel={submitText} accessibilityState={{ disabled: busyClean, busy: busyClean }} disabled={busyClean} onPress={submit} style={[s.button, { backgroundColor: palette.primary }]}><Text style={s.buttonText}>{busyClean ? t("جاري الحفظ...") : submitText}</Text></TouchableOpacity>}{noticeClean ? <Text accessibilityRole="alert" style={[s.notice, { color: palette.text }]}>{noticeClean}</Text> : null}{!(buy && tab === "market") && <Text style={[s.section, { color: palette.text }]}>{t(buy ? "طلباتي السابقة" : "السجلات السابقة")}</Text>}</View>} renderItem={({ item: rawItem }) => { const item = cleanRow(rawItem) || { id: "", title: "", subject: "", description: "", message: "", status: "" }; const card = <><View style={s.cardHeader}><Text style={[s.cardTitle, { color: palette.text }]}>{item.title || item.subject}</Text><Text style={[s.status, { color: palette.primaryText }]}>{{ open: t("مفتوحة"), waiting_user: t("بانتظار ردك"), waiting_support: t("بانتظار الدعم"), closed: t("مغلقة") }[item.status] || item.status}</Text></View><Text style={[s.cardBody, { color: palette.textMuted }]}>{item.description || item.message}</Text>{!buy && <Text style={[s.cardBody, { color: palette.primaryText, fontWeight: "800" }]}>{t("عرض التفاصيل والردود")}</Text>}</>; return buy ? <View testID={`buy-request-${item.id}`} style={[s.card, { backgroundColor: palette.surface, borderColor: String(safeGet(safeGet(safeGet(p, "route"), "params"), "request") || "") === String(item.id) ? palette.primary : palette.border, borderWidth: String(safeGet(safeGet(safeGet(p, "route"), "params"), "request") || "") === String(item.id) ? 2 : 1 }]}>{card}<WantedMatchesMobile request={item} navigation={navigation} onChanged={load} /></View> : <TouchableOpacity accessibilityRole="button" accessibilityLabel={item.title || item.subject} onPress={() => openTicket(item)} style={[s.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID={`support-ticket-${item.id}`}>{card}</TouchableOpacity>; }} ListFooterComponent={buy && tab === "mine" && hasMore ? <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("عرض المزيد")} accessibilityState={{ disabled: moreBusy, busy: moreBusy }} disabled={moreBusy} onPress={loadMore} testID="buy-mine-more" style={[s.button, { backgroundColor: palette.primary }]}><Text style={s.buttonText}>{moreBusy ? t("جاري التحميل...") : `${t("عرض المزيد")} (${rowsClean.length})`}</Text></TouchableOpacity> : null} ListEmptyComponent={loadingClean ? <ActivityIndicator color={palette.primary} /> : loadErrorClean ? <View><Text accessibilityRole="alert" style={[s.empty, { color: palette.danger }]}>{loadErrorClean}</Text><TouchableOpacity accessibilityRole="button" accessibilityLabel={retryText} onPress={load} testID="workflow-retry"><Text style={[s.empty, { color: palette.primaryText, fontWeight: "900", paddingTop: 0 }]}>{retryText}</Text></TouchableOpacity></View> : <Text style={[s.empty, { color: palette.textMuted }]}>{t("لا توجد بيانات بعد")}</Text>} /></KeyboardAvoidingView></SafeAreaView>;
}
export function BuyRequestsScreen(props) { const p = asObj(props) || {}; return <WorkflowScreen kind="buy" navigation={safeGet(p, "navigation")} route={safeGet(p, "route")} />; }
export function SupportTicketsScreen(props) { const p = asObj(props) || {}; return <WorkflowScreen kind="support" navigation={safeGet(p, "navigation")} route={safeGet(p, "route")} />; }
const makeStyles_s = (palette) => StyleSheet.create({ root: { flex: 1 }, flex: { flex: 1 }, content: { padding: 16, paddingBottom: 40 }, title: { fontSize: 25, fontWeight: "900", marginBottom: 4 }, caption: { fontSize: 14, marginBottom: 14 }, field: { flex: 1, minHeight: 46, borderWidth: 1, borderRadius: 14, paddingHorizontal: 13, marginBottom: 10, fontSize: 16 }, multiline: { minHeight: 92, paddingTop: 12, textAlignVertical: "top" }, row: { flexDirection: "row", gap: 8 }, button: { borderRadius: 15, paddingVertical: 14, alignItems: "center", marginTop: 3 }, buttonText: { color: palette.onPrimary, fontWeight: "800", fontSize: 16 }, notice: { marginTop: 10, textAlign: "center" }, section: { marginTop: 24, marginBottom: 10, fontSize: 18, fontWeight: "800" }, card: { borderWidth: 1, borderRadius: 16, padding: 14, marginBottom: 10 }, cardHeader: { flexDirection: "row", justifyContent: "space-between", gap: 10 }, cardTitle: { flex: 1, fontSize: 16, fontWeight: "800" }, status: { fontSize: 12, fontWeight: "800" }, cardBody: { marginTop: 7, lineHeight: 20 }, empty: { textAlign: "center", padding: 30 }, chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 10 }, chip: { minHeight: 44, justifyContent: "center", borderWidth: 1, borderColor: palette.borderStrong, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7, marginBottom: 8 }, chipText: { fontSize: 14, fontWeight: "700" }, gate: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 } });
