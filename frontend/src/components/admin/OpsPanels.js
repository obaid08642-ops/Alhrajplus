import { useCallback, useEffect, useRef, useState } from "react";
import { Flag, ImageOff, Mail, RefreshCw, Trash2, ScanSearch } from "lucide-react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { toast } from "sonner";
import { confirmDialog, promptDialog } from "@/lib/appDialog";
import AdminLoadError from "@/components/admin/AdminLoadError";

// Phase 4 slice 4W-web item 7: admin feature-flags panel
// (GET/PUT /admin/feature-flags) and media-cleanup action panel
// (POST /admin/media-cleanup/scan, POST /admin/media-cleanup/delete,
// GET /admin/media-cleanup/log). Scan never deletes; deletion needs an
// explicit selection + confirmation.

const card = "bg-[var(--surface)] rounded-3xl border border-[var(--border)] p-5";
const muted = "text-xs text-[var(--text-muted)] font-arabic-body";
const btn = "bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-4 py-2 min-h-[48px] text-xs font-arabic font-bold disabled:opacity-50 inline-flex items-center gap-1.5";
const ghost = "rounded-full px-3 py-1.5 min-h-[48px] text-xs font-arabic font-bold border border-[var(--border)] text-[var(--text-muted)] disabled:opacity-50 inline-flex items-center gap-1";
// safe-helpers-start
const safeText=(v,max=300)=>typeof v==="string"?v.slice(0,max):typeof v==="number"&&Number.isFinite(v)?String(v).slice(0,max):"";
const safeNum=(v,min=0,max=1000000000)=>{const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):0;};
const clampInt=(v,min,max,fb)=>{if(v===""||v==null||typeof v==="boolean")return fb;const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.floor(n))):fb;};
const safeId=(v)=>{const s=safeText(v,128).trim();return /^[A-Za-z0-9._~-]+$/.test(s)?s:"";};
const isObj=(v)=>!!v&&typeof v==="object"&&!Array.isArray(v);
const safeBool=(v)=>v===true||v===1;
const errText=(e,fallback)=>{const d=e?.response?.data?.detail;return typeof d==="string"&&d?d.slice(0,300):fallback;};
const safeCountry=(v)=>{const s=typeof v==="string"?v.trim().toUpperCase():"";return /^[A-Z]{2}$/.test(s)?s:"";};
const safeDate=(v)=>{if(typeof v==="number"&&Number.isFinite(v)){const d=new Date(v);return Number.isFinite(d.getTime())?d.toISOString():"";}const s=safeText(v,64).trim();return s&&Number.isFinite(Date.parse(s))?s:"";};
// safe-helpers-end

