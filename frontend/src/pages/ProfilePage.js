import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate as rawUseNavigate } from "react-router-dom";
import api from "@/lib/api";
import { useAuth as rawUseAuth } from "@/contexts/AuthContext";
import { useI18n as rawUseI18n, tr as rawTr } from "@/contexts/I18nContext";
import { useCountry as rawUseCountry } from "@/contexts/CountryContext";
import { useFeatureFlag as rawUseFeatureFlag } from "@/contexts/FeatureFlagsContext";
import { Heart, ListIcon, LogOut, Star, Edit3, Trash2, Award, Settings, Info, FileText, Mail, Shield, ChevronLeft, Globe, Smartphone, Apple, Download as DownloadIcon, Tag, Bell, Package, CheckCircle2, CalendarDays, PhoneOff, Bookmark, User, Users, Sparkles, Car, EyeOff, LayoutDashboard, Flag, CalendarClock, MessageCircle } from "lucide-react";
import { detectPlatform as rawDetectPlatform, storeUrlFor as rawStoreUrlFor, STORE_URLS as RAW_STORE_URLS } from "@/lib/platform";
import { adminMfaEnrollmentRequired as rawAdminMfaEnrollmentRequired, canAccessAdminConsole as rawCanAccessAdmin } from "@/lib/accessControl";
import { listingStatusLabelAr, listingStatusTone } from "@/lib/displayNameGate";
import ListingCard from "@/components/listings/ListingCard";
import LocationPicker from "@/components/LocationPicker";
import {
    selectionToIds as rawSelectionToIds, selectionNames as rawSelectionNames, selectionPathLabel as rawSelectionPathLabel,
    fetchSelectionById as rawFetchSelectionById, resolveLegacySelection as rawResolveLegacySelection,
} from "@/lib/locationSelection";
import { toast } from "sonner";
const KycPanel = lazy(() => import("@/components/account/KycPanel"));
const EarnedCoinsUpgradeDialog = lazy(() => import("@/components/EarnedCoinsUpgradeDialog"));
import { featuredState } from "@/lib/earnedCoins";
import { phoneChannelRefusal, PHONE_PROOF_KEY, PHONE_TELEGRAM_UNAVAILABLE_KEY, PHONE_NO_CHANNEL_REFUSAL_KEY, PHONE_TELEGRAM_PENDING_KEY, PHONE_MEANING_KEY } from "@/lib/trust";
const MyTrustDataPanel = lazy(() => import("@/components/account/MyTrustDataPanel"));
import { VoiceCallHistoryPanel, StorefrontSettingsForm, AiAssistantHistoryPanel } from "@/components/account/AccountPanels";
import SessionUnknownCard from "@/components/account/SessionUnknownCard";
import useFocusOnMount from "@/hooks/useFocusOnMount";
import { formatAuthError } from "@/lib/authErrors";
import { confirmDialog as rawConfirmDialog, promptDialog as rawPromptDialog } from "@/lib/appDialog";
import { Skeleton } from "@/components/ui";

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
function cleanListing(raw) { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null; const out = safeDeep(raw) || {}; out.id = id; try { out.slug = safeKey(raw.slug); } catch (_) { out.slug = ""; } try { out.title = safeStr(raw.title, 500); } catch (_) { out.title = ""; } try { out.description = safeStr(raw.description, 10000); } catch (_) { out.description = ""; } try { out.city = safeStr(raw.city, 100); } catch (_) { out.city = ""; }
    try { out.avatar_url = safeUrl(raw.avatar_url); } catch (_) { out.avatar_url = ""; }
    try { out.email_verified = raw.email_verified === true; } catch (_) { out.email_verified = false; } try { out.district = safeStr(raw.district, 100); } catch (_) { out.district = ""; } try { out.category = safeKey(raw.category); } catch (_) { out.category = ""; } try { out.subcategory = safeKey(raw.subcategory); } catch (_) { out.subcategory = ""; } try { out.status = safeKey(raw.status); } catch (_) { out.status = ""; } try { out.listing_format = safeKey(raw.listing_format); } catch (_) { out.listing_format = ""; } try { out.seller_type = safeKey(raw.seller_type); } catch (_) { out.seller_type = ""; } try { out.country_code = safeCountry(raw.country_code); } catch (_) { out.country_code = ""; } try { out.currency = safeCurrency(raw.currency); } catch (_) { out.currency = ""; } try { out.currency_code = safeCurrency(raw.currency_code); } catch (_) { out.currency_code = ""; } try { out.user_id = safeId(raw.user_id); } catch (_) { out.user_id = null; } try { if ("price" in raw) out.price = safeNum(raw.price); } catch (_) { delete out.price; } try { out.images = cleanImages(raw.images); } catch (_) { out.images = []; } try { out.videos = cleanImages(raw.videos); } catch (_) { out.videos = []; } try { out.lat = safeLat(raw.lat); } catch (_) { out.lat = null; } try { out.lng = safeLng(raw.lng); } catch (_) { out.lng = null; } try { out.views = safeInt(raw.views); } catch (_) { out.views = 0; } try { out.is_auction = raw.is_auction === true; } catch (_) { out.is_auction = false; } try { out.show_phone = raw.show_phone !== false; } catch (_) { out.show_phone = true; } try { out.contact_phone = safePhone(raw.contact_phone); } catch (_) { out.contact_phone = ""; } try { out.seller = cleanSeller(raw.seller); } catch (_) { out.seller = null; } try { const cf = isObj(raw.custom_fields) ? (safeDeep(raw.custom_fields) || {}) : {}; if ("model_3d_url" in cf) cf.model_3d_url = safeUrl(raw.custom_fields.model_3d_url); if ("company_name" in cf) cf.company_name = safeStr(raw.custom_fields.company_name, 200); out.custom_fields = cf; } catch (_) { out.custom_fields = {}; } try { if ("created_at" in raw) out.created_at = safeDateTime(raw.created_at); } catch (_) { out.created_at = null; } try { if ("expires_at" in raw) out.expires_at = safeDateTime(raw.expires_at); } catch (_) { out.expires_at = null; } try { if ("confirmed_available_at" in raw) out.confirmed_available_at = safeDateTime(raw.confirmed_available_at); } catch (_) { out.confirmed_available_at = null; } return out; }
