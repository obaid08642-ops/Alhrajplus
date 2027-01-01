// S32b (U-082/U-083) mobile: free/giveaway section, free
// showroom/agency entities, entity page, meetup checklist.
// No subscription/payment/coins on any surface.
import { useCallback, useEffect, useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
    View, Text, ScrollView, TouchableOpacity, StyleSheet,
    ActivityIndicator, TextInput,
} from "react-native";
import { ToggleSwitch } from "../components/ui/primitives";
import api from "../api";
import { radius } from "../theme";
import { useThemeMode } from "../ThemeContext";
import { useAuth } from "../AuthContext";
import { useCountry } from "../CountryContext";
import { useI18n } from "../I18nContext";
import ListingCard from "../components/ListingCard";
import CityPickerMobile from "../components/CityPickerMobile";
import { CLAIM_STATUS_LABELS, ENTITY_KIND_LABELS, GIVEAWAY_KIND_LABELS } from "../freeGrowth";
import { fill } from "../earnedCoins";

const ccOf = (country) => country?.current?.code
    || country?.current?.country_code || country?.code || "SA";
const errText = (e, fallback) => e?.response?.data?.detail || fallback;

export function FreeSectionScreen({ navigation }) {
    const { palette } = useThemeMode();
    const styles = makeStyles(palette);
    const { t } = useI18n();
    const { user } = useAuth();
    const country = useCountry();
    const cc = ccOf(country);
    const [kind, setKind] = useState("");
    const [city, setCity] = useState("");
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [pledge, setPledge] = useState(false);
    const [claims, setClaims] = useState([]);
    const [points, setPoints] = useState(null);

    const load = useCallback(async () => {
        setLoading(true); setLoadError(false);
        try {
            const params = { country_code: cc };
            if (kind) params.kind = kind;
            if (city) params.city = city;
            const { data } = await api.get("/free-section", { params });
            setItems(Array.isArray(data?.items) ? data.items : []);
        } catch (_) { setItems([]); setLoadError(true); }
        finally { setLoading(false); }
    }, [cc, kind, city]);
    useEffect(() => { load(); }, [load]);
    const loadMoreJoined = async () => {
        if (joinedBusy || mine.joined.length >= joinedTotal) return;
        setJoinedBusy(true);
        try {
            const { data } = await api.get("/seller-entities/mine", {
                params: { country_code: cc, joined_limit: 50,
                    joined_offset: mine.joined.length } });
            const rows = Array.isArray(data?.joined) ? data.joined : [];
            setMine((prev) => ({ ...prev, joined: [...prev.joined,
                ...rows.filter((r) => !prev.joined
                    .some((x) => x.id === r.id))] }));
            if (Number.isFinite(data?.joined_total)) {
                setJoinedTotal(data.joined_total);
            }
        } catch (e) { showFeedback(errText(e, t("تعذر تحميل البيانات"))); }
        finally { setJoinedBusy(false); }
    };

    const loadClaims = useCallback(async () => {
        if (!user) { setClaims([]); setPoints(null); return; }
        try {
            const { data } = await api.get("/giveaway/claims/mine",
                { params: { country_code: cc } });
            setClaims(Array.isArray(data?.items) ? data.items : []);
        } catch (_) { setClaims([]); }
        try {
            const { data } = await api.get("/viewings/meeting-points",
                { params: { country_code: cc } });
            setPoints(data);
        } catch (_) { setPoints(null); }
    }, [cc, user]);
    useEffect(() => { loadClaims(); }, [loadClaims]);

    const decide = async (claimRow, action) => {
        try {
            await api.post(
                `/giveaway/claims/${encodeURIComponent(claimRow.id)}/decide`,
                { action, country_code: cc });
            showFeedback(t("تم حسم الطلب"));
            loadClaims(); load();
        } catch (e) { showFeedback(errText(e, t("تعذر تنفيذ الإجراء"))); }
    };

    const claim = (item) => {
        if (!user) { navigation.navigate("Login"); return; }
        showFeedback(t("طلب عطاء"),
            t("أتعهد أن أستخدم ما أستلمه بنفسي وألا أعيد بيعه"),
            [{ text: t("إلغاء"), style: "cancel" },
             { text: t("إرسال الطلب"), onPress: async () => {
                 try {
                     await api.post(
                         `/listings/${encodeURIComponent(item.id)}/giveaway/claim`,
                         { pledge_no_resale: true, country_code: cc });
                     showFeedback(t("تم إرسال طلبك — سيصلك رد المعطي"));
                     loadClaims();
                 } catch (e) { showFeedback(errText(e, t("تعذر تنفيذ الإجراء"))); }
             } }]);
    };

    return (
        <ScrollView style={styles.screen} testID="free-section-screen">
            <Text style={styles.h1}>{t("القسم المجاني — عطاء وإعادة استخدام")}</Text>
            <Text style={styles.note}>
                {t("كل ما هنا بسعر صفر مقصود وموسوم — لا دفع ولا رسوم، والاستلام بالاتفاق المباشر في مكان عام. إعادة بيع ما تستلمه بالعطاء ممنوعة.")}
            </Text>
            <View style={styles.row}>
                {["", "giveaway", "reuse", "donation"].map((k) => (
                    <TouchableOpacity key={k || "all"} testID={`free-kind-${k || "all"}`}
                        accessibilityRole="button"
                        onPress={() => setKind(k)}
                        style={[styles.chip, kind === k && styles.chipOn]}>
                        <Text style={kind === k ? styles.chipTextOn : styles.chipText}>
                            {k ? t(GIVEAWAY_KIND_LABELS[k]) : t("الكل")}
                        </Text>
                    </TouchableOpacity>
                ))}
            </View>
            <CityPickerMobile country={cc} value={city} testID="free-city-filter"
                onChange={(name) => setCity(name)} />
            {loading ? <ActivityIndicator style={{ marginTop: 24 }} />
                : loadError
                    ? <View testID="free-error">
                        <Text style={styles.note}>{t("تعذر تحميل البيانات")}</Text>
                        <TouchableOpacity testID="free-retry" accessibilityRole="button"
                            accessibilityLabel={t("إعادة المحاولة")} onPress={load}
                            style={styles.primaryBtn}>
                            <Text style={styles.primaryText}>{t("إعادة المحاولة")}</Text>
                        </TouchableOpacity>
                    </View>
                : items.length === 0
                    ? <Text style={styles.note} testID="free-empty">{city ? t("لا توجد نتائج") : t("لا عطاءات متاحة حاليًا في دولتك")}</Text>
                    : items.map((item) => (
                        <View key={item.id}>
                            <ListingCard listing={item} />
                            {item.giveaway_block ? (
                                <TouchableOpacity testID={`claim-${item.id}`}
                                    accessibilityRole="button"
                                    onPress={() => claim(item)}
                                    style={styles.claimBtn}>
                                    <Text style={styles.claimText}>{t("اطلب هذا العطاء")}</Text>
                                </TouchableOpacity>
                            ) : null}
                        </View>
                    ))}
            {user ? (
                <View testID="my-giveaway-claims">
                    <Text style={styles.h2}>{t("طلبات العطاء")}</Text>
                    {claims.length === 0
                        ? <Text style={styles.note}>{t("لا طلبات عطاء بعد")}</Text>
                        : claims.map((c) => (
                            <View key={c.id} testID={`claim-row-${c.id}`}
                                style={styles.entityCard}>
                                <Text style={styles.note}>
                                    {c.listing_title} · {c.role === "giver" ? t("أنت المعطي") : t("أنت المستلم")} · {t(CLAIM_STATUS_LABELS[c.status] || c.status)}
                                </Text>
                                {c.status === "pending" && c.role === "giver" ? (
                                    <View style={styles.row}>
                                        <TouchableOpacity style={styles.primaryBtn}
                                            testID={`claim-accept-${c.id}`}
                                            accessibilityRole="button"
                                            onPress={() => decide(c, "accept")}>
                                            <Text style={styles.primaryText}>{t("قبول")}</Text>
                                        </TouchableOpacity>
                                        <TouchableOpacity style={styles.chip}
                                            testID={`claim-decline-${c.id}`}
                                            accessibilityRole="button"
                                            onPress={() => decide(c, "decline")}>
                                            <Text style={styles.chipText}>{t("رفض")}</Text>
                                        </TouchableOpacity>
                                    </View>
                                ) : null}
                                {c.status === "pending" && c.role === "claimer" ? (
                                    <TouchableOpacity style={styles.chip}
                                        testID={`claim-cancel-${c.id}`}
                                        accessibilityRole="button"
                                        onPress={() => decide(c, "cancel")}>
                                        <Text style={styles.chipText}>{t("إلغاء")}</Text>
                                    </TouchableOpacity>
                                ) : null}
                            </View>
                        ))}
                </View>
            ) : null}
            {points?.points?.length > 0 ? (
                <View testID="meeting-points" style={styles.entityCard}>
                    <Text style={styles.h2}>{t("أنواع أماكن لقاء عامة مقترحة")}</Text>
                    {points.points.map((pt) => (
                        <Text key={pt.code} style={styles.note}>
                            {pt.label_ar} — {pt.tip_ar}
                        </Text>
                    ))}
                    {points.disclaimer_ar ? (
                        <Text style={[styles.note, { color: palette.warning, fontWeight: "700" }]}>
                            {points.disclaimer_ar}
                        </Text>
                    ) : null}
                </View>
            ) : null}
            <View style={{ height: 32 }} />
        </ScrollView>
    );
}