// Earned-only coins/referral flags are live features; payment-economy flags stay hidden.
const ECONOMY_FLAG_RE=/wallet|showcase|stake|wager|affiliate|share_reward|meetup|\bads\b|payment|premium|subscription/i;
// Non-actionable flags stay hidden: image_search has no provider
// (S14, enabling it changed nothing) and kyc_identity_verification
// is env-only under the S09 legal lock (stored values are ignored
// server-side) -- presenting either as a working toggle was false.
const NON_ACTIONABLE_FLAGS=new Set(["image_search","kyc_identity_verification"]);
const normFlagsMap=(v)=>{if(!isObj(v))return{};const out={};for(const[k,val]of Object.entries(v).slice(0,200)){const name=safeText(k,80).trim();if(/^[A-Za-z0-9_.-]+$/.test(name)&&name!=="__proto__"&&!ECONOMY_FLAG_RE.test(name)&&!NON_ACTIONABLE_FLAGS.has(name))out[name]=safeBool(val);}return out;};
const normFeatureFlags=(data)=>({flags:normFlagsMap(data?.flags),updated_at:safeDate(data?.updated_at)||null});
const normLiveInfra=(d)=>isObj(d)?{streaming:d.streaming==="configured"?"configured":"not_configured",state:safeText(d.state,80)}:null;
const normScan=(d)=>{
    if(!isObj(d))return null;
    const seen=new Set();const orphans=[];
    for(const o of (Array.isArray(d.orphans)?d.orphans:[])){
        if(!isObj(o))continue;
        const publicId=safeText(o.public_id,300).trim();
        if(!publicId||seen.has(publicId))continue;
        seen.add(publicId);
        orphans.push({public_id:publicId,resource_type:["image","video","raw"].includes(o.resource_type)?o.resource_type:"image",bytes:safeNum(o.bytes,0,1000000000000)});
        if(orphans.length>=200)break;
    }
    if(!orphans.length&&Array.isArray(d.orphan_keys)){
        for(const key of d.orphan_keys){
            const publicId=safeText(key,512).trim();
            if(!publicId||seen.has(publicId))continue;
            seen.add(publicId);
            orphans.push({public_id:publicId,resource_type:"raw",bytes:0});
            if(orphans.length>=200)break;
        }
    }
    const oc=d.orphans_count;
    return{scanned:safeNum(d.scanned),orphans,orphans_count:typeof oc==="number"&&Number.isFinite(oc)?Math.min(1000000000,Math.max(0,Math.floor(oc))):orphans.length,country_code:safeCountry(d.country_code)};
};
const normCleanupLog=(data)=>(Array.isArray(data?.items)?data.items:[]).filter(isObj).slice(0,20).map((row)=>({
    id:safeText(row.id,128),at:safeDate(row.at??row.created_at),listing_id:safeText(row.listing_id,128),
    summary:isObj(row.summary)?Object.fromEntries(Object.entries(row.summary).slice(0,20).map(([k,v])=>[safeText(k,80),safeText(v,120)]).filter(([k])=>k))
        :{action:safeText(row.action,40),country:safeText(row.country_code,8),dry_run:row.dry_run===1||row.dry_run===true?"1":"0",expired:String(safeNum(row.expired_intents)),orphans:String(safeNum(row.orphan_keys)),deleted:String(safeNum(row.deleted_objects)),freed_bytes:String(safeNum(row.freed_bytes,0,1000000000000))},
}));


