/**
 * Phase 4 slice 4W-mobile — home discovery surfaces:
 *   stories strip (story-format listings -> Reels tab),
 *   trending (GET /listings/trending), recommended (GET /listings/recommended),
 *   recently viewed (GET /listings/recent, signed-in only),
 *   latest (GET /discovery/listings — web LatestSection parity).
 * Each section loads independently with its own loading/error/empty state so
 * one failing endpoint never blanks the home feed. Stories come from the
 * dedicated GET /listings/stories feed (story-format listings, country-scoped
 * by the api interceptor).
 */
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator, Image, Modal, ScrollView, StyleSheet, Text,
  TouchableOpacity, View,
} from "react-native";
import { useNavigation } from "@react-navigation/native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Clock, Film, Flame, Sparkles } from "lucide-react-native";
import api from "../api";
import { showFeedback } from "../feedbackStore";
import { useAuth } from "../AuthContext";
import { useCountry } from "../CountryContext";
import { useI18n, tr as globalTr } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import { colors } from "../theme";
import ListingCard from "./ListingCard";
import { thumbUrl } from "../imageUrl";
import { firstReasonLabel } from "../recommendationReasons";
import { cleanInterestSlugs, interestsStorageKey } from "../interests";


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
// Throwing getters / null or throwing contexts must never crash the
// home rails: every external read degrades, text falls back to Arabic.
const safeGet = (o, k) => { try { return o?.[k]; } catch { return undefined; } };
const safeKeysLen = (o) => {
  try { return Object.keys(discoveryRecordOf(o)).length; } catch { return 0; }
};
const safeCall = (fn, arg, owner) => {
  try {
    const r = typeof fn === "function" ? fn.call(owner, arg) : undefined;
    if (r && typeof r.catch === "function") r.catch(() => {});
    return true;
  } catch { return false; }
};
export function discoveryIdOf(v) {
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
  if (typeof v !== "string") return null;
  const id = v.trim();
  return id && id.length <= 128 && !/[\s\u0000-\u001f\u007f]/.test(id) ? id : null;
}
export function discoveryItemsOf(data) {
  const nested = safeGet(discoveryRecordOf(data), "items");
  const rows = Array.isArray(data) ? data : (Array.isArray(nested) ? nested : []);
  const out = [];
  const seen = new Set();
  let len = 0;
  try { len = Math.min(rows.length, DISCOVERY_MAX_SCAN); } catch { return []; }
  for (let i = 0; i < len && out.length < DISCOVERY_MAX_ITEMS; i++) {
    let item;
    try { item = rows[i]; } catch { continue; }
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const id = discoveryIdOf(safeGet(item, "id"));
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
  const images = safeGet(discoveryRecordOf(item), "images");
  if (!Array.isArray(images)) return null;
  let len = 0;
  try { len = Math.min(images.length, 50); } catch { return null; }
  for (let i = 0; i < len; i++) {
    let v;
    try { v = images[i]; } catch { continue; }
    if (typeof v !== "string") continue;
    const url = v.trim();
    if (url && url.length <= 2048 && !/[\u0000-\u001f\u007f]/.test(url)) return url;
  }
  return null;
}
export function discoveryCoverUriOf(item) {
  const cover = discoveryCoverOf(item);
  if (!cover) return null;
  try {
    const uri = thumbUrl(cover, 200);
    return typeof uri === "string" && uri && uri.length <= 2048 ? uri : null;
  } catch { return null; }
}
export function discoveryNavigateOf(nav) {
  return safeCall(safeGet(discoveryRecordOf(nav), "navigate"), "ReelsTab", nav);
}
export function discoveryRetryOf(state) {
  const load = safeGet(discoveryRecordOf(state), "load");
  return typeof load === "function" ? () => safeCall(load) : undefined;
}
export function discoveryTextOf(t, key) {
  try {
    const v = typeof t === "function" ? t(key) : null;
    if (typeof v === "string" && v.trim()) return v.slice(0, 500);
  } catch (_) {}
  return typeof key === "string" ? key.slice(0, 500) : "";
}
export function tr(key) {
  return discoveryTextOf(globalTr, key);
}
function discoveryColorOf(v) {
  return typeof v === "string" && v.trim() && v.trim().length <= 64
    && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : undefined;
}

function useSection(loader, deps, enabled = true) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(enabled);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    if (!enabled) { safeCall(setLoading, false); return; }
    safeCall(setLoading, true);
    safeCall(setFailed, false);
    try {
      const data = await loader();
      safeCall(setItems, discoveryItemsOf(data));
    } catch (_) {
      safeCall(setItems, []);
      safeCall(setFailed, true);
    } finally {
      safeCall(setLoading, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...(Array.isArray(deps) ? deps.slice(0, 10) : []), enabled]);
  useEffect(() => { safeCall(load); }, [load]);
  return { items, loading, failed, load };
}