export function EntitiesScreen({ navigation }) {
    const { palette } = useThemeMode();
    const styles = makeStyles(palette);
    const { t } = useI18n();
    const { user } = useAuth();
    const country = useCountry();
    const cc = ccOf(country);
    const [items, setItems] = useState([]);
    const [mine, setMine] = useState({ owned: [], joined: [] });
    const [joinedTotal, setJoinedTotal] = useState(0);
    const [joinedBusy, setJoinedBusy] = useState(false);
    const [kind, setKind] = useState("showroom");
    const [name, setName] = useState("");
    const [city, setCity] = useState("");
    const [description, setDescription] = useState("");
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [query, setQuery] = useState("");
    const [appliedQuery, setAppliedQuery] = useState("");
    const [kindFilter, setKindFilter] = useState("");
    const [sort, setSort] = useState("newest");
    const [total, setTotal] = useState(0);
    const [loadingMore, setLoadingMore] = useState(false);
    const [respondBusy, setRespondBusy] = useState("");

    const dirParams = (offset) => ({
        country_code: cc, limit: 24, offset, sort,
        ...(appliedQuery ? { q: appliedQuery } : {}),
        ...(kindFilter ? { kind: kindFilter } : {}),
    });
    const load = useCallback(async () => {
        setLoading(true); setLoadError(false);
        try {
            const { data } = await api.get("/seller-entities",
                { params: {
                    country_code: cc, limit: 24, offset: 0, sort,
                    ...(appliedQuery ? { q: appliedQuery } : {}),
                    ...(kindFilter ? { kind: kindFilter } : {}),
                } });
            const rows = Array.isArray(data?.items) ? data.items : [];
            setItems(rows);
            setTotal(Number.isFinite(data?.total) ? data.total : rows.length);
        } catch (_) { setItems([]); setTotal(0); setLoadError(true); }
        finally { setLoading(false); }
        if (user) {
            try {
                const { data } = await api.get("/seller-entities/mine",
                    { params: { country_code: cc } });
                setMine({ owned: data?.owned || [], joined: data?.joined || [] });
                setJoinedTotal(Number.isFinite(data?.joined_total)
                    ? data.joined_total : (data?.joined || []).length);
            } catch (_) { /* directory still renders */ }
        } else {
            setMine({ owned: [], joined: [] }); setJoinedTotal(0);
        }
    }, [cc, user, appliedQuery, kindFilter, sort]);
    const loadMore = async () => {
        if (loadingMore || items.length >= total) return;
        setLoadingMore(true);
        try {
            const { data } = await api.get("/seller-entities",
                { params: dirParams(items.length) });
            const rows = Array.isArray(data?.items) ? data.items : [];
            setItems((prev) => [...prev,
                ...rows.filter((r) => !prev.some((x) => x.id === r.id))]);
            if (Number.isFinite(data?.total)) setTotal(data.total);
        } catch (e) { showFeedback(errText(e, t("تعذر تحميل البيانات"))); }
        finally { setLoadingMore(false); }
    };
    useEffect(() => { load(); }, [load]);

    const create = async () => {
        if (!user) { navigation.navigate("Login"); return; }
        if (busy || name.trim().length < 3) return;
        setBusy(true);
        try {
            const { data } = await api.post("/seller-entities",
                { kind, name: name.trim(), city: city.trim() || null,
                  description: description.trim(),
                  country_code: cc });
            navigation.navigate("Entity", { entityId: data.slug || data.id });
        } catch (e) { showFeedback(errText(e, t("تعذر تنفيذ الإجراء"))); }
        finally { setBusy(false); }
    };

    const respond = async (entity, action) => {
        if (respondBusy) return;
        setRespondBusy(entity.id);
        try {
            await api.post(
                `/seller-entities/${encodeURIComponent(entity.id)}/members/me/respond`,
                { action, country_code: cc });
            load();
        } catch (e) { showFeedback(errText(e, t("تعذر تنفيذ الإجراء"))); }
        finally { setRespondBusy(""); }
    };

    const card = (e) => (
        <TouchableOpacity key={e.id} testID={`entity-card-${e.id}`}
            accessibilityRole="button"
            onPress={() => navigation.navigate("Entity",
                { entityId: e.slug || e.id })}
            style={styles.entityCard}>
            <Text style={styles.entityKind}>
                {t(ENTITY_KIND_LABELS[e.kind] || e.kind)} · {t("مجاني")}
            </Text>
            <Text style={styles.entityName}>{e.name}</Text>
            {!!e.city && <Text style={styles.note}>{e.city}</Text>}
            <Text style={styles.note}>
                {fill(t("{members} عضو · {listings} إعلان"),
                    { members: e.member_count || 0, listings: e.listing_count || 0 })}
            </Text>
        </TouchableOpacity>
    );

    return (
        <ScrollView style={styles.screen} testID="entities-screen">
            <Text style={styles.h1}>{t("المعارض والوكالات — مجانًا")}</Text>
            <Text style={styles.note}>{t("صفحة كيان بأعضاء وإعلانات، بلا اشتراك وبلا أي رسوم.")}</Text>
            {mine.joined.filter((e) => e.my_status === "invited").map((e) => (
                <View key={e.id} testID={`entity-invite-${e.id}`} style={styles.entityCard}>
                    <Text style={styles.entityName}>
                        {fill(t("دعوة للانضمام إلى {name}"), { name: e.name })}
                    </Text>
                    <View style={styles.row}>
                        <TouchableOpacity style={styles.primaryBtn}
                            onPress={() => respond(e, "accept")}>
                            <Text style={styles.primaryText}>{t("قبول")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.chip}
                            onPress={() => respond(e, "decline")}>
                            <Text style={styles.chipText}>{t("رفض")}</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            ))}
            <Text style={styles.h2}>{t("أنشئ كيانك مجانًا")}</Text>
            <View style={styles.row}>
                {["showroom", "agency", "store"].map((k) => (
                    <TouchableOpacity key={k} testID={`entity-kind-${k}`}
                        onPress={() => setKind(k)}
                        style={[styles.chip, kind === k && styles.chipOn]}>
                        <Text style={kind === k ? styles.chipTextOn : styles.chipText}>
                            {t(ENTITY_KIND_LABELS[k])}
                        </Text>
                    </TouchableOpacity>
                ))}
            </View>
            <TextInput placeholderTextColor={palette.textMuted} value={name} onChangeText={setName} maxLength={100}
                placeholder={t("اسم المعرض أو الوكالة")}
                accessibilityLabel={t("اسم المعرض أو الوكالة")}
                style={styles.input} />
            <CityPickerMobile country={cc} value={city} testID="entity-create-city"
                onChange={(name) => setCity(name)} style={{ marginBottom: 8 }} />
            <TextInput placeholderTextColor={palette.textMuted} value={description}
                onChangeText={setDescription} maxLength={1000}
                placeholder={t("وصف قصير")}
                accessibilityLabel={t("وصف قصير")}
                style={styles.input} />
            <TouchableOpacity testID="entity-create" disabled={busy || (!!user && name.trim().length < 3)}
                accessibilityState={{ disabled: busy || (!!user && name.trim().length < 3) }}
                onPress={create} style={styles.primaryBtn}>
                <Text style={styles.primaryText}>{t("إنشاء الكيان")}</Text>
            </TouchableOpacity>
            {mine.owned.length > 0 && (
                <>
                    <Text style={styles.h2}>{t("كياناتي")}</Text>
                    {mine.owned.map(card)}
                </>
            )}
            {mine.joined.some((e) => e.my_status === "active") && (
                <>
                    <Text style={styles.h2}>{t("كيانات انضممت إليها")}</Text>
                    {mine.joined.filter((e) => e.my_status === "active")
                        .map(card)}
                </>
            )}
            {mine.joined.length < joinedTotal ? (
                <TouchableOpacity testID="entities-joined-more"
                    accessibilityRole="button"
                    accessibilityLabel={t("عرض المزيد")}
                    accessibilityState={{ disabled: joinedBusy, busy: joinedBusy }}
                    disabled={joinedBusy} onPress={loadMoreJoined}
                    style={styles.primaryBtn}>
                    <Text style={styles.primaryText}>
                        {joinedBusy ? t("جاري التحميل...")
                            : `${t("عرض المزيد")} (${mine.joined.length} / ${joinedTotal})`}
                    </Text>
                </TouchableOpacity>
            ) : null}
            <Text style={styles.h2}>{t("كل الكيانات في دولتك")}</Text>
            <View style={styles.row}>
                <TextInput placeholderTextColor={palette.textMuted}
                    value={query} onChangeText={setQuery} maxLength={80}
                    placeholder={t("ابحث باسم الكيان")}
                    accessibilityLabel={t("ابحث باسم الكيان")}
                    testID="entities-search-input"
                    style={[styles.input, { flex: 1 }]} />
                <TouchableOpacity testID="entities-search-submit"
                    accessibilityRole="button" accessibilityLabel={t("بحث")}
                    onPress={() => setAppliedQuery(query.trim().slice(0, 80))}
                    style={styles.primaryBtn}>
                    <Text style={styles.primaryText}>{t("بحث")}</Text>
                </TouchableOpacity>
            </View>
            <View style={styles.row}>
                {[["", "كل الأنواع"], ["showroom", null], ["agency", null], // i18n-data: label rendered via t(label)
                  ["store", null]].map(([k, label]) => (
                    <TouchableOpacity key={k || "all"}
                        testID={`entities-kind-${k || "all"}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected: kindFilter === k }}
                        onPress={() => setKindFilter(k)}
                        style={[styles.chip, kindFilter === k && styles.chipOn]}>
                        <Text style={kindFilter === k
                            ? styles.chipTextOn : styles.chipText}>
                            {label ? t(label) : t(ENTITY_KIND_LABELS[k])}
                        </Text>
                    </TouchableOpacity>
                ))}
            </View>
            <View style={styles.row}>
                {[["newest", "الأحدث"], ["oldest", "الأقدم"], // i18n-data: labels rendered via t(label)
                  ["name", "بالاسم"], ["listings", "الأكثر إعلانات"]] // i18n-data: labels rendered via t(label)
                    .map(([k, label]) => (
                    <TouchableOpacity key={k} testID={`entities-sort-${k}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected: sort === k }}
                        onPress={() => setSort(k)}
                        style={[styles.chip, sort === k && styles.chipOn]}>
                        <Text style={sort === k
                            ? styles.chipTextOn : styles.chipText}>
                            {t(label)}
                        </Text>
                    </TouchableOpacity>
                ))}
            </View>
            {loading
                ? <ActivityIndicator testID="entities-loading"
                    style={{ marginVertical: 24 }} />
                : loadError
                ? <View testID="entities-error">
                    <Text style={styles.note}>{t("تعذر تحميل البيانات")}</Text>
                    <TouchableOpacity testID="entities-retry"
                        accessibilityRole="button"
                        accessibilityLabel={t("إعادة المحاولة")}
                        onPress={load} style={styles.primaryBtn}>
                        <Text style={styles.primaryText}>
                            {t("إعادة المحاولة")}
                        </Text>
                    </TouchableOpacity>
                </View>
                : items.length === 0
                ? <Text style={styles.note} testID="entities-empty">
                    {(appliedQuery || kindFilter)
                        ? t("لا نتائج مطابقة")
                        : t("لا كيانات بعد في دولتك")}
                </Text>
                : items.map(card)}
            {!loading && !loadError && items.length < total && (
                <TouchableOpacity testID="entities-more"
                    accessibilityRole="button"
                    accessibilityLabel={t("عرض المزيد")}
                    accessibilityState={{ disabled: loadingMore,
                        busy: loadingMore }}
                    disabled={loadingMore} onPress={loadMore}
                    style={styles.primaryBtn}>
                    <Text style={styles.primaryText}>
                        {loadingMore ? t("جاري التحميل...")
                            : `${t("عرض المزيد")} (${items.length} / ${total})`}
                    </Text>
                </TouchableOpacity>
            )}
            <View style={{ height: 32 }} />
        </ScrollView>
    );
}

