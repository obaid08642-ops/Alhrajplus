import { useEffect, useState, useRef, useCallback } from "react";
import { Link } from "react-router-dom";
import { Bell, Check, X, MessageCircle, Tag, Hammer, CheckCircle2, XCircle, Megaphone } from "lucide-react";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n, tr } from "@/contexts/I18nContext";
import { useChatSocket } from "@/lib/useChatSocket";
import { playNotificationSound } from "@/lib/notificationSound";
import { notificationUrl } from "@/lib/notificationLinks";

/**
 * Bell icon for the TopBar.
 *
 * - Polls /api/notifications every 60s (cheap, just an unread count).
 * - Refreshes immediately when a WS event fires (so chat messages bump the
 *   badge in real time without polling).
 * - Dropdown lists the latest 20 notifications with deep-links.
 */

const TYPE_ICONS = {
    new_message: { Icon: MessageCircle, color: "text-[var(--primary-text)]" },
    listing_offer: { Icon: Tag, color: "text-[var(--warning)]" },
    listing_offer_update: { Icon: CheckCircle2, color: "text-[var(--success)]" },
    listing_approved: { Icon: CheckCircle2, color: "text-[var(--success)]" },
    listing_rejected: { Icon: XCircle, color: "text-[var(--danger)]" },
    price_drop: { Icon: Tag, color: "text-[var(--primary-text)]" },
    auction: { Icon: Hammer, color: "text-[var(--primary-text)]" },
    comment: { Icon: MessageCircle, color: "text-[var(--primary-text)]" },
    comment_reply: { Icon: MessageCircle, color: "text-[var(--primary-text)]" },
    search_alert: { Icon: Bell, color: "text-[var(--primary-text)]" },
    saved_search: { Icon: Bell, color: "text-[var(--primary-text)]" },
    new_follower: { Icon: Megaphone, color: "text-[var(--primary-text)]" },
    admin_broadcast: { Icon: Megaphone, color: "text-[var(--warning)]" },
    deal_confirmation: { Icon: CheckCircle2, color: "text-[var(--success)]" },
    deal_rating: { Icon: Tag, color: "text-[var(--warning)]" },
    seller_offer: { Icon: Tag, color: "text-[var(--success)]" },
    seriousness_appeal: { Icon: Bell, color: "text-[var(--primary-text)]" },
    licence: { Icon: CheckCircle2, color: "text-[var(--success)]" },
    bundle_offer: { Icon: Tag, color: "text-[var(--warning)]" },
    reservation: { Icon: Bell, color: "text-[var(--primary-text)]" },
    rental_request: { Icon: Bell, color: "text-[var(--primary-text)]" },
    chat_message: { Icon: MessageCircle, color: "text-[var(--primary-text)]" },
    missed_call: { Icon: MessageCircle, color: "text-[var(--danger)]" },
    incoming_call: { Icon: MessageCircle, color: "text-[var(--primary-text)]" },
    listing_removed: { Icon: XCircle, color: "text-[var(--danger)]" },
    listing_expiring: { Icon: Bell, color: "text-[var(--warning)]" },
    listing_expired: { Icon: XCircle, color: "text-[var(--danger)]" },
    seller_offer_update: { Icon: Tag, color: "text-[var(--success)]" },
    follower_offer: { Icon: Tag, color: "text-[var(--primary-text)]" },
    viewing: { Icon: Bell, color: "text-[var(--primary-text)]" },
    delivery_pin: { Icon: CheckCircle2, color: "text-[var(--success)]" },
    delivery_confirmed: { Icon: CheckCircle2, color: "text-[var(--success)]" },
    blind_rating_submitted: { Icon: Tag, color: "text-[var(--warning)]" },
    blind_rating_revealed: { Icon: Tag, color: "text-[var(--warning)]" },
    deal_receipt: { Icon: Tag, color: "text-[var(--success)]" },
    inspection_checklist: { Icon: CheckCircle2, color: "text-[var(--primary-text)]" },
    buy_request_response: { Icon: Tag, color: "text-[var(--warning)]" },
    bundle_update: { Icon: Tag, color: "text-[var(--warning)]" },
    rental_update: { Icon: Bell, color: "text-[var(--primary-text)]" },
    reservation_update: { Icon: Bell, color: "text-[var(--primary-text)]" },
    listing_question: { Icon: MessageCircle, color: "text-[var(--primary-text)]" },
    question_answered: { Icon: MessageCircle, color: "text-[var(--primary-text)]" },
    question_rejected: { Icon: XCircle, color: "text-[var(--danger)]" },
    listing_comment: { Icon: MessageCircle, color: "text-[var(--primary-text)]" },
    comment_rejected: { Icon: XCircle, color: "text-[var(--danger)]" },
    appeal_approved: { Icon: CheckCircle2, color: "text-[var(--success)]" },
    appeal_rejected: { Icon: XCircle, color: "text-[var(--danger)]" },
    report_resolved: { Icon: CheckCircle2, color: "text-[var(--primary-text)]" },
    verification_approved: { Icon: CheckCircle2, color: "text-[var(--success)]" },
    verification_rejected: { Icon: XCircle, color: "text-[var(--danger)]" },
    account_unbanned: { Icon: CheckCircle2, color: "text-[var(--success)]" },
    auction_outbid: { Icon: Hammer, color: "text-[var(--primary-text)]" },
    auction_won: { Icon: Hammer, color: "text-[var(--primary-text)]" },
    auction_ended: { Icon: Hammer, color: "text-[var(--primary-text)]" },
    auction_sold: { Icon: Hammer, color: "text-[var(--primary-text)]" },
    auction_bid: { Icon: Hammer, color: "text-[var(--primary-text)]" },
    saved_search: { Icon: Bell, color: "text-[var(--primary-text)]" },
    moderation_flagged: { Icon: Megaphone, color: "text-[var(--danger)]" },
    ai_moderation_flagged: { Icon: Megaphone, color: "text-[var(--danger)]" },
    broadcast: { Icon: Megaphone, color: "text-[var(--warning)]" },
    digest: { Icon: Megaphone, color: "text-[var(--primary-text)]" },
    price_drop_digest: { Icon: Tag, color: "text-[var(--primary-text)]" },
    seller_demand: { Icon: Bell, color: "text-[var(--primary-text)]" },
    car_document_expiry: { Icon: Bell, color: "text-[var(--warning)]" },
};

