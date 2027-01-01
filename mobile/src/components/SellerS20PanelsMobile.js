import { useCallback, useEffect, useState } from "react";
import {
    View, Text, TouchableOpacity, TextInput, StyleSheet, Share,
} from "react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { colors, shadow } from "../theme";
import { useThemeMode } from "../ThemeContext";
import { showFeedback } from "../feedbackStore";

// S20 mobile mirror: unified leads, conversion, quality, bulk renew,
// free store team, store share link. All free.
const arr = (v) => (Array.isArray(v) ? v.slice(0, 50) : []);
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v, max = 300) => (typeof v === "string" ? v.slice(0, max) : "");
const pct = (v) => (v == null || !Number.isFinite(Number(v))
    ? "—" : `${Math.round(Number(v) * 1000) / 10}%`);
const STAGE_AR = {
    impressions: "انطباعات", views: "مشاهدات", favorites: "مفضلة", // i18n-data: label/sample translated at render
    contacts: "تواصل", offers: "عروض", deals: "صفقات مؤكدة", // i18n-data: label/sample translated at render
};
const KIND_AR = {
    chat: "محادثة", offer: "عرض", question: "سؤال", comment: "تعليق", // i18n-data: label/sample translated at render
    contact_reveal: "كشف تواصل", trade_in: "استبدال", // i18n-data: label/sample translated at render
};