export function EntityScreen({ route, navigation }) {
    const { palette } = useThemeMode();
    const styles = makeStyles(palette);
    const { t } = useI18n();
    const { user } = useAuth();
    const country = useCountry();
    const cc = ccOf(country);
    const entityId = route?.params?.entityId;
    const [entity, setEntity] = useState(null);
    const [error, setError] = useState(false);
    const [inviteId, setInviteId] = useState("");
    const [editName, setEditName] = useState(null);
    const [editCity, setEditCity] = useState(null);
    const [editDescription, setEditDescription] = useState(null);
    const [audit, setAudit] = useState(null);
    const [auditTotal, setAuditTotal] = useState(0);
    const [extraListings, setExtraListings] = useState([]);
    const [listingsBusy, setListingsBusy] = useState(false);
    const [actBusy, setActBusy] = useState(false);
    const [myListings, setMyListings] = useState([]);
    const [attachQuery, setAttachQuery] = useState("");
    const [attachShown, setAttachShown] = useState(20);

    const load = useCallback(async () => {
        try {
            const { data } = await api.get(
                `/seller-entities/${encodeURIComponent(entityId)}`,
                { params: { country_code: cc } });
            setEntity(data); setError(false);
        } catch (_) { setError(true); }
    }, [entityId, cc]);
    useEffect(() => {
        setEntity(null); setError(false); setEditName(null);
        setEditCity(null); setEditDescription(null); setAudit(null);
        setExtraListings([]); setInviteId("");
        load();
    }, [load]);
    useEffect(() => {
        if (!user) { setMyListings([]); return; }
        api.get("/listings/me/mine",
            { params: { country_code: cc, limit: 100, offset: 0 } })
            .then(({ data }) => setMyListings(
                Array.isArray(data?.items) ? data.items
                    : Array.isArray(data) ? data : []))
            .catch(() => setMyListings([]));
    }, [user, cc]);

    if (error) return (
        <View style={styles.screen} testID="entity-not-found">
            <Text style={styles.note}>{t("الكيان غير موجود في دولتك")}</Text>
            <TouchableOpacity testID="entity-retry"
                accessibilityRole="button"
                accessibilityLabel={t("إعادة المحاولة")}
                onPress={() => { setError(false); load(); }}
                style={styles.primaryBtn}>
                <Text style={styles.primaryText}>{t("إعادة المحاولة")}</Text>
            </TouchableOpacity>
            <TouchableOpacity testID="entity-not-found-cta"
                accessibilityRole="button"
                accessibilityLabel={t("كل الكيانات في دولتك")}
                onPress={() => navigation.navigate("Entities")}
                style={styles.chip}>
                <Text style={styles.chipText}>
                    {t("كل الكيانات في دولتك")}
                </Text>
            </TouchableOpacity>
        </View>
    );
    if (!entity) return <View style={styles.screen}>
        <ActivityIndicator style={{ marginTop: 24 }} /></View>;

    const isMember = user && (entity.members || [])
        .some((m) => m.user_id === user.id);
    const myRole = user
        ? (entity.members || []).find((m) => m.user_id === user.id)?.role
        : null;
    const canEdit = myRole === "owner" || myRole === "manager";
    const loadAudit = async () => {
        if (audit) { setAudit(null); return; }
        try {
            const { data } = await api.get(
                `/seller-entities/${encodeURIComponent(entity.id)}/audit`,
                { params: { country_code: cc, limit: 50, offset: 0 } });
            const rows = Array.isArray(data?.items) ? data.items : [];
            setAudit(rows);
            setAuditTotal(Number.isFinite(data?.total) ? data.total : rows.length);
        } catch (e) { showFeedback(errText(e, t("تعذر تنفيذ الإجراء"))); }
    };
    const loadMoreAudit = async () => {
        if (!audit || audit.length >= auditTotal) return;
        try {
            const { data } = await api.get(
                `/seller-entities/${encodeURIComponent(entity.id)}/audit`,
                { params: { country_code: cc, limit: 50,
                    offset: audit.length } });
            const rows = Array.isArray(data?.items) ? data.items : [];
            setAudit((prev) => [...prev,
                ...rows.filter((r) => !prev.some((x) => x.id === r.id))]);
            if (Number.isFinite(data?.total)) setAuditTotal(data.total);
        } catch (e) { showFeedback(errText(e, t("تعذر تنفيذ الإجراء"))); }
    };
    const allListings = [...(entity.listings || []),
        ...extraListings.filter((l) => !(entity.listings || [])
            .some((x) => x.id === l.id))];
    const listingsTotal = Number.isFinite(entity.listings_total)
        ? entity.listings_total : (entity.listing_count || allListings.length);
    const loadMoreListings = async () => {
        if (listingsBusy || allListings.length >= listingsTotal) return;
        setListingsBusy(true);
        try {
            const { data } = await api.get(
                `/seller-entities/${encodeURIComponent(entity.id)}`,
                { params: { country_code: cc, listings_limit: 20,
                    listings_offset: allListings.length } });
            const rows = Array.isArray(data?.listings) ? data.listings : [];
            setExtraListings((prev) => [...prev,
                ...rows.filter((r) => !allListings.some((x) => x.id === r.id))]);
        } catch (e) { showFeedback(errText(e, t("تعذر تنفيذ الإجراء"))); }
        finally { setListingsBusy(false); }
    };
    const act = async (fn) => {
        if (actBusy) return;
        setActBusy(true);
        try { await fn(); setExtraListings([]); load(); }
        catch (e) { showFeedback(errText(e, t("تعذر تنفيذ الإجراء"))); }
        finally { setActBusy(false); }
    };

    return (
        <ScrollView style={styles.screen} testID="entity-screen">
            <Text style={styles.entityKind}>
                {t(ENTITY_KIND_LABELS[entity.kind] || entity.kind)} · {t("مجاني بلا اشتراك")}
            </Text>
            <Text style={styles.h1}>{entity.name}</Text>
            {entity.city ? <Text style={styles.note}>{entity.city}</Text> : null}
            {entity.description ? <Text style={styles.note}>{entity.description}</Text> : null}
            {canEdit ? (
                <View testID="entity-edit" style={styles.entityCard}>
                    <Text style={styles.h2}>{t("تعديل الكيان")}</Text>
                    <TextInput value={editName ?? entity.name}
                        onChangeText={setEditName} maxLength={100}
                        accessibilityLabel={t("اسم المعرض أو الوكالة")}
                        style={styles.input} />
                    <CityPickerMobile country={cc}
                        value={editCity ?? entity.city ?? ""}
                        testID="entity-edit-city"
                        onChange={(name) => setEditCity(name)}
                        style={{ marginBottom: 8 }} />
                    <TextInput value={editDescription ?? entity.description ?? ""}
                        onChangeText={setEditDescription} maxLength={1000}
                        placeholder={t("وصف قصير")}
                        accessibilityLabel={t("وصف قصير")}
                        style={styles.input} />
                    <View style={styles.row}>
                        <TouchableOpacity testID="entity-save"
                            style={styles.primaryBtn} accessibilityRole="button"
                            onPress={() => act(() => api.patch(
                                `/seller-entities/${encodeURIComponent(entity.id)}`,
                                { name: (editName ?? entity.name).trim(),
                                  city: editCity ?? entity.city ?? "",
                                  description: editDescription
                                      ?? entity.description ?? "",
                                  country_code: cc }))}>
                            <Text style={styles.primaryText}>{t("حفظ")}</Text>
                        </TouchableOpacity>
                        {myRole === "owner" ? (
                            <TouchableOpacity testID="entity-status"
                                style={styles.chip} accessibilityRole="button"
                                onPress={() => act(() => api.patch(
                                    `/seller-entities/${encodeURIComponent(entity.id)}`,
                                    { status: entity.status === "paused" ? "active" : "paused",
                                      country_code: cc }))}>
                                <Text style={styles.chipText}>
                                    {entity.status === "paused" ? t("استئناف الكيان") : t("إيقاف الكيان مؤقتًا")}
                                </Text>
                            </TouchableOpacity>
                        ) : null}
                        <TouchableOpacity testID="entity-audit"
                            style={styles.chip} accessibilityRole="button"
                            onPress={loadAudit}>
                            <Text style={styles.chipText}>{t("عرض سجل التدقيق")}</Text>
                        </TouchableOpacity>
                    </View>
                    {audit ? (
                        <View testID="entity-audit-list">
                            <Text style={styles.h2}>{t("سجل التدقيق")}</Text>
                            {audit.map((a) => (
                                <Text key={a.id} style={styles.note}>
                                    {a.action} · {a.created_at ? new Date(a.created_at).toLocaleString() : ""}
                                </Text>
                            ))}
                            {audit.length < auditTotal ? (
                                <TouchableOpacity testID="entity-audit-more"
                                    accessibilityRole="button"
                                    accessibilityLabel={t("عرض المزيد")}
                                    onPress={loadMoreAudit} style={styles.chip}>
                                    <Text style={styles.chipText}>
                                        {t("عرض المزيد")}
                                        {` (${audit.length} / ${auditTotal})`}
                                    </Text>
                                </TouchableOpacity>
                            ) : null}
                        </View>
                    ) : null}
                </View>
            ) : null}
            <Text style={styles.h2}>
                {fill(t("الأعضاء ({n})"), { n: entity.member_count || 0 })}
            </Text>
            {(entity.members || []).map((m) => (
                <View key={m.user_id} style={styles.row}>
                    <TouchableOpacity
                        testID={`entity-member-${m.user_id}`}
                        accessibilityRole="button"
                        accessibilityLabel={m.name || t("عضو")}
                        onPress={() => navigation.navigate("SellerProfile",
                            { sellerId: m.user_id })}>
                        <Text style={styles.note}>
                            {m.name || t("عضو")} · {m.role === "owner"
                                ? t("المالك")
                                : m.role === "manager" ? t("مشرف") : t("عضو")}
                        </Text>
                    </TouchableOpacity>
                    {myRole === "owner" && m.role !== "owner" ? (
                        <TouchableOpacity
                            testID={`entity-remove-${m.user_id}`}
                            accessibilityRole="button"
                            accessibilityLabel={t("إزالة")}
                            disabled={actBusy}
                            onPress={() => act(() => api.delete(
                                `/seller-entities/${encodeURIComponent(entity.id)}/members/${encodeURIComponent(m.user_id)}`,
                                { params: { country_code: cc } }))}
                            style={styles.chip}>
                            <Text style={styles.chipText}>{t("إزالة")}</Text>
                        </TouchableOpacity>
                    ) : null}
                </View>
            ))}
            {isMember ? (
                <View style={styles.row}>
                    <TextInput placeholderTextColor={palette.textMuted} value={inviteId} onChangeText={setInviteId}
                        placeholder={t("معرّف المستخدم لدعوته")}
                        accessibilityLabel={t("معرّف المستخدم لدعوته")}
                        style={[styles.input, { flex: 1 }]} />
                    <TouchableOpacity testID="entity-invite" style={styles.primaryBtn}
                        accessibilityRole="button"
                        accessibilityState={{ disabled: actBusy || !inviteId.trim() }}
                        disabled={actBusy || !inviteId.trim()}
                        onPress={() => act(() => api.post(
                            `/seller-entities/${encodeURIComponent(entity.id)}/members`,
                            { user_id: inviteId.trim(), role: "member",
                              country_code: cc }))}>
                        <Text style={styles.primaryText}>{t("دعوة عضو")}</Text>
                    </TouchableOpacity>
                </View>
            ) : null}
            {isMember && myListings.length > 0 ? (
                <>
                    <Text style={styles.h2}>{t("اربط إعلانك بهذا الكيان")}</Text>
                    <TextInput placeholderTextColor={palette.textMuted}
                        value={attachQuery}
                        onChangeText={(v) => { setAttachQuery(v);
                            setAttachShown(20); }}
                        placeholder={t("بحث")} accessibilityLabel={t("بحث")}
                        testID="entity-attach-search" style={styles.input} />
                    {myListings
                        .filter((l) => !allListings.some((x) => x.id === l.id))
                        .filter((l) => !attachQuery.trim() ||
                            String(l.title || "").includes(attachQuery.trim()))
                        .slice(0, attachShown).map((l) => (
                        <TouchableOpacity key={l.id}
                            testID={`entity-attach-${l.id}`}
                            accessibilityRole="button"
                            accessibilityLabel={l.title || t("إعلان")}
                            disabled={actBusy}
                            onPress={() => act(() => api.post(
                                `/seller-entities/${encodeURIComponent(entity.id)}/listings/${encodeURIComponent(l.id)}`,
                                null, { params: { country_code: cc } }))}
                            style={styles.chip}>
                            <Text style={styles.chipText}>{l.title}</Text>
                        </TouchableOpacity>
                    ))}
                    {myListings
                        .filter((l) => !allListings.some((x) => x.id === l.id))
                        .filter((l) => !attachQuery.trim() ||
                            String(l.title || "").includes(attachQuery.trim()))
                        .length > attachShown ? (
                        <TouchableOpacity testID="entity-attach-more"
                            accessibilityRole="button"
                            accessibilityLabel={t("عرض المزيد")}
                            onPress={() => setAttachShown((n) => n + 20)}
                            style={styles.chip}>
                            <Text style={styles.chipText}>
                                {t("عرض المزيد")}
                            </Text>
                        </TouchableOpacity>
                    ) : null}
                </>
            ) : null}
            <Text style={styles.h2}>
                {fill(t("إعلانات الكيان ({n})"), { n: entity.listing_count || 0 })}
            </Text>
            {allListings.length === 0
                ? <Text style={styles.note}>{t("لا إعلانات مرتبطة بعد")}</Text>
                : allListings.map((l) => (
                    <View key={l.id}>
                        <ListingCard listing={l} />
                        {(canEdit || (user && l.user_id === user.id)) ? (
                            <TouchableOpacity testID={`entity-detach-${l.id}`}
                                style={styles.chip} accessibilityRole="button"
                                onPress={() => act(() => api.delete(
                                    `/seller-entities/${encodeURIComponent(entity.id)}/listings/${encodeURIComponent(l.id)}`,
                                    { params: { country_code: cc } }))}>
                                <Text style={styles.chipText}>{t("فصل الإعلان عن الكيان")}</Text>
                            </TouchableOpacity>
                        ) : null}
                    </View>
                ))}
            {allListings.length < listingsTotal ? (
                <TouchableOpacity testID="entity-listings-more"
                    accessibilityRole="button"
                    accessibilityLabel={t("عرض المزيد")}
                    accessibilityState={{ disabled: listingsBusy,
                        busy: listingsBusy }}
                    disabled={listingsBusy} onPress={loadMoreListings}
                    style={styles.primaryBtn}>
                    <Text style={styles.primaryText}>
                        {listingsBusy ? t("جاري التحميل...")
                            : `${t("عرض المزيد")} (${allListings.length} / ${listingsTotal})`}
                    </Text>
                </TouchableOpacity>
            ) : null}
            <View style={{ height: 32 }} />
        </ScrollView>
    );
}

