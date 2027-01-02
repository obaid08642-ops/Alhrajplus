import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams as rawUseParams, Link, useNavigate as rawUseNavigate, useLocation as rawUseLocation } from "react-router-dom";
import api from "@/lib/api";
import { telLink as rawTelLink, whatsappLink as rawWhatsappLink, normalizePhone as rawNormalizePhone } from "@/lib/phone";
import { Heart, Phone, MessageCircle, MapPin, Eye, Calendar, Share2, Flag, ChevronLeft, BadgeCheck, ChevronRight, Sparkles, TrendingUp, ShieldAlert, Maximize2, Edit3, RefreshCw, CheckCircle2, Trash2, Tag, Box, Gavel, Reply, Send, Compass, Play, Pause, CalendarClock, Scale } from "lucide-react";
const MapCanvas = lazy(() => import("@/components/MapCanvas"));
import { useAuth as rawUseAuth } from "@/contexts/AuthContext";
import { useCountry as rawUseCountry } from "@/contexts/CountryContext";
import { useI18n as rawUseI18n, tr as rawTr } from "@/contexts/I18nContext";
import ListingTypeBadge from "@/components/ListingTypeBadge";
import { featuredState, fill as coinsFill } from "@/lib/earnedCoins";
const EarnedCoinsUpgradeDialog = lazy(() => import("@/components/EarnedCoinsUpgradeDialog"));
import ListingCard from "@/components/listings/ListingCard";
import { DemoListingBadge, DemoListingNotice, isDemoListing } from "@/components/listings/DemoListingBadge";
import { compareIds, onCompareChange, toggleCompareId } from "@/lib/compareStore";
import { setFavoriteCached } from "@/lib/favoriteBatcher";
import { firstReasonLabel } from "@/lib/recommendationReasons";
import TrustBadge, { TrustEarnedChips, TrustMeaning } from "@/components/listings/TrustBadge";
import SellerTypeBadge from "@/components/listings/SellerTypeBadge";
import AuctionPanel, { CreateAuctionPanel } from "@/components/listings/AuctionPanel";
import PriceAlertButton from "@/components/listings/PriceAlertButton";
import { HideListingButton, MuteButton } from "@/components/listings/HideMuteButtons";
import PublicReplies from "@/components/listings/PublicReplies";
import ReportDialog from "@/components/ReportDialog";
import SellerRatings from "@/components/listings/SellerRatings";
import ConditionBlock from "@/components/listings/ConditionBlock";
import DecisionNumbers from "@/components/listings/DecisionNumbers";
import useFocusOnMount from "@/hooks/useFocusOnMount";
import useFocusTrap from "@/hooks/useFocusTrap";
import { captionTrackSrc } from "@/lib/captions";
import MeetupChecklist from "@/components/listings/MeetupChecklist";
import { CardStatsLine, GiveawayBadge } from "@/components/listings/CardStats";
import ValuationPanel from "@/components/listings/ValuationPanel";
import { SellerResponseTimeLine } from "@/components/listings/SellerResponseTime";
import { ConfirmedAvailableBadge } from "@/components/seller/SellerOpsBits";
import {
    DisclosureBlock, IdentifiersBlock, PricePercentileBadge,
    ViewingProposeDialog,
} from "@/components/listings/TrustBits";
import {
    AdjacentDetailBlocks, AuctionRoomPanel, BundleAction, DealConfirmAction,
    RentalAction, ReserveAction,
} from "@/components/listings/AdjacentBits";
import { modeOf as rawModeOf, isReserved as rawIsReserved } from "@/lib/adjacent";
import {
    OfferToInterestedAction, PossessionAction, TrustDetailBlocks,
} from "@/components/listings/TrustSweepBits";
import { PriceDropLabel, PriceDropPanel } from "@/components/NovelBits";
import ImageViewer from "@/components/ImageViewer";
import Model3DViewer from "@/components/Model3DViewer";
import { ListingSEO } from "@/components/SEO";
import { NoIndexSEO } from "@/components/NoIndexSEO";
import {
    buildSpecRows as rawBuildSpecRows, buildQuickFacts as rawBuildQuickFacts, formatQuickFactValue as rawFormatQuickFactValue,
    resolveDetailCategoryKey as rawResolveDetailCategoryKey, DETAIL_QUICK_FACT_LIMIT,
} from "@/lib/listingDetailFacts";

// Grouped spec sections sit below the description: lazy-load the
// renderer so the gallery/title/price/quick-facts path stays lean.
const ListingSpecs = lazy(() => import("@/components/ListingSpecs"));
// Price history fetches its own endpoint and hides itself unless the
// listing has >= 2 recorded prices; lazy so it never weighs the
// gallery/title/price path.
const PriceHistoryPanel = lazy(() => import("@/components/listings/PriceHistoryPanel"));
import CarFileTrustBlock from "@/components/CarFileTrustBlock";
import TradeInPanel from "@/components/TradeInPanel";
import PriceDisplay, { resolvePriceDisplay as rawResolvePriceDisplay, priceActionsAllowed as rawPriceActionsAllowed } from "@/components/listings/PriceDisplay";
import AnimatedNumber, { animatedNumberLocales } from "@/components/ui/AnimatedNumber";
import { JobDetailSections, ApplyModal, isJobListing as rawIsJobListing, isSeekerListing as rawIsSeekerListing } from "@/components/jobs/JobSections";
import { PremiumCategoryIcon } from "@/lib/categoryIcons";
import { optimizeImage as rawOptimizeImage, buildSrcSet as rawBuildSrcSet } from "@/lib/imageOptimizer";
import { trackEvent as rawTrackEvent, getAnalyticsIds as rawGetAnalyticsIds } from "@/lib/analytics";
import { toast } from "sonner";
import SafetyNotice from "@/components/SafetyNotice";
import { ErrorState, Skeleton } from "@/components/ui";
import { choiceDialog as rawChoiceDialog, confirmDialog as rawConfirmDialog, promptDialog as rawPromptDialog } from "@/lib/appDialog";
import { guestGate as rawGuestGate, stashPendingAction as rawStashPendingAction } from "@/lib/guestGate";

const BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff\u{e0000}-\u{e007f}]/gu;
function safeStr(v, max = 300) { try { if (typeof v !== "string") return ""; return v.replace(BIDI_RE, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "").slice(0, max); } catch (_) { return ""; } }
function safeNum(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; if (typeof v === "string" && !/^\d{1,15}(\.\d{1,4})?$/.test(v.trim())) return 0; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; } catch (_) { return 0; } }
function safeInt(v, max = 1e9) { return Math.floor(safeNum(v, max)); }
function numOrNull(v) { try { if (v == null) return null; const n = safeNum(v); return n > 0 ? n : null; } catch (_) { return null; } }
function safeId(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null; } catch (_) { return null; } }
function safeKey(v) { try { const s = typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : ""; } catch (_) { return ""; } }
function isObj(v) { try { return !!v && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } }
function safeUrl(v) { try { const s = safeStr(v, 2048).trim(); if (!s || /[\s\\]/.test(s)) return ""; if (s.startsWith("/") && !s.startsWith("//")) return s; const u = new URL(s); return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? u.href : ""; } catch (_) { return ""; } }
function safeInternalPath(v) { try { const s = safeStr(v, 2048).trim(); return s.startsWith("/") && !s.startsWith("//") && !/[\s\\]/.test(s) ? s : ""; } catch (_) { return ""; } }
function safeDateTime(v) { try { const s = safeStr(v, 64).trim(); if (!s) return null; const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); const d = new Date(s); if (Number.isNaN(d.getTime())) return null; if (m) { const chk = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); if (chk.getUTCFullYear() !== +m[1] || chk.getUTCMonth() !== +m[2] - 1 || chk.getUTCDate() !== +m[3]) return null; } return d.toISOString(); } catch (_) { return null; } }
function safeCountry(v) { try { const s = typeof v === "string" ? v.trim().toUpperCase() : ""; return /^[A-Z]{2}$/.test(s) ? s : ""; } catch (_) { return ""; } }
function safeLang(v) { try { const s = typeof v === "string" ? v.trim() : ""; return /^[a-z]{2}(-[A-Za-z]{2})?$/.test(s) ? s : ""; } catch (_) { return ""; } }
function safeCurrency(v) { try { const s = typeof v === "string" ? v.trim().toUpperCase() : ""; return /^[A-Z]{3}$/.test(s) ? s : ""; } catch (_) { return ""; } }
function safeCoord(v, min, max) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return null; if (typeof v === "string" && !/^-?\d{1,3}(\.\d{1,10})?$/.test(v.trim())) return null; const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : null; } catch (_) { return null; } }
function safeLat(v) { return safeCoord(v, -90, 90); }
function safeLng(v) { return safeCoord(v, -180, 180); }
function safePhone(v) { try { if (typeof v !== "string" && typeof v !== "number") return ""; const s = String(v).trim().replace(/[\s()-]/g, ""); if (!/^\+?\d{6,15}$/.test(s)) return ""; return s; } catch (_) { return ""; } }
function safePrimitives(raw, maxStr = 500) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 100)) { if (k === "__proto__" || k === "constructor" || k === "prototype") continue; try { const v = raw[k]; if (typeof v === "string") out[k] = safeStr(v, maxStr); else if (typeof v === "number" && Number.isFinite(v)) out[k] = Math.max(-1e15, Math.min(v, 1e15)); else if (typeof v === "boolean" || v === null) out[k] = v; } catch (_) {} } } catch (_) {} return out; }
function safeDeep(v, depth = 0) { try { if (typeof v === "string") return safeStr(v, 1000); if (typeof v === "number") return Number.isFinite(v) ? Math.max(-1e15, Math.min(v, 1e15)) : 0; if (typeof v === "boolean" || v === null) return v; if (depth >= 4) return null; if (Array.isArray(v)) { const out = []; for (const it of v.slice(0, 100)) { try { out.push(safeDeep(it, depth + 1)); } catch (_) { out.push(null); } } return out; } if (isObj(v)) { const out = {}; for (const k of Object.keys(v).slice(0, 100)) { if (!/^[A-Za-z0-9_-]{1,64}$/.test(k) || k === "__proto__" || k === "constructor" || k === "prototype") continue; try { out[k] = safeDeep(v[k], depth + 1); } catch (_) {} } return out; } return null; } catch (_) { return null; } }
function cleanList(raw, cleaner, cap = 200) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, cap)) { let c = null; try { c = cleaner(it); } catch (_) { c = null; } const key = c && (c.id || c.key); if (c && key && !seen.has(key)) { seen.add(key); out.push(c); } } return out; }
function tr(v) { try { const r = rawTr(v); return typeof r === "string" ? safeStr(r, 2000) : safeStr(v, 2000); } catch (_) { return safeStr(v, 2000); } }
function strictPrice(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v.trim() : ""; return /^\d{1,12}(\.\d{1,2})?$/.test(s) ? s : ""; } catch (_) { return ""; } }
const SORT_KEYS = ["newest","oldest","price_asc","price_desc","popular","nearest","farthest"];
function safeSort(v) { return SORT_KEYS.includes(v) ? v : "newest"; }
function safeDays(v) { const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : ""; return ["1","7","30"].includes(s) ? s : ""; }
function safeCursor(v) { try { const s = typeof v === "string" ? v : ""; return s.length >= 1 && s.length <= 1024 && !/[\s\\\u0000-\u001f\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff]/.test(s) && s !== "__proto__" ? s : null; } catch (_) { return null; } }
function cleanImages(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, 40)) { const u = safeUrl(it); if (u && !seen.has(u)) { seen.add(u); out.push(u); if (out.length >= 30) break; } } return out; }
function cleanSeller(raw) { if (!isObj(raw)) return null; const out = safeDeep(raw) || {}; try { out.id = safeId(raw.id); } catch (_) { out.id = null; } try { out.name = safeStr(raw.name, 200); } catch (_) { out.name = ""; } try { out.avatar_url = safeUrl(raw.avatar_url); } catch (_) { out.avatar_url = ""; } try { out.verified = raw.verified === true; } catch (_) { out.verified = false; } try { out.has_phone = raw.has_phone === true; } catch (_) { out.has_phone = false; } try { out.phone_reveal_available = raw.phone_reveal_available === true; } catch (_) { out.phone_reveal_available = false; } try { out.phone_full = safePhone(raw.phone_full); } catch (_) { out.phone_full = ""; } try { out.country_code = safeCountry(raw.country_code); } catch (_) { out.country_code = ""; } try { out.seller_type = safeKey(raw.seller_type); } catch (_) { out.seller_type = ""; } try { if ("created_at" in raw) out.created_at = safeDateTime(raw.created_at); } catch (_) { out.created_at = null; } return out; }
function cleanListing(raw) { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null; const out = safeDeep(raw) || {}; out.id = id; try { out.slug = safeKey(raw.slug); } catch (_) { out.slug = ""; } try { out.title = safeStr(raw.title, 500); } catch (_) { out.title = ""; } try { out.description = safeStr(raw.description, 10000); } catch (_) { out.description = ""; } try { out.city = safeStr(raw.city, 100); } catch (_) { out.city = ""; } try { out.district = safeStr(raw.district, 100); } catch (_) { out.district = ""; } try { out.category = safeKey(raw.category); } catch (_) { out.category = ""; } try { out.subcategory = safeKey(raw.subcategory); } catch (_) { out.subcategory = ""; } try { out.status = safeKey(raw.status); } catch (_) { out.status = ""; } try { out.listing_format = safeKey(raw.listing_format); } catch (_) { out.listing_format = ""; } try { out.seller_type = safeKey(raw.seller_type); } catch (_) { out.seller_type = ""; } try { out.country_code = safeCountry(raw.country_code); } catch (_) { out.country_code = ""; } try { out.currency = safeCurrency(raw.currency); } catch (_) { out.currency = ""; } try { out.currency_code = safeCurrency(raw.currency_code); } catch (_) { out.currency_code = ""; } try { out.user_id = safeId(raw.user_id); } catch (_) { out.user_id = null; } try { if ("price" in raw) out.price = safeNum(raw.price); } catch (_) { delete out.price; } try { out.images = cleanImages(raw.images); } catch (_) { out.images = []; } try { out.videos = cleanImages(raw.videos); } catch (_) { out.videos = []; } try { out.captions_url = safeUrl(raw.captions_url); } catch (_) { out.captions_url = ""; } try { out.video_captions = (Array.isArray(raw.video_captions) ? raw.video_captions : []).slice(0, 30).map((c) => safeUrl(c)); } catch (_) { out.video_captions = []; } try { out.lat = safeLat(raw.lat); } catch (_) { out.lat = null; } try { out.lng = safeLng(raw.lng); } catch (_) { out.lng = null; } try { out.views = safeInt(raw.views); } catch (_) { out.views = 0; } try { out.is_auction = raw.is_auction === true; } catch (_) { out.is_auction = false; } try { out.is_demo = (raw.is_demo === 1 || raw.is_demo === true) ? 1 : 0; } catch (_) { out.is_demo = 0; } try { out.show_phone = raw.show_phone !== false; } catch (_) { out.show_phone = true; } try { out.contact_phone = safePhone(raw.contact_phone); } catch (_) { out.contact_phone = ""; } try { out.seller = cleanSeller(raw.seller); } catch (_) { out.seller = null; } try { const cf = isObj(raw.custom_fields) ? (safeDeep(raw.custom_fields) || {}) : {}; if ("model_3d_url" in cf) cf.model_3d_url = safeUrl(raw.custom_fields.model_3d_url); if ("company_name" in cf) cf.company_name = safeStr(raw.custom_fields.company_name, 200); out.custom_fields = cf; } catch (_) { out.custom_fields = {}; } try { if ("created_at" in raw) out.created_at = safeDateTime(raw.created_at); } catch (_) { out.created_at = null; } try { if ("expires_at" in raw) out.expires_at = safeDateTime(raw.expires_at); } catch (_) { out.expires_at = null; } try { if ("confirmed_available_at" in raw) out.confirmed_available_at = safeDateTime(raw.confirmed_available_at); } catch (_) { out.confirmed_available_at = null; } return out; }
function cleanListings(raw) { return cleanList(raw, cleanListing, 200); }
function itemsOf(data) { try { if (Array.isArray(data)) return data; if (isObj(data) && Array.isArray(data.items)) return data.items; return []; } catch (_) { return []; } }
function cleanSubcategory(raw) { if (!isObj(raw)) return null; const key = safeKey(raw.key); if (!key) return null; const out = safeDeep(raw) || {}; out.key = key; try { out.name = safeStr(raw.name, 200); } catch (_) {} try { out.name_ar = safeStr(raw.name_ar, 200); } catch (_) {} try { out.name_en = safeStr(raw.name_en, 200); } catch (_) {} return out; }
function cleanCategory(raw) { if (!isObj(raw)) return null; const key = safeKey(raw.key); if (!key) return null; const out = safeDeep(raw) || {}; out.key = key; try { out.name = safeStr(raw.name, 200); } catch (_) {} try { out.name_ar = safeStr(raw.name_ar, 200); } catch (_) {} try { out.name_en = safeStr(raw.name_en, 200); } catch (_) {} try { out.subcategories = cleanList(raw.subcategories, cleanSubcategory, 100); } catch (_) { out.subcategories = []; } try { out.fields = Array.isArray(raw.fields) ? raw.fields.slice(0, 100).map((f) => { if (!isObj(f)) return null; const fk = safeKey(f.key); if (!fk) return null; const fo = safeDeep(f) || {}; fo.key = fk; return fo; }).filter(Boolean) : []; } catch (_) { out.fields = []; } return out; }
function cleanCategories(raw) { return cleanList(raw, cleanCategory, 200); }
function safeCfObject(raw) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 50)) { const key = safeKey(k); if (!key) continue; try { const v = raw[k]; if (typeof v === "string") { const s = safeStr(v, 200); if (s) out[key] = s; } else if (typeof v === "number" && Number.isFinite(v)) out[key] = Math.max(-1e15, Math.min(v, 1e15)); else if (typeof v === "boolean") out[key] = v; else if (Array.isArray(v)) { const arr = []; for (const it of v.slice(0, 20)) { if (typeof it === "string") { const s = safeStr(it, 200); if (s && !arr.includes(s)) arr.push(s); } else if (typeof it === "number" && Number.isFinite(it) && !arr.includes(it)) arr.push(it); } if (arr.length) out[key] = arr; } } catch (_) {} } } catch (_) {} return out; }
function cleanSelection(raw) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 20)) { const key = safeKey(k); if (!key) continue; try { const v = raw[k]; if (!isObj(v)) continue; const id = safeId(v.id); if (!id) continue; const node = safeDeep(v) || {}; node.id = id; node.name = safeStr(v.name, 200); if ("name_ar" in node) node.name_ar = safeStr(v.name_ar, 200); if ("name_en" in node) node.name_en = safeStr(v.name_en, 200); out[key] = node; } catch (_) {} } } catch (_) {} return out; }
function cleanUser(raw) { if (!isObj(raw)) return null; const out = safeDeep(raw) || {}; try { out.id = safeId(raw.id); } catch (_) { out.id = null; } try { out.name = safeStr(raw.name, 200); } catch (_) { out.name = ""; } try { out.email = safeStr(raw.email, 320); } catch (_) { out.email = ""; } try { out.city = safeStr(raw.city, 100); } catch (_) { out.city = ""; } try { out.country_code = safeCountry(raw.country_code); } catch (_) { out.country_code = ""; } try { out.role = safeKey(raw.role); } catch (_) { out.role = ""; } try { out.phone = safePhone(raw.phone); } catch (_) { out.phone = ""; } try { out.phone_full = safePhone(raw.phone_full); } catch (_) { out.phone_full = ""; } try { out.phone_verified = raw.phone_verified === true; } catch (_) { out.phone_verified = false; } try { out.verified = raw.verified === true; } catch (_) { out.verified = false; } try { if ("show_phone" in raw) out.show_phone = raw.show_phone === true; } catch (_) { delete out.show_phone; } try { out.location_id = safeId(raw.location_id); } catch (_) { out.location_id = null; } try { out.city_id = safeId(raw.city_id); } catch (_) { out.city_id = null; } try { if (isObj(raw.seller_trust)) { out.seller_trust = safeDeep(raw.seller_trust) || {}; out.seller_trust.score = safeNum(raw.seller_trust.score, 10000); } } catch (_) {} return out; }
function errorDetail(e, fallback) { try { const d = e && e.response && e.response.data && e.response.data.detail; return typeof d === "string" && d.trim() ? safeStr(d, 500) : fallback; } catch (_) { return fallback; } }
function useI18n() { let r = {}; try { const v = rawUseI18n(); if (isObj(v)) r = v; } catch (_) {} let lang = ""; try { lang = safeLang(r.lang); } catch (_) {} const t = (v) => { try { const x = typeof r.t === "function" ? r.t(v) : ""; return typeof x === "string" ? safeStr(x, 500) : safeStr(v, 500); } catch (_) { return safeStr(v, 500); } }; const pickName = (o) => { try { const x = typeof r.pickName === "function" ? r.pickName(o) : ""; return safeStr(x, 300); } catch (_) { return ""; } }; const pickLabel = (o) => { try { const x = typeof r.pickLabel === "function" ? r.pickLabel(o) : ""; return safeStr(x, 300); } catch (_) { return ""; } }; return { t, tr, lang, pickName, pickLabel }; }
function useAuth() { let r = {}; try { const v = rawUseAuth(); if (isObj(v)) r = v; } catch (_) {} const rawUser = r.user; const user = useMemo(() => { try { return cleanUser(rawUser); } catch (_) { return null; } }, [rawUser]); let loading = false; try { loading = r.loading === true; } catch (_) {} const logout = async (...a) => { try { if (typeof r.logout === "function") return await r.logout(...a); } catch (_) {} return undefined; }; const updateUser = (patch) => { try { if (typeof r.updateUser === "function") return r.updateUser(isObj(patch) ? (safeDeep(patch) || {}) : patch); } catch (_) {} return undefined; }; return { user, loading, logout, updateUser }; }
function useCountry() { let r = {}; try { const v = rawUseCountry(); if (isObj(v)) r = v; } catch (_) {} let country = ""; try { country = safeCountry(r.country); } catch (_) {} const setCountry = (v) => { const c = safeCountry(v); if (!c) return; try { if (typeof r.setCountry === "function") r.setCountry(c); } catch (_) {} }; const openPicker = (...a) => { try { if (typeof r.openPicker === "function") return r.openPicker(...a); } catch (_) {} return undefined; }; return { country, setCountry, openPicker }; }