function cleanListings(raw) { return cleanList(raw, cleanListing, 200); }
function itemsOf(data) { try { if (Array.isArray(data)) return data; if (isObj(data) && Array.isArray(data.items)) return data.items; return []; } catch (_) { return []; } }
function cleanSubcategory(raw) { if (!isObj(raw)) return null; const key = safeKey(raw.key); if (!key) return null; const out = safeDeep(raw) || {}; out.key = key; try { out.name = safeStr(raw.name, 200); } catch (_) {} try { out.name_ar = safeStr(raw.name_ar, 200); } catch (_) {} try { out.name_en = safeStr(raw.name_en, 200); } catch (_) {} return out; }
function cleanCategory(raw) { if (!isObj(raw)) return null; const key = safeKey(raw.key); if (!key) return null; const out = safeDeep(raw) || {}; out.key = key; try { out.name = safeStr(raw.name, 200); } catch (_) {} try { out.name_ar = safeStr(raw.name_ar, 200); } catch (_) {} try { out.name_en = safeStr(raw.name_en, 200); } catch (_) {} try { out.subcategories = cleanList(raw.subcategories, cleanSubcategory, 100); } catch (_) { out.subcategories = []; } try { out.fields = Array.isArray(raw.fields) ? raw.fields.slice(0, 100).map((f) => { if (!isObj(f)) return null; const fk = safeKey(f.key); if (!fk) return null; const fo = safeDeep(f) || {}; fo.key = fk; return fo; }).filter(Boolean) : []; } catch (_) { out.fields = []; } return out; }
function cleanCategories(raw) { return cleanList(raw, cleanCategory, 200); }
function safeCfObject(raw) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 50)) { const key = safeKey(k); if (!key) continue; try { const v = raw[k]; if (typeof v === "string") { const s = safeStr(v, 200); if (s) out[key] = s; } else if (typeof v === "number" && Number.isFinite(v)) out[key] = Math.max(-1e15, Math.min(v, 1e15)); else if (typeof v === "boolean") out[key] = v; else if (Array.isArray(v)) { const arr = []; for (const it of v.slice(0, 20)) { if (typeof it === "string") { const s = safeStr(it, 200); if (s && !arr.includes(s)) arr.push(s); } else if (typeof it === "number" && Number.isFinite(it) && !arr.includes(it)) arr.push(it); } if (arr.length) out[key] = arr; } } catch (_) {} } } catch (_) {} return out; }
function cleanSelection(raw) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 20)) { const key = safeKey(k); if (!key) continue; try { const v = raw[k]; if (!isObj(v)) continue; const id = safeId(v.id); if (!id) continue; const node = safeDeep(v) || {}; node.id = id; node.name = safeStr(v.name, 200); if ("name_ar" in node) node.name_ar = safeStr(v.name_ar, 200); if ("name_en" in node) node.name_en = safeStr(v.name_en, 200); out[key] = node; } catch (_) {} } } catch (_) {} return out; }
function cleanUser(raw) { if (!isObj(raw)) return null; const out = safeDeep(raw) || {}; try { out.id = safeId(raw.id); } catch (_) { out.id = null; } try { out.name = safeStr(raw.name, 200); } catch (_) { out.name = ""; } try { out.email = safeStr(raw.email, 320); } catch (_) { out.email = ""; } try { out.city = safeStr(raw.city, 100); } catch (_) { out.city = ""; } try { out.country_code = safeCountry(raw.country_code); } catch (_) { out.country_code = ""; } try { out.role = safeKey(raw.role); } catch (_) { out.role = ""; } try { out.phone = safePhone(raw.phone); } catch (_) { out.phone = ""; } try { out.phone_full = safePhone(raw.phone_full); } catch (_) { out.phone_full = ""; } try { out.phone_verified = raw.phone_verified === true; } catch (_) { out.phone_verified = false; } try { out.verified = raw.verified === true; } catch (_) { out.verified = false; } try { if ("show_phone" in raw) out.show_phone = raw.show_phone === true; } catch (_) { delete out.show_phone; } try { out.location_id = safeId(raw.location_id); } catch (_) { out.location_id = null; } try { out.city_id = safeId(raw.city_id); } catch (_) { out.city_id = null; } try { if (isObj(raw.seller_trust)) { out.seller_trust = safeDeep(raw.seller_trust) || {}; out.seller_trust.score = safeNum(raw.seller_trust.score, 10000); } } catch (_) {} return out; }
function errorDetail(e, fallback) { return formatAuthError(e, tr, fallback); }
function useI18n() { let r = {}; try { const v = rawUseI18n(); if (isObj(v)) r = v; } catch (_) {} let lang = ""; try { lang = safeLang(r.lang); } catch (_) {} const t = (v) => { try { const x = typeof r.t === "function" ? r.t(v) : ""; return typeof x === "string" ? safeStr(x, 500) : safeStr(v, 500); } catch (_) { return safeStr(v, 500); } }; const pickName = (o) => { try { const x = typeof r.pickName === "function" ? r.pickName(o) : ""; return safeStr(x, 300); } catch (_) { return ""; } }; const pickLabel = (o) => { try { const x = typeof r.pickLabel === "function" ? r.pickLabel(o) : ""; return safeStr(x, 300); } catch (_) { return ""; } }; return { t, tr, lang, pickName, pickLabel }; }
function useAuth() { let r = {}; try { const v = rawUseAuth(); if (isObj(v)) r = v; } catch (_) {} const rawUser = r.user; const user = useMemo(() => { try { return cleanUser(rawUser); } catch (_) { return null; } }, [rawUser]); let loading = false; try { loading = r.loading === true; } catch (_) {}
    let sessionState = "guest"; try { sessionState = ["checking","authenticated","guest","unknown"].includes(r.sessionState) ? r.sessionState : (user ? "authenticated" : "guest"); } catch (_) {} const logout = async (...a) => { try { if (typeof r.logout === "function") return await r.logout(...a); } catch (_) {} return undefined; }; const updateUser = (patch) => { try { if (typeof r.updateUser === "function") return r.updateUser(isObj(patch) ? (safeDeep(patch) || {}) : patch); } catch (_) {} return undefined; }; return { user, loading, sessionState, logout, updateUser }; }
function useCountry() { let r = {}; try { const v = rawUseCountry(); if (isObj(v)) r = v; } catch (_) {} let country = ""; try { country = safeCountry(r.country); } catch (_) {} const setCountry = (v) => { const c = safeCountry(v); if (!c) return; try { if (typeof r.setCountry === "function") r.setCountry(c); } catch (_) {} }; const openPicker = (...a) => { try { if (typeof r.openPicker === "function") return r.openPicker(...a); } catch (_) {} return undefined; }; return { country, setCountry, openPicker }; }

function useFeatureFlag(name) { try { return rawUseFeatureFlag(safeKey(name)) === true; } catch (_) { return false; } }
function useNavigate() { let raw = null; try { raw = rawUseNavigate(); } catch (_) {} return useCallback((to, opts) => { const path = safeInternalPath(to); if (!path || typeof raw !== "function") return; try { raw(path, isObj(opts) ? { replace: opts.replace === true } : undefined); } catch (_) {} }, [raw]); }
function canAccessAdmin(user) { try { return rawCanAccessAdmin(cleanUser(user)) === true; } catch (_) { return false; } }
function adminMfaEnrollmentRequired(user) { try { return rawAdminMfaEnrollmentRequired(cleanUser(user)) === true; } catch (_) { return false; } }
function selectionToIds(sel) { try { const r = rawSelectionToIds(cleanSelection(sel)); const out = {}; if (isObj(r)) for (const k of ["city_id","location_id","district_id","region_id","adm1_id","adm2_id","adm3_id"]) { try { out[k] = safeId(r[k]); } catch (_) { out[k] = null; } } return out; } catch (_) { return { city_id: null, location_id: null }; } }
function selectionNames(sel) { try { const r = rawSelectionNames(cleanSelection(sel)); return { city: safeStr(r && r.city, 100), district: safeStr(r && r.district, 100) }; } catch (_) { return { city: "", district: "" }; } }
function selectionPathLabel(sel, lang) { try { return safeStr(rawSelectionPathLabel(cleanSelection(sel), safeLang(lang)), 300); } catch (_) { return ""; } }
async function fetchSelectionById(id, country, lang) { const sid = safeId(id), cc = safeCountry(country); if (!sid || !cc) return {}; try { return cleanSelection(await rawFetchSelectionById(sid, cc, safeLang(lang))); } catch (_) { return {}; } }
async function resolveLegacySelection(country, city, district, lang) { const cc = safeCountry(country); if (!cc) return {}; try { return cleanSelection(await rawResolveLegacySelection(cc, safeStr(city, 100), safeStr(district, 100), safeLang(lang))); } catch (_) { return {}; } }
async function confirmDialog(msg) { try { return (await rawConfirmDialog(safeStr(msg, 1000))) === true; } catch (_) { return false; } }
async function promptDialog(msg, initial) { try { const r = await rawPromptDialog(safeStr(msg, 1000), safeStr(initial, 200)); return typeof r === "string" ? safeStr(r, 500) : null; } catch (_) { return null; } }
function detectPlatform() { try { const v = rawDetectPlatform(); return ["ios","android","huawei","desktop","web"].includes(v) ? v : ""; } catch (_) { return ""; } }
function storeUrlFor(platform) { try { return safeUrl(rawStoreUrlFor(safeKey(platform))); } catch (_) { return ""; } }
const STORE_URLS = (() => { const out = { appstore: "", playstore: "", appgallery: "" }; try { if (isObj(RAW_STORE_URLS)) for (const k of Object.keys(out)) { try { out[k] = safeUrl(RAW_STORE_URLS[k]); } catch (_) {} } } catch (_) {} return out; })();
function cleanStats(raw) { if (!isObj(raw)) return null; const out = safeDeep(raw) || {}; for (const k of ["total_listings","active_listings","favorites_count"]) { try { out[k] = safeInt(raw[k]); } catch (_) { out[k] = 0; } } try { out.joined_at = safeDateTime(raw.joined_at); } catch (_) { out.joined_at = null; } return out; }
function cleanVerification(raw) { if (!isObj(raw)) return null; const out = safeDeep(raw) || {}; try { out.tier = ["identity","contact","none"].includes(raw.tier) ? raw.tier : ""; } catch (_) { out.tier = ""; } try { out.identity_expired = raw.identity_expired === true; } catch (_) { out.identity_expired = false; } try { out.identity_expires_at = safeDateTime(raw.identity_expires_at); } catch (_) { out.identity_expires_at = null; } return out; }
function cleanOffer(raw) { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null; const out = safeDeep(raw) || {}; out.id = id; try { out.listing_id = safeId(raw.listing_id); } catch (_) { out.listing_id = null; } try { out.amount = safeNum(raw.amount); } catch (_) { out.amount = 0; } try { out.currency = safeCurrency(raw.currency); } catch (_) { out.currency = ""; } try { out.status = ["pending","accepted","rejected","expired","countered","withdrawn","superseded","auto_rejected"].includes(raw.status) ? raw.status : "pending"; } catch (_) { out.status = "pending"; } try { out.is_seller = raw.is_seller === true; } catch (_) { out.is_seller = false; } try { out.expires_at = safeDateTime(raw.expires_at); } catch (_) { out.expires_at = null; } try { out.listing = cleanListing(raw.listing); } catch (_) { out.listing = null; } if (out.listing && !out.listing_id) out.listing_id = out.listing.id; return out; }
function cleanOffers(raw) { return cleanList(raw, cleanOffer, 200); }

