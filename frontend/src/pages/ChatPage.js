import { useEffect, useState, useRef, useCallback, useMemo } from "react";
import { useSearchParams as rawUseSearchParams, Link } from "react-router-dom";
import api, { API_BASE } from "@/lib/api";
import {
    Send, ChevronRight, MessageCircle, Image as ImageIcon, Mic, X, Square,
    MapPin, Languages, Check, CheckCheck, ChevronDown, Radio, Reply, Phone, Trash2, CalendarClock,
    Pin, Archive, BellOff, Star, Pencil, Search, Shield, Forward, Video, FileText, Plus,
} from "lucide-react";
import { useAuth as rawUseAuth } from "@/contexts/AuthContext";
import { useI18n as rawUseI18n, tr as rawTr } from "@/contexts/I18nContext";
import ImageViewer from "@/components/ImageViewer";
import VoiceCallModal from "@/components/VoiceCallModal";
import { BlockStatusBanner, BlockToggleButton, ReportUserButton } from "@/components/account/AccountPanels";
import ReportDialog from "@/components/ReportDialog";
import ChatSafetyBanner, { ChatSafetyNote, ChatBlockedNotice, parseChatBlocked as rawParseChatBlocked } from "@/components/ChatSafetyBanner";
import SafetyNotice from "@/components/SafetyNotice";
import { Skeleton, ErrorState } from "@/components/ui";
import { ViewingProposeDialog } from "@/components/listings/TrustBits";
import { useChatSocket as rawUseChatSocket } from "@/lib/useChatSocket";
import {
    CHAT_TEXT_MAX, normalizeConversation, openConversationBody,
    parseOpenConversation, maxSeq, receiptsBody, applyReceipts,
    liveLocationBody, parseLiveShareCreated, parseLiveShare,
} from "@/lib/chatContract";
import { useCountry as rawUseCountry } from "@/contexts/CountryContext";
import { captionTrackSrc } from "@/lib/captions";
import { createScreenQueue as rawCreateScreenQueue } from "@/lib/chatQueueWiring";
import { guestGate as rawGuestGate, createPendingAction as rawCreatePendingAction } from "@/lib/guestGate";
import { compressImageFile as rawCompressImageFile } from "@/lib/mediaCompression";
import { uploadSignedFile } from "@/lib/signedUpload";
import { enqueueSyncTask } from "@/lib/syncWiring";
import { putMediaBlob } from "@/lib/mediaBlobStore";
import { makeIdempotencyKey } from "@/lib/syncEngine";
import { playNotificationSound as rawPlayNotificationSound } from "@/lib/notificationSound";
import "@/styles/chat.css";
import { toast } from "sonner";
import { confirmDialog as rawConfirmDialog, promptDialog as rawPromptDialog } from "@/lib/appDialog";
import { nextVoiceRate } from "@/lib/callQuality";
import useFocusTrap from "@/hooks/useFocusTrap";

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
function cleanImages(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, 20)) { const u = safeUrl(it); if (u && !seen.has(u)) { seen.add(u); out.push(u); if (out.length >= 10) break; } } return out; }
function cleanSeller(raw) { if (!isObj(raw)) return null; const out = safeDeep(raw) || {}; try { out.id = safeId(raw.id); } catch (_) { out.id = null; } try { out.name = safeStr(raw.name, 200); } catch (_) { out.name = ""; } try { out.avatar_url = safeUrl(raw.avatar_url); } catch (_) { out.avatar_url = ""; } try { out.verified = raw.verified === true; } catch (_) { out.verified = false; } try { out.has_phone = raw.has_phone === true; } catch (_) { out.has_phone = false; } try { out.phone_reveal_available = raw.phone_reveal_available === true; } catch (_) { out.phone_reveal_available = false; } try { out.phone_full = safePhone(raw.phone_full); } catch (_) { out.phone_full = ""; } try { out.country_code = safeCountry(raw.country_code); } catch (_) { out.country_code = ""; } try { out.seller_type = safeKey(raw.seller_type); } catch (_) { out.seller_type = ""; } try { if ("created_at" in raw) out.created_at = safeDateTime(raw.created_at); } catch (_) { out.created_at = null; } return out; }
function cleanListing(raw) { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null; const out = safeDeep(raw) || {}; out.id = id; try { out.slug = safeKey(raw.slug); } catch (_) { out.slug = ""; } try { out.title = safeStr(raw.title, 500); } catch (_) { out.title = ""; } try { out.description = safeStr(raw.description, 10000); } catch (_) { out.description = ""; } try { out.city = safeStr(raw.city, 100); } catch (_) { out.city = ""; } try { out.district = safeStr(raw.district, 100); } catch (_) { out.district = ""; } try { out.category = safeKey(raw.category); } catch (_) { out.category = ""; } try { out.subcategory = safeKey(raw.subcategory); } catch (_) { out.subcategory = ""; } try { out.status = safeKey(raw.status); } catch (_) { out.status = ""; } try { out.listing_format = safeKey(raw.listing_format); } catch (_) { out.listing_format = ""; } try { out.seller_type = safeKey(raw.seller_type); } catch (_) { out.seller_type = ""; } try { out.country_code = safeCountry(raw.country_code); } catch (_) { out.country_code = ""; } try { out.currency = safeCurrency(raw.currency); } catch (_) { out.currency = ""; } try { out.currency_code = safeCurrency(raw.currency_code); } catch (_) { out.currency_code = ""; } try { out.user_id = safeId(raw.user_id); } catch (_) { out.user_id = null; } try { if ("price" in raw) out.price = safeNum(raw.price); } catch (_) { delete out.price; } try { out.images = cleanImages(raw.images); } catch (_) { out.images = []; } try { out.videos = cleanImages(raw.videos); } catch (_) { out.videos = []; } try { out.lat = safeLat(raw.lat); } catch (_) { out.lat = null; } try { out.lng = safeLng(raw.lng); } catch (_) { out.lng = null; } try { out.views = safeInt(raw.views); } catch (_) { out.views = 0; } try { out.is_auction = raw.is_auction === true; } catch (_) { out.is_auction = false; } try { out.show_phone = raw.show_phone !== false; } catch (_) { out.show_phone = true; } try { out.contact_phone = safePhone(raw.contact_phone); } catch (_) { out.contact_phone = ""; } try { out.seller = cleanSeller(raw.seller); } catch (_) { out.seller = null; } try { const cf = isObj(raw.custom_fields) ? (safeDeep(raw.custom_fields) || {}) : {}; if ("model_3d_url" in cf) cf.model_3d_url = safeUrl(raw.custom_fields.model_3d_url); if ("company_name" in cf) cf.company_name = safeStr(raw.custom_fields.company_name, 200); out.custom_fields = cf; } catch (_) { out.custom_fields = {}; } try { if ("created_at" in raw) out.created_at = safeDateTime(raw.created_at); } catch (_) { out.created_at = null; } try { if ("expires_at" in raw) out.expires_at = safeDateTime(raw.expires_at); } catch (_) { out.expires_at = null; } try { if ("confirmed_available_at" in raw) out.confirmed_available_at = safeDateTime(raw.confirmed_available_at); } catch (_) { out.confirmed_available_at = null; } return out; }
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

function useSearchParams() { let pair = null; try { pair = rawUseSearchParams(); } catch (_) {} const rawParams = Array.isArray(pair) ? pair[0] : null;
  const params = { get: (k) => { try { const v = rawParams && typeof rawParams.get === "function" ? rawParams.get(k) : null; return typeof v === "string" ? safeStr(v, 500) : null; } catch (_) { return null; } } };
  return [params, () => {}]; }
async function confirmDialog(msg) { try { return (await rawConfirmDialog(safeStr(msg, 1000))) === true; } catch (_) { return false; } }
async function promptDialog(msg, initial) { try { const r = await rawPromptDialog(safeStr(msg, 1000), safeStr(initial, 200)); return typeof r === "string" ? safeStr(r, 1000) : null; } catch (_) { return null; } }
function parseChatBlocked(e) { let r = null; try { r = rawParseChatBlocked(e); } catch (_) { return { generic: true }; } if (!r) return null; if (isObj(r)) return safeDeep(r) || { generic: true }; return { message: safeStr(r, 500) }; }
function guestGate(action, user, ctx) { const act = action === "contact" ? "contact" : "contact"; const cleanCtx = { listingId: safeId(ctx && ctx.listingId) }; let r = {}; try { const v = rawGuestGate(act, cleanUser(user), cleanCtx); if (isObj(v)) r = v; } catch (_) {} return { requiresAuth: r.requiresAuth === true || !user, returnTo: safeInternalPath(r.returnTo) || "/login" }; }
function createPendingAction(action, ctx) { try { const r = rawCreatePendingAction("contact", { listingId: safeId(ctx && ctx.listingId) }); return isObj(r) ? safeDeep(r) : null; } catch (_) { return null; } }
async function compressImageFile(file) { try { const r = await rawCompressImageFile(file); return isObj(r) ? r : { file: null }; } catch (_) { return { file: null }; } }
function playNotificationSound() { try { rawPlayNotificationSound(); } catch (_) {} }
function safeMsgId(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : ""; return /^(tmp_|live_)?[A-Za-z0-9_-]{1,80}$/.test(s) && !s.includes("__proto__") ? s : null; } catch (_) { return null; } }
function safeConvoId(v) { try { const s = typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,128}$/.test(s) && s !== "__proto__" && s !== "constructor" ? s : null; } catch (_) { return null; } }
function cleanLocation(raw) { if (!isObj(raw)) return null; const lat = safeLat(raw.lat), lng = safeLng(raw.lng); if (lat == null || lng == null) return null; return { lat, lng, live_share_id: safeId(raw.live_share_id), expires_at: safeDateTime(raw.expires_at) }; }
function cleanReactions(raw) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 20)) { const key = safeStr(k, 16); if (!key || key === "__proto__") continue; const users = Array.isArray(raw[k]) ? raw[k].slice(0, 100).map(safeId).filter(Boolean) : []; out[key] = [...new Set(users)]; } } catch (_) {} return out; }
function cleanReply(raw) { if (!isObj(raw)) return null; const id = safeMsgId(raw.id); return { id, text: safeStr(raw.text, 2000), image: safeUrl(raw.image), voice: safeUrl(raw.voice), video: safeUrl(raw.video), document: safeUrl(raw.document), kind: ["text","image","video","audio","document","location"].includes(raw.kind) ? raw.kind : "", location: cleanLocation(raw.location), sender_name: safeStr(raw.sender_name, 200), sender_id: safeId(raw.sender_id) }; }
function epochIso(v) { try { const n = typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null; if (!n) return null; const d = new Date(n); return Number.isNaN(d.getTime()) ? null : d.toISOString(); } catch (_) { return null; } }
function resolveChatMediaUrl(v) { const u = safeUrl(v); if (!u) return ""; if (u.startsWith("/api/chat/media/") && /^https?:\/\//.test(API_BASE)) { try { return new URL(u, API_BASE).href; } catch (_) { return u; } } return u; }
function cleanChatMedia(raw) { if (!isObj(raw)) return null; const kind = ["image","video","audio","document"].includes(raw.kind) ? raw.kind : ""; const url = resolveChatMediaUrl(raw.url); if (!kind || !url) return null; return { id: safeId(raw.id), kind, url, thumb_url: resolveChatMediaUrl(raw.thumb_url) || null, captions_url: resolveChatMediaUrl(raw.captions_url) || null, mime_type: safeStr(raw.mime_type, 128), size_bytes: safeInt(raw.size_bytes, 1073741824) || null, duration_ms: safeInt(raw.duration_ms, 3600000) || null }; }
function cleanMessage(raw) { if (!isObj(raw)) return null; const id = safeMsgId(raw.id); if (!id) return null; const out = safeDeep(raw) || {}; out.id = id;
  try { out.sender_id = safeId(raw.sender_id); } catch (_) { out.sender_id = null; }
  try { out.receiver_id = safeId(raw.receiver_id); } catch (_) { out.receiver_id = null; }
  try { out.convo_id = safeConvoId(raw.convo_id) || safeConvoId(raw.conversation_id); } catch (_) { out.convo_id = null; }
  try { out.listing_id = safeId(raw.listing_id) || safeId(isObj(raw.listing) ? raw.listing.id : null); } catch (_) { out.listing_id = null; }
  try { out.text = typeof raw.text === "string" ? safeStr(raw.text, CHAT_TEXT_MAX) : null; } catch (_) { out.text = null; }
  try { out.kind = ["text","image","video","audio","document","location","system"].includes(raw.kind) ? raw.kind : "text"; } catch (_) { out.kind = "text"; }
  try { out.media = cleanChatMedia(raw.media); } catch (_) { out.media = null; }
  try { out.media_id = safeId(raw.media_id) || (out.media ? out.media.id : null); } catch (_) { out.media_id = null; }
  try { out.image = safeUrl(raw.image) || (out.media && out.media.kind === "image" ? out.media.url : null); } catch (_) { out.image = null; }
  try { out.voice = safeUrl(raw.voice) || (out.media && out.media.kind === "audio" ? out.media.url : null); } catch (_) { out.voice = null; }
  try { out.video = safeUrl(raw.video) || (out.media && out.media.kind === "video" ? out.media.url : null); } catch (_) { out.video = null; }
  try { out.document = safeUrl(raw.document) || (out.media && out.media.kind === "document" ? out.media.url : null); } catch (_) { out.document = null; }
  try { out.location = cleanLocation(raw.location) || (out.kind === "location" && isObj(raw.payload) ? cleanLocation(raw.payload) : null); } catch (_) { out.location = null; }
  try { out.reply_to = cleanReply(raw.reply_to) || (isObj(raw.payload) && isObj(raw.payload.reply_quote) ? cleanReply(raw.payload.reply_quote) : null); } catch (_) { out.reply_to = null; }
  try { out.forwarded_from = isObj(raw.forwarded_from) ? { name: safeStr(raw.forwarded_from.name, 200), message_id: safeMsgId(raw.forwarded_from.message_id) } : null; } catch (_) { out.forwarded_from = null; }
  try { out.reactions = cleanReactions(raw.reactions); } catch (_) { out.reactions = {}; }
  try { out.starred_by = Array.isArray(raw.starred_by) ? [...new Set(raw.starred_by.slice(0, 100).map(safeId).filter(Boolean))] : []; } catch (_) { out.starred_by = []; }
  try { out.ts = safeDateTime(raw.ts) || safeDateTime(raw.created_at) || epochIso(raw.created_at); } catch (_) { out.ts = null; }
  try { out.created_at = safeDateTime(raw.created_at) || epochIso(raw.created_at) || out.ts; } catch (_) { out.created_at = out.ts; }
  try { out.read_at = safeDateTime(raw.read_at); } catch (_) { out.read_at = null; }
  try { out.edited_at = safeDateTime(raw.edited_at) || epochIso(raw.edited_at); } catch (_) { out.edited_at = null; }
  try { out.deleted_at = safeDateTime(raw.deleted_at); } catch (_) { out.deleted_at = null; }
  for (const k of ["pending","failed","queued","deleted","delivered","read"]) { try { out[k] = raw[k] === true; } catch (_) { out[k] = false; } }
  try { if (raw.deleted_for_all === true) out.deleted = true; if (raw.status === "delivered" || raw.status === "seen") out.delivered = true; if (raw.status === "seen") out.read = true; } catch (_) {}
  try { out.system_type = safeKey(raw.system_type); } catch (_) { out.system_type = ""; }
  try { out.call = isObj(raw.call) ? { id: safeMsgId(raw.call.id), status: ["missed","rejected","connected","ended","ringing"].includes(raw.call.status) ? raw.call.status : "", duration_seconds: safeInt(raw.call.duration_seconds, 86400) } : null; } catch (_) { out.call = null; }
  try { out.seq = Number.isSafeInteger(raw.seq) && raw.seq >= 0 ? raw.seq : 0; } catch (_) { out.seq = 0; }
  try { out.client_message_id = safeStr(raw.client_message_id, 128) || safeStr(raw.client_msg_id, 128); } catch (_) { out.client_message_id = ""; }
  try { out.voice_duration_ms = safeInt(raw.voice_duration_ms, 3600000) || (out.media && out.media.kind === "audio" ? out.media.duration_ms : null) || null; } catch (_) { out.voice_duration_ms = null; }
  return out; }
function cleanMessages(raw) { return cleanList(raw, cleanMessage, 1000); }
function cleanOther(raw) { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null; return { id, name: safeStr(raw.name, 200), avatar_url: safeUrl(raw.avatar_url), verified: raw.verified === true }; }
function cleanConvo(raw) { const norm = normalizeConversation(raw); if (!norm) return null; const id = safeConvoId(norm.id); if (!id) return null;
  const out = { ...norm, id };
  try { out.other = cleanOther(norm.other); } catch (_) { out.other = null; }
  out.last_message = safeStr(norm.last_message, 500);
  out.last_ts = safeDateTime(norm.last_ts);
  out.unread = safeInt(norm.unread, 100000);
  return out; }
function cleanConvos(raw) { return cleanList(raw, cleanConvo, 500); }
function cleanPresence(raw) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 200)) { const id = safeId(k); if (!id) continue; const v = raw[k]; out[id] = { online: isObj(v) && v.online === true, last_seen: safeDateTime(isObj(v) ? v.last_seen : null) }; } } catch (_) {} return out; }
function cleanPrivacy(raw) { if (!isObj(raw)) return null; return { last_seen: ["everyone","partners","nobody"].includes(raw.last_seen) ? raw.last_seen : "everyone", online: raw.online === true, read_receipts: raw.read_receipts === true, typing: raw.typing === true }; }
function cleanGuardian(raw) { if (!isObj(raw)) return null; const text = safeStr(raw.text, 10000); if (!text) return null; const patterns = (Array.isArray(raw.patterns) ? raw.patterns : []).slice(0, 10).map((x) => isObj(x) ? { code: safeKey(x.code) || "pattern", warning_ar: safeStr(x.warning_ar, 500) } : null).filter(Boolean); let holdUntil = typeof raw.holdUntil === "number" && Number.isFinite(raw.holdUntil) ? raw.holdUntil : Date.now() + 10000; holdUntil = Math.min(Date.now() + 60000, Math.max(Date.now(), holdUntil)); return { text, patterns, holdUntil }; }
function cleanBlocked(raw) { if (!isObj(raw)) return null; const verdict = isObj(raw.verdict) ? safeDeep(raw.verdict) : null; if (!verdict) return null; return { verdict, draft: safeStr(raw.draft, 10000) }; }
function cleanThreadSearch(raw) { if (!isObj(raw)) return null; return { q: safeStr(raw.q, 200), results: Array.isArray(raw.results) ? cleanMessages(raw.results) : null }; }
function cleanSearchCursor(raw) { if (!isObj(raw)) return null; const at = safeInt(raw.before_at, 4102444800000); const id = safeMsgId(raw.before_id); return at > 0 && id ? { before_at: at, before_id: id } : null; }
function cleanGlobalSearch(raw) { if (!isObj(raw)) return null; return { q: safeStr(raw.q, 200), results: Array.isArray(raw.results) ? cleanMessages(raw.results).slice(0, 500) : null, nextCursor: cleanSearchCursor(raw.nextCursor) }; }
function useChatSocket(convoId) { let r = {}; try { const v = rawUseChatSocket(convoId); if (isObj(v)) r = v; } catch (_) {}
  const rawSend = r.send; const send = useCallback((msg) => { try { if (typeof rawSend !== "function" || !isObj(msg)) return; const type = safeKey(msg.type); if (!["read","typing","call_invite","call_offer","call_answer","call_ice","call_reject","call_hangup","call_accept","call_mute","call_video_toggle","call_renegotiate"].includes(type)) return; const out = { type }; if (safeConvoId(msg.convo_id)) out.convo_id = safeConvoId(msg.convo_id); if (safeId(msg.to)) out.to = safeId(msg.to); if ("is_typing" in msg) out.is_typing = msg.is_typing === true; if (Number.isSafeInteger(msg.seq) && msg.seq > 0) out.seq = msg.seq; if (msg.kind === "recording" || msg.kind === "typing") out.kind = msg.kind; if (typeof msg.call_id === "string") out.call_id = msg.call_id.slice(0,256); if (msg.data && typeof msg.data === "object") out.data = msg.data; rawSend(out); } catch (_) {} }, [rawSend]);
  const rawSubscribe = r.subscribe; const subscribe = useCallback((event, handler) => { try { if (typeof rawSubscribe !== "function" || typeof handler !== "function") return () => {}; const off = rawSubscribe(safeKey(event), (ev) => { try { handler(isObj(ev) ? ev : {}); } catch (_) {} }); return typeof off === "function" ? off : () => {}; } catch (_) { return () => {}; } }, [rawSubscribe]);
  let connected = false; try { connected = r.connected === true; } catch (_) {}
  const connectionError = r.connectionError === "auth" ? "auth" : null;
  const retryNow = () => { try { if (typeof r.retryNow === "function") r.retryNow(); } catch (_) {} };
  return { send, connected, subscribe, connectionError, retryNow }; }
