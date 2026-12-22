import { useState, useEffect, useCallback } from "react";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { ShieldCheck, ShieldOff, UserPlus } from "lucide-react";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

export default function TeamPanel() {
    const [admins, setAdmins] = useState(null);
    const [email, setEmail] = useState("");
    const [msg, setMsg] = useState("");
    const [busy, setBusy] = useState(false);

    const load = useCallback(() => {
        api.get("/admin/team").then(({ data }) => setAdmins(data.admins || [])).catch(() => setAdmins([]));
    }, []);
    useEffect(() => { load(); }, [load]);

    const revoke = async (a) => {
        if (!await confirmDialog(`${tr("إزالة صلاحية الأدمن عن")} ${a.email}؟`)) return;
        setBusy(true); setMsg("");
        try {
            await api.post(`/admin/team/${a.id}/role`, { role: "user" });
            setMsg(tr("تمت إزالة الصلاحية"));
            load();
        } catch (e) {
            setMsg(formatApiError(e.response?.data?.detail) || tr("تعذر إزالة الصلاحية"));
        } finally { setBusy(false); }
    };

    const grant = async () => {
        if (!email.trim()) return;
        setBusy(true); setMsg("");
        try {
            await api.post("/admin/team/grant-by-email", { email: email.trim() });
            setMsg(tr("تم منح صلاحية الأدمن"));
            setEmail("");
            load();
        } catch (e) {
            setMsg(formatApiError(e.response?.data?.detail) || tr("تعذر منح الصلاحية"));
        } finally { setBusy(false); }
    };

    if (!admins) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;

    return (
        <div className="space-y-4" data-testid="team-panel">
            <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-x-auto">
                <table className="w-full text-sm font-arabic-body">
                    <thead className="bg-[var(--surface-elevated)]">
                        <tr>
                            <th className="text-start p-3 font-arabic">{tr("الاسم")}</th>
                            <th className="text-start p-3 font-arabic">{tr("البريد الإلكتروني")}</th>
                            <th className="text-start p-3 font-arabic">{tr("التحقق بخطوتين")}</th>
                            <th className="text-start p-3 font-arabic">{tr("إجراء")}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {admins.map((a) => (
                            <tr key={a.id} className="border-t border-[var(--border)]">
                                <td className="p-3 font-arabic font-bold text-[var(--text)]">{a.name || "—"}</td>
                                <td className="p-3 font-latin text-xs">{a.email || "—"}</td>
                                <td className="p-3">{a.mfa_enabled
                                    ? <span className="inline-flex items-center gap-1 text-emerald-600 text-xs font-bold"><ShieldCheck className="w-4 h-4" />{tr("مفعّلة")}</span>
                                    : <span className="inline-flex items-center gap-1 text-[var(--danger)] text-xs font-bold"><ShieldOff className="w-4 h-4" />{tr("غير مفعّلة")}</span>}</td>
                                <td className="p-3"><button data-testid={`revoke-${a.id}`} onClick={() => revoke(a)} disabled={busy} className="bg-[var(--danger)] text-white px-3 py-1.5 rounded-full text-xs font-bold disabled:opacity-50">{tr("إزالة الصلاحية")}</button></td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4">
                <div className="font-arabic font-bold text-sm text-[var(--text)] mb-2 flex items-center gap-2"><UserPlus className="w-4 h-4" />{tr("منح صلاحية أدمن")}</div>
                <div className="flex gap-2 flex-wrap">
                    <input aria-label={tr("البريد الإلكتروني")} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="email@example.com" dir="ltr" className="flex-1 min-w-[220px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 font-latin text-sm" />
                    <button data-testid="grant-admin-btn" onClick={grant} disabled={busy || !email.trim()} className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-xl font-arabic font-bold text-sm disabled:opacity-50">{tr("منح الصلاحية")}</button>
                </div>
                <p className="text-[11px] text-[var(--text-muted)] font-arabic-body mt-2">{tr("كل عمليات المنح والإزالة تُسجل في سجل إجراءات الإدارة، ولا يمكن إزالة آخر أدمن أو إزالة صلاحيتك بنفسك.")}</p>
                {msg && <div role="status" className="text-xs font-arabic-body text-[var(--text-muted)] mt-2">{msg}</div>}
            </div>
        </div>
    );
}
