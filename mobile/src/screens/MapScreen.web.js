import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { Search as SearchIcon } from "lucide-react-native";
import api from "../api";
import { useThemeMode } from "../ThemeContext";
import { font } from "../theme";
import { EmptyState, ErrorState, Skeleton } from "../components/ui";
import { useNavigation } from "@react-navigation/native";
import { useI18n } from "../I18nContext";
import StandaloneFloatingTabBar from "../components/StandaloneFloatingTabBar";
import { cleanMapPins, isTimeoutError, MAP_BOTTOM_RESERVE } from "../reelsMap";
import { CategoryIcon } from "../components/ui/CategoryIcon";

const safeGet=(o,k)=>{try{return o&&typeof o==="object"?o[k]:undefined;}catch(_){return undefined;}};
const asObj=(v)=>v&&typeof v==="object"&&!Array.isArray(v)?v:null;
const str=(v,max)=>typeof v==="string"?v.slice(0,max):"";
const idVal=(v)=>{if(typeof v==="number"&&Number.isFinite(v))return v;if(typeof v==="string"&&v.trim())return v.trim().slice(0,128);return null;};
const tryCall=(fn,fb)=>{try{const v=fn();return v===undefined?fb:v;}catch(_){return fb;}};

const cleanItem=(raw)=>{const o=asObj(raw);if(!o)return null;const id=idVal(safeGet(o,"id"));if(id===null)return null;return {...tryCall(()=>({...o}),{}),id,title:str(safeGet(o,"title"),300),city:str(safeGet(o,"city"),120)};};
const cleanItems=(v)=>{if(!Array.isArray(v))return[];const out=[];const seen=new Set();for(let i=0;i<v.length&&out.length<100;i++){let raw;try{raw=v[i];}catch(_){continue;}const it=cleanItem(raw);if(it&&!seen.has(String(it.id))){seen.add(String(it.id));out.push(it);}}return out;};

