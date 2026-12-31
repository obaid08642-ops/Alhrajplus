import { useState, useEffect, useRef, useCallback } from "react";
import { Link } from "react-router-dom";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { Icon } from "../../components/ui";
import RejectListingForm from "@/components/admin/RejectListingForm";
import { confirmDialog } from "@/lib/appDialog";
import AdminLoadError from "@/components/admin/AdminLoadError";

const cleanText = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").slice(0, max) : "");
const safeId = (v) => {
    if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
    const s = cleanText(v, 128).trim();
    return s && !/[\s/\\]/.test(s) ? s : "";
};
const safeImage = (v) => {
    const s = cleanText(Array.isArray(v) ? v[0] : "", 2048).trim();
    return /^(https?:\/\/|\/)/i.test(s) ? s : "";
};
const safeFlags = (v) => {
    if (!Array.isArray(v)) return [];
    const seen = new Set(); const out = [];
    for (const c of v) {
        const code = cleanText(c, 160).trim();
        if (!code || seen.has(code)) continue;
        seen.add(code); out.push(code);
        if (out.length >= 20) break;
    }
    return out;
};
const safeItems = (v) => {
    if (!Array.isArray(v)) return [];
    const seen = new Set(); const out = [];
    for (const l of v) {
        if (!l || typeof l !== "object" || Array.isArray(l)) continue;
        const id = safeId(l.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, title: cleanText(l.title, 300), description: cleanText(l.description, 1000), image: safeImage(l.images), flags: safeFlags(l.moderation_flags) });
        if (out.length >= 200) break;
    }
    return out;
};
const safeDetail = (err) => cleanText(err?.response?.data?.detail, 300).trim();

