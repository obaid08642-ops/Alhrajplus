import { useState, useEffect, useCallback, useRef } from "react";
import { Link } from "react-router-dom";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { COUNTRIES } from "@/contexts/CountryContext";
import { X, Download, Bookmark, CheckSquare } from "lucide-react";
import { confirmDialog, promptDialog } from "@/lib/appDialog";
import { toast } from "sonner";
import AdminLoadError from "@/components/admin/AdminLoadError";
import useFocusTrap from "@/hooks/useFocusTrap";
import { USER_SEGMENTS, applyUserSegment, segmentCounts, sanitizeSavedViews, planBulkAction, toCsv, downloadCsv, userReviewFlags, safeCountryScope } from "@/lib/adminCrm";

// safe-helpers-start
const safeText=(v,max=300)=>typeof v==="string"?v.slice(0,max):typeof v==="number"&&Number.isFinite(v)?String(v).slice(0,max):"";
const safeNum=(v,min=0,max=1000000000)=>{const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):0;};
const clampInt=(v,min,max,fb)=>{if(v===""||v==null||typeof v==="boolean")return fb;const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.floor(n))):fb;};
const safeId=(v)=>{const s=safeText(v,128).trim();return /^[A-Za-z0-9._~-]+$/.test(s)?s:"";};
const isObj=(v)=>!!v&&typeof v==="object"&&!Array.isArray(v);
const safeBool=(v)=>v===true||v===1;
const errText=(e,fallback)=>{const d=e?.response?.data?.detail;return typeof d==="string"&&d?d.slice(0,300):fallback;};
const safeCountry=(v)=>{const s=typeof v==="string"?v.trim().toUpperCase():"";return /^[A-Z]{2}$/.test(s)?s:"";};
const safeDate=(v)=>{if(typeof v==="number"&&Number.isFinite(v)){const d=new Date(v);return Number.isFinite(d.getTime())?d.toISOString():"";}const s=safeText(v,64).trim();return s&&Number.isFinite(Date.parse(s))?s:"";};
// safe-helpers-end

const safeCurrency=(v)=>{const s=typeof v==="string"?v.trim().toUpperCase():"";return /^[A-Z]{3}$/.test(s)?s:"";};
const safeUserAction=(v)=>["verify","ban","unban"].includes(v)?v:"";
const safeUserParams=(f)=>{
    const params={limit:200};
    const q=safeText(f?.q,100).trim();if(q)params.q=q;
    const cc=safeCountry(f?.country_code);if(cc)params.country_code=cc;
    if(f?.banned==="true"||f?.banned==="false")params.banned=f.banned;
    if(f?.verified==="true"||f?.verified==="false")params.verified=f.verified;
    return params;
};
const normUsers=(data)=>{
    const rows=Array.isArray(data)?data:Array.isArray(data?.items)?data.items:[];
    return rows.map((u)=>isObj(u)&&safeId(u.id)?{
        id:safeId(u.id),name:safeText(u.name,120),email:safeText(u.email,200),
        country_code:safeCountry(u.country_code),banned:safeBool(u.banned),verified:safeBool(u.verified),
    }:null).filter(Boolean).slice(0,200);
};
const normUserDetails=(d)=>{
    if(!isObj(d))return{error:true};
    const u=isObj(d.user)?d.user:{};
    const st=isObj(d.stats)?d.stats:{};
    const trust=isObj(d.trust)?{
        tier:safeText(d.trust.tier,40),score:clampInt(d.trust.score,0,100,0),
        criteria:(Array.isArray(d.trust.criteria)?d.trust.criteria:[]).map((c)=>isObj(c)?{
            key:safeText(c.key,80),value:c.value==null?null:safeText(c.value,80),
            earned:safeBool(c.earned),points:safeNum(c.points,0,100000),max_points:safeNum(c.max_points,0,100000),
        }:null).filter(Boolean).slice(0,50),
    }:null;
    return{
        user:{
            name:safeText(u.name,120),email:safeText(u.email,200),phone_full:safeText(u.phone_full,40),
            city:safeText(u.city,80),country_code:safeCountry(u.country_code),role:safeText(u.role,40),
            created_at:safeDate(u.created_at),last_seen:safeDate(u.last_seen),
            avatar_url:safeText(u.avatar_url,500),verified:safeBool(u.verified),banned:safeBool(u.banned),
            identity_expires_at:safeDate(u.identity_expires_at),identity_method:safeText(u.identity_method,80),
        },
        stats:{
            listings_total:safeNum(st.listings_total),offers_sent:safeNum(st.offers_sent),
            offers_received:safeNum(st.offers_received),
            sessions_total:safeNum(st.sessions_total),reports_against:safeNum(st.reports_against),
            last_message_at:safeDate(st.last_message_at),
        },
        trust,
        recent_sessions:(Array.isArray(d.recent_sessions)?d.recent_sessions:[]).map((s,i)=>isObj(s)?{
            session_id:safeText(s.session_id,128)||`s${i}`,device_type:safeText(s.device_type,60),
            os:safeText(s.os,60),browser:safeText(s.browser,60),last_path:safeText(s.last_path,300),
            last_seen:safeDate(s.last_seen),
        }:null).filter(Boolean).slice(0,50),
        listings:(Array.isArray(d.listings)?d.listings:[]).map((l)=>{
            if(!isObj(l)||!safeId(l.id))return null;
            const img=Array.isArray(l.images)?safeText(l.images[0],500):"";
            return{id:safeId(l.id),title:safeText(l.title,200),price:safeNum(l.price,0,1000000000000),
                currency:safeCurrency(l.currency),status:safeText(l.status,40),moderation:safeText(l.moderation,40),
                images:img?[img]:[],
                moderation_flags:[...new Set((Array.isArray(l.moderation_flags)?l.moderation_flags:[]).map((c)=>safeText(c,120)).filter(Boolean))].slice(0,20)};
        }).filter(Boolean).slice(0,50),
    };
};
const safeIdentity=(days,method)=>{
    const m=safeText(method,80).trim();
    return{expires_days:clampInt(days,1,3650,365),method:/^[A-Za-z0-9_ -]+$/.test(m)?m:"admin_review"};
};

