import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { BellRing, MonitorSmartphone, Phone, Store, MailCheck, Bot, Trash2, RefreshCw, Send } from "lucide-react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { confirmDialog, promptDialog } from "@/lib/appDialog";
import ReportDialog from "@/components/ReportDialog";
import { blockedByMeOf } from "@/lib/reportReasons";
import { formatAuthError } from "@/lib/authErrors";
import { uploadSignedFile } from "@/lib/signedUpload";
import StorefrontHoursEditor from "@/components/account/StorefrontHoursEditor";
import StoreImageCropper from "@/components/account/StoreImageCropper";
import {
    normalizeStoreHours, serializeStoreHours, invalidStoreDays,
    STORE_IMAGE_SPECS,
} from "@/lib/storeHours";
import { Skeleton } from "@/components/ui";
import CollectionTabs from "@/components/account/CollectionTabs";

// Phase 4 slice 4W-web: account surfaces for backend routes that had no
// web UI (price alerts, sessions, voice-call
// history, storefront settings, resend verification, AI history,
// support-ticket thread). Every panel has honest loading / empty /
// error states; a failed load never renders as empty data.

const card = "bg-[var(--surface)] rounded-[20px] border border-[var(--border)] p-5 mb-6";
const head = "flex items-center gap-2 mb-3";
const title = "font-arabic font-black text-base text-[var(--text)]";
const muted = "text-xs text-[var(--text-muted)] font-arabic-body";
const btn = "bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-4 py-2 text-xs font-arabic font-bold disabled:opacity-50 min-h-12 inline-flex items-center justify-center";
const ghost = "rounded-full px-3 py-1.5 text-xs font-arabic font-bold border border-[var(--border)] text-[var(--text-muted)] disabled:opacity-50 min-h-12 inline-flex items-center justify-center";
const danger = "rounded-full px-3 py-1.5 text-xs font-arabic font-bold bg-[var(--danger)]/10  text-[var(--danger)] disabled:opacity-50 min-h-12 inline-flex items-center justify-center";
const field = "w-full bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30 min-h-12";

// Malformed-payload guards: account panel payloads are not trusted
// shapes; object text fields crash React render, NaN/Infinity must
// not render as prices/counts, truthy strings must not act as flags,
// and ids must be encoded before they reach request paths.
const isRecord=(v)=>Boolean(v)&&typeof v==="object"&&!Array.isArray(v);
const safeText=(v,cap)=>{const t=typeof v==="string"?v:(typeof v==="number"&&Number.isFinite(v)?String(v):"");return t.slice(0,cap);};
const safeId=(v)=>safeText(v,128).trim();
const clampNum=(v,lo,hi)=>{const n=typeof v==="string"&&v.trim()?Number(v):v;
    return typeof n==="number"&&Number.isFinite(n)?Math.min(hi,Math.max(lo,n)):null;};
const fmtNum=(v)=>{const n=clampNum(v,0,1000000000000);
    return (n===null?0:Math.round(n)).toLocaleString();};
const safeDate=(v)=>{if(typeof v!=="string"&&typeof v!=="number")return "";
    const d=new Date(v);return Number.isNaN(d.getTime())?"":d.toLocaleString();};
// Server codes are never shown raw (S10): translate via the shared
// auth/account error map, falling back to the panel's own message.
const errText=(e,fb)=>formatAuthError(e,tr,fb);
const normPriceAlerts=(data)=>{
    if(!Array.isArray(data))return[];
    const out=[];const seen=new Set();
    for(const a of data.slice(0,200)){
        if(!isRecord(a))continue;
        const listing_id=safeId(a.listing_id);
        if(!listing_id||seen.has(listing_id))continue;
        seen.add(listing_id);
        const cur=clampNum(a.current_price,0,1000000000000);
        out.push({id:safeId(a.id)||listing_id,listing_id,
            title:safeText(a.title,200),
            target_price:clampNum(a.target_price,0,1000000000000)??0,
            current_price:a.current_price==null?null:cur});
        if(out.length>=100)break;
    }
    return out;};
const normSessions=(data)=>{
    const rows=isRecord(data)&&Array.isArray(data.sessions)?data.sessions:[];
    const out=[];const seen=new Set();
    for(const x of rows.slice(0,200)){
        if(!isRecord(x))continue;
        const id=safeId(x.id);if(!id||seen.has(id))continue;
        seen.add(id);
        out.push({id,user_agent:safeText(x.user_agent,300),
            ip:safeText(x.ip,64),current:x.current===true,
            last_seen_at:safeDate(x.last_seen_at)});
        if(out.length>=100)break;
    }
    return out;};
// Workers contract (S12): GET /voice/calls -> {calls:[{state,
// direction, kind, peer_id, peer_name, answered_at, ended_at,
// duration_ms, created_at(epoch ms)}], missed_count}. The old
// array/status shape never matched, so history always rendered empty.
const normCalls=(data)=>{
    const rows=isRecord(data)&&Array.isArray(data.calls)?data.calls
        :Array.isArray(data)?data:[];
    const out=[];const seen=new Set();
    for(const c of rows.slice(0,200)){
        if(!isRecord(c))continue;
        const id=safeId(c.id);if(!id||seen.has(id))continue;
        seen.add(id);
        const dur=typeof c.duration_ms==="number"&&Number.isFinite(c.duration_ms)
            &&c.duration_ms>=0?Math.min(c.duration_ms,86400000):null;
        out.push({id,
            status:safeText(c.state||c.status,32),
            direction:c.direction==="outgoing"?"outgoing":"incoming",
            kind:c.kind==="video"?"video":"audio",
            peer_id:safeId(c.peer_id),
            peer_name:safeText(c.peer_name,120),
            caller_id:safeId(c.caller_id),
            duration_ms:dur,
            created_at:safeDate(c.created_at)});
        if(out.length>=100)break;
    }
    return out;};
