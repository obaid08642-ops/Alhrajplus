import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useParams, Link, useNavigate, useLocation } from "react-router-dom";
import api from "@/lib/api";
import { telLink, whatsappLink, normalizePhone } from "@/lib/phone";
import { Heart, Phone, MessageCircle, MapPin, Eye, Calendar, Share2, Flag, ChevronLeft, BadgeCheck, Rocket, ChevronRight, Sparkles, TrendingUp, ShieldAlert, Maximize2, Edit3, RefreshCw, CheckCircle2, Trash2, Tag, Box, Gavel, Reply, Send, Compass, Play, Pause, CalendarClock } from "lucide-react";
import { MapContainer, TileLayer, Marker, Popup } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import L from "@/lib/leafletIcons";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n, tr } from "@/contexts/I18nContext";
import ListingTypeBadge from "@/components/ListingTypeBadge";
import ListingCard from "@/components/listings/ListingCard";
import TrustBadge, { TrustEarnedChips } from "@/components/listings/TrustBadge";
import SellerTypeBadge from "@/components/listings/SellerTypeBadge";
import AuctionPanel from "@/components/listings/AuctionPanel";
import PriceAlertButton from "@/components/listings/PriceAlertButton";
import { HideListingButton, MuteButton } from "@/components/listings/HideMuteButtons";
import PublicReplies from "@/components/listings/PublicReplies";
import ConditionBlock from "@/components/listings/ConditionBlock";
import DecisionNumbers from "@/components/listings/DecisionNumbers";
import ValuationPanel from "@/components/listings/ValuationPanel";
import { SellerResponseTimeLine } from "@/components/listings/SellerResponseTime";
import { ConfirmedAvailableBadge } from "@/components/seller/SellerOpsBits";
import {
    DisclosureBlock, IdentifiersBlock, PricePercentileBadge,
    ViewingProposeDialog,
} from "@/components/listings/TrustBits";
import {
    AdjacentDetailBlocks, BundleAction, DealConfirmAction,
    RentalAction, ReserveAction,
} from "@/components/listings/AdjacentBits";
import { modeOf, isReserved } from "@/lib/adjacent";
import {
    OfferToInterestedAction, PossessionAction, TrustDetailBlocks,
} from "@/components/listings/TrustSweepBits";
import AdSlot from "@/components/listings/AdSlot";
import { PriceDropLabel, PriceDropPanel } from "@/components/NovelBits";
import ImageViewer from "@/components/ImageViewer";
import Model3DViewer from "@/components/Model3DViewer";
import { ListingSEO } from "@/components/SEO";
import {
    buildSpecRows, buildQuickFacts, formatQuickFactValue,
    resolveDetailCategoryKey, DETAIL_QUICK_FACT_LIMIT,
} from "@/lib/listingDetailFacts";

// Grouped spec sections sit below the description: lazy-load the
// renderer so the gallery/title/price/quick-facts path stays lean.
const ListingSpecs = lazy(() => import("@/components/ListingSpecs"));
const FeatureBoostDialog = lazy(() => import("@/components/FeatureBoostDialog"));
import CarFileTrustBlock from "@/components/CarFileTrustBlock";
import PriceDisplay, { resolvePriceDisplay, priceActionsAllowed } from "@/components/listings/PriceDisplay";
import { JobDetailSections, ApplyModal, isJobListing, isSeekerListing } from "@/components/jobs/JobSections";
import { PremiumCategoryIcon } from "@/lib/categoryIcons";
import { optimizeImage, buildSrcSet } from "@/lib/imageOptimizer";
import { trackEvent, getAnalyticsIds } from "@/lib/analytics";
import { toast } from "sonner";
import SafetyNotice from "@/components/SafetyNotice";
import { confirmDialog, promptDialog } from "@/lib/appDialog";
import { guestGate, stashPendingAction } from "@/lib/guestGate";


function buildLocationIcon() {
    return L.divIcon({
        className: "listing-location-pin-wrap",
        iconSize: [28, 28],
        iconAnchor: [14, 26],
        popupAnchor: [0, -24],
        html: `<div style="width:26px;height:26px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:var(--primary,#0a7);border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.35)"></div>`,
    });
}

