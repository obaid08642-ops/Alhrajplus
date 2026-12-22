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
import { useI18n, tr as globalTr } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import { colors } from "../theme";
import ListingCard from "./ListingCard";
import { thumbUrl } from "../imageUrl";


// Discovery payloads arrive from the API: only plain listing records
// with a usable id may reach a rail/story (null/string rows crashed
// on item.id, duplicate/object ids collided as "[object Object]"
// keys, a string images field crashed .filter, object titles broke
// RN Text, and an unbounded items array was held/rendered as-is).
const DISCOVERY_MAX_SCAN = 200;
const DISCOVERY_MAX_ITEMS = 20;
export function discoveryRecordOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
export function discoveryIdOf(v) {
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
  if (typeof v !== "string") return null;
  const id = v.trim();
  return id && id.length <= 128 && !/[\s\u0000-\u001f\u007f]/.test(id) ? id : null;
}
export function discoveryItemsOf(data) {
  const rows = Array.isArray(data) ? data
    : (Array.isArray(discoveryRecordOf(data).items) ? data.items : []);
  const out = [];
  const seen = new Set();
  const scan = Math.min(rows.length, DISCOVERY_MAX_SCAN);
  for (let i = 0; i < scan && out.length < DISCOVERY_MAX_ITEMS; i++) {
    const item = rows[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const id = discoveryIdOf(item.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(item);
  }
  return out;
}
export function discoveryTitleOf(v) {
  if (typeof v === "string") return v.trim().slice(0, 200);
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return "";
}
export function discoveryCoverOf(item) {
  const images = discoveryRecordOf(item).images;
  if (!Array.isArray(images)) return null;
  const scan = Math.min(images.length, 50);
  for (let i = 0; i < scan; i++) {
    const v = images[i];
    if (typeof v !== "string") continue;
    const url = v.trim();
    if (url && url.length <= 2048 && !/[\u0000-\u001f\u007f]/.test(url)) return url;
  }
  return null;
}
export function discoveryTextOf(t, key) {
  try {
    const v = typeof t === "function" ? t(key) : null;
    if (typeof v === "string" && v.trim()) return v.slice(0, 500);
  } catch (_) {}
  return key;
}
export function tr(key) {
  return discoveryTextOf(globalTr, key);
}
function discoveryColorOf(v) {
  return typeof v === "string" && v.trim() && v.trim().length <= 64
    && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : undefined;
}

function useSection(loader, deps) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const data = await loader();
      setItems(discoveryItemsOf(data));
    } catch (_) {
      setItems([]);
      setFailed(true);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, Array.isArray(deps) ? deps : []);
  useEffect(() => { load(); }, [load]);
  return { items, loading, failed, load };
}

function SectionShell(props) {
  const { title, Icon, iconColor, state: rawState, testID, children } = discoveryRecordOf(props);
  const state = discoveryRecordOf(rawState);
  const items = discoveryItemsOf(state.items);
  const { t } = discoveryRecordOf(useI18n());
  const tr = (key) => discoveryTextOf(t, key);
  const palette = discoveryRecordOf(discoveryRecordOf(useThemeMode()).palette);
  const IconComp = Icon && (typeof Icon === "function" || typeof Icon === "object") ? Icon : Film;
  const retry = typeof state.load === "function" ? state.load : undefined;
  return (
    <View style={s.section} testID={testID}>
      <View style={s.head}>
        <IconComp size={17} color={discoveryColorOf(iconColor)} />
        <Text style={[s.title, { color: discoveryColorOf(palette.text) }]}>{discoveryTitleOf(title)}</Text>
      </View>
      {state.loading === true ? (
        <ActivityIndicator color={discoveryColorOf(colors?.primary)} style={{ paddingVertical: 22 }} testID={`${testID}-loading`} />
      ) : state.failed === true ? (
        <View style={s.stateRow} testID={`${testID}-error`}>
          <Text style={[s.stateText, { color: discoveryColorOf(palette.textMuted) }]}>{tr("تعذر تحميل هذا القسم")}</Text>
          <TouchableOpacity onPress={retry} testID={`${testID}-retry`}>
            <Text style={s.retryText}>{tr("إعادة المحاولة")}</Text>
          </TouchableOpacity>
        </View>
      ) : items.length === 0 ? (
        <Text style={[s.stateText, s.statePad, { color: discoveryColorOf(palette.textMuted) }]} testID={`${testID}-empty`}>
          {tr("لا توجد إعلانات هنا بعد")}
        </Text>
      ) : children}
    </View>
  );
}

