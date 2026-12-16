// Reaudit 2026-12-12 gaps hub (mobile mirror of web ReauditGapsPage):
// illustrative finance calculator, price trends, seller analytics,
// auto-reply, bundle preset, bulk CSV import (paste), shared
// collections, trade-ins, showcase/scheduled renew, multi-location
// search, share-pack and entity lookup — full mirror of the web hub
// (Axis D parity; same endpoints, same labels).
import { useCallback, useEffect, useState } from "react";
import {
    View, Text, ScrollView, TouchableOpacity, TextInput, StyleSheet,
} from "react-native";
import api, { formatApiError } from "../api";
import { colors, shadow } from "../theme";
import { useCountry } from "../CountryContext";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import MyListingPickerMobile from "../components/MyListingPickerMobile";

export function ReauditGapsScreen() {
    const { t } = useI18n();
    const { country } = useCountry();
    const { user } = useAuth();
    const [error, setError] = useState("");
    const [calc, setCalc] = useState({ price: "", down_payment: "", months: "12", annual_rate_pct: "" });
    const [calcOut, setCalcOut] = useState(null);
    const [trend, setTrend] = useState(null);
    const [analytics, setAnalytics] = useState(null);
    const [collections, setCollections] = useState([]);
    const [tradeIns, setTradeIns] = useState([]);
    const [notice, setNotice] = useState("");
    const [csv, setCsv] = useState("");
    const [preview, setPreview] = useState(null);
    const [autoReply, setAutoReply] = useState({ enabled: false, template: "" });
    const [tiers, setTiers] = useState({ 2: "", 3: "", 5: "" });
    const [collectionTitle, setCollectionTitle] = useState("");
    const [places, setPlaces] = useState("");
    const [placeResults, setPlaceResults] = useState([]);
    const [listingId, setListingId] = useState("");
    const [sharePack, setSharePack] = useState(null);
    const [entityName, setEntityName] = useState("");
    const [entity, setEntity] = useState(null);

    const load = useCallback(async () => {
        const [tr2, a, col, ti, ar] = await Promise.all([
            api.get("/market/price-trend", { params: { country_code: country, months: 12 } }).catch(() => null),
            user ? api.get("/seller/analytics", { params: { days: 30 } }).catch(() => null) : null,
            user ? api.get("/collections/mine").catch(() => null) : null,
            user ? api.get("/seller/trade-ins").catch(() => null) : null,
            user ? api.get("/seller/auto-reply").catch(() => null) : null,
        ]);
        if (tr2) setTrend(tr2.data);
        if (a) setAnalytics(a.data);
        if (col) setCollections(col.data.items || []);
        if (ti) setTradeIns(ti.data.items || []);
        if (ar) setAutoReply({ enabled: !!ar.data.enabled, template: ar.data.template || "" });
    }, [country, user]);
    useEffect(() => { load(); }, [load]);

    const runCalc = async () => {
        setError("");
        try {
            const r = await api.post("/tools/finance-calculator", {
                price: Number(calc.price),
                down_payment: Number(calc.down_payment || 0),
                months: Number(calc.months),
                annual_rate_pct: Number(calc.annual_rate_pct || 0),
                fees: 0,
            });
            setCalcOut(r.data);
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail) || t("تعذر تنفيذ الإجراء"));
        }
    };

    const fail = (e) => setError(formatApiError(e.response?.data?.detail) || t("تعذر تنفيذ الإجراء"));
    const bulkPreview = async () => {
        setError(""); setNotice("");
        try { const r = await api.post("/seller/bulk-import/preview", { csv_text: csv, country_code: country }); setPreview(r.data); }
        catch (e) { fail(e); }
    };
    const bulkCommit = async () => {
        setError("");
        try {
            const r = await api.post("/seller/bulk-import/commit", { csv_text: csv, country_code: country });
            setNotice(`${t("تم الاستيراد")}: ${r.data.created} / ${r.data.updated} / ${r.data.deleted}`);
            setPreview(null);
        } catch (e) { fail(e); }
    };
    const saveAutoReply = async () => {
        setError("");
        try { await api.put("/seller/auto-reply", autoReply); setNotice(t("تم حفظ الرد الآلي")); }
        catch (e) { fail(e); }
    };
    const previewReply = async () => {
        setError("");
        try { const r = await api.post("/seller/auto-reply/preview", autoReply); setNotice(r.data.preview || ""); }
        catch (e) { fail(e); }
    };
    const saveTiers = async () => {
        setError("");
        const body = {};
        Object.entries(tiers).forEach(([k, v]) => { if (v !== "") body[k] = Number(v); });
        try { await api.put("/seller/bundle-preset", { tiers: body, country_code: country }); setNotice(t("تم حفظ خصم الحزمة")); }
        catch (e) { fail(e); }
    };
    const createCollection = async () => {
        setError("");
        try {
            await api.post("/collections", { title: collectionTitle, listing_ids: [], country_code: country });
            setCollectionTitle(""); load();
        } catch (e) { fail(e); }
    };
    const joinCollection = async (id) => {
        setError("");
        try {
            await api.post(`/collections/${id}/join`, {});
            await api.post(`/collections/${id}/items`, { listing_id: listingId });
            load();
        } catch (e) { fail(e); }
    };
    const searchPlaces = async () => {
        setError("");
        try {
            const r = await api.get("/search/multi-location", { params: { locations: places, country_code: country } });
            setPlaceResults(r.data.items || []);
        } catch (e) { fail(e); }
    };
    const loadSharePack = async () => {
        setError("");
        try {
            const r = await api.get(`/listings/${listingId}/share-pack`, { params: { country_code: country } });
            setSharePack(r.data);
        } catch (e) { fail(e); }
    };
    const tradeIn = async () => {
        setError("");
        try {
            await api.post(`/listings/${listingId}/trade-in`, { trade_in_value: 0, trade_in_title: t("طلبات الاستبدال"), country_code: country });
            setNotice(t("طلبات الاستبدال"));
        } catch (e) { fail(e); }
    };
    const showcase = async () => {
        setError("");
        try {
            await api.post("/seller/showcase", { listing_ids: [listingId], idempotency_key: `showcase-${listingId}-${Date.now()}` });
            setNotice(t("أدوات البائع والبحث"));
        } catch (e) { fail(e); }
    };
    const scheduleRenew = async () => {
        setError("");
        try {
            await api.post("/seller/scheduled-renew", { listing_id: listingId, run_at: new Date(Date.now() + 86400000).toISOString() });
            setNotice(t("أدوات البائع والبحث"));
        } catch (e) { fail(e); }
    };
    const loadEntity = async () => {
        setError("");
        try {
            const slug = entityName.trim().replace(/\s+/g, "-");
            const kind = "compound";
            const r = await api.get(`/entities/${kind}/${slug}`, { params: { country_code: country } });
            setEntity(r.data);
            const preset = user ? await api.get(`/sellers/${user.id}/bundle-preset`, { params: { country_code: country } }).catch(() => null) : null;
            if (preset?.data?.tiers) setTiers({ 2: preset.data.tiers["2"] || "", 3: preset.data.tiers["3"] || "", 5: preset.data.tiers["5"] || "" });
        } catch (e) { fail(e); }
    };

    return (
        <ScrollView style={s.wrap} contentContainerStyle={s.content}>
            {!!error && <Text style={s.error}>{error}</Text>}
            {!!notice && <Text style={s.notice}>{notice}</Text>}
            {user ? (
                <View style={[s.section, shadow.card]} testID="bulk-import">
                    <Text style={s.title}>{t("استيراد إعلانات جماعي للمعارض")}</Text>
                    <Text style={s.muted}>{t("الصق CSV بعناوين: external_id,title,description,price,category,city — المعاينة قبل النشر، وكل صف يمر ببوابات الإشراف")}</Text>
                    <TextInput accessibilityLabel={t("استيراد إعلانات جماعي للمعارض")} style={s.input} multiline value={csv} onChangeText={setCsv} />
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("معاينة")} style={s.btn} onPress={bulkPreview}><Text style={s.btnText}>{t("معاينة")}</Text></TouchableOpacity>
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تنفيذ الاستيراد")} style={[s.btn, !preview && s.disabled]} disabled={!preview} onPress={bulkCommit}><Text style={s.btnText}>{t("تنفيذ الاستيراد")}</Text></TouchableOpacity>
                    {preview ? <Text style={s.body}>{t("صفوف صالحة")}: {preview.valid} / {preview.total}{preview.invalid ? ` — ${t("غير صالحة")}: ${preview.invalid}` : ""}</Text> : null}
                </View>
            ) : null}
            <View style={[s.section, shadow.card]} testID="finance-calc">
                <Text style={s.title}>{t("حاسبة تمويل توضيحية")}</Text>
                <TextInput accessibilityLabel={t("السعر")} style={s.input} keyboardType="numeric"
                    placeholder={t("السعر")} value={calc.price}
                    onChangeText={(v) => setCalc({ ...calc, price: v })} />
                <TextInput accessibilityLabel={t("الدفعة الأولى")} style={s.input} keyboardType="numeric"
                    placeholder={t("الدفعة الأولى")} value={calc.down_payment}
                    onChangeText={(v) => setCalc({ ...calc, down_payment: v })} />
                <TextInput accessibilityLabel={t("عدد الأشهر")} style={s.input} keyboardType="numeric"
                    placeholder={t("عدد الأشهر")} value={calc.months}
                    onChangeText={(v) => setCalc({ ...calc, months: v })} />
                <TextInput accessibilityLabel={t("النسبة السنوية")} style={s.input} keyboardType="numeric"
                    placeholder={t("النسبة السنوية")} value={calc.annual_rate_pct}
                    onChangeText={(v) => setCalc({ ...calc, annual_rate_pct: v })} />
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("احسب")} style={s.btn} onPress={runCalc}>
                    <Text style={s.btnText}>{t("احسب")}</Text>
                </TouchableOpacity>
                {calcOut ? (
                    <View>
                        <Text style={s.body}>{t("القسط الشهري التوضيحي")}: {calcOut.monthly_payment}</Text>
                        <Text style={s.body}>{t("إجمالي التكلفة التوضيحية")}: {calcOut.total_cost}</Text>
                        <Text style={s.muted}>{calcOut.label}</Text>
                    </View>
                ) : null}
            </View>

            <View style={[s.section, shadow.card]} testID="price-trend">
                <Text style={s.title}>{t("اتجاهات الأسعار")}</Text>
                {(trend?.series || []).map((p) => (
                    <Text key={p.month} style={s.body}>
                        {p.month}: {p.gated ? t("بيانات غير كافية بعد") : p.median_price} ({p.sample_size})
                    </Text>
                ))}
                {trend ? <Text style={s.muted}>{trend.label}</Text> : null}
            </View>

            {analytics ? (
                <View style={[s.section, shadow.card]} testID="seller-analytics">
                    <Text style={s.title}>{t("تحليلات البائع")}</Text>
                    <Text style={s.body}>
                        {t("انطباعات")}: {analytics.totals.impressions} — {t("مشاهدات")}: {analytics.totals.views}
                    </Text>
                    <Text style={s.muted}>{analytics.note}</Text>
                </View>
            ) : null}

            <View style={[s.section, shadow.card]} testID="collections">
                <Text style={s.title}>{t("مجموعات مشتركة")}</Text>
                {collections.map((c) => (
                    <Text key={c.id} style={s.body}>{c.title} ({(c.listings || []).length})</Text>
                ))}
            </View>

            {tradeIns.length ? (
                <View style={[s.section, shadow.card]} testID="trade-ins">
                    <Text style={s.title}>{t("طلبات الاستبدال")}</Text>
                    {tradeIns.map((x) => (
                        <Text key={x.id} style={s.body}>{x.trade_in_title}: {x.estimated_difference}</Text>
                    ))}
                </View>
            ) : null}

            {user ? (
                <View style={[s.section, shadow.card]} testID="auto-reply">
                    <Text style={s.title}>{t("رد آلي بموافقتك")}</Text>
                    <TouchableOpacity accessibilityRole="switch" accessibilityState={{ checked: autoReply.enabled }}
                        accessibilityLabel={t("تفعيل الرد الآلي على سؤال التوفر")}
                        onPress={() => setAutoReply({ ...autoReply, enabled: !autoReply.enabled })}>
                        <Text style={s.body}>{autoReply.enabled ? "✓ " : ""}{t("تفعيل الرد الآلي على سؤال التوفر")}</Text>
                    </TouchableOpacity>
                    <TextInput accessibilityLabel={t("رد آلي بموافقتك")} style={s.input} multiline value={autoReply.template}
                        placeholder={t("نعم، {title} ما زال متاحًا بسعر {price} في {city}")}
                        onChangeText={(v) => setAutoReply({ ...autoReply, template: v })} />
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("حفظ")} style={s.btn} onPress={saveAutoReply}><Text style={s.btnText}>{t("حفظ")}</Text></TouchableOpacity>
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("معاينة")} style={s.btn} onPress={previewReply}><Text style={s.btnText}>{t("معاينة")}</Text></TouchableOpacity>
                </View>
            ) : null}

            {user ? (
                <View style={[s.section, shadow.card]} testID="bundle-preset">
                    <Text style={s.title}>{t("خصم حزمة معد مسبقًا")}</Text>
                    {[2, 3, 5].map((n) => (
                        <TextInput key={n} accessibilityLabel={`${n}+`} style={s.input} keyboardType="numeric"
                            placeholder={`${n}+ %`} value={String(tiers[n])}
                            onChangeText={(v) => setTiers({ ...tiers, [n]: v })} />
                    ))}
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("حفظ")} style={s.btn} onPress={saveTiers}><Text style={s.btnText}>{t("حفظ")}</Text></TouchableOpacity>
                </View>
            ) : null}

            {user ? (
                <View style={[s.section, shadow.card]} testID="collections-create">
                    <Text style={s.title}>{t("مجموعات مشتركة")}</Text>
                    <TextInput accessibilityLabel={t("مجموعات مشتركة")} style={s.input} value={collectionTitle}
                        placeholder={t("اسم المجموعة")} onChangeText={setCollectionTitle} />
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إنشاء")} style={s.btn} onPress={createCollection}><Text style={s.btnText}>{t("إنشاء")}</Text></TouchableOpacity>
                </View>
            ) : null}

            <View style={[s.section, shadow.card]} testID="multi-location">
                <Text style={s.title}>{t("أدوات البائع والبحث")}</Text>
                <TextInput accessibilityLabel={t("أدوات البائع والبحث")} style={s.input} value={places}
                    placeholder={t("ابحث عن مدينة...")} onChangeText={setPlaces} />
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("معاينة")} style={s.btn} onPress={searchPlaces}><Text style={s.btnText}>{t("معاينة")}</Text></TouchableOpacity>
                {placeResults.map((i) => <Text key={i.id} style={s.body}>{i.title}</Text>)}
                <MyListingPickerMobile value={listingId} onChange={setListingId} countryCode={country} />
                <TouchableOpacity accessibilityRole="button" accessibilityLabel="QR" style={s.btn} onPress={loadSharePack}><Text style={s.btnText}>QR</Text></TouchableOpacity>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("طلبات الاستبدال")} style={s.btn} onPress={tradeIn}><Text style={s.btnText}>{t("طلبات الاستبدال")}</Text></TouchableOpacity>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel="Showcase" style={s.btn} onPress={showcase}><Text style={s.btnText}>Showcase</Text></TouchableOpacity>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("معاينة")} style={s.btn} onPress={scheduleRenew}><Text style={s.btnText}>{t("معاينة")}</Text></TouchableOpacity>
                {sharePack ? <Text style={s.body}>{sharePack.qr_payload}</Text> : null}
                <TextInput accessibilityLabel={t("مجموعات مشتركة")} style={s.input} value={entityName} onChangeText={setEntityName} />
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("معاينة")} style={s.btn} onPress={loadEntity}><Text style={s.btnText}>{t("معاينة")}</Text></TouchableOpacity>
                {entity ? <Text style={s.body}>{entity.name}: {entity.capsule.listing_count}</Text> : null}
                {collections.map((c) => (
                    <TouchableOpacity key={c.id} accessibilityRole="button" accessibilityLabel={c.title} style={s.btn} onPress={() => joinCollection(c.id)}>
                        <Text style={s.btnText}>{c.title}</Text>
                    </TouchableOpacity>
                ))}
            </View>
        </ScrollView>
    );
}

const s = StyleSheet.create({
    wrap: { flex: 1, backgroundColor: colors.bg },
    content: { padding: 16, gap: 12, paddingBottom: 40 },
    section: { backgroundColor: colors.surface, borderRadius: 20, padding: 16, gap: 8 },
    title: { fontSize: 16, fontWeight: "800", color: colors.text },
    body: { fontSize: 14, color: colors.text },
    muted: { fontSize: 12, color: colors.textMuted },
    error: { fontSize: 14, color: "#DC2626" },
    notice: { fontSize: 14, color: "#15803D" },
    disabled: { opacity: 0.5 },
    input: {
        borderWidth: 1, borderColor: colors.border, borderRadius: 12,
        paddingHorizontal: 12, paddingVertical: 10, color: colors.text,
    },
    btn: { backgroundColor: colors.primary, borderRadius: 12, paddingVertical: 12, alignItems: "center" },
    btnText: { color: "#fff", fontWeight: "800" },
});
