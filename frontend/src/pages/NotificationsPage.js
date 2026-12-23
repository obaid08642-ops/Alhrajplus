import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Bell, Check, CheckCheck, MessageCircle, Tag, Hammer, CheckCircle2, XCircle, Megaphone } from "lucide-react";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n, tr } from "@/contexts/I18nContext";
import { useChatSocket } from "@/lib/useChatSocket";
import { notificationUrl } from "@/lib/notificationLinks";

const safeText = (v) => (typeof v === "string" ? v : (typeof v === "number" && Number.isFinite(v) ? String(v) : ""));
const safeDetail = (e, fallback) => { const d = e?.response?.data?.detail; return typeof d === "string" && d ? d : fallback; };
const sanitizeItems = (raw) => (Array.isArray(raw) ? raw : []).filter((x) => x && typeof x === "object" && x.id != null).map((x) => ({ ...x, title: safeText(x.title), body: safeText(x.body), read: Boolean(x.read) }));
const safeDateLabel = (v, locale) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }); };

const ICONS = { new_message: MessageCircle, listing_offer: Tag, listing_offer_update: CheckCircle2, listing_approved: CheckCircle2, listing_rejected: XCircle, price_drop: Tag, auction: Hammer, comment: MessageCircle, comment_reply: MessageCircle, admin_broadcast: Megaphone };

export default function NotificationsPage() {
    const { user } = useAuth();
    const { lang } = useI18n();
    const { subscribe } = useChatSocket();
    const locale = lang === "ar" ? "ar-SA" : lang === "fr" ? "fr-FR" : lang === "tr" ? "tr-TR" : "en-US";
    const direction = lang === "ar" ? "rtl" : "ltr";
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [markingAll, setMarkingAll] = useState(false);
    const markingAllRef = useRef(false);
    const markingOneRef = useRef(new Set());
    const loadSeqRef = useRef(0);
    const load = useCallback(async () => { if (!user) return; const seq = ++loadSeqRef.current; setLoading(true); setError(""); try { const { data } = await api.get("/notifications", { params: { limit: 100 } }); if (seq !== loadSeqRef.current) return; setItems(sanitizeItems(Array.isArray(data) ? data : data?.items)); } catch (e) { if (seq === loadSeqRef.current) setError(safeDetail(e, tr("تعذر تحميل الإشعارات"))); } finally { if (seq === loadSeqRef.current) setLoading(false); } }, [user]);
    useEffect(() => { load(); const off = subscribe("message", load); const offOffer = subscribe("listing_offer", load); return () => { off?.(); offOffer?.(); }; }, [load, subscribe]);
    const markOne = async (id) => { if (id == null || markingOneRef.current.has(id)) return; markingOneRef.current.add(id); setItems((xs) => xs.map((n) => n.id === id ? { ...n, read: true } : n)); try { await api.post(`/notifications/${encodeURIComponent(id)}/read`); } catch (e) { setItems((xs) => xs.map((n) => n.id === id ? { ...n, read: false } : n)); setError(safeDetail(e, tr("تعذر تحديث الإشعارات"))); } finally { markingOneRef.current.delete(id); } };
    const markAll = async () => { if (markingAllRef.current) return; markingAllRef.current = true; setMarkingAll(true); try { await api.post("/notifications/read-all"); setItems((xs) => xs.map((n) => ({ ...n, read: true }))); } catch (e) { setError(safeDetail(e, tr("تعذر تحديث الإشعارات"))); } finally { markingAllRef.current = false; setMarkingAll(false); } };
    if (!user) return <main className="max-w-3xl mx-auto px-4 py-16 text-center font-arabic-body">{tr("سجل الدخول لعرض الإشعارات")}</main>;
    return <main className="w-full max-w-3xl mx-auto px-3 sm:px-6 py-6 pb-24 overflow-x-hidden" dir={direction} data-testid="notifications-page"><div className="flex items-center justify-between mb-5"><div><h1 className="font-arabic font-black text-2xl text-[var(--text)] flex items-center gap-2"><Bell className="w-6 h-6 text-[var(--primary)]" />{tr("الإشعارات")}</h1><p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{tr("رسائل فورية، عروض، تحديثات الإعلانات والتنبيهات المهمة")}</p></div>{items.some((n) => !n.read) && <button type="button" onClick={markAll} disabled={markingAll} aria-busy={markingAll} className="min-h-[44px] px-3 py-2 disabled:opacity-50 rounded-xl bg-[var(--surface)] border border-[var(--border)] text-xs font-arabic font-bold flex items-center gap-1"><CheckCheck className="w-4 h-4" />{tr("تعليم الكل كمقروء")}</button>}</div>{error && <div role="alert" className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-700 font-arabic-body flex items-center justify-between gap-3"><span>{error}</span><button type="button" onClick={load} className="min-h-[44px] px-2 font-bold underline">{tr("إعادة المحاولة")}</button></div>}{loading ? <div role="status" aria-live="polite" className="py-16 text-center text-[var(--text-muted)] font-arabic-body">{tr("جاري التحميل...")}</div> : items.length === 0 ? <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-12 text-center text-[var(--text-muted)] font-arabic-body"><Bell className="w-10 h-10 mx-auto mb-3 opacity-40" />{tr("لا توجد إشعارات بعد")}</div> : <div className="w-full max-w-2xl mx-auto bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden">{items.map((n) => { const Icon = ICONS[n.type] || Bell; return <Link key={n.id} to={notificationUrl(n)} state={{ fromNotification: true }} onClick={() => !n.read && markOne(n.id)} className={`flex gap-3 p-4 min-w-0 overflow-hidden border-b border-[var(--border)] last:border-0 hover:bg-[var(--surface-elevated)] ${!n.read ? "bg-[var(--primary)]/5" : ""}`}><div className="w-10 h-10 rounded-full bg-[var(--surface-elevated)] flex items-center justify-center shrink-0 text-[var(--primary)]"><Icon className="w-5 h-5" /></div><div className="min-w-0 flex-1"><div className="flex items-center gap-2 min-w-0"><h2 className="font-arabic font-bold text-sm text-[var(--text)] truncate min-w-0">{n.title}</h2>{!n.read && <span className="w-2 h-2 rounded-full bg-[var(--primary)]" />}</div>{n.body && <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1 line-clamp-2">{n.body}</p>}<time className="block text-[10px] text-[var(--text-muted)] mt-2">{safeDateLabel(n.created_at || n.ts, locale)}</time></div>{!n.read && <Check className="w-4 h-4 text-[var(--primary)] shrink-0" />}</Link>; })}</div>}</main>;
}
