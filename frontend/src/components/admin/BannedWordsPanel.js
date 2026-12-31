import { useState, useEffect, useRef } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { toast } from "sonner";
import { Icon } from "../../components/ui";
import { confirmDialog } from "@/lib/appDialog";
import AdminLoadError from "@/components/admin/AdminLoadError";

const cleanText = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").slice(0, max) : "");
const safeItems = (v) => {
    if (!Array.isArray(v)) return [];
    const seen = new Set(); const out = [];
    for (const it of v) {
        if (!it || typeof it !== "object" || Array.isArray(it)) continue;
        const word = cleanText(it.word, 60).trim();
        if (!word || seen.has(word)) continue;
        seen.add(word);
        out.push({ word, source: it.source === "admin" ? "admin" : "default" });
        if (out.length >= 500) break;
    }
    return out;
};
const safeActiveCount = (v) => (Array.isArray(v) ? Math.min(v.length, 100000) : 0);
const safeDetail = (err) => cleanText(err?.response?.data?.detail, 300).trim();

export default function BannedWordsPanel() {
    const [items, setItems] = useState([]);
    const [activeCount, setActiveCount] = useState(0);
    const [filter, setFilter] = useState("");
    const [newWord, setNewWord] = useState("");
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState("");
    const busyRef = useRef(false);
    const loadSeq = useRef(0);

    const load = async () => {
        const seq = ++loadSeq.current;
        setLoading(true); setLoadError("");
        try {
            const { data } = await api.get("/admin/banned-words");
            if (seq !== loadSeq.current) return;
            const rec = data && typeof data === "object" && !Array.isArray(data) ? data : {};
            setItems(safeItems(rec.items));
            setActiveCount(safeActiveCount(rec.active));
        } catch (e) {
            if (seq !== loadSeq.current) return;
            setItems([]); setActiveCount(0);
            setLoadError(safeDetail(e) || tr("تعذر تحميل البيانات"));
        } finally { if (seq === loadSeq.current) setLoading(false); }
    };
    useEffect(() => { load(); return () => { loadSeq.current += 1; }; }, []);

    const add = async (e) => {
        e?.preventDefault();
        const w = cleanText(newWord, 60).trim();
        if (!w || busyRef.current) return;
        busyRef.current = true; setBusy(true);
        try {
            await api.post("/admin/banned-words", { word: w });
            setNewWord("");
            await load();
        } catch (err) {
            toast.error(safeDetail(err) || tr("تعذرت الإضافة"));
        } finally { busyRef.current = false; setBusy(false); }
    };

    const remove = async (word) => {
        const w = cleanText(word, 60).trim();
        if (!w || busyRef.current) return;
        let ok = false;
        try { ok = await confirmDialog(`${tr("حذف الكلمة")}: ${w}؟`); } catch (_) { return; }
        if (!ok || busyRef.current) return;
        busyRef.current = true; setBusy(true);
        try {
            await api.delete(`/admin/banned-words/${encodeURIComponent(w)}`);
            await load();
        } catch (err) { toast.error(safeDetail(err) || tr("تعذر تنفيذ الإجراء")); }
        finally { busyRef.current = false; setBusy(false); }
    };

    const needle = cleanText(filter, 60).toLowerCase();
    const filtered = needle ? items.filter((it) => it.word.toLowerCase().includes(needle)) : items;

    return (
        <div className="space-y-3" data-testid="banned-words-panel">
            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                <div className="flex items-center justify-between mb-3">
                    <div>
                        <h3 className="font-arabic font-black text-lg text-[var(--text)] flex items-center gap-2">
                            <Icon name="flag" className="w-4 h-4 text-[var(--danger)]" /> {tr("الكلمات المحظورة")}
                        </h3>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-0.5">
                            {tr("أي إعلان يحتوي هذه الكلمات يُحفَظ كـ «بانتظار المراجعة» تلقائياً")}
                        </p>
                    </div>
                    <div className="bg-[var(--primary)]/10 text-[var(--primary-text)] rounded-full px-3 py-1 text-xs font-bold font-latin">{activeCount} {tr("نشطة")}</div>
                </div>
                <form onSubmit={add} className="flex gap-2 mb-3">
                    <input aria-label={tr("أضف كلمة محظورة جديدة...")} data-testid="bw-new" placeholder={tr("أضف كلمة محظورة جديدة...")} value={newWord} onChange={(e) => setNewWord(cleanText(e.target.value, 60))} maxLength={60} className="flex-1 min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm font-arabic-body" />
                    <button type="submit" disabled={busy || !newWord.trim()} data-testid="bw-add-btn" className="min-h-[48px] bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-xl text-sm font-arabic font-bold disabled:opacity-50">{tr("إضافة")}</button>
                </form>
                <input aria-label={tr("بحث في القائمة...")} data-testid="bw-filter" placeholder={tr("بحث في القائمة...")} value={filter} onChange={(e) => setFilter(cleanText(e.target.value, 60))} maxLength={60} className="w-full min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm font-arabic-body" />
            </div>

            {loadError && !loading ? (
                <AdminLoadError message={loadError} onRetry={load} testId="banned-words-load-error" />
            ) : loading ? (
                <div className="text-center font-arabic text-[var(--text-muted)] p-6">{tr("جاري التحميل...")}</div>
            ) : (
                <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden">
                    <div className="grid grid-cols-12 gap-2 px-3 py-2 text-xs font-arabic font-bold text-[var(--text-muted)] border-b border-[var(--border)] bg-[var(--surface-elevated)]">
                        <div className="col-span-7">{tr("الكلمة")}</div>
                        <div className="col-span-3">{tr("المصدر")}</div>
                        <div className="col-span-2 text-center">{tr("إجراء")}</div>
                    </div>
                    {filtered.length === 0 ? (
                        <div className="p-6 text-center text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد نتائج")}</div>
                    ) : filtered.map((it) => (
                        <div key={it.word} data-testid={`bw-row-${it.word}`} className="grid grid-cols-12 gap-2 px-3 py-2 text-xs border-b border-[var(--border)]/40 items-center">
                            <div className="col-span-7 font-arabic font-bold text-[var(--text)] break-words">{it.word}</div>
                            <div className="col-span-3">
                                <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-bold ${it.source === "admin" ? "bg-[var(--primary)]/15 text-[var(--primary-text)]" : "bg-[var(--surface-elevated)] text-[var(--text-muted)]"}`}>
                                    {it.source === "admin" ? tr("أدمن") : tr("افتراضية")}
                                </span>
                            </div>
                            <div className="col-span-2 text-center">
                                <button type="button" aria-label={tr("حذف الكلمة")} data-testid={`bw-del-${it.word}`} onClick={() => remove(it.word)} disabled={busy} className="min-w-[48px] min-h-[48px] inline-flex items-center justify-center text-[var(--danger)] hover:bg-[var(--danger)]/10 p-1.5 rounded-full disabled:opacity-50"><Icon name="trash" className="w-3.5 h-3.5" /></button>
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
