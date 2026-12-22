import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { Flag, Trash2, Check, X } from "lucide-react";
import RejectListingForm from "@/components/admin/RejectListingForm";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

export default function ModerationPanel() {
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [rejecting, setRejecting] = useState(null);
    const [error, setError] = useState("");

    // Map moderation flag codes to human-readable Arabic labels.
    // Codes match the backend `detect_moderation_flags()` output.
    const FLAG_LABELS = {
        phone_spam: tr("رقم هاتف ضمن النص"),
        offsite_contact: tr("طلب تواصل خارج التطبيق (WhatsApp/Telegram)"),
        external_link: tr("رابط خارجي"),
        bank_request: tr("طلب تحويل بنكي / IBAN"),
    };
    const flagLabel = (code) => {
        if (code?.startsWith("banned_word:")) return tr("كلمة محظورة: ") + code.split(":", 1)[1];
        return FLAG_LABELS[code] || code;
    };

    const reload = () => {
        setLoading(true);
        api.get("/admin/listings/pending")
            .then(({ data }) => setItems(data || []))
            .catch(() => setItems([]))
            .finally(() => setLoading(false));
    };
    useEffect(() => { reload(); }, []);

    const approve = async (id) => {
        try { await api.post(`/admin/listings/${id}/approve`); reload(); }
        catch (e) { setError(e.response?.data?.detail || tr("تعذر تنفيذ الإجراء")); }
    };
    const del = async (id) => {
        if (!await confirmDialog(tr("هل تريد حذف هذا الإعلان نهائياً؟"))) return;
        try { await api.delete(`/admin/listings/${id}`); reload(); }
        catch (e) { setError(e.response?.data?.detail || tr("تعذر تنفيذ الإجراء")); }
    };

    if (loading) return <div className="p-8 text-center font-arabic text-[var(--text-muted)]">{tr("جاري التحميل...")}</div>;
    if (items.length === 0) return <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)] text-[var(--text-muted)] font-arabic-body" data-testid="moderation-empty">{tr("لا توجد إعلانات بانتظار المراجعة")}</div>;

    return (
        <div className="space-y-3" data-testid="moderation-list">
            {error && <p className="text-sm font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
            {items.map((l) => (
                <div key={l.id} className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] flex flex-col sm:flex-row sm:flex-wrap gap-3 items-start sm:items-center">
                    {l.images?.[0] && <img src={l.images[0]} alt={l.title || ""} loading="lazy" decoding="async" width={80} height={80} className="w-20 h-20 rounded-xl object-cover shrink-0" />}
                    <div className="flex-1 min-w-0">
                        <Link to={`/listing/${l.id}`} target="_blank" rel="noreferrer" className="font-arabic font-bold text-sm text-[var(--text)] hover:text-[var(--primary)] block">{l.title}</Link>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body line-clamp-2">{l.description}</p>
                        {l.moderation_flags?.length > 0 && (
                            <div className="flex flex-wrap gap-1 mt-2" data-testid={`flags-${l.id}`}>
                                {l.moderation_flags.map((c) => (
                                    <span key={c} className="inline-flex items-center gap-1 bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/30 text-[10px] font-arabic-body font-bold px-2 py-0.5 rounded-full">
                                        <Flag className="w-2.5 h-2.5" /> {flagLabel(c)}
                                    </span>
                                ))}
                            </div>
                        )}
                    </div>
                    <div className="flex gap-2 shrink-0">
                        <button data-testid={`approve-${l.id}`} onClick={() => approve(l.id)} className="bg-[var(--success)] text-white px-3 py-1.5 rounded-full text-xs font-bold flex items-center gap-1"><Check className="w-3 h-3" />{tr("موافقة")}</button>
                        <button data-testid={`reject-${l.id}`} onClick={() => setRejecting(rejecting === l.id ? null : l.id)} className="bg-[var(--warning)] text-white px-3 py-1.5 rounded-full text-xs font-bold flex items-center gap-1"><X className="w-3 h-3" />{tr("رفض")}</button>
                        <button data-testid={`delete-${l.id}`} onClick={() => del(l.id)} className="bg-[var(--danger)] text-white px-3 py-1.5 rounded-full text-xs font-bold flex items-center gap-1"><Trash2 className="w-3 h-3" />{tr("حذف")}</button>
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
