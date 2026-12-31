import { useState, useEffect, useCallback, useRef } from "react";
import { Link } from "react-router-dom";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { toast } from "sonner";
import { confirmDialog } from "@/lib/appDialog";
import AdminLoadError from "@/components/admin/AdminLoadError";

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeCount = (v, cap = 1000000000) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(cap, Math.floor(n)) : 0; };
const safeText = (v, max = 200) => typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").slice(0, max) : (typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : "");
const safeDetail = (e, fallback) => { const d = e?.response?.data?.detail; return typeof d === "string" && d.trim() ? safeText(d, 300) : fallback; };
const safeId = (v) => { const id = safeText(v, 80).trim(); return /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : ""; };
const AGE_OPTIONS = [30, 60, 180, 365, 1825];
const STATUS_OPTIONS = ["", "active", "sold", "paused"];
const safeAge = (v) => AGE_OPTIONS.includes(Number(v)) ? Number(v) : 180;
const safeStatus = (v) => STATUS_OPTIONS.includes(v) ? v : "";
const safeItems = (v) => {
    if (!Array.isArray(v)) return [];
    const seen = new Set(); const out = [];
    for (const item of v.slice(0, 1000)) {
        if (!isRecord(item)) continue;
        const id = safeId(item.id); if (!id || seen.has(id)) continue; seen.add(id);
        const when = typeof item.created_at === "string" ? new Date(item.created_at) : null;
        out.push({
            id, title: safeText(item.title, 200) || id, status: safeText(item.status, 30),
            created_at: when && Number.isFinite(when.getTime()) ? when.toISOString() : "",
            media: (Array.isArray(item.images) ? Math.min(item.images.length, 10000) : 0) + (Array.isArray(item.videos) ? Math.min(item.videos.length, 10000) : 0),
        });
        if (out.length >= 500) break;
    }
    return out;
};

