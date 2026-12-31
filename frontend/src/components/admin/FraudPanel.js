import { useRef, useState } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { toast } from "sonner";
import { Icon } from "../../components/ui";
import { confirmDialog } from "@/lib/appDialog";

// Task B: admin fraud detection. Every access requires a written
// reason (sent to the API, audit-logged server-side, fail-closed).
// Trace is metadata-only; there is deliberately no export button.

// safe-helpers-start
const safeText=(v,max=300)=>typeof v==="string"?v.slice(0,max):typeof v==="number"&&Number.isFinite(v)?String(v).slice(0,max):"";
const safeNum=(v,min=0,max=1000000000)=>{const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):0;};
const safeId=(v)=>{const s=safeText(v,128).trim();return /^[A-Za-z0-9._~-]+$/.test(s)?s:"";};
const safeList=(v,max=50)=>Array.isArray(v)?v.filter((x)=>x&&typeof x==="object"&&!Array.isArray(x)).slice(0,max):[];
const safeCodes=(v)=>Array.isArray(v)?v.map((x)=>safeText(x,64)).filter(Boolean).slice(0,20):[];
const errText=(e,fb)=>safeText(e?.response?.data?.detail,300)||fb;
// safe-helpers-end

const normBreakdown=(v)=>safeList(v,20).map((b)=>({label_ar:safeText(b.label_ar,120),value:safeText(b.value,64),points:safeNum(b.points,0,100000)}));
const normAlerts=(d)=>{const o=d&&typeof d==="object"&&!Array.isArray(d)?d:{};return{total:safeNum(o.total),items:safeList(o.items,50).map((i)=>({user_id:safeId(i.user_id),score:safeNum(i.score,0,100000),name:safeText(i.name,120),country_code:/^[A-Z]{2}$/.test(safeText(i.country_code,2))?safeText(i.country_code,2):"",level:safeText(i.level,32),breakdown:normBreakdown(i.breakdown)})).filter((i)=>i.user_id)};};
const normLinked=(v)=>{const o=v&&typeof v==="object"&&!Array.isArray(v)?v:{};return{total:safeNum(o.total),items:safeList(o.items,50).map((i)=>({user_id:safeId(i.user_id),name:safeText(i.name,120),score:safeNum(i.score,0,100),level:safeText(i.level,32),signals:safeList(i.signals,20).map((g)=>({label_ar:safeText(g.label_ar,120),points:safeNum(g.points,0,100),count:safeNum(g.count)})),best_similarity:safeNum(i.best_similarity,0,1)})).filter((i)=>i.user_id)};};
const normReviews=(d)=>{const o=d&&typeof d==="object"&&!Array.isArray(d)?d:{};return{total:safeNum(o.total),items:safeList(o.items,50).map((i)=>({id:safeId(i.id),user_id:safeId(i.user_id),linked_user_id:safeId(i.linked_user_id),score:safeNum(i.score,0,100),status:safeText(i.status,32),signals:safeList(i.signals,20).map((g)=>safeText(g.label_ar,120)).filter(Boolean)})).filter((i)=>i.id)};};
const normTrace=(d)=>{const o=d&&typeof d==="object"&&!Array.isArray(d)?d:{};const u=o.user&&typeof o.user==="object"?o.user:{};const sc=o.score&&typeof o.score==="object"?o.score:{};const ac=o.activity&&typeof o.activity==="object"?o.activity:{};return{user:{id:safeId(u.id),name:safeText(u.name,120)},score:{score:safeNum(sc.score,0,100000),level:safeText(sc.level,32),breakdown:normBreakdown(sc.breakdown)},activity:{listings_total:safeNum(ac.listings_total),messages_sent:safeNum(ac.messages_sent)},block_events:safeList(o.block_events,500),listings:safeList(o.listings,10).map((l)=>({id:safeId(l.id),title:safeText(l.title,200),status:safeText(l.status,32),moderation:safeText(l.moderation,32),country_code:/^[A-Z]{2}$/.test(safeText(l.country_code,2))?safeText(l.country_code,2):""})),chat_metadata:safeList(o.chat_metadata,10).map((m)=>({id:safeId(m.id),ts:safeText(m.ts,40),safety_warning_codes:safeCodes(m.safety_warning_codes)})),linked_accounts:normLinked(o.linked_accounts),appeals:safeList(o.appeals,20).map((a)=>({id:safeId(a.id),status:safeText(a.status,32),codes:safeCodes(a.codes),kind:safeText(a.kind,32)})).filter((a)=>a.id)};};
export default function FraudPanel({ country }) {
    const [reason, setReason] = useState("");
    const [alerts, setAlerts] = useState(null);
    const [trace, setTrace] = useState(null);
    const [reviews, setReviews] = useState(null);
    const [busy, setBusy] = useState(false);
    // Explicit per-appeal opt-in: approving a fraud appeal lifts
    // the account ban ONLY when the admin ticks this box; the
    // request then carries lift_ban:true, otherwise the field
    // is omitted entirely (backend default = ban stays).
    const [liftBan, setLiftBan] = useState({});
    const busyRef = useRef(false);
    const seqRef = useRef(0);

    const needReason = () => {
        if (reason.trim().length < 5) {
            toast.error(tr("سبب الوصول مطلوب (5 أحرف على الأقل) ويُسجَّل في التدقيق"));
            return true;
        }
        return false;
    };

    const loadAlerts = async () => {
        if (needReason() || busyRef.current) return;
        busyRef.current = true; setBusy(true);
        const seq = ++seqRef.current;
        try {
            const params = { reason: reason.trim().slice(0, 500), min_score: 25, limit: 50 };
            if (/^[A-Z]{2}$/.test(country || "")) params.country_code = country;
            const { data } = await api.get("/admin/fraud/alerts", { params });
            if (seq === seqRef.current) setAlerts(normAlerts(data));
        } catch (e) {
            if (seq === seqRef.current) toast.error(errText(e, tr("تعذر تحميل تنبيهات الاحتيال")));
        } finally { busyRef.current = false; setBusy(false); }
    };

    const fetchTrace = async (uid) => {
        const { data } = await api.get(`/admin/fraud/users/${encodeURIComponent(uid)}/trace`, {
            params: { reason: reason.trim().slice(0, 500) },
        });
        return normTrace(data);
    };

    const loadTrace = async (uid) => {
        const id = safeId(uid);
        if (!id || needReason() || busyRef.current) return;
        busyRef.current = true; setBusy(true);
        const seq = ++seqRef.current;
        try {
            const t = await fetchTrace(id);
            if (seq === seqRef.current) setTrace(t);
        } catch (e) {
            if (seq === seqRef.current) toast.error(errText(e, tr("تعذر تحميل تتبّع المستخدم")));
        } finally { busyRef.current = false; setBusy(false); }
    };

    const decideAppeal = async (appealId, decision) => {
        const id = safeId(appealId);
        if (!id || !["approve", "reject"].includes(decision) || needReason() || busyRef.current) return;
        let ok = false;
        try { ok = await confirmDialog(`${decision === "approve" ? tr("تأكيد قبول طلب المراجعة") : tr("تأكيد رفض طلب المراجعة")}؟\n${tr("السبب")}: ${reason.trim().slice(0, 500)}${decision === "approve" && liftBan[id] === true ? `\n${tr("رفع حظر الحساب أيضاً عند القبول")}` : ""}`); } catch (_) { return; }
        if (!ok || busyRef.current) return;
        busyRef.current = true; setBusy(true);
        const seq = ++seqRef.current;
        try {
            await api.post(`/admin/fraud/appeals/${encodeURIComponent(id)}/decide`, {
                decision, reason: reason.trim().slice(0, 500),
                ...(decision === "approve" && liftBan[id] === true
                    ? { lift_ban: true } : {}),
            });
            toast.success(tr("تم حسم طلب المراجعة"));
            if (trace?.user?.id) {
                const t = await fetchTrace(trace.user.id);
                if (seq === seqRef.current) setTrace(t);
            }
        } catch (e) {
            if (seq === seqRef.current) toast.error(errText(e, tr("تعذر حسم طلب المراجعة")));
        } finally { busyRef.current = false; setBusy(false); }
    };

    // Account linkage -> human review queue. Enqueue/decide never
    // ban anyone; confirming a link is evidence for a separate,
    // existing admin action only.
    const enqueueLinks = async () => {
        const uid = safeId(trace?.user?.id);
        if (!uid || needReason() || busyRef.current) return;
        busyRef.current = true; setBusy(true);
        try {
            const { data } = await api.post(`/admin/fraud/users/${encodeURIComponent(uid)}/links/enqueue`, { reason: reason.trim().slice(0, 500) });
            toast.success(`${tr("أُضيف لمراجعة بشرية")}: ${safeNum(data?.created) + safeNum(data?.updated)}`);
            await loadReviews(true);
        } catch (e) { toast.error(errText(e, tr("تعذر الإضافة لقائمة المراجعة"))); }
        finally { busyRef.current = false; setBusy(false); }
    };

    const loadReviews = async (insideBusy = false) => {
        if (needReason() || (!insideBusy && busyRef.current)) return;
        if (!insideBusy) { busyRef.current = true; setBusy(true); }
        try {
            const { data } = await api.get("/admin/fraud/link-reviews", { params: { reason: reason.trim().slice(0, 500), status: "open", limit: 50 } });
            setReviews(normReviews(data));
        } catch (e) { toast.error(errText(e, tr("تعذر تحميل قائمة مراجعة الربط"))); }
        finally { if (!insideBusy) { busyRef.current = false; setBusy(false); } }
    };

    const decideReview = async (reviewId, decision) => {
        const id = safeId(reviewId);
        if (!id || !["confirmed_link", "dismissed", "needs_more_info"].includes(decision) || needReason() || busyRef.current) return;
        let ok = false;
        try { ok = await confirmDialog(`${tr("حسم مراجعة ربط الحسابات")} (${decision})؟\n${tr("لن يُحظر أي حساب تلقائياً")}`); } catch (_) { return; }
        if (!ok || busyRef.current) return;
        busyRef.current = true; setBusy(true);
        try {
            await api.post(`/admin/fraud/link-reviews/${encodeURIComponent(id)}/decide`, { decision, reason: reason.trim().slice(0, 500) });
            toast.success(tr("تم حسم مراجعة الربط"));
            await loadReviews(true);
        } catch (e) { toast.error(errText(e, tr("تعذر حسم مراجعة الربط"))); }
        finally { busyRef.current = false; setBusy(false); }
    };

    return (
        <div className="space-y-4" data-testid="admin-fraud-panel">
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                <div className="flex items-center gap-2 font-arabic font-black">
                    <Icon name="shieldAlert" className="w-5 h-5 text-[var(--danger)]" />
                    {tr("كشف الاحتيال")}
                </div>
                <p className="text-xs font-arabic-body text-[var(--text-muted)] mt-1">
                    {tr("درجات مشبوهة مفسّرة بمعايير معلنة، وتتبّع ببيانات وصفية فقط دون نصوص الرسائل أو بيانات التواصل. كل وصول يتطلب سبباً ويُسجَّل في سجل التدقيق، ولا يوجد تصدير جماعي.")}
                </p>
                <div className="flex flex-wrap gap-2 mt-3">
                    <input
                        aria-label={tr("سبب الوصول (مطلوب ويُسجَّل في التدقيق)")}
                        data-testid="fraud-reason"
                        value={reason}
                        maxLength={500} onChange={(e) => setReason(e.target.value.slice(0, 500))}
                        placeholder={tr("سبب الوصول (مطلوب ويُسجَّل في التدقيق)")}
                        className="flex-1 min-w-[240px] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] bg-[var(--surface-elevated)] text-[var(--text)] outline-none"
                    />
                    <button
                        type="button" onClick={loadAlerts} disabled={busy}
                        data-testid="fraud-load-alerts"
                        className="rounded-xl bg-[var(--danger)] text-[var(--on-danger)] px-4 py-2.5 min-h-[48px] text-sm font-arabic font-bold disabled:opacity-50 inline-flex items-center gap-1.5"
                    >
                        <Icon name="search" className="w-4 h-4" /> {tr("قائمة تنبيهات الاحتيال")}
                    </button>
                </div>
            </div>

            {alerts && (
                <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2" data-testid="fraud-alerts">
                    <div className="font-arabic font-bold text-sm">
                        {tr("تنبيهات")}: {alerts.total}
                    </div>
                    {(alerts.items || []).map((item) => (
                        <div key={item.user_id} className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--surface-elevated)] px-3 py-2 text-sm">
                            <span className="font-arabic font-black text-[var(--danger)]">{item.score}</span>
                            <span className="font-arabic font-bold">{item.name || item.user_id}</span>
                            <span className="text-xs text-[var(--text-muted)]">{item.country_code || ""} · {item.level}</span>
                            <span className="text-xs font-arabic-body text-[var(--text-muted)]">
                                {(item.breakdown || []).map((b) => `${b.label_ar} (${b.value})`).join("، ")} // i18n-data: t()/tr() key or canonical copy
                            </span>
                            <button
                                type="button" onClick={() => loadTrace(item.user_id)} disabled={busy}
                                data-testid={`fraud-trace-${item.user_id}`}
                                className="ms-auto rounded-full border border-[var(--border)] px-3 py-1 min-h-[48px] text-xs font-arabic font-bold disabled:opacity-50"
                            >
                                {tr("تتبّع المستخدم")}
                            </button>
                        </div>
                    ))}
                    {!alerts.items?.length && (
                        <p className="text-sm font-arabic-body text-[var(--text-muted)]">{tr("لا تنبيهات فوق الحد الحالي")}</p>
                    )}
                </div>
            )}

            {trace && (
                <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3" data-testid="fraud-trace">
                    <div className="font-arabic font-black">
                        {trace.user?.name || trace.user?.id} — {tr("الدرجة")} {trace.score?.score} ({trace.score?.level})
                    </div>
                    <div className="text-xs font-arabic-body text-[var(--text-muted)]">
                        {(trace.score?.breakdown || []).map((b) => `${b.label_ar}: ${b.value} (+${b.points})`).join("، ")} // i18n-data: t()/tr() key or canonical copy
                    </div>
                    <div className="grid sm:grid-cols-3 gap-2 text-xs font-arabic-body">
                        <div>{tr("إعلانات")}: {trace.activity?.listings_total}</div>
                        <div>{tr("رسائل صادرة")}: {trace.activity?.messages_sent}</div>
                        <div>{tr("محاولات محظورة")}: {(trace.block_events || []).length}</div>
                    </div>
                    <div>
                        <div className="font-arabic font-bold text-sm mb-1">{tr("أحدث الإعلانات")}</div>
                        {(trace.listings || []).slice(0, 10).map((l) => (
                            <div key={l.id} className="text-xs font-arabic-body py-0.5">
                                {l.title} — {l.status}/{l.moderation || "-"} — {l.country_code || ""}
                            </div>
                        ))}
                    </div>
                    <div>
                        <div className="font-arabic font-bold text-sm mb-1">{tr("بيانات المحادثة الوصفية (دون نصوص)")}</div>
                        {(trace.chat_metadata || []).slice(0, 10).map((m) => (
                            <div key={m.id} className="text-xs font-arabic-body py-0.5">
                                {m.ts} — {(m.safety_warning_codes || []).join(",") || tr("بدون تحذيرات")}
                            </div>
                        ))}
                    </div>
                    <div data-testid="fraud-linked-accounts">
                        <div className="font-arabic font-bold text-sm mb-1">{tr("حسابات مرتبطة بإشارات مشتركة")} ({trace.linked_accounts?.total || 0})</div>
                        <p className="text-xs font-arabic-body text-[var(--text-muted)] mb-1">{tr("مقارنة بالهاش فقط دون إظهار هاتف/بريد/IP. الربط للمراجعة البشرية فقط ولا يحظر أي حساب تلقائياً.")}</p>
                        {(trace.linked_accounts?.items || []).map((i) => (
                            <div key={i.user_id} className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--surface-elevated)] px-3 py-2 text-xs font-arabic-body mb-1">
                                <span className="font-arabic font-black text-[var(--danger)]">{i.score}</span>
                                <span className="font-arabic font-bold">{i.name || i.user_id}</span>
                                <span>{i.level}</span>
                                <span className="text-[var(--text-muted)]">{i.signals.map((g) => `${g.label_ar} (+${g.points})`).join("، ")}</span> // i18n-data: t()/tr() key or canonical copy
                            </div>
                        ))}
                        {!!trace.linked_accounts?.items?.length && (
                            <button type="button" disabled={busy} onClick={enqueueLinks} data-testid="fraud-enqueue-links"
                                className="rounded-full border border-[var(--border)] px-3 py-1 min-h-[48px] text-xs font-arabic font-bold disabled:opacity-50">
                                {tr("إضافة لمراجعة بشرية")}
                            </button>
                        )}
                    </div>
                    {(trace.appeals || []).filter((a) => ["pending", "open"].includes(a.status)).map((a) => (
                        <div key={a.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--warning)]/10 px-3 py-2 text-xs font-arabic-body">
                            <span>{a.kind === "fraud" ? tr("اشتباه احتيال") : tr("طلب مراجعة حظر محادثة")}: {(a.codes || []).join(", ")}</span>
                            {a.kind === "fraud" && (
                            <label className="inline-flex items-center gap-1.5 min-h-[48px] font-arabic font-bold">
                                <input
                                    type="checkbox"
                                    data-testid={`fraud-lift-ban-${a.id}`}
                                    checked={liftBan[a.id] === true}
                                    disabled={busy}
                                    onChange={(e) => setLiftBan((prev) => ({ ...prev, [a.id]: e.target.checked }))}
                                />
                                {tr("رفع حظر الحساب أيضاً عند القبول")}
                            </label>
                            )}
                            <button type="button" disabled={busy} onClick={() => decideAppeal(a.id, "approve")}
                                className="rounded-full bg-[var(--success)] text-[var(--on-success)] px-3 py-1 min-h-[48px] font-arabic font-bold disabled:opacity-50">
                                {tr("قبول (خطأ إيجابي)")}
                            </button>
                            <button type="button" disabled={busy} onClick={() => decideAppeal(a.id, "reject")}
                                className="rounded-full bg-[var(--danger)] text-[var(--on-danger)] px-3 py-1 min-h-[48px] font-arabic font-bold disabled:opacity-50">
                                {tr("رفض")}
                            </button>
                        </div>
                    ))}
                </div>
            )}
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2" data-testid="fraud-link-reviews">
                <div className="flex flex-wrap items-center gap-2">
                    <div className="font-arabic font-bold text-sm">{tr("قائمة مراجعة ربط الحسابات (بشرية، دون حظر تلقائي)")}</div>
                    <button type="button" disabled={busy} onClick={() => loadReviews()} data-testid="fraud-load-link-reviews"
                        className="ms-auto rounded-full border border-[var(--border)] px-3 py-1 min-h-[48px] text-xs font-arabic font-bold disabled:opacity-50">
                        {tr("تحميل المفتوحة")}
                    </button>
                </div>
                {(reviews?.items || []).map((r) => (
                    <div key={r.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--surface-elevated)] px-3 py-2 text-xs font-arabic-body">
                        <span className="font-arabic font-black text-[var(--danger)]">{r.score}</span>
                        <span>{r.user_id} ↔ {r.linked_user_id}</span>
                        <span className="text-[var(--text-muted)]">{r.signals.join("، ")}</span> // i18n-data: t()/tr() key or canonical copy
                        <button type="button" disabled={busy} onClick={() => decideReview(r.id, "confirmed_link")}
                            className="rounded-full bg-[var(--warning)]/20 px-3 py-1 min-h-[48px] font-arabic font-bold disabled:opacity-50">{tr("تأكيد الربط")}</button>
                        <button type="button" disabled={busy} onClick={() => decideReview(r.id, "dismissed")}
                            className="rounded-full bg-[var(--success)] text-[var(--on-success)] px-3 py-1 min-h-[48px] font-arabic font-bold disabled:opacity-50">{tr("استبعاد (خطأ إيجابي)")}</button>
                        <button type="button" disabled={busy} onClick={() => decideReview(r.id, "needs_more_info")}
                            className="rounded-full border border-[var(--border)] px-3 py-1 min-h-[48px] font-arabic font-bold disabled:opacity-50">{tr("يحتاج معلومات")}</button>
                    </div>
                ))}
                {reviews && !reviews.items.length && (
                    <p className="text-sm font-arabic-body text-[var(--text-muted)]">{tr("لا حالات ربط مفتوحة")}</p>
                )}
            </div>
        </div>
    );
}