function useParams() { let r = {}; try { const v = rawUseParams(); if (isObj(v)) r = v; } catch (_) {} const out = {}; try { for (const k of Object.keys(r).slice(0, 10)) { const key = safeKey(k); if (key) out[key] = safeStr(r[k], 128); } } catch (_) {} return out; }
function useNavigate() { let raw = null; try { raw = rawUseNavigate(); } catch (_) {} return useCallback((to, opts) => { if (to === -1 && typeof raw === "function") { try { raw(-1); } catch (_) {} return; } const path = safeInternalPath(to); if (!path || typeof raw !== "function") return; try { raw(path, isObj(opts) ? { replace: opts.replace === true, state: safePrimitives(opts.state) } : undefined); } catch (_) {} }, [raw]); }
function useLocation() { let r = {}; try { const v = rawUseLocation(); if (isObj(v)) r = v; } catch (_) {} let search = "", pathname = ""; try { search = typeof r.search === "string" && r.search.startsWith("?") ? safeStr(r.search, 2048) : ""; } catch (_) {} try { pathname = safeInternalPath(r.pathname); } catch (_) {} const rawState = r.state; const state = useMemo(() => { try { return isObj(rawState) ? safePrimitives(rawState) : null; } catch (_) { return null; } }, [rawState]); return { search, pathname, state }; }
function telLink(num, cc) { const phone = safePhone(num); if (!phone) return ""; try { const r = rawTelLink(phone, safeCountry(cc)); return typeof r === "string" && /^tel:\+?\d{6,15}$/.test(r) ? r : `tel:${phone}`; } catch (_) { return `tel:${phone}`; } }
function whatsappLink(num, msg, cc) { const phone = safePhone(num); if (!phone) return ""; const digits = phone.replace(/\D/g, ""); try { const r = rawWhatsappLink(phone, safeStr(msg, 500), safeCountry(cc)); const u = safeUrl(r); if (u) { const parsed = new URL(u); if ((parsed.hostname === "wa.me" || parsed.hostname === "api.whatsapp.com") && parsed.pathname.replace(/\D/g, "").endsWith(digits.slice(-9))) return u; } } catch (_) {} return `https://wa.me/${digits}?text=${encodeURIComponent(safeStr(msg, 500))}`; }
function normalizePhone(num, cc) { const phone = safePhone(num); if (!phone) return ""; try { return safeStr(rawNormalizePhone(phone, safeCountry(cc)), 32) || phone; } catch (_) { return phone; } }
function modeOf(listing) { try { const v = rawModeOf(cleanListing(listing) || {}); return ["standard","rental","barter"].includes(v) ? v : "standard"; } catch (_) { return "standard"; } }
function isReserved(listing) { try { return rawIsReserved(cleanListing(listing) || {}) === true; } catch (_) { return false; } }
function isJobListing(listing) { try { return rawIsJobListing(cleanListing(listing) || {}) === true; } catch (_) { return false; } }
function isSeekerListing(listing) { try { return rawIsSeekerListing(cleanListing(listing) || {}) === true; } catch (_) { return false; } }
function resolvePriceDisplay(listing) { let r = {}; try { const v = rawResolvePriceDisplay(cleanListing(listing) || {}); if (isObj(v)) r = v; } catch (_) {} const out = safeDeep(r) || {}; try { out.isService = r.isService === true; } catch (_) { out.isService = false; } try { out.currency = safeCurrency(r.currency); } catch (_) { out.currency = ""; } try { if ("price" in r) out.price = safeNum(r.price); } catch (_) {} return out; }
function priceActionsAllowed(listing) { try { return rawPriceActionsAllowed(cleanListing(listing) || {}) === true; } catch (_) { return false; } }
function resolveDetailCategoryKey(v) { try { return safeKey(rawResolveDetailCategoryKey(safeKey(v))) || safeKey(v); } catch (_) { return safeKey(v); } }
function cleanFactRow(raw) { if (!isObj(raw)) return null; const key = safeKey(raw.key); if (!key) return null; const out = safeDeep(raw) || {}; out.key = key; try { out.label = safeStr(raw.label, 200); } catch (_) {} try { if (typeof raw.value === "string") out.value = safeStr(raw.value, 500); else if (typeof raw.value === "number") out.value = Number.isFinite(raw.value) ? raw.value : 0; } catch (_) {} return out; }
function buildSpecRows(cat, sub, cf, lang) { try { const r = rawBuildSpecRows(cleanCategory(cat), safeKey(sub), isObj(cf) ? safeDeep(cf) : {}, safeLang(lang)); return (Array.isArray(r) ? r : []).slice(0, 100).map(cleanFactRow).filter(Boolean); } catch (_) { return []; } }
function buildQuickFacts(category, rows, limit) { const cap = Math.min(20, Math.max(0, safeInt(limit, 20))); try { const r = rawBuildQuickFacts(safeKey(category), (Array.isArray(rows) ? rows : []).map(cleanFactRow).filter(Boolean), cap); return (Array.isArray(r) ? r : []).slice(0, cap || 8).map(cleanFactRow).filter(Boolean); } catch (_) { return []; } }
function formatQuickFactValue(fact, lang) { try { return safeStr(rawFormatQuickFactValue(cleanFactRow(fact) || {}, safeLang(lang)), 500); } catch (_) { return safeStr(fact && fact.value, 500); } }
function optimizeImage(v, opts) { const u = safeUrl(v); if (!u) return ""; try { return safeUrl(rawOptimizeImage(u, isObj(opts) ? { w: Math.min(4096, safeInt(opts.w, 4096) || 1024) } : opts)) || u; } catch (_) { return u; } }
function buildSrcSet(v, widths) { const u = safeUrl(v); if (!u) return undefined; try { const r = rawBuildSrcSet(u, Array.isArray(widths) ? widths.filter((w) => Number.isInteger(w) && w > 0 && w <= 4096).slice(0, 8) : []); if (typeof r !== "string" || r.length > 4096) return undefined; const parts = r.split(",").map((x) => x.trim()).filter(Boolean); if (!parts.length || parts.length > 8) return undefined; for (const part of parts) { const bits = part.split(/\s+/); if (!safeUrl(bits[0])) return undefined; if (bits[1] && !/^\d+w$/.test(bits[1])) return undefined; } return parts.join(", "); } catch (_) { return undefined; } }
function trackEvent(name, props) { try { rawTrackEvent(safeKey(name), safePrimitives(props)); } catch (_) {} }
function getAnalyticsIds() { try { return safePrimitives(rawGetAnalyticsIds()); } catch (_) { return {}; } }
async function confirmDialog(msg) { try { return (await rawConfirmDialog(safeStr(msg, 1000))) === true; } catch (_) { return false; } }
async function choiceDialog(msg, choices) { try { const r = await rawChoiceDialog(safeStr(msg, 1000), choices); return typeof r === "string" ? r : null; } catch (_) { return null; } }
async function promptDialog(msg, initial) { try { const r = await rawPromptDialog(safeStr(msg, 1000), safeStr(initial, 200)); return typeof r === "string" ? safeStr(r, 1000) : null; } catch (_) { return null; } }
const GUEST_ACTIONS = ["reveal_number","contact","comment","publish","offer","report","favorite","follow","watch","bid","apply","viewing","reserve","bundle","rental","deal_confirm"];
const cleanResumeAmount = (v) => (typeof v === "string" && /^\d{1,13}(\.\d{1,2})?$/.test(v.trim()) ? v.trim() : "");
function guestGate(action, user, ctx) { const act = GUEST_ACTIONS.includes(action) ? action : "contact"; const cleanCtx = { listingId: safeId(ctx && ctx.listingId), sellerId: safeId(ctx && ctx.sellerId), amount: cleanResumeAmount(ctx && ctx.amount) || undefined }; let r = {}; try { const v = rawGuestGate(act, cleanUser(user), cleanCtx); if (isObj(v)) r = v; } catch (_) {} const fallback = cleanCtx.listingId ? `/listing/${cleanCtx.listingId}` : "/"; const target = safeInternalPath(r.returnTo); return { requiresAuth: r.requiresAuth === true || !user, returnTo: target && (target.startsWith("/listing/") || target.startsWith("/chat")) ? target : fallback }; }
function stashPendingAction(storage, action, ctx) { const act = GUEST_ACTIONS.includes(action) ? action : "contact"; try { rawStashPendingAction(storage, act, { listingId: safeId(ctx && ctx.listingId), sellerId: safeId(ctx && ctx.sellerId), amount: cleanResumeAmount(ctx && ctx.amount) || undefined }); } catch (_) {} }
function cleanComment(raw) { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null; const out = safeDeep(raw) || {}; out.id = id; try { out.user_id = safeId(raw.user_id) || safeId(isObj(raw.author) ? raw.author.id : null); } catch (_) { out.user_id = null; } try { out.parent_id = safeId(raw.parent_id); } catch (_) { out.parent_id = null; } try { out.text = safeStr(raw.text, 2000); } catch (_) { out.text = ""; } try { out.created_at = safeDateTime(raw.created_at); } catch (_) { out.created_at = null; } try { out.client_comment_id = safeStr(raw.client_comment_id, 128); } catch (_) { out.client_comment_id = ""; } try { const a = isObj(raw.author) ? raw.author : {}; out.author = { id: safeId(a.id), name: safeStr(a.name, 200), verified: a.verified === true }; } catch (_) { out.author = { id: null, name: "", verified: false }; } return out; }
function cleanComments(raw) { return cleanList(raw, cleanComment, 500); }
function cleanNeighbors(raw) { if (!isObj(raw)) return null; const one = (v) => { const l = cleanListing(v); return l ? { id: l.id, slug: l.slug } : null; }; try { return { previous: one(raw.previous), next: one(raw.next) }; } catch (_) { return null; } }