export default function UsersPanel({ country = "ALL" }) {
    const scope = safeCountryScope(country);
    const [users, setUsers] = useState([]);
    const [filters, setFilters] = useState({ q: "", country_code: "", banned: "", verified: "" });
    const [segment, setSegment] = useState("all");
    const [selected, setSelected] = useState(() => new Set());
    const [bulkMsg, setBulkMsg] = useState("");
    const [views, setViews] = useState(() => { try { return sanitizeSavedViews(JSON.parse(localStorage.getItem("hp_admin_user_views") || "[]")); } catch { return []; } });
    const [loading, setLoading] = useState(false);
    const [deletionQueue, setDeletionQueue] = useState([]);
    const [eraseMsg, setEraseMsg] = useState("");
    const [activeUserId, setActiveUserId] = useState(null);
    const [loadError, setLoadError] = useState("");
    const [actionError, setActionError] = useState("");
    const [deletionError, setDeletionError] = useState("");

    const [busyId, setBusyId] = useState("");
    const loadSeq = useRef(0);
    const busyRef = useRef(new Set());
    const reload = useCallback(async () => {
        const seq = ++loadSeq.current;
        setLoading(true); setLoadError("");
        try {
            const effective = scope !== "ALL" ? { ...filters, country_code: scope } : filters;
            const { data } = await api.get("/admin/users", { params: safeUserParams(effective) });
            if (seq !== loadSeq.current) return;
            setUsers(normUsers(data));
        } catch (e) { if (seq === loadSeq.current) { setUsers([]); setLoadError(errText(e, tr("تعذر تحميل البيانات"))); } }
        finally { if (seq === loadSeq.current) setLoading(false); }
    }, [filters, scope]);
    const actRow = async (u, action) => {
        const id = safeId(u?.id);
        const actName = safeUserAction(action);
        if (!id || !actName || busyRef.current.has(id)) return;
        let reason = "";
        if (actName === "ban") {
            // Server requires a ban reason; collect it, then confirm
            // explicitly naming the user and the reason (S07).
            let entered = null;
            try { entered = await promptDialog(`${tr("سبب حظر")} ${safeText(u?.name, 120)}`); } catch { return; }
            reason = safeText(entered, 500).trim();
            if (!reason) { setActionError(tr("سبب الحظر مطلوب ويُسجَّل في سجل الإدارة")); toast.error(tr("سبب الحظر مطلوب")); return; }
            let ok = false;
            try { ok = await confirmDialog(`${tr("تأكيد حظر")} ${safeText(u?.name, 120)}؟\n${tr("السبب")}: ${reason}\n${tr("قرار فردي يُسجل في سجل الإدارة ويمكن التراجع عنه بإلغاء الحظر.")}`); } catch { return; }
            if (!ok) return;
        }
        busyRef.current.add(id);
        setBusyId(id); setActionError("");
        try { await api.post(`/admin/users/${encodeURIComponent(id)}/${actName}`, reason ? { reason } : {}); await reload(); }
        catch (e) { const msg = errText(e, tr("تعذر تنفيذ الإجراء")); setActionError(msg); toast.error(msg); }
        finally { busyRef.current.delete(id); setBusyId(""); }
    };
    // Account hard-delete queue (2026-12-29): soft-deleted accounts
    // awaiting final erasure. The API returns no name/email/phone --
    // id, country and request age only. Erase is per-account,
    // confirmed, admin-only server-side, and irreversible; accounts
    // also erase automatically after the 48h review window.
    const loadDeletionQueue = useCallback(async () => {
        setDeletionError("");
        try {
            const { data } = await api.get("/admin/users/deletion-queue");
            const rows = Array.isArray(data?.items) ? data.items : [];
            setDeletionQueue(rows.map((r) => isObj(r) && safeId(r.id) ? {
                id: safeId(r.id), country_code: safeCountry(r.country_code),
                deleted_at: safeNum(r.deleted_at, 0, 9007199254740991),
                eligible: r.eligible === true,
            } : null).filter(Boolean).slice(0, 100));
        } catch (e) { setDeletionQueue([]); setDeletionError(errText(e, tr("تعذر تحميل البيانات"))); }
    }, []);
    const eraseAccount = async (row) => {
        const id = safeId(row?.id);
        if (!id || busyRef.current.has(id)) return;
        let ok = false;
        try { ok = await confirmDialog(`${tr("طلب حذف الحساب")} — ${id}`); } catch { return; }
        if (!ok) return;
        busyRef.current.add(id);
        setBusyId(id);
        try {
            await api.post(`/admin/users/${encodeURIComponent(id)}/erase`,
                { confirm: true, reason: "admin_finalized_account_deletion" });
            setEraseMsg(tr("تم الحذف"));
            await loadDeletionQueue();
        } catch (_) { setEraseMsg(tr("تعذر إرسال الطلب")); }
        finally { busyRef.current.delete(id); setBusyId(""); }
    };
    useEffect(() => { reload(); loadDeletionQueue(); }, [reload, loadDeletionQueue]);
    const submitSearch = (e) => { e.preventDefault(); reload(); };
    const visible = applyUserSegment(users, segment);
    const counts = segmentCounts(users);
    const toggleSelect = (id) => setSelected((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else if (n.size < 100) n.add(id); return n; });
    const runBulk = async (action) => {
        // Bulk is preview+confirm and only for reversible actions
        // (verify/unban). Ban is never bulk and never automatic.
        const plan = planBulkAction(action, [...selected], users);
        if (!plan.ok) { setBulkMsg(plan.reason === "over_cap" ? tr("تجاوزت الحد الأقصى للإجراء الجماعي (50)") : tr("لا توجد صفوف مؤهلة لهذا الإجراء")); return; }
        let ok = false;
        try { ok = await confirmDialog(`${action === "verify" ? tr("توثيق") : tr("إلغاء حظر")} ${plan.ids.length} ${tr("مستخدم؟ سيُسجل كل إجراء في سجل الإدارة.")}`); } catch { return; }
        if (!ok) return;
        let done = 0;
        for (const id of plan.ids) {
            try { await api.post(`/admin/users/${encodeURIComponent(id)}/${action}`); done += 1; } catch { /* counted below */ }
        }
        setBulkMsg(`${tr("تم تنفيذ")} ${done}/${plan.ids.length}`);
        setSelected(new Set());
        await reload();
    };
    const exportCsv = () => {
        downloadCsv(`admin-users-${scope.toLowerCase()}-${segment}.csv`, toCsv(
            ["id", "name", "email", "country_code", "verified", "banned"],
            visible.map((u) => [u.id, u.name, u.email, u.country_code, u.verified ? 1 : 0, u.banned ? 1 : 0])));
    };
    const saveView = () => {
        const name = `${segment} · ${scope} · ${filters.q || tr("الكل")}`.slice(0, 60);
        const next = sanitizeSavedViews([{ name, filters: { ...filters, segment } }, ...views.filter((v) => v.name !== name)]);
        setViews(next);
        try { localStorage.setItem("hp_admin_user_views", JSON.stringify(next)); } catch { /* ignore */ }
    };
    const applyView = (v) => { setFilters({ q: v.filters.q, country_code: v.filters.country_code, banned: v.filters.banned, verified: v.filters.verified }); setSegment(v.filters.segment); };

    return (
        <div className="space-y-3">
            <form onSubmit={submitSearch} className="bg-[var(--surface)] rounded-2xl p-3 border border-[var(--border)] grid grid-cols-2 sm:grid-cols-5 gap-2" data-testid="users-filters">
                <input aria-label={tr("بحث (اسم / بريد / جوال)")} data-testid="users-q" placeholder={tr("بحث (اسم / بريد / جوال)")} value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value.slice(0, 100) })} maxLength={100} className="col-span-2 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 min-h-[48px] text-sm font-arabic-body" />
                <select aria-label={tr("الدولة")} data-testid="users-cc" value={COUNTRIES.some((c) => c.code === filters.country_code) ? filters.country_code : ""} onChange={(e) => setFilters({ ...filters, country_code: COUNTRIES.some((c) => c.code === e.target.value) ? e.target.value : "" })} className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 min-h-[48px] text-sm"><option value="">{tr("كل الدول")}</option>{COUNTRIES.map((c) => <option key={c.code} value={c.code}>{tr(c.name_ar)}</option>)}</select>
                <select aria-label={tr("الحالة")} data-testid="users-status" value={filters.banned} onChange={(e) => setFilters({ ...filters, banned: ["true", "false"].includes(e.target.value) ? e.target.value : "" })} className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 min-h-[48px] text-sm">
                    <option value="">{tr("كل الحالات")}</option>
                    <option value="false">{tr("نشطون")}</option>
                    <option value="true">{tr("محظورون")}</option>
                </select>
                <select aria-label={tr("حالة التوثيق")} data-testid="users-verified" value={filters.verified} onChange={(e) => setFilters({ ...filters, verified: ["true", "false"].includes(e.target.value) ? e.target.value : "" })} className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 min-h-[48px] text-sm">
                    <option value="">{tr("التوثيق")}</option>
                    <option value="true">{tr("موثّقون")}</option>
                    <option value="false">{tr("غير موثّقين")}</option>
                </select>
            </form>
            <div className="flex flex-wrap items-center gap-1.5" data-testid="users-segments">
                {USER_SEGMENTS.map((seg) => (
                    <button key={seg.key} type="button" data-testid={`users-segment-${seg.key}`} aria-pressed={segment === seg.key} onClick={() => setSegment(seg.key)}
                        className={`min-h-[44px] px-3 rounded-full text-xs font-arabic font-bold border ${segment === seg.key ? "bg-[var(--primary)] text-[var(--primary-fg)] border-transparent" : "bg-[var(--surface)] border-[var(--border)] text-[var(--text-muted)]"}`}>
                        {tr(seg.label)} <span className="font-latin">({counts[seg.key] || 0})</span>
                    </button>
                ))}
                <span className="text-[12px] font-arabic-body text-[var(--text-muted)]">{scope === "ALL" ? tr("نطاق دولتك فقط") : `${tr("معزول على دولة")}: ${scope}`}</span>
                <span className="ms-auto flex flex-wrap gap-1.5">
                    <button type="button" data-testid="users-export-csv" onClick={exportCsv} className="min-h-[44px] px-3 rounded-full text-xs font-arabic font-bold bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] inline-flex items-center gap-1"><Download className="w-4 h-4" />CSV</button>
                    <button type="button" data-testid="users-save-view" onClick={saveView} className="min-h-[44px] px-3 rounded-full text-xs font-arabic font-bold bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] inline-flex items-center gap-1"><Bookmark className="w-4 h-4" />{tr("حفظ العرض")}</button>
                </span>
            </div>
            {views.length > 0 && (
                <div className="flex flex-wrap gap-1.5" data-testid="users-saved-views">
                    {views.map((v) => <button key={v.name} type="button" onClick={() => applyView(v)} className="min-h-[44px] px-2.5 rounded-full text-[12px] font-arabic font-bold bg-[var(--surface-elevated)] text-[var(--text-muted)]">{v.name}</button>)}
                </div>
            )}
            {selected.size > 0 && (
                <div className="flex flex-wrap items-center gap-2 bg-[var(--surface)] border border-[var(--border)] rounded-2xl px-3 py-2" data-testid="users-bulk-bar">
                    <CheckSquare className="w-4 h-4 text-[var(--primary-text)]" />
                    <span className="text-xs font-arabic font-bold text-[var(--text)]">{selected.size} {tr("محدد")}</span>
                    <button type="button" data-testid="users-bulk-verify" onClick={() => runBulk("verify")} className="min-h-[44px] px-3 rounded-full text-xs font-arabic font-bold bg-[var(--primary)]/15 text-[var(--primary-text)]">{tr("توثيق المحدد")}</button>
                    <button type="button" data-testid="users-bulk-unban" onClick={() => runBulk("unban")} className="min-h-[44px] px-3 rounded-full text-xs font-arabic font-bold bg-[var(--success)]/15 text-[var(--success)]">{tr("إلغاء حظر المحدد")}</button>
                    <button type="button" onClick={() => setSelected(new Set())} className="min-h-[44px] px-3 rounded-full text-xs font-arabic font-bold text-[var(--text-muted)]">{tr("إلغاء التحديد")}</button>
                    <span className="text-[12px] font-arabic-body text-[var(--text-muted)]">{tr("الحظر لا يكون جماعيًا ولا تلقائيًا أبدًا — قرار فردي مؤكد فقط.")}</span>
                </div>
            )}
            {bulkMsg && <div role="status" className="text-xs font-arabic-body text-[var(--text-muted)]">{bulkMsg}</div>}
            {actionError && <p className="text-sm font-arabic-body text-[var(--danger)]" role="alert">{actionError}</p>}
            {loadError && !loading && <AdminLoadError message={loadError} onRetry={reload} testId="users-load-error" />}
            <section className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-3 space-y-2" data-testid="deletion-queue">
                <h3 className="font-arabic font-bold text-sm text-[var(--text)]">{tr("طلب حذف الحساب")} <span className="font-latin">({deletionQueue.length})</span></h3>
                {eraseMsg && <div role="status" className="text-xs font-arabic-body text-[var(--text-muted)]">{eraseMsg}</div>}
                {deletionError ? <AdminLoadError message={deletionError} onRetry={loadDeletionQueue} testId="deletion-queue-error" />
                : deletionQueue.length === 0 ? (
                    <div className="text-xs font-arabic-body text-[var(--text-muted)]">{tr("لا توجد نتائج")}</div>
                ) : deletionQueue.map((row) => (
                    <div key={row.id} className="flex flex-wrap items-center gap-2 border-t border-[var(--border)]/50 pt-2">
                        <span className="font-mono text-xs text-[var(--text)]" dir="ltr">{row.id}</span>
                        <span className="text-xs text-[var(--text-muted)]">{row.country_code}</span>
                        <span className="text-xs text-[var(--text-muted)] font-latin">{row.deleted_at ? new Date(row.deleted_at).toISOString().slice(0, 16).replace("T", " ") : "—"}</span>
                        <button type="button" disabled={busyId === row.id} data-testid={`user-erase-${row.id}`}
                            onClick={() => eraseAccount(row)}
                            className="ms-auto bg-[var(--danger)]/15 text-[var(--danger)] px-3 py-1 min-h-[48px] rounded-full text-xs font-arabic font-bold disabled:opacity-50">
                            {tr("حذف")}
                        </button>
                    </div>
                ))}
            </section>
            {loading ? <div className="p-6 text-center font-arabic text-[var(--text-muted)]">{tr("جاري التحميل...")}</div> : (
                <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-x-auto">
                    <table className="w-full text-sm font-arabic-body">
                        <thead className="bg-[var(--surface-elevated)]">
                            <tr>
                                <th className="p-3 w-10"><span className="sr-only">{tr("تحديد")}</span></th>
                                <th className="text-start p-3 font-arabic">{tr("الاسم")}</th>
                                <th className="text-start p-3 font-arabic hidden sm:table-cell">{tr("البريد")}</th>
                                <th className="text-start p-3 font-arabic">{tr("الدولة")}</th>
                                <th className="text-start p-3 font-arabic">{tr("الحالة")}</th>
                                <th className="text-start p-3 font-arabic">{tr("إجراءات")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {visible.map((u) => (
                                <tr key={u.id} className="border-t border-[var(--border)] hover:bg-[var(--surface-elevated)]/50">
                                    <td className="p-3"><input type="checkbox" aria-label={tr("تحديد")} data-testid={`user-select-${u.id}`} checked={selected.has(u.id)} onChange={() => toggleSelect(u.id)} className="w-5 h-5 accent-[var(--primary)]" /></td>
                                    <td className="p-3 font-bold text-[var(--text)]">
                                        <button type="button" data-testid={`user-open-${u.id}`} onClick={() => setActiveUserId(u.id)} className="text-start min-h-[48px] inline-flex items-center hover:text-[var(--primary-text)] hover:underline">{u.name}</button>
                                    </td>
                                    <td className="p-3 text-[var(--text-muted)] hidden sm:table-cell text-xs">{u.email}</td>
                                    <td className="p-3 text-[var(--text-muted)]">{u.country_code}</td>
                                    <td className="p-3">
                                        {u.banned ? <span className="text-[var(--danger)] font-bold">{tr("محظور")}</span> : u.verified ? <span className="text-[var(--success)] font-bold">{tr("موثّق")}</span> : <span className="text-[var(--text-muted)]">{tr("عادي")}</span>}
                                    </td>
                                    <td className="p-3 flex gap-1">
                                        {!u.verified && <button type="button" disabled={busyId === u.id} data-testid={`user-verify-${u.id}`} onClick={() => actRow(u, "verify")} className="bg-[var(--primary)]/15 text-[var(--primary-text)] px-3 py-1 min-h-[48px] rounded-full text-xs font-bold disabled:opacity-50">{tr("توثيق")}</button>}
                                        {u.banned ? (
                                            <button type="button" disabled={busyId === u.id} data-testid={`user-unban-${u.id}`} onClick={() => actRow(u, "unban")} className="bg-[var(--success)]/15 text-[var(--success)] px-3 py-1 min-h-[48px] rounded-full text-xs font-bold disabled:opacity-50">{tr("إلغاء حظر")}</button>
                                        ) : (
                                            <button type="button" disabled={busyId === u.id} data-testid={`user-ban-${u.id}`} onClick={() => actRow(u, "ban")} className="bg-[var(--danger)]/15 text-[var(--danger)] px-3 py-1 min-h-[48px] rounded-full text-xs font-bold disabled:opacity-50">{tr("حظر")}</button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                            {visible.length === 0 && !loadError && <tr><td colSpan={6} className="p-8 text-center text-xs text-[var(--text-muted)]">{tr("لا توجد نتائج")}</td></tr>}
                        </tbody>
                    </table>
                </div>
            )}
            {activeUserId && <UserDetailsDrawer userId={activeUserId} onClose={() => setActiveUserId(null)} onChanged={reload} />}
        </div>
    );
}

function UserDetailsDrawer({ userId, onClose, onChanged }) {
    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(false);
    const [idDays, setIdDays] = useState(365);
    const [idMethod, setIdMethod] = useState("admin_review");
    const uid = safeId(userId);
    const busyRef = useRef(false);
    const trapRef = useFocusTrap(onClose);
    useEffect(() => {
        let cancelled = false;
        if (!uid) { setData({ error: true }); return undefined; }
        api.get(`/admin/users/${encodeURIComponent(uid)}`).then(({ data }) => { if (!cancelled) setData(normUserDetails(data)); }).catch(() => { if (!cancelled) setData({ error: true }); });
        return () => { cancelled = true; };
    }, [uid]);

    const [drawerError, setDrawerError] = useState("");
    const actIdentity = async (verified) => {
        if (!uid || busyRef.current) return;
        if (!verified) {
            let ok = false;
            try { ok = await confirmDialog(tr("تأكيد إلغاء توثيق هوية هذا المستخدم؟ ستُزال شارة التوثيق فورًا.")); } catch { return; }
            if (!ok) return;
        }
        busyRef.current = true; setDrawerError("");
        setBusy(true);
        try {
            const safe = safeIdentity(idDays, idMethod);
            await api.put(`/admin/users/${encodeURIComponent(uid)}/identity-verification`,
                { verified: verified === true, expires_days: safe.expires_days, method: safe.method });
            const { data: fresh } = await api.get(`/admin/users/${encodeURIComponent(uid)}`);
            setData(normUserDetails(fresh));
            onChanged?.();
        } catch (e) { setDrawerError(errText(e, tr("تعذر تنفيذ الإجراء"))); }
        finally { busyRef.current = false; setBusy(false); }
    };

    const act = async (action) => {
        const actName = safeUserAction(action);
        if (!uid || !actName || busyRef.current) return;
        let banReason = "";
        if (actName === "ban") {
            let entered = null;
            try { entered = await promptDialog(tr("سبب حظر هذا المستخدم")); } catch { return; }
            banReason = safeText(entered, 500).trim();
            if (!banReason) { setDrawerError(tr("سبب الحظر مطلوب ويُسجَّل في سجل الإدارة")); toast.error(tr("سبب الحظر مطلوب")); return; }
            let ok = false;
            try { ok = await confirmDialog(`${tr("تأكيد حظر هذا المستخدم؟")}\n${tr("السبب")}: ${banReason}\n${tr("قرار فردي يُسجل في سجل الإدارة ويمكن التراجع عنه.")}`); } catch { return; }
            if (!ok) return;
        }
        busyRef.current = true;
        setBusy(true); setDrawerError("");
        try {
            await api.post(`/admin/users/${encodeURIComponent(uid)}/${actName}`,
                actName === "ban" ? { reason: banReason } : {});
            const { data: fresh } = await api.get(`/admin/users/${encodeURIComponent(uid)}`);
            setData(normUserDetails(fresh));
            onChanged?.();
        } catch (e) { const msg = errText(e, tr("تعذر تنفيذ الإجراء")); setDrawerError(msg); toast.error(msg); }
        finally { busyRef.current = false; setBusy(false); }
    };

    return (
        <div role="presentation" className="fixed inset-0 z-[200] flex justify-end bg-[var(--media-overlay)]" data-testid="user-details-drawer" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
            <div ref={trapRef} role="dialog" aria-modal="true" aria-label={tr("تفاصيل المستخدم")} className="w-full sm:w-[480px] max-w-full h-full bg-[var(--bg)] overflow-y-auto">
                <div className="sticky top-0 bg-[var(--surface)] border-b border-[var(--border)] flex items-center justify-between px-4 py-3">
                    <h3 className="font-arabic font-black text-lg text-[var(--text)]">{tr("تفاصيل المستخدم")}</h3>
                    <button type="button" data-testid="user-drawer-close" onClick={onClose} className="bg-[var(--surface-elevated)] rounded-full w-12 h-12 flex items-center justify-center" aria-label={tr("إغلاق")}><X className="w-4 h-4" /></button>
                </div>
                {!data ? <div className="p-8 text-center font-arabic">{tr("جاري التحميل...")}</div> : data.error ? <div className="p-8 text-center text-[var(--danger)] font-arabic-body">{tr("تعذر تحميل البيانات")}</div> : (
                    <div className="p-4 space-y-4">
                        {drawerError && <p className="text-sm font-arabic-body text-[var(--danger)]" role="alert">{drawerError}</p>}
                        <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] space-y-2">
                            <div className="flex items-center gap-3">
                                {data.user?.avatar_url
                                    ? <img src={data.user.avatar_url} alt={data.user.name || ""} loading="lazy" decoding="async" width={56} height={56} className="w-14 h-14 rounded-full object-cover" />
                                    : <div className="w-14 h-14 rounded-full bg-[var(--primary)]/15 flex items-center justify-center font-arabic font-black text-[var(--primary-text)] text-xl">{(data.user?.name || "?")[0]}</div>
                                }
                                <div className="min-w-0">
                                    <div className="font-arabic font-black text-lg text-[var(--text)] truncate">{data.user?.name}</div>
                                    <div className="text-xs text-[var(--text-muted)] truncate">{data.user?.email}</div>
                                </div>
                            </div>
                            <div className="grid grid-cols-2 text-xs font-arabic-body gap-1.5 pt-2 border-t border-[var(--border)]/40">
                                <div><span className="text-[var(--text-muted)]">{tr("الجوال")}:</span> <span className="font-bold">{data.user?.phone_full || "—"}</span></div>
                                <div><span className="text-[var(--text-muted)]">{tr("المدينة")}:</span> <span className="font-bold">{data.user?.city || "—"}</span></div>
                                <div><span className="text-[var(--text-muted)]">{tr("الدولة")}:</span> <span className="font-bold">{data.user?.country_code}</span></div>
                                <div><span className="text-[var(--text-muted)]">{tr("الدور")}:</span> <span className="font-bold">{data.user?.role}</span></div>
                                <div><span className="text-[var(--text-muted)]">{tr("التسجيل")}:</span> <span className="font-bold">{(data.user?.created_at || "").slice(0, 10)}</span></div>
                                <div><span className="text-[var(--text-muted)]">{tr("آخر دخول")}:</span> <span className="font-bold">{(data.user?.last_seen || "—").slice(0, 16)}</span></div>
                            </div>
                            <div className="flex flex-wrap gap-2 pt-2">
                                {!data.user?.verified && <button type="button" data-testid="drawer-verify" disabled={busy} onClick={() => act("verify")} className="bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1.5 min-h-[48px] rounded-full text-xs font-bold disabled:opacity-50">{tr("توثيق الحساب")}</button>}
                                {data.user?.banned
                                    ? <button type="button" data-testid="drawer-unban" disabled={busy} onClick={() => act("unban")} className="bg-[var(--success)] text-[var(--on-success)] px-3 py-1.5 min-h-[48px] rounded-full text-xs font-bold disabled:opacity-50">{tr("إلغاء الحظر")}</button>
                                    : <button type="button" data-testid="drawer-ban" disabled={busy} onClick={() => act("ban")} className="bg-[var(--danger)] text-[var(--on-danger)] px-3 py-1.5 min-h-[48px] rounded-full text-xs font-bold disabled:opacity-50">{tr("حظر")}</button>
                                }
                            </div>
                        </div>

                        <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] space-y-2" data-testid="identity-verification-panel">
                            <h4 className="font-arabic font-bold text-sm text-[var(--text)]">{tr("توثيق الهوية")}{data.user?.verified ? ` · ${tr("موثّق")}` : ""}</h4>
                            {data.user?.identity_expires_at && <p className="text-xs text-[var(--text-muted)] font-latin">{String(data.user.identity_expires_at).slice(0, 10)}{data.user.identity_method ? ` · ${data.user.identity_method}` : ""}</p>}
                            <div className="flex flex-wrap gap-2">
                                <input aria-label={tr("مدة التوثيق (يوم)")} data-testid="identity-days" type="number" inputMode="numeric" min="1" max="3650" value={idDays} onChange={(e) => setIdDays(e.target.value.slice(0, 4))} className="w-28 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 min-h-[48px] text-sm text-[var(--text)]" />
                                <input aria-label={tr("طريقة التوثيق")} data-testid="identity-method" value={idMethod} maxLength={80} onChange={(e) => setIdMethod(e.target.value.slice(0, 80))} className="flex-1 min-w-32 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 min-h-[48px] text-sm text-[var(--text)]" />
                            </div>
                            <div className="flex flex-wrap gap-2">
                                <button type="button" data-testid="identity-verify" disabled={busy} onClick={() => actIdentity(true)} className="bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-2 min-h-[48px] rounded-full text-xs font-bold disabled:opacity-50">{tr("توثيق الهوية")}</button>
                                {data.user?.verified && <button type="button" data-testid="identity-revoke" disabled={busy} onClick={() => actIdentity(false)} className="bg-[var(--danger)] text-[var(--on-danger)] px-3 py-2 min-h-[48px] rounded-full text-xs font-bold disabled:opacity-50">{tr("إلغاء التوثيق")}</button>}
                            </div>
                        </div>

                        {userReviewFlags(data.stats, data.user).length > 0 && (
                            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]" data-testid="user-review-flags">
                                <h4 className="font-arabic font-bold text-sm text-[var(--text)] mb-2">{tr("مؤشرات مراجعة (لا إجراء تلقائي)")}</h4>
                                <div className="flex flex-wrap gap-1.5">{userReviewFlags(data.stats, data.user).map((f) => (
                                    <span key={f.key} className={`px-2.5 py-1 rounded-full text-[12px] font-arabic font-bold ${f.level === "high" ? "bg-[var(--danger)]/15 text-[var(--danger)]" : f.level === "medium" ? "bg-[var(--warning)]/15 text-[var(--warning)]" : "bg-[var(--surface-elevated)] text-[var(--text-muted)]"}`}>{tr(f.label)}</span>
                                ))}</div>
                                <p className="text-[12px] font-arabic-body text-[var(--text-muted)] mt-2">{tr("المؤشرات للمراجعة البشرية فقط — لا حظر ولا عقوبة تلقائية.")}</p>
                            </div>
                        )}
                        <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]" data-testid="user-timeline">
                            <h4 className="font-arabic font-bold text-sm text-[var(--text)] mb-2">{tr("الخط الزمني")}</h4>
                            <ol className="space-y-1.5 text-xs font-arabic-body text-[var(--text-muted)]">
                                <li>{tr("التسجيل")}: <b className="font-latin text-[var(--text)]">{(data.user?.created_at || "—").slice(0, 10)}</b></li>
                                <li>{tr("آخر دخول")}: <b className="font-latin text-[var(--text)]">{(data.user?.last_seen || "—").slice(0, 16)}</b></li>
                                <li>{tr("آخر رسالة")}: <b className="font-latin text-[var(--text)]">{(data.stats?.last_message_at || "—").slice(0, 16)}</b></li>
                                {data.user?.identity_expires_at && <li>{tr("انتهاء توثيق الهوية")}: <b className="font-latin text-[var(--text)]">{String(data.user.identity_expires_at).slice(0, 10)}</b></li>}
                            </ol>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                            <Stat label={tr("الإعلانات")} value={data.stats?.listings_total || 0} />
                            <Stat label={tr("العروض المرسلة/المستلمة")} value={`${data.stats?.offers_sent || 0}/${data.stats?.offers_received || 0}`} />
                            <Stat label={tr("الجلسات")} value={data.stats?.sessions_total || 0} />
                            <Stat label={tr("بلاغات ضدّه")} value={data.stats?.reports_against || 0} />
                            <Stat label={tr("آخر رسالة")} value={(data.stats?.last_message_at || "—").slice(0, 10)} />
                        </div>

                        {data.trust && (
                            <div data-testid="admin-trust-signals">
                                <h4 className="font-arabic font-bold text-sm text-[var(--text)] mb-2">{tr("إشارات الثقة")} — {data.trust.tier} ({data.trust.score}/100)</h4>
                                <div className="space-y-1.5">
                                    {(data.trust.criteria || []).map((c) => (
                                        <div key={c.key} className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs">
                                            <span className={c.earned ? "text-[var(--success)] font-bold" : "text-[var(--text-muted)]"}>{c.key}{c.value != null ? ` (${c.value})` : ""}</span>
                                            <span className="font-latin">{c.points}/{c.max_points}</span>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        <div>
                            <h4 className="font-arabic font-bold text-sm text-[var(--text)] mb-2">{tr("آخر الأجهزة والجلسات")}</h4>
                            <div className="space-y-2">{(data.recent_sessions || []).map((s) => <div key={s.session_id} className="bg-[var(--surface)] rounded-xl border border-[var(--border)] p-3 text-xs flex flex-wrap items-center gap-2"><span className="font-bold">{s.device_type || "—"}</span><span className="text-[var(--text-muted)]">{[s.os, s.browser].filter(Boolean).join(" / ") || "—"}</span><span className="text-[var(--text-muted)] font-mono truncate">{s.last_path || "—"}</span><span className="ms-auto font-latin">{s.last_seen ? new Date(s.last_seen).toLocaleString() : "—"}</span></div>)}{(data.recent_sessions || []).length === 0 && <div className="text-xs text-[var(--text-muted)] bg-[var(--surface)] rounded-xl p-4 border border-[var(--border)]">{tr("لا توجد جلسات مسجلة بعد")}</div>}</div>
                        </div>

                        <div>
                            <h4 className="font-arabic font-bold text-sm text-[var(--text)] mb-2">{tr("إعلانات هذا المستخدم")}</h4>
                            {(data.listings || []).length === 0 ? <div className="text-xs text-[var(--text-muted)] font-arabic-body bg-[var(--surface)] rounded-xl p-4 border border-[var(--border)]">{tr("لا توجد إعلانات")}</div> : (
                                <div className="space-y-2">
                                    {(data.listings || []).map((l) => (
                                        <div key={l.id} className="bg-[var(--surface)] rounded-xl border border-[var(--border)] p-2 flex items-center gap-2">
                                            {l.images?.[0] && <img src={l.images[0]} alt={l.title || ""} loading="lazy" decoding="async" width={48} height={48} className="w-12 h-12 rounded-lg object-cover shrink-0" />}
                                            <div className="flex-1 min-w-0">
                                                <Link to={`/listing/${encodeURIComponent(l.id)}`} target="_blank" rel="noreferrer" className="font-arabic font-bold text-xs text-[var(--text)] hover:text-[var(--primary-text)] block truncate">{l.title}</Link>
                                                <div className="text-xs text-[var(--text-muted)] font-latin">{l.price} {l.currency} • {l.status} • {l.moderation}</div>
                                                {l.moderation_flags?.length > 0 && <div className="text-xs text-[var(--danger)] font-arabic-body">{tr("علامات")}: {l.moderation_flags.join(", ")}</div>}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}

function Stat({ label, value }) {
    return (
        <div className="bg-[var(--surface)] rounded-2xl p-3 border border-[var(--border)]">
            <div className="font-latin font-black text-xl text-[var(--text)]">{value}</div>
            <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-0.5">{label}</div>
        </div>
    );
}

