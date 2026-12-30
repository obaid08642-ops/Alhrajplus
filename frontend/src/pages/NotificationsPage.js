import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Bell, Check, CheckCheck, MessageCircle, Tag, Hammer, CheckCircle2, XCircle, Megaphone, LifeBuoy } from "lucide-react";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n, tr } from "@/contexts/I18nContext";
import { useChatSocket } from "@/lib/useChatSocket";
import { notificationUrl } from "@/lib/notificationLinks";
import { Skeleton, EmptyState } from "@/components/ui";


const UNSAFE_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]|[\u{d800}-\u{dbff}](?![\u{dc00}-\u{dfff}])|(?<![\u{d800}-\u{dbff}])[\u{dc00}-\u{dfff}]|[\u{e0000}-\u{e007f}]/gu;
const cleanText = (v, max = 500) => {
    const s = typeof v === "string" ? v : (typeof v === "number" && Number.isFinite(v) ? String(v) : "");
    return s.replace(UNSAFE_TEXT, "").slice(0, max).replace(UNSAFE_TEXT, "").trim();
};
const getField = (o, k) => { try { return o && typeof o === "object" ? o[k] : undefined; } catch (_) { return undefined; } };
const isRecord = (v) => { try { return Boolean(v) && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } };
const safeDetail = (e, fallback) => cleanText(getField(getField(getField(e, "response"), "data"), "detail"), 500) || fallback;