function SectionShell(props) {
  const rec = discoveryRecordOf(props);
  const title = safeGet(rec, "title");
  const Icon = safeGet(rec, "Icon");
  const iconColor = safeGet(rec, "iconColor");
  const state = discoveryRecordOf(safeGet(rec, "state"));
  const rawTestID = safeGet(rec, "testID");
  const testID = typeof rawTestID === "string" && rawTestID.length <= 64
    ? rawTestID : "home-section";
  const children = safeGet(rec, "children");
  const action = safeGet(rec, "action");
  const items = discoveryItemsOf(safeGet(state, "items"));
  const t = safeGet(useI18n(), "t");
  const tr = (key) => discoveryTextOf(t, key);
  const palette = discoveryRecordOf(safeGet(useThemeMode(), "palette"));
  const IconComp = Icon && (typeof Icon === "function" || typeof Icon === "object") ? Icon : Film;
  const retry = discoveryRetryOf(state);
  const titleText = discoveryTitleOf(title);
  const errorText = tr("تعذر تحميل هذا القسم");
  const retryLabel = tr("إعادة المحاولة");
  const emptyText = tr("لا توجد إعلانات هنا بعد");
  const loading = safeGet(state, "loading") === true;
  const failed = safeGet(state, "failed") === true;
  const primary = discoveryColorOf(safeGet(colors, "primary"));
  if (!loading && !failed && items.length === 0) return null;
  return (
    <View style={s.section} testID={testID}>
      <View style={s.head}>
        <IconComp size={20} color={discoveryColorOf(iconColor)} />
        <Text style={[s.title, { color: discoveryColorOf(safeGet(palette, "text")) }]}
          accessibilityRole="text" accessibilityLabel={titleText}>{titleText}</Text>
        {action && !loading && !failed && items.length > 0 ? (
          <TouchableOpacity testID={`${testID}-view-all`}
            accessibilityRole="button" accessibilityLabel={tr("عرض الكل")}
            onPress={() => safeCall(action)}
            style={{ marginStart: "auto", minHeight: 44, justifyContent: "center", paddingHorizontal: 8 }}>
            <Text style={s.retryText}>{tr("عرض الكل")}</Text>
          </TouchableOpacity>
        ) : null}
      </View>
      {loading ? (
        <ActivityIndicator color={primary} style={{ paddingVertical: 22 }} testID={`${testID}-loading`} />
      ) : failed ? (
        <View style={s.stateRow} testID={`${testID}-error`}>
          <Text style={[s.stateText, { color: discoveryColorOf(safeGet(palette, "textMuted")) }]}
            accessibilityRole="text" accessibilityLabel={errorText}>{errorText}</Text>
          <TouchableOpacity onPress={retry} testID={`${testID}-retry`} style={{ minHeight: 48, justifyContent: "center", paddingHorizontal: 8 }}
            accessibilityRole="button" accessibilityLabel={retryLabel}
            accessibilityState={{ disabled: !retry }}>
            <Text style={s.retryText}>{retryLabel}</Text>
          </TouchableOpacity>
        </View>
      ) : items.length === 0 ? (
        <Text style={[s.stateText, s.statePad, { color: discoveryColorOf(safeGet(palette, "textMuted")) }]} testID={`${testID}-empty`}
          accessibilityRole="text" accessibilityLabel={emptyText}>
          {emptyText}
        </Text>
      ) : children}
    </View>
  );
}