/** Category meetup checklist + suggested public place types.
 * Suggested types only — no verified places, no protection claim. */
export function MeetupChecklistMobile({ listing }) {
    const { palette } = useThemeMode();
    const styles = makeStyles(palette);
    const { t, lang } = useI18n();
    const { user } = useAuth();
    const [data, setData] = useState(null);
    const [checked, setChecked] = useState({});
    const listingId = listing?.id;
    const cc = listing?.country_code;
    useEffect(() => {
        if (!user || !listingId) return undefined;
        let active = true;
        api.get(`/listings/${encodeURIComponent(listingId)}/meetup-checklist`,
            { params: cc ? { country_code: cc } : {} })
            .then(({ data: d }) => { if (active) setData(d); })
            .catch(() => { if (active) setData(null); });
        return () => { active = false; };
    }, [user, listingId, cc]);
    if (!user || !data) return null;
    const disclaimer = lang === "ar"
        ? data.meeting_points?.disclaimer_ar
        : data.meeting_points?.disclaimer_en;
    return (
        <View testID="meetup-checklist" style={styles.entityCard}>
            <Text style={styles.h2}>{t("قائمة فحص عند اللقاء والمعاينة")}</Text>
            {(data.checklist?.items || []).map((item) => (
                <View key={item.key} style={styles.checkRow}>
                    <ToggleSwitch checked={Boolean(checked[item.key])}
                        label={lang === "ar" ? item.label_ar : item.label_en}
                        onChange={(v) => setChecked(
                            { ...checked, [item.key]: v })} />
                    <Text style={[styles.note, { flex: 1 }]}>
                        {lang === "ar" ? item.label_ar : item.label_en}
                    </Text>
                </View>
            ))}
            <Text style={styles.h2}>{t("أنواع أماكن لقاء عامة مقترحة")}</Text>
            {(data.meeting_points?.points || []).map((p) => (
                <Text key={p.code} style={styles.note}>
                    {lang === "ar" ? p.label_ar : p.label_en}
                    {" — "}{lang === "ar" ? p.tip_ar : p.tip_en}
                </Text>
            ))}
            {disclaimer ? (
                <Text testID="meeting-disclaimer"
                    style={[styles.note, { color: palette.warning, fontWeight: "700" }]}>
                    {disclaimer}
                </Text>
            ) : null}
        </View>
    );
}