// Malformed-payload guards: API rows/counts are not trusted shapes.
// Healthy values pass through unchanged; malformed pieces degrade to
// empty/zero instead of crashing render or freezing the badge.
const isRecord = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const safeId = (v) => {
    if (typeof v === "string") return v.trim() ? v.slice(0, 128) : "";
    if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, 128);
    return "";
};
const safeText = (v, cap = 500) => {
    if (typeof v === "string") return v.slice(0, cap);
    if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, cap);
    return "";
};
const safeCount = (v, fallback) => {
    const n = typeof v === "string" && v.trim() ? Number(v) : v;
    if (typeof n === "number" && Number.isFinite(n) && n >= 0) return Math.min(999999, Math.floor(n));
    return Math.min(999999, Math.max(0, Math.floor(fallback) || 0));
};
const safeRows = (list) => {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const rows = [];
    for (const n of list) {
        if (rows.length >= 50) break;
        if (!isRecord(n)) continue;
        const id = safeId(n.id);
        if (!id || seen.has(id)) continue;
        // Legacy stake notifications have no live surface; hide them. Coins/referral notifications route to /coins.
        const kind = typeof n.type === "string" ? n.type : (typeof n.kind === "string" ? n.kind : "");
        if (kind === "viewing_stake") continue;
        seen.add(id);
        rows.push({
            ...n,
            id,
            title: safeText(n.title, 200),
            body: safeText(n.body, 500),
            type: typeof n.type === "string" ? n.type.slice(0, 64) : "",
            read: Boolean(n.read),
        });
    }
    return rows;
};
const safeDateLabel = (v, locale) => {
    if (typeof v !== "string" && typeof v !== "number") return "";
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return "";
    try { return d.toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }); }
    catch (_) { return ""; }
};
const iconMeta = (type) => (
    typeof type === "string" && Object.prototype.hasOwnProperty.call(TYPE_ICONS, type)
        ? TYPE_ICONS[type]
        : { Icon: Bell, color: "text-[var(--primary-text)]" }
);
// notificationUrl output is payload-influenced: only same-origin
// absolute paths may reach <Link>; protocol-relative ("//host"),
// absolute-URL, backslash, or scheme values fall back to the list page
// instead of navigating the user off-site.
const safeHref = (v) => (typeof v === "string"
    && /^\/(?!\/)[^\s\\\u0000-\u001f\u007f]*$/.test(v.trim())
    ? v.trim().slice(0, 500) : "/notifications");
const userKeyOf = (user) => {
    if (!isRecord(user)) return "";
    return safeId(user.id) || safeId(user.user_id) || safeText(user.email);
};