// Bold country card — primary entry point for changing country (per UX spec).
function CountryCard() {
    const { country, setCountry } = useCountry();
    const [open, setOpen] = useState(false);
    const COUNTRIES = [
        { code: "SA", flag: "🇸🇦", name_ar: "السعودية" },
        { code: "AE", flag: "🇦🇪", name_ar: "الإمارات" },
        { code: "KW", flag: "🇰🇼", name_ar: "الكويت" },
        { code: "QA", flag: "🇶🇦", name_ar: "قطر" },
        { code: "BH", flag: "🇧🇭", name_ar: "البحرين" },
        { code: "OM", flag: "🇴🇲", name_ar: "عُمان" },
        { code: "EG", flag: "🇪🇬", name_ar: "مصر" },
    ];
    const safeCountryCode = COUNTRIES.some((c) => c.code === country) ? country : "SA";
    const current = COUNTRIES.find((c) => c.code === safeCountryCode) || COUNTRIES[0];
    return (
        <div className="bg-[var(--primary-tint-bg)]     rounded-[20px] p-5 border-2 border-[var(--success)]/40 mb-6">
            <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-[var(--surface)]/80  flex items-center justify-center text-2xl shadow-sm">{current.flag}</div>
                <div className="flex-1 min-w-0">
                    <div className="font-arabic font-black text-base text-[var(--text)] flex items-center gap-1.5">
                        <Globe className="w-4 h-4 text-[var(--success)]" /> {tr("دولة التصفح")}
                    </div>
                    <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-0.5">{tr("تغيّر الإعلانات المعروضة فقط، ولا تغيّر دولة حسابك أو مدينتك.")}</div>
                </div>
                <button type="button" data-testid="profile-change-country-btn" aria-expanded={open === true} onClick={() => setOpen((o) => o !== true)} className="min-h-11 inline-flex items-center bg-[var(--success)] hover:bg-[var(--success)] text-[var(--on-success)] px-4 py-2.5 rounded-full font-arabic font-bold text-sm">
                    {current.name_ar}
                </button>
            </div>
            {open === true && (
                <div className="mt-3 grid grid-cols-3 sm:grid-cols-4 gap-2">
                    {COUNTRIES.map((c) => (
                        <button type="button"
                            key={c.code}
                            data-testid={`profile-country-pick-${c.code}`}
                            onClick={() => { if (COUNTRIES.some((x) => x.code === c.code)) setCountry(c.code); setOpen(false); }}
                            className={`min-h-11 rounded-xl py-2 px-2 flex flex-col items-center justify-center gap-1 border-2 transition-all ${safeCountryCode === c.code ? "border-[var(--success)]/60 bg-[var(--success)]/10 " : "border-[var(--border)] bg-[var(--surface)] hover:border-[var(--success)]/40"}`}
                        >
                            <span className="text-2xl">{c.flag}</span>
                            <span className="text-[12px] font-arabic font-bold text-[var(--text)]">{c.name_ar}</span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}

// Profile city by canonical ID: preselects from stored ids (legacy name
// resolves via alias search), saves city_id/location_id to /users/me.
// Country switch clears it server-side; the picker resets with the card key.
function ProfileLocationCard() {
    const { user, updateUser } = useAuth();
    const { country } = useCountry();
    const { lang } = useI18n();
    const [selection, setSelection] = useState({});
    const [busy, setBusy] = useState(false);
    const cc = [country, user && user.country_code].map((v) => safeCountry(v)).find(Boolean) || "";
    const safeSelection = cleanSelection(selection);
    const safeBusy = busy === true;

    useEffect(() => {
        let cancelled = false;
        setSelection({});
        if (!user || !cc || (user.country_code && safeCountry(user.country_code) !== cc)) return undefined;
        const storedId = safeId(user.location_id) || safeId(user.city_id);
        const preselect = storedId
            ? fetchSelectionById(storedId, cc, lang)
            : user.city
                ? resolveLegacySelection(cc, safeStr(user.city, 100), "", lang)
                : Promise.resolve({});
        preselect.then((sel) => { if (!cancelled) setSelection(cleanSelection(sel)); }).catch(() => {});
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cc, user?.id]);

    const save = async () => {
        if (busy === true) return;
        setBusy(true);
        try {
            const ids = selectionToIds(safeSelection);
            const { data } = await api.put("/users/me", {
                city_id: ids.city_id,
                location_id: ids.location_id,
                city: selectionNames(safeSelection).city || "",
            });
            if (isObj(data)) updateUser(cleanUser(data) || {});
            toast.success(tr("تم حفظ مدينتك"));
        } catch (_) { toast.error(tr("تعذر حفظ المدينة")); }
        finally { setBusy(false); }
    };
    const clear = async () => {
        if (busy === true) return;
        setBusy(true);
        try {
            const { data } = await api.put("/users/me", { city: "" });
            if (isObj(data)) updateUser(cleanUser(data) || {});
            setSelection({});
        } catch (_) { toast.error(tr("تعذر حفظ المدينة")); }
        finally { setBusy(false); }
    };

    if (!user || !cc) return null;
    return (
        <div className="bg-[var(--surface)] rounded-[20px] p-5 border border-[var(--border)] mb-6" data-testid="profile-location-card">
            <div className="font-arabic font-black text-base text-[var(--text)] mb-1">{tr("مدينتك")}</div>
            <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-3">
                {tr("تُستخدم لاقتراح موقع إعلاناتك الجديدة وعرض القريب منك.")}
                {Object.keys(safeSelection).length > 0 && <> {selectionPathLabel(safeSelection, lang)}</>}
            </p>
            <LocationPicker country={cc} value={safeSelection} onChange={(v) => setSelection(cleanSelection(v))} />
            <div className="flex gap-2 mt-3">
                <button type="button" data-testid="profile-location-save" onClick={save} disabled={safeBusy || !safeSelection.adm2} className="min-h-11 inline-flex items-center bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-4 py-2 text-sm font-arabic font-bold disabled:opacity-50">
                    {safeBusy ? "..." : tr("حفظ المدينة")}
                </button>
                {(user.city || Object.keys(safeSelection).length > 0) && (
                    <button type="button" data-testid="profile-location-clear" onClick={clear} disabled={safeBusy} className="min-h-11 inline-flex items-center rounded-full px-4 py-2 text-sm font-arabic font-bold border border-[var(--border)] text-[var(--text-muted)] disabled:opacity-50">
                        {tr("مسح")}
                    </button>
                )}
            </div>
        </div>
    );
}

export default function ProfilePage() {
    const { user, loading, sessionState, updateUser } = useAuth();
    const { t, tr } = useI18n();
    const nav = useNavigate();
    const [tab, setTab] = useState("listings");
    const [myListings, setMyListings] = useState([]);
    const [favorites, setFavorites] = useState([]);
    const [stats, setStats] = useState(null);
    const [verification, setVerification] = useState(null);
    const [offers, setOffers] = useState([]);
    // Per-tab load state: a failed fetch used to render as the empty
    // state ("you have not posted yet") and the first paint flashed
    // empty before data arrived. Error is not empty.
    const [collectionState, setCollectionState] = useState(
        { listings: "loading", favorites: "loading", offers: "loading" });
    const [offerBusy, setOfferBusy] = useState("");
    const [upgradeListing, setUpgradeListing] = useState(null);
    const isAdmin = canAccessAdmin(user);
    const adminMfaRequired = adminMfaEnrollmentRequired(user);
    const safeTab = ["listings","favorites","offers"].includes(tab) ? tab : "listings";
    const safeMyListings = cleanListings(myListings);
    const safeFavorites = cleanListings(favorites);
    const safeStats = cleanStats(stats);
    const safeVerification = cleanVerification(verification);
    const safeOffers = cleanOffers(offers);
    const actionBusyRef = useRef(new Set());
    const claimAction = (key) => { if (actionBusyRef.current.has(key)) return false; actionBusyRef.current.add(key); return true; };
    const releaseAction = (key) => { actionBusyRef.current.delete(key); };

    const mergedMeRef = useRef(null);
    useEffect(() => {
        if (!user || mergedMeRef.current === user.id) return;
        mergedMeRef.current = user.id;
        // /auth/me lacks show_phone/city ids/avatar; /users/me owns
        // them, so the saved phone visibility and city survive reload.
        api.get("/users/me").then(({ data }) => {
            const clean = cleanUser(data);
            if (clean) updateUser(clean);
        }).catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user?.id]);

    const loadCollections = () => {
        if (!user) return;
        setCollectionState({ listings: "loading", favorites: "loading", offers: "loading" });
        const mark = (key, state) => setCollectionState((s) => ({ ...s, [key]: state }));
        api.get("/listings/me/mine").then(({ data }) => { setMyListings(cleanListings(itemsOf(data))); mark("listings", "ready"); }).catch(() => mark("listings", "error"));
        api.get("/favorites").then(({ data }) => { setFavorites(cleanListings(itemsOf(data))); mark("favorites", "ready"); }).catch(() => mark("favorites", "error"));
        api.get("/auth/me/stats").then(({ data }) => setStats(cleanStats(data))).catch(() => {});
        api.get("/users/me/verification").then(({ data }) => setVerification(cleanVerification(data))).catch(() => setVerification(null));
        api.get("/offers/mine").then(({ data }) => { setOffers(cleanOffers(itemsOf(data))); mark("offers", "ready"); }).catch(() => mark("offers", "error"));
    };
    useEffect(() => {
        loadCollections();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user]);

    const decideOffer = async (offer, action) => {
        const clean = cleanOffer(offer);
        if (!clean || !["accept","reject","counter","withdraw"].includes(action)) return;
        if (offerBusy === clean.id || !claimAction(`offer:${clean.id}`)) return;
        let counter_amount;
        try {
            if (action === "counter") {
                const entered = await promptDialog(tr("أدخل قيمة العرض المضاد"), clean.amount ? String(clean.amount) : "");
                counter_amount = safeNum(strictPrice(entered));
                if (!counter_amount) return;
            }
            const asking = safeNum(clean.listing?.price);
            const confirmFlags = {};
            if (action === "counter" && asking > 0 && counter_amount > asking) {
                if (!await confirmDialog(tr("عرضك أعلى من سعر الطلب. هل تريد إرساله رغم ذلك؟"))) return;
                confirmFlags.confirm_above_asking = true;
            } else if (action === "counter" && asking > 0 && counter_amount * 4 < asking) {
                if (!await confirmDialog(tr("عرضك أقل بكثير من سعر الطلب وقد يرفضه البائع. هل تريد إرساله؟"))) return;
                confirmFlags.confirm_far_below_asking = true;
            }
            setOfferBusy(clean.id);
            const { data } = await api.patch(`/listing-offers/${clean.id}`, { action, counter_amount, ...confirmFlags });
            setOffers((items) => cleanOffers(items).map((item) => item.id === clean.id ? { ...item, status: (data && data.status) || item.status, amount: counter_amount || item.amount, conversation_id: (data && data.conversation_id) || item.conversation_id } : item));
        } catch (e) { toast.error(errorDetail(e, tr("تعذر تحديث العرض"))); }
        finally { setOfferBusy(""); releaseAction(`offer:${clean.id}`); }
    };

    const removeListing = async (id) => {
        const listingId = safeId(id);
        if (!listingId || !claimAction(`remove:${listingId}`)) return;
        try {
            if (!await confirmDialog(tr("متأكد من حذف الإعلان؟"))) return;
            await api.delete(`/listings/${listingId}`);
            setMyListings((l) => cleanListings(l).filter((x) => x.id !== listingId));
        } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
        finally { releaseAction(`remove:${listingId}`); }
    };

    if (loading === true && sessionState === "checking") return (
        <div data-testid="profile-loading-skeleton" className="max-w-5xl mx-auto px-[14px] sm:px-6 py-6 pb-6" role="status" aria-label={t("loading")}>
            <div className="bg-[var(--surface)] rounded-[20px] p-5 border border-[var(--border)] mb-6"><Skeleton variant="list" lines={2} /></div>
            <div className="bg-[var(--surface)] rounded-[20px] border border-[var(--border)] overflow-hidden"><Skeleton variant="list" lines={5} /></div>
        </div>
    );
    // Offline/5xx with no cached account is NOT a guest profile.
    if (!user && sessionState === "unknown") return <SessionUnknownCard />;

    // Guest profile = mobile ProfileScreen guest view (parity decision):
    // welcome + login/register instead of redirecting to /login.
    if (!user) return (
        <div data-testid="profile-guest" className="max-w-5xl mx-auto px-3 sm:px-6 py-4 pb-6">
            <div className="bg-[var(--surface)] rounded-[20px] p-5 sm:p-8 border border-[var(--border)] text-center">
                <div className="w-16 h-16 sm:w-20 sm:h-20 mx-auto rounded-full bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center">
                    <User className="w-8 h-8 sm:w-9 sm:h-9" />
                </div>
                <h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)] mt-4">{tr("مرحباً بك في شاري")}</h1>
                <p className="text-sm text-[var(--text-muted)] font-arabic-body mt-2">{tr("تصفح بحرية، وسجّل دخولك فقط عند النشر أو التواصل أو التعليق أو إظهار رقم.")}</p>
                <div className="flex items-center justify-center gap-2.5 mt-4">
                    <Link to={`/login?returnTo=${encodeURIComponent("/profile")}`} data-testid="profile-guest-login-btn" className="inline-flex min-h-11 items-center bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{tr("تسجيل الدخول")}</Link>
                    <Link to={`/register?returnTo=${encodeURIComponent("/profile")}`} data-testid="profile-guest-register-btn" className="inline-flex min-h-11 items-center border border-[var(--border)] text-[var(--text)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{tr("حساب جديد")}</Link>
                </div>
                <nav aria-label={tr("المساعدة والسياسات")} className="mt-5 text-start divide-y divide-[var(--border)] border-t border-[var(--border)]">
                    <Link to="/settings" data-testid="profile-guest-settings" className="flex min-h-11 items-center gap-3 py-2 font-arabic font-bold text-sm text-[var(--primary-text)]"><Settings className="w-5 h-5 shrink-0" aria-hidden="true" /><span className="flex-1">{tr("الإعدادات واللغة والدولة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                    <Link to="/safety" data-testid="profile-guest-safety" className="flex min-h-11 items-center gap-3 py-2 font-arabic font-bold text-sm text-[var(--text)]"><Shield className="w-5 h-5 shrink-0 text-[var(--primary-text)]" aria-hidden="true" /><span className="flex-1">{tr("مركز السلامة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                    <Link to="/terms" data-testid="profile-guest-terms" className="flex min-h-11 items-center gap-3 py-2 font-arabic font-bold text-sm text-[var(--text)]"><FileText className="w-5 h-5 shrink-0 text-[var(--primary-text)]" aria-hidden="true" /><span className="flex-1">{tr("الشروط والأحكام")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                    <Link to="/privacy" data-testid="profile-guest-privacy" className="flex min-h-11 items-center gap-3 py-2 font-arabic font-bold text-sm text-[var(--text)]"><Shield className="w-5 h-5 shrink-0 text-[var(--primary-text)]" aria-hidden="true" /><span className="flex-1">{tr("سياسة الخصوصية")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                    <Link to="/contact" data-testid="profile-guest-contact" className="flex min-h-11 items-center gap-3 py-2 font-arabic font-bold text-sm text-[var(--text)]"><Mail className="w-5 h-5 shrink-0 text-[var(--primary-text)]" aria-hidden="true" /><span className="flex-1">{tr("تواصل معنا")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                </nav>
            </div>
        </div>
    );

    return (
        <div className="max-w-5xl mx-auto px-3 sm:px-6 py-4 pb-6">
            <div className="bg-[var(--surface)] rounded-[20px] p-5 sm:p-8 border border-[var(--border)] mb-6">
                <div className="flex items-center gap-4">
                    {user.avatar_url ? (
                        <img src={user.avatar_url} alt="" loading="lazy" decoding="async" width={80} height={80} data-testid="profile-avatar" className="w-16 h-16 sm:w-20 sm:h-20 rounded-full object-cover" />
                    ) : (
                        <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center font-black text-2xl sm:text-3xl font-arabic">
                            {safeStr(user.name, 200)[0] || ""}
                        </div>
                    )}
                    <div className="flex-1">
                        <h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)] flex items-center gap-2">
                            {user.name}
                            {user.verified && <Star className="w-5 h-5 fill-[var(--primary)] text-[var(--primary-text)]" />}
                        </h1>
                        <p className="text-sm text-[var(--text-muted)] font-arabic-body">{user.email}</p>
                        <PhoneEditor user={user} onUpdated={updateUser} />
                        {safeStats && (
                            <div className="flex flex-wrap gap-3 mt-2 text-[12px] font-latin" data-testid="profile-stats">
                                <span className="text-[var(--text-muted)] inline-flex items-center gap-1"><Package className="w-4 h-4" /> {safeStats.total_listings} {tr("إعلان")}</span>
                                <span className="text-[var(--text-muted)] inline-flex items-center gap-1"><CheckCircle2 className="w-4 h-4" /> {safeStats.active_listings} {tr("نشط")}</span>
                                <span className="text-[var(--text-muted)] inline-flex items-center gap-1"><Heart className="w-4 h-4" /> {safeStats.favorites_count}</span>
                                {safeStats.joined_at && (
                                    <span className="text-[var(--text-muted)] inline-flex items-center gap-1"><CalendarDays className="w-4 h-4" /> {tr("انضم في")} {new Date(safeStats.joined_at).toLocaleDateString()}</span>
                                )}
                            </div>
                        )}
                    </div>
                </div>
                <div className="mt-5 grid grid-cols-3 gap-3 text-center">
                    <Stat label={tr("إعلاناتي")} value={safeMyListings.length} />
                    <Stat label={tr("المفضلة")} value={safeFavorites.length} />
                    {isObj(user.seller_trust) && user.seller_trust.score > 0 && <Stat label={tr("درجة الموثوقية")} value={user.seller_trust.score} />}
                </div>
            </div>

            {safeVerification && (
                <div data-testid="profile-verification-card" className="bg-[var(--surface)] rounded-[20px] p-5 border border-[var(--border)] mb-6 flex items-center gap-3">
                    <Shield className="w-6 h-6 text-[var(--primary-text)]" />
                    <div className="flex-1">
                        <h3 className="font-arabic font-black text-base text-[var(--text)]">{tr("مستوى التوثيق")}</h3>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body">
                            {safeVerification.tier === "identity" ? tr("هوية موثّقة") : safeVerification.tier === "contact" ? tr("جوال موثّق") : tr("غير موثّق")}
                            {safeVerification.identity_expired ? ` · ${tr("انتهى توثيق الهوية")}` : safeVerification.identity_expires_at ? ` · ${tr("توثيق الهوية سارٍ حتى")} ${new Date(safeVerification.identity_expires_at).toLocaleDateString()}` : ""}
                        </p>
                    </div>
                </div>
            )}

            <Suspense fallback={null}><MyTrustDataPanel user={user} verification={safeVerification} /></Suspense>
            <Suspense fallback={null}><KycPanel /></Suspense>

            {/* Country switcher — bold card. The ONLY place to change country
                besides initial signup. Per UX spec, removed from topbar + post screen. */}
            <CountryCard />
            <ProfileLocationCard />

            {/* Free platform notice */}
            <div className="bg-[var(--surface)] rounded-2xl p-3 border border-dashed border-[var(--border)] mb-4 text-center text-xs text-[var(--text-muted)] font-arabic-body">
                {tr("النشر مجاني وغير محدود")}
            </div>

            {/* Quick menu — Settings / About / Terms / Contact / Logout */}
            <div className="bg-[var(--surface)] rounded-[20px] border border-[var(--border)] mb-6 overflow-hidden">
                <h2 data-testid="menu-group-نشاطي" className="px-4 pt-4 pb-1 text-xs font-arabic font-bold text-[var(--text-muted)]">{tr("نشاطي")}</h2>
                <Link to="/my-listings" data-testid="menu-my-listings" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><ListIcon className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("إعلاناتي")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/chat" data-testid="menu-messages" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><MessageCircle className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("رسائلي")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/favorites" data-testid="menu-favorites" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Heart className="w-5 h-5 text-[var(--danger)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("المفضلة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/offers" data-testid="menu-offers" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Tag className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("العروض والمفاوضات")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/viewings" data-testid="menu-viewings" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><CalendarClock className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("مواعيد المعاينة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/adjacent" data-testid="menu-adjacent" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Package className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الحزم والحجز والإيجار والمقايضة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/buy-requests" data-testid="menu-buy-requests" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Tag className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("طلبات الشراء")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/my-applications" data-testid="menu-my-applications" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><FileText className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("تقديماتي")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/following" data-testid="menu-following" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Users className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("متابعاتي")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/saved-searches" data-testid="menu-saved-searches" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Bookmark className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الأبحاث المحفوظة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/hidden-listings" data-testid="menu-hidden-listings" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><EyeOff className="w-5 h-5 text-[var(--text-muted)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الإعلانات المخفية")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/my-cars" data-testid="menu-my-cars" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Car className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("ملف سيارتي")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <h2 data-testid="menu-group-البيع والمكافآت" className="px-4 pt-4 pb-1 text-xs font-arabic font-bold text-[var(--text-muted)]">{tr("البيع والمكافآت")}</h2>
                <Link to="/seller-dashboard" data-testid="menu-seller-dashboard" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><LayoutDashboard className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("لوحة البائع وأدواته")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/coins" data-testid="menu-coins" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Sparkles className="w-5 h-5 text-[var(--warning)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("العملات المكتسبة والدعوات")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/entities" data-testid="menu-entities" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Users className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("المعارض والوكالات والمتاجر")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/free" data-testid="menu-free" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Sparkles className="w-5 h-5 text-[var(--success)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("القسم المجاني — عطاء وإعادة استخدام")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <h2 data-testid="menu-group-التنبيهات والثقة" className="px-4 pt-4 pb-1 text-xs font-arabic font-bold text-[var(--text-muted)]">{tr("التنبيهات والثقة")}</h2>
                <Link to="/notifications" data-testid="menu-notifications" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <Bell className="w-5 h-5 text-[var(--primary-text)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الإشعارات")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" />
                </Link>
                <Link to="/price-alerts" data-testid="menu-price-alerts" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Bell className="w-5 h-5 text-[var(--warning)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("تنبيهات الأسعار")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/watchlist" data-testid="menu-watchlist" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Star className="w-5 h-5 text-[var(--warning)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("قائمة المتابعة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/trust" data-testid="menu-trust" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Award className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("مركز الثقة — التقييم الأعمى والجدية والتوثيق")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/verify-seller" data-testid="menu-verify-seller" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Shield className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("التحقق من البائع")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/my-reports" data-testid="menu-my-reports" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Flag className="w-5 h-5 text-[var(--warning)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("بلاغاتي")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <h2 data-testid="menu-group-المساعدة والإعدادات" className="px-4 pt-4 pb-1 text-xs font-arabic font-bold text-[var(--text-muted)]">{tr("المساعدة والإعدادات")}</h2>
                <Link to="/support" data-testid="menu-support" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Mail className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الدعم والمساعدة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/settings" data-testid="menu-settings" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <Settings className="w-5 h-5 text-[var(--primary-text)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الإعدادات")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" />
                </Link>
                <Link to="/settings#account" data-testid="menu-account-settings" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><User className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("إعدادات الحساب")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/settings#notifications" data-testid="menu-notification-settings" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Bell className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("إعدادات الإشعارات")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/settings#security" data-testid="menu-privacy-security" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Shield className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الخصوصية والأمان")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/guides" data-testid="menu-guides" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Info className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("أدلة الشراء الآمن")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/buying-agent" data-testid="menu-buying-agent" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Sparkles className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("وكيل الشراء")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                <Link to="/compare" data-testid="menu-compare" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Info className="w-5 h-5 text-[var(--primary-text)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("مقارنة الإعلانات")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" /></Link>
                {isAdmin && (
                    <Link to="/admin" data-testid="menu-admin-dashboard" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] bg-[var(--accent)]/10 hover:bg-[var(--accent)]/20 transition-colors">
                        <Shield className="w-5 h-5 text-[var(--primary-text)]" />
                        <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{t("admin_panel")}</span>
                        <ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" />
                    </Link>
                )}
                {adminMfaRequired && (
                    <Link to="/settings?security=mfa" data-testid="menu-admin-mfa-required" className="flex min-h-11 items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] bg-[var(--warning)]/10 hover:bg-[var(--warning)]/20 transition-colors">
                        <Shield className="w-5 h-5 text-[var(--warning)]" />
                        <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("فعّل التحقق بخطوتين للدخول إلى لوحة الإدارة")}</span>
                        <ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180 shrink-0" aria-hidden="true" />
                    </Link>
                )}
            </div>

            <section aria-label={tr("أدوات إضافية")} data-testid="profile-extra-tools">
                <h2 className="px-1 pt-1 pb-3 text-base font-arabic font-black text-[var(--text)]">{tr("أدوات إضافية")}</h2>
                <VoiceCallHistoryPanel />
                <StorefrontSettingsForm />
                <AiAssistantHistoryPanel />
            </section>

            {/* Download App card — adaptive: highlights the user's platform store */}
            <DownloadAppCard />

            <div className="flex gap-2 mb-4">
                <button type="button" data-testid="tab-listings" onClick={() => setTab("listings")} aria-pressed={safeTab === "listings"} className={`min-h-11 flex-1 sm:flex-none px-5 py-2.5 rounded-full font-arabic font-bold text-sm flex items-center justify-center gap-2 ${safeTab === "listings" ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "bg-[var(--surface)] text-[var(--text)] border border-[var(--border)]"}`}>
                    <ListIcon className="w-4 h-4" /> {t("my_listings")}
                </button>
                <button type="button" data-testid="tab-favorites" onClick={() => setTab("favorites")} aria-pressed={safeTab === "favorites"} className={`min-h-11 flex-1 sm:flex-none px-5 py-2.5 rounded-full font-arabic font-bold text-sm flex items-center justify-center gap-2 ${safeTab === "favorites" ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "bg-[var(--surface)] text-[var(--text)] border border-[var(--border)]"}`}>
                    <Heart className="w-4 h-4" /> {t("favorites")}
                </button>
                <button type="button" data-testid="tab-offers" onClick={() => setTab("offers")} aria-pressed={safeTab === "offers"} className={`min-h-11 flex-1 sm:flex-none px-5 py-2.5 rounded-full font-arabic font-bold text-sm flex items-center justify-center gap-2 ${safeTab === "offers" ? "bg-[var(--lime)] text-[var(--on-lime)]" : "bg-[var(--surface)] text-[var(--text)] border border-[var(--border)]"}`}>
                    <Tag className="w-4 h-4" /> {tr("العروض")}
                </button>
            </div>

            {upgradeListing && (
                <Suspense fallback={null}>
                    <EarnedCoinsUpgradeDialog listing={upgradeListing} onClose={() => setUpgradeListing(null)}
                        onDone={(result) => setMyListings((rows) => cleanListings(rows).map((x) => x.id === upgradeListing.id ? { ...x, is_featured: true, featured_until: result.featuredUntil || x.featured_until } : x))} />
                </Suspense>
            )}
            {collectionState[safeTab] === "loading" ? (
                <div role="status" data-testid="profile-collection-loading" className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)]">
                    <p className="text-[var(--text-muted)] font-arabic-body">{tr("جاري التحميل...")}</p>
                </div>
            ) : collectionState[safeTab] === "error" ? (
                <div role="alert" data-testid="profile-collection-error" className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--danger)]/40">
                    <p className="text-[var(--danger)] font-arabic font-bold mb-3">{tr("تعذر تحميل البيانات")}</p>
                    <button type="button" data-testid="profile-collection-retry" onClick={loadCollections} className="inline-flex min-h-12 items-center bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] px-5 rounded-full font-arabic font-bold text-sm">{tr("إعادة المحاولة")}</button>
                </div>
            ) : safeTab === "listings" ? (
                safeMyListings.length === 0 ? (
                    <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)]">
                        <p className="text-[var(--text-muted)] font-arabic-body mb-3">{tr("لم تنشر أي إعلان بعد")}</p>
                        <Link to="/post" data-testid="profile-post-cta" className="inline-flex min-h-11 items-center bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2 rounded-full font-arabic font-bold text-sm">{t("cta_post")}</Link>
                    </div>
                ) : (
                    <>
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                        {safeMyListings.map((l) => (
                            <div key={l.id} className="relative group">
                                <ListingCard listing={l} compact />
                                <div className="mt-1 px-1 flex items-center justify-between gap-2 text-[12px] font-arabic-body text-[var(--text-muted)]" data-testid={`my-listing-meta-${l.id}`}>
                                    <span className="truncate">{l.subcategory_label || l.category_label || tr("إعلان")}</span>
                                    <span className={`shrink-0 rounded-full px-1.5 py-0.5 font-bold ${listingStatusTone(l.status) === "positive" ? "bg-[var(--success)]/10 text-[var(--success)] " : listingStatusTone(l.status) === "negative" ? "bg-[var(--danger)]/10 text-[var(--danger)] " : listingStatusTone(l.status) === "info" ? "bg-[var(--primary)]/10 text-[var(--primary-text)] " : "bg-[var(--warning)]/10 text-[var(--warning)] "}`}>{tr(listingStatusLabelAr(l.status, l.status_label))}</span>
                                </div>
                                {l.status === "active" && <div className="absolute inset-x-2 bottom-6 z-10 flex gap-1.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                                    <button type="button" data-testid={`upgrade-listing-${l.id}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setUpgradeListing(l); }} className="flex-1 bg-[var(--warning)] text-[var(--on-warning)] px-2 py-1.5 rounded-full min-h-11 text-[12px] font-arabic font-bold text-center inline-flex items-center justify-center gap-1"><Sparkles className="w-3.5 h-3.5" />{featuredState(l).featured ? tr("إعلان مميز بالعملات المكتسبة") : tr("ترقية الإعلان بالعملات المكتسبة")}</button>
                                </div>}
                                <button type="button" data-testid={`del-listing-${l.id}`} aria-label={tr("حذف الإعلان")} onClick={() => removeListing(l.id)} className="absolute top-2 start-2 z-20 w-11 h-11 bg-[var(--danger)] text-[var(--on-danger)] rounded-full flex items-center justify-center opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 transition-opacity">
                                    <Trash2 className="w-4 h-4" />
                                </button>
                            </div>
                        ))}
                    </div>
                    {(safeStats?.total_listings > safeMyListings.length || safeMyListings.length >= 24) && (
                        <div className="text-center mt-4"><Link to="/my-listings" data-testid="profile-listings-view-all" className="inline-flex min-h-11 items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 text-sm font-arabic font-bold text-[var(--text)]">{tr("عرض الكل")}</Link></div>
                    )}
                    </>
                )
            ) : safeTab === "favorites" ? (
                safeFavorites.length === 0 ? (
                    <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)]">
                        <p className="text-[var(--text-muted)] font-arabic-body">{tr("لا توجد إعلانات في المفضلة")}</p>
                    </div>
                ) : (
                    <>
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                        {safeFavorites.map((l) => <ListingCard key={l.id} listing={l} compact />)}
                    </div>
                    {(safeStats?.favorites_count > safeFavorites.length || safeFavorites.length >= 24) && (
                        <div className="text-center mt-4"><Link to="/favorites" data-testid="profile-favorites-view-all" className="inline-flex min-h-11 items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 text-sm font-arabic font-bold text-[var(--text)]">{tr("عرض الكل")}</Link></div>
                    )}
                    </>
                )
            ) : (
                safeOffers.length === 0 ? (
                    <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)]">
                        <Tag className="w-8 h-8 mx-auto mb-2 text-[var(--text-muted)]" />
                        <p className="text-[var(--text-muted)] font-arabic-body">{tr("لا توجد عروض أسعار بعد")}</p>
                    </div>
                ) : (
                    <div className="space-y-3">
                        {safeOffers.map((offer) => (
                            <article key={offer.id} className="relative flex items-center gap-3 bg-[var(--surface)] rounded-2xl p-3 border border-[var(--border)] hover:border-[var(--primary)] transition-colors">
                                <Link to={offer.listing_id ? `/listing/${offer.listing_id}` : "/profile"} aria-label={(offer.listing && offer.listing.title) || tr("إعلان غير متاح")} className="absolute inset-0 z-[1] rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]" />
                                {offer.listing && offer.listing.images[0] ? <img src={offer.listing.images[0]} alt={offer.listing.title || ""} loading="lazy" decoding="async" width={64} height={64} className="w-16 h-16 rounded-xl object-cover" /> : <div className="w-16 h-16 rounded-xl bg-[var(--surface-elevated)] flex items-center justify-center"><Tag className="w-5 h-5 text-[var(--primary-text)]" /></div>}
                                <div className="flex-1 min-w-0">
                                    <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{(offer.listing && offer.listing.title) || tr("إعلان غير متاح")}</div>
                                    <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{offer.is_seller ? tr("عرض وارد") : tr("عرضي")} · {offer.amount.toLocaleString()} {offer.currency || ""}</div>
                                    {offer.expires_at && ["pending", "countered"].includes(offer.status) && <div className="text-[12px] text-[var(--warning)] font-arabic-body">{tr("ينتهي")}: {new Date(offer.expires_at).toLocaleString()}</div>}
                                </div>
                                <div className="relative z-[2] flex flex-col items-end gap-1.5">
                                    <span className={`text-[12px] font-arabic font-bold rounded-full px-2 py-1 ${offer.status === "accepted" ? "bg-[var(--success)]/10 text-[var(--success)]" : offer.status === "rejected" || offer.status === "expired" ? "bg-[var(--danger)]/10 text-[var(--danger)]" : "bg-[var(--warning)]/10 text-[var(--warning)]"}`}>{offer.status === "accepted" ? tr("مقبول") : offer.status === "rejected" ? tr("مرفوض") : offer.status === "expired" ? tr("منتهي") : offer.status === "countered" ? tr("عرض مضاد") : offer.status === "withdrawn" ? tr("مسحوب") : offer.status === "superseded" ? tr("أُغلق لقبول عرض آخر") : tr("قيد المراجعة")}</span>
                                    {offer.is_seller && offer.status === "pending" && (
                                        <div className="flex gap-1">
                                            <button type="button" data-testid={`accept-offer-${offer.id}`} onClick={() => decideOffer(offer, "accept")} disabled={offerBusy === offer.id} className="text-[12px] bg-[var(--success)] text-[var(--on-success)] rounded-full min-h-11 px-3 py-1 font-arabic font-bold disabled:opacity-50">{tr("قبول")}</button>
                                            <button type="button" data-testid={`counter-offer-${offer.id}`} onClick={() => decideOffer(offer, "counter")} disabled={offerBusy === offer.id} className="text-[12px] bg-[var(--warning)]/10 text-[var(--warning)] rounded-full min-h-11 px-3 py-1 font-arabic font-bold disabled:opacity-50">{tr("عرض مضاد")}</button>
                                            <button type="button" data-testid={`reject-offer-${offer.id}`} onClick={() => decideOffer(offer, "reject")} disabled={offerBusy === offer.id} className="text-[12px] bg-[var(--danger)]/10 text-[var(--danger)] rounded-full min-h-11 px-3 py-1 font-arabic font-bold disabled:opacity-50">{tr("رفض")}</button>
                                        </div>
                                    )}
                                    {!offer.is_seller && ["pending", "countered"].includes(offer.status) && (
                                        <div className="flex gap-1">
                                            {offer.status === "countered" && <button type="button" data-testid={`accept-offer-${offer.id}`} onClick={() => decideOffer(offer, "accept")} disabled={offerBusy === offer.id} className="text-[12px] bg-[var(--success)] text-[var(--on-success)] rounded-full min-h-11 px-3 py-1 font-arabic font-bold disabled:opacity-50">{tr("قبول")}</button>}
                                            {offer.status === "countered" && <button type="button" data-testid={`counter-offer-${offer.id}`} onClick={() => decideOffer(offer, "counter")} disabled={offerBusy === offer.id} className="text-[12px] bg-[var(--warning)]/10 text-[var(--warning)] rounded-full min-h-11 px-3 py-1 font-arabic font-bold disabled:opacity-50">{tr("عرض مضاد")}</button>}
                                            <button type="button" data-testid={`withdraw-offer-${offer.id}`} onClick={() => decideOffer(offer, "withdraw")} disabled={offerBusy === offer.id} className="text-[12px] bg-[var(--danger)]/10 text-[var(--danger)] rounded-full min-h-11 px-3 py-1 font-arabic font-bold disabled:opacity-50">{tr("سحب العرض")}</button>
                                        </div>
                                    )}
                                    {offer.status === "accepted" && offer.conversation_id && (
                                        <Link to={`/chat?convo=${encodeURIComponent(offer.conversation_id)}`} className="text-[12px] bg-[var(--primary)]/10 text-[var(--primary-text)] rounded-full min-h-11 px-3 py-1 inline-flex items-center font-arabic font-bold">{tr("فتح المحادثة")}</Link>
                                    )}
                                </div>
                            </article>
                        ))}
                        {safeOffers.length >= 100 && (
                            <div className="text-center pt-1"><Link to="/offers" data-testid="profile-offers-view-all" className="inline-flex min-h-11 items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 text-sm font-arabic font-bold text-[var(--text)]">{tr("عرض الكل")}</Link></div>
                        )}
                    </div>
                )
            )}
        </div>
    );
}