export default function ListingLifecyclePanel({ country = "ALL" }) {
    const cc = /^[A-Z]{2}$/.test(country || "") ? country : "";
    const [ageDays, setAgeDays] = useState(180);
    const [status, setStatus] = useState("");
    const [items, setItems] = useState([]);
    const [total, setTotal] = useState(0);
    const [selected, setSelected] = useState(new Set());
    const [loading, setLoading] = useState(false);
    const [busy, setBusy] = useState(false);
    const [loadError, setLoadError] = useState("");
    const loadSeq = useRef(0); const busyRef = useRef(false);
    const load = useCallback(async () => {
        const seq = ++loadSeq.current;
        setLoading(true); setLoadError("");
        try { const { data } = await api.get("/admin/listings/lifecycle", { params: { age_days: safeAge(ageDays), status: safeStatus(status), limit: 500, ...(cc ? { country_code: cc } : {}) } }); if (seq === loadSeq.current) { setItems(safeItems(isRecord(data) ? data.items : null)); setTotal(safeCount(isRecord(data) ? data.total : 0)); setSelected(new Set()); } } catch (e) { if (seq === loadSeq.current) { setItems([]); setTotal(0); setLoadError(safeDetail(e, tr("تعذر تحميل البيانات"))); } } finally { if (seq === loadSeq.current) setLoading(false); }
    }, [ageDays, status, cc]);
    useEffect(() => { load(); }, [load]);
    const toggle = (id) => { const safe = safeId(id); if (!safe || !items.some((x) => x.id === safe)) return; setSelected((old) => { const next = new Set(old); next.has(safe) ? next.delete(safe) : next.add(safe); return next; }); };
    const remove = async () => {
        if (busyRef.current) return;
        const visible = new Set(items.map((x) => x.id));
        const explicit = Array.from(selected).map(safeId).filter((id) => id && visible.has(id)).slice(0, 500);
        const age = safeAge(ageDays); const st = safeStatus(status);
        const label = explicit.length ? `${explicit.length} ${tr("إعلان محدد")}` : `${tr("كل الإعلانات الأقدم من")} ${age} ${tr("يومًا")}`;
        busyRef.current = true;
        try {
            if (!await confirmDialog(`${tr("سيتم حذف")} ${label} ${tr("نهائيًا من قاعدة البيانات وجدولة حذف الصور والفيديوهات من Cloudinary. هل أنت متأكد؟")}`)) return;
            setBusy(true);
            const { data } = await api.post("/admin/listings/bulk-delete", explicit.length ? { ids: explicit, dry_run: false, confirm: "DELETE_LISTINGS" } : { older_than_days: age, status: st, dry_run: false, confirm: "DELETE_LISTINGS" }, cc ? { params: { country_code: cc } } : undefined);
            toast.success(`${tr("تم حذف")} ${safeCount(isRecord(data) ? data.deleted : 0)} ${tr("إعلان")}. ${tr("تمت جدولة")} ${safeCount(isRecord(data) ? data.media_queued : 0)} ${tr("وسيط")}.`);
            await load();
        } catch (e) { toast.error(safeDetail(e, tr("تعذر الحذف الجماعي"))); } finally { busyRef.current = false; setBusy(false); }
    };
    const preview = async () => {
        if (busyRef.current) return; busyRef.current = true;
        try { const { data } = await api.post("/admin/listings/bulk-delete", { older_than_days: safeAge(ageDays), status: safeStatus(status), dry_run: true }, cc ? { params: { country_code: cc } } : undefined); toast.info(`${tr("عدد الإعلانات المطابقة")}: ${safeCount(isRecord(data) ? data.matched : 0)}`); }
        catch (e) { toast.error(safeDetail(e, tr("تعذر المعاينة"))); } finally { busyRef.current = false; }
    };
    return <div className="space-y-4" data-testid="listing-lifecycle-panel">
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4"><h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("عمر الإعلانات وتنظيف التخزين")}</h2><p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{tr("الإعلان لا تنتهي صلاحيته تلقائيًا؛ هذه أدوات مراجعة وحذف يدوية تحت تحكم الإدارة.")}</p><div className="flex flex-wrap gap-2 mt-4"><select aria-label={tr("عمر الإعلان")} value={ageDays} onChange={(e) => setAgeDays(safeAge(e.target.value))} className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 min-h-[48px] text-sm"><option value={30}>{tr("أقدم من شهر")}</option><option value={60}>{tr("أقدم من شهرين")}</option><option value={180}>{tr("أقدم من 6 أشهر")}</option><option value={365}>{tr("أقدم من سنة")}</option><option value={1825}>{tr("أقدم من 5 سنوات")}</option></select><select aria-label={tr("الحالة")} value={status} onChange={(e) => setStatus(safeStatus(e.target.value))} className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 min-h-[48px] text-sm"><option value="">{tr("كل الحالات")}</option><option value="active">{tr("نشط")}</option><option value="sold">{tr("مباع")}</option><option value="paused">{tr("موقوف")}</option></select><button type="button" onClick={preview} disabled={busy} className="px-3 min-h-[48px] rounded-xl disabled:opacity-50 border border-[var(--border)] text-sm font-arabic">{tr("معاينة المطابق")}</button><button type="button" onClick={remove} disabled={busy || (!items.length && !selected.size)} className="px-3 min-h-[48px] rounded-xl bg-[var(--danger)] text-[var(--on-danger)] text-sm font-arabic font-bold disabled:opacity-50">{busy ? tr("جاري الحذف...") : tr("حذف جماعي")}</button></div></div>
        {loadError && !loading && <AdminLoadError message={loadError} onRetry={load} testId="lifecycle-load-error" />}
        <div className="flex items-center justify-between text-xs text-[var(--text-muted)] font-arabic-body"><span>{loading ? tr("جاري التحميل...") : `${total} ${tr("إعلان مطابق")}`}</span><button type="button" onClick={() => setSelected(new Set(items.map((x) => x.id)))} className="underline min-h-[48px] px-2">{tr("تحديد الصفحة")}</button></div>
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden"><div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr className="border-b border-[var(--border)] text-[var(--text-muted)]"><th className="p-3 text-start">#</th><th className="p-3 text-start">{tr("الإعلان")}</th><th className="p-3 text-start">{tr("الحالة")}</th><th className="p-3 text-start">{tr("تاريخ الإنشاء")}</th><th className="p-3 text-start">{tr("الوسائط")}</th></tr></thead><tbody>{items.map((item) => <tr key={item.id} className="border-b border-[var(--border)]/50"><td className="p-3"><input type="checkbox" aria-label={`${tr("تحديد")} ${item.title || item.id}`} className="w-6 h-6" checked={selected.has(item.id)} onChange={() => toggle(item.id)} /></td><td className="p-3"><Link to={`/listing/${encodeURIComponent(item.id)}`} target="_blank" rel="noreferrer" className="font-bold hover:text-[var(--primary-text)]">{item.title || item.id}</Link></td><td className="p-3">{item.status || "—"}</td><td className="p-3 font-latin">{item.created_at ? new Date(item.created_at).toLocaleDateString() : "—"}</td><td className="p-3 font-latin">{item.media}</td></tr>)}{!loading && !loadError && items.length === 0 && <tr><td colSpan="5" className="p-8 text-center text-[var(--text-muted)]">{tr("لا توجد إعلانات مطابقة")}</td></tr>}</tbody></table></div></div>
    </div>;
}

// Data integrity tool — always previews first; mutations need confirmation and remain reversible.
