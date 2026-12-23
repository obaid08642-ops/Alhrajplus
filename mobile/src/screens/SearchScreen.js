// SearchScreen — advanced search with generated taxonomy filters (1G).
// Mirrors web /app/frontend/src/pages/SearchPage.js + filter bar from listings.
import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { View, Text, TextInput, FlatList, TouchableOpacity, StyleSheet, ActivityIndicator, ScrollView, Modal, StatusBar, useWindowDimensions, RefreshControl, Alert } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Search, X, ChevronLeft, SlidersHorizontal, Check, MapPin, Mic, Camera, Bookmark } from "lucide-react-native";
// expo-audio v1.1+ removed the top-level `AudioModule`/`AudioRecorder`
// named exports. Use the documented functions + grab the native AudioRecorder
// constructor from the default-export module so `new AudioRecorder(...)`
// still works without crashing the screen on mic-press.
import AudioModuleDefault from "expo-audio/build/AudioModule";
import { requestRecordingPermissionsAsync, setAudioModeAsync, RecordingPresets } from "expo-audio";
const AudioRecorder = AudioModuleDefault?.AudioRecorder;
import api from "../api";
import { useFeatureFlags } from "../featureFlags";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { useAuth } from "../AuthContext";
import { useThemeMode } from "../ThemeContext";
import { colors, radius, shadow } from "../theme";
import ListingCard from "../components/ListingCard";
import HighlightedText from "../highlight";
import LocationPicker, { selectionIds, selectionPathLabel, leafNode } from "../components/LocationPicker";
import TaxonomyFiltersMobile, { cfParams, activeFilterCount as cfActiveCount } from "../components/TaxonomyFiltersMobile";
import { LISTINGS_PAGE_LIMIT, listingPageState, nextListingPageParams, appendUniqueById } from "../cursorPaging";
import { columnsForWidth, cardWidthFor } from "../responsive";

