// S32c buying agent (U-084/U-085) mobile twin of web BuyingAgentPage:
// explicit AI disclosure, free text -> editable filters -> real
// search -> rule comparison -> seller-message DRAFT (never sent).
// Deterministic Arabic rules server-side; no LLM key needed.
import { useRef, useState } from "react";
import {
    ActivityIndicator, ScrollView, StyleSheet, Text, TextInput,
    TouchableOpacity, View,
} from "react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { useThemeMode } from "../ThemeContext";
import { toLatinDigits } from "../latinDigits";

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const clean = (v, max = 300) => (typeof v === "string"
    ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, "").slice(0, max)
    : "");
const listOf = (v, max) => (Array.isArray(v) ? v.slice(0, max).filter(isRecord) : []);
const numOrNull = (v) => {
    // Arabic-Indic digits typed on an Arabic keyboard must not
    // silently drop the filter (Number() of Arabic-Indic digits is NaN).
    const n = Number(toLatinDigits(String(v ?? "")).replace(/,/g, ""));
    return v !== "" && v !== null && v !== undefined && Number.isFinite(n) && n >= 0
        ? Math.round(n) : null;
};

export default function BuyingAgentScreen({ navigation }) {
    const { t, lang } = useI18n();
    const { country } = useCountry();
    const { palette } = useThemeMode();
    const s = makeStyles(palette);
    const [text, setText] = useState("");
    const [parsed, setParsed] = useState(null);
    const [filters, setFilters] = useState(null);
    const [results, setResults] = useState([]);
    const [searched, setSearched] = useState(false);
    const [selected, setSelected] = useState([]);
    const [comparison, setComparison] = useState([]);
    const [sectorPanel, setSectorPanel] = useState(null);
    const [draft, setDraft] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const busyRef = useRef(false);

    const disclosure = isRecord(parsed?.disclosure) ? parsed.disclosure : null;
    const disclosureText = disclosure
        ? clean(lang === "ar" ? disclosure.disclosure_ar : disclosure.disclosure_en, 600)
        : t("وكيل شراء آلي بقواعد عربية حتمية دون مفتاح ذكاء اصطناعي: ليس بائعًا ولا يرسل رسائل نيابة عنك.");
    const setF = (key, value) => setFilters((f) => ({ ...(f || {}), [key]: value }));

    const run = async (fn) => {
        if (busyRef.current) return;
        busyRef.current = true; setBusy(true); setError("");
        try { await fn(); } catch (_) {
            setError(t("تعذر تحميل النتائج. تحقق من الاتصال وحاول مرة أخرى."));
        } finally { busyRef.current = false; setBusy(false); }
    };

    const parse = () => run(async () => {
        if (!text.trim()) return;
        const { data } = await api.post("/ai/buying-agent/parse",
            { text: text.trim(), country_code: country || undefined });
        if (!isRecord(data) || !isRecord(data.filters)) throw new Error("bad");
        setParsed(data); setFilters({ ...data.filters });
        setResults([]); setSearched(false); setSelected([]); setComparison([]); setDraft("");
        const sector = clean(data.sector, 32);
        if (["cars", "jobs", "realestate"].includes(sector)) {
            const panel = await api.get(`/ai/buying-agent/sectors/${sector}`,
                { params: { country_code: country || undefined } })
                .then((r) => r.data).catch(() => null);
            setSectorPanel(isRecord(panel) ? panel : null);
        } else setSectorPanel(null);
    });

    const search = () => run(async () => {
        if (!filters) return;
        const edited = {
            ...filters,
            min_price: numOrNull(filters.min_price),
            max_price: numOrNull(filters.max_price),
            year_min: numOrNull(filters.year_min),
            kilometers_max: numOrNull(filters.kilometers_max),
            rooms_min: numOrNull(filters.rooms_min),
        };
        const { data } = await api.post("/ai/buying-agent/parse",
            { text: text.trim() || "filters", filters: edited, country_code: country || undefined });
        const params = isRecord(data?.search_params)
            ? { ...data.search_params, limit: 24 } : { limit: 24 };
        const res = await api.get("/listings", { params });
        setResults(listOf(res.data?.items, 24)); setSearched(true);
        setSelected([]); setComparison([]);
    });

    const toggleSelect = (id) => setSelected((prev) => (prev.includes(id)
        ? prev.filter((x) => x !== id)
        : prev.length >= 4 ? prev : [...prev, id]));

    const compare = () => run(async () => {
        if (selected.length < 2) return;
        const { data } = await api.post("/ai/buying-agent/compare", {
            listing_ids: selected, filters: filters || {},
            country_code: country || undefined,
        });
        setComparison(listOf(data?.items, 4));
    });

    const makeDraft = (item) => run(async () => {
        const { data } = await api.post("/ai/buying-agent/draft-message", {
            listing_title: clean(item.title, 160),
            sector: clean(parsed?.sector, 32) || undefined,
            filters: filters || {}, country_code: country || undefined,
        });
        setDraft(clean(data?.draft_ar, 2000));
    });

    const field = (label, key, keyboard = "numeric") => (
        <View style={s.field}>
            <Text style={s.label}>{label}</Text>
            <TextInput style={s.input} keyboardType={keyboard} accessibilityLabel={label}
                value={filters?.[key] === null || filters?.[key] === undefined
                    ? "" : String(filters[key])}
                onChangeText={(v) => setF(key, v)} />
        </View>
    );

    return (
        <ScrollView style={s.root} contentContainerStyle={s.content}
            testID="buying-agent-screen">
            <Text accessibilityRole="header" style={s.title}>{t("وكيل الشراء")}</Text>
            <Text style={s.note} testID="buying-agent-disclosure">{disclosureText}</Text>
            <Text style={s.label}>{t("صف ما تبحث عنه بكلماتك")}</Text>
            <TextInput style={[s.input, s.multiline]} multiline maxLength={500}
                accessibilityLabel={t("صف ما تبحث عنه بكلماتك")}
                value={text} onChangeText={setText}
                placeholder={t("مثال: سيارة موديل 2020 فأحدث تحت 60 ألف في الرياض")}
                placeholderTextColor={palette.textMuted} />
            <TouchableOpacity style={[s.primary, (busy || !text.trim()) && { opacity: 0.55 }]} onPress={parse}
                disabled={busy || !text.trim()} accessibilityRole="button"
                accessibilityState={{ disabled: busy || !text.trim(), busy }}>
                {busy ? <ActivityIndicator color={palette.onPrimary} />
                    : <Text style={s.primaryText}>{t("حوّل الوصف إلى فلاتر")}</Text>}
            </TouchableOpacity>
            {!!error && <Text style={s.error}>{error}</Text>}
            {listOf(parsed?.warnings, 5).map((w, i) => (
                <Text key={i} style={s.error}>
                    {clean(lang === "ar" ? w.label_ar : w.label_en, 400)}
                </Text>
            ))}

            {filters && (
                <View style={s.card} testID="buying-agent-filters">
                    <Text style={s.cardTitle}>{t("فلاتر قابلة للتعديل")}</Text>
                    <View style={s.field}>
                        <Text style={s.label}>{t("بحث")}</Text>
                        <TextInput style={s.input} value={clean(filters.q, 200)}
                            accessibilityLabel={t("بحث")}
                            onChangeText={(v) => setF("q", v)} />
                    </View>
                    {field(t("أقل سعر"), "min_price")}
                    {field(t("أعلى سعر"), "max_price")}
                    {field(t("سنة الصنع من"), "year_min")}
                    {field(t("الممشى حتى (كم)"), "kilometers_max")}
                    {field(t("عدد الغرف من"), "rooms_min")}
                    <View style={s.row}>
                        <TouchableOpacity style={s.chip} accessibilityRole="button"
                            onPress={() => setF("verified_only", filters.verified_only !== true)}>
                            <Text style={s.chipText}>
                                {`${filters.verified_only === true ? "✓ " : ""}${t("بائع موثق فقط")}`}
                            </Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={s.chip} accessibilityRole="button"
                            onPress={() => setF("photo_only", filters.photo_only !== true)}>
                            <Text style={s.chipText}>
                                {`${filters.photo_only === true ? "✓ " : ""}${t("بصور فقط")}`}
                            </Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={s.chip} accessibilityRole="button"
                            onPress={() => setF("sort",
                                filters.sort === "price_asc" ? "newest" : "price_asc")}>
                            <Text style={s.chipText}>
                                {filters.sort === "price_asc" ? t("الأرخص") : t("الأحدث")}
                            </Text>
                        </TouchableOpacity>
                    </View>
                    <TouchableOpacity style={s.primary} onPress={search}
                        disabled={busy} accessibilityRole="button">
                        <Text style={s.primaryText}>{t("ابحث بهذه الفلاتر")}</Text>
                    </TouchableOpacity>
                </View>
            )}

            {sectorPanel && (
                <View style={s.card} testID="buying-agent-sector">
                    <Text style={s.body}>
                        {clean(lang === "ar" ? sectorPanel.note_ar : sectorPanel.note_en, 500)}
                    </Text>
                    {listOf(sectorPanel.checklist, 12).map((item) => (
                        <Text key={clean(item.key, 64)} style={s.body}>
                            {clean(lang === "ar" ? item.label_ar : item.label_en, 200)}
                        </Text>
                    ))}
                    {listOf(sectorPanel.screening_templates, 12).map((item) => (
                        <Text key={clean(item.id, 64)} style={s.body}>
                            {clean(lang === "ar" ? item.question_ar : item.question_en, 300)}
                        </Text>
                    ))}
                </View>
            )}

            {searched && results.length === 0 && !busy && (
                <View style={s.card} testID="buying-agent-empty">
                    <Text accessibilityLiveRegion="polite" style={s.body}>
                        {t("لا توجد إعلانات مطابقة لهذه الفلاتر. وسّع السعر أو غيّر المدينة ثم ابحث مجددًا.")}
                    </Text>
                </View>
            )}
            {results.length > 0 && (
                <View testID="buying-agent-results">
                    <Text style={s.cardTitle}>{t("نتائج البحث")}</Text>
                    {results.map((item) => {
                        const id = clean(item.id, 128);
                        if (!id) return null;
                        return (
                            <View key={id} style={s.card}>
                                <TouchableOpacity accessibilityRole="button"
                                    accessibilityLabel={clean(item.title, 160)}
                                    style={{ minHeight: 48, justifyContent: "center" }}
                                    onPress={() => navigation?.navigate?.("ListingDetail", { id })}>
                                    <Text style={s.resultTitle}>{clean(item.title, 160)}</Text>
                                </TouchableOpacity>
                                <Text style={s.body}>
                                    {typeof item.price === "number" && Number.isFinite(item.price)
                                        ? `${item.price.toLocaleString()} ${clean(item.currency_code || item.currency, 8)}`
                                        : "—"}
                                    {clean(item.city, 80) ? ` · ${clean(item.city, 80)}` : ""}
                                </Text>
                                <View style={s.row}>
                                    <TouchableOpacity style={s.chip} accessibilityRole="button"
                                        onPress={() => toggleSelect(id)}>
                                        <Text style={s.chipText}>
                                            {`${selected.includes(id) ? "✓ " : ""}${t("قارن")}`}
                                        </Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity style={s.chip} accessibilityRole="button"
                                        onPress={() => makeDraft(item)}>
                                        <Text style={s.chipText}>{t("مسودة رسالة للبائع")}</Text>
                                    </TouchableOpacity>
                                </View>
                            </View>
                        );
                    })}
                    <TouchableOpacity style={[s.primary, (busy || selected.length < 2) && { opacity: 0.55 }]} onPress={compare}
                        disabled={busy || selected.length < 2} accessibilityRole="button"
                        accessibilityState={{ disabled: busy || selected.length < 2, busy }}>
                        <Text style={s.primaryText}>{t("مقارنة إعلانات")}</Text>
                    </TouchableOpacity>
                </View>
            )}

            {comparison.length > 0 && (
                <View style={s.card} testID="buying-agent-compare">
                    {comparison.map((item) => (
                        <Text key={clean(item.id, 128)} style={s.body}>
                            {clean(item.title, 160)}
                            {" · "}
                            {typeof item.price === "number" ? item.price.toLocaleString() : "—"}
                            {" · "}
                            {t("نقاط القواعد")}: {Number.isFinite(item.rule_score) ? item.rule_score : 0}
                            {isRecord(item.declared_history)
                                ? ` · ${clean(item.declared_history.label_ar, 160)}` : ""}
                        </Text>
                    ))}
                </View>
            )}

            {!!draft && (
                <View testID="buying-agent-draft">
                    <Text style={s.label}>{t("مسودة رسالة — لن تُرسل تلقائيًا")}</Text>
                    <TextInput style={[s.input, s.multiline]} multiline maxLength={2000}
                    accessibilityLabel={t("مسودة رسالة — لن تُرسل تلقائيًا")}
                        value={draft} onChangeText={setDraft} />
                </View>
            )}
        </ScrollView>
    );
}

