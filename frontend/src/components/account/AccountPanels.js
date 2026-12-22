import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { BellRing, MonitorSmartphone, Trophy, Phone, Store, MailCheck, Bot, Trash2, RefreshCw, Send } from "lucide-react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

// Phase 4 slice 4W-web: account surfaces for backend routes that had no
// web UI (price alerts, sessions, referral leaderboard, voice-call
// history, storefront settings, resend verification, AI history,
// support-ticket thread). Every panel has honest loading / empty /
// error states; a failed load never renders as empty data.

const card = "bg-[var(--surface)] rounded-3xl border border-[var(--border)] p-5 mb-6";
const head = "flex items-center gap-2 mb-3";
const title = "font-arabic font-black text-base text-[var(--text)]";
const muted = "text-xs text-[var(--text-muted)] font-arabic-body";
const btn = "bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-4 py-2 text-xs font-arabic font-bold disabled:opacity-50";
const ghost = "rounded-full px-3 py-1.5 text-xs font-arabic font-bold border border-[var(--border)] text-[var(--text-muted)] disabled:opacity-50";
const danger = "rounded-full px-3 py-1.5 text-xs font-arabic font-bold bg-red-50 dark:bg-red-900/20 text-red-600 disabled:opacity-50";
const field = "w-full bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)]";

function PanelState({ loading, error, empty, emptyText, onRetry }) {
    if (loading) return <p className={muted} data-testid="panel-loading">{tr("جاري التحميل...")}</p>;
    if (error) return (
        <div role="alert" className="flex items-center gap-3">
            <p className="flex-1 text-xs font-arabic-body text-red-600">{error}</p>
            <button onClick={onRetry} className={ghost}><RefreshCw className="w-3.5 h-3.5 inline" /> {tr("إعادة المحاولة")}</button>
        </div>
    );
    if (empty) return <p className={muted}>{emptyText}</p>;
    return null;
}

const errText = (e, fallback) => (typeof e?.response?.data?.detail === "string" ? e.response.data.detail : fallback);

