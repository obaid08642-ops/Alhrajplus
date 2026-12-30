import { useState, useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { confirmDialog } from "@/lib/appDialog";
import AdminLoadError from "@/components/admin/AdminLoadError";

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeCount = (v, cap = 1000000000) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(cap, Math.floor(n)) : 0; };
const safeText = (v, max = 200) => typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").slice(0, max) : (typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : "");
const safeDetail = (e, fallback) => { const d = e?.response?.data?.detail; return typeof d === "string" && d.trim() ? safeText(d, 300) : fallback; };
const safeId = (v) => { const id = safeText(v, 80).trim(); return /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : ""; };
const safeIssues = (v) => {
    if (!Array.isArray(v)) return [];
    const seen = new Set(); const out = [];
    for (const item of v.slice(0, 200)) {
        if (!isRecord(item)) continue;
        const id = safeId(item.id); if (!id || seen.has(id)) continue; seen.add(id);
        const types = Array.isArray(item.issue_types) ? item.issue_types.slice(0, 10).map((t) => safeText(t, 60)).filter(Boolean) : [];
        out.push({ id, title: safeText(item.title, 200) || id, issue_types: types });
        if (out.length >= 50) break;
    }
    return out;
};

export default function DataIntegrityPanel() {
    const [data, setData] = useState(null);
    const [loadError, setLoadError] = useState("");
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    const [lastBatch, setLastBatch] = useState("");
    // Apply stays locked until a fresh successful preview in this
    // session (U-123); any reload re-locks it.
    const [previewed, setPreviewed] = useState(false);
    const loadSeq = useRef(0); const busyRef = useRef(false);

    const load = () => {
        const seq = ++loadSeq.current;
        setLoadError("");
        return api.get("/admin/data-integrity")
            .then(({ data: next }) => {
                if (seq !== loadSeq.current) return;
                setData(isRecord(next) ? next : null);
                // Rollback target comes from the server run ledger,
                // not component memory: newest applied (non-dry-run,
                // non-rollback) run survives a page reload.
                const runs = isRecord(next) && Array.isArray(next.recent_runs) ? next.recent_runs : [];
                const applied = runs.find((r) => isRecord(r) && r.dry_run !== true && !r.rollback_of && safeId(r.id));
                if (applied) setLastBatch(safeId(applied.id));
            })
            .catch(() => { if (seq === loadSeq.current) { setData(null); setLoadError(tr("تعذر قراءة سلامة البيانات من الخادم")); } });
    };
    useEffect(() => { load(); }, []);

    // Workers contract (phase5-admin integrityRoute): dry_run is the
    // default, apply needs dry_run:false + confirm:true, rollback
    // takes run_id. The panel previously sent the Python backend's
    // legacy shape, which Workers read as a dry-run forever.
    const preview = async () => {
        if (busyRef.current) return; busyRef.current = true;
        setBusy(true); setNotice(""); setPreviewed(false);
        try {
            const { data: result } = await api.post("/admin/data-integrity/repair", { dry_run: true });
            const findings = isRecord(result) && isRecord(result.findings) ? result.findings : {};
            const count = Object.values(findings).reduce((sum, v) => sum + safeCount(v), 0);
            setPreviewed(isRecord(result) && result.dry_run === true);
            setNotice(`${tr("تم إنشاء معاينة آمنة")} — ${count} ${tr("مخالفة قابلة للمراجعة")}`);
        } catch (_) { setNotice(tr("تعذر إنشاء معاينة الإصلاح")); }
        finally { busyRef.current = false; setBusy(false); }
    };
    const apply = async () => {
        if (!previewed || busyRef.current) return; busyRef.current = true;
        try {
            if (!await confirmDialog(tr("سيُحفظ سجل سابق لكل تعديل، وسيتم مسح المدينة المخالفة أو تصحيح العملة فقط. متابعة؟"))) return;
            setBusy(true); setNotice("");
            const { data: result } = await api.post("/admin/data-integrity/repair", { dry_run: false, confirm: true });
            const applied = isRecord(result) && isRecord(result.applied) ? result.applied : {};
            const changed = (Array.isArray(applied.expired_ids) ? applied.expired_ids.length : 0)
                + safeCount(applied.legacy_boost_markers_cleared)
                + safeCount(applied.counters_reconciled_rows);
            setLastBatch(isRecord(result) ? safeId(result.id) : "");
            setPreviewed(false);
            setNotice(`${tr("تم الإصلاح")}: ${changed} — ${tr("يمكن التراجع عن هذه الدفعة")}`);
            await load();
        } catch (e) { setNotice(safeDetail(e, tr("فشل الإصلاح"))); }
        finally { busyRef.current = false; setBusy(false); }
    };
    const rollback = async () => {
        const batch = safeId(lastBatch);
        if (!batch || busyRef.current) return; busyRef.current = true;
        try {
            if (!await confirmDialog(tr("سيتم استرجاع القيم السابقة لدفعة الإصلاح الأخيرة. متابعة؟"))) return;
            setBusy(true); setNotice("");
            const { data: result } = await api.post("/admin/data-integrity/rollback", { dry_run: false, confirm: true, run_id: batch });
            const applied = isRecord(result) && isRecord(result.applied) ? result.applied : {};
            setNotice(`${tr("تم التراجع")}: ${safeCount(applied.restored_listings)}`);
            setLastBatch("");
            setPreviewed(false);
            await load();
        } catch (e) { setNotice(safeDetail(e, tr("فشل التراجع"))); }
        finally { busyRef.current = false; setBusy(false); }
    };

    if (!data) return loadError
        ? <AdminLoadError message={loadError} onRetry={load} testId="data-integrity-load-error" />
        : <div className="p-6 text-center font-arabic">{tr("جاري التحميل...")}</div>;
    const summary = isRecord(data.summary) ? data.summary : {};
    const issuesTotal = safeCount(data.issues_total) + safeCount(data.listings_without_country) + safeCount(data.users_without_country) + safeCount(summary.city_country_mismatch) + safeCount(summary.currency_country_mismatch);
    const sampleIssues = safeIssues(data.sample_issues);
    const clean = issuesTotal === 0;
    return <div className="space-y-4" data-testid="data-integrity-panel">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <IntegrityMetric testId="di-listings-count" value={data.listings_without_country} label={tr("إعلانات بدون دولة")} danger={safeCount(data.listings_without_country) > 0} />
            <IntegrityMetric testId="di-users-count" value={data.users_without_country} label={tr("مستخدمون بدون دولة")} danger={safeCount(data.users_without_country) > 0} />
            <IntegrityMetric testId="di-city-mismatch" value={summary.city_country_mismatch} label={tr("مدينة لا تطابق الدولة")} danger={safeCount(summary.city_country_mismatch) > 0} />
            <IntegrityMetric testId="di-currency-mismatch" value={summary.currency_country_mismatch} label={tr("عملة لا تطابق الدولة")} danger={safeCount(summary.currency_country_mismatch) > 0} />
        </div>
        {clean ? <div className="bg-[var(--success)]/10 border border-[var(--success)]/40 rounded-2xl p-5 text-center font-arabic-body text-[var(--success)] font-bold" data-testid="di-clean">{tr("البيانات سليمة وفق فحص الدولة والمدينة والعملة")}{notice && <p role="status" className="text-xs font-arabic-body text-[var(--text-muted)] mt-2">{notice}</p>}{lastBatch && <button type="button" onClick={rollback} disabled={busy} data-testid="di-rollback-btn" className="bg-[var(--danger)] text-[var(--on-danger)] px-4 min-h-[48px] rounded-xl font-arabic font-bold text-sm disabled:opacity-60 mt-3">{tr("التراجع عن آخر دفعة")}</button>}</div> : <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] space-y-3"><p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("لا ينقل الإصلاح الإعلان بين الدول بالاستنتاج. يصحح العملة المحلية الواضحة فقط ويمسح المدينة المخالفة مع وضعها للمراجعة، بعد حفظ preimage قابل للتراجع.")}</p><div className="flex flex-wrap gap-2"><button type="button" onClick={preview} disabled={busy} data-testid="di-preview-btn" className="border border-[var(--border)] px-4 min-h-[48px] rounded-xl font-arabic font-bold text-sm disabled:opacity-60">{busy ? tr("جاري الفحص...") : tr("معاينة آمنة")}</button><button type="button" onClick={apply} disabled={busy || !previewed} data-testid="di-apply-btn" className="bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] px-4 min-h-[48px] rounded-xl font-arabic font-bold text-sm disabled:opacity-60">{tr("تطبيق مع حفظ نسخة سابقة")}</button>{lastBatch && <button type="button" onClick={rollback} disabled={busy} data-testid="di-rollback-btn" className="bg-[var(--danger)] text-[var(--on-danger)] px-4 min-h-[48px] rounded-xl font-arabic font-bold text-sm disabled:opacity-60">{tr("التراجع عن آخر دفعة")}</button>}</div>{notice && <p role="status" className="text-xs font-arabic-body text-[var(--text-muted)]">{notice}</p>}</div>}
        {sampleIssues.length > 0 && <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]"><div className="font-arabic font-bold mb-2 text-sm">{tr("عينة من المخالفات")}</div>{sampleIssues.map((item) => <div key={item.id} className="text-xs py-2 border-b border-[var(--border)]/40 flex justify-between gap-2"><Link to={`/listing/${encodeURIComponent(item.id)}`} target="_blank" rel="noreferrer" className="font-arabic-body text-[var(--text)] hover:text-[var(--primary-text)] truncate">{item.title || item.id}</Link><span className="font-latin text-[var(--text-muted)] text-xs">{item.issue_types.join(" • ")}</span></div>)}</div>}
    </div>;
}

function IntegrityMetric({ testId, value, label, danger }) {
    return <div className={`rounded-2xl p-4 border ${danger ? "border-[var(--danger)] bg-[var(--danger)]/5" : "border-[var(--border)] bg-[var(--surface)]"}`}><div className="font-latin font-black text-3xl text-[var(--text)]" data-testid={testId}>{safeCount(value)}</div><div className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{label}</div></div>;
}