const normStorefront=(data)=>{
    if(!isRecord(data))return null;
    return {store_name:safeText(data.store_name,100),
        store_description:safeText(data.store_description,1000),
        store_logo:safeText(data.store_logo,500),
        store_cover:safeText(data.store_cover,500),
        hours:normalizeStoreHours(data.business_hours)};};
const normAiRows=(data)=>{
    if(!Array.isArray(data))return[];
    const out=[];
    for(const m of data.slice(0,200)){
        if(!isRecord(m))continue;
        const text=safeText(m.text,2000);if(!text)continue;
        out.push({role:m.role==="user"?"user":"assistant",text,
            created_at:safeDate(m.created_at)});
        if(out.length>=100)break;
    }
    return out;};
const normSupportMessages=(data)=>{
    const rows=isRecord(data)&&Array.isArray(data.messages)?data.messages:[];
    const out=[];const seen=new Set();
    for(const m of rows.slice(0,400)){
        if(!isRecord(m))continue;
        const id=safeId(m.id);
        if(id&&seen.has(id))continue;
        if(id)seen.add(id);
        out.push({id:id||`row-${out.length}`,
            author_id:safeId(m.author_id),
            message:safeText(m.message,2000),
            created_at:safeDate(m.created_at)});
        if(out.length>=200)break;
    }
    return out;};

function PanelState({ loading, error, empty, emptyText, onRetry }) {
    if (loading === true) return <div data-testid="panel-loading" role="status" aria-label={tr("جاري التحميل...")}><Skeleton variant="list" lines={3} /></div>;
    const err = safeText(error, 300);
    if (err) return (
        <div role="alert" className="flex items-center gap-3">
            <p className="flex-1 text-xs font-arabic-body text-[var(--danger)]">{err}</p>
            <button type="button" disabled={typeof onRetry !== "function"} onClick={typeof onRetry === "function" ? onRetry : undefined} className={ghost}><RefreshCw className="w-3.5 h-3.5 inline" /> {tr("إعادة المحاولة")}</button>
        </div>
    );
    if (empty === true) return <p className={muted}>{safeText(emptyText, 300)}</p>;
    return null;
}