const makeStyles = (palette) => StyleSheet.create({
    screen: { flex: 1, backgroundColor: palette.bg, padding: 16 },
    h1: { fontSize: 26, fontWeight: "900", color: palette.text, marginBottom: 4 },
    h2: { fontSize: 16, fontWeight: "900", color: palette.text, marginTop: 18, marginBottom: 6 },
    note: { fontSize: 14, color: palette.textMuted, lineHeight: 20, marginBottom: 6 },
    row: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginVertical: 8, alignItems: "center" },
    chip: {
        minHeight: 48, paddingHorizontal: 14, borderRadius: 999,
        borderWidth: 1, borderColor: palette.border,
        backgroundColor: palette.surface, justifyContent: "center",
    },
    chipOn: { backgroundColor: palette.primary, borderColor: palette.primary },
    chipText: { color: palette.text, fontWeight: "700", fontSize: 14 },
    chipTextOn: { color: palette.onPrimary, fontWeight: "700", fontSize: 14 },
    input: {
        minHeight: 48, borderWidth: 1, borderColor: palette.border,
        borderRadius: radius.md || 12, paddingHorizontal: 12,
        backgroundColor: palette.surface, color: palette.text, marginBottom: 8, fontSize: 16,
    },
    primaryBtn: {
        minHeight: 48, paddingHorizontal: 18, borderRadius: 999,
        backgroundColor: palette.primary, justifyContent: "center",
        alignItems: "center", alignSelf: "flex-start",
    },
    primaryText: { color: palette.onPrimary, fontWeight: "700", fontSize: 14 },
    claimBtn: {
        minHeight: 48, borderRadius: 16, backgroundColor: palette.success,
        justifyContent: "center", alignItems: "center", margin: 4,
    },
    claimText: { color: palette.onSuccess, fontWeight: "700", fontSize: 14 },
    entityCard: {
        backgroundColor: palette.surface, borderWidth: 1,
        borderColor: palette.border, borderRadius: 20, padding: 14,
        marginBottom: 10,
    },
    entityKind: { fontSize: 12, fontWeight: "700", color: palette.textMuted },
    entityName: { fontSize: 16, fontWeight: "900", color: palette.text, marginVertical: 2 },
    checkRow: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 48 },
});