export default function NotificationBell() {
    const { user } = useAuth();
    const { lang } = useI18n();
    const locale = lang === "ar" ? "ar-SA-u-nu-latn" : lang === "fr" ? "fr-FR" : lang === "tr" ? "tr-TR" : "en-US";
    const direction = lang === "ar" ? "rtl" : "ltr";
    const [open, setOpen] = useState(false);
    const [items, setItems] = useState([]);
    const [unread, setUnread] = useState(0);
    const [loading, setLoading] = useState(false);
    const ref = useRef(null);
    const lastUnreadRef = useRef(null);
    const fetchSeqRef = useRef(0);
    const ownerRef = useRef(null);
    const guardRef = useRef(new Set());
    const { subscribe } = useChatSocket();

    const fetchList = useCallback(async () => {
        const seq = ++fetchSeqRef.current;
        if (!user || user === false) { setItems([]); setUnread(0); lastUnreadRef.current = null; return; }
        const owner = userKeyOf(user);
        setLoading(true);
        try {
            const [{ data }, countRes] = await Promise.all([
                api.get("/notifications", { params: { limit: 20 } }),
                api.get("/notifications/unread-count").catch(() => ({ data: null })),
            ]);
            // A slower earlier fetch (or the previous account's fetch after
            // a logout/login) must never overwrite newer state.
            if (seq !== fetchSeqRef.current || owner !== ownerRef.current) return;
            const list = safeRows(Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []));
            const nextUnread = safeCount(
                isRecord(countRes?.data) ? countRes.data.count : null,
                list.filter((n) => !n.read).length
            );
            // Ping the user when unread count goes UP — never on initial load
            // or when the user just marked some read.
            if (lastUnreadRef.current != null && nextUnread > lastUnreadRef.current) {
                try { playNotificationSound(); } catch (_) {}
            }
            lastUnreadRef.current = nextUnread;
            setItems(list);
            setUnread(nextUnread);
        } catch (_) { /* keep previous state */ }
        finally { if (seq === fetchSeqRef.current) setLoading(false); }
    }, [user]);

    // Initial + periodic
    useEffect(() => {
        const owner = user ? userKeyOf(user) : "";
        if (ownerRef.current !== owner) {
            // Account changed: never show the previous account's badge
            // or rows while the new account's fetch is in flight.
            ownerRef.current = owner;
            lastUnreadRef.current = null;
            setItems([]);
            setUnread(0);
        }
        if (!user) return;
        // Polling guard: hidden tabs never poll; returning to the tab
        // refreshes immediately instead of waiting out the interval.
        const poll = () => { if (typeof document === "undefined" || !document.hidden) fetchList(); };
        const onVisible = () => { if (!document.hidden) fetchList(); };
        poll();
        const id = setInterval(poll, 60000);
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
        return () => { clearInterval(id); fetchSeqRef.current += 1;
            if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisible); };
    }, [user, fetchList]);

    // Real-time refresh on WS message events
    useEffect(() => {
        if (!user) return;
        const refresh = () => fetchList();
        const offs = [];
        for (const event of ["message", "listing_offer", "listing_offer_update", "auction_bid", "auction_outbid", "auction_won", "auction_ended", "auction_buy_now"]) {
            try {
                const off = subscribe(event, refresh);
                if (typeof off === "function") offs.push(off);
            } catch (_) { /* polling still refreshes */ }
        }
        return () => { for (const off of offs) { try { off(); } catch (_) {} } };
    }, [user, subscribe, fetchList]);

    // Click outside / Escape to close
    useEffect(() => {
        if (!open) return;
        const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
        const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
        document.addEventListener("mousedown", onDown);
        document.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("mousedown", onDown);
            document.removeEventListener("keydown", onKey);
        };
    }, [open]);

    const markAllRead = async () => {
        if (guardRef.current.has("mark-all")) return;
        guardRef.current.add("mark-all");
        try {
        const seq = fetchSeqRef.current;
        const prevUnread = unread;
        const changedIds = new Set(items.filter((n) => !n.read).map((n) => n.id));
        if (changedIds.size === 0 && unread === 0) return;
        setItems((xs) => xs.map((n) => ({ ...n, read: true })));
        setUnread(0);
        try {
            await api.post("/notifications/read-all");
        } catch (_) {
            // Roll back only the rows this call changed, and only if no
            // fresher fetch landed meanwhile (its state wins). A failed
            // request must not silently mark everything read locally.
            if (seq !== fetchSeqRef.current) return;
            setItems((xs) => xs.map((n) => changedIds.has(n.id) ? { ...n, read: false } : n));
            setUnread(prevUnread);
        }
        } finally { guardRef.current.delete("mark-all"); }
    };

    const markOneRead = async (id) => {
        const safe = safeId(id);
        const row = items.find((n) => n.id === safe);
        if (!safe || !row || row.read || guardRef.current.has(`mark-${safe}`)) return;
        guardRef.current.add(`mark-${safe}`);
        const seq = fetchSeqRef.current;
        setItems((xs) => xs.map((n) => n.id === safe ? { ...n, read: true } : n));
        setUnread((u) => Math.max(0, u - 1));
        try { await api.post(`/notifications/${encodeURIComponent(safe)}/read`); } catch (_) {
            if (seq !== fetchSeqRef.current) return;
            setItems((xs) => xs.map((n) => n.id === safe ? { ...n, read: false } : n));
            setUnread((u) => Math.min(999999, u + 1));
        } finally { guardRef.current.delete(`mark-${safe}`); }
    };

    if (!user || user === false) return null;

    return (
        <div className="relative" ref={ref}>
            <button type="button"
                data-testid="notif-bell-btn"
                aria-haspopup="dialog"
                aria-expanded={open}
                onClick={() => { setOpen((v) => !v); if (!open) fetchList(); }}
                className="relative w-12 h-12 min-w-[48px] min-h-[48px] rounded-full bg-[var(--media-overlay)] hover:bg-[var(--media-overlay)] border border-[var(--border-strong)] flex items-center justify-center transition-all backdrop-blur"
                aria-label={tr("الإشعارات")}
            >
                <Bell className="w-4 h-4 sm:w-4.5 sm:h-4.5 text-[var(--on-media)]" />
                {unread > 0 && (
                    <span data-testid="notif-badge" className="absolute -top-1 -end-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[var(--danger)] text-[var(--on-danger)] text-xs font-bold flex items-center justify-center border border-[var(--border-strong)]">
                        {unread > 99 ? "99+" : unread}
                    </span>
                )}
            </button>

            {open && (
                <div data-testid="notif-dropdown" className="shaary-origin-menu absolute top-12 end-0 w-[min(22rem,calc(100vw-1.5rem))] max-w-[calc(100vw-1.5rem)] max-h-[70vh] overflow-hidden bg-[var(--surface)] rounded-2xl shadow-2xl border border-[var(--border)] z-50 flex flex-col" dir={direction}>
                    <div className="flex items-center justify-between gap-2 p-3 border-b border-[var(--border)] min-w-0">
                        <h3 className="font-arabic font-bold text-sm text-[var(--text)] flex-1">{tr("الإشعارات")}</h3>
                        {unread > 0 && (
                            <button type="button" data-testid="notif-mark-all" onClick={markAllRead} className="text-xs text-[var(--primary-text)] hover:underline font-bold min-h-[48px] px-2">
                                {tr("تعليم الكل كمقروء")}
                            </button>
                        )}
                    </div>
                    <div className="overflow-y-auto flex-1" style={{ overscrollBehavior: "contain" }}>
                        {loading && items.length === 0 ? (
                            <div className="p-6 text-center text-xs text-[var(--text-muted)]">{tr("جاري التحميل...")}</div>
                        ) : items.length === 0 ? (
                            <div className="p-8 text-center text-[var(--text-muted)] font-arabic-body text-sm">
                                <Bell className="w-8 h-8 mx-auto mb-2 opacity-40" />
                                {tr("لا توجد إشعارات بعد")}
                            </div>
                        ) : items.map((n) => {
                            const meta = iconMeta(n.type);
                            const href = safeHref(notificationUrl(n));
                            const Icon = meta.Icon;
                            return (
                                <Link
                                    key={n.id}
                                    to={href}
                                    onClick={() => { setOpen(false); if (!n.read) markOneRead(n.id); }}
                                    data-testid={`notif-item-${n.id}`}
                                    className={`flex items-start gap-3 p-3 min-w-0 overflow-hidden hover:bg-[var(--surface-elevated)] border-b border-[var(--border)] ${!n.read ? "bg-[var(--primary)]/5" : ""}`}
                                >
                                    <div className={`w-9 h-9 rounded-full bg-[var(--surface-elevated)] flex items-center justify-center shrink-0 ${meta.color}`}>
                                        <Icon className="w-4 h-4" />
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <div className="font-arabic font-bold text-sm text-[var(--text)] truncate min-w-0">{n.title}</div>
                                        {n.body && <div className="text-xs text-[var(--text-muted)] font-arabic-body line-clamp-2 mt-0.5">{n.body}</div>}
                                        <div className="text-xs text-[var(--text-muted)] mt-1">{safeDateLabel(n.created_at || n.ts, locale)}</div>
                                    </div>
                                    {!n.read && <span className="w-2 h-2 rounded-full bg-[var(--primary)] mt-2 shrink-0" />}
                                </Link>
                            );
                        })}
                    </div>
                    <Link to="/notifications" data-testid="notif-view-all"
                        onClick={() => setOpen(false)}
                        className="flex min-h-12 items-center justify-center border-t border-[var(--border)] px-3 font-arabic text-sm font-bold text-[var(--primary-text)] hover:bg-[var(--surface-elevated)]">
                        {tr("كل الإشعارات")}
                    </Link>
                </div>
            )}
        </div>
    );
}