// The consumer web experience owns its map implementation. This export target
// remains a simple, accessible list without embedding a browser inside Mobile.
export default function MapScreenWeb(props) {
  const routeParams = asObj(safeGet(asObj(safeGet(props, "route")), "params")) || {};
  const paramKey = (v) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v.trim()) ? v.trim() : "");
  const linkCategory = paramKey(routeParams.category);
  const linkSub = paramKey(routeParams.sub);
  const linkCategoryId = paramKey(routeParams.category_id);
  const linkSubcategoryId = paramKey(routeParams.subcategory_id);
  const { palette } = useThemeMode();
  const styles = makeStyles(palette);
  const i18nCtx = asObj(useI18n());
  const tRaw = safeGet(i18nCtx, "t");
  const t = typeof tRaw === "function" ? (k) => { const v = tryCall(() => tRaw(k), k); return typeof v === "string" && v ? v : k; } : (k) => k;
  const nav = asObj(useNavigation());
  const [items, setItems] = useState([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [retryTick, setRetryTick] = useState(0);
  const [categories, setCategories] = useState([]);
  const [categoryId, setCategoryId] = useState(linkCategoryId);
  const [subcategoryId, setSubcategoryId] = useState(linkSubcategoryId);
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
        params: { limit: 200, ...(queryClean.trim() ? { q: queryClean.trim() } : {}), ...((subcategoryId || categoryId) ? { category_id: subcategoryId || categoryId } : {}) },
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
  }, [query, retryTick, categoryId, subcategoryId]);

  useEffect(() => {
    let alive = true;
    api.get("/meta/categories", { params: { view: "summary" } })
      .then(({ data }) => {
        if (!alive) return;
        const rows = Array.isArray(data?.items) ? data.items : [];
        const mapped = rows.filter((c) => c && typeof c.id === "string" && c.key !== "all").slice(0, 50)
          .map((c) => ({ id: c.id, key: String(c.key || "").slice(0, 64), name: String(c.name_ar || c.name || "").slice(0, 60),
            subcategories: (Array.isArray(c.subcategories) ? c.subcategories : [])
              .filter((x) => x && typeof x.id === "string").slice(0, 100)
              .map((x) => ({ id: x.id, key: String(x.key || "").slice(0, 64), name: String(x.name_ar || x.name || "").slice(0, 60) })) }));
        setCategories(mapped);
        if (linkCategory && !linkCategoryId) {
          const parent = mapped.find((c) => c.key === linkCategory);
          if (parent) {
            setCategoryId((prev) => prev || parent.id);
            if (linkSub && !linkSubcategoryId) {
              const sub = parent.subcategories.find((x) => x.key === linkSub);
              if (sub) setSubcategoryId((prev) => prev || sub.id);
            }
          }
        }
      }).catch(() => { if (alive) setCategories([]); });
    return () => { alive = false; };
  }, []);

  const q = queryClean.trim().toLowerCase();
  const visible = itemsClean;
  return <SafeAreaView style={styles.wrap}>
    <View style={styles.header}>
      <Text accessibilityRole="header" style={styles.title}>{titleText}</Text>
      <View style={styles.searchRow}><SearchIcon size={20} color={palette.primaryText} /><TextInput accessibilityLabel={searchPlaceholder} value={queryClean} onChangeText={onQueryChange} placeholder={searchPlaceholder} placeholderTextColor={palette.textMuted} style={styles.searchInput} testID="map-search-input" /></View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow} testID="map-category-chips">
        {[{ id: "", key: "all", name: t("كل الفئات") }, ...categories].map((c) => (
          <TouchableOpacity key={c.id || "all"} testID={`map-category-${c.key || "all"}`}
            onPress={() => { setCategoryId(c.id); setSubcategoryId(""); }} accessibilityRole="button"
            accessibilityLabel={c.name} accessibilityState={{ selected: categoryId === c.id }}
            style={[styles.chip, categoryId === c.id && styles.chipActive]}>
            <Text style={[styles.chipText, categoryId === c.id && styles.chipTextActive]}>{c.name}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
      {(() => {
        const parent = categories.find((c) => c.id === categoryId);
        if (!parent || !parent.subcategories?.length) return null;
        return (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow} testID="map-subcategory-chips">
            {[{ id: "", key: "all", name: t("الفئة الفرعية") }, ...parent.subcategories].map((x) => (
              <TouchableOpacity key={x.id || "all"} testID={`map-subcategory-${x.key || "all"}`}
                onPress={() => setSubcategoryId(x.id)} accessibilityRole="button"
                accessibilityLabel={x.name} accessibilityState={{ selected: subcategoryId === x.id }}
                style={[styles.chip, subcategoryId === x.id && styles.chipActive]}>
                <Text style={[styles.chipText, subcategoryId === x.id && styles.chipTextActive]}>{x.name}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        );
      })()}
    </View>
    {loadingClean ? <View style={styles.list} testID="map-loading-skeleton"><Skeleton variant="list" lines={5} /></View>
      : loadError ? <View testID="map-error"><View testID="map-retry-btn"><ErrorState title={loadError} retryLabel={t("إعادة المحاولة")} onRetry={() => setRetryTick((n) => n + 1)} /></View></View>
      : visible.length === 0 ? <View testID="map-empty"><EmptyState icon="pin" title={t("لا توجد إعلانات بإحداثيات مطابقة في هذه المنطقة")} /></View>
      : <ScrollView style={styles.listScroll} contentContainerStyle={styles.list} testID="map-pin-list">{visible.map(item => <TouchableOpacity key={item.id} testID={`map-card-${item.id}`} accessibilityRole="button" accessibilityLabel={item.title || listingText} style={styles.item} onPress={() => openItem(item)}>{item.image ? <Image source={{ uri: item.image }} style={styles.itemImage} /> : <CategoryIcon category={item.category || "all"} size={56} />}<View style={styles.itemBody}>{item.is_demo ? <Text style={styles.demoBadge}>{t("عيّنة للعرض — ليست للبيع")}</Text> : null}<Text style={styles.itemTitle} numberOfLines={1}>{item.title || listingText}</Text><Text style={styles.itemPrice}>{item.price != null && item.price > 0 ? `${item.price.toLocaleString()} ${item.currency_code}` : t("السعر عند التواصل")}</Text><Text style={styles.itemMeta}>{[item.city || locationText, item.distance_km != null ? `${item.distance_km} ${t("كم")}` : ""].filter(Boolean).join(" · ")}</Text></View></TouchableOpacity>)}</ScrollView>}
    <StandaloneFloatingTabBar />
  </SafeAreaView>;
}

const makeStyles = (palette) => StyleSheet.create({
  // Bottom boundary above the floating bar: list content ends at
  // MAP_BOTTOM_RESERVE and never scrolls under the bar.
  wrap: { flex: 1, backgroundColor: palette.bg, paddingBottom: MAP_BOTTOM_RESERVE },
  header: { paddingHorizontal: 12, paddingTop: 12, paddingBottom: 4 },
  title: { fontSize: 20, fontFamily: font.headingFamily, fontWeight: "700", color: palette.text, textAlign: "auto" },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: 999, paddingHorizontal: 16, minHeight: 52, marginTop: 8, shadowColor: palette.brandBlack, shadowOpacity: 0.14, shadowRadius: 12, shadowOffset: { width: 0, height: 5 }, elevation: 5 },
  searchInput: { flex: 1, fontSize: 15, color: palette.text, textAlign: "auto", paddingVertical: 0 },
  chipsRow: { flexDirection: "row", gap: 8, paddingVertical: 10, paddingEnd: 12 },
  chip: { minHeight: 44, justifyContent: "center", paddingHorizontal: 14, borderRadius: 999, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border },
  chipActive: { backgroundColor: palette.brandBlack, borderColor: palette.brandBlack },
  chipText: { fontSize: 13, color: palette.text, fontWeight: "700" },
  chipTextActive: { color: palette.onMedia },
  loading: { marginTop: 36 },
  listScroll: { flex: 1 },
  list: { padding: 12, gap: 10 },
  item: { flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface, borderRadius: 22, padding: 10 },
  itemImage: { width: 64, height: 64, borderRadius: 16 },
  itemBody: { flex: 1, gap: 3 },
  demoBadge: { alignSelf: "flex-start", overflow: "hidden", borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, fontSize: 12, fontWeight: "900", backgroundColor: palette.warningBg, color: palette.warning },
  itemTitle: { color: palette.text, textAlign: "auto", fontWeight: "800", fontSize: 14 },
  itemPrice: { color: palette.primaryText, textAlign: "auto", fontWeight: "900", fontSize: 15 },
  itemMeta: { color: palette.textMuted, textAlign: "auto", fontSize: 12 },
});
