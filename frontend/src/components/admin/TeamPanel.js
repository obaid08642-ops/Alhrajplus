import { useState, useEffect, useCallback, useRef } from "react";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { Check, ShieldCheck, ShieldOff, UserPlus } from "lucide-react";
import { confirmDialog, promptDialog } from "@/lib/appDialog";
import { PERMISSION_MATRIX, toCsv, downloadCsv, normalizeAdminSearch } from "@/lib/adminCrm";
import AdminLoadError from "@/components/admin/AdminLoadError";

// S07 RBAC team panel. The server requires an explicit role on both
// grant-by-email and role change (role_invalid otherwise) and audits
// the reason; the old grant sent no role and always failed. Every
// grant / role change / revoke now needs a written reason AND an
// explicit confirmation naming the target and the new role before
// any API call is made.

const ROLES = ["user", "moderator", "admin"];
const ROLE_LABELS = {
    user: "مستخدم", // i18n-data: tr() key
    moderator: "مشرف", // i18n-data: tr() key
    admin: "أدمن", // i18n-data: tr() key
};

const cleanText = (v, max) => (typeof v === "string"
    ? v.replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "").slice(0, max)
    : "");
const safeId = (v) => {
    const s = typeof v === "number" && Number.isFinite(v) ? String(v)
        : typeof v === "string" ? v.trim().slice(0, 64) : "";
    return /^[\w-]+$/.test(s) ? s : "";
};
const safeCountryParam = (v) => {
    const c = typeof v === "string" ? v.trim().toUpperCase() : "";
    return /^[A-Z]{2}$/.test(c) ? c : "";
};
// Server rows: items = moderator+admin staff, admins = admin subset;
// fields are display_name/role/status (email and mfa_enabled may be
// absent). Absent MFA state is "unknown", never claimed disabled.
const safeTeam = (data) => {
    const rows = data && typeof data === "object"
        ? (Array.isArray(data.items) ? data.items
            : Array.isArray(data.admins) ? data.admins : [])
        : [];
    const seen = new Set();
    const out = [];
    for (const row of rows.slice(0, 200)) {
        if (!row || typeof row !== "object" || Array.isArray(row)) continue;
        const id = safeId(row.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({
            id,
            name: cleanText(row.display_name || row.name, 120),
            email: cleanText(row.email, 254),
            role: ROLES.includes(row.role) ? row.role : "admin",
            mfa_enabled: typeof row.mfa_enabled === "boolean" ? row.mfa_enabled : null,
        });
    }
    return out;
};
const safeError = (e) => {
    const detail = e && e.response && e.response.data ? e.response.data.detail : undefined;
    try { return cleanText(formatApiError(detail), 300); } catch (_) { return ""; }
};

export default function TeamPanel({ country = "ALL" }) {
    const [team, setTeam] = useState(null);
    const [loadError, setLoadError] = useState("");
    const [email, setEmail] = useState("");
    const [grantRole, setGrantRole] = useState("moderator");
    const [grantReason, setGrantReason] = useState("");
    const [pendingRoles, setPendingRoles] = useState({});
    const [msg, setMsg] = useState("");
    const [query, setQuery] = useState("");
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const loadSeq = useRef(0);
    const cc = safeCountryParam(country);
    const scopeParams = cc ? { country_code: cc } : undefined;

    const load = useCallback(() => {
        const seq = ++loadSeq.current;
        setLoadError("");
        api.get("/admin/team", scopeParams ? { params: scopeParams } : undefined)
            .then(({ data }) => {
                if (loadSeq.current !== seq) return;
                setTeam(safeTeam(data));
                setPendingRoles({});
            })
            .catch((e) => {
                if (loadSeq.current !== seq) return;
                setTeam(null);
                setLoadError(safeError(e) || tr("تعذر تحميل بيانات الفريق"));
            });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cc]);
    useEffect(() => { load(); return () => { loadSeq.current += 1; }; }, [load]);

    // Reason first (cancel aborts), then an explicit confirmation
    // naming target + new role + reason. No API call before both.
    const askReasonAndConfirm = async (targetLabel, nextRole) => {
        let reason = null;
        try {
            reason = await promptDialog(
                `${tr("سبب تغيير الدور إلى")} ${tr(ROLE_LABELS[nextRole])} — ${targetLabel}`);
        } catch (_) { return null; }
        const cleanReason = cleanText(reason, 500).trim();
        if (!cleanReason) {
            setMsg(tr("سبب تغيير الدور مطلوب ويُسجَّل في سجل الإدارة"));
            return null;
        }
        let confirmed = false;
        try {
            confirmed = await confirmDialog(
                `${tr("تأكيد تغيير دور")} ${targetLabel} ${tr("إلى")} ${tr(ROLE_LABELS[nextRole])}؟\n${tr("السبب")}: ${cleanReason}`);
        } catch (_) { return null; }
        return confirmed ? cleanReason : null;
    };

    const changeRole = async (member, nextRole) => {
        if (busyRef.current || !member || !safeId(member.id)) return;
        if (!ROLES.includes(nextRole) || nextRole === member.role) return;
        const label = member.email || member.name || member.id;
        const reason = await askReasonAndConfirm(label, nextRole);
        if (!reason || busyRef.current) return;
        busyRef.current = true;
        setBusy(true); setMsg("");
        try {
            await api.post(
                `/admin/team/${encodeURIComponent(safeId(member.id))}/role`,
                { role: nextRole, reason, confirm: true },
                scopeParams ? { params: scopeParams } : undefined);
            setMsg(tr("تم تغيير الدور"));
            load();
        } catch (e) {
            setMsg(safeError(e) || tr("تعذر تغيير الدور"));
        } finally { busyRef.current = false; setBusy(false); }
    };

    const grant = async () => {
        const cleanEmail = cleanText(email, 254).trim();
        const role = ROLES.includes(grantRole) && grantRole !== "user" ? grantRole : "";
        const reason = cleanText(grantReason, 500).trim();
        if (!cleanEmail || !role || busyRef.current) return;
        if (!reason) {
            setMsg(tr("سبب منح الصلاحية مطلوب ويُسجَّل في سجل الإدارة"));
            return;
        }
        let confirmed = false;
        try {
            confirmed = await confirmDialog(
                `${tr("تأكيد منح صلاحية")} ${tr(ROLE_LABELS[role])} ${tr("إلى")} ${cleanEmail}؟\n${tr("السبب")}: ${reason}`);
        } catch (_) { return; }
        if (!confirmed || busyRef.current) return;
        busyRef.current = true;
        setBusy(true); setMsg("");
        try {
            await api.post("/admin/team/grant-by-email",
                { email: cleanEmail, role, reason, confirm: true },
                scopeParams ? { params: scopeParams } : undefined);
            setMsg(tr("تم منح الصلاحية"));
            setEmail(""); setGrantReason("");
            load();
        } catch (e) {
            setMsg(safeError(e) || tr("تعذر منح الصلاحية"));
        } finally { busyRef.current = false; setBusy(false); }
    };

    if (loadError) {
        return (
            <div className="space-y-4" data-testid="team-panel">
                <AdminLoadError message={loadError} onRetry={load} testId="team-load-error" />
            </div>
        );
    }
    if (!team) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;

    const visible = team.filter((a) => !query || normalizeAdminSearch(`${a.name} ${a.email} ${a.role}`).includes(normalizeAdminSearch(query)));
    const noMfa = team.filter((a) => a.mfa_enabled === false).length;
    return (
        <div className="space-y-4" data-testid="team-panel">
            <div className="flex flex-wrap items-center gap-2">
                <input aria-label={tr("بحث في الفريق")} data-testid="team-filter" value={query} onChange={(e) => setQuery(cleanText(e.target.value, 80))} placeholder={tr("بحث بالاسم أو البريد...")} className="flex-1 min-w-[220px] min-h-[48px] bg-[var(--surface)] border border-[var(--border)] rounded-xl px-3 text-sm font-arabic-body text-[var(--text)]" />
                <button type="button" data-testid="team-export-csv" onClick={() => downloadCsv("admin-team.csv", toCsv(["id", "name", "email", "role", "mfa_enabled"], visible.map((a) => [a.id, a.name, a.email, a.role, a.mfa_enabled === null ? "" : a.mfa_enabled ? 1 : 0])))} className="min-h-[48px] px-3 rounded-xl text-xs font-arabic font-bold bg-[var(--surface)] border border-[var(--border)] text-[var(--text)]">CSV</button>
            </div>
            {noMfa > 0 && <div role="alert" className="bg-[var(--danger)]/10 border border-[var(--danger)]/30 rounded-2xl px-4 py-3 text-sm font-arabic font-bold text-[var(--danger)]" data-testid="team-mfa-warning">{noMfa} {tr("من الفريق بدون تحقق بخطوتين — فعّلوه قبل أي إجراء حساس.")}</div>}
            <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-x-auto">
                <table className="w-full text-sm font-arabic-body">
                    <thead className="bg-[var(--surface-elevated)]">
                        <tr>
                            <th className="text-start p-3 font-arabic">{tr("الاسم")}</th>
                            <th className="text-start p-3 font-arabic">{tr("البريد الإلكتروني")}</th>
                            <th className="text-start p-3 font-arabic">{tr("الدور")}</th>
                            <th className="text-start p-3 font-arabic">{tr("التحقق بخطوتين")}</th>
                            <th className="text-start p-3 font-arabic">{tr("إجراء")}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {visible.map((a) => {
                            const pending = ROLES.includes(pendingRoles[a.id]) ? pendingRoles[a.id] : a.role;
                            return (
                            <tr key={a.id} className="border-t border-[var(--border)]">
                                <td className="p-3 font-arabic font-bold text-[var(--text)]">{a.name || "—"}</td>
                                <td className="p-3 font-latin text-xs">{a.email || "—"}</td>
                                <td className="p-3">
                                    <select aria-label={tr("الدور")} data-testid={`team-role-${a.id}`}
                                        value={pending} disabled={busy}
                                        onChange={(e) => setPendingRoles((prev) => ({ ...prev, [a.id]: ROLES.includes(e.target.value) ? e.target.value : a.role }))}
                                        className="min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 text-sm font-arabic text-[var(--text)]">
                                        {ROLES.map((r) => <option key={r} value={r}>{tr(ROLE_LABELS[r])}</option>)}
                                    </select>
                                </td>
                                <td className="p-3">{a.mfa_enabled === null
                                    ? <span className="text-xs font-arabic-body text-[var(--text-muted)]">{tr("غير معروف من الخادم")}</span>
                                    : a.mfa_enabled
                                    ? <span className="inline-flex items-center gap-1 text-[var(--success)] text-xs font-bold"><ShieldCheck aria-hidden="true" className="w-4 h-4" />{tr("مفعّلة")}</span>
                                    : <span className="inline-flex items-center gap-1 text-[var(--danger)] text-xs font-bold"><ShieldOff aria-hidden="true" className="w-4 h-4" />{tr("غير مفعّلة")}</span>}</td>
                                <td className="p-3">
                                    <div className="flex flex-wrap gap-1.5">
                                        <button type="button" data-testid={`team-role-apply-${a.id}`}
                                            onClick={() => changeRole(a, pending)}
                                            disabled={busy || pending === a.role} aria-busy={busy}
                                            className="min-h-[48px] bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-full text-xs font-bold disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[var(--primary)]">
                                            {tr("تغيير الدور")}
                                        </button>
                                        <button type="button" data-testid={`revoke-${a.id}`}
                                            onClick={() => changeRole(a, "user")}
                                            disabled={busy} aria-busy={busy}
                                            className="min-h-[48px] bg-[var(--danger)] text-[var(--on-danger)] px-4 py-2 rounded-full text-xs font-bold disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[var(--primary)]">
                                            {tr("إزالة الصلاحية")}
                                        </button>
                                    </div>
                                </td>
                            </tr>
                            );
                        })}
                        {visible.length === 0 && (
                            <tr><td colSpan={5} className="p-8 text-center text-xs text-[var(--text-muted)]">{tr("لا توجد نتائج")}</td></tr>
                        )}
                    </tbody>
                </table>
            </div>

            <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-x-auto" data-testid="permission-matrix">
                <div className="px-4 py-3 border-b border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">{tr("مصفوفة الصلاحيات المفعّلة حاليًا")}</div>
                <table className="w-full text-sm font-arabic-body">
                    <thead className="bg-[var(--surface-elevated)]"><tr>
                        <th className="text-start p-3 font-arabic">{tr("القدرة")}</th>
                        <th className="p-3 font-arabic">{tr("أدمن")}</th>
                        <th className="p-3 font-arabic">{tr("مشرف")}</th>
                        <th className="p-3 font-arabic">{tr("مستخدم")}</th>
                    </tr></thead>
                    <tbody>{PERMISSION_MATRIX.map((r) => (
                        <tr key={r.capability} className="border-t border-[var(--border)]">
                            <td className="p-3 text-[var(--text)]">{tr(r.capability)}</td>
                            <td className="p-3 text-center">{r.admin ? <Check aria-hidden="true" className="w-4 h-4 mx-auto" /> : "—"}</td>
                            <td className="p-3 text-center">{r.moderator ? <Check aria-hidden="true" className="w-4 h-4 mx-auto" /> : "—"}</td>
                            <td className="p-3 text-center">{r.user ? <Check aria-hidden="true" className="w-4 h-4 mx-auto" /> : "—"}</td>
                        </tr>
                    ))}</tbody>
                </table>
                <p className="px-4 py-3 text-[11px] font-arabic-body text-[var(--text-muted)]">{tr("المشرف يرى أقسام الإشراف فقط (الإعلانات والأسئلة والبلاغات والاستئنافات) في دولته، ولا يرى أقسام الأدمن. الخادم يفرض النطاق نفسه على كل طلب.")}</p>
            </div>

            <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4">
                <div className="font-arabic font-bold text-sm text-[var(--text)] mb-2 flex items-center gap-2"><UserPlus aria-hidden="true" className="w-4 h-4" />{tr("منح صلاحية فريق")}</div>
                <div className="flex gap-2 flex-wrap">
                    <input type="email" autoComplete="off" maxLength={254} aria-label={tr("البريد الإلكتروني")} data-testid="grant-email" value={email} onChange={(e) => setEmail(cleanText(e.target.value, 254))} placeholder="email@example.com" dir="ltr" className="flex-1 min-w-[220px] min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 font-latin text-sm focus-visible:ring-2 focus-visible:ring-[var(--primary)]" />
                    <select aria-label={tr("الدور")} data-testid="grant-role" value={grantRole}
                        onChange={(e) => setGrantRole(["moderator", "admin"].includes(e.target.value) ? e.target.value : "moderator")}
                        className="min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 text-sm font-arabic text-[var(--text)]">
                        <option value="moderator">{tr("مشرف")}</option>
                        <option value="admin">{tr("أدمن")}</option>
                    </select>
                    <input aria-label={tr("سبب منح الصلاحية")} data-testid="grant-reason" value={grantReason}
                        onChange={(e) => setGrantReason(cleanText(e.target.value, 500))} maxLength={500}
                        placeholder={tr("سبب منح الصلاحية (مطلوب ويُسجَّل)")}
                        className="flex-1 min-w-[220px] min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm font-arabic-body text-[var(--text)] focus-visible:ring-2 focus-visible:ring-[var(--primary)]" />
                    <button type="button" data-testid="grant-admin-btn" onClick={grant} disabled={busy || !email.trim() || !grantReason.trim()} aria-busy={busy} className="min-h-[48px] bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-xl font-arabic font-bold text-sm disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[var(--primary)]">{tr("منح الصلاحية")}</button>
                </div>
                <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-2">{tr("كل عمليات المنح والإزالة تُسجل في سجل إجراءات الإدارة، ولا يمكن إزالة آخر أدمن أو إزالة صلاحيتك بنفسك.")}</p>
                {msg && <div role="status" className="text-xs font-arabic-body text-[var(--text-muted)] mt-2">{msg}</div>}
            </div>
        </div>
    );
}