function createScreenQueue(opts) { let raw = null; try { raw = rawCreateScreenQueue(opts); } catch (_) { return null; } if (!isObj(raw)) return null;
  const queue = isObj(raw.queue) ? raw.queue : {};
  return { queue: { enqueue: async (payload) => { try { if (typeof queue.enqueue !== "function" || !isObj(payload)) return null; return await queue.enqueue(payload); } catch (_) { return null; } } },
    pending: async () => { try { const v = typeof raw.pending === "function" ? await raw.pending() : []; return Array.isArray(v) ? v.slice(0, 100) : []; } catch (_) { return []; } },
    flush: async () => { try { if (typeof raw.flush === "function") await raw.flush(); } catch (_) {} },
    bindOnline: (win) => { try { const off = typeof raw.bindOnline === "function" ? raw.bindOnline(win) : null; return typeof off === "function" ? off : () => {}; } catch (_) { return () => {}; } } }; }

/** Format a timestamp into "اليوم"، "أمس"، or "DD/MM/YYYY". */
function dateLabel(iso, lang = "ar") {
    const cleanIso = safeDateTime(iso);
    if (!cleanIso) return "";
    const d = new Date(cleanIso);
    const today = new Date();
    const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
    let rtf; try { rtf = new Intl.RelativeTimeFormat(safeLang(lang) || "ar", { numeric: "auto" }); } catch (_) { return d.toLocaleDateString("en", { year: "numeric", month: "2-digit", day: "2-digit" }); }
    if (d.toDateString() === today.toDateString()) return rtf.format(0, "day");
    if (d.toDateString() === yesterday.toDateString()) return rtf.format(-1, "day");
    try { return d.toLocaleDateString(safeLang(lang) || "ar", { year: "numeric", month: "2-digit", day: "2-digit" }); } catch (_) { return cleanIso.slice(0, 10); }
}

function formatLastSeen(iso, lang = "ar") {
    const cleanIso = safeDateTime(iso);
    if (!cleanIso) return "";
    const t = new Date(cleanIso);
    const diff = (Date.now() - t.getTime()) / 60000;
    if (!Number.isFinite(diff)) return "";
    let rtf; try { rtf = new Intl.RelativeTimeFormat(safeLang(lang) || "ar", { numeric: "auto" }); } catch (_) { return cleanIso.slice(0, 10); }
    if (diff < 1) return rtf.format(0, "minute");
    if (diff < 60) return rtf.format(-Math.floor(diff), "minute");
    if (diff < 1440) return rtf.format(-Math.floor(diff / 60), "hour");
    try { return t.toLocaleDateString(safeLang(lang) || "ar"); } catch (_) { return cleanIso.slice(0, 10); }
}

/**
 * Linkify plain message text: detect http(s) URLs and listing slugs/ids.
 * - Same-origin /listing/* URLs become <Link to="/listing/..."> so the
 *   SPA router intercepts the click and never reloads the page.
 * - Foreign URLs become <a target="_blank" rel="noopener">.
 * Returns an array of React nodes interleaved with link components.
 */