function ListingRail(props) {
  const items = discoveryItemsOf(discoveryRecordOf(props).items);
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rail}>
      {items.slice(0, 10).map((item) => (
        <View key={discoveryIdOf(item.id)} style={s.railCard}>
          <ListingCard listing={item} />
        </View>
      ))}
    </ScrollView>
  );
}

export default function HomeDiscovery() {
  const { t } = discoveryRecordOf(useI18n());
  const tr = (key) => discoveryTextOf(t, key);
  const { user } = discoveryRecordOf(useAuth());
  const authUser = discoveryRecordOf(user);
  const signedIn = Object.keys(authUser).length > 0;
  const { dataVersion } = discoveryRecordOf(useCountry());
  const palette = discoveryRecordOf(discoveryRecordOf(useThemeMode()).palette);
  const nav = discoveryRecordOf(useNavigation());

  const stories = useSection(async () => {
    const { data } = await api.get("/listings/stories", { params: { limit: 20 } });
    return data;
  }, [dataVersion]);
  const trending = useSection(async () => {
    const { data } = await api.get("/listings/trending", { params: { limit: 10 } });
    return data;
  }, [dataVersion]);
  const recommended = useSection(async () => {
    const { data } = await api.get("/listings/recommended", { params: { limit: 10 } });
    return data;
  }, [dataVersion]);
  const recent = useSection(async () => {
    if (!signedIn) return [];
    const { data } = await api.get("/listings/recent", { params: { limit: 10 } });
    return data;
  }, [dataVersion, discoveryIdOf(authUser.id)]);

  return (
    <View testID="home-discovery">
      <SectionShell title={tr("قصص حية")} Icon={Film} iconColor="#EC4899" state={stories} testID="home-stories">
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rail}>
          {discoveryItemsOf(stories.items).slice(0, 12).map((item) => {
            const cover = discoveryCoverOf(item);
            const coverUri = cover ? thumbUrl(cover, 200) : null;
            return (
              <TouchableOpacity
                key={discoveryIdOf(item.id)}
                style={s.storyItem}
                activeOpacity={0.85}
                onPress={() => { if (typeof nav.navigate === "function") nav.navigate("ReelsTab"); }}
                testID={`home-story-${discoveryIdOf(item.id)}`}
              >
                <View style={s.storyRing}>
                   {(typeof coverUri === "string" && coverUri) ? (
                    <Image source={{ uri: coverUri }} style={s.storyImg} />
                  ) : (
                    <View style={[s.storyImg, s.storyPlaceholder]}>
                      <Film size={22} color="#EC4899" />
                    </View>
                  )}
                </View>
                <Text style={[s.storyLabel, { color: discoveryColorOf(palette.text) }]} numberOfLines={1}>{discoveryTitleOf(item.title)}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </SectionShell>

      <SectionShell title={tr("الأكثر رواجًا")} Icon={Flame} iconColor="#EF4444" state={trending} testID="home-trending">
        <ListingRail items={trending.items} />
      </SectionShell>

      <SectionShell title={tr("مقترح لك")} Icon={Sparkles} iconColor={discoveryColorOf(colors?.primary)} state={recommended} testID="home-recommended">
        <ListingRail items={recommended.items} />
      </SectionShell>

      {signedIn && (
        <SectionShell title={tr("شاهدت مؤخرًا")} Icon={Clock} iconColor={discoveryColorOf(colors?.primary)} state={recent} testID="home-recent">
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
  retryText: { color: discoveryColorOf(colors?.primary), fontWeight: "900", fontSize: 12.5 },
  storyItem: { width: 74, alignItems: "center", gap: 5 },
  storyRing: {
    width: 66, height: 66, borderRadius: 999, borderWidth: 2.5,
    borderColor: "#EC4899", padding: 2.5, overflow: "hidden",
  },
  storyImg: { flex: 1, borderRadius: 999 },
  storyPlaceholder: { alignItems: "center", justifyContent: "center", backgroundColor: "#FCE7F3" },
  storyLabel: { fontSize: 10.5, fontWeight: "700", textAlign: "center" },
});