/* 1 ─ Price alerts: GET/DELETE /price-alerts (create lives on detail/search) */
export function PriceAlertsPanel() {
    const [rows, setRows] = useState(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState("");
    const busyRef = useRef("");
    const seqRef = useRef(0);
    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        setError("");
        try { const { data } = await api.get("/price-alerts"); if (seqRef.current === seq) setRows(normPriceAlerts(data)); }
        catch (e) { if (seqRef.current === seq) { setRows(null); setError(errText(e, tr("تعذر تحميل البيانات"))); } }
    }, []);
    useEffect(() => { load(); }, [load]);
    const remove = async (listingId) => {
        const id = safeId(listingId);
        if (!id || busyRef.current) return;
        busyRef.current = id; setBusy(id);
        try { await api.delete(`/price-alerts/${encodeURIComponent(id)}`); setRows((r) => (r || []).filter((x) => x.listing_id !== id)); }
        catch (e) { toast.error(errText(e, tr("تعذر الحذف"))); }
        finally { busyRef.current = ""; setBusy(""); }
    };
    return (
        <section className={card} data-testid="price-alerts-panel">
            <CollectionTabs active="/price-alerts" />
            <div className={head}><BellRing className="w-5 h-5 text-[var(--warning)]" /><h3 className={title}>{tr("تنبيهات الأسعار")}</h3></div>
            <PanelState loading={rows === null && !error} error={error} empty={rows?.length === 0} emptyText={tr("لا توجد تنبيهات أسعار بعد")} onRetry={load} />
            <div className="space-y-2">
                {(rows || []).map((a) => (
                    <div key={a.id || a.listing_id} className="flex items-center gap-3 rounded-2xl border border-[var(--border)] p-3" data-testid={`price-alert-${a.listing_id}`}>
                        <div className="flex-1 min-w-0">
                            <Link to={`/listing/${encodeURIComponent(a.listing_id)}`} className="font-arabic font-bold text-sm text-[var(--text)] hover:text-[var(--primary-text)] line-clamp-1">{a.title || tr("إعلان غير متاح")}</Link>
                            <p className={muted}>{tr("تنبيه عند")} {fmtNum(a.target_price)}{a.current_price != null ? ` · ${tr("السعر الحالي")} ${fmtNum(a.current_price)}` : ""}</p>
                        </div>
                        <button type="button" disabled={busy === a.listing_id} onClick={() => remove(a.listing_id)} className={danger} data-testid={`price-alert-delete-${a.listing_id}`}><Trash2 className="w-3.5 h-3.5 inline" /> {tr("إلغاء التنبيه")}</button>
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
    const [verifyState, setVerifyState] = useState("");
    const busyRef = useRef("");
    const seqRef = useRef(0);
    const verifyCurrent = async () => {
        if (busyRef.current) return;
        busyRef.current = "verify"; setBusy("verify"); setVerifyState("");
        try {
            const { data } = await api.get("/auth/session/verify");
            setVerifyState(data?.valid === true
                ? `${tr("الجهاز الحالي")}${data.expires_at ? ` · ${String(data.expires_at).slice(0, 10)}` : ""}`
                : tr("تعذر تحميل الجلسات"));
        } catch (e) { setVerifyState(errText(e, tr("تعذر تحميل الجلسات"))); }
        finally { busyRef.current = ""; setBusy(""); }
    };
    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        setError("");
        try { const { data } = await api.get("/auth/sessions"); if (seqRef.current === seq) setRows(normSessions(data)); }
        catch (e) { if (seqRef.current === seq) { setRows(null); setError(errText(e, tr("تعذر تحميل الجلسات"))); } }
    }, []);
    useEffect(() => { load(); }, [load]);
    const revoke = async (s) => {
        const id = safeId(s?.id);
        if (!id || busyRef.current) return;
        busyRef.current = id; setBusy(id);
        try {
            await api.delete(`/auth/sessions/${encodeURIComponent(id)}`);
            toast.success(tr("تم إنهاء الجلسة"));
            if (s.current === true) { if (typeof logout === "function") await logout(); window.location.href = "/login"; return; }
            setRows((r) => (r || []).filter((x) => x.id !== id));
        } catch (e) { toast.error(errText(e, tr("تعذر إنهاء الجلسة"))); }
        finally { busyRef.current = ""; setBusy(""); }
    };
    const logoutAll = async () => {
        if (busyRef.current) return;
        busyRef.current = "all";
        let confirmed = false;
        try { confirmed = await confirmDialog(tr("تسجيل الخروج من كل الأجهزة")); } catch (_) { confirmed = false; }
        if (!confirmed) { busyRef.current = ""; return; }
        setBusy("all");
        try { await api.post("/auth/sessions/logout-all"); if (typeof logout === "function") await logout(); window.location.href = "/login"; }
        catch (e) { toast.error(errText(e, tr("تعذر إنهاء الجلسة"))); busyRef.current = ""; setBusy(""); }
    };
    return (
        <section className={card} data-testid="sessions-panel">
            <div className={head}><MonitorSmartphone className="w-5 h-5 text-[var(--primary-text)]" /><h3 className={title}>{tr("الجلسات")}</h3>
                <button type="button" disabled={busy === "verify"} onClick={verifyCurrent} className={`${danger} ms-auto`} data-testid="session-verify">{tr("التحقق من الجلسة الحالية")}</button>
                <button type="button" disabled={busy === "all"} onClick={logoutAll} className={danger} data-testid="sessions-logout-all">{tr("تسجيل الخروج من كل الأجهزة")}</button></div>
            {verifyState && <p className={muted} data-testid="session-verify-state">{verifyState}</p>}
            <PanelState loading={rows === null && !error} error={error} empty={rows?.length === 0} emptyText={tr("لا توجد جلسات نشطة")} onRetry={load} />
            <div className="space-y-2">
                {(rows || []).map((s) => (
                    <div key={s.id} className="flex items-center gap-3 rounded-2xl border border-[var(--border)] p-3" data-testid={`session-${s.id}`}>
                        <div className="flex-1 min-w-0">
                            <p className="font-arabic font-bold text-sm text-[var(--text)] truncate" dir="ltr">{s.user_agent || "—"}</p>
                            <p className={muted}>
                                {s.current && <span className="text-[var(--success)] font-bold">{tr("الجهاز الحالي")} · </span>}
                                {s.ip ? `${s.ip} · ` : ""}{tr("آخر ظهور")} {s.last_seen_at || "—"}
                            </p>
                        </div>
                        <button type="button" disabled={busy === s.id} onClick={() => revoke(s)} className={danger} data-testid={`session-revoke-${s.id}`}>{tr("إنهاء الجلسة")}</button>
                    </div>
                ))}
            </div>
        </section>
    );
}

/* 8 ─ Voice-call history: GET /voice/calls */
export function VoiceCallHistoryPanel() {
    const { user } = useAuth();
    const [rows, setRows] = useState(null);
    const [error, setError] = useState("");
    const seqRef = useRef(0);
    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        setError("");
        try { const { data } = await api.get("/voice/calls", { params: { limit: 50 } }); if (seqRef.current === seq) setRows(normCalls(data)); }
        catch (e) { if (seqRef.current === seq) { setRows(null); setError(errText(e, tr("تعذر تحميل سجل المكالمات"))); } }
    }, []);
    useEffect(() => { load(); }, [load]);
    const label = (c) => c.status === "missed"
            ? (c.direction === "outgoing" ? tr("لم يتم الرد") : tr("مكالمة فائتة"))
        : c.status === "rejected" ? tr("تم رفض المكالمة")
        : c.status === "accepted" || c.status === "ringing" ? tr("مكالمة جارية")
        : c.direction === "outgoing" ? tr("مكالمة صادرة") : tr("مكالمة واردة");
    const durLabel = (c) => c.duration_ms === null ? ""
        : `${String(Math.floor(c.duration_ms / 60000)).padStart(2, "0")}:${String(Math.floor(c.duration_ms / 1000) % 60).padStart(2, "0")}`;
    return (
        <section className={card} data-testid="voice-call-history">
            <div className={head}><Phone className="w-5 h-5 text-[var(--primary-text)]" /><h3 className={title}>{tr("سجل المكالمات")}</h3></div>
            <PanelState loading={rows === null && !error} error={error} empty={rows?.length === 0} emptyText={tr("لا توجد مكالمات بعد")} onRetry={load} />
            <div className="space-y-2">
                {(rows || []).map((c) => (
                    <div key={c.id} className="flex items-center gap-3 rounded-2xl border border-[var(--border)] p-3" data-testid={`call-${c.id}`}>
                        <Phone className={`w-4 h-4 ${c.status === "missed" || c.status === "rejected" ? "text-[var(--danger)]" : "text-[var(--primary-text)]"}`} />
                        <div className="flex-1 min-w-0">
                            <p className="font-arabic font-bold text-sm text-[var(--text)]">{c.peer_name || label(c)}</p>
                            <p className={muted}>{label(c)}{durLabel(c) ? ` · ${durLabel(c)}` : ""}{c.created_at ? ` · ${c.created_at}` : ""}</p>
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
    const [crop, setCrop] = useState(null); // {kind: logo|cover, file}
    const busyRef = useRef(false);
    const seqRef = useRef(0);
    const logoFileRef = useRef(null);
    const coverFileRef = useRef(null);
    const userId = safeId(user?.id);
    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        if (!userId) { setForm(null); return; }
        setForm(null); setError("");
        try {
            const { data } = await api.get(`/sellers/${encodeURIComponent(userId)}`);
            const next = normStorefront(data);
            if (!next) throw new Error("bad storefront payload");
            if (seqRef.current === seq) setForm(next);
        } catch (e) { if (seqRef.current === seq) { setForm(null); setError(errText(e, tr("تعذر تحميل البيانات"))); } }
    }, [userId]);
    useEffect(() => { load(); }, [load]);
    const save = async (e) => {
        e.preventDefault();
        if (busyRef.current || !isRecord(form)) return;
        if (invalidStoreDays(form.hours).length) {
            toast.error(tr("تحقق من ساعات العمل: وقت الإغلاق لا يساوي وقت الفتح."));
            return;
        }
        busyRef.current = true; setBusy(true);
        try {
            await api.put("/users/me/storefront", {
                store_name: safeText(form.store_name, 100),
                store_description: safeText(form.store_description, 1000),
                store_logo: safeText(form.store_logo, 500) || null,
                store_cover: safeText(form.store_cover, 500) || null,
                business_hours: serializeStoreHours(form.hours),
            });
            toast.success(tr("تم الحفظ بنجاح"));
        } catch (err) { toast.error(errText(err, tr("تعذر الحفظ"))); }
        finally { busyRef.current = false; setBusy(false); }
    };
    const set = (k, v) => setForm((f) => (isRecord(f) ? { ...f, [k]: safeText(v, 1000) } : f));
    // U-005: logo/cover upload with crop (signed flow, scope "store")
    // instead of pasting a URL. The cropped file uploads immediately;
    // the URL lands in the form and persists on save like other fields.
    const pickImage = (kind, file) => {
        if (!file || busyRef.current) return;
        if (!/^image\/(jpeg|png|webp)$/.test(file.type || "")
            || file.size > 5 * 1024 * 1024) {
            toast.error(tr("اختر صورة JPG أو PNG أو WebP بحجم لا يتجاوز 5 ميجابايت."));
            return;
        }
        setCrop({ kind, file });
    };
    const uploadCropped = async (cropped) => {
        const kind = crop?.kind;
        setCrop(null);
        if (!cropped || !kind || busyRef.current) {
            if (kind) toast.error(tr("تعذر رفع الصورة"));
            return;
        }
        busyRef.current = true; setBusy(true);
        try {
            const spec = STORE_IMAGE_SPECS[kind];
            const out = await uploadSignedFile({
                api, file: cropped, kind: "image", scope: "store",
                width: spec.outWidth, height: spec.outHeight,
            });
            const url = safeText(out?.url, 500);
            if (!url.startsWith("https://")) throw new Error("upload_failed");
            set(kind === "logo" ? "store_logo" : "store_cover", url);
            toast.success(tr("تم تحديث الصورة"));
        } catch (err) { toast.error(errText(err, tr("تعذر رفع الصورة"))); }
        finally { busyRef.current = false; setBusy(false); }
    };
    const imageField = (kind, label, url, fileRef) => (
        <div className="space-y-2" data-testid={`storefront-${kind}`}>
            <span className="text-xs font-arabic font-bold text-[var(--text)]">{label}</span>
            {url ? (
                <img src={url} alt="" loading="lazy" decoding="async"
                    data-testid={`storefront-${kind}-preview`}
                    className={kind === "logo"
                        ? "w-20 h-20 rounded-3xl object-cover border border-[var(--border)]"
                        : "w-full h-24 rounded-2xl object-cover border border-[var(--border)]"} />
            ) : null}
            <div className="flex flex-wrap gap-2">
                <button type="button" className={ghost} disabled={busy}
                    data-testid={`storefront-${kind}-upload`}
                    onClick={() => fileRef.current && fileRef.current.click()}>
                    {kind === "logo" ? tr("رفع الشعار") : tr("رفع الغلاف")}
                </button>
                {url && (
                    <button type="button" className={danger} disabled={busy}
                        data-testid={`storefront-${kind}-remove`}
                        onClick={() => set(kind === "logo" ? "store_logo" : "store_cover", "")}>
                        {tr("حذف الصورة")}
                    </button>
                )}
            </div>
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp"
                data-testid={`storefront-${kind}-file`} className="hidden"
                onChange={(e) => { pickImage(kind, e.target.files && e.target.files[0]); e.target.value = ""; }} />
        </div>
    );
    return (
        <section className={card} data-testid="storefront-settings">
            <div className={head}><Store className="w-5 h-5 text-[var(--primary-text)]" /><h3 className={title}>{tr("إعدادات المتجر")}</h3>
                {userId && <Link to={`/seller/${encodeURIComponent(userId)}`} className={`${ghost} ms-auto`}>{tr("عرض الكل")}</Link>}</div>
            <PanelState loading={form === null && !error} error={error} empty={false} onRetry={load} />
            {form && (
                <form onSubmit={save} className="space-y-4">
                    <input aria-label={tr("اسم المتجر")} value={form.store_name} onChange={(e) => set("store_name", e.target.value)} placeholder={tr("اسم المتجر")} maxLength={100} className={field} data-testid="storefront-name" />
                    <textarea aria-label={tr("وصف المتجر")} value={form.store_description} onChange={(e) => set("store_description", e.target.value)} placeholder={tr("وصف المتجر")} maxLength={1000} rows={3} className={field} data-testid="storefront-description" />
                    <div className="grid sm:grid-cols-2 gap-4">
                        {imageField("logo", tr("شعار المتجر"), form.store_logo, logoFileRef)}
                        {imageField("cover", tr("غلاف المتجر"), form.store_cover, coverFileRef)}
                    </div>
                    <StorefrontHoursEditor value={form.hours}
                        onChange={(hours) => setForm((f) => (isRecord(f) ? { ...f, hours } : f))} />
                    <button type="submit" disabled={busy} className={btn} data-testid="storefront-save">{busy ? tr("جاري التحميل...") : tr("حفظ")}</button>
                </form>
            )}
            {crop && (
                <StoreImageCropper file={crop.file}
                    spec={STORE_IMAGE_SPECS[crop.kind]}
                    title={crop.kind === "logo" ? tr("قص شعار المتجر") : tr("قص غلاف المتجر")}
                    onCancel={() => setCrop(null)}
                    onDone={uploadCropped} />
            )}
        </section>
    );
}

/* 8 ─ Resend verification: POST /auth/resend-verification */
export function ResendVerificationButton() {
    const { user } = useAuth();
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    const [cooldown, setCooldown] = useState(0);
    const busyRef = useRef(false);
    useEffect(() => {
        if (!cooldown) return undefined;
        const t = setInterval(() => setCooldown((v) => Math.max(0, v - 1)), 1000);
        return () => clearInterval(t);
    }, [cooldown > 0]); // eslint-disable-line react-hooks/exhaustive-deps
    if (!isRecord(user) || user.email_verified === true) return null;
    const email = safeText(user.email, 254).trim();
    const resend = async () => {
        if (busyRef.current || cooldown > 0 || !email) return;
        busyRef.current = true; setBusy(true); setNotice("");
        try {
            // The server requires the address in the body (a bodyless
            // POST was a permanent 400); its generic anti-enumeration
            // success counts as sent for the signed-in owner.
            const { data } = await api.post("/auth/resend-verification", { email });
            setNotice(isRecord(data) && data.already_verified === true
                ? tr("بريدك موثّق بالفعل")
                : tr("تم إرسال رسالة التحقق. تحقق من بريدك."));
            setCooldown(60);
        } catch (e) { setNotice(errText(e, tr("تعذر إرسال رسالة التحقق"))); }
        finally { busyRef.current = false; setBusy(false); }
    };
    return (
        <section className={card} data-testid="resend-verification">
            <div className="flex items-center gap-3">
                <MailCheck className="w-5 h-5 text-[var(--primary-text)] shrink-0" />
                <div className="flex-1 min-w-0">
                    <h3 className={title}>{tr("إعادة إرسال رسالة التحقق")}</h3>
                    <p className={muted}>{email}</p>
                    {notice && <p role="status" className="text-xs font-arabic-body text-[var(--text)] mt-1">{safeText(notice, 300)}</p>}
                </div>
                <button type="button" disabled={busy || cooldown > 0 || !email} onClick={resend} className={btn} data-testid="resend-verification-btn">{busy ? tr("جاري التحميل...") : cooldown > 0 ? `${tr("إرسال")} (${cooldown})` : tr("إرسال")}</button>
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
    const seqRef = useRef(0);
    const busyRef = useRef(false);
    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        setError("");
        let sid = null;
        try { sid = safeId(localStorage.getItem("hp_ai_session_id")); } catch (_) { /* blocked storage: no local session */ }
        if (!sid) { setRows([]); return; }
        try {
            const { data } = await api.get("/ai/assistant/history", { params: { session_id: sid, limit: 50 } });
            if (seqRef.current === seq) setRows(normAiRows(data));
        } catch (e) { if (seqRef.current === seq) { setRows(null); setError(errText(e, tr("تعذر تحميل سجل المساعد"))); } }
    }, []);
    useEffect(() => { load(); }, [load]);
    const [clearing, setClearing] = useState(false);
    const clear = async () => {
        if (busyRef.current) return;
        let sid = null;
        try { sid = safeId(localStorage.getItem("hp_ai_session_id")); } catch (_) { /* blocked storage: clear UI only */ }
        busyRef.current = true; setClearing(true);
        try {
            if (sid) await api.delete("/ai/assistant/history", { params: { session_id: sid } });
            try { localStorage.removeItem("hp_ai_session_id"); } catch (_) {}
            try { localStorage.removeItem("hp_ai_history"); } catch (_) {}
            setRows([]);
            toast.success(tr("تم مسح سجل المساعد"));
        } catch (e) { toast.error(errText(e, tr("تعذر مسح سجل المساعد"))); }
        finally { busyRef.current = false; setClearing(false); }
    };
    return (
        <section className={card} data-testid="ai-history-panel">
            <div className={head}><Bot className="w-5 h-5 text-[var(--primary-text)]" /><h3 className={title}>{tr("سجل المساعد الذكي")}</h3>
                {(rows?.length > 0) && <button type="button" disabled={clearing} onClick={clear} className={`${danger} ms-auto`} data-testid="ai-history-clear"><Trash2 className="w-3.5 h-3.5 inline" /> {tr("مسح السجل")}</button>}</div>
            <PanelState loading={rows === null && !error} error={error} empty={rows?.length === 0} emptyText={tr("لا يوجد سجل للمساعد بعد")} onRetry={load} />
            <div className="space-y-2 max-h-80 overflow-y-auto">
                {(rows || []).map((m, i) => (
                    <div key={i} className={`rounded-2xl border border-[var(--border)] p-3 ${m.role === "user" ? "bg-[var(--primary)]/5" : ""}`}>
                        <p className="text-xs font-arabic font-bold text-[var(--text-muted)]">{m.role === "user" ? tr("أنت") : tr("المساعد الذكي")}{m.created_at ? ` · ${m.created_at}` : ""}</p>
                        <p className="text-sm font-arabic-body text-[var(--text)] whitespace-pre-wrap">{m.text}</p>
                    </div>
                ))}
            </div>
        </section>
    );
}

