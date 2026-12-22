import { useEffect, useState, useRef, useCallback, useMemo } from "react";
import { useSearchParams, Link } from "react-router-dom";
import api from "@/lib/api";
import {
    Send, ChevronRight, MessageCircle, Image as ImageIcon, Mic, X, Square,
    MapPin, Languages, Check, CheckCheck, ChevronDown, Radio, Reply, Phone, Trash2, CalendarClock,
    Pin, Archive, BellOff, Star, Pencil, Search, Shield, Forward, Video,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n, tr } from "@/contexts/I18nContext";
import ImageViewer from "@/components/ImageViewer";
import VoiceCallModal from "@/components/VoiceCallModal";
import { BlockStatusBanner } from "@/components/account/AccountPanels";
import ChatSafetyBanner, { ChatBlockedNotice, parseChatBlocked } from "@/components/ChatSafetyBanner";
import SafetyNotice from "@/components/SafetyNotice";
import { ViewingProposeDialog } from "@/components/listings/TrustBits";
import { useChatSocket } from "@/lib/useChatSocket";
import { useCountry } from "@/contexts/CountryContext";
import { createScreenQueue } from "@/lib/chatQueueWiring";
import { guestGate, createPendingAction } from "@/lib/guestGate";
import { compressImageFile } from "@/lib/mediaCompression";
import { playNotificationSound } from "@/lib/notificationSound";
import "@/styles/chat.css";
import { toast } from "sonner";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

/** Format a timestamp into "اليوم"، "أمس"، or "DD/MM/YYYY". */
function dateLabel(iso, lang = "ar") {
    const d = new Date(iso);
    const today = new Date();
    const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
    const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
    if (d.toDateString() === today.toDateString()) return rtf.format(0, "day");
    if (d.toDateString() === yesterday.toDateString()) return rtf.format(-1, "day");
    return d.toLocaleDateString(lang, { year: "numeric", month: "2-digit", day: "2-digit" });
}

function formatLastSeen(iso, lang = "ar") {
    if (!iso) return "";
    const t = new Date(iso);
    const diff = (Date.now() - t.getTime()) / 60000;
    const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
    if (diff < 1) return rtf.format(0, "minute");
    if (diff < 60) return rtf.format(-Math.floor(diff), "minute");
    if (diff < 1440) return rtf.format(-Math.floor(diff / 60), "hour");
    return t.toLocaleDateString(lang);
}

/**
 * Linkify plain message text: detect http(s) URLs and listing slugs/ids.
 * - Same-origin /listing/* URLs become <Link to="/listing/..."> so the
 *   SPA router intercepts the click and never reloads the page.
 * - Foreign URLs become <a target="_blank" rel="noopener">.
 * Returns an array of React nodes interleaved with link components.
 */
function linkify(text) {
    if (!text || typeof text !== "string") return text;
    const URL_RX = /(https?:\/\/[^\s<>"']+)/g;
    const parts = text.split(URL_RX);
    return parts.map((part, i) => {
        if (!URL_RX.test(part)) {
            // Reset lastIndex (split with capture flag adds matches as separate items)
            URL_RX.lastIndex = 0;
            return part;
        }
        URL_RX.lastIndex = 0;
        try {
            const u = new URL(part);
            // Internal SPA routes: open via react-router so we never lose state.
            if (u.origin === window.location.origin) {
                return (
                    <Link key={i} to={u.pathname + u.search + u.hash} className="underline text-[var(--primary)] break-all" data-testid="chat-msg-link">
                        {part}
                    </Link>
                );
            }
        } catch (_) {}
        return (
            <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="underline text-[var(--primary)] break-all" data-testid="chat-msg-link">
                {part}
            </a>
        );
    });
}


/** Single message bubble — memoised so list updates don't rerender history. */
const Bubble = ({ m, mine, myId, firstOfRun, onReply, onImageClick, onTranslate, translation, isTranslating, onReact, onDelete, onDeleteForMe, onRetry, onStopLiveShare, onEdit, onStar, onForward, onPin, isPinned }) => {
    const call = m.system_type === "call" ? m.call : null;
    const liveShare = m.location?.live_share_id;
    // Swipe-to-reply touch handler — simple horizontal drag detection
    const startX = useRef(null);
    const longPressTimer = useRef(null);
    const [showReactStrip, setShowReactStrip] = useState(false);
    const onTouchStart = (e) => {
        startX.current = e.touches[0]?.clientX ?? null;
        longPressTimer.current = setTimeout(() => setShowReactStrip(true), 450);
    };
    const onTouchMove = (e) => {
        if (longPressTimer.current) { clearTimeout(longPressTimer.current); longPressTimer.current = null; }
        if (startX.current == null) return;
        const dx = e.touches[0].clientX - startX.current;
        // Only react to the "natural reply direction" (RTL: swipe left ≈ -dx, LTR: swipe right ≈ dx).
        const isRTL = document.dir === "rtl";
        const triggered = isRTL ? dx < -60 : dx > 60;
        if (triggered) {
            onReply?.(m);
            startX.current = null;
        }
    };
    const onTouchEnd = () => {
        if (longPressTimer.current) { clearTimeout(longPressTimer.current); longPressTimer.current = null; }
        startX.current = null;
    };

    if (call) {
        const duration = Math.max(0, Number(call.duration_seconds || 0));
        const durationLabel = duration ? `${String(Math.floor(duration / 60)).padStart(2, "0")}:${String(duration % 60).padStart(2, "0")}` : "";
        const statusLabel = call.status === "missed" ? (mine ? tr("لم يتم الرد") : tr("مكالمة فائتة"))
            : call.status === "rejected" ? (mine ? tr("تم رفض المكالمة") : tr("تم رفض المكالمة"))
                : call.status === "connected" ? tr("مكالمة جارية")
                    : call.status === "ended" ? tr("انتهت مكالمة صوتية")
                        : (mine ? tr("مكالمة صوتية صادرة") : tr("مكالمة صوتية واردة"));
        return <div data-testid={`call-timeline-${call.id}`} className="my-3 flex items-center justify-center" role="status">
            <div className="flex items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] px-4 py-2 text-[var(--text-muted)] shadow-sm">
                <Phone className={`w-4 h-4 ${call.status === "missed" || call.status === "rejected" ? "text-red-500" : "text-[var(--primary)]"}`} />
                <span className="text-xs font-semibold">{statusLabel}{durationLabel ? ` · ${durationLabel}` : ""}</span>
                <span className="text-[11px] opacity-70">{new Date(m.ts).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit" })}</span>
            </div>
        </div>;
    }

    return (
        <div
            data-testid={`msg-${m.id}`}
            className={`hp-bubble ${mine ? "mine" : "theirs"} ${firstOfRun ? "first-of-run" : ""} ${m.pending ? "pending" : ""} ${m.failed ? "failed" : ""}`}
            onDoubleClick={() => onReply?.(m)}
            onContextMenu={(e) => { e.preventDefault(); setShowReactStrip(v => !v); }}
            onTouchStart={onTouchStart}
            onTouchMove={onTouchMove}
            onTouchEnd={onTouchEnd}
            style={{ position: "relative" }}
        >
            {/* Reactions picker strip — long-press / right-click to open */}
            {showReactStrip && (
                <div className="absolute -top-10 start-1/2 -translate-x-1/2 z-10 flex gap-1 bg-[var(--surface)] rounded-full shadow-lg px-2 py-1 border border-gray-200" data-testid={`react-strip-${m.id}`}>
                            {!m.deleted && (
                                <button
                                    onClick={(e) => { e.stopPropagation(); onDeleteForMe?.(m); setShowReactStrip(false); }}
                                    className="text-[11px] text-[var(--text-muted)] hover:underline px-1.5"
                                    data-testid={`delete-for-me-${m.id}`}
                                >{tr("حذف لدي")}</button>
                            )}
                            {mine && !m.deleted && m.text && Date.now() - new Date(m.ts).getTime() < 15 * 60 * 1000 && (
                                <button
                                    onClick={(e) => { e.stopPropagation(); onEdit?.(m); setShowReactStrip(false); }}
                                    className="text-[11px] text-[var(--text-muted)] hover:underline px-1.5"
                                    data-testid={`edit-${m.id}`}
                                >{tr("تعديل")}</button>
                            )}
                            {!m.deleted && (
                                <button
                                    onClick={(e) => { e.stopPropagation(); onStar?.(m); setShowReactStrip(false); }}
                                    className="text-[11px] text-[var(--text-muted)] hover:underline px-1.5"
                                    data-testid={`star-${m.id}`}
                                >{(m.starred_by || []).includes(myId) ? tr("إلغاء التمييز") : tr("تمييز بنجمة")}</button>
                            )}
                            {!m.deleted && !String(m.id).startsWith("tmp_") && (
                                <button
                                    onClick={(e) => { e.stopPropagation(); onPin?.(m); setShowReactStrip(false); }}
                                    className="text-[11px] text-[var(--text-muted)] hover:underline px-1.5"
                                    data-testid={`pin-${m.id}`}
                                >{isPinned ? tr("إلغاء تثبيت الرسالة") : tr("تثبيت الرسالة")}</button>
                            )}
                            {!m.deleted && !String(m.id).startsWith("tmp_") && (
                                <button
                                    onClick={(e) => { e.stopPropagation(); onForward?.(m); setShowReactStrip(false); }}
                                    className="text-[11px] text-[var(--text-muted)] hover:underline px-1.5"
                                    data-testid={`forward-${m.id}`}
                                >{tr("إعادة توجيه")}</button>
                            )}
                            {mine && !m.deleted && (
                                <button
                                    onClick={(e) => { e.stopPropagation(); onDelete?.(m); setShowReactStrip(false); }}
                                    className="text-[11px] text-red-600 hover:underline px-1.5"
                                    data-testid={`delete-${m.id}`}
                                >{tr("حذف")}</button>
                            )}
                            {["❤️", "👍", "😂", "😮", "😢", "🙏"].map(em => (
                        <button
                            key={em}
                            onClick={(e) => { e.stopPropagation(); onReact?.(m, em); setShowReactStrip(false); }}
                            className="text-lg hover:scale-125 transition-transform p-0.5"
                            data-testid={`react-${m.id}-${em}`}
                        >
                            {em}
                        </button>
                    ))}
                </div>
            )}
            {m.forwarded_from && !m.deleted && (
                <div className="flex items-center gap-1 text-[11px] italic opacity-70 mb-1" data-testid={`forwarded-${m.id}`}>
                    <Forward className="w-3 h-3" /> {tr("معاد توجيهها")}{m.forwarded_from.name ? ` · ${m.forwarded_from.name}` : ""}
                </div>
            )}
            {m.reply_to && (
                <div className="reply-quote">
                    <div className="font-bold text-[11px]">{m.reply_to.sender_name || (mine ? tr("أنت") : tr("الطرف الآخر"))}</div>
                    <div className="line-clamp-2">{
                        m.reply_to.image || /^📷\s+https?:\/\//.test(m.reply_to.text || "") ? <span className="flex items-center gap-1"><ImageIcon className="w-3.5 h-3.5" /> {tr("صورة")}</span>
                        : m.reply_to.voice || /^🎙️\s+https?:\/\//.test(m.reply_to.text || "") ? <span className="flex items-center gap-1"><Mic className="w-3.5 h-3.5" /> {tr("رسالة صوتية")}</span>
                        : m.reply_to.location || /^📍\s+https?:\/\//.test(m.reply_to.text || "") ? <span className="flex items-center gap-1"><MapPin className="w-3.5 h-3.5" /> {tr("الموقع")}</span>
                        : m.reply_to.text || ""
                    }</div>
                </div>
            )}
            {m.deleted ? (
                <span className="italic opacity-70" data-testid="deleted-message">{tr("تم حذف هذه الرسالة")}</span>
            ) : (<>
            {m.image && <img src={m.image} alt="" loading="lazy" decoding="async" role="button" tabIndex={0} aria-label={tr("صورة")} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }} onClick={() => onImageClick(m.image)} className="rounded-lg max-w-full max-h-64 object-cover cursor-zoom-in" />}
            {m.voice && <audio controls src={m.voice} className="max-w-full mt-1" />}
            {m.location && !liveShare && (
                <a href={`https://www.google.com/maps/search/?api=1&query=${m.location.lat},${m.location.lng}`} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 underline">
                    <MapPin className="w-4 h-4" /> {tr("عرض الموقع")}
                </a>
            )}
            {liveShare && (
                <div>
                    <a href={`https://www.google.com/maps/search/?api=1&query=${m.location.lat},${m.location.lng}`} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 p-1 bg-red-500/15 rounded-md border border-red-500/30">
                        <Radio className={`w-4 h-4 text-red-500 ${(!m.location.expires_at || new Date(m.location.expires_at) > new Date()) ? "animate-pulse" : ""}`} />
                        <div>
                            <div className="font-bold text-red-500 text-xs">{tr("موقع حي مباشر")}</div>
                            {m.location.expires_at && <div className="text-[10px] opacity-70">{new Date(m.location.expires_at).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit" })}</div>}
                        </div>
                    </a>
                    {mine && onStopLiveShare && (!m.location.expires_at || new Date(m.location.expires_at) > new Date()) && (
                        <button onClick={() => onStopLiveShare(m)} data-testid={`stop-live-share-${m.id}`} className="mt-1 text-[11px] font-bold text-red-600 hover:underline">{tr("إيقاف المشاركة")}</button>
                    )}
                </div>
            )}
            {/* Backward-compat: legacy mobile messages stored URLs inside `text`
                with an emoji prefix (📷 / 🎙️ / 📍). Hide that text in the
                bubble — the URL is rendered as media just above/below. */}
            {m.text && !/^(📷|🎙️|📍)\s+https?:\/\//.test(m.text) && (
                <span className="whitespace-pre-wrap" data-testid="bubble-text">
                    {linkify(m.text)}
                </span>
            )}
            {/* If a legacy text-with-emoji-URL message has NO media field,
                render the media from the embedded URL so the recipient still
                sees the image/voice/location, not the raw link. */}
            {m.text && /^📷\s+https?:\/\//.test(m.text) && !m.image && (
                <img src={m.text.slice("📷 ".length).trim()} alt="" loading="lazy" decoding="async" role="button" tabIndex={0} aria-label={tr("صورة")} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }} onClick={() => onImageClick(m.text.slice("📷 ".length).trim())} className="rounded-lg max-w-full max-h-64 object-cover cursor-zoom-in" />
            )}
            {m.text && /^🎙️\s+https?:\/\//.test(m.text) && !m.voice && (
                <audio controls src={m.text.slice("🎙️ ".length).trim()} className="max-w-full mt-1" />
            )}
            {m.text && /^📍\s+https?:\/\//.test(m.text) && !m.location && (
                <a href={m.text.slice("📍 ".length).trim()} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 underline">
                    <MapPin className="w-4 h-4" /> {tr("عرض الموقع")}
                </a>
            )}
            {translation && (
                <div className="mt-1 pt-1 border-t border-black/10 text-[12px] italic flex gap-1">
                    <Languages className="w-3 h-3 mt-0.5" /> {translation}
                </div>
            )}
            <span className="meta">
                {m.text && !mine && !translation && (
                    <button onClick={() => onTranslate(m)} disabled={isTranslating} className="hover:underline">
                        <Languages className="inline w-3 h-3" /> {isTranslating ? "..." : tr("ترجم")}
                    </button>
                )}
                {isPinned && <Pin className="inline w-3 h-3 text-[var(--primary)]" data-testid={`pinned-${m.id}`} />}
                {(m.starred_by || []).includes(myId) && <Star className="inline w-3 h-3 text-amber-500 fill-current" data-testid={`starred-${m.id}`} />}
                {m.edited_at && <span className="italic" data-testid={`edited-${m.id}`}>{tr("تم التعديل")}</span>}
                <span>{new Date(m.ts).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit" })}</span>
                {mine && (
                    m.queued ? <span data-testid="chat-msg-queued" title={tr("في الانتظار")}>…</span>
                    : m.failed ? <button type="button" onClick={() => onRetry?.(m)} className="text-red-500 font-bold hover:underline" title={tr("فشل الإرسال — اضغط لإعادة المحاولة")} data-testid={`retry-message-${m.id}`}>!</button>
                    : m.pending ? <Check className="w-3 h-3 opacity-60" />
                    : m.read_at ? <CheckCheck className="w-3.5 h-3.5" style={{ color: "#B5E61D", strokeWidth: 3 }} />
                    : m.delivered ? <CheckCheck className="w-3.5 h-3.5" style={{ color: "rgba(181,230,29,0.55)", strokeWidth: 3 }} />
                    : <Check className="w-3.5 h-3.5" style={{ color: "#B5E61D", strokeWidth: 3 }} />
                )}
            </span>
            {/* Reactions chips — WhatsApp-style under the bubble */}
            </>)}
            {m.reactions && !m.deleted && Object.keys(m.reactions).length > 0 && (
                <div className="absolute -bottom-3 end-2 flex gap-0.5" data-testid={`bubble-reactions-${m.id}`}>
                    {Object.entries(m.reactions).map(([em, users]) => (
                        <span key={em} className="bg-[var(--surface)] shadow-sm border border-[var(--border)] rounded-full px-1.5 py-0.5 text-[11px] flex items-center gap-0.5">
                            <span>{em}</span>
                            {(users || []).length > 1 && <span className="text-[9px] text-[var(--text-muted)] font-bold">{(users || []).length}</span>}
                        </span>
                    ))}
                </div>
            )}
        </div>
    );
};