export default function SellerS20PanelsMobile() { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const { t } = useI18n();
    const [leads, setLeads] = useState(null);
    const [conv, setConv] = useState(null);
    const [quality, setQuality] = useState(null);
    const [team, setTeam] = useState(null);
    const [share, setShare] = useState(null);
    const [msg, setMsg] = useState("");
    const [memberId, setMemberId] = useState("");
    const [allFailed, setAllFailed] = useState(false);
    const [leadKind, setLeadKind] = useState("");
    const [leadStatus, setLeadStatus] = useState("");
    const [leadsBusy, setLeadsBusy] = useState(false);
    const [qualityShown, setQualityShown] = useState(10);
    const load = useCallback(async () => {
        const [l, c, q, tm, s] = await Promise.all([
            api.get("/seller/leads", { params: { limit: 20, offset: 0,
                ...(leadKind ? { kind: leadKind } : {}),
                ...(leadStatus ? { status: leadStatus } : {}) } })
                .catch(() => null),
            api.get("/seller/conversion", { params: { days: 30 } }).catch(() => null),
            api.get("/seller/quality").catch(() => null),
            api.get("/seller/team").catch(() => null),
            api.get("/seller/store-share").catch(() => null),
        ]);
        setAllFailed(!l && !c && !q && !tm && !s);
        setLeads(l?.data || null);
        setConv(c?.data || null);
        setQuality(q?.data || null);
        setTeam(tm?.data || null);
        setShare(s?.data || null);
    }, [leadKind, leadStatus]);
    useEffect(() => { load(); }, [load]);
    const leadItems = Array.isArray(leads?.items) ? leads.items : [];
    const leadsTotal = num(leads?.total) || leadItems.length;
    const loadMoreLeads = async () => {
        if (leadsBusy || leadItems.length >= leadsTotal) return;
        setLeadsBusy(true);
        try {
            const { data } = await api.get("/seller/leads", {
                params: { limit: 20, offset: leadItems.length,
                    ...(leadKind ? { kind: leadKind } : {}),
                    ...(leadStatus ? { status: leadStatus } : {}) } });
            const next = Array.isArray(data?.items) ? data.items : [];
            setLeads((prev) => ({ ...(prev || {}),
                total: num(data?.total) || leadsTotal,
                items: [...leadItems, ...next.filter((x) =>
                    !leadItems.some((y) => y.lead_key === x.lead_key))] }));
        } catch (_) { setMsg(t("تعذر تنفيذ الإجراء")); }
        finally { setLeadsBusy(false); }
    };
    const act = async (fn, okMsg) => {
        try { await fn(); setMsg(okMsg); load(); }
        catch (_) { setMsg(t("تعذر تنفيذ الإجراء")); }
    };
    const funnel = obj(conv?.funnel);
    const shareUrl = str(share?.url, 500);
    return (
        <View style={{ gap: 12 }} testID="seller-s20-panels">
            {!!msg && <Text style={s.muted} accessibilityLiveRegion="polite">{msg}</Text>}
            {allFailed && (
                <View style={[s.section, shadow.card]} testID="seller-s20-error">
                    <Text style={s.body}>{t("تعذر تحميل البيانات")}</Text>
                    <TouchableOpacity style={s.btn} accessibilityRole="button"
                        accessibilityLabel={t("إعادة المحاولة")}
                        testID="seller-s20-retry" onPress={load}>
                        <Text style={s.btnText}>{t("إعادة المحاولة")}</Text>
                    </TouchableOpacity>
                </View>
            )}

            <View style={[s.section, shadow.card]} testID="seller-leads">
                <Text style={s.title}>{t("العملاء المحتملون لكل إعلان")}</Text>
                <View style={s.btnRow} testID="seller-leads-kind-filter">
                    {[["", t("كل الأنواع")],
                      ...Object.entries(KIND_AR).map(([k, v]) => [k, t(v)])]
                        .map(([key, label]) => (
                        <TouchableOpacity key={key || "all"} style={s.chip}
                            testID={`seller-leads-kind-${key || "all"}`}
                            accessibilityRole="button" accessibilityLabel={label}
                            accessibilityState={{ selected: leadKind === key }}
                            onPress={() => setLeadKind(key)}>
                            <Text style={s.chipText}>{label}</Text>
                        </TouchableOpacity>
                    ))}
                </View>
                <View style={s.btnRow} testID="seller-leads-status-filter">
                    {[["", t("كل الحالات")], ["new", t("جديد")],
                      ["contacted", t("تم التواصل")], ["qualified", t("جاد")],
                      ["closed", t("مغلق")], ["spam", t("مزعج")]]
                        .map(([key, label]) => (
                        <TouchableOpacity key={key || "all"} style={s.chip}
                            testID={`seller-leads-status-${key || "all"}`}
                            accessibilityRole="button" accessibilityLabel={label}
                            accessibilityState={{ selected: leadStatus === key }}
                            onPress={() => setLeadStatus(key)}>
                            <Text style={s.chipText}>{label}</Text>
                        </TouchableOpacity>
                    ))}
                </View>
                {leadItems.length === 0
                    ? <Text style={s.muted}>{(leadKind || leadStatus)
                        ? t("لا نتائج مطابقة")
                        : t("لا عملاء محتملين بعد")}</Text>
                    : leadItems.map((lead) => (
                        <View key={lead.lead_key} style={s.row}>
                            <Text style={s.body}>
                                {t(KIND_AR[lead.kind] || lead.kind)} — {str(lead.listing_title, 80)}
                            </Text>
                            <Text style={s.muted}>
                                {str(lead.actor_name, 60)} · {t({ new: "جديد", contacted: "تم التواصل", qualified: "جاد", closed: "مغلق", spam: "مزعج" }[lead.status] || str(lead.status, 40))}
                                {num(lead.unread) > 0 ? ` · ${num(lead.unread)} ${t("غير مقروء")}` : ""}
                            </Text>
                            <View style={s.btnRow}>
                                {["contacted", "qualified", "closed"].map((status) => (
                                    <TouchableOpacity key={status} style={s.chip}
                                        accessibilityRole="button"
                                        accessibilityLabel={status}
                                        onPress={() => act(
                                            () => api.put("/seller/leads/state", {
                                                lead_key: lead.lead_key,
                                                listing_id: lead.listing_id, status,
                                            }), t("تم حفظ حالة العميل"))}>
                                        <Text style={s.chipText}>{t(
                                            status === "contacted" ? "تم التواصل" // i18n-data: label/sample translated at render
                                                : status === "qualified" ? "جاد" : "مغلق")}</Text> // i18n-data: label/sample translated at render
                                    </TouchableOpacity>
                                ))}
                            </View>
                        </View>
                    ))}
                {leadItems.length < leadsTotal && (
                    <TouchableOpacity style={s.btn} accessibilityRole="button"
                        accessibilityLabel={t("عرض المزيد")}
                        accessibilityState={{ disabled: leadsBusy, busy: leadsBusy }}
                        disabled={leadsBusy} testID="seller-leads-more"
                        onPress={loadMoreLeads}>
                        <Text style={s.btnText}>
                            {leadsBusy ? t("جاري التحميل...")
                                : `${t("عرض المزيد")} (${leadItems.length} / ${leadsTotal})`}
                        </Text>
                    </TouchableOpacity>
                )}
            </View>

            <View style={[s.section, shadow.card]} testID="seller-conversion">
                <Text style={s.title}>{t("تحويل البيع ومقارنة الفترات")} (30 {t("يوم")})</Text>
                {arr(funnel.stages).map((stage) => (
                    <Text key={stage.key} style={s.body}>
                        {t(STAGE_AR[stage.key] || stage.key)}: {num(stage.count).toLocaleString()}
                    </Text>
                ))}
                {arr(funnel.steps).map((step) => (
                    <Text key={`${step.from}-${step.to}`} style={s.muted}>
                        {t(STAGE_AR[step.from] || step.from)} ← {t(STAGE_AR[step.to] || step.to)}: {pct(step.rate)}
                        {step.rate != null ? ` (${pct(step.ci_low)}–${pct(step.ci_high)}، ${t("عينة")} ${num(step.sample)})` : ""}
                        {step.small_sample ? ` — ${t("عينة صغيرة")}` : ""}
                    </Text>
                ))}
                {arr(conv?.comparison).map((c) => (
                    <Text key={c.key} style={s.muted}>
                        {t(STAGE_AR[c.key] || c.key)}: {num(c.current)} {t("مقابل")} {num(c.previous)}
                        {c.pct_change != null ? ` (${c.pct_change > 0 ? "+" : ""}${c.pct_change}%)` : ""}
                    </Text>
                ))}
            </View>

            <View style={[s.section, shadow.card]} testID="seller-quality">
                <Text style={s.title}>{t("جودة الإعلانات ونصائح التحسين")}</Text>
                {(Array.isArray(quality?.items) ? quality.items : [])
                    .slice(0, qualityShown).map((item) => (
                    <View key={item.id} style={s.row}>
                        <Text style={s.body}>{str(item.title, 80)} — {num(item.quality_score)}/100</Text>
                        {arr(item.tips_ar).map((tip) => (
                            <Text key={tip} style={s.muted}>• {str(tip, 160)}</Text>
                        ))}
                    </View>
                ))}
                {(Array.isArray(quality?.items) ? quality.items : []).length
                    > qualityShown && (
                    <TouchableOpacity style={s.chip} accessibilityRole="button"
                        accessibilityLabel={t("عرض المزيد")}
                        testID="seller-quality-more"
                        onPress={() => setQualityShown((n) => n + 10)}>
                        <Text style={s.chipText}>
                            {t("عرض المزيد")}
                            {` (${qualityShown} / ${quality.items.length})`}
                        </Text>
                    </TouchableOpacity>
                )}
                <View style={s.btnRow}>
                    <TouchableOpacity style={s.btn} accessibilityRole="button"
                        testID="bulk-renew-now"
                        onPress={() => act(
                            () => api.post("/seller/bulk-renew", { all_due: true }),
                            t("تم التجديد الجماعي المجاني للمستحق"))}>
                        <Text style={s.btnText}>{t("تجديد جماعي مجاني للمستحق")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={s.btnAlt} accessibilityRole="button"
                        testID="bulk-renew-schedule"
                        onPress={() => act(
                            () => api.post("/seller/bulk-renew", {
                                all_due: true,
                                run_at: new Date(Date.now() + 86400000).toISOString(),
                            }), t("جُدول التجديد"))}>
                        <Text style={s.btnAltText}>{t("جدولة تجديد غدًا")}</Text>
                    </TouchableOpacity>
                </View>
            </View>

            <View style={[s.section, shadow.card]} testID="seller-team">
                <Text style={s.title}>{t("فريق المتجر المجاني")}</Text>
                {arr(team?.my_memberships).filter((m) => m.status === "invited").map((m) => (
                    <View key={m.owner_id} style={s.btnRow}>
                        <Text style={s.body}>{t("دعوة من")} {str(m.owner_name, 60)} ({t(m.role === "manager" ? "مشرف" : "ردود")})</Text>
                        <TouchableOpacity style={s.btn} accessibilityRole="button"
                            onPress={() => act(
                                () => api.post("/seller/team/accept", { owner_id: m.owner_id }),
                                t("قُبلت الدعوة"))}>
                            <Text style={s.btnText}>{t("قبول")}</Text>
                        </TouchableOpacity>
                    </View>
                ))}
                {arr(team?.members).map((m) => (
                    <View key={m.id} style={s.btnRow}>
                        <Text style={s.body}>
                            {str(m.display_name, 60) || str(m.member_id, 60)} — {t(m.role === "manager" ? "مشرف" : "ردود")} · {t({ active: "نشط", invited: "مدعو", revoked: "ملغي" }[m.status] || str(m.status, 40))}
                        </Text>
                        {m.status !== "revoked" && (
                            <TouchableOpacity style={s.chip} accessibilityRole="button"
                                onPress={() => act(
                                    () => api.delete(`/seller/team/${encodeURIComponent(m.member_id)}`),
                                    t("أُلغيت العضوية وقُطع الوصول فورًا"))}>
                                <Text style={s.chipText}>{t("إلغاء العضوية")}</Text>
                            </TouchableOpacity>
                        )}
                    </View>
                ))}
                <TextInput placeholderTextColor={palette.textMuted} value={memberId} onChangeText={setMemberId}
                    placeholder={t("معرف العضو")} accessibilityLabel={t("معرف العضو")}
                    style={s.input} />
                <TouchableOpacity style={s.btn} accessibilityRole="button"
                    accessibilityLabel={t("دعوة مجانية")}
                    accessibilityState={{ disabled: !memberId.trim() }}
                    disabled={!memberId.trim()}
                    testID="seller-team-invite"
                    onPress={() => memberId.trim() && act(
                        () => api.post("/seller/team/invite", {
                            member_id: memberId.trim(), role: "responder",
                        }), t("أُرسلت الدعوة — لا صلاحية قبل قبول العضو"))}>
                    <Text style={s.btnText}>{t("دعوة مجانية")} ({t("ردود")})</Text>
                </TouchableOpacity>
                <Text style={s.muted}>
                    {t("إعدادات المتجر وحذف الإعلانات وإدارة الفريق للمالك فقط؛ كل إجراء فريق مسجل في سجل تدقيق")}
                </Text>
            </View>

            <View style={[s.section, shadow.card]} testID="seller-store-share">
                <Text style={s.title}>{t("رابط المتجر ورمز QR")}</Text>
                {!!shareUrl && <Text style={s.body}>{shareUrl}</Text>}
                {!!share?.note_ar && <Text style={s.muted}>{str(share.note_ar, 240)}</Text>}
                {!!shareUrl && (
                    <TouchableOpacity style={s.btn} accessibilityRole="button"
                        testID="store-share-btn"
                        onPress={() => Share.share({ message: shareUrl, url: shareUrl }).catch(() => showFeedback(t("خطأ"), t("تعذر المشاركة؛ انسخ الرابط يدوياً.")))}>
                        <Text style={s.btnText}>{t("مشاركة / نسخ الرابط")}</Text>
                    </TouchableOpacity>
                )}
            </View>
        </View>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    section: {
        borderRadius: 20, borderWidth: 1, borderColor: palette.border,
        backgroundColor: palette.surface, padding: 16, gap: 8,
    },
    title: { fontSize: 16, fontWeight: "900", color: palette.text },
    body: { fontSize: 14, color: palette.text },
    muted: { fontSize: 12, color: palette.textMuted },
    row: { gap: 4, borderBottomWidth: 1, borderBottomColor: palette.border, paddingBottom: 8 },
    btnRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
    btn: {
        minHeight: 48, paddingHorizontal: 16, borderRadius: 12,
        backgroundColor: palette.primary, alignItems: "center", justifyContent: "center",
    },
    btnText: { color: palette.onPrimary, fontWeight: "700", fontSize: 14 },
    btnAlt: {
        minHeight: 48, paddingHorizontal: 16, borderRadius: 12, borderWidth: 1,
        borderColor: palette.border, alignItems: "center", justifyContent: "center",
    },
    btnAltText: { color: palette.text, fontWeight: "700", fontSize: 14 },
    chip: {
        minHeight: 48, paddingHorizontal: 12, borderRadius: 999, borderWidth: 1,
        borderColor: palette.border, alignItems: "center", justifyContent: "center",
    },
    chipText: { color: palette.text, fontWeight: "700", fontSize: 12 },
    input: {
        minHeight: 48, borderRadius: 12, borderWidth: 1,
        borderColor: palette.border, paddingHorizontal: 12, color: palette.text,
    },
});
