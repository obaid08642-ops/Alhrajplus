/**
 * Phase 4 slice 4W-mobile — home discovery surfaces:
 *   stories strip (story-format listings -> Reels tab),
 *   trending (GET /listings/trending), recommended (GET /listings/recommended),
 *   recently viewed (GET /listings/recent, signed-in only).
 * Each section loads independently with its own loading/error/empty state so
 * one failing endpoint never blanks the home feed. Stories come from the
 * dedicated GET /listings/stories feed (story-format listings, country-scoped
 * by the api interceptor).
 */
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator, Image, ScrollView, StyleSheet, Text,
  TouchableOpacity, View,
} from "react-native";
import { useNavigation } from "@react-navigation/native";
import { Clock, Film, Flame, Sparkles } from "lucide-react-native";
import api from "../api";
import { useAuth } from "../AuthContext";
import { useCountry } from "../CountryContext";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import { colors } from "../theme";
import ListingCard from "./ListingCard";
import { thumbUrl } from "../imageUrl";

function useSection(loader, deps) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const data = await loader();
      setItems(Array.isArray(data) ? data : []);
    } catch (_) {
      setItems([]);
      setFailed(true);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { load(); }, [load]);
  return { items, loading, failed, load };
}

function SectionShell({ title, Icon, iconColor, state, testID, children }) {
  const { t } = useI18n();
  const { palette } = useThemeMode();
  return (
    <View style={s.section} testID={testID}>
      <View style={s.head}>
        <Icon size={17} color={iconColor} />
        <Text style={[s.title, { color: palette.text }]}>{title}</Text>
      </View>
      {state.loading ? (
        <ActivityIndicator color={colors.primary} style={{ paddingVertical: 22 }} testID={`${testID}-loading`} />
      ) : state.failed ? (
        <View style={s.stateRow} testID={`${testID}-error`}>
          <Text style={[s.stateText, { color: palette.textMuted }]}>{t("تعذر تحميل هذا القسم")}</Text>
          <TouchableOpacity onPress={state.load} testID={`${testID}-retry`}>
            <Text style={s.retryText}>{t("إعادة المحاولة")}</Text>
          </TouchableOpacity>
        </View>
      ) : state.items.length === 0 ? (
        <Text style={[s.stateText, s.statePad, { color: palette.textMuted }]} testID={`${testID}-empty`}>
          {t("لا توجد إعلانات هنا بعد")}
        </Text>
      ) : children}
    </View>
  );
}

function ListingRail({ items }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rail}>
      {items.slice(0, 10).map((item) => (
        <View key={String(item.id)} style={s.railCard}>
          <ListingCard listing={item} />
        </View>
      ))}
    </ScrollView>
  );
}

export default function HomeDiscovery() {
  const { t } = useI18n();
  const { user } = useAuth();
  const { dataVersion } = useCountry();
  const { palette } = useThemeMode();
  const nav = useNavigation();

  const stories = useSection(async () => {
    const { data } = await api.get("/listings/stories", { params: { limit: 20 } });
    return data?.items || [];
  }, [dataVersion]);
  const trending = useSection(async () => {
    const { data } = await api.get("/listings/trending", { params: { limit: 10 } });
    return data?.items || [];
  }, [dataVersion]);
  const recommended = useSection(async () => {
    const { data } = await api.get("/listings/recommended", { params: { limit: 10 } });
    return data?.items || [];
  }, [dataVersion]);
  const recent = useSection(async () => {
    if (!user) return [];
    const { data } = await api.get("/listings/recent", { params: { limit: 10 } });
    return data?.items || [];
  }, [dataVersion, user?.id]);

  return (
    <View testID="home-discovery">
      <SectionShell title={t("قصص حية")} Icon={Film} iconColor="#EC4899" state={stories} testID="home-stories">
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rail}>
          {stories.items.slice(0, 12).map((item) => {
            const cover = (item.images || []).filter(Boolean)[0];
            return (
              <TouchableOpacity
                key={String(item.id)}
                style={s.storyItem}
                activeOpacity={0.85}
                onPress={() => nav.navigate("ReelsTab")}
                testID={`home-story-${item.id}`}
              >
                <View style={s.storyRing}>
                  {cover ? (
                    <Image source={{ uri: thumbUrl(cover, 200) }} style={s.storyImg} />
                  ) : (
                    <View style={[s.storyImg, s.storyPlaceholder]}>
                      <Film size={22} color="#EC4899" />
                    </View>
                  )}
                </View>
                <Text style={[s.storyLabel, { color: palette.text }]} numberOfLines={1}>{item.title}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </SectionShell>

      <SectionShell title={t("الأكثر رواجًا")} Icon={Flame} iconColor="#EF4444" state={trending} testID="home-trending">
        <ListingRail items={trending.items} />
      </SectionShell>

      <SectionShell title={t("مقترح لك")} Icon={Sparkles} iconColor={colors.primary} state={recommended} testID="home-recommended">
        <ListingRail items={recommended.items} />
      </SectionShell>

      {!!user && (
        <SectionShell title={t("شاهدت مؤخرًا")} Icon={Clock} iconColor={colors.primary} state={recent} testID="home-recent">
          <ListingRail items={recent.items} />
        </SectionShell>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  section: { marginTop: 18 },
  head: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 12, marginBottom: 9 },
  title: { fontSize: 17, fontWeight: "900" },
  rail: { paddingHorizontal: 12, gap: 10, paddingBottom: 4 },
  railCard: { width: 164 },
  stateRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingVertical: 14 },
  stateText: { fontSize: 12.5 },
  statePad: { paddingHorizontal: 12, paddingVertical: 14 },
  retryText: { color: colors.primary, fontWeight: "900", fontSize: 12.5 },
  storyItem: { width: 74, alignItems: "center", gap: 5 },
  storyRing: {
    width: 66, height: 66, borderRadius: 999, borderWidth: 2.5,
    borderColor: "#EC4899", padding: 2.5, overflow: "hidden",
  },
  storyImg: { flex: 1, borderRadius: 999 },
  storyPlaceholder: { alignItems: "center", justifyContent: "center", backgroundColor: "#FCE7F3" },
  storyLabel: { fontSize: 10.5, fontWeight: "700", textAlign: "center" },
});