const safeId = (v) => {
    if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return v;
    if (typeof v !== "string") return null;
    const id = v.trim();
    return id && id.length <= 128 && !/[\s\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(id) ? id : null;
};
// Every kind the workers backend emits (phase4/5/6, chat-engine,
// engagement) must be listed here, else the row renders with a
// generic bell and loses its type for icon/link routing. Keep in
// sync with BUILTIN_TEMPLATES in workers/src/phase6-notifications.ts.
const KNOWN_TYPES = new Set(["coins_earned_referral", "coins_spent_upgrade", "coins_expiring_soon", "coins_expired", "referral_review_rejected", "car_document_expiring", "car_document_expired", "chat_appeal_approved", "chat_appeal_rejected", "support_reply", "kyc_approved", "kyc_rejected", "kyc_revoked", "viewing_proposed", "viewing_accepted", "viewing_declined", "viewing_cancelled", "viewing_completed", "viewing_reminder", "seriousness_appeal", "licence_update", "offer_auto_rejected", "vacation_resumed", "comment_new", "listing_question_new", "listing_question_answered", "category_new_listing", "price_alert", "job_application_new", "job_application_status", "auction_buy_now_seller", "auction_buy_now_loser", "offer_accepted", "offer_rejected", "offer_counter", "listing_appeal_new", "listing_appeal_decided", "report_status_update", "wanted_match", "haggle_counter", "haggle_declined", "abandoned_draft", "reengage", "viewed_bought_found", "listing_stale_price", "saved_search_match", "listing_reconfirm_due", "listing_reconfirm_expired", "price_drop_schedule", "publish_prompt", "periodic_digest", "support_ticket_new", "support_ticket_escalated", "support_ticket_assigned", "account_ban_appeal_new", "account_ban_appeal_decided", "account_banned", "support_user_reply", "listing_question_answer", "category_new", "auction_buy_now", "abandoned_search", "daily_digest", "admin_scheduled", "new_message", "chat_message", "missed_call", "listing_offer", "listing_offer_update", "listing_approved", "listing_rejected", "listing_removed", "listing_expiring", "price_drop", "auction", "comment", "comment_reply", "admin_broadcast", "saved_search", "search_alert", "seller_offer", "seller_offer_update", "follower_offer", "listing_expired", "listing_sold", "new_listing", "auction_outbid", "auction_won", "auction_ended", "auction_sold", "auction_bid", "moderation_flagged", "ai_moderation_flagged", "car_document_expiry", "seller_demand", "price_drop_digest", "new_follower", "deal_confirmation", "deal_rating", "incoming_call", "digest", "broadcast", "test", "viewing", "delivery_pin", "delivery_confirmed", "blind_rating_submitted", "blind_rating_revealed", "deal_receipt", "inspection_checklist", "buy_request_response", "bundle_offer", "bundle_update", "rental_update", "reservation_update", "listing_question", "question_answered", "question_rejected", "listing_comment", "comment_rejected", "appeal_approved", "appeal_rejected", "report_resolved", "verification_approved", "verification_rejected", "account_unbanned", "job_application", "job_application_update", "coins_granted", "coins_earned", "referral_reward", "referral_qualified", "coins_expiring"]);
const sanitizeItems = (raw) => {
    if (!Array.isArray(raw)) return [];
    const out = []; const seen = new Set();
    for (const x of raw.slice(0, 1000)) {
        if (out.length >= 100) break;
        if (!isRecord(x)) continue;
        const id = safeId(getField(x, "id"));
        if (id == null || seen.has(String(id))) continue;
        seen.add(String(id));
        const item = { id, title: cleanText(getField(x, "title"), 300), body: cleanText(getField(x, "body"), 1000), read: getField(x, "read") === true };
        const type = cleanText(getField(x, "type"), 64) || cleanText(getField(x, "kind"), 64);
        // Legacy stake notifications have no live surface; hide them. Coins/referral notifications route to /coins.
        if (type === "viewing_stake") continue;
        item.type = KNOWN_TYPES.has(type) ? type : "";
        for (const k of ["created_at", "ts"]) { const v = getField(x, k); item[k] = typeof v === "string" ? v.slice(0, 64) : (typeof v === "number" && Number.isFinite(v) ? v : ""); }
        let keys = []; try { keys = Object.keys(x).slice(0, 100); } catch (_) {}
        for (const k of keys) {
            if (k in item || k === "__proto__" || k === "constructor" || k === "prototype") continue;
            const v = getField(x, k);
            if (v == null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) item[k] = typeof v === "string" ? v.slice(0, 2048) : v;
            else if (k === "data" && typeof v === "object") item[k] = v;
        }
        out.push(item);
    }
    return out;
};
const safeDateLabel = (v, locale) => { try { const d = new Date(v); return !v || Number.isNaN(d.getTime()) ? "" : d.toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }); } catch (_) { return ""; } };
const safeDest = (n) => { try { const u = notificationUrl(n); return typeof u === "string" && u.length <= 2048 && u.startsWith("/") && !u.startsWith("//") && !/[\\\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(u) ? u : "/notifications"; } catch (_) { return "/notifications"; } };
const explicitFailure = (res) => { const d = getField(res, "data"); return d === false || getField(d, "success") === false || getField(d, "ok") === false; };

const ICONS = { new_message: MessageCircle, chat_message: MessageCircle, missed_call: MessageCircle, incoming_call: MessageCircle, listing_removed: XCircle, listing_expiring: Bell, seller_offer_update: Tag, viewing: Bell, delivery_pin: CheckCircle2, delivery_confirmed: CheckCircle2, blind_rating_submitted: Tag, blind_rating_revealed: Tag, deal_receipt: Tag, inspection_checklist: CheckCircle2, buy_request_response: Tag, bundle_offer: Tag, bundle_update: Tag, rental_update: Bell, reservation_update: Bell, listing_question: MessageCircle, question_answered: MessageCircle, question_rejected: XCircle, listing_comment: MessageCircle, comment_rejected: XCircle, appeal_approved: CheckCircle2, appeal_rejected: XCircle, report_resolved: CheckCircle2, verification_approved: CheckCircle2, verification_rejected: XCircle, job_application: Bell, job_application_update: Bell, account_unbanned: CheckCircle2, listing_offer: Tag, seller_offer: Tag, follower_offer: Tag, listing_offer_update: CheckCircle2, listing_approved: CheckCircle2, listing_sold: CheckCircle2, deal_confirmation: CheckCircle2, listing_rejected: XCircle, listing_expired: XCircle, price_drop: Tag, price_drop_digest: Tag, deal_rating: Tag, auction: Hammer, auction_outbid: Hammer, auction_won: Hammer, auction_ended: Hammer, auction_sold: Hammer, auction_bid: Hammer, comment: MessageCircle, comment_reply: MessageCircle, admin_broadcast: Megaphone, broadcast: Megaphone, digest: Megaphone, test: Megaphone, moderation_flagged: Megaphone, ai_moderation_flagged: Megaphone, saved_search: Bell, search_alert: Bell, seller_demand: Bell, car_document_expiry: Bell, new_listing: Bell, new_follower: Bell , coins_earned_referral: Tag, coins_spent_upgrade: Tag, coins_expiring_soon: Tag, coins_expired: Tag, referral_review_rejected: Tag, car_document_expiring: Bell, car_document_expired: Bell, chat_appeal_approved: CheckCircle2, chat_appeal_rejected: CheckCircle2, support_reply: LifeBuoy, kyc_approved: CheckCircle2, kyc_rejected: CheckCircle2, kyc_revoked: CheckCircle2, viewing_proposed: Bell, viewing_accepted: Bell, viewing_declined: Bell, viewing_cancelled: Bell, viewing_completed: Bell, viewing_reminder: Bell, seriousness_appeal: CheckCircle2, licence_update: CheckCircle2, offer_auto_rejected: Tag, vacation_resumed: Bell, comment_new: MessageCircle, listing_question_new: MessageCircle, listing_question_answered: MessageCircle, category_new_listing: Bell, price_alert: Bell, job_application_new: Bell, job_application_status: Bell, auction_buy_now_seller: Tag, auction_buy_now_loser: Tag, offer_accepted: Tag, offer_rejected: Tag, offer_counter: Tag, listing_appeal_new: CheckCircle2, listing_appeal_decided: CheckCircle2, report_status_update: Bell, wanted_match: Bell, haggle_counter: Tag, haggle_declined: Tag, abandoned_draft: Bell, reengage: Bell, viewed_bought_found: Bell, listing_stale_price: Bell, saved_search_match: Bell, listing_reconfirm_due: Bell, listing_reconfirm_expired: Bell, price_drop_schedule: Bell, publish_prompt: Bell, periodic_digest: Bell, support_ticket_new: LifeBuoy, support_ticket_escalated: LifeBuoy, support_ticket_assigned: LifeBuoy, account_ban_appeal_new: LifeBuoy, account_ban_appeal_decided: LifeBuoy, account_banned: LifeBuoy, support_user_reply: LifeBuoy, listing_question_answer: MessageCircle, category_new: Bell, auction_buy_now: Tag, abandoned_search: Bell, daily_digest: Bell, admin_scheduled: Bell };

export default function NotificationsPage() {
    const { user, loading: authLoading } = useAuth();
    const { lang, isRTL } = useI18n();
    const { subscribe } = useChatSocket();
    const locale = lang === "ar" ? "ar-SA" : lang === "fr" ? "fr-FR" : lang === "tr" ? "tr-TR" : "en-US";
    const direction = isRTL ? "rtl" : "ltr";
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [markingAll, setMarkingAll] = useState(false);
    const markingAllRef = useRef(false);
    const markingOneRef = useRef(new Set());
    const loadSeqRef = useRef(0);
    const load = useCallback(async () => { if (!user) return; const seq = ++loadSeqRef.current; setLoading(true); setError(""); try { const res = await api.get("/notifications", { params: { limit: 100 } }); if (seq !== loadSeqRef.current) return; const data = getField(res, "data"); setItems(sanitizeItems(Array.isArray(data) ? data : getField(data, "items"))); } catch (e) { if (seq === loadSeqRef.current) setError(safeDetail(e, tr("تعذر تحميل الإشعارات"))); } finally { if (seq === loadSeqRef.current) setLoading(false); } }, [user]);
    useEffect(() => { load(); const sub = (ev) => { try { const off = subscribe(ev, load); return typeof off === "function" ? off : null; } catch (_) { return null; } }; const off = sub("message"); const offOffer = sub("listing_offer"); return () => { try { off?.(); } catch (_) {} try { offOffer?.(); } catch (_) {} }; }, [load, subscribe]);
    const markOne = async (rawId) => { const id = safeId(rawId); if (id == null || markingOneRef.current.has(id)) return; markingOneRef.current.add(id); setItems((xs) => xs.map((n) => n.id === id ? { ...n, read: true } : n)); try { const res = await api.post(`/notifications/${encodeURIComponent(id)}/read`); if (explicitFailure(res)) throw new Error("failed"); } catch (e) { setItems((xs) => xs.map((n) => n.id === id ? { ...n, read: false } : n)); setError(safeDetail(e, tr("تعذر تحديث الإشعارات"))); } finally { markingOneRef.current.delete(id); } };
    const markAll = async () => { if (markingAllRef.current) return; markingAllRef.current = true; setMarkingAll(true); const prevUnread = new Set(items.filter((n) => !n.read).map((n) => n.id)); setItems((xs) => xs.map((n) => ({ ...n, read: true }))); try { const res = await api.post("/notifications/read-all"); if (explicitFailure(res)) throw new Error("failed"); } catch (e) { setItems((xs) => xs.map((n) => prevUnread.has(n.id) ? { ...n, read: false } : n)); setError(safeDetail(e, tr("تعذر تحديث الإشعارات"))); } finally { markingAllRef.current = false; setMarkingAll(false); } };
    if (authLoading) return <main className="max-w-3xl mx-auto px-[14px] py-6" data-testid="notifications-skeleton" role="status" aria-label={tr("جاري التحميل...")}><Skeleton variant="list" lines={5} /></main>;
    if (!user) return <main className="max-w-3xl mx-auto px-4 py-16 text-center font-arabic-body" data-testid="notifications-guest"><Bell className="w-10 h-10 mx-auto mb-3 text-[var(--text-muted)]" /><p className="mb-4">{tr("سجل الدخول لعرض الإشعارات")}</p><Link to={`/login?returnTo=${encodeURIComponent("/notifications")}`} data-testid="notifications-guest-login-btn" className="inline-block bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{tr("تسجيل الدخول")}</Link></main>;
    return <main className="w-full max-w-3xl mx-auto px-[14px] sm:px-6 py-6 pb-24 overflow-x-hidden" dir={direction} data-testid="notifications-page"><div className="flex items-center justify-between mb-5"><div><h1 className="font-arabic font-black text-2xl text-[var(--text)] flex items-center gap-2"><Bell className="w-6 h-6 text-[var(--primary-text)]" />{tr("الإشعارات")}</h1><p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{tr("رسائل فورية، عروض، تحديثات الإعلانات والتنبيهات المهمة")}</p></div>{items.some((n) => !n.read) && <button type="button" onClick={markAll} disabled={markingAll} aria-busy={markingAll} className="min-h-[44px] px-3 py-2 disabled:opacity-50 rounded-xl bg-[var(--surface)] border border-[var(--border)] text-xs font-arabic font-bold flex items-center gap-1"><CheckCheck className="w-4 h-4" />{tr("تعليم الكل كمقروء")}</button>}</div>{error && <div role="alert" className="mb-4 rounded-xl border border-[var(--danger)]/30 bg-[var(--danger)]/10 p-3 text-sm text-[var(--danger)] font-arabic-body flex items-center justify-between gap-3"><span>{error}</span><button type="button" onClick={load} className="min-h-[44px] px-2 font-bold underline">{tr("إعادة المحاولة")}</button></div>}{loading && items.length === 0 ? <div data-testid="notifications-skeleton" role="status" aria-label={tr("جاري التحميل...")} className="bg-[var(--surface)] border border-[var(--border)] rounded-[20px] p-4"><Skeleton variant="list" lines={5} /></div> : items.length === 0 && !error ? <div data-testid="notifications-empty" className="bg-[var(--surface)] border border-[var(--border)] rounded-[20px]"><EmptyState icon="bell" title={tr("لا توجد إشعارات بعد")} /></div> : <div className="w-full max-w-2xl mx-auto bg-[var(--surface)] border border-[var(--border)] rounded-[20px] overflow-hidden">{items.map((n) => { const Icon = ICONS[n.type] || Bell; return <Link key={n.id} to={safeDest(n)} state={{ fromNotification: true }} onClick={() => !n.read && markOne(n.id)} className={`flex gap-3 p-4 min-w-0 overflow-hidden border-b border-[var(--border)] last:border-0 hover:bg-[var(--surface-elevated)] ${!n.read ? "bg-[var(--primary-tint-bg)]" : ""}`}><div className="w-11 h-11 rounded-full bg-[var(--surface-elevated)] flex items-center justify-center shrink-0 text-[var(--primary-text)]"><Icon className="w-5 h-5" /></div><div className="min-w-0 flex-1"><div className="flex items-center gap-2 min-w-0"><h2 className="font-arabic font-bold text-sm text-[var(--text)] truncate min-w-0">{n.title}</h2>{!n.read && <span data-testid="notification-unread-dot" className="w-2.5 h-2.5 rounded-full bg-[var(--notify)] shrink-0" />}</div>{n.body && <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1 line-clamp-2">{n.body}</p>}<time className="block text-[11px] text-[var(--text-muted)] mt-2">{safeDateLabel(n.created_at || n.ts, locale)}</time></div>{!n.read && <Check className="w-4 h-4 text-[var(--primary-text)] shrink-0" />}</Link>; })}</div>}</main>;
}