export function FeatureFlagsPanel() {
    const [liveInfra, setLiveInfra] = useState(null);
    const [liveInfraError, setLiveInfraError] = useState("");
    useEffect(() => {
        // Camera-live seam status (honest label; flag off and
        // missing provider legs both read not_configured).
        let cancelled = false;
        api.get("/admin/live-infra")
            .then(({ data }) => { if (!cancelled) setLiveInfra(normLiveInfra(data)); })
            .catch((e) => { if (!cancelled) { setLiveInfra(null); setLiveInfraError(errText(e, tr("تعذر تحميل البيانات"))); } });
        return () => { cancelled = true; };
    }, []);
    const [flags, setFlags] = useState(null);
    const [updatedAt, setUpdatedAt] = useState(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState("");
    const loadSeq = useRef(0);
    const busyRef = useRef(new Set());
    const load = useCallback(async () => {
        const seq = ++loadSeq.current;
        setError("");
        try {
            const { data } = await api.get("/admin/feature-flags");
            if (seq !== loadSeq.current) return;
            const norm = normFeatureFlags(data);
            setFlags(norm.flags);
            setUpdatedAt(norm.updated_at);
        } catch (e) { if (seq === loadSeq.current) { setFlags(null); setError(errText(e, tr("تعذر تحميل أعلام الميزات"))); } }
    }, []);
    useEffect(() => { load(); }, [load]);
    const toggle = async (name) => {
        if (!isObj(flags) || !Object.prototype.hasOwnProperty.call(flags, name) || busyRef.current.has(name)) return;
        const next = !flags[name];
        busyRef.current.add(name);
        setBusy(name);
        try {
            const { data } = await api.put("/admin/feature-flags", { flags: { [name]: next } });
            const norm = normFeatureFlags(data);
            setFlags(Object.keys(norm.flags).length ? norm.flags : (prev) => ({ ...(isObj(prev) ? prev : {}), [name]: next }));
            if (norm.updated_at) setUpdatedAt(norm.updated_at);
            toast.success(tr("تم تحديث أعلام الميزات"));
        } catch (e) { toast.error(errText(e, tr("تعذر تحديث أعلام الميزات"))); }
        finally { busyRef.current.delete(name); setBusy(""); }
    };
    return (
        <div className={card} data-testid="admin-feature-flags-panel">
            <div className="flex items-center gap-2 mb-1">
                <Flag className="w-5 h-5 text-[var(--primary-text)]" />
                <h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("أعلام تشغيل الميزات")}</h2>
                <button type="button" onClick={load} className={`${ghost} ms-auto`}><RefreshCw className="w-4 h-4" /> {tr("تحديث")}</button>
            </div>
            {updatedAt && <p className={`${muted} mb-3`}>{tr("آخر تحديث")}: {new Date(updatedAt).toLocaleString()}</p>}
            {liveInfraError && <p className="text-xs font-arabic-body text-[var(--danger)] mb-3" role="alert" data-testid="live-infra-error">{liveInfraError}</p>}
            {liveInfra && (
                <p className={`${muted} mb-3`} data-testid="live-infra-status">
                    {tr("بث الكاميرا المباشر")}{": "}
                    {liveInfra.streaming === "configured"
                        ? tr("مهيّأ")
                        : tr("غير مهيّأ — الغرفة نصية فقط")}
                    {" ("}{liveInfra.state}{")"}
                </p>
            )}
            {error ? (
                <div role="alert" className="flex items-center gap-3"><p className="flex-1 text-xs font-arabic-body text-[var(--danger)]">{error}</p>
                    <button type="button" onClick={load} className={ghost}>{tr("إعادة المحاولة")}</button></div>
            ) : flags === null ? <p className={muted}>{tr("جاري التحميل...")}</p>
            : Object.keys(flags).length === 0 ? <p className={muted}>{tr("لا توجد بيانات بعد")}</p>
            : (
                <div className="space-y-2">
                    {Object.entries(flags).map(([name, value]) => (
                        <div key={name} className="flex items-center gap-3 rounded-2xl border border-[var(--border)] p-3" data-testid={`feature-flag-${name}`}>
                            <span className="flex-1 font-mono text-sm text-[var(--text)]" dir="ltr">{name}</span>
                            <span className={`text-xs font-arabic font-bold rounded-full px-2 py-1 ${value ? "bg-[var(--success)]/15 text-[var(--success)]" : "bg-[var(--surface-elevated)] text-[var(--text-muted)]"}`}>{value ? tr("مفعّل") : tr("معطّل")}</span>
                            <button type="button" disabled={busy === name} onClick={() => toggle(name)} className={ghost} data-testid={`feature-flag-toggle-${name}`}>
                                {value ? tr("تعطيل") : tr("تفعيل")}
                            </button>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

export function MediaCleanupPanel() {
    const [storage, setStorage] = useState(null);
    const [scan, setScan] = useState(null);
    const [selected, setSelected] = useState({});
    const [log, setLog] = useState(null);
    const [logError, setLogError] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState("");
    const logSeq = useRef(0);
    const busyRef = useRef(new Set());
    const loadLog = useCallback(async () => {
        const seq = ++logSeq.current;
        setLogError("");
        try { const { data } = await api.get("/admin/media-cleanup/log", { params: { limit: 20 } }); if (seq === logSeq.current) setLog(normCleanupLog(data)); }
        catch (e) { if (seq === logSeq.current) { setLog(null); setLogError(errText(e, tr("تعذر تحميل البيانات"))); } }
    }, []);
    useEffect(() => { loadLog(); }, [loadLog]);
    useEffect(() => {
        let active = true;
        api.get("/media/storage/status").then(({ data }) => {
            if (!active || !data || typeof data !== "object") return;
            setStorage({
                configured: data.configured === true,
                provider: typeof data.provider === "string" ? data.provider.slice(0, 40) : "",
                readyObjects: safeNum(data.usage?.ready_objects),
                readyBytes: safeNum(data.usage?.ready_bytes),
            });
        }).catch(() => { if (active) setStorage(null); });
        return () => { active = false; };
    }, []);
    const runScan = async () => {
        if (busyRef.current.has("scan")) return;
        busyRef.current.add("scan");
        setBusy("scan"); setError("");
        try {
            const { data } = await api.post("/admin/media-cleanup/scan", null, { params: { folder: "listings", max_resources: 200 } });
            const norm = normScan(data);
            if (!norm) throw new Error("scan");
            setScan(norm); setSelected({});
        } catch (e) { setScan(null); setError(errText(e, tr("تعذر الفحص"))); }
        finally { busyRef.current.delete("scan"); setBusy(""); }
    };
    const orphans = Array.isArray(scan?.orphans) ? scan.orphans : [];
    const chosen = orphans.filter((o) => selected[o.public_id]);
    const deleteChosen = async () => {
        if (!chosen.length || busyRef.current.has("delete")) return;
        busyRef.current.add("delete");
        try {
            if (!await confirmDialog(`${tr("حذف المحدد")}: ${chosen.length}`)) return;
            setBusy("delete");
            const { data } = await api.post("/admin/media-cleanup/delete", {
                orphan_keys: chosen.slice(0, 200).map((o) => o.public_id),
                items: chosen.slice(0, 200).map((o) => ({ public_id: o.public_id, resource_type: o.resource_type })),
                confirm: true,
            });
            const deleted = safeNum(data?.deleted_objects ?? data?.deleted);
            toast.success(`${tr("تم حذف الوسائط اليتيمة")}: ${deleted}`);
            setScan((s) => s ? { ...s, orphans: orphans.filter((o) => !selected[o.public_id]), orphans_count: Math.max(0, safeNum(s.orphans_count) - deleted) } : s);
            setSelected({});
            loadLog();
        } catch (e) { toast.error(errText(e, tr("تعذر الحذف"))); }
        finally { busyRef.current.delete("delete"); setBusy(""); }
    };
    return (
        <div className={`${card} mt-4`} data-testid="admin-media-cleanup-panel">
            <div className="flex items-center gap-2 mb-3">
                <ImageOff className="w-5 h-5 text-[var(--primary-text)]" />
                <h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("تنظيف الوسائط")}</h2>
                <button type="button" disabled={busy === "scan"} onClick={runScan} className={`${btn} ms-auto`} data-testid="media-cleanup-scan">
                    <ScanSearch className="w-4 h-4" /> {busy === "scan" ? tr("جاري التحميل...") : tr("فحص")}
                </button>
            </div>
            {storage && (
                <p className={`${muted} mb-3`} data-testid="media-storage-status">
                    {storage.provider || "r2"} · {storage.configured ? tr("مفعّل") : tr("معطّل")}
                    {" · "}{storage.readyObjects.toLocaleString()} · {Math.round(storage.readyBytes / 1048576).toLocaleString()} MB
                </p>
            )}
            {error && <div role="alert" className="flex items-center gap-3 mb-3"><p className="flex-1 text-xs font-arabic-body text-[var(--danger)]">{error}</p>
                <button type="button" onClick={runScan} className={ghost}>{tr("إعادة المحاولة")}</button></div>}
            {scan && (
                <div data-testid="media-cleanup-result">
                    <p className={`${muted} mb-3`}>
                        {tr("تم الفحص")}: {safeNum(scan.scanned).toLocaleString()} · {tr("الأيتام")}: {safeNum(scan.orphans_count).toLocaleString()}
                    </p>
                    {orphans.length === 0 ? <p className={muted}>{tr("لا توجد عناصر يتيمة")}</p> : (
                        <>
                            <div className="space-y-1.5 max-h-80 overflow-y-auto">
                                {orphans.map((o) => (
                                    <label key={o.public_id} className="flex items-center gap-2 min-h-[48px] rounded-xl border border-[var(--border)] px-3 py-2 text-xs cursor-pointer" data-testid={`orphan-${o.public_id}`}>
                                        <input type="checkbox" className="w-5 h-5 shrink-0" checked={!!selected[o.public_id]} onChange={(e) => setSelected((s) => ({ ...s, [o.public_id]: e.target.checked }))} />
                                        <span className="flex-1 font-mono truncate text-[var(--text)]" dir="ltr">{o.public_id}</span>
                                        <span className={muted}>{o.resource_type || ""}{o.bytes ? ` · ${Math.round(o.bytes / 1024)} KB` : ""}</span>
                                    </label>
                                ))}
                            </div>
                            <button type="button" disabled={busy === "delete" || chosen.length === 0} onClick={deleteChosen}
                                className="mt-3 bg-[var(--danger)] text-[var(--on-danger)] rounded-full px-4 py-2 min-h-[48px] text-xs font-arabic font-bold disabled:opacity-50 inline-flex items-center gap-1.5" data-testid="media-cleanup-delete">
                                <Trash2 className="w-4 h-4" /> {tr("حذف المحدد")} ({chosen.length})
                            </button>
                        </>
                    )}
                </div>
            )}
            <h3 className="font-arabic font-bold text-sm text-[var(--text)] mt-5 mb-2">{tr("سجل التنظيف")}</h3>
            {logError ? <AdminLoadError message={logError} onRetry={loadLog} testId="media-log-load-error" />
                : log === null ? <p className={muted}>{tr("جاري التحميل...")}</p>
                : log.length === 0 ? <p className={muted}>{tr("لا توجد بيانات بعد")}</p>
                : <div className="space-y-1.5">{log.map((row, i) => (
                    <div key={row.id || i} className="rounded-xl border border-[var(--border)] px-3 py-2 text-xs font-arabic-body text-[var(--text-muted)]">
                        {row.at ? new Date(row.at).toLocaleString() : ""}{row.listing_id ? ` · ${row.listing_id}` : ""}{row.summary ? ` · ${Object.entries(row.summary).map(([k, v]) => `${k}: ${v}`).join(" · ")}` : ""}
                    </div>))}</div>}
        </div>
    );
}

// Admin tools: demo-listings purge (DELETE /admin/demo-listings),
// digest test
// (POST /admin/digest/test).
export function AdminToolsPanel() {
    const [busy, setBusy] = useState("");
    const busyRef = useRef(new Set());

    const deleteDemo = async () => {
        if (busyRef.current.has("demo")) return;
        busyRef.current.add("demo");
        try {
            if (!await confirmDialog(tr("سيتم حذف جميع الإعلانات التجريبية نهائياً. متابعة؟"))) return;
            setBusy("demo");
            const { data } = await api.delete("/admin/demo-listings", { params: { confirm: "DELETE_DEMO" } });
            toast.success(`${tr("تم حذف الإعلانات التجريبية")}: ${safeNum(data?.deleted)}`);
        } catch (err) { toast.error(errText(err, tr("تعذر حذف الإعلانات التجريبية"))); }
        finally { busyRef.current.delete("demo"); setBusy(""); }
    };

    const testDigest = async () => {
        if (busyRef.current.has("digest")) return;
        busyRef.current.add("digest");
        setBusy("digest");
        try {
            const { data } = await api.post("/admin/digest/test");
            if (data?.sent === true) toast.success(tr("تم إرسال الملخص التجريبي"));
            else toast.error(tr("تعذر إرسال الملخص التجريبي"));
        } catch (err) { toast.error(errText(err, tr("تعذر إرسال الملخص التجريبي"))); }
        finally { busyRef.current.delete("digest"); setBusy(""); }
    };

    return (
        <div className={`${card} mt-4`} data-testid="admin-tools-panel">
            <div className="flex items-center gap-2 mb-3">
                <Flag className="w-5 h-5 text-[var(--primary-text)]" />
                <h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("أدوات الإدارة")}</h2>
            </div>
            <div className="flex flex-wrap gap-2 mt-4">
                <button type="button" disabled={busy === "digest"} onClick={testDigest} className={ghost} data-testid="admin-digest-test">
                    <Mail className="w-4 h-4" /> {busy === "digest" ? tr("جاري التحميل...") : tr("إرسال ملخص يومي تجريبي")}
                </button>
                <button type="button" disabled={busy === "demo"} onClick={deleteDemo}
                    className="rounded-full px-3 py-1.5 min-h-[48px] text-xs font-arabic font-bold border border-[var(--danger)]/40 text-[var(--danger)] disabled:opacity-50 inline-flex items-center gap-1"
                    data-testid="admin-demo-listings-delete">
                    <Trash2 className="w-4 h-4" /> {busy === "demo" ? tr("جاري التحميل...") : tr("حذف الإعلانات التجريبية")}
                </button>
            </div>
        </div>
    );
}