/* 1 ─ Price alerts: GET/DELETE /price-alerts (create lives on detail/search) */
export function PriceAlertsPanel() {
    const [rows, setRows] = useState(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState("");
    const load = useCallback(async () => {
        setError("");
        try { const { data } = await api.get("/price-alerts"); setRows(Array.isArray(data) ? data : []); }
        catch (e) { setRows(null); setError(errText(e, tr("تعذر تحميل البيانات"))); }
    }, []);
    useEffect(() => { load(); }, [load]);
    const remove = async (listingId) => {
        setBusy(listingId);
        try { await api.delete(`/price-alerts/${listingId}`); setRows((r) => (r || []).filter((x) => x.listing_id !== listingId)); }
        catch (e) { toast.error(errText(e, tr("تعذر الحذف"))); }
        finally { setBusy(""); }
    };
    return (
        <section className={card} data-testid="price-alerts-panel">
            <div className={head}><BellRing className="w-5 h-5 text-amber-600" /><h3 className={title}>{tr("تنبيهات الأسعار")}</h3></div>
            <PanelState loading={rows === null && !error} error={error} empty={rows?.length === 0} emptyText={tr("لا توجد تنبيهات أسعار بعد")} onRetry={load} />
            <div className="space-y-2">
                {(rows || []).map((a) => (
                    <div key={a.id || a.listing_id} className="flex items-center gap-3 rounded-2xl border border-[var(--border)] p-3" data-testid={`price-alert-${a.listing_id}`}>
                        <div className="flex-1 min-w-0">
                            <Link to={`/listing/${a.listing_id}`} className="font-arabic font-bold text-sm text-[var(--text)] hover:text-[var(--primary)] line-clamp-1">{a.title || tr("إعلان غير متاح")}</Link>
                            <p className={muted}>{tr("تنبيه عند")} {Number(a.target_price || 0).toLocaleString()}{a.current_price != null ? ` · ${tr("السعر الحالي")} ${Number(a.current_price).toLocaleString()}` : ""}</p>
                        </div>
                        <button disabled={busy === a.listing_id} onClick={() => remove(a.listing_id)} className={danger} data-testid={`price-alert-delete-${a.listing_id}`}><Trash2 className="w-3.5 h-3.5 inline" /> {tr("إلغاء التنبيه")}</button>
                    </div>
                ))}
            </div>
        </section>
    );
}

/* 3 ─ Sessions: GET /auth/sessions, DELETE /auth/sessions/{id}, POST logout-all */
export function SessionsPanel() {
    const { logout } = useAuth();
    const [rows, setRows] = useState(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState("");
    const load = useCallback(async () => {
        setError("");
        try { const { data } = await api.get("/auth/sessions"); setRows(Array.isArray(data?.sessions) ? data.sessions : []); }
        catch (e) { setRows(null); setError(errText(e, tr("تعذر تحميل الجلسات"))); }
    }, []);
    useEffect(() => { load(); }, [load]);
    const revoke = async (s) => {
        setBusy(s.id);
        try {
            await api.delete(`/auth/sessions/${s.id}`);
            toast.success(tr("تم إنهاء الجلسة"));
            if (s.current) { await logout(); window.location.href = "/login"; return; }
            setRows((r) => (r || []).filter((x) => x.id !== s.id));
        } catch (e) { toast.error(errText(e, tr("تعذر إنهاء الجلسة"))); }
        finally { setBusy(""); }
    };
    const logoutAll = async () => {
        if (!await confirmDialog(tr("تسجيل الخروج من كل الأجهزة"))) return;
        setBusy("all");
        try { await api.post("/auth/sessions/logout-all"); await logout(); window.location.href = "/login"; }
        catch (e) { toast.error(errText(e, tr("تعذر إنهاء الجلسة"))); setBusy(""); }
    };
    return (
        <section className={card} data-testid="sessions-panel">
            <div className={head}><MonitorSmartphone className="w-5 h-5 text-[var(--primary)]" /><h3 className={title}>{tr("الجلسات")}</h3>
                <button disabled={busy === "all"} onClick={logoutAll} className={`${danger} ms-auto`} data-testid="sessions-logout-all">{tr("تسجيل الخروج من كل الأجهزة")}</button></div>
            <PanelState loading={rows === null && !error} error={error} empty={rows?.length === 0} emptyText={tr("لا توجد جلسات نشطة")} onRetry={load} />
            <div className="space-y-2">
                {(rows || []).map((s) => (
                    <div key={s.id} className="flex items-center gap-3 rounded-2xl border border-[var(--border)] p-3" data-testid={`session-${s.id}`}>
                        <div className="flex-1 min-w-0">
                            <p className="font-arabic font-bold text-sm text-[var(--text)] truncate" dir="ltr">{s.user_agent || "—"}</p>
                            <p className={muted}>
                                {s.current && <span className="text-emerald-600 font-bold">{tr("الجهاز الحالي")} · </span>}
                                {s.ip ? `${s.ip} · ` : ""}{tr("آخر ظهور")} {s.last_seen_at ? new Date(s.last_seen_at).toLocaleString() : "—"}
                            </p>
                        </div>
                        <button disabled={busy === s.id} onClick={() => revoke(s)} className={danger} data-testid={`session-revoke-${s.id}`}>{tr("إنهاء الجلسة")}</button>
                    </div>
                ))}
            </div>
        </section>
    );
}

/* 8 ─ Referral leaderboard: GET /referral/leaderboard (public) */
export function ReferralLeaderboard() {
    const [rows, setRows] = useState(null);
    const [error, setError] = useState("");
    const load = useCallback(async () => {
        setError("");
        try { const { data } = await api.get("/referral/leaderboard"); setRows(Array.isArray(data) ? data : []); }
        catch (e) { setRows(null); setError(errText(e, tr("تعذر تحميل البيانات"))); }
    }, []);
    useEffect(() => { load(); }, [load]);
    return (
        <section className={card} data-testid="referral-leaderboard">
            <div className={head}><Trophy className="w-5 h-5 text-amber-500" /><h3 className={title}>{tr("لوحة المتصدرين")}</h3></div>
            <PanelState loading={rows === null && !error} error={error} empty={rows?.length === 0} emptyText={tr("لا توجد بيانات بعد")} onRetry={load} />
            <ol className="space-y-2">
                {(rows || []).map((r, i) => (
                    <li key={`${r.name}-${i}`} className="flex items-center gap-3 rounded-2xl border border-[var(--border)] p-3">
                        <span className="font-latin font-black text-[var(--primary)] w-6 text-center">{i + 1}</span>
                        <span className="flex-1 min-w-0 font-arabic font-bold text-sm text-[var(--text)] truncate">{r.name}{r.verified ? ` · ${tr("موثّق")}` : ""}{r.city ? ` · ${r.city}` : ""}</span>
                        <span className={muted}>{Number(r.invites || 0).toLocaleString()} {tr("دعوات")}</span>
                    </li>
                ))}
            </ol>
        </section>
    );
}

/* 8 ─ Voice-call history: GET /voice/calls */
export function VoiceCallHistoryPanel() {
    const { user } = useAuth();
    const [rows, setRows] = useState(null);
    const [error, setError] = useState("");
    const load = useCallback(async () => {
        setError("");
        try { const { data } = await api.get("/voice/calls", { params: { limit: 50 } }); setRows(Array.isArray(data) ? data : []); }
        catch (e) { setRows(null); setError(errText(e, tr("تعذر تحميل سجل المكالمات"))); }
    }, []);
    useEffect(() => { load(); }, [load]);
    const label = (c) => c.status === "missed" ? tr("مكالمة فائتة")
        : c.status === "rejected" ? tr("تم رفض المكالمة")
        : c.status === "connected" || c.status === "ringing" ? tr("مكالمة جارية")
        : c.caller_id === user?.id ? tr("مكالمة صادرة") : tr("مكالمة واردة");
    return (
        <section className={card} data-testid="voice-call-history">
            <div className={head}><Phone className="w-5 h-5 text-[var(--primary)]" /><h3 className={title}>{tr("سجل المكالمات")}</h3></div>
            <PanelState loading={rows === null && !error} error={error} empty={rows?.length === 0} emptyText={tr("لا توجد مكالمات بعد")} onRetry={load} />
            <div className="space-y-2">
                {(rows || []).map((c) => (
                    <div key={c.id} className="flex items-center gap-3 rounded-2xl border border-[var(--border)] p-3" data-testid={`call-${c.id}`}>
                        <Phone className={`w-4 h-4 ${c.status === "missed" || c.status === "rejected" ? "text-red-500" : "text-[var(--primary)]"}`} />
                        <div className="flex-1 min-w-0">
                            <p className="font-arabic font-bold text-sm text-[var(--text)]">{label(c)}</p>
                            <p className={muted}>{c.created_at ? new Date(c.created_at).toLocaleString() : ""}</p>
                        </div>
                        <Link to="/chat" className={ghost}>{tr("المحادثات")}</Link>
                    </div>
                ))}
            </div>
        </section>
    );
}

/* 8 ─ Storefront settings: PUT /users/me/storefront (prefill from GET /sellers/{id}) */
export function StorefrontSettingsForm() {
    const { user } = useAuth();
    const [form, setForm] = useState(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const load = useCallback(async () => {
        if (!user?.id) return;
        setError("");
        try {
            const { data } = await api.get(`/sellers/${user.id}`);
            setForm({
                store_name: data.store_name || "", store_description: data.store_description || "",
                store_logo: data.store_logo || "", store_cover: data.store_cover || "",
                business_hours: typeof data.business_hours === "object" && data.business_hours
                    ? (data.business_hours.text || "") : "",
            });
        } catch (e) { setForm(null); setError(errText(e, tr("تعذر تحميل البيانات"))); }
    }, [user?.id]);
    useEffect(() => { load(); }, [load]);
    const save = async (e) => {
        e.preventDefault(); setBusy(true);
        try {
            await api.put("/users/me/storefront", {
                store_name: form.store_name, store_description: form.store_description,
                store_logo: form.store_logo || null, store_cover: form.store_cover || null,
                business_hours: form.business_hours ? { text: form.business_hours } : {},
            });
            toast.success(tr("تم الحفظ بنجاح"));
        } catch (err) { toast.error(errText(err, tr("تعذر الحفظ"))); }
        finally { setBusy(false); }
    };
    const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
    return (
        <section className={card} data-testid="storefront-settings">
            <div className={head}><Store className="w-5 h-5 text-[var(--primary)]" /><h3 className={title}>{tr("إعدادات المتجر")}</h3>
                {user?.id && <Link to={`/seller/${user.id}`} className={`${ghost} ms-auto`}>{tr("عرض الكل")}</Link>}</div>
            <PanelState loading={form === null && !error} error={error} empty={false} onRetry={load} />
            {form && (
                <form onSubmit={save} className="space-y-3">
                    <input aria-label={tr("اسم المتجر")} value={form.store_name} onChange={(e) => set("store_name", e.target.value)} placeholder={tr("اسم المتجر")} maxLength={100} className={field} data-testid="storefront-name" />
                    <textarea aria-label={tr("وصف المتجر")} value={form.store_description} onChange={(e) => set("store_description", e.target.value)} placeholder={tr("وصف المتجر")} maxLength={1000} rows={3} className={field} data-testid="storefront-description" />
                    <div className="grid sm:grid-cols-2 gap-3">
                        <input aria-label={tr("رابط الشعار")} value={form.store_logo} onChange={(e) => set("store_logo", e.target.value)} placeholder={tr("رابط الشعار")} dir="ltr" className={field} data-testid="storefront-logo" />
                        <input aria-label={tr("رابط الغلاف")} value={form.store_cover} onChange={(e) => set("store_cover", e.target.value)} placeholder={tr("رابط الغلاف")} dir="ltr" className={field} data-testid="storefront-cover" />
                    </div>
                    <input aria-label={tr("ساعات العمل")} value={form.business_hours} onChange={(e) => set("business_hours", e.target.value)} placeholder={tr("ساعات العمل")} className={field} data-testid="storefront-hours" />
                    <button disabled={busy} className={btn} data-testid="storefront-save">{busy ? tr("جاري التحميل...") : tr("حفظ")}</button>
                </form>
            )}
        </section>
    );
}

/* 8 ─ Resend verification: POST /auth/resend-verification */
export function ResendVerificationButton() {
    const { user } = useAuth();
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    if (!user || user.email_verified) return null;
    const resend = async () => {
        setBusy(true); setNotice("");
        try {
            const { data } = await api.post("/auth/resend-verification");
            setNotice(data?.already_verified ? tr("بريدك موثّق بالفعل") : data?.sent ? tr("تم إرسال رسالة التحقق") : tr("تعذر إرسال رسالة التحقق"));
        } catch (e) { setNotice(errText(e, tr("تعذر إرسال رسالة التحقق"))); }
        finally { setBusy(false); }
    };
    return (
        <section className={card} data-testid="resend-verification">
            <div className="flex items-center gap-3">
                <MailCheck className="w-5 h-5 text-[var(--primary)] shrink-0" />
                <div className="flex-1 min-w-0">
                    <h3 className={title}>{tr("إعادة إرسال رسالة التحقق")}</h3>
                    <p className={muted}>{user.email}</p>
                    {notice && <p role="status" className="text-xs font-arabic-body text-[var(--text)] mt-1">{notice}</p>}
                </div>
                <button disabled={busy} onClick={resend} className={btn} data-testid="resend-verification-btn">{busy ? tr("جاري التحميل...") : tr("إرسال")}</button>
            </div>
        </section>
    );
}

/* 8 ─ AI assistant history: GET/DELETE /ai/assistant/history?session_id=
   Delete removes the server history for this session and clears the
   device copy, so the widget starts a fresh session. */
export function AiAssistantHistoryPanel() {
    const [rows, setRows] = useState(null);
    const [error, setError] = useState("");
    const load = useCallback(async () => {
        setError("");
        let sid = null;
        try { sid = localStorage.getItem("hp_ai_session_id"); } catch (_) { /* blocked storage: no local session */ }
        if (!sid) { setRows([]); return; }
        try {
            const { data } = await api.get("/ai/assistant/history", { params: { session_id: sid, limit: 50 } });
            setRows(Array.isArray(data) ? data : []);
        } catch (e) { setRows(null); setError(errText(e, tr("تعذر تحميل سجل المساعد"))); }
    }, []);
    useEffect(() => { load(); }, [load]);
    const [clearing, setClearing] = useState(false);
    const clear = async () => {
        let sid = null;
        try { sid = localStorage.getItem("hp_ai_session_id"); } catch (_) { /* blocked storage: clear UI only */ }
        setClearing(true);
        try {
            if (sid) await api.delete("/ai/assistant/history", { params: { session_id: sid } });
            try { localStorage.removeItem("hp_ai_session_id"); } catch (_) {}
            try { localStorage.removeItem("hp_ai_history"); } catch (_) {}
            setRows([]);
            toast.success(tr("تم مسح سجل المساعد"));
        } catch (e) { toast.error(errText(e, tr("تعذر مسح سجل المساعد"))); }
        finally { setClearing(false); }
    };
    return (
        <section className={card} data-testid="ai-history-panel">
            <div className={head}><Bot className="w-5 h-5 text-[var(--primary)]" /><h3 className={title}>{tr("سجل المساعد الذكي")}</h3>
                {(rows?.length > 0) && <button disabled={clearing} onClick={clear} className={`${danger} ms-auto`} data-testid="ai-history-clear"><Trash2 className="w-3.5 h-3.5 inline" /> {tr("مسح السجل")}</button>}</div>
            <PanelState loading={rows === null && !error} error={error} empty={rows?.length === 0} emptyText={tr("لا يوجد سجل للمساعد بعد")} onRetry={load} />
            <div className="space-y-2 max-h-80 overflow-y-auto">
                {(rows || []).map((m, i) => (
                    <div key={i} className={`rounded-2xl border border-[var(--border)] p-3 ${m.role === "user" ? "bg-[var(--primary)]/5" : ""}`}>
                        <p className="text-[11px] font-arabic font-bold text-[var(--text-muted)]">{m.role === "user" ? tr("أنت") : tr("المساعد الذكي")}{m.created_at ? ` · ${new Date(m.created_at).toLocaleString()}` : ""}</p>
                        <p className="text-sm font-arabic-body text-[var(--text)] whitespace-pre-wrap">{m.text}</p>
                    </div>
                ))}
            </div>
        </section>
    );
}

/* 5 ─ Support ticket detail + replies thread:
   GET /support/tickets/{id}, POST /support/tickets/{id}/replies */
export function SupportTicketThread({ ticketId, onReplied }) {
    const { user } = useAuth();
    const [ticket, setTicket] = useState(null);
    const [error, setError] = useState("");
    const [reply, setReply] = useState("");
    const [busy, setBusy] = useState(false);
    const load = useCallback(async () => {
        setError("");
        try { const { data } = await api.get(`/support/tickets/${ticketId}`); setTicket(data); }
        catch (e) { setTicket(null); setError(errText(e, tr("تعذر تحميل البيانات"))); }
    }, [ticketId]);
    useEffect(() => { load(); }, [load]);
    const send = async (e) => {
        e.preventDefault();
        if (!reply.trim()) return;
        setBusy(true);
        try {
            await api.post(`/support/tickets/${ticketId}/replies`, { message: reply.trim() });
            setReply("");
            await load();
            onReplied?.();
        } catch (err) { toast.error(errText(err, tr("تعذر الحفظ"))); }
        finally { setBusy(false); }
    };
    const messages = Array.isArray(ticket?.messages) ? ticket.messages : [];
    return (
        <div className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)]/50 p-3" data-testid={`support-thread-${ticketId}`}>
            <PanelState loading={ticket === null && !error} error={error} empty={ticket !== null && messages.length === 0} emptyText={tr("لا توجد ردود بعد")} onRetry={load} />
            <div className="space-y-2">
                {messages.map((m) => (
                    <div key={m.id} className={`rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 ${m.author_id === user?.id ? "border-[var(--primary)]/40" : ""}`}>
                        <p className="text-[11px] font-arabic font-bold text-[var(--text-muted)]">
                            {m.author_id === user?.id ? tr("أنت") : tr("فريق الدعم")}
                            {m.created_at ? ` · ${new Date(m.created_at).toLocaleString()}` : ""}
                        </p>
                        <p className="text-sm font-arabic-body text-[var(--text)] whitespace-pre-wrap">{m.message}</p>
                    </div>
                ))}
            </div>
            <form onSubmit={send} className="flex gap-2 mt-3">
                <input aria-label={tr("اكتب ردك")} value={reply} onChange={(e) => setReply(e.target.value)} placeholder={tr("اكتب ردك")} className={field} data-testid={`support-reply-input-${ticketId}`} />
                <button disabled={busy || !reply.trim()} className={`${btn} shrink-0 inline-flex items-center gap-1`} data-testid={`support-reply-send-${ticketId}`}>
                    <Send className="w-3.5 h-3.5" /> {tr("إرسال الرد")}
                </button>
            </form>
        </div>
    );
}


/* 8 ─ Block status: GET /blocks/{id}/status, POST/DELETE /blocks/{id}.
   Banner variant (chat thread / seller profile) renders only when the
   signed-in user has blocked this person, with an unblock action;
   toggle variant always renders block/unblock for profile surfaces. */
export function BlockStatusBanner({ userId, onStatus }) {
    const { user } = useAuth();
    const [blocked, setBlocked] = useState(null);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (!user || !userId || user.id === userId) { setBlocked(false); return; }
        let cancelled = false;
        api.get(`/blocks/${userId}/status`).then(({ data }) => { if (!cancelled) { setBlocked(!!data?.blocked); onStatus?.(!!data?.blocked); } })
            .catch(() => { if (!cancelled) setBlocked(null); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user, userId]);
    if (!blocked) return null;
    const unblock = async () => {
        setBusy(true);
        try { await api.delete(`/blocks/${userId}`); setBlocked(false); onStatus?.(false); toast.success(tr("تم إلغاء الحظر")); }
        catch (e) { toast.error(errText(e, tr("تعذر إلغاء الحظر"))); }
        finally { setBusy(false); }
    };
    return (
        <div role="alert" data-testid="blocked-banner" className="flex items-center gap-3 bg-red-50 dark:bg-red-900/20 border border-red-300/50 rounded-2xl px-4 py-3">
            <div className="flex-1 min-w-0">
                <p className="font-arabic font-bold text-sm text-red-700 dark:text-red-300">{tr("هذا المستخدم محظور")}</p>
                <p className="text-[11px] font-arabic-body text-red-600/80 dark:text-red-300/80">{tr("لن تتمكن من مراسلة هذا المستخدم")}</p>
            </div>
            <button disabled={busy} onClick={unblock} className={danger} data-testid="unblock-btn">{tr("إلغاء الحظر")}</button>
        </div>
    );
}

export function BlockToggleButton({ userId }) {
    const { user } = useAuth();
    const [blocked, setBlocked] = useState(null);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (!user || !userId || user.id === userId) { setBlocked(false); return; }
        let cancelled = false;
        api.get(`/blocks/${userId}/status`).then(({ data }) => { if (!cancelled) setBlocked(!!data?.blocked); })
            .catch(() => { if (!cancelled) setBlocked(null); });
        return () => { cancelled = true; };
    }, [user, userId]);
    if (!user || !userId || user.id === userId || blocked === null) return null;
    const toggle = async () => {
        if (!blocked && !await confirmDialog(tr("حظر هذا المستخدم"))) return;
        setBusy(true);
        try {
            if (blocked) { await api.delete(`/blocks/${userId}`); toast.success(tr("تم إلغاء الحظر")); }
            else { await api.post(`/blocks/${userId}`); toast.success(tr("هذا المستخدم محظور")); }
            setBlocked(!blocked);
        } catch (e) { toast.error(errText(e, blocked ? tr("تعذر إلغاء الحظر") : tr("تعذر الحظر"))); }
        finally { setBusy(false); }
    };
    return (
        <button disabled={busy} onClick={toggle} data-testid="block-toggle-btn"
            className="flex items-center gap-2 px-4 py-2 rounded-xl border border-red-300/60 text-red-600 font-arabic font-bold text-sm disabled:opacity-50">
            {blocked ? tr("إلغاء الحظر") : tr("حظر")}
        </button>
    );
}