function Stat(props) {
    const label = safeStr(isObj(props) ? props.label : "", 100);
    const value = safeNum(isObj(props) ? props.value : 0);
    return (
        <div className="bg-[var(--surface-elevated)] rounded-2xl p-3 border border-[var(--border)]">
            <div className="font-latin font-black text-xl text-[var(--primary-text)]">{value}</div>
            <div className="text-xs text-[var(--text-muted)] font-arabic-body">{label}</div>
        </div>
    );
}

function PhoneEditor(props) {
    const user = cleanUser(isObj(props) ? props.user : null) || {};
    const onUpdated = isObj(props) && typeof props.onUpdated === "function" ? props.onUpdated : null;
    const [editing, setEditing] = useState(false);
    const [phone, setPhone] = useState(user.phone || "");
    const [code, setCode] = useState("");
    const [stage, setStage] = useState("entry");
    const [channel, setChannel] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [channelInfo, setChannelInfo] = useState(null);
    const [cooldown, setCooldown] = useState(0);
    const phoneRef = useFocusOnMount(editing);
    useEffect(() => {
        if (!cooldown) return undefined;
        const t = setInterval(() => setCooldown((v) => Math.max(0, v - 1)), 1000);
        return () => clearInterval(t);
    }, [cooldown > 0]); // eslint-disable-line react-hooks/exhaustive-deps
    const safePhoneValue = safeStr(phone, 20).replace(/[^\d+]/g, "");
    const safeCode = safeStr(code, 10).replace(/\D/g, "");
    const safeStage = stage === "confirm" ? "confirm" : "entry";
    const safeBusy = busy === true;
    const safeError = safeStr(error, 300);
    const display = safePhone(user.phone_full) || safePhone(user.phone);
    const verified = user.phone_verified === true;

    const linkedProviders = Array.isArray(user.linked_providers) ? user.linked_providers : [];
    const expectedChannel = tr(PHONE_PROOF_KEY);
    const start = async () => {
        if (safeBusy || cooldown > 0) return;
        const clean = safePhone(safePhoneValue);
        if (!clean) return setError(tr("أدخل رقم هاتف صالحًا"));
        setBusy(true); setError("");
        try {
            const { data } = await api.post("/auth/phone-verification/start", { phone: clean, country_code: safeCountry(user.country_code) || undefined });
            setChannel(isObj(data) && data.channel === "telegram_contact" ? "telegram_contact" : "sms_otp");
            setChannelInfo(isObj(data) ? {
                channel: safeStr(data.channel, 20),
                masked: safeStr(data.destination_masked, 80),
            } : null);
            setStage("confirm");
            setCooldown(60);
        } catch (e) { setError(phoneChannelRefusal(e) ? tr(PHONE_NO_CHANNEL_REFUSAL_KEY) : errorDetail(e, tr("تعذر إرسال رمز التحقق"))); }
        finally { setBusy(false); }
    };
    const confirm = async () => {
        if (safeBusy) return;
        const clean = safePhone(safePhoneValue);
        if (!clean || !/^\d{4,10}$/.test(safeCode)) return setError(tr("أدخل رمز التحقق الصحيح"));
        setBusy(true); setError("");
        try {
            const { data } = await api.post("/auth/phone-verification/confirm", { phone: clean, code: safeCode, country_code: safeCountry(user.country_code) || undefined });
            if (onUpdated) onUpdated(cleanUser(isObj(data) ? data.user : null) || { phone: clean, phone_verified: true });
            setEditing(false); setStage("entry"); setCode("");
        } catch (e) { setError(phoneChannelRefusal(e) ? tr(PHONE_NO_CHANNEL_REFUSAL_KEY) : errorDetail(e, tr("تعذر تأكيد رمز التحقق"))); }
        finally { setBusy(false); }
    };

    if (editing === true) return (
        <div className="mt-2 max-w-sm space-y-2">
            <p data-testid="phone-proof-note" className="text-[12px] leading-5 font-arabic-body text-[var(--text-muted)]">{tr(PHONE_PROOF_KEY)} {tr(PHONE_TELEGRAM_UNAVAILABLE_KEY)} {tr(PHONE_MEANING_KEY)}</p>
            <p data-testid="profile-phone-channel" className="text-[12px] font-arabic-body text-[var(--text-muted)]">
                {safeStage === "confirm" && channelInfo
                    ? `${tr("أُرسل الرمز عبر")} ${channelInfo.channel === "telegram_contact" || channelInfo.channel === "telegram" ? "Telegram" : "SMS"}${channelInfo.masked ? ` · ${channelInfo.masked}` : ""}`
                    : expectedChannel}
            </p>
            <div className="flex items-center gap-2">
                <span className="text-sm font-bold font-latin shrink-0 text-[var(--text-muted)]">{user.country_code === "EG" ? "+20" : user.country_code === "AE" ? "+971" : user.country_code === "KW" ? "+965" : user.country_code === "QA" ? "+974" : user.country_code === "BH" ? "+973" : user.country_code === "OM" ? "+968" : user.country_code === "SA" ? "+966" : ""}</span>
                <input aria-label={tr("رقم الجوال")} data-testid="profile-phone-input" type="tel" autoComplete="tel-national" inputMode="numeric" value={safePhoneValue} onChange={(e) => setPhone(safeStr(e.target.value, 20).replace(/[^\d+]/g, ""))} placeholder="5xxxxxxxx" disabled={safeStage === "confirm" || safeBusy} className="flex-1 bg-[var(--surface-elevated)] rounded-lg px-3 py-1.5 text-sm border border-[var(--primary)] outline-none font-latin tracking-wider disabled:opacity-60" ref={phoneRef} />
                {safeStage === "entry" && <button type="button" data-testid="profile-phone-start" onClick={start} disabled={safeBusy} className="min-h-11 bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1.5 rounded-lg text-xs font-arabic font-bold disabled:opacity-50">{safeBusy ? "..." : tr("إرسال الرمز")}</button>}
            </div>
            {safeStage === "confirm" && channel === "telegram_contact" && <p data-testid="phone-telegram-pending" className="text-[12px] leading-5 font-arabic-body text-[var(--text-muted)]">{tr(PHONE_TELEGRAM_PENDING_KEY)}</p>}
            {safeStage === "confirm" && <div className="flex items-center gap-2">{channel !== "telegram_contact" && <input aria-label={tr("رمز التحقق")} data-testid="profile-phone-code" type="text" inputMode="numeric" value={safeCode} onChange={(e) => setCode(safeStr(e.target.value, 10).replace(/\D/g, ""))} placeholder={tr("رمز التحقق")} className="flex-1 bg-[var(--surface-elevated)] rounded-lg px-3 py-1.5 text-sm border border-[var(--primary)] outline-none font-latin tracking-wider" />}<button type="button" data-testid="profile-phone-confirm" onClick={confirm} disabled={safeBusy} className="min-h-11 bg-[var(--success)] text-[var(--on-success)] px-3 py-1.5 rounded-lg text-xs font-arabic font-bold disabled:opacity-50">{safeBusy ? "..." : tr("تأكيد")}</button></div>}
            {safeError && <p className="text-[12px] font-arabic-body text-[var(--danger)]">{safeError}</p>}
            {safeStage === "confirm" && <button type="button" data-testid="profile-phone-resend" onClick={start} disabled={safeBusy || cooldown > 0} className="inline-flex min-h-11 items-center text-[var(--primary-text)] text-xs font-arabic font-bold disabled:opacity-50">{cooldown > 0 ? `${tr("إعادة إرسال الرمز")} (${cooldown})` : tr("إعادة إرسال الرمز")}</button>}
            <button type="button" onClick={() => { setEditing(false); setPhone(user.phone || ""); setStage("entry"); setCode(""); setError(""); setChannelInfo(null); }} className="inline-flex min-h-11 items-center text-[var(--text-muted)] text-xs font-arabic">{tr("إلغاء")}</button>
        </div>
    );
    return <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1 flex items-center gap-2 flex-wrap">
        {display ? <><span className="font-latin tracking-wider">{display}</span><span className={`rounded-full px-1.5 py-0.5 text-[12px] font-bold ${verified ? "bg-[var(--success)]/10 text-[var(--success)]" : "bg-[var(--warning)]/10 text-[var(--warning)]"}`}>{verified ? tr("موثّق") : tr("غير موثّق")}</span>{user.city && <span> • {safeStr(user.city, 100)}</span>}</> : <span className="text-[var(--warning)] ">{tr("لم يتم إضافة رقم جوال")}</span>}
        <button type="button" data-testid="profile-phone-edit" onClick={() => setEditing(true)} className="inline-flex min-h-11 items-center gap-1 text-[var(--primary-text)] hover:underline text-[12px] font-arabic font-bold"><Edit3 className="w-3.5 h-3.5" /> {verified ? tr("تعديل الرقم") : tr("إضافة وتوثيق الجوال")}</button>
    </p>;
}