export default function ChatPage() {
    const { user, loading: au } = useAuth();
    const { country } = useCountry();
    const { t, lang, tr } = useI18n();
    const [searchParams] = useSearchParams();
    const initialTo = searchParams.get("to");
    const initialListing = searchParams.get("listing");

    const [convos, setConvos] = useState([]);
    const [activeConvoId, setActiveConvoId] = useState(null);
    const [activeOther, setActiveOther] = useState(null);
    const [messages, setMessages] = useState([]);
    const [input, setInput] = useState("");
    const [translations, setTranslations] = useState({});
    const [translating, setTranslating] = useState(null);
    const [imgPreview, setImgPreview] = useState(null);
    const [replyTo, setReplyTo] = useState(null);
    const [peerTyping, setPeerTyping] = useState(false);
    const [peerActivity, setPeerActivity] = useState("typing");
    const [editing, setEditing] = useState(null);
    const [chatBlocked, setChatBlocked] = useState(null); // Task B hard-block verdict + draft
    const [guardian, setGuardian] = useState(null); // Novel3 chat guardian hold {text, patterns, holdUntil}
    const [guardianLeft, setGuardianLeft] = useState(0);
    useEffect(() => {
        if (!guardian) return undefined;
        const tick = () => setGuardianLeft(Math.max(0,
            Math.ceil((guardian.holdUntil - Date.now()) / 1000)));
        tick();
        const t = setInterval(tick, 500);
        return () => clearInterval(t);
    }, [guardian]);
    const [showArchived, setShowArchived] = useState(false);
    const [starred, setStarred] = useState(null); // null=hidden, []=loaded empty
    const toggleStarred = async () => {
        if (starred !== null) { setStarred(null); return; }
        try {
            const { data } = await api.get("/chat/starred");
            setStarred(Array.isArray(data) ? data : (data?.items || []));
        } catch (_) { setStarred([]); }
    };
    const [pinnedMsgs, setPinnedMsgs] = useState([]);
    useEffect(() => {
        if (!activeConvoId) { setPinnedMsgs([]); return undefined; }
        let cancelled = false;
        api.get(`/chat/conversations/${activeConvoId}/pinned`)
            .then(({ data }) => { if (!cancelled) setPinnedMsgs(Array.isArray(data?.messages) ? data.messages : []); })
            .catch(() => { if (!cancelled) setPinnedMsgs([]); });
        return () => { cancelled = true; };
    }, [activeConvoId]);
    const togglePin = async (msg) => {
        const isPinned = pinnedMsgs.some((x) => x.id === msg.id);
        try {
            const { data } = await api.post(`/chat/messages/${msg.id}/pin`, { pinned: !isPinned });
            const ids = Array.isArray(data?.pinned_message_ids) ? data.pinned_message_ids : null;
            setPinnedMsgs((prev) => {
                const next = data?.pinned ? [msg, ...prev.filter((x) => x.id !== msg.id)]
                    : prev.filter((x) => x.id !== msg.id);
                return ids ? next.filter((x) => ids.includes(x.id))
                    .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)) : next;
            });
        } catch (e) {
            toast.error(e?.response?.status === 409
                ? tr("الحد الأقصى 5 رسائل مثبتة") : tr("تعذر تثبيت الرسالة"));
        }
    };
    const [privacy, setPrivacy] = useState(null);
    const [showPrivacy, setShowPrivacy] = useState(false);
    const [threadSearch, setThreadSearch] = useState(null); // {q, results}
    const [forwardSrc, setForwardSrc] = useState(null); // message being forwarded (mobile parity)
    const forwardTo = async (other) => {
        if (!forwardSrc || !other?.id) return;
        try {
            await api.post("/chat/send", {
                receiver_id: other.id,
                text: forwardSrc.text || null,
                image: forwardSrc.image || null,
                voice: forwardSrc.voice || null,
                voice_duration_ms: forwardSrc.voice_duration_ms || null,
                forwarded_from: { message_id: forwardSrc.id },
            });
            setForwardSrc(null);
            toast.success(tr("تمت إعادة التوجيه"));
        } catch (_) { toast.error(tr("تعذرت إعادة التوجيه")); }
    };
    const [presence, setPresence] = useState({}); // {user_id: {online, last_seen}}
    const [recording, setRecording] = useState(false);
    const [startCall, setStartCall] = useState(false);
    const [startVideo, setStartVideo] = useState(false);
    const screenQueueRef = useRef(null);
    const [peerBlocked, setPeerBlocked] = useState(false);
    const recorderRef = useRef(null);
    // Listing context card — fetched once when the chat opens with ?listing=<id>.
    // Acts as a persistent reference at the top of the thread so buyer + seller
    // both know which ad they're discussing (sellers often have many ads).
    const [listingCtx, setListingCtx] = useState(null);
    const [showViewing, setShowViewing] = useState(false);
    useEffect(() => {
        if (!initialListing) { setListingCtx(null); return; }
        api.get(`/listings/${initialListing}`).then(({ data }) => setListingCtx(data)).catch(() => setListingCtx(null));
    }, [initialListing]);

    // Whenever the active conversation changes, look for a listing reference
    // inside its messages and pin that listing as the sticky context card —
    // so the link stays visible across reloads and after switching chats.
    useEffect(() => {
        if (!activeConvoId) return;
        if (initialListing) return; // explicit deep-link wins
        const withListing = (messages || []).find((m) => m.listing_id || m.listing?.id);
        const lid = withListing?.listing_id || withListing?.listing?.id;
        if (!lid) return;
        // Avoid refetch if we already have the right listing pinned
        if (listingCtx && (listingCtx.id === lid || listingCtx.slug === lid)) return;
        api.get(`/listings/${lid}`).then(({ data }) => setListingCtx(data)).catch(() => {});
    }, [activeConvoId, messages, initialListing, listingCtx]);

    // ----------- Auto-send "listing card" first message -----------
    // When the user opens the chat from a listing detail page (?to=<seller>&listing=<id>)
    // and the conversation has NO prior message referencing this listing,
    // send a templated intro message so both buyer and seller have a clear
    // anchor of which ad is being discussed. Runs exactly once per (convo,listing).
    const autoSentRef = useRef(new Set());
    useEffect(() => {
        if (!user || !activeConvoId || !activeOther?.id) return;
        if (!initialListing || !listingCtx) return;
        const key = `${activeConvoId}::${initialListing}`;
        if (autoSentRef.current.has(key)) return;
        // If any existing message already references this listing, skip — we
        // don't want to spam on every page reload.
        const alreadyRefs = (messages || []).some((m) => m.listing_id === initialListing);
        if (alreadyRefs) { autoSentRef.current.add(key); return; }
        // Only auto-send for buyers (current user is NOT the listing owner).
        if (listingCtx.user_id && listingCtx.user_id === user.id) { autoSentRef.current.add(key); return; }
        autoSentRef.current.add(key);
        const origin = (typeof window !== "undefined" && window.location?.origin) || "";
        const text = `${tr("استفسار عن")}: ${listingCtx.title}\n${origin}/listing/${listingCtx.id}`;
        api.post("/chat/send", {
            receiver_id: activeOther.id,
            listing_id: initialListing,
            text,
        }).catch(() => { /* WS broadcast or next reload will reconcile */ });
    }, [user, activeConvoId, activeOther?.id, initialListing, listingCtx, messages, tr]);

    const scrollRef = useRef(null);
    const inputRef = useRef(null);
    const isAtBottomRef = useRef(true);
    // True only for the very first render after opening a thread — used to do
    // a one-time scroll-to-bottom and then NEVER force a scroll again unless
    // the user is the sender of the new message.
    const initialLoadRef = useRef(true);
    const [showScrollDown, setShowScrollDown] = useState(false);
    const typingDebounce = useRef(null);
    const peerTypingTimer = useRef(null);

    // Single WS connection
    const { send: wsSend, connected, subscribe } = useChatSocket();

    // Offline queue wiring (chatQueueWiring): country+convo scoped
    // localStorage outbox. Flush on open and on browser "online";
    // blocked messages are never enqueued (see send()).
    useEffect(() => {
        const queueConvoId = activeConvoId
            || (activeOther?.id ? `new_${activeOther.id}_${initialListing || "direct"}` : null);
        if (!user || !queueConvoId || typeof window === "undefined") return undefined;
        const screenQueue = createScreenQueue({
            storage: window.localStorage,
            countryCode: country || user.country_code,
            convoId: queueConvoId,
            isOnline: () => navigator.onLine,
            send: async (payload) => {
                const { data } = await api.post("/chat/send", {
                    ...payload,
                    reply_to: payload.reply_to ? { id: payload.reply_to } : null,
                });
                setMessages((m) => m.map((x) => x.client_message_id === payload.client_message_id
                    ? { ...data, pending: false, queued: false, failed: false } : x));
                return true;
            },
        });
        screenQueueRef.current = screenQueue;
        if (!screenQueue) return undefined;
        // Restore queued bubbles after reload so offline sends are
        // visible (not just silently flushed), deduped by client id.
        screenQueue.pending().then((items) => {
            if (!items?.length) return;
            setMessages((prev) => {
                const known = new Set(prev.map((x) => x.client_message_id).filter(Boolean));
                const restored = items.filter((i) => !known.has(i.client_msg_id)).map((i) => ({
                    id: `tmp_${i.client_msg_id}`, client_message_id: i.client_msg_id,
                    sender_id: user.id, receiver_id: i.receiver_id, listing_id: i.listing_id,
                    text: i.text, reply_to: i.reply_to ? { id: i.reply_to } : null,
                    ts: i.created_at ? new Date(i.created_at).toISOString() : new Date().toISOString(),
                    pending: true, queued: true,
                }));
                return restored.length ? [...prev, ...restored] : prev;
            });
        }).catch(() => {});
        screenQueue.flush().catch(() => {});
        const unbind = screenQueue.bindOnline(window);
        return () => { unbind(); if (screenQueueRef.current === screenQueue) screenQueueRef.current = null; };
    }, [user, activeConvoId, activeOther?.id, initialListing, country]);

    // ----------- Scrolling helpers -----------
    const handleScroll = () => {
        const el = scrollRef.current; if (!el) return;
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        const near = dist < 80;
        isAtBottomRef.current = near;
        setShowScrollDown(!near && el.scrollHeight > el.clientHeight + 200);
        // Load older when scrolled near the top.
        if (el.scrollTop < 80) {
            const prevHeight = el.scrollHeight;
            loadOlderMessages?.()?.then?.(() => {
                // Preserve visual position after older messages prepend.
                requestAnimationFrame(() => {
                    const next = scrollRef.current;
                    if (next) next.scrollTop = next.scrollHeight - prevHeight;
                });
            });
        }
    };
    const scrollToBottom = useCallback((smooth = true) => {
        const el = scrollRef.current; if (!el) return;
        el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
        isAtBottomRef.current = true;
        setShowScrollDown(false);
    }, []);

    // ----------- Hide BottomNav on active convo (mobile) -----------
    useEffect(() => {
        if (activeConvoId) document.body.classList.add("chat-active");
        else document.body.classList.remove("chat-active");
        return () => document.body.classList.remove("chat-active");
    }, [activeConvoId]);

    // ----------- iOS keyboard-safe height -----------
    // Reads window.visualViewport.height (shrinks when the on-screen keyboard
    // opens) and writes it to --hp-vh so the fixed chat shell stays clamped
    // to the visible area — no input hidden behind the keyboard or Safari
    // bottom toolbar.
    useEffect(() => {
        if (!activeConvoId) return;
        const setVh = () => {
            const h = window.visualViewport?.height || window.innerHeight;
            document.documentElement.style.setProperty("--hp-vh", `${h}px`);
        };
        setVh();
        const vv = window.visualViewport;
        if (vv) {
            // `resize` covers keyboard open/close + orientation change.
            // We intentionally DO NOT listen to `scroll` here — listening to
            // visualViewport scroll updates --hp-vh continuously as the user
            // pans, which retriggers layout and was causing the runaway
            // "forced scroll to bottom" bug.
            vv.addEventListener("resize", setVh);
        }
        window.addEventListener("resize", setVh);
        return () => {
            if (vv) {
                vv.removeEventListener("resize", setVh);
            }
            window.removeEventListener("resize", setVh);
            document.documentElement.style.removeProperty("--hp-vh");
        };
    }, [activeConvoId]);

    // ----------- Notification ping + vibration -----------
    // Signature Harajplus sound — see /lib/notificationSound.js
    const playPing = () => { playNotificationSound(); };

    // ----------- Load conversations -----------
    useEffect(() => {
        if (!user) return;
        const loadConversations = async () => {
            try {
                const { data } = await api.get("/chat/conversations", { params: showArchived ? { archived: 1 } : {} });
                const list = Array.isArray(data) ? data : (Array.isArray(data?.conversations) ? data.conversations : (Array.isArray(data?.items) ? data.items : []));
                setConvos(list);
                if (initialTo) {
                    const cid = [user.id, initialTo].sort().join("_");
                    setActiveConvoId(cid);
                    const found = list.find((c) => c.id === cid);
                    if (found) setActiveOther(found.other);
                    else setActiveOther({ id: initialTo, name: tr("البائع") });
                }
            } catch (_) { /* WS events remain authoritative when available */ }
        };
        loadConversations();
        // REST fallback keeps the inbox live on hosts that do not provide
        // Redis fan-out or when a browser/network blocks WebSocket upgrades.
        const timer = setInterval(() => { if (!connected) loadConversations(); }, 8000);
        return () => clearInterval(timer);
    }, [user, initialTo, tr, connected, showArchived]);

    // ----------- Load messages once when convo opens -----------
    const [loadingOlder, setLoadingOlder] = useState(false);
    const [hasMoreMessages, setHasMoreMessages] = useState(true);
    useEffect(() => {
        if (!activeConvoId) return;
        let cancelled = false;
        setHasMoreMessages(true);
        // `initial` flag tells the auto-scroll guard "we just opened this thread,
        // it's OK to jump to the latest message ONCE". Subsequent loads must
        // preserve whatever position the user has scrolled to.
        initialLoadRef.current = true;
        const applyServerMessages = (data) => {
            if (cancelled) return;
            const list = Array.isArray(data) ? data : (Array.isArray(data?.messages) ? data.messages : (Array.isArray(data?.items) ? data.items : []));
            setMessages((current) => {
                const pending = current.filter((m) => m.pending || String(m.id).startsWith("tmp_"));
                const merged = new Map(list.map((m) => [m.id, m]));
                pending.forEach((m) => merged.set(m.id, m));
                return Array.from(merged.values()).sort((a, b) => new Date(a.ts || a.created_at || 0) - new Date(b.ts || b.created_at || 0));
            });
        };
        api.get(`/chat/messages/${activeConvoId}`).then(({ data }) => {
            applyServerMessages(data);
            // One-time jump to latest message when the thread first opens.
            // After this, the user controls the scroll completely — no more
            // forced scrolls from incoming messages, image loads, or keyboard.
            requestAnimationFrame(() => {
                const el = scrollRef.current;
                if (el) { el.scrollTop = el.scrollHeight; }
                initialLoadRef.current = false;
            });
            setTimeout(() => inputRef.current?.focus(), 80);
            wsSend({ type: "read", convo_id: activeConvoId });
        }).catch(() => {});
        // If WebSocket upgrades are blocked, reconcile recent messages without
        // reloading the page. The merge above preserves optimistic outbox rows.
        const fallback = setInterval(() => {
            if (!connected) api.get(`/chat/messages/${activeConvoId}`).then(({ data }) => applyServerMessages(data)).catch(() => {});
        }, 7000);
        return () => { cancelled = true; clearInterval(fallback); };
    }, [activeConvoId, wsSend, connected]);

    // Load older messages (cursor pagination) when user scrolls to the top
    const loadOlderMessages = useCallback(async () => {
        if (!activeConvoId || loadingOlder || !hasMoreMessages || messages.length === 0) return;
        const oldest = messages[0]?.ts;
        if (!oldest) return;
        setLoadingOlder(true);
        try {
            const { data } = await api.get(`/chat/messages/${activeConvoId}`, { params: { before: oldest, limit: 50 } });
            const older = Array.isArray(data) ? data : (Array.isArray(data?.messages) ? data.messages : (Array.isArray(data?.items) ? data.items : []));
            if (older.length === 0) setHasMoreMessages(false);
            else setMessages((prev) => [...older, ...prev]);
            if (!data?.has_more) setHasMoreMessages(false);
        } catch (_) { setHasMoreMessages(false); }
        finally { setLoadingOlder(false); }
    }, [activeConvoId, loadingOlder, hasMoreMessages, messages]);

    // ----------- Fetch presence of active peer -----------
    useEffect(() => {
        if (!activeOther?.id) return;
        api.get(`/chat/presence/${activeOther.id}`).then(({ data }) => {
            setPresence((p) => ({ ...p, [activeOther.id]: data }));
        }).catch(() => {});
    }, [activeOther?.id]);

    // ----------- WS event subscriptions -----------
    useEffect(() => {
        if (!user) return;
        const offs = [];

        offs.push(subscribe("message", (ev) => {
            const m = ev.data;
            if (!m) return;
            // Belongs to current convo?
            if (m.convo_id === activeConvoId) {
                setMessages((prev) => {
                    // Replace any optimistic tmp with the same text+ts within 5s
                    const idx = prev.findIndex((x) => (x.client_message_id && x.client_message_id === m.client_message_id) || (String(x.id).startsWith("tmp_") && x.sender_id === m.sender_id && x.text === m.text));
                    if (idx >= 0) {
                        const next = prev.slice();
                        next[idx] = m;
                        return next;
                    }
                    // Avoid duplicates
                    if (prev.some((x) => x.id === m.id)) return prev;
                    return [...prev, m];
                });
                if (m.sender_id !== user.id) {
                    playPing();
                    // Immediately mark conversation as read since we're viewing it
                    wsSend({ type: "read", convo_id: activeConvoId });
                }
                // Only auto-scroll when the USER sent the message. Never force-
                // scroll for incoming messages — let the user read in peace.
                if (m.sender_id === user.id) {
                    setTimeout(() => scrollToBottom(true), 20);
                }
            } else {
                // Update conversations list with new last message
                setConvos((cs) => {
                    const idx = cs.findIndex((c) => c.id === m.convo_id);
                    const others = idx >= 0 ? cs.filter((_, i) => i !== idx) : cs;
                    const base = idx >= 0 ? cs[idx] : { id: m.convo_id, other: { id: m.sender_id, name: m.sender?.name || tr("مستخدم") }, unread: 0 };
                    return [{ ...base, last_message: m.text || "[وسائط]", last_ts: m.ts, unread: (base.unread || 0) + (m.sender_id !== user.id ? 1 : 0) }, ...others];
                });
            }
        }));

        offs.push(subscribe("typing", (ev) => {
            if (!activeOther || ev.from !== activeOther.id || (ev.convo_id && ev.convo_id !== activeConvoId)) return;
            setPeerTyping(!!ev.is_typing);
            setPeerActivity(ev.kind === "recording" ? "recording" : "typing");
            if (peerTypingTimer.current) clearTimeout(peerTypingTimer.current);
            if (ev.is_typing) peerTypingTimer.current = setTimeout(() => setPeerTyping(false), 4000);
        }));

        offs.push(subscribe("presence", (ev) => {
            setPresence((p) => ({ ...p, [ev.user_id]: { online: ev.online, last_seen: ev.last_seen } }));
        }));

        offs.push(subscribe("delivered", (ev) => {
            setMessages((prev) => prev.map((m) => m.id === ev.message_id ? { ...m, delivered: true } : m));
        }));

        offs.push(subscribe("read", (ev) => {
            if (ev.convo_id === activeConvoId) {
                setMessages((prev) => prev.map((m) => m.sender_id === user.id ? { ...m, read_at: ev.ts || new Date().toISOString() } : m));
            }
        }));

        // Reactions WS — peer reacted on a message in our convo.
        offs.push(subscribe("reaction", (ev) => {
            if (ev.convo_id && ev.convo_id !== activeConvoId) return;
            setMessages((prev) => prev.map((m) => m.id === ev.message_id ? { ...m, reactions: ev.reactions } : m));
        }));

        offs.push(subscribe("message_edited", (ev) => {
            setMessages((prev) => prev.map((m) => m.id === ev.message_id ? { ...m, text: ev.text, edited_at: ev.edited_at } : m));
        }));

        offs.push(subscribe("message_deleted", (ev) => {
            setMessages((prev) => prev.map((m) => m.id === ev.message_id ? {
                ...m, deleted: true, deleted_at: ev.deleted_at, text: null, image: null, voice: null, location: null, reply_to: null, reactions: {}, pending: false,
            } : m));
        }));

        return () => {
            offs.forEach((off) => off());
            if (peerTypingTimer.current) clearTimeout(peerTypingTimer.current);
        };
    }, [user, subscribe, activeConvoId, activeOther, scrollToBottom, wsSend, tr]);

    // ----------- Send message -----------
    const send = async (extra = {}) => {
        if (!activeOther) return;
        const text = (extra.text ?? input).trim();
        if (editing && !extra.image && !extra.voice && !extra.location) {
            if (!text) return;
            const target = editing;
            setEditing(null); setInput("");
            try {
                const { data } = await api.patch(`/chat/messages/${target.id}`, { text });
                setMessages((prev) => prev.map((x) => x.id === target.id ? { ...x, text: data.text, edited_at: data.edited_at } : x));
            } catch (e) {
                const blocked = parseChatBlocked(e);
                if (blocked) {
                    setInput(text);
                    setChatBlocked({ verdict: blocked, draft: text });
                } else {
                    toast.error(e?.response?.status === 409 ? tr("انتهت مهلة التعديل (15 دقيقة)") : tr("تعذر تعديل الرسالة"));
                }
            }
            return;
        }
        if (!text && !extra.image && !extra.voice && !extra.location) return;
        // Novel3 guardian: pre-send scam-pattern hold (10s). The
        // message is NOT sent until the user reports or confirms
        // "I understand, continue" after the hold; server chat law
        // (flags/hard blocks) is unchanged.
        if (text && !extra.guardianAck) {
            try {
                const { data } = await api.post("/chat/guardian/check",
                    { text });
                if (data?.risk) {
                    setGuardian({ text, patterns: data.patterns || [],
                        holdUntil: Date.now()
                            + (data.hold_seconds || 10) * 1000 });
                    return;
                }
            } catch (_) { /* guardian is advisory; never trap send */ }
        }
        if (!extra.image && !extra.voice && !extra.location) setInput("");
        if (inputRef.current) inputRef.current.style.height = "auto";

        const replySnapshot = replyTo ? {
            id: replyTo.id, text: replyTo.text, image: replyTo.image,
            sender_name: replyTo.sender_id === user.id ? tr("أنت") : (activeOther?.name || tr("الطرف الآخر")),
        } : null;
        setReplyTo(null);

        const tmpId = `tmp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const clientMessageId = `${user.id}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
        const optimistic = {
            id: tmpId, client_message_id: clientMessageId, sender_id: user.id, receiver_id: activeOther.id,
            text: text || null, image: extra.image || null, voice: extra.voice || null,
            location: extra.location || null, reply_to: replySnapshot,
            ts: new Date().toISOString(), pending: true,
        };
        setMessages((m) => [...m, optimistic]);
        isAtBottomRef.current = true;
        setTimeout(() => scrollToBottom(true), 20);
        setTimeout(() => inputRef.current?.focus(), 30);

        if (text && !extra.image && !extra.voice && !extra.location
            && typeof navigator !== "undefined" && !navigator.onLine
            && screenQueueRef.current) {
            const item = await screenQueueRef.current.queue.enqueue({
                receiver_id: activeOther.id, listing_id: initialListing || null,
                text, reply_to: replySnapshot?.id || null,
                client_message_id: clientMessageId,
            }).catch(() => null);
            setMessages((m) => m.map((x) => x.id === tmpId
                ? (item ? { ...x, pending: true, queued: true, failed: false }
                        : { ...x, pending: false, failed: true }) : x));
            return;
        }
        try {
            const { data: msg } = await api.post("/chat/send", {
                receiver_id: activeOther.id,
                listing_id: initialListing || null,
                client_message_id: clientMessageId,
                text: text || null,
                image: extra.image || null,
                voice: extra.voice || null,
                location: extra.location || null,
                reply_to: replySnapshot,
            });
            setMessages((m) => m.map((x) => x.id === tmpId ? msg : x));
            setActiveConvoId(msg.convo_id);
            setChatBlocked(null);
        } catch (e) {
            const blocked = parseChatBlocked(e);
            if (blocked) {
                // Appeal-safe: draft back in the input for edit &
                // resend, optimistic bubble removed (never sent).
                setMessages((m) => m.filter((x) => x.id !== tmpId));
                setInput(text);
                setChatBlocked({ verdict: blocked, draft: text });
            } else if (text && !extra.image && !extra.voice && !extra.location && screenQueueRef.current) {
                // Offline/transient failure: persist in the country-scoped
                // outbox with the SAME client_message_id (idempotent retry).
                const item = await screenQueueRef.current.queue.enqueue({
                    receiver_id: activeOther.id,
                    listing_id: initialListing || null,
                    text,
                    reply_to: replySnapshot?.id || null,
                    client_message_id: clientMessageId,
                }).catch(() => null);
                setMessages((m) => m.map((x) => x.id === tmpId
                    ? (item ? { ...x, pending: true, queued: true, failed: false }
                            : { ...x, pending: false, failed: true }) : x));
            } else {
                setMessages((m) => m.map((x) => x.id === tmpId ? { ...x, pending: false, failed: true } : x));
            }
        }
    };

    const retryFailedMessage = async (message) => {
        if (!activeOther?.id || !message?.failed) return;
        const clientMessageId = message.client_message_id || (String(message.id || "").startsWith("tmp_") ? message.id : `retry_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
        setMessages((items) => items.map((item) => item.id === message.id ? { ...item, pending: true, failed: false, client_message_id: clientMessageId } : item));
        try {
            const { data } = await api.post("/chat/send", {
                receiver_id: message.receiver_id || activeOther.id,
                listing_id: message.listing_id || null,
                text: message.text || null,
                image: message.image || null,
                voice: message.voice || null,
                location: message.location || null,
                reply_to: message.reply_to || null,
                client_message_id: clientMessageId,
            });
            setMessages((items) => items.map((item) => item.id === message.id ? { ...data, pending: false, failed: false } : item));
        } catch (_) {
            setMessages((items) => items.map((item) => item.id === message.id ? { ...item, pending: false, failed: true } : item));
        }
    };

    // ----------- Typing notify (debounced) -----------
    const notifyTyping = useCallback((isTyping) => {
        if (!activeOther?.id) return;
        wsSend({ type: "typing", to: activeOther.id, convo_id: activeConvoId, is_typing: isTyping });
    }, [activeConvoId, activeOther?.id, wsSend]);

    const onInputChange = (e) => {
        setInput(e.target.value);
        // Auto-grow
        e.target.style.height = "auto";
        e.target.style.height = Math.min(e.target.scrollHeight, 120) + "px";
        // Throttle typing event — fire "typing=true" once, schedule "false" after 2s idle
        notifyTyping(true);
        if (typingDebounce.current) clearTimeout(typingDebounce.current);
        typingDebounce.current = setTimeout(() => notifyTyping(false), 2000);
    };

    // ----------- Media (image/voice/location) -----------
    const uploadAndSend = async (file, type) => {
        try {
            // Media compression wiring: images are re-encoded (1600px
            // WebP, EXIF stripped) before upload; fail closed on an
            // unreadable/oversize image instead of uploading the original.
            let uploadFile = file;
            if (type === "image") {
                const compressed = await compressImageFile(file);
                if (!compressed.file) { toast.error(tr("فشل الرفع")); return; }
                uploadFile = compressed.file;
            }
            const fd = new FormData();
            fd.append("file", uploadFile);
            fd.append("folder", "chat");
            fd.append("resource_type", type === "voice" ? "video" : "image");
            const { data: out } = await api.post("/media/upload", fd);
            if (out.url) {
                if (type === "voice") send({ voice: out.url });
                else send({ image: out.url });
            }
        } catch (_) { toast.error(tr("فشل الرفع")); }
    };
    const sendLiveLocation = async () => {
        if (!activeOther?.id) return;
        if (!navigator.geolocation) { toast.error(tr("المتصفح لا يدعم تحديد الموقع")); return; }
        if (!await confirmDialog(tr("شارك موقعك الحي لمدة 15 دقيقة. هل تريد المتابعة؟"))) return;
        navigator.geolocation.getCurrentPosition(
            async (pos) => {
                try {
                    const { data } = await api.post("/chat/location-share", {
                        receiver_id: activeOther.id,
                        lat: pos.coords.latitude, lng: pos.coords.longitude, duration_minutes: 15,
                    });
                    // Server persists the share message but does not fan it
                    // out over the socket, so append it locally for the sender.
                    setMessages((prev) => [...prev, {
                        id: `live_${data.id}`, convo_id: activeConvoId, sender_id: user.id,
                        receiver_id: activeOther.id, text: null,
                        location: { lat: data.lat, lng: data.lng, live_share_id: data.id, expires_at: data.expires_at },
                        ts: data.created_at || new Date().toISOString(), read: false,
                    }]);
                    toast.success(tr("تمت مشاركة موقعك الحي"));
                } catch (e) { toast.error(e?.response?.data?.detail || tr("تعذر مشاركة الموقع الحي")); }
            },
            () => toast.error(tr("تعذر الوصول للموقع"))
        );
    };
    // D2: keep live location shares actually live. Sender: watchPosition ->
    // PATCH /chat/location-share/{id} (throttled). Receiver: poll
    // GET /chat/location-share/{id} and refresh the maps link. Keyed by the
    // active share ids + conversation, so stop / expiry / conversation
    // switch / unmount all tear the watchers and timers down.
    const liveShareKey = useMemo(() => messages
        .filter((m) => m.location?.live_share_id && (!m.convo_id || m.convo_id === activeConvoId) && (!m.location.expires_at || new Date(m.location.expires_at) > new Date()))
        .map((m) => `${m.location.live_share_id}:${m.sender_id === user?.id ? "mine" : "theirs"}:${m.location.expires_at || ""}`)
        .sort().join("|"), [messages, user?.id, activeConvoId]);
    useEffect(() => {
        if (!liveShareKey || !navigator.geolocation && !liveShareKey.includes(":theirs:")) return undefined;
        let cancelled = false;
        const watchers = [];
        const timers = [];
        const markEnded = (shareId) => setMessages((prev) => prev.map((x) => x.location?.live_share_id === shareId
            ? { ...x, location: { ...x.location, expires_at: new Date().toISOString() } } : x));
        for (const part of liveShareKey.split("|")) {
            const [shareId, owner, ...rest] = part.split(":");
            const expiresAt = rest.join(":"); // ISO timestamps contain colons
            const msLeft = expiresAt ? new Date(expiresAt).getTime() - Date.now() : 15 * 60 * 1000;
            if (msLeft <= 0) continue;
            timers.push(setTimeout(() => { if (!cancelled) markEnded(shareId); }, msLeft));
            if (owner === "mine") {
                if (!navigator.geolocation) continue;
                let lastSent = 0;
                const watchId = navigator.geolocation.watchPosition((pos) => {
                    const now = Date.now();
                    if (cancelled || now - lastSent < 10000) return;
                    lastSent = now;
                    const { latitude: lat, longitude: lng } = pos.coords;
                    setMessages((prev) => prev.map((x) => x.location?.live_share_id === shareId
                        ? { ...x, location: { ...x.location, lat, lng } } : x));
                    api.patch(`/chat/location-share/${shareId}`, { lat, lng })
                        .catch((e) => { if (!cancelled && [404, 409].includes(e?.response?.status)) markEnded(shareId); });
                }, () => {}, { enableHighAccuracy: true, maximumAge: 10000 });
                watchers.push(watchId);
            } else {
                const poll = () => {
                    api.get(`/chat/location-share/${shareId}`).then(({ data }) => {
                        if (cancelled) return;
                        if (!data?.active || data.lat == null || data.lng == null) { markEnded(shareId); return; }
                        setMessages((prev) => prev.map((x) => x.location?.live_share_id === shareId
                            ? { ...x, location: { ...x.location, lat: data.lat, lng: data.lng, expires_at: data.expires_at || x.location.expires_at } } : x));
                    }).catch((e) => { if (!cancelled && e?.response?.status === 404) markEnded(shareId); });
                };
                poll();
                timers.push(setInterval(poll, 15000));
            }
        }
        return () => {
            cancelled = true;
            watchers.forEach((id) => navigator.geolocation?.clearWatch(id));
            timers.forEach((id) => { clearInterval(id); clearTimeout(id); });
        };
    }, [liveShareKey, activeConvoId]);

    const stopLiveShare = async (m) => {
        try {
            await api.post(`/chat/location-share/${m.location.live_share_id}/stop`);
            setMessages((prev) => prev.map((x) => x.id === m.id ? { ...x, location: { ...x.location, expires_at: new Date().toISOString() } } : x));
            toast.success(tr("تم إيقاف مشاركة الموقع الحي"));
        } catch (_) { toast.error(tr("تعذر إيقاف مشاركة الموقع الحي")); }
    };
    const sendLocation = async () => {
        if (!navigator.geolocation) { toast.error(tr("المتصفح لا يدعم تحديد الموقع")); return; }
        if (!await confirmDialog(tr("شارك موقعك فقط بعد الاتفاق على الصفقة. هل تريد المتابعة؟"))) return;
        navigator.geolocation.getCurrentPosition(
            (pos) => send({ text: "📍 موقعي", location: { lat: pos.coords.latitude, lng: pos.coords.longitude } }),
            () => toast.error(tr("تعذر الوصول للموقع"))
        );
    };
    const startRecord = async () => {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const mr = new MediaRecorder(stream); const chunks = [];
            mr.ondataavailable = (e) => chunks.push(e.data);
            mr.onstop = async () => {
                const blob = new Blob(chunks, { type: "audio/webm" });
                const file = new File([blob], `voice_${Date.now()}.webm`, { type: "audio/webm" });
                await uploadAndSend(file, "voice");
                stream.getTracks().forEach((t) => t.stop());
            };
            mr.start(); recorderRef.current = mr; setRecording(true);
            wsSend({ type: "typing", to: activeOther?.id, convo_id: activeConvoId, is_typing: true, kind: "recording" });
        } catch (_) { toast.error(tr("تعذر الوصول للميكروفون")); }
    };
    const stopRecord = () => { recorderRef.current?.stop(); recorderRef.current = null; setRecording(false); wsSend({ type: "typing", to: activeOther?.id, convo_id: activeConvoId, is_typing: false, kind: "recording" }); };

    // Axis-5: pin/archive/mute, star, privacy, in-thread search.
    const toggleConvoState = async (c, patch) => {
        try {
            const { data } = await api.put(`/chat/conversations/${c.id}/state`, patch);
            setConvos((prev) => {
                const next = prev.map((x) => x.id === c.id ? { ...x, pinned: data.pinned, archived: data.archived, muted: data.muted } : x);
                return next.filter((x) => !!x.archived === showArchived)
                    .sort((a, b) => (b.pinned - a.pinned) || String(b.last_ts || "").localeCompare(String(a.last_ts || "")));
            });
        } catch (_) { toast.error(tr("تعذر تحديث المحادثة")); }
    };
    const toggleStar = async (msg) => {
        try {
            const { data } = await api.post(`/chat/messages/${msg.id}/star`);
            setMessages((prev) => prev.map((x) => x.id === msg.id
                ? { ...x, starred_by: data.starred ? [...new Set([...(x.starred_by || []), user.id])] : (x.starred_by || []).filter((id) => id !== user.id) }
                : x));
        } catch (_) {}
    };
    const loadPrivacy = async () => {
        setShowPrivacy((v) => !v);
        if (!privacy) { try { const { data } = await api.get("/chat/privacy"); setPrivacy(data); } catch (_) {} }
    };
    const savePrivacy = async (patch) => {
        const next = { ...(privacy || {}), ...patch };
        setPrivacy(next);
        try { const { data } = await api.put("/chat/privacy", patch); setPrivacy(data); } catch (_) { toast.error(tr("تعذر حفظ الخصوصية")); }
    };
    const runThreadSearch = async (q) => {
        setThreadSearch({ q, results: null });
        if (!q || q.trim().length < 2 || !activeConvoId) return;
        try {
            const { data } = await api.get(`/chat/conversations/${activeConvoId}/search`, { params: { q: q.trim() } });
            setThreadSearch({ q, results: data.messages || [] });
        } catch (_) { setThreadSearch({ q, results: [] }); }
    };

    const translateMsg = async (m) => {
        if (translations[m.id] || !m.text) return;
        setTranslating(m.id);
        try {
            const { data } = await api.post("/ai/translate", { text: m.text, target_lang: lang });
            setTranslations((tr2) => ({ ...tr2, [m.id]: data.text }));
        } catch (_) { toast.error(tr("تعذرت الترجمة")); }
        finally { setTranslating(null); }
    };

    // ----------- Memoised render list with date separators + grouping -----------
    const rendered = useMemo(() => {
        const out = [];
        let lastDate = "";
        let lastSender = null;
        let lastTs = 0;
        for (const m of messages) {
            const dlabel = dateLabel(m.ts, lang);
            if (dlabel !== lastDate) {
                out.push({ kind: "date", id: `d_${dlabel}_${m.id}`, label: dlabel });
                lastDate = dlabel; lastSender = null;
            }
            const ts = new Date(m.ts).getTime();
            const firstOfRun = !lastSender || lastSender !== m.sender_id || (ts - lastTs) > 60_000;
            out.push({ kind: "msg", id: m.id, m, firstOfRun });
            lastSender = m.sender_id; lastTs = ts;
        }
        return out;
    }, [messages, lang]);

    const peerPresence = activeOther ? presence[activeOther.id] : null;

    if (au) return <div className="p-10 text-center font-arabic">{t("loading")}</div>;
    if (!user) {
        // Guest gate wiring: contacting a seller requires an account;
        // stash the pending action so it can resume after sign-in.
        const gate = guestGate("contact", user, { listingId: initialListing });
        const stashPending = () => {
            try {
                const pending = createPendingAction("contact", { listingId: initialListing });
                if (pending) window.localStorage.setItem("hp_pending_guest_action", JSON.stringify(pending));
            } catch (_) {}
        };
        return (
        <div className="p-10 text-center font-arabic" data-testid="chat-guest">
            <p className="mb-4">{tr("يجب تسجيل الدخول لاستخدام الرسائل")}</p>
            {gate.requiresAuth && <Link to="/login" onClick={stashPending} data-testid="chat-guest-login-btn" className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2 rounded-full font-bold">{t("login")}</Link>}
        </div>
        );
    }

    return (
        <div className="max-w-7xl mx-auto md:px-4 md:py-4 md:pb-24 lg:pb-4">
            <div className="md:grid md:grid-cols-3 md:gap-4 md:h-[calc(100dvh-150px)]">
                {/* Conversations list */}
                <div className={`bg-[var(--surface)] md:rounded-2xl md:border md:border-[var(--border)] md:overflow-y-auto ${activeConvoId ? "hidden md:block" : ""}`}>
                    <div className="p-4 border-b border-[var(--border)] sticky top-0 bg-[var(--surface)] z-10">
                        <div className="flex items-center gap-2">
                            <h2 className="font-arabic font-bold text-lg text-[var(--text)] flex-1">{tr("المحادثات")}</h2>
                            <span className={`text-[10px] px-2 py-0.5 rounded-full ${connected ? "bg-emerald-500/15 text-emerald-600" : "bg-amber-500/15 text-amber-600"}`}>
                                <span className={`inline-block w-2 h-2 rounded-full align-middle me-1 ${connected ? "bg-emerald-500" : "border border-amber-500"}`} />{connected ? tr("مباشر") : tr("جاري إعادة الاتصال...")}
                            </span>
                            <button onClick={toggleStarred} data-testid="chat-starred-toggle" aria-label={tr("الرسائل المميزة")} className={`text-[11px] px-2 py-1 min-h-11 rounded-full border inline-flex items-center gap-1 ${starred !== null ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "border-[var(--border)] text-[var(--text-muted)]"}`}><Star className="w-3.5 h-3.5" />{tr("الرسائل المميزة")}</button>
                            <button onClick={() => setShowArchived((v) => !v)} data-testid="chat-archived-toggle" className={`text-[11px] px-2 py-1 rounded-full border ${showArchived ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "border-[var(--border)] text-[var(--text-muted)]"}`}>{tr("المؤرشفة")}</button>
                            <button onClick={loadPrivacy} data-testid="chat-privacy-btn" aria-label={tr("خصوصية المحادثة")} className="w-8 h-8 rounded-full bg-[var(--surface-elevated)] text-[var(--text-muted)] flex items-center justify-center"><Shield className="w-4 h-4" /></button>
                        </div>
                        {showPrivacy && privacy && (
                            <div className="mt-3 space-y-2 text-sm font-arabic-body" data-testid="chat-privacy-panel">
                                <div className="font-bold text-[var(--text)]">{tr("خصوصية المحادثة")}</div>
                                <label className="flex items-center justify-between gap-2">{tr("آخر ظهور")}
                                    <select value={privacy.last_seen} onChange={(e) => savePrivacy({ last_seen: e.target.value })} className="bg-[var(--surface-elevated)] rounded-lg px-2 py-1" data-testid="privacy-last-seen">
                                        <option value="everyone">{tr("الجميع")}</option>
                                        <option value="partners">{tr("جهات محادثاتي فقط")}</option>
                                        <option value="nobody">{tr("لا أحد")}</option>
                                    </select>
                                </label>
                                {[["online", "إظهار حالة الاتصال"], ["read_receipts", "مؤشرات القراءة"], ["typing", "مؤشر الكتابة"]].map(([key, label]) => ( // i18n-data: t()/tr() key or canonical copy
                                    <label key={key} className="flex items-center justify-between gap-2">{tr(label)}
                                        <input type="checkbox" checked={!!privacy[key]} onChange={(e) => savePrivacy({ [key]: e.target.checked })} data-testid={`privacy-${key}`} />
                                    </label>
                                ))}
                            </div>
                        )}
                    </div>
                    {starred !== null ? (
                        <div data-testid="chat-starred-list">
                            {starred.length === 0 ? <div className="p-8 text-center text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد بيانات بعد")}</div>
                            : starred.map((m) => { const c = convos.find((x) => x.id === m.convo_id); return (
                                <button key={m.id} type="button" data-testid={`starred-msg-${m.id}`} disabled={!c}
                                    onClick={() => { if (c) { setActiveConvoId(c.id); setActiveOther(c.other); } }}
                                    className="w-full p-3 flex items-start gap-2 text-start border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] disabled:opacity-60">
                                    <Star className="w-4 h-4 text-amber-500 fill-current shrink-0 mt-0.5" />
                                    <span className="min-w-0"><span className="block text-sm text-[var(--text)] truncate">{m.text || tr("محادثة")}</span>
                                    <span className="block text-[11px] text-[var(--text-muted)]">{c?.other?.name || ""} {(m.ts || m.created_at || "").slice(0, 16).replace("T", " ")}</span></span>
                                </button>); })}
                        </div>
                    ) : convos.length === 0 ? (
                        <div className="p-8 text-center text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد محادثات بعد")}</div>
                    ) : (
                        convos.map((c) => (
                            <div key={c.id} className={`w-full p-3 flex items-center gap-2 hover:bg-[var(--surface-elevated)] border-b border-[var(--border)] ${activeConvoId === c.id ? "bg-[var(--primary)]/10" : ""}`}>
                            <button data-testid={`convo-${c.id}`} onClick={() => { setActiveConvoId(c.id); setActiveOther(c.other); }} className="flex-1 min-w-0 flex items-center gap-3 text-start">
                                <div className="relative w-11 h-11 shrink-0">
                                    <div className="w-11 h-11 rounded-full bg-gradient-to-br from-[var(--primary)] to-[var(--primary-hover)] text-[var(--primary-fg)] flex items-center justify-center font-bold font-arabic">{c.other?.name?.[0] || "U"}</div>
                                    {presence[c.other?.id]?.online && <span className="absolute -bottom-0.5 -end-0.5 w-3 h-3 rounded-full bg-emerald-500 border-2 border-[var(--surface)]"></span>}
                                </div>
                                <div className="flex-1 min-w-0">
                                    <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{c.other?.name || tr("محادثة")}</div>
                                    <div className="text-xs text-[var(--text-muted)] font-arabic-body truncate">{c.last_message}</div>
                                </div>
                                {c.unread > 0 && <span className="bg-[var(--danger)] text-white text-[10px] rounded-full w-5 h-5 flex items-center justify-center font-bold">{c.unread}</span>}
                            </button>
                            <div className="flex flex-col gap-1 shrink-0">
                                <button onClick={() => toggleConvoState(c, { pinned: !c.pinned })} data-testid={`convo-pin-${c.id}`} aria-label={c.pinned ? tr("إلغاء التثبيت") : tr("تثبيت المحادثة")} title={c.pinned ? tr("مثبتة") : tr("تثبيت المحادثة")} className={`w-7 h-7 rounded-full flex items-center justify-center ${c.pinned ? "bg-[var(--primary)]/15 text-[var(--primary)]" : "text-[var(--text-muted)] hover:bg-[var(--surface-elevated)]"}`}><Pin className="w-3.5 h-3.5" /></button>
                                <button onClick={() => toggleConvoState(c, { muted: !c.muted })} data-testid={`convo-mute-${c.id}`} aria-label={c.muted ? tr("إلغاء الكتم") : tr("كتم الإشعارات")} title={c.muted ? tr("مكتومة") : tr("كتم الإشعارات")} className={`w-7 h-7 rounded-full flex items-center justify-center ${c.muted ? "bg-amber-500/15 text-amber-600" : "text-[var(--text-muted)] hover:bg-[var(--surface-elevated)]"}`}><BellOff className="w-3.5 h-3.5" /></button>
                                <button onClick={() => toggleConvoState(c, { archived: !c.archived })} data-testid={`convo-archive-${c.id}`} aria-label={c.archived ? tr("إلغاء الأرشفة") : tr("أرشفة المحادثة")} className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface-elevated)]"><Archive className="w-3.5 h-3.5" /></button>
                            </div>
                            </div>
                        ))
                    )}
                </div>

                {/* Active chat — full-height shell so input bar stays fixed */}
                <div className={`md:col-span-2 ${activeConvoId ? "" : "hidden md:flex"} md:flex md:flex-col md:bg-[var(--surface)] md:rounded-2xl md:border md:border-[var(--border)] md:overflow-hidden`}>
                    {!activeOther ? (
                        <div className="flex-1 flex items-center justify-center text-center p-8">
                            <div>
                                <MessageCircle className="w-12 h-12 text-[var(--text-muted)] mx-auto mb-3" />
                                <p className="text-[var(--text-muted)] font-arabic-body">{tr("اختر محادثة لبدء المراسلة")}</p>
                            </div>
                        </div>
                    ) : (
                        <div className="hp-chat-shell">
                            {/* Header */}
                            <div className="flex items-center gap-3 p-3 border-b border-[var(--border)] bg-[var(--surface)]" data-testid="chat-header">
                                <button onClick={() => { setActiveConvoId(null); setActiveOther(null); }} className="text-[var(--text-muted)] hover:text-[var(--primary)] md:hidden" aria-label={tr("رجوع")}><ChevronRight className="w-5 h-5 rtl:rotate-180" /></button>
                                <div className="w-10 h-10 rounded-full bg-gradient-to-br from-[var(--primary)] to-[var(--primary-hover)] text-[var(--primary-fg)] flex items-center justify-center font-bold font-arabic text-sm shadow">{activeOther.name?.[0]}</div>
                                <div className="flex-1 min-w-0">
                                    <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{activeOther.name}</div>
                                    <div className="text-[11px] text-[var(--text-muted)] font-arabic-body" data-testid="presence-status">
                                        {peerTyping ? <span className="text-emerald-500">{peerActivity === "recording" ? tr("يسجل رسالة صوتية...") : tr("يكتب الآن...")}</span>
                                          : peerPresence?.online ? <span className="text-emerald-500"><span className="inline-block w-2 h-2 rounded-full bg-emerald-500 align-middle me-1" />{tr("متصل الآن")}</span>
                                          : peerPresence?.last_seen ? `${tr("آخر ظهور")} ${formatLastSeen(peerPresence.last_seen, lang)}`
                                          : ""}
                                    </div>
                                </div>
                                <button onClick={() => setThreadSearch(threadSearch ? null : { q: "", results: null })} className="w-9 h-9 rounded-full bg-[var(--surface-elevated)] text-[var(--text-muted)] flex items-center justify-center shrink-0" aria-label={tr("بحث في المحادثة")} data-testid="chat-thread-search-btn"><Search className="w-4 h-4" /></button>
                                <button onClick={() => { setStartVideo(false); setStartCall(true); }} className="w-9 h-9 rounded-full bg-[var(--primary)]/10 text-[var(--primary)] hover:bg-[var(--primary)]/20 flex items-center justify-center shrink-0" aria-label={tr("مكالمة صوتية")} data-testid="voice-call-btn">
                                    <Phone className="w-4 h-4" />
                                </button>
                                <button onClick={() => { setStartVideo(true); setStartCall(true); }} className="w-9 h-9 rounded-full bg-[var(--primary)]/10 text-[var(--primary)] hover:bg-[var(--primary)]/20 flex items-center justify-center shrink-0" aria-label={tr("مكالمة فيديو")} data-testid="video-call-btn">
                                    <Video className="w-4 h-4" />
                                </button>
                                <button onClick={async () => { if (!await confirmDialog(tr("سيتم حذف هذه المحادثة لديك فقط. متابعة؟"))) return; try { await api.delete(`/chat/conversations/${activeConvoId}`); setConvos(prev => prev.filter(c => c.id !== activeConvoId)); setMessages([]); setActiveConvoId(null); setActiveOther(null); } catch (_) { toast.error(tr("تعذر حذف المحادثة")); } }} className="w-9 h-9 rounded-full bg-red-500/10 text-red-600 hover:bg-red-500/20 flex items-center justify-center shrink-0" aria-label={tr("حذف المحادثة لدي")} data-testid="delete-conversation-for-me-btn"><Trash2 className="w-4 h-4" /></button>
                            </div>

                            {/* Listing context card — shown when chat was opened from a listing */}
                            {listingCtx && (
                                <Link to={`/listing/${listingCtx.slug || listingCtx.id}`} className="hp-chat-listing-card" data-testid="chat-listing-context" onClick={(e) => e.stopPropagation()}>
                                    {listingCtx.images?.[0] && (
                                        <img src={listingCtx.images[0]} alt={listingCtx.title || ""} loading="lazy" decoding="async" width={56} height={56} />
                                    )}
                                    <div className="hp-chat-listing-card-body">
                                        <div className="hp-chat-listing-card-label">{tr("بخصوص الإعلان")}</div>
                                        <div className="hp-chat-listing-card-title">{listingCtx.title}</div>
                                        {listingCtx.price != null && (
                                            <div className="hp-chat-listing-card-price">
                                                {Number(listingCtx.price).toLocaleString()} {listingCtx.currency_code || listingCtx.currency || ""}
                                            </div>
                                        )}
                                    </div>
                                    <ChevronRight className="w-4 h-4 hp-chat-listing-card-arrow" />
                                </Link>
                            )}
                            {listingCtx && user && listingCtx.user_id !== user.id && (
                                <div className="px-3 pt-2">
                                    <button type="button" data-testid="chat-propose-viewing-btn" onClick={() => setShowViewing(true)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--primary)]/10 text-[var(--primary)] text-xs font-arabic font-bold hover:bg-[var(--primary)]/20">
                                        <CalendarClock className="w-3.5 h-3.5" /> {tr("اقترح موعد معاينة")}
                                    </button>
                                </div>
                            )}
                            {showViewing && listingCtx && (
                                <ViewingProposeDialog listing={listingCtx}
                                    countryCode={listingCtx.country_code}
                                    conversationId={activeConvoId}
                                    onClose={() => setShowViewing(false)}
                                    onDone={() => toast.success(tr("تم إرسال اقتراح المعاينة"))} />
                            )}

                            {threadSearch && (
                                <div className="px-3 pt-3" data-testid="chat-thread-search">
                                    <input aria-label={tr("ابحث في هذه المحادثة...")} value={threadSearch.q} onChange={(e) => runThreadSearch(e.target.value)} placeholder={tr("ابحث في هذه المحادثة...")} className="w-full bg-[var(--surface-elevated)] rounded-full px-4 py-2 text-sm outline-none" data-testid="chat-thread-search-input" />
                                    {threadSearch.results && (
                                        <div className="max-h-48 overflow-y-auto mt-2 space-y-1">
                                            {threadSearch.results.length === 0
                                                ? <div className="text-xs text-[var(--text-muted)] px-2 py-1">{tr("لا نتائج مطابقة")}</div>
                                                : threadSearch.results.map((r) => (
                                                    <button key={r.id} data-testid={`search-hit-${r.id}`} onClick={() => { document.querySelector(`[data-testid="msg-${r.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" }); setThreadSearch(null); }} className="w-full text-start text-sm px-3 py-2 rounded-xl hover:bg-[var(--surface-elevated)] truncate">{r.text}</button>
                                                ))}
                                        </div>
                                    )}
                                </div>
                            )}
                            {pinnedMsgs.length > 0 && (
                                <div className="mx-3 mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-3 space-y-1" data-testid="chat-pinned-messages">
                                    <p className="flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--primary)]"><Pin className="w-3.5 h-3.5" /> {tr("رسائل مثبتة")} ({pinnedMsgs.length})</p>
                                    {pinnedMsgs.map((pm) => (
                                        <button key={pm.id} type="button" data-testid={`pinned-jump-${pm.id}`}
                                            onClick={() => document.querySelector(`[data-testid="msg-${pm.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" })}
                                            className="block w-full text-start text-sm truncate hover:underline">
                                            {pm.text || (pm.image ? tr("صورة") : pm.voice ? tr("رسالة صوتية") : tr("رسالة"))}
                                        </button>
                                    ))}
                                </div>
                            )}
                            <div className="px-3 pt-3"><BlockStatusBanner userId={activeOther.id} onStatus={setPeerBlocked} /></div>
                            <ChatSafetyBanner messages={messages} currentUserId={user.id} />
                            <ChatBlockedNotice blocked={chatBlocked?.verdict} draftText={chatBlocked?.draft} receiverId={activeOther?.id} onDismiss={() => setChatBlocked(null)} />
                            {guardian && (
                                <div className="mx-3 mt-3 rounded-2xl border border-red-300 bg-red-50 p-3 space-y-2" data-testid="chat-guardian-hold" role="alert">
                                    <p className="font-arabic font-bold text-sm text-red-700">{tr("حارس المحادثة")}</p>
                                    {guardian.patterns.map((pat) => (
                                        <p key={pat.code} className="text-sm text-red-700">{tr(pat.warning_ar)}</p>
                                    ))}
                                    <div className="flex gap-2">
                                        <button type="button" className="px-3 py-1.5 rounded-full text-xs font-arabic font-bold border border-red-300 min-h-11"
                                            onClick={async () => {
                                                try { await api.post("/chat/guardian/check", { text: guardian.text, action: "report" }); } catch (_) {}
                                                setGuardian(null); setInput("");
                                            }}>{tr("إبلاغ")}</button>
                                        <button type="button" disabled={guardianLeft > 0} className="px-3 py-1.5 rounded-full text-xs font-arabic font-bold border border-red-300 min-h-11 disabled:opacity-50"
                                            onClick={async () => {
                                                const held = guardian.text;
                                                try { await api.post("/chat/guardian/check", { text: held, action: "i_understand_continue" }); } catch (_) {}
                                                setGuardian(null);
                                                send({ text: held, guardianAck: true });
                                            }}>{tr("أفهم، أكمل")}{guardianLeft > 0 ? ` (${guardianLeft})` : ""}</button>
                                    </div>
                                </div>
                            )}
                            <div className="px-3 mt-3"><SafetyNotice compact testId="chat-safety-notice" /></div>
                            {/* Messages */}
                            <div ref={scrollRef} onScroll={handleScroll} className="hp-chat-messages flex flex-col p-2 sm:p-3 relative" data-testid="chat-messages">
                                {rendered.map((row) => row.kind === "date" ? (
                                    <div key={row.id} className="hp-chat-date">{row.label}</div>
                                ) : (
                                    <Bubble
                                        key={row.id} m={row.m} mine={row.m.sender_id === user.id} myId={user.id} firstOfRun={row.firstOfRun}
                                        onForward={setForwardSrc} onPin={togglePin} isPinned={pinnedMsgs.some((x) => x.id === row.m.id)} onEdit={(msg) => { setEditing(msg); setReplyTo(null); setInput(msg.text || ""); setTimeout(() => inputRef.current?.focus(), 30); }} onStar={toggleStar}
                                        onReply={setReplyTo} onImageClick={setImgPreview}
                                        onTranslate={translateMsg} translation={translations[row.m.id]} isTranslating={translating === row.m.id}
                                        onDelete={async (msg) => {
                                            try {
                                                await api.delete(`/chat/messages/${msg.id}`);
                                                setMessages(prev => prev.map(x => x.id === msg.id ? { ...x, deleted: true, deleted_at: new Date().toISOString(), text: null, image: null, voice: null, location: null, reply_to: null, reactions: {} } : x));
                                            } catch (_) {}
                                        }}
                                        onDeleteForMe={async (msg) => {
                                            try { await api.post(`/chat/messages/${msg.id}/delete-for-me`); setMessages(prev => prev.filter(x => x.id !== msg.id)); }
                                            catch (_) {}
                                        }}
                                        onRetry={retryFailedMessage} onStopLiveShare={stopLiveShare}
                                        onReact={async (msg, emoji) => {
                                            try {
                                                const { data } = await api.post(`/chat/messages/${msg.id}/react`, { emoji });
                                                setMessages(prev => prev.map(x => x.id === msg.id ? { ...x, reactions: data.reactions } : x));
                                            } catch (_) {}
                                        }}
                                    />
                                ))}
                                {peerTyping && (
                                    <div className="hp-bubble theirs first-of-run">
                                        <div className="hp-typing"><span></span><span></span><span></span></div>
                                    </div>
                                )}
                                {showScrollDown && (
                                    <button data-testid="chat-scroll-down" onClick={() => scrollToBottom(true)} className="hp-scroll-down" aria-label={tr("النزول")}>
                                        <ChevronDown className="w-5 h-5" />
                                    </button>
                                )}
                            </div>

                            {editing && (
                                <div className="hp-reply-banner" data-testid="edit-banner">
                                    <Pencil className="w-4 h-4 text-[var(--primary)] shrink-0" />
                                    <div className="flex-1 min-w-0">
                                        <div className="font-bold text-[var(--text)] truncate">{tr("تعديل الرسالة")}</div>
                                        <div className="text-[var(--text-muted)] truncate">{editing.text}</div>
                                    </div>
                                    <button onClick={() => { setEditing(null); setInput(""); }} className="w-6 h-6 rounded-full hover:bg-[var(--surface)] flex items-center justify-center" aria-label={tr("إلغاء")}><X className="w-3.5 h-3.5" /></button>
                                </div>
                            )}
                            {/* Reply preview */}
                            {replyTo && (
                                <div className="hp-reply-banner" data-testid="reply-banner">
                                    <Reply className="w-4 h-4 text-[var(--primary)] shrink-0" />
                                    <div className="flex-1 min-w-0">
                                        <div className="font-bold text-[var(--text)] truncate">{replyTo.sender_id === user.id ? tr("أنت") : activeOther.name}</div>
                                        <div className="text-[var(--text-muted)] truncate">{replyTo.text || (replyTo.image ? tr("صورة") : tr("رسالة صوتية"))}</div>
                                    </div>
                                    <button onClick={() => setReplyTo(null)} className="w-6 h-6 rounded-full hover:bg-[var(--surface)] flex items-center justify-center" aria-label="إلغاء"><X className="w-3.5 h-3.5" /></button>
                                </div>
                            )}

                            {/* Input bar — flex-0 inside shell so it ALWAYS sits at the bottom */}
                            <div className="hp-chat-input-bar">
                                <label data-testid="chat-image-btn" className="cursor-pointer w-9 h-9 rounded-full bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/15 text-[var(--text-muted)] flex items-center justify-center shrink-0">
                                    <ImageIcon className="w-4 h-4" />
                                    <input type="file" accept="image/*" className="hidden" onChange={(e) => e.target.files[0] && uploadAndSend(e.target.files[0], "image")} />
                                </label>
                                <button data-testid="chat-location-btn" onClick={sendLocation} disabled={peerBlocked} aria-label={tr("عرض الموقع")} className="w-9 h-9 rounded-full bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/15 text-[var(--text-muted)] flex items-center justify-center shrink-0 disabled:opacity-40"><MapPin className="w-4 h-4" /></button>
                                <button data-testid="chat-live-location-btn" onClick={sendLiveLocation} disabled={peerBlocked} aria-label={tr("شارك موقعي الحي")} title={tr("شارك موقعي الحي")} className="w-9 h-9 rounded-full bg-red-500/10 hover:bg-red-500/20 text-red-500 flex items-center justify-center shrink-0 disabled:opacity-40"><Radio className="w-4 h-4" /></button>
                                {recording ? (
                                    <button data-testid="chat-stop-rec" onClick={stopRecord} aria-label={tr("إيقاف")} className="w-9 h-9 rounded-full bg-red-500 text-white flex items-center justify-center animate-pulse shrink-0"><Square className="w-3 h-3 fill-current" /></button>
                                ) : (
                                    <button data-testid="chat-mic" onClick={startRecord} aria-label={tr("رسالة صوتية")} className="w-9 h-9 rounded-full bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/15 text-[var(--text-muted)] flex items-center justify-center shrink-0"><Mic className="w-4 h-4" /></button>
                                )}
                                <textarea
                                    aria-label={tr("اكتب رسالتك")} ref={inputRef} data-testid="chat-input"
                                    value={input}
                                    onChange={onInputChange}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter" && !e.shiftKey) {
                                            e.preventDefault(); send();
                                            notifyTyping(false);
                                        }
                                    }}
                                    rows={1} disabled={peerBlocked} placeholder={peerBlocked ? tr("هذا المستخدم محظور") : tr("اكتب رسالتك...")}
                                />
                                <button data-testid="chat-send" disabled={peerBlocked} onClick={() => { send(); notifyTyping(false); }} className="w-10 h-10 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center hover:bg-[var(--primary-hover)] shrink-0 active:scale-95 transition-transform">
                                    <Send className="w-4 h-4" />
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>
            {forwardSrc && (
                <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50" role="dialog" aria-modal="true" aria-label={tr("إعادة توجيه إلى")} data-testid="forward-picker" onClick={() => setForwardSrc(null)}>
                    <div className="w-full max-w-md max-h-[70vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-[var(--surface)] p-4" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-between mb-2">
                            <h2 className="font-bold text-[var(--text)]">{tr("إعادة توجيه إلى")}</h2>
                            <button onClick={() => setForwardSrc(null)} aria-label={tr("إغلاق")} className="w-9 h-9 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface-elevated)]"><X className="w-5 h-5" /></button>
                        </div>
                        {convos.length === 0 ? (
                            <p className="p-6 text-center text-sm text-[var(--text-muted)]">{tr("لا توجد محادثات")}</p>
                        ) : convos.map((c) => (
                            <button key={c.id} type="button" data-testid={`fwd-to-${c.other?.id}`} disabled={!c.other?.id}
                                onClick={() => forwardTo(c.other)}
                                className="w-full p-3 flex flex-col items-start gap-0.5 text-start rounded-xl hover:bg-[var(--surface-elevated)] disabled:opacity-60">
                                <span className="font-bold text-sm text-[var(--text)] truncate">{c.other?.name || tr("محادثة")}</span>
                                <span className="text-xs text-[var(--text-muted)] truncate">{c.last_message || ""}</span>
                            </button>
                        ))}
                    </div>
                </div>
            )}
            {imgPreview && <ImageViewer images={[imgPreview]} initialIndex={0} onClose={() => setImgPreview(null)} />}
            {activeConvoId && activeOther && <VoiceCallModal
                socket={{ send: wsSend, subscribe }}
                convoId={activeConvoId}
                other={activeOther}
                user={user}
                start={startCall}
                video={startVideo}
                onStarted={() => { setStartCall(false); setStartVideo(false); }}
            />}
        </div>
    );
}
