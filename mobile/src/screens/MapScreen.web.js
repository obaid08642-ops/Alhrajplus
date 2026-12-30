import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, SafeAreaView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { Search as SearchIcon } from "lucide-react-native";
import api from "../api";
import { useThemeMode } from "../ThemeContext";
import { font } from "../theme";
import { EmptyState, ErrorState, Skeleton } from "../components/ui";
import { useNavigation } from "@react-navigation/native";
import { useI18n } from "../I18nContext";
import StandaloneFloatingTabBar from "../components/StandaloneFloatingTabBar";
import { cleanMapPins, isTimeoutError } from "../reelsMap";

const safeGet=(o,k)=>{try{return o&&typeof o==="object"?o[k]:undefined;}catch(_){return undefined;}};
const asObj=(v)=>v&&typeof v==="object"&&!Array.isArray(v)?v:null;
const str=(v,max)=>typeof v==="string"?v.slice(0,max):"";
const idVal=(v)=>{if(typeof v==="number"&&Number.isFinite(v))return v;if(typeof v==="string"&&v.trim())return v.trim().slice(0,128);return null;};
const tryCall=(fn,fb)=>{try{const v=fn();return v===undefined?fb:v;}catch(_){return fb;}};

const cleanItem=(raw)=>{const o=asObj(raw);if(!o)return null;const id=idVal(safeGet(o,"id"));if(id===null)return null;return {...tryCall(()=>({...o}),{}),id,title:str(safeGet(o,"title"),300),city:str(safeGet(o,"city"),120)};};
const cleanItems=(v)=>{if(!Array.isArray(v))return[];const out=[];const seen=new Set();for(let i=0;i<v.length&&out.length<100;i++){let raw;try{raw=v[i];}catch(_){continue;}const it=cleanItem(raw);if(it&&!seen.has(String(it.id))){seen.add(String(it.id));out.push(it);}}return out;};

// The consumer web experience owns its map implementation. This export target
// remains a simple, accessible list without embedding a browser inside Mobile.
export default function MapScreenWeb() {
  const { palette } = useThemeMode();
  const styles = makeStyles(palette);
  const i18nCtx = asObj(tryCall(() => useI18n(), null));
  const tRaw = safeGet(i18nCtx, "t");
  const t = typeof tRaw === "function" ? (k) => { const v = tryCall(() => tRaw(k), k); return typeof v === "string" && v ? v : k; } : (k) => k;
  const nav = asObj(tryCall(() => useNavigation(), null));
  const [items, setItems] = useState([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [retryTick, setRetryTick] = useState(0);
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
      setLoading(true); setLoadError("");
      const res = await api.get("/listings/map/nearby", {
        params: { limit: 200, ...(queryClean.trim() ? { q: queryClean.trim() } : {}) },
        timeout: 15000,
      });
      const data = safeGet(res, "data");
      if (aliveRef.current) {
        if (!data || !Array.isArray(data.items)) {
          setItems([]); setLoadError(t("تعذر قراءة بيانات الخريطة"));
        } else setItems(cleanMapPins(data.items));
      }
    } catch (err) {
      if (aliveRef.current) {
        setItems([]);
        setLoadError(isTimeoutError(err)
          ? t("انتهت مهلة تحميل الخريطة، تحقق من الاتصال وحاول مجددًا")
          : t("تعذر تحميل الإعلانات على الخريطة"));
      }
    } finally { if (aliveRef.current) setLoading(false); }
  };

  useEffect(() => {
    aliveRef.current = true;
    const timer = tryCall(() => setTimeout(() => { load(); }, 250), null);
    return () => { aliveRef.current = false; tryCall(() => clearTimeout(timer), undefined); };
  }, [query, retryTick]);

  const q = queryClean.trim().toLowerCase();
  const visible = itemsClean;
  return <SafeAreaView style={styles.wrap}>
    <View style={styles.header}>
      <Text accessibilityRole="header" style={styles.title}>{titleText}</Text>
      <View style={styles.searchRow}><SearchIcon size={16} color={palette.primary} /><TextInput accessibilityLabel={searchPlaceholder} value={queryClean} onChangeText={onQueryChange} placeholder={searchPlaceholder} placeholderTextColor={palette.textMuted} style={styles.searchInput} /></View>
    </View>
    {loadingClean ? <View style={styles.list} testID="map-loading-skeleton"><Skeleton variant="list" lines={5} /></View>
      : loadError ? <View testID="map-error"><View testID="map-retry-btn"><ErrorState title={loadError} retryLabel={t("إعادة المحاولة")} onRetry={() => setRetryTick((n) => n + 1)} /></View></View>
      : visible.length === 0 ? <View testID="map-empty"><EmptyState icon="pin" title={t("لا توجد إعلانات بإحداثيات مطابقة في هذه المنطقة")} /></View>
      : <View style={styles.list}>{visible.map(item => <TouchableOpacity key={item.id} accessibilityRole="button" accessibilityLabel={item.title || listingText} style={styles.item} onPress={() => openItem(item)}><Text style={styles.itemTitle}>{item.title || listingText}</Text><Text style={styles.itemMeta}>{[item.city || locationText, item.price != null && item.price > 0 ? `${item.price.toLocaleString()} ${item.currency_code}` : "", item.distance_km != null ? `${item.distance_km} ${t("كم")}` : ""].filter(Boolean).join(" · ")}</Text></TouchableOpacity>)}</View>}
    <StandaloneFloatingTabBar />
  </SafeAreaView>;
}

const makeStyles = (palette) => StyleSheet.create({
  wrap: { flex: 1, backgroundColor: palette.bg }, header: { paddingHorizontal: 14, paddingVertical: 12, backgroundColor: palette.surface, borderBottomWidth: 1, borderBottomColor: palette.border }, title: { fontSize: 19, fontFamily: font.headingFamily, fontWeight: "700", color: palette.text, textAlign: "right" }, searchRow: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: palette.surface, borderWidth: 2, borderColor: palette.borderStrong, borderRadius: 999, paddingHorizontal: 16, minHeight: 52, marginTop: 8 }, searchInput: { flex: 1, fontSize: 13, color: palette.text, textAlign: "right", paddingVertical: 0 }, loading: { marginTop: 36 }, list: { padding: 12, gap: 8 }, item: { minHeight: 44, justifyContent: "center", borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface, borderRadius: 20, padding: 14 }, itemTitle: { color: palette.text, textAlign: "right", fontWeight: "800" }, itemMeta: { marginTop: 4, color: palette.textMuted, textAlign: "right", fontSize: 12 },
});
