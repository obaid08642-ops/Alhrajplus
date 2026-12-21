import { useCallback, useEffect, useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import api from "../api";
import { colors, shadow } from "../theme";
import { useI18n } from "../I18nContext";
import MyListingPickerMobile from "./MyListingPickerMobile";

// Phase1 feature audit (mobile mirror of web SellerFeaturePanels):
// price-drop schedule list, per-listing offers, discovery profile and
// my location shares — backend features that had no UI.

export function sfRecordOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
export function sfIdOf(v) {
  if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? String(v) : null;
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s && s.length <= 128 && !/[\s\u0000-\u001f\u007f/\\?#]/.test(s) ? s : null;
}
export function sfRowsOf(v) {
  if (!Array.isArray(v)) return [];
  const out = []; const seen = new Set();
  for (const row of v.slice(0, 200)) {
    const r = sfRecordOf(row);
    const id = sfIdOf(r.id);
    if (!id || seen.has(id)) continue;
    seen.add(id); out.push(r);
    if (out.length >= 50) break;
  }
  return out;
}
export function sfTextOf(v, cap) {
  if (typeof v === "string") return v.slice(0, cap || 200);
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, cap || 200);
  return "";
}
export function sfNumberOf(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() && v.trim().length <= 32) {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
export function sfDateOf(v, len) {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, len || 10) : "";
}
export function sfCountryOf(v) {
  return typeof v === "string" && /^[A-Za-z]{2}$/.test(v.trim()) ? v.trim().toUpperCase() : undefined;
}
export function sfScoreOf(v) {
  const n = sfNumberOf(v);
  return n === null ? null : Math.min(100, Math.max(0, n));
}
export function sfMissingOf(v) {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 50).map((x) => sfTextOf(x, 120)).filter(Boolean).slice(0, 20);
}
export function sfProfileOf(v) {
  const r = sfRecordOf(v);
  const score = sfScoreOf(r.quality_score);
  const missing = sfMissingOf(r.missing);
  return score === null && missing.length === 0 ? null : { quality_score: score, missing };
}
export function sfTranslateOf(t, key) {
  if (typeof t !== "function") return key;
  try { const v = t(key); return typeof v === "string" && v ? v : key; } catch (_) { return key; }
}
function sfGet(path, params) {
  try { return Promise.resolve(api.get(path, params ? { params } : undefined)); }
  catch (e) { return Promise.reject(e); }
}