/* 5 ─ Support ticket detail + replies thread:
   GET /support/tickets/{id}, POST /support/tickets/{id}/replies */
export function SupportTicketThread({ ticketId, onReplied, admin = false }) {
    const { user } = useAuth();
    const [ticket, setTicket] = useState(null);
    const [error, setError] = useState("");
    const [reply, setReply] = useState("");
    const [busy, setBusy] = useState(false);
    const [attachFile, setAttachFile] = useState(null);
    const busyRef = useRef(false);
    const seqRef = useRef(0);
    const tid = safeId(ticketId);
    const base = admin ? "/admin/support/tickets" : "/support/tickets";
    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        setTicket(null); setError("");
        const loadFail = tr("تعذر تحميل البيانات");
        if (!tid) { setError(loadFail); return; }
        try {
            const { data } = await api.get(`${base}/${encodeURIComponent(tid)}`);
            if (!isRecord(data)) throw new Error("bad ticket payload");
            if (seqRef.current === seq) setTicket({
                messages: normSupportMessages(data),
                status: safeText(data.status, 64),
                attachments: Array.isArray(data.attachments)
                    ? data.attachments.filter(isRecord).slice(0, 50) : [],
                sla: isRecord(data.sla) ? data.sla : null,
                assigned_to: safeId(data.assigned_to),
                escalation_level: clampNum(data.escalation_level, 0, 3) ?? 0,
            });
        } catch (e) { if (seqRef.current === seq) { setTicket(null); setError(errText(e, loadFail)); } }
    }, [tid, base]);
    useEffect(() => { load(); }, [load]);
    const uploadAttachment = async () => {
        if (!attachFile) return undefined;
        const kind = String(attachFile.type || "").startsWith("image/")
            ? "image" : "document";
        const out = await uploadSignedFile({
            api, file: attachFile, kind, scope: "chat",
        });
        const mediaId = safeId(out?.media?.id);
        if (!mediaId) throw new Error("upload_failed");
        return [{ media_id: mediaId,
            file_name: safeText(attachFile.name, 180) }];
    };
    const send = async (e) => {
        e.preventDefault();
        const message = safeText(reply.trim(), 4000);
        if (!message || !tid || busyRef.current) return;
        busyRef.current = true; setBusy(true);
        try {
            const attachments = await uploadAttachment();
            await api.post(admin
                ? `/admin/support/tickets/${encodeURIComponent(tid)}/replies`
                : `/support/tickets/${encodeURIComponent(tid)}/replies`,
                { message, ...(attachments ? { attachments } : {}) });
            setReply(""); setAttachFile(null);
            await load();
            if (typeof onReplied === "function") onReplied();
        } catch (err) { toast.error(errText(err, tr("تعذر الحفظ"))); }
        finally { busyRef.current = false; setBusy(false); }
    };
    const closeReopen = async (close) => {
        if (!tid || busyRef.current) return;
        busyRef.current = true; setBusy(true);
        try {
            await api.post(`/support/tickets/${encodeURIComponent(tid)}/${close ? "close" : "reopen"}`);
            await load();
            if (typeof onReplied === "function") onReplied();
        } catch (err) { toast.error(errText(err, tr("تعذر الحفظ"))); }
        finally { busyRef.current = false; setBusy(false); }
    };
    const download = async (att) => {
        const attId = safeId(att?.id);
        if (!tid || !attId) return;
        try {
            const { data } = await api.get(
                `/support/tickets/${encodeURIComponent(tid)}/attachments/${encodeURIComponent(attId)}`);
            const url = typeof data?.url === "string" ? data.url : "";
            if (url.startsWith("https://")) window.open(url, "_blank", "noopener");
            else toast.error(tr("تعذر تحميل البيانات"));
        } catch (err) { toast.error(errText(err, tr("تعذر تحميل البيانات"))); }
    };
    const messages = Array.isArray(ticket?.messages) ? ticket.messages : [];
    const attachments = Array.isArray(ticket?.attachments) ? ticket.attachments : [];
    const statusLabel = { open: tr("مفتوحة"), waiting_user: tr("بانتظار ردك"),
        waiting_support: tr("بانتظار الدعم"), closed: tr("مغلقة") }[ticket?.status] || "";
    return (
        <div className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)]/50 p-3" data-testid={`support-thread-${tid}`}>
            <PanelState loading={ticket === null && !error} error={error} empty={ticket !== null && messages.length === 0} emptyText={tr("لا توجد ردود بعد")} onRetry={load} />
            {ticket && <div className="flex flex-wrap items-center gap-2 mb-2 text-xs font-arabic-body text-[var(--text-muted)]">
                {statusLabel && <span className="rounded-full px-2.5 py-1 bg-[var(--primary)]/10 text-[var(--primary-text)] font-bold">{statusLabel}</span>}
                {ticket.escalation_level > 0 && <span>{tr("مستوى التصعيد")}: {ticket.escalation_level}</span>}
                {ticket.sla?.first_response_due_at && <span>{tr("مهلة أول رد")}: {safeDate(ticket.sla.first_response_due_at)}</span>}
                {ticket.sla?.resolution_due_at && <span>{tr("مهلة الحل")}: {safeDate(ticket.sla.resolution_due_at)}</span>}
                {(ticket.sla?.first_response_breached || ticket.sla?.resolution_breached) && <span className="text-[var(--danger)] font-bold">{tr("تجاوزت المهلة")}</span>}
                {!admin && ticket.status !== "closed" && <button type="button" disabled={busy} onClick={() => closeReopen(true)} className={ghost} data-testid={`support-close-${tid}`}>{tr("إغلاق التذكرة")}</button>}
                {!admin && ticket.status === "closed" && <button type="button" disabled={busy} onClick={() => closeReopen(false)} className={ghost} data-testid={`support-reopen-${tid}`}>{tr("إعادة فتح التذكرة")}</button>}
            </div>}
            <div className="space-y-2">
                {messages.map((m) => (
                    <div key={m.id} className={`rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 ${m.author_id && m.author_id === safeId(user?.id) ? "border-[var(--primary)]/40" : ""}`}>
                        <p className="text-xs font-arabic font-bold text-[var(--text-muted)]">
                            {m.author_id && m.author_id === safeId(user?.id) ? tr("أنت") : tr("فريق الدعم")}
                            {m.created_at ? ` · ${m.created_at}` : ""}
                        </p>
                        <p className="text-sm font-arabic-body text-[var(--text)] whitespace-pre-wrap">{m.message}</p>
                    </div>
                ))}
            </div>
            {attachments.length > 0 && <div className="mt-3 space-y-1" data-testid={`support-attachments-${tid}`}>
                <p className="text-xs font-arabic font-bold text-[var(--text-muted)]">{tr("المرفقات")}</p>
                {attachments.map((att) => (
                    <button key={safeId(att.id)} type="button" onClick={() => download(att)}
                        className="block min-h-12 text-sm font-arabic-body text-[var(--primary-text)] underline"
                        data-testid={`support-attachment-${safeId(att.id)}`}>
                        {safeText(att.file_name, 180) || tr("مرفق")}
                    </button>
                ))}
            </div>}
            {ticket?.status !== "closed" && <form onSubmit={send} className="flex flex-wrap gap-2 mt-3">
                <input aria-label={tr("اكتب ردك")} value={reply} onChange={(e) => setReply(e.target.value)} placeholder={tr("اكتب ردك")} maxLength={4000} className={`${field} flex-1 min-w-48`} data-testid={`support-reply-input-${tid}`} />
                <label className={`${ghost} cursor-pointer`}>
                    {attachFile ? safeText(attachFile.name, 60) : tr("إرفاق ملف")}
                    <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf,.doc,.docx" className="hidden"
                        aria-label={tr("إرفاق ملف")} data-testid={`support-attach-${tid}`}
                        onChange={(e) => setAttachFile(e.target.files?.[0] || null)} />
                </label>
                <button type="submit" disabled={busy || !reply.trim()} className={`${btn} shrink-0 inline-flex items-center gap-1`} data-testid={`support-reply-send-${tid}`}>
                    <Send className="w-3.5 h-3.5" /> {tr("إرسال الرد")}
                </button>
            </form>}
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
    const busyRef = useRef(false);
    const uid = safeId(userId);
    const selfId = safeId(user?.id);
    useEffect(() => {
        setBlocked(null);
        if (!isRecord(user) || !uid || selfId === uid) { setBlocked(false); return; }
        let cancelled = false;
        api.get(`/blocks/${encodeURIComponent(uid)}/status`).then(({ data }) => { if (!cancelled) { const b = blockedByMeOf(data); setBlocked(b); if (typeof onStatus === "function") onStatus(b); } })
            .catch(() => { if (!cancelled) setBlocked(null); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user, selfId, uid]);
    if (blocked !== true) return null;
    const unblock = async () => {
        if (!uid || busyRef.current) return;
        busyRef.current = true; setBusy(true);
        try { await api.delete(`/blocks/${encodeURIComponent(uid)}`); setBlocked(false); if (typeof onStatus === "function") onStatus(false); toast.success(tr("تم إلغاء الحظر")); }
        catch (e) { toast.error(errText(e, tr("تعذر إلغاء الحظر"))); }
        finally { busyRef.current = false; setBusy(false); }
    };
    return (
        <div role="alert" data-testid="blocked-banner" className="flex items-center gap-3 bg-[var(--danger)]/10  border border-[var(--danger)]/50 rounded-2xl px-4 py-3">
            <div className="flex-1 min-w-0">
                <p className="font-arabic font-bold text-sm text-[var(--danger)] ">{tr("هذا المستخدم محظور")}</p>
                <p className="text-xs font-arabic-body text-[var(--danger)]/80 ">{tr("لن تتمكن من مراسلة هذا المستخدم")}</p>
            </div>
            <button type="button" disabled={busy} onClick={unblock} className={danger} data-testid="unblock-btn">{tr("إلغاء الحظر")}</button>
        </div>
    );
}

export function BlockToggleButton({ userId }) {
    const { user } = useAuth();
    const [blocked, setBlocked] = useState(null);
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const uid = safeId(userId);
    const selfId = safeId(user?.id);
    useEffect(() => {
        setBlocked(null);
        if (!isRecord(user) || !uid || selfId === uid) { setBlocked(false); return; }
        let cancelled = false;
        api.get(`/blocks/${encodeURIComponent(uid)}/status`).then(({ data }) => { if (!cancelled) setBlocked(blockedByMeOf(data)); })
            .catch(() => { if (!cancelled) setBlocked(null); });
        return () => { cancelled = true; };
    }, [user, selfId, uid]);
    if (!isRecord(user) || !uid || selfId === uid || blocked === null) return null;
    const toggle = async () => {
        if (busyRef.current) return;
        busyRef.current = true;
        if (blocked !== true) {
            let confirmed = false;
            try { confirmed = await confirmDialog(tr("حظر هذا المستخدم")); } catch (_) { confirmed = false; }
            if (!confirmed) { busyRef.current = false; return; }
        }
        setBusy(true);
        try {
            if (blocked === true) { await api.delete(`/blocks/${encodeURIComponent(uid)}`); toast.success(tr("تم إلغاء الحظر")); }
            else { await api.post(`/blocks/${encodeURIComponent(uid)}`); toast.success(tr("هذا المستخدم محظور")); }
            setBlocked(blocked !== true);
        } catch (e) { toast.error(errText(e, blocked === true ? tr("تعذر إلغاء الحظر") : tr("تعذر الحظر"))); }
        finally { busyRef.current = false; setBusy(false); }
    };
    return (
        <button type="button" disabled={busy} onClick={toggle} data-testid="block-toggle-btn"
            className="flex items-center gap-2 px-4 py-2 rounded-xl border border-[var(--danger)]/60 text-[var(--danger)] font-arabic font-bold text-sm disabled:opacity-50 min-h-12">
            {blocked ? tr("إلغاء الحظر") : tr("حظر")}
        </button>
    );
}

/* S08-C: web report-user entry (was missing). Canonical reason +
   optional details via ReportDialog; failure stays visible. */
export function ReportUserButton({ userId, userName = "" }) {
    const { user } = useAuth();
    const [open, setOpen] = useState(false);
    const uid = safeId(userId);
    const selfId = safeId(user?.id);
    if (!isRecord(user) || !uid || selfId === uid) return null;
    return (
        <>
            <button type="button" onClick={() => setOpen(true)}
                data-testid="report-user-btn"
                className="flex items-center gap-2 px-4 py-2 rounded-xl border border-[var(--danger)]/60 text-[var(--danger)] font-arabic font-bold text-sm min-h-12">
                {tr("الإبلاغ عن المستخدم")}
            </button>
            <ReportDialog open={open} title={tr("الإبلاغ عن المستخدم")}
                contextPreview={typeof userName === "string" ? userName : ""}
                initialReason="scam" onClose={() => setOpen(false)}
                onSubmit={async (reason, details) => {
                    await api.post("/reports", {
                        target_type: "user", target_id: uid, reason, details,
                    });
                    toast.success(tr("تم استلام بلاغك"));
                }} />
        </>
    );
}
