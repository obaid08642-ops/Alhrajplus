import { useState, useEffect, useCallback, useRef } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { Icon } from "../../components/ui";
import AdminLoadError from "@/components/admin/AdminLoadError";

// Rows are server-controlled: a null row or an object-valued field used to
// crash the panel (React cannot render objects) and unbounded/bidi text
// could break the layout. Copy is string-only, bounded, control/bidi
// stripped; at most 200 rows render however many the server returns.
const cleanText = (v, max) => (typeof v === "string" || (typeof v === "number" && Number.isFinite(v))
    ? String(v).replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").trim().slice(0, max)
    : "");
const safeRows = (v) => (Array.isArray(v)
    ? v.filter((r) => r && typeof r === "object" && !Array.isArray(r)).slice(0, 200)
    : []);
const rowKey = (r, i) => {
    const id = cleanText(r.id, 128);
    return id && !/\s/.test(id) ? `${id}-${i}` : `row-${i}`;
};

export default function AdminBuyRequestsPanel() {
    const [rows, setRows] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState("");
    const seq = useRef(0);
    const load = useCallback(async () => {
        // Double-tap / overlapping refreshes: only the newest request may
        // write state, so a slow stale response cannot overwrite fresh rows.
        const ticket = ++seq.current;
        setLoading(true); setLoadError("");
        try {
            const r = await api.get("/buy-requests", { params: { limit: 200 } });
            if (seq.current === ticket) setRows(safeRows(r && typeof r === "object" ? r.data : null));
        } catch (e) {
            if (seq.current === ticket) { setRows([]); setLoadError(cleanText(e?.response?.data?.detail, 300) || tr("تعذر تحميل البيانات")); }
        } finally {
            if (seq.current === ticket) setLoading(false);
        }
    }, []);
    useEffect(() => {
        load();
        return () => { seq.current += 1; };
    }, [load]);
    return (
        <div className="space-y-3" data-testid="admin-buy-requests-panel">
            <div className="flex items-center justify-between">
                <div>
                    <h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("طلبات الشراء")}</h2>
                    <p className="text-xs text-[var(--text-muted)]">{tr("طلبات حقيقية مرتبطة بالدولة والفئة والميزانية")}</p>
                </div>
                <button type="button" onClick={load} disabled={loading} aria-busy={loading} className="min-h-[48px] min-w-[48px] inline-flex items-center justify-center p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]" aria-label={tr("تحديث")}>
                    <Icon name="refresh" aria-hidden="true" className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
                </button>
            </div>
            {loadError && !loading && <AdminLoadError message={loadError} onRetry={load} testId="buy-requests-load-error" />}
            <div className="grid gap-3">
                {!loading && !loadError && rows.length === 0 && (
                    <div className="p-8 text-center text-[var(--text-muted)] bg-[var(--surface)] border border-[var(--border)] rounded-2xl">{tr("لا توجد بيانات بعد")}</div>
                )}
                {rows.map((r, i) => (
                    <article key={rowKey(r, i)} className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)]">
                        <div className="flex justify-between gap-3">
                            <h3 className="font-arabic font-bold text-[var(--text)] break-words min-w-0">{cleanText(r.title, 200) || "—"}</h3>
                            <span className="text-xs text-[var(--primary-text)] shrink-0">{cleanText(r.status, 64)}</span>
                        </div>
                        <p className="text-sm text-[var(--text-muted)] mt-1 break-words">{cleanText(r.description, 1000)}</p>
                        <div className="text-xs text-[var(--text-muted)] mt-2 break-words">
                            {cleanText(r.country_code, 16)} · {cleanText(r.city, 120) || "—"} · {cleanText(r.category, 120)}
                        </div>
                    </article>
                ))}
            </div>
        </div>
    );
}