export default function ListingDetail() {
    const { id } = useParams();
    const nav = useNavigate();
    const location = useLocation();
    const { user } = useAuth();
    const { t, pickName, pickLabel, tr, lang } = useI18n();
    const [listing, setListing] = useState(null);
    const [similar, setSimilar] = useState([]);
    const [neighbors, setNeighbors] = useState(null);
    const [activeImg, setActiveImg] = useState(0);
    const [showViewer, setShowViewer] = useState(false);
    const [show3D, setShow3D] = useState(false);
    const [showPhone, setShowPhone] = useState(false);
    // Seller number obtained ONLY from the authenticated, audited
    // reveal-contact endpoint -- never from the detail payload.
    const [revealedPhone, setRevealedPhone] = useState("");
    const [revealBusy, setRevealBusy] = useState(false);
    const revealPhoneRef = useRef(null);
    const [categories, setCategories] = useState([]);
    const [following, setFollowing] = useState(false);
    const [watching, setWatching] = useState(false);
    const [showOffer, setShowOffer] = useState(false);
    const [showApply, setShowApply] = useState(false);
    const [offerAmount, setOfferAmount] = useState("");
    const [offerMessage, setOfferMessage] = useState("");
    const [offerSaving, setOfferSaving] = useState(false);
    const [sellerTrust, setSellerTrust] = useState(null);
    const [sellerResponseTime, setSellerResponseTime] = useState(null);
    const [fav, setFav] = useState(false);
    const [descExpanded, setDescExpanded] = useState(false);
    const [comments, setComments] = useState([]);
    const [commentText, setCommentText] = useState("");
    const [commentClientId, setCommentClientId] = useState("");
    const [commentBusy, setCommentBusy] = useState(false);
    const [replyTo, setReplyTo] = useState(null);
    const [commentError, setCommentError] = useState("");
    const [loadError, setLoadError] = useState("");
    const [showReport, setShowReport] = useState(false);
    const [reportReason, setReportReason] = useState("fraud");
    const [reportBusy, setReportBusy] = useState(false);
    const [reportMessage, setReportMessage] = useState("");
    const [boostProducts, setBoostProducts] = useState([]);
    const [boostOpen, setBoostOpen] = useState(false);
    const [showViewing, setShowViewing] = useState(false);
    const listingId = listing?.id;
    const listingOwnerId = listing?.user_id;
    const currentUserId = user?.id;

    useEffect(() => {
        let cancelled = false;
        const load = async () => {
            setLoadError("");
            setListing(null);
            setRevealedPhone("");
            setShowPhone(false);
            try {
                // The listing itself is required. Optional metadata must never
                // be able to redirect a valid detail page to the home screen.
                const { data: rawListing } = await api.get(`/listings/${id}`, { params: { lang } });
                const normalizedListing = rawListing && typeof rawListing === "object" ? {
                    ...rawListing,
                    images: Array.isArray(rawListing.images) ? rawListing.images : [],
                    videos: Array.isArray(rawListing.videos) ? rawListing.videos : [],
                    custom_fields: rawListing.custom_fields && typeof rawListing.custom_fields === "object" ? rawListing.custom_fields : {},
                } : null;
                if (!normalizedListing) throw new Error("invalid_listing_response");
                if (cancelled) return;
                setListing(normalizedListing);
                trackEvent("listing_view", { listing_id: normalizedListing.id, category: normalizedListing.category, country_code: normalizedListing.country_code });

                const [similarResult, categoriesResult] = await Promise.allSettled([
                    api.get(`/listings/${normalizedListing.id}/similar`),
                    api.get("/meta/categories", { params: { lang, country_code: normalizedListing.country_code } }),
                ]);
                if (cancelled) return;
                if (similarResult.status === "fulfilled") {
                    const data = similarResult.value?.data;
                    setSimilar(Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []));
                } else {
                    setSimilar([]);
                }
                if (categoriesResult.status === "fulfilled") {
                    const data = categoriesResult.value?.data;
                    setCategories(Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []));
                } else {
                    setCategories([]);
                }

                // Mobile parity: record the view (recent-view event) and
                // load prev/next neighbors for swipe-equivalent buttons.
                try {
                    const viewKey = `hp_viewed_${normalizedListing.id}`;
                    if (!sessionStorage.getItem(viewKey)) {
                        sessionStorage.setItem(viewKey, "1");
                        api.post(`/listings/${normalizedListing.id}/view`).catch(() => {});
                    }
                } catch (_) { api.post(`/listings/${normalizedListing.id}/view`).catch(() => {}); }
                api.get(`/listings/${normalizedListing.id}/neighbors`, { params: { country_code: normalizedListing.country_code } })
                    .then(({ data }) => { if (!cancelled) setNeighbors(data); })
                    .catch(() => { if (!cancelled) setNeighbors(null); });
                api.get(`/listings/${normalizedListing.id}/comments`).then(({ data }) => {
                    if (!cancelled) setComments(Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []));
                }).catch(() => { if (!cancelled) setComments([]); });
                api.get(`/sellers/${normalizedListing.user_id}/trust`).then(({ data }) => {
                    if (!cancelled) setSellerTrust(data);
                }).catch(() => {});
                api.get(`/sellers/${normalizedListing.user_id}/response-time`).then(({ data }) => {
                    if (!cancelled) setSellerResponseTime(data);
                }).catch(() => {});
                if (user) api.get(`/favorites/${normalizedListing.id}/check`).then(({ data }) => {
                    if (!cancelled) setFav(!!data?.favorited);
                }).catch(() => { if (!cancelled) setFav(false); });
                if (user && normalizedListing.user_id !== user.id) {
                    api.get(`/sellers/${normalizedListing.user_id}/follow-status`).then(({ data }) => {
                        if (!cancelled) setFollowing(!!data.following);
                    }).catch(() => {});
                    api.get(`/watches`).then(({ data }) => {
                        if (cancelled) return;
                        const watches = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
                        setWatching(watches.some((w) => w.listing_id === normalizedListing.id));
                    }).catch(() => { if (!cancelled) setWatching(false); });
                }
                            } catch (error) {
                    if (!cancelled) {
                        if (error?.response?.status === 404 && location.state?.fromNotification) {
                            nav("/notifications?missing=listing", { replace: true, state: { missingDestination: true } });
                            return;
                        }
                        setListing(null);
                        setLoadError(error?.response?.status === 404 ? tr("الإعلان غير موجود") : tr("تعذر تحميل الإعلان"));
                    }
                }

        };
        load();
        return () => { cancelled = true; };
    }, [id, user, lang, tr, location.state, nav]);

    useEffect(() => {
        if (!currentUserId || !listingId || currentUserId !== listingOwnerId) return;
        let active = true;
        api.get("/economy/config").then(({ data }) => {
            if (!active) return;
            const products = Array.isArray(data?.boost_products) ? data.boost_products : [];
            setBoostProducts(products);
        }).catch(() => { if (active) setBoostProducts([]); });
        return () => { active = false; };
    }, [currentUserId, listingId, listingOwnerId]);

    // Share landing: qualify the share-open so the sharer earns the
    // configured Coins reward (POST /shares/{id}/open is idempotent
    // per visitor; sessionStorage dedupe avoids repeat calls on
    // re-render/back-navigation within the tab).
    useEffect(() => {
        const shareId = new URLSearchParams(location.search).get("share");
        if (!shareId) return;
        const key = `hp_share_open_${shareId}`;
        try {
            if (sessionStorage.getItem(key)) return;
            sessionStorage.setItem(key, "1");
        } catch (_) {}
        api.post(`/shares/${shareId}/open`, { ...getAnalyticsIds(), platform: "web" }).catch(() => {});
    }, [location.search]);

    useEffect(() => {
        const commentId = new URLSearchParams(location.search).get("comment");
        if (!commentId || !comments.length) return;
        const timer = window.setTimeout(() => document.getElementById(`comment-${commentId}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 80);
        return () => window.clearTimeout(timer);
    }, [comments, location.search]);

    // Guest return-to-action: stash the gated action (OAuth path) and
    // carry its resume target in ?returnTo= (password path), so after
    // sign-in the original action resumes instead of just the page.
    const goLoginForAction = (action) => {
        const ctx = { listingId: id, sellerId: listing?.user_id };
        stashPendingAction(window.localStorage, action, ctx);
        const target = guestGate(action, null, ctx).returnTo || `/listing/${id}`;
        return nav(`/login?returnTo=${encodeURIComponent(target)}`);
    };
    useEffect(() => {
        if (!user || !listing) return;
        const resume = new URLSearchParams(location.search).get("resume");
        if (!resume) return;
        window.history.replaceState({}, "", `/listing/${id}`);
        if (resume === "reveal_number") revealPhoneRef.current?.();
        else if (resume === "contact" && listing.user_id && listing.user_id !== user.id) {
            nav(`/chat?to=${listing.user_id}&listing=${listing.id}`);
        } else if (resume === "comment") {
            setTimeout(() => document.querySelector('[data-testid="listing-comment-input"]')
                ?.scrollIntoView({ behavior: "smooth", block: "center" }), 120);
            setTimeout(() => document.querySelector('[data-testid="listing-comment-input"]')?.focus(), 450);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user, listing?.id]);

    const toggleFollow = async () => {
        if (!user) return nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`);
        try {
            const { data } = await api.post(`/sellers/${listing.user_id}/follow`);
            setFollowing(!!data.following);
        } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
    };
    const toggleWatch = async () => {
        if (!user) return nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`);
        try {
            if (watching) {
                await api.delete(`/watches/${listing.id}`);
                setWatching(false);
            } else {
                await api.post(`/watches`, { listing_id: listing.id, target_price: listing.price });
                setWatching(true);
                toast.success(tr("✅ تم تفعيل تنبيه الأسعار. ستتلقى إشعاراً عند تخفيض السعر."));
            }
        } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
    };

    if (!listing) return (
        <div className="max-w-xl mx-auto p-10 text-center font-arabic">
            <p className="text-[var(--text)] mb-4">{loadError || t("loading")}</p>
            {loadError && <Link to="/" className="inline-flex rounded-full bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2 font-bold">{tr("العودة للرئيسية")}</Link>}
        </div>
    );

    const images = Array.isArray(listing.images) ? listing.images : [];
    const videos = Array.isArray(listing.videos) ? listing.videos : [];
    const safeCategories = Array.isArray(categories) ? categories : [];
    const cat = safeCategories.find(
        (c) => c.key === resolveDetailCategoryKey(listing.category));
    const ts = new Date(listing.created_at);

    const startChat = () => {
        if (!user) return goLoginForAction("contact");
        trackEvent("chat_started", { listing_id: listing.id, category: listing.category, country_code: listing.country_code });
        nav(`/chat?to=${listing.user_id}&listing=${listing.id}`);
    };

    const isOwner = user && user.id === listing.user_id;

    const toggleFav = async () => {
        if (!user) return nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`);
        try {
            const { data } = await api.post(`/favorites/${listing.id}`);
            setFav(!!data.favorited);
        } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
    };

    const refreshComments = async () => {
        try {
            const { data } = await api.get(`/listings/${listing.id}/comments`);
            setComments(Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []));
            setCommentError("");
        } catch (e) { setCommentError(e?.response?.data?.detail || tr("تعذر تحميل التعليقات")); }
    };
    const submitComment = async (e) => {
        e.preventDefault();
        if (!user) return goLoginForAction("comment");
        const text = commentText.trim();
        if (!text) return;
        setCommentBusy(true); setCommentError("");
        const requestId = commentClientId || (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`);
        if (!commentClientId) setCommentClientId(requestId);
        try {
            const { data } = await api.post(`/listings/${listing.id}/comments`, { text, parent_id: replyTo?.id || null, client_comment_id: requestId });
            if (data?.id) setComments((items) => [data, ...items.filter((item) => item?.id !== data.id)]);
            setCommentText(""); setCommentClientId(""); setReplyTo(null);
        } catch (e) {
            // A write can succeed before a transient response failure reaches
            // the client. Reconcile with the stable key before showing an error.
            try {
                const { data } = await api.get(`/listings/${listing.id}/comments`);
                const items = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
                const accepted = items.find((item) => item?.client_comment_id === requestId);
                if (accepted) {
                    setComments(items);
                    setCommentText(""); setCommentClientId(""); setReplyTo(null);
                    return;
                }
            } catch (_) {}
            setCommentError(e.response?.data?.detail || tr("تعذر نشر التعليق"));
        }
        finally { setCommentBusy(false); }
    };
    const deleteComment = async (commentId) => {
        try { await api.delete(`/listing-comments/${commentId}`); await refreshComments(); }
        catch (e) { setCommentError(e.response?.data?.detail || tr("تعذر حذف التعليق")); }
    };
    const reportComment = async (commentId) => {
        const reason = await promptDialog(tr("سبب الإبلاغ عن التعليق"));
        if (!reason?.trim()) return;
        try { await api.post(`/listing-comments/${commentId}/report`, { reason: reason.trim() }); }
        catch (e) { setCommentError(e.response?.data?.detail || tr("تعذر إرسال البلاغ")); }
    };

    const submitReport = async (e) => {
        e.preventDefault();
        if (!user) { nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`); return; }
        setReportBusy(true);
        setReportMessage("");
        try {
            await api.post("/reports", { target_type: "listing", target_id: listing.id, reason: reportReason });
            setReportMessage(tr("تم استلام بلاغك"));
            window.setTimeout(() => { setShowReport(false); setReportMessage(""); }, 900);
        } catch (error) {
            setReportMessage(error?.response?.data?.detail || tr("تعذر إرسال البلاغ"));
        } finally { setReportBusy(false); }
    };

    const submitOffer = async (e) => {
        e.preventDefault();
        if (!user) return nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`);
        const amount = Number(offerAmount);
        if (!Number.isFinite(amount) || amount <= 0) return toast.error(tr("أدخل قيمة عرض صحيحة"));
        setOfferSaving(true);
        try {
            const client_offer_id = globalThis.crypto?.randomUUID?.() || `web-offer-${Date.now()}-${Math.random().toString(36).slice(2)}`;
            await api.post(`/listings/${listing.id}/offers`, { amount, message: offerMessage, client_offer_id });
            setShowOffer(false);
            setOfferAmount("");
            setOfferMessage("");
            toast.success(tr("تم إرسال عرضك للبائع بنجاح"));
        } catch (e) {
            toast.error(e.response?.data?.detail || tr("تعذر إرسال العرض"));
        } finally { setOfferSaving(false); }
    };

    const handleRepublish = async () => {
        if (!await confirmDialog(tr("سيتم إعادة نشر الإعلان في أعلى القائمة. متابعة؟"))) return;
        try {
            const { data } = await api.post(`/listings/${listing.id}/republish`);
            toast.success(data.message || tr("تم التجديد"));
            const r = await api.get(`/listings/${listing.id}`);
            setListing(r.data);
        } catch (e) {
            toast.error(e.response?.data?.detail || tr("تعذر التجديد"));
        }
    };

    const handleMarkSold = async () => {
        if (!await confirmDialog(tr("هل تم بيع المنتج فعلاً؟ سيتم إخفاء الإعلان من القائمة العامة."))) return;
        try {
            await api.post(`/listings/${listing.id}/mark-sold`);
            toast.success(tr("✅ تم تحديد الإعلان كمباع. شكراً لاستخدامك الحراج بلس!"));
            nav("/profile");
        } catch (e) {
            toast.error(e.response?.data?.detail || tr("تعذر التحديث"));
        }
    };

    const handleDelete = async () => {
        const sold = await confirmDialog(tr("هل تم بيع المنتج؟ اختر OK = تم البيع، Cancel = حذف فقط"));
        try {
            if (sold) {
                await api.post(`/listings/${listing.id}/mark-sold`);
            }
            await api.delete(`/listings/${listing.id}`);
            toast.success(sold ? tr("✅ شكراً، نتمنى لك بيعاً موفقاً دائماً!") : tr("تم حذف الإعلان"));
            nav("/profile");
        } catch (e) {
            toast.error(e.response?.data?.detail || tr("تعذر الحذف"));
        }
    };


    const handleEdit = () => {
        nav(`/post?edit=${listing.id}`);
    };

    // Feature flow: quote dialog discloses the final price (incl. any
    // scarcity markup) and confirms with expected_cost before charging.
    const handleBoostDone = (data) => {
        setListing((current) => current ? { ...current, is_boosted: !!data?.is_boosted, boost_until: data?.boost_until || current.boost_until, boost_product_id: data?.product_id || current.boost_product_id } : current);
        toast.success(tr("تم ترويج الإعلان بنجاح"));
    };

    const handlePauseToggle = async () => {
        const isPaused = listing.status === "paused";
        const msg = isPaused
            ? tr("سيتم استئناف الإعلان وإظهاره مجدداً للمشترين. متابعة؟")
            : tr("سيتم إيقاف الإعلان مؤقتاً (لن يظهر في القوائم) لكنه لن يُحذف. تستطيع استئنافه أي وقت. متابعة؟");
        if (!await confirmDialog(msg)) return;
        try {
            await api.post(`/listings/${listing.id}/${isPaused ? "resume" : "pause"}`);
            const r = await api.get(`/listings/${listing.id}`);
            setListing(r.data);
            toast.success(isPaused ? tr("✓ تم استئناف الإعلان") : tr("⏸️ تم إيقاف الإعلان مؤقتاً"));
        } catch (e) {
            toast.error(e.response?.data?.detail || tr("تعذر التحديث"));
        }
    };

    const priceInfo = resolvePriceDisplay(listing);
    const canPriceActions = priceActionsAllowed(listing);
    const isAuction = listing.listing_format === "auction" || listing.category === "auctions" || listing.auction_meta || listing.is_auction || listing.custom_fields?.is_auction;
    // Phone secrecy: a non-owner NEVER uses a number from the detail
    // payload (guest/auth payloads carry none; a legacy payload that
    // still does is treated as existence-only). Direct call/WhatsApp
    // actions are built only from the reveal-contact response.
    const payloadPhone = listing.show_phone !== false
        ? (listing.contact_phone || listing.seller?.phone_full || "") : "";
    const hasPhone = !isOwner && (listing.seller?.has_phone === true
        || listing.seller?.phone_reveal_available === true
        || !!payloadPhone);
    const phone = revealedPhone || (isOwner ? payloadPhone : "");
    const waMsg = `${tr("مرحباً، بخصوص إعلان")}: ${listing.title}`;
    const phoneCc = listing.country_code || listing.seller?.country_code || "";
    const revealPhone = async () => {
        if (phone) { setShowPhone(true); return phone; }
        if (!user) { goLoginForAction("reveal_number"); return ""; }
        if (revealBusy) return "";
        setRevealBusy(true);
        try {
            const { data } = await api.post(
                `/listings/${listing.id}/reveal-contact`, null,
                { params: { country_code: listing.country_code } });
            const num = typeof data?.phone === "string" ? data.phone : "";
            if (!num) throw new Error("contact_unavailable");
            setRevealedPhone(num);
            setShowPhone(true);
            return num;
        } catch (e) {
            toast.error(e?.response?.data?.detail || tr("تعذر تنفيذ الإجراء"));
            return "";
        } finally { setRevealBusy(false); }
    };
    revealPhoneRef.current = revealPhone;
    const callSeller = async () => {
        const num = await revealPhone();
        if (num) window.location.href = telLink(num, phoneCc);
    };
    const whatsappSeller = async () => {
        const num = await revealPhone();
        if (num) window.open(whatsappLink(num, waMsg, phoneCc), "_blank", "noopener,noreferrer");
    };
    const publishedAgo = (() => {
        if (!listing.created_at) return "";
        const diff = Math.max(0, (Date.now() - new Date(listing.created_at).getTime()) / 1000);
        const locale = lang === "ar" ? "ar-SA" : lang === "fr" ? "fr-FR" : lang === "tr" ? "tr-TR" : "en-US";
        const choose = diff < 60 ? [Math.floor(diff), "second"] : diff < 3600 ? [Math.floor(diff / 60), "minute"] : diff < 86400 ? [Math.floor(diff / 3600), "hour"] : diff < 2592000 ? [Math.floor(diff / 86400), "day"] : [Math.floor(diff / 2592000), "month"];
        try { return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-choose[0], choose[1]); }
        catch (_) { return ts.toLocaleDateString(lang === "ar" ? "ar" : "en"); }
    })();
    const expiresRaw = listing.expires_at || listing.expiry_date || listing.valid_until || null;
    const expiresDate = expiresRaw && !Number.isNaN(new Date(expiresRaw).getTime()) ? new Date(expiresRaw) : null;
    const statusBanner = listing.status === "sold" ? tr("هذا الإعلان مباع")
        : listing.status === "paused" ? tr("هذا الإعلان موقوف مؤقتاً")
        : listing.status === "ended" ? tr("انتهى المزاد")
        : (listing.status === "expired" || (expiresDate && expiresDate.getTime() <= Date.now()))
            ? tr("هذا الإعلان منتهٍ") : null;

    // Quick facts: richer per-type strip (curated keys + primary fill,
    // cap 8) from the shared detail-template builder; labels/options
    // resolve through the same spec rows as the grouped sections below.
    // Missing values are hidden, never placeholder-filled.
    const specRows = buildSpecRows(cat, listing.subcategory, listing.custom_fields, lang);
    const quickFacts = (() => {
        const rows = specRows;
        // City is one of the capped facts, not a ninth: reserve its
        // slot (and never duplicate a stored city row/key).
        const hasCityRow = rows.some((r) => r.key === "city");
        const facts = buildQuickFacts(listing.category, rows,
            listing.city && !hasCityRow
                ? DETAIL_QUICK_FACT_LIMIT - 1 : DETAIL_QUICK_FACT_LIMIT);
        if (listing.city && !facts.some((f) => f.key === "city")) {
            facts.push({ key: "city", label: tr("المدينة"), value: listing.district ? `${listing.city} - ${listing.district}` : listing.city });
        }
        return facts;
    })();

    // One seller/company block for every viewport (4D-2): mobile-web gets
    // the same show-number + report actions as desktop; only testids and
    // heading size vary by variant.
    const renderSellerBlock = (variant) => (
        <div data-testid="seller-info-block" className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
            <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-4">{isSeekerListing(listing) ? tr("معلومات الباحث عن عمل") : isJobListing(listing) ? tr("معلومات جهة التوظيف") : priceInfo.isService ? tr("معلومات المعلن") : t("seller_info")}</h2>
            <div className="flex items-center gap-3 mb-4 pb-4 border-b border-[var(--border)]">
                {listing.seller?.avatar_url ? (
                    <img src={listing.seller.avatar_url} alt={listing.seller?.name || ""} width={48} height={48} decoding="async" className="w-12 h-12 rounded-full object-cover" loading="lazy" />
                ) : (
                    <div className="w-12 h-12 rounded-full bg-[var(--primary)] flex items-center justify-center text-[var(--primary-fg)] font-bold text-lg font-arabic">
                        {listing.seller?.name?.[0] || "U"}
                    </div>
                )}
                <div className="flex-1 min-w-0">
                    <div className="font-arabic font-bold text-sm text-[var(--text)] flex items-center gap-1 flex-wrap">
                        <Link to={`/seller/${listing.user_id}`} className="hover:text-[var(--primary)] hover:underline">{listing.custom_fields?.company_name || listing.seller?.name}</Link>
                        {listing.seller?.verified && <BadgeCheck className="w-4 h-4 text-[var(--primary)]" aria-label={tr("بائع موثّق")} />}
                        <TrustBadge trust={sellerTrust} />
                        <SellerTypeBadge sellerType={listing.seller_type || listing.seller?.seller_type} />
                    </div>
                    {sellerTrust?.badge && <div className="mt-1.5"><TrustEarnedChips trust={sellerTrust} /></div>}
                    <div className="text-xs text-[var(--text-muted)] font-arabic-body">
                        {t("joined")} {listing.seller?.created_at ? new Date(listing.seller.created_at).toLocaleDateString(lang === "ar" ? "ar" : "en") : ""}
                    </div>
                    <SellerResponseTimeLine data={sellerResponseTime} />
                </div>
                {!isOwner && user && (
                    <button data-testid={`follow-seller-btn-${variant}`} onClick={toggleFollow} className={`shrink-0 text-xs font-arabic font-bold px-4 min-h-11 rounded-full transition-all ${following ? "bg-[var(--surface-elevated)] text-[var(--text)] border border-[var(--border)]" : "bg-[var(--primary)] text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]"}`}>
                        {following ? tr("متابَع") : tr("متابعة")}
                    </button>
                )}
            </div>
            {!isOwner && canPriceActions && <PriceAlertButton listing={listing} variant={variant} watching={watching} onToggleWatch={user ? toggleWatch : null} />}
            {!isOwner && (
                <details data-testid={`seller-overflow-${variant}`} className="mb-2.5">
                    <summary className="text-xs font-arabic font-bold text-[var(--text-muted)] cursor-pointer py-1">{tr("المزيد")}</summary>
                    <HideListingButton listing={listing} variant={variant} />
                    <MuteButton scope="listing" targetId={listing.id} variant={variant} label={tr("كتم إشعارات هذا الإعلان")} unlabel={tr("إلغاء كتم إشعارات هذا الإعلان")} />
                    <MuteButton scope="seller" targetId={listing.user_id} variant={variant} label={tr("كتم إشعارات هذا البائع")} unlabel={tr("إلغاء كتم إشعارات هذا البائع")} />
                </details>
            )}
            <div className="space-y-2.5">
                {(hasPhone || phone) && (
                    <>
                        <button type="button" data-testid={variant === "desktop" ? "call-link" : "call-link-mobile"} onClick={callSeller} disabled={revealBusy} className="w-full bg-[var(--success)] hover:opacity-90 text-white rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic disabled:opacity-60">
                            <Phone className="w-4 h-4" /> {showPhone && phone ? normalizePhone(phone, phoneCc) : tr("اتصال مباشر")}
                        </button>
                        {!showPhone && (
                            <button data-testid={variant === "desktop" ? "show-phone-btn" : "show-phone-btn-mobile"} onClick={() => revealPhone()} disabled={revealBusy} className="w-full bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/10 text-[var(--text)] rounded-xl py-2 px-4 font-bold text-xs flex items-center justify-center gap-2 font-arabic disabled:opacity-60">
                                <Eye className="w-3.5 h-3.5" /> {tr("إظهار رقم الجوال")}
                            </button>
                        )}
                        <button type="button" data-testid={variant === "desktop" ? "whatsapp-link" : "whatsapp-link-mobile"} onClick={whatsappSeller} disabled={revealBusy} className="w-full bg-[#25D366] text-white rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic hover:opacity-90 disabled:opacity-60">
                            <MessageCircle className="w-4 h-4" /> {t("whatsapp")}
                        </button>
                    </>
                )}
                {!isOwner && canPriceActions && modeOf(listing) === "standard" && !isReserved(listing) && (
                    <button data-testid={`make-offer-btn-${variant}`} onClick={() => { if (!user) return nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`); setOfferAmount(listing.price ? String(listing.price) : ""); setShowOffer(true); }} className="w-full bg-[var(--accent)] hover:opacity-90 text-[var(--secondary)] rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic">
                        <Tag className="w-4 h-4" /> {tr("قدم عرض سعر")}
                    </button>
                )}
                <button data-testid={variant === "desktop" ? "chat-with-seller-btn" : "chat-with-seller-btn-mobile"} onClick={startChat} className="w-full bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic">
                    <MessageCircle className="w-4 h-4" /> {isSeekerListing(listing) ? tr("تواصل") : isJobListing(listing) ? tr("تواصل مع جهة التوظيف") : t("chat_inapp")}
                </button>
                {!isOwner && !isJobListing(listing) && (
                    <button data-testid={variant === "desktop" ? "propose-viewing-btn" : "propose-viewing-btn-mobile"} onClick={() => { if (!user) return nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`); setShowViewing(true); }} className="w-full bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/10 text-[var(--text)] rounded-xl py-2.5 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic transition-colors">
                        <CalendarClock className="w-4 h-4 text-[var(--primary)]" /> {tr("اقترح موعد معاينة")}
                    </button>
                )}
                {!isOwner && modeOf(listing) === "standard" && !isAuction && listing.status === "active" && !isReserved(listing) && !isJobListing(listing) && (
                    <ReserveAction listing={listing} user={user} onLogin={() => nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`)} />
                )}
                {!isOwner && modeOf(listing) === "standard" && listing.status === "active" && (
                    <BundleAction listing={listing} user={user} onLogin={() => nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`)} />
                )}
                {!isOwner && modeOf(listing) === "rental" && listing.status === "active" && (
                    <RentalAction listing={listing} user={user} onLogin={() => nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`)} />
                )}
                {modeOf(listing) === "standard" && ["active", "paused", "sold"].includes(listing.status) && (
                    <DealConfirmAction listing={listing} user={user} isOwner={isOwner} onLogin={() => nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`)} />
                )}
                {!isOwner && (
                    <button data-testid={variant === "desktop" ? "report-btn" : "report-btn-mobile"} onClick={() => { if (!user) { nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`); return; } setReportMessage(""); setShowReport(true); }} className="w-full bg-[var(--surface-elevated)] hover:bg-red-50 dark:hover:bg-red-900/20 text-[var(--text-muted)] hover:text-red-600 rounded-xl py-2 px-4 font-bold text-xs flex items-center justify-center gap-2 font-arabic transition-colors">
                        <Flag className="w-3.5 h-3.5" /> {tr("الإبلاغ عن الإعلان")}
                    </button>
                )}
            </div>
            <div className="mt-4 bg-[var(--warning)]/10 border border-[var(--warning)]/30 rounded-2xl p-3">
                <div className="flex items-start gap-2">
                    <ShieldAlert className="w-4 h-4 text-[var(--warning)] shrink-0 mt-0.5" />
                    <div>
                        <div className="font-arabic font-bold text-xs text-[var(--text)] mb-1">{t("disclaimer_short")}</div>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body leading-relaxed">{t("disclaimer_text")}</p>
                        <div className="mt-2"><SafetyNotice compact testId="detail-safety-notice" /></div>
                        <Link to="/verify-seller" className="inline-block mt-2 text-xs font-arabic font-bold text-[var(--primary)] underline underline-offset-2">{t("تحقق من البائع برقم الجوال")}</Link>
                        <Link to="/safety" data-testid="detail-safety-link" className="inline-block mt-2 ms-3 text-xs font-arabic font-bold text-[var(--primary)] underline underline-offset-2">{tr("مركز السلامة")}</Link>
                    </div>
                </div>
            </div>
        </div>
    );

    return (
        <div className="max-w-7xl mx-auto px-3 sm:px-6 py-4 sm:py-6 pb-24">
            <ListingSEO listing={listing} language={lang} />
            <Link to="/" className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)] hover:text-[var(--primary)] mb-4 font-arabic"><ChevronLeft className="w-4 h-4 rotate-180" />{tr(" العودة")}</Link>

            {isOwner && (
                <div data-testid="owner-actions" className="bg-gradient-to-r from-[var(--primary)]/10 to-[var(--accent)]/10 border border-[var(--primary)]/30 rounded-2xl p-3 mb-4 flex flex-wrap gap-2 items-center">
                    <span className="text-xs font-arabic font-bold text-[var(--text)] me-auto flex items-center gap-1">
                        <Sparkles className="w-3.5 h-3.5 text-[var(--primary)]" /> هذا إعلانك — تحكم به
                    </span>
                    <button data-testid="edit-listing-btn" onClick={handleEdit} className="bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1">
                        <Edit3 className="w-3 h-3" /> تعديل
                    </button>
                    <button data-testid="republish-btn" onClick={handleRepublish} className="bg-[var(--success)] hover:opacity-90 text-white rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1">
                        <RefreshCw className="w-3 h-3" /> تجديد النشر
                    </button>
                    {!listing.is_boosted && <button data-testid="boost-listing-detail-btn" onClick={() => setBoostOpen(true)} className="bg-amber-500 hover:bg-amber-400 text-white rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1"><Rocket className="w-3 h-3" />{tr("رَوِّج")}</button>}
                    {boostOpen && <Suspense fallback={null}><FeatureBoostDialog listingId={listing.id} products={boostProducts} onClose={() => setBoostOpen(false)} onDone={handleBoostDone} /></Suspense>}
                    {listing.is_boosted && <span data-testid="listing-boosted-status" className="bg-amber-500/15 text-amber-700 dark:text-amber-300 rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1"><Rocket className="w-3 h-3" />{tr("مُروَّج")}</span>}
                    <button data-testid="pause-resume-btn" onClick={handlePauseToggle} className={`${listing.status === "paused" ? "bg-emerald-500 text-white" : "bg-amber-500/15 text-amber-700 hover:bg-amber-500/25"} rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1`}>
                        {listing.status === "paused" ? <><Play className="w-3 h-3" /> {tr("استئناف")}</> : <><Pause className="w-3 h-3" /> {tr("إيقاف مؤقت")}</>}
                    </button>
                    {!isJobListing(listing) && (
                    <button data-testid="mark-sold-btn" onClick={handleMarkSold} className="bg-[var(--accent)] hover:opacity-90 text-[var(--secondary)] rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" /> تم البيع
                    </button>
                    )}
                    <PossessionAction listing={listing} />
                    <OfferToInterestedAction listing={listing} />
                    <button data-testid="delete-listing-btn" onClick={handleDelete} className="bg-red-500/10 hover:bg-red-500/20 text-red-600 rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1">
                        <Trash2 className="w-3 h-3" /> حذف
                    </button>
                </div>
            )}

            {isOwner && listing.status === "active" && !isJobListing(listing) && (
                <div className="mb-4"><PriceDropPanel listing={listing} /></div>
            )}
            {showViewing && (
                <ViewingProposeDialog listing={listing}
                    countryCode={listing.country_code}
                    onClose={() => setShowViewing(false)}
                    onDone={() => {
                        toast.success(tr("تم إرسال اقتراح المعاينة"));
                        nav("/viewings");
                    }} />
            )}
            {statusBanner && !isOwner && (
                <div data-testid="listing-status-banner" className="mb-4 rounded-2xl border border-amber-300/60 bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-200 px-4 py-3 font-arabic font-bold text-sm text-center">{statusBanner}</div>
            )}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                {/* Left/Main — unified order (4D-2): gallery, title/price,
                    quick facts, description, specs, location, seller,
                    similar, comments last. */}
                <div className="lg:col-span-2 space-y-4">
                    {/* Image gallery */}
                    <div className="bg-[var(--surface)] rounded-3xl overflow-hidden border border-[var(--border)]">
                        <div className="relative aspect-[16/10] bg-[var(--surface-elevated)] cursor-zoom-in" role={images.length ? "button" : undefined} tabIndex={images.length ? 0 : undefined} aria-label={images.length ? tr("عرض كامل") : undefined} onClick={() => images.length && setShowViewer(true)} onKeyDown={(e) => { if (images.length && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setShowViewer(true); } }}>
                            {images.length ? (
                                <img src={optimizeImage(images[activeImg], { w: 1024 })} srcSet={buildSrcSet(images[activeImg], [480, 768, 1024, 1280])} sizes="(max-width: 1024px) 100vw, 1024px" alt={listing.title} loading="eager" fetchPriority="high" decoding="async" width={1024} height={640} className="w-full h-full object-cover" />
                            ) : (
                                <div className="w-full h-full bg-gradient-to-br from-[var(--surface-elevated)] to-[var(--primary)]/10 flex flex-col items-center justify-center gap-3 p-6 text-center">
                                    <span className="text-[var(--primary)]"><PremiumCategoryIcon categoryKey={listing.category} subcategoryKey={listing.subcategory} size={56} /></span>
                                    <span className="font-arabic font-black text-lg sm:text-2xl text-[var(--text)] line-clamp-3 max-w-md">{listing.title}</span>
                                    {listing.custom_fields?.company_name && <span className="text-sm text-[var(--text-muted)] font-arabic-body">{listing.custom_fields.company_name}</span>}
                                </div>
                            )}
                            <div className="absolute top-3 start-3 flex gap-2">
                                {listing.category ? <Link data-testid="listing-category-link" to={`/category/${encodeURIComponent(listing.category)}${listing.country_code ? `?country_code=${encodeURIComponent(listing.country_code)}` : ""}`} className="bg-black/60 text-white text-xs px-2 py-1 rounded-full font-arabic backdrop-blur hover:bg-black/80">{pickName(cat) || listing.category}</Link> : <span className="bg-black/60 text-white text-xs px-2 py-1 rounded-full font-arabic backdrop-blur">{pickName(cat)}</span>}
                            </div>
                            {images.length > 0 && (
                                <button data-testid="open-viewer-btn" onClick={(e) => { e.stopPropagation(); setShowViewer(true); }} className="absolute top-3 end-3 bg-black/60 text-white px-3 py-1.5 rounded-full text-xs font-arabic font-bold flex items-center gap-1 backdrop-blur hover:bg-black/80">
                                    <Maximize2 className="w-3 h-3" /> عرض كامل
                                </button>
                            )}
                            {/* Show the real 3D viewer only when the listing has a GLB/GLTF URL. */}
                            {listing.custom_fields?.model_3d_url && (
                                <button data-testid="open-model3d-btn" onClick={(e) => { e.stopPropagation(); setShow3D(true); }} className="absolute top-3 start-3 bg-cyan-500 text-white px-3 py-1.5 rounded-full text-xs font-arabic font-bold flex items-center gap-1 backdrop-blur shadow-lg"><Box className="w-3.5 h-3.5" /> {tr("عرض 3D")}</button>
                            )}
                            {images.length > 0 && <div className="absolute bottom-3 end-3 bg-black/60 text-white text-xs px-2 py-1 rounded-full font-arabic backdrop-blur">{activeImg + 1} / {images.length}</div>}
                        </div>
                        {images.length > 1 && (
                            <div className="flex gap-2 p-3 overflow-x-auto no-scrollbar">
                                {images.map((img, i) => (
                                    <button key={i} data-testid={`img-thumb-${i}`} onClick={() => setActiveImg(i)} className={`shrink-0 w-16 h-16 rounded-xl overflow-hidden border-2 ${activeImg === i ? "border-[var(--primary)]" : "border-transparent"}`}>
                                        <img src={optimizeImage(img, { w: 160 })} alt={listing.title || ""} loading="lazy" decoding="async" width={64} height={64} className="w-full h-full object-cover" />
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Title + price */}
                    <div className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
                        <div className="mb-2"><ListingTypeBadge listing={listing} size="lg" /></div>
                        <div className="flex items-start justify-between gap-3 mb-3">
                            <h1 className="font-arabic font-black text-xl sm:text-3xl text-[var(--text)] flex-1">{listing.title}</h1>
                            <div className="flex items-center gap-2 shrink-0">
                            <button data-testid="favorite-btn" onClick={toggleFav} aria-pressed={fav} className={`w-10 h-10 rounded-full flex items-center justify-center transition-colors ${fav ? "bg-red-500/10 text-red-600" : "bg-[var(--surface-elevated)] text-[var(--text-muted)] hover:text-red-600"}`} title={tr("حفظ في المفضلة")}><Heart className={`w-5 h-5 ${fav ? "fill-current" : ""}`} /></button>
                            <button data-testid="share-btn" onClick={async () => {
                                let url = window.location.href;
                                try {
                                    const clientShareId = crypto.randomUUID?.() || `share_${Date.now()}_${Math.random().toString(36).slice(2)}`;
                                    const { data } = await api.post(`/listings/${listing.id}/shares`, { client_share_id: clientShareId, channel: navigator.share ? "native" : "copy" });
                                    if (data?.url) url = new URL(data.url, window.location.origin).toString();
                                } catch (_) { /* Guests keep a normal public link; no reward is claimed. */ }
                                const shareData = { title: listing.title, text: `${listing.title} - الحراج بلس`, url };
                                try {
                                    if (navigator.share) {
                                        await navigator.share(shareData);
                                    } else {
                                        await navigator.clipboard.writeText(url);
                                        toast.success(tr("✅ تم نسخ رابط الإعلان"));
                                    }
                                } catch (_) {}
                            }} className="px-3 h-10 rounded-full bg-[var(--surface-elevated)] flex items-center justify-center gap-2 text-[var(--text-muted)] hover:text-[var(--primary)] font-arabic-body text-sm font-bold whitespace-nowrap" title={tr("مشاركة الإعلان")}><Share2 className="w-4 h-4" /><span>{tr("مشاركة الإعلان")}</span></button>
                            </div>
                        </div>
                        <div className="mb-4"><PriceDisplay listing={listing} size="detail" /></div>
                        <div className="mb-4"><PriceDropLabel listing={listing} /></div>
                        {listing.price_percentile && (
                            <div className="mb-4">
                                <PricePercentileBadge block={listing.price_percentile} />
                            </div>
                        )}
                        {canPriceActions && <ValuationPanel listingId={listing.id} currency={priceInfo.currency} />}
                        {quickFacts.length > 0 && (
                            <div data-testid="quick-facts" className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-4">
                                {quickFacts.map((fact) => (
                                    <div key={fact.key} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 border border-[var(--border)]">
                                        <div className="text-xs text-[var(--text-muted)] font-arabic-body">{fact.label}</div>
                                        <div className="text-sm font-bold text-[var(--text)] font-arabic truncate">{formatQuickFactValue(fact, lang)}</div>
                                    </div>
                                ))}
                            </div>
                        )}
                        <div className="flex flex-wrap gap-3 text-xs sm:text-sm text-[var(--text-muted)] font-arabic-body">
                            {listing.city && listing.category ? <Link data-testid="listing-city-link" to={`/category/${encodeURIComponent(listing.category)}?city=${encodeURIComponent(listing.city)}${listing.country_code ? `&country_code=${encodeURIComponent(listing.country_code)}` : ""}`} className="flex items-center gap-1 hover:text-[var(--primary)] hover:underline"><MapPin className="w-3.5 h-3.5" /> {listing.city}{listing.district ? ` - ${listing.district}` : ""}</Link> : <span className="flex items-center gap-1"><MapPin className="w-3.5 h-3.5" /> {listing.city}{listing.district ? ` - ${listing.district}` : ""}</span>}
                            {publishedAgo && <span className="flex items-center gap-1"><Calendar className="w-3.5 h-3.5" /> {tr("نُشر")} {publishedAgo}</span>}
                            {expiresDate && <span className="flex items-center gap-1"><CalendarClock className="w-3.5 h-3.5" /> {tr("ينتهي في")} {expiresDate.toLocaleDateString(lang === "ar" ? "ar" : "en")}</span>}
                            <span className="flex items-center gap-1"><Eye className="w-3.5 h-3.5" /> {listing.views || 0} {tr("مشاهدة")}</span>
                            {listing.confirmed_available_at && <ConfirmedAvailableBadge at={listing.confirmed_available_at} />}
                        </div>
                    </div>

                    {/* Decision numbers (batch 2): down/installment/term + total,
                        over/paid on takeover; flags never hidden. */}
                    <DecisionNumbers numbers={listing.decision_numbers} currency={priceInfo.currency} countryCode={listing.country_code} />

                    {/* Auction inside the page (4D-4): bid without leaving */}
                    {isAuction && (
                        <AuctionPanel listing={listing} user={user} isOwner={isOwner} onLogin={() => nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`)} />
                    )}
                    {isAuction && (
                        <AuctionRoomPanel listing={listing} user={user} isOwner={isOwner} onLogin={() => nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`)} />
                    )}
                </div>

                {/* Seller/contact rendered ONCE: in-flow right after
                    price/facts on mobile-web, sticky sidebar on desktop
                    (grid row-span). No ad slot adjacent to it. */}
                <div className="lg:col-span-1 lg:row-span-2">
                    <div className="lg:sticky lg:top-24">{renderSellerBlock("main")}</div>
                </div>

                <div className="lg:col-span-2 space-y-4">
                    <AdjacentDetailBlocks listing={listing} />
                    <TrustDetailBlocks listing={listing} />

                    {/* Description — hidden when empty, long text collapses */}
                    {listing.description?.trim() && (
                        <div className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
                            <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-3">{tr("الوصف")}</h2>
                            <p className={`text-sm sm:text-base text-[var(--text)] font-arabic-body whitespace-pre-wrap leading-relaxed ${!descExpanded && listing.description.length > 420 ? "line-clamp-4" : ""}`}>{listing.description}</p>
                            {listing.description.length > 420 && (
                                <button data-testid="description-toggle" onClick={() => setDescExpanded((v) => !v)} className="mt-2 text-sm font-arabic font-bold text-[var(--primary)] hover:underline">
                                    {descExpanded ? tr("عرض أقل") : tr("عرض المزيد")}
                                </button>
                            )}
                        </div>
                    )}

                    {isJobListing(listing) && (
                        <JobDetailSections listing={listing} category={cat}
                            onApply={() => { if (!user) return nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`); setShowApply(true); }} />
                    )}

                    {/* Phase 5 (5A): owner-reported car-file trust block */}
                    {listing.car_file && (
                        <CarFileTrustBlock carFile={listing.car_file} />
                    )}

                    {/* Declared condition/inspection block (batch 2):
                        grade + badges + tone rows, labelled declared. */}
                    <ConditionBlock block={listing.condition_block} countryCode={listing.country_code} specRows={specRows} />

                    {/* Batch 4: seller defect disclosure (declared,
                        unverified; legacy not_declared shown, never
                        hidden) + masked declared identifiers. */}
                    <DisclosureBlock disclosure={listing.disclosure} />
                    <IdentifiersBlock identifiers={listing.identifiers} />

                    {/* Custom fields — grouped per-type spec sections
                        from taxonomy (1H), lazy below the description */}
                    <Suspense fallback={null}>
                        <ListingSpecs
                            category={cat}
                            subcategory={listing.subcategory}
                            customFields={listing.custom_fields}
                            lang={lang}
                            title={tr("المواصفات")}
                            countryCode={listing.country_code}
                        />
                    </Suspense>

                    {/* Videos */}
                    {videos.length > 0 && (
                        <div className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
                            <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-3">{tr("الفيديو")}</h2>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                {videos.map((v, i) => (
                                    <video key={i} src={v} controls preload="metadata" className="w-full rounded-2xl bg-black aspect-video" />
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Map */}
                    {listing.lat && listing.lng && (
                        <div className="bg-[var(--surface)] rounded-3xl overflow-hidden border border-[var(--border)]">
                            <div className="flex items-center justify-between p-4 sm:p-6 pb-0">
                                <h2 className="font-arabic font-bold text-lg text-[var(--text)] flex items-center gap-2"><MapPin className="w-4 h-4 text-[var(--primary)]" /> {t("location_on_map")}</h2>
                                <a data-testid="open-in-maps" href={`https://www.google.com/maps/dir/?api=1&destination=${listing.lat},${listing.lng}`} target="_blank" rel="noopener noreferrer" className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-3 py-1.5 text-xs font-arabic font-bold flex items-center gap-1">
                                    <Compass className="w-3.5 h-3.5" /> {tr("الاتجاهات")}
                                </a>
                            </div>
                            <div className="h-72 mt-4">
                                <MapContainer center={[listing.lat, listing.lng]} zoom={14} className="w-full h-full" scrollWheelZoom={false}>
                                    <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" attribution='&copy; OpenStreetMap' />
                                    <Marker position={[listing.lat, listing.lng]} icon={buildLocationIcon()}>
                                        <Popup>
                                            <div className="font-arabic">
                                                <div className="font-bold">{listing.title}</div>
                                                <a href={`https://www.google.com/maps/dir/?api=1&destination=${listing.lat},${listing.lng}`} target="_blank" rel="noopener noreferrer" className="text-[var(--primary)] underline text-xs">{tr("افتح الاتجاهات")}</a>
                                            </div>
                                        </Popup>
                                    </Marker>
                                </MapContainer>
                            </div>
                        </div>
                    )}

                    {(neighbors?.previous || neighbors?.next) && (
                        <div className="flex gap-2" data-testid="listing-neighbors">
                            {neighbors.previous && <Link to={`/listing/${neighbors.previous.slug || neighbors.previous.id}`} data-testid="listing-prev" className="flex-1 text-center rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm font-arabic font-bold text-[var(--text)] hover:border-[var(--primary)]">{tr("الإعلان السابق")}</Link>}
                            {neighbors.next && <Link to={`/listing/${neighbors.next.slug || neighbors.next.id}`} data-testid="listing-next" className="flex-1 text-center rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm font-arabic font-bold text-[var(--text)] hover:border-[var(--primary)]">{tr("الإعلان التالي")}</Link>}
                        </div>
                    )}
                    {/* Similar listings — placed AFTER seller info as requested */}
                    {similar.length > 0 && (
                        <div className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
                            <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-4 flex items-center gap-2">
                                <Sparkles className="w-4 h-4 text-[var(--accent)]" /> {t("similar_listings")}
                                <span className="text-xs font-arabic-body text-[var(--text-muted)]">{tr("الأقرب إليك أولاً")}</span>
                            </h2>
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                {similar.map((s) => <ListingCard key={s.id} listing={s} compact />)}
                            </div>
                        </div>
                    )}
                    <AdSlot placement="listing_bottom" />

                    {/* Public Replies (moderated Q&A) before comments */}
                    <PublicReplies listing={listing} />
                    {/* Public comments */}
                    <div className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
                        <div className="flex items-center justify-between mb-4"><h2 className="font-arabic font-bold text-lg text-[var(--text)]">{tr("التعليقات")}</h2><span className="text-xs text-[var(--text-muted)] font-latin">{comments.length}</span></div>
                        {user ? (<><form onSubmit={submitComment} className="space-y-2 mb-4">{replyTo && <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--primary)]/10 px-3 py-2 text-xs font-arabic"><span className="truncate">{tr("رد على")}: {replyTo.author?.name || tr("مستخدم")}</span><button type="button" onClick={() => setReplyTo(null)} className="text-[var(--primary)] font-bold">{tr("إلغاء")}</button></div>}<div className="flex gap-2"><input aria-label={tr("اكتب تعليقًا")} data-testid="listing-comment-input" value={commentText} onChange={(e) => setCommentText(e.target.value)} maxLength={1000} placeholder={replyTo ? tr("اكتب ردك...") : tr("اكتب تعليقًا عامًا...")} className="flex-1 min-w-0 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" /><button data-testid="listing-comment-submit" disabled={commentBusy || !commentText.trim()} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 font-arabic font-bold text-xs disabled:opacity-50">{commentBusy ? tr("جارٍ النشر...") : tr("نشر")}</button></div></form>{commentError && <div className="mb-3 text-xs text-red-600 font-arabic-body flex justify-between gap-2"><span>{commentError}</span><button onClick={refreshComments} className="underline font-bold">{tr("إعادة المحاولة")}</button></div>}</>) : <button onClick={() => goLoginForAction("comment")} className="w-full mb-4 rounded-xl py-2.5 bg-[var(--surface-elevated)] text-[var(--primary)] font-arabic font-bold text-sm">{tr("سجل الدخول لكتابة تعليق")}</button>}
                        {comments.length === 0 ? <p className="text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد تعليقات بعد")}</p> : <div className="space-y-3">{comments.filter((comment) => !comment.parent_id).map((comment) => <div key={comment.id} id={`comment-${comment.id}`} className={`rounded-2xl bg-[var(--surface-elevated)] p-3 ${new URLSearchParams(window.location.search).get("comment") === comment.id ? "ring-2 ring-[var(--primary)]" : ""}`}><CommentCard comment={comment} user={user} lang={lang} tr={tr} onReply={setReplyTo} onDelete={deleteComment} onReport={reportComment} />{comments.filter((reply) => reply.parent_id === comment.id).map((reply) => <div key={reply.id} id={`comment-${reply.id}`} className={`mt-2 ms-4 border-s-2 border-[var(--primary)]/30 ps-3 ${new URLSearchParams(window.location.search).get("comment") === reply.id ? "rounded-xl ring-2 ring-[var(--primary)]" : ""}`}><CommentCard comment={reply} user={user} lang={lang} tr={tr} onReply={setReplyTo} onDelete={deleteComment} onReport={reportComment} /></div>)}</div>)}</div>}
                    </div>

                </div>

            </div>

            {showReport && (
                <div className="fixed inset-0 z-[75] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={tr("الإبلاغ عن الإعلان")}>
                    <form onSubmit={submitReport} className="w-full max-w-md max-h-[92dvh] overflow-y-auto bg-[var(--surface)] rounded-3xl border border-[var(--border)] shadow-2xl p-5 font-arabic">
                        <div className="flex items-center justify-between mb-4">
                            <h2 className="font-black text-lg text-[var(--text)]">{tr("الإبلاغ عن الإعلان")}</h2>
                            <button type="button" onClick={() => setShowReport(false)} className="text-[var(--text-muted)] text-xl" aria-label={tr("إغلاق")}>×</button>
                        </div>
                        <label className="block text-xs font-bold text-[var(--text)] mb-1">{tr("اختر سبب الإبلاغ")}</label>
                        <select aria-label={tr("اختر سبب الإبلاغ")} value={reportReason} onChange={(e) => setReportReason(e.target.value)} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-3 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] mb-4">
                            <option value="fraud">{tr("احتيال أو نصب")}</option>
                            <option value="prohibited">{tr("محتوى مخالف")}</option>
                            <option value="spam">{tr("إعلان مكرر أو مزعج")}</option>
                            <option value="wrong_category">{tr("تصنيف غير صحيح")}</option>
                            <option value="other">{tr("سبب آخر")}</option>
                        </select>
                        {reportMessage && <p className="text-xs text-[var(--primary)] mb-3">{reportMessage}</p>}
                        <button disabled={reportBusy} className="w-full bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl py-3 font-black disabled:opacity-60">{reportBusy ? tr("جارٍ الإرسال...") : tr("إرسال البلاغ")}</button>
                    </form>
                </div>
            )}
            {showOffer && (
                <div className="fixed inset-0 z-[70] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={tr("قدم عرض سعر")}>
                    <form onSubmit={submitOffer} className="w-full max-w-md max-h-[92dvh] overflow-y-auto bg-[var(--surface)] rounded-3xl border border-[var(--border)] shadow-2xl p-5 font-arabic">
                        <div className="flex items-center justify-between mb-4">
                            <div><h2 className="font-black text-lg text-[var(--text)]">{tr("قدم عرض سعر")}</h2><p className="text-xs text-[var(--text-muted)] mt-1">{listing.title}</p></div>
                            <button type="button" onClick={() => setShowOffer(false)} className="text-[var(--text-muted)] text-xl" aria-label={tr("إغلاق")}>×</button>
                        </div>
                        <label className="block text-xs font-bold text-[var(--text)] mb-1">{tr("قيمة العرض")}</label>
                        <input aria-label={tr("قيمة العرض")} autoFocus required type="number" min="1" step="0.01" value={offerAmount} onChange={(e) => setOfferAmount(e.target.value)} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-3 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] mb-3" placeholder={listing.price ? String(listing.price) : "0"} />
                        <label className="block text-xs font-bold text-[var(--text)] mb-1">{tr("رسالة اختيارية")}</label>
                        <textarea aria-label={tr("اكتب رسالة للبائع...")} rows={3} value={offerMessage} onChange={(e) => setOfferMessage(e.target.value)} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-3 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] mb-4" placeholder={tr("اكتب رسالة للبائع...")} />
                        <button disabled={offerSaving} className="w-full bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl py-3 font-black disabled:opacity-60">{offerSaving ? tr("جارٍ الإرسال...") : tr("إرسال العرض")}</button>
                    </form>
                </div>
            )}
            {showApply && <ApplyModal listing={listing} onClose={() => setShowApply(false)} />}
            {showViewer && <ImageViewer images={images} initialIndex={activeImg} alt={listing.title || ""} onClose={() => setShowViewer(false)} />}
            {show3D && <Model3DViewer src={listing.custom_fields?.model_3d_url} onClose={() => setShow3D(false)} />}

            {/* Sticky bottom CTA bar — fills the space left by the hidden
                BottomNav. Auctions show "مزايدة الآن", regular listings show
                "تواصل مع البائع". Hidden for the owner of the listing. */}
            {!isOwner && listing.seller?.id && (
                <div data-testid="listing-sticky-cta" className="fixed inset-x-0 bottom-0 z-40 bg-[var(--surface)]/96 backdrop-blur-md border-t border-[var(--border)] shadow-[0_-4px_18px_rgba(0,0,0,0.08)]">
                    <div className="max-w-7xl mx-auto px-3 py-3 flex items-stretch gap-2" style={{ paddingBottom: "calc(env(safe-area-inset-bottom, 0) + 12px)" }}>
                        <button data-testid="listing-sticky-favorite-btn" onClick={toggleFav} aria-pressed={fav} title={tr("حفظ في المفضلة")} className={`shrink-0 w-12 rounded-2xl flex items-center justify-center border transition-colors ${fav ? "bg-red-500/10 text-red-600 border-red-200" : "bg-[var(--surface-elevated)] text-[var(--text-muted)] border-[var(--border)]"}`}>
                            <Heart className={`w-5 h-5 ${fav ? "fill-current" : ""}`} />
                        </button>
                        {(hasPhone || phone) && !isAuction && (
                            <button type="button" data-testid="listing-sticky-call-btn" onClick={callSeller} disabled={revealBusy} title={tr("اتصال مباشر")} className="shrink-0 w-12 rounded-2xl flex items-center justify-center bg-[var(--success)] text-white disabled:opacity-60">
                                <Phone className="w-5 h-5" />
                            </button>
                        )}
                        {(hasPhone || phone) && !isAuction && (
                            <button type="button" data-testid="listing-sticky-whatsapp-btn" onClick={whatsappSeller} disabled={revealBusy} title={t("whatsapp")} className="shrink-0 w-12 rounded-2xl flex items-center justify-center bg-[#25D366] text-white disabled:opacity-60">
                                <MessageCircle className="w-5 h-5" />
                            </button>
                        )}
                        {isJobListing(listing) && !isSeekerListing(listing) ? (
                            <button
                                data-testid="listing-sticky-apply-btn"
                                onClick={() => { if (!user) { nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`); return; } setShowApply(true); }}
                                className="flex-1 flex items-center justify-center gap-2 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] py-4 rounded-2xl font-arabic font-black text-base shadow-lg shadow-[var(--primary)]/40 active:scale-[0.98] transition-all"
                            >
                                <Send className="w-5 h-5" /> {tr("قدّم الآن")}
                            </button>
                        ) : isAuction ? (
                            <button
                                data-testid="listing-sticky-bid-btn"
                                onClick={() => document.getElementById("auction-panel")?.scrollIntoView({ behavior: "smooth", block: "center" })}
                                className="flex-1 flex items-center justify-center gap-2 bg-[var(--accent)] hover:opacity-95 text-white py-4 rounded-2xl font-arabic font-black text-base shadow-lg shadow-[var(--accent)]/40 active:scale-[0.98] transition-all"
                            >
                                <Gavel className="w-5 h-5" /> {tr("مزايدة الآن")}
                            </button>
                        ) : (
                            <button
                                data-testid="listing-sticky-contact-btn"
                                onClick={() => {
                                    if (!user) { nav(`/login?returnTo=${encodeURIComponent(`/listing/${id}`)}`); return; }
                                    nav(`/chat?to=${listing.seller.id}&listing_id=${listing.id}`);
                                }}
                                className="flex-1 flex items-center justify-center gap-2 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] py-4 rounded-2xl font-arabic font-black text-base shadow-lg shadow-[var(--primary)]/40 active:scale-[0.98] transition-all"
                            >
                                <MessageCircle className="w-5 h-5" /> {priceInfo.isService ? tr("اطلب الخدمة") : (isSeekerListing(listing) ? tr("تواصل") : tr("تواصل مع البائع"))}
                            </button>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}


function CommentCard({ comment, user, lang, tr, onReply, onDelete, onReport }) {
    const mine = user?.id === comment.user_id;
    return <div className="group"><div className="flex items-center gap-2 mb-1"><span className="font-arabic font-bold text-xs text-[var(--text)]">{comment.author?.name || tr("مستخدم")}</span>{comment.author?.verified && <CheckCircle2 className="w-3 h-3 text-[var(--primary)]" />}<span className="text-xs text-[var(--text-muted)] font-latin ms-auto">{new Date(comment.created_at).toLocaleDateString(lang === "ar" ? "ar" : "en")}</span></div><p className="text-sm text-[var(--text)] font-arabic-body whitespace-pre-wrap">{comment.text}</p>{user && <div className="mt-2 flex gap-3 text-xs font-arabic"><button type="button" onClick={() => onReply(comment)} className="inline-flex items-center gap-1 text-[var(--primary)]"><Reply className="w-3 h-3" />{tr("رد")}</button>{mine ? <button type="button" onClick={() => onDelete(comment.id)} className="inline-flex items-center gap-1 text-red-600"><Trash2 className="w-3 h-3" />{tr("حذف")}</button> : <button type="button" onClick={() => onReport(comment.id)} className="inline-flex items-center gap-1 text-[var(--text-muted)]"><Flag className="w-3 h-3" />{tr("إبلاغ")}</button>}</div>}</div>;
}

