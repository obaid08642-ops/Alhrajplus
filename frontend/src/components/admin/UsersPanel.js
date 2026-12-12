import { useState, useEffect, useCallback } from "react";
import { Link } from "react-router-dom";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { X } from "lucide-react";

export default function UsersPanel() {
    const [users, setUsers] = useState([]);
    const [filters, setFilters] = useState({ q: "", country_code: "", banned: "", verified: "" });
    const [loading, setLoading] = useState(false);
    const [activeUserId, setActiveUserId] = useState(null);

    const reload = useCallback(async () => {
        setLoading(true);
        try {
            const params = { limit: 200 };
            if (filters.q) params.q = filters.q;
            if (filters.country_code) params.country_code = filters.country_code;
            if (filters.banned !== "") params.banned = filters.banned;
            if (filters.verified !== "") params.verified = filters.verified;
            const { data } = await api.get("/admin/users", { params });
            setUsers(Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []));
        } catch (_) { setUsers([]); }
        finally { setLoading(false); }
    }, [filters]);
    useEffect(() => { reload(); }, [reload]);
    const submitSearch = (e) => { e.preventDefault(); reload(); };

    return (
        <div className="space-y-3">
            <form onSubmit={submitSearch} className="bg-[var(--surface)] rounded-2xl p-3 border border-[var(--border)] grid grid-cols-2 sm:grid-cols-5 gap-2" data-testid="users-filters">
                <input aria-label={tr("بحث (اسم / بريد / جوال)")} data-testid="users-q" placeholder={tr("بحث (اسم / بريد / جوال)")} value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} className="col-span-2 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm font-arabic-body" />
                <input aria-label={tr("الدولة")} data-testid="users-cc" placeholder={tr("الدولة")} maxLength={3} value={filters.country_code} onChange={(e) => setFilters({ ...filters, country_code: e.target.value.toUpperCase() })} className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm uppercase" />
                <select aria-label={tr("الحالة")} data-testid="users-status" value={filters.banned} onChange={(e) => setFilters({ ...filters, banned: e.target.value })} className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 text-sm">
                    <option value="">{tr("كل الحالات")}</option>
                    <option value="false">{tr("نشطون")}</option>
                    <option value="true">{tr("محظورون")}</option>
                </select>
                <select aria-label={tr("حالة التوثيق")} data-testid="users-verified" value={filters.verified} onChange={(e) => setFilters({ ...filters, verified: e.target.value })} className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 text-sm">
                    <option value="">{tr("التوثيق")}</option>
                    <option value="true">{tr("موثّقون")}</option>
                    <option value="false">{tr("غير موثّقين")}</option>
                </select>
            </form>
            {loading ? <div className="p-6 text-center font-arabic text-[var(--text-muted)]">{tr("جاري التحميل...")}</div> : (
                <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-x-auto">
                    <table className="w-full text-sm font-arabic-body">
                        <thead className="bg-[var(--surface-elevated)]">
                            <tr>
                                <th className="text-start p-3 font-arabic">{tr("الاسم")}</th>
                                <th className="text-start p-3 font-arabic hidden sm:table-cell">{tr("البريد")}</th>
                                <th className="text-start p-3 font-arabic">{tr("الدولة")}</th>
                                <th className="text-start p-3 font-arabic">{tr("الحالة")}</th>
                                <th className="text-start p-3 font-arabic">{tr("إجراءات")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {users.map((u) => (
                                <tr key={u.id} className="border-t border-[var(--border)] hover:bg-[var(--surface-elevated)]/50">
                                    <td className="p-3 font-bold text-[var(--text)]">
                                        <button data-testid={`user-open-${u.id}`} onClick={() => setActiveUserId(u.id)} className="text-start hover:text-[var(--primary)] hover:underline">{u.name}</button>
                                    </td>
                                    <td className="p-3 text-[var(--text-muted)] hidden sm:table-cell text-xs">{u.email}</td>
                                    <td className="p-3 text-[var(--text-muted)]">{u.country_code}</td>
                                    <td className="p-3">
                                        {u.banned ? <span className="text-red-500 font-bold">{tr("محظور")}</span> : u.verified ? <span className="text-[var(--success)] font-bold">{tr("موثّق")}</span> : <span className="text-[var(--text-muted)]">{tr("عادي")}</span>}
                                    </td>
                                    <td className="p-3 flex gap-1">
                                        {!u.verified && <button data-testid={`user-verify-${u.id}`} onClick={async () => { await api.post(`/admin/users/${u.id}/verify`); reload(); }} className="bg-[var(--primary)]/15 text-[var(--primary)] px-2 py-1 rounded-full text-xs font-bold">{tr("توثيق")}</button>}
                                        {u.banned ? (
                                            <button data-testid={`user-unban-${u.id}`} onClick={async () => { await api.post(`/admin/users/${u.id}/unban`); reload(); }} className="bg-[var(--success)]/15 text-[var(--success)] px-2 py-1 rounded-full text-xs font-bold">{tr("إلغاء حظر")}</button>
                                        ) : (
                                            <button data-testid={`user-ban-${u.id}`} onClick={async () => { await api.post(`/admin/users/${u.id}/ban`); reload(); }} className="bg-red-500/15 text-red-500 px-2 py-1 rounded-full text-xs font-bold">{tr("حظر")}</button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                            {users.length === 0 && <tr><td colSpan={5} className="p-8 text-center text-xs text-[var(--text-muted)]">{tr("لا توجد نتائج")}</td></tr>}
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
    useEffect(() => {
        let cancelled = false;
        api.get(`/admin/users/${userId}`).then(({ data }) => { if (!cancelled) setData(data); }).catch(() => { if (!cancelled) setData({ error: true }); });
        return () => { cancelled = true; };
    }, [userId]);

    const actIdentity = async (verified) => {
        setBusy(true);
        try {
            await api.put(`/admin/users/${userId}/identity-verification`,
                { verified, expires_days: Number(idDays) || 365, method: idMethod || "admin_review" });
            const { data: fresh } = await api.get(`/admin/users/${userId}`);
            setData(fresh);
            onChanged?.();
        } catch (_) { /* swallow */ }
        finally { setBusy(false); }
    };

    const act = async (action) => {
        setBusy(true);
        try {
            await api.post(`/admin/users/${userId}/${action}`);
            const { data: fresh } = await api.get(`/admin/users/${userId}`);
            setData(fresh);
            onChanged?.();
        } catch (_) { /* swallow */ }
        finally { setBusy(false); }
    };

    return (
        <div className="fixed inset-0 z-[200] flex justify-end bg-black/50" data-testid="user-details-drawer" onClick={onClose}>
            <div className="w-full sm:w-[480px] max-w-full h-full bg-[var(--bg)] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
                <div className="sticky top-0 bg-[var(--surface)] border-b border-[var(--border)] flex items-center justify-between px-4 py-3">
                    <h3 className="font-arabic font-black text-lg text-[var(--text)]">{tr("تفاصيل المستخدم")}</h3>
                    <button data-testid="user-drawer-close" onClick={onClose} className="bg-[var(--surface-elevated)] rounded-full w-9 h-9 flex items-center justify-center" aria-label={tr("إغلاق")}><X className="w-4 h-4" /></button>
                </div>
                {!data ? <div className="p-8 text-center font-arabic">{tr("جاري التحميل...")}</div> : data.error ? <div className="p-8 text-center text-red-500 font-arabic-body">{tr("تعذر تحميل البيانات")}</div> : (
                    <div className="p-4 space-y-4">
                        <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] space-y-2">
                            <div className="flex items-center gap-3">
                                {data.user?.avatar_url
                                    ? <img src={data.user.avatar_url} alt={data.user.name || ""} loading="lazy" decoding="async" width={56} height={56} className="w-14 h-14 rounded-full object-cover" />
                                    : <div className="w-14 h-14 rounded-full bg-[var(--primary)]/15 flex items-center justify-center font-arabic font-black text-[var(--primary)] text-xl">{(data.user?.name || "?")[0]}</div>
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
                                {!data.user?.verified && <button data-testid="drawer-verify" disabled={busy} onClick={() => act("verify")} className="bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1.5 rounded-full text-xs font-bold disabled:opacity-50">{tr("توثيق الحساب")}</button>}
                                {data.user?.banned
                                    ? <button data-testid="drawer-unban" disabled={busy} onClick={() => act("unban")} className="bg-[var(--success)] text-white px-3 py-1.5 rounded-full text-xs font-bold disabled:opacity-50">{tr("إلغاء الحظر")}</button>
                                    : <button data-testid="drawer-ban" disabled={busy} onClick={() => act("ban")} className="bg-red-500 text-white px-3 py-1.5 rounded-full text-xs font-bold disabled:opacity-50">{tr("حظر")}</button>
                                }
                            </div>
                        </div>

                        <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] space-y-2" data-testid="identity-verification-panel">
                            <h4 className="font-arabic font-bold text-sm text-[var(--text)]">{tr("توثيق الهوية")}{data.user?.verified ? ` · ${tr("موثّق")}` : ""}</h4>
                            {data.user?.identity_expires_at && <p className="text-[11px] text-[var(--text-muted)] font-latin">{String(data.user.identity_expires_at).slice(0, 10)}{data.user.identity_method ? ` · ${data.user.identity_method}` : ""}</p>}
                            <div className="flex flex-wrap gap-2">
                                <input aria-label={tr("مدة التوثيق (يوم)")} data-testid="identity-days" type="number" min="1" value={idDays} onChange={(e) => setIdDays(e.target.value)} className="w-28 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 min-h-11 text-sm text-[var(--text)]" />
                                <input aria-label={tr("طريقة التوثيق")} data-testid="identity-method" value={idMethod} onChange={(e) => setIdMethod(e.target.value)} className="flex-1 min-w-32 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 min-h-11 text-sm text-[var(--text)]" />
                            </div>
                            <div className="flex flex-wrap gap-2">
                                <button data-testid="identity-verify" disabled={busy} onClick={() => actIdentity(true)} className="bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-2 min-h-11 rounded-full text-xs font-bold disabled:opacity-50">{tr("توثيق الهوية")}</button>
                                {data.user?.verified && <button data-testid="identity-revoke" disabled={busy} onClick={() => actIdentity(false)} className="bg-red-500 text-white px-3 py-2 min-h-11 rounded-full text-xs font-bold disabled:opacity-50">{tr("إلغاء التوثيق")}</button>}
                            </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                            <Stat label={tr("الإعلانات")} value={data.stats?.listings_total || 0} />
                            <Stat label={tr("العروض المرسلة/المستلمة")} value={`${data.stats?.offers_sent || 0}/${data.stats?.offers_received || 0}`} />
                            <Stat label={tr("الإحالات المؤهلة")} value={`${data.stats?.referrals_qualified || 0}/${data.stats?.referrals_count || 0}`} />
                            <Stat label={tr("نقاط الإحالة")} value={data.stats?.referral_points || 0} />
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
                                            <span className={c.earned ? "text-emerald-600 font-bold" : "text-[var(--text-muted)]"}>{c.key}{c.value != null ? ` (${c.value})` : ""}</span>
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
                                                <Link to={`/listing/${l.id}`} target="_blank" rel="noreferrer" className="font-arabic font-bold text-xs text-[var(--text)] hover:text-[var(--primary)] block truncate">{l.title}</Link>
                                                <div className="text-[10px] text-[var(--text-muted)] font-latin">{l.price} {l.currency} • {l.status} • {l.moderation}</div>
                                                {l.moderation_flags?.length > 0 && <div className="text-[9px] text-red-500 font-arabic-body">{tr("علامات")}: {l.moderation_flags.join(", ")}</div>}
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
            <div className="text-[10px] text-[var(--text-muted)] font-arabic-body mt-0.5">{label}</div>
        </div>
    );
}

