import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, SafeAreaView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { Search as SearchIcon } from "lucide-react-native";
import api from "../api";
import { theme } from "../theme";
import { useNavigation } from "@react-navigation/native";
import { useI18n } from "../I18nContext";
import StandaloneFloatingTabBar from "../components/StandaloneFloatingTabBar";

const safeGet=(o,k)=>{try{return o&&typeof o==="object"?o[k]:undefined;}catch(_){return undefined;}};
const asObj=(v)=>v&&typeof v==="object"&&!Array.isArray(v)?v:null;
const str=(v,max)=>typeof v==="string"?v.slice(0,max):"";
const idVal=(v)=>{if(typeof v==="number"&&Number.isFinite(v))return v;if(typeof v==="string"&&v.trim())return v.trim().slice(0,128);return null;};
const tryCall=(fn,fb)=>{try{const v=fn();return v===undefined?fb:v;}catch(_){return fb;}};

const themeColors = asObj(safeGet(tryCall(() => theme, null), "colors")) || {};
const cleanItem=(raw)=>{const o=asObj(raw);if(!o)return null;const id=idVal(safeGet(o,"id"));if(id===null)return null;return {...tryCall(()=>({...o}),{}),id,title:str(safeGet(o,"title"),300),city:str(safeGet(o,"city"),120)};};
const cleanItems=(v)=>{if(!Array.isArray(v))return[];const out=[];const seen=new Set();for(let i=0;i<v.length&&out.length<100;i++){let raw;try{raw=v[i];}catch(_){continue;}const it=cleanItem(raw);if(it&&!seen.has(String(it.id))){seen.add(String(it.id));out.push(it);}}return out;};

// The consumer web experience owns its map implementation. This export target
// remains a simple, accessible list without embedding a browser inside Mobile.
export default function MapScreenWeb() {
  const i18nCtx = asObj(tryCall(() => useI18n(), null));
  const tRaw = safeGet(i18nCtx, "t");
  const t = typeof tRaw === "function" ? (k) => { const v = tryCall(() => tRaw(k), k); return typeof v === "string" && v ? v : k; } : (k) => k;
  const nav = asObj(tryCall(() => useNavigation(), null));
  const [items, setItems] = useState([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const aliveRef = useRef(true);
  const itemsClean = cleanItems(items);
  const queryClean = str(query, 200);
  const loadingClean = loading === true;
  const titleText = t("خريطة الإعلانات");
  const searchPlaceholder = t("ابحث في الخريطة...");
  const listingText = t("إعلان");
  const locationText = t("موقع الإعلان");
  const onQueryChange = (v) => setQuery(str(v, 200));
  const openItem = (item) => { const clean = cleanItem(item); if (!clean) return; tryCall(() => { const navFn = safeGet(nav, "navigate"); if (typeof navFn === "function") navFn.call(nav, "ListingDetail", { id: clean.id }); }, undefined); };
  const load = async () => {
    try {
      const res = await api.get("/listings/map/nearby", { params: { limit: 100 } });
      if (aliveRef.current) setItems(cleanItems(safeGet(res, "data")));
    } catch (_) { if (aliveRef.current) setItems([]); } finally { if (aliveRef.current) setLoading(false); }
  };

  useEffect(() => {
    aliveRef.current = true;
    const timer = tryCall(() => setTimeout(() => { load(); }, 250), null);
    return () => { aliveRef.current = false; tryCall(() => clearTimeout(timer), undefined); };
  }, []);

  const q = queryClean.trim().toLowerCase();
  const visible = itemsClean.filter(item => !q || item.title.toLowerCase().includes(q));
  return <SafeAreaView style={styles.wrap}>
    <View style={styles.header}>
      <Text accessibilityRole="header" style={styles.title}>{titleText}</Text>
      <View style={styles.searchRow}><SearchIcon size={16} color={themeColors.primary} /><TextInput accessibilityLabel={searchPlaceholder} value={queryClean} onChangeText={onQueryChange} placeholder={searchPlaceholder} placeholderTextColor="#94A3B8" style={styles.searchInput} /></View>
    </View>
    {loadingClean ? <ActivityIndicator color={themeColors.primary} style={styles.loading} /> : <View style={styles.list}>{visible.map(item => <TouchableOpacity key={item.id} accessibilityRole="button" accessibilityLabel={item.title || listingText} style={styles.item} onPress={() => openItem(item)}><Text style={styles.itemTitle}>{item.title || listingText}</Text><Text style={styles.itemMeta}>{item.city || locationText}</Text></TouchableOpacity>)}</View>}
    <StandaloneFloatingTabBar />
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: themeColors.bg }, header: { padding: 12, backgroundColor: themeColors.surface, borderBottomWidth: 1, borderBottomColor: themeColors.border }, title: { fontSize: 16, fontWeight: "900", color: themeColors.text, textAlign: "right" }, searchRow: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "#F1F5F9", borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8, marginTop: 8 }, searchInput: { flex: 1, fontSize: 13, color: themeColors.text, textAlign: "right", paddingVertical: 0 }, loading: { marginTop: 36 }, list: { padding: 12, gap: 8 }, item: { borderWidth: 1, borderColor: themeColors.border, backgroundColor: themeColors.surface, borderRadius: 14, padding: 12 }, itemTitle: { color: themeColors.text, textAlign: "right", fontWeight: "800" }, itemMeta: { marginTop: 4, color: themeColors.textMuted, textAlign: "right", fontSize: 12 },
});