function PwaInstallButton() {
    const pwaInstallEnabled = useFeatureFlag("pwa_install");
    const validPrompt = (v) => { try { return isObj(v) && typeof v.prompt === "function" ? v : null; } catch (_) { return null; } };
    const [installPrompt, setInstallPrompt] = useState(() => { try { return typeof window === "undefined" ? null : validPrompt(window.__shaaryPwaInstallPrompt); } catch (_) { return null; } });
    const [standalone, setStandalone] = useState(() => { try { return typeof window !== "undefined" && ((typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches === true) || (window.navigator && window.navigator.standalone === true)); } catch (_) { return false; } });

    useEffect(() => {
        const syncInstallability = () => { try { setInstallPrompt(validPrompt(window.__shaaryPwaInstallPrompt)); } catch (_) { setInstallPrompt(null); } };
        const installed = () => { setInstallPrompt(null); setStandalone(true); };
        window.addEventListener("shaarypwa:installable", syncInstallability);
        window.addEventListener("shaarypwa:installed", installed);
        return () => {
            window.removeEventListener("shaarypwa:installable", syncInstallability);
            window.removeEventListener("shaarypwa:installed", installed);
        };
    }, []);

    const install = async () => {
        const promptEvent = validPrompt(installPrompt);
        if (!promptEvent) return;
        try {
            promptEvent.prompt();
            const choice = promptEvent.userChoice;
            if (choice && typeof choice.catch === "function") await choice.catch(() => null);
        } catch (_) {}
        setInstallPrompt(null);
    };

    if (!pwaInstallEnabled || standalone === true) return null;
    if (validPrompt(installPrompt)) return <button type="button" data-testid="pwa-install-button" onClick={install} className="w-full flex items-center justify-center gap-2 py-3 rounded-2xl border border-[var(--primary)] text-[var(--primary-text)] bg-[var(--primary)]/5 font-arabic font-bold text-sm mb-3 hover:bg-[var(--primary)]/10"><DownloadIcon className="w-4 h-4" />{tr("تثبيت نسخة الويب على جهازك")}</button>;
    const isIOS = typeof navigator !== "undefined" && /iPad|iPhone|iPod/.test(safeStr(navigator.userAgent, 500));
    return isIOS ? <p className="mb-3 text-[12px] text-[var(--text-muted)] font-arabic-body">{tr("للتثبيت على iPhone أو iPad، افتح زر المشاركة في Safari ثم اختر «إضافة إلى الشاشة الرئيسية». ")}</p> : null;
}