// Same FlatList perf defaults already used by Home/Other/More screens —
// defined once at module scope so renders don't re-allocate the object.
const FLAT_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
};
const SORT_KEYS = [{
  key: "newest",
  labelKey: "الأحدث"
}, {
  key: "oldest",
  labelKey: "الأقدم"
}, {
  key: "price_asc",
  labelKey: "السعر: الأقل"
}, {
  key: "price_desc",
  labelKey: "السعر: الأعلى"
}, {
  key: "popular",
  labelKey: "الأكثر مشاهدة"
}];
export default function SearchScreen({
  navigation,
  route
}) {
  const { width: SCREEN_W } = useWindowDimensions();
  const COLUMNS = columnsForWidth(SCREEN_W);
  const CARD_W = cardWidthFor(SCREEN_W, COLUMNS, { gap: 10 });
  const { t, lang } = useI18n();
  const insets = useSafeAreaInsets();
  const { isDark, palette } = useThemeMode();
  const featureFlags = useFeatureFlags();
  const imageSearchEnabled = featureFlags.image_search !== false;
  const voiceSearchEnabled = featureFlags.voice_search !== false;
  
  const SORT_OPTIONS = SORT_KEYS.map(o => ({
    key: o.key,
    label: t(o.labelKey)
  }));
  const {
    current: country,
    dataVersion
  } = useCountry();
  const { user } = useAuth();
  const initialQ = route.params?.q || "";
  const initialCat = route.params?.category || "";
  const [q, setQ] = useState(initialQ);
  const [suggestions, setSuggestions] = useState([]);
  // Web parity: recent search history (TopBar /search/history).
  const [history, setHistory] = useState([]);
  const [trending, setTrending] = useState([]);
  useEffect(() => {
    api.get("/search/trending", { params: { limit: 8 } })
      .then(({ data }) => setTrending(Array.isArray(data) ? data : data?.items || []))
      .catch(() => setTrending([]));
    if (user) {
      api.get("/search/history", { params: { limit: 8 } })
        .then(({ data }) => setHistory(Array.isArray(data) ? data : data?.items || []))
        .catch(() => setHistory([]));
    }
  }, [user]);
  const removeHistoryItem = async (item) => {
    const id = item.id || item.query || item;
    try { await api.delete("/search/history", { data: { query: id } }); } catch (_) {}
    setHistory(h => h.filter(x => (x.id || x.query || x) !== id));
  };
  const clearHistory = async () => {
    try { await api.delete("/search/history", { data: { all: true } }); } catch (_) {}
    setHistory([]);
  };
  const [showSugg, setShowSugg] = useState(false);
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  // Load-more paging: keyset next_cursor for newest/oldest, offset
  // ?page= fallback for other sorts / older backends (cursorPaging).
  const [page, setPage] = useState(1);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadMoreInflightRef = useRef(false);
  // Params of the search currently on screen; load-more must page
  // that exact query, not half-typed filter state.
  const lastSearchParamsRef = useRef(null);
  const searchSeqRef = useRef(0);
  const [refreshing, setRefreshing] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [categories, setCategories] = useState([]);
  const [filters, setFilters] = useState({
    category: initialCat,
    // S5 city deep link: slug is a location node id (sa-ruh),
    // not a city name — pass it as location_id or the listings
    // city-name filter matches nothing.
    city: route.params?.city || "",
    location: {},  // canonical-ID cascading selection (2C)
    locationId: route.params?.slug || null,
    locationLabel: route.params?.slug || "",
    priceMin: "",
    priceMax: "",
    subcategory: "",
    cf: {},
    sort: "newest",
    // Slice C trust filters
    sellerType: "",
    verifiedOnly: false,
    minTrust: "",
    hasRealPrice: false,
    photoOnly: false
  });
  const debounceRef = useRef(null);
  const suggSeqRef = useRef(0);
  const [voiceRec, setVoiceRec] = useState(null);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);
  const toggleVoice = async () => {
    if (!voiceSearchEnabled) return;
    if (voiceRec) {
      // Stop + transcribe
      try {
        await voiceRec.stop();
        const uri = voiceRec.uri;
        setVoiceRec(null);
        if (!uri) return;
        setVoiceBusy(true);
        // Upload audio and send to /api/ai/transcribe
        const fd = new FormData();
        fd.append("audio", {
          uri,
          type: "audio/m4a",
          name: `search_${Date.now()}.m4a`
        });
        const {
          data
        } = await api.post("/ai/transcribe", fd, {
          headers: {
            "Content-Type": "multipart/form-data"
          }
        });
        if (data?.text) {
          setQ(data.text);
          runSearch(data.text);
        }
      } catch (e) {
        setVoiceRec(null);
      } finally {
        setVoiceBusy(false);
      }
    } else {
      try {
        const perm = await requestRecordingPermissionsAsync();
        if (!perm.granted) return;
        await setAudioModeAsync({
          allowsRecording: true,
          playsInSilentMode: true
        });
        if (!AudioRecorder) { Alert.alert(t("خطأ"), t("ميكروفون غير متاح")); return; }
        const rec = new AudioRecorder(RecordingPresets.HIGH_QUALITY);
        await rec.prepareToRecordAsync();
        rec.record();
        setVoiceRec(rec);
      } catch (_) {}
    }
  };

  const searchByImage = async () => {
    if (!imageSearchEnabled || imageBusy || voiceBusy) return;
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: false,
        base64: true,
        quality: 0.82,
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      if (!asset.base64) {
        Alert.alert(t("خطأ"), t("تعذر قراءة الصورة"));
        return;
      }
      setImageBusy(true);
      const payload = `data:${asset.mimeType || "image/jpeg"};base64,${asset.base64}`;
      const { data } = await api.post("/ai/image-search", { image_base64: payload });
      const query = String(data?.query || "").trim();
      if (!query) throw new Error("empty image query");
      setQ(query);
      await runSearch(query);
    } catch (e) {
      Alert.alert(t("خطأ"), e.response?.data?.detail || t("تعذر تحليل الصورة؛ حاول مرة أخرى"));
    } finally {
      setImageBusy(false);
    }
  };

  // Load categories once
  useEffect(() => {
    api.get("/meta/categories", {
      params: {
        lang
      }
    }).then(({
      data
    }) => setCategories(data || [])).catch(() => {});
  }, [lang, country?.code]); // dialect labels: refetch on country switch

  // Suggestion fetching (debounced)
  useEffect(() => {
    const seq = ++suggSeqRef.current;
    if (!q || q.trim().length < 2) {
      setSuggestions([]);
      return;
    }
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      try {
        const {
          data
        } = await api.get("/search/suggest", {
          params: {
            q,
            limit: 8
          }
        });
        if (seq === suggSeqRef.current) setSuggestions(data?.items || data || []);
      } catch (_) {
        if (seq === suggSeqRef.current) setSuggestions([]);
      }
    }, 220);
    return () => debounceRef.current && clearTimeout(debounceRef.current);
  }, [q]);

  // Build params from current state
  const buildParams = useCallback(() => {
    // Backend caps /listings at 20/page; asking for the cap makes a
    // full page recognisable for load-more.
    const p = {
      limit: LISTINGS_PAGE_LIMIT
    };
    if (q) p.q = q;
    if (filters.category) p.category = filters.category;
    if (filters.locationId) p.location_id = filters.locationId;
    else if (filters.city) p.city = filters.city;
    if (filters.priceMin) p.min_price = filters.priceMin;
    if (filters.priceMax) p.max_price = filters.priceMax;
    if (filters.category && filters.subcategory) p.subcategory = filters.subcategory;
    if (filters.category) Object.assign(p, cfParams(filters.cf));
    if (filters.sort && filters.sort !== "newest") p.sort = filters.sort;
    if (filters.sellerType) p.seller_type = filters.sellerType;
    if (filters.verifiedOnly) p.verified_only = true;
    if (filters.minTrust) p.min_trust = filters.minTrust;
    if (filters.hasRealPrice) p.has_real_price = true;
    if (filters.photoOnly) p.photo_only = true;
    return p;
  }, [q, filters]);
  const runSearch = useCallback(async term => {
    const query = term ?? q;
    setLoading(true);
    setShowSugg(false);
    const seq = ++searchSeqRef.current;
    try {
      const p = buildParams();
      if (term !== undefined) p.q = term;
      const {
        data
      } = await api.get("/listings", {
        params: p
      });
      if (seq !== searchSeqRef.current) return;
      const first = listingPageState(data);
      lastSearchParamsRef.current = p;
      setResults(first.items);
      setPage(1);
      setNextCursor(first.nextCursor);
      setHasMore(first.hasMore);
      if (query) {
        try {
          await api.post("/search/log", {
            query,
            results: (data?.items || []).length
          });
        } catch (_) {}
        // Also save a re-engageable search event (smart notifications).
        if ((query || "").trim().length >= 2
            && (data?.items || []).length === 0) {
          // Dialect dictionary learning from empty search.
          api.post("/search/empty", {
            term: (query || "").trim(), result_count: 0,
          }).catch(() => {});
        }
        if ((query || "").trim().length >= 2) {
          api.post("/users/me/search-event", {
            query: (query || "").trim(),
            results_count: (data?.items || []).length
          }).catch(() => {});
        }
      }
    } catch (_) {
      if (seq === searchSeqRef.current) {
        setResults([]);
        setNextCursor(null);
        setHasMore(false);
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [q, buildParams]);
  const loadMoreResults = useCallback(async () => {
    if (loading || loadingMore || !hasMore || loadMoreInflightRef.current) return;
    const base = lastSearchParamsRef.current;
    if (!base) return;
    loadMoreInflightRef.current = true;
    setLoadingMore(true);
    const seq = searchSeqRef.current;
    const usedCursor = nextCursor;
    try {
      const {
        data
      } = await api.get("/listings", {
        params: {
          ...base,
          ...nextListingPageParams({
            cursor: usedCursor,
            page,
            sort: base.sort
          })
        }
      });
      // A newer search replaced the results mid-flight: drop this page.
      if (seq !== searchSeqRef.current) return;
      const next = listingPageState(data, {
        loaded: results.length
      });
      setResults(prev => appendUniqueById(prev, next.items));
      setPage(p => p + 1);
      setNextCursor(next.nextCursor);
      setHasMore(next.hasMore);
    } catch (_) {
      // A rejected cursor (422) drops to the offset fallback for one
      // retry; an offset failure ends paging (onEndReached refires).
      if (seq === searchSeqRef.current) {
        if (usedCursor) setNextCursor(null);else setHasMore(false);
      }
    } finally {
      setLoadingMore(false);
      loadMoreInflightRef.current = false;
    }
  }, [loading, loadingMore, hasMore, nextCursor, page, results.length]);

  // Initial search if we got a query/category param
  useEffect(() => {
    if (initialQ || initialCat) runSearch(initialQ); /* eslint-disable-next-line */
  }, []);

  // Re-run last search whenever the user switches country, so results never
  // leak across regions.
  useEffect(() => {
    if (dataVersion > 0) {
      // Location IDs are country-scoped: reset on country switch.
      setFilters(f => (f.locationId || f.city)
        ? { ...f, location: {}, locationId: null, locationLabel: "", city: "" }
        : f);
    }
    if (q && dataVersion > 0) {
      runSearch(q);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion]);

  // Re-search when filters change (skip query field updates — keypress is handled below)
  useEffect(() => {
    if (filters.category || filters.locationId || filters.city || filters.priceMin || filters.priceMax || cfActiveCount(filters.cf) || filters.sort !== "newest" || filters.sellerType || filters.verifiedOnly || filters.minTrust || filters.hasRealPrice || filters.photoOnly) {
      runSearch();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.category, filters.subcategory, filters.locationId, filters.city, filters.priceMin, filters.priceMax, JSON.stringify(filters.cf), filters.sort, filters.sellerType, filters.verifiedOnly, filters.minTrust, filters.hasRealPrice, filters.photoOnly]);
  const activeFiltersCount = useMemo(() => {
    let n = 0;
    if (filters.category) n++;
    if (filters.locationId || filters.city) n++;
    if (filters.priceMin || filters.priceMax) n++;
    n += cfActiveCount(filters.cf);
    if (filters.sort !== "newest") n++;
    if (filters.sellerType) n++;
    if (filters.verifiedOnly) n++;
    if (filters.minTrust) n++;
    if (filters.hasRealPrice) n++;
    if (filters.photoOnly) n++;
    return n;
  }, [filters]);
  const clearFilters = () => setFilters({
    category: "",
    city: "",
    location: {},
    locationId: null,
    locationLabel: "",
    priceMin: "",
    priceMax: "",
    subcategory: "",
    cf: {},
    sort: "newest",
    sellerType: "",
    verifiedOnly: false,
    minTrust: "",
    hasRealPrice: false,
    photoOnly: false
  });
  const saveSearch = async () => {
    if (!q.trim()) {
      Alert.alert(t("تنبيه"), t("اكتب عبارة بحث أولاً"));
      return;
    }
    try {
      const locIds = selectionIds(filters.location || {});
      await api.post("/search/save", {
        q: q.trim(),
        category: filters.category || null,
        country_code: country?.code || null,
        region_id: locIds.region_id,
        city_id: locIds.city_id,
        district_id: locIds.district_id,
        location_id: filters.locationId || locIds.location_id,
        city: locIds.city || filters.city || null,
        min_price: filters.priceMin ? parseFloat(filters.priceMin) : null,
        max_price: filters.priceMax ? parseFloat(filters.priceMax) : null,
        custom_fields: filters.category ? filters.cf : {}
      });
      Alert.alert(t("تم حفظ البحث. سننبهك عند ظهور نتائج جديدة."));
    } catch (e) {
      Alert.alert(t("خطأ"), e.response?.data?.detail || t("تعذر الحفظ"));
    }
  };
  return <View style={{
    flex: 1,
    backgroundColor: palette.bg
  }}>
            <StatusBar barStyle={isDark ? "light-content" : "dark-content"} backgroundColor={palette.bg} />
            {/* Search Header */}
            <View style={[s.header, {
      paddingTop: insets.top + 2
    }]}>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("العودة")} onPress={() => navigation.goBack()} style={s.headBtn}><ChevronLeft size={24} color={colors.text} /></TouchableOpacity>
                <View style={s.searchPill}>
                    <Search size={15} color={colors.textMuted} />
                    <TextInput value={q} onChangeText={v => {
          setQ(v);
          setShowSugg(true);
        }} onSubmitEditing={() => runSearch()} testID="search-input" placeholder={t("ابحث عن أي شيء...")} placeholderTextColor={colors.textMuted} style={s.searchInput} autoFocus={!initialQ} returnKeyType="search" />
                    {q.length > 0 ? <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("حذف البحث")} onPress={() => {
          setQ("");
          setResults([]);
          setNextCursor(null);
          setHasMore(false);
          lastSearchParamsRef.current = null;
          setSuggestions([]);
        }} hitSlop={6}>
                            <X size={16} color={colors.textMuted} />
                        </TouchableOpacity> : voiceSearchEnabled ? <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("بحث صوتي")} onPress={toggleVoice} hitSlop={6} disabled={voiceBusy}>
                            {voiceBusy ? <ActivityIndicator size="small" color={colors.primary} /> : <Mic size={16} color={voiceRec ? "#EF4444" : colors.primary} />}
                        </TouchableOpacity> : null}
                    {imageSearchEnabled && <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("بحث بالصورة")} onPress={searchByImage} hitSlop={6} disabled={imageBusy || voiceBusy} testID="mobile-image-search-btn">
                        {imageBusy ? <ActivityIndicator size="small" color={colors.primary} /> : <Camera size={16} color={colors.primary} />}
                    </TouchableOpacity>}
                </View>
                <TouchableOpacity onPress={() => setFiltersOpen(true)} style={[s.filterBtn, activeFiltersCount > 0 && s.filterBtnActive]} testID="search-filters-btn">
                    <SlidersHorizontal size={18} color={activeFiltersCount > 0 ? "#fff" : colors.text} />
                    {activeFiltersCount > 0 && <View style={s.filterBadge}><Text style={s.filterBadgeText}>{activeFiltersCount}</Text></View>}
                </TouchableOpacity>
            </View>

            {(voiceBusy || imageBusy) && <View style={s.aiSearchStatus}><ActivityIndicator size="small" color={colors.primary} /><Text style={s.aiSearchStatusText}>{imageBusy ? t("جارٍ رفع الصورة وتحليلها...") : voiceRec ? t("جارٍ الاستماع...") : t("جارٍ تحويل الصوت إلى نص...")}</Text></View>}

            {/* Active filter chips */}
            {activeFiltersCount > 0 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chipRow}>
                    {filters.category && <Chip label={categories.find(c => c.key === filters.category)?.name || filters.category} onClose={() => setFilters({
        ...filters,
        category: "",
        subcategory: "",
        cf: {}
      })} />}
                    {filters.category && cfActiveCount(filters.cf) > 0 && <Chip label={`${t("الفلاتر")} (${cfActiveCount(filters.cf)})`} onClose={() => setFilters({
        ...filters,
        cf: {}
      })} />}
                    {(filters.locationId || filters.city) && <Chip label={`${filters.locationLabel || filters.city}`} onClose={() => setFilters({
        ...filters,
        city: "",
        location: {},
        locationId: null,
        locationLabel: ""
      })} />}
                    {(filters.priceMin || filters.priceMax) && <Chip label={`${filters.priceMin || "0"} - ${filters.priceMax || "∞"}`} onClose={() => setFilters({
        ...filters,
        priceMin: "",
        priceMax: ""
      })} />}
                    {filters.sort !== "newest" && <Chip label={SORT_OPTIONS.find(o => o.key === filters.sort)?.label} onClose={() => setFilters({
        ...filters,
        sort: "newest"
      })} />}
                    {filters.sellerType ? <Chip label={t(filters.sellerType === "trader" ? "تاجر" : "فرد")} onClose={() => setFilters({ ...filters, sellerType: "" })} /> : null}
                    {filters.verifiedOnly && <Chip label={t("حساب موثّق فقط")} onClose={() => setFilters({ ...filters, verifiedOnly: false })} />}
                    {filters.minTrust ? <Chip label={t({ contact_verified: "تواصل موثّق", established: "بائع راسخ", trusted: "بائع موثوق" }[filters.minTrust] || "")} onClose={() => setFilters({ ...filters, minTrust: "" })} /> : null}
                    {filters.hasRealPrice && <Chip label={t("بأسعار حقيقية فقط")} onClose={() => setFilters({ ...filters, hasRealPrice: false })} />}
                    {filters.photoOnly && <Chip label={t("إعلانات بصور فقط")} onClose={() => setFilters({ ...filters, photoOnly: false })} />}
                    <TouchableOpacity onPress={clearFilters} style={s.clearAllBtn}><Text style={s.clearAllText}>{t("مسح الكل")}</Text></TouchableOpacity>
                </ScrollView>}

            {/* Suggestions */}
            {showSugg && suggestions.length > 0 && <View style={s.suggBox}>
                    {suggestions.map((sug, i) => {
        const text = typeof sug === "string" ? sug : sug.text || sug.query || "";
        return <TouchableOpacity key={i} accessibilityRole="button" accessibilityLabel={text} onPress={() => {
          setQ(text);
          runSearch(text);
        }} style={s.suggRow}>
                                <Search size={13} color={colors.textMuted} />
                                <HighlightedText text={text} query={q} style={s.suggText} />
                            </TouchableOpacity>;
      })}
                </View>}

            {!q && trending.length > 0 && <View style={s.suggBox} testID="search-trending">
                    <Text style={[s.suggText, { paddingHorizontal: 12, paddingVertical: 8 }]}>{t("الأكثر بحثاً")}</Text>
                    {trending.map((h, i) => {
        const text = typeof h === "string" ? h : h.query || h.text || h.term || "";
        if (!text) return null;
        return <TouchableOpacity key={i} onPress={() => { setQ(text); runSearch(text); }} style={s.suggRow} testID={`search-trending-item-${i}`}>
                                <Search size={13} color={colors.textMuted} />
                                <Text style={s.suggText}>{text}</Text>
                            </TouchableOpacity>;
      })}
                </View>}

            {!q && history.length > 0 && <View style={s.suggBox} testID="search-history">
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 12, paddingVertical: 8 }}>
                        <Text style={s.suggText}>{t("سجل البحث")}</Text>
                        <TouchableOpacity onPress={clearHistory} testID="search-history-clear"><Text style={s.suggText}>{t("مسح الكل")}</Text></TouchableOpacity>
                    </View>
                    {history.map((h, i) => {
        const text = typeof h === "string" ? h : h.query || h.text || "";
        if (!text) return null;
        return <View key={h.id || i} style={{ flexDirection: "row", alignItems: "center" }}>
                            <TouchableOpacity onPress={() => { setQ(text); runSearch(text); }} style={[s.suggRow, { flex: 1 }]} testID={`search-history-item-${i}`}>
                                <Search size={13} color={colors.textMuted} />
                                <Text style={s.suggText}>{text}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity onPress={() => removeHistoryItem(h)} testID={`search-history-remove-${i}`} accessibilityLabel={t("حذف")} style={{ padding: 10 }}>
                                <Text style={s.suggText}>×</Text>
                            </TouchableOpacity>
                        </View>;
      })}
                </View>}

            {/* Results */}
            {loading ? <View style={s.center}><ActivityIndicator color={colors.primary} size="large" /></View> : results.length === 0 && q ? <View style={s.empty}>
                    <Search size={48} color={colors.textMuted} style={{
        opacity: 0.5
      }} />
                    <Text style={s.emptyTitle}>{t("لا توجد نتائج")}</Text>
                    <Text style={s.emptySub}>{t("جرّب كلمات أخرى أو غيّر الفلاتر")}</Text>
                </View> : <FlatList key={`cols-${COLUMNS}`} data={results} keyExtractor={it => String(it.id)} numColumns={COLUMNS} initialNumToRender={8} maxToRenderPerBatch={8} windowSize={7} removeClippedSubviews columnWrapperStyle={{
      gap: 10,
      paddingHorizontal: 12,
      marginBottom: 10
    }} contentContainerStyle={{
      paddingTop: 8,
      paddingBottom: 130
    }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => {
      setRefreshing(true);
      runSearch();
    }} tintColor={colors.primary} />} renderItem={({
      item
    }) => <View style={{
      width: CARD_W
    }}>
                            <ListingCard listing={item} highlightQuery={q} />
                        </View>} ListHeaderComponent={results.length > 0 ? <View style={s.resultsHeader}>
                            <Text style={s.resultsCount}>{results.length} {t("نتيجة")}</Text>
                            <View style={{
        flexDirection: "row",
        gap: 6
      }}>
                                {activeFiltersCount > 0 && <TouchableOpacity onPress={clearFilters} style={s.headerActionBtn} testID="search-clear-filters">
                                        <X size={12} color={colors.text} />
                                        <Text style={s.headerActionText}>{t("مسح الفلاتر")}</Text>
                                    </TouchableOpacity>}
                                <TouchableOpacity onPress={saveSearch} style={[s.headerActionBtn, s.headerActionPrimary]} testID="search-save-btn">
                                    <Bookmark size={12} color="#fff" />
                                    <Text style={[s.headerActionText, {
            color: "#fff"
          }]}>{t("حفظ البحث")}</Text>
                                </TouchableOpacity>
                            </View>
                        </View> : null} onEndReached={loadMoreResults} onEndReachedThreshold={0.6} ListFooterComponent={loadingMore ? <ActivityIndicator color={colors.primary} style={{
      marginVertical: 16
    }} /> : hasMore && results.length > 0 ? <TouchableOpacity onPress={loadMoreResults} testID="search-load-more" accessibilityRole="button" accessibilityLabel={t("عرض المزيد")} style={[s.headerActionBtn, s.headerActionPrimary, {
      alignSelf: "center",
      marginVertical: 16,
      paddingHorizontal: 24,
      paddingVertical: 10
    }]}><Text style={[s.headerActionText, {
        color: "#fff"
      }]}>{t("عرض المزيد")}</Text></TouchableOpacity> : null} {...FLAT_PERF} />}

            {/* Filters Modal */}
            <FiltersModal visible={filtersOpen} onClose={() => setFiltersOpen(false)} filters={filters} setFilters={setFilters} categories={categories} country={country} onApply={() => {
      setFiltersOpen(false);
      runSearch();
    }} onClear={clearFilters} />
        </View>;
}
function Chip({
  label,
  onClose
}) {
  const { t } = useI18n();
  return <View style={s.chip}>
            <Text style={s.chipText}>{label}</Text>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إزالة")} onPress={onClose} hitSlop={6}><X size={12} color={colors.primary} /></TouchableOpacity>
        </View>;
}
function FiltersModal({
  visible,
  onClose,
  filters,
  setFilters,
  categories,
  country,
  onApply,
  onClear
}) {
  const { t } = useI18n();
  
  // Build sort option labels locally — FiltersModal is its own component
  // and doesn't share SORT_OPTIONS from the parent SearchScreen scope.
  const SORT_OPTIONS = SORT_KEYS.map(o => ({ key: o.key, label: t(o.labelKey) }));
  const [local, setLocal] = useState(filters);
  useEffect(() => {
    if (visible) setLocal(filters);
  }, [visible, filters]);
  const apply = () => {
    setFilters(local);
    onApply();
  };
  return <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
            <View style={s.modalBg}>
                <View style={s.modalSheet}>
                    <View style={s.modalHead}>
                        <Text style={s.modalTitle}>{t("الفلاتر")}</Text>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={onClose} style={s.modalCloseX} testID="filters-modal-close"><X size={18} color={colors.text} /></TouchableOpacity>
                    </View>
                    <ScrollView style={{
          maxHeight: "75%"
        }} contentContainerStyle={{
          padding: 14
        }}>
                        {/* Sort */}
                        <Text style={s.sectionLabel}>{t("الترتيب")}</Text>
                        <View style={s.tagsRow}>
                            {SORT_OPTIONS.map(opt => <TouchableOpacity key={opt.key} testID={`filter-sort-${opt.key}`} onPress={() => setLocal({
              ...local,
              sort: opt.key
            })} style={[s.tag, local.sort === opt.key && s.tagActive]}>
                                    <Text style={[s.tagText, local.sort === opt.key && s.tagTextActive]}>{opt.label}</Text>
                                </TouchableOpacity>)}
                        </View>

                        {/* Price range */}
                        <Text style={s.sectionLabel}>{t("نطاق السعر")}</Text>
                        <View style={{
            flexDirection: "row",
            gap: 8
          }}>
                            <TextInput value={local.priceMin} onChangeText={v => setLocal({
              ...local,
              priceMin: v.replace(/[^0-9.]/g, "")
            })} placeholder={t("من")} placeholderTextColor={colors.textMuted} keyboardType="numeric" style={s.priceInput} testID="filter-price-min" />
                            <Text style={s.priceDash}>—</Text>
                            <TextInput value={local.priceMax} onChangeText={v => setLocal({
              ...local,
              priceMax: v.replace(/[^0-9.]/g, "")
            })} placeholder={t("إلى")} placeholderTextColor={colors.textMuted} keyboardType="numeric" style={s.priceInput} testID="filter-price-max" />
                        </View>

                        {/* Slice C trust filters */}
                        <Text style={s.sectionLabel}>{t("فلاتر الثقة")}</Text>
                        <Text style={s.sectionLabel}>{t("نوع البائع")}</Text>
                        <View style={s.tagsRow}>
                            {[{ key: "", label: t("كل البائعين") }, { key: "individual", label: t("فرد") }, { key: "trader", label: t("تاجر") }].map(opt => <TouchableOpacity key={opt.key || "all"} testID={`filter-seller-type-${opt.key || "all"}`} onPress={() => setLocal({ ...local, sellerType: opt.key })} style={[s.tag, (local.sellerType || "") === opt.key && s.tagActive]}>
                                    <Text style={[s.tagText, (local.sellerType || "") === opt.key && s.tagTextActive]}>{opt.label}</Text>
                                </TouchableOpacity>)}
                        </View>
                        <Text style={s.sectionLabel}>{t("الحد الأدنى لمستوى الثقة")}</Text>
                        <View style={s.tagsRow}>
                            {[{ key: "", label: t("أي مستوى ثقة") }, { key: "contact_verified", label: t("تواصل موثّق") }, { key: "established", label: t("بائع راسخ") }, { key: "trusted", label: t("بائع موثوق") }].map(opt => <TouchableOpacity key={opt.key || "any"} testID={`filter-min-trust-${opt.key || "any"}`} onPress={() => setLocal({ ...local, minTrust: opt.key })} style={[s.tag, (local.minTrust || "") === opt.key && s.tagActive]}>
                                    <Text style={[s.tagText, (local.minTrust || "") === opt.key && s.tagTextActive]}>{opt.label}</Text>
                                </TouchableOpacity>)}
                        </View>
                        <View style={[s.tagsRow, { marginTop: 8 }]}>
                            {[{ key: "verifiedOnly", label: t("حساب موثّق فقط") }, { key: "photoOnly", label: t("إعلانات بصور فقط") }, { key: "hasRealPrice", label: t("بأسعار حقيقية فقط") }].map(opt => <TouchableOpacity key={opt.key} testID={`filter-${opt.key}`} onPress={() => setLocal({ ...local, [opt.key]: !local[opt.key] })} style={[s.tag, local[opt.key] && s.tagActive]}>
                                    <Text style={[s.tagText, local[opt.key] && s.tagTextActive]}>{opt.label}</Text>
                                </TouchableOpacity>)}
                        </View>

                        {/* City — Geonames cascading picker (محافظة → مركز → حي → قرية) */}
                        <Text style={s.sectionLabel}>{t("الموقع")}</Text>
                        <LocationPicker
                            country={country?.code || "SA"}
                            value={local.location || {}}
                            onChange={(next) => {
                                const ids = selectionIds(next);
                                setLocal({
                                    ...local,
                                    location: next,
                                    locationId: leafNode(next)?.id || null,
                                    locationLabel: selectionPathLabel(next),
                                    city: ids.city || "",
                                });
                            }}
                        />
                        {(local.locationId || local.city) ? (
                            <TouchableOpacity testID="filter-location-clear" onPress={() => setLocal({ ...local, location: {}, locationId: null, locationLabel: "", city: "" })} style={{ alignSelf: "flex-start", marginTop: 6 }}>
                                <Text style={{ color: colors.danger || "#ef4444", fontSize: 11, fontWeight: "700" }}>{t("مسح فلتر الموقع")}</Text>
                            </TouchableOpacity>
                        ) : null}

                        {/* Category */}
                        <Text style={s.sectionLabel}>{t("التصنيف")}</Text>
                        <View style={s.tagsRow}>
                            {categories.filter(c => c.key !== "all").map(c => <TouchableOpacity key={c.key} testID={`filter-category-${c.key}`} onPress={() => setLocal({
              ...local,
              category: local.category === c.key ? "" : c.key,
              subcategory: "",
              cf: {}
            })} style={[s.tag, local.category === c.key && s.tagActive]}>
                                    <Text style={[s.tagText, local.category === c.key && s.tagTextActive]}>{c.name || c.name_ar}</Text>
                                </TouchableOpacity>)}
                        </View>

                        {/* Subcategory + generated taxonomy filters (1G) */}
                        {local.category ? <>
                            <Text style={s.sectionLabel}>{t("التصنيف الفرعي")}</Text>
                            <View style={s.tagsRow}>
                                {(categories.find(c => c.key === local.category)?.subcategories || []).map(sub => <TouchableOpacity key={sub.key} testID={`filter-subcategory-${sub.key}`} onPress={() => setLocal({
              ...local,
              subcategory: local.subcategory === sub.key ? "" : sub.key
            })} style={[s.tag, local.subcategory === sub.key && s.tagActive]}>
                                    <Text style={[s.tagText, local.subcategory === sub.key && s.tagTextActive]}>{sub.name}</Text>
                                </TouchableOpacity>)}
                            </View>
                            <Text style={s.sectionLabel}>{t("الفلاتر")}</Text>
                            <TaxonomyFiltersMobile
                                category={categories.find(c => c.key === local.category)}
                                subcategory={local.subcategory}
                                value={local.cf || {}}
                                onChange={cf => setLocal({ ...local, cf })}
                            />
                        </> : null}
                    </ScrollView>

                    {/* Footer */}
                    <View style={s.modalFoot}>
                        <TouchableOpacity onPress={() => {
            onClear();
            setLocal({
              category: "",
              city: "",
              location: {},
              locationId: null,
              locationLabel: "",
              priceMin: "",
              priceMax: "",
              subcategory: "",
              cf: {},
              sort: "newest",
              sellerType: "",
              verifiedOnly: false,
              minTrust: "",
              hasRealPrice: false,
              photoOnly: false
            });
          }} style={s.clearBtn} testID="filters-clear-btn">
                            <Text style={s.clearText}>{t("مسح")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={apply} style={s.applyBtn} testID="filters-apply-btn">
                            <Check size={16} color="#fff" />
                            <Text style={s.applyText}>{t("تطبيق")}</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            </View>
        </Modal>;
}
const s = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingBottom: 10,
    backgroundColor: colors.bg
  },
  aiSearchStatus: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginHorizontal: 12,
    marginBottom: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: colors.surfaceCard,
    borderWidth: 1,
    borderColor: colors.border,
  },
  aiSearchStatusText: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: "700",
  },
  headBtn: {
    width: 44,
    height: 44,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center"
  },
  searchPill: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: colors.surfaceCard,
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 12,
    ...shadow.card
  },
  searchInput: {
    flex: 1,
    color: colors.text,
    fontSize: 14,
    paddingVertical: 0,
    textAlign: "right",
    writingDirection: "rtl"
  },
  filterBtn: {
    width: 44,
    height: 44,
    borderRadius: 20,
    backgroundColor: colors.surfaceCard,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    ...shadow.card
  },
  filterBtnActive: {
    backgroundColor: colors.primary
  },
  filterBadge: {
    position: "absolute",
    top: -2,
    end: -2,
    minWidth: 18,
    height: 18,
    borderRadius: 999,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4
  },
  filterBadgeText: {
    fontSize: 10,
    fontWeight: "900",
    color: colors.secondary
  },
  chipRow: {
    flexDirection: "row",
    gap: 6,
    paddingHorizontal: 12,
    paddingBottom: 8
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(137,207,240,0.14)",
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7
  },
  chipText: {
    fontSize: 11.5,
    fontWeight: "800",
    color: colors.primaryDeep
  },
  clearAllBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5
  },
  clearAllText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#EF4444"
  },
  suggBox: {
    marginHorizontal: 12,
    backgroundColor: colors.surfaceCard,
    borderRadius: 20,
    overflow: "hidden",
    marginBottom: 10,
    ...shadow.card
  },
  suggRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 13
  },
  suggText: {
    fontSize: 13,
    color: colors.text,
    fontWeight: "600"
  },
  resultsCount: {
    fontSize: 11,
    fontWeight: "800",
    color: colors.textMuted
  },
  resultsHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 6
  },
  headerActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: colors.surfaceCard,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    ...shadow.card
  },
  headerActionPrimary: {
    backgroundColor: colors.primary
  },
  headerActionText: {
    fontSize: 11,
    fontWeight: "900",
    color: colors.text
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center"
  },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 40,
    gap: 10
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: "800",
    color: colors.text
  },
  emptySub: {
    fontSize: 12,
    color: colors.textMuted,
    textAlign: "center"
  },
  // Modal
  modalBg: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.6)",
    justifyContent: "flex-end"
  },
  modalSheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    maxHeight: "85%"
  },
  modalHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 16,
    borderBottomWidth: 1,
    borderColor: colors.border
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: "900",
    color: colors.text
  },
  modalCloseX: {
    width: 44,
    height: 44,
    borderRadius: 999,
    backgroundColor: colors.surfaceElevated,
    alignItems: "center",
    justifyContent: "center"
  },
  sectionLabel: {
    fontSize: 13,
    fontWeight: "800",
    color: colors.text,
    marginTop: 14,
    marginBottom: 8
  },
  tagsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6
  },
  tag: {
    backgroundColor: colors.surfaceCard,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999
  },
  tagActive: {
    backgroundColor: colors.primary
  },
  tagText: {
    fontSize: 12,
    fontWeight: "700",
    color: colors.text
  },
  tagTextActive: {
    color: "#fff"
  },
  priceInput: {
    flex: 1,
    backgroundColor: colors.surfaceCard,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14,
    color: colors.text,
    textAlign: "right"
  },
  priceDash: {
    alignSelf: "center",
    color: colors.textMuted,
    fontSize: 16
  },
  modalFoot: {
    flexDirection: "row",
    gap: 10,
    padding: 14,
    borderTopWidth: 1,
    borderColor: colors.border
  },
  clearBtn: {
    flex: 1,
    backgroundColor: colors.surfaceElevated,
    borderRadius: 18,
    paddingVertical: 12,
    alignItems: "center"
  },
  clearText: {
    color: colors.textMuted,
    fontWeight: "800",
    fontSize: 13
  },
  applyBtn: {
    flex: 2,
    backgroundColor: colors.primary,
    borderRadius: 18,
    paddingVertical: 12,
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "center",
    gap: 6
  },
  applyText: {
    color: "#fff",
    fontWeight: "900",
    fontSize: 14
  }
});