function linkify(text) {
    const clean = safeStr(text, 10000);
    if (!clean) return clean;
    const URL_RX = /(https?:\/\/[^\s<>"']+)/g;
    const parts = clean.split(URL_RX);
    return parts.map((part, i) => {
        if (!/^https?:\/\//.test(part)) return part;
        const url = safeUrl(part);
        if (!url) return part;
        try {
            const u = new URL(url);
            const origin = typeof window !== "undefined" && window.location ? window.location.origin : "";
            if (origin && u.origin === origin) {
                const path = safeInternalPath(u.pathname);
                if (!path) return part;
                return (
                    <Link key={i} to={path + safeStr(u.search, 1000) + safeStr(u.hash, 500)} className="underline text-[var(--primary-text)] break-all" data-testid="chat-msg-link">
                        {part}
                    </Link>
                );
            }
        } catch (_) { return part; }
        return (
            <a key={i} href={url} target="_blank" rel="noopener noreferrer" className="underline text-[var(--primary-text)] break-all" data-testid="chat-msg-link">
                {part}
            </a>
        );
    });
}


/** Single message bubble — memoised so list updates don't rerender history. */
// Voice-note player with WhatsApp-style 1x/1.5x/2x speed toggle.
function VoiceNoteAudio({ src, testId, captionsSrc }) {
    const [rate, setRate] = useState(1);
    const audioRef = useRef(null);
    const cycle = () => {
        const next = nextVoiceRate(rate);
        setRate(next);
        try { if (audioRef.current) audioRef.current.playbackRate = next; } catch (_) {}
    };
    return (
        <span className="flex items-center gap-1 mt-1">
            <audio controls ref={audioRef} src={src} className="max-w-full" data-testid={testId}
                aria-label={tr("رسالة صوتية")}
                onPlay={(e) => { try { e.currentTarget.playbackRate = rate; } catch (_) {} }}>
                <track kind="captions" src={captionTrackSrc(captionsSrc)} srcLang="ar" label={tr("العربية")} default />
            </audio>
            <button type="button" onClick={cycle} data-testid={testId ? `${testId}-rate` : undefined}
                aria-label={tr("سرعة تشغيل الرسالة الصوتية")}
                className="min-h-11 text-xs font-bold px-1.5 py-0.5 rounded bg-[var(--text)]/10 hover:bg-[var(--text)]/20 shrink-0">
                {rate === 1 ? "1x" : rate === 1.5 ? "1.5x" : "2x"}
            </button>
        </span>
    );
}

const Bubble = (props) => {
    const m = cleanMessage(isObj(props) ? props.m : null);
    const mine = isObj(props) && props.mine === true;
    const myId = safeId(isObj(props) ? props.myId : null);
    const firstOfRun = isObj(props) && props.firstOfRun === true;
    const translation = safeStr(isObj(props) ? props.translation : "", 10000);
    const isTranslating = isObj(props) && props.isTranslating === true;
    const isPinned = isObj(props) && props.isPinned === true;
    const cb = (name) => isObj(props) && typeof props[name] === "function" ? props[name] : null;
    const onReply = cb("onReply"), onImageClick = cb("onImageClick"), onTranslate = cb("onTranslate"), onReact = cb("onReact"), onDelete = cb("onDelete"), onDeleteForMe = cb("onDeleteForMe"), onRetry = cb("onRetry"), onStopLiveShare = cb("onStopLiveShare"), onEdit = cb("onEdit"), onReport = cb("onReport"), onStar = cb("onStar"), onForward = cb("onForward"), onPin = cb("onPin");
    const call = m && m.system_type === "call" ? m.call : null;
    const liveShare = m && m.location ? m.location.live_share_id : null;
    // Swipe-to-reply touch handler — simple horizontal drag detection
    const startX = useRef(null);
    const longPressTimer = useRef(null);
    const [showReactStrip, setShowReactStrip] = useState(false);
    const onTouchStart = (e) => {
        startX.current = e && e.touches && e.touches[0] && Number.isFinite(e.touches[0].clientX) ? e.touches[0].clientX : null;
        longPressTimer.current = setTimeout(() => setShowReactStrip(true), 450);
    };
    const onTouchMove = (e) => {
        if (longPressTimer.current) { clearTimeout(longPressTimer.current); longPressTimer.current = null; }
        if (startX.current == null) return;
        const dx = (e.touches && e.touches[0] ? e.touches[0].clientX : startX.current) - startX.current;
        // Only react to the "natural reply direction" (RTL: swipe left ≈ -dx, LTR: swipe right ≈ dx).
        const isRTL = typeof document !== "undefined" && document.dir === "rtl";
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

    if (!m) return null;
    if (call) {
        const duration = call.duration_seconds;
        const durationLabel = duration ? `${String(Math.floor(duration / 60)).padStart(2, "0")}:${String(duration % 60).padStart(2, "0")}` : "";
        const statusLabel = call.status === "missed" ? (mine ? tr("لم يتم الرد") : tr("مكالمة فائتة"))
            : call.status === "rejected" ? (mine ? tr("تم رفض المكالمة") : tr("تم رفض المكالمة"))
                : call.status === "connected" ? tr("مكالمة جارية")
                    : call.status === "ended" ? tr("انتهت مكالمة صوتية")
                        : (mine ? tr("مكالمة صوتية صادرة") : tr("مكالمة صوتية واردة"));
        return <div data-testid={`call-timeline-${call.id}`} className="my-3 flex items-center justify-center" role="status">
            <div className="flex items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] px-4 py-2 text-[var(--text-muted)] shadow-sm">
                <Phone className={`w-4 h-4 ${call.status === "missed" || call.status === "rejected" ? "text-[var(--danger)]" : "text-[var(--primary-text)]"}`} />
                <span className="text-xs font-semibold">{statusLabel}{durationLabel ? ` · ${durationLabel}` : ""}</span>
                <span className="text-xs opacity-70">{m.ts ? new Date(m.ts).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit" }) : ""}</span>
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
                <div className="absolute -top-10 start-1/2 -translate-x-1/2 rtl:translate-x-1/2 z-10 flex gap-1 bg-[var(--surface)] rounded-full shadow-lg px-2 py-1 border border-[var(--border)]" data-testid={`react-strip-${m.id}`}>
                            {!m.deleted && (
                                <button type="button"
                                    onClick={(e) => { e.stopPropagation(); onDeleteForMe?.(m); setShowReactStrip(false); }}
                                    className="text-xs text-[var(--text-muted)] hover:underline px-1.5"
                                    data-testid={`delete-for-me-${m.id}`}
                                >{tr("حذف لدي")}</button>
                            )}
                            {mine && !m.deleted && m.text && m.ts && Date.now() - new Date(m.ts).getTime() < 15 * 60 * 1000 && Date.now() - new Date(m.ts).getTime() >= 0 && (
                                <button type="button"
                                    onClick={(e) => { e.stopPropagation(); onEdit?.(m); setShowReactStrip(false); }}
                                    className="text-xs text-[var(--text-muted)] hover:underline px-1.5"
                                    data-testid={`edit-${m.id}`}
                                >{tr("تعديل")}</button>
                            )}
                            {!m.deleted && (
                                <button type="button"
                                    onClick={(e) => { e.stopPropagation(); onStar?.(m); setShowReactStrip(false); }}
                                    className="text-xs text-[var(--text-muted)] hover:underline px-1.5"
                                    data-testid={`star-${m.id}`}
                                >{m.starred_by.includes(myId) ? tr("إلغاء التمييز") : tr("تمييز بنجمة")}</button>
                            )}
                            {!m.deleted && !String(m.id).startsWith("tmp_") && (
                                <button type="button"
                                    onClick={(e) => { e.stopPropagation(); onPin?.(m); setShowReactStrip(false); }}
                                    className="text-xs text-[var(--text-muted)] hover:underline px-1.5"
                                    data-testid={`pin-${m.id}`}
                                >{isPinned ? tr("إلغاء تثبيت الرسالة") : tr("تثبيت الرسالة")}</button>
                            )}
                            {!mine && !m.deleted && !String(m.id).startsWith("tmp_") && (
                                <button type="button"
                                    onClick={(e) => { e.stopPropagation(); onReport?.(m); setShowReactStrip(false); }}
                                    className="text-xs text-[var(--danger)] hover:underline px-1.5"
                                    data-testid={`report-${m.id}`}
                                >{tr("إبلاغ عن الرسالة")}</button>
                            )}
                            {!m.deleted && !String(m.id).startsWith("tmp_") && (
                                <button type="button"
                                    onClick={(e) => { e.stopPropagation(); onForward?.(m); setShowReactStrip(false); }}
                                    className="text-xs text-[var(--text-muted)] hover:underline px-1.5"
                                    data-testid={`forward-${m.id}`}
                                >{tr("إعادة توجيه")}</button>
                            )}
                            {mine && !m.deleted && (
                                <button type="button"
                                    onClick={(e) => { e.stopPropagation(); onDelete?.(m); setShowReactStrip(false); }}
                                    className="text-xs text-[var(--danger)] hover:underline px-1.5"
                                    data-testid={`delete-${m.id}`}
                                >{tr("حذف")}</button>
                            )}
                            {["❤️", "👍", "😂", "😮", "😢", "🙏"].map(em => (
                        <button type="button"
                            key={em}
                            onClick={(e) => { e.stopPropagation(); onReact?.(m, em); setShowReactStrip(false); }}
                            aria-label={em}
                            className="flex min-h-11 min-w-11 items-center justify-center rounded-full text-lg hover:scale-125 transition-transform"
                            data-testid={`react-${m.id}-${em}`}
                        >
                            {em}
                        </button>
                    ))}
                </div>
            )}
            {m.forwarded_from && !m.deleted && (
                <div className="flex items-center gap-1 text-xs italic opacity-70 mb-1" data-testid={`forwarded-${m.id}`}>
                    <Forward className="w-3.5 h-3.5" /> {tr("معاد توجيهها")}{m.forwarded_from.name ? ` · ${m.forwarded_from.name}` : ""}
                </div>
            )}
            {m.reply_to && (
                <div className="reply-quote">
                    <div className="font-bold text-xs">{m.reply_to.sender_name || (mine ? tr("أنت") : tr("الطرف الآخر"))}</div>
                    <div className="line-clamp-2">{
                        m.reply_to.image || /^📷\s+https?:\/\//.test(m.reply_to.text || "") ? <span className="flex items-center gap-1"><ImageIcon className="w-4 h-4" /> {tr("صورة")}</span>
                        : m.reply_to.voice || m.reply_to.kind === "audio" || /^🎙️\s+https?:\/\//.test(m.reply_to.text || "") ? <span className="flex items-center gap-1"><Mic className="w-4 h-4" /> {tr("رسالة صوتية")}</span>
                        : m.reply_to.video || m.reply_to.kind === "video" ? <span className="flex items-center gap-1"><Video className="w-4 h-4" /> {tr("فيديو")}</span>
                        : m.reply_to.document || m.reply_to.kind === "document" ? <span className="flex items-center gap-1"><FileText className="w-4 h-4" /> {tr("مستند")}</span>
                        : m.reply_to.location || /^📍\s+https?:\/\//.test(m.reply_to.text || "") ? <span className="flex items-center gap-1"><MapPin className="w-4 h-4" /> {tr("الموقع")}</span>
                        : m.reply_to.text || ""
                    }</div>
                </div>
            )}
            {m.deleted ? (
                <span className="italic opacity-70" data-testid="deleted-message">{tr("تم حذف هذه الرسالة")}</span>
            ) : (<>
            {m.image && <button type="button" aria-label={tr("صورة")} onClick={() => onImageClick && onImageClick(m.image)} className="block rounded-lg overflow-hidden cursor-zoom-in"><img src={m.image} alt="" loading="lazy" decoding="async" width={640} height={480} className="rounded-lg max-w-full max-h-64 object-cover" /></button>}
            {m.voice && <VoiceNoteAudio src={m.voice} testId={`voice-${m.id}`} captionsSrc={m.media && m.media.captions_url} />}
            {m.video && <video controls preload="metadata" src={m.video} poster={m.media && m.media.thumb_url ? m.media.thumb_url : undefined} className="rounded-lg max-w-full max-h-72" data-testid={`video-${m.id}`} aria-label={tr("فيديو")}><track kind="captions" src={captionTrackSrc(m.media && m.media.captions_url)} srcLang="ar" label={tr("العربية")} default /></video>}
            {m.document && (
                <a href={m.document} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 underline" data-testid={`document-${m.id}`}>
                    <FileText className="w-5 h-5 shrink-0" />
                    <span>{tr("مستند")}{m.media && m.media.size_bytes ? ` · ${(m.media.size_bytes / 1048576).toFixed(1)} MB` : ""}</span>
                </a>
            )}
            {m.location && !liveShare && (
                <a href={`https://www.google.com/maps/search/?api=1&query=${m.location.lat},${m.location.lng}`} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 underline">
                    <MapPin className="w-4 h-4" /> {tr("عرض الموقع")}
                </a>
            )}
            {liveShare && (
                <div>
                    <a href={`https://www.google.com/maps/search/?api=1&query=${m.location.lat},${m.location.lng}`} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 p-1 bg-[var(--danger)]/15 rounded-md border border-[var(--danger)]/30">
                        <Radio className={`w-4 h-4 text-[var(--danger)] ${(!m.location.expires_at || new Date(m.location.expires_at).getTime() > Date.now()) ? "animate-pulse" : ""}`} />
                        <div>
                            <div className="font-bold text-[var(--danger)] text-xs">{tr("موقع حي مباشر")}</div>
                            {m.location.expires_at && <div className="text-xs opacity-70">{new Date(m.location.expires_at).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit" })}</div>}
                        </div>
                    </a>
                    {mine && onStopLiveShare && (!m.location.expires_at || new Date(m.location.expires_at).getTime() > Date.now()) && (
                        <button type="button" onClick={() => onStopLiveShare(m)} data-testid={`stop-live-share-${m.id}`} className="mt-1 text-xs font-bold text-[var(--danger)] hover:underline">{tr("إيقاف المشاركة")}</button>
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
            {m.text && /^📷\s+https?:\/\//.test(m.text) && !m.image && safeUrl(m.text.slice("📷 ".length).trim()) && (
                <button type="button" aria-label={tr("صورة")} onClick={() => onImageClick && onImageClick(safeUrl(m.text.slice("📷 ".length).trim()))} className="block rounded-lg overflow-hidden cursor-zoom-in"><img src={safeUrl(m.text.slice("📷 ".length).trim())} alt="" loading="lazy" decoding="async" width={640} height={480} className="rounded-lg max-w-full max-h-64 object-cover" /></button>
            )}
            {m.text && /^🎙️\s+https?:\/\//.test(m.text) && !m.voice && safeUrl(m.text.slice("🎙️ ".length).trim()) && (
                <VoiceNoteAudio src={safeUrl(m.text.slice("🎙️ ".length).trim())} testId={`voice-legacy-${m.id}`} />
            )}
            {m.text && /^📍\s+https?:\/\//.test(m.text) && !m.location && safeUrl(m.text.slice("📍 ".length).trim()) && (
                <a href={safeUrl(m.text.slice("📍 ".length).trim())} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 underline">
                    <MapPin className="w-4 h-4" /> {tr("عرض الموقع")}
                </a>
            )}
            {translation && (
                <div className="mt-1 pt-1 border-t border-[var(--brand-black)]/10 text-[14px] italic flex gap-1">
                    <Languages className="w-3.5 h-3.5 mt-0.5" /> {translation}
                </div>
            )}
            <span className="meta">
                {m.text && !mine && !translation && (
                    <button type="button" onClick={() => onTranslate(m)} disabled={isTranslating} className="hover:underline">
                        <Languages className="inline w-3.5 h-3.5" /> {isTranslating ? "..." : tr("ترجم")}
                    </button>
                )}
                {isPinned && <Pin className="inline w-3.5 h-3.5 text-[var(--primary-text)]" data-testid={`pinned-${m.id}`} />}
                {m.starred_by.includes(myId) && <Star className="inline w-3.5 h-3.5 text-[var(--warning)] fill-current" data-testid={`starred-${m.id}`} />}
                {m.edited_at && <span className="italic" data-testid={`edited-${m.id}`}>{tr("تم التعديل")}</span>}
                <span>{m.ts ? new Date(m.ts).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit" }) : ""}</span>
                {mine && (
                    m.queued ? <span data-testid="chat-msg-queued" title={tr("في الانتظار")}>…</span>
                    : m.failed ? <button type="button" onClick={() => onRetry?.(m)} className="text-[var(--danger)] font-bold hover:underline" title={tr("فشل الإرسال — اضغط لإعادة المحاولة")} data-testid={`retry-message-${m.id}`}>!</button>
                    : m.pending ? <Check className="w-3.5 h-3.5 opacity-60" />
                    : m.read_at ? <CheckCheck className="w-4 h-4" style={{ color: "var(--on-bubble-own)", strokeWidth: 3 }} />
                    : m.delivered ? <CheckCheck className="w-4 h-4" style={{ color: "var(--on-bubble-own)", opacity: 0.55, strokeWidth: 3 }} />
                    : <Check className="w-4 h-4" style={{ color: "var(--on-bubble-own)", strokeWidth: 3 }} />
                )}
            </span>
            {/* Reactions chips — WhatsApp-style under the bubble */}
            </>)}
            {m.reactions && !m.deleted && Object.keys(m.reactions).length > 0 && (
                <div className="absolute -bottom-3 end-2 flex gap-0.5" data-testid={`bubble-reactions-${m.id}`}>
                    {Object.entries(m.reactions).map(([em, users]) => (
                        <span key={em} className="bg-[var(--surface)] shadow-sm border border-[var(--border)] rounded-full px-1.5 py-0.5 text-xs flex items-center gap-0.5">
                            <span>{em}</span>
                            {users.length > 1 && <span className="text-xs text-[var(--text-muted)] font-bold">{users.length}</span>}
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
    const initialTo = safeId(searchParams.get("to"));
    const initialConvo = safeConvoId(searchParams.get("convo"));
    const initialListing = safeId(searchParams.get("listing")) || safeId(searchParams.get("listing_id"));

    const [rawConvos, setConvos] = useState([]);
    const [convosState, setConvosState] = useState("loading"); // loading|ready|error (batch 4 explicit states)
    const [convosRetry, setConvosRetry] = useState(0);
    const convosInFlightRef = useRef(false);
    const convosQueuedRef = useRef(null);
    const [rawActiveConvoId, setActiveConvoId] = useState(null);
    const [rawActiveOther, setActiveOther] = useState(null);
    const [rawMessages, setMessages] = useState([]);
    const [input, setInput] = useState("");
    const [rawTranslations, setTranslations] = useState({});
    const [translating, setTranslating] = useState(null);
    const [imgPreview, setImgPreview] = useState(null);
    const [rawReplyTo, setReplyTo] = useState(null);
    const [peerTyping, setPeerTyping] = useState(false);
    const [peerActivity, setPeerActivity] = useState("typing");
    const [rawEditing, setEditing] = useState(null);
    const [rawChatBlocked, setChatBlocked] = useState(null); // Task B hard-block verdict + draft
    const [rawGuardian, setGuardian] = useState(null); // Novel3 chat guardian hold {text, patterns, holdUntil}
    const [reportDialog, setReportDialog] = useState(null); // {kind:"message"|"guardian", id?, patterns?}
    const [guardianLeft, setGuardianLeft] = useState(0);
    useEffect(() => {
        const held = cleanGuardian(rawGuardian);
        if (!held) return undefined;
        const tick = () => setGuardianLeft(Math.max(0,
            Math.ceil((held.holdUntil - Date.now()) / 1000)));
        tick();
        const t = setInterval(tick, 500);
        return () => clearInterval(t);
    }, [rawGuardian]);
    const [showArchived, setShowArchived] = useState(false);
    const [rawStarred, setStarred] = useState(null); // null=hidden, []=loaded empty
    const toggleStarred = async () => {
        if (rawStarred !== null) { setStarred(null); return; }
        if (!claimAction("starred")) return;
        try {
            const { data } = await api.get("/chat/starred");
            setStarred(cleanMessages(itemsOf(data)));
        } catch (_) { setStarred([]); }
        finally { releaseAction("starred"); }
    };
    const [rawPinnedMsgs, setPinnedMsgs] = useState([]);
    useEffect(() => {
        const cid = safeConvoId(rawActiveConvoId);
        if (!cid) { setPinnedMsgs([]); return undefined; }
        let cancelled = false;
        api.get(`/chat/conversations/${cid}/pinned`)
            .then(({ data }) => { if (!cancelled) setPinnedMsgs(cleanMessages(isObj(data) ? data.messages : []).slice(0, 5)); })
            .catch(() => { if (!cancelled) setPinnedMsgs([]); });
        return () => { cancelled = true; };
    }, [rawActiveConvoId]);
    const togglePin = async (msg) => {
        const clean = cleanMessage(msg);
        if (!clean || String(clean.id).startsWith("tmp_") || !claimAction(`pin:${clean.id}`)) return;
        const isPinned = cleanMessages(rawPinnedMsgs).some((x) => x.id === clean.id);
        try {
            const { data } = await api.post(`/chat/messages/${clean.id}/pin`, { pinned: !isPinned });
            const ids = isObj(data) && Array.isArray(data.pinned_message_ids) ? data.pinned_message_ids.slice(0, 5).map(safeMsgId).filter(Boolean) : null;
            setPinnedMsgs((prev) => {
                const base = cleanMessages(prev);
                const next = isObj(data) && data.pinned === true ? [clean, ...base.filter((x) => x.id !== clean.id)]
                    : base.filter((x) => x.id !== clean.id);
                return (ids ? next.filter((x) => ids.includes(x.id))
                    .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)) : next).slice(0, 5);
            });
        } catch (e) {
            toast.error(e && e.response && e.response.status === 409
                ? tr("الحد الأقصى 5 رسائل مثبتة") : tr("تعذر تثبيت الرسالة"));
        } finally { releaseAction(`pin:${clean.id}`); }
    };
    const [rawPrivacy, setPrivacy] = useState(null);
    const [showPrivacy, setShowPrivacy] = useState(false);
    const [rawThreadSearch, setThreadSearch] = useState(null); // {q, results}
    const [rawGlobalSearch, setGlobalSearch] = useState(null); // {q, results, nextCursor}
    const globalSearchSeqRef = useRef(0);
    const deepConvoTriedRef = useRef(new Set());
    const [rawForwardSrc, setForwardSrc] = useState(null); // message being forwarded (mobile parity)
    const forwardTrapRef = useFocusTrap(() => setForwardSrc(null), Boolean(rawForwardSrc));
    const forwardTo = async (other) => {
        const src = cleanMessage(rawForwardSrc);
        const target = cleanOther(other);
        if (!src || src.deleted || !target || !claimAction(`forward:${src.id}:${target.id}`)) return;
        try {
            await api.post("/chat/send", {
                receiver_id: target.id,
                client_message_id: `${user.id}_fwd_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
                kind: "text",
                text: src.text || "",
                forwarded_from_id: src.id,
            });
            setForwardSrc(null);
            toast.success(tr("تمت إعادة التوجيه"));
        } catch (e) {
            const blocked = parseChatBlocked(e);
            if (blocked) setChatBlocked({ verdict: blocked, draft: src.text || "" });
            else toast.error(tr("تعذرت إعادة التوجيه"));
        } finally { releaseAction(`forward:${src.id}:${target.id}`); }
    };
    const [rawPresence, setPresence] = useState({}); // {user_id: {online, last_seen}}
    const [recording, setRecording] = useState(false);
    const [attachOpen, setAttachOpen] = useState(false);
    const [startCall, setStartCall] = useState(false);
    const [startVideo, setStartVideo] = useState(false);
    const screenQueueRef = useRef(null);
    const [peerBlocked, setPeerBlocked] = useState(false);
    const recorderRef = useRef(null);
    // Listing context card — fetched once when the chat opens with ?listing=<id>.
    // Acts as a persistent reference at the top of the thread so buyer + seller
    // both know which ad they're discussing (sellers often have many ads).
    const [rawListingCtx, setListingCtx] = useState(null);
    const [showViewing, setShowViewing] = useState(false);
    const convos = cleanConvos(rawConvos);
    const activeConvoId = safeConvoId(rawActiveConvoId);
    const activeOther = cleanOther(rawActiveOther);
    const activeOtherId = activeOther ? activeOther.id : null;
    const messages = cleanMessages(rawMessages);
    const translations = (() => { const out = {}; try { if (isObj(rawTranslations)) for (const k of Object.keys(rawTranslations).slice(0, 200)) { const id = safeMsgId(k); if (id) out[id] = safeStr(rawTranslations[k], 10000); } } catch (_) {} return out; })();
    const replyTo = cleanMessage(rawReplyTo);
    const editing = cleanMessage(rawEditing);
    const chatBlocked = cleanBlocked(rawChatBlocked);
    const guardian = cleanGuardian(rawGuardian);
    const starred = rawStarred === null ? null : cleanMessages(rawStarred);
    const pinnedMsgs = cleanMessages(rawPinnedMsgs).slice(0, 5);
    const privacy = cleanPrivacy(rawPrivacy);
    const threadSearch = cleanThreadSearch(rawThreadSearch);
    const globalSearch = cleanGlobalSearch(rawGlobalSearch);
    const forwardSrc = cleanMessage(rawForwardSrc);
    const presence = cleanPresence(rawPresence);
    const listingCtx = cleanListing(rawListingCtx);
    const safeInput = safeStr(input, CHAT_TEXT_MAX);
    // U-121: per-conversation draft survives navigation/reload.
    const draftKey = user && activeOther ? `hp_chat_draft_${user.id}_${activeOther.id}` : null;
    const draftRestoredRef = useRef(new Set());
    useEffect(() => {
        if (!draftKey || draftRestoredRef.current.has(draftKey)) return;
        draftRestoredRef.current.add(draftKey);
        try {
            const saved = safeStr(localStorage.getItem(draftKey) || "", CHAT_TEXT_MAX);
            if (saved) setInput((prev) => (prev ? prev : saved));
        } catch (_) {}
    }, [draftKey]);
    const persistDraft = (value) => {
        if (!draftKey) return;
        try {
            if (value) localStorage.setItem(draftKey, safeStr(value, CHAT_TEXT_MAX));
            else localStorage.removeItem(draftKey);
        } catch (_) {}
    };
    const safeImgPreview = safeUrl(imgPreview);
    const actionBusyRef = useRef(new Set());
    const claimAction = (key) => { if (actionBusyRef.current.has(key)) return false; actionBusyRef.current.add(key); return true; };
    const releaseAction = (key) => { actionBusyRef.current.delete(key); };
    useEffect(() => {
        if (!initialListing) { setListingCtx(null); return; }
        api.get(`/listings/${initialListing}`).then(({ data }) => setListingCtx(cleanListing(data))).catch(() => setListingCtx(null));
    }, [initialListing]);

    // Whenever the active conversation changes, look for a listing reference
    // inside its messages and pin that listing as the sticky context card —
    // so the link stays visible across reloads and after switching chats.
    useEffect(() => {
        if (!activeConvoId) return;
        if (initialListing) return; // explicit deep-link wins
        const withListing = messages.find((m) => m.listing_id);
        const lid = withListing ? withListing.listing_id : null;
        if (!lid) return;
        // Avoid refetch if we already have the right listing pinned
        if (listingCtx && (listingCtx.id === lid || listingCtx.slug === lid)) return;
        api.get(`/listings/${lid}`).then(({ data }) => setListingCtx(cleanListing(data))).catch(() => {});
    }, [activeConvoId, messages, initialListing, listingCtx]);

    // S11: opening a listing chat NEVER sends a message in the user's
    // name. The listing context card shows what is being discussed and
    // a suggested draft is prefilled for the user to edit/send (or
    // discard) — zero messages/notifications until they press send.
    const suggestedDraftRef = useRef(new Set());
    useEffect(() => {
        if (!user || !activeConvoId || !activeOther?.id) return;
        if (!initialListing || !listingCtx) return;
        const key = `${activeConvoId}::${initialListing}`;
        if (suggestedDraftRef.current.has(key)) return;
        const alreadyRefs = (messages || []).some((m) => m.listing_id === initialListing);
        if (alreadyRefs) { suggestedDraftRef.current.add(key); return; }
        if (listingCtx.user_id && listingCtx.user_id === user.id) { suggestedDraftRef.current.add(key); return; }
        suggestedDraftRef.current.add(key);
        const origin = typeof window !== "undefined" && window.location ? safeUrl(window.location.origin) : "";
        if (!origin) return;
        const text = `${tr("استفسار عن")}: ${listingCtx.title}\n${origin}/listing/${listingCtx.id}`;
        setInput((prev) => (prev ? prev : text.slice(0, CHAT_TEXT_MAX)));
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
    const { send: wsSend, connected, subscribe, connectionError, retryNow } = useChatSocket(activeConvoId);

    // Offline queue wiring (chatQueueWiring): country+user+convo scoped
    // localStorage outbox. Flush on open and on browser "online";
    // blocked messages are never enqueued (see send()).
    useEffect(() => {
        const queueConvoId = activeConvoId
            || (activeOtherId ? `new_${activeOtherId}_${initialListing || "direct"}` : null);
        if (!user || !queueConvoId || typeof window === "undefined") return undefined;
        const screenQueue = createScreenQueue({
            storage: window.localStorage,
            countryCode: safeCountry(user.country_code) || undefined, // account country: queue must not strand on browse switch
            convoId: queueConvoId,
            userId: user.id,
            isOnline: () => navigator.onLine,
            send: async (payload) => {
                if (!isObj(payload)) return false;
                const receiverId = safeId(payload.receiver_id);
                const text = safeStr(payload.text, CHAT_TEXT_MAX);
                if (!receiverId || !text) return false;
                const clientId = safeStr(payload.client_message_id, 128);
                const { data } = await api.post("/chat/send", {
                    receiver_id: receiverId,
                    listing_id: safeId(payload.listing_id),
                    text,
                    client_message_id: clientId || undefined,
                    reply_to: safeMsgId(payload.reply_to) ? { id: safeMsgId(payload.reply_to) } : null,
                });
                const sent = cleanMessage(isObj(data) && isObj(data.message) ? data.message : data);
                if (sent) setMessages((m) => cleanMessages(m).map((x) => x.client_message_id === clientId
                    ? { ...sent, pending: false, queued: false, failed: false } : x));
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
                const base = cleanMessages(prev);
                const known = new Set(base.map((x) => x.client_message_id).filter(Boolean));
                const restored = items.filter((i) => isObj(i) && safeStr(i.client_msg_id, 128) && !known.has(safeStr(i.client_msg_id, 128)) && safeId(i.receiver_id) && safeStr(i.text, CHAT_TEXT_MAX)).map((i) => cleanMessage({
                    id: `tmp_${safeStr(i.client_msg_id, 64).replace(/[^A-Za-z0-9_-]/g, "")}`, client_message_id: safeStr(i.client_msg_id, 128),
                    sender_id: user.id, receiver_id: safeId(i.receiver_id), listing_id: safeId(i.listing_id),
                    text: safeStr(i.text, CHAT_TEXT_MAX), reply_to: safeMsgId(i.reply_to) ? { id: safeMsgId(i.reply_to) } : null,
                    ts: safeDateTime(i.created_at) || new Date().toISOString(),
                    pending: true, queued: true,
                })).filter(Boolean);
                return restored.length ? cleanMessages([...base, ...restored]) : base;
            });
        }).catch(() => {});
        screenQueue.flush().catch(() => {});
        const unbind = typeof window !== "undefined" ? screenQueue.bindOnline(window) : () => {};
        return () => { unbind(); if (screenQueueRef.current === screenQueue) screenQueueRef.current = null; };
    }, [user, activeConvoId, activeOtherId, initialListing, country]);

    // ----------- Scrolling helpers -----------
    const handleScroll = () => {
        const el = scrollRef.current; if (!el || !Number.isFinite(el.scrollHeight)) return;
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
            const rawH = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
            const h = Number.isFinite(rawH) ? Math.min(10000, Math.max(0, rawH)) : 0;
            if (h) document.documentElement.style.setProperty("--hp-vh", `${h}px`);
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
    // Signature Shaary sound — see /lib/notificationSound.js
    const playPing = () => { playNotificationSound(); };

    // Presence heartbeat: online window is 60s server-side, so a
    // 45s beat keeps a 15s margin at 80 beats/h instead of 120
    // (each beat is a Workers request + 2 D1 writes).
    useEffect(() => {
        if (!user) return undefined;
        // Hidden tabs issue no heartbeat (presence window is 60s,
        // so a hidden tab reads offline instead of burning a write
        // every 30s); returning beats immediately.
        const beat = () => {
            if (typeof document !== "undefined" && document.hidden) return;
            api.post("/chat/presence", {}).catch(() => {});
        };
        const onVisible = () => { if (!document.hidden) beat(); };
        beat();
        const timer = setInterval(beat, 45000);
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
        return () => {
            clearInterval(timer);
            if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisible);
        };
    }, [user]);

    // ----------- Load conversations -----------
    useEffect(() => {
        if (!user) return;
        const loadConversations = async () => {
            // Coalesce: a slow list fetch must not stack duplicate
            // concurrent polls (8s timer + visibility + retry).
            if (convosInFlightRef.current) {
                // Remember the newest loader (e.g. archived toggle
                // mid-flight) so its view still loads afterwards.
                convosQueuedRef.current = loadConversations;
                return;
            }
            convosInFlightRef.current = true;
            try {
                const { data } = await api.get("/chat/conversations", { params: showArchived === true ? { archived: 1 } : {} });
                setConvosState("ready");
                const list = cleanConvos(Array.isArray(data) ? data : (isObj(data) && Array.isArray(data.conversations) ? data.conversations : itemsOf(data)));
                setConvos(list);
                if (initialConvo && !initialTo) {
                    // Notification deep link /chat?convo=<id>: open
                    // that exact thread (the list carries its peer).
                    const found = list.find((c) => c.id === initialConvo);
                    if (found) {
                        setActiveConvoId(initialConvo);
                        if (found.other) setActiveOther(found.other);
                    } else if (!deepConvoTriedRef.current.has(initialConvo)) {
                        // Archived or past the first inbox page: fetch
                        // that one thread directly instead of silently
                        // landing on the list (missed-call taps).
                        deepConvoTriedRef.current.add(initialConvo);
                        try {
                            const { data: one } = await api.get("/chat/conversations", { params: { convo: initialConvo } });
                            const rows = cleanConvos(Array.isArray(one) ? one : (isObj(one) && Array.isArray(one.conversations) ? one.conversations : itemsOf(one)));
                            const row = rows.find((c) => c.id === initialConvo);
                            if (row) {
                                setConvos((prev) => {
                                    const base = cleanConvos(prev);
                                    return base.some((c) => c.id === row.id) ? base : [row, ...base];
                                });
                                setActiveConvoId(initialConvo);
                                if (row.other) setActiveOther(row.other);
                            }
                        } catch (_) { /* list stays usable */ }
                    }
                }
                if (initialTo && user.id && initialTo !== user.id) {
                    // S11: the real cv_ id comes from the server; the
                    // invented userA_userB id 404'd history/WS/search.
                    try {
                        const { data } = await api.post("/chat/conversations",
                            openConversationBody({ receiverId: initialTo, listingId: initialListing }));
                        const opened = parseOpenConversation(data);
                        if (opened) {
                            setActiveConvoId(opened.conversation_id);
                            const found = list.find((c) => c.id === opened.conversation_id);
                            if (found && found.other) setActiveOther(found.other);
                            else setActiveOther({ id: initialTo, name: opened.other_name || tr("البائع"), avatar_url: opened.other_avatar_url || "" });
                        }
                    } catch (_) {
                        setActiveOther({ id: initialTo, name: tr("البائع") });
                    }
                }
            } catch (_) {
                // Explicit error, never rendered as an empty inbox;
                // a populated list stays usable on a failed refresh.
                setConvosState((prev) => (prev === "ready" ? prev : "error"));
            } finally {
                convosInFlightRef.current = false;
                const queued = convosQueuedRef.current;
                convosQueuedRef.current = null;
                if (queued && queued !== loadConversations) queued();
            }
        };
        loadConversations();
        // REST fallback keeps the inbox live on hosts that do not provide
        // Redis fan-out or when a browser/network blocks WebSocket upgrades.
        // Hidden tabs never poll; returning refreshes immediately, so
        // visible-tab freshness is unchanged (8s) at zero hidden cost.
        const poll = () => {
            if (!connected && !(typeof document !== "undefined" && document.hidden)) loadConversations();
        };
        const timer = setInterval(poll, 8000);
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", poll);
        return () => {
            clearInterval(timer);
            if (typeof document !== "undefined") document.removeEventListener("visibilitychange", poll);
        };
    }, [user, initialTo, initialConvo, initialListing, tr, connected, showArchived, convosRetry]);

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
            const list = cleanMessages(Array.isArray(data) ? data : (isObj(data) && Array.isArray(data.messages) ? data.messages : itemsOf(data)));
            setMessages((current) => {
                const pending = cleanMessages(current).filter((m) => m.pending || String(m.id).startsWith("tmp_"));
                const merged = new Map(list.map((m) => [m.id, m]));
                pending.forEach((m) => merged.set(m.id, m));
                return Array.from(merged.values()).sort((a, b) => ((a.seq || 0) - (b.seq || 0)) || (new Date(a.ts || 0).getTime() - new Date(b.ts || 0).getTime()));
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
            const seq = Math.max(maxSeq(cleanMessages(isObj(data) ? data.messages : [])), Number.isSafeInteger(data?.last_seq) ? data.last_seq : 0);
            if (seq > 0) {
                wsSend({ type: "read", convo_id: activeConvoId, seq });
                const body = receiptsBody(seq);
                if (body && !connected) {
                    api.post(`/chat/conversations/${activeConvoId}/receipts`, body).catch(() => {});
                }
                // Optimistic read: badge clears now; if the receipt
                // fails, reconcile from the server (rollback) instead
                // of leaving a false zero.
                setConvos((cs) => cleanConvos(cs).map((c) => c.id === activeConvoId ? { ...c, unread: 0, unread_count: 0 } : c));
                if (body) api.put(`/chat/conversations/${activeConvoId}/state`, body).catch(() => {
                    api.get("/chat/conversations").then(({ data: fresh }) => {
                        const list = cleanConvos(Array.isArray(fresh) ? fresh : (isObj(fresh) && Array.isArray(fresh.conversations) ? fresh.conversations : itemsOf(fresh)));
                        if (list.length) setConvos(list);
                    }).catch(() => {});
                });
            }
        }).catch(() => {});
        // If WebSocket upgrades are blocked, reconcile recent messages without
        // reloading the page. The merge above preserves optimistic outbox rows.
        let syncing = false;
        const syncNow = () => {
            if (connected || syncing
                || (typeof document !== "undefined" && document.hidden)) return;
            syncing = true;
            api.get(`/chat/messages/${activeConvoId}`, { retry: false })
                .then(({ data }) => applyServerMessages(data))
                .catch(() => {})
                .finally(() => { syncing = false; });
        };
        const fallback = setInterval(syncNow, 7000);
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", syncNow);
        return () => {
            cancelled = true;
            clearInterval(fallback);
            if (typeof document !== "undefined") document.removeEventListener("visibilitychange", syncNow);
        };
    }, [activeConvoId, wsSend, connected]);

    // Load older messages (cursor pagination) when user scrolls to the top
    const loadOlderMessages = useCallback(async () => {
        if (!activeConvoId || loadingOlder === true || hasMoreMessages !== true || messages.length === 0) return;
        const oldestSeq = messages.find((m) => m.seq > 0)?.seq;
        if (!oldestSeq) { setHasMoreMessages(false); return; }
        setLoadingOlder(true);
        try {
            const { data } = await api.get(`/chat/messages/${activeConvoId}`, { params: { before_seq: oldestSeq, limit: 50 } });
            const older = cleanMessages(Array.isArray(data) ? data : (isObj(data) && Array.isArray(data.messages) ? data.messages : itemsOf(data)));
            if (older.length === 0) setHasMoreMessages(false);
            else setMessages((prev) => { const merged = new Map([...older, ...cleanMessages(prev)].map((m) => [m.id, m])); return cleanMessages(Array.from(merged.values()).sort((a, b) => (a.seq || 0) - (b.seq || 0))); });
            if (!(isObj(data) && data.has_more === true)) setHasMoreMessages(false);
        } catch (_) { setHasMoreMessages(false); }
        finally { setLoadingOlder(false); }
    }, [activeConvoId, loadingOlder, hasMoreMessages, messages]);

    // ----------- Fetch presence of active peer -----------
    useEffect(() => {
        if (!activeOtherId) return;
        const peerId = activeOtherId;
        api.get(`/chat/presence/${peerId}`).then(({ data }) => {
            setPresence((p) => ({ ...cleanPresence(p), [peerId]: { online: isObj(data) && data.online === true, last_seen: safeDateTime(isObj(data) ? data.last_seen : null) } }));
        }).catch(() => {});
    }, [activeOtherId]);

    // ----------- WS event subscriptions -----------
    useEffect(() => {
        if (!user) return;
        const offs = [];

        offs.push(subscribe("message", (ev) => {
            const m = cleanMessage(isObj(ev.message) ? ev.message : ev.data);
            if (!m || !m.convo_id) return;
            // Belongs to current convo?
            if (m.convo_id === activeConvoId) {
                setMessages((prev) => {
                    const base = cleanMessages(prev);
                    const idx = base.findIndex((x) => (x.client_message_id && m.client_message_id && x.client_message_id === m.client_message_id) || (String(x.id).startsWith("tmp_") && x.sender_id === m.sender_id && x.text === m.text));
                    if (idx >= 0) {
                        const next = base.slice();
                        next[idx] = m;
                        return cleanMessages(next);
                    }
                    if (base.some((x) => x.id === m.id)) return base;
                    return cleanMessages([...base, m]);
                });
                if (m.sender_id !== user.id) {
                    playPing();
                    // Immediately mark conversation as read since we're viewing it
                    if (m.seq > 0) {
                        wsSend({ type: "read", convo_id: activeConvoId, seq: m.seq });
                        const body = receiptsBody(m.seq);
                        if (body) api.put(`/chat/conversations/${activeConvoId}/state`, body).catch(() => {});
                        if (body && !connected) {
                            api.post(`/chat/conversations/${activeConvoId}/receipts`, body).catch(() => {});
                        }
                    }
                }
                // Only auto-scroll when the USER sent the message. Never force-
                // scroll for incoming messages — let the user read in peace.
                if (m.sender_id === user.id) {
                    setTimeout(() => scrollToBottom(true), 20);
                }
            } else {
                // Update conversations list with new last message
                setConvos((cs) => {
                    const baseList = cleanConvos(cs);
                    const idx = baseList.findIndex((c) => c.id === m.convo_id);
                    const others = idx >= 0 ? baseList.filter((_, i) => i !== idx) : baseList;
                    const base = idx >= 0 ? baseList[idx] : { id: m.convo_id, other: { id: m.sender_id, name: tr("مستخدم") }, unread: 0 };
                    return cleanConvos([{ ...base, last_message: m.text || tr("[وسائط]"), last_ts: m.ts, unread: safeInt(base.unread, 100000) + (m.sender_id !== user.id ? 1 : 0) }, ...others]);
                });
            }
        }));

        offs.push(subscribe("typing", (ev) => {
            if (!activeOther || safeId(ev.from) !== activeOther.id || (ev.convo_id && safeConvoId(ev.convo_id) !== activeConvoId)) return;
            setPeerTyping(ev.is_typing === true);
            setPeerActivity(ev.kind === "recording" ? "recording" : "typing");
            if (peerTypingTimer.current) clearTimeout(peerTypingTimer.current);
            if (ev.is_typing === true) peerTypingTimer.current = setTimeout(() => setPeerTyping(false), 4000);
        }));

        offs.push(subscribe("presence", (ev) => {
            const uid = safeId(ev.user_id);
            if (!uid) return;
            setPresence((p) => ({ ...cleanPresence(p), [uid]: { online: ev.online === true, last_seen: safeDateTime(ev.last_seen) } }));
        }));

        offs.push(subscribe("receipts", (ev) => {
            if (safeConvoId(ev.convo_id) !== activeConvoId) return;
            setMessages((prev) => cleanMessages(applyReceipts(cleanMessages(prev), ev, user.id)));
        }));

        // Reactions WS — peer reacted on a message in our convo.
        offs.push(subscribe("reaction", (ev) => {
            if (ev.convo_id && safeConvoId(ev.convo_id) !== activeConvoId) return;
            const mid = safeMsgId(ev.message_id);
            if (!mid) return;
            setMessages((prev) => cleanMessages(prev).map((m) => m.id === mid ? { ...m, reactions: cleanReactions(ev.reactions) } : m));
        }));

        offs.push(subscribe("message_edited", (ev) => {
            const mid = safeMsgId(ev.message_id);
            if (!mid) return;
            setMessages((prev) => cleanMessages(prev).map((m) => m.id === mid && !m.deleted ? { ...m, text: safeStr(ev.text, CHAT_TEXT_MAX), edited_at: safeDateTime(ev.edited_at) } : m));
        }));

        offs.push(subscribe("message_deleted", (ev) => {
            const mid = safeMsgId(ev.message_id);
            if (!mid) return;
            setMessages((prev) => cleanMessages(prev).map((m) => m.id === mid ? {
                ...m, deleted: true, deleted_at: safeDateTime(ev.deleted_at), text: null, image: null, voice: null, video: null, document: null, media: null, location: null, reply_to: null, reactions: {}, pending: false,
            } : m));
        }));

        return () => {
            offs.forEach((off) => { try { if (typeof off === "function") off(); } catch (_) {} });
            if (peerTypingTimer.current) clearTimeout(peerTypingTimer.current);
        };
    }, [user, subscribe, activeConvoId, activeOther, scrollToBottom, wsSend, tr, connected]);

    // ----------- Send message -----------
    const send = async (extraArg = {}) => {
        const extra = isObj(extraArg) ? extraArg : {};
        if (!activeOther || !user || peerBlocked === true) return;
        const text = safeStr(extra.text !== undefined && extra.text !== null ? extra.text : safeInput, CHAT_TEXT_MAX).trim();
        const extraImage = safeUrl(extra.image) || null;
        const extraVoice = safeUrl(extra.voice) || null;
        const extraMedia = cleanChatMedia(extra.media);
        const extraLocation = cleanLocation(extra.location);
        if (editing && !extraImage && !extraVoice && !extraMedia && !extraLocation) {
            if (!text || editing.deleted || String(editing.id).startsWith("tmp_")) return;
            if (!claimAction(`edit:${editing.id}`)) return;
            const target = editing;
            setEditing(null); setInput("");
            try {
                const { data } = await api.patch(`/chat/messages/${target.id}`, { text });
                setMessages((prev) => cleanMessages(prev).map((x) => x.id === target.id ? { ...x, text: safeStr(isObj(data) && isObj(data.message) ? data.message.text : isObj(data) ? data.text : text, CHAT_TEXT_MAX), edited_at: safeDateTime(isObj(data) && isObj(data.message) ? data.message.edited_at : isObj(data) ? data.edited_at : null) } : x));
            } catch (e) {
                const blocked = parseChatBlocked(e);
                if (blocked) {
                    setInput(text);
                    setChatBlocked({ verdict: blocked, draft: text });
                } else {
                    toast.error(e && e.response && e.response.status === 409 ? tr("انتهت مهلة التعديل (15 دقيقة)") : tr("تعذر تعديل الرسالة"));
                }
            } finally { releaseAction(`edit:${target.id}`); }
            return;
        }
        if (!text && !extraImage && !extraVoice && !extraMedia && !extraLocation) return;
        const sendKey = `send:${activeOther.id}:${text}:${extraImage || ""}:${extraVoice || ""}:${extraMedia ? extraMedia.id || extraMedia.url : ""}:${extraLocation ? `${extraLocation.lat},${extraLocation.lng}` : ""}`;
        if (!claimAction(sendKey)) return;
        try {
        return await sendClaimed({ text, extraImage, extraVoice, extraMedia, extraLocation, guardianAck: extra.guardianAck === true });
        } finally { releaseAction(sendKey); }
    };
    const sendClaimed = async ({ text, extraImage, extraVoice, extraMedia, extraLocation, guardianAck }) => {
        const extra = { image: extraImage, voice: extraVoice, media: extraMedia || null, location: extraLocation, guardianAck };
        // Novel3 guardian: pre-send scam-pattern hold (10s). The
        // message is NOT sent until the user reports or confirms
        // "I understand, continue" after the hold; server chat law
        // (flags/hard blocks) is unchanged.
        if (text && !extra.guardianAck) {
            try {
                const { data } = await api.post("/chat/guardian/check",
                    { text });
                if (isObj(data) && data.risk === true) {
                    const holdSeconds = Math.min(60, Math.max(1, safeInt(data.hold_seconds, 60) || 10));
                    setGuardian(cleanGuardian({ text, patterns: Array.isArray(data.patterns) ? data.patterns : [],
                        holdUntil: Date.now() + holdSeconds * 1000 }));
                    return;
                }
            } catch (_) { /* guardian is advisory; never trap send */ }
        }
        if (!extra.image && !extra.voice && !extra.media && !extra.location) { setInput(""); persistDraft(""); }
        if (inputRef.current) inputRef.current.style.height = "auto";

        const replySnapshot = replyTo && !replyTo.deleted ? {
            id: replyTo.id, text: replyTo.text, image: replyTo.image,
            voice: replyTo.voice, video: replyTo.video, document: replyTo.document,
            kind: replyTo.kind,
            sender_name: replyTo.sender_id === user.id ? tr("أنت") : (activeOther.name || tr("الطرف الآخر")),
        } : null;
        setReplyTo(null);

        const tmpId = `tmp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const clientMessageId = `${user.id}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
        const optimistic = cleanMessage({
            id: tmpId, client_message_id: clientMessageId, sender_id: user.id, receiver_id: activeOther.id,
            text: text || null, image: extra.image || null, voice: extra.voice || null,
            video: extra.media && extra.media.kind === "video" ? extra.media.url : null,
            document: extra.media && extra.media.kind === "document" ? extra.media.url : null,
            kind: extra.media ? extra.media.kind : extra.location ? "location" : "text",
            media: extra.media || null, media_id: extra.media ? extra.media.id : null,
            location: extra.location || null, reply_to: replySnapshot,
            ts: new Date().toISOString(), pending: true,
        });
        setMessages((m) => cleanMessages([...cleanMessages(m), optimistic]));
        isAtBottomRef.current = true;
        setTimeout(() => scrollToBottom(true), 20);
        setTimeout(() => inputRef.current?.focus(), 30);

        if (text && !extra.image && !extra.voice && !extra.media && !extra.location
            && typeof navigator !== "undefined" && !navigator.onLine
            && screenQueueRef.current) {
            const item = await screenQueueRef.current.queue.enqueue({
                receiver_id: activeOther.id, listing_id: initialListing || null,
                text, reply_to: replySnapshot?.id || null,
                client_message_id: clientMessageId,
            }).catch(() => null);
            setMessages((m) => cleanMessages(m).map((x) => x.id === tmpId
                ? (item ? { ...x, pending: true, queued: true, failed: false }
                        : { ...x, pending: false, failed: true }) : x));
            return;
        }
        try {
            const { data: msg } = await api.post("/chat/send", {
                receiver_id: activeOther.id,
                listing_id: initialListing || null,
                client_message_id: clientMessageId,
                kind: extra.media ? extra.media.kind : extra.location ? "location" : "text",
                text: text || "",
                media_id: extra.media ? extra.media.id : null,
                location: extra.location || null,
                reply_to: replySnapshot ? { id: replySnapshot.id } : null,
            });
            const sent = cleanMessage(isObj(msg) && isObj(msg.message) ? msg.message : msg);
            if (sent) {
                setMessages((m) => cleanMessages(cleanMessages(m).map((x) => x.id === tmpId ? sent : x)));
                if (sent.convo_id) setActiveConvoId(sent.convo_id);
            } else {
                setMessages((m) => cleanMessages(m).map((x) => x.id === tmpId ? { ...x, pending: false, failed: true } : x));
            }
            setChatBlocked(null);
        } catch (e) {
            const blocked = parseChatBlocked(e);
            if (blocked) {
                // Appeal-safe: draft back in the input for edit &
                // resend, optimistic bubble removed (never sent).
                setMessages((m) => cleanMessages(m).filter((x) => x.id !== tmpId));
                setInput(text);
                setChatBlocked({ verdict: blocked, draft: text });
            } else if (text && !extra.image && !extra.voice && !extra.media && !extra.location && screenQueueRef.current) {
                // Offline/transient failure: persist in the country-scoped
                // outbox with the SAME client_message_id (idempotent retry).
                const item = await screenQueueRef.current.queue.enqueue({
                    receiver_id: activeOther.id,
                    listing_id: initialListing || null,
                    text,
                    reply_to: replySnapshot?.id || null,
                    client_message_id: clientMessageId,
                }).catch(() => null);
                setMessages((m) => cleanMessages(m).map((x) => x.id === tmpId
                    ? (item ? { ...x, pending: true, queued: true, failed: false }
                            : { ...x, pending: false, failed: true }) : x));
            } else if (extra.media || extra.location) {
                // S21: media/location sends queue durably too, same
                // client_message_id, drained globally on reconnect.
                const queued = await enqueueSyncTask({
                    kind: "chat_media",
                    lane: `chat:${activeOther.id}`,
                    idempotency_key: clientMessageId,
                    payload: {
                        receiver_id: activeOther.id,
                        listing_id: initialListing || null,
                        kind: extra.media ? extra.media.kind : "location",
                        media_id: extra.media ? extra.media.id : null,
                        location: extra.location || null,
                        text: text || "",
                        reply_to: replySnapshot?.id || null,
                    },
                }).catch(() => null);
                setMessages((m) => cleanMessages(m).map((x) => x.id === tmpId
                    ? (queued && queued.ok
                        ? { ...x, pending: true, queued: true, failed: false }
                        : { ...x, pending: false, failed: true }) : x));
            } else {
                setMessages((m) => cleanMessages(m).map((x) => x.id === tmpId ? { ...x, pending: false, failed: true } : x));
            }
        }
    };

    const retryFailedMessage = async (message) => {
        const clean = cleanMessage(message);
        if (!activeOther || !clean || !clean.failed || peerBlocked === true) return;
        if (!claimAction(`retry:${clean.id}`)) return;
        const clientMessageId = clean.client_message_id || (String(clean.id).startsWith("tmp_") ? clean.id : `retry_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
        setMessages((items) => cleanMessages(items).map((item) => item.id === clean.id ? { ...item, pending: true, failed: false, client_message_id: clientMessageId } : item));
        try {
            const { data } = await api.post("/chat/send", {
                receiver_id: clean.receiver_id || activeOther.id,
                listing_id: clean.listing_id || null,
                kind: clean.media ? clean.media.kind : clean.location ? "location" : "text",
                text: clean.text || "",
                media_id: clean.media ? clean.media.id : null,
                location: clean.location || null,
                reply_to: clean.reply_to ? { id: clean.reply_to.id } : null,
                client_message_id: clientMessageId,
            });
            const sent = cleanMessage(isObj(data) && isObj(data.message) ? data.message : data);
            setMessages((items) => cleanMessages(items).map((item) => item.id === clean.id ? (sent ? { ...sent, pending: false, failed: false } : { ...item, pending: false, failed: true }) : item));
        } catch (e) {
            const blocked = parseChatBlocked(e);
            if (blocked) {
                setMessages((items) => cleanMessages(items).filter((item) => item.id !== clean.id));
                setInput(clean.text || "");
                setChatBlocked({ verdict: blocked, draft: clean.text || "" });
            } else {
                setMessages((items) => cleanMessages(items).map((item) => item.id === clean.id ? { ...item, pending: false, failed: true } : item));
            }
        } finally { releaseAction(`retry:${clean.id}`); }
    };

    // ----------- Typing notify (debounced) -----------
    const notifyTyping = useCallback((isTyping) => {
        if (!activeOther) return;
        wsSend({ type: "typing", to: activeOther.id, convo_id: activeConvoId, is_typing: isTyping === true });
    }, [activeConvoId, activeOther, wsSend]);

    const onInputChange = (e) => {
        const value = safeStr(e && e.target ? e.target.value : "", CHAT_TEXT_MAX);
        setInput(value);
        persistDraft(value);
        try {
            e.target.style.height = "auto";
            const h = Number.isFinite(e.target.scrollHeight) ? Math.min(e.target.scrollHeight, 120) : 120;
            e.target.style.height = h + "px";
        } catch (_) {}
        // Throttle typing event — fire "typing=true" once, schedule "false" after 2s idle
        notifyTyping(true);
        if (typingDebounce.current) clearTimeout(typingDebounce.current);
        typingDebounce.current = setTimeout(() => notifyTyping(false), 2000);
    };

    // ----------- Media (image/voice/video/document/location) -----------
    // Caps mirror workers/src/media.mjs MEDIA_CAPS exactly; the server
    // re-validates kind/mime/size/duration at upload intent, so a
    // client bypass still fails closed there.
    const CHAT_MEDIA_CAPS = {
        image: { kind: "image", maxBytes: 15 * 1024 * 1024, mimes: ["image/jpeg", "image/png", "image/webp"] },
        voice: { kind: "audio", maxBytes: 20 * 1024 * 1024, mimes: ["audio/mp4", "audio/mpeg", "audio/webm"] },
        video: { kind: "video", maxBytes: 60 * 1024 * 1024, mimes: ["video/mp4", "video/webm", "video/quicktime"] },
        document: { kind: "document", maxBytes: 10 * 1024 * 1024, mimes: ["application/pdf", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"] },
    };
    const probeVideoDurationMs = (file) => new Promise((resolve) => {
        try {
            const url = URL.createObjectURL(file);
            const el = document.createElement("video");
            el.preload = "metadata";
            el.onloadedmetadata = () => { const d = el.duration; URL.revokeObjectURL(url); resolve(Number.isFinite(d) && d > 0 ? Math.round(d * 1000) : null); };
            el.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
            el.src = url;
        } catch (_) { resolve(null); }
    });
    const uploadAndSend = async (file, type, knownDurationMs) => {
        const cap = CHAT_MEDIA_CAPS[type];
        if (!file || !cap || peerBlocked === true) return;
        const mime = typeof file.type === "string" ? file.type.split(";")[0].trim().toLowerCase() : "";
        if (!cap.mimes.includes(mime === "image/jpg" ? "image/jpeg" : mime)) { toast.error(tr("فشل الرفع")); return; }
        if (!(typeof file.size === "number" && Number.isFinite(file.size) && file.size > 0 && file.size <= cap.maxBytes)) { toast.error(tr("فشل الرفع")); return; }
        if (!claimAction(`upload:${type}:${file.name || ""}:${file.size}`)) return;
        let queuedFile = file;
        let queuedDurationMs = null;
        try {
            // Media compression wiring: images are re-encoded (1600px
            // WebP, EXIF stripped) before upload; fail closed on an
            // unreadable/oversize image instead of uploading the original.
            let uploadFile = file;
            if (type === "image") {
                const compressed = await compressImageFile(file);
                if (!compressed || !compressed.file) { toast.error(tr("فشل الرفع")); return; }
                uploadFile = compressed.file;
                queuedFile = uploadFile;
            }
            let durationMs = Number.isFinite(knownDurationMs) && knownDurationMs > 0
                ? Math.round(knownDurationMs) : null;
            if (type === "video") {
                durationMs = await probeVideoDurationMs(file);
                if (!durationMs || durationMs > 60000) { toast.error(tr("فشل الرفع")); return; }
                queuedDurationMs = durationMs;
            }
            const out = await uploadSignedFile({
                api, file: uploadFile,
                kind: cap.kind,
                scope: "chat",
                durationMs: durationMs || undefined,
            });
            const media = cleanChatMedia(isObj(out) && isObj(out.media)
                ? { ...out.media, url: out.url, thumb_url: out.thumb_url }
                : null);
            if (media && media.id) send({ media });
            else toast.error(tr("فشل الرفع"));
        } catch (_) {
            // S21: persist the file + queue chat_media; kill/close
            // no longer loses a picked photo/voice/video/document.
            let queued = false;
            try {
                const blobId = makeIdempotencyKey("blob");
                const stored = await putMediaBlob(blobId, queuedFile, { name: file.name });
                if (stored.ok && activeOther) {
                    const r = await enqueueSyncTask({
                        kind: "chat_media",
                        lane: `chat:${activeOther.id}`,
                        blob_ref: blobId,
                        payload: {
                            receiver_id: activeOther.id,
                            listing_id: initialListing || null,
                            kind: cap.kind,
                            duration_ms: queuedDurationMs,
                            text: "",
                        },
                    });
                    queued = r.ok === true;
                }
            } catch (_) { queued = false; }
            toast.error(queued ? tr("حُفظ على الجهاز وسيُرسل عند عودة الاتصال") : tr("فشل الرفع"));
        }
        finally { releaseAction(`upload:${type}:${file.name || ""}:${file.size}`); }
    };
    const sendLiveLocation = async () => {
        if (!activeOther || peerBlocked === true || !claimAction("live-location")) return;
        if (typeof navigator === "undefined" || !navigator.geolocation) { releaseAction("live-location"); toast.error(tr("المتصفح لا يدعم تحديد الموقع")); return; }
        if (!await confirmDialog(tr("شارك موقعك الحي لمدة 15 دقيقة. هل تريد المتابعة؟"))) return;
        navigator.geolocation.getCurrentPosition(
            async (pos) => {
                try {
                    const lat = safeLat(pos && pos.coords && pos.coords.latitude), lng = safeLng(pos && pos.coords && pos.coords.longitude);
                    if (lat == null || lng == null) throw new Error("bad coords");
                    const body = liveLocationBody({
                        receiverId: activeOther.id, listingId: initialListing,
                        lat, lng,
                        clientMsgId: `live_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
                    });
                    if (!body) throw new Error("bad coords");
                    const { data } = await api.post("/chat/location-share", body);
                    const created = parseLiveShareCreated(data);
                    if (!created) throw new Error("bad share");
                    const shareId = created.share_id;
                    if (created.conversation_id) setActiveConvoId(created.conversation_id);
                    const serverMsg = cleanMessage(created.message);
                    const msg = serverMsg && serverMsg.location ? serverMsg : cleanMessage({
                        id: serverMsg ? serverMsg.id : `live_${shareId}`,
                        convo_id: created.conversation_id || activeConvoId, sender_id: user.id,
                        receiver_id: activeOther.id, text: null, kind: "location",
                        seq: serverMsg ? serverMsg.seq : 0,
                        location: { lat: created.lat != null ? created.lat : lat, lng: created.lng != null ? created.lng : lng, live_share_id: shareId, expires_at: created.expires_at },
                        ts: new Date().toISOString(), read: false,
                    });
                    if (msg) setMessages((prev) => cleanMessages([...cleanMessages(prev), msg]));
                    toast.success(tr("تمت مشاركة موقعك الحي"));
                } catch (e) { toast.error(errorDetail(e, tr("تعذر مشاركة الموقع الحي"))); }
                finally { releaseAction("live-location"); }
            },
            () => { releaseAction("live-location"); toast.error(tr("تعذر الوصول للموقع")); }
        );
    };
    // D2: keep live location shares actually live. Sender: watchPosition ->
    // PATCH /chat/location-share/{id} (throttled). Receiver: poll
    // GET /chat/location-share/{id} and refresh the maps link. Keyed by the
    // active share ids + conversation, so stop / expiry / conversation
    // switch / unmount all tear the watchers and timers down.
    const liveShareKey = useMemo(() => messages
        .filter((m) => m.location && m.location.live_share_id && (!m.convo_id || m.convo_id === activeConvoId) && (!m.location.expires_at || new Date(m.location.expires_at).getTime() > Date.now()))
        .map((m) => `${m.location.live_share_id}:${m.sender_id === user?.id ? "mine" : "theirs"}:${m.location.expires_at || ""}`)
        .sort().join("|"), [messages, user?.id, activeConvoId]);
    useEffect(() => {
        if (!liveShareKey || (typeof navigator === "undefined" || !navigator.geolocation) && !liveShareKey.includes(":theirs:")) return undefined;
        let cancelled = false;
        const watchers = [];
        const timers = [];
        const markEnded = (shareId) => setMessages((prev) => cleanMessages(prev).map((x) => x.location && x.location.live_share_id === shareId
            ? { ...x, location: { ...x.location, expires_at: new Date().toISOString() } } : x));
        for (const part of liveShareKey.split("|")) {
            const [rawShareId, owner, ...rest] = part.split(":");
            const shareId = safeId(rawShareId);
            if (!shareId) continue;
            const expiresAt = rest.join(":"); // ISO timestamps contain colons
            const msLeft = expiresAt && safeDateTime(expiresAt) ? new Date(expiresAt).getTime() - Date.now() : 15 * 60 * 1000;
            if (msLeft <= 0) continue;
            timers.push(setTimeout(() => { if (!cancelled) markEnded(shareId); }, Math.min(msLeft, 15 * 60 * 1000)));
            if (owner === "mine") {
                if (!navigator.geolocation) continue;
                let lastSent = 0;
                let lastLat = null;
                let lastLng = null;
                const watchId = navigator.geolocation.watchPosition((pos) => {
                    const now = Date.now();
                    if (cancelled || now - lastSent < 10000) return;
                    const lat = safeLat(pos && pos.coords && pos.coords.latitude), lng = safeLng(pos && pos.coords && pos.coords.longitude);
                    if (lat == null || lng == null) return;
                    // Stationary sender (quota audit post-757): a
                    // PATCH every 10s to report the same spot is a
                    // D1 write for nothing. Skip while moved <25m
                    // and the last send is <60s old; the 60s
                    // heartbeat still proves the share is alive.
                    if (lastLat != null && now - lastSent < 60000) {
                        const dLat = (lat - lastLat) * 111320;
                        const dLng = (lng - lastLng) * 111320
                            * Math.cos(lat * Math.PI / 180);
                        if (dLat * dLat + dLng * dLng < 25 * 25) return;
                    }
                    lastSent = now;
                    lastLat = lat;
                    lastLng = lng;
                    setMessages((prev) => cleanMessages(prev).map((x) => x.location && x.location.live_share_id === shareId
                        ? { ...x, location: { ...x.location, lat, lng } } : x));
                    api.patch(`/chat/location-share/${shareId}`, { lat, lng })
                        .catch((e) => { if (!cancelled && e && e.response && [404, 409].includes(e.response.status)) markEnded(shareId); });
                }, () => {}, { enableHighAccuracy: true, maximumAge: 10000 });
                watchers.push(watchId);
            } else {
                const poll = () => {
                    if (typeof document !== "undefined" && document.hidden) return;
                    api.get(`/chat/location-share/${shareId}`, { retry: false }).then(({ data }) => {
                        if (cancelled) return;
                        const share = parseLiveShare(data);
                        const lat = share ? safeLat(share.lat) : null, lng = share ? safeLng(share.lng) : null;
                        if (!share || share.active !== true || lat == null || lng == null) { markEnded(shareId); return; }
                        setMessages((prev) => cleanMessages(prev).map((x) => x.location && x.location.live_share_id === shareId
                            ? { ...x, location: { ...x.location, lat, lng, expires_at: share.expires_at || x.location.expires_at } } : x));
                    }).catch((e) => { if (!cancelled && e && e.response && e.response.status === 404) markEnded(shareId); });
                };
                poll();
                timers.push(setInterval(poll, 15000));
                if (typeof document !== "undefined") {
                    document.addEventListener("visibilitychange", poll);
                    timers.push({ __visibilityPoll: poll });
                }
            }
        }
        return () => {
            cancelled = true;
            watchers.forEach((id) => { try { if (typeof navigator !== "undefined" && navigator.geolocation) navigator.geolocation.clearWatch(id); } catch (_) {} });
            timers.forEach((id) => {
                if (id && id.__visibilityPoll) {
                    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", id.__visibilityPoll);
                } else { clearInterval(id); clearTimeout(id); }
            });
        };
    }, [liveShareKey, activeConvoId]);

    const stopLiveShare = async (m) => {
        const clean = cleanMessage(m);
        const shareId = clean && clean.location ? clean.location.live_share_id : null;
        if (!clean || !shareId || !claimAction(`stop-live:${shareId}`)) return;
        try {
            await api.post(`/chat/location-share/${shareId}/stop`);
            setMessages((prev) => cleanMessages(prev).map((x) => x.id === clean.id && x.location ? { ...x, location: { ...x.location, expires_at: new Date().toISOString() } } : x));
            toast.success(tr("تم إيقاف مشاركة الموقع الحي"));
        } catch (_) { toast.error(tr("تعذر إيقاف مشاركة الموقع الحي")); }
        finally { releaseAction(`stop-live:${shareId}`); }
    };
    const sendLocation = async () => {
        if (peerBlocked === true) return;
        if (typeof navigator === "undefined" || !navigator.geolocation) { toast.error(tr("المتصفح لا يدعم تحديد الموقع")); return; }
        if (!await confirmDialog(tr("شارك موقعك فقط بعد الاتفاق على الصفقة. هل تريد المتابعة؟"))) return;
        navigator.geolocation.getCurrentPosition(
            (pos) => { const lat = safeLat(pos && pos.coords && pos.coords.latitude), lng = safeLng(pos && pos.coords && pos.coords.longitude); if (lat != null && lng != null) send({ text: "📍 موقعي", location: { lat, lng } }); else toast.error(tr("تعذر الوصول للموقع")); },
            () => toast.error(tr("تعذر الوصول للموقع"))
        );
    };
    const startRecord = async () => {
        if (recording === true || peerBlocked === true) return;
        try {
            if (typeof navigator === "undefined" || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === "undefined") throw new Error("unsupported");
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const mr = new MediaRecorder(stream); const chunks = [];
            const startedAt = Date.now();
            mr.ondataavailable = (e) => { try { if (e && e.data && e.data.size) chunks.push(e.data); } catch (_) {} };
            mr.onstop = async () => {
                // S11: honour the recorder's real mime (Safari = mp4,
                // Chrome = webm) instead of mislabelling everything
                // webm, and send the measured duration.
                const rawMime = typeof mr.mimeType === "string"
                    ? mr.mimeType.split(";")[0].trim().toLowerCase() : "";
                const mime = ["audio/mp4", "audio/webm", "audio/mpeg"].includes(rawMime)
                    ? rawMime : "audio/webm";
                const ext = mime === "audio/mp4" ? "m4a" : mime === "audio/mpeg" ? "mp3" : "webm";
                const blob = new Blob(chunks, { type: mime });
                const file = new File([blob], `voice_${Date.now()}.${ext}`, { type: mime });
                await uploadAndSend(file, "voice", Date.now() - startedAt);
                try { stream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} }); } catch (_) {}
            };
            mr.start(); recorderRef.current = mr; setRecording(true);
            wsSend({ type: "typing", to: activeOther ? activeOther.id : null, convo_id: activeConvoId, is_typing: true, kind: "recording" });
        } catch (_) { toast.error(tr("تعذر الوصول للميكروفون")); }
    };
    const stopRecord = () => { try { if (recorderRef.current && typeof recorderRef.current.stop === "function") recorderRef.current.stop(); } catch (_) {} recorderRef.current = null; setRecording(false); wsSend({ type: "typing", to: activeOther ? activeOther.id : null, convo_id: activeConvoId, is_typing: false, kind: "recording" }); };

    // Axis-5: pin/archive/mute, star, privacy, in-thread search.
    const toggleConvoState = async (c, patch) => {
        const clean = cleanConvo(c);
        if (!clean || !isObj(patch)) return;
        const safePatch = {};
        for (const k of ["pinned","archived","muted"]) { try { if (typeof patch[k] === "boolean") safePatch[k] = patch[k]; } catch (_) {} }
        if (!Object.keys(safePatch).length || !claimAction(`convo-state:${clean.id}`)) return;
        // Optimistic pin/mute/archive with rollback on failure.
        const prevRow = clean;
        const applyRow = (row) => setConvos((prev) => {
            const base = cleanConvos(prev).filter((x) => x.id !== clean.id);
            const next = row.archived === (showArchived === true) ? [...base, row] : base;
            return cleanConvos(next.sort((a, b) => ((b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)) || String(b.last_ts || "").localeCompare(String(a.last_ts || ""))));
        });
        applyRow({ ...clean, ...safePatch });
        try {
            const { data } = await api.put(`/chat/conversations/${clean.id}/state`, safePatch);
            setConvos((prev) => {
                const next = cleanConvos(prev).map((x) => x.id === clean.id ? { ...x, pinned: isObj(data) && data.pinned === true, archived: isObj(data) && data.archived === true, muted: isObj(data) && data.muted === true } : x);
                return cleanConvos(next.filter((x) => x.archived === (showArchived === true))
                    .sort((a, b) => ((b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)) || String(b.last_ts || "").localeCompare(String(a.last_ts || ""))));
            });
        } catch (_) { applyRow(prevRow); toast.error(tr("تعذر تحديث المحادثة")); }
        finally { releaseAction(`convo-state:${clean.id}`); }
    };
    const toggleStar = async (msg) => {
        const clean = cleanMessage(msg);
        if (!clean || !user || String(clean.id).startsWith("tmp_") || !claimAction(`star:${clean.id}`)) return;
        try {
            const { data } = await api.post(`/chat/messages/${clean.id}/star`);
            const starredNow = isObj(data) && data.starred === true;
            setMessages((prev) => cleanMessages(prev).map((x) => x.id === clean.id
                ? { ...x, starred_by: starredNow ? [...new Set([...x.starred_by, user.id])] : x.starred_by.filter((id) => id !== user.id) }
                : x));
        } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
        finally { releaseAction(`star:${clean.id}`); }
    };
    const loadPrivacy = async () => {
        setShowPrivacy((v) => v !== true);
        if (!privacy && claimAction("privacy-load")) { try { const { data } = await api.get("/chat/privacy"); setPrivacy(cleanPrivacy(data)); } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); } finally { releaseAction("privacy-load"); } }
    };
    const savePrivacy = async (patch) => {
        if (!isObj(patch)) return;
        const safePatch = {};
        try { if (["everyone","partners","nobody"].includes(patch.last_seen)) safePatch.last_seen = patch.last_seen; } catch (_) {}
        for (const k of ["online","read_receipts","typing"]) { try { if (typeof patch[k] === "boolean") safePatch[k] = patch[k]; } catch (_) {} }
        if (!Object.keys(safePatch).length || !claimAction("privacy-save")) return;
        setPrivacy(cleanPrivacy({ ...(privacy || {}), ...safePatch }));
        try { const { data } = await api.put("/chat/privacy", safePatch); setPrivacy(cleanPrivacy(data) || cleanPrivacy({ ...(privacy || {}), ...safePatch })); } catch (_) { toast.error(tr("تعذر حفظ الخصوصية")); }
        finally { releaseAction("privacy-save"); }
    };
    const runThreadSearch = async (q) => {
        const query = safeStr(q, 200);
        setThreadSearch({ q: query, results: null });
        if (query.trim().length < 2 || !activeConvoId) return;
        try {
            const { data } = await api.get(`/chat/conversations/${activeConvoId}/search`, { params: { q: query.trim() } });
            setThreadSearch({ q: query, results: cleanMessages(isObj(data) ? data.messages : []) });
        } catch (_) { setThreadSearch({ q: query, results: [] }); }
    };
    // Global search across every own conversation (GET /chat/search):
    // the server only ever returns the caller's own, non-left,
    // non-hidden, non-deleted messages; pages resume via next_cursor.
    const runGlobalSearch = async (q, cursor = null) => {
        const query = safeStr(q, 200);
        const seq = ++globalSearchSeqRef.current;
        if (!cursor) setGlobalSearch({ q: query, results: null, nextCursor: null });
        if (query.trim().length < 2) { setGlobalSearch(null); return; }
        try {
            const params = { q: query.trim(), limit: 20 };
            if (cursor) { params.before_at = cursor.before_at; params.before_id = cursor.before_id; }
            const { data } = await api.get("/chat/search", { params });
            if (globalSearchSeqRef.current !== seq) return; // stale reply
            const page = cleanMessages(isObj(data) ? data.messages : []);
            const nextCursor = cleanSearchCursor(isObj(data) ? data.next_cursor : null);
            setGlobalSearch((prev) => {
                const base = cursor ? cleanGlobalSearch(prev) : null;
                const merged = base && Array.isArray(base.results)
                    ? cleanMessages([...base.results, ...page]) : page;
                return { q: query, results: merged, nextCursor };
            });
        } catch (_) {
            if (globalSearchSeqRef.current === seq && !cursor) {
                setGlobalSearch({ q: query, results: [], nextCursor: null });
            }
        }
    };

    const translateMsg = async (m) => {
        const clean = cleanMessage(m);
        if (!clean || translations[clean.id] || !clean.text || !claimAction(`translate:${clean.id}`)) return;
        setTranslating(clean.id);
        try {
            const { data } = await api.post("/ai/translate", { text: clean.text, target_lang: safeLang(lang) || "ar" });
            const translated = safeStr(isObj(data) ? data.text : "", 10000);
            if (translated) setTranslations((tr2) => ({ ...(isObj(tr2) ? tr2 : {}), [clean.id]: translated }));
        } catch (_) { toast.error(tr("تعذرت الترجمة")); }
        finally { setTranslating(null); releaseAction(`translate:${clean.id}`); }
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
            const ts = m.ts ? new Date(m.ts).getTime() : 0;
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
                if (pending && typeof window !== "undefined") window.localStorage.setItem("hp_pending_guest_action", JSON.stringify(pending));
            } catch (_) {}
        };
        return (
        <div className="p-10 text-center font-arabic" data-testid="chat-guest">
            <p className="mb-4">{tr("يجب تسجيل الدخول لاستخدام الرسائل")}</p>
            {gate.requiresAuth && <Link to={`/login?returnTo=${encodeURIComponent(gate.returnTo && gate.returnTo !== "/login" ? gate.returnTo : "/chat")}`} onClick={stashPending} data-testid="chat-guest-login-btn" className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2 rounded-full font-bold">{t("login")}</Link>}
        </div>
        );
    }

    return (
        <div className="max-w-7xl mx-auto md:px-4 md:py-4 md:pb-6 lg:pb-4">
            <div className="md:grid md:grid-cols-3 md:gap-4 md:h-[calc(100dvh-150px)]">
                {/* Conversations list */}
                <div className={`bg-[var(--surface)] md:rounded-2xl md:border md:border-[var(--border)] md:overflow-y-auto ${activeConvoId ? "hidden md:block" : ""}`}>
                    <div className="p-4 border-b border-[var(--border)] sticky top-0 bg-[var(--surface)] z-10">
                        <div className="flex flex-wrap items-center gap-2">
                            <h1 className="font-arabic font-bold text-lg text-[var(--text)] flex-1 min-w-24">{tr("المحادثات")}</h1>
                            {activeConvoId ? (
                            <span data-testid="chat-connection-badge" role="status" className={`text-[12px] px-2 py-0.5 rounded-pill ${connected ? "bg-[var(--success)]/15 text-[var(--success)]" : "bg-[var(--warning)]/15 text-[var(--warning)]"}`}>
                                <span className={`inline-block w-2 h-2 rounded-full align-middle me-1 ${connected ? "bg-[var(--success)]" : "border border-[var(--warning)]/60"}`} />{connected ? tr("مباشر") : connectionError === "auth" ? tr("انتهت الجلسة") : connectionError === "exhausted" ? tr("انقطع الاتصال المباشر") : tr("جاري إعادة الاتصال...")}
                            </span>
                            ) : null}
                            <button type="button" onClick={toggleStarred} data-testid="chat-starred-toggle" aria-label={tr("الرسائل المميزة")} className={`text-xs px-2 py-1 min-h-11 rounded-full border inline-flex items-center gap-1 ${starred !== null ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "border-[var(--border)] text-[var(--text-muted)]"}`}><Star className="w-4 h-4" />{tr("الرسائل المميزة")}</button>
                            <button type="button" onClick={() => setShowArchived((v) => v !== true)} data-testid="chat-archived-toggle" className={`text-[12px] px-3 min-h-11 rounded-pill hover:bg-[var(--surface-elevated)] border ${showArchived ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "border-[var(--border)] text-[var(--text-muted)]"}`}>{tr("المؤرشفة")}</button>
                            <button type="button" onClick={loadPrivacy} data-testid="chat-privacy-btn" aria-label={tr("خصوصية المحادثة")} className="w-11 h-11 rounded-full bg-[var(--surface-elevated)] text-[var(--text-muted)] flex items-center justify-center"><Shield className="w-4 h-4" /></button>
                        </div>
                        {showPrivacy === true && privacy && (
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
                                        <input type="checkbox" checked={privacy[key] === true} onChange={(e) => savePrivacy({ [key]: e.target.checked })} data-testid={`privacy-${key}`} />
                                    </label>
                                ))}
                            </div>
                        )}
                        <div className="mt-3 flex items-center gap-2 bg-[var(--surface-elevated)] rounded-full px-3">
                            <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                            <input aria-label={tr("بحث في المحادثة")} value={globalSearch ? globalSearch.q : ""}
                                onChange={(e) => runGlobalSearch(e.target.value)}
                                placeholder={tr("بحث في المحادثة")}
                                className="w-full bg-transparent py-2 text-sm outline-none" data-testid="chat-global-search-input" />
                            {globalSearch && (
                                <button type="button" onClick={() => { globalSearchSeqRef.current += 1; setGlobalSearch(null); }}
                                    aria-label={tr("إلغاء")} data-testid="chat-global-search-clear"
                                    className="text-[var(--text-muted)] shrink-0 min-h-11 min-w-11 flex items-center justify-center"><X className="w-4 h-4" /></button>
                            )}
                        </div>
                    </div>
                    {globalSearch && globalSearch.q.trim().length >= 2 ? (
                        <div data-testid="chat-global-search-results">
                            <div className="px-4 pt-3 text-xs font-bold text-[var(--text-muted)]">{tr("نتائج البحث")}</div>
                            {globalSearch.results === null ? (
                                <div className="p-8 text-center text-sm text-[var(--text-muted)] font-arabic-body">{tr("جاري التحميل...")}</div>
                            ) : globalSearch.results.length === 0 ? (
                                <div className="p-8 text-center text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا نتائج — جرّب كلمة أخرى")}</div>
                            ) : globalSearch.results.map((m) => { const c = convos.find((x) => x.id === m.convo_id); const otherId = safeId(m.other_id); const otherName = safeStr(m.other_name, 200); const canOpen = !!(c || (m.convo_id && otherId)); return (
                                <button key={m.id} type="button" data-testid={`global-search-msg-${m.id}`} disabled={!canOpen}
                                    onClick={() => { if (c) { setActiveConvoId(c.id); setActiveOther(c.other); } else if (canOpen) { setActiveConvoId(m.convo_id); setActiveOther({ id: otherId, name: otherName || tr("محادثة"), avatar_url: "", verified: false }); } }}
                                    className="w-full p-3 flex items-start gap-2 text-start border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] disabled:opacity-60">
                                    <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0 mt-0.5" />
                                    <span className="min-w-0"><span className="block text-sm text-[var(--text)] truncate">{m.text || tr("محادثة")}</span>
                                    <span className="block text-xs text-[var(--text-muted)]">{(c && c.other ? c.other.name : otherName) || ""} {(m.ts || "").slice(0, 16).replace("T", " ")}</span></span>
                                </button>); })}
                            {globalSearch.nextCursor && (
                                <button type="button" data-testid="chat-global-search-more"
                                    onClick={() => runGlobalSearch(globalSearch.q, globalSearch.nextCursor)}
                                    className="w-full p-3 text-sm font-bold text-[var(--primary-text)] min-h-11">{tr("عرض المزيد")}</button>
                            )}
                        </div>
                    ) : starred !== null ? (
                        <div data-testid="chat-starred-list">
                            {starred.length === 0 ? <div className="p-8 text-center text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد بيانات بعد")}</div>
                            : starred.map((m) => { const c = convos.find((x) => x.id === m.convo_id); return (
                                <button key={m.id} type="button" data-testid={`starred-msg-${m.id}`} disabled={!c}
                                    onClick={() => { if (c) { setActiveConvoId(c.id); setActiveOther(c.other); } }}
                                    className="w-full p-3 flex items-start gap-2 text-start border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] disabled:opacity-60">
                                    <Star className="w-4 h-4 text-[var(--warning)] fill-current shrink-0 mt-0.5" />
                                    <span className="min-w-0"><span className="block text-sm text-[var(--text)] truncate">{m.text || tr("محادثة")}</span>
                                    <span className="block text-xs text-[var(--text-muted)]">{c && c.other ? c.other.name : ""} {(m.ts || "").slice(0, 16).replace("T", " ")}</span></span>
                                </button>); })}
                        </div>
                    ) : convosState === "loading" && convos.length === 0 ? (
                        <div data-testid="chat-list-skeleton" className="p-4" role="status" aria-label={t("loading")}><Skeleton variant="list" lines={5} /></div>
                    ) : convosState === "error" && convos.length === 0 ? (
                        <div data-testid="chat-list-error" className="p-6">
                            <ErrorState title={tr("تعذر تحميل المحادثات")} retryLabel={tr("إعادة المحاولة")}
                                onRetry={() => { setConvosState("loading"); setConvosRetry((n) => n + 1); }} />
                        </div>
                    ) : convos.length === 0 ? (
                        <div data-testid="chat-list-empty" className="p-8 text-center">
                            <MessageCircle className="w-10 h-10 mx-auto mb-3 text-[var(--text-muted)]" aria-hidden="true" />
                            <p className="text-sm text-[var(--text-muted)] font-arabic-body mb-4">{showArchived ? tr("لا محادثات مؤرشفة") : tr("لا توجد محادثات بعد")}</p>
                            {showArchived
                                ? <button type="button" onClick={() => setShowArchived(false)} className="inline-flex min-h-11 items-center rounded-full bg-[var(--primary)] text-[var(--on-primary)] px-5 font-arabic font-bold text-sm">{tr("المحادثات النشطة")}</button>
                                : <Link to="/search" className="inline-flex min-h-11 items-center rounded-full bg-[var(--primary)] text-[var(--on-primary)] px-5 font-arabic font-bold text-sm">{tr("تصفح الإعلانات")}</Link>}
                        </div>
                    ) : (
                        convos.map((c) => (
                            <div key={c.id} className={`w-full p-3 flex items-center gap-2 hover:bg-[var(--surface-elevated)] border-b border-[var(--border)] ${activeConvoId === c.id ? "bg-[var(--primary)]/10" : ""}`}>
                            <button type="button" data-testid={`convo-${c.id}`} onClick={() => { setActiveConvoId(c.id); setActiveOther(c.other); }} className="flex-1 min-w-0 flex items-center gap-3 text-start">
                                <div className="relative w-11 h-11 shrink-0">
                                    <div className="w-11 h-11 rounded-full bg-[var(--primary)] text-[var(--on-primary)] flex items-center justify-center font-bold font-arabic">{c.other && c.other.name ? c.other.name[0] : "U"}</div>
                                    {c.other && presence[c.other.id] && presence[c.other.id].online && <span className="absolute -bottom-0.5 -end-0.5 w-3.5 h-3.5 rounded-full bg-[var(--success)] border-2 border-[var(--surface)]"></span>}
                                </div>
                                <div className="flex-1 min-w-0">
                                    <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{c.other && c.other.name ? c.other.name : tr("محادثة")}</div>
                                    <div className="text-xs text-[var(--text-muted)] font-arabic-body truncate">{c.last_message}</div>
                                </div>
                                {c.unread > 0 && <span data-testid="chat-unread-badge" className="bg-[var(--notify)] text-[var(--on-notify)] text-[12px] rounded-full min-w-5 h-5 px-1 flex items-center justify-center font-bold">{c.unread > 99 ? "99+" : c.unread}</span>}
                            </button>
                            <div className="flex flex-row gap-0.5 shrink-0">
                                <button type="button" onClick={() => toggleConvoState(c, { pinned: !c.pinned })} data-testid={`convo-pin-${c.id}`} aria-label={c.pinned ? tr("إلغاء التثبيت") : tr("تثبيت المحادثة")} title={c.pinned ? tr("مثبتة") : tr("تثبيت المحادثة")} className={`min-w-11 min-h-11 rounded-pill flex items-center justify-center ${c.pinned ? "bg-[var(--primary)]/15 text-[var(--primary-text)]" : "text-[var(--text-muted)] hover:bg-[var(--surface-elevated)]"}`}><Pin className="w-4 h-4" /></button>
                                <button type="button" onClick={() => toggleConvoState(c, { muted: !c.muted })} data-testid={`convo-mute-${c.id}`} aria-label={c.muted ? tr("إلغاء الكتم") : tr("كتم الإشعارات")} title={c.muted ? tr("مكتومة") : tr("كتم الإشعارات")} className={`min-w-11 min-h-11 rounded-pill flex items-center justify-center ${c.muted ? "bg-[var(--warning)]/15 text-[var(--warning)]" : "text-[var(--text-muted)] hover:bg-[var(--surface-elevated)]"}`}><BellOff className="w-4 h-4" /></button>
                                <button type="button" onClick={() => toggleConvoState(c, { archived: !c.archived })} data-testid={`convo-archive-${c.id}`} aria-label={c.archived ? tr("إلغاء الأرشفة") : tr("أرشفة المحادثة")} className="min-w-11 min-h-11 rounded-pill flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface-elevated)]"><Archive className="w-4 h-4" /></button>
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
                                <button type="button" onClick={() => { setActiveConvoId(null); setActiveOther(null); }} className="min-w-11 min-h-11 -ms-2 flex items-center justify-center rounded-pill text-[var(--text-muted)] hover:text-[var(--primary-text)] md:hidden" aria-label={tr("رجوع")} data-testid="chat-back-btn"><ChevronRight className="w-5 h-5 rtl:rotate-180" /></button>
                                <div className="w-10 h-10 rounded-full bg-[var(--primary)] text-[var(--on-primary)] flex items-center justify-center font-bold font-arabic text-sm shadow">{activeOther.name ? activeOther.name[0] : "U"}</div>
                                <div className="flex-1 min-w-0">
                                    <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{activeOther.name}</div>
                                    <div className="text-xs text-[var(--text-muted)] font-arabic-body" data-testid="presence-status">
                                        {peerTyping === true ? <span className="text-[var(--success)]">{peerActivity === "recording" ? tr("يسجل رسالة صوتية...") : tr("يكتب الآن...")}</span>
                                          : peerPresence && peerPresence.online ? <span className="text-[var(--success)]"><span className="inline-block w-2 h-2 rounded-full bg-[var(--success)] align-middle me-1" />{tr("متصل الآن")}</span>
                                          : peerPresence && peerPresence.last_seen ? `${tr("آخر ظهور")} ${formatLastSeen(peerPresence.last_seen, lang)}`
                                          : ""}
                                    </div>
                                </div>
                                <button type="button" onClick={() => setThreadSearch(threadSearch ? null : { q: "", results: null })} className="w-11 h-11 rounded-full bg-[var(--surface-elevated)] text-[var(--text-muted)] flex items-center justify-center shrink-0" aria-label={tr("بحث في المحادثة")} data-testid="chat-thread-search-btn"><Search className="w-4 h-4" /></button>
                                <button type="button" onClick={() => { setStartVideo(false); setStartCall(true); }} className="w-11 h-11 rounded-full bg-[var(--primary)]/10 text-[var(--primary-text)] hover:bg-[var(--primary)]/20 flex items-center justify-center shrink-0" aria-label={tr("مكالمة صوتية")} data-testid="voice-call-btn">
                                    <Phone className="w-4 h-4" />
                                </button>
                                <button type="button" onClick={() => { setStartVideo(true); setStartCall(true); }} className="w-11 h-11 rounded-full bg-[var(--primary)]/10 text-[var(--primary-text)] hover:bg-[var(--primary)]/20 flex items-center justify-center shrink-0" aria-label={tr("مكالمة فيديو")} data-testid="video-call-btn">
                                    <Video className="w-4 h-4" />
                                </button>
                                <button type="button" onClick={async () => { if (!activeConvoId || !claimAction(`delete-convo:${activeConvoId}`)) return; try { if (!await confirmDialog(tr("سيتم حذف هذه المحادثة لديك فقط. متابعة؟"))) return; await api.delete(`/chat/conversations/${activeConvoId}`); setConvos(prev => cleanConvos(prev).filter(c => c.id !== activeConvoId)); setMessages([]); setActiveConvoId(null); setActiveOther(null); } catch (_) { toast.error(tr("تعذر حذف المحادثة")); } finally { releaseAction(`delete-convo:${activeConvoId}`); } }} className="w-11 h-11 rounded-full bg-[var(--danger)]/10 text-[var(--danger)] hover:bg-[var(--danger)]/20 flex items-center justify-center shrink-0" aria-label={tr("حذف المحادثة لدي")} data-testid="delete-conversation-for-me-btn"><Trash2 className="w-4 h-4" /></button>
                            </div>

                            {connectionError === "auth" && (
                                <div role="alert" data-testid="chat-session-expired" className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--warning)]/10 px-4 py-3">
                                    <p className="text-[14px] font-arabic-body text-[var(--text)]">{tr("انتهت جلستك. سجّل الدخول من جديد لمتابعة الرسائل المباشرة.")}</p>
                                    <span className="flex gap-2">
                                        <button type="button" data-testid="chat-reconnect-retry" onClick={retryNow} className="min-h-11 rounded-pill border border-[var(--border)] bg-[var(--surface)] px-4 text-[14px] hover:border-[var(--primary-strong)] font-arabic font-bold text-[var(--text)]">{tr("إعادة المحاولة")}</button>
                                        <Link to="/login?returnTo=%2Fchat" data-testid="chat-session-login" className="inline-flex min-h-11 items-center rounded-pill bg-[var(--primary)] px-4 text-[14px] font-arabic font-bold text-[var(--on-primary)]">{tr("تسجيل الدخول")}</Link>
                                    </span>
                                </div>
                            )}
                            {/* Listing context card — shown when chat was opened from a listing */}
                            {listingCtx && (
                                <Link to={`/listing/${listingCtx.slug || listingCtx.id}`} className="hp-chat-listing-card" data-testid="chat-listing-context" onClick={(e) => e.stopPropagation()}>
                                    {listingCtx.images[0] && (
                                        <img src={listingCtx.images[0]} alt={listingCtx.title || ""} loading="lazy" decoding="async" width={56} height={56} />
                                    )}
                                    <div className="hp-chat-listing-card-body">
                                        <div className="hp-chat-listing-card-label">{tr("بخصوص الإعلان")}</div>
                                        <div className="hp-chat-listing-card-title">{listingCtx.title}</div>
                                        {listingCtx.price != null && (
                                            <div className="hp-chat-listing-card-price">
                                                {listingCtx.price.toLocaleString()} {listingCtx.currency_code || ""}
                                            </div>
                                        )}
                                    </div>
                                    <ChevronRight className="w-4 h-4 hp-chat-listing-card-arrow" />
                                </Link>
                            )}
                            {listingCtx && user && listingCtx.user_id !== user.id && (
                                <div className="px-3 pt-2">
                                    <button type="button" data-testid="chat-propose-viewing-btn" onClick={() => setShowViewing(true)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--primary)]/10 text-[var(--primary-text)] text-xs font-arabic font-bold hover:bg-[var(--primary)]/20">
                                        <CalendarClock className="w-4 h-4" /> {tr("اقترح موعد معاينة")}
                                    </button>
                                </div>
                            )}
                            {showViewing === true && listingCtx && (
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
                                                    <button type="button" key={r.id} data-testid={`search-hit-${r.id}`} onClick={() => { try { const el = document.querySelector(`[data-testid="msg-${r.id}"]`); if (el) { el.scrollIntoView({ behavior: "smooth", block: "center" }); el.style.outline = "2px solid var(--primary)"; el.setAttribute("data-highlighted", "true"); setTimeout(() => { el.style.outline = ""; el.removeAttribute("data-highlighted"); }, 3000); } } catch (_) {} setThreadSearch(null); }} className="w-full text-start text-sm px-3 py-2 rounded-xl hover:bg-[var(--surface-elevated)] truncate">{r.text}</button>
                                                ))}
                                        </div>
                                    )}
                                </div>
                            )}
                            {pinnedMsgs.length > 0 && (
                                <div className="mx-3 mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-3 space-y-1" data-testid="chat-pinned-messages">
                                    <p className="flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--primary-text)]"><Pin className="w-4 h-4" /> {tr("رسائل مثبتة")} ({pinnedMsgs.length})</p>
                                    {pinnedMsgs.map((pm) => (
                                        <button key={pm.id} type="button" data-testid={`pinned-jump-${pm.id}`}
                                            onClick={() => { try { const el = document.querySelector(`[data-testid="msg-${pm.id}"]`); if (el) el.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (_) {} }}
                                            className="block w-full text-start text-sm truncate hover:underline">
                                            {pm.text || (pm.image ? tr("صورة") : pm.voice ? tr("رسالة صوتية") : pm.video ? tr("فيديو") : pm.document ? tr("مستند") : tr("رسالة"))}
                                        </button>
                                    ))}
                                </div>
                            )}
                            <div className="px-3 pt-3 space-y-2"><BlockStatusBanner userId={activeOther.id} onStatus={(v) => setPeerBlocked(v === true)} /><div className="flex flex-wrap gap-2"><BlockToggleButton userId={activeOther.id} /><ReportUserButton userId={activeOther.id} userName={activeOther.name || ""} /></div></div>
                            <ChatSafetyNote />
                            <ChatSafetyBanner messages={messages} currentUserId={user.id} />
                            <ChatBlockedNotice blocked={chatBlocked ? chatBlocked.verdict : null} draftText={chatBlocked ? chatBlocked.draft : ""} receiverId={activeOther.id} onDismiss={() => setChatBlocked(null)} />
                            {guardian && (
                                <div className="mx-3 mt-3 rounded-2xl border border-[var(--danger)]/40 bg-[var(--danger)]/10 p-3 space-y-2" data-testid="chat-guardian-hold" role="alert">
                                    <p className="font-arabic font-bold text-sm text-[var(--danger)]">{tr("حارس المحادثة")}</p>
                                    {guardian.patterns.map((pat) => (
                                        <p key={pat.code} className="text-sm text-[var(--danger)]">{tr(pat.warning_ar)}</p>
                                    ))}
                                    <div className="flex gap-2">
                                        <button type="button" className="px-3 py-1.5 rounded-full text-xs font-arabic font-bold border border-[var(--danger)]/40 min-h-11"
                                            onClick={() => {
                                                // Real report against the other user;
                                                // the draft stays in the input either way.
                                                setInput(guardian.text);
                                                setReportDialog({ kind: "guardian", patterns: guardian.patterns });
                                            }}>{tr("إبلاغ")}</button>
                                        <button type="button" disabled={guardianLeft > 0} className="px-3 py-1.5 rounded-full text-xs font-arabic font-bold border border-[var(--danger)]/40 min-h-11 disabled:opacity-50"
                                            onClick={async () => {
                                                if (guardianLeft > 0 || !claimAction("guardian-continue")) return;
                                                const held = guardian.text;
                                                try { await api.post("/chat/guardian/check", { text: held, action: "i_understand_continue" }); } catch (_) {}
                                                finally { releaseAction("guardian-continue"); }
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
                                        onForward={(msg) => setForwardSrc(cleanMessage(msg))} onReport={(msg) => { const clean = cleanMessage(msg); if (clean && !String(clean.id).startsWith("tmp_")) setReportDialog({ kind: "message", id: clean.id, preview: clean.text || "" }); }} onPin={togglePin} isPinned={pinnedMsgs.some((x) => x.id === row.m.id)} onEdit={(msg) => { const clean = cleanMessage(msg); if (!clean || clean.deleted) return; setEditing(clean); setReplyTo(null); setInput(clean.text || ""); setTimeout(() => { try { if (inputRef.current) inputRef.current.focus(); } catch (_) {} }, 30); }} onStar={toggleStar}
                                        onReply={(msg) => setReplyTo(cleanMessage(msg))} onImageClick={(url) => setImgPreview(safeUrl(url) || null)}
                                        onTranslate={translateMsg} translation={translations[row.m.id]} isTranslating={translating === row.m.id}
                                        onDelete={async (msg) => {
                                            const clean = cleanMessage(msg);
                                            if (!clean || String(clean.id).startsWith("tmp_") || !claimAction(`delete-msg:${clean.id}`)) return;
                                            try {
                                                await api.delete(`/chat/messages/${clean.id}`);
                                                setMessages(prev => cleanMessages(prev).map(x => x.id === clean.id ? { ...x, deleted: true, deleted_at: new Date().toISOString(), text: null, image: null, voice: null, video: null, document: null, media: null, location: null, reply_to: null, reactions: {} } : x));
                                            } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
                                            finally { releaseAction(`delete-msg:${clean.id}`); }
                                        }}
                                        onDeleteForMe={async (msg) => {
                                            const clean = cleanMessage(msg);
                                            if (!clean || String(clean.id).startsWith("tmp_") || !claimAction(`delete-me:${clean.id}`)) return;
                                            try { await api.post(`/chat/messages/${clean.id}/delete-for-me`); setMessages(prev => cleanMessages(prev).filter(x => x.id !== clean.id)); }
                                            catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
                                            finally { releaseAction(`delete-me:${clean.id}`); }
                                        }}
                                        onRetry={retryFailedMessage} onStopLiveShare={stopLiveShare}
                                        onReact={async (msg, emoji) => {
                                            const clean = cleanMessage(msg);
                                            const safeEmoji = safeStr(emoji, 16);
                                            if (!clean || !safeEmoji || String(clean.id).startsWith("tmp_") || !claimAction(`react:${clean.id}:${safeEmoji}`)) return;
                                            try {
                                                const { data } = await api.post(`/chat/messages/${clean.id}/react`, { emoji: safeEmoji });
                                                setMessages(prev => cleanMessages(prev).map(x => x.id === clean.id ? { ...x, reactions: cleanReactions(isObj(data) ? data.reactions : {}) } : x));
                                            } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
                                            finally { releaseAction(`react:${clean.id}:${safeEmoji}`); }
                                        }}
                                    />
                                ))}
                                {peerTyping === true && (
                                    <div className="hp-bubble theirs first-of-run">
                                        <div className="hp-typing"><span></span><span></span><span></span></div>
                                    </div>
                                )}
                                {showScrollDown === true && (
                                    <button type="button" data-testid="chat-scroll-down" onClick={() => scrollToBottom(true)} className="hp-scroll-down" aria-label={tr("النزول")}>
                                        <ChevronDown className="w-5 h-5" />
                                    </button>
                                )}
                            </div>

                            {editing && (
                                <div className="hp-reply-banner" data-testid="edit-banner">
                                    <Pencil className="w-4 h-4 text-[var(--primary-text)] shrink-0" />
                                    <div className="flex-1 min-w-0">
                                        <div className="font-bold text-[var(--text)] truncate">{tr("تعديل الرسالة")}</div>
                                        <div className="text-[var(--text-muted)] truncate">{editing.text}</div>
                                    </div>
                                    <button type="button" onClick={() => { setEditing(null); setInput(""); }} className="min-w-11 min-h-11 -my-2 rounded-full hover:bg-[var(--surface)] flex items-center justify-center" aria-label={tr("إلغاء")}><X className="w-4 h-4" /></button>
                                </div>
                            )}
                            {/* Reply preview */}
                            {replyTo && (
                                <div className="hp-reply-banner" data-testid="reply-banner">
                                    <Reply className="w-4 h-4 text-[var(--primary-text)] shrink-0" />
                                    <div className="flex-1 min-w-0">
                                        <div className="font-bold text-[var(--text)] truncate">{replyTo.sender_id === user.id ? tr("أنت") : activeOther.name}</div>
                                        <div className="text-[var(--text-muted)] truncate">{replyTo.text || (replyTo.image ? tr("صورة") : replyTo.video ? tr("فيديو") : replyTo.document ? tr("مستند") : tr("رسالة صوتية"))}</div>
                                    </div>
                                    <button type="button" onClick={() => setReplyTo(null)} className="min-w-11 min-h-11 -my-2 rounded-full hover:bg-[var(--surface)] flex items-center justify-center" aria-label={tr("إلغاء")}><X className="w-4 h-4" /></button>
                                </div>
                            )}

                            {/* U-121 quick replies: insert into the composer,
                                editable before send — never auto-sent. */}
                            {peerBlocked !== true && !editing && (
                                <div className="flex gap-2 overflow-x-auto px-3 pt-2" data-testid="chat-quick-replies">
                                    {[tr("هل ما زال هذا الإعلان متاحًا؟"), tr("شكراً لك!")].map((q) => (
                                        <button key={q} type="button" data-testid="chat-quick-reply"
                                            onClick={() => { setInput(q); persistDraft(q); if (inputRef.current) inputRef.current.focus(); }}
                                            className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-1.5 text-xs font-bold text-[var(--text)] min-h-11">
                                            {q}
                                        </button>
                                    ))}
                                    {safeInput.length > CHAT_TEXT_MAX - 500 && (
                                        <span data-testid="chat-char-counter" aria-live="polite"
                                            className="ms-auto shrink-0 self-center text-xs font-bold text-[var(--text-muted)]">
                                            {CHAT_TEXT_MAX - safeInput.length} / {CHAT_TEXT_MAX}
                                        </span>
                                    )}
                                </div>
                            )}
                            {/* Input bar — flex-0 inside shell so it ALWAYS sits at the bottom */}
                            {attachOpen && (
                            <div className="flex flex-wrap gap-2 px-3 pt-2" data-testid="chat-attach-row">
                                <label data-testid="chat-image-btn" aria-label={tr("صورة")} className="cursor-pointer min-h-11 px-3 gap-1.5 rounded-full bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/15 text-[var(--text-muted)] flex items-center justify-center shrink-0">
                                    <ImageIcon className="w-4 h-4" /><span className="text-xs font-arabic font-bold">{tr("صورة")}</span>
                                    <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => { const f = e && e.target && e.target.files ? e.target.files[0] : null; e.target.value = ""; if (f) uploadAndSend(f, "image"); }} />
                                </label>
                                <label data-testid="chat-video-btn" aria-label={tr("فيديو")} className="cursor-pointer min-h-11 px-3 gap-1.5 rounded-full bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/15 text-[var(--text-muted)] flex items-center justify-center shrink-0">
                                    <Video className="w-4 h-4" /><span className="text-xs font-arabic font-bold">{tr("فيديو")}</span>
                                    <input type="file" accept="video/mp4,video/webm,video/quicktime" className="hidden" onChange={(e) => { const f = e && e.target && e.target.files ? e.target.files[0] : null; e.target.value = ""; if (f) uploadAndSend(f, "video"); }} />
                                </label>
                                <label data-testid="chat-document-btn" aria-label={tr("مستند")} className="cursor-pointer min-h-11 px-3 gap-1.5 rounded-full bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/15 text-[var(--text-muted)] flex items-center justify-center shrink-0">
                                    <FileText className="w-4 h-4" /><span className="text-xs font-arabic font-bold">{tr("مستند")}</span>
                                    <input type="file" accept="application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.pdf,.doc,.docx" className="hidden" onChange={(e) => { const f = e && e.target && e.target.files ? e.target.files[0] : null; e.target.value = ""; if (f) uploadAndSend(f, "document"); }} />
                                </label>
                                <button type="button" data-testid="chat-location-btn" onClick={sendLocation} disabled={peerBlocked === true} aria-label={tr("عرض الموقع")} className="w-11 h-11 rounded-full bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/15 text-[var(--text-muted)] flex items-center justify-center shrink-0 disabled:opacity-40"><MapPin className="w-4 h-4" /></button>
                                <button type="button" data-testid="chat-live-location-btn" onClick={sendLiveLocation} disabled={peerBlocked === true} aria-label={tr("شارك موقعي الحي")} title={tr("شارك موقعي الحي")} className="w-11 h-11 rounded-full bg-[var(--danger)]/10 hover:bg-[var(--danger)]/20 text-[var(--danger)] flex items-center justify-center shrink-0 disabled:opacity-40"><Radio className="w-4 h-4" /></button>
                            </div>
                            )}
                            <div className="hp-chat-input-bar">
                                <button type="button" data-testid="chat-attach-btn" className="w-11 h-11 rounded-full bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/15 text-[var(--text-muted)] flex items-center justify-center shrink-0" aria-expanded={attachOpen} aria-label={tr("إرفاق")} onClick={() => setAttachOpen((v) => !v)}><Plus className={`w-5 h-5 transition-transform ${attachOpen ? "rotate-45" : ""}`} /></button>
                                {recording === true ? (
                                    <button type="button" data-testid="chat-stop-rec" onClick={stopRecord} aria-label={tr("إيقاف")} className="w-11 h-11 rounded-full bg-[var(--danger)] text-[var(--on-danger)] flex items-center justify-center animate-pulse shrink-0"><Square className="w-3.5 h-3.5 fill-current" /></button>
                                ) : (
                                    <button type="button" data-testid="chat-mic" onClick={startRecord} aria-label={tr("رسالة صوتية")} className="w-11 h-11 rounded-full bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/15 text-[var(--text-muted)] flex items-center justify-center shrink-0"><Mic className="w-4 h-4" /></button>
                                )}
                                <textarea
                                    aria-label={tr("اكتب رسالتك")} ref={inputRef} data-testid="chat-input"
                                    value={safeInput}
                                    onChange={onInputChange}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter" && !e.shiftKey) {
                                            e.preventDefault(); send();
                                            notifyTyping(false);
                                        }
                                    }}
                                    rows={1} maxLength={CHAT_TEXT_MAX} disabled={peerBlocked === true} placeholder={peerBlocked === true ? tr("هذا المستخدم محظور") : tr("اكتب رسالتك...")}
                                />
                                <button type="button" data-testid="chat-send" aria-label={tr("إرسال")} disabled={peerBlocked === true} onClick={() => { send(); notifyTyping(false); }} className="w-11 h-11 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center hover:bg-[var(--primary-hover)] shrink-0 active:scale-[0.97] transition-transform">
                                    <Send className="w-4 h-4" />
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>
            <ReportDialog open={!!reportDialog}
                contextPreview={reportDialog?.preview || (reportDialog?.kind === "guardian" ? (activeOther?.name || "") : "")}
                title={reportDialog?.kind === "guardian" ? tr("الإبلاغ عن المستخدم") : tr("إبلاغ عن الرسالة")}
                initialReason="scam"
                onClose={() => setReportDialog(null)}
                onSubmit={async (reason, details) => {
                    const target = reportDialog;
                    if (!target) throw new Error("report_target_missing");
                    try {
                        if (target.kind === "guardian") {
                            const codes = (target.patterns || []).map((pat) => pat.code).filter(Boolean).join(",");
                            await api.post("/reports", {
                                target_type: "user", target_id: activeOther ? activeOther.id : null, reason,
                                details: [details, codes ? `guardian:${codes}` : ""].filter(Boolean).join(" ").slice(0, 1000),
                            });
                            setGuardian(null);
                        } else {
                            await api.post(`/chat/messages/${encodeURIComponent(target.id)}/report`, { reason, details });
                        }
                        toast.success(tr("تم استلام بلاغك"));
                    } catch (e) {
                        toast.error(tr("تعذر إرسال البلاغ"));
                        throw e;
                    }
                }} />
            {forwardSrc && (
                <div role="presentation" className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-[var(--media-overlay)]" data-testid="forward-picker" onClick={(e) => { if (e.target === e.currentTarget) setForwardSrc(null); }}>
                    <div ref={forwardTrapRef} role="dialog" aria-modal="true" aria-label={tr("إعادة توجيه إلى")} className="shaary-sheet-enter w-full max-w-md max-h-[70vh] overflow-y-auto rounded-t-3xl sm:rounded-[20px] bg-[var(--surface)] p-4">
                        <div className="flex items-center justify-between mb-2">
                            <h2 className="font-bold text-[var(--text)]">{tr("إعادة توجيه إلى")}</h2>
                            <button type="button" onClick={() => setForwardSrc(null)} aria-label={tr("إغلاق")} className="w-11 h-11 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface-elevated)]"><X className="w-5 h-5" /></button>
                        </div>
                        {convos.length === 0 ? (
                            <p className="p-6 text-center text-sm text-[var(--text-muted)]">{tr("لا توجد محادثات")}</p>
                        ) : convos.map((c) => (
                            <button key={c.id} type="button" data-testid={`fwd-to-${c.other ? c.other.id : "none"}`} disabled={!c.other}
                                onClick={() => forwardTo(c.other)}
                                className="w-full p-3 flex flex-col items-start gap-0.5 text-start rounded-xl hover:bg-[var(--surface-elevated)] disabled:opacity-60">
                                <span className="font-bold text-sm text-[var(--text)] truncate">{c.other && c.other.name ? c.other.name : tr("محادثة")}</span>
                                <span className="text-xs text-[var(--text-muted)] truncate">{c.last_message || ""}</span>
                            </button>
                        ))}
                    </div>
                </div>
            )}
            {safeImgPreview && <ImageViewer images={[safeImgPreview]} initialIndex={0} onClose={() => setImgPreview(null)} />}
            {activeConvoId && activeOther && <VoiceCallModal
                socket={{ send: wsSend, subscribe, connected }}
                convoId={activeConvoId}
                other={activeOther}
                user={user}
                start={startCall === true}
                video={startVideo === true}
                onStarted={() => { setStartCall(false); setStartVideo(false); }}
            />}
        </div>
    );
}
