import { useState, useEffect, useCallback, useRef } from "react";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { ShieldCheck, ShieldOff, UserPlus } from "lucide-react";
import { confirmDialog } from "@/lib/appDialog";
import { PERMISSION_MATRIX, toCsv, downloadCsv, normalizeAdminSearch } from "@/lib/adminCrm";

const cleanText = (v, max) => (typeof v === "string"
    ? v.replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "").slice(0, max)
    : "");
const safeId = (v) => {
    const s = typeof v === "number" && Number.isFinite(v) ? String(v)
        : typeof v === "string" ? v.trim().slice(0, 64) : "";
    return /^[\w-]+$/.test(s) ? s : "";
};
const safeAdmins = (data) => {
    const rows = data && typeof data === "object" && Array.isArray(data.admins)
        ? data.admins : [];
    const seen = new Set();
    const out = [];
    for (const row of rows.slice(0, 200)) {
        if (!row || typeof row !== "object" || Array.isArray(row)) continue;
        const id = safeId(row.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({
            id,
            name: cleanText(row.name, 120),
            email: cleanText(row.email, 254),
            mfa_enabled: row.mfa_enabled === true,
        });
    }
    return out;
};
const safeError = (e) => {
    const detail = e && e.response && e.response.data ? e.response.data.detail : undefined;
    try { return cleanText(formatApiError(detail), 300); } catch (_) { return ""; }
};

export default function TeamPanel() {
    const [admins, setAdmins] = useState(null);
    const [email, setEmail] = useState("");
    const [msg, setMsg] = useState("");
    const [query, setQuery] = useState("");
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const loadSeq = useRef(0);

    const load = useCallback(() => {
        const seq = ++loadSeq.current;
        api.get("/admin/team")
            .then(({ data }) => { if (loadSeq.current === seq) setAdmins(safeAdmins(data)); })
            .catch(() => { if (loadSeq.current === seq) setAdmins([]); });
    }, []);
    useEffect(() => { load(); return () => { loadSeq.current += 1; }; }, [load]);

    const revoke = async (a) => {
        if (busyRef.current || !a || !safeId(a.id)) return;
        let confirmed = false;
        try {
            confirmed = await confirmDialog(`${tr("إزالة صلاحية الأدمن عن")} ${cleanText(a.email, 254)}؟`);
        } catch (_) { return; }
        if (!confirmed || busyRef.current) return;
        busyRef.current = true;
        setBusy(true); setMsg("");
        try {
            await api.post(`/admin/team/${encodeURIComponent(safeId(a.id))}/role`, { role: "user" });
            setMsg(tr("تمت إزالة الصلاحية"));
            load();
        } catch (e) {
            setMsg(safeError(e) || tr("تعذر إزالة الصلاحية"));
        } finally { busyRef.current = false; setBusy(false); }
    };

    const grant = async () => {
        const cleanEmail = cleanText(email, 254).trim();
        if (!cleanEmail || busyRef.current) return;
        busyRef.current = true;
        setBusy(true); setMsg("");
        try {
            await api.post("/admin/team/grant-by-email", { email: cleanEmail });
            setMsg(tr("تم منح صلاحية الأدمن"));
            setEmail("");
            load();
        } catch (e) {
            setMsg(safeError(e) || tr("تعذر منح الصلاحية"));
        } finally { busyRef.current = false; setBusy(false); }
    };

    if (!admins) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;

    const visible = admins.filter((a) => !query || normalizeAdminSearch(`${a.name} ${a.email}`).includes(normalizeAdminSearch(query)));
    const noMfa = admins.filter((a) => !a.mfa_enabled).length;
    return (
        <div className="space-y-4" data-testid="team-panel">
            <div className="flex flex-wrap items-center gap-2">
                <input aria-label={tr("بحث في الفريق")} data-testid="team-filter" value={query} onChange={(e) => setQuery(cleanText(e.target.value, 80))} placeholder={tr("بحث بالاسم أو البريد...")} className="flex-1 min-w-[220px] min-h-[48px] bg-[var(--surface)] border border-[var(--border)] rounded-xl px-3 text-sm font-arabic-body text-[var(--text)]" />
                <button type="button" data-testid="team-export-csv" onClick={() => downloadCsv("admin-team.csv", toCsv(["id", "name", "email", "mfa_enabled"], visible.map((a) => [a.id, a.name, a.email, a.mfa_enabled ? 1 : 0])))} className="min-h-[48px] px-3 rounded-xl text-xs font-arabic font-bold bg-[var(--surface)] border border-[var(--border)] text-[var(--text)]">CSV</button>
            </div>
            {noMfa > 0 && <div role="alert" className="bg-red-500/10 border border-red-500/30 rounded-2xl px-4 py-3 text-sm font-arabic font-bold text-red-500" data-testid="team-mfa-warning">{noMfa} {tr("أدمن بدون تحقق بخطوتين — فعّلوه قبل أي إجراء حساس.")}</div>}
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
                        {visible.map((a) => (
                            <tr key={a.id} className="border-t border-[var(--border)]">
                                <td className="p-3 font-arabic font-bold text-[var(--text)]">{a.name || "—"}</td>
                                <td className="p-3 font-latin text-xs">{a.email || "—"}</td>
                                <td className="p-3">{a.mfa_enabled
                                    ? <span className="inline-flex items-center gap-1 text-emerald-600 text-xs font-bold"><ShieldCheck aria-hidden="true" className="w-4 h-4" />{tr("مفعّلة")}</span>
                                    : <span className="inline-flex items-center gap-1 text-[var(--danger)] text-xs font-bold"><ShieldOff aria-hidden="true" className="w-4 h-4" />{tr("غير مفعّلة")}</span>}</td>
                                <td className="p-3"><button type="button" data-testid={`revoke-${a.id}`} onClick={() => revoke(a)} disabled={busy} aria-busy={busy} className="min-h-[48px] bg-[var(--danger)] text-white px-4 py-2 rounded-full text-xs font-bold disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[var(--primary)]">{tr("إزالة الصلاحية")}</button></td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-x-auto" data-testid="permission-matrix">
                <div className="px-4 py-3 border-b border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">{tr("مصفوفة الصلاحيات المفعّلة حاليًا")}</div>
                <table className="w-full text-sm font-arabic-body">
                    <thead className="bg-[var(--surface-elevated)]"><tr>
                        <th className="text-start p-3 font-arabic">{tr("القدرة")}</th>
                        <th className="p-3 font-arabic">Admin</th><th className="p-3 font-arabic">{tr("مستخدم")}</th>
                    </tr></thead>
                    <tbody>{PERMISSION_MATRIX.map((r) => (
                        <tr key={r.capability} className="border-t border-[var(--border)]">
                            <td className="p-3 text-[var(--text)]">{tr(r.capability)}</td>
                            <td className="p-3 text-center">{r.admin ? "✓" : "—"}</td>
                            <td className="p-3 text-center">{r.user ? "✓" : "—"}</td>
                        </tr>
                    ))}</tbody>
                </table>
                <p className="px-4 py-3 text-[11px] font-arabic-body text-[var(--text-muted)]">{tr("الأدوار الحالية في الخادم: أدمن/مستخدم فقط. أدوار أدق (مشرف/دعم/عرض فقط) تحتاج تغييرًا في الخادم ولا تُدّعى هنا قبل تنفيذها.")}</p>
            </div>

            <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4">
                <div className="font-arabic font-bold text-sm text-[var(--text)] mb-2 flex items-center gap-2"><UserPlus aria-hidden="true" className="w-4 h-4" />{tr("منح صلاحية أدمن")}</div>
                <div className="flex gap-2 flex-wrap">
                    <input type="email" maxLength={254} aria-label={tr("البريد الإلكتروني")} value={email} onChange={(e) => setEmail(cleanText(e.target.value, 254))} placeholder="email@example.com" dir="ltr" className="flex-1 min-w-[220px] min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 font-latin text-sm focus-visible:ring-2 focus-visible:ring-[var(--primary)]" />
                    <button type="button" data-testid="grant-admin-btn" onClick={grant} disabled={busy || !email.trim()} aria-busy={busy} className="min-h-[48px] bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-xl font-arabic font-bold text-sm disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[var(--primary)]">{tr("منح الصلاحية")}</button>
                </div>
                <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-2">{tr("كل عمليات المنح والإزالة تُسجل في سجل إجراءات الإدارة، ولا يمكن إزالة آخر أدمن أو إزالة صلاحيتك بنفسك.")}</p>
                {msg && <div role="status" className="text-xs font-arabic-body text-[var(--text-muted)] mt-2">{msg}</div>}
            </div>
        </div>
    );
}