const makeStyles = (palette) => StyleSheet.create({
    root: { flex: 1, backgroundColor: palette.bg },
    content: { padding: 16, paddingBottom: 48 },
    title: { fontSize: 20, fontWeight: "800", color: palette.text },
    note: {
        marginTop: 10, padding: 12, borderRadius: 16, fontSize: 14,
        color: palette.textMuted, backgroundColor: palette.surface,
        borderWidth: 1, borderColor: palette.border,
    },
    label: { marginTop: 14, marginBottom: 6, fontSize: 12, fontWeight: "700", color: palette.textMuted },
    input: {
        borderWidth: 1, borderColor: palette.border, borderRadius: 12,
        paddingHorizontal: 12, paddingVertical: 10, fontSize: 16,
        color: palette.text, backgroundColor: palette.surface, minHeight: 48,
    },
    multiline: { minHeight: 84, textAlignVertical: "top" },
    primary: {
        marginTop: 14, borderRadius: 14, paddingVertical: 13,
        alignItems: "center", backgroundColor: palette.primary, minHeight: 48,
        justifyContent: "center",
    },
    primaryText: { color: palette.onPrimary, fontWeight: "700", fontSize: 14 },
    error: { marginTop: 10, fontSize: 14, color: palette.warning || palette.textMuted },
    card: {
        marginTop: 16, padding: 14, borderRadius: 18,
        backgroundColor: palette.surface, borderWidth: 1,
        borderColor: palette.border,
    },
    cardTitle: { fontSize: 16, fontWeight: "700", color: palette.text, marginTop: 8 },
    field: { marginTop: 4 },
    row: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },
    chip: {
        borderWidth: 1, borderColor: palette.border, borderRadius: 999,
        paddingHorizontal: 12, paddingVertical: 10, minHeight: 48,
        justifyContent: "center", backgroundColor: palette.surface,
    },
    chipText: { fontSize: 12, fontWeight: "700", color: palette.text },
    body: { marginTop: 6, fontSize: 14, color: palette.text },
    resultTitle: { fontSize: 14, fontWeight: "700", color: palette.primaryText || palette.text },
});