export default function SellerFeaturePanelsMobile(props) {
    const { country, userId, navigation } = props && typeof props === "object" ? props : {};
    const i18n = useI18n();
    const t = i18n && typeof i18n === "object" ? i18n.t : null;
    const cleanUserId = sfIdOf(userId);
    const cleanCountry = sfCountryOf(country);
    const [drops, setDrops] = useState(null);
    const [shares, setShares] = useState(null);
    const [listingId, setListingId] = useState("");
    const [offers, setOffers] = useState(null);
    const [profile, setProfile] = useState(null);
    const cleanListingId = sfIdOf(listingId);

    const loadShares = useCallback(() => {
        if (!cleanUserId) { setShares([]); return; }
        sfGet("/chat/location-share")
            .then((res) => setShares(sfRowsOf(res && res.data)))
            .catch(() => setShares([]));
    }, [cleanUserId]);

    useEffect(() => {
        if (!cleanUserId) { setDrops([]); setShares([]); return undefined; }
        let alive = true;
        sfGet("/users/me/price-drop-schedules", { country_code: cleanCountry })
            .then((res) => { if (alive) setDrops(sfRowsOf(sfRecordOf(res && res.data).items)); })
            .catch(() => { if (alive) setDrops([]); });
        loadShares();
        return () => { alive = false; };
    }, [cleanCountry, loadShares, cleanUserId]);

    useEffect(() => {
        if (!cleanListingId) { setOffers(null); setProfile(null); return undefined; }
        let alive = true;
        sfGet(`/listings/${encodeURIComponent(cleanListingId)}/offers`, { country_code: cleanCountry })
            .then((res) => { if (alive) setOffers(sfRowsOf(res && res.data)); })
            .catch(() => { if (alive) setOffers([]); });
        sfGet(`/listings/${encodeURIComponent(cleanListingId)}/discovery-profile`)
            .then((res) => { if (alive) setProfile(sfProfileOf(res && res.data)); })
            .catch(() => { if (alive) setProfile(null); });
        return () => { alive = false; };
    }, [cleanListingId, cleanCountry]);

    const stopShare = async (id) => {
        const cleanId = sfIdOf(id);
        if (!cleanId) return;
        try {
            await api.post(`/chat/location-share/${encodeURIComponent(cleanId)}/stop`);
            loadShares();
        } catch (_) {}
    };
    const openListing = (id) => {
        const cleanId = sfIdOf(id);
        if (!cleanId || !navigation || typeof navigation.navigate !== "function") return;
        try { navigation.navigate("ListingDetail", { id: cleanId }); } catch (_) {}
    };

    return (
        <View style={{ gap: 16 }}>
            <View testID="dashboard-price-drops" style={[s.section, shadow.card]}>
                <Text style={s.title}>{sfTranslateOf(t, "جدولة تخفيض السعر تلقائيًا")}</Text>
                {drops === null ? <Text style={s.muted}>{sfTranslateOf(t, "جاري التحميل...")}</Text>
                    : drops.length === 0 ? <Text style={s.muted}>{sfTranslateOf(t, "لا جدولة تخفيض نشطة أو متوقفة")}</Text>
                    : drops.map((d) => (
                        <TouchableOpacity key={d.id} accessibilityRole="button"
                            accessibilityLabel={sfTranslateOf(t, "إعلان")}
                            onPress={() => openListing(d.listing_id)}>
                            <Text style={s.line}>
                                {sfNumberOf(d.pct) === null ? "" : sfNumberOf(d.pct)}% · {sfNumberOf(d.interval_days) === null ? "" : sfNumberOf(d.interval_days)} {sfTranslateOf(t, "يوم")} · {sfTranslateOf(t, "الحالة")}: {sfTextOf(d.status, 60)}
                                {sfDateOf(d.next_drop_at, 10) ? ` · ${sfTranslateOf(t, "التخفيض القادم")}: ${sfDateOf(d.next_drop_at, 10)}` : ""}
                            </Text>
                        </TouchableOpacity>
                    ))}
            </View>

            <View testID="dashboard-listing-offers" style={[s.section, shadow.card]}>
                <Text style={s.title}>{sfTranslateOf(t, "عروض إعلان محدد")}</Text>
                <MyListingPickerMobile value={listingId} onChange={setListingId} />
                {!!cleanListingId && Array.isArray(offers) && offers.length === 0 && (
                    <Text style={s.muted}>{sfTranslateOf(t, "لا عروض على هذا الإعلان بعد")}</Text>
                )}
                {sfRowsOf(offers).map((o) => (
                    <Text key={sfIdOf(o.id)} style={s.line}>
                        {(sfNumberOf(o.amount) === null ? 0 : sfNumberOf(o.amount)).toLocaleString()} · {sfTranslateOf(t, "الحالة")}: {sfTextOf(o.status, 60)}
                        {sfTextOf(o.message, 500) ? ` · ${sfTextOf(o.message, 500)}` : ""}
                    </Text>
                ))}
                {!!profile && (
                    <View testID="dashboard-discovery-profile">
                        <Text style={s.line}>
                            {sfTranslateOf(t, "جاهزية الظهور والاكتشاف")} · {sfTranslateOf(t, "درجة الجاهزية")}: {profile.quality_score === null ? "" : profile.quality_score}/100
                        </Text>
                        {sfMissingOf(profile.missing).length > 0 && (
                            <Text style={s.muted}>
                                {sfTranslateOf(t, "نقاط تحتاج تحسينًا")}: {sfMissingOf(profile.missing).join(", ")}
                            </Text>
                        )}
                    </View>
                )}
            </View>

            <View testID="dashboard-location-shares" style={[s.section, shadow.card]}>
                <Text style={s.title}>{sfTranslateOf(t, "مشاركة الموقع (بعد إتمام الصفقة)")}</Text>
                {shares === null ? <Text style={s.muted}>{sfTranslateOf(t, "جاري التحميل...")}</Text>
                    : shares.length === 0 ? <Text style={s.muted}>{sfTranslateOf(t, "لا مشاركات موقع")}</Text>
                    : shares.map((sh) => (
                        <View key={sh.id} style={s.row}>
                            <Text style={s.line}>
                                {sh.active === true ? sfTranslateOf(t, "مشاركة نشطة") : sfTranslateOf(t, "انتهت المشاركة")}
                                {sfDateOf(sh.expires_at, 16) ? ` · ${sfDateOf(sh.expires_at, 16).replace("T", " ")}` : ""}
                            </Text>
                            {sh.active === true && cleanUserId && sfIdOf(sh.sender_id) === cleanUserId && (
                                <TouchableOpacity accessibilityRole="button"
                                    accessibilityLabel={sfTranslateOf(t, "إيقاف المشاركة")}
                                    testID={`stop-share-${sfIdOf(sh.id)}`}
                                    onPress={() => stopShare(sh.id)} style={s.stopBtn}>
                                    <Text style={s.stopText}>{sfTranslateOf(t, "إيقاف المشاركة")}</Text>
                                </TouchableOpacity>
                            )}
                        </View>
                    ))}
            </View>
        </View>
    );
}

const s = StyleSheet.create({
    section: {
        backgroundColor: colors.surface, borderWidth: 1,
        borderColor: colors.border, borderRadius: 20, padding: 16, gap: 8,
    },
    title: { color: colors.text, fontSize: 15, fontWeight: "900" },
    line: { color: colors.text, fontSize: 13 },
    muted: { color: colors.textMuted, fontSize: 13 },
    row: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
    stopBtn: {
        borderWidth: 1, borderColor: "#FCA5A5", borderRadius: 12,
        paddingHorizontal: 12, minHeight: 44, justifyContent: "center",
    },
    stopText: { color: "#DC2626", fontWeight: "800", fontSize: 12 },
});