export default function ListingDetail() {
    const { id } = useParams();
    const nav = useNavigate();
    const location = useLocation();
    const { user } = useAuth();
    const { t, pickName, pickLabel, tr, lang } = useI18n();
    const [rawListing, setListing] = useState(null);
    const [rawSimilar, setSimilar] = useState([]);
    const [rawNeighbors, setNeighbors] = useState(null);
    const [activeImg, setActiveImg] = useState(0);
    const [showViewer, setShowViewer] = useState(false);
    const [show3D, setShow3D] = useState(false);
    const [showPhone, setShowPhone] = useState(false);
    // Seller number obtained ONLY from the authenticated, audited
    // reveal-contact endpoint -- never from the detail payload.
    const [revealedPhone, setRevealedPhone] = useState("");
    const [revealBusy, setRevealBusy] = useState(false);
    const revealPhoneRef = useRef(null);
    const resumeActionRef = useRef(null);
    const resumeDoneRef = useRef("");
    const [rawCategories, setCategories] = useState([]);
    const [following, setFollowing] = useState(false);
    const [watching, setWatching] = useState(false);
    const [showOffer, setShowOffer] = useState(false);
    const offerAmountRef = useFocusOnMount(showOffer);
    const offerTrapRef = useFocusTrap(() => setShowOffer(false), showOffer);
    const [showApply, setShowApply] = useState(false);
    const [offerAmount, setOfferAmount] = useState("");
    const [offerMessage, setOfferMessage] = useState("");
    const [offerSaving, setOfferSaving] = useState(false);
    const [rawSellerTrust, setSellerTrust] = useState(null);
    const [rawSellerResponseTime, setSellerResponseTime] = useState(null);
    const [fav, setFav] = useState(false);
    const [compareList, setCompareList] = useState(() => compareIds());
    useEffect(() => onCompareChange(setCompareList), []);
    const [descExpanded, setDescExpanded] = useState(false);
    const [rawComments, setComments] = useState([]);
    const [commentsTotal, setCommentsTotal] = useState(null);
    const [commentsBusy, setCommentsBusy] = useState(false);
    const [commentText, setCommentText] = useState("");
    const [commentClientId, setCommentClientId] = useState("");
    const [commentBusy, setCommentBusy] = useState(false);
    const [replyTo, setReplyTo] = useState(null);
    const [commentError, setCommentError] = useState("");
    const [loadError, setLoadError] = useState("");
    const [reloadTick, setReloadTick] = useState(0);
    const [keyboardOpen, setKeyboardOpen] = useState(false);
    const [showReport, setShowReport] = useState(false);
    const [reportReason, setReportReason] = useState("scam");
    const [reportCommentId, setReportCommentId] = useState(null);
    const [reportBusy, setReportBusy] = useState(false);
    const [reportMessage, setReportMessage] = useState("");
    const [showViewing, setShowViewing] = useState(false);
    const [showUpgrade, setShowUpgrade] = useState(false);
    const listing = cleanListing(rawListing);
    const similar = cleanListings(rawSimilar);
    const neighbors = cleanNeighbors(rawNeighbors);
    const categories = cleanCategories(rawCategories);
    const sellerTrust = isObj(rawSellerTrust) ? safeDeep(rawSellerTrust) : null;
    const sellerResponseTime = isObj(rawSellerResponseTime) ? safeDeep(rawSellerResponseTime) : null;
    const comments = cleanComments(rawComments);
    const safeIdParam = safeId(id);
    const actionBusyRef = useRef(new Set());
    const claimAction = (key) => { if (actionBusyRef.current.has(key)) return false; actionBusyRef.current.add(key); return true; };
    const releaseAction = (key) => { actionBusyRef.current.delete(key); };
    const listingId = listing ? listing.id : null;
    const listingOwnerId = listing ? listing.user_id : null;
    const currentUserId = user ? user.id : null;

    // Post-737 audit: per-listing UI state must not leak across
    // prev/next/similar navigation (same route component): a
    // comment/offer/report draft typed on listing A was still
    // sitting in the form on listing B, ready to post there.
    const loadedIdRef = useRef(null);
    useEffect(() => {
        let cancelled = false;
        const load = async () => {
            setLoadError("");
            setListing(null);
            setRevealedPhone("");
            setShowPhone(false);
            if (loadedIdRef.current !== safeIdParam) {
                loadedIdRef.current = safeIdParam;
                setActiveImg(0); setShowViewer(false); setShow3D(false);
                setFollowing(false); setWatching(false); setFav(false);
                setShowOffer(false); setOfferAmount(""); setOfferMessage("");
                setShowApply(false); setDescExpanded(false);
                setComments([]); setCommentsTotal(null);
                setCommentText(""); setCommentClientId(""); setReplyTo(null);
                setCommentError(""); setSimilar([]); setNeighbors(null);
                setSellerTrust(null); setSellerResponseTime(null);
                setShowReport(false); setReportReason("scam");
                setReportCommentId(null); setReportMessage("");
                setShowViewing(false); setShowUpgrade(false);
            }
            try {
                if (!safeIdParam) throw new Error("invalid_listing_id");
                // The listing itself is required. Optional metadata must never
                // be able to redirect a valid detail page to the home screen.
                const { data: fetchedListing } = await api.get(`/listings/${safeIdParam}`, { params: { lang: safeLang(lang) || undefined } });
                const normalizedListing = cleanListing(fetchedListing);
                if (!normalizedListing) throw new Error("invalid_listing_response");
                if (cancelled) return;
                setListing(normalizedListing);
                trackEvent("listing_view", { listing_id: normalizedListing.id, category: normalizedListing.category, country_code: normalizedListing.country_code });

                const [similarResult, categoriesResult] = await Promise.allSettled([
                    api.get(`/listings/${normalizedListing.id}/similar`, { params: normalizedListing.country_code ? { country: normalizedListing.country_code } : {} }),
                    api.get("/meta/categories", { params: { lang: safeLang(lang) || undefined, country_code: normalizedListing.country_code || undefined } }),
                ]);
                if (cancelled) return;
                if (similarResult.status === "fulfilled") {
                    const data = similarResult.value?.data;
                    setSimilar(cleanListings(itemsOf(data)));
                } else {
                    setSimilar([]);
                }
                if (categoriesResult.status === "fulfilled") {
                    const data = categoriesResult.value?.data;
                    setCategories(cleanCategories(itemsOf(data)));
                } else {
                    setCategories([]);
                }

                // Mobile parity: record the view (recent-view event) and
                // load prev/next neighbors for swipe-equivalent buttons.
                try {
                    const viewKey = `hp_viewed_${normalizedListing.id}`;
                    if (typeof sessionStorage === "undefined" || !sessionStorage.getItem(viewKey)) {
                        if (typeof sessionStorage !== "undefined") sessionStorage.setItem(viewKey, "1");
                        api.post(`/listings/${normalizedListing.id}/view`).catch(() => {});
                    }
                } catch (_) { api.post(`/listings/${normalizedListing.id}/view`).catch(() => {}); }
                api.get(`/listings/${normalizedListing.id}/neighbors`, { params: { country_code: normalizedListing.country_code || undefined } })
                    .then(({ data }) => { if (!cancelled) setNeighbors(cleanNeighbors(data)); })
                    .catch(() => { if (!cancelled) setNeighbors(null); });
                api.get(`/listings/${normalizedListing.id}/comments`, { params: { limit: 50, offset: 0 } }).then(({ data }) => {
                    if (cancelled) return;
                    setComments(cleanComments(itemsOf(data)));
                    setCommentsTotal(isObj(data) && Number.isInteger(data.total) ? data.total : null);
                }).catch(() => { if (!cancelled) { setComments([]); setCommentsTotal(null); } });
                if (normalizedListing.user_id) {
                    api.get(`/sellers/${normalizedListing.user_id}/trust`).then(({ data }) => {
                        if (!cancelled) setSellerTrust(isObj(data) ? safeDeep(data) : null);
                    }).catch(() => {});
                    api.get(`/sellers/${normalizedListing.user_id}/response-time`).then(({ data }) => {
                        if (!cancelled) setSellerResponseTime(isObj(data) ? safeDeep(data) : null);
                    }).catch(() => {});
                }
                if (user) api.get(`/favorites/${normalizedListing.id}/check`).then(({ data }) => {
                    if (!cancelled) setFav(isObj(data) && data.favorited === true);
                }).catch(() => { if (!cancelled) setFav(false); });
                if (user && normalizedListing.user_id && normalizedListing.user_id !== user.id) {
                    api.get(`/sellers/${normalizedListing.user_id}/follow-status`).then(({ data }) => {
                        if (!cancelled) setFollowing(isObj(data) && data.following === true);
                    }).catch(() => {});
                    api.get(`/watches`).then(({ data }) => {
                        if (cancelled) return;
                        const watches = itemsOf(data);
                        setWatching(watches.some((w) => isObj(w) && safeId(w.listing_id) === normalizedListing.id));
                    }).catch(() => { if (!cancelled) setWatching(false); });
                }
                            } catch (error) {
                    if (!cancelled) {
                        if (error && error.response && error.response.status === 404 && location.state && location.state.fromNotification === true) {
                            nav("/notifications?missing=listing", { replace: true, state: { missingDestination: true } });
                            return;
                        }
                        setListing(null);
                        setLoadError(error && error.response && error.response.status === 404 ? tr("الإعلان غير موجود") : tr("تعذر تحميل الإعلان"));
                    }
                }

        };
        load();
        return () => { cancelled = true; };
    }, [safeIdParam, user, lang, tr, location.state, nav, reloadTick]);



    useEffect(() => {
        const vv = typeof window !== "undefined" ? window.visualViewport : null;
        if (!vv) return undefined;
        const onResize = () => setKeyboardOpen(window.innerHeight - vv.height > 140);
        vv.addEventListener("resize", onResize);
        return () => vv.removeEventListener("resize", onResize);
    }, []);
    useEffect(() => {
        // Shared-link landing: count the open once per share id in
        // this tab (server dedupes per visitor as well).
        const shareId = safeId(new URLSearchParams(location.search).get("share"));
        if (!shareId) return;
        try {
            const key = `hp_share_open_${shareId}`;
            if (typeof sessionStorage !== "undefined" && sessionStorage.getItem(key)) return;
            if (typeof sessionStorage !== "undefined") sessionStorage.setItem(key, "1");
        } catch (_) {}
        api.post(`/shares/${encodeURIComponent(shareId)}/open`, {}).catch(() => {});
    }, [location.search]);
    useEffect(() => {
        const commentId = safeId(new URLSearchParams(location.search).get("comment"));
        if (!commentId || !comments.length || typeof window === "undefined" || typeof document === "undefined") return undefined;
        const timer = window.setTimeout(() => { try { const el = document.getElementById(`comment-${commentId}`); if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (_) {} }, 80);
        return () => window.clearTimeout(timer);
    }, [comments, location.search]);

    // Guest return-to-action: stash the gated action (OAuth path) and
    // carry its resume target in ?returnTo= (password path), so after
    // sign-in the original action resumes instead of just the page.
    const goLoginForAction = (action, extra = {}) => {
        const act = GUEST_ACTIONS.includes(action) ? action : "contact";
        const ctx = { listingId: safeIdParam, sellerId: listing ? listing.user_id : null,
            amount: cleanResumeAmount(extra && extra.amount) || undefined };
        try { stashPendingAction(typeof window !== "undefined" ? window.localStorage : null, act, ctx); } catch (_) {}
        const target = guestGate(act, null, ctx).returnTo;
        return nav(`/login?returnTo=${encodeURIComponent(target)}`);
    };
    useEffect(() => {
        if (!user || !listing) return;
        const resume = new URLSearchParams(location.search).get("resume");
        if (!["reveal_number","contact","comment","offer","report","favorite","follow","watch","bid","apply","viewing","reserve","bundle","rental","deal_confirm"].includes(resume)) return;
        const resumeKey = `${listing.id}:${resume}`;
        if (resumeDoneRef.current === resumeKey) return;
        resumeDoneRef.current = resumeKey;
        try { if (typeof window !== "undefined" && window.history) window.history.replaceState({}, "", `/listing/${listing.id}`); } catch (_) {}
        if (resume === "reveal_number") { try { if (typeof revealPhoneRef.current === "function") revealPhoneRef.current(); } catch (_) {} }
        else if (resume === "contact" && listing.user_id && listing.user_id !== user.id) {
            nav(`/chat?to=${listing.user_id}&listing=${listing.id}`);
        } else if (resumeActionRef.current && typeof resumeActionRef.current[resume] === "function") {
            try { resumeActionRef.current[resume](); } catch (_) {}
        } else if (resume === "comment") {
            setTimeout(() => { try { const el = document.querySelector('[data-testid="listing-comment-input"]'); if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (_) {} }, 120);
            setTimeout(() => { try { const el = document.querySelector('[data-testid="listing-comment-input"]'); if (el && typeof el.focus === "function") el.focus(); } catch (_) {} }, 450);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user, listing?.id]);

    const toggleFollow = async () => {
        if (!listing) return;
        if (!user) return goLoginForAction("follow");
        if (!listing.user_id || listing.user_id === user.id || !claimAction("follow")) return;
        try {
            const { data } = await api.post(`/sellers/${listing.user_id}/follow`);
            setFollowing(isObj(data) && data.following === true);
        } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
        finally { releaseAction("follow"); }
    };
    const toggleWatch = async () => {
        if (!listing || isDemoListing(listing)) return;
        if (!user) return goLoginForAction("watch");
        if (!claimAction("watch")) return;
        try {
            if (watching === true) {
                await api.delete(`/watches/${listing.id}`);
                setWatching(false);
            } else {
                await api.post(`/watches`, { listing_id: listing.id, target_price: listing.price > 0 ? listing.price : null });
                setWatching(true);
                toast.success(tr("تم تفعيل تنبيه الأسعار. ستتلقى إشعاراً عند تخفيض السعر."));
            }
        } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
        finally { releaseAction("watch"); }
    };

    if (!listing) return (
        <><NoIndexSEO />
        {loadError ? (
            <div className="max-w-xl mx-auto px-[14px] py-6" data-testid="listing-detail-error">
                <ErrorState title={safeStr(loadError, 300)} retryLabel={tr("إعادة المحاولة")} onRetry={() => setReloadTick((n) => n + 1)} />
                <div className="text-center"><Link to="/" className="inline-flex min-h-11 items-center rounded-full border-2 border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] px-5 font-arabic font-bold text-sm">{tr("العودة للرئيسية")}</Link></div>
            </div>
        ) : (
            <div className="max-w-7xl mx-auto px-[14px] sm:px-6 py-4" data-testid="listing-detail-loading-skeleton" role="status" aria-busy="true" aria-label={t("loading")}>
                <Skeleton variant="card" style={{ marginBottom: 16 }} />
                <Skeleton variant="text" lines={3} style={{ marginBottom: 16 }} />
                <Skeleton variant="list" lines={3} />
            </div>
        )}</>
    );

    const images = listing.images;
    const videos = listing.videos;
    const safeCategories = categories;
    const cat = safeCategories.find(
        (c) => c.key === resolveDetailCategoryKey(listing.category)) || null;
    const ts = listing.created_at ? new Date(listing.created_at) : null;
    const safeActiveImg = images.length ? Math.min(images.length - 1, Math.max(0, safeInt(activeImg, 100))) : 0;
    const safeOfferAmount = strictPrice(offerAmount);
    const safeOfferMessage = safeStr(offerMessage, 1000);
    const safeCommentText = safeStr(commentText, 1000);
    const safeReplyTo = cleanComment(replyTo);
    const safeReportReason = ["spam","scam","prohibited_item","wrong_category","offensive","duplicate","other"].includes(reportReason) ? reportReason : "scam";

    const isDemo = isDemoListing(listing);
    const startChat = () => {
        if (!user) return goLoginForAction("contact");
        if (!listing.user_id || listing.user_id === user.id) return;
        trackEvent("chat_started", { listing_id: listing.id, category: listing.category, country_code: listing.country_code });
        nav(`/chat?to=${listing.user_id}&listing=${listing.id}`);
    };

    const isOwner = !!(user && user.id && listing.user_id && user.id === listing.user_id);

    const toggleFav = async () => {
        if (!user) return goLoginForAction("favorite");
        if (!claimAction("fav")) return;
        const previous = fav;
        setFav(!previous); // optimistic
        try {
            const { data } = await api.post(`/favorites/${listing.id}/toggle`);
            setFav(isObj(data) && data.favorited === true);
            // Keep the card-grid heart cache in step (mobile parity):
            // without this, grids kept the pre-toggle heart.
            setFavoriteCached(listing.id, isObj(data) && data.favorited === true, user.id);
        } catch (_) {
            setFav(previous); // rollback
            toast.error(tr("تعذر تنفيذ الإجراء"));
        }
        finally { releaseAction("fav"); }
    };

    const refreshComments = async () => {
        try {
            const { data } = await api.get(`/listings/${listing.id}/comments`, { params: { limit: 50, offset: 0 } });
            setComments(cleanComments(itemsOf(data)));
            setCommentsTotal(isObj(data) && Number.isInteger(data.total) ? data.total : null);
            setCommentError("");
        } catch (e) { setCommentError(errorDetail(e, tr("تعذر تحميل التعليقات"))); }
    };
    // S17 pagination: every comment stays reachable (limit/offset +
    // server total); nothing is silently cut at the first page.
    const loadMoreComments = async () => {
        if (commentsBusy || !claimAction("comments-more")) return;
        setCommentsBusy(true);
        try {
            const { data } = await api.get(`/listings/${listing.id}/comments`, { params: { limit: 50, offset: comments.length } });
            const page = cleanComments(itemsOf(data));
            setComments((items) => {
                const seen = new Set(cleanComments(items).map((c) => c.id));
                return cleanComments([...cleanComments(items), ...page.filter((c) => !seen.has(c.id))]);
            });
            if (isObj(data) && Number.isInteger(data.total)) setCommentsTotal(data.total);
        } catch (e) { setCommentError(errorDetail(e, tr("تعذر تحميل التعليقات"))); }
        finally { setCommentsBusy(false); releaseAction("comments-more"); }
    };
    const submitComment = async (e) => {
        if (e && typeof e.preventDefault === "function") e.preventDefault();
        if (!user) return goLoginForAction("comment");
        if (commentBusy === true || !claimAction("comment")) return;
        const text = safeCommentText.trim();
        if (!text) { releaseAction("comment"); return; }
        setCommentBusy(true); setCommentError("");
        const requestId = safeStr(commentClientId, 128) || ((typeof globalThis !== "undefined" && globalThis.crypto && typeof globalThis.crypto.randomUUID === "function" ? globalThis.crypto.randomUUID() : "") || `${Date.now()}-${Math.random().toString(36).slice(2)}`);
        if (!commentClientId) setCommentClientId(requestId);
        try {
            const { data } = await api.post(`/listings/${listing.id}/comments`, { text, parent_id: safeReplyTo ? safeReplyTo.id : null, client_comment_id: requestId });
            const created = cleanComment(data); if (created) { setComments((items) => cleanComments([created, ...cleanComments(items).filter((item) => item.id !== created.id)])); setCommentsTotal((n) => (Number.isInteger(n) ? n + 1 : n)); }
            setCommentText(""); setCommentClientId(""); setReplyTo(null);
        } catch (e) {
            // A write can succeed before a transient response failure reaches
            // the client. Reconcile with the stable key before showing an error.
            try {
                const { data } = await api.get(`/listings/${listing.id}/comments`, { params: { limit: 50, offset: 0 } });
                const items = cleanComments(itemsOf(data));
                if (isObj(data) && Number.isInteger(data.total)) setCommentsTotal(data.total);
                const accepted = items.find((item) => item.client_comment_id === requestId);
                if (accepted) {
                    setComments(items);
                    setCommentText(""); setCommentClientId(""); setReplyTo(null);
                    return;
                }
            } catch (_) {}
            setCommentError(errorDetail(e, tr("تعذر نشر التعليق")));
        }
        finally { setCommentBusy(false); releaseAction("comment"); }
    };
    const deleteComment = async (commentId) => {
        const cid = safeId(commentId);
        if (!cid || !claimAction(`del-comment:${cid}`)) return;
        try { await api.delete(`/listing-comments/${cid}`); await refreshComments(); }
        catch (e) { setCommentError(errorDetail(e, tr("تعذر حذف التعليق"))); }
        finally { releaseAction(`del-comment:${cid}`); }
    };
    const moderateComment = async (commentId, decision) => {
        const cid = safeId(commentId);
        if (!cid || !claimAction(`mod-comment:${cid}`)) return;
        try { await api.post(`/listing-comments/${cid}/moderate`, { decision }); await refreshComments(); }
        catch (e) { setCommentError(errorDetail(e, tr("تعذر تنفيذ الإجراء"))); }
        finally { releaseAction(`mod-comment:${cid}`); }
    };
    const reportComment = (commentId) => {
        const cid = safeId(commentId);
        if (!cid || !user) return;
        setReportCommentId(cid);
    };

    const submitReport = async (reason, details) => {
        if (!user) { goLoginForAction("report"); return; }
        if (reportBusy === true || !claimAction("report")) {
            throw new Error("report_busy");
        }
        setReportBusy(true);
        setReportReason(reason);
        setReportMessage("");
        try {
            await api.post("/reports", { target_type: "listing", target_id: listing.id, reason, details });
            setReportMessage(tr("تم استلام بلاغك"));
            toast.success(tr("تم استلام بلاغك"));
        } catch (error) {
            setReportMessage(errorDetail(error, tr("تعذر إرسال البلاغ")));
            throw error;
        } finally { setReportBusy(false); releaseAction("report"); }
    };

    const submitOffer = async (e) => {
        if (e && typeof e.preventDefault === "function") e.preventDefault();
        if (isDemo) { setShowOffer(false); return; }
        if (!user) return goLoginForAction("offer");
        const amount = safeNum(safeOfferAmount);
        if (!amount) return toast.error(tr("أدخل قيمة عرض صحيحة"));
        if (offerSaving === true || !claimAction("offer")) return;
        // S18 amount warnings: above asking / far below asking needs
        // an explicit confirm; the server enforces the same rule.
        const asking = safeNum(listing.price);
        const confirmFlags = {};
        if (asking > 0 && amount > asking) {
            if (!await confirmDialog(tr("عرضك أعلى من سعر الطلب. هل تريد إرساله رغم ذلك؟"))) { releaseAction("offer"); return; } // declining must release the claim or later offer taps are dead until reload
            confirmFlags.confirm_above_asking = true;
        } else if (asking > 0 && amount * 4 < asking) {
            if (!await confirmDialog(tr("عرضك أقل بكثير من سعر الطلب وقد يرفضه البائع. هل تريد إرساله؟"))) { releaseAction("offer"); return; }
            confirmFlags.confirm_far_below_asking = true;
        }
        setOfferSaving(true);
        try {
            const client_offer_id = (typeof globalThis !== "undefined" && globalThis.crypto && typeof globalThis.crypto.randomUUID === "function" ? globalThis.crypto.randomUUID() : "") || `web-offer-${Date.now()}-${Math.random().toString(36).slice(2)}`;
            await api.post(`/listings/${listing.id}/offers`, { amount, message: safeOfferMessage, client_offer_id, ...confirmFlags });
            setShowOffer(false);
            setOfferAmount("");
            setOfferMessage("");
            toast.success(tr("تم إرسال عرضك للبائع بنجاح"));
        } catch (e) {
            toast.error(errorDetail(e, tr("تعذر إرسال العرض")));
        } finally { setOfferSaving(false); releaseAction("offer"); }
    };

    const handleRepublish = async () => {
        if (!isOwner || !claimAction("republish")) return;
        try {
            if (!await confirmDialog(tr("سيتم إعادة نشر الإعلان في أعلى القائمة. متابعة؟"))) return;
            const { data } = await api.post(`/listings/${listing.id}/republish`);
            toast.success(safeStr(isObj(data) ? data.message : "", 300) || tr("تم التجديد"));
            const r = await api.get(`/listings/${listing.id}`);
            const fresh = cleanListing(r && r.data); if (fresh) setListing(fresh);
        } catch (e) {
            toast.error(errorDetail(e, tr("تعذر التجديد")));
        } finally { releaseAction("republish"); }
    };

    const handleMarkSold = async () => {
        if (!isOwner || !claimAction("mark-sold")) return;
        try {
            if (!await confirmDialog(tr("هل تم بيع المنتج فعلاً؟ سيتم إخفاء الإعلان من القائمة العامة."))) return;
            await api.post(`/listings/${listing.id}/mark-sold`);
            toast.success(tr("تم تحديد الإعلان كمباع. شكراً لاستخدامك شاري!"));
            nav("/profile");
        } catch (e) {
            toast.error(errorDetail(e, tr("تعذر التحديث")));
        } finally { releaseAction("mark-sold"); }
    };

    // S17: deleting is a three-way explicit choice. The old dialog
    // mapped Cancel -> delete-only, so Escape/outside-click deleted
    // the listing. Now only the named buttons act; cancel, Escape
    // and outside click resolve null and send NOTHING.
    const handleDelete = async () => {
        if (!isOwner || !claimAction("delete-listing")) return;
        try {
            const choice = await choiceDialog(
                tr("ماذا تريد أن تفعل بهذا الإعلان؟ الحذف قابل للاستعادة خلال 30 يوماً من إعلاناتي."),
                [
                    { value: "sold", label: tr("تم البيع"), primary: true },
                    { value: "delete", label: tr("حذف الإعلان"), danger: true },
                    { value: "cancel", label: tr("إلغاء") },
                ]);
            if (choice === "sold") {
                await api.post(`/listings/${listing.id}/mark-sold`);
                toast.success(tr("شكراً، نتمنى لك بيعاً موفقاً دائماً!"));
                nav("/profile");
            } else if (choice === "delete") {
                const { data } = await api.delete(`/listings/${listing.id}`);
                const until = isObj(data) && typeof data.restore_until === "number"
                    ? new Date(data.restore_until).toLocaleDateString(lang === "ar" ? "ar-SA" : "en-US") : "";
                toast.success(until
                    ? `${tr("تم حذف الإعلان")} — ${tr("قابل للاستعادة حتى")} ${until}`
                    : tr("تم حذف الإعلان"));
                nav("/profile");
            }
            // cancel / null: deliberately no request at all.
        } catch (e) {
            toast.error(errorDetail(e, tr("تعذر الحذف")));
        } finally { releaseAction("delete-listing"); }
    };

    // S17 lifecycle: archive / restore / copy (owner only). Restore
    // of an active/expired listing re-enters moderation server-side.
    const handleArchiveToggle = async () => {
        if (!isOwner || !claimAction("archive")) return;
        const archived = listing.status === "archived" || listing.is_archived === true;
        try {
            if (!await confirmDialog(archived
                ? tr("استعادة الإعلان من الأرشيف؟ قد يعود للمراجعة قبل الظهور.")
                : tr("أرشفة الإعلان؟ سيختفي من القوائم ويمكنك استعادته أي وقت."))) return;
            await api.post(`/listings/${listing.id}/${archived ? "restore" : "archive"}`);
            toast.success(archived ? tr("تمت استعادة الإعلان") : tr("تمت أرشفة الإعلان"));
            const r = await api.get(`/listings/${listing.id}`);
            const fresh = cleanListing(r && r.data);
            if (fresh) setListing(fresh); else nav("/profile");
        } catch (e) {
            toast.error(errorDetail(e, tr("تعذر تنفيذ الإجراء")));
        } finally { releaseAction("archive"); }
    };
    const handleCopy = async () => {
        if (!isOwner || !claimAction("copy-listing")) return;
        try {
            if (!await confirmDialog(tr("نسخ الإعلان كإعلان جديد؟ سيمر النسخ بالمراجعة قبل النشر."))) return;
            const { data } = await api.post(`/listings/${listing.id}/copy`);
            const copyId = safeId(isObj(data) ? (data.id || (isObj(data.listing) ? data.listing.id : null)) : null);
            toast.success(tr("تم نسخ الإعلان وهو قيد المراجعة"));
            if (copyId) nav(`/listing/${copyId}`); else nav("/profile");
        } catch (e) {
            toast.error(errorDetail(e, tr("تعذر نسخ الإعلان")));
        } finally { releaseAction("copy-listing"); }
    };


    const handleEdit = () => {
        if (isOwner) nav(`/post?edit=${listing.id}`);
    };

    const handlePauseToggle = async () => {
        if (!isOwner || !claimAction("pause")) return;
        const isPaused = listing.status === "paused";
        const msg = isPaused
            ? tr("سيتم استئناف الإعلان وإظهاره مجدداً للمشترين. متابعة؟")
            : tr("سيتم إيقاف الإعلان مؤقتاً (لن يظهر في القوائم) لكنه لن يُحذف. تستطيع استئنافه أي وقت. متابعة؟");
        try {
            if (!await confirmDialog(msg)) return;
            await api.post(`/listings/${listing.id}/${isPaused ? "resume" : "pause"}`);
            const r = await api.get(`/listings/${listing.id}`);
            const fresh = cleanListing(r && r.data); if (fresh) setListing(fresh);
            toast.success(isPaused ? tr("تم استئناف الإعلان") : tr("تم إيقاف الإعلان مؤقتاً"));
        } catch (e) {
            toast.error(errorDetail(e, tr("تعذر التحديث")));
        } finally { releaseAction("pause"); }
    };

    const priceInfo = resolvePriceDisplay(listing);
    const canPriceActions = !isDemo && priceActionsAllowed(listing);
    const isAuction = listing.listing_format === "auction" || listing.category === "auctions" || isObj(listing.auction_meta) || listing.is_auction === true || listing.custom_fields.is_auction === true;
    // Phone secrecy: a non-owner NEVER uses a number from the detail
    // payload (guest/auth payloads carry none; a legacy payload that
    // still does is treated as existence-only). Direct call/WhatsApp
    // actions are built only from the reveal-contact response.
    const payloadPhone = listing.show_phone !== false
        ? safePhone(listing.contact_phone || (listing.seller ? listing.seller.phone_full : "")) : "";
    const hasPhone = !isDemo && !isOwner && ((listing.seller && listing.seller.has_phone === true)
        || (listing.seller && listing.seller.phone_reveal_available === true)
        || !!payloadPhone);
    // Guest gate: a revealed number is only ever usable by a signed-in
    // user; poisoned/preset state can never surface it to a guest.
    const phone = isDemo ? "" : ((user ? safePhone(revealedPhone) : "") || (isOwner ? payloadPhone : ""));
    const waMsg = `${tr("مرحباً، بخصوص إعلان")}: ${listing.title}`;
    const phoneCc = safeCountry(listing.country_code) || (listing.seller ? listing.seller.country_code : "") || "";
    const revealPhone = async () => {
        if (isDemo) return "";
        if (!user && !isOwner) { goLoginForAction("reveal_number"); return ""; }
        if (phone) { setShowPhone(true); return phone; }
        if (revealBusy === true || !claimAction("reveal")) return "";
        setRevealBusy(true);
        try {
            const { data } = await api.post(
                `/listings/${listing.id}/reveal-contact`, null,
                { params: { country_code: listing.country_code || undefined } });
            const num = safePhone(isObj(data) ? data.phone : "");
            if (!num) throw new Error("contact_unavailable");
            setRevealedPhone(num);
            setShowPhone(true);
            return num;
        } catch (e) {
            toast.error(errorDetail(e, tr("تعذر تنفيذ الإجراء")));
            return "";
        } finally { setRevealBusy(false); releaseAction("reveal"); }
    };
    revealPhoneRef.current = revealPhone;
    resumeActionRef.current = {
        offer: () => { if (isDemo) return; setOfferAmount(listing.price ? String(listing.price) : ""); setShowOffer(true); },
        report: () => { setReportMessage(""); setShowReport(true); },
        viewing: () => { if (!isDemo) setShowViewing(true); },
        // Reserve/bundle/rental modals live in AdjacentBits; resume
        // replays the exact button the guest tapped (single seller
        // block render, so the testid is unique on the page).
        reserve: () => { const el = document.querySelector('[data-testid="reserve-btn"]'); if (el) { el.scrollIntoView({ behavior: "smooth", block: "center" }); el.click(); } },
        bundle: () => { const el = document.querySelector('[data-testid="bundle-btn"]'); if (el) { el.scrollIntoView({ behavior: "smooth", block: "center" }); el.click(); } },
        rental: () => { const el = document.querySelector('[data-testid="rental-btn"]'); if (el) { el.scrollIntoView({ behavior: "smooth", block: "center" }); el.click(); } },
        deal_confirm: () => { const el = document.querySelector('[data-testid="deal-confirm-btn"]'); if (el) { el.scrollIntoView({ behavior: "smooth", block: "center" }); el.click(); } },
        apply: () => { if (!isDemo) setShowApply(true); },
        bid: () => { if (isDemo) return; try { document.getElementById("auction-panel")?.scrollIntoView({ behavior: "smooth", block: "center" }); const el = document.querySelector('[data-testid="auction-bid-amount"]'); if (el) setTimeout(() => { try { el.focus(); } catch (_) {} }, 450); } catch (_) {} },
        favorite: async () => { try { const { data } = await api.get(`/favorites/${listing.id}/check`); if (isObj(data) && data.favorited === true) { setFav(true); return; } } catch (_) {} toggleFav(); },
        follow: async () => { if (!listing.user_id || listing.user_id === (user && user.id)) return; try { const { data } = await api.get(`/sellers/${listing.user_id}/follow-status`); if (isObj(data) && data.following === true) { setFollowing(true); return; } } catch (_) {} toggleFollow(); },
        watch: async () => { try { const { data } = await api.get(`/watches`); if (itemsOf(data).some((w) => isObj(w) && safeId(w.listing_id) === listing.id)) { setWatching(true); return; } } catch (_) {} toggleWatch(); },
    };
    const callSeller = async () => {
        const num = await revealPhone();
        const link = num ? telLink(num, phoneCc) : "";
        if (link && typeof window !== "undefined" && window.location) { try { window.location.href = link; } catch (_) {} }
    };
    const whatsappSeller = async () => {
        const num = await revealPhone();
        const link = num ? whatsappLink(num, waMsg, phoneCc) : "";
        if (link && typeof window !== "undefined" && typeof window.open === "function") { try { window.open(link, "_blank", "noopener,noreferrer"); } catch (_) {} }
    };
    const publishedAgo = (() => {
        if (!listing.created_at) return "";
        const diff = Math.max(0, (Date.now() - new Date(listing.created_at).getTime()) / 1000);
        if (!Number.isFinite(diff)) return "";
        const locale = lang === "ar" ? "ar-SA" : lang === "fr" ? "fr-FR" : lang === "tr" ? "tr-TR" : "en-US";
        const choose = diff < 60 ? [Math.floor(diff), "second"] : diff < 3600 ? [Math.floor(diff / 60), "minute"] : diff < 86400 ? [Math.floor(diff / 3600), "hour"] : diff < 2592000 ? [Math.floor(diff / 86400), "day"] : [Math.floor(diff / 2592000), "month"];
        try { return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-choose[0], choose[1]); }
        catch (_) { return ts ? ts.toLocaleDateString(lang === "ar" ? "ar" : "en") : ""; }
    })();
    const expiresRaw = safeDateTime(listing.expires_at) || safeDateTime(listing.expiry_date) || safeDateTime(listing.valid_until) || null;
    const expiresDate = expiresRaw ? new Date(expiresRaw) : null;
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
        <div data-testid="seller-info-block" className="bg-[var(--surface)] rounded-[20px] p-4 sm:p-6 border border-[var(--border)]">
            <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-4">{isSeekerListing(listing) ? tr("معلومات الباحث عن عمل") : isJobListing(listing) ? tr("معلومات جهة التوظيف") : priceInfo.isService ? tr("معلومات المعلن") : t("seller_info")}</h2>
            <div className="flex items-center gap-3 mb-4 pb-4 border-b border-[var(--border)]">
                {listing.seller && listing.seller.avatar_url ? (
                    <img src={listing.seller.avatar_url} alt={listing.seller.name || ""} width={48} height={48} decoding="async" className="w-12 h-12 rounded-full object-cover" loading="lazy" />
                ) : (
                    <div className="w-12 h-12 rounded-full bg-[var(--primary)] flex items-center justify-center text-[var(--primary-fg)] font-bold text-lg font-arabic">
                        {(listing.seller && listing.seller.name && listing.seller.name[0]) || "U"}
                    </div>
                )}
                <div className="flex-1 min-w-0">
                    <div className="font-arabic font-bold text-sm text-[var(--text)] flex items-center gap-1 flex-wrap">
                        <Link to={listing.user_id ? `/seller/${listing.user_id}` : "/"} className="hover:text-[var(--primary-text)] hover:underline">{listing.custom_fields.company_name || (listing.seller ? listing.seller.name : "")}</Link>
                        {!isDemo && listing.seller && listing.seller.verified && <BadgeCheck className="w-5 h-5 text-[var(--primary-strong)]" aria-label={tr("بائع موثّق")} />}
                        {!isDemo && <TrustBadge trust={sellerTrust} />}
                        <SellerTypeBadge sellerType={listing.seller_type || (listing.seller ? listing.seller.seller_type : "")} />
                    </div>
                    {!isDemo && sellerTrust && sellerTrust.badge === true && <div className="mt-1.5"><TrustEarnedChips trust={sellerTrust} />{!(Array.isArray(sellerTrust.earned) && sellerTrust.earned.length) && <TrustMeaning trust={sellerTrust} />}</div>}
                    <div className="text-xs text-[var(--text-muted)] font-arabic-body">
                        {t("joined")} {listing.seller && listing.seller.created_at ? new Date(listing.seller.created_at).toLocaleDateString(lang === "ar" ? "ar" : "en") : ""}
                    </div>
                    <SellerResponseTimeLine data={sellerResponseTime} />
                </div>
                {!isOwner && user && (
                    <button type="button" data-testid={`follow-seller-btn-${variant}`} onClick={toggleFollow} className={`shrink-0 text-xs font-arabic font-bold px-4 min-h-11 rounded-full transition-all ${following ? "bg-[var(--surface-elevated)] text-[var(--text)] border border-[var(--border)]" : "bg-[var(--primary)] text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]"}`}>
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
            {isDemo ? (
                <div className="space-y-2.5">
                    <DemoListingNotice listing={listing} testId={`demo-listing-notice-${variant}`} />
                    <button type="button" data-testid={variant === "desktop" ? "chat-with-seller-btn" : "chat-with-seller-btn-mobile"} onClick={startChat} className="w-full bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic">
                        <MessageCircle className="w-4 h-4" /> {isSeekerListing(listing) ? tr("تواصل") : isJobListing(listing) ? tr("تواصل مع جهة التوظيف") : t("chat_inapp")}
                    </button>
                </div>
            ) : (
            <div className="space-y-2.5">
                {(hasPhone || phone) && (
                    <>
                        <button type="button" data-testid={variant === "desktop" ? "call-link" : "call-link-mobile"} onClick={callSeller} disabled={revealBusy === true} className="w-full bg-[var(--success)] hover:opacity-90 text-[var(--on-success)] rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic disabled:opacity-60">
                            <Phone className="w-4 h-4" /> {showPhone === true && phone ? normalizePhone(phone, phoneCc) : tr("اتصال مباشر")}
                        </button>
                        {!showPhone && (
                            <button type="button" data-testid={variant === "desktop" ? "show-phone-btn" : "show-phone-btn-mobile"} onClick={() => revealPhone()} disabled={revealBusy === true} className="w-full bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/10 text-[var(--text)] rounded-xl py-2 px-4 font-bold text-xs flex items-center justify-center gap-2 font-arabic disabled:opacity-60">
                                <Eye className="w-4 h-4" /> {tr("إظهار رقم الجوال")}
                            </button>
                        )}
                        {!isOwner && (
                            <p data-testid={variant === "desktop" ? "payment-safety-warning" : "payment-safety-warning-mobile"} role="note" className="rounded-xl border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-3 py-2 text-[12px] leading-5 font-bold font-arabic text-[var(--warning)]">{tr("تنبيه أمان: شاري بيع مباشر فقط — لا تدفع عربونًا ولا تفتح روابط دفع أو أكواد QR يرسلها البائع، وقابل البائع وافحص السلعة قبل أي دفع.")}</p>
                        )}
                        <button type="button" data-testid={variant === "desktop" ? "whatsapp-link" : "whatsapp-link-mobile"} onClick={whatsappSeller} disabled={revealBusy === true} className="w-full bg-[var(--success)] text-[var(--on-success)] rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic hover:opacity-90 disabled:opacity-60">
                            <MessageCircle className="w-4 h-4" /> {t("whatsapp")}
                        </button>
                    </>
                )}
                {!isOwner && canPriceActions && modeOf(listing) === "standard" && !isReserved(listing) && (
                    <button type="button" data-testid={`make-offer-btn-${variant}`} onClick={() => { if (!user) return goLoginForAction("offer"); setOfferAmount(listing.price ? String(listing.price) : ""); setShowOffer(true); }} className="w-full bg-[var(--accent)] hover:opacity-90 text-[var(--secondary)] rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic">
                        <Tag className="w-4 h-4" /> {tr("قدم عرض سعر")}
                    </button>
                )}
                <button type="button" data-testid={variant === "desktop" ? "chat-with-seller-btn" : "chat-with-seller-btn-mobile"} onClick={startChat} className="w-full bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic">
                    <MessageCircle className="w-4 h-4" /> {isSeekerListing(listing) ? tr("تواصل") : isJobListing(listing) ? tr("تواصل مع جهة التوظيف") : t("chat_inapp")}
                </button>
                {!isOwner && !isJobListing(listing) && (
                    <button type="button" data-testid={variant === "desktop" ? "propose-viewing-btn" : "propose-viewing-btn-mobile"} onClick={() => { if (!user) return goLoginForAction("viewing"); setShowViewing(true); }} className="w-full bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/10 text-[var(--text)] rounded-xl py-2.5 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic transition-colors">
                        <CalendarClock className="w-4 h-4 text-[var(--primary-text)]" /> {tr("اقترح موعد معاينة")}
                    </button>
                )}
                {!isOwner && modeOf(listing) === "standard" && !isAuction && listing.status === "active" && !isReserved(listing) && !isJobListing(listing) && (
                    <ReserveAction listing={listing} user={user} onLogin={() => goLoginForAction("reserve")} />
                )}
                {!isOwner && modeOf(listing) === "standard" && listing.status === "active" && (
                    <BundleAction listing={listing} user={user} onLogin={() => goLoginForAction("bundle")} />
                )}
                {!isOwner && modeOf(listing) === "rental" && listing.status === "active" && (
                    <RentalAction listing={listing} user={user} onLogin={() => goLoginForAction("rental")} />
                )}
                {modeOf(listing) === "standard" && ["active", "paused", "sold"].includes(listing.status) && (
                    <DealConfirmAction listing={listing} user={user} isOwner={isOwner} onLogin={() => goLoginForAction("deal_confirm")} />
                )}
                {!isOwner && (
                    <button type="button" data-testid={variant === "desktop" ? "report-btn" : "report-btn-mobile"} onClick={() => { if (!user) { goLoginForAction("report"); return; } setReportMessage(""); setShowReport(true); }} className="w-full bg-[var(--surface-elevated)] hover:bg-[var(--danger)]/10 dark:hover:bg-[var(--danger)]/20 text-[var(--text-muted)] hover:text-[var(--danger)] rounded-xl py-2 px-4 font-bold text-xs flex items-center justify-center gap-2 font-arabic transition-colors">
                        <Flag className="w-4 h-4" /> {tr("الإبلاغ عن الإعلان")}
                    </button>
                )}
            </div>
            )}
            <div className="mt-4 bg-[var(--warning)]/10 border border-[var(--warning)]/30 rounded-2xl p-3">
                <div className="flex items-start gap-2">
                    <ShieldAlert className="w-4 h-4 text-[var(--warning)] shrink-0 mt-0.5" />
                    <div>
                        <div className="font-arabic font-bold text-xs text-[var(--text)] mb-1">{t("disclaimer_short")}</div>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body leading-relaxed">{t("disclaimer_text")}</p>
                        <div className="mt-2"><SafetyNotice compact testId="detail-safety-notice" /></div>
                        <Link to="/verify-seller" className="inline-block mt-2 text-xs font-arabic font-bold text-[var(--primary-text)] underline underline-offset-2">{t("تحقق من البائع برقم الجوال")}</Link>
                        <Link to="/safety" data-testid="detail-safety-link" className="inline-block mt-2 ms-3 text-xs font-arabic font-bold text-[var(--primary-text)] underline underline-offset-2">{tr("مركز السلامة")}</Link>
                    </div>
                </div>
            </div>
        </div>
    );

    return (
        <div className="max-w-7xl mx-auto px-[14px] sm:px-6 py-4 sm:py-6 pb-6">
            <ListingSEO listing={listing} language={lang} />

            {isOwner && (
                <div data-testid="owner-actions" className="bg-[var(--primary-tint-bg)] border border-[var(--primary)]/30 rounded-2xl p-3 mb-4 flex flex-wrap gap-2 items-center">
                    <span className="text-xs font-arabic font-bold text-[var(--text)] me-auto flex items-center gap-1">
                        <Sparkles className="w-4 h-4 text-[var(--primary-text)]" /> {tr("هذا إعلانك — تحكم به")}
                    </span>
                    <button type="button" data-testid="edit-listing-btn" onClick={handleEdit} className="min-h-11 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1">
                        <Edit3 className="w-3.5 h-3.5" /> {tr("تعديل")}
                    </button>
                    <button type="button" data-testid="republish-btn" onClick={handleRepublish} className="min-h-11 bg-[var(--success)] hover:opacity-90 text-[var(--on-success)] rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1">
                        <RefreshCw className="w-3.5 h-3.5" /> {tr("تجديد النشر")}
                    </button>
                    {listing.status === "active" && (
                        <button type="button" data-testid="upgrade-listing-detail-btn" onClick={() => setShowUpgrade(true)} className="bg-[var(--warning)] hover:bg-[var(--warning)] text-[var(--on-warning)] rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1">
                            <Sparkles className="w-3.5 h-3.5" /> {featuredState(listing).featured ? tr("إعلان مميز بالعملات المكتسبة") : tr("ترقية الإعلان بالعملات المكتسبة")}
                        </button>
                    )}
                    {featuredState(listing).featured && featuredState(listing).until && (
                        <span data-testid="listing-featured-until" className="bg-[var(--brand-black)] text-[var(--on-media)] rounded-full px-3 py-1.5 text-xs font-bold font-arabic">{coinsFill(tr("مميز حتى {date}"), { date: new Date(featuredState(listing).until).toLocaleString(lang === "ar" ? "ar-SA" : "en-US", { dateStyle: "medium", timeStyle: "short" }) })}</span>
                    )}
                    <span data-testid="free-fair-exposure" className="bg-[var(--success)]/15 text-[var(--success)] rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1"><Sparkles className="w-3.5 h-3.5" />{tr("ظهور مجاني عادل — الترتيب بالصلة والحداثة")}</span>
                    <button type="button" data-testid="pause-resume-btn" onClick={handlePauseToggle} className={`${listing.status === "paused" ? "bg-[var(--success)] text-[var(--on-success)]" : "bg-[var(--warning)]/15 text-[var(--warning)] hover:bg-[var(--warning)]/25"} rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1`}>
                        {listing.status === "paused" ? <><Play className="w-3.5 h-3.5" /> {tr("استئناف")}</> : <><Pause className="w-3.5 h-3.5" /> {tr("إيقاف مؤقت")}</>}
                    </button>
                    {!isJobListing(listing) && (
                    <button type="button" data-testid="mark-sold-btn" onClick={handleMarkSold} className="min-h-11 bg-[var(--accent)] hover:opacity-90 text-[var(--secondary)] rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" /> {tr("تم البيع")}
                    </button>
                    )}
                    <PossessionAction listing={listing} />
                    <OfferToInterestedAction listing={listing} />
                    <button type="button" data-testid="archive-listing-btn" onClick={handleArchiveToggle} className="min-h-11 bg-[var(--surface-elevated)] hover:opacity-80 text-[var(--text)] rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1">
                        {listing.status === "archived" || listing.is_archived === true ? tr("استعادة من الأرشيف") : tr("أرشفة")}
                    </button>
                    <button type="button" data-testid="copy-listing-btn" onClick={handleCopy} className="min-h-11 bg-[var(--surface-elevated)] hover:opacity-80 text-[var(--text)] rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1">
                        {tr("نسخ الإعلان")}
                    </button>
                    <button type="button" data-testid="delete-listing-btn" onClick={handleDelete} className="min-h-11 bg-[var(--danger)]/10 hover:bg-[var(--danger)]/20 text-[var(--danger)] rounded-full px-3 py-1.5 text-xs font-bold font-arabic flex items-center gap-1">
                        <Trash2 className="w-3.5 h-3.5" /> {tr("حذف")}
                    </button>
                </div>
            )}

            {isOwner && !isDemo && listing.status === "active" && !isJobListing(listing) && (
                <div className="mb-4"><PriceDropPanel listing={listing} /></div>
            )}
            {showViewing && !isDemo && (
                <ViewingProposeDialog listing={listing}
                    countryCode={listing.country_code}
                    onClose={() => setShowViewing(false)}
                    onDone={() => {
                        toast.success(tr("تم إرسال اقتراح المعاينة"));
                        nav("/viewings");
                    }} />
            )}
            {!isDemo && !isOwner && featuredState(listing).featured && (
                <div className="mb-4"><span data-testid="listing-featured-badge" title={tr("إعلان مميز بالعملات المكتسبة")} className="inline-flex items-center gap-1 bg-[var(--brand-black)] text-[var(--on-media)] rounded-full px-3 py-1.5 text-xs font-bold font-arabic"><Sparkles className="w-3.5 h-3.5" />{featuredState(listing).until ? coinsFill(tr("مميز حتى {date}"), { date: new Date(featuredState(listing).until).toLocaleDateString(lang === "ar" ? "ar-SA" : "en-US") }) : tr("إعلان مميز بالعملات المكتسبة")}</span></div>
            )}
            {showUpgrade && (
                <Suspense fallback={null}>
                    <EarnedCoinsUpgradeDialog listing={listing} onClose={() => setShowUpgrade(false)}
                        onDone={(result) => setListing((cur) => { const c = cleanListing(cur); return c ? { ...c, is_featured: true, featured_until: result.featuredUntil || c.featured_until } : cur; })} />
                </Suspense>
            )}
            {isDemo && (
                <div className="mb-4"><DemoListingNotice listing={listing} /></div>
            )}
            {statusBanner && !isOwner && (
                <div data-testid="listing-status-banner" className="mb-4 rounded-2xl border border-[var(--warning)]/60 bg-[var(--warning)]/10 text-[var(--warning)] px-4 py-3 font-arabic font-bold text-sm text-center">{statusBanner}</div>
            )}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                {/* Left/Main — unified order (4D-2): gallery, title/price,
                    quick facts, description, specs, location, seller,
                    similar, comments last. */}
                <div className="lg:col-span-2 space-y-4">
                    {/* Image gallery */}
                    <div data-testid="listing-gallery" className="bg-[var(--surface)] -mx-[14px] sm:mx-0 rounded-none sm:rounded-[20px] overflow-hidden border-y sm:border border-[var(--border)]">
                        <div className="relative aspect-[4/3] sm:aspect-[16/10] bg-[var(--surface-sunken)] cursor-zoom-in" role={images.length ? "button" : undefined} tabIndex={images.length ? 0 : undefined} aria-label={images.length ? tr("عرض كامل") : undefined} onClick={() => images.length && setShowViewer(true)} onKeyDown={(e) => { if (images.length && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setShowViewer(true); } }}>
                            {images.length ? (
                                <img src={optimizeImage(images[safeActiveImg], { w: 1024 })} srcSet={buildSrcSet(images[safeActiveImg], [480, 768, 1024, 1280])} sizes="(max-width: 1024px) 100vw, 1024px" alt={listing.title} loading="eager" fetchPriority="high" decoding="async" width={1024} height={640} className="w-full h-full object-cover" />
                            ) : (
                                <div className="w-full h-full bg-[var(--category-bg)] flex flex-col items-center justify-center gap-3 p-6 text-center">
                                    <span className="text-[var(--primary-text)]"><PremiumCategoryIcon categoryKey={listing.category} subcategoryKey={listing.subcategory} size={56} /></span>
                                    <span className="font-arabic font-black text-lg sm:text-2xl text-[var(--text)] line-clamp-3 max-w-md">{listing.title}</span>
                                    {listing.custom_fields.company_name && <span className="text-sm text-[var(--text-muted)] font-arabic-body">{listing.custom_fields.company_name}</span>}
                                </div>
                            )}
                            <div className="absolute top-3 start-3 flex items-center gap-2">
                                <button type="button" data-testid="listing-back-btn" aria-label={tr("رجوع")}
                                    onClick={(e) => { e.stopPropagation(); const idx = window.history?.state?.idx; if (typeof idx === "number" && idx > 0) nav(-1); else nav("/"); }}
                                    className="min-w-11 min-h-11 rounded-pill hover:opacity-90 bg-[var(--media-overlay)] text-[var(--on-media)] backdrop-blur inline-flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
                                    <ChevronRight className="w-5 h-5 rtl:rotate-0 ltr:rotate-180" aria-hidden="true" />
                                </button>
                                {listing.category ? <Link data-testid="listing-category-link" to={`/category/${encodeURIComponent(listing.category)}${listing.country_code ? `?country_code=${encodeURIComponent(listing.country_code)}` : ""}`} className="min-h-11 inline-flex items-center bg-[var(--media-overlay)] text-[var(--on-media)] text-xs px-2 py-1 rounded-full font-arabic backdrop-blur hover:bg-[var(--media-overlay)]">{pickName(cat) || listing.category}</Link> : <span className="bg-[var(--media-overlay)] text-[var(--on-media)] text-xs px-2 py-1 rounded-full font-arabic backdrop-blur">{pickName(cat)}</span>}
                            </div>
                            {images.length > 0 && (
                                <button type="button" data-testid="open-viewer-btn" onClick={(e) => { e.stopPropagation(); setShowViewer(true); }} className="absolute top-3 end-3 bg-[var(--media-overlay)] text-[var(--on-media)] px-3 py-1.5 rounded-full text-xs font-arabic font-bold flex items-center gap-1 backdrop-blur hover:bg-[var(--media-overlay)]">
                                    <Maximize2 className="w-3.5 h-3.5" /> {tr("عرض كامل")}
                                </button>
                            )}
                            {/* Show the real 3D viewer only when the listing has a GLB/GLTF URL. */}
                            {listing.custom_fields.model_3d_url && (
                                <button type="button" data-testid="open-model3d-btn" onClick={(e) => { e.stopPropagation(); setShow3D(true); }} className="absolute top-16 end-3 bg-[var(--primary)] text-[var(--on-primary)] px-3 py-1.5 rounded-full text-xs font-arabic font-bold flex items-center gap-1 backdrop-blur shadow-lg"><Box className="w-4 h-4" /> {tr("عرض 3D")}</button>
                            )}
                            {images.length > 0 && <div data-testid="listing-image-counter" className="absolute bottom-3 end-3 bg-[var(--media-overlay)] text-[var(--on-media)] text-[14px] px-3 py-1 rounded-full font-arabic backdrop-blur">{safeActiveImg + 1} / {images.length}</div>}
                            {images.length > 1 && (<>
                                <button type="button" data-testid="gallery-prev-btn" aria-label={tr("الصورة السابقة")} onClick={(e) => { e.stopPropagation(); setActiveImg((safeActiveImg - 1 + images.length) % images.length); }} className="absolute top-1/2 -translate-y-1/2 start-3 min-w-11 min-h-11 rounded-full bg-[var(--media-overlay)] text-[var(--on-media)] inline-flex items-center justify-center"><ChevronRight className="w-5 h-5 rtl:rotate-0 ltr:rotate-180" /></button>
                                <button type="button" data-testid="gallery-next-btn" aria-label={tr("الصورة التالية")} onClick={(e) => { e.stopPropagation(); setActiveImg((safeActiveImg + 1) % images.length); }} className="absolute top-1/2 -translate-y-1/2 end-3 min-w-11 min-h-11 rounded-full bg-[var(--media-overlay)] text-[var(--on-media)] inline-flex items-center justify-center"><ChevronLeft className="w-5 h-5 rtl:rotate-0 ltr:rotate-180" /></button>
                            </>)}
                        </div>
                        {images.length > 1 && (
                            <div className="flex gap-2 p-3 overflow-x-auto no-scrollbar">
                                {images.map((img, i) => (
                                    <button type="button" key={i} data-testid={`img-thumb-${i}`} aria-label={`${tr("صورة")} ${i + 1} / ${images.length}`} aria-current={safeActiveImg === i ? "true" : undefined} onClick={() => setActiveImg(i)} className={`shrink-0 w-16 h-16 rounded-xl overflow-hidden border-2 ${safeActiveImg === i ? "border-[var(--primary)]" : "border-transparent"}`}>
                                        <img src={optimizeImage(img, { w: 160 })} alt={listing.title || ""} loading="lazy" decoding="async" width={64} height={64} className="w-full h-full object-cover" />
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Title + price */}
                    <div className="bg-[var(--surface)] rounded-[20px] p-4 sm:p-6 border border-[var(--border)]">
                        <div className="mb-2 flex flex-wrap items-center gap-2"><ListingTypeBadge listing={listing} size="lg" /><DemoListingBadge listing={listing} /></div>
                        {/* Brief order: price, then title, then place. */}
                        <div className="mb-2" data-testid="listing-price"><PriceDisplay listing={listing} size="detail" /></div>
                        <div className="flex items-start justify-between gap-3 mb-3">
                            <h1 className="font-heading font-bold text-[26px] leading-snug text-[var(--text)] flex-1">{listing.title}</h1>
                            <div className="flex items-center gap-2 shrink-0">
                            <button type="button" data-testid="favorite-btn" onClick={toggleFav} aria-pressed={fav} className={`min-w-11 min-h-11 rounded-full flex items-center justify-center transition-colors ${fav ? "bg-[var(--danger)]/10 text-[var(--notify)]" : "bg-[var(--surface-sunken)] text-[var(--text-muted)]"}`} aria-label={tr("حفظ في المفضلة")} title={tr("حفظ في المفضلة")}><Heart className={`w-5 h-5 ${fav ? "fill-current" : ""}`} /></button>
                            <button type="button" data-testid="compare-btn" aria-pressed={compareList.includes(listing.id)}
                                onClick={() => { const r = toggleCompareId(listing.id); setCompareList(r.ids); if (r.full) toast.error(tr("يمكنك مقارنة 4 إعلانات كحد أقصى")); }}
                                className={`min-h-11 px-3 rounded-full flex items-center gap-1 text-[14px] font-arabic font-bold transition-colors ${compareList.includes(listing.id) ? "bg-[var(--primary)] text-[var(--on-primary)]" : "bg-[var(--surface-elevated)] text-[var(--text-muted)]"}`}
                                aria-label={tr("أضف للمقارنة")} title={tr("أضف للمقارنة")}>
                                <Scale className="w-4 h-4" />{compareList.length}/4
                            </button>
                            <button type="button" data-testid="share-btn" onClick={async () => {
                                if (!claimAction("share")) return;
                                const origin = typeof window !== "undefined" && window.location ? safeUrl(window.location.origin) : "";
                                // Canonical share URL is the SINGULAR
                                // /{cc}/listing/{id}: the plural
                                // /{cc}/listings/{slug} form matches no
                                // SPA route and no Worker section, so
                                // every shared link returned 404 for humans,
                                // and the SPA listing API is id-keyed.
                                // Server share-pack URLs are normalized
                                // to the same form below.
                                const cc = safeCountry(listing.country_code).toLowerCase();
                                let url = cc
                                    ? `${origin}/${cc}/listing/${listing.id}`
                                    : (origin ? `${origin}/listing/${listing.id}` : `/listing/${listing.id}`);
                                const normalizeShareUrl = (raw) => {
                                    if (!raw || !origin) return "";
                                    try {
                                        const parsed = new URL(raw, origin);
                                        if (parsed.origin !== origin) return "";
                                        if (/^\/(?:[a-z][a-z]\/)?listings?\/[^/]+$/.test(parsed.pathname)) {
                                            parsed.pathname = cc
                                                ? `/${cc}/listing/${listing.id}`
                                                : `/listing/${listing.id}`;
                                        }
                                        return parsed.href;
                                    } catch (_) { return ""; }
                                };
                                try {
                                    const pack = await api.get(`/listings/${listing.id}/share-pack`, { params: listing.country_code ? { country_code: listing.country_code } : {} });
                                    const packUrl = normalizeShareUrl(safeUrl(isObj(pack.data) ? (pack.data.canonical_url || pack.data.url) : ""));
                                    if (packUrl) url = packUrl;
                                } catch (_) { /* canonical fallback above stands */ }
                                try {
                                    const clientShareId = (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : "") || `share_${Date.now()}_${Math.random().toString(36).slice(2)}`;
                                    const { data } = await api.post(`/listings/${listing.id}/shares`, { client_share_id: clientShareId, channel: typeof navigator !== "undefined" && navigator.share ? "native" : "copy" });
                                    const sharedUrl = normalizeShareUrl(safeUrl(isObj(data) ? (data.canonical_url || data.url) : ""));
                                    if (sharedUrl) url = sharedUrl;
                                    const shareId = safeId(isObj(data?.share) ? data.share.id : "");
                                    if (shareId && origin) { const parsed = new URL(url, origin); parsed.searchParams.set("share", shareId); url = parsed.href; }
                                } catch (_) { /* Guests keep the canonical public link; no reward is claimed. */ }
                                const shareData = { title: listing.title, text: `${listing.title} - ${tr("شاري")}`, url };
                                try {
                                    if (typeof navigator !== "undefined" && navigator.share) {
                                        await navigator.share(shareData);
                                    } else if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
                                        await navigator.clipboard.writeText(url);
                                        toast.success(tr("تم نسخ رابط الإعلان"));
                                    } else {
                                        // No share sheet and no clipboard
                                        // (old/insecure browser): never a
                                        // silent dead button.
                                        toast.error(tr("تعذر تنفيذ الإجراء"));
                                    }
                                } catch (e) { if (e?.name !== "AbortError") toast.error(tr("تعذر تنفيذ الإجراء")); }
                                finally { releaseAction("share"); }
                            }} className="px-3 min-h-11 rounded-full bg-[var(--surface-sunken)] flex items-center justify-center gap-2 text-[var(--text-muted)] font-arabic-body text-sm font-bold whitespace-nowrap" title={tr("مشاركة الإعلان")}><Share2 className="w-4 h-4" /><span>{tr("مشاركة الإعلان")}</span></button>
                            </div>
                        </div>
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
                            {listing.city && listing.category ? <Link data-testid="listing-city-link" to={`/category/${encodeURIComponent(listing.category)}?city=${encodeURIComponent(listing.city)}${listing.country_code ? `&country_code=${encodeURIComponent(listing.country_code)}` : ""}`} className="flex items-center gap-1 hover:text-[var(--primary-text)] hover:underline"><MapPin className="w-4 h-4" /> {listing.city}{listing.district ? ` - ${listing.district}` : ""}</Link> : <span className="flex items-center gap-1"><MapPin className="w-4 h-4" /> {listing.city}{listing.district ? ` - ${listing.district}` : ""}</span>}
                            {publishedAgo && <span className="flex items-center gap-1"><Calendar className="w-4 h-4" /> {tr("نُشر")} {publishedAgo}</span>}
                            {expiresDate && <span className="flex items-center gap-1"><CalendarClock className="w-4 h-4" /> {tr("ينتهي في")} {expiresDate.toLocaleDateString(lang === "ar" ? "ar" : "en")}</span>}
                            <span className="flex items-center gap-1"><Eye className="w-4 h-4" /> <AnimatedNumber value={listing.views || 0} eager locales={animatedNumberLocales(lang)} /> {tr("مشاهدة")}</span>
                            {listing.confirmed_available_at && <ConfirmedAvailableBadge at={listing.confirmed_available_at} />}
                        </div>
                    </div>

                    {/* Decision numbers (batch 2): down/installment/term + total,
                        over/paid on takeover; flags never hidden. */}
                    <GiveawayBadge listing={listing} />
                    <CardStatsLine listing={listing} />
                    <DecisionNumbers numbers={listing.decision_numbers} currency={priceInfo.currency} countryCode={listing.country_code} />
                    <MeetupChecklist listing={listing} />

                    {/* Auction inside the page (4D-4): bid without leaving */}
                    {isAuction && isDemo && (
                        <DemoListingNotice listing={listing} testId="demo-listing-notice-auction" />
                    )}
                    {isAuction && !isDemo && (
                        <AuctionPanel listing={listing} user={user} isOwner={isOwner}
                            initialAmount={cleanResumeAmount(new URLSearchParams(location.search).get("amount"))}
                            onLogin={(amount, action) => goLoginForAction(action || "bid", { amount })} />
                    )}
                    {isOwner && !isDemo && !isAuction && listing.status === "active" && !isJobListing(listing) && (
                        <CreateAuctionPanel listing={listing} />
                    )}
                    {isAuction && !isDemo && (
                        <AuctionRoomPanel listing={listing} user={user} isOwner={isOwner} onLogin={(amount, action) => goLoginForAction(action || "bid", { amount })} />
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
                    {listing.description.trim() && (
                        <div className="bg-[var(--surface)] rounded-[20px] p-4 sm:p-6 border border-[var(--border)]">
                            <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-3">{tr("الوصف")}</h2>
                            <p className={`text-sm sm:text-base text-[var(--text)] font-arabic-body whitespace-pre-wrap leading-relaxed ${!descExpanded && listing.description.length > 420 ? "line-clamp-4" : ""}`}>{listing.description}</p>
                            {listing.description.length > 420 && (
                                <button type="button" data-testid="description-toggle" onClick={() => setDescExpanded((v) => !v)} className="mt-2 text-sm font-arabic font-bold text-[var(--primary-text)] hover:underline">
                                    {descExpanded ? tr("عرض أقل") : tr("عرض المزيد")}
                                </button>
                            )}
                        </div>
                    )}

                    {/* Price history: self-hiding unless >= 2 recorded
                        prices; jobs carry salary, not a price series. */}
                    {!isJobListing(listing) && (
                        <Suspense fallback={null}>
                            <PriceHistoryPanel listingId={listing.id} />
                        </Suspense>
                    )}

                    {isJobListing(listing) && (
                        <JobDetailSections listing={listing} category={cat}
                            onApply={() => { if (!user) return goLoginForAction("apply"); setShowApply(true); }} />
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
                        <div className="bg-[var(--surface)] rounded-[20px] p-4 sm:p-6 border border-[var(--border)]">
                            <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-3">{tr("الفيديو")}</h2>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                {videos.map((v, i) => (
                                    <video key={i} src={v} controls preload="metadata" aria-label={tr("فيديو")} className="w-full rounded-2xl bg-[var(--brand-black)] aspect-video"><track kind="captions" src={captionTrackSrc(listing.video_captions?.[i], i === 0 ? listing.captions_url : null)} srcLang="ar" label={tr("العربية")} default /></video>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Map */}
                    {listing.lat && listing.lng && (
                        <div className="bg-[var(--surface)] rounded-3xl overflow-hidden border border-[var(--border)]">
                            <div className="flex items-center justify-between p-4 sm:p-6 pb-0">
                                <h2 className="font-arabic font-bold text-lg text-[var(--text)] flex items-center gap-2"><MapPin className="w-4 h-4 text-[var(--primary-text)]" /> {t("location_on_map")}</h2>
                                <a data-testid="open-in-maps" href={`https://www.google.com/maps/dir/?api=1&destination=${listing.lat},${listing.lng}`} target="_blank" rel="noopener noreferrer" className="min-h-11 bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-3 py-1.5 text-xs font-arabic font-bold flex items-center gap-1">
                                    <Compass className="w-4 h-4" /> {tr("الاتجاهات")}
                                </a>
                            </div>
                            <div className="h-72 mt-4">
                                <Suspense fallback={<div className="w-full h-full" aria-busy="true" />}>
                                    <MapCanvas singlePin scrollWheelZoom={false}
                                        center={[listing.lat, listing.lng]} zoom={14}
                                        items={[{ id: listing.id, title: listing.title, lat: listing.lat, lng: listing.lng, price: listing.price, currency_code: listing.currency_code || listing.currency, city: listing.city, category: listing.category, is_demo: listing.is_demo }]} />
                                </Suspense>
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
                        <div className="bg-[var(--surface)] rounded-[20px] p-4 sm:p-6 border border-[var(--border)]">
                            <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-4 flex items-center gap-2">
                                <Sparkles className="w-4 h-4 text-[var(--accent-text)]" /> {t("similar_listings")}
                                <span className="text-xs font-arabic-body text-[var(--text-muted)]">{tr("الأقرب إليك أولاً")}</span>
                            </h2>
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                {similar.map((s) => {
                                    const reason = firstReasonLabel(s, tr, "similar_reasons");
                                    const km = typeof s.distance_km === "number" && s.distance_km >= 0
                                        ? ` · ${s.distance_km} ${tr("كم")}` : "";
                                    return (
                                        <div key={s.id}>
                                            <ListingCard listing={s} compact />
                                            {(reason || km) && <p data-testid="similar-reason" className="mt-1 text-[12px] font-arabic-body text-[var(--text-muted)]">{reason}{km}</p>}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {!isOwner && listing.category === "cars" && listing.status === "active" && (
                        <TradeInPanel listing={listing} user={user}
                            onLogin={() => goLoginForAction("contact")} />
                    )}
                    {/* Public Replies (moderated Q&A) before comments */}
                    <PublicReplies listing={listing} />
                    {/* Seller ratings (backend needs this listing context) */}
                    <SellerRatings listing={listing} />
                    {/* Public comments */}
                    <div className="bg-[var(--surface)] rounded-[20px] p-4 sm:p-6 border border-[var(--border)]">
                        <div className="flex items-center justify-between mb-4"><h2 className="font-arabic font-bold text-lg text-[var(--text)]">{tr("التعليقات")}</h2><span className="text-xs text-[var(--text-muted)] font-latin">{Number.isInteger(commentsTotal) ? commentsTotal : comments.length}</span></div>
                        {user ? (<><form onSubmit={submitComment} className="space-y-2 mb-4">{safeReplyTo && <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--primary)]/10 px-3 py-2 text-xs font-arabic"><span className="truncate">{tr("رد على")}: {safeReplyTo.author.name || tr("مستخدم")}</span><button type="button" onClick={() => setReplyTo(null)} className="text-[var(--primary-text)] font-bold">{tr("إلغاء")}</button></div>}<div className="flex gap-2"><input aria-label={tr("اكتب تعليقًا")} data-testid="listing-comment-input" value={safeCommentText} onChange={(e) => setCommentText(safeStr(e.target.value, 1000))} maxLength={1000} placeholder={safeReplyTo ? tr("اكتب ردك...") : tr("اكتب تعليقًا عامًا...")} className="flex-1 min-w-0 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" /><button type="submit" data-testid="listing-comment-submit" disabled={commentBusy === true || !safeCommentText.trim()} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 font-arabic font-bold text-xs disabled:opacity-50">{commentBusy === true ? tr("جارٍ النشر...") : tr("نشر")}</button></div></form>{safeStr(commentError, 300) && <div className="mb-3 text-xs text-[var(--danger)] font-arabic-body flex justify-between gap-2"><span>{safeStr(commentError, 300)}</span><button type="button" onClick={refreshComments} className="underline font-bold">{tr("إعادة المحاولة")}</button></div>}</>) : <button type="button" onClick={() => goLoginForAction("comment")} className="w-full mb-4 rounded-xl py-2.5 bg-[var(--surface-elevated)] text-[var(--primary-text)] font-arabic font-bold text-sm">{tr("سجل الدخول لكتابة تعليق")}</button>}
                        {comments.length === 0 ? <p className="text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد تعليقات بعد")}</p> : <div className="space-y-3">{comments.map((comment) => {
                            const parent = comment.parent_id ? comments.find((c) => c.id === comment.parent_id) : null;
                            return <div key={comment.id} id={`comment-${comment.id}`} className={`rounded-2xl bg-[var(--surface-elevated)] p-3 ${comment.parent_id ? "ms-4 border-s-2 border-[var(--primary)]/30" : ""} ${safeId(new URLSearchParams(location.search).get("comment")) === comment.id ? "ring-2 ring-[var(--primary)]" : ""}`}>{comment.parent_id && <p className="text-[12px] text-[var(--text-muted)] font-arabic mb-1">{tr("رد على")} {parent ? (parent.author.name || tr("مستخدم")) : tr("تعليق سابق")}</p>}<CommentCard comment={comment} user={user} lang={lang} tr={tr} onReply={(c) => setReplyTo(cleanComment(c))} onDelete={deleteComment} onReport={reportComment} onModerate={moderateComment} /></div>;
                        })}</div>}
                        {Number.isInteger(commentsTotal) && comments.length < commentsTotal && (
                            <button type="button" data-testid="comments-load-more" onClick={loadMoreComments} disabled={commentsBusy} className="mt-4 w-full rounded-xl py-2.5 bg-[var(--surface-elevated)] text-[var(--primary-text)] font-arabic font-bold text-sm disabled:opacity-50">
                                {commentsBusy ? tr("جارٍ التحميل...") : `${tr("تحميل المزيد من التعليقات")} (${comments.length}/${commentsTotal})`}
                            </button>
                        )}
                    </div>

                </div>

            </div>

            <ReportDialog open={showReport} title={tr("الإبلاغ عن الإعلان")}
                contextPreview={listing.title || ""}
                initialReason={safeReportReason}
                onClose={() => setShowReport(false)}
                onSubmit={submitReport} />
            <ReportDialog open={!!reportCommentId} title={tr("إبلاغ عن تعليق")}
                contextPreview={(comments.find((c) => c.id === reportCommentId) || {}).text || ""}
                initialReason="offensive"
                onClose={() => setReportCommentId(null)}
                onSubmit={async (reason, details) => {
                    const cid = safeId(reportCommentId);
                    if (!cid) throw new Error("comment_id_missing");
                    try {
                        await api.post(`/listing-comments/${cid}/report`, { reason, details });
                        toast.success(tr("تم استلام بلاغك"));
                    } catch (e) {
                        setCommentError(errorDetail(e, tr("تعذر إرسال البلاغ")));
                        throw e;
                    }
                }} />
            {showOffer && !isDemo && (
                <div ref={offerTrapRef} className="fixed inset-0 z-[70] bg-[var(--media-overlay)] backdrop-blur-sm flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={tr("قدم عرض سعر")}>
                    <form onSubmit={submitOffer} className="w-full max-w-md max-h-[92dvh] overflow-y-auto bg-[var(--surface)] rounded-3xl border border-[var(--border)] shadow-2xl p-5 font-arabic">
                        <div className="flex items-center justify-between mb-4">
                            <div><h2 className="font-bold text-lg text-[var(--text)]">{tr("قدم عرض سعر")}</h2><p className="text-xs text-[var(--text-muted)] mt-1">{listing.title}</p></div>
                            <button type="button" onClick={() => setShowOffer(false)} className="text-[var(--text-muted)] text-xl min-h-11 min-w-11 inline-flex items-center justify-center rounded-full hover:bg-[var(--surface-elevated)]" aria-label={tr("إغلاق")}>×</button>
                        </div>
                        <label className="block text-xs font-bold text-[var(--text)] mb-1">{tr("قيمة العرض")}</label>
                        <input aria-label={tr("قيمة العرض")} ref={offerAmountRef} required type="number" inputMode="decimal" min="1" step="0.01" value={safeOfferAmount} onChange={(e) => setOfferAmount(strictPrice(e.target.value))} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-3 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] mb-3" placeholder={listing.price ? String(listing.price) : "0"} />
                        <label className="block text-xs font-bold text-[var(--text)] mb-1">{tr("رسالة اختيارية")}</label>
                        <textarea aria-label={tr("اكتب رسالة للبائع...")} rows={3} value={safeOfferMessage} onChange={(e) => setOfferMessage(safeStr(e.target.value, 1000))} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-3 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] mb-4" placeholder={tr("اكتب رسالة للبائع...")} />
                        <button type="submit" disabled={offerSaving === true} className="w-full bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl py-3 font-black disabled:opacity-60">{offerSaving === true ? tr("جارٍ الإرسال...") : tr("إرسال العرض")}</button>
                    </form>
                </div>
            )}
            {showApply && !isDemo && <ApplyModal listing={listing} onClose={() => setShowApply(false)} />}
            {showViewer && <ImageViewer images={images} initialIndex={safeActiveImg} alt={listing.title || ""} onClose={() => setShowViewer(false)} />}
            {show3D && <Model3DViewer src={listing.custom_fields.model_3d_url} onClose={() => setShow3D(false)} />}

            {/* Sticky bottom CTA bar — fills the space left by the hidden
                BottomNav. Auctions show "مزايدة الآن", regular listings show
                "تواصل مع البائع". Hidden for the owner of the listing. */}
            {isDemo && !keyboardOpen ? (
                <div data-testid="listing-sticky-cta" className="fixed inset-x-0 bottom-0 z-40 bg-[var(--surface)]/96 backdrop-blur-md border-t border-[var(--border)] shadow-lg">
                    <div className="max-w-7xl mx-auto px-[14px] py-3 flex items-stretch gap-2" style={{ paddingBottom: "calc(var(--safe-bottom) + 12px)" }}>
                        <span className="hidden sm:inline-flex items-center"><DemoListingBadge listing={listing} /></span>
                        <button type="button" data-testid="listing-sticky-contact-btn" onClick={startChat} className="flex-1 flex items-center justify-center gap-2 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] min-h-12 py-3 rounded-full font-arabic font-bold text-[16px] shadow-lg shadow-[var(--primary)]/40 transition-all"><MessageCircle className="w-5 h-5" /> {tr("تواصل مع البائع")}</button>
                        <Link to="/post" data-testid="demo-sticky-post-btn" className="flex-1 flex items-center justify-center gap-2 bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/10 text-[var(--text)] min-h-12 py-3 rounded-full font-arabic font-bold text-[16px] transition-all">{tr("انشر إعلانك مجاناً")}</Link>
                    </div>
                </div>
            ) : !isOwner && listing.seller && listing.seller.id && !keyboardOpen && (
                <div data-testid="listing-sticky-cta" className="fixed inset-x-0 bottom-0 z-40 bg-[var(--surface)]/96 backdrop-blur-md border-t border-[var(--border)] shadow-lg">
                    <div className="max-w-7xl mx-auto px-[14px] py-3 flex items-stretch gap-2" style={{ paddingBottom: "calc(var(--safe-bottom) + 12px)" }}>
                        <button type="button" data-testid="listing-sticky-favorite-btn" onClick={toggleFav} aria-pressed={fav} aria-label={tr("حفظ في المفضلة")} title={tr("حفظ في المفضلة")} className={`shrink-0 w-12 rounded-full min-h-12 flex items-center justify-center border transition-colors ${fav ? "bg-[var(--danger)]/10 text-[var(--notify)] border-[var(--danger)]/40" : "bg-[var(--surface-sunken)] text-[var(--text-muted)] border-[var(--border)]"}`}>
                            <Heart className={`w-5 h-5 ${fav ? "fill-current" : ""}`} />
                        </button>
                        {(hasPhone || phone) && !isAuction && (
                            <button type="button" data-testid="listing-sticky-call-btn" onClick={callSeller} disabled={revealBusy === true} aria-label={tr("اتصال مباشر")} title={tr("اتصال مباشر")} className="shrink-0 min-h-12 px-4 rounded-full flex items-center justify-center gap-1.5 bg-[var(--success)] text-[var(--on-success)] font-arabic font-bold text-sm disabled:opacity-60">
                                <Phone className="w-5 h-5" /><span className="hidden min-[400px]:inline">{tr("اتصال مباشر")}</span>
                            </button>
                        )}
                        {(hasPhone || phone) && !isAuction && (
                            <button type="button" data-testid="listing-sticky-whatsapp-btn" onClick={whatsappSeller} disabled={revealBusy === true} aria-label={t("whatsapp")} title={t("whatsapp")} className="shrink-0 w-12 min-h-12 rounded-full flex items-center justify-center bg-[var(--success)] text-[var(--on-success)] disabled:opacity-60">
                                <MessageCircle className="w-5 h-5" />
                            </button>
                        )}
                        {isJobListing(listing) && !isSeekerListing(listing) ? (
                            <button type="button"
                                data-testid="listing-sticky-apply-btn"
                                onClick={() => { if (!user) { goLoginForAction("apply"); return; } setShowApply(true); }}
                                className="flex-1 flex items-center justify-center gap-2 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] min-h-12 py-3 rounded-full font-arabic font-bold text-[16px] shadow-lg shadow-[var(--primary)]/40 transition-all"
                            >
                                <Send className="w-5 h-5" /> {tr("قدّم الآن")}
                            </button>
                        ) : isAuction ? (
                            <button type="button"
                                data-testid="listing-sticky-bid-btn"
                                onClick={() => document.getElementById("auction-panel")?.scrollIntoView({ behavior: "smooth", block: "center" })}
                                className="flex-1 flex items-center justify-center gap-2 bg-[var(--accent)] hover:opacity-95 text-[var(--on-lime)] min-h-12 py-3 rounded-full font-arabic font-bold text-[16px] shadow-lg shadow-[var(--accent)]/40 transition-all"
                            >
                                <Gavel className="w-5 h-5" /> {tr("مزايدة الآن")}
                            </button>
                        ) : (
                            <button type="button"
                                data-testid="listing-sticky-contact-btn"
                                onClick={startChat}
                                className="flex-1 flex items-center justify-center gap-2 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] min-h-12 py-3 rounded-full font-arabic font-bold text-[16px] shadow-lg shadow-[var(--primary)]/40 transition-all"
                            >
                                <MessageCircle className="w-5 h-5" /> {priceInfo.isService ? tr("تواصل") : (isSeekerListing(listing) ? tr("تواصل") : tr("تواصل مع البائع"))}
                            </button>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}


function CommentCard(props) {
    const comment = cleanComment(isObj(props) ? props.comment : null);
    const user = cleanUser(isObj(props) ? props.user : null);
    const lang = safeLang(isObj(props) ? props.lang : "");
    const tr = isObj(props) && typeof props.tr === "function" ? props.tr : ((v) => safeStr(v, 500));
    const onReply = isObj(props) && typeof props.onReply === "function" ? props.onReply : () => {};
    const onDelete = isObj(props) && typeof props.onDelete === "function" ? props.onDelete : () => {};
    const onReport = isObj(props) && typeof props.onReport === "function" ? props.onReport : () => {};
    const onModerate = isObj(props) && typeof props.onModerate === "function" ? props.onModerate : () => {};
    const isStaff = user?.role === "admin" || user?.role === "moderator";
    if (!comment) return null;
    const mine = !!(user && user.id && comment.user_id && user.id === comment.user_id);
    return <div className="group"><div className="flex items-center gap-2 mb-1"><span className="font-arabic font-bold text-xs text-[var(--text)]">{comment.author.name || tr("مستخدم")}</span>{comment.author.verified && <CheckCircle2 className="w-3.5 h-3.5 text-[var(--primary-text)]" />}<span className="text-xs text-[var(--text-muted)] font-latin ms-auto">{comment.created_at ? new Date(comment.created_at).toLocaleDateString(lang === "ar" ? "ar" : "en") : ""}</span></div><p className="text-sm text-[var(--text)] font-arabic-body whitespace-pre-wrap">{comment.text}</p>{user && <div className="mt-2 flex gap-3 text-xs font-arabic"><button type="button" onClick={() => onReply(comment)} className="inline-flex items-center gap-1 text-[var(--primary-text)]"><Reply className="w-3.5 h-3.5" />{tr("رد")}</button>{mine ? <button type="button" onClick={() => onDelete(comment.id)} className="inline-flex items-center gap-1 text-[var(--danger)]"><Trash2 className="w-3.5 h-3.5" />{tr("حذف")}</button> : <button type="button" onClick={() => onReport(comment.id)} className="inline-flex items-center gap-1 text-[var(--text-muted)]"><Flag className="w-3.5 h-3.5" />{tr("إبلاغ")}</button>}{isStaff && <><button type="button" onClick={() => onModerate(comment.id, "approve")} className="inline-flex items-center gap-1 text-[var(--success)]">{tr("اعتماد")}</button><button type="button" onClick={() => onModerate(comment.id, "hide")} className="inline-flex items-center gap-1 text-[var(--warning)]">{tr("إخفاء")}</button><button type="button" onClick={() => onModerate(comment.id, "unhide")} className="inline-flex items-center gap-1 text-[var(--primary-text)]">{tr("إظهار")}</button></>}</div>}</div>;
}