/**
 * DownloadAppCard
 * - Always visible on Profile (web & PWA).
 * - Auto-detects user's platform and highlights matching store with a big
 *   primary CTA. Other platforms are shown as smaller secondary icons.
 * - On desktop, all three icons render equally — the user picks the device.
 * - Each button opens the store URL from `STORE_URLS` (env-configured).
 *   If the URL is empty, the button is greyed and shows "قريباً".
 */
function DownloadAppCard() {
    const platform = detectPlatform();
    const isMobile = platform === "ios" || platform === "android" || platform === "huawei";
    const stores = [
        { key: "appstore", label: "App Store", sub: "iOS", url: STORE_URLS.appstore, Icon: Apple, match: platform === "ios" },
        { key: "playstore", label: "Google Play", sub: "Android", url: STORE_URLS.playstore, Icon: Smartphone, match: platform === "android" },
        { key: "appgallery", label: "AppGallery", sub: "Huawei", url: STORE_URLS.appgallery, Icon: Globe, match: platform === "huawei" },
    ];
    const primary = isMobile ? stores.find(s => s.match) : null;
    const others = isMobile && primary ? stores.filter(s => s.key !== primary.key) : stores;

    const open = (s) => {
        const url = safeUrl(isObj(s) ? s.url : "");
        if (!url || typeof window === "undefined" || !window.location || typeof window.location.assign !== "function") return;
        try { window.location.assign(url); } catch (_) {}
    };

    return (
        <div data-testid="profile-download-card" className="bg-[var(--primary-tint-bg)] rounded-[20px] border border-[var(--primary)]/30 p-5 mb-6">
            <div className="flex items-center gap-2 mb-3">
                <DownloadIcon className="w-5 h-5 text-[var(--primary-text)]" />
                <h3 className="font-arabic font-black text-base text-[var(--text)]">{tr("حمّل التطبيق")}</h3>
            </div>
            <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-4">{tr("تجربة أسرع، إشعارات فورية، ومميزات حصرية على الجوال.")}</p>
            <PwaInstallButton />

            {primary && (
                <button type="button"
                    data-testid={`download-primary-${primary.key}`}
                    onClick={() => open(primary)}
                    disabled={!primary.url}
                    className={`w-full flex items-center justify-center gap-3 py-3.5 rounded-2xl font-arabic font-bold text-sm mb-3 transition-all ${primary.url ? "bg-[var(--primary)] text-[var(--primary-fg)] hover:scale-[1.02] active:scale-[0.97] shadow-lg shadow-[var(--primary)]/30" : "bg-[var(--surface-elevated)] text-[var(--text-muted)] cursor-not-allowed"}`}
                >
                    <primary.Icon className="w-5 h-5" />
                    {primary.url ? `${tr("نزّل من")} ${primary.label}` : `${primary.label} — ${tr("قريباً")}`}
                </button>
            )}

            <div className={`grid ${primary ? "grid-cols-2" : "grid-cols-3"} gap-2`}>
                {others.map(s => (
                    <button type="button"
                        key={s.key}
                        data-testid={`download-store-${s.key}`}
                        onClick={() => open(s)}
                        disabled={!s.url}
                        className={`flex flex-col items-center gap-1 px-3 py-3 rounded-2xl border transition-all ${s.url ? "border-[var(--border)] bg-[var(--surface)] hover:border-[var(--primary)] hover:bg-[var(--primary)]/5" : "border-[var(--border)] bg-[var(--surface-elevated)] opacity-60 cursor-not-allowed"}`}
                    >
                        <s.Icon className="w-5 h-5 text-[var(--text)]" />
                        <span className="text-[12px] font-arabic font-bold text-[var(--text)]">{s.label}</span>
                        <span className="text-[12px] text-[var(--text-muted)]">{s.url ? s.sub : tr("قريباً")}</span>
                    </button>
                ))}
            </div>
        </div>
    );
}