export default function ModerationPanel({ country = "ALL" }) {
    const cc = /^[A-Z]{2}$/.test(country || "") ? country : "";
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [rejecting, setRejecting] = useState(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const loadSeq = useRef(0);

    // Map moderation flag codes to human-readable Arabic labels.
    // Codes match the backend `detect_moderation_flags()` output.
    const FLAG_LABELS = {
        phone_spam: tr("رقم هاتف ضمن النص"),
        offsite_contact: tr("طلب تواصل خارج التطبيق (WhatsApp/Telegram)"),
        external_link: tr("رابط خارجي"),
        bank_request: tr("طلب تحويل بنكي / IBAN"),
    };
    const flagLabel = (code) => {
        const c = cleanText(code, 160).trim();
        if (c.startsWith("banned_word:")) return tr("كلمة محظورة: ") + cleanText(c.slice("banned_word:".length), 60);
        return FLAG_LABELS[c] || c;
    };

    const [loadError, setLoadError] = useState("");
    const reload = useCallback(() => {
        const seq = ++loadSeq.current;
        setLoading(true); setLoadError("");
        api.get("/admin/listings/pending", cc ? { params: { country_code: cc } } : undefined)
            .then(({ data }) => { if (seq === loadSeq.current) setItems(safeItems(data)); })
            .catch((e) => { if (seq === loadSeq.current) { setItems([]); setLoadError(safeDetail(e) || tr("تعذر تحميل البيانات")); } })
            .finally(() => { if (seq === loadSeq.current) setLoading(false); });
    }, [cc]);
    useEffect(() => { reload(); return () => { loadSeq.current += 1; }; }, [reload]);

    const approve = async (id) => {
        const safe = safeId(id);
        if (!safe || busyRef.current) return;
        busyRef.current = true; setBusy(true);
        try { await api.post(`/admin/listings/${encodeURIComponent(safe)}/approve`); reload(); }
        catch (e) { setError(safeDetail(e) || tr("تعذر تنفيذ الإجراء")); }
        finally { busyRef.current = false; setBusy(false); }
    };
    const del = async (id) => {
        const safe = safeId(id);
        if (!safe || busyRef.current) return;
        let ok = false;
        try { ok = await confirmDialog(tr("هل تريد حذف هذا الإعلان نهائياً؟")); } catch (_) { return; }
        if (!ok || busyRef.current) return;
        busyRef.current = true; setBusy(true);
        try { await api.delete(`/admin/listings/${encodeURIComponent(safe)}`); reload(); }
        catch (e) { setError(safeDetail(e) || tr("تعذر تنفيذ الإجراء")); }
        finally { busyRef.current = false; setBusy(false); }
    };

    if (loading) return <div className="p-8 text-center font-arabic text-[var(--text-muted)]">{tr("جاري التحميل...")}</div>;
    if (loadError) return <AdminLoadError message={loadError} onRetry={reload} testId="moderation-load-error" />;
    if (items.length === 0) return (
        <div className="space-y-3">
            {error && <p className="text-sm font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
            <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)] text-[var(--text-muted)] font-arabic-body" data-testid="moderation-empty">{tr("لا توجد إعلانات بانتظار المراجعة")}</div>
        </div>
    );

    return (
        <div className="space-y-3" data-testid="moderation-list">
            {error && <p className="text-sm font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
            {items.map((l) => (
                <div key={l.id} className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] flex flex-col sm:flex-row sm:flex-wrap gap-3 items-start sm:items-center">
                    {l.image && <img src={l.image} alt={l.title} loading="lazy" decoding="async" width={80} height={80} className="w-20 h-20 rounded-xl object-cover shrink-0" />}
                    <div className="flex-1 min-w-0">
                        <Link to={`/listing/${encodeURIComponent(l.id)}`} target="_blank" rel="noreferrer" className="font-arabic font-bold text-sm text-[var(--text)] hover:text-[var(--primary-text)] block break-words">{l.title}</Link>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body line-clamp-2 break-words">{l.description}</p>
                        {l.flags.length > 0 && (
                            <div className="flex flex-wrap gap-1 mt-2" data-testid={`flags-${l.id}`}>
                                {l.flags.map((c) => (
                                    <span key={c} className="inline-flex items-center gap-1 bg-[var(--danger)]/10 text-[var(--danger)] border border-[var(--danger)]/30 text-xs font-arabic-body font-bold px-2 py-0.5 rounded-full break-words">
                                        <Icon name="flag" className="w-2.5 h-2.5" /> {flagLabel(c)}
                                    </span>
                                ))}
                            </div>
                        )}
                    </div>
                    <div className="flex gap-2 shrink-0 flex-wrap">
                        <button type="button" disabled={busy} data-testid={`approve-${l.id}`} onClick={() => approve(l.id)} className="min-h-[48px] bg-[var(--success)] text-[var(--on-success)] px-3 py-1.5 rounded-full text-xs font-bold flex items-center gap-1 disabled:opacity-50"><Icon name="check" className="w-3.5 h-3.5" />{tr("موافقة")}</button>
                        <button type="button" disabled={busy} data-testid={`reject-${l.id}`} onClick={() => setRejecting(rejecting === l.id ? null : l.id)} className="min-h-[48px] bg-[var(--warning)] text-[var(--on-warning)] px-3 py-1.5 rounded-full text-xs font-bold flex items-center gap-1 disabled:opacity-50"><Icon name="close" className="w-3.5 h-3.5" />{tr("رفض")}</button>
                        <button type="button" disabled={busy} data-testid={`delete-${l.id}`} onClick={() => del(l.id)} className="min-h-[48px] bg-[var(--danger)] text-[var(--on-danger)] px-3 py-1.5 rounded-full text-xs font-bold flex items-center gap-1 disabled:opacity-50"><Icon name="trash" className="w-3.5 h-3.5" />{tr("حذف")}</button>
                    </div>
                    {rejecting === l.id && (
                        <RejectListingForm listingId={l.id}
                            onCancel={() => setRejecting(null)}
                            onDone={() => { setRejecting(null); reload(); }} />
                    )}
                </div>
            ))}
        </div>
    );
}

// Full listings browser — uses GET /admin/listings with filters.