function ListingRail(props) {
  const items = discoveryItemsOf(safeGet(discoveryRecordOf(props), "items"));
  const t = safeGet(useI18n(), "t");
  const tr = (key) => discoveryTextOf(t, key);
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rail}>
      {items.slice(0, 10).map((item) => {
        const reason = firstReasonLabel(item, tr);
        return (
          <View key={discoveryIdOf(safeGet(item, "id"))} style={s.railCard}>
            <ListingCard listing={item} />
            {reason ? <Text testID="rec-reason" style={s.reasonText}>{reason}</Text> : null}
          </View>
        );
      })}
    </ScrollView>
  );
}

export default function HomeDiscovery(props) {
  // Deferred until the user scrolls toward the rails (web
  // IntersectionObserver parity): bounce sessions pay no rail
  // requests. Default (no prop) loads immediately.
  const deferred = safeGet(props, "deferred") === true;
  const t = safeGet(useI18n(), "t");
  const tr = (key) => discoveryTextOf(t, key);
  const authUser = discoveryRecordOf(safeGet(useAuth(), "user"));
  const signedIn = safeKeysLen(authUser) > 0;
  const dataVersion = safeGet(useCountry(), "dataVersion");
  const palette = discoveryRecordOf(safeGet(useThemeMode(), "palette"));
  const nav = useNavigation();
  const primary = discoveryColorOf(safeGet(colors, "primary"));
  const storiesTitle = tr("قصص حية");
  const fetchData = async (path, limit, extra) => {
    const get = safeGet(api, "get");
    if (typeof get !== "function") throw new Error("api");
    const res = await get.call(api, path, { params: { limit, ...(extra || {}) } });
    return safeGet(res, "data");
  };

  const stories = useSection(() => fetchData("/listings/stories", 20), [dataVersion], !deferred);
  const trending = useSection(() => fetchData("/listings/trending", 10), [dataVersion], !deferred);
  const [personalize, setPersonalize] = useState(true);
  const [personalizeReady, setPersonalizeReady] = useState(false);
  useEffect(() => {
    AsyncStorage.getItem("hp_personalize")
      .then((v) => { if (v === "0") setPersonalize(false); })
      .catch(() => {})
      .finally(() => setPersonalizeReady(true));
  }, []);
  // Guest onboarding interests (AsyncStorage, per country) feed the
  // recommended rail without an account; signed-in interests live
  // on the account server-side.
  const countryCode = safeGet(safeGet(useCountry(), "country"), "code");
  const [guestInterests, setGuestInterests] = useState([]);
  const [interestsReady, setInterestsReady] = useState(false);
  useEffect(() => {
    if (signedIn || typeof countryCode !== "string") {
      setGuestInterests([]);
      setInterestsReady(true);
      return;
    }
    AsyncStorage.getItem(interestsStorageKey(countryCode))
      .then((raw) => setGuestInterests(
        cleanInterestSlugs(raw ? JSON.parse(raw) : [])))
      .catch(() => setGuestInterests([]))
      .finally(() => setInterestsReady(true));
  }, [signedIn, countryCode, dataVersion]);
  // Web parity: guests without interests never fetch recommended,
  // and nobody fetches it before personalize/interests hydration
  // (which used to refetch with the settled params moments later).
  const recommended = useSection(
    () => fetchData("/listings/recommended", 10,
      !personalize ? { personalize: "0" }
        : guestInterests.length
          ? { interests: guestInterests.join(",") } : {}),
    [dataVersion, personalize, guestInterests.join(",")],
    !deferred && personalizeReady && interestsReady
      && (signedIn || guestInterests.length > 0));
  const [recentCleared, setRecentCleared] = useState(false);
  const [storyViewer, setStoryViewer] = useState(null);
  const openStory = (item) => {
    setStoryViewer(item);
    const id = discoveryIdOf(safeGet(item, "id"));
    if (id) api.post(`/listings/stories/${encodeURIComponent(id)}/view`).catch(() => {});
  };
  const latest = useSection(() => fetchData("/discovery/listings", 10), [dataVersion], !deferred);
  const recent = useSection(async () => {
    if (!signedIn) return [];
    return fetchData("/listings/recent", 10);
  }, [dataVersion, discoveryIdOf(safeGet(authUser, "id"))],
  !deferred && signedIn);

  return (
    <View testID="home-discovery">
      <SectionShell title={storiesTitle} Icon={Film} iconColor={discoveryColorOf(safeGet(palette, "primaryStrong"))} state={stories} testID="home-stories" action={() => discoveryNavigateOf(nav)}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rail}>
          {discoveryItemsOf(safeGet(stories, "items")).filter((item) => discoveryCoverUriOf(item)).slice(0, 12).map((item) => {
            const coverUri = discoveryCoverUriOf(item);
            const storyId = discoveryIdOf(safeGet(item, "id"));
            const storyTitle = discoveryTitleOf(safeGet(item, "title"));
            const storyLabel = storyTitle || storiesTitle;
            return (
              <TouchableOpacity
                key={storyId}
                style={s.storyItem}
                activeOpacity={0.85}
                onPress={() => openStory(item)}
                accessibilityRole="button" accessibilityLabel={storyLabel}
                testID={`home-story-${storyId}`}
              >
                <View style={[s.storyRing, { borderColor: discoveryColorOf(safeGet(palette, "primary")) }]}>
                   {(typeof coverUri === "string" && coverUri) ? (
                    <Image source={{ uri: coverUri }} style={s.storyImg} accessibilityRole="image" accessibilityLabel={storyLabel} />
                  ) : (
                    <View style={[s.storyImg, s.storyPlaceholder, { backgroundColor: discoveryColorOf(safeGet(palette, "categoryBg")) }]}>
                      <Film size={24} color={discoveryColorOf(safeGet(palette, "primaryStrong"))} />
                    </View>
                  )}
                </View>
                <Text style={[s.storyLabel, { color: discoveryColorOf(safeGet(palette, "text")) }]} numberOfLines={1}>{storyTitle}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </SectionShell>
      {storyViewer && (
        <Modal visible transparent animationType="fade" onRequestClose={() => setStoryViewer(null)}>
          <View testID="story-viewer" style={{ flex: 1, backgroundColor: colors.mediaOverlay, justifyContent: "center", padding: 16 }}>
            {!!discoveryCoverUriOf(storyViewer) && (
              <Image source={{ uri: discoveryCoverUriOf(storyViewer) }} accessibilityRole="image"
                accessibilityLabel={discoveryTitleOf(safeGet(storyViewer, "title"))}
                style={{ width: "100%", aspectRatio: 3 / 4, borderRadius: 24 }} />
            )}
            <Text style={{ color: colors.onMedia, fontWeight: "800", fontSize: 16, marginTop: 12 }} numberOfLines={2}>
              {discoveryTitleOf(safeGet(storyViewer, "title"))}
            </Text>
            <View style={{ flexDirection: "row", gap: 12, marginTop: 12 }}>
              <TouchableOpacity testID="story-viewer-listing" accessibilityRole="button" accessibilityLabel={tr("عرض الإعلان")}
                onPress={() => { const id = discoveryIdOf(safeGet(storyViewer, "id")); setStoryViewer(null); if (id) { try { nav.navigate("ListingDetail", { id }); } catch (_) {} } }}
                style={{ minHeight: 48, paddingHorizontal: 16, borderRadius: 999, justifyContent: "center", backgroundColor: discoveryColorOf(safeGet(palette, "primary")) }}>
                <Text style={{ color: colors.onMedia, fontWeight: "800" }}>{tr("عرض الإعلان")}</Text>
              </TouchableOpacity>
              <TouchableOpacity testID="story-viewer-close" accessibilityRole="button" accessibilityLabel={tr("إغلاق")}
                onPress={() => setStoryViewer(null)}
                style={{ minHeight: 48, paddingHorizontal: 16, borderRadius: 999, justifyContent: "center", borderWidth: 1, borderColor: colors.onMedia }}>
                <Text style={{ color: colors.onMedia, fontWeight: "800" }}>{tr("إغلاق")}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>
      )}

      <SectionShell title={tr("الأكثر رواجًا")} Icon={Flame} iconColor={discoveryColorOf(safeGet(palette, "primaryStrong"))} state={trending} testID="home-trending">
        <ListingRail items={safeGet(trending, "items")} />
      </SectionShell>

      <SectionShell title={tr("مقترح لك")} Icon={Sparkles} iconColor={discoveryColorOf(safeGet(palette, "primaryStrong"))} state={recommended} testID="home-recommended">
        <ListingRail items={safeGet(recommended, "items")} />
        <TouchableOpacity accessibilityRole="button" testID="recommended-personalize-toggle"
          accessibilityLabel={personalize ? tr("تعطيل") : tr("تفعيل")}
          onPress={() => { const next = !personalize; setPersonalize(next); AsyncStorage.setItem("hp_personalize", next ? "1" : "0").catch(() => {}); }}
          style={{ minHeight: 48, justifyContent: "center", paddingHorizontal: 14 }}>
          <Text style={{ color: discoveryColorOf(safeGet(palette, "textMuted")), fontWeight: "700", fontSize: 12 }}>
            {personalize ? tr("تعطيل") : tr("تفعيل")}
          </Text>
        </TouchableOpacity>
      </SectionShell>

      <SectionShell title={tr("أحدث الإعلانات")} Icon={Sparkles} iconColor={discoveryColorOf(safeGet(palette, "primaryStrong"))} state={latest} testID="home-latest">
        <ListingRail items={safeGet(latest, "items")} />
      </SectionShell>

      {signedIn && !recentCleared && (
        <SectionShell title={tr("شاهدت مؤخرًا")} Icon={Clock} iconColor={discoveryColorOf(safeGet(palette, "primaryStrong"))} state={recent} testID="home-recent">
          <ListingRail items={safeGet(recent, "items")} />
          <View style={{ flexDirection: "row", gap: 16, paddingHorizontal: 14, paddingTop: 6 }}>
            <TouchableOpacity accessibilityRole="button" testID="recent-clear" style={{ minHeight: 48, justifyContent: "center", paddingHorizontal: 8 }}
              onPress={async () => { try { await api.delete("/listings/recent"); setRecentCleared(true); } catch (_) { showFeedback(tr("تعذر تنفيذ الإجراء")); } }}>
              <Text style={s.retryText}>{tr("مسح السجل")}</Text>
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" testID="recent-stop" style={{ minHeight: 48, justifyContent: "center", paddingHorizontal: 8 }}
              onPress={async () => { try { await api.put("/listings/recent/preference", { enabled: false }); setRecentCleared(true); } catch (_) { showFeedback(tr("تعذر تنفيذ الإجراء")); } }}>
              <Text style={s.retryText}>{tr("إيقاف التسجيل")}</Text>
            </TouchableOpacity>
          </View>
        </SectionShell>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  section: { marginTop: 18 },
  reasonText: { fontSize: 12, opacity: 0.65, marginTop: 4 },
  head: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 14, marginBottom: 9 },
  title: { fontSize: 20, fontWeight: "700" },
  rail: { paddingHorizontal: 14, gap: 10, paddingBottom: 4 },
  railCard: { width: 164 },
  stateRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 14 },
  stateText: { fontSize: 14 },
  statePad: { paddingHorizontal: 14, paddingVertical: 14 },
  retryText: { color: discoveryColorOf(safeGet(colors, "primaryText")), fontWeight: "700", fontSize: 14 },
  storyItem: { width: 74, alignItems: "center", gap: 5 },
  storyRing: {
    width: 66, height: 66, borderRadius: 999, borderWidth: 2.5,
    padding: 2.5, overflow: "hidden",
  },
  storyImg: { flex: 1, borderRadius: 999 },
  storyPlaceholder: { alignItems: "center", justifyContent: "center" },
  storyLabel: { fontSize: 12, fontWeight: "700", textAlign: "center" },
});
