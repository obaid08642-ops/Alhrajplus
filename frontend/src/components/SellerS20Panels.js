import { useCallback, useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";

// S20: unified leads + conversion funnel + quality tips + fair bulk
// renew + free store team + store share/QR. All free; earned
// referral coins are shown elsewhere and buy nothing here.
const arr = (v) => (Array.isArray(v) ? v.slice(0, 100) : []);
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
const STATUS_AR = {
    new: "جديد", contacted: "تم التواصل", qualified: "جاد", // i18n-data: label/sample translated at render
    closed: "مغلق", spam: "مزعج", // i18n-data: label/sample translated at render
};

function Section({ title, testId, children }) {
    return (
        <section data-testid={testId} className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-3">
            <h2 className="font-arabic font-black text-base text-[var(--text)]">{title}</h2>
            {children}
        </section>
    );
}

export default function SellerS20Panels() {
    const [leads, setLeads] = useState(null);
    const [conv, setConv] = useState(null);
    const [quality, setQuality] = useState(null);
    const [team, setTeam] = useState(null);
    const [share, setShare] = useState(null);
    const [msg, setMsg] = useState("");
    const [memberId, setMemberId] = useState("");
    const [role, setRole] = useState("responder");
    const [days, setDays] = useState(30);
    const [leadKind, setLeadKind] = useState("");
    const [leadStatus, setLeadStatus] = useState("");
    const [leadsBusy, setLeadsBusy] = useState(false);
    const [qualityShown, setQualityShown] = useState(10);
    const [loadFailed, setLoadFailed] = useState(false);

    const leadParams = (offset) => ({
        limit: 20, offset,
        ...(leadKind ? { kind: leadKind } : {}),
        ...(leadStatus ? { status: leadStatus } : {}),
    });
    const load = useCallback(async () => {
        const [l, c, q, t, s] = await Promise.all([
            api.get("/seller/leads", { params: {
                limit: 20, offset: 0,
                ...(leadKind ? { kind: leadKind } : {}),
                ...(leadStatus ? { status: leadStatus } : {}),
            } }).catch(() => null),
            api.get("/seller/conversion", { params: { days } }).catch(() => null),
            api.get("/seller/quality").catch(() => null),
            api.get("/seller/team").catch(() => null),
            api.get("/seller/store-share").catch(() => null),
        ]);
        setLeads(l?.data || null);
        setConv(c?.data || null);
        setQuality(q?.data || null);
        setTeam(t?.data || null);
        setShare(s?.data || null);
        setLoadFailed(!l && !c && !q && !t && !s);
    }, [days, leadKind, leadStatus]);
    const loadMoreLeads = async () => {
        const items = arr(leads?.items);
        if (leadsBusy || items.length >= num(leads?.total)) return;
        setLeadsBusy(true);
        try {
            const { data } = await api.get("/seller/leads",
                { params: leadParams(items.length) });
            const rows = arr(data?.items);
            setLeads((prev) => prev ? {
                ...prev, total: rows.length ? data.total : items.length,
                items: [...items, ...rows.filter((r) => !items
                    .some((x) => x.lead_key === r.lead_key))],
            } : prev);
        } catch (_) { setMsg(tr("تعذر تنفيذ الإجراء")); }
        finally { setLeadsBusy(false); }
    };
    useEffect(() => { load(); }, [load]);

    const triage = async (lead, status) => {
        try {
            await api.put("/seller/leads/state", {
                lead_key: lead.lead_key, listing_id: lead.listing_id, status,
            });
            setMsg(tr("تم حفظ حالة العميل"));
            load();
        } catch (_) { setMsg(tr("تعذر تنفيذ الإجراء")); }
    };
    const bulkRenew = async (scheduled) => {
        try {
            const body = scheduled
                ? { all_due: true, run_at: new Date(Date.now() + 86400000).toISOString() }
                : { all_due: true };
            const { data } = await api.post("/seller/bulk-renew", body);
            setMsg(`${tr("تجديد جماعي مجاني")}: ${arr(data?.results).length} — ${tr("متخطى")}: ${arr(data?.skipped).length}`);
            load();
        } catch (_) { setMsg(tr("تعذر تنفيذ الإجراء")); }
    };
    const invite = async () => {
        if (!memberId.trim()) return;
        try {
            await api.post("/seller/team/invite", { member_id: memberId.trim(), role });
            setMsg(tr("أُرسلت الدعوة — لا صلاحية قبل قبول العضو"));
            setMemberId("");
            load();
        } catch (_) { setMsg(tr("تعذر تنفيذ الإجراء")); }
    };
    const revoke = async (id) => {
        try {
            await api.delete(`/seller/team/${encodeURIComponent(id)}`);
            setMsg(tr("أُلغيت العضوية وقُطع الوصول فورًا"));
            load();
        } catch (_) { setMsg(tr("تعذر تنفيذ الإجراء")); }
    };
    const accept = async (ownerId) => {
        try {
            await api.post("/seller/team/accept", { owner_id: ownerId });
            setMsg(tr("قُبلت الدعوة"));
            load();
        } catch (_) { setMsg(tr("تعذر تنفيذ الإجراء")); }
    };

    const funnel = obj(conv?.funnel);
    const shareUrl = str(share?.url, 500);
    return (
        <div className="space-y-4" data-testid="seller-s20-panels">
            {msg && <p role="status" className="text-sm font-arabic-body text-[var(--text-muted)]">{msg}</p>}
            {loadFailed && (
                <div role="alert" data-testid="seller-panels-error"
                    className="flex flex-wrap items-center gap-3 rounded-2xl border border-[var(--danger)]/40 bg-[var(--danger)]/5 p-3 text-sm font-arabic-body text-[var(--danger)]">
                    <span className="flex-1">{tr("تعذر تحميل البيانات")}</span>
                    <button type="button" onClick={load}
                        className="min-h-[44px] px-4 rounded-xl border border-[var(--danger)]/50 font-arabic font-bold">
                        {tr("إعادة المحاولة")}
                    </button>
                </div>
            )}

            <Section title={tr("العملاء المحتملون لكل إعلان")} testId="seller-leads">
                <div className="flex flex-wrap gap-2">
                    <select value={leadKind} aria-label={tr("كل الأنواع")}
                        data-testid="leads-kind-filter"
                        onChange={(e) => setLeadKind(e.target.value)}
                        className="min-h-[44px] rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-2 text-sm font-arabic-body text-[var(--text)]">
                        <option value="">{tr("كل الأنواع")}</option>
                        {Object.entries(KIND_AR).map(([k, label]) => (
                            <option key={k} value={k}>{tr(label)}</option>
                        ))}
                    </select>
                    <select value={leadStatus} aria-label={tr("حالة العميل")}
                        data-testid="leads-status-filter"
                        onChange={(e) => setLeadStatus(e.target.value)}
                        className="min-h-[44px] rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-2 text-sm font-arabic-body text-[var(--text)]">
                        <option value="">{tr("كل الحالات")}</option>
                        {Object.entries(STATUS_AR).map(([k, label]) => (
                            <option key={k} value={k}>{tr(label)}</option>
                        ))}
                    </select>
                </div>
                {!leads ? <p className="text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد بيانات بعد")}</p> : (
                    <>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body">{str(leads.note_ar, 300)}</p>
                        {arr(leads.items).length === 0
                            ? <p className="text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا عملاء محتملين بعد")}</p>
                            : arr(leads.items).map((lead) => (
                                <div key={lead.lead_key} className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] pb-2">
                                    <span className="text-xs font-bold font-arabic">{tr(KIND_AR[lead.kind] || lead.kind)}</span>
                                    <span className="text-sm font-arabic-body text-[var(--text)]">{str(lead.listing_title, 120)}</span>
                                    <span className="text-xs text-[var(--text-muted)] font-arabic-body">{str(lead.actor_name, 80)}</span>
                                    {num(lead.unread) > 0 && <span className="text-xs font-bold text-[var(--danger)]">{num(lead.unread)} {tr("غير مقروء")}</span>}
                                    <select value={lead.status || "new"} aria-label={tr("حالة العميل")}
                                        onChange={(e) => triage(lead, e.target.value)}
                                        className="ms-auto min-h-[44px] rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-2 text-sm font-arabic-body text-[var(--text)]">
                                        {Object.entries(STATUS_AR).map(([k, label]) => (
                                            <option key={k} value={k}>{tr(label)}</option>
                                        ))}
                                    </select>
                                </div>
                            ))}
                    </>
                )}
                {leads && arr(leads.items).length < num(leads.total) && (
                    <button type="button" data-testid="leads-more"
                        onClick={loadMoreLeads} disabled={leadsBusy}
                        className="min-h-[44px] px-5 rounded-xl border border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)] disabled:opacity-50">
                        {leadsBusy ? tr("جاري التحميل...") : tr("عرض المزيد")}
                        {" "}({arr(leads.items).length} / {num(leads.total)})
                    </button>
                )}
            </Section>

            <Section title={tr("تحويل البيع ومقارنة الفترات")} testId="seller-conversion">
                <div className="flex gap-2">
                    {[7, 30, 90].map((d) => (
                        <button key={d} type="button" onClick={() => setDays(d)}
                            aria-pressed={days === d}
                            className={`min-h-[44px] px-4 rounded-xl border font-arabic font-bold text-sm ${days === d ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "border-[var(--border)] text-[var(--text)]"}`}>
                            {d} {tr("يوم")}
                        </button>
                    ))}
                </div>
                {!conv ? <p className="text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد بيانات بعد")}</p> : (
                    <>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                            {arr(funnel.stages).map((s) => (
                                <div key={s.key} className="rounded-2xl bg-[var(--surface-elevated)] p-3">
                                    <div className="text-[12px] font-arabic-body text-[var(--text-muted)]">{tr(STAGE_AR[s.key] || s.key)}</div>
                                    <div className="font-latin font-black text-lg text-[var(--text)]">{num(s.count).toLocaleString()}</div>
                                </div>
                            ))}
                        </div>
                        {arr(funnel.steps).map((step) => (
                            <p key={`${step.from}-${step.to}`} className="text-xs font-arabic-body text-[var(--text-muted)]">
                                {tr(STAGE_AR[step.from] || step.from)} ← {tr(STAGE_AR[step.to] || step.to)}:{" "}
                                <b className="text-[var(--text)]">{pct(step.rate)}</b>
                                {step.rate != null && ` (${pct(step.ci_low)}–${pct(step.ci_high)}، ${tr("عينة")} ${num(step.sample)})`}
                                {step.small_sample && ` — ${tr("عينة صغيرة")}`}
                            </p>
                        ))}
                        {arr(conv.comparison).map((c) => (
                            <p key={c.key} className="text-xs font-arabic-body text-[var(--text-muted)]">
                                {tr(STAGE_AR[c.key] || c.key)}: {num(c.current)} {tr("مقابل")} {num(c.previous)}
                                {c.pct_change != null && ` (${c.pct_change > 0 ? "+" : ""}${c.pct_change}%)`}
                            </p>
                        ))}
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body">{str(conv.note_ar, 300)}</p>
                    </>
                )}
            </Section>

            <Section title={tr("جودة الإعلانات ونصائح التحسين")} testId="seller-quality">
                {!quality || arr(quality.items).length === 0
                    ? <p className="text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد بيانات بعد")}</p>
                    : arr(quality.items).slice(0, qualityShown).map((item) => (
                        <div key={item.id} className="border-b border-[var(--border)] pb-2">
                            <p className="text-sm font-arabic-body text-[var(--text)]">
                                {str(item.title, 120)} — <b>{num(item.quality_score)}/100</b>
                            </p>
                            {arr(item.tips_ar).map((tip) => (
                                <p key={tip} className="text-xs font-arabic-body text-[var(--text-muted)]">• {str(tip, 200)}</p>
                            ))}
                        </div>
                    ))}
                {quality && arr(quality.items).length > qualityShown && (
                    <button type="button" data-testid="quality-more"
                        onClick={() => setQualityShown((n) => n + 20)}
                        className="min-h-[44px] px-5 rounded-xl border border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">
                        {tr("عرض المزيد")} ({qualityShown} / {arr(quality.items).length})
                    </button>
                )}
                <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => bulkRenew(false)} data-testid="bulk-renew-now"
                        className="min-h-[44px] px-4 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">
                        {tr("تجديد جماعي مجاني للمستحق")}
                    </button>
                    <button type="button" onClick={() => bulkRenew(true)} data-testid="bulk-renew-schedule"
                        className="min-h-[44px] px-4 rounded-xl border border-[var(--border)] text-[var(--text)] font-arabic font-bold text-sm">
                        {tr("جدولة تجديد غدًا")}
                    </button>
                </div>
                <p className="text-xs text-[var(--text-muted)] font-arabic-body">
                    {tr("التجديد مجاني للجميع مرة كل 24 ساعة لكل إعلان؛ الجماعي بحد عدالة 50 في المرة والأقدم أولًا")}
                </p>
            </Section>

            <Section title={tr("فريق المتجر المجاني")} testId="seller-team">
                {arr(team?.my_memberships).filter((m) => m.status === "invited").map((m) => (
                    <div key={m.owner_id} className="flex items-center gap-2">
                        <span className="text-sm font-arabic-body text-[var(--text)]">
                            {tr("دعوة من")} {str(m.owner_name, 80)} ({tr({ manager: "مدير", editor: "محرر", responder: "ردود" }[m.role] || m.role)})
                        </span>
                        <button type="button" onClick={() => accept(m.owner_id)}
                            className="min-h-[44px] px-3 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">
                            {tr("قبول")}
                        </button>
                    </div>
                ))}
                {arr(team?.members).map((m) => (
                    <div key={m.id} className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] pb-2">
                        <span className="text-sm font-arabic-body text-[var(--text)]">{str(m.display_name, 80) || str(m.member_id, 80)}</span>
                        <span className="text-xs text-[var(--text-muted)] font-arabic-body">{tr({ manager: "مدير", editor: "محرر", responder: "ردود" }[m.role] || m.role)} — {tr({ active: "نشط", invited: "مدعو", revoked: "ملغي" }[m.status] || m.status)}</span>
                        {m.status !== "revoked" && (
                            <button type="button" onClick={() => revoke(m.member_id)}
                                className="ms-auto min-h-[44px] px-3 rounded-xl border border-[var(--danger)] text-[var(--danger)] font-arabic font-bold text-sm">
                                {tr("إلغاء العضوية")}
                            </button>
                        )}
                    </div>
                ))}
                <div className="flex flex-wrap gap-2">
                    <input value={memberId} onChange={(e) => setMemberId(e.target.value)}
                        placeholder={tr("معرف العضو")} aria-label={tr("معرف العضو")}
                        className="min-h-[44px] flex-1 min-w-[160px] rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3 text-sm text-[var(--text)]" />
                    <select value={role} onChange={(e) => setRole(e.target.value)} aria-label={tr("الدور")}
                        className="min-h-[44px] rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-2 text-sm font-arabic-body text-[var(--text)]">
                        <option value="manager">{tr("مدير")}</option>
                        <option value="editor">{tr("محرر")}</option>
                        <option value="responder">{tr("ردود")}</option>
                    </select>
                    <button type="button" onClick={invite} disabled={!memberId.trim()}
                        className="min-h-[44px] px-4 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">
                        {tr("دعوة مجانية")}
                    </button>
                </div>
                <p className="text-xs text-[var(--text-muted)] font-arabic-body">
                    {tr("إعدادات المتجر وحذف الإعلانات وإدارة الفريق للمالك فقط؛ كل إجراء فريق مسجل في سجل تدقيق")}
                </p>
            </Section>

            <Section title={tr("رابط المتجر ورمز QR")} testId="seller-store-share">
                {shareUrl ? (
                    <div className="flex flex-wrap items-center gap-4">
                        <div className="bg-[var(--surface)] p-2 rounded-2xl" data-testid="store-qr">
                            <QRCodeSVG value={shareUrl} size={132} />
                        </div>
                        <div className="space-y-2 min-w-[200px] flex-1">
                            <p className="text-sm font-latin break-all text-[var(--text)]" dir="ltr">{shareUrl}</p>
                            <p className="text-xs text-[var(--text-muted)] font-arabic-body">{str(share?.note_ar, 300)}</p>
                            <button type="button"
                                onClick={async () => { try { await navigator.clipboard.writeText(shareUrl); setMsg(tr("نُسخ رابط المتجر")); } catch (_) { setMsg(tr("تعذر تنفيذ الإجراء")); } }}
                                className="min-h-[44px] px-4 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">
                                {tr("نسخ الرابط")}
                            </button>
                        </div>
                    </div>
                ) : <p className="text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد بيانات بعد")}</p>}
            </Section>
        </div>
    );
}
